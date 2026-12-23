import { randomUUID } from 'node:crypto';

import type { Client } from 'pg';

import { OPEN_SESSION_STATUSES } from '../common/session-scheduling';
import type { FixtureIds } from './orbit-lock-fixture';
import type { PlanStep, ScenarioSpec } from './pg-barrier';

/**
 * The 2026-08-21 cycles again, at the same timings, with the statements each path issues AFTER
 * the canonical lock order landed (`src/common/lock-order.ts`, `docs/postgres-lock-order.md`).
 *
 * `orbit-lock-fixture.ts` is the baseline: it holds the pre-fix statements and stays exactly as
 * it was, because it is the evidence for what production did. It cannot double as the regression,
 * because the fix changed the SQL — the point of it is that a Task transaction no longer takes a
 * Session lock in the middle of its Task writes, and that a runner events transaction no longer
 * writes its Session row twice. So this file states the post-fix statements beside the baseline
 * step each replaces, and the regression drives them through the SAME `pg-barrier.ts` scheduler,
 * from BOTH arrival orders, asserting that every party commits.
 *
 * Every scenario here reuses `seedLockFixture` / `seedThreePartyFixture`, so the rows, the
 * foreign keys and the triggers are the same ones the baseline runs on.
 */

/** `TasksService.lockDependencyGraph` → `lockOwnerTaskGraph`: its two statements, ranks 10 and 12, unchanged by the fix. */
const lockOwner = (step: string, ids: FixtureIds): Step[] => [
  { label: `${step} lock-owner-user`, sql: 'SELECT "id" FROM "user" WHERE "id" = $1::uuid FOR NO KEY UPDATE', values: [ids.ownerId] },
  { label: `${step} lock-owner-account`, sql: 'SELECT "id" FROM "account" WHERE "id" = $1::uuid FOR UPDATE', values: [ids.ownerId] },
];

/**
 * `lockCreatorSessions` — rank 30, and the new statement. It takes exactly the mode
 * `task_creator_session_id_fkey` would have taken later on, in id order, in one statement.
 */
const LOCK_CREATOR_SESSIONS =
  'SELECT "id" FROM "session" WHERE "id" = ANY($1::uuid[]) ORDER BY "id" FOR KEY SHARE';

const INSERT_TASK = `
  INSERT INTO "task" ("id", "title", "owner_id", "creator_type", "creator_id",
                      "creator_session_id", "project_id", "updated_at", "completion_criterion")
  VALUES ($1::uuid, $2, $3::uuid, 'AGENT'::creator_type, $4::uuid, $5::uuid, $6::uuid, CURRENT_TIMESTAMP, 'EVIDENCE_JUDGMENT')`;

const INSERT_DEPENDENCY = `
  INSERT INTO "task_dependency" ("id", "task_id", "depends_on_task_id")
  VALUES ($1::uuid, $2::uuid, $3::uuid)`;

const UPDATE_TASK_STATUS = `
  UPDATE "task" SET "status" = $2::task_status, "updated_at" = $3
   WHERE "id" = $1::uuid`;

/** `RunnerApiController.lockSessionLeaseOwner`. Rank 30, unchanged by the fix. */
const LOCK_SESSION_LEASE_OWNER = `
  SELECT id, ("inbox_lease_owner" IS NOT DISTINCT FROM $2::uuid) AS "leaseOwnerMatches"
    FROM "session"
   WHERE id = $1::uuid AND "assigned_runner_id" = $3::uuid
   FOR UPDATE`;

const INSERT_RUN_EVENT = `
  INSERT INTO "run_event" ("id", "session_id", "seq", "type", "payload", "created_at")
  VALUES ($1::uuid, $2::uuid, 1, 'assistant', '{"text":"fixture"}'::jsonb, CURRENT_TIMESTAMP)
  ON CONFLICT DO NOTHING`;

/**
 * The events transaction's ONE Session write (I3), replacing the baseline's separate
 * telemetry-only update and preview denormalisation. Everything a batch changes about the row is
 * accumulated in the controller and issued here; a second write of the same row would re-run
 * every Session foreign key and take FOR KEY SHARE on `user`, `account`, `workspace`, `runner` and `task`.
 */
const SESSION_BATCH_UPDATE = `
  UPDATE "session"
     SET "last_turn_at" = $2, "last_assistant_text" = $3, "last_tool_use" = $4, "updated_at" = $2
   WHERE "id" = $1::uuid`;

/**
 * `RunnerApiController.lockLinkCallSessions`: every session of a merged link call, in ONE statement, sorted by id, under
 * lockSessionLeaseOwner's fence, SKIP LOCKED. Rank 30. The statement as the controller issues it, its three arrays
 * as parameters; `lock-order.spec.ts` holds the two to the same text.
 */
export const LOCK_LINK_CALL_SESSIONS = `
      SELECT s."id"::text AS "id",
             (s."inbox_lease_owner" IS NOT DISTINCT FROM f.lease_owner) AS "leaseOwnerMatches",
             s."kind" AS "kind",
             EXISTS (
               SELECT 1 FROM "project" p WHERE p."coordinator_session_id" = s."id"
             ) AS "coordinator"
        FROM "session" s
        JOIN unnest(
               $1::uuid[],
               $2::uuid[],
               $3::uuid[]
             ) AS f(session_id, runner_id, lease_owner)
          ON s."id" = f.session_id AND s."assigned_runner_id" = f.runner_id
       ORDER BY s."id"
         FOR UPDATE OF s SKIP LOCKED
    `;

/** A merged link call's one run_event insert: an event of each session it wrote, in one statement, after their writes. */
const INSERT_RUN_EVENTS = `
  INSERT INTO "run_event" ("id", "session_id", "seq", "type", "payload", "created_at")
  SELECT r.id, r.session_id, 1, 'assistant', '{"text":"fixture"}'::jsonb, CURRENT_TIMESTAMP
    FROM unnest($1::uuid[], $2::uuid[]) AS r(id, session_id)
  ON CONFLICT DO NOTHING`;

/** Whether another transaction holds a row lock on any of these sessions: refused at once rather than waited for. */
const PROBE_SESSIONS_FREE = 'SELECT "id" FROM "session" WHERE "id" = ANY($1::uuid[]) FOR UPDATE NOWAIT';

/** The two arrival orders every scenario below is run in. */
export type Arrival = 'task-first' | 'runner-first';

export const ARRIVALS: readonly Arrival[] = ['task-first', 'runner-first'];

/**
 * One Task create against one runner events batch, on the Session the create names as its
 * creator — the two-party 05:53:11 pairing.
 *
 * Baseline (`twoPartyDeadlockScenario`): task-create wrote a Session row (A2), then asked for a
 * SECOND Session row through `task_creator_session_id_fkey` (A5), while runner-events held that
 * second row and wanted the first. Two Session rows, two transactions, opposite orders.
 *
 * Post-fix: the create takes the Session it will foreign-key check FIRST, in one ordered
 * statement, and takes no other Session lock at all. Whichever party arrives first holds the
 * Session and the other waits for it once — a wait, not a cycle, from either side.
 */
export function orderedCreateScenario(ids: FixtureIds, arrival: Arrival): ScenarioSpec {
  const task = [
    ...lockOwner('T1', ids),
    {
      label: 'T2 lock-creator-sessions',
      sql: LOCK_CREATOR_SESSIONS,
      values: [[ids.contendedSessionId]],
    },
  ];
  const taskWrites = [
    {
      label: 'T3 insert-task',
      sql: INSERT_TASK,
      values: [ids.victimTaskId, `${ids.label}-created`, ids.ownerId, ids.ownerId,
               ids.contendedSessionId, ids.projectId],
    },
    {
      label: 'T4 insert-task-dependency',
      sql: INSERT_DEPENDENCY,
      values: [ids.dependencyId, ids.victimTaskId, ids.prerequisiteTaskId],
    },
  ];
  const events = [
    {
      label: 'E1 lock-session-lease-owner',
      sql: LOCK_SESSION_LEASE_OWNER,
      values: [ids.contendedSessionId, null, ids.runnerId],
    },
    { label: 'E2 insert-run-event', sql: INSERT_RUN_EVENT, values: [ids.runEventId, ids.contendedSessionId] },
    {
      label: 'E3 session-batch-update',
      sql: SESSION_BATCH_UPDATE,
      values: [ids.telemetrySessionId, ids.survivorTurnAt, `${ids.label}-preview`, null],
    },
  ];
  return twoPartyPlan('ordered-create', ids, arrival, task, taskWrites, events);
}

/**
 * The same pairing for `createMany`: two Task rows and their edges under one owner mutex and one
 * ordered Session pre-lock. The batch is what makes multi-row ordering visible — it writes
 * several `task` rows in item order, which is why the owner mutex is unconditional for it.
 */
export function orderedBatchCreateScenario(ids: FixtureIds, arrival: Arrival): ScenarioSpec {
  const task = [
    ...lockOwner('B1', ids),
    {
      label: 'B2 lock-creator-sessions',
      sql: LOCK_CREATOR_SESSIONS,
      values: [[ids.contendedSessionId]],
    },
  ];
  const taskWrites = [
    {
      label: 'B3 insert-task-1',
      sql: INSERT_TASK,
      values: [ids.batchTaskId, `${ids.label}-batch-1`, ids.ownerId, ids.ownerId,
               ids.contendedSessionId, ids.projectId],
    },
    {
      label: 'B4 insert-task-2',
      sql: INSERT_TASK,
      values: [ids.victimTaskId, `${ids.label}-batch-2`, ids.ownerId, ids.ownerId,
               ids.contendedSessionId, ids.projectId],
    },
    {
      label: 'B5 insert-task-dependency',
      sql: INSERT_DEPENDENCY,
      values: [ids.dependencyId, ids.victimTaskId, ids.batchTaskId],
    },
  ];
  const events = [
    {
      label: 'E1 lock-session-lease-owner',
      sql: LOCK_SESSION_LEASE_OWNER,
      values: [ids.contendedSessionId, null, ids.runnerId],
    },
    { label: 'E2 insert-run-event', sql: INSERT_RUN_EVENT, values: [ids.runEventId, ids.contendedSessionId] },
    {
      label: 'E3 session-batch-update',
      sql: SESSION_BATCH_UPDATE,
      values: [ids.telemetrySessionId, ids.survivorTurnAt, `${ids.label}-preview`, null],
    },
  ];
  return twoPartyPlan('ordered-batch-create', ids, arrival, task, taskWrites, events);
}

interface Step { label: string; sql: string; values: unknown[] }

/**
 * The shared plan: the two parties race for one Session row, and the loser waits for it exactly
 * once. `arrival` decides which one gets there first, so the same statements are proven from both
 * directions rather than from whichever one happens to be convenient.
 */
function twoPartyPlan(
  name: string,
  ids: FixtureIds,
  arrival: Arrival,
  taskPreLocks: Step[],
  taskWrites: Step[],
  events: Step[],
): ScenarioSpec {
  const parties = [
    // Short on both sides: after the fix there is no cycle to detect, so a detector that fires is
    // reporting a real regression rather than costing the run time.
    { name: 'task-create', deadlockTimeout: '2s' },
    { name: 'runner-events', deadlockTimeout: '2s' },
  ];
  const run = (party: string, step: Step): PlanStep =>
    ({ op: 'run', party, label: step.label, sql: step.sql, values: step.values });
  const lastPreLock = taskPreLocks[taskPreLocks.length - 1];

  if (arrival === 'task-first') {
    return {
      name: `${name}/task-first`,
      parties,
      plan: [
        ...taskPreLocks.map((s) => run('task-create', s)),
        // The events transaction wants the Session the create is holding FOR KEY SHARE. One
        // edge, in the direction the order predicts.
        { op: 'block', party: 'runner-events', label: events[0].label, sql: events[0].sql,
          values: events[0].values, blockedBy: ['task-create'] },
        ...taskWrites.map((s) => run('task-create', s)),
        { op: 'finish', party: 'task-create', action: 'COMMIT' },
        { op: 'settle', party: 'runner-events' },
        ...events.slice(1).map((s) => run('runner-events', s)),
        { op: 'finish', party: 'runner-events', action: 'COMMIT' },
      ],
    };
  }
  return {
    name: `${name}/runner-first`,
    parties,
    plan: [
      ...events.map((s) => run('runner-events', s)),
      ...taskPreLocks.slice(0, -1).map((s) => run('task-create', s)),
      // The create holds the owner's rows and waits for the Session — the exact state that used to
      // close the cycle, because the events transaction's second Session write wanted the owner
      // row back. It writes the row once now, so it wants nothing and this is a plain wait.
      { op: 'block', party: 'task-create', label: lastPreLock.label, sql: lastPreLock.sql,
        values: lastPreLock.values, blockedBy: ['runner-events'] },
      { op: 'finish', party: 'runner-events', action: 'COMMIT' },
      { op: 'settle', party: 'task-create' },
      ...taskWrites.map((s) => run('task-create', s)),
      { op: 'finish', party: 'task-create', action: 'COMMIT' },
    ],
  };
}

/**
 * The three-party 05:47:43 pairing, post-fix: a dependency mutation, a runner inbox batch on the
 * Session that mutation's Task was created from, and a second runner transaction on a different
 * Session.
 *
 * Baseline (`threePartyDeadlockScenario`): dependency → runner-inbox → telemetry → dependency,
 * where the last edge existed only because the telemetry transaction wrote its Session row twice
 * and the second write re-checked `session_owner_id_fkey` onto the owner row the dependency
 * transaction held FOR UPDATE.
 *
 * Post-0132, all three edges are gone, and two of them for a stronger reason than "taken in a
 * better order": the dependency mutation no longer touches a Session AT ALL. 0122's
 * `task_dependency_dispatch_touch` was what made an edge write re-write its dependent Task and so
 * re-check `task_creator_session_id_fkey`; 0132 dropped it, and what an edge write's statement
 * triggers advance now (`task_dispatch_epoch`) has the Task as its only parent. The telemetry
 * transaction writes its Session row once, so it never asks for the owner either.
 *
 * So the shape this proves is not a drained chain but a DISJOINT one: the dependency party and
 * the two runner parties contend for nothing, and the only wait left in the plan is the one the
 * fix never claimed to remove — two writers of one Session row. `lock-order.pg.spec.ts` reads the
 * dependency backend's held relations out of that observation and asserts `session` is not among
 * them, which is the claim 0132 actually makes.
 */
export function orderedDependencyScenario(ids: FixtureIds, arrival: Arrival): ScenarioSpec {
  const parties = [
    { name: 'dependency', deadlockTimeout: '2s' },
    { name: 'runner-inbox', deadlockTimeout: '2s' },
    { name: 'telemetry', deadlockTimeout: '2s' },
  ];
  const dependencyWrites: PlanStep[] = [
    ...lockOwner('D1', ids).map((s): PlanStep => ({ op: 'run', party: 'dependency', ...s })),
    // Rank 40. The status write below fires `project_acceptance_task_fact_update`, which takes
    // this exact lock from an AFTER trigger; taking it here is what stops the transaction being
    // caught holding the Task while a project-first taker waits for it — the direction every live
    // taker of these two rows uses (`SessionsService.resume` takes the project FOR NO KEY UPDATE,
    // and only then confirms its scope with `FOR SHARE OF t NOWAIT`). The pre-lock that first
    // declared this rank's order was `ProjectAuthorizationService`'s, deleted with the coordinator
    // loop in `6418a1e5`, 2026-08-23.
    { op: 'run', party: 'dependency', label: 'D2 lock-project',
      sql: 'SELECT 1 FROM "project" WHERE "id" = $1::uuid FOR NO KEY UPDATE', values: [ids.projectId] },
    { op: 'run', party: 'dependency', label: 'D3 update-task',
      sql: UPDATE_TASK_STATUS, values: [ids.dependentTaskId, 'IN_PROGRESS', ids.telemetryTurnAt] },
    // The step the baseline died on, and the reason the pre-lock that used to precede it is gone.
    // In the baseline this INSERT fired the dispatch touch, the touch re-wrote a Task row D3 had
    // already written, and that second write re-checked `task_creator_session_id_fkey` onto a
    // Session somebody else held. After 0132 it writes the edge and its statement triggers advance
    // `task_dispatch_epoch` — a row whose only foreign key is the Task this transaction is already
    // holding — so no Session is asked for and none is pre-locked.
    { op: 'run', party: 'dependency', label: 'D4 insert-task-dependency',
      sql: INSERT_DEPENDENCY, values: [ids.dependencyId, ids.dependentTaskId, ids.prerequisiteTaskId] },
  ];
  const inboxHead = {
    label: 'I1 lock-session-lease-owner',
    sql: LOCK_SESSION_LEASE_OWNER,
    values: [ids.contendedSessionId, null, ids.runnerId],
  };
  const telemetryArgs = (turnAt: Date, preview: string) => [ids.telemetrySessionId, turnAt, preview, null];

  if (arrival === 'task-first') {
    return {
      name: 'ordered-dependency/dependency-first',
      parties,
      plan: [
        // The dependency mutation goes ALL the way through — owner, project, Task, edge — while
        // the inbox owns the contended Session. In the baseline it could not: its edge insert
        // wanted that Session. Nothing here waits for anything the runner holds.
        ...dependencyWrites,
        { op: 'run', party: 'runner-inbox', ...inboxHead },
        { op: 'run', party: 'runner-inbox', label: 'I2 insert-run-event',
          sql: INSERT_RUN_EVENT, values: [ids.runEventId, ids.contendedSessionId] },
        { op: 'run', party: 'telemetry', label: 'P1 session-batch-update',
          sql: SESSION_BATCH_UPDATE, values: telemetryArgs(ids.telemetryTurnAt, `${ids.label}-telemetry`) },
        // The one edge the fix does not remove, and must not: two writers of the same Session
        // row. It is an ordinary FOR NO KEY UPDATE conflict with no trigger or FK in it. It is
        // also the observation the spec reads the dependency backend's lock set out of, which is
        // why it is taken while that transaction is still open.
        { op: 'block', party: 'runner-inbox', label: 'I3 session-batch-update',
          sql: SESSION_BATCH_UPDATE, values: telemetryArgs(ids.inboxTurnAt, `${ids.label}-inbox`),
          blockedBy: ['telemetry'] },
        { op: 'finish', party: 'dependency', action: 'COMMIT' },
        { op: 'finish', party: 'telemetry', action: 'COMMIT' },
        { op: 'settle', party: 'runner-inbox' },
        { op: 'finish', party: 'runner-inbox', action: 'COMMIT' },
      ],
    };
  }
  return {
    name: 'ordered-dependency/runner-first',
    parties,
    plan: [
      { op: 'run', party: 'runner-inbox', ...inboxHead },
      { op: 'run', party: 'runner-inbox', label: 'I2 insert-run-event',
        sql: INSERT_RUN_EVENT, values: [ids.runEventId, ids.contendedSessionId] },
      { op: 'run', party: 'telemetry', label: 'P1 session-batch-update',
        sql: SESSION_BATCH_UPDATE, values: telemetryArgs(ids.telemetryTurnAt, `${ids.label}-telemetry`) },
      // The baseline's closing edge came from here: the dependency mutation, arriving last,
      // asked for the Session the inbox owns and closed the ring. It does not ask any more — it
      // runs straight through with both runner transactions already holding their Sessions.
      ...dependencyWrites,
      // Taken after those writes, and before either side commits, so the observation carries the
      // dependency backend's lock set — which is the assertion this arrival exists to make from
      // the other direction.
      { op: 'block', party: 'runner-inbox', label: 'I3 session-batch-update',
        sql: SESSION_BATCH_UPDATE, values: telemetryArgs(ids.inboxTurnAt, `${ids.label}-inbox`),
        blockedBy: ['telemetry'] },
      { op: 'finish', party: 'dependency', action: 'COMMIT' },
      { op: 'finish', party: 'telemetry', action: 'COMMIT' },
      { op: 'settle', party: 'runner-inbox' },
      { op: 'finish', party: 'runner-inbox', action: 'COMMIT' },
    ],
  };
}

/**
 * The admission fence, from the one arrival that is still a wait.
 *
 * The fence exists because Project/Agent admission counts Session rows: a Session entering or
 * leaving the live-claim set has to line up with the Project row lock every project-first taker of
 * these rows holds, or something is counted against a world that is already moving
 * (`SessionsService.resume`, `ProjectHandoffService.declare` and `TasksService.refenceProjectScope`
 * all take the project before the rows they are about). It is rank 40 of the canonical order,
 * taken by a transaction that already holds its Session at rank 30.
 *
 * ONE arrival, not both, since 0130 replaced `session_project_capacity_serialize` with
 * `session_admission_lock_order`: the fence's project lock is `FOR NO KEY UPDATE NOWAIT` now, so
 * a Session write that arrives SECOND is refused with `SESSION_PROJECT_BUSY` (55P03) instead of
 * queuing. There is no wait to schedule in that direction, so it is not a barrier scenario —
 * `lock-order.pg.spec.ts` proves it directly, as a refusal with nothing written.
 *
 * `capacity` is the Session status write; `admission` is a HISTORICAL REPLAY of the far side — the
 * statement the 0132-era Project authorization adapter issued (`ProjectAuthorizationService`, a
 * `SELECT … FROM "project" … FOR NO KEY UPDATE` followed by a `FOR SHARE` on the task; deleted with
 * the coordinator loop in `6418a1e5`, 2026-08-23). No live path issues it any more; the path that
 * takes this pair in this shape today is `SessionsService.resume`, whose project acquisition is the
 * same ordinary blocking lock.
 */
export function capacityFenceScenario(ids: FixtureIds): ScenarioSpec {
  const parties = [
    { name: 'capacity', deadlockTimeout: '2s' },
    { name: 'admission', deadlockTimeout: '2s' },
  ];
  const lockSession = {
    label: 'C1 lock-session',
    sql: 'SELECT "id" FROM "session" WHERE "id" = $1::uuid FOR UPDATE',
    values: [ids.telemetrySessionId],
  };
  // The write that moves the Session out of the live-claim set, so the BEFORE trigger's early
  // return does not fire and it really does take the Project row.
  const statusWrite = {
    label: 'C2 session-status-write',
    sql: `UPDATE "session" SET "turn_state" = NULL, "finished_at" = $2, "updated_at" = $2
           WHERE "id" = $1::uuid`,
    values: [ids.telemetrySessionId, ids.telemetryTurnAt],
  };
  const admissionLock = {
    label: 'A1 lock-project',
    sql: 'SELECT "id" FROM "project" WHERE "id" = $1::uuid AND "owner_id" = $2::uuid FOR NO KEY UPDATE',
    values: [ids.projectId, ids.ownerId],
  };
  const admissionRead = {
    label: 'A2 read-task',
    sql: 'SELECT "id", "status"::text FROM "task" WHERE "id" = $1::uuid FOR SHARE',
    values: [ids.prerequisiteTaskId],
  };
  const run = (party: string, step: Step): PlanStep =>
    ({ op: 'run', party, label: step.label, sql: step.sql, values: step.values });

  // The Session write gets there first: the admission party's project lock waits for the fence.
  // This direction is unchanged by 0130 — the lock it takes here is an ordinary blocking one (the
  // same mode `SessionsService.resume` takes on the project today), so the party arriving second
  // queues rather than being refused.
  return {
    name: 'capacity-fence/session-first',
    parties,
    plan: [
      run('capacity', lockSession),
      run('capacity', statusWrite),
      { op: 'block', party: 'admission', ...admissionLock, blockedBy: ['capacity'] },
      { op: 'finish', party: 'capacity', action: 'COMMIT' },
      { op: 'settle', party: 'admission' },
      run('admission', admissionRead),
      { op: 'finish', party: 'admission', action: 'COMMIT' },
    ],
  };
}

/** The statements the refusal case drives directly, kept beside the scenario they came out of. */
export function admissionFenceSteps(ids: FixtureIds) {
  return {
    lockProject: {
      sql: 'SELECT "id" FROM "project" WHERE "id" = $1::uuid AND "owner_id" = $2::uuid FOR NO KEY UPDATE',
      values: [ids.projectId, ids.ownerId] as unknown[],
    },
    lockSession: {
      sql: 'SELECT "id" FROM "session" WHERE "id" = $1::uuid FOR UPDATE',
      values: [ids.telemetrySessionId] as unknown[],
    },
    statusWrite: {
      sql: `UPDATE "session" SET "turn_state" = NULL, "finished_at" = $2, "updated_at" = $2
             WHERE "id" = $1::uuid`,
      values: [ids.telemetrySessionId, ids.telemetryTurnAt] as unknown[],
    },
  };
}


/**
 * Two reverse edges written at once — A→B and B→A — which is what the owner graph mutex exists
 * for. `first` writes its edge under the mutex; `second` blocks on the mutex, and only once
 * `first` has committed does it get to read the graph, so it sees the edge that would close the
 * loop instead of the snapshot from before it.
 *
 * The barrier makes that deterministic. The assertion that matters is on the READ `second` does
 * after it is unblocked: it has to return `first`'s edge.
 */
export function reverseCycleScenario(ids: FixtureIds, secondTaskId: string): ScenarioSpec {
  const [secondUser, secondAccount] = lockOwner('S1', ids);
  return {
    name: 'reverse-cycle/owner-mutex',
    parties: [
      { name: 'first', deadlockTimeout: '2s' },
      { name: 'second', deadlockTimeout: '2s' },
    ],
    plan: [
      ...lockOwner('F1', ids).map((s): PlanStep => ({ op: 'run', party: 'first', ...s })),
      { op: 'run', party: 'first', label: 'F2 insert-edge', sql: INSERT_DEPENDENCY,
        values: [ids.dependencyId, ids.dependentTaskId, ids.prerequisiteTaskId] },
      { op: 'block', party: 'second', ...secondUser, blockedBy: ['first'] },
      { op: 'finish', party: 'first', action: 'COMMIT' },
      { op: 'settle', party: 'second' },
      { op: 'run', party: 'second', ...secondAccount },
      { op: 'run', party: 'second', label: 'S2 read-graph',
        sql: 'SELECT "task_id", "depends_on_task_id" FROM "task_dependency" WHERE "id" = $1::uuid',
        values: [ids.dependencyId] },
      { op: 'run', party: 'second', label: 'S3 insert-reverse-edge', sql: INSERT_DEPENDENCY,
        values: [secondTaskId, ids.prerequisiteTaskId, ids.dependentTaskId] },
      { op: 'finish', party: 'second', action: 'ROLLBACK' },
    ],
  };
}

/** The two arrival orders of a merged link call and a writer of one of its sessions. */
export type MergedArrival = 'merged-first' | 'single-first';

export const MERGED_ARRIVALS: readonly MergedArrival[] = ['merged-first', 'single-first'];

/**
 * A merged link call's statements over both fixture sessions (or the first alone): the lock, each one's session write,
 * then the run_event rows of all of them in one insert.
 */
function mergedIngestSteps(ids: FixtureIds, prefix: string, order: string[], write: string[]): Step[] {
  const lock = {
    label: `${prefix}1 lock-link-call-sessions`,
    sql: LOCK_LINK_CALL_SESSIONS,
    values: [order, order.map(() => ids.runnerId), order.map(() => null)],
  };
  if (write.length === 0) return [lock];
  return [
    lock,
    ...write.map((sessionId, i) => ({ label: `${prefix}${2 + i} session-batch-update`, sql: SESSION_BATCH_UPDATE,
      values: [sessionId, ids.survivorTurnAt, `${ids.label}-merged`, null] })),
    { label: `${prefix}${2 + write.length} insert-run-events`, sql: INSERT_RUN_EVENTS,
      values: [write.map(() => randomUUID()), write] },
  ];
}

/**
 * A merged link call over both fixture Sessions against a writer of one of them — a turn completion, which fences the
 * Session with lockSessionLeaseOwner and writes it once — from both arrival orders.
 *
 * merged-first: the call holds both Sessions; the completion waits for it, once, and goes on after its commit.
 * single-first: the completion holds its Session; the call's lock statement does not wait for it (SKIP LOCKED), takes
 * the other one alone and writes only that one, while the completion commits — so no wait at all. A probe then takes
 * the skipped Session FOR UPDATE NOWAIT while the call is still open: it would be refused if the call held it.
 */
export function mergedIngestAgainstSingleWriterScenario(ids: FixtureIds, arrival: MergedArrival): ScenarioSpec {
  const both = [ids.contendedSessionId, ids.telemetrySessionId];
  const single = [
    { label: 'T1 lock-session-lease-owner', sql: LOCK_SESSION_LEASE_OWNER, values: [ids.telemetrySessionId, null, ids.runnerId] },
    { label: 'T2 session-batch-update', sql: SESSION_BATCH_UPDATE,
      values: [ids.telemetrySessionId, ids.victimTurnAt, `${ids.label}-turn-complete`, null] },
  ];
  const run = (party: string, step: Step): PlanStep =>
    ({ op: 'run', party, label: step.label, sql: step.sql, values: step.values });
  const parties = [
    { name: 'merged-ingest', deadlockTimeout: '2s' },
    { name: 'turn-complete', deadlockTimeout: '2s' },
    { name: 'probe', deadlockTimeout: '2s' },
  ];
  if (arrival === 'merged-first') {
    const merged = mergedIngestSteps(ids, 'M', both, both);
    return {
      name: 'merged-ingest/merged-first',
      parties,
      plan: [
        run('merged-ingest', merged[0]),
        { op: 'block', party: 'turn-complete', label: single[0].label, sql: single[0].sql, values: single[0].values,
          blockedBy: ['merged-ingest'] },
        ...merged.slice(1).map((s) => run('merged-ingest', s)),
        { op: 'finish', party: 'merged-ingest', action: 'COMMIT' },
        { op: 'settle', party: 'turn-complete' },
        run('turn-complete', single[1]),
        { op: 'finish', party: 'turn-complete', action: 'COMMIT' },
        { op: 'finish', party: 'probe', action: 'COMMIT' },
      ],
    };
  }
  // The completion holds the telemetry Session, so the call takes and writes the contended one alone.
  const merged = mergedIngestSteps(ids, 'M', both, [ids.contendedSessionId]);
  return {
    name: 'merged-ingest/single-first',
    parties,
    plan: [
      run('turn-complete', single[0]),
      run('merged-ingest', merged[0]),
      run('turn-complete', single[1]),
      { op: 'finish', party: 'turn-complete', action: 'COMMIT' },
      run('probe', { label: 'P1 skipped-session-free', sql: PROBE_SESSIONS_FREE, values: [[ids.telemetrySessionId]] }),
      { op: 'finish', party: 'probe', action: 'COMMIT' },
      ...merged.slice(1).map((s) => run('merged-ingest', s)),
      { op: 'finish', party: 'merged-ingest', action: 'COMMIT' },
    ],
  };
}

/**
 * Two merged link calls naming the same two Sessions in opposite orders, as two gateway nodes might. The first takes
 * both, sorted; the second's lock statement waits for neither and takes neither (SKIP LOCKED) — its batches would be
 * sent alone — so there is no wait to order at all. A probe takes both Sessions FOR UPDATE NOWAIT once the first has
 * committed and while the second is still open: refused if the second had taken either.
 */
export function twoMergedIngestsScenario(ids: FixtureIds): ScenarioSpec {
  const first = mergedIngestSteps(ids, 'A', [ids.contendedSessionId, ids.telemetrySessionId], [ids.contendedSessionId, ids.telemetrySessionId]);
  const second = mergedIngestSteps(ids, 'B', [ids.telemetrySessionId, ids.contendedSessionId], []);
  const run = (party: string, step: Step): PlanStep =>
    ({ op: 'run', party, label: step.label, sql: step.sql, values: step.values });
  return {
    name: 'merged-ingest/two-calls',
    parties: [
      { name: 'merged-a', deadlockTimeout: '2s' },
      { name: 'merged-b', deadlockTimeout: '2s' },
      { name: 'probe', deadlockTimeout: '2s' },
    ],
    plan: [
      run('merged-a', first[0]),
      run('merged-b', second[0]),
      ...first.slice(1).map((s) => run('merged-a', s)),
      { op: 'finish', party: 'merged-a', action: 'COMMIT' },
      run('probe', { label: 'P1 both-sessions-free', sql: PROBE_SESSIONS_FREE,
        values: [[ids.contendedSessionId, ids.telemetrySessionId]] }),
      { op: 'finish', party: 'probe', action: 'COMMIT' },
      { op: 'finish', party: 'merged-b', action: 'COMMIT' },
    ],
  };
}

/** A merged link call's statements over both fixture Sessions, for a lock-set reading on one backend. */
export function mergedIngestStatements(ids: FixtureIds): Step[] {
  const both = [ids.contendedSessionId, ids.telemetrySessionId];
  return mergedIngestSteps(ids, 'M', both, both);
}

/** The statuses a telemetry-only Session write is filtered on, kept in step with the service. */
export const OPEN_STATUSES = OPEN_SESSION_STATUSES;

/** Read the relations one backend holds a row-lock projection on, for an I3 lock-set assertion. */
export async function heldRelations(client: Client, pid: number): Promise<string[]> {
  const { rows } = await client.query<{ rel: string }>(
    `SELECT DISTINCT l.relation::regclass::text AS rel
       FROM pg_locks l
       JOIN pg_class c ON c.oid = l.relation
      WHERE l.pid = $1 AND l.locktype = 'relation' AND c.relkind = 'r'
        AND l.mode IN ('RowShareLock', 'RowExclusiveLock')
      ORDER BY 1`,
    [pid],
  );
  return rows.map((r) => r.rel.replace(/"/g, ''));
}

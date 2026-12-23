import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import {
  PrismaClient,
  RunnerStatus,
  SessionDispatchOrigin,
  TaskCompletionCriterion,
  TaskCompletionPolicy,
} from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { Client } from 'pg';

import { TRIGGER_WRITE_SOURCES } from '../common/db-write-inventory';
import { prismaClientFor } from '../prisma/prisma-client';
import { PrismaService } from '../prisma/prisma.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from '../projects/coordinator-pg-test-safety';
import { QueueService } from '../queue/queue.service';
import { RealtimeService } from '../realtime/realtime.service';
import { SessionsService } from '../sessions/sessions.service';
import { manualRunnableTaskSql } from './manual-runnable-task-sql';
import { TasksService } from './tasks.service';
import { turnStateOfWord } from '../sessions/session-turn-state';
import { wordOf } from '../test-support/session-word';

/**
 * The catalog half of the 0224 removal, against a real PostgreSQL that replayed every migration,
 * plus the positive half: the ordinary writes those triggers used to fire on.
 *
 * `verification-subject-guard-removal.spec.ts` reads the migration text; this reads the server.
 * They can disagree — a `CREATE OR REPLACE` in a later file, a cascade nobody named — and only the
 * server settles which of the two is describing the database that actually exists.
 *
 * The positive half is the part that matters most. Two of the three triggers sat on `session` and
 * fired on every task-work INSERT and on every status UPDATE; the third fired on `task`. Removing a
 * guard is not safe merely because the guard was a duplicate, so this drives the real service and
 * the real server and asserts the outcome.
 */

const URL = process.env.COORDINATOR_PG_URL;
const suite = URL ? test : test.skip;
const RUN = randomUUID().slice(0, 8);

/** The three triggers 0207 installed, and the two functions behind them. */
const DROPPED_TRIGGERS: ReadonlyArray<[string, string]> = [
  ['session', 'session_verification_subject_guard_insert'],
  ['session', 'session_verification_subject_guard_update'],
  ['task', 'task_verification_subject_live_session_guard'],
];
const DROPPED_FUNCTIONS = [
  'session_verification_subject_guard',
  'task_verification_subject_live_session_guard',
];

/**
 * The tables criterion (g) is about: the ones 0207 wrote on, plus the two beside them that every
 * ordinary session write touches. `project` is a core table but not one this removal goes near, and
 * a sibling removal landing on it must not fail this suite for something that is not this removal.
 */
const CORE_TABLES = ['conversation_turn', 'run_event', 'session', 'task'];

/** The Ready predicate every Run surface shares, spliced against the alias this file queries. */
const MANUAL_RUNNABLE = manualRunnableTaskSql('t');

/**
 * What `project_acceptance_*` is made of, field for field, after 0229.
 *
 * The run, the per-run criterion, the conclusion and the audit were pinned here column for column
 * until `0229_project_acceptance_judgment_removal` dropped the four of them — a later and separate
 * account-owner decision, which removed the project acceptance judgment whole and kept the stated
 * criteria. The four wiring columns of the one that survived went the same way in
 * `0233_project_acceptance_criterion_wiring_removal`, a third later decision — about which
 * direction the criterion/work edge points — and the evaluation-plan lane they fed went in
 * `0234_project_acceptance_evaluation_plan_lane_removal`, a fourth. All of it is absent below
 * because the relations and columns are absent, not because this assertion relaxed: what survived
 * is still pinned column for column, and an unrelated change that widened or narrowed it would
 * still fail here.
 *
 * `0545_criterion_confirmation` then added `satisfied_by` (TASKS or CONFIRMATION, owner decision
 * 2026-11-11): how the criterion is met, authored with its text and folded into its revision and
 * hashes. It names no verification subject and guards nothing, so it is pinned here with the rest.
 */
const PROJECT_ACCEPTANCE_COLUMNS: Readonly<Record<string, string>> = {
  project_acceptance_criterion_definition:
    'id:uuid!, project_id:uuid!, ordinal:integer!, text:text!, revision:integer!, content_hash:character(64)!, created_at:timestamp(3) without time zone!, updated_at:timestamp(3) without time zone!, verification_method:text!, completion_criterion_override_reason:text, semantic_revision:integer!, semantic_hash:character(64)!, satisfied_by:criterion_satisfied_by!',
};

interface World {
  db: PrismaClient;
  tasks: TasksService;
  sessions: SessionsService;
}

function connect(): World {
  const db = prismaClientFor(URL!);
  const prisma = db as unknown as PrismaService;
  const publishes = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const sessions = new SessionsService(
    prisma,
    { notifySessionQueued: () => undefined } as unknown as QueueService,
    publishes,
  );
  return { db, tasks: new TasksService(prisma, sessions, publishes), sessions };
}

async function connectSql(): Promise<Client> {
  assertCoordinatorPgUrlIsIsolated(URL);
  const client = new Client({ connectionString: URL });
  await client.connect();
  await verifyCoordinatorPgIdentity(client);
  return client;
}

async function empty(sql: Client): Promise<void> {
  await verifyCoordinatorPgIdentity(sql);
  await sql.query(`
    TRUNCATE "run_event", "conversation_turn", "task", "session", "workspace", "runner",
             "project_runtime", "project", "user" RESTART IDENTITY CASCADE
  `);
}

async function owner(db: PrismaClient, label: string) {
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  await db.user.create({
    data: {
      id: ownerId, email: `${label}-${RUN}-${ownerId}@removal.invalid`, name: label,
      passwordHash: 'x',
    },
  });
  await db.runner.create({
    data: {
      id: runnerId, ownerId, name: `${label}-runner`, tokenHash: `hash-${runnerId}`,
      status: RunnerStatus.ONLINE, capabilities: [], capabilitiesReportedAt: new Date(),
    },
  });
  await db.workspace.create({
    data: { id: workspaceId, ownerId, runnerId, name: `${label}-agent`, enabled: true },
  });
  return { ownerId, runnerId, workspaceId };
}

// (a) --------------------------------------------------------------------------------------------
suite('(a) the installed database has neither 0207 trigger nor either of its functions', async (t) => {
  const client = await connectSql();
  t.after(async () => { await client.end(); });

  for (const [table, trigger] of DROPPED_TRIGGERS) {
    const present = await client.query(
      `SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
        WHERE NOT t.tgisinternal AND c.relname = $1 AND t.tgname = $2`,
      [table, trigger],
    );
    assert.equal(present.rowCount, 0, `${trigger} must be gone from ${table}`);
  }
  for (const fn of DROPPED_FUNCTIONS) {
    const present = await client.query(
      `SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND p.proname = $1`,
      [fn],
    );
    assert.equal(present.rowCount, 0, `${fn}() must be dropped, not left unreachable`);
  }
  // No surviving body may call one either: plpgsql binds its callee at run time, so a caller left
  // behind would compile and then fail on first fire.
  const callers = await client.query(`
    SELECT n.nspname || '.' || p.proname AS name
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname NOT IN ('pg_catalog','information_schema')
       AND (p.prosrc LIKE '%session\\_verification\\_subject\\_guard%'
            OR p.prosrc LIKE '%task\\_verification\\_subject\\_live\\_session\\_guard%'
            OR p.prosrc LIKE '%TASK\\_VERIFICATION\\_SUBJECT\\_LIVE\\_SESSION%')
     ORDER BY 1`);
  assert.deepEqual(callers.rows, [], 'no installed function may still reach for a dropped one');
});

suite('(a) 0130\'s similarly named guard is untouched', async (t) => {
  const client = await connectSql();
  t.after(async () => { await client.end(); });

  const trigger = await client.query(
    `SELECT pg_get_triggerdef(t.oid) AS def FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND c.relname = 'task' AND t.tgname = 'task_verification_subject_guard'`);
  assert.equal(trigger.rowCount, 1, '0130\'s task_verification_subject_guard must still be installed');
  assert.match(trigger.rows[0].def, /BEFORE INSERT OR UPDATE OF verifies_task_id ON public\.task/);
  const body = (await client.query(
    `SELECT pg_get_functiondef('task_verification_subject_guard()'::regprocedure) AS def`,
  )).rows[0].def as string;
  assert.match(body, /TASK_VERIFICATION_SUBJECT_BUSY/);
  assert.match(body, /TASK_VERIFICATION_SUBJECT_SUPERSEDED/);
});

// (g) --------------------------------------------------------------------------------------------
suite('(g) the core tables carry exactly the triggers the inventory registers, minus 0207\'s', async (t) => {
  const client = await connectSql();
  t.after(async () => { await client.end(); });

  const installed = await client.query(`
    SELECT c.relname AS "table", t.tgname AS "trigger"
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE NOT t.tgisinternal AND n.nspname = 'public' AND c.relname = ANY($1::text[])
     ORDER BY 1, 2`, [CORE_TABLES]);
  const registered = TRIGGER_WRITE_SOURCES
    .filter((entry) => CORE_TABLES.includes(entry.table))
    .map((entry) => ({ table: entry.table, trigger: entry.trigger }))
    .sort((left, right) => (`${left.table}|${left.trigger}` < `${right.table}|${right.trigger}` ? -1 : 1));
  // Three-way tie: `db-write-inventory.spec.ts` binds this inventory to a replay of every
  // migration, and this binds the same inventory to the server that replayed them. Neither side
  // can drift alone, which is what makes "one fewer" a detectable event rather than a hand edit.
  assert.deepEqual(installed.rows, registered,
    'the core tables\' installed triggers and the inventory must be the same set');
  assert.equal(installed.rowCount, 75,
    'these four tables carried 43 triggers before 0224, 40 after it, 39 once 0226 removed '
    + '`failure_successor_task_binding_immutable` from `task`, 38 once 0227 removed '
    + '`task_executable_plan_bind` with the EXECUTABLE acceptance runtime, 35 once 0228 '
    + 'removed the two `task_judgment_verifier_*` guards and '
    + '`task_open_verification_request_carrier_guard` with the judgment machinery, 36 once '
    + '0231 added `session_source_freeze_guard` to `session` with the SOURCE snapshot, 37 once '
    + '0271 added `task_progress_epoch_advance` to `task` with the lifecycle epoch. Back to the '
    + 'same 43 the first number names, but not the same 43 — nothing was subtracted on the way, and '
    + 'two later projects put three triggers each on '
    + '`task`: 0280 added `task_list_task_count_insert`/`_delete`/`_relist` with the list\'s task '
    + 'count, and 0282 added `project_task_status_count_insert`/`_delete`/`_move` with the '
    + 'project\'s status count. 44 once 0350 added `session_request_recipient_ended` to `session`, '
    + 'which closes the session requests still waiting on a session whose run ends, 45 once '
    + '0352 added `session_request_asker_stopped`, which marks the outcomes held for an asking '
    + 'session that stopped for good, 46 once 0367 added `session_antigravity_runner_claim_guard`, '
    + 'which keeps an older control plane from claiming an Antigravity session as Claude, and 47 '
    + 'once 0370 added `task_owner_confirmation_review_reviewer_ended`, which records on the '
    + 'confirmation reviews still waiting on a session that their reviewer ended — and 46 on this '
    + 'line, where 0329 removed 0122\'s `task_dispatch_authority_derive` with the column it stamped, '
    + 'and 47 once 0377 added `session_dsh_runner_acquisition_guard` for DeepSeek Harness, and 50 '
    + 'once 0414 added `session_acquisition_engine_guard`, `session_engine_from_task_pin` and '
    + '`session_engine_immutable` with the recorded session engine, and 51 once 0426 added '
    + '`session_cursor_runner_acquisition_guard` for Cursor CLI, and 53 once 0441 added '
    + '`project_rollup_candidate_task_insert` and `project_rollup_candidate_task_update` to `task`, '
    + 'appending the tasks GET /projects has to classify itself, and 54 once 0476 added '
    + '`session_wiki_chat_space_guard` to `session`, which refuses a write that would change the '
    + 'wiki space a session is a chat of, and 64 once 0484 gave `conversation_turn`, `session` and '
    + '`task` the Open list\'s version counters (`<table>_open_list_epoch_insert`/`_update`/`_delete`, '
    + 'plus `conversation_turn_evidence_review_deadline`), which write only `open_list_epoch`, and 65 '
    + 'once 0615 added `task_fork_guard` to `task`, which refuses a rewrite of a forked task\'s start, and 66 '
    + 'once 0850 added `session_help_ask_guard` to `session`, which refuses a write that would make a session an Ask or not, '
    + 'and 67 once 1060 added `condition_ended_with_task` to `task`, which ends a task\'s condition when it is cancelled, '
    + 'done or failed, and 68 once 1490 added `session_listed_at_settle` to `session`, which sets the row\'s own '
    + '`listed_at` when it settles, and 70 once 1611 added `session_aa_turn_state_from_status` and `session_zz_phase` '
    + 'to `session`, which set the row\'s own `turn_state` and `phase` from its stored word, and 69 once 1711 '
    + 'dropped the trigger that kept the stored word with the column, and 70 once 2227 added '
    + '`session_grok_runner_acquisition_guard` to `session`, which lets a Grok Build session be claimed only by a '
    + 'runner and a request that declare Grok, and 71 once 2246 added `session_schedule_chat_guard` to `session`, '
    + 'which refuses a write that would make a session the Scheduled page chat or not, and 72 once 2304 added '
    + '`session_pi_runner_acquisition_guard` to `session`, which lets a Pi session be claimed only by a runner and a '
    + 'request that declare Pi, and 71 once 2341 dropped 0132\'s dependency revision seed from `task` with '
    + 'the revision table nothing read, and 73 once 2360 added `session_people_default` and `task_people_default`, '
    + 'which fill in who asked for a new row and who answers for it, and 75 once 2362 added '
    + '`session_visibility_changed` and `task_visibility_changed`, which announce that who sees a team\'s work changed');
  for (const [, trigger] of DROPPED_TRIGGERS) {
    assert.equal(installed.rows.some((row) => row.trigger === trigger), false);
  }
});

// (h) --------------------------------------------------------------------------------------------
suite('(h) every project_acceptance relation is unchanged, field by field', async (t) => {
  const client = await connectSql();
  t.after(async () => { await client.end(); });

  const census = await client.query(`
    SELECT c.relname AS name,
           string_agg(a.attname || ':' || format_type(a.atttypid, a.atttypmod)
                        || CASE WHEN a.attnotnull THEN '!' ELSE '' END, ', ' ORDER BY a.attnum)
             AS columns
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE n.nspname = 'public' AND c.relkind IN ('r','v') AND c.relname LIKE 'project\\_acceptance\\_%'
     GROUP BY c.relname ORDER BY 1`);
  assert.deepEqual(
    Object.fromEntries(census.rows.map((row) => [row.name, row.columns])),
    PROJECT_ACCEPTANCE_COLUMNS,
    'the acceptance wall must come through this removal with every column it went in with',
  );

  // Its own tables' guards too. The `project_acceptance_*`-named triggers that
  // sit on `project` rather than on this family are deliberately outside the assertion: they are
  // the project DONE gate, a sibling removal is entitled to change them, and failing this suite for
  // that would be the same mistake as measuring subtraction against `main...HEAD`.
  const triggers = await client.query(`
    SELECT c.relname || '|' || t.tgname AS name
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE NOT t.tgisinternal AND n.nspname = 'public'
       AND c.relname LIKE 'project\\_acceptance\\_%'
     ORDER BY 1`);
  assert.deepEqual(triggers.rows.map((row) => row.name), [
    // Two. Ten when this file was written, minus
    // `project_acceptance_run|project_acceptance_run_closure_guard`, which 0227 removed with
    // 0215's closing move, minus the seven that stood on the four judgment relations 0229 dropped.
    // Each is a later and separate account-owner decision, and none of them is this removal's.
    // 0484 then added the Open list's three version counters, which guard nothing.
    'project_acceptance_criterion_definition|project_acceptance_criterion_definition_open_list_epoch_delete',
    'project_acceptance_criterion_definition|project_acceptance_criterion_definition_open_list_epoch_insert',
    'project_acceptance_criterion_definition|project_acceptance_criterion_definition_open_list_epoch_update',
    'project_acceptance_criterion_definition|project_acceptance_definition_normalize',
    'project_acceptance_criterion_definition|zz_project_completion_contract_definition',
  ]);
});

// (d) --------------------------------------------------------------------------------------------
suite('(d) ordinary session creation, the status transitions and context attachment still work', async (t) => {
  const sql = await connectSql();
  const { db, tasks } = connect();
  t.after(async () => { await db.$disconnect(); await sql.end(); });
  await empty(sql);

  const { ownerId, runnerId, workspaceId } = await owner(db, 'session-writes');
  const task = await tasks.create(ownerId, { title: 'dispatch me', assigneeId: workspaceId });

  // A plain task-work INSERT — the exact shape `session_verification_subject_guard_insert` fired
  // on, and the one that read `task` to answer.
  const sessionId = randomUUID();
  await db.session.create({
    data: {
      id: sessionId, ownerId, creatorId: ownerId, taskId: task.id, workspaceId,
      assignedRunnerId: runnerId, title: 'work', prompt: 'work', provider: 'claude',
      turnState: 'QUEUED', dispatchOrigin: SessionDispatchOrigin.USER, startsTaskWork: true,
    },
  });
  // ...and every transition the UPDATE guard fired on: status, and starts_task_work itself.
  for (const status of [RunStatus.RUNNING, RunStatus.AWAITING_INPUT, RunStatus.RUNNING]) {
    const moved = await db.session.update({ where: { id: sessionId }, data: { turnState: turnStateOfWord(status) } });
    assert.equal(wordOf(moved), status);
  }
  const relinked = await db.session.update({
    where: { id: sessionId }, data: { startsTaskWork: false },
  });
  assert.equal(relinked.startsTaskWork, false);
  await db.session.update({ where: { id: sessionId }, data: { startsTaskWork: true } });

  // Attaching context: the coordinator-context columns 0208 added and this task keeps. They are
  // read on every delivery and written on turn completion, so a session that cannot carry them is
  // a session whose coordinator loses its standing instructions.
  const projectId = randomUUID();
  await db.project.create({
    data: {
      id: projectId, ownerId, title: 'context attach',
      coordinatorSessionId: sessionId, coordinatorWorkspaceId: workspaceId,
    },
  });
  await db.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
  const attached = await db.session.update({
    where: { id: sessionId },
    data: {
      inboxLeaseGeneration: randomUUID(),
      coordinatorContextEpoch: 41,
      coordinatorContextAckKey: 'a'.repeat(64),
    },
  });
  assert.equal(attached.coordinatorContextEpoch, 41);
  assert.equal(attached.coordinatorContextAckKey, 'a'.repeat(64));
  // A newer compaction boundary invalidates the acknowledgement, which is the whole protocol.
  const compacted = await db.session.update({
    where: { id: sessionId },
    data: { coordinatorContextEpoch: 77, coordinatorContextAckKey: null },
  });
  assert.equal(compacted.coordinatorContextEpoch, 77);
  assert.equal(compacted.coordinatorContextAckKey, null);

  // The real dispatch door, which is what a person pressing Execute reaches.
  await db.session.update({ where: { id: sessionId }, data: { deletedAt: new Date() } });
  const answer = await tasks.execute(ownerId, task.id) as {
    ok: boolean; sessionId?: string; skipped?: string;
  };
  assert.equal(answer.ok, true, `execute refused: ${JSON.stringify(answer)}`);
  const dispatched = await db.session.findUniqueOrThrow({ where: { id: answer.sessionId! } });
  assert.equal(dispatched.taskId, task.id);
  assert.equal(dispatched.startsTaskWork, true);
  assert.equal(dispatched.coordinatorContextEpoch, 0, 'and a fresh session starts at epoch zero');
});

// (e) --------------------------------------------------------------------------------------------
suite('(e) conversation turns still write, including the coordinator-context stamp', async (t) => {
  const sql = await connectSql();
  const { db, tasks } = connect();
  t.after(async () => { await db.$disconnect(); await sql.end(); });
  await empty(sql);

  const { ownerId, runnerId, workspaceId } = await owner(db, 'turn-writes');
  const task = await tasks.create(ownerId, { title: 'turns', assigneeId: workspaceId });
  const sessionId = randomUUID();
  await db.session.create({
    data: {
      id: sessionId, ownerId, creatorId: ownerId, taskId: task.id, workspaceId,
      assignedRunnerId: runnerId, title: 'turns', prompt: 'turns', provider: 'claude',
      turnState: 'IN_FLIGHT', dispatchOrigin: SessionDispatchOrigin.USER, startsTaskWork: true,
    },
  });

  const turnId = randomUUID();
  await db.conversationTurn.create({
    data: {
      id: turnId, sessionId, seq: 1, clientTurnId: `message:${turnId}`, kind: 'message',
      content: 'do the work', status: 'PENDING',
    },
  });
  const contextKey = 'b'.repeat(64);
  const leased = await db.conversationTurn.update({
    where: { id: turnId },
    data: {
      status: 'IN_FLIGHT', deliveredAt: new Date(), leaseGeneration: randomUUID(),
      coordinatorContextKey: contextKey,
    },
  });
  assert.equal(leased.status, 'IN_FLIGHT');
  assert.equal(leased.coordinatorContextKey, contextKey);
  const answered = await db.conversationTurn.update({
    where: { id: turnId }, data: { status: 'ANSWERED', answeredAt: new Date() },
  });
  assert.equal(answered.status, 'ANSWERED');
  assert.equal(answered.coordinatorContextKey, contextKey,
    'the stamp survives completion — it is what the acknowledgement is compared against');
});

// (f) --------------------------------------------------------------------------------------------
suite('(f) verification tasks are still created and dispatched, and the rule still holds', async (t) => {
  const sql = await connectSql();
  const { db, tasks } = connect();
  t.after(async () => { await db.$disconnect(); await sql.end(); });
  await empty(sql);

  const { ownerId, runnerId, workspaceId } = await owner(db, 'verification');
  const projectId = randomUUID();
  await db.project.create({ data: { id: projectId, ownerId, title: 'verification' } });
  await db.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });

  const subject = await tasks.create(ownerId, {
    title: 'subject', projectId, assigneeId: workspaceId,
  });
  // Creating the check and pointing it at its subject: `verifies_task_id` is what 0130's kept
  // guard polices, and what 0207's dropped one also read.
  const verifier = await tasks.create(ownerId, {
    title: 'verifier', projectId, assigneeId: workspaceId, verifiesTaskId: subject.id,
  });
  assert.equal(verifier.verifiesTaskId, subject.id);

  // A live task-work session on the subject, and then the shape change 0207's `task` trigger
  // refused outright. It is allowed now: the transition is bookkeeping, and the service door — not
  // the database — is what decides whether such a task may acquire work.
  const liveId = randomUUID();
  await db.session.create({
    data: {
      id: liveId, ownerId, creatorId: ownerId, taskId: subject.id, workspaceId,
      assignedRunnerId: runnerId, title: 'live', prompt: 'live', provider: 'claude',
      turnState: 'IN_FLIGHT', dispatchOrigin: SessionDispatchOrigin.USER, startsTaskWork: true,
    },
  });
  const becameSubject = await db.task.update({
    where: { id: subject.id },
    data: {
      completionCriterion: TaskCompletionCriterion.VERIFICATION,
      completionPolicy: TaskCompletionPolicy.VERIFICATION_PASSED,
    },
  });
  assert.equal(becameSubject.completionCriterion, TaskCompletionCriterion.VERIFICATION);
  assert.equal(becameSubject.verifiesTaskId, null);

  // The rule 0207 duplicated, still enforced where it was always enforced: Run Now refuses, and
  // it refuses by name rather than by dropping the request.
  await assert.rejects(
    tasks.execute(ownerId, subject.id),
    /completed by its independent verifier/,
  );
  // And the Ready predicate every other surface shares agrees.
  const runnable = await db.$queryRawUnsafe<Array<{ runnable: boolean }>>(
    `SELECT (${MANUAL_RUNNABLE}) AS runnable FROM "task" t WHERE t."id" = $1::uuid`,
    subject.id,
  );
  assert.deepEqual(runnable, [{ runnable: false }]);

  // The check itself has work of its own, and dispatching it still works end to end.
  await db.session.update({ where: { id: liveId }, data: { deletedAt: new Date() } });
  const answer = await tasks.execute(ownerId, verifier.id) as { ok: boolean; sessionId?: string };
  assert.equal(answer.ok, true, `dispatching the verifier was refused: ${JSON.stringify(answer)}`);
  const dispatched = await db.session.findUniqueOrThrow({ where: { id: answer.sessionId! } });
  assert.equal(dispatched.taskId, verifier.id);
  assert.equal(dispatched.startsTaskWork, true);
});

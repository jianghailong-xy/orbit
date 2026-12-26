import { Prisma } from '@prisma/client';
import { runnerTakesSessionSql } from '../runners/added-runner';
import { sessionHeldSql } from './session-release';
import { SPAWN_TREE_RUNNER_RESERVE } from './session-scheduling';

/**
 * The spawn-tree cap, as SQL, in one place.
 *
 * Two callers need to agree on it exactly: the claim queue, which uses it to decide whether a
 * queued session may take a slot, and the session list, which uses it to tell a waiting user
 * *why* their session has not started. Written twice they would drift, and the failure is
 * silent and expensive — the UI would confidently name the wrong gate, which is worse than the
 * "Waiting for a free slot" it replaced. So both compose these fragments instead.
 *
 * Every fragment takes its table aliases as raw SQL because the two queries name the session
 * table differently, and neither may bind an alias as a parameter.
 *
 * An active turn, the one thing that holds a slot, is the turn state IN_FLIGHT (what RUNNING said), and a turn still
 * owed is QUEUED or IN_FLIGHT (PENDING or RUNNING, docs/session-status-retirement-plan.md §1.4).
 * Test the held predicate separately so the planner can use the indexes on the stored turn state.
 * `phase` is never read here: it is RUNNING for a background job too.
 */
const inFlight = (alias: string): Prisma.Sql =>
  Prisma.sql`${sessionHeldSql(alias)} AND ${Prisma.raw(alias)}."turn_state" = 'IN_FLIGHT'`;

/**
 * How many active turns a spawn tree currently holds, NOT counting supervisors.
 *
 * A supervisor — a session with a child still queued or running — is exempt because
 * session_create(wait) blocks the parent's tool call while the parent stays RUNNING. Charging
 * it against the cap its own child must draw from is a thread-pool deadlock: fill the cap with
 * waiters and no child is ever claimable, every wait times out, and each parent is handed back
 * a child still sitting in PENDING as though the work were merely slow. The NOT EXISTS is
 * precisely that blocking condition, so the exemption covers exactly the rows that can
 * deadlock and releases itself the moment the child settles.
 *
 * `sessionAlias` is the row whose tree is being measured.
 */
export function treeActiveTurns(sessionAlias: string): Prisma.Sql {
  const s = Prisma.raw(sessionAlias);
  return Prisma.sql`(
    SELECT count(*) FROM "session" tree
    WHERE tree."root_session_id" = ${s}."root_session_id"
      AND ${inFlight('tree')}
      AND NOT EXISTS (
        SELECT 1 FROM "session" child
        WHERE child."parent_session_id" = tree.id
          AND ${sessionHeldSql('child')}
          AND child."turn_state" IN ('QUEUED', 'IN_FLIGHT')
      )
  )`;
}

/**
 * The most active turns one tree may hold on a runner.
 *
 * A share of that machine's capacity rather than an absolute count: the scarce resource is a
 * slot on this runner, and a fixed number knows nothing about how many there are — the same
 * constant is meaningless on a 2-slot runner and absurdly tight on a 64-slot one.
 *
 * Deliberately generous, because it is not what produces fairness. Claim order is (a tree
 * already holding slots is picked last), and unlike a ceiling that is work-conserving. The
 * ceiling only guarantees what ordering cannot: a newcomer gets a first slot without waiting
 * out someone else's long turn.
 *
 * `runnerIdSql` is however the calling query names the runner — a bound id in the claim, a
 * joined column in the list.
 */
export function treeCeiling(runnerIdSql: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`GREATEST(
    1,
    (SELECT r."max_concurrent" FROM "runner" r WHERE r.id = ${runnerIdSql})
      - ${SPAWN_TREE_RUNNER_RESERVE}
  )`;
}

/** Active turns already held on a runner. A slot is an active turn, not a warm process. */
export function runnerActiveTurns(runnerIdSql: Prisma.Sql, exceptSessionSql?: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(
    SELECT count(*) FROM "session" active
    WHERE active."assigned_runner_id" = ${runnerIdSql}
      ${exceptSessionSql ? Prisma.sql`AND active.id <> ${exceptSessionSql}` : Prisma.empty}
      AND ${inFlight('active')}
  )`;
}

/**
 * Sessions on a runner that run no turn but hold one of its slots through a background job: open
 * (held), not IN_FLIGHT, and named by the runner's last beat (runner_presence.background_job_session_ids,
 * migration 0780; runners/runner-background-holders.ts). The runner itself admits against turns
 * plus these (src/runner-go/session_pool.go), so a count of turns alone reads a full machine as
 * having room. The queued explanation reads it, and so do both claims: the ordinary claim takes a
 * session only while turns plus these leave a slot — counted by turns alone, a full runner was handed
 * a claim it could not start, which read RUNNING ("Getting the session ready") on a runner that was
 * full — and Run now's overflow claim may go past the limit only up to max + burst of what the runner
 * admits against. Ask it only of a runner known to be online: a stale presence row still names the
 * holders of its last beat.
 *
 * exceptSessionSql leaves one session's own jobs out, as the runner leaves out those of the session it
 * is admitting (canAdmitTurnLocked): a queued session's own build does not keep its next message waiting.
 */
export function runnerBackgroundHeldSessions(runnerIdSql: Prisma.Sql, exceptSessionSql?: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(
    SELECT count(*) FROM "session" held
    WHERE held."assigned_runner_id" = ${runnerIdSql}
      ${exceptSessionSql ? Prisma.sql`AND held.id <> ${exceptSessionSql}` : Prisma.empty}
      AND ${sessionHeldSql('held')}
      AND held."turn_state" IS DISTINCT FROM 'IN_FLIGHT'
      -- Compare to the array value so the listed IDs can drive primary-key lookups.
      AND held.id = ANY(COALESCE(
        (SELECT p."background_job_session_ids" FROM "runner_presence" p
          WHERE p."runner_id" = ${runnerIdSql}),
        '{}'::uuid[]
      ))
  )`;
}

/**
 * Runner slots occupied by executing SubAgents beyond active session turns (local non-exempt and
 * remote SubAgents hosted on this runner), reported on each beat into runner_presence.subagent_slots
 * (migration 2254; src/runner-go/session_pool.go subagentSlotsLocked).
 */
export function runnerSubagentSlots(runnerIdSql: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`COALESCE(
    (SELECT p."subagent_slots" FROM "runner_presence" p
      WHERE p."runner_id" = ${runnerIdSql}),
    0
  )`;
}

/**
 * How many SubAgents are currently waiting in FIFO order for a slot on this runner,
 * reported on each beat into runner_presence.queued_subagent_run_ids (migration 2267).
 */
export function runnerQueuedSubagents(runnerIdSql: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`COALESCE(
    (SELECT cardinality(p."queued_subagent_run_ids")::int FROM "runner_presence" p
      WHERE p."runner_id" = ${runnerIdSql}),
    0
  )`;
}

/** Active turns already held by a batch run. Same active-turn semantics, user-chosen cap. */
export function batchActiveTurns(sessionAlias: string): Prisma.Sql {
  const s = Prisma.raw(sessionAlias);
  return Prisma.sql`(
    SELECT count(*) FROM "session" ba
    WHERE ba."batch_id" = ${s}."batch_id"
      AND ${inFlight('ba')}
  )`;
}

/** Whether session `alias` holds a Run now pass whose turn is still queued: what the overflow claim takes it on. */
export function overCapacityPassPendingSql(alias: string): Prisma.Sql {
  const s = Prisma.raw(alias);
  return Prisma.sql`(${s}."over_capacity_turn_id" IS NOT NULL AND EXISTS (
    SELECT 1 FROM "conversation_turn" pass
     WHERE pass."id" = ${s}."over_capacity_turn_id"
       AND pass."session_id" = ${s}."id"
       AND pass."status" = 'PENDING'
  ))`;
}

/**
 * Whether a person is waiting on session `alias`'s queued work: one of its PENDING turns was sent by a person from the
 * app, Feishu or DingTalk (`sender_client`, never set for a token, the CLI or another session), or it has never run and a person
 * opened it there (`opening_sender_client`: its opening has no turn until the claim lays one down). The claim gives such
 * a session the next free slot before a task's, a schedule's or another session's work. The turn arm is answered by
 * conversation_turn_person_waiting_idx (migration 2443), whose predicate is this one word for word: change both or neither.
 */
export function personWaitingSql(alias: string): Prisma.Sql {
  const s = Prisma.raw(alias);
  return Prisma.sql`(
    (${s}."started_at" IS NULL AND ${s}."opening_sender_client" IS NOT NULL)
    OR EXISTS (
      SELECT 1 FROM "conversation_turn" waiting
       WHERE waiting."session_id" = ${s}."id"
         AND waiting."status" = 'PENDING' AND waiting."sender_client" IN ('web', 'ios', 'macos', 'android', 'feishu', 'dingtalk')
    )
  )`;
}

/**
 * Whether a session a person is waiting on (personWaitingSql) is queued for runner `runnerIdSql`, which takes it: the heartbeat
 * answer's `personWaiting`. A runner told so keeps its next free slot for a claim rather than hand it to a SubAgent
 * waiting in its own queue (runner-go session_pool.go holdForPerson), which would otherwise take it first.
 */
export function runnerPersonWaitingSql(runnerIdSql: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`EXISTS (
    SELECT 1 FROM "session" pw
     WHERE pw."assigned_runner_id" = ${runnerIdSql}
       AND ${sessionHeldSql('pw')}
       AND pw."turn_state" = 'QUEUED'
       AND pw."cancel_requested_at" IS NULL
       AND pw."kind" = 'CONVERSATION'
       AND ${personWaitingSql('pw')}
       AND ${runnerTakesSessionSql(runnerIdSql, 'pw')}
  )`;
}

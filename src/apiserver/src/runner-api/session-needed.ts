import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { sessionHeldSql } from '../common/session-release';
import { sessionTurnStateSql } from '../sessions/session-turn-state';

/**
 * P(session): an open session of the runner needs a supervisor on it, a process of the runner holding it, for a reason
 * the server can see (docs/design/runner-sync-at-scale.md §3, §4). A session for which it does not hold is dormant: the
 * runner need not know it exists until the claim that brings it work, which carries the whole config. What only the
 * runner knows — jobs handed across a self-update with no host yet, events still in a session's spool — it reads by
 * `ids=` (§5.2).
 *
 * The reasons, one clause each:
 *
 *   a turn is queued or in flight      the turn state is QUEUED or IN_FLIGHT; or a conversation turn is PENDING or
 *                                      IN_FLIGHT (what the inbox hands out, and what a takeover expires)
 *   the engine generates on its own    engine_turn_active (a parked session's self-driven turn; a takeover clears it)
 *   runner-hosted background work      running_bg_shells, running_bg_jobs, running_bg_job_activity, and the runner's
 *                                      last beat naming the session (runner_presence.background_job_session_ids)
 *   SubAgents and workflows            running_subagents; a RUNNING local SubAgent run or RUNNING workflow run, which a
 *                                      takeover ends INTERRUPTED (interruptOrphanedSubagentRuns, …WorkflowRuns)
 *   an approval card being read        a PENDING approval, which a takeover collects (reapApprovalsOfReplacedSupervisor)
 *   an end to honour                   cancel_requested_at
 *   a Merge or Commit to run           merge_status or commit_status 'pending'
 *   a Merge waiting for a held branch  merge_held_at: it still goes in from this checkout's branch
 *   an import not finished             import_source_cwd
 *
 * Every column a takeover clears is one of these, so a session it would clean up after is never left out: the census in
 * session-needed.spec.ts holds each column takeoverLeases and takeoverLeasesBatch read or write to being named here, or
 * to a reason it is not (TAKEOVER_COLUMNS). Generous on purpose: a session named that needs nothing costs the runner a
 * cold supervisor, while one left out is cleaned up only when its next claim takes it over.
 *
 * `options.queuedTurnIsNoReason` is P without the queued turn (turn state QUEUED, a PENDING conversation turn): the
 * attach list's reading, since that turn reaches the runner as a claim, which takes a dormant session over and starts
 * its supervisor, and attaching it first costs a second takeover. P itself, for scope=needed at startup, keeps it.
 *
 * `alias` names the session row of the query this goes into (a constant, never input), which reads held rows already;
 * the clause reads held anyway, so it never names a released one.
 *
 * Without an index on its columns it is a filter over every open row of the runner (design §8, decided in step 3):
 * 88 ms over 65,387 rows on the scale VM. The runner's presence is read by its primary key, one row per session
 * examined: the uncorrelated list of every runner's background sessions this once was is a Materialize over the whole
 * runner_presence table when it is too large to hash (150,000 estimated rows against a 4 MB work_mem), so each query
 * read 15,000 rows however few sessions the runner had (design §10.2 question 6, 2026-11-30).
 */
export function sessionNeededSql(alias: string, options: { queuedTurnIsNoReason?: boolean } = {}): Prisma.Sql {
  const s = Prisma.raw(alias);
  // The attach list's P (readAttachSessionIds): a queued turn reaches the runner as a claim, which takes the session
  // over itself, so a turn QUEUED or PENDING is no reason there. Every other clause is the same text as P's.
  const turnStates = options.queuedTurnIsNoReason ? Prisma.sql`('IN_FLIGHT')` : Prisma.sql`('QUEUED', 'IN_FLIGHT')`;
  const turnStatuses = options.queuedTurnIsNoReason ? Prisma.sql`('IN_FLIGHT')` : Prisma.sql`('PENDING', 'IN_FLIGHT')`;
  return Prisma.sql`(${sessionHeldSql(alias)} AND (
    ${sessionTurnStateSql(alias)} IN ${turnStates}
    OR ${s}."engine_turn_active"
    OR cardinality(${s}."running_bg_shells") > 0
    OR cardinality(${s}."running_bg_jobs") > 0
    OR ${s}."running_bg_job_activity" <> '{}'::jsonb
    OR cardinality(${s}."running_subagents") > 0
    OR ${s}."cancel_requested_at" IS NOT NULL
    OR ${s}."merge_status" = 'pending'
    OR ${s}."merge_held_at" IS NOT NULL
    OR ${s}."commit_status" = 'pending'
    OR ${s}."import_source_cwd" IS NOT NULL
    OR EXISTS (
      SELECT 1 FROM "conversation_turn" t
      WHERE t."session_id" = ${s}."id" AND t."status" IN ${turnStatuses}
    )
    OR EXISTS (SELECT 1 FROM "approval" a WHERE a."session_id" = ${s}."id" AND a."status" = 'PENDING')
    OR EXISTS (
      SELECT 1 FROM "subagent_run" r
      WHERE r."session_id" = ${s}."id" AND r."status" = 'RUNNING' AND r."target_runner_id" IS NULL
    )
    OR EXISTS (SELECT 1 FROM "subagent_workflow_run" w WHERE w."session_id" = ${s}."id" AND w."status" = 'RUNNING')
    OR EXISTS (
      SELECT 1 FROM "runner_presence" p
      WHERE p."runner_id" = ${s}."assigned_runner_id" AND ${s}."id" = ANY(p."background_job_session_ids")
    )
  ))`;
}

/** The most sessions one heartbeat answer's attachSessionIds names: what one GET /runner/sessions/reclaim?ids= reads. */
export const ATTACH_SESSION_IDS_MAX = 200;

/**
 * The heartbeat answer's attachSessionIds (docs/design/runner-sync-at-scale.md §5.3): the open sessions of the runner P
 * holds for that the beating process does not supervise, as the beat's supervisedSessionIds say until the server holds
 * that set (§5.5). A Merge, a Commit or an end on a dormant session, a set-aside or late-claimed row: each makes P hold
 * for a session no process supervises, and the list names it on every full reconcile until a beat names it supervised.
 * A session whose only reason is a queued turn is left out: its claim takes it over. At most ATTACH_SESSION_IDS_MAX, the RUNNING ones (a turn in flight) first, so a turn somebody watches is never left
 * out behind a page of pending merges; then by id, so a list cut short names the same rows from one beat to the next.
 *
 * A filter of P over the runner's open rows, without an index on P's columns (design §10.2 question 6, decided in step 3
 * on the scale VM, 2026-11-29): over 65,535 rows it is one sequential scan of 41 to 56 ms, all buffers cached (38 ms
 * mean through Prisma on full reconciles), and 34 ms to run plus 41 ms to plan with 65,403 supervised ids excluded,
 * the set a runner of today sends. A partial index on P's session columns is not used: P ORs them with EXISTS over
 * other tables, so the plan stays the scan (49 ms with the index in place); only the session columns alone use it.
 * Serving P from indexes would mean a UNION of one indexed branch per reason, and a second spelling of P beside the one
 * the census holds; for one scan at least every five minutes per runner (LINK_RECONCILE_EVERY_MS), and on each beat
 * only while the list is non-empty, it is not worth it.
 */
export async function readAttachSessionIds(
  prisma: Pick<PrismaService, '$queryRaw'>,
  runnerId: string,
  supervised: readonly string[],
): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT s."id"::text AS "id"
    FROM "session" s
    WHERE s."assigned_runner_id" = ${runnerId}::uuid
      AND s."kind" = 'CONVERSATION'
      AND ${sessionNeededSql('s', { queuedTurnIsNoReason: true })}
      AND s."id" <> ALL(${[...supervised]}::uuid[])
    ORDER BY ${sessionTurnStateSql('s')} IS NOT DISTINCT FROM 'IN_FLIGHT' DESC, s."id"
    LIMIT ${ATTACH_SESSION_IDS_MAX}
  `;
  return rows.map((row) => row.id);
}

/**
 * Every column the takeover routes (RunnerApiController.takeoverLeases, takeoverLeasesBatch) read or write, as
 * `table.column`, and what P makes of it: `inP` says which reason of sessionNeededSql reads it; `outside` why it is no
 * reason for a supervisor. A takeover clears what the process it replaces left behind, so a column it reads or clears
 * that P does not name is either state of the dead process that a dormant session could still carry — a reason missing
 * from P — or one of the few columns below that say who owns or what runs the session. session-needed.spec.ts runs both
 * routes and refuses a column that is in neither list, and an `inP` column that sessionNeededSql does not read.
 */
export const TAKEOVER_COLUMNS: Record<string, { inP: string } | { outside: string }> = {
  'session.finished_at': { inP: 'held: P reads open sessions only' },
  'session.turn_state': { inP: 'a turn queued or in flight' },
  'session.engine_turn_active': { inP: 'the engine generates on its own; a takeover clears it' },
  'session.running_bg_shells': { inP: 'runner-hosted background work; a takeover clears it' },
  'session.running_bg_jobs': { inP: 'runner-hosted background work; a takeover clears it' },
  'session.running_bg_job_activity': { inP: 'runner-hosted background work; a takeover clears it' },
  'session.running_subagents': { inP: 'SubAgents the session hosts; a takeover clears it' },
  'session.merge_status': { inP: 'a Merge to run: the takeover refuses while one may be executing' },
  'session.commit_status': { inP: 'a Commit to run: the takeover refuses while one may be executing' },
  'session.import_source_cwd': { inP: 'an import not finished (read by the takeover for the word it answers)' },
  'conversation_turn.status': { inP: 'a turn in flight, whose lease a takeover expires' },
  'approval.status': { inP: 'a PENDING card, which a takeover collects' },
  'subagent_run.status': { inP: 'a RUNNING SubAgent run, which a takeover ends' },
  'subagent_run.target_runner_id': { inP: 'only a local run ends with the process; a remote one is not the session\'s' },
  'subagent_workflow_run.status': { inP: 'a RUNNING workflow run, which a takeover ends' },
  'session.cancel_requested_at': {
    inP: 'an end to honour: read beside end_reason to hand a session ended for a machine move its attempt',
  },

  'session.id': { outside: 'identity' },
  'session.owner_id': { outside: 'identity: whose session it is, which on a runner added to a team is not always the runner owner\'s' },
  'session.assigned_runner_id': { outside: 'scope: the reclaim reads the calling runner\'s sessions alone' },
  'session.provider_builtin': { outside: 'which engine runs the session, not work for one' },
  'session.inbox_lease_owner': {
    outside: 'the lease a takeover rotates: a dormant session keeps a dead process\'s, safely (design §5.2)',
  },
  'session.inbox_lease_generation': { outside: 'the lease fence a takeover rotates, as inbox_lease_owner' },
  'session.end_reason': { outside: 'the word of a released row; P reads held rows' },
  'session.last_turn_outcome': { outside: 'the word of a released row; P reads held rows' },
  'session.started_at': { outside: 'the word of a released row; P reads held rows' },
  'session.kind': { outside: 'a LANDING is never a runner\'s work; the reclaim reads CONVERSATION rows alone' },
  'session.merge_operation_id': { outside: 'judges a pending Merge, which merge_status names' },
  'session.merge_operation_owner': { outside: 'judges a pending Merge, which merge_status names' },
  'session.merge_requested_at': { outside: 'judges a pending Merge, which merge_status names' },
  'session.commit_operation_id': { outside: 'judges a pending Commit, which commit_status names' },
  'session.commit_operation_owner': { outside: 'judges a pending Commit, which commit_status names' },
  'session.commit_requested_at': { outside: 'judges a pending Commit, which commit_status names' },
  'project_landing.session_id': { outside: 'the word of a released LANDING row' },
  'project_landing.settled_as': { outside: 'the word of a released LANDING row' },
  'inbox_lease_generation.generation': { outside: 'the retired lease generation the takeover records' },
  'inbox_lease_generation.session_id': { outside: 'the retired lease generation the takeover records' },
  'inbox_lease_generation.lease_owner': { outside: 'the retired lease generation the takeover records' },
  'inbox_lease_generation.retired_at': { outside: 'the retired lease generation the takeover records' },
  'conversation_turn.session_id': { outside: 'the join key' },
  'conversation_turn.lease_deadline_at': { outside: 'written on the in-flight turns P names by status' },
  'conversation_turn.kind': { outside: 'a takeover expires message and shell turns; P names an in-flight turn of any kind' },
  'approval.id': { outside: 'identity of the cards a takeover collects' },
  'subagent_run.id': { outside: 'identity of the runs a takeover ends' },
  'subagent_workflow_run.id': { outside: 'identity of the runs a takeover ends' },
  'approval.session_id': { outside: 'the join key' },
  'approval.message': { outside: 'written on the PENDING cards P names by status' },
  'subagent_run.session_id': { outside: 'the join key' },
  'subagent_run.result_summary': { outside: 'written on the RUNNING runs P names by status' },
  'subagent_run.ended_at': { outside: 'written on the RUNNING runs P names by status' },
  'subagent_run.wake_owed': { outside: 'written on the RUNNING runs P names by status' },
  'subagent_run.workflow_run_id': { outside: 'written on the RUNNING runs P names by status' },
  'subagent_workflow_run.session_id': { outside: 'the join key' },
  'subagent_workflow_run.ended_at': { outside: 'written on the RUNNING runs P names by status' },
  'subagent_workflow_run.wake_owed': { outside: 'written on the RUNNING runs P names by status' },
  'subagent_workflow_run.error': { outside: 'written on the RUNNING runs P names by status' },
  'session_machine_move.operation_id': {
    outside: 'the machine-move attempt token the takeover hands back for the release to push under; the end it belongs to is cancel_requested_at',
  },
  'session_machine_move.session_id': { outside: 'the join key' },
  'session_machine_move.runner_id': { outside: 'scope: only the calling runner\'s attempt is handed back' },
  'session_machine_move.phase': { outside: 'only an attempt waiting on this release; nothing a process left behind' },
  'session_machine_move.expires_at': { outside: 'only an attempt still live; nothing a process left behind' },
};

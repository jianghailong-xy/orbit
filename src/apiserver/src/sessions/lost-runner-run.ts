import { AgentProvider } from '@orbit/shared';
import { Prisma } from '@prisma/client';

import { isTerminalResumeHandoffOwner, retireSessionInboxGeneration } from '../common/session-inbox-fence';
import { sessionEngine, type SessionEngineFacts } from '../providers/session-engine';
import { turnStateOf, type TurnStateFacts } from './session-turn-state';

/**
 * An auto-run task's run HELD for its lost runner (project "Runner disconnects keep their work", plan step 4;
 * docs/runner-link-design.md §15.19).
 *
 * The reaper used to release the run of an auto-run task whose runner went silent with a turn in flight, `runner
 * offline`, and reclaim its task; the task scheduler then started a new session, which is a new worktree and a new
 * branch, with the old one's uncommitted work left behind. Now, at the silence deadline (reaper.service.ts, the hold in
 * `forceFinalize`), the run stays HELD — `finished_at` NULL, so it still holds its task's one execution claim
 * (`session_task_execution_claim_idx_finished_at`, migration 1426) — and:
 *
 *  - its turn fails `runner offline` and the session parks, its queue drained as a reap drains it;
 *  - its retry is armed (`retry_at`), the auto-retry's, as for a session of a task that does not auto-run;
 *  - its inbox lease is reserved for a claim (a terminal resume's handoff owner, common/session-inbox-fence.ts), so the
 *    engine process that held it is told its lease is lost when it reconnects, its events are refused as revivable
 *    (runner-api/link-events.ts `sessionRevivable`) and kept in its spool, and the claim that brings the run its next
 *    turn takes the lease over as a revive's claim does;
 *  - `runner_lost_at` is written (migration 1880): the clock the auto-retry waits on and the mark below.
 *
 * Then whichever comes first:
 *
 *  - the runner returns while the retry is armed: the auto-retry re-sends on THIS session (AutoRetryService), and the
 *    runner keys a checkout by session id, so the run goes on in the same worktree and branch, and its spool is sent;
 *  - the retry is spent — the runner silent for MAX_OFFLINE_WAIT_MS, the auto-retry's 30-minute give-up (60 minutes
 *    for an Orbit Cloud runner, MANAGED_RUNNER_OFFLINE_WAIT_MS), or the retry turned off: the task scheduler starts a replacement (TasksService.replaceLostRuns), and the old run is released
 *    by `releaseLostRun` in the transaction that inserts the replacement's session. Until then the scheduler stands
 *    aside (RUN_RETRY_ARMED): every scan of it asks that nothing holds the task, and this run does. A runner present
 *    again by the time that pass reaches the run still came back first: the pass arms its retry again instead, and
 *    the same session resumes.
 *
 * "Held for its lost runner" is read off four facts together, so that whatever path moves the run on ends it without
 * having to know about it: `runner_lost_at` set, held, parked (no turn queued or in flight), and the inbox lease still
 * reserved for a claim. A turn queued on it is no longer parked; a runner process taking it over holds its lease; a
 * release is not held. The column itself is left where it is, except by a revive (SessionsService.resume), which clears
 * it: kept on the row a replacement released, it says why that run was released.
 */

/** The facts `isHeldForLostRunner` reads. */
export interface LostRunnerRunFacts extends TurnStateFacts {
  runnerLostAt: Date | string | null;
  inboxLeaseOwner: string | null;
}

/** The columns `isHeldForLostRunner` reads, for a Prisma `select`. */
export const LOST_RUNNER_RUN_SELECT = {
  finishedAt: true,
  turnState: true,
  runnerLostAt: true,
  inboxLeaseOwner: true,
} as const;

/** Whether this session is an auto-run task's run held for its lost runner (see the top of this file). */
export function isHeldForLostRunner(session: LostRunnerRunFacts): boolean {
  return session.runnerLostAt != null
    && session.finishedAt == null
    && turnStateOf(session) === null
    && isTerminalResumeHandoffOwner(session.inboxLeaseOwner);
}

/**
 * `isHeldForLostRunner` as SQL on the session row named `alias` (a constant, never input). The lease reserved for a
 * claim is the version nibble a terminal resume's handoff owner carries (newTerminalResumeHandoffOwner): the fifteenth
 * character of the UUID's text. `runner_lost_at IS NOT NULL AND finished_at IS NULL` is the predicate of
 * `session_runner_lost_held_idx` (migration 1880), stated so the planner can use it.
 */
export function heldForLostRunnerSql(alias: string): Prisma.Sql {
  const s = Prisma.raw(alias);
  return Prisma.sql`(${s}."runner_lost_at" IS NOT NULL AND ${s}."finished_at" IS NULL AND ${s}."turn_state" IS NULL
    AND substr(${s}."inbox_lease_owner"::text, 15, 1) = '5')`;
}

/** The engines whose inbox lease the database guards by engine (guard_<engine>_runner_acquisition, migration 0377 on). */
const LEASE_GUARDED_ENGINES: ReadonlySet<AgentProvider> = new Set([
  AgentProvider.DSH, AgentProvider.CURSOR, AgentProvider.GROK, AgentProvider.PI,
]);

/**
 * Before the hold's write, in its transaction: what the acquisition guards on `session` ask of whoever writes a new
 * inbox lease owner. They exempt the lease a revive reserves, but not this one, whose session was never released, and
 * a write they refuse is dropped without an error. So this declares that this replica reads the session's engine
 * (migration 0414) and, for an engine with a guard of its own, that engine too. The guard still asks the runner's
 * persisted capabilities, so a run whose runner no longer declares the engine is not held.
 *
 * False when somebody else holds the runner's row, which the guard would answer by dropping the hold: the runner may
 * be coming back at this very moment, so the caller leaves the run for its next sweep. Otherwise the row is held
 * FOR SHARE from here on, as the guard takes it. Lock order: the session row first (rank 30), then the runner's without
 * waiting, so this cannot deadlock with a runner's deletion, which takes them the other way round.
 */
export async function declareHoldLease(tx: Prisma.TransactionClient, sessionId: string): Promise<boolean> {
  await tx.$executeRaw`SELECT set_config('orbit.claim_reads_session_engine', '1', true)`;
  const [session] = await tx.$queryRaw<Array<SessionEngineFacts & { runnerId: string }>>`
    SELECT "engine", "provider", "provider_builtin" AS "providerBuiltin", "owner_id"::text AS "ownerId",
           "assigned_runner_id"::text AS "runnerId"
      FROM "session" WHERE "id" = ${sessionId}::uuid
       FOR NO KEY UPDATE`;
  const engine = session ? await sessionEngine(tx, session) : null;
  if (!engine || !LEASE_GUARDED_ENGINES.has(engine)) return true;
  const runner = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id"::text AS "id" FROM "runner" WHERE "id" = ${session.runnerId}::uuid FOR SHARE SKIP LOCKED`;
  if (runner.length === 0) return false;
  await tx.$executeRaw`SELECT set_config(${`orbit.runner_supports_${engine}`}, '1', true)`;
  return true;
}

/**
 * Of `sessionIds`, the runs of this runner that were held for it while it was lost and have since been released: the
 * heartbeat's `releasedSessionIds` (SESSION_RELEASED_V1), read only of the sessions the beat already names lease-lost.
 * `runner_lost_at` set and `finished_at` set: the hold wrote the one and `releaseLostRun` the other, in the
 * transaction of the replacement that took the run's place, and only a revive clears `runner_lost_at` — which also
 * clears `finished_at`. A run that is still held, its retry armed, is not one: its same session resumes in the same
 * checkout. The runner WIP-commits a released run's checkout before it detaches, where a takeover commits nothing.
 */
export async function readReleasedLostRuns(
  prisma: { session: { findMany: (args: Prisma.SessionFindManyArgs) => Promise<Array<{ id: string }>> } },
  runnerId: string,
  sessionIds: string[],
): Promise<string[]> {
  if (sessionIds.length === 0) return [];
  const rows = await prisma.session.findMany({
    where: {
      id: { in: sessionIds },
      assignedRunnerId: runnerId,
      sessionKind: 'CONVERSATION',
      runnerLostAt: { not: null },
      finishedAt: { not: null },
    },
    select: { id: true },
  });
  const released = new Set(rows.map((row) => row.id));
  return sessionIds.filter((id) => released.has(id));
}

/**
 * Release a run held for its lost runner, in the transaction that inserts the session replacing it (the task
 * scheduler's replacement, SessionsService.create `releasesLostRun`). True when it released it; false when the run is
 * no longer one to release, and then the insert beside this meets the run at the execution claim index, which is the
 * answer: the run was resumed, or its retry armed or claimed again, since the replacement was planned.
 *
 * Written only while the run still stands where the replacement found it: held for its lost runner, its retry neither
 * armed nor claimed (the scheduler never starts a second retry beside the run's own), no end asked, not filed away,
 * and still this task's work. The release is the reaper's, finished: `finished_at`, and `cancel_requested_at` so a
 * runner recovering from the partition is told to stop at its next heartbeat. Its failure is already on the row (the
 * hold wrote `runner offline` and the FAILED turn outcome), so it reads as released by a failure; the queue was drained
 * by the hold, and the triggers that settle what a release settles fire on this write.
 *
 * Lock order: the session row (rank 30), first in the transaction after its run request's fence and before the insert,
 * whose triggers take the project (40) and the task (50): the canonical direction (docs/postgres-lock-order.md).
 */
export async function releaseLostRun(
  tx: Prisma.TransactionClient,
  run: { sessionId: string; taskId: string },
): Promise<boolean> {
  const released = await tx.$executeRaw`
    UPDATE "session" s
       SET "finished_at" = now(),
           "cancel_requested_at" = now()
     WHERE s."id" = ${run.sessionId}::uuid
       AND s."task_id" = ${run.taskId}::uuid
       AND s."starts_task_work" = true
       AND ${heldForLostRunnerSql('s')}
       AND s."retry_at" IS NULL
       AND s."retry_claimed_at" IS NULL
       AND s."cancel_requested_at" IS NULL
       AND s."completed_at" IS NULL
       AND s."archived_at" IS NULL
       AND s."deleted_at" IS NULL`;
  if (released === 0) return false;
  // The engine generation the hold left current is tombstoned, as every release does it (a no-op when the hold already
  // did): a later revive proves it retired before installing its own.
  await retireSessionInboxGeneration(tx, run.sessionId);
  return true;
}

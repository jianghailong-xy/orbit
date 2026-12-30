import { Prisma } from '@prisma/client';
import type { RunnerIntegrationJobs, RunnerQueuedHoldReason } from '@orbit/shared';
import { seesAll, viewerFrom, visibleSql, type WorkReader } from '../auth/work-visibility';
import { RUNNER_DISK_BELOW_FLOOR, sessionDiskHoldSql } from '../common/runner-disk-gate';
import { RUNNER_MEMORY_LOW, runnerMemoryLowSql } from '../common/runner-memory-gate';
import { runnerDrainIsStop, sanitizeRunnerSelfUpdate } from '../common/runner-self-update';
import { worktreeOperationFenceSql } from '../common/session-inbox-fence';
import { sessionHeldSql } from '../common/session-release';
import { sessionWorkspaceMachineIdSql } from '../common/session-workspace-machine';
import { WORKSPACE_CLONE_FAILED, WORKSPACE_CLONING, workspaceCloneHoldSql } from '../common/workspace-clone-gate';
import type { PrismaService } from '../prisma/prisma.service';
import { baselineHoldSql } from '../projects/baseline-hold';
import { lineSyncHoldSql } from '../projects/line-sync-hold';
import {
  INTEGRATION_CLAIM_STALE_MS,
  MANAGED_RUNNER_MAX_CONCURRENT_INTEGRATION_JOBS,
  SELF_HOSTED_MAX_CONCURRENT_INTEGRATION_JOBS,
} from '../projects/project-integration-job';
import { queuedReasonSql } from '../sessions/queued-reason-sql';
import { primaryAutoMachineSql } from '../workspaces/workspace-machine';
import {
  sanitizeBackgroundJobSessionIds,
  sanitizeQueuedSubagentRunIds,
  type RunnerWithHolders,
} from './runner-background-holders';
import { runnerIsOnline, runnerOfflineSql } from './runner-presence';

/** Runner fields read by the batched capacity queries alongside `runningSessionCounts`. */
export interface RunnerForCapacity extends RunnerWithHolders {
  maxConcurrent?: number | null;
  selfUpdate?: unknown;
  managedRunner?: { id: string } | null;
  presence?: (NonNullable<RunnerWithHolders['presence']> & {
    queuedSubagentRunIds?: string[] | null;
  }) | null;
}

/** Raw per-runner result from Query A (queued sessions + hold gate flags). */
export interface QueuedSessionGateRow {
  runnerId: string;
  queuedCount: number;
  sqlOnline: boolean;
  memoryLow: boolean;
  diskBelowFloor: boolean;
  draining: boolean;
  checkoutBusy: boolean;
  limitHeld: boolean;
  runnerAtCapacity: boolean;
}

/** Raw per-runner result from Query B (active + runnable/queued integration jobs). */
export interface RunnerIntegrationJobCountRow {
  runnerId: string;
  running: number;
  queued: number;
}

/**
 * Query A (parallel to `runningSessionCounts`, zero N+1 per runner):
 * Batch-counts queued session turns assigned to any of `runners` (including `openedBy = 'LANDING_VERIFIER'`
 * Verify sessions; excluding cancelled turns, deleted sessions, and any session already counted as active
 * through an online runner's `presence.backgroundJobSessionIds`) and evaluates the existing hold gates
 * (`queuedReasonSql`, memory low, disk below floor, draining/stopping, checkout busy, tree/batch limit,
 * and runner capacity).
 */
export async function queuedSessionGatesByRunner(
  prisma: Pick<PrismaService, '$queryRaw'>,
  runners: readonly RunnerForCapacity[],
  now: number,
  reader?: WorkReader,
): Promise<Map<string, QueuedSessionGateRow>> {
  if (runners.length === 0) return new Map();
  const runnerIds = runners.map((r) => r.id);
  const visibleSession =
    reader === undefined || seesAll(viewerFrom(reader))
      ? Prisma.empty
      : Prisma.sql`AND ${visibleSql(reader, 'session', 's')}`;
  // Exclude sessions already counted in `activeSessions` via online `presence.backgroundJobSessionIds`
  // so a session with a running background job and a queued follow-up turn is never double-counted.
  const heldRunnerIds: string[] = [];
  const heldSessionIds: string[] = [];
  for (const runner of runners) {
    const ids = sanitizeBackgroundJobSessionIds(runner.presence?.backgroundJobSessionIds);
    if (ids.length > 0 && runnerIsOnline({ status: runner.status, presence: runner.presence }, now)) {
      for (const sessionId of ids) {
        heldRunnerIds.push(runner.id);
        heldSessionIds.push(sessionId);
      }
    }
  }
  const excludeHeldSql = heldSessionIds.length > 0
    ? Prisma.sql`AND NOT EXISTS (
        SELECT 1
          FROM unnest(${heldRunnerIds}::uuid[], ${heldSessionIds}::uuid[]) AS held(runner_id, session_id)
         WHERE held.runner_id = s."assigned_runner_id"
           AND held.session_id = s."id"
      )`
    : Prisma.empty;

  const rows = await prisma.$queryRaw<QueuedSessionGateRow[]>(Prisma.sql`
    WITH queued AS (
      SELECT
        s."assigned_runner_id" AS "runnerId",
        ${queuedReasonSql()} AS reason,
        ${sessionDiskHoldSql('s')} AS disk_hold,
        (${worktreeOperationFenceSql('s')} OR ${workspaceCloneHoldSql(Prisma.sql`s`)}) AS checkout_busy
      FROM "session" s
      JOIN "runner" r ON r."id" = s."assigned_runner_id"
      WHERE s."assigned_runner_id" = ANY(${runnerIds}::uuid[])
        AND ${sessionHeldSql('s')}
        AND s."turn_state" = 'QUEUED'
        AND s."kind" = 'CONVERSATION'
        AND s."cancel_requested_at" IS NULL
        AND s."deleted_at" IS NULL
        ${visibleSession}
        ${excludeHeldSql}
    ),
    queued_by_runner AS (
      SELECT
        q."runnerId",
        count(*)::int AS "queuedCount",
        bool_or(q.reason = ${RUNNER_MEMORY_LOW}::text) AS "hasMemoryLow",
        bool_or(q.reason = ${RUNNER_DISK_BELOW_FLOOR}::text OR q.disk_hold) AS "hasDiskBelowFloor",
        bool_or(q.reason = 'runner_updating') AS "hasDraining",
        bool_or(
          q.reason IN ('worktree_op_pending', ${WORKSPACE_CLONING}::text, ${WORKSPACE_CLONE_FAILED}::text)
          OR q.checkout_busy
        ) AS "hasCheckoutBusy",
        bool_or(q.reason IN ('tree_at_capacity', 'batch_at_capacity')) AS "hasLimitHeld",
        bool_or(q.reason = 'runner_at_capacity') AS "hasRunnerAtCapacity"
      FROM queued q
      GROUP BY q."runnerId"
    )
    SELECT
      r."id"::text AS "runnerId",
      COALESCE(qb."queuedCount", 0)::int AS "queuedCount",
      (NOT ${runnerOfflineSql('r')}) AS "sqlOnline",
      (NOT ${runnerOfflineSql('r')} AND (${runnerMemoryLowSql('r')} OR COALESCE(qb."hasMemoryLow", false))) AS "memoryLow",
      (NOT ${runnerOfflineSql('r')} AND COALESCE(qb."hasDiskBelowFloor", false)) AS "diskBelowFloor",
      (NOT ${runnerOfflineSql('r')} AND (r."heartbeat_draining" IS TRUE OR r."status" = 'DRAINING' OR COALESCE(qb."hasDraining", false))) AS "draining",
      (NOT ${runnerOfflineSql('r')} AND COALESCE(qb."hasCheckoutBusy", false)) AS "checkoutBusy",
      (NOT ${runnerOfflineSql('r')} AND COALESCE(qb."hasLimitHeld", false)) AS "limitHeld",
      (NOT ${runnerOfflineSql('r')} AND COALESCE(qb."hasRunnerAtCapacity", false)) AS "runnerAtCapacity"
    FROM "runner" r
    LEFT JOIN queued_by_runner qb ON qb."runnerId" = r."id"
    WHERE r."id" = ANY(${runnerIds}::uuid[])
  `);
  return new Map(rows.map((row) => [row.runnerId, row]));
}

/**
 * Combine Query A's per-runner SQL result with online `presence.queuedSubagentRunIds` to produce
 * `queuedSessions` and prioritized `queuedHoldReason` (null when `queuedSessions === 0`).
 */
export function resolveRunnerQueuedCapacity(
  runner: RunnerForCapacity,
  gate: QueuedSessionGateRow | undefined,
  activeSessions: number,
  now: number,
): { queuedSessions: number; queuedHoldReason: RunnerQueuedHoldReason | null } {
  const presenceOnline = runnerIsOnline({ status: runner.status, presence: runner.presence }, now);
  const onlineSubagentQueued = presenceOnline
    ? sanitizeQueuedSubagentRunIds(runner.presence?.queuedSubagentRunIds).length
    : 0;
  const queuedSessions = (gate?.queuedCount ?? 0) + onlineSubagentQueued;
  if (queuedSessions === 0) {
    return { queuedSessions: 0, queuedHoldReason: null };
  }
  let queuedHoldReason: RunnerQueuedHoldReason | null = null;
  if (gate) {
    if (gate.memoryLow) {
      queuedHoldReason = 'runner_memory_low';
    } else if (gate.diskBelowFloor) {
      queuedHoldReason = 'disk_below_floor';
    } else if (gate.draining) {
      queuedHoldReason = runnerDrainIsStop(sanitizeRunnerSelfUpdate(runner.selfUpdate))
        ? 'runner_stopping'
        : 'runner_updating';
    } else if (gate.checkoutBusy) {
      queuedHoldReason = 'checkout_busy';
    } else if (gate.limitHeld) {
      queuedHoldReason = 'limit_held';
    } else if (
      gate.runnerAtCapacity
      || (
        onlineSubagentQueued > 0
        && gate.sqlOnline
        && (runner.maxConcurrent ?? 0) > 0
        && activeSessions >= (runner.maxConcurrent ?? 0)
      )
    ) {
      queuedHoldReason = 'runner_at_capacity';
    }
  }
  return { queuedSessions, queuedHoldReason };
}

/**
 * Query B (parallel to `runningSessionCounts`, zero N+1 per runner):
 * Batch-counts active RUNNING integration jobs and non-held runnable QUEUED integration jobs
 * across all returned runners, matching `integration-job-relay.ts`'s runner-scoping and hold gates
 * (fresh heartbeat for RUNNING; `cancel_requested_at IS NULL`, elapsed `not_before_at`, settled task
 * work sessions, no open line-sync conflict hold, and no open baseline-red hold for QUEUED).
 */
export async function runnerIntegrationJobCounts(
  prisma: Pick<PrismaService, '$queryRaw'>,
  reader: WorkReader,
  runners: readonly Pick<RunnerForCapacity, 'id'>[],
): Promise<Map<string, { running: number; queued: number }>> {
  if (runners.length === 0) return new Map();
  const viewer = viewerFrom(reader);
  const { ownerId } = viewer;
  const visibleProject = (alias: string) =>
    seesAll(viewer)
      ? Prisma.empty
      : Prisma.sql`AND EXISTS (
          SELECT 1 FROM "project" jp
           WHERE jp."id" = ${Prisma.raw(alias)}."project_id"
             AND ${visibleSql(viewer, 'project', 'jp')}
        )`;
  const runnerIds = runners.map((r) => r.id);
  const rows = await prisma.$queryRaw<RunnerIntegrationJobCountRow[]>(Prisma.sql`
    WITH running_jobs AS (
      SELECT j."runner_id"::text AS "runnerId", count(*)::int AS running
        FROM "project_integration_job" j
       WHERE j."owner_id" = ${ownerId}::uuid
         AND j."runner_id" = ANY(${runnerIds}::uuid[])
         AND j."state" = 'RUNNING'
         ${visibleProject('j')}
         AND COALESCE(j."heartbeat_at", j."claimed_at")
             >= now() - (${INTEGRATION_CLAIM_STALE_MS}::int * interval '1 millisecond')
       GROUP BY j."runner_id"
    ),
    queued_jobs AS (
      SELECT scoped."runnerId"::text AS "runnerId", count(*)::int AS queued
        FROM (
          SELECT COALESCE(
                   wm."runner_id",
                   CASE WHEN c."session_id" IS NULL
                     THEN COALESCE(cb."authority_runner_id", coord_wm."runner_id")
                   END
                 ) AS "runnerId"
            FROM "project_integration_job" c
            LEFT JOIN "session" s ON s."id" = c."session_id"
            LEFT JOIN "workspace_machine" wm ON wm."id" = ${sessionWorkspaceMachineIdSql(Prisma.sql`s`)}
            LEFT JOIN "project_codebase" cb ON c."session_id" IS NULL AND cb."id" = c."codebase_id"
            LEFT JOIN "project" p ON c."session_id" IS NULL AND p."id" = c."project_id"
            LEFT JOIN LATERAL (${primaryAutoMachineSql(Prisma.sql`p."coordinator_workspace_id"`)}) coord_wm
              ON c."session_id" IS NULL
           WHERE c."owner_id" = ${ownerId}::uuid
             AND c."state" = 'QUEUED'
             ${visibleProject('c')}
             AND c."cancel_requested_at" IS NULL
             AND (c."not_before_at" IS NULL OR c."not_before_at" <= now())
             AND (c."kind" NOT IN ('LAND_TASK', 'STAGE_TASK', 'CHECK_PROMOTION') OR NOT EXISTS (
               SELECT 1 FROM "session" w
                 JOIN "session" jw ON jw."id" = c."session_id"
                WHERE w."task_id" = COALESCE(c."task_id", jw."task_id")
                  AND w."starts_task_work" = true
                  AND w."deleted_at" IS NULL
                  AND w."finished_at" IS NULL
             ))
             AND NOT EXISTS (
               SELECT 1 FROM "project_open_item" i
                 JOIN "project_integration_job" f ON f."id" = i."integration_job_id"
                WHERE ${lineSyncHoldSql('c')}
             )
             AND NOT EXISTS (
               SELECT 1 FROM "project_open_item" i
                 JOIN "project_integration_job" f ON f."id" = i."integration_job_id"
                WHERE ${baselineHoldSql('c')}
             )
        ) scoped
       WHERE scoped."runnerId" = ANY(${runnerIds}::uuid[])
       GROUP BY scoped."runnerId"
    )
    SELECT
      r."id"::text AS "runnerId",
      COALESCE(rj.running, 0)::int AS running,
      COALESCE(qj.queued, 0)::int AS queued
    FROM unnest(${runnerIds}::uuid[]) AS r("id")
    LEFT JOIN running_jobs rj ON rj."runnerId" = r."id"::text
    LEFT JOIN queued_jobs qj ON qj."runnerId" = r."id"::text
    WHERE COALESCE(rj.running, 0) > 0 OR COALESCE(qj.queued, 0) > 0
  `);
  return new Map(rows.map((row) => [row.runnerId, { running: row.running, queued: row.queued }]));
}

/**
 * Concurrency ceiling of the separate integration-job relay pool (matching `integration-job-relay.ts`):
 * 2 on managed Orbit Cloud runners; 2..4 clamped by `maxConcurrent` on self-hosted runners.
 */
export function integrationJobsMaxConcurrent(runner: {
  managed: boolean;
  maxConcurrent: number | null | undefined;
}): number {
  if (runner.managed) return MANAGED_RUNNER_MAX_CONCURRENT_INTEGRATION_JOBS;
  return Math.max(
    2,
    Math.min(
      runner.maxConcurrent ?? SELF_HOSTED_MAX_CONCURRENT_INTEGRATION_JOBS,
      SELF_HOSTED_MAX_CONCURRENT_INTEGRATION_JOBS,
    ),
  );
}

/** Build the `integrationJobs` summary object for one runner view. */
export function runnerIntegrationJobsView(
  runner: { managed: boolean; maxConcurrent: number | null | undefined },
  counts: { running: number; queued: number } | undefined,
): RunnerIntegrationJobs {
  return {
    running: counts?.running ?? 0,
    queued: counts?.queued ?? 0,
    maxConcurrent: integrationJobsMaxConcurrent(runner),
  };
}

/** Whether a runner has any active or queued session/SubAgent or integration-job work. */
export function hasRunnerActiveWork(input: {
  activeSessions: number;
  queuedSessions: number;
  integrationJobs: Pick<RunnerIntegrationJobs, 'running' | 'queued'>;
}): boolean {
  return (
    input.activeSessions > 0
    || input.queuedSessions > 0
    || input.integrationJobs.running > 0
    || input.integrationJobs.queued > 0
  );
}

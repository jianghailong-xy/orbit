import { sessionWorkspaceMachineIdSql } from '../common/session-workspace-machine';
import { Prisma } from '@prisma/client';
import {
  COORDINATOR_HEALTH_REASONS,
  DEFAULT_COORDINATOR_LIVENESS_WINDOW_SECONDS,
  MAX_COORDINATOR_LIVENESS_WINDOW_SECONDS,
  MIN_COORDINATOR_LIVENESS_WINDOW_SECONDS,
  type CoordinatorHealthReason,
  type DeadMansSwitchEscalation,
  type UiLanguage,
} from '@orbit/shared';
import { serverTranslator } from '../common/server-locale';

import {
  releaseWasFailure,
  releaseWasFailureSql,
  sessionHeldSql,
  type ReleaseFailureFacts,
} from '../common/session-release';
import { runnerPresenceSql, runnerPresentAt, type RunnerBeats } from '../runners/runner-presence';
import { sessionTurnStateSql, turnStateOf } from '../sessions/session-turn-state';
import { IN_FLIGHT_JOB_STATES_SQL } from './in-flight-job-states';

export {
  COORDINATOR_HEALTH_REASONS,
  DEFAULT_COORDINATOR_LIVENESS_WINDOW_SECONDS,
  MAX_COORDINATOR_LIVENESS_WINDOW_SECONDS,
  MIN_COORDINATOR_LIVENESS_WINDOW_SECONDS,
  type CoordinatorHealthReason,
  type DeadMansSwitchEscalation,
};

/**
 * Runner offline threshold for the G3 Platform Dead-Man's Switch (Agent-First Landing §8.2, R6):
 * a coordinator whose runner has been offline for more than 15 minutes triggers immediate owner
 * escalation rather than waiting out the 2-hour idle liveness window.
 */
export const COORDINATOR_RUNNER_OFFLINE_THRESHOLD_SECONDS = 15 * 60;
export const COORDINATOR_RUNNER_OFFLINE_THRESHOLD_MS = COORDINATOR_RUNNER_OFFLINE_THRESHOLD_SECONDS * 1_000;

const HEALTH_REASON_SET: ReadonlySet<string> = new Set(COORDINATOR_HEALTH_REASONS);

/**
 * The account-level coordinator liveness window in seconds (`User.preferences.coordinatorLivenessWindowSeconds`),
 * defaulting to 2 hours (`DEFAULT_COORDINATOR_LIVENESS_WINDOW_SECONDS`). Never per-project in LANDING (§8.2, R6).
 */
export function coordinatorLivenessWindowSecondsOf(preferences: unknown): number {
  const raw = (preferences as { coordinatorLivenessWindowSeconds?: unknown } | null | undefined)
    ?.coordinatorLivenessWindowSeconds;
  if (
    typeof raw === 'number'
    && Number.isInteger(raw)
    && raw >= MIN_COORDINATOR_LIVENESS_WINDOW_SECONDS
    && raw <= MAX_COORDINATOR_LIVENESS_WINDOW_SECONDS
  ) {
    return raw;
  }
  return DEFAULT_COORDINATOR_LIVENESS_WINDOW_SECONDS;
}

/** Human-readable compact duration for a liveness window (e.g. `2h`, `10m`, `1h 30m`, `300s`). */
export function formatLivenessWindow(seconds: number, locale: UiLanguage = 'en'): string {
  const { t } = serverTranslator(locale);
  const safe = Math.max(1, Math.floor(seconds));
  if (safe % 86_400 === 0) return t('server.pushSpanDays', { count: String(safe / 86_400) });
  if (safe % 3_600 === 0) return t('server.pushSpanHours', { count: String(safe / 3_600) });
  if (safe >= 3_600 && safe % 60 === 0) {
    const hours = Math.floor(safe / 3_600);
    const minutes = Math.floor((safe % 3_600) / 60);
    return minutes > 0
      ? t('server.pushSpanHoursMinutes', { hours: String(hours), minutes: String(minutes) })
      : t('server.pushSpanHours', { count: String(hours) });
  }
  if (safe % 60 === 0) return t('server.pushSpanMinutes', { count: String(safe / 60) });
  return t('server.pushSpanSeconds', { count: String(safe) });
}

/** English human-readable description naming the exact coordinator health reason (§8.2, AGENTS.md §5). */
export function coordinatorHealthDetail(
  reason: CoordinatorHealthReason,
  livenessWindowSeconds: number = DEFAULT_COORDINATOR_LIVENESS_WINDOW_SECONDS,
): string {
  switch (reason) {
    case 'NO_COORDINATOR':
      return 'Project has no coordinator session';
    case 'COORDINATOR_SESSION_DELETED':
      return 'Coordinator session was deleted';
    case 'COORDINATOR_SESSION_FAILED':
      return 'Coordinator session failed';
    case 'COORDINATOR_SESSION_ENDED':
      return 'Coordinator session ended';
    case 'COORDINATOR_RUNNER_OFFLINE':
      return 'Coordinator runner has been offline for more than 15 minutes';
    case 'COORDINATOR_IDLE_NO_ACTIVITY':
      return `No coordinator turns or tool activity for ${formatLivenessWindow(livenessWindowSeconds)}`;
  }
}

/**
 * Push notification and Needs-you card heading naming the exact coordinator health reason that
 * triggered the G3 Platform Dead-Man's Switch (§8.2).
 */
export function coordinatorHealthAlertTitle(
  trigger: Pick<DeadMansSwitchEscalation, 'reason' | 'livenessWindowSeconds'>,
  locale: UiLanguage = 'en',
): string {
  const { t } = serverTranslator(locale);
  switch (trigger.reason) {
    case 'NO_COORDINATOR':
      return t('server.pushCoordinatorHealthNoCoordinator');
    case 'COORDINATOR_SESSION_DELETED':
      return t('server.pushCoordinatorHealthSessionDeleted');
    case 'COORDINATOR_SESSION_FAILED':
      return t('server.pushCoordinatorHealthSessionFailed');
    case 'COORDINATOR_SESSION_ENDED':
      return t('server.pushCoordinatorHealthSessionEnded');
    case 'COORDINATOR_RUNNER_OFFLINE':
      return t('server.pushCoordinatorHealthRunnerOffline', { op: '>' });
    case 'COORDINATOR_IDLE_NO_ACTIVITY':
      return t('server.pushCoordinatorHealthIdleNoActivity', {
        window: formatLivenessWindow(trigger.livenessWindowSeconds, locale),
      });
  }
}

/** Parse durable Dead-Man's Switch metadata off an open item's JSON payload, or null when absent. */
export function deadMansSwitchOf(payload: unknown): DeadMansSwitchEscalation | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const raw = (payload as { deadMansSwitch?: unknown }).deadMansSwitch;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const candidate = raw as {
    reason?: unknown;
    detail?: unknown;
    livenessWindowSeconds?: unknown;
    triggeredAt?: unknown;
  };
  if (typeof candidate.reason !== 'string' || !HEALTH_REASON_SET.has(candidate.reason)) return null;
  const reason = candidate.reason as CoordinatorHealthReason;
  const livenessWindowSeconds =
    typeof candidate.livenessWindowSeconds === 'number'
    && Number.isInteger(candidate.livenessWindowSeconds)
    && candidate.livenessWindowSeconds >= MIN_COORDINATOR_LIVENESS_WINDOW_SECONDS
    && candidate.livenessWindowSeconds <= MAX_COORDINATOR_LIVENESS_WINDOW_SECONDS
      ? candidate.livenessWindowSeconds
      : DEFAULT_COORDINATOR_LIVENESS_WINDOW_SECONDS;
  const detail =
    typeof candidate.detail === 'string' && candidate.detail.trim().length > 0
      ? candidate.detail.trim()
      : coordinatorHealthDetail(reason, livenessWindowSeconds);
  const triggeredAt =
    typeof candidate.triggeredAt === 'string' && candidate.triggeredAt.trim().length > 0
      ? candidate.triggeredAt
      : '';
  return { reason, detail, livenessWindowSeconds, triggeredAt };
}

/** Pure-TS input for evaluating the G3 Platform Dead-Man's Switch predicate on one open item. */
export interface CoordinatorHealthInput {
  now: Date;
  waitingSince: Date;
  livenessWindowSeconds: number;
  inWorkSessionHands?: boolean;
  hasInFlightFix?: boolean;
  coordinator: (ReleaseFailureFacts & {
    deletedAt: Date | null;
    completedAt: Date | null;
    archivedAt: Date | null;
    cancelRequestedAt: Date | null;
  }) | null;
  runner: ({ status: string } & RunnerBeats) | null;
  /** Latest coordinator turn (`deliveredAt`/`answeredAt`), tool/assistant `run_event`, or concrete
   *  fix progress recorded at or after `waitingSince`. Null when zero activity has occurred. */
  lastActivityAt: Date | null;
}

export interface CoordinatorHealthVerdict {
  healthy: boolean;
  reason: CoordinatorHealthReason | null;
  detail: string | null;
  escalatesAt: Date | null;
}

/**
 * Pure TypeScript twin of the SQL G3 Platform Dead-Man's Switch predicate (`coordinatorHealthReasonSql`
 * and `coordinatorHealthEscalatesAtSql`).
 *
 * Evaluates an open `COORDINATOR` exception item against the exact G3 predicate (§8.2, R6):
 *   1. No coordinator session -> `NO_COORDINATOR` (immediate)
 *   2. Coordinator session deleted -> `COORDINATOR_SESSION_DELETED` (immediate)
 *   3. Coordinator session `FAILED` -> `COORDINATOR_SESSION_FAILED` (immediate)
 *   4. Coordinator session ended (`completedAt`/`archivedAt`/`cancelRequestedAt`/`finishedAt` or
 *      `ABANDONED` with `endReason`) -> `COORDINATOR_SESSION_ENDED` (immediate)
 *   5. Coordinator runner offline >15m -> `COORDINATOR_RUNNER_OFFLINE` (immediate)
 *   6. Otherwise, if an active fix task / handling job is in flight -> healthy (`escalatesAt: null`);
 *      else if `max(waitingSince, lastActivityAt) + livenessWindowSeconds <= now` ->
 *      `COORDINATOR_IDLE_NO_ACTIVITY`; else healthy with deadline `max(...) + livenessWindowSeconds`.
 */
export function evaluateCoordinatorHealth(input: CoordinatorHealthInput): CoordinatorHealthVerdict {
  if (input.inWorkSessionHands) {
    return { healthy: true, reason: null, detail: null, escalatesAt: null };
  }
  const windowSeconds =
    Number.isInteger(input.livenessWindowSeconds)
    && input.livenessWindowSeconds >= MIN_COORDINATOR_LIVENESS_WINDOW_SECONDS
    && input.livenessWindowSeconds <= MAX_COORDINATOR_LIVENESS_WINDOW_SECONDS
      ? input.livenessWindowSeconds
      : DEFAULT_COORDINATOR_LIVENESS_WINDOW_SECONDS;

  const unhealthy = (reason: CoordinatorHealthReason): CoordinatorHealthVerdict => ({
    healthy: false,
    reason,
    detail: coordinatorHealthDetail(reason, windowSeconds),
    escalatesAt: input.now,
  });

  if (!input.coordinator) return unhealthy('NO_COORDINATOR');
  if (input.coordinator.deletedAt != null) return unhealthy('COORDINATOR_SESSION_DELETED');
  if (releaseWasFailure(input.coordinator)) return unhealthy('COORDINATOR_SESSION_FAILED');
  if (
    input.coordinator.completedAt != null
    || input.coordinator.archivedAt != null
    || input.coordinator.cancelRequestedAt != null
    || input.coordinator.finishedAt != null
    || (turnStateOf(input.coordinator) === 'ABANDONED' && input.coordinator.endReason != null)
  ) {
    return unhealthy('COORDINATOR_SESSION_ENDED');
  }
  if (input.runner) {
    const present = runnerPresentAt(input.runner);
    const offlineCutoffMs = input.now.getTime() - COORDINATOR_RUNNER_OFFLINE_THRESHOLD_MS;
    if (present === null || present.getTime() < offlineCutoffMs) {
      return unhealthy('COORDINATOR_RUNNER_OFFLINE');
    }
  }
  if (input.hasInFlightFix) {
    return { healthy: true, reason: null, detail: null, escalatesAt: null };
  }
  const baselineMs =
    input.lastActivityAt && input.lastActivityAt.getTime() > input.waitingSince.getTime()
      ? input.lastActivityAt.getTime()
      : input.waitingSince.getTime();
  const deadline = new Date(baselineMs + windowSeconds * 1_000);
  if (deadline.getTime() <= input.now.getTime()) {
    return {
      healthy: false,
      reason: 'COORDINATOR_IDLE_NO_ACTIVITY',
      detail: coordinatorHealthDetail('COORDINATOR_IDLE_NO_ACTIVITY', windowSeconds),
      escalatesAt: deadline,
    };
  }
  return { healthy: true, reason: null, detail: null, escalatesAt: deadline };
}

// ── Parameter-free SQL fragments (keep statement bind indices stable) ─────────────────────────────

const MIN_WINDOW_SQL = Prisma.raw(String(MIN_COORDINATOR_LIVENESS_WINDOW_SECONDS));
const MAX_WINDOW_SQL = Prisma.raw(String(MAX_COORDINATOR_LIVENESS_WINDOW_SECONDS));
const DEFAULT_WINDOW_SQL = Prisma.raw(String(DEFAULT_COORDINATOR_LIVENESS_WINDOW_SECONDS));
const RUNNER_OFFLINE_INTERVAL_SQL = Prisma.raw(`interval '${COORDINATOR_RUNNER_OFFLINE_THRESHOLD_SECONDS} seconds'`);

/**
 * Parameter-free SQL expression reading the account-level liveness window in seconds from
 * `"<ownerAlias>"."preferences"->>'coordinatorLivenessWindowSeconds'`, defaulting to 7200s (2h).
 * Completely decoupled from per-project `project.exception_escalation_seconds` (§8.2, R6).
 */
export function accountLivenessWindowSecondsSql(ownerAlias: string): Prisma.Sql {
  const owner = Prisma.raw(`"${ownerAlias}"`);
  return Prisma.sql`(CASE
    WHEN (${owner}."preferences"->>'coordinatorLivenessWindowSeconds') ~ '^[0-9]+$'
     AND (${owner}."preferences"->>'coordinatorLivenessWindowSeconds')::bigint BETWEEN ${MIN_WINDOW_SQL} AND ${MAX_WINDOW_SQL}
    THEN (${owner}."preferences"->>'coordinatorLivenessWindowSeconds')::int
    ELSE ${DEFAULT_WINDOW_SQL}
  END)`;
}

/**
 * Parameter-free SQL predicate: the runner aliased `runnerAlias` has been offline for more than
 * 15 minutes (never heard from, or last presence strictly older than `now() - 15m`).
 */
export function coordinatorRunnerOfflineSql(runnerAlias: string): Prisma.Sql {
  return Prisma.sql`((COALESCE(${runnerPresenceSql(runnerAlias)}, '-infinity'::timestamp) AT TIME ZONE 'UTC') < now() - ${RUNNER_OFFLINE_INTERVAL_SQL})`;
}

/**
 * Parameter-free SQL predicate: the open item aliased `itemAlias` has active in-flight fix work
 * (a linked fix task `IN_PROGRESS` or with a live task-work session, an in-flight handling
 * integration job, or the item's own task reopened with a live task-work session).
 */
export function coordinatorHasInFlightFixSql(itemAlias: string): Prisma.Sql {
  const item = Prisma.raw(`"${itemAlias}"`);
  return Prisma.sql`(
    EXISTS (
      SELECT 1
        FROM "task" fix
       WHERE fix."fixes_open_item_id" = ${item}."id"
         AND fix."status" = 'IN_PROGRESS'
    )
    OR EXISTS (
      SELECT 1
        FROM "task" fix
        JOIN "session" work ON work."task_id" = fix."id"
                           AND work."starts_task_work" = true
       WHERE fix."fixes_open_item_id" = ${item}."id"
         AND work."deleted_at" IS NULL
         AND work."completed_at" IS NULL
         AND work."archived_at" IS NULL
         AND work."cancel_requested_at" IS NULL
         AND ${sessionHeldSql('work')}
         AND (${sessionTurnStateSql('work')} IS DISTINCT FROM 'ABANDONED' OR work."end_reason" IS NULL)
    )
    OR EXISTS (
      SELECT 1
        FROM "project_integration_job" handling
       WHERE handling."id" = ${item}."handling_job_id"
         AND handling."state" IN ${IN_FLIGHT_JOB_STATES_SQL}
    )
    OR (
      ${item}."task_id" IS NOT NULL
      AND EXISTS (
        SELECT 1
          FROM "task" reopened
          JOIN "session" work ON work."task_id" = reopened."id"
                             AND work."starts_task_work" = true
         WHERE reopened."id" = ${item}."task_id"
           AND reopened."status" IN ('OPEN', 'IN_PROGRESS')
           AND (work."created_at" AT TIME ZONE 'UTC') >= ${item}."waiting_since"
           AND work."deleted_at" IS NULL
           AND work."completed_at" IS NULL
           AND work."archived_at" IS NULL
           AND work."cancel_requested_at" IS NULL
           AND ${sessionHeldSql('work')}
           AND (${sessionTurnStateSql('work')} IS DISTINCT FROM 'ABANDONED' OR work."end_reason" IS NULL)
      )
    )
  )`;
}

/**
 * Parameter-free SQL `timestamptz` expression for the latest activity timestamp on an open item
 * since `waiting_since`: coordinator turns (`delivered_at` / `answered_at`), coordinator tool or
 * assistant `run_event` activity (`tool_use`, `tool_result`, `assistant`), or concrete fix /
 * handling job progress. Returns `item."waiting_since"` when zero activity has occurred since the
 * item started waiting on the coordinator.
 */
export function coordinatorLastActivitySql(itemAlias: string, coordinatorAlias: string): Prisma.Sql {
  const item = Prisma.raw(`"${itemAlias}"`);
  const coordinator = Prisma.raw(`"${coordinatorAlias}"`);
  return Prisma.sql`GREATEST(
    ${item}."waiting_since",
    COALESCE((
      SELECT max((GREATEST(turn."delivered_at", turn."answered_at")) AT TIME ZONE 'UTC')
        FROM "conversation_turn" turn
       WHERE turn."session_id" = ${coordinator}."id"
         AND turn."kind" IN ('message', 'steer')
         AND (
           (turn."delivered_at" IS NOT NULL AND (turn."delivered_at" AT TIME ZONE 'UTC') >= ${item}."waiting_since")
           OR (turn."answered_at" IS NOT NULL AND (turn."answered_at" AT TIME ZONE 'UTC') >= ${item}."waiting_since")
         )
    ), '-infinity'::timestamptz),
    COALESCE((
      SELECT max((COALESCE(ev."ingested_at", ev."created_at")) AT TIME ZONE 'UTC')
        FROM "run_event" ev
       WHERE ev."session_id" = ${coordinator}."id"
         AND ev."type" IN ('tool_use', 'tool_result', 'assistant')
         AND (COALESCE(ev."ingested_at", ev."created_at") AT TIME ZONE 'UTC') >= ${item}."waiting_since"
    ), '-infinity'::timestamptz),
    COALESCE((
      SELECT max(progress."at")
        FROM (
          SELECT (fix."updated_at" AT TIME ZONE 'UTC') AS "at"
            FROM "task" fix
           WHERE fix."fixes_open_item_id" = ${item}."id"
             AND (fix."updated_at" AT TIME ZONE 'UTC') >= ${item}."waiting_since"
          UNION ALL
          SELECT (GREATEST(
                   COALESCE(work."last_turn_at", work."created_at"),
                   COALESCE(work."finished_at", work."completed_at", work."archived_at", work."deleted_at")
                 ) AT TIME ZONE 'UTC') AS "at"
            FROM "task" fix
            JOIN "session" work
              ON work."task_id" = fix."id"
             AND work."starts_task_work" = true
           WHERE fix."fixes_open_item_id" = ${item}."id"
             AND (GREATEST(
                   COALESCE(work."last_turn_at", work."created_at"),
                   COALESCE(work."finished_at", work."completed_at", work."archived_at", work."deleted_at")
                 ) AT TIME ZONE 'UTC') >= ${item}."waiting_since"
          UNION ALL
          SELECT ${item}."handling_started_at" AS "at"
           WHERE ${item}."handling_started_at" IS NOT NULL
             AND ${item}."handling_started_at" >= ${item}."waiting_since"
          UNION ALL
          SELECT handling."finished_at" AS "at"
            FROM "project_integration_job" handling
           WHERE handling."id" = ${item}."handling_job_id"
             AND handling."finished_at" IS NOT NULL
             AND handling."finished_at" >= ${item}."waiting_since"
        ) progress
    ), '-infinity'::timestamptz)
  )`;
}

/**
 * Parameter-free scalar SQL subquery returning the triggered `CoordinatorHealthReason` (text) for
 * the open `COORDINATOR` item aliased `itemAlias`, or `NULL` when the coordinator is healthy and
 * active/within the account liveness window.
 */
export function coordinatorHealthReasonSql(itemAlias: string): Prisma.Sql {
  const item = Prisma.raw(`"${itemAlias}"`);
  return Prisma.sql`(
    SELECT CASE
      WHEN ${item}."work_session_offered_at" IS NOT NULL AND ${item}."work_session_returned_at" IS NULL
        THEN NULL
      WHEN dms_proj."coordinator_session_id" IS NULL OR dms_coord."id" IS NULL
        THEN 'NO_COORDINATOR'
      WHEN dms_coord."deleted_at" IS NOT NULL
        THEN 'COORDINATOR_SESSION_DELETED'
      WHEN ${releaseWasFailureSql('dms_coord')}
        THEN 'COORDINATOR_SESSION_FAILED'
      WHEN dms_coord."completed_at" IS NOT NULL
        OR dms_coord."archived_at" IS NOT NULL
        OR dms_coord."cancel_requested_at" IS NOT NULL
        OR dms_coord."finished_at" IS NOT NULL
        OR (${sessionTurnStateSql('dms_coord')} = 'ABANDONED' AND dms_coord."end_reason" IS NOT NULL)
        THEN 'COORDINATOR_SESSION_ENDED'
      WHEN dms_runner."id" IS NOT NULL AND ${coordinatorRunnerOfflineSql('dms_runner')}
        THEN 'COORDINATOR_RUNNER_OFFLINE'
      WHEN ${coordinatorHasInFlightFixSql(itemAlias)}
        OR EXISTS (
          SELECT 1
            FROM "conversation_turn" active_turn
           WHERE active_turn."session_id" = dms_coord."id"
             AND active_turn."kind" IN ('message', 'steer')
             AND active_turn."status" = 'IN_FLIGHT'
             AND active_turn."answered_at" IS NULL
        )
        THEN NULL
      WHEN (${coordinatorLastActivitySql(itemAlias, 'dms_coord')}
            + (${accountLivenessWindowSecondsSql('dms_owner')} * interval '1 second')) <= now()
        THEN 'COORDINATOR_IDLE_NO_ACTIVITY'
      ELSE NULL
    END
      FROM "project" dms_proj
      JOIN "user" dms_owner ON dms_owner."id" = ${item}."owner_id"
      LEFT JOIN "session" dms_coord ON dms_coord."id" = dms_proj."coordinator_session_id"
      LEFT JOIN "workspace_machine" dms_machine ON dms_machine."id" = ${sessionWorkspaceMachineIdSql(Prisma.sql`dms_coord`)}
      LEFT JOIN "runner" dms_runner ON dms_runner."id" = COALESCE(dms_machine."runner_id", dms_coord."assigned_runner_id")
     WHERE dms_proj."id" = ${item}."project_id"
  )`;
}

/**
 * Parameter-free SQL expression formatting the human-readable detail sentence matching
 * `coordinatorHealthDetail(reason, livenessWindowSeconds)`.
 */
export function coordinatorHealthDetailSql(reasonExpr: Prisma.Sql, windowSecondsExpr: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`CASE ${reasonExpr}
    WHEN 'NO_COORDINATOR' THEN 'Project has no coordinator session'
    WHEN 'COORDINATOR_SESSION_DELETED' THEN 'Coordinator session was deleted'
    WHEN 'COORDINATOR_SESSION_FAILED' THEN 'Coordinator session failed'
    WHEN 'COORDINATOR_SESSION_ENDED' THEN 'Coordinator session ended'
    WHEN 'COORDINATOR_RUNNER_OFFLINE' THEN 'Coordinator runner has been offline for more than 15 minutes'
    ELSE 'No coordinator turns or tool activity for ' || CASE
      WHEN (${windowSecondsExpr} % 86400) = 0 THEN (${windowSecondsExpr} / 86400)::text || 'd'
      WHEN (${windowSecondsExpr} % 3600) = 0 THEN (${windowSecondsExpr} / 3600)::text || 'h'
      WHEN ${windowSecondsExpr} >= 3600 AND (${windowSecondsExpr} % 60) = 0 THEN
        (${windowSecondsExpr} / 3600)::text || 'h ' || ((${windowSecondsExpr} % 3600) / 60)::text || 'm'
      WHEN (${windowSecondsExpr} % 60) = 0 THEN (${windowSecondsExpr} / 60)::text || 'm'
      ELSE (${windowSecondsExpr})::text || 's'
    END
  END`;
}

/**
 * Parameter-free scalar SQL subquery returning the moment (`timestamptz`) the G3 Platform
 * Dead-Man's Switch will escalate the open `COORDINATOR` item aliased `itemAlias`, or `NULL` when
 * active fix work / work-session handling is in flight.
 *
 * Used by `open-item-escalation.service.ts` (`escalatesAt`), `ProjectOpenItemService.list`, and
 * `readProjectListAttention` so every reader agrees with the Dead-Man's Switch sweep.
 */
export function coordinatorHealthEscalatesAtSql(itemAlias: string): Prisma.Sql {
  const item = Prisma.raw(`"${itemAlias}"`);
  return Prisma.sql`(
    SELECT CASE
      WHEN ${item}."work_session_offered_at" IS NOT NULL AND ${item}."work_session_returned_at" IS NULL
        THEN NULL
      WHEN dms_proj."coordinator_session_id" IS NULL OR dms_coord."id" IS NULL
        OR dms_coord."deleted_at" IS NOT NULL
        OR ${releaseWasFailureSql('dms_coord')}
        OR dms_coord."completed_at" IS NOT NULL
        OR dms_coord."archived_at" IS NOT NULL
        OR dms_coord."cancel_requested_at" IS NOT NULL
        OR dms_coord."finished_at" IS NOT NULL
        OR (${sessionTurnStateSql('dms_coord')} = 'ABANDONED' AND dms_coord."end_reason" IS NOT NULL)
        OR (dms_runner."id" IS NOT NULL AND ${coordinatorRunnerOfflineSql('dms_runner')})
        THEN now()
      WHEN ${coordinatorHasInFlightFixSql(itemAlias)}
        OR EXISTS (
          SELECT 1
            FROM "conversation_turn" active_turn
           WHERE active_turn."session_id" = dms_coord."id"
             AND active_turn."kind" IN ('message', 'steer')
             AND active_turn."status" = 'IN_FLIGHT'
             AND active_turn."answered_at" IS NULL
        )
        THEN NULL
      ELSE ${coordinatorLastActivitySql(itemAlias, 'dms_coord')}
           + (${accountLivenessWindowSecondsSql('dms_owner')} * interval '1 second')
    END
      FROM "project" dms_proj
      JOIN "user" dms_owner ON dms_owner."id" = ${item}."owner_id"
      LEFT JOIN "session" dms_coord ON dms_coord."id" = dms_proj."coordinator_session_id"
      LEFT JOIN "workspace_machine" dms_machine ON dms_machine."id" = ${sessionWorkspaceMachineIdSql(Prisma.sql`dms_coord`)}
      LEFT JOIN "runner" dms_runner ON dms_runner."id" = COALESCE(dms_machine."runner_id", dms_coord."assigned_runner_id")
     WHERE dms_proj."id" = ${item}."project_id"
  )`;
}

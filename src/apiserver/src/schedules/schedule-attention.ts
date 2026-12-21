/**
 * Who hears about a run, and what waits on the owner (docs/scheduled-tasks-design.md §6.4, §7.3).
 *
 *   | Run ends                         | Notified | Where                                  |
 *   | NO_CHANGE                        | no       |                                        |
 *   | CHANGED, new key                 | once     | push, opens the run's session          |
 *   | CHANGED, known key               | no       | lastSeenRunId moves and links merge    |
 *   | a CONDITION run reports          | once     | push, opens the run's session, any key |
 *   |   (NO_CHANGE or CHANGED; a LAND run when its landing settles; the finding rows move as above)          |
 *   | FAILED                           | yes      | push and Waiting on you                |
 *   | inferred failure, reported late  | once     | push replacing the failure's banner    |
 *   | HELD, AWAITING_APPROVAL          | yes      | push and Waiting on you                |
 *   | the run ended its own schedule   | once     | push, opens the schedule               |
 *   | a ONCE slot MISSED (§5.2)        | once     | push, opens the schedule               |
 *   | a slot MISSED over budget (§4)   | once     | push, opens the schedule; once a row   |
 *
 * WAITING ON YOU is the owner-request channel (owner-requests/): four kinds no session can file, written here in the
 * transaction that decides them, each keyed so a replay writes one row (`clientRequestId` under its asking session):
 *
 *   SCHEDULE_FAILED    one per schedule, the latest failure; closed when a later run succeeds or the schedule ends.
 *   SCHEDULE_HELD      the hold; closed when the schedule is resumed or ends.
 *   SCHEDULE_APPROVAL  one per card a run stopped at; closed when the card is answered or the run ends.
 *   SCHEDULE_WIDEN     a run's request for a wider envelope; closed when it is allowed, declined or superseded.
 *
 * Closing is WITHDRAWN ("no longer needed", with the reason) when the matter settled by itself, and DONE when the owner
 * answered what the item pointed at. Neither delivers a turn to the asking session: a run's session is not waiting on
 * these (owner-requests.service.ts leaves the SCHEDULE_* kinds out of its resolution deliveries).
 *
 * Pushes are sent after the transaction commits, through the ScheduleNotifier port, so a spec reads what was sent and
 * production sends it through PushService.
 */
import {
  SCHEDULE_COPY,
  bashCommandRules,
  scheduleApprovalWaiting,
  scheduleEnvelopeSides,
  scheduleFailedWaiting,
  scheduleHeldClause,
  scheduleHeldWaiting,
  type ScheduleEnvelope,
  type ScheduleEnvelopePart,
  type ScheduleRule,
  type UiLanguage,
} from '@orbit/shared';
import type { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { serverTranslator } from '../common/server-locale';

export const SCHEDULE_ITEM_KINDS = ['SCHEDULE_FAILED', 'SCHEDULE_HELD', 'SCHEDULE_APPROVAL', 'SCHEDULE_WIDEN'] as const;
export type ScheduleItemKind = (typeof SCHEDULE_ITEM_KINDS)[number];

export function isScheduleItemKind(kind: string): kind is ScheduleItemKind {
  return (SCHEDULE_ITEM_KINDS as readonly string[]).includes(kind);
}

export type ScheduleAlertKind =
  | 'FINDING'
  | 'FAILED'
  | 'HELD'
  | 'AWAITING_APPROVAL'
  | 'WIDEN'
  | 'GOAL_REACHED'
  | 'REPORTED_LATE'
  | 'ONCE_MISSED'
  | 'OVER_BUDGET'
  | 'PLANNED_END';

/** One push. `opens` is where a tap goes: the run's session, or the schedule. */
export interface ScheduleAlert {
  kind: ScheduleAlertKind;
  ownerId: string;
  scheduleId: string;
  runId: string | null;
  opens: { sessionId: string } | { scheduleId: string };
  /** The Waiting on you item this push announces, for the kinds that file one. */
  ownerRequestId: string | null;
  title: string;
  body: string;
  /** Locale-aware push copy builder for per-device fan-out; falls back to `title`/`body` when absent. */
  render?: (locale: UiLanguage) => { title: string; body: string };
  /** A replay of the same alert replaces the banner rather than stacking a second one. */
  collapseId: string;
}

export interface ScheduleNotifier {
  notify(alert: ScheduleAlert): Promise<void>;
  /** A conversation's schedule card (a CREATE, or an UPDATE outside the envelope) is waiting on the owner's press:
   *  tell them, as an asked question is told. Called once, after the commit that wrote the request. */
  scheduleCardRaised?(requestId: string): Promise<void>;
}

export const SCHEDULE_NOTIFIER = Symbol('SCHEDULE_NOTIFIER');

/** Send each alert, never throwing: the rows are the fact, the banner only a reader of them. */
export async function sendAlerts(
  notifier: ScheduleNotifier | undefined,
  alerts: readonly ScheduleAlert[],
  warn: (message: string) => void,
): Promise<void> {
  if (!notifier) return;
  for (const alert of alerts) {
    try {
      await notifier.notify(alert);
    } catch (error) {
      warn(`schedule alert ${alert.kind} for ${alert.scheduleId} was not sent: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------------------------------------------

/** A banner's body; an item's text is longer and only made one line (WHY_MAX). */
const BODY_MAX = 180;
const WHY_MAX = 1_000;

function line(text: string, max = BODY_MAX): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

/**
 * A run's reasonText: the shared sentence for a slot over budget (§4) or run early by a Run now (§8.4); null otherwise,
 * so a client words the rest.
 */
export function runReasonText(run: { failureReason: string | null }): string | null {
  // No count: the envelope may have changed since, and the row should stay true.
  if (run.failureReason === 'OVER_BUDGET') return SCHEDULE_COPY.runReasonTexts.OVER_BUDGET;
  return run.failureReason === 'RAN_EARLY' ? SCHEDULE_COPY.runReasonTexts.RAN_EARLY : null;
}

/** The push for a slot over budget, told once (§4, §7.3). */
export function overBudgetCopy(title: string, runsPerWeek: number, locale: UiLanguage = 'en'): { title: string; body: string } {
  const { t } = serverTranslator(locale);
  return {
    title: line(t('server.pushScheduleOverBudgetTitle', { title }), 120),
    body: line(t('server.pushScheduleOverBudgetBody', { runs: runsPerWeek })),
  };
}

/**
 * Why a schedule is held, in a clause (§6.1's reasons), for a refusal's message: the boards' clause with "its agent",
 * "its workspace" for the names a refusal does not carry.
 */
export function heldClause(reason: string): string {
  return scheduleHeldClause(reason)?.clause ?? `a start check failed (${reason})`;
}

export interface ScheduleCopy {
  title: string;
  /** The push's body. */
  body: string;
  /** The Waiting on you item's text. */
  why: string;
}

const FAILURE_REASON_KEYS = {
  RUNNER_UNAVAILABLE: 'server.pushScheduleFailureRunnerUnavailable',
  RUNNER_FULL: 'server.pushScheduleFailureRunnerFull',
  QUOTA: 'server.pushScheduleFailureQuota',
  ENGINE_CRASHED_BEFORE_START: 'server.pushScheduleFailureEngineCrashedBeforeStart',
  REPORTED_FAILED: 'server.pushScheduleFailureReportedFailed',
  NO_REPORT: 'server.pushScheduleFailureNoReport',
  ENGINE_CRASHED: 'server.pushScheduleFailureEngineCrashed',
  APPROVAL_TIMEOUT: 'server.pushScheduleFailureApprovalTimeout',
  RUN_LIMIT: 'server.pushScheduleFailureRunLimit',
  CANCELLED_BY_OWNER: 'server.pushScheduleFailureCancelledByOwner',
  OVER_BUDGET: 'server.pushScheduleFailureOverBudget',
  LANDING_FAILED: 'server.pushScheduleFailureLandingFailed',
  RAN_EARLY: 'server.pushScheduleFailureRanEarly',
} as const;

const SUMMARY_MAX = 120;

function localizedFailureClause(failureReason: string, summary: string | null | undefined, locale: UiLanguage): string {
  const { t } = serverTranslator(locale);
  const flat = summary?.replace(/\s+/g, ' ').trim().replace(/[.。]+$/, '') ?? '';
  if (flat) {
    const trimmed = flat.length <= SUMMARY_MAX ? flat : `${flat.slice(0, SUMMARY_MAX - 1).trimEnd()}…`;
    if (failureReason === 'REPORTED_FAILED') return t('server.pushScheduleFailureReportedFailedWithSummary', { summary: trimmed });
    if (failureReason === 'LANDING_FAILED') return t('server.pushScheduleFailureLandingFailedWithSummary', { summary: trimmed });
  }
  const key = FAILURE_REASON_KEYS[failureReason as keyof typeof FAILURE_REASON_KEYS];
  return key ? t(key) : t('server.pushScheduleFailureReportedFailed');
}

function localTimeParts(at: Date, timezone: string): { year: number; month: number; day: number; time: string } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(at);
  const num = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const hh = String(num('hour') % 24).padStart(2, '0');
  const mm = String(num('minute')).padStart(2, '0');
  return { year: num('year'), month: num('month'), day: num('day'), time: `${hh}:${mm}` };
}

function localDayNumber(at: Date, timezone: string): number {
  const { year, month, day } = localTimeParts(at, timezone);
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

function localizedDayLabel(at: Date, now: Date, timezone: string, locale: UiLanguage): string {
  const { t } = serverTranslator(locale);
  const diff = localDayNumber(at, timezone) - localDayNumber(now, timezone);
  if (diff === 0) return t('server.pushScheduleDateToday');
  if (diff === 1) return t('server.pushScheduleDateTomorrow');
  if (diff === -1) return t('server.pushScheduleDateYesterday');
  if (diff > 1 && diff < 7) {
    return new Intl.DateTimeFormat(locale, { timeZone: timezone, weekday: 'long' }).format(at);
  }
  return new Intl.DateTimeFormat(locale, { timeZone: timezone, month: 'short', day: 'numeric' }).format(at);
}

function localizedPastWhen(at: Date, now: Date, timezone: string, locale: UiLanguage): string {
  const { t } = serverTranslator(locale);
  const time = localTimeParts(at, timezone).time;
  const diff = localDayNumber(now, timezone) - localDayNumber(at, timezone);
  if (diff === 0) return t('server.pushScheduleDateAt', { day: t('server.pushScheduleDateToday'), time });
  if (diff === 1) return t('server.pushScheduleDateAt', { day: t('server.pushScheduleDateYesterday'), time });
  const day = new Intl.DateTimeFormat(locale, { timeZone: timezone, month: 'short', day: 'numeric' }).format(at);
  return t('server.pushScheduleDateAt', { day, time });
}

function localizedHeldReason(
  reason: string,
  agentName: string | null,
  workspaceName: string | null,
  locale: UiLanguage,
): { clause: string; until: string } {
  const { t } = serverTranslator(locale);
  const agent = agentName || t('server.pushScheduleHeldDefaultAgent');
  const workspace = workspaceName || t('server.pushScheduleHeldDefaultWorkspace');
  switch (reason) {
    case 'WORKSPACE_NOT_OWNED':
      return { clause: t('server.pushScheduleHeldWorkspaceNotOwnedClause', { workspace }), until: t('server.pushScheduleHeldWorkspaceNotOwnedUntil') };
    case 'WORKSPACE_DELETED':
      return { clause: t('server.pushScheduleHeldWorkspaceDeletedClause', { workspace }), until: t('server.pushScheduleHeldWorkspaceDeletedUntil') };
    case 'WORKSPACE_DISABLED':
      return { clause: t('server.pushScheduleHeldWorkspaceDisabledClause', { workspace }), until: t('server.pushScheduleHeldWorkspaceDisabledUntil') };
    case 'AGENT_MISSING':
      return {
        clause: agentName && workspaceName
          ? t('server.pushScheduleHeldAgentMissingInWorkspaceClause', { agent, workspace })
          : t('server.pushScheduleHeldAgentMissingClause', { agent }),
        until: t('server.pushScheduleHeldAgentMissingUntil'),
      };
    case 'AGENT_DISABLED':
      return {
        clause: agentName && workspaceName
          ? t('server.pushScheduleHeldAgentDisabledInWorkspaceClause', { agent, workspace })
          : t('server.pushScheduleHeldAgentDisabledClause', { agent }),
        until: t('server.pushScheduleHeldAgentDisabledUntil'),
      };
    case 'OUTSIDE_ENVELOPE':
      return { clause: t('server.pushScheduleHeldOutsideEnvelopeClause'), until: t('server.pushScheduleHeldOutsideEnvelopeUntil') };
    case 'ACCESS_NOT_ENFORCEABLE':
      return { clause: t('server.pushScheduleHeldAccessNotEnforceableClause'), until: t('server.pushScheduleHeldAccessNotEnforceableUntil') };
    case 'MODE_WIDER_THAN_ACCOUNT_DEFAULT':
      return { clause: t('server.pushScheduleHeldModeWiderClause', { sep: '>' }), until: t('server.pushScheduleHeldModeWiderUntil') };
    case 'NO_REPOSITORY':
      return { clause: t('server.pushScheduleHeldNoRepositoryClause', { workspace }), until: t('server.pushScheduleHeldNoRepositoryUntil') };
    case 'WORKTREE_DISABLED':
      return { clause: t('server.pushScheduleHeldWorktreeDisabledClause', { workspace }), until: t('server.pushScheduleHeldWorktreeDisabledUntil') };
    default:
      return { clause: t('server.pushScheduleHeldSessionRefusedClause'), until: t('server.pushScheduleHeldSessionRefusedUntil') };
  }
}

/**
 * A failure: the item is the board's card ("The last run ended without a report (Nov 14, 02:00). It keeps running on
 * schedule until you pause it. …"), the push its shorter banner. Times are in the schedule's zone.
 */
export function failedCopy(input: {
  title: string;
  consecutiveFailures: number;
  failureReason: string;
  /** What the run reported; a REPORTED_FAILED item and push say it. */
  summary?: string | null;
  plannedAt: Date;
  timezone: string;
}, locale: UiLanguage = 'en'): ScheduleCopy {
  const { t } = serverTranslator(locale);
  const waiting = {
    title: input.title,
    consecutiveFailures: input.consecutiveFailures,
    run: {
      failureReason: input.failureReason,
      reasonText: null,
      summary: input.summary ?? null,
      plannedAt: input.plannedAt.toISOString(),
    },
    timezone: input.timezone,
  };
  const title = input.consecutiveFailures > 1
    ? t('server.pushScheduleFailedTitleInARow', { title: input.title, count: String(input.consecutiveFailures) })
    : t('server.pushScheduleFailedTitle', { title: input.title });
  const body = t('server.pushScheduleFailedBody', {
    reason: localizedFailureClause(input.failureReason, input.summary, locale),
  });
  return {
    title: line(title, 120),
    body: line(body),
    why: line(scheduleFailedWaiting(waiting).body, WHY_MAX),
  };
}

/** A hold: "Weekly dependency audit is held", naming the agent or the workspace that holds it. */
export function heldCopy(input: {
  title: string;
  reason: string;
  plannedAt: Date;
  agentName: string | null;
  workspaceName: string | null;
  now: Date;
  timezone: string;
}, locale: UiLanguage = 'en'): ScheduleCopy {
  const english = scheduleHeldWaiting({
    title: input.title,
    heldReason: input.reason,
    plannedAt: input.plannedAt.toISOString(),
    agentName: input.agentName,
    workspaceName: input.workspaceName,
    now: input.now,
    timezone: input.timezone,
  });
  const { t } = serverTranslator(locale);
  const held = localizedHeldReason(input.reason, input.agentName, input.workspaceName, locale);
  const when = localizedPastWhen(input.plannedAt, input.now, input.timezone, locale);
  return {
    title: line(t('server.pushScheduleHeldTitle', { title: input.title }), 120),
    body: line(t('server.pushScheduleHeldBody', { when, reason: held.clause, until: held.until })),
    why: line(english.body, WHY_MAX),
  };
}

/** What Always allow would write for a card, as the card's rule names it ("psql:*", "WebFetch"); '' for none. */
export function approvalPattern(toolName: string, input: unknown, checkOnly = false): string {
  if (toolName === 'AskUserQuestion') return '';
  if (toolName !== 'Bash') return toolName;
  const command = input && typeof input === 'object' ? (input as { command?: unknown }).command : undefined;
  const exact = checkOnly || (input as { orbitScheduleCheckOnly?: boolean } | null)?.orbitScheduleCheckOnly === true;
  return typeof command === 'string' ? exact ? command : bashCommandRules(command).map((r) => r.ruleContent || r.toolName).join(', ') : '';
}

/**
 * A run's card (§6.4): "Nightly pg spec sweep wants to run a command" / "If nobody answers by 04:00 this run fails; the
 * next one starts tomorrow." The item adds what Always allow covers and what that means for later runs.
 */
export function approvalCopy(input: {
  title: string;
  deadline: Date;
  nextAt: Date | null;
  pattern: string;
  workspaceName: string;
  now: Date;
  timezone: string;
}, locale: UiLanguage = 'en'): ScheduleCopy {
  const english = scheduleApprovalWaiting({
    ...input,
    deadline: input.deadline.toISOString(),
    nextAt: input.nextAt?.toISOString() ?? null,
  });
  const why = input.pattern && input.workspaceName ? `${english.body} ${english.alwaysAllow}` : english.body;
  const { t } = serverTranslator(locale);
  const deadline = localTimeParts(input.deadline, input.timezone).time;
  const next = input.nextAt ? localizedDayLabel(input.nextAt, input.now, input.timezone, locale) : '';
  return {
    title: line(t('server.pushScheduleApprovalTitle', { title: input.title }), 120),
    body: line(t('server.pushScheduleApprovalBody', { deadline, next })),
    why: line(why, WHY_MAX),
  };
}

const WIDEN_ORDER: readonly ScheduleEnvelopePart[] = ['ACCESS_LEVEL', 'WORKSPACE', 'RUNS_PER_WEEK', 'PROBE_COMMAND', 'DIAGNOSTIC_COMMANDS'];

function localizedWidenTitle(
  title: string,
  widens: readonly ScheduleEnvelopePart[],
  workspaceName: string | undefined,
  accessLevel: ScheduleEnvelope['accessLevel'],
  locale: UiLanguage,
): string {
  const { t } = serverTranslator(locale);
  const part = WIDEN_ORDER.find((p) => widens.includes(p)) ?? 'RUNS_PER_WEEK';
  if (part === 'DIAGNOSTIC_COMMANDS') return t('server.pushScheduleWidenTitleDiagnosticCommands', { title });
  if (part === 'PROBE_COMMAND') return t('server.pushScheduleWidenTitleProbeCommand', { title });
  if (part === 'WORKSPACE') return t('server.pushScheduleWidenTitleWorkspace', { title, workspace: workspaceName ?? '' });
  if (part === 'RUNS_PER_WEEK') return t('server.pushScheduleWidenTitleRunsPerWeek', { title });
  return accessLevel === 'LAND'
    ? t('server.pushScheduleWidenTitleLand', { title })
    : t('server.pushScheduleWidenTitleAccessLevel', { title });
}

/** A run's widen: "Let Codex stable check open PRs?" with its Now and Asked. */
export function widenCopy(input: {
  title: string;
  reason: string | null;
  widens: readonly ScheduleEnvelopePart[];
  now: ScheduleEnvelope;
  asked: ScheduleEnvelope;
  ruleNow: ScheduleRule | null;
  ruleAsked: ScheduleRule | null;
  workspaceNames: Record<string, string>;
}, locale: UiLanguage = 'en'): ScheduleCopy {
  const sides = scheduleEnvelopeSides(input);
  const access = WIDEN_ORDER.find((p) => input.widens.includes(p)) === 'ACCESS_LEVEL';
  const nowSide = sides.now ? (access ? sides.now.lead : sides.now.text) : '';
  const askedSide = access ? `${sides.asked.lead}${SCHEDULE_COPY.separator}${sides.asked.detail}` : sides.asked.text;
  const reason = (input.reason ?? '').trim();
  const { t } = serverTranslator(locale);
  const body = reason
    ? t('server.pushScheduleWidenBody', { reason, now: nowSide, asked: askedSide })
    : t('server.pushScheduleWidenBodyNoReason', { now: nowSide, asked: askedSide });
  const enBody = reason
    ? serverTranslator('en').t('server.pushScheduleWidenBody', { reason, now: nowSide, asked: askedSide })
    : serverTranslator('en').t('server.pushScheduleWidenBodyNoReason', { now: nowSide, asked: askedSide });
  const title = localizedWidenTitle(input.title, input.widens, input.workspaceNames[input.asked.workspaceId], input.asked.accessLevel, locale);
  return { title: line(title, 120), body: line(body), why: line(enBody, WHY_MAX) };
}

/**
 * The collapse id of a finding's push. The key is free text up to 200 characters, so it is digested with the
 * schedule's id: the same key on the same schedule still collapses to one banner, and the id stays at 49 bytes,
 * inside APNs's 64.
 */
export function findingCollapseId(scheduleId: string, key: string): string {
  return `schedule-finding-${createHash('sha256').update(JSON.stringify([scheduleId, key])).digest('hex').slice(0, 32)}`;
}

export function findingCopy(title: string, summary: string): { title: string; body: string } {
  return { title: line(title, 120), body: line(summary) };
}

/**
 * A WHEN schedule's firing, told once when its run reports (docs/condition-triggers-design.md §5.2), whatever key the
 * run chose: the board's frame 5, "Ceph capacity guard: raw used above 90%, read 90.4%", then what the run found, or
 * that it found nothing. `firing` is null when the schedule's rule no longer names the condition that fired.
 */
export function firingCopy(input: {
  title: string;
  firing: { text: string; reading: string } | null;
  outcome: 'CHANGED' | 'NO_CHANGE';
  summary: string | null;
}, locale: UiLanguage = 'en'): { title: string; body: string } {
  const { t } = serverTranslator(locale);
  const f = input.firing;
  const words = f ? (/^[A-Z][a-z]/.test(f.text) ? f.text[0].toLowerCase() + f.text.slice(1) : f.text) : null;
  const title = f && words !== null
    ? t('server.pushScheduleFiringTitle', { title: input.title, condition: words, reading: f.reading })
    : t('server.pushScheduleFiringTitleFallback', { title: input.title });
  const summary = input.summary?.trim() || null;
  const body = input.outcome === 'CHANGED'
    ? summary ?? t('server.pushScheduleFiringBodyChangedFallback')
    : summary
      ? t('server.pushScheduleFiringBodyNoChangeWithSummary', { summary })
      : t('server.pushScheduleFiringBodyNoChange');
  return { title: line(title, 120), body: line(body) };
}

/** One banner per firing: a repeat is its own run, so its own banner. */
export function firingCollapseId(runId: string): string {
  return `schedule-firing-${runId}`;
}

export function goalReachedCopy(title: string, locale: UiLanguage = 'en'): { title: string; body: string } {
  const { t } = serverTranslator(locale);
  return {
    title: line(t('server.pushScheduleGoalReachedTitle', { title }), 120),
    body: t('server.pushScheduleGoalReachedBody'),
  };
}

/**
 * A run failed NO_REPORT or ENGINE_CRASHED that reported after the owner stepped in (§7.1): what it reported, over the
 * failure's banner.
 */
export function reportedLateCopy(title: string, summary: string, locale: UiLanguage = 'en'): { title: string; body: string } {
  const { t } = serverTranslator(locale);
  return { title: line(t('server.pushScheduleReportedLateTitle', { title }), 120), body: line(summary) };
}

/** §8.5: the one push for a planned end reached, "Stopped as planned after 12 runs". */
export function plannedEndCopy(title: string, runs: number, locale: UiLanguage = 'en'): { title: string; body: string } {
  const { t } = serverTranslator(locale);
  return { title: line(title, 120), body: t('server.pushSchedulePlannedEndBody', { runs }) };
}

export function onceMissedCopy(title: string, locale: UiLanguage = 'en'): { title: string; body: string } {
  const { t } = serverTranslator(locale);
  return {
    title: line(t('server.pushScheduleOnceMissedTitle', { title }), 120),
    body: t('server.pushScheduleOnceMissedBody'),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Filing and closing, inside the caller's transaction
// ---------------------------------------------------------------------------------------------------------------

type Tx = Prisma.TransactionClient;

export interface ScheduleItemFiling {
  kind: ScheduleItemKind;
  ownerId: string;
  /** Who the item is shown beside: the run's session, or the conversation the schedule came from. */
  askedBySessionId: string;
  scheduleId: string;
  scheduleRunId?: string | null;
  approvalId?: string | null;
  scheduleChangeRequestId?: string | null;
  workspaceId?: string | null;
  /** One row per key under its asking session, whatever the replays. */
  key: string;
  title: string;
  why: string;
}

/** File an item; null when its key was already filed (a replay), so the owner is told once. */
export async function fileScheduleItem(tx: Tx, filing: ScheduleItemFiling): Promise<string | null> {
  const [row] = await tx.ownerRequest.createManyAndReturn({
    data: [{
      ownerId: filing.ownerId,
      askedBySessionId: filing.askedBySessionId,
      kind: filing.kind,
      state: 'PENDING',
      title: filing.title,
      why: filing.why,
      scheduleId: filing.scheduleId,
      scheduleRunId: filing.scheduleRunId ?? null,
      approvalId: filing.approvalId ?? null,
      scheduleChangeRequestId: filing.scheduleChangeRequestId ?? null,
      workspaceId: filing.workspaceId ?? null,
      clientRequestId: filing.key,
    }],
    skipDuplicates: true,
    select: { id: true },
  });
  return row?.id ?? null;
}

export interface ScheduleItemMatch {
  scheduleId: string;
  kinds: readonly ScheduleItemKind[];
  scheduleRunId?: string;
  approvalIds?: readonly string[];
  /** Approval items whose card is NOT one of these. */
  approvalIdsNotIn?: readonly string[];
  scheduleChangeRequestId?: string;
}

/** Close the PENDING items that match: WITHDRAWN with why, or DONE when the owner answered what they pointed at. */
export async function closeScheduleItems(
  tx: Tx,
  match: ScheduleItemMatch,
  how: { state: 'WITHDRAWN' | 'DONE'; note: string; byUserId?: string | null; now: Date },
): Promise<number> {
  const closed = await tx.ownerRequest.updateMany({
    where: {
      scheduleId: match.scheduleId,
      state: 'PENDING',
      kind: { in: [...match.kinds] },
      ...(match.scheduleRunId ? { scheduleRunId: match.scheduleRunId } : {}),
      ...(match.approvalIds ? { approvalId: { in: [...match.approvalIds] } } : {}),
      ...(match.approvalIdsNotIn ? { approvalId: { notIn: [...match.approvalIdsNotIn] } } : {}),
      ...(match.scheduleChangeRequestId ? { scheduleChangeRequestId: match.scheduleChangeRequestId } : {}),
    },
    data: {
      state: how.state,
      resolvedAt: how.now,
      resolutionNote: how.note,
      ...(how.byUserId ? { resolvedByUserId: how.byUserId } : {}),
    },
  });
  return closed.count;
}

/**
 * The session a schedule's item is shown beside when no run's session is: the conversation it came from, else the
 * latest run's. Null only for a schedule no session ever touched; its items are then pushed and not filed.
 */
export async function scheduleHomeSession(
  tx: Tx,
  schedule: { id: string; createdFromSessionId: string | null },
): Promise<string | null> {
  if (schedule.createdFromSessionId) return schedule.createdFromSessionId;
  const last = await tx.scheduleRun.findFirst({
    where: { scheduleId: schedule.id, sessionId: { not: null } },
    orderBy: { plannedAt: 'desc' },
    select: { sessionId: true },
  });
  return last?.sessionId ?? null;
}

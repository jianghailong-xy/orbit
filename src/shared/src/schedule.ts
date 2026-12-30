/**
 * Scheduled tasks for the clients (docs/scheduled-tasks-design.md §9.2): the words the boards put on screen, the
 * shapes the REST doors answer with (§9.1, src/apiserver/src/schedules/schedule-views.ts), and the pure rules that
 * turn those shapes into what a client draws — the timeline's groups, a row's circle, a rule in words, the Costs
 * line, an envelope card's Now / Asked, and who made a change in the history.
 *
 * The words are catalog keys (src/shared/locales/<language>/projects.json): SCHEDULE_COPY names the key of every line the
 * boards put on screen, and a caller resolves one with `t`. contracts/schedule.contract.json holds the same path → key
 * table, so OrbitKit and Android draw the same keys. The boards are docs/mocks/scheduled-tasks/web/01-board.png,
 * web/02-board.png and 02-agent-first.png; their text is in web/capture/*.mjs and 02-agent-first.html.
 *
 * Every function that words something takes a trailing `t`: a client passes the translator it loaded; left out, the words
 * are English, which is what the server writes and stores.
 */

import { CONDITION_KEEPS_AWAKE_LINE, type ConditionCompareOp, type ConditionState } from './condition';
import type { Decider } from './dto';
import { t as englishT } from './i18n/generated/en.js';
import type { createTranslator } from './i18n/generated/keys.js';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

// ---------------------------------------------------------------------------------------------------------------
// Closed sets (schema.prisma, schedule-envelope.ts, schedule-attention.ts, schedule-runs.service.ts)
// ---------------------------------------------------------------------------------------------------------------

export const SCHEDULE_STATES = ['ACTIVE', 'PAUSED', 'HELD', 'ENDED'] as const;
export type ScheduleState = (typeof SCHEDULE_STATES)[number];

export const SCHEDULE_ACCESS_LEVELS = ['CHECK_ONLY', 'OPEN_PR', 'LAND'] as const;
export type ScheduleAccessLevel = (typeof SCHEDULE_ACCESS_LEVELS)[number];

export const SCHEDULE_CHANGED_BY = ['USER', 'SESSION', 'RUN'] as const;
export type ScheduleChangedBy = (typeof SCHEDULE_CHANGED_BY)[number];

export const SCHEDULE_ENDED_REASONS = ['DELETED', 'END_REACHED', 'GOAL_REACHED'] as const;
export type ScheduleEndedReason = (typeof SCHEDULE_ENDED_REASONS)[number];

/** CONDITION: a WHEN rule's condition fired; its `plannedAt` is the firing sample's time. */
export const SCHEDULE_RUN_TRIGGERS = ['SCHEDULED', 'CATCH_UP', 'MANUAL', 'CONDITION'] as const;
export type ScheduleRunTrigger = (typeof SCHEDULE_RUN_TRIGGERS)[number];

export const SCHEDULE_RUN_STATES = [
  'QUEUED', 'RUNNING', 'AWAITING_APPROVAL', 'NO_CHANGE', 'CHANGED', 'FAILED', 'SKIPPED', 'MISSED', 'HELD', 'CANCELLED',
] as const;
export type ScheduleRunState = (typeof SCHEDULE_RUN_STATES)[number];

/**
 * §7.2, plus OVER_BUDGET, which S2d adds for a MISSED run. RUN_LIMIT names runs that failed before the run limit was
 * removed (migration 1850); no run fails for it now. RAN_EARLY names a slot SKIPPED because an owner's Run now just
 * before it did its work (§8.4).
 */
export const SCHEDULE_FAILURE_REASONS = [
  'RUNNER_UNAVAILABLE', 'RUNNER_FULL', 'QUOTA', 'ENGINE_CRASHED_BEFORE_START', 'REPORTED_FAILED', 'NO_REPORT', 'ENGINE_CRASHED',
  'APPROVAL_TIMEOUT', 'RUN_LIMIT', 'CANCELLED_BY_OWNER', 'OVER_BUDGET', 'LANDING_FAILED', 'RAN_EARLY',
] as const;
export type ScheduleFailureReason = (typeof SCHEDULE_FAILURE_REASONS)[number];

/** §6.1. */
export const SCHEDULE_HELD_REASONS = [
  'WORKSPACE_NOT_OWNED', 'WORKSPACE_DELETED', 'WORKSPACE_DISABLED', 'AGENT_MISSING', 'AGENT_DISABLED',
  'OUTSIDE_ENVELOPE', 'ACCESS_NOT_ENFORCEABLE', 'MODE_WIDER_THAN_ACCOUNT_DEFAULT', 'NO_REPOSITORY', 'SESSION_REFUSED', 'WORKTREE_DISABLED',
] as const;
export type ScheduleHeldReason = (typeof SCHEDULE_HELD_REASONS)[number];

/** PROBE_COMMAND: a WHEN rule's probe command other than the one the owner approved. */
export const SCHEDULE_ENVELOPE_PARTS = ['WORKSPACE', 'ACCESS_LEVEL', 'RUNS_PER_WEEK', 'PROBE_COMMAND'] as const;
/**
 * DIAGNOSTIC_COMMANDS: a WHEN rule's diagnostic commands naming one the owner has not approved
 * (docs/condition-triggers-design.md §7). Not yet in contracts/schedule.contract.json, like the rest of
 * SCHEDULE_CONDITION_COPY: OrbitKit and Android take it there when they draw the list.
 */
export const SCHEDULE_CONDITION_ENVELOPE_PARTS = ['DIAGNOSTIC_COMMANDS'] as const;
export type ScheduleEnvelopePart =
  | (typeof SCHEDULE_ENVELOPE_PARTS)[number]
  | (typeof SCHEDULE_CONDITION_ENVELOPE_PARTS)[number];

export const SCHEDULE_REQUEST_KINDS = ['CREATE', 'UPDATE'] as const;
export type ScheduleRequestKind = (typeof SCHEDULE_REQUEST_KINDS)[number];

export const SCHEDULE_REQUEST_STATES = ['PENDING', 'ALLOWED', 'DECLINED', 'SUPERSEDED'] as const;
export type ScheduleRequestState = (typeof SCHEDULE_REQUEST_STATES)[number];

/** The Waiting on you kinds no session can file (schedule-attention.ts). */
export const SCHEDULE_WAITING_KINDS = ['SCHEDULE_FAILED', 'SCHEDULE_HELD', 'SCHEDULE_APPROVAL', 'SCHEDULE_WIDEN'] as const;
export type ScheduleWaitingKind = (typeof SCHEDULE_WAITING_KINDS)[number];

/** Where a run's session stands in the history (§7.4). */
export const SCHEDULE_RUN_SESSION_STATES = ['OPEN', 'COMPLETED', 'TRASH', 'GONE'] as const;
export type ScheduleRunSessionState = (typeof SCHEDULE_RUN_SESSION_STATES)[number];

/** Why Allow withdrew a card instead of applying it (409 SCHEDULE_REQUEST_STALE). */
export const SCHEDULE_STALE_REASONS = ['REVISION_MOVED', 'WORKSPACE_GONE'] as const;
export type ScheduleStaleReason = (typeof SCHEDULE_STALE_REASONS)[number];

export const SCHEDULE_WEEKDAYS = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'] as const;
export type ScheduleWeekday = (typeof SCHEDULE_WEEKDAYS)[number];

/** The refusals a control (Run now, Pause, Resume, Undo, Delete, Stop) can answer with; OVER_BUDGET comes with S2d. */
export const SCHEDULE_CONTROL_REFUSALS = [
  'SCHEDULE_NOT_FOUND', 'SCHEDULE_ENDED', 'SCHEDULE_NOT_ACTIVE', 'SCHEDULE_NOT_PAUSED', 'SCHEDULE_START_CHECK_FAILED',
  'SCHEDULE_LIMIT', 'SCHEDULE_UNDO_STALE', 'SCHEDULE_ALREADY_UNDONE', 'SCHEDULE_UNDO_CREATION',
  'SCHEDULE_REVISION_NOT_FOUND', 'SCHEDULE_RUN_NOT_FOUND', 'SCHEDULE_RUN_NOT_ACTIVE', 'SCHEDULE_RUN_ENDED',
  'SCHEDULE_OVER_BUDGET',
] as const;
export type ScheduleControlRefusal = (typeof SCHEDULE_CONTROL_REFUSALS)[number];

// ---------------------------------------------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------------------------------------------

/** Between two facts on one line, in every language. */
export const SCHEDULE_SEPARATOR = ' · ';

/** Every line of the boards, as its catalog key. */
export const SCHEDULE_COPY = {
  nav: { scheduled: 'projects.scheduleNavScheduled' },
  page: {
    title: 'projects.schedulePageTitle',
    allWorkspaces: 'projects.schedulePageAllWorkspaces',
    /** The days above Today, one a scroll up from the top (schedulePastDays): the hint names the day it would bring. */
    earlierDays: 'projects.schedulePageEarlierDays',
    loadingEarlier: 'projects.schedulePageLoadingEarlier',
    noEarlier: 'projects.schedulePageNoEarlier',
    earlierFailed: 'projects.schedulePageEarlierFailed',
    dayRuns: { one: 'projects.schedulePageDayRunsOne', other: 'projects.schedulePageDayRunsOther' },
    dayFailed: 'projects.schedulePageDayFailed',
    noRunsOn: 'projects.schedulePageNoRunsOn',
    noRunsBetween: 'projects.schedulePageNoRunsBetween',
    showingDay: 'projects.schedulePageShowingDay',
    backToToday: 'projects.schedulePageBackToToday',
  },
  groups: {
    TODAY: 'projects.scheduleGroupsToday',
    TOMORROW: 'projects.scheduleGroupsTomorrow',
    LATER: 'projects.scheduleGroupsLater',
    PAUSED: 'projects.scheduleGroupsPaused',
  },
  /** A day of the rest of the week, as a group name and in "First run Monday". */
  weekdays: {
    MON: 'projects.scheduleWeekdaysMon', TUE: 'projects.scheduleWeekdaysTue', WED: 'projects.scheduleWeekdaysWed', THU: 'projects.scheduleWeekdaysThu', FRI: 'projects.scheduleWeekdaysFri', SAT: 'projects.scheduleWeekdaysSat', SUN: 'projects.scheduleWeekdaysSun',
  },
  /** "Mondays 10:00". */
  weekdaysPlural: {
    MON: 'projects.scheduleWeekdaysPluralMon', TUE: 'projects.scheduleWeekdaysPluralTue', WED: 'projects.scheduleWeekdaysPluralWed', THU: 'projects.scheduleWeekdaysPluralThu', FRI: 'projects.scheduleWeekdaysPluralFri', SAT: 'projects.scheduleWeekdaysPluralSat', SUN: 'projects.scheduleWeekdaysPluralSun',
  },
  weekdaysShort: { MON: 'projects.scheduleWeekdaysShortMon', TUE: 'projects.scheduleWeekdaysShortTue', WED: 'projects.scheduleWeekdaysShortWed', THU: 'projects.scheduleWeekdaysShortThu', FRI: 'projects.scheduleWeekdaysShortFri', SAT: 'projects.scheduleWeekdaysShortSat', SUN: 'projects.scheduleWeekdaysShortSun' },
  months: ['projects.scheduleMonths1', 'projects.scheduleMonths2', 'projects.scheduleMonths3', 'projects.scheduleMonths4', 'projects.scheduleMonths5', 'projects.scheduleMonths6', 'projects.scheduleMonths7', 'projects.scheduleMonths8', 'projects.scheduleMonths9', 'projects.scheduleMonths10', 'projects.scheduleMonths11', 'projects.scheduleMonths12'],
  /** A day as a group's subtitle ("Fri, Nov 14", "Nov 17") and as a date in a sentence ("Nov 13"). */
  dates: {
    dayWithWeekday: 'projects.scheduleDatesDayWithWeekday',
    day: 'projects.scheduleDatesDay',
    today: 'projects.scheduleDatesToday',
    tomorrow: 'projects.scheduleDatesTomorrow',
    todayLower: 'projects.scheduleDatesTodayLower',
    tomorrowLower: 'projects.scheduleDatesTomorrowLower',
    yesterday: 'projects.scheduleDatesYesterday',
    yesterdayLower: 'projects.scheduleDatesYesterdayLower',
    at: 'projects.scheduleDatesAt',
    dateAt: 'projects.scheduleDatesDateAt',
  },
  /** A rule in words: `short` on cards and in the iOS inspector, `long` on a row's second line and the web inspector. */
  rules: {
    short: {
      daily: 'projects.scheduleRulesShortDaily',
      weekday: 'projects.scheduleRulesShortWeekday',
      weekdays: 'projects.scheduleRulesShortWeekdays',
      days: 'projects.scheduleRulesShortDays',
      once: 'projects.scheduleRulesShortOnce',
    },
    long: {
      daily: 'projects.scheduleRulesLongDaily',
      weekday: 'projects.scheduleRulesLongWeekday',
      weekdays: 'projects.scheduleRulesLongWeekdays',
      days: 'projects.scheduleRulesLongDays',
      once: 'projects.scheduleRulesLongOnce',
    },
    daysSeparator: 'projects.scheduleRulesDaysSeparator',
  },
  /** Two sentences on one line: a space between them in English, nothing in Chinese. */
  sentences: 'projects.scheduleSentences',
  access: {
    CHECK_ONLY: { label: 'projects.scheduleAccessCheckOnlyLabel', detail: 'projects.scheduleAccessCheckOnlyDetail', brief: 'projects.scheduleAccessCheckOnlyBrief' },
    OPEN_PR: {
      label: 'projects.scheduleAccessOpenPrLabel',
      detail: 'projects.scheduleAccessOpenPrDetail',
      brief: 'projects.scheduleAccessOpenPrBrief',
    },
    LAND: {
      label: 'projects.scheduleAccessLandLabel',
      detail: 'projects.scheduleAccessLandDetail',
      brief: 'projects.scheduleAccessLandBrief',
    },
  },
  landing: { landed: 'projects.scheduleLandingLanded', failed: 'projects.scheduleLandingFailed' },
  costs: {
    upTo: 'projects.scheduleCostsUpTo',
    runsOnly: 'projects.scheduleCostsRunsOnly',
    runs: 'projects.scheduleCostsRuns',
    allowed: 'projects.scheduleCostsAllowed',
  },
  row: {
    runningFor: 'projects.scheduleRowRunningFor',
    pausedOn: 'projects.scheduleRowPausedOn',
    draft: 'projects.scheduleRowDraft',
    notified: 'projects.scheduleRowNotified',
    notNotified: 'projects.scheduleRowNotNotified',
    /** The phone's row line (schedulePhoneRowLine): "Daily 12:00 · web · running 21 min", "… · draft". */
    runningShort: 'projects.scheduleRowRunningShort',
    draftShort: 'projects.scheduleRowDraftShort',
    /** A schedule row's last-run line (scheduleLastRunLine): "Last run yesterday 10:00 · Passed · …". */
    lastRun: 'projects.scheduleRowLastRun',
    /**
     * A Run now's row (docs/mocks/schedule-run-now-covers-slot, §8.4): one that covers a slot names it, under way and
     * once it ended well; any other is an extra run. A scheduled run waiting behind one under way says for which.
     */
    inPlaceOf: 'projects.scheduleRowInPlaceOf',
    inPlaceOfShort: 'projects.scheduleRowInPlaceOfShort',
    ranEarly: 'projects.scheduleRowRanEarly',
    extraRun: 'projects.scheduleRowExtraRun',
    waitingBehind: 'projects.scheduleRowWaitingBehind',
  },
  tags: {
    failedInARow: 'projects.scheduleTagsFailedInARow',
    held: 'projects.scheduleTagsHeld',
    failed: 'projects.scheduleTagsFailed',
    known: 'projects.scheduleTagsKnown',
    new: 'projects.scheduleTagsNew',
    waiting: 'projects.scheduleTagsWaiting',
  },
  /** Every run state's label, for the history and a past row's tag. */
  runStates: {
    QUEUED: 'projects.scheduleRunStatesQueued',
    RUNNING: 'projects.scheduleRunStatesRunning',
    AWAITING_APPROVAL: 'projects.scheduleRunStatesAwaitingApproval',
    NO_CHANGE: 'projects.scheduleRunStatesNoChange',
    CHANGED: 'projects.scheduleRunStatesChanged',
    FAILED: 'projects.scheduleRunStatesFailed',
    SKIPPED: 'projects.scheduleRunStatesSkipped',
    MISSED: 'projects.scheduleRunStatesMissed',
    HELD: 'projects.scheduleRunStatesHeld',
    CANCELLED: 'projects.scheduleRunStatesCancelled',
  },
  /** Why a run failed, as a clause ("The last run ended without a report"); a run's own reasonText wins. */
  failureReasons: {
    RUNNER_UNAVAILABLE: 'projects.scheduleFailureReasonsRunnerUnavailable',
    RUNNER_FULL: 'projects.scheduleFailureReasonsRunnerFull',
    QUOTA: 'projects.scheduleFailureReasonsQuota',
    ENGINE_CRASHED_BEFORE_START: 'projects.scheduleFailureReasonsEngineCrashedBeforeStart',
    REPORTED_FAILED: 'projects.scheduleFailureReasonsReportedFailed',
    NO_REPORT: 'projects.scheduleFailureReasonsNoReport',
    ENGINE_CRASHED: 'projects.scheduleFailureReasonsEngineCrashed',
    APPROVAL_TIMEOUT: 'projects.scheduleFailureReasonsApprovalTimeout',
    RUN_LIMIT: 'projects.scheduleFailureReasonsRunLimit',
    CANCELLED_BY_OWNER: 'projects.scheduleFailureReasonsCancelledByOwner',
    OVER_BUDGET: 'projects.scheduleFailureReasonsOverBudget',
    LANDING_FAILED: 'projects.scheduleFailureReasonsLandingFailed',
    RAN_EARLY: 'projects.scheduleFailureReasonsRanEarly',
  },
  /** A run's reasonText as the server writes it (ScheduleRunView.reasonText), for the reasons whose sentence is shared. */
  runReasonTexts: {
    OVER_BUDGET: 'projects.scheduleRunReasonTextsOverBudget',
    RAN_EARLY: 'projects.scheduleRunReasonTextsRanEarly',
  },
  /** A failure that reported what went wrong says it, in the failure card and its push (one line, 120 characters). */
  failureReasonsWithSummary: {
    REPORTED_FAILED: 'projects.scheduleFailureReasonsWithSummaryReportedFailed',
    LANDING_FAILED: 'projects.scheduleFailureReasonsWithSummaryLandingFailed',
  },
  /**
   * Why a schedule is held, as a clause; `unnamed` says it without the agent's or workspace's name, `inWorkspace` says
   * which workspace a named agent is in; `until` is what has to change before Resume.
   */
  heldReasons: {
    WORKSPACE_NOT_OWNED: {
      clause: 'projects.scheduleHeldReasonsWorkspaceNotOwnedClause',
      unnamed: 'projects.scheduleHeldReasonsWorkspaceNotOwnedUnnamed',
      until: 'projects.scheduleHeldReasonsWorkspaceNotOwnedUntil',
    },
    WORKSPACE_DELETED: {
      clause: 'projects.scheduleHeldReasonsWorkspaceDeletedClause',
      unnamed: 'projects.scheduleHeldReasonsWorkspaceDeletedUnnamed',
      until: 'projects.scheduleHeldReasonsWorkspaceDeletedUntil',
    },
    WORKSPACE_DISABLED: {
      clause: 'projects.scheduleHeldReasonsWorkspaceDisabledClause',
      unnamed: 'projects.scheduleHeldReasonsWorkspaceDisabledUnnamed',
      until: 'projects.scheduleHeldReasonsWorkspaceDisabledUntil',
    },
    AGENT_MISSING: {
      clause: 'projects.scheduleHeldReasonsAgentMissingClause',
      unnamed: 'projects.scheduleHeldReasonsAgentMissingUnnamed',
      inWorkspace: 'projects.scheduleHeldReasonsAgentMissingInWorkspace',
      until: 'projects.scheduleHeldReasonsAgentMissingUntil',
    },
    AGENT_DISABLED: {
      clause: 'projects.scheduleHeldReasonsAgentDisabledClause',
      unnamed: 'projects.scheduleHeldReasonsAgentDisabledUnnamed',
      inWorkspace: 'projects.scheduleHeldReasonsAgentDisabledInWorkspace',
      until: 'projects.scheduleHeldReasonsAgentDisabledUntil',
    },
    OUTSIDE_ENVELOPE: { clause: 'projects.scheduleHeldReasonsOutsideEnvelopeClause', until: 'projects.scheduleHeldReasonsOutsideEnvelopeUntil' },
    ACCESS_NOT_ENFORCEABLE: {
      clause: 'projects.scheduleHeldReasonsAccessNotEnforceableClause',
      until: 'projects.scheduleHeldReasonsAccessNotEnforceableUntil',
    },
    MODE_WIDER_THAN_ACCOUNT_DEFAULT: {
      // Says what to change: Plan as the account default holds a CHECK_ONLY run on Claude Code (Default, §6.2) and
      // every OPEN_PR run; Default holds neither. `arrow` is ">", which a catalog message cannot hold.
      clause:
        'projects.scheduleHeldReasonsModeWiderThanAccountDefaultClause',
      until: 'projects.scheduleHeldReasonsModeWiderThanAccountDefaultUntil',
    },
    NO_REPOSITORY: {
      clause: 'projects.scheduleHeldReasonsNoRepositoryClause',
      unnamed: 'projects.scheduleHeldReasonsNoRepositoryUnnamed',
      until: 'projects.scheduleHeldReasonsNoRepositoryUntil',
    },
    SESSION_REFUSED: { clause: 'projects.scheduleHeldReasonsSessionRefusedClause', until: 'projects.scheduleHeldReasonsSessionRefusedUntil' },
    WORKTREE_DISABLED: {
      clause: 'projects.scheduleHeldReasonsWorktreeDisabledClause',
      unnamed: 'projects.scheduleHeldReasonsWorktreeDisabledUnnamed',
      until: 'projects.scheduleHeldReasonsWorktreeDisabledUntil',
    },
  },
  /** Why a schedule is held, as the few words the phone's row line has room for ("agent disabled"). */
  heldShort: {
    WORKSPACE_NOT_OWNED: 'projects.scheduleHeldShortWorkspaceNotOwned',
    WORKSPACE_DELETED: 'projects.scheduleHeldShortWorkspaceDeleted',
    WORKSPACE_DISABLED: 'projects.scheduleHeldShortWorkspaceDisabled',
    AGENT_MISSING: 'projects.scheduleHeldShortAgentMissing',
    AGENT_DISABLED: 'projects.scheduleHeldShortAgentDisabled',
    OUTSIDE_ENVELOPE: 'projects.scheduleHeldShortOutsideEnvelope',
    ACCESS_NOT_ENFORCEABLE: 'projects.scheduleHeldShortAccessNotEnforceable',
    MODE_WIDER_THAN_ACCOUNT_DEFAULT: 'projects.scheduleHeldShortModeWiderThanAccountDefault',
    NO_REPOSITORY: 'projects.scheduleHeldShortNoRepository',
    SESSION_REFUSED: 'projects.scheduleHeldShortSessionRefused',
    WORKTREE_DISABLED: 'projects.scheduleHeldShortWorktreeDisabled',
  },
  endedReasons: {
    DELETED: 'projects.scheduleEndedReasonsDeleted',
    END_REACHED: 'projects.scheduleEndedReasonsEndReached',
    GOAL_REACHED: 'projects.scheduleEndedReasonsGoalReached',
  },
  inspector: {
    nextRun: 'projects.scheduleInspectorNextRun',
    last: 'projects.scheduleInspectorLast',
    whatItDoes: 'projects.scheduleInspectorWhatItDoes',
    whatWasAsked: 'projects.scheduleInspectorWhatWasAsked',
    yourWordsIn: 'projects.scheduleInspectorYourWordsIn',
    notesForNextRun: 'projects.scheduleInspectorNotesForNextRun',
    leftByRunOf: 'projects.scheduleInspectorLeftByRunOf',
    thisMonth: 'projects.scheduleInspectorThisMonth',
    usage: 'projects.scheduleInspectorUsage',
    history: 'projects.scheduleInspectorHistory',
    session: 'projects.scheduleInspectorSession',
    late: 'projects.scheduleInspectorLate',
    draftMeta: 'projects.scheduleInspectorDraftMeta',
    openRun: 'projects.scheduleInspectorOpenRun',
  },
  /** A run's row opens its session in the inspector's column (docs/mocks/schedule-run-session ①). */
  runPane: {
    schedule: 'projects.scheduleRunPaneSchedule',
    /** A phone's run page: the bar's button that opens the schedule's sheet. No ›, which on a phone means a page. */
    phoneSchedule: 'projects.scheduleRunPanePhoneSchedule',
    openSession: 'projects.scheduleRunPaneOpenSession',
    took: 'projects.scheduleRunPaneTook',
    placeholder: 'projects.scheduleRunPanePlaceholder',
    sessionGone: 'projects.scheduleRunPaneSessionGone',
    ended: 'projects.scheduleRunPaneEnded',
  },
  /**
   * A schedule's column before a run (docs/mocks/schedule-run-session/02-not-started): its change conversation, led by a
   * card of the schedule as it is now.
   */
  notStarted: {
    state: 'projects.scheduleNotStartedState',
    waiting: 'projects.scheduleNotStartedWaiting',
    next: 'projects.scheduleNotStartedNext',
    noNext: 'projects.scheduleNotStartedNoNext',
    waitingFor: 'projects.scheduleNotStartedWaitingFor',
    paused: 'projects.scheduleNotStartedPaused',
    held: 'projects.scheduleNotStartedHeld',
    skipped: 'projects.scheduleNotStartedSkipped',
    notes: 'projects.scheduleNotStartedNotes',
    last: 'projects.scheduleNotStartedLast',
    reading: 'projects.scheduleNotStartedReading',
    checked: 'projects.scheduleNotStartedChecked',
    left: { minutes: 'projects.scheduleNotStartedLeftMinutes', hours: 'projects.scheduleNotStartedLeftHours', wholeHours: 'projects.scheduleNotStartedLeftWholeHours', days: 'projects.scheduleNotStartedLeftDays' },
  },
  actions: {
    runNow: 'projects.scheduleActionsRunNow',
    pause: 'projects.scheduleActionsPause',
    resume: 'projects.scheduleActionsResume',
    change: 'projects.scheduleActionsChange',
    rename: 'projects.scheduleActionsRename',
    delete: 'common.delete',
    undo: 'common.undo',
    open: 'projects.scheduleActionsOpen',
    create: 'projects.scheduleActionsCreate',
    notNow: 'projects.scheduleActionsNotNow',
    openConversation: 'projects.scheduleActionsOpenConversation',
    allow: 'projects.scheduleActionsAllow',
    openRun: 'projects.scheduleActionsOpenRun',
    pauseSchedule: 'projects.scheduleActionsPauseSchedule',
    openSchedule: 'projects.scheduleActionsOpenSchedule',
    openAgentSettings: 'projects.scheduleActionsOpenAgentSettings',
    alwaysAllow: 'projects.scheduleActionsAlwaysAllow',
    allowOnce: 'projects.scheduleActionsAllowOnce',
    deny: 'projects.scheduleActionsDeny',
    stop: 'projects.scheduleActionsStop',
    openLastRun: 'projects.scheduleActionsOpenLastRun',
  },
  deleteConfirm: {
    title: 'projects.scheduleDeleteConfirmTitle',
    body: 'projects.scheduleDeleteConfirmBody',
    confirm: 'common.delete',
    cancel: 'common.cancel',
  },
  /** The phone's Rename… (§8.4 *Rename*): an alert with one text field. Web and macOS edit the title in place. */
  renameAlert: {
    title: 'projects.scheduleRenameAlertTitle',
    body: 'projects.scheduleRenameAlertBody',
    cancel: 'common.cancel',
    save: 'common.save',
  },
  /** The phone's Stop on a run under way: asks first, as Delete does. */
  stopConfirm: {
    title: 'projects.scheduleStopConfirmTitle',
    body: 'projects.scheduleStopConfirmBody',
    confirm: 'projects.scheduleStopConfirmConfirm',
    cancel: 'common.cancel',
  },
  /** The decline button of an envelope card, by what it widens. */
  keep: {
    ACCESS_LEVEL: 'projects.scheduleKeepAccessLevel',
    RUNS_PER_WEEK: 'projects.scheduleKeepRunsPerWeek',
    WORKSPACE: 'projects.scheduleKeepWorkspace',
    other: 'projects.scheduleKeepOther',
  },
  every: {
    minutes: 'projects.scheduleEveryMinutes',
    hour: 'projects.scheduleEveryHour',
    hours: 'projects.scheduleEveryHours',
    window: 'projects.scheduleEveryWindow',
    from: 'projects.scheduleEveryFrom',
    days: 'projects.scheduleEveryDays',
    workweek: 'projects.scheduleEveryWorkweek',
    weekend: 'projects.scheduleEveryWeekend',
  },
  /** The planned end (§8.5) and the line a run of missed slots collapses into. */
  end: {
    until: 'projects.scheduleEndUntil',
    today: 'projects.scheduleEndToday',
    tomorrow: 'projects.scheduleEndTomorrow',
    runsLeft: 'projects.scheduleEndRunsLeft',
    missed: 'projects.scheduleEndMissed',
    missedDated: 'projects.scheduleEndMissedDated',
    endLabel: 'projects.scheduleEndEndLabel',
    extend: 'projects.scheduleEndExtend',
    remove: 'projects.scheduleEndRemove',
    extendAsk: 'projects.scheduleEndExtendAsk',
    removeAsk: 'projects.scheduleEndRemoveAsk',
  },
  history: {
    who: { USER: 'projects.scheduleHistoryWhoUser', SESSION: 'projects.scheduleHistoryWhoSession', RUN: 'projects.scheduleHistoryWhoRun', ALLOWED: 'projects.scheduleHistoryWhoAllowed' },
    /** In a team, of a member other than the reader: a card's Allow names them; a change by hand keeps nobody. */
    whoMember: { USER: 'projects.scheduleHistoryWhoMember', ALLOWED: 'projects.scheduleHistoryWhoAllowedByMember' },
    fields: {
      title: 'projects.scheduleHistoryFieldsTitle',
      prompt: 'projects.scheduleHistoryFieldsPrompt',
      readBack: 'projects.scheduleHistoryFieldsReadBack',
      intent: 'projects.scheduleHistoryFieldsIntent',
      rule: 'projects.scheduleHistoryFieldsRule',
      timezone: 'projects.scheduleHistoryFieldsTimezone',
      endAt: 'projects.scheduleHistoryFieldsEndAt',
      maxRuns: 'projects.scheduleHistoryFieldsMaxRuns',
      accessLevel: 'projects.scheduleHistoryFieldsAccessLevel',
      workspaceId: 'projects.scheduleHistoryFieldsWorkspaceId',
    },
    change: 'projects.scheduleHistoryChange',
    changeTo: 'projects.scheduleHistoryChangeTo',
    changeText: 'projects.scheduleHistoryChangeText',
    ruleChange: 'projects.scheduleHistoryRuleChange',
    created: 'projects.scheduleHistoryCreated',
    paused: 'projects.scheduleHistoryPaused',
    resumed: 'projects.scheduleHistoryResumed',
    ended: 'projects.scheduleHistoryEnded',
    renamed: 'projects.scheduleHistoryRenamed',
    noEnd: 'projects.scheduleHistoryNoEnd',
  },
  /** A schedule's change conversation (§8.2, board 03-change): Orbit's opening, its strip, its input. */
  changeConversation: {
    title: 'projects.scheduleChangeConversationTitle',
    lead: 'projects.scheduleChangeConversationLead',
    does: 'projects.scheduleChangeConversationDoes',
    when: 'projects.scheduleChangeConversationWhen',
    runsIn: 'projects.scheduleChangeConversationRunsIn',
    may: 'projects.scheduleChangeConversationMay',
    costs: 'projects.scheduleChangeConversationCosts',
    tail: 'projects.scheduleChangeConversationTail',
    placeholder: 'projects.scheduleChangeConversationPlaceholder',
    openSchedule: 'projects.scheduleChangeConversationOpenSchedule',
    openInScheduled: 'projects.scheduleChangeConversationOpenInScheduled',
    conversation: 'projects.scheduleChangeConversationConversation',
  },
  record: {
    changed: 'projects.scheduleRecordChanged',
    ended: 'projects.scheduleRecordEnded',
    byThisRun: 'projects.scheduleRecordByThisRun',
    byYou: 'projects.scheduleRecordByYou',
    byMember: 'projects.scheduleRecordByMember',
    byASession: 'projects.scheduleRecordByASession',
  },
  createCard: {
    title: 'projects.scheduleCreateCardTitle',
    when: 'projects.scheduleCreateCardWhen',
    runsIn: 'projects.scheduleCreateCardRunsIn',
    may: 'projects.scheduleCreateCardMay',
    costs: 'projects.scheduleCreateCardCosts',
    today: 'projects.scheduleCreateCardToday',
    firstRun: 'projects.scheduleCreateCardFirstRun',
    firstRunInline: 'projects.scheduleCreateCardFirstRunInline',
    runsInEngine: 'projects.scheduleCreateCardRunsInEngine',
    zoneFromDevice: 'projects.scheduleCreateCardZoneFromDevice',
    notice: 'projects.scheduleCreateCardNotice',
    /** The notice with what this task finds ("versions", "issues"), as the boards word it per task. */
    noticeAbout: 'projects.scheduleCreateCardNoticeAbout',
  },
  envelopeCard: {
    landTitle: 'projects.scheduleEnvelopeCardLandTitle',
    titles: {
      ACCESS_LEVEL: 'projects.scheduleEnvelopeCardTitlesAccessLevel',
      RUNS_PER_WEEK: 'projects.scheduleEnvelopeCardTitlesRunsPerWeek',
      WORKSPACE: 'projects.scheduleEnvelopeCardTitlesWorkspace',
      PROBE_COMMAND: 'projects.scheduleEnvelopeCardTitlesProbeCommand',
    },
    now: 'projects.scheduleEnvelopeCardNow',
    asked: 'projects.scheduleEnvelopeCardAsked',
    accessSide: 'projects.scheduleEnvelopeCardAccessSide',
    appliesFromNextRun: 'projects.scheduleEnvelopeCardAppliesFromNextRun',
    checkedEachRun: 'projects.scheduleEnvelopeCardCheckedEachRun',
  },
  sessionPreview: {
    create: 'projects.scheduleSessionPreviewCreate',
    envelope: 'projects.scheduleSessionPreviewEnvelope',
  },
  waiting: {
    title: 'projects.scheduleWaitingTitle',
    kinds: { schedule: 'projects.scheduleWaitingKindsSchedule', run: 'projects.scheduleWaitingKindsRun' },
    failed: {
      title: 'projects.scheduleWaitingFailedTitle',
      titleInARow: 'projects.scheduleWaitingFailedTitleInARow',
      body: 'projects.scheduleWaitingFailedBody',
    },
    held: {
      title: 'projects.scheduleWaitingHeldTitle',
      body: 'projects.scheduleWaitingHeldBody',
    },
    approval: {
      title: 'projects.scheduleWaitingApprovalTitle',
      body: 'projects.scheduleWaitingApprovalBody',
      alwaysAllow: 'projects.scheduleWaitingApprovalAlwaysAllow',
    },
    widen: {
      body: 'projects.scheduleWaitingWidenBody',
    },
  },
  /** A push's banner where it is not the Waiting on you card's own words (board 1/2 ⑤, 2/2 ④). */
  push: {
    failedBody: 'projects.schedulePushFailedBody',
    goalReachedTitle: 'projects.schedulePushGoalReachedTitle',
    /**
     * §7.1: a run failed NO_REPORT or ENGINE_CRASHED that reported after the owner wrote to its session; replaces the
     * failure banner.
     */
    reportedLateTitle: 'projects.schedulePushReportedLateTitle',
    /** §8.5: a planned end (endAt or maxRuns) reached; also the ENDED row's read. */
    stoppedAsPlanned: 'projects.schedulePushStoppedAsPlanned',
  },
  empty: {
    lead: 'projects.scheduleEmptyLead',
    examples: [
      'projects.scheduleEmptyExamples1',
      'projects.scheduleEmptyExamples2',
      'projects.scheduleEmptyExamples3',
    ],
  },
  quickAdd: {
    placeholder: 'projects.scheduleQuickAddPlaceholder',
    hint: 'projects.scheduleQuickAddHint',
  },
  runSession: {
    crumb: 'projects.scheduleRunSessionCrumb',
    runOf: 'projects.scheduleRunSessionRunOf',
    strip: 'projects.scheduleRunSessionStrip',
    reported: 'projects.scheduleRunSessionReported',
    agent: 'projects.scheduleRunSessionAgent',
    duration: 'projects.scheduleRunSessionDuration',
  },
} as const;

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

const C = SCHEDULE_COPY;

/** The key a closed set's table holds for a value read off the wire; undefined for one this build does not know. */
function keyOf<T extends object>(table: T, key: string | null | undefined): T[keyof T] | undefined {
  return key && Object.hasOwn(table, key) ? table[key as keyof T] : undefined;
}

/** "Today" as a sentence says it inside a line ("today"), and "Tomorrow"; any other text as it is. */
function lowerDay(text: string, t: TranslateFn): string {
  for (const [day, lower] of [[C.dates.today, C.dates.todayLower], [C.dates.tomorrow, C.dates.tomorrowLower]] as const) {
    if (text.startsWith(t(day))) return t(lower) + text.slice(t(day).length);
  }
  return text;
}

/**
 * A WHEN rule's words (docs/condition-triggers-design.md §6.1; condition-triggers board ③ ⑥): the rule as a row and a
 * card say it, the create card's When lines, and what an envelope card for a new probe command says beside its title
 * (SCHEDULE_COPY.envelopeCard.titles.PROBE_COMMAND). Not yet in contracts/schedule.contract.json: OrbitKit and Android
 * take it there when they draw these lines (C6).
 */
export const SCHEDULE_CONDITION_COPY = {
  rules: {
    /** "Raw used above 90%": the condition in the agent's words. */
    short: 'projects.scheduleConditionRulesShort',
    long: 'projects.scheduleConditionRulesLong',
  },
  /** "Raw used above 90% for 10 min". */
  held: 'projects.scheduleConditionHeld',
  rearm: 'projects.scheduleConditionRearm',
  rearmWhenFalse: 'projects.scheduleConditionRearmWhenFalse',
  rearmOps: {
    GT: 'projects.scheduleConditionRearmOpsGt',
    GTE: 'projects.scheduleConditionRearmOpsGte',
    LT: 'projects.scheduleConditionRearmOpsLt',
    LTE: 'projects.scheduleConditionRearmOpsLte',
    EQ: 'projects.scheduleConditionRearmOpsEq',
    EXIT_ZERO: 'projects.scheduleConditionRearmOpsExitZero',
  },
  /** A repeat (§5.1): one more line under When, and the inspector's Condition block, in words. */
  repeat: 'projects.scheduleConditionRepeat',
  repeatUnits: {
    hours: 'projects.scheduleConditionRepeatUnitsHours',
    minutes: 'projects.scheduleConditionRepeatUnitsMinutes',
  },
  checked: 'projects.scheduleConditionChecked',
  checkedNoRunner: 'projects.scheduleConditionCheckedNoRunner',
  /** Under the check line, when the workspace is on Orbit Cloud (§4.2): it stays awake while the condition waits. */
  keepsAwake: 'projects.scheduleConditionKeepsAwake',
  seconds: 'projects.scheduleConditionSeconds',
  minutes: 'projects.scheduleConditionMinutes',
  hours: 'projects.scheduleConditionHours',
  /**
   * The create card's line under the probe command (§7): the exact read-only commands the condition's runs may run
   * with nobody asked, approved by the same press. Shown only when there are any.
   */
  mayRun: 'projects.scheduleConditionMayRun',
  /** An envelope card for diagnostic commands the owner has not approved: its title, decline button and note. */
  diagnosticsTitle: 'projects.scheduleConditionDiagnosticsTitle',
  diagnosticsKeep: 'projects.scheduleConditionDiagnosticsKeep',
  diagnosticsNote: 'projects.scheduleConditionDiagnosticsNote',
  diagnosticsNone: 'projects.scheduleConditionDiagnosticsNone',
  /** A condition run's record, when its door refused commands (§7): one line, the commands verbatim. */
  refused: 'projects.scheduleConditionRefused',
  /** The decline button of a card for a new probe command. */
  keep: 'projects.scheduleConditionKeep',
  /** Under a card for a new probe command: changing the command is changing what was approved (board ⑥). */
  commandNote: 'projects.scheduleConditionCommandNote',
} as const;

const CC = SCHEDULE_CONDITION_COPY;

// ---------------------------------------------------------------------------------------------------------------
// REST shapes (schedule-views.ts, schedule-reads.service.ts, schedules.controller.ts)
// ---------------------------------------------------------------------------------------------------------------

/** A WHEN rule's condition (docs/condition-triggers-design.md §3), every default written out. */
export interface ScheduleWhenCondition {
  text: string;
  command: string;
  compare: { op: ConditionCompareOp; value: number | null };
  holdSeconds: number;
  rearm: { op: ConditionCompareOp; value: number | null } | null;
  intervalSeconds: number;
  unit: string | null;
  timeoutSeconds: number;
  /** Fire again every this many seconds while it still holds; null (or absent on an older rule) fires once. */
  repeatSeconds?: number | null;
}

export type ScheduleRule =
  | { kind: 'ONCE'; at: string }
  | { kind: 'DAILY'; time: string }
  | { kind: 'WEEKLY'; time: string; weekdays: ScheduleWeekday[] }
  /**
   * Sub-daily: slots every `minutes` (30, 60, 120, 180, 240, 360, 480 or 720) from `time` through `until`
   * (inclusive) or the end of the day, on `weekdays`, on the local wall clock. The server always writes `time` and
   * `weekdays`, so a client that predates EVERY reads it as a weekly rule.
   */
  | { kind: 'EVERY'; minutes: number; time: string; weekdays: ScheduleWeekday[]; until?: string }
  /** Starts when its condition fires; `conditionId` is null on a create card, before Create writes the condition. */
  | { kind: 'WHEN'; conditionId: string | null; runsPerWeek: number; condition: ScheduleWhenCondition; diagnosticCommands?: string[] };

/** A WHEN schedule's condition as a list shows it: the newest reading and its age (condition-triggers board ④). */
export interface ScheduleConditionReading {
  id: string;
  text: string;
  unit: string | null;
  state: ConditionState;
  lastValue: number | null;
  lastSampleAt: string | null;
}

export interface ScheduleEnvelope {
  workspaceId: string;
  accessLevel: ScheduleAccessLevel;
  runsPerWeek: number;
  /** A WHEN rule's approved probe command, as its sha256; null or absent for a timed schedule. */
  commandHash?: string | null;
  /** A WHEN rule's approved diagnostic commands (§7), verbatim; [] or absent for none. */
  diagnosticCommands?: string[];
}

export interface ScheduleLink {
  url: string;
  title?: string | null;
}

/** `GET /api/schedules/:id/runs`, `lastRun`, `recentRuns`, `POST /api/schedules/:id/run`. */
export interface ScheduleRunView {
  id: string;
  scheduleId: string;
  scheduleRevision: number;
  plannedAt: string;
  trigger: ScheduleRunTrigger;
  state: ScheduleRunState;
  attempt: number;
  startedAt: string | null;
  endedAt: string | null;
  sessionId: string | null;
  key: string | null;
  summary: string | null;
  links: unknown;
  /** A closed set (§7.2); typed loosely so a reason added later does not break a client. */
  failureReason: ScheduleFailureReason | (string & {}) | null;
  heldReason: ScheduleHeldReason | (string & {}) | null;
  /** S2d: the server's own line for why the run did not happen; preferred over the client's words when present. */
  reasonText?: string | null;
  /** Where the run's session stands (§7.4), where the door reads it. */
  session?: { id: string; state: ScheduleRunSessionState } | null;
  /**
   * What a run its condition started asked to run that was not one of its diagnostic commands, refused with no card
   * (docs/condition-triggers-design.md §7); [] for none. Absent from a server that predates it.
   */
  refusedCommands?: string[];
  /**
   * The slot an owner's Run now runs early (§8.4): its row reads "Run now, in place of 10:00". Null for any other
   * run, and absent from a server that predates it.
   */
  coversSlotAt?: string | null;
}

/** A schedule as the list and the inspector read it. */
export interface ScheduleView {
  id: string;
  title: string;
  intent: string;
  prompt: string;
  rule: ScheduleRule;
  /** The server's own words for the rule ("Daily 10:00"); clients draw scheduleRuleText. */
  ruleText: string;
  timezone: string;
  workspaceId: string;
  workspaceName: string | null;
  agentId: string | null;
  /** The agent's name, so a hold can say 'the agent "auditor" is disabled'; null when it names none or is gone. */
  agentName: string | null;
  /** The engine its runs start on when the conversation it came from still names one ("codex"), else null. */
  engine: string | null;
  accessLevel: ScheduleAccessLevel;
  may: string;
  runsPerWeek: number;
  envelope: ScheduleEnvelope;
  state: ScheduleState;
  heldReason: ScheduleHeldReason | (string & {}) | null;
  endedReason: ScheduleEndedReason | null;
  note: string | null;
  revision: number;
  startAt: string;
  /** The planned end by time (§8.5); null for none. */
  endAt: string | null;
  /** The planned end by count of started runs (§8.5); null for none. Absent from servers before it. */
  maxRuns?: number | null;
  /** The runs it has started in all, counted as the weekly budget counts them. Absent from servers before it. */
  runsStarted?: number;
  /** maxRuns minus runsStarted, at least 0; null without maxRuns. Absent from servers before it. */
  runsLeft?: number | null;
  nextDueAt: string | null;
  consecutiveFailures: number;
  createdFromSessionId: string | null;
  createdAt: string;
  endedAt: string | null;
  /** A WHEN rule's condition and its newest reading; null for a timed schedule. */
  condition?: ScheduleConditionReading | null;
}

export interface ScheduleListRow extends ScheduleView {
  lastRun: ScheduleRunView | null;
  /** When a PAUSED schedule was paused (its newest revision that paused it). On the REST list only. */
  pausedAt?: string | null;
}

/** A run as the Scheduled page places it: whether its finding was new, and whether the owner was told. */
export interface ScheduleTimelineRun extends ScheduleRunView {
  newFinding: boolean;
  notified: boolean;
}

/** `GET /api/schedules?state=&workspaceId=`. */
export interface ScheduleListResponse {
  schedules: ScheduleListRow[];
  /**
   * On the REST list only: the runs of the page's window, for every listed schedule — each run under way, and the
   * ended runs planned in the last 24 hours (the viewer's today, in any zone). The page needs no other read.
   */
  runs?: ScheduleTimelineRun[];
  /**
   * On the REST list only: the OPEN tasks that wait for their startWhen condition (docs/condition-triggers-design.md
   * §9), which the page lists beside the WHEN schedules in "Waiting for a condition", tagged Can't read when it
   * cannot be read. A task whose condition has fired or ended is not waiting and is not here.
   */
  waitingTasks?: ScheduleWaitingTask[];
}

/** A task that starts when its condition holds, as the Scheduled page lists it (condition-triggers board ④). */
export interface ScheduleWaitingTask {
  id: string;
  title: string;
  workspaceId: string;
  workspaceName: string | null;
  condition: ScheduleConditionReading;
}

export interface ScheduleFindingView {
  key: string;
  summary: string | null;
  firstRunId: string | null;
  lastSeenRunId: string | null;
  notifiedAt: string | null;
  /** The creating agent's own check, not a run's finding. */
  baseline: boolean;
  links: unknown;
  createdAt: string;
}

export interface ScheduleUsageView {
  since: string;
  runs: number;
  minutes: number;
  costUsd: number | null;
  text: string;
}

export interface ScheduleUndoDoor {
  method: 'POST';
  path: string;
  body: { revision: number };
}

/** A change's record: in the inspector's history and as the change line in the session that made it. */
export interface ScheduleChangeRecord {
  kind: 'SCHEDULE_CHANGE_RECORD';
  scheduleId: string;
  title: string;
  revision: number;
  changedBy: ScheduleChangedBy;
  sessionId: string | null;
  /** The person whose Allow applied it; null for a change no card asked about, absent on servers that predate the field. */
  allowedByUserId?: string | null;
  changed: string[];
  before: Record<string, unknown> | null;
  after: Record<string, unknown>;
  undoOfRevision: number | null;
  undoneByRevision: number | null;
  /** The person's words that asked for it, when it came from the schedule's change conversation (§8.2). */
  askedText: string | null;
  createdAt: string;
  undo: ScheduleUndoDoor | null;
}

/**
 * Orbit's opening of a change conversation (§8.2): the schedule as it was when the conversation was opened, drawn
 * by every client from `SCHEDULE_COPY.changeConversation`. Kept on the session, so it still reads as the start of
 * the conversation after the schedule has changed.
 */
export interface ScheduleChangeOpening {
  scheduleId: string;
  title: string;
  revision: number;
  /** The read-back ("What it does"). */
  does: string;
  /** "Every day at 09:00 · Asia/Shanghai". */
  when: string;
  /** "apiserver · Codex agent". */
  runsIn: string;
  /** "Open a PR · edits in its own worktree and opens a PR; can't merge or deploy". */
  may: string;
  /** "Up to 7 runs a week, 30 min each". */
  costs: string;
}

/**
 * `GET /api/schedules/:id/change`: the schedule's open change conversation if it has one, and the opening a new one
 * would start with. `POST /api/schedules/:id/change {text}` opens one with the person's first words and answers
 * `{ sessionId }`.
 */
export interface ScheduleChangeConversationResponse {
  sessionId: string | null;
  opening: ScheduleChangeOpening;
}

/** The opening's rows, in order, as label and text: the server's own lines, each it can read in the reader's language. */
export function scheduleChangeOpeningRows(
  opening: ScheduleChangeOpening,
  t: TranslateFn = englishT,
): Array<{ label: string; text: string }> {
  const T = C.changeConversation;
  return [
    { label: t(T.does), text: opening.does },
    { label: t(T.when), text: scheduleWhenWords(opening.when, t) },
    { label: t(T.runsIn), text: scheduleRunsInWords(opening.runsIn, t) },
    { label: t(T.may), text: scheduleMayWords(opening.may, t) },
    { label: t(T.costs), text: scheduleCostsWords(opening.costs, t) },
  ];
}

/**
 * The Scheduled page's chat (docs/scheduled-chat-design.md §4.1, board scheduled-chat 01): Orbit's opening, static
 * words around the account's live counts, and the tag its session carries in a session list. Its own table, not a group
 * of SCHEDULE_COPY; the contract holds it as `pageChatCopy`.
 */
export const SCHEDULE_PAGE_CHAT_COPY = {
  fromScheduled: 'projects.schedulePageChatFromScheduled',
  summary: 'projects.schedulePageChatSummary',
  countsSeparator: 'projects.schedulePageChatCountsSeparator',
  active: 'projects.schedulePageChatActive',
  noneActive: 'projects.schedulePageChatNoneActive',
  paused: 'projects.schedulePageChatPaused',
  held: 'projects.schedulePageChatHeld',
  failing: 'projects.schedulePageChatFailing',
  noneFailing: 'projects.schedulePageChatNoneFailing',
  next: 'projects.schedulePageChatNext',
  nextAt: 'projects.schedulePageChatNextAt',
  /** The next run in its schedule's zone, when that zone's clock differs from the viewer's or the viewer's is unknown. */
  nextAtZone: 'projects.schedulePageChatNextAtZone',
  deletedWorkspace: 'projects.schedulePageChatDeletedWorkspace',
  examplesLead: 'projects.schedulePageChatExamplesLead',
  examples: [
    'projects.schedulePageChatExamples1',
    'projects.schedulePageChatExamples2',
    'projects.schedulePageChatExamples3',
  ],
  envelope: 'projects.schedulePageChatEnvelope',
  empty: {
    summary: 'projects.schedulePageChatEmptySummary',
    examplesLead: 'projects.schedulePageChatEmptyExamplesLead',
    examples: [
      'projects.schedulePageChatEmptyExamples1',
      'projects.schedulePageChatEmptyExamples2',
    ],
    closing: 'projects.schedulePageChatEmptyClosing',
  },
} as const;

/** The account's schedules as the page chat's opening counts them: every schedule that has not ended. */
export interface SchedulePageChatCounts {
  total: number;
  active: number;
  paused: number;
  held: number;
  /** ACTIVE with its last run failed (`consecutiveFailures > 0`), a part of `active`. */
  failing: number;
}

/** The next run of an ACTIVE schedule, the soonest of them all. */
export interface SchedulePageChatNext {
  scheduleId: string;
  title: string;
  /** ISO instant. */
  at: string;
  timezone: string;
  workspaceId: string;
  workspaceName: string | null;
}

/**
 * Orbit's opening of the Scheduled page's chat (docs/scheduled-chat-design.md §4.1): drawn from the account's schedules
 * before any engine starts, and written nowhere. A client draws `summary` and `next` as the first paragraph, then
 * `examplesLead` with `examples` as a list, then `closing`.
 */
export interface SchedulePageChatOpening {
  counts: SchedulePageChatCounts;
  next: SchedulePageChatNext | null;
  /** "You have 4 scheduled tasks: 2 active, 2 paused, none failing." */
  summary: string;
  /** "Next: Nightly dependency audit, tomorrow at 06:00 on dev-box.", or null when nothing is due. */
  nextText: string | null;
  examplesLead: string;
  examples: string[];
  /** What applies at once and what needs Allow; on an empty account, that nothing runs until the person speaks. */
  closing: string;
}

/**
 * `GET /api/schedules/chat`: the account's open page chat, if any, and the opening a new one starts with.
 * `POST /api/schedules/chat {text, workspaceId}` opens one with the person's first words and answers
 * `SchedulePageChatOpenAnswer`.
 */
export interface SchedulePageChatResponse {
  sessionId: string | null;
  opening: SchedulePageChatOpening;
}

/** `POST /api/schedules/chat`: the chat the words went to, and whether this request made it. */
export interface SchedulePageChatOpenAnswer {
  sessionId: string;
  created: boolean;
}

/**
 * The opening's words, from the counts and the next run, read at `now`. The next run is worded in its schedule's own
 * zone; `viewerTimezone` is the IANA zone of the device reading it (the server keeps none for an account), and the
 * line names the schedule's zone unless the viewer's clock reads the same there, or when the viewer's is not known.
 */
export function schedulePageChatOpening(input: {
  counts: SchedulePageChatCounts;
  next: SchedulePageChatNext | null;
  now: Date;
  viewerTimezone?: string | null;
}, t: TranslateFn = englishT): SchedulePageChatOpening {
  const T = SCHEDULE_PAGE_CHAT_COPY;
  const { counts, next } = input;
  if (counts.total === 0) {
    return {
      counts, next: null, summary: t(T.empty.summary), nextText: null,
      examplesLead: t(T.empty.examplesLead), examples: T.empty.examples.map((key) => t(key)), closing: t(T.empty.closing),
    };
  }
  const parts = [counts.active === 0 ? t(T.noneActive) : t(T.active, { count: String(counts.active) })];
  if (counts.paused > 0) parts.push(t(T.paused, { count: String(counts.paused) }));
  if (counts.held > 0) parts.push(t(T.held, { count: String(counts.held) }));
  parts.push(counts.failing === 0 ? t(T.noneFailing) : t(T.failing, { count: String(counts.failing) }));
  const summary = t(T.summary, { count: counts.total, counts: parts.join(t(T.countsSeparator)) });
  let nextText: string | null = null;
  if (next) {
    const at = new Date(next.at);
    const day = lowerDay(scheduleDayText(at, input.now, next.timezone, t), t);
    const here = localParts(at, next.timezone);
    const viewer = input.viewerTimezone ? localParts(at, input.viewerTimezone) : null;
    const sameClock = viewer !== null && viewer.dayNumber === here.dayNumber && viewer.time === here.time;
    nextText = t(T.next, {
      title: next.title,
      when: sameClock
        ? t(T.nextAt, { day, time: here.time })
        : t(T.nextAtZone, { day, time: here.time, zone: next.timezone }),
      workspace: next.workspaceName ?? t(T.deletedWorkspace),
    });
  }
  return {
    counts, next, summary, nextText,
    examplesLead: t(T.examplesLead), examples: T.examples.map((key) => t(key)), closing: t(T.envelope),
  };
}

export interface ScheduleCardDecision {
  allow: string;
  decline: string;
}

export interface ScheduleRunsInLine {
  workspaceId: string;
  workspaceName: string | null;
  engine: string | null;
  text: string;
}

export interface ScheduleEnvelopeLines {
  runsIn: ScheduleRunsInLine;
  may: { accessLevel: ScheduleAccessLevel; text: string };
  costs: { runsPerWeek: number; text: string };
}

interface ScheduleCardBase {
  id: string;
  kind: ScheduleRequestKind;
  state: ScheduleRequestState;
  askedBy: ScheduleChangedBy;
  askedBySessionId: string | null;
  scheduleId: string | null;
  createdAt: string;
  decidedAt: string | null;
  resultRevision: number | null;
  /** The owner-channel doors; null once decided. */
  decision: ScheduleCardDecision | null;
  /** In a team, the member whose conversation asks. */
  requestedById?: string | null;
  /** In a team, who answers it. */
  decider?: Decider;
}

/** The create card (§8.1). */
export interface ScheduleCreateCard extends ScheduleCardBase, ScheduleEnvelopeLines {
  kind: 'CREATE';
  title: string;
  readBack: string;
  intent: string;
  when: {
    rule: ScheduleRule;
    timezone: string | null;
    firstRunAt: string | null;
    text: string;
    /** A WHEN rule's lines: the condition, the re-arm and how it is checked, and the command verbatim. */
    condition?: ScheduleWhenLines | null;
  };
  today: { key: string; summary: string | null; text: string } | null;
  notice: string;
  /** The Ends line (§8.5); null when the card names no end. Absent from servers before it. */
  ends?: ScheduleCardEnds | null;
  envelope: null;
}

/**
 * A create card's planned end (§8.5): the end the agent named, or on an EVERY rule that named none the server's
 * suggestion 7 days out. A PENDING card's suggestion offers No end (`ScheduleAllowBody.dropSuggestedEnd`); once
 * allowed, the card reads the end Create wrote, still `suggested`, or null after No end.
 */
export interface ScheduleCardEnds {
  endAt: string | null;
  maxRuns: number | null;
  suggested: boolean;
}

/** The envelope card (§4): *Now* and *Asked*. */
export interface ScheduleEnvelopeCard extends ScheduleCardBase {
  kind: 'UPDATE';
  title: string | null;
  readBack: null;
  intent: null;
  when: null;
  runsIn: null;
  may: null;
  costs: null;
  today: null;
  notice: null;
  proposed: Record<string, unknown>;
  envelope: {
    widens: ScheduleEnvelopePart[];
    now: ScheduleEnvelopeLines | null;
    asked: ScheduleEnvelopeLines;
  };
}

export type ScheduleCard = ScheduleCreateCard | ScheduleEnvelopeCard;

/** `GET /api/schedules/:id`: the inspector. */
export interface ScheduleDetailResponse {
  schedule: ScheduleView;
  readBack: string;
  lastRun: ScheduleRunView | null;
  recentRuns: ScheduleRunView[];
  findings: ScheduleFindingView[];
  usage: ScheduleUsageView;
  history: ScheduleChangeRecord[];
  pendingCards: ScheduleCard[];
}

/** `GET /api/schedules/:id/runs?limit=&before=`. */
export interface ScheduleRunsResponse {
  runs: ScheduleRunView[];
}

/** `GET /api/schedules/runs?workspaceId=&limit=&before=`: ended runs of every schedule, newest first. */
export interface SchedulePastRunsResponse {
  /** The schedules the runs are of, ended ones among them. */
  schedules: ScheduleView[];
  runs: ScheduleTimelineRun[];
  /** The next page's `before`; null at the end. */
  nextBefore: string | null;
}

/** `POST /api/schedules/:id/run` and `POST /api/schedule-runs/:id/stop`. */
export interface ScheduleRunAnswer {
  run: ScheduleRunView;
}

/** `POST /api/schedules/:id/{pause,resume}` and `DELETE /api/schedules/:id`. */
export interface ScheduleControlAnswer {
  schedule: ScheduleView;
  record: ScheduleChangeRecord | null;
}

/** `POST /api/schedules/:id/undo`. */
export type ScheduleUpdateAnswer =
  | { outcome: 'APPLIED'; changed: true; note: string; schedule: ScheduleView; record: ScheduleChangeRecord | null }
  | { outcome: 'UNCHANGED'; changed: false; schedule: ScheduleView }
  | { outcome: 'PENDING'; changed: false; note: string; card: ScheduleCard };

export interface ScheduleUndoBody {
  revision: number;
}

/** `GET /api/schedule-requests?state=&kind=`. */
export interface ScheduleRequestsResponse {
  requests: ScheduleCard[];
}

/** `GET /api/schedules/drafts`: the account's PENDING create cards. */
export interface ScheduleDraftsResponse {
  drafts: ScheduleCreateCard[];
}

/** `POST /api/schedules/drafts`: the quick-add line opens an ordinary session with the sentence. */
export interface ScheduleDraftBody {
  workspaceId: string;
  text: string;
}

export interface ScheduleDraftAnswer {
  sessionId: string;
  session: unknown;
}

/** One try of a run (§7.2): the session it opened, and how far that session got. */
export interface ScheduleRunTry {
  sessionId: string;
  /** When the try's session was opened. */
  startedAt: string;
  /** Whether a runner claimed the session (its engine was started, or tried to be). */
  claimed: boolean;
  /** Whether the session's first turn reached its engine. */
  reachedEngine: boolean;
}

/** The full runner, run or batch a run's current session waits behind (sessions/queued-reason-sql.ts). */
export interface ScheduleRunQueueGate {
  queuedReason: 'runner_at_capacity' | 'tree_at_capacity' | 'batch_at_capacity' | (string & {});
  queuedActive: number | null;
  queuedLimit: number | null;
  queuedHeldByJobs: number | null;
  /** When the session went PENDING: what the wait counts from. */
  since: string;
  /** The run's catch-up deadline: past it, the run is MISSED (RUNNER_FULL). */
  deadline: string;
}

/**
 * What a run's session shows of the run it serves beside `run` (board docs/mocks/scheduled-run-not-started ②③④):
 * its tries, when it gave up, its next try, the schedule's next run, and the queue its session waits in.
 */
export interface ScheduleRunSessionStatus {
  /** Every try the run made, oldest first. */
  tries: ScheduleRunTry[];
  /** Which of `tries` this session is, from 1; null when it is none of them. */
  thisTry: number | null;
  /** When a run that ended with no try reaching its engine gave up; null otherwise. */
  gaveUpAt: string | null;
  /** A QUEUED run's next try. */
  notBeforeAt: string | null;
  /** The schedule's next run. */
  nextDueAt: string | null;
  /** The gate holding the run's current session while a full runner, run or batch does; null otherwise. */
  queue: ScheduleRunQueueGate | null;
}

/** `GET /api/sessions/:id/schedule-cards`. */
export interface SessionScheduleCardsResponse {
  /** A scheduled run's session (runSource SCHEDULE): the run it serves, however old; null for any other session. */
  run: ScheduleRunView | null;
  /** Beside `run`: where it stands for this session. Null when `run` is; absent from servers before it. */
  runStatus?: ScheduleRunSessionStatus | null;
  cards: ScheduleCard[];
  records: ScheduleChangeRecord[];
  /**
   * A schedule's change conversation (§8.2): Orbit's opening, as the schedule was when it was opened, for its strip
   * and its first message. Null on every other session (and on servers before it).
   */
  change?: ScheduleChangeOpening | null;
}

/**
 * `POST /api/schedule-requests/:id/allow`: a zone only for a CREATE card that names none; `dropSuggestedEnd` is the
 * create card's No end (§8.5), so Create writes no end instead of the suggested one.
 */
export interface ScheduleAllowBody {
  timezone?: string;
  dropSuggestedEnd?: boolean;
}

/** `POST /api/schedule-requests/:id/{allow,decline}`. */
export interface ScheduleDecisionAnswer {
  outcome: 'ALLOWED' | 'DECLINED' | 'STALE' | (string & {});
  card: ScheduleCard;
  schedule: ScheduleView | null;
}

/** The 409 body of a card Allow withdrew. */
export interface ScheduleRequestStaleError extends ScheduleDecisionAnswer {
  code: 'SCHEDULE_REQUEST_STALE';
  reason: ScheduleStaleReason;
  message: string;
}

// ---------------------------------------------------------------------------------------------------------------
// Time, in the viewer's zone
// ---------------------------------------------------------------------------------------------------------------

interface LocalParts {
  /** Days since 1970-01-01 of the local calendar date: two dates' difference is a count of days. */
  dayNumber: number;
  month: number;
  day: number;
  weekday: ScheduleWeekday;
  time: string;
}

const WEEKDAY_OF_INTL: Record<string, ScheduleWeekday> = {
  Mon: 'MON', Tue: 'TUE', Wed: 'WED', Thu: 'THU', Fri: 'FRI', Sat: 'SAT', Sun: 'SUN',
};

function localParts(at: Date, timezone: string): LocalParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const year = Number(get('year'));
  const month = Number(get('month'));
  const day = Number(get('day'));
  const hour = Number(get('hour')) % 24;
  return {
    dayNumber: Math.round(Date.UTC(year, month - 1, day) / 86_400_000),
    month,
    day,
    weekday: WEEKDAY_OF_INTL[get('weekday')]!,
    time: `${String(hour).padStart(2, '0')}:${get('minute')}`,
  };
}

function monthDayText(p: Pick<LocalParts, 'month' | 'day'>, t: TranslateFn): string {
  return t(C.dates.day, { month: t(C.months[p.month - 1]!), day: String(p.day) });
}

/** "Nov 14". */
export function scheduleDateText(at: Date, timezone: string, t: TranslateFn = englishT): string {
  return monthDayText(localParts(at, timezone), t);
}

/** "Fri, Nov 14". */
export function scheduleDayWithWeekdayText(at: Date, timezone: string, t: TranslateFn = englishT): string {
  const p = localParts(at, timezone);
  return t(C.dates.dayWithWeekday, {
    weekday: t(C.weekdaysShort[p.weekday]),
    month: t(C.months[p.month - 1]!),
    day: String(p.day),
  });
}

/** "Today", "Tomorrow", "Monday" within the coming week, else "Nov 24". */
export function scheduleDayText(at: Date, now: Date, timezone: string, t: TranslateFn = englishT): string {
  const p = localParts(at, timezone);
  const offset = p.dayNumber - localParts(now, timezone).dayNumber;
  if (offset === 0) return t(C.dates.today);
  if (offset === 1) return t(C.dates.tomorrow);
  if (offset > 1 && offset < 7) return t(C.weekdays[p.weekday]);
  return monthDayText(p, t);
}

/** "Today 02:00", "Tomorrow 09:00", "Monday 09:00", "Nov 24 09:00": the inspector's next run. */
export function scheduleWhenText(at: Date, now: Date, timezone: string, t: TranslateFn = englishT): string {
  return t(C.dates.at, { day: scheduleDayText(at, now, timezone, t), time: localParts(at, timezone).time });
}

/** How long until a run, for the not-started card: "35 min", "20 h 40 min", "3 days". */
export function scheduleLeftText(ms: number, t: TranslateFn = englishT): string {
  const L = C.notStarted.left;
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  if (minutes < 60) return t(L.minutes, { minutes: String(minutes) });
  const hours = Math.floor(minutes / 60);
  if (hours >= 48) return t(L.days, { days: String(Math.round(hours / 24)) });
  const rest = minutes % 60;
  return rest ? t(L.hours, { hours: String(hours), minutes: String(rest) }) : t(L.wholeHours, { hours: String(hours) });
}

/** A slot that has passed, inside a sentence: "Monday 09:00" within the last week, else "Nov 10, 09:00". */
export function schedulePastWhenText(at: Date, now: Date, timezone: string, t: TranslateFn = englishT): string {
  const p = localParts(at, timezone);
  const back = localParts(now, timezone).dayNumber - p.dayNumber;
  if (back >= 0 && back < 7) return t(C.dates.at, { day: t(C.weekdays[p.weekday]), time: p.time });
  return t(C.dates.dateAt, { date: monthDayText(p, t), time: p.time });
}

/** "First run tomorrow" / "First run Monday". */
export function scheduleFirstRunText(
  at: Date,
  now: Date,
  timezone: string,
  inline = false,
  t: TranslateFn = englishT,
): string {
  const day = lowerDay(scheduleDayText(at, now, timezone, t), t);
  return t(inline ? C.createCard.firstRunInline : C.createCard.firstRun, { day });
}

// ---------------------------------------------------------------------------------------------------------------
// Rules and costs
// ---------------------------------------------------------------------------------------------------------------

const WORKWEEK: readonly ScheduleWeekday[] = ['MON', 'TUE', 'WED', 'THU', 'FRI'];

const daysText = (days: readonly ScheduleWeekday[], t: TranslateFn): string =>
  days.map((d) => t(C.weekdaysShort[d])).join(t(C.rules.daysSeparator));

/**
 * A rule in words. `short`: "Daily 10:00", "Mondays 10:00", "Weekdays at 09:00", "Mon, Thu 10:00", "Once".
 * `long`: "Every day at 02:00", "Every Monday at 09:00", "Weekdays at 09:00", "Every Mon, Thu at 10:00", "Once".
 * A ONCE rule's day and time are the row's time column and the card's first run, not the rule's words.
 */
export function scheduleRuleText(rule: ScheduleRule, form: 'short' | 'long' = 'short', t: TranslateFn = englishT): string {
  const R = C.rules[form];
  if (rule.kind === 'ONCE') return t(R.once);
  if (rule.kind === 'WHEN') {
    return t(CC.rules[form], { condition: form === 'long' ? lowerFirst(rule.condition.text) : rule.condition.text });
  }
  if (rule.kind === 'DAILY') return t(R.daily, { time: rule.time });
  if (rule.kind === 'EVERY') return everyRuleText(rule, t);
  const days = SCHEDULE_WEEKDAYS.filter((d) => rule.weekdays.includes(d));
  if (days.length === 7) return t(R.daily, { time: rule.time });
  if (days.length === 5 && WORKWEEK.every((d) => days.includes(d))) return t(R.weekdays, { time: rule.time });
  if (days.length === 1) {
    const d = days[0]!;
    return form === 'short'
      ? t(C.rules.short.weekday, { weekdays: t(C.weekdaysPlural[d]), time: rule.time })
      : t(C.rules.long.weekday, { weekday: t(C.weekdays[d]), time: rule.time });
  }
  return t(R.days, { days: daysText(days, t), time: rule.time });
}

/** An EVERY rule's sentence, the same in both forms (design §9.2): "Every 30 min, 09:00–18:00, Mon–Fri", "Every hour". */
function everyRuleText(rule: Extract<ScheduleRule, { kind: 'EVERY' }>, t: TranslateFn): string {
  const e = C.every;
  const interval = rule.minutes < 60
    ? t(e.minutes, { count: String(rule.minutes) })
    : rule.minutes === 60 ? t(e.hour) : t(e.hours, { count: String(rule.minutes / 60) });
  const text = rule.until
    ? t(e.window, { interval, time: rule.time, until: rule.until })
    : rule.time === '00:00' ? interval : t(e.from, { interval, time: rule.time });
  const days = SCHEDULE_WEEKDAYS.filter((d) => rule.weekdays.includes(d));
  if (days.length === 7) return text;
  const named = days.length === 5 && WORKWEEK.every((d) => days.includes(d))
    ? t(e.workweek)
    : days.length === 2 && days.includes('SAT') && days.includes('SUN')
      ? t(e.weekend)
      : daysText(days, t);
  return t(e.days, { rule: text, days: named });
}

/**
 * A schedule's planned end as one line: "until 18:00 today", "until Nov 25", "3 runs left", or both joined by the
 * separator when it has an end by time and one by count. Null when it has no end.
 */
export function scheduleEndText(
  schedule: Pick<ScheduleView, 'endAt' | 'maxRuns' | 'runsLeft'>,
  now: Date,
  timezone: string,
  t: TranslateFn = englishT,
): string | null {
  const e = C.end;
  const parts: string[] = [];
  if (schedule.endAt) {
    const at = new Date(schedule.endAt);
    const { dayNumber, time } = localParts(at, timezone);
    const offset = dayNumber - localParts(now, timezone).dayNumber;
    const when = offset === 0 ? t(e.today, { time })
      : offset === 1 ? t(e.tomorrow, { time })
        : scheduleDateText(at, timezone, t);
    parts.push(t(e.until, { when }));
  }
  if (schedule.maxRuns != null) parts.push(t(e.runsLeft, { count: schedule.runsLeft ?? schedule.maxRuns }));
  return parts.length ? parts.join(SCHEDULE_SEPARATOR) : null;
}

/** "16 slots missed, 01:00–08:30", or with dates when the range spans days: "…, Nov 19, 22:00–Nov 20, 06:30". */
export function scheduleMissedText(
  runs: readonly Pick<ScheduleRunView, 'plannedAt'>[],
  timezone: string,
  t: TranslateFn = englishT,
): string {
  const times = runs.map((r) => Date.parse(r.plannedAt));
  const first = localParts(new Date(Math.min(...times)), timezone);
  const last = localParts(new Date(Math.max(...times)), timezone);
  const count = String(runs.length);
  if (first.month === last.month && first.day === last.day) {
    return t(C.end.missed, { count, from: first.time, to: last.time });
  }
  return t(C.end.missedDated, {
    count, fromDate: monthDayText(first, t), from: first.time, toDate: monthDayText(last, t), to: last.time,
  });
}

/**
 * Collapses consecutive MISSED runs of one schedule into one item (two or more; a single one stays a run). A
 * schedule's streak ends at any other run of it between two missed ones. The collapsed item takes the place of the
 * first member in the list and the time of its last.
 */
export interface ScheduleMissedItem {
  kind: 'MISSED';
  schedule: ScheduleListRow;
  runs: ScheduleRunView[];
  at: string;
}
export function scheduleCollapseMissed(items: ScheduleTimelineItem[]): Array<ScheduleTimelineItem | ScheduleMissedItem> {
  const runItems = items.filter((i): i is Extract<ScheduleTimelineItem, { kind: 'RUN' }> => i.kind === 'RUN');
  const streakOf = new Map<ScheduleTimelineItem, ScheduleTimelineItem[]>();
  const bySchedule = new Map<string, typeof runItems>();
  for (const item of runItems) {
    const list = bySchedule.get(item.schedule.id) ?? [];
    list.push(item);
    bySchedule.set(item.schedule.id, list);
  }
  for (const list of bySchedule.values()) {
    list.sort((a, b) => Date.parse(a.run.plannedAt) - Date.parse(b.run.plannedAt));
    let streak: typeof runItems = [];
    const close = () => {
      if (streak.length > 1) for (const m of streak) streakOf.set(m, streak);
      streak = [];
    };
    for (const item of list) {
      if (item.run.state === 'MISSED') streak.push(item);
      else close();
    }
    close();
  }
  const out: Array<ScheduleTimelineItem | ScheduleMissedItem> = [];
  const done = new Set<ScheduleTimelineItem[]>();
  for (const item of items) {
    const streak = item.kind === 'RUN' ? (streakOf.get(item) as typeof runItems | undefined) : undefined;
    if (!streak || item.kind !== 'RUN') {
      out.push(item);
      continue;
    }
    if (done.has(streak)) continue;
    done.add(streak);
    out.push({ kind: 'MISSED', schedule: item.schedule, runs: streak.map((m) => m.run), at: streak[streak.length - 1]!.at });
  }
  return out;
}

/** Whether a row shows the repeat mark (↻) before its rule: a one-off does not. */
export function scheduleRuleRepeats(rule: ScheduleRule): boolean {
  return rule.kind !== 'ONCE';
}

/** "10 min", "45 s", "2 h": a hold or an interval as the card says it. */
export function scheduleDurationText(seconds: number, t: TranslateFn = englishT): string {
  if (seconds < 60) return t(CC.seconds, { count: String(seconds) });
  if (seconds < 7200 || seconds % 3600 !== 0) return t(CC.minutes, { count: String(Math.round(seconds / 60)) });
  return t(CC.hours, { count: String(seconds / 3600) });
}

/** A reading with its unit: "85%", "3 in", "2.0 GiB". */
export function scheduleReadingText(value: number, unit: string | null): string {
  if (!unit) return String(value);
  return unit === '%' ? `${value}%` : `${value} ${unit}`;
}

/** A WHEN rule's lines on the create card (condition-triggers board ③). */
export interface ScheduleWhenLines {
  /** "Raw used above 90% for 10 min". */
  text: string;
  /** "Fires again only after it drops below 85%. Checked every 5 min on workstation-gpu, no model." */
  detail: string;
  /** The probe command, verbatim: what Create approves. */
  command: string;
  /** "And again every 2 hours while it stays that way."; null for a condition with no repeat. */
  repeat: string | null;
  /** "Keeps this cloud workspace awake while it waits." under the check line, for a workspace on Orbit Cloud; null
   *  otherwise. */
  awake: string | null;
  /**
   * Under the probe command, its own line (§7): "Its runs may run" and the diagnostic commands verbatim, approved by
   * the same press as the probe; null when the rule lists none. Absent from a server that predates it.
   */
  diagnostics?: { label: string; commands: string[] } | null;
}

/** "2 hours", "hour", "90 minutes": a repeat's interval as the sentence says it. */
function repeatIntervalText(seconds: number, t: TranslateFn): string {
  if (seconds % 3600 === 0) return t(CC.repeatUnits.hours, { count: seconds / 3600 });
  return t(CC.repeatUnits.minutes, { count: Math.round(seconds / 60) });
}

/**
 * A WHEN condition's repeat in words, for the create card's When block and the inspector's Condition block:
 * "And again every 2 hours while it stays that way."; null with no repeat.
 */
export function scheduleRepeatText(repeatSeconds: number | null | undefined, t: TranslateFn = englishT): string | null {
  if (repeatSeconds === null || repeatSeconds === undefined) return null;
  return t(CC.repeat, { interval: repeatIntervalText(repeatSeconds, t) });
}

export function scheduleWhenLines(
  condition: ScheduleWhenCondition,
  runner: string | null,
  keepsWorkspaceAwake = false,
  diagnosticCommands: readonly string[] = [],
  t: TranslateFn = englishT,
): ScheduleWhenLines {
  const text = condition.holdSeconds > 0
    ? t(CC.held, { condition: condition.text, duration: scheduleDurationText(condition.holdSeconds, t) })
    : condition.text;
  const rearm = condition.rearm
    ? t(CC.rearm, {
        rearm: t(CC.rearmOps[condition.rearm.op], {
          value: condition.rearm.value === null ? '' : scheduleReadingText(condition.rearm.value, condition.unit),
        }),
      })
    : t(CC.rearmWhenFalse);
  const interval = scheduleDurationText(condition.intervalSeconds, t);
  const checked = runner ? t(CC.checked, { interval, runner }) : t(CC.checkedNoRunner, { interval });
  return {
    text,
    detail: t(C.sentences, { first: rearm, second: checked }),
    command: condition.command,
    repeat: scheduleRepeatText(condition.repeatSeconds, t),
    awake: keepsWorkspaceAwake ? t(CC.keepsAwake) : null,
    diagnostics: diagnosticCommands.length > 0 ? { label: t(CC.mayRun), commands: [...diagnosticCommands] } : null,
  };
}

/** "7 runs a week", "1 run a week". */
export function scheduleRunsPerWeekText(runsPerWeek: number, t: TranslateFn = englishT): string {
  return t(C.costs.runs, { count: runsPerWeek });
}

/**
 * The Costs line, "Up to 7 runs a week". `emphasis` is the part the card sets in bold. The apiserver's
 * card lines read this same function (schedule-views.ts).
 */
export function scheduleCostsParts(runsPerWeek: number, t: TranslateFn = englishT): {
  text: string;
  before: string;
  emphasis: string;
  after: string;
} {
  const emphasis = scheduleRunsPerWeekText(runsPerWeek, t);
  const text = t(C.costs.upTo, { runs: emphasis });
  const at = text.indexOf(emphasis);
  return { text, before: text.slice(0, at), emphasis, after: text.slice(at + emphasis.length) };
}

export function scheduleCostsText(runsPerWeek: number, t: TranslateFn = englishT): string {
  return scheduleCostsParts(runsPerWeek, t).text;
}

/** "up to 7 runs a week", inside a line. */
function runsOnlyText(runsPerWeek: number, t: TranslateFn): string {
  return t(C.costs.runsOnly, { runs: scheduleRunsPerWeekText(runsPerWeek, t) });
}

/** "Allowed: up to 7 runs a week", under This month. */
export function scheduleAllowedText(envelope: Pick<ScheduleEnvelope, 'runsPerWeek'>, t: TranslateFn = englishT): string {
  return t(C.costs.allowed, { costs: runsOnlyText(envelope.runsPerWeek, t) });
}

/** "14 runs · 41 min". */
export function scheduleUsageText(usage: Pick<ScheduleUsageView, 'runs' | 'minutes'>, t: TranslateFn = englishT): string {
  return t(C.inspector.usage, { runs: usage.runs, minutes: String(usage.minutes) });
}

/** "Check only · reads and reports, edits nothing": the create card's May line. */
export function scheduleMayText(level: ScheduleAccessLevel, t: TranslateFn = englishT): string {
  return `${t(C.access[level].label)}${SCHEDULE_SEPARATOR}${t(C.access[level].detail)}`;
}

/** "Claude", "Codex": an engine id as the card names it. */
export function scheduleEngineName(engine: string): string {
  return capitalize(engine);
}

/** "apiserver · Codex agent". */
export function scheduleRunsInText(workspaceName: string, engine: string | null, t: TranslateFn = englishT): string {
  return engine
    ? t(C.createCard.runsInEngine, { workspace: workspaceName, engine: scheduleEngineName(engine) })
    : workspaceName;
}

/** The create card's last line: "You'll hear about new versions and failures only." `findings` defaults to findings. */
export function scheduleCreateNotice(findings?: string | null, t: TranslateFn = englishT): string {
  const what = findings?.trim();
  return what ? t(C.createCard.noticeAbout, { findings: what }) : t(C.createCard.notice);
}

/** The create card's When: "Daily 10:00 · Asia/Shanghai · first run tomorrow", with its parts. */
export function scheduleCreateWhen(
  card: Pick<ScheduleCreateCard, 'when'>,
  now: Date,
  viewerTimezone: string,
  t: TranslateFn = englishT,
): {
  text: string;
  rule: string;
  zone: string;
  firstRun: string | null;
} {
  const zone = card.when.timezone ?? t(C.createCard.zoneFromDevice);
  const rule = scheduleRuleText(card.when.rule, 'short', t);
  const at = card.when.firstRunAt ? new Date(card.when.firstRunAt) : null;
  const tz = card.when.timezone ?? viewerTimezone;
  const firstRun = at ? scheduleFirstRunText(at, now, tz, false, t) : null;
  const inline = at ? scheduleFirstRunText(at, now, tz, true, t) : null;
  return { text: [rule, zone, inline].filter(Boolean).join(SCHEDULE_SEPARATOR), rule, zone, firstRun };
}

// ---------------------------------------------------------------------------------------------------------------
// The server's own lines, in the reader's language
//
// A card, an opening and a run carry some lines the server wrote in English with the functions above. A client that
// draws another language reads each back into what it was written from and words it again. A line that does not read
// back (another build's wording, a person's own words) is drawn as it came.
// ---------------------------------------------------------------------------------------------------------------

/** The rule an English long-form rule text says ("Every Monday at 09:00"), or null when it does not read back exactly. */
function ruleOfText(text: string): ScheduleRule | null {
  const daysOf = (words: string): ScheduleWeekday[] | null => {
    if (words === englishT(C.every.workweek)) return [...WORKWEEK];
    if (words === englishT(C.every.weekend)) return ['SAT', 'SUN'];
    const days = words.split(', ').map((word) =>
      SCHEDULE_WEEKDAYS.find((d) => word === englishT(C.weekdays[d]) || word === englishT(C.weekdaysShort[d])));
    return days.every((d) => d !== undefined) ? (days as ScheduleWeekday[]) : null;
  };
  const read = (): ScheduleRule | null => {
    if (text === englishT(C.rules.long.once)) return { kind: 'ONCE', at: '' };
    const timed = /^(?:Every (.+)|(Weekdays)) at (\d\d:\d\d)$/.exec(text);
    if (timed) {
      if (timed[1] === 'day') return { kind: 'DAILY', time: timed[3]! };
      const weekdays = timed[2] ? [...WORKWEEK] : daysOf(timed[1]!);
      return weekdays && { kind: 'WEEKLY', time: timed[3]!, weekdays };
    }
    const every = /^Every (?:(\d+) (min|hours)|hour)(?:, (\d\d:\d\d)–(\d\d:\d\d)| from (\d\d:\d\d))?(?:, (\D+))?$/.exec(text);
    if (!every) return null;
    const weekdays = every[6] ? daysOf(every[6]) : [...SCHEDULE_WEEKDAYS];
    return weekdays && {
      kind: 'EVERY',
      minutes: every[1] ? Number(every[1]) * (every[2] === 'hours' ? 60 : 1) : 60,
      time: every[3] ?? every[5] ?? '00:00',
      weekdays,
      ...(every[4] ? { until: every[4] } : {}),
    };
  };
  const rule = read();
  return rule && scheduleRuleText(rule, 'long') === text ? rule : null;
}

/** An opening's When: "Every day at 09:00 · Asia/Shanghai", or a condition's "When raw used above 90%". */
export function scheduleWhenWords(when: string, t: TranslateFn = englishT): string {
  const [first = '', ...rest] = when.split(SCHEDULE_SEPARATOR);
  const rule = ruleOfText(first);
  if (rule) return [scheduleRuleText(rule, 'long', t), ...rest].join(SCHEDULE_SEPARATOR);
  const condition = /^When ([\s\S]+)$/.exec(when)?.[1];
  return condition ? t(CC.rules.long, { condition }) : when;
}

/** An opening's Runs in: "apiserver · Codex agent". */
export function scheduleRunsInWords(runsIn: string, t: TranslateFn = englishT): string {
  const [, name = runsIn, engine = null] = /^([\s\S]+) · (\S+) agent$/.exec(runsIn) ?? [];
  const deleted = SCHEDULE_PAGE_CHAT_COPY.deletedWorkspace;
  return scheduleRunsInText(name === englishT(deleted) ? t(deleted) : name, engine, t);
}

/** An opening's May: "Check only · reads and reports, edits nothing". */
export function scheduleMayWords(may: string, t: TranslateFn = englishT): string {
  const level = SCHEDULE_ACCESS_LEVELS.find((l) => scheduleMayText(l) === may);
  return level ? scheduleMayText(level, t) : may;
}

/** An opening's Costs: "Up to 7 runs a week". */
export function scheduleCostsWords(costs: string, t: TranslateFn = englishT): string {
  const runs = /^Up to (\d+) runs? a week$/.exec(costs)?.[1];
  return runs ? scheduleCostsText(Number(runs), t) : costs;
}

/** A create card's notice: "You'll hear about new versions and failures only." */
export function scheduleNoticeWords(notice: string, t: TranslateFn = englishT): string {
  if (notice === scheduleCreateNotice()) return scheduleCreateNotice(null, t);
  const findings = /^You'll hear about new ([\s\S]+) and failures only\.$/.exec(notice)?.[1];
  return findings ? scheduleCreateNotice(findings, t) : notice;
}

/** A create card's When lines, worded again from the rule's condition and the runner the server named. */
export function scheduleWhenLinesWords(
  lines: ScheduleWhenLines,
  condition: ScheduleWhenCondition,
  t: TranslateFn = englishT,
): ScheduleWhenLines {
  const runner = / on ([^\n]+), no model\.$/.exec(lines.detail)?.[1] ?? null;
  const commands = lines.diagnostics?.commands ?? [];
  const same = scheduleWhenLines(condition, runner, lines.awake !== null, commands);
  return same.detail === lines.detail && same.text === lines.text
    ? scheduleWhenLines(condition, runner, lines.awake !== null, commands, t)
    : lines;
}

/** A run's reasonText: one of the shared sentences (SCHEDULE_COPY.runReasonTexts). */
export function scheduleReasonWords(reasonText: string, t: TranslateFn = englishT): string {
  const key = Object.values(C.runReasonTexts).find((k) => englishT(k) === reasonText);
  return key ? t(key) : reasonText;
}

// ---------------------------------------------------------------------------------------------------------------
// Circles
// ---------------------------------------------------------------------------------------------------------------

/**
 * A row's circle (board 1/2 ①): `open` is to come (a queued run wears clock hands in it), `running` turns, `done` a grey
 * tick, `new` a green tick (a run that passed or changed, docs/mocks/schedule-last-run D7), `failed` red, `held` amber,
 * `draft` dashed, `paused` faint, `muted` a run that never did the work (skipped, missed, cancelled).
 */
export const SCHEDULE_CIRCLES = ['open', 'running', 'done', 'new', 'failed', 'held', 'draft', 'paused', 'muted'] as const;
export type ScheduleCircle = (typeof SCHEDULE_CIRCLES)[number];

export type ScheduleTagTone = 'new' | 'fail' | 'held' | 'mute';

export interface ScheduleCircleView {
  circle: ScheduleCircle;
  /** What sits inside the circle. */
  mark: 'check' | 'alert' | 'clock' | null;
  /** The label at the right of a row, if any. */
  tag: { tone: ScheduleTagTone; text: string } | null;
}

/**
 * A run's circle. A CHANGED run is `new` when its finding was new (its key's first run is this run), else a grey
 * tick tagged Known. A queued run waiting behind one under way is tagged Waiting.
 */
export function scheduleRunCircle(
  run: Pick<ScheduleRunView, 'state'>,
  opts: { newFinding?: boolean; behind?: boolean } = {},
  t: TranslateFn = englishT,
): ScheduleCircleView {
  const label = t(C.runStates[run.state]);
  switch (run.state) {
    case 'QUEUED':
      return { circle: 'open', mark: 'clock', tag: opts.behind ? { tone: 'mute', text: t(C.tags.waiting) } : null };
    case 'RUNNING':
      return { circle: 'running', mark: null, tag: null };
    case 'AWAITING_APPROVAL':
      return { circle: 'held', mark: 'alert', tag: { tone: 'held', text: label } };
    case 'NO_CHANGE':
      return { circle: 'new', mark: 'check', tag: { tone: 'new', text: label } };
    case 'CHANGED':
      return opts.newFinding
        ? { circle: 'new', mark: 'check', tag: { tone: 'new', text: t(C.tags.new) } }
        : { circle: 'new', mark: 'check', tag: { tone: 'mute', text: t(C.tags.known) } };
    case 'FAILED':
      return { circle: 'failed', mark: 'alert', tag: { tone: 'fail', text: t(C.tags.failed) } };
    case 'HELD':
      return { circle: 'held', mark: 'alert', tag: { tone: 'held', text: t(C.tags.held) } };
    case 'SKIPPED':
    case 'MISSED':
    case 'CANCELLED':
      return { circle: 'muted', mark: 'check', tag: { tone: 'mute', text: label } };
  }
}

/** A schedule's circle on its next occurrence, or in Paused. A failing one whose next run is under way: scheduleRowCircle. */
export function scheduleCircle(
  schedule: Pick<ScheduleView, 'state' | 'consecutiveFailures'>,
  opts: { draft?: boolean } = {},
  t: TranslateFn = englishT,
): ScheduleCircleView {
  if (opts.draft) return { circle: 'draft', mark: null, tag: null };
  switch (schedule.state) {
    case 'PAUSED':
      return { circle: 'paused', mark: null, tag: null };
    case 'HELD':
      return { circle: 'held', mark: 'alert', tag: { tone: 'held', text: t(C.tags.held) } };
    case 'ENDED':
      return { circle: 'muted', mark: null, tag: null };
    case 'ACTIVE':
      if (schedule.consecutiveFailures > 0) {
        return {
          circle: 'failed',
          mark: 'alert',
          tag: {
            tone: 'fail',
            text: schedule.consecutiveFailures > 1
              ? t(C.tags.failedInARow, { count: String(schedule.consecutiveFailures) })
              : t(C.tags.failed),
          },
        };
      }
      return { circle: 'open', mark: null, tag: null };
  }
}

/** Whether one of `runs` (the list's timeline runs) is a run of this schedule under way: queued, running or waiting. */
export function scheduleRunUnderWay(
  schedule: Pick<ScheduleView, 'id'>,
  runs: readonly Pick<ScheduleRunView, 'scheduleId' | 'state'>[],
): boolean {
  return runs.some((run) => run.scheduleId === schedule.id && IN_PROGRESS.includes(run.state));
}

/**
 * Needs you: held, or failing with no run under way (§9.2) — the count beside Scheduled in the drawer. A failing
 * schedule whose next run is already under way (Run now, owner 2026-11-19) waits for that run: a failure puts it back,
 * an ended run that did not fail clears it.
 */
export function scheduleNeedsYou(
  schedule: Pick<ScheduleView, 'id' | 'state' | 'consecutiveFailures'>,
  runs: readonly Pick<ScheduleRunView, 'scheduleId' | 'state'>[] = [],
): boolean {
  if (schedule.state === 'HELD') return true;
  return schedule.state === 'ACTIVE' && schedule.consecutiveFailures > 0 && !scheduleRunUnderWay(schedule, runs);
}

/**
 * The count beside Scheduled in the drawer, the same on every client (owner 2026-11-19): the schedules that need you
 * (scheduleNeedsYou), the ACTIVE ones whose condition cannot be read, and the tasks waiting on a condition that cannot
 * be read.
 */
export function scheduleNeedsCount(
  list: Pick<ScheduleListResponse, 'schedules' | 'runs' | 'waitingTasks'> | null | undefined,
): number {
  if (!list) return 0;
  const runs = list.runs ?? [];
  const cantRead = (reading: Pick<ScheduleConditionReading, 'state'> | null | undefined) => reading?.state === 'UNKNOWN';
  const schedules = (list.schedules ?? []).filter((s) =>
    scheduleNeedsYou(s, runs) || (s.state === 'ACTIVE' && cantRead(s.condition))).length;
  return schedules + (list.waitingTasks ?? []).filter((t) => cantRead(t.condition)).length;
}

/**
 * Whether a scheduled run is running now: the running dot on Scheduled in the drawer, as a workspace's row wears one.
 * A queued run waits for a slot and an AWAITING_APPROVAL one waits on you, so neither lights it.
 */
export function scheduleRunning(list: Pick<ScheduleListResponse, 'runs'> | null | undefined): boolean {
  return (list?.runs ?? []).some((run) => run.state === 'RUNNING');
}

/** A schedule's row circle on the page: its Failed tag stays off while a run of it is under way. */
export function scheduleRowCircle(
  schedule: Pick<ScheduleView, 'id' | 'state' | 'consecutiveFailures'>,
  runs: readonly Pick<ScheduleRunView, 'scheduleId' | 'state'>[],
  t: TranslateFn = englishT,
): ScheduleCircleView {
  if (schedule.state === 'ACTIVE' && !scheduleNeedsYou(schedule, runs)) return { circle: 'open', mark: null, tag: null };
  return scheduleCircle(schedule, {}, t);
}

// ---------------------------------------------------------------------------------------------------------------
// A row's second line
// ---------------------------------------------------------------------------------------------------------------

/** Why a run failed, as a clause: the server's reasonText (S2d) when it has one. */
export function scheduleFailureClause(
  run: Pick<ScheduleRunView, 'failureReason' | 'reasonText'>,
  t: TranslateFn = englishT,
): string | null {
  if (run.reasonText) return scheduleReasonWords(run.reasonText, t);
  const key = keyOf(C.failureReasons, run.failureReason);
  return key ? t(key) : null;
}

/** Why a schedule is held, as a clause: 'the agent "auditor" is disabled'. */
export function scheduleHeldClause(
  reason: string | null,
  names: { agent?: string | null; workspace?: string | null } = {},
  t: TranslateFn = englishT,
): { clause: string; until: string } | null {
  const entry = keyOf(C.heldReasons, reason);
  if (!entry) return null;
  const named = 'inWorkspace' in entry ? names.agent : names.workspace;
  return {
    clause: 'unnamed' in entry && !named
      ? t(entry.unnamed)
      : t(entry.clause, { agent: names.agent ?? '', workspace: names.workspace ?? '', arrow: '>' }),
    until: t(entry.until),
  };
}

/**
 * A schedule row's second line: "Every day at 02:00 · apiserver · Check only". A held schedule says why in place of
 * the access, a paused one when it paused; a running one adds how long, a draft that it waits for you.
 */
export function scheduleRowLine(
  schedule: Pick<ScheduleView, 'rule' | 'workspaceName' | 'accessLevel' | 'state' | 'heldReason'>,
  opts: {
    agentName?: string | null;
    pausedAt?: Date | null;
    timezone?: string;
    runningMinutes?: number | null;
    draft?: boolean;
  } = {},
  t: TranslateFn = englishT,
): string {
  const parts: string[] = [scheduleRuleText(schedule.rule, 'long', t)];
  if (schedule.workspaceName) parts.push(schedule.workspaceName);
  if (schedule.state === 'HELD') {
    const held = scheduleHeldClause(schedule.heldReason, { agent: opts.agentName }, t);
    parts.push(held?.clause ?? t(C.access[schedule.accessLevel].label));
  } else if (schedule.state === 'PAUSED' && opts.pausedAt && opts.timezone) {
    parts.push(t(C.row.pausedOn, { date: scheduleDateText(opts.pausedAt, opts.timezone, t) }));
  } else {
    parts.push(t(C.access[schedule.accessLevel].label));
  }
  if (opts.runningMinutes != null) parts.push(t(C.row.runningFor, { minutes: String(opts.runningMinutes) }));
  if (opts.draft) parts.push(t(C.row.draft));
  return parts.join(SCHEDULE_SEPARATOR);
}

/**
 * A schedule row's second line on a phone (iOS board 01 ②), one line: the short rule, then the workspace — or, held,
 * why in a few words — then "Open a PR" only when the schedule may open PRs, when it paused, how long it has been
 * running, or that it is a draft. "Daily 02:00 · apiserver", "Mondays 09:00 · agent disabled",
 * "Daily 12:00 · web · running 21 min", "Daily 09:00 · apiserver · Open a PR". The web's wide row keeps scheduleRowLine.
 */
export function schedulePhoneRowLine(
  schedule: Pick<ScheduleView, 'rule' | 'workspaceName' | 'accessLevel' | 'state' | 'heldReason'>,
  opts: { pausedAt?: Date | null; timezone?: string; runningMinutes?: number | null; draft?: boolean } = {},
  t: TranslateFn = englishT,
): string {
  const parts: string[] = [scheduleRuleText(schedule.rule, 'short', t)];
  if (schedule.state === 'HELD') {
    parts.push(t(keyOf(C.heldShort, schedule.heldReason) ?? C.tags.held));
  } else {
    if (schedule.workspaceName) parts.push(schedule.workspaceName);
    if (schedule.accessLevel !== 'CHECK_ONLY') parts.push(t(C.access[schedule.accessLevel].label));
    if (schedule.state === 'PAUSED' && opts.pausedAt && opts.timezone) {
      parts.push(t(C.row.pausedOn, { date: scheduleDateText(opts.pausedAt, opts.timezone, t) }));
    }
  }
  if (opts.runningMinutes != null) parts.push(t(C.row.runningShort, { minutes: String(opts.runningMinutes) }));
  if (opts.draft) parts.push(t(C.row.draftShort));
  return parts.join(SCHEDULE_SEPARATOR);
}

/**
 * A past run's second line: "Ended without a report", "Reported a failure: The releases page returned 503",
 * "2.1.310 is out · you were notified".
 */
export function scheduleRunLine(
  run: Pick<ScheduleRunView, 'state' | 'summary' | 'failureReason' | 'reasonText'>,
  opts: { notified?: boolean } = {},
  t: TranslateFn = englishT,
): string {
  if (run.state === 'FAILED' || run.state === 'MISSED' || run.state === 'HELD') {
    const clause = reportedFailureClause(run, t) ?? scheduleFailureClause(run, t);
    if (clause) return capitalize(clause);
    return t(C.runStates[run.state]);
  }
  const parts: string[] = [run.summary ?? t(C.runStates[run.state])];
  if (run.state === 'CHANGED' || run.state === 'NO_CHANGE') parts.push(t(opts.notified ? C.row.notified : C.row.notNotified));
  return parts.join(SCHEDULE_SEPARATOR);
}

/**
 * A run's row on the timeline, second line (docs/mocks/schedule-run-now-covers-slot): a run under way reads as its
 * schedule's row (scheduleRowLine) with how long it has run, except a Run now, which says what it is: "Run now, in
 * place of 10:00 · orbit-ws02 · running for 3 min" when it covers a slot, "Extra run · …" otherwise. A scheduled run
 * waiting behind another says so: "… · waiting for the 08:30 run to end". An ended run reads scheduleRunLine, and a
 * covering run that ended well names the slot it ran in place of first.
 */
export function scheduleRunRowLine(
  schedule: Pick<ScheduleView, 'rule' | 'workspaceName' | 'accessLevel' | 'state' | 'heldReason'>,
  run: Pick<ScheduleRunView, 'state' | 'trigger' | 'coversSlotAt' | 'summary' | 'failureReason' | 'reasonText'>,
  opts: {
    timezone: string;
    agentName?: string | null;
    runningMinutes?: number | null;
    /** The run under way that this one waits behind. */
    ahead?: Pick<ScheduleRunView, 'plannedAt'> | null;
    notified?: boolean;
    phone?: boolean;
  },
  t: TranslateFn = englishT,
): string {
  const slot = run.coversSlotAt ? localParts(new Date(run.coversSlotAt), opts.timezone).time : null;
  if (!IN_PROGRESS.includes(run.state)) {
    const line = scheduleRunLine(run, { notified: opts.notified }, t);
    const ranEarly = slot && (run.state === 'NO_CHANGE' || run.state === 'CHANGED');
    return ranEarly ? [t(C.row.ranEarly, { time: slot }), line].join(SCHEDULE_SEPARATOR) : line;
  }
  if (run.trigger === 'MANUAL') {
    const parts = [slot
      ? t(opts.phone ? C.row.inPlaceOfShort : C.row.inPlaceOf, { time: slot })
      : t(C.row.extraRun)];
    if (!opts.phone && schedule.workspaceName) parts.push(schedule.workspaceName);
    if (opts.runningMinutes != null) {
      parts.push(t(opts.phone ? C.row.runningShort : C.row.runningFor, { minutes: String(opts.runningMinutes) }));
    }
    return parts.join(SCHEDULE_SEPARATOR);
  }
  const line = opts.phone
    ? schedulePhoneRowLine(schedule, { runningMinutes: opts.runningMinutes }, t)
    : scheduleRowLine(schedule, { agentName: opts.agentName, runningMinutes: opts.runningMinutes }, t);
  if (run.state !== 'QUEUED' || !opts.ahead) return line;
  const behind = t(C.row.waitingBehind, { time: localParts(new Date(opts.ahead.plannedAt), opts.timezone).time });
  return [line, behind].join(SCHEDULE_SEPARATOR);
}

/** A schedule row's last-run line (docs/mocks/schedule-last-run ②): the dot's tone, then its parts. */
export interface ScheduleLastRunLine {
  tone: ScheduleTagTone;
  /** "Last run yesterday 10:00"; on a phone just "Yesterday 10:00". */
  when: string;
  /** The result, set in the tone: "Passed", "Changed", "Failed", "Missed". */
  state: string;
  /** Why or what: the failure's clause, else the run's summary. */
  detail: string | null;
  text: string;
}

const LAST_RUN_TONES: Record<ScheduleRunState, ScheduleTagTone> = {
  QUEUED: 'mute', RUNNING: 'mute', AWAITING_APPROVAL: 'held',
  NO_CHANGE: 'new', CHANGED: 'new', FAILED: 'fail', MISSED: 'held', HELD: 'held', SKIPPED: 'mute', CANCELLED: 'mute',
};

/**
 * How a schedule's last ended run went, for its row: "Last run yesterday 10:00 · Changed · Bumped claude-code".
 * None when it has never run (D3), or when that run was planned today, since Today lists it as a row of its own (D6).
 * A run of the last week is named by its weekday ("Monday 09:00"), an older one by its date ("Nov 30 09:00").
 */
export function scheduleLastRunLine(
  schedule: Pick<ScheduleListRow, 'lastRun'>,
  opts: { now: Date; timezone: string; phone?: boolean },
  t: TranslateFn = englishT,
): ScheduleLastRunLine | null {
  const run = schedule.lastRun;
  if (!run) return null;
  const at = localParts(new Date(run.plannedAt), opts.timezone);
  const back = localParts(opts.now, opts.timezone).dayNumber - at.dayNumber;
  if (back <= 0) return null;
  const day = back === 1 ? t(opts.phone ? C.dates.yesterday : C.dates.yesterdayLower)
    : back < 7 ? t(C.weekdays[at.weekday])
      : monthDayText(at, t);
  const dayAt = t(C.dates.at, { day, time: at.time });
  const when = opts.phone ? dayAt : t(C.row.lastRun, { when: dayAt });
  const failed = run.state === 'FAILED' || run.state === 'MISSED' || run.state === 'HELD';
  const clause = failed ? reportedFailureClause(run, t) ?? scheduleFailureClause(run, t) : null;
  const detail = failed ? (clause ? capitalize(clause) : null) : run.summary?.replace(/\s+/g, ' ').trim() || null;
  const state = t(C.runStates[run.state]);
  return { tone: LAST_RUN_TONES[run.state], when, state, detail, text: [when, state, detail].filter(Boolean).join(SCHEDULE_SEPARATOR) };
}

// ---------------------------------------------------------------------------------------------------------------
// The timeline
// ---------------------------------------------------------------------------------------------------------------

export type ScheduleTimelineGroupKey = 'PAST' | 'TODAY' | 'TOMORROW' | 'DAY' | 'LATER' | 'PAUSED';

export type ScheduleTimelineItem =
  | { kind: 'SCHEDULE'; schedule: ScheduleListRow; at: string | null }
  /** `ahead`: the run under way this queued one waits behind (docs/mocks/schedule-run-now-covers-slot ④). */
  | { kind: 'RUN'; schedule: ScheduleListRow; run: ScheduleRunView; at: string; ahead?: ScheduleRunView }
  | { kind: 'DRAFT'; card: ScheduleCreateCard; at: string };

export interface ScheduleTimelineGroup {
  key: ScheduleTimelineGroupKey;
  /** "Today", "Monday", "Later", "Paused". */
  title: string;
  /** "Fri, Nov 14" under Today and Tomorrow, "Nov 17" under a day, the count under Paused. */
  subtitle: string | null;
  items: ScheduleTimelineItem[];
}

const IN_PROGRESS: readonly ScheduleRunState[] = ['QUEUED', 'RUNNING', 'AWAITING_APPROVAL'];
/** A run that gave its place to another one or was called off: it did no work, so it has no row of its own. */
const NO_ROW: readonly ScheduleRunState[] = ['SKIPPED', 'CANCELLED'];

/**
 * The runs the timeline shows: one per schedule (owner 2026-12-04), its most recent. That is the one under way when
 * there is one, else the latest of today's ended runs; when that one is MISSED, the streak of MISSED runs it ends,
 * which scheduleCollapseMissed draws as one row. Skipped and cancelled runs are never shown. A queued run waiting
 * behind a started one is shown too, with that run as `ahead` (docs/mocks/schedule-run-now-covers-slot ④), unless
 * the started one is a Run now covering its slot (§8.4): that slot runs only if the Run now fails.
 */
function timelineRuns(
  runs: readonly ScheduleRunView[],
  isToday: (run: ScheduleRunView) => boolean,
): Array<{ run: ScheduleRunView; ahead?: ScheduleRunView }> {
  const bySchedule = new Map<string, ScheduleRunView[]>();
  for (const run of runs) {
    if (NO_ROW.includes(run.state)) continue;
    if (!IN_PROGRESS.includes(run.state) && !isToday(run)) continue;
    bySchedule.set(run.scheduleId, [...(bySchedule.get(run.scheduleId) ?? []), run]);
  }
  const planned = (r: ScheduleRunView) => Date.parse(r.plannedAt);
  const out: Array<{ run: ScheduleRunView; ahead?: ScheduleRunView }> = [];
  for (const list of bySchedule.values()) {
    list.sort((a, b) => planned(b) - planned(a));
    const started = list.find((r) => r.state !== 'QUEUED' && IN_PROGRESS.includes(r.state));
    const queued = list.find((r) => r.state === 'QUEUED');
    if (started) {
      out.push({ run: started });
      const covered = queued && started.coversSlotAt && planned(queued) === Date.parse(started.coversSlotAt);
      if (queued && !covered) out.push({ run: queued, ahead: started });
      continue;
    }
    if (queued) {
      out.push({ run: queued });
      continue;
    }
    const latest = list[0]!;
    if (latest.state !== 'MISSED') {
      out.push({ run: latest });
      continue;
    }
    for (const r of list) {
      if (r.state !== 'MISSED') break;
      out.push({ run: r });
    }
  }
  return out;
}

/**
 * The Scheduled page's groups (§9.2), in the viewer's zone:
 *
 *   * Today, Tomorrow, then each day of the coming week by its name ("Monday"), then Later. A schedule appears on
 *     the day of its next run, a draft on the day of its first. A run under way (queued, running or waiting for an
 *     approval) appears on its planned day; a run that has ended appears on today's list when it was planned today
 *     (docs/mocks/schedule-last-run D4); earlier ones are told by their schedule's last-run line (scheduleLastRunLine).
 *     A schedule shows one run, its most recent, and never a skipped or cancelled one; a run waiting behind one under
 *     way is shown beside it (timelineRuns).
 *   * Paused: the schedules that do not run, held before paused; a held one has no next run to be placed on.
 *
 * There is no group of errors (owner 2026-11-19): the page lists the schedules, and a failing one is tagged on its own
 * row on the day of its next run (scheduleRowCircle). Ended schedules appear nowhere; empty groups are left out.
 * Within a day, items are in time order.
 */
export function scheduleTimeline(input: {
  schedules: ScheduleListRow[];
  /** Runs to place: what is under way, and today's ended runs. */
  runs?: ScheduleRunView[];
  drafts?: ScheduleCreateCard[];
  now: Date;
  timezone: string;
}, t: TranslateFn = englishT): ScheduleTimelineGroup[] {
  const { now, timezone } = input;
  const today = localParts(now, timezone).dayNumber;
  const byId = new Map(input.schedules.map((s) => [s.id, s]));
  const days = new Map<number, ScheduleTimelineItem[]>();
  const later: ScheduleTimelineItem[] = [];
  const place = (item: ScheduleTimelineItem & { at: string }) => {
    const day = Math.max(localParts(new Date(item.at), timezone).dayNumber, today);
    if (day - today >= 7) later.push(item);
    else days.set(day, [...(days.get(day) ?? []), item]);
  };

  const paused = input.schedules.filter((s) => s.state === 'PAUSED' || s.state === 'HELD').sort((a, b) =>
    (a.state === 'HELD' ? 0 : 1) - (b.state === 'HELD' ? 0 : 1) || a.title.localeCompare(b.title));

  for (const s of input.schedules) {
    if (s.state === 'ACTIVE' && s.nextDueAt) place({ kind: 'SCHEDULE', schedule: s, at: s.nextDueAt });
  }
  for (const card of input.drafts ?? []) {
    if (card.when.firstRunAt) place({ kind: 'DRAFT', card, at: card.when.firstRunAt });
  }
  const isToday = (run: ScheduleRunView) => localParts(new Date(run.plannedAt), timezone).dayNumber === today;
  for (const { run, ahead } of timelineRuns(input.runs ?? [], isToday)) {
    const schedule = byId.get(run.scheduleId);
    if (schedule) place({ kind: 'RUN', schedule, run, at: run.plannedAt, ...(ahead ? { ahead } : {}) });
  }

  const byTime = (a: ScheduleTimelineItem, b: ScheduleTimelineItem) =>
    new Date(a.at ?? 0).getTime() - new Date(b.at ?? 0).getTime();
  const groups: ScheduleTimelineGroup[] = [];
  for (const day of [...days.keys()].sort((a, b) => a - b)) {
    const items = days.get(day)!.sort(byTime);
    const at = new Date(items[0]!.at!);
    const offset = day - today;
    const p = localParts(at, timezone);
    if (offset === 0 || offset === 1) {
      groups.push({
        key: offset === 0 ? 'TODAY' : 'TOMORROW',
        title: t(offset === 0 ? C.groups.TODAY : C.groups.TOMORROW),
        subtitle: scheduleDayWithWeekdayText(at, timezone, t),
        items,
      });
    } else {
      groups.push({ key: 'DAY', title: t(C.weekdays[p.weekday]), subtitle: scheduleDateText(at, timezone, t), items });
    }
  }
  if (later.length) groups.push({ key: 'LATER', title: t(C.groups.LATER), subtitle: null, items: later.sort(byTime) });
  if (paused.length) {
    groups.push({
      key: 'PAUSED',
      title: t(C.groups.PAUSED),
      subtitle: String(paused.length),
      items: paused.map((s) => ({ kind: 'SCHEDULE' as const, schedule: s, at: null })),
    });
  }
  return groups;
}

/** Midnight at the start of the viewer's today, which the first read of the earlier days asks for runs before. */
export function scheduleTodayStart(now: Date, timezone: string): Date {
  const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
  const today = localParts(now, timezone);
  const minute = Math.floor(now.getTime() / 60_000);
  const start = minute - minutes(today.time);
  // On a day the clock changed, that is an hour off: move by what the zone's own clock reads there.
  const there = localParts(new Date(start * 60_000), timezone);
  return new Date((start + (today.dayNumber - there.dayNumber) * 1440 - minutes(there.time)) * 60_000);
}

/** A day above Today, with the words its hint, its announcement and the empty days after it take. */
export interface SchedulePastDay extends ScheduleTimelineGroup {
  /** "Yesterday, Thu, Nov 13": the day in a sentence. */
  name: string;
  /** "6 runs". */
  runs: string;
  /** "1 failed"; null when none did. */
  failed: string | null;
  /** "No runs on Sun, Nov 9": the days without one between this day and the next one listed, or today. */
  gap: string | null;
}

/**
 * The days above Today that had runs, oldest first: every ended run planned on each, in time order. Unlike Today's list
 * a schedule shows all its runs of a day, since a past day is a record. "Yesterday" and the rest of the last week go by
 * name with their date beside it; an older day by its date.
 */
export function schedulePastDays(input: {
  schedules: ScheduleListRow[];
  runs: ScheduleRunView[];
  now: Date;
  timezone: string;
}, t: TranslateFn = englishT): SchedulePastDay[] {
  const { now, timezone } = input;
  const today = localParts(now, timezone).dayNumber;
  const byId = new Map(input.schedules.map((s) => [s.id, s]));
  const days = new Map<number, Array<ScheduleTimelineItem & { at: string }>>();
  const failures = new Map<number, number>();
  for (const run of input.runs) {
    const schedule = byId.get(run.scheduleId);
    const day = localParts(new Date(run.plannedAt), timezone).dayNumber;
    if (!schedule || day >= today || IN_PROGRESS.includes(run.state) || NO_ROW.includes(run.state)) continue;
    days.set(day, [...(days.get(day) ?? []), { kind: 'RUN', schedule, run, at: run.plannedAt }]);
    if (run.state === 'FAILED') failures.set(day, (failures.get(day) ?? 0) + 1);
  }
  // A calendar day is the same in every zone once it is a number.
  const dateOf = (day: number) => new Date(day * 86_400_000);
  const listed = [...days.keys()].sort((a, b) => a - b);
  return listed.map((day, i) => {
    const items = days.get(day)!.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const back = today - day;
    const dated = scheduleDayWithWeekdayText(dateOf(day), 'UTC', t);
    const [title, subtitle] = back === 1 ? [t(C.dates.yesterday), dated]
      : back < 7 ? [t(C.weekdays[localParts(dateOf(day), 'UTC').weekday]), scheduleDateText(dateOf(day), 'UTC', t)]
        : [dated, null];
    const until = (listed[i + 1] ?? today) - 1;
    const failed = failures.get(day) ?? 0;
    return {
      key: 'PAST',
      title,
      subtitle,
      items,
      name: [title, subtitle].filter(Boolean).join(', '),
      runs: t(items.length === 1 ? C.page.dayRuns.one : C.page.dayRuns.other, { count: String(items.length) }),
      failed: failed ? t(C.page.dayFailed, { count: String(failed) }) : null,
      gap: until === day ? null
        : until === day + 1 ? t(C.page.noRunsOn, { day: scheduleDayWithWeekdayText(dateOf(until), 'UTC', t) })
          : t(C.page.noRunsBetween, { from: scheduleDateText(dateOf(day + 1), 'UTC', t), to: scheduleDateText(dateOf(until), 'UTC', t) }),
    };
  });
}

// ---------------------------------------------------------------------------------------------------------------
// The envelope card: Now / Asked
// ---------------------------------------------------------------------------------------------------------------

const ACCESS_ORDER: Record<ScheduleAccessLevel, number> = { CHECK_ONLY: 0, OPEN_PR: 1, LAND: 2 };

/** The parts of `after` wider than `before`, in the card's order (schedule-envelope.ts widenedParts). */
export function scheduleWidenedParts(before: ScheduleEnvelope, after: ScheduleEnvelope): ScheduleEnvelopePart[] {
  const parts: ScheduleEnvelopePart[] = [];
  if (after.workspaceId !== before.workspaceId) parts.push('WORKSPACE');
  if (ACCESS_ORDER[after.accessLevel] > ACCESS_ORDER[before.accessLevel]) parts.push('ACCESS_LEVEL');
  if (after.runsPerWeek > before.runsPerWeek) parts.push('RUNS_PER_WEEK');
  if (after.commandHash && after.commandHash !== (before.commandHash ?? null)) parts.push('PROBE_COMMAND');
  if ((after.diagnosticCommands ?? []).some((c) => !(before.diagnosticCommands ?? []).includes(c))) parts.push('DIAGNOSTIC_COMMANDS');
  return parts;
}

export interface ScheduleEnvelopeSide {
  /** The part set in bold on Asked ("Daily 10:00", "Open a PR"). */
  lead: string;
  detail: string;
  text: string;
}

/** The part a card is about: access first, then where it runs, how often. */
function headPart(widens: readonly ScheduleEnvelopePart[]): ScheduleEnvelopePart | null {
  for (const p of ['ACCESS_LEVEL', 'WORKSPACE', 'PROBE_COMMAND', 'DIAGNOSTIC_COMMANDS', 'RUNS_PER_WEEK'] as const) if (widens.includes(p)) return p;
  return null;
}

/**
 * An envelope card's Now and Asked lines (board 2/2 ② ③):
 *
 *   access:      Now "Check only — reads and reports"
 *                Asked "Open a PR — edits in its own worktree and opens a PR. It can't merge or deploy."
 *   how often:   Now "Mondays 10:00 · up to 1 run a week"
 *                Asked "Daily 10:00 · up to 7 runs a week"
 *
 * `ruleNow` / `ruleAsked` are the schedule's rule and the
 * rule the change asks for (the card's `proposed.rule`, else the same).
 */
export function scheduleEnvelopeSides(input: {
  widens: readonly ScheduleEnvelopePart[];
  now: ScheduleEnvelope | null;
  asked: ScheduleEnvelope;
  ruleNow?: ScheduleRule | null;
  ruleAsked?: ScheduleRule | null;
  workspaceNames?: Record<string, string>;
}, t: TranslateFn = englishT): { now: ScheduleEnvelopeSide | null; asked: ScheduleEnvelopeSide } {
  const part = headPart(input.widens);
  const side = (e: ScheduleEnvelope, rule: ScheduleRule | null | undefined, isNow: boolean): ScheduleEnvelopeSide => {
    if (part === 'ACCESS_LEVEL') {
      const a = C.access[e.accessLevel];
      const label = t(a.label);
      const detail = t(isNow ? a.brief : a.detail);
      return { lead: label, detail, text: t(C.envelopeCard.accessSide, { label, detail }) };
    }
    if (part === 'PROBE_COMMAND') {
      // The command verbatim on both sides: what was approved, and what Allow would approve (board ⑥).
      const command = rule?.kind === 'WHEN' ? rule.condition.command : '';
      return { lead: command, detail: '', text: command };
    }
    if (part === 'DIAGNOSTIC_COMMANDS') {
      // The commands verbatim on both sides: what was approved, and what Allow would approve.
      const commands = isNow ? (e.diagnosticCommands ?? []) : (rule?.kind === 'WHEN' ? rule.diagnosticCommands ?? [] : e.diagnosticCommands ?? []);
      const text = commands.length > 0 ? commands.join('; ') : t(CC.diagnosticsNone);
      return { lead: text, detail: '', text };
    }
    const costs = runsOnlyText(e.runsPerWeek, t);
    const lead = part === 'WORKSPACE'
      ? (input.workspaceNames?.[e.workspaceId] ?? e.workspaceId)
      : rule ? scheduleRuleText(rule, 'short', t) : '';
    return { lead, detail: costs, text: lead ? `${lead}${SCHEDULE_SEPARATOR}${costs}` : capitalize(costs) };
  };
  return {
    now: input.now ? side(input.now, input.ruleNow, true) : null,
    asked: side(input.asked, input.ruleAsked ?? input.ruleNow, false),
  };
}

/** "Let Codex stable check open PRs?" */
export function scheduleEnvelopeTitle(
  title: string,
  widens: readonly ScheduleEnvelopePart[],
  workspaceName?: string,
  accessLevel?: ScheduleAccessLevel,
  t: TranslateFn = englishT,
): string {
  const part = headPart(widens) ?? 'RUNS_PER_WEEK';
  if (part === 'DIAGNOSTIC_COMMANDS') return t(CC.diagnosticsTitle, { title });
  if (part === 'ACCESS_LEVEL' && accessLevel === 'LAND') return t(C.envelopeCard.landTitle, { title });
  return t(C.envelopeCard.titles[part], { title, workspace: workspaceName ?? '{workspace}' });
}

/** The card's decline button: "Keep check only", "Keep weekly", else "Keep as it is". */
export function scheduleKeepLabel(
  widens: readonly ScheduleEnvelopePart[],
  now: ScheduleEnvelope | null,
  workspaceName?: string,
  t: TranslateFn = englishT,
): string {
  const part = headPart(widens);
  if (part === 'ACCESS_LEVEL' && now?.accessLevel === 'CHECK_ONLY') return t(C.keep.ACCESS_LEVEL);
  if (part === 'RUNS_PER_WEEK' && now?.runsPerWeek === 1) return t(C.keep.RUNS_PER_WEEK);
  if (part === 'WORKSPACE' && workspaceName) return t(C.keep.WORKSPACE, { workspace: workspaceName });
  if (part === 'PROBE_COMMAND') return t(CC.keep);
  if (part === 'DIAGNOSTIC_COMMANDS') return t(CC.diagnosticsKeep);
  return t(C.keep.other);
}

/** The note under an envelope card. */
export function scheduleEnvelopeNote(widens: readonly ScheduleEnvelopePart[], t: TranslateFn = englishT): string {
  if (widens.includes('PROBE_COMMAND')) return t(CC.commandNote);
  if (widens.includes('DIAGNOSTIC_COMMANDS')) return t(CC.diagnosticsNote);
  const applies = t(C.envelopeCard.appliesFromNextRun);
  return widens.includes('ACCESS_LEVEL')
    ? t(C.sentences, { first: applies, second: t(C.envelopeCard.checkedEachRun) })
    : applies;
}

/**
 * A widen card in Waiting on you: "<reason> Now: Check only. Asked: Open a PR · edits in its own worktree and opens a
 * PR. It can't merge or deploy." For access, Now is the label alone.
 */
export function scheduleWidenWaitingText(input: {
  reason: string;
  widens: readonly ScheduleEnvelopePart[];
  now: ScheduleEnvelope | null;
  asked: ScheduleEnvelope;
  ruleNow?: ScheduleRule | null;
  ruleAsked?: ScheduleRule | null;
  workspaceNames?: Record<string, string>;
}, t: TranslateFn = englishT): string {
  const sides = scheduleEnvelopeSides(input, t);
  const access = headPart(input.widens) === 'ACCESS_LEVEL';
  const now = sides.now ? (access ? sides.now.lead : sides.now.text) : '';
  const asked = access ? `${sides.asked.lead}${SCHEDULE_SEPARATOR}${sides.asked.detail}` : sides.asked.text;
  return t(C.waiting.widen.body, { reason: input.reason, now, asked }).trim();
}

// ---------------------------------------------------------------------------------------------------------------
// History and the change line
// ---------------------------------------------------------------------------------------------------------------

export type ScheduleHistoryWho = 'USER' | 'SESSION' | 'RUN' | 'ALLOWED';

/**
 * Who a history entry names: You, Session or Run — and You allowed for a change a session or a run asked for that
 * grew the envelope, which only the owner's Allow can apply (§4). `member` is a team's word for the person, by the id
 * the record names; null where the sentence says "you".
 */
export function scheduleHistoryWho(
  record: Pick<ScheduleChangeRecord, 'changedBy' | 'before' | 'after' | 'allowedByUserId'>,
  t: TranslateFn = englishT,
  member: (userId: string | null | undefined) => string | null = () => null,
): {
  who: ScheduleHistoryWho;
  text: string;
} {
  if (record.changedBy !== 'USER') {
    const before = record.before?.envelope as ScheduleEnvelope | undefined;
    const after = record.after?.envelope as ScheduleEnvelope | undefined;
    if (before && after && scheduleWidenedParts(before, after).length > 0) {
      const name = member(record.allowedByUserId);
      return { who: 'ALLOWED', text: name ? t(C.history.whoMember.ALLOWED, { name }) : t(C.history.who.ALLOWED) };
    }
  } else if (member(null)) {
    return { who: 'USER', text: t(C.history.whoMember.USER) };
  }
  return { who: record.changedBy, text: t(C.history.who[record.changedBy]) };
}

function fieldValueText(field: string, value: unknown, names: Record<string, string>, t: TranslateFn): string {
  if (value === null || value === undefined) return field === 'endAt' || field === 'maxRuns' ? t(C.history.noEnd) : '';
  if (field === 'accessLevel') {
    const access = keyOf(C.access, String(value));
    return access ? t(access.label) : String(value);
  }
  if (field === 'workspaceId') return names[String(value)] ?? String(value);
  return String(value);
}

const PROMPT_CHANGE_MAX = 120;

/** A new prompt or intent as its change line says it: one line of at most 120 characters; Open shows the whole text. */
function promptChangeText(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= PROMPT_CHANGE_MAX ? flat : `${flat.slice(0, PROMPT_CHANGE_MAX - 1).trimEnd()}…`;
}

function ruleChangeText(
  before: ScheduleRule | undefined,
  after: ScheduleRule,
  t: TranslateFn,
): { field: string | null; text: string } {
  if (
    before && before.kind !== 'ONCE' && after.kind !== 'ONCE' && before.kind !== 'WHEN' && after.kind !== 'WHEN'
    && before.kind !== 'EVERY' && after.kind !== 'EVERY'
  ) {
    const sameShape = before.kind === after.kind
      && (before.kind !== 'WEEKLY' || after.kind !== 'WEEKLY' || before.weekdays.join() === after.weekdays.join());
    if (sameShape && before.time !== after.time) {
      const field = t(C.history.fields.rule);
      return { field, text: t(C.history.change, { field, before: before.time, after: after.time }) };
    }
    if (before.time === after.time) {
      // "Daily → Mondays 10:00": the time is said once, after the arrow. Every language's short rule ends in its time.
      const was = scheduleRuleText(before, 'short', t).slice(0, -before.time.length).trimEnd().replace(/ at$/, '');
      return { field: null, text: t(C.history.ruleChange, { before: was, after: scheduleRuleText(after, 'short', t) }) };
    }
  }
  return {
    field: null,
    text: t(C.history.ruleChange, {
      before: before ? scheduleRuleText(before, 'short', t) : '',
      after: scheduleRuleText(after, 'short', t),
    }),
  };
}

/** "goal reached": why a schedule ended, or nothing for a reason this build does not know. */
function endedReasonText(reason: unknown, t: TranslateFn): string {
  const key = keyOf(C.endedReasons, String(reason));
  return key ? t(key) : '';
}

/**
 * What a revision changed, as one line: "Time 10:00 → 09:00", "Access → Open a PR", "Prompt: …", "Daily → Mondays
 * 10:00", "Name: Codex check → Codex stable check", "Created · Check only · up to 7 runs a week", "Paused".
 * `field` is the label the change line lowercases ("Changed X: time 10:00 → 09:00").
 */
export function scheduleRecordParts(
  record: Pick<ScheduleChangeRecord, 'before' | 'after' | 'revision'>,
  names: Record<string, string> = {},
  t: TranslateFn = englishT,
): { field: string | null; text: string } {
  const after = record.after ?? {};
  const before = record.before ?? {};
  if (record.revision === 1 || record.before === null) {
    const envelope = after.envelope as ScheduleEnvelope | undefined;
    const access = (after.accessLevel ?? envelope?.accessLevel) as ScheduleAccessLevel | undefined;
    return {
      field: null,
      text: t(C.history.created, {
        access: access ? t(C.access[access].label) : '',
        runs: envelope ? runsOnlyText(envelope.runsPerWeek, t) : '',
      }),
    };
  }
  if ('state' in after) {
    if (after.state === 'PAUSED') return { field: null, text: t(C.history.paused) };
    if (after.state === 'ENDED') {
      return { field: null, text: t(C.history.ended, { reason: endedReasonText(after.endedReason, t) }) };
    }
    if (after.state === 'ACTIVE') return { field: null, text: t(C.history.resumed) };
  }
  const fields = Object.keys(after).filter((k) => k !== 'envelope' && k !== 'endedReason');
  const key = fields.find((k) => k === 'rule')
    ?? fields.find((k) => k === 'accessLevel')
    ?? fields[0];
  if (!key) return { field: null, text: '' };
  if (key === 'rule') return ruleChangeText(before.rule as ScheduleRule | undefined, after.rule as ScheduleRule, t);
  const labelKey = keyOf(C.history.fields, key);
  const label = labelKey ? t(labelKey) : key;
  const a = fieldValueText(key, after[key], names, t);
  if (key === 'prompt' || key === 'intent') {
    return { field: label, text: t(C.history.changeText, { field: label, after: promptChangeText(a) }) };
  }
  if (key === 'title') {
    return { field: label, text: t(C.history.changeText, { field: label, after: `${fieldValueText(key, before[key], names, t)} → ${a}` }) };
  }
  if (key === 'accessLevel') return { field: label, text: t(C.history.changeTo, { field: label, after: a }) };
  return { field: label, text: t(C.history.change, { field: label, before: fieldValueText(key, before[key], names, t), after: a }) };
}

/**
 * A person's rename as the history says it (§8.4 *Rename*): "Renamed from “Codex check”". Null for any other record,
 * an agent's new title included, which reads as every change does ("Name: Codex check → Codex stable check").
 */
export function scheduleRenamedText(
  record: Pick<ScheduleChangeRecord, 'changedBy' | 'before' | 'after'>,
  t: TranslateFn = englishT,
): string | null {
  const keys = Object.keys(record.after ?? {});
  if (record.changedBy !== 'USER' || !record.before || keys.length !== 1 || keys[0] !== 'title') return null;
  return t(C.history.renamed, { title: String(record.before.title) });
}

export function scheduleRecordText(
  record: Pick<ScheduleChangeRecord, 'before' | 'after' | 'revision'>,
  names: Record<string, string> = {},
  t: TranslateFn = englishT,
): string {
  return scheduleRecordParts(record, names, t).text;
}

/**
 * The change line in a session: "Changed Codex stable check: time 10:00 → 09:00", or for an end "Ended Release 2.0
 * freeze watch: goal reached · by this run".
 */
export function scheduleChangeLineText(
  record: Pick<ScheduleChangeRecord, 'title' | 'before' | 'after' | 'revision' | 'changedBy'>,
  names: Record<string, string> = {},
  t: TranslateFn = englishT,
  member: (userId: string | null | undefined) => string | null = () => null,
): string {
  if (record.after?.state === 'ENDED') {
    const reason = endedReasonText(record.after.endedReason, t);
    const name = record.changedBy === 'USER' ? member(null) : null;
    const by = name ? t(C.record.byMember, { name })
      : t(record.changedBy === 'RUN' ? C.record.byThisRun : record.changedBy === 'USER' ? C.record.byYou : C.record.byASession);
    return t(C.record.ended, { title: record.title, reason, by });
  }
  const parts = scheduleRecordParts(record, names, t);
  const change = parts.field && parts.text.startsWith(parts.field) ? lowerFirst(parts.text) : parts.text;
  return t(C.record.changed, { title: record.title, change });
}

// ---------------------------------------------------------------------------------------------------------------
// Waiting on you
// ---------------------------------------------------------------------------------------------------------------

export interface ScheduleWaitingText {
  title: string;
  kind: string;
  body: string;
  actions: string[];
}

const SUMMARY_MAX = 120;

/**
 * The failure clause a failure card and its push say: a REPORTED_FAILED run's own summary, one line of at most 120
 * characters with no closing full stop ("reported a failure: The releases page returned 503"), else the reason's.
 */
function failedWaitingClause(
  run: Pick<ScheduleRunView, 'failureReason' | 'reasonText'> & { summary?: string | null },
  t: TranslateFn,
): string {
  return reportedFailureClause(run, t) ?? scheduleFailureClause(run, t) ?? t(C.failureReasons.REPORTED_FAILED);
}

/** A REPORTED_FAILED run's clause with its own summary, or null when the run has none (or the server's reasonText). */
function reportedFailureClause(
  run: Pick<ScheduleRunView, 'failureReason' | 'reasonText'> & { summary?: string | null },
  t: TranslateFn,
): string | null {
  const key = run.reasonText ? undefined : keyOf(C.failureReasonsWithSummary, run.failureReason);
  const flat = run.summary?.replace(/\s+/g, ' ').trim().replace(/[.。]+$/, '') ?? '';
  if (!key || !flat) return null;
  return t(key, { summary: flat.length <= SUMMARY_MAX ? flat : `${flat.slice(0, SUMMARY_MAX - 1).trimEnd()}…` });
}

/** A failed schedule's card: "Nightly pg spec sweep failed 3 runs in a row". */
export function scheduleFailedWaiting(input: {
  title: string;
  consecutiveFailures: number;
  run: Pick<ScheduleRunView, 'failureReason' | 'reasonText' | 'plannedAt'> & { summary?: string | null };
  timezone: string;
}, t: TranslateFn = englishT): ScheduleWaitingText {
  const at = new Date(input.run.plannedAt);
  return {
    title: input.consecutiveFailures > 1
      ? t(C.waiting.failed.titleInARow, { title: input.title, count: String(input.consecutiveFailures) })
      : t(C.waiting.failed.title, { title: input.title }),
    kind: t(C.waiting.kinds.schedule),
    body: t(C.waiting.failed.body, {
      reason: failedWaitingClause(input.run, t),
      when: t(C.dates.dateAt, { date: scheduleDateText(at, input.timezone, t), time: localParts(at, input.timezone).time }),
    }),
    actions: [t(C.actions.openRun), t(C.actions.pauseSchedule)],
  };
}

/**
 * A failure's push: the card's title, and "The last run ended without a report. It keeps running until you pause it."
 */
export function scheduleFailedPush(
  input: Parameters<typeof scheduleFailedWaiting>[0],
  t: TranslateFn = englishT,
): { title: string; body: string } {
  return {
    title: scheduleFailedWaiting(input, t).title,
    body: t(C.push.failedBody, { reason: failedWaitingClause(input.run, t) }),
  };
}

/** A run ending its own schedule: "Release 2.0 freeze watch ended itself". */
export function scheduleGoalReachedPushTitle(title: string, t: TranslateFn = englishT): string {
  return t(C.push.goalReachedTitle, { title });
}

/** A run failed NO_REPORT or ENGINE_CRASHED that reported late, once the owner stepped in: "Nightly audit reported after all". */
export function scheduleReportedLatePushTitle(title: string, t: TranslateFn = englishT): string {
  return t(C.push.reportedLateTitle, { title });
}

/** §8.5: "Stopped as planned after 12 runs", "after 1 run": the planned-end push and an ENDED row's read. */
export function scheduleStoppedAsPlannedText(runs: number, t: TranslateFn = englishT): string {
  return t(C.push.stoppedAsPlanned, { count: runs });
}

/** A held schedule's card: "Weekly dependency audit is held". */
export function scheduleHeldWaiting(input: {
  title: string;
  heldReason: string | null;
  plannedAt: string;
  agentName?: string | null;
  workspaceName?: string | null;
  now: Date;
  timezone: string;
}, t: TranslateFn = englishT): ScheduleWaitingText {
  const held = scheduleHeldClause(input.heldReason, { agent: input.agentName, workspace: input.workspaceName }, t);
  const entry = keyOf(C.heldReasons, input.heldReason);
  const agent = entry !== undefined && 'inWorkspace' in entry;
  const reason = agent && input.agentName && input.workspaceName
    ? t(entry.inWorkspace, { agent: input.agentName, workspace: input.workspaceName })
    : held?.clause ?? '';
  return {
    title: t(C.waiting.held.title, { title: input.title }),
    kind: t(C.waiting.kinds.schedule),
    body: t(C.waiting.held.body, {
      when: schedulePastWhenText(new Date(input.plannedAt), input.now, input.timezone, t),
      reason,
      until: held?.until ?? t(C.heldReasons.SESSION_REFUSED.until),
    }),
    actions: [t(agent ? C.actions.openAgentSettings : C.actions.openSchedule), t(C.actions.resume)],
  };
}

/** A run's approval card: "Nightly pg spec sweep wants to run a command". */
export function scheduleApprovalWaiting(input: {
  title: string;
  deadline: string;
  nextAt: string | null;
  pattern: string;
  workspaceName: string;
  now: Date;
  timezone: string;
}, t: TranslateFn = englishT): ScheduleWaitingText & { alwaysAllow: string } {
  const deadline = localParts(new Date(input.deadline), input.timezone).time;
  const next = input.nextAt ? lowerDay(scheduleDayText(new Date(input.nextAt), input.now, input.timezone, t), t) : '';
  return {
    title: t(C.waiting.approval.title, { title: input.title }),
    kind: t(C.waiting.kinds.run),
    body: t(C.waiting.approval.body, { deadline, next }),
    alwaysAllow: t(C.waiting.approval.alwaysAllow, { pattern: input.pattern, workspace: input.workspaceName }),
    actions: [t(C.actions.alwaysAllow), t(C.actions.allowOnce), t(C.actions.deny)],
  };
}

// ---------------------------------------------------------------------------------------------------------------
// A run's session
// ---------------------------------------------------------------------------------------------------------------

/** "Scheduled run · planned 10:00, started 10:01 · access Check only". */
export function scheduleRunStripText(
  run: Pick<ScheduleRunView, 'plannedAt' | 'startedAt'>,
  accessLevel: ScheduleAccessLevel,
  timezone: string,
  t: TranslateFn = englishT,
): string {
  return t(C.runSession.strip, {
    planned: localParts(new Date(run.plannedAt), timezone).time,
    started: run.startedAt ? localParts(new Date(run.startedAt), timezone).time : '—',
    access: t(C.access[accessLevel].label),
  });
}

/** "Refused · ceph osd purge; rm -rf /tmp/x" for a run that asked to run commands its door refused; null for none. */
export function scheduleRefusedText(run: Pick<ScheduleRunView, 'refusedCommands'>, t: TranslateFn = englishT): string | null {
  const commands = run.refusedCommands ?? [];
  return commands.length > 0 ? t(CC.refused, { commands: commands.join('; ') }) : null;
}

/** "run of Nov 13". */
export function scheduleRunOfText(run: Pick<ScheduleRunView, 'plannedAt'>, timezone: string, t: TranslateFn = englishT): string {
  return t(C.runSession.runOf, { date: scheduleDateText(new Date(run.plannedAt), timezone, t) });
}

/** "Reported: Changed · codex@0.49.0 · you were notified". */
export function scheduleReportedText(
  run: Pick<ScheduleRunView, 'state' | 'key'>,
  opts: { notified?: boolean } = {},
  t: TranslateFn = englishT,
): string {
  const parts = [t(C.runSession.reported, { state: t(C.runStates[run.state]) })];
  if (run.key) parts.push(run.key);
  if (opts.notified) parts.push(t(C.row.notified));
  return parts.join(SCHEDULE_SEPARATOR);
}

// ---------------------------------------------------------------------------------------------------------------
// A run's session when the run did not get under way in it (board docs/mocks/scheduled-run-not-started ②③④)
// ---------------------------------------------------------------------------------------------------------------

/**
 * The card a run's session shows in place of its report and composer when the run never reached its engine there
 * (owner's B1): it did not run, it waits on a full runner, or it started on a later try. In
 * contracts/schedule.contract.json as `runStatusCopy`, which OrbitKit and Android pin.
 */
export const SCHEDULE_RUN_STATUS_COPY = {
  /** The strip of a run that did not start in this session: no start time to name. */
  strip: 'projects.scheduleRunStatusStrip',
  didntRun: {
    title: 'projects.scheduleRunStatusDidntRunTitle',
    /** RUNNER_UNAVAILABLE: the runner was there and did not take it. */
    notPickedUp: 'projects.scheduleRunStatusDidntRunNotPickedUp',
    notPickedUpOnce: 'projects.scheduleRunStatusDidntRunNotPickedUpOnce',
    /** RUNNER_FULL: it waited in the runner's queue until its window closed. */
    full: 'projects.scheduleRunStatusDidntRunFull',
    /** ENGINE_CRASHED_BEFORE_START. */
    engineFailed: 'projects.scheduleRunStatusDidntRunEngineFailed',
    engineFailedOnce: 'projects.scheduleRunStatusDidntRunEngineFailedOnce',
    quota: 'projects.scheduleRunStatusDidntRunQuota',
    cancelled: 'projects.scheduleRunStatusDidntRunCancelled',
    nothingChanged: 'projects.scheduleRunStatusDidntRunNothingChanged',
    gaveUp: 'projects.scheduleRunStatusDidntRunGaveUp',
    nextRun: 'projects.scheduleRunStatusDidntRunNextRun',
  },
  queued: {
    /** `Queued · runner full`; the gate's own tag for a full run or batch. */
    title: 'projects.scheduleRunStatusQueuedTitle',
    waited: 'projects.scheduleRunStatusQueuedWaited',
    givesUp: 'projects.scheduleRunStatusQueuedGivesUp',
    /** A deadline that is not today's: "03:32 tomorrow". */
    deadline: 'projects.scheduleRunStatusQueuedDeadline',
  },
  startedOn: {
    title: 'projects.scheduleRunStatusStartedOnTitle',
    body: 'projects.scheduleRunStatusStartedOnBody',
    engineExited: 'projects.scheduleRunStatusStartedOnEngineExited',
    notPickedUp: 'projects.scheduleRunStatusStartedOnNotPickedUp',
  },
  actions: {
    runNow: 'projects.scheduleRunStatusActionsRunNow',
    openSchedule: 'projects.scheduleRunStatusActionsOpenSchedule',
    cancelRun: 'projects.scheduleRunStatusActionsCancelRun',
    openRun: 'projects.scheduleRunStatusActionsOpenRun',
  },
} as const;

const RS = SCHEDULE_RUN_STATUS_COPY;

/** Which card a run's session shows, if any: ② `DIDNT_RUN`, ③ `QUEUED_FULL`, ④ `STARTED_ON`. */
export type ScheduleRunStatusKind = 'DIDNT_RUN' | 'QUEUED_FULL' | 'STARTED_ON';

const GAVE_UP_STATES: readonly ScheduleRunState[] = ['MISSED', 'CANCELLED', 'SKIPPED'];

/**
 * The card for this session of the run, or null when its run reached its engine here (its report and composer are
 * the session's own then), or is between tries with nothing to say yet.
 *
 *   * ② the run ended with no try reaching its engine: from any of its tries' sessions;
 *   * ③ the run's current session waits on a full runner, run or batch: from it and from earlier tries;
 *   * ④ this try did not reach its engine, and the run's current session did.
 */
export function scheduleRunStatusKind(
  run: Pick<ScheduleRunView, 'state' | 'sessionId'>,
  status: ScheduleRunSessionStatus | null | undefined,
): ScheduleRunStatusKind | null {
  if (!status || status.thisTry === null) return null;
  const mine = status.tries[status.thisTry - 1];
  if (!mine || mine.reachedEngine) return null;
  if (status.gaveUpAt && GAVE_UP_STATES.includes(run.state)) return 'DIDNT_RUN';
  if (status.queue && run.state === 'RUNNING') return 'QUEUED_FULL';
  const current = run.sessionId ? status.tries.find((t) => t.sessionId === run.sessionId) : undefined;
  if (current && current.sessionId !== mine.sessionId && current.reachedEngine) return 'STARTED_ON';
  return null;
}

/** "Scheduled run · planned 03:32 · access Edit and land on main". */
export function scheduleRunNotStartedStripText(
  run: Pick<ScheduleRunView, 'plannedAt'>,
  accessLevel: ScheduleAccessLevel,
  timezone: string,
  t: TranslateFn = englishT,
): string {
  return t(RS.strip, { planned: localParts(new Date(run.plannedAt), timezone).time, access: t(C.access[accessLevel].label) });
}

/** "tomorrow 06:00", "Monday 06:00", "Nov 24 06:00": a time inside a sentence. */
function inlineWhenText(at: Date, now: Date, timezone: string, t: TranslateFn): string {
  return lowerDay(scheduleWhenText(at, now, timezone, t), t);
}

/** ② The reason a run did not run, as one sentence, then "Nothing was changed.". */
export function scheduleDidntRunReasonText(
  run: Pick<ScheduleRunView, 'failureReason'>,
  tries: number,
  runner: string,
  t: TranslateFn = englishT,
): string {
  const n = { runner, tries: String(tries) };
  let reason: string;
  switch (run.failureReason) {
    case 'RUNNER_FULL':
      reason = t(RS.didntRun.full, n);
      break;
    case 'CANCELLED_BY_OWNER':
      reason = t(RS.didntRun.cancelled);
      break;
    case 'QUOTA':
      reason = t(RS.didntRun.quota);
      break;
    case 'ENGINE_CRASHED_BEFORE_START':
      reason = t(tries > 1 ? RS.didntRun.engineFailed : RS.didntRun.engineFailedOnce, n);
      break;
    default:
      reason = t(tries > 1 ? RS.didntRun.notPickedUp : RS.didntRun.notPickedUpOnce, n);
  }
  return t(C.sentences, { first: reason, second: t(RS.didntRun.nothingChanged) });
}

/** ② The card's words: its title, reason, each try's time, when it gave up and the next run. */
export function scheduleDidntRunText(input: {
  run: Pick<ScheduleRunView, 'failureReason'>;
  status: Pick<ScheduleRunSessionStatus, 'tries' | 'gaveUpAt' | 'nextDueAt'>;
  runner: string;
  now: Date;
  timezone: string;
}, t: TranslateFn = englishT): { title: string; reason: string; tries: string[]; gaveUp: string | null; next: string | null } {
  const { status, timezone } = input;
  return {
    title: t(RS.didntRun.title),
    reason: scheduleDidntRunReasonText(input.run, status.tries.length, input.runner, t),
    tries: status.tries.map((one) => localParts(new Date(one.startedAt), timezone).time),
    gaveUp: status.gaveUpAt
      ? t(RS.didntRun.gaveUp, { time: localParts(new Date(status.gaveUpAt), timezone).time })
      : null,
    next: status.nextDueAt
      ? t(RS.didntRun.nextRun, { when: inlineWhenText(new Date(status.nextDueAt), input.now, timezone, t) })
      : null,
  };
}

/**
 * ③ The card's title and its foot: "Queued · runner full", "Waiting 1 h 12 min · gives up at 03:32 tomorrow". The
 * sentence between them is the queued message's own (web queuedCapacity `capacityHeldMessageText`), said of the run.
 */
export function scheduleQueuedFullText(input: {
  tag: string;
  waited: string | null;
  deadline: string;
  now: Date;
  timezone: string;
}, t: TranslateFn = englishT): { title: string; waited: string } {
  const at = new Date(input.deadline);
  const time = localParts(at, input.timezone).time;
  const day = scheduleDayText(at, input.now, input.timezone, t);
  const deadline = day === t(C.dates.today) ? time : t(RS.queued.deadline, { time, day: lowerDay(day, t) });
  return {
    title: t(RS.queued.title, { tag: input.tag }),
    waited: input.waited ? t(RS.queued.waited, { waited: input.waited, deadline }) : t(RS.queued.givesUp, { deadline }),
  };
}

/** ④ "Started on try 3", and why this try stopped: "This try stopped before its engine started (Claude Code exited)…". */
export function scheduleStartedOnText(input: {
  run: Pick<ScheduleRunView, 'sessionId'>;
  status: Pick<ScheduleRunSessionStatus, 'tries' | 'thisTry'>;
  engine: string;
  runner: string;
  timezone: string;
}, t: TranslateFn = englishT): { title: string; body: string } | null {
  const { tries } = input.status;
  const index = tries.findIndex((one) => one.sessionId === input.run.sessionId);
  const mine = input.status.thisTry === null ? undefined : tries[input.status.thisTry - 1];
  if (index < 0 || !mine) return null;
  const n = String(index + 1);
  const why = mine.claimed
    ? t(RS.startedOn.engineExited, { engine: input.engine })
    : t(RS.startedOn.notPickedUp, { runner: input.runner });
  return {
    title: t(RS.startedOn.title, { try: n }),
    body: t(RS.startedOn.body, { why, try: n, time: localParts(new Date(tries[index]!.startedAt), input.timezone).time }),
  };
}

/**
 * What a Scheduled page chat message carries of the page it was sent from (docs/scheduled-chat-design.md §4.2): the
 * workspace the list is filtered to and the schedule whose chip is on, as ids. Never text: delivery reads what they name.
 */
export interface SchedulePageChatContext {
  scheduleFilter?: string;
  scheduleId?: string;
}

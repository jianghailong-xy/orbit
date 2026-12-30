import Foundation

// GENERATED from contracts/schedule.contract.json `copy` (the shared SCHEDULE_COPY, src/shared/src/schedule.ts) and
// held to it key for key by ScheduleCopyParityTests: change the contract, then this file, never this file alone.
// Every value is a catalog key (src/shared/locales/<language>/projects.json), resolved with `OrbitL10n.t`.

/// One access level's words: its label, the create card's May detail, and the envelope card's brief Now.
public struct ScheduleAccessCopy: Equatable, Sendable {
    public let label: String
    public let detail: String
    public let brief: String
}

/// Why a schedule is held, as a clause, and what has to change before Resume.
/// `unnamed` says it without the agent's or workspace's name; `inWorkspace` says which workspace a named agent is in.
public struct ScheduleHeldCopy: Equatable, Sendable {
    public let clause: String
    public let unnamed: String?
    public let inWorkspace: String?
    public let until: String

    public init(clause: String, unnamed: String? = nil, inWorkspace: String? = nil, until: String) {
        self.clause = clause
        self.unnamed = unnamed
        self.inWorkspace = inWorkspace
        self.until = until
    }
}

/// Every word the Scheduled page, its inspector, the cards and Waiting on you put on screen.
public enum ScheduleCopy {
    public enum Nav {
        public static let scheduled = OrbitL10n.Projects.scheduleNavScheduled
    }
    public enum Page {
        public static let title = OrbitL10n.Projects.schedulePageTitle
        public static let allWorkspaces = OrbitL10n.Projects.schedulePageAllWorkspaces
        public static let earlierDays = OrbitL10n.Projects.schedulePageEarlierDays
        public static let loadingEarlier = OrbitL10n.Projects.schedulePageLoadingEarlier
        public static let noEarlier = OrbitL10n.Projects.schedulePageNoEarlier
        public static let earlierFailed = OrbitL10n.Projects.schedulePageEarlierFailed
        public static let dayRunsOne = OrbitL10n.Projects.schedulePageDayRunsOne
        public static let dayRunsOther = OrbitL10n.Projects.schedulePageDayRunsOther
        public static let dayFailed = OrbitL10n.Projects.schedulePageDayFailed
        public static let noRunsOn = OrbitL10n.Projects.schedulePageNoRunsOn
        public static let noRunsBetween = OrbitL10n.Projects.schedulePageNoRunsBetween
        public static let showingDay = OrbitL10n.Projects.schedulePageShowingDay
        public static let backToToday = OrbitL10n.Projects.schedulePageBackToToday
    }
    public static let groups: [String: String] = [
        "TODAY": OrbitL10n.Projects.scheduleGroupsToday,
        "TOMORROW": OrbitL10n.Projects.scheduleGroupsTomorrow,
        "LATER": OrbitL10n.Projects.scheduleGroupsLater,
        "PAUSED": OrbitL10n.Projects.scheduleGroupsPaused,
    ]
    public static let weekdays: [String: String] = [
        "MON": OrbitL10n.Projects.scheduleWeekdaysMon,
        "TUE": OrbitL10n.Projects.scheduleWeekdaysTue,
        "WED": OrbitL10n.Projects.scheduleWeekdaysWed,
        "THU": OrbitL10n.Projects.scheduleWeekdaysThu,
        "FRI": OrbitL10n.Projects.scheduleWeekdaysFri,
        "SAT": OrbitL10n.Projects.scheduleWeekdaysSat,
        "SUN": OrbitL10n.Projects.scheduleWeekdaysSun,
    ]
    public static let weekdaysPlural: [String: String] = [
        "MON": OrbitL10n.Projects.scheduleWeekdaysPluralMon,
        "TUE": OrbitL10n.Projects.scheduleWeekdaysPluralTue,
        "WED": OrbitL10n.Projects.scheduleWeekdaysPluralWed,
        "THU": OrbitL10n.Projects.scheduleWeekdaysPluralThu,
        "FRI": OrbitL10n.Projects.scheduleWeekdaysPluralFri,
        "SAT": OrbitL10n.Projects.scheduleWeekdaysPluralSat,
        "SUN": OrbitL10n.Projects.scheduleWeekdaysPluralSun,
    ]
    public static let weekdaysShort: [String: String] = [
        "MON": OrbitL10n.Projects.scheduleWeekdaysShortMon,
        "TUE": OrbitL10n.Projects.scheduleWeekdaysShortTue,
        "WED": OrbitL10n.Projects.scheduleWeekdaysShortWed,
        "THU": OrbitL10n.Projects.scheduleWeekdaysShortThu,
        "FRI": OrbitL10n.Projects.scheduleWeekdaysShortFri,
        "SAT": OrbitL10n.Projects.scheduleWeekdaysShortSat,
        "SUN": OrbitL10n.Projects.scheduleWeekdaysShortSun,
    ]
    public static let months: [String] = [OrbitL10n.Projects.scheduleMonths1, OrbitL10n.Projects.scheduleMonths2, OrbitL10n.Projects.scheduleMonths3, OrbitL10n.Projects.scheduleMonths4, OrbitL10n.Projects.scheduleMonths5, OrbitL10n.Projects.scheduleMonths6, OrbitL10n.Projects.scheduleMonths7, OrbitL10n.Projects.scheduleMonths8, OrbitL10n.Projects.scheduleMonths9, OrbitL10n.Projects.scheduleMonths10, OrbitL10n.Projects.scheduleMonths11, OrbitL10n.Projects.scheduleMonths12]
    public enum Dates {
        public static let dayWithWeekday = OrbitL10n.Projects.scheduleDatesDayWithWeekday
        public static let day = OrbitL10n.Projects.scheduleDatesDay
        public static let today = OrbitL10n.Projects.scheduleDatesToday
        public static let tomorrow = OrbitL10n.Projects.scheduleDatesTomorrow
        public static let todayLower = OrbitL10n.Projects.scheduleDatesTodayLower
        public static let tomorrowLower = OrbitL10n.Projects.scheduleDatesTomorrowLower
        public static let yesterday = OrbitL10n.Projects.scheduleDatesYesterday
        public static let yesterdayLower = OrbitL10n.Projects.scheduleDatesYesterdayLower
        public static let at = OrbitL10n.Projects.scheduleDatesAt
        public static let dateAt = OrbitL10n.Projects.scheduleDatesDateAt
    }
    public enum Rules {
        public static let shortDaily = OrbitL10n.Projects.scheduleRulesShortDaily
        public static let shortWeekday = OrbitL10n.Projects.scheduleRulesShortWeekday
        public static let shortWeekdays = OrbitL10n.Projects.scheduleRulesShortWeekdays
        public static let shortDays = OrbitL10n.Projects.scheduleRulesShortDays
        public static let shortOnce = OrbitL10n.Projects.scheduleRulesShortOnce
        public static let longDaily = OrbitL10n.Projects.scheduleRulesLongDaily
        public static let longWeekday = OrbitL10n.Projects.scheduleRulesLongWeekday
        public static let longWeekdays = OrbitL10n.Projects.scheduleRulesLongWeekdays
        public static let longDays = OrbitL10n.Projects.scheduleRulesLongDays
        public static let longOnce = OrbitL10n.Projects.scheduleRulesLongOnce
        public static let daysSeparator = OrbitL10n.Projects.scheduleRulesDaysSeparator
    }
    /// Between two facts on one line, in every language (the contract's top-level `separator`, not a catalog key).
    public static let separator = " · "
    /// Two sentences on one line: a space between them in English, nothing in Chinese.
    public static let sentences = OrbitL10n.Projects.scheduleSentences
    public enum Every {
        public static let minutes = OrbitL10n.Projects.scheduleEveryMinutes
        public static let hour = OrbitL10n.Projects.scheduleEveryHour
        public static let hours = OrbitL10n.Projects.scheduleEveryHours
        public static let window = OrbitL10n.Projects.scheduleEveryWindow
        public static let from = OrbitL10n.Projects.scheduleEveryFrom
        public static let days = OrbitL10n.Projects.scheduleEveryDays
        public static let workweek = OrbitL10n.Projects.scheduleEveryWorkweek
        public static let weekend = OrbitL10n.Projects.scheduleEveryWeekend
    }
    /// The planned end (§8.5) and the line a run of missed slots collapses into.
    public enum End {
        public static let until = OrbitL10n.Projects.scheduleEndUntil
        public static let today = OrbitL10n.Projects.scheduleEndToday
        public static let tomorrow = OrbitL10n.Projects.scheduleEndTomorrow
        public static let runsLeft = OrbitL10n.Projects.scheduleEndRunsLeft
        public static let missed = OrbitL10n.Projects.scheduleEndMissed
        public static let missedDated = OrbitL10n.Projects.scheduleEndMissedDated
        public static let endLabel = OrbitL10n.Projects.scheduleEndEndLabel
        public static let extend = OrbitL10n.Projects.scheduleEndExtend
        public static let remove = OrbitL10n.Projects.scheduleEndRemove
        public static let extendAsk = OrbitL10n.Projects.scheduleEndExtendAsk
        public static let removeAsk = OrbitL10n.Projects.scheduleEndRemoveAsk
    }
    public enum Landing {
        public static let landed = OrbitL10n.Projects.scheduleLandingLanded
        public static let failed = OrbitL10n.Projects.scheduleLandingFailed
    }
    public static let access: [String: ScheduleAccessCopy] = [
        "CHECK_ONLY": ScheduleAccessCopy(label: OrbitL10n.Projects.scheduleAccessCheckOnlyLabel, detail: OrbitL10n.Projects.scheduleAccessCheckOnlyDetail, brief: OrbitL10n.Projects.scheduleAccessCheckOnlyBrief),
        "LAND": ScheduleAccessCopy(label: OrbitL10n.Projects.scheduleAccessLandLabel, detail: OrbitL10n.Projects.scheduleAccessLandDetail, brief: OrbitL10n.Projects.scheduleAccessLandBrief),
        "OPEN_PR": ScheduleAccessCopy(label: OrbitL10n.Projects.scheduleAccessOpenPrLabel, detail: OrbitL10n.Projects.scheduleAccessOpenPrDetail, brief: OrbitL10n.Projects.scheduleAccessOpenPrBrief),
    ]
    public enum Costs {
        public static let upTo = OrbitL10n.Projects.scheduleCostsUpTo
        public static let runsOnly = OrbitL10n.Projects.scheduleCostsRunsOnly
        /// Plural on `count`.
        public static let runs = OrbitL10n.Projects.scheduleCostsRuns
        public static let allowed = OrbitL10n.Projects.scheduleCostsAllowed
    }
    public enum Row {
        public static let runningFor = OrbitL10n.Projects.scheduleRowRunningFor
        public static let pausedOn = OrbitL10n.Projects.scheduleRowPausedOn
        public static let draft = OrbitL10n.Projects.scheduleRowDraft
        public static let notified = OrbitL10n.Projects.scheduleRowNotified
        public static let notNotified = OrbitL10n.Projects.scheduleRowNotNotified
        public static let runningShort = OrbitL10n.Projects.scheduleRowRunningShort
        public static let draftShort = OrbitL10n.Projects.scheduleRowDraftShort
        /// A schedule row's last-run line (`ScheduleDisplay.lastRunLine`).
        public static let lastRun = OrbitL10n.Projects.scheduleRowLastRun
        /// A Run now's row (`ScheduleDisplay.runRowLine`, §8.4): one that covers a slot names it, under way and once it
        /// ended well; any other is an extra run. A scheduled run waiting behind one under way says for which.
        public static let inPlaceOf = OrbitL10n.Projects.scheduleRowInPlaceOf
        public static let inPlaceOfShort = OrbitL10n.Projects.scheduleRowInPlaceOfShort
        public static let ranEarly = OrbitL10n.Projects.scheduleRowRanEarly
        public static let extraRun = OrbitL10n.Projects.scheduleRowExtraRun
        public static let waitingBehind = OrbitL10n.Projects.scheduleRowWaitingBehind
    }
    public enum Tags {
        public static let failedInARow = OrbitL10n.Projects.scheduleTagsFailedInARow
        public static let held = OrbitL10n.Projects.scheduleTagsHeld
        public static let failed = OrbitL10n.Projects.scheduleTagsFailed
        public static let known = OrbitL10n.Projects.scheduleTagsKnown
        public static let `new` = OrbitL10n.Projects.scheduleTagsNew
        public static let waiting = OrbitL10n.Projects.scheduleTagsWaiting
    }
    public static let runStates: [String: String] = [
        "QUEUED": OrbitL10n.Projects.scheduleRunStatesQueued,
        "RUNNING": OrbitL10n.Projects.scheduleRunStatesRunning,
        "AWAITING_APPROVAL": OrbitL10n.Projects.scheduleRunStatesAwaitingApproval,
        "NO_CHANGE": OrbitL10n.Projects.scheduleRunStatesNoChange,
        "CHANGED": OrbitL10n.Projects.scheduleRunStatesChanged,
        "FAILED": OrbitL10n.Projects.scheduleRunStatesFailed,
        "SKIPPED": OrbitL10n.Projects.scheduleRunStatesSkipped,
        "MISSED": OrbitL10n.Projects.scheduleRunStatesMissed,
        "HELD": OrbitL10n.Projects.scheduleRunStatesHeld,
        "CANCELLED": OrbitL10n.Projects.scheduleRunStatesCancelled,
    ]
    public static let failureReasons: [String: String] = [
        "RUNNER_UNAVAILABLE": OrbitL10n.Projects.scheduleFailureReasonsRunnerUnavailable,
        "RUNNER_FULL": OrbitL10n.Projects.scheduleFailureReasonsRunnerFull,
        "QUOTA": OrbitL10n.Projects.scheduleFailureReasonsQuota,
        "ENGINE_CRASHED_BEFORE_START": OrbitL10n.Projects.scheduleFailureReasonsEngineCrashedBeforeStart,
        "LANDING_FAILED": OrbitL10n.Projects.scheduleFailureReasonsLandingFailed,
        "REPORTED_FAILED": OrbitL10n.Projects.scheduleFailureReasonsReportedFailed,
        "NO_REPORT": OrbitL10n.Projects.scheduleFailureReasonsNoReport,
        "ENGINE_CRASHED": OrbitL10n.Projects.scheduleFailureReasonsEngineCrashed,
        "APPROVAL_TIMEOUT": OrbitL10n.Projects.scheduleFailureReasonsApprovalTimeout,
        "RUN_LIMIT": OrbitL10n.Projects.scheduleFailureReasonsRunLimit,
        "CANCELLED_BY_OWNER": OrbitL10n.Projects.scheduleFailureReasonsCancelledByOwner,
        "OVER_BUDGET": OrbitL10n.Projects.scheduleFailureReasonsOverBudget,
        "RAN_EARLY": OrbitL10n.Projects.scheduleFailureReasonsRanEarly,
    ]
    public static let runReasonTexts: [String: String] = [
        "OVER_BUDGET": OrbitL10n.Projects.scheduleRunReasonTextsOverBudget,
        "RAN_EARLY": OrbitL10n.Projects.scheduleRunReasonTextsRanEarly,
    ]
    public static let failureReasonsWithSummary: [String: String] = [
        "LANDING_FAILED": OrbitL10n.Projects.scheduleFailureReasonsWithSummaryLandingFailed,
        "REPORTED_FAILED": OrbitL10n.Projects.scheduleFailureReasonsWithSummaryReportedFailed,
    ]
    public static let heldReasons: [String: ScheduleHeldCopy] = [
        "WORKSPACE_NOT_OWNED": ScheduleHeldCopy(clause: OrbitL10n.Projects.scheduleHeldReasonsWorkspaceNotOwnedClause, unnamed: OrbitL10n.Projects.scheduleHeldReasonsWorkspaceNotOwnedUnnamed, until: OrbitL10n.Projects.scheduleHeldReasonsWorkspaceNotOwnedUntil),
        "WORKSPACE_DELETED": ScheduleHeldCopy(clause: OrbitL10n.Projects.scheduleHeldReasonsWorkspaceDeletedClause, unnamed: OrbitL10n.Projects.scheduleHeldReasonsWorkspaceDeletedUnnamed, until: OrbitL10n.Projects.scheduleHeldReasonsWorkspaceDeletedUntil),
        "WORKSPACE_DISABLED": ScheduleHeldCopy(clause: OrbitL10n.Projects.scheduleHeldReasonsWorkspaceDisabledClause, unnamed: OrbitL10n.Projects.scheduleHeldReasonsWorkspaceDisabledUnnamed, until: OrbitL10n.Projects.scheduleHeldReasonsWorkspaceDisabledUntil),
        "AGENT_MISSING": ScheduleHeldCopy(clause: OrbitL10n.Projects.scheduleHeldReasonsAgentMissingClause, unnamed: OrbitL10n.Projects.scheduleHeldReasonsAgentMissingUnnamed, inWorkspace: OrbitL10n.Projects.scheduleHeldReasonsAgentMissingInWorkspace, until: OrbitL10n.Projects.scheduleHeldReasonsAgentMissingUntil),
        "AGENT_DISABLED": ScheduleHeldCopy(clause: OrbitL10n.Projects.scheduleHeldReasonsAgentDisabledClause, unnamed: OrbitL10n.Projects.scheduleHeldReasonsAgentDisabledUnnamed, inWorkspace: OrbitL10n.Projects.scheduleHeldReasonsAgentDisabledInWorkspace, until: OrbitL10n.Projects.scheduleHeldReasonsAgentDisabledUntil),
        "OUTSIDE_ENVELOPE": ScheduleHeldCopy(clause: OrbitL10n.Projects.scheduleHeldReasonsOutsideEnvelopeClause, until: OrbitL10n.Projects.scheduleHeldReasonsOutsideEnvelopeUntil),
        "ACCESS_NOT_ENFORCEABLE": ScheduleHeldCopy(clause: OrbitL10n.Projects.scheduleHeldReasonsAccessNotEnforceableClause, until: OrbitL10n.Projects.scheduleHeldReasonsAccessNotEnforceableUntil),
        "MODE_WIDER_THAN_ACCOUNT_DEFAULT": ScheduleHeldCopy(clause: OrbitL10n.Projects.scheduleHeldReasonsModeWiderThanAccountDefaultClause, until: OrbitL10n.Projects.scheduleHeldReasonsModeWiderThanAccountDefaultUntil),
        "WORKTREE_DISABLED": ScheduleHeldCopy(clause: OrbitL10n.Projects.scheduleHeldReasonsWorktreeDisabledClause, unnamed: OrbitL10n.Projects.scheduleHeldReasonsWorktreeDisabledUnnamed, until: OrbitL10n.Projects.scheduleHeldReasonsWorktreeDisabledUntil),
        "NO_REPOSITORY": ScheduleHeldCopy(clause: OrbitL10n.Projects.scheduleHeldReasonsNoRepositoryClause, unnamed: OrbitL10n.Projects.scheduleHeldReasonsNoRepositoryUnnamed, until: OrbitL10n.Projects.scheduleHeldReasonsNoRepositoryUntil),
        "SESSION_REFUSED": ScheduleHeldCopy(clause: OrbitL10n.Projects.scheduleHeldReasonsSessionRefusedClause, until: OrbitL10n.Projects.scheduleHeldReasonsSessionRefusedUntil),
    ]
    public static let heldShort: [String: String] = [
        "WORKSPACE_NOT_OWNED": OrbitL10n.Projects.scheduleHeldShortWorkspaceNotOwned,
        "WORKSPACE_DELETED": OrbitL10n.Projects.scheduleHeldShortWorkspaceDeleted,
        "WORKSPACE_DISABLED": OrbitL10n.Projects.scheduleHeldShortWorkspaceDisabled,
        "AGENT_MISSING": OrbitL10n.Projects.scheduleHeldShortAgentMissing,
        "AGENT_DISABLED": OrbitL10n.Projects.scheduleHeldShortAgentDisabled,
        "OUTSIDE_ENVELOPE": OrbitL10n.Projects.scheduleHeldShortOutsideEnvelope,
        "ACCESS_NOT_ENFORCEABLE": OrbitL10n.Projects.scheduleHeldShortAccessNotEnforceable,
        "MODE_WIDER_THAN_ACCOUNT_DEFAULT": OrbitL10n.Projects.scheduleHeldShortModeWiderThanAccountDefault,
        "WORKTREE_DISABLED": OrbitL10n.Projects.scheduleHeldShortWorktreeDisabled,
        "NO_REPOSITORY": OrbitL10n.Projects.scheduleHeldShortNoRepository,
        "SESSION_REFUSED": OrbitL10n.Projects.scheduleHeldShortSessionRefused,
    ]
    public static let endedReasons: [String: String] = [
        "DELETED": OrbitL10n.Projects.scheduleEndedReasonsDeleted,
        "END_REACHED": OrbitL10n.Projects.scheduleEndedReasonsEndReached,
        "GOAL_REACHED": OrbitL10n.Projects.scheduleEndedReasonsGoalReached,
    ]
    public enum Inspector {
        public static let nextRun = OrbitL10n.Projects.scheduleInspectorNextRun
        public static let last = OrbitL10n.Projects.scheduleInspectorLast
        public static let whatItDoes = OrbitL10n.Projects.scheduleInspectorWhatItDoes
        public static let whatWasAsked = OrbitL10n.Projects.scheduleInspectorWhatWasAsked
        public static let yourWordsIn = OrbitL10n.Projects.scheduleInspectorYourWordsIn
        public static let notesForNextRun = OrbitL10n.Projects.scheduleInspectorNotesForNextRun
        public static let leftByRunOf = OrbitL10n.Projects.scheduleInspectorLeftByRunOf
        public static let thisMonth = OrbitL10n.Projects.scheduleInspectorThisMonth
        /// Plural on `runs`; `minutes` is a string.
        public static let usage = OrbitL10n.Projects.scheduleInspectorUsage
        public static let history = OrbitL10n.Projects.scheduleInspectorHistory
        public static let session = OrbitL10n.Projects.scheduleInspectorSession
        public static let late = OrbitL10n.Projects.scheduleInspectorLate
        public static let draftMeta = OrbitL10n.Projects.scheduleInspectorDraftMeta
        public static let openRun = OrbitL10n.Projects.scheduleInspectorOpenRun
    }
    public enum RunPane {
        public static let schedule = OrbitL10n.Projects.scheduleRunPaneSchedule
        /// A phone's run page: the bar's button that opens the schedule's sheet. No ›, which on a phone means a page.
        public static let phoneSchedule = OrbitL10n.Projects.scheduleRunPanePhoneSchedule
        public static let openSession = OrbitL10n.Projects.scheduleRunPaneOpenSession
        public static let took = OrbitL10n.Projects.scheduleRunPaneTook
        public static let placeholder = OrbitL10n.Projects.scheduleRunPanePlaceholder
        public static let sessionGone = OrbitL10n.Projects.scheduleRunPaneSessionGone
        public static let ended = OrbitL10n.Projects.scheduleRunPaneEnded
    }
    public enum NotStarted {
        public static let state = OrbitL10n.Projects.scheduleNotStartedState
        public static let waiting = OrbitL10n.Projects.scheduleNotStartedWaiting
        public static let next = OrbitL10n.Projects.scheduleNotStartedNext
        public static let noNext = OrbitL10n.Projects.scheduleNotStartedNoNext
        public static let waitingFor = OrbitL10n.Projects.scheduleNotStartedWaitingFor
        public static let paused = OrbitL10n.Projects.scheduleNotStartedPaused
        public static let held = OrbitL10n.Projects.scheduleNotStartedHeld
        public static let skipped = OrbitL10n.Projects.scheduleNotStartedSkipped
        public static let notes = OrbitL10n.Projects.scheduleNotStartedNotes
        public static let last = OrbitL10n.Projects.scheduleNotStartedLast
        public static let reading = OrbitL10n.Projects.scheduleNotStartedReading
        public static let checked = OrbitL10n.Projects.scheduleNotStartedChecked
        public static let leftMinutes = OrbitL10n.Projects.scheduleNotStartedLeftMinutes
        public static let leftHours = OrbitL10n.Projects.scheduleNotStartedLeftHours
        public static let leftWholeHours = OrbitL10n.Projects.scheduleNotStartedLeftWholeHours
        public static let leftDays = OrbitL10n.Projects.scheduleNotStartedLeftDays
    }
    public enum Actions {
        public static let runNow = OrbitL10n.Projects.scheduleActionsRunNow
        public static let pause = OrbitL10n.Projects.scheduleActionsPause
        public static let resume = OrbitL10n.Projects.scheduleActionsResume
        public static let change = OrbitL10n.Projects.scheduleActionsChange
        public static let rename = OrbitL10n.Projects.scheduleActionsRename
        public static let delete = OrbitL10n.Common.delete
        public static let undo = OrbitL10n.Common.undo
        public static let `open` = OrbitL10n.Projects.scheduleActionsOpen
        public static let create = OrbitL10n.Projects.scheduleActionsCreate
        public static let notNow = OrbitL10n.Projects.scheduleActionsNotNow
        public static let openConversation = OrbitL10n.Projects.scheduleActionsOpenConversation
        public static let allow = OrbitL10n.Projects.scheduleActionsAllow
        public static let openRun = OrbitL10n.Projects.scheduleActionsOpenRun
        public static let pauseSchedule = OrbitL10n.Projects.scheduleActionsPauseSchedule
        public static let openSchedule = OrbitL10n.Projects.scheduleActionsOpenSchedule
        public static let openAgentSettings = OrbitL10n.Projects.scheduleActionsOpenAgentSettings
        public static let alwaysAllow = OrbitL10n.Projects.scheduleActionsAlwaysAllow
        public static let allowOnce = OrbitL10n.Projects.scheduleActionsAllowOnce
        public static let deny = OrbitL10n.Projects.scheduleActionsDeny
        public static let stop = OrbitL10n.Projects.scheduleActionsStop
        public static let openLastRun = OrbitL10n.Projects.scheduleActionsOpenLastRun
    }
    public enum DeleteConfirm {
        public static let title = OrbitL10n.Projects.scheduleDeleteConfirmTitle
        public static let body = OrbitL10n.Projects.scheduleDeleteConfirmBody
        public static let confirm = OrbitL10n.Common.delete
        public static let cancel = OrbitL10n.Common.cancel
    }
    public enum RenameAlert {
        public static let title = OrbitL10n.Projects.scheduleRenameAlertTitle
        public static let body = OrbitL10n.Projects.scheduleRenameAlertBody
        public static let cancel = OrbitL10n.Common.cancel
        public static let save = OrbitL10n.Common.save
    }
    public enum StopConfirm {
        public static let title = OrbitL10n.Projects.scheduleStopConfirmTitle
        public static let body = OrbitL10n.Projects.scheduleStopConfirmBody
        public static let confirm = OrbitL10n.Projects.scheduleStopConfirmConfirm
        public static let cancel = OrbitL10n.Common.cancel
    }
    public static let keep: [String: String] = [
        "ACCESS_LEVEL": OrbitL10n.Projects.scheduleKeepAccessLevel,
        "RUNS_PER_WEEK": OrbitL10n.Projects.scheduleKeepRunsPerWeek,
        "WORKSPACE": OrbitL10n.Projects.scheduleKeepWorkspace,
        "other": OrbitL10n.Projects.scheduleKeepOther,
    ]
    public enum History {
        public static let change = OrbitL10n.Projects.scheduleHistoryChange
        public static let changeTo = OrbitL10n.Projects.scheduleHistoryChangeTo
        public static let changeText = OrbitL10n.Projects.scheduleHistoryChangeText
        public static let ruleChange = OrbitL10n.Projects.scheduleHistoryRuleChange
        public static let created = OrbitL10n.Projects.scheduleHistoryCreated
        public static let paused = OrbitL10n.Projects.scheduleHistoryPaused
        public static let resumed = OrbitL10n.Projects.scheduleHistoryResumed
        public static let ended = OrbitL10n.Projects.scheduleHistoryEnded
        public static let noEnd = OrbitL10n.Projects.scheduleHistoryNoEnd
        public static let renamed = OrbitL10n.Projects.scheduleHistoryRenamed
        public static let who: [String: String] = [
            "USER": OrbitL10n.Projects.scheduleHistoryWhoUser,
            "SESSION": OrbitL10n.Projects.scheduleHistoryWhoSession,
            "RUN": OrbitL10n.Projects.scheduleHistoryWhoRun,
            "ALLOWED": OrbitL10n.Projects.scheduleHistoryWhoAllowed,
        ]
        /// The same two in a team, where the reader is not the one who did it.
        public static let whoMember: [String: String] = [
            "USER": OrbitL10n.Projects.scheduleHistoryWhoMember,
            "ALLOWED": OrbitL10n.Projects.scheduleHistoryWhoAllowedByMember,
        ]
        public static let fields: [String: String] = [
            "title": OrbitL10n.Projects.scheduleHistoryFieldsTitle,
            "prompt": OrbitL10n.Projects.scheduleHistoryFieldsPrompt,
            "readBack": OrbitL10n.Projects.scheduleHistoryFieldsReadBack,
            "intent": OrbitL10n.Projects.scheduleHistoryFieldsIntent,
            "rule": OrbitL10n.Projects.scheduleHistoryFieldsRule,
            "timezone": OrbitL10n.Projects.scheduleHistoryFieldsTimezone,
            "endAt": OrbitL10n.Projects.scheduleHistoryFieldsEndAt,
            "maxRuns": OrbitL10n.Projects.scheduleHistoryFieldsMaxRuns,
            "accessLevel": OrbitL10n.Projects.scheduleHistoryFieldsAccessLevel,
            "workspaceId": OrbitL10n.Projects.scheduleHistoryFieldsWorkspaceId,
        ]
    }
    /// A schedule's change conversation (§8.2, board 03-change): Orbit's opening, its strip, its input.
    public enum ChangeConversation {
        public static let title = OrbitL10n.Projects.scheduleChangeConversationTitle
        public static let lead = OrbitL10n.Projects.scheduleChangeConversationLead
        public static let does = OrbitL10n.Projects.scheduleChangeConversationDoes
        public static let when = OrbitL10n.Projects.scheduleChangeConversationWhen
        public static let runsIn = OrbitL10n.Projects.scheduleChangeConversationRunsIn
        public static let may = OrbitL10n.Projects.scheduleChangeConversationMay
        public static let costs = OrbitL10n.Projects.scheduleChangeConversationCosts
        public static let tail = OrbitL10n.Projects.scheduleChangeConversationTail
        public static let placeholder = OrbitL10n.Projects.scheduleChangeConversationPlaceholder
        public static let openSchedule = OrbitL10n.Projects.scheduleChangeConversationOpenSchedule
        public static let openInScheduled = OrbitL10n.Projects.scheduleChangeConversationOpenInScheduled
        public static let conversation = OrbitL10n.Projects.scheduleChangeConversationConversation
    }
    public enum Record {
        public static let changed = OrbitL10n.Projects.scheduleRecordChanged
        public static let ended = OrbitL10n.Projects.scheduleRecordEnded
        public static let byThisRun = OrbitL10n.Projects.scheduleRecordByThisRun
        public static let byYou = OrbitL10n.Projects.scheduleRecordByYou
        public static let byMember = OrbitL10n.Projects.scheduleRecordByMember
        public static let byASession = OrbitL10n.Projects.scheduleRecordByASession
    }
    public enum CreateCard {
        public static let title = OrbitL10n.Projects.scheduleCreateCardTitle
        public static let when = OrbitL10n.Projects.scheduleCreateCardWhen
        public static let runsIn = OrbitL10n.Projects.scheduleCreateCardRunsIn
        public static let may = OrbitL10n.Projects.scheduleCreateCardMay
        public static let costs = OrbitL10n.Projects.scheduleCreateCardCosts
        public static let today = OrbitL10n.Projects.scheduleCreateCardToday
        public static let firstRun = OrbitL10n.Projects.scheduleCreateCardFirstRun
        public static let firstRunInline = OrbitL10n.Projects.scheduleCreateCardFirstRunInline
        public static let runsInEngine = OrbitL10n.Projects.scheduleCreateCardRunsInEngine
        public static let zoneFromDevice = OrbitL10n.Projects.scheduleCreateCardZoneFromDevice
        public static let notice = OrbitL10n.Projects.scheduleCreateCardNotice
        public static let noticeAbout = OrbitL10n.Projects.scheduleCreateCardNoticeAbout
    }
    public enum EnvelopeCard {
        public static let landTitle = OrbitL10n.Projects.scheduleEnvelopeCardLandTitle
        public static let now = OrbitL10n.Projects.scheduleEnvelopeCardNow
        public static let asked = OrbitL10n.Projects.scheduleEnvelopeCardAsked
        public static let accessSide = OrbitL10n.Projects.scheduleEnvelopeCardAccessSide
        public static let appliesFromNextRun = OrbitL10n.Projects.scheduleEnvelopeCardAppliesFromNextRun
        public static let checkedEachRun = OrbitL10n.Projects.scheduleEnvelopeCardCheckedEachRun
        public static let titles: [String: String] = [
            "ACCESS_LEVEL": OrbitL10n.Projects.scheduleEnvelopeCardTitlesAccessLevel,
            "RUNS_PER_WEEK": OrbitL10n.Projects.scheduleEnvelopeCardTitlesRunsPerWeek,
            "WORKSPACE": OrbitL10n.Projects.scheduleEnvelopeCardTitlesWorkspace,
            "PROBE_COMMAND": OrbitL10n.Projects.scheduleEnvelopeCardTitlesProbeCommand,
        ]
    }
    public enum SessionPreview {
        public static let create = OrbitL10n.Projects.scheduleSessionPreviewCreate
        public static let envelope = OrbitL10n.Projects.scheduleSessionPreviewEnvelope
    }
    public enum Waiting {
        public static let title = OrbitL10n.Projects.scheduleWaitingTitle
        public static let kindsSchedule = OrbitL10n.Projects.scheduleWaitingKindsSchedule
        public static let kindsRun = OrbitL10n.Projects.scheduleWaitingKindsRun
        public static let failedTitle = OrbitL10n.Projects.scheduleWaitingFailedTitle
        public static let failedTitleInARow = OrbitL10n.Projects.scheduleWaitingFailedTitleInARow
        public static let failedBody = OrbitL10n.Projects.scheduleWaitingFailedBody
        public static let heldTitle = OrbitL10n.Projects.scheduleWaitingHeldTitle
        public static let heldBody = OrbitL10n.Projects.scheduleWaitingHeldBody
        public static let approvalTitle = OrbitL10n.Projects.scheduleWaitingApprovalTitle
        public static let approvalBody = OrbitL10n.Projects.scheduleWaitingApprovalBody
        public static let approvalAlwaysAllow = OrbitL10n.Projects.scheduleWaitingApprovalAlwaysAllow
        public static let widenBody = OrbitL10n.Projects.scheduleWaitingWidenBody
    }
    public enum Push {
        public static let failedBody = OrbitL10n.Projects.schedulePushFailedBody
        public static let goalReachedTitle = OrbitL10n.Projects.schedulePushGoalReachedTitle
        public static let reportedLateTitle = OrbitL10n.Projects.schedulePushReportedLateTitle
        public static let stoppedAsPlanned = OrbitL10n.Projects.schedulePushStoppedAsPlanned
    }
    public enum Empty {
        public static let lead = OrbitL10n.Projects.scheduleEmptyLead
        public static let examples: [String] = [OrbitL10n.Projects.scheduleEmptyExamples1, OrbitL10n.Projects.scheduleEmptyExamples2, OrbitL10n.Projects.scheduleEmptyExamples3]
    }
    public enum QuickAdd {
        public static let placeholder = OrbitL10n.Projects.scheduleQuickAddPlaceholder
        public static let hint = OrbitL10n.Projects.scheduleQuickAddHint
    }
    public enum RunSession {
        public static let crumb = OrbitL10n.Projects.scheduleRunSessionCrumb
        public static let runOf = OrbitL10n.Projects.scheduleRunSessionRunOf
        public static let strip = OrbitL10n.Projects.scheduleRunSessionStrip
        public static let reported = OrbitL10n.Projects.scheduleRunSessionReported
        public static let agent = OrbitL10n.Projects.scheduleRunSessionAgent
        public static let duration = OrbitL10n.Projects.scheduleRunSessionDuration
    }

    /// Every sentence above under its contract path (`group.key`, arrays by index): what the parity test reads.
    public static let contract: [String: String] = [
        "nav.scheduled": ScheduleCopy.Nav.scheduled,
        "page.title": ScheduleCopy.Page.title,
        "page.allWorkspaces": ScheduleCopy.Page.allWorkspaces,
        "page.earlierDays": ScheduleCopy.Page.earlierDays,
        "page.loadingEarlier": ScheduleCopy.Page.loadingEarlier,
        "page.noEarlier": ScheduleCopy.Page.noEarlier,
        "page.earlierFailed": ScheduleCopy.Page.earlierFailed,
        "page.dayRuns.one": ScheduleCopy.Page.dayRunsOne,
        "page.dayRuns.other": ScheduleCopy.Page.dayRunsOther,
        "page.dayFailed": ScheduleCopy.Page.dayFailed,
        "page.noRunsOn": ScheduleCopy.Page.noRunsOn,
        "page.noRunsBetween": ScheduleCopy.Page.noRunsBetween,
        "page.showingDay": ScheduleCopy.Page.showingDay,
        "page.backToToday": ScheduleCopy.Page.backToToday,
        "groups.TODAY": ScheduleCopy.groups["TODAY"]!,
        "groups.TOMORROW": ScheduleCopy.groups["TOMORROW"]!,
        "groups.LATER": ScheduleCopy.groups["LATER"]!,
        "groups.PAUSED": ScheduleCopy.groups["PAUSED"]!,
        "weekdays.MON": ScheduleCopy.weekdays["MON"]!,
        "weekdays.TUE": ScheduleCopy.weekdays["TUE"]!,
        "weekdays.WED": ScheduleCopy.weekdays["WED"]!,
        "weekdays.THU": ScheduleCopy.weekdays["THU"]!,
        "weekdays.FRI": ScheduleCopy.weekdays["FRI"]!,
        "weekdays.SAT": ScheduleCopy.weekdays["SAT"]!,
        "weekdays.SUN": ScheduleCopy.weekdays["SUN"]!,
        "weekdaysPlural.MON": ScheduleCopy.weekdaysPlural["MON"]!,
        "weekdaysPlural.TUE": ScheduleCopy.weekdaysPlural["TUE"]!,
        "weekdaysPlural.WED": ScheduleCopy.weekdaysPlural["WED"]!,
        "weekdaysPlural.THU": ScheduleCopy.weekdaysPlural["THU"]!,
        "weekdaysPlural.FRI": ScheduleCopy.weekdaysPlural["FRI"]!,
        "weekdaysPlural.SAT": ScheduleCopy.weekdaysPlural["SAT"]!,
        "weekdaysPlural.SUN": ScheduleCopy.weekdaysPlural["SUN"]!,
        "weekdaysShort.MON": ScheduleCopy.weekdaysShort["MON"]!,
        "weekdaysShort.TUE": ScheduleCopy.weekdaysShort["TUE"]!,
        "weekdaysShort.WED": ScheduleCopy.weekdaysShort["WED"]!,
        "weekdaysShort.THU": ScheduleCopy.weekdaysShort["THU"]!,
        "weekdaysShort.FRI": ScheduleCopy.weekdaysShort["FRI"]!,
        "weekdaysShort.SAT": ScheduleCopy.weekdaysShort["SAT"]!,
        "weekdaysShort.SUN": ScheduleCopy.weekdaysShort["SUN"]!,
        "months.0": ScheduleCopy.months[0],
        "months.1": ScheduleCopy.months[1],
        "months.2": ScheduleCopy.months[2],
        "months.3": ScheduleCopy.months[3],
        "months.4": ScheduleCopy.months[4],
        "months.5": ScheduleCopy.months[5],
        "months.6": ScheduleCopy.months[6],
        "months.7": ScheduleCopy.months[7],
        "months.8": ScheduleCopy.months[8],
        "months.9": ScheduleCopy.months[9],
        "months.10": ScheduleCopy.months[10],
        "months.11": ScheduleCopy.months[11],
        "dates.dayWithWeekday": ScheduleCopy.Dates.dayWithWeekday,
        "dates.day": ScheduleCopy.Dates.day,
        "dates.today": ScheduleCopy.Dates.today,
        "dates.tomorrow": ScheduleCopy.Dates.tomorrow,
        "dates.todayLower": ScheduleCopy.Dates.todayLower,
        "dates.tomorrowLower": ScheduleCopy.Dates.tomorrowLower,
        "dates.yesterday": ScheduleCopy.Dates.yesterday,
        "dates.yesterdayLower": ScheduleCopy.Dates.yesterdayLower,
        "dates.at": ScheduleCopy.Dates.at,
        "dates.dateAt": ScheduleCopy.Dates.dateAt,
        "rules.short.daily": ScheduleCopy.Rules.shortDaily,
        "rules.short.weekday": ScheduleCopy.Rules.shortWeekday,
        "rules.short.weekdays": ScheduleCopy.Rules.shortWeekdays,
        "rules.short.days": ScheduleCopy.Rules.shortDays,
        "rules.short.once": ScheduleCopy.Rules.shortOnce,
        "rules.long.daily": ScheduleCopy.Rules.longDaily,
        "rules.long.weekday": ScheduleCopy.Rules.longWeekday,
        "rules.long.weekdays": ScheduleCopy.Rules.longWeekdays,
        "rules.long.days": ScheduleCopy.Rules.longDays,
        "rules.long.once": ScheduleCopy.Rules.longOnce,
        "rules.daysSeparator": ScheduleCopy.Rules.daysSeparator,
        "sentences": ScheduleCopy.sentences,
        "access.CHECK_ONLY.label": ScheduleCopy.access["CHECK_ONLY"]!.label,
        "access.CHECK_ONLY.detail": ScheduleCopy.access["CHECK_ONLY"]!.detail,
        "access.CHECK_ONLY.brief": ScheduleCopy.access["CHECK_ONLY"]!.brief,
        "landing.landed": ScheduleCopy.Landing.landed,
        "landing.failed": ScheduleCopy.Landing.failed,
        "access.LAND.label": ScheduleCopy.access["LAND"]!.label,
        "access.LAND.detail": ScheduleCopy.access["LAND"]!.detail,
        "access.LAND.brief": ScheduleCopy.access["LAND"]!.brief,
        "failureReasons.LANDING_FAILED": ScheduleCopy.failureReasons["LANDING_FAILED"]!,
        "failureReasonsWithSummary.LANDING_FAILED": ScheduleCopy.failureReasonsWithSummary["LANDING_FAILED"]!,
        "heldReasons.WORKTREE_DISABLED.clause": ScheduleCopy.heldReasons["WORKTREE_DISABLED"]!.clause,
        "heldReasons.WORKTREE_DISABLED.unnamed": ScheduleCopy.heldReasons["WORKTREE_DISABLED"]!.unnamed!,
        "heldReasons.WORKTREE_DISABLED.until": ScheduleCopy.heldReasons["WORKTREE_DISABLED"]!.until,
        "heldShort.WORKTREE_DISABLED": ScheduleCopy.heldShort["WORKTREE_DISABLED"]!,
        "history.fields.readBack": ScheduleCopy.History.fields["readBack"]!,
        "access.OPEN_PR.label": ScheduleCopy.access["OPEN_PR"]!.label,
        "access.OPEN_PR.detail": ScheduleCopy.access["OPEN_PR"]!.detail,
        "access.OPEN_PR.brief": ScheduleCopy.access["OPEN_PR"]!.brief,
        "costs.upTo": ScheduleCopy.Costs.upTo,
        "costs.runsOnly": ScheduleCopy.Costs.runsOnly,
        "costs.runs": ScheduleCopy.Costs.runs,
        "costs.allowed": ScheduleCopy.Costs.allowed,
        "row.runningFor": ScheduleCopy.Row.runningFor,
        "row.pausedOn": ScheduleCopy.Row.pausedOn,
        "row.draft": ScheduleCopy.Row.draft,
        "row.notified": ScheduleCopy.Row.notified,
        "row.notNotified": ScheduleCopy.Row.notNotified,
        "row.runningShort": ScheduleCopy.Row.runningShort,
        "row.draftShort": ScheduleCopy.Row.draftShort,
        "row.lastRun": ScheduleCopy.Row.lastRun,
        "row.inPlaceOf": ScheduleCopy.Row.inPlaceOf,
        "row.inPlaceOfShort": ScheduleCopy.Row.inPlaceOfShort,
        "row.ranEarly": ScheduleCopy.Row.ranEarly,
        "row.extraRun": ScheduleCopy.Row.extraRun,
        "row.waitingBehind": ScheduleCopy.Row.waitingBehind,
        "tags.failedInARow": ScheduleCopy.Tags.failedInARow,
        "tags.held": ScheduleCopy.Tags.held,
        "tags.failed": ScheduleCopy.Tags.failed,
        "tags.known": ScheduleCopy.Tags.known,
        "tags.new": ScheduleCopy.Tags.new,
        "tags.waiting": ScheduleCopy.Tags.waiting,
        "runStates.QUEUED": ScheduleCopy.runStates["QUEUED"]!,
        "runStates.RUNNING": ScheduleCopy.runStates["RUNNING"]!,
        "runStates.AWAITING_APPROVAL": ScheduleCopy.runStates["AWAITING_APPROVAL"]!,
        "runStates.NO_CHANGE": ScheduleCopy.runStates["NO_CHANGE"]!,
        "runStates.CHANGED": ScheduleCopy.runStates["CHANGED"]!,
        "runStates.FAILED": ScheduleCopy.runStates["FAILED"]!,
        "runStates.SKIPPED": ScheduleCopy.runStates["SKIPPED"]!,
        "runStates.MISSED": ScheduleCopy.runStates["MISSED"]!,
        "runStates.HELD": ScheduleCopy.runStates["HELD"]!,
        "runStates.CANCELLED": ScheduleCopy.runStates["CANCELLED"]!,
        "failureReasons.RUNNER_UNAVAILABLE": ScheduleCopy.failureReasons["RUNNER_UNAVAILABLE"]!,
        "failureReasons.RUNNER_FULL": ScheduleCopy.failureReasons["RUNNER_FULL"]!,
        "failureReasons.QUOTA": ScheduleCopy.failureReasons["QUOTA"]!,
        "failureReasons.ENGINE_CRASHED_BEFORE_START": ScheduleCopy.failureReasons["ENGINE_CRASHED_BEFORE_START"]!,
        "failureReasons.REPORTED_FAILED": ScheduleCopy.failureReasons["REPORTED_FAILED"]!,
        "failureReasons.NO_REPORT": ScheduleCopy.failureReasons["NO_REPORT"]!,
        "failureReasons.ENGINE_CRASHED": ScheduleCopy.failureReasons["ENGINE_CRASHED"]!,
        "failureReasons.APPROVAL_TIMEOUT": ScheduleCopy.failureReasons["APPROVAL_TIMEOUT"]!,
        "failureReasons.RUN_LIMIT": ScheduleCopy.failureReasons["RUN_LIMIT"]!,
        "failureReasons.CANCELLED_BY_OWNER": ScheduleCopy.failureReasons["CANCELLED_BY_OWNER"]!,
        "failureReasons.OVER_BUDGET": ScheduleCopy.failureReasons["OVER_BUDGET"]!,
        "runReasonTexts.OVER_BUDGET": ScheduleCopy.runReasonTexts["OVER_BUDGET"]!,
        "failureReasons.RAN_EARLY": ScheduleCopy.failureReasons["RAN_EARLY"]!,
        "runReasonTexts.RAN_EARLY": ScheduleCopy.runReasonTexts["RAN_EARLY"]!,
        "failureReasonsWithSummary.REPORTED_FAILED": ScheduleCopy.failureReasonsWithSummary["REPORTED_FAILED"]!,
        "heldReasons.WORKSPACE_NOT_OWNED.clause": ScheduleCopy.heldReasons["WORKSPACE_NOT_OWNED"]!.clause,
        "heldReasons.WORKSPACE_NOT_OWNED.unnamed": ScheduleCopy.heldReasons["WORKSPACE_NOT_OWNED"]!.unnamed!,
        "heldReasons.WORKSPACE_NOT_OWNED.until": ScheduleCopy.heldReasons["WORKSPACE_NOT_OWNED"]!.until,
        "heldReasons.WORKSPACE_DELETED.clause": ScheduleCopy.heldReasons["WORKSPACE_DELETED"]!.clause,
        "heldReasons.WORKSPACE_DELETED.unnamed": ScheduleCopy.heldReasons["WORKSPACE_DELETED"]!.unnamed!,
        "heldReasons.WORKSPACE_DELETED.until": ScheduleCopy.heldReasons["WORKSPACE_DELETED"]!.until,
        "heldReasons.WORKSPACE_DISABLED.clause": ScheduleCopy.heldReasons["WORKSPACE_DISABLED"]!.clause,
        "heldReasons.WORKSPACE_DISABLED.unnamed": ScheduleCopy.heldReasons["WORKSPACE_DISABLED"]!.unnamed!,
        "heldReasons.WORKSPACE_DISABLED.until": ScheduleCopy.heldReasons["WORKSPACE_DISABLED"]!.until,
        "heldReasons.AGENT_MISSING.clause": ScheduleCopy.heldReasons["AGENT_MISSING"]!.clause,
        "heldReasons.AGENT_MISSING.unnamed": ScheduleCopy.heldReasons["AGENT_MISSING"]!.unnamed!,
        "heldReasons.AGENT_MISSING.inWorkspace": ScheduleCopy.heldReasons["AGENT_MISSING"]!.inWorkspace!,
        "heldReasons.AGENT_MISSING.until": ScheduleCopy.heldReasons["AGENT_MISSING"]!.until,
        "heldReasons.AGENT_DISABLED.clause": ScheduleCopy.heldReasons["AGENT_DISABLED"]!.clause,
        "heldReasons.AGENT_DISABLED.unnamed": ScheduleCopy.heldReasons["AGENT_DISABLED"]!.unnamed!,
        "heldReasons.AGENT_DISABLED.inWorkspace": ScheduleCopy.heldReasons["AGENT_DISABLED"]!.inWorkspace!,
        "heldReasons.AGENT_DISABLED.until": ScheduleCopy.heldReasons["AGENT_DISABLED"]!.until,
        "heldReasons.OUTSIDE_ENVELOPE.clause": ScheduleCopy.heldReasons["OUTSIDE_ENVELOPE"]!.clause,
        "heldReasons.OUTSIDE_ENVELOPE.until": ScheduleCopy.heldReasons["OUTSIDE_ENVELOPE"]!.until,
        "heldReasons.ACCESS_NOT_ENFORCEABLE.clause": ScheduleCopy.heldReasons["ACCESS_NOT_ENFORCEABLE"]!.clause,
        "heldReasons.ACCESS_NOT_ENFORCEABLE.until": ScheduleCopy.heldReasons["ACCESS_NOT_ENFORCEABLE"]!.until,
        "heldReasons.MODE_WIDER_THAN_ACCOUNT_DEFAULT.clause": ScheduleCopy.heldReasons["MODE_WIDER_THAN_ACCOUNT_DEFAULT"]!.clause,
        "heldReasons.MODE_WIDER_THAN_ACCOUNT_DEFAULT.until": ScheduleCopy.heldReasons["MODE_WIDER_THAN_ACCOUNT_DEFAULT"]!.until,
        "heldReasons.NO_REPOSITORY.clause": ScheduleCopy.heldReasons["NO_REPOSITORY"]!.clause,
        "heldReasons.NO_REPOSITORY.unnamed": ScheduleCopy.heldReasons["NO_REPOSITORY"]!.unnamed!,
        "heldReasons.NO_REPOSITORY.until": ScheduleCopy.heldReasons["NO_REPOSITORY"]!.until,
        "heldReasons.SESSION_REFUSED.clause": ScheduleCopy.heldReasons["SESSION_REFUSED"]!.clause,
        "heldReasons.SESSION_REFUSED.until": ScheduleCopy.heldReasons["SESSION_REFUSED"]!.until,
        "heldShort.WORKSPACE_NOT_OWNED": ScheduleCopy.heldShort["WORKSPACE_NOT_OWNED"]!,
        "heldShort.WORKSPACE_DELETED": ScheduleCopy.heldShort["WORKSPACE_DELETED"]!,
        "heldShort.WORKSPACE_DISABLED": ScheduleCopy.heldShort["WORKSPACE_DISABLED"]!,
        "heldShort.AGENT_MISSING": ScheduleCopy.heldShort["AGENT_MISSING"]!,
        "heldShort.AGENT_DISABLED": ScheduleCopy.heldShort["AGENT_DISABLED"]!,
        "heldShort.OUTSIDE_ENVELOPE": ScheduleCopy.heldShort["OUTSIDE_ENVELOPE"]!,
        "heldShort.ACCESS_NOT_ENFORCEABLE": ScheduleCopy.heldShort["ACCESS_NOT_ENFORCEABLE"]!,
        "heldShort.MODE_WIDER_THAN_ACCOUNT_DEFAULT": ScheduleCopy.heldShort["MODE_WIDER_THAN_ACCOUNT_DEFAULT"]!,
        "heldShort.NO_REPOSITORY": ScheduleCopy.heldShort["NO_REPOSITORY"]!,
        "heldShort.SESSION_REFUSED": ScheduleCopy.heldShort["SESSION_REFUSED"]!,
        "endedReasons.DELETED": ScheduleCopy.endedReasons["DELETED"]!,
        "endedReasons.END_REACHED": ScheduleCopy.endedReasons["END_REACHED"]!,
        "endedReasons.GOAL_REACHED": ScheduleCopy.endedReasons["GOAL_REACHED"]!,
        "inspector.nextRun": ScheduleCopy.Inspector.nextRun,
        "inspector.last": ScheduleCopy.Inspector.last,
        "inspector.whatItDoes": ScheduleCopy.Inspector.whatItDoes,
        "inspector.whatWasAsked": ScheduleCopy.Inspector.whatWasAsked,
        "inspector.yourWordsIn": ScheduleCopy.Inspector.yourWordsIn,
        "inspector.notesForNextRun": ScheduleCopy.Inspector.notesForNextRun,
        "inspector.leftByRunOf": ScheduleCopy.Inspector.leftByRunOf,
        "inspector.thisMonth": ScheduleCopy.Inspector.thisMonth,
        "inspector.usage": ScheduleCopy.Inspector.usage,
        "inspector.history": ScheduleCopy.Inspector.history,
        "inspector.session": ScheduleCopy.Inspector.session,
        "inspector.late": ScheduleCopy.Inspector.late,
        "inspector.draftMeta": ScheduleCopy.Inspector.draftMeta,
        "inspector.openRun": ScheduleCopy.Inspector.openRun,
        "runPane.schedule": ScheduleCopy.RunPane.schedule,
        "runPane.phoneSchedule": ScheduleCopy.RunPane.phoneSchedule,
        "runPane.openSession": ScheduleCopy.RunPane.openSession,
        "runPane.took": ScheduleCopy.RunPane.took,
        "runPane.placeholder": ScheduleCopy.RunPane.placeholder,
        "runPane.sessionGone": ScheduleCopy.RunPane.sessionGone,
        "runPane.ended": ScheduleCopy.RunPane.ended,
        "notStarted.state": ScheduleCopy.NotStarted.state,
        "notStarted.waiting": ScheduleCopy.NotStarted.waiting,
        "notStarted.next": ScheduleCopy.NotStarted.next,
        "notStarted.noNext": ScheduleCopy.NotStarted.noNext,
        "notStarted.waitingFor": ScheduleCopy.NotStarted.waitingFor,
        "notStarted.paused": ScheduleCopy.NotStarted.paused,
        "notStarted.held": ScheduleCopy.NotStarted.held,
        "notStarted.skipped": ScheduleCopy.NotStarted.skipped,
        "notStarted.notes": ScheduleCopy.NotStarted.notes,
        "notStarted.last": ScheduleCopy.NotStarted.last,
        "notStarted.reading": ScheduleCopy.NotStarted.reading,
        "notStarted.checked": ScheduleCopy.NotStarted.checked,
        "notStarted.left.minutes": ScheduleCopy.NotStarted.leftMinutes,
        "notStarted.left.hours": ScheduleCopy.NotStarted.leftHours,
        "notStarted.left.wholeHours": ScheduleCopy.NotStarted.leftWholeHours,
        "notStarted.left.days": ScheduleCopy.NotStarted.leftDays,
        "actions.runNow": ScheduleCopy.Actions.runNow,
        "actions.pause": ScheduleCopy.Actions.pause,
        "actions.resume": ScheduleCopy.Actions.resume,
        "actions.change": ScheduleCopy.Actions.change,
        "actions.rename": ScheduleCopy.Actions.rename,
        "actions.delete": ScheduleCopy.Actions.delete,
        "actions.undo": ScheduleCopy.Actions.undo,
        "actions.open": ScheduleCopy.Actions.open,
        "actions.create": ScheduleCopy.Actions.create,
        "actions.notNow": ScheduleCopy.Actions.notNow,
        "actions.openConversation": ScheduleCopy.Actions.openConversation,
        "actions.allow": ScheduleCopy.Actions.allow,
        "actions.openRun": ScheduleCopy.Actions.openRun,
        "actions.pauseSchedule": ScheduleCopy.Actions.pauseSchedule,
        "actions.openSchedule": ScheduleCopy.Actions.openSchedule,
        "actions.openAgentSettings": ScheduleCopy.Actions.openAgentSettings,
        "actions.alwaysAllow": ScheduleCopy.Actions.alwaysAllow,
        "actions.allowOnce": ScheduleCopy.Actions.allowOnce,
        "actions.deny": ScheduleCopy.Actions.deny,
        "actions.stop": ScheduleCopy.Actions.stop,
        "actions.openLastRun": ScheduleCopy.Actions.openLastRun,
        "deleteConfirm.title": ScheduleCopy.DeleteConfirm.title,
        "deleteConfirm.body": ScheduleCopy.DeleteConfirm.body,
        "deleteConfirm.confirm": ScheduleCopy.DeleteConfirm.confirm,
        "deleteConfirm.cancel": ScheduleCopy.DeleteConfirm.cancel,
        "renameAlert.title": ScheduleCopy.RenameAlert.title,
        "renameAlert.body": ScheduleCopy.RenameAlert.body,
        "renameAlert.cancel": ScheduleCopy.RenameAlert.cancel,
        "renameAlert.save": ScheduleCopy.RenameAlert.save,
        "stopConfirm.title": ScheduleCopy.StopConfirm.title,
        "stopConfirm.body": ScheduleCopy.StopConfirm.body,
        "stopConfirm.confirm": ScheduleCopy.StopConfirm.confirm,
        "stopConfirm.cancel": ScheduleCopy.StopConfirm.cancel,
        "keep.ACCESS_LEVEL": ScheduleCopy.keep["ACCESS_LEVEL"]!,
        "keep.RUNS_PER_WEEK": ScheduleCopy.keep["RUNS_PER_WEEK"]!,
        "keep.WORKSPACE": ScheduleCopy.keep["WORKSPACE"]!,
        "keep.other": ScheduleCopy.keep["other"]!,
        "history.change": ScheduleCopy.History.change,
        "every.minutes": ScheduleCopy.Every.minutes,
        "every.hour": ScheduleCopy.Every.hour,
        "every.hours": ScheduleCopy.Every.hours,
        "every.window": ScheduleCopy.Every.window,
        "every.from": ScheduleCopy.Every.from,
        "every.days": ScheduleCopy.Every.days,
        "every.workweek": ScheduleCopy.Every.workweek,
        "every.weekend": ScheduleCopy.Every.weekend,
        "end.until": ScheduleCopy.End.until,
        "end.today": ScheduleCopy.End.today,
        "end.tomorrow": ScheduleCopy.End.tomorrow,
        "end.runsLeft": ScheduleCopy.End.runsLeft,
        "end.missed": ScheduleCopy.End.missed,
        "end.missedDated": ScheduleCopy.End.missedDated,
        "end.endLabel": ScheduleCopy.End.endLabel,
        "end.extend": ScheduleCopy.End.extend,
        "end.remove": ScheduleCopy.End.remove,
        "end.extendAsk": ScheduleCopy.End.extendAsk,
        "end.removeAsk": ScheduleCopy.End.removeAsk,
        "history.changeTo": ScheduleCopy.History.changeTo,
        "history.changeText": ScheduleCopy.History.changeText,
        "history.ruleChange": ScheduleCopy.History.ruleChange,
        "history.created": ScheduleCopy.History.created,
        "history.paused": ScheduleCopy.History.paused,
        "history.resumed": ScheduleCopy.History.resumed,
        "history.ended": ScheduleCopy.History.ended,
        "history.noEnd": ScheduleCopy.History.noEnd,
        "history.renamed": ScheduleCopy.History.renamed,
        "history.who.USER": ScheduleCopy.History.who["USER"]!,
        "history.who.SESSION": ScheduleCopy.History.who["SESSION"]!,
        "history.who.RUN": ScheduleCopy.History.who["RUN"]!,
        "history.who.ALLOWED": ScheduleCopy.History.who["ALLOWED"]!,
        "history.whoMember.USER": ScheduleCopy.History.whoMember["USER"]!,
        "history.whoMember.ALLOWED": ScheduleCopy.History.whoMember["ALLOWED"]!,
        "history.fields.title": ScheduleCopy.History.fields["title"]!,
        "history.fields.prompt": ScheduleCopy.History.fields["prompt"]!,
        "history.fields.intent": ScheduleCopy.History.fields["intent"]!,
        "history.fields.rule": ScheduleCopy.History.fields["rule"]!,
        "history.fields.timezone": ScheduleCopy.History.fields["timezone"]!,
        "history.fields.endAt": ScheduleCopy.History.fields["endAt"]!,
        "history.fields.maxRuns": ScheduleCopy.History.fields["maxRuns"]!,
        "history.fields.accessLevel": ScheduleCopy.History.fields["accessLevel"]!,
        "history.fields.workspaceId": ScheduleCopy.History.fields["workspaceId"]!,
        "changeConversation.title": ScheduleCopy.ChangeConversation.title,
        "changeConversation.lead": ScheduleCopy.ChangeConversation.lead,
        "changeConversation.does": ScheduleCopy.ChangeConversation.does,
        "changeConversation.when": ScheduleCopy.ChangeConversation.when,
        "changeConversation.runsIn": ScheduleCopy.ChangeConversation.runsIn,
        "changeConversation.may": ScheduleCopy.ChangeConversation.may,
        "changeConversation.costs": ScheduleCopy.ChangeConversation.costs,
        "changeConversation.tail": ScheduleCopy.ChangeConversation.tail,
        "changeConversation.placeholder": ScheduleCopy.ChangeConversation.placeholder,
        "changeConversation.openSchedule": ScheduleCopy.ChangeConversation.openSchedule,
        "changeConversation.openInScheduled": ScheduleCopy.ChangeConversation.openInScheduled,
        "changeConversation.conversation": ScheduleCopy.ChangeConversation.conversation,
        "record.changed": ScheduleCopy.Record.changed,
        "record.ended": ScheduleCopy.Record.ended,
        "record.byThisRun": ScheduleCopy.Record.byThisRun,
        "record.byYou": ScheduleCopy.Record.byYou,
        "record.byMember": ScheduleCopy.Record.byMember,
        "record.byASession": ScheduleCopy.Record.byASession,
        "createCard.title": ScheduleCopy.CreateCard.title,
        "createCard.when": ScheduleCopy.CreateCard.when,
        "createCard.runsIn": ScheduleCopy.CreateCard.runsIn,
        "createCard.may": ScheduleCopy.CreateCard.may,
        "createCard.costs": ScheduleCopy.CreateCard.costs,
        "createCard.today": ScheduleCopy.CreateCard.today,
        "createCard.firstRun": ScheduleCopy.CreateCard.firstRun,
        "createCard.firstRunInline": ScheduleCopy.CreateCard.firstRunInline,
        "createCard.runsInEngine": ScheduleCopy.CreateCard.runsInEngine,
        "createCard.zoneFromDevice": ScheduleCopy.CreateCard.zoneFromDevice,
        "createCard.notice": ScheduleCopy.CreateCard.notice,
        "createCard.noticeAbout": ScheduleCopy.CreateCard.noticeAbout,
        "envelopeCard.landTitle": ScheduleCopy.EnvelopeCard.landTitle,
        "envelopeCard.now": ScheduleCopy.EnvelopeCard.now,
        "envelopeCard.asked": ScheduleCopy.EnvelopeCard.asked,
        "envelopeCard.accessSide": ScheduleCopy.EnvelopeCard.accessSide,
        "envelopeCard.appliesFromNextRun": ScheduleCopy.EnvelopeCard.appliesFromNextRun,
        "envelopeCard.checkedEachRun": ScheduleCopy.EnvelopeCard.checkedEachRun,
        "envelopeCard.titles.ACCESS_LEVEL": ScheduleCopy.EnvelopeCard.titles["ACCESS_LEVEL"]!,
        "envelopeCard.titles.RUNS_PER_WEEK": ScheduleCopy.EnvelopeCard.titles["RUNS_PER_WEEK"]!,
        "envelopeCard.titles.WORKSPACE": ScheduleCopy.EnvelopeCard.titles["WORKSPACE"]!,
        "envelopeCard.titles.PROBE_COMMAND": ScheduleCopy.EnvelopeCard.titles["PROBE_COMMAND"]!,
        "sessionPreview.create": ScheduleCopy.SessionPreview.create,
        "sessionPreview.envelope": ScheduleCopy.SessionPreview.envelope,
        "waiting.title": ScheduleCopy.Waiting.title,
        "waiting.kinds.schedule": ScheduleCopy.Waiting.kindsSchedule,
        "waiting.kinds.run": ScheduleCopy.Waiting.kindsRun,
        "waiting.failed.title": ScheduleCopy.Waiting.failedTitle,
        "waiting.failed.titleInARow": ScheduleCopy.Waiting.failedTitleInARow,
        "waiting.failed.body": ScheduleCopy.Waiting.failedBody,
        "waiting.held.title": ScheduleCopy.Waiting.heldTitle,
        "waiting.held.body": ScheduleCopy.Waiting.heldBody,
        "waiting.approval.title": ScheduleCopy.Waiting.approvalTitle,
        "waiting.approval.body": ScheduleCopy.Waiting.approvalBody,
        "waiting.approval.alwaysAllow": ScheduleCopy.Waiting.approvalAlwaysAllow,
        "waiting.widen.body": ScheduleCopy.Waiting.widenBody,
        "push.failedBody": ScheduleCopy.Push.failedBody,
        "push.goalReachedTitle": ScheduleCopy.Push.goalReachedTitle,
        "push.reportedLateTitle": ScheduleCopy.Push.reportedLateTitle,
        "push.stoppedAsPlanned": ScheduleCopy.Push.stoppedAsPlanned,
        "empty.lead": ScheduleCopy.Empty.lead,
        "empty.examples.0": ScheduleCopy.Empty.examples[0],
        "empty.examples.1": ScheduleCopy.Empty.examples[1],
        "empty.examples.2": ScheduleCopy.Empty.examples[2],
        "quickAdd.placeholder": ScheduleCopy.QuickAdd.placeholder,
        "quickAdd.hint": ScheduleCopy.QuickAdd.hint,
        "runSession.crumb": ScheduleCopy.RunSession.crumb,
        "runSession.runOf": ScheduleCopy.RunSession.runOf,
        "runSession.strip": ScheduleCopy.RunSession.strip,
        "runSession.reported": ScheduleCopy.RunSession.reported,
        "runSession.agent": ScheduleCopy.RunSession.agent,
        "runSession.duration": ScheduleCopy.RunSession.duration,
    ]
}

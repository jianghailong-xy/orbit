package io.orbitd.android.core.schedule

import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects

// GENERATED from contracts/schedule.contract.json `copy` by src/android/scripts/gen-schedule-copy.py, and held to it
// key for key by ScheduleCopyParityTest: change the contract, then regenerate this file, never this file alone.
// The same member names as OrbitKit's ScheduleCopy.swift. Every member is a catalog key
// (src/shared/locales/<language>/projects.json), worded with `OrbitL10n.t`.

/** One access level's words: its label, the create card's May detail, and the envelope card's brief Now. */
data class ScheduleAccessCopy(val label: String, val detail: String, val brief: String)

/**
 * Why a schedule is held, as a clause, and what has to change before Resume. [unnamed] says it without the agent's or
 * workspace's name; [inWorkspace] names the workspace a named agent is in.
 */
data class ScheduleHeldCopy(val clause: String, val until: String, val unnamed: String? = null, val inWorkspace: String? = null)

/** The key of every word the Scheduled page, its inspector, the cards and Waiting on you put on screen. */
object ScheduleCopy {
    /** Between two facts on one line, in every language (the contract's `separator`): not copy, so not a key. */
    const val separator = " · "

    object Nav {
        const val scheduled = Projects.scheduleNavScheduled
    }
    object Page {
        const val title = Projects.schedulePageTitle
        const val allWorkspaces = Projects.schedulePageAllWorkspaces
        const val earlierDays = Projects.schedulePageEarlierDays
        const val loadingEarlier = Projects.schedulePageLoadingEarlier
        const val noEarlier = Projects.schedulePageNoEarlier
        const val earlierFailed = Projects.schedulePageEarlierFailed
        const val dayRunsOne = Projects.schedulePageDayRunsOne
        const val dayRunsOther = Projects.schedulePageDayRunsOther
        const val dayFailed = Projects.schedulePageDayFailed
        const val noRunsOn = Projects.schedulePageNoRunsOn
        const val noRunsBetween = Projects.schedulePageNoRunsBetween
        const val showingDay = Projects.schedulePageShowingDay
        const val backToToday = Projects.schedulePageBackToToday
    }
    val groups: Map<String, String> = mapOf(
        "TODAY" to Projects.scheduleGroupsToday,
        "TOMORROW" to Projects.scheduleGroupsTomorrow,
        "LATER" to Projects.scheduleGroupsLater,
        "PAUSED" to Projects.scheduleGroupsPaused,
    )
    val weekdays: Map<String, String> = mapOf(
        "MON" to Projects.scheduleWeekdaysMon,
        "TUE" to Projects.scheduleWeekdaysTue,
        "WED" to Projects.scheduleWeekdaysWed,
        "THU" to Projects.scheduleWeekdaysThu,
        "FRI" to Projects.scheduleWeekdaysFri,
        "SAT" to Projects.scheduleWeekdaysSat,
        "SUN" to Projects.scheduleWeekdaysSun,
    )
    val weekdaysPlural: Map<String, String> = mapOf(
        "MON" to Projects.scheduleWeekdaysPluralMon,
        "TUE" to Projects.scheduleWeekdaysPluralTue,
        "WED" to Projects.scheduleWeekdaysPluralWed,
        "THU" to Projects.scheduleWeekdaysPluralThu,
        "FRI" to Projects.scheduleWeekdaysPluralFri,
        "SAT" to Projects.scheduleWeekdaysPluralSat,
        "SUN" to Projects.scheduleWeekdaysPluralSun,
    )
    val weekdaysShort: Map<String, String> = mapOf(
        "MON" to Projects.scheduleWeekdaysShortMon,
        "TUE" to Projects.scheduleWeekdaysShortTue,
        "WED" to Projects.scheduleWeekdaysShortWed,
        "THU" to Projects.scheduleWeekdaysShortThu,
        "FRI" to Projects.scheduleWeekdaysShortFri,
        "SAT" to Projects.scheduleWeekdaysShortSat,
        "SUN" to Projects.scheduleWeekdaysShortSun,
    )
    val months: List<String> = listOf(Projects.scheduleMonths1, Projects.scheduleMonths2, Projects.scheduleMonths3, Projects.scheduleMonths4, Projects.scheduleMonths5, Projects.scheduleMonths6, Projects.scheduleMonths7, Projects.scheduleMonths8, Projects.scheduleMonths9, Projects.scheduleMonths10, Projects.scheduleMonths11, Projects.scheduleMonths12)
    object Dates {
        const val dayWithWeekday = Projects.scheduleDatesDayWithWeekday
        const val day = Projects.scheduleDatesDay
        const val today = Projects.scheduleDatesToday
        const val tomorrow = Projects.scheduleDatesTomorrow
        const val todayLower = Projects.scheduleDatesTodayLower
        const val tomorrowLower = Projects.scheduleDatesTomorrowLower
        const val yesterday = Projects.scheduleDatesYesterday
        const val yesterdayLower = Projects.scheduleDatesYesterdayLower
        const val at = Projects.scheduleDatesAt
        const val dateAt = Projects.scheduleDatesDateAt
    }
    object Rules {
        const val shortDaily = Projects.scheduleRulesShortDaily
        const val shortWeekday = Projects.scheduleRulesShortWeekday
        const val shortWeekdays = Projects.scheduleRulesShortWeekdays
        const val shortDays = Projects.scheduleRulesShortDays
        const val shortOnce = Projects.scheduleRulesShortOnce
        const val longDaily = Projects.scheduleRulesLongDaily
        const val longWeekday = Projects.scheduleRulesLongWeekday
        const val longWeekdays = Projects.scheduleRulesLongWeekdays
        const val longDays = Projects.scheduleRulesLongDays
        const val longOnce = Projects.scheduleRulesLongOnce
        const val daysSeparator = Projects.scheduleRulesDaysSeparator
    }
    const val sentences = Projects.scheduleSentences
    val access: Map<String, ScheduleAccessCopy> = mapOf(
        "CHECK_ONLY" to ScheduleAccessCopy(Projects.scheduleAccessCheckOnlyLabel, Projects.scheduleAccessCheckOnlyDetail, Projects.scheduleAccessCheckOnlyBrief),
        "OPEN_PR" to ScheduleAccessCopy(Projects.scheduleAccessOpenPrLabel, Projects.scheduleAccessOpenPrDetail, Projects.scheduleAccessOpenPrBrief),
        "LAND" to ScheduleAccessCopy(Projects.scheduleAccessLandLabel, Projects.scheduleAccessLandDetail, Projects.scheduleAccessLandBrief),
    )
    object Landing {
        const val landed = Projects.scheduleLandingLanded
        const val failed = Projects.scheduleLandingFailed
    }
    object Costs {
        const val upTo = Projects.scheduleCostsUpTo
        const val runsOnly = Projects.scheduleCostsRunsOnly
        const val runs = Projects.scheduleCostsRuns
        const val allowed = Projects.scheduleCostsAllowed
    }
    object Row {
        const val runningFor = Projects.scheduleRowRunningFor
        const val pausedOn = Projects.scheduleRowPausedOn
        const val draft = Projects.scheduleRowDraft
        const val notified = Projects.scheduleRowNotified
        const val notNotified = Projects.scheduleRowNotNotified
        const val runningShort = Projects.scheduleRowRunningShort
        const val draftShort = Projects.scheduleRowDraftShort
        const val lastRun = Projects.scheduleRowLastRun
        const val inPlaceOf = Projects.scheduleRowInPlaceOf
        const val inPlaceOfShort = Projects.scheduleRowInPlaceOfShort
        const val ranEarly = Projects.scheduleRowRanEarly
        const val extraRun = Projects.scheduleRowExtraRun
        const val waitingBehind = Projects.scheduleRowWaitingBehind
    }
    object Tags {
        const val failedInARow = Projects.scheduleTagsFailedInARow
        const val held = Projects.scheduleTagsHeld
        const val failed = Projects.scheduleTagsFailed
        const val known = Projects.scheduleTagsKnown
        const val new = Projects.scheduleTagsNew
        const val waiting = Projects.scheduleTagsWaiting
    }
    val runStates: Map<String, String> = mapOf(
        "QUEUED" to Projects.scheduleRunStatesQueued,
        "RUNNING" to Projects.scheduleRunStatesRunning,
        "AWAITING_APPROVAL" to Projects.scheduleRunStatesAwaitingApproval,
        "NO_CHANGE" to Projects.scheduleRunStatesNoChange,
        "CHANGED" to Projects.scheduleRunStatesChanged,
        "FAILED" to Projects.scheduleRunStatesFailed,
        "SKIPPED" to Projects.scheduleRunStatesSkipped,
        "MISSED" to Projects.scheduleRunStatesMissed,
        "HELD" to Projects.scheduleRunStatesHeld,
        "CANCELLED" to Projects.scheduleRunStatesCancelled,
    )
    val failureReasons: Map<String, String> = mapOf(
        "RUNNER_UNAVAILABLE" to Projects.scheduleFailureReasonsRunnerUnavailable,
        "RUNNER_FULL" to Projects.scheduleFailureReasonsRunnerFull,
        "QUOTA" to Projects.scheduleFailureReasonsQuota,
        "ENGINE_CRASHED_BEFORE_START" to Projects.scheduleFailureReasonsEngineCrashedBeforeStart,
        "REPORTED_FAILED" to Projects.scheduleFailureReasonsReportedFailed,
        "NO_REPORT" to Projects.scheduleFailureReasonsNoReport,
        "ENGINE_CRASHED" to Projects.scheduleFailureReasonsEngineCrashed,
        "APPROVAL_TIMEOUT" to Projects.scheduleFailureReasonsApprovalTimeout,
        "RUN_LIMIT" to Projects.scheduleFailureReasonsRunLimit,
        "CANCELLED_BY_OWNER" to Projects.scheduleFailureReasonsCancelledByOwner,
        "OVER_BUDGET" to Projects.scheduleFailureReasonsOverBudget,
        "LANDING_FAILED" to Projects.scheduleFailureReasonsLandingFailed,
        "RAN_EARLY" to Projects.scheduleFailureReasonsRanEarly,
    )
    val runReasonTexts: Map<String, String> = mapOf(
        "OVER_BUDGET" to Projects.scheduleRunReasonTextsOverBudget,
        "RAN_EARLY" to Projects.scheduleRunReasonTextsRanEarly,
    )
    val failureReasonsWithSummary: Map<String, String> = mapOf(
        "REPORTED_FAILED" to Projects.scheduleFailureReasonsWithSummaryReportedFailed,
        "LANDING_FAILED" to Projects.scheduleFailureReasonsWithSummaryLandingFailed,
    )
    val heldReasons: Map<String, ScheduleHeldCopy> = mapOf(
        "WORKSPACE_NOT_OWNED" to ScheduleHeldCopy(Projects.scheduleHeldReasonsWorkspaceNotOwnedClause, Projects.scheduleHeldReasonsWorkspaceNotOwnedUntil, unnamed = Projects.scheduleHeldReasonsWorkspaceNotOwnedUnnamed),
        "WORKSPACE_DELETED" to ScheduleHeldCopy(Projects.scheduleHeldReasonsWorkspaceDeletedClause, Projects.scheduleHeldReasonsWorkspaceDeletedUntil, unnamed = Projects.scheduleHeldReasonsWorkspaceDeletedUnnamed),
        "WORKSPACE_DISABLED" to ScheduleHeldCopy(Projects.scheduleHeldReasonsWorkspaceDisabledClause, Projects.scheduleHeldReasonsWorkspaceDisabledUntil, unnamed = Projects.scheduleHeldReasonsWorkspaceDisabledUnnamed),
        "AGENT_MISSING" to ScheduleHeldCopy(Projects.scheduleHeldReasonsAgentMissingClause, Projects.scheduleHeldReasonsAgentMissingUntil, unnamed = Projects.scheduleHeldReasonsAgentMissingUnnamed, inWorkspace = Projects.scheduleHeldReasonsAgentMissingInWorkspace),
        "AGENT_DISABLED" to ScheduleHeldCopy(Projects.scheduleHeldReasonsAgentDisabledClause, Projects.scheduleHeldReasonsAgentDisabledUntil, unnamed = Projects.scheduleHeldReasonsAgentDisabledUnnamed, inWorkspace = Projects.scheduleHeldReasonsAgentDisabledInWorkspace),
        "OUTSIDE_ENVELOPE" to ScheduleHeldCopy(Projects.scheduleHeldReasonsOutsideEnvelopeClause, Projects.scheduleHeldReasonsOutsideEnvelopeUntil),
        "ACCESS_NOT_ENFORCEABLE" to ScheduleHeldCopy(Projects.scheduleHeldReasonsAccessNotEnforceableClause, Projects.scheduleHeldReasonsAccessNotEnforceableUntil),
        "MODE_WIDER_THAN_ACCOUNT_DEFAULT" to ScheduleHeldCopy(Projects.scheduleHeldReasonsModeWiderThanAccountDefaultClause, Projects.scheduleHeldReasonsModeWiderThanAccountDefaultUntil),
        "NO_REPOSITORY" to ScheduleHeldCopy(Projects.scheduleHeldReasonsNoRepositoryClause, Projects.scheduleHeldReasonsNoRepositoryUntil, unnamed = Projects.scheduleHeldReasonsNoRepositoryUnnamed),
        "SESSION_REFUSED" to ScheduleHeldCopy(Projects.scheduleHeldReasonsSessionRefusedClause, Projects.scheduleHeldReasonsSessionRefusedUntil),
        "WORKTREE_DISABLED" to ScheduleHeldCopy(Projects.scheduleHeldReasonsWorktreeDisabledClause, Projects.scheduleHeldReasonsWorktreeDisabledUntil, unnamed = Projects.scheduleHeldReasonsWorktreeDisabledUnnamed),
    )
    val heldShort: Map<String, String> = mapOf(
        "WORKSPACE_NOT_OWNED" to Projects.scheduleHeldShortWorkspaceNotOwned,
        "WORKSPACE_DELETED" to Projects.scheduleHeldShortWorkspaceDeleted,
        "WORKSPACE_DISABLED" to Projects.scheduleHeldShortWorkspaceDisabled,
        "AGENT_MISSING" to Projects.scheduleHeldShortAgentMissing,
        "AGENT_DISABLED" to Projects.scheduleHeldShortAgentDisabled,
        "OUTSIDE_ENVELOPE" to Projects.scheduleHeldShortOutsideEnvelope,
        "ACCESS_NOT_ENFORCEABLE" to Projects.scheduleHeldShortAccessNotEnforceable,
        "MODE_WIDER_THAN_ACCOUNT_DEFAULT" to Projects.scheduleHeldShortModeWiderThanAccountDefault,
        "NO_REPOSITORY" to Projects.scheduleHeldShortNoRepository,
        "SESSION_REFUSED" to Projects.scheduleHeldShortSessionRefused,
        "WORKTREE_DISABLED" to Projects.scheduleHeldShortWorktreeDisabled,
    )
    val endedReasons: Map<String, String> = mapOf(
        "DELETED" to Projects.scheduleEndedReasonsDeleted,
        "END_REACHED" to Projects.scheduleEndedReasonsEndReached,
        "GOAL_REACHED" to Projects.scheduleEndedReasonsGoalReached,
    )
    object Inspector {
        const val nextRun = Projects.scheduleInspectorNextRun
        const val last = Projects.scheduleInspectorLast
        const val whatItDoes = Projects.scheduleInspectorWhatItDoes
        const val whatWasAsked = Projects.scheduleInspectorWhatWasAsked
        const val yourWordsIn = Projects.scheduleInspectorYourWordsIn
        const val notesForNextRun = Projects.scheduleInspectorNotesForNextRun
        const val leftByRunOf = Projects.scheduleInspectorLeftByRunOf
        const val thisMonth = Projects.scheduleInspectorThisMonth
        const val usage = Projects.scheduleInspectorUsage
        const val history = Projects.scheduleInspectorHistory
        const val session = Projects.scheduleInspectorSession
        const val late = Projects.scheduleInspectorLate
        const val draftMeta = Projects.scheduleInspectorDraftMeta
        const val openRun = Projects.scheduleInspectorOpenRun
    }
    object RunPane {
        const val schedule = Projects.scheduleRunPaneSchedule
        const val phoneSchedule = Projects.scheduleRunPanePhoneSchedule
        const val openSession = Projects.scheduleRunPaneOpenSession
        const val took = Projects.scheduleRunPaneTook
        const val placeholder = Projects.scheduleRunPanePlaceholder
        const val sessionGone = Projects.scheduleRunPaneSessionGone
        const val ended = Projects.scheduleRunPaneEnded
    }
    object NotStarted {
        const val state = Projects.scheduleNotStartedState
        const val waiting = Projects.scheduleNotStartedWaiting
        const val next = Projects.scheduleNotStartedNext
        const val noNext = Projects.scheduleNotStartedNoNext
        const val waitingFor = Projects.scheduleNotStartedWaitingFor
        const val paused = Projects.scheduleNotStartedPaused
        const val held = Projects.scheduleNotStartedHeld
        const val skipped = Projects.scheduleNotStartedSkipped
        const val notes = Projects.scheduleNotStartedNotes
        const val last = Projects.scheduleNotStartedLast
        const val reading = Projects.scheduleNotStartedReading
        const val checked = Projects.scheduleNotStartedChecked
        const val leftMinutes = Projects.scheduleNotStartedLeftMinutes
        const val leftHours = Projects.scheduleNotStartedLeftHours
        const val leftWholeHours = Projects.scheduleNotStartedLeftWholeHours
        const val leftDays = Projects.scheduleNotStartedLeftDays
    }
    object Actions {
        const val runNow = Projects.scheduleActionsRunNow
        const val pause = Projects.scheduleActionsPause
        const val resume = Projects.scheduleActionsResume
        const val change = Projects.scheduleActionsChange
        const val rename = Projects.scheduleActionsRename
        const val delete = Common.delete
        const val undo = Common.undo
        const val open = Projects.scheduleActionsOpen
        const val create = Projects.scheduleActionsCreate
        const val notNow = Projects.scheduleActionsNotNow
        const val openConversation = Projects.scheduleActionsOpenConversation
        const val allow = Projects.scheduleActionsAllow
        const val openRun = Projects.scheduleActionsOpenRun
        const val pauseSchedule = Projects.scheduleActionsPauseSchedule
        const val openSchedule = Projects.scheduleActionsOpenSchedule
        const val openAgentSettings = Projects.scheduleActionsOpenAgentSettings
        const val alwaysAllow = Projects.scheduleActionsAlwaysAllow
        const val allowOnce = Projects.scheduleActionsAllowOnce
        const val deny = Projects.scheduleActionsDeny
        const val stop = Projects.scheduleActionsStop
        const val openLastRun = Projects.scheduleActionsOpenLastRun
    }
    object DeleteConfirm {
        const val title = Projects.scheduleDeleteConfirmTitle
        const val body = Projects.scheduleDeleteConfirmBody
        const val confirm = Common.delete
        const val cancel = Common.cancel
    }
    object RenameAlert {
        const val title = Projects.scheduleRenameAlertTitle
        const val body = Projects.scheduleRenameAlertBody
        const val cancel = Common.cancel
        const val save = Common.save
    }
    object StopConfirm {
        const val title = Projects.scheduleStopConfirmTitle
        const val body = Projects.scheduleStopConfirmBody
        const val confirm = Projects.scheduleStopConfirmConfirm
        const val cancel = Common.cancel
    }
    val keep: Map<String, String> = mapOf(
        "ACCESS_LEVEL" to Projects.scheduleKeepAccessLevel,
        "RUNS_PER_WEEK" to Projects.scheduleKeepRunsPerWeek,
        "WORKSPACE" to Projects.scheduleKeepWorkspace,
        "other" to Projects.scheduleKeepOther,
    )
    object Every {
        const val minutes = Projects.scheduleEveryMinutes
        const val hour = Projects.scheduleEveryHour
        const val hours = Projects.scheduleEveryHours
        const val window = Projects.scheduleEveryWindow
        const val from = Projects.scheduleEveryFrom
        const val days = Projects.scheduleEveryDays
        const val workweek = Projects.scheduleEveryWorkweek
        const val weekend = Projects.scheduleEveryWeekend
    }
    object End {
        const val until = Projects.scheduleEndUntil
        const val today = Projects.scheduleEndToday
        const val tomorrow = Projects.scheduleEndTomorrow
        const val runsLeft = Projects.scheduleEndRunsLeft
        const val missed = Projects.scheduleEndMissed
        const val missedDated = Projects.scheduleEndMissedDated
        const val endLabel = Projects.scheduleEndEndLabel
        const val extend = Projects.scheduleEndExtend
        const val remove = Projects.scheduleEndRemove
        const val extendAsk = Projects.scheduleEndExtendAsk
        const val removeAsk = Projects.scheduleEndRemoveAsk
    }
    object History {
        val who: Map<String, String> = mapOf(
            "USER" to Projects.scheduleHistoryWhoUser,
            "SESSION" to Projects.scheduleHistoryWhoSession,
            "RUN" to Projects.scheduleHistoryWhoRun,
            "ALLOWED" to Projects.scheduleHistoryWhoAllowed,
        )
        /** In a team, of a member other than the reader: a card's Allow names them; a change by hand keeps nobody. */
        val whoMember: Map<String, String> = mapOf(
            "USER" to Projects.scheduleHistoryWhoMember,
            "ALLOWED" to Projects.scheduleHistoryWhoAllowedByMember,
        )
        val fields: Map<String, String> = mapOf(
            "title" to Projects.scheduleHistoryFieldsTitle,
            "prompt" to Projects.scheduleHistoryFieldsPrompt,
            "readBack" to Projects.scheduleHistoryFieldsReadBack,
            "intent" to Projects.scheduleHistoryFieldsIntent,
            "rule" to Projects.scheduleHistoryFieldsRule,
            "timezone" to Projects.scheduleHistoryFieldsTimezone,
            "endAt" to Projects.scheduleHistoryFieldsEndAt,
            "maxRuns" to Projects.scheduleHistoryFieldsMaxRuns,
            "accessLevel" to Projects.scheduleHistoryFieldsAccessLevel,
            "workspaceId" to Projects.scheduleHistoryFieldsWorkspaceId,
        )
        const val change = Projects.scheduleHistoryChange
        const val changeTo = Projects.scheduleHistoryChangeTo
        const val changeText = Projects.scheduleHistoryChangeText
        const val ruleChange = Projects.scheduleHistoryRuleChange
        const val created = Projects.scheduleHistoryCreated
        const val paused = Projects.scheduleHistoryPaused
        const val resumed = Projects.scheduleHistoryResumed
        const val ended = Projects.scheduleHistoryEnded
        const val renamed = Projects.scheduleHistoryRenamed
        const val noEnd = Projects.scheduleHistoryNoEnd
    }
    object ChangeConversation {
        const val title = Projects.scheduleChangeConversationTitle
        const val lead = Projects.scheduleChangeConversationLead
        const val does = Projects.scheduleChangeConversationDoes
        const val `when` = Projects.scheduleChangeConversationWhen
        const val runsIn = Projects.scheduleChangeConversationRunsIn
        const val may = Projects.scheduleChangeConversationMay
        const val costs = Projects.scheduleChangeConversationCosts
        const val tail = Projects.scheduleChangeConversationTail
        const val placeholder = Projects.scheduleChangeConversationPlaceholder
        const val openSchedule = Projects.scheduleChangeConversationOpenSchedule
        const val openInScheduled = Projects.scheduleChangeConversationOpenInScheduled
        const val conversation = Projects.scheduleChangeConversationConversation
    }
    object Record {
        const val changed = Projects.scheduleRecordChanged
        const val ended = Projects.scheduleRecordEnded
        const val byThisRun = Projects.scheduleRecordByThisRun
        const val byYou = Projects.scheduleRecordByYou
        const val byMember = Projects.scheduleRecordByMember
        const val byASession = Projects.scheduleRecordByASession
    }
    object CreateCard {
        const val title = Projects.scheduleCreateCardTitle
        const val `when` = Projects.scheduleCreateCardWhen
        const val runsIn = Projects.scheduleCreateCardRunsIn
        const val may = Projects.scheduleCreateCardMay
        const val costs = Projects.scheduleCreateCardCosts
        const val today = Projects.scheduleCreateCardToday
        const val firstRun = Projects.scheduleCreateCardFirstRun
        const val firstRunInline = Projects.scheduleCreateCardFirstRunInline
        const val runsInEngine = Projects.scheduleCreateCardRunsInEngine
        const val zoneFromDevice = Projects.scheduleCreateCardZoneFromDevice
        const val notice = Projects.scheduleCreateCardNotice
        const val noticeAbout = Projects.scheduleCreateCardNoticeAbout
    }
    object EnvelopeCard {
        const val landTitle = Projects.scheduleEnvelopeCardLandTitle
        val titles: Map<String, String> = mapOf(
            "ACCESS_LEVEL" to Projects.scheduleEnvelopeCardTitlesAccessLevel,
            "RUNS_PER_WEEK" to Projects.scheduleEnvelopeCardTitlesRunsPerWeek,
            "WORKSPACE" to Projects.scheduleEnvelopeCardTitlesWorkspace,
            "PROBE_COMMAND" to Projects.scheduleEnvelopeCardTitlesProbeCommand,
        )
        const val now = Projects.scheduleEnvelopeCardNow
        const val asked = Projects.scheduleEnvelopeCardAsked
        const val accessSide = Projects.scheduleEnvelopeCardAccessSide
        const val appliesFromNextRun = Projects.scheduleEnvelopeCardAppliesFromNextRun
        const val checkedEachRun = Projects.scheduleEnvelopeCardCheckedEachRun
    }
    object SessionPreview {
        const val create = Projects.scheduleSessionPreviewCreate
        const val envelope = Projects.scheduleSessionPreviewEnvelope
    }
    object Waiting {
        const val title = Projects.scheduleWaitingTitle
        const val kindsSchedule = Projects.scheduleWaitingKindsSchedule
        const val kindsRun = Projects.scheduleWaitingKindsRun
        const val failedTitle = Projects.scheduleWaitingFailedTitle
        const val failedTitleInARow = Projects.scheduleWaitingFailedTitleInARow
        const val failedBody = Projects.scheduleWaitingFailedBody
        const val heldTitle = Projects.scheduleWaitingHeldTitle
        const val heldBody = Projects.scheduleWaitingHeldBody
        const val approvalTitle = Projects.scheduleWaitingApprovalTitle
        const val approvalBody = Projects.scheduleWaitingApprovalBody
        const val approvalAlwaysAllow = Projects.scheduleWaitingApprovalAlwaysAllow
        const val widenBody = Projects.scheduleWaitingWidenBody
    }
    object Push {
        const val failedBody = Projects.schedulePushFailedBody
        const val goalReachedTitle = Projects.schedulePushGoalReachedTitle
        const val reportedLateTitle = Projects.schedulePushReportedLateTitle
        const val stoppedAsPlanned = Projects.schedulePushStoppedAsPlanned
    }
    object Empty {
        const val lead = Projects.scheduleEmptyLead
        val examples: List<String> = listOf(Projects.scheduleEmptyExamples1, Projects.scheduleEmptyExamples2, Projects.scheduleEmptyExamples3)
    }
    object QuickAdd {
        const val placeholder = Projects.scheduleQuickAddPlaceholder
        const val hint = Projects.scheduleQuickAddHint
    }
    object RunSession {
        const val crumb = Projects.scheduleRunSessionCrumb
        const val runOf = Projects.scheduleRunSessionRunOf
        const val strip = Projects.scheduleRunSessionStrip
        const val reported = Projects.scheduleRunSessionReported
        const val agent = Projects.scheduleRunSessionAgent
        const val duration = Projects.scheduleRunSessionDuration
    }

    /** Every key above under its contract path (`group.key`, arrays by index): what the parity test reads. */
    val contract: Map<String, String> by lazy {
        mapOf(
        "nav.scheduled" to Nav.scheduled,
        "page.title" to Page.title,
        "page.allWorkspaces" to Page.allWorkspaces,
        "page.earlierDays" to Page.earlierDays,
        "page.loadingEarlier" to Page.loadingEarlier,
        "page.noEarlier" to Page.noEarlier,
        "page.earlierFailed" to Page.earlierFailed,
        "page.dayRuns.one" to Page.dayRunsOne,
        "page.dayRuns.other" to Page.dayRunsOther,
        "page.dayFailed" to Page.dayFailed,
        "page.noRunsOn" to Page.noRunsOn,
        "page.noRunsBetween" to Page.noRunsBetween,
        "page.showingDay" to Page.showingDay,
        "page.backToToday" to Page.backToToday,
        "groups.TODAY" to groups.getValue("TODAY"),
        "groups.TOMORROW" to groups.getValue("TOMORROW"),
        "groups.LATER" to groups.getValue("LATER"),
        "groups.PAUSED" to groups.getValue("PAUSED"),
        "weekdays.MON" to weekdays.getValue("MON"),
        "weekdays.TUE" to weekdays.getValue("TUE"),
        "weekdays.WED" to weekdays.getValue("WED"),
        "weekdays.THU" to weekdays.getValue("THU"),
        "weekdays.FRI" to weekdays.getValue("FRI"),
        "weekdays.SAT" to weekdays.getValue("SAT"),
        "weekdays.SUN" to weekdays.getValue("SUN"),
        "weekdaysPlural.MON" to weekdaysPlural.getValue("MON"),
        "weekdaysPlural.TUE" to weekdaysPlural.getValue("TUE"),
        "weekdaysPlural.WED" to weekdaysPlural.getValue("WED"),
        "weekdaysPlural.THU" to weekdaysPlural.getValue("THU"),
        "weekdaysPlural.FRI" to weekdaysPlural.getValue("FRI"),
        "weekdaysPlural.SAT" to weekdaysPlural.getValue("SAT"),
        "weekdaysPlural.SUN" to weekdaysPlural.getValue("SUN"),
        "weekdaysShort.MON" to weekdaysShort.getValue("MON"),
        "weekdaysShort.TUE" to weekdaysShort.getValue("TUE"),
        "weekdaysShort.WED" to weekdaysShort.getValue("WED"),
        "weekdaysShort.THU" to weekdaysShort.getValue("THU"),
        "weekdaysShort.FRI" to weekdaysShort.getValue("FRI"),
        "weekdaysShort.SAT" to weekdaysShort.getValue("SAT"),
        "weekdaysShort.SUN" to weekdaysShort.getValue("SUN"),
        "months.0" to months[0],
        "months.1" to months[1],
        "months.2" to months[2],
        "months.3" to months[3],
        "months.4" to months[4],
        "months.5" to months[5],
        "months.6" to months[6],
        "months.7" to months[7],
        "months.8" to months[8],
        "months.9" to months[9],
        "months.10" to months[10],
        "months.11" to months[11],
        "dates.dayWithWeekday" to Dates.dayWithWeekday,
        "dates.day" to Dates.day,
        "dates.today" to Dates.today,
        "dates.tomorrow" to Dates.tomorrow,
        "dates.todayLower" to Dates.todayLower,
        "dates.tomorrowLower" to Dates.tomorrowLower,
        "dates.yesterday" to Dates.yesterday,
        "dates.yesterdayLower" to Dates.yesterdayLower,
        "dates.at" to Dates.at,
        "dates.dateAt" to Dates.dateAt,
        "rules.short.daily" to Rules.shortDaily,
        "rules.short.weekday" to Rules.shortWeekday,
        "rules.short.weekdays" to Rules.shortWeekdays,
        "rules.short.days" to Rules.shortDays,
        "rules.short.once" to Rules.shortOnce,
        "rules.long.daily" to Rules.longDaily,
        "rules.long.weekday" to Rules.longWeekday,
        "rules.long.weekdays" to Rules.longWeekdays,
        "rules.long.days" to Rules.longDays,
        "rules.long.once" to Rules.longOnce,
        "rules.daysSeparator" to Rules.daysSeparator,
        "sentences" to sentences,
        "access.CHECK_ONLY.label" to access.getValue("CHECK_ONLY").label,
        "access.CHECK_ONLY.detail" to access.getValue("CHECK_ONLY").detail,
        "access.CHECK_ONLY.brief" to access.getValue("CHECK_ONLY").brief,
        "access.OPEN_PR.label" to access.getValue("OPEN_PR").label,
        "access.OPEN_PR.detail" to access.getValue("OPEN_PR").detail,
        "access.OPEN_PR.brief" to access.getValue("OPEN_PR").brief,
        "access.LAND.label" to access.getValue("LAND").label,
        "access.LAND.detail" to access.getValue("LAND").detail,
        "access.LAND.brief" to access.getValue("LAND").brief,
        "landing.landed" to Landing.landed,
        "landing.failed" to Landing.failed,
        "costs.upTo" to Costs.upTo,
        "costs.runsOnly" to Costs.runsOnly,
        "costs.runs" to Costs.runs,
        "costs.allowed" to Costs.allowed,
        "row.runningFor" to Row.runningFor,
        "row.pausedOn" to Row.pausedOn,
        "row.draft" to Row.draft,
        "row.notified" to Row.notified,
        "row.notNotified" to Row.notNotified,
        "row.runningShort" to Row.runningShort,
        "row.draftShort" to Row.draftShort,
        "row.lastRun" to Row.lastRun,
        "row.inPlaceOf" to Row.inPlaceOf,
        "row.inPlaceOfShort" to Row.inPlaceOfShort,
        "row.ranEarly" to Row.ranEarly,
        "row.extraRun" to Row.extraRun,
        "row.waitingBehind" to Row.waitingBehind,
        "tags.failedInARow" to Tags.failedInARow,
        "tags.held" to Tags.held,
        "tags.failed" to Tags.failed,
        "tags.known" to Tags.known,
        "tags.new" to Tags.new,
        "tags.waiting" to Tags.waiting,
        "runStates.QUEUED" to runStates.getValue("QUEUED"),
        "runStates.RUNNING" to runStates.getValue("RUNNING"),
        "runStates.AWAITING_APPROVAL" to runStates.getValue("AWAITING_APPROVAL"),
        "runStates.NO_CHANGE" to runStates.getValue("NO_CHANGE"),
        "runStates.CHANGED" to runStates.getValue("CHANGED"),
        "runStates.FAILED" to runStates.getValue("FAILED"),
        "runStates.SKIPPED" to runStates.getValue("SKIPPED"),
        "runStates.MISSED" to runStates.getValue("MISSED"),
        "runStates.HELD" to runStates.getValue("HELD"),
        "runStates.CANCELLED" to runStates.getValue("CANCELLED"),
        "failureReasons.RUNNER_UNAVAILABLE" to failureReasons.getValue("RUNNER_UNAVAILABLE"),
        "failureReasons.RUNNER_FULL" to failureReasons.getValue("RUNNER_FULL"),
        "failureReasons.QUOTA" to failureReasons.getValue("QUOTA"),
        "failureReasons.ENGINE_CRASHED_BEFORE_START" to failureReasons.getValue("ENGINE_CRASHED_BEFORE_START"),
        "failureReasons.REPORTED_FAILED" to failureReasons.getValue("REPORTED_FAILED"),
        "failureReasons.NO_REPORT" to failureReasons.getValue("NO_REPORT"),
        "failureReasons.ENGINE_CRASHED" to failureReasons.getValue("ENGINE_CRASHED"),
        "failureReasons.APPROVAL_TIMEOUT" to failureReasons.getValue("APPROVAL_TIMEOUT"),
        "failureReasons.RUN_LIMIT" to failureReasons.getValue("RUN_LIMIT"),
        "failureReasons.CANCELLED_BY_OWNER" to failureReasons.getValue("CANCELLED_BY_OWNER"),
        "failureReasons.OVER_BUDGET" to failureReasons.getValue("OVER_BUDGET"),
        "failureReasons.LANDING_FAILED" to failureReasons.getValue("LANDING_FAILED"),
        "failureReasons.RAN_EARLY" to failureReasons.getValue("RAN_EARLY"),
        "runReasonTexts.OVER_BUDGET" to runReasonTexts.getValue("OVER_BUDGET"),
        "runReasonTexts.RAN_EARLY" to runReasonTexts.getValue("RAN_EARLY"),
        "failureReasonsWithSummary.REPORTED_FAILED" to failureReasonsWithSummary.getValue("REPORTED_FAILED"),
        "failureReasonsWithSummary.LANDING_FAILED" to failureReasonsWithSummary.getValue("LANDING_FAILED"),
        "heldReasons.WORKSPACE_NOT_OWNED.clause" to heldReasons.getValue("WORKSPACE_NOT_OWNED").clause,
        "heldReasons.WORKSPACE_NOT_OWNED.unnamed" to heldReasons.getValue("WORKSPACE_NOT_OWNED").unnamed!!,
        "heldReasons.WORKSPACE_NOT_OWNED.until" to heldReasons.getValue("WORKSPACE_NOT_OWNED").until,
        "heldReasons.WORKSPACE_DELETED.clause" to heldReasons.getValue("WORKSPACE_DELETED").clause,
        "heldReasons.WORKSPACE_DELETED.unnamed" to heldReasons.getValue("WORKSPACE_DELETED").unnamed!!,
        "heldReasons.WORKSPACE_DELETED.until" to heldReasons.getValue("WORKSPACE_DELETED").until,
        "heldReasons.WORKSPACE_DISABLED.clause" to heldReasons.getValue("WORKSPACE_DISABLED").clause,
        "heldReasons.WORKSPACE_DISABLED.unnamed" to heldReasons.getValue("WORKSPACE_DISABLED").unnamed!!,
        "heldReasons.WORKSPACE_DISABLED.until" to heldReasons.getValue("WORKSPACE_DISABLED").until,
        "heldReasons.AGENT_MISSING.clause" to heldReasons.getValue("AGENT_MISSING").clause,
        "heldReasons.AGENT_MISSING.unnamed" to heldReasons.getValue("AGENT_MISSING").unnamed!!,
        "heldReasons.AGENT_MISSING.inWorkspace" to heldReasons.getValue("AGENT_MISSING").inWorkspace!!,
        "heldReasons.AGENT_MISSING.until" to heldReasons.getValue("AGENT_MISSING").until,
        "heldReasons.AGENT_DISABLED.clause" to heldReasons.getValue("AGENT_DISABLED").clause,
        "heldReasons.AGENT_DISABLED.unnamed" to heldReasons.getValue("AGENT_DISABLED").unnamed!!,
        "heldReasons.AGENT_DISABLED.inWorkspace" to heldReasons.getValue("AGENT_DISABLED").inWorkspace!!,
        "heldReasons.AGENT_DISABLED.until" to heldReasons.getValue("AGENT_DISABLED").until,
        "heldReasons.OUTSIDE_ENVELOPE.clause" to heldReasons.getValue("OUTSIDE_ENVELOPE").clause,
        "heldReasons.OUTSIDE_ENVELOPE.until" to heldReasons.getValue("OUTSIDE_ENVELOPE").until,
        "heldReasons.ACCESS_NOT_ENFORCEABLE.clause" to heldReasons.getValue("ACCESS_NOT_ENFORCEABLE").clause,
        "heldReasons.ACCESS_NOT_ENFORCEABLE.until" to heldReasons.getValue("ACCESS_NOT_ENFORCEABLE").until,
        "heldReasons.MODE_WIDER_THAN_ACCOUNT_DEFAULT.clause" to heldReasons.getValue("MODE_WIDER_THAN_ACCOUNT_DEFAULT").clause,
        "heldReasons.MODE_WIDER_THAN_ACCOUNT_DEFAULT.until" to heldReasons.getValue("MODE_WIDER_THAN_ACCOUNT_DEFAULT").until,
        "heldReasons.NO_REPOSITORY.clause" to heldReasons.getValue("NO_REPOSITORY").clause,
        "heldReasons.NO_REPOSITORY.unnamed" to heldReasons.getValue("NO_REPOSITORY").unnamed!!,
        "heldReasons.NO_REPOSITORY.until" to heldReasons.getValue("NO_REPOSITORY").until,
        "heldReasons.SESSION_REFUSED.clause" to heldReasons.getValue("SESSION_REFUSED").clause,
        "heldReasons.SESSION_REFUSED.until" to heldReasons.getValue("SESSION_REFUSED").until,
        "heldReasons.WORKTREE_DISABLED.clause" to heldReasons.getValue("WORKTREE_DISABLED").clause,
        "heldReasons.WORKTREE_DISABLED.unnamed" to heldReasons.getValue("WORKTREE_DISABLED").unnamed!!,
        "heldReasons.WORKTREE_DISABLED.until" to heldReasons.getValue("WORKTREE_DISABLED").until,
        "heldShort.WORKSPACE_NOT_OWNED" to heldShort.getValue("WORKSPACE_NOT_OWNED"),
        "heldShort.WORKSPACE_DELETED" to heldShort.getValue("WORKSPACE_DELETED"),
        "heldShort.WORKSPACE_DISABLED" to heldShort.getValue("WORKSPACE_DISABLED"),
        "heldShort.AGENT_MISSING" to heldShort.getValue("AGENT_MISSING"),
        "heldShort.AGENT_DISABLED" to heldShort.getValue("AGENT_DISABLED"),
        "heldShort.OUTSIDE_ENVELOPE" to heldShort.getValue("OUTSIDE_ENVELOPE"),
        "heldShort.ACCESS_NOT_ENFORCEABLE" to heldShort.getValue("ACCESS_NOT_ENFORCEABLE"),
        "heldShort.MODE_WIDER_THAN_ACCOUNT_DEFAULT" to heldShort.getValue("MODE_WIDER_THAN_ACCOUNT_DEFAULT"),
        "heldShort.NO_REPOSITORY" to heldShort.getValue("NO_REPOSITORY"),
        "heldShort.SESSION_REFUSED" to heldShort.getValue("SESSION_REFUSED"),
        "heldShort.WORKTREE_DISABLED" to heldShort.getValue("WORKTREE_DISABLED"),
        "endedReasons.DELETED" to endedReasons.getValue("DELETED"),
        "endedReasons.END_REACHED" to endedReasons.getValue("END_REACHED"),
        "endedReasons.GOAL_REACHED" to endedReasons.getValue("GOAL_REACHED"),
        "inspector.nextRun" to Inspector.nextRun,
        "inspector.last" to Inspector.last,
        "inspector.whatItDoes" to Inspector.whatItDoes,
        "inspector.whatWasAsked" to Inspector.whatWasAsked,
        "inspector.yourWordsIn" to Inspector.yourWordsIn,
        "inspector.notesForNextRun" to Inspector.notesForNextRun,
        "inspector.leftByRunOf" to Inspector.leftByRunOf,
        "inspector.thisMonth" to Inspector.thisMonth,
        "inspector.usage" to Inspector.usage,
        "inspector.history" to Inspector.history,
        "inspector.session" to Inspector.session,
        "inspector.late" to Inspector.late,
        "inspector.draftMeta" to Inspector.draftMeta,
        "inspector.openRun" to Inspector.openRun,
        "runPane.schedule" to RunPane.schedule,
        "runPane.phoneSchedule" to RunPane.phoneSchedule,
        "runPane.openSession" to RunPane.openSession,
        "runPane.took" to RunPane.took,
        "runPane.placeholder" to RunPane.placeholder,
        "runPane.sessionGone" to RunPane.sessionGone,
        "runPane.ended" to RunPane.ended,
        "notStarted.state" to NotStarted.state,
        "notStarted.waiting" to NotStarted.waiting,
        "notStarted.next" to NotStarted.next,
        "notStarted.noNext" to NotStarted.noNext,
        "notStarted.waitingFor" to NotStarted.waitingFor,
        "notStarted.paused" to NotStarted.paused,
        "notStarted.held" to NotStarted.held,
        "notStarted.skipped" to NotStarted.skipped,
        "notStarted.notes" to NotStarted.notes,
        "notStarted.last" to NotStarted.last,
        "notStarted.reading" to NotStarted.reading,
        "notStarted.checked" to NotStarted.checked,
        "notStarted.left.minutes" to NotStarted.leftMinutes,
        "notStarted.left.hours" to NotStarted.leftHours,
        "notStarted.left.wholeHours" to NotStarted.leftWholeHours,
        "notStarted.left.days" to NotStarted.leftDays,
        "actions.runNow" to Actions.runNow,
        "actions.pause" to Actions.pause,
        "actions.resume" to Actions.resume,
        "actions.change" to Actions.change,
        "actions.rename" to Actions.rename,
        "actions.delete" to Actions.delete,
        "actions.undo" to Actions.undo,
        "actions.open" to Actions.open,
        "actions.create" to Actions.create,
        "actions.notNow" to Actions.notNow,
        "actions.openConversation" to Actions.openConversation,
        "actions.allow" to Actions.allow,
        "actions.openRun" to Actions.openRun,
        "actions.pauseSchedule" to Actions.pauseSchedule,
        "actions.openSchedule" to Actions.openSchedule,
        "actions.openAgentSettings" to Actions.openAgentSettings,
        "actions.alwaysAllow" to Actions.alwaysAllow,
        "actions.allowOnce" to Actions.allowOnce,
        "actions.deny" to Actions.deny,
        "actions.stop" to Actions.stop,
        "actions.openLastRun" to Actions.openLastRun,
        "deleteConfirm.title" to DeleteConfirm.title,
        "deleteConfirm.body" to DeleteConfirm.body,
        "deleteConfirm.confirm" to DeleteConfirm.confirm,
        "deleteConfirm.cancel" to DeleteConfirm.cancel,
        "renameAlert.title" to RenameAlert.title,
        "renameAlert.body" to RenameAlert.body,
        "renameAlert.cancel" to RenameAlert.cancel,
        "renameAlert.save" to RenameAlert.save,
        "stopConfirm.title" to StopConfirm.title,
        "stopConfirm.body" to StopConfirm.body,
        "stopConfirm.confirm" to StopConfirm.confirm,
        "stopConfirm.cancel" to StopConfirm.cancel,
        "keep.ACCESS_LEVEL" to keep.getValue("ACCESS_LEVEL"),
        "keep.RUNS_PER_WEEK" to keep.getValue("RUNS_PER_WEEK"),
        "keep.WORKSPACE" to keep.getValue("WORKSPACE"),
        "keep.other" to keep.getValue("other"),
        "every.minutes" to Every.minutes,
        "every.hour" to Every.hour,
        "every.hours" to Every.hours,
        "every.window" to Every.window,
        "every.from" to Every.from,
        "every.days" to Every.days,
        "every.workweek" to Every.workweek,
        "every.weekend" to Every.weekend,
        "end.until" to End.until,
        "end.today" to End.today,
        "end.tomorrow" to End.tomorrow,
        "end.runsLeft" to End.runsLeft,
        "end.missed" to End.missed,
        "end.missedDated" to End.missedDated,
        "end.endLabel" to End.endLabel,
        "end.extend" to End.extend,
        "end.remove" to End.remove,
        "end.extendAsk" to End.extendAsk,
        "end.removeAsk" to End.removeAsk,
        "history.who.USER" to History.who.getValue("USER"),
        "history.who.SESSION" to History.who.getValue("SESSION"),
        "history.who.RUN" to History.who.getValue("RUN"),
        "history.who.ALLOWED" to History.who.getValue("ALLOWED"),
        "history.whoMember.USER" to History.whoMember.getValue("USER"),
        "history.whoMember.ALLOWED" to History.whoMember.getValue("ALLOWED"),
        "history.fields.title" to History.fields.getValue("title"),
        "history.fields.prompt" to History.fields.getValue("prompt"),
        "history.fields.readBack" to History.fields.getValue("readBack"),
        "history.fields.intent" to History.fields.getValue("intent"),
        "history.fields.rule" to History.fields.getValue("rule"),
        "history.fields.timezone" to History.fields.getValue("timezone"),
        "history.fields.endAt" to History.fields.getValue("endAt"),
        "history.fields.maxRuns" to History.fields.getValue("maxRuns"),
        "history.fields.accessLevel" to History.fields.getValue("accessLevel"),
        "history.fields.workspaceId" to History.fields.getValue("workspaceId"),
        "history.change" to History.change,
        "history.changeTo" to History.changeTo,
        "history.changeText" to History.changeText,
        "history.ruleChange" to History.ruleChange,
        "history.created" to History.created,
        "history.paused" to History.paused,
        "history.resumed" to History.resumed,
        "history.ended" to History.ended,
        "history.renamed" to History.renamed,
        "history.noEnd" to History.noEnd,
        "changeConversation.title" to ChangeConversation.title,
        "changeConversation.lead" to ChangeConversation.lead,
        "changeConversation.does" to ChangeConversation.does,
        "changeConversation.when" to ChangeConversation.`when`,
        "changeConversation.runsIn" to ChangeConversation.runsIn,
        "changeConversation.may" to ChangeConversation.may,
        "changeConversation.costs" to ChangeConversation.costs,
        "changeConversation.tail" to ChangeConversation.tail,
        "changeConversation.placeholder" to ChangeConversation.placeholder,
        "changeConversation.openSchedule" to ChangeConversation.openSchedule,
        "changeConversation.openInScheduled" to ChangeConversation.openInScheduled,
        "changeConversation.conversation" to ChangeConversation.conversation,
        "record.changed" to Record.changed,
        "record.ended" to Record.ended,
        "record.byThisRun" to Record.byThisRun,
        "record.byYou" to Record.byYou,
        "record.byMember" to Record.byMember,
        "record.byASession" to Record.byASession,
        "createCard.title" to CreateCard.title,
        "createCard.when" to CreateCard.`when`,
        "createCard.runsIn" to CreateCard.runsIn,
        "createCard.may" to CreateCard.may,
        "createCard.costs" to CreateCard.costs,
        "createCard.today" to CreateCard.today,
        "createCard.firstRun" to CreateCard.firstRun,
        "createCard.firstRunInline" to CreateCard.firstRunInline,
        "createCard.runsInEngine" to CreateCard.runsInEngine,
        "createCard.zoneFromDevice" to CreateCard.zoneFromDevice,
        "createCard.notice" to CreateCard.notice,
        "createCard.noticeAbout" to CreateCard.noticeAbout,
        "envelopeCard.landTitle" to EnvelopeCard.landTitle,
        "envelopeCard.titles.ACCESS_LEVEL" to EnvelopeCard.titles.getValue("ACCESS_LEVEL"),
        "envelopeCard.titles.RUNS_PER_WEEK" to EnvelopeCard.titles.getValue("RUNS_PER_WEEK"),
        "envelopeCard.titles.WORKSPACE" to EnvelopeCard.titles.getValue("WORKSPACE"),
        "envelopeCard.titles.PROBE_COMMAND" to EnvelopeCard.titles.getValue("PROBE_COMMAND"),
        "envelopeCard.now" to EnvelopeCard.now,
        "envelopeCard.asked" to EnvelopeCard.asked,
        "envelopeCard.accessSide" to EnvelopeCard.accessSide,
        "envelopeCard.appliesFromNextRun" to EnvelopeCard.appliesFromNextRun,
        "envelopeCard.checkedEachRun" to EnvelopeCard.checkedEachRun,
        "sessionPreview.create" to SessionPreview.create,
        "sessionPreview.envelope" to SessionPreview.envelope,
        "waiting.title" to Waiting.title,
        "waiting.kinds.schedule" to Waiting.kindsSchedule,
        "waiting.kinds.run" to Waiting.kindsRun,
        "waiting.failed.title" to Waiting.failedTitle,
        "waiting.failed.titleInARow" to Waiting.failedTitleInARow,
        "waiting.failed.body" to Waiting.failedBody,
        "waiting.held.title" to Waiting.heldTitle,
        "waiting.held.body" to Waiting.heldBody,
        "waiting.approval.title" to Waiting.approvalTitle,
        "waiting.approval.body" to Waiting.approvalBody,
        "waiting.approval.alwaysAllow" to Waiting.approvalAlwaysAllow,
        "waiting.widen.body" to Waiting.widenBody,
        "push.failedBody" to Push.failedBody,
        "push.goalReachedTitle" to Push.goalReachedTitle,
        "push.reportedLateTitle" to Push.reportedLateTitle,
        "push.stoppedAsPlanned" to Push.stoppedAsPlanned,
        "empty.lead" to Empty.lead,
        "empty.examples.0" to Empty.examples[0],
        "empty.examples.1" to Empty.examples[1],
        "empty.examples.2" to Empty.examples[2],
        "quickAdd.placeholder" to QuickAdd.placeholder,
        "quickAdd.hint" to QuickAdd.hint,
        "runSession.crumb" to RunSession.crumb,
        "runSession.runOf" to RunSession.runOf,
        "runSession.strip" to RunSession.strip,
        "runSession.reported" to RunSession.reported,
        "runSession.agent" to RunSession.agent,
        "runSession.duration" to RunSession.duration,
        )
    }
}

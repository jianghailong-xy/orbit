import Foundation

// The task detail page on the native clients: the web's `TaskDetailPanel` block for block, in its
// order — Head, Actions, [Verification task], Now, Delivered, Done means, the brief, In the plan,
// Runs with, Activity, and the comment box under them (TaskDetailAgentFirst.swift). The words are
// the browser's own (`TaskDetailCopyParityTests` reads the web sources and holds every one of them
// here to its declaration there); what differs is only the container a phone gives them.

/// Every word the page says that the browser also says, read from the shared catalog in the reader's
/// language (`Words`); the static members are the English ones.
public enum TaskDetailCopy {
    /// The catalog key of each absence the Attribution block explains (`ABSENT_REASON_KEY`).
    public static let absentReasonKey: [String: String] = [
        "FILED_UNDER_NO_PROJECT": OrbitL10n.Projects.taskAttrNoProject,
        "NO_DISCOVERY_RECORDED": OrbitL10n.Projects.taskAttrNoDiscovery,
        "NO_CROSSING_DECLARED": OrbitL10n.Projects.taskAttrNoCrossing,
        "NOTHING_BLOCKING_ATTRIBUTION": OrbitL10n.Projects.taskAttrNothingBlocking,
    ]
    /// `CROSSING_STATE_LABEL_KEY`.
    public static let crossingStateLabelKey: [String: String] = [
        "PENDING": OrbitL10n.Projects.taskAttrWaitingAnswer,
        "APPROVED": OrbitL10n.Projects.taskAttrApproved,
        "DENIED": OrbitL10n.Projects.taskAttrRefused,
        "APPLIED": OrbitL10n.Projects.taskAttrApplied,
    ]
    /// `CROSSING_STATE_MEANING_KEY`.
    public static let crossingStateMeaningKey: [String: String] = [
        "PENDING": OrbitL10n.Projects.taskAttrPendingMeaning,
        "APPROVED": OrbitL10n.Projects.taskAttrApprovedMeaning,
        "DENIED": OrbitL10n.Projects.taskAttrRefusedMeaning,
        "APPLIED": OrbitL10n.Projects.taskAttrAppliedMeaning,
    ]
    /// What each state means for a request to move this task (`MOVE_TASK_STATE_MEANING_KEY`), where
    /// `crossingStateMeaningKey` speaks for a filing: the task is already filed, so "not filed
    /// anywhere until you answer" would be false of it.
    public static let moveTaskStateMeaningKey: [String: String] = [
        "PENDING": OrbitL10n.Projects.taskAttrMovePending,
        "APPROVED": OrbitL10n.Projects.taskAttrMoveApproved,
        "DENIED": OrbitL10n.Projects.taskAttrMoveRefused,
        "APPLIED": OrbitL10n.Projects.taskAttrMoveApplied,
    ]
    /// The work each tier is for, under its name in the picker (`MODEL_HINT_DETAIL`).
    public static let modelHintDetailKey: [String: String] = [
        "S": OrbitL10n.Projects.taskHintS,
        "M": OrbitL10n.Projects.taskHintM,
        "L": OrbitL10n.Projects.taskHintL,
        "XL": OrbitL10n.Projects.taskHintXL,
    ]

    /// The words in one UI language.
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }
        private func t(_ key: String, _ params: [String: OrbitL10n.Argument] = [:]) -> String { l10n.t(key, params) }
        private func table(_ keys: [String: String]) -> [String: String] { keys.mapValues { t($0) } }

        // MARK: section headings (`tdp-section-title`)

        public var dependenciesHeading: String { t(OrbitL10n.Sessions.approvalDagDependencies) }
        public var acceptanceHeading: String { t(OrbitL10n.Projects.taskAcceptanceTitle) }
        public var inputsHeading: String { t(OrbitL10n.Projects.taskSharedInputs) }
        public func inputsHeading(count: Int) -> String { t(OrbitL10n.Projects.taskInputsTitle, ["count": .text(String(count))]) }
        public var attributionHeading: String { t(OrbitL10n.Projects.taskAttrCard) }
        public var followedByHeading: String { t(OrbitL10n.Projects.watchFollowedBy) }
        public func followedByHeading(count: Int) -> String {
            t(OrbitL10n.Projects.watchFollowedByCount, ["count": .text(String(count))])
        }

        // MARK: actions

        /// The detail's own name for a first run (the list rows say `Run`).
        public var runNow: String { t(OrbitL10n.Sessions.transcriptCapacityRunNow) }
        /// Under a Run that is the task's only start (`TaskDetailLogic.runNowHint`): the web's `runNowHint`.
        public var nothingStartsThisTask: String { t(OrbitL10n.Projects.taskHintNothingStarts) }

        // MARK: details

        public var assigneeLabel: String { t(OrbitL10n.Projects.taskAssignee) }
        /// The engine pin, above the Provider pin (board 6 ①): the CLI the task's runs use.
        public var engineLabel: String { t(OrbitL10n.Sessions.listEngine) }
        public var providerLabel: String { t(OrbitL10n.Sessions.pickerProvider) }
        public var modelLabel: String { t(OrbitL10n.Sessions.pickerModel) }
        /// The Engine field's unpinned choice: the assignee workspace's engine.
        public var assigneesEngine: String { t(OrbitL10n.Projects.taskAssigneeOwn) }
        public func assigneesEngine(_ engine: String) -> String {
            t(OrbitL10n.Projects.taskAssigneeEngine, ["engine": .text(engine)])
        }
        /// The Provider field's unpinned choice: the engine's own default credential (board 6 ②).
        public var engineDefault: String { t(OrbitL10n.Sessions.approvalSettingsEngineDefault) }
        public func engineDefault(_ provider: String) -> String {
            t(OrbitL10n.Projects.taskEngineDefaultOf, ["provider": .text(provider)])
        }
        public var listLabel: String { t(OrbitL10n.Projects.taskListLabel) }
        public var startAtLabel: String { t(OrbitL10n.Projects.scheduleStartAt) }

        /// Under the project line when that project was cancelled: no door starts its tasks. The web
        /// panel's `PROJECT_CANCELLED_NOTE`.
        public var projectCancelledNote: String { t(OrbitL10n.Projects.taskProjectCancelledNote) }

        // MARK: start at (`TaskScheduleEditor.tsx`)

        /// What the row reads while nothing is scheduled — the web's datetime box is simply empty.
        public var scheduleNotSet: String { t(OrbitL10n.Settings.statusNotSet) }
        public var saveSchedule: String { t(OrbitL10n.Projects.scheduleStartSave) }
        public var cancelSchedule: String { t(OrbitL10n.Projects.scheduleStartCancel) }
        public var scheduleSaved: String { t(OrbitL10n.Projects.scheduleStartSaved) }
        public var scheduleCancelled: String { t(OrbitL10n.Projects.scheduleStartCancelled) }
        public var scheduleHintUnscheduled: String { t(OrbitL10n.Projects.scheduleStartOptional) }
        public var scheduleHintUnreadable: String { t(OrbitL10n.Projects.scheduleStartUnreadable) }
        public func scheduleHint(startingOn local: String) -> String {
            t(OrbitL10n.Projects.scheduleStartHint, ["when": .text(local)])
        }

        // MARK: dependencies

        public var noDependencies: String { t(OrbitL10n.Projects.taskNoDependencies) }
        public var addPrerequisite: String { t(OrbitL10n.Projects.depAddPrerequisite) }
        public var autoRunWhenReady: String { t(OrbitL10n.Projects.taskAutoRunLabel) }
        public var graphView: String { t(OrbitL10n.Projects.taskViewGraph) }
        public var listView: String { t(OrbitL10n.Projects.taskListLabel) }
        public var currentTask: String { t(OrbitL10n.Projects.depListCurrent) }
        public var noAdjacentRelationships: String { t(OrbitL10n.Projects.depListNoRelations) }
        public var removePrerequisiteTitle: String { t(OrbitL10n.Projects.depRemoveTitle) }
        public var removePrerequisiteDetail: String { t(OrbitL10n.Projects.depRemoveDetail) }
        public func removePrerequisiteLabel(_ title: String) -> String {
            t(OrbitL10n.Projects.depRemoveLabel, ["title": .text(title)])
        }
        public var remove: String { t(OrbitL10n.Projects.taskRemove) }
        public var graphLimitReached: String { t(OrbitL10n.Projects.taskGraphLimitReached) }

        public func dependencySummary(connected: Int, loaded: Bool, upstream: Int, downstream: Int) -> String {
            t(loaded ? OrbitL10n.Projects.taskConnectedLoaded : OrbitL10n.Projects.taskSharedConnected,
              ["connected": .text(String(connected)), "upstream": .text(String(upstream)),
               "downstream": .text(String(downstream))])
        }

        public func failedPrerequisites(_ n: Int) -> String {
            t(OrbitL10n.Projects.taskPrerequisiteFailed, ["count": .number(n)])
        }

        public func completedPrerequisites(_ done: Int, of total: Int) -> String {
            t(OrbitL10n.Projects.taskPrerequisitesComplete, ["done": .text(String(done)), "total": .text(String(total))])
        }

        /// The first sentence of the web's `expandable` notice. The second tells the reader to expand a
        /// collapsed branch, which only the browser's canvas can do.
        public func graphSnapshotLimit(maxDepth: Int?, maxNodes: Int?, maxEdges: Int?) -> String {
            var params: [String: OrbitL10n.Argument] = ["depth": .text(String(maxDepth ?? 8)),
                                                        "nodes": .text(String(maxNodes ?? 100))]
            guard let maxEdges else { return t(OrbitL10n.Projects.depSnapshotLimit, params) }
            params["edges"] = .text(String(maxEdges))
            return t(OrbitL10n.Projects.depSnapshotLimitEdges, params)
        }

        // MARK: description and long text

        public var showMore: String { t(OrbitL10n.Sessions.messageShowMore) }
        public var showLess: String { t(OrbitL10n.Common.showLess) }

        // MARK: acceptance (`pages/TaskDetailPage.tsx`)

        public var acceptanceCriteriaLabel: String { t(OrbitL10n.Projects.taskStartCriteria) }
        public var automaticJudgementLabel: String { t(OrbitL10n.Projects.taskAcceptanceAutomatic) }
        public var edit: String { t(OrbitL10n.Common.edit) }
        public var acceptanceEmpty: String { t(OrbitL10n.Projects.taskAcceptanceEmpty) }
        public var acceptanceAutomaticHint: String { t(OrbitL10n.Projects.taskAcceptanceHint) }
        public var acceptancePairIncomplete: String { t(OrbitL10n.Projects.taskAcceptanceIncomplete) }
        public var acceptanceExitCodeNotAnInteger: String { t(OrbitL10n.Projects.taskAcceptanceNotInteger) }
        public var acceptanceCriteriaPlaceholder: String { t(OrbitL10n.Projects.taskAcceptancePlaceholder) }
        public var acceptanceCommandLabel: String { t(OrbitL10n.Sessions.composerMenuCommand) }
        public var acceptanceCommandPlaceholder: String {
            t(OrbitL10n.Projects.taskAcceptanceCommandExample, ["command": .text("npm test -w @orbit/web")])
        }
        public var doneWhenItExits: String { t(OrbitL10n.Projects.taskAcceptanceExits) }
        public var saveAcceptance: String { t(OrbitL10n.Projects.taskAcceptanceSave) }
        public var cancel: String { t(OrbitL10n.Common.cancel) }
        public var acceptanceSaved: String { t(OrbitL10n.Projects.taskAcceptanceSaved) }

        // MARK: inputs (`TaskInputs.tsx`)

        public var inputsHint: String { t(OrbitL10n.Projects.taskInputsHint) }
        public var addFile: String { t(OrbitL10n.Projects.taskInputAdd) }
        public var removeInputTitle: String { t(OrbitL10n.Projects.taskInputRemoveTitle) }
        public var removeInputDetail: String { t(OrbitL10n.Projects.taskInputRemoveDetail) }
        public var removeInput: String { t(OrbitL10n.Projects.taskInputRemove) }

        // MARK: attribution (`TaskAttributionCard.tsx`, `lib/attribution.ts`)

        public var countsTowardsLabel: String { t(OrbitL10n.Projects.taskAttrCountsTowards) }
        public var noticedInLabel: String { t(OrbitL10n.Projects.taskAttrNoticedIn) }
        public var crossingLabel: String { t(OrbitL10n.Projects.taskAttrCrossing) }
        public var blockedByLabel: String { t(OrbitL10n.Projects.taskAttrBlockedBy) }
        public var evidenceOnly: String { t(OrbitL10n.Projects.taskAttrEvidenceOnly) }
        /// `Trigger <event>`: the discovery's trigger line (`taskAttrTriggerEvent`, the label part greyed on the web).
        public func trigger(_ event: String) -> String { t(OrbitL10n.Projects.taskAttrTriggerEvent, ["event": .text(event)]) }
        public func discoveryTask(_ title: String) -> String { t(OrbitL10n.Projects.taskAttrTask, ["title": .text(title)]) }
        public func discoverySession(_ title: String?) -> String {
            t(OrbitL10n.Projects.taskAttrSession, ["title": .text(title ?? t(OrbitL10n.Projects.taskAttrUntitled))])
        }
        public func blockerOwner(_ owner: String) -> String { t(OrbitL10n.Projects.taskAttrOwner, ["owner": .text(owner)]) }
        public func nextChecked(_ time: String) -> String { t(OrbitL10n.Projects.taskAttrNextChecked, ["time": .text(time)]) }
        public var notReported: String { t(OrbitL10n.Projects.taskAttrNotReported) }
        public var attributionUnavailable: String { t(OrbitL10n.Projects.taskAttrLoadFailed) }
        public var absentReason: [String: String] { table(TaskDetailCopy.absentReasonKey) }
        public var crossingStateLabel: [String: String] { table(TaskDetailCopy.crossingStateLabelKey) }
        public var crossingStateMeaning: [String: String] { table(TaskDetailCopy.crossingStateMeaningKey) }
        public var moveTaskStateMeaning: [String: String] { table(TaskDetailCopy.moveTaskStateMeaningKey) }

        // MARK: followed by (`WatchRelations.tsx`, `WatchEditor.tsx`)

        public var followTask: String { t(OrbitL10n.Projects.watchFollowTask) }
        public var loadingWatches: String { t(OrbitL10n.Projects.watchLoading) }
        public var watchesUnavailable: String { t(OrbitL10n.Projects.watchLoadFailed) }
        public var nothingWatching: String { t(OrbitL10n.Projects.watchNoneOnTask) }
        public var follow: String { t(OrbitL10n.Projects.watchFollow) }
        public var watchingLabel: String { t(OrbitL10n.Sessions.transcriptTasksWatching) }
        public var waitUntilTheTask: String {
            t(OrbitL10n.Projects.watchEditorWaitUntil, ["noun": .text(t(OrbitL10n.Projects.watchNounTask, ["count": .number(1)]))])
        }
        public var thenLabel: String { t(OrbitL10n.Projects.watchEditorThen) }
        public var notifyMe: String { t(OrbitL10n.Projects.watchEditorNotify) }
        public var stopWatchingAfter: String { t(OrbitL10n.Projects.watchEditorStopAfter) }
        public var followDeadlineHint: String { t(OrbitL10n.Projects.watchEditorExpires) }
        public var following: String { t(OrbitL10n.Projects.watchEditorFollowing) }
        public var followMatchedAtOnce: String { t(OrbitL10n.Projects.watchEditorAlreadyTrue) }

        // MARK: smart model selection (docs/model-routing-design.md §9)

        // Details: the tier suggested for the task, as `TaskDetailPanel.tsx` words it.
        public var suggestedLabel: String { t(OrbitL10n.Projects.taskSuggested) }
        public var noSuggestion: String { t(OrbitL10n.Projects.taskHintNone) }
        public var noSuggestionDetail: String { t(OrbitL10n.Projects.taskHintNoneDetail) }
        public var modelHintDetail: [String: String] { table(TaskDetailCopy.modelHintDetailKey) }
        /// The coordinator's sentence for the tier, in grey under the picker.
        public func coordinatorReason(_ reason: String) -> String {
            t(OrbitL10n.Projects.taskCoordinatorReason, ["reason": .text(reason)])
        }
        /// The Model field's empty value while the assignee picks a model per task run.
        public var smartSelectionPlaceholder: String { t(OrbitL10n.Projects.taskSmartSelection) }

        // Runs: what each run ran on, the tier it was routed at, and why.
        /// A run's model with no effort of its own: the model's default.
        public var defaultEffort: String { t(OrbitL10n.Projects.taskDefaultEffort) }
        /// The line under a run whose Agent kept its own model: what smart selection would have done.
        public func wouldHavePicked(_ pick: String, level: String) -> String {
            t(OrbitL10n.Projects.taskRouteWould, ["pick": .text(pick), "level": .text(level)])
        }
        public func why(_ pick: String) -> String { t(OrbitL10n.Projects.taskRouteWhy, ["pick": .text(pick)]) }
        /// How the Why of a run that a failure moved up a tier ends (`USAGE_LIMIT_NOTE`).
        public var usageLimitNote: String { t(OrbitL10n.Projects.taskRouteUsageLimit) }

        // The task run's composer (`WorkspaceView.tsx`): the model menu of a run still on the pick.
        public func pickedBySmartSelection(tier: String) -> String {
            t(OrbitL10n.Sessions.pickerSmartTier, ["level": .text(tier)])
        }
        /// What the chip's accessibility label ends on while it carries the ✦.
        public var chipPickedBySmartSelection: String { t(OrbitL10n.Sessions.pickerPickedBySmart) }
        public var modelChangeAppliesToThisRun: String { t(OrbitL10n.Sessions.pickerSmartNote) }
        public var openTask: String { t(OrbitL10n.Sessions.pickerOpenTask) }
    }
    static let en = Words(OrbitL10n(.en))

    // MARK: section headings (`tdp-section-title`)

    public static var dependenciesHeading: String { en.dependenciesHeading }
    public static var acceptanceHeading: String { en.acceptanceHeading }
    public static var inputsHeading: String { en.inputsHeading }
    public static var attributionHeading: String { en.attributionHeading }
    public static var followedByHeading: String { en.followedByHeading }

    // MARK: actions

    public static var runNow: String { en.runNow }
    public static var nothingStartsThisTask: String { en.nothingStartsThisTask }

    // MARK: details

    public static var assigneeLabel: String { en.assigneeLabel }
    public static var engineLabel: String { en.engineLabel }
    public static var providerLabel: String { en.providerLabel }
    public static var modelLabel: String { en.modelLabel }
    public static var assigneesEngine: String { en.assigneesEngine }
    public static var engineDefault: String { en.engineDefault }
    public static var listLabel: String { en.listLabel }
    public static var startAtLabel: String { en.startAtLabel }
    public static var projectCancelledNote: String { en.projectCancelledNote }

    // MARK: start at

    public static var scheduleNotSet: String { en.scheduleNotSet }
    public static var saveSchedule: String { en.saveSchedule }
    public static var cancelSchedule: String { en.cancelSchedule }
    public static var scheduleSaved: String { en.scheduleSaved }
    public static var scheduleCancelled: String { en.scheduleCancelled }
    public static var scheduleHintUnscheduled: String { en.scheduleHintUnscheduled }
    public static var scheduleHintUnreadable: String { en.scheduleHintUnreadable }
    public static func scheduleHint(startingOn local: String) -> String { en.scheduleHint(startingOn: local) }

    // MARK: dependencies

    public static var noDependencies: String { en.noDependencies }
    public static var addPrerequisite: String { en.addPrerequisite }
    public static var autoRunWhenReady: String { en.autoRunWhenReady }
    public static var graphView: String { en.graphView }
    public static var listView: String { en.listView }
    public static var currentTask: String { en.currentTask }
    public static var noAdjacentRelationships: String { en.noAdjacentRelationships }
    public static var removePrerequisiteTitle: String { en.removePrerequisiteTitle }
    public static var removePrerequisiteDetail: String { en.removePrerequisiteDetail }
    public static var remove: String { en.remove }
    public static var graphLimitReached: String { en.graphLimitReached }
    public static func dependencySummary(connected: Int, loaded: Bool, upstream: Int, downstream: Int) -> String {
        en.dependencySummary(connected: connected, loaded: loaded, upstream: upstream, downstream: downstream)
    }
    public static func failedPrerequisites(_ n: Int) -> String { en.failedPrerequisites(n) }
    public static func completedPrerequisites(_ done: Int, of total: Int) -> String { en.completedPrerequisites(done, of: total) }
    public static func graphSnapshotLimit(maxDepth: Int?, maxNodes: Int?, maxEdges: Int?) -> String {
        en.graphSnapshotLimit(maxDepth: maxDepth, maxNodes: maxNodes, maxEdges: maxEdges)
    }

    // MARK: description and long text

    public static var showMore: String { en.showMore }
    public static var showLess: String { en.showLess }

    // MARK: acceptance

    public static var acceptanceCriteriaLabel: String { en.acceptanceCriteriaLabel }
    public static var automaticJudgementLabel: String { en.automaticJudgementLabel }
    public static var edit: String { en.edit }
    public static var acceptanceEmpty: String { en.acceptanceEmpty }
    public static var acceptanceAutomaticHint: String { en.acceptanceAutomaticHint }
    public static var acceptancePairIncomplete: String { en.acceptancePairIncomplete }
    public static var acceptanceExitCodeNotAnInteger: String { en.acceptanceExitCodeNotAnInteger }
    public static var acceptanceCriteriaPlaceholder: String { en.acceptanceCriteriaPlaceholder }
    public static var acceptanceCommandLabel: String { en.acceptanceCommandLabel }
    public static var acceptanceCommandPlaceholder: String { en.acceptanceCommandPlaceholder }
    public static var doneWhenItExits: String { en.doneWhenItExits }
    public static var saveAcceptance: String { en.saveAcceptance }
    public static var cancel: String { en.cancel }
    public static var acceptanceSaved: String { en.acceptanceSaved }

    // MARK: inputs

    public static var inputsHint: String { en.inputsHint }
    public static var addFile: String { en.addFile }
    public static var removeInputTitle: String { en.removeInputTitle }
    public static var removeInputDetail: String { en.removeInputDetail }

    // MARK: attribution

    public static var countsTowardsLabel: String { en.countsTowardsLabel }
    public static var noticedInLabel: String { en.noticedInLabel }
    public static var crossingLabel: String { en.crossingLabel }
    public static var blockedByLabel: String { en.blockedByLabel }
    public static var evidenceOnly: String { en.evidenceOnly }
    public static var notReported: String { en.notReported }
    public static var attributionUnavailable: String { en.attributionUnavailable }
    public static var absentReason: [String: String] { en.absentReason }
    public static var crossingStateLabel: [String: String] { en.crossingStateLabel }
    public static var crossingStateMeaning: [String: String] { en.crossingStateMeaning }
    public static var moveTaskStateMeaning: [String: String] { en.moveTaskStateMeaning }

    // MARK: followed by

    public static var followTask: String { en.followTask }
    public static var loadingWatches: String { en.loadingWatches }
    public static var watchesUnavailable: String { en.watchesUnavailable }
    public static var nothingWatching: String { en.nothingWatching }
    public static var follow: String { en.follow }
    public static var watchingLabel: String { en.watchingLabel }
    public static var waitUntilTheTask: String { en.waitUntilTheTask }
    public static var thenLabel: String { en.thenLabel }
    public static var notifyMe: String { en.notifyMe }
    public static var stopWatchingAfter: String { en.stopWatchingAfter }
    public static var followDeadlineHint: String { en.followDeadlineHint }
    public static var following: String { en.following }
    public static var followMatchedAtOnce: String { en.followMatchedAtOnce }

    // MARK: smart model selection

    public static var suggestedLabel: String { en.suggestedLabel }
    public static var noSuggestion: String { en.noSuggestion }
    public static var noSuggestionDetail: String { en.noSuggestionDetail }
    public static var modelHintDetail: [String: String] { en.modelHintDetail }
    public static func coordinatorReason(_ reason: String) -> String { en.coordinatorReason(reason) }
    public static var smartSelectionPlaceholder: String { en.smartSelectionPlaceholder }
    public static var defaultEffort: String { en.defaultEffort }
    public static func wouldHavePicked(_ pick: String, level: String) -> String { en.wouldHavePicked(pick, level: level) }
    public static func why(_ pick: String) -> String { en.why(pick) }
    public static var usageLimitNote: String { en.usageLimitNote }
    public static func pickedBySmartSelection(tier: String) -> String { en.pickedBySmartSelection(tier: tier) }
    public static var chipPickedBySmartSelection: String { en.chipPickedBySmartSelection }
    public static var modelChangeAppliesToThisRun: String { en.modelChangeAppliesToThisRun }
    public static var openTask: String { en.openTask }
}

extension OrbitL10n {
    /// The task detail page's words in this language.
    public var taskDetail: TaskDetailCopy.Words { TaskDetailCopy.Words(self) }
}

/// The two presses under a task's title: the one that concludes it on the left, the one that moves
/// it forward on the right — never three, so neither label has to break on a phone.
public struct TaskDetailActionRow: Equatable, Sendable {
    public enum Leading: Equatable, Sendable {
        /// A run of the task is waiting on the owner: go to its card (`OwnerConfirmations.PanelAction.pointer`).
        case waitingForConfirmation(sessionID: String)
        /// The same run's report is still with its reviewer: the same way to its card, saying so
        /// (`OwnerConfirmations.PanelAction.underReview`).
        case underReview(sessionID: String)
        /// Confirm it from here (`OwnerConfirmations.PanelAction.confirm`).
        case confirmDone
    }

    public enum Trailing: Equatable, Sendable {
        /// A run of it is going; nil when this end knows there is one but not which.
        case openRun(sessionID: String?)
        case runNow
        case retry
        /// A row with no work of its own: what the press says it cannot do (`TaskJudgment.isGateRow`).
        case gate
    }

    public let leading: Leading?
    public let trailing: Trailing?

    public init(leading: Leading?, trailing: Trailing?) {
        self.leading = leading
        self.trailing = trailing
    }

    /// The pointer's label does not fit half a phone's width: in that one state the presses stack.
    public var stacked: Bool {
        if case .waitingForConfirmation = leading { return trailing != nil }
        if case .underReview = leading { return trailing != nil }
        return false
    }

    public var isEmpty: Bool { leading == nil && trailing == nil }
}

/// A fact in the Attribution block — or the sentence saying why there is none.
public struct TaskAttributionRow: Equatable, Sendable, Identifiable {
    public enum Link: Equatable, Sendable {
        case project(String)
        case task(String)
        case session(String)
    }

    public let label: String
    public let text: String
    /// True when `text` explains an absence rather than stating a fact.
    public let absent: Bool
    /// Short status words drawn as tags beside the fact (a project's status, EVIDENCE ONLY…).
    public let tags: [String]
    /// The lines under the fact, in the browser's order.
    public let notes: [String]
    public let link: Link?

    public var id: String { label }

    public init(label: String, text: String, absent: Bool = false, tags: [String] = [], notes: [String] = [],
                link: Link? = nil) {
        self.label = label
        self.text = text
        self.absent = absent
        self.tags = tags
        self.notes = notes
        self.link = link
    }
}

/// One row of the dependency list: a task of the component, how it relates to its neighbours, and
/// whether it is one of the focus's direct prerequisites (the ones this page may remove).
public struct TaskDependencyListRow: Equatable, Sendable, Identifiable {
    public let node: TaskDependencyGraph.Node
    public let isFocus: Bool
    public let relationships: String
    public let removable: Bool
    public var id: String { node.id }
}

/// The acceptance block as the editor holds it: text in every field, because all three are typed.
public struct TaskAcceptanceDraft: Equatable, Sendable {
    public var criteria: String
    public var command: String
    public var exitCode: String

    public init(criteria: String = "", command: String = "", exitCode: String = "") {
        self.criteria = criteria
        self.command = command
        self.exitCode = exitCode
    }

    /// `acceptanceDraftFrom`: the stored fields as the editor starts from them.
    public init(task: TaskItem?) {
        criteria = task?.acceptanceCriteria ?? ""
        command = task?.acceptanceCommand ?? ""
        exitCode = task?.acceptanceExpectedExitCode.map(String.init) ?? ""
    }

    /// `acceptanceProblem`: nil when the draft can be saved as it stands.
    public var problem: String? { problem(l10n: OrbitL10n(.en)) }

    public func problem(l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let command = command.trimmingCharacters(in: .whitespacesAndNewlines)
        let exit = exitCode.trimmingCharacters(in: .whitespacesAndNewlines)
        if command.isEmpty && exit.isEmpty { return nil }
        if command.isEmpty || exit.isEmpty { return l10n.taskDetail.acceptancePairIncomplete }
        return Self.isWholeNumber(exit) ? nil : l10n.taskDetail.acceptanceExitCodeNotAnInteger
    }

    /// `acceptanceChanged`.
    public func changed(from current: TaskAcceptanceDraft) -> Bool {
        trimmed(criteria) != trimmed(current.criteria) || !samePair(current)
    }

    /// `canSaveAcceptance`.
    public func canSave(over current: TaskAcceptanceDraft) -> Bool {
        changed(from: current) && problem == nil
    }

    /// `acceptancePatch`: only the fields that moved. Blank is not a value — it clears, the way the
    /// server normalizes a project's goal — and the command with its exit code go together.
    public func patch(over current: TaskAcceptanceDraft) -> UpdateTaskRequest {
        var request = UpdateTaskRequest()
        if trimmed(criteria) != trimmed(current.criteria) {
            request.acceptanceCriteria = Self.blankToNull(criteria).map { .set($0) } ?? .clear
        }
        if !samePair(current) {
            if let command = Self.blankToNull(command) {
                request.acceptanceCommand = .set(command)
                request.acceptanceExpectedExitCode = Int(trimmed(exitCode)).map { .set($0) } ?? .clear
            } else {
                request.acceptanceCommand = .clear
                request.acceptanceExpectedExitCode = .clear
            }
        }
        return request
    }

    private func samePair(_ other: TaskAcceptanceDraft) -> Bool {
        trimmed(command) == trimmed(other.command) && trimmed(exitCode) == trimmed(other.exitCode)
    }

    private func trimmed(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// `blankToNull`: the value as typed, or nil when nothing but whitespace was.
    public static func blankToNull(_ value: String) -> String? {
        value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : value
    }

    static func isWholeNumber(_ s: String) -> Bool {
        let digits = s.hasPrefix("-") ? s.dropFirst() : Substring(s)
        return !digits.isEmpty && digits.allSatisfy { $0.isASCII && $0.isNumber }
    }
}

/// The rules the page draws by. Pure: every input is passed in, so each is testable on Linux.
public enum TaskDetailLogic {
    // MARK: actions

    /// The action row from the verdicts the page already reads: what the owner's confirmation offers,
    /// whether it is a gate row, and the entry its live run gives. A stopped task — done or cancelled
    /// — draws no run here; Reopen task and Run again are in ⋯ (docs/mocks/task-detail-agent-first,
    /// board 05), as on the web.
    public static func actionRow(owner: OwnerConfirmations.PanelAction?, status: TaskStatus,
                                 gate: Bool, entry: TaskRunHandoff.Entry) -> TaskDetailActionRow {
        let leading: TaskDetailActionRow.Leading?
        switch owner {
        case .pointer(let sessionId): leading = .waitingForConfirmation(sessionID: sessionId)
        case .underReview(let sessionId): leading = .underReview(sessionID: sessionId)
        case .confirm: leading = .confirmDone
        case nil: leading = nil
        }
        let trailing: TaskDetailActionRow.Trailing?
        if status == .done || (status == .cancelled && !gate && entry.kind != .openRun) {
            trailing = nil
        } else if !gate, entry.kind == .openRun {
            trailing = .openRun(sessionID: entry.sessionID)
        } else if gate {
            trailing = .gate
        } else {
            trailing = entry.kind == .retry ? .retry : .runNow
        }
        return TaskDetailActionRow(leading: leading, trailing: trailing)
    }

    /// What a Run the page can take says when it is the task's only start — the web's `runNowHint`,
    /// its fifth case. Auto-run never picks up an OPEN task in no project that has no prerequisites
    /// (the dependency sweep wants a prerequisite, the independent release a project), so it looks
    /// ready and waits for this press; a scheduled start does start it, so a task with one is not this
    /// case. Nil for every other task, and for a payload that does not carry the task's prerequisites.
    /// The reasons a Run cannot be taken come first, as on the web: the page asks this only of a Run
    /// it can take.
    public static func runNowHint(_ task: TaskItem, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        // A startWhen starts it, as a runAt does (docs/condition-triggers-design.md §6.2).
        guard task.status == .open, task.projectId == nil, task.dependsOn?.isEmpty == true,
              (task.runAt ?? "").isEmpty, task.startWhen?.waitingLine == nil else { return nil }
        return l10n.taskDetail.nothingStartsThisTask
    }

    // MARK: details

    /// Who made the task, by name: the server's own when it sent one — neither the detail nor the
    /// list page does today, which is why the browser's row reads `—` — else the agent the creator
    /// id names in the loaded agent list. A person's id has no name to look up here.
    public static func creatorName(_ task: TaskItem, agents: [Agent]) -> String? {
        if let name = task.creatorName, !name.trimmingCharacters(in: .whitespaces).isEmpty { return name }
        guard task.creatorType == "AGENT", let id = task.creatorId else { return nil }
        let key = PublicID.storageKey(id)
        return agents.first { PublicID.storageKey($0.id) == key }?.name
    }

    /// The scheduled start as the reader reads it (`scheduledStart`), or nil when there is none or
    /// it cannot be read.
    public static func scheduledLocal(_ runAt: String?, timeZone: TimeZone = .current,
                                      locale: Locale = .current) -> String? {
        runAt.flatMap { formatted($0, timeZone: timeZone, locale: locale) }
    }

    /// The Start at row's value: the start, or `Not set`.
    public static func scheduleValue(_ runAt: String?, timeZone: TimeZone = .current,
                                     locale: Locale = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let runAt, !runAt.isEmpty else { return l10n.taskDetail.scheduleNotSet }
        return scheduledLocal(runAt, timeZone: timeZone, locale: locale) ?? runAt
    }

    /// The three things a start control cannot say for itself (`TaskScheduleFields`' hint).
    public static func scheduleHint(_ runAt: String?, timeZone: TimeZone = .current,
                                    locale: Locale = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let runAt, !runAt.isEmpty else { return l10n.taskDetail.scheduleHintUnscheduled }
        guard let local = scheduledLocal(runAt, timeZone: timeZone, locale: locale) else {
            return l10n.taskDetail.scheduleHintUnreadable
        }
        return l10n.taskDetail.scheduleHint(startingOn: local)
    }

    /// The instant a picked date is sent as.
    public static func runAtISO(_ date: Date) -> String {
        RelativeTime.isoString(from: date, fractionalSeconds: true)
    }

    /// The browser's `toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric',
    /// minute: '2-digit' })` — "Sep 26, 4:48 AM". The day and the time are formatted apart and
    /// joined the browser's way: ICU's combined pattern says "Sep 26 at 4:48 AM" instead.
    static func formatted(_ iso: String, timeZone: TimeZone, locale: Locale) -> String? {
        guard let date = RelativeTime.parse(iso) else { return nil }
        func format(_ template: String) -> String {
            let formatter = DateFormatter()
            formatter.locale = locale
            formatter.timeZone = timeZone
            formatter.setLocalizedDateFormatFromTemplate(template)
            return formatter.string(from: date)
        }
        return "\(format("MMMd")), \(format("jmm"))"
    }

    // MARK: dependencies

    /// The component the page draws: the one read from the server, or — until it arrives, or when it
    /// could not be — the task's direct edges alone (`buildDirectTaskDependencyGraph`).
    public static func dependencyGraph(for task: TaskItem, loaded: TaskDependencyGraph?) -> TaskDependencyGraph {
        if let loaded, loaded.focusTaskId == task.id || PublicID.storageKey(loaded.focusTaskId) == PublicID.storageKey(task.id) {
            return loaded
        }
        let focus = TaskDependencyGraph.Node(id: task.id, title: task.title, status: task.status.rawValue, depth: 0)
        let prerequisites = (task.dependsOn ?? []).compactMap(\.dependsOnTask)
        let dependents = (task.dependedOnBy ?? []).compactMap(\.task)
        var nodes = [focus]
        var edges: [TaskDependencyGraph.Edge] = []
        for ref in prerequisites {
            nodes.append(TaskDependencyGraph.Node(id: ref.id, title: ref.title ?? ref.id,
                                                  status: ref.status?.rawValue ?? "OPEN", depth: 1))
            edges.append(TaskDependencyGraph.Edge(sourceTaskId: ref.id, targetTaskId: task.id))
        }
        for ref in dependents {
            nodes.append(TaskDependencyGraph.Node(id: ref.id, title: ref.title ?? ref.id,
                                                  status: ref.status?.rawValue ?? "OPEN", depth: 1))
            edges.append(TaskDependencyGraph.Edge(sourceTaskId: task.id, targetTaskId: ref.id))
        }
        return TaskDependencyGraph(focusTaskId: task.id, nodes: nodes, edges: edges)
    }

    /// Whether the task has any dependency at all (`hasDependencyRelations`).
    public static func hasDependencies(_ task: TaskItem) -> Bool {
        !(task.dependsOn ?? []).isEmpty || !(task.dependedOnBy ?? []).isEmpty
    }

    /// The section head's count line, or nil when there is nothing to count.
    public static func dependencySummary(for task: TaskItem, graph: TaskDependencyGraph,
                                         l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard hasDependencies(task) else { return nil }
        let prerequisites = (task.dependsOn ?? []).count
        let dependents = (task.dependedOnBy ?? []).count
        return l10n.taskDetail.dependencySummary(connected: max(graph.nodes.count - 1, 0), loaded: graph.truncated,
                                                 upstream: graph.counts?.upstream ?? prerequisites,
                                                 downstream: graph.counts?.downstream ?? dependents)
    }

    /// The notice a blocked task carries above its dependencies; `failed` draws it red.
    public static func blockedNotice(for task: TaskItem, l10n: OrbitL10n = OrbitL10n(.en)) -> (text: String, failed: Bool)? {
        let state = task.dependencyState ?? "NONE"
        guard state == "BLOCKED" || state == "BLOCKED_FAILED" else { return nil }
        let prerequisites = (task.dependsOn ?? []).compactMap(\.dependsOnTask)
        if state == "BLOCKED_FAILED" {
            let failed = prerequisites.filter { $0.status == .failed || $0.status == .cancelled }.count
            return (l10n.taskDetail.failedPrerequisites(failed), true)
        }
        let done = prerequisites.filter { $0.status == .done }.count
        return (l10n.taskDetail.completedPrerequisites(done, of: prerequisites.count), false)
    }

    /// A component task's pill, by the list's own rule (`TaskListLogic.pill`): a live run wins over
    /// the status.
    public static func pill(_ node: TaskDependencyGraph.Node, l10n: OrbitL10n = OrbitL10n(.en)) -> TaskPill {
        if node.running { return TaskPill(kind: .running, label: l10n.t(OrbitL10n.Common.running)) }
        if node.queued { return TaskPill(kind: .queued, label: l10n.t(OrbitL10n.Sessions.displayQueued)) }
        switch TaskStatus(rawValue: node.status) {
        case .done:       return TaskPill(kind: .done, label: l10n.t(OrbitL10n.Common.statusDone))
        case .inProgress: return TaskPill(kind: .inProgress, label: l10n.t(OrbitL10n.Common.statusInProgress))
        case .failed:     return TaskPill(kind: .failed, label: l10n.t(OrbitL10n.Common.statusFailed))
        case .cancelled:  return TaskPill(kind: .cancelled, label: l10n.t(OrbitL10n.Common.statusCancelled))
        case .open, nil:  return TaskPill(kind: .open, label: l10n.t(OrbitL10n.Common.statusOpen))
        }
    }

    /// Graph when the component has an edge, the list otherwise (`dependencyView`'s default).
    public static func prefersGraph(_ graph: TaskDependencyGraph) -> Bool { !graph.edges.isEmpty }

    /// The component as list rows, in the order the server gave them (`TaskDependencyList`).
    public static func dependencyRows(_ graph: TaskDependencyGraph, l10n: OrbitL10n = OrbitL10n(.en)) -> [TaskDependencyListRow] {
        let titles = Dictionary(graph.nodes.map { ($0.id, $0.title) }, uniquingKeysWith: { first, _ in first })
        var incoming: [String: [String]] = [:]
        var outgoing: [String: [String]] = [:]
        for edge in graph.edges {
            incoming[edge.targetTaskId, default: []].append(edge.sourceTaskId)
            outgoing[edge.sourceTaskId, default: []].append(edge.targetTaskId)
        }
        let direct = Set(incoming[graph.focusTaskId] ?? [])
        return graph.nodes.map { node in
            let prerequisites = (incoming[node.id] ?? []).compactMap { titles[$0] }.joined(separator: ", ")
            let targets = (outgoing[node.id] ?? []).compactMap { titles[$0] }.joined(separator: ", ")
            let relationships = [
                prerequisites.isEmpty ? "" : l10n.t(OrbitL10n.Projects.depListDependsOn, ["titles": .text(prerequisites)]),
                targets.isEmpty ? "" : l10n.t(OrbitL10n.Projects.depListRequiredBy, ["titles": .text(targets)]),
            ].filter { !$0.isEmpty }.joined(separator: " · ")
            let isFocus = node.id == graph.focusTaskId
            return TaskDependencyListRow(node: node, isFocus: isFocus,
                                         relationships: relationships.isEmpty
                                            ? l10n.taskDetail.noAdjacentRelationships : relationships,
                                         removable: !isFocus && direct.contains(node.id))
        }
    }

    /// The component in the project graph's terms, so the page draws it with the same layout and
    /// the same marks: every task a mark of its own — nothing folds around the task being read.
    public static func graphMarks(_ graph: TaskDependencyGraph) -> (marks: [ProjectGraphMark], edges: [ProjectGraphEdge]) {
        let marks = graph.nodes.map { node in
            ProjectGraphMark(kind: .task, id: node.id, title: node.title, taskId: node.id, status: node.status,
                             running: node.running, queued: node.queued)
        }
        let ids = Set(graph.nodes.map(\.id))
        let edges = graph.edges
            .filter { ids.contains($0.sourceTaskId) && ids.contains($0.targetTaskId) }
            .map { ProjectGraphEdge(sourceMarkId: $0.sourceTaskId, targetMarkId: $0.targetTaskId) }
        return (marks, edges)
    }

    /// Why the drawing may not be the whole component (`taskDependencyGraphTruncationState`).
    public static func truncationNotice(_ graph: TaskDependencyGraph, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let remaining = graph.collapsedGroups.filter { $0.hiddenCount > 0 }
        if remaining.contains(where: { ($0.cursor ?? "").isEmpty == false }) {
            return l10n.taskDetail.graphSnapshotLimit(maxDepth: graph.limits?.maxDepth,
                                                      maxNodes: graph.limits?.maxNodes,
                                                      maxEdges: graph.limits?.maxEdges)
        }
        if !remaining.isEmpty || graph.truncatedEdges { return l10n.taskDetail.graphLimitReached }
        return nil
    }

    // MARK: long text

    /// Whether a description or a comment is drawn folded, with `Show more` under it. Decided from
    /// the text, not from a measured height: a list row that measures itself to decide its own
    /// height is the self-sizing loop the transcript once froze on.
    public static func folds(_ text: String, lines: Int = 10, characters: Int = 600) -> Bool {
        text.count > characters || text.split(separator: "\n", omittingEmptySubsequences: false).count > lines
    }

    // MARK: inputs

    /// The browser's `humanSize`.
    public static func humanSize(_ bytes: Int) -> String {
        if bytes >= 1024 * 1024 { return String(format: "%.1f MB", Double(bytes) / (1024 * 1024)) }
        if bytes >= 1024 { return "\(Int((Double(bytes) / 1024).rounded())) KB" }
        return "\(bytes) B"
    }

    // MARK: attribution

    /// The four facts, in the browser's order, each the way `TaskAttributionBody` reads it.
    public static func attributionRows(_ view: TaskAttribution, l10n: OrbitL10n = OrbitL10n(.en)) -> [TaskAttributionRow] {
        [countsTowards(view, l10n: l10n), noticedIn(view, l10n: l10n), crossing(view, l10n: l10n),
         blockedBy(view, l10n: l10n)]
    }

    static func absent(_ label: String, _ reason: String?, l10n: OrbitL10n) -> TaskAttributionRow {
        let copy = l10n.taskDetail
        let text = reason.map { copy.absentReason[$0] ?? $0 } ?? copy.notReported
        return TaskAttributionRow(label: label, text: text, absent: true)
    }

    static func countsTowards(_ view: TaskAttribution, l10n: OrbitL10n = OrbitL10n(.en)) -> TaskAttributionRow {
        let copy = l10n.taskDetail
        guard let owning = view.owning else { return absent(copy.countsTowardsLabel, view.owningAbsentReason, l10n: l10n) }
        return TaskAttributionRow(label: copy.countsTowardsLabel, text: owning.title, tags: [owning.status],
                                  link: .project(owning.projectId))
    }

    static func noticedIn(_ view: TaskAttribution, l10n: OrbitL10n = OrbitL10n(.en)) -> TaskAttributionRow {
        let copy = l10n.taskDetail
        let discovery = view.discovery
        guard discovery.recorded else { return absent(copy.noticedInLabel, discovery.absentReason, l10n: l10n) }
        var lines: [String] = []
        if let project = discovery.project { lines.append(project.title) }
        if let trigger = discovery.triggerEvent { lines.append(copy.trigger(trigger)) }
        if let task = discovery.task { lines.append(copy.discoveryTask(task.title)) }
        if let session = discovery.session { lines.append(copy.discoverySession(session.title)) }
        let tag = discovery.authority == "EVIDENCE_ONLY" ? copy.evidenceOnly : discovery.authority
        let link: TaskAttributionRow.Link? = discovery.session.map { .session($0.sessionId) }
            ?? discovery.task.map { .task($0.taskId) }
            ?? discovery.project.map { .project($0.projectId) }
        return TaskAttributionRow(label: copy.noticedInLabel, text: lines.first ?? tag,
                                  tags: [tag], notes: Array(lines.dropFirst()), link: link)
    }

    static func crossing(_ view: TaskAttribution, l10n: OrbitL10n = OrbitL10n(.en)) -> TaskAttributionRow {
        let copy = l10n.taskDetail
        guard let crossing = view.crossing else { return absent(copy.crossingLabel, view.crossingAbsentReason, l10n: l10n) }
        var notes: [String] = []
        // A request to move the task reads as a move, as the browser's card reads it.
        let meanings = crossing.kind == "MOVE_TASK" ? copy.moveTaskStateMeaning : copy.crossingStateMeaning
        if let meaning = meanings[crossing.state] { notes.append(meaning) }
        if let from = crossing.from, let to = crossing.to { notes.append("\(from.title) → \(to.title)") }
        if let code = crossing.code { notes.append([code, crossing.requiredAction].compactMap { $0 }.joined(separator: " ")) }
        return TaskAttributionRow(label: copy.crossingLabel,
                                  text: copy.crossingStateLabel[crossing.state] ?? crossing.state,
                                  tags: [crossing.state], notes: notes)
    }

    static func blockedBy(_ view: TaskAttribution, timeZone: TimeZone = .current,
                          locale: Locale = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> TaskAttributionRow {
        let copy = l10n.taskDetail
        guard let blocker = view.blocker else { return absent(copy.blockedByLabel, view.blockerAbsentReason, l10n: l10n) }
        var notes = ["\(blocker.code ?? "UNKNOWN") · \(copy.blockerOwner(blocker.owner))"]
        if let when = formatted(blocker.nextCheckAt, timeZone: timeZone, locale: locale) {
            notes.append(copy.nextChecked(when))
        }
        return TaskAttributionRow(label: copy.blockedByLabel, text: blocker.requiredAction,
                                  tags: [blocker.kind], notes: notes)
    }

    // MARK: followed by

    /// The watches that name this task (`watchesFollowedBy`), live ones to list and how many ended.
    public static func followers(of taskID: String, in watches: [Watch]) -> (live: [Watch], ended: Int) {
        let key = PublicID.storageKey(taskID)
        let related = watches.filter { watch in
            watch.targets.contains { $0.targetKind == .task && PublicID.storageKey($0.targetResourceId) == key }
        }
        let live = related.filter { WatchStateMachine.isLive($0.state) }
        return (live, related.count - live.count)
    }

    /// The conditions Follow offers over one task, the web's default (`TASK_TERMINAL`) first.
    public static var followConditions: [WatchPredicate] { WatchEditing.conditions(for: .task) }

    /// The deadlines Follow offers (the web's `TTL_CHOICES`), and the one it starts on.
    public static var followDeadlines: [Int] { WatchEditing.deadlineChoices }
    public static var defaultFollowDeadline: Int { WatchLimits.defaultTtlSeconds }

    /// What the toast says once a Follow went through.
    public static func followedToast(_ watch: Watch, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        watch.state == .matched ? l10n.taskDetail.followMatchedAtOnce : l10n.taskDetail.following
    }

    // MARK: smart model selection (docs/model-routing-design.md §9)

    /// The tiers a task can be suggested at (`task.modelHint`, §3.1), smallest first.
    public static let modelHintLevels = ["S", "M", "L", "XL"]

    /// One row of the Suggested picker: nil is No suggestion.
    public struct ModelHintPick: Equatable, Sendable, Identifiable {
        public let value: String?
        public let label: String
        public let detail: String
        public var id: String { value ?? "" }
    }

    /// A tier as the picker names it — `M · Sonnet 5.5 · medium` — or the bare tier where the server
    /// could not resolve it to a model (`modelHintLabel`).
    public static func modelHintLabel(_ level: String, options: [ModelHintOption]?) -> String {
        let option = options?.first { $0.level == level }
        return [level, option?.label, option?.effort]
            .compactMap { $0 }
            .filter { !$0.isEmpty }
            .joined(separator: " · ")
    }

    /// No suggestion, then each tier with the model and effort it runs as for this task and the work
    /// it is for. Which model a tier is comes from the server alone (`modelHintOptions`).
    public static func modelHintPicks(_ options: [ModelHintOption]?, l10n: OrbitL10n = OrbitL10n(.en)) -> [ModelHintPick] {
        let copy = l10n.taskDetail
        return [ModelHintPick(value: nil, label: copy.noSuggestion, detail: copy.noSuggestionDetail)]
            + modelHintLevels.map { level in
                ModelHintPick(value: level, label: modelHintLabel(level, options: options),
                              detail: copy.modelHintDetail[level] ?? "")
            }
    }

    /// A tier's name as a menu item: every space but the one after a `·` no-break, so where an
    /// iOS menu (about 190 pt of text) has to wrap it, it wraps after a dot — and, since it will not
    /// leave one word alone on the last line, not inside the model's name either.
    public static func menuTitle(_ label: String) -> String {
        label.replacingOccurrences(of: " ", with: "\u{00A0}")
            .replacingOccurrences(of: "\u{00A0}·\u{00A0}", with: "\u{00A0}· ")
    }

    /// The grey line under the picker: the coordinator's reason, while there is a tier it argues for.
    public static func modelHintNote(_ task: TaskItem, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let hint = task.modelHint, !hint.isEmpty,
              let reason = task.modelHintReason, !reason.isEmpty else { return nil }
        return l10n.taskDetail.coordinatorReason(reason)
    }

    /// A tier picked here is the person's own, so the coordinator's reason goes with the tier it was
    /// written for; No suggestion (nil) clears both — the browser's `{ modelHint, modelHintReason: null }`.
    public static func modelHintRequest(_ level: String?) -> UpdateTaskRequest {
        UpdateTaskRequest(modelHint: level.map { .set($0) } ?? .clear, modelHintReason: .clear)
    }

    /// The decision behind a run, when it named a tier. A route with no tier routed nothing, and
    /// with the account's switch off (the default) there is none: runs read as before routing.
    public static func runRoute(_ session: SessionRef, smartSelection: Bool) -> TaskRunRoute? {
        guard smartSelection, let route = session.route, let level = route.level, !level.isEmpty else { return nil }
        return route
    }

    /// A model id by the name the catalogues give it (`modelLabel` / `catalogModelLabel`): the
    /// picker's own tiers first, then the runners' catalogues in the order given, then a configured
    /// provider's own list, else the id itself.
    public static func modelLabel(_ model: String, options: [ModelHintOption]?, catalogs: [RunnerModelCatalog],
                                  configured: [ConfiguredProvider]?) -> String {
        if let label = options?.first(where: { $0.model == model })?.label, !label.isEmpty { return label }
        for catalog in catalogs {
            for provider in ["claude", "codex", "kimi", "opencode", "antigravity"] {
                let rows: [ModelOption] = catalog.models(for: provider) ?? []
                if let name = rows.first(where: { $0.id == model })?.name { return name }
            }
        }
        return AgentDefaults.friendlyName(model, catalog: nil, configured: configured)
    }

    /// What a routed run was (or would have been) put on: `Opus 5.5 · high`.
    public static func routePick(_ route: TaskRunRoute, modelLabel: (String) -> String) -> String {
        [route.model.map(modelLabel) ?? route.provider, route.effort ?? ""]
            .filter { !$0.isEmpty }
            .joined(separator: " · ")
    }

    /// What the run ran on — `Sonnet 5.5 · medium` — from its own row, or from the pick for a run on
    /// it that has not been claimed yet; nil while neither says.
    public static func runModelLine(_ session: SessionRef, smartSelection: Bool,
                                    modelLabel: (String) -> String, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let applied = runRoute(session, smartSelection: smartSelection)?.applied == true
        let ranOn = nonEmpty(session.model) ?? (applied ? nonEmpty(session.route?.model) : nil)
        guard let ranOn else { return nil }
        let ranAt = nonEmpty(session.effort) ?? (applied ? nonEmpty(session.route?.effort) : nil)
        return "\(modelLabel(ranOn)) · \(ranAt ?? l10n.taskDetail.defaultEffort)"
    }

    /// A routed run's tier tag: `✦ M`, and `✦ L ↑` when the run before it failed and moved it up.
    public static func routeTierTag(_ route: TaskRunRoute) -> String {
        "✦ \(route.level ?? "")\(route.escalated ? " ↑" : "")"
    }

    /// The Why's last line: the policy that decided, and when — from the decision itself.
    public static func routeWhyFooter(_ route: TaskRunRoute, timeZone: TimeZone = .current,
                                      locale: Locale = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let decided = formatted(route.decidedAt, timeZone: timeZone, locale: locale) ?? route.decidedAt
        return ([l10n.t(OrbitL10n.Projects.taskRoutePolicy, ["version": .text(String(route.policyVersion))]),
                 l10n.t(OrbitL10n.Projects.taskRouteDecided, ["time": .text(decided)])]
                + (route.escalated ? [l10n.taskDetail.usageLimitNote] : []))
            .joined(separator: " · ")
    }

    private static func nonEmpty(_ value: String?) -> String? {
        guard let value, !value.isEmpty else { return nil }
        return value
    }
}

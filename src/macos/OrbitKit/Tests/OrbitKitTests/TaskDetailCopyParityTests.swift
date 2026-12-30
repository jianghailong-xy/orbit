import Foundation
import XCTest
@testable import OrbitKit

/// The task detail page says the browser's words. Both ends read them from the shared catalog
/// (`src/shared/locales`), so this checks that every key `TaskDetailCopy` reads is the key the web
/// source it was ported from reads — `t('projects.taskNow')` there, `OrbitL10n.Projects.taskNow`
/// here — that the English the page renders is still the sentence it was, and that the Simplified
/// Chinese catalog draws the page in Chinese.
///
/// Deliberately not compared: the section counts (the web writes `Runs (1)`, the phone draws the
/// count beside the heading), and the comment box's placeholder (the web's names a desktop
/// shortcut, which a phone does not have). Native-only keys (the picker's Add prerequisite, the
/// graph's snapshot note, a task with no title) are listed in `nativeOnly`.
///
/// A missing counterpart is a FAILURE, never an `XCTSkip`.
final class TaskDetailCopyParityTests: XCTestCase {

    private static let panel = "src/web/src/components/TaskDetailPanel.tsx"
    private static let evidence = "src/web/src/components/TaskEvidence.tsx"
    private static let schedule = "src/web/src/components/TaskScheduleEditor.tsx"
    private static let acceptance = "src/web/src/pages/TaskDetailPage.tsx"
    private static let inputs = "src/web/src/components/TaskInputs.tsx"
    private static let attributionCard = "src/web/src/components/TaskAttributionCard.tsx"
    private static let attribution = "src/web/src/lib/attribution.ts"
    private static let followedBy = "src/web/src/components/WatchRelations.tsx"
    private static let watchEditor = "src/web/src/components/WatchEditor.tsx"
    private static let dependencyList = "src/web/src/components/TaskDependencyList.tsx"
    private static let sharedTask = "src/web/src/pages/SharedTaskPage.tsx"
    private static let workspace = "src/web/src/components/WorkspaceView.tsx"

    private static let nativeCopy = ["src/macos/OrbitKit/Sources/OrbitKit/App/TaskDetailPage.swift",
                                     "src/macos/OrbitKit/Sources/OrbitKit/App/TaskDetailAgentFirst.swift"]

    /// Keys only the native page reads: the web has no picker sheet, no snapshot note under its graph,
    /// and never draws a task without its title.
    private static let nativeOnly = ["projects.depAddPrerequisite", "projects.depSnapshotLimit",
                                     "projects.depSnapshotLimitEdges", "projects.taskUntitled", "settings.statusNotSet"]

    private struct Missing: Error, CustomStringConvertible {
        let file: String
        var description: String {
            "\(file) was not found above this test file. The native task page is one half of a pair; if the web "
                + "half moved, move this check with it rather than deleting it."
        }
    }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
                    .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw Missing(file: relative)
    }

    private static func swiftName(_ key: String) -> String {
        let parts = key.split(separator: ".")
        return "OrbitL10n.\(parts[0].prefix(1).uppercased() + parts[0].dropFirst()).\(parts[1])"
    }

    /// `file` reads each key (`'ns.key'`) and the native copy reads it as `OrbitL10n.Ns.key`.
    private func assertShared(_ keys: [String], in file: String, line: UInt = #line) throws {
        let web = try source(file)
        let native = try Self.nativeCopy.map(source).joined(separator: "\n")
        for key in keys {
            XCTAssertTrue(web.contains("'\(key)'"), "\(file) no longer reads \(key)", line: line)
            XCTAssertTrue(native.contains(Self.swiftName(key)), "TaskDetailCopy no longer reads \(Self.swiftName(key))",
                          line: line)
        }
    }

    // MARK: every key has its counterpart

    /// Every key the native copy reads is read by one of the web sources the page was ported from,
    /// or is one of the few the native page alone says.
    func testEveryKeyTheNativePageReadsIsTheWebsOrNamedNativeOnly() throws {
        let native = try Self.nativeCopy.map(source).joined(separator: "\n")
        let webFiles = [Self.panel, Self.evidence, Self.schedule, Self.acceptance, Self.inputs, Self.attributionCard, Self.attribution,
                        Self.followedBy, Self.watchEditor, Self.dependencyList, Self.sharedTask, Self.workspace,
                        "src/web/src/components/TaskStatusPill.tsx", "src/web/src/lib/timeWords.ts",
                        "src/web/src/components/Transcript.tsx"]
        let web = try webFiles.map(source).joined(separator: "\n")
        let regex = try NSRegularExpression(pattern: "OrbitL10n\\.([A-Z]\\w*)\\.(\\w+)")
        let range = NSRange(native.startIndex..., in: native)
        var keys = Set<String>()
        for match in regex.matches(in: native, range: range) {
            let ns = String(native[Range(match.range(at: 1), in: native)!])
            let name = String(native[Range(match.range(at: 2), in: native)!])
            keys.insert(ns.prefix(1).lowercased() + ns.dropFirst() + "." + name)
        }
        XCTAssertGreaterThan(keys.count, 150, "the native copy reads its words from the catalog")
        for key in keys.sorted() where !Self.nativeOnly.contains(key) {
            XCTAssertTrue(web.contains("'\(key)'"), "no web source of the task page reads \(key)")
        }
        for key in Self.nativeOnly {
            XCTAssertTrue(native.contains(Self.swiftName(key)), "\(key) is listed native-only but no longer read")
            let parts = key.split(separator: ".")
            for locale in ["en", "zh-Hans"] {
                let catalog = try source("src/shared/locales/\(locale)/\(parts[0]).json")
                XCTAssertTrue(catalog.contains("\"\(parts[1])\":"), "\(key) is missing from the \(locale) catalog")
            }
        }
    }

    // MARK: the panel

    func testTheSectionHeadingsAndTheDetailsLabels() throws {
        try assertShared(["projects.taskNow", "projects.taskDoneMeans", "projects.taskInPlan", "projects.taskRunsWith",
                          "projects.taskActivity", "projects.taskDelivered", "projects.taskEvidenceTitle",
                          "projects.taskAssignee", "sessions.pickerProvider", "sessions.pickerModel",
                          "projects.taskListLabel", "sessions.transcriptCapacityRunNow", "projects.taskHintNothingStarts"],
                         in: Self.panel)
        XCTAssertEqual([TaskDetailCopy.nowHeading, TaskDetailCopy.doneMeansHeading, TaskDetailCopy.planHeading,
                        TaskDetailCopy.runsWithHeading, TaskDetailCopy.activityHeading, TaskDetailCopy.deliveredHeading,
                        TaskDetailCopy.evidenceHeading],
                       ["Now", "Done means", "In the plan", "Runs with", "Activity", "Delivered", "Evidence"])
        XCTAssertEqual([TaskDetailCopy.assigneeLabel, TaskDetailCopy.providerLabel, TaskDetailCopy.modelLabel,
                        TaskDetailCopy.listLabel, TaskDetailCopy.runNow], ["Assignee", "Provider", "Model", "List", "Run now"])
        XCTAssertEqual(TaskDetailCopy.nothingStartsThisTask,
                       "Nothing starts this task by itself: auto-run needs a prerequisite or a project, and it has neither.")
    }

    /// The page led by the run (docs/mocks/task-detail-agent-first): every word the native page says
    /// in its new blocks, as the web panel reads it.
    func testTheRunLedPageSaysTheBrowsersWords() throws {
        try assertShared(["projects.taskBrief", "projects.taskHideGraph", "projects.taskShowGraph", "projects.taskRunAgain",
                          "projects.taskChangesNextRun", "projects.taskToTheRun", "projects.taskComment",
                          "projects.taskSentToRun", "projects.taskMessageAgent", "projects.taskMessageTheAgent",
                          "projects.taskAgentWorking", "projects.taskTheAgentWorking",
                          "projects.taskFiled", "projects.taskFiledBy", "projects.taskFiledFrom", "projects.taskFiledByFrom",
                          "projects.taskFiledFromHint", "projects.taskPlanNothingBlocks", "projects.taskPlanPrerequisiteDone",
                          "projects.taskPlanPrerequisitesDone", "projects.taskPlanWaits", "projects.taskPlanWaitMore",
                          "projects.taskElapsedUnderMinute",
                          "projects.taskStartedAt", "projects.taskLastProgress", "projects.taskStep", "projects.taskStepOf"],
                         in: Self.panel)
        try assertShared(["projects.taskEvidenceAccepted", "projects.taskEvidenceSentBack", "projects.taskEvidenceAwaiting",
                          "projects.taskEvidenceByYou", "projects.taskEvidenceByAgent", "projects.taskEvidenceSubmittedAt",
                          "projects.taskNotProven", "projects.taskEvidenceShowAll", "projects.taskEvidenceDetails",
                          "projects.taskEvidenceRuns", "projects.taskEvidenceAttachments", "projects.taskEvidenceArtifacts",
                          "projects.taskEvidenceCommits", "projects.taskEvidenceNoteTitle", "projects.taskEvidenceClaimTitle",
                          "projects.taskEvidenceFilesTitle", "projects.taskEvidenceCommitsTitle", "projects.taskEvidenceRunsTitle",
                          "projects.taskEvidenceMetaSubmitted", "projects.taskEvidenceToolCall", "projects.taskEvidenceCommit",
                          "projects.taskEvidenceArtifact", "projects.taskEvidenceFile"], in: Self.evidence)
        XCTAssertEqual([TaskDetailCopy.briefHeading, TaskDetailCopy.hideGraph, TaskDetailCopy.showGraph,
                        TaskDetailCopy.runAgain, TaskDetailCopy.toTheRun, TaskDetailCopy.comment, TaskDetailCopy.sentToTheRun],
                       ["Brief for the agent", "Hide graph", "Show graph", "Run again", "To the run", "Comment",
                        "Sent to the run"])
        XCTAssertEqual(TaskDetailCopy.changesApplyToNextRun,
                       "Changes apply to the next run. The run going now keeps what it started with.")
        XCTAssertEqual(TaskDetailCopy.messageWhileItWorks("orbit"), "Message orbit while it works…")
        XCTAssertEqual(TaskDetailCopy.messageWhileItWorks(nil), "Message the agent while it works…")
        XCTAssertEqual(TaskDetailCopy.isWorking("orbit"), "orbit is working")
        XCTAssertEqual(TaskDetailCopy.isWorking(nil), "The agent is working")
        let en = OrbitL10n(.en).taskDetail
        XCTAssertEqual(en.notProven, "Not proven")
        XCTAssertEqual(en.startedAt("Dec 9, 5:10 AM"), "Started Dec 9, 5:10 AM")
        XCTAssertEqual(en.lastProgress("Dec 9, 5:10 AM"), "Last progress Dec 9, 5:10 AM")
        let filed = en.filed(by: "orbit", from: "Plan")
        XCTAssertEqual(filed.map(\.plainText).joined(), "Filed by orbit from Plan")
        XCTAssertEqual(filed.first, .tag(0, [.text("Filed")]), "Filed is the bold run")
        XCTAssertEqual(filed.last, .tag(1, [.text("Plan")]), "the session is the link")
        XCTAssertEqual(en.filed(by: nil, from: nil), [.tag(0, [.text("Filed")])])
    }

    /// The panel shows no money, and neither does the page: the header's model line and the live run's
    /// line end at the model.
    func testTheRunLedPageShowsNoMoneyAsTheBrowserShowsNone() throws {
        let web = try source(Self.panel)
        XCTAssertTrue(web.contains("{latestModel && <span className=\"tdp-meta-item muted\">{modelLabel(latestModel)}</span>}"))
        XCTAssertTrue(web.contains("t('projects.taskStartedAt', { time: when(liveRun.createdAt) }), "
                                   + "liveRun.model ? modelLabel(liveRun.model) : null,"),
                      "the live run's line: Started, then the model, and nothing after it")
        XCTAssertFalse(web.contains("costUsd"), "the web panel reads no run's cost")
        for file in ["OrbitKit/Sources/OrbitKit/App/TaskDetailPage.swift",
                     "OrbitKit/Sources/OrbitKit/App/TaskDetailAgentFirst.swift",
                     "OrbitKit/Sources/OrbitKit/App/TaskRunCard.swift",
                     "OrbitKit/Sources/OrbitKit/App/TaskLanding.swift",
                     "OrbitApp/Sources/OrbitApp/Views/TasksView.swift"] {
            let native = try source("src/macos/" + file)
            XCTAssertFalse(native.contains("costUsd") || native.contains("costLabel") || native.contains("totalCost"),
                           "\(file) reads no run's cost either")
        }
    }

    /// The run pins, engine first (board 6): the Engine field's label and its unpinned choice, the
    /// Provider field's "Engine default" and what it stands for on each engine, and the groups of
    /// credentials under it — the web panel's words.
    func testTheEnginePinSaysWhatTheWebsSays() throws {
        try assertShared(["sessions.listEngine", "projects.taskAssigneeOwn", "projects.taskAssigneeEngine",
                          "sessions.approvalSettingsEngineDefault", "projects.taskEngineDefaultOf"], in: Self.panel)
        XCTAssertEqual([TaskDetailCopy.engineLabel, TaskDetailCopy.assigneesEngine, TaskDetailCopy.engineDefault],
                       ["Engine", "Assignee's", "Engine default"])
        let en = OrbitL10n(.en).taskDetail
        XCTAssertEqual(en.assigneesEngine("Claude Code"), "Assignee's · Claude Code")
        XCTAssertEqual(en.engineDefault("runner sign-in"), "Engine default · runner sign-in")
        // What "Engine default" stands for: the first DeepSeek key, OpenCode's own sign-in, the runner's.
        XCTAssertEqual(TaskRunPin.engineDefaultLabel(engine: "dsh", firstDeepSeekKey: nil, runnerName: nil), "first DeepSeek key")
        XCTAssertEqual(TaskRunPin.engineDefaultLabel(engine: "dsh", firstDeepSeekKey: "DeepSeek 2", runnerName: nil), "DeepSeek 2")
        XCTAssertEqual(TaskRunPin.engineDefaultLabel(engine: "opencode", firstDeepSeekKey: nil, runnerName: "hpc"),
                       "OpenCode's own sign-in")
        XCTAssertEqual(TaskRunPin.engineDefaultLabel(engine: "claude", firstDeepSeekKey: nil, runnerName: "hpc"), "sign-in on hpc")
        XCTAssertEqual(TaskRunPin.engineDefaultLabel(engine: "codex", firstDeepSeekKey: nil, runnerName: nil), "runner sign-in")
        let web = try source(Self.panel)
        for key in ["projects.taskOpenCodeSignIn", "projects.taskSignInOn", "projects.taskRunnerSignIn",
                    "settings.pageAccountPools", "projects.taskYourDeepSeekKeys", "projects.taskYourKeys"] {
            XCTAssertTrue(web.contains("t('\(key)'"), "the panel no longer reads \(key)")
        }
        let native = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/TasksView.swift")
        for piece in ["Section(l10n.t(OrbitL10n.Settings.pageAccountPools))",
                      "Section(l10n.t(pin.runEngine == \"dsh\" ? OrbitL10n.Projects.taskYourDeepSeekKeys : OrbitL10n.Projects.taskYourKeys))",
                      "Text(l10n.taskDetail.engineDefault(engineDefault))",
                      "ForEach(pin.engineChoices, id: \\.self) { engine in"] {
            XCTAssertTrue(native.contains(piece), "the task's pins lost `\(piece)`")
        }
    }

    func testTheDependenciesWords() throws {
        try assertShared(["projects.taskNoDependencies", "projects.taskAutoRunLabel", "projects.taskViewGraph",
                          "projects.taskPrerequisiteFailed", "projects.taskPrerequisitesComplete",
                          "projects.taskConnectedLoaded", "projects.taskSharedConnected", "projects.taskGraphLimitReached"],
                         in: Self.panel)
        try assertShared(["projects.depListCurrent", "projects.depListNoRelations", "projects.depRemoveTitle",
                          "projects.depRemoveDetail", "projects.taskRemove", "projects.depListDependsOn",
                          "projects.depListRequiredBy", "projects.depRemoveLabel"], in: Self.dependencyList)
        XCTAssertEqual(TaskDetailCopy.failedPrerequisites(1),
                       "A direct prerequisite failed or was cancelled — resolve it before running.")
        XCTAssertEqual(TaskDetailCopy.failedPrerequisites(2),
                       "2 direct prerequisites failed or were cancelled — resolve them before running.")
        XCTAssertEqual(TaskDetailCopy.completedPrerequisites(23, of: 29),
                       "23 of 29 direct prerequisites complete. All are required.")
        XCTAssertEqual(TaskDetailCopy.dependencySummary(connected: 23, loaded: true, upstream: 29, downstream: 31),
                       "23 connected loaded · 29 upstream · 31 downstream")
        XCTAssertEqual(TaskDetailCopy.dependencySummary(connected: 23, loaded: false, upstream: 29, downstream: 31),
                       "23 connected · 29 upstream · 31 downstream")
        XCTAssertEqual(TaskDetailCopy.graphSnapshotLimit(maxDepth: 23, maxNodes: 29, maxEdges: 31),
                       "The initial snapshot is limited to 23 hops or 29 tasks or 31 relationships.")
        XCTAssertEqual(TaskDetailCopy.graphSnapshotLimit(maxDepth: nil, maxNodes: nil, maxEdges: nil),
                       "The initial snapshot is limited to 8 hops or 100 tasks.")
        XCTAssertEqual(TaskDetailCopy.addPrerequisite, "Add prerequisite")
        XCTAssertEqual(OrbitL10n(.en).taskDetail.removePrerequisiteLabel("Ship"), "Remove Ship as a prerequisite")
    }

    func testLongTextFoldsWithTheSharedPagesWords() throws {
        try assertShared(["sessions.messageShowMore", "common.showLess"], in: Self.sharedTask)
        XCTAssertEqual([TaskDetailCopy.showMore, TaskDetailCopy.showLess], ["Show more", "Show less"])
    }

    // MARK: start at

    func testTheStartAtWords() throws {
        try assertShared(["projects.scheduleStartAt", "projects.scheduleStartSave", "projects.scheduleStartCancel",
                          "projects.scheduleStartSaved", "projects.scheduleStartCancelled", "projects.scheduleStartOptional",
                          "projects.scheduleStartUnreadable", "projects.scheduleStartHint"], in: Self.schedule)
        XCTAssertEqual(TaskDetailCopy.startAtLabel, "Start at")
        XCTAssertEqual(TaskDetailCopy.scheduleHint(startingOn: "Sep 27, 9:00 AM"),
                       "Starts once, on Sep 27, 9:00 AM, in your own time zone. Run now starts immediately and clears "
                        + "this scheduled start.")
    }

    // MARK: the project line

    func testTheCancelledProjectNote() throws {
        try assertShared(["projects.taskProjectCancelledNote"], in: Self.panel)
        XCTAssertFalse(TaskDetailCopy.projectCancelledNote.isEmpty)
    }

    // MARK: acceptance

    func testTheAcceptanceWords() throws {
        try assertShared(["projects.taskAcceptanceEmpty", "projects.taskAcceptanceHint", "projects.taskAcceptanceIncomplete",
                          "projects.taskAcceptanceNotInteger", "projects.taskStartCriteria", "projects.taskAcceptanceAutomatic",
                          "projects.taskAcceptancePlaceholder", "projects.taskAcceptanceCommandExample",
                          "sessions.composerMenuCommand", "projects.taskAcceptanceExits", "common.edit",
                          "projects.taskAcceptanceSave", "common.cancel", "projects.taskAcceptanceSaved"], in: Self.acceptance)
        XCTAssertEqual(TaskDetailCopy.acceptanceCommandPlaceholder, "e.g. npm test -w @orbit/web")
        XCTAssertEqual(TaskDetailCopy.acceptanceCommandLabel, "Command")
        XCTAssertEqual([TaskDetailCopy.edit, TaskDetailCopy.cancel], ["Edit", "Cancel"])
    }

    // MARK: inputs

    func testTheInputsWords() throws {
        try assertShared(["projects.taskInputsTitle", "projects.taskInputsHint", "projects.taskInputAdd",
                          "projects.taskInputRemoveTitle", "projects.taskInputRemoveDetail", "projects.taskRemove",
                          "projects.taskInputRemove"], in: Self.inputs)
        XCTAssertEqual(OrbitL10n(.en).taskDetail.inputsHeading(count: 3), "Inputs (3)")
        XCTAssertEqual(TaskDetailCopy.remove, "Remove")
    }

    // MARK: attribution

    func testTheAttributionWords() throws {
        try assertShared(["projects.taskAttrCountsTowards", "projects.taskAttrNoticedIn", "projects.taskAttrCrossing",
                          "projects.taskAttrBlockedBy", "projects.taskAttrCard", "projects.taskAttrNotReported",
                          "projects.taskAttrEvidenceOnly", "projects.taskAttrTriggerEvent", "projects.taskAttrLoadFailed",
                          "projects.taskAttrTask", "projects.taskAttrSession", "projects.taskAttrUntitled",
                          "projects.taskAttrOwner", "projects.taskAttrNextChecked"], in: Self.attributionCard)
        let keyTables = [TaskDetailCopy.absentReasonKey, TaskDetailCopy.crossingStateLabelKey,
                         TaskDetailCopy.crossingStateMeaningKey, TaskDetailCopy.moveTaskStateMeaningKey]
        try assertShared(keyTables.flatMap { $0.values }, in: Self.attribution)
        // Each code maps to the key the web's table maps it to.
        let lib = try source(Self.attribution)
        for table in keyTables {
            for (code, key) in table {
                XCTAssertTrue(lib.contains("\(code): '\(key)'"), "attribution.ts maps \(code) elsewhere than \(key)")
            }
        }
        XCTAssertEqual(TaskDetailCopy.absentReasonKey.count, 4)
        XCTAssertEqual(Set(TaskDetailCopy.crossingStateLabelKey.keys), ["PENDING", "APPROVED", "DENIED", "APPLIED"])
        XCTAssertEqual(Set(TaskDetailCopy.moveTaskStateMeaningKey.keys), ["PENDING", "APPROVED", "DENIED", "APPLIED"])
        let en = OrbitL10n(.en).taskDetail
        XCTAssertEqual([TaskDetailCopy.countsTowardsLabel, TaskDetailCopy.noticedInLabel],
                       ["Counts towards", "Noticed in"])
        XCTAssertEqual(en.trigger("push"), "Trigger push")
        XCTAssertEqual(en.discoveryTask("Ship"), "Task: Ship")
        XCTAssertEqual(en.blockerOwner("orbit"), "owner orbit")
        XCTAssertEqual(en.nextChecked("Oct 3"), "Next checked Oct 3")
    }

    // MARK: followed by

    func testTheFollowedByWords() throws {
        try assertShared(["projects.watchFollowedBy", "projects.watchFollowedByCount", "projects.watchFollowTask",
                          "projects.watchLoading", "projects.watchLoadFailed", "projects.watchNoneOnTask"],
                         in: Self.followedBy)
        try assertShared(["projects.watchFollow", "sessions.transcriptTasksWatching", "projects.watchEditorWaitUntil",
                          "projects.watchNounTask", "projects.watchEditorThen", "projects.watchEditorNotify",
                          "projects.watchEditorStopAfter", "projects.watchEditorExpires", "projects.watchEditorAlreadyTrue",
                          "projects.watchEditorFollowing"], in: Self.watchEditor)
        XCTAssertEqual(OrbitL10n(.en).taskDetail.followedByHeading(count: 2), "Followed by (2)")
        XCTAssertEqual(TaskDetailCopy.followTask, "\(TaskDetailCopy.follow) task", "the sheet's title for one task")
        XCTAssertEqual(TaskDetailCopy.waitUntilTheTask, "Wait until the task…")
        XCTAssertEqual(TaskDetailCopy.followDeadlineHint,
                       "If the condition has not held by then, the watch expires. Pausing does not stop this clock.")
    }

    // MARK: smart model selection (docs/model-routing-design.md §9)

    func testTheSuggestedPickersWords() throws {
        try assertShared(["projects.taskSuggested", "projects.taskHintNone", "projects.taskHintNoneDetail",
                          "projects.taskCoordinatorReason", "projects.taskSmartSelection"]
                            + TaskDetailCopy.modelHintDetailKey.values, in: Self.panel)
        XCTAssertEqual(Set(TaskDetailCopy.modelHintDetailKey.keys), Set(TaskDetailLogic.modelHintLevels))
        let web = try source(Self.panel)
        XCTAssertTrue(web.contains("export const MODEL_HINT_LEVELS: readonly ModelHintLevel[] = ['S', 'M', 'L', 'XL'];"))
        XCTAssertTrue(web.contains("body: { modelHint, modelHintReason: null }"),
                      "a pick by hand clears the coordinator's reason with it")
        XCTAssertEqual(TaskDetailCopy.coordinatorReason("small fix"), "Coordinator: small fix")
    }

    func testTheRunsSayWhatEachRunWasRoutedToAndWhy() throws {
        try assertShared(["projects.taskDefaultEffort", "projects.taskRouteWould", "projects.taskRouteWhy",
                          "projects.taskRoutePolicy", "projects.taskRouteDecided", "projects.taskRouteUsageLimit"],
                         in: Self.panel)
        XCTAssertEqual(TaskDetailCopy.wouldHavePicked("Opus 5.5", level: "L"), "✦ Smart selection would have picked Opus 5.5 (L)")
        XCTAssertEqual(TaskDetailCopy.why("Opus 5.5"), "Why Opus 5.5")
        let route = TaskRunRoute(level: "L", provider: "claude", model: "claude-opus-5-5", effort: "high", applied: true,
                                 escalated: true, reasons: [], policyVersion: 23,
                                 decidedAt: "2026-10-03T02:24:00.000Z")
        XCTAssertEqual(TaskDetailLogic.routeTierTag(route), "✦ L ↑")
        let footer = TaskDetailLogic.routeWhyFooter(route, timeZone: TimeZone(identifier: "UTC")!,
                                                    locale: Locale(identifier: "en_US"))
        // ICU puts a narrow no-break space before AM/PM, as the browser's `toLocaleString` does.
        XCTAssertEqual(footer.replacingOccurrences(of: "\u{202F}", with: " "),
                       "Policy v23 · decided Oct 3, 2:24 AM · \(TaskDetailCopy.usageLimitNote)")
    }

    func testTheComposersModelMenuSaysWhyItIsThisModel() throws {
        try assertShared(["sessions.pickerSmartTier", "sessions.pickerSmartNote", "sessions.pickerOpenTask",
                          "sessions.pickerPickedBySmart"], in: Self.workspace)
        XCTAssertEqual(TaskDetailCopy.pickedBySmartSelection(tier: "L"),
                       OrbitL10n(.en).t(OrbitL10n.Sessions.pickerSmartTier, ["level": .text("L")]))
        let web = try source(Self.workspace)
        // Only while the chip still shows the pick (`ComposerLogic.smartRoute`).
        XCTAssertTrue(web.contains("selected?.taskId && route?.applied && route.level && route.model === shownModel ? route : null"))
    }

    // MARK: Simplified Chinese

    /// The same page in Simplified Chinese: every word comes from the zh-Hans catalog, not English.
    func testThePageRendersInSimplifiedChinese() {
        let zh = OrbitL10n(.zhHans)
        let words = zh.taskDetail
        let pairs: [(String, String)] = [
            (words.nowHeading, OrbitL10n.Projects.taskNow),
            (words.doneMeansHeading, OrbitL10n.Projects.taskDoneMeans),
            (words.planHeading, OrbitL10n.Projects.taskInPlan),
            (words.activityHeading, OrbitL10n.Projects.taskActivity),
            (words.runAgain, OrbitL10n.Projects.taskRunAgain),
            (words.noDependencies, OrbitL10n.Projects.taskNoDependencies),
            (words.addPrerequisite, OrbitL10n.Projects.depAddPrerequisite),
            (words.acceptanceEmpty, OrbitL10n.Projects.taskAcceptanceEmpty),
            (words.followTask, OrbitL10n.Projects.watchFollowTask),
            (words.attributionHeading, OrbitL10n.Projects.taskAttrCard),
            (words.usageLimitNote, OrbitL10n.Projects.taskRouteUsageLimit),
        ]
        for (rendered, key) in pairs {
            XCTAssertEqual(rendered, zh.t(key), key)
            XCTAssertNotEqual(rendered, OrbitL10n(.en).t(key), "\(key) is still English in zh-Hans")
        }
        XCTAssertEqual(words.isWorking("orbit"), zh.t(OrbitL10n.Projects.taskAgentWorking, ["name": .text("orbit")]))
        XCTAssertNotEqual(words.isWorking("orbit"), TaskDetailCopy.isWorking("orbit"))
        XCTAssertEqual(words.failedPrerequisites(2),
                       zh.t(OrbitL10n.Projects.taskPrerequisiteFailed, ["count": .number(2)]))
        XCTAssertNotEqual(words.failedPrerequisites(2), TaskDetailCopy.failedPrerequisites(2))
        XCTAssertEqual(words.absentReason["NO_DISCOVERY_RECORDED"], zh.t(OrbitL10n.Projects.taskAttrNoDiscovery))
        XCTAssertNotEqual(words.absentReason["NO_DISCOVERY_RECORDED"], TaskDetailCopy.absentReason["NO_DISCOVERY_RECORDED"])
    }
}

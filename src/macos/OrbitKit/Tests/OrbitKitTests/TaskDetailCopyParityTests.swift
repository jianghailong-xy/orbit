import Foundation
import XCTest
@testable import OrbitKit

/// The task detail page says the browser's words. Every constant in `TaskDetailCopy` is looked up in
/// the web source it was ported from — anchored on the markup or the declaration around it, so a
/// comment that happens to contain the sentence cannot satisfy the check — with string
/// concatenations joined and runs of whitespace read as one space (JSX wraps its text).
///
/// A sentence with values in it is rendered with sentinel numbers and the sentinels are replaced by
/// the web's own interpolations, so the whole sentence has to match, not the words around a number.
///
/// Deliberately not compared: the section counts (the web writes `Runs (1)`, the phone draws the
/// count beside the heading), and the comment box's placeholder (the web's names a desktop
/// shortcut, which a phone does not have).
///
/// A missing counterpart is a FAILURE, never an `XCTSkip`.
final class TaskDetailCopyParityTests: XCTestCase {

    private static let panel = "src/web/src/components/TaskDetailPanel.tsx"
    private static let schedule = "src/web/src/components/TaskScheduleEditor.tsx"
    private static let acceptance = "src/web/src/pages/TaskDetailPage.tsx"
    private static let inputs = "src/web/src/components/TaskInputs.tsx"
    private static let attributionCard = "src/web/src/components/TaskAttributionCard.tsx"
    private static let attribution = "src/web/src/lib/attribution.ts"
    private static let crossingsCard = "src/web/src/components/ProjectCrossingsCard.tsx"
    private static let followedBy = "src/web/src/components/WatchRelations.tsx"
    private static let watchEditor = "src/web/src/components/WatchEditor.tsx"
    private static let dependencyList = "src/web/src/components/TaskDependencyList.tsx"
    private static let sharedTask = "src/web/src/pages/SharedTaskPage.tsx"
    /// The Agent's settings: RunnerDetailPage.tsx is gone, and its switch is a row of the workspace's Settings page.
    private static let workspaceSettings = "src/web/src/components/settings/WorkspaceSettingsPage.tsx"
    private static let workspace = "src/web/src/components/WorkspaceView.tsx"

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
                    .replacingOccurrences(of: "['`]\\s*\\+\\s*['`]", with: "", options: .regularExpression)
                    .replacingOccurrences(of: "&apos;", with: "'")
                    .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw Missing(file: relative)
    }

    /// The native task page, read the same way (whitespace folded), for the pieces it draws the web's
    /// words with.
    private func nativeTasksView() throws -> String {
        try source("src/macos/OrbitApp/Sources/OrbitApp/Views/TasksView.swift")
    }

    private func assertSays(_ web: String, _ anchored: String, in file: String, line: UInt = #line) {
        XCTAssertTrue(web.contains(anchored), "\(file) no longer says: \(anchored)", line: line)
    }

    // MARK: the panel

    func testTheSectionHeadingsAndTheDetailsLabels() throws {
        let web = try source(Self.panel)
        // 2026-11-12 (docs/mocks/task-detail-agent-first): the web panel leads with the run, under its
        // own headings. The native pages keep Details / Dependencies / Description / Acceptance /
        // Runs / Comments until their own board; these are the web's words, pinned here so the two
        // are told apart on purpose rather than drift.
        for heading in ["Now", "Done means", "In the plan", "Runs with", "Activity"] {
            assertSays(web, "<div className=\"tdp-section-title\">\(heading)</div>", in: Self.panel)
        }
        assertSays(web, "{q.data?.status === 'DONE' ? 'Delivered' : 'Evidence'}", in: Self.panel)
        // Behind Runs with → Edit, the same field labels as the native Details.
        for label in [TaskDetailCopy.assigneeLabel, TaskDetailCopy.providerLabel, TaskDetailCopy.modelLabel,
                      TaskDetailCopy.listLabel] {
            assertSays(web, "<span className=\"tdp-field-label\">\(label)</span>", in: Self.panel)
        }
        assertSays(web, ": '\(TaskDetailCopy.runNow)'", in: Self.panel)
        // The Run's hint on the task nothing else starts: the panel's `runNowHint`, the rule with the words.
        assertSays(web, "if (status === 'OPEN' && !projectId && prerequisites === 0) { return '"
                    + TaskDetailCopy.nothingStartsThisTask + "'; }", in: Self.panel)
    }

    /// The page led by the run (docs/mocks/task-detail-agent-first): every word the native page says
    /// in its new blocks, as the web panel declares it.
    func testTheRunLedPageSaysTheBrowsersWords() throws {
        let web = try source(Self.panel)
        for heading in [TaskDetailCopy.nowHeading, TaskDetailCopy.doneMeansHeading, TaskDetailCopy.planHeading,
                        TaskDetailCopy.runsWithHeading, TaskDetailCopy.activityHeading] {
            assertSays(web, "<div className=\"tdp-section-title\">\(heading)</div>", in: Self.panel)
        }
        assertSays(web, "'\(TaskDetailCopy.deliveredHeading)' : '\(TaskDetailCopy.evidenceHeading)'", in: Self.panel)
        assertSays(web, ">\(TaskDetailCopy.briefHeading)<", in: Self.panel)
        assertSays(web, "'\(TaskDetailCopy.hideGraph)' : '\(TaskDetailCopy.showGraph)'", in: Self.panel)
        assertSays(web, "label: '\(TaskDetailCopy.runAgain)',", in: Self.panel)
        assertSays(web, TaskDetailCopy.changesApplyToNextRun, in: Self.panel)
        assertSays(web, "{ label: '\(TaskDetailCopy.toTheRun)', value: 'run' }", in: Self.panel)
        assertSays(web, "{ label: '\(TaskDetailCopy.comment)', value: 'comment' }", in: Self.panel)
        assertSays(web, "message.success('\(TaskDetailCopy.sentToTheRun)')", in: Self.panel)
        assertSays(web, "`Message ${task?.assignee?.name ?? '\(TaskDetailCopy.theAgentInASentence)'} while it works…`",
                   in: Self.panel)
        XCTAssertEqual(TaskDetailCopy.messageWhileItWorks("orbit"), "Message orbit while it works…")
        assertSays(web, "?? '\(TaskDetailCopy.theAgent)'} is working`", in: Self.panel)
        XCTAssertEqual(TaskDetailCopy.isWorking("orbit"), "orbit is working")
        assertSays(web, "label: '\(TaskDetailCopy.evidenceAccepted)', tone: 'green'", in: Self.panel)
        assertSays(web, "label: '\(TaskDetailCopy.evidenceSentBack)', tone: 'amber'", in: Self.panel)
        assertSays(web, "label: '\(TaskDetailCopy.evidenceAwaiting)', tone: 'muted'", in: Self.panel)
        assertSays(web, "\(TaskDetailCopy.notCovered){", in: Self.panel)
        assertSays(web, "<strong>\(TaskDetailCopy.filed)</strong>", in: Self.panel)
        // The plan's sentence and the evidence line are built the same way on both sides.
        for fragment in ["'Nothing blocks this task.'", "'Its prerequisite is done.'", "prerequisites are done.`",
                         "” waits on it.`", "more wait on it.`", "`Evidence r${row.revision} · submitted ${when(row.submittedAt)}`",
                         "'you' : 'a reviewing agent'", "`Tool call ${check.ref}`", "`Commit ${check.ref.slice(0, 9)}`",
                         "`Artifact ${check.ref}`", "`File ${check.ref}`", "return '<1m';"] {
            assertSays(web, fragment, in: Self.panel)
        }
    }

    /// The panel shows no money, and neither does the page: the header's model line and the live run's
    /// line end at the model.
    func testTheRunLedPageShowsNoMoneyAsTheBrowserShowsNone() throws {
        let web = try source(Self.panel)
        assertSays(web, "{latestModel && <span className=\"tdp-meta-item muted\">{modelLabel(latestModel)}</span>}",
                   in: Self.panel)
        assertSays(web, "`Started ${fmt(liveRun.createdAt)}`, liveRun.model ? modelLabel(liveRun.model) : null, ]",
                   in: Self.panel)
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
        let web = try source(Self.panel)
        assertSays(web, "<span className=\"tdp-field-label\">\(TaskDetailCopy.engineLabel)</span>", in: Self.panel)
        assertSays(web, "{ value: '', label: \"\(TaskDetailCopy.assigneesEngine)\" },", in: Self.panel)
        assertSays(web, ": `\(TaskDetailCopy.assigneesEngine) · ${ENGINE_CLI_NAMES[assigneeEngine]}`}", in: Self.panel)
        assertSays(web, "{ value: '', label: '\(TaskDetailCopy.engineDefault)' },", in: Self.panel)
        assertSays(web, "placeholder={`\(TaskDetailCopy.engineDefault) · ${engineDefaultLabel}`}", in: Self.panel)
        // What "Engine default" stands for: the first DeepSeek key, OpenCode's own sign-in, the runner's.
        XCTAssertEqual(TaskRunPin.engineDefaultLabel(engine: "dsh", firstDeepSeekKey: nil, runnerName: nil), "first DeepSeek key")
        XCTAssertEqual(TaskRunPin.engineDefaultLabel(engine: "dsh", firstDeepSeekKey: "DeepSeek 2", runnerName: nil), "DeepSeek 2")
        XCTAssertEqual(TaskRunPin.engineDefaultLabel(engine: "opencode", firstDeepSeekKey: nil, runnerName: "hpc"),
                       "OpenCode's own sign-in")
        XCTAssertEqual(TaskRunPin.engineDefaultLabel(engine: "claude", firstDeepSeekKey: nil, runnerName: "hpc"), "sign-in on hpc")
        XCTAssertEqual(TaskRunPin.engineDefaultLabel(engine: "codex", firstDeepSeekKey: nil, runnerName: nil), "runner sign-in")
        assertSays(web, "? (engineDefaultKey?.label ?? 'first DeepSeek key')", in: Self.panel)
        assertSays(web, "? \"OpenCode's own sign-in\"", in: Self.panel)
        assertSays(web, "? `sign-in on ${assigneeRunnerName}`", in: Self.panel)
        assertSays(web, ": 'runner sign-in';", in: Self.panel)
        assertSays(web, "{ label: 'Account pools', rows: pinCredentials.filter((c) => c.kind === 'pool') },", in: Self.panel)
        assertSays(web, "{ label: runEngine === AgentProvider.DSH ? 'Your DeepSeek keys' : 'Your keys', rows:", in: Self.panel)
        let native = try nativeTasksView()
        for piece in ["Section(\"Account pools\")", "Section(pin.runEngine == \"dsh\" ? \"Your DeepSeek keys\" : \"Your keys\")",
                      "Text(\"\\(TaskDetailCopy.engineDefault) · \\(engineDefault)\")",
                      "ForEach(pin.engineChoices, id: \\.self) { engine in"] {
            XCTAssertTrue(native.contains(piece), "the task's pins lost `\(piece)`")
        }
    }

    func testTheDependenciesWords() throws {
        let web = try source(Self.panel)
        assertSays(web, "<div className=\"tdp-muted\">\(TaskDetailCopy.noDependencies)</div>", in: Self.panel)
        assertSays(web, "<span>\(TaskDetailCopy.autoRunWhenReady)</span>", in: Self.panel)
        assertSays(web, "{ label: '\(TaskDetailCopy.graphView)', value: 'graph' }", in: Self.panel)
        assertSays(web, "{ label: '\(TaskDetailCopy.listView)', value: 'list' }", in: Self.panel)
        assertSays(web, "'\(TaskDetailCopy.failedPrerequisites(1))'", in: Self.panel)
        assertSays(web, "`" + TaskDetailCopy.failedPrerequisites(23)
                    .replacingOccurrences(of: "23", with: "${failedDirectPrerequisites}") + "`", in: Self.panel)
        assertSays(web, "`" + TaskDetailCopy.completedPrerequisites(23, of: 29)
                    .replacingOccurrences(of: "23", with: "${completedDirectPrerequisites}")
                    .replacingOccurrences(of: "29", with: "${dependsOn.length}") + "`", in: Self.panel)
        // The count line is JSX: the same sentence with the web's expressions where the numbers go.
        let summary = TaskDetailCopy.dependencySummary(connected: 23, loaded: true, upstream: 29, downstream: 31)
        XCTAssertEqual(summary, "23 connected loaded · 29 upstream · 31 downstream")
        assertSays(web, "{connectedCount} connected{dependencyGraph.truncated ? ' loaded' : ''} · {upstreamCount} upstream ·{' '} {downstreamCount} downstream",
                   in: Self.panel)
        let snapshot = TaskDetailCopy.graphSnapshotLimit(maxDepth: 23, maxNodes: 29, maxEdges: 31)
            .replacingOccurrences(of: "23", with: "${dependencyGraph.limits?.maxDepth ?? 8}")
            .replacingOccurrences(of: "29", with: "${dependencyGraph.limits?.maxNodes ?? 100}")
            .replacingOccurrences(of: " or 31 relationships",
                                  with: "${dependencyGraph.limits?.maxEdges ? ` or ${dependencyGraph.limits.maxEdges} relationships` : ''}")
        assertSays(web, "`" + snapshot, in: Self.panel)
        assertSays(web, "'\(TaskDetailCopy.graphLimitReached)'", in: Self.panel)

        let list = try source(Self.dependencyList)
        assertSays(list, "<span className=\"tdg-current-tag\">\(TaskDetailCopy.currentTask)</span>", in: Self.dependencyList)
        assertSays(list, "'\(TaskDetailCopy.noAdjacentRelationships)'", in: Self.dependencyList)
        assertSays(list, "title=\"\(TaskDetailCopy.removePrerequisiteTitle)\"", in: Self.dependencyList)
        assertSays(list, "description=\"\(TaskDetailCopy.removePrerequisiteDetail)\"", in: Self.dependencyList)
        assertSays(list, "confirmText=\"\(TaskDetailCopy.remove)\"", in: Self.dependencyList)
        // The relationship line (`TaskDetailLogic.dependencyRows`).
        assertSays(list, "prerequisites ? `Depends on ${prerequisites}` : ''", in: Self.dependencyList)
        assertSays(list, "targets ? `Required by ${targets}` : ''", in: Self.dependencyList)
        assertSays(list, ".join(' · ')", in: Self.dependencyList)
    }

    func testLongTextFoldsWithTheSharedPagesWords() throws {
        let web = try source(Self.sharedTask)
        assertSays(web, "{open ? '\(TaskDetailCopy.showLess)' : '\(TaskDetailCopy.showMore)'}", in: Self.sharedTask)
    }

    // MARK: start at

    func testTheStartAtWords() throws {
        let web = try source(Self.schedule)
        assertSays(web, "\(TaskDetailCopy.startAtLabel) </label>", in: Self.schedule)
        assertSays(web, "> \(TaskDetailCopy.saveSchedule) </Button>", in: Self.schedule)
        assertSays(web, "> \(TaskDetailCopy.cancelSchedule) </Button>", in: Self.schedule)
        assertSays(web, "message.success('\(TaskDetailCopy.scheduleSaved)')", in: Self.schedule)
        assertSays(web, "message.success('\(TaskDetailCopy.scheduleCancelled)')", in: Self.schedule)
        assertSays(web, "'\(TaskDetailCopy.scheduleHintUnscheduled)'", in: Self.schedule)
        assertSays(web, "'\(TaskDetailCopy.scheduleHintUnreadable)'", in: Self.schedule)
        assertSays(web, "`" + TaskDetailCopy.scheduleHint(startingOn: "SENTINEL")
                    .replacingOccurrences(of: "SENTINEL", with: "${scheduledLocal}") + "`", in: Self.schedule)
    }

    // MARK: the project line

    func testTheCancelledProjectNote() throws {
        let web = try source(Self.panel)
        assertSays(web, "PROJECT_CANCELLED_NOTE = '\(TaskDetailCopy.projectCancelledNote)'", in: Self.panel)
    }

    // MARK: acceptance

    func testTheAcceptanceWords() throws {
        let web = try source(Self.acceptance)
        let declared: [(String, String)] = [
            ("ACCEPTANCE_EMPTY", TaskDetailCopy.acceptanceEmpty),
            ("ACCEPTANCE_AUTOMATIC_HINT", TaskDetailCopy.acceptanceAutomaticHint),
            ("ACCEPTANCE_PAIR_INCOMPLETE", TaskDetailCopy.acceptancePairIncomplete),
            ("ACCEPTANCE_EXIT_CODE_NOT_AN_INTEGER", TaskDetailCopy.acceptanceExitCodeNotAnInteger),
        ]
        for (name, value) in declared {
            assertSays(web, "export const \(name) = '\(value)';", in: Self.acceptance)
        }
        assertSays(web, "<span className=\"tdp-acceptance-label\">\(TaskDetailCopy.acceptanceCriteriaLabel)</span>",
                   in: Self.acceptance)
        assertSays(web, "<span className=\"tdp-acceptance-label\">\(TaskDetailCopy.automaticJudgementLabel)</span>",
                   in: Self.acceptance)
        assertSays(web, "placeholder=\"\(TaskDetailCopy.acceptanceCriteriaPlaceholder)\"", in: Self.acceptance)
        assertSays(web, "placeholder=\"\(TaskDetailCopy.acceptanceCommandPlaceholder)\"", in: Self.acceptance)
        assertSays(web, "> \(TaskDetailCopy.acceptanceCommandLabel) </label>", in: Self.acceptance)
        assertSays(web, "> \(TaskDetailCopy.doneWhenItExits) </label>", in: Self.acceptance)
        assertSays(web, "> \(TaskDetailCopy.edit) </Button>", in: Self.acceptance)
        assertSays(web, "> \(TaskDetailCopy.saveAcceptance) </Button>", in: Self.acceptance)
        assertSays(web, "> \(TaskDetailCopy.cancel) </Button>", in: Self.acceptance)
        assertSays(web, "message.success('\(TaskDetailCopy.acceptanceSaved)')", in: Self.acceptance)
    }

    // MARK: inputs

    func testTheInputsWords() throws {
        let web = try source(Self.inputs)
        assertSays(web, "<div className=\"tdp-section-title\">\(TaskDetailCopy.inputsHeading) ({inputs.length})</div>",
                   in: Self.inputs)
        assertSays(web, "> \(TaskDetailCopy.inputsHint) </div>", in: Self.inputs)
        assertSays(web, "> \(TaskDetailCopy.addFile) </Button>", in: Self.inputs)
        assertSays(web, "title=\"\(TaskDetailCopy.removeInputTitle)\"", in: Self.inputs)
        assertSays(web, "description=\"\(TaskDetailCopy.removeInputDetail)\"", in: Self.inputs)
        assertSays(web, "confirmText=\"\(TaskDetailCopy.remove)\"", in: Self.inputs)
    }

    // MARK: attribution

    func testTheAttributionWords() throws {
        let card = try source(Self.attributionCard)
        for label in [TaskDetailCopy.countsTowardsLabel, TaskDetailCopy.noticedInLabel, TaskDetailCopy.crossingLabel,
                      TaskDetailCopy.blockedByLabel] {
            assertSays(card, "<Row label=\"\(label)\">", in: Self.attributionCard)
        }
        assertSays(card, "<Card title=\"\(TaskDetailCopy.attributionHeading)\"", in: Self.attributionCard)
        assertSays(card, "'\(TaskDetailCopy.notReported)'", in: Self.attributionCard)
        assertSays(card, "'\(TaskDetailCopy.evidenceOnly)'", in: Self.attributionCard)
        assertSays(card, "<span className=\"orbit-typography orbit-typography-secondary\">\(TaskDetailCopy.trigger) </span>", in: Self.attributionCard)
        assertSays(card, "title=\"\(TaskDetailCopy.attributionUnavailable)\"", in: Self.attributionCard)
        // The lines `TaskDetailLogic.noticedIn` and `blockedBy` build.
        assertSays(card, "<div>Task: {view.discovery.task.title}</div>", in: Self.attributionCard)
        assertSays(card, "<div>Session: {view.discovery.session.title ?? 'untitled'}</div>", in: Self.attributionCard)
        assertSays(card, "owner {view.blocker.owner}", in: Self.attributionCard)
        assertSays(card, "Next checked {new Date(view.blocker.nextCheckAt).toLocaleString()}", in: Self.attributionCard)

        let lib = try source(Self.attribution)
        for (code, text) in TaskDetailCopy.absentReason {
            assertSays(lib, "\(code): '\(text)',", in: Self.attribution)
        }
        for (state, text) in TaskDetailCopy.crossingStateLabel {
            assertSays(lib, "\(state): '\(text)',", in: Self.attribution)
        }
        for (state, text) in TaskDetailCopy.crossingStateMeaning {
            assertSays(lib, "\(state): '\(text)',", in: Self.attribution)
        }
        XCTAssertEqual(TaskDetailCopy.absentReason.count, 4)
        XCTAssertEqual(Set(TaskDetailCopy.crossingStateLabel.keys), ["PENDING", "APPROVED", "DENIED", "APPLIED"])

        // A request to move the task: the card picks the crossings card's `MOVE_TASK_STATE_MEANING`
        // for it, as `TaskDetailLogic.crossing` picks `moveTaskStateMeaning`, and each sentence is
        // read out of that declaration alone.
        assertSays(card, "import { MOVE_TASK_STATE_MEANING } from './ProjectCrossingsCard';", in: Self.attributionCard)
        assertSays(card, "view.crossing.kind === 'MOVE_TASK' ? MOVE_TASK_STATE_MEANING : CROSSING_STATE_MEANING",
                   in: Self.attributionCard)
        let crossings = try source(Self.crossingsCard)
        let declaration = "export const MOVE_TASK_STATE_MEANING: Readonly<Record<CrossingState, string>> = {"
        assertSays(crossings, declaration, in: Self.crossingsCard)
        let moveMeanings = crossings.components(separatedBy: declaration).dropFirst().first?
            .components(separatedBy: "};").first ?? ""
        for (state, text) in TaskDetailCopy.moveTaskStateMeaning {
            assertSays(moveMeanings, "\(state): '\(text)',", in: Self.crossingsCard)
        }
        XCTAssertEqual(Set(TaskDetailCopy.moveTaskStateMeaning.keys), ["PENDING", "APPROVED", "DENIED", "APPLIED"])
    }

    // MARK: followed by

    func testTheFollowedByWords() throws {
        let web = try source(Self.followedBy)
        assertSays(web, "<span>\(TaskDetailCopy.followedByHeading) ({live.length})</span>", in: Self.followedBy)
        assertSays(web, "> \(TaskDetailCopy.followTask) </Button>", in: Self.followedBy)
        assertSays(web, "<div className=\"tdp-muted\">\(TaskDetailCopy.loadingWatches)</div>", in: Self.followedBy)
        assertSays(web, "<div className=\"tdp-muted\">\(TaskDetailCopy.watchesUnavailable)</div>", in: Self.followedBy)
        assertSays(web, "<div className=\"tdp-muted\">\(TaskDetailCopy.nothingWatching)</div>", in: Self.followedBy)

        let editor = try source(Self.watchEditor)
        assertSays(editor, "> \(TaskDetailCopy.follow) </Button>", in: Self.watchEditor)
        XCTAssertEqual(TaskDetailCopy.followTask, "\(TaskDetailCopy.follow) task", "the sheet's title for one task")
        assertSays(editor, "`Follow ${several ? `${targets.length} ${noun}s` : noun}`", in: Self.watchEditor)
        assertSays(editor, "<div className=\"watch-editor-label\">\(TaskDetailCopy.watchingLabel)</div>", in: Self.watchEditor)
        assertSays(editor, "`" + TaskDetailCopy.waitUntilTheTask.replacingOccurrences(of: "task", with: "${noun}") + "`",
                   in: Self.watchEditor)
        assertSays(editor, "<div className=\"watch-editor-label\">\(TaskDetailCopy.thenLabel)</div>", in: Self.watchEditor)
        assertSays(editor, "<span className=\"watch-editor-option\">\(TaskDetailCopy.notifyMe)</span>", in: Self.watchEditor)
        assertSays(editor, "<div className=\"watch-editor-label\">\(TaskDetailCopy.stopWatchingAfter)</div>", in: Self.watchEditor)
        // The hint, with the web's resume-only clause where the phone (Notify me only) has nothing.
        let hint = TaskDetailCopy.followDeadlineHint.replacingOccurrences(
            of: "expires.", with: "expires {action === 'RESUME_SESSION' ? ' and tells the session so' : ''}.")
        assertSays(editor, hint, in: Self.watchEditor)
        assertSays(editor, "'\(TaskDetailCopy.followMatchedAtOnce)'", in: Self.watchEditor)
        assertSays(editor, ": '\(TaskDetailCopy.following)')", in: Self.watchEditor)
    }

    // MARK: smart model selection (docs/model-routing-design.md §9)

    func testTheSuggestedPickersWords() throws {
        let web = try source(Self.panel)
        assertSays(web, "<span className=\"tdp-field-label\">\(TaskDetailCopy.suggestedLabel)</span>", in: Self.panel)
        assertSays(web, "export const NO_SUGGESTION = '\(TaskDetailCopy.noSuggestion)';", in: Self.panel)
        assertSays(web, "export const NO_SUGGESTION_DETAIL = \"\(TaskDetailCopy.noSuggestionDetail)\";", in: Self.panel)
        XCTAssertEqual(Set(TaskDetailCopy.modelHintDetail.keys), Set(TaskDetailLogic.modelHintLevels))
        for level in TaskDetailLogic.modelHintLevels {
            assertSays(web, "\(level): '\(TaskDetailCopy.modelHintDetail[level] ?? "")',", in: Self.panel)
        }
        assertSays(web, "export const MODEL_HINT_LEVELS: readonly ModelHintLevel[] = ['S', 'M', 'L', 'XL'];",
                   in: Self.panel)
        // A tier's name: the tier, then the model and effort the server resolved it to, where it did.
        assertSays(web, "return [level, option?.label, option?.effort].filter(Boolean).join(' · ');", in: Self.panel)
        assertSays(web, "<span className=\"tdp-field-note\">"
                    + TaskDetailCopy.coordinatorReason("{q.data.modelHintReason}") + "</span>", in: Self.panel)
        assertSays(web, "export const SMART_SELECTION_PLACEHOLDER = '\(TaskDetailCopy.smartSelectionPlaceholder)';",
                   in: Self.panel)
        // A pick by hand clears the coordinator's reason with it; No suggestion clears both.
        assertSays(web, "body: { modelHint, modelHintReason: null }", in: Self.panel)
    }

    func testTheRunsSayWhatEachRunWasRoutedToAndWhy() throws {
        let web = try source(Self.panel)
        assertSays(web, "{ranOn && ` · ${modelLabel(ranOn)} · ${ranAt ?? '\(TaskDetailCopy.defaultEffort)'}`}",
                   in: Self.panel)
        assertSays(web, "export const routeTierTag = (route: TaskRunRoute): string => `✦ ${route.level}${route.escalated ? ' ↑' : ''}`;",
                   in: Self.panel)
        assertSays(web, "> " + TaskDetailCopy.wouldHavePicked("{routePick(route)}", level: "{route.level}") + " </button>",
                   in: Self.panel)
        assertSays(web, "<div className=\"tdp-route-why-title\">" + TaskDetailCopy.why("{routePick(route)}") + "</div>",
                   in: Self.panel)
        assertSays(web, "[`Policy v${route.policyVersion}`, `decided ${fmt(route.decidedAt)}`, ...(route.escalated ? [USAGE_LIMIT_NOTE] : [])] .join(' · ')",
                   in: Self.panel)
        assertSays(web, "export const USAGE_LIMIT_NOTE = '\(TaskDetailCopy.usageLimitNote)';", in: Self.panel)
        assertSays(web, "[route.model ? modelLabel(route.model) : route.provider, route.effort].filter(Boolean).join(' · ')",
                   in: Self.panel)

        // The sentences the native rows build, rendered with sentinels where the web interpolates.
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
        let web = try source(Self.workspace)
        assertSays(web, "<span className=\"composer-model-spark\">✦</span> "
                    + "{t('sessions.pickerSmartTier', { level: String(smartRoute.level) })} </div>", in: Self.workspace)
        XCTAssertEqual(OrbitL10n(.en).t(OrbitL10n.Sessions.pickerSmartTier, ["level": .text("L")]), TaskDetailCopy.pickedBySmartSelection(tier: "L"))
        assertSays(web, "{smartRoute.reasons[0] && <div className=\"composer-route-reason\">{smartRoute.reasons[0]}</div>}",
                   in: Self.workspace)
        for (key, value) in [(OrbitL10n.Sessions.pickerSmartNote, TaskDetailCopy.modelChangeAppliesToThisRun),
                             (OrbitL10n.Sessions.pickerOpenTask, TaskDetailCopy.openTask),
                             (OrbitL10n.Sessions.pickerPickedBySmart, TaskDetailCopy.chipPickedBySmartSelection)] {
            assertSays(web, "t('\(key)')", in: Self.workspace)
            XCTAssertEqual(OrbitL10n(.en).t(key), value)
        }
        // The chip's name aloud, and what it ends on while it carries the ✦.
        assertSays(web, "aria-label={freeTrialLabel ? t('sessions.pickerModelNamed', { model: freeTrialLabel }) "
                    + ": `${t('sessions.pickerModelEffort', { model: modelText, effort: shownEffortLabel })}${ smartRoute ? t('sessions.pickerPickedBySmart') : '' }`}",
                   in: Self.workspace)
        // Only while the chip still shows the pick (`ComposerLogic.smartRoute`).
        assertSays(web, "selected?.taskId && route?.applied && route.level && route.model === shownModel ? route : null",
                   in: Self.workspace)
    }
}

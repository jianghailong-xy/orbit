import Foundation
import XCTest
@testable import OrbitKit

/// The project page's plan sections say the web's words. Each sentence the native page draws from
/// `ProjectPageSections.swift` and `ProjectGraphLayout.swift` is looked up in the web source it was
/// ported from, with runs of whitespace read as one space (JSX wraps its text across lines).
///
/// A missing counterpart is a FAILURE, never an `XCTSkip`.
final class ProjectPageSectionsCopyParityTests: XCTestCase {

    private static let panorama = "src/web/src/components/ProjectPanoramaHeader.tsx"
    private static let coordinator = "src/web/src/components/ProjectCoordinatorCard.tsx"
    private static let blockers = "src/web/src/components/ProjectBlockers.tsx"
    private static let queue = "src/web/src/components/ProjectReadyToRun.tsx"
    private static let acceptance = "src/web/src/components/ProjectAcceptanceCard.tsx"
    private static let graph = "src/web/src/components/ProjectDependencyGraph.tsx"
    private static let graphLib = "src/web/src/lib/projectDependencyGraph.ts"
    private static let page = "src/web/src/pages/ProjectsPage.tsx"
    private static let replaceDialog = "src/web/src/components/ReplaceCoordinatorDialog.tsx"
    private static let goal = "src/web/src/components/ProjectGoalCard.tsx"

    private struct Missing: Error, CustomStringConvertible {
        let file: String
        var description: String {
            "\(file) was not found above this test file. The native page is one half of a pair; if the web "
                + "half moved, move this check with it rather than deleting it."
        }
    }

    /// The source with string concatenations joined, JSX's escaped apostrophe read as one, and every
    /// run of whitespace as a single space.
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

    private func assertSays(_ web: String, _ literal: String, in file: String, line: UInt = #line) {
        XCTAssertTrue(web.contains(literal), "\(file) no longer says \(literal)", line: line)
    }

    func testTheOverviewBannersWords() throws {
        let web = try source(Self.panorama)
        assertSays(web, ProjectPage.manualReadyTitle, in: Self.panorama)
        assertSays(web, ProjectPage.manualReadyPress, in: Self.panorama)
        assertSays(web, "set to start manually.", in: Self.panorama)
        assertSays(web, "const manual = !notStarted && !paused", in: Self.panorama)
        assertSays(web, ProjectPage.wrapUpTitle, in: Self.panorama)
        assertSays(web, "settled. The project stays open until its outcome is confirmed.", in: Self.panorama)
    }

    /// The landing row's words, and the two decisions its clock makes: minutes AND seconds at every
    /// length, and the count in the name slot when more than one job is in flight. The row is the
    /// one the owner approved on 2026-09-25; both clients draw it from the same three facts. The
    /// list a press on it opens (docs/mocks/landing-jobs-sheet) says its words the same way.
    func testTheLandingRowsWords() throws {
        let web = try source(Self.panorama)
        for (kind, word) in ProjectPage.integrationJobWords {
            assertSays(web, "\(kind): '\(word)'", in: Self.panorama)
        }
        for (phase, word) in ProjectPage.integrationPhaseWords {
            assertSays(web, "\(phase): '\(word)'", in: Self.panorama)
        }
        // The clock: the same expression on both sides, unit for unit.
        assertSays(web, "return `${Math.floor(whole / 60)}m ${whole % 60}s`;", in: Self.panorama)
        // The name slot's second answer, so one task's title cannot stand in for several jobs — and
        // how many of those timed out.
        assertSays(web, "what: jobs > 1 ? landingJobsCount(jobs, timedOutJobs) : inFlight.taskTitle,",
                   in: Self.panorama)
        assertSays(web, "return timedOut > 0 ? `${jobs} jobs · ${timedOut} timed out` : `${jobs} jobs`;",
                   in: Self.panorama)
        // A timed-out job's limit, and the list's title.
        assertSays(web, "return `limit ${Math.round(seconds / 60)}m`;", in: Self.panorama)
        assertSays(web, "return `${jobs} ${jobs === 1 ? 'job' : 'jobs'} in flight`;", in: Self.panorama)
        for word in ["Elapsed", "Queued for", "Updated just now", "Update unavailable"] {
            assertSays(web, "'\(word)'", in: Self.panorama)
        }
        for (key, word) in [("TIMED_OUT", ProjectPage.landingTimedOut),
                            ("NO_REPORT_FOR", ProjectPage.landingNoReportFor),
                            ("RETRY", ProjectPage.landingRetry),
                            ("RETRY_FAILED", ProjectPage.landingRetryFailed),
                            ("NO_PUSH_RECORDED", ProjectPage.landingNoPushRecorded),
                            ("MAY_HAVE_BEEN_PUSHED", ProjectPage.landingMayHaveBeenPushed),
                            ("RETRIED_BY_OWNER", ProjectPage.landingRetriedByOwner),
                            ("RETRIED_BY_COORDINATOR", ProjectPage.landingRetriedByCoordinator),
                            ("SKIP_CHECK", ProjectPage.landingSkipCheck),
                            ("SKIP_CHECK_GO", ProjectPage.landingSkipCheckGo),
                            ("SKIP_CHECK_CANCEL", ProjectPage.landingSkipCheckCancel),
                            ("SKIP_CHECK_FAILED", ProjectPage.landingSkipCheckFailed),
                            ("SKIP_CHECK_REASON", ProjectPage.landingSkipCheckReason),
                            ("SKIP_CHECK_STOPPING", ProjectPage.landingSkipCheckStopping),
                            ("SKIP_CHECK_SKIPPED", ProjectPage.landingSkipCheckSkipped)] {
            assertSays(web, "\(key): '\(word)'", in: Self.panorama)
        }
        // The one the web quotes in double quotes, for the apostrophe it holds.
        assertSays(web, "SKIP_CHECK_CONFIRM: \"\(ProjectPage.landingSkipCheckConfirm)\"", in: Self.panorama)
        // §7.2 V6's words (board docs/mocks/landing-session/v4, 05), every one of them in the web's
        // `LANDING_LIVENESS_WORDS`; Kotlin's ProjectPage may only use these.
        for (key, word) in [("OUTPUT", ProjectPage.landingOutput),
                            ("NO_OUTPUT_FOR", ProjectPage.landingNoOutputFor),
                            ("WITHIN_ITS", ProjectPage.landingWithinIts),
                            ("BUDGET", ProjectPage.landingBudget),
                            ("NO_WORD_FROM_RUNNER", ProjectPage.landingNoWordFromRunner),
                            ("NO_WORD_FROM_THE_RUNNER", ProjectPage.landingNoWordFromTheRunner),
                            ("REPORTS_ONLY_BETWEEN_STEPS", ProjectPage.landingReportsOnlyBetweenSteps),
                            ("CLAIM", ProjectPage.landingClaim),
                            ("ROUND", ProjectPage.landingRound),
                            ("OF", ProjectPage.landingOf),
                            ("TAKEN_OVER", ProjectPage.landingTakenOver),
                            ("FIRST_STARTED", ProjectPage.landingFirstStarted),
                            ("USUALLY", ProjectPage.landingUsually),
                            ("WAITING", ProjectPage.landingWaiting)] {
            assertSays(web, "\(key): '\(word)'", in: Self.panorama)
        }
        // A runner that stopped reporting says so — a fact about the REPORTS, worded apart from
        // `Update unavailable` (the app failing to read the server) and from any timeout (the job's
        // own verdict, which only the server's `blockingReason` words).
        assertSays(web, "export const LANDING_NO_REPORT = '\(ProjectPage.landingNoReport)';", in: Self.panorama)
        assertSays(web, "export const landingNoReportFor = (minutes: number): string => `No report for ${minutes}m`;",
                   in: Self.panorama)
        assertSays(web, "export const LANDING_NO_REPORT_YET = '\(ProjectPage.landingNoReportYet)';", in: Self.panorama)
        XCTAssertEqual(ProjectPage.landingNoReportFor(11), "No report for 11m")
        // The head the merge check card wears since 2026-10-11 (board docs/mocks/project-merge-check-row): one
        // new word, and one composition the two ends run — `ProjectPage.landingHead` /
        // `landingHead`.
        assertSays(web, "export const LANDING_WAITED = '\(ProjectPage.landingWaited)';", in: Self.panorama)
        assertSays(web, "export function landingHead(", in: Self.panorama)
    }

    /// A live conversation is one row on the project page (web's `LiveRow`): its label, the split
    /// button's lead press, and the caret's two items with what each does.
    func testTheCoordinatorCardsWords() throws {
        let web = try source(Self.coordinator)
        assertSays(web, "if (layout === 'row' && status.state === 'LIVE' && session) {", in: Self.coordinator)
        assertSays(web, "fontSize: 13 }}>\(ProjectPage.coordinatorRowLabel)</span>", in: Self.coordinator)
        assertSays(web, "? 'Open coordinator'", in: Self.coordinator)
        assertSays(web, ": `Review ${pending} request${pending === 1 ? '' : 's'}`", in: Self.coordinator)
        XCTAssertEqual(ProjectPage.coordinatorPress(finished: false, waiting: 0), "Open coordinator")
        XCTAssertEqual(ProjectPage.coordinatorPress(finished: false, waiting: 1), "Review 1 request")
        XCTAssertEqual(ProjectPage.coordinatorPress(finished: false, waiting: 3), "Review 3 requests")
        XCTAssertEqual(ProjectPage.coordinatorPress(finished: true, waiting: 3), "Open coordinator")
        assertSays(web, "label: item(CHANGE_COPY.button, CHANGE_COPY.foot),", in: Self.coordinator)
        assertSays(web, "textValue: '\(ProjectPage.startNewCoordinator)'", in: Self.coordinator)
        for finished in [true, false] {
            assertSays(web, "'\(ProjectPage.startNewCoordinatorDetail(finished: finished))'", in: Self.coordinator)
        }
        let dialog = try source(Self.replaceDialog)
        assertSays(dialog, "titleOpen: '\(ProjectPage.replaceCoordinatorQuestion)'", in: Self.replaceDialog)
        assertSays(dialog, "bodyOpen: '\(ProjectPage.replaceCoordinatorDetail)'", in: Self.replaceDialog)
        assertSays(dialog, "confirmOpen: '\(ProjectPage.replaceCoordinatorConfirm)'", in: Self.replaceDialog)
        assertSays(dialog, "cancel: '\(ProjectPage.replaceCoordinatorKeep)'", in: Self.replaceDialog)
    }

    func testTheBlockersWords() throws {
        let web = try source(Self.blockers)
        for reason in ["OUTSIDE_DECLARED_SCOPE", "ACCEPTANCE_STANDARD_MOVED", "CRITERION_EXEMPTION_ARGUED",
                       "MERGE_REFUSED_BY_GIT"] {
            let blocker = ProjectBlocker(id: "b", kind: "K", detail: .init(reason: reason))
            let headline = ProjectPage.blockerHeadline(blocker)
            assertSays(web, "tag: '\(headline.tag)'", in: Self.blockers)
            assertSays(web, "title: '\(headline.title)'", in: Self.blockers)
            // The decision each of these asks for, and its two answers, under the same reason.
            let decision = try XCTUnwrap(ProjectPage.blockerDecision(blocker), reason)
            assertSays(web, "\(reason): { question: '\(decision.question)', acceptLabel: '\(decision.acceptLabel)', "
                       + "keepLabel: '\(decision.keepLabel)', }", in: Self.blockers)
        }
        for owner in ["USER", "COORDINATOR", "SYSTEM"] {
            let tag = ProjectPage.blockerHeadline(ProjectBlocker(id: "b", kind: "K", owner: owner)).tag
            assertSays(web, "\(owner): { tag: '\(tag)'", in: Self.blockers)
        }
        assertSays(web, "`criterion ${blocker.criterionOrdinal} is now revision ${blocker.criterionRevision}`",
                   in: Self.blockers)
        assertSays(web, "'since just now'", in: Self.blockers)
        assertSays(web, "`since ${Math.floor(elapsed / DAY)}d`", in: Self.blockers)
        assertSays(web, "`Auto-resolved — ${note || 'its condition no longer holds'}${when}`", in: Self.blockers)
        assertSays(web, "`Resolved by you — ${note || 'no reason was recorded'}${when}`", in: Self.blockers)
        assertSays(web, "`Resolved by the coordinator${note ? ` — ${note}` : ''}${when}`", in: Self.blockers)
        // A decision is reviewed and answered in its own words; any other blocker is resolved.
        let decided = ProjectBlocker(id: "b", kind: "K", detail: .init(reason: "OUTSIDE_DECLARED_SCOPE"))
        let plain = ProjectBlocker(id: "b", kind: "K")
        XCTAssertNil(ProjectPage.blockerDecision(plain))
        assertSays(web, "{prompt ? '\(ProjectPage.resolveBlockerPress(decided))' : '\(ProjectPage.resolveBlockerPress(plain))'}",
                   in: Self.blockers)
        assertSays(web, "title={prompt ? '\(ProjectPage.resolveBlockerTitle(decided))' : '\(ProjectPage.resolveBlockerTitle(plain))'}",
                   in: Self.blockers)
        assertSays(web, "{prompt ? '\(ProjectPage.resolveBlockerQuestion(decided))' : '\(ProjectPage.resolveBlockerQuestion(plain))'}",
                   in: Self.blockers)
        assertSays(web, "{prompt?.keepLabel ?? '\(ProjectPage.resolveBlockerKeep(plain))'}", in: Self.blockers)
        assertSays(web, "{prompt?.acceptLabel ?? '\(ProjectPage.resolveBlockerConfirm(plain))'}", in: Self.blockers)
        assertSays(web, ">\(ProjectPage.resolveBlockerNote)<", in: Self.blockers)
        // What the decision rests on, under the dialog's labels and for the same reasons.
        for label in [ProjectPage.blockerDecisionLabel, ProjectPage.blockerArgumentLabel,
                      ProjectPage.blockerCriterionLabel, ProjectPage.blockerFilesLabel] {
            assertSays(web, ">\(label)<", in: Self.blockers)
        }
        assertSays(web, "blocker.agentArgument?.trim() && blocker.detail?.reason === 'CRITERION_EXEMPTION_ARGUED'",
                   in: Self.blockers)
        assertSays(web, "return reason === 'CRITERION_EXEMPTION_ARGUED' || reason === 'ACCEPTANCE_STANDARD_MOVED';",
                   in: Self.blockers)
        assertSays(web, "`${open.length} open`", in: Self.blockers)
        assertSays(web, "`${blockers.resolvedCount} resolved · latest: `", in: Self.blockers)
    }

    func testTheRunQueueWords() throws {
        let web = try source(Self.queue)
        let busy = ProjectReadyToRun(readyCount: 2, queuedCount: 1, runningCount: 3, pausedCount: 1)
        for help in ProjectPage.queueHelp(busy).split(separator: ".").map({ $0.trimmingCharacters(in: .whitespaces) }) {
            assertSays(web, "'\(help).'", in: Self.queue)
        }
        for ranking in ["active first · remaining tasks in stable order", "stable order",
                        "ready tasks sorted by work unblocked", "sorted by work unblocked"] {
            assertSays(web, "'\(ranking)'", in: Self.queue)
        }
        assertSays(web, "`${pausedCount} ready in paused lists`", in: Self.queue)
        assertSays(web, ProjectPage.queueEmpty, in: Self.queue)
        let truncated = ProjectPage.queueImpactTruncated(maxTasks: 9)
        assertSays(web, "title=\"\(truncated.title)\"", in: Self.queue)
        assertSays(web, "unfinished tasks, so tasks are shown without downstream impact ranking.", in: Self.queue)
        for state in ["Work in progress", "Waiting for runner", "List paused", "Prerequisites complete"] {
            assertSays(web, state, in: Self.queue)
        }
        for impact in ["'Ready now'", "'Ready after resume'", "'Impact not ranked'", "`Unblocks ${item.downstreamBlocked} "] {
            assertSays(web, impact, in: Self.queue)
        }
        assertSays(web, "'\(ProjectPage.runPressStarting)' : '\(ProjectPage.runPress)'", in: Self.queue)
        assertSays(web, "> \(ProjectPage.resumeListPress) <", in: Self.queue)
        assertSays(web, "> \(ProjectPage.openRunSession) <", in: Self.queue)
        assertSays(web, "'Running' : runState === 'PAUSED' ? 'Paused' : 'Queued'", in: Self.queue)
        assertSays(web, "note: '\(ProjectPage.resumeListNote)'", in: Self.queue)
        assertSays(web, "title={`Resume “${item.pausedList.title}”?`}", in: Self.queue)
        assertSays(web, "`This removes the pause from the entire list. ${eligible} will become eligible.${immediate} Other automatic or scheduled work in the list can also dispatch once resumed.`",
                   in: Self.queue)
        assertSays(web, "configured to auto-run and may start immediately.", in: Self.queue)
    }

    func testTheCriteriaCardsFramingWords() throws {
        let web = try source(Self.acceptance)
        assertSays(web, "export const MOBILE_CRITERIA_PREVIEW = \(ProjectPage.criteriaPreviewCompact);", in: Self.acceptance)
        assertSays(web, "export const CRITERIA_PREVIEW = \(ProjectPage.criteriaPreviewRegular);", in: Self.acceptance)
        assertSays(web, "stated. Whether one is met is read off the work filed under it; nothing in Orbit judges the criteria themselves.",
                   in: Self.acceptance)
        assertSays(web, ProjectPage.noCriteria, in: Self.acceptance)
        for text in ["`View all ${criteria.length} criteria`", "`Show all ${criteria.length} criteria`",
                     "`Show first ${previewLimit} criteria`", "`Showing all ${criteria.length} criteria`",
                     "more not shown`"] {
            assertSays(web, text, in: Self.acceptance)
        }
        assertSays(web, ProjectPage.criteriaOutcomeNote, in: Self.acceptance)
        assertSays(web, "{\"\(ProjectPage.howItsChecked)\"}", in: Self.acceptance)
    }

    func testTheInstructionsField() throws {
        let web = try source(Self.page)
        assertSays(web, "<Field label=\"\(ProjectPage.instructionsHeading)\" text={p.instructions} empty=\"\(ProjectPage.noInstructions)\" />",
                   in: Self.page)
    }

    func testTheGraphsWords() throws {
        let web = try source(Self.graph)
        for meta in ["'Ready to run'", "`Waiting on ${data.waitingOn}`", "'Blocked'", "'Verification failed'",
                     "'Missing verifier'", "'Awaiting verification · verifier running'",
                     "'Awaiting verification · verifier blocked'", "'Awaiting verification · applying result'"] {
            assertSays(web, meta, in: Self.graph)
        }
        assertSays(web, "`${drawn.taskCount.toLocaleString()} tasks`", in: Self.graph)
        assertSays(web, "ready to run` : null", in: Self.graph)
        assertSays(web, "done` : null", in: Self.graph)
        assertSays(web, "'dashed marks are folded'", in: Self.graph)
        assertSays(web, "Finished · ", in: Self.graph)
        for word in ["done", "running", "failed", "cancelled", "open"] {
            assertSays(web, "label: '\(word)'", in: Self.graph)
        }
        assertSays(web, "This project is larger than one graph request reads (", in: Self.graph)
        assertSays(web, "description=\"\(ProjectGraph.truncatedNotice(maxTasks: 1).detail)\"", in: Self.graph)
        let lib = try source(Self.graphLib)
        assertSays(lib, "title: `${members.length} done`", in: Self.graphLib)
        assertSays(lib, "const SETTLED_MIN_MEMBERS = 2;", in: Self.graphLib)
    }

    /// A project with no tasks still gets its Task graph section, saying the web's empty-state words,
    /// and it still sits before the acceptance criteria; a graph with marks keeps its card, and a graph
    /// not yet read draws nothing.
    func testAZeroTaskProjectStillDrawsTheGraphSection() throws {
        let web = try source(Self.graph)
        assertSays(web, "if (!view || !elements || elements.nodes.length === 0) {", in: Self.graph)
        assertSays(web, "return <Empty description=\"\(ProjectGraph.emptyNotice)\" />;", in: Self.graph)
        XCTAssertEqual(ProjectGraph.emptyNotice, "No task dependencies to draw yet")
        let page = try source(Self.page)
        assertSays(page, "<ProjectPageBlock name=\"task-graph\"> <ProjectTasksGraph projectId={id} />",
                   in: Self.page)

        XCTAssertEqual(ProjectGraph.section(ProjectDependencyGraph()), .empty)
        XCTAssertEqual(ProjectGraph.section(ProjectDependencyGraph(marks: [], edges: [], taskCount: 0)), .empty)
        let one = ProjectGraphMark.task(id: "t1", title: "One", status: "OPEN", workState: "READY")
        XCTAssertEqual(ProjectGraph.section(ProjectDependencyGraph(marks: [one])), .card)
        XCTAssertNil(ProjectGraph.section(nil))

        let rows = ProjectPageListLogic.rows
        let graph = try XCTUnwrap(rows.firstIndex(of: .graph))
        let criteria = try XCTUnwrap(rows.firstIndex(of: .criteria))
        XCTAssertLessThan(graph, criteria)

        // The shared Mac/iPhone view draws the section from that answer, not only when there are marks.
        let view = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/ProjectsView.swift")
        assertSays(view, "if let graph = store.graph.map(ProjectGraph.linked), let section = ProjectGraph.section(graph) {",
                   in: "ProjectsView.swift")
        assertSays(view, "case .empty: Text(ProjectGraph.emptyNotice)", in: "ProjectsView.swift")
        XCTAssertFalse(view.contains("if let graph = store.graph, !graph.marks.isEmpty {"),
                       "ProjectsView.swift still hides the Task graph section for a zero-task project")
    }

    /// The native page draws the web's sections in the web's order (Agent-First): the goal, where the
    /// work stands, who coordinates it and what needs the reader; then the decisions — blockers,
    /// crossings, the plan, acceptance and the run queue — and below the Details links, How it runs
    /// (once the project is started), Instructions and Tasks.
    func testTheWebPageStillOrdersItsSectionsTheWayTheNativePageDoes() throws {
        let web = try source(Self.page)
        let order = ["<ProjectGoalCard", "<ProjectPanoramaHeader", "<ProjectCoordinatorSection",
                     "<ProjectOpenItems", "<ProjectBlockersCard", "<ProjectCrossingsCard projectId",
                     "<ProjectTasksGraph", "<ProjectAcceptanceCard", "<ProjectReadyToRun",
                     "<nav className=\"project-details-nav\"", "<ProjectIntegrationLine",
                     "<ProjectRunSettings", "<Field label=\"Instructions\"", "<ProjectTasks projectId"]
        let positions = order.map { web.range(of: $0)?.lowerBound }
        XCTAssertFalse(positions.contains(nil), "the web page lost one of \(order)")
        XCTAssertEqual(positions.compactMap { $0 }, positions.compactMap { $0 }.sorted())
        // How it runs only on a started project — or one whose read does not say — on both clients.
        assertSays(web, "{started !== false ? ( <ProjectPageBlock name=\"run-settings\">", in: Self.page)
        XCTAssertFalse(RunSettings.shown(started: false))
        XCTAssertTrue(RunSettings.shown(started: nil))
        // The native rows follow the same order.
        let rows = ProjectPageListLogic.rows
        let native: [ProjectPageListRow] = [.goal, .overview, .coordinator, .openItems, .blockers, .crossings,
                                            .graph, .criteria, .runQueue, .details, .integrationLine,
                                            .runSettings, .instructions, .tasks]
        let indices = try native.map { try XCTUnwrap(rows.firstIndex(of: $0), "no \($0) row") }
        XCTAssertEqual(indices, indices.sorted())
    }

    /// The Agent-First page's own words (web 08c5f5b889, 5023ec5e99): the folded goal, the status line,
    /// the Details links and the header's ⋯ menu, with Delete's question.
    func testTheAgentFirstPagesWords() throws {
        let goal = try source(Self.goal)
        assertSays(goal, "> \(ProjectPage.goalHeading) </h5>", in: Self.goal)
        assertSays(goal, "{expanded ? '\(ProjectPage.goalToggle(expanded: true))' : '\(ProjectPage.goalToggle(expanded: false))'}",
                   in: Self.goal)
        assertSays(goal, "> \(ProjectPage.noGoal) </div>", in: Self.goal)
        XCTAssertEqual(ProjectPage.goalFoldedLines, 2)
        assertSays(try source("src/web/src/index.css"), ".project-goal-content.is-folded { max-height: 3.2em; line-height: 1.6em;",
                   in: "src/web/src/index.css")

        let panorama = try source(Self.panorama)
        assertSays(panorama, "<span className=\"project-status-total\">\(ProjectPage.noTasksYet)</span>", in: Self.panorama)
        assertSays(panorama, "{`${shape.taskCount} task${shape.taskCount === 1 ? '' : 's'}`}", in: Self.panorama)
        assertSays(panorama, "{cells.filter((cell) => cell.value > 0).map((cell) => (", in: Self.panorama)
        assertSays(panorama, "{`${cell.value} ${cell.label.toLowerCase()}`}", in: Self.panorama)
        assertSays(panorama, "{cell.key === 'ready' && (notStarted || paused) ? ` · ${cell.footnote}` : null}",
                   in: Self.panorama)
        let cells = [ProjectPage.OverviewCell(key: "done", label: "Done", value: 2, footnote: "20% complete", glyph: .check),
                     ProjectPage.OverviewCell(key: "running", label: "Running", value: 0, footnote: "task work in progress",
                                              glyph: .spinner),
                     ProjectPage.OverviewCell(key: "ready", label: "Ready", value: 4, footnote: "starts when you start",
                                              glyph: .disc)]
        XCTAssertEqual(ProjectPage.statusLine(cells, taskCount: 0, started: true, paused: false),
                       ProjectPage.StatusLine(total: "No tasks yet", counts: []))
        let held = ProjectPage.statusLine(cells, taskCount: 9, started: false, paused: false)
        XCTAssertEqual(held.total, "9 tasks")
        XCTAssertEqual(held.counts.map(\.text), ["2 done", "4 ready · starts when you start"])
        XCTAssertEqual(ProjectPage.statusLine(cells, taskCount: 1, started: true, paused: false).counts.map(\.text),
                       ["2 done", "4 ready"])
        XCTAssertEqual(ProjectPage.statusLine(cells, taskCount: 1, started: true, paused: true).total, "1 task")

        let page = try source(Self.page)
        assertSays(page, "<span className=\"project-details-title\">\(ProjectPage.detailsTitle)</span>", in: Self.page)
        assertSays(page, "<a href=\"#project-tasks\">\(ProjectPage.DetailsLink.tasks.label)</a>", in: Self.page)
        assertSays(page, "{started !== false ? <a href=\"#project-how-it-runs\">\(ProjectPage.DetailsLink.howItRuns.label)</a> : null}",
                   in: Self.page)
        assertSays(page, "<a href=\"#project-instructions\">\(ProjectPage.DetailsLink.instructions.label)</a>", in: Self.page)
        XCTAssertEqual(ProjectPage.detailsLinks(started: true), [.tasks, .howItRuns, .instructions])
        XCTAssertEqual(ProjectPage.detailsLinks(started: nil), [.tasks, .howItRuns, .instructions])
        XCTAssertEqual(ProjectPage.detailsLinks(started: false), [.tasks, .instructions])

        // The ⋯ menu: Start before the project has started, Record while it is open, Reopen once it is
        // not, and Delete only while nothing is filed under it.
        assertSays(page, "if (started === false) items.push({ key: 'start', label: '\(ProjectPage.MenuAction.start.label)',",
                   in: Self.page)
        assertSays(page, "entry: 'Record as done',", in: Self.page)
        assertSays(page, "entry: 'Record as cancelled',", in: Self.page)
        assertSays(page, "entry: 'Reopen project',", in: Self.page)
        assertSays(page, "label: `${STATUS_PRESS.DONE.entry}…`,", in: Self.page)
        assertSays(page, "label: `${STATUS_PRESS.CANCELLED.entry}…`,", in: Self.page)
        assertSays(page, "label: `${STATUS_PRESS.OPEN.entry}…`,", in: Self.page)
        XCTAssertEqual(ProjectPage.MenuAction.done.label, "Record as done…")
        XCTAssertEqual(ProjectPage.MenuAction.cancelled.label, "Record as cancelled…")
        XCTAssertEqual(ProjectPage.MenuAction.reopen.label, "Reopen project…")
        assertSays(page, "if (project._count.tasks === 0) {", in: Self.page)
        assertSays(page, "items.push({ key: 'delete', label: '\(ProjectPage.MenuAction.delete.label)', danger: true,",
                   in: Self.page)
        XCTAssertEqual(ProjectPage.menuStatusActions(status: .open, started: false), [.start, .done, .cancelled])
        XCTAssertEqual(ProjectPage.menuStatusActions(status: .open, started: true), [.done, .cancelled])
        XCTAssertEqual(ProjectPage.menuStatusActions(status: .open, started: nil), [.done, .cancelled])
        XCTAssertEqual(ProjectPage.menuStatusActions(status: .done, started: true), [.reopen])
        XCTAssertEqual(ProjectPage.menuStatusActions(status: .cancelled, started: false), [.reopen])
        XCTAssertTrue(ProjectPage.menuOffersDelete(taskCount: 0))
        XCTAssertFalse(ProjectPage.menuOffersDelete(taskCount: 1))
        assertSays(page, "title={`Delete “${p.title}”?`}", in: Self.page)
        XCTAssertEqual(ProjectPage.deleteTitle("Ship it"), "Delete “Ship it”?")
        assertSays(page, "description=\"\(ProjectPage.deleteMessage)\"", in: Self.page)
        assertSays(page, "confirmText=\"\(ProjectPage.deleteConfirm)\"", in: Self.page)
    }
}

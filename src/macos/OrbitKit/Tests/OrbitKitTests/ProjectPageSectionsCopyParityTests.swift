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

    private static let swiftPage = "src/macos/OrbitKit/Sources/OrbitKit/App/ProjectPage.swift"
    private static let swiftSections = "src/macos/OrbitKit/Sources/OrbitKit/App/ProjectPageSections.swift"
    private static let en = OrbitL10n(.en)
    private static let zh = OrbitL10n(.zhHans)

    /// The web file reads each `projects.<key>`, and so does this end's page: both draw the words
    /// from the shared catalog, so a word re-worded at one end is re-worded at both.
    private func assertShared(_ web: String, _ keys: [String], in file: String, line: UInt = #line) throws {
        let swift = try source(Self.swiftPage) + source(Self.swiftSections)
        for key in keys {
            XCTAssertTrue(web.contains("'projects.\(key)'"), "\(file) no longer reads projects.\(key)", line: line)
            XCTAssertTrue(swift.contains("P.\(key)") || swift.contains("OrbitL10n.Projects.\(key)"),
                          "ProjectPage no longer reads projects.\(key)", line: line)
        }
    }

    func testTheOverviewBannersWords() throws {
        let web = try source(Self.panorama)
        try assertShared(web, ["projectManualReadyTitle", "projectManualReady", "projectWrapUpTitle", "projectWrapUp"],
                         in: Self.panorama)
        assertSays(web, "const manual = !notStarted && !paused", in: Self.panorama)
        XCTAssertEqual(ProjectPage.manualReadySentence(2), Self.en.t(OrbitL10n.Projects.projectManualReady, ["count": .number(2)]))
        XCTAssertNotEqual(ProjectPage.manualReadySentence(2), ProjectPage.manualReadySentence(2, l10n: Self.zh))
        XCTAssertNotEqual(ProjectPage.wrapUpTitle, ProjectPage.Words(Self.zh).wrapUpTitle)
    }

    func testTheLandingRowsWords() throws {
        let web = try source(Self.panorama)
        // The English tables both ends still keep, word for word.
        for (kind, word) in ProjectPage.integrationJobWords {
            assertSays(web, "\(kind): '\(word)'", in: Self.panorama)
        }
        for (phase, word) in ProjectPage.integrationPhaseWords {
            assertSays(web, "\(phase): '\(word)'", in: Self.panorama)
        }
        // …and the catalog's, for the reader's language.
        assertSays(web, "CHECK_PROMOTION: t('projects.projectJobMergeCheck'),", in: Self.panorama)
        assertSays(web, "LAND_PROMOTION: t('projects.projectJobMergeTo', { branch: main }),", in: Self.panorama)
        assertSays(web, "VERIFY: t('projects.projectPhaseVerifying'),", in: Self.panorama)
        XCTAssertEqual(ProjectPage.integrationJobWords("main", l10n: Self.zh)["CHECK_PROMOTION"],
                       Self.zh.t(OrbitL10n.Projects.projectJobMergeCheck))
        try assertShared(web, ["projectClock", "projectLandingJobs", "projectLandingJobsTimedOut", "projectLandingLimit",
                               "projectLandingElapsed", "projectLandingQueuedFor", "projectLandingUpdatedNow",
                               "projectLandingUpdateUnavailable", "projectLandingNoReportFor", "projectLandingWaiting",
                               "projectLivenessOutput", "projectLivenessNoOutput", "projectLivenessBudget",
                               "projectLivenessNoWord", "projectLivenessNoWordFrom", "projectLivenessClaim",
                               "projectLivenessRound", "projectLivenessRoundOf", "projectLivenessTakenOver",
                               "projectLivenessTakenOverFirst", "projectLivenessUsually"], in: Self.panorama)
        // The name slot's second answer, so one task's title cannot stand in for several jobs — and
        // how many of those timed out.
        assertSays(web, "what: jobs > 1 ? landingJobsCount(jobs, timedOutJobs, t) : inFlight.taskTitle,", in: Self.panorama)
        XCTAssertEqual(ProjectPage.landingJobsCount(3, timedOut: 1), "3 jobs · 1 timed out")
        XCTAssertEqual(ProjectPage.landingJobsCount(2, timedOut: 0), "2 jobs")
        // This end's clock takes SECONDS (every caller measures a `TimeInterval`); the web's `landingClock` takes ms.
        XCTAssertEqual(ProjectPage.landingClock(125), "2m 5s")
        XCTAssertEqual(ProjectPage.landingClock(125, l10n: Self.zh), "2 分 5 秒")
        XCTAssertEqual(ProjectPage.landingLimit(600), "limit 10m")
        // The list's title is still the web's own English.
        assertSays(web, "return `${jobs} ${jobs === 1 ? 'job' : 'jobs'} in flight`;", in: Self.panorama)
        // `landingWords(t)`: the same key behind each name at both ends.
        for (name, key) in [("TIMED_OUT", "projectLandingTimedOut"), ("NO_REPORT_FOR", "projectLandingNoReportForLabel"),
                            ("RETRY_FAILED", "projectLandingRetryFailed"), ("NO_PUSH_RECORDED", "projectLandingNoPush"),
                            ("MAY_HAVE_BEEN_PUSHED", "projectLandingMayHavePushed"),
                            ("RETRIED_BY_OWNER", "projectLandingRetriedByYou"),
                            ("RETRIED_BY_COORDINATOR", "projectLandingRetriedByCoordinator"),
                            ("SKIP_CHECK", "projectLandingSkipCheck"), ("SKIP_CHECK_CONFIRM", "projectLandingSkipCheckConfirm"),
                            ("SKIP_CHECK_GO", "projectLandingSkipCheckGo"), ("SKIP_CHECK_CANCEL", "projectLandingSkipCheckCancel"),
                            ("SKIP_CHECK_FAILED", "projectLandingSkipCheckFailed"),
                            ("SKIP_CHECK_STOPPING", "projectLandingSkipCheckStopping"),
                            ("SKIP_CHECK_SKIPPED", "projectLandingSkipCheckSkipped")] {
            assertSays(web, "\(name): t('projects.\(key)'),", in: Self.panorama)
        }
        assertSays(web, "RETRY: t('common.retry'),", in: Self.panorama)
        for (word, key) in [(ProjectPage.landingTimedOut, "projectLandingTimedOut"),
                            (ProjectPage.landingRetryFailed, "projectLandingRetryFailed"),
                            (ProjectPage.landingNoPushRecorded, "projectLandingNoPush"),
                            (ProjectPage.landingMayHaveBeenPushed, "projectLandingMayHavePushed"),
                            (ProjectPage.landingRetriedByOwner, "projectLandingRetriedByYou"),
                            (ProjectPage.landingRetriedByCoordinator, "projectLandingRetriedByCoordinator"),
                            (ProjectPage.landingSkipCheck, "projectLandingSkipCheck"),
                            (ProjectPage.landingSkipCheckConfirm, "projectLandingSkipCheckConfirm"),
                            (ProjectPage.landingSkipCheckGo, "projectLandingSkipCheckGo"),
                            (ProjectPage.landingSkipCheckCancel, "projectLandingSkipCheckCancel"),
                            (ProjectPage.landingSkipCheckFailed, "projectLandingSkipCheckFailed"),
                            (ProjectPage.landingSkipCheckStopping, "projectLandingSkipCheckStopping"),
                            (ProjectPage.landingSkipCheckSkipped, "projectLandingSkipCheckSkipped")] {
            XCTAssertEqual(word, Self.en.t("projects.\(key)"), key)
        }
        XCTAssertEqual(ProjectPage.landingRetry, "Retry")
        // The reason the server records stays English at both ends.
        assertSays(web, "SKIP_CHECK_REASON: '\(ProjectPage.landingSkipCheckReason)',", in: Self.panorama)
        // §7.2 V6's fragments (board docs/mocks/landing-session/v4, 05), every one of them in the web's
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
        assertSays(web, "export const landingNoReportFor = (minutes: number, t: TranslateFn = englishT): string => t('projects.projectLandingNoReportFor', { count: String(minutes) });",
                   in: Self.panorama)
        assertSays(web, "export const LANDING_NO_REPORT_YET = '\(ProjectPage.landingNoReportYet)';", in: Self.panorama)
        XCTAssertEqual(ProjectPage.landingNoReportFor(11), "No report for 11m")
        XCTAssertEqual(ProjectPage.landingNoReportFor(11, l10n: Self.zh),
                       Self.zh.t(OrbitL10n.Projects.projectLandingNoReportFor, ["count": .number(11)]))
        // The head the merge check card wears since 2026-10-11 (board docs/mocks/project-merge-check-row): one
        // new word, and one composition the two ends run — `ProjectPage.landingHead` / `landingHead`.
        assertSays(web, "export const LANDING_WAITED = '\(ProjectPage.landingWaited)';", in: Self.panorama)
        assertSays(web, "export function landingHead(", in: Self.panorama)
    }

    func testTheCoordinatorCardsWords() throws {
        let web = try source(Self.coordinator)
        assertSays(web, "if (layout === 'row' && status.state === 'LIVE' && session) {", in: Self.coordinator)
        assertSays(web, "fontSize: 13 }}>{t('projects.projectCoordinator')}</span>", in: Self.coordinator)
        XCTAssertEqual(ProjectPage.coordinatorRowLabel, Self.en.t(OrbitL10n.Projects.projectCoordinator))
        assertSays(web, "{finished || !needsYou ? t('projects.projectOpenCoordinator') : t('projects.projectReviewRequests', { count: pending })}",
                   in: Self.coordinator)
        try assertShared(web, ["projectOpenCoordinator", "projectReviewRequests", "projectSplitReplaceFinished",
                               "projectSplitReplaceOpen"], in: Self.coordinator)
        XCTAssertEqual(ProjectPage.coordinatorPress(finished: false, waiting: 0), "Open coordinator")
        XCTAssertEqual(ProjectPage.coordinatorPress(finished: false, waiting: 1), "Review 1 request")
        XCTAssertEqual(ProjectPage.coordinatorPress(finished: false, waiting: 3), "Review 3 requests")
        XCTAssertEqual(ProjectPage.coordinatorPress(finished: true, waiting: 3), "Open coordinator")
        XCTAssertNotEqual(ProjectPage.coordinatorPress(finished: false, waiting: 3),
                          ProjectPage.coordinatorPress(finished: false, waiting: 3, l10n: Self.zh))
        assertSays(web, "textValue: t('sessions.composerNewCoordinator'),", in: Self.coordinator)
        XCTAssertEqual(ProjectPage.startNewCoordinator, Self.en.t(OrbitL10n.Sessions.composerNewCoordinator))
        let dialog = try source(Self.replaceDialog)
        try assertShared(dialog, ["projectReplaceTitleOpen", "projectReplaceBodyOpen", "projectReplaceConfirmOpen",
                                  "projectReplaceCancel"], in: Self.replaceDialog)
        assertSays(dialog, "titleOpen: 'projects.projectReplaceTitleOpen'", in: Self.replaceDialog)
        assertSays(dialog, "confirmOpen: 'projects.projectReplaceConfirmOpen'", in: Self.replaceDialog)
        assertSays(dialog, "cancel: 'projects.projectReplaceCancel'", in: Self.replaceDialog)
        XCTAssertEqual(ProjectPage.replaceCoordinatorQuestion, Self.en.t(OrbitL10n.Projects.projectReplaceTitleOpen))
        XCTAssertEqual(ProjectPage.replaceCoordinatorKeep, Self.en.t(OrbitL10n.Projects.projectReplaceCancel))
    }

    func testTheBlockersWords() throws {
        let web = try source(Self.blockers)
        try assertShared(web, ["projectBlockerNeedsApproval", "projectBlockerOutsideScope", "projectBlockerStandardMoved",
                               "projectBlockerCriterionChanged", "projectBlockerNeedsDecision", "projectBlockerExemption",
                               "projectBlockerMergeConflict", "projectBlockerGitRefused", "projectBlockerOwnerSystem",
                               "projectBlockerAskExemption", "projectBlockerAcceptExplanation", "projectBlockerLeaveOpen",
                               "projectBlockerAskFiles", "projectBlockerAcceptFiles", "projectBlockerAskCriterion",
                               "projectBlockerConfirmCriterion", "projectBlockerAskConflict", "projectBlockerConflictResolved",
                               "projectBlockerCriterionRevision", "projectSinceNow", "projectSinceMinutes",
                               "projectSinceHours", "projectSinceDays", "projectBlockerAutoResolved",
                               "projectBlockerConditionGone", "projectBlockerResolvedByYou", "projectBlockerNoReason",
                               "projectBlockerResolvedByCoordinator", "projectBlockerResolvedByCoordinatorNote",
                               "projectBlockerResolved", "projectBlockerReview", "projectBlockerResolveEllipsis",
                               "projectBlockerReviewTitle", "projectBlockerResolveTitle", "projectBlockerRecords",
                               "projectBlockerResolve", "projectBlockerYourDecision", "projectAgentExplanation",
                               "projectCurrentCriterion", "projectBlockerFiles", "projectBlockers", "projectBlockersOpen",
                               "projectBlockersResolved"], in: Self.blockers)
        // The same table at both ends: each reason's tag and title, and the decision it asks for.
        for (reason, tag, title) in [("OUTSIDE_DECLARED_SCOPE", "projectBlockerNeedsApproval", "projectBlockerOutsideScope"),
                                     ("ACCEPTANCE_STANDARD_MOVED", "projectBlockerStandardMoved", "projectBlockerCriterionChanged"),
                                     ("CRITERION_EXEMPTION_ARGUED", "projectBlockerNeedsDecision", "projectBlockerExemption"),
                                     ("MERGE_REFUSED_BY_GIT", "projectBlockerMergeConflict", "projectBlockerGitRefused")] {
            let blocker = ProjectBlocker(id: "b", kind: "K", detail: .init(reason: reason))
            let headline = ProjectPage.blockerHeadline(blocker)
            XCTAssertEqual(headline.tag, Self.en.t("projects.\(tag)"), reason)
            XCTAssertEqual(headline.title, Self.en.t("projects.\(title)"), reason)
            XCTAssertEqual(ProjectPage.blockerHeadline(blocker, l10n: Self.zh).title, Self.zh.t("projects.\(title)"), reason)
            let decision = try XCTUnwrap(ProjectPage.blockerDecision(blocker), reason)
            XCTAssertEqual(decision.keepLabel, Self.en.t(OrbitL10n.Projects.projectBlockerLeaveOpen))
        }
        assertSays(web, "USER: { tag: 'common.needsYou', color: 'gold' },", in: Self.blockers)
        assertSays(web, "COORDINATOR: { tag: 'projects.projectCoordinator', color: 'blue' },", in: Self.blockers)
        XCTAssertEqual(ProjectPage.blockerHeadline(ProjectBlocker(id: "b", kind: "K", owner: "USER")).tag, "Needs you")
        // A decision is reviewed and answered in its own words; any other blocker is resolved.
        let decided = ProjectBlocker(id: "b", kind: "K", detail: .init(reason: "OUTSIDE_DECLARED_SCOPE"))
        let plain = ProjectBlocker(id: "b", kind: "K")
        XCTAssertNil(ProjectPage.blockerDecision(plain))
        assertSays(web, "{prompt ? t('projects.projectBlockerReview') : t('projects.projectBlockerResolveEllipsis')}", in: Self.blockers)
        assertSays(web, "title={prompt ? t('projects.projectBlockerReviewTitle') : t('projects.projectBlockerResolveTitle')}",
                   in: Self.blockers)
        assertSays(web, "{prompt?.keepLabel ?? t('common.cancel')}", in: Self.blockers)
        assertSays(web, "{prompt?.acceptLabel ?? t('projects.projectBlockerResolve')}", in: Self.blockers)
        XCTAssertEqual(ProjectPage.resolveBlockerPress(decided), Self.en.t(OrbitL10n.Projects.projectBlockerReview))
        XCTAssertEqual(ProjectPage.resolveBlockerPress(plain), Self.en.t(OrbitL10n.Projects.projectBlockerResolveEllipsis))
        XCTAssertEqual(ProjectPage.resolveBlockerKeep(plain), "Cancel")
        XCTAssertNotEqual(ProjectPage.resolveBlockerTitle(plain), ProjectPage.resolveBlockerTitle(plain, l10n: Self.zh))
        assertSays(web, "blocker.agentArgument?.trim() && blocker.detail?.reason === 'CRITERION_EXEMPTION_ARGUED'",
                   in: Self.blockers)
        assertSays(web, "return reason === 'CRITERION_EXEMPTION_ARGUED' || reason === 'ACCEPTANCE_STANDARD_MOVED';",
                   in: Self.blockers)
    }

    func testTheRunQueueWords() throws {
        let web = try source(Self.queue)
        try assertShared(web, ["projectQueueHelpReady", "projectQueueHelpActive", "projectQueueHelpPaused",
                               "projectQueueOrderActiveStable", "projectQueueOrderStable", "projectQueueOrderReadyByImpact",
                               "projectQueueOrderByImpact", "projectQueueReadyPaused", "projectRunQueueEmpty",
                               "projectImpactNotComputed", "projectImpactNotComputedBody", "projectWorkInProgress",
                               "projectWaitingForRunner", "projectListPaused", "projectPrerequisitesComplete",
                               "projectReadyNow", "projectReadyAfterResume", "projectImpactNotRanked", "projectUnblocks",
                               "projectRunStarting", "projectRun", "projectResumeList", "projectOpenSession",
                               "projectQueueRunning", "projectPaused", "projectQueued", "projectResumeTitle",
                               "projectResumeBody", "projectResumeImmediate", "projectRunQueue"], in: Self.queue)
        let busy = ProjectReadyToRun(readyCount: 2, queuedCount: 1, runningCount: 3, pausedCount: 1)
        XCTAssertNotEqual(ProjectPage.queueHelp(busy), ProjectPage.queueHelp(busy, l10n: Self.zh))
        XCTAssertEqual(ProjectPage.queueEmpty, Self.en.t(OrbitL10n.Projects.projectRunQueueEmpty))
        XCTAssertEqual(ProjectPage.runPress, Self.en.t(OrbitL10n.Projects.projectRun))
        XCTAssertEqual(ProjectPage.runPressStarting, Self.en.t(OrbitL10n.Projects.projectRunStarting))
        XCTAssertEqual(ProjectPage.resumeListPress, Self.en.t(OrbitL10n.Projects.projectResumeList))
        XCTAssertEqual(ProjectPage.openRunSession, Self.en.t(OrbitL10n.Projects.projectOpenSession))
        // The note the server records stays English at both ends.
        assertSays(web, "note: '\(ProjectPage.resumeListNote)'", in: Self.queue)
    }

    func testTheCriteriaCardsFramingWords() throws {
        let web = try source(Self.acceptance)
        assertSays(web, "export const MOBILE_CRITERIA_PREVIEW = \(ProjectPage.criteriaPreviewCompact);", in: Self.acceptance)
        assertSays(web, "export const CRITERIA_PREVIEW = \(ProjectPage.criteriaPreviewRegular);", in: Self.acceptance)
        try assertShared(web, ["acceptStanding", "acceptNone", "acceptViewAll", "acceptShowAll", "acceptShowFirst",
                               "acceptShowingAll", "acceptMoreHidden", "acceptNoteCompact", "acceptHowChecked"],
                         in: Self.acceptance)
        XCTAssertEqual(ProjectPage.noCriteria, Self.en.t(OrbitL10n.Projects.acceptNone))
        XCTAssertEqual(ProjectPage.criteriaOutcomeNote, Self.en.t(OrbitL10n.Projects.acceptNoteCompact))
        XCTAssertEqual(ProjectPage.howItsChecked, Self.en.t(OrbitL10n.Projects.acceptHowChecked))
        XCTAssertNotEqual(ProjectPage.Words(Self.zh).howItsChecked, ProjectPage.howItsChecked)
    }

    func testTheInstructionsField() throws {
        let web = try source(Self.page)
        assertSays(web, "<Field label={t('projects.projectInstructions')} text={p.instructions} empty={t('projects.projectNoInstructions')} />",
                   in: Self.page)
        try assertShared(web, ["projectInstructions", "projectNoInstructions"], in: Self.page)
        XCTAssertEqual(ProjectPage.instructionsHeading, "Instructions")
    }

    func testTheGraphsWords() throws {
        let web = try source(Self.graph)
        for key in ["projectGraphTasks", "projectGraphReady", "projectGraphFolded", "projectGraphEmpty",
                    "projectGraphTruncatedBody", "projectCopyDone", "projectCopyRunning", "projectCopyFailed",
                    "projectCopyCancelled", "projectLegendOpen"] {
            assertSays(web, "'projects.\(key)'", in: Self.graph)
        }
        XCTAssertEqual(ProjectGraph.truncatedNotice(maxTasks: 1).detail, Self.en.t(OrbitL10n.Projects.projectGraphTruncatedBody))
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
        assertSays(web, "return <Empty description={t('projects.projectGraphEmpty')} />;", in: Self.graph)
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
        assertSays(view, "case .empty: Text(ProjectGraph.emptyNotice(l10n))", in: "ProjectsView.swift")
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
                     "<ProjectRunSettings", "<Field label={t('projects.projectInstructions')}", "<ProjectTasks projectId"]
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

    func testTheAgentFirstPagesWords() throws {
        let goal = try source(Self.goal)
        try assertShared(goal, ["projectGoal", "projectNoGoal", "projectShowFullGoal"], in: Self.goal)
        XCTAssertEqual(ProjectPage.goalHeading, "Goal")
        XCTAssertEqual(ProjectPage.goalToggle(expanded: true), "Show less")
        XCTAssertNotEqual(ProjectPage.goalToggle(expanded: false), ProjectPage.goalToggle(expanded: false, l10n: Self.zh))
        XCTAssertEqual(ProjectPage.goalFoldedLines, 2)
        assertSays(try source("src/web/src/index.css"), ".project-goal-content.is-folded { max-height: 3.2em; line-height: 1.6em;",
                   in: "src/web/src/index.css")

        let panorama = try source(Self.panorama)
        try assertShared(panorama, ["projectNoTasksYet", "projectTaskCount", "projectTallyCount"], in: Self.panorama)
        assertSays(panorama, "{cells.filter((cell) => cell.value > 0).map((cell) => (", in: Self.panorama)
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
        XCTAssertEqual(ProjectPage.statusLine(cells, taskCount: 9, started: true, paused: false, l10n: Self.zh).total,
                       Self.zh.t(OrbitL10n.Projects.projectTaskCount, ["count": .number(9)]))

        let page = try source(Self.page)
        assertSays(page, "<span className=\"project-details-title\">{t('projects.projectDetails')}</span>", in: Self.page)
        assertSays(page, "<a href=\"#project-tasks\">{t('projects.projectTasks')}</a>", in: Self.page)
        assertSays(page, "{started !== false ? <a href=\"#project-how-it-runs\">{t('projects.projectHowItRuns')}</a> : null}",
                   in: Self.page)
        assertSays(page, "<a href=\"#project-instructions\">{t('projects.projectInstructions')}</a>", in: Self.page)
        try assertShared(page, ["projectDetails", "projectTasks", "projectHowItRuns", "projectInstructions",
                                "projectMenuStart", "projectPressDoneEntry", "projectPressCancelEntry",
                                "projectPressReopenEntry", "projectMenuDelete", "projectDeleteTitle", "projectDeleteBody"],
                         in: Self.page)
        XCTAssertEqual(ProjectPage.detailsTitle, "Details")
        XCTAssertEqual(ProjectPage.DetailsLink.tasks.label, "Tasks")
        XCTAssertNotEqual(ProjectPage.DetailsLink.tasks.label(Self.zh), "Tasks")
        XCTAssertEqual(ProjectPage.detailsLinks(started: true), [.tasks, .howItRuns, .instructions])
        XCTAssertEqual(ProjectPage.detailsLinks(started: nil), [.tasks, .howItRuns, .instructions])
        XCTAssertEqual(ProjectPage.detailsLinks(started: false), [.tasks, .instructions])

        // The ⋯ menu: Start before the project has started, Record while it is open, Reopen once it is
        // not, and Delete only while nothing is filed under it.
        assertSays(page, "if (started === false) items.push({ key: 'start', label: t('projects.projectMenuStart'),", in: Self.page)
        assertSays(page, "entry: 'projects.projectPressDoneEntry',", in: Self.page)
        assertSays(page, "entry: 'projects.projectPressCancelEntry',", in: Self.page)
        assertSays(page, "entry: 'projects.projectPressReopenEntry',", in: Self.page)
        assertSays(page, "label: t(STATUS_PRESS.DONE.entry),", in: Self.page)
        XCTAssertEqual(ProjectPage.MenuAction.done.label, "Record as done…")
        XCTAssertEqual(ProjectPage.MenuAction.cancelled.label, "Record as cancelled…")
        XCTAssertEqual(ProjectPage.MenuAction.reopen.label, "Reopen project…")
        XCTAssertNotEqual(ProjectPage.MenuAction.reopen.label(Self.zh), "Reopen project…")
        assertSays(page, "if (project._count.tasks === 0) {", in: Self.page)
        assertSays(page, "items.push({ key: 'delete', label: t('projects.projectMenuDelete'), danger: true,", in: Self.page)
        XCTAssertEqual(ProjectPage.menuStatusActions(status: .open, started: false), [.start, .done, .cancelled])
        XCTAssertEqual(ProjectPage.menuStatusActions(status: .open, started: true), [.done, .cancelled])
        XCTAssertEqual(ProjectPage.menuStatusActions(status: .open, started: nil), [.done, .cancelled])
        XCTAssertEqual(ProjectPage.menuStatusActions(status: .done, started: true), [.reopen])
        XCTAssertEqual(ProjectPage.menuStatusActions(status: .cancelled, started: false), [.reopen])
        XCTAssertTrue(ProjectPage.menuOffersDelete(taskCount: 0))
        XCTAssertFalse(ProjectPage.menuOffersDelete(taskCount: 1))
        assertSays(page, "title={t('projects.projectDeleteTitle', { title: p.title })}", in: Self.page)
        assertSays(page, "description={t('projects.projectDeleteBody')}", in: Self.page)
        assertSays(page, "confirmText={t('common.delete')}", in: Self.page)
        XCTAssertEqual(ProjectPage.deleteTitle("Ship it"), "Delete “Ship it”?")
        XCTAssertEqual(ProjectPage.deleteMessage, Self.en.t(OrbitL10n.Projects.projectDeleteBody))
        XCTAssertEqual(ProjectPage.deleteConfirm, "Delete")
    }
}

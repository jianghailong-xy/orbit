import Foundation
import XCTest
@testable import OrbitKit

/// The project page says the same words on both clients. `ProjectPage.swift` is a port of six web
/// files, and both ends now read their words from the shared catalog: each word the native page
/// draws is checked to come from the same `projects.*` key the web source it came from reads, and
/// to read in English exactly as it did before the catalog.
///
/// A missing counterpart is a FAILURE, never an `XCTSkip`: a check that quietly opts out reports
/// green on exactly the day the thing it watches goes missing.
final class ProjectPageCopyParityTests: XCTestCase {

    private static let panorama = "src/web/src/components/ProjectPanoramaHeader.tsx"
    private static let acceptance = "src/web/src/components/ProjectAcceptanceCard.tsx"
    private static let coordinator = "src/web/src/components/ProjectCoordinatorCard.tsx"
    private static let progress = "src/web/src/components/ProjectProgressStatus.tsx"
    private static let integration = "src/web/src/components/ProjectIntegrationLine.tsx"
    private static let page = "src/web/src/pages/ProjectsPage.tsx"
    private static let swiftPage = "src/macos/OrbitKit/Sources/OrbitKit/App/ProjectPage.swift"
    private static let swiftSections = "src/macos/OrbitKit/Sources/OrbitKit/App/ProjectPageSections.swift"

    private enum ParityError: Error, CustomStringConvertible {
        case missing(String)
        var description: String {
            switch self {
            case .missing(let file):
                return "\(file) was not found above this test file. OrbitKit's ProjectPage is one half "
                    + "of a pair; if the web half moved, move this check with it rather than deleting it."
            }
        }
    }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
                    .replacingOccurrences(of: "['`]\\s*\\+\\s*['`]", with: "", options: .regularExpression)
                    .replacingOccurrences(of: "([=:])\\s*\\n\\s*(['`])", with: "$1 $2",
                                          options: .regularExpression)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw ParityError.missing(relative)
    }

    private func assertSays(_ web: String, _ literal: String, in file: String,
                            line: UInt = #line) {
        XCTAssertTrue(web.contains(literal), "\(file) no longer says \(literal)", line: line)
    }

    /// The web file reads `projects.<key>`, and so does this end's page.
    private func assertShared(_ web: String, _ keys: [String], in file: String, line: UInt = #line) throws {
        let swift = try source(Self.swiftPage) + source(Self.swiftSections)
        for key in keys {
            let qualified = key.contains(".") ? key : "projects.\(key)"
            XCTAssertTrue(web.contains("'\(qualified)'"), "\(file) no longer reads \(qualified)", line: line)
            let name = String(qualified.split(separator: ".")[1])
            let swiftName = qualified.hasPrefix("common.") ? "Common.\(name)" : "P.\(name)"
            XCTAssertTrue(swift.contains(swiftName) || swift.contains("OrbitL10n.Projects.\(name)"),
                          "ProjectPage no longer reads \(qualified)", line: line)
        }
    }

    private static let zh = OrbitL10n(.zhHans)

    /// Every `projects.*` key the native page reads is one the web reads too — but for the few
    /// sentences only this end draws (`projectNative…`) and the start's own word for a by-hand task.
    func testEveryKeyThePageReadsIsTheWebs() throws {
        let swift = try source(Self.swiftPage) + source(Self.swiftSections)
        var web = ""
        for file in [Self.panorama, Self.acceptance, Self.coordinator, Self.progress, Self.integration, Self.page,
                     "src/web/src/components/ProjectBlockers.tsx", "src/web/src/components/ProjectReadyToRun.tsx",
                     "src/web/src/components/ProjectGoalCard.tsx", "src/web/src/components/ProjectSections.tsx",
                     "src/web/src/components/ReplaceCoordinatorDialog.tsx", "src/web/src/lib/projectStart.ts",
                     // The landing-fix group and the run-reason words moved into the libs the page draws them from.
                     "src/web/src/lib/landingFix.ts", "src/web/src/lib/projectDependencyGraph.ts"] {
            web += (try? source(file)) ?? ""
        }
        let re = try NSRegularExpression(pattern: #"\bP\.([a-z][A-Za-z0-9]+)"#)
        let names = Set(re.matches(in: swift, range: NSRange(swift.startIndex..., in: swift)).compactMap {
            Range($0.range(at: 1), in: swift).map { String(swift[$0]) }
        })
        XCTAssertFalse(names.isEmpty)
        for name in names.sorted() where !name.hasPrefix("projectNative") && name != "startTaskByHand" {
            XCTAssertTrue(web.contains("projects.\(name)"), "the web's project page no longer reads projects.\(name)")
        }
    }

    func testWorkOverviewWords() throws {
        let web = try source(Self.panorama)
        let integrating = ProjectPanoramaBuckets(running: 1, ready: 1, blocked: 1, awaitingVerification: 1,
                                                 done: 4, failed: 1, cancelled: 1, integrating: 1,
                                                 onIntegrationLine: 1, onUpstream: 1, doneNotIntegrated: 1,
                                                 waitingForLanding: 1)
        try assertShared(web, ["projectLaneCanStart", "projectLaneCanStartManually", "projectLaneClosed",
                               "projectLaneContinuation", "projectLaneInProgress", "projectLaneLandedOn",
                               "projectLaneNoReceipt", "projectLaneNoTasks", "projectLaneNothingToLand",
                               "projectLaneNotOnMain", "projectLaneOnProjectBranch", "projectLaneVerifier",
                               "projectLaneWaitingDependencies", "projectLaneWaitingLanding", "projectPercentComplete",
                               "projectGroupPendingLanding", "projectLandedOn", "projectBucketAwaitingVerification",
                               "projectAttentionWaiting", "projectScopeReady", "common.running", "common.statusFailed",
                               "common.statusDone", "common.statusCancelled"], in: Self.panorama)
        // English reads as it did; Simplified Chinese reads every lane in its own words.
        for (line, started) in [(IntegrationLine?.some(.projectBranch), Bool?.none), (nil, false)] {
            let english = ProjectPage.overviewCells(integrating, taskCount: 9, line: line, started: started)
            let chinese = ProjectPage.overviewCells(integrating, taskCount: 9, line: line, started: started, l10n: Self.zh)
            XCTAssertEqual(english.map(\.key), chinese.map(\.key))
            for (en, zh) in zip(english, chinese) {
                XCTAssertNotEqual(en.label, zh.label, "\(en.key) is not translated")
            }
        }
        let cells = ProjectPage.overviewCells(integrating, taskCount: 9, line: .projectBranch)
        XCTAssertEqual(cells.first { $0.key == "blocked" }?.footnote.hasPrefix("1 waiting"), true)
        // …which is the integration read's, main until it answers.
        assertSays(web, "integrationLanes(loaded, integrationLine ?? null, mainBranch, t)", in: Self.panorama)
        assertSays(web, "mainBranch={mainBranchName(integration.data?.upstreamRef)}", in: Self.panorama)
        // Ready on a project nobody has started (mock board3 ②), in both shapes of the card.
        assertSays(web, "export const READY_UNTIL_STARTED = englishT('projects.projectReadyUntilStarted');", in: Self.panorama)
        assertSays(web, "const readyFootnote = notStarted ? t('projects.projectReadyUntilStarted') : paused ? t('projects.projectReadyWhilePaused')", in: Self.panorama)
        assertSays(web, "export const READY_WHILE_PAUSED = englishT('projects.projectReadyWhilePaused');", in: Self.panorama)
        assertSays(web, "ready: readyFootnote,", in: Self.panorama)
        assertSays(web, "lane.key === 'ready' ? { ...lane, footnote: readyFootnote } : lane)", in: Self.panorama)
        XCTAssertEqual(ProjectPage.readyUntilStarted, "starts when you start")
        XCTAssertEqual(ProjectPage.readyWhilePaused, "project is paused")
        XCTAssertEqual(ProjectPage.Words(Self.zh).readyUntilStarted, Self.zh.t(OrbitL10n.Projects.projectReadyUntilStarted))
    }

    /// An open project nobody has started is "Not started" (mock board3 ②), and grey — not the
    /// tag of one that runs.
    func testAProjectNobodyStartedIsTaggedNotStarted() throws {
        let web = try source(Self.page)
        assertSays(web, "{p.status === 'OPEN' && started === false ? (", in: Self.page)
        let words = try source("src/web/src/lib/projectStart.ts")
        assertSays(words, "export const NOT_STARTED = englishT('projects.startNotStarted');", in: "src/web/src/lib/projectStart.ts")
        XCTAssertEqual(StartProject.notStarted, "Not started")
    }

    func testCriteriaWords() throws {
        let web = try source(Self.acceptance)
        let swift = try source(Self.swiftPage)
        assertSays(web, "const MET = 'projects.acceptMet';", in: Self.acceptance)
        assertSays(web, "const NOT_MET = 'projects.acceptNotMet';", in: Self.acceptance)
        XCTAssertEqual(ProjectPage.metByItsWork, OrbitL10n(.en).t(OrbitL10n.Projects.acceptMet))
        XCTAssertEqual(ProjectPage.notMetByItsWork, OrbitL10n(.en).t(OrbitL10n.Projects.acceptNotMet))
        // The same clause and action tables, keyed the same way at both ends.
        for (clause, key) in [("NO_WORK_SERVES_IT", "acceptClauseNoWork"), ("SERVING_WORK_UNSETTLED", "acceptClauseUnsettled"),
                              ("DECLARATION_STALE", "acceptClauseStale"),
                              ("RUN_ACCEPTANCE_COMMAND", "acceptActionCommand"),
                              ("OBTAIN_INDEPENDENT_VERIFICATION_PASS", "acceptActionVerification"),
                              ("RECORD_VERIFICATION_VERDICT", "acceptActionVerdict"),
                              ("SUBMIT_EVIDENCE_AND_AWAIT_INDEPENDENT_DECISION", "acceptActionEvidence")] {
            assertSays(web, "\(clause): 'projects.\(key)'", in: Self.acceptance)
            XCTAssertTrue(swift.contains("\"\(clause)\": P.\(key)"), "ProjectPage's \(clause) is no longer projects.\(key)")
        }
        for clause in ["NO_WORK_SERVES_IT", "SERVING_WORK_UNSETTLED", "DECLARATION_STALE"] {
            let c = ProjectCriterion(id: "c", ordinal: 1, text: "t", satisfied: false,
                                     unmet: [ProjectCriterionUnmet(clause: clause)])
            let english = try XCTUnwrap(ProjectPage.criterionWork(c, integrationRef: nil)?.reasons.first?.sentence)
            let chinese = try XCTUnwrap(ProjectPage.criterionWork(c, integrationRef: nil, l10n: Self.zh)?.reasons.first?.sentence)
            XCTAssertNotEqual(english, chinese)
        }
        assertSays(web, "UNKNOWN: 'projects.acceptLandingUnknown'", in: Self.acceptance)
        for (landing, words) in [("LANDED", "on main"), ("UNKNOWN", "no merge receipt either way")] {
            let c = ProjectCriterion(id: "c", ordinal: 1, text: "t", satisfied: true, landing: landing)
            XCTAssertEqual(ProjectPage.criterionWork(c, integrationRef: nil)?.landing, words)
        }
        // Met on the project branch is not yet on the project's main branch, which the document names.
        assertSays(web, "tail: t('projects.acceptLandingNotOn', { main })", in: Self.acceptance)
        assertSays(web, "if (landing === 'LANDED') return { text: t('projects.acceptLandingOn', { branch: main }) };", in: Self.acceptance)
        assertSays(web, "mainBranch={mainBranchName(detail.data?.integration?.upstreamRef)}", in: Self.acceptance)
        let onBranch = ProjectCriterion(id: "c", ordinal: 1, text: "t", satisfied: true, landing: "ON_INTEGRATION_LINE")
        XCTAssertEqual(ProjectPage.criterionWork(onBranch, integrationRef: nil)?.landing, "on the project branch")
    }

    func testCoordinatorWords() throws {
        let web = try source(Self.coordinator)
        try assertShared(web, ["common.needsYou", "common.statusCompleted", "projectCoordinatorNotStarted",
                               "projectCoordinatorDeleted", "projectCoordinatorUnavailable"], in: Self.coordinator)
        for key in ["projectLastActiveNow", "projectLastActiveMinutes", "projectLastActiveHours", "projectLastActiveDays"] {
            assertSays(web, "'projects.\(key)'", in: Self.coordinator)
        }
        XCTAssertEqual(OrbitL10n(.en).t(OrbitL10n.Projects.projectCoordinatorNotStarted), "Not started")
        XCTAssertEqual(OrbitL10n(.en).t(OrbitL10n.Projects.projectCoordinatorUnavailable), "Cannot be opened")
    }

    func testOpenItemsAndCoordinatorProgressWords() throws {
        let web = try source(Self.progress)
        assertSays(web, "OPEN_ITEMS_HEADING = englishT('projects.projectOpenItems')", in: Self.progress)
        assertSays(web, "NEEDS_YOU_GROUP = englishT('projects.projectNeedsYouGroup')", in: Self.progress)
        XCTAssertEqual(ProjectPage.openItemsHeading, "Open items")
        XCTAssertEqual(ProjectPage.needsYouGroup, "Needs you")
        for (action, key) in [(ProjectOpenItemAction.review, "REVIEW"), (.answer, "ANSWER"), (.resume, "RESUME"),
                              (.openCoordinator, "OPEN_COORDINATOR"), (.openTaskSession, "OPEN_TASK_SESSION")] {
            XCTAssertNotNil(ProjectPage.actionLabel(action))
            XCTAssertNotEqual(ProjectPage.actionLabel(action), ProjectPage.actionLabel(action, l10n: Self.zh), key)
        }
        try assertShared(web, ["projectActionReview", "projectActionAnswer", "projectActionResume", "projectOpenCoordinator",
                               "projectActionOpenTaskSession", "projectWhoYou", "projectCoordinator",
                               "projectWaited", "projectGoesToYouIn", "projectDueToYou", "projectEscalatedAgo",
                               "projectWakeupLast", "projectSelfStartedNoLimit", "projectSelfStartedOf",
                               "projectSelfStartedPaused"], in: Self.progress)
        assertSays(web, "REVIEW: 'projects.projectActionReview'", in: Self.progress)
        assertSays(web, "const WHO = { OWNER: 'projects.projectWhoYou', COORDINATOR: 'projects.projectCoordinator' } as const;",
                   in: Self.progress)
        for (state, key) in [("DELIVERED", "projectWakeupDelivered"), ("QUEUED", "projectWakeupQueued"),
                             ("RETURNED", "projectWakeupReturned"), ("NONE", "projectWakeupNone")] {
            assertSays(web, "\(state): 'projects.\(key)'", in: Self.progress)
        }
        // The coordinator's request to start leads Needs you, and is counted there; the owner's own
        // Start… is counted in nothing.
        assertSays(web, "...(startRequest ? [startRequest] : []),", in: Self.progress)
        assertSays(web, "{ownStart ? <OwnStartRowView onStart={ownStart} /> : null}", in: Self.progress)
        let fuse = ProjectCoordinatorStatus.Fuse(selfStartedToday: 3, limit: 5)
        XCTAssertEqual(ProjectPage.selfStartedLine(fuse), "3 of 5")
    }

    /// The closing row in Open items: the coordinator's request leads Needs you beside the start
    /// request — Ready to close over the card's question, who asked and how many gaps it could not
    /// prove, and Review — and with nobody asking, the owner's own Record as done…, quiet.
    func testTheClosingRowsInOpenItemsAreTheWebs() throws {
        let web = try source(Self.progress)
        assertSays(web, "...(doneRequest ? [doneRequest] : []),", in: Self.progress)
        assertSays(web, "row.kind !== 'DONE_REQUEST'", in: Self.progress)
        assertSays(web, "{ownDone ? <OwnDoneRowView onRecord={ownDone} /> : null}", in: Self.progress)
        assertSays(web, "<div className=\"project-open-item-state is-ready-to-close\">{copy.readyToClose}</div>",
                   in: Self.progress)
        // The heading's full text is the app Tooltip's, shown only when the row cuts it off.
        assertSays(web, "<Tooltip content={copy.heading} truncatedOnly>", in: Self.progress)
        assertSays(web, "<div className=\"project-open-item-title\">{copy.heading}</div>", in: Self.progress)
        assertSays(web, "`${copy.openItemsDoneRequest} · ${row.doneRequest.gaps.length} ${copy.gapsItCouldntProve}`",
                   in: Self.progress)
        assertSays(web, "{projectDoneCopy(t).recordAsDoneRow}", in: Self.progress)
        assertSays(web, "<div className=\"project-open-item-line\">{projectDoneCopy(t).notAskedYet}</div>", in: Self.progress)
        let row = ProjectOpenItemRow(itemId: "d", kind: .unknown, title: ProjectDone.heading, waitingSince: "",
                                     doneRequest: DoneRequest(criteriaDigest: "c", judgment: "j", gaps: [
                                         AcceptedGap(criterionKey: "a"), AcceptedGap(criterionKey: "b"),
                                     ]))
        XCTAssertEqual(ProjectDone.requestRowDetail(row), "The coordinator asked · 2 gaps it couldn’t prove")
        XCTAssertEqual(ProjectPage.needsYouRows(ProjectOpenItemsView(needsYou: [row])), [],
                       "the request is drawn once, in its own row, as the browser filters it")
        // The owner's own Record as done… is a grey hint the Open items count leaves out (the browser
        // since 1f85c0afe): only the request counts as needing the owner.
        assertSays(web, "is-owner is-own-start is-hint project-open-item-done-own", in: Self.progress)
        // The web counts its sign-in waits (5cd4114e6, `signIns`) and its account wait (`accountWait`) among what
        // needs the owner; this app draws neither row yet, so its own count below is the requests alone.
        assertSays(web, "t('projects.projectNeedYouOldest', { count: String(needsYou.length + signIns.length + (accountWait ? 1 : 0)) })",
                   in: Self.progress)
        XCTAssertEqual(ProjectPage.openItemsSummary(status: .open, started: true, items: ProjectOpenItemsView())?.needsYou, 0,
                       "nobody asked: the owner's own row needs nobody")
        let asked = try XCTUnwrap(ProjectPage.openItemsSummary(status: .open, started: true,
                                                               items: ProjectOpenItemsView(doneRequest: row)))
        XCTAssertEqual(asked.needsYou, 1, "the coordinator's request is the one thing that needs the owner")
        XCTAssertEqual(asked.attention(OrbitL10n(.en)), "1 item needs you")
        XCTAssertEqual(asked.attention(Self.zh), Self.zh.t(OrbitL10n.Projects.projectNativeItemsNeedYou, ["count": .number(1)]))
    }

    /// The page's header: Ready to close beside the status while the coordinator asks, and once the
    /// project is done, who recorded it — in `doneProvenance`'s words.
    func testTheHeaderSaysReadyToCloseAndWhoRecordedItDone() throws {
        let web = try source(Self.page)
        assertSays(web, "<Badge tone=\"gold\">{projectDoneCopy(t).readyToClose}</Badge>", in: Self.page)
        // …only while the coordinator's request stands, not for every OPEN project (the browser since
        // 1f85c0afe; this client's `ProjectDone.readyToClose`).
        assertSays(web, "{p.status === 'OPEN' && doneRequest ? (", in: Self.page)
        assertSays(web, "const doneRequest = useOpenDoneRequest(id);", in: Self.page)
        assertSays(web, "<span className=\"project-done-provenance\">{doneProvenance(p, t)}</span>", in: Self.page)
        assertSays(web, "DONE: 'common.statusCompleted',", in: Self.page)
        XCTAssertEqual(ProjectDone.readyToClose, "Ready to close")
        XCTAssertEqual(ProjectDone.provenance(doneBy: .owner, acceptedGaps: 2), "recorded by you · 2 gaps accepted")
        XCTAssertEqual(ProjectDone.provenance(doneBy: .derived, acceptedGaps: 0), "recorded by Orbit")
        // Record as done opens the owner's door on a current server, the old status door on an older.
        assertSays(web, "const hasDoneGate = project.derivedDone != null && 'counts' in project.derivedDone;", in: Self.page)
    }

    func testIntegrationLineWords() throws {
        let web = try source(Self.integration)
        // How far ahead of the project's main branch, and when it last synced with it: `{main}` is
        // that branch by name, main on a project on main.
        try assertShared(web, ["projectTipPassing", "projectTipFailing", "projectTipNotChecked", "projectCommitsAhead",
                               "projectSyncedWith", "projectLastLandingCheck", "projectRunningJobs", "projectQueuedJobs"],
                         in: Self.integration)
        assertSays(web, "const main = mainBranchName(view.upstreamRef);", in: Self.integration)
    }

    func testTaskBandAndTagWords() throws {
        let web = try source(Self.page)
        try assertShared(web, ["common.running", "projectGroupPendingLanding", "projectWorkReadyNow",
                               "projectGroupAwaitingVerification", "projectGroupFailed", "projectGroupWaitingForLanding",
                               "projectGroupLanded", "projectGroupSettled", "projectGroupBlocked", "projectGroupBlockedLevel",
                               "projectWorkReadyAutomatic", "projectWorkReadyByHand", "projectVerificationFailed",
                               "projectVerifierMissing", "projectAwaitingVerifierRunning", "projectAwaitingVerifierBlocked",
                               "projectAwaitingApplyingResult", "projectAwaitingVerification", "common.statusFailed",
                               "projectWorkBlocked", "projectLandingQueued", "projectLandingConflictYou",
                               "projectLandingConflictCoordinator", "projectLandingChecksFailedYou",
                               "projectLandingChecksFailedCoordinator", "projectLandingErrorYou",
                               "projectLandingErrorCoordinator", "projectLandingAwaitingApproval", "projectLandingChecking",
                               "projectLandedOn", "projectLandedOnProjectBranch", "projectWaitsToLand",
                               "projectWaitingToBeSeen"], in: Self.page)
        let en = OrbitL10n(.en)
        XCTAssertEqual(en.t(OrbitL10n.Projects.projectGroupBlocked), "Blocked · no executable work at this level")
        XCTAssertEqual(en.t(OrbitL10n.Projects.projectGroupBlockedLevel, ["level": .number(2)]), "Blocked · topology level 2")
        XCTAssertEqual(en.t(OrbitL10n.Projects.projectWaitsToLand, ["count": .number(1)]), "Waits for 1 task to land")
        XCTAssertEqual(en.t(OrbitL10n.Projects.projectWaitsToLand, ["count": .number(3)]), "Waits for 3 tasks to land")
    }
}

import Foundation
import XCTest
@testable import OrbitKit

/// CONTRACT REVISION 29 ON THIS CLIENT (R29-11) — the view models under what R29-10 drew on the web:
///
///  - Delivery (§10.5 O-L1/O-L2): the start card and How it runs offer "Orbit lands it" / "The agent
///    pushes it", the agent's way only on a main line, and under it no merge into main asks anybody.
///  - The two items (§10.7/§10.8): `LANDING_UNOBSERVED` and `LANDED_WITHOUT_CONFIRMATION`, their
///    doors `Accept` and `Observe again`, and the handling line while an observation is in flight.
///  - The task row (§10.9): `Waiting to be seen on <branch> · <sha7>`, in Pending landing.
///  - The fifth owner item (owner 2026-10-28, §7.6 V12/V13): counted, named and pushed like the four.
///  - The owner confirmation card's `AGENT_PUSHED` landing.
///
/// Every word is held to the browser's own source, which R29-10 settled for the clients to copy
/// verbatim; a missing counterpart is a FAILURE, never an `XCTSkip`. The fixtures are the web test's
/// own (`ProjectProgressStatus.landingObservation.test.tsx`), so both ends are asked the same thing.
final class LandingObservationTests: XCTestCase {

    // MARK: the web's own words

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo(String)
        var description: String {
            switch self {
            case .noRepo(let path):
                return "\(path) was not found above this test file. This client is one half of a "
                    + "pair; if the web half moved, move this check with it rather than deleting it."
            }
        }
    }

    private func repoRoot(_ anchor: String) throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(anchor).path) { return dir }
            dir = dir.deletingLastPathComponent()
        }
        throw ParityError.noRepo(anchor)
    }

    /// A web source with its wrapped string literals put back together: where a long sentence breaks
    /// across lines is a formatting decision, while the words are the contract.
    private func web(_ relative: String) throws -> String {
        try String(contentsOf: try repoRoot(relative).appendingPathComponent(relative), encoding: .utf8)
            .replacingOccurrences(of: "['\"`]\\s*\\+\\s*['\"`]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "=\\s*\\n\\s*(['\"`])", with: "= $1", options: .regularExpression)
    }

    private func assertSays(_ source: String, _ needle: String, _ what: String,
                            file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(source.contains(needle),
                      "\(what): the web no longer says \(needle.debugDescription)", file: file, line: line)
    }

    private static let projectStart = "src/web/src/lib/projectStart.ts"
    private static let runSettings = "src/web/src/components/ProjectRunSettings.tsx"
    private static let promotionCard = "src/web/src/components/ProjectPromotionCard.tsx"
    private static let progressStatus = "src/web/src/components/ProjectProgressStatus.tsx"
    private static let projectsPage = "src/web/src/pages/ProjectsPage.tsx"
    private static let confirmationCard = "src/web/src/components/OwnerConfirmationCard.tsx"
    private static let workspaceView = "src/web/src/components/WorkspaceView.tsx"
    private static let projectAttention = "src/web/src/lib/projectAttention.ts"
    private static let sessionProjects = "src/web/src/lib/sessionProjects.ts"
    private static let shared = "src/shared/src/project-progress.ts"

    /// The browser's `${main}`, put where this end says the project's main branch.
    private static let main = "${main}"

    // MARK: fixtures (the web test's)

    private let now = RelativeTime.parse("2026-10-29T03:00:00.000Z")!

    private func row(_ json: String) throws -> ProjectOpenItemRow {
        try JSONDecoder().decode(ProjectOpenItemRow.self, from: Data(json.utf8))
    }

    /// A finished task of an AGENT_PUSH project whose commit the observation did not find on main.
    private func unobserved(assignee: String = "COORDINATOR", reason: String = "DEFAULT",
                            escalatedAt: String = "null",
                            actions: String = #"["OPEN_COORDINATOR","OPEN_TASK_SESSION","OBSERVE","CANCEL_TASK"]"#,
                            primary: String = "OPEN_TASK_SESSION", handling: String = "null") throws -> ProjectOpenItemRow {
        try row("""
        {"itemId":"4pLUnobserved00000001","kind":"LANDING_UNOBSERVED",
         "title":"Not on main yet: Ship the delivery mode picker",
         "detailLine":"Its commit was not found on the line · delivered 9f1c2ab7e4d0",
         "assignee":"\(assignee)","assigneeReason":"\(reason)",
         "waitingSince":"2026-10-29T02:35:00.000Z","escalateAt":null,"escalatedAt":\(escalatedAt),
         "taskId":"34npDeliveryPicker001","sessionId":"1TtDeliveryPickerRun1",
         "promotionId":null,"fuseEpisodeId":null,
         "delivery":{"state":"DELIVERED","sessionId":"34nkUBJx4xYwNbGqVojH7","at":"2026-10-29T02:36:00.000Z"},
         "actions":\(actions),
         "requiredAction":"This task’s work is not on main yet — record the commit that carries it, or send the task back to push it.",
         "primaryAction":"\(primary)","question":null,"facts":null,"handling":\(handling),"outcome":null}
        """)
    }

    /// The same item, handed to the owner by the coordinator: the owner's projection of the cell.
    private func handedOver(handling: String = "null") throws -> ProjectOpenItemRow {
        try unobserved(assignee: "OWNER", reason: "HANDED_OVER", escalatedAt: #""2026-10-29T02:55:00.000Z""#,
                       actions: #"["ASK_COORDINATOR_AGAIN","OPEN_TASK_SESSION","OBSERVE","CANCEL_TASK"]"#,
                       primary: "ASK_COORDINATOR_AGAIN", handling: handling)
    }

    /// The owner pressed Observe again, and the observation it queued has not run yet (§10.8, H1).
    private func handling(kind: String = "OBSERVE_LANDING", state: String = "QUEUED",
                          generation: Int = 3) -> String {
        #"{"sessionId":null,"userId":"2p7QMFOwEGtL5oaTxZHihm","reason":"I pushed the rebased commit to main by hand","startedAt":"2026-10-29T02:56:00.000Z","jobId":"4pObserveJob000000001","jobKind":"\#(kind)","generation":\#(generation),"state":"\#(state)"}"#
    }

    /// An observation's work, found on main without the owner's confirmation (§10.6 O-R3).
    private func landed(backfill: Bool = false) throws -> ProjectOpenItemRow {
        try row("""
        {"itemId":"\(backfill ? "4pULandedBackfill0001" : "4pULanded000000000001")",
         "kind":"LANDED_WITHOUT_CONFIRMATION",
         "title":"\(backfill ? "Reached main without your confirmation: 5 tasks"
                             : "Reached main without your confirmation: Fix the login redirect")",
         "detailLine":"\(backfill ? "On main: Fix the login redirect, Retry the export, Trim the logs and 2 more · seen by Orbit"
                                  : "7d3e9b01c2a4 is on main · seen by Orbit")",
         "assignee":"OWNER","assigneeReason":"DEFAULT",
         "waitingSince":"2026-10-29T01:00:00.000Z","escalateAt":null,"escalatedAt":null,
         "taskId":\(backfill ? "null" : #""34npLoginRedirect0001""#),
         "sessionId":\(backfill ? "null" : #""1TtLoginRedirectRun01""#),
         "promotionId":null,"fuseEpisodeId":null,
         "delivery":{"state":"NOT_REQUIRED","sessionId":"34nkUBJx4xYwNbGqVojH7","at":null},
         "actions":\(backfill ? #"["ACCEPT"]"# : #"["ACCEPT","OPEN_TASK_SESSION"]"#),
         "requiredAction":"This work reached main without your confirmation — accept it, or use Chat about this to have the coordinator file a task that reverts it.",
         "primaryAction":"ACCEPT","question":null,"facts":null,"handling":null,"outcome":null}
        """)
    }

    /// A project's observations failing three times running (§10.6 O-J4): about the line, no task.
    private func observeFailing() throws -> ProjectOpenItemRow {
        try row("""
        {"itemId":"4pIEObserve0000000001","kind":"INTEGRATION_ERROR","title":"Integration error: observing main",
         "detailLine":"","assignee":"OWNER","assigneeReason":"NO_COORDINATOR",
         "waitingSince":"2026-10-29T02:35:00.000Z","escalateAt":null,"escalatedAt":null,
         "taskId":null,"sessionId":null,"promotionId":null,"fuseEpisodeId":null,
         "delivery":{"state":"NOT_REQUIRED","sessionId":null,"at":null},
         "actions":["OBSERVE"],"primaryAction":"OBSERVE",
         "requiredAction":"Finished work is not recorded as landed until an observation of main succeeds — let a runner reach the repository, then look again.",
         "question":null,"facts":null}
        """)
    }

    private func doors(_ row: ProjectOpenItemRow) -> [[String]] {
        ExceptionCards.presses(row).map { [$0.label, $0.tier.rawValue, $0.consequence] }
    }

    // MARK: - the two items (§10.7) and their doors (§10.8)

    /// The new kinds and doors decode as themselves — `ACCEPT` and `OBSERVE` were `.unknown` here
    /// before, which `drawn` leaves undrawn — and so does the handling an observation is.
    func testTheTwoKindsTheirDoorsAndTheObservationDecode() throws {
        let landed = try landed()
        XCTAssertEqual(landed.kind, .landedWithoutConfirmation)
        XCTAssertEqual(landed.actions, [.accept, .openTaskSession])
        XCTAssertEqual(landed.primaryAction, .accept)

        let observing = try handedOver(handling: handling())
        XCTAssertEqual(observing.kind, .landingUnobserved)
        XCTAssertEqual(observing.actions, [.askCoordinatorAgain, .openTaskSession, .observe, .cancelTask])
        XCTAssertEqual(observing.handling, OpenItemHandling(reason: "I pushed the rebased commit to main by hand",
                                                            startedAt: "2026-10-29T02:56:00.000Z",
                                                            jobKind: "OBSERVE_LANDING", generation: 3,
                                                            state: "QUEUED"))
        // A handling this build cannot read costs that row and never the read that carried it.
        XCTAssertNil(try unobserved(handling: #"{"jobKind":7}"#).handling)
        XCTAssertNil(try observeFailing().handling, "absent is none")
    }

    /// LANDED_WITHOUT_CONFIRMATION is the owner's from birth: its own title heads it, the receipt is
    /// its line, Accept leads and Open task session follows — and there is no hand-close, because
    /// Accept is what it asks for (`open_item_resolve` refuses it).
    func testWorkThatLandedWithoutTheOwnerIsAcceptedOnItsOwnCard() throws {
        let landed = try landed()
        XCTAssertNil(ExceptionCards.heading(landed, now: now), "never escalated, so no escalation heading")
        XCTAssertEqual(ExceptionCards.headingLine(landed, now: now),
                       "Reached main without your confirmation: Fix the login redirect")
        XCTAssertNil(ExceptionCards.subject(landed, now: now), "the title is said once")
        XCTAssertEqual(ExceptionCards.facts(landed), .detailLine("7d3e9b01c2a4 is on main · seen by Orbit"))
        XCTAssertEqual(ExceptionCards.requiredAction(landed), landed.requiredAction)
        XCTAssertEqual(doors(landed), [
            ["Accept", "primary", "You accept the work as it landed, and this item closes."],
            ["Open task session", "secondary", "Open the task session to repair the branch."],
        ])
        XCTAssertFalse(ExceptionCards.markable(landed), "no Mark as handled on it")
        XCTAssertEqual(ExceptionCards.ownerLine(landed, now: now), "Owner: you · waiting 2h")
        // Its header is its own kind word — the banner's — and not "Escalated to you".
        XCTAssertEqual(ExceptionCards.title(landed.kind, isPause: false), "Landed without your confirmation")
        XCTAssertEqual(ExceptionCards.landedTitle, NeedsYouLogic.kindWord(.landedWithoutConfirmation))
        XCTAssertEqual(ExceptionCards.title(.landingUnobserved, isPause: false), ExceptionCards.escalatedTitle)
        XCTAssertEqual(ExceptionCards.title(nil, isPause: false), ExceptionCards.escalatedTitle,
                       "a card not read yet is drawn as the escalation it always was")
        XCTAssertEqual(ExceptionCards.title(.landedWithoutConfirmation, isPause: true), ExceptionCards.pauseTitle)

        // The deploy-time pass's one item per project names no task: Accept alone.
        let backfill = try self.landed(backfill: true)
        XCTAssertEqual(ExceptionCards.headingLine(backfill, now: now), "Reached main without your confirmation: 5 tasks")
        XCTAssertEqual(doors(backfill).map { [$0[0], $0[1]] }, [["Accept", "primary"]])

        // The card reads the title as two lines: the status, and the work it is about.
        XCTAssertTrue(ExceptionCards.landedTitleParts(landed.title)
            == ("Reached main without your confirmation", "Fix the login redirect"))
        XCTAssertTrue(ExceptionCards.landedTitleParts(backfill.title)
            == ("Reached main without your confirmation", "5 tasks"))
        XCTAssertTrue(ExceptionCards.landedTitleParts("Reached release/2.0 without your confirmation: Ship it")
            == ("Reached release/2.0 without your confirmation", "Ship it"))
        XCTAssertTrue(ExceptionCards.landedTitleParts("Something else")
            == (ExceptionCards.landedTitle, "Something else"))

        // Where the landed card is drawn — the conversation, the project page, Needs you — and what it offers.
        XCTAssertTrue(ExceptionCards.landedCardHere(landed))
        XCTAssertTrue(ExceptionCards.landedCardHere(backfill))
        XCTAssertFalse(ExceptionCards.landedCardHere(try observeFailing()), "an exception keeps its own card")
        XCTAssertTrue(ExceptionCards.landedAcceptable(landed))
        XCTAssertEqual(ExceptionCards.landedSessionLink(landed), ExceptionCards.openTaskSessionLink(landed))
        XCTAssertNil(ExceptionCards.landedSessionLink(backfill), "the deploy-time item names no session")

        // It is in the owner's group, so the conversation draws a card for it.
        let items = ProjectOpenItemsView(needsYou: [landed, backfill])
        XCTAssertEqual(ExceptionCards.cards(items).map(\.itemId), [landed.itemId, backfill.itemId])
    }

    /// LANDING_UNOBSERVED handed to the owner keeps its title as its first line under the heading
    /// that says how it became theirs, then the server's line about what was seen; its doors are the
    /// server's, Observe again among them, the hand-back leading.
    func testWorkNotSeenOnTheLineKeepsItsTitleUnderTheHandOver() throws {
        let row = try handedOver()
        XCTAssertEqual(ExceptionCards.headingLine(row, now: now), "Now yours — the coordinator handed it over")
        XCTAssertEqual(ExceptionCards.subject(row, now: now), "Not on main yet: Ship the delivery mode picker")
        XCTAssertEqual(ExceptionCards.facts(row),
                       .detailLine("Its commit was not found on the line · delivered 9f1c2ab7e4d0"))
        XCTAssertEqual(doors(row).map { [$0[0], $0[1]] }, [
            ["Ask the coordinator again", "primary"],
            ["Open task session", "secondary"],
            ["Observe again", "link"],
            ["Cancel task", "link"],
        ])
        XCTAssertEqual(ExceptionCards.actionConsequence(row, .observe),
                       "An observation of the line is queued with your reason.")
        XCTAssertFalse(ExceptionCards.markable(row), "it ends with a fact about the task, never by hand")
        XCTAssertEqual(ExceptionCards.ownerLine(row, now: now),
                       "Owner: you · waiting 25m · came to the owner at 20m")
        XCTAssertEqual(ExceptionCards.cards(ProjectOpenItemsView(needsYou: [row])).map(\.itemId), [row.itemId])

        // The item a project's failing observations open: Observe again is its one, leading door.
        XCTAssertEqual(doors(try observeFailing()), [
            ["Observe again", "primary", "An observation of the line is queued with your reason."],
        ])
    }

    /// While an observation is in flight the card says so in its own words — never as the rerun of a
    /// landing, and never with a generation, which for an observation is only the project's count of
    /// looks — with the reason it was asked for under it.
    func testAnObservationInFlightIsSaidInItsOwnWords() throws {
        let queued = try handedOver(handling: handling())
        XCTAssertEqual(ExceptionCards.handlingLine(queued, queued.handling!, now: now),
                       "Observing main… — queued · asked 4m ago")
        XCTAssertEqual(ExceptionCards.handlingRows(queued, now: now).map { [$0.label, $0.value] }, [
            ["Handling", "Observing main… — queued · asked 4m ago"],
            ["Reason", "I pushed the rebased commit to main by hand"],
        ])
        let running = try handedOver(handling: handling(state: "RUNNING"))
        XCTAssertEqual(ExceptionCards.handlingLine(running, running.handling!, now: now),
                       "Observing main… — running · asked 4m ago")
        XCTAssertEqual(ExceptionCards.handlingLine(running, running.handling!, now: now, main: "feature/v1.1.1"),
                       "Observing feature/v1.1.1… — running · asked 4m ago", "the project's main branch by name")
        XCTAssertEqual(ExceptionCards.observingLine("feature/v1.1.1"), "Observing feature/v1.1.1…")
        let said = ExceptionCards.handlingRows(running, now: now).map(\.value).joined(separator: "\n")
        XCTAssertFalse(said.contains("the rerun of the landing"))
        XCTAssertFalse(said.contains("generation 3"))

        // A rerun is still said as one: a task's landing, or a candidate's check of the merge into main.
        let rerun = try handedOver(handling: handling(kind: "LAND_TASK"))
        XCTAssertEqual(ExceptionCards.handlingLine(rerun, rerun.handling!, now: now),
                       "the rerun of the landing — generation 3 is queued · asked 4m ago")
        let recheck = try handedOver(handling: handling(kind: "CHECK_PROMOTION", state: "RUNNING", generation: 2))
        XCTAssertEqual(ExceptionCards.handlingLine(recheck, recheck.handling!, now: now, main: "master"),
                       "the re-check of the merge into master — generation 2 is running · asked 4m ago")
        // Nobody handling it: no rows at all.
        XCTAssertEqual(ExceptionCards.handlingRows(try handedOver(), now: now), [])
    }

    /// Observe again asks for the reason the door requires: trimmed, and a blank one is no press.
    /// Accept takes nothing. Both doors are the row's own to reach: the item, and its project.
    func testObserveAgainSendsTheTrimmedReasonAndAcceptNothing() throws {
        XCTAssertEqual(ExceptionCards.observeRequest("  I pushed the rebased commit to main by hand  "),
                       IntegrationObserveRequest(reason: "I pushed the rebased commit to main by hand"))
        XCTAssertNil(ExceptionCards.observeRequest(""))
        XCTAssertNil(ExceptionCards.observeRequest("   \n "))
        XCTAssertEqual(ExceptionCards.observeMaxLength, 2_000, "the door's own ceiling")
        let body = try JSONEncoder().encode(IntegrationObserveRequest(reason: "look again"))
        XCTAssertEqual(String(decoding: body, as: UTF8.self), #"{"reason":"look again"}"#)

        let backfill = try landed(backfill: true)
        XCTAssertTrue(ExceptionCards.addressed(backfill, .accept), "Accept answers the item itself")
        XCTAssertTrue(ExceptionCards.addressed(try observeFailing(), .observe),
                      "Observe again is the project's door, which needs nothing from the row")
    }

    /// Chat about this on work that landed without the owner tells the coordinator what it is — not
    /// that nobody acted on it, which is what an escalation says.
    func testChatAboutWorkThatLandedSaysWhatItIs() throws {
        let context = ExceptionCards.chatContext(projectTitle: "Payments", row: try landed(), isPause: false, now: now)
        XCTAssertTrue(context.hasPrefix("About the work in “Payments” that reached main without the owner's "
                                            + "confirmation — waiting on the owner for 2h:"), context)
        XCTAssertFalse(context.contains("no one acted on it"))
        XCTAssertTrue(context.contains("Reached main without your confirmation: Fix the login redirect"))
        XCTAssertTrue(context.contains("4pULanded000000000001"), "the address the coordinator acts on")
    }

    /// The project page's Open items row: the item is the fifth owner kind when the row is, an
    /// escalation when it is the work not seen; the row is a way in, and Accept is the card's.
    func testTheProjectPageRowLandsOnTheCard() throws {
        let landed = try landed()
        XCTAssertEqual(ProjectPage.ownerItemKind(landed), .landedWithoutConfirmation)
        XCTAssertEqual(ProjectPage.ownerItemKind(try handedOver()), .escalated)
        XCTAssertEqual(ProjectPage.primaryAction(landed), .openTaskSession)
        XCTAssertNil(ProjectPage.actionLabel(.accept))
        XCTAssertNil(ProjectPage.actionLabel(.observe))
        // The delivery card has no word for either kind on the web either: its header names them.
        XCTAssertEqual(OpenItemDeliveryCard.kindLabel(.landingUnobserved), OpenItemDeliveryCard.header)
        XCTAssertEqual(OpenItemDeliveryCard.kindLabel(.landedWithoutConfirmation), OpenItemDeliveryCard.header)
    }

    /// Every word the cards say, as the browser declares it: the web names each catalog key, and this
    /// client's words are that key's text in English (and the catalog carries it in Chinese).
    func testTheCardsWordsAreTheBrowsers() throws {
        let web = try web(Self.progressStatus)
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        typealias P = OrbitL10n.Projects
        let words: [(String, String, String, String, String)] = [
            ("ACCEPT: 'projects.projectActionAccept',", P.projectActionAccept, ExceptionCards.accept, "接受",
             "Accept's label"),
            ("OBSERVE: 'projects.projectActionObserve',", P.projectActionObserve, ExceptionCards.observeAgain,
             "重新观察", "Observe again's label"),
            ("ACCEPT: 'projects.projectWhyAccept',", P.projectWhyAccept,
             ExceptionCards.actionConsequences[.accept]!, "你接受已合入的工作，此事项随之关闭。", "Accept's consequence"),
            ("OBSERVE: 'projects.projectWhyObserve',", P.projectWhyObserve,
             ExceptionCards.actionConsequences[.observe]!, "对该线的一次观察会带着你的原因进入队列。",
             "Observe again's consequence"),
            ("export const OBSERVE_MODAL_TITLE = englishT('projects.projectObserveTitle');", P.projectObserveTitle,
             ExceptionCards.observeTitle, "再次查看该线？", "the question"),
            ("export const OBSERVE_MODAL_BODY =\n  englishT('projects.projectObserveBody');", P.projectObserveBody,
             ExceptionCards.observeBody,
             "运行器会获取该线，并在其中查找每个已完成任务的提交。找到的内容会记录为已合入，等待这些工作的任务随之开始。你的原因会被记录。",
             "what it does"),
            ("export const OBSERVE_REASON_LABEL = englishT('projects.projectObserveReason');", P.projectObserveReason,
             ExceptionCards.observeReason, "为什么要再次查看？", "the field"),
            ("export const OBSERVE_FAILED = englishT('projects.projectObserveFailed');", P.projectObserveFailed,
             ExceptionCards.notObserved, "观察未能进入队列", "its refusal"),
            ("export const ACCEPT_FAILED = englishT('projects.projectAcceptFailed');", P.projectAcceptFailed,
             ExceptionCards.notAccepted, "工作未能被接受", "Accept's refusal"),
            ("export const HANDLING_TAG = englishT('projects.projectTagHandling');", P.projectTagHandling,
             ExceptionCards.handlingLabel, "处理中", "the handling row"),
            ("{reason ? <FactRow label={t('projects.projectFactReason')}>{reason}</FactRow> : null}",
             P.projectFactReason, ExceptionCards.reasonLabel, "原因", "the reason row"),
        ]
        for (needle, key, said, chinese, what) in words {
            assertSays(web, needle, what)
            XCTAssertEqual(en.t(key), said, what)
            XCTAssertEqual(zh.t(key), chinese, what)
        }
        assertSays(web, "<FactRow label={t('projects.projectTagHandling')}>{handlingLine(row, handling, now, main, t)}</FactRow>",
                   "the handling row's line")

        // The observation's own line, and the whole handling line around it.
        assertSays(web, "return t('projects.projectObserving', { branch });", "the observation's line")
        XCTAssertEqual(ExceptionCards.observingLine("main"), en.t(P.projectObserving, ["branch": "main"]))
        XCTAssertEqual(zh.t(P.projectObserving, ["branch": "main"]), "正在观察 main…")
        assertSays(web, "if (handling.jobKind === 'OBSERVE_LANDING') {", "the observation's own words")
        assertSays(web, "? t('projects.projectHandlingObservingRunning', { line, ago: asked })",
                   "the observation's whole line, running")
        assertSays(web, ": t('projects.projectHandlingObservingQueued', { line, ago: asked });",
                   "the observation's whole line, queued")
        XCTAssertEqual(en.t(P.projectHandlingObservingQueued, ["line": "Observing main…", "ago": "2m ago"]),
                       "Observing main… — queued · asked 2m ago")
        XCTAssertEqual(en.t(P.projectHandlingObservingRunning, ["line": "Observing main…", "ago": "2m ago"]),
                       "Observing main… — running · asked 2m ago")
        XCTAssertEqual(zh.t(P.projectHandlingObservingQueued, ["line": "L", "ago": "2 分钟前"]), "L 排队中 · 2 分钟前发起")

        // A rerun's line: which rerun, its generation, where it is.
        assertSays(web, "? t('projects.projectHandlingRunning', args)", "a rerun's line, running")
        assertSays(web, ": t('projects.projectHandlingQueued', args);", "a rerun's line, queued")
        XCTAssertEqual(en.t(P.projectHandlingRunning, ["rerun": "R", "generation": "2", "ago": "2m ago"]),
                       "R — generation 2 is running · asked 2m ago")
        XCTAssertEqual(en.t(P.projectHandlingQueued, ["rerun": "R", "generation": "2", "ago": "2m ago"]),
                       "R — generation 2 is queued · asked 2m ago")
        XCTAssertEqual(zh.t(P.projectHandlingRunning, ["rerun": "R", "generation": "2", "ago": "A"]),
                       "R：第 2 代运行中 · A发起")
        assertSays(web, "return check ? t('projects.projectRerunMerge', { branch: main }) : t('projects.projectRerunLanding');",
                   "which rerun")
        let item = try landed()
        XCTAssertEqual(ExceptionCards.rerunOf(item, jobKind: "CHECK_PROMOTION", main: "main"),
                       en.t(P.projectRerunMerge, ["branch": "main"]))
        XCTAssertEqual(ExceptionCards.rerunOf(item, jobKind: "LAND_TASK", main: "main"), en.t(P.projectRerunLanding))
        XCTAssertEqual(zh.t(P.projectRerunMerge, ["branch": "main"]), "重新检查合并到 main")
        assertSays(web, "if (action === 'ASK_COORDINATOR_AGAIN' || action === 'ACCEPT' || action === 'OBSERVE') "
                       + "return row.itemId;", "the two doors need nothing from the row but the row")
        // An item the owner has from birth wears the owner's amber, as this client's card always does.
        assertSays(web, "tone={row.assignee === 'OWNER' ? 'owner' : 'coordinator'}", "the owner's amber")
    }

    // MARK: - the task row (§10.9)

    private func task(_ id: String, state: String, sha: String? = nil) -> ProjectTaskRow {
        ProjectTaskRow(id: id, title: id, status: "DONE", dependencyState: "READY", workState: "DONE",
                       integration: ProjectTaskIntegration(state: state, deliveredSha: sha))
    }

    /// An AGENT_PUSH task finished and not yet seen on its line waits in Pending landing, naming the
    /// commit it waits to see; once a receipt says it is there it reads On main, in Landed.
    func testATaskWaitingToBeSeenNamesItsCommitAndWaitsInPendingLanding() throws {
        let frozen = task("o1", state: "AWAITING_OBSERVATION", sha: "9f1c2ab7e4d0b5a6c3f8e1d2a7b4c9e0f1a2b3c4")
        let moving = task("o2", state: "AWAITING_OBSERVATION")
        let seen = task("o3", state: "ON_UPSTREAM")
        XCTAssertEqual(ProjectPage.integrationTag(frozen, ref: nil, upstreamRef: "main")?.text,
                       "Waiting to be seen on main · 9f1c2ab")
        XCTAssertEqual(ProjectPage.integrationTag(moving, ref: nil, upstreamRef: "main")?.text,
                       "Waiting to be seen on main", "the words alone while the identity is not frozen")
        XCTAssertEqual(ProjectPage.integrationTag(frozen, ref: nil, upstreamRef: "refs/heads/feature/v1.1.1")?.text,
                       "Waiting to be seen on feature/v1.1.1 · 9f1c2ab")
        XCTAssertEqual(ProjectPage.integrationTag(frozen, ref: nil, upstreamRef: nil)?.tone, .neutral)
        XCTAssertEqual(ProjectPage.integrationTag(seen, ref: nil, upstreamRef: "main")?.text, "On main")
        XCTAssertEqual(ProjectPage.waitingToBeSeenOn("feature/v1.1.1",
                                                     deliveredSha: "0123456789abcdef0123456789abcdef01234567"),
                       "Waiting to be seen on feature/v1.1.1 · 0123456")
        XCTAssertEqual(ProjectPage.waitingToBeSeenOn("main", deliveredSha: nil), "Waiting to be seen on main")
        // Not seen is not landed.
        XCTAssertEqual(ProjectPage.taskGroups([frozen, moving, seen]).map { [$0.key] + $0.tasks.map(\.id) },
                       [["integrating", "o1", "o2"], ["landed", "o3"]])
        XCTAssertEqual(ProjectPage.taskGroups([frozen]).first?.heading, "Pending landing")

        let decoded = try JSONDecoder().decode(ProjectTaskIntegration.self, from: Data("""
            {"state":"AWAITING_OBSERVATION","since":"2026-10-29T02:40:00Z","handler":null,"openItemId":null,
             "jobId":null,"checksRunningForMs":null,"deliveredSha":"9f1c2ab7e4d0","mainBranch":"main"}
            """.utf8))
        XCTAssertEqual(decoded.deliveredSha, "9f1c2ab7e4d0")

        let web = try web(Self.projectsPage)
        assertSays(web, "const words = t('projects.projectWaitingToBeSeen', { branch });", "the row's words")
        assertSays(web, "return deliveredSha ? `${words} · ${deliveredSha.slice(0, 7)}` : words;", "and its commit")
        assertSays(web, "return { text: waitingToBeSeenOn(branches.upstreamRef ?? 'main', integration.deliveredSha, t), "
                       + "color: 'default' };", "on the project's main branch, in the plain tone")
        XCTAssertEqual(ProjectPage.waitingToBeSeenOn("main", deliveredSha: "9f1c2ab7e4d0", l10n: OrbitL10n(.zhHans)),
                       "等待在 main 上确认 · 9f1c2ab")
        // FIXING (revision 42) is in Pending landing at both ends (`ProjectPage.integratingStates`).
        assertSays(web, "'QUEUED', 'RUNNING', 'CONFLICT', 'CHECK_FAILED', 'ERROR', 'FIXING', 'AWAITING_OWNER', 'AWAITING_OBSERVATION',",
                   "in Pending landing")
    }

    // MARK: - Delivery (§10.5 O-L1/O-L2)

    private func settings(_ line: IntegrationLine) -> ProjectStartSettings {
        ProjectStartSettings(line: line, projectBranchName: nil, upstreamRef: "refs/heads/main",
                             maxConcurrentTasks: 2, mergeCheckCommand: nil)
    }

    private func standing(_ mode: DeliveryMode?, line: IntegrationLine? = .main,
                          locked: Bool = false) -> ProjectIntegrationView {
        ProjectIntegrationView(line: line, ref: line == .projectBranch ? "project/p1" : "main",
                               upstreamRef: "main", repository: "acme/payments", locked: locked,
                               deliveryMode: mode)
    }

    /// The start card offers the choice once the read says the server takes it: what the project
    /// chose when that is the agent's way on a line that stays main, Orbit's otherwise.
    func testTheStartCardOffersDeliveryOnlyWhereTheServerTakesIt() {
        XCTAssertNil(StartSettingsDraft(settings(.main), standing: standing(nil)).deliveryMode,
                     "an older server: no choice, and no row")
        XCTAssertNil(StartSettingsDraft(settings(.main)).deliveryMode, "a read that did not come back says nothing")
        XCTAssertEqual(StartSettingsDraft(settings(.main), standing: standing(.platform)).deliveryMode, .platform)
        XCTAssertEqual(StartSettingsDraft(settings(.main), standing: standing(.agentPush)).deliveryMode, .agentPush)
        XCTAssertEqual(StartSettingsDraft(settings(.projectBranch), standing: standing(.agentPush)).deliveryMode,
                       .platform, "a start that leaves the project on a project branch is Orbit's")
    }

    /// Under the agent's way the start card says no merge into main asks anybody — in its sentence
    /// and in what still comes to the owner — and a line moved off main takes it back to Orbit's.
    func testTheAgentsWayChangesWhatTheStartCardSays() {
        var draft = StartSettingsDraft(settings(.main), standing: standing(.platform))
        XCTAssertFalse(draft.agentPushes)
        XCTAssertEqual(draft.automaticSays, RunSettings.automaticSays(line: .main, hasMergeCheck: false, main: "main"))
        XCTAssertEqual(draft.deliveryHint,
                       "The agent doesn’t push to main: Orbit lands its branch once the work is accepted.")

        draft.deliveryMode = .agentPush
        XCTAssertTrue(draft.agentPushes)
        XCTAssertEqual(draft.automaticSays,
                       "The coordinator decides when each task is done. The agent pushes each task’s work to main itself.")
        XCTAssertEqual(draft.deliveryHint, "No merge card. The agent pushes to main itself, and Orbit records each commit once it sees it there.")

        let merges = { (mode: DeliveryMode) in
            StartProject.comesToYou(line: .main, ownerConfirmed: [],
                                    escalationSeconds: 7_200, main: "main", deliveryMode: mode).map(\.text)
        }
        XCTAssertTrue(merges(.platform).contains("Each merge into main"))
        XCTAssertFalse(merges(.agentPush).contains("Each merge into main"), "nobody is asked to merge it")
        XCTAssertEqual(merges(.agentPush), ["Any change to the criteria", "Problems it can’t resolve within 2 h"])

        // Off a main line the agent cannot push: the menu goes back to Orbit's, and the line under it
        // says why.
        draft.chooseLine(.projectBranch)
        XCTAssertEqual(draft.deliveryMode, .platform)
        XCTAssertFalse(draft.agentPushes)
        XCTAssertEqual(draft.deliveryHint, "The agent can push only on a project that lands directly into main. "
                       + "On a project branch, Orbit lands the work.")
        var older = StartSettingsDraft(settings(.main))
        older.chooseLine(.projectBranch)
        XCTAssertNil(older.deliveryMode, "a card that offered no choice records none")
    }

    /// The start sends the delivery only with a main line — the door refuses AGENT_PUSH anywhere else
    /// (409 `DELIVERY_MODE_NEEDS_MAIN_LINE`) — and a card that offered no choice sends none.
    func testTheStartSendsTheDeliveryOnlyWithAMainLine() throws {
        let request = ProjectStartRequest(settings: settings(.main), why: "", criteriaDigest: "sha256:abc")
        func body(_ draft: StartSettingsDraft) throws -> [String: Any] {
            let data = try JSONEncoder().encode(StartProject.body(request: request, draft: draft, requestId: nil))
            return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        }
        var draft = StartSettingsDraft(settings(.main), standing: standing(.agentPush))
        XCTAssertEqual(try body(draft)["deliveryMode"] as? String, "AGENT_PUSH")
        draft.deliveryMode = .platform
        XCTAssertEqual(try body(draft)["deliveryMode"] as? String, "PLATFORM")
        draft.chooseLine(.projectBranch)
        XCTAssertNil(try body(draft)["deliveryMode"], "a project branch sends none")
        XCTAssertNil(try body(StartSettingsDraft(settings(.main)))["deliveryMode"], "no choice, none sent")
    }

    /// How it runs: the choice does not lock, the agent's way is drawn but not offered off main with
    /// the reason, and each write carries only what moved — a line leaving main takes the delivery
    /// back to Orbit's in the same write.
    func testHowItRunsOffersAndWritesTheDelivery() throws {
        XCTAssertFalse(RunSettings.deliveryShown(standing(nil)), "an older server draws no row")
        XCTAssertTrue(RunSettings.deliveryShown(standing(.platform)))

        let onMain = RunSettings.deliveryChoices(line: .main, main: "main")
        XCTAssertEqual(onMain.map { [$0.label, $0.hint] }, [
            ["Orbit lands it", "The agent doesn’t push to main: Orbit lands its branch once the work is accepted."],
            ["The agent pushes it", "No merge card. The agent pushes to main itself, and Orbit records each commit once it sees it there."],
        ])
        XCTAssertEqual(onMain.map(\.offered), [true, true])
        let offMain = RunSettings.deliveryChoices(line: .projectBranch, main: "main")
        XCTAssertEqual(offMain.map(\.offered), [true, false])
        XCTAssertEqual(offMain[1].hint, "The agent can push only on a project that lands directly into main. "
                       + "On a project branch, Orbit lands the work.")
        XCTAssertEqual(RunSettings.deliveryChoices(line: nil).map(\.offered), [true, false],
                       "a line nobody decided offers it no more than a project branch does")

        let pushing = standing(.agentPush, locked: true)
        XCTAssertEqual(RunSettings.delivery(of: pushing), .agentPush)
        XCTAssertEqual(RunSettings.delivery(of: standing(.agentPush, line: .projectBranch)), .platform)
        XCTAssertEqual(RunSettings.deliveryWrite(pushing, to: .platform), UpdateProjectIntegrationRequest(deliveryMode: .platform),
                       "it does not lock with the line")
        XCTAssertNil(RunSettings.deliveryWrite(pushing, to: .agentPush), "no move, no write")
        XCTAssertNil(RunSettings.deliveryWrite(standing(.platform, line: .projectBranch), to: .agentPush),
                     "the door would refuse it off main")
        XCTAssertNil(RunSettings.deliveryWrite(standing(nil), to: .agentPush), "only to a server that reads it")

        XCTAssertEqual(RunSettings.lineWrite(standing(.agentPush), to: .projectBranch),
                       UpdateProjectIntegrationRequest(line: .projectBranch, deliveryMode: .platform))
        XCTAssertEqual(RunSettings.lineWrite(standing(.platform), to: .projectBranch),
                       UpdateProjectIntegrationRequest(line: .projectBranch))
        XCTAssertEqual(RunSettings.lineWrite(standing(.agentPush, line: nil), to: .main),
                       UpdateProjectIntegrationRequest(line: .main))

        // What the line and Automatic say while the agent pushes.
        XCTAssertEqual(RunSettings.lineMainHint(pushing, main: "main"),
                       "For a single task or an urgent fix. The agent pushes each task’s work to main itself.")
        XCTAssertEqual(RunSettings.lineMainHint(standing(.platform), main: "main"), RunSettings.lineMainHint("main"))
        XCTAssertEqual(RunSettings.automaticHint(pushing, main: "main"),
                       "The coordinator runs it for you: it decides when each task is done and handles failed tasks "
                       + "and work not seen on main. The agent pushes each task’s work to main itself. The criteria "
                       + "and anything irreversible stay yours.")
        XCTAssertEqual(RunSettings.automaticHint(standing(.platform), main: "main"), RunSettings.automaticHint(.main))
        XCTAssertEqual(RunSettings.automaticHint(standing(.platform, line: .projectBranch), main: "main"),
                       RunSettings.automaticHint(.projectBranch))
        // Orbit's way on main points at Delivery; a server with no Delivery row keeps the older words.
        XCTAssertEqual(RunSettings.automaticHint(standing(.platform), main: "main"),
                       "The coordinator runs it for you: it decides when each task is done and handles conflicts "
                       + "and failed checks. Merging into main always asks you — to skip that card, choose “The "
                       + "agent pushes it” under Delivery. The criteria and anything irreversible stay yours.")
        XCTAssertEqual(RunSettings.automaticHint(standing(nil), main: "develop"),
                       "The coordinator runs it for you: it decides when each task is done and handles conflicts "
                       + "and failed checks. Merging into develop always asks you — a project that lands directly on "
                       + "develop never merges by itself. The criteria and anything irreversible stay yours.")
        XCTAssertEqual(RunSettings.automaticHint(standing(nil, line: .projectBranch), main: "main"),
                       RunSettings.automaticHint(.projectBranch))

        let encoded = try JSONEncoder().encode(UpdateProjectIntegrationRequest(line: .projectBranch, deliveryMode: .platform))
        let sent = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [String: String])
        XCTAssertEqual(sent, ["line": "PROJECT_BRANCH", "deliveryMode": "PLATFORM"])
        XCTAssertFalse(UpdateProjectIntegrationRequest(deliveryMode: .agentPush).isEmpty)

        let read = try JSONDecoder().decode(ProjectIntegrationView.self, from: Data("""
            {"line":"MAIN","ref":"main","upstreamRef":"main","locked":true,"deliveryMode":"AGENT_PUSH",
             "deliveryModeChosenAt":"2026-10-29T01:00:00Z","integratingCount":0,"queuedCount":0,"landTasks":[]}
            """.utf8))
        XCTAssertEqual(read.deliveryMode, .agentPush)
        let older = try JSONDecoder().decode(ProjectIntegrationView.self, from: Data(#"{"line":"MAIN","ref":"main"}"#.utf8))
        XCTAssertNil(older.deliveryMode)
    }

    // MARK: - why the merge card asks, and the switch to the agent's way (owner 2026-11-10)

    private func candidate(_ state: PromotionState, into: String = "refs/heads/feature/v1.1.1") -> ProjectPromotionView {
        ProjectPromotionView(promotionId: "pr1", state: state, sourceRef: "refs/heads/orbit/fix", sourceSha: "abc",
                             upstreamRef: into)
    }

    /// The press to the agent's way asks first only from Orbit's way, only where the write would go,
    /// and only while a merge into main is live.
    func testTheSwitchToTheAgentsWayAsksOnlyWhileAMergeIsLive() {
        XCTAssertTrue(RunSettings.deliveryMayAsk(standing(.platform), to: .agentPush))
        XCTAssertFalse(RunSettings.deliveryMayAsk(standing(.agentPush), to: .platform), "back to Orbit's never asks")
        XCTAssertFalse(RunSettings.deliveryMayAsk(standing(.agentPush), to: .agentPush), "no move, no question")
        XCTAssertFalse(RunSettings.deliveryMayAsk(standing(.platform, line: .projectBranch), to: .agentPush),
                       "a write that would not go asks nothing")
        XCTAssertFalse(RunSettings.deliveryMayAsk(standing(nil), to: .agentPush))

        for state in [PromotionState.checking, .ready, .confirmed, .rechecking] {
            XCTAssertTrue(RunSettings.mergeLive(candidate(state)), "\(state)")
        }
        for state in [PromotionState.merged, .blocked, .declined, .cancelled, .superseded, .unknown] {
            XCTAssertFalse(RunSettings.mergeLive(candidate(state)), "\(state)")
        }
        XCTAssertFalse(RunSettings.mergeLive(nil))

        XCTAssertEqual(RunSettings.agentPushConfirmTitle("feature/v1.1.1"), "Let the agent push to feature/v1.1.1?")
        XCTAssertEqual(RunSettings.agentPushConfirmBody("main"),
                       "Tasks finished from now on are pushed by their agent: no merge card, and Orbit merges nothing "
                       + "into main. Merges already waiting for you stay until you answer them.")
        XCTAssertEqual(RunSettings.agentPushConfirm, "Let the agent push")
        XCTAssertEqual(RunSettings.agentPushCancel, "Cancel")
    }

    /// The asking card says why it asks only when every fact is read and true: READY, a main line,
    /// Orbit's way. Every project is Automatic, so no switch is read.
    func testTheAskingCardSaysWhyOnlyWhenEveryFactSaysSo() {
        let ready = candidate(.ready)
        XCTAssertEqual(PromotionCards.askReason(ready, line: .main, deliveryMode: .platform),
                       "Asks you because this project lands directly on feature/v1.1.1, where no merge happens by itself.")
        XCTAssertNil(PromotionCards.askReason(candidate(.checking), line: .main, deliveryMode: .platform))
        XCTAssertNil(PromotionCards.askReason(ready, line: .projectBranch, deliveryMode: .platform))
        XCTAssertNil(PromotionCards.askReason(ready, line: .main, deliveryMode: .agentPush))
        XCTAssertNil(PromotionCards.askReason(ready, line: nil, deliveryMode: .platform), "line not read")
        XCTAssertNil(PromotionCards.askReason(ready, line: .main, deliveryMode: nil), "delivery not read")
        XCTAssertNil(PromotionCards.askReason(nil, line: .main, deliveryMode: .platform))
        XCTAssertEqual(PromotionCards.letAgentPushInstead, "Let the agent push instead…")
    }

    /// Every sentence about the delivery, as the browser writes it for the project's main branch.
    func testTheDeliveryWordsAreTheBrowsers() throws {
        let web = try web(Self.projectStart)
        let settings = try self.web(Self.runSettings)
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        typealias P = OrbitL10n.Projects
        // The row and its two ways: drawn straight from the catalog on the web, the same keys here.
        assertSays(settings, "{t('projects.startRunDelivery')}</div>", "the row")
        assertSays(settings, "<b>{t('projects.startRunDeliveryPlatform')}</b>", "Orbit's way")
        assertSays(settings, "<b>{t('projects.startRunDeliveryAgentPush')}</b>", "the agent's way")
        XCTAssertEqual(RunSettings.delivery, en.t(P.startRunDelivery))
        XCTAssertEqual(RunSettings.delivery, "Delivery")
        XCTAssertEqual(RunSettings.deliveryPlatform, "Orbit lands it")
        XCTAssertEqual(RunSettings.deliveryAgentPush, "The agent pushes it")
        XCTAssertEqual(RunSettings.Words(zh).delivery, "交付")
        XCTAssertEqual(RunSettings.Words(zh).deliveryPlatform, "由 Orbit 合入")
        XCTAssertEqual(RunSettings.Words(zh).deliveryAgentPush, "由代理推送")

        // Every sentence that names the main branch: the web's function renders the key, and so
        // does this client's, in either language.
        let sentences: [(String, String, (String, OrbitL10n) -> String, String)] = [
            ("return t('projects.startRunDeliveryPlatformHint', { main });", P.startRunDeliveryPlatformHint,
             { RunSettings.deliveryPlatformHint($0, l10n: $1) }, "what Orbit's way means"),
            ("return t('projects.startRunDeliveryAgentPushHint', { main });", P.startRunDeliveryAgentPushHint,
             { RunSettings.deliveryAgentPushHint($0, l10n: $1) }, "what the agent's way means"),
            ("return t('projects.startRunDeliveryNeedsMainLine', { main });", P.startRunDeliveryNeedsMainLine,
             { RunSettings.deliveryNeedsMainLine($0, l10n: $1) }, "why the agent's way is not offered"),
            ("return t('projects.startRunLineMainHintAgentPush', { main });", P.startRunLineMainHintAgentPush,
             { RunSettings.lineMainHintAgentPush($0, l10n: $1) }, "Directly into main's hint"),
            ("return t('projects.startRunAutomaticHintAgentPush', { main });", P.startRunAutomaticHintAgentPush,
             { RunSettings.automaticHintAgentPush($0, l10n: $1) }, "How it runs' Coordinator sentence"),
            ("return t('projects.startRunAutomaticHintMainNoDelivery', { main });",
             P.startRunAutomaticHintMainNoDelivery,
             { RunSettings.automaticHintMainNoDelivery($0, l10n: $1) }, "the Coordinator sentence with no Delivery row"),
            ("return t('projects.startRunAgentPushConfirmTitle', { main });", P.startRunAgentPushConfirmTitle,
             { RunSettings.agentPushConfirmTitle($0, l10n: $1) }, "the switch's question"),
            ("return t('projects.startRunAgentPushConfirmBody', { main });", P.startRunAgentPushConfirmBody,
             { RunSettings.agentPushConfirmBody($0, l10n: $1) }, "what the switch leaves standing"),
        ]
        for (needle, key, said, what) in sentences {
            assertSays(web, needle, what)
            XCTAssertEqual(said("trunk", en), en.t(key, ["main": "trunk"]), what)
            XCTAssertEqual(said("trunk", zh), zh.t(key, ["main": "trunk"]), what)
            XCTAssertNotEqual(said("trunk", zh), said("trunk", en), what)
        }
        XCTAssertEqual(RunSettings.deliveryPlatformHint("trunk"),
                       "The agent doesn’t push to trunk: Orbit lands its branch once the work is accepted.")
        XCTAssertEqual(RunSettings.deliveryAgentPushHint("trunk"),
                       "No merge card. The agent pushes to trunk itself, and Orbit records each commit once it sees it there.")
        XCTAssertEqual(RunSettings.agentPushConfirmTitle("trunk"), "Let the agent push to trunk?")
        XCTAssertEqual(RunSettings.agentPushConfirmTitle("trunk", l10n: zh), "让代理推送到 trunk？")
        XCTAssertEqual(RunSettings.deliveryNeedsMainLine("trunk", l10n: zh),
                       "只有直接合入 trunk 的项目才能由代理推送。使用项目分支时，由 Orbit 合入工作。")
        assertSays(web, "export const RUN_AGENT_PUSH_CONFIRM = englishT('projects.startRunAgentPushConfirm');",
                   "the switch's press")
        assertSays(web, "export const RUN_AGENT_PUSH_CANCEL = englishT('common.cancel');", "and its way out")
        XCTAssertEqual(RunSettings.agentPushConfirm, "Let the agent push")
        XCTAssertEqual(RunSettings.agentPushCancel, en.t(OrbitL10n.Common.cancel))
        XCTAssertEqual(RunSettings.Words(zh).agentPushConfirm, "让代理推送")
        XCTAssertEqual(RunSettings.Words(zh).agentPushCancel, "取消")
        let card = try self.web(Self.promotionCard)
        // The merge card's two lines come from the same catalog keys at both ends.
        assertSays(card, "return t('projects.promoteAsksBecauseMain', { branch: main });", "why the merge card asks")
        assertSays(card, "export const LET_THE_AGENT_PUSH_INSTEAD = englishT('projects.promoteLetAgentPush');",
                   "the press under it")
        XCTAssertEqual(PromotionCards.askReason(Self.main),
                       "Asks you because this project lands directly on \(Self.main), where no merge happens by itself.")
        XCTAssertEqual(PromotionCards.letAgentPushInstead, "Let the agent push instead…")
        XCTAssertEqual(PromotionCards.askReason(Self.main, l10n: zh),
                       zh.t(OrbitL10n.Projects.promoteAsksBecauseMain, ["branch": .text(Self.main)]))
        XCTAssertNotEqual(PromotionCards.Words(zh).letAgentPushInstead, PromotionCards.letAgentPushInstead)
        // Every project is Automatic: both ends say only the coordinator's half.
        assertSays(web, "return t('projects.startRunAutomaticOnAgentPush', { main });", "the start card's sentence")
        XCTAssertEqual(RunSettings.automaticSaysAgentPush(main: "trunk"),
                       "The coordinator decides when each task is done. The agent pushes each task’s work to trunk itself.")
        XCTAssertEqual(RunSettings.automaticSaysAgentPush(main: "trunk", l10n: zh),
                       "协调者判断每个任务何时完成。代理会自行将每个任务的工作推送到 trunk。")
        assertSays(web, "input.line === 'MAIN' && input.deliveryMode !== 'AGENT_PUSH'",
                   "no merge comes to the owner while the agent pushes")
        assertSays(web, "? [{ text: startEachMergeInto(input.main, t), detail: null }]", "a main line's merges do")
        assertSays(settings, "return draft.line === 'MAIN' ? draft.deliveryMode : 'PLATFORM';",
                   "the agent pushes only on a main line")
        assertSays(settings, "{draft.line === 'MAIN' ? runDeliveryAgentPushHint(main, t) : runDeliveryNeedsMainLine(main, t)}",
                   "and is drawn but not offered off it, with why")
        assertSays(settings, "{view.locked ? null : delivery === 'AGENT_PUSH' ? (",
                   "Directly into main's hint follows the delivery")
    }

    // MARK: - the fifth owner item (owner 2026-10-28, §7.6 V12/V13)

    private func coordinator(project: String, items: [SessionOwnerItem]) -> Session {
        Session(id: "c1", title: "Project coordinator", status: .awaitingInput, agentId: "orbit",
                assignedRunnerId: "runner", pendingApprovals: items.count, waitingKind: .ownerItem,
                ownerItems: items, branch: nil, updatedAt: nil, projectId: "p1", projectTitle: project,
                engineTurnActive: false,
                agent: SessionAgentRef(id: "orbit", name: "orbit", provider: nil, model: nil, effort: nil),
                lastTurnAt: "2026-10-29T00:00:00Z")
    }

    private let landedItem = SessionOwnerItem(
        itemId: "i5", kind: .landedWithoutConfirmation,
        title: "Reached main without your confirmation: Fix the login redirect",
        since: "2026-10-29T01:00:00Z", need: "Landed without your confirmation")

    /// Counted, named and drawn like the four: the session row says its word once (its `need` is the
    /// same words, not appended), the banner says WHAT on its first line and WHERE on its second —
    /// the contract's `Landed without your confirmation · <project>` — and the menu bar counts it.
    func testTheFifthOwnerItemIsCountedAndNamedLikeTheFour() throws {
        let decoded = try JSONDecoder().decode(SessionOwnerItem.self, from: Data("""
            {"itemId":"i5","kind":"LANDED_WITHOUT_CONFIRMATION","title":"t","since":"2026-10-29T01:00:00Z",
             "need":"Landed without your confirmation","mainBranch":"main"}
            """.utf8))
        XCTAssertEqual(decoded.kind, .landedWithoutConfirmation, "it was `.unknown` here before")

        let session = coordinator(project: "Payments", items: [landedItem])
        XCTAssertEqual(SessionLine.make(for: session, live: true),
                       SessionLine(text: "Landed without your confirmation", tone: .approval))
        XCTAssertEqual(NeedsYouLogic.oldestItemWord([landedItem]), "Landed without your confirmation")

        let groups = SessionGrouping.group([session])
        XCTAssertEqual(groups.needsYou.map(\.id), ["c1"])
        XCTAssertEqual(MenuBar.summary(from: [session]).needsYou, 1, "the menu bar counts it")
        let banner = try XCTUnwrap(NeedsYouLogic.banner(waiting: groups.needsYou))
        XCTAssertEqual(banner.text, "Landed without your confirmation")
        XCTAssertEqual(banner.detail, "Payments")
        XCTAssertEqual([banner.text, banner.detail].compactMap { $0 }.joined(separator: " · "),
                       "Landed without your confirmation · Payments")
        XCTAssertEqual(banner.glyph, .merge, "the merge's mark, as Android draws it")
        XCTAssertEqual(banner.ownerItem?.itemId, "i5", "and the press lands on its card")
        XCTAssertEqual(banner.since, "2026-10-29T01:00:00Z")

        // The oldest item names the row: an older question beats it, a newer one does not.
        let question = SessionOwnerItem(itemId: "i6", kind: .coordinatorQuestion, title: "q",
                                        since: "2026-10-29T00:00:00Z")
        XCTAssertEqual(NeedsYouLogic.oldestItemWord([landedItem, question]), "Question from coordinator")
        let newer = SessionOwnerItem(itemId: "i6", kind: .coordinatorQuestion, title: "q",
                                     since: "2026-10-29T02:00:00Z")
        XCTAssertEqual(NeedsYouLogic.oldestItemWord([landedItem, newer]), "Landed without your confirmation")

        let web = try web(Self.workspaceView)
        XCTAssertEqual(OrbitL10n(.en).t(OrbitL10n.Sessions.lineLandedUnconfirmed), NeedsYouLogic.kindWord(.landedWithoutConfirmation))
        assertSays(web, "LANDED_WITHOUT_CONFIRMATION: t('sessions.lineLandedUnconfirmed'),", "the row's words")
    }

    /// The projects list: the chip, its tier and lane, its tie order after the pause, and the
    /// drawer's count — the browser's own reason and words.
    func testTheProjectsListWaitsOnTheOwnerForIt() throws {
        func project(_ items: [ProjectListOwnerItem]) -> ProjectSummary {
            ProjectSummary(id: "p1", title: "Payments", createdAt: "2026-10-01T00:00:00Z", taskCount: 3,
                           buckets: ProjectBuckets(done: 3), lastActivityAt: "2026-10-29T02:00:00Z",
                           attention: ProjectListAttention(ownerItems: items))
        }
        let landed = ProjectListOwnerItem(kind: .landedWithoutConfirmation, count: 1,
                                          oldestWaitingSince: "2026-10-29T01:00:00Z")
        let row = project([landed])
        XCTAssertEqual(ProjectAttention.reason(of: row, now: now), .landedWithoutConfirmation)
        XCTAssertEqual(ProjectAttention.section(of: row, now: now), .attention)
        XCTAssertEqual(ProjectAttention.chip(of: row, now: now),
                       ProjectAttentionChip(tone: .warning, text: "Needs you · Landed without your confirmation · 2h"))
        XCTAssertEqual(ProjectAttention.needsYouItemCount(row), 1)
        XCTAssertEqual(ProjectAttention.drawerMark(row), .needsYou(1))
        XCTAssertTrue(ProjectAttentionReason.landedWithoutConfirmation.isOwnerItem)

        // A tie is settled in the contract's order: after the pause.
        let paused = ProjectListOwnerItem(kind: .fusePaused, count: 1, oldestWaitingSince: "2026-10-29T01:00:00Z")
        XCTAssertEqual(ProjectAttention.leadOwnerItem(project([landed, paused]))?.kind, .fusePaused)
        let older = ProjectListOwnerItem(kind: .landedWithoutConfirmation, count: 1,
                                         oldestWaitingSince: "2026-10-28T23:00:00Z")
        XCTAssertEqual(ProjectAttention.leadOwnerItem(project([paused, older]))?.kind, .landedWithoutConfirmation)

        let web = try web(Self.projectAttention)
        assertSays(web, "'\(ProjectAttentionReason.landedWithoutConfirmation.rawValue)': 1,", "its tier")
        assertSays(web, "'FUSE_PAUSED',\n  'LANDED_WITHOUT_CONFIRMATION',\n];", "its tie order")
        // The coordinator's own phrase for the work not seen, on the list and on the session row.
        assertSays(web, "LANDING_UNOBSERVED: 'projects.projectLeadUnobserved',", "the list's phrase")
        XCTAssertEqual(OrbitL10n(.en).t(OrbitL10n.Projects.projectLeadUnobserved), "handling work not on the line yet")
        XCTAssertEqual(SessionProjectCopy.coordinatorLead(.landingUnobserved), "Handling work not on the line yet")
        assertSays(try self.web(Self.sessionProjects), "LANDING_UNOBSERVED: 'sessions.projectLeadUnobserved',",
                   "the session row's phrase")
    }

    /// Its push is one of the five slugs and is handled like the three that are not the merge: a tap
    /// opens the coordinator conversation the payload names, which is where its card is drawn.
    func testItsPushOpensTheConversationItsCardIsIn() throws {
        let shared = try web(Self.shared)
        assertSays(shared, "LANDED_WITHOUT_CONFIRMATION: '\(ProjectAttentionReason.landedWithoutConfirmation.rawValue)',",
                   "the push slug")
        let push = ["sessionID": "s1", "kind": "landed-without-confirmation", "projectID": "p1", "openItemID": "i5"]
        XCTAssertEqual(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier", userInfo: push),
                       .open(.session("s1")))
        let question = ["sessionID": "s1", "kind": "coordinator-question", "projectID": "p1", "openItemID": "i2"]
        XCTAssertEqual(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier", userInfo: push),
                       Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier", userInfo: question),
                       "the same as the question, the escalation and the pause")
        XCTAssertNil(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier",
                                          userInfo: ["kind": "landed-without-confirmation", "projectID": "p1"]),
                     "a project with no coordinator names no session, and its push opens nothing — as for the four")
    }

    // MARK: - the owner confirmation card (§10.5 O-L2)

    /// An AGENT_PUSH project's task: confirming merges nothing — the branch row says so — and the
    /// landing row says the agent pushes it and Orbit records it once it sees the commit. It decoded
    /// as nothing here before (`landing` is read with `try?`).
    func testTheConfirmationCardSaysTheAgentPushesIt() throws {
        let read = try JSONDecoder().decode(OwnerConfirmationIfConfirmed.self, from: Data("""
            {"branch":{"name":"orbit/task-login-1a2b3c","linesAdded":1240,"linesRemoved":38,"files":9,"onMain":"NO"},
             "landing":"AGENT_PUSHED","mainBranch":"master"}
            """.utf8))
        XCTAssertEqual(read.landing, .agentPushed)
        XCTAssertEqual(OwnerConfirmations.ifConfirmedRows(read), [
            .init(kind: .branch, lead: "Not on master yet", added: "+1,240",
                  detail: "orbit/task-login-1a2b3c — confirming doesn’t merge it"),
            .init(kind: .landing, lead: "Pushed to master by the agent; Orbit records it once it sees the commit there"),
        ])
        XCTAssertEqual(OwnerConfirmations.agentPushed(RunSettings.defaultMainBranch), OwnerConfirmations.agentPushed)

        let card = try web(Self.confirmationCard)
        assertSays(card, "return t('projects.confirmIfAgentPushed', { branch: main });", "the landing row")
        XCTAssertTrue(try web("src/macos/OrbitKit/Sources/OrbitKit/App/OwnerConfirmation.swift")
                          .contains("l10n.t(OrbitL10n.Projects.confirmIfAgentPushed, [\"branch\": .text(main)])"),
                      "and Swift says it under the same key")
        XCTAssertEqual(OwnerConfirmations.agentPushed("master", l10n: OrbitL10n(.zhHans)),
                       OrbitL10n(.zhHans).t(OrbitL10n.Projects.confirmIfAgentPushed, ["branch": "master"]))
        XCTAssertNotEqual(OwnerConfirmations.agentPushed("master", l10n: OrbitL10n(.zhHans)),
                          OwnerConfirmations.agentPushed("master"))
        assertSays(card, "detail: landing === 'NONE' || landing === 'LINE_THEN_OWNER' || landing === 'AGENT_PUSHED'",
                   "confirming does not merge it")
        assertSays(card, "if (landing === 'AGENT_PUSHED') {\n    rows.push({ kind: 'LANDING', lead: ifConfirmedAgentPushed(main, t), "
                       + "added: null, detail: null });", "drawn as the landing row")
    }
}

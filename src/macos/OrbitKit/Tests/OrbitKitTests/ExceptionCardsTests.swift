import Foundation
import XCTest
@testable import OrbitKit

/// THE EXCEPTION CARD — the owner's open items, and the pause only they can lift (contract §7.5,
/// §6.3 F-T4 mock 6 ①).
///
/// Why this card has a test at all: the server counts these items on the project's coordinator
/// conversation, so the session list, the console header and the needs-you banner all say somebody
/// is waiting on the owner — and until this card existed, nothing in that conversation could be
/// pressed. A row reading "Waiting for approval" over a conversation with nothing in it is the
/// defect; what keeps it closed is that every word the card says traces to the browser's own, and
/// that its press is offered exactly when the server listed the door.
final class ExceptionCardsTests: XCTestCase {

    private static let webCard = "src/web/src/components/ProjectProgressStatus.tsx"

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        case notInWeb(String)
        var description: String {
            switch self {
            case .noRepo:
                return "\(ExceptionCardsTests.webCard) was not found above this test file. This "
                    + "card is one half of a pair; if the web half moved, move this check with it "
                    + "rather than deleting it."
            case .notInWeb(let what):
                return "\(what) is not in \(ExceptionCardsTests.webCard) any more. Either it was "
                    + "renamed — then rename it here too, which is what this check is for — or the "
                    + "browser no longer says it and this client is saying it alone."
            }
        }
    }

    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(Self.webCard).path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        throw ParityError.noRepo
    }

    /// The web source with its wrapped string literals put back together: where a long sentence
    /// breaks across lines is a formatting decision, while the words are the contract.
    private func webSource() throws -> String {
        try String(contentsOf: try repoRoot().appendingPathComponent(Self.webCard), encoding: .utf8)
            .replacingOccurrences(of: "['\"`]\\s*\\+\\s*['\"`]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "=\\s*\\n\\s*(['\"])", with: "= $1", options: .regularExpression)
    }

    /// One `const NAME = '…';` declaration, by name — the same read `OwnerItemCardsTests` makes of
    /// the question card's exports.
    private func declaration(_ source: String, _ name: String) throws -> String {
        let pattern = "const \(name) =\\s*['\"](.+?)['\"];"
        let re = try NSRegularExpression(pattern: pattern, options: [.dotMatchesLineSeparators])
        guard let match = re.firstMatch(in: source, range: NSRange(source.startIndex..., in: source)),
              match.numberOfRanges > 1, let range = Range(match.range(at: 1), in: source) else {
            throw ParityError.notInWeb(name)
        }
        return String(source[range])
    }

    @discardableResult
    private func require(_ source: String, _ needle: String) throws -> String {
        guard source.contains(needle) else { throw ParityError.notInWeb(needle) }
        return needle
    }

    // MARK: fixtures

    /// Noon UTC two days on from the wait below, so every span in these tests is arithmetic a
    /// reader can check by eye.
    private let now = RelativeTime.parse("2026-09-21T12:00:00Z")!

    private struct Fixture {
        var itemId = "01a0bb0b-b3fb-744c-b9a6-2fd68b4420b4"
        var kind: ProjectOpenItemKind = .landingLeaseExpired {
            // A project's exceptions are its coordinator's, never the owner's.
            didSet {
                guard [.taskFailed, .integrationConflict, .integrationCheckFailed, .integrationError,
                       .deliveryReview, .landingUnobserved].contains(kind) else { return }
                assignee = .coordinator
                assigneeReason = .defaultReason
                escalatedAt = nil
            }
        }
        var title = "A landing stopped reporting"
        var detailLine = "the runner has not reported since 19:01"
        var waitingSince = "2026-09-19T19:01:41.497Z"
        var assignee: ProjectOpenItemAssignee = .owner
        var assigneeReason: ProjectOpenItemAssigneeReason = .escalated
        var escalateAt: String?
        var escalatedAt: String? = "2026-09-19T21:02:23.903Z"
        var taskId: String? = "01a03f58-40bd-76ac-85c1-d9c6b29f8ca9"
        var sessionId: String? = "489fc485-949c-533a-9b56-7712a68762ef"
        /// The merge candidate the item is about, for the kinds that name one.
        var promotionId: String?
        var fuseEpisodeId: String?
        /// Where the item is on its way to the coordinator: the address `Open coordinator` reaches.
        var delivery: ProjectOpenItemRow.Delivery?
        var actions: [ProjectOpenItemAction] = [.abandon, .openLanding]
        /// The server's one sentence about what has to happen next (T9), nil for an older server.
        var requiredAction: String?
        /// The door the server says the card leads with (T9).
        var primaryAction: ProjectOpenItemAction?
        /// The tasks filed as this item's fixes (§4.7).
        var handledBy: [OpenItemFixTask]?
        var question: CoordinatorQuestion?
        /// What the item's payload holds, as the read serves it (§7.5). Nil for an older item.
        var facts: OpenItemFacts?
        /// The landing the item is about (`OPEN_LANDING`), and its job (`ABANDON`).
        var landingSessionId: String? = "landing-1"
        var integrationJobId: String? = "job-1"
        /// "Chat about this": where a message about it would go, or why it cannot.
        var chat: ProjectOpenItemRow.Chat?

        func build() -> ProjectOpenItemRow {
            ProjectOpenItemRow(itemId: itemId, kind: kind, title: title, detailLine: detailLine,
                               waitingSince: waitingSince, assignee: assignee,
                               assigneeReason: assigneeReason, escalateAt: escalateAt,
                               escalatedAt: escalatedAt, taskId: taskId, sessionId: sessionId,
                               promotionId: promotionId,
                               fuseEpisodeId: fuseEpisodeId, delivery: delivery,
                               landingSessionId: landingSessionId,
                               integrationJobId: integrationJobId, actions: actions,
                               requiredAction: requiredAction, primaryAction: primaryAction,
                               handledBy: handledBy, question: question, facts: facts,
                               chat: chat)
        }
    }

    private func row(_ overrides: (inout Fixture) -> Void = { _ in }) -> ProjectOpenItemRow {
        var fixture = Fixture()
        overrides(&fixture)
        return fixture.build()
    }

    private func view(_ rows: [ProjectOpenItemRow]) -> ProjectOpenItemsView {
        ProjectOpenItemsView(needsYou: rows, withCoordinator: [])
    }

    // MARK: the words are the browser's

    func testTheProvenanceMarkAndResumeAreTheBrowsersWords() throws {
        let web = try webSource()
        XCTAssertEqual(ExceptionCards.provenance, try declaration(web, "FROM_ORBIT"))
        XCTAssertEqual(ExceptionCards.provenanceTitle, try declaration(web, "FROM_ORBIT_TITLE"))
        // The press is a key in `ACTION_LABEL`, not an exported const — read as the browser writes
        // it, and asserted against what this client draws.
        try require(web, "RESUME: '\(ExceptionCards.resume)'")
    }

    /// A settled card, a chat that cannot be had, and Cancel task, in the browser's words.
    func testTheSettledCardAndCancelTaskAreTheBrowsersWords() throws {
        let web = try webSource()
        for (name, words) in [("HANDLED_TAG", ExceptionCards.handledTag), ("SUPERSEDED_TAG", ExceptionCards.supersededTag),
                              ("CANCEL_TASK_MODAL_TITLE", ExceptionCards.cancelTaskTitle),
                              ("CANCEL_TASK_MODAL_OK", ExceptionCards.cancelTaskOK),
                              ("CANCEL_TASK_MODAL_BODY", ExceptionCards.cancelTaskBody)] {
            XCTAssertEqual(words, try declaration(web, name))
        }
        for words in [ExceptionCards.taskNotCancelled, ExceptionCards.seeTheNewItem, "Handled by the coordinator · ",
                      "Superseded after the coordinator’s rerun · ", "closed by the coordinator, with its reason",
                      "failed again — a new item took its place", "the rerun of the landing landed"] {
            try require(web, words)
        }
        for kind in [ProjectOpenItemKind.integrationConflict, .integrationCheckFailed, .integrationError, .taskFailed] {
            try require(web, "\(kind.rawValue): '\(ExceptionCards.settledHeading(row { $0.kind = kind }))'")
        }
        let chat = try String(contentsOf: try repoRoot().appendingPathComponent("src/web/src/lib/coordinatorChat.ts"),
                              encoding: .utf8)
        for refusal in ["NO_COORDINATOR", "COORDINATOR_UNAVAILABLE", "SUPERSEDED"] {
            let item = ProjectOpenItemRow(itemId: "i", kind: .taskFailed, title: "T", waitingSince: "",
                                          chat: .init(refusal: refusal))
            XCTAssertTrue(chat.contains(try XCTUnwrap(ExceptionCards.chatRefusal(item))), refusal)
        }
    }

    /// The card's second control is the one every other Orbit card uses to hand its reply to the
    /// composer — one word for one thing (`Approvals.chatAction`) — and the two sentences that
    /// control arms are this card's own: the composer has to say WHAT the reply is about, and the
    /// coordinator is told WHICH item, since the item is not in that transcript.
    ///
    /// The prefix and the placeholder are native-only, and deliberately so: the browser's card
    /// answers this item with a door and says nothing about it (its two presses are the server's
    /// own list), so there is no counterpart to compare them against — the family they belong to is
    /// the composer handoffs, whose other members' words are compared where those live
    /// (`ComposerHandoffWiringTests`).
    func testTheChatHandoffSaysWhatTheReplyIsAbout() {
        let escalated = row()
        XCTAssertEqual(ExceptionCards.chatBanner(escalated, isPause: false),
                       "\(ExceptionCards.chatPrefix)\(escalated.title)")
        XCTAssertTrue(ExceptionCards.chatPrefix.hasSuffix(": "),
                      "the bar's line runs into the item's title")
        XCTAssertTrue(ExceptionCards.chatPlaceholder.hasSuffix("…"),
                      "and the composer asks for the sentence a message needs")

        let pause = row { $0.kind = .fusePaused; $0.assigneeReason = .defaultReason
                          $0.escalatedAt = nil; $0.title = "The coordinator paused itself" }
        XCTAssertEqual(ExceptionCards.chatBanner(pause, isPause: true),
                       "\(ExceptionCards.pauseChatPrefix)\(pause.title)")
        XCTAssertNotEqual(ExceptionCards.chatPrefix, ExceptionCards.pauseChatPrefix,
                          "a pause is not an exception, and the coordinator reading the bar "
                              + "would be told the wrong noun by the card that knows better")
    }

    /// What the coordinator is told: the item, in full, because its own list may not have carried
    /// it to the reader — and the item's address, so an answer about an item that has since moved
    /// can be told apart from one about this one.
    func testTheContextCarriesTheItemAndWhereItIs() {
        let escalated = row()
        let context = ExceptionCards.chatContext(projectTitle: "Wikids", row: escalated,
                                                 isPause: false, now: now)
        XCTAssertTrue(context.contains("“Wikids”"), "the project it is about is named")
        XCTAssertTrue(context.contains(escalated.title))
        XCTAssertTrue(context.contains(escalated.detailLine))
        XCTAssertTrue(context.contains(escalated.itemId),
                      "the id is the address the coordinator acts on")
        XCTAssertTrue(context.contains("waiting on the owner for 1d 16h"),
                      "whose it is and for how long, in the web's own words")

        let pause = row { $0.kind = .fusePaused; $0.assigneeReason = .defaultReason
                          $0.escalatedAt = nil }
        let paused = ExceptionCards.chatContext(projectTitle: nil, row: pause, isPause: true,
                                               now: now)
        XCTAssertTrue(paused.contains("the coordinator stopped itself"))
        XCTAssertFalse(paused.contains(" in “"),
                       "a session with no project names none rather than an empty one")
    }

    /// The two headers say what the needs-you banner says about the same fact: a person who presses
    /// "Escalated to you" in the banner and lands on a card reading something else has been told the
    /// same thing twice in two ways.
    func testTheHeadersAgreeWithTheBanner() {
        let since = "2026-09-19T19:01:41.497Z"
        let escalated = SessionOwnerItem(itemId: "i", kind: .escalated, title: "t", since: since)
        let paused = SessionOwnerItem(itemId: "i", kind: .fusePaused, title: "t", since: since)
        XCTAssertEqual(NeedsYouLogic.ownerItemWord(escalated), ExceptionCards.escalatedTitle)
        XCTAssertEqual(NeedsYouLogic.ownerItemWord(paused), ExceptionCards.pauseTitle)
    }

    // MARK: what gets a card

    /// The owner's group, minus the two kinds that have cards of their own — the same filter the
    /// browser's `ItemAsCard` applies, and for the same reason: one question, answered in one place.
    func testTheCardsAreTheOwnersGroupWithoutTheTwoThatHaveTheirOwn() {
        let question = row { $0.itemId = "q"; $0.kind = .coordinatorQuestion
                             $0.question = CoordinatorQuestion(question: "which line?") }
        let promotion = row { $0.itemId = "p"; $0.kind = .promotionApproval
                              $0.assigneeReason = .defaultReason; $0.actions = [.review] }
        let escalated = row { $0.itemId = "e" }
        let pause = row { $0.itemId = "f"; $0.kind = .fusePaused
                          $0.assigneeReason = .defaultReason; $0.escalatedAt = nil
                          $0.fuseEpisodeId = "ep"; $0.actions = [.resume] }
        // A coordinator's own item, which this card must not draw: it is work in progress, and the
        // list it would repeat is the coordinator's.
        let withCoordinator = row { $0.itemId = "c"; $0.assignee = .coordinator
                                    $0.assigneeReason = .defaultReason }
        let items = ProjectOpenItemsView(needsYou: [question, promotion, escalated, pause],
                                         withCoordinator: [withCoordinator])
        XCTAssertEqual(ExceptionCards.cards(items).map(\.itemId), ["e", "f"])
        XCTAssertEqual(ExceptionCards.cards(nil).count, 0)
    }

    /// The three standings, and the one that must never be mistaken for another: no read yet is not
    /// "it went away".
    func testTheThreeStandings() {
        XCTAssertEqual(ExceptionCards.standing(items: nil, itemId: "e"), .unread)
        XCTAssertEqual(ExceptionCards.standing(items: view([]), itemId: "e"), .gone)
        let escalated = row()
        XCTAssertEqual(ExceptionCards.standing(items: view([escalated]),
                                               itemId: escalated.itemId), .open(escalated))
        XCTAssertEqual(ExceptionCards.standing(items: view([escalated]), itemId: "somebody-else"), .gone,
                       "the id is the address: a different one is a different item")
        XCTAssertTrue(ExceptionCards.isOpen(.open(escalated)))
        XCTAssertFalse(ExceptionCards.isOpen(.gone))
        XCTAssertFalse(ExceptionCards.isOpen(.unread))
    }

    // MARK: what the card says

    /// An item that was the owner's from the start has no heading of its own, so the
    /// card opens with the item's own title rather than a sentence this build made up.
    func testNoHeadingForAnItemThatWasAlwaysTheOwnersAndTheHeadingSlotNeverOpensBlank() {
        let pause = row { $0.kind = .fusePaused; $0.assigneeReason = .defaultReason
                          $0.escalatedAt = nil
                          $0.title = "Coordinator paused — 3 self-started runs today"
                          $0.fuseEpisodeId = "ep"; $0.actions = [.resume] }
        XCTAssertNil(ExceptionCards.heading(pause, now: now))
        XCTAssertEqual(ExceptionCards.headingLine(pause, now: now), pause.title)
        XCTAssertNil(ExceptionCards.subject(pause, now: now),
                     "the heading is the title — drawing it again would print it twice")

        let escalated = row()
        XCTAssertEqual(ExceptionCards.headingLine(escalated, now: now),
                       "Now yours — no report from the runner")
        XCTAssertEqual(ExceptionCards.subject(escalated, now: now), escalated.title)
    }

    /// The footer and the wait, in the browser's `ownerLine` and `formatSpan` words.
    func testTheFooterAndTheWait() throws {
        XCTAssertEqual(ExceptionCards.ownerLine(row(), now: now), "Owner: you · waiting 1d 16h")
        // Two days and sixteen hours would floor to `2d 16h` only past the second day: the span
        // says the smaller of the two numbers, and both clients have to floor the same way.
        XCTAssertEqual(ExceptionCards.waited(row { $0.waitingSince = "2026-09-19T12:00:00Z" },
                                             now: now), "2d")
        XCTAssertEqual(ExceptionCards.ownerLine(row { $0.waitingSince = "2026-09-21T11:45:00Z" },
                                               now: now), "Owner: you · waiting 15m")
        // The browser's own template, so the line cannot be reworded here alone.
        try require(try webSource(), "`\(ExceptionCards.ownerPrefix) · ${waited}`")
    }

    // MARK: what the card offers

    /// A press is drawn exactly when the server listed the door. That is the whole rule: the
    /// listing is computed from facts the client cannot see — is there an episode — and a
    /// button the door would refuse is worse than none.
    func testThePressesFollowTheServersOwnList() {
        XCTAssertTrue(ExceptionCards.resumable(row { $0.fuseEpisodeId = "ep"
                                                     $0.actions = [.resume] }))
        XCTAssertFalse(ExceptionCards.resumable(row { $0.fuseEpisodeId = nil
                                                      $0.actions = [.resume] }),
                       "the door takes the episode by id; a card without one cannot press it")
        XCTAssertFalse(ExceptionCards.resumable(row { $0.fuseEpisodeId = "ep"; $0.actions = [] }))
    }


    // MARK: the row as the server serves it

    /// The fields this card reads, off the wire — including the two enums the card's answers turn
    /// on, and the `delivery` block it deliberately ignores.
    func testTheRowDecodesTheFieldsTheCardDraws() throws {
        let json = """
        {"itemId":"01a0bb0b","kind":"LANDING_LEASE_EXPIRED",
         "title":"A landing stopped reporting",
         "detailLine":"the runner has not reported since 19:01",
         "assignee":"OWNER","assigneeReason":"ESCALATED",
         "waitingSince":"2026-09-19T19:01:41.497Z","escalateAt":null,
         "escalatedAt":"2026-09-19T21:02:23.903Z",
         "taskId":"01a03f58","sessionId":"489fc485","promotionId":null,"fuseEpisodeId":null,
         "delivery":{"state":"NOT_REQUIRED","sessionId":null,"at":null},
         "actions":["ABANDON","OPEN_LANDING"],
         "question":null}
        """
        let decoded = try JSONDecoder().decode(ProjectOpenItemRow.self, from: Data(json.utf8))
        XCTAssertEqual(decoded.kind, .landingLeaseExpired)
        XCTAssertEqual(decoded.assignee, .owner)
        XCTAssertEqual(decoded.assigneeReason, .escalated)
        XCTAssertEqual(decoded.escalatedAt, "2026-09-19T21:02:23.903Z")
        XCTAssertEqual(decoded.actions, [.abandon, .openLanding])
        XCTAssertNil(decoded.question)
        XCTAssertEqual(ExceptionCards.heading(decoded, now: now),
                       "Now yours — no report from the runner")
    }

    /// An action or a reason this build has never heard of is decoded rather than failing the read
    /// that carried it — the list has other rows on it, and one unknown door is not a broken
    /// project. It draws no button, which is the same answer any action the server did not list
    /// gets.
    func testAnUnknownReasonAndActionDoNotFailTheRead() throws {
        let json = """
        {"itemId":"x","kind":"SOMETHING_NEW","title":"t","detailLine":"d",
         "waitingSince":"2026-09-19T19:01:41.497Z","assignee":"OWNER",
         "assigneeReason":"A_REASON_FROM_LATER","actions":["A_DOOR_FROM_LATER"]}
        """
        let decoded = try JSONDecoder().decode(ProjectOpenItemRow.self, from: Data(json.utf8))
        XCTAssertEqual(decoded.kind, .unknown)
        XCTAssertEqual(decoded.assigneeReason, .unknown)
        XCTAssertEqual(decoded.actions, [.unknown])
        XCTAssertFalse(ExceptionCards.resumable(decoded))
        XCTAssertEqual(ExceptionCards.headingLine(decoded, now: now), "t")
    }

    /// A row from an older control plane, which sends neither the reason nor the actions: the card
    /// draws, with no press — never with one the server never offered.
    func testAnOlderRowsShorterPayloadStillDraws() throws {
        let json = """
        {"itemId":"x","kind":"TASK_FAILED","title":"t","detailLine":"d",
         "waitingSince":"2026-09-19T19:01:41.497Z"}
        """
        let decoded = try JSONDecoder().decode(ProjectOpenItemRow.self, from: Data(json.utf8))
        XCTAssertEqual(decoded.assignee, .unknown)
        XCTAssertEqual(decoded.assigneeReason, .unknown)
        XCTAssertTrue(decoded.actions.isEmpty)
        XCTAssertEqual(ExceptionCards.ownerLine(decoded, now: now), "Owner: you · waiting 1d 16h")
    }

    /// The receipt the pause draws, off the door's own answer (§6.3 F-T4).
    func testTheDoorAnswerDecodes() throws {
        // Only the instant is read: the door also answers the held work it released, and the card
        // has no use for it — the item list says the pause is gone by no longer carrying it.
        let resumed = try JSONDecoder().decode(FuseResumed.self, from: Data("""
        {"episode":{"id":"ep"},"resumedAt":"2026-09-21T12:00:00.000Z","held":[{"id":"h"}]}
        """.utf8))
        XCTAssertEqual(resumed.resumedAt, "2026-09-21T12:00:00.000Z")
    }

    // MARK: the fact block (§7.5, mock 5)

    /// (a) A check that disagreed on the combined tree. The card said "Checks failed" and nothing
    /// about the check: not which command ran, what it returned, or why. Every one of those was a
    /// field of the item's payload the whole time, and this is the row that draws them.
    func testAFailedCheckDrawsItsCommandItsVerdictAndItsLog() throws {
        let decoded = try JSONDecoder().decode(ProjectOpenItemRow.self, from: Data("""
        {"itemId":"01a0bb0b","kind":"INTEGRATION_CHECK_FAILED",
         "title":"Checks failed on the combined tree: 核实 ScheduleWakeup 是否随 warm 回收丢失",
         "detailLine":"the merge check exited 1", "assignee":"COORDINATOR","assigneeReason":"DEFAULT",
         "waitingSince":"2026-09-19T19:01:41.497Z","escalatedAt":null,
         "taskId":"01a03f58","sessionId":"489fc485","promotionId":null,"fuseEpisodeId":null,
         "delivery":{"state":"NOT_REQUIRED","sessionId":null,"at":null},
         "actions":["OPEN_TASK_SESSION","CANCEL_TASK"],"question":null,
         "facts":{"task":{"id":"01a03f58","title":"核实 ScheduleWakeup 是否随 warm 回收丢失"},
                  "targetRef":"project/bg-jobs","targetSha":"b70a4461c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7",
                  "files":[],"nothingLanded":false,
                  "check":{"name":"MERGE_CHECK",
                           "command":"cd src/runner-go && go test -count=1 ./...",
                           "expectedExitCode":0,"exitCode":1,"timedOut":false,
                           "durationMs":340000,
                           "outputTail":"\\u001b[31m--- FAIL: TestScheduleWakeup\\u001b[0m\\n    wake_test.go:88: wake not delivered\\nFAIL\\torbit\\t341.207s"},
                  "branchUnchanged":true,"errorCode":null,"failure":null}}
        """.utf8))
        XCTAssertEqual(decoded.kind, .integrationCheckFailed)
        guard case .rows(let block) = ExceptionCards.facts(decoded) else {
            return XCTFail("a payload this build reads draws rows, not the server's sentence")
        }
        // The mock's own rows, in its own words, from the payload's own fields — and the Check row
        // in the three runs the browser sets it in: the command in the mono face, the verdict in
        // red, the measurement between them in prose.
        XCTAssertEqual(block.rows.map(\.label), ["Task", "Into", "Check", "Branch"])
        XCTAssertEqual(block.rows[0], ExceptionCards.FactRow(
            label: "Task", value: "核实 ScheduleWakeup 是否随 warm 回收丢失"))
        XCTAssertEqual(block.rows[1], ExceptionCards.FactRow(
            label: "Into", value: "project/bg-jobs at b70a446"))
        XCTAssertEqual(block.rows[2].runs, [
            .init(text: "cd src/runner-go && go test -count=1 ./...", face: .mono),
            .init(text: " · "),
            .init(text: "exit 1", face: .bad),
            .init(text: " after 5m 40s"),
        ])
        XCTAssertEqual(block.rows[2].value, "cd src/runner-go && go test -count=1 ./... · exit 1 after 5m 40s",
                       "joining the runs is the one sentence the row says")
        XCTAssertEqual(block.rows[3], ExceptionCards.FactRow(
            label: "Branch", value: ExceptionCards.branchUnchanged))
        try requireTheBrowsersWords()
        // The tail is the last 16 KB of what the check printed, with its colour off — an ESC byte
        // is invisible in a native Text, so what would show is literal "[31m" garbage.
        let tail = try XCTUnwrap(block.logTail)
        XCTAssertEqual(tail.lines, ["--- FAIL: TestScheduleWakeup", "    wake_test.go:88: wake not delivered",
                                    "FAIL\torbit\t341.207s"])
        XCTAssertEqual(tail.shown, tail.lines, "three lines fit under the fold")
        XCTAssertNil(tail.more)
        // …and it hangs off the CHECK row rather than off the block: the browser draws the log
        // inside that row's own fragment, between it and the next fact, and a block that drew it
        // after every row put the log under a fact it did not come from.
        XCTAssertEqual(block.rows[2].logTail, tail)
        XCTAssertTrue(block.rows.filter { $0.logTail != nil }.count == 1,
                      "one check, one log, one place")
        let web = try webSource()
        try require(web, "project-open-item-mono")
        try require(web, "project-open-item-bad")
    }

    /// A tail longer than the fold keeps its END on screen and offers the rest: the reason a check
    /// is red is the last thing it printed, which is the whole reason this block folds from there.
    func testALongCheckLogIsFoldedFromTheEnd() throws {
        let written = (1...9).map { "line \($0)" }
        let check = IntegrationCheckResult(name: "MERGE_CHECK", command: "go test ./...",
                                           exitCode: 1, durationMs: 1_000,
                                           outputTail: written.joined(separator: "\n"))
        let facts = OpenItemFacts(check: check)
        guard case .rows(let block) = ExceptionCards.facts(row { $0.kind = .integrationCheckFailed
                                                                  $0.facts = facts }) else {
            return XCTFail("a check draws rows")
        }
        let tail = try XCTUnwrap(block.logTail)
        XCTAssertEqual(tail.hidden, 3)
        XCTAssertEqual(tail.shown, Array(written.suffix(6)), "the last lines are the ones drawn")
        XCTAssertEqual(tail.more, "Show 3 more lines")
        XCTAssertEqual(ExceptionCards.CheckTail.less, "Show less")
        // A check that printed nothing draws no block at all: there is nothing to fold.
        XCTAssertNil(ExceptionCards.CheckTail.of("   \n  "))
        XCTAssertNil(ExceptionCards.CheckTail.of(nil))
    }

    /// (b) A conflicting merge: the files git could not reconcile, and the fact the reader asks
    /// first — whether the branch it was landing on moved while this failed.
    func testAConflictDrawsTheFilesAndWhetherTheTargetMoved() throws {
        let decoded = try JSONDecoder().decode(ProjectOpenItemRow.self, from: Data("""
        {"itemId":"01a0bb0b","kind":"INTEGRATION_CONFLICT","title":"Merge conflict",
         "detailLine":"git refused the merge into project/bg-jobs","assignee":"COORDINATOR",
         "assigneeReason":"DEFAULT","waitingSince":"2026-09-19T19:01:41.497Z",
         "escalatedAt":null,"taskId":"01a03f58","sessionId":"489fc485",
         "actions":["OPEN_TASK_SESSION","CANCEL_TASK"],
         "facts":{"task":{"id":"01a03f58","title":"runner 托管作业支持「事件发生时叫醒会话」"},
                  "targetRef":"project/bg-jobs","targetSha":"b70a4461c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7",
                  "files":["src/runner-go/session_pool.go","background.go","mcp.go"],
                  "nothingLanded":true,"branchUnchanged":false}}
        """.utf8))
        guard case .rows(let block) = ExceptionCards.facts(decoded) else {
            return XCTFail("a conflict's payload draws rows")
        }
        XCTAssertEqual(block.rows, [
            ExceptionCards.FactRow(label: "Task", value: "runner 托管作业支持「事件发生时叫醒会话」"),
            ExceptionCards.FactRow(
                label: "Into",
                value: "project/bg-jobs at b70a446 · nothing landed"),
            ExceptionCards.FactRow(
                label: "Files",
                value: "src/runner-go/session_pool.go · background.go · mcp.go", mono: true),
            ExceptionCards.FactRow(label: "After a fix", value: ExceptionCards.afterAFix),
        ])
        XCTAssertNil(block.logTail, "a conflict has no check output to fold")
        // `nothing landed` is the payload's own answer and not inferred from the ref: a target that
        // DID move draws the same row without it.
        let moved = OpenItemFacts(targetRef: "project/bg-jobs", targetSha: "b70a446")
        guard case .rows(let quietly) = ExceptionCards.facts(row { $0.facts = moved }) else {
            return XCTFail("a ref draws rows")
        }
        XCTAssertEqual(quietly.rows, [ExceptionCards.FactRow(label: "Into", value: "project/bg-jobs at b70a446")])
    }

    /// A failed task's two rows: why the attempt failed and where its chain stands (§4.5).
    func testAFailedTaskDrawsWhyAndWhereItsChainStands() {
        let failure = OpenItemFacts.Failure(how: "ACCEPTANCE_EXIT_MISMATCH", exitCode: 1,
                                            expectedExitCode: 0, attempt: 2, limit: 3)
        guard case .rows(let block) = ExceptionCards.facts(row { $0.facts = OpenItemFacts(failure: failure) })
        else { return XCTFail("a failed task's payload draws rows") }
        XCTAssertEqual(block.rows, [
            ExceptionCards.FactRow(label: "How", value: "the acceptance command exited 1 (expected 0)"),
            ExceptionCards.FactRow(label: "Retries",
                                   value: "attempt 2 of 3 in this chain"),
        ])
        // An unknown reason is still a sentence rather than a blank, and one with no exit code
        // quotes none — the browser's own two fallbacks.
        XCTAssertEqual(ExceptionCards.howFailed(OpenItemFacts.Failure(how: "SOMETHING_NEW")),
                       "the task failed")
        XCTAssertEqual(ExceptionCards.howFailed(OpenItemFacts.Failure(how: "RUN_FAILED")),
                       "a turn of the run failed")
        // The counts are the payload's: a row that guessed "attempt 1 of 3" would be describing a
        // chain nobody read, so a payload without them draws no such row.
        XCTAssertNil(ExceptionCards.chainStanding(OpenItemFacts.Failure(how: "RUN_FAILED")))
        guard case .rows(let partial) =
                ExceptionCards.facts(row { $0.facts = OpenItemFacts(failure: .init(how: "RUN_FAILED")) })
        else { return XCTFail("rows") }
        XCTAssertEqual(partial.rows.map(\.label), ["How"])
    }

    /// (e) The negative control: a payload this build cannot read — an item an older build opened,
    /// a pause, a question — draws exactly what the card drew before the rows existed, and one
    /// missing every key draws no rows rather than throwing or showing blanks.
    func testAPayloadWithoutTheKeysDrawsWhatTheCardDrewBefore() throws {
        let older = row { $0.facts = nil }
        XCTAssertEqual(ExceptionCards.facts(older), .detailLine(older.detailLine),
                       "no payload is the server's own sentence, not an empty block")

        let empty = try JSONDecoder().decode(ProjectOpenItemRow.self, from: Data("""
        {"itemId":"x","kind":"INTEGRATION_ERROR","title":"t","detailLine":"the job ended early",
         "waitingSince":"2026-09-19T19:01:41.497Z","assignee":"OWNER","facts":{}}
        """.utf8))
        guard case .rows(let block) = ExceptionCards.facts(empty) else {
            return XCTFail("a payload this build reads draws its rows, empty when it names nothing")
        }
        XCTAssertTrue(block.rows.isEmpty)
        XCTAssertNil(block.logTail)

        // And a check whose payload carries no output — older builds wrote none — draws its verdict
        // and no log, rather than a block with an empty pre in it.
        let quiet = row { $0.kind = .integrationCheckFailed
                          $0.facts = OpenItemFacts(check: IntegrationCheckResult(
                              name: "MERGE_CHECK", command: "npm test", exitCode: 1, durationMs: 48_000)) }
        guard case .rows(let rows) = ExceptionCards.facts(quiet) else { return XCTFail("rows") }
        XCTAssertEqual(rows.rows.map(\.value), ["npm test · exit 1 after 48s"])
        XCTAssertEqual(rows.rows.first?.runs, [.init(text: "npm test", face: .mono),
                                               .init(text: " · "),
                                               .init(text: "exit 1", face: .bad),
                                               .init(text: " after 48s")])
        XCTAssertNil(rows.logTail)
        XCTAssertNil(rows.rows.first?.logTail, "no output is no log, folded or otherwise")
    }

    /// The two sentences this card must not have invented: every label and every word around a value
    /// is the browser's, taken from mock 5 through `ItemFactRows`.
    private func requireTheBrowsersWords() throws {
        let web = try webSource()
        for label in ["Task", "Into", "After a fix", "Check", "Branch", "How", "Retries", "Error"] {
            try require(web, "label=\"\(label)\"")
        }
        // Files counts its paths once they fold (`Files (9)`), so the browser spells the bare label
        // inside that choice rather than as `label="Files"`.
        try require(web, "`Files (${facts.files.length})` : 'Files'}")
        try require(web, "' · nothing landed'")
        try require(web, ExceptionCards.afterAFix)
        try require(web, ExceptionCards.branchUnchanged)
        try require(web, " after ${checkDuration(check.durationMs)}")
        try require(web, "return check.timedOut ? 'timed out' : 'no exit code'")
        try require(web, "'the acceptance command exited'")
        try require(web, "'a turn of the run failed'")
        try require(web, "'the runner finished the run as failed'")
        try require(web, "'the run stopped on an API or sign-in error and was reaped'")
        try require(web, "'its runner went offline and the attempt was taken back'")
        try require(web, "'its runtime never started and the attempt was taken back'")
        try require(web, "'somebody filed it as failed'")
        try require(web, "?? 'the task failed'")
        try require(web, "`attempt ${failure.attempt} of ${failure.limit} in this chain`")
        try require(web, "`exit ${check.exitCode}`")
        try require(web, "`Show ${hidden} more lines`")
        try require(web, "'Show less'")
        try require(web, "const CHECK_TAIL_LINES = \(ExceptionCards.CheckTail.foldedLines)")
    }

    /// (c) The three weights of the action row (mock 7 方案 B), door by door: the press this kind of
    /// exception is asking for leads, the same step taken another way sits beside it, and the two
    /// doors that only look or only stop come after them, quiet.
    func testTheThreeWeightsAreTheMockAndTheBrowsersOwn() throws {
        // The three kinds the mock draws, for the coordinator. A conflict and a red combined-tree
        // check both want the branch fixed, so the way onto that branch leads and a fresh run is the
        // alternative; a task that failed wants another run.
        let coordinator: [ProjectOpenItemAction] = [.openCoordinator, .openTaskSession, .retry,
                                                    .cancelTask]
        func served(_ kind: ProjectOpenItemKind,
                    _ actions: [ProjectOpenItemAction])
            -> [(ProjectOpenItemAction, ExceptionCards.PressTier)] {
            let row = row { $0.kind = kind; $0.actions = actions
                            // A live coordinator conversation to look in on: the address
                            // `Open coordinator` reaches, without which it is not drawn at all.
                            $0.delivery = .init(state: "DELIVERED", sessionId: "489fc485") }
            return ExceptionCards.presses(row).map { ($0.action, $0.tier) }
        }
        let conflict = served(.integrationConflict, coordinator)
        XCTAssertEqual(conflict.map { $0.0 },
                       [.openTaskSession, .retry, .openCoordinator, .cancelTask],
                       "the pair first, then the rest of the server's list in its own order")
        XCTAssertEqual(conflict.map { $0.1 }, [.primary, .secondary, .link, .link])
        let red = served(.integrationCheckFailed, coordinator)
        XCTAssertEqual(red.map { $0.0 },
                       [.openTaskSession, .retry, .openCoordinator, .cancelTask])
        XCTAssertEqual(red.map { $0.1 }, [.primary, .secondary, .link, .link])
        let failed = served(.taskFailed, coordinator)
        XCTAssertEqual(failed.map { $0.0 }, [.retry, .openTaskSession, .openCoordinator, .cancelTask])
        XCTAssertEqual(failed.map { $0.1 }, [.primary, .secondary, .link, .link])
        // A kind the mock does not draw keeps the server's own order rather than being handed a
        // step nobody asked for: the same pair, taken from where the server listed them.
        let error = served(.integrationError, coordinator)
        XCTAssertEqual(error.map { $0.0 }, [.openTaskSession, .retry, .openCoordinator, .cancelTask])
        XCTAssertEqual(error.map { $0.1 }, [.primary, .secondary, .link, .link])

        // A door the row carries no address for is not drawn at all — never drawn and refused.
        let unaddressed = row { $0.kind = .taskFailed; $0.taskId = nil; $0.sessionId = nil
                                $0.actions = [.openTaskSession, .retry, .cancelTask, .observe] }
        XCTAssertEqual(ExceptionCards.drawn(unaddressed), [.observe],
                       "the task doors need a task, and OBSERVE needs only the item")
        // An action this build cannot name is not a press, and never becomes one.
        let unknown = row { $0.actions = [.unknown, .openTaskSession] }
        XCTAssertEqual(ExceptionCards.drawn(unknown), [.openTaskSession])

        // The words the two cards share, and the mock's own shape for them.
        let web = try webSource()
        try require(web, "OPEN_TASK_SESSION: '\(ExceptionCards.openTaskSession)'")
        try require(web, "const LEADING_ACTIONS: ReadonlySet<OpenItemAction> = new Set<OpenItemAction>([")
        for action in ["OPEN_TASK_SESSION", "RETRY"] {
            try require(web, "'\(action)',")
        }
        try require(web, "INTEGRATION_CONFLICT: 'OPEN_TASK_SESSION'")
        try require(web, "INTEGRATION_CHECK_FAILED: 'OPEN_TASK_SESSION'")
        try require(web, "TASK_FAILED: 'RETRY'")
    }

    /// The first thing a card says is what has to happen next (§7.5, T9's `requiredAction`): the
    /// server's one sentence, the item's own fact when a server predates the field, and — with
    /// neither — the browser's standing sentence rather than a blank line. Under it, the tasks
    /// already filed as this item's fixes, so a reader weighs a door knowing somebody may be on it.
    func testTheCardOpensWithWhatHasToHappenNext() throws {
        let web = try webSource()
        let said = row { $0.requiredAction = "Nothing on the project branch reaches main until this "
            + "check passes — re-run it or ask the coordinator to fix it." }
        XCTAssertEqual(ExceptionCards.requiredAction(said),
                       "Nothing on the project branch reaches main until this check passes — "
                       + "re-run it or ask the coordinator to fix it.")
        // No `requiredAction`: the fact that opened the item, which is what the card drew before
        // the field existed.
        XCTAssertEqual(ExceptionCards.requiredAction(row()), row().detailLine)
        // Neither: the browser's own fallback, so the line is never empty.
        let bare = row { $0.detailLine = "" }
        XCTAssertEqual(ExceptionCards.requiredAction(bare), ExceptionCards.requiredActionFallback)
        XCTAssertEqual(try declaration(web, "REQUIRED_ACTION_FALLBACK"),
                       ExceptionCards.requiredActionFallback)

        XCTAssertNil(ExceptionCards.handledByLine(row()),
                     "nothing filed: the browser draws no line rather than an empty one")
        XCTAssertNil(ExceptionCards.handledByLine(row { $0.handledBy = [] }))
        let fixed = row { $0.handledBy = [.init(taskId: "t9", title: "Fix the branch", state: "IN_PROGRESS"),
                                          .init(taskId: "t8", title: "Re-check later", state: "OPEN")] }
        XCTAssertEqual(ExceptionCards.handledByLine(fixed),
                       "The coordinator is fixing this in Fix the branch. · "
                       + "The coordinator is fixing this in Re-check later.")
        try require(web, "The coordinator is fixing this in ${task.title}.")
    }

    /// A live repair task (board card-ui-polish ①): any `handledBy` entry not DONE or CANCELLED —
    /// the server's own `hasLiveFix` — is what turns the card into one linked line, quiet doors and
    /// nothing for the reader to do. Once every repair has ended the card is the plain one again.
    func testALiveRepairIsOneLinkedLineAndQuietDoors() throws {
        let web = try webSource()
        let live = row { $0.handledBy = [
            .init(taskId: "01a0bb0b-b3fb-744c-b9a6-2fd68b4420b4", title: "Fix the branch",
                  state: "IN_PROGRESS"),
            .init(taskId: "01a0bb0b-b3fb-744c-b9a6-2fd68b4420b5", title: "Re-check later",
                  state: "OPEN"),
        ] }
        XCTAssertEqual(ExceptionCards.liveRepairs(live).map(\.title), ["Fix the branch", "Re-check later"])
        XCTAssertTrue(ExceptionCards.fixing(live))
        XCTAssertEqual(ExceptionCards.repairLink(ExceptionCards.liveRepairs(live)[0])?.absoluteString,
                       "orbit-task:01a0bb0b-b3fb-744c-b9a6-2fd68b4420b4")
        // The ended ones are not repairs: the card goes back to its current layout.
        let ended = row { $0.handledBy = [
            .init(taskId: "01a0bb0b-b3fb-744c-b9a6-2fd68b4420b4", title: "Fix the branch", state: "DONE"),
            .init(taskId: "01a0bb0b-b3fb-744c-b9a6-2fd68b4420b5", title: "Re-check later",
                  state: "CANCELLED"),
        ] }
        XCTAssertTrue(ExceptionCards.liveRepairs(ended).isEmpty)
        XCTAssertFalse(ExceptionCards.fixing(ended))

        // Every door is a quiet link with no consequence line, as the browser's quiet row draws them.
        let quiet = ExceptionCards.presses(live, quiet: true)
        XCTAssertFalse(quiet.isEmpty)
        XCTAssertTrue(quiet.allSatisfy { $0.tier == .link && $0.consequence.isEmpty },
                      "a repair in flight asks nothing of the reader")
        let loud = ExceptionCards.presses(live)
        XCTAssertTrue(loud.contains { $0.tier != .link && !$0.consequence.isEmpty })

        // The words are the browser's own declarations.
        XCTAssertEqual(ExceptionCards.fixingTag, try declaration(web, "FIXING_TAG"))
        XCTAssertEqual(ExceptionCards.beingFixedIn, try declaration(web, "BEING_FIXED_IN"))
        XCTAssertEqual(ExceptionCards.fixingNothingForYou, try declaration(web, "FIXING_NOTHING_FOR_YOU"))
        try require(web, "row.handledBy ?? []).filter((task) => task.state !== 'DONE' && task.state !== 'CANCELLED')")
    }

    /// The Into row names the branch a person knows, never the ref the server stores it under.
    func testTheIntoRowNamesTheBranchNotItsRef() {
        let facts = row { $0.facts = OpenItemFacts(targetRef: "refs/heads/main",
                                                   targetSha: "928ed7e0000",
                                                   nothingLanded: true) }
        guard case .rows(let block) = ExceptionCards.facts(facts) else {
            return XCTFail("the payload's facts are drawn as rows")
        }
        XCTAssertEqual(block.rows.first { $0.label == ExceptionCards.intoLabel }?.value,
                       "main at 928ed7e · nothing landed")
    }

    /// Every door wears the browser's own label and the browser's own one line saying what pressing
    /// it does — the row is never a bare verb — and the whole table is looked up in the web source,
    /// so neither end can reword a door alone.
    func testEveryDoorWearsItsLabelAndItsConsequence() throws {
        let web = try webSource()
        for (action, key) in [(ProjectOpenItemAction.review, "REVIEW"),
                              (.answer, "ANSWER"), (.resume, "RESUME"),
                              (.openCoordinator, "OPEN_COORDINATOR"),
                              (.openTaskSession, "OPEN_TASK_SESSION"), (.retry, "RETRY"),
                              (.cancelTask, "CANCEL_TASK")] {
            // A RETRY wears three sets of words and the map holds the landing-retry ones; the
            // sample below is an integration row, which is the row that wears them. The other two
            // — the candidate's re-check and the failed task's run-again — are asserted where
            // their doors are (`testARerunOfACheckIsSaidSoAndCarriesAReason`,
            // `testARunAgainOnAFailedTaskIsSaidSo`).
            let sample = action == .retry ? row { $0.kind = .integrationError } : row()
            let label = try XCTUnwrap(ExceptionCards.actionLabel(sample, action), "\(key) has a label")
            try require(web, "\(key): '\(label)'")
            try require(web, "\(key): '\(ExceptionCards.actionConsequence(sample, action))'")
        }
        // A door the browser's map has no label for is not drawn at all — and an action this build
        // has never heard of is not a door.
        XCTAssertNil(ExceptionCards.actionLabel(row(), .unknown))
        XCTAssertEqual(ExceptionCards.drawn(row { $0.actions = [.unknown, .openTaskSession] }),
                       [.openTaskSession])

        let conflict = row { $0.kind = .integrationConflict
                             $0.actions = [.openCoordinator, .openTaskSession, .retry, .cancelTask]
                             $0.delivery = .init(state: "DELIVERED", sessionId: "s") }
        let doors = ExceptionCards.presses(conflict)
        XCTAssertEqual(doors.map(\.label),
                       ["Open task session", "Retry", "Open coordinator", "Cancel task"])
        XCTAssertEqual(doors.map(\.consequence),
                       ["Open the task session to repair the branch.",
                        "A new integration attempt is queued with your reason.",
                        "Open the coordinator conversation.",
                        "The task is cancelled and its open item closes."])
        XCTAssertEqual(doors.map(\.tier), [.primary, .secondary, .link, .link])
    }

    /// T9's `primaryAction` is the server's own answer about the first door, and the card leads with
    /// it whenever the row carries one — the kind's fallback is only for a server that predates the
    /// field. A `primaryAction` the row's own list does not hold is not a door either.
    func testTheServerDecidesWhichDoorLeads() {
        let serverLed = row { $0.kind = .integrationConflict
                              $0.actions = [.openTaskSession, .retry, .cancelTask]
                              $0.primaryAction = .retry }
        let led = ExceptionCards.presses(serverLed)
        XCTAssertEqual(led.map(\.action), [.retry, .openTaskSession, .cancelTask],
                       "the server's answer leads, the rest of its list follows in its own order")
        XCTAssertEqual(led.map(\.tier), [.primary, .secondary, .link])
        // Without one, the kind decides as it always did.
        let kindLed = row { $0.kind = .integrationConflict
                            $0.actions = [.openCoordinator, .openTaskSession, .retry, .cancelTask]
                            $0.delivery = .init(state: "DELIVERED", sessionId: "s") }
        XCTAssertEqual(ExceptionCards.presses(kindLed).map(\.action).first, .openTaskSession)
        // A `primaryAction` the row does not list is not drawn into one: the card never offers a
        // press the server did not serve.
        let unlisted = row { $0.actions = [.openTaskSession]; $0.primaryAction = .retry }
        XCTAssertEqual(ExceptionCards.presses(unlisted).map(\.action), [.openTaskSession])
    }

    /// A RETRY on a row that names a merge candidate is the RERUN of that candidate's check — the
    /// same door the browser sends through
    /// `POST /projects/:id/promotions/:promotionId/integration/retry` — and it wears the re-check
    /// words, not the landing-retry ones. Its reason is the item's own sentence about the failure,
    /// and the browser's fallback when the row has none: the door requires one, so a press never
    /// travels empty.
    func testARerunOfACheckIsSaidSoAndCarriesAReason() throws {
        let promoted = row { $0.kind = .integrationCheckFailed
                             $0.promotionId = "01a0bb0b-b3fb-744c-b9a6-2fd68b4420b4"
                             $0.taskId = nil; $0.sessionId = nil
                             $0.requiredAction = "Nothing reaches main until this check passes."
                             $0.actions = [.retry] }
        let press = try XCTUnwrap(ExceptionCards.presses(promoted).first { $0.action == .retry })
        XCTAssertEqual(press.label, ExceptionCards.rerunCheck)
        XCTAssertEqual(press.consequence, ExceptionCards.promotionRetryConsequence)
        XCTAssertEqual(ExceptionCards.retryReason(promoted),
                       "Nothing reaches main until this check passes.")
        // A row with no sentence of its own still carries one: the browser's `RETRY_REASON_FALLBACK`.
        let bare = row { $0.kind = .taskFailed; $0.requiredAction = nil }
        XCTAssertEqual(ExceptionCards.retryReason(bare), ExceptionCards.retryReasonFallback)
        XCTAssertEqual(ExceptionCards.retryReason(row { $0.requiredAction = "   " }),
                       ExceptionCards.retryReasonFallback)

        let web = try webSource()
        XCTAssertEqual(ExceptionCards.rerunCheck, try declaration(web, "RERUN_CHECK_ACTION_LABEL"))
        XCTAssertEqual(ExceptionCards.promotionRetryConsequence,
                       try declaration(web, "PROMOTION_RETRY_CONSEQUENCE"))
        XCTAssertEqual(ExceptionCards.retryReasonFallback,
                       try declaration(web, "RETRY_REASON_FALLBACK"))
        try require(web, "const reason = row.requiredAction?.trim() || RETRY_REASON_FALLBACK;")
        // The route the re-run travels: the candidate's, on the row that names one (T5's owner door).
        try require(web, "/integration/retry")
    }

    /// A RETRY on a FAILED task is the run-again door (`taskFailureDoors`, §4.7): the task starts a
    /// new run through the owner's own route — the very one Run now presses — and the item closes
    /// with that fact. It wears the run-again consequence rather than the landing-retry one, and
    /// both words are the browser's.
    func testARunAgainOnAFailedTaskIsSaidSo() throws {
        let failed = row { $0.kind = .taskFailed
                           $0.actions = [.openTaskSession, .retry] }
        let press = try XCTUnwrap(ExceptionCards.presses(failed).first { $0.action == .retry })
        XCTAssertEqual(press.consequence, ExceptionCards.taskRunAgainConsequence)
        // The landing-retry line belongs to the integration rows: those have a landing to queue
        // again, and a failed task has no finished delivery to deliver.
        XCTAssertEqual(ExceptionCards.actionConsequence(row { $0.kind = .integrationError }, .retry),
                       "A new integration attempt is queued with your reason.")

        let web = try webSource()
        XCTAssertEqual(ExceptionCards.taskRunAgainConsequence,
                       try declaration(web, "TASK_RUN_AGAIN_CONSEQUENCE"))
        XCTAssertEqual(ExceptionCards.notRunAgain, try declaration(web, "TASK_RUN_AGAIN_ERROR"))
        // The route the press travels: the owner's own execute door (the one Run now presses).
        try require(web, "`/tasks/${encodeURIComponent(taskId)}/execute`")
    }

    /// `Review` is a way to the merge card and nothing else: it is drawn only where THAT card is on
    /// the page (the browser's `currentPromotionId`), and a row naming a candidate whose card is not
    /// here — a superseded one, a page that never mounted it — gets no door rather than a dead link
    /// (the account owner's report, 2026-10-02).
    func testReviewIsDrawnOnlyWhereTheMergeCardIs() {
        let promoted = row { $0.kind = .integrationError
                             $0.promotionId = "pr-1"
                             $0.actions = [.review, .openTaskSession] }
        XCTAssertEqual(ExceptionCards.drawn(promoted, mergeCard: "pr-1"), [.review, .openTaskSession])
        XCTAssertEqual(ExceptionCards.drawn(promoted, mergeCard: "pr-other"), [.openTaskSession])
        XCTAssertEqual(ExceptionCards.drawn(promoted), [.openTaskSession],
                       "nil is `the card is not here`, never `do not filter`")
        // …and it takes the card's weights like any other door: `Review` is not one of the leading
        // actions (mock 7), so the way onto the work leads and the review follows it — but it IS drawn,
        // which is the press that used to fall into the card's default and never appear.
        let presses = ExceptionCards.presses(promoted, mergeCard: "pr-1")
        XCTAssertEqual(presses.map(\.action), [.openTaskSession, .review])
        XCTAssertEqual(presses.map(\.tier), [.primary, .link])
    }

    /// (d) The owner's own ending (§4.7, mock 7 方案 B): offered only on a silent landing that is
    /// theirs, drawn last and quietest, and never sent without a
    /// reason — the door requires one.
    func testTheOwnersEndingIsOfferedLastAndNeverSentWithoutAReason() throws {
        XCTAssertTrue(ExceptionCards.markable(row()))
        // An item the coordinator is still carrying is the coordinator's to close (§4.7).
        XCTAssertFalse(ExceptionCards.markable(row { $0.assignee = .coordinator
                                                      $0.assigneeReason = .defaultReason }))
        // Every other kind has a press of its own, or is the coordinator's to end.
        for kind: ProjectOpenItemKind in [.coordinatorQuestion, .promotionApproval, .fusePaused,
                                          .landedWithoutConfirmation, .unknown] {
            XCTAssertFalse(ExceptionCards.markable(row { $0.kind = kind }),
                           "\(kind.rawValue) is not closed by hand")
        }

        // The reason is required: empty is not a press at all, and what travels is the trimmed one.
        XCTAssertNil(ExceptionCards.markHandledRequest(""))
        XCTAssertNil(ExceptionCards.markHandledRequest("   \n\t "))
        XCTAssertEqual(ExceptionCards.markHandledRequest("  landed by hand  ")?.note, "landed by hand")

        // It is drawn after the server's own doors and never as one of the pair: it is not on the
        // server's list at all, which is why it is the last thing in the row and the lightest — and
        // why an item nothing listed still has it.
        let unlisted = row { $0.actions = [] }
        XCTAssertTrue(ExceptionCards.presses(unlisted).isEmpty,
                      "the row's own list decides the doors: none listed is none drawn")
        XCTAssertTrue(ExceptionCards.markable(unlisted),
                      "and the ending is drawn from the KIND rather than from that list")

        // Every word of it is the browser's, including the two sentences the dialog is about.
        let web = try webSource()
        XCTAssertEqual(ExceptionCards.markHandled, try declaration(web, "MARK_HANDLED"))
        XCTAssertEqual(ExceptionCards.markHandledTitle,
                       try declaration(web, "MARK_HANDLED_MODAL_TITLE"))
        XCTAssertEqual(ExceptionCards.markHandledBody,
                       try declaration(web, "MARK_HANDLED_MODAL_BODY"))
        try require(web, "Why is it no longer open?")
        try require(web, "headline=\"The item was not closed\"")
        // It is a door of the map like any other, with the same one line under it saying what it
        // ends — the line the card draws from the model, not from a constant in the view.
        try require(web, "MARK_HANDLED: '\(ExceptionCards.markHandledConsequence)'")
        // The door and its receipt, as the wire serves them.
        let resolved = try JSONDecoder().decode(OpenItemResolved.self, from: Data("""
        {"itemId":"01a0bb0b","state":"RESOLVED","resolution":"HANDLED"}
        """.utf8))
        XCTAssertEqual(resolved.resolution, "HANDLED")
    }

    /// An exception is its coordinator's: a row an older server still hands to the owner decodes,
    /// and offers neither the way back to the coordinator nor the owner's own ending.
    func testAnExceptionRowOffersNeitherAskAgainNorMarkAsHandled() throws {
        func decoded(_ kind: String) throws -> ProjectOpenItemRow {
            try JSONDecoder().decode(ProjectOpenItemRow.self, from: Data("""
                {"itemId":"i","kind":"\(kind)","title":"t","detailLine":"d","assignee":"OWNER",
                 "assigneeReason":"HANDED_OVER","waitingSince":"2026-09-19T19:01:41.497Z",
                 "escalatedAt":"2026-09-19T21:02:23.903Z","taskId":"t1",
                 "actions":["ASK_COORDINATOR_AGAIN","OPEN_TASK_SESSION"],
                 "primaryAction":"ASK_COORDINATOR_AGAIN",
                 "coordinatorUnreachable":true,"handoverNote":"n"}
                """.utf8))
        }
        for kind in ["TASK_FAILED", "INTEGRATION_CONFLICT", "INTEGRATION_CHECK_FAILED",
                     "INTEGRATION_ERROR", "DELIVERY_REVIEW", "LANDING_UNOBSERVED"] {
            let row = try decoded(kind)
            XCTAssertEqual(row.kind.rawValue, kind)
            XCTAssertEqual(ExceptionCards.presses(row).map(\.action), [.openTaskSession], kind)
            XCTAssertFalse(ExceptionCards.markable(row), kind)
            XCTAssertEqual(ExceptionCards.headingLine(row, now: now), "t", kind)
        }
        XCTAssertTrue(ExceptionCards.markable(try decoded("LANDING_LEASE_EXPIRED")))
    }

    /// The branch row of a failed check is the server's sentence for the job the check failed in.
    func testTheBranchRowIsTheServersSentenceForTheJobTheCheckFailedIn() throws {
        let project = "unchanged — the project branch did not move, and nothing reached main"
        let candidate = "unchanged — this task’s branch did not move, and nothing on it reached main"
        func branch(_ line: String?, unchanged: Bool = true, task: Bool = false) throws -> String? {
            let item = try JSONDecoder().decode(ProjectOpenItemRow.self, from: Data("""
            {"itemId":"01a0bb0c","kind":"INTEGRATION_CHECK_FAILED",
             "title":"Checks failed on the combined tree: merging the project branch into main",
             "detailLine":"", "assignee":"COORDINATOR","assigneeReason":"DEFAULT",
             "waitingSince":"2026-09-21T08:59:00Z","escalatedAt":null,
             "taskId":\(task ? "\"35aTask00000000000001\"" : "null"),"sessionId":null,
             "promotionId":\(task ? "null" : "\"35aPromo0000000000001\""),"fuseEpisodeId":null,
             "delivery":{"state":"NOT_REQUIRED","sessionId":null,"at":null},
             "actions":[],"question":null,
             "facts":{"task":null,"targetRef":null,"targetSha":null,"files":[],"nothingLanded":false,
                      "check":{"name":"MERGE_CHECK","command":"npm test","expectedExitCode":0,"exitCode":null,
                               "timedOut":true,"durationMs":14400000,"outputTail":""},
                      "branchUnchanged":\(unchanged)\(line.map { ",\"branchLine\":\"\($0)\"" } ?? ""),
                      "errorCode":null,"failure":null}}
            """.utf8))
            guard case .rows(let block) = ExceptionCards.facts(item) else { return nil }
            return block.rows.first { $0.label == ExceptionCards.branchLabel }?.value
        }
        XCTAssertEqual(try branch(project), project)
        XCTAssertEqual(try branch(candidate), candidate)
        XCTAssertFalse(try XCTUnwrap(branch(project)).contains("passed on its own branch"))
        XCTAssertEqual(try branch(ExceptionCards.branchUnchanged, task: true),
                       "unchanged — the task passed on its own branch; it fails only on the combined tree")
        // A server older than `branchLine` leaves the task's sentence; no flag, no row.
        XCTAssertEqual(try branch(nil), ExceptionCards.branchUnchanged)
        XCTAssertNil(try branch(nil, unchanged: false))
    }

    /// The row carries the chat's reach off the wire.
    func testTheRowDecodesTheChat() throws {
        let decoded = try JSONDecoder().decode(ProjectOpenItemRow.self, from: Data("""
            {"itemId":"i","kind":"LANDING_LEASE_EXPIRED","title":"t","assignee":"OWNER",
             "assigneeReason":"ESCALATED","waitingSince":"2026-09-19T19:01:41.497Z","actions":[],
             "chat":{"sessionId":null,"stage":"WITH_OWNER","refusal":"NO_COORDINATOR"}}
            """.utf8))
        XCTAssertEqual(decoded.chat?.refusal, "NO_COORDINATOR")
        XCTAssertNil(decoded.chat?.sessionId)
        let older = try JSONDecoder().decode(ProjectOpenItemRow.self, from: Data("""
            {"itemId":"i","kind":"LANDING_LEASE_EXPIRED","title":"t","waitingSince":"2026-09-19T19:01:41.497Z"}
            """.utf8))
        XCTAssertNil(older.chat)
    }
}

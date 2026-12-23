import Foundation
import XCTest
@testable import OrbitKit

/// THE EXCEPTION CARD — the item that became the owner's without anybody asking, and the pause only
/// they can lift (contract §7.5 mock 5's right column, §6.3 F-T4 mock 6 ①).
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
    ///
    /// The browser declares its copy as catalog keys now — `const NAME = englishT('projects.key');`
    /// — so such a declaration reads as the English the shared catalog gives that key, which is what
    /// this client's default `OrbitL10n(.en)` draws too. A literal declaration still reads as itself.
    private func declaration(_ source: String, _ name: String) throws -> String {
        if let key = try declaredKey(source, name) { return OrbitL10n(.en).t(key) }
        let pattern = "const \(name) =\\s*['\"](.+?)['\"];"
        let re = try NSRegularExpression(pattern: pattern, options: [.dotMatchesLineSeparators])
        guard let match = re.firstMatch(in: source, range: NSRange(source.startIndex..., in: source)),
              match.numberOfRanges > 1, let range = Range(match.range(at: 1), in: source) else {
            throw ParityError.notInWeb(name)
        }
        return String(source[range])
    }

    /// The catalog key a `const NAME = englishT('ns.key');` declaration names, or nil when the
    /// declaration is not one.
    private func declaredKey(_ source: String, _ name: String) throws -> String? {
        let pattern = "const \(name) =\\s*englishT\\('([a-z]+\\.[A-Za-z0-9]+)'\\);"
        let re = try NSRegularExpression(pattern: pattern)
        guard let match = re.firstMatch(in: source, range: NSRange(source.startIndex..., in: source)),
              let range = Range(match.range(at: 1), in: source) else { return nil }
        return String(source[range])
    }

    /// A key table, from its opening line to its closing brace.
    private func table(_ source: String, _ opener: String) throws -> String {
        guard let start = source.range(of: opener),
              let end = source.range(of: "\n}", range: start.upperBound..<source.endIndex) else {
            throw ParityError.notInWeb(opener)
        }
        return String(source[start.lowerBound..<end.upperBound])
    }

    /// One entry of a key table (`ACTION_LABEL`, `ACTION_CONSEQUENCE_KEYS`): `NAME: 'ns.key'`, read as
    /// the English the catalog gives that key.
    private func tableEntry(_ source: String, _ name: String) throws -> String {
        let pattern = "\\b\(name): '([a-z]+\\.[A-Za-z0-9]+)'"
        let re = try NSRegularExpression(pattern: pattern)
        guard let match = re.firstMatch(in: source, range: NSRange(source.startIndex..., in: source)),
              let range = Range(match.range(at: 1), in: source) else {
            throw ParityError.notInWeb("\(name): '<key>'")
        }
        return OrbitL10n(.en).t(String(source[range]))
    }

    /// The browser draws `key` (it names it in a `t(…)` call or a key table), and the English this
    /// client draws for it is the catalog's: the key, rendered in English with `params`.
    @discardableResult
    private func webKey(_ source: String, _ key: String,
                        _ params: [String: OrbitL10n.Argument] = [:]) throws -> String {
        try require(source, "'\(key)'")
        return OrbitL10n(.en).t(key, params)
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
        var kind: ProjectOpenItemKind = .taskFailed
        var title = "Task failed: P5.1 实现游戏 Route Handlers、鉴权与玩家视图协议"
        var detailLine = "the run ended with exit code 1"
        /// 2026-09-19T19:01:41.497Z — the wait that ran into the escalation (§4.7).
        var waitingSince = "2026-09-19T19:01:41.497Z"
        var assignee: ProjectOpenItemAssignee = .owner
        var assigneeReason: ProjectOpenItemAssigneeReason = .escalated
        var escalateAt: String?
        /// 19:01:41 → 21:02:23 is two hours and forty-two seconds, which the span floors to `2h`.
        var escalatedAt: String? = "2026-09-19T21:02:23.903Z"
        var taskId: String? = "01a03f58-40bd-76ac-85c1-d9c6b29f8ca9"
        var sessionId: String? = "489fc485-949c-533a-9b56-7712a68762ef"
        /// The merge candidate the item is about, for the kinds that name one.
        var promotionId: String?
        var fuseEpisodeId: String?
        /// Where the item is on its way to the coordinator: the address `Open coordinator` reaches.
        var delivery: ProjectOpenItemRow.Delivery?
        var actions: [ProjectOpenItemAction] = [.askCoordinatorAgain, .openTaskSession, .cancelTask]
        /// The server's one sentence about what has to happen next (T9), nil for an older server.
        var requiredAction: String?
        /// The door the server says the card leads with (T9).
        var primaryAction: ProjectOpenItemAction?
        /// The tasks filed as this item's fixes (§4.7).
        var handledBy: [OpenItemFixTask]?
        var question: CoordinatorQuestion?
        /// What the item's payload holds, as the read serves it (§7.5). Nil for an older item.
        var facts: OpenItemFacts?
        /// The server's reading that the coordinator can be neither asked nor messaged now.
        var coordinatorUnreachable = false
        /// The landing the item is about (`OPEN_LANDING`).
        var landingSessionId: String?
        /// The coordinator's words when it handed the item over on purpose.
        var handoverNote: String?
        /// "Chat about this": where a message about it would go, or why it cannot.
        var chat: ProjectOpenItemRow.Chat?

        func build() -> ProjectOpenItemRow {
            ProjectOpenItemRow(itemId: itemId, kind: kind, title: title, detailLine: detailLine,
                               waitingSince: waitingSince, assignee: assignee,
                               assigneeReason: assigneeReason, escalateAt: escalateAt,
                               escalatedAt: escalatedAt, taskId: taskId, sessionId: sessionId,
                               promotionId: promotionId,
                               fuseEpisodeId: fuseEpisodeId, delivery: delivery,
                               landingSessionId: landingSessionId, actions: actions,
                               requiredAction: requiredAction, primaryAction: primaryAction,
                               handledBy: handledBy, question: question, facts: facts,
                               coordinatorUnreachable: coordinatorUnreachable,
                               handoverNote: handoverNote, chat: chat)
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

    func testTheProvenanceMarkAndTheTwoPressesAreTheBrowsersWords() throws {
        let web = try webSource()
        XCTAssertEqual(ExceptionCards.provenance, try declaration(web, "FROM_ORBIT"))
        XCTAssertEqual(ExceptionCards.provenanceTitle, try declaration(web, "FROM_ORBIT_TITLE"))
        // The presses are keys in `ACTION_LABEL`, not exported consts — read as the browser writes
        // them, and asserted against what this client draws.
        XCTAssertEqual(ExceptionCards.askCoordinatorAgain, try tableEntry(web, "ASK_COORDINATOR_AGAIN"))
        XCTAssertEqual(ExceptionCards.resume, try tableEntry(web, "RESUME"))
    }

    /// A settled card, a chat that cannot be had, and Cancel task, in the browser's words.
    func testTheSettledCardAndCancelTaskAreTheBrowsersWords() throws {
        let web = try webSource()
        for (name, words) in [("HANDLED_TAG", ExceptionCards.handledTag), ("SUPERSEDED_TAG", ExceptionCards.supersededTag),
                              ("CANCEL_TASK_MODAL_TITLE", ExceptionCards.cancelTaskTitle),
                              ("CANCEL_TASK_MODAL_OK", ExceptionCards.cancelTaskOK),
                              ("CANCEL_TASK_MODAL_BODY", ExceptionCards.cancelTaskBody),
                              ("CANCEL_TASK_SETTLED_CONSEQUENCE", ExceptionCards.cancelTaskSettledConsequence)] {
            XCTAssertEqual(words, try declaration(web, name))
        }
        let swift = try String(contentsOf: try repoRoot().appendingPathComponent(
            "src/macos/OrbitKit/Sources/OrbitKit/App/OwnerItemCards.swift"), encoding: .utf8)
        for key in ["projectTaskNotCancelled", "projectSeeNewItem", "projectSettledHandled",
                    "projectSettledSuperseded", "projectOutcomeClosed", "projectOutcomeFailedAgain",
                    "projectOutcomeLanded", "projectItemConflict", "projectItemChecksFailed",
                    "projectItemIntegrationError", "projectItemTaskFailed"] {
            try require(web, "'projects.\(key)'")
            XCTAssertTrue(swift.contains("P.\(key)"), "OwnerItemCards.swift is missing P.\(key)")
        }
        XCTAssertEqual(ExceptionCards.taskNotCancelled, OrbitL10n(.en).t(OrbitL10n.Projects.projectTaskNotCancelled))
        XCTAssertEqual(ExceptionCards.seeTheNewItem, OrbitL10n(.en).t(OrbitL10n.Projects.projectSeeNewItem))
        let zh = OrbitL10n(.zhHans)
        XCTAssertNotEqual(ExceptionCards.Words(zh).taskNotCancelled, ExceptionCards.taskNotCancelled)
        XCTAssertNotEqual(ExceptionCards.Words(zh).seeTheNewItem, ExceptionCards.seeTheNewItem)
        let chat = try String(contentsOf: try repoRoot().appendingPathComponent("src/web/src/lib/coordinatorChat.ts"),
                              encoding: .utf8)
        for (refusal, key) in [("NO_COORDINATOR", "projectChatNoCoordinator"),
                               ("COORDINATOR_UNAVAILABLE", "projectChatUnavailable"),
                               ("SUPERSEDED", "projectChatSuperseded")] {
            let item = ProjectOpenItemRow(itemId: "i", kind: .taskFailed, title: "T", waitingSince: "",
                                          chat: .init(refusal: refusal))
            XCTAssertTrue(chat.contains("'projects.\(key)'"), refusal)
            XCTAssertEqual(ExceptionCards.chatRefusal(item), OrbitL10n(.en).t("projects.\(key)"), refusal)
            XCTAssertEqual(ExceptionCards.chatRefusal(item, l10n: zh), zh.t("projects.\(key)"), refusal)
            XCTAssertNotEqual(ExceptionCards.chatRefusal(item, l10n: zh), ExceptionCards.chatRefusal(item), refusal)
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
        XCTAssertTrue(context.contains("no one acted on it for 2h"),
                      "how it became the owner's, in the web's own words")

        let pause = row { $0.kind = .fusePaused; $0.assigneeReason = .defaultReason
                          $0.escalatedAt = nil }
        let paused = ExceptionCards.chatContext(projectTitle: nil, row: pause, isPause: true,
                                               now: now)
        XCTAssertTrue(paused.contains("the coordinator stopped itself"))
        XCTAssertFalse(paused.contains("no one acted on it"),
                       "a pause did not escalate, and saying it did would be a lie about why it "
                          + "is the owner's")
        XCTAssertFalse(paused.contains(" in “"),
                       "a session with no project names none rather than an empty one")
    }

    /// §7.5's five headings, taken from the switch arms themselves rather than from a phrase a
    /// comment could satisfy: the browser's sentence for each reason, and this client's, are the
    /// same one.
    func testTheEscalationHeadingsAreTheBrowsersSentences() throws {
        let web = try webSource()
        // Board owner-exception-who-fixes, D3 = A: the reachable heading carries no number — the
        // card's one clock is the total wait at its top right, and the coordinator's time is in
        // Details.
        XCTAssertEqual(ExceptionCards.heading(row { $0.assigneeReason = .escalated }, now: now),
                       try declaration(web, "ESCALATED_REACHABLE_HEADING"))
        XCTAssertNil(ExceptionCards.escalatedReachableHeading.rangeOfCharacter(from: .decimalDigits))
        XCTAssertEqual(ExceptionCards.heading(row { $0.assigneeReason = .coordinatorEnded }, now: now),
                       try declaration(web, "COORDINATOR_ENDED_HEADING"))
        XCTAssertEqual(ExceptionCards.heading(row { $0.assigneeReason = .chainLimit }, now: now),
                       try webKey(web, "projects.projectYoursChain"))
        XCTAssertEqual(ExceptionCards.heading(row { $0.assigneeReason = .handedOver }, now: now),
                       try declaration(web, "HANDED_OVER_HEADING"))
        // …and no wait in it either: the clock is the card's, top right.
        XCTAssertEqual(ExceptionCards.heading(row { $0.assigneeReason = .noCoordinator }, now: now),
                       try declaration(web, "NO_COORDINATOR_HEADING"))
        XCTAssertEqual(ExceptionCards.noCoordinatorHeading, "Now yours — this project has no coordinator")
        // The browser's own fallback for a row whose escalated instant it does not have.
        XCTAssertEqual(ExceptionCards.waitedBeforeEscalation(row { $0.escalatedAt = nil }),
                       try webKey(web, "projects.projectAWhile"))
        XCTAssertEqual(ExceptionCards.waitedBeforeEscalation(row { $0.escalatedAt = nil }), "a while")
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

    /// An item that was the owner's from the start has no heading — it is not an escalation — so the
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
                       "Now yours — the coordinator didn’t get to it")
        XCTAssertEqual(ExceptionCards.subject(escalated, now: now), escalated.title)
    }

    /// 2026-11-15: an escalated card said "no one acted on this" over doors and a chat that could not
    /// reach the coordinator. With the server reading it unreachable, the heading says so — the
    /// browser's own sentence — and with it reachable the heading is what it was.
    func testAnEscalatedItemWhoseCoordinatorCannotBeReachedSaysSo() throws {
        let web = try webSource()
        let unreachable = row {
            $0.coordinatorUnreachable = true
            $0.actions = [.openTaskSession, .cancelTask]
        }
        XCTAssertEqual(ExceptionCards.heading(unreachable, now: now),
                       try webKey(web, "projects.projectYoursUnreachable"))
        XCTAssertEqual(ExceptionCards.heading(unreachable, now: now),
                       ExceptionCards.escalatedUnreachableHeading)
        XCTAssertEqual(ExceptionCards.heading(row(), now: now), "Now yours — the coordinator didn’t get to it")

        let decoded = try JSONDecoder().decode(ProjectOpenItemRow.self, from: Data("""
            {"itemId":"i","kind":"INTEGRATION_CONFLICT","title":"Merge conflict: t","assignee":"OWNER",
             "assigneeReason":"ESCALATED","waitingSince":"2026-09-19T19:01:41.497Z",
             "escalatedAt":"2026-09-19T21:02:23.903Z","actions":["OPEN_TASK_SESSION"],
             "coordinatorUnreachable":true}
            """.utf8))
        XCTAssertTrue(decoded.coordinatorUnreachable)
        let older = try JSONDecoder().decode(ProjectOpenItemRow.self, from: Data("""
            {"itemId":"i","kind":"INTEGRATION_CONFLICT","title":"Merge conflict: t","assignee":"OWNER",
             "assigneeReason":"ESCALATED","waitingSince":"2026-09-19T19:01:41.497Z","actions":[]}
            """.utf8))
        XCTAssertFalse(older.coordinatorUnreachable, "a server that predates the field reads as reachable")
    }

    /// How long the coordinator had it, from the two instants — never from the project's setting,
    /// which can be changed afterwards and would then make this sentence lie about what happened.
    func testWaitedBeforeEscalation() {
        XCTAssertEqual(ExceptionCards.waitedBeforeEscalation(row()), "2h")
        // A clock that ran backwards — or a stored row meeting a setting changed under it — floors
        // at zero rather than printing a negative span.
        XCTAssertEqual(ExceptionCards.waitedBeforeEscalation(row {
            $0.escalatedAt = "2026-09-19T18:00:00Z"
        }), "1s")
    }

    /// The footer and the wait, in the browser's `ownerLine` and `formatSpan` words — including the
    /// clause an ESCALATED row adds: when the clock handed it over. Without it the line said only
    /// that the item had been waiting, which the heading above it already said (the browser's own
    /// fix, `ownerLine`).
    func testTheFooterAndTheWait() throws {
        // The fixture escalated 2h after it opened (19:01:41 → 21:02:23), which is what the new
        // clause counts from — the wait the coordinator had, not the wait since.
        XCTAssertEqual(ExceptionCards.ownerLine(row(), now: now),
                       "Owner: you · waiting 1d 16h · came to the owner at 2h")
        // Two days and sixteen hours would floor to `2d 16h` only past the second day: the span
        // says the smaller of the two numbers, and both clients have to floor the same way.
        XCTAssertEqual(ExceptionCards.waited(row { $0.waitingSince = "2026-09-19T12:00:00Z" },
                                             now: now), "2d")
        // An item that never escalated says the wait and stops: there is no instant to name, and
        // the browser's own arm is the same `escalatedAt == null` test.
        XCTAssertEqual(ExceptionCards.ownerLine(row { $0.escalatedAt = nil
                                                      $0.waitingSince = "2026-09-21T11:45:00Z" },
                                               now: now), "Owner: you · waiting 15m")
        // …and one the clock moved this morning says so, however long it has waited since: the
        // clause counts the wait the COORDINATOR had (11:45 → 11:58), not the wait since.
        XCTAssertEqual(ExceptionCards.ownerLine(row { $0.waitingSince = "2026-09-21T11:45:00Z"
                                                      $0.escalatedAt = "2026-09-21T11:58:00Z" },
                                               now: now),
                       "Owner: you · waiting 15m · came to the owner at 13m")
        // The browser's own template, so neither the separator nor the sentence can be reworded
        // here alone.
        let web = try webSource()
        try require(web, "t('projects.projectOwnerYouCameAt', { waited, span: waitedBeforeEscalation(row, t) })")
        XCTAssertEqual(OrbitL10n(.en).t(OrbitL10n.Projects.projectOwnerYouCameAt,
                                        ["waited": "waiting 15m", "span": "13m"]),
                       "Owner: you · waiting 15m\(ExceptionCards.cameToOwnerAt)13m")
    }

    // MARK: what the card offers

    /// A press is drawn exactly when the server listed the door. That is the whole rule: the
    /// listing is computed from facts the client cannot see — is there a live coordinator
    /// conversation, is there an episode — and a button the door would refuse is worse than none.
    func testThePressesFollowTheServersOwnList() {
        XCTAssertTrue(ExceptionCards.askable(row()))
        XCTAssertFalse(ExceptionCards.askable(row { $0.actions = [.openTaskSession, .cancelTask] }),
                       "no conversation to hand it to — the server lists no ASK_COORDINATOR_AGAIN")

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
        {"itemId":"01a0bb0b","kind":"TASK_FAILED",
         "title":"Task failed: P5.1 实现游戏 Route Handlers",
         "detailLine":"the run ended with exit code 1",
         "assignee":"OWNER","assigneeReason":"ESCALATED",
         "waitingSince":"2026-09-19T19:01:41.497Z","escalateAt":null,
         "escalatedAt":"2026-09-19T21:02:23.903Z",
         "taskId":"01a03f58","sessionId":"489fc485","promotionId":null,"fuseEpisodeId":null,
         "delivery":{"state":"NOT_REQUIRED","sessionId":null,"at":null},
         "actions":["ASK_COORDINATOR_AGAIN","OPEN_TASK_SESSION","CANCEL_TASK"],
         "question":null}
        """
        let decoded = try JSONDecoder().decode(ProjectOpenItemRow.self, from: Data(json.utf8))
        XCTAssertEqual(decoded.kind, .taskFailed)
        XCTAssertEqual(decoded.assignee, .owner)
        XCTAssertEqual(decoded.assigneeReason, .escalated)
        XCTAssertTrue(decoded.assigneeReason.isEscalation)
        XCTAssertEqual(decoded.escalatedAt, "2026-09-19T21:02:23.903Z")
        XCTAssertEqual(decoded.actions, [.askCoordinatorAgain, .openTaskSession, .cancelTask])
        XCTAssertTrue(ExceptionCards.askable(decoded))
        XCTAssertNil(decoded.question)
        XCTAssertEqual(ExceptionCards.heading(decoded, now: now),
                       "Now yours — the coordinator didn’t get to it")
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
        XCTAssertFalse(decoded.assigneeReason.isEscalation)
        XCTAssertEqual(decoded.actions, [.unknown])
        XCTAssertFalse(ExceptionCards.askable(decoded))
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
        XCTAssertFalse(ExceptionCards.askable(decoded))
        XCTAssertEqual(ExceptionCards.ownerLine(decoded, now: now), "Owner: you · waiting 1d 16h")
    }

    /// The two receipts the card draws, off the doors' own answers (§4.7, §6.3 F-T4).
    func testTheDoorAnswersDecode() throws {
        let returned = try JSONDecoder().decode(OpenItemReturned.self, from: Data("""
        {"itemId":"01a0bb0b","assignee":"COORDINATOR",
         "waitingSince":"2026-09-21T12:00:00.000Z","escalateAt":"2026-09-21T18:00:00.000Z"}
        """.utf8))
        XCTAssertEqual(returned.assignee, .coordinator)
        XCTAssertNotNil(returned.escalateAt)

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
         "detailLine":"the merge check exited 1", "assignee":"OWNER","assigneeReason":"ESCALATED",
         "waitingSince":"2026-09-19T19:01:41.497Z","escalatedAt":"2026-09-19T21:02:23.903Z",
         "taskId":"01a03f58","sessionId":"489fc485","promotionId":null,"fuseEpisodeId":null,
         "delivery":{"state":"NOT_REQUIRED","sessionId":null,"at":null},
         "actions":["ASK_COORDINATOR_AGAIN","OPEN_TASK_SESSION","CANCEL_TASK"],"question":null,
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
         "detailLine":"git refused the merge into project/bg-jobs","assignee":"OWNER",
         "assigneeReason":"ESCALATED","waitingSince":"2026-09-19T19:01:41.497Z",
         "escalatedAt":"2026-09-19T21:02:23.903Z","taskId":"01a03f58","sessionId":"489fc485",
         "actions":["ASK_COORDINATOR_AGAIN","OPEN_TASK_SESSION","CANCEL_TASK"],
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

    /// A failed task's two rows: why the attempt failed and where its chain stands (§4.5) — the
    /// second of which is what says whether this is still the coordinator's to retry.
    func testAFailedTaskDrawsWhyAndWhereItsChainStands() {
        let failure = OpenItemFacts.Failure(how: "ACCEPTANCE_EXIT_MISMATCH", exitCode: 1,
                                            expectedExitCode: 0, attempt: 2, limit: 3)
        guard case .rows(let block) = ExceptionCards.facts(row { $0.facts = OpenItemFacts(failure: failure) })
        else { return XCTFail("a failed task's payload draws rows") }
        XCTAssertEqual(block.rows, [
            ExceptionCards.FactRow(label: "How", value: "the acceptance command exited 1 (expected 0)"),
            ExceptionCards.FactRow(label: "Retries",
                                   value: "attempt 2 of 3 in this chain — the 3rd failure goes "
                                       + "straight to the owner"),
        ])
        // The last failure of a chain is the owner's rather than the coordinator's, and the row says
        // which of the two it is looking at.
        let last = OpenItemFacts.Failure(how: "RUN_FAILED", attempt: 3, limit: 3)
        XCTAssertEqual(ExceptionCards.chainStanding(last),
                       "attempt 3 of 3 in this chain — this one is the owner's")
        // An unknown reason is still a sentence rather than a blank, and one with no exit code
        // quotes none — the browser's own two fallbacks.
        XCTAssertEqual(ExceptionCards.howFailed(OpenItemFacts.Failure(how: "SOMETHING_NEW")),
                       "the task failed")
        XCTAssertEqual(ExceptionCards.howFailed(OpenItemFacts.Failure(how: "RUN_FAILED")),
                       "a turn of the run failed")
        XCTAssertEqual(ExceptionCards.ordinal(1), "1st")
        XCTAssertEqual(ExceptionCards.ordinal(11), "11th")
        XCTAssertEqual(ExceptionCards.ordinal(22), "22nd")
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
        // The browser draws each of them as a catalog key now; this client draws the key's English.
        let labels: [(String, String)] = [
            ("projects.projectFactTask", ExceptionCards.taskLabel),
            ("projects.projectFactInto", ExceptionCards.intoLabel),
            ("projects.projectFactAfterFix", ExceptionCards.afterAFixLabel),
            ("projects.projectFactCheck", ExceptionCards.checkLabel),
            ("projects.projectFactBranch", ExceptionCards.branchLabel),
            ("projects.projectFactHow", ExceptionCards.howLabel),
            ("projects.projectFactRetries", ExceptionCards.retriesLabel),
            ("projects.projectFactError", ExceptionCards.errorLabel),
        ]
        for (key, label) in labels {
            try require(web, "label={t('\(key)')}")
            XCTAssertEqual(OrbitL10n(.en).t(key), label, key)
        }
        // Files counts its paths once they fold (`Files (9)`), so the browser spells the bare label
        // inside that choice rather than as its own row label.
        try require(web, "t('projects.projectFactFilesCount', { count: String(facts.files.length) }) : t('projects.projectFactFiles')}")
        XCTAssertEqual(try webKey(web, "projects.projectFactFiles"), ExceptionCards.filesLabel)
        try require(web, "` · ${t('projects.projectFactNothingLanded')}`")
        XCTAssertEqual(try " · " + webKey(web, "projects.projectFactNothingLanded"), ExceptionCards.nothingLanded)
        XCTAssertEqual(try webKey(web, "projects.projectFactAfterFixBody"), ExceptionCards.afterAFix)
        XCTAssertEqual(try webKey(web, "projects.projectBranchUnchanged"), ExceptionCards.branchUnchanged)
        try require(web, "t('projects.projectFactAfter', { span: spanWords(checkDuration(check.durationMs), t) })")
        XCTAssertEqual(try webKey(web, "projects.projectFactAfter", ["span": "48s"]), "after 48s")
        try require(web, "return check.timedOut ? t('projects.projectCheckTimedOut') : t('projects.projectCheckNoExit')")
        XCTAssertEqual(try webKey(web, "projects.projectCheckTimedOut"), "timed out")
        XCTAssertEqual(try webKey(web, "projects.projectCheckNoExit"), "no exit code")
        let how: [(String, String)] = [
            ("projects.projectFailedAcceptance", "the acceptance command exited"),
            ("projects.projectFailedTurn", "a turn of the run failed"),
            ("projects.projectFailedFinalized", "the runner finished the run as failed"),
            ("projects.projectFailedReaped", "the run stopped on an API or sign-in error and was reaped"),
            ("projects.projectFailedOffline", "its runner went offline and the attempt was taken back"),
            ("projects.projectFailedRuntime", "its runtime never started and the attempt was taken back"),
            ("projects.projectFailedReported", "somebody filed it as failed"),
            ("projects.projectFailedDefault", "the task failed"),
        ]
        for (key, english) in how { XCTAssertEqual(try webKey(web, key), english) }
        try require(web, "?? t('projects.projectFailedDefault')")
        XCTAssertEqual(try webKey(web, "projects.projectChainOwners", ["attempt": "2", "limit": "3"]),
                       "attempt 2 of 3 in this chain — this one is the owner's")
        XCTAssertEqual(try webKey(web, "projects.projectChainStraightToOwner",
                                  ["attempt": "1", "limit": "3", "nth": "3rd"]),
                       "attempt 1 of 3 in this chain — the 3rd failure goes straight to the owner")
        XCTAssertEqual(try webKey(web, "projects.projectCheckExit", ["code": "1"]), "exit 1")
        XCTAssertEqual(try webKey(web, "projects.projectShowMoreLines", ["count": "3"]), "Show 3 more lines")
        XCTAssertEqual(try webKey(web, "common.showLess"), ExceptionCards.CheckTail.less)
        try require(web, "const CHECK_TAIL_LINES = \(ExceptionCards.CheckTail.foldedLines)")
        // The browser's own ordinal, which the mock uses for the failure that stops being the
        // coordinator's.
        try require(web, "const suffix = teens >= 11 && teens <= 13 ? 0 : n % 10;")
        XCTAssertEqual(try webKey(web, "projects.projectOrdinalSt", ["n": "1"]), "1st")
        XCTAssertEqual(try webKey(web, "projects.projectOrdinalNd", ["n": "2"]), "2nd")
        XCTAssertEqual(try webKey(web, "projects.projectOrdinalRd", ["n": "3"]), "3rd")
        XCTAssertEqual(try webKey(web, "projects.projectOrdinalTh", ["n": "12"]), "12th")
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
                    _ actions: [ProjectOpenItemAction],
                    assignee: ProjectOpenItemAssignee = .coordinator)
            -> [(ProjectOpenItemAction, ExceptionCards.PressTier)] {
            let row = row { $0.kind = kind; $0.actions = actions; $0.assignee = assignee
                            $0.assigneeReason = assignee == .owner ? .escalated : .defaultReason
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

        // The owner's card: the work is not theirs to run again, so the way back to the coordinator
        // leads and the run sits beside it (mock 7, 方案 B's fourth card).
        let owner = served(.taskFailed, [.askCoordinatorAgain, .openTaskSession, .cancelTask],
                           assignee: .owner)
        XCTAssertEqual(owner.map { $0.0 }, [.askCoordinatorAgain, .openTaskSession, .cancelTask])
        XCTAssertEqual(owner.map { $0.1 }, [.primary, .secondary, .link])
        // A door the row carries no address for is not drawn at all — never drawn and refused.
        let unaddressed = row { $0.kind = .taskFailed; $0.taskId = nil; $0.sessionId = nil
                                $0.assignee = .owner
                                $0.actions = [.askCoordinatorAgain, .openTaskSession, .retry,
                                              .cancelTask] }
        XCTAssertEqual(ExceptionCards.drawn(unaddressed), [.askCoordinatorAgain],
                       "the two task doors need a task, and ASK_COORDINATOR_AGAIN needs only the item")
        XCTAssertEqual(ExceptionCards.presses(unaddressed).map(\.tier), [.primary])
        // An action this build cannot name is not a press, and never becomes one.
        let unknown = row { $0.actions = [.unknown, .askCoordinatorAgain] }
        XCTAssertEqual(ExceptionCards.drawn(unknown), [.askCoordinatorAgain])

        // The words the two cards share, and the mock's own shape for them.
        let web = try webSource()
        XCTAssertEqual(ExceptionCards.openTaskSession, try tableEntry(web, "OPEN_TASK_SESSION"))
        try require(web, "const LEADING_ACTIONS: ReadonlySet<OpenItemAction> = new Set<OpenItemAction>([")
        for action in ["OPEN_TASK_SESSION", "RETRY", "ASK_COORDINATOR_AGAIN"] {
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
        try require(web, "t('projects.projectCoordinatorFixing', { title: task.title })")
        XCTAssertEqual(try webKey(web, "projects.projectCoordinatorFixing", ["title": "Fix the branch"]),
                       "The coordinator is fixing this in Fix the branch.")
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
        // Two key tables, each read on its own: an action's label and its consequence share a name.
        let labels = try table(web, "export const ACTION_LABEL = {")
        let consequences = try table(web, "const ACTION_CONSEQUENCE_KEYS = {")
        for (action, key) in [(ProjectOpenItemAction.review, "REVIEW"),
                              (.answer, "ANSWER"), (.resume, "RESUME"),
                              (.openCoordinator, "OPEN_COORDINATOR"),
                              (.openTaskSession, "OPEN_TASK_SESSION"), (.retry, "RETRY"),
                              (.cancelTask, "CANCEL_TASK"),
                              (.askCoordinatorAgain, "ASK_COORDINATOR_AGAIN")] {
            // A RETRY wears three sets of words and the map holds the landing-retry ones; the
            // sample below is an integration row, which is the row that wears them. The other two
            // — the candidate's re-check and the failed task's run-again — are asserted where
            // their doors are (`testARerunOfACheckIsSaidSoAndCarriesAReason`,
            // `testARunAgainOnAFailedTaskIsSaidSo`).
            let sample = action == .retry ? row { $0.kind = .integrationError } : row()
            let label = try XCTUnwrap(ExceptionCards.actionLabel(sample, action), "\(key) has a label")
            XCTAssertEqual(label, try tableEntry(labels, key))
            XCTAssertEqual(ExceptionCards.actionConsequence(sample, action), try tableEntry(consequences, key))
        }
        // A door the browser's map has no label for is not drawn at all — and an action this build
        // has never heard of is not a door.
        XCTAssertNil(ExceptionCards.actionLabel(row(), .unknown))
        XCTAssertEqual(ExceptionCards.drawn(row { $0.actions = [.unknown, .askCoordinatorAgain] }),
                       [.askCoordinatorAgain])

        let conflict = row { $0.kind = .integrationConflict
                             $0.assignee = .coordinator; $0.assigneeReason = .defaultReason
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
        let unlisted = row { $0.actions = [.askCoordinatorAgain]; $0.primaryAction = .retry }
        XCTAssertEqual(ExceptionCards.presses(unlisted).map(\.action), [.askCoordinatorAgain])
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
                             $0.actions = [.askCoordinatorAgain, .retry] }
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
                           $0.actions = [.askCoordinatorAgain, .openTaskSession, .retry] }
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
                             $0.actions = [.review, .askCoordinatorAgain] }
        XCTAssertEqual(ExceptionCards.drawn(promoted, mergeCard: "pr-1"), [.review, .askCoordinatorAgain])
        XCTAssertEqual(ExceptionCards.drawn(promoted, mergeCard: "pr-other"), [.askCoordinatorAgain])
        XCTAssertEqual(ExceptionCards.drawn(promoted), [.askCoordinatorAgain],
                       "nil is `the card is not here`, never `do not filter`")
        // …and it takes the card's weights like any other door: `Review` is not one of the leading
        // actions (mock 7), so the hand-back leads and the review follows it — but it IS drawn,
        // which is the press that used to fall into the card's default and never appear.
        let presses = ExceptionCards.presses(promoted, mergeCard: "pr-1")
        XCTAssertEqual(presses.map(\.action), [.askCoordinatorAgain, .review])
        XCTAssertEqual(presses.map(\.tier), [.primary, .link])
    }

    /// (d) The owner's own ending (§4.7, mock 7 方案 B): offered only where the item is theirs and
    /// its kind is one the door closes by hand, drawn last and quietest, and never sent without a
    /// reason — the door requires one.
    func testTheOwnersEndingIsOfferedLastAndNeverSentWithoutAReason() throws {
        XCTAssertTrue(ExceptionCards.markable(row()))
        // An item the coordinator is still carrying is the coordinator's to close (§4.7).
        XCTAssertFalse(ExceptionCards.markable(row { $0.assignee = .coordinator
                                                      $0.assigneeReason = .defaultReason }))
        // The three kinds with doors of their own: a question is answered, a merge is decided, a
        // pause is resumed — the server's `HAND_CLOSABLE_RESOLUTIONS` refuses all three.
        for kind: ProjectOpenItemKind in [.coordinatorQuestion, .promotionApproval, .fusePaused,
                                          .unknown] {
            XCTAssertFalse(ExceptionCards.markable(row { $0.kind = kind }),
                           "\(kind.rawValue) is not closed by hand")
        }
        for kind: ProjectOpenItemKind in [.integrationConflict, .integrationCheckFailed,
                                          .integrationError, .taskFailed] {
            XCTAssertTrue(ExceptionCards.markable(row { $0.kind = kind }))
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
                      "and the ending is drawn from the KIND rather than from that list, which is "
                      + "why a project whose work was landed by hand had no press at all")
        XCTAssertEqual(ExceptionCards.presses(row()).last?.tier, .link,
                       "the doors the server lists end the row; the ending comes after them")

        // Every word of it is the browser's, including the two sentences the dialog is about.
        let web = try webSource()
        XCTAssertEqual(ExceptionCards.markHandled, try declaration(web, "MARK_HANDLED"))
        XCTAssertEqual(ExceptionCards.markHandledTitle,
                       try declaration(web, "MARK_HANDLED_MODAL_TITLE"))
        XCTAssertEqual(ExceptionCards.markHandledBody,
                       try declaration(web, "MARK_HANDLED_MODAL_BODY"))
        try require(web, "{t('projects.projectWhyNoLongerOpen')}")
        XCTAssertEqual(try webKey(web, "projects.projectWhyNoLongerOpen"), ExceptionCards.markHandledReason)
        try require(web, "headline={t('projects.projectItemNotClosed')}")
        XCTAssertEqual(try webKey(web, "projects.projectItemNotClosed"), "The item was not closed")
        // It is a door of the map like any other, with the same one line under it saying what it
        // ends — the line the card draws from the model, not from a constant in the view.
        XCTAssertEqual(ExceptionCards.markHandledConsequence,
                       try tableEntry(try table(web, "const ACTION_CONSEQUENCE_KEYS = {"), "MARK_HANDLED"))
        // And the same four kinds the browser closes by hand, in the same set the server's own door
        // names.
        for kind in ["INTEGRATION_CONFLICT", "INTEGRATION_CHECK_FAILED", "INTEGRATION_ERROR",
                     "TASK_FAILED"] {
            try require(web, "'\(kind)',")
        }
        // The door and its receipt, as the wire serves them.
        let resolved = try JSONDecoder().decode(OpenItemResolved.self, from: Data("""
        {"itemId":"01a0bb0b","state":"RESOLVED","resolution":"HANDLED"}
        """.utf8))
        XCTAssertEqual(resolved.resolution, "HANDLED")
    }

    // MARK: - "Who fixes it?" (board docs/mocks/owner-exception-who-fixes, D1–D4 = A)

    /// Board ②'s escalated merge conflict, the web test's `conflict()`: 3h 1m waiting, 2h 56m of it
    /// with the coordinator, nine files, a landing, a coordinator that can be asked again.
    private static let files = [
        "src/webhooks/sender.ts", "src/webhooks/sender.test.ts", "src/webhooks/retry-policy.ts",
        "src/queue/backoff.ts", "src/queue/backoff.test.ts", "src/config/defaults.ts",
        "docs/webhooks.md", "package.json", "package-lock.json",
    ]

    private func conflict(_ overrides: (inout Fixture) -> Void = { _ in }) -> ProjectOpenItemRow {
        row {
            $0.kind = .integrationConflict
            $0.title = "Merge conflict: Retry failed webhook deliveries"
            $0.detailLine = "9 files conflict with project/35aK2xQm"
            $0.assigneeReason = .escalated
            $0.waitingSince = "2026-09-21T08:59:00Z"
            $0.escalatedAt = "2026-09-21T11:55:00Z"
            $0.landingSessionId = "35aLanding00000000001"
            $0.actions = [.askCoordinatorAgain, .openTaskSession, .openLanding, .cancelTask]
            $0.facts = OpenItemFacts(
                task: .init(id: "35aTask00000000000001", title: "Retry failed webhook deliveries"),
                targetRef: "refs/heads/project/35aK2xQm8LrT0vHcE1pZq",
                targetSha: "9f3c2e1aa0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5",
                files: Self.files)
            $0.chat = .init(sessionId: "35aCoord0000000000001", stage: "WITH_OWNER", refusal: nil)
            $0.coordinatorUnreachable = false
            overrides(&$0)
        }
    }

    /// The web test's `UNREACHABLE`: no Ask again, the server's reading, and a chat that cannot go.
    private func unreachable(_ overrides: (inout Fixture) -> Void = { _ in }) -> ProjectOpenItemRow {
        conflict {
            $0.actions = [.openTaskSession, .openLanding, .cancelTask]
            $0.coordinatorUnreachable = true
            $0.chat = .init(sessionId: "35aCoord0000000000001", stage: "WITH_OWNER",
                            refusal: "COORDINATOR_UNAVAILABLE")
            overrides(&$0)
        }
    }

    /// The web test's `status()`: the coordinator status the project page reads.
    private func status(_ state: ProjectCoordinationState, refusalDetail: String? = nil,
                        completed: Bool = false) -> ProjectCoordinatorStatus {
        let never = state == .neverOpened
        return ProjectCoordinatorStatus(
            projectId: "35aK2xQm8LrT0vHcE1pZq", state: state,
            coordination: .init(
                sessionId: never ? nil : "35aCoord0000000000001",
                session: state == .live
                    ? .init(id: "35aCoord0000000000001", title: "Coordinator",
                            lifecycleState: completed ? .completed : .open)
                    : nil,
                workspaceId: never ? nil : "35aWorkspace0000000001",
                workspaceName: never ? nil : "mac-mini"),
            openability: .init(canOpen: state != .unavailable,
                               refusalCode: state == .unavailable ? "COORDINATOR_UNAVAILABLE" : nil,
                               refusalDetail: refusalDetail))
    }

    /// One row of board part 6 — the web test's `PART_6` — read the way the card reads it: the
    /// heading, the coordinator row's sentence, its presses in order, and which one is primary.
    private func assertPart6(_ cause: CoordinatorCause, row: ProjectOpenItemRow,
                             status: ProjectCoordinatorStatus?,
                             workspace: CoordinatorWorkspaceFacts? = nil,
                             heading: String, sentence: String, presses: [String], leads: String?,
                             file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(ExceptionCards.whoFixesIt(row), "drawn as the Who fixes it? card", file: file, line: line)
        let reading = ExceptionCards.readCoordinatorCause(row, status: status, workspace: workspace)
        XCTAssertEqual(reading.cause, cause, file: file, line: line)
        XCTAssertEqual(ExceptionCards.whoFixesHeading(reading.cause), heading, file: file, line: line)
        XCTAssertEqual(ExceptionCards.coordinatorRowSentence(row, reading), sentence, file: file, line: line)
        let drawn = ExceptionCards.coordinatorRowPresses(reading)
        XCTAssertEqual(drawn.map(\.label), presses, file: file, line: line)
        XCTAssertEqual(drawn.first { $0.tier == .primary }?.label, leads, file: file, line: line)
    }

    func testPart6WorkspaceDisabled() {
        assertPart6(.workspaceDisabled, row: unreachable(), status: status(.live),
                    workspace: CoordinatorWorkspaceFacts(enabled: false, runnerId: "r1"),
                    heading: "Now yours — the coordinator can’t take messages",
                    sentence: "Its workspace mac-mini is disabled, so it can’t take messages.",
                    presses: ["Enable mac-mini", "Change workspace…"], leads: "Enable mac-mini")
        // UNAVAILABLE's own refusal detail reads the same.
        XCTAssertEqual(ExceptionCards.readCoordinatorCause(
            unreachable(), status: status(.unavailable, refusalDetail: "WORKSPACE_DISABLED")).cause,
                       .workspaceDisabled)
        // Change workspace… is the link beside the fix, not a second button.
        XCTAssertEqual(ExceptionCards.coordinatorRowPresses(
            CoordinatorReading(cause: .workspaceDisabled, workspaceId: "w", workspaceName: "mac-mini")).last,
                       .changeWorkspace(.link))
    }

    func testPart6WorkspaceTrashed() {
        assertPart6(.workspaceTrashed, row: unreachable(),
                    status: status(.unavailable, refusalDetail: "WORKSPACE_TRASHED"),
                    heading: "Now yours — the coordinator can’t take messages",
                    sentence: "Its workspace mac-mini is in Trash, so it can’t take messages.",
                    presses: ["Restore mac-mini", "Change workspace…"], leads: "Restore mac-mini")
    }

    func testPart6WorkspaceUnbound() {
        assertPart6(.workspaceUnbound, row: unreachable(),
                    status: status(.unavailable, refusalDetail: "WORKSPACE_UNBOUND"),
                    heading: "Now yours — the coordinator can’t take messages",
                    sentence: "Its workspace mac-mini isn’t bound to a runner.",
                    presses: ["Bind mac-mini to a runner", "Change workspace…"],
                    leads: "Bind mac-mini to a runner")
        // A LIVE coordinator whose workspace lost its runner reads the same, off the workspace.
        XCTAssertEqual(ExceptionCards.readCoordinatorCause(
            unreachable(), status: status(.live),
            workspace: CoordinatorWorkspaceFacts(enabled: true, runnerId: nil)).cause, .workspaceUnbound)
    }

    func testPart6RunnerDown() {
        assertPart6(.runnerDown, row: unreachable(), status: status(.live),
                    workspace: CoordinatorWorkspaceFacts(enabled: true, runnerId: "r1"),
                    heading: "Now yours — the coordinator can’t take messages",
                    sentence: "Its runner is offline. Ask again comes back here as soon as it is.",
                    presses: ["Change workspace…"], leads: nil)
        XCTAssertEqual(ExceptionCards.coordinatorRowPresses(CoordinatorReading(cause: .runnerDown)),
                       [.changeWorkspace(.secondary)])
        XCTAssertNil(ExceptionCards.coordinatorRowNote(unreachable(), CoordinatorReading(cause: .runnerDown)),
                     "a run that is only down has no note: the sentence already says Ask again comes back")
    }

    func testPart6CoordinatorEnded() {
        assertPart6(.coordinatorEnded, row: unreachable { $0.assigneeReason = .coordinatorEnded },
                    status: status(.live, completed: true),
                    heading: "Now yours — the coordinator conversation ended",
                    sentence: "Its conversation was completed.",
                    presses: ["Start a new coordinator"], leads: "Start a new coordinator")
        // TRASHED, and an UNAVAILABLE that is not about the workspace, are the same ending.
        XCTAssertEqual(ExceptionCards.readCoordinatorCause(unreachable(), status: status(.trashed)).cause,
                       .coordinatorEnded)
        XCTAssertEqual(ExceptionCards.readCoordinatorCause(unreachable(), status: status(.unavailable)).cause,
                       .coordinatorEnded)
    }

    func testPart6NoCoordinator() {
        assertPart6(.noCoordinator,
                    row: unreachable {
                        $0.assigneeReason = .noCoordinator
                        $0.chat = .init(sessionId: nil, stage: "WITH_OWNER", refusal: "NO_COORDINATOR")
                    },
                    status: status(.neverOpened),
                    heading: "Now yours — this project has no coordinator",
                    sentence: "This project isn’t coordinated.",
                    presses: ["Set up a coordinator…"], leads: "Set up a coordinator…")
    }

    func testPart6Escalated() {
        assertPart6(.escalated, row: conflict(), status: nil,
                    heading: "Now yours — the coordinator didn’t get to it",
                    sentence: "Reachable. It had this for 2h 56m and didn’t get to it.",
                    presses: ["Ask the coordinator again", "or Chat about this first"],
                    leads: "Ask the coordinator again")
    }

    func testPart6HandedOver() {
        assertPart6(.handedOver,
                    row: conflict {
                        $0.assigneeReason = .handedOver
                        $0.handoverNote = "The conflict is in your retry policy"
                    },
                    status: nil,
                    heading: "Now yours — the coordinator handed it over",
                    sentence: "It handed this to you on purpose.",
                    presses: ["Ask the coordinator again", "or Chat about this first"], leads: nil)
        // With no note it still says it was on purpose.
        XCTAssertEqual(ExceptionCards.coordinatorRowSentence(conflict { $0.assigneeReason = .handedOver },
                                                             CoordinatorReading(cause: .handedOver)),
                       "It handed this to you on purpose.")
    }

    /// The workspace's name is drawn in bold inside the sentence; a sentence without a name is
    /// drawn whole, and never claims a workspace it has not read.
    func testTheWorkspaceNameIsBoldAndNeverClaimedUnread() throws {
        let reading = CoordinatorReading(cause: .workspaceDisabled, workspaceId: "w", workspaceName: "mac-mini")
        let said = ExceptionCards.coordinatorRowSentence(conflict(), reading)
        let parts = try XCTUnwrap(ExceptionCards.boldWorkspace(said, name: reading.workspaceName))
        XCTAssertEqual(parts.before, "Its workspace ")
        XCTAssertEqual(parts.name, "mac-mini")
        XCTAssertEqual(parts.after, " is disabled, so it can’t take messages.")
        XCTAssertEqual(parts.before + parts.name + parts.after, said)

        let noName = CoordinatorReading(cause: .workspaceDisabled)
        XCTAssertEqual(ExceptionCards.coordinatorRowSentence(conflict(), noName),
                       "Its workspace is disabled, so it can’t take messages.")
        XCTAssertEqual(ExceptionCards.coordinatorRowPresses(noName), [.changeWorkspace(.secondary)])
        XCTAssertNil(ExceptionCards.boldWorkspace("Its workspace is disabled.", name: nil))
    }

    /// Without a status read yet, the row alone decides (the web's same three answers).
    func testWithoutAStatusTheRowDecides() {
        XCTAssertEqual(ExceptionCards.readCoordinatorCause(unreachable()).cause, .runnerDown)
        XCTAssertEqual(ExceptionCards.readCoordinatorCause(
            unreachable { $0.assigneeReason = .coordinatorEnded }).cause, .coordinatorEnded)
        XCTAssertEqual(ExceptionCards.readCoordinatorCause(
            unreachable { $0.coordinatorUnreachable = false }).cause, .coordinatorEnded)
        XCTAssertEqual(ExceptionCards.readCoordinatorCause(
            unreachable { $0.assigneeReason = .noCoordinator }).cause, .noCoordinator)
        XCTAssertEqual(ExceptionCards.readCoordinatorCause(
            unreachable { $0.chat = .init(refusal: "NO_COORDINATOR") }).cause, .noCoordinator)
    }

    /// Which items the card draws: the owner's escalations, hand-overs and ended or missing
    /// coordinators of the five kinds — not a chain's 3rd failure, an item that was always the
    /// owner's, the coordinator's own, or a silent landing claim.
    func testWhichItemsAreDrawnAsWhoFixesIt() {
        for kind: ProjectOpenItemKind in [.integrationConflict, .integrationCheckFailed, .integrationError,
                                          .taskFailed, .deliveryReview] {
            XCTAssertTrue(ExceptionCards.whoFixesIt(conflict { $0.kind = kind }), kind.rawValue)
        }
        XCTAssertFalse(ExceptionCards.whoFixesIt(conflict { $0.assigneeReason = .chainLimit }))
        XCTAssertFalse(ExceptionCards.whoFixesIt(conflict { $0.assigneeReason = .defaultReason }))
        XCTAssertFalse(ExceptionCards.whoFixesIt(conflict { $0.assignee = .coordinator }))
        XCTAssertFalse(ExceptionCards.whoFixesIt(conflict { $0.kind = .landingLeaseExpired }))
        XCTAssertFalse(ExceptionCards.whoFixesIt(conflict { $0.kind = .fusePaused }))
    }

    // MARK: D1–D4 = A

    /// D1: a repair press repairs the coordinator only — Ask again is not drawn until it is back,
    /// and the note says what to press then. Once the server reads it askable the same card is the
    /// reachable one, whatever the status read said.
    func testD1ARepairOnlyRepairsTheCoordinator() {
        let disabled = ExceptionCards.readCoordinatorCause(
            unreachable(), status: status(.live), workspace: CoordinatorWorkspaceFacts(enabled: false))
        XCTAssertFalse(ExceptionCards.coordinatorRowPresses(disabled).contains(.askAgain(.primary)))
        XCTAssertFalse(ExceptionCards.coordinatorRowPresses(disabled).contains(.askAgain(.secondary)))
        XCTAssertEqual(ExceptionCards.coordinatorRowNote(unreachable(), disabled), ExceptionCards.askAgainOnceBack)
        for cause: CoordinatorCause in [.workspaceTrashed, .workspaceUnbound, .coordinatorEnded, .noCoordinator] {
            XCTAssertEqual(ExceptionCards.coordinatorRowNote(unreachable(), CoordinatorReading(cause: cause)),
                           ExceptionCards.askAgainOnceBack, cause.rawValue)
        }
        let back = ExceptionCards.readCoordinatorCause(
            conflict(), status: status(.live), workspace: CoordinatorWorkspaceFacts(enabled: false))
        XCTAssertEqual(back.cause, .escalated)
        XCTAssertEqual(ExceptionCards.coordinatorRowPresses(back).first, .askAgain(.primary))
        XCTAssertEqual(ExceptionCards.coordinatorRowNote(conflict(), back),
                       ExceptionCards.actionConsequence(conflict(), .askCoordinatorAgain))
    }

    /// D2: no chat at all where the coordinator cannot be reached; "or Chat about this first" as a
    /// link beside Ask again where it can.
    func testD2ChatOnlyWhereAMessageCanGo() {
        for cause: CoordinatorCause in [.workspaceDisabled, .workspaceTrashed, .workspaceUnbound, .runnerDown,
                                        .coordinatorEnded, .noCoordinator] {
            XCTAssertFalse(ExceptionCards.coordinatorRowPresses(
                CoordinatorReading(cause: cause, workspaceName: "mac-mini")).contains(.chatFirst), cause.rawValue)
        }
        let reachable = ExceptionCards.coordinatorRowPresses(CoordinatorReading(cause: .escalated))
        XCTAssertEqual(reachable, [.askAgain(.primary), .chatFirst])
        XCTAssertEqual(reachable.map(\.label), ["Ask the coordinator again", "or Chat about this first"])
        XCTAssertEqual(CoordinatorRowPress.chatFirst.tier, .link)
    }

    /// The Branch row in Details says what the server wrote for the job the check failed in: a
    /// task's landing keeps the task's sentence; a promotion of the project branch, or of one task's
    /// branch, says that branch did not move and nothing reached main, and never that it passed alone.
    func testTheBranchRowIsTheServersSentenceForTheJobTheCheckFailedIn() throws {
        let project = "unchanged — the project branch did not move, and nothing reached main"
        let candidate = "unchanged — this task’s branch did not move, and nothing on it reached main"
        func branch(_ line: String?, unchanged: Bool = true, task: Bool = false) throws -> String? {
            let item = try JSONDecoder().decode(ProjectOpenItemRow.self, from: Data("""
            {"itemId":"01a0bb0c","kind":"INTEGRATION_CHECK_FAILED",
             "title":"Checks failed on the combined tree: merging the project branch into main",
             "detailLine":"", "assignee":"OWNER","assigneeReason":"ESCALATED",
             "waitingSince":"2026-09-21T08:59:00Z","escalatedAt":"2026-09-21T11:55:00Z",
             "taskId":\(task ? "\"35aTask00000000000001\"" : "null"),"sessionId":null,
             "promotionId":\(task ? "null" : "\"35aPromo0000000000001\""),"fuseEpisodeId":null,
             "delivery":{"state":"NOT_REQUIRED","sessionId":null,"at":null},
             "actions":["ASK_COORDINATOR_AGAIN"],"question":null,
             "facts":{"task":null,"targetRef":null,"targetSha":null,"files":[],"nothingLanded":false,
                      "check":{"name":"MERGE_CHECK","command":"npm test","expectedExitCode":0,"exitCode":null,
                               "timedOut":true,"durationMs":14400000,"outputTail":""},
                      "branchUnchanged":\(unchanged)\(line.map { ",\"branchLine\":\"\($0)\"" } ?? ""),
                      "errorCode":null,"failure":null}}
            """.utf8))
            return ExceptionCards.detailRows(item, projectName: "Checkout v2")
                .first { $0.label == ExceptionCards.branchLabel }?.value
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

    /// D3: one clock — the total wait from `waitingSince` — and no number in the heading; how long
    /// the coordinator had it is in Details as "Came to you".
    func testD3OneClock() {
        let item = conflict()
        XCTAssertEqual(ExceptionCards.whoFixesClock(item, now: now), "waiting 3h 1m")
        for cause in CoordinatorCause.allCases {
            XCTAssertNil(ExceptionCards.whoFixesHeading(cause).rangeOfCharacter(from: .decimalDigits),
                         cause.rawValue)
        }
        let came = ExceptionCards.detailRows(item, projectName: "Checkout v2")
            .first { $0.label == ExceptionCards.cameToYouLabel }
        XCTAssertEqual(came?.value, "after 2h 56m with the coordinator")
        XCTAssertNil(ExceptionCards.cameToYouLine(conflict { $0.escalatedAt = nil }))
    }

    /// D4: a hand-over leads with "You · Fix it myself" (primary) and Ask again drops to the second
    /// weight; an escalation still leads with Ask again, and Fix it myself is bordered.
    func testD4AHandOverLeadsWithYou() {
        let handed = CoordinatorReading(cause: .handedOver)
        XCTAssertTrue(ExceptionCards.youLead(handed))
        XCTAssertTrue(ExceptionCards.fixItMyselfLeads(handed))
        XCTAssertEqual(ExceptionCards.coordinatorRowPresses(handed).first, .askAgain(.secondary))

        let escalated = CoordinatorReading(cause: .escalated)
        XCTAssertFalse(ExceptionCards.youLead(escalated))
        XCTAssertFalse(ExceptionCards.fixItMyselfLeads(escalated))
        XCTAssertEqual(ExceptionCards.coordinatorRowPresses(escalated).first, .askAgain(.primary))

        // A run that is only down leaves nothing primary in the coordinator row, so Fix it myself
        // leads — while the row order stays the coordinator's first.
        let down = CoordinatorReading(cause: .runnerDown)
        XCTAssertTrue(ExceptionCards.fixItMyselfLeads(down))
        XCTAssertFalse(ExceptionCards.youLead(down))
        for cause: CoordinatorCause in [.workspaceDisabled, .coordinatorEnded, .noCoordinator] {
            XCTAssertFalse(ExceptionCards.fixItMyselfLeads(CoordinatorReading(cause: cause)), cause.rawValue)
        }
    }

    // MARK: the card around them

    func testTheSublineAndTheYouRowsConsequence() {
        XCTAssertEqual(ExceptionCards.whoFixesSubline(conflict(), projectName: "Checkout v2"),
                       "Merge conflict · Retry failed webhook deliveries → Checkout v2")
        XCTAssertEqual(ExceptionCards.whoFixesSubline(conflict(), projectName: nil),
                       "Merge conflict · Retry failed webhook deliveries")
        XCTAssertEqual(ExceptionCards.whoFixesSubline(conflict { $0.facts = nil }, projectName: "Checkout v2"),
                       "Merge conflict")
        XCTAssertEqual(ExceptionCards.fixItMyselfConsequence(conflict()),
                       "Opens the task session. Fix the conflict there and push to the task branch.")
        XCTAssertEqual(ExceptionCards.fixItMyselfConsequence(conflict { $0.kind = .integrationCheckFailed }),
                       "Opens the task session. Fix the check there and push to the task branch.")
        XCTAssertEqual(ExceptionCards.fixItMyselfConsequence(conflict { $0.kind = .taskFailed }),
                       "Opens the task session.")
        // The You row's other doors are the server's own, minus the ones this card places itself.
        XCTAssertTrue(ExceptionCards.youDoors(conflict()).isEmpty,
                      "Ask again, the task session, the landing and Cancel task each have their own place")
        let failed = conflict { $0.kind = .taskFailed; $0.actions = [.openTaskSession, .retry, .cancelTask] }
        XCTAssertEqual(ExceptionCards.youDoors(failed).map(\.action), [.retry])
        XCTAssertEqual(ExceptionCards.youDoors(failed).map(\.tier), [.secondary])
    }

    /// The green line replaces "After a fix", and only where a fix pushed to a task branch closes
    /// the item: an integration item with a task, not a candidate's check.
    func testClosesByItselfOnlyOnAnIntegrationItemWithATaskBranch() {
        for kind: ProjectOpenItemKind in [.integrationConflict, .integrationCheckFailed, .integrationError] {
            XCTAssertTrue(ExceptionCards.closesByItself(conflict { $0.kind = kind }), kind.rawValue)
        }
        XCTAssertFalse(ExceptionCards.closesByItself(conflict { $0.kind = .taskFailed }))
        XCTAssertFalse(ExceptionCards.closesByItself(conflict { $0.kind = .deliveryReview }))
        XCTAssertFalse(ExceptionCards.closesByItself(conflict {
            $0.kind = .integrationCheckFailed; $0.taskId = nil; $0.promotionId = "35aPromo0000000000001"
        }))
        XCTAssertFalse(ExceptionCards.closesByItself(conflict { $0.taskId = nil }))
        XCTAssertFalse(ExceptionCards.detailRows(conflict(), projectName: "Checkout v2")
            .contains { $0.label == ExceptionCards.afterAFixLabel })
    }

    /// Details: folded to "Details · 9 files · Open landing"; opened, Into names the project's branch
    /// with its long id cut short, five files and "and 4 more", and no Task row (it is the subline).
    func testDetailsCapTheFilesAndFoldTheFacts() throws {
        let item = conflict()
        XCTAssertEqual(ExceptionCards.detailsSummary(item, landing: true), "Details · 9 files · Open landing")
        XCTAssertEqual(ExceptionCards.detailsSummary(item, landing: false), "Details · 9 files")
        XCTAssertEqual(ExceptionCards.detailsSummary(conflict { $0.facts = OpenItemFacts(files: ["a"]) },
                                                     landing: false), "Details · 1 file")
        let rows = ExceptionCards.detailRows(item, projectName: "Checkout v2")
        XCTAssertFalse(rows.contains { $0.label == ExceptionCards.taskLabel })
        let into = try XCTUnwrap(rows.first { $0.label == ExceptionCards.intoLabel })
        XCTAssertEqual(into.value, "Checkout v2’s branch project/35aK2xQm… at 9f3c2e1")
        let files = try XCTUnwrap(rows.first { $0.label == "Files (9)" })
        XCTAssertEqual(files.value,
                       "src/webhooks/sender.ts · src/webhooks/sender.test.ts · src/webhooks/retry-policy.ts · "
                       + "src/queue/backoff.ts · src/queue/backoff.test.ts and 4 more")
        XCTAssertFalse(files.value.contains("src/config/defaults.ts"))
        XCTAssertEqual(files.runs.first?.face, .mono)
        // Five or fewer: no "and N more".
        let five = ExceptionCards.detailRows(conflict {
            $0.facts = OpenItemFacts(files: Array(Self.files.prefix(5)))
        }, projectName: nil)
        XCTAssertEqual(five.first { $0.label == "Files (5)" }?.value.contains("more"), false)
        XCTAssertEqual(ExceptionCards.detailRef("refs/heads/main"), "main")
    }

    /// The row carries the coordinator's hand-over note and the chat's reach off the wire.
    func testTheRowDecodesTheHandOverNoteAndTheChat() throws {
        let decoded = try JSONDecoder().decode(ProjectOpenItemRow.self, from: Data("""
            {"itemId":"i","kind":"INTEGRATION_CONFLICT","title":"t","assignee":"OWNER",
             "assigneeReason":"HANDED_OVER","waitingSince":"2026-09-19T19:01:41.497Z","actions":[],
             "handoverNote":"The conflict is in your retry policy",
             "chat":{"sessionId":null,"stage":"WITH_OWNER","refusal":"NO_COORDINATOR"}}
            """.utf8))
        XCTAssertEqual(decoded.handoverNote, "The conflict is in your retry policy")
        XCTAssertEqual(decoded.chat?.refusal, "NO_COORDINATOR")
        XCTAssertNil(decoded.chat?.sessionId)
        let older = try JSONDecoder().decode(ProjectOpenItemRow.self, from: Data("""
            {"itemId":"i","kind":"INTEGRATION_CONFLICT","title":"t","waitingSince":"2026-09-19T19:01:41.497Z"}
            """.utf8))
        XCTAssertNil(older.handoverNote)
        XCTAssertNil(older.chat)
    }

    // MARK: the words are the browser's

    private func coordinatorWorkspaceSource() throws -> String {
        try String(contentsOf: try repoRoot().appendingPathComponent("src/web/src/lib/coordinatorWorkspace.ts"),
                   encoding: .utf8)
    }

    func testTheWhoFixesItWordsAreTheBrowsers() throws {
        let web = try webSource()
        XCTAssertEqual(ExceptionCards.whoFixesItLabel, try declaration(web, "WHO_FIXES_IT"))
        XCTAssertEqual(ExceptionCards.whoFixesCoordinator, try declaration(web, "WHO_FIXES_COORDINATOR"))
        XCTAssertEqual(ExceptionCards.whoFixesYou, try declaration(web, "WHO_FIXES_YOU"))
        XCTAssertEqual(ExceptionCards.fixItMyself, try declaration(web, "FIX_IT_MYSELF"))
        XCTAssertEqual(ExceptionCards.startNewCoordinator, try declaration(web, "START_NEW_COORDINATOR"))
        XCTAssertEqual(ExceptionCards.setUpCoordinator, try declaration(web, "SET_UP_COORDINATOR"))
        XCTAssertEqual(ExceptionCards.chatFirstLink, try declaration(web, "CHAT_FIRST_LINK"))
        XCTAssertEqual(ExceptionCards.askAgainOnceBack, try declaration(web, "ASK_AGAIN_ONCE_BACK"))
        XCTAssertEqual(ExceptionCards.runnerDownSentence, try declaration(web, "RUNNER_DOWN_SENTENCE"))
        XCTAssertEqual(ExceptionCards.coordinatorEndedSentence, try declaration(web, "COORDINATOR_ENDED_SENTENCE"))
        XCTAssertEqual(ExceptionCards.noCoordinatorSentence, try declaration(web, "NO_COORDINATOR_SENTENCE"))
        XCTAssertEqual(ExceptionCards.handedOverSentence, try declaration(web, "HANDED_OVER_SENTENCE"))
        XCTAssertEqual(ExceptionCards.handoverNoteCaption, try declaration(web, "HANDOVER_NOTE_CAPTION"))
        XCTAssertEqual(ExceptionCards.closesByItselfLine, try declaration(web, "CLOSES_BY_ITSELF"))
        XCTAssertEqual(ExceptionCards.alreadySettled, try declaration(web, "ALREADY_SETTLED"))
        XCTAssertEqual(ExceptionCards.markHandledSettledConsequence,
                       try declaration(web, "MARK_HANDLED_SETTLED_CONSEQUENCE"))
        XCTAssertEqual(ExceptionCards.detailsLabel, try declaration(web, "DETAILS_LABEL"))
        try require(web, "const DETAIL_FILES_SHOWN = \(ExceptionCards.detailFilesShown);")
        // The headings, by name.
        XCTAssertEqual(ExceptionCards.escalatedUnreachableHeading,
                       try declaration(web, "ESCALATED_UNREACHABLE_HEADING"))
        XCTAssertEqual(ExceptionCards.escalatedReachableHeading, try declaration(web, "ESCALATED_REACHABLE_HEADING"))
        XCTAssertEqual(ExceptionCards.coordinatorEndedHeading, try declaration(web, "COORDINATOR_ENDED_HEADING"))
        XCTAssertEqual(ExceptionCards.handedOverHeading, try declaration(web, "HANDED_OVER_HEADING"))
        XCTAssertEqual(ExceptionCards.noCoordinatorHeading, try declaration(web, "NO_COORDINATOR_HEADING"))
        // The two maps, entry by entry: key tables on the browser's end, read through the catalog.
        let kinds = try table(web, "export const WHO_FIXES_KIND: Readonly<Record<string, MessageKey>> = {")
        for (kind, word) in ExceptionCards.whoFixesKind {
            XCTAssertEqual(word, try tableEntry(kinds, kind.rawValue), kind.rawValue)
        }
        let myself = try table(web, "export const FIX_IT_MYSELF_CONSEQUENCE: Readonly<Record<string, MessageKey>> = {")
        XCTAssertEqual(ExceptionCards.fixItMyselfConflict, try tableEntry(myself, "INTEGRATION_CONFLICT"))
        XCTAssertEqual(ExceptionCards.fixItMyselfCheck, try tableEntry(myself, "INTEGRATION_CHECK_FAILED"))
        XCTAssertEqual(ExceptionCards.fixItMyselfDefault, try tableEntry(myself, "DEFAULT"))
        // The composed sentences, in the browser's own catalog messages.
        XCTAssertEqual(try webKey(web, "projects.projectWhoDisabled", ["workspace": "w"]),
                       "Its workspace w is disabled, so it can’t take messages.")
        XCTAssertEqual(try webKey(web, "projects.projectWhoTrashed", ["workspace": "w"]),
                       "Its workspace w is in Trash, so it can’t take messages.")
        XCTAssertEqual(try webKey(web, "projects.projectWhoUnbound", ["workspace": "w"]),
                       "Its workspace w isn’t bound to a runner.")
        XCTAssertEqual(try webKey(web, "projects.projectWhoEscalated", ["span": "2h"]),
                       "Reachable. It had this for 2h and didn’t get to it.")
        XCTAssertEqual(try webKey(web, "projects.projectCameToYou", ["span": "2h"]),
                       "after 2h with the coordinator")
        XCTAssertEqual(try webKey(web, "projects.projectWaited", ["span": "2h"]), "waiting 2h")
        try require(web, "`${kind} · ${task} → ${projectName}`")
        XCTAssertEqual(try webKey(web, "projects.projectCameToYouLabel"), ExceptionCards.cameToYouLabel)
        XCTAssertEqual(try webKey(web, "projects.projectFactFilesMore", ["count": "4"]), "and 4 more")
        XCTAssertEqual(try webKey(web, "projects.projectFactProjectBranch", ["project": "Wikids"]),
                       "Wikids’s branch")
        try require(web, "`${name.slice(0, 16)}…`")
        // coordinatorFixLabel, in `lib/coordinatorWorkspace.ts`: catalog keys this end renders the same.
        let workspace = try coordinatorWorkspaceSource()
        try require(workspace, "export const coordinatorFixLabel = (t: TranslateFn) => ({")
        try require(workspace, "WORKSPACE_DISABLED: (workspace: string) => t('projects.projectFixEnable', { workspace }),")
        try require(workspace, "WORKSPACE_TRASHED: (workspace: string) => t('projects.projectFixRestore', { workspace }),")
        try require(workspace, "WORKSPACE_UNBOUND: (workspace: string) => t('projects.projectFixBind', { workspace }),")
        let en = OrbitL10n(.en)
        XCTAssertEqual(en.t(OrbitL10n.Projects.projectFixEnable, ["workspace": "w"]), "Enable w")
        XCTAssertEqual(en.t(OrbitL10n.Projects.projectFixRestore, ["workspace": "w"]), "Restore w")
        XCTAssertEqual(en.t(OrbitL10n.Projects.projectFixBind, ["workspace": "w"]), "Bind w to a runner")
        XCTAssertEqual(ExceptionCards.coordinatorFixLabel(.workspaceDisabled, workspace: "w"), "Enable w")
        XCTAssertEqual(ExceptionCards.coordinatorFixLabel(.workspaceTrashed, workspace: "w"), "Restore w")
        XCTAssertEqual(ExceptionCards.coordinatorFixLabel(.workspaceUnbound, workspace: "w"), "Bind w to a runner")
        XCTAssertNil(ExceptionCards.coordinatorFixLabel(.runnerDown, workspace: "w"))
        try require(workspace, "button: t('projects.projectChangeButton'),")
        XCTAssertEqual(CoordinatorChangeCopy.button, en.t(OrbitL10n.Projects.projectChangeButton))
    }

    /// Ask again's note names the project's escalation window, as the browser's
    /// `askAgainFreshClock` does; without a window it keeps the plain consequence.
    func testAskAgainsNoteNamesTheProjectsWindow() throws {
        let escalated = CoordinatorReading(cause: .escalated)
        let handed = CoordinatorReading(cause: .handedOver)
        XCTAssertEqual(ExceptionCards.coordinatorRowNote(conflict(), escalated, escalationSeconds: 7_200),
                       "It goes back to the coordinator with a fresh 2h clock.")
        XCTAssertEqual(ExceptionCards.coordinatorRowNote(conflict(), handed, escalationSeconds: 5_400),
                       "It goes back to the coordinator with a fresh 1h 30m clock.")
        XCTAssertEqual(ExceptionCards.coordinatorRowNote(conflict(), escalated, escalationSeconds: nil),
                       ExceptionCards.actionConsequence(conflict(), .askCoordinatorAgain))
        XCTAssertEqual(ExceptionCards.coordinatorRowNote(conflict(), escalated, escalationSeconds: 0),
                       ExceptionCards.actionConsequence(conflict(), .askCoordinatorAgain))
        // The window does not reach the other causes' notes.
        XCTAssertEqual(ExceptionCards.coordinatorRowNote(unreachable(), CoordinatorReading(cause: .coordinatorEnded),
                                                         escalationSeconds: 7_200),
                       ExceptionCards.askAgainOnceBack)
        XCTAssertNil(ExceptionCards.coordinatorRowNote(unreachable(), CoordinatorReading(cause: .runnerDown),
                                                       escalationSeconds: 7_200))
        let web = try webSource()
        try require(web, "t('projects.projectAskAgainClock', { span: spanWords(formatSpan(escalationSeconds * 1000), t) })")
        XCTAssertEqual(try webKey(web, "projects.projectAskAgainClock", ["span": "2h"]),
                       "It goes back to the coordinator with a fresh 2h clock.")
    }

    // MARK: every fixed sentence is ONE catalog key, drawn in both languages

    /// This card's own source, for the half of the parity that reads THIS end.
    private static let swiftCard = "src/macos/OrbitKit/Sources/OrbitKit/App/OwnerItemCards.swift"

    private func swiftSource() throws -> String {
        try String(contentsOf: try repoRoot().appendingPathComponent(Self.swiftCard), encoding: .utf8)
    }

    /// Read once per test rather than once per assertion: this is one file read, not ninety-four.
    private var swiftCardSource = ""

    /// One fixed sentence of the card, held to the catalog at both ends.
    ///
    /// An English-only assertion cannot see the half that breaks in a migration like this: a word
    /// drawn from the wrong key still reads right in English, and a word drawn from no key at all
    /// comes out English in Chinese. So this checks four things — the web card still names the key
    /// (where it draws the sentence at all), this end's source still names it, and the words this
    /// end draws for it are the catalog's in BOTH languages — and then that the key HAS Chinese,
    /// because a zh value left equal to the English is a sentence nobody translated.
    private func assertKey(_ web: String?, _ key: String,
                           _ word: KeyPath<ExceptionCards.Words, String>, _ what: String,
                           file: StaticString = #filePath, line: UInt = #line) {
        let dot = key.firstIndex(of: ".")!
        let alias = ["projects": "P", "sessions": "S", "common": "C"][String(key[..<dot])]!
        let name = String(key[key.index(after: dot)...])
        XCTAssertTrue(swiftCardSource.contains("\(alias).\(name))"),
                      "\(what): OwnerItemCards.swift no longer draws \(key) — either it was renamed, "
                          + "and this check renames with it, or this client says it alone now",
                      file: file, line: line)
        if let web {
            XCTAssertTrue(web.contains("'\(key)'"),
                          "\(what): the web card no longer draws \(key)", file: file, line: line)
        }
        let en = OrbitL10n(.en), zh = OrbitL10n(.zhHans)
        XCTAssertEqual(ExceptionCards.Words(en)[keyPath: word], en.t(key), what, file: file, line: line)
        XCTAssertEqual(ExceptionCards.Words(zh)[keyPath: word], zh.t(key), what, file: file, line: line)
        XCTAssertNotEqual(zh.t(key), en.t(key), "\(what) has no Chinese", file: file, line: line)
    }

    /// Every fixed sentence on the card, one key each, in English and in Simplified Chinese.
    func testEveryFixedSentenceIsOneCatalogKeyInBothLanguages() throws {
        let web = try webSource()
        swiftCardSource = try swiftSource()

        // The sentences the web card draws too: both ends name the key.
        assertKey(web, "projects.projectFromOrbit", \.provenance, "the card's `provenance`")
        assertKey(web, "projects.projectFromOrbitTitle", \.provenanceTitle, "the card's `provenanceTitle`")
        assertKey(web, "projects.projectActionAskAgain", \.askCoordinatorAgain, "the card's `askCoordinatorAgain`")
        assertKey(web, "projects.projectActionResume", \.resume, "the card's `resume`")
        assertKey(web, "projects.projectNotResumed", \.notResumed, "the card's `notResumed`")
        assertKey(web, "common.showLess", \.showLess, "the card's `showLess`")
        assertKey(web, "projects.projectFactLanding", \.landingFactLabel, "the card's `landingFactLabel`")
        assertKey(web, "projects.projectFactRunner", \.runnerFactLabel, "the card's `runnerFactLabel`")
        assertKey(web, "projects.projectFactStep", \.stepFactLabel, "the card's `stepFactLabel`")
        assertKey(web, "projects.projectLeaseTheRunner", \.theRunnerWord, "the card's `theRunnerWord`")
        assertKey(web, "projects.projectFactTask", \.taskLabel, "the card's `taskLabel`")
        assertKey(web, "projects.projectFactInto", \.intoLabel, "the card's `intoLabel`")
        assertKey(web, "projects.projectFactFiles", \.filesLabel, "the card's `filesLabel`")
        assertKey(web, "projects.projectFactAfterFix", \.afterAFixLabel, "the card's `afterAFixLabel`")
        assertKey(web, "projects.projectFactCheck", \.checkLabel, "the card's `checkLabel`")
        assertKey(web, "projects.projectFactBranch", \.branchLabel, "the card's `branchLabel`")
        assertKey(web, "projects.projectFactHow", \.howLabel, "the card's `howLabel`")
        assertKey(web, "projects.projectFactRetries", \.retriesLabel, "the card's `retriesLabel`")
        assertKey(web, "projects.projectFactError", \.errorLabel, "the card's `errorLabel`")
        assertKey(web, "projects.projectFactNothingLanded", \.nothingLandedWord, "the card's `nothingLandedWord`")
        assertKey(web, "projects.projectFactAfterFixBody", \.afterAFix, "the card's `afterAFix`")
        assertKey(web, "projects.projectBranchUnchanged", \.branchUnchanged, "the card's `branchUnchanged`")
        assertKey(web, "projects.projectActionOpenTaskSession", \.openTaskSession, "the card's `openTaskSession`")
        assertKey(web, "projects.projectActionAbandon", \.abandon, "the card's `abandon`")
        assertKey(web, "projects.projectActionAccept", \.accept, "the card's `accept`")
        assertKey(web, "projects.projectActionObserve", \.observeAgain, "the card's `observeAgain`")
        assertKey(web, "common.retry", \.retry, "the card's `retry`")
        assertKey(web, "projects.projectActionRerunCheck", \.rerunCheck, "the card's `rerunCheck`")
        assertKey(web, "projects.projectWhyAbandonMayHavePushed", \.abandonMayHavePushed, "the card's `abandonMayHavePushed`")
        assertKey(web, "projects.projectAbandonFailed", \.abandonFailed, "the card's `abandonFailed`")
        assertKey(web, "projects.projectWhyPromotionRetry", \.promotionRetryConsequence, "the card's `promotionRetryConsequence`")
        assertKey(web, "projects.projectWhyTaskRunAgain", \.taskRunAgainConsequence, "the card's `taskRunAgainConsequence`")
        assertKey(web, "projects.projectWhyMarkHandled", \.markHandledConsequence, "the card's `markHandledConsequence`")
        assertKey(web, "projects.projectMarkHandled", \.markHandled, "the card's `markHandled`")
        assertKey(web, "projects.projectMarkHandledTitle", \.markHandledTitle, "the card's `markHandledTitle`")
        assertKey(web, "projects.projectMarkHandledBody", \.markHandledBody, "the card's `markHandledBody`")
        assertKey(web, "projects.projectWhyNoLongerOpen", \.markHandledReason, "the card's `markHandledReason`")
        assertKey(web, "projects.projectItemNotClosed", \.notMarkedHandled, "the card's `notMarkedHandled`")
        assertKey(web, "projects.projectCheckNotRerun", \.notRerunCheck, "the card's `notRerunCheck`")
        assertKey(web, "projects.projectIntegrationNotRetried", \.notRetriedLanding, "the card's `notRetriedLanding`")
        assertKey(web, "projects.projectTaskNotRunAgain", \.notRunAgain, "the card's `notRunAgain`")
        assertKey(web, "projects.projectAcceptFailed", \.notAccepted, "the card's `notAccepted`")
        assertKey(web, "projects.projectObserveTitle", \.observeTitle, "the card's `observeTitle`")
        assertKey(web, "projects.projectObserveBody", \.observeBody, "the card's `observeBody`")
        assertKey(web, "projects.projectObserveReason", \.observeReason, "the card's `observeReason`")
        assertKey(web, "projects.projectObserveFailed", \.notObserved, "the card's `notObserved`")
        assertKey(web, "projects.projectTagHandling", \.handlingLabel, "the card's `handlingLabel`")
        assertKey(web, "projects.projectFactReason", \.reasonLabel, "the card's `reasonLabel`")
        assertKey(web, "projects.projectYoursUnreachable", \.escalatedUnreachableHeading, "the card's `escalatedUnreachableHeading`")
        assertKey(web, "projects.projectYoursReachable", \.escalatedReachableHeading, "the card's `escalatedReachableHeading`")
        assertKey(web, "projects.projectYoursEnded", \.coordinatorEndedHeading, "the card's `coordinatorEndedHeading`")
        assertKey(web, "projects.projectYoursHandedOver", \.handedOverHeading, "the card's `handedOverHeading`")
        assertKey(web, "projects.projectYoursNoCoordinator", \.noCoordinatorHeading, "the card's `noCoordinatorHeading`")
        assertKey(web, "projects.projectYoursNoReport", \.noReportHeading, "the card's `noReportHeading`")
        assertKey(web, "projects.projectYoursChain", \.chainLimitHeading, "the card's `chainLimitHeading`")
        assertKey(web, "projects.projectRequiredActionFallback", \.requiredActionFallback, "the card's `requiredActionFallback`")
        assertKey(web, "projects.projectTagFixing", \.fixingTag, "the card's `fixingTag`")
        assertKey(web, "projects.projectBeingFixedIn", \.beingFixedIn, "the card's `beingFixedIn`")
        assertKey(web, "projects.projectFixingNothing", \.fixingNothingForYou, "the card's `fixingNothingForYou`")
        assertKey(web, "projects.projectWhoFixes", \.whoFixesItLabel, "the card's `whoFixesItLabel`")
        assertKey(web, "projects.projectWhoCoordinator", \.whoFixesCoordinator, "the card's `whoFixesCoordinator`")
        assertKey(web, "projects.projectWhoYou", \.whoFixesYou, "the card's `whoFixesYou`")
        assertKey(web, "projects.projectFixMyself", \.fixItMyself, "the card's `fixItMyself`")
        assertKey(web, "sessions.composerNewCoordinator", \.startNewCoordinator, "the card's `startNewCoordinator`")
        assertKey(web, "projects.projectSetUpCoordinator", \.setUpCoordinator, "the card's `setUpCoordinator`")
        assertKey(web, "projects.projectChatFirst", \.chatFirstLink, "the card's `chatFirstLink`")
        assertKey(web, "projects.projectAskAgainOnceBack", \.askAgainOnceBack, "the card's `askAgainOnceBack`")
        assertKey(web, "projects.projectWhoRunnerDown", \.runnerDownSentence, "the card's `runnerDownSentence`")
        assertKey(web, "projects.projectWhoEnded", \.coordinatorEndedSentence, "the card's `coordinatorEndedSentence`")
        assertKey(web, "projects.projectWhoNone", \.noCoordinatorSentence, "the card's `noCoordinatorSentence`")
        assertKey(web, "projects.projectWhoHandedOver", \.handedOverSentence, "the card's `handedOverSentence`")
        assertKey(web, "projects.projectHandoverCaption", \.handoverNoteCaption, "the card's `handoverNoteCaption`")
        assertKey(web, "projects.projectClosesByItself", \.closesByItselfLine, "the card's `closesByItselfLine`")
        assertKey(web, "projects.projectAlreadySettled", \.alreadySettled, "the card's `alreadySettled`")
        assertKey(web, "projects.projectMarkHandledSettled", \.markHandledSettledConsequence, "the card's `markHandledSettledConsequence`")
        assertKey(web, "projects.projectDetailsLabel", \.detailsLabel, "the card's `detailsLabel`")
        assertKey(web, "projects.projectCameToYouLabel", \.cameToYouLabel, "the card's `cameToYouLabel`")
        assertKey(web, "projects.projectFixMyselfConflict", \.fixItMyselfConflict, "the card's `fixItMyselfConflict`")
        assertKey(web, "projects.projectFixMyselfCheck", \.fixItMyselfCheck, "the card's `fixItMyselfCheck`")
        assertKey(web, "projects.projectFixMyselfDefault", \.fixItMyselfDefault, "the card's `fixItMyselfDefault`")
        assertKey(web, "projects.projectAWhile", \.aWhile, "the card's `aWhile`")

        // Native-only words (the receipts, the kind headers the banner shares, the two
        // fallbacks): no web counterpart to name, so only this end and both languages.
        assertKey(nil, "sessions.lineEscalated", \.escalatedTitle, "the card's `escalatedTitle`")
        assertKey(nil, "sessions.linePaused", \.pauseTitle, "the card's `pauseTitle`")
        assertKey(nil, "sessions.lineLandedUnconfirmed", \.landedTitle, "the card's `landedTitle`")
        assertKey(nil, "sessions.composerReplyCoordinator", \.chatPlaceholder, "the card's `chatPlaceholder`")
        assertKey(nil, "projects.projectExceptionGone", \.gone, "the card's `gone`")
        assertKey(nil, "projects.projectExceptionUnreadable", \.unreadable, "the card's `unreadable`")
        assertKey(nil, "projects.projectExceptionReturned", \.returned, "the card's `returned`")
        assertKey(nil, "sessions.projectResumedTitle", \.resumed, "the card's `resumed`")
        assertKey(nil, "projects.projectExceptionNotReturned", \.notReturned, "the card's `notReturned`")
        assertKey(nil, "projects.projectActionOpenLanding", \.openLanding, "the card's `openLanding`")
        assertKey(nil, "projects.projectExceptionMarkedHandled", \.handled, "the card's `handled`")
        assertKey(nil, "projects.taskEvidenceAccepted", \.accepted, "the card's `accepted`")
        assertKey(nil, "common.unknown", \.unknown, "the card's `unknown`")
    }

    /// The sentences the card COMPOSES — a count, a span, a branch name, a workspace's name put
    /// into a catalog template. English is pinned next door; what this adds is that each one is
    /// still ONE template rather than Swift interpolation around translated fragments, which is the
    /// shape that reads as English-with-Chinese-words in the other language.
    func testTheComposedSentencesAreTheCatalogsTemplatesInBothLanguages() throws {
        typealias P = OrbitL10n.Projects
        let zh = OrbitL10n(.zhHans)
        let en = OrbitL10n(.en)

        // The footer: the owner, the wait, and when the clock handed it over.
        XCTAssertEqual(ExceptionCards.ownerLine(row(), now: now, l10n: zh),
                       zh.t(P.projectOwnerYouCameAt,
                            ["waited": .text(zh.t(P.projectWaited, ["span": .text(zh.spanWords("1d 16h"))])),
                             "span": .text(zh.spanWords("2h"))]),
                       "the footer is one template, the wait and the hand-over span inside it")
        XCTAssertEqual(ExceptionCards.ownerLine(row { $0.escalatedAt = nil }, now: now, l10n: zh),
                       zh.t(P.projectOwnerYou,
                            ["waited": .text(zh.t(P.projectWaited, ["span": .text(zh.spanWords("1d 16h"))]))]),
                       "and an item no clock moved says the wait alone, in the other template")
        // The card's one clock, and the Details row saying how long the coordinator had it.
        XCTAssertEqual(ExceptionCards.whoFixesClock(row(), now: now, l10n: zh),
                       zh.t(P.projectWaited, ["span": .text(zh.spanWords("1d 16h"))]))
        XCTAssertEqual(ExceptionCards.cameToYouLine(row(), l10n: zh),
                       zh.t(P.projectCameToYou, ["span": .text(zh.spanWords("2h"))]))
        XCTAssertNil(ExceptionCards.cameToYouLine(row { $0.escalatedAt = nil }, l10n: zh),
                     "and nothing at all for an item no clock moved")
        XCTAssertEqual(ExceptionCards.waited(row(), now: now, l10n: zh), zh.spanWords("1d 16h"))
        XCTAssertEqual(ExceptionCards.waitedBeforeEscalation(row { $0.escalatedAt = nil }, l10n: zh),
                       zh.t(P.projectAWhile), "the fallback for a clock that could not be read")

        // Why an attempt failed, and where its chain stands.
        let failure = OpenItemFacts.Failure(how: "RUN_FAILED", exitCode: 2, expectedExitCode: 0,
                                            attempt: 2, limit: 3)
        XCTAssertEqual(ExceptionCards.howFailed(failure, l10n: zh),
                       zh.t(P.projectFailedExit, ["how": .text(zh.t(P.projectFailedTurn)),
                                                  "code": .text("2"), "expected": .text("0")]),
                       "the exit clause wraps the reason, and both are catalog sentences")
        XCTAssertEqual(ExceptionCards.chainStanding(failure, l10n: zh),
                       zh.t(P.projectChainStraightToOwner,
                            ["attempt": .text("2"), "limit": .text("3"),
                             "nth": .text(zh.t(P.projectOrdinalRd, ["n": .text("3")]))]))
        XCTAssertEqual(ExceptionCards.chainStanding(
                           OpenItemFacts.Failure(how: "RUN_FAILED", attempt: 3, limit: 3), l10n: zh),
                       zh.t(P.projectChainOwners, ["attempt": .text("3"), "limit": .text("3")]))
        XCTAssertEqual(ExceptionCards.ordinal(11, l10n: zh), zh.t(P.projectOrdinalTh, ["n": .text("11")]))

        // How a check ended, and how long it ran.
        let check = IntegrationCheckResult(name: "LANDING_CHECK", command: "npm test",
                                           exitCode: 1, durationMs: 48_000)
        XCTAssertEqual(ExceptionCards.checkVerdict(check, l10n: zh),
                       zh.t(P.projectCheckExit, ["code": .text("1")]))
        XCTAssertEqual(ExceptionCards.checkVerdict(
                           IntegrationCheckResult(name: "C", command: "x", exitCode: nil, timedOut: true),
                           l10n: zh),
                       zh.t(P.projectCheckTimedOut))
        XCTAssertEqual(ExceptionCards.checkAfter(check, l10n: zh),
                       zh.t(P.projectFactAfter, ["span": .text(zh.spanWords("48s"))]))

        // What is handling it: a rerun, and an observation, which is no rerun and says so.
        let rerun = OpenItemHandling(reason: "again please", startedAt: "2026-09-21T11:58:00Z",
                                     jobKind: "LAND_TASK", generation: 4, state: "RUNNING")
        XCTAssertEqual(ExceptionCards.handlingLine(row(), rerun, now: now, main: "main", l10n: zh),
                       zh.t(P.projectHandlingRunning,
                            ["rerun": .text(zh.t(P.projectRerunLanding)), "generation": .text("4"),
                             "ago": .text(zh.agoWords("2m ago"))]))
        let observing = OpenItemHandling(reason: "look again", startedAt: "2026-09-21T11:58:00Z",
                                         jobKind: "OBSERVE_LANDING", generation: 1, state: "QUEUED")
        XCTAssertEqual(ExceptionCards.handlingLine(row(), observing, now: now, main: "main", l10n: zh),
                       zh.t(P.projectHandlingObservingQueued,
                            ["line": .text(zh.t(P.projectObserving, ["branch": .text("main")])),
                             "ago": .text(zh.agoWords("2m ago"))]))

        // The coordinator row: the one repair its workspace has, and the sentence above it.
        XCTAssertEqual(ExceptionCards.coordinatorFixLabel(.workspaceDisabled, workspace: "ws-1", l10n: zh),
                       zh.t(P.projectFixEnable, ["workspace": .text("ws-1")]))
        XCTAssertNil(ExceptionCards.coordinatorFixLabel(.runnerDown, workspace: "ws-1", l10n: zh),
                     "a cause that is not a workspace has no repair")
        let named = CoordinatorReading(cause: .workspaceTrashed, workspaceName: "ws-1")
        XCTAssertEqual(ExceptionCards.coordinatorRowSentence(row(), named, l10n: zh),
                       zh.t(P.projectWhoTrashed, ["workspace": .text("ws-1")]))
        XCTAssertEqual(ExceptionCards.coordinatorRowSentence(
                           row(), CoordinatorReading(cause: .workspaceTrashed), l10n: zh),
                       zh.t(P.projectWhoTrashedUnnamed),
                       "and the unnamed template where the read gave no name — never a blank in the sentence")
        XCTAssertEqual(ExceptionCards.coordinatorRowSentence(
                           row(), CoordinatorReading(cause: .escalated), l10n: zh),
                       zh.t(P.projectWhoEscalated, ["span": .text(zh.spanWords("2h"))]))
        XCTAssertEqual(ExceptionCards.askAgainFreshClock(7_200, l10n: zh),
                       zh.t(P.projectAskAgainClock, ["span": .text(zh.spanWords("2h"))]))

        // The tasks already fixing it, and the composer's bar.
        XCTAssertEqual(ExceptionCards.handledByLine(
                           row { $0.handledBy = [OpenItemFixTask(taskId: "t", title: "Fix it", state: "RUNNING")] },
                           l10n: zh),
                       zh.t(P.projectCoordinatorFixing, ["title": .text("Fix it")]))
        XCTAssertEqual(ExceptionCards.chatBanner(row(), isPause: true, l10n: zh),
                       zh.t(OrbitL10n.Sessions.composerReplyAboutPause, ["title": .text(row().title)]))
        XCTAssertEqual(ExceptionCards.chatBanner(row(), isPause: false, l10n: zh),
                       zh.t(OrbitL10n.Sessions.composerReplyAboutException, ["title": .text(row().title)]))

        // A door's label and its line of consequence, which are two key tables.
        XCTAssertEqual(ExceptionCards.actionLabel(row(), .cancelTask, l10n: zh),
                       zh.t(P.projectActionCancelTask))
        XCTAssertEqual(ExceptionCards.actionConsequence(row(), .cancelTask, l10n: zh),
                       zh.t(P.projectWhyCancelTask))
        XCTAssertEqual(ExceptionCards.actionConsequence(row(), .abandon, l10n: zh),
                       zh.t(P.projectWhyAbandonMayHavePushed),
                       "J12's softer sentence for a claim Orbit cannot prove never pushed")

        // The subline, and the folded Details summary with nothing to count.
        XCTAssertEqual(ExceptionCards.whoFixesSubline(row { $0.kind = .integrationConflict },
                                                      projectName: nil, l10n: zh),
                       zh.t(P.projectBlockerMergeConflict))
        XCTAssertEqual(ExceptionCards.detailsSummary(row(), landing: false, l10n: zh),
                       zh.t(P.projectDetailsLabel), "no files and no landing: the word alone")

        // And English is still byte-identical through every one of those templates.
        XCTAssertEqual(ExceptionCards.ownerLine(row(), now: now, l10n: en),
                       "Owner: you · waiting 1d 16h · came to the owner at 2h")
        XCTAssertEqual(ExceptionCards.howFailed(failure, l10n: en), "a turn of the run failed 2 (expected 0)")
        XCTAssertEqual(ExceptionCards.handlingLine(row(), rerun, now: now, main: "main", l10n: en),
                       "the rerun of the landing — generation 4 is running · asked 2m ago")
        XCTAssertEqual(ExceptionCards.coordinatorRowSentence(row(), named, l10n: en),
                       "Its workspace ws-1 is in Trash, so it can’t take messages.")
        XCTAssertEqual(ExceptionCards.detailsSummary(row(), landing: false, l10n: en), "Details")
    }

}

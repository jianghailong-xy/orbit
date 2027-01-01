import Foundation
import XCTest
@testable import OrbitKit
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(type, from: Data(json.utf8))
}

private let at = "2026-11-26T10:00:00.000Z"

/// The assistant's answers, from a server of this version and from a newer one.
final class HelpAskDecodingTests: XCTestCase {
    private func card(_ json: String) throws -> GuideCard { try decode(GuideCard.self, json) }

    func testEveryCardKindIsRead() throws {
        let offer = try card("""
        {"kind":"check-machine","offer":{"machineId":"r1","machine":"build-box","unavailable":null,"items":[
          {"name":"runner-log","label":"Runner log","note":"The last 200 lines","selected":true},
          {"name":"engine","engine":"claude","label":"Claude Code","note":"Version and sign-in","selected":false}]}}
        """)
        guard case .checkMachine(let machine) = offer else { return XCTFail("\(offer)") }
        XCTAssertEqual(machine.machine, "build-box")
        XCTAssertNil(machine.unavailable)
        XCTAssertEqual(machine.items.map(\.probe), [GuideProbeItem(name: "runner-log"), GuideProbeItem(name: "engine", engine: "claude")])
        XCTAssertEqual(machine.items.map(\.selected), [true, false])

        XCTAssertEqual(try card(#"{"kind":"copy-command","title":"Sign in","command":"claude login","note":"Run it there."}"#),
                       .copyCommand(title: "Sign in", command: "claude login", note: "Run it there."))
        XCTAssertEqual(try card(#"{"kind":"send-feedback","feedbackId":"f1","feedback":"bug","title":"T","report":"R"}"#),
                       .sendFeedback(feedbackId: "f1"))
        XCTAssertEqual(try card(#"{"kind":"change-setting","actionId":"a1"}"#), .action(actionId: "a1"))
        XCTAssertEqual(try card(#"{"kind":"resend-message","actionId":"a2"}"#), .action(actionId: "a2"))
    }

    func testAnUnknownCardOrAMalformedOneKeepsTheConversation() throws {
        let read = try decode(HelpAskConversation.self, """
        {"id":"s1","title":"Q","page":null,"status":"answered","createdAt":"\(at)","messages":[
          {"role":"user","text":"Q","at":"\(at)","attachmentIds":["i1"]},
          {"role":"assistant","text":"A","at":"\(at)","card":{"kind":"book-a-flight","actionId":"a9"}},
          {"role":"user","text":"Q2","at":"\(at)"},
          {"role":"assistant","text":"A2","at":"\(at)","card":{"kind":"check-machine","offer":7}}],
         "checks":[{"id":"c1","state":"melted"},{"nothing":true}],
         "actions":[{"id":"a9","kind":"book-a-flight","state":"pending","title":"Book","reason":""}],
         "feedback":[{"id":"f1","state":"lost"}]}
        """)
        XCTAssertEqual(read.messages.map(\.text), ["Q", "A", "Q2", "A2"])
        XCTAssertEqual(read.messages[0].attachmentIds, ["i1"])
        XCTAssertEqual(read.messages[1].card, .unknown(kind: "book-a-flight"))
        XCTAssertEqual(read.messages[3].card, .unknown(kind: "check-machine"))
        XCTAssertEqual(read.checks.map(\.id), ["c1"])
        XCTAssertNil(read.checks[0].state)
        XCTAssertNil(read.feedback[0].state)
        // A change this build cannot show is never offered for approval.
        XCTAssertFalse(read.actions[0].canDecide)
        XCTAssertNil(HelpAskLogic.action(under: HelpAskLogic.exchanges(read.messages)[0], in: read.actions))
    }

    func testAConversationWithOnlyAnIdOpens() throws {
        let read = try decode(HelpAskConversation.self, #"{"id":"s1","status":"thinking"}"#)
        XCTAssertNil(read.status)
        XCTAssertEqual(read.messages, [])
        XCTAssertNil(HelpAskLogic.pollInterval(read))
    }

    func testTheCardsStandingsAreRead() throws {
        let read = try decode(HelpAskConversation.self, """
        {"id":"s1","title":"Q","page":{"route":"/settings/machines","label":"Settings → Machines","errors":["runner.offline"]},
         "failure":{"objectKind":"session","objectId":"s9","failureKind":null},
         "status":"working","draft":"It is","messages":[],"createdAt":"\(at)",
         "checks":[{"id":"c1","machineId":"r1","machine":"build-box","state":"collected","askedAt":"\(at)","collectedAt":"\(at)",
           "results":[{"name":"runner-log","label":"Runner log","lines":["one","two"]},
                      {"name":"engine","engine":"claude","label":"Claude Code","facts":{"signedIn":false,"version":"2.1","checkedAt":null,"exit":3}},
                      {"name":"workspace","workspaceId":"w1","label":"orbit","refused":"Not on this machine"}]}],
         "actions":[{"id":"a1","kind":"change-setting","state":"pending","title":"Change a setting","reason":"More room",
                     "setting":{"key":"modelRouting","title":"Model routing","path":null,"link":null,"from":false,"to":true},"decidedAt":null},
                    {"id":"a2","kind":"resend-message","state":"approved","title":"Re-send","reason":"",
                     "resend":{"sessionId":"s2","sessionTitle":"Fix login","text":"go on"},"decidedAt":"\(at)"}],
         "feedback":[{"id":"f1","state":"sent","feedback":"bug","title":"T","report":"R","attachmentIds":["i1"],"receivable":true,
                      "sentAt":"\(at)","status":"planned","updates":[
                        {"id":"u1","note":"Soon","status":"planned","by":"Alex Li","agent":true,"at":"\(at)","read":false}]}]}
        """)
        XCTAssertEqual(read.page?.errors, ["runner.offline"])
        XCTAssertEqual(read.failure?.objectId, "s9")
        XCTAssertNil(read.failure?.failureKind)
        XCTAssertEqual(read.draft, "It is")
        XCTAssertEqual(read.checks[0].results[0].lines, ["one", "two"])
        XCTAssertEqual(HelpAskLogic.factLines(read.checks[0].results[1].facts),
                       ["exit: 3", "version: 2.1", "signed in: no", "checked at: unknown"])
        XCTAssertEqual(read.checks[0].results[2].refused, "Not on this machine")
        XCTAssertEqual(read.actions[0].setting?.to, .bool(true))
        XCTAssertTrue(read.actions[0].canDecide)
        XCTAssertEqual(read.actions[1].resend?.sessionTitle, "Fix login")
        XCTAssertFalse(read.actions[1].canDecide)
        XCTAssertEqual(read.feedback[0].status, .planned)
        XCTAssertEqual(read.feedback[0].updates[0].by, "Alex Li")
    }

    func testTheListStuckAndUnreadAreRead() throws {
        let list = try decode(HelpAskList.self, """
        {"questions":[{"id":"1","title":"A","origin":"Home","outcome":"with-admin","createdAt":"\(at)","sentTo":"Alex Li"},
                      {"id":"2","title":"B","origin":null,"outcome":"archived","createdAt":"\(at)","sentTo":null},{"title":"no id"}]}
        """)
        XCTAssertEqual(list.questions.map(\.outcome), [.withAdmin, nil])
        XCTAssertEqual(list.questions[0].sentTo, "Alex Li")
        let stuck = try decode(HelpAskStuck.self, #"{"admin":{"name":"Alex Li"},"sentToAdmin":null}"#)
        XCTAssertEqual(stuck, HelpAskStuck(admin: .init(name: "Alex Li"), sentToAdmin: nil))
        let unread = try decode(FeedbackUnreadList.self, """
        {"reports":[{"askId":"1","feedbackId":"f1","title":"T","count":2,"status":"resolved","note":"Done"},
                    {"askId":"2","feedbackId":"f2","title":"T","count":1,"status":null,"note":null}]}
        """)
        XCTAssertEqual(HelpAskLogic.unreadCount(unread.reports), 3)
    }

    func testOnlyAServerThatSaysSoHasTheAssistant() throws {
        for (json, expected) in [
            (#"{"helpAsk":{"enabled":true}}"#, true),
            (#"{"helpAsk":{"enabled":false}}"#, false),
            (#"{"managedRunners":{"enabled":true,"contractVersion":1}}"#, false),
            (#"{"helpAsk":"yes"}"#, false),
            (#"{"helpAsk":{}}"#, false),
        ] {
            XCTAssertEqual(HelpAskLogic.available(try decode(ServerCapabilities.self, json)), expected, json)
        }
        XCTAssertFalse(HelpAskLogic.available(nil))
    }
}

/// How an answer reads, on the cases the web's lib/help/helpAsk.test.ts reads from the same file.
final class HelpAskLogicTests: XCTestCase {
    private struct Cases: Decodable {
        struct Source: Decodable { let n: Int; let title: String; let path: String; let slug: String }
        struct Button: Decodable { let label: String; let href: String }
        struct Answer: Decodable { let name: String; let text: String; let body: String; let sources: [Source]; let buttons: [Button] }
        struct Link: Decodable { let href: String; let path: String }
        struct Draft: Decodable { let name: String; let text: String; let body: String }
        struct Streamed: Decodable { let text: String; let body: String }
        struct Exchange: Decodable {
            let question: String; let images: [String]; let index: Int; let at: String; let answer: String
            let error: String?; let card: GuideCard?
        }
        struct Exchanges: Decodable { let messages: [HelpAskMessage]; let exchanges: [Exchange] }
        struct Suggestion: Decodable {
            let name: String; let errors: [String]; let articles: [HelpArticleMeta]; let pageArticles: [HelpArticleMeta]
            let offlineMachine: String?; let questions: [String]
        }
        let answers: [Answer]
        let links: [Link]
        let drafts: [Draft]
        let streamed: Streamed
        let exchanges: Exchanges
        let suggestions: [Suggestion]
    }

    private static func cases() throws -> Cases {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let file = root.appendingPathComponent("src/shared/src/help-ask-answer.fixture.json")
        return try JSONDecoder().decode(Cases.self, from: Data(contentsOf: file))
    }

    func testAnswersReadAsOnTheWeb() throws {
        let answers = try Self.cases().answers
        XCTAssertFalse(answers.isEmpty)
        for entry in answers {
            XCTAssertEqual(HelpAskLogic.parseAnswer(entry.text), ParsedAnswer(
                body: entry.body,
                sources: entry.sources.map { AskSource(n: $0.n, title: $0.title, path: $0.path, slug: $0.slug) },
                buttons: entry.buttons.map { AskLinkButton(label: $0.label, href: $0.href) }), entry.name)
        }
    }

    func testDraftsReadAsOnTheWeb() throws {
        let cases = try Self.cases()
        XCTAssertFalse(cases.drafts.isEmpty)
        for entry in cases.drafts { XCTAssertEqual(HelpAskLogic.parseDraft(entry.text).body, entry.body, entry.name) }

        var before = ""
        for end in 1...cases.streamed.text.count {
            let draft = HelpAskLogic.parseDraft(String(cases.streamed.text.prefix(end)))
            let words = draft.body.replacingOccurrences(of: "[1](cite:1)", with: "")
            for half in ["[", "]", "orbit:", "Sources", "machine-offline"] {
                XCTAssertFalse(words.contains(half), "\(half) in \(draft.body)")
            }
            XCTAssertTrue(draft.sources.isEmpty && draft.buttons.isEmpty)
            XCTAssertTrue(before.isEmpty || draft.body.hasPrefix(before.trimmingCharacters(in: .whitespacesAndNewlines)),
                          "\(before) → \(draft.body)")
            before = draft.body
        }
        XCTAssertEqual(before, cases.streamed.body)
    }

    func testMessagesMakeTheExchangesTheWebMakes() throws {
        let cases = try Self.cases().exchanges
        let made = HelpAskLogic.exchanges(cases.messages)
        XCTAssertEqual(made.count, cases.exchanges.count)
        for (exchange, expected) in zip(made, cases.exchanges) {
            XCTAssertEqual(exchange, AskExchange(question: expected.question, images: expected.images, index: expected.index,
                                                 at: expected.at, answer: expected.answer, error: expected.error, card: expected.card))
        }
        XCTAssertEqual(HelpAskLogic.answerID(askID: "s1", exchange: made[1]), "s1:2")
    }

    func testAMessageOfAnUnknownRoleIsNotAnAnswerButKeepsItsPlace() {
        let made = HelpAskLogic.exchanges([
            HelpAskMessage(role: .assistant, text: "before any question", at: at),
            HelpAskMessage(role: .user, text: "Q", at: at), HelpAskMessage(role: nil, text: "note", at: at),
            HelpAskMessage(role: .user, text: "Q2", at: at),
        ])
        XCTAssertEqual(made.map(\.index), [1, 3])
        XCTAssertEqual(made.map(\.answer), ["", ""])
    }

    func testSuggestionsAreTheWebs() throws {
        let suggestions = try Self.cases().suggestions
        XCTAssertFalse(suggestions.isEmpty)
        for entry in suggestions {
            XCTAssertEqual(HelpAskLogic.suggestedQuestions(errors: entry.errors, articles: entry.articles, pageArticles: entry.pageArticles,
                                                           offlineMachine: entry.offlineMachine, l10n: OrbitL10n(.en)), entry.questions, entry.name)
        }
        XCTAssertEqual(HelpAskLogic.suggestedQuestions(offlineMachine: "build-box", l10n: OrbitL10n(.zhHans)).count, 3)
        XCTAssertNil(HelpAskLogic.question(forTitle: "A machine shows Offline", l10n: OrbitL10n(.en)))
    }

    func testEachCardIsUnderTheExchangeItBelongsTo() throws {
        let read = try decode(HelpAskConversation.self, """
        {"id":"s1","status":"answered","messages":[
          {"role":"user","text":"1","at":"2026-01-01T00:00:01.000Z"},
          {"role":"assistant","text":"a","at":"2026-01-01T00:00:02.000Z","card":{"kind":"change-setting","actionId":"a1"}},
          {"role":"user","text":"2","at":"2026-01-01T00:00:10.000Z"},
          {"role":"assistant","text":"b","at":"2026-01-01T00:00:12.000Z","card":{"kind":"send-feedback","feedbackId":"f1"}},
          {"role":"user","text":"3","at":"2026-01-01T00:00:20.000Z"},
          {"role":"assistant","text":"c","at":"2026-01-01T00:00:22.000Z","card":{"kind":"check-machine","offer":{"machineId":"r1","machine":"m","items":[]}}}],
         "actions":[{"id":"a0"},{"id":"a1"}],"feedback":[{"id":"f1"}],
         "checks":[{"id":"c1","state":"sent","askedAt":"2026-01-01T00:00:05.000Z"},
                   {"id":"c2","state":"collecting","askedAt":"2026-01-01T00:00:10.000Z"},
                   {"id":"c3","state":"discarded","askedAt":"2026-01-01T00:00:25.000Z"}]}
        """)
        let made = HelpAskLogic.exchanges(read.messages)
        XCTAssertEqual(made.map { HelpAskLogic.action(under: $0, in: read.actions)?.id }, ["a1", nil, nil])
        XCTAssertEqual(made.map { HelpAskLogic.feedback(under: $0, in: read.feedback)?.id }, [nil, "f1", nil])
        XCTAssertEqual(made.indices.map { HelpAskLogic.checks(under: $0, of: made, in: read.checks).map(\.id) }, [["c1"], ["c2"], []])
        XCTAssertEqual(made.indices.map { HelpAskLogic.checkOffer(under: $0, of: made, in: read)?.machineId }, [nil, nil, "r1"])
    }

    /// The web's rule: an admin's entry the person has not read is an update, and their own reply never is, as its `read`
    /// says whether an admin has read it.
    func testThePersonsOwnReplyIsNeverAnUnreadUpdateAndAnAdminsIs() throws {
        let card = try decode(GuideFeedbackCard.self, """
        {"id":"f1","state":"sent","updates":[{"id":"1","note":"Fixed.","sender":false,"read":false},{"id":"2","note":"Mine.","sender":true,"read":false},
          {"id":"3","note":"Seen.","sender":false,"read":true},{"id":"4","note":"Mine too.","sender":true,"read":true},{"id":"5","note":"An older server's.","read":false}]}
        """)
        XCTAssertEqual(card.updates.map(\.unread), [true, false, false, false, true])
        let mine = try decode(GuideFeedbackCard.self, #"{"id":"f1","state":"sent","updates":[{"id":"1","sender":false,"read":true},{"id":"2","sender":true,"read":false}]}"#)
        XCTAssertNil(HelpAskLogic.updateToSee(on: mine))
    }

    /// Web: "shows the unread updates oldest first…" and "shows only the newest once all are read, with the reply it answers".
    func testASentReportsDiscussionRunsOldestFirstWithTheEarlierPartFolded() throws {
        /// `a` an admin's entry, `m` the person's own; in capitals, not read by the other side.
        func card(_ entries: String) throws -> GuideFeedbackCard {
            let updates = entries.enumerated().map { #"{"id":"\#($0 + 1)","sender":\#($1.lowercased() == "m"),"read":\#($1.isLowercase)}"# }
            return try decode(GuideFeedbackCard.self, #"{"id":"f1","state":"sent","updates":[\#(updates.joined(separator: ","))]}"#)
        }
        func shown(_ entries: String, fresh: Set<String> = [], all: Bool = false) throws -> String {
            let updates = HelpAskLogic.updates(of: try card(entries), fresh: fresh, all: all)
            return updates.shown.map(\.id).joined(separator: " ") + " +\(updates.earlier)"
        }
        XCTAssertEqual(try shown("aaAA"), "3 4 +2")
        XCTAssertEqual(HelpAskLogic.updateToSee(on: try card("aaAA"))?.id, "4", "the newest unread one stands lowest")
        XCTAssertEqual(try shown("aaAA", all: true), "1 2 3 4 +0")
        XCTAssertEqual(try shown("aaaa", fresh: ["3", "4"]), "3 4 +2", "read while on screen, they stay")
        XCTAssertEqual(try shown("aaaa"), "4 +3")
        XCTAssertEqual(try shown("aMa"), "2 3 +1", "with the reply it answers")
        XCTAssertEqual(try shown("aaM"), "2 3 +1", "the person's own reply, with what it answers")
        XCTAssertEqual(try shown("amA"), "2 3 +1")
        XCTAssertEqual(try shown("AMa"), "1 2 3 +0", "from the first unread one on")
        XCTAssertEqual(try shown("m"), "1 +0")
        XCTAssertNil(HelpAskLogic.updateToSee(on: try card("aaM")))
        XCTAssertEqual(try shown(""), " +0")
    }

    func testADraftedReplyIsReadAndFolds() throws {
        let read = try decode(HelpAskConversation.self, """
        {"id":"s1","status":"answered","messages":[
          {"role":"user","text":"1","at":"\(at)"},{"role":"assistant","text":"a","at":"\(at)","card":{"kind":"reply-feedback","replyId":"p1","feedbackId":null,"note":"N"}},
          {"role":"user","text":"2","at":"\(at)"},{"role":"assistant","text":"b","at":"\(at)","card":{"kind":"reply-feedback","replyId":"p2","feedbackId":"f1","note":"N"}},
          {"role":"user","text":"3","at":"\(at)"},{"role":"assistant","text":"c","at":"\(at)","card":{"kind":"reply-feedback"}}],
         "replies":[
          {"id":"p1","state":"offered","note":"N","report":null,"choices":[{"askId":"s1","feedbackId":"f1","title":"T","status":"planned"},{"feedbackId":"no ask"}],"sentAt":null},
          {"id":"p2","state":"sent","note":"N2","report":{"askId":"s2","feedbackId":"f1","title":"T","status":"resolved"},"choices":[],"sentAt":"\(at)"}]}
        """)
        let made = HelpAskLogic.exchanges(read.messages)
        XCTAssertEqual(made.map { HelpAskLogic.reply(under: $0, in: read.replies)?.id }, ["p1", "p2", nil])
        XCTAssertEqual(made[2].card, .unknown(kind: "reply-feedback"))
        XCTAssertNil(read.replies[0].report)
        XCTAssertEqual(read.replies[0].choices.map(\.feedbackId), ["f1"])
        XCTAssertEqual(read.replies[1].report?.askId, "s2")
        XCTAssertEqual(read.replies[1].report?.status, .resolved)
        XCTAssertEqual(read.replies.map { HelpAskLogic.foldsDraft($0, in: read.replies, opened: false) }, [true, false])
        XCTAssertFalse(HelpAskLogic.foldsDraft(read.replies[0], in: read.replies, opened: true))
        XCTAssertEqual(made.map { HelpAskLogic.asksVerdict(under: $0, in: read) }, [true, false, true], "not under a sent reply")
    }

    func testAReplyIsCutToWhatTheServerTakes() {
        XCTAssertEqual(HelpAskLogic.replyText("Still fails."), "Still fails.")
        XCTAssertEqual(HelpAskLogic.replyText(String(repeating: "a", count: 1_001)).utf16.count, 1_000)
        XCTAssertEqual(HelpAskLogic.replyText(String(repeating: "😀", count: 900)).utf16.count, 1_000, "counted as the server counts")
    }

    func testADraftFoldsOnceTheConversationHasALaterCard() throws {
        let cards = try decode([GuideFeedbackCard].self, #"[{"id":"f1","state":"offered"},{"id":"f2","state":"sent"},{"id":"f3","state":"offered"}]"#)
        XCTAssertEqual(cards.map { HelpAskLogic.foldsDraft($0, in: cards, opened: false) }, [true, false, false])
        XCTAssertFalse(HelpAskLogic.foldsDraft(cards[0], in: cards, opened: true))
    }

    func testReadsAgainOnlyWhileSomethingMoves() throws {
        func interval(_ json: String) throws -> TimeInterval? { HelpAskLogic.pollInterval(try decode(HelpAskConversation.self, json)) }
        XCTAssertEqual(try interval(#"{"id":"1","status":"working"}"#), 0.3)
        XCTAssertEqual(try interval(#"{"id":"1","status":"answered","checks":[{"id":"c","state":"collecting"}]}"#), 1)
        XCTAssertNil(try interval(#"{"id":"1","status":"answered","checks":[{"id":"c","state":"collected"}]}"#))
        XCTAssertNil(try interval(#"{"id":"1","status":"failed"}"#))
    }

    func testCitationsOpenTheHelpCenterOnTheServer() {
        let server = URL(string: "https://orbit.example.com"), en = OrbitL10n(.en)
        let answer = HelpAskLogic.parseAnswer("Raise it [1], or wait [2].\n\nSources:\n[1] [Limits](orbit:/help/machines/limits)")
        let limits = AskCitation(n: 1, label: "Source 1: Limits", url: URL(string: "https://orbit.example.com/help/machines/limits"))
        XCTAssertEqual(HelpAskLogic.citations(answer, server: server, l10n: en), [1: limits])
        // Its source comes last, so a citation in an answer still being written goes nowhere yet.
        XCTAssertEqual(HelpAskLogic.citations(HelpAskLogic.parseDraft("Raise it [1] and"), server: server, l10n: en),
                       [1: AskCitation(n: 1, label: "Source 1", url: nil)])
        // What the Markdown view mends before it draws leaves two in a row as they are.
        let two = HelpAskLogic.parseAnswer(
            "Do it [1][2].\n\nSources:\n[1] [A](orbit:/help/m/a)\n[2] [B](orbit:/help/m/b)")
        XCTAssertEqual(two.body, "Do it [1](cite:1) [2](cite:2).")
        XCTAssertEqual(mendCjkMarkdown(two.body), two.body)
        XCTAssertEqual(HelpAskLogic.citations(two, server: server, l10n: en).mapValues(\.label), [1: "Source 1: A", 2: "Source 2: B"])
        XCTAssertEqual(HelpAskLogic.webURL("/settings/general#top", server: server)?.absoluteString,
                       "https://orbit.example.com/settings/general#top")
    }

    func testAPagesArticlesAreThoseWhoseRoutesMatchIt() throws {
        let articles = try [("a", "/settings/machines/:id"), ("b", "/workspaces/:id/*"), ("c", "/help/**"), ("d", "/tasks")].map {
            try JSONDecoder().decode(HelpArticleMeta.self, from: Data(#"{"slug":"\#($0.0)","title":"T","routes":["\#($0.1)"]}"#.utf8))
        }
        func about(_ route: String) -> [String] { HelpAskLogic.articles(about: route, in: articles).map(\.slug) }
        XCTAssertEqual(about("/settings/machines/m1"), ["a"])
        XCTAssertEqual(about("/settings/machines"), [])
        XCTAssertEqual(about("/workspaces/w1/sessions?x=1"), ["b"])
        XCTAssertEqual(about("/workspaces/w1"), [])
        XCTAssertEqual(about("/help"), ["c"])
        XCTAssertEqual(about("/help/a/b"), ["c"])
    }

    func testAPastConversationSaysWhenOrHowItEnded() throws {
        func line(_ json: String, _ language: UiLanguage = .en) throws -> String {
            let row = try JSONDecoder().decode(HelpAskRow.self, from: Data(json.utf8))
            return HelpAskLogic.rowWhen(row, now: RelativeTime.parse("2026-12-30T15:00:00.000Z")!,
                                        timeZone: TimeZone(identifier: "UTC")!, l10n: OrbitL10n(language))
        }
        XCTAssertEqual(try line(#"{"id":"1","createdAt":"2026-12-30T13:02:00.000Z","origin":"Tasks","outcome":"answered"}"#),
                       "13:02")
        XCTAssertEqual(try line(#"{"id":"1","createdAt":"2026-11-12T13:02:00.000Z","outcome":"answered"}"#), "Nov 12")
        XCTAssertEqual(try line(#"{"id":"1","createdAt":"2026-12-30T13:02:00.000Z","outcome":"with-admin","sentTo":"Dana"}"#),
                       OrbitL10n(.en).t(OrbitL10n.Common.helpOutcomeWithAdmin))
        // An outcome this build does not know is left out.
        XCTAssertEqual(try line(#"{"id":"1","createdAt":"2025-11-12T13:02:00.000Z","outcome":"later"}"#), "Nov 12, 2025")
    }

    func testSharedLinksOpenTheirPageOnTheWeb() throws {
        let links = try Self.cases().links
        XCTAssertFalse(links.isEmpty)
        for link in links {
            let path = HelpAskLogic.resolve(link.href, account: HelpLinkAccount(admin: false, machines: [], workspaceIDs: []))
            XCTAssertEqual(path, link.path, link.href)
            // The app has no screen for it, so the press leaves for the browser (`AppModel.openAssistantLink`).
            let host = "https://orbit.example.com"
            let url = try XCTUnwrap(HelpAskLogic.webURL(link.path, server: URL(string: host))).absoluteString
            XCTAssertEqual(url, host + link.path)
            XCTAssertNil(OrbitPageLink.page(forPageURL: url, host: host), url)
            XCTAssertNil(OrbitLinkParser.target(forPageURL: url, host: host), url)
        }
    }

    func testLinksGoWhereTheWebSendsThem() {
        let account = HelpLinkAccount(admin: false, machines: [.init(id: "on", offline: false), .init(id: "off", offline: true)],
                                      workspaceIDs: ["recent", "old"])
        for (href, path) in [
            ("orbit:/settings/providers/new", "/settings/providers/new"), ("orbit:/settings/machines/:id", "/settings/machines/off"),
            ("orbit:/settings/workspaces/:id#env", "/settings/workspaces/recent#env"), ("orbit:/projects/:id", nil),
            ("orbit:/admin/sign-in", nil), ("orbit:/help/wiki/review-proposals", "/help/wiki/review-proposals"),
            ("https://example.com/settings", nil),
        ] as [(String, String?)] {
            XCTAssertEqual(HelpAskLogic.resolve(href, account: account), path, href)
        }
        let bare = HelpLinkAccount(admin: true, machines: [], workspaceIDs: [])
        XCTAssertNil(HelpAskLogic.resolve("orbit:/settings/machines/:id", account: bare))
        XCTAssertEqual(HelpAskLogic.resolve("orbit:/admin/sign-in", account: bare), "/admin/sign-in")
        XCTAssertEqual(HelpAskLogic.citation(of: "cite:2"), 2)
        XCTAssertNil(HelpAskLogic.citation(of: "https://x.test"))
    }

    func testALinkThatWouldLeaveThisServerOpensNothing() throws {
        let account = HelpLinkAccount(admin: false, machines: [.init(id: "m", offline: false)], workspaceIDs: ["w"])
        for href in ["orbit://other.example/x", "orbit:/\\other.example/x", "orbit:/\\/other.example/x", "orbit://:id",
                     "orbit://\u{301}other.example/x"] {
            XCTAssertNil(HelpAskLogic.resolve(href, account: account), href)
        }
        // An encoded slash or backslash stays part of the path.
        for href in ["orbit:/%2Fother.example/x", "orbit:/%5Cother.example/x"] {
            let path = try XCTUnwrap(HelpAskLogic.resolve(href, account: account))
            let url = HelpAskLogic.webURL(path, server: URL(string: "https://orbit.example.com"))
            XCTAssertEqual(url?.host, "orbit.example.com", href)
        }
    }
}

// MARK: - requests

private final class HelpAskURLProtocol: URLProtocol, @unchecked Sendable {
    static var handler: (@Sendable (URLRequest) -> Data)?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let data = Self.handler?(request) ?? Data()
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil,
                                                              headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

/// What reached the wire: the method, path and query, the JSON body, and the account it was sent in.
private final class HelpAskWire: @unchecked Sendable {
    struct Line { let request: String; let body: JSONValue?; let account: String? }
    private let lock = NSLock()
    private var lines: [Line] = []

    func append(_ request: URLRequest) {
        var data = request.httpBody ?? Data()
        if data.isEmpty, let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 4096)
            while case let n = stream.read(&buffer, maxLength: buffer.count), n > 0 { data.append(buffer, count: n) }
        }
        let query = request.url?.query.map { "?\($0)" } ?? ""
        lock.lock()
        defer { lock.unlock() }
        lines.append(Line(request: "\(request.httpMethod ?? "") \(request.url?.path ?? "")\(query)",
                          body: try? JSONDecoder().decode(JSONValue.self, from: data),
                          account: request.value(forHTTPHeaderField: APIClient.accountHeader)))
    }

    var last: Line? { lock.lock(); defer { lock.unlock() }; return lines.last }
}

/// Every request the assistant makes: its verb, path and body, as the web sends them.
final class HelpAskAPIClientTests: XCTestCase {
    override func tearDown() {
        HelpAskURLProtocol.handler = nil
        super.tearDown()
    }

    private func client(_ json: String, account: String? = nil) -> (APIClient, HelpAskWire) {
        let wire = HelpAskWire()
        HelpAskURLProtocol.handler = { wire.append($0); return Data(json.utf8) }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [HelpAskURLProtocol.self]
        return (APIClient(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(), account: account,
                          session: URLSession(configuration: configuration)), wire)
    }

    /// One call, and what it must put on the wire. `answer` is what the server says to it.
    private func check(_ request: String, _ body: String? = nil, answer: String = #"{"id":"s1","status":"working"}"#,
                       line: UInt = #line, _ call: (APIClient) async throws -> Void) async throws {
        let (api, wire) = client(answer)
        try await call(api)
        XCTAssertEqual(wire.last?.request, request, line: line)
        XCTAssertEqual(wire.last?.body, try body.map { try decode(JSONValue.self, $0) }, line: line)
    }

    func testEveryRequest() async throws {
        try await check("POST /api/help/ask", #"{"content":"Why?","surface":"drawer"}"#) {
            let made = try await $0.createHelpAsk(HelpAskCreateBody(content: "Why?"))
            XCTAssertEqual(made.id, "s1")
        }
        try await check("POST /api/help/ask", """
        {"content":"Why?","surface":"drawer","attachmentIds":["i1"],
         "page":{"route":"/settings/machines","label":"Settings → Machines","errors":["runner.offline"]}}
        """) {
            let page = HelpAskPage(route: "/settings/machines", label: "Settings → Machines", errors: ["runner.offline"])
            _ = try await $0.createHelpAsk(HelpAskCreateBody(content: "Why?", page: page, attachmentIds: ["i1"]))
        }
        try await check("GET /api/help/ask/conversations", answer: #"{"questions":[]}"#) { _ = try await $0.helpAskConversations() }
        try await check("GET /api/help/ask/s1") {
            let read = try await $0.helpAsk("s1")
            XCTAssertEqual(read.status, .working)
        }
        try await check("POST /api/help/ask/s1/messages", #"{"content":"More"}"#) {
            _ = try await $0.followUpHelpAsk("s1", content: "More")
        }
        try await check("POST /api/help/ask/s1/messages", #"{"content":"More","attachmentIds":["i1","i2"]}"#) {
            _ = try await $0.followUpHelpAsk("s1", content: "More", attachmentIds: ["i1", "i2"])
        }
        try await check("POST /api/help/ask/s1/actions/a1/approve") { _ = try await $0.approveGuideAction(askID: "s1", actionID: "a1") }
        try await check("POST /api/help/ask/s1/actions/a1/dismiss") { _ = try await $0.dismissGuideAction(askID: "s1", actionID: "a1") }
        try await check("POST /api/help/ask/s1/checks",
                        #"{"machineId":"r1","probes":[{"name":"runner-log"},{"name":"engine","engine":"claude"}]}"#) {
            _ = try await $0.collectGuideChecks(askID: "s1", GuideCheckCollectBody(
                machineId: "r1", probes: [GuideProbeItem(name: "runner-log"), GuideProbeItem(name: "engine", engine: "claude")]))
        }
        try await check("POST /api/help/ask/s1/checks/c1/send") { _ = try await $0.sendGuideChecks(askID: "s1", checkID: "c1") }
        try await check("POST /api/help/ask/s1/checks/c1/discard") { _ = try await $0.discardGuideChecks(askID: "s1", checkID: "c1") }
        try await check("GET /api/help/ask/s1/stuck", answer: "{}") { _ = try await $0.helpAskStuck("s1") }
        try await check("POST /api/help/ask/s1/stuck", #"{"choice":"retry"}"#, answer: "") { try await $0.recordHelpAskRetry("s1") }
        try await check("POST /api/help/ask/s1/admin", answer: #"{"taskId":"t1","adminName":"Alex Li","at":"\#(at)"}"#) {
            let sent = try await $0.askAdmin(helpAskID: "s1")
            XCTAssertEqual(sent.adminName, "Alex Li")
        }
        try await check("POST /api/help/ask/s1/feedback/f1", #"{"feedback":"bug","title":"T","report":"R","includePage":false}"#) {
            _ = try await $0.sendGuideFeedback(askID: "s1", feedbackID: "f1", GuideFeedbackSendBody(
                feedback: .bug, title: "T", report: "R", includePage: false))
        }
        try await check("POST /api/help/ask/s1/feedback/f1",
                        #"{"feedback":"request","title":"T","report":"R","includePage":true,"attachmentIds":["i1"]}"#) {
            _ = try await $0.sendGuideFeedback(askID: "s1", feedbackID: "f1", GuideFeedbackSendBody(
                feedback: .request, title: "T", report: "R", includePage: true, attachmentIds: ["i1"]))
        }
        try await check("POST /api/help/ask/s1/feedback/f1/replies", #"{"note":"Still fails."}"#) {
            _ = try await $0.replyToFeedback(askID: "s1", feedbackID: "f1", note: "Still fails.")
        }
        try await check("POST /api/help/ask/s1/replies/p1", #"{"note":"It works.","feedbackId":"f1"}"#) {
            _ = try await $0.sendGuideReply(askID: "s1", replyID: "p1", GuideReplySendBody(note: "It works.", feedbackId: "f1"))
        }
        try await check("GET /api/help/ask/updates", answer: #"{"reports":[]}"#) { _ = try await $0.unreadFeedbackUpdates() }
        try await check("POST /api/help/ask/s1/feedback/f1/updates/u1/read", answer: "") {
            try await $0.readFeedbackUpdates(askID: "s1", feedbackID: "f1", updateID: "u1")
        }
        try await check("POST /api/help/feedback", #"{"kind":"answer","id":"s1:0","helpful":false}"#, answer: "") {
            try await $0.voteHelpAnswer("s1:0", helpful: false)
        }
        try await check("GET /api/help", answer: #"{"articles":[]}"#) { _ = try await $0.helpIndex() }
        try await check("GET /api/help?lang=zh-Hans", answer: #"{"articles":[]}"#) { _ = try await $0.helpIndex(language: .zhHans) }
    }

    func testImagesAreThePersonsOwnInATeamToo() async throws {
        let (api, wire) = client(#"{"id":"i1"}"#, account: "team1")
        let id = try await api.uploadHelpAskImage(filename: "a.png", mimeType: "image/png", data: Data([1]))
        XCTAssertEqual(id, "i1")
        XCTAssertEqual(wire.last?.request, "POST /api/attachments")
        XCTAssertNil(wire.last?.account)
        _ = try await api.helpAskImage("i1")
        XCTAssertEqual(wire.last?.request, "GET /api/attachments/i1")
        XCTAssertNil(wire.last?.account)
        // The question itself is asked in the account the app is in.
        _ = try await api.createHelpAsk(HelpAskCreateBody(content: "Why?"))
        XCTAssertEqual(wire.last?.account, "team1")
    }
}

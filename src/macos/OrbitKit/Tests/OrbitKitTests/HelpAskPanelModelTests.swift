import Foundation
import XCTest
@testable import OrbitKit

private func conversation(_ status: String, id: String = "s1", messages: String = "", more: String = "") -> HelpAskConversation {
    let asked = messages.isEmpty ? #"{"role":"user","text":"Q","at":"2026-01-01T00:00:00.000Z"}"# : messages
    let json = #"{"id":"\#(id)","title":"Q","status":"\#(status)","messages":[\#(asked)]\#(more)}"#
    return try! JSONDecoder().decode(HelpAskConversation.self, from: Data(json.utf8))
}

private let answered = conversation("answered", messages: """
{"role":"user","text":"Q","at":"2026-01-01T00:00:00.000Z"},{"role":"assistant","text":"A","at":"2026-01-01T00:00:01.000Z"}
""")

/// A stand-in server: it answers each read with the next of `reads` (the last one again once they run out), and records
/// every call.
private actor FakeHelpAsk: HelpAskAPI {
    private(set) var calls: [String] = []
    private var reads: [Result<HelpAskConversation, Error>]
    private var refusal: Error?
    private var written: HelpAskConversation?
    private var held: CheckedContinuation<Void, Never>?
    private var holdNextRead = false

    init(_ reads: [HelpAskConversation] = []) { self.reads = reads.map { .success($0) } }

    func answer(_ reads: [Result<HelpAskConversation, Error>]) { self.reads = reads }
    func refuse(_ error: Error?) { refusal = error }
    /// What a reply is answered with, and every read after it.
    func answerWrites(_ conversation: HelpAskConversation) { written = conversation }
    /// The next read is answered with what the server holds now, but only once `release` is called.
    func hold() { holdNextRead = true }
    func release() { held?.resume(); held = nil }
    var isHolding: Bool { held != nil }

    private func write(_ call: String) throws {
        calls.append(call)
        if let refusal { throw refusal }
    }

    func createHelpAsk(_ body: HelpAskCreateBody) async throws -> HelpAskCreated {
        try write("create \(body.content) \(body.attachmentIds ?? [])")
        return HelpAskCreated(id: "s1")
    }
    func helpAskConversations() async throws -> HelpAskList {
        try write("list")
        return try JSONDecoder().decode(HelpAskList.self, from: Data(#"{"questions":[{"id":"s2","title":"B","outcome":"answered"}]}"#.utf8))
    }
    func helpAsk(_ id: String) async throws -> HelpAskConversation {
        calls.append("read \(id)")
        let answer = reads.count > 1 ? reads.removeFirst() : reads.first ?? .failure(APIError.invalidResponse)
        if holdNextRead {
            holdNextRead = false
            await withCheckedContinuation { held = $0 }
        }
        return try answer.get()
    }
    func followUpHelpAsk(_ id: String, content: String, attachmentIds: [String]) async throws -> HelpAskConversation {
        try write("follow-up \(content) \(attachmentIds)")
        return conversation("working")
    }
    func approveGuideAction(askID: String, actionID: String) async throws -> HelpAskConversation {
        try write("approve \(actionID)")
        return conversation("answered", more: #","actions":[{"id":"\#(actionID)","state":"approved"}]"#)
    }
    func dismissGuideAction(askID: String, actionID: String) async throws -> HelpAskConversation {
        try write("dismiss \(actionID)")
        return conversation("answered", more: #","actions":[{"id":"\#(actionID)","state":"dismissed"}]"#)
    }
    func collectGuideChecks(askID: String, _ body: GuideCheckCollectBody) async throws -> GuideCheck {
        try write("collect \(body.machineId) \(body.probes.map(\.name))")
        return try JSONDecoder().decode(GuideCheck.self, from: Data(#"{"id":"c1","state":"collecting"}"#.utf8))
    }
    func sendGuideChecks(askID: String, checkID: String) async throws -> HelpAskConversation {
        try write("send \(checkID)")
        return conversation("working")
    }
    func discardGuideChecks(askID: String, checkID: String) async throws -> GuideCheck {
        try write("discard \(checkID)")
        return try JSONDecoder().decode(GuideCheck.self, from: Data(#"{"id":"c1","state":"discarded"}"#.utf8))
    }
    func sendGuideFeedback(askID: String, feedbackID: String, _ body: GuideFeedbackSendBody) async throws -> HelpAskConversation {
        try write("feedback \(feedbackID) \(body.title)")
        return conversation("answered")
    }
    func replyToFeedback(askID: String, feedbackID: String, note: String) async throws -> HelpAskConversation {
        try write("reply \(feedbackID) \(note)")
        return replied()
    }
    func sendGuideReply(askID: String, replyID: String, _ body: GuideReplySendBody) async throws -> HelpAskConversation {
        try write("send-reply \(replyID) \(body.feedbackId) \(body.note)")
        return replied()
    }
    private func replied() -> HelpAskConversation {
        let now = written ?? conversation("answered")
        reads = [.success(now)]
        return now
    }
    func helpAskStuck(_ id: String) async throws -> HelpAskStuck { HelpAskStuck(admin: .init(name: "Alex Li"), sentToAdmin: nil) }
    func recordHelpAskRetry(_ id: String) async throws { try write("retry") }
    func askAdmin(helpAskID id: String) async throws -> HelpAskAdminResult {
        try write("admin")
        return HelpAskAdminResult(taskId: "t1", adminName: "Alex Li", at: "2026-01-01T00:00:02.000Z")
    }
    func unreadFeedbackUpdates() async throws -> FeedbackUnreadList {
        try JSONDecoder().decode(FeedbackUnreadList.self, from: Data(#"{"reports":[{"askId":"s1","feedbackId":"f1","count":1}]}"#.utf8))
    }
    func readFeedbackUpdates(askID: String, feedbackID: String, updateID: String) async throws { try write("read-updates \(updateID)") }
    func voteHelpAnswer(_ answerID: String, helpful: Bool) async throws { try write("vote \(answerID) \(helpful)") }

    func count(_ call: String) -> Int { calls.filter { $0 == call }.count }
}

/// The waits the model asked for, none of which takes any time.
private actor Waits {
    private(set) var all: [TimeInterval] = []
    func add(_ wait: TimeInterval) { all.append(wait) }
}

/// The panel's model over a stand-in server. The tests are async, as Linux's test discovery needs on the main actor.
@available(macOS 14.0, *)
@MainActor
final class HelpAskPanelModelTests: XCTestCase {
    private func model(_ api: FakeHelpAsk, _ waits: Waits = Waits()) -> HelpAskPanelModel {
        HelpAskPanelModel(api: api, sleep: { wait in
            await waits.add(wait)
            await Task.yield()
            try Task.checkCancellation()
        })
    }

    /// Lets the model's own work run until `done`, for at most two seconds.
    private func until(_ what: String, line: UInt = #line, _ done: () async -> Bool) async {
        for _ in 0..<2_000 {
            if await done() { return }
            try? await Task.sleep(nanoseconds: 1_000_000)
        }
        XCTFail("never: \(what)", line: line)
    }

    private func settled() async { try? await Task.sleep(nanoseconds: 30_000_000) }

    func testAQuestionIsAskedAndReadUntilItsAnswerIsComplete() async {
        let api = FakeHelpAsk([conversation("working"), conversation("working", more: #","draft":"It is""#), answered])
        let waits = Waits()
        let model = model(api, waits)
        await model.open()
        XCTAssertTrue(model.isOpen)
        XCTAssertNil(model.askID)
        XCTAssertFalse(model.canSend)
        model.text = "  Why?  "
        let sent = await model.send(attachmentIds: ["i1"])
        XCTAssertTrue(sent)
        XCTAssertEqual(model.askID, "s1")
        XCTAssertEqual(model.text, "")
        XCTAssertFalse(model.sending)
        await until("the answer") { model.conversation?.status == .answered }
        XCTAssertEqual(model.exchanges.map(\.answer), ["A"])
        // Complete: nothing is read again.
        await settled()
        let calls = await api.calls
        XCTAssertEqual(calls, ["create Why? [\"i1\"]", "read s1", "read s1", "read s1"])
        let waited = await waits.all
        XCTAssertEqual(waited, [0.3, 0.3])
        XCTAssertNil(model.pollInterval)
    }

    func testAnAnsweredConversationIsReadOnce() async {
        let api = FakeHelpAsk([answered])
        let model = model(api)
        await model.open()
        await model.pick("s1")
        await settled()
        let calls = await api.calls
        XCTAssertEqual(calls, ["read s1"])
    }

    func testAClosedOrHiddenPanelReadsNothingAndCatchesUpWhenShown() async {
        let api = FakeHelpAsk([conversation("working")])
        let model = model(api)
        await model.open()
        await model.pick("s1")
        await until("polling") { await api.count("read s1") > 2 }
        for hide in [true, false] {
            if hide { await model.setVisible(false) } else { model.close() }
            await settled()
            let before = await api.calls.count
            await settled()
            let after = await api.calls.count
            XCTAssertEqual(after, before)
            if hide { await model.setVisible(true) } else { await model.open() }
            await until("polling again") { await api.calls.count > after + 2 }
        }
        XCTAssertEqual(model.askID, "s1")
        model.close()
    }

    func testAFollowUpWaitsForTheAnswerAndAnOlderReadDoesNotUndoIt() async {
        let api = FakeHelpAsk([answered])
        let model = model(api)
        await model.open()
        await model.pick("s1")
        XCTAssertEqual(model.conversation, answered)

        // A read leaves the server before the follow-up and arrives after it.
        await api.hold()
        let slow = Task { await model.reload() }
        await until("a read on its way") { await api.isHolding }
        await api.answer([.success(conversation("working"))])
        model.text = "More"
        let sent = await model.send()
        XCTAssertTrue(sent)
        XCTAssertTrue(model.working)
        model.text = "Even more"
        XCTAssertFalse(model.canSend)
        await api.release()
        await slow.value
        XCTAssertTrue(model.working)
        await api.answer([.success(answered)])
        await until("the answer") { !model.working }
        XCTAssertTrue(model.canSend)
    }

    func testAFailedSendKeepsTheWordsAndSaysWhy() async {
        let api = FakeHelpAsk()
        let model = model(api)
        await model.open()
        model.text = "Why?"
        await api.refuse(APIError.http(status: 429, body: #"{"message":"Please try again later."}"#))
        var sent = await model.send()
        XCTAssertFalse(sent)
        XCTAssertEqual(model.text, "Why?")
        XCTAssertNil(model.askID)
        XCTAssertEqual(model.pressProblem?.text(OrbitL10n(.zhHans)), "Please try again later.")
        await api.refuse(URLError(.notConnectedToInternet))
        sent = await model.send()
        XCTAssertFalse(sent)
        XCTAssertEqual(model.pressProblem?.text(OrbitL10n(.en)), OrbitL10n(.en).t(OrbitL10n.Common.helpAskSendError))
    }

    func testReadsThatFailWaitLongerAndTheNextOneThatWorksClearsIt() async {
        let api = FakeHelpAsk()
        let waits = Waits()
        let model = model(api, waits)
        await model.open()
        let down = APIError.http(status: 502, body: "")
        await api.answer([.success(conversation("working")), .failure(down), .failure(down), .success(answered)])
        await model.pick("s1")
        await until("a failed read") { model.readProblem != nil || !model.working }
        await until("the answer") { model.conversation?.status == .answered }
        XCTAssertNil(model.readProblem)
        let waited = await waits.all
        XCTAssertEqual(waited, [0.3, 0.6, 1.2])
    }

    func testAConversationThatCannotBeReadIsTriedThreeMoreTimes() async {
        let api = FakeHelpAsk()
        let model = model(api)
        await model.open()
        await model.pick("gone")
        await until("the last try") { await api.count("read gone") == 4 }
        await settled()
        let reads = await api.count("read gone")
        XCTAssertEqual(reads, 4)
        XCTAssertNotNil(model.readProblem)
    }

    func testANewConversationAndAPastOneKeepTheirOwnWords() async {
        let api = FakeHelpAsk([answered])
        let model = model(api)
        await model.open()
        await model.pick("s1")
        model.text = "half a follow-up"
        model.newConversation()
        XCTAssertNil(model.askID)
        XCTAssertNil(model.conversation)
        XCTAssertEqual(model.text, "")
        await model.showHistory(true)
        XCTAssertEqual(model.history?.map(\.id), ["s2"])
        await model.pick("s1")
        XCTAssertFalse(model.showsHistory)
        XCTAssertEqual(model.conversation, answered)
        XCTAssertEqual(model.text, "half a follow-up")
    }

    /// The past conversations are a card over the one shown, which goes on being read under it.
    func testTheConversationIsStillReadUnderThePastOnes() async {
        let api = FakeHelpAsk([conversation("working"), conversation("working"), answered])
        let model = model(api)
        await model.open()
        await model.showHistory(true)
        await model.pick("s1")
        await model.showHistory(true)
        await until("the answer") { model.conversation == answered }
        XCTAssertTrue(model.showsHistory)
        XCTAssertEqual(model.history?.map(\.id), ["s2"])
        model.close()
        XCTAssertFalse(model.showsHistory, "the card is up again when the panel opens")
    }

    func testWhatWasTypedIsThereWhenThePanelIsOpenedAgain() async {
        let api = FakeHelpAsk([answered])
        let model = model(api)
        await model.open()
        model.text = "half a question"
        model.close()
        XCTAssertFalse(model.isOpen)
        await model.open()
        XCTAssertEqual(model.text, "half a question")
        await model.pick("s1")
        model.text = "half a follow-up"
        model.close()
        await model.open()
        XCTAssertEqual(model.askID, "s1")
        XCTAssertEqual(model.text, "half a follow-up")
    }

    func testAChangeIsCarriedOutOnlyByThePersonsPress() async {
        let pending = conversation("answered", messages: """
        {"role":"user","text":"Q","at":"1"},{"role":"assistant","text":"A","at":"2","card":{"kind":"change-setting","actionId":"a1"}}
        """, more: #","actions":[{"id":"a1","kind":"change-setting","state":"pending","setting":{"key":"k","from":4,"to":6}}]"#)
        let api = FakeHelpAsk([pending])
        let model = model(api)
        await model.open()
        await model.pick("s1")
        await settled()
        var calls = await api.calls
        XCTAssertEqual(calls, ["read s1"])
        guard let action = model.conversation?.actions.first else { return XCTFail("no action") }

        // Refused: the reason is said and the card is read again.
        await api.refuse(APIError.http(status: 409, body: #"{"message":"It changed since."}"#))
        var done = await model.approve(action)
        XCTAssertFalse(done)
        XCTAssertEqual(model.pressProblem?.message, "It changed since.")
        await api.refuse(nil)
        done = await model.approve(action)
        XCTAssertTrue(done)
        XCTAssertNil(model.pressProblem)
        XCTAssertEqual(model.conversation?.actions.first?.state, .approved)
        calls = await api.calls
        XCTAssertEqual(calls, ["read s1", "approve a1", "read s1", "approve a1"])
        // Decided: a second press sends nothing.
        if let decided = model.conversation?.actions.first {
            let again = await model.dismiss(decided)
            XCTAssertFalse(again)
        }
    }

    func testChecksAreCollectedReadAndSent() async throws {
        func checks(_ state: String) -> HelpAskConversation {
            conversation("answered", more: #","checks":[{"id":"c1","state":"\#(state)"}]"#)
        }
        let api = FakeHelpAsk([answered])
        let waits = Waits()
        let model = model(api, waits)
        await model.open()
        await model.pick("s1")
        await api.answer([.success(checks("collecting")), .success(checks("collected"))])
        let offer = try JSONDecoder().decode(GuideCheckOffer.self, from: Data(#"{"machineId":"r1","machine":"build-box"}"#.utf8))
        let nothing = await model.collect([], from: offer)
        XCTAssertFalse(nothing)
        let asked = await model.collect([GuideProbeItem(name: "runner-log")], from: offer)
        XCTAssertTrue(asked)
        await until("the machine's answer") { model.conversation?.checks.first?.state == .collected }
        await settled()
        let waited = await waits.all
        XCTAssertEqual(waited, [1])
        let check = try XCTUnwrap(model.conversation?.checks.first)
        await api.answer([.success(answered)])
        let sent = await model.send(check)
        XCTAssertTrue(sent)
        await until("the answer") { model.conversation == answered }
        let calls = await api.calls
        XCTAssertEqual(calls.filter { !$0.hasPrefix("read") }, ["collect r1 [\"runner-log\"]", "send c1"])
    }

    func testNoOpensStillStuckAndTheAdminIsAskedOnce() async {
        let api = FakeHelpAsk([answered])
        let model = model(api)
        await model.open()
        await model.pick("s1")
        XCTAssertFalse(model.showsStillStuck)
        await model.vote(model.exchanges[0], helpful: false)
        XCTAssertTrue(model.showsStillStuck)
        await model.loadStuck()
        XCTAssertEqual(model.stuck?.admin?.name, "Alex Li")
        let first = await model.askAdmin()
        let second = await model.askAdmin()
        XCTAssertTrue(first)
        XCTAssertFalse(second)
        XCTAssertEqual(model.stuck?.sentToAdmin?.adminName, "Alex Li")
        let votes = await api.count("vote s1:0 false")
        let asks = await api.count("admin")
        XCTAssertEqual(votes, 1)
        XCTAssertEqual(asks, 1)
    }

    func testASentReportIsNotAskedAboutAndTakesStillStuckAway() async {
        func reported(_ state: String) -> HelpAskConversation {
            conversation("answered", messages: """
            {"role":"user","text":"Q","at":"2026-01-01T00:00:00.000Z"},
            {"role":"assistant","text":"A","at":"2026-01-01T00:00:01.000Z","card":{"kind":"send-feedback","feedbackId":"f1"}}
            """, more: #","feedback":[{"id":"f1","state":"\#(state)","receivable":true}]"#)
        }
        let api = FakeHelpAsk([reported("offered")])
        let model = model(api)
        await model.open()
        await model.pick("s1")
        await model.vote(model.exchanges[0], helpful: false)
        XCTAssertTrue(model.showsStillStuck)
        XCTAssertTrue(HelpAskLogic.asksVerdict(under: model.exchanges[0], in: model.conversation!))
        await api.answer([.success(reported("sent"))])
        await model.reload()
        XCTAssertFalse(model.showsStillStuck)
        XCTAssertFalse(HelpAskLogic.asksVerdict(under: model.exchanges[0], in: model.conversation!))
    }

    func testAReportIsSentAndItsUpdatesAreRead() async {
        let api = FakeHelpAsk([conversation("answered", more: """
        ,"feedback":[{"id":"f0","state":"offered","receivable":true},{"id":"f1","state":"sent","updates":[{"id":"u1","read":true},{"id":"u2","read":false},{"id":"u3","sender":true,"read":false}]}]
        """)])
        let model = model(api)
        await model.open()
        XCTAssertEqual(HelpAskLogic.unreadCount(model.unread), 1)
        await model.pick("s1")
        guard let cards = model.conversation?.feedback, cards.count == 2 else { return XCTFail("no cards") }
        await model.markUpdatesRead(cards[1])
        XCTAssertEqual(model.unread, [])
        let body = GuideFeedbackSendBody(feedback: .bug, title: "T", report: "R", includePage: false)
        let sent = await model.sendFeedback(cards[0], body)
        let again = await model.sendFeedback(cards[1], body)
        XCTAssertTrue(sent)
        XCTAssertFalse(again)
        let calls = await api.calls
        XCTAssertEqual(calls.filter { !$0.hasPrefix("read s1") }, ["read-updates u2", "feedback f0 T"])
    }

    /// A report with the discussion `said`, and a reply the assistant drafted.
    private static func discussed(_ said: String, reply: String = "offered") -> HelpAskConversation {
        conversation("answered", more: #"""
        ,"feedback":[{"id":"f1","state":"sent","receivable":true,"updates":[{"id":"u1","note":"Fixed.","sender":false,"read":true}\#(said)]}]
        ,"replies":[{"id":"p1","state":"\#(reply)","note":"It works.","report":{"askId":"s1","feedbackId":"f1","title":"T","status":"planned"}}]
        """#)
    }

    func testAReplyIsSentOnceAndAppearsInTheList() async {
        let api = FakeHelpAsk([Self.discussed("")])
        let model = model(api)
        await model.open()
        await model.pick("s1")
        guard let card = model.conversation?.feedback.first else { return XCTFail("no card") }
        let blank = await model.reply(" \n", to: card)
        XCTAssertFalse(blank)

        // Refused: nothing is added, and why is said.
        await api.refuse(APIError.http(status: 429, body: #"{"message":"Try again tomorrow."}"#))
        let refused = await model.reply("Still fails.", to: card)
        XCTAssertFalse(refused)
        XCTAssertEqual(model.pressProblem?.message, "Try again tomorrow.")
        XCTAssertEqual(model.pressProblem?.fallback, OrbitL10n.Common.feedbackReplyError)
        XCTAssertEqual(model.conversation?.feedback[0].updates.count, 1)
        await api.refuse(nil)

        // Two presses at once are one reply.
        await api.answerWrites(Self.discussed(#",{"id":"r1","note":"Still fails.","sender":true,"read":false}"#))
        async let first = model.reply("Still fails.", to: card)
        async let second = model.reply("Still fails.", to: card)
        let sent = await [first, second]
        XCTAssertEqual(sent.filter { $0 }.count, 1)
        let calls = await api.calls
        XCTAssertEqual(calls.filter { $0.hasPrefix("reply ") }, ["reply f1 Still fails.", "reply f1 Still fails."], "the refused one and the sent one")
        XCTAssertEqual(model.conversation?.feedback[0].updates.map(\.note), ["Fixed.", "Still fails."])
        XCTAssertNil(model.pressProblem)

        // It is not news to the person who wrote it: nothing is marked read.
        await model.markUpdatesRead(model.conversation!.feedback[0])
        let reads = await api.calls.filter { $0.hasPrefix("read-updates") }
        XCTAssertEqual(reads, [])
    }

    func testADraftedReplyIsSentOnlyByAPress() async {
        let api = FakeHelpAsk([Self.discussed("")])
        let model = model(api)
        await model.open()
        await model.pick("s1")
        await model.reload()
        model.close()
        await model.open()
        await settled()
        var calls = await api.calls
        XCTAssertEqual(calls.filter { !$0.hasPrefix("read ") }, [], "sent without a press")

        guard let card = model.conversation?.replies.first, let report = card.report else { return XCTFail("no card") }
        await api.answerWrites(Self.discussed("", reply: "sent"))
        let sent = await model.sendReply(card, note: "It works now.", to: report)
        XCTAssertTrue(sent)
        XCTAssertEqual(model.conversation?.replies.first?.state, .sent)
        let again = await model.sendReply(model.conversation!.replies[0], note: "It works now.", to: report)
        XCTAssertFalse(again)
        calls = await api.calls
        XCTAssertEqual(calls.filter { !$0.hasPrefix("read ") }, ["send-reply p1 f1 It works now."])
    }
}

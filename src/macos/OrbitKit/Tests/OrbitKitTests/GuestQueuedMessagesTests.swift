import Foundation
import XCTest
@testable import OrbitKit

/// The messages a shared session still has waiting to be delivered, as the guest door's head lists them
/// (`queued`) and the guest view draws them (web GuestSessionPage `othersQueued`, Android
/// GuestQueuedMessagesShotsTest): after the transcript, each as the user bubble its echo will be,
/// tagged Queued, until its echo is in the window — and never a second time for the guest's own.
final class GuestQueuedMessagesTests: XCTestCase {
    private static let openingQueued = """
    {"title":"Weekly report page","ownerName":"Ana","runState":"QUEUED","lifecycleState":"OPEN","hasMore":false,"events":[],
     "queued":[
       {"turnId":"q1","content":"Build the weekly report page","createdAt":"2026-12-17T10:00:00.000Z",
        "attachments":[{"id":"a1","mimeType":"image/png"}],"translation":{"state":"DONE","from":"zh-Hans","original":"做周报页"}},
       {"turnId":"q2","content":"Add a chart","createdAt":"2026-12-17T10:00:01.000Z","attachments":[],
        "externalSender":{"source":"FEISHU","name":"Dee"}},
       {"turnId":"q3","content":"And totals","createdAt":"2026-12-17T10:00:02.000Z","attachments":[],
        "externalSender":{"source":"ORBIT_GUEST","name":"Cy"}},
       {"content":"no turn"}
     ]}
    """

    private func bubbles(_ events: [RunEvent], after transcript: [RunEvent] = []) -> [UserBubble] {
        var reducer = TranscriptReducer()
        reducer.applyTailPage(EventPage(events: transcript, hasMore: false))
        reducer.appendNewer(EventPage(events: events, hasMore: false))
        return reducer.state.items.compactMap { if case .user(let b) = $0 { return b } else { return nil } }
    }

    func testTheRootTheFollowReadAndTheStreamsHeadDecodeQueuedAndAnOlderServerHasNone() throws {
        let session = try JSONDecoder().decode(GuestSession.self, from: Data(Self.openingQueued.utf8))
        XCTAssertEqual(session.queued.map(\.turnId), ["q1", "q2", "q3"])
        XCTAssertEqual(session.queued[0].attachments, [GuestQueuedTurn.Attachment(id: "a1", mimeType: "image/png")])
        XCTAssertEqual(session.queued[1].externalSender, ExternalMessageFrom(source: ExternalSender.feishuSource, name: "Dee"))
        XCTAssertNotNil(session.queued[0].translation)

        let now = try JSONDecoder().decode(GuestSessionNow.self, from: Data(
            #"{"events":[],"after":null,"queued":[{"turnId":"q9","content":"x","attachments":[]}]}"#.utf8))
        XCTAssertEqual(now.queued.map(\.turnId), ["q9"])
        let sse = SSEEvent(id: nil, event: nil,
                           data: #"{"type":"head","payload":{"runState":"QUEUED","queued":[{"turnId":"q7","content":"y","attachments":[]}]}}"#)
        guard case .head(let head)? = GuestStreamFrame.decode(sse) else { return XCTFail("no head frame") }
        XCTAssertEqual(head.queued.map(\.turnId), ["q7"])

        let older = try JSONDecoder().decode(GuestSession.self, from: Data(#"{"title":"T","events":[]}"#.utf8))
        XCTAssertEqual(older.queued, [])
        let olderHead = try JSONDecoder().decode(GuestSessionHead.self, from: Data(#"{"runState":"RUNNING"}"#.utf8))
        XCTAssertEqual(olderHead.queued, [])
    }

    func testAnEmptyTranscriptWhoseOpeningIsQueuedDrawsEachAsAUserBubbleWithItsEchosAttribution() throws {
        let session = try JSONDecoder().decode(GuestSession.self, from: Data(Self.openingQueued.utf8))
        let shown = GuestQueuedMessages.others(session.queued, echoed: GuestQueuedMessages.echoed(session.events),
                                               own: [], myName: "Bo")
        XCTAssertEqual(shown.map(\.turnId), ["q1", "q2", "q3"])
        let events = GuestQueuedMessages.events(shown)
        // After every real event, below the guest's own drawn messages, never a seq the cursor follows.
        XCTAssertTrue(events.allSatisfy { $0.seq > 1_000_000 && $0.seq < RunEvent.sentinelSeq - GuestSentTurns.drawnSeqs })
        XCTAssertEqual(events.map(\.seq), events.map(\.seq).sorted())

        let drawn = bubbles(events)
        XCTAssertEqual(drawn.map(\.text), ["Build the weekly report page", "Add a chart", "And totals"])
        XCTAssertEqual(drawn.map(\.turnId), ["q1", "q2", "q3"])
        // The owner's is a plain bubble; an outsider's is headed as its echo will be.
        XCTAssertNil(drawn[0].externalSender)
        XCTAssertEqual(drawn[1].externalSender.map(ExternalSender.label), "From Feishu \u{00B7} Dee")
        XCTAssertEqual(drawn[2].externalSender.map(ExternalSender.label), "From Cy")
        // Its image is the bubble's attachment, read through the guest door as a transcript image is.
        XCTAssertEqual(drawn[0].attachments.map(\.id), ["a1"])
        XCTAssertEqual(drawn[0].attachments.map(\.mime), ["image/png"])
        XCTAssertEqual(GuestQueuedMessages.tag, "Queued")
    }

    func testAQueuedMessageWhoseEchoIsInTheTranscriptIsDrawnOnce() {
        let uuid = "11111111-2222-3333-4444-555555555555"
        let echo = RunEvent(seq: 1, type: .user, turnId: uuid, payload: .object(["text": .string("Build the report")]))
        let listed = [GuestQueuedMessage(turnId: PublicID.toPublic(uuid), content: "Build the report"),
                      GuestQueuedMessage(turnId: "q2", content: "Then the chart")]
        let shown = GuestQueuedMessages.others(listed, echoed: GuestQueuedMessages.echoed([echo]), own: [], myName: "Bo")
        XCTAssertEqual(shown.map(\.turnId), ["q2"])
        let drawn = bubbles(GuestQueuedMessages.events(shown), after: [echo])
        XCTAssertEqual(drawn.map(\.text), ["Build the report", "Then the chart"])
    }

    func testTheGuestsOwnMessagesAreNotDrawnASecondTime() {
        var sent = GuestSentTurns()
        let key = sent.draw("Ship it on Friday")
        sent.accepted(key, turnId: "T", placement: "queued")
        let listed = [GuestQueuedMessage(turnId: "T", content: "Ship it on Friday"),
                      GuestQueuedMessage(turnId: "H1", content: "On my list"),
                      GuestQueuedMessage(turnId: "q4", content: "From another device",
                                         externalSender: ExternalMessageFrom(source: ExternalSender.guestSource, name: "Bo")),
                      GuestQueuedMessage(turnId: "q5", content: "The owner's")]
        let own = sent.events.compactMap(\.turnId) + [GuestQueuedTurn(turnId: "H1", content: "On my list")].map(\.turnId)
        let shown = GuestQueuedMessages.others(listed, echoed: [], own: own, myName: " Bo ")
        XCTAssertEqual(shown.map(\.turnId), ["q5"])
        // The send's own drawing stays the one bubble with its words, headed as the reader's.
        let drawn = bubbles(GuestQueuedMessages.events(shown) + sent.events)
        XCTAssertEqual(drawn.filter { $0.text == "Ship it on Friday" }.count, 1)
        XCTAssertEqual(drawn.last?.externalSender.map(ExternalSender.label), "You")
    }
}

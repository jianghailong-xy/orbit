import Foundation
import XCTest
@testable import OrbitKit
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

private final class HeldTurnURLProtocol: URLProtocol, @unchecked Sendable {
    static var handler: (@Sendable (URLRequest) -> (status: Int, data: Data))?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let handler = Self.handler else {
            client?.urlProtocol(self, didFailWithError: APIError.invalidResponse)
            return
        }
        let answer = handler(request)
        let response = HTTPURLResponse(url: request.url!, statusCode: answer.status,
                                       httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: answer.data)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

private final class HeldTurnRecorder: @unchecked Sendable {
    struct Sent: Equatable {
        let method: String?
        let path: String?
    }

    private let lock = NSLock()
    private var storage: [Sent] = []

    func append(_ request: URLRequest) {
        lock.lock()
        storage.append(Sent(method: request.httpMethod, path: request.url?.path))
        lock.unlock()
    }

    var sent: [Sent] {
        lock.lock()
        defer { lock.unlock() }
        return storage
    }
}

/// A guest's own messages not delivered yet (`GET /guest-sessions/:id/turns`): the list decodes, the
/// two held states draw the owner's own chip and failure line, and Retry / Send as written reach the
/// guest door's two routes (board docs/mocks/guest-held-message, iOS frames 1–2).
final class GuestHeldTurnsTests: XCTestCase {

    override func tearDown() {
        HeldTurnURLProtocol.handler = nil
        super.tearDown()
    }

    private func client() -> APIClient {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [HeldTurnURLProtocol.self]
        return APIClient(baseURL: URL(string: "https://orbit.test")!,
                         tokenStore: InMemoryTokenStore(),
                         session: URLSession(configuration: configuration))
    }

    private func answer(_ json: String, status: Int = 200) -> HeldTurnRecorder {
        let recorder = HeldTurnRecorder()
        HeldTurnURLProtocol.handler = { request in
            recorder.append(request)
            return (status, Data(json.utf8))
        }
        return recorder
    }

    /// What the door lists: one message still translating, one whose translation failed (with its
    /// reason and an image), and one merely queued (not held, so the send's own drawing keeps it).
    private static let listed = """
    [
      {"turnId":"T1","kind":"message","content":"好的，请直接修复，然后跑一遍测试","attachments":[],
       "translation":{"state":"TRANSLATING","from":"zh-Hans","original":"好的，请直接修复，然后跑一遍测试"},
       "createdAt":"2026-12-05T05:00:00.000Z"},
      {"turnId":"T2","kind":"message","content":"先部署预发环境",
       "attachments":[{"id":"a1","mimeType":"image/png"}],
       "translation":{"state":"FAILED","from":"zh-Hans","original":"先部署预发环境","failureReason":"TIMEOUT"},
       "createdAt":"2026-12-05T05:01:00.000Z"},
      {"turnId":"T3","kind":"message","content":"plain queued","attachments":[],
       "createdAt":"2026-12-05T05:02:00.000Z"}
    ]
    """

    private func listedTurns() throws -> [GuestQueuedTurn] {
        try JSONDecoder().decode([GuestQueuedTurn].self, from: Data(Self.listed.utf8))
    }

    // MARK: the door and its list

    func testTheDoorListsTheGuestsOwnNotDeliveredMessages() async throws {
        let recorder = answer("[]")
        let turns = try await client().guestTurns("34A")
        XCTAssertTrue(turns.isEmpty)
        XCTAssertEqual(recorder.sent, [.init(method: "GET", path: "/api/guest-sessions/34A/turns")])
    }

    func testAListedTurnCarriesItsTranslationAndAttachments() throws {
        let turns = try listedTurns()
        XCTAssertEqual(turns.map(\.turnId), ["T1", "T2", "T3"])
        XCTAssertEqual(turns[0].turnTranslation?.state, .translating)
        XCTAssertEqual(turns[0].turnTranslation?.original, "好的，请直接修复，然后跑一遍测试")
        XCTAssertEqual(turns[1].turnTranslation?.state, .failed)
        XCTAssertEqual(turns[1].turnTranslation?.failureReason, .timeout)
        XCTAssertEqual(turns[1].attachments.map(\.id), ["a1"])
        XCTAssertNil(turns[2].turnTranslation)
        XCTAssertEqual(GuestHeldTurns.held(turns).map(\.turnId), ["T1", "T2"],
                       "a merely queued message is not held: the send's own queue line draws it")
    }

    // MARK: both states, in the owner's own copy

    func testTranslatingDrawsTheOwnersChip() throws {
        let translating = try XCTUnwrap(GuestHeldTurns.held(try listedTurns()).first)
        XCTAssertEqual(GuestHeldTurns.foot(translating), [.chip(TranslationCopy.translating)])
        XCTAssertEqual(TranslationCopy.translating, "Translating…")
    }

    func testFailedDrawsTheOwnersLineAndAllThreePresses() throws {
        let failed = try XCTUnwrap(GuestHeldTurns.held(try listedTurns()).last)
        XCTAssertEqual(GuestHeldTurns.foot(failed), [
            .text("The translator didn't answer in time, so it wasn't sent"),
            .action(TranslationCopy.retry, .retryTurn),
            .action(TranslationCopy.sendAsWritten, .sendAsWritten),
            .action(TranslationCopy.cancel, .cancelTurn),
        ])
        XCTAssertEqual(TranslationCopy.retry, "Retry")
        XCTAssertEqual(TranslationCopy.sendAsWritten, "Send as written")
        XCTAssertEqual(TranslationCopy.cancel, "Cancel")
    }

    /// The held turn as the view folds it: the reader's own bubble, in the words they wrote, with the
    /// state its foot is read from — never a queued row, never pending.
    func testAHeldTurnIsDrawnAsTheReadersOwnBubbleWithItsState() throws {
        let failed = try XCTUnwrap(GuestHeldTurns.held(try listedTurns()).last)
        let event = GuestHeldTurns.event(failed)
        XCTAssertEqual(event.type, .user)
        XCTAssertEqual(event.turnId, "T2")
        XCTAssertEqual(event.payload["text"]?.stringValue, "先部署预发环境")
        XCTAssertEqual(ExternalSender.parse(event.payload["externalSender"])?.source, ExternalSender.readerSource)

        var reducer = TranscriptReducer()
        reducer.apply(event)
        guard case .user(let bubble)? = reducer.state.items.last else { return XCTFail("no bubble: \(reducer.state.items)") }
        XCTAssertEqual(bubble.turnId, "T2")
        XCTAssertEqual(bubble.text, "先部署预发环境")
        XCTAssertEqual(bubble.translation?.state, .failed)
        XCTAssertEqual(bubble.translation?.failureReason, .timeout)
        XCTAssertEqual(bubble.attachments.map(\.id), ["a1"])
        XCTAssertFalse(bubble.pending)
        XCTAssertEqual(GuestHeldTurns.cancelWords(failed), "先部署预发环境",
                       "Cancel hands back what the guest wrote, never a translation")
    }

    // MARK: both actions, on the guest door's own routes

    func testRetryGoesToTheGuestDoorsRetryRoute() async throws {
        let recorder = answer(#"""
        {"turnId":"T2","translation":{"state":"TRANSLATING","from":"zh-Hans","original":"先部署预发环境"}}
        """#)
        let answer = try await client().retryGuestTurnTranslation("34A", turnId: "T2")
        XCTAssertEqual(answer.turnId, "T2")
        XCTAssertEqual(answer.translation.state, .translating)
        XCTAssertEqual(recorder.sent, [.init(method: "POST",
                                             path: "/api/guest-sessions/34A/turns/T2/translation/retry")])
    }

    func testSendAsWrittenGoesToTheGuestDoorsOwnRoute() async throws {
        let recorder = answer(#"""
        {"turnId":"T2","translation":{"state":"SENT_AS_WRITTEN","from":"zh-Hans","original":"先部署预发环境"}}
        """#)
        let answer = try await client().sendGuestTurnAsWritten("34A", turnId: "T2")
        XCTAssertEqual(answer.translation.state, .sentAsWritten)
        XCTAssertEqual(recorder.sent, [.init(method: "POST",
                                             path: "/api/guest-sessions/34A/turns/T2/translation/send-as-written")])
    }

    func testANotSharedAnswerOnEitherPressIsTheDoors404() async {
        _ = answer(#"{"statusCode":404,"code":"GUEST_SESSION_NOT_SHARED"}"#, status: 404)
        do {
            _ = try await client().retryGuestTurnTranslation("34A", turnId: "T2")
            XCTFail("a 404 must throw")
        } catch APIError.http(let status, _) {
            XCTAssertEqual(status, 404)
        } catch {
            XCTFail("unexpected \(error)")
        }
    }

    // MARK: the live signal

    func testTheTurnListSignalIsItsOwnFrameAndMovesNoCursor() {
        let frame = GuestStreamFrame.decode(SSEEvent(id: nil, event: nil,
                                                     data: #"{"seq":0,"type":"guest_turns_changed","payload":{}}"#))
        XCTAssertEqual(frame, .turnsChanged)
        var follow = GuestStreamFollow(after: 7)
        XCTAssertEqual(follow.read(.turnsChanged), .turnsChanged)
        XCTAssertEqual(follow.cursor, 7, "the signal carries no events: the cursor stays")
    }

    // MARK: the view's wiring (SwiftUI does not build on Linux, so these read its source)

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw NSError(domain: "GuestHeldTurnsTests", code: 1,
                      userInfo: [NSLocalizedDescriptionKey: "\(relative) not found"])
    }

    private static let viewPath = "src/macos/OrbitApp/Sources/OrbitApp/Views/GuestSessionView.swift"

    func testTheGuestViewReadsTheListOnItsSignalAndAfterAPress() throws {
        let view = try source(Self.viewPath)
        XCTAssertTrue(view.contains("api.guestTurns(sessionID)"),
                      "the guest view no longer reads the caller's own not-delivered messages")
        XCTAssertTrue(view.contains("case .turnsChanged:\n                            await readOwnTurns()"),
                      "the stream's guest_turns_changed no longer reads the list again")
        XCTAssertTrue(view.contains("case .apply(let event): draw(event)"),
                      "the transcript events are no longer folded")
        XCTAssertTrue(view.contains("bubble.pending = true"),
                      "a held message is drawn as still pending, so its time stays out of the foot row")
    }

    func testTheGuestViewOffersBothPressesThroughTheGuestDoor() throws {
        let view = try source(Self.viewPath)
        XCTAssertTrue(view.contains("api.retryGuestTurnTranslation(sessionID, turnId: turnId)"),
                      "Retry no longer goes to the guest door")
        XCTAssertTrue(view.contains("api.sendGuestTurnAsWritten(sessionID, turnId: turnId)"),
                      "Send as written no longer goes to the guest door")
        XCTAssertTrue(view.contains(".environment(\\.translationActions, translationActions)"),
                      "the owner's foot reader is no longer wired to the guest's doors")
        XCTAssertTrue(view.contains("conversation.retryHeldTurn(turnId)"),
                      "the foot's Retry no longer reaches the model")
        XCTAssertTrue(view.contains("conversation.sendHeldTurnAsWritten(turnId)"),
                      "the foot's Send as written no longer reaches the model")
    }
}

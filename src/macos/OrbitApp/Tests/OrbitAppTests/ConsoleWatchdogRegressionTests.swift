import Foundation
import Observation
import XCTest
import OrbitKit
#if os(iOS)
import SwiftUI
import UIKit
@testable import Orbit
#else
@testable import OrbitApp
#endif

private final class InertConsoleURLProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data("{}".utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private final class WatchdogKeptTranscripts: TranscriptPersisting, @unchecked Sendable {
    private let lock = NSLock()
    private var kept: [String: TranscriptReducer] = [:]
    func load(sessionID: String) -> TranscriptReducer? { lock.lock(); defer { lock.unlock() }; return kept[sessionID] }
    func save(sessionID: String, reducer: TranscriptReducer) { lock.lock(); kept[sessionID] = reducer; lock.unlock() }
    func remove(sessionID: String) { lock.lock(); kept[sessionID] = nil; lock.unlock() }
    func storedSessionIDs() -> [String] { lock.lock(); defer { lock.unlock() }; return Array(kept.keys) }
}

/// Runtime regression tests for the iOS `0x8BADF00D` foreground main-thread freeze in
/// `ConsoleView` / `TranscriptView.questionCapsule` (`v0.2.5-beta.17`).
@MainActor
final class ConsoleWatchdogRegressionTests: XCTestCase {
    #if os(iOS)
    private var window: UIWindow?

    override func tearDown() async throws {
        window?.isHidden = true
        window = nil
    }
    #endif

    private func makeConsole(events: [RunEvent], hasMore: Bool = true) -> ConsoleModel {
        var reducer = TranscriptReducer()
        reducer.applyTailPage(EventPage(events: events, hasMore: hasMore, before: hasMore ? 10 : nil))
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [InertConsoleURLProtocol.self]
        let baseURL = URL(string: "https://orbit-watchdog-regression.invalid")!
        let tokens = InMemoryTokenStore()
        return ConsoleModel(
            sessionID: "S1",
            agentID: "a1",
            baseURL: baseURL,
            tokenStore: tokens,
            attachments: AttachmentImageStore(baseURL: baseURL, tokenStore: tokens),
            restoring: reducer,
            session: URLSession(configuration: config))
    }

    /// Streaming `text_delta` and `thinking_delta` updates must not fire `@Observable` invalidations
    /// for structural chrome readers (`waitingBelow`, `userBubble(id:)`, `canPageOlder`), while a
    /// real structural event (`user`) still invalidates and updates `userBubble(id:)` immediately.
    func testStreamingDeltasDoNotInvalidateStructuralToolbarObservation() throws {
        let largePrompt = "Investigate crash:\n" + String(repeating: "0x1029fd000 SwiftUICore + 81256\n", count: 4096)
        let console = makeConsole(events: [
            RunEvent(seq: 11, type: .user, turnId: "t1", payload: .object(["text": .string(largePrompt)])),
            RunEvent(seq: 12, type: .assistant, turnId: "t1", payload: .object(["text": .string("Starting ")])),
        ])
        console.setReadingHistory(true)

        let firstUserID = try XCTUnwrap(console.state.items.compactMap { item -> String? in
            if case .user(let b) = item { return b.id }
            return nil
        }.first)
        XCTAssertEqual(console.userBubble(id: firstUserID)?.text, largePrompt)

        let initialStateRev = console.stateRevision
        let initialStructuralRev = console.structuralRevision

        var chromeInvalidated = false
        withObservationTracking {
            _ = console.waitingBelow
            _ = console.userBubble(id: firstUserID)
            _ = console.canPageOlder
        } onChange: {
            chromeInvalidated = true
        }

        for i in 0..<15 {
            let type: RunEventType = (i % 3 == 0) ? .thinkingDelta : .textDelta
            console.applyLiveStreamEvent(
                RunEvent(seq: 13 + i, type: type, turnId: "t1",
                         payload: .object(["text": .string("token-\(i) ")])),
                immediatePublish: true)
        }

        XCTAssertEqual(console.stateRevision, initialStateRev + 15, "all 15 deltas published to transcript")
        XCTAssertEqual(console.structuralRevision, initialStructuralRev, "pure deltas do not bump structuralRevision")
        XCTAssertFalse(chromeInvalidated,
                       "toolbar/sticky-question observation must stay quiet across streaming deltas")

        // A structural turn event must immediately invalidate and expose the new user bubble.
        console.applyLiveStreamEvent(
            RunEvent(seq: 40, type: .user, turnId: "t2",
                     payload: .object(["text": .string("Follow-up question")])),
            immediatePublish: true)
        XCTAssertTrue(chromeInvalidated, "structural user event must notify structural observers")
        XCTAssertEqual(console.structuralRevision, initialStructuralRev + 1)

        let secondUserID = try XCTUnwrap(console.state.items.compactMap { item -> String? in
            if case .user(let b) = item, b.id != firstUserID { return b.id }
            return nil
        }.last)
        XCTAssertEqual(console.userBubble(id: secondUserID)?.text, "Follow-up question")
    }

    /// Navigating via `AppModel.pushConsole` back to the conversation directly beneath the top page
    /// (`S1 -> S2 -> S1` or `S1 -> Task T1 -> S1`) pops to the existing `S1` frame instead of
    /// stacking a second mounted `ConsoleView` for `S1`.
    func testPushConsolePopsToUnderlyingConsoleInsteadOfStackingDuplicate() {
        let app = AppModel()
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [InertConsoleURLProtocol.self]
        app.selectedSection = .agents
        app.nav.path = [
            .console(sessionID: "S1", origin: .list),
            .console(sessionID: "S2", origin: .conversation),
        ]

        app.pushConsole("S1")
        XCTAssertEqual(app.nav.path, [.console(sessionID: "S1", origin: .list)],
                       "S1 -> S2 -> S1 pops S2 rather than stacking a duplicate S1")

        app.nav.path = [
            .console(sessionID: "S1", origin: .list),
            .taskDetail(taskID: "T1"),
        ]
        app.pushConsole("S1")
        XCTAssertEqual(app.nav.path, [.console(sessionID: "S1", origin: .list)],
                       "S1 -> T1 -> S1 pops T1 rather than stacking a duplicate S1")
    }

    /// `FoldedProseHeightCache` retains measured `(bodyHeight, lineHeight)` pairs across cell
    /// recycling and rotates generations past 512 entries without unbounded growth.
    func testFoldedProseHeightCachePersistsMeasurementsAndBoundsMemory() {
        let tallBody = (0..<24).map { "Coordinator update line \($0): task status verified." }
            .joined(separator: "\n")
        let key = FoldedProseCacheKey(tallBody)
        FoldedProseHeightCache.record(key, bodyHeight: 468, lineHeight: 19.5)

        let hit = FoldedProseHeightCache.lookup(tallBody)
        XCTAssertEqual(hit, FoldedProseHeightCache.Entry(bodyHeight: 468, lineHeight: 19.5))

        // Rotate past the 512-entry generation limit while keeping `tallBody` hot.
        for idx in 0..<520 {
            let other = "synthetic-folded-card-\(idx)-" + String(repeating: "x", count: 64)
            FoldedProseHeightCache.record(FoldedProseCacheKey(other), bodyHeight: 300, lineHeight: 20)
            if idx == 260 { _ = FoldedProseHeightCache.lookup(tallBody) }
        }
        XCTAssertEqual(FoldedProseHeightCache.lookup(tallBody),
                       FoldedProseHeightCache.Entry(bodyHeight: 468, lineHeight: 19.5),
                       "hot entry promoted from previous generation survives rotation")
    }

    #if os(iOS)
    /// Mounts a phone `NavigationStack { ConsoleView }` with a 256 KB multi-line CJK + ASCII user
    /// prompt and 10 tall inter-session message cards, flushes layout + streaming deltas, and
    /// verifies main-thread layout stays responsive well within the iOS watchdog budget.
    func testPhoneConsoleWithHugeQuestionAndSessionCardsFlushesWithinBudget() async throws {
        try XCTSkipUnless(UIDevice.current.userInterfaceIdiom == .phone, "Phone layout regression test.")
        let hugeCJKPrompt = "排查卡死问题：\n" + String(repeating: "这是一段包含中文与日志堆栈的长消息 0x8BADF00D SwiftUICore\n", count: 4200)
        var events: [RunEvent] = [
            RunEvent(seq: 1, type: .user, turnId: "t1", payload: .object(["text": .string(hugeCJKPrompt)])),
            RunEvent(seq: 2, type: .assistant, turnId: "t1",
                     payload: .object(["text": .string(String(repeating: "Analysis paragraph.\n\n", count: 40))])),
        ]
        var seq = 3
        for cardIdx in 0..<10 {
            let body = (0..<20).map { "Worker report #\(cardIdx) line \($0): verified module build and checks." }
                .joined(separator: "\n")
            let note = """
            <orbit-session-message from="S-worker-\(cardIdx)" title="Worker \(cardIdx)" task="T-\(cardIdx)">
            sent from worker session
            </orbit-session-message>
            """
            events.append(RunEvent(
                seq: seq, type: .user, turnId: "t-\(seq)",
                payload: .object(["text": .string(body), "note": .string(note)])))
            seq += 1
            events.append(RunEvent(
                seq: seq, type: .assistant, turnId: "t-\(seq)",
                payload: .object(["text": .string("Acknowledged worker \(cardIdx).")])))
            seq += 1
        }

        var reducer = TranscriptReducer()
        reducer.applyTailPage(EventPage(events: events, hasMore: true, before: 10))
        let store = WatchdogKeptTranscripts()
        store.save(sessionID: "S1", reducer: reducer)
        let baseURL = URL(string: "https://orbit-watchdog-regression.invalid")!
        let tokens = InMemoryTokenStore()
        let registry = ConsoleRegistry(baseURL: baseURL, tokenStore: tokens, store: store)
        let console = registry.model(for: "S1", agentID: "a1")
        let app = AppModel()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let hostWindow = UIWindow(windowScene: scene)
        hostWindow.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        hostWindow.rootViewController = UIHostingController(
            rootView: NavigationStack { ConsoleView(sessionID: "S1", agentID: "a1", registry: registry) }
                .environment(app)
                .environment(\.horizontalSizeClass, .compact))
        hostWindow.makeKeyAndVisible()
        self.window = hostWindow

        try await Task.sleep(nanoseconds: 250_000_000)

        let start = CFAbsoluteTimeGetCurrent()
        for step in 0..<10 {
            console.applyLiveStreamEvent(
                RunEvent(seq: seq + step, type: .textDelta, turnId: "t-live",
                         payload: .object(["text": .string("streaming delta \(step) ")])),
                immediatePublish: true)
            hostWindow.layoutIfNeeded()
            CATransaction.flush()
        }
        let elapsed = CFAbsoluteTimeGetCurrent() - start
        XCTAssertLessThan(elapsed, 2.0,
                          "10 live delta flushes with 256 KB CJK user turn + 10 session cards took \(elapsed)s")
    }
    #endif
}

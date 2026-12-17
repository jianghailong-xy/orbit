import SwiftUI
import XCTest
import OrbitKit
#if os(iOS)
@testable import Orbit
#else
@testable import OrbitApp
#endif

/// A shared session whose transcript is empty and whose opening is still queued, on the real guest
/// page (`GuestConversationPage` over `GuestConversationModel`, loaded through a stubbed guest door):
/// the opening is drawn as the owner's user bubble with "Queued" under it instead of a blank page, and
/// a message whose echo is already in the transcript is drawn once. PNGs go to `GUEST_QUEUED_SHOTS_DIR`
/// when it is set (on the Simulator, `TEST_RUNNER_GUEST_QUEUED_SHOTS_DIR`), and to the test's attachments.
@MainActor
final class GuestQueuedMessagesShotsTests: XCTestCase {
    private final class Door: URLProtocol, @unchecked Sendable {
        nonisolated(unsafe) static var root = ""
        override class func canInit(with request: URLRequest) -> Bool { true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
            let path = request.url?.path ?? ""
            let body = path.hasSuffix("/turns") ? "[]" : Self.root
            let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(body.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
        override func stopLoading() {}
    }

    private struct NoStream: GuestStreaming {
        func guestFrames(sessionID: String, sinceSeq: Int) -> AsyncThrowingStream<GuestStreamFrame, Error> {
            AsyncThrowingStream { $0.finish() }
        }
    }

    private static let opening = """
    {"turnId":"q1","content":"Build the weekly report page, with totals per project and a chart of the last eight weeks.",
     "createdAt":"2026-12-17T10:00:00.000Z","attachments":[]}
    """

    private func root(events: String = "[]", queued: String) -> String {
        """
        {"title":"Weekly report page","ownerName":"Ana","runState":"QUEUED","phase":"PENDING","lifecycleState":"OPEN",
         "waitingOnOwner":false,"hasMore":false,"events":\(events),"queued":[\(queued)]}
        """
    }

    private func model(_ root: String) async throws -> (GuestConversationModel, AttachmentImageStore) {
        Door.root = root
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [Door.self]
        let base = URL(string: "https://orbit.test")!
        let api = APIClient(baseURL: base, tokenStore: InMemoryTokenStore(), session: URLSession(configuration: configuration))
        let store = AttachmentImageStore(baseURL: base, tokenStore: InMemoryTokenStore(), guestSessionID: "34A")
        let model = GuestConversationModel(sessionID: "34A", api: api, stream: NoStream(), attachments: store,
                                           myName: { "Bo" })
        await model.load()
        XCTAssertEqual(model.phase, .ready)
        return (model, store)
    }

    private func users(_ model: GuestConversationModel) -> [UserBubble] {
        model.items.compactMap { if case .user(let b) = $0 { return b } else { return nil } }
    }

    func testAnEmptyTranscriptWhoseOpeningIsQueuedDrawsTheOpeningTaggedQueued() async throws {
        let (model, store) = try await model(root(queued: Self.opening))
        let drawn = users(model)
        XCTAssertEqual(drawn.map(\.text), ["Build the weekly report page, with totals per project and a chart of the last eight weeks."])
        // The owner's opening: a plain bubble, as its echo will be.
        XCTAssertNil(drawn.first?.externalSender)
        XCTAssertEqual(model.othersQueuedIDs, ["q1"])
        try shoot(GuestConversationPage(conversation: model).environment(AppModel()).environment(store),
                  name: "guest-opening-queued")
    }

    func testAttributionAndAnEchoAlreadyInTheTranscriptIsDrawnOnce() async throws {
        let echo = #"[{"seq":1,"type":"user","turnId":"q1","ts":"2026-12-17T10:00:05.000Z","payload":{"text":"Build the weekly report page, with totals per project and a chart of the last eight weeks."}}]"#
        let others = #"{"turnId":"q2","content":"Add a CSV export too.","createdAt":"2026-12-17T10:01:00.000Z","attachments":[],"externalSender":{"source":"FEISHU","name":"Dee"}}"#
        let (model, store) = try await model(root(events: echo, queued: Self.opening + "," + others))
        let drawn = users(model)
        XCTAssertEqual(drawn.map(\.text), ["Build the weekly report page, with totals per project and a chart of the last eight weeks.",
                                           "Add a CSV export too."])
        XCTAssertEqual(drawn.last?.externalSender.map(ExternalSender.label), "From Feishu \u{00B7} Dee")
        XCTAssertEqual(model.othersQueuedIDs, ["q2"])
        try shoot(GuestConversationPage(conversation: model).environment(AppModel()).environment(store),
                  name: "guest-echo-once")
    }

    private func shoot<V: View>(_ view: V, name: String) throws {
        let dir = ProcessInfo.processInfo.environment["GUEST_QUEUED_SHOTS_DIR"]
        #if os(iOS)
        let size = UIScreen.main.bounds.size
        let host = UIHostingController(rootView: view)
        let window = UIWindow(frame: CGRect(origin: .zero, size: size))
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = host
        window.isHidden = false
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(1.5))
        let image = UIGraphicsImageRenderer(size: size).image { _ in
            host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true)
        }
        let attachment = XCTAttachment(image: image)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir, let png = image.pngData() {
            try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + "-ios.png"))
        }
        window.isHidden = true
        #else
        let size = CGSize(width: 760, height: 620)
        let host = NSHostingView(rootView: view.frame(width: size.width, height: size.height, alignment: .top))
        host.frame.size = size
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: .aqua)
        window.contentView = host
        window.orderFrontRegardless()
        RunLoop.main.run(until: Date().addingTimeInterval(1.5))
        let bitmap = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: bitmap)
        let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir {
            try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + "-mac.png"))
        }
        window.orderOut(nil)
        #endif
    }
}

import SwiftUI
import XCTest
import OrbitKit
#if os(iOS)
@testable import Orbit
#else
@testable import OrbitApp
#endif

/// A message a member of a connected DingTalk group sent (docs/design/dingtalk-bot.md §5.1), as the
/// transcript draws it (`UserTurnRow`): `From DingTalk · <name>` over their bubble, beside the owner's
/// own, which names nobody. PNGs go to `EXTERNAL_SENDER_SHOTS_DIR` when it is set (on the Simulator,
/// `TEST_RUNNER_EXTERNAL_SENDER_SHOTS_DIR`), and to the test's attachments.
@MainActor
final class ExternalSenderShotsTests: XCTestCase {
    func testAGroupMembersMessageIsHeadedFromDingTalk() throws {
        let owner = UserBubble(id: "u1", text: "Add a retry to the nightly export job.",
                               ts: "2026-12-28T02:00:00.000Z", pending: false)
        var member = UserBubble(id: "u2", text: "Can you add the October numbers too?",
                                ts: "2026-12-28T02:05:00.000Z", pending: false)
        member.externalSender = ExternalMessageFrom(source: "DINGTALK", name: "Li Lei")
        XCTAssertEqual(member.externalSender.map(ExternalSender.label), "From DingTalk \u{00B7} Li Lei")
        XCTAssertNil(owner.externalSender)
        try shoot(VStack(alignment: .leading, spacing: 16) {
            UserTurnRow(bubble: owner)
            UserTurnRow(bubble: member)
        }, name: "from-dingtalk")
    }

    private func shoot<V: View>(_ content: V, name: String) throws {
        #if os(iOS)
        let width = UIScreen.main.bounds.width
        #else
        let width: CGFloat = 620
        #endif
        let view = content.padding(16).frame(width: width, alignment: .leading)
            .background(Color.white).environment(\.colorScheme, .light)
            .environment(AttachmentImageStore(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore()))
        #if os(iOS)
        let host = UIHostingController(rootView: view)
        host.safeAreaRegions = []
        let size = host.sizeThatFits(in: CGSize(width: width, height: 2000))
        let window = UIWindow(frame: CGRect(origin: .zero, size: size))
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = host
        window.isHidden = false
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.5))
        let image = UIGraphicsImageRenderer(size: size).image { _ in
            host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true)
        }
        window.isHidden = true
        let png = try XCTUnwrap(image.pngData())
        let suffix = "-ios.png"
        #else
        let host = NSHostingView(rootView: view)
        host.frame.size = host.fittingSize
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: .aqua)
        window.contentView = host
        window.orderFrontRegardless()
        RunLoop.main.run(until: Date().addingTimeInterval(0.5))
        let bitmap = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: bitmap)
        window.orderOut(nil)
        let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        let suffix = "-mac.png"
        #endif
        XCTAssertGreaterThan(png.count, 1_000, "\(name) looks empty")
        let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["EXTERNAL_SENDER_SHOTS_DIR"] {
            try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + suffix))
        }
    }
}

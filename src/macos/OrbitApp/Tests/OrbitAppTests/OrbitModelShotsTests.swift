import SwiftUI
import XCTest
import OrbitKit
#if os(iOS)
@testable import Orbit
#else
@testable import OrbitApp
#endif

/// Orbit's own model as these apps draw it: the new-session page with its first message held under the offer, the ways
/// to connect one, the page once it is accepted, and a card for each stop reason. PNGs go to `ORBIT_MODEL_SHOTS_DIR`
/// when it is set (on the Simulator, `TEST_RUNNER_ORBIT_MODEL_SHOTS_DIR`), and to the test's attachments.
@MainActor
final class OrbitModelShotsTests: XCTestCase {
    func testTheOfferOnTheNewSessionPage() async throws {
        OrbitOfferServer.set(clear: true)
        let console = try OrbitOfferServer.draft()
        await console.refreshOrbitOffer()
        console.composerText = "Add a dark mode switch to the settings page."
        await console.send()
        for dark in [false, true] {
            console.orbitConnecting = false
            try await shoot(page(console), name: "offer", dark: dark)
            console.orbitConnecting = true
            try await shoot(page(console), name: "connect", dark: dark)
        }
        XCTAssertTrue(console.orbitHeld)
    }

    func testTheLabelOnceAccepted() async throws {
        OrbitOfferServer.set(accepted: true, clear: true)
        let console = try OrbitOfferServer.draft()
        await console.refreshOrbitOffer()
        XCTAssertEqual(console.provider, "orbit-models")
        console.composerText = "Now write the tests."
        for dark in [false, true] {
            try await shoot(ComposerView(console: console, autoFocus: false).padding(12), name: "label", dark: dark)
        }
    }

    func testTheStopCards() async throws {
        let console = try OrbitOfferServer.draft()
        for dark in [false, true] {
            try await shoot(VStack(spacing: 12) {
                ForEach(OrbitModelsStop.allCases, id: \.self) { stop in
                    OrbitModelsStopCardView(stop: stop, live: true, console: console)
                }
                OrbitModelsStopCardView(stop: .usedUp, live: false, console: console)
            }.padding(16), name: "stops", dark: dark)
        }
    }

    /// The held message and its card over the composer, as `NewSessionView` stacks them.
    private func page(_ console: ConsoleModel) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            if let bubble = console.draftPendingBubble { UserBubbleView(bubble: bubble).frame(maxWidth: .infinity) }
            if let offer = console.orbitOffer { OrbitModelOfferCard(draft: console, modelName: offer.model.label) }
            Spacer(minLength: 40)
            ComposerView(console: console, autoFocus: false)
        }
        .padding(16)
    }

    private func shoot<V: View>(_ content: V, name: String, dark: Bool) async throws {
        let file = "\(name)-\(dark ? "dark" : "light")"
        #if os(iOS)
        let width = UIScreen.main.bounds.width
        #else
        let width: CGFloat = 760
        #endif
        let view = content.frame(width: width).fixedSize(horizontal: false, vertical: true)
            .background(dark ? Color.black : Color.white)
            .environment(\.colorScheme, dark ? .dark : .light)
            .environment(AppModel())
            .environment(AttachmentImageStore(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore()))
        #if os(iOS)
        let host = UIHostingController(rootView: view)
        host.safeAreaRegions = []
        let size = host.sizeThatFits(in: CGSize(width: width, height: 2400))
        let window = UIWindow(frame: CGRect(origin: .zero, size: size))
        window.overrideUserInterfaceStyle = dark ? .dark : .light
        window.rootViewController = host
        window.isHidden = false
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()
        try await Task.sleep(for: .seconds(1))
        let image = UIGraphicsImageRenderer(size: size).image { _ in
            host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true)
        }
        window.isHidden = true
        let png = try XCTUnwrap(image.pngData())
        let suffix = "-iphone.png"
        #else
        let host = NSHostingView(rootView: view)
        host.frame.size = host.fittingSize
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        window.contentView = host
        window.orderFrontRegardless()
        try await Task.sleep(for: .seconds(1))
        let bitmap = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: bitmap)
        window.orderOut(nil)
        let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        let suffix = "-mac.png"
        #endif
        XCTAssertGreaterThan(png.count, 1_000, "\(file) looks empty")
        let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        attachment.name = file
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["ORBIT_MODEL_SHOTS_DIR"] {
            try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent(file + suffix))
        }
    }
}

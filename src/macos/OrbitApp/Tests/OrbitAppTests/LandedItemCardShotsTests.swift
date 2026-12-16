import OrbitKit
import SwiftUI
import XCTest
#if os(iOS)
@testable import Orbit
#else
@testable import OrbitApp
#endif

@MainActor
final class LandedItemCardShotsTests: XCTestCase {
    func testLandedItemCard() throws {
        let single = try card(subject: "Replacement gate: a storage proof that the old generation's storage daemon is gone",
                              sessionLink: XCTUnwrap(URL(string: "orbit-session:1TtLoginRedirectRun01")))
        try capture(single, named: "single")
        try capture(card(subject: "5 tasks", sessionLink: nil), named: "group")
        #if os(iOS)
        try capture(single.environment(\.dynamicTypeSize, .accessibility2), named: "accessibility2")
        #endif
        try capture(single, named: "dark", scheme: .dark)
    }

    private func card(subject: String, sessionLink: URL?) throws -> LandedItemCard {
        let since = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-60))
        let json = """
        {"itemId":"4pULanded000000000001","kind":"LANDED_WITHOUT_CONFIRMATION",
         "title":"Reached main without your confirmation: \(subject)",
         "detailLine":"9f8b79ae0797 is on main · recorded by a merge receipt",
         "assignee":"OWNER","assigneeReason":"DEFAULT","waitingSince":"\(since)",
         "taskId":\(sessionLink == nil ? "null" : #""34npLoginRedirect0001""#),
         "sessionId":\(sessionLink == nil ? "null" : #""1TtLoginRedirectRun01""#),
         "delivery":{"state":"NOT_REQUIRED","sessionId":"34nkUBJx4xYwNbGqVojH7","at":null},
         "actions":["ACCEPT","OPEN_TASK_SESSION"],"primaryAction":"ACCEPT",
         "requiredAction":"Accept to keep the change and close this item. To undo the change, use Chat about this to have the coordinator file a revert task."}
        """
        let row = try JSONDecoder().decode(ProjectOpenItemRow.self, from: Data(json.utf8))
        return LandedItemCard(row: row, sessionLink: sessionLink, canAccept: true, sending: false,
                              accept: {}, chat: {})
    }

    private func capture<V: View>(_ card: V, named name: String, scheme: ColorScheme = .light) throws {
        #if os(iOS)
        let platform = "ios"
        let width = UIScreen.main.bounds.width
        let root = card.fixedSize(horizontal: false, vertical: true)
            .padding(12).frame(width: width).background(Color(uiColor: .systemBackground))
            .environment(\.horizontalSizeClass, .compact)
            .environment(\.colorScheme, scheme)
        let host = UIHostingController(rootView: root)
        host.safeAreaRegions = []
        let size = host.sizeThatFits(in: CGSize(width: width, height: 2_000))
        let window = UIWindow(frame: CGRect(origin: .zero, size: size))
        window.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        let image = UIGraphicsImageRenderer(size: size).image { _ in
            host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true)
        }
        let png = try XCTUnwrap(image.pngData())
        #else
        let platform = "macos"
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)
        let root = card.fixedSize(horizontal: false, vertical: true)
            .padding(16).frame(width: 680).background(Color(nsColor: .windowBackgroundColor))
            .environment(\.colorScheme, scheme)
            .environment(\.controlActiveState, .key)
        let host = NSHostingView(rootView: root)
        host.frame.size = host.fittingSize
        let window = KeyWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        host.layoutSubtreeIfNeeded()
        let bitmap = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: bitmap)
        let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        #endif
        XCTAssertGreaterThan(png.count, 1_000)
        let filename = "\(platform)-\(name).png"
        let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        attachment.name = filename
        attachment.lifetime = .keepAlways
        add(attachment)
        if let output = ProcessInfo.processInfo.environment["LANDING_CARD_SHOTS_DIR"] {
            let directory = URL(fileURLWithPath: output, isDirectory: true)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try png.write(to: directory.appendingPathComponent(filename))
        }
    }
}

#if os(macOS)
private final class KeyWindow: NSWindow {
    override var canBecomeKey: Bool { true }
}
#endif

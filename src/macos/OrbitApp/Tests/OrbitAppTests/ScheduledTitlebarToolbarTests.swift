#if os(macOS)
import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// The real `MainView`, opened on Scheduled, in a titled window whose toolbar SwiftUI manages, as the app's WindowGroup
/// does. The unified-titlebar hook (`WebWindowChrome`) once installed its own `orbit.unifiedTitlebar` NSToolbar, and a page
/// that also asked SwiftUI for a toolbar item trapped the process ("Trace/BPT trap: 5"), as Scheduled's Chat item did.
/// Main 973c69d913 lets SwiftUI own the toolbar; this keeps Scheduled opening under it without a trap. The window's
/// picture goes to `src/macos/build/evidence/scheduled-titlebar/` (or `$ORBIT_SHOTS_DIR`).
@MainActor
final class ScheduledTitlebarToolbarTests: XCTestCase {
    private var dir: URL {
        if let env = ProcessInfo.processInfo.environment["ORBIT_SHOTS_DIR"] {
            let out = URL(fileURLWithPath: env)
            try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
            return out
        }
        var d = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: d.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = d.appendingPathComponent("src/macos/build/evidence/scheduled-titlebar")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            d = d.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }

    func testScheduledOpensUnderTheUnifiedTitlebarToolbar() async throws {
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)
        let zone = TimeZone.current.identifier
        let schedule = ScheduleView(id: "sch-nightly", title: "Nightly ledger comparison",
                                    intent: "Every day at 02:00 compare the ledger", rule: .daily(time: "02:00"),
                                    timezone: zone, workspaceId: "ws1", workspaceName: "storefront-web",
                                    envelope: ScheduleEnvelope(workspaceId: "ws1", accessLevel: "LAND", runsPerWeek: 7),
                                    nextDueAt: ISO8601DateFormatter().string(from: Date().addingTimeInterval(6 * 3600)))
        let list = #"{"schedules":[\#(String(decoding: try JSONEncoder().encode(schedule), as: UTF8.self))],"runs":[],"waitingTasks":[]}"#
        let stub = try ShotsStubServer(routes: [
            "/api/schedules": Data(list.utf8),
            "/api/schedules/drafts": Data(#"{"drafts":[]}"#.utf8),
            "/api/agents": Data(#"[{"id":"ws1","name":"storefront-web","runnerId":"r1"}]"#.utf8),
        ])
        let url = try await stub.start()
        defer { stub.stop() }
        let app = AppModel()
        app.configureForShots(url)   // opens Scheduled
        XCTAssertEqual(app.selectedSection, .scheduled)

        let controller = NSHostingController(rootView: MainView().environment(app).frame(minWidth: 820, minHeight: 520))
        controller.sceneBridgingOptions = [.toolbars, .title]
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 720),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                              backing: .buffered, defer: false)
        window.contentViewController = controller
        window.setContentSize(NSSize(width: 1100, height: 720))
        window.makeKeyAndOrderFront(nil)
        // Long enough for the hook's deferred pass, the page's reads and SwiftUI's toolbar update to run.
        for _ in 0..<40 {
            window.contentView?.layoutSubtreeIfNeeded()
            // Sleep, not spin the run loop: the views' reads resume on the main actor, which a spinning test holds.
            try await Task.sleep(nanoseconds: 150_000_000)
        }

        // The unified titlebar is kept, and SwiftUI owns its toolbar (main 973c69d913): no hand-made toolbar replaces it.
        XCTAssertNotNil(window.toolbar)
        XCTAssertNotEqual(window.toolbar?.identifier, NSToolbar.Identifier("orbit.unifiedTitlebar"))
        XCTAssertEqual(window.toolbarStyle, .unified)
        XCTAssertEqual(app.scheduled?.schedules.count, 1, "the page read the stub's list")

        let frame = try XCTUnwrap(window.contentView?.superview ?? window.contentView)
        let rep = try XCTUnwrap(frame.bitmapImageRepForCachingDisplay(in: frame.bounds))
        frame.cacheDisplay(in: frame.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try png.write(to: dir.appendingPathComponent("scheduled-titlebar-1100x720.png"))
        print("Shot written to \(dir.path); requests: \(stub.requests)")
        window.orderOut(nil)
    }
}
#endif

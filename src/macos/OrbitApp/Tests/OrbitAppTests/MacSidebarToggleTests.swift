#if os(macOS)
import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Measures the single stationary shell-level `SidebarToggleButton` across open sidebar, collapsed rail, and Settings
/// in both windowed and fullscreen modes, verifies title-bar hit testing at y < 38, and writes before/after PNGs.
@MainActor
final class MacSidebarToggleTests: XCTestCase {

    private var outDir: URL {
        if let env = ProcessInfo.processInfo.environment["ORBIT_SHOTS_DIR"], !env.isEmpty {
            let out = URL(fileURLWithPath: env)
            try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
            return out
        }
        var d = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: d.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = d.appendingPathComponent("src/macos/build/evidence/sidebar-toggle")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            d = d.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }

    private func pump(_ seconds: Double) async throws {
        let steps = max(1, Int(seconds / 0.1))
        for _ in 0..<steps {
            try await Task.sleep(nanoseconds: 100_000_000)
        }
    }

    private func findToggleViews(in root: NSView) -> [NSView] {
        var result: [NSView] = []
        var queue: [NSView] = [root]
        while !queue.isEmpty {
            let view = queue.removeFirst()
            if view.identifier?.rawValue == "orbit.sidebarToggleDragArea", !view.isHiddenOrHasHiddenAncestor {
                result.append(view)
            }
            queue.append(contentsOf: view.subviews)
        }
        return result
    }

    private func topDownWindowFrame(of view: NSView, in window: NSWindow) -> CGRect {
        let rect = view.convert(view.bounds, to: nil)
        let contentHeight = window.contentView?.bounds.height ?? window.frame.height
        return CGRect(x: rect.minX, y: contentHeight - rect.maxY, width: rect.width, height: rect.height)
    }

    private func sendClick(in window: NSWindow, atTopDown point: CGPoint) throws {
        let contentHeight = window.contentView?.bounds.height ?? window.frame.height
        let windowPoint = NSPoint(x: point.x, y: contentHeight - point.y)
        let down = try XCTUnwrap(NSEvent.mouseEvent(
            with: .leftMouseDown, location: windowPoint, modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
            context: nil, eventNumber: 0, clickCount: 1, pressure: 1
        ))
        let up = try XCTUnwrap(NSEvent.mouseEvent(
            with: .leftMouseUp, location: windowPoint, modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime + 0.02, windowNumber: window.windowNumber,
            context: nil, eventNumber: 0, clickCount: 1, pressure: 0
        ))
        window.sendEvent(down)
        window.sendEvent(up)
    }

    private func saveShot(_ name: String, in window: NSWindow) throws {
        guard let frame = window.contentView?.superview ?? window.contentView,
              let rep = frame.bitmapImageRepForCachingDisplay(in: frame.bounds) else { return }
        frame.cacheDisplay(in: frame.bounds, to: rep)
        windowBarDrawLights(of: window, into: rep)
        if let png = rep.representation(using: .png, properties: [:]) {
            try png.write(to: outDir.appendingPathComponent("\(name).png"))
        }
    }

    func testStationaryToggleFrameAcrossStatesWindowedAndFullScreenAndClickBelow38() async throws {
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)

        let defaults = UserDefaults.standard
        let savedSidebar = defaults.object(forKey: "shell.sidebarVisible")
        defaults.set(true, forKey: "shell.sidebarVisible")
        defer {
            if let savedSidebar { defaults.set(savedSidebar, forKey: "shell.sidebarVisible") }
            else { defaults.removeObject(forKey: "shell.sidebarVisible") }
        }

        let stub = try ShotsStubServer(routes: [
            "/api/agents": Data(#"[{"id":"ws1","name":"orbit-ws01","runnerId":"r1"}]"#.utf8),
            "/api/sessions": Data("[]".utf8),
        ])
        let url = try await stub.start()
        defer { stub.stop() }

        let app = AppModel()
        app.configureForShots(url)
        app.selectedSection = .agents
        app.selectedAgentID = "ws1"

        let controller = NSHostingController(rootView: MainView().environment(app).frame(minWidth: 820, minHeight: 520))
        controller.sceneBridgingOptions = [.toolbars, .title]
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1100, height: 720),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.collectionBehavior.insert(.fullScreenPrimary)
        window.contentViewController = controller
        window.setContentSize(NSSize(width: 1100, height: 720))
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }

        try await pump(0.6)
        window.contentView?.layoutSubtreeIfNeeded()

        let contentView = try XCTUnwrap(window.contentView)

        func measureSingleToggle(_ label: String) throws -> CGRect {
            window.contentView?.layoutSubtreeIfNeeded()
            let views = findToggleViews(in: contentView)
            XCTAssertEqual(views.count, 1, "\(label): expected exactly one shell-level SidebarToggleButton")
            return topDownWindowFrame(of: try XCTUnwrap(views.first), in: window)
        }

        // 1. Windowed: open sidebar -> rail (via real click at y < 38) -> Settings
        let openWindowed = try measureSingleToggle("windowed-open")
        XCTAssertEqual(openWindowed.minX, 75, accuracy: 0.5)
        XCTAssertEqual(openWindowed.minY, 16, accuracy: 0.5)
        XCTAssertEqual(openWindowed.width, 28, accuracy: 0.5)
        XCTAssertEqual(openWindowed.height, 28, accuracy: 0.5)
        XCTAssertGreaterThanOrEqual(openWindowed.minX - MacChromeLayout.trafficLightsMaxX, 8, "8pt clear of zoom button")
        try saveShot("toggle-windowed-open", in: window)

        // Click at y = 22 (< 38) to verify title-bar hit testing reaches the toggle and collapses to rail.
        try sendClick(in: window, atTopDown: CGPoint(x: openWindowed.midX, y: 22))
        try await pump(0.5)
        XCTAssertFalse(defaults.bool(forKey: "shell.sidebarVisible"), "click at y < 38 must toggle sidebar to collapsed rail")

        let railWindowed = try measureSingleToggle("windowed-rail")
        XCTAssertEqual(railWindowed.minX, openWindowed.minX, accuracy: 0.5)
        XCTAssertEqual(railWindowed.minY, openWindowed.minY, accuracy: 0.5)
        XCTAssertEqual(railWindowed.size.width, openWindowed.size.width, accuracy: 0.5)
        XCTAssertEqual(railWindowed.size.height, openWindowed.size.height, accuracy: 0.5)
        try saveShot("toggle-windowed-rail", in: window)

        app.selectedSection = .settings
        try await pump(0.4)
        let settingsCollapsedWindowed = try measureSingleToggle("windowed-settings-collapsed")
        XCTAssertEqual(settingsCollapsedWindowed.minX, openWindowed.minX, accuracy: 0.5)
        XCTAssertEqual(settingsCollapsedWindowed.minY, openWindowed.minY, accuracy: 0.5)
        try saveShot("toggle-windowed-settings", in: window)

        // Reopen sidebar via click at y = 22 (< 38)
        try sendClick(in: window, atTopDown: CGPoint(x: settingsCollapsedWindowed.midX, y: 22))
        try await pump(0.5)
        XCTAssertTrue(defaults.bool(forKey: "shell.sidebarVisible"), "click at y < 38 must reopen sidebar")
        let settingsOpenWindowed = try measureSingleToggle("windowed-settings-open")
        XCTAssertEqual(settingsOpenWindowed.minX, openWindowed.minX, accuracy: 0.5)
        XCTAssertEqual(settingsOpenWindowed.minY, openWindowed.minY, accuracy: 0.5)

        // Before/after collapse and reopen on the main workspace view
        app.selectedSection = .agents
        try await pump(0.4)
        let reopenedWindowed = try measureSingleToggle("windowed-reopened")
        XCTAssertEqual(reopenedWindowed.minX, openWindowed.minX, accuracy: 0.5)
        XCTAssertEqual(reopenedWindowed.minY, openWindowed.minY, accuracy: 0.5)
        try saveShot("toggle-windowed-reopened", in: window)

        // 2. Fullscreen: open sidebar -> rail -> Settings, finishing every fullscreen transition

        var simulatedFullScreen = false
        window.toggleFullScreen(nil)
        for _ in 0..<40 where !window.styleMask.contains(.fullScreen) { try await pump(0.15) }
        if window.styleMask.contains(.fullScreen) {
            try await pump(1.0)
        } else {
            simulatedFullScreen = true
            NotificationCenter.default.post(name: NSWindow.willEnterFullScreenNotification, object: window)
            NotificationCenter.default.post(name: NSWindow.didEnterFullScreenNotification, object: window)
            try await pump(0.5)
        }
        defer {
            if simulatedFullScreen {
                NotificationCenter.default.post(name: NSWindow.willExitFullScreenNotification, object: window)
                NotificationCenter.default.post(name: NSWindow.didExitFullScreenNotification, object: window)
            } else if window.styleMask.contains(.fullScreen) {
                window.toggleFullScreen(nil)
                let deadline = Date().addingTimeInterval(6)
                while window.styleMask.contains(.fullScreen), Date() < deadline {
                    RunLoop.main.run(until: Date().addingTimeInterval(0.1))
                }
            }
        }

        let openFS = try measureSingleToggle("fullscreen-open")
        XCTAssertEqual(openFS.minX, 14, accuracy: 0.5)
        XCTAssertEqual(openFS.minY, 16, accuracy: 0.5)
        XCTAssertEqual(openFS.width, 28, accuracy: 0.5)
        XCTAssertEqual(openFS.height, 28, accuracy: 0.5)
        try saveShot("toggle-fullscreen-open", in: window)

        NotificationCenter.default.post(name: .orbitToggleMacSidebar, object: nil)
        try await pump(0.5)
        let railFS = try measureSingleToggle("fullscreen-rail")
        XCTAssertEqual(railFS.minX, openFS.minX, accuracy: 0.5)
        XCTAssertEqual(railFS.minY, openFS.minY, accuracy: 0.5)
        try saveShot("toggle-fullscreen-rail", in: window)

        app.selectedSection = .settings
        try await pump(0.4)
        let settingsFS = try measureSingleToggle("fullscreen-settings")
        XCTAssertEqual(settingsFS.minX, openFS.minX, accuracy: 0.5)
        XCTAssertEqual(settingsFS.minY, openFS.minY, accuracy: 0.5)
        try saveShot("toggle-fullscreen-settings", in: window)

        print("MacSidebarToggleTests frames (fullscreen=\(simulatedFullScreen ? "simulated" : "real")): "
              + "windowedOpen=\(openWindowed) windowedRail=\(railWindowed) "
              + "windowedSettingsCollapsed=\(settingsCollapsedWindowed) windowedSettingsOpen=\(settingsOpenWindowed) "
              + "windowedReopened=\(reopenedWindowed) "
              + "fsOpen=\(openFS) fsRail=\(railFS) fsSettings=\(settingsFS)")
    }
}
#endif

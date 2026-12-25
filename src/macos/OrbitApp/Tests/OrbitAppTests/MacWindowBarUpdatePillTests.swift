#if os(macOS)
import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// The real `MainView` in a titled window, its update state driven through none → available → downloading → ready the
/// way Sparkle's delegate callbacks drive it (`UpdaterModel`'s `ChannelDelegate`): no pill, then "Update Available",
/// whose click opens Sparkle's window, then "Downloading update", then "Restart to Update", whose click runs Sparkle's
/// install-and-relaunch block. The pill sits on the grey bar, centred on y = 30, left of the right-hand panel toggle.
/// Light and dark PNGs of the three bars land in `$ORBIT_SHOTS_DIR` (default `src/macos/build/evidence/update-pill/`,
/// gitignored).
@MainActor
final class MacWindowBarUpdatePillTests: XCTestCase {
    private var outDir: URL {
        if let env = ProcessInfo.processInfo.environment["ORBIT_SHOTS_DIR"], !env.isEmpty {
            let out = URL(fileURLWithPath: env)
            try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
            return out
        }
        var d = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: d.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = d.appendingPathComponent("src/macos/build/evidence/update-pill")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            d = d.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }

    private func pump(_ seconds: Double) async throws {
        let steps = max(1, Int(seconds / 0.15))
        for _ in 0..<steps { try await Task.sleep(nanoseconds: 150_000_000) }
    }

    /// Window top-down frame of the first view in the window whose identifier is `id`.
    private func frame(of id: NSUserInterfaceItemIdentifier, in window: NSWindow) -> CGRect? {
        guard let root = window.contentView?.superview ?? window.contentView else { return nil }
        var queue: [NSView] = [root]
        while !queue.isEmpty {
            let view = queue.removeFirst()
            if view.identifier == id, !view.isHiddenOrHasHiddenAncestor {
                let r = view.convert(view.bounds, to: nil)
                return CGRect(x: r.minX, y: window.frame.height - r.maxY, width: r.width, height: r.height)
            }
            queue.append(contentsOf: view.subviews)
        }
        return nil
    }

    /// Window bottom-up point of a top-down point.
    private func windowPoint(_ p: CGPoint, in window: NSWindow) -> NSPoint {
        NSPoint(x: p.x, y: window.frame.height - p.y)
    }

    private func click(at p: CGPoint, in window: NSWindow) {
        let location = windowPoint(p, in: window)
        for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
            guard let event = NSEvent.mouseEvent(with: type, location: location, modifierFlags: [],
                                                 timestamp: ProcessInfo.processInfo.systemUptime,
                                                 windowNumber: window.windowNumber, context: nil,
                                                 eventNumber: 0, clickCount: 1, pressure: type == .leftMouseDown ? 1 : 0)
            else { continue }
            window.sendEvent(event)
        }
    }

    /// The model's copy and transitions, as Sparkle's callbacks move them.
    func testUpdateStatusFollowsSparkleCallbacks() {
        let status = AppUpdateStatus()
        XCTAssertEqual(status.phase, .none)
        XCTAssertNil(status.phase.title)

        var shown = 0
        status.showUpdate = { shown += 1 }
        status.pillClicked()
        XCTAssertEqual(shown, 0, "no update, nothing to show")
        status.updateFound()
        XCTAssertEqual(status.phase, .available)
        XCTAssertEqual(status.phase.title, "Update Available")
        status.pillClicked()
        XCTAssertEqual(shown, 1, "the available action opens Sparkle's window")
        status.updateStopped()
        XCTAssertEqual(status.phase, .none, "a skipped or postponed version leaves no pill")

        status.updateFound()
        status.downloadStarted()
        XCTAssertEqual(status.phase, .downloading)
        XCTAssertEqual(status.phase.title, "Downloading update")
        status.updateStopped()
        XCTAssertEqual(status.phase, .none, "a failed or cancelled download leaves no pill")

        var installs = 0
        status.downloadStarted()
        status.readyToInstall { installs += 1 }
        XCTAssertEqual(status.phase, .ready)
        XCTAssertEqual(status.phase.title, "Restart to Update")
        status.updateFound()
        status.updateStopped()
        XCTAssertEqual(status.phase, .ready, "the update cycle ending keeps a ready update")
        status.downloadStarted()
        XCTAssertEqual(status.phase, .ready)
        status.pillClicked()
        XCTAssertEqual(installs, 1, "the ready action runs Sparkle's install-and-relaunch block")
        status.installing()
        XCTAssertEqual(status.phase, .none)
        status.pillClicked()
        XCTAssertEqual(installs, 1, "nothing to install once Sparkle is installing")
    }

    func testUpdatePillOnTheWindowBarThroughEveryPhase() async throws {
        for dark in [false, true] {
            try await drive(dark: dark)
        }
    }

    private func drive(dark: Bool) async throws {
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)
        let stub = try ShotsStubServer(routes: [
            "/api/agents": Data(#"[{"id":"ws1","name":"orbit-ws01","runnerId":"r1"}]"#.utf8),
            "/api/sessions": Data("[]".utf8),
        ])
        let url = try await stub.start()
        defer { stub.stop() }
        let app = AppModel()
        app.configureForShots(url)
        func select() {
            app.selectedSection = .agents
            app.selectedAgentID = "ws1"
        }
        select()

        let status = AppUpdateStatus()
        var installs = 0
        var shown = 0
        status.showUpdate = { shown += 1 }
        let controller = NSHostingController(rootView: MainView().environment(app).environment(status)
            .frame(minWidth: 820, minHeight: 520))
        controller.sceneBridgingOptions = [.toolbars, .title]
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 720),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        window.contentViewController = controller
        window.setContentSize(NSSize(width: 1100, height: 720))
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }
        try await pump(2)
        select()
        try await pump(1.5)

        let mode = dark ? "dark" : "light"
        let pillID = MacWindowBarUpdatePill.dragAreaID
        let toggleID = NSUserInterfaceItemIdentifier("orbit.windowBarRightPanelDragArea")
        var report: [String] = []

        // None: no pill, and the bar between search and the right-panel toggle stays blank.
        XCTAssertNil(frame(of: pillID, in: window), "\(mode): no update, no pill")
        let toggle = try XCTUnwrap(frame(of: toggleID, in: window), "\(mode): the right-panel toggle is on the bar")
        report.append("\(mode) none: pill=nil toggle=\(toggle)")

        for (phase, copy) in [(AppUpdateStatus.Phase.available, "Update Available"),
                              (.downloading, "Downloading update"),
                              (.ready, "Restart to Update")] {
            switch phase {
            case .available: status.updateFound()
            case .downloading: status.downloadStarted()
            default: status.readyToInstall { installs += 1 }
            }
            try await pump(0.9)
            window.contentView?.layoutSubtreeIfNeeded()
            let name = "\(phase)-\(mode)"
            XCTAssertEqual(status.phase, phase)
            XCTAssertEqual(status.phase.title, copy, "\(name): the pill's copy")

            let pill = try XCTUnwrap(frame(of: pillID, in: window), "\(name): the pill shows")
            let toggleNow = try XCTUnwrap(frame(of: toggleID, in: window))
            XCTAssertEqual(pill.midY, MacChromeLayout.horizonCenterY, accuracy: 1, "\(name): pill centred on y = 30")
            XCTAssertGreaterThanOrEqual(pill.minY, MacChromeLayout.windowBarTop, "\(name): pill on the bar")
            XCTAssertLessThanOrEqual(pill.maxY, MacChromeLayout.panelTop, "\(name): pill above the panels")
            XCTAssertLessThanOrEqual(pill.maxX, toggleNow.minX, "\(name): pill left of the right-panel toggle")
            XCTAssertEqual(toggleNow.minX - pill.maxX, MacChromeLayout.windowBarControlGap, accuracy: 0.5,
                           "\(name): one control gap before the toggle")
            XCTAssertEqual(toggleNow, toggle, "\(name): the toggle does not move for the pill")
            let centre = CGPoint(x: pill.midX, y: pill.midY)
            XCTAssertTrue(MacWindowBarDragView.covers(windowPoint(centre, in: window), in: window),
                          "\(name): the title bar lets a press on the pill through to it")
            report.append("\(name): copy=\"\(copy)\" pill=\(pill) toggle=\(toggleNow)")

            let picture = try XCTUnwrap(window.contentView?.superview ?? window.contentView)
            let rep = try XCTUnwrap(picture.bitmapImageRepForCachingDisplay(in: picture.bounds))
            picture.cacheDisplay(in: picture.bounds, to: rep)
            windowBarDrawLights(of: window, into: rep)
            try XCTUnwrap(rep.representation(using: .png, properties: [:]))
                .write(to: outDir.appendingPathComponent("\(name).png"))

            if phase == .available {
                click(at: centre, in: window)
                try await pump(0.5)
                XCTAssertEqual(shown, 1, "\(name): a click on the available pill opens Sparkle's window")
            } else if phase == .downloading {
                click(at: centre, in: window)
                try await pump(0.3)
                XCTAssertEqual(installs, 0, "\(name): the downloading pill installs nothing")
            } else {
                click(at: centre, in: window)
                try await pump(0.5)
                XCTAssertEqual(installs, 1, "\(name): a click on the ready pill runs Sparkle's install-and-relaunch")
                report.append("\(name): click at \(centre) -> installs=\(installs)")
            }
        }

        status.installing()
        try await pump(0.6)
        XCTAssertNil(frame(of: pillID, in: window), "\(mode): installing clears the pill")
        print(report.joined(separator: "\n"))
        try (report.joined(separator: "\n") + "\n")
            .write(to: outDir.appendingPathComponent("report-\(mode).txt"), atomically: true, encoding: .utf8)
    }
}
#endif

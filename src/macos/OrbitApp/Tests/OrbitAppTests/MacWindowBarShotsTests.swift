#if os(macOS)
import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// The real `MainView` on the sessions + chat view, in a titled window as the app's WindowGroup opens it, on one window
/// bar (project "macOS one window bar", layout A): the traffic lights, the session list's head and the conversation's
/// head on the 44pt grey bar (center_y = 30pt), every white card from y = 52pt. Three layouts, light and dark: windowed
/// with the 56pt rail, windowed with the sidebar open, and fullscreen with the rail. PNGs land in `$ORBIT_SHOTS_DIR`
/// (default `src/macos/build/evidence/window-bar/`, gitignored). Run alone: `swift test --filter MacWindowBarShotsTests`.
@MainActor
final class MacWindowBarShotsTests: XCTestCase {
    private enum Layout: String, CaseIterable {
        case rail = "windowed-rail"
        case sidebar = "windowed-sidebar"
        case fullScreen = "fullscreen-rail"
    }

    private var outDir: URL {
        if let env = ProcessInfo.processInfo.environment["ORBIT_SHOTS_DIR"], !env.isEmpty {
            let out = URL(fileURLWithPath: env)
            try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
            return out
        }
        var d = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: d.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = d.appendingPathComponent("src/macos/build/evidence/window-bar")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            d = d.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }

    private func repoRoot() -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("scripts/acceptance").path) { break }
            dir = dir.deletingLastPathComponent()
        }
        return dir
    }

    /// A session row the server would send, from the three-state fixture, in workspace `ws1` and in no project.
    private func session(_ id: String, _ title: String, minutesAgo: Double) throws -> [String: Any] {
        let url = repoRoot().appendingPathComponent("scripts/acceptance/session-three-state-check/fixture.json")
        let rows = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [[String: Any]])
        var p = try XCTUnwrap(rows[4]["payload"] as? [String: Any])   // a finished turn, idle
        let at = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-minutesAgo * 60))
        p["id"] = id
        p["title"] = title
        p["agentId"] = "ws1"
        p["engine"] = "claude"
        p["lastTurnAt"] = at
        p["updatedAt"] = at
        p["createdAt"] = at
        p["lifecycleState"] = "OPEN"
        for key in ["projectId", "projectMembership", "taskId", "project", "task"] { p[key] = nil }
        return p
    }

    private func routes() throws -> [String: Data] {
        let sessions = [
            try session("S1", "Session prep time on orbit-ws02", minutesAgo: 2),
            try session("S2", "Fix the landing check on main", minutesAgo: 25),
            try session("S3", "Drive upload stalls on large folders", minutesAgo: 70),
            try session("S4", "Release notes for 0.1.300", minutesAgo: 60 * 26),
        ]
        let turns = [
            ("Why does session prep take so long on orbit-ws02?",
             "The engine waits on the worktree checkout: 38 s of the 41 s before the first token. I traced it to a full "
                + "fetch of every branch; fetching only the session's branch brings it to 4 s."),
            ("Good. Make that change and run the runner tests.",
             "Done: the runner fetches the one branch, and the 212 runner tests pass."),
        ]
        var events: [String] = []
        var seq = 0
        for (i, turn) in turns.enumerated() {
            seq += 1
            events.append(#"{"seq":\#(seq),"type":"user","turnId":"t\#(i)","payload":{"text":"\#(turn.0)"}}"#)
            seq += 1
            events.append(#"{"seq":\#(seq),"type":"assistant","turnId":"t\#(i)","payload":{"text":"\#(turn.1)"}}"#)
        }
        let page = #"{"events":[\#(events.joined(separator: ","))],"hasMore":false}"#
        return [
            "/api/agents": Data(#"[{"id":"ws1","name":"orbit-ws01","runnerId":"r1"}]"#.utf8),
            "/api/sessions": try JSONSerialization.data(withJSONObject: sessions),
            "/api/sessions/S1": try JSONSerialization.data(withJSONObject: sessions[0]),
            "/api/sessions/S1/events/page": Data(page.utf8),
        ]
    }

    // MARK: measuring the live window

    /// Window top-down frame of an accessibility element (screen coordinates are bottom-up).
    private func windowFrame(_ screenRect: NSRect, in window: NSWindow) -> CGRect {
        CGRect(x: screenRect.minX - window.frame.minX, y: window.frame.maxY - screenRect.maxY,
               width: screenRect.width, height: screenRect.height)
    }

    /// Every element of the window's accessibility tree whose label, title or value is `text`, as window frames.
    private func elements(named text: String, in window: NSWindow) -> [CGRect] {
        guard let root = window.contentView else { return [] }
        var found: [CGRect] = []
        var queue: [Any] = [root]
        var visited = 0
        while !queue.isEmpty && visited < 20_000 {
            let node = queue.removeFirst()
            visited += 1
            guard let element = node as? NSAccessibilityProtocol else { continue }
            let names = [element.accessibilityLabel(), element.accessibilityTitle(), element.accessibilityValue() as? String]
            if names.contains(where: { $0 == text }) {
                found.append(windowFrame(element.accessibilityFrame(), in: window))
            }
            queue.append(contentsOf: element.accessibilityChildren() ?? [])
        }
        return found
    }

    /// The traffic lights' window top-down frames.
    private func lights(in window: NSWindow) -> [CGRect] {
        [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton].compactMap { type in
            guard let button = window.standardWindowButton(type), !button.isHidden, button.window != nil else { return nil }
            let r = button.convert(button.bounds, to: nil)   // window coordinates, bottom-up
            return CGRect(x: r.minX, y: window.frame.height - r.maxY, width: r.width, height: r.height)
        }
    }

    private func pump(_ seconds: Double) async throws {
        let steps = max(1, Int(seconds / 0.15))
        for _ in 0..<steps {
            // Sleep, not spin the run loop: the views' reads resume on the main actor, which a spinning test holds.
            try await Task.sleep(nanoseconds: 150_000_000)
        }
    }

    private func shoot(_ layout: Layout, dark: Bool) async throws {
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)
        let defaults = UserDefaults.standard
        let savedSidebar = defaults.object(forKey: "shell.sidebarVisible")
        defaults.set(layout == .sidebar, forKey: "shell.sidebarVisible")
        defer {
            if let savedSidebar { defaults.set(savedSidebar, forKey: "shell.sidebarVisible") }
            else { defaults.removeObject(forKey: "shell.sidebarVisible") }
        }

        let stub = try ShotsStubServer(routes: try routes())
        let url = try await stub.start()
        defer { stub.stop() }
        let app = AppModel()
        app.configureForShots(url)
        func select() {
            app.selectedSection = .agents
            app.selectedAgentID = "ws1"
            app.selectedAgentSessionID = "S1"
        }
        select()

        let controller = NSHostingController(rootView: MainView().environment(app).frame(minWidth: 820, minHeight: 520))
        controller.sceneBridgingOptions = [.toolbars, .title]
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1100, height: 720),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        window.collectionBehavior.insert(.fullScreenPrimary)
        window.contentViewController = controller
        window.setContentSize(NSSize(width: 1100, height: 720))
        window.makeKeyAndOrderFront(nil)
        try await pump(2)
        select()
        try await pump(3)

        var simulatedFullScreen = false
        if layout == .fullScreen {
            window.toggleFullScreen(nil)
            for _ in 0..<60 where !window.styleMask.contains(.fullScreen) { try await pump(0.15) }
            if window.styleMask.contains(.fullScreen) {
                try await pump(1.5)
            } else {
                // No window server session to go fullscreen in: post the transition the chrome hook listens for, and
                // hide the lights as fullscreen does. The transition is finished below so later tests get key events.
                simulatedFullScreen = true
                NotificationCenter.default.post(name: NSWindow.willEnterFullScreenNotification, object: window)
                NotificationCenter.default.post(name: NSWindow.didEnterFullScreenNotification, object: window)
                for type in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
                    window.standardWindowButton(type)?.isHidden = true
                }
                try await pump(1.5)
            }
        }
        window.contentView?.layoutSubtreeIfNeeded()

        let name = "\(layout.rawValue)-\(dark ? "dark" : "light")\(simulatedFullScreen ? "-simulated" : "")"
        let frame = try XCTUnwrap(window.contentView?.superview ?? window.contentView)
        let rep = try XCTUnwrap(frame.bitmapImageRepForCachingDisplay(in: frame.bounds))
        frame.cacheDisplay(in: frame.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try png.write(to: outDir.appendingPathComponent("\(name).png"))

        // The heads on the bar: the workspace's name (the rightmost one: with the sidebar open its row says it too)
        // and the conversation's title button, both centred on y = 30pt.
        let listHeads = elements(named: "orbit-ws01", in: window).filter { $0.midY < MacChromeLayout.panelTop }
        let listHead = listHeads.max { $0.minX < $1.minX }
        let chatHead = elements(named: "Session settings", in: window).first
        let newSession = elements(named: "New session", in: window).first
        let lightFrames = lights(in: window)
        var report = "\(name): listHead=\(listHead.map { "\($0)" } ?? "nil") chatHead=\(chatHead.map { "\($0)" } ?? "nil")"
        report += " newSession=\(newSession.map { "\($0)" } ?? "nil") lights=\(lightFrames)"
        print(report)
        try report.appending("\n").write(to: outDir.appendingPathComponent("\(name).txt"), atomically: true, encoding: .utf8)

        XCTAssertEqual(try XCTUnwrap(listHead, "\(name): the session list's head").midY,
                       MacChromeLayout.horizonCenterY, accuracy: 1, "\(name): sessions head on the bar")
        XCTAssertEqual(try XCTUnwrap(chatHead, "\(name): the conversation's head").midY,
                       MacChromeLayout.horizonCenterY, accuracy: 1, "\(name): chat head on the bar")
        if let newSession {
            XCTAssertGreaterThanOrEqual(newSession.minY, MacChromeLayout.panelTop, "\(name): the list's body is in its card")
        }
        if layout == .rail, let head = listHead {
            XCTAssertGreaterThan(head.minX, MacChromeLayout.trafficLightsMaxX, "\(name): the head clears the lights")
        }
        if layout != .fullScreen {
            XCTAssertEqual(lightFrames.count, 3, "\(name): the traffic lights show windowed")
            for light in lightFrames {
                XCTAssertEqual(light.midY, MacChromeLayout.horizonCenterY, accuracy: 1, "\(name): lights on the bar")
                XCTAssertLessThan(light.maxY, MacChromeLayout.panelTop, "\(name): no light overlaps a white card")
            }
        }

        if layout == .fullScreen {
            if simulatedFullScreen {
                NotificationCenter.default.post(name: NSWindow.willExitFullScreenNotification, object: window)
                NotificationCenter.default.post(name: NSWindow.didExitFullScreenNotification, object: window)
            } else {
                window.toggleFullScreen(nil)
                for _ in 0..<60 where window.styleMask.contains(.fullScreen) { try await pump(0.15) }
            }
        }
        window.orderOut(nil)
    }

    func testSessionsAndChatOnTheWindowBar() async throws {
        for layout in Layout.allCases {
            for dark in [false, true] {
                try await shoot(layout, dark: dark)
            }
        }
    }
}
#endif

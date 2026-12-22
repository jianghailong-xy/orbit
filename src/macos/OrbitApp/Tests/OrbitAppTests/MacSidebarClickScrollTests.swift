#if os(macOS)
import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

@MainActor
final class MacSidebarClickScrollTests: XCTestCase {

    func testSidebarRowFramesInView() {
        let frames = SidebarRowFrames()
        frames.viewportHeight = 446
        let head = OrbitTokens.Sidebar.groupHeadHeight // 32

        let ws1 = SidebarSelection.agent("ws1")
        let ws12 = SidebarSelection.agent("ws12")
        let ws13 = SidebarSelection.agent("ws13")

        frames.rows[ws1] = CGRect(x: 8, y: head, width: 264, height: 36)
        frames.rows[ws12] = CGRect(x: 8, y: 428, width: 264, height: 36) // maxY = 464 > 446 (partially clipped)
        frames.rows[ws13] = CGRect(x: 8, y: 464, width: 264, height: 36) // off-screen

        XCTAssertTrue(frames.inView(ws1))
        XCTAssertFalse(frames.inView(ws12), "partially clipped bottom row is not wholly in view")
        XCTAssertFalse(frames.inView(ws13), "row below viewport is not in view")
        XCTAssertFalse(frames.inView(.agent("missing")))

        // Row tucked under the sticky group head is not wholly in view.
        frames.rows[ws1] = CGRect(x: 8, y: head - 10, width: 264, height: 36)
        XCTAssertFalse(frames.inView(ws1))
    }

    func testHostedViewLocatorMatchesOwnColumnOverlayAndTable() {
        let root = NSView(frame: NSRect(x: 0, y: 0, width: 1000, height: 600))
        let outerScroll = NSScrollView(frame: NSRect(x: 0, y: 0, width: 1000, height: 600))
        let sidebar = NSScrollView(frame: NSRect(x: 0, y: 0, width: 280, height: 507))
        let sessions = NSScrollView(frame: NSRect(x: 280, y: 0, width: 320, height: 507))
        let sessionsTable = NSTableView(frame: NSRect(x: 0, y: 0, width: 320, height: 507))
        sessions.documentView = sessionsTable

        let frontOverlay = NSScrollView(frame: NSRect(x: 280, y: 0, width: 320, height: 507))
        let hiddenOverlay = NSScrollView(frame: NSRect(x: 280, y: 0, width: 320, height: 507))
        hiddenOverlay.alphaValue = 0

        root.addSubview(outerScroll)
        root.addSubview(sidebar)
        root.addSubview(sessions)
        root.addSubview(frontOverlay)
        root.addSubview(hiddenOverlay)

        let window = NSWindow(
            contentRect: root.frame,
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.contentView = root

        // Sidebar probe has safe-area height 446 (61pt shorter than the 507pt NSScrollView).
        // Must match `sidebar`, never the wider `outerScroll`.
        let sidebarTarget = NSRect(x: 0, y: 61, width: 280, height: 446)
        XCTAssertTrue(MacHostedViewLocator.matchingScrollView(in: root, forWindowRect: sidebarTarget) === sidebar)

        // Middle column has `sessions`, `frontOverlay` (frontmost visible), and `hiddenOverlay` (alpha 0).
        // Must pick the frontmost visible scroll view and ignore the alpha-0 overlay and sibling columns.
        let sessionsTarget = NSRect(x: 280, y: 0, width: 320, height: 507)
        XCTAssertTrue(MacHostedViewLocator.matchingScrollView(in: root, forWindowRect: sessionsTarget) === frontOverlay)

        // Table matcher finds `sessionsTable` for the middle column and returns nil for the sidebar/empty columns.
        XCTAssertTrue(MacHostedViewLocator.matchingTableView(in: root, forWindowRect: sessionsTarget) === sessionsTable)
        XCTAssertNil(MacHostedViewLocator.matchingTableView(in: root, forWindowRect: sidebarTarget))

        // A third column with no matching NSScrollView returns nil rather than hijacking `outerScroll` or a sibling.
        let emptyColumnTarget = NSRect(x: 600, y: 0, width: 400, height: 507)
        XCTAssertNil(MacHostedViewLocator.matchingScrollView(in: root, forWindowRect: emptyColumnTarget))
    }

    private func pump(_ seconds: Double) async throws {
        let steps = max(1, Int(seconds / 0.1))
        for _ in 0..<steps {
            try await Task.sleep(nanoseconds: 100_000_000)
        }
    }

    private func findSidebarScrollView(in root: NSView) -> NSScrollView? {
        var candidates: [NSScrollView] = []
        var queue: [NSView] = [root]
        while !queue.isEmpty {
            let view = queue.removeFirst()
            if let sv = view as? NSScrollView, !sv.isHiddenOrHasHiddenAncestor {
                let frame = sv.convert(sv.bounds, to: nil)
                if frame.minX < 20 && frame.width > 150 && frame.width <= 320 && frame.height > 200 {
                    candidates.append(sv)
                }
            }
            queue.append(contentsOf: view.subviews)
        }
        return candidates.max(by: { $0.frame.height < $1.frame.height })
    }

    func testVisibleWorkspaceSwitchDoesNotScrollAndOffscreenKeyboardSwitchScrolls() async throws {
        let defaults = UserDefaults.standard
        let savedSidebar = defaults.object(forKey: "shell.sidebarVisible")
        defaults.set(true, forKey: "shell.sidebarVisible")
        defer {
            if let savedSidebar { defaults.set(savedSidebar, forKey: "shell.sidebarVisible") }
            else { defaults.removeObject(forKey: "shell.sidebarVisible") }
        }

        let agentsJSON = "[" + (1...23).map { i in
            #"{"id":"ws\#(i)","name":"workspace-\#(String(format: "%02d", i))","runnerId":"r1"}"#
        }.joined(separator: ",") + "]"

        let stub = try ShotsStubServer(routes: [
            "/api/agents": Data(agentsJSON.utf8),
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
            contentRect: NSRect(x: 0, y: 0, width: 1100, height: 1000),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentViewController = controller
        window.setContentSize(NSSize(width: 1100, height: 1000))
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }

        try await pump(0.6)
        window.contentView?.layoutSubtreeIfNeeded()

        let contentView = try XCTUnwrap(window.contentView)
        let scrollView = try XCTUnwrap(findSidebarScrollView(in: contentView))

        // At height 1000, ws13 is wholly inside the viewport: switching from ws1 to ws13 must not scroll.
        XCTAssertEqual(MacScrollPositionLogic.offsetFromTop(in: scrollView), 0, accuracy: 0.5)
        app.openAgent("ws13")
        try await pump(0.3)
        XCTAssertEqual(MacScrollPositionLogic.offsetFromTop(in: scrollView), 0, accuracy: 0.5)

        // Resize to 720 where ws13 is below the bottom edge: returning to ws1 then switching via model/shortcut scrolls ws13 in.
        app.openAgent("ws1")
        window.setContentSize(NSSize(width: 1100, height: 720))
        try await pump(0.4)
        window.contentView?.layoutSubtreeIfNeeded()
        XCTAssertEqual(MacScrollPositionLogic.offsetFromTop(in: scrollView), 0, accuracy: 0.5)

        app.openAgent("ws13")
        try await pump(0.3)
        XCTAssertGreaterThan(MacScrollPositionLogic.offsetFromTop(in: scrollView), 30,
                             "off-screen workspace reached via shortcut/deep link still scrolls into view")
    }

    func testSwitchingWorkspacesDoesNotLetSessionListRestoreHijackSidebarScroll() async throws {
        MacScrollPositionStore.shared.clear()
        defer { MacScrollPositionStore.shared.clear() }

        let defaults = UserDefaults.standard
        let savedSidebar = defaults.object(forKey: "shell.sidebarVisible")
        defaults.set(true, forKey: "shell.sidebarVisible")
        defer {
            if let savedSidebar { defaults.set(savedSidebar, forKey: "shell.sidebarVisible") }
            else { defaults.removeObject(forKey: "shell.sidebarVisible") }
        }

        let agentsJSON = "[" + (1...23).map { i in
            #"{"id":"ws\#(i)","name":"orbit-ws\#(String(format: "%02d", i))","runnerId":"r1"}"#
        }.joined(separator: ",") + "]"
        let sessionsJSON = "[" + [
            #"{"id":"s1","title":"First session","agentId":"ws1","status":"COMPLETED","lifecycleState":"OPEN","createdAt":"2026-12-20T00:00:00Z","updatedAt":"2026-12-20T00:00:00Z"}"#,
            #"{"id":"s13","title":"Thirteenth session","agentId":"ws13","status":"COMPLETED","lifecycleState":"OPEN","createdAt":"2026-12-20T00:00:00Z","updatedAt":"2026-12-20T00:00:00Z"}"#,
        ].joined(separator: ",") + "]"

        let stub = try ShotsStubServer(routes: [
            "/api/agents": Data(agentsJSON.utf8),
            "/api/sessions": Data(sessionsJSON.utf8),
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
            contentRect: NSRect(x: 0, y: 0, width: 1100, height: 1000),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentViewController = controller
        window.setContentSize(NSSize(width: 1100, height: 1000))
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }

        try await pump(0.6)
        window.contentView?.layoutSubtreeIfNeeded()

        let contentView = try XCTUnwrap(window.contentView)
        let sidebarScroll = try XCTUnwrap(findSidebarScrollView(in: contentView))

        // While on ws1, scroll the sidebar down 20pt (would previously be saved under sessions|ws1|open|).
        MacScrollPositionLogic.restoreOffsetFromTop(20, in: sidebarScroll)
        try await pump(0.2)
        XCTAssertEqual(MacScrollPositionLogic.offsetFromTop(in: sidebarScroll), 20, accuracy: 0.5)
        XCTAssertEqual(MacScrollPositionStore.shared.entry(for: "sidebar")?.offsetFromTop ?? -1, 20, accuracy: 0.5,
                       "sidebar's own scroll hook must still attach to the sidebar NSScrollView")
        XCTAssertEqual(MacScrollPositionStore.shared.entry(for: "sessions|ws1|open|")?.offsetFromTop ?? 0, 0, accuracy: 0.5,
                       "session list scroll hook must not record the sidebar's scroll offset")

        // Switch to ws13, scroll the sidebar to 52pt (would previously be saved under sessions|ws13|open|).
        app.openAgent("ws13")
        try await pump(0.4)
        MacScrollPositionLogic.restoreOffsetFromTop(52, in: sidebarScroll)
        try await pump(0.2)
        XCTAssertEqual(MacScrollPositionLogic.offsetFromTop(in: sidebarScroll), 52, accuracy: 0.5)
        XCTAssertEqual(MacScrollPositionStore.shared.entry(for: "sessions|ws13|open|")?.offsetFromTop ?? 0, 0, accuracy: 0.5,
                       "session list scroll hook must not record the sidebar's scroll offset for ws13")

        // Scroll sidebar back to the very top (0pt) so ws1 and ws13 are both fully visible.
        MacScrollPositionLogic.restoreOffsetFromTop(0, in: sidebarScroll)
        try await pump(0.2)
        XCTAssertEqual(MacScrollPositionLogic.offsetFromTop(in: sidebarScroll), 0, accuracy: 0.5)

        // Switching back to ws1 must leave the sidebar at 0pt (not restore 20pt onto the sidebar).
        app.openAgent("ws1")
        try await pump(0.4)
        XCTAssertEqual(MacScrollPositionLogic.offsetFromTop(in: sidebarScroll), 0, accuracy: 0.5,
                       "switching to ws1 must not restore a session-list scroll offset onto the sidebar")

        // Switching back to ws13 must also leave the sidebar at 0pt (not restore 52pt onto the sidebar).
        app.openAgent("ws13")
        try await pump(0.4)
        XCTAssertEqual(MacScrollPositionLogic.offsetFromTop(in: sidebarScroll), 0, accuracy: 0.5,
                       "switching to ws13 must not restore a session-list scroll offset onto the sidebar")
    }
}
#endif

#if os(macOS)
import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

@MainActor
final class MacSidebarClickScrollTests: XCTestCase {

    func testSidebarRowFramesInViewAndClickSuppression() {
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

        // Pointer click suppresses scroll once for the clicked row.
        frames.recordClick(ws12)
        XCTAssertTrue(frames.consumeClick(ws12))
        XCTAssertFalse(frames.consumeClick(ws12), "click token is consumed once")

        // Clicking an already-selected row then stepping via keyboard clears the stale click token.
        frames.recordClick(ws1)
        XCTAssertFalse(frames.consumeClick(ws12))
        XCTAssertFalse(frames.consumeClick(ws1), "mismatch clears any prior pending click")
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
}
#endif

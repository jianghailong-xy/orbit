import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Owner 2026-12-09: unfolding the project sessions column in a window too narrow to dock it widens
/// the window so the column docks beside the conversation, instead of floating over it; folding it
/// gives the width back. Drives a real window through the conversation header's toggle and
/// keeps a window snapshot of each step in `src/macos/build/evidence/project-column-widen`.
@MainActor
final class MacProjectColumnWidenTests: XCTestCase {
    private func pump(_ duration: TimeInterval = 0.3) {
        RunLoop.main.run(until: Date().addingTimeInterval(duration))
    }

    private var evidenceDir: URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = dir.appendingPathComponent("src/macos/build/evidence/project-column-widen")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            dir = dir.deletingLastPathComponent()
        }
        let out = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("project-column-widen")
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }

    private func snapshot(_ name: String, _ window: NSWindow) throws {
        let view = try XCTUnwrap(window.contentView)
        view.layoutSubtreeIfNeeded()
        let rep = try XCTUnwrap(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try png.write(to: evidenceDir.appendingPathComponent("\(name).png"))
        print("SHOT \(name).png window=\(window.frame)")
    }

    /// The `MainView` shell on the Agents section: the sidebar's width of canvas, then `MacPagePanel`.
    private struct Shell: View {
        @State private var roomy = false
        var body: some View {
            HStack(spacing: 0) {
                OrbitTokens.Palette.canvas.frame(width: OrbitTokens.Sidebar.width)
                MacPagePanel(section: .agents, settingsNav: nil, taskSidebarRoomy: $roomy, sidebarVisible: true)
                    .frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity)
            }
            .frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        }
    }

    private struct Fixture {
        let app: AppModel
        let window: NSWindow
        let visible: NSRect
    }

    private func open(width: CGFloat, atRightEdge: Bool = false) throws -> Fixture {
        let defaults = UserDefaults.standard
        defaults.set(320.0, forKey: "orbit.projectColWidth")
        defaults.set(true, forKey: "orbit.projectColumnFolded")

        let app = AppModel()
        app.selectedSection = .agents
        app.selectedAgentID = "agent-1"
        app.selectedAgentSessionID = "session-1"
        app.nav.enterProjectSessions(SessionProjectAddress(projectID: "proj-1", agentID: "agent-1", view: .open))

        _ = NSApplication.shared
        let screen = try XCTUnwrap(NSScreen.main, "no screen: this test needs a logged-in GUI session")
        let visible = screen.visibleFrame
        let size = NSSize(width: width, height: 720)
        let window = NSWindow(contentRect: NSRect(origin: .zero, size: size),
                              styleMask: [.titled, .resizable, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: Shell().environment(app))
        var frame = window.frame
        frame.origin = NSPoint(x: atRightEdge ? visible.maxX - frame.width : visible.minX + 40,
                               y: visible.maxY - frame.height - 40)
        window.setFrame(frame, display: true)
        window.makeKeyAndOrderFront(nil)
        pump(0.5)
        // No logged-in desktop on a runner means no key window; press the button in this one.
        app.macProjectColumnHostWindow = { [weak window] in window }
        return Fixture(app: app, window: window, visible: visible)
    }

    private func pressProjectButton(_ app: AppModel) {
        app.toggleMacProjectColumn(projectID: "proj-1", session: nil)
    }

    override func tearDown() {
        UserDefaults.standard.removeObject(forKey: "orbit.projectColWidth")
        UserDefaults.standard.removeObject(forKey: "orbit.projectColumnFolded")
        super.tearDown()
    }

    func testOpeningTheColumnInANarrowWindowWidensItAndDocksTheColumn() throws {
        let f = try open(width: 1100)
        defer { f.window.orderOut(nil) }
        let before = f.window.frame
        XCTAssertTrue(f.app.macProjectColumnVisibility.crowds, "1100pt is too narrow to dock the column")
        try snapshot("1-narrow-folded", f.window)

        pressProjectButton(f.app)
        pump()
        try snapshot("2-opened-window-widened", f.window)
        XCTAssertGreaterThan(f.window.frame.width, before.width, "opening the column must widen the window")
        XCTAssertEqual(f.window.frame.minX, before.minX, accuracy: 0.5, "the window grows to the right")
        XCTAssertNotNil(f.app.macProjectColumnAddress, "the column is open")
        XCTAssertFalse(f.app.macProjectColumnOverlay, "the column docks beside the conversation, not over it")
        XCTAssertFalse(f.app.macProjectColumnVisibility.crowds, "the widened window has room for the column")

        pressProjectButton(f.app)
        pump()
        try snapshot("3-closed-window-restored", f.window)
        XCTAssertNil(f.app.macProjectColumnAddress, "the column is folded")
        XCTAssertEqual(f.window.frame, before, "folding gives the width back")
    }

    func testAtTheScreensRightEdgeTheWindowSlidesLeft() throws {
        let f = try open(width: 1100, atRightEdge: true)
        defer { f.window.orderOut(nil) }
        let before = f.window.frame
        pressProjectButton(f.app)
        pump()
        try snapshot("4-right-edge-slid-left", f.window)
        XCTAssertGreaterThan(f.window.frame.width, before.width)
        XCTAssertLessThan(f.window.frame.minX, before.minX, "the window slides left")
        XCTAssertLessThanOrEqual(f.window.frame.maxX, f.visible.maxX + 0.5, "the window stays on screen")
        XCTAssertFalse(f.app.macProjectColumnOverlay)
        XCTAssertNotNil(f.app.macProjectColumnAddress)
    }

    func testWithNoRoomToGrowTheColumnStillFloats() throws {
        // A window capped just above its width has no frame that fits, as on a screen too small.
        let f = try open(width: 1100)
        defer { f.window.orderOut(nil) }
        f.window.maxSize = NSSize(width: 1150, height: 10_000)
        let before = f.window.frame
        pressProjectButton(f.app)
        pump()
        try snapshot("5-no-room-floats", f.window)
        XCTAssertEqual(f.window.frame, before, "the window is not resized past what it allows")
        XCTAssertNotNil(f.app.macProjectColumnAddress, "the column still opens")
        XCTAssertTrue(f.app.macProjectColumnOverlay, "with no room the column floats over the conversation")
    }

    func testTheDefaultWindowWidthDocksTheColumnWithoutGrowing() throws {
        // `OrbitApp`'s `.defaultSize(width: 1440, …)`: a first launch has room for the column.
        let f = try open(width: 1440)
        defer { f.window.orderOut(nil) }
        XCTAssertFalse(f.app.macProjectColumnVisibility.crowds, "the default window has room for the column")
        let before = f.window.frame
        pressProjectButton(f.app)
        pump()
        try snapshot("6-default-width-docked", f.window)
        XCTAssertEqual(f.window.frame, before, "no widening needed at the default width")
        XCTAssertNotNil(f.app.macProjectColumnAddress)
        XCTAssertFalse(f.app.macProjectColumnOverlay)
    }
}

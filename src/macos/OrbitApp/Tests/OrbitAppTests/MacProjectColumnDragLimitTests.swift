import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Owner 2026-12-12: the project sessions column drags to half the window, stopping earlier where
/// the conversation beside it would drop under 480 pt, and never below 480 pt. Drags the column's
/// divider as far left as it goes with real mouse events in a real window and keeps a snapshot of
/// each width in `src/macos/build/evidence/project-column-drag-limit`.
@MainActor
final class MacProjectColumnDragLimitTests: XCTestCase {
    private func pump(_ duration: TimeInterval = 0.3) {
        RunLoop.main.run(until: Date().addingTimeInterval(duration))
    }

    private var evidenceDir: URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = dir.appendingPathComponent("src/macos/build/evidence/project-column-drag-limit")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            dir = dir.deletingLastPathComponent()
        }
        let out = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("project-column-drag-limit")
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

    /// A `swift test` process is not the active app, and `makeKeyAndOrderFront` or `NSApp.activate`
    /// does not make it one, so this window is never key. AppKit then takes each mouse-down as the
    /// click that brings the window forward, and `NSHostingView` declines that click, so the drag
    /// never reached `PanelGapDivider` and the width stayed at 320. Accepting the first click lets
    /// the drag through as it goes through in the app's own key window.
    private final class FirstMouseHostingView<Content: View>: NSHostingView<Content> {
        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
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

    private func open(width: CGFloat) throws -> (AppModel, NSWindow) {
        UserDefaults.standard.set(320.0, forKey: "orbit.projectColWidth")
        UserDefaults.standard.set(false, forKey: "orbit.projectColumnFolded")
        let app = AppModel()
        app.selectedSection = .agents
        app.selectedAgentID = "agent-1"
        app.selectedAgentSessionID = "session-1"
        app.nav.enterProjectSessions(SessionProjectAddress(projectID: "proj-1", agentID: "agent-1", view: .open))

        _ = NSApplication.shared
        let screen = try XCTUnwrap(NSScreen.main, "no screen: this test needs a logged-in GUI session")
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: width, height: 720),
                              styleMask: [.titled, .resizable, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = FirstMouseHostingView(rootView: Shell().environment(app))
        window.setFrameOrigin(NSPoint(x: screen.visibleFrame.minX, y: screen.visibleFrame.maxY - 760))
        window.makeKeyAndOrderFront(nil)
        pump(0.8)
        return (app, window)
    }

    private func mouse(_ type: NSEvent.EventType, _ point: NSPoint, _ window: NSWindow) {
        let event = NSEvent.mouseEvent(with: type, location: point, modifierFlags: [],
                                       timestamp: ProcessInfo.processInfo.systemUptime,
                                       windowNumber: window.windowNumber, context: nil,
                                       eventNumber: 0, clickCount: 1, pressure: type == .leftMouseUp ? 0 : 1)!
        window.sendEvent(event)
    }

    /// Drags the 8 pt gap left of the column (column right edge = content width − 8 pt inset) to x = 40.
    private func dragDividerAllTheWayLeft(_ window: NSWindow, from columnWidth: CGFloat) {
        let contentWidth = window.contentView!.bounds.width
        let start = NSPoint(x: contentWidth - OrbitTokens.Space.panelGap - columnWidth - OrbitTokens.Space.panelGap / 2,
                            y: window.contentView!.bounds.midY)
        mouse(.leftMouseDown, start, window)
        pump(0.05)
        var x = start.x
        while x > 40 {
            x = max(40, x - 40)
            mouse(.leftMouseDragged, NSPoint(x: x, y: start.y), window)
            pump(0.02)
        }
        mouse(.leftMouseUp, NSPoint(x: x, y: start.y), window)
        pump(0.5)
    }

    override func tearDown() {
        UserDefaults.standard.removeObject(forKey: "orbit.projectColWidth")
        UserDefaults.standard.removeObject(forKey: "orbit.projectColumnFolded")
        super.tearDown()
    }

    private func checkDragLimit(windowWidth: CGFloat, name: String) throws {
        let (app, window) = try open(width: windowWidth)
        defer { window.orderOut(nil) }
        let content = try XCTUnwrap(window.contentView).bounds.width
        XCTAssertNotNil(app.macProjectColumnAddress, "the column is open")
        XCTAssertFalse(app.macProjectColumnOverlay, "the column docks at \(content) pt")
        try snapshot("\(name)-1-before-320", window)

        dragDividerAllTheWayLeft(window, from: 320)
        try snapshot("\(name)-2-dragged-to-limit", window)

        let detail = try XCTUnwrap(app.macProjectColumnLastDetailWidth)
        let limit = SessionProjectSheet.columnDragRange(detailWidth: detail, windowWidth: Double(content)).upperBound
        let stored = UserDefaults.standard.double(forKey: "orbit.projectColWidth")
        print("LIMIT \(name) window=\(content) detail=\(detail) halfWindow=\(content / 2) limit=\(limit) stored=\(stored)")
        XCTAssertEqual(stored, limit, accuracy: 1, "dragging all the way left stops at the limit")
        XCTAssertGreaterThan(stored, 480, "the old 480 pt cap no longer holds")
        XCTAssertLessThanOrEqual(stored, Double(content) / 2 + 0.5, "never past half the window")
        XCTAssertGreaterThanOrEqual(detail - stored - 1, SessionProjectSheet.minConversationWidthForColumn - 0.5,
                                    "the conversation keeps 480 pt")
        XCTAssertFalse(app.macProjectColumnOverlay, "the column still docks at its limit")
    }

    /// The conversation's pane is what the 264 pt canvas, the 320 pt session list and their gaps leave, so a 1440 pt
    /// window leaves it 840 pt: the conversation keeps 480 only with the column under its 480 pt
    /// floor, and the floor wins. A 16-inch laptop's 1728 pt leaves it 1128 pt, where keeping the
    /// conversation's 480 pt (column 647) stops the drag before half the window (864) does.
    func testALaptopWindowStopsWhereTheConversationKeeps480() throws {
        try checkDragLimit(windowWidth: 1728, name: "a-1728")
    }

    func testAWideWindowStopsAtHalfTheWindow() throws {
        let screen = try XCTUnwrap(NSScreen.main)
        try checkDragLimit(windowWidth: min(2400, screen.visibleFrame.width), name: "b-wide")
    }
}

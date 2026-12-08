import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Regression tests for shrinking the macOS window from fullscreen:
/// 1. When a wide conversation (e.g. long model name in the composer footer) and a docked right-hand
///    Project Sessions panel are open at fullscreen width, shrinking to a normal or minimum window
///    width must keep the sidebar anchored at x = 0, never overflow the window, and immediately
///    auto-fold the docked project column instead of measuring the overflowing HStack width.
/// 2. `footerMenuChrome()` on macOS must allow the model menu to truncate at narrow pane widths
///    while staying content-sized when space is available.
@MainActor
final class MacWindowShrinkLayoutTests: XCTestCase {
    private func pumpRunLoop(_ duration: TimeInterval = 0.25) {
        RunLoop.main.run(until: Date().addingTimeInterval(duration))
    }

    private final class ProbeBox {
        var sidebarMinX: CGFloat = .nan
        var panelMaxX: CGFloat = .nan
        var rootWidth: CGFloat = .nan
        var toolbarWidth: CGFloat = .nan
        var modelWidthWide: CGFloat = .nan
        var trailingMaxX: CGFloat = .nan
    }

    /// Mirrors the `MainView` + `MacPagePanel` macOS shell hosting a wide detail child (like a
    /// long composer toolbar) beside a docked right-hand Project Sessions panel.
    private struct ShellShrinkHarness: View {
        @Environment(AppModel.self) private var model
        let probe: ProbeBox
        @State private var taskSidebarRoomy = false

        var body: some View {
            HStack(spacing: 0) {
                Color.clear
                    .frame(width: OrbitTokens.Sidebar.width)
                    .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named("window")).minX } action: {
                        probe.sidebarMinX = $0
                    }
                MacPagePanel(
                    section: .agents,
                    settingsNav: nil,
                    taskSidebarRoomy: $taskSidebarRoomy,
                    sidebarVisible: true,
                    showsCollapsedRail: false
                )
                .frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity)
                .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named("window")).maxX } action: {
                    probe.panelMaxX = $0
                }
            }
            .frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: {
                probe.rootWidth = $0
            }
            .coordinateSpace(name: "window")
        }
    }

    func testShrinkingFromFullscreenAutoFoldsProjectColumnAndKeepsShellWithinWindow() {
        let defaults = UserDefaults.standard
        let savedColWidth = defaults.object(forKey: "orbit.projectColWidth")
        let savedFolded = defaults.object(forKey: "orbit.projectColumnFolded")
        defaults.set(320.0, forKey: "orbit.projectColWidth")
        defaults.set(false, forKey: "orbit.projectColumnFolded")
        defer {
            if let savedColWidth { defaults.set(savedColWidth, forKey: "orbit.projectColWidth") }
            else { defaults.removeObject(forKey: "orbit.projectColWidth") }
            if let savedFolded { defaults.set(savedFolded, forKey: "orbit.projectColumnFolded") }
            else { defaults.removeObject(forKey: "orbit.projectColumnFolded") }
        }

        let app = AppModel()
        app.selectedSection = .agents
        app.selectedAgentID = "agent-1"
        app.selectedAgentSessionID = "session-1"
        let address = SessionProjectAddress(projectID: "proj-1", agentID: "agent-1", view: .open)
        app.nav.enterProjectSessions(address)
        app.setMacProjectColumnFolded(false)

        let probe = ProbeBox()
        let initialSize = NSSize(width: 1512, height: 900)
        let host = NSHostingView(rootView: ShellShrinkHarness(probe: probe).environment(app))
        host.frame = NSRect(origin: .zero, size: initialSize)
        host.appearance = NSAppearance(named: .aqua)

        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: initialSize),
            styleMask: [.titled, .resizable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }

        host.layoutSubtreeIfNeeded()
        pumpRunLoop(0.3)

        XCTAssertFalse(app.macProjectColumnVisibility.crowds, "Fullscreen 1512pt should have room for the docked project column")
        XCTAssertNotNil(app.macProjectColumnAddress, "Docked project column should be open at fullscreen width")
        XCTAssertEqual(probe.sidebarMinX, 0, accuracy: 1, "Sidebar must stay anchored at x = 0")
        XCTAssertLessThanOrEqual(probe.panelMaxX, 1512.5, "Panel must stay inside fullscreen window")

        // Shrink from fullscreen to default windowed size (1100pt).
        window.setContentSize(NSSize(width: 1100, height: 720))
        host.layoutSubtreeIfNeeded()
        pumpRunLoop(0.3)

        XCTAssertTrue(app.macProjectColumnVisibility.crowds, "1100pt window must detect crowding and not measure an overflowing HStack")
        XCTAssertNil(app.macProjectColumnAddress, "Docked project column must auto-fold when shrinking from fullscreen to 1100pt")
        XCTAssertEqual(probe.sidebarMinX, 0, accuracy: 1, "Sidebar must not be pushed off the left edge when shrinking to 1100pt")
        XCTAssertLessThanOrEqual(probe.panelMaxX, 1100.5, "Panel must not overflow the right edge at 1100pt")
        XCTAssertLessThanOrEqual(probe.rootWidth, 1100.5, "Root shell width must match the 1100pt window")

        // Shrink further to minimum window width (820pt).
        window.setContentSize(NSSize(width: 820, height: 520))
        host.layoutSubtreeIfNeeded()
        pumpRunLoop(0.3)

        XCTAssertTrue(app.macProjectColumnVisibility.crowds, "820pt window remains crowded")
        XCTAssertNil(app.macProjectColumnAddress, "Project column stays folded at 820pt")
        XCTAssertEqual(probe.sidebarMinX, 0, accuracy: 1, "Sidebar must remain anchored at x = 0 at 820pt")
        XCTAssertLessThanOrEqual(probe.panelMaxX, 820.5, "Panel must remain within 820pt window")
        XCTAssertLessThanOrEqual(probe.rootWidth, 820.5, "Root shell width must match the 820pt window")
    }

    private struct FooterMenuHarness: View {
        let width: CGFloat
        let probe: ProbeBox
        let recordModelWidth: Bool

        var body: some View {
            HStack(spacing: 8) {
                Menu { Button("File") {} } label: {
                    Image(systemName: "plus").frame(width: 32, height: 32)
                }
                .macPlainMenu()

                Menu { Button("Auto") {} } label: {
                    Text("Auto").lineLimit(1)
                }
                .footerMenuChrome()
                .layoutPriority(2)

                Spacer(minLength: 8).layoutPriority(-1)

                Menu { Button("Model") {} } label: {
                    (Text("DeepSeek V4.1 Flash (ModelHub SG)").fontWeight(.semibold)
                        + Text(" ")
                        + Text("Ultra"))
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                .footerMenuChrome()
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: {
                    if recordModelWidth { probe.modelWidthWide = $0 }
                }

                Text("25%").fixedSize()

                Color.blue
                    .frame(width: 32, height: 32)
                    .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named("bar")).maxX } action: {
                        probe.trailingMaxX = $0
                    }
            }
            .padding(.horizontal, 8)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: {
                probe.toolbarWidth = $0
            }
            .frame(width: width, height: 48, alignment: .leading)
            .coordinateSpace(name: "bar")
        }
    }

    func testFooterMenuChromeTruncatesLongModelNameInsteadOfOverflowingNarrowPane() {
        let narrowProbe = ProbeBox()
        let narrowSize = NSSize(width: 360, height: 64)
        let narrowHost = NSHostingView(rootView: FooterMenuHarness(width: 360, probe: narrowProbe, recordModelWidth: false))
        narrowHost.frame = NSRect(origin: .zero, size: narrowSize)

        let narrowWindow = NSWindow(
            contentRect: NSRect(origin: .zero, size: narrowSize),
            styleMask: [.titled],
            backing: .buffered,
            defer: false
        )
        narrowWindow.isReleasedWhenClosed = false
        narrowWindow.contentView = narrowHost
        narrowWindow.makeKeyAndOrderFront(nil)
        defer { narrowWindow.orderOut(nil) }

        narrowHost.layoutSubtreeIfNeeded()
        pumpRunLoop(0.25)

        XCTAssertLessThanOrEqual(narrowProbe.toolbarWidth, 360.5,
                                 "Composer footer with long model name must shrink to fit a 360pt pane instead of overflowing")
        XCTAssertLessThanOrEqual(narrowProbe.trailingMaxX, 360.5,
                                 "Send/Stop button must stay inside the 360pt composer footer")

        let wideProbe = ProbeBox()
        let wideSize = NSSize(width: 680, height: 64)
        let wideHost = NSHostingView(rootView: FooterMenuHarness(width: 680, probe: wideProbe, recordModelWidth: true))
        wideHost.frame = NSRect(origin: .zero, size: wideSize)

        let wideWindow = NSWindow(
            contentRect: NSRect(origin: .zero, size: wideSize),
            styleMask: [.titled],
            backing: .buffered,
            defer: false
        )
        wideWindow.isReleasedWhenClosed = false
        wideWindow.contentView = wideHost
        wideWindow.makeKeyAndOrderFront(nil)
        defer { wideWindow.orderOut(nil) }

        wideHost.layoutSubtreeIfNeeded()
        pumpRunLoop(0.25)

        XCTAssertGreaterThan(wideProbe.modelWidthWide, 180,
                             "Long model label should keep its natural readable width when space is available")
        XCTAssertLessThan(wideProbe.modelWidthWide, 420,
                          "Model menu must stay content-sized rather than stretching across the Spacer")
    }
}

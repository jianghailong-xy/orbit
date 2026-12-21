import AppKit
import SwiftUI
import XCTest
@testable import OrbitApp

@MainActor
final class MacChromeLayoutTests: XCTestCase {
    func testUnifiedHorizonAndFullscreenClearanceGeometry() {
        // Unified center_y = 30pt inside the invariant 8pt-inset 44pt header band; body starts at 52pt.
        XCTAssertEqual(OrbitTokens.Space.panelGap + MacChromeLayout.panelHeaderHeight / 2, MacChromeLayout.horizonCenterY)
        XCTAssertEqual(OrbitTokens.Space.panelGap + MacChromeLayout.panelHeaderHeight, MacChromeLayout.sidebarTopBarHeight)
        XCTAssertEqual(MacChromeLayout.toggleTopY + MacChromeLayout.toggleSize / 2, MacChromeLayout.horizonCenterY)

        // Windowed vs fullscreen stationary toggle x-origin (8pt clear of zoom at x = 67pt; no traffic lights in
        // fullscreen) and open sidebar trailing action spacing (`[🔍] · 10pt trailing`).
        XCTAssertEqual(MacChromeLayout.toggleLeading(fullScreen: false), 75)
        XCTAssertEqual(MacChromeLayout.toggleLeading(fullScreen: true), 14)
        XCTAssertEqual(MacChromeLayout.toggleLeadingWindowed - MacChromeLayout.trafficLightsMaxX, 8)
        XCTAssertEqual(MacChromeLayout.sidebarTopBarActionGap, 4)
        XCTAssertEqual(MacChromeLayout.sidebarTopBarTrailingInset, 10)

        // The collapsed (Settings) clearance clears the toggle + 8pt gap in both windowed & fullscreen.
        XCTAssertEqual(
            OrbitTokens.Space.panelGap + MacChromeLayout.collapsedHeaderLeadingWindowed,
            MacChromeLayout.toggleLeadingWindowed + MacChromeLayout.toggleSize + 8
        )
        XCTAssertEqual(
            OrbitTokens.Space.panelGap + MacChromeLayout.collapsedHeaderLeadingFullScreen,
            MacChromeLayout.toggleLeadingFullScreen + MacChromeLayout.toggleSize + 8
        )

        // The window bar is chrome: 8pt of canvas above it at every text size, so its centre stays on y = 30pt under ⌘+ / ⌘−.
        XCTAssertEqual(MacChromeLayout.windowBarTop, 8)
        XCTAssertEqual(MacChromeLayout.windowBarTop + MacChromeLayout.windowBarHeight / 2, MacChromeLayout.horizonCenterY)

        // Centered max-width pages: a window-bar head starts where the centered column does (`macWindowBarHead` then
        // moves it only as far as the chrome's clearance needs), so it never over-indents on a wide window.
        XCTAssertEqual(MacChromeLayout.centeredColumnLeading(containerWidth: 1400, maxColumnWidth: 900, horizontalPadding: 32), 250)
        XCTAssertEqual(MacChromeLayout.centeredColumnLeading(containerWidth: 804, maxColumnWidth: 900, horizontalPadding: 32), 32)
        XCTAssertEqual(MacChromeLayout.centeredColumnLeading(containerWidth: 0, maxColumnWidth: 900, horizontalPadding: 32), 32)
        // Settings (its 880 column, the title 24 inside it) and Storage (`.infinity`: the panel's whole width).
        XCTAssertEqual(MacChromeLayout.centeredColumnLeading(containerWidth: 1084, maxColumnWidth: 880, horizontalPadding: 0,
                                                             innerLeading: 24), 126)
        XCTAssertEqual(MacChromeLayout.centeredColumnLeading(containerWidth: 1084, maxColumnWidth: .infinity, horizontalPadding: 0,
                                                             innerLeading: 24), 24)
    }

    /// One window bar (project "macOS one window bar", layout A): the collapsed rail is the web's 56pt windowed and
    /// fullscreen alike, every white card starts at y = 52pt under the 44pt bar, and the leftmost column's bar row
    /// clears the traffic lights (x 13…67pt) beside the rail.
    func testWindowBarGeometryRailAndPanelTop() {
        XCTAssertEqual(MacChromeLayout.railWidth(fullScreen: false), 56)
        XCTAssertEqual(MacChromeLayout.railWidth(fullScreen: true), 56)
        XCTAssertEqual(MacChromeLayout.windowBarHeight, 44)
        XCTAssertEqual(MacChromeLayout.panelTop, 52)
        XCTAssertEqual(OrbitTokens.Space.panelGap + MacChromeLayout.windowBarHeight, MacChromeLayout.panelTop)
        XCTAssertEqual(OrbitTokens.Space.panelGap + MacChromeLayout.windowBarHeight / 2, MacChromeLayout.horizonCenterY)
        // The lights' centres (20/40/60) and 14pt width put their right edge at 67, above the bar, never over a card.
        XCTAssertEqual(MacChromeLayout.trafficLightsMaxX, 60 + 7)
        XCTAssertLessThan(MacChromeLayout.horizonCenterY + 7, MacChromeLayout.panelTop)

        // The leftmost column's bar row: 55pt into the panel beside the windowed rail (x = 111pt, 8pt clear of the
        // stationary toggle at x = 75..103pt), nothing to clear with the sidebar open or the rail in fullscreen (where
        // the 56pt rail already clears x = 14..42pt), and the toggle's clearance in Settings.
        XCTAssertEqual(MacChromeLayout.windowBarLeadingClearance(railShown: true, collapsed: false, fullScreen: false), 55)
        XCTAssertGreaterThan(MacChromeLayout.railWidth(fullScreen: false)
                                + MacChromeLayout.windowBarLeadingClearance(railShown: true, collapsed: false, fullScreen: false),
                             MacChromeLayout.trafficLightsMaxX)
        XCTAssertEqual(
            MacChromeLayout.railWidth(fullScreen: false)
                + MacChromeLayout.windowBarLeadingClearance(railShown: true, collapsed: false, fullScreen: false),
            MacChromeLayout.toggleLeadingWindowed + MacChromeLayout.toggleSize + 8
        )
        XCTAssertEqual(MacChromeLayout.windowBarLeadingClearance(railShown: true, collapsed: false, fullScreen: true), 0)
        XCTAssertEqual(MacChromeLayout.windowBarLeadingClearance(railShown: false, collapsed: false, fullScreen: false), 0)
        XCTAssertEqual(MacChromeLayout.windowBarLeadingClearance(railShown: false, collapsed: true, fullScreen: false), 103)
        XCTAssertEqual(MacChromeLayout.windowBarLeadingClearance(railShown: false, collapsed: true, fullScreen: true), 42)
    }

    private final class BarProbe {
        var listHead: CGRect = .null
        var chatHead: CGRect = .null
        var listBody: CGRect = .null
        var chatBody: CGRect = .null
        var plainBody: CGRect = .null
    }

    /// The panel as `MacPagePanel` lays it out under the shell: 8pt of canvas, then the panel whose card is clipped from
    /// the window bar down, a list column and a chat column that head themselves on the bar, and a column that does not.
    private struct WindowBarHarness: View {
        let probe: BarProbe
        let clearance: CGFloat
        let railWidth: CGFloat

        private func probed(_ store: @escaping (CGRect) -> Void) -> some View {
            Color.clear.onGeometryChange(for: CGRect.self) { $0.frame(in: .named("window")) } action: { store($0) }
        }

        var body: some View {
            HStack(spacing: 0) {
                Color.clear.frame(width: railWidth)
                HStack(spacing: 0) {
                    VStack(spacing: 0) {
                        Text("orbit-ws01").font(.orbitHeader)
                            .background { probed { probe.listHead = $0 } }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .macWindowBarHead(leading: OrbitTokens.Space.sessionColGutter, leftmost: true)
                        Color.clear.background { probed { probe.listBody = $0 } }
                    }
                    .macWindowBarColumn()
                    .frame(width: 300)
                    VStack(spacing: 0) {
                        Text("Session prep time").font(.orbitHeader)
                            .background { probed { probe.chatHead = $0 } }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .macWindowBarHead(leading: OrbitTokens.Space.paneGutter)
                        Color.clear.background { probed { probe.chatBody = $0 } }
                    }
                    .macWindowBarColumn()
                    VStack(spacing: 0) {
                        Color.clear.background { probed { probe.plainBody = $0 } }
                    }
                    .macWindowBarColumn()
                    .frame(width: 200)
                }
                .clipShape(MacWindowBarPanelShape())
                .background { MacPanelSurface().padding(.top, MacChromeLayout.windowBarHeight) }
                .padding(.top, OrbitTokens.Space.panelGap)
                .padding(.trailing, OrbitTokens.Space.panelGap)
                .padding(.bottom, OrbitTokens.Space.panelGap)
            }
            .environment(\.macWindowBarLeadingClearance, clearance)
            .coordinateSpace(name: "window")
        }
    }

    func testWindowBarHeadsCentreOnThirtyAndBodiesStartAtThePanelTop() {
        for railShown in [true, false] {
            let probe = BarProbe()
            let clearance = MacChromeLayout.windowBarLeadingClearance(railShown: railShown, collapsed: false, fullScreen: false)
            let rail = railShown ? MacChromeLayout.railWidth(fullScreen: false) : 280
            let size = NSSize(width: 1100, height: 720)
            let host = NSHostingView(rootView: WindowBarHarness(probe: probe, clearance: clearance, railWidth: rail)
                .frame(width: size.width, height: size.height))
            host.frame = NSRect(origin: .zero, size: size)
            let window = NSWindow(contentRect: host.frame, styleMask: [.titled, .fullSizeContentView],
                                  backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.contentView = host
            window.orderFrontRegardless()
            defer { window.orderOut(nil) }
            host.layoutSubtreeIfNeeded()
            RunLoop.main.run(until: Date().addingTimeInterval(0.3))
            host.layoutSubtreeIfNeeded()

            XCTAssertEqual(probe.listHead.midY, MacChromeLayout.horizonCenterY, accuracy: 1, "sessions head on the bar")
            XCTAssertEqual(probe.chatHead.midY, MacChromeLayout.horizonCenterY, accuracy: 1, "chat head on the bar")
            XCTAssertEqual(probe.listBody.minY, MacChromeLayout.panelTop, accuracy: 0.5, "list body starts at the card's top")
            XCTAssertEqual(probe.chatBody.minY, MacChromeLayout.panelTop, accuracy: 0.5, "chat body starts at the card's top")
            XCTAssertEqual(probe.plainBody.minY, MacChromeLayout.panelTop, accuracy: 0.5,
                           "a column without a bar head starts at the card's top, nothing of it on the bar")
            if railShown {
                XCTAssertGreaterThan(probe.listHead.minX, MacChromeLayout.trafficLightsMaxX,
                                     "beside the windowed rail the sessions head clears the traffic lights")
                XCTAssertEqual(probe.listHead.minX, rail + clearance, accuracy: 0.5)
            } else {
                XCTAssertEqual(probe.listHead.minX, rail + OrbitTokens.Space.sessionColGutter, accuracy: 0.5)
            }
            XCTAssertEqual(probe.chatHead.minX, rail + 300 + OrbitTokens.Space.paneGutter, accuracy: 0.5)
        }
    }

    func testWebWindowChromeAnchorsTrafficLightsAtHorizonCenterYInWindowedMode() {
        let size = NSSize(width: 1100, height: 720)
        let host = NSHostingView(rootView: Color.clear.frame(width: size.width, height: size.height).orbitWebWindowChrome())
        host.frame = NSRect(origin: .zero, size: size)

        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }

        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))

        XCTAssertEqual(window.toolbarStyle, .unified)
        XCTAssertNotNil(window.toolbar, "SwiftUI should attach the unified NSToolbar for WebWindowChromeModifier")
        XCTAssertNotEqual(window.toolbar?.identifier, NSToolbar.Identifier("orbit.unifiedTitlebar"),
                          "WebWindowChrome must never install a manual NSToolbar behind SwiftUI")
        XCTAssertEqual(window.toolbar?.showsBaselineSeparator, false)

        let close = try? XCTUnwrap(window.standardWindowButton(.closeButton))
        let mini = try? XCTUnwrap(window.standardWindowButton(.miniaturizeButton))
        let zoom = try? XCTUnwrap(window.standardWindowButton(.zoomButton))
        XCTAssertNotNil(close)
        XCTAssertNotNil(mini)
        XCTAssertNotNil(zoom)

        if let close, let mini, let zoom, let superview = close.superview {
            XCTAssertGreaterThanOrEqual(superview.bounds.height, 44, "Unified toolbar titlebar must be tall enough so traffic lights at cy=30pt are never clipped")
            XCTAssertEqual(close.frame.midX, 20, accuracy: 1)
            XCTAssertEqual(mini.frame.midX, 40, accuracy: 1)
            XCTAssertEqual(zoom.frame.midX, 60, accuracy: 1)

            let centerFromTop = superview.isFlipped
                ? close.frame.midY
                : superview.bounds.height - close.frame.midY
            XCTAssertEqual(centerFromTop, MacChromeLayout.horizonCenterY, accuracy: 1.0)
        }
    }

    func testWebWindowChromeDetachesUnifiedToolbarForFullScreenAndRestoresOnExit() {
        let size = NSSize(width: 1100, height: 720)
        var reportedFullScreen: Bool?
        var transitions: [Bool] = []
        let host = NSHostingView(rootView: Color.clear.frame(width: size.width, height: size.height).orbitWebWindowChrome(
            onFullScreenChange: { reportedFullScreen = $0 },
            onFullScreenTransition: { transitions.append($0) }
        ))
        host.frame = NSRect(origin: .zero, size: size)

        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        defer {
            // AppKit hears the posted `willEnterFullScreen` too, and one that never gets its
            // `didEnterFullScreen` leaves the test process mid-transition: from then on AppKit drops
            // the key events later tests send (MacComposerHistoryTests' arrow keys reached no text
            // view). Close that transition once the chrome hook has left the window, so the hook's
            // callbacks this test checks see only the sequence above.
            window.contentView = nil
            NotificationCenter.default.post(name: NSWindow.didEnterFullScreenNotification, object: window)
            window.orderOut(nil)
        }

        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))

        XCTAssertNotNil(window.toolbar)
        XCTAssertNotEqual(window.toolbar?.identifier, NSToolbar.Identifier("orbit.unifiedTitlebar"))
        let windowedFrame = window.frame

        // Entering fullscreen omits the SwiftUI toolbar spacer so SwiftUI detaches the empty unified
        // NSToolbar cleanly and macOS does not pin an opaque white NSToolbarFullScreenWindow bar.
        NotificationCenter.default.post(name: NSWindow.willEnterFullScreenNotification, object: window)
        RunLoop.main.run(until: Date().addingTimeInterval(0.1))

        XCTAssertNil(window.toolbar, "Unified toolbar must be detached while entering or in fullscreen")
        XCTAssertEqual(reportedFullScreen, true)
        XCTAssertEqual(transitions, [true])

        // SwiftUI re-renders while entering fullscreen must not re-attach the toolbar.
        host.rootView = Color.clear.frame(width: size.width, height: size.height).orbitWebWindowChrome(
            onFullScreenChange: { reportedFullScreen = $0 },
            onFullScreenTransition: { transitions.append($0) }
        )
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.1))
        XCTAssertNil(window.toolbar, "SwiftUI updates during fullscreen must not re-attach the unified toolbar")

        // Exiting fullscreen restores the SwiftUI-owned unified toolbar without shifting window frame and re-anchors traffic lights.
        NotificationCenter.default.post(name: NSWindow.willExitFullScreenNotification, object: window)
        NotificationCenter.default.post(name: NSWindow.didExitFullScreenNotification, object: window)
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))

        XCTAssertNotNil(window.toolbar)
        XCTAssertNotEqual(window.toolbar?.identifier, NSToolbar.Identifier("orbit.unifiedTitlebar"))
        XCTAssertEqual(window.toolbarStyle, .unified)
        XCTAssertEqual(window.frame, windowedFrame)
        XCTAssertEqual(reportedFullScreen, false)
        XCTAssertEqual(transitions, [true, true, false])

        if let close = window.standardWindowButton(.closeButton), let superview = close.superview {
            XCTAssertGreaterThanOrEqual(superview.bounds.height, 44)
            XCTAssertEqual(close.frame.midX, 20, accuracy: 1)
            let centerFromTop = superview.isFlipped
                ? close.frame.midY
                : superview.bounds.height - close.frame.midY
            XCTAssertEqual(centerFromTop, MacChromeLayout.horizonCenterY, accuracy: 1.0)
        } else {
            XCTFail("Expected close button with titlebar superview after exiting fullscreen")
        }
    }

    /// A page's own toolbar item keeps the NSToolbar attached after the chrome drops its spacer; in fullscreen
    /// AppKit would pin that toolbar as an opaque white strip, so the whole window toolbar must be hidden.
    func testWebWindowChromeHidesChildToolbarInFullScreen() {
        let size = NSSize(width: 1100, height: 720)
        let host = NSHostingView(rootView: Color.clear
            .frame(width: size.width, height: size.height)
            .toolbar { ToolbarItem(placement: .primaryAction) { Button("Chat") {} } }
            .orbitWebWindowChrome())
        host.frame = NSRect(origin: .zero, size: size)

        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        defer {
            // Close the posted transition (see the test above) so later tests still receive key events.
            window.contentView = nil
            NotificationCenter.default.post(name: NSWindow.didEnterFullScreenNotification, object: window)
            window.orderOut(nil)
        }

        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        XCTAssertEqual(window.toolbar?.isVisible, true)

        NotificationCenter.default.post(name: NSWindow.willEnterFullScreenNotification, object: window)
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        XCTAssertNotEqual(window.toolbar?.isVisible, true,
                          "A page's toolbar item must not leave a visible toolbar (white strip) in fullscreen")

        NotificationCenter.default.post(name: NSWindow.willExitFullScreenNotification, object: window)
        NotificationCenter.default.post(name: NSWindow.didExitFullScreenNotification, object: window)
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        XCTAssertEqual(window.toolbar?.isVisible, true)
    }

    /// A page opened while already in fullscreen makes SwiftUI attach a new toolbar; it must be hidden too.
    func testWebWindowChromeHidesToolbarOfPageOpenedInFullScreen() {
        struct Host: View {
            let showChildToolbar: Bool
            var body: some View {
                Color.clear
                    .frame(width: 1100, height: 720)
                    .toolbar {
                        if showChildToolbar {
                            ToolbarItem(placement: .primaryAction) { Button("Chat") {} }
                        }
                    }
                    .orbitWebWindowChrome()
            }
        }

        let size = NSSize(width: 1100, height: 720)
        let host = NSHostingView(rootView: Host(showChildToolbar: false))
        host.frame = NSRect(origin: .zero, size: size)
        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        defer {
            // Close the posted transition (see the tests above) so later tests still receive key events.
            window.contentView = nil
            NotificationCenter.default.post(name: NSWindow.didEnterFullScreenNotification, object: window)
            window.orderOut(nil)
        }
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))

        NotificationCenter.default.post(name: NSWindow.willEnterFullScreenNotification, object: window)
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        XCTAssertNil(window.toolbar)

        host.rootView = Host(showChildToolbar: true)
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        XCTAssertEqual(window.toolbar?.isVisible, false, "The page's toolbar is attached, and hidden")

        NotificationCenter.default.post(name: NSWindow.willExitFullScreenNotification, object: window)
        NotificationCenter.default.post(name: NSWindow.didExitFullScreenNotification, object: window)
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
        XCTAssertEqual(window.toolbar?.isVisible, true)
    }

    func testWebWindowChromeSupportsChildToolbarTogglesWithoutCrashing() {
        struct Host: View {
            let showChildToolbar: Bool
            let size: NSSize
            var body: some View {
                Color.clear
                    .frame(width: size.width, height: size.height)
                    .toolbar {
                        if showChildToolbar {
                            ToolbarItem(placement: .primaryAction) {
                                Button("Chat") {}
                            }
                        }
                    }
                    .orbitWebWindowChrome()
            }
        }

        let size = NSSize(width: 1100, height: 720)
        let host = NSHostingView(rootView: Host(showChildToolbar: false, size: size))
        host.frame = NSRect(origin: .zero, size: size)

        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }

        for showChild in [false, true, false, true] {
            host.rootView = Host(showChildToolbar: showChild, size: size)
            host.layoutSubtreeIfNeeded()
            RunLoop.main.run(until: Date().addingTimeInterval(0.15))

            XCTAssertNotNil(window.toolbar)
            XCTAssertEqual(window.toolbarStyle, .unified)
            if let close = window.standardWindowButton(.closeButton), let superview = close.superview {
                XCTAssertGreaterThanOrEqual(superview.bounds.height, 44)
                XCTAssertEqual(close.frame.midX, 20, accuracy: 1)
                let centerFromTop = superview.isFlipped
                    ? close.frame.midY
                    : superview.bounds.height - close.frame.midY
                XCTAssertEqual(centerFromTop, MacChromeLayout.horizonCenterY, accuracy: 1.0)
            } else {
                XCTFail("Expected traffic lights while showChildToolbar=\(showChild)")
            }
        }
    }
}

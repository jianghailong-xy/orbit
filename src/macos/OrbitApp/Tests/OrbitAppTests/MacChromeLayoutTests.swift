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

        // Windowed vs fullscreen collapsed reopen toggle x-origin (no traffic lights in fullscreen)
        // and open sidebar trailing action spacing (`[🔍] 4pt [◧] · 10pt trailing`).
        XCTAssertEqual(MacChromeLayout.toggleLeading(fullScreen: false), 78)
        XCTAssertEqual(MacChromeLayout.toggleLeading(fullScreen: true), 20)
        XCTAssertEqual(MacChromeLayout.sidebarTopBarActionGap, 4)
        XCTAssertEqual(MacChromeLayout.sidebarTopBarTrailingInset, 10)

        // Leftmost column Row 1 leading clearance inside the 8pt card:
        // Expanded always uses natural padding; collapsed clears toggle + 8pt gap in both windowed & fullscreen.
        XCTAssertEqual(MacChromeLayout.headerLeading(collapsed: false, fullScreen: false), 20)
        XCTAssertEqual(MacChromeLayout.headerLeading(collapsed: false, fullScreen: true), 20)
        XCTAssertEqual(MacChromeLayout.headerLeading(collapsed: true, fullScreen: false), 106)
        XCTAssertEqual(MacChromeLayout.headerLeading(collapsed: true, fullScreen: true), 48)
        XCTAssertEqual(
            OrbitTokens.Space.panelGap + MacChromeLayout.collapsedHeaderLeadingWindowed,
            MacChromeLayout.toggleLeadingWindowed + MacChromeLayout.toggleSize + 8
        )
        XCTAssertEqual(
            OrbitTokens.Space.panelGap + MacChromeLayout.collapsedHeaderLeadingFullScreen,
            MacChromeLayout.toggleLeadingFullScreen + MacChromeLayout.toggleSize + 8
        )

        // Centered max-width pages: indent only when narrow enough to overlap chrome.
        XCTAssertEqual(
            MacChromeLayout.centeredRowExtraLeading(
                collapsed: true, fullScreen: false, containerWidth: 1400, maxColumnWidth: 900, horizontalPadding: 32
            ),
            0
        )
        XCTAssertEqual(
            MacChromeLayout.centeredRowExtraLeading(
                collapsed: true, fullScreen: false, containerWidth: 804, maxColumnWidth: 900, horizontalPadding: 32
            ),
            74
        )
        XCTAssertEqual(
            MacChromeLayout.centeredRowExtraLeading(
                collapsed: true, fullScreen: true, containerWidth: 804, maxColumnWidth: 900, horizontalPadding: 32
            ),
            16
        )
        XCTAssertEqual(
            MacChromeLayout.centeredRowExtraLeading(
                collapsed: true, fullScreen: true, containerWidth: 1084, maxColumnWidth: 900, horizontalPadding: 32
            ),
            0
        )
        // Settings (maxWidth 860, innerLeading 36)
        XCTAssertEqual(
            MacChromeLayout.centeredRowExtraLeading(
                collapsed: true, fullScreen: false, containerWidth: 1084, maxColumnWidth: 860, horizontalPadding: 0, innerLeading: 36
            ),
            0
        )
        XCTAssertEqual(
            MacChromeLayout.centeredRowExtraLeading(
                collapsed: true, fullScreen: false, containerWidth: 804, maxColumnWidth: 860, horizontalPadding: 0, innerLeading: 36
            ),
            70
        )
        XCTAssertEqual(
            MacChromeLayout.centeredRowExtraLeading(
                collapsed: true, fullScreen: true, containerWidth: 804, maxColumnWidth: 860, horizontalPadding: 0, innerLeading: 36
            ),
            12
        )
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
            XCTAssertEqual(close.frame.minX, 20, accuracy: 0.5)
            XCTAssertEqual(mini.frame.minX, 40, accuracy: 0.5)
            XCTAssertEqual(zoom.frame.minX, 60, accuracy: 0.5)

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
            XCTAssertEqual(close.frame.minX, 20, accuracy: 0.5)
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
                XCTAssertEqual(close.frame.minX, 20, accuracy: 0.5)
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

import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Verifies the macOS composer's `PlanUsageIndicator` and `ContextWindowIndicator`:
/// - full clickable pill target (`>= 24pt` tall, including padding around the 4pt progress bar),
/// - opens `OrbitHoverPopover` directly on hover (with no redundant `OrbitTooltip`),
/// - pins on click when open from hover, toggles closed on a second click, and dismisses cleanly,
/// - renders crisp Light and Dark floating callout popovers above the composer footer.
@MainActor
final class PlanUsageIndicatorClickTests: XCTestCase {

    override func tearDown() {
        OrbitHoverPopoverController.shared.mouseLocationProvider = { NSEvent.mouseLocation }
        OrbitHoverPopoverController.shared.dismiss()
        OrbitTooltipController.shared.hide()
        super.tearDown()
    }

    private var evidenceDir: URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = dir.appendingPathComponent("src/macos/build/evidence/plan-usage-popover")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            dir = dir.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }

    private func sampleUsage() throws -> PlanUsageSnapshot {
        let json = """
        {"provider": "antigravity", "buckets": [
          {"id": "gemini-weekly", "window": "weekly", "remainingFraction": 0.33, "resetTime": "2026-12-16T01:45:00Z"},
          {"id": "gemini-5h", "window": "5h", "remainingFraction": 0.88, "resetTime": "2026-12-12T06:45:00Z"},
          {"id": "3p-weekly", "window": "weekly", "remainingFraction": 0.72, "resetTime": "2026-12-16T01:45:00Z"}]}
        """
        return try JSONDecoder().decode(PlanUsageSnapshot.self, from: Data(json.utf8))
    }

    private func sendClick(in window: NSWindow, at windowPoint: NSPoint) throws {
        let down = try XCTUnwrap(NSEvent.mouseEvent(
            with: .leftMouseDown,
            location: windowPoint,
            modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime,
            windowNumber: window.windowNumber,
            context: nil,
            eventNumber: 1,
            clickCount: 1,
            pressure: 1.0
        ))
        let up = try XCTUnwrap(NSEvent.mouseEvent(
            with: .leftMouseUp,
            location: windowPoint,
            modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime + 0.02,
            windowNumber: window.windowNumber,
            context: nil,
            eventNumber: 2,
            clickCount: 1,
            pressure: 0.0
        ))
        window.sendEvent(down)
        window.sendEvent(up)
    }

    private func findAnchorViews(in view: NSView) -> [OrbitHoverPopoverAnchorView] {
        var found: [OrbitHoverPopoverAnchorView] = []
        if let anchor = view as? OrbitHoverPopoverAnchorView {
            found.append(anchor)
        }
        for subview in view.subviews {
            found.append(contentsOf: findAnchorViews(in: subview))
        }
        return found
    }

    private func compositeHoverPopoverShot(
        window: NSWindow,
        host: NSView,
        panel: NSPanel,
        winSize: CGSize,
        filename: String
    ) throws {
        let wf = window.frame
        let canvas = NSImage(size: winSize)
        canvas.lockFocus()
        if let baseRep = host.bitmapImageRepForCachingDisplay(in: host.bounds) {
            host.cacheDisplay(in: host.bounds, to: baseRep)
            baseRep.draw(in: NSRect(origin: .zero, size: winSize))
        }
        if let panelContent = panel.contentView {
            let bounds = panelContent.bounds
            let scale: CGFloat = 2
            if let panelRep = NSBitmapImageRep(
                bitmapDataPlanes: nil,
                pixelsWide: max(1, Int(ceil(bounds.width * scale))),
                pixelsHigh: max(1, Int(ceil(bounds.height * scale))),
                bitsPerSample: 8,
                samplesPerPixel: 4,
                hasAlpha: true,
                isPlanar: false,
                colorSpaceName: .calibratedRGB,
                bytesPerRow: 0,
                bitsPerPixel: 0
            ) {
                panelRep.size = bounds.size
                NSGraphicsContext.saveGraphicsState()
                if let ctx = NSGraphicsContext(bitmapImageRep: panelRep) {
                    NSGraphicsContext.current = ctx
                    NSColor.clear.setFill()
                    bounds.fill()
                    panelContent.displayIgnoringOpacity(bounds, in: ctx)
                }
                NSGraphicsContext.restoreGraphicsState()
                let contentOrigin = window.contentRect(forFrameRect: wf).origin
                let panelScreenOrigin = panel.convertToScreen(panelContent.convert(bounds, to: nil)).origin
                let dest = NSRect(
                    x: panelScreenOrigin.x - contentOrigin.x,
                    y: panelScreenOrigin.y - contentOrigin.y,
                    width: bounds.width,
                    height: bounds.height
                )
                panelRep.draw(in: dest, from: .zero, operation: .sourceOver, fraction: 1.0,
                              respectFlipped: false, hints: nil)
            }
        }
        canvas.unlockFocus()
        if let tiff = canvas.tiffRepresentation,
           let rep = NSBitmapImageRep(data: tiff),
           let png = rep.representation(using: .png, properties: [:]) {
            try png.write(to: evidenceDir.appendingPathComponent(filename))
            XCTAssertGreaterThan(png.count, 1_000, "\(filename) looks empty")
        }
    }

    func testClickingProgressBarAreaOpensAndTogglesHoverPopoverWithoutTooltip() throws {
        _ = NSApplication.shared
        let usage = try sampleUsage()
        let plan = FooterPlanUsage(
            usage: usage,
            model: "gemini-4-neon",
            account: PlanUsageAccount(label: "work@example.com", note: nil),
            resetConsole: nil
        )
        let host = NSHostingView(rootView: PlanUsageIndicator(plan: plan))
        let fitting = host.fittingSize
        XCTAssertGreaterThanOrEqual(fitting.height, 24,
                                    "macOS PlanUsageIndicator pill should be at least 24pt tall (got \(fitting.height))")
        XCTAssertGreaterThanOrEqual(fitting.width, 50,
                                    "macOS PlanUsageIndicator pill should include bar, reading, and horizontal padding")

        let winSize = CGSize(width: 420, height: 480)
        let root = VStack {
            Spacer()
            HStack {
                Spacer()
                PlanUsageIndicator(plan: plan)
                Spacer()
            }
            .padding(.bottom, 20)
        }
        .frame(width: winSize.width, height: winSize.height)

        let windowHost = NSHostingView(rootView: root)
        windowHost.frame = NSRect(origin: .zero, size: winSize)
        let window = NSWindow(
            contentRect: NSRect(x: 200, y: 200, width: winSize.width, height: winSize.height),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = windowHost
        window.makeKeyAndOrderFront(nil)
        defer {
            OrbitHoverPopoverController.shared.dismiss()
            window.orderOut(nil)
        }
        windowHost.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))

        // Hover-open directly via the anchor ID, verifying no OrbitTooltip is shown and panel is non-activating.
        let anchors = findAnchorViews(in: windowHost)
        XCTAssertEqual(anchors.count, 1, "PlanUsageIndicator should register one OrbitHoverPopoverAnchorView")
        let planAnchor = try XCTUnwrap(anchors.first)

        let placement = OrbitHoverPopoverController.shared.showImmediately(id: planAnchor.popoverID, pinned: false, animated: false)
        XCTAssertNotNil(placement)
        XCTAssertNotNil(OrbitHoverPopoverController.shared.activePanel, "Hovering opens the floating popover panel")
        XCTAssertFalse(OrbitHoverPopoverController.shared.pinned, "Hover-opened popover starts unpinned")
        XCTAssertNil(OrbitTooltipController.shared.activePanel, "No redundant OrbitTooltip should appear")

        // Clicking on the vertical padding below the 4pt bar while open from hover pins it instead of closing it.
        let barOffsetPoint = NSPoint(x: winSize.width / 2 - 14, y: 24)
        try sendClick(in: window, at: barOffsetPoint)
        RunLoop.main.run(until: Date().addingTimeInterval(0.15))
        XCTAssertNotNil(OrbitHoverPopoverController.shared.activePanel, "Clicking a hover-opened popover pins it open")
        XCTAssertTrue(OrbitHoverPopoverController.shared.pinned)

        // Clicking a second time toggles the pinned popover closed.
        try sendClick(in: window, at: barOffsetPoint)
        RunLoop.main.run(until: Date().addingTimeInterval(0.15))
        XCTAssertNil(OrbitHoverPopoverController.shared.activePanel, "Clicking a pinned popover closes it")

        // Clicking from closed opens it pinned immediately.
        try sendClick(in: window, at: barOffsetPoint)
        RunLoop.main.run(until: Date().addingTimeInterval(0.15))
        XCTAssertNotNil(OrbitHoverPopoverController.shared.activePanel, "Clicking the bar area from closed opens the popover")
        XCTAssertTrue(OrbitHoverPopoverController.shared.pinned)
    }

    func testSpuriousAnchorExitWhilePointerStaysOnPillDoesNotFlickerOrDismiss() throws {
        _ = NSApplication.shared
        let usage = try sampleUsage()
        let plan = FooterPlanUsage(
            usage: usage,
            model: "gemini-4-neon",
            account: PlanUsageAccount(label: "work@example.com", note: nil),
            resetConsole: nil
        )
        let winSize = CGSize(width: 420, height: 480)
        let root = VStack {
            Spacer()
            HStack {
                Spacer()
                PlanUsageIndicator(plan: plan)
                Spacer()
            }
            .padding(.bottom, 20)
        }
        .frame(width: winSize.width, height: winSize.height)

        let windowHost = NSHostingView(rootView: root)
        windowHost.frame = NSRect(origin: .zero, size: winSize)
        let window = NSWindow(
            contentRect: NSRect(x: 200, y: 200, width: winSize.width, height: winSize.height),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = windowHost
        window.makeKeyAndOrderFront(nil)
        defer {
            OrbitHoverPopoverController.shared.mouseLocationProvider = { NSEvent.mouseLocation }
            OrbitHoverPopoverController.shared.dismiss()
            window.orderOut(nil)
        }
        windowHost.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))

        let planAnchor = try XCTUnwrap(findAnchorViews(in: windowHost).first)
        let anchorScreen = window.convertToScreen(planAnchor.convert(planAnchor.bounds, to: nil))
        let pillCenter = NSPoint(x: anchorScreen.midX, y: anchorScreen.midY)

        // Pin pointer inside the pill, hover-open the popover, then simulate AppKit's spurious
        // anchor mouseExited caused by the child panel's overlapping shadow margin.
        OrbitHoverPopoverController.shared.mouseLocationProvider = { pillCenter }
        OrbitHoverPopoverController.shared.showImmediately(id: planAnchor.popoverID, pinned: false, animated: false)
        let openPanel = try XCTUnwrap(OrbitHoverPopoverController.shared.activePanel)
        // The panel's shadow margin must not reach down over the footer row: there it took the
        // pointer from the pills, and Plan usage and Context opened and closed each other.
        XCTAssertGreaterThanOrEqual(openPanel.frame.minY, anchorScreen.maxY,
                                    "hover panel \(openPanel.frame) overlaps the pill row \(anchorScreen)")

        let exitEvent = try XCTUnwrap(NSEvent.enterExitEvent(
            with: .mouseExited,
            location: .zero,
            modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime,
            windowNumber: window.windowNumber,
            context: nil,
            eventNumber: 1,
            trackingNumber: 1,
            userData: nil
        ))
        planAnchor.mouseExited(with: exitEvent)
        RunLoop.main.run(until: Date().addingTimeInterval(0.25))
        XCTAssertNotNil(OrbitHoverPopoverController.shared.activePanel,
                        "Spurious anchor mouseExited while pointer is still on the pill must not dismiss or flicker the popover")

        // Once the pointer genuinely leaves both the pill and popover, mouseExited closes it after closeDelay.
        OrbitHoverPopoverController.shared.mouseLocationProvider = { NSPoint(x: 10, y: 10) }
        planAnchor.mouseExited(with: exitEvent)
        // The close runs after closeDelay on the main actor: a loaded Mac can take longer than 0.25 s.
        let deadline = Date().addingTimeInterval(2)
        while OrbitHoverPopoverController.shared.activePanel != nil, Date() < deadline {
            RunLoop.main.run(until: Date().addingTimeInterval(0.05))
        }
        XCTAssertNil(OrbitHoverPopoverController.shared.activePanel,
                     "Popover should dismiss once the pointer leaves the pill and popover hover zone")
    }

    func testVisualHoverPopoverShotsLightAndDark() throws {
        _ = NSApplication.shared
        let usage = try sampleUsage()
        let plan = FooterPlanUsage(
            usage: usage,
            model: "gemini-4-neon",
            account: PlanUsageAccount(label: "work@example.com",
                                      note: "Automatic — moves to another account when this one hits its limit"),
            resetConsole: nil
        )
        let winSize = CGSize(width: 560, height: 500)

        for dark in [false, true] {
            let scene = VStack(spacing: 0) {
                Spacer()
                VStack(alignment: .leading, spacing: 0) {
                    Text("Ask anything…")
                        .font(.orbitComposer)
                        .foregroundStyle(OrbitTokens.Palette.text4)
                        .padding(.horizontal, 16)
                        .padding(.top, 15)
                        .padding(.bottom, 12)
                    HStack(spacing: 8) {
                        Image(systemName: "plus")
                            .font(.orbitGlyph)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .frame(width: 32, height: 32)
                        Text("Default")
                            .font(.orbitListSubtitle)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                        Spacer(minLength: 8)
                        (Text("Gemini 4 Neon").fontWeight(.semibold).foregroundStyle(OrbitTokens.Palette.text1)
                            + Text(" Default").foregroundStyle(OrbitTokens.Palette.text2))
                            .font(.orbitListSubtitle)
                            .lineLimit(1)
                        PlanUsageIndicator(plan: plan)
                        ContextWindowIndicator(
                            tokens: 312_000,
                            reportedWindow: 1_000_000,
                            model: "gemini-4-neon",
                            provider: "antigravity",
                            modelCatalog: nil,
                            configured: []
                        )
                        Image(systemName: "arrow.up")
                            .font(.orbitSendGlyph)
                            .foregroundStyle(.white)
                            .frame(width: 32, height: 32)
                            .background(Circle().fill(OrbitTokens.Palette.border))
                    }
                    .padding(.horizontal, 8)
                    .padding(.top, 4)
                    .padding(.bottom, 8)
                }
                .background(OrbitTokens.Palette.bgRaised, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .strokeBorder(Color.primary.opacity(0.10), lineWidth: 1))
                .shadow(color: .black.opacity(dark ? 0.35 : 0.06), radius: 12, y: 4)
                .padding(.horizontal, 20)
                .padding(.bottom, 20)
            }
            .frame(width: winSize.width, height: winSize.height)
            .background(OrbitTokens.Palette.bgBase)

            let host = NSHostingView(rootView: scene)
            host.frame = NSRect(origin: .zero, size: winSize)
            let window = NSWindow(
                contentRect: NSRect(x: 200, y: 200, width: winSize.width, height: winSize.height),
                styleMask: [.titled, .closable],
                backing: .buffered,
                defer: false
            )
            window.isReleasedWhenClosed = false
            window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            window.contentView = host
            window.makeKeyAndOrderFront(nil)
            defer {
                OrbitHoverPopoverController.shared.dismiss()
                window.orderOut(nil)
            }
            host.layoutSubtreeIfNeeded()
            RunLoop.main.run(until: Date().addingTimeInterval(0.2))

            let anchors = findAnchorViews(in: host).sorted {
                $0.convert($0.bounds, to: nil).minX < $1.convert($1.bounds, to: nil).minX
            }
            XCTAssertEqual(anchors.count, 2, "Expected both PlanUsageIndicator and ContextWindowIndicator hover anchors")

            // 1. Hover-open Plan usage popover
            OrbitHoverPopoverController.shared.showImmediately(id: anchors[0].popoverID, pinned: false, animated: false)
            RunLoop.main.run(until: Date().addingTimeInterval(0.2))
            let planPanel = try XCTUnwrap(OrbitHoverPopoverController.shared.activePanel)
            try compositeHoverPopoverShot(
                window: window,
                host: host,
                panel: planPanel,
                winSize: winSize,
                filename: dark ? "plan-usage-hover-dark.png" : "plan-usage-hover-light.png"
            )

            // 2. Hover-open Context window popover (in Dark mode, matching the user's screenshot)
            if dark {
                OrbitHoverPopoverController.shared.showImmediately(id: anchors[1].popoverID, pinned: false, animated: false)
                RunLoop.main.run(until: Date().addingTimeInterval(0.2))
                let ctxPanel = try XCTUnwrap(OrbitHoverPopoverController.shared.activePanel)
                try compositeHoverPopoverShot(
                    window: window,
                    host: host,
                    panel: ctxPanel,
                    winSize: winSize,
                    filename: "context-hover-dark.png"
                )
            }
            OrbitHoverPopoverController.shared.dismiss()
        }
    }

    /// The pointer resting on one footer pill never hands the popover to its neighbour. Every
    /// mouse move used to swap Plan usage and Context: each pill's hover area was read off its
    /// anchor's `visibleRect`, which in a hosting view can be the whole window, so the pointer was
    /// "on" both pills at once.
    func testPointerOnOnePillNeverSwapsToItsNeighbour() throws {
        _ = NSApplication.shared
        let usage = try sampleUsage()
        let plan = FooterPlanUsage(usage: usage, model: "gemini-4-neon",
                                   account: PlanUsageAccount(label: "work@example.com", note: nil),
                                   resetConsole: nil)
        let winSize = CGSize(width: 560, height: 400)
        let root = VStack {
            Spacer()
            HStack(spacing: 8) {
                Spacer()
                PlanUsageIndicator(plan: plan)
                ContextWindowIndicator(tokens: 81_000, reportedWindow: 1_000_000, model: "claude-opus-5-5",
                                       provider: "anthropic", modelCatalog: nil, configured: [])
            }
            .padding(20)
        }
        .frame(width: winSize.width, height: winSize.height)
        let host = NSHostingView(rootView: root)
        host.frame = NSRect(origin: .zero, size: winSize)
        let window = NSWindow(contentRect: NSRect(x: 200, y: 200, width: winSize.width, height: winSize.height),
                              styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        let controller = OrbitHoverPopoverController.shared
        defer {
            controller.mouseLocationProvider = { NSEvent.mouseLocation }
            controller.dismiss()
            // Out of the window, the two anchors leave the shared controller for the next test.
            window.contentView = nil
            window.orderOut(nil)
        }
        host.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))

        let anchors = findAnchorViews(in: host).sorted {
            $0.convert($0.bounds, to: nil).minX < $1.convert($1.bounds, to: nil).minX
        }
        XCTAssertEqual(anchors.count, 2)
        let (planAnchor, contextAnchor) = (anchors[0], anchors[1])
        for anchor in anchors {
            print("anchor bounds \(anchor.bounds) visibleRect \(anchor.visibleRect) in window \(anchor.convert(anchor.bounds, to: nil))")
        }

        for (onID, onAnchor, otherID) in [(planAnchor.popoverID, planAnchor, contextAnchor.popoverID),
                                          (contextAnchor.popoverID, contextAnchor, planAnchor.popoverID)] {
            let rect = window.convertToScreen(onAnchor.convert(onAnchor.bounds, to: nil))
            let point = NSPoint(x: rect.midX, y: rect.midY)
            controller.mouseLocationProvider = { point }
            XCTAssertFalse(controller.isPointerInHoverZone(id: otherID),
                           "the pointer on one pill is not in its neighbour's hover zone")
            controller.showImmediately(id: onID, pinned: false, animated: false)
            let panel = try XCTUnwrap(controller.activePanel)
            XCTAssertGreaterThanOrEqual(panel.frame.minY, rect.maxY,
                                        "hover panel \(panel.frame) overlaps the pill row \(rect)")
            for step in 0..<6 {
                let moved = try XCTUnwrap(NSEvent.mouseEvent(
                    with: .mouseMoved, location: window.convertPoint(fromScreen: point), modifierFlags: [],
                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                    context: nil, eventNumber: step, clickCount: 0, pressure: 0))
                NSApp.sendEvent(moved)
                RunLoop.main.run(until: Date().addingTimeInterval(0.05))
                XCTAssertEqual(controller.activeID, onID, "mouse move \(step) swapped the popover to the other pill")
            }
            controller.dismiss()
        }
    }

    func testOtherAccountsSectionMeasuresCompactly() throws {
        let usage = try sampleUsage()
        let section = PlanUsageOtherAccountsSection(
            accounts: [
                PlanUsageOtherAccount(id: "work", label: "work@example.com", usage: usage, signedOut: false),
                PlanUsageOtherAccount(id: "personal", label: "personal@example.com", usage: nil, signedOut: true),
            ],
            canSwitch: true,
            switchingID: nil,
            onSwitch: { _ in },
            onSignIn: {}
        )
        .frame(width: 292)

        let host = NSHostingView(rootView: section)
        let fitting = host.fittingSize
        XCTAssertGreaterThan(fitting.height, 60, "Other accounts section should lay out both account rows")
        XCTAssertLessThan(fitting.height, 140, "Other accounts section should stay compact")
    }
}

import AppKit
import SwiftUI
import XCTest
@testable import OrbitApp

/// Verifies `OrbitTooltip` placement math, text measurement, `.help(_:)` shadowing, live floating
/// `NSPanel` behavior, pixel-level rendering (bubble color, unified arrow seam without double-alpha),
/// and saves PNG evidence in `src/macos/build/evidence/macos-tooltips/`.
@MainActor
final class OrbitTooltipTests: XCTestCase {

    override func tearDown() {
        OrbitTooltipController.shared.hide()
        super.tearDown()
    }

    private var evidenceDir: URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = dir.appendingPathComponent("src/macos/build/evidence/macos-tooltips")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            dir = dir.deletingLastPathComponent()
        }
        let out = URL(fileURLWithPath: "/tmp/macos-tooltips")
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }

    // MARK: - .help(_:) Shadowing

    func testDotHelpResolvesToOrbitTooltipModifier() {
        let literalView = Text("More").help("More actions")
        let name = "orbit-ws01"
        let interpolatedView = Text("Back").help("Back to \(name)")
        let variable = "Share a read-only link"
        let variableView = Text("Share").help(variable)
        let substringView = Text("Slice").help(variable.prefix(5))

        for (label, viewType) in [
            ("literal", String(describing: type(of: literalView))),
            ("interpolated", String(describing: type(of: interpolatedView))),
            ("variable", String(describing: type(of: variableView))),
            ("substring", String(describing: type(of: substringView))),
        ] {
            XCTAssertTrue(
                viewType.contains("OrbitTooltipModifier"),
                "\(label) .help(...) should resolve to OrbitTooltipModifier, got \(viewType)"
            )
        }
    }

    // MARK: - Layout & Placement

    func testTopPlacementWithRoomStaysAboveAnchor() {
        let container = CGRect(x: 0, y: 0, width: 1000, height: 700)
        let anchor = CGRect(x: 484, y: 300, width: 32, height: 32)
        let placement = OrbitTooltipLayout.compute(
            anchorRect: anchor,
            bubbleSize: CGSize(width: 104, height: 32),
            preferredSide: .top,
            preferredAlign: .center,
            containerRect: container
        )

        XCTAssertEqual(placement.side, .top)
        XCTAssertEqual(placement.arrowDirection, .down)
        XCTAssertEqual(placement.bubbleRect.minY, anchor.maxY + OrbitTooltipMetrics.sideGap, accuracy: 0.5)
        XCTAssertEqual(placement.bubbleRect.midX, anchor.midX, accuracy: 1.0)
        XCTAssertEqual(placement.arrowOffset, placement.bubbleRect.width / 2, accuracy: 1.0)
    }

    func testTopPlacementNearTopEdgeFlipsToBottom() {
        let container = CGRect(x: 0, y: 0, width: 1000, height: 700)
        // Header button sitting 20pt below the top of the window (like ConsoleView.macHeader).
        let anchor = CGRect(x: 900, y: 648, width: 32, height: 32)
        let placement = OrbitTooltipLayout.compute(
            anchorRect: anchor,
            bubbleSize: CGSize(width: 104, height: 32),
            preferredSide: .top,
            preferredAlign: .center,
            containerRect: container
        )

        XCTAssertEqual(placement.side, .bottom)
        XCTAssertEqual(placement.arrowDirection, .up)
        XCTAssertEqual(placement.bubbleRect.maxY, anchor.minY - OrbitTooltipMetrics.sideGap, accuracy: 0.5)
    }

    func testBottomEndAlignmentPointsArrowAtNarrowButtonCenter() {
        let container = CGRect(x: 0, y: 0, width: 1000, height: 700)
        // 32pt `...` More actions button beside Share.
        let anchor = CGRect(x: 916, y: 648, width: 32, height: 32)
        let placement = OrbitTooltipLayout.compute(
            anchorRect: anchor,
            bubbleSize: CGSize(width: 106, height: 32),
            preferredSide: .bottom,
            preferredAlign: .end,
            containerRect: container
        )

        XCTAssertEqual(placement.side, .bottom)
        XCTAssertEqual(placement.arrowDirection, .up)
        // Right edge sits 20pt right of anchor center so the arrow points straight at anchor.midX.
        XCTAssertEqual(placement.bubbleRect.maxX, anchor.midX + OrbitTooltipMetrics.arrowEndCenterInset, accuracy: 1.0)
        XCTAssertEqual(placement.bubbleRect.minX + placement.arrowOffset, anchor.midX, accuracy: 1.0)
    }

    func testSlidesInsideRightWindowEdgeWhileArrowStillPointsAtAnchor() {
        let container = CGRect(x: 0, y: 0, width: 1000, height: 700)
        let anchor = CGRect(x: 954, y: 648, width: 32, height: 32)
        let placement = OrbitTooltipLayout.compute(
            anchorRect: anchor,
            bubbleSize: CGSize(width: 220, height: 32),
            preferredSide: .bottom,
            preferredAlign: .center,
            containerRect: container
        )

        XCTAssertLessThanOrEqual(placement.bubbleRect.maxX, container.maxX - OrbitTooltipMetrics.collisionPadding)
        XCTAssertEqual(placement.bubbleRect.minX + placement.arrowOffset, anchor.midX, accuracy: 1.0)
    }

    func testTrailingPlacementForCollapsedRailAndFlipsWhenClipped() {
        let container = CGRect(x: 0, y: 0, width: 1000, height: 700)
        let leftRailAnchor = CGRect(x: 8, y: 500, width: 40, height: 40)
        let trailing = OrbitTooltipLayout.compute(
            anchorRect: leftRailAnchor,
            bubbleSize: CGSize(width: 120, height: 32),
            preferredSide: .trailing,
            preferredAlign: .center,
            containerRect: container
        )
        XCTAssertEqual(trailing.side, .trailing)
        XCTAssertEqual(trailing.arrowDirection, .left)
        XCTAssertEqual(trailing.bubbleRect.minX, leftRailAnchor.maxX + OrbitTooltipMetrics.sideGap, accuracy: 0.5)

        let farRightAnchor = CGRect(x: 950, y: 500, width: 40, height: 40)
        let flipped = OrbitTooltipLayout.compute(
            anchorRect: farRightAnchor,
            bubbleSize: CGSize(width: 120, height: 32),
            preferredSide: .trailing,
            preferredAlign: .center,
            containerRect: container
        )
        XCTAssertEqual(flipped.side, .leading)
        XCTAssertEqual(flipped.arrowDirection, .right)
    }

    // MARK: - Text Measurement

    func testBubbleSizeHugsShortTextAndWrapsLongText() {
        _ = NSApplication.shared

        let shortSize = OrbitTooltipController.measureBubbleSize(for: OrbitTooltipConfig(text: "More actions"))
        XCTAssertGreaterThan(shortSize.width, 70)
        XCTAssertLessThan(shortSize.width, 140, "Short tooltip should hug its text, not stretch to maxWidth")
        XCTAssertGreaterThanOrEqual(shortSize.height, OrbitTooltipMetrics.minHeight)
        XCTAssertLessThanOrEqual(shortSize.height, 40)

        let longText = "This worktree is on feature-branch, which Orbit is not tracking yet — adopt it to merge and diff."
        let normalLong = OrbitTooltipController.measureBubbleSize(for: OrbitTooltipConfig(text: longText))
        XCTAssertLessThanOrEqual(normalLong.width, OrbitTooltipDefaults.maxWidth)
        XCTAssertGreaterThan(normalLong.height, 44, "Long text should wrap onto multiple lines")

        let wideLong = OrbitTooltipController.measureBubbleSize(for: OrbitTooltipConfig(text: longText, wide: true))
        XCTAssertGreaterThan(wideLong.width, OrbitTooltipDefaults.maxWidth)
        XCTAssertLessThanOrEqual(wideLong.width, OrbitTooltipDefaults.wideMaxWidth)

        let multiline = OrbitTooltipController.measureBubbleSize(for: OrbitTooltipConfig(text: "Line one\nLine two"))
        XCTAssertGreaterThan(multiline.height, 44, "Explicit newlines should be preserved")
    }

    // MARK: - Live Panel Behavior & Nested Anchors

    func testPanelIsNonActivatingClickThroughAndDismissesCleanly() {
        _ = NSApplication.shared
        let window = NSWindow(
            contentRect: NSRect(x: 100, y: 100, width: 600, height: 400),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        let anchor = OrbitTooltipTrackerView(config: OrbitTooltipConfig(text: "More actions", side: .bottom, align: .end))
        anchor.frame = NSRect(x: 500, y: 340, width: 32, height: 32)
        window.contentView?.addSubview(anchor)

        XCTAssertNil(anchor.hitTest(NSPoint(x: 16, y: 16)), "Tracker view must never intercept clicks")

        let emptyPlacement = OrbitTooltipController.shared.showImmediately(
            for: anchor,
            config: OrbitTooltipConfig(text: "   "),
            animated: false
        )
        XCTAssertNil(emptyPlacement)
        XCTAssertNil(OrbitTooltipController.shared.activePanel)

        let placement = OrbitTooltipController.shared.showImmediately(
            for: anchor,
            config: OrbitTooltipConfig(text: "More actions", side: .bottom, align: .end),
            animated: false
        )
        XCTAssertNotNil(placement)
        guard let panel = OrbitTooltipController.shared.activePanel else {
            return XCTFail("Expected active tooltip panel")
        }
        XCTAssertFalse(panel.canBecomeKey)
        XCTAssertFalse(panel.canBecomeMain)
        XCTAssertTrue(panel.ignoresMouseEvents)
        XCTAssertEqual(OrbitTooltipController.shared.activeText, "More actions")

        OrbitTooltipController.shared.hide()
        XCTAssertNil(OrbitTooltipController.shared.activePanel)
        XCTAssertNil(OrbitTooltipController.shared.activeText)
    }

    // MARK: - Visual Pixel Verification & PNG Evidence

    func testTooltipVisualParityLightAndDark() throws {
        _ = NSApplication.shared
        let lightHeader = try renderHeaderDemo(scheme: .light)
        let darkHeader = try renderHeaderDemo(scheme: .dark)
        let galleryLight = try renderGallery(scheme: .light)
        let galleryDark = try renderGallery(scheme: .dark)

        try savePNG(lightHeader, name: "header-more-actions-light.png")
        try savePNG(darkHeader, name: "header-more-actions-dark.png")
        try savePNG(galleryLight, name: "tooltip-gallery-light.png")
        try savePNG(galleryDark, name: "tooltip-gallery-dark.png")

        // Verify light mode standalone tooltip pixels: dark rgba(0,0,0,0.85) over white -> ~38/255,
        // arrow tip visible above bubble, and zero alpha-doubling seam where arrow meets bubble.
        let probeLight = try renderSingleBubbleProbe(scheme: .light)
        try savePNG(probeLight, name: "probe-bottom-light.png")
        let probeDark = try renderSingleBubbleProbe(scheme: .dark)
        try savePNG(probeDark, name: "probe-bottom-dark.png")

        // Probe layout: 200×120 canvas, bubble (106×32) centered horizontally at x=47..153,
        // arrow top at y=36 (tip peak around y=38.5), bubble top edge at y=44, bubble bottom at y=76.
        // Sample inside bubble away from text (x=54, y=60) and at the arrow-bubble join (x=100, y=44).
        let lightInterior = try rgb(probeLight, x: 54, y: 60)
        let lightSeam = try rgb(probeLight, x: 100, y: 44)
        let lightArrowBody = try rgb(probeLight, x: 100, y: 41)
        let lightOutside = try rgb(probeLight, x: 10, y: 10)

        XCTAssertGreaterThan(lightOutside.r, 0.95, "Canvas background should be white")
        // rgba(0,0,0,0.85) over white ≈ 0.15 (sRGB ~0.14–0.20 depending on color space).
        XCTAssertLessThan(lightInterior.r, 0.25, "Light tooltip bubble should be dark charcoal (got \(lightInterior))")
        XCTAssertGreaterThan(lightInterior.r, 0.08, "Light tooltip bubble should preserve ~85% opacity over white (got \(lightInterior))")
        XCTAssertLessThan(lightArrowBody.r, 0.25, "Arrow body should match bubble fill (got \(lightArrowBody))")
        XCTAssertEqual(lightSeam.r, lightInterior.r, accuracy: 0.03,
                       "Arrow-to-bubble seam must not double-darken (seam=\(lightSeam), interior=\(lightInterior))")

        // Dark mode: #5b5b6c -> (0.357, 0.357, 0.424) over #202023.
        let darkInterior = try rgb(probeDark, x: 54, y: 60)
        let darkArrowBody = try rgb(probeDark, x: 100, y: 41)
        XCTAssertGreaterThan(darkInterior.b, darkInterior.r + 0.03,
                             "Dark tooltip fill should carry web's #5b5b6c slate-blue tint (got \(darkInterior))")
        XCTAssertEqual(darkArrowBody.b, darkInterior.b, accuracy: 0.03,
                       "Dark arrow body should match bubble fill (arrow=\(darkArrowBody), interior=\(darkInterior))")
    }

    // MARK: - Rendering Helpers

    private struct HeaderMoreActionsDemo: View {
        let scheme: ColorScheme
        var body: some View {
            let bubbleSize = OrbitTooltipController.measureBubbleSize(for: OrbitTooltipConfig(text: "More actions"))
            ZStack(alignment: .topLeading) {
                OrbitTokens.Palette.bgBase
                // Header buttons positioned like ConsoleView.macHeader (32pt `...` + 6pt gap + 32pt Share).
                HStack(spacing: 6) {
                    Image(systemName: "ellipsis")
                        .font(.system(size: 16, weight: .medium))
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .frame(width: 32, height: 32)
                        .background(OrbitTokens.Palette.bgHover, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    Image(systemName: "square.and.arrow.up")
                        .font(.system(size: 16))
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .frame(width: 32, height: 32)
                }
                .offset(x: 112, y: 20)

                // Exact placement from OrbitTooltipLayout for side: .bottom, align: .end.
                // Button is at x=112..144 (midX=128), y=20..52 -> gap 12pt -> bubble top at y=64, arrow top at y=56.
                let bubbleX = (128 + OrbitTooltipMetrics.arrowEndCenterInset) - bubbleSize.width
                let arrowOffset = 128 - bubbleX
                OrbitTooltipSurface(
                    text: "More actions",
                    bubbleSize: bubbleSize,
                    side: .bottom,
                    arrowOffset: arrowOffset,
                    animated: false
                )
                .offset(x: bubbleX, y: 56)
            }
            .frame(width: 240, height: 140)
            .environment(\.colorScheme, scheme)
        }
    }

    private struct TooltipGalleryDemo: View {
        let scheme: ColorScheme
        var body: some View {
            let topSize = OrbitTooltipController.measureBubbleSize(for: OrbitTooltipConfig(text: "Copy reply"))
            let bottomSize = OrbitTooltipController.measureBubbleSize(for: OrbitTooltipConfig(text: "More actions"))
            let railSize = OrbitTooltipController.measureBubbleSize(for: OrbitTooltipConfig(text: "orbit-ws01 · HPC  ⌘1"))
            let multiSize = OrbitTooltipController.measureBubbleSize(for: OrbitTooltipConfig(text: "Runner full (2/2 slots)\nWaiting for an open slot"))
            let monoSize = OrbitTooltipController.measureBubbleSize(for: OrbitTooltipConfig(text: "src/macos/OrbitApp/Views/OrbitTooltip.swift", wide: true, mono: true))

            VStack(alignment: .leading, spacing: 26) {
                HStack(spacing: 32) {
                    OrbitTooltipSurface(text: "Copy reply", bubbleSize: topSize, side: .top, arrowOffset: topSize.width / 2, animated: false)
                    OrbitTooltipSurface(text: "More actions", bubbleSize: bottomSize, side: .bottom, arrowOffset: bottomSize.width - 20, animated: false)
                    OrbitTooltipSurface(text: "orbit-ws01 · HPC  ⌘1", bubbleSize: railSize, side: .trailing, arrowOffset: railSize.height / 2, animated: false)
                }
                HStack(spacing: 24) {
                    OrbitTooltipSurface(text: "Runner full (2/2 slots)\nWaiting for an open slot", bubbleSize: multiSize, side: .top, arrowOffset: multiSize.width / 2, animated: false)
                    OrbitTooltipSurface(text: "src/macos/OrbitApp/Views/OrbitTooltip.swift", bubbleSize: monoSize, side: .bottom, arrowOffset: monoSize.width / 2, maxWidth: OrbitTooltipDefaults.wideMaxWidth, mono: true, animated: false)
                }
            }
            .padding(32)
            .frame(width: 680, height: 240, alignment: .topLeading)
            .background(OrbitTokens.Palette.bgBase)
            .environment(\.colorScheme, scheme)
        }
    }

    private func renderHeaderDemo(scheme: ColorScheme) throws -> NSBitmapImageRep {
        try renderView(HeaderMoreActionsDemo(scheme: scheme), size: NSSize(width: 240, height: 140), scheme: scheme)
    }

    private func renderGallery(scheme: ColorScheme) throws -> NSBitmapImageRep {
        try renderView(TooltipGalleryDemo(scheme: scheme), size: NSSize(width: 680, height: 240), scheme: scheme)
    }

    private func renderSingleBubbleProbe(scheme: ColorScheme) throws -> NSBitmapImageRep {
        let view = ZStack(alignment: .topLeading) {
            (scheme == .dark ? OrbitTokens.Palette.bgBase : Color.white)
            OrbitTooltipSurface(
                text: "More actions",
                bubbleSize: CGSize(width: 106, height: 32),
                side: .bottom,
                arrowOffset: 53,
                animated: false
            )
            .offset(x: 47, y: 36)
        }
        .frame(width: 200, height: 120)
        .environment(\.colorScheme, scheme)
        return try renderView(view, size: NSSize(width: 200, height: 120), scheme: scheme)
    }

    private func renderView<V: View>(_ view: V, size: NSSize, scheme: ColorScheme) throws -> NSBitmapImageRep {
        let hosting = NSHostingView(rootView: view)
        hosting.frame = NSRect(origin: .zero, size: size)
        hosting.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)

        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: size),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.appearance = hosting.appearance
        window.contentView = hosting
        window.display()
        hosting.layoutSubtreeIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.05))

        let rep = try XCTUnwrap(hosting.bitmapImageRepForCachingDisplay(in: hosting.bounds))
        hosting.cacheDisplay(in: hosting.bounds, to: rep)
        return rep
    }

    private func rgb(_ rep: NSBitmapImageRep, x: Int, y: Int) throws -> (r: CGFloat, g: CGFloat, b: CGFloat) {
        let scaleX = rep.pixelsWide / max(Int(rep.size.width), 1)
        let scaleY = rep.pixelsHigh / max(Int(rep.size.height), 1)
        let px = min(max(x * scaleX, 0), rep.pixelsWide - 1)
        let py = min(max(y * scaleY, 0), rep.pixelsHigh - 1)
        let color = try XCTUnwrap(rep.colorAt(x: px, y: py)?.usingColorSpace(.sRGB))
        return (color.redComponent, color.greenComponent, color.blueComponent)
    }

    private func savePNG(_ rep: NSBitmapImageRep, name: String) throws {
        let data = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try data.write(to: evidenceDir.appendingPathComponent(name))
    }
}

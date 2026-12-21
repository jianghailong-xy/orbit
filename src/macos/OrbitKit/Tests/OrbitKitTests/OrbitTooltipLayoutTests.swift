import Foundation
#if canImport(CoreGraphics)
import CoreGraphics
#endif
import XCTest
@testable import OrbitKit

/// Cross-platform unit tests for `OrbitTooltipLayout` plus web CSS / `Tooltip.tsx` parity and
/// macOS/iOS wiring tripwires for `OrbitTooltip.swift`.
final class OrbitTooltipLayoutTests: XCTestCase {

    // MARK: - Placement & Flipping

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
        XCTAssertEqual(placement.calloutRect.height, placement.bubbleRect.height + OrbitTooltipMetrics.arrowHeight, accuracy: 0.5)
        XCTAssertEqual(placement.calloutRect.minY, placement.bubbleRect.minY - OrbitTooltipMetrics.arrowHeight, accuracy: 0.5)
    }

    func testTopPlacementNearTopEdgeFlipsToBottom() {
        let container = CGRect(x: 0, y: 0, width: 1000, height: 700)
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
        XCTAssertEqual(placement.calloutRect.minY, placement.bubbleRect.minY, accuracy: 0.5)
        XCTAssertEqual(placement.calloutRect.height, placement.bubbleRect.height + OrbitTooltipMetrics.arrowHeight, accuracy: 0.5)
    }

    func testBottomEndAlignmentPointsArrowAtNarrowButtonCenter() {
        let container = CGRect(x: 0, y: 0, width: 1000, height: 700)
        // 32pt More actions button beside Share in ConsoleView.macHeader.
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
        XCTAssertEqual(placement.bubbleRect.maxX, anchor.midX + OrbitTooltipMetrics.arrowEndCenterInset, accuracy: 1.0)
        XCTAssertEqual(placement.bubbleRect.minX + placement.arrowOffset, anchor.midX, accuracy: 1.0)
    }

    func testBottomStartAlignmentPointsArrowAtNarrowButtonCenter() {
        let container = CGRect(x: 0, y: 0, width: 1000, height: 700)
        let anchor = CGRect(x: 40, y: 648, width: 32, height: 32)
        let placement = OrbitTooltipLayout.compute(
            anchorRect: anchor,
            bubbleSize: CGSize(width: 120, height: 32),
            preferredSide: .bottom,
            preferredAlign: .start,
            containerRect: container
        )

        XCTAssertEqual(placement.side, .bottom)
        XCTAssertEqual(placement.bubbleRect.minX, anchor.midX - OrbitTooltipMetrics.arrowEndCenterInset, accuracy: 1.0)
        XCTAssertEqual(placement.bubbleRect.minX + placement.arrowOffset, anchor.midX, accuracy: 1.0)
    }

    func testSlidesInsideRightAndLeftWindowEdgesWhileArrowTracksAnchor() {
        let container = CGRect(x: 0, y: 0, width: 1000, height: 700)

        let rightAnchor = CGRect(x: 954, y: 648, width: 32, height: 32)
        let rightSlid = OrbitTooltipLayout.compute(
            anchorRect: rightAnchor,
            bubbleSize: CGSize(width: 220, height: 32),
            preferredSide: .bottom,
            preferredAlign: .center,
            containerRect: container
        )
        XCTAssertLessThanOrEqual(rightSlid.bubbleRect.maxX, container.maxX - OrbitTooltipMetrics.collisionPadding)
        XCTAssertEqual(rightSlid.bubbleRect.minX + rightSlid.arrowOffset, rightAnchor.midX, accuracy: 1.0)

        let leftAnchor = CGRect(x: 10, y: 648, width: 32, height: 32)
        let leftSlid = OrbitTooltipLayout.compute(
            anchorRect: leftAnchor,
            bubbleSize: CGSize(width: 220, height: 32),
            preferredSide: .bottom,
            preferredAlign: .center,
            containerRect: container
        )
        XCTAssertGreaterThanOrEqual(leftSlid.bubbleRect.minX, container.minX + OrbitTooltipMetrics.collisionPadding)
        XCTAssertEqual(leftSlid.bubbleRect.minX + leftSlid.arrowOffset, leftAnchor.midX, accuracy: 1.0)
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
        XCTAssertEqual(trailing.calloutRect.minX, trailing.bubbleRect.minX - OrbitTooltipMetrics.arrowHeight, accuracy: 0.5)
        XCTAssertEqual(trailing.arrowOffset, 16, accuracy: 1.0)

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
        XCTAssertEqual(flipped.bubbleRect.maxX, farRightAnchor.minX - OrbitTooltipMetrics.sideGap, accuracy: 0.5)
    }

    func testConstrainingRectUsesWindowIntersectionOrFallsBackToScreen() {
        let screen = CGRect(x: 0, y: 0, width: 1440, height: 900)
        let normalWindow = CGRect(x: 100, y: 80, width: 1100, height: 720)
        XCTAssertEqual(OrbitTooltipLayout.constrainingRect(windowFrame: normalWindow, screenVisibleFrame: screen), normalWindow)

        let narrowPopover = CGRect(x: 500, y: 400, width: 160, height: 80)
        XCTAssertEqual(OrbitTooltipLayout.constrainingRect(windowFrame: narrowPopover, screenVisibleFrame: screen), screen)
    }

    // MARK: - Web Parity & Mac/iOS Wiring Tripwires

    func testMetricsMatchWebTooltipCSSAndTSX() throws {
        let root = try repoRoot()
        let floatingCSS = try read(root, "src/web/src/components/ui/Floating.css")
        let foundationCSS = try read(root, "src/web/src/components/ui/foundation.css")
        let tooltipTSX = try read(root, "src/web/src/components/ui/Tooltip.tsx")

        XCTAssertTrue(tooltipTSX.contains("CONTROL_TOOLTIP_DELAY_MS = 100"))
        XCTAssertEqual(OrbitTooltipDefaults.controlDelay, 0.1, accuracy: 0.0001)

        XCTAssertTrue(tooltipTSX.contains("TEXT_TOOLTIP_DELAY_MS = 600"))
        XCTAssertEqual(OrbitTooltipDefaults.textDelay, 0.6, accuracy: 0.0001)

        XCTAssertTrue(floatingCSS.contains("max-width: 250px"))
        XCTAssertEqual(OrbitTooltipDefaults.maxWidth, 250)

        XCTAssertTrue(floatingCSS.contains(".orbit-tooltip.orbit-tooltip-wide { max-width: 360px; }"))
        XCTAssertEqual(OrbitTooltipDefaults.wideMaxWidth, 360)

        XCTAssertTrue(floatingCSS.contains("min-height: 32px; padding: 6px 10px;"))
        XCTAssertEqual(OrbitTooltipMetrics.minHeight, 32)
        XCTAssertEqual(OrbitTooltipMetrics.paddingVertical, 6)
        XCTAssertEqual(OrbitTooltipMetrics.paddingHorizontal, 10)

        XCTAssertTrue(floatingCSS.contains("border-radius: 10px"))
        XCTAssertEqual(OrbitTooltipMetrics.cornerRadius, 10)

        XCTAssertTrue(floatingCSS.contains("font-size: 12.5px"))
        XCTAssertEqual(OrbitTooltipMetrics.monoFontSize, 12.5)

        XCTAssertTrue(foundationCSS.contains("--orbit-tooltip-bg: rgba(0, 0, 0, 0.85);"))
        XCTAssertEqual(OrbitTooltipMetrics.lightOpacity, 0.85, accuracy: 0.0001)

        XCTAssertTrue(foundationCSS.contains("--orbit-tooltip-bg: #5b5b6c;"))
        XCTAssertEqual(OrbitTooltipMetrics.darkFillHex, 0x5b5b6c)
    }

    func testOrbitTooltipWiringKeepsIOSCleanAndAlignsKeyMacSites() throws {
        let root = try repoRoot()
        let tooltipSwift = try read(root, "src/macos/OrbitApp/Sources/OrbitApp/Views/OrbitTooltip.swift")
        let consoleSwift = try read(root, "src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        let railSwift = try read(root, "src/macos/OrbitApp/Sources/OrbitApp/Views/CollapsedSidebarRail.swift")

        // AppKit import must stay guarded for iOS compilation.
        XCTAssertTrue(tooltipSwift.contains("#if os(macOS)\nimport AppKit\n#endif"))
        // Shadows SwiftUI's .help on macOS and preserves VoiceOver accessibilityHint.
        XCTAssertTrue(tooltipSwift.contains("func help(_ text: String) -> some View"))
        XCTAssertTrue(tooltipSwift.contains("func help<S: StringProtocol>(_ text: S) -> some View"))
        XCTAssertTrue(tooltipSwift.contains(".accessibilityHint(config.text)"))
        // iOS fallback calls SwiftUI's .help(text).
        XCTAssertTrue(tooltipSwift.contains("#else\n        self.help(text)\n        #endif"))

        // Key call sites match web placement.
        XCTAssertTrue(consoleSwift.contains(".orbitTooltip(l10n.t(OrbitL10n.Sessions.listMoreActions), side: .bottom, align: .end)"))
        XCTAssertTrue(railSwift.contains(".orbitTooltip(row.section.title(l10n: l10n), side: .trailing)"))
        XCTAssertTrue(railSwift.contains(".orbitTooltip(tooltip, side: .trailing)"))
    }

    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/web/src/components/ui/Tooltip.tsx").path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        throw NSError(domain: "OrbitTooltipLayoutTests", code: 1, userInfo: [NSLocalizedDescriptionKey: "Could not locate repo root"])
    }

    private func read(_ root: URL, _ relative: String) throws -> String {
        try String(contentsOf: root.appendingPathComponent(relative), encoding: .utf8)
    }
}

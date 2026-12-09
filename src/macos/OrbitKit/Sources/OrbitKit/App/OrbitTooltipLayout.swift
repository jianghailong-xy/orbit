import Foundation
#if canImport(CoreGraphics)
import CoreGraphics   // CGSize/CGRect's Swift members on Apple platforms; Foundation has them on Linux
#endif

/// Side on which an Orbit tooltip opens relative to its anchor, matching web's `Tooltip`
/// (`src/web/src/components/ui/Tooltip.tsx`). Automatically flips to the opposite side when
/// the preferred side does not fit inside the constraining window/screen bounds.
public enum OrbitTooltipSide: Equatable, Sendable {
    case top
    case bottom
    case leading
    case trailing
}

/// Alignment of an Orbit tooltip along its anchor's cross axis (`src/web/src/components/ui/Floating.ts`).
public enum OrbitTooltipAlignment: Equatable, Sendable {
    case start
    case center
    case end
}

/// Timing and sizing defaults matching web's `Tooltip.tsx` and `Floating.css`.
public enum OrbitTooltipDefaults {
    /// Delay before opening a control tooltip (`CONTROL_TOOLTIP_DELAY_MS = 100`).
    public static let controlDelay: TimeInterval = 0.1
    /// Delay before opening a plain-text / metadata tooltip (`TEXT_TOOLTIP_DELAY_MS = 600`).
    public static let textDelay: TimeInterval = 0.6
    /// Maximum bubble width for normal tips (`Floating.css`: `max-width: 250px`).
    public static let maxWidth: CGFloat = 250
    /// Maximum bubble width for wide / cut-off label tips (`Floating.css`: `.orbit-tooltip-wide`).
    public static let wideMaxWidth: CGFloat = 360
}

/// Visual constants transcribed from `src/web/src/components/ui/Floating.css`,
/// `src/web/src/components/ui/foundation.css`, and `src/web/src/components/ui/Tooltip.tsx`.
public enum OrbitTooltipMetrics {
    public static let cornerRadius: CGFloat = 10
    public static let paddingHorizontal: CGFloat = 10
    public static let paddingVertical: CGFloat = 6
    public static let minHeight: CGFloat = 32
    public static let fontSize: CGFloat = 14
    public static let monoFontSize: CGFloat = 12.5
    public static let lineSpacing: CGFloat = 4
    /// Gap between anchor edge and tooltip bubble body (`useWholePixelOffsets(anchor, 12, 8)`).
    public static let sideGap: CGFloat = 12
    /// Minimum margin between tooltip bubble and constraining window/screen edge (`collisionPadding={8}`).
    public static let collisionPadding: CGFloat = 8
    /// Rounded callout arrow base width (`Floating.css`: `.orbit-floating-arrow` 16×8).
    public static let arrowWidth: CGFloat = 16
    /// Rounded callout arrow box height (`Floating.css`: `height: 8px`).
    public static let arrowHeight: CGFloat = 8
    /// Inset from a bubble corner to the arrow's center for start/end alignment
    /// (`Floating.ts`: 12px edge inset + half of 16px arrow width = 20px).
    public static let arrowEndCenterInset: CGFloat = 20
    /// Minimum inset from a bubble edge to the arrow's center when clamped during sliding
    /// (10pt corner radius + 8pt arrow half-width = 18pt).
    public static let minArrowCenterInset: CGFloat = 18
    /// Light mode background opacity (`--orbit-tooltip-bg: rgba(0, 0, 0, 0.85)`).
    public static let lightOpacity: Double = 0.85
    /// Dark mode background RGB hex (`--orbit-tooltip-bg: #5b5b6c`).
    public static let darkFillHex: UInt32 = 0x5b5b6c
    /// Extra room inside the transparent `NSPanel` so the soft drop shadow is never clipped.
    public static let shadowInsetTop: CGFloat = 20
    public static let shadowInsetBottom: CGFloat = 32
    public static let shadowInsetHorizontal: CGFloat = 24
    /// Entrance/exit duration (`Floating.css`: `--orbit-popup-duration: .1s`).
    public static let motionDuration: Double = 0.1
}

/// Direction the rounded callout arrow points (toward the anchor).
public enum OrbitTooltipArrowDirection: Equatable, Sendable {
    case up
    case down
    case left
    case right

    public static func forResolvedSide(_ side: OrbitTooltipSide) -> OrbitTooltipArrowDirection {
        switch side {
        case .top: return .down
        case .bottom: return .up
        case .leading: return .right
        case .trailing: return .left
        }
    }
}

/// Pure, cross-platform placement result in AppKit screen coordinates (y-up) plus SwiftUI arrow offset (y-down).
public struct OrbitTooltipPlacement: Equatable, Sendable {
    /// Final resolved side after collision flipping.
    public let side: OrbitTooltipSide
    /// Bubble body frame in screen coordinates (y-up), excluding arrow and shadow inset.
    public let bubbleRect: CGRect
    /// Callout frame (bubble + arrow box) in screen coordinates (y-up), excluding shadow inset.
    public let calloutRect: CGRect
    /// Full `NSPanel` frame in screen coordinates (y-up), including shadow insets.
    public let panelRect: CGRect
    /// Arrow center offset along the bubble's attached edge in SwiftUI coordinates (from leading/top edge).
    public let arrowOffset: CGFloat
    /// Direction the arrow points.
    public var arrowDirection: OrbitTooltipArrowDirection { .forResolvedSide(side) }

    public init(
        side: OrbitTooltipSide,
        bubbleRect: CGRect,
        calloutRect: CGRect,
        panelRect: CGRect,
        arrowOffset: CGFloat
    ) {
        self.side = side
        self.bubbleRect = bubbleRect
        self.calloutRect = calloutRect
        self.panelRect = panelRect
        self.arrowOffset = arrowOffset
    }
}

/// Pure placement calculator mirroring web's Floating UI flip + slide + arrow centering
/// (`src/web/src/components/ui/Floating.ts` + `Tooltip.tsx`). Coordinates use AppKit screen space (y-up).
public enum OrbitTooltipLayout {
    /// Computes the viewport rectangle that tooltips stay inside: the parent window intersected with
    /// the screen's visible frame (matching web's viewport containment), falling back to the screen
    /// visible frame if the window is very small (e.g. a narrow popover).
    public static func constrainingRect(windowFrame: CGRect, screenVisibleFrame: CGRect) -> CGRect {
        let intersection = windowFrame.intersection(screenVisibleFrame)
        if !intersection.isNull && intersection.width >= 200 && intersection.height >= 100 {
            return intersection
        }
        return screenVisibleFrame
    }

    public static func compute(
        anchorRect: CGRect,
        bubbleSize: CGSize,
        preferredSide: OrbitTooltipSide,
        preferredAlign: OrbitTooltipAlignment,
        containerRect: CGRect,
        gap: CGFloat = OrbitTooltipMetrics.sideGap,
        collisionPadding: CGFloat = OrbitTooltipMetrics.collisionPadding
    ) -> OrbitTooltipPlacement {
        let w = ceil(bubbleSize.width)
        let h = ceil(max(bubbleSize.height, OrbitTooltipMetrics.minHeight))

        let roomAbove = containerRect.maxY - collisionPadding - (anchorRect.maxY + gap)
        let roomBelow = (anchorRect.minY - gap) - (containerRect.minY + collisionPadding)
        let roomRight = containerRect.maxX - collisionPadding - (anchorRect.maxX + gap)
        let roomLeft = (anchorRect.minX - gap) - (containerRect.minX + collisionPadding)

        let resolvedSide: OrbitTooltipSide
        switch preferredSide {
        case .top:
            resolvedSide = (roomAbove >= h || roomAbove >= roomBelow) ? .top : .bottom
        case .bottom:
            resolvedSide = (roomBelow >= h || roomBelow >= roomAbove) ? .bottom : .top
        case .trailing:
            resolvedSide = (roomRight >= w || roomRight >= roomLeft) ? .trailing : .leading
        case .leading:
            resolvedSide = (roomLeft >= w || roomLeft >= roomRight) ? .leading : .trailing
        }

        let bubbleX: CGFloat
        let bubbleY: CGFloat
        let arrowOffset: CGFloat

        switch resolvedSide {
        case .top, .bottom:
            let rawY = resolvedSide == .top
                ? ceil(anchorRect.maxY + gap)
                : floor(anchorRect.minY - gap - h)
            let minY = containerRect.minY + collisionPadding
            let maxY = containerRect.maxY - collisionPadding - h
            bubbleY = maxY >= minY ? min(max(rawY, minY), maxY) : rawY

            let baseX: CGFloat
            switch preferredAlign {
            case .center:
                baseX = floor(anchorRect.midX - w / 2)
            case .start:
                // Keep the arrow centered on narrow triggers (e.g. 32pt icon buttons) while respecting 20pt edge inset.
                let edge = min(anchorRect.minX, anchorRect.midX - OrbitTooltipMetrics.arrowEndCenterInset)
                baseX = floor(edge)
            case .end:
                let rightEdge = max(anchorRect.maxX, anchorRect.midX + OrbitTooltipMetrics.arrowEndCenterInset)
                baseX = ceil(rightEdge) - w
            }
            let minX = containerRect.minX + collisionPadding
            let maxX = containerRect.maxX - collisionPadding - w
            bubbleX = maxX >= minX ? floor(min(max(baseX, minX), maxX)) : baseX

            let rawArrow = anchorRect.midX - bubbleX
            let inset = min(w / 2, OrbitTooltipMetrics.minArrowCenterInset)
            arrowOffset = min(max(rawArrow, inset), w - inset)

        case .leading, .trailing:
            let rawX = resolvedSide == .trailing
                ? floor(anchorRect.maxX + gap)
                : ceil(anchorRect.minX - gap - w)
            let minX = containerRect.minX + collisionPadding
            let maxX = containerRect.maxX - collisionPadding - w
            bubbleX = maxX >= minX ? min(max(rawX, minX), maxX) : rawX

            let baseY: CGFloat
            switch preferredAlign {
            case .center:
                baseY = floor(anchorRect.midY - h / 2)
            case .start:
                // "start" is top edge in reading coordinates (maxY in AppKit y-up).
                let topEdge = max(anchorRect.maxY, anchorRect.midY + OrbitTooltipMetrics.arrowEndCenterInset)
                baseY = ceil(topEdge) - h
            case .end:
                let bottomEdge = min(anchorRect.minY, anchorRect.midY - OrbitTooltipMetrics.arrowEndCenterInset)
                baseY = floor(bottomEdge)
            }
            let minY = containerRect.minY + collisionPadding
            let maxY = containerRect.maxY - collisionPadding - h
            bubbleY = maxY >= minY ? floor(min(max(baseY, minY), maxY)) : baseY

            // SwiftUI y-down offset measured from the bubble's top edge (bubbleRect.maxY).
            let rawArrowFromTop = (bubbleY + h) - anchorRect.midY
            let inset = min(h / 2, OrbitTooltipMetrics.minArrowCenterInset)
            arrowOffset = min(max(rawArrowFromTop, inset), h - inset)
        }

        let bubbleRect = CGRect(x: bubbleX, y: bubbleY, width: w, height: h)
        let arrowH = OrbitTooltipMetrics.arrowHeight
        let calloutRect: CGRect
        switch resolvedSide {
        case .top:
            calloutRect = CGRect(x: bubbleRect.minX, y: bubbleRect.minY - arrowH, width: w, height: h + arrowH)
        case .bottom:
            calloutRect = CGRect(x: bubbleRect.minX, y: bubbleRect.minY, width: w, height: h + arrowH)
        case .trailing:
            calloutRect = CGRect(x: bubbleRect.minX - arrowH, y: bubbleRect.minY, width: w + arrowH, height: h)
        case .leading:
            calloutRect = CGRect(x: bubbleRect.minX, y: bubbleRect.minY, width: w + arrowH, height: h)
        }

        let panelRect = CGRect(
            x: calloutRect.minX - OrbitTooltipMetrics.shadowInsetHorizontal,
            y: calloutRect.minY - OrbitTooltipMetrics.shadowInsetBottom,
            width: calloutRect.width + OrbitTooltipMetrics.shadowInsetHorizontal * 2,
            height: calloutRect.height + OrbitTooltipMetrics.shadowInsetTop + OrbitTooltipMetrics.shadowInsetBottom
        )

        return OrbitTooltipPlacement(
            side: resolvedSide,
            bubbleRect: bubbleRect,
            calloutRect: calloutRect,
            panelRect: panelRect,
            arrowOffset: arrowOffset
        )
    }
}

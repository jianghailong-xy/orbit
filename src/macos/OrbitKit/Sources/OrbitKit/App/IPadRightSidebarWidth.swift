import Foundation

/// How wide the iPad's docked right sidebar may be dragged (owner 2026-12-28): the project's sessions
/// and a task docked in the same place each keep their own width.
public enum IPadRightSidebarWidth {
    public static let min: Double = 260

    /// Up to half the pane, as the Mac's is up to half the window, and never past what leaves the
    /// conversation its 480pt and the divider; `fallback`, the width undragged, always fits.
    public static func range(detailWidth: Double, fallback: Double) -> ClosedRange<Double> {
        let room = detailWidth - SessionProjectSheet.minConversationWidthForColumn - 1
        return min...Swift.max(min, fallback, Swift.min(detailWidth / 2, room).rounded(.down))
    }

    /// The width drawn: the reader's own (`stored`, 0 while never dragged) within what the pane allows
    /// now, so a narrower window shows less of it and a wider one gives it back.
    public static func width(stored: Double, detailWidth: Double, fallback: Double) -> Double {
        let wanted = stored > 0 ? stored : fallback
        guard detailWidth > 0 else { return wanted }
        let allowed = range(detailWidth: detailWidth, fallback: fallback)
        return Swift.min(Swift.max(wanted, allowed.lowerBound), allowed.upperBound)
    }
}

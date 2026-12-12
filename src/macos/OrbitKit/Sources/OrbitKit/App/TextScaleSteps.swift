import Foundation

/// The Mac's text sizes, which View ▸ Bigger (⌘+), Smaller (⌘−) and Actual Size (⌘0) step through.
/// A browser's zoom ladder, as the web client gets from the browser: every font in the app is its
/// token size times the current step.
public enum TextScaleSteps {
    public static let steps: [Double] = [0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]
    public static let actual: Double = 1

    /// The step above `scale`, or nil at the largest.
    public static func larger(than scale: Double) -> Double? {
        steps.first { $0 > scale + 0.001 }
    }

    /// The step below `scale`, or nil at the smallest.
    public static func smaller(than scale: Double) -> Double? {
        steps.last { $0 < scale - 0.001 }
    }

    /// A saved scale read back: the nearest step, or actual size when nothing usable was saved.
    public static func restored(_ saved: Double?) -> Double {
        guard let saved, saved.isFinite, saved > 0 else { return actual }
        return steps.min { abs($0 - saved) < abs($1 - saved) } ?? actual
    }
}

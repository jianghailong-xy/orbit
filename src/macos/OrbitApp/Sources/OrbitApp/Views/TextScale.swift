import SwiftUI
#if os(macOS)
import AppKit
import Observation
import OrbitKit

/// The Mac's text size: View ▸ Bigger (⌘+), Smaller (⌘−) and Actual Size (⌘0). Every macOS font
/// token in Typography.swift is its size times `factor`, read through Observation, so a view that
/// draws a token redraws when the size changes. Saved across launches.
@Observable
final class OrbitTextScale: @unchecked Sendable {
    static let shared = OrbitTextScale()
    private static let defaultsKey = "orbitTextScale"

    private(set) var factor: CGFloat

    private init() {
        let saved = UserDefaults.standard.object(forKey: Self.defaultsKey) as? Double
        factor = CGFloat(TextScaleSteps.restored(saved))
    }

    var canEnlarge: Bool { TextScaleSteps.larger(than: Double(factor)) != nil }
    var canShrink: Bool { TextScaleSteps.smaller(than: Double(factor)) != nil }
    var isActual: Bool { factor == CGFloat(TextScaleSteps.actual) }

    func enlarge() { if let next = TextScaleSteps.larger(than: Double(factor)) { set(next) } }
    func shrink() { if let next = TextScaleSteps.smaller(than: Double(factor)) { set(next) } }
    func reset() { set(TextScaleSteps.actual) }

    private func set(_ value: Double) {
        factor = CGFloat(value)
        UserDefaults.standard.set(value, forKey: Self.defaultsKey)
    }

    /// A token's point size at the current text size.
    static func points(_ size: CGFloat) -> CGFloat { size * shared.factor }

    /// A column's width at the current text size, kept to `share` of the `total` it sits in once it has grown
    /// past its actual size, so a large text size never squeezes the conversation beside it to a sliver.
    static func column(_ base: CGFloat, share: CGFloat, of total: CGFloat) -> CGFloat {
        let grown = points(base)
        guard total > 0 else { return grown }
        return min(grown, max(base, total * share))
    }

    /// A width kept at actual size, read and written at the current text size: what a resize handle
    /// drags, so the stored value means the same at any text size.
    static func scaled(_ width: Binding<CGFloat>) -> Binding<CGFloat> {
        Binding(get: { points(width.wrappedValue) }, set: { width.wrappedValue = $0 / shared.factor })
    }

    /// ⌘= is ⌘+ without Shift, as in a browser: the key is passed on as ⌘+, so Bigger in the menu
    /// (or an open picture's own zoom) answers both.
    static func installPlusWithoutShift() {
        NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            guard event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command,
                  event.charactersIgnoringModifiers == "=" else { return event }
            return NSEvent.keyEvent(
                with: .keyDown, location: event.locationInWindow, modifierFlags: event.modifierFlags,
                timestamp: event.timestamp, windowNumber: event.windowNumber, context: nil,
                characters: "+", charactersIgnoringModifiers: "+", isARepeat: event.isARepeat,
                keyCode: event.keyCode
            ) ?? event
        }
    }
}

private struct OrbitTextScaleKey: EnvironmentKey {
    static let defaultValue: CGFloat = 1
}

extension EnvironmentValues {
    /// The text size factor, for a view that bakes fonts into AppKit text and has to be told when
    /// it changes (`SelectableText`). SwiftUI text reads the tokens and needs nothing more.
    var orbitTextScale: CGFloat {
        get { self[OrbitTextScaleKey.self] }
        set { self[OrbitTextScaleKey.self] = newValue }
    }
}
#endif

#if os(iOS)
/// The iPhone has Dynamic Type and no ⌘+ / ⌘−: a size shared with the Mac's layout stays as written.
enum OrbitTextScale {
    static func points(_ size: CGFloat) -> CGFloat { size }
}
#endif

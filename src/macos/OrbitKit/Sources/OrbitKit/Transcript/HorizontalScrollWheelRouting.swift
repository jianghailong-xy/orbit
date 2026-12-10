import Foundation

/// Pure routing state machine for a macOS horizontal `ScrollView` nested inside a vertical scroll
/// view (`List` or `ScrollView`).
///
/// On macOS, a discrete mouse wheel sends `NSEvent`s with empty `phase` and `momentumPhase`, so
/// AppKit re-runs `hitTest(_:)` on every notch. Whenever a full-width code block or table slides
/// under a stationary pointer, its inner horizontal `NSScrollView` swallows vertical wheel ticks
/// instead of forwarding them to the enclosing vertical scroll view.
///
/// Trackpad gestures add a second wrinkle: `.mayBegin` / `.began` frequently arrive with
/// `(deltaX: 0, deltaY: 0)`. Deciding on the first event latches `0 >= 0` as vertical and breaks
/// horizontal two-finger swipes, while forwarding `.began` to one scroll view and `.changed` to
/// another splits the phase sequence. This router buffers zero-delta gesture starts until the
/// first non-zero delta chooses a single target for the entire gesture and its momentum.
public struct HorizontalScrollWheelRouter: Equatable, Sendable {
    public enum Target: Equatable, Sendable {
        /// Forward the event (plus any buffered start events) to the enclosing vertical scroll view.
        case outerVertical
        /// Deliver the event (plus any buffered start events) to the inner horizontal scroll view.
        case innerHorizontal
        /// Buffer this zero-delta gesture start until a non-zero delta settles the axis.
        case pending
        /// Discard any buffered start events (gesture ended or cancelled without ever moving).
        case drop
    }

    public enum EventKind: Equatable, Sendable {
        /// Discrete mouse wheel (`phase.isEmpty && momentumPhase.isEmpty`).
        case discrete
        /// Start of a trackpad scroll gesture (`.mayBegin` or `.began`).
        case began
        /// Continuing gesture (`.changed`) or coasting (`momentumPhase` `.began`/`.changed`).
        case active
        /// Finger lift (`phase == .ended` with no momentum yet): momentum may follow on the same target.
        case gestureEnded
        /// Terminal end (`phase == .cancelled`, or `momentumPhase` `.ended`/`.cancelled`).
        case ended
    }

    public enum LockedTarget: Equatable, Sendable {
        case outerVertical
        case innerHorizontal

        var target: Target {
            switch self {
            case .outerVertical: return .outerVertical
            case .innerHorizontal: return .innerHorizontal
            }
        }
    }

    /// Locked target for the active gesture and its trailing momentum.
    public private(set) var locked: LockedTarget?

    public init() {}

    /// Route one scroll-wheel event and advance the gesture lock.
    public mutating func route(
        kind: EventKind,
        deltaX: Double,
        deltaY: Double,
        canScrollHorizontally: Bool
    ) -> Target {
        switch kind {
        case .discrete:
            locked = nil
            guard canScrollHorizontally else { return .outerVertical }
            return abs(deltaY) >= abs(deltaX) ? .outerVertical : .innerHorizontal

        case .began:
            locked = nil
            guard canScrollHorizontally else {
                locked = .outerVertical
                return .outerVertical
            }
            return decideOrWait(deltaX: deltaX, deltaY: deltaY)

        case .active:
            if let locked { return locked.target }
            guard canScrollHorizontally else {
                locked = .outerVertical
                return .outerVertical
            }
            return decideOrWait(deltaX: deltaX, deltaY: deltaY)

        case .gestureEnded:
            guard let locked else { return .drop }
            return locked.target

        case .ended:
            defer { locked = nil }
            guard let locked else { return .drop }
            return locked.target
        }
    }

    private mutating func decideOrWait(deltaX: Double, deltaY: Double) -> Target {
        let ax = abs(deltaX)
        let ay = abs(deltaY)
        guard ax > 0 || ay > 0 else { return .pending }
        let choice: LockedTarget = ay >= ax ? .outerVertical : .innerHorizontal
        locked = choice
        return choice.target
    }
}

/// Tracks recent discrete mouse-wheel input on macOS so `ScrollTracker` treats a mouse wheel as
/// reader-driven even when SwiftUI's `.onScrollPhaseChange` does not emit `.interacting`.
public struct DiscreteWheelActivity: Equatable, Sendable {
    /// How long a discrete wheel tick keeps `readerIsMoving` true so AppKit's subsequent
    /// `onScrollGeometryChange` delivery sees `readerDriven == true`.
    public static let activeWindow: TimeInterval = 0.25

    public private(set) var lastWheelAt: Date?

    public init() {}

    public mutating func record(at now: Date) {
        lastWheelAt = now
    }

    public func isActive(at now: Date) -> Bool {
        guard let lastWheelAt else { return false }
        let elapsed = now.timeIntervalSince(lastWheelAt)
        return elapsed >= 0 && elapsed <= Self.activeWindow
    }

    public mutating func reset() {
        lastWheelAt = nil
    }
}

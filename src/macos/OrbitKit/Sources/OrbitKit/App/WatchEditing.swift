import Foundation

/// Follow's choices for a new watch: conditions that fit its targets, and deadlines inside the
/// contract's TTL range.
public enum WatchEditing {
    /// The conditions offered for a watch over targets of this kind. Every leaf in them is one that
    /// kind is evaluated against — a mismatch is refused as TARGET_KIND_MISMATCH — and none nests
    /// deeper or wider than the contract allows.
    public static func conditions(for kind: WatchTargetKind) -> [WatchPredicate] {
        switch kind {
        case .task:
            return [
                .all(.taskTerminal),
                .anyOf([.all(.taskTerminal), .any(.taskFailed)]),
                .all(.taskDone),
                .any(.taskFailed),
            ]
        case .session:
            return [
                .all(.sessionTurnSettled),
                .anyOf([.all(.sessionTurnSettled), .any(.sessionNeedsAttention)]),
                .any(.sessionNeedsAttention),
                .all(.sessionRunTerminal),
                .all(.sessionLifecycleTerminal),
            ]
        case .unknown:
            return []
        }
    }

    /// "Expires in" choices, in seconds, counted from when the watch is made.
    public static let deadlineChoices: [Int] = [3_600, 21_600, 86_400, 259_200, 604_800, 2_592_000]

    public static func deadlineTitle(_ seconds: Int) -> String {
        if seconds % 86_400 == 0 {
            let days = seconds / 86_400
            return days == 1 ? "1 day" : "\(days) days"
        }
        let hours = seconds / 3_600
        return hours == 1 ? "1 hour" : "\(hours) hours"
    }
}

import Foundation

/// Contract §3's watch state machine as a client reads it: which states are terminal and which moves
/// are legal. `WatchContractTests` holds `terminal` and `transitions` to `contracts/watch.contract.json`.
public enum WatchStateMachine {
    public static let terminal: Set<WatchState> = [.matched, .expired, .cancelled, .revoked, .unresolvable]

    /// Every legal move, in the contract's order.
    public static let transitions: [(from: WatchState, to: WatchState)] = [
        (.active, .paused),
        (.paused, .active),
        (.active, .matched),
        (.active, .expired),
        (.paused, .expired),
        (.active, .cancelled),
        (.paused, .cancelled),
        (.active, .revoked),
        (.active, .unresolvable),
    ]

    public static func canTransition(from: WatchState, to: WatchState) -> Bool {
        transitions.contains { $0.from == from && $0.to == to }
    }

    /// Still watching — the server's `LIVE_STATES`.
    public static func isLive(_ state: WatchState) -> Bool {
        state == .active || state == .paused
    }
}

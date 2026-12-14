import Foundation

/// A queued session its paused account holds (`holdReason` ACCOUNT_PAUSED): the card above the composer that says the
/// account was paused — not a ban, not a full runner — with a switch to each of the engine's other accounts that can
/// take it now and Resume for the paused one (`AccountPausedCardView`). Every word is web `AccountPausedCard.tsx`'s.
public enum QueuedAccountPaused {
    public static let title = "Account paused"
    public static let resume = "Resume account"
    public static let settings = "Account settings"

    /// The card's sentence (web `accountPausedText`), naming the account where it is one of the runner's.
    public static func text(account: String?) -> String {
        let who = account ?? "The account this session runs on"
        return "\(who) is paused, so this session is waiting. Switch it to another account to continue, "
            + "or resume \(account ?? "the account")."
    }

    public static func switchLabel(_ account: String) -> String { "Switch to \(account)" }

    /// Whether its paused account holds this session: queued, and the server says why it is held.
    public static func holds(_ s: Session) -> Bool {
        s.effectiveRunState == .queued && s.waitingOn == .hold && s.holdReason == .accountPaused
    }

    /// The accounts the card offers to switch to: every other account of the engine that is signed in and not paused.
    public static func others(_ accounts: [RunnerEngineAccount], current: String, now: Date = Date()) -> [RunnerEngineAccount] {
        accounts.filter { $0.id != current && $0.auth == "yes" && !AccountPause.isPaused($0.pausedUntil, now: now) }
    }
}

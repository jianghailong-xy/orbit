import Foundation

/// A queued session its paused account holds (`holdReason` ACCOUNT_PAUSED): the card above the composer that says the
/// account was paused — not a ban, not a full runner — with a switch to each of the engine's other accounts that can
/// take it now and Resume for the paused one (`AccountPausedCardView`). Every word is web `AccountPausedCard.tsx`'s.
public enum QueuedAccountPaused {
    public static func title(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.displayAccountPaused) }
    public static let title = title(OrbitL10n(.en))
    public static func resume(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerAccountResume) }
    public static let resume = resume(OrbitL10n(.en))
    public static func settings(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerAccountSettings) }
    public static let settings = settings(OrbitL10n(.en))

    /// The card's sentence (web `accountPausedText`), naming the account where it is one of the runner's.
    public static func text(account: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let account else { return l10n.t(OrbitL10n.Projects.runnerAccountPausedTextUnnamed) }
        return l10n.t(OrbitL10n.Projects.runnerAccountPausedText, ["account": .text(account)])
    }

    public static func switchLabel(_ account: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.composerSwitchTo, ["account": .text(account)])
    }

    /// Whether its paused account holds this session: queued, and the server says why it is held.
    public static func holds(_ s: Session) -> Bool {
        s.effectiveRunState == .queued && s.waitingOn == .hold && s.holdReason == .accountPaused
    }

    /// The accounts the card offers to switch to: every other account of the engine that is signed in and not paused.
    public static func others(_ accounts: [RunnerEngineAccount], current: String, now: Date = Date()) -> [RunnerEngineAccount] {
        accounts.filter { $0.id != current && $0.auth == "yes" && !AccountPause.isPaused($0.pausedUntil, now: now) }
    }
}

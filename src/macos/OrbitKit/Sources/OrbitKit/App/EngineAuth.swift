import Foundation

/// Engines a runner signs in with on its own machine, rather than using a configured API key
/// (shared `LoginEngine`). `allCases` is the display order of the Engines list.
public enum LoginEngine: String, Codable, Equatable, Sendable, CaseIterable, Identifiable {
    case claude
    case codex
    case kimi
    case antigravity
    case cursor
    case grok

    public var id: String { rawValue }

    /// The CLI's own name, as its vendor spells it — shared with web's `ENGINE_NAME` so the same
    /// machine never gets two names for the same binary.
    public var displayName: String {
        switch self {
        case .claude: return "Claude Code"
        case .codex:  return "Codex"
        case .kimi:   return "Kimi Code"
        case .antigravity: return "Antigravity"
        case .cursor: return CursorRuntime.name
        case .grok: return ProviderEngines.cliName("grok")
        }
    }
}

/// Sign-in failures: recognizing one, and what the user can actually do about it.
///
/// The runtime reports these as ordinary assistant text ("Failed to authenticate: OAuth session
/// expired…"), which reads like the agent's own reply and tells the user nothing about what to do.
/// The transcript turns that text into a remedy card instead — same as web's `AuthErrorCard`.
public enum EngineAuth {
    public static let googleTermsURL = URL(string: "https://antigravity.google/terms")!
    public static let googleTermsWarning = "Google terms restrict personal account sign-in through third-party tools; your account may be suspended."

    public static func antigravityLoginHint(_ login: AntigravityGoogleLogin?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        switch login {
        case .available: return nil
        default: return l10n.t(OrbitL10n.Sessions.transcriptAgyUpdateToSignIn)
        }
    }
    /// Whether text carries a sign-in failure — this machine's stored credentials being gone,
    /// expired or rejected. Keys on the runtime's stable `Failed to authenticate` prefix;
    /// heuristic and intentionally narrow. A failure of the connection — Cloudflare's block page, a
    /// dropped socket — carries the same prefix but is not one (EngineErrors.isConnectionFailureText):
    /// the credentials are fine there, so the transcript retries it instead of offering a sign-in.
    /// Keep in sync with `isAuthErrorText` in @orbit/shared and `isAuthError` in the runner's claude.go.
    public static func isAuthErrorText(_ text: String?) -> Bool {
        guard let text, !EngineErrors.isConnectionFailureText(text) else { return false }
        return text.drop(while: { $0.isWhitespace }).hasPrefix("Failed to authenticate")
    }

    /// The way back in for a session whose provider just failed to authenticate.
    public enum Remedy: Equatable, Sendable {
        /// Credentials live on the runner and Orbit can drive that CLI's sign-in from here.
        case signIn(LoginEngine)
        /// OpenCode: its login picks an underlying provider interactively, which the relay's DTO
        /// can't express (the runner refuses such a request outright — `loginFlowFor` in login.go),
        /// so the card names the command to run on that machine instead of a button that can't work.
        case runCommand(String)
        /// Pi on its own configuration (`~/.pi/agent`): there is no sign-in to drive and no key of Orbit's
        /// to fix — the runner says the configuration holds none — so the card says to pick an API key in
        /// the session's Provider menu, or to add one there (web's `piKeyless` card).
        case piOwnConfig
        /// A runner that cannot relay Google sign-in can use a Gemini API key in Machines & models.
        case connectGemini
        /// Any other slug is a control-plane–configured provider, i.e. an API key to fix. These
        /// clients have no key editor (their Machines & models page only lists the keys), so the card
        /// says where the key lives rather than offering an action it can't perform.
        case apiKey(slug: String)
    }

    /// Which remedy a session's provider slug earns. Mirrors web's LOCAL_LOGIN / RELAY_LOGIN split.
    public static func remedy(forProvider provider: String, googleLogin: AntigravityGoogleLogin? = nil) -> Remedy {
        if provider == "antigravity" { return googleLogin == .available ? .signIn(.antigravity) : .connectGemini }
        if let engine = LoginEngine(rawValue: provider) { return .signIn(engine) }
        if provider == "opencode" { return .runCommand("opencode auth login") }
        if provider == "pi" { return .piOwnConfig }
        return .apiKey(slug: provider)
    }

    /// The card's title for a session on Pi's own configuration that holds no key (web's same card).
    public static func piNoKeyTitle(runnerName: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let name = runnerName, !name.isEmpty else { return l10n.t(OrbitL10n.Sessions.transcriptPiNoKey) }
        return l10n.t(OrbitL10n.Sessions.transcriptPiNoKeyOn, ["machine": .text(name)])
    }

    /// What that card says to do.
    public static func piNoKeyBody(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.transcriptPiNoKeyDesc) }
    public static let piNoKeyBody = piNoKeyBody(OrbitL10n(.en))

    /// Grace window while the runner's next heartbeat probe catches up with a `done` login relay
    /// (web `PROBE_WAIT_MS` = 45_000).
    public static let probeWaitSeconds: TimeInterval = 45

    /// Heading of `AuthErrorCard` once the runner has signed back in (web `Transcript.tsx` `signedInTitle`).
    public static func signedInTitle(engine: String, accountLabel: String? = nil, runnerName: String? = nil,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let name = LoginEngine(rawValue: engine)?.displayName ?? "OpenCode"
        let account = accountLabel.flatMap { $0.isEmpty ? nil : $0 }
        let machine = runnerName.flatMap { $0.isEmpty ? nil : $0 }
        switch (account, machine) {
        case let (account?, machine?):
            return l10n.t(OrbitL10n.Sessions.transcriptSignedInToAccountOn,
                          ["engine": .text(name), "account": .text(account), "machine": .text(machine)])
        case let (account?, nil):
            return l10n.t(OrbitL10n.Sessions.transcriptSignedInToAccount, ["engine": .text(name), "account": .text(account)])
        case let (nil, machine?):
            return l10n.t(OrbitL10n.Sessions.transcriptSignedInToOn, ["engine": .text(name), "machine": .text(machine)])
        case (nil, nil):
            return l10n.t(OrbitL10n.Sessions.transcriptSignedInTo, ["engine": .text(name)])
        }
    }

    /// Body line of `AuthErrorCard` once the runner has signed back in (web `Transcript.tsx`).
    public static func signedInBody(continues: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(continues ? OrbitL10n.Sessions.transcriptRunnerReadyContinue : OrbitL10n.Sessions.transcriptRunnerReady)
    }

    /// Normalized account slot so `nil` and `"default"` address the same default login without
    /// matching across distinct named slots.
    public static func normalizedAccountSlot(_ account: String?) -> String {
        guard let trimmed = account?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return "default"
        }
        return trimmed
    }

    /// The runner probe's `"yes"` / `"no"` / `"unknown"` answer for one login engine and account slot.
    public static func probeAuth(engines: [RunnerEngineHealth]?, engine: LoginEngine, account: String? = nil) -> String? {
        guard let health = engines?.first(where: { $0.engine == engine.rawValue }) else { return nil }
        let slot = normalizedAccountSlot(account)
        if let accounts = health.accounts, !accounts.isEmpty {
            if let entry = accounts.first(where: { normalizedAccountSlot($0.id) == slot }) {
                return entry.auth
            }
            if slot != "default" { return nil }
        }
        return health.auth
    }

    /// Whether an open sign-in failure card is now ready to retry (web `WorkspaceView.tsx` `checkSignedIn`):
    /// - moving from a local sign-in provider onto an available API key / pool provider;
    /// - watching a sign-in complete on this card (`signedInHere`), or seeing the runner probe flip
    ///   from `"no"` to `"yes"` (`flippedToSignedIn`), or switching to another signed-in account;
    /// - a `done` relay for the target engine and account whose `at` postdates the failure (while the
    ///   probe already says `"yes"` or is still inside the 45 s heartbeat window);
    /// - a `"not signed in"` failure followed (> 5 s later) by a runner heartbeat reporting `"yes"`
    ///   (e.g. the owner ran `<cli> auth login` directly in a terminal on that machine).
    public static func isReauthenticated(
        failedProvider: String,
        currentProvider: String,
        currentProviderAvailable: Bool,
        targetAccount: String? = nil,
        signedInHere: Bool = false,
        flippedToSignedIn: Bool = false,
        switchedAccount: Bool = false,
        probeAuthState: String? = nil,
        failureAt: Date? = nil,
        errorMessage: String? = nil,
        loginState: RunnerLoginState? = nil,
        heartbeatAt: Date? = nil,
        now: Date = Date()
    ) -> Bool {
        if LoginEngine(rawValue: failedProvider) != nil,
           LoginEngine(rawValue: currentProvider) == nil,
           currentProviderAvailable {
            return true
        }
        guard let targetEngine = LoginEngine(rawValue: currentProvider) else { return false }
        if signedInHere || flippedToSignedIn { return true }
        let probeSignedInNow = probeAuthState == "yes"
        if switchedAccount && probeSignedInNow { return true }

        let targetSlot = normalizedAccountSlot(targetAccount)
        let relayEngine = loginState?.engine ?? "claude"
        let relaySlot = normalizedAccountSlot(loginState?.account)
        if loginState?.status == .done,
           relayEngine == targetEngine.rawValue,
           relaySlot == targetSlot,
           let failureAt,
           let loginAt = loginState?.at.flatMap(RelativeTime.parse),
           loginAt >= failureAt,
           (probeSignedInNow || now.timeIntervalSince(loginAt) < probeWaitSeconds) {
            return true
        }

        if let errorMessage,
           errorMessage.range(of: "\\bnot signed in\\b", options: [.regularExpression, .caseInsensitive]) != nil,
           probeSignedInNow,
           let failureAt,
           let heartbeatAt,
           heartbeatAt.timeIntervalSince(failureAt) > 5 {
            return true
        }
        return false
    }

    public enum AntigravityRepair: String, Equatable, Sendable {
        case needsKey, updateRunner, notInstalled
    }

    /// Runtime failures and the queue's capability gate earn the same actionable card as web.
    public static func antigravityRepair(_ message: String?) -> AntigravityRepair? {
        guard let message else { return nil }
        if message.hasPrefix("Failed to authenticate: Antigravity runs on an API key (GEMINI_API_KEY), and neither this session nor the runner has one") {
            return .needsKey
        }
        if message == "Antigravity requires a newer Orbit runner; update this runner first" {
            return .updateRunner
        }
        if message.contains("Antigravity isn't installed")
            || message.contains("Antigravity CLI isn't installed")
            || message.contains("Antigravity CLI (\"agy\") not found") { return .notInstalled }
        return nil
    }

    public static func antigravityTitle(_ repair: AntigravityRepair, runnerName: String?,
                                        l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch repair {
        case .needsKey: return l10n.t(OrbitL10n.Sessions.transcriptAgyNeedsAuthTitle)
        case .updateRunner: return l10n.t(OrbitL10n.Sessions.transcriptWaitingNewerRunner)
        case .notInstalled: return l10n.t(OrbitL10n.Sessions.transcriptAgyNotInstalledTitle, ["machine": .text(machineName(runnerName, l10n))])
        }
    }

    public static func antigravityBody(_ repair: AntigravityRepair, runnerName: String?,
                                       runnerVersion: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch repair {
        case .needsKey:
            return l10n.t(OrbitL10n.Sessions.transcriptAgyNeedsKeyDesc)
        case .updateRunner:
            let version = runnerVersion?.isEmpty == false ? runnerVersion! : l10n.t(OrbitL10n.Sessions.transcriptUnknownVersion)
            return l10n.t(OrbitL10n.Sessions.transcriptAgyOldRunnerDesc,
                          ["machine": .text(machineName(runnerName, l10n)), "version": .text(version)])
        case .notInstalled: return l10n.t(OrbitL10n.Sessions.transcriptInstallFromMachines)
        }
    }

    private static func machineName(_ name: String?, _ l10n: OrbitL10n) -> String {
        name?.isEmpty == false ? name! : l10n.t(OrbitL10n.Sessions.transcriptThisRunner)
    }
}

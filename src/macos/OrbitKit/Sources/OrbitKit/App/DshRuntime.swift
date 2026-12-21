import Foundation

/// What the clients need to know about DeepSeek Harness (`dsh`) that no other engine shares.
///
/// Harness has no sign-in on the runner: it runs on a DeepSeek key — the same key Claude Code and
/// OpenCode run on (docs/provider-engine-contract.md §2.1) — handed to the session at dispatch. So a
/// runner can only be asked whether it can START Harness — it declares `provider:dsh`, and its engine
/// report says the pinned CLI is installed on a platform it admits — never whether a key works; an
/// invalid key shows in the session that used it.
///
/// Mirrors web's `lib/dshRuntime.ts`; keep the two in sync.
public enum DshRuntime {
    /// The retired preset keys were connected from for Harness before it became an engine. A row made
    /// from it is a DeepSeek key like any other.
    public static let presetSlug = "deepseek-harness"
    /// The preset the DeepSeek key Harness runs on is connected from (web `DSH_CONNECT_HREF`,
    /// `/providers/new/deepseek`).
    public static let keyPreset = "deepseek"
    /// The heartbeat capability the server requires before it creates, resumes or hands out a dsh
    /// session.
    public static let runnerCapability = "provider:dsh"
    /// The `fixEngine` of DeepSeek Harness in the new-session hero while there is no DeepSeek key: fixed
    /// by connecting one in Machines & models (web `/providers/new/deepseek`), not on any runner.
    public static let connectFix = "dsh-connect"
    /// What DeepSeek Harness says in the hero while there is no DeepSeek key to run on.
    public static let connectKey = "Connect a DeepSeek key"
    public static func connectKeyWords(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.pickerConnectDeepSeek) }
    /// The press under its row on a machine that can run it (web's Add key): opens the web's form for a
    /// DeepSeek key (`/providers/new/deepseek`). Keys are the account's, so it works with the machine offline.
    public static let addKey = "Add key"
    public static func addKeyWords(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerAddKey) }
    /// Whether the row offers Add key: only where the machine can run Harness, its status Uses API keys.
    public static func offersAddKey(_ health: RunnerEngineHealth, runner: Runner) -> Bool {
        health.engine == "dsh" && state(of: runner) == .ready
    }
    /// Its engine page on a machine that can run it (board iOS 1 ⑥): a session runs on the DeepSeek key
    /// it was started with — any of the user's, not a key of Harness's own.
    public static let readyLine = "Ready · each session uses the DeepSeek key it was started with"
    public static func readyLineWords(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerDshReady) }
    /// Under a ready row of the Mac's Engines table: why it says Uses API keys (web `DSH_KEY_ONLY_HINT`).
    public static let keyOnlyHint = "Runs only on a DeepSeek key — it has no sign-in of its own."
    public static func keyOnlyHintWords(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerDshKeyOnly) }
    /// Under a row of a machine without it, in place of a version (web `DshRunnerStatus`).
    public static let notInstalledMeta = "Not installed — Orbit can install it here"
    public static func notInstalledMetaWords(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerEngineOfferInstall) }
    /// Its engine page's footer (board iOS 1 ⑦), in place of the other engines' words about sign-ins
    /// living on the machine: Harness has none.
    public static let enginePageFooter =
        "Orbit keeps DeepSeek Harness updated every 30 min. It has no sign-in: every session runs on a DeepSeek key."
    public static func enginePageFooterWords(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerDshFooter) }
    /// The same page on a hosted runner, whose Harness is fixed in Orbit's image and moves with each Orbit release.
    public static let managedEnginePageFooter =
        "Orbit updates DeepSeek Harness with each Orbit release. It has no sign-in: every session runs on a DeepSeek key."
    public static func managedEnginePageFooterWords(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerDshManagedFooter) }
    /// The permission modes Harness enforces (shared `DSH_PERMISSION_MODES`, measured in P4). The
    /// server rejects a session configured with any other.
    public static let permissionModes: [PermissionMode] = [.default, .auto, .dontAsk]

    /// Why a runner can't start Harness, most fundamental first, or `ready`.
    public enum RunnerState: String, Equatable, Sendable {
        case ready, updateRunner, unsupportedPlatform, notInstalled, unsupportedVersion

        /// The words a picker row or a runner line uses for a state that blocks a session.
        public var label: String? {
            switch self {
            case .ready: return nil
            case .updateRunner: return "Update runner"
            case .unsupportedPlatform: return "Not supported here"
            case .notInstalled: return "Not installed"
            case .unsupportedVersion: return "Unsupported version"
            }
        }

        /// `label` in the reader's language (web `DSH_STATE_LABEL`).
        public func words(_ l10n: OrbitL10n) -> String? {
            switch self {
            case .ready: return nil
            case .updateRunner: return l10n.t(OrbitL10n.Settings.runnerResourcesUpdate)
            case .unsupportedPlatform: return l10n.t(OrbitL10n.Sessions.pickerCursorNotSupported)
            case .notInstalled: return l10n.t(OrbitL10n.Settings.runnerEngineNotInstalled)
            case .unsupportedVersion: return l10n.t(OrbitL10n.Sessions.pickerCursorUnsupportedVersion)
            }
        }

        /// `hint` in the reader's language (web `DSH_STATE_HINT`).
        public func hint(_ l10n: OrbitL10n) -> String? {
            switch self {
            case .ready: return nil
            case .updateRunner: return l10n.t(OrbitL10n.Sessions.transcriptDshRunnerPredates)
            case .unsupportedPlatform: return l10n.t(OrbitL10n.Projects.runnerDshPlatforms)
            case .notInstalled: return l10n.t(OrbitL10n.Projects.runnerDshInstallHere)
            case .unsupportedVersion: return l10n.t(OrbitL10n.Projects.runnerDshBadVersion)
            }
        }

        /// One sentence on what to do about it.
        public var hint: String? {
            switch self {
            case .ready: return nil
            case .updateRunner:
                return "This runner predates DeepSeek Harness. It updates itself when no session is running on it."
            case .unsupportedPlatform:
                return "DeepSeek Harness 0.2.0-rc.2 runs on Linux, macOS and Windows runners with Node 26 only."
            case .notInstalled: return "Install DeepSeek Harness on this runner from the Machines & models page."
            case .unsupportedVersion:
                return "This runner has a DeepSeek Harness version Orbit does not support. Reinstall it from the Machines & models page."
            }
        }

        /// The one state a client can fix from here: install the pinned CLI on that machine.
        public var installable: Bool { self == .notInstalled || self == .unsupportedVersion }
    }

    /// Whether this runner can start a Harness session. The capability is the server's own gate;
    /// with it, the engine report decides, and a runner that hasn't reported Harness yet claims
    /// nothing and stays `ready`.
    public static func state(capabilities: [String]?, engines: [RunnerEngineHealth]?) -> RunnerState {
        guard capabilities?.contains(runnerCapability) == true else { return .updateRunner }
        guard let health = engines?.first(where: { $0.engine == "dsh" }) else { return .ready }
        let error = health.installationError ?? ""
        if error.hasPrefix("DSH_PLATFORM_UNSUPPORTED") || error.hasPrefix("DSH_NODE_UNSUPPORTED") {
            return .unsupportedPlatform
        }
        if health.installed == false { return .notInstalled }
        if let dsh = health.dsh, !dsh.versionCompatible { return .unsupportedVersion }
        return .ready
    }

    public static func state(of runner: Runner?) -> RunnerState {
        state(capabilities: runner?.capabilities, engines: runner?.engines)
    }

    /// What went wrong in a Harness session, when the runner's message says so.
    public enum Repair: String, Equatable, Sendable {
        case needsKey, invalidKey, updateRunner, notInstalled, unsupportedPlatform

        public var title: String { title(OrbitL10n(.en)) }
        public func title(_ l10n: OrbitL10n) -> String {
            switch self {
            case .needsKey: return l10n.t(OrbitL10n.Sessions.transcriptDshNeedsKeyTitle)
            case .invalidKey: return l10n.t(OrbitL10n.Sessions.transcriptDshInvalidKeyTitle)
            case .updateRunner: return l10n.t(OrbitL10n.Sessions.transcriptWaitingNewerRunner)
            case .notInstalled: return l10n.t(OrbitL10n.Projects.runnerDshNotInstalledHere)
            case .unsupportedPlatform: return l10n.t(OrbitL10n.Projects.runnerDshCantRunHere)
            }
        }

        public var detail: String { detail(keyName: nil) }

        /// The same, naming the session's key where the caller knows it — as a sentence names it,
        /// `the DeepSeek key “DeepSeek 2”` (web `keyName`): one DeepSeek key runs on Claude Code, OpenCode
        /// and Harness alike, and there can be several, so neither the engine nor "the key" says which.
        public func detail(keyName: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
            switch self {
            case .needsKey:
                return l10n.t(OrbitL10n.Sessions.transcriptDshNeedsKeyDesc)
            case .invalidKey:
                return l10n.t(OrbitL10n.Sessions.transcriptDshInvalidKeyDesc,
                              ["key": .text(keyName ?? l10n.t(OrbitL10n.Sessions.transcriptDshTheKey))])
            case .updateRunner: return l10n.t(OrbitL10n.Sessions.transcriptDshRunnerPredates)
            case .notInstalled: return l10n.t(OrbitL10n.Sessions.transcriptInstallFromMachines)
            case .unsupportedPlatform:
                return l10n.t(OrbitL10n.Sessions.transcriptDshUnsupportedDesc)
            }
        }

        /// Fixed on the session's own key, in Machines & models.
        public var isKeyProblem: Bool { self == .needsKey || self == .invalidKey }
    }

    /// The same evidence the runner's own `dshRequestValidation` accepts as a bad key; anything
    /// vaguer (a rate limit, a 5xx, a dropped connection) is not treated as one.
    static let keyRejected = [
        "invalid api key", "api key is invalid", "authentication_error", "authentication fails", "unauthorized",
        "status 401", "status code 401", "http 401", "revoked api key", "api key has been revoked",
        "invalid credentials",
    ]
    /// The real DeepSeek 401 puts the masked key in between: "Your api key: ****0000 is invalid"
    /// (runner `dshKeyRejectedPattern`, web `DSH_KEY_REJECTED_PATTERN`).
    static let keyRejectedPattern = #"api key(?:: *\S+)? is invalid"#

    /// Read a runner or server message about a Harness session for the remedy it implies. A
    /// `DSH_REQUEST_FAILED` lead is the runner's verdict from an upstream status and wins over wording.
    public static func repair(_ message: String?) -> Repair? {
        let text = message ?? ""
        if text.hasPrefix("DSH_REQUEST_FAILED") { return nil }
        if text.contains("DSH_CREDENTIAL_MISSING") { return .needsKey }
        if text.contains("DSH_CREDENTIAL_INVALID") { return .invalidKey }
        if text.hasPrefix("DeepSeek Harness requires a newer Orbit runner") { return .updateRunner }
        if text.contains("DSH_NOT_INSTALLED") { return .notInstalled }
        if text.contains("DSH_PLATFORM_UNSUPPORTED") || text.contains("DSH_NODE_UNSUPPORTED") {
            return .unsupportedPlatform
        }
        let lower = text.lowercased()
        guard lower.hasPrefix("dsh ") else { return nil }
        if lower.contains("no api key") || lower.contains("missing api key") { return .needsKey }
        if keyRejected.contains(where: { lower.contains($0) }) { return .invalidKey }
        return lower.range(of: keyRejectedPattern, options: .regularExpression) != nil ? .invalidKey : nil
    }
}

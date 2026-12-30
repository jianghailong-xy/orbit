import Foundation

/// Cross-platform representation of macOS `SMAppService.mainApp` login-item registration state.
/// Kept in OrbitKit so state mapping, toggle semantics, and copy are unit-tested on Linux and macOS.
public enum LaunchAtLoginStatus: Equatable, Sendable {
    /// Registered and approved; macOS launches Orbitd at user login.
    case enabled
    /// Not registered as a login item.
    case notRegistered
    /// Registered, but macOS requires the user to allow Orbitd in System Settings › Login Items.
    case requiresApproval
    /// `SMAppService` reports no login item for this app. An installed app that has never been
    /// registered also reports this, so it stays toggleable and `register()` decides.
    case notFound
    /// Running outside a bundled `.app` (for example, `swift run` in development).
    case unavailable

    /// Whether the Settings toggle appears switched on. Both `.enabled` and `.requiresApproval`
    /// count as on so the user can turn off a pending login item if they change their mind.
    public var isOn: Bool {
        switch self {
        case .enabled, .requiresApproval:
            return true
        case .notRegistered, .notFound, .unavailable:
            return false
        }
    }

    /// Whether the Settings toggle is interactive.
    public var canToggle: Bool {
        switch self {
        case .enabled, .notRegistered, .requiresApproval, .notFound:
            return true
        case .unavailable:
            return false
        }
    }

    /// Whether to show the amber approval notice and System Settings button.
    public var showsApprovalNotice: Bool {
        self == .requiresApproval
    }
}

/// Copy and presentation helpers for macOS Settings › This Mac › At login, which shows what of Orbit
/// starts by itself when the user signs in: the background runner (read-only) and the Orbitd app (a switch).
public enum LaunchAtLoginCopy {
    public static func sectionTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerLoginSection) }
    public static let sectionTitle = sectionTitle(OrbitL10n(.en))
    public static func runnerTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.projectFactRunner) }
    public static let runnerTitle = runnerTitle(OrbitL10n(.en))
    /// The runner's LaunchAgent has RunAtLoad, and Stop only unloads it, so an installed runner starts at every login.
    public static func runnerAlways(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerLoginAlways) }
    public static let runnerAlways = runnerAlways(OrbitL10n(.en))
    public static func runnerAlwaysHint(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerLoginAlwaysHint) }
    public static let runnerAlwaysHint = runnerAlwaysHint(OrbitL10n(.en))
    public static func runnerNotConnected(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerLoginNotConnected) }
    public static let runnerNotConnected = runnerNotConnected(OrbitL10n(.en))
    public static func runnerNotConnectedHint(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerLoginNotConnectedHint) }
    public static let runnerNotConnectedHint = runnerNotConnectedHint(OrbitL10n(.en))
    public static func toggleTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerLoginOpen) }
    public static let toggleTitle = toggleTitle(OrbitL10n(.en))
    public static let toggleIdentifier = "settings.launchAtLogin.toggle"
    public static func toggleHint(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerLoginOpenHint) }
    public static let toggleHint = toggleHint(OrbitL10n(.en))
    public static func requiresApprovalNotice(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerLoginNeedsApproval) }
    public static let requiresApprovalNotice = requiresApprovalNotice(OrbitL10n(.en))
    public static func openLoginItems(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerLoginOpenItems) }
    public static let openLoginItems = openLoginItems(OrbitL10n(.en))
    public static func unavailableHint(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.runnerLoginUnavailable) }
    public static let unavailableHint = unavailableHint(OrbitL10n(.en))

    public static func failedMessage(enabling: Bool, reason: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let trimmed = reason.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return l10n.t(enabling ? OrbitL10n.Projects.runnerLoginEnableFailed : OrbitL10n.Projects.runnerLoginDisableFailed)
        }
        return l10n.t(enabling ? OrbitL10n.Projects.runnerLoginEnableFailedReason : OrbitL10n.Projects.runnerLoginDisableFailedReason,
                      ["reason": .text(trimmed)])
    }
}

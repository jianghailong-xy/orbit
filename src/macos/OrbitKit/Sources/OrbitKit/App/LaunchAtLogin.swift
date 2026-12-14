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
    public static let sectionTitle = "At login"
    public static let runnerTitle = "Runner"
    /// The runner's LaunchAgent has RunAtLoad, and Stop only unloads it, so an installed runner starts at every login.
    public static let runnerAlways = "Always"
    public static let runnerAlwaysHint = "Starts on its own while this Mac is connected. Agents run even when Orbitd is closed."
    public static let runnerNotConnected = "Not connected"
    public static let runnerNotConnectedHint = "Connect this Mac to run agents here."
    public static let toggleTitle = "Open Orbitd at login"
    public static let toggleIdentifier = "settings.launchAtLogin.toggle"
    public static let toggleHint = "Open Orbitd automatically when you sign in to this Mac."
    public static let requiresApprovalNotice =
        "Allow Orbitd in System Settings › General › Login Items to finish turning this on."
    public static let openLoginItems = "Open Login Items…"
    public static let unavailableHint = "Available when running the installed Orbitd app."

    public static func failedMessage(enabling: Bool, reason: String) -> String {
        let action = enabling ? "enable" : "disable"
        let trimmed = reason.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            return "Couldn't \(action) launch at login."
        }
        return "Couldn't \(action) launch at login: \(trimmed)"
    }
}

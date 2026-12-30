#if os(macOS)
import Foundation
import Observation
import ServiceManagement
import OrbitKit

/// Abstraction over `SMAppService.mainApp` so `LaunchAtLoginModel` can be unit-tested without
/// mutating the host Mac's real login items. Every member is a synchronous call into macOS's
/// login-items service that can take seconds, so the model only calls them off the main actor.
protocol LaunchAtLoginService: Sendable {
    var status: LaunchAtLoginStatus { get }
    func register() throws
    func unregister() throws
    func openSystemSettingsLoginItems()
}

/// Live `SMAppService.mainApp` adapter. Like `UpdaterModel`, login-item registration requires a
/// bundled `.app`; under unbundled `swift run` / `swift test` it reports `.unavailable` rather
/// than failing with `SMAppService` errors.
struct SystemLaunchAtLoginService: LaunchAtLoginService {
    private let isBundledApp: @Sendable () -> Bool

    init(isBundledApp: @escaping @Sendable () -> Bool = {
        Bundle.main.bundleURL.pathExtension == "app" && Bundle.main.bundleIdentifier != nil
    }) {
        self.isBundledApp = isBundledApp
    }

    var status: LaunchAtLoginStatus {
        guard isBundledApp() else { return .unavailable }
        switch SMAppService.mainApp.status {
        case .enabled:
            return .enabled
        case .notRegistered:
            return .notRegistered
        case .requiresApproval:
            return .requiresApproval
        case .notFound:
            return .notFound
        @unknown default:
            return .notRegistered
        }
    }

    func register() throws {
        try SMAppService.mainApp.register()
    }

    func unregister() throws {
        try SMAppService.mainApp.unregister()
    }

    func openSystemSettingsLoginItems() {
        SMAppService.openSystemSettingsLoginItems()
    }
}

/// Owns the macOS "Launch at login" state backed by `SMAppService.mainApp`.
///
/// `register()`, `unregister()` and even `status` are blocking calls into macOS's login-items service
/// (they took seconds and froze the window when made on the main thread), so each runs in a detached
/// task. While one is in flight the switch shows the value asked for, a spinner sits beside it, and the
/// switch is disabled so a second press cannot overlap the first.
@MainActor
@Observable
final class LaunchAtLoginModel {
    private let service: any LaunchAtLoginService

    private(set) var status: LaunchAtLoginStatus = .notRegistered
    /// False until the first `refresh()` has read the real status.
    private(set) var loaded = false
    /// The value the user just asked for, while macOS is still applying it.
    private(set) var pending: Bool?
    private(set) var errorMessage: String?

    init(service: any LaunchAtLoginService = SystemLaunchAtLoginService()) {
        self.service = service
    }

    var isEnabled: Bool { pending ?? status.isOn }
    var isWorking: Bool { pending != nil }
    var canToggle: Bool { loaded && !isWorking && status.canToggle }
    /// The switch can never work here (unbundled dev build); only said once the status is known.
    var isUnavailable: Bool { loaded && !status.canToggle }
    var showsApprovalNotice: Bool { !isWorking && status.showsApprovalNotice }

    /// Re-reads the live OS status (for example, after returning from macOS System Settings).
    func refresh() async {
        guard pending == nil else { return }
        let latest = await Self.read(service)
        guard pending == nil else { return }
        if latest != status {
            errorMessage = nil
        }
        status = latest
        loaded = true
    }

    /// Registers or unregisters the app as a login item and reconciles with the OS's resulting status.
    func setEnabled(_ enabled: Bool, l10n: OrbitL10n = OrbitL10n(.en)) async {
        guard canToggle else { return }
        pending = enabled
        errorMessage = nil
        let service = self.service
        let (latest, failure) = await Task.detached { () -> (LaunchAtLoginStatus, Error?) in
            do {
                if enabled {
                    try service.register()
                } else {
                    try service.unregister()
                }
                return (service.status, nil)
            } catch {
                return (service.status, error)
            }
        }.value
        status = latest
        pending = nil
        if let failure, latest.isOn != enabled {
            errorMessage = LaunchAtLoginCopy.failedMessage(
                enabling: enabled,
                reason: failure.localizedDescription,
                l10n: l10n
            )
        }
    }

    func openSystemSettings() {
        service.openSystemSettingsLoginItems()
    }

    private nonisolated static func read(_ service: any LaunchAtLoginService) async -> LaunchAtLoginStatus {
        await Task.detached { service.status }.value
    }
}
#endif

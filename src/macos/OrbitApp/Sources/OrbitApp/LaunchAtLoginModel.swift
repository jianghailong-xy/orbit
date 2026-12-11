#if os(macOS)
import Foundation
import Observation
import ServiceManagement
import OrbitKit

/// Abstraction over `SMAppService.mainApp` so `LaunchAtLoginModel` can be unit-tested without
/// mutating the host Mac's real login items.
protocol LaunchAtLoginService {
    var status: LaunchAtLoginStatus { get }
    func register() throws
    func unregister() throws
    func openSystemSettingsLoginItems()
}

/// Live `SMAppService.mainApp` adapter. Like `UpdaterModel`, login-item registration requires a
/// bundled `.app`; under unbundled `swift run` / `swift test` it reports `.unavailable` rather
/// than failing with `SMAppService` errors.
struct SystemLaunchAtLoginService: LaunchAtLoginService {
    private let isBundledApp: () -> Bool

    init(isBundledApp: @escaping () -> Bool = {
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
@MainActor
@Observable
final class LaunchAtLoginModel {
    private let service: any LaunchAtLoginService

    private(set) var status: LaunchAtLoginStatus
    private(set) var errorMessage: String?

    init(service: any LaunchAtLoginService = SystemLaunchAtLoginService()) {
        self.service = service
        self.status = service.status
    }

    var isEnabled: Bool { status.isOn }
    var canToggle: Bool { status.canToggle }
    var showsApprovalNotice: Bool { status.showsApprovalNotice }

    /// Re-reads the live OS status (for example, after returning from macOS System Settings).
    func refresh() {
        let latest = service.status
        if latest != status {
            errorMessage = nil
        }
        status = latest
    }

    /// Registers or unregisters the app as a login item and reconciles with the OS's resulting status.
    func setEnabled(_ enabled: Bool) {
        guard status.canToggle else { return }
        do {
            if enabled {
                try service.register()
            } else {
                try service.unregister()
            }
            status = service.status
            errorMessage = nil
        } catch {
            status = service.status
            if status.isOn == enabled {
                errorMessage = nil
            } else {
                errorMessage = LaunchAtLoginCopy.failedMessage(
                    enabling: enabled,
                    reason: error.localizedDescription
                )
            }
        }
    }

    func openSystemSettings() {
        service.openSystemSettingsLoginItems()
    }
}
#endif

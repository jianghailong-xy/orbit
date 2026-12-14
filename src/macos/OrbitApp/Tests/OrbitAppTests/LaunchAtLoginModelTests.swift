import Foundation
import XCTest
import OrbitKit
@testable import OrbitApp

private final class FakeLaunchAtLoginService: LaunchAtLoginService {
    struct StubError: LocalizedError {
        let errorDescription: String?
    }

    var status: LaunchAtLoginStatus
    var registerOutcome: Result<LaunchAtLoginStatus, Error>?
    var unregisterOutcome: Result<LaunchAtLoginStatus, Error>?
    private(set) var registerCalls = 0
    private(set) var unregisterCalls = 0
    private(set) var openSettingsCalls = 0

    init(status: LaunchAtLoginStatus = .notRegistered) {
        self.status = status
    }

    func register() throws {
        registerCalls += 1
        switch registerOutcome {
        case .success(let next):
            status = next
        case .failure(let error):
            throw error
        case nil:
            status = .enabled
        }
    }

    func unregister() throws {
        unregisterCalls += 1
        switch unregisterOutcome {
        case .success(let next):
            status = next
        case .failure(let error):
            throw error
        case nil:
            status = .notRegistered
        }
    }

    func openSystemSettingsLoginItems() {
        openSettingsCalls += 1
    }
}

@MainActor
final class LaunchAtLoginModelTests: XCTestCase {
    func testEnableAndDisableTransitions() {
        let service = FakeLaunchAtLoginService(status: .notRegistered)
        let model = LaunchAtLoginModel(service: service)

        XCTAssertFalse(model.isEnabled)
        XCTAssertTrue(model.canToggle)

        model.setEnabled(true)
        XCTAssertEqual(service.registerCalls, 1)
        XCTAssertEqual(model.status, .enabled)
        XCTAssertTrue(model.isEnabled)
        XCTAssertNil(model.errorMessage)

        model.setEnabled(false)
        XCTAssertEqual(service.unregisterCalls, 1)
        XCTAssertEqual(model.status, .notRegistered)
        XCTAssertFalse(model.isEnabled)
        XCTAssertNil(model.errorMessage)
    }

    func testRequiresApprovalFlowAndRefreshAfterSystemSettings() {
        let service = FakeLaunchAtLoginService(status: .notRegistered)
        service.registerOutcome = .success(.requiresApproval)
        let model = LaunchAtLoginModel(service: service)

        model.setEnabled(true)
        XCTAssertEqual(model.status, .requiresApproval)
        XCTAssertTrue(model.isEnabled)
        XCTAssertTrue(model.showsApprovalNotice)
        XCTAssertNil(model.errorMessage)

        model.openSystemSettings()
        XCTAssertEqual(service.openSettingsCalls, 1)

        // User approves Orbitd in macOS System Settings and returns to the app.
        service.status = .enabled
        model.refresh()
        XCTAssertEqual(model.status, .enabled)
        XCTAssertTrue(model.isEnabled)
        XCTAssertFalse(model.showsApprovalNotice)
    }

    func testCanUnregisterWhileRequiresApproval() {
        let service = FakeLaunchAtLoginService(status: .requiresApproval)
        let model = LaunchAtLoginModel(service: service)

        model.setEnabled(false)
        XCTAssertEqual(service.unregisterCalls, 1)
        XCTAssertEqual(model.status, .notRegistered)
        XCTAssertFalse(model.isEnabled)
        XCTAssertFalse(model.showsApprovalNotice)
    }

    func testFailureSurfacesErrorAndReconcilesState() {
        let service = FakeLaunchAtLoginService(status: .notRegistered)
        service.registerOutcome = .failure(FakeLaunchAtLoginService.StubError(errorDescription: "Permission denied"))
        let model = LaunchAtLoginModel(service: service)

        model.setEnabled(true)
        XCTAssertEqual(model.status, .notRegistered)
        XCTAssertFalse(model.isEnabled)
        XCTAssertEqual(model.errorMessage, "Couldn't enable launch at login: Permission denied")

        // External change clears the stale error on refresh.
        service.status = .enabled
        model.refresh()
        XCTAssertEqual(model.status, .enabled)
        XCTAssertNil(model.errorMessage)
    }

    func testNeverRegisteredInstalledAppReportingNotFoundCanEnable() {
        // SMAppService.mainApp reports .notFound for an installed app that was never registered.
        let service = FakeLaunchAtLoginService(status: .notFound)
        let model = LaunchAtLoginModel(service: service)
        XCTAssertTrue(model.canToggle)
        XCTAssertFalse(model.isEnabled)

        model.setEnabled(true)
        XCTAssertEqual(service.registerCalls, 1)
        XCTAssertEqual(model.status, .enabled)
        XCTAssertNil(model.errorMessage)
    }

    func testUnbundledServiceReportsUnavailableAndIgnoresToggle() {
        let liveUnbundled = SystemLaunchAtLoginService(isBundledApp: { false })
        XCTAssertEqual(liveUnbundled.status, .unavailable)

        let service = FakeLaunchAtLoginService(status: .unavailable)
        let model = LaunchAtLoginModel(service: service)
        XCTAssertFalse(model.canToggle)
        XCTAssertFalse(model.isEnabled)

        model.setEnabled(true)
        XCTAssertEqual(service.registerCalls, 0)
        XCTAssertEqual(model.status, .unavailable)
    }
}

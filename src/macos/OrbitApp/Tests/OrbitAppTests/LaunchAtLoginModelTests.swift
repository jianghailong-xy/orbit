import Foundation
import XCTest
import OrbitKit
@testable import OrbitApp

/// The model calls the service from detached tasks, so the fake guards its state with a lock and
/// records whether each call ran on the main thread.
private final class FakeLaunchAtLoginService: LaunchAtLoginService, @unchecked Sendable {
    struct StubError: LocalizedError {
        let errorDescription: String?
    }

    private let lock = NSLock()
    private var _status: LaunchAtLoginStatus
    private var _registerCalls = 0
    private var _unregisterCalls = 0
    private var _openSettingsCalls = 0
    private var _calledOnMainThread = false
    private var _registerStarted = false

    var registerOutcome: Result<LaunchAtLoginStatus, Error>?
    var unregisterOutcome: Result<LaunchAtLoginStatus, Error>?
    /// When set, `register()` waits on it, standing in for a slow login-items service.
    var registerGate: DispatchSemaphore?

    init(status: LaunchAtLoginStatus = .notRegistered) {
        _status = status
    }

    private func locked<T>(_ body: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return body()
    }

    private func noteThread() {
        if Thread.isMainThread { locked { _calledOnMainThread = true } }
    }

    var status: LaunchAtLoginStatus {
        get { noteThread(); return locked { _status } }
        set { locked { _status = newValue } }
    }
    var registerCalls: Int { locked { _registerCalls } }
    var unregisterCalls: Int { locked { _unregisterCalls } }
    var openSettingsCalls: Int { locked { _openSettingsCalls } }
    var calledOnMainThread: Bool { locked { _calledOnMainThread } }
    var registerStarted: Bool { locked { _registerStarted } }

    func register() throws {
        noteThread()
        locked { _registerCalls += 1; _registerStarted = true }
        registerGate?.wait()
        switch registerOutcome {
        case .success(let next):
            locked { _status = next }
        case .failure(let error):
            throw error
        case nil:
            locked { _status = .enabled }
        }
    }

    func unregister() throws {
        noteThread()
        locked { _unregisterCalls += 1 }
        switch unregisterOutcome {
        case .success(let next):
            locked { _status = next }
        case .failure(let error):
            throw error
        case nil:
            locked { _status = .notRegistered }
        }
    }

    func openSystemSettingsLoginItems() {
        locked { _openSettingsCalls += 1 }
    }
}

@MainActor
final class LaunchAtLoginModelTests: XCTestCase {
    private func loadedModel(_ service: FakeLaunchAtLoginService) async -> LaunchAtLoginModel {
        let model = LaunchAtLoginModel(service: service)
        await model.refresh()
        return model
    }

    func testNotLoadedUntilFirstRefresh() async {
        let service = FakeLaunchAtLoginService(status: .enabled)
        let model = LaunchAtLoginModel(service: service)
        XCTAssertFalse(model.loaded)
        XCTAssertFalse(model.canToggle)
        XCTAssertFalse(model.isUnavailable, "the dev-build hint must not flash before the status is read")

        await model.refresh()
        XCTAssertTrue(model.loaded)
        XCTAssertTrue(model.isEnabled)
        XCTAssertTrue(model.canToggle)
    }

    func testEnableAndDisableTransitions() async {
        let service = FakeLaunchAtLoginService(status: .notRegistered)
        let model = await loadedModel(service)

        XCTAssertFalse(model.isEnabled)
        XCTAssertTrue(model.canToggle)

        await model.setEnabled(true)
        XCTAssertEqual(service.registerCalls, 1)
        XCTAssertEqual(model.status, .enabled)
        XCTAssertTrue(model.isEnabled)
        XCTAssertNil(model.errorMessage)

        await model.setEnabled(false)
        XCTAssertEqual(service.unregisterCalls, 1)
        XCTAssertEqual(model.status, .notRegistered)
        XCTAssertFalse(model.isEnabled)
        XCTAssertNil(model.errorMessage)
    }

    func testServiceIsNeverCalledOnTheMainThread() async {
        let service = FakeLaunchAtLoginService(status: .notRegistered)
        let model = await loadedModel(service)
        await model.setEnabled(true)
        await model.setEnabled(false)
        await model.refresh()
        XCTAssertFalse(service.calledOnMainThread,
                       "SMAppService calls block for seconds; on the main thread they freeze the window")
    }

    func testSlowRegisterKeepsTheUIResponsiveAndShowsTheValueAskedFor() async throws {
        let service = FakeLaunchAtLoginService(status: .notRegistered)
        let gate = DispatchSemaphore(value: 0)
        service.registerGate = gate
        let model = await loadedModel(service)

        let press = Task { await model.setEnabled(true) }
        for _ in 0..<200 where !service.registerStarted {
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertTrue(service.registerStarted)

        // The main actor is free while macOS works: the switch already reads on, a spinner shows,
        // and a second press is refused.
        XCTAssertTrue(model.isWorking)
        XCTAssertTrue(model.isEnabled)
        XCTAssertFalse(model.canToggle)
        await model.setEnabled(false)
        XCTAssertEqual(service.unregisterCalls, 0)
        await model.refresh()
        XCTAssertTrue(model.isEnabled, "a refresh must not undo the value being applied")

        gate.signal()
        await press.value
        XCTAssertFalse(model.isWorking)
        XCTAssertEqual(model.status, .enabled)
        XCTAssertTrue(model.isEnabled)
        XCTAssertTrue(model.canToggle)
    }

    func testRequiresApprovalFlowAndRefreshAfterSystemSettings() async {
        let service = FakeLaunchAtLoginService(status: .notRegistered)
        service.registerOutcome = .success(.requiresApproval)
        let model = await loadedModel(service)

        await model.setEnabled(true)
        XCTAssertEqual(model.status, .requiresApproval)
        XCTAssertTrue(model.isEnabled)
        XCTAssertTrue(model.showsApprovalNotice)
        XCTAssertNil(model.errorMessage)

        model.openSystemSettings()
        XCTAssertEqual(service.openSettingsCalls, 1)

        // User approves Orbitd in macOS System Settings and returns to the app.
        service.status = .enabled
        await model.refresh()
        XCTAssertEqual(model.status, .enabled)
        XCTAssertTrue(model.isEnabled)
        XCTAssertFalse(model.showsApprovalNotice)
    }

    func testCanUnregisterWhileRequiresApproval() async {
        let service = FakeLaunchAtLoginService(status: .requiresApproval)
        let model = await loadedModel(service)

        await model.setEnabled(false)
        XCTAssertEqual(service.unregisterCalls, 1)
        XCTAssertEqual(model.status, .notRegistered)
        XCTAssertFalse(model.isEnabled)
        XCTAssertFalse(model.showsApprovalNotice)
    }

    func testFailureSurfacesErrorAndReconcilesState() async {
        let service = FakeLaunchAtLoginService(status: .notRegistered)
        service.registerOutcome = .failure(FakeLaunchAtLoginService.StubError(errorDescription: "Permission denied"))
        let model = await loadedModel(service)

        await model.setEnabled(true)
        XCTAssertEqual(model.status, .notRegistered)
        XCTAssertFalse(model.isEnabled)
        XCTAssertFalse(model.isWorking)
        XCTAssertEqual(model.errorMessage, "Couldn't enable launch at login: Permission denied")

        // External change clears the stale error on refresh.
        service.status = .enabled
        await model.refresh()
        XCTAssertEqual(model.status, .enabled)
        XCTAssertNil(model.errorMessage)
    }

    func testNeverRegisteredInstalledAppReportingNotFoundCanEnable() async {
        // SMAppService.mainApp reports .notFound for an installed app that was never registered.
        let service = FakeLaunchAtLoginService(status: .notFound)
        let model = await loadedModel(service)
        XCTAssertTrue(model.canToggle)
        XCTAssertFalse(model.isEnabled)

        await model.setEnabled(true)
        XCTAssertEqual(service.registerCalls, 1)
        XCTAssertEqual(model.status, .enabled)
        XCTAssertNil(model.errorMessage)
    }

    func testUnbundledServiceReportsUnavailableAndIgnoresToggle() async {
        let liveUnbundled = SystemLaunchAtLoginService(isBundledApp: { false })
        XCTAssertEqual(liveUnbundled.status, .unavailable)

        let service = FakeLaunchAtLoginService(status: .unavailable)
        let model = await loadedModel(service)
        XCTAssertFalse(model.canToggle)
        XCTAssertFalse(model.isEnabled)
        XCTAssertTrue(model.isUnavailable)

        await model.setEnabled(true)
        XCTAssertEqual(service.registerCalls, 0)
        XCTAssertEqual(model.status, .unavailable)
    }
}

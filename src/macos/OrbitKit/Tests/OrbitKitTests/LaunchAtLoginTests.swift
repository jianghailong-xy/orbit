import Foundation
import XCTest
@testable import OrbitKit

final class LaunchAtLoginTests: XCTestCase {
    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String { "\(path) was not found above this test file." }
    }

    private func repoSource(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir.deleteLastPathComponent()
        }
        throw SourceMissing(path: relative)
    }

    func testStatusToggleAndApprovalSemantics() {
        XCTAssertTrue(LaunchAtLoginStatus.enabled.isOn)
        XCTAssertTrue(LaunchAtLoginStatus.enabled.canToggle)
        XCTAssertFalse(LaunchAtLoginStatus.enabled.showsApprovalNotice)

        XCTAssertFalse(LaunchAtLoginStatus.notRegistered.isOn)
        XCTAssertTrue(LaunchAtLoginStatus.notRegistered.canToggle)
        XCTAssertFalse(LaunchAtLoginStatus.notRegistered.showsApprovalNotice)

        // Pending approval stays switched on so the user can turn it back off or approve in System Settings.
        XCTAssertTrue(LaunchAtLoginStatus.requiresApproval.isOn)
        XCTAssertTrue(LaunchAtLoginStatus.requiresApproval.canToggle)
        XCTAssertTrue(LaunchAtLoginStatus.requiresApproval.showsApprovalNotice)

        // An installed app that was never registered reports notFound; it must stay toggleable.
        XCTAssertFalse(LaunchAtLoginStatus.notFound.isOn)
        XCTAssertTrue(LaunchAtLoginStatus.notFound.canToggle)
        XCTAssertFalse(LaunchAtLoginStatus.notFound.showsApprovalNotice)

        XCTAssertFalse(LaunchAtLoginStatus.unavailable.isOn)
        XCTAssertFalse(LaunchAtLoginStatus.unavailable.canToggle)
        XCTAssertFalse(LaunchAtLoginStatus.unavailable.showsApprovalNotice)
    }

    func testFailedMessageFormatsReason() {
        XCTAssertEqual(
            LaunchAtLoginCopy.failedMessage(enabling: true, reason: "Operation not permitted"),
            "Couldn't enable launch at login: Operation not permitted"
        )
        XCTAssertEqual(
            LaunchAtLoginCopy.failedMessage(enabling: false, reason: "  "),
            "Couldn't disable launch at login."
        )
    }

    func testMacAppWiresLaunchAtLoginAndExcludesModelFromIOS() throws {
        let app = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/OrbitApp.swift")
        XCTAssertTrue(app.contains("@State private var launchAtLogin = LaunchAtLoginModel()"))
        XCTAssertTrue(app.contains(".environment(launchAtLogin)"))

        XCTAssertTrue(app.contains("RunnerManagerWindow().environment(model).environment(launchAtLogin)"),
                      "the standalone This Mac window draws the At login card too")

        // Launch at login is per-Mac, so it sits on This Mac beside the runner, not on General or Updates.
        let core = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SettingsMacCorePages.swift")
        XCTAssertFalse(core.contains("LaunchAtLoginMacSection"))

        let pane = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/RunnerControlPane.swift")
        XCTAssertTrue(pane.contains("struct LaunchAtLoginMacSection: View"))
        XCTAssertTrue(pane.contains("serviceSection\n        LaunchAtLoginMacSection(runnerConnected: control.serviceInstalled)"))
        XCTAssertTrue(pane.contains("LaunchAtLoginMacSection(runnerConnected: false)\n        proxySection(forConnect: true)"))
        XCTAssertTrue(pane.contains("SettingsMacSection(title: LaunchAtLoginCopy.sectionTitle(l10n))"))
        XCTAssertTrue(pane.contains("title: LaunchAtLoginCopy.runnerTitle(l10n)"))
        XCTAssertTrue(pane.contains("SettingsMacSwitch(label: LaunchAtLoginCopy.toggleTitle(l10n), isOn: toggleBinding)"))
        XCTAssertTrue(pane.contains(".task { await launchAtLogin.refresh() }"))
        XCTAssertTrue(pane.contains("set: { enabled in Task { await launchAtLogin.setEnabled(enabled, l10n: l10n) } }"),
                      "the switch must not call SMAppService on the main thread")
        XCTAssertTrue(pane.contains(".onChange(of: scenePhase)"))

        let shell = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SettingsMacShell.swift")
        XCTAssertTrue(shell.contains("case .thisMac: SettingsMacThisMacPage()"))
        XCTAssertTrue(shell.contains("LocalMacSidebarState.matches("))
        let kit = try repoSource("src/macos/OrbitKit/Sources/OrbitKit/App/RunnerControl.swift")
        let keywords = try XCTUnwrap(kit.range(of: "public static let localKeywords").map { kit[$0.lowerBound...].prefix(400) })
        XCTAssertTrue(keywords.contains("LaunchAtLoginCopy.sectionTitle"))
        XCTAssertTrue(keywords.contains("LaunchAtLoginCopy.toggleTitle"))
        XCTAssertFalse(shell.contains("$0 == .updates && (matches(LaunchAtLoginCopy"))

        let iosSpec = try repoSource("src/ios/project.yml")
        XCTAssertTrue(iosSpec.contains("\"LaunchAtLoginModel.swift\""),
                      "macOS-only SMAppService model must be excluded from the iOS target")
    }

    func testCardFreeTaskCreatesPreferencesDecodeDefaultAndEncode() throws {
        let absent = try JSONDecoder().decode(UserPreferences.self, from: Data("{}".utf8))
        XCTAssertNil(absent.cardFreeTaskCreates)
        XCTAssertEqual(absent.cardFreeTaskAllowance, 8)

        let zero = try JSONDecoder().decode(UserPreferences.self, from: Data(#"{"cardFreeTaskCreates":0}"#.utf8))
        XCTAssertEqual(zero.cardFreeTaskCreates, 0)
        XCTAssertEqual(zero.cardFreeTaskAllowance, 0)

        let custom = try JSONDecoder().decode(UserPreferences.self, from: Data(#"{"cardFreeTaskCreates":12}"#.utf8))
        XCTAssertEqual(custom.cardFreeTaskAllowance, 12)

        let outOfRange = try JSONDecoder().decode(UserPreferences.self, from: Data(#"{"cardFreeTaskCreates":99}"#.utf8))
        XCTAssertEqual(outOfRange.cardFreeTaskAllowance, 8)

        let badType = try JSONDecoder().decode(UserPreferences.self, from: Data(#"{"cardFreeTaskCreates":"5"}"#.utf8))
        XCTAssertNil(badType.cardFreeTaskCreates)
        XCTAssertEqual(badType.cardFreeTaskAllowance, 8)

        let encoded = try JSONSerialization.jsonObject(
            with: JSONEncoder().encode(UpdatePreferencesRequest(cardFreeTaskCreates: 0))
        ) as? [String: Any]
        XCTAssertEqual(encoded?["cardFreeTaskCreates"] as? Int, 0)

        let general = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/SettingsMacCorePages.swift")
        XCTAssertTrue(general.contains("settingRowBlock(\"cardFreeTaskCreates\")"))
    }
}

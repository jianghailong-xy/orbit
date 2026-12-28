import Foundation
import XCTest
@testable import OrbitKit

/// Shared catalog-key parity between Web `src/web/src/lib/runnerAccountCopy.ts` and OrbitKit's
/// `RunnerAccountCopy`, verifying that both clients reference identical `settings.*` catalog keys
/// and render properly in both `en` and `zh-Hans`.
final class RunnerAccountCopyParityTests: XCTestCase {
    private static let webCopy = "src/web/src/lib/runnerAccountCopy.ts"
    private static let swiftCopy = "src/macos/OrbitKit/Sources/OrbitKit/App/RunnerAccountCopy.swift"

    private static let sharedKeys: [String] = [
        "runnerAccountRemoveTitle",
        "runnerAccountRemoveDetail",
        "runnerDefaultRemoveDetail",
        "runnerAccountRemoveDetailAutomatic",
        "runnerAccountRemoveDetailLast",
        "runnerDefaultRemovedLine",
        "runnerDefaultUseAgain",
        "runnerDefaultUseAgainFailed",
        "runnerAccountInUseOne",
        "runnerAccountInUseMany",
        "runnerAccountMovingOne",
        "runnerAccountMovingMany",
        "runnerAccountInUseOpen",
        "runnerAccountInUseRunning",
        "runnerAccountInUseWaiting",
        "runnerAccountInUseUntitled",
        "runnerAccountSetDefault",
        "runnerAccountSetDefaultHint",
        "runnerAccountSetDefaultOffline",
        "runnerAccountSetDefaultUpdate",
        "runnerAccountSetDefaultBusy",
        "runnerAccountSetDefaultTitle",
        "runnerAccountSetDefaultDetail",
        "runnerAccountSetDefaultConfirm",
        "runnerAccountSettingDefault",
        "runnerAccountSettingDefaultOne",
        "runnerAccountSettingDefaultMany",
        "runnerAccountSettingDefaultTerminal",
        "runnerAccountSetDefaultFailed",
        "runnerAccountSetDefaultUnchanged",
        "runnerAccountFormerDefault",
        "runnerDefaultSignOutTitle",
        "runnerDefaultSignOutDetail",
        "runnerDefaultSignOutTerminal",
        "runnerDefaultSignOutConfirm",
        "runnerDefaultSignOut",
        "runnerDefaultSigningOut",
        "runnerDefaultSignOutRunningOne",
        "runnerDefaultSignOutRunningMany",
        "runnerDefaultSignOutRunningDetail",
        "runnerDefaultSignOutFailed",
    ]

    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(Self.webCopy).path) { return dir }
            dir = dir.deletingLastPathComponent()
        }
        throw NSError(domain: "RunnerAccountCopyParityTests", code: 1)
    }

    private func source(_ relative: String) throws -> String {
        try String(contentsOf: try repoRoot().appendingPathComponent(relative), encoding: .utf8)
    }

    func testSharedCatalogKeysMatchAcrossWebAndSwift() throws {
        let web = try source(Self.webCopy)
        let swift = try source(Self.swiftCopy)
        for key in Self.sharedKeys {
            XCTAssertTrue(web.contains("settings.\(key)"), "Web runnerAccountCopy.ts missing settings.\(key)")
            XCTAssertTrue(swift.contains("OrbitL10n.Settings.\(key)"), "Swift RunnerAccountCopy.swift missing OrbitL10n.Settings.\(key)")
        }
    }

    func testRendersInEnglishAndSimplifiedChinese() {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)

        XCTAssertEqual(RunnerAccountCopy.runnerAccountRemoveTitle(name: "Default", l10n: en), "Remove Default?")
        XCTAssertEqual(
            RunnerAccountCopy.runnerAccountRemoveTitle(name: "Default", l10n: zh),
            zh.t(OrbitL10n.Settings.runnerAccountRemoveTitle, ["name": .text("Default")])
        )
        XCTAssertNotEqual(
            RunnerAccountCopy.runnerAccountRemoveTitle(name: "Default", l10n: en),
            RunnerAccountCopy.runnerAccountRemoveTitle(name: "Default", l10n: zh)
        )

        XCTAssertEqual(RunnerAccountCopy.runnerDefaultRemovedLine(name: "Default", dir: "~/.codex", l10n: en), "Default · ~/.codex isn’t used by Orbit")
        XCTAssertEqual(
            RunnerAccountCopy.runnerDefaultRemovedLine(name: "Default", dir: "~/.codex", l10n: zh),
            zh.t(OrbitL10n.Settings.runnerDefaultRemovedLine, ["name": .text("Default"), "dir": .text("~/.codex")])
        )

        XCTAssertEqual(RunnerAccountCopy.runnerAccountSetDefaultTitle(name: "Work", l10n: en), "Make Work the default?")
        XCTAssertEqual(
            RunnerAccountCopy.runnerAccountSetDefaultTitle(name: "Work", l10n: zh),
            zh.t(OrbitL10n.Settings.runnerAccountSetDefaultTitle, ["name": .text("Work")])
        )

        XCTAssertEqual(RunnerAccountCopy.runnerDefaultSignOutRunningMany(count: 3, name: "Default", l10n: en), "3 sessions are running on Default. Sign out anyway?")
        XCTAssertEqual(
            RunnerAccountCopy.runnerDefaultSignOutRunningMany(count: 3, name: "Default", l10n: zh),
            zh.t(OrbitL10n.Settings.runnerDefaultSignOutRunningMany, ["count": .text("3"), "name": .text("Default")])
        )
    }
}

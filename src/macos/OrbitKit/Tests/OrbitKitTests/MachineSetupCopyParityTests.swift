import Foundation
import XCTest
@testable import OrbitKit

/// Shared catalog-key parity between Web `src/web/src/lib/machineSetupCopy.ts` and OrbitKit's
/// `MachineSetupCopy`, verifying identical `settings.machineSetup*` catalog keys and `en`/`zh-Hans` output.
final class MachineSetupCopyParityTests: XCTestCase {
    private static let webCopy = "src/web/src/lib/machineSetupCopy.ts"
    private static let swiftCopy = "src/macos/OrbitKit/Sources/OrbitKit/App/MachineSetupCopy.swift"

    private static let sharedKeys: [String] = [
        "machineSetupTitle",
        "machineSetupNeedsUpdate",
        "machineSetupOpenMachine",
        "machineSetupFolder",
        "machineSetupNewFolderName",
        "machineSetupFolderHint",
        "machineSetupNewFolderMeta",
        "machineSetupNewFolderDone",
        "machineSetupNewFolderInvalid",
        "machineSetupNewFolderIsFile",
        "machineSetupOr",
        "machineSetupFolderNameInstead",
        "machineSetupFromGithub",
        "machineSetupNewTag",
        "machineSetupGithubMeta",
        "machineSetupConnectGithub",
        "machineSetupConnectGithubMeta",
        "machineSetupGithubSignInAgain",
        "machineSetupReconnectGithub",
        "machineSetupGithubConnectFailed",
        "machineSetupGithubAccount",
        "machineSetupGithubAccountWithRepos",
        "machineSetupGithubSearch",
        "machineSetupGithubNotListed",
        "machineSetupGithubAddRepositories",
        "machineSetupGithubLoading",
        "machineSetupGithubNone",
        "machineSetupGithubListFailed",
        "machineSetupGithubPrivate",
        "machineSetupGithubClonedMeta",
        "machineSetupOtherBranch",
        "machineSetupDefaultBranch",
        "machineSetupBranch",
        "machineSetupGithubFolderExists",
        "machineSetupGithubDone",
        "machineSetupGithubDonePath",
        "machineSetupCloneUpdating",
        "machineSetupCloneNeedsUpdate",
        "machineSetupPushedJustNow",
        "machineSetupPushedMinutesAgo",
        "machineSetupPushedHoursAgo",
        "machineSetupPushedYesterday",
        "machineSetupPushedOnDate",
        "machineSetupChange",
        "machineSetupChecking",
        "machineSetupNoSuchDirectory",
        "machineSetupFoundPrefix",
        "machineSetupNotGit",
        "machineSetupGit",
        "machineSetupGitBranch",
        "machineSetupNotADirectory",
        "machineSetupNoAnswer",
        "machineSetupCouldNotCheck",
        "machineSetupCheckAgain",
        "machineSetupOnAKey",
        "machineSetupOnAPool",
        "machineSetupNewWorkspaceTitle",
        "machineSetupNewWorkspaceLead",
        "machineSetupNewFolderWithWorkspace",
        "machineSetupName",
        "machineSetupNamePlaceholder",
        "machineSetupNameHint",
        "machineSetupNameEdited",
        "machineSetupNameEmpty",
        "machineSetupOfflineCreate",
        "machineSetupConnectingCreate",
        "machineSetupUpdatingCreate",
        "machineSetupFolderOrPathHint",
        "machineSetupPathUnchecked",
        "machineSetupCreate",
        "machineSetupCreateFailed",
        "machineSetupComposerPlaceholder",
        "machineSetupHeldWaiting",
        "machineSetupCreatedWorkspace",
        "machineSetupCreatedOn",
        "machineSetupCreatedRename",
        "machineSetupCreatedSettings",
        "machineSetupCreatedRenameLabel",
        "machineSetupCreatedRenameFailed",
        "machineSetupCloneCloning",
        "machineSetupCloneWaiting",
        "machineSetupCloneCouldNot",
        "machineSetupCloneCouldNotWhy",
        "machineSetupCloneAppRemoved",
        "machineSetupCloneInstallOnGithub",
        "machineSetupCloneSignInExpired",
        "machineSetupCloneReconnect",
        "machineSetupCloneRetry",
        "machineSetupCloneRetryFailed",
        "machineSetupCloneStartsWhenDone",
        "machineSetupStartASession",
        "machineSetupRegisterNext",
    ]

    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(Self.webCopy).path) { return dir }
            dir = dir.deletingLastPathComponent()
        }
        throw NSError(domain: "MachineSetupCopyParityTests", code: 1)
    }

    private func source(_ relative: String) throws -> String {
        try String(contentsOf: try repoRoot().appendingPathComponent(relative), encoding: .utf8)
    }

    func testSharedCatalogKeysMatchAcrossWebAndSwift() throws {
        let web = try source(Self.webCopy)
        let swift = try source(Self.swiftCopy)
        for key in Self.sharedKeys {
            XCTAssertTrue(web.contains("settings.\(key)"), "Web machineSetupCopy.ts missing settings.\(key)")
            XCTAssertTrue(swift.contains("OrbitL10n.Settings.\(key)"), "Swift MachineSetupCopy.swift missing OrbitL10n.Settings.\(key)")
        }
    }

    func testRendersInEnglishAndSimplifiedChinese() {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)

        XCTAssertEqual(MachineSetupCopy.setupTitle(machine: "studio-mac", l10n: en), "Set up studio-mac")
        XCTAssertEqual(
            MachineSetupCopy.setupTitle(machine: "studio-mac", l10n: zh),
            zh.t(OrbitL10n.Settings.machineSetupTitle, ["machine": .text("studio-mac")])
        )
        XCTAssertNotEqual(
            MachineSetupCopy.setupTitle(machine: "studio-mac", l10n: en),
            MachineSetupCopy.setupTitle(machine: "studio-mac", l10n: zh)
        )

        XCTAssertEqual(MachineSetupCopy.setupGithubAccount(login: "octocat", repositories: 1, l10n: en), "Signed in to GitHub as @octocat · 1 repository")
        XCTAssertEqual(MachineSetupCopy.setupGithubAccount(login: "octocat", repositories: 3, l10n: en), "Signed in to GitHub as @octocat · 3 repositories")
        XCTAssertEqual(MachineSetupCopy.setupGithubAccount(login: "octocat", repositories: nil, l10n: en), "Signed in to GitHub as @octocat")
        XCTAssertNotEqual(
            MachineSetupCopy.setupGithubAccount(login: "octocat", repositories: 3, l10n: en),
            MachineSetupCopy.setupGithubAccount(login: "octocat", repositories: 3, l10n: zh)
        )

        let now = RelativeTime.parse("2026-10-20T12:00:00Z")!
        XCTAssertEqual(MachineSetupCopy.pushedAgo("2026-10-20T11:55:00Z", now: now, l10n: en), "pushed 5 minutes ago")
        XCTAssertEqual(
            MachineSetupCopy.pushedAgo("2026-10-20T11:55:00Z", now: now, l10n: zh),
            zh.t(OrbitL10n.Settings.machineSetupPushedMinutesAgo, ["count": .number(5)])
        )
        XCTAssertEqual(MachineSetupCopy.pushedAgo("2026-10-01T12:00:00Z", now: now, l10n: en), "pushed Oct 1")
        XCTAssertNotEqual(
            MachineSetupCopy.pushedAgo("2026-10-01T12:00:00Z", now: now, l10n: en),
            MachineSetupCopy.pushedAgo("2026-10-01T12:00:00Z", now: now, l10n: zh)
        )
    }
}

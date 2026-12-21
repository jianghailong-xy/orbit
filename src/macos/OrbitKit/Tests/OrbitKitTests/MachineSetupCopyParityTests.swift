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

    /// The setup card's own words (web `MachineSetupCard.tsx`, Swift `MachineSetupCard.swift`) and the workspace
    /// Machines panel's (web `WorkspaceMachinesPanel.tsx`, OrbitKit `WorkspaceMachineRow`) are the same catalog keys.
    private static let cardKeys: [String] = [
        "machineSetupSource", "machineSetupFromMachine", "machineSetupGithubSub", "machineSetupLocalSub",
        "machineSetupConnect", "machineSetupFolderType", "machineSetupExistingFolder", "machineSetupFullPath",
        "machineSetupRunOn", "machineSetupAddMore",
    ]
    private static let panelKeys: [String] = [
        "machinePanelLastMachine", "machinePanelDragHint", "machinePanelManageHint", "machinePanelLocalOne",
        "machinePanelAdd", "machinePanelRemove", "machinePanelAutoHint", "machinePanelManualHint",
        "machinePanelManualNever", "machinePanelPriority", "machinePanelCloningPercent", "machinePanelCloning",
        "machinePanelCloneFailed", "machinePanelCloneFailedWhy",
    ]

    func testTheCardAndThePanelDrawTheWebsKeys() throws {
        let webCard = try source("src/web/src/components/MachineSetupCard.tsx")
        let swiftCard = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/MachineSetupCard.swift")
        for key in Self.cardKeys {
            XCTAssertTrue(webCard.contains("'projects.\(key)'"), "MachineSetupCard.tsx missing projects.\(key)")
            XCTAssertTrue(swiftCard.contains("OrbitL10n.Projects.\(key)"), "MachineSetupCard.swift missing OrbitL10n.Projects.\(key)")
        }
        let webPanel = try source("src/web/src/components/settings/WorkspaceMachinesPanel.tsx")
        let swiftPanel = try source("src/macos/OrbitKit/Sources/OrbitKit/App/WorkspaceMachineRow.swift")
        for key in Self.panelKeys {
            XCTAssertTrue(webPanel.contains("'projects.\(key)'"), "WorkspaceMachinesPanel.tsx missing projects.\(key)")
            XCTAssertTrue(swiftPanel.contains("OrbitL10n.Projects.\(key)"), "WorkspaceMachineRow.swift missing OrbitL10n.Projects.\(key)")
        }
    }

    func testThePanelRendersInEnglishAndSimplifiedChinese() {
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(WorkspaceMachineRow.lastNote, "Cannot remove the last machine. Delete the workspace instead.")
        XCTAssertEqual(WorkspaceMachineRow.lastNote(zh), zh.t(OrbitL10n.Projects.machinePanelLastMachine))
        XCTAssertNotEqual(WorkspaceMachineRow.lastNote(zh), WorkspaceMachineRow.lastNote)
        XCTAssertEqual(WorkspaceMachineRow.priority(2), "Priority 2")
        XCTAssertNotEqual(WorkspaceMachineRow.priority(2, l10n: zh), "Priority 2")
        XCTAssertEqual(WorkspaceMachineRow.cloneFailure("boom"), "Couldn't clone: boom")
        XCTAssertEqual(WorkspaceMachineRow.cloneFailure(nil, l10n: zh), zh.t(OrbitL10n.Projects.machinePanelCloneFailed))
        // Online in the reader's language reads as Ready; a clone under way says so in that language.
        let online = zh.t(OrbitL10n.Settings.runnerOnline)
        XCTAssertEqual(WorkspaceMachineRow.status(online: true, presence: online, cloneState: nil, clones: true, l10n: zh).label,
                       zh.t(OrbitL10n.Projects.landingPageReady))
        XCTAssertEqual(WorkspaceMachineRow.status(online: true, presence: "Online", cloneState: nil, clones: true).label, "Ready")
        XCTAssertEqual(WorkspaceMachineRow.status(online: true, presence: online, cloneState: "CLONING", clones: true,
                                                  progress: 40, l10n: zh).label,
                       zh.t(OrbitL10n.Projects.machinePanelCloningPercent, ["progress": "40"]))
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

import Foundation
import XCTest
@testable import OrbitKit

/// Settings → GitHub copy parity across Web (`githubIntegration.ts`, `GithubIntegrationPage.tsx`) and OrbitKit
/// (`GithubCopy.swift`): both clients reference the same shared `settings.github*` catalog keys and render in `en` and `zh-Hans`.
final class GithubCopyParityTests: XCTestCase {
    private static let lib = "src/web/src/lib/githubIntegration.ts"
    private static let page = "src/web/src/pages/GithubIntegrationPage.tsx"
    private static let swift = "src/macos/OrbitKit/Sources/OrbitKit/App/GithubCopy.swift"

    private let en = OrbitL10n(.en)
    private let zh = OrbitL10n(.zhHans)

    private enum ParityError: Error { case noRepo }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let file = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: file.path) { return try String(contentsOf: file, encoding: .utf8) }
            dir = dir.deletingLastPathComponent()
        }
        throw ParityError.noRepo
    }

    func testSharedCatalogKeysMatchAcrossWebAndSwift() throws {
        let web = try source(Self.lib) + "\n" + source(Self.page)
        let swift = try source(Self.swift)

        let keys: [(String, String)] = [
            ("settings.pageGithub", "OrbitL10n.Settings.pageGithub"),
            ("settings.githubRowHint", "OrbitL10n.Settings.githubRowHint"),
            ("settings.githubNotSetUp", "OrbitL10n.Settings.githubNotSetUp"),
            ("settings.githubLoadFailed", "OrbitL10n.Settings.githubLoadFailed"),
            ("common.retry", "OrbitL10n.Common.retry"),
            ("settings.githubAccount", "OrbitL10n.Settings.githubAccount"),
            ("settings.githubBadgeSignInAgain", "OrbitL10n.Settings.githubBadgeSignInAgain"),
            ("settings.githubBadgeConnected", "OrbitL10n.Settings.githubBadgeConnected"),
            ("settings.githubNeedsSignInAgain", "OrbitL10n.Settings.githubNeedsSignInAgain"),
            ("settings.githubConnectedSince", "OrbitL10n.Settings.githubConnectedSince"),
            ("settings.githubReconnect", "OrbitL10n.Settings.githubReconnect"),
            ("settings.githubDisconnect", "OrbitL10n.Settings.githubDisconnect"),
            ("settings.githubDisconnectTitle", "OrbitL10n.Settings.githubDisconnectTitle"),
            ("settings.githubDisconnectNoWorkspaces", "OrbitL10n.Settings.githubDisconnectNoWorkspaces"),
            ("settings.githubDisconnectWarning", "OrbitL10n.Settings.githubDisconnectWarning"),
            ("settings.githubConnectLead", "OrbitL10n.Settings.githubConnectLead"),
            ("settings.githubConnect", "OrbitL10n.Settings.githubConnect"),
            ("settings.githubInstalledWhere", "OrbitL10n.Settings.githubInstalledWhere"),
            ("settings.githubNoAnswer", "OrbitL10n.Settings.githubNoAnswer"),
            ("settings.githubConfigureOnGithub", "OrbitL10n.Settings.githubConfigureOnGithub"),
            ("settings.githubInstallOnGithub", "OrbitL10n.Settings.githubInstallOnGithub"),
            ("settings.githubInstallOnAnother", "OrbitL10n.Settings.githubInstallOnAnother"),
            ("settings.githubWorkspacesFromGithub", "OrbitL10n.Settings.githubWorkspacesFromGithub"),
            ("settings.githubOnMachine", "OrbitL10n.Settings.githubOnMachine"),
            ("settings.githubConnectedToast", "OrbitL10n.Settings.githubConnectedToast"),
            ("settings.githubDisconnectedToast", "OrbitL10n.Settings.githubDisconnectedToast"),
            ("settings.githubDisconnectFailed", "OrbitL10n.Settings.githubDisconnectFailed"),
            ("settings.githubConnectFailed", "OrbitL10n.Settings.githubConnectFailed"),
            ("settings.githubCredentialApp", "OrbitL10n.Settings.githubCredentialApp"),
            ("settings.githubCredentialMachine", "OrbitL10n.Settings.githubCredentialMachine"),
            ("settings.githubCredentialCloning", "OrbitL10n.Settings.githubCredentialCloning"),
            ("settings.githubCredentialFailed", "OrbitL10n.Settings.githubCredentialFailed"),
            ("settings.githubCredentialNotReported", "OrbitL10n.Settings.githubCredentialNotReported"),
            ("settings.githubErrorAccountInUse", "OrbitL10n.Settings.githubErrorAccountInUse"),
            ("settings.githubErrorDenied", "OrbitL10n.Settings.githubErrorDenied"),
            ("settings.githubErrorFlowExpired", "OrbitL10n.Settings.githubErrorFlowExpired"),
            ("settings.githubErrorFallback", "OrbitL10n.Settings.githubErrorFallback"),
            ("settings.githubKindOrganization", "OrbitL10n.Settings.githubKindOrganization"),
            ("settings.githubKindPersonal", "OrbitL10n.Settings.githubKindPersonal"),
            ("settings.githubReposAll", "OrbitL10n.Settings.githubReposAll"),
            ("settings.githubReposSelected", "OrbitL10n.Settings.githubReposSelected"),
            ("settings.githubInstallationSummary", "OrbitL10n.Settings.githubInstallationSummary"),
        ]
        for (webKey, swiftKey) in keys {
            XCTAssertTrue(web.contains("'\(webKey)'"), "Web GitHub integration missing catalog key \(webKey)")
            XCTAssertTrue(swift.contains(swiftKey), "GithubCopy.swift missing catalog key \(swiftKey)")
        }
    }

    func testInstallationTextAndLinks() {
        let mine = GithubInstallation(id: 7, account: "ada", type: "User", repositorySelection: "selected", repositoryCount: 1)
        let org = GithubInstallation(id: 9, account: "orbit-labs", type: "Organization", repositorySelection: "all",
                                     repositoryCount: 11)
        XCTAssertEqual(GithubCopy.installationText(mine, l10n: en), "Personal account · 1 selected repository")
        XCTAssertEqual(GithubCopy.installationText(org, l10n: en), "Organization · All repositories (11)")
        XCTAssertNotEqual(GithubCopy.installationText(mine, l10n: en), GithubCopy.installationText(mine, l10n: zh))
        XCTAssertNotEqual(GithubCopy.installationText(org, l10n: en), GithubCopy.installationText(org, l10n: zh))
        XCTAssertEqual(GithubCopy.installationSettingsURL(mine)?.absoluteString, "https://github.com/settings/installations/7")
        XCTAssertEqual(GithubCopy.installationSettingsURL(org)?.absoluteString,
                       "https://github.com/organizations/orbit-labs/settings/installations/9")
    }

    func testDisconnectCredentialErrorAndDateFormattingInBothLocales() {
        XCTAssertEqual(GithubCopy.disconnectWarning(workspaceCount: 1, l10n: en),
                       "1 workspace keeps its folder. Clones and landings that need GitHub will stop until you connect again.")
        XCTAssertEqual(GithubCopy.disconnectWarning(workspaceCount: 3, l10n: en),
                       "3 workspaces keep their folders. Clones and landings that need GitHub will stop until you connect again.")
        XCTAssertNotEqual(GithubCopy.disconnectWarning(workspaceCount: 1, l10n: en),
                          GithubCopy.disconnectWarning(workspaceCount: 1, l10n: zh))
        XCTAssertEqual(GithubCopy.credentialText(credential: nil, cloneState: "PENDING", l10n: en), "Cloning")
        XCTAssertNotEqual(GithubCopy.credentialText(credential: "github-app", cloneState: nil, l10n: en),
                          GithubCopy.credentialText(credential: "github-app", cloneState: nil, l10n: zh))
        XCTAssertEqual(GithubCopy.errorText("GITHUB_NOT_CONFIGURED", l10n: en), GithubCopy.notSetUp(en))
        XCTAssertNotEqual(GithubCopy.errorText("GITHUB_DENIED", l10n: en), GithubCopy.errorText("GITHUB_DENIED", l10n: zh))
        XCTAssertEqual(GithubCopy.onMachine("mac", l10n: en), "on mac")
        XCTAssertNotEqual(GithubCopy.onMachine("mac", l10n: en), GithubCopy.onMachine("mac", l10n: zh))
        XCTAssertTrue(GithubCopy.connectedSince("2026-11-03T10:00:00Z", l10n: en).hasPrefix("Connected Nov 3 · "))
        XCTAssertNotEqual(GithubCopy.connectedSince("2026-11-03T10:00:00Z", l10n: en),
                          GithubCopy.connectedSince("2026-11-03T10:00:00Z", l10n: zh))
    }

    func testSettingsNamesTheGroupAndRowAsTheWebsNav() throws {
        let nav = try source("src/web/src/components/settings/SettingsLayout.tsx")
        XCTAssertTrue(nav.contains("<NavGroup title={t('settings.groupIntegrations')}>"))
        XCTAssertEqual(en.t(OrbitL10n.Settings.groupIntegrations), GithubCopy.INTEGRATIONS)
        XCTAssertNotEqual(GithubCopy.integrations(en), GithubCopy.integrations(zh))
        let index = try source("src/web/src/pages/settings/settingsIndex.ts")
        XCTAssertTrue(index.contains("{ path: '/settings/integrations/github', label: '\(GithubCopy.TITLE)', labelKey: 'settings.pageGithub' }"))
        XCTAssertEqual(en.t(OrbitL10n.Settings.pageGithub), GithubCopy.TITLE)
    }
}

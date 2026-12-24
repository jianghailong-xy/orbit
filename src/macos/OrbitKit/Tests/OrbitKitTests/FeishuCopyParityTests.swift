import Foundation
import XCTest
@testable import OrbitKit

/// Settings → Feishu says what the web's page says. `FeishuCopy` is a hand-copy of the web's three Feishu files and the
/// names in shared `feishu.ts`; all are read as text here. A missing web file is a failure and never an `XCTSkip`.
final class FeishuCopyParityTests: XCTestCase {
    private enum ParityError: Error { case noRepo(String) }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let file = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: file.path) { return try String(contentsOf: file, encoding: .utf8) }
            dir = dir.deletingLastPathComponent()
        }
        throw ParityError.noRepo(relative)
    }

    /// The web's files as the sentences they draw: literals joined over `+`, a JSX text's line breaks as spaces, and
    /// its escapes undone.
    private func webText() throws -> String {
        let text = try ["src/web/src/pages/FeishuIntegrationPage.tsx", "src/web/src/pages/FeishuAgentSetup.tsx",
                        "src/web/src/pages/FeishuConnectGroupPage.tsx"].map(source).joined(separator: "\n")
        return text
            .replacingOccurrences(of: #"['"`]\s*\+\s*['"`]"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .replacingOccurrences(of: "&apos;", with: "'")
            .replacingOccurrences(of: "&amp;", with: "&")
            .replacingOccurrences(of: "\\'", with: "'")
    }

    func testEverySentenceIsTheWebs() throws {
        let web = try webText()
        typealias C = FeishuCopy
        var sentences = [
            C.description, C.loadFailed, C.notAllowed, C.notAllowedWithApp, C.notAllowedNoApp,
            C.yourApp, C.needsSecret, C.secretUnreadable, C.problem, C.secretSaved, C.secretSavedUnreadable, C.noEvent,
            C.useApp, C.useAppHint, C.alerts, C.alertsHint, C.detail, C.detailHint, C.approvals, C.approvalsHint,
            C.showOrbit, C.showOrbitHint, C.defaultWorkspace, C.defaultWorkspaceHint, C.noDefaultWorkspace,
            C.changeFailed, C.replaceCredentials, C.removeApp, C.removeTitle, C.removeDetail, C.removed, C.removeFailed,
            C.account, C.unnamedOwner, C.noOwner, C.nameUnread, C.nameUnreadDetail, C.copyFixPrompt, C.ownerHint,
            C.codeHint, C.openBot, C.connectAccount, C.anotherCode, C.differentAccount, C.codeFailed, C.disconnect,
            C.disconnectTitle, C.disconnectDetail, C.disconnected, C.disconnectedDetail, C.disconnectFailed,
            C.sendTest, C.sendTestNeedsOwner, C.testSent, C.testSentDetail, C.testFailed,
            C.access, C.openToOthers, C.onlyYou, C.onlyYouHint, C.everyone, C.everyoneHint, C.othersSessions,
            C.workspaceHint, C.chooseWorkspace, C.limitsHint, C.eachPerson, C.everyoneTogether, C.openConsequence,
            C.openAvailability, C.openConsole, C.ownerChannelNote, C.accessOpened, C.accessClosed, C.accessFailed,
            C.groups, C.groupsHint, C.groupsHintOpen, C.groupsLoadFailed, C.noGroups, C.noGroupsOpen, C.unnamedGroup,
            C.ownSettings, C.usesSettingsAbove, C.botRemoved, C.groupOff, C.openGroupOff, C.openGroupIdle,
            C.groupChangeFailed, C.removeGroup, C.removeGroupDetail, C.groupRemoved, C.groupRemoveFailed,
            C.connectApp, C.appIDPlaceholder, C.secretPlaceholder, C.secretAgainPlaceholder, C.credentialsHint,
            C.saveFailed, C.saved, C.savedDetail,
            C.agentTitle, C.agentHelp, C.agentLaunch, C.manageTitle, C.manageHelp, C.manageLaunch, C.launchHint,
            C.launchFailed, C.haveCode, C.checkCode, C.approveTitle, C.codeNotFound, C.codeUnavailable, C.requestOver,
            C.willReplace, C.approveSecretPlaceholder, C.approveSecretHint, C.confirmReplace, C.approve, C.approved,
            C.approvedDetail, C.approveFailed, C.declined, C.declineFailed, C.requestOverTitle("EXPIRED"),
            C.steps, C.stepCreate, C.stepCreateDetail, C.stepPermissions, C.stepPermissionsNote, C.stepCredentials,
            C.stepCredentialsDetail, C.stepConnection, C.stepConnectionDetail, C.stepCallback, C.stepConnectionNote,
            C.stepPublish, C.stepPublishDetail, C.oneConsumer,
            C.agentPrompt(origin: "${origin}"),
            C.groupRemovedFixPrompt(origin: "${origin}", group: "${groupName}"),
        ]
        sentences += C.modes.flatMap { [$0.label, $0.hint] } + C.scopes.flatMap { ["'\($0.name)': ", $0.purpose] }
        for sentence in sentences { XCTAssertTrue(web.contains(sentence), "the web no longer says: \(sentence)") }
    }

    func testTheNavNamesTheRowAsTheWebs() throws {
        let index = try source("src/web/src/pages/settings/settingsIndex.ts")
        XCTAssertTrue(index.contains("{ path: '/settings/integrations/feishu', label: '\(FeishuCopy.title)' }"))
    }

    func testTheConsoleNamesAndLimitsAreTheServers() throws {
        let shared = try source("src/shared/src/feishu.ts")
        func listed(_ name: String) throws -> [String] {
            let start = try XCTUnwrap(shared.range(of: "export const \(name) = ["))
            let end = try XCTUnwrap(shared.range(of: "]", range: start.upperBound..<shared.endIndex))
            return shared[start.upperBound..<end.lowerBound].split(separator: "'").map(String.init)
                .filter { $0.contains(".") || $0.contains(":") }
        }
        XCTAssertEqual(try listed("FEISHU_APP_SCOPES"), FeishuCopy.scopes.map(\.name))
        XCTAssertEqual(try listed("FEISHU_APP_EVENTS"), FeishuCopy.events)
        XCTAssertEqual(try listed("FEISHU_APP_CALLBACKS"), FeishuCopy.callbacks)
        for platform in FeishuPlatform.allCases {
            XCTAssertTrue(shared.contains("\(platform.rawValue): 'https://\(FeishuCopy.host(platform.rawValue))'"))
        }
        XCTAssertTrue(shared.contains("FEISHU_CHAT_MAX_CONCURRENT_LIMIT = \(FeishuCopy.maxAtATime);"))
        XCTAssertTrue(shared.contains("FEISHU_CHAT_SESSIONS_PER_DAY_LIMIT = 10_000;"))
        XCTAssertEqual(FeishuCopy.maxPerDay, 10_000)
    }

    func testASetupCodeIsReadFromACodeOrALinkAndKeepsOnlyItsCharacters() {
        XCTAssertEqual(FeishuCopy.setupCode("  wxyz4-8k2qp \n"), "WXYZ4-8K2QP")
        XCTAssertEqual(FeishuCopy.setupCode("https://orbit.test/settings/integrations/feishu?setup=WXYZ4-8K2QP&x=1"), "WXYZ4-8K2QP")
        XCTAssertEqual(FeishuCopy.setupCode("../../a?b"), "AB")
        XCTAssertEqual(FeishuCopy.setupCode("  "), "")
    }
}

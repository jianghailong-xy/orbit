import Foundation
import XCTest
@testable import OrbitKit

/// Settings → Feishu says what the web's page says, through the same shared catalog keys (`OrbitL10n.Settings`)
/// read by the web's three Feishu files and the names in shared `feishu.ts`. A missing web file is a failure and
/// never an `XCTSkip`.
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

    func testEveryCatalogKeyIsSharedWithWebAndTranslated() throws {
        let web = try ["src/web/src/pages/FeishuIntegrationPage.tsx", "src/web/src/pages/FeishuAgentSetup.tsx",
                       "src/web/src/pages/FeishuConnectGroupPage.tsx"].map(source).joined(separator: "\n")
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        typealias S = OrbitL10n.Settings
        let keys = [
            S.feishuPageDescription, S.feishuLoadFailed, S.feishuNotAllowedNotice, S.feishuNotAllowedWithApp,
            S.feishuNotAllowedNoApp, S.feishuYourApp, S.feishuBadgeNeedsSecret, S.feishuSecretUnreadableNotice,
            S.feishuAppProblemTitle, S.feishuSecretSavedState, S.feishuSecretUnreadableState, S.feishuNoEventsYet,
            S.feishuUseThisApp, S.feishuUseThisAppHint, S.feishuSendAlerts, S.feishuAlertsHint,
            S.feishuIncludeDetails, S.feishuMessageDetailHint, S.feishuAnswerApprovals, S.feishuApprovalsHint,
            S.feishuShowOrbit, S.feishuShowOrbitHint, S.feishuDefaultWorkspace, S.feishuDefaultWorkspaceHint,
            S.feishuNoDefaultWorkspace, S.feishuChangeAppFailed, S.feishuReplaceCredentials, S.feishuRemoveApp,
            S.feishuRemoveAppTitle, S.feishuRemoveAppDescription, S.feishuAppRemoved, S.feishuRemoveAppFailed,
            S.feishuYourFeishuAccount, S.feishuUnknownOwnerName, S.feishuNoOwnerYet, S.feishuOwnerNameMissingTitle,
            S.feishuOwnerNameMissingDesc, S.feishuCopyFixPrompt, S.feishuOwnerHint, S.feishuSendCodeHint,
            S.feishuOpenBot, S.feishuConnectAccount, S.feishuGenerateAnotherCode, S.feishuConnectDifferentAccount,
            S.feishuGenerateCodeFailed, S.feishuDisconnectOwnerTitle, S.feishuDisconnectOwnerDesc,
            S.feishuOwnerDisconnected, S.feishuOwnerDisconnectedDetail, S.feishuDisconnectFailed,
            S.feishuSendTest, S.feishuConnectAccountFirst, S.feishuTestSent, S.feishuTestSentDetail, S.feishuTestFailed,
            S.feishuWhoCanUseBot, S.feishuOpenToOthers, S.feishuAccessOwnerOnly, S.feishuAccessOwnerOnlyHint,
            S.feishuAccessAvailability, S.feishuAccessAvailabilityHint, S.feishuSessionsOthersStart,
            S.feishuWorkspaceSafeHint, S.feishuChooseWorkspace, S.feishuLimitsHint, S.feishuEachPerson,
            S.feishuEveryoneTogether, S.feishuOpenAccessConsequence, S.feishuOpenAccessAvailability,
            S.feishuOpenDevConsole, S.feishuAccessOwnerChannelNote, S.feishuBotOpenToast, S.feishuBotOwnerOnlyToast,
            S.feishuSaveAccessFailed, S.feishuGroupsTitle, S.feishuGroupsHintOwnerOnly, S.feishuGroupsHintOpen,
            S.feishuLoadGroupsFailed, S.feishuNoGroupsConnected, S.feishuNoGroupUsedYet, S.feishuUnnamedGroup,
            S.feishuOwnSettings, S.feishuUsesSettingsAbove, S.feishuOffReasonBotRemoved, S.feishuOffReasonOwner,
            S.feishuOpenGroupOff, S.feishuOpenGroupIdle, S.feishuChangeGroupFailed, S.feishuRemoveGroup,
            S.feishuRemoveGroupDesc, S.feishuGroupRemoved, S.feishuRemoveGroupFailed, S.feishuConnectYourApp,
            S.feishuSecretPastePlaceholder, S.feishuSecretReenterPlaceholder, S.feishuSecretVerifyHint,
            S.feishuSaveAppFailed, S.feishuAppSaved, S.feishuAppSavedDetail, S.feishuSetUpWithAgent,
            S.feishuSetUpWithAgentHelp, S.feishuSetUpWithOrbitAgent, S.feishuConfigureWithAgentTitle,
            S.feishuConfigureWithAgentHelp, S.feishuConfigureWithOrbitAgent, S.feishuOpensCloudBrowser,
            S.feishuStartAgentFailed, S.feishuHaveSetupCodeLink, S.feishuCheckCode, S.feishuApproveAppTitle,
            S.feishuSetupCodeNotFound, S.feishuSetupCodeUnavailable, S.feishuSetupRetryDesc,
            S.feishuReplaceAppWarningTitle, S.feishuApproveSecretPlaceholder, S.feishuApproveSecretHint,
            S.feishuReplaceConfirmCheck, S.feishuApproveAndConnect, S.feishuAppApprovedToast,
            S.feishuAppApprovedDetail, S.feishuApproveFailed, S.feishuSetupDeclinedToast, S.feishuDeclineFailed,
            S.feishuSetupExpiredTitle, S.feishuSetupStepsTitle, S.feishuStep1Title, S.feishuStep1Body,
            S.feishuStep2Title, S.feishuStep2Note, S.feishuStep3Title, S.feishuStep3Body,
            S.feishuStep4Title, S.feishuStep4Body, S.feishuStep4CallbackIntro, S.feishuStep4Note,
            S.feishuStep5Title, S.feishuStep5Body, S.feishuOneConsumerNote,
            S.dingtalkOnlyYou, S.dingtalkGroupFollowsSummary, S.dingtalkSessionGone,
            S.feishuGroupModeDefault, S.feishuGroupModeDefaultHint, S.feishuGroupModePlan, S.feishuGroupModePlanHint,
            S.feishuGroupModeAcceptEdits, S.feishuGroupModeAcceptEditsHint, S.feishuGroupModeAuto,
            S.feishuGroupModeAutoHint, S.feishuGroupModeDontAsk, S.feishuGroupModeDontAskHint,
            S.feishuGroupModeBypass, S.feishuGroupModeBypassHint,
            S.feishuScopeSendAsBot, S.feishuScopeP2pMsg, S.feishuScopeGroupAtMsg, S.feishuScopeMessageRead,
            S.feishuScopeChatRead, S.feishuScopeChatCreate, S.feishuScopeUserBase, S.feishuScopeAppSelfManage,
        ]
        let arguments: [String: OrbitL10n.Argument] = ["time": .text("10:00"), "session": .text("s"), "who": .text("w")]
        for key in keys {
            XCTAssertTrue(web.contains("'\(key)'"), "web no longer references \(key)")
            XCTAssertFalse(en.t(key, arguments).isEmpty, "missing en for \(key)")
            XCTAssertFalse(zh.t(key, arguments).isEmpty, "missing zh-Hans for \(key)")
        }
        // Agent-facing prompts stay English and match the web's prompts.
        XCTAssertTrue(web.contains(FeishuCopy.agentPrompt(origin: "${origin}")))
        XCTAssertTrue(web.contains(FeishuCopy.groupRemovedFixPrompt(origin: "${origin}", group: "${groupName}")))
        // Localized words change between en and zh-Hans.
        XCTAssertNotEqual(FeishuCopy.Words(en).yourApp, FeishuCopy.Words(zh).yourApp)
        XCTAssertNotEqual(FeishuCopy.title(en), FeishuCopy.title(zh))
    }

    func testTheNavNamesTheRowAsTheWebs() throws {
        let index = try source("src/web/src/pages/settings/settingsIndex.ts")
        XCTAssertTrue(index.contains("{ path: '/settings/integrations/feishu', label: '\(FeishuCopy.title)', labelKey: '\(OrbitL10n.Settings.pageFeishu)' }"))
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

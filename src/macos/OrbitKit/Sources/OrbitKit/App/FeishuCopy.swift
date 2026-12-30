import Foundation

/// The words of Settings → Integrations → Feishu, read from the shared `OrbitL10n.Settings` / `Common` catalog
/// keys used by the web's `FeishuIntegrationPage.tsx`, `FeishuAgentSetup.tsx`, and `FeishuConnectGroupPage.tsx`;
/// `FeishuCopyParityTests` verifies catalog-key parity against those web files.
public enum FeishuCopy {
    private typealias S = OrbitL10n.Settings
    private typealias C = OrbitL10n.Common

    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        public var title: String { l10n.t(S.pageFeishu) }
        public var description: String { l10n.t(S.feishuPageDescription) }
        public var loadFailed: String { l10n.t(S.feishuLoadFailed) }

        // MARK: The administrators' switch
        public var notAllowed: String { l10n.t(S.feishuNotAllowedNotice) }
        public var notAllowedWithApp: String { l10n.t(S.feishuNotAllowedWithApp) }
        public var notAllowedNoApp: String { l10n.t(S.feishuNotAllowedNoApp) }

        // MARK: Your app
        public var yourApp: String { l10n.t(S.feishuYourApp) }
        public var needsSecret: String { l10n.t(S.feishuBadgeNeedsSecret) }
        public var secretUnreadable: String { l10n.t(S.feishuSecretUnreadableNotice) }
        public var problem: String { l10n.t(S.feishuAppProblemTitle) }
        public var secretSaved: String { l10n.t(S.feishuSecretSavedState) }
        public var secretSavedUnreadable: String { l10n.t(S.feishuSecretUnreadableState) }
        public var noEvent: String { l10n.t(S.feishuNoEventsYet) }
        public var useApp: String { l10n.t(S.feishuUseThisApp) }
        public var useAppHint: String { l10n.t(S.feishuUseThisAppHint) }
        public var alerts: String { l10n.t(S.feishuSendAlerts) }
        public var alertsHint: String { l10n.t(S.feishuAlertsHint) }
        public var detail: String { l10n.t(S.feishuIncludeDetails) }
        public var detailHint: String { l10n.t(S.feishuMessageDetailHint) }
        public var approvals: String { l10n.t(S.feishuAnswerApprovals) }
        public var approvalsHint: String { l10n.t(S.feishuApprovalsHint) }
        public var showOrbit: String { l10n.t(S.feishuShowOrbit) }
        public var showOrbitHint: String { l10n.t(S.feishuShowOrbitHint) }
        public var defaultWorkspace: String { l10n.t(S.feishuDefaultWorkspace) }
        public var defaultWorkspaceHint: String { l10n.t(S.feishuDefaultWorkspaceHint) }
        public var noDefaultWorkspace: String { l10n.t(S.feishuNoDefaultWorkspace) }
        public var changeFailed: String { l10n.t(S.feishuChangeAppFailed) }
        public var replaceCredentials: String { l10n.t(S.feishuReplaceCredentials) }
        public var removeApp: String { l10n.t(S.feishuRemoveApp) }
        public var removeTitle: String { l10n.t(S.feishuRemoveAppTitle) }
        public var removeDetail: String { l10n.t(S.feishuRemoveAppDescription) }
        public var removed: String { l10n.t(S.feishuAppRemoved) }
        public var removeFailed: String { l10n.t(S.feishuRemoveAppFailed) }

        // MARK: Your Feishu account
        public var account: String { l10n.t(S.feishuYourFeishuAccount) }
        public var unnamedOwner: String { l10n.t(S.feishuUnknownOwnerName) }
        public var noOwner: String { l10n.t(S.feishuNoOwnerYet) }
        public var nameUnread: String { l10n.t(S.feishuOwnerNameMissingTitle) }
        public var nameUnreadDetail: String { l10n.t(S.feishuOwnerNameMissingDesc) }
        public var copyFixPrompt: String { l10n.t(S.feishuCopyFixPrompt) }
        public var ownerHint: String { l10n.t(S.feishuOwnerHint) }
        public var openBot: String { l10n.t(S.feishuOpenBot) }
        public var connectAccount: String { l10n.t(S.feishuConnectAccount) }
        public var anotherCode: String { l10n.t(S.feishuGenerateAnotherCode) }
        public var differentAccount: String { l10n.t(S.feishuConnectDifferentAccount) }
        public var codeFailed: String { l10n.t(S.feishuGenerateCodeFailed) }
        public var disconnect: String { l10n.t(S.githubDisconnect) }
        public var disconnectTitle: String { l10n.t(S.feishuDisconnectOwnerTitle) }
        public var disconnectDetail: String { l10n.t(S.feishuDisconnectOwnerDesc) }
        public var disconnected: String { l10n.t(S.feishuOwnerDisconnected) }
        public var disconnectedDetail: String { l10n.t(S.feishuOwnerDisconnectedDetail) }
        public var disconnectFailed: String { l10n.t(S.feishuDisconnectFailed) }
        public var sendTest: String { l10n.t(S.feishuSendTest) }
        public var sendTestNeedsOwner: String { l10n.t(S.feishuConnectAccountFirst) }
        public var testSent: String { l10n.t(S.feishuTestSent) }
        public var testSentDetail: String { l10n.t(S.feishuTestSentDetail) }
        public var testFailed: String { l10n.t(S.feishuTestFailed) }

        // MARK: Who can use the bot
        public var access: String { l10n.t(S.feishuWhoCanUseBot) }
        public var openToOthers: String { l10n.t(S.feishuOpenToOthers) }
        public var onlyYou: String { l10n.t(S.feishuAccessOwnerOnly) }
        public var onlyYouHint: String { l10n.t(S.feishuAccessOwnerOnlyHint) }
        public var everyone: String { l10n.t(S.feishuAccessAvailability) }
        public var everyoneHint: String { l10n.t(S.feishuAccessAvailabilityHint) }
        public var othersSessions: String { l10n.t(S.feishuSessionsOthersStart) }
        public var workspaceHint: String { l10n.t(S.feishuWorkspaceSafeHint) }
        public var chooseWorkspace: String { l10n.t(S.feishuChooseWorkspace) }
        public var limitsHint: String { l10n.t(S.feishuLimitsHint) }
        public var eachPerson: String { l10n.t(S.feishuEachPerson) }
        public var everyoneTogether: String { l10n.t(S.feishuEveryoneTogether) }
        public var openConsequence: String { l10n.t(S.feishuOpenAccessConsequence) }
        public var openAvailability: String { l10n.t(S.feishuOpenAccessAvailability) }
        public var openConsole: String { l10n.t(S.feishuOpenDevConsole) }
        public var ownerChannelNote: String { l10n.t(S.feishuAccessOwnerChannelNote) }
        public var accessOpened: String { l10n.t(S.feishuBotOpenToast) }
        public var accessClosed: String { l10n.t(S.feishuBotOwnerOnlyToast) }
        public var accessFailed: String { l10n.t(S.feishuSaveAccessFailed) }

        // MARK: Groups
        public var groups: String { l10n.t(S.feishuGroupsTitle) }
        public var groupsHint: String { l10n.t(S.feishuGroupsHintOwnerOnly) }
        public var groupsHintOpen: String { l10n.t(S.feishuGroupsHintOpen) }
        public var groupsLoadFailed: String { l10n.t(S.feishuLoadGroupsFailed) }
        public var noGroups: String { l10n.t(S.feishuNoGroupsConnected) }
        public var noGroupsOpen: String { l10n.t(S.feishuNoGroupUsedYet) }
        public var unnamedGroup: String { l10n.t(S.feishuUnnamedGroup) }
        public var ownSettings: String { l10n.t(S.feishuOwnSettings) }
        public var usesSettingsAbove: String { l10n.t(S.feishuUsesSettingsAbove) }
        public var botRemoved: String { l10n.t(S.feishuOffReasonBotRemoved) }
        public var groupOff: String { l10n.t(S.feishuOffReasonOwner) }
        public var openGroupOff: String { l10n.t(S.feishuOpenGroupOff) }
        public var openGroupIdle: String { l10n.t(S.feishuOpenGroupIdle) }
        public var groupChangeFailed: String { l10n.t(S.feishuChangeGroupFailed) }
        public var removeGroup: String { l10n.t(S.feishuRemoveGroup) }
        public var removeGroupDetail: String { l10n.t(S.feishuRemoveGroupDesc) }
        public var groupRemoved: String { l10n.t(S.feishuGroupRemoved) }
        public var groupRemoveFailed: String { l10n.t(S.feishuRemoveGroupFailed) }

        // MARK: Credentials
        public var connectApp: String { l10n.t(S.feishuConnectYourApp) }
        public var secretPlaceholder: String { l10n.t(S.feishuSecretPastePlaceholder) }
        public var secretAgainPlaceholder: String { l10n.t(S.feishuSecretReenterPlaceholder) }
        public var credentialsHint: String { l10n.t(S.feishuSecretVerifyHint) }
        public var saveFailed: String { l10n.t(S.feishuSaveAppFailed) }
        public var saved: String { l10n.t(S.feishuAppSaved) }
        public var savedDetail: String { l10n.t(S.feishuAppSavedDetail) }

        // MARK: An agent's setup
        public var agentTitle: String { l10n.t(S.feishuSetUpWithAgent) }
        public var agentHelp: String { l10n.t(S.feishuSetUpWithAgentHelp) }
        public var agentLaunch: String { l10n.t(S.feishuSetUpWithOrbitAgent) }
        public var manageTitle: String { l10n.t(S.feishuConfigureWithAgentTitle) }
        public var manageHelp: String { l10n.t(S.feishuConfigureWithAgentHelp) }
        public var manageLaunch: String { l10n.t(S.feishuConfigureWithOrbitAgent) }
        public var launchHint: String { l10n.t(S.feishuOpensCloudBrowser) }
        public var launchFailed: String { l10n.t(S.feishuStartAgentFailed) }
        public var haveCode: String { l10n.t(S.feishuHaveSetupCodeLink) }
        public var checkCode: String { l10n.t(S.feishuCheckCode) }
        public var approveTitle: String { l10n.t(S.feishuApproveAppTitle) }
        public var codeNotFound: String { l10n.t(S.feishuSetupCodeNotFound) }
        public var codeUnavailable: String { l10n.t(S.feishuSetupCodeUnavailable) }
        public var requestOver: String { l10n.t(S.feishuSetupRetryDesc) }
        public var willReplace: String { l10n.t(S.feishuReplaceAppWarningTitle) }
        public var approveSecretPlaceholder: String { l10n.t(S.feishuApproveSecretPlaceholder) }
        public var approveSecretHint: String { l10n.t(S.feishuApproveSecretHint) }
        public var confirmReplace: String { l10n.t(S.feishuReplaceConfirmCheck) }
        public var approve: String { l10n.t(S.feishuApproveAndConnect) }
        public var approved: String { l10n.t(S.feishuAppApprovedToast) }
        public var approvedDetail: String { l10n.t(S.feishuAppApprovedDetail) }
        public var approveFailed: String { l10n.t(S.feishuApproveFailed) }
        public var declined: String { l10n.t(S.feishuSetupDeclinedToast) }
        public var declineFailed: String { l10n.t(S.feishuDeclineFailed) }

        // MARK: In the developer console
        public var steps: String { l10n.t(S.feishuSetupStepsTitle) }
        public var stepCreate: String { l10n.t(S.feishuStep1Title) }
        public var stepPermissions: String { l10n.t(S.feishuStep2Title) }
        public var stepPermissionsNote: String { l10n.t(S.feishuStep2Note) }
        public var stepCredentials: String { l10n.t(S.feishuStep3Title) }
        public var stepCredentialsDetail: String { l10n.t(S.feishuStep3Body) }
        public var stepConnection: String { l10n.t(S.feishuStep4Title) }
        public var stepConnectionDetail: String { l10n.t(S.feishuStep4Body) }
        public var stepCallback: String { l10n.t(S.feishuStep4CallbackIntro) }
        public var stepConnectionNote: String { l10n.t(S.feishuStep4Note) }
        public var stepPublish: String { l10n.t(S.feishuStep5Title) }
        public var stepPublishDetail: String { l10n.t(S.feishuStep5Body) }
        public var oneConsumer: String { l10n.t(S.feishuOneConsumerNote) }

        public var modes: [(value: String, label: String, hint: String)] {
            [
                ("default", l10n.t(S.feishuGroupModeDefault), l10n.t(S.feishuGroupModeDefaultHint)),
                ("plan", l10n.t(S.feishuGroupModePlan), l10n.t(S.feishuGroupModePlanHint)),
                ("acceptEdits", l10n.t(S.feishuGroupModeAcceptEdits), l10n.t(S.feishuGroupModeAcceptEditsHint)),
                ("auto", l10n.t(S.feishuGroupModeAuto), l10n.t(S.feishuGroupModeAutoHint)),
                ("dontAsk", l10n.t(S.feishuGroupModeDontAsk), l10n.t(S.feishuGroupModeDontAskHint)),
                ("bypassPermissions", l10n.t(S.feishuGroupModeBypass), l10n.t(S.feishuGroupModeBypassHint)),
            ]
        }

        public var scopes: [(name: String, purpose: String)] {
            [
                ("im:message:send_as_bot", l10n.t(S.feishuScopeSendAsBot)),
                ("im:message.p2p_msg:readonly", l10n.t(S.feishuScopeP2pMsg)),
                ("im:message.group_at_msg:readonly", l10n.t(S.feishuScopeGroupAtMsg)),
                ("im:message:readonly", l10n.t(S.feishuScopeMessageRead)),
                ("im:chat:readonly", l10n.t(S.feishuScopeChatRead)),
                ("im:chat:create", l10n.t(S.feishuScopeChatCreate)),
                ("contact:user.base:readonly", l10n.t(S.feishuScopeUserBase)),
                ("application:application:self_manage", l10n.t(S.feishuScopeAppSelfManage)),
            ]
        }
    }

    private static let en = Words(OrbitL10n(.en))

    public static func title(_ l10n: OrbitL10n) -> String { Words(l10n).title }
    public static func description(_ l10n: OrbitL10n) -> String { Words(l10n).description }

    public static var title: String { en.title }
    public static var description: String { en.description }
    public static var loadFailed: String { en.loadFailed }

    // MARK: The administrators' switch
    public static var notAllowed: String { en.notAllowed }
    public static var notAllowedWithApp: String { en.notAllowedWithApp }
    public static var notAllowedNoApp: String { en.notAllowedNoApp }

    // MARK: Your app
    public static var yourApp: String { en.yourApp }
    public static var needsSecret: String { en.needsSecret }
    public static var secretUnreadable: String { en.secretUnreadable }
    public static var problem: String { en.problem }
    public static var secretSaved: String { en.secretSaved }
    public static var secretSavedUnreadable: String { en.secretSavedUnreadable }
    public static var noEvent: String { en.noEvent }
    public static var useApp: String { en.useApp }
    public static var useAppHint: String { en.useAppHint }
    public static var alerts: String { en.alerts }
    public static var alertsHint: String { en.alertsHint }
    public static var detail: String { en.detail }
    public static var detailHint: String { en.detailHint }
    public static var approvals: String { en.approvals }
    public static var approvalsHint: String { en.approvalsHint }
    public static var showOrbit: String { en.showOrbit }
    public static var showOrbitHint: String { en.showOrbitHint }
    public static var defaultWorkspace: String { en.defaultWorkspace }
    public static var defaultWorkspaceHint: String { en.defaultWorkspaceHint }
    public static var noDefaultWorkspace: String { en.noDefaultWorkspace }
    public static var changeFailed: String { en.changeFailed }
    public static var replaceCredentials: String { en.replaceCredentials }
    public static var removeApp: String { en.removeApp }
    public static var removeTitle: String { en.removeTitle }
    public static var removeDetail: String { en.removeDetail }
    public static var removed: String { en.removed }
    public static var removeFailed: String { en.removeFailed }

    // MARK: Your Feishu account
    public static var account: String { en.account }
    public static var unnamedOwner: String { en.unnamedOwner }
    public static var noOwner: String { en.noOwner }
    public static var nameUnread: String { en.nameUnread }
    public static var nameUnreadDetail: String { en.nameUnreadDetail }
    public static var copyFixPrompt: String { en.copyFixPrompt }
    public static var ownerHint: String { en.ownerHint }
    public static var openBot: String { en.openBot }
    public static var connectAccount: String { en.connectAccount }
    public static var anotherCode: String { en.anotherCode }
    public static var differentAccount: String { en.differentAccount }
    public static var codeFailed: String { en.codeFailed }
    public static var disconnect: String { en.disconnect }
    public static var disconnectTitle: String { en.disconnectTitle }
    public static var disconnectDetail: String { en.disconnectDetail }
    public static var disconnected: String { en.disconnected }
    public static var disconnectedDetail: String { en.disconnectedDetail }
    public static var disconnectFailed: String { en.disconnectFailed }
    public static var sendTest: String { en.sendTest }
    public static var sendTestNeedsOwner: String { en.sendTestNeedsOwner }
    public static var testSent: String { en.testSent }
    public static var testSentDetail: String { en.testSentDetail }
    public static var testFailed: String { en.testFailed }

    public static func sendCodeHint(until time: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(S.feishuSendCodeHint, ["time": .text(time)])
    }

    // MARK: Who can use the bot
    public static var access: String { en.access }
    public static var openToOthers: String { en.openToOthers }
    public static var onlyYou: String { en.onlyYou }
    public static var onlyYouHint: String { en.onlyYouHint }
    public static var everyone: String { en.everyone }
    public static var everyoneHint: String { en.everyoneHint }
    public static var othersSessions: String { en.othersSessions }
    public static var workspaceHint: String { en.workspaceHint }
    public static var chooseWorkspace: String { en.chooseWorkspace }
    public static var limitsHint: String { en.limitsHint }
    public static var eachPerson: String { en.eachPerson }
    public static var everyoneTogether: String { en.everyoneTogether }
    public static var openConsequence: String { en.openConsequence }
    public static var openAvailability: String { en.openAvailability }
    public static var openConsole: String { en.openConsole }
    public static var ownerChannelNote: String { en.ownerChannelNote }
    public static var accessOpened: String { en.accessOpened }
    public static var accessClosed: String { en.accessClosed }
    public static var accessFailed: String { en.accessFailed }
    /// The server's bounds (`FEISHU_CHAT_MAX_CONCURRENT_LIMIT`, `FEISHU_CHAT_SESSIONS_PER_DAY_LIMIT`).
    public static let maxAtATime = 100
    public static let maxPerDay = 10_000

    public static var modes: [(value: String, label: String, hint: String)] { en.modes }

    public static func modeLabel(_ mode: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        Words(l10n).modes.first { $0.value == mode }?.label ?? mode
    }

    public static func openConsequenceTitle(runner: String, mode: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(S.feishuOpenAccessConsequenceTitle, ["runner": .text(runner), "mode": .text(modeLabel(mode, l10n: l10n))])
    }

    // MARK: Groups
    public static var groups: String { en.groups }
    public static var groupsHint: String { en.groupsHint }
    public static var groupsHintOpen: String { en.groupsHintOpen }
    public static var groupsLoadFailed: String { en.groupsLoadFailed }
    public static var noGroups: String { en.noGroups }
    public static var noGroupsOpen: String { en.noGroupsOpen }
    public static var unnamedGroup: String { en.unnamedGroup }
    public static var ownSettings: String { en.ownSettings }
    public static var usesSettingsAbove: String { en.usesSettingsAbove }
    public static var botRemoved: String { en.botRemoved }
    public static var groupOff: String { en.groupOff }
    public static var openGroupOff: String { en.openGroupOff }
    public static var openGroupIdle: String { en.openGroupIdle }
    public static var groupChangeFailed: String { en.groupChangeFailed }
    public static var removeGroup: String { en.removeGroup }
    public static var removeGroupDetail: String { en.removeGroupDetail }
    public static var groupRemoved: String { en.groupRemoved }
    public static var groupRemoveFailed: String { en.groupRemoveFailed }

    /// A connected group's line: where its sessions open, how, who may start them, and its limits; or the session it follows
    /// and who may instruct it.
    public static func groupLine(_ route: FeishuChatRoute, workspace: String, ownerOpenId: String? = nil,
                                 l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let count = route.allowedOpenIds.filter { $0 != ownerOpenId }.count
        let who = route.allowedOpenIds.isEmpty
            ? l10n.t(S.feishuEveryoneInGroup)
            : count == 0 ? l10n.t(S.dingtalkOnlyYou) : l10n.t(S.feishuPeopleAndYou, ["count": .number(count)])
        if let follows = route.followsSession {
            return l10n.t(S.dingtalkGroupFollowsSummary, [
                "session": .text(follows.title ?? l10n.t(S.dingtalkSessionGone)), "who": .text(who),
            ])
        }
        return l10n.t(S.feishuGroupSummary, [
            "workspace": .text(workspace),
            "mode": .text(modeLabel(route.permissionMode, l10n: l10n)),
            "who": .text(who),
            "concurrent": .number(route.maxConcurrentSessions),
            "perDay": .number(route.sessionsPerDay),
        ])
    }

    /// Who first used a group that uses the settings above, when, and today's sessions.
    public static func firstUse(_ route: FeishuChatRoute, now: Date = Date(), calendar: Calendar = .current,
                                l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var when = ""
        if let at = route.firstUsedAt.flatMap(RelativeTime.parse) {
            let clock = time(at, l10n: l10n)
            when = calendar.isDate(at, inSameDayAs: now)
                ? l10n.t(S.feishuFirstUseTodayAt, ["time": .text(clock)])
                : l10n.t(S.feishuFirstUseOnDateAt, [
                    "date": .text(l10n.formatDate(at, template: "yMd")),
                    "time": .text(clock),
                ])
        }
        let today = l10n.t(S.feishuSessionsToday, ["count": .number(route.sessionsToday)])
        let who = route.firstUsedByName ?? l10n.t(S.feishuFirstUseUnknown)
        return l10n.t(S.feishuFirstUsedBy, ["who": .text(who), "when": .text(when), "today": .text(today)])
    }

    public static func time(_ date: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.formatDate(date, template: "jm")
    }

    // MARK: Credentials
    public static var connectApp: String { en.connectApp }
    public static let appIDPlaceholder = "cli_a1b2c3d4e5f6g7h8"
    public static var secretPlaceholder: String { en.secretPlaceholder }
    public static var secretAgainPlaceholder: String { en.secretAgainPlaceholder }
    public static var credentialsHint: String { en.credentialsHint }
    public static var saveFailed: String { en.saveFailed }
    public static var saved: String { en.saved }
    public static var savedDetail: String { en.savedDetail }

    // MARK: An agent's setup
    public static var agentTitle: String { en.agentTitle }
    public static var agentHelp: String { en.agentHelp }
    public static var agentLaunch: String { en.agentLaunch }
    public static var manageTitle: String { en.manageTitle }
    public static var manageHelp: String { en.manageHelp }
    public static var manageLaunch: String { en.manageLaunch }
    public static var launchHint: String { en.launchHint }
    public static var launchFailed: String { en.launchFailed }
    public static var haveCode: String { en.haveCode }
    public static var checkCode: String { en.checkCode }
    public static var approveTitle: String { en.approveTitle }
    public static var codeNotFound: String { en.codeNotFound }
    public static var codeUnavailable: String { en.codeUnavailable }
    public static var requestOver: String { en.requestOver }
    public static var willReplace: String { en.willReplace }
    public static var approveSecretPlaceholder: String { en.approveSecretPlaceholder }
    public static var approveSecretHint: String { en.approveSecretHint }
    public static var confirmReplace: String { en.confirmReplace }
    public static var approve: String { en.approve }
    public static var approved: String { en.approved }
    public static var approvedDetail: String { en.approvedDetail }
    public static var approveFailed: String { en.approveFailed }
    public static var declined: String { en.declined }
    public static var declineFailed: String { en.declineFailed }

    public static func requestOverTitle(_ status: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        status == "EXPIRED"
            ? l10n.t(S.feishuSetupExpiredTitle)
            : l10n.t(S.feishuSetupStatusTitle, ["status": .text(status.lowercased())])
    }

    public static func replaceWarning(_ app: FeishuSetupRequest.ExistingApp, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let name = app.botName ?? app.appId
        if app.connectedGroupCount == 0 {
            return l10n.t(S.feishuReplaceAppWarningNoGroups, ["name": .text(name), "appId": .text(app.appId)])
        }
        return l10n.t(S.feishuReplaceAppWarningWithGroups, [
            "name": .text(name), "appId": .text(app.appId), "count": .number(app.connectedGroupCount),
        ])
    }

    public static func agentPrompt(origin: String) -> String {
        "Connect a Feishu or Lark bot to my Orbit at \(origin). Follow \(origin)/feishu-setup.md and tell me when it needs my approval."
    }

    public static func managePrompt(origin: String, app: FeishuApp) -> String {
        let platform = platformName(app.platform)
        let label = app.botName.map { "\(platform) bot \"\($0)\" (\(app.appId))" } ?? "\(platform) app (\(app.appId))"
        var issues: [String] = []
        if app.secretUnreadable { issues.append("the saved App Secret can no longer be decrypted") }
        if app.enabled && app.connectedReplicas == 0 {
            issues.append(app.lastError.map { "it is not connected (\($0))" } ?? "it is not connected")
        }
        if app.ownerOpenId != nil && app.ownerName == nil {
            issues.append("Orbit could not read my Feishu user name (check contact:user.base:readonly)")
        }
        let detail = issues.isEmpty ? "" : " Current issue: \(issues.joined(separator: "; "))."
        return "Help me configure or troubleshoot my \(label) in Orbit at \(origin).\(detail) Follow \(origin)/feishu-setup.md#troubleshooting and tell me when anything needs my approval."
    }

    public static func ownerNameFixPrompt(origin: String, app: FeishuApp) -> String {
        "My \(platformName(app.platform)) app (\(app.appId)) in Orbit at \(origin) says \"Connected as a Feishu user whose name Orbit could not read.\" Follow \(origin)/feishu-setup.md#troubleshooting to grant and publish contact:user.base:readonly and verify my name shows up."
    }

    public static func groupRemovedFixPrompt(origin: String, group: String) -> String {
        "My Orbit Feishu bot was removed from the group \"\(group)\" (BOT_REMOVED) on \(origin). Follow \(origin)/feishu-setup.md#troubleshooting and walk me through reconnecting it."
    }

    /// The setup code in what was typed: a bare code, or the `?setup=…` link an agent gave. Only a code's own characters
    /// are kept, since it becomes a part of a request's path.
    public static func setupCode(_ raw: String) -> String {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if let inLink = URLComponents(string: text)?.queryItems?.first(where: { $0.name == "setup" })?.value { text = inLink }
        return String(text.uppercased().unicodeScalars.filter {
            ("A"..."Z").contains($0) || ("0"..."9").contains($0) || $0 == "-"
        }.map(Character.init))
    }

    // MARK: In the developer console
    public static var steps: String { en.steps }
    public static var stepCreate: String { en.stepCreate }
    public static var stepPermissions: String { en.stepPermissions }
    public static var stepPermissionsNote: String { en.stepPermissionsNote }
    public static var stepCredentials: String { en.stepCredentials }
    public static var stepCredentialsDetail: String { en.stepCredentialsDetail }
    public static var stepConnection: String { en.stepConnection }
    public static var stepConnectionDetail: String { en.stepConnectionDetail }
    public static var stepCallback: String { en.stepCallback }
    public static var stepConnectionNote: String { en.stepConnectionNote }
    public static var stepPublish: String { en.stepPublish }
    public static var stepPublishDetail: String { en.stepPublishDetail }
    public static var oneConsumer: String { en.oneConsumer }

    public static var scopes: [(name: String, purpose: String)] { en.scopes }
    public static let events = ["im.message.receive_v1", "im.chat.member.bot.deleted_v1"]
    public static let callbacks = ["card.action.trigger"]

    // MARK: The platform
    public static func platformName(_ platform: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(platform == FeishuPlatform.lark.rawValue ? S.feishuPlatformLark : S.feishuPlatformFeishu)
    }

    public static func host(_ platform: String) -> String {
        platform == FeishuPlatform.lark.rawValue ? "open.larksuite.com" : "open.feishu.cn"
    }

    /// The platform's developer console, or one app's page in it.
    public static func consoleURL(_ platform: String, appID: String? = nil) -> URL {
        let console = URL(string: "https://\(host(platform))/app")!
        return appID.map { console.appendingPathComponent($0) } ?? console
    }

    /// How many Orbit servers hold the app's long connection now.
    public static func connection(_ app: FeishuApp, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if !app.enabled { return l10n.t(C.off) }
        if app.connectedReplicas == 0 { return l10n.t(S.feishuConnNotConnected) }
        return l10n.t(S.feishuConnReplicas, ["count": .number(app.connectedReplicas)])
    }
}

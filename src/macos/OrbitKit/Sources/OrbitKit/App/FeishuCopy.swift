import Foundation

/// The words of Settings → Integrations → Feishu, hand-copied from the web's `FeishuIntegrationPage.tsx`,
/// `FeishuAgentSetup.tsx` and `FeishuConnectGroupPage.tsx`; `FeishuCopyParityTests` reads those files and fails when a
/// sentence here is no longer the web's.
public enum FeishuCopy {
    public static let title = "Feishu"
    public static let description = "Connect a Feishu or Lark app of your own to Orbit as its bot. Orbit reaches Feishu over a long connection it opens itself, so this server needs no public address."
    public static let loadFailed = "Couldn't load your Feishu settings"

    // MARK: The administrators' switch
    public static let notAllowed = "An administrator has turned off Feishu bots on this Orbit server."
    public static let notAllowedWithApp = "Your app stays saved, but Orbit does not connect it."
    public static let notAllowedNoApp = "You can connect an app once it is turned back on."

    // MARK: Your app
    public static let yourApp = "Your app"
    public static let needsSecret = "Needs its App Secret"
    public static let secretUnreadable = "The saved App Secret can no longer be decrypted, usually because PROVIDER_SECRET_KEY changed on this server. Orbit cannot reach Feishu as this app until you enter the App Secret again."
    public static let problem = "Feishu reported a problem with this app"
    public static let secretSaved = "Saved. It is never shown again."
    public static let secretSavedUnreadable = "Saved, but no longer readable"
    public static let noEvent = "None received yet"
    public static let useApp = "Use this app"
    public static let useAppHint = "Off, Orbit keeps the app but neither connects it nor sends anything through it."
    public static let alerts = "Send alerts to Feishu"
    public static let alertsHint = "Off by default. On, approvals, finished and failed sessions, owner items and other alerts are sent to you as cards in Feishu. Off, Orbit sends no alert cards there; you can still chat with the bot."
    public static let detail = "Include details in alerts"
    public static let detailHint = "On by default: alerts carry tool inputs, recaps, failure reasons, the agent's messages and questions, and owner item text, and all of it is stored on Feishu's servers. Off, they carry only the session or project title, the kind of event and a tool's name."
    public static let approvals = "Answer approvals in Feishu"
    public static let approvalsHint = "On, a tool approval's card has Allow once and Deny, answered by you only. \"Always allow\", questions, and Orbit's own confirmation cards are answered in Orbit. Off, cards only open Orbit."
    public static let showOrbit = "Show Orbit in Feishu"
    public static let showOrbitHint = "Off, cards have no Open in Orbit button and the bot sends nobody a link to Orbit. Alert cards, when sent, can still be answered there; open Orbit yourself for anything else."
    public static let defaultWorkspace = "Default workspace"
    public static let defaultWorkspaceHint = "A new direct message to the bot starts a session here. With none chosen, the bot asks you to choose one in Feishu."
    public static let noDefaultWorkspace = "No default workspace"
    public static let changeFailed = "Couldn't change the app"
    public static let replaceCredentials = "Replace credentials"
    public static let removeApp = "Remove app"
    public static let removeTitle = "Remove this Feishu app from Orbit?"
    public static let removeDetail = "Orbit forgets its App ID and App Secret. The app itself stays in your Feishu developer console."
    public static let removed = "Feishu app removed"
    public static let removeFailed = "Couldn't remove the app"

    // MARK: Your Feishu account
    public static let account = "Your Feishu account"
    public static let unnamedOwner = "a Feishu user whose name Orbit could not read"
    public static let noOwner = "No Feishu account is connected yet, so Orbit has nobody to send alerts to."
    public static let nameUnread = "Orbit could not read your name from Feishu"
    public static let nameUnreadDetail = "Grant contact:user.base:readonly in your app's Permissions & Scopes and publish a new version, then reconnect your account."
    public static let copyFixPrompt = "Copy fix prompt"
    public static let ownerHint = "Orbit sends your alerts to this Feishu account, and only takes direct messages and card answers from it. Whoever sends the bot a code you generate here becomes the owner, so keep the code to yourself."
    public static let codeHint = "Send this code to the bot in a direct message, not in a group. It works once, until"
    public static let openBot = "Open the bot in Feishu"
    public static let connectAccount = "Connect your Feishu account"
    public static let anotherCode = "Generate another code"
    public static let differentAccount = "Connect a different account"
    public static let codeFailed = "Couldn't generate a code"
    public static let disconnect = "Disconnect"
    public static let disconnectTitle = "Disconnect your Feishu account?"
    public static let disconnectDetail = "Orbit stops sending alerts to Feishu. The app stays connected, and you can connect an account again with a new code."
    public static let disconnected = "Feishu account disconnected"
    public static let disconnectedDetail = "Orbit stops sending alerts to Feishu until you connect an account again."
    public static let disconnectFailed = "Couldn't disconnect"
    public static let sendTest = "Send me a test message"
    public static let sendTestNeedsOwner = "Connect your Feishu account first"
    public static let testSent = "Test message sent"
    public static let testSentDetail = "Look for it in your direct messages with the bot."
    public static let testFailed = "Couldn't send the test message"

    // MARK: Who can use the bot
    public static let access = "Who can use the bot"
    public static let openToOthers = "Open to others"
    public static let onlyYou = "Only you"
    public static let onlyYouHint = "Direct messages from anyone else are refused, and a group works only once you connect it."
    public static let everyone = "Everyone the app is available to in Feishu"
    public static let everyoneHint = "Feishu's availability decides who. They can message the bot directly, or @mention it in any group inside your organization that it is in. No group needs connecting."
    public static let othersSessions = "Sessions other people start"
    public static let workspaceHint = "A workspace of its own, with nothing sensitive in its folder, is safest."
    public static let chooseWorkspace = "Choose a workspace"
    public static let limitsHint = "A message past a limit starts nothing; the bot says why."
    public static let eachPerson = "Each person"
    public static let everyoneTogether = "Everyone together"
    public static let openConsequence = "Approvals and agents' questions come to you in Feishu, never to the person who asked. They get each turn's final reply only: no tool output, files or Orbit links."
    public static let openAvailability = "Who can use the app is set in Feishu's developer console, under the app's availability."
    public static let openConsole = "Open the developer console"
    public static let ownerChannelNote = "Only you, signed in to Orbit, can change this. An access token cannot."
    public static let accessOpened = "The bot is open to others"
    public static let accessClosed = "Only you can use the bot now"
    public static let accessFailed = "Couldn't save who can use the bot"
    /// The server's bounds (`FEISHU_CHAT_MAX_CONCURRENT_LIMIT`, `FEISHU_CHAT_SESSIONS_PER_DAY_LIMIT`).
    public static let maxAtATime = 100
    public static let maxPerDay = 10_000

    public static let modes: [(value: String, label: String, hint: String)] = [
        ("default", "Default", "Agents ask you before editing files or running commands."),
        ("plan", "Plan", "Agents only read and plan; they change nothing."),
        ("acceptEdits", "Accept Edits", "Agents edit files without asking, and ask before running commands."),
        ("auto", "Auto", "Agents decide for themselves what is safe to run."),
        ("dontAsk", "Don't Ask", "Anything not already allowed is refused without asking you."),
        ("bypassPermissions", "Bypass", "Agents run everything without any check. Only for a workspace with nothing to lose."),
    ]

    public static func modeLabel(_ mode: String) -> String { modes.first { $0.value == mode }?.label ?? mode }

    public static func openConsequenceTitle(runner: String, mode: String) -> String {
        "Anyone the app is available to in Feishu can make agents act on \(runner) in \(modeLabel(mode)) mode."
    }

    // MARK: Groups
    public static let groups = "Groups"
    public static let groupsHint = "To connect a group, add the bot to it and send \"@bot connect\" there. The bot answers with a link to choose the workspace, the permission mode and who can start sessions. Only groups inside your organization can be connected."
    public static let groupsHintOpen = "Everyone the app is available to can use the bot in any group inside your organization that it is in, with the settings above. To give a group its own workspace, mode or people, send \"@bot connect\" there. Groups with people from other organizations are never served."
    public static let groupsLoadFailed = "Couldn't load the groups"
    public static let noGroups = "No groups are connected."
    public static let noGroupsOpen = "No group has used the bot yet."
    public static let unnamedGroup = "Unnamed group"
    public static let ownSettings = "Own settings"
    public static let usesSettingsAbove = "Uses the settings above"
    public static let botRemoved = "The bot was removed from the group. Add it back and send \"@bot connect\" there to connect it again."
    public static let groupOff = "Switched off: mentions in the group start nothing."
    public static let openGroupOff = "Switched off: a mention here starts nothing, and the bot says so."
    public static let openGroupIdle = "Not in use while only you can use the bot."
    public static let groupChangeFailed = "Couldn't change the group"
    public static let removeGroup = "Remove group"
    public static let removeGroupDetail = "Mentions in the group start nothing until it is connected again. Sessions it already started stay."
    public static let groupRemoved = "Group removed"
    public static let groupRemoveFailed = "Couldn't remove the group"

    /// A connected group's line: where its sessions open, how, who may start them, and its limits.
    public static func groupLine(_ route: FeishuChatRoute, workspace: String) -> String {
        let count = route.allowedOpenIds.count
        let who = count == 0 ? "Everyone in the group" : "\(count) \(count == 1 ? "person" : "people") and you"
        return "\(workspace) · \(modeLabel(route.permissionMode)) mode · \(who) · up to \(route.maxConcurrentSessions) at a time, \(route.sessionsPerDay) a day"
    }

    /// Who first used a group that uses the settings above, when, and today's sessions.
    public static func firstUse(_ route: FeishuChatRoute, now: Date = Date(), calendar: Calendar = .current) -> String {
        var when = ""
        if let at = route.firstUsedAt.flatMap(RelativeTime.parse) {
            when = calendar.isDate(at, inSameDayAs: now) ? " today at \(time(at))"
                : " on \(at.formatted(date: .numeric, time: .omitted)) at \(time(at))"
        }
        let today = route.sessionsToday == 1 ? "1 session today" : "\(route.sessionsToday) sessions today"
        return "First used by \(route.firstUsedByName ?? "someone Feishu did not name")\(when) · \(today)"
    }

    public static func time(_ date: Date) -> String { date.formatted(date: .omitted, time: .shortened) }

    // MARK: Credentials
    public static let connectApp = "Connect your app"
    public static let appIDPlaceholder = "cli_a1b2c3d4e5f6g7h8"
    public static let secretPlaceholder = "Paste the App Secret"
    public static let secretAgainPlaceholder = "Enter the App Secret again"
    public static let credentialsHint = "Orbit asks Feishu whether these credentials work before saving them, keeps the secret encrypted, and never shows it again."
    public static let saveFailed = "Couldn't save the app"
    public static let saved = "Feishu app saved"
    public static let savedDetail = "Feishu accepted the App ID and App Secret."

    // MARK: An agent's setup
    public static let agentTitle = "Set up with an agent"
    public static let agentHelp = "Paste this into Claude Code, Codex, or Kimi — it walks through or configures the Feishu or Lark Developer Console, stages your App ID here, and pauses only when it needs your approval and App Secret."
    public static let agentLaunch = "Set up with Orbit agent"
    public static let manageTitle = "Configure or troubleshoot with an agent"
    public static let manageHelp = "Paste this into Claude Code, Codex, or Kimi to fix permissions, troubleshoot connections, or replace this app — Orbit pauses whenever it needs your approval or App Secret."
    public static let manageLaunch = "Configure with Orbit agent"
    public static let launchHint = "Opens a session with Orbit Cloud Browser"
    public static let launchFailed = "Couldn't start Orbit setup agent"
    public static let haveCode = "Have a setup code from an agent? Enter it here"
    public static let checkCode = "Check code"
    public static let approveTitle = "Approve Feishu app?"
    public static let codeNotFound = "This setup code was not found. Ask your agent to start a new setup request."
    public static let codeUnavailable = "Setup code unavailable"
    public static let requestOver = "Ask your agent to start a new setup request if you still want to connect this app."
    public static let willReplace = "This will replace your current Feishu app"
    public static let approveSecretPlaceholder = "Paste the App Secret from the Feishu or Lark console"
    public static let approveSecretHint = "Orbit verifies this App Secret with Feishu, stores it encrypted, and never shows it to the agent or again here."
    public static let confirmReplace = "I understand this replaces my current Feishu app and deletes its connected group settings."
    public static let approve = "Approve & connect"
    public static let approved = "Feishu app approved"
    public static let approvedDetail = "Orbit saved your app and started connecting to Feishu."
    public static let approveFailed = "Couldn't approve the app"
    public static let declined = "Setup request declined"
    public static let declineFailed = "Couldn't decline the request"

    public static func requestOverTitle(_ status: String) -> String {
        status == "EXPIRED" ? "This setup request has expired" : "This setup request is \(status.lowercased())"
    }

    public static func replaceWarning(_ app: FeishuSetupRequest.ExistingApp) -> String {
        let groups = app.connectedGroupCount == 0 ? "its connected group settings"
            : "all \(app.connectedGroupCount) connected group route(s)"
        return "Replacing \(app.botName ?? app.appId) (\(app.appId)) permanently deletes \(groups), allowed-sender lists, and Feishu thread mappings. Your Feishu account will need to be linked again, and \"Who can use the bot\" resets to Only you."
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
    public static let steps = "Set up the app in Feishu"
    public static let stepCreate = "Create a custom app"
    public static let stepCreateDetail = "create a custom app for your organization and add the Bot feature to it. In a company workspace, publishing an app usually needs an administrator's approval."
    public static let stepPermissions = "Grant it these permissions"
    public static let stepPermissionsNote = "Don't grant reading every message in a group: only messages that @mention the bot reach Orbit."
    public static let stepCredentials = "Enter its App ID and App Secret in Orbit first"
    public static let stepCredentialsDetail = "Copy them from the app's credentials page into the form on this page and save, then wait until Orbit shows the app as connected."
    public static let stepConnection = "Switch to the long connection"
    public static let stepConnectionDetail = "Back in the console, set both events and callbacks to be received through the long connection (persistent connection), then subscribe to these events:"
    public static let stepCallback = "and to this callback:"
    public static let stepConnectionNote = "The console only saves the long connection once Orbit is connected to the app, which is why the credentials go into Orbit first."
    public static let stepPublish = "Publish it"
    public static let stepPublishDetail = "Set who can use the app (at least you, and the members of any group you will use it in) and publish a version."
    public static let oneConsumer = "Use this app for Orbit alone. Feishu hands each of an app's events to one of its long connections at random, so another tool or another Orbit server connected to the same app would take some of them."

    public static let scopes: [(name: String, purpose: String)] = [
        ("im:message:send_as_bot", "Send messages as the app"),
        ("im:message.p2p_msg:readonly", "Read the direct messages people send the bot"),
        ("im:message.group_at_msg:readonly", "Read group messages that @mention the bot"),
        ("im:message:readonly", "Download the images and files people send the bot"),
        ("im:chat:readonly", "Read group information"),
        ("contact:user.base:readonly", "Read people's basic information, to show their names"),
        ("application:application:self_manage", "Check that a person is in the app's availability before the bot answers them"),
    ]
    public static let events = ["im.message.receive_v1", "im.chat.member.bot.deleted_v1"]
    public static let callbacks = ["card.action.trigger"]

    // MARK: The platform
    public static func platformName(_ platform: String) -> String { platform == FeishuPlatform.lark.rawValue ? "Lark" : "Feishu" }

    public static func host(_ platform: String) -> String {
        platform == FeishuPlatform.lark.rawValue ? "open.larksuite.com" : "open.feishu.cn"
    }

    /// The platform's developer console, or one app's page in it.
    public static func consoleURL(_ platform: String, appID: String? = nil) -> URL {
        let console = URL(string: "https://\(host(platform))/app")!
        return appID.map { console.appendingPathComponent($0) } ?? console
    }

    /// How many Orbit servers hold the app's long connection now.
    public static func connection(_ app: FeishuApp) -> String {
        if !app.enabled { return "Off" }
        if app.connectedReplicas == 0 { return "Not connected" }
        return app.connectedReplicas == 1 ? "Connected on 1 Orbit server" : "Connected on \(app.connectedReplicas) Orbit servers"
    }
}

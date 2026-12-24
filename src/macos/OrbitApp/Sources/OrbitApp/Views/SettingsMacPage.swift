import SwiftUI
import OrbitKit

// The macOS Settings page registry (`SettingsMacPage`).

#if os(macOS)
/// The Mac's Settings entries, one page each, in the web's sidebar order (Personal, Integrations, Machines).
enum SettingsMacPage: String, CaseIterable, Identifiable {
    case general, notifications, appearance, storage, sandboxes, profile, sharedLinks, accessTokens, secrets, feishu, github, machines, thisMac
    // Providers (task 357IEEfGVGpReQ3DaE6ob): the web's Providers group.
    case apiKeys, pools, routing
    // The team on screen (docs/mocks/team-accounts ㉒ ㉕ ㉘).
    case teamMembers, teamVisibility, teamPushing
    var id: String { rawValue }

    var title: String {
        switch self {
        case .general: return "General"
        case .notifications: return "Notifications"
        case .appearance: return "Appearance"
        case .storage: return SettingsHome.title(.storage)
        case .sandboxes: return SettingsHome.title(.sandboxes)
        case .sharedLinks: return "Shared links"
        case .secrets: return "Secrets"
        case .apiKeys: return "API keys"
        case .pools: return "Account pools"
        case .routing: return ModelRouting.title
        case .profile: return "Profile"
        case .accessTokens: return "Access tokens"
        case .feishu: return FeishuCopy.title
        case .github: return "GitHub"
        case .machines: return "Machines & models"
        case .thisMac: return "This Mac"
        case .teamMembers: return SettingsHome.title(.teamMembers)
        case .teamVisibility: return SettingsHome.title(.teamVisibility)
        case .teamPushing: return SettingsHome.title(.teamPushing)
        }
    }

    var symbol: String {
        switch self {
        case .general: return "gearshape"
        case .notifications: return "bell"
        case .appearance: return "sun.max"
        case .storage: return SettingsHome.systemImage(.storage)
        case .sandboxes: return SettingsHome.systemImage(.sandboxes)
        case .sharedLinks: return "link"
        case .secrets: return "lock"
        case .apiKeys: return "cloud"
        case .pools: return "square.stack.3d.up"
        case .routing: return "list.number"
        case .profile: return "person"
        case .accessTokens: return "key"
        case .feishu: return "powerplug"
        case .github: return "chevron.left.forwardslash.chevron.right"
        case .machines: return "desktopcomputer"
        case .thisMac: return "laptopcomputer"
        case .teamMembers: return SettingsHome.systemImage(.teamMembers)
        case .teamVisibility: return SettingsHome.systemImage(.teamVisibility)
        case .teamPushing: return SettingsHome.systemImage(.teamPushing)
        }
    }

    /// The line under the page's title, as the web's pages have one.
    var subtitle: String {
        switch self {
        case .general: return "How new sessions start, account-wide."
        // The web's Notifications and Appearance pages have a title and no line under it.
        case .notifications, .appearance, .storage: return ""
        // Their first block says whose they are.
        case .teamMembers, .teamVisibility, .teamPushing: return ""
        case .sandboxes: return AccountSandboxes.pageDescription
        case .sharedLinks: return SharedLinksList.subtitle
        case .secrets: return "Keys you gave your agents. Orbit never shows a value again, not even to you. An agent can only get a key when you approve it on its request, and only on the machine that session runs on."
        case .apiKeys: return "Keys on your account, usable from every machine and billed per token."
        case .pools: return ProvidersOverview.accountPoolsDetail
        case .routing: return ModelRouting.description
        // The web's Profile page has a title and no line under it.
        case .profile: return ""
        case .accessTokens: return "Let your scripts and the orbit CLI use the Orbit API as you, with only the access you give each token. Treat a token like a password."
        case .feishu: return FeishuCopy.description
        case .github: return "Clone your repositories into workspaces, and land work back to them."
        case .machines: return "Where your agents run, and whose model quota they spend."
        case .thisMac: return "Manage the background Orbit runner on this Mac, what starts at login, its network proxy, and local logs."
        }
    }
}

/// The one-line row descriptions the web's Settings pages draw (`PERSONAL_SETTINGS` in shared/src/settingsIndex.ts),
/// where OrbitKit's `SettingsCopy` holds the longer hint the web keeps for the tooltip. Mac only.
enum SettingsMacCopy {
    static let defaultPermissionModeLine = "The mode a new session starts in, unless the composer picks another."
    static let suggestedRepliesLine = "When a Claude turn ends, the empty message box offers what you'd probably type next."
    static let sessionRecapsLine = "Session lists show a one-line summary of each conversation instead of its raw last reply."
    static let letSessionsOrchestrateLine = "Sessions can start and manage other sessions, and manage agents and runners, via the orbit MCP tools."
    static let defaultPermissionModeFull = "The mode a new session starts in, unless the composer picks another. Account-wide: the mode is a property of the run, not of the workspace it runs in."
    static let routeByTierLine = "Task runs and SubAgents run on a model of the tier their work needs."
    static let runPinnedElsewhere = "Run pinned tasks elsewhere"
    static let runPinnedElsewhereLine = "When the account a task is pinned to can't run, let it run on another account. Providers you've blocked stay out either way."
}

extension View {
    /// The web's amber notice: the line in a tinted, rounded box.
    func orbitAmberNotice() -> some View {
        padding(.horizontal, 10).padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row))
    }
}

#endif

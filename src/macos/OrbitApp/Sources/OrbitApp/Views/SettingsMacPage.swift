import SwiftUI
import OrbitKit

// The macOS Settings page registry (`SettingsMacPage`).

#if os(macOS)
/// The Mac's Settings entries, one page each, in the web's sidebar order (Personal, Integrations, Machines).
enum SettingsMacPage: String, CaseIterable, Identifiable {
    case general, notifications, appearance, storage, sandboxes, profile, sharedLinks, accessTokens, secrets, github, machines, thisMac
    // Providers (task 357IEEfGVGpReQ3DaE6ob): the web's Providers group.
    case apiKeys, pools, routing
    var id: String { rawValue }

    func title(l10n: OrbitL10n) -> String {
        switch self {
        case .general: return l10n.t(OrbitL10n.Settings.pageGeneral)
        case .notifications: return l10n.t(OrbitL10n.Settings.pageNotifications)
        case .appearance: return l10n.t(OrbitL10n.Settings.appearance)
        case .storage: return SettingsHome.title(.storage, l10n: l10n)
        case .sandboxes: return SettingsHome.title(.sandboxes, l10n: l10n)
        case .sharedLinks: return l10n.t(OrbitL10n.Settings.pageSharedLinks)
        case .secrets: return l10n.t(OrbitL10n.Settings.pageSecrets)
        case .apiKeys: return l10n.t(OrbitL10n.Settings.pageApiKeys)
        case .pools: return l10n.t(OrbitL10n.Settings.pageAccountPools)
        case .routing: return l10n.t(OrbitL10n.Settings.pageModelRouting)
        case .profile: return l10n.t(OrbitL10n.Settings.groupProfile)
        case .accessTokens: return l10n.t(OrbitL10n.Settings.pageAccessTokens)
        case .github: return l10n.t(OrbitL10n.Settings.pageGithub)
        case .machines: return l10n.t(OrbitL10n.Settings.pageMachinesAndModels)
        case .thisMac: return l10n.t(OrbitL10n.Settings.pageThisMac)
        }
    }

    var title: String { title(l10n: OrbitL10n(.en)) }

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
        case .github: return "chevron.left.forwardslash.chevron.right"
        case .machines: return "desktopcomputer"
        case .thisMac: return "laptopcomputer"
        }
    }

    /// The line under the page's title, as the web's pages have one.
    func subtitle(l10n: OrbitL10n) -> String {
        switch self {
        case .general: return l10n.t(OrbitL10n.Settings.subtitleGeneral)
        // The web's Notifications and Appearance pages have a title and no line under it.
        case .notifications, .appearance, .storage: return ""
        case .sandboxes: return AccountSandboxes.pageDescription
        case .sharedLinks: return SharedLinksList.subtitle
        case .secrets: return l10n.t(OrbitL10n.Settings.subtitleSecrets)
        case .apiKeys: return l10n.t(OrbitL10n.Settings.subtitleApiKeys)
        case .pools: return ProvidersOverview.accountPoolsDetail
        case .routing: return ModelRouting.description
        // The web's Profile page has a title and no line under it.
        case .profile: return ""
        case .accessTokens: return l10n.t(OrbitL10n.Settings.subtitleAccessTokens)
        case .github: return l10n.t(OrbitL10n.Settings.subtitleGithub)
        case .machines: return l10n.t(OrbitL10n.Settings.subtitleMachines)
        case .thisMac: return l10n.t(OrbitL10n.Settings.subtitleThisMac)
        }
    }

    var subtitle: String { subtitle(l10n: OrbitL10n(.en)) }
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

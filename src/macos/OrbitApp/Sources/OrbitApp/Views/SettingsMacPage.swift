import SwiftUI
import OrbitKit

// The macOS Settings page registry (`SettingsMacPage`).

#if os(macOS)
/// The Mac's Settings entries, one page each, in the web's sidebar order (Personal, Integrations, Machines).
enum SettingsMacPage: String, CaseIterable, Identifiable {
    case general, notifications, appearance, storage, sandboxes, profile, sharedLinks, accessTokens, secrets, feishu, github, machines, thisMac
    // Resources (web `RESOURCE_PAGES` in settingsIndex.ts): Storage, Sandboxes, Apps, and Billing.
    case services, billing
    // Providers (task 357IEEfGVGpReQ3DaE6ob): the web's Providers group.
    case apiKeys, pools, routing
    // The team on screen (docs/mocks/team-accounts ㉒ ㉕ ㉘).
    case teamMembers, teamVisibility, teamPushing
    var id: String { rawValue }

    /// The Resources pages this server has: Settings' nav and the account menu list the same ones.
    @MainActor static func resources(_ model: AppModel) -> [SettingsMacPage] {
        [.storage, .sandboxes, .services, .billing].filter {
            ($0 != .storage || model.drive?.shown == true)
                && ($0 != .sandboxes || model.user?.sandboxesAvailable == true)
                && ($0 != .services || model.user?.servicesAvailable == true)
                && ($0 != .billing || model.user?.billingAvailable == true)
        }
    }

    func title(l10n: OrbitL10n) -> String {
        switch self {
        case .general: return l10n.t(OrbitL10n.Settings.pageGeneral)
        case .notifications: return l10n.t(OrbitL10n.Settings.pageNotifications)
        case .appearance: return l10n.t(OrbitL10n.Settings.appearance)
        case .storage: return SettingsHome.title(.storage, l10n: l10n)
        case .sandboxes: return SettingsHome.title(.sandboxes, l10n: l10n)
        case .services: return l10n.t(OrbitL10n.Settings.pageServices)
        case .billing: return l10n.t(OrbitL10n.Settings.pageBilling)
        case .sharedLinks: return l10n.t(OrbitL10n.Settings.pageSharedLinks)
        case .secrets: return l10n.t(OrbitL10n.Settings.pageSecrets)
        case .apiKeys: return l10n.t(OrbitL10n.Settings.pageApiKeys)
        case .pools: return l10n.t(OrbitL10n.Settings.pageAccountPools)
        case .routing: return l10n.t(OrbitL10n.Settings.pageModelRouting)
        case .profile: return l10n.t(OrbitL10n.Settings.groupProfile)
        case .accessTokens: return l10n.t(OrbitL10n.Settings.pageAccessTokens)
        case .feishu: return FeishuCopy.title(l10n)
        case .github: return l10n.t(OrbitL10n.Settings.pageGithub)
        case .machines: return l10n.t(OrbitL10n.Settings.pageMachinesAndModels)
        case .thisMac: return l10n.t(OrbitL10n.Settings.pageThisMac)
        case .teamMembers: return SettingsHome.title(.teamMembers, l10n: l10n)
        case .teamVisibility: return SettingsHome.title(.teamVisibility, l10n: l10n)
        case .teamPushing: return SettingsHome.title(.teamPushing, l10n: l10n)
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
        case .services: return "square.grid.2x2"
        case .billing: return "creditcard"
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
    func subtitle(l10n: OrbitL10n) -> String {
        switch self {
        case .general: return l10n.t(OrbitL10n.Settings.subtitleGeneral)
        // The web's Notifications and Appearance pages have a title and no line under it.
        case .notifications, .appearance, .storage: return ""
        // Their first block says whose they are.
        case .teamMembers, .teamVisibility, .teamPushing: return ""
        case .sandboxes: return AccountSandboxes.pageDescription(l10n: l10n)
        case .services: return l10n.t(OrbitL10n.Settings.servicesPageDescription)
        case .billing: return l10n.t(OrbitL10n.Settings.billingDescription)
        case .sharedLinks: return SharedLinksList.subtitle
        case .secrets: return l10n.t(OrbitL10n.Settings.subtitleSecrets)
        case .apiKeys: return l10n.t(OrbitL10n.Settings.subtitleApiKeys)
        case .pools: return ProvidersOverview.accountPoolsDetail(l10n)
        case .routing: return ModelRouting.description
        // The web's Profile page has a title and no line under it.
        case .profile: return ""
        case .accessTokens: return l10n.t(OrbitL10n.Settings.subtitleAccessTokens)
        case .feishu: return FeishuCopy.description(l10n)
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
    private static let en = OrbitL10n(.en)
    static var defaultPermissionModeLine: String { en.t(OrbitL10n.Settings.defaultPermissionModeShort) }
    static var suggestedRepliesLine: String { en.t(OrbitL10n.Settings.suggestedRepliesShort) }
    static var sessionRecapsLine: String { en.t(OrbitL10n.Settings.sessionRecapsShort) }
    static var letSessionsOrchestrateLine: String { en.t(OrbitL10n.Settings.letSessionsOrchestrateShort) }
    static var defaultPermissionModeFull: String { en.t(OrbitL10n.Settings.defaultPermissionModeFull) }
    static var routeByTierLine: String { en.t(OrbitL10n.Settings.routeByTierShort) }
    static var runPinnedElsewhere: String { en.t(OrbitL10n.Settings.runPinnedElsewhere) }
    static var runPinnedElsewhereLine: String { en.t(OrbitL10n.Settings.runPinnedElsewhereDescription) }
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

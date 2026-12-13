import SwiftUI
import OrbitKit

// The macOS Settings page registry (`SettingsMacPage`).

#if os(macOS)
/// The Mac's Settings entries, one page each, in the web's sidebar order (Personal, Integrations, Machines).
enum SettingsMacPage: String, CaseIterable, Identifiable {
    case general, notifications, appearance, storage, sandboxes, profile, sharedLinks, accessTokens, secrets, updates, github, machines, thisMac
    // Providers (task 357IEEfGVGpReQ3DaE6ob): the web's Providers group.
    case apiKeys, pools, routing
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
        case .github: return "GitHub"
        case .machines: return "Machines & models"
        case .thisMac: return "This Mac"
        case .updates: return "Updates"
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
        case .github: return "chevron.left.forwardslash.chevron.right"
        case .machines: return "desktopcomputer"
        case .thisMac: return "laptopcomputer"
        case .updates: return "arrow.down.circle"
        }
    }

    /// The line under the page's title, as the web's pages have one.
    var subtitle: String {
        switch self {
        case .general: return "How new sessions start, account-wide."
        // The web's Notifications and Appearance pages have a title and no line under it.
        case .notifications, .appearance, .storage: return ""
        case .sandboxes: return AccountSandboxes.pageDescription
        case .sharedLinks: return SharedLinksList.subtitle
        case .secrets: return "Keys you gave your agents. Orbit never shows a value again, not even to you. An agent can only get a key when you approve it on its request, and only on the machine that session runs on."
        case .apiKeys: return "Keys on your account, usable from every machine and billed per token."
        case .pools: return ProvidersOverview.accountPoolsDetail
        case .routing: return ModelRouting.description
        case .profile: return "Your name, photo and password."
        case .accessTokens: return "Tokens that let scripts and other tools use your account."
        case .github: return "Clone your repositories into workspaces, and land work back to them."
        case .machines: return "Where your agents run, and whose model quota they spend."
        case .thisMac: return "Manage the background Orbit runner on this Mac, its network proxy, and local logs."
        case .updates: return "How this app keeps itself up to date."
        }
    }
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

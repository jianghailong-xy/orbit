import Foundation

/// Top-level navigation sections, mirroring the web AppShell nav. Pure data — titles and SF
/// Symbol names are just strings — so it lives in OrbitKit and is unit-tested; every client's rail
/// renders `workSections`.
public enum AppSection: String, CaseIterable, Sendable, Identifiable {
    case tasks, agents, skills, runners, settings, projects, wiki
    /// Scheduled tasks (docs/scheduled-tasks-design.md §9.2): account-wide, in the drawer only — never a row of a
    /// workspace's session list. The phone's drawer adds it (`DrawerWorkLogic.rows(scheduled:)`).
    case scheduled
    /// Documents, the account's drive (docs/mocks/drive, 03-mac ①): on the Mac, a row right under the Wiki,
    /// with Trash and Storage under it (`DrivePlace`); only where the server has Drive on.
    case drive

    public var id: String { rawValue }

    public func title(l10n: OrbitL10n) -> String {
        switch self {
        case .projects:  return l10n.t(OrbitL10n.Common.navProjects)
        case .tasks:     return l10n.t(OrbitL10n.Common.navTasks)
        case .agents:    return l10n.t(OrbitL10n.Common.navWorkspaces)
        case .skills:    return l10n.t(OrbitL10n.Common.navSkills)
        // Where the agents run and whose quota they spend — the machines, the account pools and the API
        // keys on one page, as the web's /infrastructure has them since its Runners and Providers merged.
        case .runners:   return l10n.t(OrbitL10n.Settings.pageMachinesAndModels)
        case .settings:  return l10n.t(OrbitL10n.Settings.title)
        case .wiki:      return l10n.t(OrbitL10n.Common.navWiki)
        case .scheduled: return l10n.t(OrbitL10n.Common.navScheduled)
        case .drive:     return l10n.t(OrbitL10n.Common.navDrive)
        }
    }

    public var title: String { title(l10n: OrbitL10n(.en)) }

    /// SF Symbol for the sidebar row.
    public var systemImage: String {
        switch self {
        case .projects: return "square.grid.2x2"
        case .tasks:    return "checklist"
        case .agents:   return "person.2"
        case .skills:   return "wand.and.stars"
        case .runners:  return "desktopcomputer"
        case .settings: return "gearshape"
        // The SF Symbols glyph for a book or a library — what the web draws as AntD's
        // `BookOutlined`, on the drawer row and on every `orbit-wiki:` card alike.
        case .wiki:     return "book.closed"
        case .scheduled: return "calendar"
        case .drive: return "folder"
        }
    }

    /// What the drawer — the iPhone's, the iPad's sidebar, which is the same view, and the Mac's source
    /// list (docs/mocks/macos-sidebar, 01) — leads with,
    /// ABOVE the Workspaces and set apart from them: the work itself — its projects and its tasks —
    /// and the Wiki, the other thing a codebase has (Projects is the work in it, the Wiki is what the
    /// work learned). The web sidebar puts Wiki right under Projects for the same reason.
    public static let workSections: [AppSection] = [.projects, .tasks, .wiki]

    /// The section a deep-link / notification `Route` lands in. There's no aggregate Open view
    /// anymore, so "home" (`.active`) and an individual `.session` both land in Agents — the
    /// session's owning agent is resolved when routing (see `AppModel.route`).
    public static func forRoute(_ route: Route) -> AppSection {
        switch route {
        case .active, .session: return .agents
        case .task, .list:      return .tasks
        case .runner:           return .runners
        }
    }
}

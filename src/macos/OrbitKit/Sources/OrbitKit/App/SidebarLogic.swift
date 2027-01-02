import Foundation

/// The macOS source list's one selection: a section, a Workspace, a machine's Set up row, or one open
/// project. It lives in OrbitKit so the mapping between the stored value and the navigation state is
/// testable without SwiftUI — and so the view has one value to hold, rather than a Binding that
/// derives from four model fields while the List updates.
public enum SidebarSelection: Hashable, Sendable {
    case section(AppSection)
    case agent(String)
    /// A machine with no workspace: its Set up row, and the new session page it opens.
    case machine(String)
    /// An open project in the Projects group: its sessions page in the session column.
    case project(String)
    /// A session someone shared with this account, in the Shared with me group: its guest view.
    case guestSession(String)
    /// Trash or Storage, the rows under Drive (`.section(.drive)` is the drive itself).
    case drive(DrivePlace)
}

/// Which of Drive' pages is showing: the drive's folders, Trash or Storage (docs/mocks/drive, 03-mac ③).
public enum DrivePlace: String, Hashable, Sendable, CaseIterable {
    case drive, trash, storage

    public var title: String {
        switch self {
        case .drive: return DriveLogic.title
        case .trash: return DriveLogic.trash
        case .storage: return DriveLogic.storage
        }
    }

    public var systemImage: String {
        switch self {
        case .drive: return "folder"
        case .trash: return "trash"
        case .storage: return "chart.bar"
        }
    }
}

/// What a stored selection asks the navigation model to do. Kept as its own value so the view can run
/// it AFTER the List has applied the update, never inside the selection binding's setter.
public enum SidebarTarget: Equatable, Sendable {
    case section(AppSection)
    case agent(String)
    case machine(String)
    case project(String)
    case guestSession(String)
    case drive(DrivePlace)
    /// Nothing is selected (a cleared selection): nothing to do.
    case none
}

public enum SidebarLogic {
    /// The stored selection the navigation state stands for. A machine draft page on top wins over the
    /// open project's sessions column, which wins over the Workspace, which wins over the plain
    /// section — the same precedence the old computed binding had.
    public static func selection(section: AppSection, agentID: String?,
                                 machineDraftRunnerID: String?, projectID: String?,
                                 guestSessionID: String? = nil,
                                 drivePlace: DrivePlace = .drive) -> SidebarSelection {
        if section == .drive, drivePlace != .drive { return .drive(drivePlace) }
        if section == .agents, let guestSessionID { return .guestSession(guestSessionID) }
        if let runnerID = machineDraftRunnerID { return .machine(runnerID) }
        if (section == .agents || section == .projects), let projectID { return .project(projectID) }
        if section == .agents, let id = agentID { return .agent(id) }
        return .section(section)
    }

    /// Which project row in the sidebar's `Projects` group owns the screen, in `openProjectIDs`'s
    /// own spelling, or nil when none does (matching web `TasksSidePanel`: `fromProjectRow` on console
    /// routes, or an open project's `/projects/:id` page when that project is listed in the group; a
    /// closed project keeps `.section(.projects)` lit, and a column opened from a session list keeps
    /// `.agent(...)` lit).
    public static func activeProjectRowID(
        section: AppSection,
        destinationProjectID: String?,
        detailProjectID: String?,
        composingSession: Bool = false,
        guestSessionID: String? = nil,
        machineDraftRunnerID: String? = nil,
        openProjectIDs: [String]
    ) -> String? {
        let candidate: String?
        switch section {
        case .agents:
            guard !composingSession, guestSessionID == nil, machineDraftRunnerID == nil else { return nil }
            candidate = destinationProjectID
        case .projects:
            candidate = detailProjectID
        default:
            return nil
        }
        guard let candidate else { return nil }
        let key = PublicID.storageKey(candidate)
        if let listed = openProjectIDs.first(where: { PublicID.storageKey($0) == key }) {
            return listed
        }
        return section == .agents ? candidate : nil
    }

    /// What a stored selection does when the List has finished its update.
    public static func target(_ selection: SidebarSelection?) -> SidebarTarget {
        switch selection {
        case .section(let section)?: return .section(section)
        case .agent(let id)?: return .agent(id)
        case .machine(let runnerID)?: return .machine(runnerID)
        case .project(let id)?: return .project(id)
        case .guestSession(let id)?: return .guestSession(id)
        case .drive(let place)?: return .drive(place)
        case nil: return .none
        }
    }
}

/// What a workspace avatar in the macOS collapsed sidebar rail wears — mirrors web's
/// `WorkspaceStateMark` in `compact` mode (`TasksSidePanel.tsx`): an amber needs-you count in the
/// top-right corner, and at most one exceptional/activity mark in the bottom-right corner.
public struct CollapsedRailWorkspaceMark: Equatable, Sendable {
    public enum Corner: Equatable, Sendable {
        case managed(ManagedRunnerRowTone)
        case offline
        case diskHeld
        case running
    }

    /// Top-right amber count pill; nil when 0.
    public let needsYou: Int?
    /// Bottom-right corner mark; nil when idle and healthy.
    public let corner: Corner?

    public init(needsYou: Int?, corner: Corner?) {
        self.needsYou = needsYou
        self.corner = corner
    }
}

public enum CollapsedRailLogic {
    /// One-letter monogram for a workspace's collapsed rail circle, matching web's
    /// `(a.name.trim()[0] ?? '?').toUpperCase()`.
    public static func monogram(for name: String) -> String {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let first = trimmed.first else { return "?" }
        return String(first).uppercased()
    }

    /// Resolves the top-right count and bottom-right status mark for one workspace on the collapsed
    /// rail, keeping the exact priority order of web's `WorkspaceStateMark(compact: true)`.
    public static func workspaceMark(
        managed: ManagedRunnerRow?,
        offline: Bool,
        running: Bool,
        diskHeld: Bool,
        needsYou: Int
    ) -> CollapsedRailWorkspaceMark {
        let badge = needsYou > 0 ? needsYou : nil
        if let managed, managed.kind != .available, !running {
            return CollapsedRailWorkspaceMark(needsYou: badge, corner: badge == nil ? .managed(managed.tone) : nil)
        }
        let offlineNow = offline && managed == nil
        if offlineNow {
            return CollapsedRailWorkspaceMark(needsYou: badge, corner: badge == nil ? .offline : nil)
        }
        if diskHeld {
            return CollapsedRailWorkspaceMark(needsYou: badge, corner: .diskHeld)
        }
        if running {
            return CollapsedRailWorkspaceMark(needsYou: badge, corner: .running)
        }
        return CollapsedRailWorkspaceMark(needsYou: badge, corner: nil)
    }

    /// Tooltip string for a workspace item in the collapsed rail (`name · runner  ⌘N`).
    public static func workspaceTooltip(name: String, runnerLabel: String, shortcut: Int?) -> String {
        let base = runnerLabel.isEmpty ? name : "\(name) · \(runnerLabel)"
        guard let shortcut else { return base }
        return "\(base)  ⌘\(shortcut + 1)"
    }

    /// Which fixed section icon (if any) is highlighted on the collapsed rail. Every Wiki route
    /// lights `.wiki`, every Drive place lights `.drive`, and a workspace lights its own avatar.
    public static func selectedSection(for selection: SidebarSelection) -> AppSection? {
        switch selection {
        case .section(let section): return section
        case .drive: return .drive
        case .agent, .machine, .project, .guestSession: return nil
        }
    }

    /// Which workspace id (if any) is highlighted on the collapsed rail.
    public static func selectedAgentID(for selection: SidebarSelection) -> String? {
        if case .agent(let id) = selection { return id }
        return nil
    }
}

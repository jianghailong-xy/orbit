import Foundation

/// One session list and how it is read: a workspace's, or one of its folder pages'. Each keeps its own
/// rows and place in the list, so a folder page pushed over the workspace's list never overwrites it.
public struct SessionListScope: Hashable, Sendable {
    public let agentID: String
    public let view: SessionView
    /// The folder a folder page shows, nil for the workspace's own list.
    public let folderID: String?
    /// A tag filter or Group by Tag is on (`SessionListInputs.byTag`).
    public let byTag: Bool
    /// Whose sessions, in a team (`WorkScope`).
    public let whose: WorkScope

    public init(agentID: String, view: SessionView, folderID: String? = nil, byTag: Bool = false, whose: WorkScope = .mine) {
        self.agentID = agentID
        self.view = view
        self.folderID = folderID
        self.byTag = byTag
        self.whose = whose
    }

    /// Whether the app's own Open list holds these rows: the reader's own.
    public var isAppOpen: Bool { view == .open && whose == .mine }

    /// Whether the list is read from `GET /sessions/listing`: every view but Trash, unless by tag. The reader's
    /// Open is the app's snapshot, and the listing has neither a Trash view nor a tag.
    public var isPaged: Bool { !byTag && !isAppOpen && view != .trash }

    /// The list that is read for this one. A flat read is the whole workspace's, which a folder page and
    /// a tag narrow where they are drawn, so they share it.
    public var source: SessionListScope {
        isPaged ? self : SessionListScope(agentID: agentID, view: view, byTag: byTag && !isAppOpen && view != .trash, whose: whose)
    }
}

extension SessionListingEntry {
    /// The row an entry stands for: a session entry's session, a project entry's coordinator.
    var row: Session? {
        switch self {
        case .session(let session): return session
        case .project(let project): return project.coordinator
        }
    }

    func settingRow(_ row: Session) -> SessionListingEntry {
        switch self {
        case .session: return .session(row)
        case .project(let project):
            return .project(SessionListingProject(
                projectId: project.projectId, placedAt: project.placedAt, spokeAt: project.spokeAt,
                memberCount: project.memberCount, running: project.running, jobs: project.jobs, coordinator: row))
        }
    }
}

/// Optimistic edits of the loaded pages (web lib/sessionListingData.ts). The next read is the truth.
extension Array where Element == SessionListingPage {
    /// Every session row the pages hold: each session entry's, and each project entry's coordinator.
    public var rows: [Session] { flatMap { $0.entries.compactMap(\.row) } }

    /// The first page's folder tallies by folder id: what the list's folder rows count. Nil when there is
    /// no first page or it carries none (a folder page's).
    public var folderCounts: [String: Int]? {
        guard let folders = first?.folders else { return nil }
        return Dictionary(folders.map { ($0.folderId, $0.rowCount) }, uniquingKeysWith: { first, _ in first })
    }

    /// Whether the pages hold `id` as an entry of their own: a session entry, or a project's coordinator.
    public func holdsEntry(_ id: String) -> Bool {
        contains { $0.entries.contains { $0.row?.id == id } }
    }

    /// The pages with `id`'s row as `patch` leaves it, wherever it is drawn.
    public func patchingRow(_ id: String, _ patch: (Session) -> Session) -> [SessionListingPage] {
        map { page in
            page.setting(entries: page.entries.map { entry in
                guard let row = entry.row, row.id == id else { return entry }
                return entry.settingRow(patch(row))
            })
        }
    }

    /// The pages without the session entries of `ids`. A project's entry stays when its coordinator goes:
    /// the members it holds still place it.
    public func removingSessions(_ ids: Set<String>) -> [SessionListingPage] {
        guard !ids.isEmpty else { return self }
        return map { page in
            page.setting(entries: page.entries.filter { entry in
                guard case .session(let session) = entry else { return true }
                return !ids.contains(session.id)
            })
        }
    }

    /// The pages of the list `scope` (nil: the workspace's own) once `id` is filed in folder `folderID`
    /// (nil: in none). Its entry leaves every page it is no longer filed in, a project's entry with its
    /// coordinator, and stays, refiled, on the page it now is.
    public func filingEntry(_ id: String, in folderID: String?, scope: String?) -> [SessionListingPage] {
        map { page in
            page.setting(entries: page.entries.compactMap { entry in
                guard let row = entry.row, row.id == id else { return entry }
                return scope == folderID ? entry.settingRow(row.settingFolder(folderID)) : nil
            })
        }
    }

    /// The first page's folder tallies with one row out of `from` and one into `to`. A folder the server's
    /// answer has no tally for yet (made since it was read) gets one. Only the workspace's own list has any.
    public func movingTally(from: String?, to: String?) -> [SessionListingPage] {
        guard from != to, let first, var folders = first.folders else { return self }
        folders = folders.map { folder in
            folder.folderId == from ? folder.settingRowCount(Swift.max(0, folder.rowCount - 1))
                : folder.folderId == to ? folder.settingRowCount(folder.rowCount + 1) : folder
        }
        if let to, !folders.contains(where: { $0.folderId == to }) {
            folders.append(SessionListingFolder(folderId: to, rowCount: 1))
        }
        return [SessionListingPage(folders: folders, entries: first.entries, next: first.next, restarted: first.restarted)]
            + dropFirst()
    }
}

extension SessionListingPage {
    func setting(entries: [SessionListingEntry]) -> SessionListingPage {
        SessionListingPage(folders: folders, entries: entries, next: next, restarted: restarted)
    }
}

extension SessionListingFolder {
    func settingRowCount(_ count: Int) -> SessionListingFolder {
        SessionListingFolder(folderId: folderId, rowCount: count, needsYou: needsYou, running: running, jobs: jobs,
                             waiting: waiting, queued: queued, waitingCount: waitingCount,
                             projectIds: projectIds, preview: preview)
    }
}

extension SessionListInputs {
    /// The list as its loaded pages draw it, or nil for one not read as pages (`SessionListScope.isPaged`),
    /// which is grouped from its sessions.
    public func pagedListing(line: @escaping (Session) -> SessionLine,
                             l10n: OrbitL10n = OrbitL10n(.en)) -> SessionProjectListing? {
        guard let pages else { return nil }
        let watched = pages.rows + ProjectPlacement.sessions(placements)
        return SessionProjectGrouping.listing(
            pages: pages, folders: workspaceFolders, projects: projects, view: view, folderID: folderID,
            workspaceID: workspaceID, placements: placements, runnerOffline: runnerOffline,
            watching: Dictionary(watched.compactMap { session in watch(for: session.id).map { (session.id, $0) } },
                                 uniquingKeysWith: { _, latest in latest }),
            line: line, l10n: l10n)
    }
}

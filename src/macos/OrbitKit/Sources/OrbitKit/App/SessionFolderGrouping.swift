import Foundation

/// The quiet preview line under a folder's name on iOS/Android: the most relevant session inside
/// (waiting on you first, then running, else most recently active) plus its timestamp for relative
/// formatting. Nil when the folder holds no sessions in the list's scope.
public struct SessionFolderPreview: Decodable, Equatable, Sendable {
    public let title: String
    public let timestamp: String?
    public let needsYou: Bool

    public init(title: String, timestamp: String? = nil, needsYou: Bool = false) {
        self.title = title
        self.timestamp = timestamp
        self.needsYou = needsYou
    }
}

/// One folder's row at the top of a workspace's session list (docs/session-folders-move-design.md
/// §3.3): the folder, how many of the list's sessions are in it, and the one state it reports for
/// them in its trailing slot.
public struct SessionFolderRow: Identifiable, Equatable, Sendable {
    public let folder: SessionFolder
    /// How many of the list's sessions are filed in it — 0 for an empty folder in Open.
    public let sessionCount: Int
    /// The sessions in a folder don't appear outside it, so its row reports for them, by the drawer
    /// Workspace row's rule (`WorkspaceNavigationStatusLogic`): how many wait on you, else the
    /// spinner while one runs (a background job in flight included).
    public let status: WorkspaceNavigationStatus
    /// Most relevant session preview for the rich 2-line mobile folder row; nil when empty.
    public let preview: SessionFolderPreview?
    /// How many of its sessions a full runner holds, while nothing in it runs: the waiting clock (web
    /// `SessionFolderRow.waiting`, board docs/mocks/queue-on-folder-and-workspace). 0 draws none; plain
    /// Queued never counts.
    public let waiting: Int
    /// A session in it has a queued turn, for any reason, plain Queued included: the same grey clock
    /// while nothing in it runs, saying Queued (web `SessionFolderRow.queued`). Never while the
    /// runner is known offline.
    public let queued: Bool

    public var id: String { folder.id }

    public init(folder: SessionFolder, sessionCount: Int, status: WorkspaceNavigationStatus,
                preview: SessionFolderPreview? = nil, waiting: Int = 0, queued: Bool = false) {
        self.folder = folder
        self.sessionCount = sessionCount
        self.status = status
        self.preview = preview
        self.waiting = waiting
        self.queued = queued
    }
}

/// A workspace's session list as it is drawn: the folder rows on top, then the sessions in no
/// folder, which go on to `SessionTimeGrouping` (or the tag sections) as the whole list did.
public struct SessionFolderListing: Equatable, Sendable {
    public let folders: [SessionFolderRow]
    public let sessions: [Session]

    public init(folders: [SessionFolderRow], sessions: [Session]) {
        self.folders = folders
        self.sessions = sessions
    }
}

/// Grouping a workspace's session list by folder. It is done here rather than by the server
/// because the Open and Completed lists are already whole-list fetches narrowed to one workspace
/// (`SessionFilter.forAgent`), so splitting them once more by `folderId` costs no request (§3.3).
public enum SessionFolderGrouping {
    public static func listShowsFolders(view: SessionView, byTag: Bool) -> Bool {
        view != .trash && !byTag
    }

    /// Split one workspace's list for one scope into folder rows and the sessions in no folder.
    ///
    /// - Parameters:
    ///   - sessions: the workspace's sessions for `view`, in the list's order.
    ///   - folders: that workspace's folders, in any order.
    ///   - byTag: the list is narrowed to a tag or grouped by tag.
    ///   - runnerOffline: the workspace's Runner is explicitly offline, which takes a stale spinner
    ///     off a folder row exactly as it does off the workspace's own row.
    ///   - folderOf: the folder a session is filed in here, its own `folderId` unless a caller
    ///     files it elsewhere (a project member under its coordinator's folder).
    ///
    /// Open shows every folder, the empty ones too; Completed only the folders a completed session
    /// is in. Trash is flat, and so is a list narrowed to or grouped by a tag: two groupings
    /// stacked on one list would leave a session with two places to be. Folders sort by name as
    /// Finder sorts names. A session whose folder isn't among `folders` — deleted since the list
    /// was fetched, or not loaded yet — stays in the list rather than vanishing into a folder
    /// nobody can open.
    public static func listing(_ sessions: [Session], folders: [SessionFolder], view: SessionView,
                               byTag: Bool, runnerOffline: Bool = false,
                               watching: [String: WatchSessionSummary] = [:],
                               folderOf: (Session) -> String? = { $0.folderId }) -> SessionFolderListing {
        guard listShowsFolders(view: view, byTag: byTag) else {
            return SessionFolderListing(folders: [], sessions: sessions)
        }
        let known = Set(folders.map(\.id))
        var filed: [String: [Session]] = [:]
        var loose: [Session] = []
        for session in sessions {
            if let id = folderOf(session), known.contains(id) {
                filed[id, default: []].append(session)
            } else {
                loose.append(session)
            }
        }
        let rows = ordered(folders).compactMap { folder -> SessionFolderRow? in
            let inside = filed[folder.id] ?? []
            if view == .completed && inside.isEmpty { return nil }
            return SessionFolderRow(folder: folder, sessionCount: inside.count,
                                    status: status(of: inside, runnerOffline: runnerOffline, watching: watching),
                                    preview: preview(of: inside, runnerOffline: runnerOffline, watching: watching),
                                    waiting: waiting(inside, runnerOffline: runnerOffline, watching: watching),
                                    queued: !runnerOffline && inside.contains(where: isQueued))
        }
        return SessionFolderListing(folders: rows, sessions: loose)
    }

    /// What a folder's page lists: the sessions filed in `folderID`, in the scope of the list it
    /// was opened from. Ordered the way that list orders the scope
    /// (`SessionFilter.forAgent(_:agentID:view:)`) — pinned first in Open and then by `listedAt`,
    /// Completed in the server's order — so `SessionTimeGrouping.sections` gives the page the
    /// same Pinned and time sections the list draws.
    public static func sessions(_ sessions: [Session], inFolder folderID: String,
                                view: SessionView) -> [Session] {
        let filed = sessions.filter { $0.folderId == folderID }
        return view == .completed ? filed : SessionFilter.consoleSorted(filed, pinnedFirst: view.isDrawnAsOpen)
    }

    /// A folder row's trailing slot: `WorkspaceNavigationStatusLogic` over the same per-session
    /// readings the drawer's Workspace row is made of (`NeedsYouLogic.byAgent`,
    /// `WorkspaceActivityLogic`), so a folder and its workspace can't read a session differently.
    static func status(of sessions: [Session], runnerOffline: Bool,
                       watching: [String: WatchSessionSummary] = [:]) -> WorkspaceNavigationStatus {
        WorkspaceNavigationStatusLogic.resolve(
            waiting: sessions.filter(NeedsYouLogic.isCounted).count,
            running: sessions.contains { WorkspaceActivityLogic.isRunning($0, watching: watching[$0.id]) },
            runnerOffline: runnerOffline)
    }

    /// The waiting clock's rule (board queue-on-folder-and-workspace): a session in it is held by a full
    /// runner (`runner_at_capacity` only — a full run or batch belongs to its project), none runs (the
    /// running mark wins), and the runner is not known offline.
    static func waiting(_ sessions: [Session], runnerOffline: Bool,
                        watching: [String: WatchSessionSummary] = [:]) -> Int {
        guard !runnerOffline,
              !sessions.contains(where: { WorkspaceActivityLogic.isRunning($0, watching: watching[$0.id]) })
        else { return 0 }
        return sessions.filter(QueuedCapacity.heldByFullRunner).count
    }

    /// A folder row's status with a landing at work in it. A landing is no session, so `status(of:)`
    /// does not see one; what waits on you still wins, and an offline runner still draws nothing.
    static func status(_ status: WorkspaceNavigationStatus, landing: Bool,
                       runnerOffline: Bool) -> WorkspaceNavigationStatus {
        status == .idle && landing && !runnerOffline ? .running : status
    }

    /// A turn waiting to be claimed, as web's `isSessionQueued` reads it: `phase` PENDING but not an
    /// armed retry or a wake (web `sessionWaitsOnRetry`); from an older server, the run state Queued.
    static func isQueued(_ s: Session) -> Bool {
        guard let phase = s.phase else { return s.effectiveRunState == .queued }
        guard phase == .pending else { return false }
        if s.waitingOn == .wake { return false }
        if s.waitingOn == .person, s.retryAt != nil, s.effectiveRunState != .queued { return false }
        return true
    }

    /// The single session a folder's second line previews: waiting on you first, then running,
    /// otherwise the most recently active session in the folder.
    static func preview(of sessions: [Session], runnerOffline: Bool,
                        watching: [String: WatchSessionSummary] = [:]) -> SessionFolderPreview? {
        guard !sessions.isEmpty else { return nil }
        let waiting = sessions.filter(NeedsYouLogic.isCounted)
        if let picked = mostRecent(in: waiting) {
            return SessionFolderPreview(title: previewTitle(of: picked), timestamp: nil, needsYou: true)
        }
        if !runnerOffline {
            let running = sessions.filter { WorkspaceActivityLogic.isRunning($0, watching: watching[$0.id]) }
            if let picked = mostRecent(in: running) {
                return SessionFolderPreview(title: previewTitle(of: picked),
                                            timestamp: previewTimestamp(of: picked), needsYou: false)
            }
        }
        guard let picked = mostRecent(in: sessions) else { return nil }
        return SessionFolderPreview(title: previewTitle(of: picked),
                                    timestamp: previewTimestamp(of: picked), needsYou: false)
    }

    private static func previewTitle(of session: Session) -> String {
        let trimmed = session.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? "Untitled session" : trimmed
    }

    private static func previewTimestamp(of session: Session) -> String? {
        session.listedAt ?? session.lastTurnAt ?? session.updatedAt ?? session.createdAt
    }

    private static func mostRecent(in sessions: [Session]) -> Session? {
        sessions.max { a, b in
            (previewTimestamp(of: a) ?? "") < (previewTimestamp(of: b) ?? "")
        }
    }

    /// Folders in the workspace list's order: pinned folders first, then unpinned, each group sorted
    /// by name as Finder orders names (`localizedStandardCompare`, id breaks ties).
    static func ordered(_ folders: [SessionFolder]) -> [SessionFolder] {
        folders.sorted { a, b in
            if a.isPinned != b.isPinned { return a.isPinned }
            switch a.name.localizedStandardCompare(b.name) {
            case .orderedAscending: return true
            case .orderedDescending: return false
            case .orderedSame: return a.id < b.id
            }
        }
    }

    /// Folders by name as Finder orders names (`localizedStandardCompare`): case-insensitive, and
    /// digits by value, so "Sprint 2" comes before "Sprint 10". The id settles a tie, so the order
    /// can't change between two reads of the same folders.
    static func byName(_ folders: [SessionFolder]) -> [SessionFolder] {
        folders.sorted { a, b in
            switch a.name.localizedStandardCompare(b.name) {
            case .orderedAscending: return true
            case .orderedDescending: return false
            case .orderedSame: return a.id < b.id
            }
        }
    }
}

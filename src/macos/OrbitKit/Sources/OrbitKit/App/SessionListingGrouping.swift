import Foundation

/// The session list drawn from `GET /sessions/listing`: the loaded pages' top-level entries and the
/// server's folder tallies, in the shape `SessionProjectGrouping.listing` gives a list read whole.
/// Port of `src/web/src/lib/sessionListing.ts`.
extension SessionProjectGrouping {
    /// The list as the loaded pages draw it. Every entry is in the server's order, once. In Open and
    /// All the entries are sorted again by the same rule (pinned first, then placement), stably, so the
    /// server's order stands until an optimistic pin moves a row; Completed keeps the server's order.
    ///
    /// - Parameters:
    ///   - pages: the pages read so far, first to last.
    ///   - folders: the workspace's folders, in any order.
    ///   - workspaceID: the workspace the pages are of.
    ///   - placements: `GET /sessions/project-placement` for the pages' projects. A page carries none of
    ///     a project's members, so these are the ones a row knows beside its coordinator.
    public static func listing(pages: [SessionListingPage], folders: [SessionFolder], projects: [ProjectSummary],
                               view: SessionView, folderID: String? = nil, workspaceID: String,
                               placements: [ProjectPlacement] = [], runnerOffline: Bool = false,
                               now: Date = Date(), watching: [String: WatchSessionSummary] = [:],
                               line: ((Session) -> SessionLine)? = nil,
                               l10n: OrbitL10n = OrbitL10n(.en)) -> SessionProjectListing {
        let sessionLine = line ?? { SessionLine.make(for: $0, live: true, watching: watching[$0.id], l10n: l10n) }
        let summaryByID = Dictionary(projects.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let placementByID = Dictionary(placements.map { ($0.projectId, $0) }, uniquingKeysWith: { first, _ in first })
        var entries: [SessionProjectEntry] = []
        var rows: [SessionProjectRow] = []
        var sessions: [Session] = []
        var seenSessions: Set<String> = [], seenProjects: Set<String> = []
        for entry in pages.flatMap(\.entries) {
            switch entry {
            case .session(let session):
                guard seenSessions.insert(session.id).inserted else { continue }
                sessions.append(session)
                entries.append(.session(session))
            case .project(let placed):
                guard seenProjects.insert(placed.projectId).inserted else { continue }
                let row = listingRow(placed, summary: summaryByID[placed.projectId],
                                     placement: placementByID[placed.projectId], view: view,
                                     workspaceID: workspaceID, runnerOffline: runnerOffline, now: now,
                                     watching: watching, line: sessionLine, l10n: l10n)
                rows.append(row)
                entries.append(.project(row))
            }
        }
        if view.isDrawnAsOpen {
            entries = entries.enumerated()
                .map { ($0.element, $0.offset, instant($0.element.listedAt ?? $0.element.createdAt)) }
                .sorted { a, b in
                    if (a.0.pinnedAt != nil) != (b.0.pinnedAt != nil) { return a.0.pinnedAt != nil }
                    return a.2 == b.2 ? a.1 < b.1 : a.2 > b.2
                }
                .map(\.0)
        }
        var marks: [String: SessionProjectMark] = [:]
        for session in sessions {
            guard let membership = session.projectMembership,
                  !seenProjects.contains(membership.projectId) else { continue }
            marks[session.id] = mark(membership, summary: summaryByID[membership.projectId])
        }
        return SessionProjectListing(
            folders: folderID == nil
                ? listingFolderRows(pages, folders: folders, view: view, runnerOffline: runnerOffline) {
                    SessionProjectCopy.isLanding(summaryByID[$0], now: now)
                } : [],
            projects: rows, sessions: sessions, entries: entries, marks: marks)
    }

    /// A project entry's row (web `listingProjectRow`). Its members are the ones read elsewhere: its
    /// coordinator, when it runs here in this view, and the sessions waiting on the owner here.
    private static func listingRow(_ placed: SessionListingProject, summary: ProjectSummary?,
                                   placement: ProjectPlacement?, view: SessionView, workspaceID: String,
                                   runnerOffline: Bool, now: Date, watching: [String: WatchSessionSummary],
                                   line: (Session) -> SessionLine, l10n: OrbitL10n) -> SessionProjectRow {
        let coordinator = placed.coordinator ?? placement?.coordinator
        let waiting = placement?.waiting ?? []
        func isHere(_ session: Session) -> Bool { (session.agent?.id ?? session.agentId) == workspaceID }
        // A coordinator waiting on the owner is in `waiting` too, and is drawn by that copy.
        let held = [coordinator].compactMap { $0 }.filter {
            let state = $0.effectiveLifecycleState
            return isHere($0) && (view == .all ? state != .trash : state == view.lifecycleState)
        }.map { listed in waiting.first { $0.id == listed.id } ?? listed }
        let others = waiting.filter { session in !held.contains { $0.id == session.id } }
        return row(placed.projectId, members: held + others.filter(isHere), coordinator: coordinator,
                   content: held + others, summary: summary, placed: placed,
                   sessionCount: placement?.sessionCount ?? placed.memberCount,
                   runnerOffline: runnerOffline, now: now, watching: watching, line: line, l10n: l10n)
    }

    /// The folder rows (web `listingFolderRows`): the server's tallies, on the first page, over the
    /// folders this workspace has. Open and All list every folder, the empty ones and one made since the
    /// page was read too; Completed only the ones the server counted.
    private static func listingFolderRows(_ pages: [SessionListingPage], folders: [SessionFolder],
                                          view: SessionView, runnerOffline: Bool,
                                          isLanding: (String) -> Bool) -> [SessionFolderRow] {
        let tallies = Dictionary((pages.first?.folders ?? []).map { ($0.folderId, $0) },
                                 uniquingKeysWith: { first, _ in first })
        return SessionFolderGrouping.ordered(folders).compactMap { folder in
            guard let tally = tallies[folder.id] else {
                return view == .completed ? nil : SessionFolderRow(folder: folder, sessionCount: 0, status: .idle)
            }
            let running = tally.running || tally.jobs
            // A server before the count says only that a session waits, which draws the clock while
            // nothing in the folder runs.
            let waiting = tally.waitingCount ?? (tally.waiting && !running ? 1 : 0)
            return SessionFolderRow(
                folder: folder, sessionCount: tally.rowCount,
                status: SessionFolderGrouping.status(
                    WorkspaceNavigationStatusLogic.resolve(waiting: tally.needsYou, running: running,
                                                           runnerOffline: runnerOffline),
                    landing: tally.projectIds.contains(where: isLanding), runnerOffline: runnerOffline),
                preview: tally.preview, waiting: runnerOffline ? 0 : waiting,
                queued: !runnerOffline && tally.queued)
        }
    }
}

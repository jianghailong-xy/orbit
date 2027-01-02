import Foundation

/// One project replaces its member sessions, using the coordinator's placement and wording.
/// Activity and folder counts belong to this workspace/view; supplemental sessions supply content.
public struct SessionProjectRow: Identifiable, Equatable, Sendable {
    public enum Indicator: Equatable, Sendable { case needsYou, running }
    public enum Target: Equatable, Sendable { case session(String), project(String) }

    public let projectId: String
    public let title: String
    public let status: ProjectStatus
    public let members: [Session]
    public let sessionCount: Int
    public let coordinator: Session?
    public let folderId: String?
    public let pinnedAt: String?
    public let lastTurnAt: String?
    public let createdAt: String?
    /// The newest member's list-order key (`listedAt`, else `createdAt`): where the row sits.
    public var listedAt: String? = nil
    public let needsYou: Bool
    public let running: Bool
    public let indicator: Indicator?
    /// The coordinator was released by a failure, drawn on the title line as a plain row draws it:
    /// `.retrying` with a retry armed, `.failed` with none; nil otherwise
    /// (docs/mocks/coordinator-down-project-row).
    public var coordinatorDown: SessionRowIcon? = nil
    /// The coordinator's title-line icons as its session row draws them, with Failed / Retrying read as the
    /// line reads them (`coordinatorDown`).
    public var coordinatorIcons: [SessionRowIcon] {
        let rest = coordinator.map { SessionDisplay.rowIcons($0.displayFacts) } ?? []
        return (coordinatorDown.map { [$0] } ?? []) + rest.filter { $0 != .failed && $0 != .retrying }
    }
    public let line: SessionLine
    public let target: Target
    public let taskCounts: ProjectSidebarTaskCounts?
    public let runningCount: Int
    /// Whether the project has been started; false for one nobody has, and for a read that did not say.
    public let started: Bool
    /// How the project is paused, or nil. The daily limit wins when both hold (design §4.2).
    public let pause: SessionProjectPause?
    /// Who is in charge of it, in a team only.
    public var standing: WorkStanding? = nil

    public var id: String { projectId }

    /// Whether the row's menu leads with Complete (design §4.3, owner 2026-11-07): only a DONE or
    /// CANCELLED project, and only in Open, where there is something left to move to Completed.
    public func offersComplete(in view: SessionView) -> Bool {
        view.isDrawnAsOpen && (status == .done || status == .cancelled)
    }

    /// The row's one state action (§4.3): Complete for a finished project in Open; otherwise, for a
    /// started OPEN one, Pause or — when paused either way — Resume. None for one not started, and neither
    /// Pause nor Resume for a team's viewer or a member not in charge, whom `assertInCharge` refuses.
    public func stateAction(in view: SessionView, mayWork: Bool = true, mayDecide: Bool = true) -> SessionProjectRowAction? {
        if offersComplete(in: view) { return .complete }
        guard mayWork, mayDecide, status == .open, started else { return nil }
        return pause == nil ? .pause : .resume
    }

    /// A swipe right, first slot outermost: the state action, then Pin (a coordinator's).
    public func leadingActions(in view: SessionView, mayWork: Bool = true, mayDecide: Bool = true) -> [SessionProjectRowAction] {
        [stateAction(in: view, mayWork: mayWork, mayDecide: mayDecide)].compactMap { $0 } + (coordinator == nil ? [] : [.pin])
    }

    /// A swipe left.
    public func trailingActions() -> [SessionProjectRowAction] { coordinator == nil ? [] : [.move] }

    /// A full swipe fires nothing, in every state: dragging to the end only stretches the row.
    public static let allowsFullSwipe = false

    /// The Pin and Move group of the long-press menu, state action first. Complete leads the whole
    /// menu instead, so it is not here.
    public func menuGroup(in view: SessionView, mayWork: Bool = true, mayDecide: Bool = true) -> [SessionProjectRowAction] {
        let state = stateAction(in: view, mayWork: mayWork, mayDecide: mayDecide).flatMap { $0 == .complete ? nil : $0 }
        return [state].compactMap { $0 } + (coordinator == nil ? [] : [.pin, .move])
    }

    /// What Resume calls, in order: the daily limit's episode, then the owner's pause — both lifted
    /// when both hold. Neither ever raises the limit.
    public var resumeCalls: [SessionProjectResumeCall] { pause?.resumeCalls ?? [] }
}

public enum SessionProjectRowAction: Hashable, Sendable { case pause, resume, complete, pin, move }

public enum SessionProjectResumeCall: Equatable, Sendable {
    case fuse(episodeId: String)
    case owner
}

/// How a project is paused (design §4.2): the daily limit's fuse, or the owner's Pause project
/// (`pausedAt`, which a legacy Automatic-off pause also writes).
public enum SessionProjectPause: Equatable, Sendable {
    case fuse(episodeId: String?, observed: Int?, limit: Int?, alsoOwner: Bool)
    case owner(since: String)

    public init?(_ summary: ProjectSummary?) {
        // `GET /projects/sidebar` also lists a closed project while its landing is in flight; a closed
        // project is not paused, whatever pause it closed with.
        guard let summary, summary.status == .open else { return nil }
        if summary.fuse.paused {
            self = .fuse(episodeId: summary.fuse.episodeId, observed: summary.fuse.observed,
                         limit: summary.fuse.limit, alsoOwner: summary.pausedAt != nil)
        } else if let at = summary.pausedAt {
            self = .owner(since: at)
        } else {
            return nil
        }
    }

    /// What Resume calls (`SessionProjectRow.resumeCalls`).
    public var resumeCalls: [SessionProjectResumeCall] {
        switch self {
        case .fuse(let episode, _, _, let alsoOwner):
            return (episode.map { [.fuse(episodeId: $0)] } ?? []) + (alsoOwner ? [.owner] : [])
        case .owner:
            return [.owner]
        }
    }

    /// The line that says so, on the project's row and on its sessions page (web `projectPauseLine`).
    public func line(_ summary: ProjectSummary?, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> SessionLine {
        switch self {
        case .fuse(_, let observed, let limit, _):
            return SessionLine(text: SessionProjectCopy.pausedAtLimit(observed: observed, limit: limit, l10n: l10n),
                               tone: .warning, pauseGlyph: true)
        case .owner(let since):
            if summary?.pausedReason == "COORDINATOR_ENDED" {
                return SessionLine(text: SessionProjectCopy.Words(l10n).pausedCoordinatorEnded,
                                   tone: .warning, pauseGlyph: true)
            }
            let running = summary?.buckets.running ?? 0
            return SessionLine(
                text: running > 0
                    ? SessionProjectCopy.pausedRuns(running, l10n: l10n)
                    : SessionProjectCopy.pausedAgo(ProjectAttention.elapsedLabel(since, now: now).map(l10n.spanWords),
                                                   l10n: l10n),
                tone: .preview, pauseGlyph: true)
        }
    }
}

/// The project an ordinary row belongs to where that project has no row: a member in a workspace its
/// coordinator does not run in (owner 2026-11-07, docs/mocks/project-rows-by-workspace, option A).
/// Web: `SessionProjectMark`.
public struct SessionProjectMark: Equatable, Sendable {
    public let projectId: String
    public let title: String
    public let status: ProjectStatus
    /// Nil for a project the sidebar does not list (a DONE one, an older server): the mark is its status.
    public let taskCounts: ProjectSidebarTaskCounts?
    public let runningCount: Int

    /// What the mark says: the project's abbreviation, its progress being in `hint` (owner 2026-11-29,
    /// docs/mocks/session-row-project-abbr). Empty for a title with no letter or digit: the mark is its status.
    public var abbreviation: String { SessionProjectAbbreviation.of(title) }
    /// The web's hover, and here the mark's accessibility label: the title, the progress where it is known.
    public var hint: String {
        taskCounts.map { SessionProjectCopy.markProgressHint(title: title, done: $0.done, total: $0.total) }
            ?? SessionProjectCopy.markHint(title: title)
    }
}

/// The web's `projectAbbreviation` (src/web/src/lib/sessionProjects.ts), and Android's: a title that starts with a
/// CJK character gives its first two letters, any other the initials of its first four words, upper-cased, without
/// a/an/the/of/for/and unless nothing else is left.
public enum SessionProjectAbbreviation {
    private static let cjk: [ClosedRange<UInt32>] = [
        0x3040...0x30FF, 0x3400...0x4DBF, 0x4E00...0x9FFF, 0xAC00...0xD7AF, 0xF900...0xFAFF, 0x20000...0x2FFFF,
    ]
    private static let skips: Set<String> = ["a", "an", "the", "of", "for", "and"]
    /// The web's `\p{L}\p{N}`: a letter or a number of any kind; everything else separates words.
    private static let wordCategories: Set<Unicode.GeneralCategory> = [
        .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
        .decimalNumber, .letterNumber, .otherNumber,
    ]

    public static func of(_ title: String) -> String {
        let words = title.unicodeScalars
            .split { !wordCategories.contains($0.properties.generalCategory) }
            .map { String(String.UnicodeScalarView($0)) }
        guard let first = words.first, let head = first.unicodeScalars.first else { return "" }
        if cjk.contains(where: { $0.contains(head.value) }) {
            return String(String.UnicodeScalarView(first.unicodeScalars.prefix(2)))
        }
        let kept = words.filter { !skips.contains($0.lowercased()) }
        return (kept.isEmpty ? words : kept).prefix(4)
            .compactMap { $0.unicodeScalars.first.map { String($0).uppercased() } }
            .joined()
    }
}

public enum SessionProjectEntry: Identifiable, Equatable, Sendable {
    case session(Session)
    case project(SessionProjectRow)

    public var id: String {
        switch self {
        case .session(let session): return session.id
        case .project(let project): return project.id
        }
    }
    public var pinnedAt: String? {
        switch self {
        case .session(let session): return session.pinnedAt
        case .project(let project): return project.pinnedAt
        }
    }
    public var lastTurnAt: String? {
        switch self {
        case .session(let session): return session.lastTurnAt
        case .project(let project): return project.lastTurnAt
        }
    }
    /// The list-order key: a session's `listedAt`, a project row's newest member's.
    public var listedAt: String? {
        switch self {
        case .session(let session): return session.listedAt
        case .project(let project): return project.listedAt
        }
    }
    public var createdAt: String? {
        switch self {
        case .session(let session): return session.createdAt
        case .project(let project): return project.createdAt
        }
    }
}

public struct SessionProjectListing: Equatable, Sendable {
    public let folders: [SessionFolderRow]
    public let projects: [SessionProjectRow]
    public let sessions: [Session]
    public let entries: [SessionProjectEntry]
    /// The members among `sessions` that are rows of their own here, by session id: their project's
    /// row is in the workspace its coordinator runs in, not this one.
    public let marks: [String: SessionProjectMark]
}

/// Port of `src/web/src/lib/sessionProjects.ts` (design §4, §6, §7), after folder grouping.
public enum SessionProjectGrouping {
    public static func listShowsProjects(view: SessionView, byTag: Bool, searching: Bool = false) -> Bool {
        view != .trash && !byTag && !searching
    }

    /// A project is a row only in the workspace its coordinator runs in. Anywhere else its members are
    /// that workspace's own rows, filed by their own folders and each marked with the project (owner
    /// 2026-11-07, docs/mocks/project-rows-by-workspace, option A). A project with no coordinator is a
    /// row wherever it has members, as before. Without a `workspaceID`, every project with members
    /// here is a row.
    public static func listing(_ sessions: [Session], folders: [SessionFolder], projects: [ProjectSummary],
                               view: SessionView, byTag: Bool, searching: Bool = false,
                               folderID: String? = nil, workspaceID: String? = nil,
                               runnerOffline: Bool = false,
                               now: Date = Date(), coordinators: [Session] = [],
                               contentSessions: [Session]? = nil,
                               watching: [String: WatchSessionSummary] = [:],
                               line: ((Session) -> SessionLine)? = nil,
                               l10n: OrbitL10n = OrbitL10n(.en)) -> SessionProjectListing {
        guard listShowsProjects(view: view, byTag: byTag, searching: searching) else {
            return SessionProjectListing(folders: [], projects: [], sessions: sessions,
                                         entries: sessions.map(SessionProjectEntry.session), marks: [:])
        }
        let sessionLine = line ?? { SessionLine.make(for: $0, live: true, watching: watching[$0.id], l10n: l10n) }
        var coordinatorByProject: [String: Session] = [:]
        for session in coordinators + sessions where session.projectMembership?.role == .coordinator {
            coordinatorByProject[session.projectMembership!.projectId] = session
        }
        // The project whose row holds this session here: none for a session in no project, or for a
        // member whose coordinator runs in another workspace.
        func heldBy(_ session: Session) -> String? {
            guard let id = session.projectMembership?.projectId else { return nil }
            guard let workspaceID, let coordinator = coordinatorByProject[id],
                  let home = coordinator.agent?.id ?? coordinator.agentId else { return id }
            return home == workspaceID ? id : nil
        }
        var groups: [String: [Session]] = [:]
        var projectIDs: [String] = []
        for session in sessions {
            guard let id = heldBy(session) else { continue }
            if groups[id] == nil { projectIDs.append(id) }
            groups[id, default: []].append(session)
        }
        // Folder rows hold all local members under the coordinator's folder, ignoring member moves.
        // The members are filed by that folder, not copied into it: a `settingFolder` copy rebuilt
        // every field of every moved member on each regroup.
        func filedIn(_ session: Session) -> String? {
            guard let id = heldBy(session) else { return session.folderId }
            return coordinatorByProject[id]?.folderId
        }
        let grouped = SessionFolderGrouping.listing(sessions, folders: folders, view: view,
                                                    byTag: byTag, runnerOffline: runnerOffline,
                                                    watching: watching, folderOf: filedIn)
        // A folder's count is the rows its page lists: a project is one row, however many members it holds.
        var rowsByFolder: [String: Set<String>] = [:]
        for session in sessions {
            guard let id = filedIn(session) else { continue }
            rowsByFolder[id, default: []].insert(heldBy(session).map { "project:\($0)" } ?? session.id)
        }
        let summaryByID = Dictionary(projects.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let landingFolders = Set(projectIDs.filter { SessionProjectCopy.isLanding(summaryByID[$0], now: now) }
            .compactMap { coordinatorByProject[$0]?.folderId })
        let folderListing = SessionFolderListing(
            folders: grouped.folders.map {
                SessionFolderRow(folder: $0.folder, sessionCount: rowsByFolder[$0.folder.id]?.count ?? 0,
                                 status: SessionFolderGrouping.status(
                                    $0.status, landing: landingFolders.contains($0.folder.id),
                                    runnerOffline: runnerOffline),
                                 preview: $0.preview, waiting: $0.waiting,
                                 queued: $0.queued)
            },
            sessions: grouped.sessions)
        let knownFolders = Set(folders.map(\.id))
        func inScope(_ id: String?) -> Bool {
            if let folderID { return id == folderID }
            guard let id else { return true }
            return !knownFolders.contains(id)
        }
        let loose = sessions.filter { heldBy($0) == nil && inScope($0.folderId) }
        var marks: [String: SessionProjectMark] = [:]
        for session in loose {
            guard let membership = session.projectMembership else { continue }
            marks[session.id] = mark(membership, summary: summaryByID[membership.projectId])
        }
        if projectIDs.isEmpty {
            return SessionProjectListing(folders: folderID == nil ? folderListing.folders : [],
                                         projects: [], sessions: loose,
                                         entries: loose.map(SessionProjectEntry.session), marks: marks)
        }
        // Each project's share of the content list, split once rather than filtered out of the
        // whole list per project.
        let contentByProject = contentSessions.map { content in
            Dictionary(grouping: content.filter { $0.projectMembership != nil },
                       by: { $0.projectMembership!.projectId })
        }
        var rows: [SessionProjectRow] = []
        for projectID in projectIDs {
            let members = groups[projectID]!
            let coordinator = coordinatorByProject[projectID]
            let folderID = coordinator?.folderId
            guard inScope(folderID) else { continue }
            let summary = summaryByID[projectID]
            var content = members
            if let contentByProject {
                content = []
                var indexByID: [String: Int] = [:]
                for session in (contentByProject[projectID] ?? []) + members {
                    if let index = indexByID[session.id] {
                        content[index] = session
                    } else {
                        indexByID[session.id] = content.count
                        content.append(session)
                    }
                }
            }
            rows.append(row(projectID, members: members, coordinator: coordinator, content: content,
                            summary: summary, runnerOffline: runnerOffline, now: now, watching: watching,
                            line: sessionLine, l10n: l10n))
        }
        // The shared list order (contracts/session-list-order.fixtures.json): `listedAt` (`createdAt`
        // when null), then `createdAt`, then id. `lastTurnAt` is liveness and never moves a row.
        // Each entry's time is parsed once, not twice per comparison.
        let entries = (loose.map(SessionProjectEntry.session) + rows.map(SessionProjectEntry.project))
            .map { ($0, instant($0.listedAt ?? $0.createdAt), instant($0.createdAt)) }
            .sorted { a, b in
                if view.isDrawnAsOpen, (a.0.pinnedAt != nil) != (b.0.pinnedAt != nil) { return a.0.pinnedAt != nil }
                if a.1 != b.1 { return a.1 > b.1 }
                if a.2 != b.2 { return a.2 > b.2 }
                return a.0.id < b.0.id
            }
            .map(\.0)
        return SessionProjectListing(folders: folderID == nil ? folderListing.folders : [],
                                     projects: rows, sessions: loose, entries: entries, marks: marks)
    }

    static func mark(_ membership: SessionProjectMembership, summary: ProjectSummary?) -> SessionProjectMark {
        SessionProjectMark(
            projectId: membership.projectId, title: summary?.title ?? membership.projectTitle,
            status: summary?.status ?? membership.projectStatus, taskCounts: summary?.taskCounts,
            runningCount: summary?.buckets.running ?? 0)
    }

    /// One project's row, from a list read whole and from a listing page alike (web `sessionProjectRow`).
    /// `members` are the sessions it holds here, `content` those and the ones elsewhere its line may
    /// name. `placed` is the server's entry, which places and dates the row and says what its unread
    /// members do; without it the members say so, and `sessionCount` is the content's.
    static func row(_ projectID: String, members: [Session], coordinator: Session?, content: [Session],
                    summary: ProjectSummary?, placed: SessionListingProject? = nil,
                    sessionCount: Int? = nil, runnerOffline: Bool, now: Date,
                    watching: [String: WatchSessionSummary],
                    line sessionLine: (Session) -> SessionLine,
                    l10n: OrbitL10n = OrbitL10n(.en)) -> SessionProjectRow {
        let words = SessionProjectCopy.Words(l10n)
        let membership = (members + [coordinator].compactMap { $0 } + content).lazy
            .compactMap(\.projectMembership).first { $0.projectId == projectID }
        let lines = Dictionary(content.map { ($0.id, sessionLine($0)) }, uniquingKeysWith: { _, last in last })
        let coordinatorLine = coordinator.map { lines[$0.id] ?? sessionLine($0) }
        let waiting = content.filter { lines[$0.id]?.tone == .approval }.sorted { a, b in
            let left = waitingInstant(a), right = waitingInstant(b)
            if left != right {
                if !left.isFinite { return false }
                if !right.isFinite { return true }
                return left < right
            }
            return a.id.localizedCompare(b.id) == .orderedAscending
        }
        let landing = SessionProjectCopy.landingLine(summary?.integration, now: now,
                                                     main: RunSettings.mainBranchName(summary?.mainBranch), l10n: l10n)
        let coordinatorEnded = summary?.status == .open && summary?.pausedAt != nil
            && summary?.pausedReason == "COORDINATOR_ENDED"
        // Read off `retryAt`, never `waitingOn`: a failed coordinator with only a scheduled wake-up
        // is failed. A server that sends no session facts marks nothing.
        let coordinatorDown: SessionRowIcon? = coordinator.flatMap {
            guard !coordinatorEnded, SessionDisplay.releasedByFailure($0.displayFacts) else { return nil }
            return $0.retryAt == nil ? .failed : .retrying
        }
        let selectedLine: SessionLine
        let target: SessionProjectRow.Target
        if let coordinator, let coordinatorLine, coordinatorLine.tone == .approval {
            selectedLine = coordinatorLine
            target = .session(coordinator.id)
        } else if let lead = waiting.first {
            selectedLine = SessionLine(text: SessionProjectCopy.waitingSession(lines[lead.id]!.text,
                                                                              title: lead.title ?? ""),
                                       tone: .approval)
            target = .session(lead.id)
        } else if let pause = SessionProjectPause(summary) {
            selectedLine = pause.line(summary, now: now, l10n: l10n)
            target = coordinator.map { .session($0.id) } ?? .project(projectID)
        } else if let coordinator, let coordinatorDown {
            selectedLine = coordinatorDown == .failed
                ? SessionLine(text: words.coordinatorFailed, tone: .failed)
                : SessionLine(text: words.coordinatorRetrying, tone: .preview)
            target = .session(coordinator.id)
        } else if let landing, summary?.attention?.coordinatorItems != nil,
                  !SessionProjectCopy.landingHeldByConflict(summary?.integration) {
            // An exception stays open until its work lands, so its age says nothing about the landing
            // under way (docs/mocks/project-row-landing-first).
            selectedLine = landing
            target = coordinator.map { .session($0.id) } ?? .project(projectID)
        } else if let coordinator, let held = summary?.attention?.coordinatorItems {
            let copy = SessionProjectCopy.coordinatorLead(held.leadKind, l10n: l10n)
            let age = ProjectAttention.elapsedLabel(held.oldestWaitingSince, now: now).map(l10n.spanWords)
            selectedLine = SessionLine(text: [copy, age].compactMap { $0 }.joined(separator: " · "),
                                       tone: .running)
            target = .session(coordinator.id)
        } else if let coordinator, let coordinatorLine, !runnerOffline,
                  WorkspaceActivityLogic.isRunning(coordinator, watching: watching[coordinator.id]) {
            selectedLine = coordinatorLine
            target = .session(coordinator.id)
        } else if let landing {
            selectedLine = landing
            target = coordinator.map { .session($0.id) } ?? .project(projectID)
        } else if let coordinator, let coordinatorLine {
            selectedLine = coordinatorLine
            target = .session(coordinator.id)
        } else {
            selectedLine = SessionLine(text: words.noCoordinator, tone: .preview)
            target = .project(projectID)
        }
        let latest = members.first.map { first in
            members.dropFirst().reduce(first) { newest, session in
                instant(session.lastTurnAt ?? session.createdAt) > instant(newest.lastTurnAt ?? newest.createdAt)
                    ? session : newest
            }
        }
        // Unlike counted navigation badges, the row also shows a start request as amber. A failed
        // coordinator (no retry) or a project paused for COORDINATOR_ENDED enters Needs you like a
        // failed plain session.
        let needsYou = members.contains { lines[$0.id]?.tone == .approval }
            || coordinatorDown == .failed
            || coordinatorEnded
        let runningCount = runnerOffline ? 0 : members.filter {
            WorkspaceActivityLogic.isRunning($0, watching: watching[$0.id])
        }.count
        let running = runningCount > 0 || (!runnerOffline && (placed?.running == true || placed?.jobs == true))
        return SessionProjectRow(
            projectId: projectID,
            title: summary?.title ?? membership?.projectTitle ?? words.untitled,
            status: summary?.status ?? membership?.projectStatus ?? .open, members: members,
            sessionCount: sessionCount ?? content.count, coordinator: coordinator, folderId: coordinator?.folderId,
            pinnedAt: coordinator?.pinnedAt,
            lastTurnAt: placed?.spokeAt ?? latest?.lastTurnAt ?? latest?.createdAt,
            createdAt: coordinator?.createdAt ?? latest?.createdAt ?? placed?.placedAt,
            listedAt: placed?.placedAt ?? members.map { $0.listedAt ?? $0.createdAt }
                .max { instant($0) < instant($1) } ?? nil,
            needsYou: needsYou, running: running,
            indicator: needsYou ? .needsYou : running ? .running : nil,
            coordinatorDown: coordinatorDown,
            line: selectedLine, target: target, taskCounts: summary?.taskCounts,
            runningCount: summary?.buckets.running ?? runningCount,
            started: summary?.started == true, pause: SessionProjectPause(summary), standing: summary?.standing)
    }

    static func instant(_ iso: String?) -> TimeInterval {
        iso.flatMap(RelativeTime.parse)?.timeIntervalSince1970 ?? -.infinity
    }

    private static func waitingInstant(_ session: Session) -> TimeInterval {
        let times = (session.ownerItems ?? []).map { instant($0.since) }.filter(\.isFinite)
        return times.min() ?? instant(session.lastTurnAt ?? session.createdAt)
    }
}

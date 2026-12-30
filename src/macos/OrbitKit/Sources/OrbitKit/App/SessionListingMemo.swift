import Foundation

/// Everything a session list's grouping (projects, folders, recency sections) is computed from —
/// the workspace list's and a folder page's alike. A list regroups only when one of these differs
/// from the pass before (`SessionListingMemo`), so a grouping must read nothing else: a fact left
/// out of here is one the list would go on drawing stale.
///
/// The arrays are the models' own, not copies narrowed for this list: an array that was not
/// reassigned compares by its storage in O(1), so an unchanged pass costs next to nothing.
public struct SessionListInputs: Equatable, Sendable {
    /// The workspace the list is for (its folders are picked out of `folders` by it).
    public var workspaceID: String
    /// The workspace's sessions for `view`, before the tag filter (`AgentsModel.agentSessions`).
    public var sessions: [Session]
    /// The list's loaded pages when it is read from `GET /sessions/listing` (`AgentsModel.pages`), which
    /// are then what it draws instead of `sessions`; nil for a list read flat.
    public var pages: [SessionListingPage]?
    /// Where the pages' projects are coordinated from, and what waits in them (`AgentsModel.placements`).
    public var placements: [ProjectPlacement]
    /// The tag filter chip's selection, nil for "All".
    public var tagFilter: String?
    /// The folder a folder page shows, nil for the workspace's own list.
    public var folderID: String?
    /// The account's Open sessions (`AppModel.sessions`).
    public var accountSessions: [Session]
    /// The same scope across every workspace (`AgentsModel.allSessions`).
    public var allSessions: [Session]
    /// The owner's whole folder library (`AppModel.sessionFolders`).
    public var folders: [SessionFolder]
    /// `ProjectsModel.sidebarProjects`.
    public var projects: [ProjectSummary]
    /// The live watches by session storage key (`WatchesModel.summaries`).
    public var watches: [String: WatchSessionSummary]
    public var view: SessionView
    public var groupByTag: Bool
    public var searching: Bool
    public var runnerOffline: Bool
    /// The account's Session recaps switch (`UserPreferences.showRecaps`): a row's line depends on it,
    /// so a list regrouped after a toggle draws the lines the switch now asks for.
    public var recaps: Bool
    /// The UI language the rows' lines are written in, so a list regroups when it is switched.
    public var language: UiLanguage
    /// The wall-clock minute: a project row's landing and waiting ages ("3m") and the recency
    /// buckets move with time alone, so a list left on screen regroups at most once a minute.
    public var minute: Int

    public init(workspaceID: String, sessions: [Session], pages: [SessionListingPage]? = nil,
                placements: [ProjectPlacement] = [], tagFilter: String? = nil, folderID: String? = nil,
                accountSessions: [Session], allSessions: [Session], folders: [SessionFolder],
                projects: [ProjectSummary], watches: [String: WatchSessionSummary], view: SessionView,
                groupByTag: Bool = false, searching: Bool, runnerOffline: Bool,
                recaps: Bool = true, language: UiLanguage = .en, now: Date = Date()) {
        self.workspaceID = workspaceID
        self.sessions = sessions
        self.pages = pages
        self.placements = placements
        self.tagFilter = tagFilter
        self.folderID = folderID
        self.accountSessions = accountSessions
        self.allSessions = allSessions
        self.folders = folders
        self.projects = projects
        self.watches = watches
        self.view = view
        self.groupByTag = groupByTag
        self.searching = searching
        self.runnerOffline = runnerOffline
        self.recaps = recaps
        self.language = language
        self.minute = Int((now.timeIntervalSince1970 / 60).rounded(.down))
    }

    /// The list's sessions narrowed to the tag filter chip, when one is active.
    public var shownSessions: [Session] {
        guard let tagFilter else { return sessions }
        return SessionFilter.withTag(sessions, tagID: tagFilter)
    }

    /// A tag filter or Group by Tag is a grouping of its own: no folders or projects beside it.
    public var byTag: Bool { tagFilter != nil || groupByTag }

    /// This workspace's folders, out of the owner's whole library.
    public var workspaceFolders: [SessionFolder] { folders.filter { $0.workspaceId == workspaceID } }

    /// One session's live watch, by either spelling of its id.
    public func watch(for sessionID: String) -> WatchSessionSummary? {
        watches[PublicID.storageKey(sessionID)]
    }
}

/// The last grouping a list drew and what it was computed from. A view's body runs far more often
/// than its inputs change (a row selected, a page popped back to, a focus request), and regrouping
/// a workspace's sessions costs milliseconds each time; this hands the previous answer back until
/// the inputs differ.
///
/// A plain class, deliberately not observable: it is written while the body runs, and an observed
/// write there would invalidate the very view reading it. The body still re-runs when an input
/// changes, because building the `SessionListInputs` reads every one of them from the models.
public final class SessionListingMemo<Value> {
    private var last: (inputs: SessionListInputs, value: Value)?
    /// The rows' lines, kept across regroupings: a session running in the list changes the inputs
    /// every few seconds, and only its own line has to be worked out again.
    public let lines = SessionLineCache()
    /// How many times `compute` has run — what the tests count.
    public private(set) var computations = 0

    public init() {}

    /// The grouping last handed out: what a covered list goes on drawing.
    public var held: Value? { last?.value }

    public func value(for inputs: SessionListInputs,
                      compute: (SessionListInputs, SessionLineCache) -> Value) -> Value {
        if let last, last.inputs == inputs { return last.value }
        let value = compute(inputs, lines)
        lines.endPass()
        computations += 1
        last = (inputs, value)
        return value
    }

    /// The same, for a list that can be covered: a page pushed over it on the phone's stack, or
    /// Settings' sheet, leaves it mounted with not a pixel of it on screen. While it is not
    /// `showing`, the grouping it holds comes back and `inputs` is never built. Building them is
    /// what reads the models, and a body that reads none is one that no session update invalidates,
    /// so a covered list stops regrouping and re-diffing. Once it shows again, the first pass reads
    /// the models and regroups once, if anything moved meanwhile. A list that has never grouped
    /// groups even while covered: it has nothing else to draw.
    public func value(for inputs: @autoclosure () -> SessionListInputs, showing: Bool,
                      compute: (SessionListInputs, SessionLineCache) -> Value) -> Value {
        if !showing, let held { return held }
        return value(for: inputs(), compute: compute)
    }
}

/// What a session list's body reads off the models besides its grouping (its scope, the tag
/// library, whether it is loading, its toolbar's status line …), held the way `SessionListingMemo`
/// holds the grouping. Any one model read left in a covered list's body keeps that body subscribed
/// to the model, so the body reads these through here and nothing else while it is covered.
///
/// A plain class, not observable, for the memo's reason: it is written while the body runs.
public final class SessionListReadings<Value> {
    /// The last reading, nil until the first.
    public private(set) var current: Value?
    /// How many times `read` has run, which the tests count.
    public private(set) var reads = 0

    public init() {}

    /// A fresh reading while the list is `showing`, and the one it holds while it is covered. A list
    /// that has never read reads even while covered.
    public func value(showing: Bool, read: () -> Value) -> Value {
        if !showing, let current { return current }
        let value = read()
        reads += 1
        current = value
        return value
    }
}

/// `SessionLine.make(for:live: true, watching:)` per session, worked out again only for a session
/// (or its watch, the account's recaps switch or the UI language) that changed since it was last asked
/// for. A line is a pure function of the four, and the regular expressions behind a preview are most of what a
/// regrouping costs.
public final class SessionLineCache {
    private var entries: [String: Entry] = [:]
    private var asked: Set<String> = []
    /// How many lines were actually made — what the tests count.
    public private(set) var made = 0

    private struct Entry {
        let session: Session
        let watching: WatchSessionSummary?
        let recaps: Bool
        let language: UiLanguage
        let line: SessionLine
    }

    public init() {}

    public func line(for session: Session, watching: WatchSessionSummary?, recaps: Bool = true,
                     l10n: OrbitL10n = OrbitL10n(.en)) -> SessionLine {
        asked.insert(session.id)
        if let entry = entries[session.id], entry.session == session, entry.watching == watching,
           entry.recaps == recaps, entry.language == l10n.language {
            return entry.line
        }
        let line = SessionLine.make(for: session, live: true, watching: watching, recaps: recaps, l10n: l10n)
        made += 1
        entries[session.id] = Entry(session: session, watching: watching, recaps: recaps, language: l10n.language, line: line)
        return line
    }

    /// Forgets the sessions this pass did not ask for, so the cache holds one list's rows and not
    /// every session it has ever drawn.
    public func endPass() {
        entries = entries.filter { asked.contains($0.key) }
        asked.removeAll(keepingCapacity: true)
    }
}

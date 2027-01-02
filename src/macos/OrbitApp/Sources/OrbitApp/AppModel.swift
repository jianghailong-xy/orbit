import AuthenticationServices
import Foundation
import Observation
import OrbitKit
import SwiftUI
import UserNotifications
#if os(macOS)
import AppKit
#elseif os(iOS)
import UIKit
#endif

/// What a console reports to the app's toast host. The session id isn't here: the registry knows
/// which console it handed this sink to and adds it (see `ConsoleRegistry.onToast`). `key` names the
/// operation ("merge", "commit") so its result takes its progress pill's place; the app scopes it to
/// the session. `ToastTone` lives in OrbitKit with the rest of the toast rules (`ToastFeed`).
struct ToastRequest: Equatable {
    let message: String
    var detail: String?
    var tone: ToastTone = .success
    var key: String?
    var inProgress = false
    var mergeConflict: ToastMergeConflict?
}

/// Per-session observable box used by `AppModel.session(id:)` so a view reading one session does
/// not subscribe to the whole `AppModel.sessions` array.
@MainActor
@Observable
private final class ObservedSessionCell {
    var session: Session?
    init(_ session: Session? = nil) { self.session = session }
}

/// Whether one session row is the highlighted one (`AppModel.isHighlightedRow`). A row reading this
/// redraws when its own highlight flips; reading `selectedAgentSessionID` redrew every row in the list
/// on each switch, and on every other change to the navigation stack.
@MainActor
@Observable
private final class RowHighlightCell {
    var on = false
}

/// Top-level app state: instance + auth + the Open session list. All UI-driving state lives
/// here; the heavy protocol logic stays in OrbitKit (APIClient, SessionGrouping, ServerURL).
@MainActor
@Observable
final class AppModel {
    // auth / instance
    var signedIn = false
    static let defaultInstance = "orbitd.io"
    var instanceField = AppModel.defaultInstance
    var email = ""
    var password = ""
    var errorText: String?
    var busy = false
    /// Continue with Google is under way: its sheet is up, or its ticket is being traded.
    var googleBusy = false
    /// Sign in with Apple is under way: Apple's answer is being sent to the server.
    var appleBusy = false
    /// What the login page's server offers besides a password (`GET /auth/methods`,
    /// docs/google-sign-in-design.md §6), read when the page appears and again when the server
    /// changes. Password only until the server answers, and for a server that can't say.
    private(set) var signInMethods = SignInMethods.passwordOnly
    /// The server `signInMethods` was asked of.
    @ObservationIgnored private var signInMethodsServer: URL?

    // data
    var user: User? {
        didSet {
            AccountReader.userID = user?.id
            refreshAvatar()
            if !adoptingCachedAccount || cachedUiLanguage == nil { rememberUiLanguage() }
        }
    }
    /// The account's profile photo, once fetched — drawn wherever the account's avatar is
    /// (`AccountAvatar`). Nil while the account has none, or before it has arrived; the name's first
    /// letter stands in.
    private(set) var avatarImage: PlatformImage?
    /// Whose photo, at which version, `avatarImage` is — so a new `user` refetches only on a change.
    /// Key of the profile photo currently loaded or being fetched (`<userId>|<avatarUpdatedAt>`),
    /// kept `@ObservationIgnored` so in-flight avatar fetches don't trigger view invalidations.
    @ObservationIgnored private var avatarImageKey: String?
    var sessions: [Session] = [] {
        didSet {
            if let single = pendingSingleRowReplacement {
                pendingSingleRowReplacement = nil
                if single.old.id != single.new.id {
                    sessionsByID.removeValue(forKey: single.old.id)
                    if let oldCell = observedSessionCells[single.old.id], oldCell.session != nil {
                        oldCell.session = nil
                    }
                }
                sessionsByID[single.new.id] = single.new
                if let cell = observedSessionCells[single.new.id], cell.session != single.new {
                    cell.session = single.new
                }
                if single.old.projectMembership != nil || single.new.projectMembership != nil {
                    let projectRows = sessions.filter { $0.projectMembership != nil }
                    if projectRows != openProjectSessions { openProjectSessions = projectRows }
                }
                return
            }
            var index: [String: Session] = Dictionary(minimumCapacity: sessions.count)
            for s in sessions { index[s.id] = s }
            sessionsByID = index
            for (id, cell) in observedSessionCells {
                let next = index[id]
                if cell.session != next { cell.session = next }
            }
            let projectRows = sessions.filter { $0.projectMembership != nil }
            if projectRows != openProjectSessions { openProjectSessions = projectRows }
        }
    }
    /// Hint set by `applySessionRow` around a single in-place replacement so `sessions.didSet`
    /// patches one index entry and one observation cell in O(1) instead of scanning all N rows.
    @ObservationIgnored private var pendingSingleRowReplacement: (old: Session, new: Session)? = nil
    /// O(1) lookup mirror of `sessions`, kept in sync by `didSet` so `session(id:)` never scans
    /// the whole account list repeatedly during a console or list render.
    @ObservationIgnored private var sessionsByID: [String: Session] = [:]
    /// Per-session `@Observable` cells backing `session(id:)`: subscribing to one cell instead of
    /// the whole `sessions` array keeps an open console, transcript, composer and worktree bar from
    /// invalidating whenever an unrelated session updates.
    @ObservationIgnored private var observedSessionCells: [String: ObservedSessionCell] = [:]
    /// Per-row highlight cells by session storage key, and the key now on (see `RowHighlightCell`).
    @ObservationIgnored private var rowHighlightCells: [String: RowHighlightCell] = [:]
    @ObservationIgnored private var highlightedRowKey: String?
    /// Project-affiliated rows from `sessions` only, so workspace lists that need cross-workspace
    /// project coordinators / member summaries do not invalidate when an unrelated non-project
    /// session updates in another workspace.
    private(set) var openProjectSessions: [Session] = []
    /// The owner's session-tag library — the 7 seeded system tags plus any custom ones, fetched from
    /// `GET /session-tags`. Drives the tag picker sheet and the list's tag filter/group chips; empty
    /// on an older server without the endpoint. See `loadSessionTags` / `setSessionTags`.
    var sessionTags: [SessionTag] = []
    /// The owner's session folders, every workspace's (`GET /session-folders`, by name) — the list's
    /// folder rows, and on iOS the Move panel, which lists the ones in the session's own workspace.
    /// See `loadSessionFolders`.
    var sessionFolders: [SessionFolder] = []
    /// Whether the session list is drawing folder rows right now — its scope, tag filter, Group by
    /// Tag and search wrapped up in `SessionFolderGrouping.listShowsFolders`, written back by the
    /// list as they change (`AgentPanes`). A route that opens a filed session puts the list on that
    /// folder's page only where the list would have drawn the folder's row. The default is the list
    /// a cold launch draws, before any pane has said otherwise.
    var sessionListShowsFolders = true
    /// The folders open in place on each workspace's list on this Mac, by workspace, remembered as the
    /// web remembers them per device. The phone's rows don't open in place, so there it stays empty.
    private(set) var openFolderIDs = UserDefaults.standard.dictionary(forKey: AppModel.openFoldersKey) as? [String: [String]] ?? [:]
    private static let openFoldersKey = "orbit.sessionFolders.open"

    func folderIsOpenInPlace(_ folderID: String, in workspaceID: String) -> Bool {
        openFolderIDs[workspaceID]?.contains(folderID) == true
    }

    func setFolderOpenInPlace(_ folderID: String, in workspaceID: String, open: Bool) {
        guard folderIsOpenInPlace(folderID, in: workspaceID) != open else { return }
        var ids = (openFolderIDs[workspaceID] ?? []).filter { $0 != folderID }
        if open { ids.append(folderID) }
        openFolderIDs[workspaceID] = ids.isEmpty ? nil : ids
        UserDefaults.standard.set(openFolderIDs, forKey: Self.openFoldersKey)
    }

    /// Whether the workspace's list shows `session` under its folder's row, open in place: the list then
    /// stays, as on the web (`conversationListPage`). Open's list holds every row of the folder;
    /// Completed's and All's only the ones read so far.
    private func listShowsInOpenFolder(_ session: Session) -> Bool {
        guard let folderID = session.folderId, let workspaceID = session.agent?.id ?? session.agentId,
              folderIsOpenInPlace(folderID, in: workspaceID) else { return false }
        let view = sessionListView(for: workspaceID)
        if view == .open, accounts.sessionScope == .mine { return session.effectiveLifecycleState == .open }
        let scope = SessionListScope(agentID: workspaceID, view: view, folderID: folderID, whose: accounts.sessionScope)
        return agents?.pages(scope)?.holdsEntry(session.id) == true
    }

    /// The session whose folder page an open from outside its list has already shown, so leaving
    /// the folder afterwards is not undone by a later refresh of the same open — the web's
    /// `folderShownForRef`. Cleared when another session is opened.
    private var folderShownForSessionID: String?
    // Top-level nav: which AppShell section is showing, and every section's navigation stack. The
    // app lands on the Agents section (the first agent's session list); the agent is selected once
    // the list loads — see `loadAgentsThenLand`.
    //
    // `nav` is the ONE copy of the navigation state. The compact shell binds its
    // `NavigationStack(path:)` to the current section's stack, the three-column shells bind their
    // `List(selection:)` to a projection of it, and every fact either of them needs — the
    // highlighted row, what fills the detail pane, which session streams, whether the section is at
    // its root, where the left screen edge goes — is a read of that stack (see OrbitKit
    // `NavState`). Nothing below keeps a second copy of any of them.
    var nav = NavState() {
        // Flips the two row cells in the same transaction as the stack change, so a row's highlight
        // never trails the selection by a frame.
        didSet {
            #if os(macOS)
            let oldSession = oldValue.section == .agents ? oldValue.focusedConsoleSessionID : nil
            let newSession = nav.section == .agents ? nav.focusedConsoleSessionID : nil
            if macSessionSettingsOpen,
               oldSession.map(PublicID.storageKey) != newSession.map(PublicID.storageKey) {
                closeMacSessionSettings()
            }
            #endif
            leaveTeamPages(from: oldValue)
            let screen = UsageAnalytics.screenName(nav)
            if screen != UsageAnalytics.screenName(oldValue) { UsageAnalytics.screen(screen) }
            let key = nav.highlightedSessionID.map(PublicID.storageKey)
            guard key != highlightedRowKey else { return }
            if let old = highlightedRowKey { rowHighlightCells[old]?.on = false }
            highlightedRowKey = key
            if let key { rowHighlightCells[key]?.on = true }
        }
    }
    var selectedSection: AppSection {
        get { nav.section }
        set {
            // Coming into the Wiki from another section, it opens the space bound to the workspace the
            // reader was in (wiki design §12.3.4) — read off the stack being left, before the switch.
            if newValue == .wiki && nav.section != .wiki { wiki?.open(fromWorkspace: workspaceInView) }
            nav.section = newValue
            // Switching sections tears down the other sections' *views* (the compact shell renders
            // one at a time), but not their navigation: each section keeps its own stack, so coming
            // back lands where you left instead of at the root. Nothing is dropped here — this
            // setter writes which section is showing and nothing else, and no push has to be
            // registered with it by hand.
            tasks?.setSectionActive(newValue == .tasks)   // the data layer's poll, not navigation
            // The detail store names the task page on top of the stack on screen, and a switch
            // changes which stack that is: a task page a console opened over itself (its card's
            // rows), or the Tasks stack's own. Without this, coming back to a Tasks page left while
            // a console's task page held the slot is that page refused its load — a spinner.
            syncTaskDetailStore()
        }
    }
    /// Latches the one-shot default-landing resolution so it runs only after the first successful
    /// agent-list load, and never overrides a later user/deep-link choice.
    private var didResolveDefaultLanding = false
    /// The workspace a cold launch landed on from its snapshot (`adoptLaunchSnapshot`) before the
    /// workspace fetch answered. While it is still the one selected nobody has chosen anything, so
    /// `resolveDefaultLanding` decides afresh once the fetch succeeds.
    private var provisionalLandingAgentID: String?
    /// The newest Open session macOS provisionally opened from its launch snapshot before the
    /// workspace fetch answered. Cleared once `resolveDefaultLanding` latches.
    private var provisionalLandingSessionID: String?
    /// Whether the launch landing is still to come — the workspace pane then keeps its spinner rather
    /// than asking for a pick the landing is about to make (`AgentContentColumn`).
    var launchLandingPending: Bool { !didResolveDefaultLanding }
    /// Whether Settings is up as a sheet (iOS) — a read of the navigation state like every other
    /// fact about what is on screen. On iOS Settings is presented over the section you are in rather
    /// than switched to: the drawer's gear and the iPad sidebar's row both set this, so closing it
    /// lands back on the very page it covered. Opening it starts from Settings' own list
    /// (`NavState.openSettings`).
    var settingsPresented: Bool {
        get { nav.settingsPresented }
        set {
            #if os(iOS)
            // Whatever goes to a page takes Settings' sheet down by this, and the assistant's covers the page too.
            closeAssistant()
            #endif
            if newValue { nav.openSettings() } else { nav.settingsPresented = false }
        }
    }
    /// The task shown over the page on a wide shell — a task link pressed in a conversation, a wiki
    /// footnote or a watch card (owner decision 2026-11-12). It is not a frame of any section's
    /// stack: the page under it keeps its section, its stack and its scroll, and closing the task
    /// is clearing this. Nil on a phone, which pushes the task over the console instead.
    var taskOverPageID: String?
    /// The section the task over the page was opened on. The shell's section-switch close reads it, so a
    /// panel opened together with its own section (a task's address rehomed to its project's page,
    /// owner ruling 2026-12-04 J) stays up while one left behind by a switch goes down.
    private(set) var taskOverPageSection: AppSection?
    #if os(macOS)
    /// A workspace's Environment variables or Instructions drawer, open over the window as the web's are (Settings ›
    /// workspace; `WorkspaceDrawerHost`). Nil when none is open.
    var workspaceDrawer: WorkspaceDrawer?
    /// The file currently open in the Mac's right-hand preview column beside a conversation
    /// (mirrors web `lib/htmlFilePanel.ts` / `WorkspaceView.tsx`). Takes priority in the right
    /// column slot over a docked task or project sessions column.
    var macFilePreview: FilePreviewRequest?
    /// Whether the right-hand file preview panel is expanded over the conversation pane.
    var macFilePreviewExpanded = false
    #endif
    /// The Settings row an `orbit-settings:` link asked to be shown: its page scrolls to it and flashes it, then
    /// clears this (`SettingsAnchorScroll`).
    var settingsAnchor: String?
    /// The task whose detail fills the pane — and, in the three-column shell, the row drawn as
    /// selected. Kept under its old name so its readers (the pane, the deep-link route, the
    /// delete/404 guards, the scope switch) needed no change, with the difference that it is read
    /// off the Tasks stack: the pushed page *is* the selection, so a task deleted under the viewer
    /// takes its own page with it instead of leaving a spinner under a non-nil selection.
    /// Writable because that is what the three-column shells' `List(selection:)` writes.
    var selectedTaskID: String? {
        get { nav.taskDetailOnTop }
        set {
            // Selecting in a three-column shell replaces the page the detail pane shows; clearing
            // pops the task page that is there — never the directory beneath it.
            if let id = newValue {
                #if os(macOS)
                closeMacAssistant()
                #endif
                nav.replaceTop(with: .taskDetail(taskID: id))
            } else if case .taskDetail = nav.path.last {
                nav.pop()
            }
            syncTaskDetailStore()
        }
    }
    /// The Tasks stack, as the compact shell binds it.
    ///
    /// A row's own `NavigationLink` and the back button move this stack *inside* SwiftUI, so those
    /// pushes and pops arrive here rather than through ``selectedTaskID`` — and the detail store
    /// follows them in the same write. A turn later would be too late: the pushed page reads the
    /// store the moment it appears (`TasksModel.loadDetail` refuses a task that isn't the selected
    /// one), so a late sync is a detail page stuck on its spinner.
    var taskStack: [NavNode] {
        get { nav.path }
        set {
            nav.path = newValue
            syncTaskDetailStore()
        }
    }
    #if os(iOS)
    /// The Drive stack, as the iPad's content column binds it. Pinned to Drive rather than read
    /// through `nav.path` (the stack of whichever section is showing): the split view's column
    /// keeps the Drive `NavigationStack` alive for a moment after a switch, and bound to `nav.path`
    /// it then picked up the workspace's `.console` frame — a blank page with a back button in the
    /// session column — and wrote its own pops back into the workspace's stack.
    var driveStack: [NavNode] {
        get { nav.stacks[.drive] ?? [] }
        set { nav.stacks[.drive] = newValue.isEmpty ? nil : newValue }
    }
    #endif
    /// Follow the stack's task page into the model that serves it. The store is a single slot —
    /// what a background refresh re-reads, and whose 404 is how a task deleted under the viewer
    /// closes — so it has to name the page on screen and nothing else.
    private func syncTaskDetailStore() {
        tasks?.setSelectedDetailID(selectedTaskID)
    }
    /// The runner whose record fills the Runners pane — the row the three-column list draws as
    /// selected, and the page the compact stack pushes. A read of the section's stack, kept under
    /// its old name so its readers needed no change.
    var selectedRunnerID: String? {
        get { nav.selectedRunnerID }
        set {
            // Selecting in a three-column shell replaces the page the detail pane shows; clearing
            // pops the record that is there. Either way the record's own pages (an engine's, its
            // name's) come off first, so a route still lands one page deep.
            nav.popRunnerPages()
            if let id = newValue {
                nav.replaceTop(with: .runnerDetail(runnerID: id))
            } else if case .runnerDetail = nav.path.last {
                nav.pop()
            }
        }
    }
    /// The project whose page fills the Projects pane — the row the three-column list draws as
    /// selected, and the page the compact stack pushes. A read of the section's stack.
    var selectedProjectID: String? {
        get { nav.selectedProjectID }
        set {
            // The list's selection is a project. With one of its tasks open over it, selecting that
            // same project again is no change; selecting another, or clearing it, takes the task
            // page with it — a task shows over its own project's page and nowhere else.
            if nav.projectBeneathTask != nil {
                guard newValue.map(PublicID.storageKey) != nav.selectedProjectID.map(PublicID.storageKey)
                else { return }
                nav.pop()
            }
            if let id = newValue {
                nav.replaceTop(with: .projectDetail(projectID: id))
            } else if case .projectDetail = nav.path.last {
                nav.pop()
            }
        }
    }
    /// The wiki entry whose page fills the Wiki pane — the row the three-column shells select, and the
    /// page the compact stack pushes. A read of the section's stack.
    var selectedWikiEntryID: String? {
        get { nav.selectedWikiEntryID }
        set {
            if let id = newValue {
                nav.replaceTop(with: .wikiEntry(entryID: id))
            } else if case .wikiEntry = nav.path.last {
                nav.pop()
            }
        }
    }
    /// iOS: the scheduled row's page (a run's session, or the schedule's Not started column) —
    /// pushed on a phone's Scheduled stack and drawn in a regular iPad's detail column. A read of
    /// the section's stack, so a pushed session leaves the leading edge to the system back-swipe
    /// instead of opening the drawer.
    var selectedScheduleColumn: ScheduleColumnAddress? {
        get { nav.scheduleColumnOnTop }
        set {
            if let address = newValue {
                nav.replaceTop(with: .scheduleColumn(address))
            } else if case .scheduleColumn = nav.path.last {
                nav.pop()
            }
        }
    }
    /// The session Scheduled's column draws (a run's, or the schedule's change conversation): read
    /// from the Scheduled stack on iOS and from `ScheduledModel`'s inspector selection on macOS.
    var scheduledColumnSessionID: String? {
        #if os(iOS)
        return scheduled?.columnSessionID(for: selectedScheduleColumn)
        #else
        return scheduled?.columnSessionID
        #endif
    }
    /// Written through to `lastAgentKey` on every non-nil set so the launch default can restore your
    /// last agent (see `loadAgentsThenLand`); a nil (navigation reset) must not erase the memory.
    var selectedAgentID: String? {
        didSet {
            if let id = selectedAgentID { UserDefaults.standard.set(id, forKey: lastAgentKey) }
            // The share sheet starts New session in the workspace last opened. Only over a loaded
            // list: an earlier write would replace the extension's sessions with none.
            if selectedAgentID != nil, selectedAgentID != oldValue, openListLoaded { writeShareSnapshot() }
        }
    }
    /// The agent session whose console fills the detail pane — the row drawn as selected, the
    /// console pushed on the Agents stack, and the session that streams, all in one read. Kept under
    /// its old name so its readers (the needs-you banner's exclusion, ⌘D's target, the cold-route
    /// stale guard) needed no change, with the difference that it can no longer disagree with what is
    /// on screen. Writable because that is what the three-column shells' `List(selection:)` writes.
    var selectedAgentSessionID: String? {
        get { nav.focusedConsoleSessionID }
        set {
            // Selecting in a three-column shell replaces the page the detail pane shows — or, with a
            // folder's page showing, is pushed over it, so the folder stays the list's page beside
            // the console (`NavState.selectConsole`); clearing pops the console that is there —
            // never a draft or a deeper frame.
            if let id = newValue {
                focusConsoleOnOwnerItem(id)
                nav.selectConsole(.console(sessionID: id, origin: .list))
                syncProjectColumn(for: id)
            } else if case .console = nav.path.last {
                nav.pop()
            }
        }
    }
    /// The Mac's New project opened the draft on screen to create a project, so the draft says so (the web's
    /// `?intent=project`). One-shot: the draft clears it on send, on dismiss and when it is left. Only the Mac sets it.
    var projectDraftIntent = false
    /// Start a new coordinator opened the draft on screen as this project's next coordinator (the web's
    /// `?intent=coordinator`, board coordinator-replace-model ⑦): its Send replaces the coordinator on what the
    /// draft picked, with the draft as the first instruction. Cleared on send, on ✕ and when the draft is left.
    var coordinatorDraftIntent: CoordinatorDraftIntent?
    /// Fix with an agent's message (docs/mocks/provider-connect-fix-with-agent ④): held until a New Session
    /// takes it — into an empty draft, once — or, over a draft already typed, until it is used or dismissed.
    var keyFixHandoff: KeyFixHandoff?
    /// True while a new-session draft is showing on the Agents stack: the three-column detail pane
    /// renders it inline, the compact shell pushes it (`NewSessionView` either way). A read of the
    /// stack like every other fact here — the draft is a frame, not a flag beside one. Cleared once a
    /// session is selected, created, or the agent changes.
    var composingAgentSession: Bool {
        if case .compose = nav.path.last { return true }
        return false
    }
    /// The folder the draft on screen was opened from — a folder page's ✎ — whose sessions it
    /// files the one it creates in (`POST /sessions` with a `folderId`, design §3.3). Nil for a
    /// draft opened from a list. Read off the same frame as ``composingAgentSession``.
    var composingFolderID: String? {
        if case .compose(_, let folderID) = nav.path.last { return folderID }
        return nil
    }
    var menuSummary: MenuBarSummary = .empty
    /// Menu-bar badge count tracked separately from `menuSummary` so `MenuBarExtra`'s label only
    /// invalidates when the badge string changes, not on every `menuSummary.items` update.
    var menuBarBadge: String? = nil
    /// Bumped to ask the visible session list (Open or an agent's scoped list) to
    /// take keyboard focus so ↑/↓ resume switching sessions. The composer raises this on Escape,
    /// handing arrow-key control back to the list without the user having to click it first.
    var sessionListFocusRequest = 0
    func focusSessionList() { sessionListFocusRequest &+= 1 }

    /// Exact records fetched to resolve cold deep links / global-search hits. Those routes can point
    /// at Completed or Trash, which are absent from the cross-agent Open list. Keeping the response
    /// lets the header, composer and lifecycle/capability guards share the same authoritative context.
    private var sessionDetails = SessionDetailCache()
    /// Per-session `session.updated` counter so open per-session views (such as Session settings)
    /// can re-read endpoints like `move-targets` that are not in the slim summary.
    private var sessionUpdateRevisions: [String: Int] = [:]

    func sessionUpdateRevision(for id: String) -> Int { sessionUpdateRevisions[id] ?? 0 }

    private func noteSessionUpdated(_ id: String) {
        sessionUpdateRevisions[id] = (sessionUpdateRevisions[id] ?? 0) &+ 1
    }

    /// The cached `Session` for an open console. Fresh list snapshots win; a cold-routed detail is
    /// the fallback when the record lives outside the currently loaded Open / agent list scopes.
    func session(id: String) -> Session? {
        // Subscribe only to this session's cell, not the entire `sessions` array, so an unrelated
        // session updating in another workspace (or another row in this one) never invalidates the
        // open console, transcript, composer, or worktree bar.
        if let hit = observedSessionCell(for: id).session { return hit }
        return sessionDetails.resolve(id, preferring: agents?.agentSessions ?? [])
    }

    /// The work a conversation goes by, which says who sees it and who its cards answer to. Nil in a personal account.
    func work(of sessionID: String) -> WorkRef? { session(id: sessionID).flatMap(WorkRef.init) }

    /// The same for a project, as its list row says it.
    func projectWork(_ id: String) -> WorkRef? {
        let key = PublicID.storageKey(id)
        guard let row = ((projects?.projects ?? []) + (projects?.teamProjects ?? [])).first(where: { PublicID.storageKey($0.id) == key }),
              let standing = row.standing else { return nil }
        return WorkRef(kind: .project, id: row.id, title: row.title, standing: standing)
    }

    /// Change who sees a piece of work, or who is in charge of it, and read again what says so. Answers why not, or nil.
    func changeWork(_ change: (AccountsModel) async -> String?) async -> String? {
        if let failure = await change(accounts) { return failure }
        if let id = focusedConsoleSessionID {
            if let api, let read = try? await api.session(id), self.api === api { sessionDetails.store(read) }
            await consoleRegistry?.existing(id)?.rereadCards()
        }
        await reloadSessionLists()
        await tasks?.refresh()
        // Over another page the task on screen is not the Tasks section's to refresh.
        if let tasks, !tasks.sectionActive, let id = tasks.selectedDetailID { _ = await tasks.loadDetail(id) }
        await projects?.load()
        await scheduled?.load()
        await ownerRequests?.load()
        return nil
    }

    /// Whether the row of the session with this storage key is the highlighted one, observing that
    /// row's cell alone: switching sessions redraws the row losing the highlight and the row gaining
    /// it, not every row in the list.
    func isHighlightedRow(storageKey: String) -> Bool {
        if let cell = rowHighlightCells[storageKey] { return cell.on }
        let cell = RowHighlightCell()
        cell.on = storageKey == highlightedRowKey
        rowHighlightCells[storageKey] = cell
        return cell.on
    }

    private func observedSessionCell(for id: String) -> ObservedSessionCell {
        if let existing = observedSessionCells[id] { return existing }
        let cell = ObservedSessionCell(sessionsByID[id])
        observedSessionCells[id] = cell
        return cell
    }

    /// The Open sessions blocked on an approval, and agentID → how many of them each agent holds —
    /// what the "needs you" banner and the drawer's per-agent badge read. Derived ONCE per applied
    /// snapshot (see `applySessionSnapshot`) rather than on every read: the drawer stays mounted behind
    /// the content card and re-reads its rows on every body pass, so a computed property would
    /// re-scan the whole Open list once per row per pass. `needsYouSessions` holds whole records (not
    /// ids) because the banner needs the target's agent name and id to navigate; it is the handful of
    /// blocked rows, not the list.
    private(set) var needsYouSessions: [Session] = [] { didSet { noticeNewlyWaiting() } }
    private(set) var agentNeedsYou: [String: Int] = [:]
    /// The notices of conversations that have just started waiting on the reader (iOS; the owner,
    /// 2026-11-15, docs/mocks/needs-you-capsule/12-once): one per wait, shown once by the toast host,
    /// gone on their own after `needsYouToastSeconds`. At most `needsYouToastLimit` at once; the ones
    /// past it are counted in `needsYouToastsMore`.
    private(set) var needsYouToasts: [NeedsYouToast] = []
    private(set) var needsYouToastsMore = 0
    static let needsYouToastLimit = 3
    static let needsYouToastSeconds: TimeInterval = 6
    /// The waits already looked at (`NeedsYouLogic.waitKey`), so each is noticed once. Nil until the
    /// next look takes them as they stand — at launch, and on coming back to the foreground: what was
    /// already waiting then is the lists' to show, not news.
    private var needsYouSeen: Set<String>?
    /// The conversations already announced, by id, oldest first (iOS): each is noticed the first
    /// time it waits on the reader and never again (the owner, 2026-12-03), across launches. Kept to
    /// the last `needsYouAnnouncedLimit`.
    private var needsYouAnnounced: [String] =
        UserDefaults.standard.stringArray(forKey: AppModel.needsYouAnnouncedKey) ?? []
    static let needsYouAnnouncedKey = "orbit.needsYouAnnounced"
    static let needsYouAnnouncedLimit = 500
    /// The machine code an `/enroll?code=…` link of this deployment carried, while the approve sheet for it
    /// is up (`enrollSheet`): the app approves the machine itself instead of sending the owner to the
    /// browser's /enroll page. Nil when no such sheet is showing.
    var enrollCode: String?
    /// Workspace ids with at least one Session that draws the shared running spinner. Cached beside
    /// `agentNeedsYou` so the drawer, the iPad sidebar and the Mac sidebar never rescan Open once per row/render.
    private(set) var runningWorkspaceIDs: Set<String> = []
    /// Whether a workspace's row runs: a session of it does, or a project listed in it is landing.
    func workspaceIsRunning(_ id: String) -> Bool {
        runningWorkspaceIDs.contains(id)
            || WorkspaceActivityLogic.landingWorkspaceKeys(projects?.sidebarProjects ?? []).contains(PublicID.storageKey(id))
    }
    /// Workspace ids with a session Keep Free holds for low disk: the row's amber folder badge.
    private(set) var diskHeldWorkspaceIDs: Set<String> = []
    /// How many of each workspace's sessions a full runner holds: the row's waiting clock while nothing
    /// there runs, and the list header's `N waiting` chip (board docs/mocks/queue-on-folder-and-workspace).
    private(set) var capacityHeldByWorkspace: [String: Int] = [:]
    /// Each project's coordinator conversation as the Open list shows it, by project — what the
    /// drawer's project rows read beside their fetched summaries (`ProjectCoordinatorPulse`).
    private(set) var projectCoordinators: [String: ProjectCoordinatorPulse] = [:]

    let tokenStore: TokenStore
    let notifications = NotificationManager()
    private(set) var baseURL: URL?
    private(set) var api: APIClient?
    /// The cards for the Orbit links the open conversations are showing — read through one store for
    /// the whole app, so two conversations showing the same object ask for it once. Built where the
    /// API client is (see `configure`), and nil before that or after a sign-out.
    private(set) var linkCards: OrbitLinkCards?
    /// Invalidates async detail reads when logout or an instance switch replaces their scope.
    private var apiGeneration = 0
    private var pollTask: Task<Void, Never>?
    /// What the poll reads when (`startPolling`); nil until it starts.
    @ObservationIgnored private var appPoll: AppPoll?
    /// The poll's sleep, cancelled to wake it early (`setAppVisible`).
    @ObservationIgnored private var pollSleeper: Task<Void, Never>?
    /// Whether the app can be seen (docs/list-freshness-design.md §4 R3). While it cannot — on macOS
    /// hidden, minimized, covered by other windows or with its windows closed — no timed read is
    /// made: neither the app's tick nor any page's poll (`ViewPoll`). Nor does an event read: it
    /// updates what is held in memory — the rows its payload carries, the menu-bar badge, the
    /// notifications they post — and what it would have read is owed, once per list, until the app
    /// is shown (`VisibilityGate.read`; the Open list's as a hint to `AppPoll`). See `setAppVisible`.
    @ObservationIgnored private(set) var appVisible = true
    /// Observable twin of `appVisible` for macOS `liveRowCues` so 30Hz row spinners pause while the
    /// window is hidden, minimized, or occluded.
    private(set) var windowVisible = true
    /// Open-list reads in a row that failed (offline): what every page poll backs off by (§4 R2).
    var pollFailures: Int { appPoll?.failures ?? 0 }
    /// Bumped when a control event may have moved what a page polls for (§4 R6): a page re-reads on
    /// its own hint, a burst merged into one read (`ViewPoll`). A reconnect bumps both — that is how
    /// the pages on screen catch up after a gap (R4).
    /// `lifecycleHints`: a row joined or moved within Completed / Trash.
    @ObservationIgnored private(set) var lifecycleHints = 0
    /// `projectHints`: a task, a project, an owner item or a member moved — project pages, Landings.
    @ObservationIgnored private(set) var projectHints = 0
    #if os(macOS)
    /// AppKit's window notifications behind `appVisible` (`observeWindowVisibility`).
    @ObservationIgnored private var windowObservers: [NSObjectProtocol] = []
    #endif
    /// The poll's floors also keep the Workspace navigation's Runner state fresh, but Runner
    /// heartbeats do not need that cadence. This gate yields an approximately 16s refresh on the
    /// existing tick (15s minimum) without starting another long-lived task. On both platforms: a
    /// machine's Set up row comes and goes with it (`AgentsModel.machinesToSetUp`).
    private var runnerSnapshotRefreshNotBefore = Date.distantPast
    private static let runnerSnapshotRefreshInterval: TimeInterval = 15
    private var lastSnapshot: [Session]?
    /// True from a cold launch's restore (`adoptLaunchSnapshot`) until the first fetched Open
    /// snapshot lands. The list in hand until then is the previous run's, or built on it by an
    /// in-place update, and a diff against it would announce everything that changed while the app
    /// was gone — so it never becomes `lastSnapshot`, and that first fetch only primes.
    private var openListFromLaunchSnapshot = false
    /// Whether a server-answered Open list has landed since the last sign-out — the race guard for
    /// the launch restore, which reads its file off the main thread and must never put the previous
    /// run's rows over this run's fetch. Distinct from `openListFromLaunchSnapshot`, which says what
    /// the list in hand IS: this one is latched, so a list that later turns out to be a snapshot's
    /// cannot un-answer it.
    private var openListAnswered = false
    /// Share to Orbit (ShareHandoff.swift): the entry a tap or an app open asked for, held until
    /// signed in with a loaded list; and the snapshot last written, so an unchanged list writes nothing.
    @ObservationIgnored var pendingShareClaim: PendingShareClaim?
    @ObservationIgnored var lastShareSnapshot: RecentSessionsSnapshot?
    @ObservationIgnored var shareSnapshotTask: Task<Void, Never>?
    /// Sessions known to be leaving Open because somebody FILED them (completed / trashed), rather
    /// than because a run finished. Filing drops the row from Open, which the snapshot diff would
    /// otherwise read as the run finishing and announce with a "Session finished" banner — reporting
    /// the user's own action back to them, and on this device landing on top of the action's own
    /// toast so one tap arrived twice. Two ways in:
    ///   • a row action here, marked BEFORE the request since the filing's own control event can
    ///     bring a snapshot in while it is still in flight (purge needs no entry — it only acts on
    ///     trashed rows, which the Open snapshot never held);
    ///   • a `session.ended` event whose reason isn't `task_done` (see `apply`), which is how a
    ///     completion on web or another client stays quiet here.
    /// Entries are released in `applySessionSnapshot` the moment a snapshot without the row lands:
    /// from then on the row isn't in `lastSnapshot` either, so no later diff can announce it.
    private var filedSessions: Set<String> = []
    private var finishedDepartures: Set<String> = []
    /// Sessions being moved to Trash, or completed, from this device. Delete and Complete take the
    /// row out of every loaded list on the tap (`hideTrashedSession`), and these stay out of every
    /// list written until the move has settled — a read that left before the server had the move would put the row back for a beat,
    /// and so would the re-read the delete before it started, when rows are deleted one after
    /// another. Released (`revealTrashedSession`) once the lists have been read again behind the
    /// move, at once if the server refuses it, and by an Undo that brings the row back.
    private var trashingSessions: Set<String> = []
    /// The last badge string written to the OS (dock tile / app icon). Both writes cross a process
    /// boundary, so an unchanged snapshot skips them — `didWriteBadge` keeps the FIRST snapshot after
    /// launch, sign-in, or returning to the foreground (`invalidateOSBadge`) writing even when it
    /// matches the previous value, since an APNs push while backgrounded can move the OS icon badge
    /// behind `lastBadge`. See docs/cross-platform-badge-sync.md.
    private var lastBadge: String?
    private var didWriteBadge = false
    /// iOS: the "needs you" id set the delivered-notification reconcile last ran for. nil until the
    /// first snapshot, so it always runs once; after that only a genuine change pays the round-trip.
    private var lastNeedsYou: Set<String>?
    #if os(iOS)
    /// In-flight `GET /account/approvals` check backing a team account's delivered-notification reconcile.
    private var reconcileApprovalsTask: Task<Void, Never>?
    #endif
    /// The always-on control-plane stream (GET /api/events) and whether it's currently live.
    /// While live it owns list *latency*: a status / approval event updates its row in place the
    /// moment it lands (see `apply`), and the events it can't apply that way trigger a coalesced
    /// snapshot refresh. It does NOT own list *completeness* — the slim event payload carries no
    /// preview line, tag, pin or background count — so the poll reads the list on the stream's
    /// `sessions.list_changed` hint and once a minute behind it, and on its own ramp while the
    /// stream is down (reconnect backoff, an older server without the endpoint). See
    /// `runControlPlane` / `startPolling`.
    private var controlTask: Task<Void, Never>?
    private(set) var controlPlaneLive = false
    private var controlRefreshPending = false
    private var controlRefreshTask: Task<Void, Never>?
    /// The earliest moment a loaded row's review is due, and the re-read scheduled for a second after
    /// it (`scheduleReviewDueRefresh`).
    private var reviewDueAt: Date?
    private var reviewDueTask: Task<Void, Never>?
    private var controlRefreshGeneration = 0
    /// Dedup exact refreshes when a control nudge and the fallback poll land together.
    private var sessionDetailRefreshes: Set<String> = []
    /// Owner-library refreshes share one drain. Task events enqueue their exact ids; reconnects and
    /// coarse invalidations enqueue a full target. Keeping the drain alive across the awaited read
    /// is the single-flight boundary: events received meanwhile become one trailing pass instead
    /// of starting another expensive list query in parallel.
    private var libraryRefreshQueue = CoalescedRefreshQueue<LibraryTarget, String>()
    private var libraryRefreshTask: Task<Void, Never>?
    private var libraryRefreshGeneration = 0
    /// `loadSessions`'s single flight: the fetch on the wire, whether a call is waiting for one more,
    /// and how the last one went. The generation retires a flight across an instance switch.
    private var sessionsLoadTask: Task<Void, Never>?
    private var sessionsLoadPending = false
    private var sessionsLoadSucceeded = false
    private var sessionsLoadGeneration = 0
    /// Whether the Open list on screen is known to be the server's since a cold launch or a return
    /// from the background, and what the line under the iPhone list's workspace name says about it
    /// (`OpenListFreshness`; docs/mocks/ios-launch-updating). `openListStatus` is what is drawn; the
    /// task redraws it when the clock alone moves it.
    @ObservationIgnored private var openListFreshness = OpenListFreshness()
    private(set) var openListStatus: OpenListFreshness.Status?
    @ObservationIgnored private var openListStatusTask: Task<Void, Never>?
    /// How a poll reads the Open list: the delta against the last list fetched where the server has
    /// it, else the tagged full read that comes back as an empty 304 when nothing changed. Told
    /// whenever `sessions` is written any other way (an event folded in), so an "unchanged" answer
    /// only ever vouches for the list it describes. One per instance and sign-in.
    private var openListReader: OpenListReader?
    /// Whether `sessions` is the list the reader last handed out, apart from the rows in
    /// `eventWrittenRows` that `applySessionRow` has changed in place since — what lets a poll that
    /// only changed rows in place be applied one row at a time (`fetchOpenSessions`). Any other
    /// write goes through `applySessionSnapshot`, which clears it.
    private var openListIsReaderBase = false
    private var eventWrittenRows: Set<String> = []

    private static let instanceKey = "orbit.instance"
    /// Whether the last instance was signed in, so a warm launch can skip blocking `init()` on
    /// synchronous Keychain IPC (`SecItemCopyMatching`) and verify/warm the token off-main instead.
    private static let signedInKey = "orbit.wasSignedIn"
    /// The email of the last successful sign-in, prefilled on the login page.
    private static let emailKey = "orbit.email"
    /// Remembers the last agent you selected so a cold launch lands there instead of always the
    /// first agent in the list. Read in `loadAgentsThenLand`, written by `selectedAgentID`'s didSet.
    private static let lastAgentKey = "orbit.lastAgent"
    /// Each team has its own workspaces, so its own last one.
    private var lastAgentKey: String {
        api?.account.map { "\(Self.lastAgentKey).\(PublicID.storageKey($0))" } ?? Self.lastAgentKey
    }

#if DEBUG
    /// Test-only: a screenshot gallery's Drive model.
    func seedDriveForTesting(_ model: DriveModel) { drive = model }

    func seedSessionCompletionForTesting(api: APIClient) {
        self.api = api
        openListReader = OpenListReader(api: api)
        ownerRequests = OwnerRequestsModel(api: api)
    }

    /// Test-only: wire an isolated transport and on-disk snapshot store so `OrbitAppTests` can
    /// exercise `persistLaunchSnapshot`, `willTerminateNotification`, `adoptLaunchSnapshot`, and
    /// `loadAgentsThenLand` end-to-end without touching the host's real server or Application Support.
    func seedLaunchSnapshotForTesting(api: APIClient, store: LaunchSnapshotStore,
                                      transcriptStore: TranscriptPersisting? = nil,
                                      user: User? = nil) {
        self.api = api
        self.signedIn = true
        self.user = user
        self.agents = AgentsModel(api: api)
        self.openListReader = OpenListReader(api: api)
        self.launchSnapshots = store
        if let transcriptStore {
            self.consoleRegistry = ConsoleRegistry(
                baseURL: URL(string: "https://orbit.test")!,
                tokenStore: InMemoryTokenStore(),
                store: transcriptStore
            )
        }
    }

    func restoreLaunchSnapshotForTesting() async {
        restoreLaunchSnapshot()
        await launchSnapshotRestore?.value
    }
#endif

    init() {
        #if canImport(Security)
        tokenStore = KeychainTokenStore()
        #else
        tokenStore = InMemoryTokenStore()
        #endif

        email = UserDefaults.standard.string(forKey: Self.emailKey) ?? ""
        // Restore the last instance; if its token is still in the Keychain, skip the login screen —
        // and draw the first frame from what the last run left rather than from nothing.
        if let saved = UserDefaults.standard.string(forKey: Self.instanceKey),
           let url = ServerURL.normalize(saved) {
            instanceField = saved
            // The account this device was last in, before the first request goes out.
            tokenStore.setActingAccount(UserDefaults.standard.string(forKey: Self.lastAccountKey(url)), for: url)
            configure(url)
            if UserDefaults.standard.object(forKey: Self.signedInKey) != nil {
                if UserDefaults.standard.bool(forKey: Self.signedInKey) {
                    signedIn = true
                    restoreLaunchSnapshot()
                    verifyKeychainTokenOffMain(for: url)
                }
            } else if tokenStore.token(for: url) != nil {
                // One-time migration for installs from before `signedInKey` existed.
                UserDefaults.standard.set(true, forKey: Self.signedInKey)
                signedIn = true
                restoreLaunchSnapshot()
            } else {
                UserDefaults.standard.set(false, forKey: Self.signedInKey)
            }
        }
    }

    /// Warms `KeychainTokenStore`'s in-memory cache off the main thread and signs out cleanly if the
    /// Keychain item was removed outside the app.
    private func verifyKeychainTokenOffMain(for url: URL) {
        let store = tokenStore
        Task(priority: .userInitiated) { [weak self] in
            let hasToken = await store.tokenAsync(for: url) != nil
            guard !hasToken else { return }
            guard let self, self.signedIn, self.baseURL == url else { return }
            self.logout()
        }
    }

    /// The accounts the person is in and what a team needs beside its lists. One for the app's whole life.
    let accounts = AccountsModel()

    /// Per-section shared stores (list + detail observe the same instance). Rebuilt per instance and per account.
    private(set) var tasks: TasksModel?
    /// The account's managed runner: its state in a managed workspace's console, and on Machines & models
    /// for an account with no runner yet. Inert without the server's capability.
    private(set) var managedRunner: ManagedRunnerModel?
    private(set) var agents: AgentsModel?
    private(set) var runners: RunnersModel?
    /// Every public link the account has made: Settings → Shared links, and the count on its row.
    private(set) var sharedLinks: SharedLinksModel?
    /// Every personal access token the account has issued: Settings → Access tokens, and the count
    /// on its row.
    private(set) var accessTokens: AccessTokensModel?
    /// This account's Orbit Cloud sandboxes and core-hours usage: Settings → Sandboxes, and the
    /// status on its row.
    private(set) var sandboxes: SandboxesModel?

    func installSandboxesForTests(_ store: SandboxesModel) {
        sandboxes = store
    }
    /// This account's plan, balance, core-hours and balance history: Settings → Billing, and Sandboxes' notice.
    private(set) var billing: BillingModel?

    func installBillingForTests(_ store: BillingModel) {
        billing = store
    }
    /// This account's Orbit Cloud hosted apps and usage: Settings → Apps.
    private(set) var services: ServicesModel?

    func installServicesForTests(_ store: ServicesModel) {
        services = store
    }
    /// The account's own Feishu or Lark app: Settings → Feishu on the Mac.
    private(set) var feishu: FeishuModel?

    func installFeishuForTests(_ store: FeishuModel) {
        feishu = store
    }
    /// The shared pools the account is in: Machines & models' Account pools, and each pool's page.
    private(set) var sharedPools: SharedPoolsModel?
    /// The account's watches: Following, the console's Watching card, and every session's row and header.
    private(set) var watches: WatchesModel?
    /// What sessions asked the owner to do: each conversation's request cards and the push actions
    /// that open them.
    private(set) var ownerRequests: OwnerRequestsModel?
    /// The account's projects: the Projects section and the drawer's project rows.
    private(set) var projects: ProjectsModel?
    /// The account's wiki: the Wiki section, the drawer's Wiki row and every entry page.
    private(set) var wiki: WikiModel?
    /// The account's scheduled tasks: the Scheduled section, the drawer's Scheduled row, the cards a
    /// conversation asks and the Waiting on you items (docs/scheduled-tasks-design.md §9.2).
    private(set) var scheduled: ScheduledModel?
    /// The account's Drive (the drive): the Drive section, its sidebar rows and the uploads that outlive the
    /// page (docs/mocks/drive, 03-mac).
    private(set) var drive: DriveModel?
    /// The wiki chat beside every wiki page: its round button, its panel and the cards it draws
    /// (docs/wiki-chat-design.md §9).
    private(set) var wikiChat: WikiChatModel?
    /// The Drive chat beside the drive's files (board docs/mocks/drive-chat/02-native): the Wiki chat's model, panel and
    /// button, docked on Drive (`ChatOrigin.drive`).
    private(set) var driveChat: WikiChatModel?
    /// The Scheduled page's chat (board docs/mocks/scheduled-chat/01-board-4.png): the Wiki chat's model and panel,
    /// opened by the page's toolbar button (`ChatOrigin.scheduled`).
    private(set) var scheduledChat: WikiChatModel?
    /// The Orbit Assistant (`AssistantStore.swift`).
    private(set) var assistant: AssistantStore?
    /// Warm cache of open consoles + their on-disk transcript store, scoped to this instance.
    private(set) var consoleRegistry: ConsoleRegistry?
    /// What the next cold launch draws first (`persistLaunchSnapshot` / `restoreLaunchSnapshot`),
    /// scoped to this instance.
    @ObservationIgnored private var launchSnapshots: LaunchSnapshotStore?
    /// The launch restore's read of that file, off the main thread on iOS — held so a switch of
    /// instance cancels it rather than letting the old instance's snapshot land on the new one's app.
    @ObservationIgnored private var launchSnapshotRestore: Task<Void, Never>?
    /// True while an asynchronous launch-snapshot disk read is in flight, so the workspace and
    /// detail panes hold a clean canvas instead of flashing `ProgressView()` before the snapshot lands.
    private(set) var launchSnapshotRestoring = false
    /// True on macOS during the brief off-main transcript preload between adopting the snapshot's
    /// sidebar rows and opening its provisional session, preventing a flash of the empty draft pane.
    private(set) var provisionalSessionPreloading = false
    #if os(macOS)
    /// The local runner this Mac may host. Shared between the menu-bar tray (status + quick
    /// Start/Stop) and the runner-manager window (log + enroll). Created per instance. macOS-only:
    /// controlling a launchd service is impossible in the iOS sandbox, so the iOS client is a
    /// pure remote console with no local-runner surface.
    private(set) var runnerControl: RunnerControl?
    #endif

    #if DEBUG
    /// Shots tests: every store reads from `url` (a stub server), with no sign-in and nothing kept.
    func configureForShots(_ url: URL) {
        configure(url)
        selectedSection = .scheduled
    }
    #endif

    private func configure(_ url: URL) {
        launchSnapshotRestore?.cancel()
        launchSnapshotRestore = nil
        launchSnapshotRestoring = false
        provisionalSessionPreloading = false
        shareSnapshotTask?.cancel()
        shareSnapshotTask = nil
        for cell in observedSessionCells.values where cell.session != nil { cell.session = nil }
        observedSessionCells.removeAll()
        controlRefreshGeneration &+= 1
        controlRefreshTask?.cancel()
        controlRefreshTask = nil
        controlRefreshPending = false
        libraryRefreshGeneration &+= 1
        libraryRefreshTask?.cancel()
        libraryRefreshTask = nil
        libraryRefreshQueue = CoalescedRefreshQueue()
        // The reads owed while hidden were the previous instance's.
        VisibilityGate.app.forgetOwedReads()
        sessionsLoadGeneration &+= 1
        sessionsLoadTask?.cancel()
        sessionsLoadTask = nil
        sessionsLoadPending = false
        apiGeneration &+= 1
        sessionDetails.removeAll()
        baseURL = url
        cachedUiLanguage = UiLanguageCache.preference(for: url)
        let client = APIClient(baseURL: url, tokenStore: tokenStore)
        api = client
        accounts.enter(client)
        openListReader = OpenListReader(api: client)
        // One link-preview store for the app, with an age on its answers: a screen that stays open
        // asks for its cards again as it redraws, and only what has gone stale costs a request.
        linkCards = OrbitLinkCards(baseURL: url,
                                   store: OrbitLinkPreviewStore(client: client,
                                                                maxAge: OrbitLinkCards.maxAge),
                                   execute: { id in try await client.executeTask(id, triggerId: PublicID.newToken()) })
        let tasksModel = TasksModel(baseURL: url, tokenStore: tokenStore)
        tasksModel.onSelectedDetailMissing = { [weak self] id in
            // A task deleted under either container closes it: the Tasks page pops the frame, the
            // task opened over a page takes the sheet down.
            if self?.taskOverPageID == id { self?.closeTaskOverPage() }
            guard self?.selectedTaskID == id else { return }
            self?.selectedTaskID = nil
        }
        tasksModel.setSectionActive(selectedSection == .tasks)
        tasksModel.setSelectedDetailID(selectedTaskID)
        tasks = tasksModel
        let agentsModel = AgentsModel(baseURL: url, tokenStore: tokenStore)
        agentsModel.refreshOpen = { [weak self] in
            guard let self, await self.loadSessions() else { return nil }
            return self.sessions
        }
        agentsModel.onWorkspacesLoaded = { [weak self] in
            guard let self, self.openListLoaded else { return }
            self.writeShareSnapshot()
        }
        agents = agentsModel
        let runnersModel = RunnersModel(baseURL: url, tokenStore: tokenStore)
        // A runners page's read is the tick's runner snapshot too: one `/runners` while it polls,
        // not one each.
        runnersModel.onRead = { [weak self] rows in self?.adoptRunnerRows(rows) }
        runners = runnersModel
        sharedLinks = SharedLinksModel(baseURL: url, tokenStore: tokenStore)
        accessTokens = AccessTokensModel(baseURL: url, tokenStore: tokenStore)
        sandboxes = SandboxesModel(baseURL: url, tokenStore: tokenStore)
        billing = BillingModel(baseURL: url, tokenStore: tokenStore)
        services = ServicesModel(baseURL: url, tokenStore: tokenStore)
        feishu = FeishuModel(baseURL: url, tokenStore: tokenStore)
        sharedPools = SharedPoolsModel(baseURL: url, tokenStore: tokenStore)
        let managedRunnerModel = ManagedRunnerModel(baseURL: url, tokenStore: tokenStore)
        // A managed runner set up from Machines & models brings its runner and default workspace with it.
        managedRunnerModel.onEnsured = { [weak self] in self?.scheduleLibraryRefresh(.agents) }
        // Its default workspace's first session starts where the workspace list says: follow it as the runner comes up.
        managedRunnerModel.onStatusChanged = { [weak self] status in self?.agents?.adoptManagedStatus(status) }
        managedRunner = managedRunnerModel
        let watchesModel = WatchesModel(baseURL: url, tokenStore: tokenStore)
        #if os(macOS)
        // macOS has no APNs path, so a NOTIFY_USER watch that matched is announced from the refetch;
        // iOS already gets the server's push for it (PushService.notifyWatchMatched).
        watchesModel.onMatched = { [weak self] event in
            if let self { self.notifications.post(Notifications.content(for: event, account: self.namedAccount, l10n: self.l10n)) }
        }
        #endif
        watches = watchesModel
        let ownerRequestsModel = OwnerRequestsModel(baseURL: url, tokenStore: tokenStore)
        // "Delivered to Runner HPC": the runner a key goes to, by the name the owner knows it by.
        ownerRequestsModel.runnerName = { [weak self] id in
            let unnamed = (self?.l10n ?? OrbitL10n(.en)).t(OrbitL10n.Sessions.ownerRequestThisRunner)
            guard let names = self?.agents?.runnerNames else { return unnamed }
            return names[id] ?? names.first { PublicID.storageKey($0.key) == PublicID.storageKey(id) }?.value
                ?? unnamed
        }
        ownerRequestsModel.runnerRow = { [weak self] id in
            self?.agents?.runnerRows.first { PublicID.storageKey($0.id) == PublicID.storageKey(id) }
        }
        ownerRequests = ownerRequestsModel
        projects = ProjectsModel(baseURL: url, tokenStore: tokenStore)
        let wikiModel = WikiModel(baseURL: url, tokenStore: tokenStore)
        wikiModel.l10nProvider = { [weak self] in self?.l10n ?? OrbitL10n(.en) }
        wiki = wikiModel
        let scheduledModel = ScheduledModel(baseURL: url, tokenStore: tokenStore)
        scheduledModel.onDeleted = { [weak self] id in
            self?.nav.clearScheduleColumn(scheduleID: id)
        }
        scheduled = scheduledModel
        let driveModel = DriveModel(baseURL: url, tokenStore: tokenStore)
        driveModel.l10nProvider = { [weak self] in self?.l10n ?? OrbitL10n(.en) }
        driveModel.onToast = { [weak self] message, subtitle, tone, undo in
            self?.showToast(message, subtitle: subtitle, tone: tone, undo: undo)
        }
        driveModel.openSession = { [weak self] id in self?.route(to: .session(id)) }
        drive = driveModel
        let wikiChatModel = WikiChatModel(baseURL: url, tokenStore: tokenStore)
        wikiChatModel.l10nProvider = { [weak self] in self?.l10n ?? OrbitL10n(.en) }
        wikiChat = wikiChatModel
        let driveChatModel = WikiChatModel(baseURL: url, tokenStore: tokenStore, origin: .drive)
        driveChatModel.l10nProvider = { [weak self] in self?.l10n ?? OrbitL10n(.en) }
        driveChat = driveChatModel
        let scheduledChatModel = WikiChatModel(baseURL: url, tokenStore: tokenStore, origin: .scheduled)
        scheduledChatModel.l10nProvider = { [weak self] in self?.l10n ?? OrbitL10n(.en) }
        scheduledChat = scheduledChatModel
        assistant?.panel.close()
        let assistantStore = AssistantStore(api: client, attachments: AttachmentImageStore(baseURL: url, tokenStore: tokenStore, personal: true))
        assistantStore.l10nProvider = { [weak self] in self?.l10n ?? OrbitL10n(.en) }
        assistantStore.onProblem = { [weak self] message in self?.showToast(message, tone: .error) }
        assistantStore.onSettingApproved = { [weak self] in await self?.reloadUser() }
        assistantStore.undoSetting = { [weak self] values in try await self?.undoSettingsChange(values) }
        assistant = assistantStore
        consoleRegistry = ConsoleRegistry(baseURL: url, tokenStore: tokenStore,
                                          store: ConsoleRegistry.defaultStore(for: url))
        launchSnapshots = LaunchSnapshotStore.defaultStore(for: url, account: client.account)
        machineSetups = [:]
        newWorkspaceRunners = []
        // A console's fleeting confirmations ("Merged into main", "Committed changes") ride the app's
        // one toast host, not the status line above the composer — see `showToast`.
        consoleRegistry?.onToast = { [weak self] request, sessionID in
            self?.showToast(request.message, sessionID: sessionID,
                            detail: request.detail, tone: request.tone,
                            mergeConflict: request.mergeConflict,
                            key: request.key.map { "\($0):\(sessionID ?? "")" }, inProgress: request.inProgress)
        }
        // The permission posture a session inherits when it stores none, and where a Mode picked in
        // the composer is remembered — both live on the account (Settings → Default permission).
        consoleRegistry?.accountDefaultPermissionMode = { [weak self] in
            self?.user?.preferences?.defaultPermissionMode
        }
        consoleRegistry?.rememberDefaultPermissionMode = { [weak self] raw in
            self?.rememberDefaultPermissionMode(raw)
        }
        consoleRegistry?.managedRunner = managedRunnerModel
        // A console's runner read is the tick's runner snapshot too: one `/runners` on the way back
        // from hidden, not one each.
        consoleRegistry?.onRunnersRead = { [weak self] rows in self?.adoptRunnerRows(rows) }
        consoleRegistry?.seedSessionContext = { [weak self] console in
            guard let self, let session = self.session(id: console.sessionID) else { return }
            console.seedSessionContext(
                session,
                modelCatalog: self.agents?.modelCatalog(for: session.assignedRunnerId),
                runtimeDefaultModels: session.assignedRunnerId.flatMap {
                    self.agents?.runnerRuntimeDefaultModels[$0]
                },
                configuredProviders: self.agents?.configuredProviders ?? [],
                configuredProvidersLoaded: self.agents?.configuredProvidersLoaded ?? false,
                providerPools: self.agents?.providerPools ?? [],
                sharedPools: self.agents?.sharedPools ?? [])
        }
        #if os(macOS)
        runnerControl = RunnerControl(baseURL: url, tokenStore: tokenStore)
        runnerControl?.l10n = { [weak self] in self?.l10n ?? OrbitL10n(.en) }
        runnerControl?.onRunnerChanged = { [weak self] in
            self?.scheduleLibraryRefresh(.agents)
            Task { await self?.runners?.load() }
        }
        #endif
    }

    // MARK: settings (preferences + password live on the user; no separate store needed)

    /// The saved `theme` preference as a SwiftUI color scheme, or nil to follow the system
    /// appearance ("system" or an unknown future value). Applied via `.preferredColorScheme` at
    /// each shell's root — without it the dynamic `Color(light:dark:)` tokens (and the system
    /// colors) resolve against the device appearance only, so picking Light/Dark in Settings was
    /// stored and synced but never changed anything on screen.
    var preferredColorScheme: ColorScheme? {
        switch theme {
        case "light": return .light
        case "dark": return .dark
        default: return nil
        }
    }

    /// A theme picked but not yet answered by the server. The window follows it at once: waiting
    /// for `updatePreferences` to return made a pick take a full round trip to show.
    private var pendingTheme: String?

    /// The theme on screen ("system" | "light" | "dark"): the pick in flight, else the account's.
    var theme: String { pendingTheme ?? user?.preferences?.theme ?? "system" }

    /// Show `value` now and save it to the account; a failed save puts the account's theme back.
    func saveTheme(_ value: String) {
        guard value != theme else { return }
        pendingTheme = value
        Task {
            await savePreferences(UpdatePreferencesRequest(theme: value))
            if pendingTheme == value { pendingTheme = nil }
        }
    }

    /// A UI language picked but not yet answered by the server. The UI follows it at once rather
    /// than waiting a round trip for `updatePreferences` to return.
    private var pendingUiLanguage: String?
    private var cachedUiLanguage: UiLanguagePreference?
    private var systemUiLanguage = matchUiLanguage(Locale.preferredLanguages)
    @ObservationIgnored private var adoptingCachedAccount = false

    private func rememberUiLanguage() {
        guard let user, let baseURL else { return }
        let previous = resolvedUiLanguage
        let preference = UiLanguagePreference(stored: user.preferences?.uiLanguage)
        cachedUiLanguage = preference
        UiLanguageCache.save(UiLanguagePreference(stored: uiLanguage), server: baseURL, userID: user.id)
        if previous != resolvedUiLanguage { refreshLocaleHooks() }
    }

    func systemLocaleChanged() {
        let previous = resolvedUiLanguage
        systemUiLanguage = matchUiLanguage(Locale.preferredLanguages)
        if previous != resolvedUiLanguage { refreshLocaleHooks() }
    }

    var l10n: OrbitL10n { OrbitL10n(resolvedUiLanguage) }

    func refreshLocaleHooks() {
        notifications.updateLocale(l10n)
        if signedIn {
            writeShareSnapshot()
            #if os(iOS)
            updatePushLocale()
            #endif
        }
    }

    /// The UI language preference on screen ("system" | "en" | "zh-Hans"): the pick in flight, else the account's.
    var uiLanguage: String { pendingUiLanguage ?? cachedUiLanguage?.rawValue ?? "system" }

    /// Resolved UI language (`en` | `zh-Hans`) for the active preference.
    var resolvedUiLanguage: UiLanguage {
        if let explicit = UiLanguage(rawValue: uiLanguage) { return explicit }
        return systemUiLanguage
    }

    /// Show `value` now and save it to the account; a failed save puts the account's UI language back.
    func saveUiLanguage(_ value: String) {
        guard value != uiLanguage else { return }
        let previous = resolvedUiLanguage
        pendingUiLanguage = value
        if let baseURL, let user {
            UiLanguageCache.save(UiLanguagePreference(stored: value), server: baseURL, userID: user.id)
        }
        if previous != resolvedUiLanguage { refreshLocaleHooks() }
        Task {
            await savePreferences(UpdatePreferencesRequest(uiLanguage: value))
            if pendingUiLanguage == value {
                let previous = resolvedUiLanguage
                pendingUiLanguage = nil
                rememberUiLanguage()
                if previous != resolvedUiLanguage { refreshLocaleHooks() }
            }
        }
    }

    func savePreferences(_ req: UpdatePreferencesRequest) async {
        guard let api else { return }
        do { user = try await api.updatePreferences(req) }
        catch { errorText = "Couldn't save preferences." }
    }

    /// Persist the composer's last-picked reasoning effort as the account default (synced across
    /// devices), so the next new session — here or on web/another device — seeds this effort.
    /// Fire-and-forget and quiet: the local pill already reflects the pick, so a failed sync is
    /// non-fatal (mirrors web's best-effort preferences write). Skips a no-op re-select, and only
    /// adopts the refreshed `user` on success so a transient failure never wipes it.
    func rememberDefaultEffort(_ raw: String) {
        guard let api, user?.preferences?.defaultEffort != raw else { return }
        Task {
            if let updated = try? await api.updatePreferences(UpdatePreferencesRequest(defaultEffort: raw)) {
                user = updated
            }
        }
    }

    /// Persist a Mode the user picked when starting a session as the account default (synced across
    /// devices). Sessions created without an explicit mode can inherit it server-side. Task runs
    /// and coordinator judgments ask for Auto. Same fire-and-forget shape as `rememberDefaultEffort`.
    /// Plan and Default stay on the session they were picked for, as on the web: as the default, every
    /// session nobody picks a mode for (one an agent opens, a coordinator) would refuse or wait on every
    /// command. Settings still sets either one.
    func rememberDefaultPermissionMode(_ raw: String) {
        guard let api, raw != "plan", raw != "default",
              user?.preferences?.defaultPermissionMode != raw else { return }
        Task {
            if let updated = try? await api.updatePreferences(
                UpdatePreferencesRequest(defaultPermissionMode: raw)) {
                user = updated
            }
        }
    }

    /// Rename the account. Returns nil once the server has the name — `user` then carries it, so
    /// every place that shows the account follows — else what went wrong, for the edit card to say.
    func saveName(_ name: String) async -> String? {
        do {
            guard let api else { throw APIError.notConfigured }
            user = try await api.updateProfile(UpdateProfileRequest(name: ProfileEdit.name(name)))
            return nil
        } catch {
            return SettingsCopy.nameNotSaved(APIClient.failureReason(error), l10n: l10n)
        }
    }

    /// Set the account's profile photo: a square JPEG already cropped and scaled
    /// (`PlatformImage.orbitAvatarJPEG`). Returns nil once the server has it, else what went wrong.
    /// The bytes sent are the ones shown, so nothing is fetched back.
    func saveAvatar(_ jpeg: Data) async -> String? {
        do {
            guard let api else { throw APIError.notConfigured }
            let account = try await api.setAvatar(jpeg: jpeg)
            if let version = account.avatarUpdatedAt {
                avatarImageKey = "\(account.id)|\(version)"
                avatarImage = PlatformImage(data: jpeg)
            }
            user = account
            return nil
        } catch {
            return SettingsCopy.photoNotSaved(APIClient.failureReason(error), l10n: l10n)
        }
    }

    /// Take the account's profile photo away, so its avatar is the name's first letter again.
    func removeAvatar() async -> String? {
        do {
            guard let api else { throw APIError.notConfigured }
            user = try await api.removeAvatar()
            return nil
        } catch {
            return SettingsCopy.photoNotSaved(APIClient.failureReason(error), l10n: l10n)
        }
    }

    /// Fetch the photo `user` names when it is not the one held; drop it when there is none. A fetch
    /// that fails is tried again by the next `user`.
    private func refreshAvatar() {
        guard let user, let version = user.avatarUpdatedAt else {
            if avatarImage != nil { avatarImage = nil }
            avatarImageKey = nil
            return
        }
        let key = "\(user.id)|\(version)"
        guard key != avatarImageKey, let api else { return }
        // Never another account's photo under this one's name while the new one loads.
        if avatarImageKey?.hasPrefix("\(user.id)|") != true, avatarImage != nil { avatarImage = nil }
        avatarImageKey = key
        Task {
            do {
                let data = try await api.avatar()
                // Decode image bytes off `@MainActor` so ImageIO reader initialization
                // (`IIO_ReaderHandler::GetReaderHandler`) never stalls startup on the main thread.
                let decoded = await Task.detached(priority: .utility) {
                    DecodedPlatformImage(image: PlatformImage(data: data))
                }.value
                if avatarImageKey == key { avatarImage = decoded.image }
            } catch {
                if avatarImageKey == key { avatarImageKey = nil }
            }
        }
    }

    private struct DecodedPlatformImage: @unchecked Sendable {
        let image: PlatformImage?
    }

    /// Returns nil on success, else a message. Wrong current password is a 400 (not a 401, so it
    /// won't bounce the session).
    func changePassword(current: String, new: String) async -> String? {
        guard let api else { return "Not signed in." }
        do {
            try await api.changePassword(ChangePasswordRequest(currentPassword: current, newPassword: new))
            return nil
        } catch APIError.http(_, let body) {
            return (body?.isEmpty == false ? body : "Couldn't change password.")
        } catch {
            return "Couldn't change password."
        }
    }

    func login() async {
        errorText = nil
        guard let url = ServerURL.normalize(instanceField) else {
            errorText = l10n.t(OrbitL10n.Auth.serverInvalidUrl)
            return
        }
        configure(url)

        email = LoginFailure.submittedEmail(email)

        busy = true
        defer { busy = false }
        do {
            _ = try await api!.login(email: email, password: password)
            // Remember only what signed in, so a mistyped server or email never sticks.
            UserDefaults.standard.set(instanceField, forKey: Self.instanceKey)
            UserDefaults.standard.set(true, forKey: Self.signedInKey)
            UserDefaults.standard.set(email, forKey: Self.emailKey)
            user = try? await api!.me()
            await openLastAccount(url)
            password = ""
            signedIn = true
        } catch {
            errorText = LoginFailure.message(for: error, l10n: l10n)
        }
    }

    /// Ask the login page's server how it signs people in (`signInMethods`). A server from before
    /// Google sign-in answers 404, which reads as password only; so does one that can't be reached.
    func loadSignInMethods() async {
        guard let url = ServerURL.normalize(instanceField) else {
            signInMethods = .passwordOnly
            signInMethodsServer = nil
            return
        }
        // Never another server's Google button, not even while this one is asked.
        if url != signInMethodsServer { signInMethods = .passwordOnly }
        signInMethodsServer = url
        // A network failure is asked again until it answers: a fresh install's first request often
        // fails (iOS's network permission prompt, a radio still waking), and asking only once left
        // the page without Apple and Google for good. The page's `.task` cancels this when it goes.
        let client = APIClient(baseURL: url, tokenStore: tokenStore)
        var delay = 1.0
        var methods = SignInMethods.passwordOnly
        while true {
            do {
                methods = try await client.signInMethods()
            } catch is URLError {
                try? await Task.sleep(for: .seconds(delay))
                if Task.isCancelled { return }
                delay = min(delay * 2, 30)
                continue
            } catch {}
            break
        }
        // The server changed while this one was asked: the answer isn't the page's any more.
        guard ServerURL.normalize(instanceField) == url else { return }
        signInMethods = methods
    }

    /// Continue with Google (docs/google-sign-in-design.md §8.2): the server's Google sign-in in the
    /// system's web authentication sheet, then in the way `login` is — the session kept and read
    /// back, the server remembered, the account read. Closing the sheet is not a failure.
    func loginWithGoogle() async {
        // A second press before the button has redrawn as disabled: one sheet at a time.
        guard !busy, !googleBusy else { return }
        errorText = nil
        guard let url = ServerURL.normalize(instanceField) else {
            errorText = l10n.t(OrbitL10n.Auth.serverInvalidUrl)
            return
        }
        guard let anchor = googleSignInAnchor else {
            errorText = l10n.t(OrbitL10n.Auth.errorGoogleUnavailable)
            return
        }
        configure(url)

        googleBusy = true
        defer { googleBusy = false }
        let sheet = GoogleWebAuthentication(anchor: anchor)
        do {
            _ = try await GoogleSignIn.signIn(api: api!) { try await sheet.authenticate($0) }
            UserDefaults.standard.set(instanceField, forKey: Self.instanceKey)
            UserDefaults.standard.set(true, forKey: Self.signedInKey)
            user = try? await api!.me()
            await openLastAccount(url)
            password = ""
            signedIn = true
        } catch GoogleSignInError.cancelled {
            // The sheet was closed: the page stays as it was.
        } catch {
            errorText = LoginFailure.googleMessage(for: error, l10n: l10n)
        }
    }

    /// Sign in with Apple (iOS): Apple's answer to the request `SignInWithAppleButton` made with the
    /// hash of `rawNonce`, sent to the server (`POST /auth/apple`) and then kept the way `login` keeps
    /// a session. Cancelling Apple's sheet is not a failure.
    func loginWithApple(_ result: Result<ASAuthorization, Error>, rawNonce: String) async {
        guard !busy, !googleBusy, !appleBusy else { return }
        errorText = nil
        let authorization: ASAuthorization
        switch result {
        case .success(let value):
            authorization = value
        case .failure(let error):
            if (error as? ASAuthorizationError)?.code == .canceled { return }
            errorText = l10n.t(OrbitL10n.Auth.errorAppleFailed)
            return
        }
        guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
              let tokenData = credential.identityToken,
              let identityToken = String(data: tokenData, encoding: .utf8) else {
            errorText = l10n.t(OrbitL10n.Auth.errorAppleFailed)
            return
        }
        guard let url = ServerURL.normalize(instanceField) else {
            errorText = l10n.t(OrbitL10n.Auth.serverInvalidUrl)
            return
        }
        configure(url)

        appleBusy = true
        defer { appleBusy = false }
        let request = AppleSignInRequest(
            identityToken: identityToken,
            nonce: rawNonce,
            authorizationCode: credential.authorizationCode.flatMap { String(data: $0, encoding: .utf8) },
            name: AppleSignIn.displayName(given: credential.fullName?.givenName, family: credential.fullName?.familyName))
        do {
            _ = try await api!.signInWithApple(request)
            UserDefaults.standard.set(instanceField, forKey: Self.instanceKey)
            UserDefaults.standard.set(true, forKey: Self.signedInKey)
            user = try? await api!.me()
            await openLastAccount(url)
            password = ""
            signedIn = true
        } catch {
            errorText = LoginFailure.appleMessage(for: error, l10n: l10n)
        }
    }

    /// Delete the account signed in (`DELETE /users/me`), then sign out here: the server has already
    /// signed it out everywhere. Answers why it failed, or nil once it is deleted.
    func deleteAccount() async -> String? {
        guard let api else { return SettingsCopy.deleteAccountFailed }
        do {
            _ = try await api.deleteAccount()
        } catch {
            return APIClient.failureReason(error)
        }
        logout()
        // The account is gone: the login page no longer offers its email.
        UserDefaults.standard.removeObject(forKey: Self.emailKey)
        email = ""
        return nil
    }

    /// The window Continue with Google's sheet is presented over, which macOS has to be told: the
    /// key window, whose button was just pressed.
    private var googleSignInAnchor: ASPresentationAnchor? {
        #if os(macOS)
        NSApp.keyWindow ?? NSApp.mainWindow
        #else
        let scene = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .first { $0.activationState == .foregroundActive }
        return scene?.windows.first(where: { $0.isKeyWindow }) ?? scene?.windows.first
        #endif
    }

    func logout() {
        leaveAccount()
        // The account's lists leave with it: the next launch here may be someone else's. A team's too.
        launchSnapshots?.remove()
        if let baseURL {
            for account in [nil] + accounts.all.filter(\.isTeam).map(\.id) {
                LaunchSnapshotStore.defaultStore(for: baseURL, account: account).remove()
            }
        }
        // …and so does the share picker's: no snapshot is how the extension knows to say sign in.
        removeShareSnapshot()
        #if os(iOS)
        disablePush()   // reads the access token, so before the store is cleared below
        #endif
        // Best-effort server-side revoke of the refresh token before we drop it locally. Capture the
        // token by value and hand it to the async call so clearing the store below can't race the read.
        if let baseURL, let api, let refreshToken = tokenStore.refreshToken(for: baseURL) {
            Task { await api.revokeRefreshToken(refreshToken) }
        }
        if let baseURL {
            tokenStore.setToken(nil, for: baseURL)
            tokenStore.setRefreshToken(nil, for: baseURL)
            // Which account this device was last in is kept (`lastAccountKey`): signing in opens it again.
            tokenStore.setActingAccount(nil, for: baseURL)
            UiLanguageCache.clearActive(server: baseURL)
        }
        accounts.clear()
        cachedUiLanguage = nil
        pendingUiLanguage = nil
        user = nil
        UserDefaults.standard.set(false, forKey: Self.signedInKey)
        signedIn = false
        refreshLocaleHooks()
    }

    /// Put down everything read of the account on screen: before a sign-out, and before another account of the same
    /// person's is opened (`switchAccount`). The person stays signed in: what ends a sign-in is in `logout`.
    private func leaveAccount() {
        apiGeneration &+= 1
        sessionCompletionConfirmation = nil
        renamingSessionID = nil
        renameSessionDraft = ""
        purgingSessionID = nil
        #if os(iOS)
        needsYouSeen = nil
        needsYouToasts = []
        needsYouToastsMore = 0
        #endif
        pollTask?.cancel()
        pollTask = nil
        appPoll = nil
        controlTask?.cancel()
        controlTask = nil
        controlRefreshGeneration &+= 1
        controlRefreshTask?.cancel()
        controlRefreshTask = nil
        controlRefreshPending = false
        libraryRefreshGeneration &+= 1
        libraryRefreshTask?.cancel()
        libraryRefreshTask = nil
        libraryRefreshQueue = CoalescedRefreshQueue()
        // The reads owed while hidden were this account's.
        VisibilityGate.app.forgetOwedReads()
        ownerRequests?.cancel()
        sessionsLoadGeneration &+= 1
        sessionsLoadTask?.cancel()
        sessionsLoadTask = nil
        sessionsLoadPending = false
        openListReader = api.map { OpenListReader(api: $0) }
        controlPlaneLive = false
        launchSnapshotRestore?.cancel()
        launchSnapshotRestore = nil
        consoleRegistry?.reset()   // persist open transcripts, drop the warm cache
        // Cards read from this account are not ones to draw against the next: the store behind them
        // holds its answers, and a new sign-in builds a new one anyway.
        linkCards?.removeAll()
        linkCards = nil
        managedRunner?.reset()
        newAccount = nil
        newAccountRead = .unread
        github = nil
        githubLoadError = nil
        cloneLedger = CloneLedger()
        machineSetups = [:]
        newWorkspaceRunners = []
        sharedWithMe = []
        sessions = []
        needsYouSessions = []
        // Emptying the list was a look at it: what waits in the next account is taken as it stands, not announced.
        needsYouSeen = nil
        seenApprovalsByAgent = [:]
        agentNeedsYou = [:]
        runningWorkspaceIDs = []
        diskHeldWorkspaceIDs = []
        capacityHeldByWorkspace = [:]
        projectCoordinators = [:]
        projectSessions = []
        projectSessionsAddress = nil
        projectSessionsError = nil
        projectCompletedSessions = [:]
        sessionFolders = []
        sessionDetails.removeAll()
        resetNavigation()
        lastSnapshot = nil
        openListFromLaunchSnapshot = false
        openListAnswered = false
        openListIsReaderBase = false
        openListFreshness = OpenListFreshness()
        redrawOpenListStatus()
        eventWrittenRows = []
        menuSummary = .empty
        if menuBarBadge != nil { menuBarBadge = nil }
        updateDockBadge(nil)
        // Clear the write-skip trackers so the next sign-in's first snapshot always reconciles the
        // badge and delivered notifications, whatever the previous account left behind.
        lastBadge = nil
        didWriteBadge = false
        lastNeedsYou = nil
        #if os(iOS)
        reconcileApprovalsTask?.cancel()
        reconcileApprovalsTask = nil
        #endif
    }

    // MARK: accounts — the person's own and the teams they are in (docs/team-design.md, docs/mocks/team-accounts)

    /// The account this device was last in on a server; nothing kept is the person's own.
    private static func lastAccountKey(_ url: URL) -> String { "orbit.account.\(url.host ?? url.absoluteString)" }

    /// The account to name on an alert, which only a person in more than one needs.
    private var namedAccount: AccountSummary? { accounts.several ? accounts.current : nil }

    /// Signed in: into the account this device was last in, where this person is still in it. A different person on the
    /// same device is in their own.
    private func openLastAccount(_ url: URL) async {
        await accounts.load()
        guard let last = UserDefaults.standard.string(forKey: Self.lastAccountKey(url)),
              let team = accounts.all.first(where: { $0.isTeam && $0.isAccount(last) }) else { return }
        tokenStore.setActingAccount(team.id, for: url)
        configure(url)
    }

    /// Put another of the person's accounts on screen: its lists, its workspaces, its stream. Every request from here on
    /// is of that account; one still in flight belongs to a client of the last and lands nowhere.
    func switchAccount(to account: AccountSummary, say message: String? = nil) {
        guard signedIn, let baseURL, account.id != accounts.current?.id else { return }
        persistLaunchSnapshot()
        leaveAccount()
        let team = account.isTeam ? account.id : nil
        tokenStore.setActingAccount(team, for: baseURL)
        UserDefaults.standard.set(team, forKey: Self.lastAccountKey(baseURL))
        configure(baseURL)
        restoreLaunchSnapshot()
        startPolling()
        Task { await accounts.load() }
        showToast(message ?? TeamAccounts.switched(to: account))
    }

    /// Do `open` in the account `match` picks, switching to it first where the app is in another. The accounts are read
    /// when the one asked for is not among those held: a link may be to a team joined a moment ago elsewhere.
    private func inAccount(_ match: @escaping (AccountSummary) -> Bool, _ open: @escaping @MainActor () -> Void) {
        if let account = accounts.all.first(where: match) {
            switchAccount(to: account)
            open()
            return
        }
        Task { @MainActor in
            await accounts.load()
            if let account = accounts.all.first(where: match) {
                switchAccount(to: account)
                open()
            } else {
                showToast("You are not in that account", tone: .error)
            }
        }
    }

    /// A page of a team, `/a/<slug>/…`: in that team, then the page. False where the address names no team.
    func openTeamPage(_ url: URL) -> Bool {
        guard signedIn, let page = TeamAccounts.page(of: url), let baseURL, page.url.host == baseURL.host else { return false }
        inAccount({ $0.isTeam && $0.slug == page.slug }) { [weak self] in
            if self?.openOrbitLink(page.url) == false { self?.openExternal(url) }
        }
        return true
    }

    /// An alert's action, in the account the alert is of. Allow, Deny and Reply answer from outside the app, so they
    /// go to that account and leave the one on screen; anything that opens a page switches first.
    func handle(_ intent: AppIntent, in account: String?) {
        guard let account, let baseURL, accounts.current?.isAccount(account) != true else { return handle(intent) }
        // Its own account names the person: acting there is acting in no team.
        let own = user.map { PublicID.storageKey($0.id) } == PublicID.storageKey(account)
        let team = own || accounts.all.contains { !$0.isTeam && $0.isAccount(account) } ? nil : account
        let there = APIClient(baseURL: baseURL, tokenStore: tokenStore, account: team)
        switch intent {
        case let .approve(sessionID, behavior): Task { await approveAll(sessionID: sessionID, behavior: behavior, api: there) }
        case let .reply(sessionID, text): Task { await reply(sessionID: sessionID, text: text, api: there) }
        case .snoozeOwnerRequest: handle(intent)
        default: inAccount({ $0.isAccount(account) }) { [weak self] in self?.handle(intent) }
        }
    }

    /// The accounts, on the app's own tick. A team the person is no longer in is left for their own account.
    private func refreshAccountsIfDue(force: Bool = false) async {
        let was = accounts.team
        if force { await accounts.load() } else { await accounts.refreshIfDue() }
        offerTeamHome()
        guard accounts.actingID != nil, let own = accounts.all.first(where: { !$0.isTeam }),
              !accounts.all.contains(where: { $0.isAccount(accounts.actingID) }) else { return }
        leaveLostTeam(for: own, named: was?.name)
    }

    private func leaveLostTeam(for own: AccountSummary, named team: String?) {
        guard let baseURL else { return }
        // Nothing read of it is kept on this device.
        launchSnapshots?.remove()
        launchSnapshots = nil
        leaveAccount()
        tokenStore.setActingAccount(nil, for: baseURL)
        UserDefaults.standard.removeObject(forKey: Self.lastAccountKey(baseURL))
        configure(baseURL)
        restoreLaunchSnapshot()
        startPolling()
        showToast("You are no longer in \(team ?? "that team")", subtitle: TeamAccounts.switched(to: own), tone: .info)
    }

    /// Leave the team on screen. Answers why it could not be left, or nil once it is.
    func leaveTeam() async -> String? {
        guard let team = accounts.team else { return nil }
        if let failure = await accounts.leave() { return failure }
        await accounts.load()
        if let own = accounts.all.first(where: { !$0.isTeam }) { leaveLostTeam(for: own, named: team.name) }
        return nil
    }

    /// The pages that make a team or welcome somebody to one, over the whole app (`TeamPages.swift`): the last is on screen.
    var teamPages: [TeamPage] = []
    /// The link somebody opened to get into a team, over the whole app until it is answered. It is kept through a sign-in.
    var teamLink: TeamLink?
    /// Signed out, that link's page gave way to the sign-in, and comes back after it.
    var teamLinkSigningIn = false
    /// The next session's draft starts shared with the team: Get started's third line.
    var sharesNextDraft = false
    /// Set while the app itself moves (a landing, another account): only somebody going elsewhere leaves those pages.
    @ObservationIgnored private var movesByItself = false
    /// The landing found no workspace: the team's own first page is the place to be, once the team is known.
    @ObservationIgnored private var landedWithNoWorkspace = false

    private func byItself(_ move: () -> Void) {
        let was = movesByItself
        movesByItself = true
        defer { movesByItself = was }
        move()
    }

    private func leaveTeamPages(from was: NavState) {
        guard !movesByItself, nav.section != was.section || nav.path != was.path else { return }
        landedWithNoWorkspace = false
        if !teamPages.isEmpty { teamPages = [] }
        if signedIn, teamLink != nil { teamLink = nil }
    }

    /// A team with no workspace opens on what it needs next, or, for who cannot give it that, on what it shares.
    private func offerTeamHome() {
        guard landedWithNoWorkspace, accounts.team != nil else { return }
        landedWithNoWorkspace = false
        if teamPages.isEmpty { teamPages = [accounts.manages ? .getStarted : .welcome] }
    }

    /// Reset navigation to the signed-out baseline. Navigation itself is one value, so this is
    /// `NavState()` and then only what is *not* a page: the agent the pane is on (whose memory
    /// survives as the persisted default, not as this field) and the landing latch — everything the
    /// runtime/watch/user panes show is a stack, cleared with it.
    ///
    /// `selectedTaskID` earns a line of its own despite being a read of the stack, because clearing
    /// it is not a no-op: the write lands in the Tasks model's single detail slot, which would
    /// otherwise go on serving the task that was on screen before the sign-out.
    private func resetNavigation() {
        movesByItself = true
        defer { movesByItself = false }
        teamPages = []
        landedWithNoWorkspace = false
        selectedSection = .agents      // runs the section switch's own housekeeping first
        nav = NavState()               // then clears every section's stack with it
        didResolveDefaultLanding = false
        provisionalLandingAgentID = nil
        provisionalLandingSessionID = nil
        taskOverPageID = nil
        selectedTaskID = nil
        selectedAgentID = nil
    }

    /// Wire up notifications. Call once at launch.
    @ObservationIgnored private var localeObserver: NSObjectProtocol?

    func bootstrap() {
        notifications.configure(l10n: l10n)
        if localeObserver == nil {
            localeObserver = NotificationCenter.default.addObserver(
                forName: NSLocale.currentLocaleDidChangeNotification, object: nil, queue: .main
            ) { [weak self] _ in
                Task { @MainActor in self?.systemLocaleChanged() }
            }
        }
        notifications.onIntent = { [weak self] intent, account in self?.handle(intent, in: account) }
        #if os(iOS)
        accounts.onWaitingApprovalsUpdated = { [weak self] cards in
            guard let self, self.accounts.actingID != nil else { return }
            let needsYou = Set(self.needsYouSessions.map(\.id))
            let here = self.accounts.actingID ?? self.accounts.current?.id ?? self.user?.id
            NotificationManager.removeDeliveredApprovals { notes in
                Notifications.staleApprovalIdentifiers(
                    delivered: notes, needsYouSessionIDs: needsYou,
                    waitingApprovals: cards, currentAccountID: here)
            }
        }
        #endif
        #if os(macOS)
        // A Mac an older app enrolled runs a LaunchAgent that keeps its runner from updating
        // itself; rewrite it once, at launch.
        Task { await runnerControl?.migrateLaunchAgent() }
        observeWindowVisibility()
        #endif
    }

    /// The app can be seen again, or no longer can (§4 R3). Shown again, the reads events owed while
    /// it was hidden are made, once each (`VisibilityGate.read`), and the poll wakes at once for the
    /// one Open-list read it owes (`AppPoll`); every page poll checks this before each read (`ViewPoll`).
    func setAppVisible(_ visible: Bool) {
        guard visible != appVisible else { return }
        appVisible = visible
        windowVisible = visible
        // The console, Wiki and sign-in loops pause on this one (`VisibilityGate.pause`).
        VisibilityGate.app.set(visible)
        if visible { pollSleeper?.cancel() }
        if let panel = assistant?.panel { Task { await panel.setVisible(visible) } }
    }

    #if os(macOS)
    /// Follow whether any of the app's windows can be seen: hidden (⌘H), minimized, covered by other
    /// windows, closed, or on a display that went to sleep all count as not. The menu-bar item's
    /// window is not a `.normal`-level window, so it never counts: its glance reads what the control
    /// stream keeps current. Installed once, at launch; a closing window is left out of the count.
    private func observeWindowVisibility() {
        guard windowObservers.isEmpty else { return }
        let names: [Notification.Name] = [
            NSApplication.didHideNotification, NSApplication.didUnhideNotification,
            NSApplication.didChangeOcclusionStateNotification,
            NSWindow.didMiniaturizeNotification, NSWindow.didDeminiaturizeNotification,
            NSWindow.didChangeOcclusionStateNotification, NSWindow.didBecomeKeyNotification,
            NSWindow.willCloseNotification,
        ]
        for name in names {
            let observer = NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                let closing = name == NSWindow.willCloseNotification
                    ? (note.object as? NSWindow).map(ObjectIdentifier.init) : nil
                Task { @MainActor in self?.setAppVisible(Self.anyWindowVisible(excluding: closing)) }
            }
            windowObservers.append(observer)
        }
        // ⌘Q while active (or quitting from the menu bar while the main window is closed) may exit
        // without delivering a `.background` `scenePhase`. `queue: nil` runs synchronously on the
        // main thread where AppKit posts `willTerminateNotification`, before the process exits.
        let terminateObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.willTerminateNotification, object: nil, queue: nil
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.consoleRegistry?.persistAll()
                self?.persistLaunchSnapshot()
            }
        }
        windowObservers.append(terminateObserver)
    }

    private static func anyWindowVisible(excluding closing: ObjectIdentifier?) -> Bool {
        guard !NSApp.isHidden else { return false }
        return NSApp.windows.contains { window in
            ObjectIdentifier(window) != closing && window.level == .normal && window.isVisible
                && !window.isMiniaturized && window.occlusionState.contains(.visible)
        }
    }
    #endif

    /// Keep Open fresh. The control-plane stream (below) is the primary source of *latency* — a
    /// status or approval change lands on its row the moment the event arrives — but its payload is
    /// a slim summary, so the fields only the list query returns (the preview line, tags, pin,
    /// background count) come from the list's conditional delta read (`OpenListReader`).
    ///
    /// That read used to run every 4 s whatever the stream said, because no event covered those
    /// fields. The stream now declares the `list_changed` hint (`ControlStreamURL`), and the server
    /// sends `sessions.list_changed` whenever anything the Open list draws may have moved
    /// (docs/realtime-control-plane-stream.md §4.8), so with the stream live the list is read on a
    /// hint and otherwise once a minute, the safety read for a hint that was lost.
    ///
    /// Each tick also checkpoints the focused console to disk regardless, so a crash/quit loses
    /// at most a few seconds of the open transcript.
    ///
    /// When a tick reads is OrbitKit's `AppPoll` (docs/list-freshness-design.md §4): with the stream
    /// live, a hint's read (a burst merged into one, a second after its first hint) and a minute's
    /// safety read; with it down, 4 → 8 → 16 → 30 s between reads; the floors behind it every 4 s,
    /// each behind its own gate (`pollFloors`); nothing at all while the app cannot be seen — the
    /// loop sleeps until `setAppVisible` wakes it, and the read it owes then is the Open list alone;
    /// and while that read fails (offline), the floors wait too.
    func startPolling() {
        guard pollTask == nil else { return }
        beginOpenListRound()
        startControlPlane()
        // The always-mounted drawer or sidebar performs the initial Workspace + Runner load. Start the
        // lightweight refresh one interval later instead of duplicating that request.
        runnerSnapshotRefreshNotBefore = Date().addingTimeInterval(Self.runnerSnapshotRefreshInterval)
        let poll = AppPoll(readOpenList: { [weak self] in await self?.loadSessions() ?? false },
                           readFloors: { [weak self] in await self?.pollFloors() })
        appPoll = poll
        pollTask = Task { @MainActor [weak self] in
            // A restored-token launch sets `signedIn` in `init` without going through `login()`, so
            // `user` is nil or the launch snapshot's copy — read it once so the account footer shows
            // the real name and the preferences are this run's. A failed read keeps what is there.
            if let self, let me = try? await self.api?.me() { self.assignIfChanged(\.user, me); self.rememberUiLanguage() }
            while !Task.isCancelled {
                guard let self else { return }
                await poll.tick(at: Date(), visible: self.appVisible, live: self.controlPlaneLive)
                self.consoleRegistry?.flush(self.focusedConsoleSessionID)
                await self.pollSleep(until: poll.nextWake(visible: self.appVisible, live: self.controlPlaneLive))
            }
        }
    }

    /// The lists that ride the app's tick, behind the Open list's read: each keeps its own cadence.
    private func pollFloors() async {
        await refreshRunnerSnapshotIfDue()
        // The control stream has no purge event, and a Completed / Trash cold route is
        // absent from Open by definition. Refresh only that one focused fallback so a
        // remote lifecycle change or permanent deletion cannot leave a ghost console.
        await refreshFocusedSessionDetailIfNeeded()
        await refreshAccountsIfDue()
        await watches?.refreshIfDue(live: controlPlaneLive)
        await ownerRequests?.refreshIfDue(live: controlPlaneLive)
        await refreshScheduledIfDue()
        await projects?.refreshIfDue(live: controlPlaneLive)
        managedRunner?.followTeamMachine(in: agents?.runnerRows ?? [])
        await managedRunner?.refreshIfDue()
    }

    /// Sleep until `wake`, or — with none, while the app cannot be seen — until `setAppVisible`
    /// cancels the sleep. Cancelling the poll itself ends it as well.
    private func pollSleep(until wake: Date?) async {
        let seconds = wake.map { max(0, $0.timeIntervalSinceNow) } ?? 3_600
        let sleeper = Task { _ = try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000)) }
        pollSleeper = sleeper
        await withTaskCancellationHandler {
            await sleeper.value
        } onCancel: {
            sleeper.cancel()
        }
        pollSleeper = nil
    }

    /// The cadence the owner requests and the schedules ride without the stream: the watch list's
    /// (`WatchesModel.refreshIfDue`, whose floor counts from its last read, nudged or not).
    private static let watchesRefreshInterval: TimeInterval = 30

    /// The schedules' floor: no event names them, so they ride the watches' cadence; the drawer's count
    /// is what it keeps true while the page is not showing.
    private var scheduledRefreshNotBefore = Date.distantPast

    private func refreshScheduledIfDue(now: Date = Date()) async {
        guard now >= scheduledRefreshNotBefore, let scheduled else { return }
        scheduledRefreshNotBefore = now.addingTimeInterval(
            controlPlaneLive ? PollSchedule.liveFallback : Self.watchesRefreshInterval)
        await scheduled.load()
    }

    /// One schedule's detail panel, over the Scheduled page, from anywhere: a change line's Open, a scheduled
    /// task's card, a push that names the schedule.
    #if os(macOS)
    /// A file an agent put in Drive, opened where it lives with it selected (a transfer card's "Show in
    /// Drive", `DriveTransferCardView`).
    func revealDocument(_ entryID: String) {
        guard let drive else { return }
        selectedSection = .drive
        Task { await drive.reveal(entryID: entryID) }
    }
    #endif

    func openSchedule(_ id: String) {
        settingsPresented = false
        selectedSection = .scheduled
        nav.path = []
        scheduled?.draftPanel = nil
        scheduled?.changeDraft = nil
        scheduled?.inspectedFromChat = false
        scheduled?.inspectedID = id
    }

    /// Show a scheduled run's session in the Scheduled column (Run now, Open run ›): on the
    /// Scheduled stack on iOS, in the Mac's detail column on macOS.
    func showScheduleRun(_ scheduleID: String, runID: String) {
        #if os(iOS)
        selectedScheduleColumn = ScheduleColumnAddress(scheduleID: scheduleID, runID: runID)
        #else
        scheduled?.showRun(scheduleID, runID: runID)
        #endif
    }

    /// A schedule's name in a Scheduled chat's change line (board scheduled-chat 01 part 4 ③): in a column the
    /// schedule opens beside the chat; in a sheet the chat folds and the schedule's own sheet opens with ‹ Chat.
    func openScheduleFromChat(_ id: String) {
        let chat = scheduledChat
        #if os(macOS)
        // One right-hand column (design D2, owner 2026-12-13): the schedule takes the chat's place, as over the page.
        let presentation: ScheduledChatLogic.Presentation = chat?.asSheet == true ? .sheet : .overlay
        #else
        let presentation: ScheduledChatLogic.Presentation = chat?.asSheet == true ? .sheet
            : chat?.scheduledOverlay == true ? .overlay : .column
        #endif
        runScheduledChatSteps(ScheduledChatLogic.nameTapped(id, presentation: presentation))
    }

    /// ‹ Chat on a schedule's sheet: back to the conversation it was opened from.
    func backToScheduledChat() {
        runScheduledChatSteps(ScheduledChatLogic.backToChat())
    }

    /// One sheet shows at a time on a phone: each step that takes one away waits for it to go.
    private func runScheduledChatSteps(_ steps: [ScheduledChatLogic.Step]) {
        Task { @MainActor [weak self] in
            for step in steps {
                guard let self else { return }
                switch step {
                case .closeChat:
                    scheduledChat?.close()
                    try? await Task.sleep(nanoseconds: 350_000_000)
                case .openChat:
                    scheduledChat?.reopenScheduled()
                case .openSchedule(let id, let backToChat):
                    scheduled?.draftPanel = nil
                    scheduled?.changeDraft = nil
                    scheduled?.inspectedFromChat = backToChat
                    scheduled?.inspectedID = id
                case .closeSchedule:
                    scheduled?.inspectedID = nil
                    scheduled?.inspectedFromChat = false
                    try? await Task.sleep(nanoseconds: 350_000_000)
                }
            }
        }
    }

    /// Open the scheduled run's session in its workspace.
    func openScheduleRun(sessionID: String) {
        scheduled?.inspectedID = nil
        scheduled?.draftPanel = nil
        scheduled?.changeDraft = nil
        route(to: .session(sessionID))
    }

    /// `orbit://owner-request/<id>`, a push's "Provide key"/"Answer", a reminder's tap: the
    /// conversation that asked, landed on that request's row. The doors carry only the request's
    /// id, so a request the account's lists do not hold yet is read first.
    func openOwnerRequest(_ id: String) {
        settingsPresented = false
        guard let ownerRequests else { return }
        if let request = ownerRequests.request(id) {
            open(ownerRequest: request)
            return
        }
        Task { @MainActor [weak self, weak ownerRequests] in
            guard let self, let request = await ownerRequests?.read(id) else { return }
            self.open(ownerRequest: request)
        }
    }

    /// The one navigation every owner-request door takes: the conversation that asked
    /// (`askedBySessionId`), told first which request's row to land on so the read that mounts it
    /// spends the press.
    private func open(ownerRequest: OwnerRequest) {
        let sessionID = PublicID.toPublic(ownerRequest.askedBySessionId)
        consoleRegistry?.model(for: sessionID, agentID: agentID(for: sessionID))
            .focus(ownerRequestID: ownerRequest.id)
        route(to: .session(sessionID))
    }

    /// Arm the console to scroll to one pending owner request and fetch it right away if the account's
    /// list does not hold it yet, so opening a session row or toast that says it is waiting on a key or
    /// decision never lands on an empty transcript waiting for the next poll floor.
    private func focusConsoleOnOwnerRequest(sessionID: String, agentID: String?, requestID: String) {
        consoleRegistry?.model(for: sessionID, agentID: agentID)
            .focus(ownerRequestID: requestID)
        if let ownerRequests, ownerRequests.request(requestID) == nil {
            Task { @MainActor [weak ownerRequests] in
                _ = await ownerRequests?.read(requestID)
            }
        }
    }

    /// When a conversation opens and its session row says an owner request is pending that this client
    /// has not loaded yet, read the owner-requests list now rather than waiting for the safety floor.
    func ensureOwnerRequestsLoaded(for sessionID: String) async {
        guard let ownerRequests, let session = session(id: sessionID) else { return }
        let missingNamed = session.ownerRequests?.contains(where: { ownerRequests.request($0.ownerRequestId) == nil }) == true
        let missingWaiting = session.waitingKind == .ownerRequest
            && OwnerRequests.oldestPending(ownerRequests.known, sessionID: sessionID) == nil
        guard missingNamed || missingWaiting else { return }
        await ownerRequests.load()
    }

    /// The runners a page just read (`RunnersModel.onRead`) are the tick's runner snapshot too, so the
    /// tick's own read waits a whole interval after them.
    private func adoptRunnerRows(_ rows: [Runner]) {
        agents?.adoptRunnerSnapshot(rows)
        managedRunner?.followTeamMachine(in: rows)
        runnerSnapshotRefreshNotBefore = Date().addingTimeInterval(Self.runnerSnapshotRefreshInterval)
    }

    /// Claim one Runner refresh when the shared poll reaches the 15s gate. The claim is recorded
    /// before awaiting so a re-entrant UI task cannot start a duplicate request; cancellation rides
    /// the parent `pollTask`, which logout already cancels.
    private func refreshRunnerSnapshotIfDue(now: Date = Date()) async {
        guard now >= runnerSnapshotRefreshNotBefore, let agents else { return }
        runnerSnapshotRefreshNotBefore = now.addingTimeInterval(Self.runnerSnapshotRefreshInterval)
        await agents.refreshRunnerSnapshot()
    }

    // MARK: control-plane stream (GET /api/events)

    private func startControlPlane() {
        guard controlTask == nil, baseURL != nil else { return }
        controlTask = Task { @MainActor [weak self] in await self?.runControlPlane() }
    }

    /// Force the control-plane stream to reconnect now — called when the app returns to the
    /// foreground, where a socket suspended in the background can be dead but not yet erroring
    /// (the watchdog would catch it, but a relaunch is immediate). No-op when signed out.
    func kickControlPlane() {
        guard controlTask != nil else { return }
        beginOpenListRound()
        controlTask?.cancel()
        controlTask = nil
        controlPlaneLive = false
        startControlPlane()
    }

    /// The always-on control-plane consume loop: one per-user SSE stream carries lifecycle /
    /// status / approval / background events for ALL sessions, replacing the poll as the driver
    /// of the list, badges and notifications (docs/realtime-control-plane-stream.md §5.2).
    ///
    /// Freshness model — "snapshot + follow" (§4.5): on every (re)connect, one REST snapshot
    /// rebuilds the derived list state; after that each control event triggers a coalesced
    /// `loadSessions()` (200ms window). Reusing the snapshot path for event application keeps a
    /// single source of truth for row shape, grouping, badges AND the notification diff — a
    /// field-level upsert can come later if event volume ever warrants it.
    ///
    /// The reconnect rules are OrbitKit's `ControlPlaneLoop` (§4 R4): healthy only once a message
    /// arrives, every wait jittered, and a 401 refreshes the session and connects again instead of
    /// stopping the stream for good. A 404 — a server without the stream — leaves polling in charge.
    private func runControlPlane() async {
        guard let baseURL, let api else { return }
        let stream = URLSessionControlStream(baseURL: baseURL, account: api.account,
                                             token: { [tokenStore] in await tokenStore.tokenAsync(for: baseURL) })
        let loop = ControlPlaneLoop(stream: stream,
                                    refreshSession: { await api.refreshSession() },
                                    sleep: { [weak self] ms in await self?.sleepMs(ms) })
        await loop.run { [weak self] signal in
            guard let self else { return }
            switch signal {
            case .live:
                self.controlPlaneLive = true
                self.appPoll?.streamChanged()
                await self.reconcileOnConnect()
            case .event(let ev):
                self.apply(ev)
            case .down:
                self.controlPlaneLive = false
                self.appPoll?.streamChanged()
                // Down, the Open list is read on the stream-down ramp rather than the minute's.
                self.pollSleeper?.cancel()
            }
        }
        controlPlaneLive = false
    }

    /// What a (re)connect reads (§4 R4). The stream has no replay, so whatever it missed while down
    /// has to be read again — but only the Open list, by its conditional read, and what is on screen.
    /// A connection used to re-read every library the app holds, 12–20 requests, and a proxy that
    /// accepted and dropped the stream every second turned that into thousands a minute.
    ///
    /// A connection made while the app cannot be seen reads nothing (§4 R3): the Open list is owed to
    /// the poll as a hint, and the rest is aligned once, when the app is shown — with whatever is on
    /// screen then.
    private func reconcileOnConnect() async {
        guard appVisible else {
            appPoll?.hint(version: nil, at: Date())
            VisibilityGate.app.read("app.reconnect") { [weak self] in
                Task { await self?.alignOnScreenAfterConnect() }
            }
            return
        }
        appPoll?.noteOpenRead(at: Date())
        await loadSessions()   // rebuild from snapshot, then follow
        await alignOnScreenAfterConnect()
    }

    /// What a connection reads besides the Open list: what is on screen, and the libraries that never loaded.
    private func alignOnScreenAfterConnect() async {
        await refreshFocusedSessionDetailIfNeeded()
        // The tasks the console on screen draws in its card.
        nudgeCreatedTasks()
        // The sidebar's workspaces and their machines; the whole library only when it never loaded
        // (an offline launch, whose landing this reload then resolves).
        if let agents, agents.loadState.hasLoaded, !agents.loadState.lastLoadFailed {
            Task { await agents.reloadWorkspaces() }
        } else {
            scheduleLibraryRefresh(.agents)
        }
        // The Tasks page, only while it is the one on screen (`TasksModel.refresh`).
        scheduleLibraryRefresh(.tasks)
        // `wiki.changed` has no replay either: re-read what the Wiki shows while it is on screen, and
        // otherwise only its spaces — the drawer's number, which is on screen beside every section.
        if selectedSection == .wiki {
            if let wiki { Task { await wiki.reloadLoaded() } }
            if let wikiChat { Task { await wikiChat.reloadLoaded() } }
        } else if selectedSection == .drive, let driveChat {
            Task { await driveChat.reloadLoaded() }
        } else if selectedSection == .scheduled, let scheduledChat {
            Task { await scheduledChat.reloadLoaded() }
        } else if let wiki, wiki.spacesState.hasLoaded {
            Task { await wiki.loadSpaces() }
        }
        // Nor has `folder.changed`: a workspace's list draws its folders, and the Move panel offers them.
        Task { await loadSessionFolders() }
        // Runners has neither push nor poll: a list that failed while offline
        // would otherwise stay on its error until someone pulls to refresh.
        if let runners, runners.loadState.lastLoadFailed {
            Task { await runners.load() }
        }
        // Each page poll on screen reads once, for whatever the gap kept from it (`ViewPoll`).
        lifecycleHints &+= 1
        projectHints &+= 1
    }

    /// Route one control event to the cheapest thing that makes it visible.
    ///
    /// Originally every event — whatever it was about — nudged a full `GET /sessions` refresh. That
    /// cost scales with how much is happening at once, so a handful of sessions running together
    /// held the app at one whole-list fetch, decode and re-render per coalescing window, and an
    /// agent filing a burst of tasks dragged the session list through it too.
    ///
    /// Two rules fix that. Library events only reload the model that owns them (mirroring web's
    /// `groupsFor`), because nothing else does — the agent list, notably, was otherwise fetched once
    /// at launch, so an agent created elsewhere (a teammate's browser, an MCP `agent_create`) never
    /// showed up until the app was relaunched. And the two high-volume session families carry the
    /// authoritative row state in their payload, so they're applied in place — this is the
    /// field-level upsert `ControlSessionSummary` was shaped for (decision Q2). Anything else still
    /// nudges the snapshot: either a row is leaving Open, or the field that changed isn't on the
    /// event. The `sessions.list_changed` hint, read by the poll in `startPolling`, covers those
    /// slim-payload gaps, with the poll's minute read behind it.
    ///
    /// Which list an event is about is OrbitKit's `ControlEventRoute` (docs/list-freshness-design.md
    /// §4 R5): only the routes that say so read the Open list, and a type this client does not know
    /// reads nothing — `watch.changed`, `project.criteria_decisions.changed` and the Mac's
    /// `folder.changed` used to fall through to a whole Open-list read.
    private func apply(_ ev: ControlEvent) {
        switch ev.type {
        // A watch's target may have moved with this row, and no event names watches: refetch soon.
        case .sessionCreated, .sessionUpdated, .sessionEnded, .approvalRequested, .approvalResolved, .taskChanged:
            watches?.nudge()
        default:
            break
        }
        // A reviewer's own conversation moving can end the review of another row (contract §5 N5):
        // that run's row says "Under review" until then, and nothing names it, so read the list again.
        switch ev.type {
        case .sessionCreated, .sessionUpdated, .sessionEnded:
            if sessions.contains(where: { $0.confirmationUnderReview?.reviewerSessionId == ev.sessionId }) {
                scheduleControlRefresh()
            }
        default:
            break
        }
        // A project's lanes move when one of its tasks does, and an owner item rides the approval
        // count, so a loaded index refetches shortly after either.
        switch ev.type {
        case .taskChanged, .taskListChanged, .approvalRequested, .approvalResolved:
            nudgeProjects()
        default:
            break
        }
        // A GitHub workspace's clone (docs/github-workspace-design.md §5.4): git's percentage is drawn from what is heard
        // here and read from nothing else, so a percentage alone reads nothing again. A state that moved is what the
        // server stored: the open conversations of that workspace read their detail again, and the lists below.
        if let (workspaceID, clone) = WorkspaceClone.event(type: ev.type.rawValue, data: ev.data,
                                                           envelopeAgentID: ev.agentId) {
            guard cloneLedger.hear(workspaceID, clone) else { return }
            whenSeen("clone:\(workspaceID)") { $0.consoleRegistry?.cloneStateMoved(workspaceID: workspaceID) }
        }
        switch ControlEventRoute.of(ev) {
        // A task event carries the changed row ids. Fold those exact rows into the loaded page;
        // only an explicit coarse invalidation (or an older/malformed payload) needs a snapshot.
        case .tasks:
            // The focused session may have just created the task, or one its card draws moved.
            nudgeCreatedTasks()
            guard let changed = ev.payload(ControlTaskChanged.self),
                  // A legacy server sends only taskId and has no /tasks/:id/row route. Treat that
                  // wire shape as a coarse nudge so a new app remains correct against an older
                  // self-hosted deployment instead of reading the route's 404 as task deletion.
                  changed.canRefreshIncrementally else {
                scheduleLibraryRefresh(.tasks)
                return
            }
            let ids = Set(changed.effectiveTaskIds)
            guard !ids.isEmpty else {
                scheduleLibraryRefresh(.tasks)
                return
            }
            scheduleTaskRefresh(ids)
        // Workspace runner/enabled changes alter the server's Ready predicate for every assigned
        // task. Agent edits are low-frequency and do not carry that affected set, so reconcile the
        // task page once as well as the agent/session surfaces. A provider-default-only nudge from
        // ordinary session creation explicitly opts out; older servers omit the flag and retain
        // the conservative refresh behavior.
        case .agents:
            scheduleLibraryRefresh(.agents)
            if ev.payload(ControlAgentChanged.self)?.affectsTaskRows != false {
                scheduleLibraryRefresh(.tasks)
                scheduleControlRefresh()
            }
        // A project changed — including its title or progress — so refresh its summaries.
        case .projects:
            nudgeProjects()
        // A loosening criteria edit was held for the owner, or the owner decided one. The event names
        // the project: its conversations' decision cards are read again, and its summary with them.
        // It moves no session row.
        case .projectDecisions(let projectID):
            whenSeen("criteria-decisions:\(projectID ?? "*")") {
                $0.consoleRegistry?.criteriaDecisionsChanged(projectID: projectID)
            }
            nudgeProjects()
        // The server named a watch: made, edited, paused, resumed, stopped, matched, expired, ended,
        // or a delivery of it delivered or dead-lettered (docs/watch-contract.md §8.1). The watch
        // list is what moved, and the only thing read.
        case .watches:
            watches?.changed()
        // A wiki space changed — a proposal filed, ops decided, a binding moved. The event names the
        // space and nothing else, so the loaded Wiki re-reads what it shows (the drawer's number
        // included). It moves no session row: falling through to the snapshot below would be the web's
        // `groupsFor` default of `['sessions']`, a list refetch for an event about something else.
        // A write to the drive committed, or an agent's directory sync moved: what Drive has loaded.
        case .drive(let syncs):
            if syncs {
                drive?.nudge(syncs: true)
            } else {
                whenSeen("drive") {
                    $0.drive?.nudge(syncs: false)
                    // A Drive chat's write: its change cards and the list's marks are read again.
                    $0.driveChat?.nudge()
                }
            }
        case .wiki:
            whenSeen("wiki") {
                $0.wiki?.nudge()
                // A card made, replaced or pressed, or its rewrite moving (contract `chat.realtime`).
                $0.wikiChat?.nudge()
            }
        // A folder was created, renamed or deleted, here or on another device: re-read the library
        // the Move panel lists (docs/session-folders-move-design.md §5.6). The event names the folder
        // and nothing else, and a session moved between folders is a `session.updated` of its own,
        // so this refetches no list.
        case .folders:
            whenSeen("folders") { app in Task { await app.loadSessionFolders() } }
        // AgentsModel.load() fetches the provider catalog with the list; provider edits do not
        // change task-row membership or live overlays.
        case .providers:
            scheduleLibraryRefresh(.agents)
            scheduleControlRefresh()
            // A shared pool's people are told of every change to it — a key going in, a rule — so a
            // pool page that is open shows it. Read only once Machines & models has asked for the list —
            // and the account's own keys likewise, which only that page reads.
            whenSeen("providers") { app in
                if app.sharedPools?.loadState.hasLoaded == true {
                    Task { await app.sharedPools?.load() }
                }
                if app.agents?.ownKeysState.hasLoaded == true {
                    Task { await app.agents?.loadOwnKeys() }
                }
            }
        case .sessionRow:
            if ev.type == .sessionUpdated {
                noteSessionUpdated(ev.sessionId)
            }
            if let console = consoleRegistry?.existing(ev.sessionId) {
                Task { await console.refreshPermissionMode() }
            }
            if let summary = ev.payload(ControlSessionSummary.self) {
                // Progress comes from the sidebar read rather than the session summary. Include
                // a former member too, so removing its relation refreshes that project at once.
                if summary.projectMembership.flatMap({ $0 }) != nil
                    || sessions.contains(where: { $0.id == summary.id && $0.projectMembership != nil }) {
                    nudgeProjects()
                }
                // A row the Completed / Trash list on screen holds moved — renamed, or brought back to
                // Open — so that list reads again (`lifecycleHints`).
                if agents?.agentSessions.contains(where: { $0.id == summary.id }) == true {
                    lifecycleHints &+= 1
                }
                // Session state is the authority for a task row's running/queued overlays. The
                // summary names that task on current servers, so starting, claiming and settling a
                // run update one lightweight row instead of waiting for the minute reconciliation.
                if let taskID = summary.taskId {
                    scheduleTaskRefresh([taskID])
                    nudgeCreatedTasks(taskID: taskID)
                }
                // A session row announcing an owner request this device does not hold yet: refresh
                // promptly even before `owner_requests.changed` ticks (or on an older server).
                if let requests = summary.ownerRequests.flatMap({ $0 }),
                   requests.contains(where: { ownerRequests?.request($0.ownerRequestId) == nil }) {
                    ownerRequests?.changed()
                } else if summary.waitingKind == .ownerRequest,
                          ownerRequests.map({ OwnerRequests.oldestPending($0.known, sessionID: summary.id) == nil }) == true {
                    ownerRequests?.changed()
                }
                if mergeSessionSummary(summary) { return }
            }
            scheduleControlRefresh()
        case .approvalRow:
            if let approval = ev.payload(ControlApproval.self),
               mergePendingApprovals(sessionID: ev.sessionId, pending: approval.pendingApprovals,
                                     waitingKind: approval.waitingKind) {
                return
            }
            scheduleControlRefresh()
        // The row is leaving Open, and this event carries the one field that says why. Membership
        // still decides the list, so the refresh runs either way — but a departure the server
        // attributes to a hand filing is marked first, so the snapshot it brings back doesn't read
        // the row's absence as a run finishing (`SessionDelta.announcesFinish`). Without this, a
        // session completed in a browser announced itself as finished on every other client.
        case .sessionLeft:
            let ended = ev.payload(ControlSessionEnded.self)
            let finished = ended?.workFinished ?? SessionDelta.announcesFinish(endReason: ended?.endReason)
            if ended?.released == true && finished {
                finishedDepartures.insert(ev.sessionId)
            } else if !finished {
                filedSessions.insert(ev.sessionId)
            }
            // It joins Completed or Trash: a list of those on screen reads again.
            lifecycleHints &+= 1
            scheduleControlRefresh()
        // session.error / background.task (fields the payload doesn't carry).
        case .openList:
            scheduleControlRefresh()
        // The Open list may read differently: the poll reads it once for a burst, a second after the
        // first hint, and wakes for it now. A version this connection already told moves nothing.
        case .listHint(let version):
            if appPoll?.hint(version: version, at: Date()) == true { pollSleeper?.cancel() }
        // A tag was made, renamed, recolored or deleted: the library the picker and the chips read,
        // and the Open list, whose rows draw a tag's name and color.
        case .tags:
            whenSeen("tags") { app in Task { await app.loadSessionTags() } }
            scheduleControlRefresh()
        // The translator started or stopped being skipped: the composer's language tag reads the account's
        // `translationUnavailableUntil`, so the account is read again.
        case .account:
            whenSeen("account") { app in
                Task { @MainActor [weak app] in
                    if let app, let me = try? await app.api?.me() { app.assignIfChanged(\.user, me); app.rememberUiLanguage() }
                }
            }
        // One of the account's owner requests was filed, answered, declined, withdrawn or expired
        // (docs/realtime-control-plane-stream.md §4.9): re-read the requests, never the Open list.
        case .ownerRequests(let version):
            ownerRequests?.changed(version: version)
        // The reserved `notification` channel, and any type this client does not know: nothing to read.
        case .nothing:
            break
        }
    }

    /// A project's summaries may have moved: the projects list refetches shortly (`ProjectsModel.nudge`),
    /// and every page polling a project reads on its hint (`projectHints`).
    private func nudgeProjects() {
        projects?.nudge()
        projectHints &+= 1
    }

    /// A read an event asks for (§4 R3): made now while the app can be seen; while it cannot, owed
    /// under `key` — one read however many events ask — and made once when it is shown again.
    private func whenSeen(_ key: String, _ read: @escaping (AppModel) -> Void) {
        VisibilityGate.app.read("app.\(key)") { [weak self] in
            guard let self else { return }
            read(self)
        }
    }

    /// A row saying "Under review" stops saying it when its review's window runs out, which nothing on
    /// the server announces (contract §5 N5): the window is read, never swept. So the list reads again
    /// a second after the earliest such row is due — web's `reviewDueAt` effect.
    private func scheduleReviewDueRefresh(_ list: [Session]) {
        let due = list.compactMap { $0.confirmationUnderReview.flatMap { $0.dueAt.flatMap(RelativeTime.parse) } }.min()
        guard due != reviewDueAt else { return }
        reviewDueAt = due
        reviewDueTask?.cancel()
        reviewDueTask = nil
        guard let due else { return }
        let wait = max(0, due.timeIntervalSinceNow + 1)
        reviewDueTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
            guard !Task.isCancelled, let self else { return }
            self.reviewDueAt = nil
            self.scheduleControlRefresh()
        }
    }

    /// Fold a `session.created` / `session.updated` summary into the row already on hand. Returns
    /// false when only the list query can answer the change (`OpenRowChange.merging` says when), and
    /// the caller should nudge a refresh.
    private func mergeSessionSummary(_ summary: ControlSessionSummary) -> Bool {
        patchSessionProjectRelation(summary)
        let merged = applySessionRow(OpenRowChange.merging(summary, into: sessions))
        patchCoordinatorHandoff(summary)
        return merged
    }

    /// The coordinator handoff (docs/coordinator-handoff.md) on every loaded copy of the row, by the
    /// project relation's rule: the outgoing coordinator leaves Open as its handoff completes, and its
    /// open console still has to show the banner that leads to the successor. A row held nowhere is
    /// read again when a console has it open.
    private func patchCoordinatorHandoff(_ summary: ControlSessionSummary) {
        guard summary.coordinatorHandoff != nil || summary.coordinatorHandoffReceived != nil else { return }
        if let index = sessions.firstIndex(where: { $0.id == summary.id }) {
            let merged = sessions[index].applyingCoordinatorHandoff(summary)
            if merged != sessions[index] { applySessionRow(.replace(index: index, row: merged)) }
        }
        if let cached = sessionDetails.resolve(summary.id) {
            sessionDetails.store(cached.applyingCoordinatorHandoff(summary))
        } else if consoleRegistry?.existing(summary.id) != nil {
            let id = summary.id
            whenSeen("unlisted-session:\(id)") { $0.refreshUnlistedSession(id, adoptingAgent: false) }
        }
    }

    /// Relation metadata has a different membership rule from run/lifecycle state: a Project can
    /// rotate away from or delete a coordinator while that Session lives in Completed/Trash. Patch
    /// every loaded copy before the ordinary Open-only summary gate, using the payload's
    /// absent/null/value distinction so an older server preserves rather than clears the relation.
    private func patchSessionProjectRelation(_ summary: ControlSessionSummary) {
        guard summary.projectId != nil || summary.projectTitle != nil || summary.projectMembership != nil else { return }
        if let index = sessions.firstIndex(where: { $0.id == summary.id }) {
            let merged = sessions[index].applyingProjectRelation(summary)
            if merged != sessions[index] { applySessionRow(.replace(index: index, row: merged)) }
        }
        if let cached = sessionDetails.resolve(summary.id) {
            sessionDetails.store(cached.applyingProjectRelation(summary))
        }
        agents?.applyProjectRelation(summary)
    }

    /// Same, for `approval.requested` / `approval.resolved` — the event carries the authoritative
    /// pending count, which is all a row needs to switch between the spinner and the amber
    /// needs-you cue (and to move the badge). False when the row isn't loaded.
    ///
    /// The kind comes with the count and replaces the row's, because the event's number is the
    /// whole total: the one that answers an owner confirmation arrives with a count and no kind,
    /// and a row left saying "Waiting for your confirmation" would be pointing at a card that is
    /// gone.
    private func mergePendingApprovals(sessionID: String, pending: Int,
                                       waitingKind: SessionWaitingKind?) -> Bool {
        applySessionRow(OpenRowChange.settingPendingApprovals(sessionID: sessionID, pending: pending,
                                                              waitingKind: waitingKind, in: sessions))
    }

    /// The owner-level lists a control event can dirty, each backed by its own model.
    enum LibraryTarget: Hashable, Sendable { case agents, tasks }

    /// Request a full target snapshot. This is reserved for reconnect (the control stream has no
    /// replay), coarse/legacy events and task-list structure changes; ordinary task events use the
    /// id path below.
    private func scheduleLibraryRefresh(_ target: LibraryTarget) {
        guard libraryRefreshQueue.enqueueFull(target) else { return }
        startLibraryRefreshDrain()
    }

    /// Queue exact changed task rows. A Set collapses repeated task events within a turn and while
    /// the previous network read is in flight.
    private func scheduleTaskRefresh(_ ids: Set<String>) {
        var shouldStart = false
        for id in ids {
            shouldStart = libraryRefreshQueue.enqueueChanged(id, for: .tasks) || shouldStart
        }
        if shouldStart { startLibraryRefreshDrain() }
    }

    /// Strict single-flight with trailing-edge drain. `take()` clears only the work already seen;
    /// an event that arrives during either awaited load remains pending for the next pass.
    ///
    /// While the app cannot be seen the queue only gathers (§4 R3): the drain is owed, and on the way
    /// back one pass reads what every event meanwhile asked for.
    private func startLibraryRefreshDrain() {
        guard appVisible else {
            whenSeen("library") { $0.startLibraryRefreshDrain() }
            return
        }
        guard libraryRefreshTask == nil else { return }
        libraryRefreshGeneration &+= 1
        let generation = libraryRefreshGeneration
        libraryRefreshTask = Task { @MainActor [weak self] in
            guard let self else { return }
            while !Task.isCancelled, self.libraryRefreshGeneration == generation {
                do { try await Task.sleep(nanoseconds: 200_000_000) }
                catch { break }
                guard self.libraryRefreshGeneration == generation else { break }
                // Hidden since it was asked: what is queued waits for the app to be shown.
                guard self.appVisible else {
                    self.whenSeen("library") { $0.startLibraryRefreshDrain() }
                    break
                }

                let pass = self.libraryRefreshQueue.take()
                if pass.fullTargets.contains(.agents) {
                    await self.agents?.load()
                    guard self.libraryRefreshGeneration == generation else { break }
                    // A launch that couldn't reach the server left the landing open; this reload —
                    // the reconnect path — is what finally answers it.
                    self.resolveDefaultLanding()
                }
                if pass.fullTargets.contains(.tasks) {
                    await self.tasks?.refresh()
                } else {
                    let ids = pass.changedIDs(for: .tasks)
                    if !ids.isEmpty {
                        await self.tasks?.refreshChangedTasks(ids)
                    }
                }
                guard self.libraryRefreshGeneration == generation else { break }

                if !self.libraryRefreshQueue.finishPass() { break }
            }
            if self.libraryRefreshGeneration == generation { self.libraryRefreshTask = nil }
        }
    }

    /// Coalesce event-driven refreshes: a burst of control events (a turn ending fires STATUS +
    /// TURN_END back-to-back) folds into one list fetch. Only events `apply` can't upsert in place
    /// reach here, and this is a whole-list fetch + re-render, so the window matches web's 500ms
    /// rather than the old 200ms — with several sessions running, that alone was up to five
    /// full refreshes a second.
    ///
    /// While the app cannot be seen nothing is read (§4 R3): the read is owed to the poll as a hint,
    /// which makes the one conditional Open-list read when the app is shown, the floors behind it.
    private func scheduleControlRefresh() {
        guard appVisible else {
            appPoll?.hint(version: nil, at: Date())
            return
        }
        controlRefreshPending = true
        guard controlRefreshTask == nil else { return }
        controlRefreshGeneration &+= 1
        let generation = controlRefreshGeneration
        controlRefreshTask = Task { @MainActor [weak self] in
            guard let self else { return }
            while !Task.isCancelled, self.controlRefreshGeneration == generation {
                do { try await Task.sleep(nanoseconds: 500_000_000) }
                catch { break }
                guard self.controlRefreshGeneration == generation else { break }
                self.controlRefreshPending = false
                // Hidden since it was asked: the poll owes the read instead.
                guard self.appVisible else {
                    self.appPoll?.hint(version: nil, at: Date())
                    break
                }
                // This read answers the hints before it, and the poll's minute read counts from it.
                self.appPoll?.noteOpenRead(at: Date())
                await self.loadSessions()
                guard self.controlRefreshGeneration == generation else { break }
                // A missing Open row is ambiguous: it may be the same stable Completed detail, or
                // a cross-client Complete / Trash / purge transition. Resolve the focused cached
                // row exactly after the control-driven snapshot rather than trusting absence.
                await self.refreshFocusedSessionDetailIfNeeded()
                if !self.controlRefreshPending { break }
            }
            if self.controlRefreshGeneration == generation { self.controlRefreshTask = nil }
        }
    }

    /// Refresh the one exact-detail fallback currently driving a console. Loaded list rows remain
    /// the primary snapshot and need no extra request. Stable cold Completed / Trash consoles cost
    /// at most one bounded GET per poll tick; control events refresh them immediately. A 404 is an
    /// authoritative remote purge, so remove the fallback and close its now-nonexistent console.
    ///
    /// The session Scheduled's column draws is read here too, its first read included: the server
    /// keeps a scheduled run's session out of every list, so no row ever brings its record.
    func refreshFocusedSessionDetailIfNeeded() async {
        let column = focusedConsoleSessionID == nil && selectedSection == .scheduled ? scheduledColumnSessionID : nil
        guard let id = focusedConsoleSessionID ?? column,
              let api,
              (column != nil && sessionDetails.resolve(id) == nil) || sessionDetails.needsExactRefresh(
                id,
                preferring: sessions,
                agents?.agentSessions ?? []
              ),
              sessionDetailRefreshes.insert(id).inserted else { return }
        let generation = apiGeneration
        defer { sessionDetailRefreshes.remove(id) }

        do {
            let resolved = try await api.session(id)
            // An instance switch can complete while the old request is in flight. Never feed that
            // response into the newly configured instance's cache or console registry.
            guard apiGeneration == generation, self.api === api else { return }
            sessionDetails.store(resolved)
            consoleRegistry?.existing(id)?.adoptServerSnapshot(resolved)
        } catch APIError.http(let status, _) where status == 404 {
            guard apiGeneration == generation, self.api === api else { return }
            // The column keeps its console: its run is still on the page, only the session is gone.
            if column == nil { discardMissingSession(id) }
        } catch APIError.unauthorized {
            guard apiGeneration == generation, self.api === api else { return }
            logout()
        } catch {
            // Transient failure: retain the last authoritative detail and retry on the next tick.
        }
    }

    private func sleepMs(_ ms: Int) async {
        try? await Task.sleep(nanoseconds: UInt64(ms) * 1_000_000)
    }

    /// The session whose console is currently on screen (whichever section) — and therefore the one
    /// that should be live-streaming. Nil when a list / placeholder / new-session draft is showing.
    /// A read of the current section's stack, so backing out to a list — a pop SwiftUI writes back
    /// into the path — stops the previous console's stream by itself, even if SwiftUI keeps its view
    /// cached. (The old flat selection promised this and could not keep it: the pop happened inside
    /// SwiftUI's private stack, where the model never saw it.)
    var focusedConsoleSessionID: String? { nav.focusedConsoleSessionID }

    /// Push the current console focus to the registry, which starts exactly that session's SSE stream
    /// and stops any other. Driven from the always-present shell on any focus change (MainView /
    /// CompactShell `.onChange(of: focusedConsoleSessionID)`), so a stream never outlives its console
    /// by depending on a view unmounting.
    func syncConsoleFocus() {
        // The console on top of the stack, else the wiki chat a panel beside a wiki page shows: it streams
        // while the panel is open on the Wiki, as a console on top would (`WikiChatHost` re-syncs as the
        // panel moves, and as the Wiki comes and goes).
        let id = focusedConsoleSessionID ?? (selectedSection == .wiki ? wikiChat?.focusedSessionID
            : selectedSection == .drive ? driveChat?.focusedSessionID : nil)
            // The Scheduled page's chat streams the same way while it is open on Scheduled, and else the session its
            // right-hand column draws (a run's, or a schedule's change conversation).
            ?? (selectedSection == .scheduled ? scheduledChat?.focusedSessionID ?? scheduledColumnSessionID : nil)
        // Every focused console needs an exact-detail fallback, not only cold deep links. If an
        // Open row is filed or purged on another client, the next list refresh removes it; retaining
        // this last loaded snapshot makes `needsExactRefresh` detect that absence and GET the new
        // lifecycle state (or authoritative 404) instead of silently losing all session context.
        if let id,
           let loaded = sessions.first(where: { $0.id == id })
                ?? agents?.agentSessions.first(where: { $0.id == id }) {
            sessionDetails.store(loaded)
        }
        consoleRegistry?.focus(id, agentID: id.flatMap { agentID(for: $0) })
        // The delivery layer needs the same focus the diff uses, for the alerts it doesn't author:
        // a server push about the session on screen shouldn't interrupt it (see `willPresent`).
        notifications.focusedSessionID = id
    }

    /// Refresh the Open list, one fetch at a time. A call while one is on the wire doesn't start a
    /// second beside it — the Open list is the app's largest response, and launch alone asks for it
    /// from the poll, the stream connecting and the list appearing. It asks for one more fetch after
    /// that one instead, since the one in flight may have left before whatever the caller refreshes
    /// for (the stream connecting, an event), and every call meanwhile shares it. Each call returns
    /// once a fetch that started after it has finished: true when that fetch adopted a list.
    @discardableResult
    func loadSessions() async -> Bool {
        let freshnessRound = openListFreshness.round
        defer {
            openListFreshness.finish(round: freshnessRound, ok: sessionsLoadSucceeded, at: Date())
            redrawOpenListStatus()
        }
        sessionsLoadPending = true
        if sessionsLoadTask == nil {
            let generation = sessionsLoadGeneration
            sessionsLoadTask = Task { @MainActor [weak self] in
                while let self, self.sessionsLoadGeneration == generation, self.sessionsLoadPending {
                    self.sessionsLoadPending = false
                    self.sessionsLoadSucceeded = await self.fetchOpenSessions()
                }
                if let self, self.sessionsLoadGeneration == generation { self.sessionsLoadTask = nil }
            }
        }
        await sessionsLoadTask?.value
        return sessionsLoadSucceeded
    }

    /// The Open list in hand may be stale from now: the previous run's (a cold launch) or from
    /// before a trip to the background. The read that answers is the poll's or the reconnect's own.
    private func beginOpenListRound() {
        openListFreshness.begin(at: Date())
        redrawOpenListStatus()
    }

    /// "Offline · Tap to retry": read the Open list now.
    func retryOpenList() {
        beginOpenListRound()
        Task { await loadSessions() }
    }

    private func redrawOpenListStatus() {
        let now = Date()
        let status = openListFreshness.status(at: now)
        if status != openListStatus { openListStatus = status }
        openListStatusTask?.cancel()
        guard let next = openListFreshness.nextChange(after: now) else { openListStatusTask = nil; return }
        openListStatusTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(max(0, next.timeIntervalSinceNow) * 1_000_000_000))
            guard !Task.isCancelled else { return }
            self?.redrawOpenListStatus()
        }
    }

    private func fetchOpenSessions() async -> Bool {
        guard let reader = openListReader else { return false }
        do {
            guard case .list(let list) = try await reader.read() else {
                // Unchanged: `sessions` is still the list the server has, so there is nothing to
                // adopt or announce. The review-due timer re-arms against it, as an adopted snapshot does,
                // and a foreground return still reconciles the OS badge against what we hold.
                scheduleReviewDueRefresh(sessions)
                syncOSBadge(menuSummary.badge)
                return true
            }
            openListFromLaunchSnapshot = false
            // A poll that changed rows of the same sessions goes through the same one-row path as an
            // event: the rows it changed, and the rows events wrote since the last adopted list
            // (which the server's list now answers for), are all that can differ from it. A new
            // order is then taken as it stands (`adoptOpenOrder`).
            if openListIsReaderBase, let replaced = reader.replacedRows, lastSnapshot != nil,
               let poll = OpenRowChange.replacements(
                   of: Set(replaced.map(\.id)).union(eventWrittenRows), in: list, over: sessions) {
                for change in poll.changes { applySessionRow(.replace(index: change.index, row: change.row)) }
                if poll.reordered { adoptOpenOrder(list) }
                scheduleReviewDueRefresh(sessions)
                syncOSBadge(menuSummary.badge)
            } else {
                applySessionSnapshot(list)
            }
            reader.adopted()
            openListIsReaderBase = true
            eventWrittenRows = []
            return true
        } catch APIError.unauthorized {
            logout()
        } catch where APIClient.refusalCode(error) == TeamAccounts.accountNotFound {
            // The reader is no longer in this team: the accounts are read now, and it is left.
            await refreshAccountsIfDue(force: true)
        } catch {
            // Transient — keep the last good list.
        }
        return false
    }

    /// Adopt a new Open snapshot: the ONE place the list and everything derived from it are written,
    /// so a fetched snapshot and an event-driven in-place upsert can never disagree about row shape,
    /// grouping, badges or which transitions were notified. Everything here is deliberately cheap
    /// enough to run on an event, which is what lets `apply` skip the fetch.
    ///
    /// `notify: false` is for a snapshot whose transitions the caller already accounted for (a local
    /// purge), where the diff would otherwise post a bogus "finished" alert.
    private func applySessionSnapshot(_ list: [Session], notify: Bool = true) {
        let list = SessionFilter.removing(trashingSessions, from: list)   // see `trashingSessions`
        openListAnswered = true   // a server-answered list is in hand; see `openListAnswered`
        openListReader?.invalidate()   // see `openListReader`; a fetch marks it adopted once this is done
        openListIsReaderBase = false
        // Notify on snapshot-to-snapshot transitions (skip the first load, which only primes). Skip
        // the session whose console is on screen — its own stream already shows the change.
        if notify, let prev = lastSnapshot {
            post(SessionDelta.diff(previous: prev, current: list,
                                   focusedSessionID: focusedConsoleSessionID, filed: filedSessions,
                                   finishedDepartures: finishedDepartures, l10n: l10n))
        }
        // A filing has done its silencing once a snapshot without the row lands: `lastSnapshot` no
        // longer holds it either, so nothing later can read its absence as a finish. Releasing here
        // (rather than only where the mark was made) is what keeps the set from growing on filings
        // that arrive as events, which have no completion of their own to clean up after.
        if !filedSessions.isEmpty || !finishedDepartures.isEmpty {
            let present = Set(list.map(\.id))
            filedSessions.formIntersection(present)
            finishedDepartures.formIntersection(present)
        }
        if !openListFromLaunchSnapshot { lastSnapshot = list }
        // Only cached cold-route records are reconciled; the Open list itself remains the
        // primary store. If that row later leaves a loaded scope, its fallback is still the
        // newest lifecycle/capability snapshot we observed rather than the original fetch.
        sessionDetails.reconcile(with: list)
        // Observation invalidates observers on assignment, equal value or not, and these fields
        // drive the drawer + every session list — so an identical snapshot (most 4s ticks of an idle
        // app) must not write them at all. The field-wise compare is far cheaper than the re-render
        // it avoids. The badge / notification reconciles below deliberately stay outside this gate:
        // they have their own first-run rules, and a launch whose first snapshot happens to match
        // still has to reconcile whatever a silent push left on the icon.
        if list != sessions { adoptOpenList(list) }
        scheduleReviewDueRefresh(list)
        let summary = MenuBar.summary(from: list)
        if summary != menuSummary { menuSummary = summary }
        if menuBarBadge != summary.badge { menuBarBadge = summary.badge }
        #if os(iOS)
        syncOSBadge(summary.badge, needsYou: Set(SessionGrouping.group(list).needsYou.map(\.id)))
        #else
        syncOSBadge(summary.badge)
        #endif
        // Share to Orbit: the picker's snapshot follows the list, and a share waiting for the list
        // (to know whether its session is still there) is staged now (ShareHandoff.swift).
        shareListLoaded()
    }

    private func post(_ events: [NotificationEvent]) {
        for event in events {
            #if os(iOS)
            // The server already pushes approvals to this device over APNs, in every app state
            // (PushService.notifyApprovalRequest) — posting the diff's banner too would alert
            // twice for one approval. macOS has no APNs path, so it keeps announcing them here.
            if case .needsApproval = event { continue }
            // A settled run likewise (PushService.notifySessionSettled), which also honours the
            // session's mute and the account's switch; this banner would be a second, differently
            // worded alert for the same run.
            if case .finished = event { continue }
            #endif
            notifications.post(Notifications.content(for: event, account: namedAccount, l10n: l10n))
        }
    }

    #if os(iOS)
    /// Foreground reconcile: drop delivered approval banners for sessions or approvals that no longer
    /// need a reply (e.g. handled on web/macOS), so Notification Center matches the badge — and to
    /// cover the case a silent push couldn't (a force-quit app). See docs/cross-platform-badge-sync.md.
    /// In a team account, read `GET /account/approvals` before removing anything so an alert whose
    /// session became hidden (or was already hidden) stays while its approval still waits on this member.
    private func reconcileDeliveredApprovals(_ needsYou: Set<String>) {
        guard needsYou != lastNeedsYou else { return }
        let here = accounts.actingID ?? accounts.current?.id ?? user?.id
        guard accounts.actingID != nil else {
            lastNeedsYou = needsYou
            NotificationManager.removeDeliveredApprovals { notes in
                Notifications.staleApprovalIdentifiers(
                    delivered: notes, needsYouSessionIDs: needsYou, currentAccountID: here)
            }
            return
        }
        guard let api else { return }
        let generation = apiGeneration
        let account = accounts.actingID
        reconcileApprovalsTask?.cancel()
        reconcileApprovalsTask = Task { @MainActor [weak self, api] in
            guard let waiting = try? await api.approvalsWaitingOnYou() else { return }
            guard let self, !Task.isCancelled, self.apiGeneration == generation,
                  self.api === api, self.accounts.actingID == account else { return }
            self.lastNeedsYou = needsYou
            self.accounts.adoptWaitingApprovals(waiting)
            NotificationManager.removeDeliveredApprovals { notes in
                Notifications.staleApprovalIdentifiers(
                    delivered: notes, needsYouSessionIDs: needsYou,
                    waitingApprovals: waiting, currentAccountID: here)
            }
        }
    }
    #endif

    /// Apply a control event's change to ONE row of the Open list, leaving the same state behind as
    /// `applySessionSnapshot` would with that row swapped in — without its whole-list work: the
    /// notification diff, the derived surfaces (`OpenListDerived`) and the agent pane read only what
    /// this row could have moved. Several running sessions send several of these a second, all on
    /// the main thread. Returns false for `needsSnapshot`, as the callers' own contract does.
    ///
    /// That equivalence rests on `lastSnapshot` being the list in hand and on the derived values
    /// having been derived from it, which holds once a fetched snapshot has primed it. Until then —
    /// signed in but nothing fetched, or a launch's restored list — the full path runs instead.
    @discardableResult
    private func applySessionRow(_ change: OpenRowChange) -> Bool {
        guard case .replace(let index, let row) = change else { return change == .unchanged }
        guard lastSnapshot != nil, !openListFromLaunchSnapshot else {
            var list = sessions
            list[index] = row
            applySessionSnapshot(list)
            return true
        }
        openListReader?.invalidate()   // not a full write either; see `openListReader`
        eventWrittenRows.insert(row.id)
        let old = sessions[index]
        // Every other row is unchanged, so this row's diff is the whole list's.
        post(SessionDelta.diff(previous: [old], current: [row],
                               focusedSessionID: focusedConsoleSessionID, filed: filedSessions, l10n: l10n))
        // Drop `lastSnapshot`'s shared CoW reference before mutating `sessions` in place, and
        // signal `sessions.didSet` to take the O(1) single-row patch path.
        lastSnapshot = nil
        pendingSingleRowReplacement = (old, row)
        sessions[index] = row
        pendingSingleRowReplacement = nil
        lastSnapshot = sessions
        // The ids are the same, so `filedSessions` keeps every entry it had.
        sessionDetails.reconcile(with: [row])

        let activity = OpenListDerived.Activity(runningWorkspaceIDs: runningWorkspaceIDs,
                                                diskHeldWorkspaceIDs: diskHeldWorkspaceIDs,
                                                capacityHeldByWorkspace: capacityHeldByWorkspace,
                                                coordinatorPulses: projectCoordinators)
        var derived = OpenListDerived(needsYou: needsYouSessions, agentNeedsYou: agentNeedsYou,
                                      menu: menuSummary, activity: activity)
        derived.replace(old, with: row, in: sessions)
        // Written only where they moved: Observation invalidates on any assignment.
        #if os(iOS)
        let needsYouIDsMoved = derived.needsYou.map(\.id) != needsYouSessions.map(\.id)
        #endif
        if derived.needsYou != needsYouSessions { needsYouSessions = derived.needsYou }
        if derived.agentNeedsYou != agentNeedsYou { agentNeedsYou = derived.agentNeedsYou }
        if let marks = derived.activity {
            if marks.runningWorkspaceIDs != runningWorkspaceIDs { runningWorkspaceIDs = marks.runningWorkspaceIDs }
            if marks.diskHeldWorkspaceIDs != diskHeldWorkspaceIDs { diskHeldWorkspaceIDs = marks.diskHeldWorkspaceIDs }
            if marks.capacityHeldByWorkspace != capacityHeldByWorkspace { capacityHeldByWorkspace = marks.capacityHeldByWorkspace }
            if marks.coordinatorPulses != projectCoordinators { projectCoordinators = marks.coordinatorPulses }
        }
        agents?.applyOpenRow(sessions, old: old, new: row,
                             workspaceIDs: [old.agent?.id ?? old.agentId, row.agent?.id ?? row.agentId])
        if old.confirmationUnderReview?.dueAt != row.confirmationUnderReview?.dueAt {
            scheduleReviewDueRefresh(sessions)
        }
        if derived.menu != menuSummary { menuSummary = derived.menu }
        if menuBarBadge != derived.menu.badge { menuBarBadge = derived.menu.badge }
        #if os(iOS)
        syncOSBadge(derived.menu.badge,
                    needsYou: needsYouIDsMoved ? Set(derived.needsYou.map(\.id)) : nil)
        #else
        syncOSBadge(derived.menu.badge)
        #endif
        return true
    }

    /// `list` is `sessions` in another order (`fetchOpenSessions` has already applied every row that
    /// differs). Nothing transitions, so nothing is announced; only what is read in list order moves.
    private func adoptOpenOrder(_ list: [Session]) {
        openListAnswered = true   // server-ordered rows; see `openListAnswered`
        sessions = list
        lastSnapshot = list
        var derived = OpenListDerived(needsYou: needsYouSessions, agentNeedsYou: agentNeedsYou,
                                      menu: menuSummary, activity: nil)
        derived.reorder(list)
        if derived.needsYou != needsYouSessions { needsYouSessions = derived.needsYou }
        if derived.menu != menuSummary { menuSummary = derived.menu }
        if menuBarBadge != derived.menu.badge { menuBarBadge = derived.menu.badge }
        agents?.applyOpenSnapshot(list)
    }

    /// The Open list and everything the drawer and the session lists derive from it. Written by a
    /// fetched snapshot (`applySessionSnapshot`) and by a cold launch's restore, which draws from the
    /// previous run's list without announcing anything from it.
    private func adoptOpenList(_ list: [Session]) {
        sessions = list
        let nextNeedsYou = SessionGrouping.group(list).needsYou
        let nextAgentNeedsYou = NeedsYouLogic.byAgent(list)
        let nextRunning = WorkspaceActivityLogic.runningWorkspaceIDs(list)
        let nextDiskHeld = WorkspaceActivityLogic.diskHeldWorkspaceIDs(list)
        let nextCapacityHeld = WorkspaceActivityLogic.capacityHeldByWorkspace(list)
        let nextCoordinators = ProjectAttention.coordinatorPulses(list)
        if nextNeedsYou != needsYouSessions { needsYouSessions = nextNeedsYou }
        if nextAgentNeedsYou != agentNeedsYou { agentNeedsYou = nextAgentNeedsYou }
        if nextRunning != runningWorkspaceIDs { runningWorkspaceIDs = nextRunning }
        if nextDiskHeld != diskHeldWorkspaceIDs { diskHeldWorkspaceIDs = nextDiskHeld }
        if nextCapacityHeld != capacityHeldByWorkspace { capacityHeldByWorkspace = nextCapacityHeld }
        if nextCoordinators != projectCoordinators { projectCoordinators = nextCoordinators }
        // The agent pane's Open list is this same snapshot narrowed to one agent, so hand it over
        // here instead of leaving it to fetch the identical payload on its own timer.
        agents?.applyOpenSnapshot(list)
        #if os(macOS)
        landOnNewestSession()
        #endif
    }

    #if os(macOS)
    /// Set when the launch lands on a workspace, until its newest session is open: the Mac opens it, as the web opens
    /// the newest session of the workspace it lands on (board docs/mocks/macos-web-alignment, shell row "Landing").
    private var landsOnNewestSession = false

    /// Open the landed workspace's newest Open session — the first row its list draws — once that list is in. Given
    /// up the moment anything else is open: another page, or a session the reader or a link opened first.
    private func landOnNewestSession() {
        guard landsOnNewestSession else { return }
        guard selectedSection == .agents, selectedAgentSessionID == nil, !composingAgentSession,
              let agentID = selectedAgentID else {
            landsOnNewestSession = false
            return
        }
        guard let newest = SessionFilter.forAgent(sessions, agentID: agentID, view: .open).first else { return }
        landsOnNewestSession = false
        byItself {
            if newest.projectMembership?.role == .coordinator, let projectID = newest.projectMembership?.projectId {
                nav.enterProjectSessions(SessionProjectAddress(projectID: projectID, agentID: agentID, view: .open))
            }
            selectedAgentSessionID = newest.id
        }
    }
    #endif

    /// The agent a session runs as, for scoping the composer's `/` autocomplete. Cold Completed /
    /// Trash routes resolve through the exact-detail cache as well as the loaded lists.
    func agentID(for sessionID: String) -> String? {
        guard let s = session(id: sessionID) else { return nil }
        return s.agent?.id ?? s.agentId
    }

    // MARK: session search (⌘K)

    /// Drives the ⌘K palette's sheet. Held here rather than in the view so the menu command (macOS)
    /// and the toolbar button (iOS) open the same one from outside its own view tree.
    var searchOpen = false

    /// Cross-scope session search — every agent, runner and lifecycle scope at once, plus
    /// conversation text. An empty `q` is a real request, answered with recents, which is what
    /// makes ⌘K a session switcher too. Returns nil on any failure; the palette shows "no results"
    /// rather than an error, since it's a transient overlay the user can just retype into.
    func searchSessions(_ q: String) async -> SessionSearchResponse? {
        guard let api else { return nil }
        return try? await api.searchSessions(q: q)
    }

    // MARK: keyboard commands (⌘N new session · ⌘1…⌘9 switch agent)

    /// Agents in sidebar display order — the order ⌘1…⌘9 index into (and the sidebar renders).
    /// Empty until the agent list loads.
    var orderedAgents: [Agent] { AgentListLogic.ordered(agents?.items ?? [], runnerOrder: agents?.runnerOrder ?? []) }

    /// agentID → 0-based position for the first nine agents, so the sidebar can show a faint "⌘N"
    /// hint on each shortcut-addressable row. Agents past the ninth get none.
    var agentShortcutIndex: [String: Int] {
        var map: [String: Int] = [:]
        for (i, a) in orderedAgents.prefix(9).enumerated() { map[a.id] = i }
        return map
    }

    /// The agent ⌘N opens a new session for: the one selected in the Agents section, else the first
    /// agent. nil only when no agents exist — ⌘N is disabled then.
    var currentAgentID: String? {
        let all = orderedAgents
        guard !all.isEmpty else { return nil }
        if selectedSection == .agents, let id = selectedAgentID, all.contains(where: { $0.id == id }) {
            return id
        }
        return all.first?.id
    }

    /// A draft composer just created `session`: surface it in the agent's list (so the list has a
    /// matching row) and open its console. Registering *before* the push is what keeps the iPhone
    /// push from bouncing back to the "Select a session" empty state — see
    /// `AgentsModel.registerCreatedSession`.
    ///
    /// The draft's page is *replaced* by the console's, not popped and re-pushed: both shells render
    /// the frame that is on the stack, so one `replaceTop` moves the page you are on to the session
    /// it just created. That is why the push/pop churn that used to strand the compact detail on a
    /// nil selection (opening ~10+ sessions in a row) has nothing left to race.
    func openCreatedAgentSession(_ session: Session) {
        registerCreatedAgentSession(session)
        if composingAgentSession {
            nav.replaceTop(with: .console(sessionID: session.id, origin: .list))
            #if os(macOS)
            // The draft may have been opened over a project's column: a session outside it closes it.
            syncProjectColumn(for: session.id)
            #endif
        } else {
            // The draft an iPad draws at its pane's root has no frame to replace
            // (`AgentConsoleDetail.showsDraft`): its session is selected as a row's is — over a
            // folder's page it goes on top, so the folder stays the column's page.
            selectedAgentSessionID = session.id
        }
    }

    /// Seed every Native session store for a freshly created record. The compact compose page keeps
    /// its console in place instead of selecting it, but still needs the detail fallback so a later
    /// cross-client lifecycle change / purge can be refreshed and evicted authoritatively.
    ///
    /// The Open snapshot is seeded too — it's the source the drawer's Recents and the agent pane's
    /// list are derived from, so a row missing here is a row those two would drop again the next
    /// time any event applied a snapshot (the iPhone "Select a session" bounce `registerCreatedSession`
    /// exists to prevent). `notify: false`: nothing transitioned, we just learned about a row.
    func registerCreatedAgentSession(_ session: Session) {
        sessionDetails.store(session)
        if !sessions.contains(where: { $0.id == session.id }) {
            applySessionSnapshot([session] + sessions, notify: false)
        }
        agents?.registerCreatedSession(session)
    }

    /// Where New session goes (`AgentListLogic.newSessionTarget`): nil only while the workspace list
    /// hasn't answered, which is what greys it.
    var newSessionTarget: NewSessionTarget? {
        AgentListLogic.newSessionTarget(currentAgentID: currentAgentID, list: agents?.listPresentation,
                                        firstOnlineMachine: agents?.firstOnlineMachine)
    }

    /// The sidebar's and the drawer's Set up rows. Setting one up makes a workspace, which in a team is an owner's or
    /// admin's to do, so nobody else has the rows.
    var machinesToSetUp: [MachineToSetUp] { accounts.manages ? agents?.machinesToSetUp ?? [] : [] }

    /// ⌘N, File ▸ New Session and the drawer's New session: open the draft composer for
    /// `currentAgentID`, navigating into the Agents section. Mirrors the "New session" button in
    /// `AgentPanes`, filing into the open user folder when one is showing for that workspace.
    /// With no workspace, the first online machine's new session page, else Machines &
    /// models (board rule 11). A machine's new session page is a new session already.
    func newSessionInCurrentAgent() {
        guard machineDraftRunnerID == nil else { return }
        guard let id = currentAgentID else { return newSessionWithNoWorkspace() }
        let folder = activeComposeFolder(for: id)
        show(.compose(agentID: id, folderID: folder?.folderID), agent: id, folder: folder)
        newSessionFocusRequests &+= 1
    }

    /// Start a new coordinator: a new-session draft in the workspace the project is coordinated from, framed as the
    /// project's next coordinator. Nothing ends until its Send.
    func startNewCoordinatorDraft(projectID: String, title: String, workspaceID: String) {
        let agent = PublicID.toPublic(workspaceID)
        show(.compose(agentID: agent, folderID: nil), agent: agent)
        coordinatorDraftIntent = composingAgentSession
            ? CoordinatorDraftIntent(projectID: PublicID.toPublic(projectID), title: title) : nil
        newSessionFocusRequests &+= 1
    }

    /// Fix with an agent (docs/mocks/provider-connect-fix-with-agent ③): Settings goes, and New session opens
    /// where New session would, holding the message for the owner to read, change and send. Nothing is sent.
    func openKeyFix(_ handoff: KeyFixHandoff) {
        keyFixHandoff = handoff
        settingsPresented = false
        newSessionInCurrentAgent()
    }

    /// Bumped by every New session (⌘N included): a draft already on screen moves nothing its
    /// composer watches, so `NewSessionView` hands this to its box to take the caret again.
    var newSessionFocusRequests = 0

    /// The open user folder for `agentID` when the Agents section is showing it (never while a
    /// project's sessions page is over the column).
    private func activeComposeFolder(for agentID: String) -> SessionFolderAddress? {
        guard selectedSection == .agents, projectSessionsColumn == nil,
              let folder = folderColumn, folder.agentID == agentID else { return nil }
        return folder
    }

    /// A schedule's Change… (§8.2, board 03-change): the schedule's open change conversation if it has one,
    /// else a draft change conversation — Orbit's opening and a composer, nothing written yet — whose first
    /// words open the session. No form, and no blank composer: the conversation knows its schedule.
    func openChangeConversation(for schedule: ScheduleView) {
        Task { @MainActor in
            guard let answer = await scheduled?.changeConversation(schedule.id) else { return }
            if let sessionID = answer.sessionId {
                scheduled?.changeDraft = nil
                route(to: .session(sessionID))
            } else {
                selectedSection = .scheduled
                nav.path = []
                scheduled?.draftPanel = nil
                scheduled?.inspectedID = nil
                scheduled?.changeDraft = ScheduledModel.ChangeDraft(scheduleID: schedule.id)
            }
        }
    }

    private func newSessionWithNoWorkspace() {
        switch newSessionTarget {
        case .machine(let id)?: openMachineDraft(id)
        case .machines?:        selectedSection = .runners
        case .workspace?, nil:  break
        }
    }

    // MARK: a new account's welcome card (docs/mocks/new-user-onboarding)

    /// Whether this account has never had a session: its Open and Completed lists, one row each, both
    /// answered empty (board 03, rule 1; the web's `useNewAccount`). Nil until read, and false after a
    /// read that failed. Kept for this run of the app only: nothing is stored to remember it.
    private(set) var newAccount: Bool?
    /// How that read went: `newAccount` is false after one that failed.
    private(set) var newAccountRead = Welcome.Read.unread

    /// Read it again: the pages that can wear the welcome card ask as they appear, as the web's query
    /// does on mount, so the card goes once a first session exists anywhere.
    func readNewAccount() async {
        guard let api else { return }
        let generation = apiGeneration
        let open = try? await api.sessionRowCount(view: .open)
        // A row in Open already says it: Completed is asked only when Open is empty.
        var completed: Int?
        if open == 0 { completed = try? await api.sessionRowCount(view: .completed) }
        let answer = Welcome.isNewAccount(openRows: open, completedRows: completed)
        guard generation == apiGeneration, self.api === api else { return }
        newAccount = answer
        newAccountRead = open == nil || (open == 0 && completed == nil) ? .failed : .answered
    }

    /// Both reads an iPhone's welcome waits for, asked again after one failed.
    func readWelcomeAgain() async {
        newAccountRead = .unread
        async let cloud: Void? = managedRunner?.readAgain()
        await readNewAccount()
        _ = await cloud
    }

    /// Whether the account has a model of its own, or nil when the read failed.
    func hasModel(runnerID: String) async -> Bool? {
        try? await api?.freeModelTrial(runnerID: runnerID).hasModel
    }

    /// The workspace whose next draft sends the first task it was made for, by storage key.
    @ObservationIgnored private var firstTaskWorkspace: String?

    /// Whether this workspace's draft is to send what it was given. Asked once.
    func takeFirstTask(workspaceID: String) -> Bool {
        guard firstTaskWorkspace == PublicID.storageKey(workspaceID) else { return false }
        firstTaskWorkspace = nil
        return true
    }

    // MARK: GitHub (docs/github-workspace-design.md §5.2, §8)

    /// `GET /integrations/github` as last read: whether the deployment has Orbit's GitHub App, and the account's
    /// connection. Nil until read.
    private(set) var github: GithubIntegration?
    /// Why the last read failed; nil after one that answered.
    private(set) var githubLoadError: String?
    /// What the realtime stream said about each GitHub workspace's clone: git's percentage lives only here.
    private(set) var cloneLedger = CloneLedger()

    /// Read the connection again: Settings → GitHub and the setup card ask as they appear, and again when the app
    /// comes back from GitHub's sign-in in the browser.
    func loadGithub() async {
        guard let api else { return }
        let generation = apiGeneration
        do {
            let view = try await api.githubIntegration()
            guard generation == apiGeneration else { return }
            github = view
            githubLoadError = nil
        } catch {
            guard generation == apiGeneration else { return }
            githubLoadError = APIClient.failureReason(error)
        }
    }

    /// Where to sign in to GitHub. The callback comes back to Settings → GitHub on the web; the app reads the
    /// connection again as it comes back to the front.
    func githubSignInURL() async throws -> URL {
        guard let api else { throw URLError(.userAuthenticationRequired) }
        return try await api.githubStart(returnTo: GithubFlow.returnPath)
    }

    /// Disconnect, and keep what the server answers. Nil on success, else why not.
    func disconnectGithub() async -> String? {
        guard let api else { return nil }
        do {
            github = try await api.disconnectGithub()
            return nil
        } catch {
            return APIClient.failureReason(error)
        }
    }

    /// Open Settings at one row (an `orbit-settings:` link's Open in Settings, design §6): the page that holds it
    /// — on iOS the sheet, pushed to that page — with the row asked to scroll into view and flash. Theme, which
    /// has no page of its own on the phone, opens Settings' own list.
    func openSettings(at place: SettingPlace) {
        settingsAnchor = place.key
        if place.page == .modelRouting { return openModelRouting() }
        #if os(iOS)
        if let page = place.page { nav.openSettings(at: page) } else { nav.openSettings() }
        #else
        if place.key == "servicesEnabled", user?.servicesAvailable == true {
            openSettings(page: .services)
            return
        }
        switch place.page {
        case .sandboxes:     openSettings(page: .sandboxes)
        case .notifications: openSettings(page: .notifications)
        case .appearance:    openSettings(page: .appearance)
        case .general:       openSettings(page: .general)
        default:             selectedSection = .settings
        }
        #endif
    }

    #if os(macOS)
    /// A Settings page asked for from elsewhere (Drive's storage pill); `MainView` turns its Settings to it and clears it.
    var settingsPageAsked: SettingsMacPage?

    func openSettings(page: SettingsMacPage) {
        settingsPageAsked = page
        selectedSection = .settings
    }
    #endif

    /// A page of the team's part of Settings.
    func openTeamSettings(_ page: TeamSettingsPage.Page) {
        #if os(iOS)
        nav.openSettings(at: page == .members ? .teamMembers : page == .visibility ? .teamVisibility : .teamPushing)
        #else
        openSettings(page: page == .members ? .teamMembers : page == .visibility ? .teamVisibility : .teamPushing)
        #endif
    }

    func openProviders() {
        #if os(iOS)
        nav.openSettings(at: .providers)
        #else
        settingsPresented = false
        selectedSection = .runners
        selectedRunnerID = nil
        nav.popRunnerPages()
        #endif
    }

    /// Model routing, where the web has it, under Providers: on iOS the Settings sheet's Providers page with Model
    /// routing pushed over it, so back lands on Providers; on the Mac Settings' Model routing page.
    func openModelRouting() {
        #if os(iOS)
        nav.openSettings(at: .providers)
        nav.push(.settingsPage(.modelRouting))
        #else
        openSettings(page: .routing)
        #endif
    }

    /// Undo of a change made from a conversation (design §5.3): the owner's own preferences PATCH.
    func undoSettingsChange(_ values: [String: JSONValue]) async throws {
        guard let api, !values.isEmpty else { return }
        user = try await api.undoSettingsChange(values)
    }

    /// The account read again, for the marks a just-applied card wrote.
    func reloadUser() async {
        if let me = try? await api?.me() { assignIfChanged(\.user, me); rememberUiLanguage() }
    }

    /// Where a held task's account row is, and its Check again: Machines & models (contract §3 Open account).
    func openAccounts() {
        settingsPresented = false
        selectedSection = .runners
        selectedRunnerID = nil
    }

    /// Settings → GitHub: the sheet's page on iOS, the Settings section on the Mac, where GitHub is a group of its form.
    func showGithubSettings() {
        #if os(iOS)
        nav.openSettings(at: .github)
        #else
        selectedSection = .settings
        #endif
    }

    func githubRepositories(query: String) async throws -> GithubRepositoryPage {
        guard let api else { throw URLError(.userAuthenticationRequired) }
        return try await api.githubRepositories(query: query)
    }

    func githubBranches(repoID: Int64) async throws -> GithubBranches {
        guard let api else { throw URLError(.userAuthenticationRequired) }
        return try await api.githubBranches(repoID: repoID)
    }

    /// Retry a failed clone (POST /workspaces/:id/clone/retry): heard as PENDING at once, and the conversations of that
    /// workspace read their detail again. Nil on success, else why not.
    func retryClone(workspaceID: String) async -> String? {
        guard let api else { return nil }
        do {
            _ = try await api.retryClone(workspaceID: workspaceID)
            cloneLedger.hear(workspaceID, CloneHeard(state: .pending))
            consoleRegistry?.cloneStateMoved(workspaceID: workspaceID)
            return nil
        } catch {
            return APIClient.failureReason(error)
        }
    }

    // MARK: a machine with no workspace (board rules 1–12)

    /// Each machine's new session page as it has been left, for this run of the app. Mutated by
    /// `machineSetup(for:)`, so not an Observation input of anything drawn.
    @ObservationIgnored private var machineSetups: [String: MachineSetupModel] = [:]

    /// The machine whose new session page is showing in the Agents section.
    var machineDraftRunnerID: String? { selectedSection == .agents ? nav.machineDraftOnTop : nil }

    /// A machine's own new session page: where its Set up row, New session and Start a session go.
    func openMachineDraft(_ runnerID: String) {
        selectedSection = .agents
        nav.openMachineDraft(runnerID: runnerID)
    }

    /// The machines whose new session page was opened as New workspace while they had a workspace already
    /// (docs/mocks/new-workspace-form/02-apple-entry, owner A 2026-11-20), by storage key: that page makes one more
    /// rather than moving on to the first.
    private(set) var newWorkspaceRunners: Set<String> = []

    func addsWorkspace(on runnerID: String) -> Bool {
        newWorkspaceRunners.contains(PublicID.storageKey(runnerID))
    }

    /// New workspace on a machine, from the Workspaces group's + or the machine page's row: its new session page,
    /// with the setup card, whatever the machine holds. One with no workspace yet gets the page its Set up row opens.
    func openNewWorkspace(_ runnerID: String) {
        settingsPresented = false
        let key = PublicID.storageKey(runnerID)
        if agents?.firstWorkspace(onRunner: runnerID) != nil {
            newWorkspaceRunners.insert(key)
        } else {
            newWorkspaceRunners.remove(key)
        }
        openMachineDraft(runnerID)
    }

    // MARK: Shared with me — the sessions other people invited this account to reply in
    // (docs/session-guests-design.md §4; web SharedWithMe.tsx)

    /// The rows of the sidebar's / drawer's Shared with me group, newest invitation first. No group is
    /// drawn while it is empty (`SharedWithMe.showsGroup`).
    private(set) var sharedWithMe: [GuestSessionSummary] = []

    /// The shared session whose guest view the Agents stack shows, if any.
    var guestSessionID: String? { selectedSection == .agents ? nav.guestSessionOnTop : nil }

    /// Read Shared with me once.
    func loadSharedWithMe() async {
        guard let api else { return }
        let generation = apiGeneration
        guard let sessions = try? await api.guestSessions(),
              apiGeneration == generation, self.api === api else { return }
        if sessions != sharedWithMe { sharedWithMe = sessions }
    }

    /// Read Shared with me now and every minute while the app is seen: a session can be shared with
    /// you, or stop being, at any time. Bound to the rail's lifetime (`.task`).
    func followSharedWithMe() async {
        while !Task.isCancelled {
            await loadSharedWithMe()
            await VisibilityGate.app.pause(SharedWithMe.refreshInterval)
        }
    }

    /// Leave a shared session (a Shared with me row's Leave…, after its confirm): its row goes at once,
    /// and its guest view, when it is the one showing, closes — its door answers 404 from now on.
    /// Why it didn't, or nil.
    func leaveSharedSession(_ session: GuestSessionSummary) async -> String? {
        guard let api else { return nil }
        do {
            try await api.leaveGuestSession(session.id)
        } catch {
            return APIClient.failureReason(error)
        }
        let key = PublicID.storageKey(session.id)
        sharedWithMe.removeAll { PublicID.storageKey($0.id) == key }
        if let open = nav.guestSessionOnTop, PublicID.storageKey(open) == key { nav.popToRoot() }
        return nil
    }

    /// Open a shared session's guest view: the Shared with me row's own page, over nothing.
    func openGuestSession(_ id: String) {
        settingsPresented = false
        closeTaskOverPage()
        selectedSection = .agents
        nav.openGuestSession(PublicID.toPublic(id))
    }

    /// The client the guest view reads and writes through — this account's, as every other read.
    var guestDoor: APIClient? { api }

    /// Start a session on a machine, whatever it holds: its first workspace's draft once it has one.
    func startSession(onMachine runnerID: String) {
        if let workspace = agents?.firstWorkspace(onRunner: runnerID) {
            show(.compose(agentID: workspace.id, folderID: nil), agent: workspace.id)
        } else {
            openMachineDraft(runnerID)
        }
    }

    /// That page's model, made the first time and kept (`MachineSetupModel`). Call from a `.task` or an
    /// event handler, never a view `body`.
    func machineSetup(for runner: Runner) -> MachineSetupModel {
        let key = PublicID.storageKey(runner.id)
        if let kept = machineSetups[key] { return kept }
        let setup = MachineSetupModel(runner: runner)
        machineSetups[key] = setup
        return setup
    }

    /// The setup card's Create workspace (owner 2026-11-16): the workspace alone, in the folder and under the
    /// name the card was given (POST /workspaces). The list then says the machine has one, and the page moves
    /// on to the new workspace's new session page. Why it was refused, or nil.
    func createMachineWorkspace(runnerID: String, request: CreateAgentRequest) async -> String? {
        guard let api else { return "Not signed in." }
        do {
            let made = try await api.createAgent(request)
            await agents?.load()
            if let setup = machineSetups[PublicID.storageKey(runnerID)], !setup.firstTask.isEmpty {
                let words = setup.firstTask
                consoleRegistry?.pendingDraftStaging[made.id] = { $0.composerText = words }
                firstTaskWorkspace = setup.sendsFirstTask ? PublicID.storageKey(made.id) : nil
            }
            machineSetups[PublicID.storageKey(runnerID)] = nil
            newWorkspaceRunners.remove(PublicID.storageKey(runnerID))
            if machineDraftRunnerID == runnerID { show(.compose(agentID: made.id, folderID: nil), agent: made.id) }
            return nil
        } catch {
            return APIClient.failureReason(error)
        }
    }

    /// The machine got a workspace some other way (another device, the web's form): the page moves on
    /// to it, and what was being set up here no longer applies.
    func machineGotWorkspace(_ runnerID: String) {
        guard machineDraftRunnerID == runnerID, !addsWorkspace(on: runnerID),
              let workspace = agents?.firstWorkspace(onRunner: runnerID)
        else { return }
        machineSetups[PublicID.storageKey(runnerID)] = nil
        show(.compose(agentID: workspace.id, folderID: nil), agent: workspace.id)
    }

    /// The machine is gone from the account: it has no page.
    func leaveMachineDraft(_ runnerID: String) {
        guard machineDraftRunnerID == runnerID else { return }
        machineSetups[PublicID.storageKey(runnerID)] = nil
        newWorkspaceRunners.remove(PublicID.storageKey(runnerID))
        nav.popToRoot()
    }

    /// What is at `path` on a machine, through the directory probe relay. With `ask` false it only
    /// reads what is stored, which is all an offline machine can give.
    func probeDir(runnerID: String, path: String, ask: Bool) async -> DirProbeRelay.Outcome {
        guard let api else { return .unanswered }
        do {
            return try await DirProbeRelay.probe(
                ask: ask ? { try await api.askDirProbe(runnerID: runnerID, path: path) } : nil,
                read: { try await api.readDirProbe(runnerID: runnerID, path: path) },
                sleep: { try await Task.sleep(nanoseconds: UInt64($0 * 1_000_000_000)) })
        } catch {
            return .unanswered
        }
    }

    /// Open the draft composer for the agent pane already on screen (the "New session" toolbar
    /// button): the draft replaces whatever the detail column was showing / pushes onto the stack.
    /// Deliberately not an entry point — it leaves the pane's agent where it is (a draft for the
    /// agent you are looking at, falling back to the first one), so unlike ``show`` it does not move
    /// the section or the agent, only the page.
    ///
    func startComposingSession() {
        guard let id = currentAgentID else { return }
        nav.openDraft(agentID: id, folderID: nil)
    }

    /// ✎ on a folder's page (§3.3): the draft goes *over* the folder — the back swipe returns to it
    /// — and the session it creates is filed in that folder. The workspace comes from the page's
    /// own frame, so the draft is for the workspace the folder belongs to, whatever the pane's
    /// selection has moved on to.
    func startComposingSession(inFolder folderID: String, of agentID: String) {
        nav.openDraft(agentID: agentID, folderID: folderID)
    }

    /// Switch the agent the new-session draft is composing for while staying on the compose page —
    /// the hero's agent switcher. Unlike `openAgent` (which pops back to the agent's session list),
    /// this swaps the draft's own frame for one naming `id`, so the pushed/inline `NewSessionView`
    /// just rebuilds for it (a fresh draft via its `.id(agent.id)`). A folder the draft was opened
    /// from belongs to the old workspace, so the reborn draft files in none.
    func composeWithAgent(_ id: String) {
        show(.compose(agentID: id, folderID: nil), agent: id)
    }

    /// A place picked from the draft's place pill (docs/mocks/new-session-place 02, option D): this
    /// workspace's draft refiled in `folderID` or in none, or another workspace's draft opened in one of
    /// its folders — the hero's workspace switch, landing in the folder in the same move.
    func composeInFolder(_ folderID: String?, of agentID: String) {
        if agentID != selectedAgentID {
            show(.compose(agentID: agentID, folderID: folderID), agent: agentID)
        } else {
            nav.fileDraft(agentID: agentID, folderID: folderID)
        }
    }

    /// Enter the Agents section focused on agent `id` — the one navigation transition behind the
    /// macOS sidebar row, the compact drawer row, and ⌘1…⌘9. Switching to a *different* agent pops
    /// that section's stack, so its pane opens on the session list (the console and the draft on it
    /// belong to the agent you just left) — on the folder page that list was left on
    /// (`NavState.switchWorkspace`); re-selecting the current agent keeps the stack — a pushed
    /// console stays pushed.
    ///
    /// The one entry point that opens no page, which is why it does not go through ``show``: a real
    /// switch *empties* the section's stack instead of naming the frame to put on top of it.
    func openAgent(_ id: String) {
        selectedSection = .agents
        if selectedAgentID != id {
            if let from = selectedAgentID, openListAnswered {
                seenApprovalsByAgent[from] = NeedsYouLogic.seenApprovals(needsYouSessions, agentID: from)
            }
            nav.switchWorkspace(from: selectedAgentID, to: id, folders: sessionFolders)
            selectedAgentID = id
            openApprovalArrivedSinceLeft(in: id)
        } else if nav.machineDraftOnTop != nil || nav.guestSessionOnTop != nil {
            nav.popToRoot()
        } else if let destination = nav.projectSessionsColumnDestination {
            // Leaving a sidebar project row's destination for its workspace brings the workspace's
            // session list back (`asDestination: false`) and lights the workspace row (web
            // `WorkspaceView`, owner 2026-12-16). If a cross-workspace member was open from the
            // project column, land back on this workspace's coordinator or newest session.
            let currentSession = selectedAgentSessionID.flatMap { session(id: $0) }
            let inThisWorkspace = (currentSession?.agent?.id ?? currentSession?.agentId).map { $0 == id } ?? true
            if inThisWorkspace {
                nav.enterProjectSessions(destination, asDestination: false)
            } else if let coordinator = heldCoordinator(for: destination.projectID),
                      (coordinator.agent?.id ?? coordinator.agentId) == id {
                nav.enterProjectSessions(destination, asDestination: false)
                openProjectMember(coordinator, push: false)
            } else {
                nav.leaveProjectSessions()
                if let newest = SessionFilter.forAgent(sessions, agentID: id, view: .open).first {
                    selectedAgentSessionID = newest.id
                } else {
                    nav.popToRoot()
                }
            }
        }
    }

    /// The approvals each workspace had waiting when the reader last left it, for this run only: one not among them
    /// came in after they left, and switching back opens it (``openApprovalArrivedSinceLeft``).
    @ObservationIgnored private var seenApprovalsByAgent: [String: Set<String>] = [:]

    /// Open the approval that came in since the reader last left workspace `agentID`, at its card, a project's
    /// member with its project's sessions beside it (the owner, 2026-12-16, as the web does). With none, the
    /// switch opens the workspace's list as it always has.
    private func openApprovalArrivedSinceLeft(in agentID: String) {
        guard openListAnswered,
              let target = NeedsYouLogic.arrivedSinceLeft(needsYouSessions, agentID: agentID,
                                                          seen: seenApprovalsByAgent[agentID]) else { return }
        if let projectID = target.projectMembership?.projectId {
            nav.enterProjectSessions(SessionProjectAddress(projectID: projectID, agentID: agentID, view: .open))
        }
        selectedAgentSessionID = target.id
    }

    /// A look at what waits: each wait not seen before becomes one notice (iOS). The first look after
    /// launch or a return to the foreground only takes stock. Called whenever `needsYouSessions` moves.
    private func noticeNewlyWaiting() {
        #if os(iOS)
        guard openListAnswered else { return }
        let keys = Set(needsYouSessions.map(NeedsYouLogic.waitKey))
        defer { needsYouSeen = keys }
        guard let seen = needsYouSeen else { return }
        let fresh = NeedsYouLogic.newlyWaiting(needsYouSessions, seen: seen, excluding: focusedConsoleSessionID,
                                               announced: Set(needsYouAnnounced), l10n: l10n)
        for notice in fresh {
            showNeedsYouToast(notice)
        }
        if !fresh.isEmpty {
            needsYouAnnounced = Array((needsYouAnnounced + fresh.compactMap(\.target?.id))
                .suffix(Self.needsYouAnnouncedLimit))
            UserDefaults.standard.set(needsYouAnnounced, forKey: Self.needsYouAnnouncedKey)
        }
        // A notice whose conversation stopped waiting has nothing left to say.
        needsYouToasts.removeAll { !keys.contains($0.id) }
        if needsYouToasts.isEmpty { needsYouToastsMore = 0 }
        #endif
    }

    #if os(iOS)
    /// Back in the foreground: what waits now is taken as it stands, not announced.
    func retakeNeedsYouStock() {
        needsYouSeen = nil
    }

    private func showNeedsYouToast(_ notice: NeedsYouToast) {
        guard needsYouToasts.count < Self.needsYouToastLimit else {
            needsYouToastsMore += 1
            return
        }
        needsYouToasts.append(notice)
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(Self.needsYouToastSeconds * 1_000_000_000))
            self?.dismissNeedsYouToast(notice.id)
        }
    }

    /// Swiped away, or its time is up.
    func dismissNeedsYouToast(_ id: String) {
        needsYouToasts.removeAll { $0.id == id }
        if needsYouToasts.isEmpty { needsYouToastsMore = 0 }
    }

    /// A press on a notice: the conversation it names, at the card it waits on — or, for a terminal
    /// asking to be approved, that machine's pending section on the machine page. An owner request's
    /// notice opens the conversation that asked at its oldest pending request's card, as its push does.
    func openNeedsYouToast(_ notice: NeedsYouToast, projectInColumn: Bool = false) {
        dismissNeedsYouToast(notice.id)
        guard let target = notice.target else { return }
        if let item = notice.ownerItem {
            openNeedsYouItem(target, item, projectInColumn: projectInColumn)
        } else if target.waitingKind == .ownerRequest {
            if let requestID = target.ownerRequests?.first?.ownerRequestId
                ?? ownerRequests.flatMap({ OwnerRequests.oldestPending($0.known, sessionID: target.id)?.id }) {
                focusConsoleOnOwnerRequest(sessionID: target.id, agentID: target.agent?.id ?? target.agentId,
                                           requestID: requestID)
            } else {
                Task { @MainActor [weak ownerRequests] in await ownerRequests?.load() }
            }
            openNeedsYouSession(target)
        } else {
            openNeedsYouSession(target)
        }
    }
    #endif

    /// Open the session the banner points at. The same navigation as a Recents tap, minus the origin
    /// that says "drawer": a banner tap didn't come from the drawer, so the console it lands on keeps
    /// the system back-swipe instead of yielding the edge to the drawer gesture. An earlier Recents
    /// tap's origin can't linger either — it rode the frame that tap pushed, and this one replaces it.
    func openNeedsYouSession(_ s: Session) {
        show(.console(sessionID: s.id, origin: .banner), agent: s.agent?.id ?? s.agentId)
    }

    /// The same press, when the bar named one of the four owner items (§7.6 V13): it is going to a
    /// CARD and not only to a conversation.
    ///
    /// Not a fifth way into a console — it opens the same frame through the same entry above, which
    /// is what `NavigationEntrancesWiringTests` holds every entrance to. What it adds is telling
    /// the console which card first, so the read that console runs on appearing is the one that
    /// spends the press: a card delivered by that read is scrolled to as it arrives, rather than a
    /// moment after the reader has looked away.
    func openNeedsYouItem(_ s: Session, _ item: SessionOwnerItem, projectInColumn: Bool = false) {
        #if os(iOS)
        // The merge into main is answered on the project's sessions page, where its card is (owner
        // decision 2026-10-06); the coordinator's conversation keeps only a line about it. A wide
        // shell opens it in the right-hand column beside the coordinator, as the drawer's project
        // row does.
        if item.kind == .promotionApproval, let projectID = s.projectMembership?.projectId {
            return openProjectSessions(projectID, inColumn: projectInColumn)
        }
        #endif
        consoleRegistry?.model(for: s.id, agentID: s.agent?.id ?? s.agentId).focus(ownerItem: item)
        openNeedsYouSession(s)
    }

    /// A session ROW's press in the compact shell: open the conversation, and — when the row is
    /// waiting on one of the four owner items (§7.6 V13) — land on the card the row's own line
    /// named. The row already says which item ("Escalated to you · …"), so opening the conversation
    /// without it would leave the reader to find the card the line they pressed was about.
    ///
    /// The three-column shells carry the same act in `selectedAgentSessionID`'s setter, which is
    /// where their `List(selection:)` lands: one behaviour, both shapes.
    func openSessionRow(_ s: Session) {
        focusConsoleOnOwnerItem(s.id)
        push(.console(sessionID: s.id, origin: .list))
    }

    /// The owner's open items of one project that the Needs you list draws as the landed card
    /// (`ExceptionCards.landedCardHere`), or nil when the read failed: the row above still says it.
    func landedItems(projectID: String) async -> [ProjectOpenItemRow]? {
        guard let api, let items = try? await api.projectOpenItems(projectID: projectID) else { return nil }
        return items.needsYou.filter(ExceptionCards.landedCardHere)
    }

    /// Accept (§10.8) from the Needs you list's card. Nil when the door took it — the session list is
    /// re-read so the row stops waiting — otherwise the card's refusal headline over the server's words.
    func acceptLandedItem(projectID: String, _ row: ProjectOpenItemRow) async -> String? {
        guard let api else { return nil }
        do {
            try await api.acceptOpenItem(projectID: projectID, itemID: row.itemId)
            _ = await loadSessions()
            return nil
        } catch {
            return "\(ExceptionCards.Words(l10n).notAccepted) — \(APIClient.failureReason(error))."
        }
    }

    /// Point the console a row is about to open at the card the row says it is waiting on, if it is
    /// waiting on one. Read off the LIST's own snapshot — the same rows the row's line was derived
    /// from — and a no-op for a conversation waiting on nothing: the console's own read of the item
    /// list runs on appear, and this only tells it where to land first.
    ///
    /// It is NOT an entrance of its own and does not touch the stack: the two rows that call it
    /// (`openSessionRow`, and the selection setter the three-column shells write) have already
    /// decided which frame goes up.
    private func focusConsoleOnOwnerItem(_ sessionID: String) {
        guard let session = sessions.first(where: { $0.id == sessionID }) else { return }
        if let item = NeedsYouLogic.oldestOwnerItem([session])?.item {
            consoleRegistry?.model(for: sessionID, agentID: session.agent?.id ?? session.agentId)
                .focus(ownerItem: item)
            return
        }
        if session.waitingKind == .ownerRequest {
            if let requestID = session.ownerRequests?.first?.ownerRequestId
                ?? ownerRequests.flatMap({ OwnerRequests.oldestPending($0.known, sessionID: sessionID)?.id }) {
                focusConsoleOnOwnerRequest(sessionID: sessionID, agentID: session.agent?.id ?? session.agentId,
                                           requestID: requestID)
            } else {
                Task { @MainActor [weak ownerRequests] in await ownerRequests?.load() }
            }
        }
    }

    /// ⌘1…⌘9: select the agent at `index` (0-based) in sidebar order, navigating into the Agents
    /// section. Out of range (fewer agents than the digit pressed) is a no-op. Mirrors the sidebar's
    /// agent-selection binding.
    func selectAgent(at index: Int) {
        let all = orderedAgents
        guard all.indices.contains(index) else { return }
        openAgent(all[index].id)
    }

    /// The workspace currently open in the Agents section — what ⌘↑ / ⌘↓ step from. Nil outside a
    /// workspace (other sections, a machine draft, or a guest session) so the chord stays with the
    /// page when no workspace is open, matching web's `TasksSidePanel`.
    var activeWorkspaceIDForStep: String? {
        guard selectedSection == .agents,
              guestSessionID == nil,
              machineDraftRunnerID == nil else { return nil }
        return folderColumn?.agentID ?? selectedAgentID
    }

    /// ⌘↑ / ⌘↓: step to the workspace above or below the open one in sidebar order (`orderedAgents`),
    /// stopping at the ends. Returns true whenever a workspace is active so the chord is consumed
    /// even at the first or last row instead of jumping the conversation to its top or bottom.
    @discardableResult
    func stepWorkspace(_ direction: StepDirection) -> Bool {
        guard let currentID = activeWorkspaceIDForStep else { return false }
        if let targetID = KeyboardStepLogic.nextWorkspaceID(
            orderedIDs: orderedAgents.map(\.id),
            currentID: currentID,
            direction: direction
        ) {
            openAgent(targetID)
        }
        return true
    }

    /// The session whose console fills the detail pane right now — the ⌘D ("Complete Session")
    /// target. In Agents it's the selected agent session (nil while drafting a new one, since a
    /// draft's frame is not a console). nil in every other section, which disables the command.
    var currentSessionID: String? {
        switch selectedSection {
        case .agents: return composingAgentSession ? nil : selectedAgentSessionID
        default:      return nil
        }
    }

    /// Prefer the server's lifecycle guard when available; a missing capability is an old server and
    /// retains the pre-capability behavior.
    var canCompleteCurrentSession: Bool {
        guard let id = currentSessionID else { return false }
        if finishedProject(coordinatedBy: id) != nil { return true }
        return session(id: id)?.capabilities?.canComplete ?? true
    }

    /// The drawer row the screen belongs to (`NavState.drawerDestination`): the row drawn as
    /// selected, and the one whose tap only closes the drawer.
    var drawerDestination: DrawerDestination { nav.drawerDestination(agentID: selectedAgentID) }

    /// The workspace the reader is in, for the space the Wiki opens when they come into it (wiki design
    /// §12.3.4): the one whose session list is showing, a project's coordinator workspace on its pages, and
    /// none on the Projects or Tasks list.
    private var workspaceInView: String? {
        WikiSpaceLogic.workspaceInView(nav, agentID: selectedAgentID,
                                       coordinatorWorkspace: { self.coordinatorWorkspaceID(ofProject: $0) })
    }

    /// The workspace a project's coordinator runs in, for the space the Wiki opens from its pages: what its
    /// page's read says, else the workspace of the coordinator's conversation among the sessions held.
    private func coordinatorWorkspaceID(ofProject projectID: String) -> String? {
        if let id = projects?.detail(projectID).document?.coordinatorWorkspaceId { return id }
        let key = PublicID.storageKey(projectID)
        #if os(iOS)
        let held = sessions + (agents?.allSessions ?? [])
        #else
        let held = sessions
        #endif
        let coordinator = held.first {
            $0.projectMembership?.role == .coordinator
                && $0.projectMembership.map { PublicID.storageKey($0.projectId) } == key
        }
        return coordinator.flatMap { $0.agent?.id ?? $0.agentId }
    }

    /// iOS compact: the page on top is its drawer destination's own — a section's list, or a
    /// project's sessions page put up as the project's own rather than pushed by a list row — so the
    /// left screen edge opens the drawer; over any page pushed above one the edge is the system
    /// back-swipe's.
    var atDestinationRoot: Bool { nav.atDestinationRoot }

    /// True when the current section's navigation stack is at its root (nothing pushed) — the
    /// compact shell uses this to yield the left screen edge to its drawer-open gesture only where
    /// no pushed page needs the edge for the system back-swipe. Every section that pushes reads its
    /// own stack — Tasks (a detail, then the list directory), Agents (a draft, then a console),
    /// Machines & models, and Settings (a page, then what that page pushes).
    var sectionAtRoot: Bool {
        switch selectedSection {
        // Nothing pushed on the Tasks stack: not a task's detail, not the list directory — one
        // read, where this used to ask two fields that the stack could disagree with (the ask ran
        // the other way round, too: "did the drawer not open?" answered with "is a task selected?").
        case .tasks:   return nav.sectionAtRoot
        // Nothing pushed on the Agents stack: no draft, no console — one read, where this used to
        // ask two fields that the stack could disagree with.
        case .agents:  return nav.sectionAtRoot
        // The sections whose pages are frames of their own stack: one read covers both the
        // three-column selection and the compact push. Skills pushes nothing (always at root);
        // Settings pushes its pages and what they push in turn (Machines & models, then a
        // machine's record).
        case .skills, .runners, .settings: return nav.sectionAtRoot
        // A project's page over the index: the same one read.
        case .projects: return nav.sectionAtRoot
        // An entry's page, or Review, over the Wiki's home: the same one read.
        case .wiki: return nav.sectionAtRoot
        case .scheduled: return nav.sectionAtRoot
        case .drive: return nav.sectionAtRoot
        }
    }

    /// ⌘D: complete the open session. The server also ends any live run. A finished project's
    /// coordinator stands for the project's row, so it completes as that row's menu does.
    func completeCurrentSession() {
        guard let id = currentSessionID else { return }
        if let project = finishedProject(coordinatedBy: id) {
            completeProjectSessions(project)
            return
        }
        guard canCompleteCurrentSession else {
            errorText = l10n.t(OrbitL10n.Sessions.consoleMoreCantComplete)
            return
        }
        sessionCompletionConfirmation = prepareSessionCompletion(id) { [weak self] withdraw in
            self?.performCurrentSessionCompletion(id, withdrawPendingQuestions: withdraw)
        }
    }

    private func performCurrentSessionCompletion(_ id: String, withdrawPendingQuestions: Bool) {
        guard let api else { return }
        guard session(id: id)?.capabilities?.canComplete != false else {
            errorText = l10n.t(OrbitL10n.Sessions.consoleMoreCantComplete)
            return
        }
        filedSessions.insert(id)
        hideTrashedSession(id)
        leaveIfOpen(id)
        Task { @MainActor in
            defer { filedSessions.remove(id) }
            do {
                try await api.completeSession(id, withdrawPendingQuestions: withdrawPendingQuestions)
            } catch {
                revealTrashedSession(id)
                errorText = l10n.t(OrbitL10n.Sessions.consoleMoreCompleteFailed)
                await reloadSessionLists()
                return
            }
            sessionDetails.remove(id)
            await loadSessions()
            revealTrashedSession(id)
            if withdrawPendingQuestions { await ownerRequests?.load() }
        }
    }

    /// Start anyway on a session Keep Free holds (`QueuedDiskLow`, web `startAnywayMut`): nil once the server
    /// took it, else the server's reason. Either way the lists are read again, so the hold goes or names what
    /// holds it now.
    func startAnyway(_ id: String) async -> String? {
        guard let api else { return "Not signed in." }
        var failure: String?
        do {
            try await api.startAnyway(id)
        } catch APIError.http(_, let body) {
            failure = ComposerLogic.serverMessage(body) ?? QueuedDiskLow.startAnywayFailed(l10n)
        } catch {
            failure = QueuedDiskLow.startAnywayFailed(l10n)
        }
        await reloadSessionLists()
        return failure
    }

    /// Run now (docs/mocks/queued-run-now): start the turn a full runner, run or batch holds, over the
    /// limit. Nil when it started, else the server's reason, for the alert.
    func runNow(_ id: String) async -> String? {
        guard let api else { return "Not signed in." }
        var failure: String?
        do {
            try await api.runNow(id)
        } catch APIError.http(_, let body) {
            failure = ComposerLogic.serverMessage(body) ?? l10n.t(OrbitL10n.Sessions.transcriptCapacityRunNowFailed)
        } catch {
            failure = l10n.t(OrbitL10n.Sessions.transcriptCapacityRunNowFailed)
        }
        await reloadSessionLists()
        return failure
    }

    /// Clear a session out of the pane that has it open (the agent console selection), so a
    /// completed/trashed session can't linger in the detail view. Used by ⌘D and row actions.
    private func dropIfOpen(_ id: String) {
        nav.removeConsole(id)
    }

    /// The Agents list's sessions in on-screen order, published by the three-column list
    /// (`AgentPanes.leaveOrder`); empty in the compact shape.
    @ObservationIgnored var listedSessionOrder = SessionLeaveOrder()

    /// The project rows of that list whose menu offers Complete. Observed: ⌘D's menu item is enabled by it.
    var listedFinishedProjects: [SessionProjectRow] = []

    /// The finished project whose listed row the session stands for, as its coordinator. The row can
    /// still be in Open after the coordinator itself is completed, while other members are open.
    private func finishedProject(coordinatedBy id: String) -> SessionProjectRow? {
        listedFinishedProjects.first { $0.coordinator?.id == id }
    }

    /// A session leaving the list (completed or moved to Trash) while its console is open opens the
    /// row below it, else the one above, as web's `leaveIfOpen` does; only with no neighbour does the
    /// pane fall back to the new session page.
    private func leaveIfOpen(_ id: String) {
        if currentSessionID == id,
           let next = listedSessionOrder.session(afterLeaving: id) {
            selectedAgentSessionID = next
        }
        dropIfOpen(id)
    }

    /// Remove every local fallback for an authoritative detail 404, then close the ghost console.
    private func discardMissingSession(_ id: String) {
        sessionDetails.invalidateNotFound(id)
        agents?.discardSession(id)
        // `notify: false` — a purge is not a run finishing, and the diff would otherwise read the
        // row's disappearance as one. Going through the snapshot path from here is what keeps Recents,
        // the agent list and the badge in step with the removal.
        applySessionSnapshot(SessionFilter.removing(id, from: sessions), notify: false)
        consoleRegistry?.discardMissing(id)
        dropIfOpen(id)
    }

    /// Take a session being moved to Trash out of every list it is loaded in — the Open snapshot (and
    /// through it the workspace list, the drawer's marks and the badge), the pane's own Completed list,
    /// and the project page's members — and keep it out of the reads that land meanwhile
    /// (`trashingSessions`).
    private func hideTrashedSession(_ id: String) {
        trashingSessions.insert(id)
        agents?.hideTrashedSession(id)
        if sessions.contains(where: { $0.id == id }) {
            applySessionSnapshot(SessionFilter.removing(id, from: sessions), notify: false)
        }
        if projectSessions.contains(where: { $0.id == id }) {
            projectSessions = SessionFilter.removing(id, from: projectSessions)
        }
        // A poll draws the Completed members from here, so a Completed row has to leave it too.
        projectCompletedSessions = projectCompletedSessions.mapValues { SessionFilter.removing(id, from: $0) }
    }

    /// The lists may show the session again. The Open list in hand may lack a row the server still
    /// has (a refused move), so the next read has to answer with its list, never "unchanged".
    private func revealTrashedSession(_ id: String) {
        guard trashingSessions.remove(id) != nil else { return }
        agents?.revealTrashedSession(id)
        openListReader?.invalidate()
    }

    // MARK: session row actions (shared by the menu-bar quick items + the agent session lists)

    /// What the app's toast host draws (see `toastHost()`): the toasts that wait for you, pinned, and
    /// the one transient toast under them, ruled by `ToastFeed` (docs/mocks/toast-system). A toast
    /// names what happened, then what it happened to — the session, or an entry's title — then any
    /// diagnostic; one that names a session doubles as the way into it, and `canUndo` adds Undo,
    /// where moving to Open is the universal undo (the server's `restore` clears both completion and
    /// trash state).
    private(set) var toasts = ToastFeed()
    @ObservationIgnored private var toastExpiry: Task<Void, Never>?
    @ObservationIgnored private var heldToastID: ToastItem.ID?
    @ObservationIgnored private var toastFold: Task<Void, Never>?
    /// The Undo a toast was posted with (`showToast(undo:)`), run in place of moving its session back
    /// to Open. Only the transient toast draws Undo, so one is all there is to keep.
    @ObservationIgnored private var toastUndo: (id: ToastItem.ID, run: @MainActor () -> Void)?

    /// Refresh whichever session lists are on screen (Open always; the agent list if
    /// one has been opened) so a row action reflects immediately instead of waiting for the poll.
    func reloadSessionLists() async {
        await loadSessions()
        await agents?.reloadCurrentSessions()
        sessionDetails.reconcile(with: agents?.agentSessions ?? [])
        if let address = nav.projectSessionsColumn { await loadProjectSessions(address) }
    }

    /// Float a result as a toast. What it asks of you decides how long it stays (`ToastItem.dwell`),
    /// the same ramp on every client: 3s for a confirmation (web's Message layer, see `main.tsx`) —
    /// even one that names its entry, which is still something you just did and expected — 6s for a
    /// card with an Undo or a diagnostic (web's `sessionNotice`), and a failure or an approval
    /// doesn't leave on a timer at all: it pins, and nothing that comes after it can replace it.
    /// Console-side outcomes arrive here too (see `ConsoleRegistry.onToast`).
    ///
    /// `subtitle` names what a confirmation happened to — a Wiki entry's title. `sessionTitle` is
    /// for a result whose session has already left every loaded scope by the time the card is
    /// built — completing one drops it from Open, so the name has to be taken before the mutation
    /// or the line just disappears. Everything else lets it resolve here. `key` makes one operation
    /// one toast: a result posted with its progress pill's key takes the pill's place. `undo` is the
    /// Undo of a toast that names no session to move back to Open.
    func showToast(_ message: String, subtitle: String? = nil, sessionID: String? = nil,
                   sessionTitle: String? = nil, detail: String? = nil, tone: ToastTone = .success,
                   icon: String? = nil, canUndo: Bool = false, undo: (@MainActor () -> Void)? = nil,
                   mergeConflict: ToastMergeConflict? = nil,
                   key: String? = nil, inProgress: Bool = false) {
        // Never the toast's words, which can quote what someone wrote.
        if tone == .error { UsageAnalytics.track("error_shown") }
        let line = subtitle ?? sessionTitle ?? sessionID.flatMap(toastSessionTitle)
        let item = ToastItem(message: message, subtitle: line, detail: detail, tone: tone, icon: icon,
                             sessionID: sessionID, canUndo: canUndo || undo != nil,
                             key: key, inProgress: inProgress, mergeConflict: mergeConflict)
        guard let id = toasts.post(item, at: Date()), let shown = toasts.item(id) else { return }
        if let undo { toastUndo = (id, undo) }
        announce(shown)
        if shown.level == .attention {
            foldToastLater(id)
        } else if let dwell = shown.dwell, heldToastID != id {
            expireToastLater(id, after: dwell)
        }
    }

    /// A card that only paints is invisible to VoiceOver — read it out as it arrives, with what it
    /// happened to and the diagnostic, which on a failure is the part worth hearing.
    private func announce(_ toast: ToastItem) {
        let spoken = [toast.message, toast.subtitle, toast.detail].compactMap { $0 }.joined(separator: ". ")
        AccessibilityNotification.Announcement(spoken).post()
    }

    /// Takes the transient toast down when its dwell runs out — unless something replaced it first.
    private func expireToastLater(_ id: ToastItem.ID, after seconds: TimeInterval) {
        toastExpiry?.cancel()
        toastExpiry = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            guard !Task.isCancelled else { return }
            self?.toasts.expire(id)
        }
    }

    /// On a phone an open ③ card folds into its pill after six seconds: it stops covering the top of
    /// the page and stays one tap away. Wide layouts draw every pinned card open regardless.
    private func foldToastLater(_ id: ToastItem.ID) {
        toastFold?.cancel()
        toastFold = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 6_000_000_000)
            guard !Task.isCancelled else { return }
            self?.toasts.fold(id)
        }
    }

    /// The session's name for the card's second line. First line only — a title carrying the whole
    /// first prompt would otherwise push the card down the screen (web's `titleFirstLine`). Nil when
    /// the session isn't in any loaded scope, which just drops the line rather than guessing.
    private func toastSessionTitle(_ id: String) -> String? {
        guard let title = session(id: id)?.title else { return nil }
        let firstLine = title.split(separator: "\n").first.map(String.init) ?? title
        let trimmed = firstLine.trimmingCharacters(in: .whitespaces)
        return trimmed.isEmpty ? nil : trimmed
    }

    /// ✕ or a swipe.
    func dismissToast(_ id: ToastItem.ID) { toasts.dismiss(id) }

    /// A folded ③ pill tapped open; it folds again after six seconds.
    func unfoldToast(_ id: ToastItem.ID) {
        toasts.unfold(id)
        foldToastLater(id)
    }

    /// A finger or pointer resting on a toast keeps it; its dwell starts over when released.
    func holdToast(_ id: ToastItem.ID) {
        guard toasts.transient?.id == id else { return }
        heldToastID = id
        toastExpiry?.cancel()
    }

    func releaseToast(_ id: ToastItem.ID) {
        if heldToastID == id { heldToastID = nil }
        guard let toast = toasts.transient, toast.id == id, let dwell = toast.dwell else { return }
        expireToastLater(id, after: dwell)
    }

    /// The server's own words for the card's diagnostic line, when it sent any — web shows
    /// `e.message` the same way. Falls back to nothing rather than to a restatement of the headline.
    private func toastDetail(_ error: Error) -> String? {
        if case APIError.unauthorized = error { return l10n.t(OrbitL10n.Sessions.listSessionExpired) }
        guard case APIError.http(_, let body) = error else { return nil }
        let trimmed = body?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? nil : trimmed
    }

    /// Tapping the toast opens the session it reports on — a result you just acted on is usually the
    /// one you want to look at next, and without this the only way back was to find the row by hand.
    /// The card has done its job once it's been followed, so it goes with the navigation.
    func openToastSession(_ id: ToastItem.ID) {
        guard let sessionID = toasts.item(id)?.sessionID else { return }
        toasts.dismiss(id)
        route(to: .session(sessionID))
    }

    /// The conflict card hands the same branch and target to the session as the worktree bar does.
    func resolveToastConflict(_ id: ToastItem.ID) {
        guard let toast = toasts.item(id), let sessionID = toast.sessionID,
              let conflict = toast.mergeConflict, let registry = consoleRegistry else { return }
        toasts.dismiss(id)
        route(to: .session(sessionID))
        Task {
            await registry.resolveInSession(sessionID: sessionID,
                                            branch: conflict.branch, target: conflict.target)
        }
    }

    var sessionCompletionConfirmation: SessionCompletionConfirmation?
    /// The session a list row's Rename… menu item is renaming, and its alert draft. Hosted once at
    /// the app root instead of per `SessionRow` so SwiftUI's `GraphHost.preferenceValues()` does not
    /// eagerly materialize and re-evaluate every row in the session `List` on macOS.
    var renamingSessionID: String?
    var renameSessionDraft = ""
    /// The trashed session a list row's "Delete Permanently" is asking to confirm. Hosted once at
    /// the app root for the same reason as `renamingSessionID`.
    var purgingSessionID: String?

    func requestRenameSession(_ session: Session) {
        renameSessionDraft = session.title ?? ""
        renamingSessionID = session.id
    }

    func requestPurgeSession(_ sessionID: String) {
        purgingSessionID = sessionID
    }

    /// Complete immediately when the session has no open questions. Otherwise the action waits
    /// for the confirmation in the view that raised it.
    func prepareSessionCompletion(_ id: String, perform: @escaping (Bool) -> Void) -> SessionCompletionConfirmation? {
        let count = OwnerRequests.questionsCompleteEnds(ownerRequests?.open ?? [], sessionID: id).count
        guard count > 0 else {
            perform(false)
            return nil
        }
        return SessionCompletionConfirmation(count: count, l10n: l10n, confirm: { perform(true) })
    }

    /// Complete a session from its row or console, drop it from any open pane and offer Undo.
    func completeSession(_ id: String) -> SessionCompletionConfirmation? {
        guard api != nil else { return nil }
        guard session(id: id)?.capabilities?.canComplete != false else {
            errorText = l10n.t(OrbitL10n.Sessions.consoleMoreCantComplete)
            return nil
        }
        return prepareSessionCompletion(id) { [weak self] withdraw in
            self?.performSessionCompletion(id, withdrawPendingQuestions: withdraw)
        }
    }

    private func performSessionCompletion(_ id: String, withdrawPendingQuestions: Bool) {
        guard let api else { return }
        guard session(id: id)?.capabilities?.canComplete != false else {
            errorText = l10n.t(OrbitL10n.Sessions.consoleMoreCantComplete)
            return
        }
        let name = toastSessionTitle(id)
        filedSessions.insert(id)
        hideTrashedSession(id)
        leaveIfOpen(id)
        Task { @MainActor in
            defer { filedSessions.remove(id) }
            do { try await api.completeSession(id, withdrawPendingQuestions: withdrawPendingQuestions) }
            catch {
                revealTrashedSession(id)
                showToast(l10n.t(OrbitL10n.Sessions.listCompleteFailed), sessionID: id, sessionTitle: name,
                          detail: toastDetail(error), tone: .error)
                await reloadSessionLists()
                return
            }
            sessionDetails.remove(id)
            showToast(l10n.t(OrbitL10n.Sessions.listCompletedToast), sessionID: id, sessionTitle: name, canUndo: true)
            await reloadSessionLists()
            revealTrashedSession(id)
            if withdrawPendingQuestions { await ownerRequests?.load() }
        }
    }

    /// Complete on a finished project's row (design §4.3, §3.6): the server moves its coordinator and
    /// every member still in Open, in any workspace, to Completed in one call.
    func completeProjectSessions(_ row: SessionProjectRow) {
        guard let api else { return }
        let members = row.members.map(\.id)
        filedSessions.formUnion(members)
        Task { @MainActor in
            defer { filedSessions.subtract(members) }
            do { _ = try await api.completeProjectSessions(row.projectId) }
            catch {
                showToast(l10n.t(OrbitL10n.Sessions.listCompleteProjectFailed), subtitle: row.title,
                          detail: toastDetail(error), tone: .error)
                return
            }
            for id in Set(members + [row.coordinator?.id].compactMap { $0 }) {
                sessionDetails.remove(id)
                leaveIfOpen(id)
            }
            await reloadSessionLists()
        }
    }

    /// Pause on a started project's row (design §4.3): nothing new starts or merges; runs already going
    /// finish. No confirmation, because Undo (a Resume) takes it back.
    func pauseProject(_ row: SessionProjectRow) {
        guard let api else { return }
        Task { @MainActor [self] in
            do { _ = try await api.pauseProject(row.projectId) }
            catch {
                showPauseRefusal(error, title: row.title, resuming: false)
                return
            }
            await projects?.load()
            showToast(SessionProjectCopy.Words(l10n).pausedTitle, subtitle: row.title,
                      detail: SessionProjectCopy.pausedStill(running: row.runningCount, l10n: l10n),
                      icon: "pause.fill", undo: { [weak self] in self?.resumeProject(row) })
        }
    }

    /// Resume: the daily limit's episode when that paused it, the owner's pause when that did, both
    /// when both. Neither raises the limit, and only the limit's says so in a toast.
    func resumeProject(_ row: SessionProjectRow) {
        resumeProject(row.projectId, title: row.title, calls: row.resumeCalls)
    }

    /// The same press from the project's sessions page, which waits for it.
    @discardableResult
    func resumeProject(_ projectID: String, title: String, calls: [SessionProjectResumeCall]) -> Task<Void, Never>? {
        guard let api else { return nil }
        return Task { @MainActor in
            do {
                for call in calls {
                    switch call {
                    case .fuse(let episodeID): _ = try await api.resumeProjectFuse(projectID: projectID, episodeID: episodeID)
                    case .owner: _ = try await api.resumeProject(projectID)
                    }
                }
            } catch {
                showPauseRefusal(error, title: title, resuming: true)
                await projects?.load()
                return
            }
            await projects?.load()
            if calls.contains(where: { if case .fuse = $0 { return true } else { return false } }) {
                showToast(SessionProjectCopy.Words(l10n).resumedTitle, subtitle: title,
                          detail: SessionProjectCopy.Words(l10n).resumedLimitNote, icon: "play.fill")
            }
        }
    }

    private func showPauseRefusal(_ error: Error, title: String, resuming: Bool) {
        var status: Int?
        var body: String?
        if case APIError.http(let code, let text) = error { status = code; body = text }
        showToast(SessionProjectCopy.refusedTitle(resuming: resuming, l10n: l10n), subtitle: title,
                  detail: SessionProjectCopy.refusedReason(status: status, body: body, resuming: resuming, l10n: l10n),
                  tone: .error)
    }

    /// Move a completed/trashed session back to Open (also the Undo target).
    func moveSessionToOpen(_ id: String) {
        guard let api else { return }
        guard session(id: id)?.capabilities?.canRestore != false else {
            errorText = l10n.t(OrbitL10n.Sessions.consoleMoreCantOpen)
            return
        }
        let name = toastSessionTitle(id)
        // An Undo can come while the move to Trash is still reading its lists again; the row is
        // coming back, so nothing may keep it out now.
        revealTrashedSession(id)
        Task { @MainActor in
            do { try await api.restoreSession(id) }
            catch {
                showToast(l10n.t(OrbitL10n.Sessions.listMoveToOpenFailed), sessionID: id, sessionTitle: name,
                          detail: toastDetail(error), tone: .error)
                return
            }
            sessionDetails.remove(id)
            await reloadSessionLists()
            showToast(l10n.t(OrbitL10n.Sessions.listMovedToOpen), sessionID: id, sessionTitle: name, tone: .info)
        }
    }

    /// Soft-delete a session to the trash — reversible via Undo (or the Trash view). The row leaves
    /// every list on the tap, and its console closes, rather than once the server has answered and
    /// the lists have all been read again; the toast comes as soon as the server has the move, with
    /// the re-read behind it (docs/mocks/toast-system/04-rules.html). A refusal brings the row back.
    func deleteSession(_ id: String) {
        guard let api else { return }
        let name = toastSessionTitle(id)
        filedSessions.insert(id)
        hideTrashedSession(id)
        leaveIfOpen(id)
        Task { @MainActor in
            defer { filedSessions.remove(id) }
            do { try await api.deleteSession(id) }
            catch {
                revealTrashedSession(id)
                showToast(l10n.t(OrbitL10n.Sessions.listMoveToTrashFailed), sessionID: id, sessionTitle: name,
                          detail: toastDetail(error), tone: .error)
                await reloadSessionLists()
                return
            }
            sessionDetails.remove(id)
            showToast(l10n.t(OrbitL10n.Sessions.listMovedToTrash), sessionID: id, sessionTitle: name,
                      tone: .neutral, icon: "trash", canUndo: true)
            await reloadSessionLists()
            revealTrashedSession(id)
        }
    }

    /// Permanently delete a trashed session and all its data — irreversible, so there's no Undo (the
    /// Trash row action gates it behind a confirmation). Mirrors web's `purgeMut`.
    func purgeSession(_ id: String) {
        guard let api else { return }
        Task { @MainActor in
            do { try await api.purgeSession(id) }
            catch { errorText = l10n.t(OrbitL10n.Sessions.consoleMorePurgeFailed); return }
            discardMissingSession(id)
            await reloadSessionLists()
        }
    }

    // MARK: rows picked with Shift/⌘-click, and Empty Trash (docs/mocks/session-multi-select-trash)

    /// Each id through the route one row's action uses, side by side; answers the ids the server took
    /// and the first refusal's words.
    private func settlePicked(_ ids: [String], _ run: @escaping @Sendable (String) async throws -> Void)
        async -> (done: [String], failed: Int, error: String?) {
        var done: [String] = []
        var firstError: Error?
        await withTaskGroup(of: (String, Error?).self) { group in
            for id in ids {
                group.addTask {
                    do { try await run(id); return (id, nil) }
                    catch { return (id, error) }
                }
            }
            for await (id, failure) in group {
                if let failure { firstError = firstError ?? failure } else { done.append(id) }
            }
        }
        return (done, ids.count - done.count, firstError.flatMap { toastDetail($0) ?? $0.localizedDescription })
    }

    /// Move several picked sessions to Trash at once, with one Undo that brings them all back. The rows
    /// leave on the click, as one row's Delete does (`deleteSession`).
    func deleteSessions(_ ids: [String]) {
        guard let api, !ids.isEmpty else { return }
        for id in ids {
            filedSessions.insert(id)
            hideTrashedSession(id)
            dropIfOpen(id)
        }
        Task { @MainActor [self] in
            let (done, failed, error) = await settlePicked(ids) { try await api.deleteSession($0) }
            for id in ids { filedSessions.remove(id) }
            for id in ids where !done.contains(id) { revealTrashedSession(id) }
            for id in done { sessionDetails.remove(id) }
            if failed > 0 {
                showToast(l10n.t(OrbitL10n.Sessions.consoleTrashSomeFailed, ["failed": .number(failed), "total": .number(ids.count)]), detail: error, tone: .error)
            }
            if !done.isEmpty {
                showToast(l10n.t(OrbitL10n.Sessions.consoleTrashedCount, ["count": .number(done.count)]), tone: .neutral, icon: "trash",
                          undo: { [weak self] in self?.restoreSessions(done, toast: false) })
            }
            await reloadSessionLists()
            for id in done { revealTrashedSession(id) }
        }
    }

    /// Complete several picked sessions at once — the list's Archive — with one Undo that brings them all back
    /// to Open. `withdrawing` are those whose waiting questions the owner agreed to withdraw (`completeSession`).
    func completeSessions(_ ids: [String], withdrawing: Set<String> = []) {
        guard let api, !ids.isEmpty else { return }
        for id in ids {
            filedSessions.insert(id)
            hideTrashedSession(id)
            dropIfOpen(id)
        }
        Task { @MainActor [self] in
            let (done, failed, error) = await settlePicked(ids) {
                try await api.completeSession($0, withdrawPendingQuestions: withdrawing.contains($0))
            }
            for id in ids { filedSessions.remove(id) }
            for id in ids where !done.contains(id) { revealTrashedSession(id) }
            for id in done { sessionDetails.remove(id) }
            if failed > 0 {
                showToast(l10n.t(OrbitL10n.Sessions.consoleCompleteSomeFailed, ["failed": .number(failed), "total": .number(ids.count)]), detail: error, tone: .error)
            }
            if !done.isEmpty {
                showToast(l10n.t(OrbitL10n.Sessions.consoleCompletedCount, ["count": .number(done.count)]),
                          undo: { [weak self] in self?.restoreSessions(done, toast: false) })
            }
            await reloadSessionLists()
            for id in done { revealTrashedSession(id) }
            if !withdrawing.isEmpty { await ownerRequests?.load() }
        }
    }

    /// Of these sessions, those a Complete would withdraw questions from (`prepareSessionCompletion`).
    func sessionsWithWaitingQuestions(_ ids: [String]) -> Set<String> {
        Set(ids.filter { !OwnerRequests.questionsCompleteEnds(ownerRequests?.open ?? [], sessionID: $0).isEmpty })
    }

    /// Move several picked sessions (Completed or Trash) back to Open; also the Undo of `deleteSessions`.
    func restoreSessions(_ ids: [String], toast: Bool = true) {
        guard let api, !ids.isEmpty else { return }
        for id in ids { revealTrashedSession(id) }
        Task { @MainActor in
            let (done, failed, error) = await settlePicked(ids) { try await api.restoreSession($0) }
            for id in done { sessionDetails.remove(id) }
            await reloadSessionLists()
            if failed > 0 {
                showToast(l10n.t(OrbitL10n.Sessions.consoleOpenSomeFailed, ["failed": .number(failed), "total": .number(ids.count)]), detail: error, tone: .error)
            }
            if toast, !done.isEmpty { showToast(l10n.t(OrbitL10n.Sessions.consoleOpenedCount, ["count": .number(done.count)]), tone: .info) }
        }
    }

    /// Permanently delete several picked trashed sessions — irreversible; the list confirms first.
    func purgeSessions(_ ids: [String]) {
        guard let api, !ids.isEmpty else { return }
        Task { @MainActor in
            let (done, failed, error) = await settlePicked(ids) { try await api.purgeSession($0) }
            for id in done { discardMissingSession(id) }
            await reloadSessionLists()
            if failed > 0 {
                showToast(l10n.t(OrbitL10n.Sessions.consolePurgeSomeFailed, ["failed": .number(failed), "total": .number(ids.count)]), detail: error, tone: .error)
            }
            if !done.isEmpty {
                showToast(l10n.t(OrbitL10n.Sessions.consolePurgedCount, ["count": .number(done.count)]), tone: .neutral, icon: "trash")
            }
        }
    }

    /// Empty one workspace's Trash: everything it lists, gone for good (`DELETE /sessions/trash`). The
    /// list confirms first, saying nothing can be recovered. `listed` leave the list on the click.
    func emptyTrash(workspaceID: String, listed: [String]) {
        guard let api else { return }
        for id in listed { agents?.discardSession(id) }
        Task { @MainActor in
            do {
                let purged = try await api.emptySessionTrash(workspaceID: workspaceID)
                for id in listed { discardMissingSession(id) }
                showToast(l10n.t(OrbitL10n.Sessions.consoleTrashEmptied), detail: l10n.t(OrbitL10n.Sessions.consolePurgedCount, ["count": .number(purged)]),
                          tone: .neutral, icon: "trash")
            } catch {
                showToast(l10n.t(OrbitL10n.Sessions.consoleEmptyTrashFailed), detail: toastDetail(error), tone: .error)
            }
            await reloadSessionLists()
        }
    }

    /// Rename a session's display title — web parity with the console header's inline rename.
    /// No capability gate: the server treats this as pure metadata and allows it in any status
    /// (dormant, completed, trashed), with no runner reload behind it. Blank is a no-op; committing
    /// an unchanged title still reaches the server because it is how a Project-managed title opts
    /// out of future synchronization (the same-text/ABA case).
    ///
    /// The new name is written into the loaded snapshots first so the header and the row change on
    /// the spot; the reload settles the authoritative value either way, which is also what reverts
    /// the optimistic patch when the server rejects the rename.
    func renameSession(_ id: String, title rawTitle: String) {
        guard let api else { return }
        let title = rawTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else { return }
        if title != session(id: id)?.title { patchSessionTitle(id, to: title) }
        Task { @MainActor in
            do { try await api.renameSession(id, title: title) }
            catch {
                showToast(l10n.t(OrbitL10n.Sessions.listRenameFailed), sessionID: id,
                          detail: toastDetail(error), tone: .error)
            }
            await reloadSessionLists()
        }
    }

    /// Write a title into every loaded copy of a row: the cross-agent Open snapshot (which also feeds
    /// the agent pane and Recents), the agent pane's own Completed / Trash list — those rows are not
    /// in the Open snapshot — and the cold-route detail cache the console header falls back to.
    private func patchSessionTitle(_ id: String, to title: String) {
        if let index = sessions.firstIndex(where: { $0.id == id }) {
            var list = sessions
            list[index] = list[index].settingTitle(title)
            applySessionSnapshot(list)
        }
        if let cached = sessionDetails.resolve(id) { sessionDetails.store(cached.settingTitle(title)) }
        agents?.applyRenamedSession(id, title: title)
    }

    /// Pin or unpin a session; the server floats pinned sessions to the top of every list.
    func setPinned(_ session: Session, pinned: Bool) {
        guard let api else { return }
        Task { @MainActor in
            do {
                if pinned { try await api.pinSession(session.id) }
                else { try await api.unpinSession(session.id) }
            } catch { return }
            await reloadSessionLists()
        }
    }

    // MARK: session tags

    /// Load the owner's tag library (best-effort — an older server without the endpoint leaves it
    /// empty, and the picker/chips simply don't appear).
    func loadSessionTags() async {
        guard let api else { return }
        if let tags = try? await api.listSessionTags() { sessionTags = tags }
    }

    /// Replace the full set of tags on a session (the picker sends its current selection), then
    /// refresh the on-screen lists so the row's dots and any tag grouping update.
    func setSessionTags(_ session: Session, tagIDs: [String]) {
        guard let api else { return }
        Task { @MainActor in
            do { _ = try await api.setSessionTags(session.id, tagIDs: tagIDs) }
            catch { return }
            await reloadSessionLists()
        }
    }

    /// Create a custom tag, then reload the library so the picker and filter chips show it.
    func createSessionTag(name: String, color: String) {
        guard let api else { return }
        Task { @MainActor in
            do { _ = try await api.createSessionTag(name: name, color: color) }
            catch { errorText = l10n.t(OrbitL10n.Sessions.consoleMoreTagCreateFailed); return }
            await loadSessionTags()
        }
    }

    /// Rename and/or recolor a custom tag, then reload the library + lists (a recolor changes the
    /// row dots, so the lists refresh too).
    func updateSessionTag(_ id: String, name: String? = nil, color: String? = nil) {
        guard let api else { return }
        Task { @MainActor in
            do { _ = try await api.updateSessionTag(id, name: name, color: color) }
            catch { errorText = l10n.t(OrbitL10n.Sessions.consoleMoreTagUpdateFailed); return }
            await loadSessionTags()
            await reloadSessionLists()
        }
    }

    /// Delete a custom tag; its links to sessions cascade away server-side, so reload the library
    /// and the lists (rows lose the dot).
    func deleteSessionTag(_ id: String) {
        guard let api else { return }
        Task { @MainActor in
            do { try await api.deleteSessionTag(id) }
            catch { errorText = l10n.t(OrbitL10n.Sessions.consoleMoreTagDeleteFailed); return }
            await loadSessionTags()
            await reloadSessionLists()
        }
    }

    /// A toast's Undo: the one it was posted with (`showToast(undo:)`), else moving its session back
    /// to Open.
    func undoToast(_ id: ToastItem.ID) {
        if let undo = toastUndo, undo.id == id {
            toastUndo = nil
            toasts.dismiss(id)
            undo.run()
            return
        }
        guard let toast = toasts.item(id), toast.canUndo, let sessionID = toast.sessionID else { return }
        moveSessionToOpen(sessionID)
        toasts.dismiss(id)
    }

    // MARK: the worktree bar's notice for a session without a worktree

    /// Initialize git… confirmed: the runner `git init`s the workspace's folder when its next session
    /// starts (`autoInitGit`). Reading the workspaces again settles the notice — the workspace has
    /// answered it for every session in it. Web's `enableIsoMut`.
    func initializeGit(inWorkspace workspaceID: String) {
        guard let api else { return }
        let workDir = agents?.agent(workspaceID)?.workDir
        Task { @MainActor in
            do { _ = try await api.updateAgent(workspaceID, UpdateAgentRequest(autoInitGit: true)) }
            catch {
                showToast(WorktreeBarLogic.gitSetupFailed(l10n: l10n), detail: APIClient.failureReason(error), tone: .error)
                return
            }
            showToast(WorktreeBarLogic.gitSetupQueued(l10n: l10n), detail: workDir)
            await agents?.load()
        }
    }

    /// The notice's ✕ on a folder that isn't a repository keeps it as a plain folder: worktree
    /// isolation off for the workspace — what its sessions already do — with Undo to turn it back on.
    /// Web's `keepSharedMut`.
    func setWorktreeIsolation(_ on: Bool, inWorkspace workspaceID: String) {
        guard let api else { return }
        let name = agents?.agent(workspaceID)?.name
        Task { @MainActor [self] in
            do { _ = try await api.updateAgent(workspaceID, UpdateAgentRequest(enableWorktree: on)) }
            catch {
                showToast(on ? WorktreeBarLogic.worktreeIsolationOnFailed(l10n: l10n)
                             : WorktreeBarLogic.worktreeIsolationOffFailed(l10n: l10n),
                          detail: APIClient.failureReason(error), tone: .error)
                return
            }
            if !on {
                showToast(WorktreeBarLogic.worktreeIsolationOff(workspaceName: name, l10n: l10n),
                          detail: WorktreeBarLogic.worktreeIsolationOffDetail(l10n: l10n), tone: .neutral,
                          undo: { [weak self] in self?.setWorktreeIsolation(true, inWorkspace: workspaceID) },
                          key: "keep-shared-\(workspaceID)")
            }
            await agents?.load()
        }
    }

    // MARK: landing setting (docs/design/protected-branch-landing.md §7, §8)

    /// The workspace's own read, which carries the `landing` block the list leaves out.
    func workspaceDetail(_ workspaceID: String) async -> Agent? {
        try? await api?.agent(workspaceID)
    }

    /// Choose how finished work reaches main; nil on success, else the server's reason. The workspace list is read
    /// again so every card that reads the mode (the Faster tip) follows it.
    func setLandingMode(_ mode: String, inWorkspace workspaceID: String) async -> String? {
        guard let api else { return "Not signed in." }
        do { _ = try await api.updateAgent(workspaceID, UpdateAgentRequest(landingMode: mode)) }
        catch { return APIClient.failureReason(error) }
        await agents?.load()
        return nil
    }

    // MARK: main checkout Git (docs/main-checkout-git-contract.md)

    /// A review model with no console behind it: the worktree isolation dialog's Review files, opened
    /// from a workspace's settings rather than a session.
    func makeMainCheckoutModel() -> MainCheckoutModel? {
        api.map { MainCheckoutModel(sessionID: "", api: $0) }
    }

    /// Sessions of a workspace still on a worktree of their own, as the Open list knows them: what
    /// turning worktree isolation off leaves where it is.
    func worktreeSessionCount(inWorkspace workspaceID: String) -> Int {
        sessions.filter { ($0.agent?.id ?? $0.agentId) == workspaceID && ($0.branch?.isEmpty == false) }.count
    }

    /// A new session in a workspace whose draft composer `stage` fills once it exists: where a share
    /// to a new session, or to one that is gone, lands (ShareHandoff.swift).
    func openNewSession(inWorkspace workspaceID: String, staging stage: @escaping (ConsoleModel) -> Void) {
        consoleRegistry?.pendingDraftStaging[workspaceID] = stage
        show(.compose(agentID: workspaceID, folderID: nil), agent: workspaceID)
    }

    /// Whether the Open list has been answered by the server this sign-in (not just restored).
    var openListLoaded: Bool { openListAnswered }

    /// A new session in a workspace, its composer holding `text` to read, change and send.
    func openNewSession(inWorkspace workspaceID: String, text: String) {
        consoleRegistry?.pendingDraftText[workspaceID] = text
        show(.compose(agentID: workspaceID, folderID: nil), agent: workspaceID)
    }

    /// Re-read the workspace list a few times after a main checkout action, so the bar follows the
    /// runner's next heartbeats (60 s apart) without waiting on the list's own refresh.
    func refreshMainCheckoutSoon() {
        Task { @MainActor [weak self] in
            for seconds in [5, 30, 70] as [TimeInterval] {
                // Not while the app cannot be seen (§4 R3): shown again, the read it missed is made once.
                await VisibilityGate.app.pause(seconds)
                await self?.agents?.load()
            }
        }
    }

    // MARK: a project's sessions page (iPhone, iPad, and the Mac's session column)

    private(set) var projectSessions: [Session] = []
    private(set) var projectSessionsLoading = false
    private(set) var projectSessionsError: String?
    /// The project's landing read, for the summary card's landing line (`ProjectPage.landingLine`).
    private(set) var projectSessionsIntegration: ProjectIntegrationView?
    private(set) var projectSessionsIntegrationReadAt: Date?
    private(set) var projectSessionsIntegrationReadFailed = false
    /// The page the state above is for. The page reads it so that nothing held for another address,
    /// and nothing before its own load has begun, is drawn as its own.
    private(set) var projectSessionsAddress: SessionProjectAddress?
    /// Each project's Completed members as its page last read them: what a poll takes them from,
    /// and what the page opens on when it comes back to the project. The Open members are always
    /// the app's own Open list's.
    private var projectCompletedSessions: [String: [Session]] = [:]
    /// When this page's members were last read; nil until a read has answered for it.
    private var projectSessionsReadAt: Date?
    /// The merge into main for the project whose sessions page is showing: the card under its
    /// progress card and the merges on its timeline (owner decision 2026-10-06).
    private(set) var projectSessionsMerge: ProjectMergeModel?
    /// The open items of the project whose sessions page is showing, read only while nobody has
    /// started it: what the progress card's start row is drawn from (`StartProject.pageRow`).
    private(set) var projectSessionsOpenItems: ProjectOpenItemsView?
    /// The project as its sessions page's ending is drawn from, read only while the project is done
    /// (`ProjectPage.drawsEnding`): the criteria document's own subject, the same read the
    /// conversation's settled card keeps.
    private(set) var projectSessionsDone: ProjectDoneSubject?
    private(set) var projectSessionsConfirmedAt: String?
    /// Who confirmed them.
    private(set) var projectSessionsConfirmedById: String?

    var projectSessionsColumn: SessionProjectAddress? { nav.projectSessionsColumn }
    var projectSessionsColumnDestination: SessionProjectAddress? { nav.projectSessionsColumnDestination }

    func openProjectSessions(_ address: SessionProjectAddress) {
        nav.enterProjectSessions(address)
    }

    #if os(iOS)
    /// Every drawer row's tap. The row of the destination already showing only closes the drawer;
    /// any other lands on its destination's root — another workspace's, on the folder page its list
    /// was left on (`NavState.switchWorkspace`). On a phone that is the destination's whole stack;
    /// in the iPad's sidebar column only the list column changes, and the detail keeps its page.
    func openDrawerDestination(_ destination: DrawerDestination, inColumn: Bool) {
        guard destination != drawerDestination else { return }
        switch destination {
        case .section(let section):
            selectedSection = section
            guard !inColumn else { return }
            nav.popToRoot()
            if section == .tasks { tasks?.showAll() }
            syncTaskDetailStore()
        case .workspace(let agentID):
            selectedSection = .agents
            if selectedAgentID != agentID {
                nav.switchWorkspace(from: selectedAgentID, to: agentID, folders: sessionFolders)
                selectedAgentID = agentID
            } else if nav.machineDraftOnTop != nil {
                nav.popToRoot()
            } else if inColumn {
                nav.leaveProjectSessions()
            } else {
                nav.popToRoot()
            }
        case .project(let projectID):
            openDrawerProject(projectID, inColumn: inColumn)
        case .machine(let runnerID):
            openMachineDraft(runnerID)
        case .guestSession(let sessionID):
            openGuestSession(sessionID)
        }
    }

    /// A drawer project row's tap: opens the project's coordinator conversation directly (matching
    /// macOS and desktop web). On a phone the conversation is that drawer row's own root page — the
    /// drawer's hamburger, left-edge swipe opens the drawer, and the bar's project button opens its
    /// sessions sheet. When the coordinator is not yet in the held lists, puts up the project's
    /// sessions page while loading and switches to the coordinator once it answers (staying on the
    /// sessions page if the project has no coordinator). On an iPad opens the coordinator beside the
    /// workspace's list, with the project's sessions in the right-hand column, as the Mac and web
    /// desktop do; the frame stays the drawer row's own, so the drawer keeps the project selected.
    func openDrawerProject(_ projectID: String, inColumn: Bool) {
        let key = PublicID.storageKey(projectID)
        let coordinator = (sessions + (agents?.allSessions ?? [])).first {
            $0.projectMembership?.role == .coordinator
                && $0.projectMembership.map { PublicID.storageKey($0.projectId) } == key
        }
        guard let agentID = coordinator.flatMap({ $0.agent?.id ?? $0.agentId })
                ?? selectedAgentID ?? orderedAgents.first?.id else { return openProject(projectID) }
        selectedSection = .agents
        if selectedAgentID != agentID {
            selectedAgentID = agentID
            nav.popToRoot()
        }
        let address = SessionProjectAddress(projectID: projectID, agentID: agentID, view: .open)
        if inColumn {
            nav.enterProjectSessions(address, asDestination: true)
            setIPadProjectColumnFolded(false)
            if let coordinator {
                openProjectMember(coordinator, push: false)
            } else {
                openProjectCoordinatorDefault(address, inColumn: true)
            }
            return
        }
        if let coordinator {
            sessionDetails.store(coordinator)
            nav.path = [.console(sessionID: coordinator.id, origin: .projectDestination(projectID: projectID))]
            return
        }
        nav.path = [.sessionProject(address, asDestination: true)]
        openProjectCoordinatorDefault(address, inColumn: false)
    }

    private func openProjectCoordinatorDefault(_ address: SessionProjectAddress, inColumn: Bool) {
        Task {
            await loadProjectSessions(address)
            let members = projectSessions.filter { !$0.isLanding }
            guard let target = members.first(where: { $0.projectMembership?.role == .coordinator })
                    ?? (inColumn ? members.first : nil) else { return }
            if inColumn {
                guard nav.projectSessionsColumn == address else { return }
                let key = PublicID.storageKey(address.projectID)
                if let selectedID = selectedAgentSessionID,
                   let currentProject = session(id: selectedID)?.projectMembership?.projectId,
                   PublicID.storageKey(currentProject) == key {
                    return
                }
                openProjectMember(target, push: false)
            } else {
                guard nav.path == [.sessionProject(address, asDestination: true)] else { return }
                sessionDetails.store(target)
                nav.path = [.console(sessionID: target.id, origin: .projectDestination(projectID: address.projectID))]
            }
        }
    }

    #endif

    /// A project's sessions page over its coordinator's workspace (or the one already showing).
    /// Without any workspace it opens the project's page. On a phone it is the stack's whole content,
    /// the project's own page, rather than a page pushed over that workspace's list.
    func openProjectSessions(_ projectID: String, inColumn: Bool) {
        let key = PublicID.storageKey(projectID)
        let coordinator = (sessions + (agents?.allSessions ?? [])).first {
            $0.projectMembership?.role == .coordinator
                && $0.projectMembership.map { PublicID.storageKey($0.projectId) } == key
        }
        guard let agentID = coordinator.flatMap({ $0.agent?.id ?? $0.agentId })
                ?? selectedAgentID ?? orderedAgents.first?.id else { return openProject(projectID) }
        selectedSection = .agents
        if selectedAgentID != agentID {
            selectedAgentID = agentID
            nav.popToRoot()
        }
        let address = SessionProjectAddress(projectID: projectID, agentID: agentID, view: .open)
        // A column shell (the Mac, the iPad) opens the coordinator with the project's sessions in
        // the right-hand column beside it.
        if inColumn {
            #if os(iOS)
            setIPadProjectColumnFolded(false)
            #endif
            nav.enterProjectSessions(address)
            if let coordinator {
                openProjectMember(coordinator, push: false)
            } else {
                openProjectDefaultSession(address)
            }
            return
        }
        nav.path = [.sessionProject(address, asDestination: true)]
    }

    func leaveProjectSessions(_ projectID: String? = nil) {
        nav.leaveProjectSessions(projectID)
    }

    /// Project membership spans Workspaces; this request deliberately has no runner/agent filter.
    /// A new address opens on what the app already holds of the project — its Open members from
    /// the app's Open list, a workspace list's rows, the Completed ones its page last read — rather
    /// than on none, and the read replaces them when it answers.
    func loadProjectSessions(_ address: SessionProjectAddress) async {
        guard let api else { return }
        let key = PublicID.storageKey(address.projectID)
        if projectSessionsAddress != address {
            projectSessionsAddress = address
            projectSessions = SessionProjectMembers.members(
                of: address.projectID,
                in: sessions + (agents?.allSessions ?? []) + (projectCompletedSessions[key] ?? []))
            projectSessionsReadAt = nil
            projectSessionsError = nil
            projectSessionsIntegration = nil
            projectSessionsIntegrationReadAt = nil
            projectSessionsIntegrationReadFailed = false
            projectSessionsOpenItems = nil
            projectSessionsDone = nil
        }
        projectSessionsLoading = true
        defer { if projectSessionsAddress == address { projectSessionsLoading = false } }
        do {
            let openRead = Task {
                try await api.listSessions(view: .open, projectId: address.projectID)
            }
            let completedRead = Task {
                try await api.listSessions(view: .completed, projectId: address.projectID,
                                       limit: SessionListPage.projectCap)
            }
            defer {
                openRead.cancel()
                completedRead.cancel()
            }
            let rows = try await openRead.value + completedRead.value
            guard projectSessionsAddress == address, !Task.isCancelled else { return }
            // An older server may ignore projectId. It must never put unrelated sessions here, nor a
            // row on its way to Trash (`trashingSessions`).
            let kept = SessionFilter.removing(trashingSessions, from: rows)
            let members = SessionProjectMembers.members(of: address.projectID, in: kept)
                .filter { !$0.isLanding }
            projectSessions = members
            projectCompletedSessions[key] = members.filter { $0.effectiveLifecycleState != .open }
            projectSessionsReadAt = Date()
            projectSessionsError = nil
            for row in projectSessions { sessionDetails.store(row) }
        } catch {
            guard projectSessionsAddress == address, !Task.isCancelled else { return }
            projectSessionsError = APIClient.failureReason(error)
        }
    }

    /// One poll of the page's members that asks again for neither list unless something moved. The
    /// Open members are the app's own Open list's, kept current by its poll and the control stream;
    /// the Completed ones are read again only when an Open member has left that list — how a
    /// session joins them from here — or `SessionProjectMembers.completedRefresh` after the last
    /// read. Until a read has answered for this page, or before the server has answered the app's
    /// Open list (`openListAnswered`), a poll is the full read.
    func pollProjectSessions(_ address: SessionProjectAddress) async {
        guard let api, projectSessionsAddress == address else { return }
        guard projectSessionsError == nil, let readAt = projectSessionsReadAt, openListAnswered else {
            return await loadProjectSessions(address)
        }
        let key = PublicID.storageKey(address.projectID)
        let poll = SessionProjectMembers.poll(
            shown: projectSessions.filter { !$0.isLanding },
            projectID: address.projectID, openList: sessions,
            completed: projectCompletedSessions[key] ?? [])
        if poll.members != projectSessions { projectSessions = poll.members }
        guard poll.moved || Date().timeIntervalSince(readAt) >= SessionProjectMembers.completedRefresh else { return }
        do {
            let rows = try await api.listSessions(view: .completed, projectId: address.projectID,
                                                 limit: SessionListPage.projectCap)
            guard projectSessionsAddress == address, !Task.isCancelled else { return }
            let kept = SessionFilter.removing(trashingSessions, from: rows)
            let completed = SessionProjectMembers.members(of: address.projectID, in: kept)
                .filter { !$0.isLanding }
            projectCompletedSessions[key] = completed
            projectSessionsReadAt = Date()
            let members = SessionProjectMembers.members(of: address.projectID, in: sessions + completed)
            if members != projectSessions { projectSessions = members }
            for row in completed { sessionDetails.store(row) }
        } catch {
            guard projectSessionsAddress == address, !Task.isCancelled else { return }
            projectSessionsError = APIClient.failureReason(error)
        }
    }

    /// One poll of the landing line's read, beside the members' reads rather than behind them: it
    /// is the live line, and the member lists are the slowest reads the page makes. A read that
    /// fails keeps the last answer and says it is stale.
    func loadProjectIntegration(_ address: SessionProjectAddress) async {
        guard let api else { return }
        let integration = try? await api.projectIntegration(address.projectID)
        guard projectSessionsAddress == address, !Task.isCancelled else { return }
        if let integration {
            projectSessionsIntegration = integration
            projectSessionsIntegrationReadAt = Date()
            projectSessionsIntegrationReadFailed = false
        } else {
            projectSessionsIntegrationReadFailed = true
        }
    }

    /// Whether the page's landing card, or its merge card, has a job running — a progress no event
    /// reports, so the page reads that card every 4 s while it shows one (`ViewPoll`'s exception).
    var projectSessionsLandingRunning: Bool { ProjectPage.landingRunning(projectSessionsIntegration) }
    var projectSessionsMergeRunning: Bool { ProjectPage.mergeRunning(projectSessionsMerge?.current) }

    /// Retry, on a landing job the server judged timed out, from the page's job list
    /// (`ProjectLandingJobsSheet`): its silent generation ends and the next one is queued. Throws
    /// what the server answered, for the job's row to say; the page reads its line again itself.
    func retryIntegrationJob(_ projectID: String, jobID: String) async throws {
        guard let api else { throw APIError.notConfigured }
        _ = try await api.retryIntegrationJob(projectID, jobID: jobID)
    }

    /// "Land without the check" on a landing in flight (§2.4 J-S5), from the landing card. Throws
    /// what the server answered, for the card to say; the page reads its line again itself.
    func skipLandingCheck(_ projectID: String, taskID: String) async throws {
        guard let api else { throw APIError.notConfigured }
        try await api.skipLandingCheck(projectID, taskID: taskID)
    }

    /// End a running job whose runner stopped reporting (J-T10), from the merge card's timed-out
    /// doors and the landing page. The page re-reads what it drew from afterwards.
    func abandonIntegrationJob(_ projectID: String, jobID: String) async throws {
        guard let api else { throw APIError.notConfigured }
        try await api.abandonIntegrationJob(projectID: projectID, jobID: jobID)
    }

    /// Re-run a timed-out merge check on the same candidate (revision 16), from the merge card's
    /// timed-out doors. The caller names the reason the door records.
    func rerunPromotionCheck(_ projectID: String, promotionID: String, reason: String) async throws {
        guard let api else { throw APIError.notConfigured }
        try await api.rerunPromotionCheck(projectID: projectID, promotionID: promotionID, reason: reason)
    }

    /// One poll of the page's merge into main. Kept apart from `loadProjectSessions` so the
    /// sessions are on screen before the promotion reads answer; another project's merge is
    /// dropped the moment the address changes, never shown under this one.
    func loadProjectMerge(_ address: SessionProjectAddress, force: Bool = false) async {
        guard let api else { return }
        if projectSessionsMerge?.projectID != address.projectID {
            projectSessionsMerge = ProjectMergeModel(projectID: address.projectID, api: api)
        }
        await projectSessionsMerge?.load(force: force)
    }

    /// One poll of what the page's start row needs (docs/mocks/project-start-sessions-page): the
    /// project's open items, including the start request and the owner's latest Not yet answer.
    /// A failed read keeps the last answer rather than drawing none.
    func loadProjectStart(_ address: SessionProjectAddress) async {
        guard let api else { return }
        let items = try? await api.projectOpenItems(projectID: address.projectID)
        guard projectSessionsAddress == address, !Task.isCancelled, let items else { return }
        projectSessionsOpenItems = items
    }

    /// One poll of what the page's ending is drawn from (docs/mocks/project-done-sessions-page,
    /// owner decision 2026-10-10): the project document's own subject — the same read, and the same
    /// card, the conversation's settled branch keeps — while the project is done. The sidebar's rows
    /// are the Open projects, so a row that is not Open, or none at all, is the state that may be
    /// done; the document is the only read that says which. A project that is not done reads nothing
    /// and keeps nothing, and a read that fails keeps the last answer rather than drawing none.
    func loadProjectDone(_ address: SessionProjectAddress) async {
        guard let api else { return }
        let key = PublicID.storageKey(address.projectID)
        let row = projects?.sidebarProjects.first { PublicID.storageKey($0.id) == key }
        guard row?.status != .open else {
            if projectSessionsAddress == address { projectSessionsDone = nil }
            return
        }
        let document = try? await api.projectCriteria(projectID: address.projectID)
        guard projectSessionsAddress == address, !Task.isCancelled, let document else { return }
        let confirmation: RecordedStandardSetConfirmation?
        if document.doneBy == .derived {
            let standing = try? await api.acceptanceConfirmation(projectID: address.projectID)
            confirmation = standing?.confirmation
        } else {
            confirmation = nil
        }
        guard projectSessionsAddress == address, !Task.isCancelled else { return }
        projectSessionsDone = document.doneSubject
        projectSessionsConfirmedAt = confirmation?.confirmedAt
        projectSessionsConfirmedById = confirmation?.confirmedById
    }

    /// A member may belong to another Workspace. Carry its record into the console's cache, which
    /// is where its console reads that Workspace from. A phone pushes the console over the page it
    /// was opened from and leaves the Workspace beneath alone, so back retraces the way in to the
    /// Workspace the project's page was entered from (owner, 2026-10-06). A wide shell's list column
    /// follows the console into its Workspace, without replacing the project page underneath it.
    func openProjectMember(_ session: Session, push: Bool) {
        sessionDetails.store(session)
        let node = NavNode.console(sessionID: session.id, origin: .list)
        if push {
            self.push(node)
        } else {
            if let agentID = session.agent?.id ?? session.agentId { selectedAgentID = agentID }
            nav.selectConsole(node)
        }
    }

    /// A row clicked in the right-hand project column (the Mac's and the iPad's): only the
    /// conversation switches. The sidebar and the session list stay on the workspace they show, even
    /// for a member filed in another one, as on web desktop (owner 2026-12-14,
    /// docs/mocks/project-column-member-switch). The console reads the member's workspace from its
    /// stored record (`agentID(for:)`).
    func selectProjectColumnMember(_ session: Session) {
        sessionDetails.store(session)
        nav.selectConsole(.console(sessionID: session.id, origin: .list))
    }

    /// Have a conversation about to open land on the card it is waiting on you with.
    func focusWaitingCard(in session: Session) {
        consoleRegistry?.model(for: session.id, agentID: session.agent?.id ?? session.agentId).focusWaitingCard()
    }

    /// A project row whose line says a member is waiting on you (owner 2026-11-14,
    /// `SessionProjectSheet.RowTap.waitingMember`): that member's conversation, opened at the top of
    /// its waiting card rather than at the transcript's end. A phone pushes it over the list, as it
    /// pushes the coordinator; a column shell opens the project's page in its session column and
    /// selects the member beside it, as the web desktop does.
    func openWaitingMember(_ session: Session, project: SessionProjectAddress, push: Bool) {
        focusWaitingCard(in: session)
        if !push { openProjectSessions(project) }
        openProjectMember(session, push: push)
    }

    // MARK: session folders (docs/session-folders-move-design.md §3–4)

    /// The project's session count, read by both the project sessions button and the page's
    /// "Project · N sessions" (`SessionProjectSheet.sessionCount`). Nil until the page's read has
    /// answered for this project.
    func projectSessionCount(_ projectID: String) -> Int? {
        SessionProjectSheet.sessionCount(
            projectID: projectID,
            page: projectSessionsAddress.map { ($0.projectID, projectSessions) },
            answered: projectSessionsReadAt != nil)
    }

    /// Whether the project sessions button spins: anything the page it opens shows as active — a
    /// member or landing session working (the spinner) or with a background job in flight (the
    /// breathing glyph), a landing job running or queued, or a merge into main being checked or
    /// landing. False until the page's read holds this project.
    func projectActive(_ projectID: String) -> Bool {
        guard let address = projectSessionsAddress,
              PublicID.storageKey(address.projectID) == PublicID.storageKey(projectID) else { return false }
        if let integration = projectSessionsIntegration,
           projectSessionsLandingRunning || integration.integratingCount + integration.queuedCount > 0
            || integration.inFlight != nil || integration.inFlightJobs?.isEmpty == false {
            return true
        }
        if projectSessionsMerge?.projectID == address.projectID, projectSessionsMergeRunning { return true }
        return projectSessions.contains { session in
            let glyph = SessionStatusGlyph.make(for: session, watching: watches?.summary(for: session.id))
            return glyph.shape == .spinner || glyph.pulse
        }
    }

    #if os(macOS)
    private static let projectColumnFoldedKey = "orbit.projectColumnFolded"

    /// Whether the Mac's right-hand Project Sessions column was folded by hand (web
    /// `orbit.projectColumnFolded`). Stays folded across session and project switches until the
    /// conversation header's Project sessions button unfolds it, or the open conversation is promoted
    /// to a project's coordinator.
    private(set) var macProjectColumnFolded: Bool = UserDefaults.standard.bool(forKey: "orbit.projectColumnFolded")
    /// Last measured width of the Mac detail pane and column, for board 4's narrow-window auto-fold.
    /// Kept `@ObservationIgnored` so window-resize pixels never trigger `@Observable` invalidations
    /// unless the boolean `macProjectColumnCrowds` threshold actually flips.
    @ObservationIgnored private var macProjectColumnDetailWidth: Double?
    @ObservationIgnored private var macProjectColumnWidth: Double = 320
    private var macProjectColumnCrowds = false
    /// Unfolded on demand by the header button while the window is too narrow for four columns
    /// (docs/mocks/project-sessions-column, board 4): floats over the conversation's right edge
    /// until folded or the window widens.
    private(set) var macProjectColumnOnDemand = false

    /// Latest measured detail width (untracked), read when opening the narrow overlay or dragging
    /// the column divider without forcing `@State` resize churn on `AgentConsoleDetail`.
    var macProjectColumnLastDetailWidth: Double? { macProjectColumnDetailWidth }

    func updateMacProjectColumnLayout(detailWidth: Double, columnWidth: Double) {
        let nextDetail: Double? = detailWidth > 0 ? detailWidth : nil
        macProjectColumnDetailWidth = nextDetail
        macProjectColumnWidth = columnWidth
        let nextCrowds = SessionProjectSheet.desktopColumnVisibility(
            hasProject: true,
            handFolded: false,
            detailWidth: nextDetail,
            columnWidth: columnWidth,
            onDemand: false
        ).crowds
        if macProjectColumnCrowds != nextCrowds {
            macProjectColumnCrowds = nextCrowds
        }
        if (!nextCrowds || nav.projectSessionsColumn == nil) && macProjectColumnOnDemand {
            macProjectColumnOnDemand = false
        }
    }

    func setMacProjectColumnFolded(_ folded: Bool) {
        if macProjectColumnFolded != folded {
            macProjectColumnFolded = folded
        }
        if folded {
            restoreMacProjectColumnWindow()
        } else if macProjectColumnVisibility.crowds, nav.projectSessionsColumn != nil {
            widenMacWindowForProjectColumn()
        }
        let nextOnDemand = !folded && macProjectColumnVisibility.crowds
        if macProjectColumnOnDemand != nextOnDemand {
            macProjectColumnOnDemand = nextOnDemand
        }
        UserDefaults.standard.set(folded, forKey: Self.projectColumnFoldedKey)
    }

    /// The window this model widened to dock the project column, with its frame before and after,
    /// so folding the column gives the width back unless the window was moved or resized since.
    @ObservationIgnored private weak var macProjectColumnWidenedWindow: NSWindow?
    @ObservationIgnored private var macProjectColumnWidened: (before: NSRect, after: NSRect)?
    /// The window the column's header button was pressed in; a test points it at its own window.
    @ObservationIgnored var macProjectColumnHostWindow: () -> NSWindow? = { NSApp.keyWindow ?? NSApp.mainWindow }

    /// Unfolding the column while the conversation is too narrow for it widens the window by the
    /// shortfall so it docks beside the conversation; only when the screen has no room left (or the
    /// window is full screen) does it float over the conversation instead.
    private func widenMacWindowForProjectColumn() {
        guard let window = macProjectColumnHostWindow(),
              !window.styleMask.contains(.fullScreen),
              let visible = window.screen?.visibleFrame,
              let detailWidth = macProjectColumnDetailWidth,
              let frame = SessionProjectSheet.widenedWindowFrame(
                  window: window.frame, visible: visible, maxWidth: window.maxSize.width,
                  detailWidth: detailWidth, columnWidth: macProjectColumnWidth)
        else { return }
        let before = window.frame
        window.setFrame(frame, display: true)
        macProjectColumnWidenedWindow = window
        macProjectColumnWidened = (before, window.frame)
        // The panel measures the new width on its next layout pass; take it now so the column
        // docks straight away instead of floating for a frame.
        updateMacProjectColumnLayout(detailWidth: detailWidth + Double(window.frame.width - before.width),
                                     columnWidth: macProjectColumnWidth)
    }

    private func restoreMacProjectColumnWindow() {
        guard let widened = macProjectColumnWidened else { return }
        macProjectColumnWidened = nil
        guard let window = macProjectColumnWidenedWindow, window.frame == widened.after,
              !window.styleMask.contains(.fullScreen) else { return }
        window.setFrame(widened.before, display: true)
    }

    var macProjectColumnVisibility: SessionProjectSheet.DesktopColumnVisibility {
        _ = macProjectColumnCrowds
        let hasProject = nav.projectSessionsColumn != nil && !composingAgentSession
            && guestSessionID == nil && machineDraftRunnerID == nil
        return SessionProjectSheet.desktopColumnVisibility(
            hasProject: hasProject,
            handFolded: macProjectColumnFolded,
            detailWidth: macProjectColumnDetailWidth,
            columnWidth: macProjectColumnWidth,
            onDemand: macProjectColumnOnDemand)
    }

    /// Whether the currently open Mac right-hand project column is floating as an overlay over the
    /// conversation because the window is too narrow to dock all four columns (board 4).
    var macProjectColumnOverlay: Bool { macProjectColumnVisibility.overlay }

    /// The project sessions column currently visible on the right of the Mac's conversation pane, or
    /// nil while folded (by hand or auto-folded for narrow windows), composing a new session,
    /// viewing a guest session, or setting up a machine.
    var macProjectColumnAddress: SessionProjectAddress? {
        guard macProjectColumnVisibility.open, macSessionSettingsID == nil else { return nil }
        return nav.projectSessionsColumn
    }

    /// Whether the open conversation's Session settings stand in the right-hand column (web
    /// `SessionSettingsDrawer` `variant="column"`, docs/mocks/session-settings-column). They take the
    /// Project sessions column's slot, one column at a time: that column's own state is left alone,
    /// so closing the settings brings it back. Belongs to the session it was opened on, as on the
    /// web (`WorkspaceView.tsx`): switching sessions or leaving the conversation closes it.
    private(set) var macSessionSettingsOpen = false
    /// Set by Rename… for the column's Name field to take focus (board ④); the field clears it.
    var macSessionSettingsFocusName = false

    /// The session whose settings the column shows, or nil while it is closed or the pane shows no session.
    var macSessionSettingsID: String? {
        guard macSessionSettingsOpen, !composingAgentSession, guestSessionID == nil,
              machineDraftRunnerID == nil else { return nil }
        return selectedAgentSessionID
    }

    /// A click on the conversation's title, or ⋯ Settings…: opens the column, or closes it when open.
    func toggleMacSessionSettings() {
        if macSessionSettingsID != nil, !macAssistantOpen {
            closeMacSessionSettings()
        } else if selectedAgentSessionID != nil {
            closeMacAssistant()
            closeMacFilePreview()
            macSessionSettingsOpen = true
        }
    }

    /// ⋯ Rename…: opens the column with its Name field focused.
    func renameInMacSessionSettings() {
        guard selectedAgentSessionID != nil else { return }
        closeMacAssistant()
        closeMacFilePreview()
        macSessionSettingsOpen = true
        macSessionSettingsFocusName = true
    }

    func closeMacSessionSettings() {
        if macSessionSettingsOpen { macSessionSettingsOpen = false }
        if macSessionSettingsFocusName { macSessionSettingsFocusName = false }
    }

    func isMacProjectColumnShowing(_ projectID: String) -> Bool {
        if macFilePreview != nil || macAssistantOpen { return false }
        guard let shown = macProjectColumnAddress else { return false }
        return PublicID.storageKey(shown.projectID) == PublicID.storageKey(projectID)
    }

    /// Title of the project whose sessions column sits behind the file preview panel, for the
    /// panel's `"‹ <Project>"` back button.
    var macProjectColumnTitle: String {
        guard let address = macProjectColumnAddress else { return "Project" }
        let project = projects?.sidebarProjects.first { $0.id == address.projectID }
            ?? projects?.project(address.projectID)
        return project?.title
            ?? projectSessions.first?.projectMembership?.projectTitle
            ?? selectedAgentSessionID.flatMap { session(id: $0)?.projectMembership?.projectTitle }
            ?? "Project"
    }

    /// Whether the Mac shell currently hosts a right-hand file preview column beside the active
    /// detail pane (active conversation on `.agents`, or a selected project on `.projects`, matching
    /// web's `WorkspaceView` + `AppShell` right preview sidebar).
    var macFilePreviewPanelAvailable: Bool {
        switch selectedSection {
        case .agents:
            guard !composingAgentSession,
                  guestSessionID == nil,
                  machineDraftRunnerID == nil,
                  let sid = selectedAgentSessionID else { return false }
            return session(id: sid)?.effectiveLifecycleState != .trash
        case .projects:
            return selectedProjectID != nil
        default:
            return false
        }
    }

    /// Open `request` in the Mac's right-hand preview column, or close it if the same file is
    /// already open (toggle behavior matching web `PreviewFileChip`).
    func openMacFilePreview(_ request: FilePreviewRequest) {
        if macFilePreview?.key == request.key, !macAssistantOpen {
            closeMacFilePreview()
            return
        }
        closeMacAssistant()
        macFilePreview = request
        if taskOverPageID != nil {
            closeTaskOverPage()
        }
    }

    /// Close the Mac's right-hand file preview column and reset its expanded state.
    func closeMacFilePreview() {
        if macFilePreview != nil { macFilePreview = nil }
        if macFilePreviewExpanded { macFilePreviewExpanded = false }
    }

    /// Close button (`✕`) on the file preview column: closes the file and also folds an underlying
    /// Project Sessions column, matching web `WorkspaceView.tsx` (`onClose`).
    func closeMacFilePreviewAndProjectColumn() {
        closeMacFilePreview()
        if macProjectColumnAddress != nil {
            setMacProjectColumnFolded(true)
        }
    }

    func isMacFilePreviewOpen(key: String) -> Bool {
        macFilePreview?.key == key
    }

    /// The address the Mac's conversation header button reads and toggles for `projectID`.
    func macProjectButtonAddress(for projectID: String, session: Session?) -> SessionProjectAddress {
        SessionProjectSheet.address(projectID: projectID, shown: projectSessionsAddress,
                                    agentID: session?.agent?.id ?? session?.agentId ?? selectedAgentID ?? "")
    }

    /// The Mac conversation header's Project sessions button: folds/unfolds the column of the open
    /// conversation's project (floating on demand when narrow), or opens it if another (or no)
    /// project column is attached.
    func toggleMacProjectColumn(projectID: String, session: Session?) {
        // The settings hold the slot: the button gives it back to the project's sessions.
        let wasShowingFile = macFilePreview != nil || macSessionSettingsID != nil || macAssistantOpen
        closeMacAssistant()
        closeMacSessionSettings()
        closeMacFilePreview()
        if let current = nav.projectSessionsColumn,
           PublicID.storageKey(current.projectID) == PublicID.storageKey(projectID) {
            if wasShowingFile {
                setMacProjectColumnFolded(false)
            } else {
                setMacProjectColumnFolded(macProjectColumnVisibility.open)
            }
        } else {
            nav.enterProjectSessions(macProjectButtonAddress(for: projectID, session: session))
            setMacProjectColumnFolded(false)
        }
    }

    /// Clicking a project row in the Mac's sidebar (`SectionSidebar`): opens the project's
    /// coordinator conversation as that row's destination (`asDestination: true`), dropping the
    /// workspace's middle session list and lighting the project's row instead of the workspace's
    /// (web `TasksSidePanel.openProject` + `WorkspaceView` `projectRowPage`, owner 2026-12-16,
    /// docs/mocks/project-row-opens-coordinator). With no workspace or no sessions in the project,
    /// opens the project's own page (`/projects/<id>`).
    func openMacSidebarProject(_ projectID: String) {
        let coordinator = heldCoordinator(for: projectID)
        guard let agentID = coordinator.flatMap({ $0.agent?.id ?? $0.agentId })
                ?? selectedAgentID ?? orderedAgents.first?.id else { return openProject(projectID) }
        let hadActiveConversation = selectedSection == .agents
            && !composingAgentSession && guestSessionID == nil && machineDraftRunnerID == nil
            && selectedAgentSessionID != nil
        selectedSection = .agents
        if selectedAgentID != agentID {
            selectedAgentID = agentID
            nav.popToRoot()
        } else if !hadActiveConversation {
            nav.popToRoot()
        }
        let address = SessionProjectAddress(projectID: projectID, agentID: agentID, view: .open)
        nav.enterProjectSessions(address, asDestination: true)
        if let coordinator {
            openProjectMember(coordinator, push: false)
        } else {
            openMacSidebarProjectDefaultSession(address)
        }
    }

    private func openMacSidebarProjectDefaultSession(_ address: SessionProjectAddress) {
        Task {
            await loadProjectSessions(address)
            guard selectedSection == .agents,
                  nav.projectSessionsColumnDestination == address else { return }
            let members = projectSessions.filter { !$0.isLanding }
            if let coordinator = members.first(where: { $0.projectMembership?.role == .coordinator }) {
                if let coordAgentID = coordinator.agent?.id ?? coordinator.agentId,
                   coordAgentID != address.agentID {
                    let resolved = SessionProjectAddress(projectID: address.projectID, agentID: coordAgentID, view: address.view)
                    projectSessionsAddress = resolved
                    nav.enterProjectSessions(resolved, asDestination: true)
                }
                openProjectMember(coordinator, push: false)
                return
            }
            let key = PublicID.storageKey(address.projectID)
            if let selectedID = selectedAgentSessionID,
               let currentProject = session(id: selectedID)?.projectMembership?.projectId,
               PublicID.storageKey(currentProject) == key {
                return
            }
            if let first = members.first {
                openProjectMember(first, push: false)
            } else if projectSessionsError == nil {
                nav.leaveProjectSessions(address.projectID)
                openProject(address.projectID)
            }
        }
    }

    /// Clicking a project row in the Mac's session list: keeps the workspace list in place, opens
    /// the waiting session (at its waiting card) or the coordinator, and attaches the project's
    /// right-hand column. A hand fold stays folded, matching web desktop.
    func openMacProjectRow(_ row: SessionProjectRow, address: SessionProjectAddress) {
        let held = sessions + (agents?.allSessions ?? [])
        switch SessionProjectSheet.desktopRowTap(row, held: held) {
        case .waiting(let session):
            openWaitingMember(session, project: address, push: false)
        case .coordinator(let coordinator):
            nav.enterProjectSessions(address)
            openProjectMember(coordinator, push: false)
        case .columnOnly:
            nav.enterProjectSessions(address)
            openProjectDefaultSession(address)
        }
    }

    /// Stepping onto a project row via ↑/↓ in the Mac's session list: opens its coordinator beside
    /// the project's right-hand column.
    func openMacProjectRowBySelection(_ row: SessionProjectRow, agentID: String, view: SessionView) {
        let address = SessionProjectAddress(projectID: row.projectId, agentID: agentID, view: view)
        nav.enterProjectSessions(address)
        if let coordinator = row.coordinator {
            openProjectMember(coordinator, push: false)
        } else {
            openProjectDefaultSession(address)
        }
    }

    /// Opening a project's sessions from a row's context menu on the Mac: attaches and unfolds the
    /// right-hand column, opening `opening` (or the coordinator / first member) if needed.
    func openMacProjectSessions(_ address: SessionProjectAddress, opening target: Session? = nil) {
        setMacProjectColumnFolded(false)
        nav.enterProjectSessions(address)
        if let target {
            openProjectMember(target, push: false)
            return
        }
        let key = PublicID.storageKey(address.projectID)
        if let selectedID = selectedAgentSessionID,
           let currentProject = session(id: selectedID)?.projectMembership?.projectId,
           PublicID.storageKey(currentProject) == key {
            return
        }
        if let coordinator = heldCoordinator(for: address.projectID) {
            openProjectMember(coordinator, push: false)
        } else {
            openProjectDefaultSession(address)
        }
    }

    /// The open conversation was promoted to a project's coordinator while open (`project_create`):
    /// unfold and attach that project's right-hand column, matching web desktop.
    func promoteOpenSessionToCoordinator(projectID: String, session: Session) {
        setMacProjectColumnFolded(false)
        nav.enterProjectSessions(macProjectButtonAddress(for: projectID, session: session))
    }

    #endif

    /// Keep the right-hand project column (the Mac's and the iPad's) aligned with the newly selected
    /// conversation: a session in no project closes it; a member of another project switches it; a
    /// member of the same project keeps it. On the Mac, a coordinator selected with no column attached
    /// attaches its project's (a phone's stack would gain a page under the conversation, so it does not).
    private func syncProjectColumn(for sessionID: String) {
        let current = nav.projectSessionsColumn
        #if !os(macOS)
        guard current != nil else { return }
        #endif
        let view = selectedAgentID.map { sessionListView(for: $0) } ?? .open
        let next = SessionProjectSheet.columnFollowingSelection(
            current: current,
            session: session(id: sessionID),
            fallbackAgentID: selectedAgentID ?? "",
            view: view)
        if let next {
            if next != current { nav.enterProjectSessions(next) }
        } else if current != nil {
            nav.leaveProjectSessions()
        }
    }

    private func heldCoordinator(for projectID: String) -> Session? {
        let key = PublicID.storageKey(projectID)
        return (sessions + (agents?.allSessions ?? []) + (projectCompletedSessions[key] ?? [])).first {
            $0.projectMembership?.role == .coordinator
                && $0.projectMembership.map { PublicID.storageKey($0.projectId) } == key
        }
    }

    /// A project column opened with no coordinator held: once the project's sessions are read, open
    /// its coordinator, or its first member, unless the conversation is already one of them.
    func openProjectDefaultSession(_ address: SessionProjectAddress) {
        Task {
            await loadProjectSessions(address)
            guard nav.projectSessionsColumn == address else { return }
            let key = PublicID.storageKey(address.projectID)
            if let selectedID = selectedAgentSessionID,
               let currentProject = session(id: selectedID)?.projectMembership?.projectId,
               PublicID.storageKey(currentProject) == key {
                return
            }
            let members = projectSessions.filter { !$0.isLanding }
            guard let target = members.first(where: { $0.projectMembership?.role == .coordinator }) ?? members.first else {
                return
            }
            openProjectMember(target, push: false)
        }
    }

    #if os(iOS)
    /// Whether the iPad's right-hand Project sessions column was folded by hand (web and the Mac's
    /// `orbit.projectColumnFolded`). Stays folded across session and project switches until the
    /// conversation header's Project sessions button unfolds it.
    private(set) var iPadProjectColumnFolded: Bool = UserDefaults.standard.bool(forKey: "orbit.projectColumnFolded")
    /// Unfolded by the header button while the conversation is too narrow to dock the column beside
    /// it (docs/mocks/project-sessions-column, board 4): it floats over the conversation's right edge
    /// until folded or the pane widens.
    private(set) var iPadProjectColumnOnDemand = false
    /// Last measured width of the iPad's detail pane (untracked, so resizing only invalidates when
    /// `iPadProjectColumnCrowds` flips).
    @ObservationIgnored private var iPadProjectColumnDetailWidth: Double?
    private var iPadProjectColumnCrowds = false
    /// The iPad column's width: the web's and the Mac's default.
    static let iPadProjectColumnWidth: Double = 320

    func updateIPadProjectColumnLayout(detailWidth: Double) {
        iPadProjectColumnDetailWidth = detailWidth > 0 ? detailWidth : nil
        let crowds = SessionProjectSheet.desktopColumnVisibility(
            hasProject: true, handFolded: false, detailWidth: iPadProjectColumnDetailWidth,
            columnWidth: Self.iPadProjectColumnWidth, onDemand: false).crowds
        if iPadProjectColumnCrowds != crowds { iPadProjectColumnCrowds = crowds }
        if !crowds && iPadProjectColumnOnDemand { iPadProjectColumnOnDemand = false }
    }

    func setIPadProjectColumnFolded(_ folded: Bool) {
        if iPadProjectColumnFolded != folded { iPadProjectColumnFolded = folded }
        let onDemand = !folded && iPadProjectColumnCrowds
        if iPadProjectColumnOnDemand != onDemand { iPadProjectColumnOnDemand = onDemand }
        UserDefaults.standard.set(folded, forKey: "orbit.projectColumnFolded")
    }

    /// The project whose sessions sit beside the conversation: the one a session list's row, the
    /// drawer's project row or a "needs you" item attached.
    private var iPadProjectColumnProject: SessionProjectAddress? {
        guard !composingAgentSession, guestSessionID == nil, machineDraftRunnerID == nil else { return nil }
        return nav.projectSessionsColumn
    }

    var iPadProjectColumnVisibility: SessionProjectSheet.DesktopColumnVisibility {
        _ = iPadProjectColumnCrowds
        return SessionProjectSheet.desktopColumnVisibility(
            hasProject: iPadProjectColumnProject != nil, handFolded: iPadProjectColumnFolded,
            detailWidth: iPadProjectColumnDetailWidth, columnWidth: Self.iPadProjectColumnWidth,
            onDemand: iPadProjectColumnOnDemand)
    }

    /// The project sessions column drawn on the right of the iPad's conversation, or nil while it is
    /// folded (by hand, or for a pane too narrow), or the pane shows no conversation.
    var iPadProjectColumnAddress: SessionProjectAddress? {
        iPadProjectColumnVisibility.open ? iPadProjectColumnProject : nil
    }

    /// Whether the column is on screen for this project: a task docked beside the conversation holds
    /// the right-hand slot first.
    func isIPadProjectColumnShowing(_ projectID: String) -> Bool {
        guard taskOverPageID == nil else { return false }
        return iPadProjectColumnAddress.map { PublicID.storageKey($0.projectID) == PublicID.storageKey(projectID) } ?? false
    }

    /// The iPad conversation header's Project sessions button (web's title-bar button): folds and
    /// unfolds the column of the open conversation's project, or attaches it if another project's
    /// (or none) is attached.
    func toggleIPadProjectColumn(projectID: String, session: Session?) {
        // A task in the right-hand slot gives it back to the project's sessions.
        if taskOverPageID != nil {
            closeTaskOverPage()
            if iPadProjectColumnProject.map({ PublicID.storageKey($0.projectID) }) != PublicID.storageKey(projectID) {
                nav.enterProjectSessions(projectSheetAddress(projectID, session: session))
            }
            setIPadProjectColumnFolded(false)
            return
        }
        if let current = iPadProjectColumnProject,
           PublicID.storageKey(current.projectID) == PublicID.storageKey(projectID) {
            setIPadProjectColumnFolded(iPadProjectColumnVisibility.open)
        } else {
            nav.enterProjectSessions(projectSheetAddress(projectID, session: session))
            setIPadProjectColumnFolded(false)
        }
    }

    /// A project row's Sessions or Open Session on iPad: attaches and unfolds the right-hand column,
    /// opening `target` (or the coordinator, or a member once read), as `openMacProjectSessions` does.
    func openIPadProjectSessions(_ address: SessionProjectAddress, opening target: Session? = nil) {
        setIPadProjectColumnFolded(false)
        nav.enterProjectSessions(address)
        if let target {
            selectProjectColumnMember(target)
        } else if let coordinator = heldCoordinator(for: address.projectID) {
            openProjectMember(coordinator, push: false)
        } else {
            openProjectDefaultSession(address)
        }
    }

    /// A member picked in the project sessions sheet over a phone's conversation (board 5): its
    /// conversation takes the place of the one the sheet was opened over (`NavState.switchConsole`).
    func openProjectMemberFromSheet(_ session: Session) {
        sessionDetails.store(session)
        nav.switchConsole(to: .console(sessionID: session.id, origin: .list))
    }

    /// The sessions page a conversation's project sessions button reads and opens
    /// (`SessionProjectSheet.address`).
    func projectSheetAddress(_ projectID: String, session: Session?) -> SessionProjectAddress {
        SessionProjectSheet.address(projectID: projectID, shown: projectSessionsAddress,
                                    agentID: session?.agent?.id ?? session?.agentId ?? selectedAgentID ?? "")
    }
    #endif

    /// Handles an inline `orbit-html-preview:` link clicked inside macOS transcript prose (bullet lists,
    /// bilingual originals, quotes), routing it to the right-hand `FilePreviewPanel`. Always false on iOS.
    @discardableResult
    func openHtmlPreviewLink(_ url: URL, sessionID: String) -> Bool {
        #if os(macOS)
        guard let parsed = AttachmentLink.parseHtmlPreviewLink(url) else { return false }
        guard macFilePreviewPanelAvailable else { return false }
        if let active = selectedAgentSessionID,
           PublicID.storageKey(sessionID) != PublicID.storageKey(active) {
            return false
        }
        let name = parsed.name.isEmpty ? AttachmentLink.fileName(inPath: parsed.href) : parsed.name
        if let id = AttachmentLink.attachmentID(source: parsed.href) {
            openMacFilePreview(FilePreviewRequest(
                key: "attachment:\(id)",
                name: name,
                path: nil,
                mime: "text/html",
                source: .attachment(id: id),
                kind: .html
            ))
            return true
        }
        let artifactPath: String? = {
            if let targetURL = URL(string: parsed.href),
               let legacy = AttachmentLink.runnerArtifactPath(targetURL, sessionID: sessionID) {
                return legacy
            }
            return AttachmentLink.checkoutRelativeFilePath(parsed.href)
        }()
        if let path = artifactPath {
            openMacFilePreview(FilePreviewRequest(
                key: "artifact:\(path)",
                name: name,
                path: path,
                mime: "text/html",
                source: .artifact(sessionID: sessionID, path: path),
                kind: .html
            ))
            return true
        }
        showToast(l10n.t(OrbitL10n.Sessions.transcriptOpenFailed), detail: name, tone: .error)
        return true
        #else
        return false
        #endif
    }

    /// Load the owner's folder library: when a workspace's session list appears, and again when
    /// `folder.changed` says one was created, renamed or deleted, here or on another device.
    /// Best-effort like the tag library — an older server without the endpoint leaves it empty, and
    /// the Move panel then offers No Folder and New Folder… alone.
    func loadSessionFolders() async {
        guard let api else { return }
        guard let folders = try? await api.listSessionFolders() else { return }
        sessionFolders = folders
        // A folder deleted on another device while its page is up: the page goes back to the
        // workspace's list (§3.3 — the folder is gone, so there is no page to be on). Only an
        // answer that landed can say that; a failed read leaves the library as it stands.
        if let open = nav.folderPage ?? nav.folderColumn,
           !folders.contains(where: { $0.id == open.folderID }) {
            nav.leaveFolder(open.folderID)
        }
    }

    /// The folder page showing on a phone, if one is (design §3.3) — the compact stack's top frame.
    var folderPage: SessionFolderAddress? { nav.folderPage }

    /// The folder the wide shells' session column is showing, if one is — the frame the column's
    /// list draws, with the console the detail pane follows above it.
    var folderColumn: SessionFolderAddress? { nav.folderColumn }

    /// Open a folder's page from a folder row at the top of a workspace's session list (§3.3). One
    /// entry point for both shells: the frame lands at the bottom of the section's stack, which is
    /// the page on top on a phone and the list's page in a wide shell's column.
    func openFolder(_ address: SessionFolderAddress) {
        nav.enterFolder(address)
    }

    /// Back out of a folder's page — the wide shell's column back button. A phone's system back
    /// pops the frame itself, and lands here all the same through `nav.path`.
    func leaveFolder(_ folderID: String? = nil) {
        nav.leaveFolder(folderID)
    }

    /// The All / Open / Completed / Trash a workspace's session list shows, which its folders' pages share
    /// (docs/mocks/ios-folder-page-scope, docs/mocks/session-scope-all, as web does): Completed picked inside a
    /// folder is the list's view after Back, and the other way round. Choosing All is remembered across launches;
    /// choosing Open resets to Open; Completed and Trash are temporary visits.
    private static let sessionListViewDefaultsKey = "orbit.sessionListView"

    private static var defaultSessionListView: SessionView {
        UserDefaults.standard.string(forKey: sessionListViewDefaultsKey) == SessionView.all.rawValue ? .all : .open
    }

    private(set) var sessionListScope: (workspaceID: String, view: SessionView)?

    func sessionListView(for workspaceID: String) -> SessionView {
        sessionListScope.flatMap { $0.workspaceID == workspaceID ? $0.view : nil } ?? Self.defaultSessionListView
    }

    func setSessionListView(_ view: SessionView, for workspaceID: String) {
        if view == .all {
            UserDefaults.standard.set(SessionView.all.rawValue, forKey: Self.sessionListViewDefaultsKey)
        } else if view == .open {
            UserDefaults.standard.removeObject(forKey: Self.sessionListViewDefaultsKey)
        }
        if let scope = sessionListScope, scope.workspaceID == workspaceID, scope.view == view { return }
        sessionListScope = (workspaceID, view)
    }

    /// File a session in one of its workspace's folders, or in none (`folderID` nil) — the Move
    /// panel's tap. The row moves at once: the folder is written into every loaded copy before the
    /// request goes, and written back as it was if the server refuses. Either way the lists are
    /// re-read afterwards, which settles what the server holds.
    func moveSession(_ id: String, toFolder folderID: String?) {
        guard let api, let row = session(id: id), row.folderId != folderID else { return }
        let origin = row.folderId
        let name = toastSessionTitle(id)
        let moved = SessionMoveCopy.moved(to: sessionFolder(folderID), from: sessionFolder(origin), l10n: l10n)
        patchSessionFolder(id, to: folderID)
        Task { @MainActor in
            do {
                try await api.moveSession(id, folderID: folderID)
                showToast(moved, sessionID: id, sessionTitle: name, tone: .info, icon: "folder")
            } catch {
                patchSessionFolder(id, to: origin)
                showToast(SessionMoveCopy.Words(l10n).moveFailed, sessionID: id, sessionTitle: name,
                          detail: APIClient.failureReason(error), tone: .error)
            }
            await reloadSessionLists()
        }
    }

    /// New Folder… in the Move panel: create the folder in the session's workspace, then move the
    /// session into it. Nil once the folder exists and the move is under way; otherwise why the
    /// folder wasn't created, as the sentence the panel shows (`SessionMoveCopy.createFailure` — a
    /// name the workspace already has is said as such).
    func createSessionFolder(named name: String, in workspace: Agent, moving sessionID: String) async -> String? {
        guard let api else { return nil }
        do {
            let folder = try await api.createSessionFolder(workspaceID: workspace.id, name: name)
            if !sessionFolders.contains(where: { $0.id == folder.id }) { sessionFolders.append(folder) }
            moveSession(sessionID, toFolder: folder.id)
            return nil
        } catch {
            return SessionMoveCopy.createFailure(error, name: name, workspace: workspace.name, l10n: l10n)
        }
    }

    /// New Folder… in the list's ≡ menu (§3.4): make the folder in this workspace and nothing else —
    /// the row appears at the top of the Open list, empty. Nil once it exists; otherwise why it
    /// wasn't created, in the same words the Move panel uses (`SessionMoveCopy.createFailure`).
    func createSessionFolder(named name: String, in workspace: Agent) async -> String? {
        guard let api else { return nil }
        do {
            let folder = try await api.createSessionFolder(workspaceID: workspace.id, name: name)
            if !sessionFolders.contains(where: { $0.id == folder.id }) { sessionFolders.append(folder) }
            return nil
        } catch {
            return SessionMoveCopy.createFailure(error, name: name, workspace: workspace.name, l10n: l10n)
        }
    }

    /// Rename… (§3.4): the folder's new name, everywhere it is read. Nil once the server has it;
    /// otherwise why it wasn't renamed, in one sentence (`SessionFolderCopy.renameFailure` — a name
    /// its workspace already has is said as such).
    func renameSessionFolder(_ id: String, to name: String) async -> String? {
        guard let api else { return nil }
        do {
            let renamed = try await api.renameSessionFolder(id, name: name)
            if let index = sessionFolders.firstIndex(where: { $0.id == id }) {
                sessionFolders[index] = renamed
            } else {
                sessionFolders.append(renamed)
            }
            return nil
        } catch {
            let workspace = sessionFolders.first { $0.id == id }
                .flatMap { folder in agents?.agent(folder.workspaceId)?.name } ?? l10n.t(OrbitL10n.Sessions.folderThisWorkspace)
            return SessionFolderCopy.renameFailure(error, name: name, workspace: workspace, l10n: l10n)
        }
    }

    /// Pin or unpin a folder at the top of its workspace's list. Updates the local list immediately
    /// and reconciles with the server's response (or restores the prior copy on failure).
    func setSessionFolderPinned(_ folder: SessionFolder, pinned: Bool) {
        guard let api else { return }
        let prior = sessionFolders.first { $0.id == folder.id } ?? folder
        let optimistic = SessionFolder(id: folder.id, workspaceId: folder.workspaceId, name: folder.name,
                                       pinnedAt: pinned ? ISO8601DateFormatter().string(from: Date()) : nil)
        if let index = sessionFolders.firstIndex(where: { $0.id == folder.id }) {
            sessionFolders[index] = optimistic
        }
        Task { @MainActor in
            do {
                let updated = try await api.setSessionFolderPinned(folder.id, pinned: pinned)
                if let index = sessionFolders.firstIndex(where: { $0.id == folder.id }) {
                    sessionFolders[index] = updated
                }
            } catch {
                if let index = sessionFolders.firstIndex(where: { $0.id == folder.id }) {
                    sessionFolders[index] = prior
                }
            }
        }
    }

    /// Delete Folder… (§3.4): the folder goes, the sessions in it stay — the server clears their
    /// `folder_id` (the column's `ON DELETE SET NULL`), and the list draws them loose again the
    /// moment the folder leaves the library (`SessionFolderGrouping.listing`). Nil once it is gone;
    /// otherwise why it wasn't deleted. The page comes down with it (§3.3).
    func deleteSessionFolder(_ id: String) async -> String? {
        guard let api else { return nil }
        do {
            try await api.deleteSessionFolder(id)
        } catch {
            return SessionFolderCopy.deleteFailure(error, l10n: l10n)
        }
        sessionFolders.removeAll { $0.id == id }
        nav.leaveFolder(id)
        // The rows it held were drawn behind its row a moment ago; read the lists again so they are
        // back in the time sections even if an event from another device hasn't landed yet.
        Task { await reloadSessionLists() }
        return nil
    }

    private func sessionFolder(_ id: String?) -> SessionFolder? {
        guard let id else { return nil }
        return sessionFolders.first { $0.id == id }
    }

    /// Write a folder into every loaded copy of a row, as `patchSessionTitle` writes a title: the Open
    /// snapshot (and through it the pane's Open list), the pane's own Completed list, and the cold-route
    /// detail cache.
    private func patchSessionFolder(_ id: String, to folderID: String?) {
        if let index = sessions.firstIndex(where: { $0.id == id }) {
            var list = sessions
            list[index] = list[index].settingFolder(folderID)
            applySessionSnapshot(list)
        }
        if let cached = sessionDetails.resolve(id) { sessionDetails.store(cached.settingFolder(folderID)) }
        agents?.applyMovedSession(id, folderID: folderID)
    }

    // MARK: moving a session to another workspace (docs/session-folders-move-design.md §4, §5)
    //
    // The Move panel is iOS's; reading the targets and moving are both platforms', for the project
    // page's Change (docs/mocks/coordinator-move-workspace/04-change).

    /// What the Move panel's second group lists and its confirmation says (`GET /sessions/:id/
    /// move-targets`): each other workspace with whether the session can go there and why not, and
    /// whether it has to be ended first. Throws what the server answered, for the panel to say.
    func sessionMoveTargets(_ id: String) async throws -> SessionMoveTargets {
        guard let api else { throw APIError.notConfigured }
        return try await api.sessionMoveTargets(id)
    }

    /// New Folder… on a workspace's page in the Move panel: a folder in the workspace the session is
    /// about to move to, which the confirmation then files it in. Throws the server's refusal — a name
    /// that workspace already has is a 409 — for the page to put into words.
    func createTargetFolder(named name: String, inWorkspace workspaceID: String) async throws -> SessionFolder {
        guard let api else { throw APIError.notConfigured }
        let folder = try await api.createSessionFolder(workspaceID: workspaceID, name: name)
        if !sessionFolders.contains(where: { $0.id == folder.id }) { sessionFolders.append(folder) }
        return folder
    }


    /// Move a session to another workspace, filed in one of its folders or in none — the
    /// confirmation's Move (§5.3–5.4). One request: the server lets a held session go first and waits
    /// for its runner to commit what it left (`POST /sessions/:id/move`), so nothing here ends it.
    ///
    /// Nil once the session is there: every loaded copy of the row names the new workspace, which
    /// takes it out of the list it was moved from at once, the toast says where it went, and the
    /// lists are read again behind it. Otherwise why not, as the sentence the panel shows — the lists
    /// are read again all the same, since a move that stopped waiting may have left the session released.
    func moveSession(_ id: String, to target: SessionMoveTarget, folder folderID: String?) async -> String? {
        guard let api else { return SessionMoveCopy.moveFailed(APIError.notConfigured) }
        let name = toastSessionTitle(id)
        let failure: String?
        do {
            try await api.moveSession(id, toWorkspace: target.workspaceId, folderID: folderID)
            failure = nil
        } catch {
            failure = SessionMoveCopy.moveFailed(error)
        }
        defer { Task { await reloadSessionLists() } }
        if let failure { return failure }
        patchSessionWorkspace(id, to: target, folder: folderID)
        showToast(SessionMoveCopy.movedToWorkspace(target.name, l10n: l10n), sessionID: id, sessionTitle: name,
                  tone: .info, icon: "folder")
        return nil
    }

    /// Write a move to another workspace into every loaded copy of a row, as `patchSessionFolder`
    /// writes a folder: the Open snapshot — whose agent filter is what takes the row out of the
    /// workspace's Open list — the pane's own Completed rows, and the detail cache.
    private func patchSessionWorkspace(_ id: String, to target: SessionMoveTarget, folder folderID: String?) {
        let workspace = agents?.agent(target.workspaceId)
        let moved = { (row: Session) in
            row.settingWorkspace(id: target.workspaceId, name: target.name, model: workspace?.model,
                                 effort: workspace?.effort, folder: folderID)
        }
        if let index = sessions.firstIndex(where: { $0.id == id }) {
            var list = sessions
            list[index] = moved(list[index])
            applySessionSnapshot(list)
        }
        if let cached = sessionDetails.resolve(id) { sessionDetails.store(moved(cached)) }
        agents?.applyMovedSession(id, toWorkspace: target.workspaceId)
    }

    // MARK: routing + notification intents

    /// What a compact list row does when it is tapped: put `node` on top of the section's stack.
    ///
    /// The rows used to be `NavigationLink(value:)` — the same push, except the link also draws the
    /// platform's disclosure indicator, and iOS 17/18 has no usable way to hide one (the
    /// `.navigationLinkIndicatorVisibility` modifier is documented from 17.0 but reads an
    /// environment key that 18.5 and earlier don't have, so referencing it crashes at launch).
    /// A row calling this keeps the one push mechanism — the stack is still the only truth — with
    /// no arrow, and every pushing row spells it the same way.
    func push(_ node: NavNode) {
        nav.push(node)
        // Every write to the Tasks stack keeps its detail store in step (see `taskStack`), and a
        // frame a row pushed by hand is still a write to it — as is a task page a console pushes
        // over itself on a phone (its "Tasks created here" rows), which reads the same store the
        // moment it appears. Otherwise guarded, because that store is read off the stack *on
        // screen*: syncing while another section's non-task page goes up would name nil and drop
        // the detail a still-pushed Tasks page is about to read (the section switch re-syncs it).
        if nav.section == .tasks || nav.taskDetailOnTop != nil { syncTaskDetailStore() }
    }

    /// One page of every task `sessionID`'s agent created — the list a console's `View all in
    /// Tasks ›` pushes over itself on a phone. Nil before sign-in.
    func tasksCreated(inSession sessionID: String, cursor: String?) async throws -> TaskPage? {
        guard let api else { return nil }
        return try await api.taskPage(cursor: cursor, limit: 50, counts: .none, creatorSessionId: sessionID)
    }

    /// Open one project's page from outside the Projects list: the section's list at the root and
    /// the project on top, whatever was showing there before.
    func openProject(_ id: String) {
        selectedSection = .projects
        nav.path = [.projectDetail(projectID: id)]
    }

    /// Where on a project page a Brief row's press should land (contract §13.5): the row of the
    /// blocker or open item it names, or "Is this project done?" for a done request. The page takes
    /// it once it has drawn that row, and clears it.
    var projectPageAnchor: (projectID: String, anchor: String)?

    /// The project line on a task's page. Over that project's own page — one of its rows opened the
    /// task, on the phone's Projects stack or in the wide shells' Projects pane — it goes back down
    /// to that page instead of stacking a second copy of it; anywhere else it opens the project.
    func openTaskProject(_ id: String) {
        if nav.returnToProject(id) { return }
        openProject(id)
    }

    /// A project's page opened from inside a conversation — a coordinator conversation's title, a
    /// project link in a transcript — or from a project's sessions page. On a phone (`overConsole`)
    /// it is pushed over that page, so the back swipe returns to it; on the wide shells it opens in
    /// the Projects section, whose sidebar is the way back.
    func openProjectFromConversation(_ id: String, overConsole: Bool) {
        let id = PublicID.toPublic(id)
        guard overConsole else { return openProject(id) }
        push(.projectDetail(projectID: id))
    }

    /// Open a project's coordinator conversation, and — when a press named one of the owner's items
    /// — land on that item's card there: the same entry the needs-you banner takes, so a card is
    /// answered in one place.
    ///
    /// A project page a phone opened over this very conversation goes back down to it: putting the
    /// conversation on top again would stack a second copy of it over the first.
    func openProjectCoordinator(sessionID: String, agentID: String?, focus item: SessionOwnerItem? = nil,
                                focusStartCard: Bool = false) {
        let id = PublicID.toPublic(sessionID)
        let agent = agentID.map(PublicID.toPublic) ?? self.agentID(for: id)
        if let item { consoleRegistry?.model(for: id, agentID: agent).focus(ownerItem: item) }
        // The start card is the same kind of landing — Review on the project page's request to
        // start — through the same door, so the page it opens is the one Answer's opens.
        if focusStartCard { consoleRegistry?.model(for: id, agentID: agent).focusStartCard() }
        if nav.returnToConsole(id) { return }
        show(.console(sessionID: id, origin: .list), agent: agent)
    }

    #if os(macOS)
    /// A blocked merge's Chat about this, pressed outside the coordinator's conversation: that conversation opens with
    /// its composer armed, as web's `coordinatorChatPath` does.
    func chatAboutMerge(_ view: ProjectPromotionView, item: ProjectOpenItemRow?, coordinator: Session) {
        let id = PublicID.toPublic(coordinator.id)
        let agent = (coordinator.agent?.id ?? coordinator.agentId).map(PublicID.toPublic) ?? agentID(for: id)
        consoleRegistry?.model(for: id, agentID: agent).startPromotionReply(view, item: item)
        openProjectCoordinator(sessionID: id, agentID: agent)
    }
    #endif

    /// Open one wiki entry's page from outside the Wiki's home — an `orbit-wiki:` link. On a phone a
    /// link in a conversation pushes it over that console, so the back swipe returns to it; anywhere
    /// else it opens in the Wiki section, the home at the root and the entry on top.
    func openWikiEntry(_ id: String, overConsole: Bool = false) {
        if overConsole {
            push(.wikiEntry(entryID: id))
            return
        }
        selectedSection = .wiki
        nav.path = [.wikiEntry(entryID: id)]
    }

    /// A drive file (or folder) a reply links (docs/mocks/drive, 01-ios ⑮). In a phone's conversation
    /// (`overConsole`) its page is pushed over that console, so the back swipe returns to it; otherwise it opens
    /// in Drive: on the iPad its page on the section's stack, on the Mac its folder with it selected.
    func openDriveEntry(_ entry: DriveEntry, overConsole: Bool = false) {
        if entry.isFolder { return openDriveFolder(entry.id, name: entry.name, overConsole: overConsole) }
        if overConsole { return push(.driveFile(entryID: entry.id)) }
        selectedSection = .drive
        #if os(macOS)
        drive?.reveal(entry)
        #else
        nav.path = [.driveFile(entryID: entry.id)]
        #endif
    }

    /// A drive link inside prose, a list or a table, where it is not drawn as a card (`DriveLinkCard`), and whether
    /// `url` was one. The link does not say whether it names a file or a folder, so the entry is read first; a phone
    /// whose reader has moved on by the time it answers is left where it is.
    func openDriveLink(_ url: URL, overConsole: Bool = false) -> Bool {
        guard let id = DriveLogic.linkedEntryID(url.absoluteString), drive != nil else { return false }
        openDriveEntry(id: id, overConsole: overConsole)
        return true
    }

    /// A drive entry known by its id alone: a link's, or a transfer card's file.
    func openDriveEntry(id: String, overConsole: Bool = false) {
        withDriveEntry(id) { self.openDriveEntry($0, overConsole: overConsole) }
    }

    private func withDriveEntry(_ id: String, _ open: @escaping @MainActor (DriveEntry) -> Void) {
        guard let drive else { return }
        let from = nav
        Task {
            let entry = await drive.entry(id)
            guard nav == from else { return }
            guard let entry else { return showToast("Couldn't open that in Drive", tone: .error) }
            guard entry.trashedAt == nil else { return showToast(DriveLogic.cardGone(trashed: true), tone: .error) }
            open(entry)
        }
    }

    /// A drive folder a conversation names — a reply's link, a sync card's Open folder — by the rule above. The phone
    /// and the iPad show the folder on the stack; `DriveModel.open(folder:)` moves only the Mac's list.
    func openDriveFolder(_ id: String, name: String, overConsole: Bool = false) {
        if overConsole { return push(.driveFolder(entryID: id, name: name)) }
        selectedSection = .drive
        #if os(macOS)
        drive?.open(folder: id)
        #else
        nav.path = [.driveFolder(entryID: id, name: name)]
        #endif
    }

    /// The folder a transfer card's file sits in, `name` its title.
    func openDriveFolder(ofFile id: String, name: String, overConsole: Bool = false) {
        withDriveEntry(id) { entry in
            guard let folder = entry.parentId else { return }
            self.openDriveFolder(folder, name: name, overConsole: overConsole)
        }
    }

    /// The project's page on the web — a signed-in address, for the project menu's Copy Link.
    func projectWebURL(_ projectID: String) -> URL? {
        baseURL?.appendingPathComponent("projects").appendingPathComponent(PublicID.toPublic(projectID))
    }

    /// The task's page on the web — a signed-in address, for the task menu's Copy Link.
    func taskWebURL(_ taskID: String) -> URL? {
        baseURL?.appendingPathComponent("tasks").appendingPathComponent(PublicID.toPublic(taskID))
    }

    /// The session's signed-in address, separate from its public sharing link.
    func sessionWebURL(_ sessionID: String) -> URL? {
        baseURL?.appendingPathComponent("sessions").appendingPathComponent(PublicID.toPublic(sessionID))
    }

    /// The deployment's Help center (`/help`), opened from the account menu.
    var helpCenterWebURL: URL? {
        baseURL?.appendingPathComponent("help")
    }

    /// Put `node` on screen in the Agents section — the one transition every Agents entry point
    /// lands on, which is why each of them is now a single line naming the page it opens.
    ///
    /// The two writes beside it are what those entries used to spell out for themselves: enter the
    /// section, and point its pane at the agent the page belongs to. Five hand-rolled copies of them
    /// is five chances to leave one out, and the one that gets left out is silent — the page opens
    /// under a pane still showing another agent's list. A no-op agent switch leaves the frame alone,
    /// so re-opening a session you are already on does not disturb the page beneath it.
    private func show(_ node: NavNode, agent agentID: String? = nil, folder: SessionFolderAddress? = nil) {
        selectedSection = .agents
        if let agentID, selectedAgentID != agentID { selectedAgentID = agentID }
        if let folder {
            nav.path = [.folder(folder), node]
        } else if case .console = node, nav.folderPage != nil {
            // A link while the reader is on a phone's folder page: the console goes over it, so the
            // folder stays the page Back returns to and the reader is not moved to another one.
            push(node)
        } else {
            nav.replaceTop(with: node)
        }
        #if os(macOS)
        if case .console(let id, _) = node {
            syncProjectColumn(for: id)
        } else if case .compose = node, nav.projectSessionsColumnDestination != nil {
            nav.leaveProjectSessions()
        }
        #endif
    }

    /// The app's only door for navigation that arrives from *outside* it: an `orbit://` URL, a
    /// notification's tap, a `[title](orbit-session:<id>)` link in a transcript, the ⌘K palette, the
    /// menu bar. In-app affordances (a list row, the drawer's Recents and Workspace rows, the
    /// needs-you banner, ⌘N, ⌘1…⌘9) call their entry point directly instead: a `Route` carries
    /// neither an origin nor an agent, and a frame pushed for a drawer row has to say both.
    func route(to route: Route) {
        // A link or a notification goes somewhere, and Settings would cover it — and while Settings
        // is up a push lands on its stack, not on the route's.
        settingsPresented = false
        selectedSection = AppSection.forRoute(route)
        switch route {
        case .active:          if selectedAgentID == nil { selectedAgentID = orderedAgents.first?.id }
        // A push names its session by the stored UUID (an APNs body never passes the server's
        // public-id rewrite), while every list row and detail record spells it base62 — and the
        // console finds its record by `==`. A UUID frame found none, so its header fell back to the
        // agent's name. The frame takes the lists' spelling here, once, for everything downstream.
        case .session(let id): openSession(PublicID.toPublic(id))
        case .task(let id):
            // A deep link or dependency jump may target a task outside the session whose tasks the
            // page is narrowed to. The whole page lets the row and detail resolve together.
            tasks?.showAll()
            tasks?.filter = .all
            tasks?.searchText = ""
            selectedTaskID = id
            // …and a project's task goes on over its project's page once its row says so.
            rehomeProjectTask(id)
        case .tasks:
            // Where a link to a task list lands. Any task page that was open comes off, and the tab is
            // opened up the way a task route opens it, so the list is what is showing.
            tasks?.showAll()
            tasks?.filter = .all
            tasks?.searchText = ""
            selectedTaskID = nil
        case .runner(let id):  selectedRunnerID = id
        }
    }

    /// One engine's page on one machine, from outside the Machines & models page — a session picker's way to
    /// the fix for an engine that machine can't run, and a repair card's: the machine's record in the
    /// Machines & models section, and its engine's page over it, where signing in and installing live.
    func openRunnerEngine(_ runnerID: String, engine: String) {
        route(to: .runner(runnerID))
        // Nobody signs in on the Team Cloud Machine: its own page says which team key runs each engine.
        guard TeamMachines.shared(agents?.runnerRows ?? []).map({ PublicID.storageKey($0.id) }) != PublicID.storageKey(runnerID) else { return }
        push(.runnerEngine(runnerID: runnerID, engine: engine))
    }

    /// One of the account's own keys' page, from outside Machines & models: over the machine's record, as an
    /// engine's page goes. The keys are read first, because the page draws the key out of that list.
    func openProviderKey(_ providerID: String, runnerID: String) async {
        await agents?.loadOwnKeys()
        route(to: .runner(runnerID))
        push(.providerDetail(providerID: providerID))
        await agents?.loadDeepSeekBalances()
    }

    /// A task a route opened in Tasks, moved over its project's page once its row says it has one.
    ///
    /// Tasks' every-task scope is the tasks outside projects (2026-09-26), so a project's task routed
    /// there — a notification, a link, ⌘K, a dependency jumped to from another task's page — sits
    /// over a list it is not in, and back lands on that list. The web sends `/tasks/<id>` on to the
    /// project's page for the same reason. The route still lands at once; the row read (the light
    /// one, without comments or runs) says where the task lives, and when that is a project and the
    /// reader is still on this task, it moves over the project's page — the pair the project's own
    /// rows push. A task in no project, a server without the row route, or a reader who has moved
    /// on: nothing moves.
    private func rehomeProjectTask(_ id: String) {
        guard let api else { return }
        Task { @MainActor [weak self] in
            guard let row = try? await api.taskRow(id), let project = row.projectId else { return }
            guard let self, self.selectedSection == .tasks,
                  self.selectedTaskID.map(PublicID.storageKey) == PublicID.storageKey(id) else { return }
            #if os(macOS)
            // The web's `/tasks/<id>` of a project's task (owner ruling 2026-12-04 J): the project's page, with the
            // task's panel over it. ✕ takes the panel down and leaves the project's page, as the web's does.
            self.selectedTaskID = nil
            self.openProject(PublicID.toPublic(project))
            self.openTaskOverPage(id)
            #else
            self.nav.moveTaskOverProject(id, project: PublicID.toPublic(project))
            // The section's setter re-points the detail store at the task now on screen — the same
            // task, so its page does not load again.
            self.selectedSection = .projects
            #endif
        }
    }

    /// Open a session's console. There's no standalone session view anymore, so route into its
    /// owning agent's console (the section is already `.agents`, set by `route`). Resolve the agent
    /// from loaded state, then refresh an out-of-Open route with the exact session record. Showing
    /// the id right away lets the console paint while the agent + lifecycle context resolve in the
    /// background; retaining that response is what lets Completed / Trash headers and composers
    /// render correctly on a cold launch.
    private func openSession(_ id: String) {
        // A route replaces what the detail pane / stack top is showing (a draft included) — the same
        // "select this session" act as a list row, so the three-column shells land exactly where
        // they did when this was a selection write.
        beginOpen(id)
        let folder = folderForOpening(id)
        show(.console(sessionID: id, origin: .deepLink), agent: agentID(for: id), folder: folder)
        refreshUnlistedSession(id, adoptingAgent: true, opening: true)
    }

    /// Another session's conversation over the one on screen — a link in a conversation, on a phone —
    /// so the back swipe returns to the conversation the link was in rather than to a session list.
    /// Its record is refreshed as a route's is; the agent whose sessions the stack's root lists is
    /// left alone, since that list is under both conversations. It is a push even when the session
    /// is filed in a folder: a folder's page would replace the conversation it was linked from.
    func pushConsole(_ id: String) {
        let id = PublicID.toPublic(id)
        guard nav.focusedConsoleSessionID != id else { return }
        if nav.returnToConsole(id) {
            refreshUnlistedSession(id, adoptingAgent: false)
            return
        }
        push(.console(sessionID: id, origin: .conversation))
        refreshUnlistedSession(id, adoptingAgent: false)
    }

    /// Start an open of `id` from outside the list. A second open of the session already on screen
    /// is not a new one: the "folder already shown" note stays, so a reader who left the folder is
    /// not walked back into it. Any other id clears it, so a later open of this session may show its
    /// folder again (the web's `folderShownForRef`, keyed by the selected id).
    private func beginOpen(_ id: String) {
        if nav.focusedConsoleSessionID.map(PublicID.storageKey) != PublicID.storageKey(id) {
            folderShownForSessionID = nil
        }
    }

    /// The folder page this open of a filed session should show, or nil. Nil when the session is in
    /// no folder, its folder is not one of its workspace's known to the app, the list is not drawing
    /// folders, a folder is already showing, or this open has already settled the question — so
    /// leaving the folder afterwards stays left.
    private func folderForOpening(_ id: String) -> SessionFolderAddress? {
        guard let session = session(id: id) else { return nil }
        return folderForOpening(session)
    }

    private func folderForOpening(_ session: Session) -> SessionFolderAddress? {
        let key = PublicID.storageKey(session.id)
        guard folderShownForSessionID != key else { return nil }
        // Settled for this open whether or not a folder comes of it, as the web marks its ref before
        // it asks about the folder.
        folderShownForSessionID = key
        if listShowsInOpenFolder(session) { return nil }
        return SessionFolderAddress.forOpening(session, folders: sessionFolders,
                                               listShowsFolders: sessionListShowsFolders,
                                               alreadyShowing: nav.folderColumn != nil)
    }

    /// What a page opened from inside a conversation does — a link in it, a row of its Watching or
    /// Tasks created here card. On a phone (`overConsole`, which the console's own environment says;
    /// the model is not told its shell) a task or another session is pushed over the console, so the
    /// back swipe returns to the conversation. On a wide shell (`overPage`, which the shell's
    /// environment says) a task opens over the page it was pressed on instead of switching
    /// sections (owner decision 2026-11-12). Anything else goes where ``route(to:)`` sends it.
    func openFromConversation(_ route: Route, overConsole: Bool, overPage: Bool = false) {
        if overConsole {
            switch route {
            case .task(let id):    push(.taskDetail(taskID: id))
            case .session(let id): pushConsole(id)
            default:               self.route(to: route)
            }
            return
        }
        if case .task(let id) = route, overPage { return openTaskOverPage(id) }
        self.route(to: route)
    }

    /// Show `id`'s page over the page on screen, on a wide shell (owner decision 2026-11-12): the
    /// task detail the Tasks section draws, over the conversation (or wiki entry, or watch card) the
    /// link was pressed in — never a section switch, so closing it is the page as it was. The Tasks
    /// detail store follows it, because that one slot is what every detail read loads into.
    func openTaskOverPage(_ id: String) {
        #if os(macOS)
        closeMacAssistant()
        #endif
        showTaskOverPage(id)
    }

    private func showTaskOverPage(_ id: String) {
        #if os(macOS)
        closeMacFilePreview()
        #endif
        if selectedSection == .agents, let sid = selectedAgentSessionID,
           session(id: sid)?.taskId.map(PublicID.storageKey) == PublicID.storageKey(id) {
            TaskRunSidebarMemory.remember(sessionID: sid, closed: false)
        }
        if taskOverPageID != id { taskOverPageID = id }
        if taskOverPageSection != selectedSection { taskOverPageSection = selectedSection }
        tasks?.setSelectedDetailID(id)
    }

    /// Take the task over the page down. The page under it never left, so the detail store goes
    /// back to naming the stack's own task page.
    func closeTaskOverPage() {
        guard taskOverPageID != nil else { return }
        taskOverPageID = nil
        syncTaskDetailStore()
    }

    /// Whether `id`'s detail is the one on screen, in whichever container: the Tasks pane's page or
    /// the task opened over a page. What the detail page's polls and 404 guards read.
    func taskDetailIsOpen(_ id: String) -> Bool {
        selectedTaskID.map(PublicID.storageKey) == PublicID.storageKey(id)
            || taskOverPageID.map(PublicID.storageKey) == PublicID.storageKey(id)
    }

    /// Whether the right sidebar is currently open on `session`'s own task.
    func isOwnTaskSidebarOpen(for session: Session) -> Bool {
        #if os(macOS)
        if macAssistantOpen { return false }
        #endif
        guard let taskID = session.taskId, let openID = taskOverPageID else { return false }
        return PublicID.storageKey(openID) == PublicID.storageKey(taskID)
    }

    /// Toggle the task right sidebar for `session`'s own task, remembering the choice for this
    /// conversation (`TaskRunSidebarMemory`, D2 = B).
    func toggleTaskSidebar(for session: Session) {
        guard let taskID = session.taskId else { return }
        if isOwnTaskSidebarOpen(for: session) {
            TaskRunSidebarMemory.remember(sessionID: session.id, closed: true)
            closeTaskOverPage()
        } else {
            TaskRunSidebarMemory.remember(sessionID: session.id, closed: false)
            openTaskOverPage(PublicID.toPublic(taskID))
        }
    }

    /// Close the task panel when the reader presses `✕` (or dismisses the inspector): if the closed
    /// task is the active conversation's own run, remember that choice for this conversation so it
    /// stays closed until opened again.
    func closeTaskOverPageFromUser(inSessionID sessionID: String?) {
        if let sessionID, let openID = taskOverPageID {
            let openKey = PublicID.storageKey(openID)
            let sessionKey = PublicID.storageKey(sessionID)
            let matchesSession = session(id: sessionID)?.taskId.map(PublicID.storageKey) == openKey
            let matchesRuns = (tasks?.detail?.sessions ?? []).contains { PublicID.storageKey($0.id) == sessionKey }
                && tasks?.detail.map { PublicID.storageKey($0.id) == openKey } == true
            if matchesSession || matchesRuns {
                TaskRunSidebarMemory.remember(sessionID: sessionID, closed: true)
            }
        }
        closeTaskOverPage()
    }

    /// Keep the docked task right sidebar in step with the active conversation on wide shells
    /// (`docs/task-run-sidebar-design.md`, D2 = B):
    /// - When switching conversations (`sessionChanged == true`), close any task from the previous
    ///   conversation and auto-open the new conversation's own task when roomy and not remembered closed.
    /// - When the conversation stays the same (`sessionChanged == false`, e.g. `taskId` arrived or the
    ///   window became roomy), auto-open only while nothing else is open in the slot.
    /// On the Mac an open project column stays: a run picked from it switches only the conversation
    /// (`docs/mocks/project-column-member-switch`). A task that comes along like this goes under an open assistant.
    func syncTaskRunSidebar(sessionID: String?, roomy: Bool, sessionChanged: Bool) {
        let resolved = sessionID.flatMap { session(id: $0) }
        let trashed = resolved?.effectiveLifecycleState == .trash
        var closed = sessionID.map { TaskRunSidebarMemory.isClosed(sessionID: $0) } ?? false
        // A task's run does not dock its task over an open project column, which holds the slot.
        #if os(macOS)
        if macProjectColumnAddress != nil { closed = true }
        #else
        if iPadProjectColumnAddress != nil { closed = true }
        #endif
        let autoTask = TaskRunSidebarLogic.autoOpenTaskID(
            sessionID: sessionID,
            taskID: resolved?.taskId,
            trashed: trashed,
            roomy: roomy,
            closed: closed
        )
        if sessionChanged {
            #if os(macOS)
            closeMacFilePreview()
            #endif
            if let taskID = autoTask {
                showTaskOverPage(PublicID.toPublic(taskID))
            } else {
                closeTaskOverPage()
            }
        } else if taskOverPageID == nil, let taskID = autoTask {
            #if os(macOS)
            guard macFilePreview == nil else { return }
            #endif
            showTaskOverPage(PublicID.toPublic(taskID))
        }
    }

    /// The exact refresh a session opened from outside its list gets. The Open snapshot is already
    /// control-plane refreshed; everything else (including an old detail-cache hit) is read again so
    /// repeated search/deep-link navigation cannot resurrect stale lifecycle or capability state.
    /// `adoptingAgent`: a route also makes the session's agent the one whose sessions are listed.
    /// `opening`: this refresh is the tail of an open by the session's address (a route), so a
    /// filed session's folder page is put up from the detail that just arrived; a refresh driven by
    /// the session stream or a conversation link's push is not, and leaves the stack where the
    /// reader put it.
    private func refreshUnlistedSession(_ id: String, adoptingAgent: Bool, opening: Bool = false) {
        guard !sessions.contains(where: { $0.id == id }), let api else { return }
        let openingPath = nav.path
        // Capture this instance synchronously. Reading `self.api` only after the Task starts could
        // send an old route's id to a newly configured instance before the identity guard exists.
        let generation = apiGeneration
        Task { @MainActor [weak self, api] in
            guard let self else { return }
            do {
                let resolved = try await api.session(id)
                // Logout / instance switch can finish while this cold lookup is in flight.
                guard self.apiGeneration == generation, self.api === api else { return }
                self.sessionDetails.store(resolved)
                // Feed an already-hydrated console immediately too; ComposerView observes the
                // same cache, while this closes the race where its initial observation ran first.
                self.consoleRegistry?.existing(id)?.adoptServerSnapshot(resolved)
                guard self.selectedSection == .agents,
                      self.selectedAgentSessionID == id else { return } // stale navigation resolve
                if adoptingAgent { self.selectedAgentID = resolved.agent?.id ?? resolved.agentId }
                // A cold open learns its folder from the detail. Keep any navigation made while it
                // loaded, and leave it alone when this was a refresh, not an open.
                guard opening, self.nav.path == openingPath else { return }
                if let folder = self.folderForOpening(resolved) {
                    self.nav.path = [.folder(folder)] + openingPath.suffix(1)
                }
                #if os(macOS)
                // Opened before its record was known, which left the project's column as it was.
                self.syncProjectColumn(for: id)
                #endif
            } catch APIError.http(let status, _) where status == 404 {
                guard self.apiGeneration == generation, self.api === api else { return }
                // No session of yours: it may be one somebody shared with you. The web asks the guest
                // door before saying not-found (WorkspaceConsole, D9), and so does this.
                if (try? await api.guestSession(id, limit: 1)) != nil {
                    guard self.apiGeneration == generation, self.api === api else { return }
                    self.consoleRegistry?.discardMissing(id)
                    self.nav.replaceConsoleWithGuest(id)
                    return
                }
                // In a team, the session may have become hidden while an approval in it still waits
                // on this member: drop the unreadable console and open Waiting on you instead of an error page.
                if self.accounts.actingID != nil,
                   let waiting = try? await api.approvalsWaitingOnYou(),
                   waiting.contains(where: { $0.sessionId.map(PublicID.storageKey) == PublicID.storageKey(id) }) {
                    guard self.apiGeneration == generation, self.api === api else { return }
                    self.discardMissingSession(id)
                    self.accounts.adoptWaitingApprovals(waiting)
                    self.accounts.openWaiting()
                    return
                }
                guard self.apiGeneration == generation, self.api === api else { return }
                self.discardMissingSession(id)
            } catch APIError.unauthorized {
                guard self.apiGeneration == generation, self.api === api else { return }
                self.logout()
            } catch {
                // Keep any prior cached detail on a transient failure; the focused poll retries.
            }
        }
    }

    /// Load the agent list, then land on the app's home if we're still on the launch default — see
    /// `resolveDefaultLanding`.
    func loadAgentsThenLand() async {
        await managedRunner?.load()
        await agents?.load()
        resolveDefaultLanding()
    }

    /// The one-shot launch landing: the agent you last used (persisted via `selectedAgentID`), else
    /// the first agent, else the first online machine's new session page when the server says there
    /// are none, else the Machines & models section — the native parallel of web's runners/register
    /// onboarding. A deep link / notification that already chose
    /// an agent, a session or another section is respected. Decided only off a successful agent
    /// fetch: an offline launch leaves it unlatched, and the control plane's reconnect reload decides
    /// instead. The rules live in `LoadFailureLogic.defaultLanding`.
    ///
    /// A landing the launch snapshot made is decided again here, unless something has been opened
    /// over it since — a draft or a console makes it a place someone chose to be.
    private func resolveDefaultLanding() {
        guard !didResolveDefaultLanding, let agents else { return }
        let onProvisionalLanding = nav.sectionAtRoot
            || (provisionalLandingSessionID != nil && selectedAgentSessionID == provisionalLandingSessionID)
        movesByItself = true
        defer { movesByItself = false }
        let landing = LoadFailureLogic.defaultLanding(
            agents: agents.loadState,
            orderedAgentIDs: orderedAgents.map(\.id),
            lastAgentID: UserDefaults.standard.string(forKey: lastAgentKey),
            section: selectedSection,
            selectedAgentID: selectedAgentID,
            selectedSessionID: selectedAgentSessionID,
            provisionalAgentID: onProvisionalLanding ? provisionalLandingAgentID : nil,
            provisionalSessionID: onProvisionalLanding ? provisionalLandingSessionID : nil,
            firstOnlineMachine: agents.firstOnlineMachine)
        switch landing {
        case .undecided: return
        case .keepCurrent: break
        case .agent(let id):
            if selectedAgentID != id {
                selectedAgentID = id
                if provisionalLandingSessionID != nil, selectedAgentSessionID == provisionalLandingSessionID {
                    nav.path = []
                }
            }
        case .machine(let id): openMachineDraft(id)
        case .runners:
            if provisionalLandingSessionID != nil, selectedAgentSessionID == provisionalLandingSessionID {
                nav.path = []
            }
            selectedSection = .runners
        }
        didResolveDefaultLanding = true
        switch landing {
        case .machine, .runners: landedWithNoWorkspace = true
        default: break
        }
        offerTeamHome()
        #if os(macOS)
        // …on the newest session of the workspace it landed on, once its Open list is in (`landOnNewestSession`).
        switch landing {
        case .agent, .keepCurrent: landsOnNewestSession = true
        default: break
        }
        landOnNewestSession()
        #endif
        // A share waiting on the launch: it goes over the landing, not under it (ShareHandoff.swift).
        drainShareClaim()
        provisionalLandingSessionID = nil
        provisionalLandingAgentID = nil
    }

    /// Read what the previous run left (`persistLaunchSnapshot`) and adopt it — off the main thread,
    /// so the first frame is not held behind reading and decoding the whole Open list. While the local
    /// snapshot and (on macOS) its provisional transcript decode off-main, `launchSnapshotRestoring`
    /// and `provisionalSessionPreloading` suppress transient spinner/placeholder flashes.
    private func restoreLaunchSnapshot() {
        guard let store = launchSnapshots else { return }
        launchSnapshotRestore?.cancel()
        launchSnapshotRestoring = true
        provisionalSessionPreloading = false
        launchSnapshotRestore = Task { [weak self] in
            let snapshot = await store.loadOffMain()
            guard !Task.isCancelled, let self else { return }
            self.launchSnapshotRestoring = false
            guard let snapshot else { return }
            #if os(macOS)
            // Adopt the workspace and sidebar rows first so the first content frame never waits on
            // transcript decoding; then pre-decode the provisional session's transcript off-main
            // before opening it, dropping any leftover preload if provisional landing declines.
            self.adoptLaunchSnapshot(snapshot, deferProvisionalSession: true)
            let preloadedID = self.provisionalLandingCandidateID()
            if let preloadedID, let registry = self.consoleRegistry {
                self.provisionalSessionPreloading = true
                await registry.preloadOffMain(preloadedID)
                guard !Task.isCancelled else {
                    self.provisionalSessionPreloading = false
                    registry.dropPreloaded(preloadedID)
                    return
                }
                // Consume the pre-decoded reducer from RAM before selecting the session (and before
                // `dropPreloaded` runs) so `ConsoleView`'s `registry.peek` is warm on its first frame.
                if self.provisionalLandingCandidateID() == preloadedID {
                    _ = registry.model(for: preloadedID, agentID: self.provisionalLandingAgentID)
                }
                self.provisionalSessionPreloading = false
            }
            self.landProvisionalSession()
            if let preloadedID {
                self.consoleRegistry?.dropPreloaded(preloadedID)
            }
            #else
            self.adoptLaunchSnapshot(snapshot)
            #endif
        }
    }

    /// Draw a cold launch from what the previous run left (`persistLaunchSnapshot`): the account, the
    /// workspace list and the Open sessions, landed on the workspace you were in — so the first frame
    /// is that workspace's session list rather than a spinner. Nothing here is treated as an answer:
    /// the launch's own fetches replace every list as they land, and the landing made here is only
    /// provisional (see `resolveDefaultLanding`). Nothing is announced off this list either: see
    /// `openListFromLaunchSnapshot`.
    ///
    /// This runs when the snapshot's file finishes decoding rather than in `init`, so a fetch may
    /// already have answered — and that answer is newer than a file written as the previous run left
    /// the foreground. `fillIn` is what keeps the two apart: what the launch already has is not
    /// adopted, so the previous run's rows can never land on top of this run's.
    private func adoptLaunchSnapshot(_ snapshot: LaunchSnapshot, deferProvisionalSession: Bool = false) {
        guard signedIn, let agents else { return }
        let fillIn = snapshot.fillIn(accountAnswered: user != nil,
                                     workspacesAnswered: agents.loadState.hasLoaded,
                                     openListAnswered: openListAnswered)
        accounts.restore(snapshot.accounts)
        guard !fillIn.isEmpty else { return }
        if let account = fillIn.user {
            adoptingCachedAccount = true
            user = account
            adoptingCachedAccount = false
        }
        if let workspaces = fillIn.workspaces {
            let landing = snapshot.landingAgentID(
                lastAgentID: UserDefaults.standard.string(forKey: lastAgentKey))
            // Points the landing's list at its Open rows, which `adoptOpenList` then fills.
            agents.adoptLaunchSnapshot(workspaces, showing: landing)
            if let landing, selectedSection == .agents, selectedAgentID == nil,
               selectedAgentSessionID == nil, nav.sectionAtRoot {
                provisionalLandingAgentID = landing
                selectedAgentID = landing
            }
        }
        if let openSessions = fillIn.openSessions {
            openListFromLaunchSnapshot = true
            adoptOpenList(openSessions)
        } else if openListAnswered {
            // The live Open list already arrived before the snapshot restored workspaces: hand it
            // to `agents` so the landed workspace's session list renders immediately.
            agents.applyOpenSnapshot(sessions)
        }
        #if os(macOS)
        if !deferProvisionalSession {
            landProvisionalSession()
        }
        #endif
    }

    #if os(macOS)
    private func provisionalLandingCandidateID() -> String? {
        guard !didResolveDefaultLanding,
              let landing = provisionalLandingAgentID,
              selectedSection == .agents,
              selectedAgentID == landing,
              selectedAgentSessionID == nil,
              !composingAgentSession,
              nav.sectionAtRoot,
              let newest = SessionFilter.forAgent(sessions, agentID: landing, view: .open).first else { return nil }
        return newest.id
    }
    /// On a snapshot-backed cold launch, open the landed workspace's newest Open session right away
    /// so the detail pane hydrates from its local transcript instead of waiting on the workspace fetch.
    private func landProvisionalSession() {
        guard !didResolveDefaultLanding,
              let landing = provisionalLandingAgentID,
              selectedSection == .agents,
              selectedAgentID == landing,
              selectedAgentSessionID == nil,
              !composingAgentSession,
              nav.sectionAtRoot,
              let newest = SessionFilter.forAgent(sessions, agentID: landing, view: .open).first else { return }
        provisionalLandingSessionID = newest.id
        if newest.projectMembership?.role == .coordinator, let projectID = newest.projectMembership?.projectId {
            nav.enterProjectSessions(SessionProjectAddress(projectID: projectID, agentID: landing, view: .open))
        }
        selectedAgentSessionID = newest.id
    }
    #endif

    /// Write what the next cold launch draws first. Called as the app leaves the foreground — the
    /// last moment it is sure of the CPU — and synchronous for the same reason
    /// `ConsoleRegistry.persistAll` is. Only once this run's workspace fetch has answered: a run that
    /// never reached the server leaves the previous snapshot as it was.
    ///
    /// Deliberately still synchronous, unlike the read (`restoreLaunchSnapshot`): the encode is of
    /// the same size, but it is paid on the way out of the foreground — where a write that is still
    /// in flight when iOS suspends is a write that never happened — and never on the launch path the
    /// first frame waits behind.
    func persistLaunchSnapshot() {
        guard signedIn, let agents, agents.loadState.hasLoaded, let launchSnapshots else { return }
        launchSnapshots.save(LaunchSnapshot(user: user, agents: agents.items,
                                            runnerNames: agents.runnerNames,
                                            runnerOrder: agents.runnerOrder,
                                            openSessions: sessions, accounts: accounts.all))
    }

    func handle(_ intent: AppIntent) {
        switch intent {
        case .open(let route): self.route(to: route)
        case let .approve(sid, behavior): Task { await approveAll(sessionID: sid, behavior: behavior) }
        case let .reply(sid, text): Task { await reply(sessionID: sid, text: text) }
        case let .openProject(projectID):
            #if os(iOS)
            settingsPresented = false
            openProjectSessions(PublicID.toPublic(projectID), inColumn: false)
            #else
            openProject(PublicID.toPublic(projectID))
            #endif
        case let .openProjectMerge(projectID, sid):
            #if os(iOS)
            // A push names its project by the stored UUID; every list row spells it base62.
            settingsPresented = false
            openProjectSessions(PublicID.toPublic(projectID), inColumn: false)
            #else
            route(to: .session(sid))
            #endif
        case .openOwnerRequest(let id):
            openOwnerRequest(id)
        case .snoozeOwnerRequest(let id):
            ownerRequests?.snooze(id, for: OwnerRequests.laterSeconds)
        case .openProviders:
            // The key's or pool's row is on Providers: Settings' page on iOS, Machines & models on the Mac.
            openProviders()
        case .openJoinRequest(let id):
            // Only a team has requests to join, and its page is drawn in the team alone.
            guard accounts.team != nil else { return }
            teamPages.removeAll { if case .waiting = $0 { true } else { false } }
            open(.waiting(joinRequest: id))
        case .openShare(let entryID):
            requestShareClaim(entryID: entryID)
        case .openAccountWaiting:
            settingsPresented = false
            accounts.openWaiting()
        case let .openSchedule(scheduleID, sessionID):
            // A push names the schedule and the run's session by their stored UUIDs; the app spells them base62.
            if let sessionID {
                openScheduleRun(sessionID: sessionID)
            } else {
                openSchedule(PublicID.toPublic(scheduleID))
            }
        }
    }

    /// A notification Allow/Deny decides every pending approval on that session (the
    /// notification doesn't carry a specific approval id).
    private func approveAll(sessionID: String, behavior: ApprovalBehavior, api other: APIClient? = nil) async {
        guard let api = other ?? api,
              let pending = try? await api.approvals(sessionID: sessionID, status: "PENDING") else { return }
        for approval in pending {
            try? await api.decideApproval(sessionID: sessionID, approvalID: approval.id,
                                          ApprovalDecisionRequest(behavior: behavior))
        }
    }

    private func reply(sessionID: String, text: String, api other: APIClient? = nil) async {
        guard let api = other ?? api else { return }
        _ = try? await api.sendTurn(sessionID: sessionID,
                                    SessionTurnRequest(clientTurnId: UUID().uuidString, content: text))
    }

    /// Back in the foreground: an APNs alert or silent push while away may have changed the OS
    /// icon badge or Notification Center behind `lastBadge` / `lastNeedsYou`, so the next
    /// server-answered Open list reconciles both even when the count matches what we last wrote.
    func invalidateOSBadge() {
        didWriteBadge = false
        lastNeedsYou = nil
        #if os(iOS)
        reconcileApprovalsTask?.cancel()
        reconcileApprovalsTask = nil
        #endif
    }

    /// Write the OS badge (dock tile / app icon) and reconcile iOS delivered approval banners when
    /// the count changed or hasn't been written since launch, sign-in, or returning from background.
    ///
    /// The number is what waits on the person in every account they are in, as the server's push says it.
    private func syncOSBadge(_ here: String?, needsYou: Set<String>? = nil) {
        let waiting = (Int(here ?? "") ?? 0) + accounts.badgeElsewhere
        let badge = accounts.badgeElsewhere == 0 ? here : String(waiting)
        if !didWriteBadge || lastBadge != badge {
            didWriteBadge = true
            lastBadge = badge
            updateDockBadge(badge)
        }
        #if os(iOS)
        if let needsYou {
            reconcileDeliveredApprovals(needsYou)
        } else if lastNeedsYou == nil {
            reconcileDeliveredApprovals(Set(needsYouSessions.map(\.id)))
        }
        #endif
    }

    private func updateDockBadge(_ badge: String?) {
        #if os(macOS)
        NSApp.dockTile.badgeLabel = badge
        #elseif os(iOS)
        // Reconcile the app-icon badge with the current "needs you" count on every poll while the
        // app is foreground (the APNs payload sets it while backgrounded). `badge` is the count as a
        // string, or nil when nothing needs a reply → clear to 0.
        UNUserNotificationCenter.current().setBadgeCount(Int(badge ?? "") ?? 0)
        #endif
    }
}

/// The project a new-session draft starts the next coordinator for (``AppModel/coordinatorDraftIntent``).
struct CoordinatorDraftIntent: Equatable {
    let projectID: String
    let title: String
}

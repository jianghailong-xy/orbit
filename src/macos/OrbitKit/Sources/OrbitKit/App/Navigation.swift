import Foundation

// The navigation value layer: one stack per section, and every fact the shells need read off it.
//
// Today those facts live in flat optionals on `AppModel` — `selectedAgentSessionID` alone draws the
// `List(selection:)` highlight, stands for the console pushed on the Agents stack, and names the
// session that should be streaming. In a three-column shell those three are the same thing, because
// the detail pane is always on screen. On an iPhone they are not: a stack is ordered, can be popped,
// and "this row is the current one, but I'm looking at the list" is a perfectly legal state that a
// single `String?` cannot express. Once the two disagree, nothing arbitrates — SwiftUI's stack is
// private, the optional is the only copy — so the highlight and the push drift apart and the row
// goes dead.
//
// Here the stack is the only copy, and each derived fact is a total function of it, so none of them
// can disagree with what is on screen. Pure values and pure functions, deliberately not
// `@Observable` — the same layering `Transcript/SessionStore.swift` states, which keeps this
// testable on Linux where SwiftUI doesn't exist.

/// How a page got pushed, carried by the frame that needs it. It used to be a shadow variable kept
/// true by an assignment-ordering convention ("set it *before* the selection so its observer
/// preserves it") that only a comment enforced.
public enum NavOrigin: Hashable, Sendable {
    /// A row in the section's own list.
    case list
    /// A URL or a notification tap.
    case deepLink
    /// The needs-you banner.
    case banner
    /// A link in the conversation underneath, on a phone: pushed over that console, so the back
    /// swipe returns to it (`AppModel.pushConsole`).
    case conversation
    /// A drawer project row's own root conversation on a phone: the project's coordinator opened
    /// directly from the drawer, so it leads with the drawer's hamburger and keeps that project
    /// row selected (`NavState.drawerDestination`, `NavState.atDestinationRoot`).
    case projectDestination(projectID: String)
}

/// One pushed page. A section's whole navigation state is `[NavNode]`, so what is on screen and how
/// you got there are the same value.
public enum NavNode: Hashable, Sendable {
    case console(sessionID: String, origin: NavOrigin)
    /// The new-session draft. `folderID` is the folder whose page opened it — the session it
    /// creates is filed in that folder (`POST /sessions` with a `folderId`, design §3.3) — or nil
    /// for a draft opened from a workspace's own list.
    case compose(agentID: String, folderID: String?)
    /// A machine's own new session page (`NavState.openMachineDraft`): a machine with no workspace has
    /// no workspace to name, and its first one is made here, in the first message (board rule 1). Its
    /// row in the drawer is its destination, so it leads like a list: the drawer's hamburger, not back.
    case machineDraft(runnerID: String)
    /// One folder's page (docs/session-folders-move-design.md §3.3): a workspace's folder row at the
    /// top of its session list opens the sessions filed in that folder. iOS only — macOS and web
    /// show no folders (§1).
    case folder(SessionFolderAddress)
    /// A project's sessions across workspaces (design §5). A session list's row pushes it over that
    /// list, so back returns there; the drawer's project row, the merge banner and a merge
    /// notification put it up `asDestination` instead — the project's own page, the drawer row's
    /// destination (``NavState/atDestinationRoot``).
    case sessionProject(SessionProjectAddress, asDestination: Bool = false)
    case taskDetail(taskID: String)
    case taskListsDirectory
    case runnerDetail(runnerID: String)
    /// One engine CLI on a runner — its version and updates, and each account it is signed into —
    /// pushed from the Engines rows of that runner's record, onto whichever stack the record rides.
    case runnerEngine(runnerID: String, engine: String)
    /// A runner's name, pushed from its record's About › Name row: a page of its own, the way a
    /// device's name is, instead of a text field and a Rename button on the record.
    case runnerName(runnerID: String)
    /// A page Settings' list opens — Machines & models, Notifications, Shared links, Access tokens, Change
    /// password — each a frame of Settings' own stack. A machine's record pushed from
    /// Machines & models is the *same* ``runnerDetail(runnerID:)`` frame the Machines & models section pushes —
    /// what tells the two apart is the stack a frame rides, not the frame.
    case settingsPage(SettingsPage)
    /// A pool's page, pushed from Machines & models' Account pools: an account pool of the user's own Claude
    /// subscriptions, read-only here, or a shared pool of OpenAI API keys, which is run from its page.
    case accountPool(poolID: String)
    case sharedPool(poolID: String)
    /// One of the account's own API keys, read-only, pushed from Machines & models' API keys: a DeepSeek
    /// key's page, its account balance first (`DeepSeekBalance`). Changing a key happens on the web.
    case providerDetail(providerID: String)
    /// One workspace's Settings page, pushed from Settings' Workspaces group (or selected in the iPad
    /// two-column Settings sheet; docs/mocks/mobile-workspace-settings).
    case workspaceSettings(workspaceID: String, opensAddMachine: Bool = false)
    /// One project's page, pushed from the Projects list — or over a phone's conversation or a
    /// project's sessions page, so the back swipe returns there.
    case projectDetail(projectID: String, origin: NavOrigin = .list)
    /// Every task one session's agent created: its console's `View all in Tasks ›` on a phone, pushed
    /// over that console — with the card's task and project pages — so the back swipe returns to the
    /// conversation instead of to another section's list.
    case createdTasks(sessionID: String)
    /// One wiki entry's page, pushed from the Wiki home's rows — or over a phone's conversation, from
    /// an `orbit-wiki:` link in it, so the back swipe returns to the conversation.
    case wikiEntry(entryID: String)
    /// Review: the proposals waiting for the owner, one card at a time. Pushed from the Wiki home's
    /// amber banner.
    case wikiReview
    /// Activity (design §12.3.2): what the home said besides its content — the status line, what waits
    /// on the owner, the decisions, the changes and the agents' use. Pushed from the bar's Activity
    /// button; the three-column shells open it in the detail pane.
    case wikiActivity
    /// The space's Wiki settings — its review mode and maintenance — pushed from the home's gear.
    case wikiSettings
    /// Trash (docs/mocks/wiki-trash): the wikis moved there, each to restore or delete for good. Pushed from Wiki
    /// settings' Trash row, the space menu's Trash and the empty Wiki's Open Trash.
    case wikiTrash
    /// One run: what a maintenance run, an import or a session's proposal applied at once, pushed
    /// from its row in Recently changed.
    case wikiRun(changesetID: String)
    /// One of the server's runs (mock 35 ⑤, P9): its call log, pushed from its row in Activity's Runs, or
    /// from the status line's View run for a run the server's job made — which has no session to open.
    case wikiJob(jobID: String)
    /// One of a topic's articles — its own (part 0) or a subtopic article — pushed from the Contents
    /// sheet, Browse by category or the A–Z index.
    case wikiArticle(topic: String, part: Int)
    /// Every category's topics and their articles, pushed from the Contents sheet.
    case wikiBrowse
    /// Every article A to Z, pushed from the Contents sheet.
    case wikiIndex
    /// One document of the plan the owner confirmed (criterion 10 revised, mock 24), pushed from the
    /// Contents sheet, Browse by category or the A–Z index — at one of its sections when `section` is a key.
    case wikiDoc(slug: String, section: String?)
    /// The plan (mock 22): the version shown — nil for the one the page shows first — its job, the gate's
    /// report, the changes proposed and its documents. Pushed from the Contents sheet's Plan row and the
    /// home's plan banner.
    case wikiPlan(version: Int?)
    /// A document of a plan version, a page of its own on a phone (mock 22 ③).
    case wikiPlanDoc(slug: String, version: Int?)
    /// One of its sections — what it covers and where its material comes from (mock 22 ④⑤): 0-based.
    case wikiPlanSection(slug: String, index: Int, version: Int?)
    /// A folder of Drive on a phone (docs/mocks/drive, 01-ios ③), pushed from its row; its name rides along
    /// so the title is there before the folder's read.
    case driveFolder(entryID: String, name: String)
    /// A file's page: its preview, who last wrote it and what can be done with it (01-ios ④⑤).
    case driveFile(entryID: String)
    /// A file's earlier versions, each kept in Trash (D17), pushed from its page's Earlier versions row.
    case driveVersions(entryID: String)
    /// Trash and Storage, the last rows of the drive's top level (01-ios ②, ⑪, ⑬).
    case driveTrash
    case driveStorage
    /// The Drive's own page under Settings → Storage: what it uses and its Trash, pushed from Storage's card.
    case driveSpace
    /// A session someone else owns and invited this account to reply in: the guest view
    /// (docs/session-guests-design.md §4). Its Shared with me row is its destination, so it leads like
    /// a list — the drawer's hamburger, not back — and a 404 from the owner's read of a session id
    /// lands here when the guest door answers for it.
    case guestSession(sessionID: String)
    /// A scheduled row's page on iOS (docs/mocks/schedule-run-session-ios): a run's session, or
    /// the schedule's Not started column over its change conversation. Pushed on a phone's
    /// Scheduled stack so the system back-swipe returns to the list instead of opening the drawer,
    /// and drawn in a regular iPad's detail column.
    case scheduleColumn(ScheduleColumnAddress)
}

/// Which section is showing, and every section's stack.
///
/// The stacks persist across a section switch, which is what `selectedSection`'s `didSet` throws
/// away today while the flat selection survives it — and it has to list the pushes to drop by hand,
/// a list kept in a comment that nothing type-checks.
public struct NavState: Equatable, Sendable {
    public var section: AppSection
    public var stacks: [AppSection: [NavNode]]
    /// Settings is up as a sheet over the section (iOS, where it is presented rather than switched
    /// to): its own stack is then the one on screen, so a push lands there and the section's stack
    /// underneath is left exactly as it was — the same console, still streaming, when it closes.
    public var settingsPresented: Bool
    /// The folder page each workspace's session list was on when another workspace replaced it on
    /// the Agents stack, by agent id — what switching back opens again (``switchWorkspace(from:to:folders:)``).
    public var foldersLeftOpen: [String: SessionFolderAddress] = [:]

    public init(section: AppSection = .agents, stacks: [AppSection: [NavNode]] = [:],
                settingsPresented: Bool = false) {
        self.section = section
        self.stacks = stacks
        self.settingsPresented = settingsPresented
    }

    /// The stack on screen: the current section's, which is what a `NavigationStack(path:)` binds to.
    ///
    /// Writable because that is exactly how a `NavigationStack(path:)` reports back — a back button,
    /// an edge swipe, or a row's own link appending to it. Writes go through the same normalization
    /// the transitions use, so an emptied stack still drops its key and two states showing the same
    /// screens stay equal (SwiftUI writes back `[]`, not "no value").
    public var path: [NavNode] {
        get { stacks[section] ?? [] }
        set { stacks[section] = newValue.isEmpty ? nil : newValue }
    }

    /// Settings' own stack, wherever Settings is drawn: the sheet's on iOS, the section's on macOS
    /// (where it *is* the section's `path`). What the sheet's `NavigationStack(path:)` binds to, and
    /// normalized the same way, so an emptied stack drops its key.
    public var settingsPath: [NavNode] {
        get { stacks[.settings] ?? [] }
        set { stacks[.settings] = newValue.isEmpty ? nil : newValue }
    }

    /// Put Settings up over the section. It opens on its own list, not on whichever page it was
    /// closed on — the stack is cleared on the way in rather than on the way out, so the page being
    /// dismissed doesn't pop under the closing sheet.
    public mutating func openSettings() {
        if !settingsPresented { settingsPath = [] }
        settingsPresented = true
    }

    /// Put Settings up open on one of its pages — the composer's translation tag opens General,
    /// where Translation is (board decision 6A).
    public mutating func openSettings(at page: SettingsPage) {
        settingsPresented = true
        settingsPath = [.settingsPage(page)]
    }

    /// Put Settings up open on a workspace's settings page (docs/mocks/mobile-workspace-settings).
    public mutating func openWorkspaceSettings(_ workspaceID: String, opensAddMachine: Bool = false) {
        settingsPresented = true
        settingsPath = [.workspaceSettings(workspaceID: workspaceID, opensAddMachine: opensAddMachine)]
    }

    // MARK: - Derived facts
    //
    // Each one is a read of `path`. There is nothing else to keep in step with it.

    /// `AppModel.sectionAtRoot` — nothing pushed, so the compact shell can give the left screen edge
    /// to its drawer gesture. Asking the selection instead of the stack was also how a stranded
    /// selection cost you the drawer swipe on the list page.
    public var sectionAtRoot: Bool { path.isEmpty }

    /// `AppModel.focusedConsoleSessionID` — the session that should be live-streaming. Its doc
    /// promises "backing out to a list stops the stream"; the pop that does it happens inside
    /// SwiftUI's private stack, which reports back by writing the emptied path into ``path``.
    public var focusedConsoleSessionID: String? { consoleOnTop }

    /// The session row drawn as selected. Deliberately the same read as ``focusedConsoleSessionID``:
    /// storing the highlight *separately* from the push is what let the two disagree, leaving a row
    /// that drew as selected and could not be opened.
    public var highlightedSessionID: String? { consoleOnTop }

    /// The drawer row the screen belongs to — the one drawn as selected, and the one whose tap only
    /// closes the drawer. A project's coordinator conversation or sessions page opened by the
    /// drawer's project row, anywhere on the Agents stack, makes it that project's, with what was
    /// pushed over it; a sessions page a session list's row opened stays the workspace's (owner,
    /// 2026-11-14). Otherwise the Agents stack is the workspace's (`agentID`, the agent its pane
    /// shows), and every other section's stack is the section's own.
    public func drawerDestination(agentID: String?) -> DrawerDestination {
        guard section == .agents else { return .section(section) }
        if let sessionID = guestSessionOnTop { return .guestSession(sessionID: sessionID) }
        if let runnerID = machineDraftOnTop { return .machine(runnerID: runnerID) }
        if let projectID = projectDestinationID { return .project(projectID: projectID) }
        return agentID.map { .workspace(agentID: $0) } ?? .section(.agents)
    }

    /// The page on top is its drawer destination's own — a section's list, or a project's
    /// coordinator conversation or sessions page put up as the project's own — so a phone's left
    /// edge opens the drawer there. Over any page pushed above one, a project's sessions page a
    /// session list's row pushed included, the edge is the system back-swipe's (owner, 2026-10-06).
    public var atDestinationRoot: Bool {
        guard let top = path.last else { return true }
        if case .sessionProject(_, let asDestination) = top { return asDestination }
        if case .console(_, .projectDestination) = top { return true }
        if case .machineDraft = top { return true }
        if case .guestSession = top { return true }
        return false
    }

    /// The session whose guest view is showing.
    public var guestSessionOnTop: String? {
        if case .guestSession(let sessionID) = path.last { return sessionID }
        return nil
    }

    /// The machine whose new session page is showing.
    public var machineDraftOnTop: String? {
        if case .machineDraft(let runnerID) = path.last { return runnerID }
        return nil
    }

    // The folder pages, read two ways because the two shells show them in two places (design §3.3).
    // A phone pushes the folder as a page, so it is showing when it is the frame on top; a wide
    // shell's session column has no stack, so the folder is the frame the *list* shows — the one at
    // the bottom — while the console the detail pane follows rides above it. Each shell reads its
    // own, and both are total reads of the same stack, so neither can disagree with the other.

    /// The folder page showing on a phone: the frame on top is a folder's.
    public var folderPage: SessionFolderAddress? {
        if case .folder(let address) = path.last { return address }
        return nil
    }

    /// The folder the wide shells' session column is showing: the frame at the bottom of the
    /// section's stack is a folder's. The detail pane's console, when one is open, sits above it.
    public var folderColumn: SessionFolderAddress? {
        if case .folder(let address) = path.first { return address }
        return nil
    }

    /// The project's session page on a phone, when it is the frame on top.
    public var projectSessionsPage: SessionProjectAddress? {
        if case .sessionProject(let address, _) = path.last { return address }
        return nil
    }

    /// The page the iPad's session column shows, beneath any selected console and over a folder.
    public var projectSessionsColumn: SessionProjectAddress? {
        for frame in path.reversed() {
            if case .sessionProject(let address, _) = frame { return address }
        }
        return nil
    }

    /// The project whose sidebar row opened the session column's page (``enterProjectSessions(_:asDestination:)``).
    /// Nil when a session list's row opened it: the Mac's sidebar keeps the workspace selected then.
    public var projectSessionsColumnDestination: SessionProjectAddress? {
        for frame in path.reversed() {
            if case .sessionProject(let address, true) = frame { return address }
        }
        return nil
    }

    /// The project whose drawer row owns the current Agents stack: either its sessions page put up
    /// `asDestination` (iPad column, or a project without a coordinator yet) or its coordinator
    /// conversation opened directly as that row's root on a phone.
    public var projectDestinationID: String? {
        for frame in path.reversed() {
            if case .sessionProject(let address, true) = frame { return address.projectID }
            if case .console(_, .projectDestination(let projectID)) = frame { return projectID }
        }
        return nil
    }

    // Machines & models, whose list opens one kind of record (a machine's), says "which record is
    // showing" with the id on top of its own stack. It is a total function of that stack like every
    // other fact here: the list's highlight and the detail pane are the same read, which is what stops
    // a row drawing as selected while the page under it says something else.

    /// `AppModel.selectedRunnerID` — the machine's record the Machines & models pane shows. A page the record
    /// pushed over itself (an engine's, its name's) is still that runner's, so the list's highlight
    /// stays on it.
    public var selectedRunnerID: String? {
        switch path.last {
        case .runnerDetail(let id)?, .runnerEngine(let id, _)?, .runnerName(let id)?: return id
        default: return nil
        }
    }

    /// `AppModel.selectedProjectID` — the project the Projects pane shows. A task one of its rows
    /// opened over it (``projectBeneathTask``) leaves it the project showing: the list keeps it
    /// selected, and the pane draws the task over it.
    public var selectedProjectID: String? {
        if case .projectDetail(let id, _) = path.last { return id }
        return projectBeneathTask
    }

    /// The project whose page is directly under the task page on top — the pair a project's task
    /// row pushes, on the phone's Projects stack and in the wide shells' pane alike.
    public var projectBeneathTask: String? {
        let frames = path
        guard frames.count >= 2, case .taskDetail = frames[frames.count - 1],
              case .projectDetail(let id, _) = frames[frames.count - 2] else { return nil }
        return id
    }

    /// `AppModel.selectedWikiEntryID` — the entry the Wiki pane shows.
    public var selectedWikiEntryID: String? {
        guard case .wikiEntry(let id) = path.last else { return nil }
        return id
    }

    /// Whether Review is the page on top of the Wiki section's stack.
    public var wikiReviewOnTop: Bool {
        if case .wikiReview = path.last { return true }
        return false
    }

    /// Whether Activity is the page on top of the Wiki section's stack.
    public var wikiActivityOnTop: Bool {
        if case .wikiActivity = path.last { return true }
        return false
    }

    /// Whether the Wiki settings are the page on top of the Wiki section's stack.
    public var wikiSettingsOnTop: Bool {
        if case .wikiSettings = path.last { return true }
        return false
    }

    /// Whether Trash is the page on top of the Wiki section's stack.
    public var wikiTrashOnTop: Bool {
        if case .wikiTrash = path.last { return true }
        return false
    }

    /// The run the Wiki pane shows, when a run's page is on top.
    public var selectedWikiRunID: String? {
        guard case .wikiRun(let id) = path.last else { return nil }
        return id
    }

    /// The server's run the Wiki pane shows, when its page is on top.
    public var selectedWikiJobID: String? {
        guard case .wikiJob(let id) = path.last else { return nil }
        return id
    }

    /// The article the Wiki pane shows, when an article is on top: its topic and part.
    public var selectedWikiArticle: WikiArticleAddress? {
        guard case .wikiArticle(let topic, let part) = path.last else { return nil }
        return WikiArticleAddress(topic: topic, part: part)
    }

    /// Whether Browse by category is the page on top of the Wiki section's stack.
    public var wikiBrowseOnTop: Bool {
        if case .wikiBrowse = path.last { return true }
        return false
    }

    /// Whether the A–Z index is the page on top of the Wiki section's stack.
    public var wikiIndexOnTop: Bool {
        if case .wikiIndex = path.last { return true }
        return false
    }

    /// The document the Wiki pane shows, when a document is on top: its slug and the section asked for.
    public var selectedWikiDoc: WikiDocAddress? {
        guard case .wikiDoc(let slug, let section) = path.last else { return nil }
        return WikiDocAddress(slug: slug, section: section)
    }

    /// The plan page the Wiki pane shows, when one is on top: the version, and the document and section asked for.
    public var selectedWikiPlan: WikiPlanAddress? {
        switch path.last {
        case .wikiPlan(let version)?: return WikiPlanAddress(version: version, doc: nil, section: nil)
        case .wikiPlanDoc(let slug, let version)?: return WikiPlanAddress(version: version, doc: slug, section: nil)
        case .wikiPlanSection(let slug, let index, let version)?: return WikiPlanAddress(version: version, doc: slug, section: index)
        default: return nil
        }
    }

    /// The row of the Wiki's directory the page on top answers to — the one the iPad's and the Mac's directory
    /// column lights (design §12.3, mock 32): the home at the root; Browse, the A–Z index, the plan (one of its
    /// documents or sections too), a document or an article. An entry or a run opened over one of them keeps it
    /// lit, as the web's drawer keeps the page it was opened over; Activity, Review and the settings answer to
    /// no row.
    public var wikiContentsAt: WikiContentsAt? {
        for frame in path.reversed() {
            switch frame {
            case .wikiEntry, .wikiRun: continue
            case .wikiBrowse: return .browse
            case .wikiIndex: return .index
            case .wikiPlan, .wikiPlanDoc, .wikiPlanSection: return .plan
            case .wikiDoc(let slug, _): return .doc(slug: slug)
            case .wikiArticle(let topic, let part): return .article(topic: topic, part: part)
            default: return nil
            }
        }
        return .home
    }

    /// The console page on top, if that is what is showing. Both "which row is current" and "which
    /// console streams" are this one read, so they cannot drift apart.
    private var consoleOnTop: String? {
        guard case .console(let id, _) = path.last else { return nil }
        return id
    }

    /// `AppModel.selectedTaskID` — the task whose detail is showing, which in the three-column shell
    /// is also the row drawn as selected. Read off the stack like every other fact here: while a
    /// flat `selectedTaskID` sat beside the stack, a task deleted under the viewer could leave the
    /// pane drawing a selection whose page was never pushed, on a spinner that never resolved.
    public var taskDetailOnTop: String? {
        guard case .taskDetail(let id) = path.last else { return nil }
        return id
    }

    /// `AppModel.taskListsDirectoryPresented` — the searchable directory of every named task list is
    /// the second thing this section pushes (the compact drawer's "View All Lists" row). It is a
    /// frame, not a boolean beside the stack, so opening it cannot disagree with what is on screen.
    public var taskListsDirectoryOnTop: Bool {
        if case .taskListsDirectory = path.last { return true }
        return false
    }

    /// `AppModel.selectedScheduleColumn` — the scheduled row's page on top of the Scheduled stack
    /// (a run's session, or the schedule's Not started column). Read off the stack like every other
    /// section's detail so a phone's pushed page yields the leading edge to the system back-swipe.
    public var scheduleColumnOnTop: ScheduleColumnAddress? {
        guard case .scheduleColumn(let address) = path.last else { return nil }
        return address
    }

    /// Drop any column frame for `scheduleID` from the Scheduled stack — used when that schedule is
    /// deleted, even if the viewer switched sections while the delete request was in flight.
    public mutating func clearScheduleColumn(scheduleID: String) {
        guard var frames = stacks[.scheduled] else { return }
        let key = PublicID.storageKey(scheduleID)
        frames.removeAll {
            if case .scheduleColumn(let address) = $0 {
                return PublicID.storageKey(address.scheduleID) == key
            }
            return false
        }
        stacks[.scheduled] = frames.isEmpty ? nil : frames
    }

    // MARK: - Transitions

    /// Go one page deeper in the current section — or in Settings, while it is up over the section:
    /// a push lands on the stack on screen, never on one underneath it.
    public mutating func push(_ node: NavNode) {
        if settingsPresented {
            settingsPath.append(node)
            return
        }
        withPath { $0.append(node) }
    }

    /// The back button or the system back-swipe — what `NavigationStack(path:)` writes back by
    /// contract, which is how a pop finally reaches the model at all.
    public mutating func pop() {
        withPath { if !$0.isEmpty { $0.removeLast() } }
    }

    /// Back to the section's list.
    public mutating func popToRoot() {
        withPath { $0.removeAll() }
    }

    /// What a three-column shell means by "select": replace the page the detail pane is showing
    /// rather than deepen the stack. One state therefore serves both shell shapes, so neither needs
    /// to know which shell it is in.
    public mutating func replaceTop(with node: NavNode) {
        withPath {
            if $0.isEmpty { $0.append(node) } else { $0[$0.count - 1] = node }
        }
    }

    /// Down to the runner's record, off the pages it pushed over itself (an engine's, its name's).
    /// Selecting a runner — or none — starts here: those pages were the old runner's, and replacing
    /// only the top would leave its record under the new one.
    public mutating func popRunnerPages() {
        withPath { frames in
            while let top = frames.last {
                switch top {
                case .runnerEngine, .runnerName: frames.removeLast()
                default: return
                }
            }
        }
    }

    // MARK: - Folders (design §3.3)

    /// Open a folder's page from a workspace's session list. The folder is the page the *list*
    /// shows, which is the frame at the bottom of the section's stack: a phone has nothing under
    /// it, so it lands on top and the system back returns to the workspace's list; a wide shell's
    /// session column draws it while the detail pane keeps whatever console it was showing. Any
    /// folder already open is left behind — one folder's page at a time.
    public mutating func enterFolder(_ address: SessionFolderAddress) {
        var frames = path
        frames.removeAll {
            switch $0 {
            case .folder, .sessionProject: return true
            default: return false
            }
        }
        frames.insert(.folder(address), at: 0)
        path = frames
    }

    /// Back out of a folder's page — a wide shell's column back button, or a folder that was
    /// deleted under the page. Only the folder's frame goes: a console the detail pane is showing
    /// stays on the stack and on screen. `folderID` nil leaves any folder (there is ever one).
    public mutating func leaveFolder(_ folderID: String? = nil) {
        path = path.filter { frame in
            guard case .folder(let address) = frame else { return true }
            return folderID.map { $0 != address.folderID } ?? false
        }
    }

    /// A switch to another workspace's session list — the drawer's Workspace row, the iPad's sidebar,
    /// ⌘1…⌘9. The stack is emptied, since its console and draft belong to the workspace left
    /// behind, but each workspace keeps the folder page its list was on (owner, 2026-10-27): the
    /// folder showing is noted for the workspace it belongs to, and `to`'s list opens on the one it
    /// was left on — unless that folder is no longer among `folders`, deleted while it was away.
    public mutating func switchWorkspace(from: String?, to: String, folders: [SessionFolder]) {
        if let from { foldersLeftOpen[from] = nil }
        if let folder = folderColumn { foldersLeftOpen[folder.agentID] = folder }
        let back = foldersLeftOpen.removeValue(forKey: to).flatMap { address in
            folders.contains { $0.id == address.folderID } ? address : nil
        }
        path = back.map { [.folder($0)] } ?? []
    }

    /// Open a project's session list over the workspace's list or its folder. The detail console
    /// stays above it on an iPad; a phone's back button returns to the list it came from.
    /// `asDestination`: a sidebar's project row opened it, so that row is the one drawn as selected;
    /// a session list's row opens it over the workspace, which stays selected.
    public mutating func enterProjectSessions(_ address: SessionProjectAddress, asDestination: Bool = false) {
        var frames = path
        frames.removeAll { if case .sessionProject = $0 { return true }; return false }
        let index = frames.first.map { if case .folder = $0 { return 1 }; return 0 } ?? 0
        frames.insert(.sessionProject(address, asDestination: asDestination), at: index)
        path = frames
    }

    /// Leave the project's list without closing a console in the detail pane or its folder.
    public mutating func leaveProjectSessions(_ projectID: String? = nil) {
        path = path.filter { frame in
            guard case .sessionProject(let address, _) = frame else { return true }
            return projectID.map { $0 != address.projectID } ?? false
        }
    }

    /// The new-session draft's frame, opened from a list or from a folder's page. A draft over a
    /// folder's page is pushed *over* it — the back swipe returns to the folder, and the session it
    /// creates is filed in it — and so is one over a project's sessions page, which stays the iPad
    /// column's page, while one opened from a list replaces the page the detail pane is
    /// showing, as it always did.
    public mutating func openDraft(agentID: String, folderID: String?) {
        let node = NavNode.compose(agentID: agentID, folderID: folderID)
        if folderPage != nil || projectSessionsPage != nil {
            withPath { $0.append(node) }
        } else {
            replaceTop(with: node)
        }
    }

    /// The draft's folder picked from its place pill (docs/mocks/new-session-place): a draft with a
    /// frame of its own is refiled in place, so Back still leaves for the page under it; the draft an
    /// iPad draws at its pane's root has none, and gets one as ✎ would open it.
    public mutating func fileDraft(agentID: String, folderID: String?) {
        if case .compose = path.last {
            replaceTop(with: .compose(agentID: agentID, folderID: folderID))
        } else {
            openDraft(agentID: agentID, folderID: folderID)
        }
    }

    /// A machine's own new session page: the stack's whole content on every shell, as a project's own
    /// page is on a phone. What is under it belongs to a workspace, and this page has none.
    public mutating func openMachineDraft(runnerID: String) {
        path = [.machineDraft(runnerID: runnerID)]
    }

    /// Put up a shared session's guest view as the Agents stack's whole content: it is the Shared with
    /// me row's own page, not one pushed over a workspace's list.
    public mutating func openGuestSession(_ sessionID: String) {
        section = .agents
        path = [.guestSession(sessionID: sessionID)]
    }

    /// The owner's read of `sessionID` found nothing of this account's, and the guest door answered
    /// for it: the console frame that named it becomes its guest view, where it stood.
    public mutating func replaceConsoleWithGuest(_ sessionID: String) {
        let key = PublicID.storageKey(sessionID)
        for (section, frames) in stacks {
            stacks[section] = frames.map {
                if case .console(let id, _) = $0, PublicID.storageKey(id) == key { return .guestSession(sessionID: sessionID) }
                return $0
            }
        }
    }

    /// Select a session's console in a three-column shell: it replaces the page the detail pane
    /// shows — or, with a folder's page showing, is pushed over it, so the folder stays the page
    /// the session list draws beside the console. Every other frame behaves exactly as
    /// ``replaceTop(with:)``.
    public mutating func selectConsole(_ node: NavNode) {
        if folderPage != nil || projectSessionsPage != nil {
            withPath { $0.append(node) }
        } else {
            replaceTop(with: node)
        }
    }

    /// A member picked in the project sessions sheet over a phone's conversation (board 5): it takes
    /// the place of the conversation the sheet was opened over, so Back returns to the list (or the
    /// folder page) that conversation was opened from — or stays at the drawer project root when the
    /// drawer opened that conversation — never to the conversation it replaced.
    public mutating func switchConsole(to node: NavNode) {
        withPath {
            if case .console(_, let origin)? = $0.last {
                if case .projectDestination(let projectID) = origin,
                   case .console(let sessionID, _) = node {
                    $0[$0.count - 1] = .console(sessionID: sessionID, origin: .projectDestination(projectID: projectID))
                } else {
                    $0[$0.count - 1] = node
                }
            } else {
                $0.append(node)
            }
        }
    }

    /// Back to `sessionID`'s console when it is the page directly under the one on top: the
    /// conversation a phone opened its project's page over. Going to that conversation again is a
    /// pop, so the stack reads conversation › project page instead of growing a second copy of the
    /// same conversation on every round trip. False, with nothing changed, when it is not there.
    @discardableResult
    public mutating func returnToConsole(_ sessionID: String) -> Bool {
        let frames = path
        guard !settingsPresented, frames.count >= 2,
              case .console(let beneath, _) = frames[frames.count - 2],
              PublicID.storageKey(beneath) == PublicID.storageKey(sessionID) else { return false }
        pop()
        return true
    }

    /// Back to `projectID`'s page when it is the page directly under the task page on top: the
    /// project whose row opened the task. Going to that project again is a pop, so the stack reads
    /// project › task instead of project › task › project on every press of the task's project
    /// line. False, with nothing changed, when it is not there.
    @discardableResult
    public mutating func returnToProject(_ projectID: String) -> Bool {
        guard !settingsPresented, let beneath = projectBeneathTask,
              PublicID.storageKey(beneath) == PublicID.storageKey(projectID) else { return false }
        pop()
        return true
    }

    /// A task a route opened in Tasks that turned out to be one of `projectID`'s: off the Tasks stack
    /// it landed on, and over its project's page on the Projects stack — the pair the project's own
    /// rows push. Tasks' every-task scope is the tasks outside projects, so left there it would sit
    /// over a list it is not in. Switching to the Projects section is the caller's (`AppModel`'s
    /// section setter keeps the detail store in step); only the two stacks are edited here.
    public mutating func moveTaskOverProject(_ taskID: String, project projectID: String) {
        var tasks = stacks[.tasks] ?? []
        if case .taskDetail(let top) = tasks.last, PublicID.storageKey(top) == PublicID.storageKey(taskID) {
            tasks.removeLast()
        }
        stacks[.tasks] = tasks.isEmpty ? nil : tasks
        stacks[.projects] = [.projectDetail(projectID: projectID), .taskDetail(taskID: taskID)]
    }

    /// The session's console is gone — completed, trashed or purged out from under it — so nothing
    /// is left on screen streaming a session the server no longer has. This is the one edit that
    /// replaced three hand-cleared optionals: the selection, the Recents marker and the compose
    /// page's in-place console were three copies of "the console showing", and a frame is dropped
    /// here whether it was the top one or buried under a later push.
    public mutating func removeConsole(_ sessionID: String) {
        withPath { frames in
            frames.removeAll {
                if case .console(let id, _) = $0 { return id == sessionID }
                return false
            }
        }
    }

    /// Every transition goes through here, so an emptied stack drops its key instead of leaving an
    /// empty array behind: two states showing the same screens compare equal.
    private mutating func withPath(_ change: (inout [NavNode]) -> Void) {
        var p = path
        change(&p)
        stacks[section] = p.isEmpty ? nil : p
    }
}

/// A row of the phone's drawer (the iPad's sidebar), as a place: a section, one workspace's session
/// list, or one project's sessions page. `NavState.drawerDestination(agentID:)` says which one the
/// screen belongs to, so a row's highlight and what its tap does are one read. Two spellings of a
/// project's id are the same project.
public enum DrawerDestination: Hashable, Sendable {
    case section(AppSection)
    case workspace(agentID: String)
    case project(projectID: String)
    /// A machine's Set up row, and the new session page it opens.
    case machine(runnerID: String)
    /// A Shared with me row, and the guest view it opens.
    case guestSession(sessionID: String)

    public static func == (lhs: DrawerDestination, rhs: DrawerDestination) -> Bool {
        switch (lhs, rhs) {
        case (.section(let a), .section(let b)): return a == b
        case (.workspace(let a), .workspace(let b)): return a == b
        case (.project(let a), .project(let b)): return PublicID.storageKey(a) == PublicID.storageKey(b)
        case (.machine(let a), .machine(let b)): return PublicID.storageKey(a) == PublicID.storageKey(b)
        case (.guestSession(let a), .guestSession(let b)): return PublicID.storageKey(a) == PublicID.storageKey(b)
        default: return false
        }
    }

    public func hash(into hasher: inout Hasher) {
        switch self {
        case .section(let section): hasher.combine(0); hasher.combine(section)
        case .workspace(let agentID): hasher.combine(1); hasher.combine(agentID)
        case .project(let projectID): hasher.combine(2); hasher.combine(PublicID.storageKey(projectID))
        case .machine(let runnerID): hasher.combine(3); hasher.combine(PublicID.storageKey(runnerID))
        case .guestSession(let sessionID): hasher.combine(4); hasher.combine(PublicID.storageKey(sessionID))
        }
    }
}

/// A folder's page, as the frame that shows it spells it (docs/session-folders-move-design.md
/// §3.3): which folder, the workspace it belongs to (the page says whose it is, and files the
/// sessions it creates there), and the scope of the list it was opened from — Open's page lists the
/// open sessions in the folder, Completed's the completed ones, for as long as the page is up.
public struct SessionFolderAddress: Hashable, Sendable {
    public let folderID: String
    public let agentID: String
    public let view: SessionView

    /// The folder page a session opened by its id from outside its folder's page — a link, a
    /// notification, a search result — should show, because that is where its row is: the
    /// workspace's top level lists no filed session, so the open conversation would have none and
    /// nothing would point to its folder. Nil when the session is in no folder, its folder is not
    /// one of `folders` for its own workspace, the list is not drawing folders at all
    /// (`listShowsFolders`: the view's tag filter, Group by Tag or search on top of the scope's
    /// own rule — Trash draws none), or a folder's page is already showing (`alreadyShowing`), which
    /// an address that names one keeps rather than moves.
    public static func forOpening(_ session: Session, folders: [SessionFolder],
                                  listShowsFolders: Bool, alreadyShowing: Bool) -> Self? {
        guard listShowsFolders, !alreadyShowing,
              session.runSource != "SCHEDULE",
              let folderID = session.folderId,
              let agentID = session.agent?.id ?? session.agentId,
              folders.contains(where: { $0.id == folderID && $0.workspaceId == agentID }) else { return nil }
        let view = SessionView.allCases.first { $0.lifecycleState == session.effectiveLifecycleState } ?? .open
        guard SessionFolderGrouping.listShowsFolders(view: view, byTag: false) else { return nil }
        return Self(folderID: folderID, agentID: agentID, view: view)
    }

    public init(folderID: String, agentID: String, view: SessionView) {
        self.folderID = folderID
        self.agentID = agentID
        self.view = view
    }
}

/// The project and originating workspace, with the Open/Completed scope carried into its page.
public struct SessionProjectAddress: Hashable, Sendable {
    public let projectID: String
    public let agentID: String
    public let view: SessionView

    public init(projectID: String, agentID: String, view: SessionView) {
        self.projectID = projectID
        self.agentID = agentID
        self.view = view
    }
}

/// Where one article lives: its topic's slug, and its part — 0 for the topic's own article.
public struct WikiArticleAddress: Hashable, Sendable {
    public let topic: String
    public let part: Int

    public init(topic: String, part: Int) {
        self.topic = topic
        self.part = part
    }
}

/// A document of the confirmed plan, by its slug, opened at one of its sections when `section` is a key.
public struct WikiDocAddress: Hashable, Sendable {
    public let slug: String
    public let section: String?

    public init(slug: String, section: String? = nil) {
        self.slug = slug
        self.section = section
    }
}

/// A row of the Wiki's directory, as the page it stands for: lit where that page is open (the Contents sheet
/// opened over it, the wide shells' directory column beside it), a topic whose article is open listing its
/// subtopic articles under it, a document that is open its sections.
public enum WikiContentsAt: Hashable, Sendable {
    case home, browse, index, plan
    case article(topic: String, part: Int)
    case doc(slug: String)
}

/// A page of the plan: the version (nil for the one shown first), a document of it, a section of that.
public struct WikiPlanAddress: Hashable, Sendable {
    public let version: Int?
    public let doc: String?
    /// 0-based.
    public let section: Int?

    public init(version: Int? = nil, doc: String? = nil, section: Int? = nil) {
        self.version = version
        self.doc = doc
        self.section = section
    }
}

/// A scheduled row's page on iOS: a run's session (when `runID` names a run with a session), or
/// the schedule's Not started column over its change conversation.
public struct ScheduleColumnAddress: Hashable, Identifiable, Sendable {
    public let scheduleID: String
    public let runID: String?
    public var id: String { "\(scheduleID)-\(runID ?? "")" }

    public init(scheduleID: String, runID: String? = nil) {
        self.scheduleID = scheduleID
        self.runID = runID
    }
}

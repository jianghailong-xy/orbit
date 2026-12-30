import Foundation

// The Wiki while it has nothing to read (design §12.3.1, mock 41) on the native pages — the Swift half of the web's
// `src/web/src/lib/wikiStart.ts`: one card of three steps — connect the repository, confirm the plan, write the
// documents — that says what happens next and offers at most one thing to press, and the workspaces its two forms
// offer.
//
// ONE CARD FOR EVERY EMPTY STATE. With no wiki at all it is the first step, whose button makes the wiki; with a wiki
// it reads the plan as Activity does (`WikiPlanLogic.look`) and says where that state stands on the way to something
// to read. It keeps nothing of its own: whether it is drawn, and what it says, is worked out from the reads each time.
//
// Every sentence is a constant or a function here, because `WikiStartParityTests` looks each one up in the web source;
// every reading is proved against `src/shared/src/wiki-start.fixture.json`, which the web's `lib/wikiStart.test.ts` and
// Android's `WikiStartLogicTest` read too.
//
// Pure, with no SwiftUI, so it is tested on Linux like the rest of this directory.

/// Every sentence the setup card and its two forms say. The web's constant each one mirrors is named beside it.
public enum WikiStartCopy {
    public static func title(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.startTitle) }
    public static var title: String { title(OrbitL10n(.en)) }                                          // WIKI_START_TITLE
    public static func firstTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.startFirstTitle) }
    public static var firstTitle: String { firstTitle(OrbitL10n(.en)) }                                // WIKI_START_FIRST_TITLE
    public static func lead(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.startLead) }
    public static var lead: String { lead(OrbitL10n(.en)) }                                            // WIKI_START_LEAD
    public static func firstLead(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.startFirstLead) }
    public static var firstLead: String { firstLead(OrbitL10n(.en)) }                                  // WIKI_START_FIRST_LEAD
    public static func connect(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.startConnect) }
    public static var connect: String { connect(OrbitL10n(.en)) }                                      // WIKI_START_CONNECT
    public static func connectFirst(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.startConnectFirst) }
    public static var connectFirst: String { connectFirst(OrbitL10n(.en)) }                            // WIKI_START_CONNECT_FIRST
    public static func confirm(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.startConfirm) }
    public static var confirm: String { confirm(OrbitL10n(.en)) }                                      // WIKI_START_CONFIRM
    public static func write(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.startWrite) }
    public static var write: String { write(OrbitL10n(.en)) }                                          // WIKI_START_WRITE
    public static func connectText(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.startConnectText) }
    public static var connectText: String { connectText(OrbitL10n(.en)) }                              // WIKI_START_CONNECT_TEXT
    public static func connectFirstText(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.startConnectFirstText) }
    public static var connectFirstText: String { connectFirstText(OrbitL10n(.en)) }                    // WIKI_START_CONNECT_FIRST_TEXT
    public static func noRepository(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.startNoRepository) }
    public static var noRepository: String { noRepository(OrbitL10n(.en)) }                            // WIKI_START_NO_REPOSITORY
    public static func confirmTodo(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.startConfirmTodo) }
    public static var confirmTodo: String { confirmTodo(OrbitL10n(.en)) }                              // WIKI_START_CONFIRM_TODO
    public static func writeTodo(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.startWriteTodo) }
    public static var writeTodo: String { writeTodo(OrbitL10n(.en)) }                                  // WIKI_START_WRITE_TODO
    public static func connected(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.startConnected) }
    public static var connected: String { connected(OrbitL10n(.en)) }                                  // WIKI_START_CONNECTED
    public static func draftingNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.startDraftingNote) }
    public static var draftingNote: String { draftingNote(OrbitL10n(.en)) }                            // WIKI_START_DRAFTING_NOTE
    public static func noPlan(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.startNoPlan) }
    public static var noPlan: String { noPlan(OrbitL10n(.en)) }                                        // WIKI_START_NO_PLAN
    public static func notWritten(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.startNotWritten) }
    public static var notWritten: String { notWritten(OrbitL10n(.en)) }                                // WIKI_START_NOT_WRITTEN
    public static func create(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.createWiki) }
    public static var create: String { create(OrbitL10n(.en)) }                                        // WIKI_CREATE
    public static func createOpen(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.createWikiOpen) }
    public static var createOpen: String { createOpen(OrbitL10n(.en)) }                                // WIKI_CREATE_OPEN
    /// The answer on the sheet's bar (mock 41's iOS sheet): `Create`, under the sheet's title `Create wiki`.
    public static func createAnswer(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.createAnswer) }
    public static var createAnswer: String { createAnswer(OrbitL10n(.en)) }
    public static func createNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.createNote) }
    public static var createNote: String { createNote(OrbitL10n(.en)) }                                // WIKI_CREATE_NOTE
    public static func workspaceOffline(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.workspaceOffline) }
    public static var workspaceOffline: String { workspaceOffline(OrbitL10n(.en)) }                    // WIKI_WORKSPACE_OFFLINE
    /// The way to another wiki (docs/wiki-explicit-creation-design.md §3.4): the Wiki group's last row and the head
    /// picker's last item.
    public static func newWiki(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.newWiki) }
    public static var newWiki: String { newWiki(OrbitL10n(.en)) }                                      // WIKI_NEW
    /// On a repository in the Create wiki form that already has a wiki in use: one repository, one wiki.
    public static func hasAWiki(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.hasAWiki) }
    public static var hasAWiki: String { hasAWiki(OrbitL10n(.en)) }                                    // WIKI_HAS_A_WIKI
    /// The head of the Create wiki group of workspaces with no repository.
    public static func createNoRepository(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.createNoRepository) }
    public static var createNoRepository: String { createNoRepository(OrbitL10n(.en)) }
    /// Under a workspace with no repository: the wiki will describe its folder.
    public static func createFolderNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.createFolderNote) }
    public static var createFolderNote: String { createFolderNote(OrbitL10n(.en)) }

    // The card an agent files for a wiki (WIKI_CREATE, design §3.6).
    public static func cardRepository(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.createRepository) }
    public static var cardRepository: String { cardRepository(OrbitL10n(.en)) }                        // WIKI_CREATE_REPOSITORY
    public static func cardReadsFrom(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.createReadsFrom) }
    public static var cardReadsFrom: String { cardReadsFrom(OrbitL10n(.en)) }                          // WIKI_CREATE_READS_FROM
    public static func cardMaintenance(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.createMaintenance) }
    public static var cardMaintenance: String { cardMaintenance(OrbitL10n(.en)) }                      // WIKI_CREATE_MAINTENANCE
    public static func changeSettings(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.createChangeSettings) }
    public static var changeSettings: String { changeSettings(OrbitL10n(.en)) }                        // WIKI_CREATE_CHANGE_SETTINGS
    public static func notHere(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.createNotHere) }
    public static var notHere: String { notHere(OrbitL10n(.en)) }                                      // WIKI_CREATE_NOT_HERE
    /// The decline on a WIKI_CREATE card whose workspace has no repository. The reason goes to the agent in English.
    public static func notThisWorkspace(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.ownerRequestWikiNotThisWorkspace) }
    public static var notThisWorkspace: String { notThisWorkspace(OrbitL10n(.en)) }
    /// The maintenance a wiki made from the card starts with: the Create wiki form's defaults, on
    /// (`WIKI_CREATE_MAINTENANCE_TEXT`).
    public static func cardMaintenanceText(_ l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Wiki.createMaintenanceText, [
            "runs": .text(WikiModeCopy.runsADay(WikiMaintenanceSettings.default.dailyRunLimit, l10n: l10n)),
            "days": .number(WikiMaintenanceSettings.default.lookbackDays ?? 0),
        ])
    }
    public static var cardMaintenanceText: String { cardMaintenanceText(OrbitL10n(.en)) }
    /// A WIKI_CREATE card once it is DONE: the wiki it made, by name when the answer carries it.
    public static func created(_ name: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        name.map { l10n.t(OrbitL10n.Wiki.createdWiki, ["name": .text($0)]) } ?? l10n.t(OrbitL10n.Wiki.createdWikiUnnamed)
    }

    /// A done first step: where maintenance reads the repository from (`wikiStartReadsFrom`).
    public static func readsFrom(_ workspace: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        workspace.map { l10n.t(OrbitL10n.Wiki.startReadsFrom, ["workspace": .text($0)]) } ?? connected(l10n)
    }

    /// A done second step: `v1 confirmed Nov 2 · 34 documents` (`wikiStartConfirmed`).
    public static func confirmed(version: Int, day: String?, documents: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let docs = WikiCopy.documentCount(documents, l10n: l10n)
        if let day, !day.isEmpty {
            return l10n.t(OrbitL10n.Wiki.startConfirmedOn, ["version": .number(version), "day": .text(day), "docs": .text(docs)])
        }
        return l10n.t(OrbitL10n.Wiki.startConfirmed, ["version": .number(version), "docs": .text(docs)])
    }

    /// Under the workspace in the form that makes a wiki: what the wiki will be about, and how it gets there
    /// (`wikiCreateRepositoryNote`).
    public static func createRepositoryNote(_ repository: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.createRepositoryNote, ["repository": .text(repository)])
    }

    public static func draftQueued(_ l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Wiki.startDraftQueued, ["text": .text(WikiPlanCopy.queuedText(l10n))])
    }
    public static var draftQueued: String { draftQueued(OrbitL10n(.en)) }
    public static func draftingSoon(_ l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Wiki.startDraftingSoon, ["text": .text(WikiPlanCopy.writingSoon(l10n))])
    }
    public static var draftingSoon: String { draftingSoon(OrbitL10n(.en)) }
    public static func drafting(attempt: Int, of attempts: Int, started: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.startDraftingAttempt, ["attempt": .number(attempt), "max": .number(attempts), "ago": .text(started)])
    }
}

public enum WikiStartLogic {
    // MARK: whether it is drawn

    /// Whether the home has nothing to read: no document of the confirmed plan written, and no topic article
    /// listed in its place. The first document, or the first article, takes the card away (`wikiStartShown`).
    public static func shown(written: Int, topics: Int) -> Bool { written == 0 && topics == 0 }

    // MARK: what it says

    /// Amber waits on the owner, blue is the server at work, a tick is done, grey has not come yet (`WikiStartStepState`).
    public enum StepState: String, Sendable {
        case done, wait, run, todo
    }

    /// What a step's button does: the two forms on the spot, a draft on the spot, or the page that takes it on
    /// (`WikiStartActionTo`).
    public enum ActionTo: String, Sendable {
        case create, setUp, draft, plan, runners
    }

    public struct Action: Equatable, Sendable {
        public let label: String
        public let to: ActionTo
        public let primary: Bool
    }

    public struct Step: Equatable, Sendable, Identifiable {
        public let state: StepState
        public let title: String
        public let text: String
        public let note: String?
        /// Writing: how far, and the document being written now.
        public let progress: WikiPlanLogic.JobCard.Progress?
        public let action: Action?
        public var id: String { title }

        init(state: StepState, title: String, text: String, note: String? = nil,
             progress: WikiPlanLogic.JobCard.Progress? = nil, action: Action? = nil) {
            self.state = state
            self.title = title
            self.text = text
            self.note = note
            self.progress = progress
            self.action = action
        }
    }

    public struct Card: Equatable, Sendable {
        public let title: String
        public let lead: String
        public let steps: [Step]
    }

    /// What the card reads besides the plan (`WikiStartContext`).
    public struct Context: Sendable {
        public let now: Date
        /// Whether the space's maintenance is on.
        public let maintenance: Bool
        /// The workspace it reads the repository from, as `WikiModeLogic.workspaceLabel` names it; nil while that is
        /// not known.
        public let readsFrom: String?
        public let runnerOnline: Bool?
        /// The confirmed plan's documents, for the writing's count and the document being written.
        public let directory: WikiDocsDirectory?

        public init(now: Date, maintenance: Bool, readsFrom: String?, runnerOnline: Bool?, directory: WikiDocsDirectory?) {
            self.now = now
            self.maintenance = maintenance
            self.readsFrom = readsFrom
            self.runnerOnline = runnerOnline
            self.directory = directory
        }
    }

    private static func openPlan(primary: Bool, l10n: OrbitL10n) -> Action { Action(label: WikiPlanCopy.open(l10n), to: .plan, primary: primary) }
    private static func viewRunners(_ l10n: OrbitL10n) -> Action { Action(label: WikiPlanCopy.viewRunners(l10n), to: .runners, primary: true) }
    private static func confirmTodo(_ l10n: OrbitL10n) -> Step { Step(state: .todo, title: WikiStartCopy.confirm(l10n), text: WikiStartCopy.confirmTodo(l10n)) }
    private static func writeTodo(_ l10n: OrbitL10n) -> Step { Step(state: .todo, title: WikiStartCopy.write(l10n), text: WikiStartCopy.writeTodo(l10n)) }

    /// The second step before a version is confirmed: the draft, wherever it has got to.
    private static func confirmStep(_ state: WikiPlanState, _ context: Context, l10n: OrbitL10n) -> Step {
        let title = WikiStartCopy.confirm(l10n)
        let open = WikiPlanLogic.openJob(state)
        let look = WikiPlanLogic.look(state, runnerOnline: context.runnerOnline)
        func wait(_ text: String, _ action: Action, note: String? = nil) -> Step {
            Step(state: .wait, title: title, text: text, note: note, action: action)
        }
        if look == .held, let open { return wait(WikiPlanLogic.heldText(open, .runnerOffline, l10n: l10n), viewRunners(l10n)) }
        if look == .draftFailed, let failed = WikiPlanLogic.failedJob(state) {
            return wait(WikiPlanLogic.draftFailedText(failed, state: state, l10n: l10n), openPlan(primary: true, l10n: l10n))
        }
        if look == .draftReady, let draft = state.draft {
            return wait(WikiPlanLogic.draftReadyText(draft, l10n: l10n), openPlan(primary: true, l10n: l10n), note: WikiPlanLogic.draftCounts(draft, l10n: l10n))
        }
        if look == .queued { return Step(state: .run, title: title, text: WikiStartCopy.draftQueued(l10n), action: openPlan(primary: false, l10n: l10n)) }
        if look == .drafting, let open {
            let text = open.startedAt.map {
                WikiStartCopy.drafting(attempt: open.attempt ?? 1, of: open.attemptsMax ?? 3, started: WikiHealthLogic.ago($0, now: context.now, l10n: l10n), l10n: l10n)
            } ?? WikiStartCopy.draftingSoon(l10n)
            return Step(state: .run, title: title, text: text, note: WikiStartCopy.draftingNote(l10n), action: openPlan(primary: false, l10n: l10n))
        }
        return wait(WikiStartCopy.noPlan(l10n), Action(label: WikiPlanCopy.draft(l10n), to: .draft, primary: true), note: WikiPlanCopy.noteServer(l10n))
    }

    /// The third step, once a version is confirmed: its documents' writing, or that it stopped.
    private static func writeStep(_ state: WikiPlanState, _ context: Context, l10n: OrbitL10n) -> Step {
        let title = WikiStartCopy.write(l10n)
        let build = WikiPlanLogic.buildJob(state)
        if let build, WikiPlanLogic.held(build, runnerOnline: context.runnerOnline) != nil {
            return Step(state: .wait, title: title, text: WikiPlanLogic.heldText(build, .runnerOffline, l10n: l10n), action: viewRunners(l10n))
        }
        guard let card = WikiPlanLogic.jobCard(build ?? WikiPlanLogic.failedBuild(state), now: context.now, runnerOnline: context.runnerOnline,
                                               failed: nil, inForce: true, directory: context.directory, l10n: l10n) else {
            return Step(state: .wait, title: title, text: WikiStartCopy.notWritten(l10n), action: openPlan(primary: true, l10n: l10n))
        }
        let text = "\(card.title) · \(card.text)"
        if card.look == .failed { return Step(state: .wait, title: title, text: text, action: openPlan(primary: true, l10n: l10n)) }
        return Step(state: .run, title: title, text: text, progress: card.progress, action: openPlan(primary: false, l10n: l10n))
    }

    /// The card of a wiki with nothing to read (`wikiStartCard`). The first step waits while there is no workspace to
    /// read the repository through: a job held for one, or no job and maintenance not on. With a version confirmed the
    /// second step is done whatever the first says, so a workspace lost later reads as what it is.
    public static func card(_ state: WikiPlanState, context: Context, timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> Card {
        let held = WikiPlanLogic.held(WikiPlanLogic.openJob(state) ?? WikiPlanLogic.buildJob(state), runnerOnline: context.runnerOnline)
        let noPlan = WikiPlanLogic.look(state, runnerOnline: context.runnerOnline) == .noPlan
        let connect = (held != nil && held != .runnerOffline) || (noPlan && !context.maintenance)
        let first = connect
            ? Step(state: .wait, title: WikiStartCopy.connect(l10n), text: WikiStartCopy.connectText(l10n),
                   action: Action(label: WikiModeCopy.setUp(l10n), to: .setUp, primary: true))
            : Step(state: .done, title: WikiStartCopy.connect(l10n), text: WikiStartCopy.readsFrom(context.readsFrom, l10n: l10n))
        let second: Step
        if let confirmed = state.confirmed {
            second = Step(state: .done, title: WikiStartCopy.confirm(l10n),
                          text: WikiStartCopy.confirmed(version: confirmed.version,
                                                        day: WikiModeLogic.monthDay(confirmed.confirmedAt ?? "", timeZone: timeZone, l10n: l10n),
                                                        documents: confirmed.docs?.count ?? 0, l10n: l10n))
        } else {
            second = connect ? confirmTodo(l10n) : confirmStep(state, context, l10n: l10n)
        }
        let third = state.confirmed != nil && !connect ? writeStep(state, context, l10n: l10n) : writeTodo(l10n)
        return Card(title: WikiStartCopy.title(l10n), lead: WikiStartCopy.lead(l10n), steps: [first, second, third])
    }

    /// The card of an account with no wiki: the same three steps, the first of which makes one — or, with no
    /// workspace to make one from, says so and offers nothing to press (`wikiStartFirstCard`).
    public static func firstCard(workspaces: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> Card {
        let first = workspaces
            ? Step(state: .wait, title: WikiStartCopy.connectFirst(l10n), text: WikiStartCopy.connectFirstText(l10n),
                   action: Action(label: WikiStartCopy.createOpen(l10n), to: .create, primary: true))
            : Step(state: .wait, title: WikiStartCopy.connectFirst(l10n), text: WikiStartCopy.noRepository(l10n))
        return Card(title: WikiStartCopy.firstTitle(l10n), lead: WikiStartCopy.firstLead(l10n), steps: [first, confirmTodo(l10n), writeTodo(l10n)])
    }

    // MARK: the workspaces the two forms offer

    private static func captures(_ pattern: String, in text: String, options: NSRegularExpression.Options = []) -> [String]? {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: options),
              let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) else { return nil }
        return (0..<match.numberOfRanges).map { i in Range(match.range(at: i), in: text).map { String(text[$0]) } ?? "" }
    }

    /// A repository as a wiki space names it (`normalizeRepoUrl` on the server, design §2.1): no scheme, user, trailing
    /// `/` or `.git`, the scp form read as a path and the host in lower case, so every spelling of one remote is one
    /// repository. Nil when nothing is left (`wikiRepositoryName`).
    public static func repositoryName(_ raw: String?) -> String? {
        var url = (raw ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let scheme = "^[a-z][a-z0-9+.-]*://"
        if let scp = captures(#"^(?:[^@/\s]+@)?([^:/\s]+):(?!/)(\S+)$"#, in: url),
           captures(scheme, in: url, options: .caseInsensitive) == nil {
            url = "ssh://\(scp[1])/\(scp[2])"
        }
        if let remote = captures(scheme + "(?:[^@/]*@)?([^/]*)(.*)$", in: url, options: .caseInsensitive) {
            url = remote[1].lowercased() + remote[2]
        }
        while true {
            var trimmed = url
            while trimmed.hasSuffix("/") { trimmed.removeLast() }
            if trimmed.hasSuffix(".git") { trimmed.removeLast(4) }
            if trimmed == url { return url.isEmpty ? nil : url }
            url = trimmed
        }
    }

    /// What a wiki is called when it is made: its repository's last segment (`wikiRepositoryTitle`).
    public static func repositoryTitle(_ repository: String) -> String {
        repository.split(separator: "/").last.map(String.init) ?? repository
    }

    /// One workspace as the forms offer it (`WikiWorkspaceChoice`).
    public struct WorkspaceChoice: Equatable, Sendable, Identifiable {
        public let id: String
        public let label: String
        /// The workspace's own name, without its machine: what a wiki for one with no repository is called.
        public let name: String?
        /// Its repository (`repositoryName`), and the URL as the workspace records it.
        public let repository: String?
        public let repoUrl: String?
        /// False when its runner is known to be offline.
        public let online: Bool

        public init(id: String, label: String, name: String? = nil, repository: String?, repoUrl: String?, online: Bool) {
            self.id = id
            self.label = label
            self.name = name
            self.repository = repository
            self.repoUrl = repoUrl
            self.online = online
        }
    }

    /// Ids are compared in their storage spelling: a space's settings keep a workspace's id as it was stored, and the
    /// lists answer in the other spelling.
    private static func sameID(_ a: String?, _ b: String?) -> Bool {
        guard let a, let b else { return false }
        return PublicID.storageKey(a) == PublicID.storageKey(b)
    }

    private static func label(_ agent: Agent, runnerNames: [String: String]) -> String {
        WikiModeLogic.workspaceLabel(name: agent.name, runner: agent.runnerId.flatMap { runnerNames[$0] })
    }

    /// Every workspace as the two forms offer it: its name and runner, its repository, and whether that runner is
    /// offline (`useWikiWorkspaceChoices`). A runner no read has said anything of is not offline.
    public static func choices(_ agents: [Agent], runnerNames: [String: String], runnerOnline: [String: Bool]) -> [WorkspaceChoice] {
        agents.map { agent in
            WorkspaceChoice(id: agent.id, label: label(agent, runnerNames: runnerNames), name: agent.name,
                            repository: repositoryName(agent.repoUrl), repoUrl: agent.repoUrl,
                            online: runnerOnline.first { sameID($0.key, agent.runnerId) }?.value ?? true)
        }
    }

    /// A workspace by id, as the card names where maintenance reads from; nil while this client does not hold it.
    public static func workspaceLabel(_ id: String?, agents: [Agent], runnerNames: [String: String]) -> String? {
        agents.first { sameID($0.id, id) }.map { label($0, runnerNames: runnerNames) }
    }

    /// The choices in the order they are offered: every one a draft could start on first, then by name
    /// (`wikiWorkspaceChoicesInOrder`).
    public static func choicesInOrder(_ choices: [WorkspaceChoice]) -> [WorkspaceChoice] {
        choices.enumerated().sorted { a, b in
            if a.element.online != b.element.online { return a.element.online }
            let (x, y) = (a.element.label.lowercased(), b.element.label.lowercased())
            return x != y ? x < y : a.offset < b.offset
        }.map(\.element)
    }

    /// A row of a form's menu, which holds one line: the workspace, and `offline` when its runner is.
    public static func optionLabel(_ choice: WorkspaceChoice, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        choice.online ? choice.label : "\(choice.label) · \(WikiStartCopy.workspaceOffline(l10n))"
    }

    /// The workspaces a form's menu lists under one head: a repository in the form that makes a wiki, none in Set up.
    /// A repository that has a wiki in use already is greyed under `Has a wiki`, and its workspaces are not offered.
    public struct WorkspaceGroup: Equatable, Sendable, Identifiable {
        public let repository: String?
        public let choices: [WorkspaceChoice]
        public let hasWiki: Bool
        /// The Create wiki group of workspaces with no repository, headed `No repository`.
        public let noRepository: Bool
        /// Folder workspaces already in a wiki in use: listed, greyed, and not pickable.
        public let greyedIDs: Set<String>
        public var id: String { repository ?? (noRepository ? "no-repository" : "") }

        public init(repository: String?, choices: [WorkspaceChoice], hasWiki: Bool = false,
                    noRepository: Bool = false, greyedIDs: Set<String> = []) {
            self.repository = repository
            self.choices = choices
            self.hasWiki = hasWiki
            self.noRepository = noRepository
            self.greyedIDs = greyedIDs
        }
    }

    /// A workspace with no repository, as Create wiki lists it (`wikiFolderChoices`).
    public struct FolderChoice: Equatable, Sendable, Identifiable {
        public let choice: WorkspaceChoice
        public let hasWiki: Bool
        public var id: String { choice.id }

        public init(choice: WorkspaceChoice, hasWiki: Bool) {
            self.choice = choice
            self.hasWiki = hasWiki
        }
    }

    /// The repositories the form that makes a wiki groups its workspaces under, by name. A workspace with none is left
    /// out (`wikiRepositoryGroups`). `wikis` are the repositories of the wikis in use (`repoUrlNorm`, not Trash's): their
    /// groups are `hasWiki`, since a repository has one wiki (design §3.4) and the server refuses a second with 409
    /// WIKI_SPACE_EXISTS.
    public static func repositoryGroups(_ choices: [WorkspaceChoice], wikis: [String?] = []) -> [WorkspaceGroup] {
        var groups: [String: [WorkspaceChoice]] = [:]
        for choice in choicesInOrder(choices) {
            if let repository = choice.repository { groups[repository, default: []].append(choice) }
        }
        let made = Set(wikis.compactMap { $0 }.filter { !$0.isEmpty })
        return groups.sorted { $0.key < $1.key }.map {
            WorkspaceGroup(repository: $0.key, choices: $0.value, hasWiki: made.contains($0.key))
        }
    }

    /// The workspaces with no repository — a folder that is not a git repository, or one with no remote — each of
    /// which can have a wiki of its own. `inWiki` are the workspaces already in a wiki in use, greyed for the
    /// server's same refusal (`wikiFolderChoices`). Ids are compared in both spellings.
    public static func folderChoices(_ choices: [WorkspaceChoice], inWiki: [String] = []) -> [FolderChoice] {
        choicesInOrder(choices)
            .filter { $0.repository == nil }
            .map { choice in
                FolderChoice(choice: choice, hasWiki: inWiki.contains { sameID($0, choice.id) })
            }
    }

    /// The workspaces the form that makes a wiki lets one pick: those of the repositories with no wiki yet
    /// (`wikiCreateOffered`).
    public static func createOffered(_ groups: [WorkspaceGroup]) -> [WorkspaceChoice] {
        groups.filter { !$0.hasWiki }.flatMap(\.choices)
    }

    /// What Create wiki lets one pick: the repositories with no wiki, then the folder workspaces that are not
    /// already in a wiki in use.
    public static func createOffered(_ groups: [WorkspaceGroup], folders: [FolderChoice]) -> [WorkspaceChoice] {
        createOffered(groups) + folders.filter { !$0.hasWiki }.map(\.choice)
    }

    /// The Create wiki menu: the repository groups, then the folder workspaces under `No repository` when there
    /// are any.
    public static func createMenuGroups(_ groups: [WorkspaceGroup], folders: [FolderChoice]) -> [WorkspaceGroup] {
        guard !folders.isEmpty else { return groups }
        return groups + [WorkspaceGroup(repository: nil, choices: folders.map(\.choice), noRepository: true,
                                        greyedIDs: Set(folders.filter(\.hasWiki).map(\.choice.id)))]
    }

    /// The workspace a form opens on: the one maintenance already reads from; else the one the reader came from, when
    /// its runner is not offline; else the first offered whose runner is not; else the first, since a draft that waits
    /// for its runner says so on the card (`wikiWorkspaceDefault`).
    public static func workspaceDefault(_ choices: [WorkspaceChoice], current: String?, from: String?) -> String? {
        if let current { return current }
        let offered = choicesInOrder(choices)
        return offered.first { $0.id == from && $0.online }?.id ?? offered.first(where: \.online)?.id ?? offered.first?.id
    }

    /// What Set up maintenance offers (`WikiSetUpDialog`): this wiki's workspaces, always with the one it reads from
    /// now — the workspaces of another repository could only read the wrong code. A wiki with no workspace in it yet
    /// offers them all.
    public static func setUpOffered(_ choices: [WorkspaceChoice], members: WikiSpaceWorkspaces?, current: String?) -> [WorkspaceChoice] {
        let inWiki = (members?.workspaces ?? []).filter(\.inWiki)
        if inWiki.isEmpty { return choicesInOrder(choices) }
        return choicesInOrder(choices.filter { choice in
            sameID(choice.id, current) || inWiki.contains { sameID($0.id, choice.id) }
        })
    }

    /// `workspaceDefault` over what a form offers, `current` and `from` spelled as its choices spell them.
    public static func opensOn(_ offered: [WorkspaceChoice], current: String?, from: String?) -> String? {
        workspaceDefault(offered, current: offered.first { sameID($0.id, current) }?.id ?? current,
                         from: offered.first { sameID($0.id, from) }?.id)
    }

    /// The line under the workspace in the form that makes a wiki: what it will describe, for the workspace picked.
    public static func createWorkspaceNote(_ choice: WorkspaceChoice?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let repository = choice?.repository { return WikiStartCopy.createRepositoryNote(repository, l10n: l10n) }
        if choice != nil { return WikiStartCopy.createFolderNote(l10n) }
        return WikiModeCopy.repoFromNote(l10n)
    }

    /// What Create wiki sends for the workspace picked: named for its repository, or for the workspace itself when
    /// it has none, with maintenance on from the start. `repoUrl` is left out when there is no repository.
    public static func createRequest(_ choice: WorkspaceChoice, maintenance: WikiMaintenanceUpdate) -> WikiSpaceCreate? {
        if let repository = choice.repository, let repoUrl = choice.repoUrl {
            return WikiSpaceCreate(title: repositoryTitle(repository), repoUrl: repoUrl, maintenance: maintenance)
        }
        guard choice.repository == nil else { return nil }
        let title = (choice.name?.isEmpty == false ? choice.name : nil) ?? choice.label
        return WikiSpaceCreate(title: title, repoUrl: nil, maintenance: maintenance)
    }

    // MARK: the card an agent files for a wiki (WIKI_CREATE, design §3.6)

    /// What a WIKI_CREATE card says it will make: the repository, the workspace it reads it from, and the maintenance
    /// (`WikiCreateCardFacts`).
    public struct CardFacts: Equatable, Sendable {
        public let repository: String?
        /// The filing session's workspace as the forms name it; nil when it is not among the workspaces read.
        public let readsFrom: String?
        public let offline: Bool
        public let maintenance: String

        public init(repository: String?, readsFrom: String?, offline: Bool, maintenance: String) {
            self.repository = repository
            self.readsFrom = readsFrom
            self.offline = offline
            self.maintenance = maintenance
        }
    }

    /// The card's facts, read against the workspaces the forms offer (`wikiCreateCardFacts`). Ids are compared in both
    /// spellings, since the request and the workspace list may answer in different ones.
    public static func cardFacts(repoUrlNorm: String?, workspaceId: String?, choices: [WorkspaceChoice], l10n: OrbitL10n = OrbitL10n(.en)) -> CardFacts {
        let workspace = workspaceId.flatMap { id in choices.first { $0.id == id } ?? choices.first { sameID($0.id, id) } }
        return CardFacts(repository: repoUrlNorm, readsFrom: workspace?.label, offline: workspace.map { !$0.online } ?? false,
                         maintenance: WikiStartCopy.cardMaintenanceText(l10n))
    }

    /// The workspace a WIKI_CREATE card's Change settings… opens the form on: the filing workspace when the form offers
    /// it, spelled as its choices spell it.
    public static func asked(_ offered: [WorkspaceChoice], workspaceId: String?) -> String? {
        offered.first { sameID($0.id, workspaceId) }?.id
    }
}

/// One row of the Wiki's first-start page: its title, the setup card, and — while Trash holds a
/// wiki — the way into Trash. The page's List draws one row per case through one ForEach.
public enum WikiFirstStartListRow: Equatable, Sendable, Identifiable {
    case title
    case start
    case trash

    public var id: String {
        switch self {
        case .title: "title"
        case .start: "start"
        case .trash: "trash"
        }
    }
}

public enum WikiFirstStartListLogic {
    public static func rows(trashed: Int) -> [WikiFirstStartListRow] {
        trashed > 0 ? [.title, .start, .trash] : [.title, .start]
    }
}

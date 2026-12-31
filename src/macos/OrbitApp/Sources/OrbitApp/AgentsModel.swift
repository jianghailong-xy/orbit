import Foundation
import Observation
import OrbitKit

/// Drives the Agents section: its Workspace list plus edit/delete. Both macOS and iOS follow the
/// web's flat workspace order and show Runner as row metadata.
/// Owned by `AppModel` so the list and the edit form share it. Runner names are best-effort.
@MainActor
@Observable
final class AgentsModel {
    private(set) var items: [Agent] = []
    private(set) var runnerNames: [String: String] = [:]
    /// Runner ids in the order `GET /runners` returns them, for the macOS sidebar's groups.
    /// Empty until that fetch lands, which leaves Runner order first-seen.
    private(set) var runnerOrder: [String] = []
    /// runnerId → is-online, for iOS Workspace folder badges.
    /// Populated from the same best-effort `runners()` fetch that feeds `runnerNames`.
    private(set) var runnerOnline: [String: Bool] = [:]
    /// runnerId → runtime model catalog, reported by that runner.
    private(set) var runnerModelCatalog: [String: RunnerModelCatalog] = [:]
    /// runnerId → runtime → the effective default reported by the latest heartbeat.
    private(set) var runnerRuntimeDefaultModels: [String: [String: String]] = [:]
    /// The rows `GET /runners` last answered, whole: what a machine's new session page reads about it
    /// (what it can be asked, where a new folder goes, which engines are signed in).
    private(set) var runnerRows: [Runner] = []
    /// The online machines no workspace is on yet, each a Set up row after the workspaces (board rule
    /// 9). Empty until the workspace list has answered: every machine would read as bare until it lands.
    private(set) var machinesToSetUp: [MachineToSetUp] = []
    /// Every machine of the account, for the Workspaces group's + (docs/mocks/new-workspace-form/02-apple-entry).
    private(set) var newWorkspaceMachines: [NewWorkspaceMachine] = []
    /// The first runner online: where an account with no workspace lands, and where New session goes.
    private(set) var firstOnlineMachine: String?
    /// A workspace list from the server is in hand, not one a launch snapshot left.
    private var workspacesAnswered = false
    /// `load()` and the iOS availability cadence may meet at an await boundary. Keep their identical
    /// Runner reads single-flight so an older response cannot overwrite a newer one.
    private var runnerSnapshotRefreshInFlight = false
    /// Control-plane–configured providers (custom slugs borrowing a built-in runtime), merged into
    /// the agent editor's Runtime picker and composer model picker alongside claude/codex. Loaded
    /// with the agent list; left empty by an older server without the endpoint.
    private(set) var configuredProviders: [ConfiguredProvider] = []
    /// Distinguishes an authoritative empty provider list from a request that has not succeeded.
    /// Unknown slugs must not be irreversibly treated as removed before this becomes true.
    private(set) var configuredProvidersLoaded = false
    /// The user's account pools (GET /providers/pools), loaded with the providers. Kept out of
    /// `configuredProviders`, whose other readers (the workspace rows, a task's provider menu) list
    /// keys: a new-session draft is what offers pools, and the draft seed resolves a workspace that
    /// runs on one through them.
    private(set) var providerPools: [ProviderPool] = []
    /// How the pool reads have gone: the Machines & models page waits for an answer before it says what an
    /// engine can run on.
    private(set) var poolsState = ListLoadState()
    /// The account's own keys (GET /providers/mine), disabled ones included: the Machines & models page's API
    /// keys, and what each engine can run on. Read when that page asks, unlike the catalogue above.
    private(set) var ownKeys: [ConfiguredProvider] = []
    private(set) var ownKeysState = ListLoadState()
    /// Every provider with its models' SubAgent tiers (GET /providers/subagent-tiers): the Model routing
    /// page's models and an Agent's SubAgents provider list. Nil until read.
    private(set) var subagentTiers: SubagentTiersResponse?
    private(set) var subagentTiersFailed = false
    /// The shared Codex pools this account is in (GET /providers/shared-pools), read into their own
    /// model. A new-session draft offers them beside the account pools (`allPools`), and the
    /// Machines & models page lists them on their own — which is why the two are kept apart here.
    private(set) var sharedPools: [SharedPool] = []
    /// Every pool a new-session draft may offer, in web's order: the shared ones drawn as account
    /// pools whose members are their keys (`SharedPools.asProviderPool`), then this account's own.
    var allPools: [ProviderPool] { SharedPools.asProviderPools(sharedPools) + providerPools }
    /// The account's own providers as its key list reads them (GET /providers/mine), with the ids and
    /// endpoints the catalogue above leaves out: what tells a DeepSeek key, and what its balance is
    /// asked by. Read for Machines & models' API keys (`loadDeepSeekBalances`).
    private(set) var personalProviders: [ConfiguredProvider] = []
    /// Each DeepSeek key's account balance by provider id, as the server last answered — or why it
    /// didn't. Absent until asked, which a page reads as loading.
    private(set) var deepSeekBalances: [String: ProviderBalanceReading] = [:]
    /// How the workspace-list fetches have gone: tells a failed fetch from an empty list, and holds
    /// the launch landing open until one succeeds (`LoadFailureLogic`).
    private(set) var loadState = ListLoadState()
    var loading: Bool { loadState.loading }
    var errorText: String?

    // The selected agent's sessions for the current Open/Completed/Trash view. Of a list read as pages
    // (`listings`), the rows those pages hold, its folder pages' too: what is loaded, not what is drawn.
    private(set) var agentSessions: [Session] = []
    /// The same scope across every Workspace, for project wording and coordinator placement (and a
    /// project's sessions page, on every shell).
    private(set) var allSessions: [Session] = [] {
        didSet {
            if skipProjectFilterOnNextAllSessionsWrite {
                skipProjectFilterOnNextAllSessionsWrite = false
                return
            }
            refreshProjectSessions()
        }
    }
    /// Set by `applyOpenRow` when neither the old nor new row carries `projectMembership`, so
    /// `allSessions.didSet` skips an O(N) project-row filter and equality scan.
    @ObservationIgnored private var skipProjectFilterOnNextAllSessionsWrite = false
    /// Coalescing task for bursty event-driven `applyOpenRow` updates (~150 ms) so several running
    /// sessions do not regroup the entire sidebar and diff `NSOutlineView` on every event.
    @ObservationIgnored private var openRowFlushTask: Task<Void, Never>?
    /// Project-affiliated rows from `allSessions` only, so workspace lists that need cross-workspace
    /// project coordinators / member summaries do not invalidate when an unrelated non-project
    /// session updates in another workspace.
    /// In Open, also the coordinators `openPlaced` brings.
    private(set) var allProjectSessions: [Session] = []
    /// Open's coordinators that the account's Open list does not hold, because they are Completed:
    /// where one runs still decides whether its project is a row in this workspace or its Open
    /// members are rows of their own, as the web's Open list reads it (`useSessionProjectData`).
    /// Without it a member of a project whose coordinator was completed in another workspace
    /// became a project row saying "No coordinator".
    @ObservationIgnored private var openPlaced: [Session] = []
    /// The projects `openPlaced` was last read for, so an unchanged list does not read again.
    @ObservationIgnored private var openPlacedKey: String?
    private(set) var sessionsLoading = false
    /// What is loaded of each Completed / All list (`GET /sessions/listing`), the workspace's own and
    /// each folder page's, all of one workspace and view: switching either starts over.
    struct SessionListing: Equatable {
        /// The pages read so far, first to last. None when the first read failed.
        var pages: [SessionListingPage] = []
        /// Where the pages' projects are coordinated from, and what waits in them; the last answer
        /// when a later read fails.
        var placements: [ProjectPlacement] = []
        var loadingMore = false
        var next: String? { pages.last?.next }
    }
    private(set) var listings: [SessionListScope: SessionListing] = [:]
    /// How many rows a flat Completed / Trash / All read of this pane (Trash, or by tag) asks for: a
    /// page (`SessionListPage.size`, as the web's list), grown a page at a time as the list is scrolled to its end.
    private(set) var sessionLimit = SessionListPage.size
    /// The last flat Completed / Trash / All read answered a full page, so there is probably more behind it.
    private(set) var hasMoreSessions = false
    private(set) var loadingMoreSessions = false
    /// The pane's Completed / Trash / All reads, one on the wire per list: a poll, a row action's
    /// refresh and the page's own first read that fall together share it, and a read the client gave
    /// up waiting for is not sent again at once (`SingleFlightRead`).
    struct SessionListReadKey: Hashable {
        let view: SessionView
        let workspaceID: String
        let limit: Int?
        var whose = WorkScope.mine
    }
    let sessionListReads = SingleFlightRead<SessionListReadKey, [Session]>()
    /// The same for the pages of `listings`, one on the wire per page.
    private struct ListingPageKey: Hashable {
        let scope: SessionListScope
        let after: String?
    }
    private let listingPageReads = SingleFlightRead<ListingPageKey, SessionListingPage>()
    /// The project-placement reads that go with them, one on the wire per list of projects.
    private let placementReads = SingleFlightRead<String, [ProjectPlacement]>()
    /// The coordinators and waiting members the last placement read brought for the list on screen,
    /// kept when a later one fails.
    private var placedSessions: [Session] = []
    /// The list `loadSessions` last ran for, so a row action can silently refresh the same list
    /// without the view having to thread the agent id / tab back in.
    private var lastSessionQuery: SessionListScope?
    /// Sessions being moved to Trash from this device (`AppModel.deleteSession`), kept out of this
    /// pane's own Completed / Trash reads until the move has settled: a read already on the wire when
    /// Delete was pressed — this pane's poll, or the re-read a delete just before it started — would
    /// otherwise put the row back for a beat. The Open rows come down from the app's snapshot, which
    /// keeps them out itself.
    private var trashing: Set<String> = []
    /// The app's latest Open snapshot (`applyOpenSnapshot`), kept whichever list is on screen: an
    /// agent's Open list is that snapshot narrowed to the agent, so a first load of one can start
    /// from its rows instead of a blank "Loading…".
    private var openSnapshot: [Session]?
    /// The app's Open-list refresh (`AppModel.loadSessions`), answering the list it adopted — nil
    /// when that fetch failed. An Open list loads through it, so the app fetches that list once.
    @ObservationIgnored var refreshOpen: (@MainActor () async -> [Session]?)?
    /// Told when the server has answered the workspace list: the share picker's snapshot names them.
    @ObservationIgnored var onWorkspacesLoaded: (@MainActor () -> Void)?

    private let api: APIClient

    init(baseURL: URL, tokenStore: TokenStore) {
        api = APIClient(baseURL: baseURL, tokenStore: tokenStore)
    }

    /// The store over a transport handed in (the observation tests): the app builds `api` above.
    init(api: APIClient) {
        self.api = api
    }

    var orderedItems: [Agent] { AgentListLogic.ordered(items, runnerOrder: runnerOrder) }
    /// What the workspace list shows where its rows would be: a failed fetch is never "no workspaces".
    var listPresentation: ListLoadPresentation {
        LoadFailureLogic.presentation(loadState, isEmpty: items.isEmpty)
    }

    /// Display name for a group header (runner display-name, else id, else "Shared" for host).
    func runnerLabel(_ runnerId: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let id = runnerId else { return l10n.t(OrbitL10n.Sessions.listShared) }
        return runnerNames[id] ?? id
    }

    /// The machine a session runs on, by the name its page gives it: the runner its claim is bound
    /// for, else its workspace's — what a session held for the Claude region says Anthropic is
    /// unavailable on. Nil before the runners have been read.
    func machineName(for session: Session) -> String? {
        let workspace = session.agent?.id ?? session.agentId
        guard let runnerID = session.assignedRunnerId ?? items.first(where: { $0.id == workspace })?.runnerId,
              let runner = runnerRows.first(where: { $0.id == runnerID }) else { return nil }
        return RunnerPageFormat.displayName(runner)
    }

    /// Whether a runner is authoritatively known to be offline. A missing runner relation and a
    /// runner whose directory row has not loaded yet are both "unknown", not offline — otherwise
    /// Workspace folders flash a false disconnect badge while the best-effort runners fetch lands.
    func runnerIsOffline(_ runnerId: String?) -> Bool {
        WorkspaceRunnerAvailabilityLogic.isOffline(runnerID: runnerId,
                                                    onlineByRunnerID: runnerOnline)
    }

    func modelCatalog(for runnerId: String?) -> RunnerModelCatalog? {
        guard let id = runnerId else { return nil }
        return runnerModelCatalog[id]
    }

    /// The default used to seed a new-session draft: what the workspace last ran on, engine and
    /// provider. A key keeps its own model space/default on every engine that runs it; an engine's own
    /// sign-in uses the owning runner's Runtime heartbeat snapshot.
    func effectiveDefaultModel(for agent: Agent) -> String {
        let configured = configuredProviders + ProviderPools.asProviders(allPools)
        return effectiveDefaultModel(engine: agent.defaultEngine(configured: configured),
                                     provider: agent.defaultProvider, runnerId: agent.recommendedRunnerID)
    }

    /// The same resolver for an in-progress Agent edit, whose engine may differ from the saved
    /// Agent's. This keeps model-dependent controls (notably Auto permission mode) aligned with the
    /// model that new Sessions will actually inherit.
    func effectiveDefaultModel(engine: String, provider: String, runnerId: String?) -> String {
        let catalog = modelCatalog(for: runnerId)
        return AgentDefaults.defaultModel(
            engine: engine, provider: provider, catalog: catalog,
            configured: configuredProviders + ProviderPools.asProviders(allPools),
            runtimeDefaults: runnerId.flatMap { runnerRuntimeDefaultModels[$0] })
    }

    func agent(_ id: String) -> Agent? { items.first { $0.id == id } }

    func runnerRow(_ id: String) -> Runner? { runnerRows.first { $0.id == id } }
    /// The first workspace on a machine, in the rail's order: where a page for the machine goes once it
    /// has one.
    func firstWorkspace(onRunner id: String) -> Agent? { orderedItems.first { $0.attachedRunnerIDs.contains(id) } }

    // MARK: a DeepSeek key's account balance

    /// The account's own keys read again, and the balance of each DeepSeek key among them: the server's
    /// last read of it, which the providers holding one key share. Read side by side, so a key whose
    /// read is slow holds up no other key's.
    func loadDeepSeekBalances() async {
        guard let mine = try? await api.personalProviders() else { return }
        assignIfChanged(\.personalProviders, mine)
        let ids = mine.filter(DeepSeekBalance.applies(to:)).compactMap(\.providerID)
        await withTaskGroup(of: Void.self) { group in
            for id in ids { group.addTask { await self.readBalance(id, refresh: false) } }
        }
    }

    /// One key's balance asked of DeepSeek again (the server lets that through once per 10 s for a key),
    /// and read again for the other providers holding the same key, which share it.
    func refreshDeepSeekBalance(_ id: String) async {
        await readBalance(id, refresh: true)
        guard case .answered(let answer)? = deepSeekBalances[id] else { return }
        for sibling in answer.sharedWith ?? [] { await readBalance(sibling.id, refresh: false) }
    }

    private func readBalance(_ id: String, refresh: Bool) async {
        let reading: ProviderBalanceReading
        do {
            reading = .answered(try await api.providerBalance(id, refresh: refresh))
        } catch {
            reading = .unreachable(APIClient.failureReason(error))
        }
        if deepSeekBalances[id] != reading { deepSeekBalances[id] = reading }
    }

    // MARK: editing one of the account's own keys

    /// Save an edit of one of the account's own keys, then read the keys again so its page and the
    /// pickers say it. Why it didn't save (the server's sentence), or nil.
    func updateKey(_ id: String, _ edit: ProviderKeyEdit) async -> String? {
        do {
            try await api.updatePersonalProvider(id, edit)
        } catch {
            return APIClient.failureReason(error)
        }
        await reloadKeys()
        // A new key or endpoint may be another DeepSeek account's: its balance is asked for again.
        let key = PublicID.storageKey(id)
        if edit.apiKey != nil || edit.baseUrl != nil,
           let row = personalProviders.first(where: { $0.providerID.map(PublicID.storageKey) == key }),
           DeepSeekBalance.applies(to: row) {
            await readBalance(id, refresh: true)
        }
        return nil
    }

    /// What the edit form of one of the account's own keys asks (`ProviderKeyEditSheet`): its edit saved here,
    /// its two connection tests, and Fix with an agent's New Session, which is the app's (`fix`).
    func keyEditActions(_ id: String, fix: @escaping (KeyFixHandoff) -> Void) -> ProviderKeyEditActions {
        let api = api
        return ProviderKeyEditActions(
            save: { await self.updateKey(id, $0) },
            test: { request in await Self.testAnswer { try await api.testProvider(request) } },
            testStored: { await Self.testAnswer { try await api.testPersonalProvider(id) } },
            fix: fix)
    }

    /// A connection test that could not be asked reads as one that failed, in the client's words.
    private static func testAnswer(_ ask: () async throws -> ProviderTestAnswer) async -> ProviderTestAnswer {
        do { return try await ask() } catch { return ProviderTestAnswer(ok: false, message: APIClient.failureReason(error)) }
    }

    /// Delete one of the account's own keys: it is gone from the lists. Why it didn't, or nil.
    func deleteKey(_ id: String) async -> String? {
        do {
            try await api.deletePersonalProvider(id)
        } catch {
            return APIClient.failureReason(error)
        }
        await reloadKeys()
        return nil
    }

    private func reloadKeys() async {
        if let mine = try? await api.personalProviders() {
            assignIfChanged(\.personalProviders, mine)
            assignIfChanged(\.ownKeys, mine)
        }
        if let providers = try? await api.providers() { assignIfChanged(\.configuredProviders, providers) }
    }

    // MARK: a Cursor key's last check (P2 follow-up)

    /// Check Again on one of the account's own Cursor keys: one of its runners asks Cursor with the key,
    /// and the answer is kept on it when it can be — then the keys are read again, so the row and the page
    /// say it. The server's own sentence when this check came to nothing kept (no runner could ask), nil
    /// otherwise.
    func recheckCursorKey(_ id: String) async -> String? {
        do {
            let answer = try await api.recheckCursorKey(id)
            if let mine = try? await api.personalProviders() {
                assignIfChanged(\.personalProviders, mine)
                assignIfChanged(\.ownKeys, mine)
            }
            return answer.recorded ? nil : answer.message
        } catch {
            return APIClient.failureReason(error)
        }
    }

    // MARK: a Codex pool of one's own — its ChatGPT account (migration 0323)

    /// The pools read again: an account went in or out, or a pool went.
    func reloadPools() async {
        assignIfChanged(\.poolsState, poolsState.startingRead())
        do {
            assignIfChanged(\.providerPools, try await api.providerPools())
            assignIfChanged(\.poolsState, poolsState.afterSuccess())
        } catch {
            assignIfChanged(\.poolsState, poolsState.afterFailure())
        }
    }

    /// Best-effort like the pools: a failed read keeps the last good list.
    func loadOwnKeys() async {
        assignIfChanged(\.ownKeysState, ownKeysState.startingRead())
        do {
            assignIfChanged(\.ownKeys, try await api.personalProviders())
            assignIfChanged(\.ownKeysState, ownKeysState.afterSuccess())
        } catch {
            assignIfChanged(\.ownKeysState, ownKeysState.afterFailure())
        }
    }

    func loadSubagentTiers() async {
        do {
            subagentTiers = try await api.subagentTiers()
            subagentTiersFailed = false
        } catch {
            subagentTiersFailed = true
        }
    }

    /// How each model's SubAgent runs went in a period (GET /tasks/model-routing/report/subagents): the Model routing
    /// page's runs beside each model's tier. Read by the page itself, each time its period changes.
    /// `agentID` narrows the runs to one workspace's (the Mac's Agent filter); nil reads every workspace's.
    func subagentRoutingReport(_ period: ModelRoutingPeriod, agentID: String? = nil) async throws -> SubagentRoutingReport {
        try await api.subagentRoutingReport(since: period.since(now: Date()), agentId: agentID)
    }

    #if os(macOS)
    /// The task runs' report for the same period and workspace, which the Mac's Model routing page reads its count of
    /// runs sent to a subscription behind pace from.
    func taskRoutingReport(_ period: ModelRoutingPeriod, agentID: String? = nil) async throws -> TaskRoutingReport {
        try await api.taskRoutingReport(since: period.since(now: Date()), agentId: agentID)
    }
    #endif

    /// What a workspace's sessions no longer ask about (its "always allow" answers); nil when it can't be read.
    func permissionRules(_ id: String) async -> [WorkspacePermissionRule]? {
        try? await api.workspacePermissionRules(id)
    }

    /// Revoke one always-allowed answer. Answers why it failed, or nil.
    func removePermissionRule(_ id: String, ruleID: String) async -> String? {
        do {
            try await api.removeWorkspacePermissionRule(id, ruleID: ruleID)
            return nil
        } catch {
            return APIClient.failureReason(error)
        }
    }

    /// Set or clear (nil) the owner's tier for one model (of their own key, or of a built-in engine's catalogue),
    /// then read the table again. Answers why it failed, or nil.
    func setModelTier(path: String, model: String, tier: String?) async -> String? {
        do {
            try await api.setModelTier(path: path, model: model, tier: tier)
        } catch {
            return SubagentSettings.tierSaveFailed + ": " + APIClient.failureReason(error)
        }
        await loadSubagentTiers()
        return nil
    }

    func pausePoolMember(_ pool: ProviderPool, member: PoolMember, durationMinutes: Int?) async -> String? {
        do {
            try await api.pausePoolMember(poolID: pool.id, memberID: member.id, durationMinutes: durationMinutes)
            await reloadPools()
            return nil
        } catch {
            return APIClient.failureReason(error)
        }
    }

    /// "Sign in with ChatGPT": the page to open and the one-time code, from the server's device sign-in.
    func startCodexLogin(_ pool: ProviderPool) async throws -> CodexLoginAttempt {
        try await api.startCodexLogin(poolID: pool.id)
    }

    func pollCodexLogin(_ pool: ProviderPool) async throws -> CodexLoginPoll {
        try await api.pollCodexLogin(poolID: pool.id)
    }

    /// Best-effort: a sign-in nobody finishes also runs out on the server by itself.
    func cancelCodexLogin(_ pool: ProviderPool) async {
        _ = try? await api.cancelCodexLogin(poolID: pool.id)
    }

    /// Sign one of the pool's accounts out: the server deletes the sign-in it held, and the pool's other
    /// accounts stay. Why it didn't, or nil.
    func signOutCodexLogin(_ pool: ProviderPool, _ login: CodexLogin) async -> String? {
        do {
            try await api.signOutCodexLogin(poolID: pool.id, fingerprint: login.fingerprint)
            await reloadPools()
            return nil
        } catch {
            return APIClient.failureReason(error)
        }
    }

    /// Delete one of the account's own pools: it is gone from the list. Why it didn't, or nil.
    func deletePool(_ pool: ProviderPool) async -> String? {
        do {
            try await api.deleteProviderPool(pool.id)
            let key = PublicID.storageKey(pool.id)
            providerPools.removeAll { PublicID.storageKey($0.id) == key }
            return nil
        } catch {
            return APIClient.failureReason(error)
        }
    }

    func load() async {
        assignIfChanged(\.loadState, loadState.startingRead())
        do {
            assignIfChanged(\.items, try await api.agents())
            workspacesAnswered = true
            onWorkspacesLoaded?()
            await refreshRunnerSnapshot()
            // Also when a refresh already on the wire took that call: the workspaces just changed.
            updateMachinesToSetUp()
            // Best-effort too: a transient failure keeps the last good list rather than blanking
            // the pickers (mirrors the runners fetch above).
            if let providers = try? await api.providers() {
                assignIfChanged(\.configuredProviders, providers)
                assignIfChanged(\.configuredProvidersLoaded, true)
            }
            await reloadPools()
            if let shared = try? await api.sharedPools() { assignIfChanged(\.sharedPools, shared) }
            assignIfChanged(\.loadState, loadState.afterSuccess())
        } catch {
            assignIfChanged(\.errorText, friendly(error))
            assignIfChanged(\.loadState, loadState.afterFailure())
        }
    }

    /// Take what a cold launch restores (`AppModel.adoptLaunchSnapshot`): the workspace list and its
    /// runner labels as the previous run had them, with the list pointed at the Open sessions of the
    /// workspace the launch lands on — the app's Open snapshot then fills its rows before the first
    /// frame. `loadState` is left alone: none of this is an answer from the server, and `load()`
    /// replaces it all. It arrives as the snapshot's fill-in, which is empty of workspaces once this
    /// model's own fetch has answered (`LaunchSnapshot.fillIn`) — so this is never the older list.
    func adoptLaunchSnapshot(_ workspaces: LaunchSnapshotFillIn.Workspaces, showing agentID: String?) {
        items = workspaces.items
        runnerNames = workspaces.runnerNames
        runnerOrder = workspaces.runnerOrder
        if let agentID {
            cancelPendingOpenRowFlush()
            lastSessionQuery = SessionListScope(agentID: agentID, view: .open)
        }
    }

    /// Refresh only the Runner directory fields consumed by navigation and runtime defaults. This
    /// is intentionally separate from `load()`: iOS can keep online/offline current without
    /// repeatedly fetching the full Workspace and provider libraries. Failure preserves the last
    /// authoritative snapshot, so a transient network gap never manufactures an offline state.
    func refreshRunnerSnapshot() async {
        guard !runnerSnapshotRefreshInFlight else { return }
        runnerSnapshotRefreshInFlight = true
        defer { runnerSnapshotRefreshInFlight = false }
        guard let runners = try? await api.runners() else { return }
        adoptRunnerSnapshot(runners)
    }

    /// The workspaces and their machines — what the sidebar draws — read again, without the provider
    /// and pool libraries `load()` brings with them: what a reconnect reconciles once the library has
    /// loaded (docs/list-freshness-design.md §4 R4). A failed read keeps what is shown.
    func reloadWorkspaces() async {
        try? await readWorkspaces()
    }

    private func readWorkspaces() async throws {
        let read = try await api.agents()
        if read != items { items = read }
        workspacesAnswered = true
        await refreshRunnerSnapshot()
        updateMachinesToSetUp()
    }

    /// Take a `/runners` read made elsewhere — a runners page's own (`RunnersModel.onRead`) — as this
    /// snapshot, so the page and the app's tick do not each read the same list.
    func adoptRunnerSnapshot(_ runners: [Runner]) {
        let order = runners.map(\.id)
        let names = Dictionary(runners.map { ($0.id, RunnerPageFormat.displayName($0)) },
                               uniquingKeysWith: { a, _ in a })
        let online = Dictionary(runners.compactMap { runner in
            WorkspaceRunnerAvailabilityLogic.onlineValue(
                explicit: runner.online, status: runner.status).map { (runner.id, $0) }
        }, uniquingKeysWith: { a, _ in a })
        let catalogs = Dictionary(
            runners.compactMap { r in r.modelCatalog.map { (r.id, $0) } },
            uniquingKeysWith: { a, _ in a })
        let runtimeDefaults = Dictionary(
            runners.compactMap { r in r.runtimeDefaultModels.map { (r.id, $0) } },
            uniquingKeysWith: { a, _ in a })
        // Observation invalidates on assignment even when values compare equal. Most 15s refreshes
        // are unchanged, so only write the fields that moved and leave the visible navigation calm.
        if order != runnerOrder { runnerOrder = order }
        if names != runnerNames { runnerNames = names }
        if online != runnerOnline { runnerOnline = online }
        if catalogs != runnerModelCatalog { runnerModelCatalog = catalogs }
        if runtimeDefaults != runnerRuntimeDefaultModels {
            runnerRuntimeDefaultModels = runtimeDefaults
        }
        if runners != runnerRows { runnerRows = runners }
        updateMachinesToSetUp()
    }

    private var managedStatus: ManagedRunnerStatus?

    func adoptManagedStatus(_ status: ManagedRunnerStatus?) {
        managedStatus = status
        updateMachinesToSetUp()
    }

    private func updateMachinesToSetUp() {
        guard workspacesAnswered else { return }
        let machines = AgentListLogic.machinesToSetUp(runners: runnerRows, agents: items, managedStatus: managedStatus)
        if machines != machinesToSetUp { machinesToSetUp = machines }
        let offered = AgentListLogic.newWorkspaceMachines(runners: runnerRows, agents: items, managedStatus: managedStatus)
        if offered != newWorkspaceMachines { newWorkspaceMachines = offered }
        let first = runnerRows.first { AgentListLogic.isOnline($0) || ManagedRunnerLogic.managedSetupState(runnerID: $0.id, status: managedStatus) != nil }?.id
        if first != firstOnlineMachine { firstOnlineMachine = first }
    }

    func changeMachine(in workspaceID: String, _ change: WorkspaceMachineChange) async throws {
        do {
            try await api.changeMachine(in: workspaceID, change)
        } catch {
            // A concurrent detach or reorder can make the displayed pool stale.
            await reloadWorkspaces()
            throw error
        }
        try await readWorkspaces()
    }

    func save(_ id: String, _ req: UpdateAgentRequest) async {
        do { _ = try await api.updateAgent(id, req); await load() }
        catch { errorText = friendly(error) }
    }

    func delete(_ id: String) async {
        do { try await api.deleteAgent(id); await load() }
        catch { errorText = friendly(error) }
    }

    /// Start a new session for an agent from the draft composer. The runner is derived server-side
    /// from the agent (no `assignedRunnerId` needed). Returns the new session on success, nil on
    /// failure (the message lands in `errorText`).
    func createSession(_ req: CreateSessionRequest) async -> Session? {
        do { return try await api.createSession(req) }
        catch { errorText = friendly(error); return nil }
    }

    /// Prepend a just-created session to the current list so the selection that opens its console has
    /// a matching row *immediately*. The session list is bound to `List(selection:)`, which doubles as
    /// the collapsed-split detail-push driver on iPhone; a selection whose id isn't a row can be reset
    /// back to nil by the List, dropping the freshly-pushed console to the "Select a session" empty
    /// state until the next poll. Deduped; the 4s poll reconciles ordering/fields (the session is
    /// Open, so it re-appears there naturally).
    func registerCreatedSession(_ session: Session) {
        guard !agentSessions.contains(where: { $0.id == session.id }) else { return }
        agentSessions.insert(session, at: 0)
    }

    /// Show a just-typed title on this pane's row. The Open list is handed down whole from the app's
    /// snapshot (`applyOpenSnapshot`), but Completed / Trash are this pane's own query — so those rows
    /// would otherwise keep the old name until the next fetch. See `AppModel.renameSession`.
    func applyRenamedSession(_ id: String, title: String) {
        patchListings { $1.patchingRow(id) { $0.settingTitle(title) } }
        guard let index = agentSessions.firstIndex(where: { $0.id == id }) else { return }
        agentSessions[index] = agentSessions[index].settingTitle(title)
    }

    /// File this pane's row in a folder on the spot, for the same reason: a Completed row isn't in
    /// the Open snapshot. Of the loaded pages, its entry leaves the lists it is no longer filed in, and
    /// the folder rows' counts follow it. See `AppModel.moveSession`.
    func applyMovedSession(_ id: String, folderID: String?) {
        let holder = listings.first { $0.value.pages.holdsEntry(id) }?.key
        patchListings { scope, pages in
            let filed = pages.filingEntry(id, in: folderID, scope: scope.folderID)
            return holder.map { filed.movingTally(from: $0.folderID, to: folderID) } ?? filed
        }
        guard let index = agentSessions.firstIndex(where: { $0.id == id }) else { return }
        agentSessions[index] = agentSessions[index].settingFolder(folderID)
    }

    /// Take a row moved to another workspace out of this pane's list, which is one workspace's — for
    /// the same reason: a Completed row isn't in the Open snapshot. See `AppModel.moveSession(_:to:…)`.
    func applyMovedSession(_ id: String, toWorkspace workspaceID: String) {
        guard lastSessionQuery?.agentID != workspaceID else { return }
        dropFromListings(id)
        agentSessions = SessionFilter.removing(id, from: agentSessions)
    }

    /// Update relation metadata even in this pane's independently loaded Completed/Trash rows.
    /// Open rows are refreshed through `applyOpenSnapshot`, but those two scopes otherwise wait for
    /// their polling interval after a coordinator rotation or Project deletion.
    func applyProjectRelation(_ summary: ControlSessionSummary) {
        patchListings { $1.patchingRow(summary.id) { $0.applyingProjectRelation(summary) } }
        guard let index = agentSessions.firstIndex(where: { $0.id == summary.id }) else { return }
        let merged = agentSessions[index].applyingProjectRelation(summary)
        if merged != agentSessions[index] { agentSessions[index] = merged }
    }

    /// Remove a session after its exact detail endpoint returned 404. The current Completed / Trash
    /// list may otherwise retain a tappable ghost row until its next successful polling response.
    func discardSession(_ id: String) {
        cancelPendingOpenRowFlush()
        dropFromListings(id)
        agentSessions = SessionFilter.removing(id, from: agentSessions)
    }

    /// Take a row being moved to Trash out of this pane's lists on the tap, and keep it out of the
    /// reads that land before the move settles (`trashing`).
    func hideTrashedSession(_ id: String) {
        cancelPendingOpenRowFlush()
        trashing.insert(id)
        dropFromListings(id)
        agentSessions = SessionFilter.removing(id, from: agentSessions)
        allSessions = SessionFilter.removing(id, from: allSessions)
    }

    func revealTrashedSession(_ id: String) {
        trashing.remove(id)
    }

    /// Patch the loaded pages of every list, writing only where one changed.
    private func patchListings(_ patch: (SessionListScope, [SessionListingPage]) -> [SessionListingPage]) {
        var patched = listings
        for (scope, listing) in listings { patched[scope]?.pages = patch(scope, listing.pages) }
        assignIfChanged(\.listings, patched)
    }

    /// Take a session's own entry off every loaded page, and one row off the count of the folder it was
    /// filed in. A project's entry stays: its other members still place it.
    private func dropFromListings(_ id: String) {
        let folderID = listings.first { $0.value.pages.removingSessions([id]) != $0.value.pages }?.key.folderID
        patchListings { $1.removingSessions([id]).movingTally(from: folderID, to: nil) }
    }

    // MARK: what a list draws from

    /// The loaded pages of a list read from `GET /sessions/listing`, none of them until the first has
    /// answered; nil for a list read flat, which draws `agentSessions`.
    func pages(_ scope: SessionListScope) -> [SessionListingPage]? {
        scope.isPaged ? listings[scope]?.pages ?? [] : nil
    }

    func placements(_ scope: SessionListScope) -> [ProjectPlacement] { listings[scope]?.placements ?? [] }

    /// Whether the list has nothing to say yet: its first read has not answered.
    func isLoading(_ scope: SessionListScope) -> Bool {
        scope.isPaged ? listings[scope] == nil : sessionsLoading
    }

    /// Whether there is more of the list behind what is loaded.
    func hasMore(_ scope: SessionListScope) -> Bool {
        scope.isPaged ? listings[scope]?.next != nil : !scope.isAppOpen && hasMoreSessions
    }

    /// The end of what is loaded while there is more behind it, nil at the list's own end. Not the same
    /// one once a page has landed, so a list still at its end then reads on (`SessionListEndRow`).
    func listEnd(_ scope: SessionListScope) -> SessionListEnd? {
        guard hasMore(scope) else { return nil }
        return SessionListEnd(scope: scope, mark: listings[scope]?.next ?? String(agentSessions.count))
    }

    func isLoadingMore(_ scope: SessionListScope) -> Bool {
        scope.isPaged ? listings[scope]?.loadingMore ?? false : loadingMoreSessions
    }

    /// Load one agent's sessions for a view. The list endpoint filters by view only, so narrow to
    /// the agent client-side (the payload nests `agent.id`), mirroring the web agent console.
    ///
    /// Stale-while-revalidate: `reset` asks to blank the list and show "Loading…", but only when the
    /// rows on screen are for a *different* (agent, view) than the one requested — a genuine scope
    /// switch or the cold first load. Re-entering the same list (e.g. navigating back from a console)
    /// keeps the cached rows up and refreshes them in place, so "back" is instant and holds scroll
    /// position instead of flashing an empty spinner. Background polls pass `reset: false` and never
    /// blank, so a list that legitimately has no sessions doesn't flash the spinner every tick.
    func loadSessions(_ scope: SessionListScope, reset: Bool = false) async {
        let (agentID, view) = (scope.agentID, scope.view)
        // Only the initial (`reset`) fetch of a *different* list blanks; re-entering the same one
        // revalidates in place. Compare before overwriting `lastSessionQuery` with the new query.
        // A folder page or a tag over the same workspace and view is no switch: its rows stay.
        let sameList = lastSessionQuery.map { $0.agentID == agentID && $0.view == view && $0.whose == scope.whose } ?? false
        if lastSessionQuery?.source != scope.source {
            sessionLimit = SessionListPage.size
            assignIfChanged(\.hasMoreSessions, false)
        }
        if !sameList {
            cancelPendingOpenRowFlush()
            placedSessions = []
            openPlaced = []
            openPlacedKey = nil
            assignIfChanged(\.listings, [:])
        }
        lastSessionQuery = scope
        if scope.isPaged {
            if reset && !sameList { assignIfChanged(\.agentSessions, []) }
            // A flat load this one replaces no longer writes, so its spinner is cleared here.
            assignIfChanged(\.sessionsLoading, false)
            await loadListing(scope)
            return
        }
        // Switching workspace or view doesn't stop a fetch already on the wire (the transport is
        // callback-based; task cancellation doesn't reach URLSession), so its late reply lands here
        // after the switch. Only the load still named by `lastSessionQuery` may write — an older
        // one returns without touching the list, the spinner, or the error of its replacement.
        let isCurrent = { self.lastSessionQuery?.source == scope.source }
        if reset && !sameList {
            // With the app's Open snapshot in hand an Open list has its rows already: show them and
            // let the fetch below refresh them in place.
            if scope.isAppOpen, let openSnapshot {
                assignIfChanged(\.agentSessions,
                                SessionFilter.forAgent(openSnapshot, agentID: agentID, view: view))
            } else {
                assignIfChanged(\.agentSessions, [])
                assignIfChanged(\.sessionsLoading, true)
            }
        }
        defer { if isCurrent() { assignIfChanged(\.sessionsLoading, false) } }
        // The app already keeps the Open list: refresh it through the app's one fetch rather than
        // a second of the same list beside it. A failed one falls through to this list's own, which
        // says what went wrong.
        if scope.isAppOpen, let refreshOpen, let all = await refreshOpen() {
            if isCurrent() { adoptOpen(all, agentID: agentID) }
            return
        }
        // Trash, and Completed and All by tag, are read flat, a page of this workspace longer at a time,
        // as the web's list reads them: the server builds those lists whole on every read, with no
        // version to answer an unchanged one from. Open stays the account's whole list, read as before.
        let limit = scope.isAppOpen ? nil : sessionLimit
        let workspaceID = scope.isAppOpen ? nil : agentID
        let api = api
        do {
            let read = try await sessionListReads.read(SessionListReadKey(view: view, workspaceID: agentID, limit: limit, whose: scope.whose)) {
                try await api.listSessions(view: view, workspaceId: workspaceID, limit: limit, scope: scope.whose)
            }
            guard isCurrent(), scope.isAppOpen || limit == sessionLimit else { return }
            let all = SessionFilter.removing(trashing, from: read)
            // A page of one workspace no longer holds the coordinator of a project whose members it
            // shows when that coordinator runs in another workspace, which decides whether the
            // project is a row here; the projects the page names bring theirs, with their members
            // waiting on the owner, as the web's list does (`ProjectPlacement`).
            let placed = scope.isAppOpen ? [] : await projectPlacementRows(for: all, view: view)
            guard isCurrent(), scope.isAppOpen || limit == sessionLimit else { return }
            if let limit { assignIfChanged(\.hasMoreSessions, read.count >= limit) }
            let paged = Set(all.map(\.id))
            let projectRows = SessionFilter.removing(trashing, from: placed.filter { !paged.contains($0.id) })
            assignIfChanged(\.allSessions, all + projectRows)
            assignIfChanged(\.agentSessions,
                            SessionFilter.forAgent(all, agentID: agentID, view: view))
        } catch is SingleFlightRead<SessionListReadKey, [Session]>.CoolingDown {
            // The identical read timed out moments ago and has said so; the rows on screen stay.
        } catch { if isCurrent() { assignIfChanged(\.errorText, friendly(error)) } }
    }

    /// The coordinators and waiting members of the projects `page` names, from wherever they run
    /// (`GET /sessions/project-placement`); the last answer when this read fails or is cooling down.
    private func projectPlacementRows(for page: [Session], view: SessionView) async -> [Session] {
        let ids = ProjectPlacement.projectIds(in: page, view: view)
        guard !ids.isEmpty else { return [] }
        if let answers = await readPlacements(ids, view: view) { placedSessions = ProjectPlacement.sessions(answers) }
        return placedSessions
    }

    private func readPlacements(_ ids: [String], view: SessionView) async -> [ProjectPlacement]? {
        let api = api
        return try? await placementReads.read("\(view.rawValue)|\(ids.joined(separator: ","))") {
            try await api.projectPlacement(view: view, projectIds: ids)
        }
    }

    /// Read a list's loaded pages again from the start (its first page, when it has none), and write
    /// them together once the projects they name have been placed. Nothing is written when the
    /// workspace or the view has moved on meanwhile; another list of the same one keeps its own.
    private func loadListing(_ scope: SessionListScope) async {
        let isHeld = {
            self.lastSessionQuery.map { $0.agentID == scope.agentID && $0.view == scope.view && $0.whose == scope.whose } ?? false
        }
        var pages: [SessionListingPage] = []
        var placements: [ProjectPlacement] = []
        var reads = 0
        do {
            repeat {
                // As many pages as are loaded by now: the list may have grown during the reads.
                repeat {
                    let page = try await readListingPage(scope, after: pages.last?.next)
                    pages = page.restarted ? [page] : pages + [page]
                    reads += 1
                } while pages.last?.next != nil && reads < listings[scope]?.pages.count ?? 1
                placements = await listingPlacements(of: pages, scope)
            } while pages.last?.next != nil && reads < listings[scope]?.pages.count ?? 1
            guard isHeld() else { return }
            write(pages, placements, to: scope)
        } catch {
            guard isHeld() else { return }
            // The rows on screen stay; a list with none has nothing more on its way.
            if listings[scope] == nil { listings[scope] = SessionListing() }
            // A read that timed out moments ago (`CoolingDown`) has said so already.
            if lastSessionQuery == scope, !(error is SingleFlightRead<ListingPageKey, SessionListingPage>.CoolingDown) { assignIfChanged(\.errorText, friendly(error)) }
        }
    }

    /// Read a folder open in place under the workspace's own list, which stays the list `loadSessions`
    /// last ran for. Open's rows are the app's snapshot, so there is nothing to read there.
    func loadOpenFolder(_ scope: SessionListScope) async {
        guard scope.isPaged else { return }
        await loadListing(scope)
    }

    private func readListingPage(_ scope: SessionListScope, after: String?) async throws -> SessionListingPage {
        let api = api
        return try await listingPageReads.read(ListingPageKey(scope: scope, after: after)) {
            try await api.sessionListing(workspaceId: scope.agentID, view: scope.view, scope: scope.whose, folderId: scope.folderID,
                                         limit: SessionListPage.size, after: after)
        }
    }

    private func listingPlacements(of pages: [SessionListingPage], _ scope: SessionListScope) async -> [ProjectPlacement] {
        let ids = ProjectPlacement.projectIds(in: pages.flatMap(\.entries))
        guard !ids.isEmpty else { return [] }
        return await readPlacements(ids, view: scope.view) ?? placements(scope)
    }

    private func write(_ pages: [SessionListingPage], _ placements: [ProjectPlacement], to scope: SessionListScope) {
        var listing = listings[scope] ?? SessionListing()
        listing.pages = pages.removingSessions(trashing)
        listing.placements = placements
        if listings[scope] != listing { listings[scope] = listing }
        // By tag, the rows on screen are the flat read's.
        if lastSessionQuery?.isPaged == true { syncListingRows(scope) }
    }

    /// What the app looks a loaded session up in (`agentSessions`, `allSessions`): the rows of every list
    /// loaded for this workspace and view, the workspace's own first.
    private func syncListingRows(_ scope: SessionListScope) {
        let held = listings.sorted { ($0.key.folderID ?? "") < ($1.key.folderID ?? "") }.map(\.value)
        var seen = trashing
        let rows = held.flatMap(\.pages.rows).filter { seen.insert($0.id).inserted }
        let placed = held.flatMap { ProjectPlacement.sessions($0.placements) }.filter { seen.insert($0.id).inserted }
        assignIfChanged(\.allSessions, rows + placed)
        assignIfChanged(\.agentSessions, SessionFilter.forAgent(rows, agentID: scope.agentID, view: scope.view))
    }

    /// The list's next page: one read after what is loaded, appended — or put in its place, when the
    /// server answers that the list starts over. A list read flat is read again a page longer. Nothing
    /// while one is on its way, or at the list's end.
    func loadNextPage(_ scope: SessionListScope) async {
        guard hasMore(scope), !isLoadingMore(scope) else { return }
        guard scope.isPaged else {
            guard lastSessionQuery?.source == scope.source else { return }
            sessionLimit += SessionListPage.size
            loadingMoreSessions = true
            defer { loadingMoreSessions = false }
            await loadSessions(scope)
            return
        }
        listings[scope]?.loadingMore = true
        defer { listings[scope]?.loadingMore = false }
        do {
            // A refresh that landed under the read can leave the list ending elsewhere: read on from there.
            while let after = listings[scope]?.next {
                let page = try await readListingPage(scope, after: after)
                guard let held = listings[scope]?.pages, held.last?.next == after else { continue }
                let pages = page.restarted ? [page] : held + [page]
                let placements = await listingPlacements(of: pages, scope)
                guard listings[scope]?.next == after else { continue }
                write((page.restarted ? [] : listings[scope]?.pages ?? []) + [page], placements, to: scope)
                return
            }
        } catch is SingleFlightRead<ListingPageKey, SessionListingPage>.CoolingDown {
        } catch {
            if listings[scope] != nil, lastSessionQuery == scope { assignIfChanged(\.errorText, friendly(error)) }
        }
    }

    /// Silently refresh the currently-shown session list (after a pin/complete/delete row action).
    /// No-op until a list has been loaded.
    func reloadCurrentSessions() async {
        guard let scope = lastSessionQuery else { return }
        await loadSessions(scope)
    }

    /// Adopt the app's shared Open snapshot for the list currently on screen.
    ///
    /// `loadSessions` fetches EVERY open session and narrows client-side (the endpoint has no
    /// per-agent filter), which is exactly the payload `AppModel` already holds — so the pane's own
    /// timer was re-requesting an identical response on a second, independent cadence. Feeding it
    /// from there instead makes the pane as fresh as the control-plane stream (rows update the
    /// moment an event lands, not up to 4s later) for none of the traffic.
    ///
    /// Open only: Completed / Trash are different queries with their own ordering and rows the Open
    /// snapshot doesn't contain, so those keep fetching for themselves. A pane that hasn't loaded yet
    /// (`lastSessionQuery == nil`) is left alone — its `.task` owns the first load, which starts from
    /// the snapshot kept here.
    func applyOpenSnapshot(_ all: [Session]) {
        openSnapshot = all
        guard let q = lastSessionQuery, q.isAppOpen else { return }
        adoptOpen(all, agentID: q.agentID)
    }

    /// `applyOpenSnapshot` for a list that differs from the last one in one row, held by the
    /// workspaces in `workspaceIDs` (before and after, which differ only for a move): the pane's own
    /// list is re-read only when it is one of them, coalesced to ~150 ms so bursty live events do
    /// not regroup and diff the whole sidebar multiple times a second.
    func applyOpenRow(_ all: [Session], old: Session, new: Session, workspaceIDs: Set<String?>) {
        openSnapshot = all
        guard let q = lastSessionQuery, q.isAppOpen else { return }
        skipProjectFilterOnNextAllSessionsWrite = (old.projectMembership == nil && new.projectMembership == nil)
        allSessions = all
        skipProjectFilterOnNextAllSessionsWrite = false
        // A coordinator completed in another workspace leaves the Open list without touching this one.
        if old.projectMembership != nil || new.projectMembership != nil { placeOpenCoordinators(all, agentID: q.agentID) }
        guard workspaceIDs.contains(q.agentID) else { return }
        scheduleCoalescedOpenRowFlush(for: q.agentID)
    }

    private func scheduleCoalescedOpenRowFlush(for agentID: String) {
        guard openRowFlushTask == nil else { return }
        openRowFlushTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(150))
            guard !Task.isCancelled, let self else { return }
            self.openRowFlushTask = nil
            guard let current = self.lastSessionQuery,
                  current.isAppOpen,
                  current.agentID == agentID,
                  let latest = self.openSnapshot else { return }
            let mine = SessionFilter.forAgent(latest, agentID: agentID, view: .open)
            if self.agentSessions != mine { self.agentSessions = mine }
            self.placeOpenCoordinators(latest, agentID: agentID)
        }
    }

    private func cancelPendingOpenRowFlush() {
        openRowFlushTask?.cancel()
        openRowFlushTask = nil
    }

    /// Write the Open list only where it changed: Observation invalidates on assignment, equal or
    /// not, and the list redraws for each — a change in another workspace leaves this one's rows.
    private func adoptOpen(_ all: [Session], agentID: String) {
        cancelPendingOpenRowFlush()
        if allSessions != all { allSessions = all }
        let mine = SessionFilter.forAgent(all, agentID: agentID, view: .open)
        if agentSessions != mine { agentSessions = mine }
        placeOpenCoordinators(all, agentID: agentID)
    }

    private func refreshProjectSessions() {
        var projectRows = allSessions.filter { $0.projectMembership != nil }
        if !openPlaced.isEmpty {
            let held = Set(projectRows.map(\.id))
            projectRows += openPlaced.filter { !held.contains($0.id) }
        }
        if projectRows != allProjectSessions { allProjectSessions = projectRows }
    }

    /// Read where the coordinators of this workspace's Open projects run when the account's Open
    /// list does not hold them (`openPlaced`). Only those projects are asked about, and only when
    /// that set changes.
    private func placeOpenCoordinators(_ all: [Session], agentID: String) {
        let held = Set(all.compactMap { session in
            session.projectMembership.flatMap { $0.role == .coordinator ? $0.projectId : nil }
        })
        let ids = ProjectPlacement.projectIds(in: agentSessions, view: .open).filter { !held.contains($0) }
        let key = ids.joined(separator: ",")
        guard key != openPlacedKey else { return }
        openPlacedKey = key
        guard !ids.isEmpty else {
            if !openPlaced.isEmpty { openPlaced = []; refreshProjectSessions() }
            return
        }
        let api = api
        Task { @MainActor [weak self] in
            guard let self else { return }
            let answers = try? await self.placementReads.read("open|\(key)") {
                try await api.projectPlacement(view: .open, projectIds: ids)
            }
            guard self.openPlacedKey == key, self.lastSessionQuery?.agentID == agentID,
                  self.lastSessionQuery?.isAppOpen == true else { return }
            // A failed read is asked again the next time the list changes.
            guard let answers else { self.openPlacedKey = nil; return }
            self.openPlaced = answers.compactMap(\.coordinator)
            self.refreshProjectSessions()
        }
    }

    private func friendly(_ error: Error) -> String {
        if case APIError.unauthorized = error { return Self.sessionExpired }
        return OrbitL10n(.en).t(OrbitL10n.Sessions.listRequestFailed)
    }

    private static let sessionExpired = OrbitL10n(.en).t(OrbitL10n.Sessions.listSessionExpired)

    /// `errorText` in the UI language, for a view that draws it.
    func localizedErrorText(_ l10n: OrbitL10n) -> String? {
        errorText.map {
            l10n.t($0 == Self.sessionExpired ? OrbitL10n.Sessions.listSessionExpired : OrbitL10n.Sessions.listRequestFailed)
        }
    }
}

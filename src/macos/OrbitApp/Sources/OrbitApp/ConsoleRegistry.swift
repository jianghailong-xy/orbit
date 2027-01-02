import Foundation
import Observation
import OrbitKit

/// Per-instance cache of open-session consoles, backed by an on-disk transcript store.
///
/// Why it exists: switching sessions used to tear the console down (`.id(sessionID)`) and rebuild
/// it — a fresh `ConsoleModel`, a fresh SSE stream replaying the whole transcript from seq 0, and a
/// spinner flash. Under fast arrow-key navigation that fired one full replay per fly-by session.
///
/// Here instead, a `ConsoleModel` is reused (instant warm render; its stream simply resumes from
/// `maxSeq`), least-recently-used consoles are evicted to disk and rehydrated on return, and the
/// transcript survives an app restart. Only the focused session streams — non-focused consoles keep
/// their state but pause. The eviction policy (`LRUOrder`) and the file store (`FileTranscriptStore`)
/// are pure OrbitKit pieces, unit-tested on Linux.
@MainActor
@Observable
final class ConsoleRegistry {
    private let baseURL: URL
    private let tokenStore: TokenStore
    private let store: TranscriptPersisting
    private let draftStore: SessionDraftStoring
    /// Shared image cache for user-turn attachments, injected into the transcript (one per instance
    /// so a session switch doesn't re-fetch). Seeded on send for an instant sent-image preview.
    let attachments: AttachmentImageStore
    /// Where a console's fleeting confirmations go — the app's toast host. Set once by `AppModel` and
    /// handed to every console this registry makes, so a `ConsoleModel` needn't know about `AppModel`.
    /// The session id rides along so the toast can be tapped back into the session it reports on; a
    /// draft console has none yet, so it passes nil.
    @ObservationIgnored var onToast: (ToastRequest, String?) -> Void = { _, _ in }
    /// The account's synced permission default and its write-back, set once by `AppModel` and handed
    /// to every console this registry makes — the same arrangement as `onToast`, and for the same
    /// reason: a `ConsoleModel` needn't know about `AppModel`.
    @ObservationIgnored var accountDefaultPermissionMode: () -> String? = { nil }
    @ObservationIgnored var rememberDefaultPermissionMode: (String) -> Void = { _ in }
    /// Apply the app's cached session and catalog before a new console can be rendered.
    @ObservationIgnored var seedSessionContext: (ConsoleModel) -> Void = { _ in }
    /// The account's managed runner (docs/managed-runner-design.md), set once by `AppModel` and handed
    /// to every console this registry makes, as `onToast` is.
    @ObservationIgnored weak var managedRunner: ManagedRunnerModel?
    /// The runners a console just read, handed to the app's runner snapshot (`ConsoleModel.onRunnersRead`).
    @ObservationIgnored var onRunnersRead: ([Runner]) -> Void = { _ in }

    @Observable
    fileprivate final class ObservedConsoleCell {
        var model: ConsoleModel?
        init(_ model: ConsoleModel? = nil) { self.model = model }
    }

    @Observable
    fileprivate final class ObservedDraftCell {
        var preview: SessionDraftPreview?
        init(_ preview: SessionDraftPreview? = nil) { self.preview = preview }
    }

    @ObservationIgnored private var models: [String: ConsoleModel] = [:]
    /// Per-session observation boxes behind `peek(_:)` so inserting or evicting one session's
    /// `ConsoleModel` only invalidates views observing that specific session ID instead of waking
    /// unrelated views or forcing a synchronous full-graph flush during `syncConsoleFocus()`.
    @ObservationIgnored private var observedCells: [String: ObservedConsoleCell] = [:]
    /// Per-session Composer draft texts (keyed by `PublicID.storageKey`), persisted via `draftStore`.
    @ObservationIgnored private var savedDraftTexts: [String: String] = [:]
    /// Per-session observation boxes behind `draftPreview(for:)` so typing in one session's
    /// Composer invalidates only that session's list row.
    @ObservationIgnored private var observedDraftCells: [String: ObservedDraftCell] = [:]
    /// Transcript reducers pre-decoded off the main actor (e.g. during `AppModel.restoreLaunchSnapshot`)
    /// so `makeModel(_:agentID:)` can hydrate synchronously without disk/JSON I/O on Main Thread.
    @ObservationIgnored private var preloadedReducers: [String: TranscriptReducer] = [:]
    /// Monotonic counter bumped on `reset()` and `discardMissing(_:)` so an in-flight off-main
    /// `preloadOffMain(_:)` cannot deposit a stale or signed-out transcript after the await resumes.
    @ObservationIgnored private var preloadGeneration: UInt64 = 0
    /// In-flight off-main transcript decode tasks keyed by session ID so concurrent callers
    /// (`focus(_:)` and `ConsoleView`'s `.task(id:)`) share one disk read and JSON decode.
    @ObservationIgnored private var inFlightPreloads: [String: Task<TranscriptReducer?, Never>] = [:]
    /// Active off-main hydration task for the currently focused session on a cold cache miss.
    @ObservationIgnored private var focusHydrateTask: Task<Void, Never>?
    /// The one session whose SSE stream is currently running (at most one), or nil when no console is
    /// focused. Driven by `focus(_:agentID:)` off the app's focus state.
    @ObservationIgnored private var streamingSessionID: String?
    @ObservationIgnored private var lru: LRUOrder
    /// What is already on disk per session — lets `persist` skip no-op saves.
    @ObservationIgnored private var saved = TranscriptSaveLedger()
    /// Records a link asked a console to open at, held until that console is made (`openRecord`).
    @ObservationIgnored private var pendingRecords: [String: String] = [:]
    /// The account a draft about to open for a workspace starts on, by workspace id: what the usage-limit
    /// card's "start a new session on …" asks for (board iOS 5 ⑧), taken by that draft as it appears.
    @ObservationIgnored private var pendingDraftAccounts: [String: (engine: String, account: String)] = [:]

    /// Ask the next draft for `agentID` to start on `engine`'s `account`.
    func queueDraftAccount(agentID: String, engine: String, account: String) {
        pendingDraftAccounts[agentID] = (engine, account)
    }

    /// The account queued for the next draft of `agentID`, once.
    func takeDraftAccount(agentID: String) -> (engine: String, account: String)? {
        pendingDraftAccounts.removeValue(forKey: agentID)
    }
    /// Merges and commits a console here asked for that the runner hasn't answered yet. They're
    /// followed here, not in the console: its poll stops with its focus, so leaving the session
    /// meant the result card never came — or came late, the next time the session was opened. From
    /// here it reaches `onToast` wherever the user is by then, as web's does.
    @ObservationIgnored private var pendingOperations = PendingSessionOperations()
    @ObservationIgnored private var operationsPoll: Task<Void, Never>?
    /// For that poll — each console reads through its own.
    private let api: APIClient

    init(baseURL: URL, tokenStore: TokenStore, store: TranscriptPersisting, capacity: Int = 12,
         draftStore: SessionDraftStoring? = nil) {
        self.baseURL = baseURL
        self.tokenStore = tokenStore
        self.store = store
        let resolvedDraftStore = draftStore ?? SessionDraftDefaultsStore(baseURL: baseURL)
        self.draftStore = resolvedDraftStore
        self.savedDraftTexts = resolvedDraftStore.loadAll()
        self.attachments = AttachmentImageStore(baseURL: baseURL, tokenStore: tokenStore)
        self.lru = LRUOrder(capacity: capacity)
        self.api = APIClient(baseURL: baseURL, tokenStore: tokenStore)
    }

    /// Observed per-session Composer draft preview for `AgentSessionRow` (isolated per session ID
    /// via `ObservedDraftCell` so typing in one session never invalidates unrelated rows).
    func draftPreview(for sessionID: String) -> SessionDraftPreview? {
        let key = PublicID.storageKey(sessionID)
        if let cell = observedDraftCells[key] { return cell.preview }
        let liveModel = models[sessionID] ?? models.values.first(where: { PublicID.storageKey($0.sessionID) == key })
        let preview: SessionDraftPreview?
        if let liveModel {
            preview = SessionDraftPreview.format(
                text: liveModel.composerText,
                attachmentMimeTypes: liveModel.pendingAttachments.map(\.mimeType)
            )
        } else {
            preview = SessionDraftPreview.format(text: savedDraftTexts[key])
        }
        let cell = ObservedDraftCell(preview)
        observedDraftCells[key] = cell
        return cell.preview
    }

    private func updateDraft(sessionID: String, text: String, attachmentMimeTypes: [String]) {
        let key = PublicID.storageKey(sessionID)
        let keep = !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        if keep {
            if savedDraftTexts[key] != text {
                savedDraftTexts[key] = text
                draftStore.save(savedDraftTexts)
            }
        } else if savedDraftTexts.removeValue(forKey: key) != nil {
            draftStore.save(savedDraftTexts)
        }
        let preview = SessionDraftPreview.format(text: text, attachmentMimeTypes: attachmentMimeTypes)
        if let cell = observedDraftCells[key] {
            if cell.preview != preview { cell.preview = preview }
        }
    }

    /// The image store of a guest view: one session's files, read through the guest door. Its own, not
    /// `attachments`, so a guest's ids never sit in the owner-route cache as files it won't serve.
    func guestAttachments(_ sessionID: String) -> AttachmentImageStore {
        AttachmentImageStore(baseURL: baseURL, tokenStore: tokenStore, guestSessionID: sessionID)
    }

    /// Application Support/Orbit/Transcripts/<host> — scoped per instance so two servers never
    /// collide. Falls back to a temp dir if Application Support is unavailable.
    static func defaultStore(for baseURL: URL) -> FileTranscriptStore {
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let host = baseURL.host ?? "default"
        let dir = support.appendingPathComponent("Orbit/Transcripts/\(host)", isDirectory: true)
        return FileTranscriptStore(directory: dir)
    }

    /// Pre-decodes `sessionID`'s saved transcript off the main actor so an imminent `model(for:)`
    /// hydrates without blocking Main Thread on disk read + JSON decoding. Concurrent calls for the
    /// same `sessionID` share one in-flight decode task.
    func preloadOffMain(_ sessionID: String) async {
        guard models[sessionID] == nil, preloadedReducers[sessionID] == nil else { return }
        let generation = preloadGeneration
        let task: Task<TranscriptReducer?, Never>
        if let existing = inFlightPreloads[sessionID] {
            task = existing
        } else {
            let store = self.store
            let created = Task.detached(priority: .userInitiated) {
                store.load(sessionID: sessionID)
            }
            inFlightPreloads[sessionID] = created
            task = created
        }
        let loaded = await task.value
        if inFlightPreloads[sessionID] == task {
            inFlightPreloads.removeValue(forKey: sessionID)
        }
        guard !Task.isCancelled, preloadGeneration == generation,
              models[sessionID] == nil, let loaded else { return }
        preloadedReducers[sessionID] = loaded
    }

    /// Drops an unconsumed preloaded reducer (e.g. if provisional landing declined).
    func dropPreloaded(_ sessionID: String) {
        preloadedReducers.removeValue(forKey: sessionID)
    }

    /// The console for `sessionID`, hydrated from disk on first use. Marks it most-recently-used and
    /// evicts (persisting first) any console pushed past capacity. Mutates the cache — call from a
    /// `.task` / event handler, never from a view `body` (use `peek` there).
    func model(for sessionID: String, agentID: String? = nil) -> ConsoleModel {
        let model: ConsoleModel
        if let existing = models[sessionID] {
            model = existing
        } else {
            model = makeModel(sessionID, agentID: agentID)
            models[sessionID] = model
            observedCells[sessionID]?.model = model
        }
        for evicted in lru.use(sessionID) { evict(evicted) }
        return model
    }

    /// A throwaway draft console for composing a brand-new session for `agent`: it runs no stream,
    /// and its `send()` calls `createSession`, reporting the result via `onCreated` so the caller can
    /// open the live console. Shares the instance attachment cache so a pasted image previews
    /// instantly once that console opens. Not added to `models` — there's no sessionID to key it by.
    /// `folderID` is the folder whose page opened this draft (a folder page's ✎): the session it
    /// creates is filed in that folder as it is created (design §3.3). Nil from a list.
    /// Words the next draft opened for a workspace starts with, by workspace id (a main checkout line's
    /// Open in a new session). Taken by that draft, once. Not observed: the draft takes it while a
    /// page's `body` makes the draft, so a tracked take would invalidate every page that made one — and
    /// two compose pages alive at once (a draft refiled from its place pill) would re-render each
    /// other without end.
    @ObservationIgnored var pendingDraftText: [String: String] = [:]
    /// What the next draft shown for a workspace is handed, by workspace id: shared items to stage
    /// in its composer (Share to Orbit). Taken by the draft on screen as it appears, once — not as a
    /// draft model is made, since a view may make several and keep only the first.
    var pendingDraftStaging: [String: (ConsoleModel) -> Void] = [:]

    func takeDraftStaging(agentID: String) -> ((ConsoleModel) -> Void)? {
        pendingDraftStaging.removeValue(forKey: agentID)
    }

    func draftModel(for agent: Agent, defaultModel: String,
                    configuredProviders: [ConfiguredProvider] = [],
                    configuredProvidersLoaded: Bool = false,
                    providerPools: [ProviderPool] = [],
                    sharedPools: [SharedPool] = [],
                    modelCatalog: RunnerModelCatalog? = nil,
                    accountDefaultEffort: String? = nil,
                    folderID: String? = nil,
                    onCreated: @escaping (Session) -> Void) -> ConsoleModel {
        let configured = configuredProviders
            + ProviderPools.asProviders(SharedPools.asProviderPools(sharedPools) + providerPools)
        // The model of the session a person last opened in the workspace, on what it ran on.
        let seed = AgentDefaults.newSessionModel(
            engine: agent.defaultEngine(configured: configured), provider: agent.defaultProvider,
            workspace: agent, fallback: defaultModel,
            catalog: modelCatalog, configured: configured)
        let model = ConsoleModel(draftFor: agent, defaultModel: seed,
                                 configuredProviders: configuredProviders,
                                 configuredProvidersLoaded: configuredProvidersLoaded,
                                 providerPools: providerPools,
                                 sharedPools: sharedPools,
                                 modelCatalog: modelCatalog, accountDefaultEffort: accountDefaultEffort,
                                 folderID: folderID,
                                 baseURL: baseURL, tokenStore: tokenStore, attachments: attachments)
        if let text = pendingDraftText.removeValue(forKey: agent.id) { model.composerText = text }
        model.onSessionCreated = { [weak self, weak model] session in
            if let self, let model {
                // A machine's first draft names no workspace: its session says which one it made.
                self.model(for: session.id, agentID: session.agent?.id ?? session.agentId ?? agent.id)
                    .adoptCreatedSession(session, from: model)
            }
            onCreated(session)
        }
        wireDraft(model)
        return model
    }

    /// A draft for `agent` on what `agents` has read of its providers, pools and models.
    func draftModel(for agent: Agent, agents: AgentsModel, accountDefaultEffort: String?,
                    folderID: String? = nil,
                    onCreated: @escaping (Session) -> Void) -> ConsoleModel {
        draftModel(for: agent, defaultModel: agents.effectiveDefaultModel(for: agent),
                   configuredProviders: agents.configuredProviders,
                   configuredProvidersLoaded: agents.configuredProvidersLoaded,
                   providerPools: agents.providerPools, sharedPools: agents.sharedPools,
                   modelCatalog: agents.modelCatalog(for: agent.recommendedRunnerID),
                   accountDefaultEffort: accountDefaultEffort, folderID: folderID, onCreated: onCreated)
    }

    func driveDraftModel(seed: DriveChatCloud.Seed, runnerID: String?, teamShared: Bool? = nil, agents: AgentsModel?,
                         accountDefaultEffort: String?) -> ConsoleModel {
        let defaultModel = seed.model ?? agents?.effectiveDefaultModel(
            engine: "claude", provider: seed.provider, runnerId: runnerID)
            ?? AgentDefaults.defaultModel(engine: "claude", provider: seed.provider, catalog: nil, configured: [])
        let model = ConsoleModel(
            draftFor: nil, defaultModel: defaultModel, driveSeed: seed, driveRunnerID: runnerID, driveTeamShared: teamShared,
            configuredProviders: agents?.configuredProviders ?? [],
            configuredProvidersLoaded: agents?.configuredProvidersLoaded ?? false,
            providerPools: agents?.providerPools ?? [], sharedPools: agents?.sharedPools ?? [],
            modelCatalog: agents?.modelCatalog(for: runnerID), accountDefaultEffort: accountDefaultEffort,
            baseURL: baseURL, tokenStore: tokenStore, attachments: attachments)
        wireDraft(model)
        return model
    }

    private func wireDraft(_ model: ConsoleModel) {
        model.onToast = { [weak self] request in self?.onToast(request, nil) }
        wireAccountDefaults(model)
        model.managedRunner = managedRunner
        model.onRunnersRead = { [weak self] rows in self?.onRunnersRead(rows) }
    }

    /// Open a session's console at one record — a link that named it (`AppModel.followRecord`). A
    /// console that exists is told at once; otherwise the record waits here for the console the route
    /// is about to make (`makeModel`).
    func openRecord(_ record: String, inSession sessionID: String) {
        if let model = models[sessionID] {
            model.openRecord(record)
        } else {
            pendingRecords[sessionID] = record
        }
    }

    /// A pinned merge-conflict card can resolve from any page, even after its console was evicted.
    func resolveInSession(sessionID: String, branch: String, target: String) async {
        await model(for: sessionID).worktree.resolveInSession(branch: branch, target: target)
    }

    /// Non-mutating, non-observing lookup for model-layer callers (avoids allocating per-session
    /// observation cells outside SwiftUI `body`).
    func existing(_ sessionID: String) -> ConsoleModel? { models[sessionID] }

    /// Non-mutating lookup, safe inside a view `body`. Non-nil once `model(for:)` has run (the
    /// debounced activation pre-warms it), so the detail pane renders the warm transcript with no
    /// spinner. Isolated per session ID via `ObservedConsoleCell`.
    func peek(_ sessionID: String) -> ConsoleModel? {
        if let cell = observedCells[sessionID] { return cell.model }
        let cell = ObservedConsoleCell(models[sessionID])
        observedCells[sessionID] = cell
        return cell.model
    }

    /// Make `sessionID` the single streaming console: start its live SSE loop and stop whichever one
    /// was streaming before. Pass nil (leaving a console for its list) to stop all streams. Idempotent
    /// — re-focusing the streaming session is a no-op. Driven by the app's focus STATE (see
    /// `AppModel.syncConsoleFocus`), NOT SwiftUI view lifecycle, so a console view SwiftUI happens to
    /// keep cached still has its stream stopped the moment it stops being focused — the connection
    /// can't linger. Mutates the cache; call from an event handler, never a view `body`.
    func focus(_ sessionID: String?, agentID: String? = nil) {
        guard sessionID != streamingSessionID else { return }
        focusHydrateTask?.cancel()
        focusHydrateTask = nil
        if let prev = streamingSessionID {
            models[prev]?.stopStreaming()
            preloadedReducers.removeValue(forKey: prev)
        }
        streamingSessionID = sessionID
        guard let sessionID else { return }
        // Fast synchronous path when the console is already warm or its transcript was pre-decoded.
        if models[sessionID] != nil || preloadedReducers[sessionID] != nil {
            model(for: sessionID, agentID: agentID).startStreaming()
            return
        }
        // Cold miss: decode `FileTranscriptStore.load` off-main before creating the `ConsoleModel`
        // so opening an uncached or evicted session never blocks Main Thread on disk/JSON I/O.
        let generation = preloadGeneration
        focusHydrateTask = Task { @MainActor [weak self] in
            guard let self else { return }
            await self.preloadOffMain(sessionID)
            guard !Task.isCancelled,
                  self.preloadGeneration == generation,
                  self.streamingSessionID == sessionID else {
                self.dropPreloaded(sessionID)
                return
            }
            self.focusHydrateTask = nil
            self.model(for: sessionID, agentID: agentID).startStreaming()
        }
    }

    /// Persist a session's transcript if it changed since the last write. Called for the focused
    /// session on the poll cadence (so a crash loses at most a few seconds) and when leaving it.
    func flush(_ sessionID: String?) {
        guard let sessionID, let model = models[sessionID] else { return }
        persist(sessionID, model, synchronously: false)
    }

    /// Persist every cached console (sign-out / app backgrounded). Synchronous by design — see
    /// `persist`: iOS may suspend the process the moment the `.background` handler returns.
    func persistAll() {
        for (id, model) in models { persist(id, model) }
    }

    /// The iOS app went to the background or came back: every console holds its transcript publishes
    /// while it is away (`ConsoleModel.holdsPublishes`), and a console made meanwhile starts holding.
    func setInBackground(_ away: Bool) {
        inBackground = away
        for model in models.values { model.holdsPublishes = away }
    }
    @ObservationIgnored private var inBackground = false

    /// Nudge every cached console to reconnect its live stream now — called when the app returns to
    /// the foreground, where a socket suspended in the background can be dead but not yet erroring.
    /// Only the focused console has a running stream loop; for the rest this sets a flag that's
    /// cleared the next time they run, so it's a harmless no-op.
    func reconnectAll() {
        for model in models.values { model.reconnectNow() }
    }

    /// A project's pending criteria decisions changed (`project.criteria_decisions.changed`): the
    /// cached consoles of that project read their decision cards again — every project's when the
    /// event names none. The read is the console's own door for those cards (`refreshRulerQuestions`).
    func criteriaDecisionsChanged(projectID: String?) {
        let key = projectID.map(PublicID.storageKey)
        for model in models.values {
            guard let own = model.projectID, key == nil || PublicID.storageKey(own) == key else { continue }
            Task { await model.refreshRulerQuestions(force: true) }
        }
    }

    /// A GitHub workspace's clone moved to another state: the cached consoles whose conversation made or runs in that workspace
    /// read their detail again, which carries the state the server stored and, for a failure, why.
    func cloneStateMoved(workspaceID: String) {
        for model in models.values where WorkspaceClone.sameWorkspace(model.madeWorkspaceID, workspaceID)
            || WorkspaceClone.sameWorkspace(model.cloneWorkspace?.id, workspaceID) {
            Task { await model.refreshMadeWorkspace() }
        }
    }

    /// Drop all in-memory consoles after persisting them (sign-out). Disk snapshots remain for the
    /// next sign-in.
    func reset() {
        persistAll()
        for model in models.values { model.stopStreaming() }
        focusHydrateTask?.cancel()
        focusHydrateTask = nil
        for task in inFlightPreloads.values { task.cancel() }
        inFlightPreloads.removeAll()
        streamingSessionID = nil
        preloadGeneration &+= 1
        models.removeAll()
        preloadedReducers.removeAll()
        // Keep existing cells so any mounted view observing a nil `peek` cell still receives updates
        // if a console is later created for that session ID after sign-in.
        for cell in observedCells.values where cell.model != nil { cell.model = nil }
        saved.forgetAll()
        lru = LRUOrder(capacity: lru.capacity)
        // A result read after sign-out would land on whoever signs in next.
        operationsPoll?.cancel()
        operationsPoll = nil
        pendingOperations = PendingSessionOperations()
    }

    /// Forget a session the server authoritatively says no longer exists (a cross-client purge).
    /// Unlike normal LRU eviction this deliberately does not persist first: keeping that transcript
    /// on disk would let a later route rehydrate a permanently deleted ghost.
    func discardMissing(_ sessionID: String) {
        models[sessionID]?.stopStreaming()
        if streamingSessionID == sessionID { streamingSessionID = nil }
        preloadGeneration &+= 1
        if streamingSessionID == sessionID {
            focusHydrateTask?.cancel()
            focusHydrateTask = nil
            streamingSessionID = nil
        }
        inFlightPreloads.removeValue(forKey: sessionID)?.cancel()
        models[sessionID] = nil
        observedCells[sessionID]?.model = nil
        preloadedReducers.removeValue(forKey: sessionID)
        saved.forget(sessionID)
        lru.remove(sessionID)
        store.remove(sessionID: sessionID)
        updateDraft(sessionID: sessionID, text: "", attachmentMimeTypes: [])
    }

    // MARK: - internals

    private func makeModel(_ sessionID: String, agentID: String?) -> ConsoleModel {
        let restored = preloadedReducers.removeValue(forKey: sessionID) ?? store.load(sessionID: sessionID)
        if let restored { saved.restored(sessionID, restored) }
        let model = ConsoleModel(sessionID: sessionID, agentID: agentID, baseURL: baseURL,
                                 tokenStore: tokenStore, attachments: attachments, restoring: restored)
        if let savedDraft = savedDraftTexts[PublicID.storageKey(sessionID)], !savedDraft.isEmpty {
            model.composerText = savedDraft
        }
        model.onDraftChanged = { [weak self] text, mimes in
            self?.updateDraft(sessionID: sessionID, text: text, attachmentMimeTypes: mimes)
        }
        model.onToast = { [weak self] request in self?.onToast(request, sessionID) }
        model.worktree.onAccepted = { [weak self] kind in self?.follow(kind, in: sessionID) }
        model.worktree.onDetail = { [weak self] detail in
            guard let self,
                  let settled = self.pendingOperations.settle(sessionID: sessionID, with: detail) else { return }
            self.report(settled, detail)
        }
        wireAccountDefaults(model)
        model.managedRunner = managedRunner
        model.onRunnersRead = { [weak self] rows in self?.onRunnersRead(rows) }
        model.holdsPublishes = inBackground
        seedSessionContext(model)
        if let record = pendingRecords.removeValue(forKey: sessionID) { model.openRecord(record) }
        return model
    }

    private func follow(_ kind: PendingSessionOperations.Kind, in sessionID: String) {
        pendingOperations.track(kind, sessionID: sessionID)
        guard operationsPoll == nil else { return }
        operationsPoll = Task { [weak self] in await self?.pollOperations() }
    }

    /// Read each followed session at web's cadence for the same watch (a 3s `refetchInterval`) until
    /// nothing is left to follow.
    private func pollOperations() async {
        while !Task.isCancelled, !pendingOperations.isEmpty {
            // In flight and visible only: no event reports an operation settling, and while the app
            // cannot be seen nobody is watching for it — shown again, it reads at once.
            await VisibilityGate.app.pause(3)
            for operation in pendingOperations.operations where !Task.isCancelled {
                do {
                    let detail = try await api.sessionDetail(operation.sessionID)
                    guard let settled = pendingOperations.settle(operation, with: detail) else { continue }
                    report(settled, detail)
                    // This read beat the bar's own poll to the answer; the bar on screen reads it too
                    // rather than trail the card by up to a poll.
                    if settled.sessionID == streamingSessionID {
                        await models[settled.sessionID]?.worktree.loadDetail()
                    }
                } catch APIError.http(let status, _) where status == 404 {
                    pendingOperations.drop(operation)   // deleted: there's no result left to report
                } catch APIError.unauthorized {
                    pendingOperations.drop(operation)   // signed out: nobody left to report it to
                } catch {
                    // Transient — the next pass asks again.
                }
            }
        }
        // `reset` lets go of the poll it cancels; by now the slot may hold a newer one.
        if !Task.isCancelled { operationsPoll = nil }
    }

    private func report(_ operation: PendingSessionOperations.Operation, _ detail: SessionDetail) {
        guard let card = WorktreeModel.resultCard(of: operation.kind, in: detail,
                                                  l10n: OrbitL10n(UiLanguageCache.resolved(for: baseURL))) else { return }
        onToast(card, operation.sessionID)
    }

    /// Hand a console the account's permission default (read late — the `user` payload primes
    /// asynchronously) and the write-back for a Mode picked when starting a session.
    private func wireAccountDefaults(_ model: ConsoleModel) {
        model.accountDefaultPermissionMode = { [weak self] in
            guard let self else { return nil }
            return self.accountDefaultPermissionMode()
        }
        model.rememberDefaultPermissionMode = { [weak self] raw in
            self?.rememberDefaultPermissionMode(raw)
        }
    }

    /// Snapshot a console's reducer and write it, unless nothing durable changed since the last write.
    ///
    /// `synchronously: false` hands the write to a background task. Encoding a whole transcript to
    /// JSON and writing it is tens of milliseconds on a long session, and the focused console repeats
    /// it every few seconds for as long as that session streams — that does not belong on the main
    /// actor. The reducer is a `Sendable` value copy, so the task works on a stable snapshot even as
    /// the live one keeps folding in events. Two writes for the same session can in principle land out
    /// of order, which at worst leaves the on-disk *cache* a few seconds behind — reopening then
    /// resumes the stream from the older `maxSeq` and re-fetches the difference, so nothing is lost.
    ///
    /// The default stays synchronous for the paths that must complete before the process can go away
    /// (`persistAll` at `.background` / sign-out).
    private func persist(_ sessionID: String, _ model: ConsoleModel, synchronously: Bool = true) {
        // A window opened at a record ends at a gap, not at the tail: restored, it would resume the
        // stream from its own end and replay the whole gap. The last window that reached the tail
        // stays on disk instead.
        guard !model.detached else { return }
        let reducer = model.snapshotReducer()
        // Nothing durable the disk copy lacks: no newer event, and no reply a translation was folded
        // into since. Claimed before the write (see `TranscriptSaveLedger.claim`).
        guard saved.claim(sessionID, reducer) else { return }
        guard !synchronously else {
            store.save(sessionID: sessionID, reducer: reducer)
            return
        }
        let store = self.store   // capture the Sendable store, never `self` (main-actor isolated)
        Task.detached(priority: .utility) {
            store.save(sessionID: sessionID, reducer: reducer)
        }
    }

    private func evict(_ sessionID: String) {
        // Off-main too: eviction happens while navigating between sessions, which is exactly when the
        // main thread is busy laying out the console being opened.
        if let model = models[sessionID] {
            persist(sessionID, model, synchronously: false)
            model.stopStreaming()
        }
        if streamingSessionID == sessionID { streamingSessionID = nil }
        models[sessionID] = nil
        observedCells[sessionID]?.model = nil
    }
}

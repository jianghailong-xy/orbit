import Foundation
import Observation
import OrbitKit

/// The Tasks page narrowed to the tasks one session created: where the `View all in Tasks ›` of that
/// session's "Tasks created here" card lands, drawn as the page's removable `Created in ‹session›`
/// chip. The title is only for the chip; the id is the scope.
struct TaskCreatorFilter: Equatable {
    let sessionID: String
    let sessionTitle: String
}

/// Drives the shared native Tasks section. Every scope uses the interactive paged endpoint;
/// named-list detail may contain tens of thousands of embedded tasks and is never a list refresh
/// primitive. One instance is owned by `AppModel`, so navigation, selection and detail share state.
@MainActor
@Observable
final class TasksModel {
    private(set) var items: [TaskItem] = []
    private(set) var lists: [TaskListSummary] = []
    private(set) var unlistedCount = 0

    var scope: TaskScope = .all
    /// A scope on top of `scope`, like the list the server narrows by: only the tasks this session
    /// created (`creatorSessionId` on the page, its counts and its events). Set by
    /// `showCreated(in:)`, dropped by the chip's ✕ or by picking a scope.
    private(set) var creatorFilter: TaskCreatorFilter?
    /// Whose tasks, in a team: the reader's, or everything the team shares. Every list opens on Mine.
    private(set) var workScope = WorkScope.mine
    /// How many tasks the team shares in this scope; nil in a person's own account.
    private(set) var teamTotal: Int?
    /// The tab the page opens on is the one the reader last picked, else All — the web's rule, so
    /// both clients open an account onto the same list. Only a chip writes it back
    /// (`selectFilter`); a session's View all showing everything is not the reader choosing All.
    var filter: TaskFilter = TaskListLogic.initialFilter(
        remembered: UserDefaults.standard.string(forKey: TasksModel.filterDefaultsKey))
    static let filterDefaultsKey = "orbit.tasks.filter"
    var searchText = ""
    /// The labels the page is narrowed to. A scope like the list, not a filter over loaded rows:
    /// the server applies labels before it counts, so the chips narrow with the rows (web `labels`).
    private(set) var labelFilter: [String] = []
    /// Tasks or Batches — the web's segmented control, kept in the one trailing menu here.
    var viewMode: TaskListViewMode = .tasks
    /// Happening now: running, queued, in progress or failed, fetched apart from the paged rows,
    /// which are newest-first and would never reach them (`GET /tasks/active`).
    private(set) var pinned: [TaskItem] = []
    private(set) var pinnedTotal = 0
    /// Every label in scope with its tallies — Batches, and the labels sheet's choices.
    private(set) var labelSummary: TaskLabelSummary?
    private(set) var openingConsole = false
    private var pinnedGeneration = 0
    private var labelsGeneration = 0
    var sort: TaskSort = .created {
        didSet {
            guard sort != oldValue else { return }
            // Web starts a newly selected field ascending; Created's natural baseline is newest-first.
            descending = sort == .created
        }
    }
    var descending = true

    private(set) var nextCursor: String?
    private(set) var pageCounts: TaskPageCounts?
    private(set) var countsRefreshedAt: Date?
    private(set) var loading = false
    private(set) var loadingMore = false
    private(set) var navigationLoading = false
    private(set) var sectionActive = false

    private(set) var detail: TaskItem?
    private(set) var detailLoading = false
    private(set) var detailMissing = false
    private(set) var detailErrorText: String?
    private(set) var selectedDetailID: String?
    var onSelectedDetailMissing: ((String) -> Void)?
    private(set) var dependencyCandidates: [TaskItem] = []
    private(set) var dependencyCandidatesLoading = false
    private(set) var mutatingTaskIDs: Set<String> = []
    var errorText: String?
    /// The refusal a Run met when the task was already somebody else's, as structure rather than as
    /// the server's sentence. Every other failure still reads its own words out of `errorText`.
    private(set) var runConflict: TaskRunHandoff.Conflict?

    private let api: APIClient
    private var listGeneration = 0
    private var loadMoreGeneration = 0
    private var navigationGeneration = 0
    private var countsGeneration = 0
    private var countsTask: Task<Void, Never>?
    private var countsScopeKey: String?
    private var pendingForcedCountsRefresh = false
    private var countsInvalidationVersion = 0
    private var countsCommittedVersion = 0
    private var countsRetryNotBefore = Date.distantPast
    private var detailGeneration = 0
    private var dependencyGeneration = 0
    private var loadedListTitle: String?
    /// A request can be in flight without ever becoming the page the UI committed. Keeping these
    /// keys separate prevents an event from treating old-scope counts as the seed for a new query.
    private var requestedSnapshotKey: String?
    private var committedSnapshotKey: String?
    private var eventSeedRetryKey: String?
    private var eventSeedRetryNotBefore = Date.distantPast
    /// AppModel serializes control events, but local mutations and pull/periodic refreshes have
    /// independent callers. Fold coarse and exact control work through one trailing-edge drain so
    /// a one-row read can never invalidate and silently replace a required delete/cascade resync.
    private var refreshDrainRunning = false
    private var pendingFullRefresh = false
    private var pendingChangedTaskIDs: Set<String> = []

    init(baseURL: URL, tokenStore: TokenStore) {
        api = APIClient(baseURL: baseURL, tokenStore: tokenStore)
    }

    var activeLists: [TaskListSummary] {
        lists.filter { !TaskListLogic.listIsCompleted($0) }
    }

    var completedLists: [TaskListSummary] {
        lists.filter(TaskListLogic.listIsCompleted)
    }

    var scopeTitle: String { scopeTitle(OrbitL10n(.en)) }

    func scopeTitle(_ l10n: OrbitL10n) -> String {
        switch scope {
        case .all:      return l10n.taskList.allTasks
        case .unlisted: return l10n.taskList.noList
        case .list(let id):
            return lists.first(where: { $0.id == id })?.title ?? loadedListTitle
                ?? l10n.t(OrbitL10n.Projects.listUntitledList)
        }
    }

    /// The rows after the active filter/search and client-side sort. Applying filter/search again
    /// to server-filtered pages is intentional and keeps event-inserted rows on the same predicate.
    var visible: [TaskItem] {
        let filtered = TaskListLogic.filtered(items, filter)
        let searched = TaskListLogic.searched(filtered, query: searchText)
        return TaskListLogic.sorted(searched, by: sort, descending: descending)
    }

    var overview: TaskOverview {
        if let pageCounts { return TaskListLogic.overview(pageCounts) }
        return TaskListLogic.overview(items)
    }

    var availableFilters: [TaskFilter] {
        TaskListLogic.availableFilters(overview: overview, current: filter)
    }

    var hasMore: Bool { nextCursor != nil }
    var hasBusyTasks: Bool { overview.running > 0 || overview.queued > 0 }

    /// Drives SwiftUI `.task(id:)`. Every scope is paged and filtered by the server; named lists
    /// used to embed their complete task collection, which made opening a large list a multi-MB
    /// response and made every event-driven refresh repeat it.
    var queryKey: String {
        let q = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
        return "\(workScope.rawValue)|\(scope.id)|\(filter.rawValue)|\(q)|\(creatorFilter?.sessionID ?? "")|\(labelFilter.joined(separator: ","))"
    }

    /// What the scope counts are read for: the list, creator and label scopes together, since all
    /// three narrow them.
    private var countsScope: String {
        "\(scope.id)|\(creatorFilter?.sessionID ?? "")|\(labelFilter.joined(separator: ","))"
    }

    /// The `projectId` every read of this page sends: `none` on the browsing scopes (the tasks filed
    /// under no project), nothing on a list the reader opened or one conversation's tasks.
    var projectScope: String? {
        TaskListLogic.projectScope(scope, creatorSessionID: creatorFilter?.sessionID)
    }

    /// Whether Happening now is pinned over the rows (web: the unfiltered tab of a browsing view).
    var pinsHappeningNow: Bool {
        viewMode == .tasks
            && TaskListLogic.pinsHappeningNow(filter: filter, creatorSessionID: creatorFilter?.sessionID,
                                              labels: labelFilter)
    }

    /// The pinned rows, ranked by live state (running, queued, in progress, failed) — the web's
    /// `compareTasksBy(status)` over the complete strip.
    var visiblePinned: [TaskItem] {
        guard pinsHappeningNow else { return [] }
        return TaskListLogic.sorted(pinned, by: .status, descending: false)
    }

    /// The rows below Happening now: the page's own, less any row already pinned above them — the
    /// same row twice reads as two tasks.
    var visibleRest: [TaskItem] {
        let pinnedKeys = Set(visiblePinned.map { PublicID.storageKey($0.id) })
        guard !pinnedKeys.isEmpty else { return visible }
        return visible.filter { !pinnedKeys.contains(PublicID.storageKey($0.id)) }
    }

    /// The lists the title switcher offers: the owner's own, not a project's (those are reached
    /// from the project's page, and their tasks are not on this one).
    var switcherActiveLists: [TaskListSummary] {
        activeLists.filter { !TaskListLogic.isProjectOnlyList($0) }
    }
    var switcherCompletedLists: [TaskListSummary] {
        completedLists.filter { !TaskListLogic.isProjectOnlyList($0) }
    }

    func item(_ id: String) -> TaskItem? {
        items.first { $0.id == id }
    }

    func isMutating(_ id: String) -> Bool { mutatingTaskIDs.contains(id) }

    /// Switch list scope as one UI transaction. The web keeps the tab the reader last picked across
    /// scopes and scopes the search and labels to the route, so a newly opened list keeps its tab,
    /// starts with a clean search and no labels, and orders newest-first.
    func selectScope(_ newScope: TaskScope) {
        guard scope != newScope || creatorFilter != nil else { return }
        resetSnapshot()
        scope = newScope
        creatorFilter = nil
        labelFilter = []
        searchText = ""
        sort = .created
        descending = true
    }

    func selectWorkScope(_ newScope: WorkScope) {
        guard newScope != workScope else { return }
        resetSnapshot()
        workScope = newScope
    }

    /// The tallies are the reader's own tasks, so the team's list shows none of them.
    var showsTallies: Bool { workScope == .mine }

    /// A chip: the tab, remembered for the next time the page opens.
    func selectFilter(_ newFilter: TaskFilter) {
        filter = newFilter
        UserDefaults.standard.set(newFilter.rawValue, forKey: Self.filterDefaultsKey)
    }

    /// Narrow the page to these labels (all of them, as the server reads it), or widen it back.
    func applyLabels(_ labels: [String]) {
        guard labels != labelFilter else { return }
        resetSnapshot()
        labelFilter = labels
    }

    func removeLabel(_ label: String) {
        applyLabels(labelFilter.filter { $0 != label })
    }

    /// `View all in Tasks ›` on a session's card: everything that session created, on every status —
    /// the reader asked for all of it, not the part that happens to be runnable.
    func showCreated(in creator: TaskCreatorFilter) {
        resetSnapshot()
        scope = .all
        creatorFilter = creator
        labelFilter = []
        filter = .all
        searchText = ""
        sort = .created
        descending = true
    }

    /// The chip's ✕: back to the whole scope, keeping the status and search the reader is on.
    func clearCreatorFilter() {
        guard creatorFilter != nil else { return }
        resetSnapshot()
        creatorFilter = nil
    }

    /// Drop everything read for the scope being left, so nothing counted or listed under it can
    /// land in the next one.
    private func resetSnapshot() {
        countsGeneration &+= 1
        countsTask?.cancel()
        countsTask = nil
        countsScopeKey = nil
        pendingForcedCountsRefresh = false
        countsInvalidationVersion = 0
        countsCommittedVersion = 0
        countsRetryNotBefore = .distantPast
        items = []
        pageCounts = nil
        countsRefreshedAt = nil
        nextCursor = nil
        loadMoreGeneration &+= 1
        loadingMore = false
        loadedListTitle = nil
        requestedSnapshotKey = nil
        committedSnapshotKey = nil
        eventSeedRetryKey = nil
        eventSeedRetryNotBefore = .distantPast
        errorText = nil
        // The strip and the label table are read for a scope too; the next `load` reads both again.
        pinned = []
        pinnedTotal = 0
        labelSummary = nil
    }

    /// The section, not its list column, owns event-driven work. On compact iPhone navigation the
    /// list disappears while its detail is pushed, but the Tasks section is still foreground.
    func setSectionActive(_ active: Bool) {
        guard sectionActive != active else { return }
        sectionActive = active
        if active {
            if countsInvalidationVersion != countsCommittedVersion {
                scheduleCountsRefresh(force: true)
            }
        } else {
            listGeneration &+= 1
            loadMoreGeneration &+= 1
            detailGeneration &+= 1
            loading = false
            loadingMore = false
            detailLoading = false
        }
    }

    /// Mirror AppModel's live selection into the detail store. Background refreshes consult this
    /// value after every await, so a response captured for A can never replace a newly selected B.
    func setSelectedDetailID(_ id: String?) {
        guard selectedDetailID != id else { return }
        selectedDetailID = id
        clearDetail()
    }

    // MARK: list/navigation loading

    /// Load the selected query from scratch. The page returns only bounded rows + cursor;
    /// scope-wide tab/progress counts have an independent single-flight keyed by scope, so neither
    /// filter/search nor pagination runs an unneeded table-wide count.
    @discardableResult
    func load(refreshCounts: Bool = false) async -> Bool {
        listGeneration &+= 1
        loadMoreGeneration &+= 1
        loadingMore = false
        let generation = listGeneration
        let key = queryKey
        requestedSnapshotKey = key
        loading = true
        errorText = nil
        defer { if generation == listGeneration { loading = false } }

        scheduleCountsRefresh(force: refreshCounts)
        // The strip and the label table are their own bounded reads, beside the page rather than
        // in front of it: the first rows never wait on them.
        Task { await self.loadPinned() }
        if api.account != nil { Task { await self.loadTeamTotal() } }
        if viewMode == .batches || labelSummary == nil { Task { await self.loadLabelSummary() } }

        do {
            // Deep links can select a list before the navigation summaries arrive. Fetch only its
            // header in that rare case; task rows always come from the bounded page endpoint.
            if case .list(let id) = scope,
               lists.first(where: { $0.id == id }) == nil,
               let header = try? await api.taskListHeader(id),
               generation == listGeneration, key == queryKey {
                loadedListTitle = header.title
            }
            // Header hydration can be slower than a task event or a scope change. Do not launch a
            // page request that is already known to be obsolete just because the optional header
            // request finally returned.
            guard generation == listGeneration, key == queryKey else { return false }

            let query = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
            let response = try await api.taskPage(limit: 200, status: filter.queryValue,
                                                  listId: scope.listQueryValue,
                                                  query: query.isEmpty ? nil : query,
                                                  counts: .none,
                                                  creatorSessionId: creatorFilter?.sessionID,
                                                  projectId: projectScope,
                                                  labels: labelFilter, scope: workScope)
            guard generation == listGeneration, key == queryKey else { return false }
            items = response.items
            // Be liberal toward a transitional server that still includes this block, but current
            // `counts=none` responses omit it and the independent scope request owns the value.
            if let counts = response.counts { pageCounts = counts }
            nextCursor = response.nextCursor
            committedSnapshotKey = key
            if eventSeedRetryKey == key {
                eventSeedRetryKey = nil
                eventSeedRetryNotBefore = .distantPast
            }
            return true
        } catch {
            if isCancellation(error) {
                if generation == listGeneration, key == queryKey,
                   committedSnapshotKey != key {
                    requestedSnapshotKey = nil
                }
                return false
            }
            guard generation == listGeneration, key == queryKey else { return false }
            errorText = friendly(error)
            return false
        }
    }

    /// Start at most one scope-count request. This unstructured task deliberately survives a
    /// SwiftUI query task being cancelled when the user types another search character: the count
    /// depends only on scope, so restarting it would repeat the expensive work for no new answer.
    private func scheduleCountsRefresh(force: Bool) {
        let key = countsScope
        let requestedForce = force || pendingForcedCountsRefresh
        guard requestedForce || pageCounts == nil else { return }
        if countsScopeKey == key, countsTask != nil {
            // A force can represent a mutation committed after the active request took its DB
            // snapshot. Reuse it for display latency, but always follow it with one fresh pass.
            if force { pendingForcedCountsRefresh = true }
            return
        }

        guard Date() >= countsRetryNotBefore else {
            if requestedForce { pendingForcedCountsRefresh = true }
            return
        }

        countsGeneration &+= 1
        let generation = countsGeneration
        let listID = scope.listQueryValue
        let creatorID = creatorFilter?.sessionID
        let projectID = projectScope
        let labels = labelFilter
        let coveredInvalidationVersion = countsInvalidationVersion
        countsTask?.cancel()
        pendingForcedCountsRefresh = false
        countsScopeKey = key
        countsTask = Task { @MainActor [weak self] in
            guard let self else { return }
            let response = try? await self.api.taskCounts(listId: listID, creatorSessionId: creatorID,
                                                          projectId: projectID, labels: labels)
            guard !Task.isCancelled,
                  self.countsGeneration == generation,
                  self.countsScope == key else { return }
            if let response {
                self.pageCounts = response
                self.countsRefreshedAt = Date()
                self.countsCommittedVersion = coveredInvalidationVersion
                self.countsRetryNotBefore = .distantPast
            } else {
                self.countsRetryNotBefore = Date().addingTimeInterval(15)
            }
            self.countsTask = nil
            self.countsScopeKey = nil
            if self.pendingForcedCountsRefresh {
                self.pendingForcedCountsRefresh = false
                self.scheduleCountsRefresh(force: true)
            }
        }
    }

    func loadMore() async {
        guard let cursor = nextCursor, !loadingMore, !loading else { return }
        let generation = listGeneration
        loadMoreGeneration &+= 1
        let moreGeneration = loadMoreGeneration
        let key = queryKey
        loadingMore = true
        defer {
            if moreGeneration == loadMoreGeneration { loadingMore = false }
        }
        do {
            let query = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
            // Later pages need rows and a cursor only. Repeating the owner-wide Ready/count
            // aggregates for every 200 rows was pure duplicate database work.
            let response = try await api.taskPage(cursor: cursor, limit: 200,
                                                  status: filter.queryValue,
                                                  listId: scope.listQueryValue,
                                                  query: query.isEmpty ? nil : query,
                                                  counts: .none,
                                                  creatorSessionId: creatorFilter?.sessionID,
                                                  projectId: projectScope,
                                                  labels: labelFilter, scope: workScope)
            guard generation == listGeneration, key == queryKey else { return }
            let existing = Set(items.map(\.id))
            items.append(contentsOf: response.items.filter { !existing.contains($0.id) })
            nextCursor = response.nextCursor
        } catch {
            if isCancellation(error) { return }
            guard generation == listGeneration, key == queryKey else { return }
            errorText = friendly(error)
        }
    }

    /// Navigation data is independent from the open list query: task-list summaries feed the
    /// drawer preview and searchable Active/Completed directory, while a one-row page supplies
    /// the No-list aggregate count.
    func loadNavigation() async {
        navigationGeneration &+= 1
        let generation = navigationGeneration
        navigationLoading = true
        defer { if generation == navigationGeneration { navigationLoading = false } }

        if let response = try? await api.taskLists(), generation == navigationGeneration {
            lists = response
        }
        guard generation == navigationGeneration else { return }
        // This surface needs one number, not the scope-wide status/running/Ready aggregate block —
        // counted over the tasks outside projects, the scope the No list page lists.
        if let response = try? await api.taskPage(limit: 1, listId: "none", counts: .total, projectId: "none"),
           generation == navigationGeneration {
            unlistedCount = response.total ?? 0
        }
    }

    /// Happening now, for the scope on screen. Bounded by the server (50, with the true total), so
    /// it is re-read whole rather than patched.
    func loadPinned() async {
        pinnedGeneration &+= 1
        let generation = pinnedGeneration
        let key = queryKey
        guard pinsHappeningNow else {
            pinned = []
            pinnedTotal = 0
            return
        }
        guard let response = try? await api.activeTasks(listId: scope.listQueryValue, projectId: projectScope,
                                                           scope: workScope),
              generation == pinnedGeneration, key == queryKey else { return }
        pinned = response.items
        pinnedTotal = response.total
    }

    private func loadTeamTotal() async {
        let key = countsScope
        let total = try? await api.taskPage(limit: 1, listId: scope.listQueryValue, counts: .total,
                                            creatorSessionId: creatorFilter?.sessionID, projectId: projectScope,
                                            labels: labelFilter, scope: .team).total
        if let total, key == countsScope { teamTotal = total }
    }

    /// The label table for the scope on screen — Batches, and the labels sheet's choices.
    func loadLabelSummary() async {
        labelsGeneration &+= 1
        let generation = labelsGeneration
        let scopeID = scope.id
        guard let response = try? await api.taskLabels(listId: scope.listQueryValue, projectId: projectScope,
                                                          scope: workScope),
              generation == labelsGeneration, scopeID == scope.id else { return }
        labelSummary = response
    }

    // MARK: several at once (Select Tasks)

    /// Run the selected tasks, at most `maxConcurrent` at once, under one press's name — drawn here,
    /// at the gesture, exactly as `execute` draws its own (`BatchExecuteRequest.triggerId`).
    func batchRun(_ ids: [String], maxConcurrent: Int) async -> Bool {
        let triggerId = PublicID.newToken()
        return await batch { try await self.api.batchExecute(
            BatchExecuteRequest(taskIds: ids, maxConcurrent: maxConcurrent, triggerId: triggerId)) }
    }

    func batchStop(_ ids: [String]) async -> Bool {
        await batch { try await self.api.batchStop(BatchStopRequest(taskIds: ids)) }
    }

    func batchAssign(_ ids: [String], assigneeId: String?) async -> Bool {
        await batch { try await self.api.batchAssign(BatchAssignRequest(taskIds: ids, assigneeId: assigneeId)) }
    }

    func batchDelete(_ ids: [String]) async -> Bool {
        await batch { try await self.api.batchDelete(BatchDeleteRequest(taskIds: ids)) }
    }

    /// One bulk write, then the whole page read again: a bulk write moves rows across tabs and
    /// tallies at once, which is exactly what the incremental per-row path is not for.
    private func batch(_ operation: @escaping () async throws -> Void) async -> Bool {
        errorText = nil
        do {
            try await operation()
            await refresh()
            return true
        } catch {
            errorText = friendly(error)
            return false
        }
    }

    /// A list's steering session: the one durable conversation the list is steered from, resolved
    /// or created by the server. Answers its id, or nil with the server's reason on screen.
    func openListConsole(_ listID: String) async -> String? {
        guard !openingConsole else { return nil }
        openingConsole = true
        defer { openingConsole = false }
        do {
            return try await api.openTaskListConsole(listID)
        } catch {
            errorText = friendly(error)
            return nil
        }
    }

    /// Reconcile every Tasks surface after reconnect or an explicit coarse invalidation. Ordinary
    /// `task.changed` events use `refreshChangedTasks` and never reach this snapshot path.
    func refresh() async {
        countsInvalidationVersion &+= 1
        pendingFullRefresh = true
        await drainRefreshQueue()
    }

    private func performFullRefresh() async {
        await loadNavigation()
        // The drawer owns navigation summaries even before a task page mounts. Do not turn a
        // reconnect/coarse nudge into a speculative page read; a live selected detail, if any, is
        // still reconciled below.
        guard sectionActive else { return }
        scheduleCountsRefresh(force: true)
        let key = queryKey
        if requestedSnapshotKey == key || committedSnapshotKey == key || loading {
            await load()
        }
        guard sectionActive else { return }
        if let id = selectedDetailID {
            _ = await loadDetail(id)
        }
    }

    /// Apply one coalesced batch of `task.changed` ids without re-reading the task page or its
    /// owner-wide aggregates. Each request returns the same lightweight row shape as the page;
    /// A full snapshot already in flight is generation-invalidated so it cannot land afterwards
    /// and overwrite the newer event state. A row 404 is deliberately coarse-fallback rather than
    /// deletion: during a rolling server upgrade the event can come from a new instance while the
    /// row request lands on an old instance that has no such route. Protocol deletions already
    /// arrive as `resync`, so no valid incremental deletion depends on interpreting this 404.
    func refreshChangedTasks(_ ids: Set<String>) async {
        guard !ids.isEmpty else { return }
        countsInvalidationVersion &+= 1
        pendingChangedTaskIDs.formUnion(ids)
        await drainRefreshQueue()
    }

    /// One model-level worker for coarse and exact task refreshes.
    ///
    /// A full pass subsumes IDs that were already pending when it starts: its reads begin after
    /// those mutations committed. IDs arriving while the awaited full pass is in flight remain in
    /// fresh pending state and run as one trailing exact pass, so neither direction can lose work.
    private func drainRefreshQueue() async {
        guard !refreshDrainRunning else { return }
        refreshDrainRunning = true
        defer { refreshDrainRunning = false }

        while pendingFullRefresh || !pendingChangedTaskIDs.isEmpty {
            if pendingFullRefresh {
                pendingFullRefresh = false
                // Claimed before the await: anything enqueued afterwards belongs to the trailing
                // pass and is therefore not cleared here.
                pendingChangedTaskIDs.removeAll(keepingCapacity: true)
                await performFullRefresh()
                continue
            }

            let batch = pendingChangedTaskIDs
            pendingChangedTaskIDs.removeAll(keepingCapacity: true)
            await performChangedTaskRefresh(batch)
        }
    }

    private func performChangedTaskRefresh(_ ids: Set<String>) async {
        guard sectionActive else { return }
        await performChangedTaskPageRefresh(ids)
        // The strip is bounded and ranked by live state, so a changed task re-reads it whole.
        if pinsHappeningNow { await loadPinned() }
        // Detail is independent from the list request generation. Even if a periodic page load
        // superseded the row pass (or the row endpoint failed), the selected detail must still be
        // read after this event; `loadDetail` rechecks the live selection before committing.
        guard sectionActive, let id = selectedDetailID, ids.contains(id) else { return }
        _ = await loadDetail(id)
    }

    private func performChangedTaskPageRefresh(_ ids: Set<String>) async {
        let key = queryKey
        // AppModel exists even when the Tasks screen has never been opened. In that state there is
        // no page to keep fresh, so doing one row read per background event is pure load; opening
        // the screen will request its bounded snapshot. A failed/active request remains eligible so
        // the next event can heal an unseeded visible page.
        guard sectionActive else { return }
        guard requestedSnapshotKey == key || committedSnapshotKey == key || loading else { return }

        // A page request that began before this event may have read its database snapshot before
        // the mutation committed. Invalidating it is correct. If no snapshot for this exact query
        // has ever committed, retry the bounded page directly instead of first hydrating one row
        // that would only flash as the entire page and then be replaced by that snapshot.
        let needsSnapshotSeed = committedSnapshotKey != key
        listGeneration &+= 1
        loadMoreGeneration &+= 1
        loading = false
        loadingMore = false
        let generation = listGeneration
        if needsSnapshotSeed {
            if eventSeedRetryKey != key {
                eventSeedRetryKey = key
                eventSeedRetryNotBefore = .distantPast
            }
            guard Date() >= eventSeedRetryNotBefore else { return }
            eventSeedRetryNotBefore = Date().addingTimeInterval(15)
            _ = await load()
            return
        }
        var needsPageReconcile = false

        for id in ids.sorted() {
            // In a team the row says nothing of which list it belongs on: only a read of the page does.
            if api.account != nil, item(id) == nil {
                needsPageReconcile = true
                continue
            }
            let changed: TaskItem
            do {
                changed = try await api.taskRow(id)
            } catch APIError.http(let status, _) where status == 404 {
                guard generation == listGeneration, key == queryKey else { return }
                await refresh()
                return
            } catch {
                if isCancellation(error) { return }
                guard generation == listGeneration, key == queryKey else { return }
                errorText = friendly(error)
                continue
            }
            guard generation == listGeneration, key == queryKey else { return }

            needsPageReconcile = applyChangedTask(changed, id: id) || needsPageReconcile
        }
        if needsPageReconcile {
            await reconcileFirstPageRows(generation: generation, key: key)
        }
    }

    @discardableResult
    private func applyChangedTask(_ changed: TaskItem?, id: String) -> Bool {
        let result = TaskPageIncrementalReducer.reduce(
            items: items,
            changed: changed,
            taskID: id,
            scope: scope,
            filter: filter,
            search: searchText,
            hasMore: nextCursor != nil,
            creatorSessionID: creatorFilter?.sessionID,
            outsideProjectsOnly: projectScope == "none",
            labels: labelFilter
        )
        items = result.items
        return result.needsPageReconcile
    }

    /// Refresh only the bounded first-page rows/cursor after an insertion crosses a partial page
    /// boundary. Aggregate counts stay cached; the next one-minute reconciliation updates them.
    private func reconcileFirstPageRows(generation: Int, key: String) async {
        do {
            let query = searchText.trimmingCharacters(in: .whitespacesAndNewlines)
            let response = try await api.taskPage(limit: 200, status: filter.queryValue,
                                                  listId: scope.listQueryValue,
                                                  query: query.isEmpty ? nil : query,
                                                  counts: .none,
                                                  creatorSessionId: creatorFilter?.sessionID,
                                                  projectId: projectScope,
                                                  labels: labelFilter, scope: workScope)
            guard generation == listGeneration, key == queryKey else { return }
            items = response.items
            nextCursor = response.nextCursor
        } catch {
            if isCancellation(error) { return }
            guard generation == listGeneration, key == queryKey else { return }
            errorText = friendly(error)
        }
    }

    // MARK: detail loading

    /// Returns true when the task loaded. `detailMissing` distinguishes a remote deletion (404)
    /// from a transient error so the view can pop only for the former.
    @discardableResult
    func loadDetail(_ id: String) async -> Bool {
        guard selectedDetailID == id else { return false }
        detailGeneration &+= 1
        let generation = detailGeneration
        if detail?.id != id {
            detail = nil
            attribution = nil
            attributionFailed = false
            dependencyGraph = nil
            evidence = []
        }
        detailLoading = true
        detailMissing = false
        detailErrorText = nil
        defer { if generation == detailGeneration { detailLoading = false } }
        do {
            let response = try await api.task(id)
            guard generation == detailGeneration, selectedDetailID == id else { return false }
            detail = response
            return true
        } catch APIError.http(let status, _) where status == 404 {
            guard generation == detailGeneration, selectedDetailID == id else { return false }
            detail = nil
            detailMissing = true
            onSelectedDetailMissing?(id)
            return false
        } catch {
            guard generation == detailGeneration, selectedDetailID == id else { return false }
            detailErrorText = friendly(error)
            return false
        }
    }

    func clearDetail() {
        detailGeneration &+= 1
        detail = nil
        detailLoading = false
        detailMissing = false
        detailErrorText = nil
        ownerConfirmation = nil
        attribution = nil
        attributionFailed = false
        dependencyGraph = nil
        evidence = []
    }

    // MARK: the detail page's other reads

    /// Where the task on screen counts, where it was noticed, which crossing touches it and what
    /// blocks it (`GET /tasks/:id/attribution`). Nil until read; `attributionFailed` when the read
    /// failed, which the page says rather than drawing an empty block.
    private(set) var attribution: TaskAttribution?
    private(set) var attributionFailed = false

    /// The dependency component around the task on screen. Nil until read — the page draws the
    /// task's direct edges until it arrives, and keeps drawing them if it never does.
    private(set) var dependencyGraph: TaskDependencyGraph?

    func loadAttribution(_ id: String) async {
        guard selectedDetailID == id else { return }
        do {
            let view = try await api.taskAttribution(id)
            guard selectedDetailID == id else { return }
            attribution = view
            attributionFailed = false
        } catch {
            if isCancellation(error) { return }
            guard selectedDetailID == id else { return }
            attributionFailed = attribution == nil
        }
    }

    /// The task's completion evidence, oldest first (`GET /tasks/:id/evidence`) — what the page's
    /// Delivered card and its Activity read. Empty until read, and kept as it was when a read fails.
    private(set) var evidence: [TaskEvidenceRevision] = []

    func loadEvidence(_ id: String) async {
        guard selectedDetailID == id else { return }
        guard let rows = try? await api.taskEvidence(id), selectedDetailID == id else { return }
        evidence = rows
    }

    func loadDependencyGraph(_ id: String) async {
        guard selectedDetailID == id else { return }
        guard let graph = try? await api.taskDependencyGraph(id), selectedDetailID == id else { return }
        dependencyGraph = graph
    }

    /// What the task on screen is waiting on from its owner, when it declares OWNER_CONFIRMED.
    ///
    /// Read beside the detail rather than as part of it: it is one task's own question, and the
    /// panel decides from it whether it may confirm the task itself or may only point at the run
    /// that is waiting. The server scopes it to this account and to nothing else.
    private(set) var ownerConfirmation: OwnerConfirmationView?

    /// Re-read it for the task on screen. A failed read leaves the last one — which is `unread` to
    /// the panel's rule, and the rule then offers nothing rather than a `Confirm done` the door
    /// might refuse because a run had started waiting in the meantime.
    func loadOwnerConfirmation(_ id: String) async {
        guard selectedDetailID == id else { return }
        ownerConfirmation = try? await api.ownerConfirmation(taskID: id)
    }

    /// Confirm the task from its own panel — the press that answers no run, which the door takes as
    /// a null `requestId` and refuses the moment a run starts waiting. The panel only offers it
    /// while the read says nothing is waiting, and this re-reads either way so a refusal for
    /// staleness turns the button into the pointer it should have been.
    ///
    /// `requestId` answers the run that is waiting instead: the task card's Accept, offered only while
    /// that run's report has no reviewer (docs/task-run-sidebar-design.md).
    @discardableResult
    func confirmOwner(_ id: String, requestId: String? = nil) async -> Bool {
        guard selectedDetailID == id else { return false }
        mutatingTaskIDs.insert(id)
        errorText = nil
        defer { mutatingTaskIDs.remove(id) }
        do {
            _ = try await api.decideOwnerConfirmation(taskID: id, requestId.map {
                OwnerDecisionRequest(decision: .confirm, requestId: $0)
            } ?? OwnerConfirmations.panelRequest())
            await loadOwnerConfirmation(id)
            await refreshChangedTasks([id])
            _ = await loadDetail(id)
            return true
        } catch {
            errorText = friendly(error)
            await loadOwnerConfirmation(id)
            return false
        }
    }

    func clearDetailError() {
        detailErrorText = nil
    }

    // MARK: actions

    /// Run now. The press is NAMED, once, here — this method IS the gesture, called straight from
    /// the button's action, and nothing between it and the wire redraws the name.
    ///
    /// Everything below this line is the same request and reuses it: the 401 refresh-and-retry
    /// inside `APIClient.send` re-sends the very `URLRequest` it built, body included, so the
    /// server answers the second delivery from the first one's receipt instead of starting a
    /// second run. A NEW press draws a new name unconditionally — including a press over the error
    /// the last one left on screen, which is a person deciding to run the task again rather than a
    /// resend of something already in flight.
    @discardableResult
    func execute(_ id: String) async -> Bool {
        let triggerId = PublicID.newToken()
        return await mutate(id) { try await self.api.executeTask(id, triggerId: triggerId) }
    }

    @discardableResult
    func deleteTask(_ id: String) async -> Bool {
        guard !mutatingTaskIDs.contains(id) else { return false }
        mutatingTaskIDs.insert(id)
        errorText = nil
        defer { mutatingTaskIDs.remove(id) }
        do {
            try await api.deleteTask(id)
            if detail?.id == id { clearDetail() }
            // Apply the known deletion immediately. The server emits a coarse resync for delete
            // because cascaded dependency changes can affect other rows; that one trailing
            // snapshot, not every ordinary task event, reconciles the wider graph.
            listGeneration &+= 1
            loadMoreGeneration &+= 1
            loading = false
            loadingMore = false
            applyChangedTask(nil, id: id)
            // The delete can cascade into dependency/runnable rows. Queue a full pass explicitly:
            // if an older coarse pass was in flight, the generation bump above invalidated it and
            // this becomes its required trailing retry rather than losing the cascade update.
            await refresh()
            return true
        } catch {
            errorText = friendly(error)
            return false
        }
    }

    /// Re-run the check: the acceptance command once more, on the branch as it is now.
    @discardableResult
    func rerunCheck(_ id: String) async -> Bool {
        let queued = await mutate(id) { try await self.api.rerunTaskCheck(id) }
        if queued { _ = await loadDetail(id) }
        return queued
    }

    func setStatus(_ id: String, _ status: TaskStatus) async {
        _ = await mutate(id) { _ = try await self.api.updateTask(id, UpdateTaskRequest(status: status)) }
    }

    /// Take a stopped task back to Open, in place — the same task carrying the next attempt rather
    /// than a new one filed beside it, with any supersession record cleared in the same write
    /// (`TaskReopen.request`). Unlike `setStatus`, this one has no status to choose: OPEN is what
    /// the verb means, and the refusals (a verification task holding a verdict, say) are the
    /// server's, landing in `errorText` like every other mutation's.
    @discardableResult
    func reopen(_ id: String) async -> Bool {
        await mutate(id) { _ = try await self.api.updateTask(id, TaskReopen.request) }
    }

    /// `Start at`: schedule the task's one start (nil = Cancel schedule).
    @discardableResult
    func setRunAt(_ id: String, _ date: Date?) async -> Bool {
        let field: FieldUpdate<String> = date.map { .set(TaskDetailLogic.runAtISO($0)) } ?? .clear
        return await mutate(id) { _ = try await self.api.updateTask(id, UpdateTaskRequest(runAt: field)) }
    }

    /// Save the acceptance block — the fields `TaskAcceptanceDraft.patch` says moved, and only those.
    @discardableResult

    func saveAcceptance(_ id: String, _ request: UpdateTaskRequest) async -> Bool {
        await mutate(id) { _ = try await self.api.updateTask(id, request) }
    }

    /// Add one of the task's inputs: a file every run of it is given.
    @discardableResult
    func addInput(_ id: String, filename: String, mimeType: String, data: Data) async -> Bool {
        await mutate(id) {
            _ = try await self.api.uploadTaskInput(taskID: id, filename: filename, mimeType: mimeType, data: data)
        }
    }

    /// Remove an input. Runs already started keep their copy.
    func removeInput(_ id: String, inputID: String) async {
        _ = await mutate(id) { try await self.api.deleteAttachment(inputID) }
    }

    func setAutoRun(_ id: String, _ on: Bool) async {
        _ = await mutate(id) { _ = try await self.api.updateTask(id, UpdateTaskRequest(autoRunWhenReady: on)) }
    }

    func setAssignee(_ id: String, _ assigneeId: String?) async {
        let field: FieldUpdate<String> = assigneeId.map { .set($0) } ?? .clear
        _ = await mutate(id) {
            _ = try await self.api.updateTask(id, UpdateTaskRequest(assigneeId: field))
        }
    }

    func setList(_ id: String, _ listId: String?) async {
        let field: FieldUpdate<String> = listId.map { .set($0) } ?? .clear
        _ = await mutate(id) {
            _ = try await self.api.updateTask(id, UpdateTaskRequest(listId: field))
        }
    }

    /// Pin the engine and provider this task's runs use instead of the assignee workspace's — the write
    /// the task's Engine or Provider field makes (`TaskRunPin`), which clears the model with it: a model
    /// id only means something inside one engine and provider's model space.
    func pinRun(_ id: String, _ request: UpdateTaskRequest) async {
        _ = await mutate(id) {
            _ = try await self.api.updateTask(id, request)
        }
    }

    /// Take the task's run pins back — engine, provider and model — so its runs follow the assignee
    /// workspace again: the second way out of a refusal over the pinned credential.
    func clearRunPin(_ id: String) async {
        await pinRun(id, UpdateTaskRequest(engine: .clear, provider: .clear, model: .clear))
    }

    /// Pin (nil = clear) the model this task's runs use, within its effective provider.
    func setModel(_ id: String, _ model: String?) async {
        let field: FieldUpdate<String> = model.map { .set($0) } ?? .clear
        _ = await mutate(id) {
            _ = try await self.api.updateTask(id, UpdateTaskRequest(model: field))
        }
    }

    /// Suggest a tier (nil = No suggestion) for this task's runs. The coordinator's reason is
    /// cleared with it: it was written for the tier being replaced (`TaskDetailLogic.modelHintRequest`).
    func setModelHint(_ id: String, _ level: String?) async {
        _ = await mutate(id) {
            _ = try await self.api.updateTask(id, TaskDetailLogic.modelHintRequest(level))
        }
    }

    @discardableResult
    func addComment(_ id: String, _ body: String, mentions: [String] = []) async -> Bool {
        await mutate(id) {
            try await self.api.addTaskComment(
                taskID: id,
                CreateTaskCommentRequest(body: body, mentions: mentions.isEmpty ? nil : mentions)
            )
        }
    }

    @discardableResult
    func addDependency(_ id: String, dependsOn: String) async -> Bool {
        let added = await mutate(id) {
            try await self.api.addTaskDependency(
                taskID: id, AddDependencyRequest(dependsOnTaskId: dependsOn)
            )
        }
        if added { await loadDependencyGraph(id) }
        return added
    }

    func removeDependency(_ id: String, dependsOn: String) async {
        let removed = await mutate(id) {
            try await self.api.removeTaskDependency(taskID: id, dependsOnTaskID: dependsOn)
        }
        if removed { await loadDependencyGraph(id) }
    }

    /// Server-side prerequisite search, matching Web's bounded 50-row picker instead of limiting
    /// candidates to whichever filtered task rows happen to be loaded in the current list.
    func loadDependencyCandidates(query: String) async {
        dependencyGeneration &+= 1
        let generation = dependencyGeneration
        dependencyCandidatesLoading = true
        defer { if generation == dependencyGeneration { dependencyCandidatesLoading = false } }
        do {
            let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
            let response = try await api.taskPage(
                limit: 50, query: q.isEmpty ? nil : q, counts: .none
            )
            guard generation == dependencyGeneration else { return }
            dependencyCandidates = response.items
        } catch {
            if isCancellation(error) { return }
            guard generation == dependencyGeneration else { return }
            errorText = friendly(error)
        }
    }

    func clearDependencyCandidates() {
        dependencyGeneration &+= 1
        dependencyCandidates = []
        dependencyCandidatesLoading = false
    }

    func beginDependencyCandidateSearch() {
        dependencyGeneration &+= 1
        dependencyCandidates = []
        dependencyCandidatesLoading = true
    }

    /// Run one mutation at a time per task, then read back that task's lightweight row. The old
    /// implementation refreshed navigation, the complete current page and detail after every
    /// button press, duplicating the control event and paying owner-wide aggregates for a one-row
    /// change.
    private func mutate(_ id: String, _ operation: @escaping () async throws -> Void) async -> Bool {
        guard !mutatingTaskIDs.contains(id) else { return false }
        mutatingTaskIDs.insert(id)
        errorText = nil
        runConflict = nil
        defer { mutatingTaskIDs.remove(id) }
        do {
            try await operation()
            await refreshChangedTasks([id])
            return true
        } catch {
            // The one place a press on a task stops being told its answer in the server's words.
            // A Run over a task another run already holds is the reported failure, and the refusal
            // names that run — so it is kept whole and read as a way out. Anything this build has
            // no words for still falls through to the sentence the server wrote.
            if let conflict = TaskRunHandoff.readConflict(error, l10n: OrbitL10n(UiLanguageCache.resolved(for: api.baseURL))) {
                runConflict = conflict
            } else {
                errorText = friendly(error)
            }
            return false
        }
    }

    func clearRunConflict() { runConflict = nil }

    private func friendly(_ error: Error) -> String {
        if case APIError.unauthorized = error { return OrbitL10n(.en).t(OrbitL10n.Sessions.listSessionExpired) }
        if case APIError.http(_, let body) = error,
           let body, let data = body.data(using: .utf8),
           let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let message = object["message"] as? String, !message.isEmpty {
            return message
        }
        return OrbitL10n(.en).t(OrbitL10n.Sessions.listRequestFailed)
    }

    /// `errorText` in the UI language, for a view that draws it: the two sentences this model writes
    /// itself are translated, and a server's own message is shown as it was sent.
    func localizedErrorText(_ l10n: OrbitL10n) -> String? {
        errorText.map { Self.localizedError($0, l10n) }
    }

    static func localizedError(_ text: String, _ l10n: OrbitL10n) -> String {
        for key in [OrbitL10n.Sessions.listSessionExpired, OrbitL10n.Sessions.listRequestFailed]
        where text == OrbitL10n(.en).t(key) {
            return l10n.t(key)
        }
        return text
    }

    private func isCancellation(_ error: Error) -> Bool {
        if error is CancellationError { return true }
        return (error as? URLError)?.code == .cancelled
    }
}

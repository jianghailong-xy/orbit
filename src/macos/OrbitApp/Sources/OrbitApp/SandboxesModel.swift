import Foundation
import Observation
import OrbitKit

/// Settings → Sandboxes (docs/sandbox-design.md §9): every Orbit Cloud sandbox this account has had,
/// its monthly and daily core-hours usage, and on-demand per-sandbox event histories. Owned by `AppModel`,
/// so Settings' home row count and the Sandboxes page share the same reads.
@MainActor
@Observable
final class SandboxesModel {
    private(set) var sandboxes: [AccountSandbox] = []
    private(set) var usage: SandboxUsage?
    private(set) var histories: [String: [SandboxEvent]] = [:]
    private(set) var historyErrors: [String: String] = [:]
    private(set) var loadingHistory: Set<String> = []
    private(set) var loadState = ListLoadState()
    var errorText: String?
    /// Paginated active/history state matching web's `SandboxesPage.tsx` (`GET /sandboxes/account/page`).
    private(set) var activeSandboxes: [AccountSandbox] = []
    private(set) var activeTotalCount = 0
    private(set) var activeLoadState = ListLoadState()
    var activeErrorText: String?
    private(set) var historySandboxes: [AccountSandbox] = []
    private(set) var historyNextCursor: String?
    private(set) var historyTotalCount: Int?
    private(set) var historyLoadState = ListLoadState()
    private(set) var historyLoadingMore = false
    var historyErrorText: String?
    /// The type History is narrowed to (docs/sandbox-design.md S39); nil is every type.
    private(set) var kind: SandboxOS?
    /// How many of that type History has, by the server's count; nil until it answers.
    private(set) var kindTotalCount: Int?
    private(set) var kindLoadFailed = false
    /// The sandbox currently being stopped or deleted so its controls do not double-fire.
    private(set) var busyID: String?

    private static let historyPageSize = 50
    private var frozenForTests = false
    private let api: APIClient

    init(baseURL: URL, tokenStore: TokenStore, session: URLSession = .orbitREST) {
        api = APIClient(baseURL: baseURL, tokenStore: tokenStore, session: session)
    }

    var loadedSandboxes: [AccountSandbox]? {
        loadState.hasLoaded ? sandboxes : nil
    }

    var totalCount: Int {
        historyTotalCount ?? (kind == nil ? activeTotalCount : kindTotalCount ?? 0)
    }

    /// Narrows History to one type, or back to every type. The rows and the count come from the server, since this
    /// model holds only the pages it has loaded; those of the type before go at once.
    func narrow(to kind: SandboxOS?, historyOpen: Bool) async {
        guard !frozenForTests else { return }
        if kind != self.kind {
            self.kind = kind
            kindTotalCount = nil
            kindLoadFailed = false
            historySandboxes = []
            historyNextCursor = nil
            historyTotalCount = nil
            historyErrorText = nil
            historyLoadingMore = false
            historyLoadState = ListLoadState()
        }
        await loadKindTotal()
        if historyOpen, !historyLoadState.hasLoaded { await loadHistoryFirstPage() }
    }

    func loadKindTotal() async {
        guard !frozenForTests, let kind else { return }
        do {
            let page = try await api.accountSandboxesPage(scope: "active", kind: kind)
            guard kind == self.kind else { return }
            kindTotalCount = page.total
            kindLoadFailed = false
        } catch is CancellationError {
        } catch {
            if kind == self.kind { kindLoadFailed = true }
        }
    }

    func load() async {
        guard !frozenForTests else { return }
        loadState.begin()
        async let rowsTask: [AccountSandbox] = api.accountSandboxes()
        async let usageTask: SandboxUsage = api.sandboxUsage()
        do {
            let (rows, usageRead) = try await (rowsTask, usageTask)
            sandboxes = rows
            usage = usageRead
            errorText = nil
            loadState.succeed()
        } catch is CancellationError {
        } catch {
            errorText = AccountSandboxes.couldNotLoad + " " + APIClient.failureReason(error)
            loadState.fail()
        }
    }

    func loadList() async {
        guard !frozenForTests else { return }
        do {
            sandboxes = try await api.accountSandboxes()
            errorText = nil
            if !loadState.hasLoaded { loadState.succeed() }
        } catch is CancellationError {
        } catch {
            if !loadState.hasLoaded {
                errorText = AccountSandboxes.couldNotLoad + " " + APIClient.failureReason(error)
                loadState.fail()
            }
        }
    }

    func loadUsage() async {
        guard !frozenForTests else { return }
        do {
            usage = try await api.sandboxUsage()
        } catch {}
    }

    func loadHistory(_ id: String) async {
        guard !loadingHistory.contains(id) else { return }
        loadingHistory.insert(id)
        historyErrors[id] = nil
        defer { loadingHistory.remove(id) }
        do {
            histories[id] = try await api.sandboxHistory(id)
        } catch is CancellationError {
        } catch {
            historyErrors[id] = APIClient.failureReason(error)
        }
    }

    /// Stop a running or queued sandbox. Returns nil on success, else the server's reason.
    func stop(_ id: String) async -> String? {
        busyID = id
        defer { busyID = nil }
        do {
            try await api.stopSandbox(id)
            await load()
            return nil
        } catch {
            let reason = APIClient.failureReason(error)
            await load()
            return reason
        }
    }

    /// Permanently delete a sandbox and its kept disk. Returns nil on success, else the server's reason.
    func delete(_ id: String) async -> String? {
        busyID = id
        defer { busyID = nil }
        do {
            try await api.deleteSandbox(id)
            await load()
            return nil
        } catch {
            let reason = APIClient.failureReason(error)
            await load()
            return reason
        }
    }

    // MARK: - Paginated active & history reads (web SandboxesPage.tsx parity)

    func loadActiveAndUsage() async {
        guard !frozenForTests else { return }
        activeLoadState.begin()
        async let pageTask: AccountSandboxPage = api.accountSandboxesPage(scope: "active")
        async let usageTask: SandboxUsage = api.sandboxUsage()
        do {
            let (page, usageRead) = try await (pageTask, usageTask)
            activeSandboxes = page.items
            activeTotalCount = page.total
            usage = usageRead
            activeErrorText = nil
            activeLoadState.succeed()
        } catch is CancellationError {
        } catch {
            activeErrorText = AccountSandboxes.couldNotLoad + " " + APIClient.failureReason(error)
            activeLoadState.fail()
        }
    }

    func loadActive() async {
        guard !frozenForTests else { return }
        do {
            let page = try await api.accountSandboxesPage(scope: "active")
            activeSandboxes = page.items
            activeTotalCount = page.total
            activeErrorText = nil
            if !activeLoadState.hasLoaded { activeLoadState.succeed() }
        } catch is CancellationError {
        } catch {
            if !activeLoadState.hasLoaded {
                activeErrorText = AccountSandboxes.couldNotLoad + " " + APIClient.failureReason(error)
                activeLoadState.fail()
            }
        }
    }

    func loadHistoryFirstPage() async {
        guard !frozenForTests else { return }
        historyLoadState.begin()
        historyErrorText = nil
        let kind = kind
        do {
            let page = try await api.accountSandboxesPage(cursor: nil, limit: Self.historyPageSize, kind: kind)
            guard kind == self.kind else { return }
            historySandboxes = Self.dedupe(page.items)
            historyNextCursor = page.nextCursor
            historyTotalCount = page.total
            historyLoadState.succeed()
        } catch is CancellationError {
        } catch {
            guard kind == self.kind else { return }
            historyErrorText = AccountSandboxes.couldNotLoad
            historyLoadState.fail()
        }
    }

    func loadMoreHistory() async {
        guard !frozenForTests else { return }
        guard let cursor = historyNextCursor, !historyLoadingMore else { return }
        historyLoadingMore = true
        historyErrorText = nil
        let kind = kind
        defer { if kind == self.kind { historyLoadingMore = false } }
        do {
            let page = try await api.accountSandboxesPage(cursor: cursor, limit: Self.historyPageSize, kind: kind)
            guard kind == self.kind else { return }
            historySandboxes = Self.dedupe(historySandboxes + page.items)
            historyNextCursor = page.nextCursor
            historyTotalCount = page.total
        } catch is CancellationError {
        } catch {
            if kind == self.kind { historyErrorText = AccountSandboxes.couldNotLoad }
        }
    }

    /// Stop a running sandbox from the paginated Settings page, then refresh active, usage, and open history.
    func stopFromPage(_ id: String, refreshHistory: Bool) async -> String? {
        busyID = id
        defer { busyID = nil }
        do {
            try await api.stopSandbox(id)
            await loadActiveAndUsage()
            if refreshHistory { await loadHistoryFirstPage() }
            return nil
        } catch {
            let reason = APIClient.failureReason(error)
            await loadActiveAndUsage()
            if refreshHistory { await loadHistoryFirstPage() }
            return reason
        }
    }

    // MARK: - Sandbox preview actions (`POST /previews/grant`, `/sandboxes/:id/expose`, `/unexpose`)

    private(set) var busyPreviewID: String?

    func grantPreviewURL(for preview: SandboxPreview) async throws -> URL {
        guard let host = URL(string: preview.url)?.host, !host.isEmpty else {
            throw APIError.invalidResponse
        }
        let reply = try await api.grantPreview(host: host)
        guard let url = URL(string: reply.authorizationUrl) else {
            throw APIError.invalidResponse
        }
        return url
    }

    func setPreviewVisibility(sandboxID: String, preview: SandboxPreview, visibility: String) async -> String? {
        busyPreviewID = preview.id
        defer { busyPreviewID = nil }
        do {
            _ = try await api.exposeSandbox(sandboxID, port: preview.port, visibility: visibility)
            await loadActive()
            return nil
        } catch {
            let reason = APIClient.failureReason(error)
            await loadActive()
            return reason
        }
    }

    func retryPreview(sandboxID: String, preview: SandboxPreview) async -> String? {
        busyPreviewID = preview.id
        defer { busyPreviewID = nil }
        do {
            _ = try await api.exposeSandbox(sandboxID, port: preview.port)
            await loadActive()
            return nil
        } catch {
            let reason = APIClient.failureReason(error)
            await loadActive()
            return reason
        }
    }

    func removePreview(sandboxID: String, preview: SandboxPreview) async -> String? {
        busyPreviewID = preview.id
        defer { busyPreviewID = nil }
        do {
            try await api.unexposeSandbox(sandboxID, port: preview.port)
            await loadActive()
            return nil
        } catch {
            let reason = APIClient.failureReason(error)
            await loadActive()
            return reason
        }
    }

    private static func dedupe(_ rows: [AccountSandbox]) -> [AccountSandbox] {
        var seen: Set<String> = []
        var out: [AccountSandbox] = []
        out.reserveCapacity(rows.count)
        for row in rows where seen.insert(row.id).inserted {
            out.append(row)
        }
        return out
    }

    func seedForTests(
        active: [AccountSandbox],
        total: Int,
        history: [AccountSandbox] = [],
        nextCursor: String? = nil,
        usage: SandboxUsage?,
        kind: SandboxOS? = nil,
        all: [AccountSandbox]? = nil
    ) {
        frozenForTests = true
        self.kind = kind
        kindTotalCount = kind == nil ? nil : total
        activeSandboxes = active
        activeTotalCount = total
        activeErrorText = nil
        activeLoadState.succeed()
        historySandboxes = history
        historyNextCursor = nextCursor
        historyTotalCount = total
        historyErrorText = nil
        if !history.isEmpty { historyLoadState.succeed() }
        self.usage = usage
        // The iPhone page reads the whole list (`GET /sandboxes/account`): the history page holds every row.
        sandboxes = all ?? (history.isEmpty ? active : history)
        loadState.succeed()
    }
}

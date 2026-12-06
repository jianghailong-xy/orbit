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
    /// The sandbox currently being stopped or deleted so its controls do not double-fire.
    private(set) var busyID: String?

    private let api: APIClient

    init(baseURL: URL, tokenStore: TokenStore) {
        api = APIClient(baseURL: baseURL, tokenStore: tokenStore)
    }

    var loadedSandboxes: [AccountSandbox]? {
        loadState.hasLoaded ? sandboxes : nil
    }

    func load() async {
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
}

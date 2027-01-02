import Foundation
import Observation
import OrbitKit

/// Settings → Apps (`GET /services`, `/services/usage`, and per-app management operations):
/// the account's Orbit Cloud hosted apps, monthly/daily core-hours usage, logs, backups, disk, and secrets.
@MainActor
@Observable
final class ServicesModel {
    private(set) var services: [HostedService] = []
    private(set) var usage: SandboxUsage?
    private(set) var loadState = ListLoadState()
    var errorText: String?
    private(set) var busyServiceID: String?

    private var frozenForTests = false
    private let api: APIClient

    init(baseURL: URL, tokenStore: TokenStore, session: URLSession = .orbitREST) {
        api = APIClient(baseURL: baseURL, tokenStore: tokenStore, session: session)
    }

    func service(id: String?) -> HostedService? {
        guard let id else { return nil }
        return services.first { $0.id == id }
    }

    func load() async {
        guard !frozenForTests else { return }
        if !loadState.hasLoaded { loadState.begin() }
        async let listTask: [HostedService] = api.listServices()
        async let usageTask: SandboxUsage = api.serviceUsage()
        do {
            let (rows, usageRead) = try await (listTask, usageTask)
            services = rows
            usage = usageRead
            errorText = nil
            loadState.succeed()
        } catch is CancellationError {
        } catch {
            errorText = APIClient.failureReason(error)
            if !loadState.hasLoaded { loadState.fail() }
        }
    }

    func loadList() async {
        guard !frozenForTests else { return }
        do {
            services = try await api.listServices()
            errorText = nil
            if !loadState.hasLoaded { loadState.succeed() }
        } catch is CancellationError {
        } catch {
            if !loadState.hasLoaded {
                errorText = APIClient.failureReason(error)
                loadState.fail()
            }
        }
    }

    func loadUsage() async {
        guard !frozenForTests else { return }
        do {
            usage = try await api.serviceUsage()
        } catch {}
    }

    func perform(_ kind: String, id: String) async throws {
        busyServiceID = id
        defer { busyServiceID = nil }
        switch kind {
        case "start":   _ = try await api.startService(id)
        case "stop":    _ = try await api.stopService(id)
        default:        _ = try await api.restartService(id)
        }
        await loadList()
    }

    func rollback(_ id: String) async throws {
        busyServiceID = id
        defer { busyServiceID = nil }
        _ = try await api.rollbackService(id)
        await loadList()
    }

    func delete(_ id: String) async throws {
        busyServiceID = id
        defer { busyServiceID = nil }
        _ = try await api.deleteService(id)
        await loadList()
    }

    func setVisibility(_ id: String, visibility: String, untilTurnedOff: Bool = false) async throws -> HostedService {
        let updated = try await api.setServiceVisibility(id, visibility: visibility, untilTurnedOff: untilTurnedOff)
        await loadList()
        return updated
    }

    func fetchLogs(_ service: HostedService, chosen: String) async throws -> String {
        let names = service.components.map(\.name)
        if names.count <= 1 {
            return try await api.serviceLogs(service.id, tail: 200).data
        }
        if names.contains(chosen) {
            return try await api.serviceLogs(service.id, component: chosen, tail: 200).data
        }
        let width = names.map(\.count).max() ?? 0
        var out: [String] = []
        try await withThrowingTaskGroup(of: (Int, String).self) { group in
            for (idx, name) in names.enumerated() {
                group.addTask { [api] in
                    let data = try await api.serviceLogs(service.id, component: name, tail: 50).data
                    return (idx, data)
                }
            }
            var byIndex: [Int: String] = [:]
            for try await (idx, data) in group {
                byIndex[idx] = data
            }
            for (idx, name) in names.enumerated() {
                let pad = name.padding(toLength: width, withPad: " ", startingAt: 0)
                let lines = (byIndex[idx] ?? "").split(separator: "\n", omittingEmptySubsequences: true)
                for line in lines {
                    out.append("\(pad)  \(line)")
                }
            }
        }
        return out.joined(separator: "\n")
    }

    func fetchBackups(_ id: String) async throws -> ServiceBackupList {
        try await api.serviceBackups(id)
    }

    func restore(_ id: String, backupId: String? = nil, at: String? = nil) async throws {
        _ = try await api.restoreService(id, backupId: backupId, at: at)
        await loadList()
    }

    func growDisk(_ id: String, diskGiB: Int) async throws {
        _ = try await api.growServiceDisk(id, diskGiB: diskGiB)
        await loadList()
    }

    func updateEnvironment(_ id: String, component: String, mutate: (inout [String: String]) -> Void) async throws {
        let fresh = try await api.getService(id)
        var env = fresh.components.first(where: { $0.name == component })?.environment ?? [:]
        mutate(&env)
        _ = try await api.setServiceEnvironment(id, component: component, environment: env)
        await loadList()
    }

    func putSecret(_ id: String, component: String, name: String, value: String) async throws {
        _ = try await api.putServiceSecret(id, component: component, name: name, value: value)
        await loadList()
    }

    func deleteSecret(_ id: String, component: String, name: String) async throws {
        try await api.deleteServiceSecret(id, component: component, name: name)
        await loadList()
    }

    func openableURL(for service: HostedService) async throws -> URL {
        guard let raw = service.url, let direct = URL(string: raw) else {
            throw APIError.invalidResponse
        }
        if service.visibility == "owner", let host = direct.host, !host.isEmpty {
            if let reply = try? await api.grantPreview(host: host),
               let authed = URL(string: reply.authorizationUrl) {
                return authed
            }
        }
        return direct
    }

    func seedForTests(services: [HostedService], usage: SandboxUsage? = nil) {
        frozenForTests = true
        self.services = services
        self.usage = usage
        self.errorText = nil
        self.loadState.succeed()
    }
}

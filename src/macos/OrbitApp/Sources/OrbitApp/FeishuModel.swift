import Foundation
import Observation
import OrbitKit

/// Settings → Feishu: the account's own Feishu or Lark app and its groups, and the page's writes. An App Secret passes
/// through `connect` and `approve` to its request and is never kept here.
@MainActor
@Observable
final class FeishuModel {
    private(set) var integration: FeishuIntegration?
    private(set) var loadError: String?
    private(set) var groups: [FeishuChatRoute]?
    private(set) var groupsError: String?
    /// The writes on their way, by the control that started each.
    private(set) var busy: Set<String> = []

    let origin: String
    private let api: APIClient
    /// Moves with every write's answer, so a read that set out before it does not put the older state back.
    @ObservationIgnored private var revision = 0

    init(baseURL: URL, tokenStore: TokenStore) {
        api = APIClient(baseURL: baseURL, tokenStore: tokenStore)
        origin = RunnerPageFormat.origin(baseURL)
    }

    func seedForTests(_ integration: FeishuIntegration, groups: [FeishuChatRoute] = []) {
        self.integration = integration
        self.groups = groups
    }

    func load() async {
        let asked = revision
        do {
            let read = try await api.feishuIntegration()
            guard asked == revision else { return }
            if integration != read { integration = read }
            loadError = nil
        } catch {
            guard asked == revision else { return }
            loadError = APIClient.failureReason(error)
        }
    }

    func loadGroups() async {
        do {
            groups = try await api.feishuChats().routes
            groupsError = nil
        } catch {
            groupsError = APIClient.failureReason(error)
        }
    }

    // MARK: Writes. Each answers nil once done, else why not.

    func connect(platform: FeishuPlatform, appID: String, appSecret: String) async -> String? {
        await write("connect") { try await $0.connectFeishu(platform: platform, appID: appID, appSecret: appSecret) }
    }

    func change(_ key: String, _ value: JSONValue) async -> String? {
        await write(key) { try await $0.changeFeishu([key: value]) }
    }

    func saveAccess(_ access: FeishuAccessSettings) async -> String? {
        let failure = await write("access") { try await $0.saveFeishuAccess(access) }
        if failure == nil { await loadGroups() }
        return failure
    }

    func remove() async -> String? {
        await write("remove") { try await $0.removeFeishu() }
    }

    func disconnectOwner() async -> String? {
        await write("disconnect") { try await $0.disconnectFeishuOwner() }
    }

    func approve(code: String, appSecret: String, confirmReplace: Bool) async -> String? {
        await write("approve") {
            try await $0.approveFeishuSetup(code: code, appSecret: appSecret, confirmReplace: confirmReplace)
        }
    }

    func decline(code: String) async -> String? {
        await failure("decline") { try await $0.denyFeishuSetup(code: code) }
    }

    func sendTest() async -> String? {
        await failure("test") { try await $0.sendFeishuTest() }
    }

    func setGroup(_ id: String, enabled: Bool) async -> String? {
        let failure = await failure(id) { _ = try await $0.setFeishuChat(id, enabled: enabled) }
        await loadGroups()
        return failure
    }

    func removeGroup(_ id: String) async -> String? {
        let failure = await failure(id) { try await $0.removeFeishuChat(id) }
        await loadGroups()
        return failure
    }

    func connectCode() async -> Result<FeishuConnectCode, FeishuFailure> {
        await answer("code") { try await $0.feishuConnectCode() }
    }

    func startAgentSetup() async -> Result<FeishuAgentSetup, FeishuFailure> {
        await answer("agent") { try await $0.startFeishuAgentSetup() }
    }

    func setupRequest(code: String, l10n: OrbitL10n = OrbitL10n(.en)) async -> Result<FeishuSetupRequest, FeishuFailure> {
        do {
            return .success(try await api.feishuSetupRequest(code: code))
        } catch APIError.http(status: 404, body: _) {
            return .failure(FeishuFailure(reason: FeishuCopy.Words(l10n).codeNotFound))
        } catch {
            return .failure(FeishuFailure(reason: APIClient.failureReason(error)))
        }
    }

    private func write(_ key: String, _ call: (APIClient) async throws -> FeishuIntegration) async -> String? {
        await failure(key) {
            let answer = try await call($0)
            revision += 1
            integration = answer
            loadError = nil
        }
    }

    private func failure(_ key: String, _ call: (APIClient) async throws -> Void) async -> String? {
        switch await answer(key, call) {
        case .success: return nil
        case .failure(let failure): return failure.reason
        }
    }

    private func answer<T>(_ key: String, _ call: (APIClient) async throws -> T) async -> Result<T, FeishuFailure> {
        busy.insert(key)
        defer { busy.remove(key) }
        do {
            return .success(try await call(api))
        } catch {
            return .failure(FeishuFailure(reason: APIClient.failureReason(error)))
        }
    }
}

struct FeishuFailure: Error {
    let reason: String
}

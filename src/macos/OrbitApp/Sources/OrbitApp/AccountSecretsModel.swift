import Foundation
import Observation
import OrbitKit

/// Settings → Secrets (the web's lib/accountSecrets.ts): every copy of a secret on a machine, the saved secrets, and
/// the page's writes. Labels, places, states and dates only: nothing here reads a value back, and a value the owner
/// types goes up once, in `add` or `replace`, from the form that holds it.
@MainActor
@Observable
final class AccountSecretsModel {
    private(set) var grants: [SecretGrant] = []
    private(set) var saved: [SavedAccountSecret] = []
    private(set) var grantsState = ListLoadState()
    private(set) var savedState = ListLoadState()
    private(set) var grantsError: String?
    private(set) var savedError: String?
    /// The copy whose Revoke or Cancel is on its way.
    private(set) var ending: String?

    private let api: APIClient

    init(baseURL: URL, tokenStore: TokenStore) {
        api = APIClient(baseURL: baseURL, tokenStore: tokenStore)
    }

    func load() async {
        async let g: Void = loadGrants()
        async let s: Void = loadSaved()
        _ = await (g, s)
    }

    private func loadGrants() async {
        grantsState.begin()
        do {
            grants = try await api.secretGrants()
            grantsError = nil
            grantsState.succeed()
        } catch {
            grantsError = "Couldn’t load the copies: " + APIClient.failureReason(error)
            grantsState.fail()
        }
    }

    private func loadSaved() async {
        savedState.begin()
        do {
            saved = try await api.savedAccountSecrets()
            savedError = nil
            savedState.succeed()
        } catch {
            savedError = "Couldn’t load your saved secrets: " + APIClient.failureReason(error)
            savedState.fail()
        }
    }

    /// Revoke a live copy, or cancel one still waiting for delivery. Answers the toast's words.
    func end(_ grant: SecretGrant) async -> (title: String, detail: String?, failed: Bool) {
        ending = grant.id
        defer { ending = nil }
        do {
            try await api.revokeSecretGrant(grant.id)
            await load()
            return (grant.state == "PENDING_DELIVERY" ? "Delivery cancelled" : "Copy revoked",
                    "“\(grant.label)” on \(SecretsWords.machineName(grant)).", false)
        } catch {
            return ("Couldn't end the copy", APIClient.failureReason(error), true)
        }
    }

    /// Add a saved secret. Nil when it was saved, else why not.
    func add(label: String, value: String) async -> String? {
        do {
            _ = try await api.createSavedSecret(label: label, value: value)
            await load()
            return nil
        } catch {
            return APIClient.failureReason(error)
        }
    }

    /// Give a saved secret a new value. Nil when it was replaced, else why not.
    func replace(_ secret: SavedAccountSecret, value: String) async -> String? {
        do {
            try await api.replaceSavedSecret(secret.id, value: value)
            await load()
            return nil
        } catch {
            return APIClient.failureReason(error)
        }
    }

    /// Delete a saved secret, and with `revokeCopies` the live copies made from it. Nil when done, else why not.
    func delete(_ secret: SavedAccountSecret, revokeCopies: Bool) async -> String? {
        do {
            try await api.deleteSavedSecret(secret.id, revokeCopies: revokeCopies)
            await load()
            return nil
        } catch {
            return APIClient.failureReason(error)
        }
    }
}

/// The Secrets page's words and rules, as the web's lib/accountSecrets.ts has them.
enum SecretsWords {
    enum View { case active, waiting, removing, unconfirmed, removed }

    /// "Removal unconfirmed" is REMOVED with endReason RUNNER_DELETED, the one case where a copy may still be on a
    /// machine. A live copy whose scope has ended reads as Removing.
    static func view(_ grant: SecretGrant) -> View {
        if grant.state == "REMOVED" { return grant.endReason == "RUNNER_DELETED" ? .unconfirmed : .removed }
        if grant.state == "REMOVING" || grant.endReason != nil { return .removing }
        return grant.state == "PENDING_DELIVERY" ? .waiting : .active
    }

    static func isLive(_ grant: SecretGrant) -> Bool { grant.state != "REMOVED" }

    static func chip(_ view: View) -> String {
        switch view {
        case .active: return "Active"
        case .waiting: return "Waiting for delivery"
        case .removing: return "Removing"
        case .unconfirmed: return "Removal unconfirmed"
        case .removed: return "Removed"
        }
    }

    static let endReason: [String: String] = [
        "TASK_ENDED": "Task ended", "SESSION_ENDED": "Session ended", "EXPIRED": "Expired", "WITHDRAWN": "Withdrawn",
        "REVOKED": "Revoked", "MOVED": "Session moved to another machine", "RUNNER_DELETED": "Runner deleted",
        "KEY_UNREADABLE": "Machine could not read its key", "DELIVERY_FAILED": "Delivery failed",
    ]

    static func machineName(_ grant: SecretGrant) -> String { grant.runner.name ?? "Unknown machine" }

    static func exposedName(_ grant: SecretGrant) -> String { grant.envName ?? grant.filePath ?? "" }

    static func copies(_ n: Int) -> String { n == 1 ? "1 live copy" : "\(n) live copies" }

    /// How long since `iso`: "20 s", "6 min", "3 h", "2 d".
    static func span(_ iso: String, now: Date) -> String {
        let s = max(0, Int((now.timeIntervalSince(date(iso) ?? now)).rounded()))
        if s < 60 { return "\(s) s" }
        if s < 3600 { return "\(s / 60) min" }
        if s < 86_400 { return "\(s / 3600) h" }
        return "\(s / 86_400) d"
    }

    /// Why a copy waiting for delivery has not arrived, and since when.
    static func deliveryLines(_ grant: SecretGrant, now: Date) -> [String] {
        guard let hint = grant.deliveryHint else { return [] }
        let machine = machineName(grant)
        let ago = { (iso: String) in "\(span(iso, now: now)) ago" }
        if hint.reason == "RUNNER_OFFLINE" { return ["\(machine) is offline", "Last heartbeat \(ago(hint.since))"] }
        let beat = grant.runner.lastHeartbeatAt.map { ["Last heartbeat \(ago($0))"] } ?? []
        if hint.reason == "FETCHED_NOT_ACKED" { return ["\(machine) fetched it \(ago(hint.since)) but hasn't confirmed it"] + beat }
        return ["\(machine) hasn't fetched it for \(span(hint.since, now: now))"] + beat
    }

    /// "01:28" today, "Nov 12" before.
    static func shortWhen(_ iso: String, now: Date) -> String {
        guard let at = date(iso) else { return "" }
        return Calendar.current.isDate(at, inSameDayAs: now) ? time.string(from: at) : day.string(from: at)
    }

    /// "Today, 01:28" today, "Nov 2" before, "Never" unused.
    static func lastUsedWhen(_ iso: String?, now: Date) -> String {
        guard let iso, let at = date(iso) else { return "Never" }
        return Calendar.current.isDate(at, inSameDayAs: now) ? "Today, \(time.string(from: at))" : day.string(from: at)
    }

    static func dayOf(_ iso: String) -> String { date(iso).map(day.string(from:)) ?? "" }

    static func dayAndTime(_ iso: String) -> String {
        guard let at = date(iso) else { return "" }
        return "\(day.string(from: at)), \(time.string(from: at))"
    }

    static func date(_ iso: String) -> Date? { RelativeTime.parse(iso) }

    private static let time: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "HH:mm"
        return f
    }()

    private static let day: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "MMM d"
        return f
    }()
}

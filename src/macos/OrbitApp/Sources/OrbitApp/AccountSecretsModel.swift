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
    private(set) var grantsErrorReason: String?
    private(set) var savedError: String?
    private(set) var savedErrorReason: String?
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
            grantsErrorReason = nil
            grantsState.succeed()
        } catch {
            let reason = APIClient.failureReason(error)
            grantsErrorReason = reason
            grantsError = OrbitL10n(.en).t(OrbitL10n.Settings.secretsCouldNotLoadGrants) + " " + reason
            grantsState.fail()
        }
    }

    private func loadSaved() async {
        savedState.begin()
        do {
            saved = try await api.savedAccountSecrets()
            savedError = nil
            savedErrorReason = nil
            savedState.succeed()
        } catch {
            let reason = APIClient.failureReason(error)
            savedErrorReason = reason
            savedError = OrbitL10n(.en).t(OrbitL10n.Settings.secretsCouldNotLoadSaved) + " " + reason
            savedState.fail()
        }
    }

    /// Revoke a live copy, or cancel one still waiting for delivery. Answers the toast's words.
    func end(_ grant: SecretGrant, l10n: OrbitL10n = OrbitL10n(.en)) async -> (title: String, detail: String?, failed: Bool) {
        ending = grant.id
        defer { ending = nil }
        do {
            try await api.revokeSecretGrant(grant.id)
            await load()
            return (
                grant.state == "PENDING_DELIVERY"
                    ? l10n.t(OrbitL10n.Settings.secretsDeliveryCancelled)
                    : l10n.t(OrbitL10n.Settings.secretsCopyRevoked),
                l10n.t(OrbitL10n.Settings.secretsCopyOnMachine, [
                    "label": .text(grant.label),
                    "machine": .text(SecretsWords.machineName(grant, l10n: l10n)),
                ]),
                false
            )
        } catch {
            return (l10n.t(OrbitL10n.Settings.secretsEndCopyFailed), APIClient.failureReason(error), true)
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

/// The Secrets page's words and rules, backed by shared `OrbitL10n.Settings` keys matching web's lib/accountSecrets.ts.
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

    static func chip(_ view: View, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch view {
        case .active: return l10n.t(OrbitL10n.Settings.secretsChipActive)
        case .waiting: return l10n.t(OrbitL10n.Settings.secretsChipWaiting)
        case .removing: return l10n.t(OrbitL10n.Settings.secretsChipRemoving)
        case .unconfirmed: return l10n.t(OrbitL10n.Settings.secretsChipUnconfirmed)
        case .removed: return l10n.t(OrbitL10n.Settings.secretsChipRemoved)
        }
    }

    private static let endReasonKey: [String: String] = [
        "TASK_ENDED": OrbitL10n.Settings.secretsEndTaskEnded,
        "SESSION_ENDED": OrbitL10n.Settings.secretsEndSessionEnded,
        "EXPIRED": OrbitL10n.Settings.secretsEndExpired,
        "WITHDRAWN": OrbitL10n.Settings.secretsEndWithdrawn,
        "REVOKED": OrbitL10n.Settings.secretsEndRevoked,
        "MOVED": OrbitL10n.Settings.secretsEndMoved,
        "RUNNER_DELETED": OrbitL10n.Settings.secretsEndRunnerDeleted,
        "KEY_UNREADABLE": OrbitL10n.Settings.secretsEndKeyUnreadable,
        "DELIVERY_FAILED": OrbitL10n.Settings.secretsEndDeliveryFailed,
    ]

    static func endReasonLabel(_ code: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        endReasonKey[code].map { l10n.t($0) }
    }

    static func machineName(_ grant: SecretGrant, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        grant.runner.name ?? l10n.t(OrbitL10n.Settings.secretsUnknownMachine)
    }

    static func exposedName(_ grant: SecretGrant) -> String { grant.envName ?? grant.filePath ?? "" }

    static func copies(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.secretsLiveCopiesCount, ["count": .number(n)])
    }

    /// How long since `iso`: "20 s", "6 min", "3 h", "2 d".
    static func span(_ iso: String, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let s = max(0, Int((now.timeIntervalSince(date(iso) ?? now)).rounded()))
        if s < 60 { return l10n.t(OrbitL10n.Settings.secretsSpanSec, ["count": .number(s)]) }
        if s < 3600 { return l10n.t(OrbitL10n.Settings.secretsSpanMin, ["count": .number(s / 60)]) }
        if s < 86_400 { return l10n.t(OrbitL10n.Settings.secretsSpanHour, ["count": .number(s / 3600)]) }
        return l10n.t(OrbitL10n.Settings.secretsSpanDay, ["count": .number(s / 86_400)])
    }

    /// Why a copy waiting for delivery has not arrived, and since when.
    static func deliveryLines(_ grant: SecretGrant, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> [String] {
        guard let hint = grant.deliveryHint else { return [] }
        let machine = machineName(grant, l10n: l10n)
        let ago = { (iso: String) in
            l10n.t(OrbitL10n.Settings.secretsSpanAgo, ["span": .text(span(iso, now: now, l10n: l10n))])
        }
        if hint.reason == "RUNNER_OFFLINE" {
            return [
                l10n.t(OrbitL10n.Settings.secretsOffline, ["machine": .text(machine)]),
                l10n.t(OrbitL10n.Settings.secretsLastHeartbeat, ["ago": .text(ago(hint.since))]),
            ]
        }
        let beat = grant.runner.lastHeartbeatAt.map { [l10n.t(OrbitL10n.Settings.secretsLastHeartbeat, ["ago": .text(ago($0))])] } ?? []
        if hint.reason == "FETCHED_NOT_ACKED" {
            return [l10n.t(OrbitL10n.Settings.secretsFetchedNotAcked, ["machine": .text(machine), "ago": .text(ago(hint.since))])] + beat
        }
        return [l10n.t(OrbitL10n.Settings.secretsNotFetchedFor, ["machine": .text(machine), "span": .text(span(hint.since, now: now, l10n: l10n))])] + beat
    }

    /// "01:28" today, "Nov 12" before.
    static func shortWhen(_ iso: String, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let at = date(iso) else { return "" }
        return Calendar.current.isDate(at, inSameDayAs: now) ? time.string(from: at) : formatDay(at, l10n: l10n)
    }

    /// "Today, 01:28" today, "Nov 2" before, "Never" unused.
    static func lastUsedWhen(_ iso: String?, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let iso, let at = date(iso) else { return l10n.t(OrbitL10n.Settings.accessTokensExpiryNever) }
        return Calendar.current.isDate(at, inSameDayAs: now)
            ? l10n.t(OrbitL10n.Settings.secretsTodayTime, ["time": .text(time.string(from: at))])
            : formatDay(at, l10n: l10n)
    }

    static func dayOf(_ iso: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        date(iso).map { formatDay($0, l10n: l10n) } ?? ""
    }

    static func dayAndTime(_ iso: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let at = date(iso) else { return "" }
        return "\(formatDay(at, l10n: l10n)), \(time.string(from: at))"
    }

    static func date(_ iso: String) -> Date? { RelativeTime.parse(iso) }

    private static func formatDay(_ date: Date, l10n: OrbitL10n) -> String {
        if l10n.language == .en { return dayEn.string(from: date) }
        return l10n.formatDate(date, template: "MMMd")
    }

    private static let time: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "HH:mm"
        return f
    }()

    private static let dayEn: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "MMM d"
        return f
    }()
}

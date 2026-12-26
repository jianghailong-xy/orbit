import Foundation

/// The DeepSeek account balance behind one of the account's own DeepSeek keys, as Machines & models' API
/// keys and the key's page draw it (web's `DeepSeekBalance.tsx` and `lib/deepseekBalance.ts`). The server
/// asks DeepSeek with the stored key — which never reaches this client — and answers with the balance
/// of the whole account, not what Orbit or a session spent: DeepSeek has no spend API to ask.
///
/// Every amount drawn is DeepSeek's own answer. Until there is one the state is `loading`, and a read
/// that failed is `failed` with why — never a 0 standing in for a number. The words both clients say
/// alike are the web's (`DeepSeekBalanceCopyParityTests` reads them back out of the web source).
public enum DeepSeekBalance {
    // MARK: words

    public static func title(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.deepseekBalanceTitle) }
    public static func topUp(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.deepseekTopUp) }
    public static func total(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.deepseekTotal) }
    public static func granted(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.deepseekGranted) }
    public static func toppedUp(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.deepseekToppedUp) }
    public static func refresh(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.deepseekRefresh) }
    public static func retry(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Common.retry) }
    public static func updated(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.deepseekUpdated) }
    public static func lastTried(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.deepseekLastTried) }
    public static func balance(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.deepseekBalance) }
    public static func unknown(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.deepseekUnknown) }
    public static func checking(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.deepseekChecking) }
    public static func unavailable(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.deepseekUnavailable) }
    public static func failedTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.deepseekFailedTitle) }
    public static func lowTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.deepseekLowTitle) }
    public static func lowDetail(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.deepseekLowDetail) }
    public static func multiCurrency(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.deepseekMultiCurrency) }
    public static func note(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.deepseekNote) }
    public static func opensInSafari(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.deepseekOpensInSafari) }
    public static func noAmountYet(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.deepseekNoAmountYet) }
    public static func editKeyThenRetry(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.deepseekEditKeyThenRetry) }
    public static func worksWith(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersWorksWith) }
    public static func worksWithFooter(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersWorksWithFooter) }
    public static func keyHeader(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersKeyHeader) }
    public static func protocolLabel(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersProtocol) }
    public static func defaultModel(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersDefaultModel) }
    public static func endpoint(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersEndpoint) }

    public static let title = title(OrbitL10n(.en))
    public static let topUp = topUp(OrbitL10n(.en))
    /// Where DeepSeek takes a top-up. Orbit can't top up for anyone; it only opens the page.
    public static let topUpURL = URL(string: "https://platform.deepseek.com/top_up")!
    public static let total = total(OrbitL10n(.en))
    public static let granted = granted(OrbitL10n(.en))
    public static let toppedUp = toppedUp(OrbitL10n(.en))
    public static let refresh = refresh(OrbitL10n(.en))
    public static let retry = retry(OrbitL10n(.en))
    public static let updated = updated(OrbitL10n(.en))
    public static let lastTried = lastTried(OrbitL10n(.en))
    public static let balance = balance(OrbitL10n(.en))
    public static let unknown = unknown(OrbitL10n(.en))
    public static let checking = checking(OrbitL10n(.en))
    /// A DeepSeek key's row on Machines & models' API keys when there is no balance to put at its end.
    public static let unavailable = unavailable(OrbitL10n(.en))
    public static let failedTitle = failedTitle(OrbitL10n(.en))
    public static let lowTitle = lowTitle(OrbitL10n(.en))
    public static let lowDetail = lowDetail(OrbitL10n(.en))
    public static let multiCurrency = multiCurrency(OrbitL10n(.en))
    /// The web's note, in the fewer words a phone's footnote has room for.
    public static let note = note(OrbitL10n(.en))
    public static let opensInSafari = opensInSafari(OrbitL10n(.en))
    public static let noAmountYet = noAmountYet(OrbitL10n(.en))
    /// What to do about a rejected key: change it with the page's Edit key.
    public static let editKeyThenRetry = editKeyThenRetry(OrbitL10n(.en))
    /// The web key page's list of the engines a key works with, a row each.
    public static let worksWith = worksWith(OrbitL10n(.en))
    /// Under Works with on a phone (board iOS 2 ①): where the key is picked for a session.
    public static let worksWithFooter = worksWithFooter(OrbitL10n(.en))
    /// The key itself, under its engines (board iOS 2 ②): its protocol, default model and endpoint.
    public static let keyHeader = keyHeader(OrbitL10n(.en))
    public static let protocolLabel = protocolLabel(OrbitL10n(.en))
    public static let defaultModel = defaultModel(OrbitL10n(.en))
    public static let endpoint = endpoint(OrbitL10n(.en))

    // MARK: which keys

    private static let presets: Set<String> = ["deepseek", "deepseek-harness"]

    /// Whether one of the account's own providers (GET /providers/mine) has a DeepSeek account balance:
    /// a stored key of DeepSeek's — one of its two presets, or a custom endpoint on DeepSeek's own
    /// host. The server applies the same test (deepseek-balance.ts) and refuses any other provider.
    public static func applies(to provider: ConfiguredProvider) -> Bool {
        guard provider.hasApiKey == true else { return false }
        if let preset = provider.presetSlug { return presets.contains(preset) }
        guard let base = provider.baseUrl, let host = URL(string: base)?.host else { return false }
        return host.lowercased() == "api.deepseek.com"
    }

    /// The account's own DeepSeek key a row of Machines & models' API keys stands for — the row that opens
    /// the key's page and ends with its balance. A row of the pickers' catalogue (GET /providers) carries
    /// no id or endpoint, so a row is matched by slug among the account's own providers (GET
    /// /providers/mine), which the page's own list is. Nil for any other row.
    public static func key(for row: ConfiguredProvider, mine: [ConfiguredProvider]) -> ConfiguredProvider? {
        mine.first { $0.slug == row.slug && $0.providerID != nil && applies(to: $0) }
    }

    // MARK: what a read comes to

    public enum Failure: Equatable, Sendable {
        /// DeepSeek refused the key (401/403).
        case keyRejected
        /// DeepSeek was not reached, or not in time.
        case network
        /// DeepSeek answered with an error, or with something that is not a balance.
        case upstream
        /// The request never got an answer from Orbit's server.
        case unreachable
    }

    public enum State: Equatable, Sendable {
        case loading
        /// DeepSeek's balance, one entry per currency; `low` when DeepSeek says the account can't pay
        /// for more requests (`is_available` false).
        case read(balances: [ProviderBalanceAmount], low: Bool, fetchedAt: String, sharedWith: [ProviderBalanceSibling])
        /// No balance: why, in the server's sentence or the request's, and when it was tried.
        case failed(Failure, message: String, triedAt: String?)
    }

    public static func state(_ reading: ProviderBalanceReading?, l10n: OrbitL10n = OrbitL10n(.en)) -> State {
        guard let reading else { return .loading }
        switch reading {
        case .unreachable(let why):
            return .failed(.unreachable, message: why, triedAt: nil)
        case .answered(let answer):
            if answer.ok {
                // A read with no currency in it is no balance at all — never an empty, or zero, one.
                guard let balances = answer.balances, !balances.isEmpty, let available = answer.isAvailable else {
                    return .failed(.upstream, message: failedTitle(l10n), triedAt: answer.fetchedAt)
                }
                return .read(balances: balances, low: !available, fetchedAt: answer.fetchedAt,
                             sharedWith: answer.sharedWith ?? [])
            }
            let failure: Failure
            switch answer.reason {
            case "KEY_REJECTED": failure = .keyRejected
            case "NETWORK": failure = .network
            default: failure = .upstream
            }
            return .failed(failure, message: answer.message ?? failedTitle(l10n), triedAt: answer.fetchedAt)
        }
    }

    /// What a failure says: the server's sentence about what happened, then — for a rejected key —
    /// what to do about it from here.
    public static func detail(_ failure: Failure, message: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        failure == .keyRejected ? "\(message) \(editKeyThenRetry(l10n))" : message
    }

    /// What a DeepSeek key's row says at its end on Machines & models' API keys: the total — every currency,
    /// red once the account can't pay — or "Unavailable", orange, when there is no balance to show.
    /// Nothing while it loads.
    public static func rowValue(_ state: State, l10n: OrbitL10n = OrbitL10n(.en)) -> PoolStatus? {
        switch state {
        case .loading:
            return nil
        case .read(let balances, let low, _, _):
            let totals = balances.map { amount($0.totalBalance, currency: $0.currency) }
            return PoolStatus(label: totals.joined(separator: " · "), tone: low ? .danger : .neutral)
        case .failed:
            return PoolStatus(label: unavailable(l10n), tone: .warning)
        }
    }

    /// The footnote's last line about the other providers holding the same key, in three parts so
    /// their names can be set in bold: "Same DeepSeek account as ", "DeepSeek Harness", " — both show
    /// this balance." Nil when no other provider holds it.
    public static func sameAccount(_ siblings: [ProviderBalanceSibling], l10n: OrbitL10n = OrbitL10n(.en)) -> (lead: String, names: String, tail: String)? {
        guard let last = siblings.last else { return nil }
        let names = siblings.count == 1
            ? last.label
            : siblings.dropLast().map(\.label).joined(separator: ", ") + " and " + last.label
        let tail = l10n.t(siblings.count == 1 ? OrbitL10n.Settings.deepseekSameAccountTailOne : OrbitL10n.Settings.deepseekSameAccountTailMany)
        return (lead: l10n.t(OrbitL10n.Settings.deepseekSameAccountLead), names: names, tail: tail)
    }

    // MARK: amounts and times

    /// An amount as DeepSeek wrote it, with two decimals and its currency's sign: "¥110.00", "$5.00",
    /// "¥12,345.60", or "12.30 EUR" for a currency without one here (web's `formatBalance`).
    public static func amount(_ value: String, currency: String) -> String {
        let text = Double(value).map(twoDecimals) ?? value
        switch currency {
        case "CNY": return "¥\(text)"
        case "USD": return "$\(text)"
        default: return "\(text) \(currency)"
        }
    }

    private static func twoDecimals(_ number: Double) -> String {
        let fixed = String(format: "%.2f", Swift.abs(number))
        let parts = fixed.split(separator: ".", maxSplits: 1)
        var whole = String(parts[0])
        var grouped = ""
        while whole.count > 3 {
            grouped = "," + whole.suffix(3) + grouped
            whole = String(whole.dropLast(3))
        }
        return (number < 0 ? "-" : "") + whole + grouped + "." + (parts.count > 1 ? parts[1] : "00")
    }

    /// One currency's granted and topped-up shares of its bar, each 0…1.
    public struct Split: Equatable, Sendable {
        public let granted: Double
        public let toppedUp: Double
    }

    /// The shares of one currency's bar — nil when DeepSeek's two parts add up to nothing to split.
    public static func split(_ amount: ProviderBalanceAmount) -> Split? {
        guard let granted = Double(amount.grantedBalance), let toppedUp = Double(amount.toppedUpBalance),
              granted >= 0, toppedUp >= 0, granted + toppedUp > 0 else { return nil }
        return Split(granted: granted / (granted + toppedUp), toppedUp: toppedUp / (granted + toppedUp))
    }

    /// "Just now", "2 min ago", "3 h ago", "2 d ago": when the server last asked DeepSeek (web's
    /// `balanceAgo`, as a value rather than inside a sentence).
    public static func ago(_ iso: String, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let date = RelativeTime.parse(iso) else { return unknown(l10n) }
        let minutes = Int(now.timeIntervalSince(date) / 60)
        if minutes < 1 { return l10n.t(OrbitL10n.Settings.deepseekAgoJustNowCap) }
        if minutes < 60 { return l10n.t(OrbitL10n.Settings.deepseekAgoMin, ["count": .number(minutes)]) }
        let hours = minutes / 60
        return hours < 24
            ? l10n.t(OrbitL10n.Settings.deepseekAgoHour, ["count": .number(hours)])
            : l10n.t(OrbitL10n.Settings.deepseekAgoDay, ["count": .number(hours / 24)])
    }

    // MARK: the key itself

    /// The engines a key's sessions can run on, by their CLIs' names, default first: a DeepSeek key's
    /// Claude Code, OpenCode and DeepSeek Harness.
    public static func engines(of provider: ConfiguredProvider) -> [String] {
        ProviderEngines.of(provider).map(ProviderEngines.cliName)
    }

    /// The same engines as one value — "Claude Code · OpenCode · DeepSeek Harness" — for a row with room
    /// for one.
    public static func engine(of provider: ConfiguredProvider) -> String {
        engines(of: provider).joined(separator: " · ")
    }

    /// What the page's footer says under the key (board iOS 2 ③): turning a key off stops it on every
    /// engine it runs on — "Claude Code, OpenCode and DeepSeek Harness" — not on one of them (contract §3.6).
    public static func turnOffNote(_ provider: ConfiguredProvider, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let names = engines(of: provider)
        guard let last = names.last else { return nil }
        let list = names.count > 1 ? names.dropLast().joined(separator: ", ") + " and " + last : last
        return l10n.t(OrbitL10n.Settings.providersTurnOffNote, ["engines": .text(list)])
    }

    /// A key's default model by the name its own list gives it (`DeepSeek V4 Pro`), else its id.
    public static func defaultModelName(_ provider: ConfiguredProvider) -> String? {
        MachinesAndModels.defaultModel(provider)
    }

    /// The host a key's endpoint is on — `api.deepseek.com` — which is all of it a phone's row has room for.
    public static func endpointHost(_ provider: ConfiguredProvider) -> String? {
        provider.baseUrl.flatMap { URL(string: $0)?.host }
    }
}

import Foundation

/// The Machines & models page's Account pools and API keys (`MachinesAndModels` has the rest of it), in the
/// web page's words (`SettingsCopyParityTests` reads them back out of the web source). Adding or
/// editing a key stays on the web; a pool's row opens the pool's page, where a shared pool is run from.
public enum ProvidersOverview {
    public static func accountPools(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersAccountPools) }
    public static func accountPoolsDetail(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersAccountPoolsDetail) }
    public static func apiKeys(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersApiKeys) }
    public static func apiKeysDetail(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersApiKeysDetail) }
    public static func noKeys(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersNoKeysYet) }
    public static func editOnWeb(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersEditOnWeb) }
    public static func poolGone(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersPoolGone) }
    public static func keyGone(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersKeyGone) }
    public static func subscriptionToken(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.providersSubscriptionToken) }

    public static let accountPools = accountPools(OrbitL10n(.en))
    public static let accountPoolsDetail = accountPoolsDetail(OrbitL10n(.en))
    public static let apiKeys = apiKeys(OrbitL10n(.en))
    public static let apiKeysDetail = apiKeysDetail(OrbitL10n(.en))
    public static let noKeys = noKeys(OrbitL10n(.en))
    public static let editOnWeb = editOnWeb(OrbitL10n(.en))
    /// A pool's page when the pool has gone — deleted, or left — as the web page says it.
    public static let poolGone = poolGone(OrbitL10n(.en))
    /// A key's page when the key has gone, as the web's edit page says it.
    public static let keyGone = keyGone(OrbitL10n(.en))
    /// What a Claude subscription token's line says after its one engine.
    public static let subscriptionToken = subscriptionToken(OrbitL10n(.en))

    /// The keys with each vendor's together, in the order of each vendor's first key and, within a vendor,
    /// in the list's own order (web's `byVendor`, whose groups the page heads with the vendor): a key
    /// from the retired DeepSeek Harness preset is DeepSeek's, and a self-maintained endpoint is its own
    /// vendor's, Custom.
    public static func byVendor(_ keys: [ConfiguredProvider]) -> [ConfiguredProvider] {
        func vendor(_ key: ConfiguredProvider) -> String {
            guard let preset = key.presetSlug, !preset.isEmpty else { return "custom" }
            return preset == DshRuntime.presetSlug ? "deepseek" : preset
        }
        var order: [String] = []
        var groups: [String: [ConfiguredProvider]] = [:]
        for key in keys {
            let name = vendor(key)
            if groups[name] == nil { order.append(name) }
            groups[name, default: []].append(key)
        }
        return order.flatMap { groups[$0] ?? [] }
    }

    /// The line under a key's model (docs/mocks/provider-engine-decoupling/ios-1-infrastructure.html):
    /// every engine it runs on, by its CLI's name, in the server's order — a DeepSeek key's "Claude Code ·
    /// OpenCode · DeepSeek Harness" — and for a Claude subscription token, which Claude Code alone runs,
    /// that it is one (web's `KeyEngines`).
    public static func keyLine(_ key: ConfiguredProvider, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        // Anthropic's protocol on Claude Code alone: what the server, holding the key, answers for a token.
        let token = ["claude", "dsh"].contains(key.runtime ?? "claude") && key.engines == ["claude"]
        let names = ProviderEngines.of(key).map(ProviderEngines.cliName)
        return (names + (token ? [subscriptionToken(l10n)] : [])).joined(separator: " · ")
    }

    /// A pool of Claude keys' value: why nothing in it can run, when that is so; otherwise how many of its
    /// accounts a session could start on now, in the words a phone gives the web card's head ("2 of 3
    /// available" — the web drops "accounts" at that width to keep the pool's name).
    public static func poolSummary(_ pool: ProviderPool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let unavailable = pool.unavailable { return unavailable }
        return l10n.t(OrbitL10n.Settings.poolAvailableCompact, [
            "available": .number(ProviderPools.readyCount(pool)),
            "total": .number(pool.members.count),
        ])
    }

    // MARK: a Codex pool, by who reads it (web's `PoolCard` head, docs/mocks/account-pool-access/03-6)

    /// Whether the row wears Shared: anybody but its owner can use the pool — which is so for everybody it
    /// was shared with.
    public static func isShared(_ pool: ProviderPool) -> Bool {
        pool.shared.map { $0.team || SharedPoolPage.hasPeople($0) } ?? false
    }

    /// A Codex pool's line under its name: to somebody its owner added, whose it is and how many keys they
    /// can run on — its accounts and its gauge are on its page; a pool its owner keeps to themselves, "Just
    /// me" and how many of its accounts are left to run on; once shared, how many of them a session could
    /// start on now, beside Shared.
    public static func codexPoolLine(_ pool: ProviderPool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if ProviderPools.readByMember(pool) {
            let owner = pool.shared.flatMap(SharedPoolPage.owner)?.name ?? ""
            return "\(CodexPoolPage.whose(owner, l10n: l10n)) · \(pool.members.count) \(ProviderPools.memberNoun(pool, pool.members.count, l10n: l10n))"
        }
        if isShared(pool) { return ProviderPools.availability(pool, l10n: l10n) }
        return "\(CodexPoolPage.justMe(l10n)) · \(ProviderPools.availability(pool, l10n: l10n))"
    }

    /// A Codex pool's value at the row's end: its head's gauge (web's `PoolGauge`) less the account's name,
    /// which a phone's row has no room for — the tightest window of the account the next session starts on
    /// — or, with none to start on, when the first frees up or why. Nil to somebody its owner added: their
    /// gauge is on the pool's page.
    public static func codexPoolValue(_ pool: ProviderPool, now: Date = Date(),
                                      timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> PoolStatus? {
        guard !ProviderPools.readByMember(pool) else { return nil }
        return ProviderPools.headGauge(pool, now: now, l10n: l10n)
            ?? PoolStatus(label: ProviderPools.headline(pool, now: now, timeZone: timeZone, l10n: l10n), tone: .neutral)
    }
}

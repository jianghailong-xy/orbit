import Foundation

/// The account a session on a pool spends: a member of that pool, and whether a claim has actually
/// chosen it yet.
public struct PoolAccount: Equatable, Sendable {
    public let member: PoolMember
    /// True for the member the session's last claim dispatched on; false for the one the next claim
    /// picks, which is all a draft or a session that hasn't been claimed yet can be told.
    public let current: Bool

    public init(member: PoolMember, current: Bool) {
        self.member = member
        self.current = current
    }
}

/// Account pools as the new-session picker and the composer read them — the native port of web's
/// `lib/providerPools.ts`; keep the two in sync. Which member a session starting now runs on
/// (`PoolMember.next`), when a spent pool frees up (`ProviderPool.resetsAt`) and whether a pool can
/// run at all (`ProviderPool.unavailable`) are the server's answers, the claim's own selector asked
/// the way the claim asks it, so nothing here re-derives them.
public enum ProviderPools {

    /// The pools as providers the pickers and the composer resolve like any configured one: an
    /// account pool runs on its members' Claude subscriptions, whose models are the Claude CLI's own
    /// — the model space an Anthropic key has — and it carries no quota of its own (each member has
    /// one). A shared pool runs Codex on OpenAI's own endpoint through the pool gateway, and so does a
    /// pool of one's own ChatGPT account: their models are the Codex CLI's and their mark OpenAI's.
    public static func asProviders(_ pools: [ProviderPool]) -> [ConfiguredProvider] {
        pools.map { pool in
            let codex = runsCodex(pool)
            var row = ConfiguredProvider(slug: pool.slug, label: pool.label,
                                         runtime: codex ? "codex" : "claude",
                                         presetSlug: codex ? SharedPools.keyPresetSlug : "anthropic",
                                         modelsFromRuntime: true,
                                         engines: pool.shared == nil ? pool.engines : nil)
            row.offeredModels = pool.offeredModels
            return row
        }
    }

    /// Whether a pool runs Codex — a shared pool of OpenAI keys, or a pool of one's own ChatGPT account
    /// (web's `poolRunsCodex`) — rather than its members' Claude subscriptions.
    public static func runsCodex(_ pool: ProviderPool) -> Bool {
        pool.shared != nil || pool.engine == "codex"
    }

    /// The account a session on `pool` is on: the member its last claim recorded (`memberID`), or —
    /// before its first claim, as for a draft — the member the next claim picks. Nil when the
    /// recorded member has since left the pool: the next claim chooses again, and naming anyone
    /// until then would be a guess. Nil too when no member can run.
    public static func sessionAccount(in pool: ProviderPool, memberID: String?) -> PoolAccount? {
        if let memberID, !memberID.isEmpty {
            let key = PublicID.storageKey(memberID)
            return pool.members.first { PublicID.storageKey($0.id) == key }
                .map { PoolAccount(member: $0, current: true) }
        }
        return pool.members.first(where: \.next).map { PoolAccount(member: $0, current: false) }
    }

    /// What the account beside the quota says about itself when asked (a tooltip on web). A shared
    /// pool's member is one of its keys, which is what the second sentence ends by saying.
    public static func accountHelp(pool: ProviderPool, account: PoolAccount, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if account.current {
            return l10n.t(OrbitL10n.Settings.poolAccountHelpRunning, ["pool": .text(pool.label), "member": .text(account.member.label)])
        }
        return l10n.t(pool.shared != nil ? OrbitL10n.Settings.poolAccountHelpStartsKey : OrbitL10n.Settings.poolAccountHelpStartsAccount,
                      ["pool": .text(pool.label), "member": .text(account.member.label)])
    }

    /// Why the new-session picker greys `pool` out, or nil while it can run: the server's own answer
    /// (`ProviderPool.unavailable`) — none of its accounts can run, and no reset will change that. Read
    /// rather than worked out from the members, since only the server knows which of them its
    /// admission still takes. A pool whose accounts are only spent is not greyed: every door takes it
    /// and it waits for a reset, which `spentNote` names.
    public static func unavailableReason(_ pool: ProviderPool) -> String? {
        pool.unavailable
    }

    /// What the picker's row says in place of its model while every account that can run is spent:
    /// when the first of them frees up — the earliest reset, not the latest — in the words the pool's
    /// head says it on /providers (web's `PoolGauge`). Nil while an account can take the next session,
    /// and for a pool that cannot run at all, which `unavailableReason` speaks for. Read in the order
    /// web's `poolHeadline` reads a pool: an account to run on, the server's refusal, then spent.
    public static func spentNote(_ pool: ProviderPool, now: Date = Date(),
                                 timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard !pool.members.contains(where: \.next), unavailableReason(pool) == nil,
              pool.members.contains(where: { $0.state == .spent }) else { return nil }
        guard let resetsAt = pool.resetsAt else { return spentHead(pool, l10n: l10n) }
        // A pool of nothing but keys is capped rather than spent: the month turning is what frees them,
        // and a date says that where a clock would not (web's `PoolGauge`).
        if keysOnly(pool) {
            guard let date = SharedPoolPage.capReset(resetsAt, l10n: l10n) else { return spentHead(pool, l10n: l10n) }
            return l10n.t(OrbitL10n.Settings.poolSpentResets, ["spent": .text(spentHead(pool, l10n: l10n)), "when": .text(date)])
        }
        guard let time = formatResetTime(resetsAt, now: now, timeZone: timeZone, l10n: l10n) else {
            return spentHead(pool, l10n: l10n)
        }
        return l10n.t(OrbitL10n.Settings.poolSpentResets, ["spent": .text(spentHead(pool, l10n: l10n)), "when": .text(time)])
    }

    /// What a pool with nothing left to run on is headed with (web's `PoolGauge`): a pool of nothing but
    /// keys ran out of what their contributors let the others spend this month, which is a cap — or OpenAI
    /// itself put them out of budget, when that is the only reason. A ChatGPT account in it is spent, and
    /// comes back by the hour.
    static func spentHead(_ pool: ProviderPool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard keysOnly(pool), let shared = pool.shared else { return l10n.t(OrbitL10n.Settings.poolAllSpent) }
        return SharedPoolPage.allOutOfBudget(shared) ? SharedPoolPage.allOutOfBudgetWords(l10n) : SharedPoolPage.allAtCapWords(l10n)
    }

    /// Only a pool of nothing but keys is capped (web's `keysOnly`): one read with its people and keys
    /// that holds a ChatGPT account of its owner's runs on that account first.
    static func keysOnly(_ pool: ProviderPool) -> Bool {
        pool.shared != nil && !pool.members.contains { $0.login != nil }
    }

    /// Whether `pool` is drawn for one of the people its owner added rather than for its owner (web's
    /// `readByMember`). A team's is every member's.
    public static func readByMember(_ pool: ProviderPool) -> Bool {
        pool.shared.map { !$0.team && !SharedPoolPage.ownsPool($0) } ?? false
    }

    /// "2 of 3 accounts available" — "2 of 2 keys you can run on available" for somebody the owner added:
    /// the members a session could start on right now (web's `availabilityOf`, less the admission
    /// refusals only the web page reads).
    public static func availability(_ pool: ProviderPool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let available = readyCount(pool)
        let total = pool.members.count
        if !readByMember(pool) {
            return l10n.t(OrbitL10n.Settings.poolAvailableAccounts, ["available": .number(available), "total": .number(total)])
        }
        let accounts = pool.members.contains { $0.login != nil }
        let keys = pool.members.contains { $0.key != nil }
        if accounts && keys {
            return l10n.t(OrbitL10n.Settings.poolAvailableAccountsAndKeysYouCanRunOn, ["available": .number(available), "total": .number(total)])
        }
        return l10n.t(keys ? OrbitL10n.Settings.poolAvailableKeysYouCanRunOn : OrbitL10n.Settings.poolAvailableAccountsYouCanRunOn,
                      ["available": .number(available), "total": .number(total)])
    }

    /// What `n` of a pool's members are to whoever reads it (web's `memberNoun`): to its owner, accounts —
    /// each ChatGPT account and API key of a Codex pool, each subscription of a Claude one — and to the
    /// people they added, what they can run on: the pool's ChatGPT accounts and its keys, whichever of the
    /// two it holds (the accounts run their sessions too, 2026-10-03).
    public static func memberNoun(_ pool: ProviderPool, _ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard readByMember(pool) else { return l10n.t(OrbitL10n.Settings.poolNounAccounts, ["count": .number(n)]) }
        let accounts = pool.members.contains { $0.login != nil }
        let keys = pool.members.contains { $0.key != nil }
        if accounts && keys { return l10n.t(OrbitL10n.Settings.poolNounAccountsAndKeysYouCanRunOn, ["count": .number(n)]) }
        return l10n.t(keys ? OrbitL10n.Settings.poolNounKeysYouCanRunOn : OrbitL10n.Settings.poolNounAccountsYouCanRunOn, ["count": .number(n)])
    }

    // MARK: the pool's page (Settings → Machines & models → an account pool)

    /// The page's head: what the pool is, and how many of its accounts a session could start on now
    /// (`availability`).
    public static func pageTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolAccountPoolTitle) }
    public static func accountsHeader(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolAccountsHeader) }
    public static func accountsFooter(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolAccountsFooter) }
    public static let pageTitle = pageTitle(OrbitL10n(.en))
    public static let accountsHeader = accountsHeader(OrbitL10n(.en))
    /// The web page's sentence under the pool's name; on a phone, the Accounts section's footer.
    public static let accountsFooter = accountsFooter(OrbitL10n(.en))

    /// The "2" of "2 of 3 accounts available": the members a session could start on now (web's
    /// `canTakeWork`). One that reports no quota counts — the claim still picks it, just last — and so
    /// does one whose quota the endpoint would not report: the key is not refused.
    public static func readyCount(_ pool: ProviderPool) -> Int {
        pool.members.filter { !AccountPause.isPaused($0.pausedUntil)
            && [.available, .running, .noQuota, .usageUnknown].contains($0.state) }.count
    }

    /// The Accounts header's trailing words (web's `PoolGauge`): the account the next session starts
    /// on — named, in a pool of one's own ChatGPT account that holds just the one and so has nothing to
    /// choose between, and once other people use the pool, as the reader's next session, theirs running
    /// elsewhere — then the gauge `headGauge` reads; with none, when the first spent one frees up; with
    /// none that can run, why.
    public static func headline(_ pool: ProviderPool, now: Date = Date(), timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let next = pool.members.first(where: { $0.next && !AccountPause.isPaused($0.pausedUntil, now: now) }) {
            if let shared = pool.shared, SharedPoolPage.hasPeople(shared) {
                return l10n.t(OrbitL10n.Settings.poolNextForYou, ["label": .text(next.label)])
            }
            return next.login != nil && pool.members.count == 1 ? next.label : l10n.t(OrbitL10n.Settings.poolNext, ["label": .text(next.label)])
        }
        if let unavailable = pool.unavailable { return unavailable }
        let paused = pool.members.filter { AccountPause.isPaused($0.pausedUntil, now: now) }
        if !paused.isEmpty {
            return l10n.t(OrbitL10n.Settings.poolStatusPausedCount, ["count": .number(paused.count)])
        }
        if pool.members.contains(where: { $0.state == .spent }) {
            return spentNote(pool, now: now, timeZone: timeZone, l10n: l10n) ?? l10n.t(OrbitL10n.Settings.poolAllSpent)
        }
        // A pool holding ChatGPT accounts is spent rather than capped (web's `poolHeadline`): the accounts
        // come back by the hour, where keys spent to their caps come back with the month.
        return l10n.t(keysOnly(pool) ? OrbitL10n.Settings.poolNoKeyCanRun : OrbitL10n.Settings.poolNoAccountCanRun)
    }

    /// A member's status tag (web's `memberStatus`).
    public static func memberStatus(_ member: PoolMember, now: Date = Date(),
                                    timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> PoolStatus {
        switch member.state {
        case .running: return PoolStatus(label: l10n.t(OrbitL10n.Settings.poolStatusRunningNow), tone: .brand)
        case .available: return PoolStatus(label: l10n.t(OrbitL10n.Settings.poolStatusAvailable), tone: .success)
        case .spent:
            guard let resetsAt = member.resetsAt,
                  let time = formatResetTime(resetsAt, now: now, timeZone: timeZone, l10n: l10n) else {
                return PoolStatus(label: l10n.t(OrbitL10n.Settings.poolStatusSpent), tone: .warning)
            }
            return PoolStatus(label: l10n.t(OrbitL10n.Settings.poolStatusSpentResets, ["when": .text(time)]), tone: .warning)
        case .refused: return PoolStatus(label: l10n.t(OrbitL10n.Settings.poolStatusKeyRefused), tone: .danger)
        // Its line says what brings it back: its owner's sign-in again.
        case .signedOut: return PoolStatus(label: l10n.t(OrbitL10n.Settings.poolStatusSignedOut), tone: .danger)
        case .usageUnknown: return PoolStatus(label: l10n.t(OrbitL10n.Settings.poolStatusUsageUnreadable), tone: .neutral)
        case .disabled: return PoolStatus(label: l10n.t(OrbitL10n.Settings.providersDisabled), tone: .neutral)
        case .noQuota, .unknown: return PoolStatus(label: l10n.t(OrbitL10n.Settings.poolNoQuotaReported), tone: .neutral)
        }
    }

    /// The gauge a member's row shows (web's `memberQuota`): the window that stopped a spent member,
    /// else the one closest to its limit — a 5-hour window at 6% says nothing of a weekly one at 97%,
    /// which stops the account first. A tie goes to the first of them, the 5-hour window. Nil when it
    /// reports no quota. A window past its reset at `now` reads fresh (`currentRows`).
    public static func memberQuota(_ member: PoolMember, now: Date = Date()) -> PlanUsageRow? {
        guard let rows = member.planUsage?.currentRows(at: now), !rows.isEmpty else { return nil }
        if member.state == .spent, let binding = rows.first(where: { $0.window.utilization >= 100 }) {
            return binding
        }
        return rows.reduce(nil as PlanUsageRow?) { tightest, row in
            guard let tightest else { return row }
            return row.window.utilization > tightest.window.utilization ? row : tightest
        }
    }

    /// The head's gauge beside its account (web's `PoolGauge`): the tightest window of the account the
    /// next session starts on (`memberQuota`), by its short name — "Weekly 97%" — in the warning tone at
    /// 90% or more; for a key with no cap, that it has none to fill; for an account that reports no
    /// quota, that it reports none. Nil with no account to start on — `headline` says when or why.
    public static func headGauge(_ pool: ProviderPool, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> PoolStatus? {
        guard let next = pool.members.first(where: \.next) else { return nil }
        guard let quota = memberQuota(next, now: now) else {
            return PoolStatus(label: next.key != nil ? noLimit(l10n) : CodexLoginPool.noQuota(l10n), tone: .neutral)
        }
        return PoolStatus(label: quotaReading(quota, l10n: l10n), tone: quota.nearLimit ? .warning : .neutral)
    }

    /// The head's gauge for a key with no cap: nothing to fill.
    public static func noLimit(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolNoLimit) }
    public static let noLimit = noLimit(OrbitL10n(.en))

    /// A window's reading in the words a gauge has room for: its short name and how much of it is used
    /// ("Weekly 97%", "5h 6%").
    public static func quotaReading(_ row: PlanUsageRow, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        "\(ComposerWords(l10n).window(SessionProviderChoices.compactWindowLabel(row.label))) \(row.percent)%"
    }

    /// When a window resets, on the one clock every page and client uses (`RunnerPageFormat.resetsWhen`):
    /// `11:59 PM` today, `Thu, Dec 3 at 12:59 AM` on any other day — a weekly limit usually lands days
    /// out, and even tomorrow's bare time would read as today's, already past. Nil for an unreadable time.
    public static func formatResetTime(_ iso: String, now: Date = Date(),
                                       timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        RunnerPageFormat.resetsWhen(iso, now: now, timeZone: timeZone, l10n: l10n)
    }
}

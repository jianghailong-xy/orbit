import Foundation

/// A pool member's status tag: its words, and the colour they are drawn in — web's antd `Tag` colours
/// (green, processing, orange, red, default).
public struct PoolStatus: Equatable, Sendable {
    public enum Tone: Equatable, Sendable {
        case success, brand, warning, danger, neutral
    }

    public let label: String
    public let tone: Tone

    public init(label: String, tone: Tone) {
        self.label = label
        self.tone = tone
    }
}

/// What a Codex pool's page says of its API keys and its people — web's key rows (`KeyRow` in
/// components/AccountPools.tsx), its people's rows and menus (components/SharedPool.tsx) and the pool
/// view's own answers (`lib/sharedPools.ts`) — for the page `CodexPoolPage` draws. Every sentence here is the
/// web's (`SharedPoolCopyParityTests` reads them back out of the web source); what the page makes of the
/// pool's numbers is worked out here the way web's `lib/sharedPools.ts` works it out, and is tested. Which
/// key is next, which one a session is running on and who may do what are the server's answers, so nothing
/// here re-derives them.
public enum SharedPoolPage {
    // MARK: keys

    /// What stopped the keys that cannot run, when none of them can: the month's caps, or OpenAI's own
    /// out-of-budget mark (web's `PoolGauge` chooses between the same two).
    public static func allAtCapWords(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolAllAtCap) }
    public static func allOutOfBudgetWords(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolAllOutOfBudget) }
    public static func noKeys(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolNoKeysYet) }
    public static func you(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolYou) }
    public static func nextChip(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolChipNext) }
    public static func replaceKey(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolReplaceKey) }
    public static func disableKey(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolDisable) }
    public static func enableKey(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolEnable) }
    public static func remove(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolRemove) }
    public static func removeKeyNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolRemoveKeyNote) }

    public static let allAtCapWords = allAtCapWords(OrbitL10n(.en))
    public static let allOutOfBudgetWords = allOutOfBudgetWords(OrbitL10n(.en))
    public static let noKeys = noKeys(OrbitL10n(.en))
    public static let you = you(OrbitL10n(.en))
    public static let nextChip = nextChip(OrbitL10n(.en))
    public static let replaceKey = replaceKey(OrbitL10n(.en))
    public static let disableKey = disableKey(OrbitL10n(.en))
    public static let enableKey = enableKey(OrbitL10n(.en))
    public static let remove = remove(OrbitL10n(.en))
    /// What removing a key does, asked before it is done.
    public static let removeKeyNote = removeKeyNote(OrbitL10n(.en))

    public static func removeKeyTitle(_ key: SharedPoolKey, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolRemoveKeyTitle, ["label": .text(key.label)])
    }
    public static func removedKey(_ key: SharedPoolKey, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolRemovedKeyToast, ["label": .text(key.label)])
    }

    /// "Wikova · sk-…AB12": whose key it is, and all anyone is shown of it.
    public static func keyLine(_ key: SharedPoolKey) -> String {
        "\(key.contributor.name) · \(key.fingerprint)"
    }

    /// Where a key stands for a session the caller starts now (web's `keyState`). Refused by OpenAI
    /// outranks switched off: it is the one somebody has to act on. Out of budget outranks the cap: it
    /// is OpenAI's own answer, and it holds for the key's contributor where the cap only holds for the
    /// others.
    public enum KeyState: Equatable, Sendable {
        case invalid, disabled, spent, running, available
    }

    public static func keyState(_ key: SharedPoolKey) -> KeyState {
        if key.state == .invalid { return .invalid }
        if !key.enabled || key.state == .disabled { return .disabled }
        if key.spentUntil != nil || atCap(key) { return .spent }
        return key.running ? .running : .available
    }

    /// A key's status tag (web's `memberStatus` for a key): a capped key comes back on the first of the
    /// next month, and one OpenAI put out of budget at its own mark — both said as a date.
    public static func status(_ key: SharedPoolKey, in pool: SharedPool, l10n: OrbitL10n = OrbitL10n(.en)) -> PoolStatus {
        switch keyState(key) {
        case .invalid: return PoolStatus(label: l10n.t(OrbitL10n.Settings.poolStatusInvalid), tone: .danger)
        case .disabled: return PoolStatus(label: l10n.t(OrbitL10n.Settings.providersDisabled), tone: .neutral)
        case .spent:
            if let until = key.spentUntil {
                guard let date = capReset(until, l10n: l10n) else {
                    return PoolStatus(label: l10n.t(OrbitL10n.Settings.poolStatusOutOfBudget), tone: .warning)
                }
                return PoolStatus(label: l10n.t(OrbitL10n.Settings.poolStatusOutOfBudgetResets, ["when": .text(date)]), tone: .warning)
            }
            guard let end = pool.window?.end, let date = capReset(end, l10n: l10n) else {
                return PoolStatus(label: l10n.t(OrbitL10n.Settings.poolStatusAtCap), tone: .warning)
            }
            return PoolStatus(label: l10n.t(OrbitL10n.Settings.poolStatusAtCapResets, ["when": .text(date)]), tone: .warning)
        case .running: return PoolStatus(label: l10n.t(OrbitL10n.Settings.poolStatusRunningNow), tone: .brand)
        case .available: return PoolStatus(label: l10n.t(OrbitL10n.Settings.poolStatusAvailable), tone: .success)
        }
    }

    /// Why an invalid key is out, and who can put it back: a line of the row's own, since it runs
    /// longer than a status has room for.
    public static func invalidReason(_ key: SharedPoolKey, in pool: SharedPool, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard key.state == .invalid else { return nil }
        return canReplace(key, in: pool)
            ? l10n.t(OrbitL10n.Settings.poolKeyRejectedReplace)
            : l10n.t(OrbitL10n.Settings.poolKeyRejectedAdmins, ["name": .text(key.contributor.name)])
    }

    /// The others have spent the cap its contributor set this month — which stops everyone's sessions on
    /// it but its contributor's, whose own use is never capped.
    public static func atCap(_ key: SharedPoolKey) -> Bool {
        guard !key.contributor.you, let cap = key.shareCap else { return false }
        return (key.usage.othersCostUsd ?? 0) >= Double(cap)
    }

    /// Whether every key of `pool` that cannot run is out of budget rather than at its cap — which of
    /// the two the Keys header names when none of them can run (web's `allOutOfBudget`).
    public static func allOutOfBudget(_ pool: SharedPool) -> Bool {
        let stopped = pool.keys.filter { keyState($0) == .spent }
        return !stopped.isEmpty && stopped.allSatisfy { $0.spentUntil != nil }
    }

    /// The EARLIEST of some reset instants — one key or account free of its reason is enough for work to
    /// continue — parsed rather than compared as text, so the answer does not ride on how the server
    /// spells a time.
    static func earliest(_ resets: [String]) -> String? {
        resets.min { (RelativeTime.parse($0) ?? .distantFuture) < (RelativeTime.parse($1) ?? .distantFuture) }
    }

    /// "$12.40 of $50": what the others spent on the key this month, against the cap its contributor
    /// set. A key with no cap shows the spend alone.
    public static func money(_ key: SharedPoolKey, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let spent = String(format: "$%.2f", key.usage.othersCostUsd ?? 0)
        guard let cap = key.shareCap else { return spent }
        return l10n.t(OrbitL10n.Settings.poolSpentOfCap, ["spent": .text(spent), "cap": .text(String(cap))])
    }

    /// The key's gauge, 0…100: how much of its cap the others have spent. Nil for a key with no cap.
    public static func capPercent(_ key: SharedPoolKey) -> Int? {
        guard let cap = key.shareCap else { return nil }
        guard cap > 0 else { return 100 }
        let spent = key.usage.othersCostUsd ?? 0
        return min(100, max(0, Int((spent / Double(cap) * 100).rounded())))
    }

    // MARK: people

    public static func adminChip(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolChipAdmin) }
    public static func makeAdmin(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolMakeAdmin) }
    public static func makeMember(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolMakeMember) }
    public static func removeFromPool(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolRemoveFromPool) }
    public static func removePersonNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolRemovePersonNote) }

    public static let adminChip = adminChip(OrbitL10n(.en))
    public static let makeAdmin = makeAdmin(OrbitL10n(.en))
    public static let makeMember = makeMember(OrbitL10n(.en))
    public static let removeFromPool = removeFromPool(OrbitL10n(.en))
    public static let removePersonNote = removePersonNote(OrbitL10n(.en))

    public static func removePersonTitle(_ person: SharedPoolPerson, in pool: SharedPool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolRemovePersonTitle, ["name": .text(person.name), "pool": .text(pool.label)])
    }

    /// "2 keys · 23 sessions" / "No key · 6 sessions": what a person put in, and how much they ran on
    /// the pool this month — what anybody but its owner reads under each name. Having no key is no bar to
    /// running on it.
    public static func personLine(_ person: SharedPoolPerson) -> String {
        personLine(person, l10n: OrbitL10n(.en))
    }

    public static func personLine(_ person: SharedPoolPerson, l10n: OrbitL10n) -> String {
        let keys = person.keys == 0
            ? l10n.t(OrbitL10n.Settings.poolNoKey)
            : l10n.t(OrbitL10n.Settings.poolCountKeys, ["count": .number(person.keys)])
        let sessions = l10n.t(OrbitL10n.Settings.poolCountSessions, ["count": .number(person.sessions)])
        return "\(keys) · \(sessions)"
    }

    /// A person's share of what the pool ran this month, 0…100. Nothing run yet reads 0 for everyone.
    public static func share(_ person: SharedPoolPerson, in pool: SharedPool) -> Int {
        let total = pool.people.reduce(0) { $0 + $1.usage.costUsd }
        guard total > 0 else { return 0 }
        return min(100, max(0, Int((person.usage.costUsd / total * 100).rounded())))
    }

    // MARK: whose it is

    /// Whose the pool is: the person who made it, whose ChatGPT accounts are in it and who says who else can
    /// use it (web's `poolOwner`).
    public static func owner(_ pool: SharedPool) -> SharedPoolPerson? { pool.people.first(where: \.creator) }

    /// Whether the caller is the pool's owner — the page drawn for them — rather than one of the people they
    /// added (web's `ownsPool`).
    public static func ownsPool(_ pool: SharedPool) -> Bool { pool.people.contains { $0.you && $0.creator } }

    /// Whether the caller runs a team's pool: its rules, deleting it, and pausing what is in it (web's
    /// `runsTeamPool`).
    public static func runsTeamPool(_ pool: SharedPool) -> Bool { pool.team && isAdmin(pool) }

    /// "Me and people I add" rather than "Just me": anybody is in it besides its owner (web's `hasPeople`).
    public static func hasPeople(_ pool: SharedPool) -> Bool { pool.people.count > 1 }

    // MARK: what the caller may do

    public static func isAdmin(_ pool: SharedPool) -> Bool { pool.viewerRole == .admin }

    /// Admins always; members while the pool lets them.
    public static func canAddKey(_ pool: SharedPool) -> Bool { isAdmin(pool) || pool.membersCanAdd }

    /// Admins always; members while the pool's own rule for accounts lets them (migration 0371) — apart
    /// from the keys' rule, which says nothing about accounts (web's `canAddAccount`).
    public static func canAddAccount(_ pool: SharedPool) -> Bool { isAdmin(pool) || pool.membersCanAddAccounts }

    /// The caller's own person id, from the pool's people (their `you` row) — who an account's `userId` has
    /// to be for the caller to be the one who signed it in (web's `viewerId`).
    public static func viewerId(_ pool: SharedPool) -> String? { pool.people.first(where: \.you)?.userId }

    /// Whether `login` is the caller's own: signed in by them (migration 0371). A payload without the
    /// account's `userId` — an older server — is nobody's.
    public static func signedIn(_ login: CodexLogin, by pool: SharedPool) -> Bool {
        guard let viewer = viewerId(pool), let userId = login.userId else { return false }
        return PublicID.storageKey(viewer) == PublicID.storageKey(userId)
    }

    /// Whether the caller may take `login` out: the person who signed it in, or an admin (web's
    /// `canSignOutAccount`).
    public static func canSignOut(_ login: CodexLogin, in pool: SharedPool) -> Bool {
        signedIn(login, by: pool) || isAdmin(pool)
    }

    /// Whether the caller may pause `login`: who may take it out, and in a team only its admins (web's
    /// `canPauseAccount`).
    public static func canPause(_ login: CodexLogin, in pool: SharedPool) -> Bool {
        pool.team ? runsTeamPool(pool) : canSignOut(login, in: pool)
    }

    /// Whether the caller may sign `login` in again: the person who signed it in, and nobody else — not
    /// even the pool's admins, who have no credential for it (web's `canSignInAgain`).
    public static func canSignInAgain(_ login: CodexLogin, in pool: SharedPool) -> Bool {
        signedIn(login, by: pool)
    }

    /// Its contributor, or an admin.
    public static func canRemove(_ key: SharedPoolKey, in pool: SharedPool) -> Bool {
        key.contributor.you || isAdmin(pool)
    }

    /// Who may take it out, and in a team only its admins, pause it (web's `canPauseKey`).
    public static func canPause(_ key: SharedPoolKey, in pool: SharedPool) -> Bool {
        pool.team ? runsTeamPool(pool) : canRemove(key, in: pool)
    }

    /// The same two paste a working key over one OpenAI refused.
    public static func canReplace(_ key: SharedPoolKey, in pool: SharedPool) -> Bool {
        canRemove(key, in: pool)
    }

    /// Only its contributor switches a key off and on.
    public static func canSwitch(_ key: SharedPoolKey) -> Bool { key.contributor.you }

    // MARK: faces

    /// The colours a person's initial is drawn on (web's `personColor`), one per place in the pool's
    /// own order — creator first, then by when they joined — so a person wears the same one beside every
    /// key they put in and in Members.
    public static let avatarPalette = ["#3370FF", "#16A34A", "#DB2777", "#EA580C", "#7C3AED", "#0D9488", "#CA8A04", "#475569"]

    public static func avatarHex(_ userId: String, in pool: SharedPool) -> String {
        let key = PublicID.storageKey(userId)
        let at = pool.people.firstIndex { PublicID.storageKey($0.userId) == key } ?? pool.people.count
        return avatarPalette[at % avatarPalette.count]
    }

    /// The letter in a person's circle.
    public static func initial(_ name: String) -> String {
        let trimmed = name.trimmingCharacters(in: .whitespaces)
        return trimmed.first.map { String($0).uppercased() } ?? "?"
    }

    // MARK: words

    /// When a cap starts again, as a date (web's `formatCapReset`): always the first of a month, in UTC,
    /// which a weekday would not say. Nil for an unreadable time.
    public static func capReset(_ iso: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let at = RelativeTime.parse(iso) else { return nil }
        return l10n.formatDate(at, template: "MMMd", timeZone: TimeZone(identifier: "UTC")!)
    }

    static func plural(_ n: Int, _ one: String, _ many: String? = nil) -> String {
        "\(n) \(n == 1 ? one : many ?? "\(one)s")"
    }

    /// `a`, `a and b`, `a, b and c`: names in a sentence (web's `listOf`).
    static func listOf(_ items: [String]) -> String {
        guard let last = items.last, items.count > 1 else { return items.first ?? "" }
        return "\(items.dropLast().joined(separator: ", ")) and \(last)"
    }
}

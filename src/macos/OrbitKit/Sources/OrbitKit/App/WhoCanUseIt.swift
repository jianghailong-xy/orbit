import Foundation

/// "Who can use it" (docs/mocks/account-pool-access/02) on a Codex pool's page — web's `WhoCanUseItCard`
/// (components/SharedPool.tsx) in its words. Its owner keeps the pool to themselves (Just me) or adds
/// people by the email of their Orbit account (Me and people I add). Who can use a pool is its people and
/// nothing else, so the switch adds people — through Share (`SharePool`) — or, after asking (`JustMine`),
/// takes every one of them out. Each person's row says what their sessions run on, how many keys they put
/// in, how many sessions they started this month and their share of this month's API key use, which
/// everyone in the pool sees. The people the owner added read all of it and change none of it. While a pool
/// shared with people has nothing any of them could run on — no API key and no ChatGPT account signed in
/// (2026-10-03; the accounts run everyone's sessions) — its owner is told at the foot of the card that none
/// of them can start a session on it yet (02, the boundary state), and offered Add an API key.
/// `PoolAccessCopyParityTests` holds every word here to the web source.
public struct WhoCanUseIt: Equatable, Sendable {
    public let pool: SharedPool
    /// How many ChatGPT accounts of its owner's the pool holds — nil for a pool made on the shared pools
    /// page, which never holds one.
    public let accounts: Int?
    /// The team the reader is in, as its pool's card names it.
    public let teamName: String

    public init(pool: SharedPool, accounts: Int?, teamName: String? = nil) {
        self.pool = pool
        self.accounts = accounts
        self.teamName = teamName ?? "the team"
    }

    /// The reader is the pool's owner.
    public var mine: Bool { SharedPoolPage.ownsPool(pool) }
    /// Anybody is in it besides its owner. A team's pool names its people even while there is one.
    public var people: Bool { pool.team || SharedPoolPage.hasPeople(pool) }
    /// Everybody in it but its owner: the people they added.
    public var added: [SharedPoolPerson] { pool.people.filter { !$0.creator } }

    // MARK: the head

    public static func header(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolWhoCanUseIt) }
    public static func shareNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolShareNote) }
    public static func addPeople(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolAddPeople) }

    public static let header = header(OrbitL10n(.en))
    public static let shareNote = shareNote(OrbitL10n(.en))
    public static let addPeople = addPeople(OrbitL10n(.en))

    /// How many can use it, beside the header, once anybody but its owner can.
    public var count: Int? { people ? pool.people.count : nil }

    /// The words at the head's far end, once it is shared: what each row's share counts — and, to anybody
    /// but its owner, who set who can use it.
    public var note: String? { note(OrbitL10n(.en)) }
    public func note(_ l10n: OrbitL10n) -> String? {
        guard people else { return nil }
        return mine || pool.team ? Self.shareNote(l10n) : Self.setBy(SharedPoolPage.owner(pool)?.name ?? "", l10n: l10n)
    }

    public static func setBy(_ owner: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolSetByShareNote, ["owner": .text(owner)])
    }

    /// "Add people" is its owner's, once the pool is shared; before that, the switch is how they share it.
    public var addsPeople: Bool { mine && people }

    /// Who a team's pool's people are, and where they change: nothing on the card changes them.
    public var teamNote: String? {
        pool.team ? "These are the members of \(teamName). People join and leave the pool with the team." : nil
    }
    public static let teamMembers = "Team members"

    // MARK: Just me, or Me and people I add

    public enum Mode: Hashable, Sendable, CaseIterable {
        case justMe, withPeople

        public var label: String { label(OrbitL10n(.en)) }
        public func label(_ l10n: OrbitL10n) -> String {
            switch self {
            case .justMe: return CodexPoolPage.justMe(l10n)
            case .withPeople: return WhoCanUseIt.withPeople(l10n)
            }
        }
    }

    public static func withPeople(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolMeAndPeople) }
    public static let withPeople = withPeople(OrbitL10n(.en))

    /// What the switch says: the pool's people, which only a press — and the pool's next read — moves.
    public var mode: Mode { people ? .withPeople : .justMe }
    /// The switch is its owner's alone.
    public var showsMode: Bool { mine }

    /// What the switch's setting means, beside it.
    public var modeHint: String { modeHint(OrbitL10n(.en)) }
    public func modeHint(_ l10n: OrbitL10n) -> String { people ? Self.theySee(pool.label, l10n: l10n) : Self.nobodyElse(l10n) }

    public static func theySee(_ label: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolTheySeeNative, ["label": .text(label)])
    }
    public static func nobodyElse(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolNobodyElse) }
    public static let nobodyElse = nobodyElse(OrbitL10n(.en))

    // MARK: each person

    public static func ownerChip(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolChipOwner) }
    public static func runsOnEverything(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolRunsOnEverything) }
    public static func runsOnKeys(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolRunsOnKeys) }
    public static let ownerChip = ownerChip(OrbitL10n(.en))
    public static let runsOnEverything = runsOnEverything(OrbitL10n(.en))
    public static let runsOnKeys = runsOnKeys(OrbitL10n(.en))

    /// A person's row, once anybody but its owner can use the pool.
    public var rows: [SharedPoolPerson] { people ? pool.people : [] }

    /// What a person's row says under their name (web's `PersonRow`): to its owner, what their sessions run
    /// on, said as the rule it is — `runs`, and whether that is everything — then the keys they put in and the
    /// sessions they started this month; to anybody else, those two alone.
    public struct PersonLine: Equatable, Sendable {
        public let runs: String?
        /// Everybody in the pool's sessions run on its ChatGPT accounts first, and then on its keys.
        public let everything: Bool
        public let rest: String
    }

    public func line(_ person: SharedPoolPerson, l10n: OrbitL10n = OrbitL10n(.en)) -> PersonLine {
        let sessions = l10n.t(OrbitL10n.Settings.poolCountSessions, ["count": .number(person.sessions)])
        guard mine else { return PersonLine(runs: nil, everything: false, rest: SharedPoolPage.personLine(person, l10n: l10n)) }
        // Everyone's sessions run on the pool's ChatGPT accounts first while it holds any (2026-10-03); in
        // a pool of keys alone — a shared pool, or one whose accounts have all been taken out — on its keys.
        if let accounts, accounts > 0 {
            return PersonLine(runs: Self.runsOnEverything(l10n), everything: true, rest: sessions)
        }
        let keys = person.keys == 0
            ? l10n.t(OrbitL10n.Settings.poolNoKeyLower)
            : l10n.t(OrbitL10n.Settings.poolCountKeys, ["count": .number(person.keys)])
        return PersonLine(runs: Self.runsOnKeys(l10n), everything: false, rest: "\(keys) · \(sessions)")
    }

    /// Whether anything ran on the pool's keys this month: until then there is no share to draw.
    public var ran: Bool { pool.people.contains { $0.usage.costUsd > 0 } }

    /// Whether the reader manages `person` — its owner, over everybody they added.
    public func manages(_ person: SharedPoolPerson) -> Bool { mine && !person.creator }

    /// Whether a person can be made an admin or a member: on a pool made on the shared pools page, which may
    /// have more admins than its maker. A pool of one's own has one, its owner.
    public var offersRoles: Bool { pool.shared }

    // MARK: its owner's rule, and what is said under it

    public static func ruleTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolRuleKeysTitle) }
    public static func ruleHint(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolRuleKeysHint) }
    public static func ruleAccountsTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolRuleAccountsTitle) }
    public static func ruleAccountsHint(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolRuleAccountsHint) }
    public static func footLead(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolWhoFootLead) }
    public static func footRest(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolWhoFootRest) }
    public static func addAPIKey(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolAddApiKey) }

    public static let ruleTitle = ruleTitle(OrbitL10n(.en))
    public static let ruleHint = ruleHint(OrbitL10n(.en))
    /// The accounts' own rule, beside the keys' (migration 0371): a member may sign a ChatGPT account of
    /// their own in, which then runs everyone's sessions here, and only they can sign it in again.
    public static let ruleAccountsTitle = ruleAccountsTitle(OrbitL10n(.en))
    public static let ruleAccountsHint = ruleAccountsHint(OrbitL10n(.en))

    /// Whether they may put keys of their own in, or sign ChatGPT accounts of their own in, is its owner's
    /// to say — two rules, once anybody else can use it.
    public var showsRule: Bool { (mine && people) || SharedPoolPage.runsTeamPool(pool) }

    /// The two rules as this pool says them: a team's name its admins and members.
    public func keysRule(_ l10n: OrbitL10n = OrbitL10n(.en)) -> (title: String, hint: String) {
        pool.team
            ? ("Members can add their own API keys",
               "Off: only the team’s admins put keys in. A key a member adds runs everyone’s sessions here, theirs first.")
            : (Self.ruleTitle(l10n), Self.ruleHint(l10n))
    }
    public func accountsRule(_ l10n: OrbitL10n = OrbitL10n(.en)) -> (title: String, hint: String) {
        pool.team
            ? ("Members can add their own ChatGPT accounts",
               "Off: only the team’s admins sign ChatGPT accounts in. An account a member signs in runs everyone’s sessions here too, and only they can sign it in again.")
            : (Self.ruleAccountsTitle(l10n), Self.ruleAccountsHint(l10n))
    }

    public static let footLead = footLead(OrbitL10n(.en))
    public static let footRest = footRest(OrbitL10n(.en))

    /// The notice at the card's foot: said to its owner, once anybody else can use a pool their ChatGPT
    /// accounts are in — a pool holding none has nothing to say here.
    public var showsFoot: Bool { mine && people && (accounts ?? 0) > 0 }

    /// Shared with people and nothing they could run on — no API key and no ChatGPT account signed in:
    /// none of them can start a session on it, and what fixes it — said to its owner alone, with "Add an
    /// API key" (02, the boundary state).
    public var warning: AddPoolKey.Fact? { warning(OrbitL10n(.en)) }
    public func warning(_ l10n: OrbitL10n) -> AddPoolKey.Fact? {
        guard mine, people, pool.keys.isEmpty, (accounts ?? 0) == 0 else { return nil }
        let names = SharedPoolPage.listOf(added.map(\.name))
        let rest = accounts == nil
            ? l10n.t(OrbitL10n.Settings.poolWhoWarnNoKey, ["label": .text(pool.label)])
            : l10n.t(OrbitL10n.Settings.poolWhoWarnNoKeyNoAccount, ["label": .text(pool.label)])
        return AddPoolKey.Fact(lead: l10n.t(OrbitL10n.Settings.poolWhoWarnLead, ["names": .text(names)]), rest: rest)
    }

    public static let addAPIKey = addAPIKey(OrbitL10n(.en))
}

/// "Share <pool>" (03-4) — web's `SharePoolModal`: who to add, by the email of their Orbit account, and —
/// before they are in — what that means: the pool on their pages, its API keys to run on and never the
/// owner's ChatGPT accounts, and everybody's share of the keys' use shown to everybody. A pool with no key
/// yet says first that they could not start a session on it, and offers to add one first.
public enum SharePool {
    public static func title(_ pool: SharedPool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolShareTitle, ["label": .text(pool.label)])
    }
    public static func emailsLabel(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolEmailsPlaceholder) }
    public static func share(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolShareAction) }
    public static func shareAnyway(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolShareAnyway) }
    public static func addKeyFirst(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolAddApiKeyFirst) }

    public static let emailsLabel = emailsLabel(OrbitL10n(.en))
    public static let share = share(OrbitL10n(.en))
    public static let shareAnyway = shareAnyway(OrbitL10n(.en))
    public static let addKeyFirst = addKeyFirst(OrbitL10n(.en))

    /// With no key in the pool yet, the sheet warns instead of saying what they get.
    public static func noKey(_ pool: SharedPool) -> Bool { pool.keys.isEmpty }

    /// Nothing the people added could run on: no key to fall to, and no ChatGPT account signed in either —
    /// the one case the sheet warns about instead of saying what they get (web's `empty`).
    public static func empty(_ pool: SharedPool, accounts: Int?) -> Bool {
        noKey(pool) && (accounts ?? 0) == 0
    }

    public static func risk(_ pool: SharedPool, accounts: Int?, l10n: OrbitL10n = OrbitL10n(.en)) -> AddPoolKey.Fact {
        let rest = accounts == nil
            ? l10n.t(OrbitL10n.Settings.poolShareRiskRest)
            : l10n.t(OrbitL10n.Settings.poolShareRiskRestWithAccounts)
        return AddPoolKey.Fact(lead: l10n.t(OrbitL10n.Settings.poolShareRiskLead, ["label": .text(pool.label)]), rest: rest)
    }

    /// What being added means, before anybody is: the pool on their pages, what their sessions run on — the
    /// pool's ChatGPT accounts first since 2026-10-03 — and that everybody's share is shown to everybody.
    public static func facts(_ pool: SharedPool, accounts: Int?, l10n: OrbitL10n = OrbitL10n(.en)) -> [AddPoolKey.Fact] {
        let keys = pool.keys.map(\.label)
        let run: AddPoolKey.Fact
        if pool.keys.isEmpty {
            run = AddPoolKey.Fact(lead: l10n.t(OrbitL10n.Settings.poolShareFactStartAccountsLead),
                                  rest: l10n.t(OrbitL10n.Settings.poolShareFactStartAccountsWaitRest))
        } else if let accounts, accounts > 0 {
            run = AddPoolKey.Fact(lead: l10n.t(OrbitL10n.Settings.poolShareFactStartAccountsLead),
                                  rest: l10n.t(OrbitL10n.Settings.poolShareFactStartAccountsFallRest, ["keys": .text(SharedPoolPage.listOf(keys))]))
        } else {
            run = AddPoolKey.Fact(lead: l10n.t(OrbitL10n.Settings.poolShareFactRunKeysLead),
                                  rest: l10n.t(OrbitL10n.Settings.poolShareFactRunKeysRest, ["count": .number(keys.count), "keys": .text(SharedPoolPage.listOf(keys))]))
        }
        var facts = [
            AddPoolKey.Fact(lead: l10n.t(OrbitL10n.Settings.poolShareFactSeeLead, ["label": .text(pool.label)]),
                            rest: l10n.t(OrbitL10n.Settings.poolShareFactSeeRestNative)),
            run,
        ]
        // The accounts' own rule (migration 0371): what a member may sign in of their own, said before the
        // share line, where the pool lets them.
        if pool.membersCanAddAccounts {
            facts.append(AddPoolKey.Fact(lead: l10n.t(OrbitL10n.Settings.poolShareFactAddAccountsLead),
                                         rest: l10n.t(OrbitL10n.Settings.poolShareFactAddAccountsRest)))
        }
        facts.append(AddPoolKey.Fact(lead: l10n.t(OrbitL10n.Settings.poolShareFactShareLead),
                                     rest: l10n.t(OrbitL10n.Settings.poolShareFactShareRest)))
        return facts
    }

    /// The addresses typed, in the order they were: a comma or a space ends one (web's `tokenSeparators`),
    /// and the same one twice is one.
    public static func emails(_ typed: String) -> [String] {
        var seen = Set<String>()
        return typed.split(whereSeparator: { $0 == "," || $0.isWhitespace })
            .map(String.init)
            .filter { seen.insert($0).inserted }
    }

    /// One address that was not added, with the server's reason: named once the rest are in.
    public static func missed(_ email: String, reason: String) -> String { "\(email) (\(reason))" }

    /// How sharing went: who could not be added and why, or that they are in.
    public static func outcome(_ pool: SharedPool, missed: [String], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        missed.isEmpty
            ? l10n.t(OrbitL10n.Settings.poolAddedTo, ["label": .text(pool.label)])
            : l10n.t(OrbitL10n.Settings.poolShareNotAdded, ["missed": .text(missed.joined(separator: ", "))])
    }
}

/// "Make <pool> just yours?" (03-5) — web's `justMine` confirmation and `JustMineCost`: going back to Just
/// me takes everybody but its owner out at once, and their keys and session tokens with them, so it says
/// first who loses the pool, which keys go with them — a key goes with whoever added it — and what stays.
public enum JustMine {
    public static func title(_ pool: SharedPool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolJustMineTitle, ["label": .text(pool.label)])
    }
    public static func confirm(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolJustMineConfirm) }
    public static let confirm = confirm(OrbitL10n(.en))

    /// What it costs, in one paragraph. `accounts` is how many ChatGPT accounts of its owner's the pool
    /// holds — nil for a pool made on the shared pools page.
    public static func cost(_ pool: SharedPool, accounts: Int?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let others = pool.people.filter { !$0.creator }
        let keysOf = { (userId: String) in pool.keys.filter { $0.contributor.userId == userId }.map(\.label) }
        let leaving = others.compactMap { person -> (person: SharedPoolPerson, keys: [String])? in
            let keys = keysOf(person.userId)
            return keys.isEmpty ? nil : (person, keys)
        }
        var staying: [String] = []
        if let accounts, accounts > 0 {
            staying.append(l10n.t(OrbitL10n.Settings.poolJustMineYourAccounts, ["count": .number(accounts)]))
        }
        if let owner = SharedPoolPage.owner(pool) { staying += keysOf(owner.userId) }

        var text = l10n.t(OrbitL10n.Settings.poolJustMineLose, [
            "names": .text(SharedPoolPage.listOf(others.map(\.name))),
            "count": .number(others.count),
        ])
        if !leaving.isEmpty {
            let goes = leaving.enumerated().map { at, leaves in
                (at == 0 ? "" : at == leaving.count - 1 ? " and " : ", ")
                    + l10n.t(OrbitL10n.Settings.poolJustMineLeaves, [
                        "keys": .text(SharedPoolPage.listOf(leaves.keys)),
                        "count": .number(leaves.keys.count),
                        "name": .text(leaves.person.name),
                    ])
            }
            text += " " + l10n.t(OrbitL10n.Settings.poolJustMineLeavesBecause, ["clauses": .text(goes.joined())])
        }
        if !staying.isEmpty {
            let pluralCount = staying.count > 1 || (accounts ?? 0) > 1 ? 2 : 1
            text += " " + l10n.t(OrbitL10n.Settings.poolJustMineStay, [
                "items": .text(SharedPoolPage.listOf(staying)),
                "count": .number(pluralCount),
            ])
        }
        return text
    }
}

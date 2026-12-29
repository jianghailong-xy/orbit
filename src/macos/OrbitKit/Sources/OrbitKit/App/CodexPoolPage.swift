import Foundation

/// A Codex pool's page on iOS, drawn for whoever reads it (docs/mocks/account-pool-access/01–03) — web's
/// `CodexPoolPage` (pages/ProviderPoolPage.tsx) and the Accounts card it draws (components/AccountPools.tsx)
/// in their words. Its owner sees each ChatGPT account and API key in it, says who else can use it
/// (`WhoCanUseIt`), and adds and takes out accounts, keys and people. Somebody they added reads the same
/// accounts — since 2026-10-03 their sessions run on them too (pool-credential-select.ts) — without what
/// changes one, may put a key of their own in, and may leave.
///
/// `own` is the pool as its owner's providers read it — its ChatGPT accounts — and `access` its people,
/// accounts and keys (GET /providers/shared-pools/:id, or the list a pool of somebody else's is read from). A
/// pool made on the shared pools page (migration 0321) has only the second, and is drawn the same way with no
/// ChatGPT account in it. What each person may do is the server's (SharedPoolsService, CodexLoginService);
/// this offers only that. `PoolAccessCopyParityTests` holds every word here to the web source.
public struct CodexPoolPage: Equatable, Sendable {
    /// The pool as its owner's providers read it: its ChatGPT accounts. Nil when it is read as one of its
    /// people, and for a pool made on the shared pools page.
    public let own: ProviderPool?
    /// Its people and API keys, as the reader reads them. Nil until they are read: its owner's accounts are
    /// drawn alone meanwhile, as the web page draws them.
    public let access: SharedPool?
    /// The pool as the page draws it: its accounts first, then its keys (web's `pool`).
    public let pool: ProviderPool
    /// The team the reader is in, as its pool's page names it.
    public let teamName: String

    /// Nil with neither half to draw.
    public init?(own: ProviderPool?, access: SharedPool?, teamName: String? = nil) {
        if let own {
            pool = access.map { SharedPools.ownPoolWithAccess(own, $0) } ?? own
        } else if let access {
            pool = SharedPools.asProviderPool(access)
        } else {
            return nil
        }
        self.own = own
        self.access = access
        self.teamName = teamName ?? "the team"
    }

    // MARK: who reads it

    /// The reader is the pool's owner, and the page is drawn for them (web's `mine`).
    public var mine: Bool { access.map(SharedPoolPage.ownsPool) ?? true }
    /// A team's pool: every member is in it, and nobody owns it.
    public var team: Bool { access?.team ?? false }
    /// Whose it is to delete: its owner's, and a team's pool its admins' (web's `deletes`).
    public var deletes: Bool { mine || (access.map(SharedPoolPage.runsTeamPool) ?? false) }
    /// Nobody leaves a team's pool by itself: they are in it as long as they are in the team.
    public var showsExit: Bool { deletes || !team }
    /// Anybody can use it besides its owner (web's `people`): "Me and people I add".
    public var people: Bool { team || (access.map(SharedPoolPage.hasPeople) ?? false) }
    /// Its ChatGPT accounts, oldest first: from the owner's own providers read where there is one, and from
    /// the pool's page for one of the people the owner added — they run their sessions too (2026-10-03).
    public var logins: [CodexLogin] { own.map { CodexLoginPool.logins($0) } ?? access?.logins ?? [] }
    /// How many ChatGPT accounts it holds, as "Who can use it" and its dialogs count them — read by
    /// everyone in the pool, whose sessions the accounts run (migration 0371). Nil only for a pool that
    /// cannot hold one at all: anything but Codex (web's `accounts`).
    public var accounts: Int? { pool.engine == "codex" ? logins.count : nil }
    /// Whose the pool is (web's `poolOwner`).
    public var owner: SharedPoolPerson? { access.flatMap(SharedPoolPage.owner) }

    // MARK: the head

    public static func title(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolCodexPoolTitle) }
    public static func sharedChip(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolChipShared) }
    public static func justMe(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolJustMe) }
    public static func addAccount(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolAddAccount) }
    public static func addKey(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolAddAKey) }

    public static let title = title(OrbitL10n(.en))
    /// Worn beside the pool's name once anybody but its owner can use it — the web's quiet chip.
    public static let sharedChip = sharedChip(OrbitL10n(.en))
    public static let justMe = justMe(OrbitL10n(.en))
    public static let addAccount = addAccount(OrbitL10n(.en))
    public static let addKey = addKey(OrbitL10n(.en))

    /// Who can use it — the first thing said of a pool after what it is, set in bold (web's `who`): to
    /// anybody but its owner, whose it is; to its owner, "Me and 2 people", or "Just me".
    public var who: String { who(OrbitL10n(.en)) }
    public func who(_ l10n: OrbitL10n) -> String {
        if team { return "Everyone in \(teamName)" }
        if !mine { return Self.whose(owner?.name ?? "", l10n: l10n) }
        if let access, people { return Self.meAnd(access.people.count - 1, l10n: l10n) }
        return Self.justMe(l10n)
    }

    public static func whose(_ owner: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolWhose, ["owner": .text(owner)])
    }
    public static func meAnd(_ others: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolMeAndOthers, ["count": .number(others)])
    }

    /// The rest of the line under the pool's name, after `who`: how many people are in it — said to anybody
    /// but its owner — and how many of its accounts or keys a session could start on now.
    public var subtitleRest: String { subtitleRest(OrbitL10n(.en)) }
    public func subtitleRest(_ l10n: OrbitL10n) -> String {
        let count = mine || team ? "" : " · " + l10n.t(OrbitL10n.Settings.poolCountPeople, ["count": .number(access?.people.count ?? 0)])
        return "\(count) · \(ProviderPools.availability(pool, l10n: l10n))"
    }

    /// What the reader's sessions run on, which ends the web page's line under the pool's name (web's
    /// `how`); on a phone, the Accounts section's footer (`howSentence`).
    public var how: String { how(OrbitL10n(.en)) }
    public func how(_ l10n: OrbitL10n) -> String {
        if !mine {
            guard let accounts, accounts > 0 else {
                return l10n.t(access?.ownKeyFirst == true ? OrbitL10n.Settings.poolHowMemberKeysOwnFirst : OrbitL10n.Settings.poolHowMemberKeys)
            }
            return l10n.t(OrbitL10n.Settings.poolHowMemberAccounts)
        }
        if own == nil { return l10n.t(OrbitL10n.Settings.poolHowKeys) }
        return l10n.t(people ? OrbitL10n.Settings.poolHowShared : OrbitL10n.Settings.poolHowJustMe)
    }

    public static let memberHow = "your sessions run on the API keys"
    public static let ownFirst = ", your own first"
    public static let keysHow = OrbitL10n(.en).t(OrbitL10n.Settings.poolHowKeys)
    /// Read by one of the people the owner added, of a pool whose accounts run their sessions too.
    public static let memberAccountsHow = OrbitL10n(.en).t(OrbitL10n.Settings.poolHowMemberAccounts)
    public static let sharedHow = OrbitL10n(.en).t(OrbitL10n.Settings.poolHowShared)
    public static let justMeHow = OrbitL10n(.en).t(OrbitL10n.Settings.poolHowJustMe)

    /// `how`, as a sentence of its own.
    public var howSentence: String { howSentence(OrbitL10n(.en)) }
    public func howSentence(_ l10n: OrbitL10n) -> String {
        if !mine {
            guard let accounts, accounts > 0 else {
                return l10n.t(access?.ownKeyFirst == true ? OrbitL10n.Settings.poolHowMemberKeysOwnFirstSentence : OrbitL10n.Settings.poolHowMemberKeysSentence)
            }
            return l10n.t(OrbitL10n.Settings.poolHowMemberAccountsSentence)
        }
        if own == nil { return l10n.t(OrbitL10n.Settings.poolHowKeysSentence) }
        return l10n.t(people ? OrbitL10n.Settings.poolHowSharedSentence : OrbitL10n.Settings.poolHowJustMeSentence)
    }

    /// What the head's press opens.
    public enum Adding: Equatable, Sendable {
        /// "Add account" asks first what kind goes in (`kinds`).
        case choose
        /// Straight to signing a ChatGPT account in: the pool's people and keys are not read (yet).
        case signIn
        /// "Add a key".
        case key
    }

    /// Whether the reader may put something in: its owner always, a member while the pool's own rule for
    /// that kind says so (web's `mayAddAccount`/`mayAddKey`).
    public var mayAddAccount: Bool { mine || (access.map(SharedPoolPage.canAddAccount) ?? false) }
    public var mayAddKey: Bool { mine || (access.map(SharedPoolPage.canAddKey) ?? false) }

    /// The head's press, or nil: its owner always has one — one ChatGPT account after another, or a key, on
    /// a pool of their own; a key on one made on the shared pools page — and anybody the pool lets put
    /// something in has one too: "Add account" while a ChatGPT account may go in (migration 0371), "Add a
    /// key" while only keys may.
    public var adding: Adding? {
        guard mayAddAccount || mayAddKey else { return nil }
        guard mayAddAccount else { return .key }
        guard mine else { return .choose }
        return access == nil ? .signIn : .choose
    }

    /// The press's words: "Add account" wherever an account of the reader's may go in, "Add a key" where
    /// only keys may.
    public var addLabel: String { addLabel(OrbitL10n(.en)) }
    public func addLabel(_ l10n: OrbitL10n) -> String { mayAddAccount ? Self.addAccount(l10n) : Self.addKey(l10n) }

    // MARK: the Accounts card

    public static func accountsHeader(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolAccountsHeader) }
    public static let accountsHeader = accountsHeader(OrbitL10n(.en))

    /// How many accounts it holds, beside the card's header — said to its owner.
    public var accountsCount: Int? { mine || team ? pool.members.count : nil }

    /// Whether each account says whose sessions it runs (web's `tagged`): on its owner's page, once anybody
    /// else can use it — a ChatGPT account and a key both run everybody's since 2026-10-03
    /// (`everyoneHere`). A rule rather than a setting.
    public var tagged: Bool { mine && people }

    public static func everyoneHere(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolEveryoneHere) }
    public static let everyoneHere = everyoneHere(OrbitL10n(.en))

    /// What the card says in place of its rows while it has none: no account until one is signed in on a
    /// pool of one's own, no key until one is added on any other — and, to one of the people the owner
    /// added, the sign-in named as the owner's, which is whose it is to make.
    public var emptyNote: String? { emptyNote(OrbitL10n(.en)) }
    public func emptyNote(_ l10n: OrbitL10n) -> String? {
        guard pool.members.isEmpty else { return nil }
        if team {
            return "Nothing in it yet. No session can start on this pool until somebody in \(teamName) adds an API key or signs in with ChatGPT."
        }
        guard CodexLoginPool.isLoginPool(pool) else { return SharedPoolPage.noKeys(l10n) }
        // "you sign in" wherever the reader may sign one in themselves — its owner, or a member the pool's
        // rule lets (migration 0371) — "its owner signs in" for anybody the pool does not.
        return mayAddAccount ? CodexLoginPool.noAccount(l10n) : CodexLoginPool.noAccountOwner(l10n)
    }

    // MARK: going out of it

    public static func deletePool(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolDeletePool) }
    public static func leavePool(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolLeavePool) }
    public static func delete(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Common.delete) }
    public static func leave(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolLeave) }
    public static func leaveNote(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolLeaveNote) }

    public static let deletePool = deletePool(OrbitL10n(.en))
    public static let leavePool = leavePool(OrbitL10n(.en))
    public static let delete = delete(OrbitL10n(.en))
    public static let leave = leave(OrbitL10n(.en))
    public static let leaveNote = leaveNote(OrbitL10n(.en))

    /// Its owner deletes it; anybody else leaves it.
    public var exitLabel: String { exitLabel(OrbitL10n(.en)) }
    public func exitLabel(_ l10n: OrbitL10n) -> String { deletes ? Self.deletePool(l10n) : Self.leavePool(l10n) }
    public var exitConfirm: String { exitConfirm(OrbitL10n(.en)) }
    public func exitConfirm(_ l10n: OrbitL10n) -> String { deletes ? Self.delete(l10n) : Self.leave(l10n) }
    public var exitTitle: String { exitTitle(OrbitL10n(.en)) }
    public func exitTitle(_ l10n: OrbitL10n) -> String {
        deletes ? Self.deleteTitle(pool.label, l10n: l10n) : Self.leaveTitle(pool.label, l10n: l10n)
    }

    public static func deleteTitle(_ label: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolDeleteTitle, ["label": .text(label)])
    }
    public static func leaveTitle(_ label: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolLeaveTitle, ["label": .text(label)])
    }

    /// What going out of it does, said beside the press and asked before it (web's `outNote`): deleting it
    /// takes its ChatGPT sign-ins and its API keys off the Orbit server — and, once it is shared, everybody's
    /// way to run on it — and leaving it takes the reader's keys with them.
    public var outNote: String { outNote(OrbitL10n(.en)) }
    public func outNote(_ l10n: OrbitL10n) -> String {
        if team {
            return "Its API keys and ChatGPT sign-ins are deleted from the Orbit server, and nobody in \(teamName) can run on it."
        }
        guard mine else { return Self.leaveNote(l10n) }
        let keys = access?.keys ?? []
        let hasSignIns = own != nil && (!logins.isEmpty || keys.isEmpty)
        let hasApiKeys = own == nil || !keys.isEmpty
        if hasSignIns && hasApiKeys {
            if logins.count == 1 {
                return l10n.t(people ? OrbitL10n.Settings.poolDeleteNoteSignInAndKeysShared : OrbitL10n.Settings.poolDeleteNoteSignInAndKeysAlone)
            }
            return l10n.t(people ? OrbitL10n.Settings.poolDeleteNoteSignInsAndKeysShared : OrbitL10n.Settings.poolDeleteNoteSignInsAndKeysAlone)
        }
        if hasSignIns {
            if logins.count == 1 {
                return l10n.t(people ? OrbitL10n.Settings.poolDeleteNoteSignInShared : OrbitL10n.Settings.poolDeleteNoteSignInAlone)
            }
            return l10n.t(people ? OrbitL10n.Settings.poolDeleteNoteSignInsShared : OrbitL10n.Settings.poolDeleteNoteSignInsAlone)
        }
        return l10n.t(people ? OrbitL10n.Settings.poolDeleteNoteKeysShared : OrbitL10n.Settings.poolDeleteNoteKeysAlone)
    }

    public static let deletedShared = ", and nobody can run on it."
    public static let deletedAlone = " with it."
    static let signIn = "ChatGPT sign-in"
    static let signIns = "ChatGPT sign-ins"
    static let apiKeys = "API keys"

    /// What deleting it takes off the Orbit server (web's `gone`): its ChatGPT sign-ins, its API keys, or
    /// both.
    var gone: [String] {
        let keys = access?.keys ?? []
        var gone: [String] = []
        if own != nil && (!logins.isEmpty || keys.isEmpty) { gone.append(logins.count == 1 ? Self.signIn : Self.signIns) }
        if own == nil || !keys.isEmpty { gone.append(Self.apiKeys) }
        return gone
    }

    // MARK: "Add account"

    public static func addAccountTitle(_ label: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolAddAccountModalTitle, ["label": .text(label)])
    }

    /// One kind of account "Add account" offers: what it is, then whose sessions run on it — the bold run.
    public struct Kind: Equatable, Sendable, Identifiable {
        public enum ID: Hashable, Sendable { case chatGPT, key }

        public let id: ID
        public let title: String
        public let lead: String
        public let bold: String
        public let rest: String
    }

    /// "Add account" (03-1): which kind goes in — another ChatGPT account of the reader's, which runs the
    /// sessions of everyone in the pool, or an OpenAI API key, which runs everybody's — said on the choice
    /// rather than found out after. `accounts` is how many ChatGPT accounts the pool holds already, and
    /// `mine` whether the reader is its owner: a member's own account runs everyone's here from the moment
    /// it is in (migration 0371), where the owner may still share the pool later.
    public static func kinds(accounts: Int, mine: Bool = true, l10n: OrbitL10n = OrbitL10n(.en)) -> [Kind] {
        [
            Kind(id: .chatGPT, title: CodexSignIn.title(l10n),
                 lead: l10n.t(accounts > 0 ? OrbitL10n.Settings.poolKindChatGptAnother : OrbitL10n.Settings.poolKindChatGptFirst),
                 bold: l10n.t(OrbitL10n.Settings.poolKindChatGptBold),
                 rest: l10n.t(mine ? OrbitL10n.Settings.poolKindChatGptMineRest : OrbitL10n.Settings.poolKindChatGptMemberRest)),
            Kind(id: .key, title: l10n.t(OrbitL10n.Settings.poolKindKeyTitle),
                 lead: l10n.t(OrbitL10n.Settings.poolKindKeyLead),
                 bold: l10n.t(OrbitL10n.Settings.poolKindKeyBold),
                 rest: l10n.t(OrbitL10n.Settings.poolKindKeyRest)),
        ]
    }
}

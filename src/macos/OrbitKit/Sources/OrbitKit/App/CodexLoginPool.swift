import Foundation

/// A Codex pool of the user's own ChatGPT accounts (migration 0323) on iOS — the web's `withLogin`
/// (lib/codexLogin.ts) and its account rows (`LoginRow` in components/AccountPools.tsx) in their words:
/// every account it holds, where each one stands, its windows with when each resets, and what its owner —
/// who alone may sign one in or out, while the accounts run the sessions of everyone in the pool
/// (2026-10-03) — can do about them. The page they are drawn on is `CodexPoolPage`.
/// `CodexSignInCopyParityTests` holds every word here to the web source.
public enum CodexLoginPool {
    // MARK: drawing it as a pool

    /// A Codex pool of one's own, the one its owner's ChatGPT accounts are in — its people and keys read
    /// beside them or not (`SharedPools.ownPoolWithAccess`), but never a pool made on the shared pools page
    /// (web's `isLoginPool`).
    public static func isLoginPool(_ pool: ProviderPool) -> Bool {
        pool.engine == "codex" && pool.shared?.shared != true
    }

    /// What the pool head says while nothing can run, in the words it has room for.
    public static func notSignedIn(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolNotSignedIn) }
    public static func signedOutWords(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolStatusSignedOut) }
    public static let notSignedIn = notSignedIn(OrbitL10n(.en))
    public static let signedOutWords = signedOutWords(OrbitL10n(.en))

    /// Every account the pool holds, oldest first (web's `poolLogins`): the server's `logins`, and — from
    /// an older server, which names only one — the pool's `login` as that one.
    public static func logins(_ pool: ProviderPool) -> [CodexLogin] {
        logins(pool.logins, login: pool.login)
    }

    static func logins(_ logins: [CodexLogin]?, login: CodexLogin?) -> [CodexLogin] {
        logins ?? login.map { [$0] } ?? []
    }

    /// The pool's members, one per account it holds, and what the pool says of itself (web's
    /// `withLogin`): why nothing can run, and until when a spent account waits.
    static func drawn(slug: String, logins: [CodexLogin], now: Date = Date())
        -> (members: [PoolMember], unavailable: String?, resetsAt: String?) {
        guard !logins.isEmpty else { return ([], notSignedIn, nil) }
        let members = logins.enumerated().map { index, login in
            member(slug: slug, login: login, first: index == 0, now: now)
        }
        // Only ever a mark of the pool as a whole: the EARLIEST of the spent accounts' resets — one
        // account freeing up is enough for work to continue.
        let resetsAt = members.compactMap(\.resetsAt)
            .min { (RelativeTime.parse($0) ?? .distantFuture) < (RelativeTime.parse($1) ?? .distantFuture) }
        return (members, members[0].state == .signedOut ? signedOutWords : nil, resetsAt)
    }

    /// One of the pool's accounts as a member of it. The first is the account its sessions run on — the
    /// server's `login` — so it is the one a session starting now uses, and the row that says NEXT.
    private static func member(slug: String, login: CodexLogin, first: Bool, now: Date) -> PoolMember {
        let state = state(login, now: now)
        return PoolMember(id: "login:\(login.fingerprint)", slug: slug, label: name(login),
                          presetSlug: "openai", enabled: true, planUsage: login.usage, state: state,
                          resetsAt: state == .spent ? spentUntil(login, now: now) ?? nil : nil,
                          next: first && state == .available && !AccountPause.isPaused(login.pausedUntil, now: now),
                          login: login, pausedUntil: login.pausedUntil)
    }

    /// Where the account stands: OpenAI's refusal first, then a used-up window, else it runs.
    public static func state(_ login: CodexLogin, now: Date = Date()) -> PoolMemberState {
        guard login.active else { return .signedOut }
        return spentUntil(login, now: now) == nil ? .available : .spent
    }

    /// The member of `pool` a session's detail names as the account it runs on (its
    /// `poolCodexLogin`, the masked view the session DTO carries — web's `poolSessionLoginMember`):
    /// the pool's member with that account, whatever its state — a spent one still renders. Nil when
    /// the session names none, or names an account the pool no longer holds (the next claim chooses
    /// again, and naming anyone until then would be a guess).
    public static func sessionMember(in pool: ProviderPool, login: CodexLogin?) -> PoolMember? {
        guard let login else { return nil }
        return pool.members.first { $0.login?.fingerprint == login.fingerprint }
    }

    /// Until when a spent account waits: `.some(latest reset)` of the windows it used up — `.some(nil)`
    /// for a spent window that named no reset — and nil while none is spent. A reset already behind
    /// `now` is a reading from before its window turned over: it runs again.
    public static func spentUntil(_ login: CodexLogin, now: Date = Date()) -> String?? {
        guard let rows = login.usage?.rows else { return nil }
        let spent = rows.filter { $0.window.utilization >= 100 }
        guard !spent.isEmpty else { return nil }
        let latest = spent.compactMap(\.window.resetsAt)
            .compactMap { iso in RelativeTime.parse(iso).map { (iso, $0) } }
            .max { $0.1 < $1.1 }
        if let latest, latest.1 <= now { return nil }
        return .some(latest?.0)
    }

    // MARK: the account

    /// What the account is called wherever it is named: its email, when its sign-in carried one.
    public static func name(_ login: CodexLogin) -> String { name(login, l10n: OrbitL10n(.en)) }
    public static func name(_ login: CodexLogin, l10n: OrbitL10n) -> String {
        login.email ?? l10n.t(OrbitL10n.Settings.codexSignInChatGptAccount)
    }

    /// `Plus` for `plus`: the plan as OpenAI's own pages name it.
    static func planName(_ plan: String?) -> String? {
        guard let plan, let first = plan.first else { return nil }
        return first.uppercased() + plan.dropFirst()
    }

    /// The account's second line: `ChatGPT Plus · …AB12` — led by the person who signed it in, where the
    /// pool's people are read and the account is one of theirs (migration 0371, web's `LoginRow`).
    public static func line(_ login: CodexLogin, contributor: String? = nil) -> String {
        let plan = planName(login.plan).map { "ChatGPT \($0)" } ?? "ChatGPT"
        let named = contributor.map { "\($0) · " } ?? ""
        return "\(named)\(plan) · \(login.fingerprint)"
    }

    /// Each window the account's quota reports, in the order the pages draw them, as it stands at `now`
    /// (`currentRows`).
    public static func windows(_ login: CodexLogin, now: Date = Date()) -> [PlanUsageRow] {
        login.usage?.currentRows(at: now) ?? []
    }

    /// "resets 14:05" under a window's gauge, or nil when it names no reset.
    public static func resets(_ row: PlanUsageRow, now: Date = Date(), timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let iso = row.window.resetsAt,
              let time = ProviderPools.formatResetTime(iso, now: now, timeZone: timeZone, l10n: l10n) else { return nil }
        return l10n.t(OrbitL10n.Settings.poolResetsWhen, ["when": .text(time)])
    }

    /// Nothing has read the account's quota yet — which is not a refusal: it runs.
    public static func noQuota(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolNoQuotaReported) }
    public static func signedOutReason(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolSignedOutReason) }
    public static func noAccount(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolNoAccountYetYou) }
    public static func noAccountOwner(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolNoAccountYetOwner) }
    public static func signInAgain(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolSignInAgain) }
    public static func signOut(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.poolSignOut) }

    public static let noQuota = noQuota(OrbitL10n(.en))
    /// Why a signed-out account is out, and what brings it back — read by the person who signed it in
    /// (migration 0371), whose the sign-in again is.
    public static let signedOutReason = signedOutReason(OrbitL10n(.en))
    /// The same, read by anybody else — the sign-in is not theirs to make, and the account is named as
    /// theirs whose it is.
    public static func signedOutReasonNotYours(_ contributor: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolSignedOutReasonNotYours, [
            "name": .text(contributor ?? l10n.t(OrbitL10n.Settings.poolPersonWhoSignedIn)),
        ])
    }

    /// Whether the account's row wears NEXT (`SharedPoolPage.nextChip`, web's `LoginRow`): with one
    /// account there is nothing to choose between, so the mark would say nothing.
    public static func showsNext(_ member: PoolMember, in pool: ProviderPool) -> Bool {
        member.next && pool.members.count > 1
    }

    // MARK: on its page

    public static let noAccount = noAccount(OrbitL10n(.en))
    /// The same read by one of the people the owner added the pool does not let sign one in: the sign-in is
    /// not theirs to make.
    public static let noAccountOwner = noAccountOwner(OrbitL10n(.en))
    /// A signed-out account comes back from its row.
    public static let signInAgain = signInAgain(OrbitL10n(.en))

    // MARK: signing out

    public static let signOut = signOut(OrbitL10n(.en))
    /// The row's sign-out mark, named for a screen reader.
    public static func signOutLabel(_ login: CodexLogin, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolSignOutLabel, ["label": .text(name(login, l10n: l10n))])
    }
    public static func signOutTitle(_ login: CodexLogin, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolSignOutTitle, ["label": .text(name(login, l10n: l10n))])
    }
    /// What signing one account out does: with others in the pool it keeps running on them, said in the
    /// plural when more than one stays; the only one, and nothing runs on the pool.
    public static func signOutNote(_ pool: ProviderPool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let others = pool.members.count - 1
        guard others > 0 else {
            return l10n.t(OrbitL10n.Settings.poolSignOutNoteAlone)
        }
        return l10n.t(OrbitL10n.Settings.poolSignOutNoteOthers, ["pool": .text(pool.label), "count": .number(others)])
    }
    public static func signedOut(_ login: CodexLogin, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.poolSignedOutToast, ["label": .text(name(login, l10n: l10n))])
    }
}

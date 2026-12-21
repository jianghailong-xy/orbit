import Foundation

/// "Sign in with ChatGPT" on iOS — a sheet over a Codex pool of one's own, in the web dialog's steps and
/// words (components/CodexSignIn.tsx): what signing in means (the account runs the sessions of everyone
/// in the pool, its sign-in stays on the Orbit server, and only the owner's own accounts may go in), then
/// the page to open and the one-time code to enter there while the sheet polls the server until the
/// person approved it, then the account by its email and `…AB12` — never a token — and how many accounts
/// the pool holds now. One account goes in per sign-in, as many as its owner signs in; the same sheet
/// puts an account OpenAI signed out back in. `CodexSignInCopyParityTests` holds every word to the web
/// source.
public enum CodexSignIn {
    public enum Step: Equatable, Sendable {
        /// What signing in means, before anything starts on the server.
        case consent
        /// The page to open, the code to enter there, and when the code stops working.
        case code(url: String, code: String, expiresAt: String)
        /// It went in: the account, and every account the pool holds now.
        case done(CodexLogin?, logins: [CodexLogin])
        /// Nobody approved the code in time.
        case expired
        /// It stopped without an account, and why — in the server's words.
        case failed(String)
        /// The account signed in is already one of the pool's — by its email, when the server names it.
        case duplicate(email: String?)
    }

    /// How often the sheet asks whether the code has been approved (web's `POLL_MS`).
    public static let pollInterval: Duration = .seconds(2)

    public static func title(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.codexSignInTitle) }
    public static func start(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.codexSignInGetCode) }
    public static func cancel(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Common.cancel) }
    public static func close(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Common.close) }
    public static func done(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Common.done) }
    public static func tryAgain(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.codexSignInTryAgain) }
    public static func newCode(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.codexSignInNewCode) }

    public static let title = title(OrbitL10n(.en))
    /// The notice's press: what it gets is the one-time code to enter on OpenAI's page, which is what
    /// comes next — the sign-in itself finishes there.
    public static let start = start(OrbitL10n(.en))
    public static let cancel = cancel(OrbitL10n(.en))
    public static let close = close(OrbitL10n(.en))
    public static let done = done(OrbitL10n(.en))
    public static let tryAgain = tryAgain(OrbitL10n(.en))
    public static let newCode = newCode(OrbitL10n(.en))

    // MARK: what signing in means

    /// The lead, as runs around the pool's name, which is set in bold: signing in its first account…
    public static func leadPrefix(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.codexSignInLeadFirstPrefix) }
    public static func leadSuffix(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.codexSignInLeadFirstSuffix) }
    public static let leadPrefix = leadPrefix(OrbitL10n(.en))
    public static let leadSuffix = leadSuffix(OrbitL10n(.en))

    /// …or again, as the account OpenAI signed out.
    public static func againLeadPrefix(_ login: CodexLogin?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.codexSignInLeadAgainPrefix, [
            "account": .text(login?.email ?? l10n.t(OrbitL10n.Settings.codexSignInThisAccount)),
        ])
    }
    public static let againLeadSuffix = "."

    /// One of the three things signing in means: a bold claim, then what follows from it.
    public struct Fact: Equatable, Sendable {
        public let lead: String
        public let rest: String
    }

    /// `mine` is the reader: the pool's owner, or one of the people it is shared with, who signs an
    /// account of their own in (migration 0371) — everyone here runs on it from the moment it is in.
    public static func facts(_ pool: ProviderPool, mine: Bool = true, l10n: OrbitL10n = OrbitL10n(.en)) -> [Fact] {
        [
            mine
                ? Fact(lead: l10n.t(OrbitL10n.Settings.codexSignInFactYoursLead),
                       rest: l10n.t(OrbitL10n.Settings.codexSignInFactYoursRest))
                : Fact(lead: l10n.t(OrbitL10n.Settings.codexSignInFactEveryoneThisLead),
                       rest: l10n.t(OrbitL10n.Settings.codexSignInFactEveryoneThisRest)),
            Fact(lead: l10n.t(OrbitL10n.Settings.codexSignInFactServerLead),
                 rest: l10n.t(OrbitL10n.Settings.codexSignInFactServerRest)),
            Fact(lead: l10n.t(OrbitL10n.Settings.codexSignInFactSignOutLead),
                 rest: l10n.t(OrbitL10n.Settings.codexSignInFactSignOutRest)),
        ]
    }

    /// The warning that stays: the people in the pool run on the account, and OpenAI's terms treat that as
    /// sharing it — read by its owner, whose the adding is, or by one of the people there, whose account the
    /// whole pool runs on once it is in.
    public static func risk(mine: Bool = true, l10n: OrbitL10n = OrbitL10n(.en)) -> Fact {
        Fact(lead: l10n.t(mine ? OrbitL10n.Settings.codexSignInRiskMineLead : OrbitL10n.Settings.codexSignInRiskMemberLead),
             rest: l10n.t(OrbitL10n.Settings.codexSignInRiskRest))
    }

    // MARK: …and adding one more

    /// Whether this sign-in adds one more account to a pool that already runs on one of the owner's own —
    /// not one OpenAI signed out going back in (`again`) — which has a notice of its own: what the pool
    /// runs on now, that everyone in the pool runs on this account too once it is shared, and what the
    /// pool does without it.
    public static func addsAnother(_ pool: ProviderPool, again: CodexLogin?) -> Bool {
        again == nil && !CodexLoginPool.logins(pool).isEmpty
    }

    /// Its lead, as runs around the pool's name, which is set in bold.
    public static func anotherLeadPrefix(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.codexSignInLeadAnotherPrefix) }
    public static let anotherLeadPrefix = anotherLeadPrefix(OrbitL10n(.en))
    public static func anotherLeadSuffix(_ pool: ProviderPool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let accounts = CodexLoginPool.logins(pool).count
        return l10n.t(OrbitL10n.Settings.codexSignInLeadAnotherSuffix, ["count": .number(accounts)])
    }

    public static func anotherFacts(_ pool: ProviderPool, mine: Bool = true, l10n: OrbitL10n = OrbitL10n(.en)) -> [Fact] {
        [
            Fact(lead: l10n.t(OrbitL10n.Settings.codexSignInAnotherEveryoneLead),
                 rest: mine
                    ? l10n.t(OrbitL10n.Settings.codexSignInAnotherEveryoneMineRest, ["pool": .text(pool.label)])
                    : l10n.t(OrbitL10n.Settings.codexSignInAnotherEveryoneMemberRest)),
            Fact(lead: l10n.t(OrbitL10n.Settings.codexSignInFactServerLead),
                 rest: l10n.t(OrbitL10n.Settings.codexSignInAnotherServerRest)),
            Fact(lead: l10n.t(OrbitL10n.Settings.codexSignInFactSignOutLead),
                 rest: l10n.t(OrbitL10n.Settings.codexSignInAnotherSignOutRest, ["pool": .text(pool.label)])),
        ]
    }

    /// Its warning: someone else's account signed in here is that account shared, and so is the owner's in
    /// a pool others run on.
    public static func anotherRisk(_ l10n: OrbitL10n) -> Fact {
        Fact(lead: l10n.t(OrbitL10n.Settings.codexSignInAnotherRiskLead),
             rest: l10n.t(OrbitL10n.Settings.codexSignInAnotherRiskRest))
    }
    public static let anotherRisk = anotherRisk(OrbitL10n(.en))

    // MARK: the code

    public static func openPage(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.codexSignInOpenPage) }
    public static func enterCode(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.codexSignInEnterCode) }
    public static func enterCodeAsPrefix(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.codexSignInEnterCodeAsPrefix) }
    public static func enterCodeAsSuffix(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.codexSignInEnterCodeAsSuffix) }
    public static func copyCode(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.codexSignInCopyCode) }
    public static func copied(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.codexSignInCopied) }
    public static func waiting(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.codexSignInWaiting) }

    public static let openPage = openPage(OrbitL10n(.en))
    public static let enterCode = enterCode(OrbitL10n(.en))
    /// Signing in again: the account to sign in as, set in bold between the two runs.
    public static let enterCodeAsPrefix = enterCodeAsPrefix(OrbitL10n(.en))
    public static let enterCodeAsSuffix = enterCodeAsSuffix(OrbitL10n(.en))
    public static let copyCode = copyCode(OrbitL10n(.en))
    public static let copied = copied(OrbitL10n(.en))
    public static let waiting = waiting(OrbitL10n(.en))

    /// "The code works until 19:50." — nil for a time this build cannot read.
    public static func expiry(_ iso: String, now: Date = Date(), timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        ProviderPools.formatResetTime(iso, now: now, timeZone: timeZone, l10n: l10n).map {
            l10n.t(OrbitL10n.Settings.codexSignInExpiry, ["time": .text($0)])
        }
    }

    // MARK: how it ended

    /// "wikova@orbitd.io is in My Codex".
    public static func doneTitle(_ account: CodexLogin?, pool: ProviderPool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let who = account.map { CodexLoginPool.name($0, l10n: l10n) } ?? l10n.t(OrbitL10n.Settings.codexSignInYourChatGptAccount)
        return l10n.t(OrbitL10n.Settings.codexSignInDoneTitle, ["account": .text(who), "pool": .text(pool.label)])
    }
    /// How many accounts the pool holds now, and what the one just in is for.
    public static func doneDetail(_ pool: ProviderPool, logins: [CodexLogin], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.codexSignInDoneDetail, ["pool": .text(pool.label), "count": .number(logins.count)])
    }
    /// The account's card under it.
    public static func doneRow(_ account: CodexLogin, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.codexSignInDoneRow, ["line": .text(CodexLoginPool.line(account))])
    }

    public static func expiredTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.codexSignInExpiredTitle) }
    public static func expiredDetail(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.codexSignInExpiredDetail) }
    public static func failedTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.codexSignInFailedTitle) }
    public static let expiredTitle = expiredTitle(OrbitL10n(.en))
    public static let expiredDetail = expiredDetail(OrbitL10n(.en))
    public static let failedTitle = failedTitle(OrbitL10n(.en))
    public static func duplicateTitle(_ pool: ProviderPool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Settings.codexSignInDupTitle, ["pool": .text(pool.label)])
    }
    /// The account by its email when the server named it — an older one names only the pool, and the
    /// sentence then reads without the address.
    public static func duplicateDetail(_ email: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let email else {
            return l10n.t(OrbitL10n.Settings.codexSignInDupDetailGeneric)
        }
        return l10n.t(OrbitL10n.Settings.codexSignInDupDetailEmail, ["email": .text(email)])
    }

    /// A reason in the server's words, as a sentence of its own (web's `sentence`).
    public static func sentence(_ reason: String) -> String {
        let text = reason.trimmingCharacters(in: .whitespacesAndNewlines)
        let capital = (text.first.map { String($0).uppercased() } ?? "") + text.dropFirst()
        guard let last = capital.last, !".!?…".contains(last) else { return capital }
        return capital + "."
    }

    // MARK: reading the server

    /// The server's code for an account the pool already holds.
    public static let duplicateCode = "POOL_CODEX_ACCOUNT_DUPLICATE"

    /// The step a poll's answer moves the sheet to, or nil while it is still waiting on the person
    /// (web's `pollStep`).
    public static func step(after poll: CodexLoginPoll, l10n: OrbitL10n = OrbitL10n(.en)) -> Step? {
        switch poll.status {
        case "PENDING":
            return nil
        case "CONFIRMED":
            return .done(poll.account, logins: poll.logins ?? poll.account.map { [$0] } ?? [])
        case "EXPIRED":
            return .expired
        case "CANCELLED":
            return .failed(l10n.t(OrbitL10n.Settings.codexSignInReasonCancelled))
        case "FAILED":
            return .failed(poll.error ?? l10n.t(OrbitL10n.Settings.codexSignInReasonCliStopped))
        default:
            // Nothing in flight here any more (the server restarted, or another device finished it): an
            // account that is in and running is the sign-in done; anything else has to start again.
            if let account = poll.account, account.active { return .done(account, logins: poll.logins ?? [account]) }
            return .failed(l10n.t(OrbitL10n.Settings.codexSignInReasonNoSignIn))
        }
    }

    /// A failed poll, read: the same account signed in twice has a step of its own, a pool that is gone
    /// ends the sign-in, and anything else — a dropped request — is no answer at all (nil: ask again).
    public static func step(afterPollFailure error: Error, l10n: OrbitL10n = OrbitL10n(.en)) -> Step? {
        if APIClient.refusalCode(error) == duplicateCode {
            return .duplicate(email: APIClient.refusalString(error, "email"))
        }
        if case APIError.http(let status, _) = error, status == 404 {
            return .failed(l10n.t(OrbitL10n.Settings.codexSignInReasonPoolGone))
        }
        return nil
    }

    /// A failed start, read: why, as the step that says so.
    public static func step(afterStartFailure error: Error) -> Step {
        .failed(APIClient.failureReason(error))
    }
}

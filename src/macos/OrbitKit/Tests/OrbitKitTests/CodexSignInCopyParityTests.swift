import Foundation
import XCTest
@testable import OrbitKit

/// "Sign in with ChatGPT" and a Codex pool of one's own on iOS say what the web says. `CodexSignIn` and
/// `CodexLoginPool` carry the web dialog's and the web pool page's words over to the phone, and nothing
/// in either build notices a word changed at one end only — so each one is looked up in the web source
/// it came from. A sentence that names the pool, the account, a count or a time is rendered with the
/// web's own expression in that place (`{pool.label}`, `${member.label}`, `{held.email}`, `{accounts}
/// account{accounts === 1 ? '' : 's'}`), so the comparison is of the whole sentence. A missing
/// counterpart is a FAILURE, never an `XCTSkip`.
///
/// Deliberately not compared: "New pool" — a pool is made on the web (it opens straight to signing in),
/// as a shared pool's is; the words only a phone has to say (the swipe's own label is `Sign out`, the
/// screen-reader name it gives the account — `signOutLabel`, pinned to this client's value below — the
/// web mark's name); and the page the accounts are drawn on, whose words — its head, its way out, who can
/// use it — are `PoolAccessCopyParityTests`'.
final class CodexSignInCopyParityTests: XCTestCase {

    private static let dialog = "src/web/src/components/CodexSignIn.tsx"
    private static let poolPage = "src/web/src/pages/ProviderPoolPage.tsx"
    private static let accountPools = "src/web/src/components/AccountPools.tsx"
    private static let codexLogin = "src/web/src/lib/codexLogin.ts"
    private static let providerPools = "src/web/src/lib/providerPools.ts"

    private enum ParityError: Error, CustomStringConvertible {
        case missing(String)
        var description: String {
            switch self {
            case .missing(let file):
                return "\(file) was not found above this test file. \"Sign in with ChatGPT\" on iOS is one half of a "
                    + "pair; if the web half moved, move this check with it rather than deleting it."
            }
        }
    }

    /// The web file, with its string concatenations joined, JSX's `{' '}` read as the space it is, and
    /// every run of whitespace made one space: where a long sentence or a JSX text node breaks its line
    /// is layout, the words are the contract.
    private func web(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
                    .replacingOccurrences(of: "'\\s*\\+\\s*'", with: "", options: .regularExpression)
                    .replacingOccurrences(of: "\\{' '\\}\\s*", with: " ", options: .regularExpression)
                    .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw ParityError.missing(relative)
    }

    private func assertSays(_ source: String, _ literal: String, in file: String,
                            file testFile: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(source.contains(literal), "\(file) no longer says \(literal)", file: testFile, line: line)
    }

    /// A sentence this client renders for `rendered`, with that text swapped for the web's expression in
    /// its place — a count and its plural, say — so the whole sentence can be looked up in the web source.
    private func asWeb(_ sentence: String, _ rendered: String, _ expression: String,
                       file: StaticString = #filePath, line: UInt = #line) -> String {
        XCTAssertTrue(sentence.contains(rendered), "\(sentence) does not say \(rendered)", file: file, line: line)
        return sentence.replacingOccurrences(of: rendered, with: expression)
    }

    /// A pool whose name is the web's own expression for it, holding `accounts` ChatGPT accounts.
    private func pool(_ label: String, accounts: Int = 0) -> ProviderPool {
        codexPool(label, (0..<accounts).map { CodexLogin(email: "a\($0)@example.com", fingerprint: "…000\($0)") })
    }

    /// A Codex pool of one's own as the decoder draws it: each account it holds one of its members.
    private func codexPool(_ label: String, _ logins: [CodexLogin]) -> ProviderPool {
        let drawn = CodexLoginPool.drawn(slug: "p", logins: logins)
        return ProviderPool(id: "p", slug: "p", label: label, resetsAt: drawn.resetsAt, unavailable: drawn.unavailable,
                            members: drawn.members, engine: "codex", login: logins.first, logins: logins)
    }

    private func account(email: String?, state: String = "SIGNED_OUT") -> CodexLogin {
        CodexLogin(state: state, email: email, plan: "plus", fingerprint: "…AB12")
    }

    /// What signing in means — the lead, the three things, and the warning — and its two presses: for the
    /// pool's first account, and for one OpenAI signed out going back in.
    func testTheNoticeSaysWhatTheWebDialogSays() throws {
        let zh = OrbitL10n(.zhHans)
        let source = try web(Self.dialog)
        for key in [
            OrbitL10n.Settings.codexSignInTitle,
            OrbitL10n.Settings.codexSignInLeadFirst,
            OrbitL10n.Settings.codexSignInLeadAgain,
            OrbitL10n.Settings.codexSignInThisAccount,
            OrbitL10n.Settings.codexSignInFactYoursLead,
            OrbitL10n.Settings.codexSignInFactYoursRest,
            OrbitL10n.Settings.codexSignInFactEveryoneThisLead,
            OrbitL10n.Settings.codexSignInFactEveryoneThisRest,
            OrbitL10n.Settings.codexSignInFactServerLead,
            OrbitL10n.Settings.codexSignInFactServerRest,
            OrbitL10n.Settings.codexSignInFactSignOutLead,
            OrbitL10n.Settings.codexSignInFactSignOutRest,
            OrbitL10n.Settings.codexSignInRiskMineLead,
            OrbitL10n.Settings.codexSignInRiskMemberLead,
            OrbitL10n.Settings.codexSignInRiskRest,
            OrbitL10n.Common.cancel,
            OrbitL10n.Settings.codexSignInGetCode,
        ] {
            assertSays(source, "'\(key)'", in: Self.dialog)
        }
        XCTAssertEqual(CodexSignIn.againLeadPrefix(account(email: nil)),
                       "OpenAI signed this account out. Sign in with it again to put it back in ")
        XCTAssertFalse(CodexSignIn.facts(pool("P"), l10n: zh).first!.lead.isEmpty)
        XCTAssertFalse(CodexSignIn.risk(mine: false, l10n: zh).lead.isEmpty)
    }

    /// Adding one more account to a pool that runs on some already.
    func testTheNoticeForAnotherAccountSaysWhatTheWebDialogSays() throws {
        let zh = OrbitL10n(.zhHans)
        let source = try web(Self.dialog)
        assertSays(source, "step.kind === 'consent' && !again && accounts > 0 &&", in: Self.dialog)
        assertSays(source, "const again = held !== null;", in: Self.dialog)
        assertSays(source, "const accounts = poolLogins(pool).length;", in: Self.dialog)
        XCTAssertFalse(CodexSignIn.addsAnother(pool("P"), again: nil), "a pool with no account signs in its first")
        XCTAssertTrue(CodexSignIn.addsAnother(pool("P", accounts: 1), again: nil))
        XCTAssertFalse(CodexSignIn.addsAnother(pool("P", accounts: 1), again: account(email: "e")),
                       "an account going back in is not one more")
        XCTAssertEqual(CodexSignIn.anotherLeadSuffix(pool("P", accounts: 1)), ". It runs on 1 account now.")
        for key in [
            OrbitL10n.Settings.codexSignInLeadAnother,
            OrbitL10n.Settings.codexSignInAnotherEveryoneLead,
            OrbitL10n.Settings.codexSignInAnotherEveryoneMineRest,
            OrbitL10n.Settings.codexSignInAnotherEveryoneMemberRest,
            OrbitL10n.Settings.codexSignInAnotherServerRest,
            OrbitL10n.Settings.codexSignInAnotherSignOutRest,
            OrbitL10n.Settings.codexSignInAnotherRiskLead,
            OrbitL10n.Settings.codexSignInAnotherRiskRest,
        ] {
            assertSays(source, "'\(key)'", in: Self.dialog)
        }
        XCTAssertFalse(CodexSignIn.anotherFacts(pool("P", accounts: 2), l10n: zh).first!.lead.isEmpty)
    }

    /// The code: the page to open, what to do there, the code and its copy press, the wait, the expiry.
    func testTheCodeStepSaysWhatTheWebDialogSays() throws {
        let zh = OrbitL10n(.zhHans)
        let source = try web(Self.dialog)
        for key in [
            OrbitL10n.Settings.codexSignInOpenPage,
            OrbitL10n.Settings.codexSignInEnterCode,
            OrbitL10n.Settings.codexSignInEnterCodeAs,
            OrbitL10n.Settings.codexSignInCopied,
            OrbitL10n.Settings.codexSignInCopyCode,
            OrbitL10n.Settings.codexSignInWaiting,
            OrbitL10n.Settings.codexSignInExpiry,
        ] {
            assertSays(source, "'\(key)'", in: Self.dialog)
        }
        let utc = TimeZone(identifier: "UTC")!
        let now = RelativeTime.parse("2026-09-28T12:00:00.000Z")!
        XCTAssertEqual(CodexSignIn.expiry("2026-09-28T12:15:00.000Z", now: now, timeZone: utc), "The code works until 12:15 PM.")
        XCTAssertFalse(CodexSignIn.expiry("2026-09-28T12:15:00.000Z", now: now, timeZone: utc, l10n: zh)?.isEmpty ?? true)
    }

    /// How it ended: in — and how many accounts the pool holds now — expired, stopped, or the same
    /// account twice, which names it when the server does and offers a new code for a different one.
    func testEachEndingSaysWhatTheWebDialogSays() throws {
        let zh = OrbitL10n(.zhHans)
        let source = try web(Self.dialog)
        let label = pool("{pool.label}")
        XCTAssertEqual(CodexSignIn.doneTitle(nil, pool: label), "Your ChatGPT account is in {pool.label}")
        let signedIn = account(email: "e", state: "ACTIVE")
        XCTAssertEqual(CodexSignIn.doneDetail(label, logins: [signedIn]),
                       "{pool.label} has 1 account now. A session moves to this one when the account it’s on runs out.")
        XCTAssertTrue(CodexSignIn.doneRow(signedIn).hasSuffix(" · its sign-in stays on the Orbit server"))
        for key in [
            OrbitL10n.Settings.codexSignInDoneTitle,
            OrbitL10n.Settings.codexSignInYourChatGptAccount,
            OrbitL10n.Settings.codexSignInDoneDetail,
            OrbitL10n.Settings.codexSignInDoneRow,
            OrbitL10n.Common.done,
            OrbitL10n.Settings.codexSignInExpiredTitle,
            OrbitL10n.Settings.codexSignInExpiredDetail,
            OrbitL10n.Settings.codexSignInFailedTitle,
            OrbitL10n.Settings.codexSignInDupTitle,
            OrbitL10n.Settings.codexSignInDupDetailEmail,
            OrbitL10n.Settings.codexSignInDupDetailGeneric,
            OrbitL10n.Common.close,
            OrbitL10n.Settings.codexSignInTryAgain,
            OrbitL10n.Settings.codexSignInNewCode,
        ] {
            assertSays(source, "'\(key)'", in: Self.dialog)
        }
        XCTAssertFalse(CodexSignIn.doneDetail(label, logins: [signedIn], l10n: zh).isEmpty)
    }

    /// Why a sign-in stopped, when the server's answer is not a reason of its own: the same words.
    func testTheReasonsItGivesAreTheWebDialogs() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let source = try web(Self.dialog)
        for (poll, key) in [
            (CodexLoginPoll(status: "CANCELLED"), OrbitL10n.Settings.codexSignInReasonCancelled),
            (CodexLoginPoll(status: "FAILED"), OrbitL10n.Settings.codexSignInReasonCliStopped),
            (CodexLoginPoll(status: "NONE"), OrbitL10n.Settings.codexSignInReasonNoSignIn),
        ] {
            guard case .failed(let reason) = CodexSignIn.step(after: poll) else {
                return XCTFail("\(poll.status) did not end the sign-in")
            }
            assertSays(source, "'\(key)'", in: Self.dialog)
            XCTAssertEqual(reason, en.t(key))
            XCTAssertFalse(zh.t(key).isEmpty)
        }
        guard case .failed(let gone) = CodexSignIn.step(afterPollFailure: APIError.http(status: 404, body: nil)) else {
            return XCTFail("a pool that is gone did not end the sign-in")
        }
        assertSays(source, "'\(OrbitL10n.Settings.codexSignInReasonPoolGone)'", in: Self.dialog)
        XCTAssertEqual(gone, en.t(OrbitL10n.Settings.codexSignInReasonPoolGone))
        assertSays(source, "'\(CodexSignIn.duplicateCode)'", in: Self.dialog)
        assertSays(source, "const email = e.body?.email;", in: Self.dialog)
        XCTAssertFalse(source.contains("POOL_CODEX_ACCOUNT_TAKEN"),
                       "\(Self.dialog) reads POOL_CODEX_ACCOUNT_TAKEN again — so should CodexSignIn")
    }

    /// The pool's page, signing one of its accounts out: the account it signs out is named — by its
    /// fingerprint to the server, by its email here.
    func testThePoolPageSaysWhatTheWebPageSays() throws {
        let page = try web(Self.poolPage)
        assertSays(page, "'settings.poolSignedOutToast'", in: Self.poolPage)
        assertSays(page, "/account?fingerprint=${encodeURIComponent(login.fingerprint)}", in: Self.poolPage)
    }

    /// An account's row and the card's head: its line, its windows, why it is out, its two presses, the
    /// NEXT mark only among several, and what signing it out leaves running.
    func testTheAccountsRowSaysWhatTheWebRowSays() throws {
        let zh = OrbitL10n(.zhHans)
        let row = try web(Self.accountPools)
        for key in [
            OrbitL10n.Settings.poolNoAccountYetYou,
            OrbitL10n.Settings.poolNoAccountYetOwner,
            OrbitL10n.Settings.poolJustMe,
            OrbitL10n.Settings.poolNoQuotaReported,
            OrbitL10n.Settings.poolResetsWhen,
            OrbitL10n.Settings.poolSignedOutReason,
            OrbitL10n.Settings.poolSignedOutReasonNotYours,
            OrbitL10n.Settings.poolPersonWhoSignedIn,
            OrbitL10n.Settings.poolSignInAgain,
            OrbitL10n.Settings.poolSignOut,
            OrbitL10n.Settings.poolSignOutTitle,
            OrbitL10n.Settings.poolSignOutNoteOthers,
            OrbitL10n.Settings.poolSignOutNoteAlone,
            OrbitL10n.Settings.poolChipNext,
        ] {
            assertSays(row, "'\(key)'", in: Self.accountPools)
        }
        XCTAssertEqual(CodexLoginPool.noAccount,
                       "No account yet — no session can start on this pool until you sign in with ChatGPT.")
        XCTAssertEqual(CodexLoginPool.noAccountOwner,
                       "No account yet — no session can start on this pool until its owner signs in with ChatGPT.")
        XCTAssertEqual(ProvidersOverview.codexPoolLine(pool("P", accounts: 2)), "Just me · 2 of 2 accounts available")
        let signingOut = account(email: "user@example.com")
        XCTAssertEqual(CodexLoginPool.signOutLabel(signingOut), "Sign out user@example.com")
        XCTAssertTrue(CodexLoginPool.signOutNote(pool("P", accounts: 2)).hasSuffix("its other account."))
        XCTAssertFalse(CodexLoginPool.signOutNote(pool("P", accounts: 2), l10n: zh).isEmpty)

        let lib = try web(Self.codexLogin)
        XCTAssertEqual(CodexLoginPool.line(account(email: "e")), "ChatGPT Plus · …AB12")
        assertSays(lib, "`${plan ? `ChatGPT ${plan}` : 'ChatGPT'} · ${login.fingerprint}`", in: Self.codexLogin)
        assertSays(lib, "'settings.codexSignInChatGptAccount'", in: Self.codexLogin)
        assertSays(lib, "'settings.poolNotSignedIn'", in: Self.codexLogin)
        assertSays(lib, "'settings.poolStatusSignedOut'", in: Self.codexLogin)

        let tags = try web(Self.providerPools)
        let out = PoolMember(id: "m", slug: "m", label: "m", state: .signedOut)
        XCTAssertEqual(ProviderPools.memberStatus(out), PoolStatus(label: "Signed out", tone: .danger))
        assertSays(tags, "'settings.poolStatusSignedOut'", in: Self.providerPools)
    }

    /// The head names the account the next session starts on — just named while it is the pool's only
    /// account, "Next:" among several, "Next for you:" once other people use the pool — and reads its
    /// tightest window by its short name.
    func testTheHeadSaysWhatTheWebPoolGaugeSays() throws {
        let card = try web(Self.accountPools)
        assertSays(card, "'settings.poolNextForYou'", in: Self.accountPools)
        assertSays(card, "'settings.poolNext'", in: Self.accountPools)
        let usage = PlanUsageSnapshot(provider: "codex",
                                      primary: PlanUsageWindow(utilization: 6, windowDurationMins: 300),
                                      secondary: PlanUsageWindow(utilization: 97, windowDurationMins: 10080))
        let first = CodexLogin(email: "a@b.c", fingerprint: "…016a", usage: usage)
        XCTAssertEqual(ProviderPools.headline(codexPool("P", [first])), "a@b.c")
        let two = codexPool("P", [first, CodexLogin(email: "b", fingerprint: "…7QX4")])
        XCTAssertEqual(ProviderPools.headline(two), "Next: a@b.c")
        XCTAssertEqual(ProviderPools.headGauge(two)?.label, "Weekly 97%")
        assertSays(card, "{`${windowName(compactWindowLabel(quota.label), t)} ${quota.percent}%`}", in: Self.accountPools)
        let unread = codexPool("P", [CodexLogin(email: "e", fingerprint: "…016a")])
        XCTAssertEqual(ProviderPools.headGauge(unread)?.label, CodexLoginPool.noQuota)
        assertSays(card, "'settings.poolNoLimit'", in: Self.accountPools)
        assertSays(card, "'settings.poolNoQuotaReported'", in: Self.accountPools)
    }
}

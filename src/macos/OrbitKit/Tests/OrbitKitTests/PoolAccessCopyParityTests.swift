import Foundation
import XCTest
@testable import OrbitKit

/// What scheme A (docs/mocks/account-pool-access/01–03) put on a Codex pool's page says on iOS what it says
/// on the web: the page drawn for whoever reads it (`CodexPoolPage` ↔ `CodexPoolPage` in
/// pages/ProviderPoolPage.tsx); whose sessions each account runs — "Only you", "Everyone here" — and the one
/// locked line somebody the owner added sees (components/AccountPools.tsx); "Who can use it", Share and
/// "Make it just mine" (`WhoCanUseIt`, `SharePool`, `JustMine` ↔ components/SharedPool.tsx), with the
/// warning a pool shared before it has an API key gives; "Add account"'s choice; the Providers card's head;
/// and the picker's "No key you can run on" (lib/sessionProviderChoices.ts). Neither build compiles the
/// other, so each word is looked up in the web source it came from, rendered with the web's own expression
/// wherever a sentence names the pool, a person or a count — and every sentence this client composes from
/// the boards' own pool (`PoolAccessBoards`) is looked up, whole, among the sentences the web's own specs
/// expect of the same pool. A missing counterpart is a FAILURE, never an `XCTSkip`.
///
/// Deliberately not compared: the dialogs' Cancel, which on a phone is a sheet's × or the system's
/// confirmation Cancel (`AddPoolKey.cancel`, compared in SharedPoolCopyParityTests); the tooltip on the
/// web head's gauge, which a phone has no hover for; "Pool deleted" and "You left …", which the web says
/// after the page has gone, where a phone just closes it; and the layout, where the web's one line under
/// the pool's name is the phone's head plus the Accounts section's footer (`howSentence`, compared as the
/// web's `how`).
final class PoolAccessCopyParityTests: XCTestCase {

    private static let poolPage = "src/web/src/pages/ProviderPoolPage.tsx"
    private static let accountPools = "src/web/src/components/AccountPools.tsx"
    private static let sharedPool = "src/web/src/components/SharedPool.tsx"
    private static let choices = "src/web/src/lib/sessionProviderChoices.ts"
    private static let sharedPools = "src/web/src/lib/sharedPools.ts"
    /// The web's specs of the same page, mounted on the boards' own pool: what they expect it to say.
    private static let whoSpec = "src/web/src/pages/ProviderPoolPage.whoCanUseIt.test.tsx"
    private static let accessSpec = "src/web/src/pages/ProviderPoolPage.access.test.tsx"
    private static let choicesSpec = "src/web/src/lib/sessionProviderChoices.test.ts"

    private enum ParityError: Error, CustomStringConvertible {
        case missing(String)
        var description: String {
            switch self {
            case .missing(let file):
                return "\(file) was not found above this test file. A Codex pool's page on iOS is one half of a pair; "
                    + "if the web half moved, move this check with it rather than deleting it."
            }
        }
    }

    /// The web file, with its string concatenations joined, JSX's `{' '}` read as the space it is, and
    /// every run of whitespace made one space: where a long sentence or a JSX text node breaks its line is
    /// layout, the words are the contract.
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

    /// A sentence this client drew from the boards' pool, among those the web's spec expects of it.
    private func assertExpects(_ spec: String, _ sentence: String, in file: String,
                               file testFile: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(spec.contains("'\(sentence)'"), "\(file) expects no '\(sentence)'", file: testFile, line: line)
    }

    /// A sentence rendered for `rendered`, with that text swapped for the web's expression in its place.
    private func asWeb(_ sentence: String, _ rendered: String, _ expression: String,
                       file: StaticString = #filePath, line: UInt = #line) -> String {
        XCTAssertTrue(sentence.contains(rendered), "\(sentence) does not say \(rendered)", file: file, line: line)
        return sentence.replacingOccurrences(of: rendered, with: expression)
    }

    /// A pool whose name, and whose owner's, are the web's own expressions for them — its owner's ChatGPT
    /// accounts read by whoever asks (2026-10-03), and no keys unless the caller names some.
    private func pool(_ label: String, owner: String = "Owner", keys: [SharedPoolKey] = [],
                      people: Int = 1, logins: [CodexLogin] = []) -> SharedPool {
        let everyone = [SharedPoolPerson(userId: "o", name: owner, role: .admin, creator: true, you: true)]
            + (1..<max(people, 1)).map { SharedPoolPerson(userId: "p\($0)", name: "P\($0)") }
        return SharedPool(id: "p", slug: "p", label: label, shared: false, logins: logins,
                          people: everyone, keys: keys)
    }

    /// The person who signed an account in, as the page names them on its row (web's `contributorOf`).
    private func contributor(_ login: CodexLogin, in pool: ProviderPool) -> String? {
        guard let access = pool.shared, let userId = login.userId else { return nil }
        let key = PublicID.storageKey(userId)
        return access.people.first { PublicID.storageKey($0.userId) == key }?.name
    }

    // MARK: - the page

    /// The line under the pool's name — who can use it, how many people (to anybody but its owner), how many
    /// of its accounts or keys can run, and what the reader's sessions run on — Shared, and the head's press.
    func testThePageHeadSaysWhatTheWebPageSays() throws {
        let zh = OrbitL10n(.zhHans)
        let page = try web(Self.poolPage)
        for key in [
            OrbitL10n.Settings.poolCodexPoolTitle,
            OrbitL10n.Settings.poolWhose,
            OrbitL10n.Settings.poolMeAndOthers,
            OrbitL10n.Settings.poolJustMe,
            OrbitL10n.Settings.poolHowMemberAccounts,
            OrbitL10n.Settings.poolHowMemberKeys,
            OrbitL10n.Settings.poolHowMemberKeysOwnFirst,
            OrbitL10n.Settings.poolHowKeys,
            OrbitL10n.Settings.poolHowShared,
            OrbitL10n.Settings.poolHowJustMe,
            OrbitL10n.Settings.poolChipShared,
            OrbitL10n.Settings.poolAddAccount,
            OrbitL10n.Settings.poolAddAKey,
            OrbitL10n.Settings.poolAccountsHeader,
        ] {
            assertSays(page, "'\(key)'", in: Self.poolPage)
        }
        assertSays(page, "setDialog( !mayAddAccount ? { kind: 'addKey' } : mine && !access ? { kind: 'signIn', login: null } : { kind: 'choose' }, )",
                   in: Self.poolPage)
        assertSays(page, "const mayAddAccount = mine || (!!access && canAddAccount(access));", in: Self.poolPage)

        // The boards' pool, read three ways, says what the web's spec expects of it.
        let spec = try web(Self.whoSpec)
        let alone = PoolAccessBoards.ownersPage(people: [], keys: [])
        let shared = PoolAccessBoards.ownersPage()
        let zhang = PoolAccessBoards.zhangsPage()
        assertExpects(spec, PoolAccessBoards.line(alone), in: Self.whoSpec)
        assertExpects(spec, PoolAccessBoards.line(shared), in: Self.whoSpec)
        assertExpects(spec, PoolAccessBoards.line(zhang), in: Self.whoSpec)
        XCTAssertEqual(PoolAccessBoards.line(zhang),
                       "Codex pool · jianghailong’s · 3 people · 4 of 4 accounts and keys you can run on available · each session starts on its ChatGPT accounts; the API keys when none of them can run.")
        XCTAssertEqual([alone.addLabel, shared.addLabel, zhang.addLabel], ["Add account", "Add account", "Add account"])
        XCTAssertEqual([alone.accountsCount, shared.accountsCount, zhang.accountsCount], [2, 4, nil])
        XCTAssertFalse(shared.who(zh).isEmpty)
        XCTAssertFalse(shared.how(zh).isEmpty)
    }

    /// A team's pool, as each role reads it (docs/mocks/team-accounts ㊴–㊺): its people read only with where they
    /// change, its rules, deleting and pausing for its admins alone, no leaving it, and a key or an account of
    /// their own from any member — in the web page's words.
    func testATeamsPoolIsReadByRoleInTheWebPagesWords() throws {
        func pool(_ role: SharedPoolRole, keys: [SharedPoolKey] = []) -> SharedPool {
            SharedPool(id: "p", slug: "p", label: "Acme Codex", team: true, viewerRole: role,
                       people: [SharedPoolPerson(userId: "m", name: "Lin", role: role, you: true)], keys: keys)
        }
        let mine = SharedPoolKey(id: "k", label: "lin", fingerprint: "sk-…AB12",
                                 contributor: PoolKeyContributor(userId: "m", name: "Lin", you: true))
        let account = CodexLogin(state: "ACTIVE", email: "lin@acme.dev", plan: "plus", fingerprint: "…016a", userId: "m")
        for role in [SharedPoolRole.admin, .member] {
            let admin = role == .admin
            let read = pool(role, keys: [mine])
            let page = try XCTUnwrap(CodexPoolPage(own: nil, access: read, teamName: "Acme"))
            XCTAssertEqual([page.showsExit, page.deletes], [admin, admin], "only an admin deletes it, and nobody leaves it")
            XCTAssertEqual(page.adding, .choose, "anybody but a viewer adds their own")
            XCTAssertEqual(page.who, "Everyone in Acme")
            XCTAssertFalse(page.subtitleRest.contains("person"))
            XCTAssertEqual(page.accountsCount, 1)
            let card = WhoCanUseIt(pool: read, accounts: 0, teamName: "Acme")
            XCTAssertEqual(card.rows.count, 1, "its people are listed even while there is one")
            XCTAssertEqual([card.addsPeople, card.showsMode, card.manages(read.people[0])], [false, false, false])
            XCTAssertEqual(card.showsRule, admin)
            XCTAssertNil(card.warning)
            XCTAssertEqual([SharedPoolPage.canPause(mine, in: read), SharedPoolPage.canPause(account, in: read)], [admin, admin],
                           "a member cannot pause even what they put in")
            XCTAssertEqual([SharedPoolPage.canRemove(mine, in: read), SharedPoolPage.canSignOut(account, in: read)], [true, true])
            XCTAssertFalse(ProviderPools.readByMember(page.pool))
            XCTAssertTrue(ProvidersOverview.isShared(page.pool))
        }

        let team = "${team?.name ?? 'the team'}"
        let empty = try XCTUnwrap(CodexPoolPage(own: nil, access: pool(.admin), teamName: team))
        assertSays(try web(Self.poolPage), "`\(empty.who)`", in: Self.poolPage)
        assertSays(try web(Self.poolPage), "`\(empty.outNote)`", in: Self.poolPage)
        assertSays(try web(Self.accountPools), "`\(try XCTUnwrap(empty.emptyNote))`", in: Self.accountPools)
        let card = WhoCanUseIt(pool: pool(.admin), accounts: 0, teamName: "{team?.name ?? 'the team'}")
        let said = try web(Self.sharedPool)
        for words in [card.keysRule().title, card.keysRule().hint, card.accountsRule().title, card.accountsRule().hint] {
            assertSays(said, "'\(words)'", in: Self.sharedPool)
        }
        assertSays(said, try XCTUnwrap(card.teamNote), in: Self.sharedPool)
        assertSays(said, ">\(WhoCanUseIt.teamMembers)</Link>", in: Self.sharedPool)

        let decoded = try JSONDecoder().decode(SharedPool.self, from: Data(#"{"id":"p","slug":"p","team":true,"viewerRole":"MEMBER"}"#.utf8))
        XCTAssertTrue(decoded.team)
        XCTAssertFalse(try JSONDecoder().decode(SharedPool.self, from: Data(#"{"id":"p","slug":"p"}"#.utf8)).team)
    }

    /// Whose sessions each credential runs, once its owner shares the pool — everyone's, the accounts'
    /// included since 2026-10-03 — and what the head says of the next one: the reader's, once shared.
    func testTheAccountsCardSaysWhoseSessionsEachAccountRuns() throws {
        let zh = OrbitL10n(.zhHans)
        let card = try web(Self.accountPools)
        for key in [
            OrbitL10n.Settings.poolEveryoneHere,
            OrbitL10n.Settings.poolNounAccounts,
            OrbitL10n.Settings.poolNounAccountsAndKeysYouCanRunOn,
            OrbitL10n.Settings.poolNounKeysYouCanRunOn,
            OrbitL10n.Settings.poolNounAccountsYouCanRunOn,
            OrbitL10n.Settings.poolNextForYou,
            OrbitL10n.Settings.poolNoLimit,
            OrbitL10n.Settings.poolNoQuotaReported,
        ] {
            assertSays(card, "'\(key)'", in: Self.accountPools)
        }
        assertSays(card, "const tagged = !!shared && ownsPool(shared) && hasPeople(shared);", in: Self.accountPools)
        assertSays(card, "const readByMember = (pool: ProviderPool): boolean => !!pool.shared && !pool.shared.team && !ownsPool(pool.shared);",
                   in: Self.accountPools)

        let spec = try web(Self.whoSpec)
        let shared = PoolAccessBoards.ownersPage()
        XCTAssertTrue(shared.tagged)
        let lines = shared.pool.members.map { member -> String in
            if let login = member.login {
                return "\(CodexLoginPool.line(login, contributor: contributor(login, in: shared.pool))) · \(CodexPoolPage.everyoneHere)"
            }
            return "\(SharedPoolPage.keyLine(member.key!)) · \(CodexPoolPage.everyoneHere)"
        }
        XCTAssertEqual(lines, ["jianghailong · ChatGPT Plus · …016a · Everyone here",
                               "jianghailong · ChatGPT Pro · …7QX4 · Everyone here",
                               "jianghailong · sk-…AB12 · Everyone here", "Zhang Min · sk-…7K2P · Everyone here"])
        for line in lines { assertExpects(spec, line, in: Self.whoSpec) }
        assertExpects(spec, ProviderPools.headline(shared.pool), in: Self.whoSpec)
        assertExpects(spec, try XCTUnwrap(ProviderPools.headGauge(shared.pool)?.label), in: Self.whoSpec)

        let zhang = PoolAccessBoards.zhangsPage()
        XCTAssertFalse(zhang.tagged)
        let theirs = zhang.pool.members.map { member -> String in
            if let login = member.login { return CodexLoginPool.line(login, contributor: contributor(login, in: zhang.pool)) }
            return SharedPoolPage.keyLine(member.key!)
        }
        XCTAssertEqual(theirs, ["jianghailong · ChatGPT Plus · …016a", "jianghailong · ChatGPT Pro · …7QX4",
                                "Zhang Min · sk-…7K2P", "jianghailong · sk-…AB12"])
        for line in theirs { assertExpects(spec, line, in: Self.whoSpec) }
        XCTAssertEqual(ProviderPools.headline(zhang.pool), "Next for you: hl.work@gmail.com")
        XCTAssertFalse(ProviderPools.headline(zhang.pool, l10n: zh).isEmpty)
        assertExpects(spec, ProviderPools.headline(zhang.pool), in: Self.whoSpec)
        assertExpects(spec, try XCTUnwrap(ProviderPools.headGauge(zhang.pool)?.label), in: Self.whoSpec)
    }

    /// Deleting the pool — its ChatGPT sign-ins, its API keys, or both, said as it is — and leaving it.
    func testGoingOutSaysWhatTheWebPageSays() throws {
        let zh = OrbitL10n(.zhHans)
        let page = try web(Self.poolPage)
        for key in [
            OrbitL10n.Settings.poolLeaveNote,
            OrbitL10n.Settings.poolDeleteNoteSignInAlone,
            OrbitL10n.Settings.poolDeleteNoteSignInShared,
            OrbitL10n.Settings.poolDeleteNoteSignInsAlone,
            OrbitL10n.Settings.poolDeleteNoteSignInsShared,
            OrbitL10n.Settings.poolDeleteNoteKeysAlone,
            OrbitL10n.Settings.poolDeleteNoteKeysShared,
            OrbitL10n.Settings.poolDeleteNoteSignInAndKeysAlone,
            OrbitL10n.Settings.poolDeleteNoteSignInAndKeysShared,
            OrbitL10n.Settings.poolDeleteNoteSignInsAndKeysAlone,
            OrbitL10n.Settings.poolDeleteNoteSignInsAndKeysShared,
            OrbitL10n.Settings.poolDeleteTitle,
            OrbitL10n.Settings.poolLeaveTitle,
            OrbitL10n.Common.delete,
            OrbitL10n.Settings.poolLeave,
            OrbitL10n.Settings.poolDeletePool,
            OrbitL10n.Settings.poolLeavePool,
        ] {
            assertSays(page, "'\(key)'", in: Self.poolPage)
            XCTAssertFalse(zh.t(key, ["label": "P"]).isEmpty)
        }

        let spec = try web(Self.whoSpec)
        for page in [PoolAccessBoards.ownersPage(people: [], keys: []), PoolAccessBoards.ownersPage(),
                     PoolAccessBoards.zhangsPage()] {
            assertExpects(spec, page.outNote, in: Self.whoSpec)
            XCTAssertFalse(page.outNote(zh).isEmpty)
        }
        XCTAssertEqual(PoolAccessBoards.ownersPage().outNote,
                       "Its ChatGPT sign-ins and API keys are deleted from the Orbit server, and nobody can run on it.")
        let one = CodexPoolPage(own: PoolAccessBoards.ownPool([PoolAccessBoards.accounts[0]]), access: nil)!
        XCTAssertEqual(one.outNote, "Its ChatGPT sign-in is deleted from the Orbit server with it.")
    }

    /// "Add account" asks first what kind goes in, and says on the choice whose sessions each runs.
    func testAddAccountAsksWhatTheWebDialogAsks() throws {
        let zh = OrbitL10n(.zhHans)
        let page = try web(Self.poolPage)
        for key in [
            OrbitL10n.Settings.poolAddAccountModalTitle,
            OrbitL10n.Settings.codexSignInTitle,
            OrbitL10n.Settings.poolKindChatGptFirst,
            OrbitL10n.Settings.poolKindChatGptAnother,
            OrbitL10n.Settings.poolKindChatGptBold,
            OrbitL10n.Settings.poolKindChatGptMineRest,
            OrbitL10n.Settings.poolKindChatGptMemberRest,
            OrbitL10n.Settings.poolKindKeyTitle,
            OrbitL10n.Settings.poolKindKeyLead,
            OrbitL10n.Settings.poolKindKeyBold,
            OrbitL10n.Settings.poolKindKeyRest,
            OrbitL10n.Settings.poolContinue,
        ] {
            assertSays(page, "'\(key)'", in: Self.poolPage)
            XCTAssertFalse(zh.t(key, ["label": "P"]).isEmpty)
        }
        assertSays(page, "setDialog(kind === 'key' ? { kind: 'addKey' } : { kind: 'signIn', login: null })", in: Self.poolPage)

        let spec = try web(Self.whoSpec)
        assertExpects(spec, CodexPoolPage.addAccountTitle("Codex Pool"), in: Self.whoSpec)
        for kind in CodexPoolPage.kinds(accounts: 2) {
            assertExpects(spec, "\(kind.title)\(kind.lead) \(kind.bold)\(kind.rest)", in: Self.whoSpec)
        }
        XCTAssertFalse(CodexPoolPage.kinds(accounts: 2, l10n: zh).first!.title.isEmpty)
    }

    // MARK: - who can use it

    /// The card's head, its owner's switch and what it means, each person's row, the rule and the lock.
    func testWhoCanUseItSaysWhatTheWebCardSays() throws {
        let zh = OrbitL10n(.zhHans)
        let card = try web(Self.sharedPool)
        for key in [
            OrbitL10n.Settings.poolWhoCanUseIt,
            OrbitL10n.Settings.poolShareNote,
            OrbitL10n.Settings.poolSetByShareNote,
            OrbitL10n.Settings.poolAddPeople,
            OrbitL10n.Settings.poolJustMe,
            OrbitL10n.Settings.poolMeAndPeople,
            OrbitL10n.Settings.poolTheySeeWeb,
            OrbitL10n.Settings.poolNobodyElse,
            OrbitL10n.Settings.poolChipOwner,
            OrbitL10n.Settings.poolChipAdmin,
            OrbitL10n.Settings.poolRunsOnEverything,
            OrbitL10n.Settings.poolRunsOnKeys,
            OrbitL10n.Settings.poolMakeMember,
            OrbitL10n.Settings.poolMakeAdmin,
            OrbitL10n.Settings.poolRuleKeysTitle,
            OrbitL10n.Settings.poolRuleKeysHint,
            OrbitL10n.Settings.poolRuleAccountsTitle,
            OrbitL10n.Settings.poolRuleAccountsHint,
            OrbitL10n.Settings.poolWhoFootLead,
            OrbitL10n.Settings.poolWhoFootRest,
        ] {
            assertSays(card, "'\(key)'", in: Self.sharedPool)
            XCTAssertFalse(zh.t(key, ["owner": "O", "label": "P"]).isEmpty)
        }
        XCTAssertEqual(WhoCanUseIt.theySee("Codex Pool"),
                       "They see Codex Pool on their Machines & models page and in the session picker.")
        XCTAssertFalse(WhoCanUseIt.theySee("Codex Pool", l10n: zh).isEmpty)
        XCTAssertEqual(SharedPoolPage.listOf(["a", "b", "c"]), "a, b and c")

        let spec = try web(Self.whoSpec)
        let shared = try XCTUnwrap(PoolAccessBoards.ownersPage().access).whoCanUseIt(accounts: 2)
        let zhang = try XCTUnwrap(PoolAccessBoards.zhangsPage().access).whoCanUseIt(accounts: 0)
        for card in [shared, zhang] {
            assertExpects(spec, try XCTUnwrap(card.note), in: Self.whoSpec)
            for person in card.rows {
                let line = card.line(person)
                assertExpects(spec, line.runs.map { "\($0) · \(line.rest)" } ?? line.rest, in: Self.whoSpec)
            }
        }
        assertExpects(spec, "They see Codex Pool under Account pools in their Settings and in the session picker.",
                      in: Self.whoSpec)
        XCTAssertEqual(shared.modeHint, "They see Codex Pool on their Machines & models page and in the session picker.")
        assertExpects(spec, PoolAccessBoards.ownersPage(people: [], keys: []).access!.whoCanUseIt(accounts: 2).modeHint,
                      in: Self.whoSpec)
        assertExpects(spec, WhoCanUseIt.footLead + WhoCanUseIt.footRest, in: Self.whoSpec)
    }

    /// Shared with people before it has an API key: who can't start a session on it yet, and what fixes it.
    func testTheWarningOfAPoolWithNoKeySaysWhatTheWebCardSays() throws {
        let zh = OrbitL10n(.zhHans)
        let card = try web(Self.sharedPool)
        for key in [
            OrbitL10n.Settings.poolWhoWarnLead,
            OrbitL10n.Settings.poolWhoWarnNoKey,
            OrbitL10n.Settings.poolWhoWarnNoKeyNoAccount,
            OrbitL10n.Settings.poolAddApiKey,
        ] {
            assertSays(card, "'\(key)'", in: Self.sharedPool)
            XCTAssertFalse(zh.t(key, ["names": "A", "label": "P"]).isEmpty)
        }

        let spec = try web(Self.accessSpec)
        let shared = PoolAccessBoards.access(PoolAccessBoards.jiang, keys: [])
        let lin = PoolAccessBoards.access(PoolAccessBoards.jiang, people: [PoolAccessBoards.lin], keys: [], label: "Orbit Codex")
        let team = PoolAccessBoards.access(PoolAccessBoards.jiang, keys: [], label: "Team Codex", shared: true)
        for (pool, accounts) in [(shared, 0), (lin, 0), (team, 0)] as [(SharedPool, Int?)] {
            let warning = try XCTUnwrap(pool.whoCanUseIt(accounts: accounts).warning)
            assertExpects(spec, warning.lead + warning.rest, in: Self.accessSpec)
        }
        XCTAssertNil(PoolAccessBoards.access(PoolAccessBoards.jiang, keys: []).whoCanUseIt(accounts: 2).warning,
                     "an account runs them")
        XCTAssertNil(PoolAccessBoards.access(PoolAccessBoards.jiang).whoCanUseIt(accounts: 0).warning, "the pool has a key")
        XCTAssertNil(PoolAccessBoards.access(PoolAccessBoards.zhang, keys: []).whoCanUseIt(accounts: 0).warning,
                     "said to its owner alone")
    }

    /// "Share <pool>": what being added means — or, with no key yet, that it can't take their sessions — and
    /// the presses, then how it went.
    func testShareSaysWhatTheWebDialogSays() throws {
        let zh = OrbitL10n(.zhHans)
        let dialog = try web(Self.sharedPool)
        for key in [
            OrbitL10n.Settings.poolShareTitle,
            OrbitL10n.Settings.poolEmailsPlaceholder,
            OrbitL10n.Settings.poolShareRiskLead,
            OrbitL10n.Settings.poolShareRiskRest,
            OrbitL10n.Settings.poolShareRiskRestWithAccounts,
            OrbitL10n.Settings.poolShareFactSeeLead,
            OrbitL10n.Settings.poolShareFactSeeRestWeb,
            OrbitL10n.Settings.poolShareFactStartAccountsLead,
            OrbitL10n.Settings.poolShareFactStartAccountsWaitRest,
            OrbitL10n.Settings.poolShareFactStartAccountsFallRest,
            OrbitL10n.Settings.poolShareFactRunKeysLead,
            OrbitL10n.Settings.poolShareFactRunKeysRest,
            OrbitL10n.Settings.poolShareFactAddAccountsLead,
            OrbitL10n.Settings.poolShareFactAddAccountsRest,
            OrbitL10n.Settings.poolShareFactShareLead,
            OrbitL10n.Settings.poolShareFactShareRest,
            OrbitL10n.Settings.poolRuleKeysTitle,
            OrbitL10n.Settings.poolShareAnyway,
            OrbitL10n.Settings.poolAddApiKeyFirst,
            OrbitL10n.Settings.poolShareAction,
            OrbitL10n.Settings.poolShareNotAdded,
            OrbitL10n.Settings.poolAddedTo,
        ] {
            assertSays(dialog, "'\(key)'", in: Self.sharedPool)
        }
        assertSays(dialog, "tokenSeparators={[',', ' ']}", in: Self.sharedPool)
        XCTAssertEqual(SharePool.emails("zhang.min@orbitd.io, lin.wei@orbitd.io zhang.min@orbitd.io,"),
                       ["zhang.min@orbitd.io", "lin.wei@orbitd.io"])

        let spec = try web(Self.whoSpec)
        let oneKeyPool = PoolAccessBoards.access(PoolAccessBoards.jiang, people: [], keys: ["orbit-org-1"])
        assertExpects(spec, SharePool.title(oneKeyPool), in: Self.whoSpec)
        assertExpects(spec, SharePool.emailsLabel, in: Self.whoSpec)
        let spoken = SharePool.facts(oneKeyPool, accounts: 2)
        assertExpects(spec, "\(spoken[0].lead) under Account pools in their Settings and in the session picker, and can start sessions on it.",
                      in: Self.whoSpec)
        for fact in spoken.dropFirst() {
            assertExpects(spec, fact.lead + fact.rest, in: Self.whoSpec)
        }
        let risk = SharePool.risk(PoolAccessBoards.access(PoolAccessBoards.jiang, people: [], keys: []), accounts: 2)
        assertExpects(spec, risk.lead + risk.rest, in: Self.whoSpec)
        assertExpects(spec, WhoCanUseIt.ruleTitle, in: Self.whoSpec)
        for press in [SharePool.shareAnyway, SharePool.addKeyFirst] {
            assertExpects(spec, press, in: Self.whoSpec)
        }
        XCTAssertFalse(SharePool.facts(oneKeyPool, accounts: 2, l10n: zh).first!.rest.isEmpty)
    }

    /// "Make <pool> just yours?": who loses it, which keys go with them, what stays — and its press.
    func testMakeItJustMineSaysWhatTheWebDialogSays() throws {
        let zh = OrbitL10n(.zhHans)
        let card = try web(Self.sharedPool)
        for key in [
            OrbitL10n.Settings.poolJustMineTitle,
            OrbitL10n.Settings.poolJustMineConfirm,
            OrbitL10n.Settings.poolJustMineLose,
            OrbitL10n.Settings.poolJustMineLeaves,
            OrbitL10n.Settings.poolJustMineLeavesBecause,
            OrbitL10n.Settings.poolJustMineYourAccounts,
            OrbitL10n.Settings.poolJustMineStay,
        ] {
            assertSays(card, "'\(key)'", in: Self.sharedPool)
        }

        let spec = try web(Self.whoSpec)
        let access = PoolAccessBoards.access(PoolAccessBoards.jiang)
        assertExpects(spec, JustMine.title(access), in: Self.whoSpec)
        assertExpects(spec, JustMine.confirm, in: Self.whoSpec)
        let cost = JustMine.cost(access, accounts: 2)
        XCTAssertEqual(cost, "Zhang Min and Lin Wei lose it at once, and their sessions on it stop. zm-proj leaves with "
            + "Zhang Min, because a key goes with whoever added it. Your ChatGPT accounts and orbit-org-1 stay.")
        assertExpects(spec, cost, in: Self.whoSpec)
        XCTAssertFalse(JustMine.cost(access, accounts: 2, l10n: zh).isEmpty)
    }

    // MARK: - elsewhere

    /// The Providers card's head, by who reads it: whose it is and how many keys, "Just me", or Shared.
    func testTheProvidersCardSaysWhatTheWebCardSays() throws {
        let card = try web(Self.accountPools)
        let zhang = PoolAccessBoards.zhangsPage().pool
        let line = ProvidersOverview.codexPoolLine(zhang)
        XCTAssertEqual(line, "jianghailong’s · 4 accounts and keys you can run on")
        assertSays(card, "'settings.poolWhose'", in: Self.accountPools)
        assertSays(card, "'settings.poolJustMe'", in: Self.accountPools)
        assertSays(card, "'settings.poolChipShared'", in: Self.accountPools)
        assertSays(card, "{!member && (collapsed || pool.members.length !== 1 || poolHeadline(pool, t).kind !== 'next') && <PoolGauge pool={pool} />}",
                   in: Self.accountPools)

        let spec = try web(Self.whoSpec)
        let alone = PoolAccessBoards.ownersPage(people: [], keys: []).pool
        let shared = PoolAccessBoards.ownersPage().pool
        for pool in [alone, shared, zhang] {
            assertExpects(spec, ProvidersOverview.codexPoolLine(pool), in: Self.whoSpec)
        }
        XCTAssertEqual([alone, shared, zhang].map(ProvidersOverview.isShared), [false, true, true])
        XCTAssertNil(ProvidersOverview.codexPoolValue(zhang), "somebody the owner added reads its gauge on its page")
        assertExpects(spec, try XCTUnwrap(ProvidersOverview.codexPoolValue(shared)?.label), in: Self.whoSpec)
    }

    /// The picker greys a pool none of whose credentials can run in the pool's own words, for whoever
    /// reads it: since 2026-10-03 the ChatGPT accounts run the sessions of the people the owner added
    /// too, so there is no member-only sentence left to grey it by.
    func testThePickerGreysAPoolInTheWebsWords() throws {
        let source = try web(Self.choices)
        assertSays(source, "unavailable: pool.unavailable,", in: Self.choices)
        let zhang = SharedPools.asProviderPool(PoolAccessBoards.access(PoolAccessBoards.zhang, keys: []))
        let tile = SessionProviderChoices.providers(for: "codex", sources: ChoiceSources(configured: ProviderPools.asProviders([zhang]), pools: [zhang]))
            .first { $0.slug == "codex-pool" }
        XCTAssertNil(tile?.unavailable, "his accounts can run: the pool takes the pick")
        XCTAssertEqual(tile?.poolSize, 2)
    }
}

private extension SharedPool {
    /// "Who can use it" as its page draws it, with `accounts` ChatGPT accounts of its owner's beside.
    func whoCanUseIt(accounts: Int?) -> WhoCanUseIt { WhoCanUseIt(pool: self, accounts: accounts) }
}

import Foundation
import XCTest
@testable import OrbitKit

/// A pool's page on iOS says what the web's pool page says. `SharedPoolPage`, `AddPoolKey` and the
/// account pool's words in `ProviderPools` carry the web page's words for a pool's keys and people over to
/// the phone — what scheme A added to the page (who can use it, sharing, the locked line) is
/// `PoolAccessCopyParityTests`' — and nothing in either build notices a word changed at one end only — so
/// each one is looked up in the web source it came from. A sentence that names the pool, a key or a person is rendered with the web's own
/// expression in that place (`{pool.label}`, `${key.label}`), so the comparison is of the whole
/// sentence. A missing counterpart is a FAILURE, never an `XCTSkip`.
///
/// Deliberately not compared, because a sheet is not a dialog: "Add a key"'s title and lead, where the
/// web dialog's title carries the pool's name ("Add a key to Team Codex") and its lead says "this pool",
/// and the sheet's bar says "Add a key" and its lead names the pool; and the third thing putting a key
/// in means, whose usage the web says "shows on this page for everyone in the pool" and the sheet says
/// "shows on the pool’s page for everyone in it" — both as effect mock 05 draws them. The words only a
/// phone has to say are not compared either: the swipe's own labels.
final class SharedPoolCopyParityTests: XCTestCase {

    private static let sharedPool = "src/web/src/components/SharedPool.tsx"
    private static let accountPools = "src/web/src/components/AccountPools.tsx"
    private static let poolPage = "src/web/src/pages/ProviderPoolPage.tsx"
    private static let sharedPools = "src/web/src/lib/sharedPools.ts"
    private static let providerPools = "src/web/src/lib/providerPools.ts"
    private static let sessionProviderChoices = "src/web/src/lib/sessionProviderChoices.ts"

    private enum ParityError: Error, CustomStringConvertible {
        case missing(String)
        var description: String {
            switch self {
            case .missing(let file):
                return "\(file) was not found above this test file. A pool's page on iOS is one half of a pair; "
                    + "if the web half moved, move this check with it rather than deleting it."
            }
        }
    }

    /// The web file, with its string concatenations joined and every run of whitespace made one space:
    /// where a long sentence or a JSX text node breaks its line is layout, the words are the contract.
    private func web(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
                    .replacingOccurrences(of: "'\\s*\\+\\s*'", with: "", options: .regularExpression)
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

    /// A pool whose name, people and keys are the web's own expressions for them.
    private func pool(_ label: String) -> SharedPool {
        SharedPool(id: "p", slug: "p", label: label)
    }

    private func key(label: String, fingerprint: String = "sk-…0000", contributor: String = "Wikova",
                     you: Bool = false) -> SharedPoolKey {
        SharedPoolKey(id: "k", label: label, fingerprint: fingerprint, state: .invalid,
                      contributor: PoolKeyContributor(userId: "u", name: contributor, you: you))
    }

    /// What the pool page says of a key it took out, and of a pool that is gone.
    func testThePoolPageSaysWhatTheWebPageSays() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let page = try web(Self.poolPage)
        assertSays(page, "t('settings.poolRemovedKeyToast'", in: Self.poolPage)
        assertSays(page, "t('settings.providersPoolGone')", in: Self.poolPage)
        XCTAssertEqual(SharedPoolPage.removedKey(key(label: "K")), en.t(OrbitL10n.Settings.poolRemovedKeyToast, ["label": "K"]))
        XCTAssertEqual(ProvidersOverview.poolGone, en.t(OrbitL10n.Settings.providersPoolGone))
        XCTAssertFalse(zh.t(OrbitL10n.Settings.poolRemovedKeyToast, ["label": "K"]).isEmpty)
        XCTAssertFalse(zh.t(OrbitL10n.Settings.providersPoolGone).isEmpty)
    }

    /// A key's row: its chips, its status words, why a refused one is out, and what can be done to it.
    func testAKeysRowSaysWhatTheWebRowSays() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let row = try web(Self.accountPools)
        assertSays(row, "{key.contributor.name} · {key.fingerprint}", in: Self.accountPools)
        let pairs: [(String, String)] = [
            (OrbitL10n.Settings.poolYou, SharedPoolPage.you),
            (OrbitL10n.Settings.poolChipNext, SharedPoolPage.nextChip),
            (OrbitL10n.Settings.poolReplaceKey, SharedPoolPage.replaceKey),
            (OrbitL10n.Settings.poolDisable, SharedPoolPage.disableKey),
            (OrbitL10n.Settings.poolEnable, SharedPoolPage.enableKey),
            (OrbitL10n.Settings.poolRemoveKeyNote, SharedPoolPage.removeKeyNote),
            (OrbitL10n.Settings.poolRemove, SharedPoolPage.remove),
            (OrbitL10n.Settings.poolNoKeysYet, SharedPoolPage.noKeys),
            (OrbitL10n.Settings.poolAllOutOfBudget, SharedPoolPage.allOutOfBudgetWords),
            (OrbitL10n.Settings.poolAllAtCap, SharedPoolPage.allAtCapWords),
        ]
        for (key, value) in pairs {
            assertSays(row, "'\(key)'", in: Self.accountPools)
            XCTAssertEqual(en.t(key), value)
            XCTAssertFalse(zh.t(key).isEmpty)
        }
        assertSays(row, "'settings.poolRemoveKeyTitle'", in: Self.accountPools)
        assertSays(row, "'settings.poolKeyRejectedReplace'", in: Self.accountPools)
        assertSays(row, "'settings.poolKeyRejectedAdmins'", in: Self.accountPools)
        let mine = key(label: "K", you: true)
        let theirs = key(label: "K", contributor: "Bo")
        let asMember = pool("P")
        XCTAssertEqual(SharedPoolPage.invalidReason(mine, in: asMember), en.t(OrbitL10n.Settings.poolKeyRejectedReplace))
        XCTAssertEqual(SharedPoolPage.invalidReason(theirs, in: asMember), en.t(OrbitL10n.Settings.poolKeyRejectedAdmins, ["name": "Bo"]))
        XCTAssertFalse(zh.t(OrbitL10n.Settings.poolKeyRejectedAdmins, ["name": "Bo"]).isEmpty)
    }

    /// Each key's status tag, and what the Keys header says when no key is next.
    func testAKeysStatusIsTheWebsTag() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let tags = try web(Self.providerPools)
        let pool = SharedPool(id: "p", slug: "p", label: "P",
                              window: SharedPoolWindow(start: "2026-09-01T00:00:00.000Z", end: "2026-10-01T00:00:00.000Z"))
        func status(_ key: SharedPoolKey) -> String { SharedPoolPage.status(key, in: pool).label }
        let who = PoolKeyContributor(userId: "u", name: "U")
        let available = SharedPoolKey(id: "k", label: "k", fingerprint: "f", contributor: who)
        let running = SharedPoolKey(id: "k", label: "k", fingerprint: "f", contributor: who, running: true)
        let invalid = SharedPoolKey(id: "k", label: "k", fingerprint: "f", state: .invalid, contributor: who)
        let off = SharedPoolKey(id: "k", label: "k", fingerprint: "f", enabled: false, contributor: who)
        for (key, value) in [
            (OrbitL10n.Settings.poolStatusAvailable, status(available)),
            (OrbitL10n.Settings.poolStatusRunningNow, status(running)),
            (OrbitL10n.Settings.poolStatusInvalid, status(invalid)),
            (OrbitL10n.Settings.providersDisabled, status(off)),
        ] {
            assertSays(tags, "'\(key)'", in: Self.providerPools)
            XCTAssertEqual(en.t(key), value)
            XCTAssertFalse(zh.t(key).isEmpty)
        }
        for key in [OrbitL10n.Settings.poolStatusAtCapResets, OrbitL10n.Settings.poolStatusAtCap,
                    OrbitL10n.Settings.poolStatusOutOfBudgetResets, OrbitL10n.Settings.poolNoKeyCanRun,
                    OrbitL10n.Settings.poolNoAccountCanRun] {
            assertSays(tags, "'\(key)'", in: Self.providerPools)
        }

        let outOfBudget = SharedPoolKey(id: "k", label: "k", fingerprint: "f",
                                        spentUntil: "2026-09-30T06:00:00.000Z", contributor: who)
        XCTAssertEqual(status(outOfBudget), "Out of budget · resets Sep 30")
        XCTAssertFalse(SharedPoolPage.status(outOfBudget, in: pool, l10n: zh).label.isEmpty)

        let gauge = try web(Self.accountPools)
        assertSays(gauge, "'settings.poolAllOutOfBudget'", in: Self.accountPools)
        assertSays(gauge, "'settings.poolAllAtCap'", in: Self.accountPools)

        let lib = try web(Self.sharedPools)
        for key in [OrbitL10n.Settings.poolNoKeysShort, OrbitL10n.Settings.poolNotSignedIn, OrbitL10n.Settings.poolNoKeyCanRun] {
            assertSays(lib, "'\(key)'", in: Self.sharedPools)
        }
        assertSays(lib, "{ month: 'short', day: 'numeric', timeZone: 'UTC' }", in: Self.sharedPools)
        assertSays(lib, "`sk-…${key.trim().slice(-4)}`", in: Self.sharedPools)
        let palette = SharedPoolPage.avatarPalette.map { "'\($0.lowercased())'" }.joined(separator: ", ")
        assertSays(lib, "[\(palette)]", in: Self.sharedPools)
    }

    /// A person's row as anybody but the pool's owner reads it, and what its owner does to one.
    func testPeopleSayWhatTheWebCardSays() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let card = try web(Self.sharedPool)
        let person = SharedPoolPerson(userId: "u", name: "N", keys: 2, sessions: 1)
        XCTAssertEqual(SharedPoolPage.personLine(person), "2 keys · 1 session")
        XCTAssertFalse(SharedPoolPage.personLine(person, l10n: zh).isEmpty)
        for (key, value) in [
            (OrbitL10n.Settings.poolChipAdmin, SharedPoolPage.adminChip),
            (OrbitL10n.Settings.poolMakeMember, SharedPoolPage.makeMember),
            (OrbitL10n.Settings.poolMakeAdmin, SharedPoolPage.makeAdmin),
            (OrbitL10n.Settings.poolRemoveFromPool, SharedPoolPage.removeFromPool),
            (OrbitL10n.Settings.poolRemovePersonNote, SharedPoolPage.removePersonNote),
        ] {
            assertSays(card, "'\(key)'", in: Self.sharedPool)
            XCTAssertEqual(en.t(key), value)
            XCTAssertFalse(zh.t(key).isEmpty)
        }
        assertSays(card, "'settings.poolCountKeys'", in: Self.sharedPool)
        assertSays(card, "'settings.poolNoKey'", in: Self.sharedPool)
        assertSays(card, "'settings.poolRemovePersonTitle'", in: Self.sharedPool)
    }

    /// "Add a key", step by step, and "Replace key".
    func testAddingAKeySaysWhatTheWebDialogSays() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let dialog = try web(Self.sharedPool)
        let keys: [String] = [
            OrbitL10n.Settings.poolAddKeyFactEveryoneLead,
            OrbitL10n.Settings.poolAddKeyFactEveryoneRest,
            OrbitL10n.Settings.poolAddKeyFactServerLead,
            OrbitL10n.Settings.poolAddKeyFactServerRest,
            OrbitL10n.Settings.poolAddKeyFactTakeOutLead,
            OrbitL10n.Settings.poolAddKeyFactTakeOutRestWeb,
            OrbitL10n.Settings.poolAddKeyRiskLead,
            OrbitL10n.Settings.poolAddKeyRiskRest,
            OrbitL10n.Settings.poolContinue,
            OrbitL10n.Common.cancel,
            OrbitL10n.Settings.poolAddKeyButton,
            OrbitL10n.Common.close,
            OrbitL10n.Settings.poolAddAnotherKey,
            OrbitL10n.Common.done,
            OrbitL10n.Settings.poolAddKeyFormLead,
            OrbitL10n.Settings.name,
            OrbitL10n.Settings.providersKeyHeader,
            OrbitL10n.Settings.poolKeyFieldHint,
            OrbitL10n.Settings.poolLimitLabel,
            OrbitL10n.Settings.poolLimitSuffix,
            OrbitL10n.Settings.poolNoLimit,
            OrbitL10n.Settings.poolLimitHint,
            OrbitL10n.Settings.poolAddKeyDoneTitle,
            OrbitL10n.Settings.poolAddKeyDoneDetail,
            OrbitL10n.Settings.poolAddKeyDoneRow,
            OrbitL10n.Settings.poolAddKeyDupTitle,
            OrbitL10n.Settings.poolAddKeyDupDetail,
            OrbitL10n.Settings.poolReplaceKeyTitle,
            OrbitL10n.Settings.poolReplaceKey,
            OrbitL10n.Settings.poolReplaceKeyLead,
            OrbitL10n.Settings.poolReplaceKeyDone,
            OrbitL10n.Settings.poolReplaceKeyDup,
        ]
        for key in keys {
            assertSays(dialog, "'\(key)'", in: Self.sharedPool)
        }
        assertSays(dialog, "placeholder=\"\(AddPoolKey.keyPlaceholder)\"", in: Self.sharedPool)
        assertSays(dialog, "prefix=\"\(AddPoolKey.limitPrefix)\"", in: Self.sharedPool)
        XCTAssertEqual(AddPoolKey.replaceDuplicate(AddPoolKey.AddedBy(name: "Chen Yu"), pool: pool("Team Codex")),
                       "This key is already in Team Codex — Chen Yu added it.")
        XCTAssertFalse(AddPoolKey.facts(pool("Team Codex"), l10n: zh).first!.lead.isEmpty)
        XCTAssertEqual(AddPoolKey.continueLabel, en.t(OrbitL10n.Settings.poolContinue))
        XCTAssertFalse(zh.t(OrbitL10n.Settings.poolContinue).isEmpty)
    }

    /// The new-session picker and the composer take a shared pool as web takes it: drawn as an account
    /// pool whose members are its keys (`sharedPoolAsProviderPool`), running Codex rather than Claude,
    /// wearing its keys' count and the key's own words.
    func testThePickerAndTheComposerDrawASharedPoolAsTheWebDoes() throws {
        let lib = try web(Self.sharedPools)
        let window = SharedPoolWindow(start: "2026-09-01T00:00:00.000Z",
                                      end: "2026-10-01T00:00:00.000Z")
        let capped = SharedPoolKey(id: "k", label: "orbit-org-1", fingerprint: "sk-…0000", shareCap: 50,
                                   contributor: PoolKeyContributor(userId: "u", name: "Wikova"),
                                   usage: PoolSpend(costUsd: 50, othersCostUsd: 50))
        let mine = SharedPoolKey(id: "k2", label: "ios-build", fingerprint: "sk-…0000",
                                 contributor: PoolKeyContributor(userId: "me", name: "Me", you: true))
        func pool(_ keys: [SharedPoolKey]) -> SharedPool {
            SharedPool(id: "p", slug: "team-codex", label: "Team Codex", window: window, keys: keys)
        }
        let drawn = SharedPools.asProviderPool(pool([capped]))

        assertSays(lib, "presetSlug: 'openai',", in: Self.sharedPools)
        assertSays(lib, "planUsage: keyWindow(key, pool),", in: Self.sharedPools)
        assertSays(lib, "...(pool.logins ?? []).map((login) => loginMember(pool, login, tr)), ...keyMembers(pool)",
                   in: Self.sharedPools)
        assertSays(lib, "next: login.next && !accountIsPaused(login.pausedUntil),", in: Self.sharedPools)
        assertSays(lib, "resetsAt: state === 'SPENT' ? (key.spentUntil ?? pool.window.end) : null,",
                   in: Self.sharedPools)
        assertSays(lib, "next: key.next && !accountIsPaused(key.pausedUntil),", in: Self.sharedPools)
        assertSays(lib, "resetsAt: !free && stops.length > 0 ? earliest(stops) : null,", in: Self.sharedPools)
        assertSays(lib, "const earliest = (stops: string[]): string => stops.reduce((a, b) => (Date.parse(a) <= Date.parse(b) ? a : b));",
                   in: Self.sharedPools)
        assertSays(lib, "tr('settings.poolStatusSignedOut')", in: Self.sharedPools)
        assertSays(lib, "tr('settings.poolNoKeysShort')", in: Self.sharedPools)
        assertSays(lib, "tr('settings.poolNotSignedIn')", in: Self.sharedPools)
        assertSays(lib, "tr('settings.poolNoKeyCanRun')", in: Self.sharedPools)
        assertSays(lib, "shared: pool,", in: Self.sharedPools)
        XCTAssertEqual(drawn.members[0].presetSlug, "openai")
        XCTAssertEqual(drawn.members[0].state, .spent)
        XCTAssertEqual(drawn.members[0].resetsAt, window.end)
        XCTAssertEqual(drawn.resetsAt, window.end)
        XCTAssertEqual(SharedPools.asProviderPool(pool([])).unavailable, "No keys")
        let refused = SharedPoolKey(id: "k3", label: "orbit-org-3", fingerprint: "sk-…0000", state: .invalid,
                                    contributor: PoolKeyContributor(userId: "u", name: "Wikova"))
        XCTAssertEqual(SharedPools.asProviderPool(pool([refused])).unavailable, "No key can run")
        XCTAssertNil(drawn.unavailable)
        XCTAssertEqual(drawn.shared?.slug, "team-codex", "the whole view rides along, as web's `shared`")

        let providers = ProviderPools.asProviders([drawn])
        let poolsLib = try web(Self.providerPools)
        assertSays(poolsLib, "runtime: poolRunsCodex(pool) ? AgentProvider.CODEX : AgentProvider.CLAUDE,",
                   in: Self.providerPools)
        assertSays(poolsLib, "!!pool.shared || pool.engine === AgentProvider.CODEX;", in: Self.providerPools)
        XCTAssertEqual(AgentDefaults.runtime(for: "team-codex", configured: providers), "codex")
        XCTAssertEqual(providers.first?.presetSlug, "openai")
        XCTAssertEqual(ProviderPools.asProviders([drawn]).first?.runtime, "codex")

        let choices = SessionProviderChoices.providers(for: "codex", sources: ChoiceSources(configured: providers, pools: [drawn]))
        let tile = try XCTUnwrap(choices.first { $0.slug == "team-codex" })
        let choicesSource = try web(Self.sessionProviderChoices)
        assertSays(choicesSource, "const poolEngine = (pool: PoolChoiceSource): AgentProvider =>",
                   in: Self.sessionProviderChoices)
        assertSays(choicesSource,
                   "pool.shared || pool.engine === AgentProvider.CODEX ? AgentProvider.CODEX : AgentProvider.CLAUDE;",
                   in: Self.sessionProviderChoices)
        assertSays(choicesSource, "poolUnit: 'key' as const", in: Self.sessionProviderChoices)
        assertSays(choicesSource, "poolUnit?: 'key';", in: Self.sessionProviderChoices)
        XCTAssertEqual(tile.brandKey, "openai")
        XCTAssertEqual(tile.poolUnit, "key")
        XCTAssertEqual(tile.poolSize, 1)

        let account = PoolAccount(member: drawn.members[0], current: false)
        XCTAssertEqual(ProviderPools.accountHelp(pool: drawn, account: account),
                       "A session on Team Codex starts on orbit-org-1 — the key it picks for you right now")
        let uncapped = SharedPools.asProviderPool(pool([mine]))
        XCTAssertNil(uncapped.members[0].planUsage)
        XCTAssertEqual(drawn.members[0].planUsage?.rows.first?.window.windowDurationMins, 30 * 24 * 60)
    }

    /// An account pool's page, read-only on a phone: its head, its accounts and their status tags.
    func testAnAccountPoolsPageSaysWhatTheWebPageSays() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let page = try web(Self.poolPage)
        assertSays(page, "t('settings.poolAccountPoolSubtitle'", in: Self.poolPage)
        assertSays(page, "t('settings.poolAccountsHeader')", in: Self.poolPage)
        XCTAssertEqual(ProviderPools.pageTitle, en.t(OrbitL10n.Settings.poolAccountPoolTitle))
        XCTAssertEqual(ProviderPools.accountsHeader, en.t(OrbitL10n.Settings.poolAccountsHeader))
        XCTAssertEqual(ProviderPools.accountsFooter, en.t(OrbitL10n.Settings.poolAccountsFooter))

        let tags = try web(Self.providerPools)
        func member(_ state: PoolMemberState) -> PoolMember { PoolMember(id: "m", slug: "m", label: "M", state: state) }
        for (key, state) in [
            (OrbitL10n.Settings.poolStatusRunningNow, PoolMemberState.running),
            (OrbitL10n.Settings.poolStatusKeyRefused, .refused),
            (OrbitL10n.Settings.poolStatusUsageUnreadable, .usageUnknown),
            (OrbitL10n.Settings.poolNoQuotaReported, .noQuota),
        ] {
            assertSays(tags, "'\(key)'", in: Self.providerPools)
            XCTAssertEqual(ProviderPools.memberStatus(member(state)).label, en.t(key))
            XCTAssertFalse(ProviderPools.memberStatus(member(state), l10n: zh).label.isEmpty)
        }
        XCTAssertEqual(ProviderPools.memberStatus(member(.usageUnknown)).label, "Unavailable · usage unreadable")
        assertSays(tags, "'settings.poolStatusSpentResets'", in: Self.providerPools)
        assertSays(tags, "'settings.poolStatusSpent'", in: Self.providerPools)

        let card = try web(Self.accountPools)
        assertSays(card, "'settings.poolNext'", in: Self.accountPools)
        assertSays(card, "'settings.poolAvailableAccounts'", in: Self.accountPools)
        let three = ProviderPool(id: "p", slug: "p", label: "P",
                                 members: [member(.available), member(.spent), member(.disabled)])
        XCTAssertEqual(ProviderPools.availability(three), "1 of 3 accounts available")
        XCTAssertFalse(ProviderPools.availability(three, l10n: zh).isEmpty)
    }
}

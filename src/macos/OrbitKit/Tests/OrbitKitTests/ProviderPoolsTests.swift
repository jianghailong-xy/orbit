import XCTest
@testable import OrbitKit

/// Account pools as this client reads them: the GET /providers/pools payload, and what the picker
/// and the composer make of it. Mirrors web's providerPools.test.ts where the two overlap.
final class ProviderPoolsTests: XCTestCase {
    private let decoder = JSONDecoder()

    /// What `ProvidersService.poolViews` answers, as the public-id interceptor leaves it: base62 ids,
    /// the pool's timestamps (which this client doesn't read), each member's own quota.
    private let payload = """
    [{
      "id": "34JNaNRk0VjYl3PgtCk2mM", "slug": "claude-accounts", "label": "Claude accounts",
      "createdAt": "2026-09-25T01:00:00.000Z", "updatedAt": "2026-09-25T01:00:00.000Z",
      "resetsAt": null,
      "members": [
        {"id": "34JNbOSl1WkZm4QhuDl3nN", "slug": "anthropic", "label": "Work", "presetSlug": "anthropic",
         "enabled": true, "state": "RUNNING", "resetsAt": null, "next": false,
         "planUsage": {"provider": "claude", "fiveHour": {"utilization": 70, "resetsAt": "2026-09-25T11:00:00.000Z"},
                       "sevenDay": {"utilization": 31}, "fetchedAt": "2026-09-25T09:00:00.000Z"}},
        {"id": "34JNcPTm2XlaN5RivEm4oO", "slug": "anthropic-2", "label": "Home", "presetSlug": "anthropic",
         "enabled": true, "state": "AVAILABLE", "resetsAt": null, "next": true,
         "planUsage": {"provider": "claude", "fiveHour": {"utilization": 20}}},
        {"id": "34JNdQUn3YmbO6SjwFn5pP", "slug": "anthropic-3", "label": "Spare", "presetSlug": "anthropic",
         "enabled": true, "state": "SPENT", "resetsAt": "2026-09-25T10:30:00.000Z", "next": false,
         "planUsage": {"provider": "claude", "fiveHour": {"utilization": 100, "resetsAt": "2026-09-25T10:30:00.000Z"}}}
      ]
    }]
    """

    private func pools(_ json: String) throws -> [ProviderPool] {
        try decoder.decode([LossyDecodable<ProviderPool>].self, from: Data(json.utf8)).compactMap(\.value)
    }

    private func member(_ n: Int, _ state: PoolMemberState, next: Bool = false, label: String? = nil,
                        resetsAt: String? = nil, fiveHour: Double? = nil) -> PoolMember {
        PoolMember(id: PublicID.toPublic("0195c0de-0000-7000-8000-\(String(format: "%012d", n))"),
                   slug: "anthropic-\(n)", label: label ?? "Account \(n)", presetSlug: "anthropic",
                   planUsage: fiveHour.map { PlanUsageSnapshot(provider: "claude",
                                                               fiveHour: PlanUsageWindow(utilization: $0)) },
                   state: state, resetsAt: resetsAt, next: next)
    }

    private func pool(_ members: [PoolMember], resetsAt: String? = nil,
                      unavailable: String? = nil) -> ProviderPool {
        ProviderPool(id: PublicID.toPublic("0195c0de-0000-7000-8000-000000000900"),
                     slug: "claude-accounts", label: "Claude accounts", resetsAt: resetsAt,
                     unavailable: unavailable, members: members)
    }

    // MARK: - a Codex pool's models: what its accounts' plans allow

    /// Incident 2026-12-13: a Codex pool whose only ChatGPT account had fallen to the free plan was offered
    /// gpt-6.3-astra. GET /providers/pools says what its accounts' plans allow (`offeredModels`), and the
    /// picker keeps the runner's Codex catalogue to it; with none said, the catalogue stays whole. Mirrors
    /// web's workspaceDefaults.test.ts.
    func testACodexPoolOffersOnlyWhatItsAccountsPlansAllow() throws {
        let catalog = RunnerModelCatalog(claude: nil, codex: [
            RunnerModelInfo(value: "gpt-6.3-astra", label: "GPT-6.3 Astra"),
            RunnerModelInfo(value: "gpt-5.6-sol", label: "GPT-5.6 Sol"),
        ])
        let json = { (offered: String) in
            "[{\"id\": \"34JNaNRk0VjYl3PgtCk2mM\", \"slug\": \"codex-pool\", \"label\": \"Codex pool\", \"engine\": \"codex\", \"logins\": []\(offered)}]"
        }
        let free = ProviderPools.asProviders(try pools(json(", \"offeredModels\": [\"gpt-5.6-sol\"]")))
        XCTAssertEqual(free.first?.offeredModels, ["gpt-5.6-sol"])
        XCTAssertEqual(AgentDefaults.models(engine: "codex", provider: "codex-pool", catalog: catalog, configured: free).map(\.id),
                       ["gpt-5.6-sol"])
        XCTAssertEqual(AgentDefaults.defaultModel(engine: "codex", provider: "codex-pool", catalog: catalog, configured: free,
                                                  runtimeDefaults: ["codex": "gpt-6.3-astra"]), "gpt-5.6-sol")
        let unread = ProviderPools.asProviders(try pools(json("")))
        XCTAssertNil(unread.first?.offeredModels)
        XCTAssertEqual(AgentDefaults.models(engine: "codex", provider: "codex-pool", catalog: catalog, configured: unread).map(\.id),
                       ["gpt-6.3-astra", "gpt-5.6-sol"])
    }

    // MARK: - decoding

    func testDecodesThePoolListTheServerSends() throws {
        let list = try pools(payload)
        XCTAssertEqual(list.count, 1)
        let claude = try XCTUnwrap(list.first)
        XCTAssertEqual(claude.slug, "claude-accounts")
        XCTAssertEqual(claude.label, "Claude accounts")
        XCTAssertNil(claude.resetsAt)
        XCTAssertNil(claude.unavailable)
        XCTAssertEqual(claude.members.map(\.label), ["Work", "Home", "Spare"])
        XCTAssertEqual(claude.members.map(\.state), [.running, .available, .spent])
        XCTAssertEqual(claude.members.map(\.next), [false, true, false])
        XCTAssertEqual(claude.members[2].resetsAt, "2026-09-25T10:30:00.000Z")
        // Each member's own quota, read with its own credential.
        XCTAssertEqual(claude.members[0].planUsage?.rows.first?.percent, 70)
        XCTAssertEqual(claude.members[1].planUsage?.rows.first?.percent, 20)
    }

    /// A state added on the server is one this build can't name — it must not cost the user every
    /// pool they have, and it must not read as a spent account either.
    func testAStateThisBuildDoesNotKnowReadsAsUnknownAndTheListSurvives() throws {
        let json = payload.replacingOccurrences(of: "\"AVAILABLE\"", with: "\"RESTING\"")
        let list = try pools(json)
        XCTAssertEqual(list.first?.members.count, 3)
        XCTAssertEqual(list.first?.members[1].state, .unknown)
        XCTAssertNil(ProviderPools.spentNote(pool([member(1, .unknown)])))
    }

    /// Why nothing in a pool can run, when the server says so — and only a readable reason counts.
    func testThePoolCarriesTheServersReasonWhenNothingInItCanRun() throws {
        let stuck = payload.replacingOccurrences(of: "\"resetsAt\": null,\n  \"members\"",
                                                 with: "\"resetsAt\": null, \"unavailable\": \"No account can run\",\n  \"members\"")
        XCTAssertEqual(try pools(stuck).first?.unavailable, "No account can run")
        for odd in ["null", "\"\"", "{\"code\": \"NONE\"}", "3"] {
            let json = payload.replacingOccurrences(of: "\"resetsAt\": null,\n  \"members\"",
                                                    with: "\"resetsAt\": null, \"unavailable\": \(odd),\n  \"members\"")
            let list = try pools(json)
            XCTAssertEqual(list.map(\.slug), ["claude-accounts"], odd)
            XCTAssertNil(list.first?.unavailable, odd)
        }
    }

    func testFieldsThisBuildDoesNotKnowAreIgnored() throws {
        let json = payload
            .replacingOccurrences(of: "\"next\": true,", with: "\"next\": true, \"weight\": 3, \"tier\": {\"name\": \"max\"},")
            .replacingOccurrences(of: "\"resetsAt\": null,\n  \"members\"", with: "\"resetsAt\": null, \"strategy\": \"LEAST_USED\",\n  \"members\"")
        XCTAssertEqual(try pools(json).first?.members.map(\.label), ["Work", "Home", "Spare"])
    }

    /// A quota snapshot in a shape this build can't read is no quota — not a lost member.
    func testAnUnreadableQuotaIsNoQuotaAndKeepsTheMember() throws {
        let json = payload.replacingOccurrences(
            of: "\"planUsage\": {\"provider\": \"claude\", \"fiveHour\": {\"utilization\": 20}}",
            with: "\"planUsage\": {\"fiveHour\": {\"utilization\": \"twenty\"}}")
        let home = try XCTUnwrap(try pools(json).first?.members[1])
        XCTAssertEqual(home.label, "Home")
        XCTAssertNil(home.planUsage)
    }

    /// A member missing what identifies it is left out; its pool and the other members are not.
    func testAMemberThisBuildCannotReadIsLeftOutAndTheRestStay() throws {
        let json = payload.replacingOccurrences(of: "\"id\": \"34JNcPTm2XlaN5RivEm4oO\", ", with: "")
        XCTAssertEqual(try pools(json).first?.members.map(\.label), ["Work", "Spare"])
    }

    func testAPoolThisBuildCannotReadIsLeftOutAndTheOthersStay() throws {
        let broken = #"{"slug": "no-id", "label": "Broken", "members": []}"#
        let list = try pools("[\(broken), \(payload.dropFirst().dropLast())]")
        XCTAssertEqual(list.map(\.slug), ["claude-accounts"])
    }

    func testOptionalFieldsFallBackWhenAnOlderOrNewerServerOmitsThem() throws {
        let json = #"[{"id": "p1", "slug": "pool-a", "members": [{"id": "m1", "slug": "key-a"}]}]"#
        let only = try XCTUnwrap(try pools(json).first)
        XCTAssertEqual(only.label, "pool-a")
        XCTAssertNil(only.resetsAt)
        XCTAssertNil(only.unavailable)
        let m = try XCTUnwrap(only.members.first)
        XCTAssertEqual(m.label, "key-a")
        XCTAssertEqual(m.state, .unknown)
        XCTAssertTrue(m.enabled)
        XCTAssertFalse(m.next)
        XCTAssertNil(m.planUsage)
    }

    /// Session detail carries the member its last claim chose; the list and an older server don't.
    func testTheSessionDetailCarriesTheRecordedMember() throws {
        let detail = #"{"id": "s1", "status": "RUNNING", "provider": "claude-accounts", "poolMemberProviderId": "34JNbOSl1WkZm4QhuDl3nN"}"#
        XCTAssertEqual(try decoder.decode(Session.self, from: Data(detail.utf8)).poolMemberProviderId,
                       "34JNbOSl1WkZm4QhuDl3nN")
        let listRow = #"{"id": "s1", "status": "RUNNING", "provider": "claude-accounts"}"#
        XCTAssertNil(try decoder.decode(Session.self, from: Data(listRow.utf8)).poolMemberProviderId)
    }

    // MARK: - the account a session is on

    private lazy var work = member(1, .running, label: "Work", fiveHour: 70)
    private lazy var home = member(2, .available, next: true, label: "Home", fiveHour: 20)
    private lazy var claude = pool([work, home])

    func testASessionIsOnTheMemberItsLastClaimRecordedNotThePoolAndNotItsNextPick() {
        let account = ProviderPools.sessionAccount(in: claude, memberID: work.id)
        XCTAssertEqual(account, PoolAccount(member: work, current: true))
        XCTAssertNotEqual(account?.member.label, claude.label)
        // Its own quota, not the pool's next pick's.
        XCTAssertEqual(account?.member.planUsage?.rows.first?.percent, 70)
    }

    /// The detail spells ids base62 and a push or an older payload may spell them as UUIDs: the same
    /// member either way.
    func testTheRecordedMemberMatchesWhicheverSpellingItArrivesIn() throws {
        let uuid = try XCTUnwrap(PublicID.toUUID(work.id))
        XCTAssertEqual(ProviderPools.sessionAccount(in: claude, memberID: uuid)?.member, work)
        let upper = uuid.uppercased()
        XCTAssertEqual(ProviderPools.sessionAccount(in: claude, memberID: upper)?.member, work)
        let spelledAsUUID = pool([member(1, .running, label: "Work"), home].map { m in
            PoolMember(id: PublicID.toUUID(m.id) ?? m.id, slug: m.slug, label: m.label, state: m.state, next: m.next)
        })
        XCTAssertEqual(ProviderPools.sessionAccount(in: spelledAsUUID, memberID: work.id)?.member.label, "Work")
    }

    func testBeforeAnyClaimItIsTheMemberTheNextClaimPicks() {
        XCTAssertEqual(ProviderPools.sessionAccount(in: claude, memberID: nil),
                       PoolAccount(member: home, current: false))
        XCTAssertEqual(ProviderPools.sessionAccount(in: claude, memberID: ""),
                       PoolAccount(member: home, current: false))
    }

    func testItIsNobodyOnceTheRecordedMemberHasLeftThePool() {
        let gone = PublicID.toPublic("0195c0de-0000-7000-8000-000000000077")
        XCTAssertNil(ProviderPools.sessionAccount(in: claude, memberID: gone))
    }

    func testItIsNobodyBeforeAClaimWhenNoMemberCanRun() {
        XCTAssertNil(ProviderPools.sessionAccount(in: pool([member(1, .refused), member(2, .spent)]),
                                                  memberID: nil))
    }

    func testTheAccountSaysWhoseItIsInWebsWords() {
        XCTAssertEqual(ProviderPools.accountHelp(pool: claude, account: PoolAccount(member: work, current: true)),
                       "Claude accounts is running this session on Work")
        XCTAssertEqual(ProviderPools.accountHelp(pool: claude, account: PoolAccount(member: home, current: false)),
                       "A session on Claude accounts starts on Home — the account whose quota resets soonest")
    }

    // MARK: - when the picker greys a pool out, and when it only says it is spent

    private let utc = TimeZone(identifier: "UTC")!
    private let now = RelativeTime.parse("2026-09-25T09:00:00.000Z")!

    /// Greyed on the server's word alone: only it knows which accounts its admission still takes, and
    /// every door that takes a provider refuses such a pool.
    func testAPoolIsGreyedOnlyWithTheServersReason() {
        XCTAssertEqual(ProviderPools.unavailableReason(pool([member(1, .noQuota)], unavailable: "No account can run")),
                       "No account can run")
        XCTAssertEqual(ProviderPools.unavailableReason(pool([], unavailable: "No accounts")), "No accounts")
        // Not without it, whatever its accounts read as — spent ones included.
        for states: [PoolMemberState] in [[.spent, .spent], [.spent, .available], [.refused, .disabled], [.unknown], []] {
            let members = states.enumerated().map { member($0.offset + 1, $0.element) }
            XCTAssertNil(ProviderPools.unavailableReason(pool(members, resetsAt: "2026-09-25T10:30:00.000Z")),
                         "\(states)")
        }
    }

    /// Every account that can run is spent: not greyed — the server takes the pool, and a session on
    /// it waits — but it says when the FIRST of them frees up, the reset the server put on the pool.
    func testAFullySpentPoolSaysWhenTheFirstAccountFreesUp() {
        let spent = pool([member(1, .spent, resetsAt: "2026-09-25T13:00:00.000Z"),
                          member(2, .spent, resetsAt: "2026-09-25T10:30:00.000Z")],
                         resetsAt: "2026-09-25T10:30:00.000Z")
        XCTAssertNil(ProviderPools.unavailableReason(spent))
        XCTAssertEqual(ProviderPools.spentNote(spent, now: now, timeZone: utc), "All spent · resets 10:30 AM")
    }

    func testAResetMoreThanADayOutNamesItsDay() {
        let weekly = pool([member(1, .spent)], resetsAt: "2026-09-28T14:05:00.000Z")
        XCTAssertEqual(ProviderPools.spentNote(weekly, now: now, timeZone: utc), "All spent · resets Mon, Sep 28 at 2:05 PM")
    }

    func testAFullySpentPoolWithNoResetSaysOnlyThatItIsSpent() {
        XCTAssertEqual(ProviderPools.spentNote(pool([member(1, .spent), member(2, .refused)]), now: now), "All spent")
    }

    /// An account the pool no longer admits reads as reporting no quota, yet no claim picks it: beside
    /// a spent one there is no account for the next session, and the pool is spent, not idle.
    func testAPoolWhoseOtherAccountItNoLongerAdmitsIsStillSpent() {
        let spent = pool([member(1, .noQuota), member(2, .spent)], resetsAt: "2026-09-25T10:30:00.000Z")
        XCTAssertEqual(ProviderPools.spentNote(spent, now: now, timeZone: utc), "All spent · resets 10:30 AM")
    }

    func testAPoolWithAnAccountForTheNextSessionSaysNothingOfBeingSpent() {
        XCTAssertNil(ProviderPools.spentNote(pool([member(1, .spent), member(2, .available, next: true)]), now: now))
    }

    /// No reset brings back a pool the server says cannot run, not even the spent window of an account
    /// it no longer admits: its reason speaks instead.
    func testAPoolThatCannotRunSaysNothingOfAReset() {
        let stuck = pool([member(1, .spent)], resetsAt: "2026-09-25T10:30:00.000Z", unavailable: "No account can run")
        XCTAssertNil(ProviderPools.spentNote(stuck, now: now))
    }

    func testAResetTimeIsItsClockTodayAndGetsItsDateOnAnyOtherDay() {
        XCTAssertEqual(ProviderPools.formatResetTime("2026-09-25T10:30:00.000Z", now: now, timeZone: utc), "10:30 AM")
        // Tomorrow morning is under a day out: its bare time would read as this morning's, already past.
        XCTAssertEqual(ProviderPools.formatResetTime("2026-09-26T08:59:00Z", now: now, timeZone: utc), "Sat, Sep 26 at 8:59 AM")
        XCTAssertEqual(ProviderPools.formatResetTime("2026-09-26T09:00:00.000Z", now: now, timeZone: utc), "Sat, Sep 26 at 9:00 AM")
        XCTAssertNil(ProviderPools.formatResetTime("soon", now: now, timeZone: utc))
    }

    // MARK: - the pool's page (Settings → Providers → an account pool)

    /// Each member's status, in the words and colours of the web page's tags (`memberStatus`).
    func testEachMembersStatusIsTheWebsWordsAndColour() {
        func status(_ m: PoolMember) -> PoolStatus { ProviderPools.memberStatus(m, now: now, timeZone: utc) }
        XCTAssertEqual(status(member(1, .running)), PoolStatus(label: "Running now", tone: .brand))
        XCTAssertEqual(status(member(2, .available)), PoolStatus(label: "Available", tone: .success))
        XCTAssertEqual(status(member(3, .spent, resetsAt: "2026-09-25T10:30:00.000Z")),
                       PoolStatus(label: "Spent · resets 10:30 AM", tone: .warning))
        XCTAssertEqual(status(member(4, .spent)), PoolStatus(label: "Spent", tone: .warning))
        XCTAssertEqual(status(member(5, .refused)), PoolStatus(label: "Unavailable · key refused", tone: .danger))
        // A quota the endpoint would not report is not a refused key — other words, other colour — and
        // the account still runs, which is why it is not the danger tone.
        XCTAssertEqual(status(member(9, .usageUnknown)),
                       PoolStatus(label: "Unavailable · usage unreadable", tone: .neutral))
        XCTAssertEqual(status(member(6, .disabled)), PoolStatus(label: "Disabled", tone: .neutral))
        XCTAssertEqual(status(member(7, .noQuota)), PoolStatus(label: "No quota reported", tone: .neutral))
        XCTAssertEqual(status(member(8, .unknown)), PoolStatus(label: "No quota reported", tone: .neutral))
    }

    /// A ChatGPT account's two windows as Codex reports them: the 5-hour one, then the weekly one.
    private func codex(_ fiveHourUsed: Double, _ weeklyUsed: Double) -> PlanUsageSnapshot {
        PlanUsageSnapshot(provider: "codex",
                          primary: PlanUsageWindow(utilization: fiveHourUsed, resetsAt: "2026-09-25T11:00:00.000Z",
                                                   windowDurationMins: 300),
                          secondary: PlanUsageWindow(utilization: weeklyUsed, resetsAt: "2026-09-28T09:00:00.000Z",
                                                     windowDurationMins: 7 * 24 * 60))
    }

    private func gauged(_ state: PoolMemberState, _ usage: PlanUsageSnapshot, next: Bool = false) -> PoolMember {
        PoolMember(id: "m", slug: "m", label: "jianghailong.rd@gmail.com", planUsage: usage, state: state, next: next)
    }

    /// A row's gauge is the window closest to its limit: a weekly limit at 97% stops the account before a
    /// 5-hour window at 6% does, which says nothing of it. The pool's head reads that same window for the
    /// account the next session starts on, by its short name, in the warning tone at 90% or more.
    func testAMembersGaugeIsItsTightestWindow() throws {
        let lin = gauged(.available, codex(6, 97), next: true)
        let quota = try XCTUnwrap(ProviderPools.memberQuota(lin, now: now))
        XCTAssertEqual(quota.label, "Weekly limit")
        XCTAssertEqual(quota.percent, 97)
        XCTAssertTrue(quota.nearLimit)
        XCTAssertEqual(ProviderPools.quotaReading(quota), "Weekly 97%")
        XCTAssertEqual(ProviderPools.headGauge(pool([lin]), now: now), PoolStatus(label: "Weekly 97%", tone: .warning))
        // A Claude account the same: its weekly window, all models.
        let busy = PoolMember(id: "c", slug: "c", label: "C",
                              planUsage: PlanUsageSnapshot(provider: "claude", fiveHour: PlanUsageWindow(utilization: 40),
                                                           sevenDay: PlanUsageWindow(utilization: 95)),
                              state: .available)
        XCTAssertEqual(ProviderPools.memberQuota(busy, now: now).map { [$0.key, "\($0.percent)"] }, ["sevenDay", "95"])
        XCTAssertEqual(ProviderPools.memberQuota(busy, now: now).map { ProviderPools.quotaReading($0) }, "Weekly 95%")
    }

    /// The 5-hour window when that one is the tighter, and when the two are level: a tie goes to the first.
    func testAMembersGaugeIsTheFiveHourWindowWhenItIsTheTighterOrTheTwoAreLevel() {
        let busy = gauged(.available, codex(64, 41), next: true)
        XCTAssertEqual(ProviderPools.memberQuota(busy, now: now).map { [$0.label, "\($0.percent)"] }, ["5h limit", "64"])
        XCTAssertEqual(ProviderPools.headGauge(pool([busy]), now: now), PoolStatus(label: "5h 64%", tone: .neutral))
        XCTAssertEqual(ProviderPools.memberQuota(gauged(.running, codex(50, 50)), now: now)?.label, "5h limit")
        XCTAssertEqual(ProviderPools.memberQuota(member(1, .available, fiveHour: 40), now: now).map { [$0.label, "\($0.percent)"] },
                       ["5-hour limit", "40"])
    }

    /// A spent account's gauge is still the window that stopped it — not a fuller one beside it — and a
    /// pool with nothing else to run on says when it frees up rather than a window's reading.
    func testASpentMembersGaugeIsTheWindowThatStoppedIt() {
        let weekly = PoolMember(id: "m", slug: "m", label: "M",
                                planUsage: PlanUsageSnapshot(provider: "claude", fiveHour: PlanUsageWindow(utilization: 30),
                                                             sevenDay: PlanUsageWindow(utilization: 100)),
                                state: .spent)
        XCTAssertEqual(ProviderPools.memberQuota(weekly, now: now)?.label, "Weekly · all models")
        let spent = gauged(.spent, codex(100, 97))
        XCTAssertEqual(ProviderPools.memberQuota(spent, now: now).map { [$0.label, "\($0.percent)"] }, ["5h limit", "100"])
        let out = pool([spent], resetsAt: "2026-09-25T11:00:00.000Z")
        XCTAssertNil(ProviderPools.headGauge(out, now: now))
        XCTAssertEqual(ProviderPools.headline(out, now: now, timeZone: utc), "All spent · resets 11:00 AM")
    }

    /// A window whose reset passed since the last reading is the fresh one it now is: the gauge moves to
    /// the window that is still running rather than naming a limit that is over.
    func testAMembersGaugePassesOverAWindowPastItsReset() throws {
        let later = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-09-25T11:05:00Z"))
        let busy = gauged(.available, codex(96, 41), next: true)
        XCTAssertEqual(ProviderPools.headGauge(pool([busy]), now: now)?.label, "5h 96%")
        XCTAssertEqual(ProviderPools.headGauge(pool([busy]), now: later), PoolStatus(label: "Weekly 41%", tone: .neutral))
        let login = CodexLogin(email: "a", fingerprint: "…016a", usage: codex(96, 41))
        XCTAssertEqual(CodexLoginPool.windows(login, now: later).map(\.percent), [0, 41])
        XCTAssertNil(CodexLoginPool.windows(login, now: later).first?.window.resetsAt)
    }

    /// An account that reports no quota has no gauge, and the head says as much beside its name.
    func testAMemberThatReportsNoQuotaHasNoGauge() {
        XCTAssertNil(ProviderPools.memberQuota(member(2, .noQuota)))
        XCTAssertEqual(ProviderPools.headGauge(pool([member(3, .noQuota, next: true)])),
                       PoolStatus(label: "No quota reported", tone: .neutral))
    }

    /// The page's head and its Accounts header: how many can run, and the one the next session starts on.
    func testThePageSaysHowManyCanRunAndWhichIsNext() {
        let three = pool([member(1, .running), member(2, .available, next: true, label: "Home"), member(3, .spent)])
        XCTAssertEqual(ProviderPools.availability(three), "2 of 3 accounts available")
        XCTAssertEqual(ProviderPools.headline(three, now: now, timeZone: utc), "Next: Home")
        let spent = pool([member(1, .spent)], resetsAt: "2026-09-25T10:30:00.000Z")
        XCTAssertEqual(ProviderPools.availability(spent), "0 of 1 account available")
        XCTAssertEqual(ProviderPools.headline(spent, now: now, timeZone: utc), "All spent · resets 10:30 AM")
        XCTAssertEqual(ProviderPools.headline(pool([member(1, .refused)], unavailable: "No account can run"), now: now),
                       "No account can run")
        XCTAssertEqual(ProviderPools.headline(pool([]), now: now), "No account can run")

        // The live regression: a pool of nothing but setup tokens runs on one of them — it is not headed
        // with "No account can run", and the account counts towards the ones a session could start on.
        let setup = pool([member(1, .usageUnknown), member(2, .usageUnknown, next: true, label: "Laptop")])
        XCTAssertEqual(ProviderPools.availability(setup), "2 of 2 accounts available")
        XCTAssertEqual(ProviderPools.headline(setup, now: now, timeZone: utc), "Next: Laptop")
        XCTAssertNil(ProviderPools.unavailableReason(setup))
    }

    // MARK: - a pool as a provider the composer can run

    private let catalog = RunnerModelCatalog(claude: [RunnerModelInfo(value: "claude-opus-5", label: "Opus 5"),
                                                      RunnerModelInfo(value: "claude-sonnet-5", label: "Sonnet 5")])

    func testAPoolRunsOnClaudeWithTheClaudeCLIsOwnModels() {
        let providers = ProviderPools.asProviders([claude])
        XCTAssertEqual(AgentDefaults.runtime(for: "claude-accounts", configured: providers), "claude")
        XCTAssertEqual(ProviderEngines.engines(ofProvider: "claude-accounts", configured: providers), ["claude"])
        XCTAssertEqual(AgentDefaults.models(engine: "claude", provider: "claude-accounts", catalog: catalog,
                                            configured: providers).map(\.id),
                       ["claude-opus-5", "claude-sonnet-5"])
        XCTAssertEqual(AgentDefaults.defaultModel(engine: "claude", provider: "claude-accounts", catalog: catalog,
                                                  configured: providers),
                       "claude-opus-5")
        XCTAssertEqual(AgentDefaults.providerName("claude-accounts", configured: providers), "Claude accounts")
    }

    /// A pool has no quota of its own — each member has one — so nothing may read one off it.
    func testAPoolCarriesNoQuotaOfItsOwn() {
        let providers = ProviderPools.asProviders([claude])
        XCTAssertNil(providers.first?.planUsage)
        XCTAssertNil(AgentDefaults.planUsage(engine: "claude", provider: "claude-accounts",
                                             runner: PlanUsage(claude: PlanUsageSnapshot(fiveHour: PlanUsageWindow(utilization: 55))),
                                             configured: providers))
    }
}

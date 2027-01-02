import XCTest
@testable import OrbitKit

/// Mirrors web's engineSwitch.test.ts: the engines a stopped session can continue on, what the
/// confirmation says, what the press posts and the line the conversation keeps.
final class EngineSwitchTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_798_900_000)
    private var later: String { RelativeTime.isoString(from: now.addingTimeInterval(3600)) }
    private let catalog = RunnerModelCatalog(
        claude: [RunnerModelInfo(value: "claude-opus-5", label: "Claude Opus 5")],
        codex: [RunnerModelInfo(value: "gpt-5.6-sol", label: "GPT-5.6 Sol")])

    private func engines(codexAuth: String = "yes", accounts: [RunnerEngineAccount]? = nil) -> [RunnerEngineHealth] {
        [RunnerEngineHealth(engine: "claude", installed: true, auth: "yes"),
         RunnerEngineHealth(engine: "codex", installed: true, auth: codexAuth, accounts: accounts),
         RunnerEngineHealth(engine: "kimi", installed: false)]
    }

    private func codex(_ used: Double) -> PlanUsageSnapshot {
        PlanUsageSnapshot(provider: "codex",
                          primary: PlanUsageWindow(utilization: used, resetsAt: later, windowDurationMins: 300))
    }

    private func targets(_ usage: PlanUsageSnapshot?, engines: [RunnerEngineHealth]? = nil,
                         configured: [ConfiguredProvider] = [], automatic: Bool = false) throws -> [EngineSwitchTarget] {
        let planUsage = try usage.map {
            try JSONDecoder().decode(PlanUsage.self, from: JSONEncoder().encode(["codex": $0]))
        }
        return EngineSwitch.targets(
            current: "claude",
            sources: ChoiceSources(configured: configured, catalog: catalog, engines: engines ?? self.engines(),
                                   planUsage: planUsage, now: now),
            automaticOn: { _ in automatic })
    }

    func testListsAnotherSignedInEngineWithWhatIsLeft() throws {
        let listed = try targets(codex(29))
        XCTAssertEqual(listed, [EngineSwitchTarget(engine: "codex", provider: "codex", model: "gpt-5.6-sol",
                                                   modelLabel: "GPT-5.6 Sol", vendor: "OpenAI", percentLeft: 71)])
        XCTAssertEqual(EngineSwitch.title(listed[0]), "Codex · GPT-5.6 Sol")
        XCTAssertEqual(EngineSwitch.value(listed[0], now: now), "71% left")
    }

    func testKeepsASpentSignInOnTheListWithItsReset() throws {
        let spent = try XCTUnwrap(targets(codex(100)).first)
        XCTAssertTrue(spent.spent)
        XCTAssertEqual(spent.resetsAt, later)
        XCTAssertEqual(EngineSwitch.value(spent, now: now)?.hasPrefix("Resets "), true)
    }

    func testLeavesOutAnEngineSignedOutOrNeverReported() throws {
        XCTAssertEqual(try targets(nil, engines: engines(codexAuth: "no")), [])
        XCTAssertEqual(try targets(nil, engines: [RunnerEngineHealth(engine: "claude", installed: true, auth: "yes")]), [])
    }

    func testMovesToAKeyOfTheSameEngineWhenTheSignInIsSpent() throws {
        let key = ConfiguredProvider(slug: "work-openai", label: "Work OpenAI", runtime: "codex",
                                     models: [ConfiguredProviderModel(value: "gpt-x", label: "GPT X")],
                                     defaultModel: "gpt-x", presetSlug: nil, engines: ["codex"])
        let target = try XCTUnwrap(targets(codex(100), configured: [key]).first)
        XCTAssertEqual(target.provider, "work-openai")
        XCTAssertEqual(target.vendor, "Work OpenAI")
        XCTAssertFalse(target.spent)
    }

    func testNeverListsOrbitsOwnModels() throws {
        let orbit = ConfiguredProvider(slug: OrbitModels.provider, label: "Orbit", runtime: "opencode",
                                       models: [ConfiguredProviderModel(value: "deepseek-flash", label: "DeepSeek V4.1 Flash")],
                                       defaultModel: "deepseek-flash", engines: ["opencode"])
        let health = engines(codexAuth: "no") + [RunnerEngineHealth(engine: "opencode", installed: true, auth: "unknown")]
        let choices = SessionProviderChoices.providers(for: "opencode", sources: ChoiceSources(configured: [orbit], engines: health))
        XCTAssertTrue(choices.contains { $0.slug == OrbitModels.provider }, "a new session may pick them")
        XCTAssertEqual(try targets(nil, engines: health, configured: [orbit]).map(\.provider), ["opencode"])
        // Nor where they are the only thing an engine could run on.
        let alone = ConfiguredProvider(slug: OrbitModels.provider, label: "Orbit", runtime: "codex",
                                       models: orbit.models, defaultModel: "deepseek-flash", engines: ["codex"])
        XCTAssertEqual(try targets(nil, engines: engines(codexAuth: "no"), configured: [alone]), [])
    }

    func testNamesTheAccountWithQuotaLeftUnlessOrbitPicksIt() throws {
        var usage = codex(100)
        usage.accounts = ["second": codex(20)]
        let accounts = [RunnerEngineAccount(id: "default", auth: "yes"), RunnerEngineAccount(id: "second", auth: "yes")]
        let named = try XCTUnwrap(targets(usage, engines: engines(accounts: accounts)).first)
        XCTAssertEqual(named.account, "second")
        XCTAssertEqual(named.percentLeft, 80)
        let automatic = try XCTUnwrap(targets(usage, engines: engines(accounts: accounts), automatic: true).first)
        XCTAssertNil(automatic.account)
        XCTAssertEqual(automatic.percentLeft, 80)
    }

    func testIsOfferedOnlyWhereTheEngineCannotAnswerAndTheServerAllowsIt() {
        XCTAssertTrue(EngineSwitch.offered(canSwitch: true, failure: "PROVIDER_LIMIT"))
        XCTAssertTrue(EngineSwitch.offered(canSwitch: true, failure: "PROVIDER_UNAVAILABLE"))
        XCTAssertFalse(EngineSwitch.offered(canSwitch: true, failure: "AUTH"))
        XCTAssertFalse(EngineSwitch.offered(canSwitch: false, failure: "PROVIDER_LIMIT"))
        XCTAssertFalse(EngineSwitch.offered(canSwitch: nil, failure: "PROVIDER_LIMIT"))
    }

    func testIsNotOfferedWhereOrbitsOwnModelsStoppedTheSession() {
        // The last two come with paying, and have no card in this app.
        for code in OrbitModelsStop.allCases.map(\.rawValue) + ["ORBIT_MODELS_BALANCE_EMPTY", "ORBIT_MODELS_MONTHLY_LIMIT"] {
            XCTAssertFalse(EngineSwitch.offered(canSwitch: true, failure: "PROVIDER_LIMIT", code: code), code)
        }
        XCTAssertTrue(EngineSwitch.offered(canSwitch: true, failure: "PROVIDER_LIMIT", code: "USAGE_LIMIT"))
    }

    func testTheConfirmationNamesTheModeAndEffortOnlyWhereTheyChange() throws {
        let target = try XCTUnwrap(targets(codex(29)).first)
        XCTAssertEqual(EngineSwitch.message(target, mode: nil, effort: nil).components(separatedBy: "\n\n"), [
            "Codex starts a new conversation from Orbit's record of this one. Long history is summarized.",
            "Your files, branch and uncommitted changes stay as they are.",
            "This session's history will be sent to OpenAI.",
        ])
        XCTAssertEqual(EngineSwitch.message(target, mode: .acceptEdits, effort: .high).components(separatedBy: "\n\n").suffix(2),
                       ["Permission mode changes to Accept Edits.", "Effort changes to High."])
    }

    func testBothDoorsSayTheSwitch() throws {
        func object(_ body: some Encodable) throws -> [String: Any] {
            try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(body)) as? [String: Any])
        }
        for body in [try object(RetryResendRequest(provider: "codex", engine: "codex", switchEngine: true)),
                     try object(ResumeRequest(clientTurnId: "c", content: "x", provider: "codex",
                                              engine: "codex", switchEngine: true))] {
            XCTAssertEqual(body["engine"] as? String, "codex")
            XCTAssertEqual(body["switchEngine"] as? Bool, true)
        }
        XCTAssertNil(try object(ResumeRequest(clientTurnId: "c", content: "x"))["switchEngine"])
        let detail = try JSONDecoder().decode(SessionDetail.self, from: Data(#"{"id":"s","canSwitchEngine":true}"#.utf8))
        XCTAssertEqual(detail.canSwitchEngine, true)
    }

    private func event(_ seq: Int, _ payload: [String: String]) -> RunEvent {
        RunEvent(seq: seq, type: .system, payload: .object(payload.mapValues { .string($0) }))
    }

    func testTheConversationKeepsALineWhereTheEngineChanged() {
        var reducer = TranscriptReducer()
        reducer.apply(event(1, ["noticeKind": "engine-switched", "notice": "raw", "fromEngine": "claude",
                                "toEngine": "codex", "model": "gpt-5.6-sol"]))
        reducer.apply(event(2, ["noticeKind": "engine-switched", "notice": "raw", "fromEngine": "claude",
                                "toEngine": "codex"]))
        // An engine this app doesn't know: the event's own sentence.
        reducer.apply(event(3, ["noticeKind": "engine-switched", "notice": "raw", "fromEngine": "claude",
                                "toEngine": "later-engine"]))
        let lines = reducer.state.items.compactMap { item -> String? in
            if case .engineSwitch(let line) = item { return line.text() }
            return nil
        }
        XCTAssertEqual(lines, ["Continued on Codex (gpt-5.6-sol). It ran on Claude Code before.",
                               "Continued on Codex. It ran on Claude Code before."])
        guard case .notice(_, "raw", _, _)? = reducer.state.items.last else { return XCTFail("expected the plain notice") }
    }
}

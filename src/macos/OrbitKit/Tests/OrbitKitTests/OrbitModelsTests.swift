import XCTest
@testable import OrbitKit

/// Orbit's own models (docs/orbit-models-design.md §3): the offer as the server answers it, where they stand among the
/// providers, and the card each stop reason draws.
final class OrbitModelsTests: XCTestCase {
    private func answer(_ orbitModels: String) throws -> FreeModelTrialAnswer {
        try JSONDecoder().decode(FreeModelTrialAnswer.self, from: Data("""
        {"eligible":false,"reason":"CLOUD_OFF","consented":false,"models":[],"defaultModel":"opencode/x"\(orbitModels)}
        """.utf8))
    }
    private func offer(eligible: Bool, reason: String, accepted: Bool = false) -> String {
        """
        ,"orbitModels":{"eligible":\(eligible),"reason":\(reason),"accepted":\(accepted),"provider":"orbit-models",
        "models":[{"value":"deepseek-flash","label":"DeepSeek V4.1 Flash","contextWindow":1000000}],"defaultModel":"deepseek-flash"}
        """
    }

    func testTheOfferIsForAPersonWithNoModelOfTheirOwn() throws {
        let start = try XCTUnwrap(try answer(offer(eligible: true, reason: "null")).orbitModels?.start)
        XCTAssertEqual(start.model.label, "DeepSeek V4.1 Flash")
        XCTAssertFalse(start.accepted)
        XCTAssertEqual(start.pick, EnginePick(engine: "opencode", provider: "orbit-models"))
        XCTAssertEqual(try answer(offer(eligible: true, reason: "null", accepted: true)).orbitModels?.start?.accepted, true)
        for reason in ["HAS_MODEL", "TEAM_ACCOUNT", "A_NEWER_REASON"] {
            XCTAssertNil(try answer(offer(eligible: false, reason: "\"\(reason)\"")).orbitModels?.start, reason)
        }
        XCTAssertNil(try answer("").orbitModels, "a server with them off says nothing of them")
    }

    func testTheModelIsNamedOrbitFirst() {
        XCTAssertEqual(OrbitModels.label("deepseek-flash", fallback: "deepseek-flash"), "Orbit · DeepSeek V4.1 Flash")
        XCTAssertEqual(OrbitModels.label("newer", fallback: "Newer"), "Orbit · Newer")
    }

    func testOrbitsModelsAreAGroupOfTheirOwnAndNothingFallsBackOntoThem() throws {
        let row = try XCTUnwrap(try answer(offer(eligible: true, reason: "null")).orbitModels?.start?.row)
        let key = ConfiguredProvider(slug: "mine", label: "Mine", runtime: "claude",
                                     models: [ConfiguredProviderModel(value: "m", label: "M")], defaultModel: "m",
                                     engines: ["opencode"])
        let health = try JSONDecoder().decode([RunnerEngineHealth].self, from: Data(#"""
        [{"engine":"claude","installed":true,"auth":"no"},{"engine":"opencode","installed":true,"auth":"unknown"}]
        """#.utf8))
        let sources = ChoiceSources(configured: [row, key], engines: health)
        let choices = SessionProviderChoices.providers(for: "opencode", sources: sources)
        XCTAssertEqual(choices.first { $0.slug == "orbit-models" }?.kind, .orbit)
        let groups = SessionProviderChoices.menuGroups(choices, listed: true, runnerName: nil)
        XCTAssertEqual(groups.map(\.id), ["machine", "keys", "orbit"])
        XCTAssertEqual(groups.last.map { ComposerWords(OrbitL10n(.en)).title($0, runnerName: nil) }, "Orbit models")

        func fallback(_ configured: [ConfiguredProvider]) -> EnginePick? {
            let sources = ChoiceSources(configured: configured, engines: health)
            let engines = SessionProviderChoices.engines(sources: sources)
            let remembered = SessionProviderChoices.currentEngine(engine: "claude", provider: "claude", engines: engines,
                                                                  sources: sources)
            return SessionProviderChoices.draftFallback(remembered: remembered, engines: engines, engineHealth: health)
        }
        XCTAssertNil(fallback([row]), "nothing moves to Orbit's models silently")
        XCTAssertEqual(fallback([row, key]), EnginePick(engine: "opencode", provider: "mine"))
    }

    // MARK: the stop cards

    private func stopped(_ code: String, _ message: String = "refused") -> TranscriptReducer {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .user, payload: .object(["text": .string("Fix the build")])))
        r.apply(RunEvent(seq: 2, type: .error, payload: .object(["message": .string(message), "code": .string(code)])))
        return r
    }

    func testEachStopReasonIsACardWithItsOwnWords() {
        let titles: [String: String] = [
            "ORBIT_MODELS_CREDIT_USED_UP": "Your free use is finished",
            "ORBIT_MODELS_CREDIT_ENDED": "Your free use has ended",
            "ORBIT_MODELS_CREDIT_NONE": "This account has no free use of Orbit's model",
            "ORBIT_MODELS_CREDIT_HELD": "The rest of your free use is held by work still running",
            "ORBIT_MODELS_FREE_DAILY_LIMIT": "Orbit's free use has reached its limit for today",
        ]
        XCTAssertEqual(titles.count, OrbitModelsStop.allCases.count)
        for (code, title) in titles {
            guard case .orbitModelsStop(let notice)? = stopped(code).state.items.last else { return XCTFail(code) }
            XCTAssertEqual(notice.stop.title(), title)
            XCTAssertFalse(notice.stale)
            XCTAssertTrue(notice.stop.body().lowercased().contains("connect your own model"), code)
            for word in ["add money", "pay ", "buy", "balance", "top up"] {
                XCTAssertFalse((notice.stop.title() + notice.stop.body()).lowercased().contains(word), "\(code): \(word)")
            }
        }
        XCTAssertTrue(OrbitModelsStop.ended.body().contains("30 days"))
        XCTAssertTrue(OrbitModelsStop.dailyLimit.body().contains("00:00 UTC"))
    }

    func testAStopIsHistoryOnceTheConversationMovesOn() {
        var r = stopped("ORBIT_MODELS_CREDIT_USED_UP")
        XCTAssertTrue(r.state.hasOpenFailureCard)
        r.apply(RunEvent(seq: 3, type: .user, payload: .object(["text": .string("Go on")])))
        guard case .orbitModelsStop(let notice) = r.state.items[1] else { return XCTFail("the card stays") }
        XCTAssertTrue(notice.stale)
        XCTAssertFalse(r.state.hasOpenFailureCard)
    }

    func testAnotherCodeKeepsItsOrdinaryLine() {
        guard case .error(_, let message, _)? = stopped("SOMETHING_ELSE", "It broke").state.items.last else {
            return XCTFail("an unknown code is an error line")
        }
        XCTAssertEqual(message, "It broke")
    }

    func testAHeldFirstMessageIsNeitherSendingNorNotSent() {
        var bubble = UserBubble(id: "draft-pending", text: "Hi", clientTurnId: "c", pending: true)
        XCTAssertTrue(bubble.isSending)
        bubble.awaitingModel = true
        XCTAssertFalse(bubble.isSending)
        XCTAssertFalse(bubble.isNotSent)
    }

    // MARK: a session on them

    func testASessionOnOrbitsModelsDecodesInAList() throws {
        let sessions = try JSONDecoder().decode([Session].self, from: Data(#"""
        [{"id":"S1","title":"Fix the build","status":"AWAITING_INPUT","engine":"opencode","provider":"orbit-models",
          "model":"deepseek-flash","createdAt":"2026-12-30T10:00:00.000Z","updatedAt":"2026-12-30T10:00:00.000Z"},
         {"id":"S2","title":"Other","status":"AWAITING_INPUT","engine":"claude","provider":"claude",
          "createdAt":"2026-12-30T10:00:00.000Z","updatedAt":"2026-12-30T10:00:00.000Z"}]
        """#.utf8))
        XCTAssertEqual(sessions.map(\.id), ["S1", "S2"])
        XCTAssertEqual(sessions[0].provider, "orbit-models")
    }

    /// The server calls them built in, as it calls an engine's own sign-in, and the task page names them all the same.
    func testATaskThatRunsOnThemNamesThemAsItsProvider() throws {
        func pin(_ extra: String) throws -> TaskRunPin {
            let task = try JSONDecoder().decode(TaskItem.self, from: Data(#"{"id":"t1","title":"T","status":"OPEN",\#(extra)}"#.utf8))
            return TaskRunPin(task: task, assignee: nil, configured: [])
        }
        func runsWith(_ provider: String) -> String {
            #""runsWith":{"engine":"opencode","provider":"\#(provider)","providerBuiltin":true,"source":"WORKSPACE"}"#
        }
        let unpinned = try pin(runsWith("orbit-models"))
        XCTAssertEqual(unpinned.runEngine, "opencode")
        XCTAssertEqual(unpinned.runsWithKey, "orbit-models")
        XCTAssertNil(try pin(runsWith("opencode")).runsWithKey, "OpenCode's own sign-in reads as before")
        XCTAssertNil(try pin(#""engine":"opencode",\#(runsWith("orbit-models"))"#).runsWithKey, "a pinned engine is the pin's")
        XCTAssertEqual(OrbitModels.name(), "Orbit models")
        // The page's Provider value is a view's own: it asks for that name.
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        var view: String?
        for _ in 0..<12 where view == nil {
            view = try? String(contentsOf: dir.appendingPathComponent("OrbitApp/Sources/OrbitApp/Views/TasksView.swift"), encoding: .utf8)
            dir = dir.deletingLastPathComponent()
        }
        XCTAssertTrue(try XCTUnwrap(view).contains("if pinned == OrbitModels.provider { return OrbitModels.name(l10n: l10n) }"))
    }

    // MARK: parity with src/shared/src/orbitModels.ts

    func testTheValuesAreTheSharedOnes() throws {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        var source: String?
        for _ in 0..<12 where source == nil {
            source = try? String(contentsOf: dir.appendingPathComponent("src/shared/src/orbitModels.ts"), encoding: .utf8)
            dir = dir.deletingLastPathComponent()
        }
        let ts = try XCTUnwrap(source)
        for stop in OrbitModelsStop.allCases { XCTAssertTrue(ts.contains("'\(stop.rawValue)',"), stop.rawValue) }
        let refusals = try XCTUnwrap(ts.components(separatedBy: "ORBIT_MODELS_FREE_REFUSALS = {").dropFirst().first?
            .components(separatedBy: "} as const").first)
        XCTAssertEqual(refusals.components(separatedBy: "'ORBIT_MODELS_").count - 1, OrbitModelsStop.allCases.count)
        for (value, label) in OrbitModels.names { XCTAssertTrue(ts.contains("value: '\(value)', label: '\(label)'")) }
        XCTAssertTrue(ts.contains("ORBIT_MODELS_CREDIT_USD = 500_000;"))
        XCTAssertEqual(OrbitModels.freeUse, "$0.50")
        XCTAssertTrue(ts.contains("ORBIT_MODELS_CREDIT_DAYS = \(OrbitModels.creditDays);"))
    }
}

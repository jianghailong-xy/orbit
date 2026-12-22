import XCTest
@testable import OrbitKit

/// SubAgents settings and the Model tiers table (docs/subagent-design.md §7): the wire shapes, the workspace
/// fields' defaults, and the words each cell and button draws.
final class SubagentSettingsTests: XCTestCase {

    private let tiersJSON = """
    {"providers":[
      {"slug":"deepseek","label":"DeepSeek","kind":"key","providerId":"p1","billing":"key",
       "models":[{"model":"deepseek-chat","levels":["S","M"],"source":"catalogue","editable":false,"outputPricePerMTok":0.6}]},
      {"slug":"claude","label":"Claude","kind":"builtin","providerId":null,"billing":"subscription",
       "models":[{"model":"claude-sonnet-5-5","levels":["S","M"],"source":"catalogue","editable":false,"outputPricePerMTok":null},
                 {"model":"claude-opus-5-5","levels":["L","XL"],"source":"catalogue","editable":false,"outputPricePerMTok":null}]},
      {"slug":"codex","label":"Codex","kind":"builtin","providerId":null,"billing":"subscription",
       "models":[{"model":"gpt-5.6-sol","levels":["S","M","L","XL"],"source":"catalogue","editable":false,"outputPricePerMTok":null}]},
      {"slug":"my-endpoint","label":"My endpoint","kind":"key","providerId":"p2","billing":"key",
       "models":[{"model":"qwen-coder","levels":[],"source":null,"editable":true,"outputPricePerMTok":null}]},
      {"slug":"team-pool","label":"Team pool","kind":"pool","providerId":null,"billing":"subscription","models":[]}
    ]}
    """

    private func tiers() throws -> SubagentTiersResponse {
        try JSONDecoder().decode(SubagentTiersResponse.self, from: Data(tiersJSON.utf8))
    }

    func testTiersResponseDecodes() throws {
        let r = try tiers()
        XCTAssertEqual(r.providers.map(\.slug), ["deepseek", "claude", "codex", "my-endpoint", "team-pool"])
        XCTAssertEqual(r.providers[0].providerId, "p1")
        XCTAssertNil(r.providers[1].providerId)
        XCTAssertEqual(r.providers[1].billing, "subscription")
        XCTAssertEqual(r.providers[0].models[0].outputPricePerMTok, 0.6)
        XCTAssertEqual(r.providers[3].models[0].levels, [])
        XCTAssertNil(r.providers[3].models[0].source)
        XCTAssertTrue(r.providers[3].models[0].editable)
        XCTAssertEqual(r.providers[4].kind, "pool")
    }

    /// The Quality column (docs/subagent-design.md §7.1, board docs/mocks/model-quality/01-board.png): decoded from the
    /// tiers response, absent read as no runs, and drawn as the two lines web draws.
    func testQualityDecodesAndAbsentIsNoRuns() throws {
        let json = """
        {"providers":[{"slug":"claude","label":"Claude","kind":"builtin","billing":"subscription","models":[
          {"model":"claude-opus-5-5","levels":["L"],"quality":{
            "subagent":{"averageRating":4.4,"ratedCount":23,"runCount":41,"raters":[
              {"engine":"claude","provider":"claude","model":"claude-opus-5-5","label":"Opus 5.5","count":15},
              {"engine":"claude","provider":"claude","model":"claude-sonnet-5-5","label":"Sonnet 5.5","count":8}]},
            "tasks":{"firstPassRate":0.86,"firstPassTaskCount":45,"completedTaskCount":52}}},
          {"model":"claude-haiku-5-5","levels":["S"]}]}]}
        """
        let models = try JSONDecoder().decode(SubagentTiersResponse.self, from: Data(json.utf8)).providers[0].models
        XCTAssertEqual(models[0].quality.subagent.raters.map(\.count), [15, 8])
        XCTAssertEqual(models[1].quality, .none)

        let rated = SubagentSettings.qualityLines(models[0].quality)
        XCTAssertFalse(rated.empty)
        XCTAssertEqual(rated.subagents, QualityLine(text: "4.4 · 23 rated of 41", muted: false))
        XCTAssertEqual(rated.tasks, QualityLine(text: "86% first pass · 52 tasks", muted: false))
        XCTAssertEqual(rated.raters, "Rated by Opus 5.5 (15) · Sonnet 5.5 (8)")
        XCTAssertTrue(SubagentSettings.qualityLines(models[1].quality).empty)
    }

    func testQualityBelowTheMinimumsSaysWhy() {
        let sparse = SubagentSettings.qualityLines(ModelQuality(
            subagent: ModelSubagentQuality(ratedCount: 3, runCount: 12,
                                           raters: [ModelQualityRater(provider: "codex", count: 3)]),
            tasks: ModelTaskQuality(firstPassTaskCount: 6, completedTaskCount: 6)))
        XCTAssertFalse(sparse.empty, "some runs: both lines, not No runs yet")
        XCTAssertEqual(sparse.subagents, QualityLine(text: "Not enough ratings", muted: true))
        XCTAssertEqual(sparse.tasks, QualityLine(text: "Not enough tasks", muted: true))
        XCTAssertNil(sparse.raters, "no tooltip without an average")
    }

    func testTierText() {
        XCTAssertEqual(SubagentSettings.tierText([]), "Not set")
        XCTAssertTrue(SubagentSettings.tierIsUnset([]))
        XCTAssertEqual(SubagentSettings.tierText(["S", "M", "L", "XL"]), "S–XL by effort")
        XCTAssertEqual(SubagentSettings.tierText(["L", "XL"]), "L · XL")
        XCTAssertEqual(SubagentSettings.tierText(["M"]), "M")
        let heir = ProviderModelTier(model: "gpt-6.2-sol", levels: ["S", "M"], inheritedFrom: "GPT-5.6 Sol")
        XCTAssertEqual(SubagentSettings.modelTierText(heir), "S · M · Inherits GPT-5.6 Sol · Unmeasured")
        XCTAssertTrue(SubagentSettings.tierIsInherited(heir))
        let every = ProviderModelTier(model: "kimi-k4", levels: ["S", "M", "L", "XL"], inheritedFrom: "Kimi K3")
        XCTAssertEqual(SubagentSettings.modelTierText(every), "S–XL by effort · Inherits Kimi K3 · Unmeasured")
        // A model tiered on its own, and one with no tier, read as before; nothing reads "Older" any more.
        let tiered = ProviderModelTier(model: "gpt-5.6-sol", levels: ["S", "M"])
        XCTAssertEqual(SubagentSettings.modelTierText(tiered), "S · M")
        XCTAssertFalse(SubagentSettings.tierIsInherited(tiered))
        XCTAssertEqual(SubagentSettings.modelTierText(ProviderModelTier(model: "grok", levels: [])), "Not set")
        XCTAssertFalse(SubagentSettings.tierIsUnset(["M"]))
    }

    /// A row with inheritedFrom decodes it; one without (every other model, and an older server's rows) decodes with none.
    func testARowDecodesWithAndWithoutInheritedFrom() throws {
        let rows = try JSONDecoder().decode([ProviderModelTier].self, from: Data(#"""
            [{"model":"gpt-6.2-sol","levels":["S","M"],"source":"catalogue","editable":true,"outputPricePerMTok":null,"inheritedFrom":"GPT-5.6 Sol"},
             {"model":"gpt-5.6-sol","levels":["S","M"],"source":"catalogue","editable":true,"outputPricePerMTok":null}]
            """#.utf8))
        XCTAssertEqual(rows[0].inheritedFrom, "GPT-5.6 Sol")
        XCTAssertEqual(SubagentSettings.modelTierText(rows[0]), "S · M · Inherits GPT-5.6 Sol · Unmeasured")
        XCTAssertNil(rows[1].inheritedFrom)
        XCTAssertEqual(SubagentSettings.modelTierText(rows[1]), "S · M")
    }

    /// A tier performance set is marked (docs/model-tier-adaptive-design.md §7.6); a row without `learned` (every other
    /// model, and an older server's rows) decodes with no mark, and one this build cannot read costs only the mark.
    func testARowDecodesWithAndWithoutLearned() throws {
        let rows = try JSONDecoder().decode([ProviderModelTier].self, from: Data(#"""
            [{"model":"deepseek-flash","levels":["M","L"],"source":"catalogue","editable":true,"outputPricePerMTok":0.6,"learned":[{"tier":"L","runs":32}]},
             {"model":"kimi-k3","levels":["S","M"],"source":"catalogue","editable":true,"outputPricePerMTok":null,
              "learned":[{"tier":"L","removed":true,"runs":19},{"tier":"XL","removed":true,"runs":1}]},
             {"model":"gpt-5.6-sol","levels":["S","M"],"source":"catalogue","editable":true,"outputPricePerMTok":null},
             {"model":"grok-4.7","levels":["M"],"source":"catalogue","editable":true,"outputPricePerMTok":null,"learned":[{"tier":"M"}]}]
            """#.utf8))
        XCTAssertEqual(rows[0].learned, [LearnedTier(tier: "L", runs: 32)])
        XCTAssertEqual(SubagentSettings.learnedTexts(rows[0]), ["L · learned from 32 runs"])
        XCTAssertEqual(SubagentSettings.learnedTexts(rows[1]),
                       ["L removed · learned from 19 runs", "XL removed · learned from 1 run"])
        XCTAssertEqual(SubagentSettings.learnedTexts(rows[2]), [])
        XCTAssertEqual(rows[3].learned, [])
        XCTAssertEqual(rows[3].levels, ["M"])
        XCTAssertEqual(SubagentSettings.modelTierText(rows[0]), "M · L", "the Tier cell reads as before")
    }

    /// The tier write's door, Clear and the Yours tag (board 2026-11-20): a built-in engine's every model is the owner's
    /// to tier through providers/builtin/:slug/model-tier; Clear only where the owner set it; a key keeps its own door.
    func testBuiltinTierDoorClearAndYours() {
        let cursor = ProviderTierRow(slug: "cursor", label: "Cursor", kind: "builtin", billing: "subscription")
        let key = ProviderTierRow(slug: "my-endpoint", label: "My endpoint", kind: "key", providerId: "p2")
        let shared = ProviderTierRow(slug: "shared", label: "Shared", kind: "key")
        let family = ProviderModelTier(model: "claude-opus-5-6", levels: ["L", "XL"], source: "catalogue", editable: true)
        let owned = ProviderModelTier(model: "grok-4.7", levels: ["L"], source: "owner", editable: true)
        let unset = ProviderModelTier(model: "kimi-k3", levels: [], source: nil, editable: true)
        let preset = ProviderModelTier(model: "deepseek-chat", levels: ["S"], source: "catalogue", editable: false)

        XCTAssertEqual(SubagentSettings.tierPath(cursor, family), "providers/builtin/cursor/model-tier")
        XCTAssertEqual(SubagentSettings.tierPath(cursor, unset), "providers/builtin/cursor/model-tier")
        XCTAssertEqual(SubagentSettings.tierPath(key, unset), "providers/mine/p2/model-tier")
        XCTAssertNil(SubagentSettings.tierPath(key, preset), "the catalogue's tier on a key is not the owner's")
        XCTAssertNil(SubagentSettings.tierPath(shared, unset), "a key not the owner's own has no door")

        XCTAssertFalse(SubagentSettings.menuOffersClear(cursor, family), "a catalogue tier has nothing to clear")
        XCTAssertFalse(SubagentSettings.menuOffersClear(cursor, unset))
        XCTAssertTrue(SubagentSettings.menuOffersClear(cursor, owned))
        XCTAssertFalse(SubagentSettings.menuOffersClear(key, unset))
        XCTAssertTrue(SubagentSettings.menuOffersClear(key, ProviderModelTier(model: "q", levels: ["M"], source: "owner", editable: true)))

        XCTAssertTrue(SubagentSettings.showsYours(owned))
        XCTAssertFalse(SubagentSettings.showsYours(family))
        XCTAssertFalse(SubagentSettings.showsYours(unset))
        XCTAssertEqual(SubagentSettings.yours, "Yours")
    }

    func testPriceText() {
        XCTAssertEqual(SubagentSettings.priceText(ProviderModelTier(model: "a", levels: [], outputPricePerMTok: 0.6),
                                                  billing: "key"), "$0.60")
        XCTAssertEqual(SubagentSettings.priceText(ProviderModelTier(model: "a", levels: [], outputPricePerMTok: 15),
                                                  billing: "subscription"), "$15.00")
        XCTAssertEqual(SubagentSettings.priceText(ProviderModelTier(model: "a", levels: []), billing: "subscription"),
                       "Subscription")
        XCTAssertEqual(SubagentSettings.priceText(ProviderModelTier(model: "a", levels: []), billing: "key"), "—")
    }

    func testProvidersLineCountsEveryProviderListed() throws {
        let providers = try tiers().providers
        XCTAssertEqual(SubagentSettings.providersLine(providers, blocked: []),
                       "5 of 5 enabled providers. Block one to keep SubAgents off it. Applies account-wide.")
        XCTAssertEqual(SubagentSettings.providersLine(providers, blocked: ["codex"]),
                       "4 of 5 enabled providers. Block one to keep SubAgents off it. Applies account-wide.")
        XCTAssertEqual(SubagentSettings.accountProvidersLine(providers, blocked: ["codex"]),
                       "4 of 5 enabled providers. \(SubagentSettings.accountProvidersDescription)")
        // Until the providers are read, the general line.
        XCTAssertEqual(SubagentSettings.providersLine(nil, blocked: []), SubagentSettings.providersDetail)
        // A slug no longer listed blocks nothing that is counted.
        XCTAssertEqual(SubagentSettings.allowedCount(providers, blocked: ["codex", "gone"]), 4)
    }

    func testBlockedListMoves() {
        XCTAssertEqual(SubagentSettings.blocked([], slug: "codex", allowed: false), ["codex"])
        XCTAssertEqual(SubagentSettings.blocked(["codex"], slug: "codex", allowed: false), ["codex"])
        XCTAssertEqual(SubagentSettings.blocked(["a", "codex"], slug: "codex", allowed: true), ["a"])
    }

    func testTierUpdateSendsNullToClear() throws {
        let clear = try JSONSerialization.jsonObject(
            with: JSONEncoder().encode(ProviderModelTierUpdate(model: "qwen-coder", tier: nil))) as? [String: Any]
        XCTAssertEqual(clear?["model"] as? String, "qwen-coder")
        XCTAssertTrue(clear?.keys.contains("tier") == true)
        XCTAssertTrue(clear?["tier"] is NSNull)
        let set = try JSONSerialization.jsonObject(
            with: JSONEncoder().encode(ProviderModelTierUpdate(model: "qwen-coder", tier: "L"))) as? [String: Any]
        XCTAssertEqual(set?["tier"] as? String, "L")
    }

    func testWorkspaceFieldsDecodeAndDefault() throws {
        let set = try JSONDecoder().decode(Agent.self, from: Data("""
        {"id":"a1","name":"orbit","subagentsEnabled":false,"workflowsEnabled":false}
        """.utf8))
        XCTAssertEqual(set.subagentsEnabled, false)
        XCTAssertEqual(set.workflowsEnabled, false)

        let absent = try JSONDecoder().decode(Agent.self, from: Data(#"{"id":"a1","name":"orbit"}"#.utf8))
        XCTAssertNil(absent.subagentsEnabled)
        XCTAssertEqual(absent.subagentsEnabled ?? true, true)
        XCTAssertNil(absent.workflowsEnabled)
        XCTAssertEqual(absent.workflowsEnabled ?? true, true, "Workflows is on unless the Agent says otherwise")
    }

    func testWorkspaceUpdateSendsOnlyWhatMoved() throws {
        let body = try JSONSerialization.jsonObject(with: JSONEncoder().encode(
            UpdateAgentRequest(subagentsEnabled: false, workflowsEnabled: false)))
            as? [String: Any]
        XCTAssertEqual(body?["subagentsEnabled"] as? Bool, false)
        XCTAssertEqual(body?["workflowsEnabled"] as? Bool, false)
        // Optimize For is the account's now (Settings → General): no Agent write can name it.
        XCTAssertFalse(body?.keys.contains("modelRoutingOptimizeFor") ?? false)
        let none = try JSONSerialization.jsonObject(with: JSONEncoder().encode(UpdateAgentRequest())) as? [String: Any]
        XCTAssertEqual(none?.isEmpty, true)
    }

    /// Board docs/mocks/subagent-workflow part 5: the Workflows row's words, and the switch following SubAgents.
    func testWorkflowsRowFollowsSubAgents() {
        XCTAssertEqual(SubagentSettings.workflowsTitle, "Workflows")
        XCTAssertEqual(SubagentSettings.workflowsDetail, "Let this agent run a script that starts many SubAgents and wakes it once.")
        XCTAssertTrue(SubagentSettings.workflowsOn(subagentsEnabled: true, workflowsEnabled: true))
        XCTAssertFalse(SubagentSettings.workflowsOn(subagentsEnabled: true, workflowsEnabled: false))
        XCTAssertFalse(SubagentSettings.workflowsOn(subagentsEnabled: false, workflowsEnabled: true), "off with SubAgents")
    }

    func testBlockedProvidersPreference() throws {
        let u = try JSONDecoder().decode(User.self, from: Data("""
        {"id":"u1","email":"a@b.com","preferences":{"subagentBlockedProviders":["codex"]}}
        """.utf8))
        XCTAssertEqual(u.preferences?.subagentBlockedProviders, ["codex"])
        let none = try JSONDecoder().decode(User.self, from: Data(#"{"id":"u1","email":"a@b.com","preferences":{}}"#.utf8))
        XCTAssertNil(none.preferences?.subagentBlockedProviders)
        let body = try JSONSerialization.jsonObject(with: JSONEncoder().encode(
            UpdatePreferencesRequest(subagentBlockedProviders: []))) as? [String: Any]
        XCTAssertEqual(body?["subagentBlockedProviders"] as? [String], [])
        // The sheet's write is the whole list and nothing else.
        let codex = try JSONSerialization.jsonObject(with: JSONEncoder().encode(
            UpdatePreferencesRequest(subagentBlockedProviders: ["codex"]))) as? [String: Any]
        XCTAssertEqual(codex?.count, 1)
        XCTAssertEqual(codex?["subagentBlockedProviders"] as? [String], ["codex"])
        XCTAssertEqual(String(decoding: try JSONEncoder().encode(UpdatePreferencesRequest(subagentBlockedProviders: ["codex"])),
                              as: UTF8.self), #"{"subagentBlockedProviders":["codex"]}"#)
    }

    /// Quality on one line: the figures there are, Not enough data with neither, No runs yet with no run; both lines in
    /// full and who rated as its detail.
    func testQualitySummaryIsOneLine() {
        let both = ModelQuality(
            subagent: ModelSubagentQuality(averageRating: 4.4, ratedCount: 23, runCount: 41,
                                           raters: [ModelQualityRater(provider: "claude", label: "Opus 5.5", count: 15)]),
            tasks: ModelTaskQuality(firstPassRate: 0.86, firstPassTaskCount: 45, completedTaskCount: 52))
        let summary = SubagentSettings.qualitySummary(both)
        XCTAssertEqual(summary.text, "Rated 4.4 (23) · 86% first pass · 52 tasks")
        XCTAssertFalse(summary.muted)
        XCTAssertEqual(summary.detail, "SubAgents: 4.4 · 23 rated of 41\nTasks: 86% first pass · 52 tasks\nRated by Opus 5.5 (15)")
        let thin = SubagentSettings.qualitySummary(ModelQuality(subagent: ModelSubagentQuality(runCount: 3),
                                                               tasks: ModelTaskQuality(completedTaskCount: 2)))
        XCTAssertEqual(thin.text, "Not enough data")
        XCTAssertTrue(thin.muted)
        XCTAssertEqual(SubagentSettings.qualitySummary(.none), QualitySummary(text: "No runs yet", muted: true, detail: nil))
    }
}

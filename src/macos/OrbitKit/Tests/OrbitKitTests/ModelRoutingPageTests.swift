import Foundation
import XCTest
@testable import OrbitKit

/// Settings → Providers → Model routing on the Apple clients: the report's payload, the tier list and the report
/// joined into the web page's sections (`routingSections` in `src/web/src/lib/routingReport.ts`), the figures and the
/// flag a run outside its model's tier gets — and, in `testTheWordsAreTheWebs`, every word read back out of the web.
final class ModelRoutingPageTests: XCTestCase {

    private let providers = [
        ProviderTierRow(slug: "claude", label: "Claude", kind: "builtin", billing: "subscription", models: [
            ProviderModelTier(model: "claude-opus-5-5", levels: ["L", "XL"], source: "catalogue"),
            ProviderModelTier(model: "claude-sonnet-5-5", levels: ["S", "M"], source: "catalogue"),
            ProviderModelTier(model: "claude-haiku-5-5", levels: []),
        ]),
        ProviderTierRow(slug: "deepseek", label: "DeepSeek", providerId: "p1", models: [
            ProviderModelTier(model: "deepseek-flash", levels: [], editable: true, outputPricePerMTok: 0.4),
            ProviderModelTier(model: "deepseek-pro", levels: [], editable: true),
        ]),
    ]

    private func group(_ tier: String, _ provider: String?, _ model: String?, runs: Int, ended: Int = 0, done: Int = 0,
                       cost: Double = 0) -> SubagentReportGroup {
        SubagentReportGroup(tier: tier, provider: provider, providerLabel: provider, model: model, modelLabel: model,
                            runs: runs, ended: ended, done: done, costUsd: cost)
    }

    func testTheReportDecodesLenientlyAndIgnoresWorkflows() throws {
        let json = #"""
        {"subagents":[{"tier":"M","provider":"claude","providerLabel":"Claude","model":"claude-sonnet-5-5",
          "modelLabel":"Sonnet 5.5","runs":3,"workflowCalls":1,"ended":2,"done":1,"costUsd":0.25,"movedOn":0,"noSize":1},
          {"tier":"named","provider":null,"providerLabel":null,"model":null,"modelLabel":null,"runs":"x"}],
         "workflows":[{"name":"w","runs":1}]}
        """#
        let report = try JSONDecoder().decode(SubagentRoutingReport.self, from: Data(json.utf8))
        XCTAssertEqual(report.subagents.count, 2)
        XCTAssertEqual(report.subagents[0].modelLabel, "Sonnet 5.5")
        XCTAssertEqual(report.subagents[0].costUsd, 0.25)
        XCTAssertEqual(report.subagents[1].runs, 0, "a figure this build cannot read counts as 0")
        XCTAssertNil(report.subagents[1].provider)
    }

    func testThePeriodIsTheWebs() throws {
        XCTAssertEqual(ModelRoutingPeriod.allCases.map(\.label), ["Last 7 days", "Last 30 days", "All time"])
        XCTAssertEqual(ModelRoutingPeriod.default, .last30)
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-11-22T10:00:00Z"))
        XCTAssertEqual(ModelRoutingPeriod.last7.since(now: now), "2026-11-15T10:00:00.000Z")
        XCTAssertEqual(ModelRoutingPeriod.last30.since(now: now), "2026-10-23T10:00:00.000Z")
        XCTAssertNil(ModelRoutingPeriod.all.since(now: now))
        XCTAssertEqual(ModelRouting.nothingRan(.last30), "No SubAgents ran in the last 30 days.")
        XCTAssertEqual(ModelRouting.nothingRan(.all), "No SubAgents ran yet.")
    }

    /// Every tiered model, and every model routed at a tier, under Routed by tier — by name, as web's blocks are;
    /// named and unrouted runs in sections of their own; a model with no tier and no runs folded away.
    func testTheSectionsAreTheWebs() {
        let sections = ModelRouting.sections(providers, [
            group("L", "claude", "claude-opus-5-5", runs: 2, ended: 2, done: 1, cost: 1.5),
            group("XL", "claude", "claude-opus-5-5", runs: 1, ended: 1, done: 1, cost: 0.5),
            group("S", "claude", "claude-opus-5-5", runs: 1),
            group("M", "deepseek", "deepseek-flash", runs: 2, ended: 2, done: 2, cost: 0.1),
            group("named", "claude", "claude-haiku-5-5", runs: 4),
            group("not-routed", "claude", "claude-sonnet-5-5", runs: 1),
            group("M", "gone", "removed-model", runs: 1),
        ])
        XCTAssertEqual(sections.tiered.map(\.modelLabel),
                       ["claude-opus-5-5", "claude-sonnet-5-5", "deepseek-flash", "removed-model"])
        XCTAssertEqual(sections.named.map(\.modelLabel), ["claude-haiku-5-5"])
        XCTAssertEqual(sections.notRouted.map(\.modelLabel), ["claude-sonnet-5-5"])
        XCTAssertEqual(sections.idle.map(\.modelLabel), ["deepseek-pro"], "haiku ran by name, so it is not idle")

        let opus = sections.tiered[0]
        XCTAssertEqual(opus.figures.runs, 4)
        XCTAssertEqual(opus.tiers.map(\.tier), ["S", "L", "XL"], "S to XL")
        XCTAssertEqual(opus.tiers.map(\.outside), [true, false, false])
        XCTAssertEqual(opus.outsideRuns, 1)
        XCTAssertEqual(ModelRouting.ranAtText(opus), "S 1 · L 2 · XL 1")
        XCTAssertEqual(ModelRouting.flag(opus), "1 run at S, outside L · XL")
        XCTAssertEqual(ModelRouting.doneText(opus.figures), "67%")
        XCTAssertEqual(ModelRouting.rowCostText(opus.figures), "$2.00")

        let flash = sections.tiered[2]
        XCTAssertEqual(ModelRouting.flag(flash), "No tier set, but routed 2 times")
        XCTAssertEqual(ModelRouting.accountsText(flash), "DeepSeek", "the tier list's name for the provider")

        let removed = sections.tiered[3]
        XCTAssertNil(removed.single?.model)
        XCTAssertEqual(removed.outsideRuns, 0, "a model the list no longer has is not outside its tier")
        XCTAssertNil(ModelRouting.flag(removed))
        XCTAssertEqual(ModelRouting.blockTierText(removed), "—")
        XCTAssertEqual(ModelRouting.blockPriceText(removed), "—")

        let sonnet = sections.tiered[1]
        XCTAssertEqual(ModelRouting.ranAtText(sonnet), "No runs")
        XCTAssertEqual(ModelRouting.doneText(sonnet.figures), "—")
        XCTAssertEqual(ModelRouting.rowCostText(sonnet.figures), "—")
        XCTAssertEqual(ModelRouting.noTierNoRuns(sections.idle.count, open: false), "▸ No tier, no runs · 1 model")
        XCTAssertEqual(ModelRouting.noTierNoRuns(3, open: true), "▾ No tier, no runs · 3 models")
    }

    /// One model on several providers is one block (web `blocks`): named by its vendor name, its accounts most runs
    /// first, their runs summed; it reads "N accounts", and the flag says how many runs went outside, each account its
    /// own when opened. A report row the tier list no longer has joins its model by the id's rule key.
    func testOneModelOnSeveralProvidersIsOneBlock() {
        let opus = ModelIdentity(key: "claude-opus-5-5", name: "Opus 5.5")
        let listed = [
            ProviderTierRow(slug: "claude", label: "Claude Code", kind: "builtin", billing: "subscription", models: [
                ProviderModelTier(model: "claude-opus-5-5", levels: ["L", "XL"], identity: opus),
            ]),
            ProviderTierRow(slug: "codex", label: "Codex", kind: "builtin", billing: "subscription", models: [
                ProviderModelTier(model: "gpt-6.2-sol", levels: ["M"]),
            ]),
            ProviderTierRow(slug: "pool", label: "Claude Pool", kind: "pool", billing: "subscription", models: [
                ProviderModelTier(model: "claude-opus-5-5", levels: ["L"], identity: opus),
            ]),
        ]
        let sections = ModelRouting.sections(listed, [
            group("L", "pool", "claude-opus-5-5", runs: 2, ended: 2, done: 2, cost: 0.5),
            group("XL", "pool", "claude-opus-5-5", runs: 1, ended: 1, done: 0, cost: 0.25),
            group("L", "claude", "claude-opus-5-5", runs: 9, ended: 8, done: 6, cost: 1),
            group("M", "codex", "gpt-6.2-sol", runs: 5),
            group("M", "old-key", "GPT-6.2-Sol", runs: 1),
        ])
        XCTAssertEqual(sections.tiered.map(\.modelLabel), ["gpt-6.2-sol", "Opus 5.5"])
        let block = sections.tiered[1]
        XCTAssertEqual(block.key, "claude\nclaude-opus-5-5", "its first account's: the one with most runs")
        XCTAssertEqual(block.accounts.map(\.key), ["claude\nclaude-opus-5-5", "pool\nclaude-opus-5-5"])
        XCTAssertNil(block.single)
        XCTAssertEqual(ModelRouting.accountsText(block), "2 accounts")
        XCTAssertEqual(block.figures.runs, 12)
        XCTAssertEqual(ModelRouting.doneText(block.figures), "73%", "8 of 11 ended")
        XCTAssertEqual(ModelRouting.rowCostText(block.figures), "$1.75")
        XCTAssertEqual(ModelRouting.ranAtText(block), "L 11 · XL 1")
        XCTAssertEqual(block.tiers.map(\.outside), [false, true], "XL is outside on Claude Pool, set to L")
        XCTAssertEqual(ModelRouting.flag(block), "1 run outside its tier")
        XCTAssertNil(ModelRouting.flag(block.accounts[0]))
        XCTAssertEqual(ModelRouting.flag(block.accounts[1]), "1 run at XL, outside L")
        XCTAssertEqual(ModelRouting.blockTierText(block), "Varies", "L · XL on Claude Code, L on the pool")
        XCTAssertEqual(ModelRouting.blockPriceText(block), "Subscription")
        // An old key's row the tier list does not have: still GPT-6.2 Sol's, by its rule key.
        let sol = sections.tiered[0]
        XCTAssertEqual(sol.accounts.map(\.key), ["codex\ngpt-6.2-sol", "old-key\nGPT-6.2-Sol"])
        XCTAssertEqual(ModelRouting.blockTierText(sol), "Varies", "M, and — for the account the list no longer has")
    }

    /// Moved from Model tiers (`a12d59ff51`): one row per model by name, numbers as numbers, each with the accounts
    /// listing it; a model the server names none of (an older server) is its provider's own. Tier and Price are the
    /// accounts' when they agree, else Varies.
    func testModelsAreByNameWithTheirAccounts() throws {
        let json = """
        {"providers":[
          {"slug":"kimi","label":"Kimi Code","kind":"builtin","providerId":null,"billing":"subscription",
           "models":[{"model":"kimi-code/k3","levels":["S","M"],"identity":{"key":"k3","name":"Kimi K3"}},
                     {"model":"gpt-6.2-sol","levels":["S"],"identity":{"key":"gpt-6-2-sol","name":"GPT-6.2 Sol"}}]},
          {"slug":"codex","label":"Codex","kind":"builtin","providerId":null,"billing":"subscription",
           "models":[{"model":"gpt-6.1-sol","levels":["S"],"identity":{"key":"gpt-6-1-sol","name":"GPT-6.1 Sol"}},
                     {"model":"gpt-5.6-sol","levels":["S"],"identity":{"key":"gpt-5-6-sol","name":"GPT-5.6 Sol"}}]},
          {"slug":"moonshot","label":"Kimi (Moonshot)","kind":"key","providerId":"p3","billing":"key",
           "models":[{"model":"kimi-k3","levels":["S"],"outputPricePerMTok":15,"identity":{"key":"k3","name":"Kimi K3"}},
                     {"model":"old-model","levels":[]}]}
        ]}
        """
        let providers = try JSONDecoder().decode(SubagentTiersResponse.self, from: Data(json.utf8)).providers
        let sections = ModelRouting.sections(providers, [])
        XCTAssertEqual(sections.tiered.map(\.modelLabel), ["GPT-5.6 Sol", "GPT-6.1 Sol", "GPT-6.2 Sol", "Kimi K3"])
        let k3 = sections.tiered[3]
        XCTAssertEqual(k3.accounts.compactMap(\.provider?.slug), ["kimi", "moonshot"])
        XCTAssertNil(k3.single)
        XCTAssertEqual(ModelRouting.accountsText(k3), "2 accounts")
        XCTAssertEqual(ModelRouting.blockTierText(k3), "Varies", "S · M on Kimi Code, S on Moonshot")
        XCTAssertEqual(ModelRouting.blockPriceText(k3), "Varies", "a subscription and $15.00")
        XCTAssertEqual(ModelRouting.accountsText(sections.tiered[1]), "Codex")
        XCTAssertEqual(ModelRouting.blockTierText(sections.tiered[1]), "S")
        XCTAssertEqual(sections.idle.map(\.key), ["moonshot\nold-model"], "an older server sends no identity: its provider's own")
    }

    /// An account with no tier and no runs, of a model another account has a tier for, is one of that model's
    /// accounts under Routed by tier, not a model folded away (web: "listed with it here rather than folded away").
    func testAnIdleAccountOfATieredModelJoinsItsBlock() {
        let k3 = ModelIdentity(key: "k3", name: "Kimi K3")
        let listed = [
            ProviderTierRow(slug: "kimi", label: "Kimi Code", kind: "builtin", billing: "subscription", models: [
                ProviderModelTier(model: "kimi-code/k3", levels: ["S"], identity: k3),
            ]),
            ProviderTierRow(slug: "moonshot", label: "Moonshot", providerId: "p1", models: [
                ProviderModelTier(model: "kimi-k3", levels: [], editable: true, identity: k3),
                ProviderModelTier(model: "moonshot-v2", levels: [], editable: true),
            ]),
        ]
        let sections = ModelRouting.sections(listed, [])
        XCTAssertEqual(sections.tiered.map(\.modelLabel), ["Kimi K3"])
        XCTAssertEqual(sections.tiered[0].accounts.map(\.key), ["kimi\nkimi-code/k3", "moonshot\nkimi-k3"])
        XCTAssertEqual(ModelRouting.blockTierText(sections.tiered[0]), "Varies", "S, and Not set")
        XCTAssertEqual(sections.idle.map(\.modelLabel), ["moonshot-v2"])
    }

    func testTheRuleKeyIsTheServers() {
        XCTAssertEqual(ModelRouting.modelRuleKey("gpt-6.2-sol"), "gpt-6-2-sol")
        XCTAssertEqual(ModelRouting.modelRuleKey("kimi-code/K3"), "k3")
        XCTAssertEqual(ModelRouting.modelRuleKey("claude-opus-5-5[1m]"), "claude-opus-5-5")
        XCTAssertEqual(ModelRouting.modelRuleKey(#"["openai","gpt-6.1-sol"]"#), "gpt-6-1-sol")
        XCTAssertEqual(ModelRouting.modelRuleKey("qwen3.7-max"), "qwen3-7-max")
    }

    func testNothingListedAndNothingRanIsEmpty() {
        XCTAssertTrue(ModelRouting.sections([], []).isEmpty)
    }

    func testTheRowValueSaysHowRoutingRunsNow() throws {
        func prefs(_ json: String) throws -> UserPreferences {
            try JSONDecoder().decode(UserPreferences.self, from: Data(json.utf8))
        }
        XCTAssertEqual(ModelRouting.rowValue(nil), "Balance")
        XCTAssertEqual(ModelRouting.rowValue(try prefs("{}")), "Balance")
        XCTAssertEqual(ModelRouting.rowValue(try prefs(#"{"optimizeFor":"cost"}"#)), "Cost")
        XCTAssertEqual(ModelRouting.rowValue(try prefs(#"{"modelRouting":false,"optimizeFor":"cost"}"#)), "Off")
    }

    func testFigures() {
        XCTAssertEqual(ModelRouting.percent(1, 2), 50)
        XCTAssertEqual(ModelRouting.percent(1, 8), 13, "half up, as Math.round")
        XCTAssertNil(ModelRouting.percent(1, 0))
        XCTAssertEqual(ModelRouting.costText(0), "$0.00")
        XCTAssertEqual(ModelRouting.plural(1, "run"), "1 run")
        XCTAssertEqual(ModelRouting.plural(2, "run"), "2 runs")
    }

    // MARK: the web's words

    private func web(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
                    .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            }
            dir = dir.deletingLastPathComponent()
        }
        XCTFail("\(relative) was not found above this test file; if the web half moved, move this check with it")
        throw CocoaError(.fileNoSuchFile)
    }

    private func assertSays(_ source: String, _ literal: String, in file: String, line: UInt = #line) {
        XCTAssertTrue(source.contains(literal), "\(file) no longer says \(literal)", line: line)
    }

    /// The line over the tabs (web `quotaPaceSentence`): one run and its own words, none or several in the plural,
    /// and no period on All time. The web draws it at zero too, once the task runs' report is read.
    func testTheQuotaPaceSentenceIsTheWebs() throws {
        let zh = OrbitL10n(.zhHans)
        func say(_ runs: Int, _ period: ModelRoutingPeriod) -> String {
            ModelRouting.quotaPaceSentence(runs: runs, period: period)
        }
        XCTAssertEqual(say(0, .last30), "0 task runs went to a subscription behind pace for its week or month, "
            + "ahead of their agent's own engine in the last 30 days, to spend quota that would otherwise reset unused.")
        XCTAssertEqual(say(1, .last7), "1 task run went to a subscription behind pace for its week or month, "
            + "ahead of its agent's own engine in the last 7 days, to spend quota that would otherwise reset unused.")
        XCTAssertEqual(say(3, .all), "3 task runs went to a subscription behind pace for its week or month, "
            + "ahead of their agent's own engine, to spend quota that would otherwise reset unused.")
        XCTAssertFalse(ModelRouting.quotaPaceSentence(runs: 2, period: .last30, l10n: zh).isEmpty)

        let logicPath = "src/web/src/lib/routingReport.ts"
        let logic = try web(logicPath)
        for key in [OrbitL10n.Settings.modelRoutingQuotaPace7d, OrbitL10n.Settings.modelRoutingQuotaPace30d, OrbitL10n.Settings.modelRoutingQuotaPaceAll] {
            assertSays(logic, "'\(key)'", in: logicPath)
            XCTAssertFalse(zh.t(key, ["count": .number(2)]).isEmpty)
        }
        let pagePath = "src/web/src/pages/settings/ModelRoutingPage.tsx"
        assertSays(try web(pagePath), "{taskReport.data && ( <p className=\"routing-report-totals routing-report-pace\">"
            + "{quotaPaceSentence(taskReport.data.quotaPaceRuns, period, t)}</p> )}", in: pagePath)
        assertSays(try web("src/web/src/api.ts"), "`/tasks/model-routing/report${query ? `?${query}` : ''}`", in: "api.ts")
    }

    /// Only the count is read from the task runs' report; the rest of it is the admin's.
    func testTheTaskReportReadsItsQuotaPaceCount() throws {
        let report = try JSONDecoder().decode(TaskRoutingReport.self,
                                              from: Data(#"{"shadow":[],"applied":[],"quotaPaceRuns":3}"#.utf8))
        XCTAssertEqual(report.quotaPaceRuns, 3)
    }

    func testTheWordsAreTheWebs() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let pagePath = "src/web/src/pages/settings/ModelRoutingPage.tsx"
        let page = try web(pagePath)
        let pageKeys: [(String, [String: OrbitL10n.Argument])] = [
            (OrbitL10n.Settings.pageModelRouting, [:]),
            (OrbitL10n.Settings.modelRoutingDescription, [:]),
            (OrbitL10n.Settings.modelRoutingSectionRouting, [:]),
            (OrbitL10n.Settings.modelRoutingSectionModels, [:]),
            (OrbitL10n.Settings.modelRoutingPeriod, [:]),
            (OrbitL10n.Settings.modelRoutingRoutedByTier, [:]),
            (OrbitL10n.Settings.modelRoutingCalledByName, [:]),
            (OrbitL10n.Settings.modelRoutingCalledByNameNote, [:]),
            (OrbitL10n.Settings.modelRoutingNotRouted, [:]),
            (OrbitL10n.Settings.modelRoutingNamed, [:]),
            (OrbitL10n.Settings.modelRoutingNoRuns, [:]),
            (OrbitL10n.Settings.modelRoutingColModel, [:]),
            (OrbitL10n.Settings.modelRoutingColTier, [:]),
            (OrbitL10n.Settings.modelRoutingColQuality, [:]),
            (OrbitL10n.Settings.modelRoutingColPrice, [:]),
            (OrbitL10n.Settings.modelRoutingColRanAt, [:]),
            (OrbitL10n.Settings.modelRoutingColRuns, [:]),
            (OrbitL10n.Settings.modelRoutingColDone, [:]),
            (OrbitL10n.Settings.modelRoutingColCost, [:]),
            (OrbitL10n.Settings.modelRoutingNoTierNoRuns, ["count": .number(2)]),
            (OrbitL10n.Settings.modelRoutingNoTierRoutedTimes, ["count": .number(2)]),
            (OrbitL10n.Settings.modelRoutingRunsAtOutside, ["count": .number(2), "at": .text("S"), "tiers": .text("M")]),
            (OrbitL10n.Settings.modelRoutingLoadFailed, ["reason": .text("boom")]),
            (OrbitL10n.Settings.modelRoutingRunsOutsideTier, ["count": .number(2)]),
            (OrbitL10n.Settings.modelRoutingAccountsCount, ["count": .number(2)]),
            (OrbitL10n.Settings.modelRoutingSubagentsFoot, [:]),
            (OrbitL10n.Settings.subagentsVaries, [:]),
            (OrbitL10n.Settings.subagentsQualityFoot, [:]),
            (OrbitL10n.Common.retry, [:]),
        ]
        for (key, args) in pageKeys {
            assertSays(page, "'\(key)'", in: pagePath)
            XCTAssertFalse(en.t(key, args).isEmpty)
            XCTAssertFalse(zh.t(key, args).isEmpty)
        }
        assertSays(page, "{prefs.modelRouting !== false && (", in: pagePath)
        XCTAssertEqual(en.t(OrbitL10n.Settings.pageModelRouting), ModelRouting.title)
        XCTAssertEqual(en.t(OrbitL10n.Settings.modelRoutingDescription), ModelRouting.description)
        XCTAssertEqual(en.t(OrbitL10n.Settings.modelRoutingSubagentsFoot), ModelRouting.subagentsFoot)
        XCTAssertEqual(en.t(OrbitL10n.Settings.subagentsVaries), SubagentSettings.varies)

        let logicPath = "src/web/src/lib/routingReport.ts"
        let logic = try web(logicPath)
        for (period, key) in [
            (ModelRoutingPeriod.last7, OrbitL10n.Settings.modelRoutingPeriod7d),
            (.last30, OrbitL10n.Settings.modelRoutingPeriod30d),
            (.all, OrbitL10n.Settings.modelRoutingPeriodAll),
        ] {
            assertSays(logic, "labelKey: '\(key)'", in: logicPath)
            XCTAssertEqual(en.t(key), period.label)
            XCTAssertFalse(zh.t(key).isEmpty)
        }
        assertSays(logic, "DEFAULT_REPORT_PERIOD: ReportPeriod = '\(ModelRoutingPeriod.default.rawValue)'", in: logicPath)
        for key in [
            OrbitL10n.Settings.modelRoutingNoSubagents7d, OrbitL10n.Settings.modelRoutingNoSubagents30d, OrbitL10n.Settings.modelRoutingNoSubagentsAll,
            OrbitL10n.Settings.modelRoutingNamed, OrbitL10n.Settings.modelRoutingNotRouted,
            OrbitL10n.Settings.modelRoutingNoModel, OrbitL10n.Settings.modelRoutingSubagentsFoot,
        ] {
            assertSays(logic, "'\(key)'", in: logicPath)
            XCTAssertFalse(zh.t(key).isEmpty)
        }
        assertSays(logic, "return id.replace(/(\\d)\\.(?=\\d)/g, '$1-') || model;", in: logicPath)
        assertSays(logic, "byName = new Intl.Collator('en', { numeric: true", in: logicPath)

        let index = try web("src/web/src/pages/settings/settingsIndex.ts")
        assertSays(index, "label: '\(SettingsPage.modelRouting.title)'", in: "settingsIndex.ts")
        let menu = try web("src/web/src/components/TasksSidePanel.tsx")
        assertSays(menu, "modelRouting === false ? t('common.off') : t( me.data?.preferences?.optimizeFor === 'cost' ? 'settings.optimizeCost' : me.data?.preferences?.optimizeFor === 'intelligence' ? 'settings.optimizeIntelligence' : 'settings.optimizeBalance', )",
                   in: "TasksSidePanel.tsx")
        XCTAssertEqual(en.t(OrbitL10n.Common.off), ModelRouting.off)
    }
}

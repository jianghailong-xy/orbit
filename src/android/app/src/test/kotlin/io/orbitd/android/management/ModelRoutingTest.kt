package io.orbitd.android.management

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Settings
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.time.Instant

/** Model routing's rules with no view in them (web `lib/routingReport.ts`, `lib/subagentTiers.ts`): the report's rows joined to the
 *  tier list in their sections, and every word and figure a row says — each word a literal of the web page it was ported from. */
class ModelRoutingTest {
    private val providers = Subagents.decode(Json.parseToJsonElement(SubagentFixtures.TIERS))
    private val groups = ModelRouting.decode(Json.parseToJsonElement(SubagentFixtures.REPORT))
    private val sections = ModelRouting.sections(providers, groups)
    private fun row(list: List<RoutingModelBlock>, model: String) = list.single { it.modelLabel == model }

    @Test fun theReportDecodesAndANonReportReadsAsNone() {
        assertEquals(7, groups.size)
        assertEquals(SubagentReportGroup("L", "claude", "Claude", "claude-opus-5-5", "claude-opus-5-5", 5, 2, 4, 3, 0.0, 1, 0), groups[2])
        assertEquals(emptyList<SubagentReportGroup>(), ModelRouting.decode(JsonArray(emptyList())))
        assertEquals(emptyList<SubagentReportGroup>(), ModelRouting.decode(Json.parseToJsonElement("""{"subagents":[{"runs":1}]}""")))
    }

    @Test fun modelsGoInTheirSectionsByName() {
        // Every model with a tier, and every model routed at one, by name as web's blocks are.
        assertEquals(listOf("claude-opus-5-5", "claude-sonnet-5-5", "deepseek-chat", "gpt-5.6-sol", "old-model", "qwen-coder"),
            sections.tiered.map { it.modelLabel })
        assertEquals(listOf("claude-sonnet-5-5"), sections.named.map { it.modelLabel })
        assertEquals(listOf("gpt-5.6-sol"), sections.notRouted.map { it.modelLabel })
        assertEquals(emptyList<RoutingModelBlock>(), sections.idle)
        // Joined on provider slug and model id: the tier list's model and provider, its label over the report's.
        val deepseek = row(sections.tiered, "deepseek-chat")
        assertEquals(listOf("S", "M"), deepseek.single!!.model!!.levels)
        assertEquals("DeepSeek", ModelRouting.accountsText(deepseek))
        assertEquals(RunFigures(4, 4, 3, 0.42, 0), deepseek.figures.copy(costUsd = Math.round(deepseek.figures.costUsd * 100) / 100.0))
        assertEquals(listOf("S" to false, "L" to true), deepseek.tiers.map { it.tier to it.outside })
        assertEquals(1, deepseek.outsideRuns)
        // A model the list no longer has: no tier, quality or price, and never outside its tier.
        val gone = row(sections.tiered, "old-model")
        assertNull(gone.single!!.model); assertNull(gone.single!!.provider)
        assertEquals("Old key", ModelRouting.accountsText(gone))
        assertEquals("—", ModelRouting.blockTierText(gone))
        assertEquals("—", ModelRouting.blockPriceText(gone))
        assertEquals(0, gone.outsideRuns)
        // No tier at all: every routed run is outside.
        assertEquals(2, row(sections.tiered, "qwen-coder").outsideRuns)
    }

    @Test fun aModelWithNoTierAndNoRunsIsFoldedAway() {
        val idle = ModelRouting.sections(providers, emptyList())
        assertEquals(listOf("qwen-coder"), idle.idle.map { it.modelLabel })
        assertEquals(listOf("claude-opus-5-5", "claude-sonnet-5-5", "deepseek-chat", "gpt-5.6-sol"), idle.tiered.map { it.modelLabel })
        assertEquals("▸ No tier, no runs · 1 model", ModelRouting.idleFold(1, open = false))
        assertEquals("▾ No tier, no runs · 3 models", ModelRouting.idleFold(3, open = true))
        // Called by name only: not idle, and not tiered either.
        val named = ModelRouting.sections(providers, groups.filter { it.model == "qwen-coder" }.map { it.copy(tier = "named") })
        assertEquals(emptyList<RoutingModelBlock>(), named.idle)
        assertEquals(listOf("qwen-coder"), named.named.map { it.modelLabel })
        assertFalse(named.tiered.any { it.modelLabel == "qwen-coder" })
    }

    @Test fun eachRowSaysRanAtRunsDoneAndCost() {
        val deepseek = row(sections.tiered, "deepseek-chat")
        assertEquals("S 3 · L 1 ⚑", ModelRouting.ranAtText(deepseek, RanAt.TIERS))
        assertEquals("Ran at S 3, L 1 (outside its tier)", ModelRouting.ranAtDescription(deepseek, RanAt.TIERS))
        assertEquals("Ran at S 3, L 1 (outside its tier), Runs 4, Done 75%, Cost $0.42", ModelRouting.figuresDescription(deepseek, RanAt.TIERS))
        assertEquals("75%", ModelRouting.doneText(deepseek))
        assertEquals("$0.42", ModelRouting.costCell(deepseek))
        val idle = row(sections.tiered, "claude-sonnet-5-5")
        assertEquals("No runs", ModelRouting.ranAtText(idle, RanAt.TIERS))
        assertEquals("—", ModelRouting.doneText(idle))
        assertEquals("—", ModelRouting.costCell(idle))
        assertEquals("Named", ModelRouting.ranAtText(row(sections.named, "claude-sonnet-5-5"), RanAt.NAMED))
        val notRouted = row(sections.notRouted, "gpt-5.6-sol")
        assertEquals("Not routed", ModelRouting.ranAtText(notRouted, RanAt.NOT_ROUTED))
        assertEquals("—", ModelRouting.doneText(notRouted))
        assertEquals("$0.00", ModelRouting.costCell(notRouted))
    }

    @Test fun theFlagSaysWhichRunsWereOutsideTheModelsTiers() {
        assertEquals("1 run at L, outside S · M", ModelRouting.flag(row(sections.tiered, "deepseek-chat")))
        assertEquals("No tier set, but routed 2 times", ModelRouting.flag(row(sections.tiered, "qwen-coder")))
        assertNull(ModelRouting.flag(row(sections.tiered, "claude-opus-5-5")))
        assertNull(ModelRouting.flag(row(sections.tiered, "old-model")))
        val once = ModelRouting.sections(providers, groups.filter { it.model == "qwen-coder" }.map { it.copy(runs = 1) })
        assertEquals("No tier set, but routed 1 time", ModelRouting.flag(once.tiered.single { it.modelLabel == "qwen-coder" }))
        // Outside at two tiers of a model set to every other: `tierText` names what it is set to.
        val two = ModelRouting.sections(providers, listOf("L", "XL").map { groups[0].copy(tier = it, runs = 2) })
        assertEquals("4 runs at L · XL, outside S · M", ModelRouting.flag(two.tiered.single { it.modelLabel == "deepseek-chat" }))
    }

    /** One model on several accounts is one block (web `blocks`): named by its vendor name, its accounts most runs first, their runs
     *  summed; it reads "N accounts", Tier and Price Varies where they differ, and the flag says how many runs went outside, each
     *  account its own when opened. A report row the tier list no longer has joins its model by the id's rule key. */
    @Test fun oneModelOnSeveralAccountsIsOneBlockWithItsRunsSummed() {
        val listed = Subagents.decode(Json.parseToJsonElement(SubagentFixtures.ROUTING))
        val report = ModelRouting.decode(Json.parseToJsonElement(SubagentFixtures.ROUTING_REPORT))
        val routed = ModelRouting.sections(listed, report)
        assertEquals(listOf("Claude Opus 5.5", "Claude Sonnet 5.5", "DeepSeek V4.1 Flash", "GPT-6.1 Sol", "GPT-6.2 Sol", "Kimi K3"),
            routed.tiered.map { it.modelLabel })
        val sonnet = row(routed.tiered, "Claude Sonnet 5.5")
        assertEquals(listOf("claude", "antigravity", "anthropic"), sonnet.accounts.map { it.provider!!.slug })
        assertEquals("3 accounts", ModelRouting.accountsText(sonnet))
        assertEquals("S · M", ModelRouting.blockTierText(sonnet))
        assertEquals(Subagents.VARIES, ModelRouting.blockPriceText(sonnet))
        assertEquals("S 5 · M 9 · L 1 ⚑", ModelRouting.ranAtText(sonnet, RanAt.TIERS))
        assertEquals("1 run outside its tier", ModelRouting.flag(sonnet))
        assertEquals("1 run at L, outside S · M", ModelRouting.flag(sonnet.accounts[2]))
        assertNull(ModelRouting.flag(sonnet.accounts[0]))
        assertEquals("Ran at S 5, M 9, L 1 (outside its tier), Runs 15, Done 87%, Cost $0.20", ModelRouting.figuresDescription(sonnet, RanAt.TIERS))
        assertEquals("Ran at M 9, Runs 9, Done 89%, Cost $0.00", ModelRouting.figuresDescription(sonnet.accounts[0], RanAt.TIERS))
        // Qwen3.7 Max has no tier and ran nothing: folded away. Kimi K3 is tiered on both its accounts and called by name on one.
        assertEquals(listOf("Qwen3.7 Max"), routed.idle.map { it.modelLabel })
        assertEquals(listOf("Kimi K3"), routed.named.map { it.modelLabel })
        assertEquals(listOf("GPT-6.1 Sol"), routed.notRouted.map { it.modelLabel })
        // An old key's row the tier list does not have: still GPT-6.2 Sol's, by its rule key.
        val sol = ModelRouting.sections(listed, listOf(SubagentReportGroup("M", "old-key", "Old key", "GPT-6.2-Sol", "gpt-6.2-sol", 1, 0, 1, 1, 0.0, 0, 0)))
        assertEquals(listOf(null, "codex", "codex-pool"), row(sol.tiered, "GPT-6.2 Sol").accounts.map { it.provider?.slug })
    }

    /** An account with no tier and no runs, of a model another account has a tier for, is one of that model's accounts under Routed by
     *  tier, not a model folded away (web: "listed with it here rather than folded away"). */
    @Test fun anIdleAccountOfATieredModelJoinsItsBlock() {
        val listed = Subagents.decode(Json.parseToJsonElement(SubagentFixtures.ROUTING.replace(
            """"model":"kimi-k3","levels":["S"]""", """"model":"kimi-k3","levels":[]""")))
        val k3 = row(ModelRouting.sections(listed, emptyList()).tiered, "Kimi K3")
        assertEquals(listOf("kimi", "youdao"), k3.accounts.map { it.provider!!.slug })
        assertEquals(Subagents.VARIES, ModelRouting.blockTierText(k3))
    }

    @Test fun theRuleKeyIsTheServers() {
        assertEquals("gpt-6-2-sol", ModelRouting.modelRuleKey("gpt-6.2-sol"))
        assertEquals("k3", ModelRouting.modelRuleKey("kimi-code/K3"))
        assertEquals("claude-opus-5-5", ModelRouting.modelRuleKey("claude-opus-5-5[1m]"))
        assertEquals("gpt-6-1-sol", ModelRouting.modelRuleKey("""["openai","gpt-6.1-sol"]"""))
        assertEquals("qwen3-7-max", ModelRouting.modelRuleKey("qwen3.7-max"))
    }

    @Test fun theTotalsLineSaysWhatTheWebsSays() {
        assertEquals("15 runs, 2 of them workflow calls · 77% done · $0.48 · 1 moved on · 8% without a size" to "2 models ran outside their tiers",
            ModelRouting.totals(groups, sections, ReportPeriod.MONTH))
        val one = groups.take(1)
        assertEquals("3 runs · 67% done · $0.12 · 0 moved on · 33% without a size" to null,
            ModelRouting.totals(one, ModelRouting.sections(providers, one), ReportPeriod.MONTH))
        assertEquals("No SubAgents ran yet." to null, ModelRouting.totals(emptyList(), sections, ReportPeriod.ALL))
    }

    @Test fun figuresAndThePeriodsWords() {
        assertEquals("1 run", ModelRouting.plural(1, "run"))
        assertEquals("2 runs", ModelRouting.plural(2, "run"))
        assertEquals("0 models", ModelRouting.plural(0, "model"))
        assertEquals("$0.00", ModelRouting.costText(0.0))
        assertEquals("$1.25", ModelRouting.costText(1.249))
        assertEquals(75, ModelRouting.percent(3, 4))
        assertEquals(67, ModelRouting.percent(2, 3))
        assertEquals(50, ModelRouting.percent(1, 2))
        // JavaScript's Math.round: half rounds up.
        assertEquals(13, ModelRouting.percent(1, 8))
        assertNull(ModelRouting.percent(0, 0))
        assertEquals(listOf("Last 7 days", "Last 30 days", "All time"), ReportPeriod.entries.map { it.label })
        assertEquals(ReportPeriod.MONTH, ReportPeriod.DEFAULT)
        val now = Instant.parse("2026-11-22T12:00:00Z").toEpochMilli()
        assertEquals("2026-11-15T12:00:00Z", ModelRouting.since(ReportPeriod.WEEK, now))
        assertEquals("2026-10-23T12:00:00Z", ModelRouting.since(ReportPeriod.MONTH, now))
        assertNull(ModelRouting.since(ReportPeriod.ALL, now))
        assertEquals("No SubAgents ran in the last 30 days.", ModelRouting.noneRan(ReportPeriod.MONTH))
        assertEquals("No SubAgents ran in the last 7 days.", ModelRouting.noneRan(ReportPeriod.WEEK))
        assertEquals("No SubAgents ran yet.", ModelRouting.noneRan(ReportPeriod.ALL))
        assertEquals("Couldn’t load the report: boom", ModelRouting.loadFailed("boom"))
    }

    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }.first { File(it, "src/web/src").isDirectory }
    /** A TypeScript file with its string concatenations joined and its escaped quotes read, so a sentence split over lines is one. */
    private fun web(path: String) = File(root, path).also { assertTrue("$path is gone", it.isFile) }.readText()
        .replace(Regex("""['"]\s*\+\s*['"]"""), "").replace("\\'", "'")

    @Test fun everyWordIsTheWebPagesOwn() {
        val en = OrbitL10n(UiLanguage.EN)
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val page = web("src/web/src/pages/settings/ModelRoutingPage.tsx")
        val report = web("src/web/src/lib/routingReport.ts")
        val tiers = web("src/web/src/lib/subagentTiers.ts")
        fun says(source: String, file: String, literal: String) = assertTrue("$file no longer says $literal", source.contains(literal))
        val pageKeys: List<Pair<String, Map<String, Any>>> = listOf(
            Settings.pageModelRouting to emptyMap(),
            Settings.modelRoutingDescription to emptyMap(),
            Settings.modelRoutingSectionRouting to emptyMap(),
            Settings.modelRoutingSectionModels to emptyMap(),
            Settings.modelRoutingPeriod to emptyMap(),
            Settings.modelRoutingRoutedByTier to emptyMap(),
            Settings.modelRoutingCalledByName to emptyMap(),
            Settings.modelRoutingCalledByNameNote to emptyMap(),
            Settings.modelRoutingNotRouted to emptyMap(),
            Settings.modelRoutingNamed to emptyMap(),
            Settings.modelRoutingNoRuns to emptyMap(),
            Settings.modelRoutingColModel to emptyMap(),
            Settings.modelRoutingColTier to emptyMap(),
            Settings.modelRoutingColQuality to emptyMap(),
            Settings.modelRoutingColPrice to emptyMap(),
            Settings.modelRoutingColRanAt to emptyMap(),
            Settings.modelRoutingColRuns to emptyMap(),
            Settings.modelRoutingColDone to emptyMap(),
            Settings.modelRoutingColCost to emptyMap(),
            Settings.modelRoutingLoadFailed to mapOf("reason" to "boom"),
            Common.retry to emptyMap(),
            Settings.modelRoutingNoTierNoRuns to mapOf("count" to 2),
            Settings.modelRoutingNoTierRoutedTimes to mapOf("count" to 2),
            Settings.modelRoutingRunsAtOutside to mapOf("count" to 2, "at" to "S", "tiers" to "M"),
            Settings.modelRoutingBarSegmentOutside to mapOf("tier" to "S", "runs" to 2),
            Settings.modelRoutingSubagentsFoot to emptyMap(),
            Settings.subagentsQualityFoot to emptyMap(),
            Settings.subagentsVaries to emptyMap(),
            Settings.modelRoutingAccountsCount to mapOf("count" to 2),
            Settings.modelRoutingRunsOutsideTier to mapOf("count" to 2),
            Settings.modelRoutingWorkflowCallsOfThem to mapOf("count" to 2),
            Settings.modelRoutingMovedOnCount to mapOf("count" to 1),
            Settings.modelRoutingWithoutSizePercent to mapOf("percent" to 20),
            Settings.modelRoutingModelsOutsideTier to mapOf("count" to 2),
        )
        pageKeys.forEach { (key, args) ->
            says(page, "ModelRoutingPage.tsx", "'$key'")
            assertTrue("en $key blank", en.t(key, args).isNotBlank())
            assertTrue("zh-Hans $key blank", zh.t(key, args).isNotBlank())
        }
        assertEquals(en.t(Settings.pageModelRouting), ModelRouting.TITLE)
        assertEquals(en.t(Settings.modelRoutingDescription), ModelRouting.DESCRIPTION)
        assertEquals(en.t(Settings.modelRoutingSubagentsFoot), ModelRouting.SUBAGENTS_FOOT)
        assertEquals(en.t(Settings.subagentsQualityFoot), Subagents.QUALITY_FOOTER)
        assertEquals(en.t(Settings.subagentsVaries), Subagents.VARIES)
        ReportPeriod.entries.forEach {
            says(report, "routingReport.ts", "labelKey: '${it.labelKey}'")
            assertEquals(en.t(it.labelKey), it.label)
            assertTrue(zh.t(it.labelKey).isNotBlank())
        }
        listOf(
            Settings.modelRoutingSubagentsFoot,
            Settings.modelRoutingNoSubagents7d,
            Settings.modelRoutingNoSubagents30d,
            Settings.modelRoutingNoSubagentsAll,
            Settings.modelRoutingNoModel,
        ).forEach { key ->
            says(report, "routingReport.ts", "'$key'")
            assertTrue(zh.t(key).isNotBlank())
        }
        says(tiers, "subagentTiers.ts", "'${Settings.subagentsQualityFoot}'")
        says(report, "routingReport.ts", "DEFAULT_REPORT_PERIOD: ReportPeriod = '30d'")
        says(report, "routingReport.ts", "return id.replace(/(\\d)\\.(?=\\d)/g, '$1-') || model;")
        says(report, "routingReport.ts", "new Intl.Collator('en', { numeric: true")
    }
}

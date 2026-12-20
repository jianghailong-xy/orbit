package io.orbitd.android.management

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.core.auth.AuthState
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** The tiers the fixtures serve: the mock's five models (docs/mocks/subagent/05.png) and a pool with no models of its own. */
internal object SubagentFixtures {
    /** Model routing as production has it, for the screenshots: models on several accounts, one rated, one never run. */
    val ROUTING = """{"providers":[
        {"slug":"claude","label":"Claude Code","kind":"builtin","providerId":null,"billing":"subscription","models":[{"model":"claude-opus-5-5","levels":["L","XL"],"source":"catalogue","editable":false,"outputPricePerMTok":null,"quality":{"subagent":{"averageRating":null,"ratedCount":0,"runCount":16,"raters":[]},"tasks":{"firstPassRate":0.75,"firstPassTaskCount":1320,"completedTaskCount":1760}},"identity":{"key":"claude-opus-5-5","name":"Claude Opus 5.5"}},{"model":"claude-sonnet-5-5","levels":["S","M"],"source":"catalogue","editable":false,"outputPricePerMTok":null,"quality":{"subagent":{"averageRating":null,"ratedCount":0,"runCount":37,"raters":[]},"tasks":{"firstPassRate":0.48,"firstPassTaskCount":45,"completedTaskCount":93}},"identity":{"key":"claude-sonnet-5-5","name":"Claude Sonnet 5.5"}}]},
        {"slug":"antigravity","label":"Antigravity CLI","kind":"builtin","providerId":null,"billing":"subscription","models":[{"model":"claude-sonnet-5-5","levels":["S","M"],"source":"catalogue","editable":false,"outputPricePerMTok":null,"quality":{"subagent":{"averageRating":null,"ratedCount":0,"runCount":37,"raters":[]},"tasks":{"firstPassRate":0.48,"firstPassTaskCount":45,"completedTaskCount":93}},"identity":{"key":"claude-sonnet-5-5","name":"Claude Sonnet 5.5"}}]},
        {"slug":"codex","label":"Codex","kind":"builtin","providerId":null,"billing":"subscription","models":[{"model":"gpt-6.2-sol","levels":["S","M","L","XL"],"source":"catalogue","editable":false,"outputPricePerMTok":null,"quality":{"subagent":{"averageRating":null,"ratedCount":0,"runCount":56,"raters":[]},"tasks":{"firstPassRate":0.69,"firstPassTaskCount":11,"completedTaskCount":16}},"identity":{"key":"gpt-6-2-sol","name":"GPT-6.2 Sol"}},{"model":"gpt-6.1-sol","levels":["S"],"source":"catalogue","editable":false,"outputPricePerMTok":null,"quality":{"subagent":{"averageRating":null,"ratedCount":0,"runCount":27,"raters":[]},"tasks":{"firstPassRate":0.62,"firstPassTaskCount":95,"completedTaskCount":154}},"identity":{"key":"gpt-6-1-sol","name":"GPT-6.1 Sol"}}]},
        {"slug":"codex-pool","label":"Codex Pool","kind":"pool","providerId":null,"billing":"subscription","models":[{"model":"gpt-6.2-sol","levels":["S","M","L","XL"],"source":"catalogue","editable":false,"outputPricePerMTok":null,"quality":{"subagent":{"averageRating":null,"ratedCount":0,"runCount":56,"raters":[]},"tasks":{"firstPassRate":0.69,"firstPassTaskCount":11,"completedTaskCount":16}},"identity":{"key":"gpt-6-2-sol","name":"GPT-6.2 Sol"}}]},
        {"slug":"kimi","label":"Kimi Code","kind":"builtin","providerId":null,"billing":"subscription","models":[{"model":"kimi-code/k3","levels":["S","M"],"source":"catalogue","editable":false,"outputPricePerMTok":null,"quality":{"subagent":{"averageRating":null,"ratedCount":0,"runCount":123,"raters":[]},"tasks":{"firstPassRate":null,"firstPassTaskCount":0,"completedTaskCount":4}},"identity":{"key":"k3","name":"Kimi K3"}}]},
        {"slug":"deepseek","label":"DeepSeek","kind":"key","providerId":"p-ds","billing":"key","models":[{"model":"deepseek-flash","levels":["S"],"source":"catalogue","editable":false,"outputPricePerMTok":0.6,"quality":{"subagent":{"averageRating":4.7,"ratedCount":8,"runCount":20,"raters":[]},"tasks":{"firstPassRate":0.81,"firstPassTaskCount":673,"completedTaskCount":831}},"identity":{"key":"deepseek-v41-flash-1017","name":"DeepSeek V4.1 Flash"}}]},
        {"slug":"youdao","label":"Youdao LLM Gateway","kind":"key","providerId":"p-yd","billing":"key","models":[{"model":"deepseek-flash","levels":["S"],"source":"catalogue","editable":false,"outputPricePerMTok":null,"quality":{"subagent":{"averageRating":4.7,"ratedCount":8,"runCount":20,"raters":[]},"tasks":{"firstPassRate":0.81,"firstPassTaskCount":673,"completedTaskCount":831}},"identity":{"key":"deepseek-v41-flash-1017","name":"DeepSeek V4.1 Flash"}},{"model":"kimi-k3","levels":["S"],"source":"catalogue","editable":false,"outputPricePerMTok":null,"quality":{"subagent":{"averageRating":null,"ratedCount":0,"runCount":123,"raters":[]},"tasks":{"firstPassRate":null,"firstPassTaskCount":0,"completedTaskCount":4}},"identity":{"key":"k3","name":"Kimi K3"}},{"model":"qwen3.7-max","levels":[],"source":"catalogue","editable":false,"outputPricePerMTok":null,"quality":{"subagent":{"averageRating":null,"ratedCount":0,"runCount":0,"raters":[]},"tasks":{"firstPassRate":null,"firstPassTaskCount":0,"completedTaskCount":0}},"identity":{"key":"qwen3-7-max","name":"Qwen3.7 Max"}}]},
        {"slug":"anthropic","label":"Personal@Claude","kind":"key","providerId":"p-a1","billing":"key","models":[{"model":"claude-opus-5-5","levels":["L","XL"],"source":"catalogue","editable":false,"outputPricePerMTok":10,"quality":{"subagent":{"averageRating":null,"ratedCount":0,"runCount":16,"raters":[]},"tasks":{"firstPassRate":0.75,"firstPassTaskCount":1320,"completedTaskCount":1760}},"identity":{"key":"claude-opus-5-5","name":"Claude Opus 5.5"}},{"model":"claude-sonnet-5-5","levels":["S","M"],"source":"catalogue","editable":false,"outputPricePerMTok":10,"quality":{"subagent":{"averageRating":null,"ratedCount":0,"runCount":37,"raters":[]},"tasks":{"firstPassRate":0.48,"firstPassTaskCount":45,"completedTaskCount":93}},"identity":{"key":"claude-sonnet-5-5","name":"Claude Sonnet 5.5"}}]},
        {"slug":"anthropic-2","label":"Team@Claude","kind":"key","providerId":"p-a2","billing":"key","models":[{"model":"claude-opus-5-5","levels":["L","XL"],"source":"catalogue","editable":false,"outputPricePerMTok":10,"quality":{"subagent":{"averageRating":null,"ratedCount":0,"runCount":16,"raters":[]},"tasks":{"firstPassRate":0.75,"firstPassTaskCount":1320,"completedTaskCount":1760}},"identity":{"key":"claude-opus-5-5","name":"Claude Opus 5.5"}}]}]}"""
    /** Model routing's report over [ROUTING], in the shape `GET tasks/model-routing/report/subagents` answers: Claude Opus 5.5 on four
     *  accounts, one of them once outside its tiers; Claude Sonnet 5.5 on three, one once at L; DeepSeek V4.1 Flash on two; Kimi K3 called
     *  by name; GPT-6.1 Sol not routed; Qwen3.7 Max never run. */
    val ROUTING_REPORT = """{"subagents":[
        {"tier":"L","provider":"claude","providerLabel":"Claude Code","model":"claude-opus-5-5","modelLabel":"Claude Opus 5.5","runs":12,"workflowCalls":2,"ended":11,"done":10,"costUsd":0,"movedOn":0,"noSize":0},
        {"tier":"XL","provider":"claude","providerLabel":"Claude Code","model":"claude-opus-5-5","modelLabel":"Claude Opus 5.5","runs":3,"workflowCalls":0,"ended":3,"done":3,"costUsd":0,"movedOn":0,"noSize":0},
        {"tier":"L","provider":"anthropic","providerLabel":"Personal@Claude","model":"claude-opus-5-5","modelLabel":"Claude Opus 5.5","runs":4,"workflowCalls":0,"ended":4,"done":3,"costUsd":2.4,"movedOn":1,"noSize":0},
        {"tier":"S","provider":"anthropic-2","providerLabel":"Team@Claude","model":"claude-opus-5-5","modelLabel":"Claude Opus 5.5","runs":2,"workflowCalls":0,"ended":2,"done":1,"costUsd":0.35,"movedOn":0,"noSize":0},
        {"tier":"M","provider":"claude","providerLabel":"Claude Code","model":"claude-sonnet-5-5","modelLabel":"Claude Sonnet 5.5","runs":9,"workflowCalls":0,"ended":9,"done":8,"costUsd":0,"movedOn":0,"noSize":2},
        {"tier":"S","provider":"antigravity","providerLabel":"Antigravity CLI","model":"claude-sonnet-5-5","modelLabel":"Claude Sonnet 5.5","runs":5,"workflowCalls":0,"ended":5,"done":4,"costUsd":0,"movedOn":0,"noSize":0},
        {"tier":"L","provider":"anthropic","providerLabel":"Personal@Claude","model":"claude-sonnet-5-5","modelLabel":"Claude Sonnet 5.5","runs":1,"workflowCalls":0,"ended":1,"done":1,"costUsd":0.2,"movedOn":0,"noSize":0},
        {"tier":"S","provider":"deepseek","providerLabel":"DeepSeek","model":"deepseek-flash","modelLabel":"DeepSeek V4.1 Flash","runs":14,"workflowCalls":0,"ended":13,"done":12,"costUsd":0.61,"movedOn":0,"noSize":0},
        {"tier":"S","provider":"youdao","providerLabel":"Youdao LLM Gateway","model":"deepseek-flash","modelLabel":"DeepSeek V4.1 Flash","runs":6,"workflowCalls":0,"ended":6,"done":5,"costUsd":0,"movedOn":0,"noSize":0},
        {"tier":"M","provider":"codex","providerLabel":"Codex","model":"gpt-6.2-sol","modelLabel":"GPT-6.2 Sol","runs":7,"workflowCalls":0,"ended":7,"done":6,"costUsd":0,"movedOn":0,"noSize":0},
        {"tier":"named","provider":"kimi","providerLabel":"Kimi Code","model":"kimi-code/k3","modelLabel":"Kimi K3","runs":3,"workflowCalls":0,"ended":3,"done":3,"costUsd":0,"movedOn":0,"noSize":0},
        {"tier":"not-routed","provider":"codex","providerLabel":"Codex","model":"gpt-6.1-sol","modelLabel":"GPT-6.1 Sol","runs":2,"workflowCalls":0,"ended":2,"done":1,"costUsd":0,"movedOn":0,"noSize":0}],
      "workflows":[]}"""
    /** Models the server names across providers: Kimi K3 on two accounts, three GPT Sols on one each. */
    val BLOCKS = """{"providers":[
        {"slug":"kimi","label":"Kimi Code","kind":"builtin","providerId":null,"billing":"subscription",
          "models":[{"model":"kimi-code/k3","levels":["S","M"],"source":"catalogue","editable":true,"identity":{"key":"k3","name":"Kimi K3"}},
                    {"model":"gpt-6.2-sol","levels":["S"],"source":"catalogue","editable":true,"identity":{"key":"gpt-6-2-sol","name":"GPT-6.2 Sol"}}]},
        {"slug":"codex","label":"Codex","kind":"builtin","providerId":null,"billing":"subscription",
          "models":[{"model":"gpt-6.1-sol","levels":["S"],"source":"catalogue","editable":true,"identity":{"key":"gpt-6-1-sol","name":"GPT-6.1 Sol"}},
                    {"model":"gpt-5.6-sol","levels":["S"],"source":"catalogue","editable":true,"identity":{"key":"gpt-5-6-sol","name":"GPT-5.6 Sol"}}]},
        {"slug":"moonshot","label":"Kimi (Moonshot)","kind":"key","providerId":"${ManagementFixture.KEY_DEEPSEEK}","billing":"key",
          "models":[{"model":"kimi-k3","levels":["S"],"source":"catalogue","editable":false,"outputPricePerMTok":15,"identity":{"key":"k3","name":"Kimi K3"}}]}]}"""

    val TIERS = """{"providers":[
        {"slug":"deepseek","label":"DeepSeek","kind":"key","providerId":"${ManagementFixture.KEY_DEEPSEEK}","billing":"key",
          "models":[{"model":"deepseek-chat","levels":["S","M"],"source":"catalogue","editable":false,"outputPricePerMTok":0.6,
            "quality":{"subagent":{"averageRating":3.2,"ratedCount":14,"runCount":30,"raters":[
              {"engine":"claude","provider":"claude","model":"claude-opus-5-5","label":"Opus 5.5","count":10},
              {"engine":"codex","provider":"codex","model":"gpt-5.6-sol","label":null,"count":4}]},
              "tasks":{"firstPassRate":null,"firstPassTaskCount":0,"completedTaskCount":0}}}]},
        {"slug":"claude","label":"Claude","kind":"builtin","providerId":null,"billing":"subscription",
          "models":[{"model":"claude-sonnet-5-5","levels":["S","M"],"source":"catalogue","editable":false,"outputPricePerMTok":null,
              "quality":{"subagent":{"averageRating":null,"ratedCount":3,"runCount":12,"raters":[
                {"engine":"claude","provider":"claude","model":"claude-opus-5-5","label":"Opus 5.5","count":3}]},
                "tasks":{"firstPassRate":null,"firstPassTaskCount":5,"completedTaskCount":6}}},
            {"model":"claude-opus-5-5","levels":["L","XL"],"source":"catalogue","editable":false,"outputPricePerMTok":null,
              "quality":{"subagent":{"averageRating":4.4,"ratedCount":23,"runCount":41,"raters":[
                {"engine":"claude","provider":"claude","model":"claude-opus-5-5","label":"Opus 5.5","count":15},
                {"engine":"claude","provider":"claude","model":"claude-sonnet-5-5","label":"Sonnet 5.5","count":8}]},
                "tasks":{"firstPassRate":0.86,"firstPassTaskCount":45,"completedTaskCount":52}}}]},
        {"slug":"codex","label":"Codex","kind":"builtin","providerId":null,"billing":"subscription",
          "models":[{"model":"gpt-5.6-sol","levels":["S","M","L","XL"],"source":"catalogue","editable":false,"outputPricePerMTok":null}]},
        {"slug":"my-endpoint","label":"My endpoint","kind":"key","providerId":"${ManagementFixture.KEY_OPENAI}","billing":"key",
          "models":[{"model":"qwen-coder","levels":[],"source":null,"editable":true,"outputPricePerMTok":null}]},
        {"slug":"kimi","label":"Kimi","kind":"builtin","providerId":null,"billing":"subscription","models":[]},
        {"slug":"team-codex","label":"Team Codex","kind":"pool","providerId":null,"billing":"subscription","models":[]}]}"""

    /** A built-in engine's whole catalogue, every model the owner's to tier (board 2026-11-20): a family's tiers, grok-4.7 tiered by
     *  the owner, the rest Not set. */
    val BUILTIN = """{"providers":[
        {"slug":"cursor","label":"Cursor","kind":"builtin","providerId":null,"billing":"subscription",
          "models":[{"model":"claude-opus-5-6","levels":["L","XL"],"source":"catalogue","editable":true,"outputPricePerMTok":null},
            {"model":"composer-2.5","levels":["S"],"source":"catalogue","editable":true,"outputPricePerMTok":null},
            {"model":"grok-4.7","levels":["L"],"source":"owner","editable":true,"outputPricePerMTok":null},
            {"model":"kimi-k3","levels":[],"source":null,"editable":true,"outputPricePerMTok":null}]},
        {"slug":"my-endpoint","label":"My endpoint","kind":"key","providerId":"${ManagementFixture.KEY_OPENAI}","billing":"key",
          "models":[{"model":"qwen-coder","levels":["M"],"source":"owner","editable":true,"outputPricePerMTok":null}]}]}"""

    /** Model routing's report over [TIERS]: deepseek-chat routed at its S and once at L, outside its tiers; claude-opus-5-5 at L;
     *  qwen-coder, which has no tier, routed at M; claude-sonnet-5-5 called by name; gpt-5.6-sol not routed; and a removed key's
     *  model the tier list no longer has. */
    val REPORT = """{"subagents":[
        {"tier":"S","provider":"deepseek","providerLabel":"DeepSeek","model":"deepseek-chat","modelLabel":"deepseek-chat","runs":3,"workflowCalls":0,"ended":3,"done":2,"costUsd":0.12,"movedOn":0,"noSize":1},
        {"tier":"L","provider":"deepseek","providerLabel":"DeepSeek","model":"deepseek-chat","modelLabel":"deepseek-chat","runs":1,"workflowCalls":0,"ended":1,"done":1,"costUsd":0.3,"movedOn":0,"noSize":0},
        {"tier":"L","provider":"claude","providerLabel":"Claude","model":"claude-opus-5-5","modelLabel":"claude-opus-5-5","runs":5,"workflowCalls":2,"ended":4,"done":3,"costUsd":0,"movedOn":1,"noSize":0},
        {"tier":"M","provider":"my-endpoint","providerLabel":"My endpoint","model":"qwen-coder","modelLabel":"qwen-coder","runs":2,"workflowCalls":0,"ended":2,"done":1,"costUsd":0.05,"movedOn":0,"noSize":0},
        {"tier":"named","provider":"claude","providerLabel":"Claude","model":"claude-sonnet-5-5","modelLabel":"claude-sonnet-5-5","runs":2,"workflowCalls":0,"ended":2,"done":2,"costUsd":0,"movedOn":0,"noSize":0},
        {"tier":"not-routed","provider":"codex","providerLabel":"Codex","model":"gpt-5.6-sol","modelLabel":"gpt-5.6-sol","runs":1,"workflowCalls":0,"ended":0,"done":0,"costUsd":0,"movedOn":0,"noSize":0},
        {"tier":"S","provider":"gone","providerLabel":"Old key","model":"old-model","modelLabel":"old-model","runs":1,"workflowCalls":0,"ended":1,"done":1,"costUsd":0.01,"movedOn":0,"noSize":0}],
      "workflows":[]}"""

    /** Codex's catalogue with a later version that inherits its row's tiers: "S · M · Inherits GPT-5.6 Sol · Unmeasured", tiered
     *  like the row's own model; an untiered model stays Not set. */
    val INHERITED = """{"providers":[
        {"slug":"codex","label":"Codex","kind":"builtin","providerId":null,"billing":"subscription",
          "models":[{"model":"gpt-6.2-sol","levels":["S","M"],"source":"catalogue","editable":true,"outputPricePerMTok":null,"inheritedFrom":"GPT-5.6 Sol"},
            {"model":"gpt-5.6-sol","levels":["S","M"],"source":"catalogue","editable":true,"outputPricePerMTok":null},
            {"model":"gpt-6.1-sol","levels":[],"source":null,"editable":true,"outputPricePerMTok":null}]}]}"""
}

/** The SubAgents settings and the models' tiers on Model routing (docs/subagent-design.md §7): what is read, what is drawn, and what
 * is written. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = ManagementShellApplication::class, qualifiers = "w411dp-h2400dp")
class SubagentsTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()
    private val fixture = ManagementFixture

    @Before fun start() { fixture.reset(); fixture.subagentTiers = SubagentFixtures.TIERS; fixture.subagentBlocked = listOf("team-codex") }

    private fun api(): ManagementApi {
        val session = fixture.session()
        runBlocking { fixture.signIn(session) }
        return ManagementApi(session, (session.state.value as AuthState.SignedIn).handle)
    }
    /** The Workflows row, nested under SubAgents ("↳ Workflows"). */
    private val workflowsRow = hasText(Subagents.WORKFLOWS, substring = true) and isToggleable()
    private fun await(text: String) = compose.waitUntil(60_000) {
        compose.onAllNodesWithText(text, substring = true, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
    }
    /** Model routing, with the models that have no tier and no runs unfolded. */
    private fun routing(api: ManagementApi, unfold: Boolean = false) {
        compose.setContent { ModelRoutingPage(api, 0) }
        if (unfold) {
            compose.waitUntil(60_000) { compose.onAllNodesWithTag("model-routing-idle").fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithTag("model-routing-idle").performScrollTo().performClick()
        }
    }
    private fun written(prefix: String) = fixture.bodies.filter { it.startsWith(prefix) }
        .map { Json.parseToJsonElement(it.removePrefix(prefix).trim()).jsonObject }

    @Test fun theTiersResponseDecodesAndTheWorkspaceFieldsDefaultWhenAbsent() {
        val providers = Subagents.decode(Json.parseToJsonElement(SubagentFixtures.TIERS))
        assertEquals(listOf("deepseek", "claude", "codex", "my-endpoint", "kimi", "team-codex"), providers.map { it.slug })
        val deepseek = providers[0].models.single()
        assertEquals(SubagentTierModel("deepseek-chat", listOf("S", "M"), "catalogue", false, 0.6), deepseek.copy(quality = SubagentQuality.NONE))
        assertEquals(3.2, deepseek.quality.averageRating)
        assertEquals(listOf(10, 4), deepseek.quality.raters.map { it.count })
        assertEquals(ManagementFixture.KEY_OPENAI, providers[3].providerId)
        assertNull(providers[1].providerId)
        assertEquals("subscription", providers[1].billing)
        assertEquals(SubagentTierModel("qwen-coder", emptyList(), null, true, null), providers[3].models.single())
        assertEquals("pool", providers[5].kind)
        // Not an object (a server before the route answers 404 or a list): no providers, not a crash.
        assertEquals(emptyList<SubagentProvider>(), Subagents.decode(JsonArray(emptyList())))

        assertEquals(SubagentSettings(true, true), SubagentSettings.of(buildJsonObject { put("name", "a") }))
        assertEquals(SubagentSettings(false, false), SubagentSettings.of(buildJsonObject {
            put("subagentsEnabled", false); put("workflowsEnabled", false) }))
        assertEquals(listOf("kimi"), Subagents.blocked(Json.parseToJsonElement("""{"preferences":{"subagentBlockedProviders":["kimi"]}}""")))
        assertEquals(emptyList<String>(), Subagents.blocked(Json.parseToJsonElement("""{"preferences":{"theme":"system"}}""")))
    }

    @Test fun aRowDecodesWithAndWithoutInheritedFrom() {
        val (heir, own, untiered) = Subagents.decode(Json.parseToJsonElement(SubagentFixtures.INHERITED)).single().models
        assertEquals("GPT-5.6 Sol", heir.inheritedFrom)
        assertEquals("S · M · Inherits GPT-5.6 Sol · Unmeasured", Subagents.modelTierText(heir))
        // A row without the field (every other model, and every row of an older server) decodes with none.
        assertNull(own.inheritedFrom)
        assertEquals("S · M", Subagents.modelTierText(own))
        assertEquals("Not set", Subagents.modelTierText(untiered))
    }

    @Test fun tierPriceAndAllowedText() {
        assertEquals("Not set", Subagents.tierText(emptyList()))
        assertEquals("S–XL by effort", Subagents.tierText(listOf("S", "M", "L", "XL")))
        assertEquals("L · XL", Subagents.tierText(listOf("L", "XL")))
        assertEquals("M", Subagents.tierText(listOf("M")))
        val heir = SubagentTierModel("gpt-6.2-sol", listOf("S", "M"), "catalogue", true, null, "GPT-5.6 Sol")
        assertEquals("S · M · Inherits GPT-5.6 Sol · Unmeasured", Subagents.modelTierText(heir))
        assertEquals("S–XL by effort · Inherits GPT-5.6 Sol · Unmeasured", Subagents.modelTierText(heir.copy(levels = Subagents.LEVELS)))
        // A model tiered on its own, and one with no tier, read as before; nothing reads "Older" any more.
        assertEquals("S · M", Subagents.modelTierText(heir.copy(inheritedFrom = null)))
        assertEquals("Not set", Subagents.modelTierText(heir.copy(levels = emptyList(), inheritedFrom = null)))
        val model = SubagentTierModel("m", emptyList(), null, false, null)
        assertEquals("$0.60", Subagents.priceText(model.copy(outputPricePerMTok = 0.6), "key"))
        assertEquals("$15.00", Subagents.priceText(model.copy(outputPricePerMTok = 15.0), "subscription"))
        assertEquals("Subscription", Subagents.priceText(model, "subscription"))
        assertEquals("—", Subagents.priceText(model, "key"))
        val providers = Subagents.decode(Json.parseToJsonElement(SubagentFixtures.TIERS))
        assertEquals("6 of 6", Subagents.allowedLine(providers, emptyList()))
        assertEquals("5 of 6", Subagents.allowedLine(providers, listOf("team-codex", "gone")))
    }

    @Test fun workspacePatchSendsSubagentFieldsOnlyWhenTheyMoved() {
        val saved = buildJsonObject { put("name", "app") }
        assertEquals(buildJsonObject { put("name", "app"); put("effort", ""); put("enabled", true) },
            workspacePatch(saved, "app", "", "", "", true, SubagentSettings(true, true)))
        assertEquals(buildJsonObject { put("name", "app"); put("effort", ""); put("enabled", true); put("subagentsEnabled", false)
            put("workflowsEnabled", false) },
            workspacePatch(saved, "app", "", "", "", true, SubagentSettings(false, false)))
    }

    @Test fun theGroupsRowsSayTheMocksWordsAndSubAgentsSavesImmediately() {
        val api = api()
        compose.setContent { WorkspaceSettings(api, ManagementFixture.WORKSPACE, 0, {}, {}, {}) }
        await("5 of 6 enabled providers")
        listOf(Subagents.GROUP, Subagents.SWITCH_DETAIL, Subagents.WORKFLOWS, Subagents.WORKFLOWS_DETAIL, Subagents.PROVIDERS,
            Subagents.EDIT).forEach {
            assertTrue("$it is drawn", compose.onAllNodesWithText(it, substring = true, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty())
        }
        // Optimize For is the account's, on Settings › Providers › Model routing: the Agent's form draws and writes none of it.
        assertEquals(0, compose.onAllNodesWithText("Optimize For", useUnmergedTree = true).fetchSemanticsNodes().size)
        // Immediate save: no inline Cancel/Done bar on the workspace settings page (Q2 A).
        assertEquals(0, compose.onAllNodesWithText("Done", useUnmergedTree = true).fetchSemanticsNodes().size)
        val switch = hasText(Subagents.SWITCH_DETAIL) and isToggleable()
        compose.onNode(switch).assertIsOn()
        compose.onNode(workflowsRow).assertIsOn()

        compose.onNode(switch).performScrollTo().performClick()
        compose.waitUntil(60_000) { written("PATCH workspaces/${ManagementFixture.WORKSPACE}").isNotEmpty() }
        val patch = written("PATCH workspaces/${ManagementFixture.WORKSPACE}").single()
        assertEquals(JsonPrimitive(false), patch["subagentsEnabled"])
        assertTrue("no runner route", fixture.calls.none { it.contains("runner/") })
    }

    @Test fun theWorkflowsSwitchSavesImmediatelyAndFollowsSubAgents() {
        val api = api()
        compose.setContent { WorkspaceSettings(api, ManagementFixture.WORKSPACE, 0, {}, {}, {}) }
        await("5 of 6 enabled providers")
        val workflows = workflowsRow
        compose.onNode(workflows).performScrollTo().assertIsOn().assertIsEnabled().performClick()
        compose.onNode(workflows).assertIsOff()
        compose.waitUntil(60_000) { written("PATCH workspaces/${ManagementFixture.WORKSPACE}").size == 1 }
        assertEquals(JsonPrimitive(false), written("PATCH workspaces/${ManagementFixture.WORKSPACE}").first()["workflowsEnabled"])
        // SubAgents off takes Workflows with it, and it cannot be turned on while SubAgents is off.
        val switch = hasText(Subagents.SWITCH_DETAIL) and isToggleable()
        compose.onNode(switch).performScrollTo().performClick()
        // Under SubAgents, it says why it is off.
        compose.onNode(workflows and hasText(Subagents.WORKFLOWS_NEEDS_SUBAGENTS)).assertIsOff().assertIsNotEnabled()
        compose.waitUntil(60_000) { written("PATCH workspaces/${ManagementFixture.WORKSPACE}").size == 2 }
        assertEquals(JsonPrimitive(false), written("PATCH workspaces/${ManagementFixture.WORKSPACE}")[1]["subagentsEnabled"])
        compose.onNode(switch).performClick()
        compose.onNode(workflows).assertIsOff().assertIsEnabled()
        compose.waitUntil(60_000) { written("PATCH workspaces/${ManagementFixture.WORKSPACE}").size == 3 }
        assertEquals(JsonPrimitive(true), written("PATCH workspaces/${ManagementFixture.WORKSPACE}")[2]["subagentsEnabled"])
    }

    @Test fun storedSubagentFieldsPrefillAndAnUnchangedFormWritesNothing() {
        fixture.workspaceExtra = ""","subagentsEnabled":false"""
        val api = api()
        compose.setContent { WorkspaceSettings(api, ManagementFixture.WORKSPACE, 0, {}, {}, {}) }
        await("5 of 6 enabled providers")
        compose.onNode(hasText(Subagents.SWITCH_DETAIL) and isToggleable()).assertIsOff()
        // Workflows follows SubAgents: off, and not to be turned on while SubAgents is off.
        compose.onNode(workflowsRow and hasText(Subagents.WORKFLOWS_NEEDS_SUBAGENTS)).assertIsOff().assertIsNotEnabled()
        compose.waitForIdle()
        assertEquals(emptyList<String>(), fixture.writes("workspaces/${ManagementFixture.WORKSPACE}"))
    }

    @Test fun theBlockedListMovesAsIosMovesIt() {
        assertEquals(listOf("team-codex", "claude"), Subagents.blocked(listOf("team-codex"), "claude", allowed = false))
        assertEquals(listOf("team-codex", "claude"), Subagents.blocked(listOf("claude", "team-codex"), "claude", allowed = false))
        assertEquals(listOf("team-codex"), Subagents.blocked(listOf("claude", "team-codex"), "claude", allowed = true))
        val providers = Subagents.decode(Json.parseToJsonElement(SubagentFixtures.TIERS))
        assertEquals("5 of 6 enabled providers. Block one to keep SubAgents off it.", Subagents.providersLine(providers, listOf("team-codex")))
        assertEquals(Subagents.PROVIDERS_DETAIL, Subagents.providersLine(null, emptyList()))
    }

    @Test fun theProvidersListBlocksWhatIsSwitchedOffAndWritesTheWholeList() {
        val api = api()
        compose.setContent { WorkspaceSettings(api, ManagementFixture.WORKSPACE, 0, {}, {}, {}) }
        await("5 of 6 enabled providers")
        compose.onNodeWithTag("subagent-providers").performScrollTo().performClick()
        await("Team Codex")
        compose.onNode(hasTestTag("subagent-provider:team-codex")).assertIsOff()
        compose.onNode(hasTestTag("subagent-provider:claude")).assertIsOn().performClick()
        await("4 of 6 enabled providers")
        compose.onNode(hasTestTag("subagent-provider:claude")).assertIsOff()
        // Each switch writes the whole list at once, as iOS's sheet does: no Save.
        val prefs = written("PATCH users/me/preferences").single()
        assertEquals(buildJsonObject { putJsonArray("subagentBlockedProviders") { add("team-codex"); add("claude") } }, prefs)
        assertEquals(listOf("team-codex", "claude"), fixture.subagentBlocked)
        compose.onNode(hasTestTag("subagent-provider:team-codex")).performClick()
        await("5 of 6 enabled providers")
        assertEquals(buildJsonObject { putJsonArray("subagentBlockedProviders") { add("claude") } },
            written("PATCH users/me/preferences").last())
        // The account's list is its own write: the Agent's form has nothing to save.
        assertEquals(emptyList<String>(), fixture.writes("workspaces/${ManagementFixture.WORKSPACE}"))
    }

    @Test fun modelTiersListTheModelsAndAnEditableOneTakesATier() {
        val api = api()
        routing(api, unfold = true)
        await("qwen-coder")
        listOf(ModelRouting.SUBAGENTS_FOOT, "Model", "Tier", "Price / M out", "deepseek-chat", "claude-opus-5-5",
            "S · M", "L · XL", "S–XL by effort", "$0.60", "Subscription", "—", "Not set").forEach {
            assertTrue("$it is drawn", compose.onAllNodesWithText(it, substring = true, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty())
        }
        // Providers with no models have no row.
        assertEquals(0, compose.onAllNodesWithText("Kimi", useUnmergedTree = true).fetchSemanticsNodes().size)
        // Only the editable model opens a menu.
        assertEquals(0, compose.onAllNodesWithTag("tier:deepseek:deepseek-chat", useUnmergedTree = true).fetchSemanticsNodes().size)
        val reads = fixture.calls.count { it == "GET providers/subagent-tiers" }
        compose.onNodeWithTag("tier:my-endpoint:qwen-coder", useUnmergedTree = true).performScrollTo().performClick()
        compose.waitUntil(60_000) { compose.onAllNodesWithText("XL").fetchSemanticsNodes().isNotEmpty() }
        assertEquals("Clear is offered once a tier is set", 0, compose.onAllNodesWithText("Clear").fetchSemanticsNodes().size)
        compose.onNodeWithText("L").performClick()
        compose.waitUntil(60_000) { fixture.calls.count { it == "GET providers/subagent-tiers" } > reads }
        assertEquals(buildJsonObject { put("model", "qwen-coder"); put("tier", "L") },
            written("PATCH providers/mine/${ManagementFixture.KEY_OPENAI}/model-tier").single())
    }

    /** A tier performance set is marked under the model's tier (docs/model-tier-adaptive-design.md §7.6). */
    @Test fun aTierPerformanceSetIsMarkedAndAnOlderPayloadCarriesNone() {
        // The field is optional: an older server sends none.
        assertTrue(Subagents.decode(Json.parseToJsonElement(SubagentFixtures.TIERS)).flatMap { it.models }.all { it.learned.isEmpty() })
        val marked = SubagentFixtures.TIERS.replace(""""model":"deepseek-chat",""",
            """"model":"deepseek-chat","learned":[{"tier":"M","runs":32},{"tier":"L","removed":true,"runs":16},{"tier":"XL","removed":true,"runs":1}],""")
        val deepseek = Subagents.decode(Json.parseToJsonElement(marked)).first { it.slug == "deepseek" }.models.single()
        val texts = listOf("M · learned from 32 runs", "L removed · learned from 16 runs", "XL removed · learned from 1 run")
        assertEquals(texts, Subagents.learnedTexts(deepseek))
        fixture.subagentTiers = marked
        routing(api(), unfold = true)
        await("qwen-coder")
        texts.forEach { assertEquals(it, 1, compose.onAllNodesWithText(it, useUnmergedTree = true).fetchSemanticsNodes().size) }
        assertEquals(1, compose.onAllNodesWithText("learned from 32", substring = true, useUnmergedTree = true).fetchSemanticsNodes().size)
    }

    /** The Quality lines (docs/subagent-design.md §7.1, board docs/mocks/model-quality/01-board.png, owner's A1·B1·C1). */
    @Test fun theQualityLinesReadAsIosAndWebReadThem() {
        val claude = Subagents.decode(Json.parseToJsonElement(SubagentFixtures.TIERS)).first { it.slug == "claude" }
        val opus = Subagents.qualityLines(claude.models.first { it.model == "claude-opus-5-5" }.quality)
        assertEquals(QualityLines(false, QualityLine("4.4 · 23 rated of 41", false), "Rated by Opus 5.5 (15) · Sonnet 5.5 (8)",
            QualityLine("86% first pass · 52 tasks", false)), opus)
        val sonnet = Subagents.qualityLines(claude.models.first { it.model == "claude-sonnet-5-5" }.quality)
        assertEquals(QualityLines(false, QualityLine(Subagents.NOT_ENOUGH_RATINGS, true), null, QualityLine(Subagents.NOT_ENOUGH_TASKS, true)), sonnet)
        // Absent on an older server, or nothing run: No runs yet.
        assertTrue(Subagents.qualityLines(SubagentQuality.of(null)).empty)
        // A rater with no label is named by its provider.
        val deepseek = Subagents.decode(Json.parseToJsonElement(SubagentFixtures.TIERS)).first { it.slug == "deepseek" }.models.single()
        assertEquals("Rated by Opus 5.5 (10) · codex (4)", Subagents.qualityLines(deepseek.quality).raters)
    }

    @Test fun modelTiersShowQualityOnOneLineAndATapGivesBothLinesAndWhoRated() {
        val api = api()
        routing(api, unfold = true)
        await("qwen-coder")
        listOf("Rated 4.4 (23) · 86% first pass · 52 tasks", Subagents.NOT_ENOUGH_DATA, Subagents.NO_RUNS_YET, Subagents.QUALITY_FOOTER).forEach {
            assertTrue("$it is drawn", compose.onAllNodesWithText(it, substring = true, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty())
        }
        // A model the server names no identity of (these fixtures) is keyed by its provider and id.
        compose.onNodeWithTag("quality:claude\nclaude-opus-5-5", useUnmergedTree = true).performScrollTo().performClick()
        await("Rated by Opus 5.5 (15) · Sonnet 5.5 (8)")
        await("SubAgents: 4.4 · 23 rated of 41")
    }

    @Test fun aBuiltInEnginesModelTakesATierThroughTheBuiltinDoor() {
        fixture.subagentTiers = SubagentFixtures.BUILTIN
        val api = api()
        routing(api, unfold = true)
        await("kimi-k3")
        // Every catalogue model opens the menu; the owner's tiers carry Yours, a catalogue tier does not.
        listOf("claude-opus-5-6", "composer-2.5", "grok-4.7", "kimi-k3").forEach {
            assertEquals(it, 1, compose.onAllNodesWithTag("tier:cursor:$it", useUnmergedTree = true).fetchSemanticsNodes().size)
        }
        assertEquals(1, compose.onAllNodesWithTag("tier-yours:cursor:grok-4.7", useUnmergedTree = true).fetchSemanticsNodes().size)
        assertEquals(1, compose.onAllNodesWithTag("tier-yours:my-endpoint:qwen-coder", useUnmergedTree = true).fetchSemanticsNodes().size)
        assertEquals(0, compose.onAllNodesWithTag("tier-yours:cursor:claude-opus-5-6", useUnmergedTree = true).fetchSemanticsNodes().size)
        // A catalogue tier: the four, no Clear.
        compose.onNodeWithTag("tier:cursor:claude-opus-5-6", useUnmergedTree = true).performScrollTo().performClick()
        compose.waitUntil(60_000) { compose.onAllNodesWithText("XL").fetchSemanticsNodes().isNotEmpty() }
        assertEquals("no Clear on a catalogue tier", 0, compose.onAllNodesWithText("Clear").fetchSemanticsNodes().size)
        compose.onNodeWithText("S").performClick()
        compose.waitUntil(60_000) { fixture.bodies.any { it.contains("model-tier") } }
        assertEquals(buildJsonObject { put("model", "claude-opus-5-6"); put("tier", "S") },
            written("PATCH providers/builtin/cursor/model-tier").single())
    }

    @Test fun aBuiltInEnginesOwnerTierClears() {
        fixture.subagentTiers = SubagentFixtures.BUILTIN
        val api = api()
        routing(api)
        await("grok-4.7")
        compose.onNodeWithTag("tier:cursor:grok-4.7", useUnmergedTree = true).performScrollTo().performClick()
        await("Clear")
        compose.onNodeWithText("Clear").performClick()
        compose.waitUntil(60_000) { fixture.bodies.any { it.contains("model-tier") } }
        assertEquals(buildJsonObject { put("model", "grok-4.7"); put("tier", JsonNull) },
            written("PATCH providers/builtin/cursor/model-tier").single())
    }

    @Test fun clearSendsANullTier() {
        fixture.subagentTiers = SubagentFixtures.TIERS.replace(""""levels":[],"source":null""", """"levels":["M"],"source":"owner"""")
        val api = api()
        routing(api)
        await("qwen-coder")
        compose.onNodeWithTag("tier:my-endpoint:qwen-coder", useUnmergedTree = true).performScrollTo().performClick()
        await("Clear")
        compose.onNodeWithText("Clear").performClick()
        compose.waitUntil(60_000) { fixture.bodies.any { it.contains("model-tier") } }
        assertEquals(buildJsonObject { put("model", "qwen-coder"); put("tier", JsonNull) },
            written("PATCH providers/mine/${ManagementFixture.KEY_OPENAI}/model-tier").single())
    }
}

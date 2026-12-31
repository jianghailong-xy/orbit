package io.orbitd.android.composer

import androidx.compose.ui.graphics.vector.PathParser
import io.orbitd.android.core.cards.ProviderWriteCards
import io.orbitd.android.management.AccountHealthBlock
import io.orbitd.android.management.KeyEngines
import io.orbitd.android.management.MachinesAndModels
import io.orbitd.android.management.RunnerCopy
import io.orbitd.android.management.RunnerPage
import io.orbitd.android.management.WorkspaceEffort
import io.orbitd.android.reader.SteerDelivery
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

/**
 * Grok Build (`grok`), the eighth engine: composer engine/provider/model/effort/permission pickers, runner engine
 * install/sign-in state, API key protocol/vendor naming, brand mark, account health, and mid-turn steer gating.
 */
class GrokEngineTest {
    private fun obj(json: String) = Json.parseToJsonElement(json).jsonObject
    private val now = Instant.parse("2026-12-07T09:00:00Z").toEpochMilli()

    private val claude = """{"engine":"claude","installed":true,"auth":"yes"}"""
    private val grokReady = """{"engine":"grok","installed":true,"auth":"yes","version":"0.4.2"}"""
    private val grokSignedOut = """{"engine":"grok","installed":true,"auth":"no","version":"0.4.2"}"""
    private val grokMissing = """{"engine":"grok","installed":false,"auth":"unknown"}"""

    private fun runner(
        vararg engines: String,
        capabilities: String = "\"provider:grok\"",
        modelCatalog: String = """{"grok":[{"value":"grok-4.6","label":"Grok 4.6","reasoningLevels":["low","high"]},{"value":"grok-4.5","label":"Grok 4.5"}]}""",
        runtimeDefaultModels: String = """{"grok":"grok-4.6"}""",
        runsAsRoot: Boolean = false,
    ) = obj(
        """{"id":"r-grok","name":"grok-box","displayName":"grok-box","online":true,"status":"ONLINE",
        "lastHeartbeatAt":"2026-12-07T08:59:50Z","runsAsRoot":$runsAsRoot,"capabilities":[$capabilities],
        "engines":[${engines.joinToString(",")}],"modelCatalog":$modelCatalog,"runtimeDefaultModels":$runtimeDefaultModels}"""
    )

    private val xaiKey = obj(
        """{"slug":"xai-prod","label":"xAI Prod","runtime":"grok","presetSlug":"xai","modelsFromRuntime":true,
        "defaultModel":"grok-4.6","engines":["grok","codex","opencode"],"enabled":true,
        "models":[{"value":"grok-4.6","label":"Grok 4.6"},{"value":"grok-4.5","label":"Grok 4.5"}]}"""
    )

    @Test fun grokBuildIsShownOnceARunnerDeclaresOrReportsIt() {
        val older = runner(claude, capabilities = "", modelCatalog = "{}", runtimeDefaultModels = "{}")
        for (none in listOf(null, emptyList(), listOf(older))) {
            assertFalse("$none", ProviderEngines.androidShowsEngine(ProviderEngines.GROK, none))
        }
        assertTrue(ProviderEngines.androidShowsEngine(ProviderEngines.GROK, listOf(runner(claude))))
        assertTrue(ProviderEngines.androidShowsEngine(ProviderEngines.GROK, listOf(runner(claude, grokMissing, capabilities = ""))))
        assertTrue(ProviderEngines.androidShowsEngine(ProviderEngines.GROK, listOf(older, runner(claude, grokReady))))
        val both = runner(claude, grokReady, capabilities = "\"provider:cursor\",\"provider:grok\"")
        assertEquals(ProviderEngines.ALL_ENGINES, ProviderEngines.ALL_ENGINES.filter { ProviderEngines.androidShowsEngine(it, listOf(both)) })
    }

    @Test fun composerSurfacesGrokBuildSignInXaiKeyModelsEffortsAndPermissions() {
        val r = runner(claude, grokReady)
        val catalog = ComposerCatalog(r, listOf(xaiKey))
        val grok = catalog.engines().single { it.engine == ProviderEngines.GROK }
        assertEquals("Grok Build", grok.label)
        assertNull(grok.unavailable)
        assertEquals("grok", grok.landing?.id)
        assertEquals(listOf("grok" to CredentialKind.LOGIN, "xai-prod" to CredentialKind.KEY), grok.providers.map { it.id to it.kind })

        assertEquals("grok-4.6", catalog.defaultModel(ProviderEngines.GROK, ProviderEngines.GROK))
        assertEquals("grok-4.6", catalog.defaultModel(ProviderEngines.GROK, "xai-prod"))
        assertEquals(listOf("grok-4.6", "grok-4.5"), catalog.models(ProviderEngines.GROK, "xai-prod").map { it.text("value") })
        assertEquals(listOf("low", "high"), catalog.efforts(ProviderEngines.GROK, ProviderEngines.GROK, "grok-4.6"))
        assertEquals(emptyList<String>(), catalog.efforts(ProviderEngines.GROK, ProviderEngines.GROK, "grok-4.5"))

        val noCatalog = ComposerCatalog(runner(claude, grokReady, modelCatalog = "{}", runtimeDefaultModels = "{}"), listOf(xaiKey))
        assertEquals("default", noCatalog.defaultModel(ProviderEngines.GROK, ProviderEngines.GROK))
        assertEquals(listOf("grok-4.6", "grok-4.5"), noCatalog.models(ProviderEngines.GROK, "xai-prod").map { it.text("value") })

        assertEquals(ProviderEngines.GROK_PERMISSION_MODES.toSet(), catalog.permissions(ProviderEngines.GROK, ProviderEngines.GROK, "grok-4.6").toSet())
        val rootCatalog = ComposerCatalog(runner(claude, grokReady, runsAsRoot = true), listOf(xaiKey))
        assertFalse("bypassPermissions" in rootCatalog.permissions(ProviderEngines.GROK, ProviderEngines.GROK, "grok-4.6"))

        val withCommands = obj("""{"id":"r","commands":[{"name":"review","type":"command"},{"name":"grok-cmd","provider":"grok","type":"command"}]}""")
        assertEquals(emptyList<Any>(), ComposerCatalog(withCommands, emptyList()).slashItems(ProviderEngines.GROK, null))
        assertFalse(SteerDelivery.runtimeTakesMidTurnSteer(ProviderEngines.GROK))
    }

    @Test fun runnerEnginePageInstallSignInAndAttentionSupportGrokBuild() {
        assertEquals("Grok Build", RunnerPage.engineName(ProviderEngines.GROK))
        assertTrue(RunnerPage.isLoginEngine(ProviderEngines.GROK))
        assertFalse(RunnerPage.keepsAccounts(ProviderEngines.GROK))
        assertEquals("Install Grok Build", MachinesAndModels.install(ProviderEngines.GROK))

        val missingRunner = runner(claude, grokMissing)
        val missingHealth = RunnerPage.engines(missingRunner).single { it.text("engine") == ProviderEngines.GROK }
        assertEquals(RunnerCopy.NOT_INSTALLED to "muted", RunnerPage.engineStatus(missingHealth, missingRunner))
        assertTrue(MachinesAndModels.installable(missingRunner, ProviderEngines.GROK))
        assertTrue(MachinesAndModels.installsFromPage(missingRunner, ProviderEngines.GROK))
        assertEquals("1 of 4 engines signed in", MachinesAndModels.summary(missingRunner, now))

        val signedOutRunner = runner(claude, grokSignedOut)
        val signedOutHealth = RunnerPage.engines(signedOutRunner).single { it.text("engine") == ProviderEngines.GROK }
        assertEquals(RunnerCopy.SIGNED_OUT to "warn", RunnerPage.engineStatus(signedOutHealth, signedOutRunner))
        assertTrue(RunnerPage.needsSignIn(signedOutHealth, signedOutRunner))
        assertTrue(RunnerPage.canSignIn(signedOutRunner, ProviderEngines.GROK))
        assertEquals("Sign-In", RunnerPage.accountsTitle(signedOutRunner, ProviderEngines.GROK))
        val ws = obj("""{"id":"w1","name":"xai-app","runnerId":"r-grok","lastProvider":"grok","lastEngine":"grok"}""")
        val attention = RunnerPage.attention(signedOutRunner, listOf(ws), now, null)
        assertEquals(listOf("engineSignedOut"), attention.map { it.kind })
        assertEquals("Grok Build signed out", attention.single().short)
        assertEquals("Grok Build is signed out", attention.single().title)
        assertTrue(attention.single().detail.contains("Grok Build login"))

        val readyRunner = runner(claude, grokReady)
        val readyHealth = RunnerPage.engines(readyRunner).single { it.text("engine") == ProviderEngines.GROK }
        assertEquals(RunnerCopy.SIGNED_IN to "ok", RunnerPage.engineStatus(readyHealth, readyRunner))
        assertFalse(RunnerPage.needsSignIn(readyHealth, readyRunner))
    }

    @Test fun settingsEffortBrandKeyProtocolAccountHealthAndProviderWriteSupportGrokBuild() {
        val r = runner(claude, grokReady)
        assertEquals(listOf("", "low", "high"), WorkspaceEffort.options(ProviderEngines.GROK, r))
        assertEquals(listOf(""), WorkspaceEffort.options(ProviderEngines.GROK, null))

        assertEquals(AgentBrand.XAI, AgentBrand.of("grok"))
        assertEquals(AgentBrand.XAI, AgentBrand.of("xai"))
        assertNotNull(AgentBrand.XAI.mark)
        assertTrue(PathParser().parsePathString(AgentBrand.XAI.mark!!).toNodes().isNotEmpty())

        assertEquals("OpenAI-compatible", KeyEngines.protocol(ProviderEngines.GROK))
        assertEquals("Grok Build · Codex · OpenCode", KeyEngines.line(xaiKey))

        val block = AccountHealthBlock(
            id = "b1", runnerId = "r-grok", engine = "grok", account = "default", providerId = null, poolId = null,
            scopeModel = "", kind = "AUTH", said = "API key expired", trips = 1, since = null, nextTrialAt = null,
            trialRunning = false, line = null,
        )
        assertEquals("""Needs action · Grok Build said "API key expired"""", AccountHealthBlock.text(block))

        val card = ProviderWriteCards.read(
            ProviderWriteCards.createTool,
            obj("""{"slug":"xai-prod","label":"xAI Prod","runtime":"grok","baseUrl":"https://api.x.ai/v1"}"""),
        )
        assertEquals("OpenAI Responses (grok)", card.fields.first { it.caption == "Protocol" }.value)
    }
}

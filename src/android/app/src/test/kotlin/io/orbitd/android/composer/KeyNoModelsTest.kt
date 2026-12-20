package io.orbitd.android.composer

import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

/**
 * A key with no models configured (docs/mocks/provider-key-no-models): marked wherever a model would be named, never landed on for
 * anyone, and its own default is no model at all — not the engine's, which its endpoint does not serve. The same cases as OrbitKit
 * `KeyNoModelsTests` and web's keyNoModels.test.ts.
 */
class KeyNoModelsTest {
    private fun obj(raw: String): JsonObject = Wire.json.parseToJsonElement(raw).jsonObject

    // A custom endpoint saved before its owner added a model.
    private val empty = obj("""{"slug":"my-endpoint","label":"My endpoint","runtime":"claude","models":[],"engines":["claude","opencode"]}""")
    private val deepseek = obj("""{"slug":"deepseek","label":"DeepSeek","runtime":"claude","presetSlug":"deepseek",
        "models":[{"value":"deepseek-v4-pro","label":"DeepSeek V4 Pro"}],"defaultModel":"deepseek-v4-pro","engines":["claude","opencode","dsh"]}""")
    private fun catalog(providers: List<JsonObject>, claudeAuth: String = "yes") = ComposerCatalog(obj("""{"id":"r",
        "engines":[{"engine":"claude","installed":true,"auth":"$claudeAuth"},{"engine":"opencode","installed":true,"auth":"yes"}],
        "modelCatalog":{"claude":[{"value":"claude-opus-5","label":"Claude Opus 5"}]}}"""), providers)

    @Test fun countsOnlyAKeyWhoseOwnListIsEmptyWithNoDefaultNamed() {
        assertTrue(KeyNoModels.applies(empty))
        // A row left with blank entries offers none either.
        assertTrue(KeyNoModels.applies(obj("""{"slug":"a","runtime":"claude","models":[{"value":" ","label":""}]}""")))
        assertFalse(KeyNoModels.applies(obj("""{"slug":"a","runtime":"claude","models":[],"defaultModel":"qwen3.8-27b"}""")))
        assertFalse(KeyNoModels.applies(obj("""{"slug":"a","runtime":"claude","models":[{"value":"qwen3.8-27b","label":"Qwen"}]}""")))
        // A vendor key, or a pool, reads its models off the runner; a row on the retired `dsh` runtime has none outside DeepSeek
        // Harness, which lists its own.
        assertFalse(KeyNoModels.applies(obj("""{"slug":"anthropic","runtime":"claude","models":[],"presetSlug":"anthropic","modelsFromRuntime":true}""")))
        assertFalse(KeyNoModels.applies(ProviderEngines.poolRow(obj("""{"slug":"team","label":"Team"}"""), ProviderEngines.CLAUDE)))
        assertFalse(KeyNoModels.applies(obj("""{"slug":"h","runtime":"dsh","models":[]}""")))
    }

    @Test fun theComposerSaysSoExceptWhereTheEngineListsItsOwnCatalogue() {
        val catalog = catalog(listOf(empty, deepseek))
        assertEquals("my-endpoint", KeyNoModels.shown(ProviderEngines.CLAUDE, "my-endpoint", catalog)?.text("slug"))
        assertEquals("my-endpoint", KeyNoModels.shown(ProviderEngines.OPENCODE, "my-endpoint", catalog)?.text("slug"))
        assertNull(KeyNoModels.shown(ProviderEngines.DSH, "my-endpoint", catalog))
        assertNull(KeyNoModels.shown(ProviderEngines.CURSOR, "my-endpoint", catalog))
        assertNull(KeyNoModels.shown(ProviderEngines.CLAUDE, "deepseek", catalog))
        // An engine's own sign-in is never a key.
        assertNull(KeyNoModels.shown(ProviderEngines.CLAUDE, "claude", catalog))
        assertNull(KeyNoModels.shown(ProviderEngines.CLAUDE, "my-endpoint", null))
    }

    @Test fun namesNoModelForItNotTheEngineDefaultTheEndpointDoesNotServe() {
        val catalog = catalog(listOf(empty))
        assertEquals(emptyList<JsonObject>(), catalog.models(ProviderEngines.CLAUDE, "my-endpoint"))
        assertEquals("", catalog.defaultModel(ProviderEngines.CLAUDE, "my-endpoint"))
        assertEquals(KeyNoModels.CONFIGURED, catalog.modelLabel(ProviderEngines.CLAUDE, "my-endpoint", ""))
        // The engine's own sign-in still names its model.
        assertEquals("Claude Opus 5", catalog.modelLabel(ProviderEngines.CLAUDE, "claude", "claude-opus-5"))
    }

    @Test fun staysPickableUnderEveryEngineThatRunsItMarked() {
        val catalog = catalog(listOf(empty, deepseek))
        for (engine in listOf(ProviderEngines.CLAUDE, ProviderEngines.OPENCODE)) {
            val row = catalog.credentials(engine).single { it.id == "my-endpoint" }
            assertNull(row.unavailable)
            assertTrue(row.noModels)
        }
        assertFalse(catalog.credentials(ProviderEngines.CLAUDE).single { it.id == "deepseek" }.noModels)
        assertTrue(catalog.current(ProviderEngines.CLAUDE, "my-endpoint").noModels)
    }

    @Test fun isNeverLandedOnForAnyoneButKeepsAPickMadeOfIt() {
        val catalog = catalog(listOf(empty))
        assertEquals("claude", catalog.engines().single { it.engine == ProviderEngines.CLAUDE }.landing?.id)
        assertEquals("my-endpoint", catalog.engines(listOf(ProviderEngines.CLAUDE to "my-endpoint"))
            .single { it.engine == ProviderEngines.CLAUDE }.landing?.id)
        // Every other credential signed out: the engine lands on its own sign-in, which says why, rather than on the key that has
        // nothing to run.
        val signedOut = catalog(listOf(empty), claudeAuth = "no").engines().single { it.engine == ProviderEngines.CLAUDE }
        assertEquals("claude", signedOut.landing?.id)
        assertNotNull(signedOut.unavailable)
        // With a key that has a model beside it, that one is where it lands.
        assertEquals("deepseek", catalog(listOf(empty, deepseek), claudeAuth = "no").engines()
            .single { it.engine == ProviderEngines.CLAUDE }.landing?.id)
    }

    /** The new-machine card's Use an API Key lands on a key a session can start on, never on this one. */
    @Test fun useAnApiKeyPassesOverIt() {
        assertEquals(EnginePick(ProviderEngines.CLAUDE, "deepseek"),
            MachineSetup.firstKey(catalog(listOf(empty, deepseek)).engines(), preferring = ProviderEngines.CLAUDE))
        assertNull(MachineSetup.firstKey(catalog(listOf(empty)).engines(), preferring = ProviderEngines.CLAUDE))
    }

    @Test fun addAModelOpensTheKeysPageOnTheWeb() {
        assertEquals("/providers/0198f3a2-0000-7000-8000-00000000000c", KeyNoModels.webPath("0198f3a2-0000-7000-8000-00000000000c", "my-endpoint"))
        assertEquals("/settings/providers/keys/my-endpoint", KeyNoModels.webPath(null, "my-endpoint"))
    }

    @Test fun theWordsAreTheBoards() {
        assertEquals("“My endpoint” has no models configured, so a session can't start on it.", KeyNoModels.composerNote("My endpoint"))
        assertEquals("Add a model →", KeyNoModels.ADD_MODEL)
        assertEquals("Use another provider", KeyNoModels.USE_ANOTHER_PROVIDER)
        assertEquals("No models configured on this key. Sessions on it need at least one.", KeyNoModels.MENU_NOTE)
        assertEquals("Add a model in Settings →", KeyNoModels.MENU_ADD_MODEL)
        assertEquals("Add a model to “My endpoint” first", KeyNoModels.sendHint("My endpoint"))
        assertEquals("No models configured. You can save this key, but no session can start on it until you add one.", KeyNoModels.EDIT_WARNING)
    }
}

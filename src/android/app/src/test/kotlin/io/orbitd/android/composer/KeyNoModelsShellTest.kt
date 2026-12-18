package io.orbitd.android.composer

import androidx.compose.ui.test.*
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.management.KeyFixHandoff
import io.orbitd.android.management.KeyFixHandoffs
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.robolectric.Shadows.shadowOf

/**
 * The composer on a key with no models configured (docs/mocks/provider-key-no-models ③④; iOS `ComposerView`), and the New Session a
 * key's Fix with an agent opens (docs/mocks/provider-connect-fix-with-agent ④): the chip names no model, Send stays off, the note under
 * the box offers Add a model → (the key's page) and Use another provider; the fix message fills an empty draft once and waits over a
 * typed one.
 */
class KeyNoModelsShellTest : ComposerShellTest() {
    private val keyId = "0198f3a2-cccc-7000-8000-00000000000c"

    @Before fun noFixWaiting() { KeyFixHandoffs.pending = null }
    @After fun clearFix() { KeyFixHandoffs.pending = null }

    /** A session on a custom endpoint saved before its owner added a model. */
    private fun onAKeyWithNoModels() {
        ComposerShell.providers = """[{"slug":"my-endpoint","label":"My endpoint","runtime":"claude","models":[],"engines":["claude","opencode"]}]"""
        ComposerShell.session = mapOf("engine" to JsonPrimitive("claude"), "provider" to JsonPrimitive("my-endpoint"), "model" to JsonPrimitive(""))
        ComposerShell.answers["GET providers/mine"] = { ApiResponse(200, """[{"id":"$keyId","slug":"my-endpoint","label":"My endpoint","runtime":"claude",
            "models":[],"engines":["claude","opencode"]}]""".encodeToByteArray()) }
    }
    private val note = hasTestTag("composer-no-models-note")

    @Test fun theChipNamesNoModelSendStaysOffAndTheNoteSaysWhy() {
        onAKeyWithNoModels()
        signIn(); openSession()
        await { has(note) }
        assertTrue(has(hasTestTag("composer-model") and hasText("⚠ No models configured"), unmerged = false))
        assertTrue(shows("⚠ “My endpoint” has no models configured, so a session can't start on it."))
        compose.onNodeWithTag("composer-input").performTextInput("Please review the diff")
        compose.waitForIdle()
        compose.onNodeWithTag("composer-send").assertIsNotEnabled()
        assertTrue(has(hasTestTag("composer-send") and hasContentDescription("Add a model to “My endpoint” first")))
        assertFalse(ComposerShell.calls.any { it.startsWith("POST sessions/${ComposerShell.SESSION}/turns") })

        // Add a model → is the key's own page on the web, found by its id among the account's own keys.
        compose.onNodeWithTag("composer-add-model").performClick()
        await { shadowOf(compose.activity).peekNextStartedActivity() != null }
        assertEquals("https://a07c.test/providers/$keyId", shadowOf(compose.activity).nextStartedActivity.dataString)
    }

    @Test fun theModelMenuSaysSoAndUseAnotherProviderOpensItsProviderList() {
        onAKeyWithNoModels()
        signIn(); openSession()
        await { has(note) }
        compose.onNodeWithTag("composer-model").performClick()
        await { has(hasTestTag("composer-no-models-menu-note")) }
        assertTrue(shows("No models configured on this key. Sessions on it need at least one."))
        assertTrue(has(hasTestTag("composer-add-model-menu") and hasText("Add a model in Settings →")))
        dismissModelMenu()

        compose.onNodeWithTag("composer-use-another-provider").performClick()
        await { has(hasTestTag("composer-submenu-back")) }
        assertTrue(has(hasTestTag("composer-provider:my-endpoint") and hasText("Current · ⚠ No models configured", substring = true)))
        compose.onNodeWithTag("composer-provider:claude").performClick()
        await { ComposerShell.body("PATCH sessions/${ComposerShell.SESSION}/config") != null }
        assertEquals(JsonPrimitive("claude"), ComposerShell.body("PATCH sessions/${ComposerShell.SESSION}/config")?.get("provider"))
    }

    @Test fun aFixMessageFillsAnEmptyDraftOnceAndWaitsOverATypedOne() {
        KeyFixHandoffs.pending = KeyFixHandoff("My endpoint", "The API key “My endpoint” (slug my-endpoint) failed its connection test.")
        signIn(); openDraft()
        await { has(hasTestTag("composer-input") and hasText("The API key “My endpoint” (slug my-endpoint) failed its connection test.")) }
        compose.runOnIdle { assertNull("it is used once", KeyFixHandoffs.pending) }
        assertFalse("nothing is sent", ComposerShell.calls.any { it.startsWith("POST sessions") })

        // Over a draft already typed, it waits above the composer.
        compose.runOnIdle { KeyFixHandoffs.pending = KeyFixHandoff("My endpoint", "A second message.") }
        await { has(hasTestTag("key-fix-ready")) }
        assertTrue(shows("A message to fix “My endpoint” is ready."))
        compose.onNodeWithTag("key-fix-use").performClick()
        await { has(hasTestTag("composer-input") and hasText("A second message.")) }
        await { !has(hasTestTag("key-fix-ready")) }

        compose.runOnIdle { KeyFixHandoffs.pending = KeyFixHandoff("My endpoint", "A third message.") }
        await { has(hasTestTag("key-fix-ready")) }
        compose.onNodeWithTag("key-fix-dismiss").performClick()
        await { !has(hasTestTag("key-fix-ready")) }
        assertTrue(has(hasTestTag("composer-input") and hasText("A second message.")))
        compose.runOnIdle { assertNull(KeyFixHandoffs.pending) }
    }
}

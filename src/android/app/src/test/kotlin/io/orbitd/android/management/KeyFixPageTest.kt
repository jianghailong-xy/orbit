package io.orbitd.android.management

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import io.orbitd.android.core.auth.AuthState
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.After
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

/**
 * A key's edit on its page, over the controlled server (docs/mocks/provider-connect-fix-with-agent, provider-key-no-models ⑤; iOS
 * `ProviderKeyEditSheet`): a key with no models says what saving it means; a new key is tested before it is saved, and a failed test
 * is one panel — Fix with an agent saves the key off and hands a New Session a message that never holds the key, Save anyway saves
 * it as it stands; a key that is off goes back on only once the key it holds passes POST providers/mine/:id/test.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = ManagementShellApplication::class)
class KeyFixPageTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createComposeRule()
    private val fixture = ManagementFixture
    private val custom = "0198f3a2-cccc-7000-8000-00000000000c"
    private val typed = "sk-cp-abcdefghijklmnopqrstuvwxyz0123456789"
    private var newSessions = 0

    /** The account's one key: a custom endpoint, with a model and turned on or off — or with none. */
    private fun key(models: Boolean = true, enabled: Boolean = true) {
        val list = if (models) """"models":[{"value":"qwen3.8-27b","label":"Qwen 3.8 27B"}],"defaultModel":"qwen3.8-27b"""" else """"models":[]"""
        fixture.providersMine = """[{"id":"$custom","slug":"my-endpoint","label":"My endpoint","runtime":"claude","baseUrl":"https://llm.example.internal/v1",
            "hasApiKey":true,$list,"enabled":$enabled,"engines":["claude","opencode"]}]"""
    }

    @Before fun start() { fixture.reset(); KeyFixHandoffs.pending = null; newSessions = 0 }
    @After fun clear() { KeyFixHandoffs.pending = null }

    private fun api(): ManagementApi {
        val session = fixture.session()
        runBlocking { fixture.signIn(session) }
        return ManagementApi(session, (session.state.value as AuthState.SignedIn).handle)
    }
    private fun await(text: String) = compose.waitUntil(60_000) { compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() }
    private fun patches() = fixture.bodies.filter { it.startsWith("PATCH providers/mine/$custom ") }
        .map { Json.parseToJsonElement(it.substringAfter("PATCH providers/mine/$custom ")).jsonObject }

    /** The key's page, and its Edit key open. */
    private fun editKey() {
        val api = api()
        compose.setContent { MachinesAndModelsSettings(api, 0L, "key:$custom", {}, {}, newSession = { newSessions++ }) }
        await("Edit key")
        compose.onNode(hasText("Edit key") and hasClickAction()).performScrollTo().performClick()
        await("Leave blank to keep the current key")
    }

    /** A new key typed and saved, which the endpoint refuses. */
    private fun saveANewKeyThatFails() {
        fixture.keyTestAnswer = """{"ok":false,"message":"401 Unauthorized: invalid api key $typed"}"""
        editKey()
        compose.onNodeWithTag("key-edit-api-key").performTextInput(typed)
        compose.onNode(hasText("Save") and hasClickAction()).performClick()
        await("Connection test failed")
    }

    @Test fun aKeyWithNoModelsSaysWhatSavingItMeans() {
        key(models = false)
        editKey()
        compose.onNodeWithTag("key-no-models-warning")
            .assertTextEquals("⚠ No models configured. You can save this key, but no session can start on it until you add one.")
    }

    @Test fun aNewKeyThatFailsItsTestIsOnePanelAndSaveAnywaySavesItAsItStands() {
        key()
        saveANewKeyThatFails()
        assertTrue("the new key is tested on the model a session would get", fixture.bodies.contains(
            """POST providers/test {"baseUrl":"https://llm.example.internal/v1","apiKey":"$typed","model":"qwen3.8-27b","runtime":"claude"}"""))
        compose.onNodeWithText("401 Unauthorized: invalid api key $typed").assertExists()
        compose.onNodeWithTag("key-fix-with-agent").assertTextEquals("Fix with an agent")
        compose.onNodeWithTag("key-save-anyway").assertTextEquals("Save anyway")
        compose.onNodeWithText("Saves this key as disabled and prepares a message for you to review and send.").assertExists()
        // The dialog's own buttons stay Cancel and Save.
        compose.onNode(hasText("Cancel") and hasClickAction()).assertExists()
        assertTrue("nothing is saved until the owner says so", patches().isEmpty())
        compose.onNodeWithTag("key-save-anyway").performScrollTo().performClick()
        compose.waitUntil(60_000) { patches().isNotEmpty() }
        assertEquals(listOf(mapOf("apiKey" to JsonPrimitive(typed))), patches())
        assertNull(KeyFixHandoffs.pending)
        assertEquals(0, newSessions)
    }

    @Test fun fixWithAnAgentSavesTheKeyOffAndOpensANewSessionWithTheMessageUnsent() {
        key()
        saveANewKeyThatFails()
        compose.onNodeWithTag("key-fix-with-agent").performScrollTo().performClick()
        compose.waitUntil(60_000) { newSessions == 1 }
        assertEquals(listOf(mapOf("apiKey" to JsonPrimitive(typed), "enabled" to JsonPrimitive(false))), patches())
        val handoff = KeyFixHandoffs.pending!!
        assertEquals("My endpoint", handoff.label)
        assertTrue(handoff.text.contains("slug my-endpoint"))
        assertTrue(handoff.text.contains("401 Unauthorized"))
        assertTrue(handoff.text.contains("It is saved as disabled."))
        assertFalse("the message never holds the key", handoff.text.contains(typed))
        assertFalse("nothing is sent", fixture.calls.any { it.startsWith("POST sessions") })
    }

    @Test fun testAndEnableTurnsTheKeyOnOnlyWhenTheStoredKeyPasses() {
        key(enabled = false)
        fixture.keyTestAnswer = """{"ok":false,"message":"404 Not Found: model qwen3.8-27b does not exist","model":"qwen3.8-27b","enabled":false}"""
        editKey()
        compose.onNodeWithTag("key-test-and-enable").assertTextEquals("Test and enable").performScrollTo().performClick()
        await("Connection test failed")
        assertTrue(fixture.calls.contains("POST providers/mine/$custom/test"))
        compose.onNodeWithText("404 Not Found: model qwen3.8-27b does not exist").assertExists()
        assertTrue("a failing test leaves the key off", patches().isEmpty())
        fixture.keyTestAnswer = """{"ok":true,"message":"Connected.","model":"qwen3.8-27b","enabled":false}"""
        compose.onNodeWithTag("key-test-and-enable").performScrollTo().performClick()
        compose.waitUntil(60_000) { patches().isNotEmpty() }
        assertEquals(listOf(mapOf("enabled" to JsonPrimitive(true))), patches())
        compose.waitUntil(60_000) { compose.onAllNodesWithText("Leave blank to keep the current key").fetchSemanticsNodes().isEmpty() }
    }

    @Test fun aKeyThatIsOnHasNoTestAndEnable() {
        key()
        editKey()
        compose.onAllNodesWithTag("key-test-and-enable").assertCountEquals(0)
    }
}

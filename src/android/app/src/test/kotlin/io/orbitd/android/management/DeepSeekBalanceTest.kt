package io.orbitd.android.management

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.OrbitRoute
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.runBlocking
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
import java.time.Instant

/** A DeepSeek key's account balance on Settings → Providers and on the key's page, over the controlled server (iOS 936ebbd3c,
 * 96e1a1536; A13-16): the row's total or Unavailable, read side by side; the page's balance first, its low and failed states, and
 * where the key runs. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = ManagementShellApplication::class)
class DeepSeekBalanceTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createComposeRule()
    private val fixture = ManagementFixture
    private var revision by mutableLongStateOf(0L)
    private val deepseek = ManagementFixture.KEY_DEEPSEEK
    private val harness = ManagementFixture.KEY_HARNESS

    private fun read(balances: String, available: Boolean = true, shared: String = "[]") =
        """{"ok":true,"balances":$balances,"isAvailable":$available,"fetchedAt":"${Instant.now()}","sharedWith":$shared}"""
    private val two = """[{"currency":"CNY","totalBalance":"110.00","grantedBalance":"10.00","toppedUpBalance":"100.00"},
        {"currency":"USD","totalBalance":"5","grantedBalance":"0","toppedUpBalance":"5"}]"""

    @Before fun start() {
        fixture.reset()
        fixture.providerCatalog = """[{"slug":"deepseek","label":"DeepSeek","runtime":"claude","defaultModel":"deepseek-chat","engines":["claude","opencode","dsh"]},
            {"slug":"dsh","label":"DeepSeek Harness","runtime":"dsh","engines":["dsh","claude","opencode"]},
            {"slug":"openai","label":"OpenAI","runtime":"codex","defaultModel":"gpt-5","engines":["codex","opencode"]}]"""
        fixture.providersMine = """[{"id":"$deepseek","slug":"deepseek","label":"DeepSeek","runtime":"claude","presetSlug":"deepseek",
              "baseUrl":"https://api.deepseek.com/anthropic","hasApiKey":true,"defaultModel":"deepseek-chat","engines":["claude","opencode","dsh"]},
            {"id":"$harness","slug":"dsh","label":"DeepSeek Harness","runtime":"dsh","presetSlug":"deepseek-harness","baseUrl":"https://api.deepseek.com/anthropic","hasApiKey":true,
              "engines":["dsh","claude","opencode"]},
            {"id":"${ManagementFixture.KEY_OPENAI}","slug":"openai","label":"OpenAI","runtime":"codex","presetSlug":"openai","baseUrl":"https://api.openai.com/v1","hasApiKey":true,
              "defaultModel":"gpt-5","engines":["codex","opencode"]}]"""
        fixture.balances[deepseek] = read(two)
        fixture.balances[harness] = """{"ok":false,"reason":"NETWORK","message":"DeepSeek didn't answer in time.","fetchedAt":"${Instant.now()}"}"""
    }

    private fun api(): ManagementApi {
        val session = fixture.session()
        runBlocking { fixture.signIn(session) }
        return ManagementApi(session, (session.state.value as AuthState.SignedIn).handle)
    }
    private fun await(text: String) = compose.waitUntil(60_000) { compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() }
    /** Machines & models, or one of its pages: its API keys are the account's own, as GET providers/mine lists them. */
    private fun machinesAndModels(record: String?, opened: MutableList<OrbitRoute> = mutableListOf(), back: () -> Unit = {}) {
        val api = api()
        compose.setContent { MachinesAndModelsSettings(api, revision, record, { opened += it }, back) }
    }

    @Test fun aDeepSeekKeysRowEndsWithItsBalanceAndOpensItsPage() {
        val opened = mutableListOf<OrbitRoute>()
        machinesAndModels(null, opened)
        await("¥110.00 · $5.00")
        await("Unavailable")
        // Each key says every engine it runs on, the not-yet-migrated Harness key included: no key is named after one engine.
        compose.onNodeWithText("Claude Code · OpenCode · DeepSeek Harness", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("DeepSeek Harness · Claude Code · OpenCode", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("Codex · OpenCode", useUnmergedTree = true).assertExists()
        compose.onAllNodesWithText("Runs on", substring = true, useUnmergedTree = true).assertCountEquals(0)
        compose.onNodeWithText("gpt-5", useUnmergedTree = true).assertExists()
        assertTrue("both DeepSeek keys' balances are asked", fixture.calls.containsAll(listOf("GET providers/mine/$deepseek/balance", "GET providers/mine/$harness/balance")))
        assertFalse("no balance for a key that isn't DeepSeek's", fixture.calls.any { it.contains(ManagementFixture.KEY_OPENAI) })
        compose.onNode(hasText("DeepSeek") and hasClickAction()).performScrollTo().performClick()
        // Every key of the account's own opens its page, where it is edited (docs/mocks/provider-connect-fix-with-agent).
        compose.onNode(hasText("OpenAI") and hasClickAction()).performScrollTo().performClick()
        compose.runOnIdle { assertEquals(listOf("key:$deepseek", "key:${ManagementFixture.KEY_OPENAI}").map {
            OrbitRoute(Destination.SETTINGS, "machines-and-models", recordId = it) }, opened) }
    }

    /** iOS 96e1a1536: a slow key's read holds up no other key's. */
    @Test fun theBalancesAreReadSideBySide() {
        val held = CompletableDeferred<Unit>()
        fixture.balanceGates[deepseek] = held
        machinesAndModels(null)
        await("Unavailable")
        compose.onAllNodesWithText("¥110.00", substring = true).assertCountEquals(0)
        held.complete(Unit)
        await("¥110.00 · $5.00")
    }

    /** Board 2: the balance first, then every engine the key works with, then the key itself — its protocol, never an engine. */
    @Test fun theKeysPageShowsTheWholeAccountsBalanceFirstThenWhereTheKeyRuns() {
        machinesAndModels("key:$deepseek")
        await("DeepSeek account balance")
        await("¥110.00")
        compose.onNodeWithText("Total").assertExists()
        compose.onAllNodesWithText("$5.00").assertCountEquals(2) // USD's total, and all of it topped up
        compose.onAllNodesWithText("¥10.00").assertCountEquals(1)
        compose.onAllNodesWithText("¥100.00").assertCountEquals(1)
        compose.onNodeWithText("Just now").assertExists()
        compose.onNodeWithText("Each currency is a separate balance; DeepSeek doesn't convert between them.").assertExists()
        compose.onNodeWithText("The balance of the whole DeepSeek account this key belongs to", substring = true).assertExists()
        compose.onNodeWithText("Top up on DeepSeek ↗").assertExists()
        compose.onNodeWithText("Works with").assertExists()
        listOf("Claude Code", "OpenCode", "DeepSeek Harness").forEach { compose.onNodeWithText(it).assertExists() }
        compose.onNodeWithText("Pick it for a session on any of these in the composer's model menu → Provider.").assertExists()
        compose.onNodeWithText("Anthropic-compatible").assertExists()
        compose.onAllNodesWithText("Runs on", substring = true).assertCountEquals(0)
        compose.onNodeWithText("deepseek-chat").assertExists()
        compose.onNodeWithText("api.deepseek.com").assertExists()
        compose.onNodeWithText("Turning it off stops it on Claude Code, OpenCode and DeepSeek Harness.")
            .performScrollTo().assertExists()
        compose.onNode(hasText("Refresh", substring = true) and hasClickAction()).performScrollTo().performClick()
        compose.waitUntil(60_000) { fixture.queries.contains("GET providers/mine/$deepseek/balance?refresh=1") }
        assertEquals("DeepSeek", settingsTitle("machines-and-models", "key:$deepseek"))
    }

    @Test fun aBalanceTooLowSaysCallsWillFailAndOpensTheTopUpInTheBrowser() {
        fixture.balances[deepseek] = read("""[{"currency":"CNY","totalBalance":"0.12","grantedBalance":"0","toppedUpBalance":"0.12"}]""", available = false,
            shared = """[{"id":"$harness","label":"DeepSeek Harness"}]""")
        machinesAndModels("key:$deepseek")
        await("Balance too low — DeepSeek calls will fail")
        compose.onNodeWithText("Every session using a key on this account will fail at its next request. Orbit can't top up for you.").assertExists()
        compose.onNodeWithText("Opens platform.deepseek.com/top_up in your browser. The balance of the whole", substring = true).assertExists()
        compose.onNodeWithText("Same DeepSeek account as DeepSeek Harness — both show this balance.").assertExists()
        compose.onAllNodesWithText("Safari", substring = true).assertCountEquals(0)
    }

    @Test fun aRejectedKeySaysWhyAndToChangeItOnTheWeb() {
        fixture.balances[deepseek] = """{"ok":false,"reason":"KEY_REJECTED","message":"DeepSeek refused this key (401 Authentication Fails).","fetchedAt":"${Instant.now()}"}"""
        machinesAndModels("key:$deepseek")
        await("Couldn't get the balance")
        compose.onNodeWithText("DeepSeek refused this key (401 Authentication Fails). Edit the key, then retry.").assertExists()
        compose.onNodeWithText("Unknown").assertExists()
        compose.onNodeWithText("Last tried").assertExists()
        compose.onNodeWithText("No amount is shown until DeepSeek answers.").assertExists()
        compose.onNode(hasText("Retry", substring = true) and hasClickAction()).assertExists()
        compose.onAllNodesWithText("¥", substring = true).assertCountEquals(0)
    }

    /** Edit key sends only what changed: a rename alone carries no endpoint or key for the server to re-check. */
    @Test fun editKeySendsOnlyWhatChanged() {
        machinesAndModels("key:$deepseek")
        await("Edit key")
        compose.onNode(hasText("Edit key") and hasClickAction()).performScrollTo().performClick()
        await("Leave blank to keep the current key")
        compose.onNode(hasText("Save") and hasClickAction()).assertIsNotEnabled()
        compose.onNode(hasSetTextAction() and hasText("DeepSeek")).performTextReplacement("Work DeepSeek")
        compose.onNode(hasText("Save") and hasClickAction()).performClick()
        compose.waitUntil(60_000) { fixture.bodies.any { it.startsWith("PATCH providers/mine/$deepseek ") } }
        assertEquals(listOf("""PATCH providers/mine/$deepseek {"label":"Work DeepSeek"}"""), fixture.bodies.filter { it.startsWith("PATCH") })
        compose.waitUntil(60_000) { compose.onAllNodesWithText("Leave blank to keep the current key").fetchSemanticsNodes().isEmpty() }
    }

    @Test fun deleteKeyAsksFirstThenDeletesAndGoesBack() {
        var wentBack = false
        machinesAndModels("key:$deepseek", back = { wentBack = true })
        await("Delete key")
        compose.onNode(hasText("Delete key") and hasClickAction()).performScrollTo().performClick()
        await("Delete “DeepSeek”?")
        compose.onNodeWithText("Sessions can no longer use it. This can't be undone.").assertExists()
        assertFalse(fixture.calls.contains("DELETE providers/mine/$deepseek"))
        compose.onAllNodes(hasText("Delete key") and hasClickAction()).onLast().performClick()
        compose.waitUntil(60_000) { wentBack }
        assertTrue(fixture.calls.contains("DELETE providers/mine/$deepseek"))
    }

    @Test fun aKeyThatIsGoneSaysSo() {
        machinesAndModels("key:0198f3a2-dddd-7000-8000-00000000000d")
        await("That provider no longer exists.")
    }

    /** A key that isn't DeepSeek's has a page too — no balance on it, and none asked for. */
    @Test fun anotherKeysPageHasNoBalance() {
        machinesAndModels("key:${ManagementFixture.KEY_OPENAI}")
        await("Edit key")
        compose.onNodeWithText("Codex").assertExists()
        compose.onNodeWithText("OpenAI-compatible").assertExists()
        compose.onAllNodesWithText("DeepSeek account balance").assertCountEquals(0)
        assertFalse(fixture.calls.any { it.endsWith("/balance") })
    }
}

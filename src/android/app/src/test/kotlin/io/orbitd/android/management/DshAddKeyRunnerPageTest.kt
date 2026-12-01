package io.orbitd.android.management

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.core.auth.AuthState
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

/**
 * DeepSeek Harness's row on a machine's page (web's DshRunnerStatus): where the machine can run it, the row says Uses API keys with Add
 * key under it, which opens the web's form for a DeepSeek key — offline too, the keys being the account's. Anywhere it can't run yet,
 * there is no Add key.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = ManagementShellApplication::class)
class DshAddKeyRunnerPageTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()
    private val fixture = ManagementFixture
    private val opened = mutableListOf<String>()

    @Before fun start() {
        fixture.reset()
        opened.clear()
    }

    private fun machine(dsh: String, online: Boolean = true) {
        fixture.runnerEngines = """[{"engine":"claude","installed":true,"version":"2.1.302 (Claude Code)","auth":"yes"},$dsh]"""
        fixture.runnerExtra = ""","capabilities":["provider:dsh"]"""
        fixture.runnerOnline = online
    }

    private fun page() {
        val session = fixture.session()
        runBlocking { fixture.signIn(session) }
        val api = ManagementApi(session, (session.state.value as AuthState.SignedIn).handle)
        val uri = object : UriHandler { override fun openUri(uri: String) { opened += uri } }
        compose.setContent {
            CompositionLocalProvider(LocalUriHandler provides uri) { RunnerScreen(api, fixture.RUNNER, null, 0, {}, {}, {}) }
        }
        compose.waitForIdle()
        compose.waitUntil(60_000) { compose.onAllNodesWithText("DeepSeek Harness").fetchSemanticsNodes().isNotEmpty() }
    }

    private val addKey = hasTestTag("engine-row:dsh:add-key")

    @Test fun aMachineThatCanRunHarnessOffersAddKeyWhichOpensTheDeepSeekKeyForm() {
        machine("""{"engine":"dsh","installed":true,"version":"0.2.0-rc.2","auth":"unknown","dsh":{"versionCompatible":true}}""", online = false)
        page()
        assertEquals(1, compose.onAllNodesWithText("0.2.0-rc.2 · ${RunnerCopy.USES_API_KEYS}", useUnmergedTree = true).fetchSemanticsNodes().size)
        compose.onNode(addKey, useUnmergedTree = true).onChildren().filterToOne(hasClickAction()).assertIsEnabled()
            .assert(hasAnyDescendant(hasText(RunnerCopy.ADD_KEY))).performScrollTo().performClick()
        compose.waitForIdle()
        assertEquals(1, opened.size)
        assertTrue(opened.single(), opened.single().endsWith("/providers/new/deepseek"))
    }

    @Test fun noAddKeyWhereHarnessIsMissing() {
        machine("""{"engine":"dsh","installed":false,"auth":"unknown"}""")
        page()
        assertEquals(0, compose.onAllNodes(addKey, useUnmergedTree = true).fetchSemanticsNodes().size)
        assertEquals(0, compose.onAllNodesWithText(RunnerCopy.ADD_KEY).fetchSemanticsNodes().size)
    }
}

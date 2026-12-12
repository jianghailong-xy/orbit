package io.orbitd.android.management

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.composer.ManagedRunner
import io.orbitd.android.composer.ManagedRunnerUpdateLogic
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.ui.OrbitTheme
import java.io.File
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
 * A runner the account's Beta updates holds back from a newer beta (docs/runner-beta-updates-design.md, board part-2 ② and ③), over
 * the controlled server: a self-managed runner's `betaHeld` on GET /runners and Orbit Cloud's on GET /managed-runner each put
 * "Beta <latest> available · Beta updates are off" and Beta updates… in the Update card's place, with no Update Now and no update dot;
 * Beta updates… opens Settings › General at the Beta updates row. Without `betaHeld` the card is as before.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = ManagementShellApplication::class, qualifiers = "w411dp-h891dp")
class RunnerBetaHeldTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()
    private val fixture = ManagementFixture
    private val opened = mutableListOf<OrbitRoute>()

    private val latest = "0.1.261-beta.150"
    private val line = "Beta 0.1.261-beta.150 available · Beta updates are off"
    private val held = ""","betaHeld":{"latest":"$latest"}"""
    /** A newer build waits for Orbit Cloud, as a status from before the hold (or the hold's own) would carry it. */
    private val update = ""","update":{"running":{"sha":"95884b1aaaa","version":"0.1.261-beta.141"},
        "current":{"sha":"1a2b3c4dddd","version":"$latest"},"phase":"available"}"""

    @Before fun start() { fixture.reset(); opened.clear() }

    private fun api(): ManagementApi {
        val session = fixture.session()
        runBlocking { fixture.signIn(session) }
        return ManagementApi(session, (session.state.value as AuthState.SignedIn).handle)
    }
    private fun runnerPage(id: String) {
        val api = api()
        compose.setContent { OrbitTheme(darkTheme = false) { Surface(color = MaterialTheme.colorScheme.background) {
            RunnerScreen(api, id, null, 0, { opened += it }, {}, {})
        } } }
    }
    private fun await(text: String) = compose.waitUntil(60_000) { compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() }
    private fun awaitTag(tag: String) = compose.waitUntil(60_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
    private fun tagged(tag: String) = compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().size
    private fun texts(text: String) = compose.onAllNodesWithText(text, useUnmergedTree = true).fetchSemanticsNodes().size

    /** A self-managed runner with a release waiting that it would take Update Now… for, held or not. */
    private fun selfManaged(betaHeld: Boolean) {
        fixture.runnerVersion = "0.1.261-beta.141"
        fixture.selfUpdate = """waitingForIdle","phase":"available","targetVersion":"$latest"""
        fixture.runnerExtra = ""","capabilities":["${RunnerUpdateNow.CAPABILITY}"]""" + (if (betaHeld) held else "")
    }
    /** The account's Orbit Cloud runner, READY on an older beta, its status held or not. */
    private fun orbitCloud(betaHeld: Boolean) {
        fixture.capabilities = ManagementFixture.MANAGED_ON
        fixture.managedStatus = ManagementFixture.managed("READY", runnerId = ManagementFixture.CLOUD_RUNNER, usable = true, desired = "RUNNING")
            .trimEnd().removeSuffix("}") + update + (if (betaHeld) held else "") + "}"
        fixture.secondRunner = true
        fixture.runnerOrder = listOf(ManagementFixture.CLOUD_RUNNER, ManagementFixture.RUNNER)
        fixture.cloudRunnerExtra = ""","version":"0.1.261-beta.141","maxConcurrent":2,"activeSessions":0,"engines":[]"""
    }

    private fun assertHeldCard() {
        awaitTag("runner-beta-held-card")
        compose.onNodeWithTag("runner-beta-held:title", useUnmergedTree = true).assertTextEquals(line)
        compose.onNodeWithTag("runner-beta-held:open").assertTextEquals(RunnerBetaHeld.ACTION)
        assertEquals("no Update card", 0, tagged("runner-update-card"))
        assertEquals("no Update Now", 0, tagged("runner-update-now"))
        assertEquals(0, texts("Update Now…"))
        compose.onNodeWithTag("runner-beta-held:open").performScrollTo().performClick()
        compose.waitForIdle()
        val route = opened.single()
        assertEquals(Destination.SETTINGS, route.destination)
        assertEquals("sessions", route.id)
        assertEquals("acceptBetaUpdates", route.recordId)
    }

    @Test fun theWordsAndTheRowAreTheWebsAndTheSettingsLinks() {
        assertEquals(line, RunnerBetaHeld.title(latest))
        assertEquals("Beta updates…", RunnerBetaHeld.ACTION)
        // The row an `orbit-settings:acceptBetaUpdates` link opens, which scrolls to the Beta updates switch.
        val link = io.orbitd.android.navigation.OrbitLinks.parse("orbit-settings:acceptBetaUpdates")!!
        assertEquals(link.destination to (link.id to link.recordId),
            RunnerBetaHeld.route().destination to (RunnerBetaHeld.route().id to RunnerBetaHeld.route().recordId))
        var dir: File? = File("").absoluteFile
        var web: String? = null
        while (dir != null && web == null) {
            File(dir, "src/web/src/lib/runnerCopy.ts").takeIf { it.isFile }?.let { web = it.readText() }
            dir = dir.parentFile
        }
        assertTrue(web!!.contains("`Beta \${latest} available\${RUNNER_LINE_SEPARATOR}Beta updates are off`"))
        assertTrue(web!!.contains("export const RUNNER_BETA_HELD_ACTION = 'Beta updates…';"))
    }

    @Test fun theManagedStatusCarriesTheHoldAndLightsNoDot() {
        val heldStatus = ManagedRunner.status(Wire.json.parseToJsonElement(
            ManagementFixture.managed("READY", runnerId = "r1", usable = true).trimEnd().removeSuffix("}") + update + held + "}"))!!
        assertEquals(latest, heldStatus.betaHeld)
        assertFalse(ManagedRunnerUpdateLogic.showsDot(heldStatus))
        val waiting = ManagedRunner.status(Wire.json.parseToJsonElement(
            ManagementFixture.managed("READY", runnerId = "r1", usable = true).trimEnd().removeSuffix("}") + update + "}"))!!
        assertNull(waiting.betaHeld)
        assertTrue(ManagedRunnerUpdateLogic.showsDot(waiting))
    }

    @Test fun aHeldSelfManagedRunnerShowsTheLineAndNoUpdateNow() {
        selfManaged(betaHeld = true)
        runnerPage(ManagementFixture.RUNNER)
        assertHeldCard()
        // About does not say it installs the beta it is held from.
        assertEquals(0, compose.onAllNodesWithText("installs when", substring = true, useUnmergedTree = true).fetchSemanticsNodes().size)
    }

    @Test fun aSelfManagedRunnerWithoutTheHoldKeepsItsUpdateCard() {
        selfManaged(betaHeld = false)
        runnerPage(ManagementFixture.RUNNER)
        awaitTag("runner-update-card")
        await("$latest is available")
        assertEquals(1, texts("Update Now…"))
        assertEquals(0, tagged("runner-beta-held-card"))
    }

    @Test fun aHeldOrbitCloudRunnerShowsTheLineAndNoUpdateNow() {
        orbitCloud(betaHeld = true)
        runnerPage(ManagementFixture.CLOUD_RUNNER)
        assertHeldCard()
    }

    @Test fun anOrbitCloudRunnerWithoutTheHoldKeepsItsUpdateCard() {
        orbitCloud(betaHeld = false)
        runnerPage(ManagementFixture.CLOUD_RUNNER)
        awaitTag("runner-update-card")
        await("${latest.replaceFirstChar { it.uppercase() }} is available")
        assertEquals(1, tagged("runner-update-now"))
        assertEquals(0, tagged("runner-beta-held-card"))
    }

    private fun machines() {
        val api = api()
        compose.setContent { MachinesAndModelsSettings(api, 0, null, { opened += it }, {}) }
        await("Orbit Cloud")
        await("Old alias")
    }

    @Test fun noUpdateDotOnEitherRowWhileHeld() {
        orbitCloud(betaHeld = true)
        selfManaged(betaHeld = true)
        machines()
        compose.waitUntil(60_000) { compose.onAllNodesWithTag("managed-runner-label", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        assertEquals(0, tagged("runner-update-dot"))
    }

    @Test fun orbitCloudsRowKeepsItsDotWithoutTheHold() {
        orbitCloud(betaHeld = false)
        selfManaged(betaHeld = false)
        machines()
        compose.waitUntil(60_000) { tagged("runner-update-dot") == 1 }
    }
}

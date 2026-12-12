package io.orbitd.android.management

import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.SystemClock
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.orbitd.android.MainActivity
import io.orbitd.android.OrbitApplication
import io.orbitd.android.auth.chooseServer
import io.orbitd.android.auth.pressSignIn
import io.orbitd.android.core.auth.AuthState
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The held-beta line on a real apiserver (docs/runner-beta-updates-design.md, board part-2 ② and ③): the app signs in to the server
 * the run names (`beta_server`, `beta_email`, `beta_password`), opens the self-managed runner (`beta_runner`) and the Orbit Cloud
 * runner (`beta_cloud`) by their `orbit-machine:` links and saves each page, then Settings › General after Beta updates…. Skipped
 * unless the run names a server: no fixture stands in for one here.
 */
@RunWith(AndroidJUnit4::class)
class RunnerBetaHeldDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val instrument get() = InstrumentationRegistry.getInstrumentation()
    private val app get() = instrument.targetContext.applicationContext as OrbitApplication
    private val args get() = InstrumentationRegistry.getArguments()
    private val evidence get() = File(app.filesDir, "beta-held").apply { mkdirs() }

    @Test fun theHeldLineOnBothRunnerKinds() {
        val server = args.getString("beta_server")
        assumeTrue("no beta_server named", server != null)
        compose.waitUntil(10_000) { app.session.state.value !is AuthState.Restoring }
        runBlocking { app.session.logout() }
        compose.waitUntil(15_000) { compose.onAllNodesWithText("Welcome back").fetchSemanticsNodes().isNotEmpty() }
        compose.chooseServer(server!!)
        compose.onNodeWithText("Email").performTextReplacement(args.getString("beta_email")!!)
        compose.onNodeWithText("Password").performTextReplacement(args.getString("beta_password")!!)
        compose.pressSignIn()
        compose.waitUntil(30_000) { app.session.state.value is AuthState.SignedIn }

        for ((name, id) in listOf("self-managed" to args.getString("beta_runner")!!, "orbit-cloud" to args.getString("beta_cloud")!!)) {
            open("orbit-machine:$id")
            try {
                compose.waitUntil(30_000) { compose.onAllNodesWithTag("runner-beta-held-card").fetchSemanticsNodes().isNotEmpty() }
            } catch (e: Throwable) {
                capture("failure-$name")
                File(evidence, "failure-$name-tree.txt").writeText(compose.onRoot(useUnmergedTree = true).printToString(maxDepth = 60))
                throw e
            }
            SystemClock.sleep(1500)
            capture("android-$name-runner")
        }
        compose.onNodeWithTag("runner-beta-held:open").performScrollTo().performClick()
        compose.waitUntil(15_000) { compose.onAllNodesWithText(BETA_UPDATES).fetchSemanticsNodes().isNotEmpty() }
        // The page scrolls to the row and lights it once the account has loaded: shoot it while it is lit.
        compose.waitUntil(15_000) {
            compose.onNode(hasText(BETA_UPDATES) and isToggleable()).fetchSemanticsNode().let { it.boundsInRoot.height >= it.size.height - 1 }
        }
        SystemClock.sleep(600)
        capture("android-beta-updates-row")
        runBlocking { app.session.logout() }
    }

    /** An `orbit-` link, delivered to the activity under test as onNewIntent hands a tapped link to it (ComposerStackDeviceTest). */
    private fun open(link: String) {
        compose.activityRule.scenario.onActivity { activity ->
            val original = activity.intent
            MainActivity::class.java.getDeclaredMethod("onNewIntent", Intent::class.java).apply { isAccessible = true }
                .invoke(activity, Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(activity, MainActivity::class.java))
            activity.intent = original
        }
        compose.waitForIdle()
    }

    private fun capture(name: String) {
        val shot = (1..3).firstNotNullOfOrNull { instrument.uiAutomation.takeScreenshot() ?: run { SystemClock.sleep(1000); null } }
            ?: error("no screenshot for $name")
        File(evidence, "$name.png").outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) }
        shot.recycle()
    }
}

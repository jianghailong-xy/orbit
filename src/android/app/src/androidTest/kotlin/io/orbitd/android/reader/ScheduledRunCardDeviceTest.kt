package io.orbitd.android.reader

import android.graphics.Bitmap
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.os.Process
import android.os.SystemClock
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.orbitd.android.BuildConfig
import io.orbitd.android.MainActivity
import io.orbitd.android.OrbitApplication
import io.orbitd.android.auth.chooseServer
import io.orbitd.android.auth.pressSignIn
import io.orbitd.android.core.auth.AuthState
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A scheduled run's opening turn as its card, on a device over scripts/transcript-fixture.py's SCHEDULED_RUN mode (a loopback
 * fixture, not a deployment; docs/mocks/scheduled-run-opening-card): folded and expanded, light and dark — and the ordinary turn
 * under it keeping the reader's bubble. Screenshots land in files/a06-reader, where reader-device-test.sh collects them.
 */
@RunWith(AndroidJUnit4::class)
class ScheduledRunCardDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val instrument get() = InstrumentationRegistry.getInstrumentation()
    private val app get() = instrument.targetContext.applicationContext as OrbitApplication
    private val server get() = InstrumentationRegistry.getArguments().getString("a06_server") ?: "http://127.0.0.1:18766"
    private val evidence get() = File(app.filesDir, "a06-reader").also { it.mkdirs() }

    @Test fun theOpeningTurnIsTheScheduledRunStartedCard() {
        instrument.sendStatus(0, Bundle().apply { putString("a06_pid", Process.myPid().toString()) })
        File(evidence, "identity.txt").writeText("sha=${BuildConfig.SOURCE_SHA}\ndirty=${BuildConfig.SOURCE_DIRTY}\nsdk=${android.os.Build.VERSION.SDK_INT}\n")
        try {
            login()
            control("{\"reset\":true,\"mode\":\"SCHEDULED_RUN\"}")
            awaitText("Long conversation")
            compose.onNodeWithText("Long conversation").performClick()
            awaitText("Done — SG shows the same readiness day")
            compose.waitUntil(15_000) { compose.onAllNodesWithText("Reconnecting", substring = true).fetchSemanticsNodes().isEmpty() }
            // At the tail, the ordinary turn keeps the reader's bubble.
            assertTrue("the ordinary turn keeps the reader's bubble", exists(hasTestTag("user-bubble")))

            // The opening turn, scrolled into view: the run it starts, what carries over — never the reader's bubble.
            scrollTo(hasTestTag("turn-scheduled-run"))
            compose.waitUntil(15_000) { exists(hasTestTag("turn-scheduled-run")) }
            val card = hasAnyAncestor(hasTestTag("event:1"))
            listOf("Scheduled run started", "Run 17", "Asked: “Create scheduled tasks separately for US_TTP, EU_TTP, and SG with app_id = 55”",
                "No change · Sep 27", "+2 more").forEach { word ->
                assertTrue("folded card says: $word", exists(hasText(word, substring = true) and card))
            }
            listOf("You", "Copy message", "<scheduled-run>").forEach { word ->
                assertTrue("no $word on the card's turn", !exists(hasText(word, substring = true) and card))
            }
            capture("scheduled-run-folded-light")
            scrollTo(hasText("Show details") and card)
            listOf("Run 17 · planned 18:00 Asia/Singapore", "Open the scheduled task ↗", "Show what the agent was handed").forEach { word ->
                assertTrue("folded card says: $word", exists(hasText(word, substring = true) and card))
            }

            // Expanded: every key with its first-reported day.
            compose.onNode(hasText("Show details") and card).performClick()
            awaitText("Hide details")
            scrollTo(hasText("Hide details") and card)
            listOf("olap-ready:euttp:app55:20260910", "Sep 18", "Sep 14", "baseline", "+1 more").forEach { word ->
                assertTrue("expanded card says: $word", exists(hasText(word, substring = true) and card))
            }
            capture("scheduled-run-expanded-light")

            // Dark: the same card, expanded again where the recreate folded it.
            shell("cmd uimode night yes")
            awaitText("EU-TTP readiness check, 18:00 daily")
            scrollTo(hasTestTag("turn-scheduled-run"))
            compose.waitUntil(15_000) { exists(hasTestTag("turn-scheduled-run")) }
            if (exists(hasText("Show details") and card)) {
                scrollTo(hasText("Show details") and card)
                compose.onNode(hasText("Show details") and card).performClick()
                awaitText("Hide details")
            }
            scrollTo(hasText("Hide details") and card)
            capture("scheduled-run-expanded-dark")

            // Folded again, in dark, from the top.
            compose.onNode(hasText("Hide details") and card).performClick()
            awaitText("Show details")
            scrollTo(hasTestTag("turn-scheduled-run"))
            compose.waitForIdle()
            capture("scheduled-run-folded-dark")
            File(evidence, "scheduled-run-result.txt").writeText("PASS\n")
        } catch (failure: Throwable) {
            capture("scheduled-run-failure")
            File(evidence, "scheduled-run-result.txt").writeText(failure.stackTraceToString())
            throw failure
        } finally {
            shell("cmd uimode night no")
            control("{\"stream\":false,\"denial\":0}")
            runBlocking { app.session.logout() }
        }
    }

    private fun login() {
        compose.waitUntil(10_000) { app.session.state.value !is AuthState.Restoring }
        assertTrue(app.session.state.value is AuthState.SignedOut)
        control("{\"reset\":true}")
        compose.chooseServer(server)
        compose.onNodeWithText("Email").performTextReplacement("a06@example.test")
        compose.onNodeWithText("Password").performTextReplacement("a06-fixture-password")
        compose.pressSignIn()
        compose.waitUntil(15_000) { app.session.state.value is AuthState.SignedIn && app.realtime.state.value.directoryFresh }
    }

    private fun scrollTo(target: SemanticsMatcher) {
        compose.onNodeWithTag("transcript-list").performScrollToNode(target)
    }

    private fun exists(matcher: SemanticsMatcher) = compose.onAllNodes(matcher, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
    private fun awaitText(text: String) {
        compose.waitUntil(15_000) { compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() }
    }
    private fun control(body: String) {
        (URL("$server/__control").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"; doOutput = true; connectTimeout = 5_000; readTimeout = 5_000
            outputStream.use { it.write(body.toByteArray()) }; check(responseCode == 200); inputStream.close(); disconnect()
        }
    }
    private fun shell(command: String): String =
        ParcelFileDescriptor.AutoCloseInputStream(instrument.uiAutomation.executeShellCommand(command)).bufferedReader().use { it.readText() }
    private fun capture(name: String) {
        SystemClock.sleep(300)
        val bitmap = instrument.uiAutomation.takeScreenshot()
        File(evidence, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }
}

package io.orbitd.android.reader

import android.content.res.Configuration
import android.graphics.Bitmap
import android.os.Bundle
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

/** Captures the actual transcript over the authenticated fixture. Run once per system theme. */
@RunWith(AndroidJUnit4::class)
class ScheduledRunCardDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val instrument get() = InstrumentationRegistry.getInstrumentation()
    private val app get() = instrument.targetContext.applicationContext as OrbitApplication
    private val server get() = InstrumentationRegistry.getArguments().getString("a06_server") ?: "http://127.0.0.1:18766"
    private val evidence get() = File(app.filesDir, "a06-reader").also { it.mkdirs() }
    private val card = hasAnyAncestor(hasTestTag("event:1"))

    @Test fun theOpeningTurnIsTheScheduledRunStartedCard() {
        instrument.sendStatus(0, Bundle().apply { putString("a06_pid", Process.myPid().toString()) })
        File(evidence, "identity.txt").writeText("sha=${BuildConfig.SOURCE_SHA}\ndirty=${BuildConfig.SOURCE_DIRTY}\nsdk=${android.os.Build.VERSION.SDK_INT}\n")
        try {
            login()
            awaitText("EU-TTP scheduled run")
            compose.onNodeWithText("EU-TTP scheduled run").performClick()
            awaitText("I'll work out the target business day first")
            val theme = if (compose.activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK ==
                Configuration.UI_MODE_NIGHT_YES) "dark" else "light"
            fun followLatest() {
                val jump = hasContentDescription("Jump to latest")
                if (compose.onAllNodes(jump).fetchSemanticsNodes().isNotEmpty()) {
                    compose.onNode(jump).performClick()
                    compose.waitUntil(3_000) { compose.onAllNodes(jump).fetchSemanticsNodes().isEmpty() }
                }
            }
            fun captureCard(state: String) {
                followLatest()
                compose.onNodeWithText("Scheduled run started").assertIsDisplayed()
                compose.onNodeWithText("Show what the agent was handed").assertIsDisplayed()
                compose.onNodeWithContentDescription("Jump to latest").assertDoesNotExist()
                compose.onNodeWithTag("user-bubble").assertDoesNotExist()
                capture("$state-$theme")
            }

            compose.onNode(hasText("+2 more") and card).assertIsDisplayed()
            compose.onNode(hasText("Run 17 · planned 18:00 Asia/Singapore", substring = true) and card).assertIsDisplayed()
            captureCard("folded")
            compose.onNode(hasText("Show details") and card).performClick()
            compose.onNode(hasText("Hide details") and card).assertIsDisplayed()
            compose.onNode(hasText("Sep 18") and card).assertIsDisplayed()
            compose.onNode(hasText("baseline") and card).assertIsDisplayed()
            captureCard("expanded")

            compose.onNode(hasText("Show what the agent was handed") and card).performClick()
            val raw = hasTestTag("record:1:scheduledRun:raw:words")
            followLatest()
            compose.onNode(raw).assertIsDisplayed()
            capture("raw-$theme")
        } catch (failure: Throwable) {
            capture("scheduled-run-failure")
            throw failure
        } finally {
            runBlocking { app.session.logout() }
        }
    }

    private fun login() {
        compose.waitUntil(10_000) { app.session.state.value !is AuthState.Restoring }
        assertTrue(app.session.state.value is AuthState.SignedOut)
        control("{\"reset\":true,\"mode\":\"SCHEDULED_RUN\"}")
        compose.chooseServer(server)
        compose.onNodeWithText("Email").performTextReplacement("a06@example.test")
        compose.onNodeWithText("Password").performTextReplacement("a06-fixture-password")
        compose.pressSignIn()
        compose.waitUntil(15_000) { app.session.state.value is AuthState.SignedIn && app.realtime.state.value.directoryFresh }
    }

    private fun awaitText(text: String) {
        compose.waitUntil(15_000) { compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() }
    }
    private fun control(body: String) {
        (URL("$server/__control").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"; doOutput = true; connectTimeout = 5_000; readTimeout = 5_000
            outputStream.use { it.write(body.toByteArray()) }; check(responseCode == 200); inputStream.close(); disconnect()
        }
    }
    private fun capture(name: String) {
        SystemClock.sleep(300) // Let platform window/toolbar animations settle outside the Compose clock.
        val bitmap = instrument.uiAutomation.takeScreenshot()
        File(evidence, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }
}

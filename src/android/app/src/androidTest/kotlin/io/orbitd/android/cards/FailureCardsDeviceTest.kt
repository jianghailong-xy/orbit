package io.orbitd.android.cards

import android.graphics.Bitmap
import android.os.Bundle
import android.os.Process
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
import io.orbitd.android.core.protocol.Wire
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * The failure cards and marks (docs/mocks/session-failure-cards), one journey per board row against the controlled
 * fixture: the session-list row says the class's mark as a chip at the right end of its second line, and the card under
 * the conversation says the class's title and sentence, in its tone. Captures land in files/a08-cards for the run's
 * evidence directory. Real Activity -> AuthSession -> HTTP -> the fixture; not a deployed account.
 */
@RunWith(AndroidJUnit4::class)
class FailureCardsDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val instrument get() = InstrumentationRegistry.getInstrumentation()
    private val app get() = instrument.targetContext.applicationContext as OrbitApplication
    private val server = "http://127.0.0.1:18768"
    private val output get() = File(app.filesDir, "a08-cards").also { it.mkdirs() }
    private fun http(path: String, body: String? = null): JsonObject = (URL(server + path).openConnection() as HttpURLConnection).run {
        connectTimeout = 5000; readTimeout = 5000
        if (body != null) { requestMethod = "POST"; doOutput = true; outputStream.use { it.write(body.toByteArray()) } }
        try { check(responseCode == 200); Wire.json.parseToJsonElement(inputStream.bufferedReader().use { it.readText() }).jsonObject } finally { disconnect() }
    }
    private fun await(text: String) { compose.waitUntil(15_000) { compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() } }
    private fun capture(name: String) {
        instrument.uiAutomation.takeScreenshot().let { bitmap -> File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }; bitmap.recycle() }
    }

    /** Signed in on the fixture's failure case [name], the session's row in view with the class's mark on it. */
    private fun login(name: String) {
        instrument.sendStatus(0, Bundle().apply { putString("a08_pid", Process.myPid().toString()) })
        File(output, "identity.txt").writeText("sha=${BuildConfig.SOURCE_SHA}\ndirty=${BuildConfig.SOURCE_DIRTY}\n")
        http("/__control", """{"reset":true,"case":"failure-$name"}""")
        compose.waitUntil(10_000) { app.session.state.value !is AuthState.Restoring }
        compose.chooseServer(server)
        compose.onNodeWithText("Email").performTextReplacement("a08@example.test")
        compose.onNodeWithText("Password").performTextReplacement("a08-fixture-password")
        compose.pressSignIn()
        compose.waitUntil(15_000) { app.session.state.value is AuthState.SignedIn && app.realtime.state.value.directoryFresh }
        await("Card verification")
    }

    /** The board row [name]: its mark chip on the session's row, then the card's title and sentence under the conversation. */
    private fun board(name: String, mark: String?, title: String, body: String) {
        try {
            login(name)
            if (mark != null) { await(mark); capture("failure-$name-row") }
            compose.onNodeWithText("Card verification").performClick()
            await(title); await(body)
            capture("failure-$name-card")
            File(output, "failure-$name-result.txt").writeText("PASS\n")
        } catch (error: Throwable) {
            capture("failure-$name-failed"); throw error
        } finally {
            File(output, "failure-$name-journal.json").writeText(http("/__stats").toString())
            runBlocking { app.session.logout() }
        }
    }

    @Test fun harnessNothingRan() = board("harness-empty", "Orbit error", "Orbit hit a problem",
        "This wasn't caused by your message or your task. Nothing had run yet, so it's safe to try again.")
    @Test fun harnessWorkHadRun() = board("harness-work", "Orbit error", "Orbit hit a problem",
        "Some steps had already run. Continue picks up from there.")
    @Test fun harnessRetryArmed() = board("harness-armed", "Retrying", "Orbit hit a problem", "Trying again in")
    @Test fun limitReached() = board("limit", "Limit reached", "5-hour limit reached", "studio-mac's limit on Claude is used up.")
    @Test fun providerUnavailable() = board("unavailable", "Provider unavailable", "Provider unavailable",
        "Claude couldn't answer. Your message didn't cause this.")
    @Test fun signInRefused() = board("auth-refused", "Sign-in needed", "Sign in to Claude Code",
        "studio-mac's Claude Code sign-in was refused. Sign in again, then retry.")
    @Test fun accountNeedsAttention() = board("auth-account", "Sign-in needed", "Claude account needs attention",
        "Claude said: \"Credit balance is too low\". Fix it in your Claude account, then retry.")
    @Test fun setupNeeded() = board("setup", "Setup needed", "studio-mac isn't ready for this run", "Claude Code isn’t installed on studio-mac")
    @Test fun messageRefused() = board("request", "Message refused", "Claude refused this message",
        "Sending it again will get the same answer. Change the message and send it.")
    @Test fun checkFailed() = board("task-check", "Check failed", "The task's check failed",
        "The command exited with 1. The task expects 0.")
    @Test fun waitingForPrerequisite() = board("policy-gate", "Waiting for prerequisite", "Waiting for a prerequisite",
        "doesn't have the work this task depends on yet. Orbit stopped the run before it started.")
    @Test fun unclassifiedFailure() = board("none", "Failed", "This run failed", "The engine exited unexpectedly.")

    /** Show details, on every card: the raw error, the code and the session id, with Copy. */
    @Test fun detailsHoldTheRawErrorTheCodeAndTheSessionId() {
        try {
            login("none")
            compose.onNodeWithText("Card verification").performClick()
            await("This run failed")
            compose.onNodeWithTag("session-failure-card:details-toggle").performClick()
            await("Code: UNCLASSIFIED")
            await("Session id:")
            capture("failure-none-details")
            File(output, "failure-none-details-result.txt").writeText("PASS\n")
        } catch (error: Throwable) {
            capture("failure-none-details-failed"); throw error
        } finally {
            File(output, "failure-none-details-journal.json").writeText(http("/__stats").toString())
            runBlocking { app.session.logout() }
        }
    }
}

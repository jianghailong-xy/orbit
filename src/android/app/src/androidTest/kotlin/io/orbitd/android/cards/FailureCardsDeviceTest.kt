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
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * The failure cards and marks (docs/mocks/session-failure-cards), one pass over every board row against the controlled
 * fixture: the session-list row says the class's mark as a chip at the right end of its second line, and the card under
 * the conversation says the class's title and sentence, in its tone. Captures land in files/a08-cards for the run's
 * evidence directory. Real Activity -> AuthSession -> HTTP -> the fixture; not a deployed account.
 *
 * One sign-in, one walk: the login page's remembered-email focus has crashed a second sign-in under the test's frame
 * clock, so each case after the first is switched on the fixture and re-read, never signed in again.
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
    /** A mark's chip, on the unmerged tree: the clickable row merges its descendants' text away from the merged one. */
    private fun awaitTag(tag: String) { compose.waitUntil(15_000) { compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() } }
    private fun capture(name: String) {
        instrument.uiAutomation.takeScreenshot().let { bitmap -> File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }; bitmap.recycle() }
    }
    /** Back to the directory, as the device's back button does it (the project's device tests). */
    private fun EspressolessBack() = compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }

    /** The board's rows: the fixture case, the row's mark, the card's title and sentence, and the press the board draws on it. */
    private data class BoardRow(val name: String, val mark: String, val title: String, val body: String, val press: String? = null)
    private val rows = listOf(
        BoardRow("harness-empty", "ORBIT_ERROR", "Orbit hit a problem",
            "This wasn't caused by your message or your task. Nothing had run yet, so it's safe to try again."),
        BoardRow("harness-work", "ORBIT_ERROR", "Orbit hit a problem",
            "Some steps had already run. Continue picks up from there."),
        BoardRow("harness-armed", "RETRYING", "Orbit hit a problem", "Trying again in"),
        BoardRow("limit", "LIMIT_REACHED", "5-hour limit reached", "studio-mac's limit on Claude is used up.",
            "Switch account or model"),
        BoardRow("unavailable", "PROVIDER_UNAVAILABLE", "Provider unavailable", "Claude couldn't answer. Your message didn't cause this.",
            "Retry on Sonnet 5.5"),
        BoardRow("auth-refused", "SIGN_IN_NEEDED", "Sign in to Claude Code",
            "studio-mac's Claude Code sign-in was refused. Sign in again, then retry."),
        BoardRow("auth-account", "SIGN_IN_NEEDED", "Claude account needs attention",
            "Claude said: \"Credit balance is too low\". Fix it in your Claude account, then retry."),
        BoardRow("setup", "SETUP_NEEDED", "studio-mac isn't ready for this run", "Claude Code isn’t installed on studio-mac"),
        BoardRow("request", "MESSAGE_REFUSED", "Claude refused this message",
            "Sending it again will get the same answer. Change the message and send it."),
        BoardRow("task-check", "CHECK_FAILED", "The task's check failed", "The command exited with 1. The task expects 0."),
        BoardRow("policy-gate", "WAITING_FOR_PREREQUISITE", "Waiting for a prerequisite",
            "doesn't have the work this task depends on yet. Orbit stopped the run before it started."),
        // Last: its card opens Show details for the raw error, the code and the session id.
        BoardRow("none", "FAILED", "This run failed", "The engine exited unexpectedly."),
    )
    /** The dark pass, per the review: the marks and three cards — one red, one grey wait, one amber. */
    private val darkRows = rows.filter { it.name in setOf("harness-empty", "limit", "auth-refused") }

    /** One row of the board: its mark chip on the session's list row, then the card's title, sentence and press under the
     * conversation. [suffix] tells the dark pass's captures apart. */
    private fun walk(row: BoardRow, suffix: String) {
        // The row's chip says the class's mark before the page opens (the board's list row); the search bar marks the list
        // fully drawn before the capture.
        awaitTag("session-mark:${row.mark}")
        compose.waitUntil(15_000) { compose.onAllNodesWithText("Search sessions").fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        capture("failure-${row.name}-row$suffix")
        compose.onNodeWithText("Card verification").performClick()
        await(row.title); await(row.body)
        row.press?.let { await(it) }
        compose.waitForIdle()
        capture("failure-${row.name}-card$suffix")
    }

    /** Signed in on the fixture with [firstCase] served, the directory fresh. One sign-in per test: the login page's
     * remembered-email focus has crashed a second sign-in under the test's frame clock. */
    private fun login(firstCase: String) {
        instrument.sendStatus(0, Bundle().apply { putString("a08_pid", Process.myPid().toString()) })
        File(output, "identity.txt").writeText("sha=${BuildConfig.SOURCE_SHA}\ndirty=${BuildConfig.SOURCE_DIRTY}\n")
        // No remembered email: the login page's focus-on-prefill has crashed a sign-in under the test's frame clock.
        File(app.noBackupFilesDir, "orbit/emails.bin").delete()
        http("/__control", """{"reset":true,"case":"failure-$firstCase"}""")
        compose.waitUntil(10_000) { app.session.state.value !is AuthState.Restoring }
        compose.chooseServer(server)
        compose.onNodeWithText("Email").performTextReplacement("a08@example.test")
        compose.onNodeWithText("Password").performTextReplacement("a08-fixture-password")
        compose.pressSignIn()
        compose.waitUntil(15_000) { app.session.state.value is AuthState.SignedIn && app.realtime.state.value.directoryFresh }
        await("Card verification")
    }

    private fun walkAll(board: List<BoardRow>, suffix: String, result: String) {
        try {
            login(board.first().name)
            for ((i, row) in board.withIndex()) {
                if (i > 0) {
                    http("/__control", """{"reset":true,"case":"failure-${row.name}"}""")
                    runBlocking { app.realtime.refreshDirectory() }
                }
                walk(row, suffix)
                if (row.name == "none") {
                    compose.onNodeWithTag("session-failure-card:details-toggle").performClick()
                    await("Code: UNCLASSIFIED")
                    await("Session id:")
                    capture("failure-none-details")
                }
                EspressolessBack()
                await("Card verification")
            }
            File(output, "$result-result.txt").writeText("PASS\n")
        } catch (error: Throwable) {
            capture("$result-failed"); throw error
        } finally {
            File(output, "$result-journal.json").writeText(http("/__stats").toString())
            runBlocking { app.session.logout() }
        }
    }

    @Test fun theBoardsCardsAndMarks() = walkAll(rows, "", "failure-cards")

    /** The board's dark half (the review): the marks and three cards — one red, one grey wait, one amber. The run script
     * sets the device to night mode for this test (A08_NIGHT=yes). */
    @Test fun theBoardsDark() = walkAll(darkRows, "-dark", "failure-cards-dark")
}

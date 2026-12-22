package io.orbitd.android.drive

import android.content.pm.ActivityInfo
import android.graphics.Bitmap
import android.os.Bundle
import android.os.Process
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import androidx.media3.ui.PlayerView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.orbitd.android.MainActivity
import io.orbitd.android.OrbitApplication
import io.orbitd.android.auth.chooseServer
import io.orbitd.android.auth.pressSignIn
import io.orbitd.android.core.auth.AuthState
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * A video in Drive on the emulator against the composer fixture's Video folder (scripts/composer-fixture.py), walking board
 * docs/mocks/drive-video-player/02-clients.html ④: a .webm plays on black from its play link, ⓘ shows its details, and an .mkv
 * whose bytes no player reads says so with Open with… and Download. Each page is captured a few seconds after it opens, before
 * anything is asserted, so the same test on an app from before the player photographs what that app shows.
 * Run it with `A07_TEST=io.orbitd.android.drive.DriveVideoDeviceTest scripts/composer-device-test.sh`.
 */
@RunWith(AndroidJUnit4::class)
class DriveVideoDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val instrument get() = InstrumentationRegistry.getInstrumentation()
    private val app get() = instrument.targetContext.applicationContext as OrbitApplication
    private val server get() = InstrumentationRegistry.getArguments().getString("a07_server") ?: "http://127.0.0.1:18767"
    private val evidence get() = File(app.filesDir, "a07-composer").apply { mkdirs() }

    @Test fun frames() {
        // The device script reads the app's pid from this status to collect its logcat and the captures.
        instrument.sendStatus(0, Bundle().apply { putString("a07_pid", Process.myPid().toString()) })
        try {
            login()
            compose.onNodeWithContentDescription("Open navigation").performClick()
            await { compose.onAllNodes(drawerRow("Drive")).fetchSemanticsNodes().isNotEmpty() }
            compose.onNode(drawerRow("Drive")).performClick()
            await { exists("drive-entry:Video") }
            compose.onNodeWithTag("drive-entry:Video").performClick()
            await { exists("drive-entry:Episode 02.webm") }
            capture("v-list")

            compose.onNodeWithTag("drive-entry:Episode 02.webm").performClick()
            opened()
            await { exists("drive-video-player") }
            val playerView = findPlayerView()
            compose.runOnUiThread { playerView.showController() }
            SystemClock.sleep(300)
            capture("v-play")
            val played = stats().contains("/api/drive/entries/ep2/download-link")
            assertTrue("the page asked for a play link", played)
            assertFalse("the Chat button stays off a video (owner 12-03)", exists("drive-chat-button"))
            assertTrue("details icon appears once the video entry loads", exists("drive-video-details"))

            // Fullscreen button is shown on PlayerView, hides the app bar in landscape, and Back restores portrait.
            val fullscreenButton = requireNotNull(playerView.findViewById<View>(androidx.media3.ui.R.id.exo_fullscreen)) {
                "PlayerView has no exo_fullscreen button"
            }
            assertEquals("fullscreen button is visible", View.VISIBLE, fullscreenButton.visibility)
            compose.runOnUiThread { fullscreenButton.performClick() }
            await { !exists("app-bar") }
            assertEquals(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE, compose.activity.requestedOrientation)
            SystemClock.sleep(800)
            compose.runOnUiThread { playerView.showController() }
            SystemClock.sleep(300)
            capture("v-fullscreen")
            compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
            await { exists("app-bar") }
            assertEquals(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED, compose.activity.requestedOrientation)
            SystemClock.sleep(800)

            compose.onNodeWithTag("drive-video-details").performClick()
            await { exists("drive-video-sheet") }
            SystemClock.sleep(800)
            capture("v-details")
            compose.onNodeWithTag("drive-video-sheet").performTouchInput { swipeDown() }
            SystemClock.sleep(800)

            compose.onNodeWithContentDescription("Back").performClick()
            await { exists("drive-entry:Episode 01.mkv") }
            assertTrue("the folder has the top-bar Chat button again", exists("drive-chat-button"))
            compose.onNodeWithTag("drive-entry:Episode 01.mkv").performClick()
            opened()
            // The player gives up on the .mkv's bytes a few seconds after it starts reading them; wait for its card to photograph.
            // The card is composed when the test clock next runs, and releasing the player holds the main thread for a moment before it is drawn.
            runCatching { await { exists("drive-video-card") } }
            compose.waitForIdle(); SystemClock.sleep(1500)
            capture("v-unplayable")
            await { exists("drive-video-card") }
            compose.onNodeWithText("This phone can't play this video").assertExists()
            compose.onNodeWithTag("drive-video-download").assertTextContains("Download (883 MB)")
            File(evidence, "drive-video-result.txt").writeText("PASS\n")
        } catch (e: Throwable) {
            capture("drive-video-failure"); File(evidence, "drive-video-result.txt").writeText(e.stackTraceToString()); throw e
        } finally {
            runBlocking { app.session.logout() }
        }
    }

    /** The file's page is up (an app from before the player has it too), and a few seconds for it to load and play. */
    private fun opened() {
        await { exists("drive-file") }
        SystemClock.sleep(4000)
    }
    private fun exists(tag: String) = compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
    private fun findPlayerView(): PlayerView {
        var found: PlayerView? = null
        compose.runOnUiThread {
            fun walk(view: View): PlayerView? = when {
                view is PlayerView -> view
                view is ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { walk(view.getChildAt(it)) }
                else -> null
            }
            found = walk(compose.activity.window.decorView)
        }
        return requireNotNull(found) { "No PlayerView in view hierarchy" }
    }
    private fun await(timeout: Long = 20_000, condition: () -> Boolean) = compose.waitUntil(timeout, condition)
    private fun drawerRow(text: String) = hasText(text) and SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Tab)
    private fun login() {
        compose.waitUntil(10000) { app.session.state.value !is AuthState.Restoring }
        runBlocking { app.session.logout() }; request("/__control", """{"reset":true}""")
        compose.waitUntil(15000) { compose.onAllNodesWithText("Welcome back").fetchSemanticsNodes().isNotEmpty() }
        compose.chooseServer(server)
        compose.onNodeWithText("Email").performTextReplacement("a07@example.test")
        compose.onNodeWithText("Password").performTextReplacement("a07-fixture-password")
        compose.pressSignIn()
        compose.waitUntil(15000) { app.session.state.value is AuthState.SignedIn && app.realtime.state.value.directoryFresh }
    }
    private fun request(path: String, body: String? = null): String = (URL(server + path).openConnection() as HttpURLConnection).run {
        connectTimeout = 5000; readTimeout = 5000
        if (body != null) { requestMethod = "POST"; doOutput = true; outputStream.use { it.write(body.toByteArray()) } }
        check(responseCode == 200); inputStream.bufferedReader().use { it.readText() }.also { disconnect() }
    }
    private fun stats() = request("/__stats")
    private fun capture(name: String) {
        SystemClock.sleep(300)
        val shot = (1..3).firstNotNullOfOrNull { instrument.uiAutomation.takeScreenshot() ?: run { SystemClock.sleep(1000); null } }
        if (shot == null) { File(evidence, "missing-captures.txt").appendText("$name\n"); return }
        File(evidence, "$name.png").outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) }; shot.recycle()
    }
}

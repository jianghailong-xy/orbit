package io.orbitd.android.reader

import android.graphics.Bitmap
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
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The guest view's held message (board docs/mocks/guest-held-message, frames 5–6) on a device over scripts/guest-fixture.py: a message
 * of the guest's own still translating wears the "Translating…" chip; one whose translation failed says so, with Retry · Send as written
 * · Cancel, and Retry takes it back to translating. Screenshots land in files/guest.
 */
@RunWith(AndroidJUnit4::class)
class GuestHeldDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val app get() = instrumentation.targetContext.applicationContext as OrbitApplication
    private val server = InstrumentationRegistry.getArguments().getString("guest_server") ?: "http://127.0.0.1:18768"
    private val evidence get() = File(app.filesDir, "guest").also { it.mkdirs() }
    private val translating = "01a0cca7-8609-70ed-a0e2-d4b55b8c0004"
    private val failed = "01a0cca7-8609-70ed-a0e2-d4b55b8c0005"

    @Test fun theHeldMessage() {
        instrumentation.sendStatus(0, android.os.Bundle().apply { putString("guest_pid", android.os.Process.myPid().toString()) })
        compose.waitUntil(10_000) { app.session.state.value !is AuthState.Restoring }
        assertTrue("Requires a signed-out debug installation", app.session.state.value is AuthState.SignedOut)
        evidence.listFiles()?.forEach { it.delete() }
        try {
            compose.chooseServer(server)
            compose.onNodeWithText("Email").performTextReplacement("bo@example.test")
            compose.onNodeWithText("Password").performTextReplacement("guest-fixture-password")
            compose.pressSignIn()
            compose.waitUntil(30_000) { app.session.state.value is AuthState.SignedIn }

            open(translating)
            await { exists(hasText("Translating…")) }
            assertTrue(exists(hasText("好的，请直接修复，然后跑一遍测试")))
            // The system's clipboard-paste toast (the composer reads the clip) is gone after a few seconds.
            SystemClock.sleep(5_000)
            capture("held-translating")

            open(failed)
            await { exists(hasText("Retry")) }
            assertTrue(exists(hasText("Send as written")) && exists(hasText("Cancel")))
            capture("held-failed")

            // Retry runs the translation again: the bubble goes back to its chip, and the failure line is gone.
            compose.onNodeWithText("Retry").performClick()
            await { exists(hasText("Translating…")) }
            assertTrue(!exists(hasText("Send as written")))
            capture("held-retried")
            File(evidence, "result.txt").writeText("PASS\n")
        } catch (failure: Throwable) {
            File(evidence, "failure.txt").writeText(failure.stackTraceToString())
            runCatching { capture("failure") }
            throw failure
        } finally {
            runBlocking { app.session.logout() }
        }
    }

    /** A session link, delivered as one arrives (GuestDeviceTest's way). */
    private fun open(id: String) {
        compose.activityRule.scenario.onActivity { activity ->
            val original = activity.intent
            MainActivity::class.java.getDeclaredMethod("onNewIntent", android.content.Intent::class.java).apply { isAccessible = true }
                .invoke(activity, android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse("orbit-session:$id"))
                    .setClass(activity, MainActivity::class.java))
            activity.intent = original
        }
        await { exists(hasText("Shared by Ana")) }
    }
    private fun exists(matcher: SemanticsMatcher) = compose.onAllNodes(matcher, true).fetchSemanticsNodes().isNotEmpty()
    private fun await(condition: () -> Boolean) = compose.waitUntil(30_000, condition)
    private fun settle() {
        compose.waitForIdle()
        instrumentation.waitForIdleSync()
        instrumentation.uiAutomation.waitForIdle(300, 5_000)
    }
    private fun capture(name: String) {
        settle()
        SystemClock.sleep(800)
        var bitmap: Bitmap? = null
        repeat(3) { if (bitmap == null) bitmap = instrumentation.uiAutomation.takeScreenshot() ?: run { SystemClock.sleep(500); null } }
        val shot = bitmap ?: run { File(evidence, "$name.missing").writeText("takeScreenshot returned null 3 times\n"); return }
        File(evidence, "$name.png").outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) }
        shot.recycle()
    }
}

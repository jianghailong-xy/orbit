package io.orbitd.android.directory

import android.graphics.Bitmap
import android.graphics.Rect
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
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
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * On-device verification of Option 1 (strict hierarchy: Back on pushed pages, drawer gesture at destination roots only):
 * 1. At Workspace root: `drawer-edge` is present and WindowManager registers its 200 dp left-edge `systemGestureExclusion`.
 * 2. On Session detail (pushed route): `drawer-edge` is absent, both View and WindowManager `mSystemGestureExclusion` are empty
 *    (leaving the entire left edge for Android system Back), and neither left-edge nor mid-screen horizontal right swipes open
 *    the drawer.
 * 3. After Back returns to Workspace root: `mSystemGestureExclusion` is restored and a left-edge right swipe opens the drawer.
 */
@RunWith(AndroidJUnit4::class)
class DrawerBackGestureDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val app get() = instrumentation.targetContext.applicationContext as OrbitApplication
    private val evidence get() = File(app.filesDir, "drawer-back").also { it.mkdirs() }

    private val alpha = "34A05cWorkspaceAlpha01"
    private val folderId = "34A05cFolderResearch01"
    private val review = "34A05cSessionReview001"
    private val fillerIds = (2..10).map { "34A05cSessionFiller00$it" }

    @Test fun sessionDetailReleasesLeftEdgeToBackAndRootOpensDrawer() {
        compose.waitUntil(10_000) { app.session.state.value !is AuthState.Restoring }
        assertTrue("Requires a clean signed-out debug install", app.session.state.value is AuthState.SignedOut)
        evidence.listFiles()?.forEach { it.delete() }
        val log = File(evidence, "wm-exclusion.txt").also { it.writeText("") }

        MockWebServer().use { server ->
            server.dispatcher = fixture()
            try {
                compose.chooseServer(server.url("/").toString())
                compose.onNodeWithText("Email").performTextReplacement("gesture@example.test")
                compose.onNodeWithText("Password").performTextReplacement("gesture-fixture-password")
                compose.pressSignIn()
                compose.waitUntil(20_000) { app.session.state.value is AuthState.SignedIn && app.realtime.state.value.directoryFresh }
                await { exists(hasText("Review navigation") and hasClickAction()) }

                // 1. Workspace root: drawer toggle + left-edge exclusion active in View and WindowManager.
                compose.onNodeWithContentDescription("Open navigation").assertExists()
                compose.onNodeWithTag("drawer-edge").assertExists()
                val rootRects = exclusionRects()
                assertEquals("Root has one left-edge exclusion strip for the drawer", 1, rootRects.size)
                val wmRoot = wmSystemGestureExclusion()
                log.appendText("root view=$rootRects wm=$wmRoot\n")
                assertTrue("WindowManager must hold the root left-edge exclusion: $wmRoot", wmRoot != "SkRegion()")
                capture("01-root-list")

                // 2. Open Session detail: Back button shown, user bubble + plain assistant prose (no fallback headings/Copy message),
                //    and drawer-edge + WindowManager exclusion completely cleared.
                compose.onNodeWithText("Review navigation").performClick()
                await { exists(hasContentDescription("Back")) }
                await { exists(hasText("Swiping right from the left edge", substring = true)) }
                settle()
                compose.onNodeWithTag("user-bubble", useUnmergedTree = true).assertExists()
                listOf("User message", "Assistant message", "Copy message").forEach { word ->
                    compose.onAllNodesWithText(word, useUnmergedTree = true).assertCountEquals(0)
                }
                compose.onAllNodesWithTag("drawer-edge").assertCountEquals(0)
                assertTrue("Session detail must not hold View systemGestureExclusion", exclusionRects().isEmpty())
                val wmSession = wmSystemGestureExclusion()
                log.appendText("session view=${exclusionRects()} wm=$wmSession\n")
                assertEquals("WindowManager must release the full left edge to system Back on Session detail", "SkRegion()", wmSession)
                capture("02-session-detail")

                val decor = compose.activity.window.decorView
                val width = decor.width
                val centerY = decor.height / 2

                // 3. Both left-edge and mid-screen horizontal right swipes on Session detail must NOT open the drawer.
                injectSwipe(startX = 2f, endX = width * 0.85f, y = centerY.toFloat())
                settle()
                compose.onNodeWithContentDescription("Back").assertExists()
                compose.onAllNodesWithTag("drawer-scrim").assertCountEquals(0)
                compose.onNodeWithTag("drawer:settings").assertIsNotDisplayed()

                injectSwipe(startX = width * 0.15f, endX = width * 0.85f, y = centerY.toFloat())
                settle()
                compose.onNodeWithContentDescription("Back").assertExists()
                compose.onAllNodesWithTag("drawer-scrim").assertCountEquals(0)
                compose.onNodeWithTag("drawer:settings").assertIsNotDisplayed()
                capture("03-session-after-swipes")

                // 4. Back returns cleanly to Workspace root and restores the drawer left-edge exclusion.
                instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
                await { exists(hasContentDescription("Open navigation")) }
                settle()
                compose.onNodeWithContentDescription("Back").assertDoesNotExist()
                compose.onAllNodesWithTag("drawer-scrim").assertCountEquals(0)
                assertEquals("Back at root restores View left-edge exclusion", 1, exclusionRects().size)
                val wmRestored = wmSystemGestureExclusion()
                log.appendText("restored view=${exclusionRects()} wm=$wmRestored\n")
                assertTrue("WindowManager restores root left-edge exclusion: $wmRestored", wmRestored != "SkRegion()")
                capture("04-back-at-root")

                // 5. Enter a Folder (pushed page): WindowManager exclusion clears and left-edge swipe does NOT open the drawer.
                await { exists(hasText("Research")) }
                compose.onNodeWithText("Research").performClick()
                await { exists(hasContentDescription("Back")) }
                settle()
                compose.onAllNodesWithTag("drawer-edge").assertCountEquals(0)
                assertEquals("Folder page must release left-edge exclusion to system Back", "SkRegion()", wmSystemGestureExclusion())
                injectSwipe(startX = 2f, endX = width * 0.85f, y = centerY.toFloat())
                settle()
                compose.onAllNodesWithTag("drawer-scrim").assertCountEquals(0)

                // 6. Return from the Folder to the session list: left-edge right swipe DIRECTLY OVER a SwipeableSessionRow
                //    must open the drawer (not trigger Complete/Pin row swipe).
                instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
                await { exists(hasContentDescription("Open navigation")) }
                await { exists(hasTestTag("session-swipe:$review")) }
                settle()
                val wmAfterFolder = wmSystemGestureExclusion()
                log.appendText("after-folder view=${exclusionRects()} wm=$wmAfterFolder\n")
                assertTrue("Returning from folder restores WindowManager exclusion: $wmAfterFolder", wmAfterFolder != "SkRegion()")
                val rowBounds = compose.onNodeWithTag("session-swipe:$review").fetchSemanticsNode().boundsInWindow
                val rowY = (rowBounds.top + rowBounds.bottom) / 2f
                injectSwipe(startX = 2f, endX = width * 0.85f, y = rowY)
                await { exists(hasTestTag("drawer-scrim")) }
                settle()
                compose.onNodeWithTag("drawer:settings").assertIsDisplayed()
                compose.onAllNodesWithTag("session-swipe-action:complete", useUnmergedTree = true).assertCountEquals(0)
                assertTrue("Open drawer releases left-edge exclusion so Back closes it", exclusionRects().isEmpty())
                capture("05-folder-return-edge-opens-drawer")

                // 7. Close drawer and verify a mid-row right swipe on the same session row still opens row actions (not the drawer).
                instrumentation.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
                await { !exists(hasTestTag("drawer-scrim")) }
                settle()
                injectSwipe(startX = width * 0.25f, endX = width * 0.70f, y = rowY)
                await { compose.onAllNodesWithTag("session-swipe-action:complete", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
                settle()
                compose.onAllNodesWithTag("drawer-scrim").assertCountEquals(0)
                capture("06-mid-row-swipe-actions")
            } finally {
                app.realtime.selectSession(null)
            }
        }
    }

    private fun exclusionRects(): List<Rect> {
        fun collect(view: View): List<Rect> = view.systemGestureExclusionRects +
            ((view as? ViewGroup)?.let { group -> (0 until group.childCount).flatMap { collect(group.getChildAt(it)) } } ?: emptyList())
        return compose.runOnIdle { collect(compose.activity.window.decorView) }
    }

    private fun wmSystemGestureExclusion(): String {
        val out = instrumentation.uiAutomation.executeShellCommand("dumpsys window").use {
            ParcelFileDescriptor.AutoCloseInputStream(it).bufferedReader().readText()
        }
        return out.lineSequence().firstOrNull { it.contains("mSystemGestureExclusion=") }
            ?.substringAfter("mSystemGestureExclusion=")?.trim().orEmpty()
    }

    private fun injectSwipe(startX: Float, endX: Float, y: Float) {
        val downTime = SystemClock.uptimeMillis()
        val pointer = MotionEvent.PointerProperties().apply { id = 0; toolType = MotionEvent.TOOL_TYPE_FINGER }
        for (step in 0..20) {
            val action = when (step) { 0 -> MotionEvent.ACTION_DOWN; 20 -> MotionEvent.ACTION_UP; else -> MotionEvent.ACTION_MOVE }
            val coords = MotionEvent.PointerCoords().apply {
                x = startX + (endX - startX) * step / 20f
                this.y = y
                pressure = 1f
                size = 1f
            }
            val event = MotionEvent.obtain(downTime, SystemClock.uptimeMillis(), action, 1, arrayOf(pointer), arrayOf(coords),
                0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0)
            assertTrue("Event $step must reach input dispatcher", instrumentation.uiAutomation.injectInputEvent(event, true))
            event.recycle()
            compose.mainClock.advanceTimeByFrame()
            instrumentation.waitForIdleSync()
            SystemClock.sleep(18)
        }
        compose.waitForIdle()
    }

    private fun exists(matcher: SemanticsMatcher) = compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty()
    private fun await(condition: () -> Boolean) = compose.waitUntil(20_000, condition)
    private fun settle() {
        compose.waitForIdle()
        instrumentation.waitForIdleSync()
        instrumentation.uiAutomation.waitForIdle(300, 5_000)
    }
    private fun capture(name: String) {
        settle()
        SystemClock.sleep(400)
        val shot = instrumentation.uiAutomation.takeScreenshot() ?: error("Screenshot failed for $name")
        File(evidence, "$name.png").outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) }
        shot.recycle()
    }

    private fun fixture() = object : Dispatcher() {
        override fun dispatch(request: RecordedRequest): MockResponse {
            val path = request.requestUrl!!.encodedPath
            if (path == "/api/auth/methods") return MockResponse().setResponseCode(404)
            val parts = path.removePrefix("/api/").split('/')
            val isSession = parts.size >= 2 && parts[0] == "sessions" && io.orbitd.android.navigation.ObjectId.same(review, parts[1])
            val body = when {
                path == "/api/auth/login" -> """{"accessToken":"gesture-access","refreshToken":"gesture-refresh","user":{"id":"u1","email":"gesture@example.test","name":"Gesture fixture"}}"""
                path == "/api/users/me" -> """{"id":"u1","email":"gesture@example.test","name":"Gesture fixture"}"""
                path == "/api/workspaces" -> """[{"id":"$alpha","name":"Alpha","runnerId":"r1","enabled":true,"position":0,"createdAt":"2026-10-01T01:00:00.000Z"}]"""
                path == "/api/session-folders" -> """[{"id":"$folderId","workspaceId":"$alpha","name":"Research"}]"""
                path == "/api/runners" -> """[{"id":"r1","name":"Fixture runner","online":true}]"""
                path == "/api/sessions" -> "[" + (listOf(sessionJson(review, "Review navigation")) +
                    fillerIds.mapIndexed { idx, id -> sessionJson(id, "Session item ${idx + 2}") }).joinToString(",") + "]"
                isSession && parts.size == 2 -> sessionJson(review, "Review navigation")
                isSession && parts.last() == "page" -> """{"events":[{"seq":1,"type":"user","turnId":"turn-1","ts":"2026-10-09T01:00:00Z","payload":{"text":"Check left-edge Back vs side drawer on Session detail."}},{"seq":2,"type":"assistant","turnId":"turn-1","ts":"2026-10-09T01:00:05Z","payload":{"text":"Swiping right from the left edge belongs to Back on Session detail, and opens the drawer at the workspace root."}}],"hasMore":false,"lastSeq":2,"latestSeq":2}"""
                path.endsWith("/events") -> return MockResponse().setHeader("Content-Type", "text/event-stream")
                    .setChunkedBody(": ok\n\n".repeat(120), 6)
                    .throttleBody(6, 5, java.util.concurrent.TimeUnit.SECONDS)
                path.startsWith("/api/wiki") -> return MockResponse().setResponseCode(404).setHeader("Content-Type", "application/json")
                    .setBody("""{"code":"WIKI_DISABLED","message":"The wiki is off."}""")
                request.method == "GET" -> "[]"
                else -> "{}"
            }
            return MockResponse().setHeader("Content-Type", "application/json").setBody(body)
        }
    }

    private fun sessionJson(id: String, title: String) = """{"id":"$id","title":"$title","status":"AWAITING_INPUT","runState":"AWAITING_INPUT","lifecycleState":"OPEN",
        "agent":{"id":"$alpha","name":"Alpha"},"agentId":"$alpha","createdAt":"2026-10-08T08:00:00Z","lastTurnAt":"2026-10-09T01:00:00Z",
        "capabilities":{"canComplete":true,"canRestore":false},"tags":[],"pendingApprovals":0}"""
}

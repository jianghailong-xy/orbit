package io.orbitd.android.directory

import android.graphics.Bitmap
import android.os.SystemClock
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.TopAppBar
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.orbitd.android.MainActivity
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.auth.chooseServer
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.realtime.OpenListFreshness
import io.orbitd.android.pickFromSessionOptions
import io.orbitd.android.ui.OrbitTheme
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Device visual & interaction check for iOS-matched session list loading states (Open freshness line,
 * folder scope-switch stale-while-revalidate, Completed/Trash loading icon overlay, and empty state). */
@RunWith(AndroidJUnit4::class)
class SessionListLoadingDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val app get() = instrumentation.targetContext.applicationContext as OrbitApplication

    private val workspaceId = "34Tcl0kralZrY8opuLJU4"
    private val folderId = "347en66xizlGSG9a6Nej5"
    private val openSessionId = "34TcwNgAIo6tGUiIKjqnQ"
    private val filedOpenId = "34TcwNgAIo6tGUiIKjqnR"
    private val filedCompletedId = "34TcwNgAIo6tGUiIKjqnS"

    @Volatile private var holdOpenLatch: CountDownLatch? = null
    @Volatile private var holdScopeLatch: CountDownLatch? = null
    @Volatile private var failOpen = false

    @Test fun sessionListLoadingStatesMatchIos() {
        compose.waitUntil(10_000) { app.session.state.value !is AuthState.Restoring }
        if (app.session.state.value is AuthState.SignedIn) {
            runBlocking { app.session.logout() }
            compose.waitUntil(10_000) { app.session.state.value is AuthState.SignedOut }
        }
        val shotDir = File(app.filesDir, "session-list-loading").apply { mkdirs(); listFiles()?.forEach { it.delete() } }
        MockWebServer().use { server ->
            server.dispatcher = fixtureDispatcher()
            try {
                compose.chooseServer(server.url("/").toString())
                compose.onNodeWithText("Email").performTextReplacement("loading@example.test")
                compose.onNodeWithText("Password").performTextReplacement("loading-fixture-password")
                compose.onNodeWithText("Sign In").performScrollTo().performClick()
                compose.waitUntil(15_000) { app.session.state.value is AuthState.SignedIn && app.realtime.state.value.directoryFresh }
                compose.waitUntil(15_000) { compose.onAllNodesWithText("Orbit Android").fetchSemanticsNodes().isNotEmpty() }
                settle()
                capture(shotDir, "00-open-settled")

                // 1 & 2. Return from background with slow Open read: Updating… (0.4 s) -> Connecting… (4 s).
                val openGate = CountDownLatch(1)
                holdOpenLatch = openGate
                app.realtime.setForeground(false)
                SystemClock.sleep(100)
                app.realtime.setForeground(true)
                compose.waitUntil(3_000) { compose.onAllNodesWithText("Updating…").fetchSemanticsNodes().isNotEmpty() }
                settle()
                capture(shotDir, "01-open-updating")
                compose.waitUntil(6_000) { compose.onAllNodesWithText("Connecting…").fetchSemanticsNodes().isNotEmpty() }
                settle()
                capture(shotDir, "02-open-connecting")
                holdOpenLatch = null
                openGate.countDown()
                compose.waitUntil(5_000) { app.realtime.state.value.openListStatus == null }

                // 3. Failed foreground read: Offline · Tap to retry; tapping retries and switches to Updating… immediately.
                failOpen = true
                app.realtime.setForeground(false)
                SystemClock.sleep(100)
                app.realtime.setForeground(true)
                compose.waitUntil(5_000) { compose.onAllNodesWithText("Offline · Tap to retry").fetchSemanticsNodes().isNotEmpty() }
                settle()
                capture(shotDir, "03-open-offline")
                failOpen = false
                val retryGate = CountDownLatch(1)
                holdOpenLatch = retryGate
                compose.onNodeWithTag("open-list-status").performClick()
                compose.waitUntil(3_000) { compose.onAllNodesWithText("Updating…").fetchSemanticsNodes().isNotEmpty() }
                holdOpenLatch = null
                retryGate.countDown()
                compose.waitUntil(5_000) { app.realtime.state.value.openListStatus == null }

                // 4 & 5. Folder page ("Orbit Android"): switching Open -> Completed keeps rows visible (no blank Loading… like photo.png).
                compose.onNodeWithText("Orbit Android").performClick()
                compose.waitUntil(5_000) { compose.onAllNodesWithText("Align session list loading").fetchSemanticsNodes().isNotEmpty() }
                val folderScopeGate = CountDownLatch(1)
                holdScopeLatch = folderScopeGate
                compose.onNodeWithContentDescription("Folder view, filters and actions, Open").performClick()
                compose.onNode(hasText("Completed") and hasAnyAncestor(isPopup())).performClick()
                compose.waitUntil(5_000) { compose.onAllNodesWithText("orbit-ws01 · Completed").fetchSemanticsNodes().isNotEmpty() }
                SystemClock.sleep(300)
                settle()
                compose.onNodeWithText("Align session list loading").assertIsDisplayed()
                compose.onAllNodesWithText("Loading…").assertCountEquals(0)
                capture(shotDir, "04-folder-completed-switching")
                holdScopeLatch = null
                folderScopeGate.countDown()
                compose.waitUntil(10_000) { compose.onAllNodesWithText("Fix folder view scope").fetchSemanticsNodes().isNotEmpty() }
                settle()
                capture(shotDir, "05-folder-completed-loaded")

                // 6 & 7. Back to workspace list -> switch to Trash while held: shows icon + Loading…, then icon + No trash sessions.
                compose.onNodeWithContentDescription("Back").performClick()
                compose.waitUntil(5_000) { compose.onAllNodesWithContentDescription("Session scope, Completed").fetchSemanticsNodes().isNotEmpty() }
                val trashGate = CountDownLatch(1)
                holdScopeLatch = trashGate
                compose.pickFromSessionOptions("Trash")
                compose.waitUntil(5_000) { compose.onAllNodesWithText("Loading…").fetchSemanticsNodes().isNotEmpty() }
                settle()
                capture(shotDir, "06-workspace-trash-loading")
                holdScopeLatch = null
                trashGate.countDown()
                compose.waitUntil(10_000) { compose.onAllNodesWithText("No trash sessions").fetchSemanticsNodes().isNotEmpty() }
                settle()
                capture(shotDir, "07-workspace-trash-empty")
            } catch (failure: Throwable) {
                val live = app.realtime.state.value
                File(shotDir, "failure.txt").writeText(
                    "openListStatus=${live.openListStatus} fresh=${live.directoryFresh} refreshing=${live.directoryRefreshing} conn=${live.controlConnection} err=${live.directoryError}\n\n" +
                        failure.stackTraceToString()
                )
                runCatching { capture(shotDir, "failure") }
                throw failure
            } finally {
                holdOpenLatch?.countDown()
                holdScopeLatch?.countDown()
                runBlocking { app.session.logout() }
            }
        }
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Test fun coldOpenListShowsSkeletonPlaceholderAndLoadingSessionsTitle() {
        val shotDir = File(app.filesDir, "session-list-loading").apply { mkdirs() }
        compose.activityRule.scenario.onActivity { activity ->
            activity.setContent {
                OrbitTheme {
                    Scaffold(
                        topBar = {
                            TopAppBar(
                                title = {
                                    WorkspaceTitle(
                                        name = "orbit-ws01",
                                        status = OpenListFreshness.Status.UPDATING,
                                        scope = SessionView.OPEN,
                                        empty = true,
                                    )
                                },
                                navigationIcon = {
                                    IconButton(onClick = {}) { Icon(painterResource(R.drawable.ic_menu), "Open navigation") }
                                },
                                actions = {
                                    IconButton(onClick = {}) { Icon(painterResource(R.drawable.ic_filter), "Session scope, Open") }
                                    IconButton(onClick = {}) { Icon(painterResource(R.drawable.ic_compose), "Start a new session with orbit-ws01") }
                                },
                            )
                        },
                    ) { padding ->
                        Box(Modifier.fillMaxSize().padding(padding)) {
                            SessionListPlaceholder()
                        }
                    }
                }
            }
        }
        compose.waitUntil(5_000) { compose.onAllNodesWithText("Loading sessions…").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("session-list-placeholder").assertExists()
        settle()
        capture(shotDir, "08-open-placeholder")
    }

    private fun fixtureDispatcher() = object : Dispatcher() {
        override fun dispatch(request: RecordedRequest): MockResponse {
            val path = request.requestUrl!!.encodedPath
            if (path == "/api/auth/methods") return MockResponse().setResponseCode(404)
            if (path == "/api/sessions") {
                val view = request.requestUrl!!.queryParameter("view") ?: "open"
                if (view == "open") {
                    holdOpenLatch?.await(20, TimeUnit.SECONDS)
                    if (failOpen) return MockResponse().setResponseCode(500).setBody("{}")
                    val rows = """[
                        {"id":"$openSessionId","title":"Review iOS loading interaction","status":"IDLE","phase":"IDLE","released":true,"lifecycleState":"OPEN","agent":{"id":"$workspaceId","name":"orbit-ws01"},"createdAt":"2026-12-08T04:00:00Z","listedAt":"2026-12-08T05:10:00Z","capabilities":{"canComplete":true},"tags":[],"pendingApprovals":0,"lastAssistantText":"Open list freshness matches iOS"},
                        {"id":"$filedOpenId","title":"Align session list loading","status":"IDLE","phase":"IDLE","released":true,"lifecycleState":"OPEN","agent":{"id":"$workspaceId","name":"orbit-ws01"},"folderId":"$folderId","createdAt":"2026-12-08T03:00:00Z","listedAt":"2026-12-08T05:00:00Z","capabilities":{"canComplete":true},"tags":[],"pendingApprovals":0,"lastAssistantText":"Rows stay steady while switching scope"}
                    ]"""
                    return MockResponse().setHeader("Content-Type", "application/json").setBody(rows)
                }
                holdScopeLatch?.await(20, TimeUnit.SECONDS)
                if (view == "completed") {
                    val rows = """[
                        {"id":"$filedCompletedId","title":"Fix folder view scope","status":"ENDED","runState":"SUCCEEDED","lifecycleState":"COMPLETED","agent":{"id":"$workspaceId","name":"orbit-ws01"},"folderId":"$folderId","createdAt":"2026-12-07T08:00:00Z","listedAt":"2026-12-07T09:00:00Z","capabilities":{"canRestore":true},"tags":[],"pendingApprovals":0,"lastAssistantText":"Completed sessions in Orbit Android"}
                    ]"""
                    return MockResponse().setHeader("Content-Type", "application/json").setBody(rows)
                }
                return MockResponse().setHeader("Content-Type", "application/json").setBody("[]")
            }
            val body = when (path) {
                "/api/auth/login" -> """{"accessToken":"loading-fixture-access","refreshToken":"loading-fixture-refresh","user":{"id":"u1","email":"loading@example.test","name":"Fixture"}}"""
                "/api/users/me" -> """{"id":"u1","email":"loading@example.test","name":"Fixture"}"""
                "/api/workspaces" -> """[{"id":"$workspaceId","name":"orbit-ws01","runnerId":"r1","enabled":true,"position":0}]"""
                "/api/runners" -> """[{"id":"r1","name":"orbit-ws01","online":true}]"""
                "/api/session-folders" -> """[{"id":"$folderId","workspaceId":"$workspaceId","name":"Orbit Android"}]"""
                "/api/events" -> return MockResponse().setHeader("Content-Type", "text/event-stream")
                    .setChunkedBody(": connected\n\n".repeat(120), 13)
                    .throttleBody(13, 1, TimeUnit.SECONDS)
                "/api/owner-requests" -> """{"requests":[]}"""
                else -> if (path.endsWith("/logout")) "{}" else "[]"
            }
            return MockResponse().setHeader("Content-Type", "application/json").setBody(body)
        }
    }

    private fun settle() {
        compose.waitForIdle()
        instrumentation.waitForIdleSync()
        SystemClock.sleep(250)
    }

    private fun capture(directory: File, name: String) {
        val bitmap = instrumentation.uiAutomation.takeScreenshot()
        File(directory, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }
}

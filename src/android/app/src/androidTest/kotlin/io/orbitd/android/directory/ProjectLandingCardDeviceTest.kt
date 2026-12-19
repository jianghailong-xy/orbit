package io.orbitd.android.directory

import android.graphics.Bitmap
import android.os.SystemClock
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.orbitd.android.MainActivity
import io.orbitd.android.OrbitApplication
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.net.ServerAddress
import io.orbitd.android.openProjectSessionsPage
import java.io.File
import java.time.Instant
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The landing card on both project pages, over a controlled HTTP fixture (board docs/mocks/landing-card-project-page): the compact
 * card in the Coordinator section, its Details sheet, the merge's buttons, and the card leaving once nothing is landing.
 * Screenshots go to files/project-landing-shots, taken out with `run-as`.
 */
@RunWith(AndroidJUnit4::class)
class ProjectLandingCardDeviceTest {
    @get:Rule val compose = createEmptyComposeRule()
    private lateinit var scenario: ActivityScenario<MainActivity>
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val app get() = instrumentation.targetContext.applicationContext as OrbitApplication
    private val evidence get() = File(app.filesDir, "project-landing-shots").also { it.mkdirs() }
    private val workspace = "34LandWorkspaceAcme01"; private val project = "34LandProjectNotes001"
    private val coord = "34LandSessionCoord001"; private val badge = "34LandSessionBadge002"; private val settings = "34LandSessionSetng003"
    private val ids = listOf(workspace, project, coord, badge, settings)
    private val card = "inline-landing:cand-sync"
    /** The state the fixture's one landing candidate is in, or null once nothing is landing. */
    @Volatile private var landing: String? = "VERIFYING"

    @Test fun compactLandingCardOnBothProjectPages() {
        runBlocking { app.session.restore() }
        compose.waitUntil(10_000) { app.session.state.value !is AuthState.Restoring }
        assertTrue("Requires a dedicated signed-out debug installation", app.session.state.value is AuthState.SignedOut)
        evidence.listFiles()?.forEach { it.delete() }
        MockWebServer().use { server ->
            server.dispatcher = fixture()
            try {
                runBlocking { app.session.login(ServerAddress.parse(server.url("/").toString(), true), "landing@example.test", "landing-fixture-password") }
                scenario = ActivityScenario.launch(MainActivity::class.java)
                compose.waitUntil(20_000) { app.session.state.value is AuthState.SignedIn && app.realtime.state.value.directoryFresh }

                await { exists(hasTestTag("project-row:$project")) }
                compose.openProjectSessionsPage(project); settle()

                // The project's sessions page.
                await { exists(hasTestTag("project-sessions")) && exists(hasTestTag("$card:compact")) }
                assertCompactInTheCoordinatorSection()
                capture("1-sessions-page-verifying")
                compose.onNodeWithTag("$card:details").performClick()
                await { exists(hasTestTag("$card:details-sheet")) }
                capture("2-sessions-page-details")
                instrumentation.uiAutomation.performGlobalAction(android.accessibilityservice.AccessibilityService.GLOBAL_ACTION_BACK)
                await { !exists(hasTestTag("$card:details-sheet")) }
                landing = "AWAITING_OWNER"
                await { exists(hasTestTag("$card:approve")) }
                capture("3-sessions-page-ready")

                // The project tab's page.
                compose.onNodeWithContentDescription("Open Project").performClick(); settle()
                await { exists(hasTestTag("project-detail")) && exists(hasText("Sync badge")) }
                await { runCatching { compose.onNodeWithTag("project-detail").performScrollToNode(hasTestTag("$card:approve")) }.isSuccess }
                assertCompactInTheCoordinatorSection()
                capture("4-project-page-ready")
                landing = "VERIFYING"
                await { !exists(hasTestTag("$card:approve")) && exists(hasTestTag("$card:cancel")) }
                capture("5-project-page-verifying")

                // Nothing is landing any more: the card leaves.
                landing = null
                await { !exists(hasTestTag("$card:compact")) }
            } catch (failure: Throwable) {
                runCatching { capture("failure") }
                throw failure
            } finally {
                runBlocking { app.session.logout() }
                if (::scenario.isInitialized) scenario.close()
                app.realtime.selectSession(null)
            }
        }
    }

    private fun assertCompactInTheCoordinatorSection() {
        assertTrue(exists(hasTestTag("$card:compact")))
        assertFalse("no section of its own (owner 2026-12-15)", exists(hasText("Landing · ", substring = true)))
        val landingTop = top(hasTestTag("$card:compact"))
        assertTrue("under the Coordinator heading", top(hasText("Coordinator")) < landingTop)
        assertTrue("and before what follows it", landingTop < top(hasTestTag("project-coordinator") or hasText("Sync settings screen")))
        assertFalse("the tool's name is the conversation's", exists(hasText("landing_submit_candidate", substring = true)))
        assertFalse("the full card is in the Details sheet", exists(hasTestTag("$card:steps:unit:kind")))
    }

    private fun ago(seconds: Long) = Instant.now().minusSeconds(seconds).toString()
    private fun step(id: String, name: String, command: String?, status: String, from: Long, to: Long?) =
        """{"id":"$id","kind":"${if (command != null) "SHELL" else "AGENT_CHECK"}","name":"$name","status":"$status","startedAt":"${ago(from)}"
            ${to?.let { ""","finishedAt":"${ago(it)}"""" }.orEmpty()}${command?.let { ""","spec":{"kind":"SHELL","command":"$it"}""" }.orEmpty()}}"""
    private fun candidate(state: String): String {
        val settled = state == "AWAITING_OWNER"
        val late = if (settled) "PASSED" else "RUNNING"
        return """{"id":"cand-sync","projectId":"$project","state":"$state","upstreamRef":"refs/heads/main","policyRevision":1,
            "sourceTaskIds":["t1","t2","t3"],"baseSha":"1f0b9d3aa","candidateTreeSha":"7c41e2a99","createdAt":"${ago(360)}",
            "plan":{"rationale":"Three tasks touch the sync badge, its settings screen and the shared sync model.","steps":[
            ${step("tc", "Typecheck", "npm run typecheck", "PASSED", 350, 308)},${step("unit", "Unit tests", "npm test", "PASSED", 308, 200)},
            ${step("apk", "Android build", "./gradlew assembleDebug", late, 308, if (settled) 60 else null)}]}}"""
    }
    private fun session(id: String): String {
        val (title, role, run) = when (id) {
            coord -> Triple("Coordinate the sync badge", "COORDINATOR", "AWAITING_INPUT")
            badge -> Triple("Draw the sync badge", "TASK", "AWAITING_INPUT")
            else -> Triple("Sync settings screen", "TASK", "AWAITING_INPUT")
        }
        return """{"id":"$id","title":"$title","status":"$run","runState":"$run","lifecycleState":"OPEN","agent":{"id":"$workspace","name":"Acme Notes"},
            "agentId":"$workspace","createdAt":"${ago(36_000)}","lastTurnAt":"${ago(300)}","pendingApprovals":0,"tags":[],
            "capabilities":{"canComplete":true,"canRestore":false},
            "projectMembership":{"projectId":"$project","projectTitle":"Sync badge","projectStatus":"OPEN","role":"$role"}}"""
    }
    private val sessions get() = listOf(coord, badge, settings).joinToString(",", "[", "]") { session(it) }

    private fun fixture() = object : Dispatcher() {
        override fun dispatch(request: RecordedRequest): MockResponse {
            val path = request.requestUrl!!.encodedPath
            if (path == "/api/auth/methods") return MockResponse().setResponseCode(404)
            val parts = path.removePrefix("/api/").split('/').map { part -> ids.firstOrNull { io.orbitd.android.navigation.ObjectId.same(it, part) } ?: part }
            val view = request.requestUrl!!.queryParameter("view") ?: "open"
            val body = when {
                path == "/api/auth/login" -> """{"accessToken":"landing-access","refreshToken":"landing-refresh","user":{"id":"u1","email":"landing@example.test","name":"Fixture"}}"""
                path == "/api/users/me" -> """{"id":"u1","email":"landing@example.test","name":"Fixture"}"""
                path == "/api/workspaces" -> """[{"id":"$workspace","name":"Acme Notes","runnerId":"r1","enabled":true,"position":0,"createdAt":"2026-10-01T01:00:00.000Z"}]"""
                path == "/api/runners" -> """[{"id":"r1","name":"Fixture runner","online":true}]"""
                path == "/api/sessions" -> if (view == "open") sessions else "[]"
                parts[0] == "sessions" && parts.size == 2 -> session(parts[1])
                path == "/api/events" || parts.last() == "events" -> return MockResponse().setHeader("Content-Type", "text/event-stream")
                    .setChunkedBody(": connected\n\n".repeat(240), 13).throttleBody(13, 1, java.util.concurrent.TimeUnit.SECONDS)
                parts[0] == "sessions" && parts.last() == "page" -> """{"events":[],"hasMore":false,"lastSeq":0,"latestSeq":0}"""
                path == "/api/projects/sidebar" -> """[{"id":"$project","title":"Sync badge","status":"OPEN","createdAt":"2026-10-01T00:00:00Z","buckets":{"running":0},
                    "taskCounts":{"done":3,"failed":0,"total":5},"attention":{},"startedAt":"2026-10-02T00:00:00Z"}]"""
                path == "/api/projects" -> """[{"id":"$project","title":"Sync badge","status":"OPEN","goal":"Show when a note has synced.","createdAt":"2026-10-01T00:00:00Z"}]"""
                parts == listOf("projects", project) -> """{"id":"$project","title":"Sync badge","status":"OPEN","goal":"Show when a note has synced.",
                    "createdAt":"2026-10-01T00:00:00Z","_count":{"tasks":5},"startedAt":"2026-10-02T00:00:00Z","coordinatorSessionId":"$coord",
                    "acceptanceCriteriaItems":[{"id":"c1","ordinal":1,"text":"The badge shows when a note last synced."}]}"""
                parts == listOf("projects", project, "landings") -> """{"projectId":"$project","candidates":[${landing?.let(::candidate).orEmpty()}]}"""
                parts == listOf("projects", project, "open-items") -> """{"needsYou":[],"withCoordinator":[]}"""
                parts == listOf("projects", project, "coordinator", "status") -> """{"state":"LIVE","coordination":{"workspaceId":"$workspace",
                    "workspaceName":"Acme Notes","session":${session(coord)}}}"""
                parts[0] == "projects" -> "{}"
                parts[0] == "wiki" -> return MockResponse().setResponseCode(404).setHeader("Content-Type", "application/json")
                    .setBody("""{"code":"WIKI_DISABLED","message":"The wiki is off."}""")
                path.endsWith("/logout") -> "{}"
                request.method == "GET" -> "[]"
                else -> "{}"
            }
            return MockResponse().setHeader("Content-Type", "application/json").setBody(body)
        }
    }

    /** The top of the first node [matcher] finds; for a section's name that is its heading. */
    private fun top(matcher: SemanticsMatcher) = compose.onAllNodes(matcher).fetchSemanticsNodes().minOf { it.positionInRoot.y }
    private fun exists(matcher: SemanticsMatcher) = compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty()
    private fun await(condition: () -> Boolean) = compose.waitUntil(30_000, condition)
    private fun settle() {
        compose.waitForIdle()
        instrumentation.waitForIdleSync()
        instrumentation.uiAutomation.waitForIdle(300, 5_000)
    }
    private fun capture(name: String) {
        settle()
        SystemClock.sleep(1_200) // the swiftshader frame lags the UI under load
        var shot: Bitmap? = null
        repeat(3) { if (shot == null) shot = instrumentation.uiAutomation.takeScreenshot() ?: run { SystemClock.sleep(500); null } }
        val bitmap = checkNotNull(shot) { "no screenshot for $name" }
        File(evidence, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}

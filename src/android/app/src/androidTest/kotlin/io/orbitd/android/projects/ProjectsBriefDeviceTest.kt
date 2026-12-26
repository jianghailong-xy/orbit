package io.orbitd.android.projects

import android.graphics.Bitmap
import android.os.SystemClock
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.lifecycle.Lifecycle
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.orbitd.android.MainActivity
import io.orbitd.android.OrbitApplication
import io.orbitd.android.auth.chooseServer
import io.orbitd.android.auth.pressSignIn
import io.orbitd.android.core.auth.AuthState
import java.io.File
import java.time.Instant
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The Brief on a device (contract §13, board docs/mocks/projects-brief/board.png), over a controlled HTTP fixture, not a deployment:
 * the board's own numbers — iOS performance with 8 critical blockers, the New project dialog with 1, Werewolf with 7, three start
 * requests, 5 other projects that moved today and 14 quiet ones. Projects opens on the Brief; the screenshots land in
 * files/brief/<theme>. Nothing is pressed that writes.
 *
 * And a row's press (§13.5), over one project with several open items of every kind: the item pressed is on screen, whole, with nothing
 * scrolled; a landed one offers Accept there, which sends one request and says a refusal. Its screenshots are in files/brief/<theme>-press.
 */
@RunWith(AndroidJUnit4::class)
class ProjectsBriefDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val app get() = instrumentation.targetContext.applicationContext as OrbitApplication
    private val theme = InstrumentationRegistry.getArguments().getString("brief_theme") ?: "light"
    private var journey = ""
    private val evidence get() = File(app.filesDir, "brief/$theme$journey").also { it.mkdirs() }
    private val calls = CopyOnWriteArrayList<String>()
    @Volatile private var projectsFail = false
    private val alpha = "34BriefWorkspaceAlpha1"

    private data class Fixture(val id: String, val title: String, val activeDaysAgo: Double, val blockers: List<Pair<String, Int>> = emptyList(),
        val startDaysAgo: Double? = null, val tasks: Int = 0)
    private fun id(n: Int) = "34BriefProject" + n.toString().padStart(8, '0')
    private val asking = listOf(
        Fixture(id(1), "iOS client performance and memory", 0.125, listOf("Allow background refresh on cellular data?" to 116) +
            (2..8).map { "Sample blocker $it" to 116 - it + 1 }),
        Fixture(id(2), "New project merged into New session", 2.0, listOf("Confirm the old New project dialog can be removed on every client" to 111)),
        Fixture(id(3), "Wikids AI game module: Werewolf MVP", 5.0, listOf("Provide the voice provider's API key for the staging stack" to 88) +
            (2..7).map { "Sample blocker $it" to 88 - it + 1 }),
        Fixture(id(4), "Wiki run failures: show a cause, never the upstream dump", 30.0, startDaysAgo = 30.0, tasks = 8),
        Fixture(id(5), "Orbit Cloud macOS sandboxes v1", 3.0, startDaysAgo = 3.04, tasks = 14),
        Fixture(id(6), "One UI across web, Mac, iPhone and Android", 3.0, startDaysAgo = 3.02, tasks = 10),
    )
    private val moved = (7..11).map { Fixture(id(it), "Moved project $it", 0.2) }
    private val quiet = (12..25).map { Fixture(id(it), "Quiet project $it", 2.0 + it) }
    private val all = asking + moved + quiet
    @Volatile private var served = all

    private val several = Fixture(id(30), "Feishu bot integration", 0.1)
    @Volatile private var acceptRefused = true
    @Volatile private var accepted = false
    private fun severalItems(): String {
        var waiting = 3.0 // the first of them the longest, so the Brief leads with question 1
        fun item(id: String, kind: String, title: String, reason: String = "DEFAULT", actions: String = "\"REVIEW\"", extra: String = "") =
            """{"itemId":"$id","kind":"$kind","title":"$title","detailLine":"","assignee":"OWNER","assigneeReason":"$reason","waitingSince":"${ago(waiting.also { waiting -= 0.1 })}",
                "actions":[$actions]$extra}"""
        return (listOfNotNull(
            *(1..4).map { item("q$it", "COORDINATOR_QUESTION", "Sample question $it", actions = "\"ANSWER\"",
                extra = ""","question":{"question":"Sample question $it"}""") }.toTypedArray(),
            item("merge", "PROMOTION_APPROVAL", "Merge the bot's event handler into main", extra = ""","landingCandidateId":"cand-1""""),
            item("promo", "PROMOTION_APPROVAL", "Merge the bot's card renderer into main", extra = ""","promotionId":"promo-1""""),
            item("escalated", "TASK_FAILED", "Task failed: Verify the webhook signature", "HANDED_OVER", "\"OPEN_TASK_SESSION\"", ""","taskId":"t1""""),
            item("fuse", "FUSE_PAUSED", "The coordinator paused itself", actions = "\"RESUME\"", extra = ""","fuseEpisodeId":"f1""""),
            if (accepted) null else item("landed", "LANDED_WITHOUT_CONFIRMATION", "Reached main without your confirmation: Fix the login redirect",
                actions = "\"ACCEPT\",\"OPEN_TASK_SESSION\"", extra = ""","taskId":"t2","primaryAction":"ACCEPT","requiredAction":"This work reached main without
                your confirmation — accept it, or use Chat about this to have the coordinator file a task that reverts it."""".replace(Regex("\\s*\n\\s*"), " ")),
            item("tail", "TASK_FAILED", "Task failed: Rotate the bot's secret", "HANDED_OVER", "\"OPEN_TASK_SESSION\"", ""","taskId":"t3""""),
        )).joinToString(",", """{"needsYou":[""", """],"withCoordinator":[],"closedQuestions":[],"startRequest":null,"doneRequest":null}""")
    }

    @Test fun aRowsPressLandsOnTheItemPressedAndALandedOneIsAcceptedThere() {
        compose.waitUntil(10_000) { app.session.state.value !is AuthState.Restoring }
        assertTrue("Requires a dedicated signed-out debug installation", app.session.state.value is AuthState.SignedOut)
        journey = "-press"; served = listOf(several)
        evidence.listFiles()?.forEach { it.delete() }
        MockWebServer().use { server ->
            server.dispatcher = fixture()
            try {
                openBrief(server, "brief-row:q1")
                val misses = mutableListOf<String>()
                listOf("q4", "merge", "promo", "escalated", "fuse", "landed").forEachIndexed { index, item ->
                    pressRow(item)
                    capture("${index + 1}-$item")
                    runCatching { assertWholeOnScreen("open-item:$item") }.onFailure { misses += "$item: ${it.message}" }
                    if (item != "landed") {
                        compose.onNodeWithTag("project-open-items-close").performClick()
                        await { !exists(hasTestTag("project-open-items-sheet")) }
                        compose.activityRule.scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }
                        await { exists(hasTestTag("projects-brief")) }
                    }
                }
                assertEquals("each pressed item is whole on screen", emptyList<String>(), misses)

                val accept = "POST /api/projects/${several.id}/open-items/landed/accept"
                assertWholeOnScreen("open-item:landed:accept")
                assertEquals(0, calls.count { it.startsWith("POST /api/projects/") })
                compose.onNodeWithTag("open-item:landed:accept").assertTextEquals("Accept").performClick()
                await { exists(hasTestTag("project-notice")) }
                compose.onNodeWithText("The work was not accepted — This item is no longer open.").assertIsDisplayed()
                capture("7-accept-refused")
                assertEquals(1, calls.count { it == accept })
                acceptRefused = false
                compose.onNodeWithTag("project-notice-ok").performClick()
                await { exists(hasTestTag("open-item:landed:accept") and isEnabled()) }
                compose.onNodeWithTag("open-item:landed:accept").performClick()
                await { !exists(hasTestTag("open-item:landed")) }
                settle()
                assertEquals(2, calls.count { it == accept })
                capture("8-accepted")
                File(evidence, "result.txt").writeText("PASS\n")
            } catch (failure: Throwable) {
                File(evidence, "failure.txt").writeText(failure.stackTraceToString())
                runCatching { capture("failure") }
                throw failure
            } finally {
                runBlocking { app.session.logout() }
                File(evidence, "requests.txt").writeText(calls.joinToString("\n"))
            }
        }
    }

    /** The Brief's row for [item], its project's other rows opened first where they are counted behind "+N more", and its button. */
    private fun pressRow(item: String) {
        val brief = compose.onNodeWithTag("projects-brief")
        while (runCatching { brief.performScrollToNode(hasTestTag("brief-row:$item")) }.isFailure) {
            brief.performScrollToNode(hasTestTag("brief-more:${several.id}"))
            compose.onNodeWithTag("brief-more:${several.id}").performClick()
            settle()
        }
        compose.onAllNodes(hasText("Accept")).assertCountEquals(0)
        compose.onNodeWithTag("brief-row:$item:button").performScrollTo().performClick()
        await { exists(hasTestTag("open-item:$item")) }
        settle()
    }

    /** Whole inside the display: the sheet is a window of its own, so this is measured on the screen, not in the Activity's window. */
    private fun assertWholeOnScreen(tag: String) {
        val node = compose.onNodeWithTag(tag).fetchSemanticsNode()
        val display = app.resources.displayMetrics
        val at = node.positionOnScreen
        assertTrue("$tag at $at, size ${node.size}, display ${display.widthPixels}x${display.heightPixels}", at.x >= 0 && at.y >= 0 &&
            at.x + node.size.width <= display.widthPixels && at.y + node.size.height <= display.heightPixels)
        assertEquals("$tag is not cut off", node.size.height.toFloat(), node.boundsInWindow.height, 1f)
    }

    private fun openBrief(server: MockWebServer, firstRow: String) {
        compose.chooseServer(server.url("/").toString())
        compose.onNodeWithText("Email").performTextReplacement("brief@example.test")
        compose.onNodeWithText("Password").performTextReplacement("brief-fixture-password")
        compose.pressSignIn()
        compose.waitUntil(20_000) { app.session.state.value is AuthState.SignedIn && app.realtime.state.value.directoryFresh }
        compose.onAllNodesWithContentDescription("Open navigation").onFirst().performClick()
        settle()
        val projects = hasText("Projects") and SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Tab)
        await { exists(projects) }
        compose.onAllNodes(projects).onFirst().performClick()
        await { exists(hasTestTag(firstRow)) }
    }

    @Test fun projectsOpensOnTheBriefWithTheBoardsNumbers() {
        instrumentation.sendStatus(0, android.os.Bundle().apply { putString("brief_pid", android.os.Process.myPid().toString()) })
        compose.waitUntil(10_000) { app.session.state.value !is AuthState.Restoring }
        assertTrue("Requires a dedicated signed-out debug installation", app.session.state.value is AuthState.SignedOut)
        evidence.listFiles()?.forEach { it.delete() }
        MockWebServer().use { server ->
            server.dispatcher = fixture()
            try {
                openBrief(server, "brief-row:${asking[0].id}-b1")
                compose.onNodeWithTag("brief-headline").assertTextEquals("19 things need you, across 6 projects.")
                compose.onNodeWithTag("brief-subline").assertTextEquals("5 other projects moved today.")
                compose.onNodeWithTag("projects-tab-all").assertTextEquals("All projects 25")
                capture("01-brief")

                compose.onNodeWithTag("projects-brief").performScrollToNode(hasTestTag("brief-closing"))
                compose.onNodeWithTag("brief-rest-moved").assertTextEquals("5 moved today ›")
                compose.onNodeWithTag("brief-rest-quiet").assertTextEquals("14 quiet for a day or more ›")
                capture("02-brief-rest")

                // "+7 more blockers on this project" opens the project's other blockers in place.
                compose.onNodeWithTag("projects-brief").performScrollToNode(hasTestTag("brief-more:${asking[0].id}"))
                compose.onNodeWithTag("brief-more:${asking[0].id}").performClick()
                compose.onNodeWithTag("projects-brief").performScrollToNode(hasTestTag("brief-row:${asking[0].id}-b8"))
                compose.onNodeWithTag("brief-row:${asking[0].id}-b8").assertIsDisplayed()
                compose.onNodeWithTag("projects-brief").performScrollToIndex(0)
                capture("03-brief-expanded")

                // A refresh fails with the reader at the top: the banner and Retry are on screen, and nothing here scrolls to them.
                failNextRefresh()
                await { exists(hasText("19 things needed you, across 6 projects.")) }
                settle()
                capture("04-refresh-failed")
                assertInsideWindow("brief-banner")
                assertInsideWindow("brief-retry")
                compose.onNodeWithTag("projects-brief").performScrollToNode(hasTestTag("brief-closing"))
                capture("04-refresh-failed-closing")
                compose.onNodeWithTag("projects-brief").performScrollToIndex(0)

                // Retry reads again; then a refresh fails with the reader scrolled down, who keeps their place.
                projectsFail = false
                compose.onNodeWithTag("brief-retry").performClick()
                await { exists(hasText("19 things need you, across 6 projects.")) }
                compose.onNodeWithTag("brief-banner").assertDoesNotExist()
                val held = "brief-row:${asking[0].id}-b3"
                compose.onNodeWithTag("projects-brief").performScrollToIndex(4)
                settle()
                val before = compose.onNodeWithTag(held).fetchSemanticsNode().positionInRoot
                failNextRefresh()
                settle()
                SystemClock.sleep(2_000) // the failed read's state reaches the page after its response leaves the fixture
                settle()
                capture("05-refresh-failed-scrolled")
                assertEquals(before, compose.onNodeWithTag(held).fetchSemanticsNode().positionInRoot)
                compose.onNodeWithTag("projects-brief").performScrollToIndex(0)
                assertInsideWindow("brief-banner")
                assertTrue(calls.toString(), calls.none { it.startsWith("POST /api/projects") })
                File(evidence, "result.txt").writeText("PASS\n")
            } catch (failure: Throwable) {
                File(evidence, "failure.txt").writeText(failure.stackTraceToString())
                runCatching { capture("failure") }
                throw failure
            } finally {
                runBlocking { app.session.logout() }
                File(evidence, "requests.txt").writeText(calls.joinToString("\n"))
            }
        }
    }

    /** The project list answers 500 from here on, and the page reads it again as its Activity starts again. */
    private fun failNextRefresh() {
        projectsFail = true
        val reads = calls.count { it.startsWith("GET /api/projects") && !it.startsWith("GET /api/projects/") }
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        await { calls.count { it.startsWith("GET /api/projects") && !it.startsWith("GET /api/projects/") } > reads }
    }
    private fun assertInsideWindow(tag: String) {
        val node = compose.onNodeWithTag(tag).assertIsDisplayed().fetchSemanticsNode()
        val window = compose.activity.window.decorView
        val at = node.positionInWindow
        assertTrue("$tag at $at, size ${node.size}, window ${window.width}x${window.height}", at.x >= 0 && at.y >= 0 &&
            at.x + node.size.width <= window.width && at.y + node.size.height <= window.height)
        // Drawn whole: nothing above it (the list's own edge included) cuts it off.
        assertEquals(tag, node.size.height.toFloat(), node.boundsInWindow.height, 1f)
    }

    private fun ago(days: Double) = Instant.now().minusSeconds((days * 86_400).toLong()).toString()
    private fun row(p: Fixture): String {
        val attention = buildList {
            if (p.blockers.isNotEmpty()) add(""""userBlockers":${p.blockers.size},"maxSeverity":"CRITICAL"""")
            add(if (p === several) """"ownerItems":[{"kind":"COORDINATOR_QUESTION","count":9,"oldestWaitingSince":"${ago(2.0)}"}]""" else """"ownerItems":[]""")
            p.startDaysAgo?.let { add(""""startRequest":{"waitingSince":"${ago(it)}"}""") }
        }.joinToString(",", "{", "}")
        return """{"id":"${p.id}","title":"${p.title}","status":"OPEN","goal":"Ship it.","createdAt":"2026-08-01T00:00:00Z","_count":{"tasks":${p.tasks}},
            "buckets":{"running":0,"ready":${p.tasks}},"lastActivityAt":"${ago(p.activeDaysAgo)}","coordinatorActivity":{"working":false,"lastTurnAt":null},
            "integration":null,"startedAt":${if (p.startDaysAgo == null) "\"2026-08-02T00:00:00Z\"" else "null"},"attention":$attention}"""
    }
    private fun document(p: Fixture) = """{"id":"${p.id}","title":"${p.title}","status":"OPEN","goal":"Ship it.","createdAt":"2026-08-01T00:00:00Z",
        "_count":{"tasks":${p.tasks}},"blockers":{"open":[${p.blockers.mapIndexed { i, (action, days) ->
            """{"id":"${p.id}-b${i + 1}","owner":"USER","severity":"CRITICAL","requiredAction":"$action","firstSeenAt":"${ago(days.toDouble())}"}"""
        }.joinToString(",")}],"resolved":[]}}"""
    private fun openItems(p: Fixture) = """{"needsYou":[],"withCoordinator":[],"closedQuestions":[],"startRequest":${p.startDaysAgo?.let {
        """{"itemId":"${p.id}-start","kind":"START_REQUEST","assignee":"OWNER","assigneeReason":"DEFAULT","waitingSince":"${ago(it)}"}""" } ?: "null"},
        "doneRequest":null}"""

    private fun fixture() = object : Dispatcher() {
        override fun dispatch(request: RecordedRequest): MockResponse {
            val path = request.requestUrl!!.encodedPath
            calls += "${request.method} ${request.path}"
            if (path == "/api/auth/methods") return MockResponse().setResponseCode(404)
            if (path !in listOf("/api/auth/login", "/api/auth/logout")) assertEquals("Bearer brief-fixture-access", request.getHeader("Authorization"))
            val parts = path.removePrefix("/api/").split('/')
            val project = if (parts[0] == "projects" && parts.size >= 2) served.firstOrNull { io.orbitd.android.navigation.ObjectId.same(it.id, parts[1]) } else null
            if (path == "/api/projects" && projectsFail) return MockResponse().setResponseCode(500)
            val body = when {
                path == "/api/auth/login" -> """{"accessToken":"brief-fixture-access","refreshToken":"brief-fixture-refresh","user":{"id":"u1","email":"brief@example.test","name":"Brief fixture"}}"""
                path == "/api/users/me" -> """{"id":"u1","email":"brief@example.test","name":"Brief fixture"}"""
                path == "/api/workspaces" -> """[{"id":"$alpha","name":"Alpha","runnerId":"r1","enabled":true,"position":0,"createdAt":"2026-10-01T01:00:00.000Z"}]"""
                path == "/api/runners" -> """[{"id":"r1","name":"Fixture runner","online":true}]"""
                parts[0] == "sessions" && parts.last() == "events" -> return heartbeatStream()
                path == "/api/events" -> return heartbeatStream()
                path == "/api/projects" -> served.joinToString(",", "[", "]") { row(it) }
                parts[0] == "projects" && parts.size == 2 && parts[1] == "sidebar" -> "[]"
                project != null && parts.size == 2 -> document(project)
                project != null && parts.size == 3 && parts[2] == "open-items" -> if (project === several) severalItems() else openItems(project)
                request.method == "POST" && path.endsWith("/open-items/landed/accept") -> {
                    if (acceptRefused) return MockResponse().setResponseCode(409).setHeader("Content-Type", "application/json")
                        .setBody("""{"code":"OPEN_ITEM_NOT_OPEN","message":"This item is no longer open"}""")
                    accepted = true
                    "{}"
                }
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

    // A finite response reconnects and re-reads the lists while the journey looks at them: hold it open.
    private fun heartbeatStream() = MockResponse().setHeader("Content-Type", "text/event-stream")
        .setChunkedBody(": connected\n\n".repeat(240), 13)
        .throttleBody(13, 1, java.util.concurrent.TimeUnit.SECONDS)

    private fun exists(matcher: SemanticsMatcher, unmerged: Boolean = false) = compose.onAllNodes(matcher, unmerged).fetchSemanticsNodes().isNotEmpty()
    private fun await(condition: () -> Boolean) = compose.waitUntil(30_000, condition)
    private fun settle() {
        compose.waitForIdle()
        instrumentation.waitForIdleSync()
        instrumentation.uiAutomation.waitForIdle(300, 5_000)
    }
    private fun capture(name: String) {
        settle()
        SystemClock.sleep(600) // the swiftshader frame lags the UI under load
        var bitmap: Bitmap? = null
        repeat(3) { if (bitmap == null) bitmap = instrumentation.uiAutomation.takeScreenshot() ?: run { SystemClock.sleep(500); null } }
        val shot = bitmap ?: run { File(evidence, "$name.missing").writeText("takeScreenshot returned null 3 times\n"); return }
        File(evidence, "$name.png").outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) }
        shot.recycle()
    }
}

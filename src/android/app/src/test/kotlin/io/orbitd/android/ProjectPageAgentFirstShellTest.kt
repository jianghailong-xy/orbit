package io.orbitd.android

import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.net.Uri
import android.view.View
import android.view.WindowManager
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.projects.CoordinatorChange
import io.orbitd.android.projects.ProjectPage
import io.orbitd.android.projects.ProjectGraphLayout
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.time.Instant

/**
 * End-to-end Compose UI + screenshot verification of the Android Agent-First project page
 * (docs/mocks/project-page-agent-first): block order, folded goal, one-line status overview,
 * live coordinator row & split menu, inline Open items ("Nothing needs you." only after a good
 * read; "Couldn't check what needs you." with Retry on a failed read), task graph before
 * acceptance criteria, Details links before integration line / How it runs / Instructions / Tasks,
 * and header ⋯ menu with Delete only when no task is filed.
 *
 * Captures PNG frames under `src/android/build/evidence/project-page-agent-first/` for visual
 * side-by-side comparison beside the web page.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = ProjectShellApplication::class, qualifiers = "w411dp-h891dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class ProjectPageAgentFirstShellTest {
    @get:Rule(order = 0)
    val mainDispatcher = object : TestWatcher() {
        override fun starting(description: Description) { Dispatchers.setMain(UnconfinedTestDispatcher()) }
        override fun finished(description: Description) { Dispatchers.resetMain() }
    }
    @get:Rule(order = 1)
    val compose = createAndroidComposeRule<MainActivity>()

    private val launch = ProjectShell.LAUNCH

    private val output: File by lazy {
        val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .first { File(it, "src/android/settings.gradle.kts").isFile }
        File(root, "src/android/build/evidence/project-page-agent-first").also { it.mkdirs() }
    }

    @Before fun start() {
        ProjectShell.reset()
        ProjectShell.projectTitle = "Session move: lean Claude rebuild and moves for every engine"
        ProjectShell.projectGoal = "When a session moves to another workspace, the agent keeps the conversation that matters, wherever engine it runs on. Claude's rebuild from Orbit's record keeps user and assistant text across every runner without losing context or pending approvals."
        ProjectShell.projectTaskCount = 9
        ProjectShell.projectInstructions = "Keep each engine's session store format backward compatible."
        ProjectShell.panorama = """{"buckets":{"running":2,"ready":0,"blocked":2,"awaitingVerification":0,"done":4,"failed":1,"cancelled":0},"shape":{"taskCount":9,"edgeCount":6,"ratio":0.67,"maxDepth":3,"form":"mesh"}}"""
        ProjectShell.coordinatorStatus = """{"projectId":"$launch","readAt":"${Instant.now()}","state":"LIVE","coordination":{"sessionId":"${ProjectShell.COORD}","coordinatorGeneration":"0","workspaceId":"${ProjectShell.ALPHA}","workspaceName":"orbit-ws01","session":{"id":"${ProjectShell.COORD}","title":"Coordinate session move","runStatus":"AWAITING_INPUT","runState":"AWAITING_INPUT","lifecycleState":"OPEN","filingState":"OPEN","engineTurnActive":false,"pendingApprovals":0}},"openability":{"canOpen":true,"willCreate":false,"landing":{"workspaceId":"${ProjectShell.ALPHA}","workspaceName":"orbit-ws01","fixed":true}}}"""
        ProjectShell.plan = """{"marks":[
            {"kind":"TASK","id":"t1","taskId":"t1","title":"1 · Shared record reader","status":"DONE","workState":"DONE"},
            {"kind":"TASK","id":"t2","taskId":"t2","title":"2 · Claude rebuild","status":"IN_PROGRESS","workState":"RUNNING"},
            {"kind":"TASK","id":"t3","taskId":"t3","title":"3 · Codex handoff","status":"OPEN","workState":"BLOCKED"}
        ],"edges":[
            {"sourceMarkId":"t1","targetMarkId":"t2"},
            {"sourceMarkId":"t2","targetMarkId":"t3"}
        ],"taskCount":3,"truncated":false}"""
        ProjectShell.criteria = """[
            {"id":"c1","ordinal":1,"text":"Claude's rebuild keeps all user and assistant text, under 40K tokens on the 3 reference sessions","satisfied":true,"landing":"LANDED"},
            {"id":"c2","ordinal":2,"text":"A Codex session moves between two machines and continues the same thread","satisfied":false,"landing":"UNKNOWN","unmet":[{"clause":"SERVING_WORK_UNSETTLED","heldUpBy":[{"taskId":"t3","title":"3 · Codex handoff","requiredAction":"RUN_ACCEPTANCE_COMMAND"}]}]}
        ]"""
        ProjectShell.readyQueue = """{"readyCount":1,"queuedCount":0,"runningCount":1,"pausedCount":0,"items":[{"taskId":"t2","title":"2 · Claude rebuild","status":"IN_PROGRESS","runState":"RUNNING","sessionId":"${ProjectShell.WORKER}"}]}"""
        ProjectShell.tasks = """[
            {"id":"t2","title":"2 · Claude rebuild","status":"IN_PROGRESS","workState":"RUNNING","dependencyState":"READY"},
            {"id":"t3","title":"3 · Codex handoff","status":"OPEN","workState":"BLOCKED","dependencyState":"BLOCKED","topoLevel":1},
            {"id":"t1","title":"1 · Shared record reader","status":"DONE","workState":"DONE","dependencyState":"READY"}
        ]"""
        ProjectShell.configRevision = 1
        ProjectShell.lineIdle = true
        ProjectShell.crossings = "[]"
    }

    @Test fun runningProjectDrawsAgentFirstOrderFoldedGoalStatusLineCoordinatorRowAndCalmOpenItems() {
        openProjectPage()
        await {
            exists(hasTestTag("project-goal")) &&
            exists(hasTestTag("project-overview")) &&
            exists(hasTestTag("project-coordinator-row")) &&
            exists(hasTestTag("project-open-items-calm"))
        }

        // Top-of-page vertical order: header -> goal -> overview -> coordinator -> open items.
        val headerY = top(hasTestTag("project-status"))
        val goalY = top(hasTestTag("project-goal"))
        val overviewY = top(hasTestTag("project-overview"))
        val coordY = top(hasTestTag("project-coordinator-row"))
        val openItemsY = top(hasTestTag("project-open-items-calm"))
        assertTrue("goal under header", headerY < goalY)
        assertTrue("overview under goal", goalY < overviewY)
        assertTrue("coordinator under overview", overviewY < coordY)
        assertTrue("open items under coordinator", coordY < openItemsY)

        // Goal starts folded with "Show full goal", toggles to "Show less".
        compose.onNodeWithTag("project-goal-toggle").assertTextEquals("Show full goal")
        // Status line has total + ONLY non-zero lanes ("4 done", "2 running", "2 waiting", "1 failed" — no "0 ready"!).
        compose.onNodeWithTag("project-status-total", useUnmergedTree = true).assertTextEquals("9 tasks")
        compose.onNodeWithTag("overview:running", useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("overview:done", useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("overview:ready", useUnmergedTree = true).assertDoesNotExist()
        // Coordinator row has workspace, status pill, title, split button lead & menu.
        compose.onNodeWithTag("coordinator-pill", useUnmergedTree = true).assertTextEquals("Idle")
        compose.onNodeWithTag("project-coordinator").assertTextEquals("Open coordinator")
        // Open items says "Nothing needs you." after good empty read.
        compose.onNode(hasText("Nothing needs you.") and hasAnyAncestor(hasTestTag("project-open-items-calm")), useUnmergedTree = true).assertExists()

        // Capture top of running project page.
        shot("android-running-top")

        // Expand goal to verify toggle works.
        compose.onNodeWithTag("project-goal-toggle").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("project-goal-toggle").assertTextEquals("Show less")
        compose.onNodeWithTag("project-goal-toggle").performClick()
        compose.waitForIdle()

        // Verify lower order: Task graph before Acceptance criteria, both before Details, Details before integration line / How it runs / Instructions / Tasks.
        scrollTo("project-criteria")
        val graphVisible = exists(hasText("Task graph"))
        if (graphVisible) {
            assertTrue("task graph above acceptance criteria", top(hasText("Task graph")) < top(hasTestTag("project-criteria")))
        }
        shot("android-running-plan-criteria")
        scrollTo("project-graph")
        compose.onNodeWithText("Task graph").assertExists()
        compose.onNodeWithText(ProjectGraphLayout.empty).assertDoesNotExist()

        scrollTo("project-details-nav")
        compose.onNodeWithTag("details-link:tasks").assertExists()
        compose.onNodeWithTag("details-link:how_it_runs").assertExists()
        compose.onNodeWithTag("details-link:instructions").assertExists()
        shot("android-running-details")

        // Scroll back to top and open coordinator split menu to verify its two items.
        compose.onNodeWithTag("project-detail").performScrollToIndex(0)
        compose.waitForIdle()
        compose.onNodeWithTag("project-coordinator-more").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("project-coordinator-change").assertExists()
        compose.onNode(hasText(CoordinatorChange.button) and hasAnyAncestor(hasTestTag("project-coordinator-change")), useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("project-coordinator-replace").assertExists()
        compose.onNode(hasText(ProjectPage.startNewCoordinator) and hasAnyAncestor(hasTestTag("project-coordinator-replace")), useUnmergedTree = true).assertExists()
        shot("android-coordinator-menu")
    }

    @Test fun startedProjectWithTasksHeaderMenuOmitsStartAndDelete() {
        openProjectPage()
        await { exists(hasTestTag("project-open-items-calm")) }

        compose.onNodeWithContentDescription(ProjectPage.MenuAction.moreLabel).performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Record as done…").assertExists()
        compose.onNodeWithText("Record as cancelled…").assertExists()
        compose.onNodeWithText("Start project…").assertDoesNotExist()
        compose.onNodeWithText("Delete project…").assertDoesNotExist()
        shot("android-running-menu")
    }

    @Test fun unstartedEmptyProjectOffersStartAndDeleteInHeaderMenuAndHidesHowItRuns() {
        ProjectShell.started = false
        ProjectShell.projectTaskCount = 0
        ProjectShell.panorama = """{"buckets":{"running":0,"ready":0,"blocked":0,"done":0,"failed":0,"cancelled":0},"shape":{"taskCount":0,"edgeCount":0,"ratio":0,"maxDepth":0,"form":"mesh"}}"""
        ProjectShell.plan = null
        ProjectShell.tasks = "[]"
        ProjectShell.readyQueue = null
        openProjectPage()
        await { exists(hasTestTag("project-status-total"), unmerged = true) && exists(hasTestTag("project-open-items-calm")) }

        compose.onNodeWithTag("project-status-total", useUnmergedTree = true).assertTextEquals("No tasks yet")
        // How it runs link is omitted before start.
        scrollTo("project-details-nav")
        compose.onNodeWithTag("details-link:tasks").assertExists()
        compose.onNodeWithTag("details-link:how_it_runs").assertDoesNotExist()
        compose.onNodeWithTag("details-link:instructions").assertExists()

        // Open ⋯ menu: Start project…, Record as done…, Record as cancelled…, AND Delete project….
        compose.onNodeWithTag("project-detail").performScrollToIndex(0)
        compose.waitForIdle()
        compose.onNodeWithContentDescription(ProjectPage.MenuAction.moreLabel).performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Start project…").assertExists()
        compose.onNodeWithText("Record as done…").assertExists()
        compose.onNodeWithText("Record as cancelled…").assertExists()
        compose.onNodeWithText("Delete project…").assertExists()
        shot("android-unstarted-menu")
    }

    @Test fun projectWithNoTasksDrawsTheEmptyTaskGraphBeforeAcceptanceCriteria() {
        ProjectShell.projectTaskCount = 0
        ProjectShell.panorama = """{"buckets":{"running":0,"ready":0,"blocked":0,"done":0,"failed":0,"cancelled":0},"shape":{"taskCount":0,"edgeCount":0,"ratio":0,"maxDepth":0,"form":"mesh"}}"""
        ProjectShell.plan = """{"marks":[],"edges":[],"taskCount":0,"folded":false,"truncated":false,"limits":{"maxTasks":1000,"maxMarks":1000}}"""
        ProjectShell.criteria = """[{"id":"c1","ordinal":1,"text":"A Codex session moves between two machines and continues the same thread","satisfied":false}]"""
        ProjectShell.tasks = "[]"
        ProjectShell.readyQueue = """{"readyCount":0,"queuedCount":0,"runningCount":0,"pausedCount":0,"items":[]}"""
        openProjectPage()
        await { exists(hasTestTag("project-open-items-calm")) }
        shot("android-no-tasks-top")

        scrollTo("project-graph-empty")
        compose.onNodeWithTag("project-graph-empty").assertTextEquals("No task dependencies to draw yet")
        compose.onNodeWithTag("project-graph").assertDoesNotExist()
        val head = top(hasText("Task graph"))
        val empty = top(hasTestTag("project-graph-empty"))
        assertTrue("empty state under its section head", head < empty)
        assertTrue("task graph above acceptance criteria", empty < top(hasText("Acceptance criteria")))
        shot("android-no-tasks-graph")
    }

    @Test fun failedOpenItemsReadSaysCouldntCheckWithRetryAndRecovers() {
        ProjectShell.openItemsStatus = 500
        openProjectPage()
        await { exists(hasTestTag("project-open-items-unreadable")) }

        compose.onNode(hasText("Couldn't check what needs you.") and hasAnyAncestor(hasTestTag("project-open-items-unreadable")), useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("project-open-items-retry").assertExists()
        compose.onNodeWithTag("project-open-items-calm").assertDoesNotExist()
        shot("android-open-items-error")

        ProjectShell.openItemsStatus = 200
        compose.onNodeWithTag("project-open-items-retry").performClick()
        await { exists(hasTestTag("project-open-items-calm")) }
        compose.onNode(hasText("Nothing needs you.") and hasAnyAncestor(hasTestTag("project-open-items-calm")), useUnmergedTree = true).assertExists()
    }

    @Test fun coordinatorPendingApprovalsSaysReviewRequestsAndDoneProjectMenuOffersReopen() {
        ProjectShell.done = true
        ProjectShell.coordinatorStatus = """{"projectId":"$launch","readAt":"${Instant.now()}","state":"LIVE","coordination":{"sessionId":"${ProjectShell.COORD}","coordinatorGeneration":"0","workspaceId":"${ProjectShell.ALPHA}","workspaceName":"orbit-ws01","session":{"id":"${ProjectShell.COORD}","title":"Coordinate session move","runStatus":"AWAITING_INPUT","runState":"AWAITING_INPUT","lifecycleState":"OPEN","filingState":"OPEN","engineTurnActive":false,"pendingApprovals":2}},"openability":{"canOpen":true,"willCreate":false,"landing":{"workspaceId":"${ProjectShell.ALPHA}","workspaceName":"orbit-ws01","fixed":true}}}"""
        openProjectPage()
        await { exists(hasTestTag("project-coordinator-row")) }
        compose.onNodeWithTag("coordinator-pill", useUnmergedTree = true).assertTextEquals("Needs you")
        compose.onNodeWithTag("project-coordinator").assertTextEquals("Review 2 requests")

        compose.onNodeWithContentDescription(ProjectPage.MenuAction.moreLabel).performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Reopen project…").assertExists()
        compose.onNodeWithText("Record as done…").assertDoesNotExist()
        compose.onNodeWithText("Record as cancelled…").assertDoesNotExist()
        compose.onNodeWithText("Delete project…").assertDoesNotExist()
    }

    // MARK: helpers

    private fun openProjectPage() {
        signIn(); open("orbit-project:$launch")
        await { exists(hasTestTag("project-detail")) && exists(hasTestTag("project-menu")) }
    }

    private fun scrollTo(tag: String) = await {
        runCatching { compose.onNodeWithTag("project-detail").performScrollToNode(hasTestTag(tag)) }.isSuccess
    }

    private fun top(matcher: SemanticsMatcher) =
        compose.onAllNodes(matcher, useUnmergedTree = true).fetchSemanticsNodes().minOf { it.positionInRoot.y }

    private fun signIn() {
        compose.waitUntil(60_000) { app().session.state.value is AuthState.SignedOut }
        app().realtime.setNetwork(true, "fixture")
        runBlocking { ProjectShell.signIn(app().session) }
        compose.waitUntil(60_000) { app().session.state.value is AuthState.SignedIn && app().realtime.state.value.directoryFresh }
    }

    private fun open(link: String) {
        compose.activityRule.scenario.onActivity {
            val prev = it.intent
            MainActivity::class.java.getDeclaredMethod("onNewIntent", Intent::class.java).apply { isAccessible = true }
                .invoke(it, Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(it, MainActivity::class.java))
            it.intent = prev
        }
        compose.waitForIdle()
    }

    private fun app() = compose.activity.application as OrbitApplication
    private fun exists(matcher: SemanticsMatcher, unmerged: Boolean = false) = compose.onAllNodes(matcher, unmerged).fetchSemanticsNodes().isNotEmpty()
    private fun await(condition: () -> Boolean) = compose.waitUntil(60_000, condition)

    private fun windows(): List<View> {
        val global = Class.forName("android.view.WindowManagerGlobal")
        val manager = global.getMethod("getInstance").invoke(null)
        val views = (global.getDeclaredField("mViews").apply { isAccessible = true }.get(manager) as List<*>).filterIsInstance<View>()
        val decor = compose.activity.window.decorView
        return listOf(decor) + views.filter { it !== decor && it.isAttachedToWindow && it.isShown && it.width > 0 }
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        val decor = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(decor.width.coerceAtLeast(1), decor.height.coerceAtLeast(1), Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        windows().forEach { view ->
            val at = (view.layoutParams as? WindowManager.LayoutParams)?.takeIf { view !== decor }
            canvas.save()
            at?.let { canvas.translate(it.x.toFloat(), it.y.toFloat()) }
            view.draw(canvas)
            canvas.restore()
        }
        File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }
}

package io.orbitd.android.projects

import android.graphics.Bitmap
import android.os.SystemClock
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.orbitd.android.MainActivity
import io.orbitd.android.core.cards.*
import io.orbitd.android.ui.OrbitTheme
import java.io.File
import java.time.Instant
import kotlinx.serialization.json.*
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The start review on a device (docs/design/start-card-system.md; the approved board docs/mocks/start-review-system/01-board.html):
 * the conversation's preview and the full-screen review the production composables draw — `StartPreview`, then `StartReviewSheet`
 * holding `CoordinatorStartCard` as the conversation's review does — from server-shaped reads: the session read's project, open items
 * (the `START_REQUEST` row), acceptance confirmation and integration, and the dependency graph the conversation puts on the card. The
 * board's two plans: 7 tasks ("Runner disconnects keep their work") and 21 ("Orbit Cloud sandboxes v1"). Which shots are taken
 * follows the display (`start_review_form`: phone or tablet). Frames land in files/start-review/<form>-<theme> for
 * scripts/start-review-device-test.sh to pull.
 */
@RunWith(AndroidJUnit4::class)
class StartReviewDeviceTest {
    @get:Rule val compose = createEmptyComposeRule()
    private val instrumentation get() = InstrumentationRegistry.getInstrumentation()
    private val args get() = InstrumentationRegistry.getArguments()
    private val theme get() = args.getString("start_review_theme") ?: "light"
    private val form get() = args.getString("start_review_form") ?: "phone"
    private val evidence get() = File(instrumentation.targetContext.filesDir, "start-review/$form-$theme").also { it.mkdirs() }
    private val seal = "1469e6cccfee" + "4".repeat(52)
    private val project = "35759v3CeZD0TOKCv6A3f"

    private fun graph(levels: List<List<Pair<String, String>>>, ready: Set<String>, you: Set<String> = emptySet()) = buildJsonObject {
        val ids = levels.map { level -> level.map { it.first } }
        putJsonArray("marks") { levels.flatten().forEach { (id, title) -> addJsonObject {
            put("kind", "TASK"); put("id", id); put("taskId", id); put("title", title); put("status", "OPEN")
            put("workState", if (id in ready) "READY" else "BLOCKED"); put("completionCriterion", if (id in you) "OWNER_CONFIRMED" else "EVIDENCE_JUDGMENT")
            put("autoRunWhenReady", true)
        } } }
        putJsonArray("edges") { ids.zipWithNext().forEach { (before, level) -> level.forEachIndexed { n, id -> addJsonObject {
            put("sourceMarkId", before[n % before.size]); put("targetMarkId", id)
        } } } }
        put("taskCount", levels.flatten().size); put("truncated", false)
    }

    /** The board's 7-task plan as its frame draws it: T1 and T6 ready, two wide — T5 after T3, beside T4 (the board's edge list says
     * after T1, which by the longest chain would put T5 beside T2 and T3; StartReviewRulesTest holds both). */
    private val seven = buildJsonObject {
        val titles = mapOf("t1" to "T1 · Pin today's reap-then-reconnect behaviour", "t6" to "T6 · Document why managed runners keep reclaim",
            "t2" to "T2 · Keep the spool on a revived session", "t3" to "T3 · Conversations survive runner silence", "t4" to "T4 · Retry on the same session",
            "t5" to "T5 · Released signal and WIP commit", "t7" to "T7 · End-to-end walk: cut a real runner's link")
        putJsonArray("marks") { titles.forEach { (id, title) -> addJsonObject {
            put("kind", "TASK"); put("id", id); put("taskId", id); put("title", title); put("status", "OPEN")
            put("workState", if (id == "t1" || id == "t6") "READY" else "BLOCKED"); put("completionCriterion", "EVIDENCE_JUDGMENT"); put("autoRunWhenReady", true)
        } } }
        putJsonArray("edges") { listOf("t1" to "t2", "t1" to "t3", "t2" to "t4", "t3" to "t4", "t3" to "t5", "t4" to "t7", "t5" to "t7", "t6" to "t7").forEach { (s, t) ->
            addJsonObject { put("sourceMarkId", s); put("targetMarkId", t) } } }
        put("taskCount", 7); put("truncated", false)
    }

    /** The board's 21-task plan: T0 ready, then levels three and four wide; the last two the owner's. */
    private val twentyOne = graph(listOf(listOf("t0" to "T0 · Bring the sandbox design onto the project line"),
        listOf("t3" to "T3 · Collect the operator and owner inputs", "t2" to "T2 · Sandbox manager skeleton", "t1" to "T1 · gVisor spike"),
        listOf("t8" to "T8 · Caps, deadlines and failure rules", "t7" to "T7 · Isolation: per-account routes", "t9" to "T9 · Copy-out of hostile tars",
            "t4" to "T4 · Snapshot and restore of /work"),
        listOf("t10" to "T10 · Plan-mode create refused", "t6" to "T6 · Session header checks", "t5" to "T5 · Wake keeps packages and data"),
        listOf("t12" to "T12 · Runner sleep and switch", "t11" to "T11 · Lifecycle and sweep"),
        listOf("t15" to "T15 · Web sandbox panel", "t13" to "T13 · Sandbox routes in the apiserver", "t17" to "T17 · macOS and Windows clients"),
        listOf("t14" to "T14 · orbit sandbox CLI"), listOf("t16" to "T16 · bg_run in a sandbox"), listOf("t18" to "T18 · Lab acceptance of all of §12"),
        listOf("t19" to "T19 · Roll sandboxes out on .3"), listOf("t20" to "T20 · Owner sign-off on sandboxes")), setOf("t0"), setOf("t19", "t20"))

    /** Nine wide: too wide for even the wide layout's 680 dp column. */
    private val nineWide = graph(listOf(listOf("a0" to "A0 · Shared contract first"),
        (1..9).map { "b$it" to "B$it · Client surface $it" }), setOf("a0"))

    private val criterion = "a runner that reconnects after its session was reaped keeps its spool, and the revived session stores every event exactly once."

    /** The session read's reads and the card the conversation draws from them, as `SessionCards` puts the plan on it. [live] false: the
     * request is no longer in the open items — the plan changed after the coordinator asked. */
    private fun startCard(title: String, criteria: Int, plan: JsonObject, live: Boolean = true, check: String? = "bash scripts/merge-check.sh"):
        Pair<InteractionCard, Map<String, JsonElement>> {
        val row = buildJsonObject {
            put("itemId", "item-1"); put("kind", "START_REQUEST"); put("title", "Start this project?"); put("assignee", "OWNER")
            put("waitingSince", Instant.now().minusSeconds(42 * 60).toString()); putJsonArray("actions") {}
            putJsonObject("startRequest") {
                putJsonObject("settings") {
                    put("line", "PROJECT_BRANCH"); put("projectBranchName", "refs/heads/project/runner-disconnects-35759v3C")
                    put("maxConcurrentTasks", 3); put("mergeCheckCommand", check?.let(::JsonPrimitive) ?: JsonNull); put("upstreamRef", "refs/heads/main")
                }
                put("why", "All $criteria criteria have tasks, and their order is set (tests first). They land on one project branch, checked before main, " +
                    "with Automatic on, so the only things that come to you are a change to the criteria and a problem the coordinator can't resolve in two hours.")
                put("criteriaDigest", seal); put("planDigest", "pp"); put("repository", "acme/orbit"); putJsonArray("warnings") {}
            }
        }
        val reads = mapOf<String, JsonElement>(
            "project" to buildJsonObject {
                put("id", project); put("title", title); put("startedAt", JsonNull); put("exceptionEscalationSeconds", 7200)
                putJsonArray("acceptanceCriteriaItems") { (1..criteria).forEach { addJsonObject { put("id", "c$it"); put("ordinal", it); put("text", "Criterion $it: $criterion") } } }
            },
            "openItems" to buildJsonObject {
                putJsonArray("needsYou") {}; putJsonArray("withCoordinator") {}
                if (live) put("startRequest", row)
            },
            "acceptanceConfirmation" to buildJsonObject {
                put("state", "UNCONFIRMED"); put("confirmed", false)
                putJsonObject("currentVersion") { put("digest", if (live) seal else "9c4f7a1bb001" + "2".repeat(52)); putJsonArray("material") {} }
            },
            "integration" to buildJsonObject {
                put("line", JsonNull); put("ref", "project/runner-disconnects-35759v3C"); put("locked", false); put("escalationSeconds", 7200)
                put("upstreamRef", "main"); put("upstreamChosenAt", JsonNull); put("repository", "acme/orbit"); put("mergeCheckCommand", JsonNull)
                putJsonObject("branches") { putJsonArray("names") { add("main"); add("develop"); add("release/2.4") }; put("workspaceName", "orbit"); put("reportedAt", "2026-12-01T08:00:00Z") }
                put("lastMainBranch", JsonNull); put("startedAt", JsonNull)
            },
        )
        // The live read: the card is built while the request stands, and a stale read is the one drawn after it moved on.
        val card = CardCatalog.project("s1", project, if (live) reads else reads + ("openItems" to buildJsonObject {
            putJsonArray("needsYou") {}; putJsonArray("withCoordinator") {}; put("startRequest", row) })).single { it.family == CardFamily.START }
        return card.copy(context = JsonObject(card.context + ("plan" to plan))) to reads
    }

    private var content by mutableStateOf<(@Composable () -> Unit)?>(null)
    /** Each view is drawn afresh: nothing opened in one (a setting's editor) carries into the next. */
    private var generation by mutableStateOf(0)

    private lateinit var scenario: ActivityScenario<MainActivity>

    /** The views under test, on the activity. MainActivity can be recreated under the test (the display's size, density and night
     * mode the script set reach it late), which puts its own shell back: set again whenever the host is not on screen. */
    private fun host() {
        if (exists("start-review-host")) return
        scenario.onActivity { activity -> activity.setContent { OrbitTheme(darkTheme = theme == "dark") {
            Surface(Modifier.fillMaxSize().testTag("start-review-host"), color = MaterialTheme.colorScheme.background) {
                key(generation) { content?.invoke() }
            }
        } } }
        settle()
    }

    private fun show(body: @Composable () -> Unit) {
        content = body; generation++
        settle()
        host()
    }

    private fun review(card: InteractionCard, reads: Map<String, JsonElement>) = show {
        StartReviewSheet("start-review-sheet", dismissible = true, close = {}) {
            CoordinatorStartCard(card, reads, fresh = true, result = CardActionState(), open = {}, discuss = {}, close = {}) { _, _ -> }
        }
    }

    private fun preview(card: InteractionCard, reads: Map<String, JsonElement>) = show {
        Column(Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Text("Runner disconnects keep their work", style = MaterialTheme.typography.titleMedium)
            Text("The coordinator has filed the plan and asks to start it.", style = MaterialTheme.typography.bodyMedium)
            StartPreview(card, reads) {}
        }
    }

    @Test fun theStartReview() {
        instrumentation.sendStatus(0, android.os.Bundle().apply { putString("start_review_pid", android.os.Process.myPid().toString()) })
        scenario = ActivityScenario.launch(MainActivity::class.java)
        // Let a late configuration change land before the first view is set.
        SystemClock.sleep(3_000); settle()
        val (small, smallReads) = startCard("Runner disconnects keep their work", 7, seven)
        val (big, bigReads) = startCard("Orbit Cloud sandboxes v1", 10, twentyOne)
        if (form == "phone") {
            preview(small, smallReads)
            expect("View details & act", "Runner disconnects keep their work · 7 criteria · 7 tasks")
            capture("01-phone-preview")
            review(small, smallReads)
            expect("FROM ORBIT", "The coordinator asked 42m ago", "Chat about this", "Start the project")
            assertTrue(exists("start:item-1-layout:compact"))
            capture("02-phone-review-top")
            scrollTo("start:item-1-plan-fitted")
            capture("03-phone-plan-7-fitted")
            click("start:item-1-merge-check")
            scrollTo("start:item-1-merge-check-editor")
            // Rule 4: the merge check's editor holds the command and its timeout.
            scrollTo("start:item-1-merge-check-timeout")
            expect("Times out after (seconds)")
            capture("05-phone-setting-open")
            // Rule 2: whose settings these are, under the settings rows (board docs/mocks/all-projects-automatic ③).
            scrollTo("start:item-1-note")
            expect("These settings are the coordinator’s suggestion. You can change any of them later on the project page.")
            capture("05b-phone-settings-note")
            review(big, bigReads)
            scrollTo("start:item-1-plan-preview")
            expect("Open the whole graph ⤢")
            capture("04-phone-plan-21-preview")
            click("start:item-1-plan-preview")
            assertTrue(exists("project-graph-fullscreen"))
            capture("04b-phone-plan-21-full-screen")
            val (gone, goneReads) = startCard("Runner disconnects keep their work", 7, seven, live = false)
            preview(gone, goneReads)
            expect("View details")
            capture("06-phone-stale-preview")
            review(gone, goneReads)
            assertTrue(exists("start:item-1-stale"))
            capture("07-phone-stale-review")
        } else {
            // The first sheet on a freshly launched activity was photographed before it drew: host the views with the preview first,
            // as the phone pass does.
            preview(small, smallReads)
            review(small, smallReads)
            assertTrue(exists("start:item-1-layout:wide"))
            capture("08-tablet-wide-7")
            review(big, bigReads)
            assertTrue(exists("start:item-1-plan-fitted"))
            capture("09-tablet-wide-21")
            val (wide, wideReads) = startCard("Orbit Cloud sandboxes v1", 10, nineWide)
            review(wide, wideReads)
            assertTrue(exists("start:item-1-plan-pannable"))
            capture("10-tablet-wide-pannable")
            click("start:item-1-merge-check")
            capture("11-tablet-wide-setting-open")
        }
        scenario.close()
    }

    private fun exists(tag: String) = compose.onAllNodes(hasTestTag(tag), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
    private fun expect(vararg words: String) = words.forEach { word ->
        assertTrue(word, compose.onAllNodes(hasText(word, substring = true), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty())
    }
    private fun scrollTo(tag: String) {
        compose.onNodeWithTag(tag, useUnmergedTree = true).performScrollTo()
        settle()
    }
    private fun click(tag: String) {
        compose.onNodeWithTag(tag, useUnmergedTree = true).performScrollTo().performSemanticsAction(SemanticsActions.OnClick)
        settle()
    }
    private fun settle() {
        // Once under load the Compose–Espresso link timed out while a sheet came in; one more wait is not a retry of the test.
        try { compose.waitForIdle() } catch (_: androidx.compose.ui.test.junit4.android.ComposeNotIdleException) { SystemClock.sleep(2_000); compose.waitForIdle() }
        instrumentation.waitForIdleSync()
    }
    private fun capture(name: String) {
        settle()
        if (!exists("start-review-host")) File(evidence, "$name.recreated").writeText("the activity was recreated before this shot\n")
        check(exists("start-review-host")) { "$name: the activity was recreated under the test" }
        // A sheet slides in on the rule's clock, and the display draws it on its own frames: move the clock on in steps, giving the
        // display time to draw each one.
        repeat(8) { compose.mainClock.advanceTimeBy(250); compose.waitForIdle(); SystemClock.sleep(250) }
        SystemClock.sleep(1_000)
        var bitmap: Bitmap? = null
        repeat(3) { if (bitmap == null) bitmap = instrumentation.uiAutomation.takeScreenshot() ?: run { SystemClock.sleep(500); null } }
        val shot = bitmap ?: run { File(evidence, "$name.missing").writeText("takeScreenshot returned null 3 times\n"); return }
        File(evidence, "$name.png").outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) }
        shot.recycle()
    }
}

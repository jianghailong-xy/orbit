package io.orbitd.android.watch

import androidx.activity.compose.setContent
import androidx.compose.runtime.Composable
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.navigation.Origin
import io.orbitd.android.ui.OrbitTheme
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.Instant

/** The session's Watching strip, composed over a real store reading a controlled `/api`: the strip's read-only rows. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp")
class WatchScreensTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val f = WatchFixture
    private val server = FakeWatchServer()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val opened = mutableListOf<OrbitRoute>()
    private val titles: (String?) -> String? = { id -> if (id == "S1") "Coordinator" else if (id == "S7") "Review the contract" else null }

    @After fun close() { scope.cancel() }

    private fun store(): WatchStore = WatchStore(server.auth, runBlocking { server.signIn() }, scope)

    private fun iso(secondsFromNow: Long) = Instant.now().plusSeconds(secondsFromNow).toString()

    /** A watch as the server sends it now: looked at 20 s ago, made ten minutes ago, an hour left. */
    private fun row(id: String, state: String = "ACTIVE", action: String = "RESUME_SESSION", observer: String? = "S1",
        predicate: JsonObject = f.all("TASK_TERMINAL"), targets: List<JsonObject> = f.tasks(2), matches: List<JsonObject> = emptyList(),
        lookedSecondsAgo: Long? = 20) = f.json(id = id, state = state, action = action, observer = observer, predicate = predicate,
        targets = targets, matches = matches, lastEvaluatedAt = lookedSecondsAgo?.let { iso(-it) }, createdAt = iso(-600), expiresAt = iso(3_600))

    private fun show(content: @Composable () -> Unit) {
        compose.activityRule.scenario.onActivity { activity -> activity.setContent { OrbitTheme { content() } } }
        compose.waitForIdle()
    }

    private fun load(store: WatchStore) {
        compose.runOnIdle { scope.launch { store.load() } }
        compose.waitUntil(60_000) { store.state.value.loadState.hasLoaded && !store.state.value.loadState.loading }
    }

    private fun await(tag: String) = compose.waitUntil(60_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
    private fun awaitText(text: String) = compose.waitUntil(60_000) { compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() }

    // MARK: the Watching strip

    @Test fun theStripStaysAwayWhileNothingLiveWillResumeTheSession() {
        server.serve({ listOf(row("N1", action = "NOTIFY_USER", observer = null), row("M1", state = "MATCHED"), row("O1", observer = "S9")) })
        val store = store()
        load(store)
        show { WatchingCardStack(store, "S1", titles) { opened += it } }
        compose.onAllNodesWithTag("session-watches").assertCountEquals(0)
    }

    /** A08-6 (iOS 516ac3389): a wait on tasks alone is an eye on those tasks' rows in the Tasks card, so it draws no Watching card. */
    @Test fun aWaitOnTasksAloneDrawsNoWatchingCard() {
        val target = f.target("T1", title = "Fix the login redirect", status = f.status("IN_PROGRESS", running = true))
        server.serve({ listOf(row("W1", targets = listOf(target))) })
        val store = store()
        load(store)
        show { WatchingCardStack(store, ObjectId.canonical("S1") ?: "S1", titles) { opened += it } }
        compose.waitUntil(60_000) { store.state.value.summaries.isNotEmpty() }
        compose.onAllNodesWithTag("session-watches").assertCountEquals(0)
    }

    /** A task's run session is that task (`targetTask`): a wait on it is an eye on the task's row, so it draws no Watching card
     * either. A session that runs no task keeps the card (`aSessionTargetIsNamedByTheTitleThisClientHolds`). */
    @Test fun aWaitOnATasksRunSessionDrawsNoWatchingCard() {
        val run = JsonObject(f.target("S7", kind = "SESSION", title = "Task: Fix the login redirect", status = f.status("RUNNING", running = true)) +
            ("targetTask" to buildJsonObject { put("id", "T1"); put("title", "Fix the login redirect"); put("status", f.status("IN_PROGRESS", running = true)) }))
        server.serve({ listOf(row("W1", targets = listOf(run), predicate = f.all("SESSION_TURN_SETTLED"))) })
        val store = store()
        load(store)
        show { WatchingCardStack(store, "S1", titles) { opened += it } }
        compose.waitUntil(60_000) { store.state.value.summaries.isNotEmpty() }
        compose.onAllNodesWithTag("session-watches").assertCountEquals(0)
    }

    @Test fun severalTargetsSayWhatTheWaitNeedsAndOpenToTheirRowsMetFirst() {
        // A08-6: a session among the targets is what keeps a wait in the Watching card; its tasks are the Tasks card's eyes too.
        val targets = listOf(f.target("T1", title = "Schema", status = f.status("DONE")),
            f.target("T2", title = "Service", status = f.status("IN_PROGRESS", running = true)),
            f.target("T3", title = "Clients", state = "SATISFIED", status = f.status("DONE")),
            f.target("T4", title = "Docs", status = f.status("FAILED")),
            f.target("S8", kind = "SESSION", status = f.status("AWAITING_INPUT")),
            f.target("T5", title = "Old", state = "GONE"))
        server.serve({ listOf(row("W1", targets = targets, lookedSecondsAgo = 720)) })
        val store = store()
        load(store)
        show { WatchingCardStack(store, "S1", titles) { opened += it } }
        await("session-watches")
        compose.onNodeWithTag("watch-strip-line").assertTextContains("all 4 targets", substring = true)
            .assertTextContains("1 running · 1 failed · 3/5 done", substring = true)
        compose.onNodeWithTag("watch-strip-line").performClick()
        await("watch-strip-target:W1:T3")
        compose.onNodeWithTag("watch-strip-stale:W1").assertTextEquals("Not checked for 12m — the resume may be late.")
        val order = listOf("T3", "T1", "T2", "T4", "S8").map { compose.onNodeWithTag("watch-strip-target:W1:$it").fetchSemanticsNode().positionInRoot.y }
        assertEquals("what the condition has met first, then the watch's own order", order.sorted(), order)
        compose.onAllNodesWithTag("watch-strip-target:W1:T5").assertCountEquals(0)
        compose.onNodeWithTag("watch-strip-target:W1:T2").assertTextContains("Service", substring = true).assertTextContains("Running", substring = true)
    }

    @Test fun aSessionTargetIsNamedByTheTitleThisClientHolds() {
        val target = f.target("S7", kind = "SESSION", status = f.status("AWAITING_INPUT"))
        server.serve({ listOf(row("W1", targets = listOf(target), predicate = f.all("SESSION_TURN_SETTLED"))) })
        val store = store()
        load(store)
        show { WatchingCardStack(store, "S1", titles) { opened += it } }
        await("session-watches")
        compose.onNodeWithTag("watch-strip-line").assertTextContains("Watching", substring = true)
            .assertTextContains("Review the contract", substring = true).assertTextContains("Waiting for your reply", substring = true)
        listOf("Pause", "Resume", "Stop", "Edit").forEach { compose.onAllNodesWithText(it).assertCountEquals(0) }
        // A watch is not a process: nothing here borrows the Background processes tray's words.
        compose.onAllNodesWithText("Background", substring = true, ignoreCase = true).assertCountEquals(0)
        compose.onNodeWithTag("watch-strip-line").performClick()
        await("watch-strip-target:W1:S7")
        compose.onNodeWithTag("watch-strip-target:W1:S7").performClick()
        assertEquals(listOf(OrbitRoute(Destination.SESSION, "S7", origin = Origin.LINK)), opened)
        compose.onNodeWithTag("watch-strip-line").performClick()
        compose.onAllNodesWithTag("watch-strip-target:W1:S7").assertCountEquals(0)
    }
}

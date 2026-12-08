package io.orbitd.android.directory

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.background
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.ui.OrbitTheme
import java.io.File
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** A session row's Tasks mark (docs/mocks/session-row-running-tasks, option A): decoding, wording and drawing. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = io.orbitd.android.TestOrbitApplication::class, qualifiers = "w411dp-h400dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SessionCreatedTasksTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()

    private fun decode(extra: String) = Wire.json.decodeFromString(DirectorySession.serializer(),
        """{"id":"s","title":"Row","status":"AWAITING_INPUT","runState":"AWAITING_INPUT","createdAt":"2026-10-08T08:00:00Z"$extra}""")

    @Test fun decodesTheCountsNullAndAnOlderPayload() {
        assertEquals(SessionCreatedTasksActive(2, 1), decode(""","createdTasksActive":{"running":2,"queued":1}""").createdTasksActive)
        assertNull(decode(""","createdTasksActive":null""").createdTasksActive)
        assertNull(decode("").createdTasksActive)
    }

    @Test fun wordsWhatRunsAndWhatWaits() {
        assertEquals("2 tasks running · 1 queued", SessionCreatedTasksActive(2, 1).tip())
        assertEquals("1 task running", SessionCreatedTasksActive(1, 0).tip())
        assertEquals("1 task queued", SessionCreatedTasksActive(0, 1).tip())
        assertEquals("2 tasks queued", SessionCreatedTasksActive(0, 2).tip())
        assertEquals("1 task running · 3 queued", SessionCreatedTasksActive(1, 3).tip())
    }

    @Test fun theCountIsNothingForNullAndZeros() {
        assertEquals(3, SessionCreatedTasksActive(2, 1).markCount())
        assertNull(SessionCreatedTasksActive(0, 0).markCount())
        assertNull((null as SessionCreatedTasksActive?).markCount())
    }

    @Test fun theRowDrawsTheMarkOnlyWhenTasksRun() {
        compose.setContent { OrbitTheme { Column {
            SessionRow(decode(""","createdTasksActive":{"running":2,"queued":1}""").copy(id = "a"), null, {}, onOptions = {})
            SessionRow(decode(""","createdTasksActive":{"running":0,"queued":0}""").copy(id = "b"), null, {}, onOptions = {})
            SessionRow(decode("").copy(id = "c"), null, {}, onOptions = {})
        } } }
        compose.waitForIdle()
        val marks = compose.onAllNodesWithTag("session-created-tasks", useUnmergedTree = true)
        assertEquals(1, marks.fetchSemanticsNodes().size)
        marks[0].assertContentDescriptionEquals("2 tasks running · 1 queued")
        marks[0].assert(hasAnyDescendant(hasText("3")))
    }

    private fun a(running: Int, queued: Int, done: Int, failed: Int, total: Int) = SessionCreatedTasksActive(running, queued, done, failed, total)

    @Test fun decodesTheOptionalTallies() {
        assertEquals(a(1, 0, 2, 1, 4), decode(""","createdTasksActive":{"running":1,"queued":0,"done":2,"failed":1,"total":4}""").createdTasksActive)
        assertNull(decode(""","createdTasksActive":{"running":1,"queued":0}""").createdTasksActive!!.total)
    }

    @Test fun wordsTheProgressTip() {
        assertEquals("2 of 4 tasks done · 1 running · 1 failed", a(1, 0, 2, 1, 4).badgeTip())
        assertEquals("1 of 4 tasks done · 3 open", a(0, 0, 1, 0, 4).badgeTip())
        assertEquals("4 of 5 tasks done · 1 queued", a(0, 1, 4, 0, 5).badgeTip())
        assertEquals("0 of 1 task done · 1 running", a(1, 0, 0, 0, 1).badgeTip())
        assertEquals("2 tasks running · 1 queued", SessionCreatedTasksActive(2, 1).badgeTip())
    }

    @Test fun theRingShowsWhileAnythingIsInFlightOrOpen() {
        assertEquals(SessionCreatedTasksProgress(2, 1, 1, 4), a(1, 0, 2, 1, 4).progress())
        assertNotNull(a(0, 1, 4, 0, 5).progress())
        assertNotNull(a(0, 0, 1, 0, 4).progress())
        assertNull(a(0, 0, 2, 1, 3).progress())
        assertNull(SessionCreatedTasksActive(0, 0).progress())
        assertNull((null as SessionCreatedTasksActive?).progress())
        assertEquals("total grows to hold the tallies", 5, a(2, 1, 2, 0, 3).progress()!!.total)
        assertFalse(a(0, 0, 2, 1, 3).showsMark())
        assertFalse(SessionCreatedTasksActive(0, 0).showsMark())
        assertTrue(SessionCreatedTasksActive(1, 0).showsMark())
    }

    @Test fun onlyARunningTaskAnimates() {
        assertTrue(a(1, 0, 2, 1, 4).animates())
        assertFalse(a(0, 1, 4, 0, 5).animates())
        assertFalse(a(0, 0, 1, 0, 4).animates())
        assertFalse(SessionCreatedTasksActive(2, 0).animates())
        assertFalse((null as SessionCreatedTasksActive?).animates())
    }

    private fun tallyRow(id: String, active: String) = decode(""","createdTasksActive":$active""").copy(id = id, title = id)

    @Test fun theRowDrawsRingCountAndTip() {
        compose.setContent { OrbitTheme { Column {
            SessionRow(tallyRow("a", """{"running":1,"queued":0,"done":2,"failed":1,"total":4}"""), null, {}, onOptions = {})
            SessionRow(tallyRow("b", """{"running":0,"queued":1,"done":4,"failed":0,"total":5}"""), null, {}, onOptions = {})
            SessionRow(tallyRow("c", """{"running":0,"queued":0,"done":1,"failed":0,"total":4}"""), null, {}, onOptions = {})
            SessionRow(tallyRow("d", """{"running":0,"queued":0,"done":2,"failed":1,"total":3}"""), null, {}, onOptions = {})
        } } }
        compose.mainClock.autoAdvance = false
        val marks = compose.onAllNodesWithTag("session-created-tasks", useUnmergedTree = true)
        assertEquals(3, marks.fetchSemanticsNodes().size)
        marks[0].assertContentDescriptionEquals("2 of 4 tasks done · 1 running · 1 failed")
        marks[0].assert(hasAnyDescendant(hasText("2/4")))
        marks[1].assert(hasAnyDescendant(hasText("4/5")))
        marks[2].assertContentDescriptionEquals("1 of 4 tasks done · 3 open")
        marks[2].assert(hasAnyDescendant(hasText("1/4")))
        assertEquals(3, compose.onAllNodesWithTag("session-created-tasks-ring", useUnmergedTree = true).fetchSemanticsNodes().size)
    }

    /** A project's row draws its coordinator's ring, as its session row would: the server counts only the tasks the coordinator started
     * outside the project there (owner 2026-12-03, docs/mocks/project-row-created-tasks, option A). */
    @Test fun aProjectRowDrawsItsCoordinatorsRing() {
        fun project(id: String, coordinator: DirectorySession?, indicator: SessionProjectRow.Indicator? = null) =
            SessionProjectRow(id, id, "DONE", emptyList(), 1, coordinator, null, null,
                null, null, false, indicator == SessionProjectRow.Indicator.NEEDS_YOU, indicator,
                SessionLine("Deployed", SessionLine.Tone.PREVIEW), SessionProjectRow.Target.Project(id), null, 0)
        compose.setContent { OrbitTheme { Column {
            SessionProjectRowView(project("p1", tallyRow("c1", """{"running":2,"queued":0,"done":0,"failed":0,"total":2}"""),
                SessionProjectRow.Indicator.NEEDS_YOU), {}, {})
            SessionProjectRowView(project("p2", tallyRow("c2", "null")), {}, {})
            SessionProjectRowView(project("p3", null), {}, {})
        } } }
        compose.mainClock.autoAdvance = false
        val marks = compose.onAllNodesWithTag("session-created-tasks", useUnmergedTree = true)
        assertEquals(1, marks.fetchSemanticsNodes().size)
        marks[0].assertContentDescriptionEquals("0 of 2 tasks done · 2 running")
        marks[0].assert(hasAnyDescendant(hasText("0/2")))
        compose.onNodeWithTag("project-row:p1", useUnmergedTree = true).assert(hasAnyDescendant(hasTestTag("session-created-tasks")))
        val indicator = compose.onNodeWithTag("project-row-needs-you", useUnmergedTree = true).fetchSemanticsNode()
        val tasks = marks[0].fetchSemanticsNode()
        assertTrue("project indicator sits left of coordinator tasks", indicator.boundsInRoot.right <= tasks.boundsInRoot.left)
    }

    @Test fun withAnimationsRemovedNothingMoves() {
        val app = RuntimeEnvironment.getApplication()
        android.provider.Settings.Global.putFloat(app.contentResolver, android.provider.Settings.Global.ANIMATOR_DURATION_SCALE, 0f)
        assertTrue(io.orbitd.android.reader.BackgroundTrayLogic.animationsRemoved(app))
    }

    private fun shotFile(name: String): File {
        val root = generateSequence(File(System.getProperty("user.dir")!!)) { it.parentFile }.first { File(it, "src/android").isDirectory }
        return File(root, "src/android/build/evidence/session-row-task-ring").also { it.mkdirs() }.let { File(it, "$name.png") }
    }

    private fun capture(file: File) = file.outputStream().use { val view = compose.activity.window.decorView
        val bitmap = android.graphics.Bitmap.createBitmap(view.width, view.height, android.graphics.Bitmap.Config.ARGB_8888)
        view.draw(android.graphics.Canvas(bitmap))
        bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }

    private fun frames(name: String, dark: Boolean) {
        compose.mainClock.autoAdvance = false
        compose.setContent { OrbitTheme(darkTheme = dark) { androidx.compose.material3.Surface(color = MaterialTheme.colorScheme.background) { Column(Modifier.width(411.dp)) {
            SessionRow(tallyRow("Running: 2/4 with one failed", """{"running":1,"queued":0,"done":2,"failed":1,"total":4}"""), null, {}, onOptions = {})
            SessionRow(tallyRow("Queued only: still", """{"running":0,"queued":1,"done":4,"failed":0,"total":5}"""), null, {}, onOptions = {})
            SessionRow(tallyRow("Idle: grey ring", """{"running":0,"queued":0,"done":1,"failed":0,"total":4}"""), null, {}, onOptions = {})
            SessionRow(tallyRow("All finished: nothing", """{"running":0,"queued":0,"done":2,"failed":1,"total":3}"""), null, {}, onOptions = {})
            SessionRow(tallyRow("Older server: checkbox", """{"running":2,"queued":1}"""), null, {}, onOptions = {})
        } } } }
        for ((i, ms) in listOf(0L, 600L, 600L, 600L).withIndex()) {
            compose.mainClock.advanceTimeBy(ms)
            capture(shotFile("$name-frame$i"))
        }
    }

    @Test fun shotLight() = frames("light", false)
    @Test fun shotDark() = frames("dark", true)
}

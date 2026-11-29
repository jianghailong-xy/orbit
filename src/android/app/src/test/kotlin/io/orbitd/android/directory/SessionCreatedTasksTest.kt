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

    private fun shot(name: String, dark: Boolean) {
        compose.setContent { OrbitTheme(darkTheme = dark) { androidx.compose.material3.Surface(color = MaterialTheme.colorScheme.background) { Column(Modifier.width(411.dp)) {
            SessionRow(decode(""","createdTasksActive":{"running":2,"queued":1}""").copy(id = "a", title = "Ship the Android row mark"), null, {}, onOptions = {})
            SessionRow(decode(""","createdTasksActive":{"running":0,"queued":2},"phase":"IDLE","released":false,"lastTurnOutcome":"ANSWERED","completedAt":"2026-10-08T09:00:00Z"""").copy(id = "b", title = "Completed with queued tasks"), null, {}, onOptions = {})
            SessionRow(decode("").copy(id = "c", title = "No tasks: nothing drawn"), null, {}, onOptions = {})
        } } } }
        compose.waitForIdle()
        val root = generateSequence(File(System.getProperty("user.dir")!!)) { it.parentFile }.first { File(it, "src/android").isDirectory }
        val out = File(root, "src/android/build/evidence/session-row-running-tasks").also { it.mkdirs() }
        File(out, "$name.png").outputStream().use { val view = compose.activity.window.decorView
            val bitmap = android.graphics.Bitmap.createBitmap(view.width, view.height, android.graphics.Bitmap.Config.ARGB_8888)
            view.draw(android.graphics.Canvas(bitmap))
            bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun shotLight() = shot("light", false)
    @Test fun shotDark() = shot("dark", true)
}

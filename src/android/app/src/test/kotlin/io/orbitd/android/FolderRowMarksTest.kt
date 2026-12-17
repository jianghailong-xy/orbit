package io.orbitd.android

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.core.auth.AuthState
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import io.orbitd.android.navigation.DrawerCopy
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** A folder shows that it is doing something, not how much is in it (owner 2026-11-30, board docs/mocks/ios-folder-row-trailing):
 * a running folder gets the blue dot on its icon (and no other row does), one a full runner holds gets iOS's grey clock in that corner
 * (board queue-on-folder-and-workspace ③), and who waits on you keeps its amber number. The count
 * Text carried no semantics, so its absence is shown by the before/after shots rather than asserted. Also writes
 * `src/android/build/evidence/folder-row-marks/<SHOT_NAME>.png` (SHOT_NAME defaults to `after`). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = NavShellApplication::class, qualifiers = "w411dp-h891dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class FolderRowMarksTest {
    @get:Rule(order = 0)
    val mainDispatcher = object : TestWatcher() {
        override fun starting(description: Description) { Dispatchers.setMain(UnconfinedTestDispatcher()) }
        override fun finished(description: Description) { Dispatchers.resetMain() }
    }
    @get:Rule(order = 1)
    val compose = createAndroidComposeRule<MainActivity>()

    @Before fun start() = NavShell.reset()

    private fun filed(id: String, title: String, folder: String, running: Boolean = false, pending: Int = 0, held: Boolean = false) =
        NavShell.row(id, title, pending = pending, fields = (if (running) ""","status":"RUNNING","runState":"RUNNING"""" else "") +
            (if (held) ""","status":"PENDING","runState":"QUEUED","queuedReason":"runner_at_capacity"""" else "") + ""","folderId":"$folder"""")

    @Test fun aRunningFolderHasADotAHeldOneAClockAndNoRowHasACount() {
        NavShell.folders = """[{"id":"34A05cFolderRunning01","workspaceId":"${NavShell.ALPHA}","name":"Busy"},
            {"id":"34A05cFolderQuiet0001","workspaceId":"${NavShell.ALPHA}","name":"Quiet"},
            {"id":"34A05cFolderAsks00001","workspaceId":"${NavShell.ALPHA}","name":"Asks"},
            {"id":"34A05cFolderEmpty0001","workspaceId":"${NavShell.ALPHA}","name":"Empty one"},
            {"id":"34A05cFolderHeld00001","workspaceId":"${NavShell.ALPHA}","name":"Held"}]"""
        NavShell.extra = mapOf("open" to listOf(
            filed("34A05cSessionRun000001", "Running one", "34A05cFolderRunning01", running = true),
            filed("34A05cSessionRun000002", "Running two", "34A05cFolderRunning01", running = true),
            filed("34A05cSessionRun000003", "Idle three", "34A05cFolderRunning01"),
            filed("34A05cSessionIdle00001", "Idle one", "34A05cFolderQuiet0001"),
            filed("34A05cSessionIdle00002", "Idle two", "34A05cFolderQuiet0001"),
            filed("34A05cSessionAsk000001", "Asks one", "34A05cFolderAsks00001", pending = 1),
            filed("34A05cSessionHeld00001", "Held one", "34A05cFolderHeld00001", held = true)))
        compose.waitUntil(60_000) { (compose.activity.application as OrbitApplication).session.state.value is AuthState.SignedOut }
        (compose.activity.application as OrbitApplication).realtime.setNetwork(true, "fixture")
        runBlocking { NavShell.signIn((compose.activity.application as OrbitApplication).session) }
        compose.waitUntil(60_000) { compose.onAllNodesWithTag("folder-row:34A05cFolderEmpty0001").fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        shot()

        fun row(id: String) = hasAnyAncestor(hasTestTag("folder-row:$id"))
        compose.onNode(hasTestTag("folder-running-dot") and row("34A05cFolderRunning01"), useUnmergedTree = true).assertExists()
        compose.onAllNodesWithTag("folder-running-dot", useUnmergedTree = true).assertCountEquals(1)
        // A full runner holds the one session in Held and nothing there runs: iOS's grey clock, read as why it waits.
        compose.onNode(hasTestTag("folder-waiting-clock") and row("34A05cFolderHeld00001"), useUnmergedTree = true).assertExists()
        compose.onAllNodesWithTag("folder-waiting-clock", useUnmergedTree = true).assertCountEquals(1)
        assertEquals("1 sessions. 1 session waiting for a free slot",
            compose.onNodeWithTag("folder-row:34A05cFolderHeld00001").fetchSemanticsNode().config.getOrNull(SemanticsProperties.StateDescription))
        // The amber number stays: it is read as its label (`NeedsYouCount`), the total only in the row's state words.
        compose.onNode(hasContentDescription(DrawerCopy.waitingForYou(1)) and row("34A05cFolderAsks00001"), useUnmergedTree = true).assertExists()
        assertEquals("2 sessions", compose.onNodeWithTag("folder-row:34A05cFolderQuiet0001").fetchSemanticsNode().config.getOrNull(SemanticsProperties.StateDescription))
    }

    private fun shot() {
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        val root = generateSequence(File(System.getProperty("user.dir")!!)) { it.parentFile }.first { File(it, "src/android").isDirectory }
        val out = File(root, "src/android/build/evidence/folder-row-marks").also { it.mkdirs() }
        File(out, (System.getenv("SHOT_NAME") ?: "after") + ".png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}

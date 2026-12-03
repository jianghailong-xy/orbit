package io.orbitd.android.directory

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.compose.setContent
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.text.TextLayoutResult
import io.orbitd.android.MainActivity
import io.orbitd.android.OrbitApplication
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.auth.*
import io.orbitd.android.core.net.*
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.ui.LocalOrbitColors
import io.orbitd.android.ui.OrbitTheme
import java.io.File
import java.time.Instant
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** A project row whose coordinator is down, retrying, or ended and paused (docs/mocks/coordinator-down-project-row, board 4): the real
 * `DirectoryScreen` over fake reads under Robolectric, in light and dark, with the board's own sample rows. The pictures go to
 * `src/android/build/evidence/coordinator-down-android/`. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h900dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class CoordinatorDownRowTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val workspace = "0198f3a2-1111-7000-8000-000000000001"
    private val output: File by lazy {
        val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }.first { File(it, "src/android").isDirectory }
        File(root, "src/android/build/evidence/coordinator-down-android").also { it.mkdirs() }
    }
    private val now = Instant.now()
    private fun ago(minutes: Long) = now.minusSeconds(minutes * 60 + 5).toString()

    private class Sample(val id: String, val title: String, val minutes: Long, val done: Int, val total: Int, val running: Int,
        val coordinator: (DirectorySession) -> DirectorySession, val paused: String? = null)

    /** Board 4's project rows, in its order. */
    private val samples = listOf(
        Sample("healthy", "Billing export", 1, 3, 8, 1, { it.copy(status = "RUNNING", runState = "RUNNING", phase = "RUNNING", released = false,
            lastTurnOutcome = null, lastToolUse = "Bash", currentTurnStartedAt = ago(1)) }),
        Sample("failed", "Search index migration", 4, 7, 12, 0, { it.copy(lastAssistantText = "T6 is on the project line; waiting for the T7 replay.") }),
        Sample("retrying", "Android parity with iOS", 6, 46, 56, 0, { it.copy(retryAt = now.plusSeconds(240).toString()) }),
        Sample("ended", "Open sign-up with Google", 120, 18, 22, 0, { it.copy(lastTurnOutcome = "SUCCEEDED", endReason = "completed") },
            paused = "COORDINATOR_ENDED"),
        Sample("overlap", "Runner disk cleanup", 12, 2, 6, 0, { it }),
    )

    private fun sessions(): List<DirectorySession> = samples.map { sample ->
        sample.coordinator(DirectorySession("c-${sample.id}", title = "${sample.title} coordinator", workspaceId = workspace,
            status = "AWAITING_INPUT", runState = "AWAITING_INPUT", phase = "IDLE", released = true, lastTurnOutcome = "FAILED",
            createdAt = ago(600), lastTurnAt = ago(sample.minutes), listedAt = ago(sample.minutes),
            projectMembership = SessionProjectMembership(sample.id, sample.title, "OPEN", "COORDINATOR")))
    } + DirectorySession("worker", title = "T2 Prune old worktrees", workspaceId = workspace, status = "AWAITING_INPUT", runState = "AWAITING_INPUT",
        pendingApprovals = 1, createdAt = ago(600), lastTurnAt = ago(13), listedAt = ago(13),
        projectMembership = SessionProjectMembership("overlap", "Runner disk cleanup", "OPEN", "TASK")) +
        DirectorySession("plain", title = "Rotate certificates", workspaceId = workspace, status = "AWAITING_INPUT", runState = "AWAITING_INPUT",
            phase = "IDLE", released = true, lastTurnOutcome = "FAILED", lastAssistantText = "The script is ready; running the dry run.",
            createdAt = ago(600), lastTurnAt = ago(20), listedAt = ago(20))

    private fun sidebar() = buildJsonArray {
        samples.forEach { sample -> addJsonObject {
            put("id", sample.id); put("title", sample.title); put("status", "OPEN"); put("startedAt", ago(600))
            putJsonObject("buckets") { put("running", sample.running) }
            putJsonObject("taskCounts") { put("done", sample.done); put("failed", 0); put("total", sample.total) }
            sample.paused?.let { put("pausedAt", ago(sample.minutes)); put("pausedReason", it) }
        } }
    }.toString()

    private fun draw(dark: Boolean) {
        val session = (compose.activity.application as OrbitApplication).session
        compose.waitUntil(60_000) { session.state.value is AuthState.SignedOut }
        runBlocking { session.login(ServerAddress.parse("https://fixture.test"), "a@example.test", "fixture-password") }
        val handle = (session.state.value as AuthState.SignedIn).handle
        val api = DirectoryApi(object : OrbitApi {
            override suspend fun request(handle: SessionHandle, request: ApiRequest): ApiResponse = ApiResponse(200, when (request.path) {
                listOf("users", "me") -> """{"id":"u1","email":"reader@example.test","name":"Reader","preferences":{}}"""
                listOf("projects", "sidebar") -> sidebar()
                else -> "[]"
            }.encodeToByteArray())
        }, handle)
        compose.activityRule.scenario.onActivity { activity -> activity.setContent { OrbitTheme(darkTheme = dark) { Surface {
            colors = Colors(MaterialTheme.colorScheme.error.toArgb(), MaterialTheme.colorScheme.onSurfaceVariant.toArgb(),
                LocalOrbitColors.current.needsYou.toArgb())
            DirectoryScreen(OrbitRoute(Destination.WORKSPACE, workspace), DirectoryData(sessions = mapOf("open" to sessions()), ready = true, fresh = true),
                api, handle, {}, {})
        } } } }
        // The pause is the sidebar's to say: the rows are read once it has answered.
        compose.waitUntil(60_000) { compose.onAllNodes(line("Coordinator ended"), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun line(text: String) = hasTestTag("project-row-line") and hasText(text)
    private fun inRow(id: String, matcher: SemanticsMatcher) = matcher and hasAnyAncestor(hasTestTag("project-row:$id"))
    private fun show(id: String) = compose.onNodeWithTag("directory-list").performScrollToNode(hasTestTag("project-row:$id"))

    private fun colorOf(id: String, text: String): Int {
        val layouts = mutableListOf<TextLayoutResult>()
        compose.onNode(inRow(id, line(text)), useUnmergedTree = true).performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layouts) }
        return layouts.single().layoutInput.style.color.toArgb()
    }

    private fun rows(dark: Boolean) {
        draw(dark)
        val icon = { name: String -> hasTestTag("session-row-icon:$name") }
        fun icons(id: String) = listOf("FAILED", "RETRYING").filter {
            compose.onAllNodes(inRow(id, icon(it)), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
        }
        fun glyphs(id: String) = compose.onAllNodes(inRow(id, hasTestTag("project-row-pause-glyph")), useUnmergedTree = true).fetchSemanticsNodes().size
        val expected = listOf(
            Triple("healthy", "Running Bash…", emptyList<String>()),
            Triple("failed", "Coordinator failed", listOf("FAILED")),
            Triple("retrying", "Coordinator retrying", listOf("RETRYING")),
            Triple("ended", "Coordinator ended", emptyList()),
            Triple("overlap", null, listOf("FAILED")),
        )
        for ((id, text, marks) in expected) {
            show(id)
            text?.let { compose.onNode(inRow(id, line(it)), useUnmergedTree = true).assertExists() }
            assertEquals(id, marks, icons(id))
            assertEquals(id, if (id == "ended") 1 else 0, glyphs(id))
            marks.forEach { mark ->
                val node = compose.onNode(inRow(id, icon(mark)), useUnmergedTree = true).fetchSemanticsNode()
                assertEquals(listOf(if (mark == "FAILED") "Failed" else "Retrying"), node.config.getOrNull(SemanticsProperties.ContentDescription))
            }
        }
        // The icon stands before the indicator and the time, as on a plain row.
        show("overlap")
        val mark = compose.onNode(inRow("overlap", icon("FAILED")), useUnmergedTree = true).fetchSemanticsNode().positionInRoot.x
        val dot = compose.onNode(inRow("overlap", hasTestTag("project-row-needs-you")), useUnmergedTree = true).fetchSemanticsNode().positionInRoot.x
        assertTrue("the icon at $mark, the dot at $dot", mark < dot)
        // Red for failed, the row's quiet tone for retrying, the needs-you amber for the pause.
        val theme = colors!!
        listOf(Triple("failed", "Coordinator failed", theme.error), Triple("retrying", "Coordinator retrying", theme.quiet),
            Triple("ended", "Coordinator ended", theme.amber)).forEach { (id, text, color) ->
            show(id); assertEquals("$id's line", color, colorOf(id, text))
        }
    }

    private class Colors(val error: Int, val quiet: Int, val amber: Int)
    private var colors: Colors? = null

    private fun shot(name: String) {
        compose.onNodeWithTag("directory-list").performScrollToIndex(0)
        compose.waitForIdle()
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }

    @Test fun theRowsInLight() { rows(false); shot("list-light") }

    @Test @Config(qualifiers = "+night") fun theRowsInDark() { rows(true); shot("list-dark") }
}

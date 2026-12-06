package io.orbitd.android.cards

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.ui.OrbitTheme
import io.orbitd.android.watch.WatchTaskPill
import java.io.File
import java.time.Instant
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Verifies the Tasks parking bar (`SessionTasksCardView`) matches iOS `CreatedTasksCard`:
 * 16dp horizontal gutter (aligned with the worktree bar and composer), neutral `onSurface` fill/border
 * (iOS `composerBandCard`), 30dp folded line height, 31dp opened task row height, and the `ic_created_tasks`
 * checkbox square icon (`checkmark.square`).
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp")
class SessionTasksCardRenderingTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val now = Instant.parse("2026-12-07T07:03:00Z")

    private val singleDoneCard = SessionTaskCard(
        rows = listOf(
            SessionTaskCard.Row(
                id = "t1",
                title = "Reclaim failed task sessions when superseded, settled, or closed",
                pill = WatchTaskPill(WatchTaskPill.Kind.DONE, "Done"),
                createdAt = "2026-12-07T06:00:00Z",
                replaces = null,
                watched = false,
                stale = false,
            ),
        ),
        running = 0, failed = 0, done = 1, total = 1, watching = 0, stale = false,
    )

    private val multiCard = SessionTaskCard(
        rows = listOf(
            SessionTaskCard.Row("t1", "Deploy the gateway to orbit-prod", WatchTaskPill(WatchTaskPill.Kind.RUNNING, "Running"), "2026-12-07T06:50:00Z", null, watched = true, stale = false),
            SessionTaskCard.Row("t2", "Verify watch delivery on reconnect", WatchTaskPill(WatchTaskPill.Kind.DONE, "Done"), "2026-12-07T06:30:00Z", null, watched = false, stale = false),
            SessionTaskCard.Row("t3", "Backfill migration check", WatchTaskPill(WatchTaskPill.Kind.FAILED, "Failed"), null, null, watched = true, stale = false, elsewhere = true),
        ),
        running = 1, failed = 1, done = 1, total = 3, watching = 2, stale = false,
    )

    @Test fun foldedLineMatchesIosHeightAndBandGutter() {
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    Surface(Modifier.fillMaxSize()) {
                        Column(Modifier.fillMaxWidth().padding(top = 24.dp)) {
                            SessionTasksCardView(singleDoneCard, emptyList(), now, opened = false, onToggle = {}, open = {})
                            ReferenceBranchBar()
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
        val density = compose.activity.resources.displayMetrics.density
        val cardBounds = compose.onNodeWithTag("session-tasks").getUnclippedBoundsInRoot()
        val lineBounds = compose.onNodeWithTag("session-tasks:line").getUnclippedBoundsInRoot()
        val branchBounds = compose.onNodeWithTag("ref-branch-bar").getUnclippedBoundsInRoot()

        // Horizontal gutter matches the 16dp ComposerBand / WorktreeBar edges.
        assertEquals("left edge aligned with WorktreeBar (16dp)", branchBounds.left.value, cardBounds.left.value, 0.5f)
        assertEquals("right edge aligned with WorktreeBar (16dp)", branchBounds.right.value, cardBounds.right.value, 0.5f)
        assertEquals("16dp start inset", 16f, cardBounds.left.value, 0.5f)

        // Folded header height matches iOS CreatedTasksCard (30pt) and WorktreeBar (30dp), not 48dp.
        val lineHeightDp = lineBounds.bottom.value - lineBounds.top.value
        assertEquals("folded line height matches iOS 30pt", 30f, lineHeightDp, 1.5f)

        // Surface fill is neutral onSurface (matching WorktreeBar), not blue primary accent tint.
        val bmp = captureBitmap()
        val sampleX = ((cardBounds.left.value + 6f) * density).toInt()
        val sampleY = ((cardBounds.top.value + 6f) * density).toInt()
        val pixel = bmp.getPixel(sampleX, sampleY)
        val r = (pixel shr 16) and 0xFF
        val g = (pixel shr 8) and 0xFF
        val b = pixel and 0xFF
        assertTrue("card fill should be neutral, not blue-tinted (rgb=$r,$g,$b)", kotlin.math.abs(b - r) <= 4)
        save(bmp, "folded-light")
        bmp.recycle()
    }

    @Test fun openedRowsMatchIosCompactHeightAndLightDarkRenders() {
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    Surface(Modifier.fillMaxSize()) {
                        Column(Modifier.fillMaxWidth().padding(top = 24.dp)) {
                            SessionTasksCardView(multiCard, emptyList(), now, opened = true, onToggle = {}, open = {})
                            ReferenceBranchBar()
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
        val rowBounds = compose.onNodeWithTag("created-task:t1").getUnclippedBoundsInRoot()
        val rowHeightDp = rowBounds.bottom.value - rowBounds.top.value
        assertEquals("opened task row height matches iOS 31pt", 31f, rowHeightDp, 1.5f)
        val lightBmp = captureBitmap()
        save(lightBmp, "open-light")
        lightBmp.recycle()

        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = true) {
                    Surface(Modifier.fillMaxSize()) {
                        Column(Modifier.fillMaxWidth().padding(top = 24.dp)) {
                            SessionTasksCardView(singleDoneCard, emptyList(), now, opened = false, onToggle = {}, open = {})
                            SessionTasksCardView(multiCard, emptyList(), now, opened = true, onToggle = {}, open = {})
                            ReferenceBranchBar()
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
        val darkBmp = captureBitmap()
        save(darkBmp, "dark")
        darkBmp.recycle()
    }

    @Test fun usesCreatedTasksCheckboxIconAndNeutralSurfaceInSource() {
        val source = generateSequence(File(System.getProperty("user.dir")!!).absoluteFile) { it.parentFile }
            .map { File(it, "app/src/main/kotlin/io/orbitd/android/cards/SessionTasksCard.kt") }.first { it.isFile }.readText()
        assertTrue("uses checkmark.square icon", source.contains("R.drawable.ic_created_tasks"))
        assertFalse("does not use multi-line checklist ic_task", source.contains("R.drawable.ic_task"))
        assertFalse("does not tint card background with accent primary", source.contains(".background(accent.copy("))
        assertFalse("does not tint card border with accent primary", source.contains(".border(1.dp, accent.copy("))
    }

    @Composable
    private fun ReferenceBranchBar() {
        val shape = RoundedCornerShape(8.dp)
        val ink = MaterialTheme.colorScheme.onSurface
        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 6.dp).clip(shape)
            .background(ink.copy(alpha = 0.04f)).border(1.dp, ink.copy(alpha = 0.1f), shape).testTag("ref-branch-bar")) {
            Row(Modifier.padding(horizontal = 10.dp, vertical = 3.dp).heightIn(min = 24.dp),
                verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("orbit/...1fbc85  2 commits · +1493 -18", Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, maxLines = 1)
                Text("✓ Merged", style = MaterialTheme.typography.bodySmall, color = io.orbitd.android.ui.LocalOrbitColors.current.success)
            }
        }
    }

    private val output: File by lazy {
        val root = generateSequence(File(System.getProperty("user.dir")!!).absoluteFile) { it.parentFile }.first { File(it, "src/android/settings.gradle.kts").isFile }
        File(root, "src/android/build/evidence/session-tasks-card").also { it.mkdirs() }
    }

    private fun captureBitmap(): Bitmap {
        compose.waitForIdle()
        val view = compose.activity.window.decorView
        assertTrue(view.width > 0 && view.height > 0)
        return Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888).also { view.draw(Canvas(it)) }
    }

    private fun save(bitmap: Bitmap, name: String) {
        File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}

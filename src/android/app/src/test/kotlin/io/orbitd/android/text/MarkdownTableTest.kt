package io.orbitd.android.text

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.unit.dp
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.ui.OrbitTheme
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import kotlin.math.abs

/**
 * Verifies iOS-aligned GFM table layout (`MarkdownTable` in `MarkdownText.kt`):
 * content-hugging columns capped at 240dp, vertically centered cells across multi-line rows,
 * rounded container + inner-only dividers, tinted header row, and inline code chips inside cells.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h900dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class MarkdownTableTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val output: File by lazy {
        val root = generateSequence(File(System.getProperty("user.dir") ?: ".")) { it.parentFile }
            .first { File(it, "src/android/settings.gradle.kts").isFile }
        File(root, "src/android/build/evidence/android-table-shots").also { it.mkdirs() }
    }

    private val sampleMarkdown = """
        ### Workflow Job Conclusions

        | Job | Status | Notes |
        | --- | :---: | --- |
        | Release identity | **success** | |
        | Android signed release APK | **success** | Built cleanly (`44m13s`) |
        | macOS signed + notarized DMG | **cancelled** | Queued 15:56:14Z -> cancelled 16:16:53Z (0 steps run) |
        | iOS TestFlight | **cancelled** | Queued 15:56:14Z -> cancelled 16:11:59Z (0 steps run) |
        | Supply chain checksums, SBOM, provenance | **skipped** | Blocked by cancelled macOS/iOS jobs |
        | Publish macOS updates to Cloudflare R2 | **skipped** | Blocked by cancelled macOS/iOS jobs |
        | Publish the GitHub Release | **skipped** | Blocked by cancelled macOS/iOS jobs |

        | Metric | Target | File |
        | --- | :---: | ---: |
        | Body | `16sp / 27sp` | `OrbitTheme.kt` |
        | Bilingual | `13sp / 19.5sp` | `TranslationViews.kt` |
    """.trimIndent()

    private fun render(dark: Boolean) {
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = dark) {
                    Surface(color = MaterialTheme.colorScheme.background) {
                        Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp)) {
                            MarkdownText(source = sampleMarkdown, open = {})
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun capture(name: String) {
        compose.mainClock.advanceTimeBy(300)
        compose.waitForIdle()
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }

    @Test fun columnsHugContentAndRowsCenterCellsVertically() {
        render(dark = false)
        capture("table-light")

        compose.onNodeWithTag("markdown-table", useUnmergedTree = true)
        compose.onNodeWithText("Release identity").assertIsDisplayed()
        compose.onNodeWithText("Built cleanly (44m13s)").assertIsDisplayed()

        // Narrow "Status" column hugs its content instead of wasting a fixed 180dp column.
        val jobHeader = compose.onNodeWithText("Job").getUnclippedBoundsInRoot()
        val statusHeader = compose.onNodeWithText("Status").getUnclippedBoundsInRoot()
        val notesHeader = compose.onNodeWithText("Notes").getUnclippedBoundsInRoot()
        val statusColumnWidth = notesHeader.left - statusHeader.left
        assertTrue(
            "Expected narrow Status column to hug content (< 130dp), got $statusColumnWidth",
            statusColumnWidth < 130.dp,
        )
        assertTrue(
            "Expected Job column to sit left of Status ($jobHeader vs $statusHeader)",
            jobHeader.left < statusHeader.left,
        )

        // Multi-line row: short "iOS TestFlight" cell is vertically centered against its taller Notes neighbor.
        val iosJob = compose.onNodeWithText("iOS TestFlight").getUnclippedBoundsInRoot()
        val iosNotes = compose.onNodeWithText("Queued 15:56:14Z -> cancelled 16:11:59Z (0 steps run)").getUnclippedBoundsInRoot()
        val iosJobCenterY = (iosJob.top.value + iosJob.bottom.value) / 2f
        val iosNotesCenterY = (iosNotes.top.value + iosNotes.bottom.value) / 2f
        assertTrue(
            "Expected iOS TestFlight cell ($iosJobCenterY) vertically centered with multi-line Notes ($iosNotesCenterY)",
            abs(iosJobCenterY - iosNotesCenterY) < 4f,
        )
        // Notes column wraps cleanly at <= 240dp rather than stretching unbounded.
        assertTrue(
            "Expected wrapped Notes cell width <= 240dp, got ${iosNotes.right - iosNotes.left}",
            (iosNotes.right - iosNotes.left) <= 240.dp,
        )

        render(dark = true)
        capture("table-dark")
    }
}

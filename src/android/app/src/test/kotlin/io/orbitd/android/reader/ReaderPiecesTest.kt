package io.orbitd.android.reader

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.ui.OrbitTheme
import java.io.File
import java.time.Instant
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The reader's new pieces on their own: reasoning still being written (A06-11) and the fade into the composer band (A06-12). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp")
class ReaderPiecesTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val reasoning = (1..40).joinToString("\n\n") { "Step $it of weighing the options." }

    /** docs/mocks/thinking-fold-live: a stretch still being written starts folded on one row that states its size; a tap opens it,
     * held to about 160 dp at its newest line (iOS 471b2afbb), and another folds it. */
    @Test fun reasoningStillBeingWrittenStartsFoldedAndOpensBoundedAtItsNewestLine() {
        compose.runOnUiThread { compose.activity.setContent { OrbitTheme { Column { LiveThinking("", reasoning) {} } } } }
        compose.waitForIdle()
        compose.onNodeWithText("Thinking… ${ThinkingSummary.size(reasoning.length)}", useUnmergedTree = true).assertIsDisplayed()
        compose.onAllNodesWithText("💭", useUnmergedTree = true).assertCountEquals(0)
        val fold = compose.onNodeWithTag("thinking-fold")
        fold.assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Collapsed"))
        compose.onNodeWithTag("thinking-live").assertDoesNotExist()
        fold.performClick()
        fold.assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Expanded"))
        val box = compose.onNodeWithTag("thinking-live").fetchSemanticsNode().boundsInRoot
        with(compose.density) { assertTrue("held to 160 dp, not ${box.height.toDp()}", box.height <= 160.dp.toPx() + 1) }
        compose.onNodeWithText("Step 40 of weighing the options.", substring = true, useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Step 1 of weighing the options.", substring = true, useUnmergedTree = true).assertIsNotDisplayed()
        fold.performClick()
        compose.onNodeWithTag("thinking-live").assertDoesNotExist()
        fold.assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Collapsed"))
        fold.performClick()
        compose.onNodeWithTag("thinking-live").assertExists()
    }

    /** iOS ThinkingView parity: chevron + monochrome brain icon + 13sp label with tabular digits, aligned with steps. */
    @Test @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun thinkingRowsMatchIosStyleBesideTurnHeadAndSteps() {
        val started = Instant.now().minusSeconds(19).toString()
        val readEvent = RunEvent("tool_use", 2, Wire.json.parseToJsonElement("""{"id":"t1","name":"Read","input":{"file_path":"a.kt"}}"""))
        val readResult = RunEvent("tool_result", 3, Wire.json.parseToJsonElement("""{"toolUseId":"t1","content":"ok"}"""))
        val stepsRow = TranscriptRow(readEvent, steps = listOf(TranscriptRow(readEvent, result = readResult)))
        compose.runOnUiThread { compose.activity.setContent { OrbitTheme(darkTheme = false) {
            Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)) {
                TurnHeadLine(TurnHead(started, null, closed = false), ticking = true)
                StepsRowView(stepsRow, FullEvents { it -> readEvent }, null, {}, highlighted = false)
                ThinkingFold("Thinking… 12s · 284 chars", expanded = false) {}
                ThinkingFold("Thought for 1m 47s · 3 blocks · 21k chars", expanded = false) {}
                LiveThinking("", "Weighing whether to align the chevron, brain glyph, and 13sp footnote scale with iOS ThinkingView.") {}
            }
        } } }
        compose.waitForIdle()
        compose.onNodeWithText("Thinking… 12s · 284 chars", useUnmergedTree = true).assertIsDisplayed()
        compose.onAllNodesWithText("💭", useUnmergedTree = true).assertCountEquals(0)
        // Open the last live row so both folded and expanded states appear in the shot.
        compose.onAllNodesWithTag("thinking-fold")[2].performClick()
        compose.waitForIdle()
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888).also { view.draw(Canvas(it)) }
        val file = File(System.getProperty("user.dir"), "build/evidence/thinking-ios-parity/thinking-rows.png").also { it.parentFile?.mkdirs() }
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        assertTrue(file.length() > 0)
    }

    /** iOS 9d3751ec2: the list's own pixels dissolve over its last 20 dp — fully at the edge, not at all above the fade. */
    @Test @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun theFadeDissolvesTheListsLastTwentyDpIntoWhatLiesUnderIt() {
        compose.runOnUiThread { compose.activity.setContent {
            Box(Modifier.size(200.dp).background(Color.White).testTag("page")) {
                Box(Modifier.fillMaxSize().fadesIntoComposerBand().background(Color.Black))
            }
        } }
        compose.waitForIdle()
        // The window as it draws (the project's shot tests draw the same way; PixelCopy is not available here).
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        val page = compose.onNodeWithTag("page").fetchSemanticsNode()
        val x = (page.positionInWindow.x + page.size.width / 2).toInt()
        val bottom = page.positionInWindow.y + page.size.height
        val fade = with(compose.density) { COMPOSER_BAND_FADE.toPx() }
        fun grey(y: Float) = ((bitmap.getPixel(x, y.toInt()) shr 16) and 0xFF) / 255f
        assertEquals("above the fade the list is whole", 0f, grey(bottom - fade - 4), 0.02f)
        assertTrue("half-way down the fade it is half gone: ${grey(bottom - fade / 2)}", grey(bottom - fade / 2) in 0.3f..0.7f)
        assertEquals("at its edge what lies under it shows", 1f, grey(bottom - 1), 0.08f)
    }
}

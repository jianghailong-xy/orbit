package io.orbitd.android.reader

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.text.LocalReaderResources
import io.orbitd.android.text.ReaderResources
import io.orbitd.android.ui.OrbitTheme
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream
import java.io.File
import kotlin.math.abs

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE) // sent images must decode to be drawn and measured
class SentImageGridTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val server = FakeReaderServer()

    private fun squarePng(): ByteArray {
        val bitmap = Bitmap.createBitmap(120, 120, Bitmap.Config.ARGB_8888)
        Canvas(bitmap).drawColor(Color.rgb(245, 246, 250))
        return ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    }

    private fun renderCount(count: Int) {
        val png = squarePng()
        server.respond = { ApiResponse(200, png) }
        val handle = runBlocking { server.signIn() }
        val resources = ReaderResources(server.auth, handle, sessionId = "s-grid-$count")
        // Attachment ids must be real object ids: the reader fetches nothing for any other `orbit-attachment:` id.
        val files = (1..count).map { SentFile("orbit-attachment:01a0cca7-8609-70ed-a0e2-d4b55b8%05d".format(count * 100 + it), "shot-$it.png", "image/png") }
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme {
                    CompositionLocalProvider(LocalReaderResources provides resources) {
                        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                            Column(Modifier.fillMaxWidth().padding(16.dp)) {
                                UserTurnColumn {
                                    UserTurnAttachments(files, open = {}, hasFollowingText = true)
                                    UserWordsBubble("Check these screenshots.", null, open = {})
                                }
                            }
                        }
                    }
                }
            }
        }
        compose.waitUntil(30_000) {
            compose.onAllNodes(hasTestTag("user-turn-image"), useUnmergedTree = true).fetchSemanticsNodes().size == count
        }
        shot("sent-images-$count")
    }

    /** Writes the screen to src/android/build/evidence/sent-image-grid-android for a look at the layout. */
    private fun shot(name: String) {
        compose.waitForIdle()
        val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .first { File(it, "src/android/settings.gradle.kts").isFile }
        val output = File(root, "src/android/build/evidence/sent-image-grid-android").also { it.mkdirs() }
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }

    @Test fun columnRulesAndPhoneFitMatchIOS() {
        assertEquals(1, SentImageGrid.columns(1))
        assertEquals(2, SentImageGrid.columns(2))
        assertEquals(3, SentImageGrid.columns(3))
        assertEquals(2, SentImageGrid.columns(4))
        assertEquals(3, SentImageGrid.columns(5))
        assertEquals(3, SentImageGrid.columns(6))

        // Narrowest Android phone column: 360 dp - 32 dp horizontal padding - 60 dp trailing gutter = 268 dp.
        for (count in 2..9) {
            assertTrue(
                "Row width ${SentImageGrid.rowWidthDp(count)}dp for $count images exceeds 268dp",
                SentImageGrid.rowWidthDp(count) <= 268,
            )
        }
        assertTrue(SentImageGrid.tileSideDp(4) > SentImageGrid.tileSideDp(3))
    }

    @Test fun fourImagesFormBalancedTwoByTwoGridAboveBubble() {
        renderCount(4)
        val rects = compose.onAllNodes(hasTestTag("user-turn-image"), useUnmergedTree = true)
            .fetchSemanticsNodes().map { it.boundsInRoot }
        assertEquals(4, rects.size)
        // Row 1: tiles 0 & 1 share the same top; Row 2: tiles 2 & 3 share a lower top.
        assertTrue(abs(rects[0].top - rects[1].top) < 2f)
        assertTrue(abs(rects[2].top - rects[3].top) < 2f)
        assertTrue(rects[2].top > rects[0].bottom)
        // Columns align vertically across both rows.
        assertTrue(abs(rects[0].left - rects[2].left) < 2f)
        assertTrue(abs(rects[1].right - rects[3].right) < 2f)

        val bubble = compose.onAllNodes(hasTestTag("user-bubble"), useUnmergedTree = true)
            .fetchSemanticsNodes().single().boundsInRoot
        val gridRowGap = rects[2].top - rects[0].bottom
        val bubbleGap = bubble.top - rects[3].bottom
        assertTrue("Bubble gap ($bubbleGap) should exceed grid row gap ($gridRowGap)", bubbleGap > gridRowGap)
    }

    @Test fun fiveImagesRightAlignPartialSecondRow() {
        renderCount(5)
        val rects = compose.onAllNodes(hasTestTag("user-turn-image"), useUnmergedTree = true)
            .fetchSemanticsNodes().map { it.boundsInRoot }
        assertEquals(5, rects.size)
        // Row 1 has 3 tiles; Row 2 has 2 tiles aligned with the trailing edge (cols 2 & 3).
        assertTrue(abs(rects[0].top - rects[1].top) < 2f)
        assertTrue(abs(rects[1].top - rects[2].top) < 2f)
        assertTrue(abs(rects[3].top - rects[4].top) < 2f)
        assertTrue(rects[3].top > rects[0].bottom)
        assertTrue("Row 2 should right-align with Row 1", abs(rects[4].right - rects[2].right) < 2f)
        assertTrue("Row 2 first tile should sit under column 2, not column 1", rects[3].left > rects[0].right)
    }
}

package io.orbitd.android.reader

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.media.ExifInterface
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.text.LocalReaderResources
import io.orbitd.android.text.ReaderResources
import io.orbitd.android.text.TranscriptImage
import io.orbitd.android.text.decodeTranscriptBitmap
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
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * A transcript image whose size the events state holds, while its bytes load, the very box it is drawn in once they have:
 * the placeholder measured before the bytes arrive, the picture after, for wide, tall, small and huge images.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE) // the picture must decode to be drawn and measured
class ReservedImageSizeTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val server = FakeReaderServer()
    private val id = "01a0cca7-8609-70ed-a0e2-d4b55b800011"
    private val density get() = compose.activity.resources.displayMetrics.density

    private fun png(width: Int, height: Int): ByteArray {
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        Canvas(bitmap).drawColor(Color.rgb(245, 246, 250))
        return ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
            .also { bitmap.recycle() }
    }

    private fun bounds(tag: String): Rect =
        compose.onAllNodes(hasTestTag(tag), useUnmergedTree = true).fetchSemanticsNodes().single().boundsInRoot

    /** Draws one image of [width] × [height] px whose size the events state as [stated], holds its bytes until the
     * placeholder is measured, then lets them through; returns the placeholder's and the loaded picture's bounds. */
    private fun placeholderThenLoaded(width: Int, height: Int, inBubble: Boolean, stated: IntSize? = IntSize(width, height)): Pair<Rect, Rect> {
        val bytes = png(width, height)
        val release = CountDownLatch(1)
        server.respond = { release.await(30, TimeUnit.SECONDS); ApiResponse(200, bytes) }
        val handle = runBlocking { server.signIn() }
        val source = "orbit-attachment:$id"
        val resources = ReaderResources(server.auth, handle, sessionId = "s-reserve",
            imageSize = { if (it == source) stated else null })
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme {
                    CompositionLocalProvider(LocalReaderResources provides resources) {
                        Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                            Column(Modifier.fillMaxWidth().padding(16.dp)) {
                                Box(Modifier.testTag("frame")) {
                                    if (inBubble) UserTurnAttachments(listOf(SentFile(source, "shot.png", "image/png")), open = {}, hasFollowingText = false)
                                    else TranscriptImage(source, "shot")
                                }
                            }
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
        val placeholder = bounds("frame")
        assertEquals(if (stated != null) 1 else 0,
            compose.onAllNodes(hasTestTag("transcript-image-placeholder"), useUnmergedTree = true).fetchSemanticsNodes().size)
        release.countDown()
        compose.waitUntil(30_000) {
            compose.onAllNodes(hasContentDescription(if (inBubble) "shot.png" else "shot"), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
        }
        compose.waitForIdle()
        return placeholder to bounds("frame")
    }

    private fun assertReserved(width: Int, height: Int, inBubble: Boolean, expectedDp: Pair<Float, Float>) {
        val (placeholder, loaded) = placeholderThenLoaded(width, height, inBubble)
        assertEquals("placeholder for $width × $height", loaded, placeholder)
        assertEquals(expectedDp.first * density, loaded.width, 1f)
        assertEquals(expectedDp.second * density, loaded.height, 1f)
    }

    @Test fun aWideReplyImageReservesItsBox() = assertReserved(1200, 400, inBubble = false, expectedDp = 300f to 100f)

    @Test fun aTallReplyImageReservesItsBox() = assertReserved(400, 1600, inBubble = false, expectedDp = 115f to 460f)

    @Test fun aSmallReplyImageReservesItsOwnSizeUngrown() = assertReserved(120, 80, inBubble = false, expectedDp = 120f to 80f)

    // Decoded at a quarter (inSampleSize 4) for display; the box is fitted from the stated size both before and after.
    @Test fun aHugeReplyImageReservesItsBox() = assertReserved(3000, 2001, inBubble = false, expectedDp = 300f to 200.1f)

    @Test fun aSmallSentImageReservesTheBoxItGrowsTo() = assertReserved(120, 80, inBubble = true, expectedDp = 300f to 200f)

    @Test fun aTallSentImageReservesItsBox() = assertReserved(400, 1600, inBubble = true, expectedDp = 90f to 360f)

    @Test fun anImageOfUnknownSizeKeepsTodaysPlaceholder() {
        val (placeholder, loaded) = placeholderThenLoaded(1200, 400, inBubble = false, stated = null)
        assertEquals(200f * density, placeholder.width, 1f)
        assertEquals(140f * density, placeholder.height, 1f)
        assertEquals(300f * density, loaded.width, 1f)
        assertEquals(100f * density, loaded.height, 1f)
    }

    @Test fun theTranscriptDecodeTurnsAPictureUprightAsTheServerMeasuresIt() {
        val jpeg = File.createTempFile("turned", ".jpg")
        try {
            val bitmap = Bitmap.createBitmap(160, 90, Bitmap.Config.ARGB_8888)
            jpeg.outputStream().use { bitmap.compress(Bitmap.CompressFormat.JPEG, 90, it) }
            bitmap.recycle()
            ExifInterface(jpeg.path).apply { setAttribute(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_ROTATE_90.toString()); saveAttributes() }
            val decoded = decodeTranscriptBitmap(jpeg.readBytes())
            assertEquals(90 to 160, decoded.width to decoded.height)
            assertTrue(decodeTranscriptBitmap(png(160, 90)).let { it.width == 160 && it.height == 90 })
        } finally { jpeg.delete() }
    }
}

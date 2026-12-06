package io.orbitd.android.attachments

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.ui.OrbitTheme
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog
import java.io.ByteArrayOutputStream
import java.io.File

/**
 * Full-screen iOS-parity image viewer (`ImageViewer.swift`): black backdrop with no top chrome or
 * close button, swipe paging with `i / N` counter pill, single-tap and pull-down dismiss, double-tap
 * zoom, long-image top-aligned scrolling, and long-press dark bottom action menu.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ImageViewerTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private fun mockScreen(width: Int, height: Int, accent: Int, longPage: Boolean = false): ByteArray {
        val bmp = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        canvas.drawColor(Color.rgb(252, 252, 254))
        val bar = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(240, 241, 245) }
        val text = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(44, 46, 52) }
        val muted = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(185, 190, 200) }
        val bubble = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(224, 233, 255) }
        val accentPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = accent }

        // Top app bar
        canvas.drawRect(0f, 0f, width.toFloat(), 88f, bar)
        canvas.drawRoundRect(28f, 34f, width * 0.45f, 56f, 10f, 10f, text)
        canvas.drawCircle(width - 44f, 45f, 14f, accentPaint)

        // Hero card
        canvas.drawRoundRect(28f, 116f, width - 28f, 256f, 20f, 20f, accentPaint)
        canvas.drawRoundRect(56f, 148f, width * 0.62f, 174f, 10f, 10f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE })
        canvas.drawRoundRect(56f, 192f, width * 0.82f, 210f, 8f, 8f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.argb(180, 255, 255, 255) })

        // Chat bubbles & content blocks
        var y = 288f
        val limit = if (longPage) height - 60f else height - 120f
        var row = 0
        while (y + 72f < limit) {
            if (row % 2 == 0) {
                canvas.drawRoundRect(width * 0.28f, y, width - 28f, y + 64f, 18f, 18f, bubble)
                canvas.drawRoundRect(width * 0.34f, y + 22f, width - 56f, y + 40f, 8f, 8f, text)
            } else {
                canvas.drawRoundRect(28f, y, width * 0.78f, y + 20f, 8f, 8f, muted)
                canvas.drawRoundRect(28f, y + 32f, width * 0.62f, y + 50f, 8f, 8f, muted)
            }
            y += 92f
            row++
        }

        // Composer bar at foot
        if (!longPage) {
            canvas.drawRoundRect(24f, height - 92f, width - 24f, height - 24f, 30f, 30f, bar)
            canvas.drawCircle(width - 58f, height - 58f, 20f, accentPaint)
        }
        return ByteArrayOutputStream().also { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    }

    private fun show(pages: List<ImageViewerPage>, startIndex: Int = 0): MutableState<Boolean> {
        val open = mutableStateOf(true)
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme {
                    Box(Modifier.fillMaxSize()) {
                        Text("Underlying screen")
                        if (open.value) {
                            ImageViewer(pages = pages, startIndex = startIndex, close = { open.value = false })
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
        return open
    }

    @Test fun singleImageHasNoChromeOrCounterAndSingleTapDismisses() {
        val bytes = mockScreen(600, 900, Color.rgb(34, 114, 210))
        val open = show(listOf(ImageViewerPage("p1", "photo.png", "image/png") { bytes }))
        compose.waitUntil(5_000) { compose.onAllNodesWithContentDescription("photo.png").fetchSemanticsNodes().isNotEmpty() }

        compose.onNodeWithTag("image-viewer").assertIsDisplayed()
        compose.onNodeWithTag("image-viewer:counter").assertDoesNotExist()
        compose.onNodeWithText("Close attachment").assertDoesNotExist()
        compose.onNodeWithText("Close image").assertDoesNotExist()
        compose.onNodeWithText("Save image").assertDoesNotExist()
        compose.onNodeWithText("Download").assertDoesNotExist()

        // Real touch tap dismisses after double-tap timeout (300ms).
        compose.onNodeWithTag("image-viewer").performTouchInput { click() }
        compose.mainClock.advanceTimeBy(450)
        compose.waitForIdle()
        assertFalse("single tap closes the viewer", open.value)
        compose.onNodeWithTag("image-viewer").assertDoesNotExist()
    }

    @Test fun multiImagePagesBySwipeAndShowsCounter() {
        val pages = listOf(
            ImageViewerPage("p1", "first.png", "image/png") { mockScreen(600, 800, Color.rgb(40, 120, 220)) },
            ImageViewerPage("p2", "second.png", "image/png") { mockScreen(800, 600, Color.rgb(46, 160, 90)) },
            ImageViewerPage("p3", "third.png", "image/png") { mockScreen(600, 600, Color.rgb(210, 95, 50)) },
        )
        show(pages, startIndex = 0)
        compose.waitUntil(5_000) { compose.onAllNodesWithContentDescription("first.png").fetchSemanticsNodes().isNotEmpty() }

        compose.onNodeWithText("1 / 3").assertIsDisplayed()
        compose.onNodeWithText("Next image").assertDoesNotExist()
        compose.onNodeWithText("Previous image").assertDoesNotExist()
        shot("02-gallery-1-of-3")

        compose.onNodeWithTag("image-viewer").performTouchInput { swipeLeft() }
        compose.waitUntil(5_000) { compose.onAllNodesWithText("2 / 3").fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(5_000) { compose.onAllNodesWithContentDescription("second.png").fetchSemanticsNodes().isNotEmpty() }

        compose.onNodeWithTag("image-viewer").performTouchInput { swipeLeft() }
        compose.waitUntil(5_000) { compose.onAllNodesWithText("3 / 3").fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(5_000) { compose.onAllNodesWithContentDescription("third.png").fetchSemanticsNodes().isNotEmpty() }

        compose.onNodeWithTag("image-viewer").performTouchInput { swipeRight() }
        compose.waitUntil(5_000) { compose.onAllNodesWithText("2 / 3").fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun longPressOpensDarkActionMenuWithoutDismissingViewer() {
        val bytes = mockScreen(600, 960, Color.rgb(34, 114, 210))
        val open = show(listOf(ImageViewerPage("p1", "photo.png", "image/png") { bytes }))
        compose.waitUntil(5_000) { compose.onAllNodesWithContentDescription("photo.png").fetchSemanticsNodes().isNotEmpty() }
        shot("01-single-preview")

        compose.onNodeWithTag("image-viewer").performTouchInput { longClick() }
        compose.mainClock.advanceTimeBy(450)
        compose.waitForIdle()

        assertTrue("lifting finger after long press must not close viewer", open.value)
        compose.onNodeWithTag("image-viewer:menu").assertIsDisplayed()
        compose.onNodeWithText("Save to Photos").assertIsDisplayed()
        compose.onNodeWithText("Copy").assertIsDisplayed()
        compose.onNodeWithText("Share…").assertIsDisplayed()
        compose.onNodeWithText("Cancel").assertIsDisplayed()
        shot("03-longpress-menu")

        compose.onNodeWithText("Cancel").performClick()
        compose.waitForIdle()
        assertTrue("Cancel closes only the menu", open.value)
        compose.onNodeWithTag("image-viewer:menu").assertDoesNotExist()
        compose.onNodeWithTag("image-viewer").assertIsDisplayed()
    }

    @Test fun dragDownAtFitScaleDismissesViewer() {
        val bytes = mockScreen(600, 800, Color.rgb(50, 90, 160))
        val open = show(listOf(ImageViewerPage("p1", "photo.png", "image/png") { bytes }))
        compose.waitUntil(5_000) { compose.onAllNodesWithContentDescription("photo.png").fetchSemanticsNodes().isNotEmpty() }

        compose.onNodeWithTag("image-viewer").performTouchInput {
            swipe(start = center, end = Offset(center.x, bottom - 20f), durationMillis = 250)
        }
        compose.waitForIdle()
        assertFalse("dragging down past threshold closes viewer", open.value)
    }

    @Test fun doubleTapZoomsWithoutDismissing() {
        val bytes = mockScreen(600, 800, Color.rgb(80, 130, 190))
        val open = show(listOf(ImageViewerPage("p1", "photo.png", "image/png") { bytes }))
        compose.waitUntil(5_000) { compose.onAllNodesWithContentDescription("photo.png").fetchSemanticsNodes().isNotEmpty() }

        compose.onNodeWithTag("image-viewer").performTouchInput { doubleClick() }
        compose.mainClock.advanceTimeBy(450)
        compose.waitForIdle()
        assertTrue("double-tap zooms rather than closing", open.value)
        compose.onNodeWithTag("image-viewer").assertIsDisplayed()
    }

    @Test fun longScreenshotFillsWidthAndScrollsInsteadOfDismissing() {
        val bytes = mockScreen(540, 2400, Color.rgb(46, 134, 90), longPage = true)
        val open = show(listOf(ImageViewerPage("long", "long-page.png", "image/png") { bytes }))
        compose.waitUntil(5_000) { compose.onAllNodesWithContentDescription("long-page.png").fetchSemanticsNodes().isNotEmpty() }
        shot("04-long-screenshot")

        // Swiping up scrolls down the long image without dismissing.
        compose.onNodeWithTag("image-viewer").performTouchInput { swipeUp() }
        compose.waitForIdle()
        assertTrue("scrolling a long image keeps viewer open", open.value)
    }

    @Test fun expiredImageShowsExpiredCopy() {
        show(listOf(ImageViewerPage("gone", "old.png", "image/png") {
            throw ApiError.parse(410, """{"expiredAt":"2026-09-14T12:00:00.000Z"}""".encodeToByteArray())
        }))
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("attachment-expired").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("attachment-expired").assertIsDisplayed()
    }

    @Test fun attachmentActionsRoutesImageMimeToFullScreenViewer() {
        val bytes = mockScreen(500, 700, Color.rgb(60, 120, 200))
        val open = mutableStateOf(true)
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme {
                    if (open.value) {
                        AttachmentActions("photo.png", "image/png", { bytes }) { open.value = false }
                    }
                }
            }
        }
        compose.waitUntil(5_000) { compose.onAllNodesWithContentDescription("photo.png").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("image-viewer").assertIsDisplayed()
        compose.onNodeWithText("Close attachment").assertDoesNotExist()
        compose.onNodeWithText("Save image").assertDoesNotExist()
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .first { File(it, "src/android/settings.gradle.kts").isFile }
        val output = File(root, "src/android/build/evidence/image-viewer-android").also { it.mkdirs() }
        val decor = ShadowDialog.getLatestDialog()?.window?.decorView ?: compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(decor.width, decor.height, Bitmap.Config.ARGB_8888)
        decor.draw(Canvas(bitmap))
        File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }
}

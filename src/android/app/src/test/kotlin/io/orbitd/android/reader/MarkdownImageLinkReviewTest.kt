package io.orbitd.android.reader

import android.graphics.Bitmap
import androidx.activity.compose.setContent
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.text.LocalReaderResources
import io.orbitd.android.text.MarkdownText
import io.orbitd.android.text.ReaderResources
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp-xhdpi")
class MarkdownImageLinkReviewTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val source = "orbit-attachment:01a0cca7-8609-70ed-a0e2-d4b55b832b60"
    private fun exercise(destination: String?) {
        val opened = mutableListOf<String>()
        val image = "![preview]($source)"
        compose.runOnUiThread { compose.activity.setContent { MaterialTheme {
            MarkdownText(if (destination == null) image else "[$image]($destination)", open = opened::add)
        } } }
        if (destination != null) {
            compose.onNodeWithText("Open link").assertIsDisplayed().performClick()
            assertEquals(listOf(destination), opened)
        } else compose.onNodeWithText("Open link").assertDoesNotExist()
        compose.onNodeWithText("Open image").assertDoesNotExist()
        compose.onNodeWithText("preview").assertDoesNotExist()
    }
    @Test fun linkedImageOpensItsOrbitDestination() = exercise("orbit-task:01a0cca7-8609-70ed-a0e2-d4b55b832b61")
    @Test fun linkedImageOpensItsHttpsDestination() = exercise("https://example.test/related")
    @Test fun unlinkedImageHasNoOpenLinkOrOpenImage() = exercise(null)

    @Test @GraphicsMode(GraphicsMode.Mode.NATIVE)
    fun proseImageMatchesIosFramingAndOpensViewerOnTap() {
        val png = ByteArrayOutputStream().also { out ->
            Bitmap.createBitmap(540, 1170, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, out)
        }.toByteArray()
        val server = FakeReaderServer().apply { respond = { ApiResponse(200, png) } }
        val handle = runBlocking { server.signIn() }
        val resources = ReaderResources(server.auth, handle, sessionId = "s1")
        compose.runOnUiThread { compose.activity.setContent { MaterialTheme {
            CompositionLocalProvider(LocalReaderResources provides resources) {
                MarkdownText("![Watch preview]($source)", open = {})
            }
        } } }
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("Watch preview").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Open image").assertDoesNotExist()
        compose.onNodeWithText("Watch preview").assertDoesNotExist()
        val bounds = compose.onNodeWithContentDescription("Watch preview").getUnclippedBoundsInRoot()
        assertEquals("left-aligned like iOS MarkdownImageView", 0f, bounds.left.value, 1f)
        assertEquals("fitted height capped at 460dp", 460f, (bounds.bottom - bounds.top).value, 2f)
        assertEquals("aspect-fitted width", 540f / 1170f * 460f, (bounds.right - bounds.left).value, 2f)
        compose.onNodeWithContentDescription("Watch preview").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("image-viewer").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("image-viewer").assertIsDisplayed()
    }
}

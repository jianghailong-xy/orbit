package io.orbitd.android.composer

import android.graphics.Bitmap
import androidx.compose.ui.test.*
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.net.ApiResponse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.ByteArrayOutputStream

/**
 * Verifies the composer input card uses its full height budget so multi-line drafts (with or without staged attachments and
 * banners) display all lines instead of clipping the second line when the soft keyboard shrinks the viewport.
 */
@Config(qualifiers = "w411dp-h460dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ComposerMultilineInputTest : ComposerShellTest() {
    private fun stageImage(sessionId: String, target: DraftTarget? = null) {
        ComposerShell.answers["POST attachments"] = { ApiResponse(200, """{"id":"att-photo"}""".encodeToByteArray()) }
        val handle = (app().session.state.value as AuthState.SignedIn).handle
        val model = app().composer(handle, sessionId, target)
        val png = ByteArrayOutputStream().also { out ->
            Bitmap.createBitmap(120, 120, Bitmap.Config.ARGB_8888).apply { eraseColor(0xFF4F7DF3.toInt()) }
                .compress(Bitmap.CompressFormat.PNG, 100, out)
        }.toByteArray()
        compose.runOnIdle {
            model.importAttachment(StagedAttachment("p1", "screenshot.png", "image/png"),
                { StagedAttachment("p1", "screenshot.png", "image/png", png.size) to png }, {})
        }
        await { has(hasTestTag("composer-attachment:p1")) }
    }

    private fun assertMultilineInputVisible(twoLineText: String) {
        compose.onNodeWithTag("composer-input").performTextReplacement("first line")
        compose.waitForIdle()
        val oneLine = compose.onNodeWithTag("composer-input").fetchSemanticsNode()
        val oneLineHeight = oneLine.boundsInRoot.height
        assertTrue("Expected positive 1-line height, got $oneLineHeight", oneLineHeight > 0f)

        compose.onNodeWithTag("composer-input").performTextReplacement(twoLineText)
        compose.waitForIdle()
        val twoLines = compose.onNodeWithTag("composer-input").fetchSemanticsNode()
        val visibleHeight = twoLines.boundsInRoot.height
        val measuredHeight = twoLines.size.height.toFloat()
        assertTrue(
            "Expected 2-line input visible height ($visibleHeight) to match measured height ($measuredHeight) without clipping",
            visibleHeight >= measuredHeight - 1f,
        )
        assertTrue(
            "Expected 2-line input visible height ($visibleHeight) to grow past 1-line height ($oneLineHeight)",
            visibleHeight >= oneLineHeight * 1.6f,
        )
        val send = compose.onNodeWithTag("composer-send").fetchSemanticsNode().boundsInRoot
        assertTrue(
            "Expected input bottom (${twoLines.boundsInRoot.bottom}) to sit above toolbar send (${send.top})",
            twoLines.boundsInRoot.bottom <= send.top + 1f,
        )
        compose.onNodeWithTag("composer-send").assertIsDisplayed()
    }

    @Test fun draftWithAttachmentShowsSecondLineWhenKeyboardShrinksViewport() {
        signIn(); openDraft()
        val target = DraftTarget(ComposerShell.WORKSPACE, null)
        stageImage(target.key, target)
        assertMultilineInputVisible("first line\nsecond line")
    }

    @Test fun draftWithAttachmentShowsSoftWrappedSecondLine() {
        signIn(); openDraft()
        val target = DraftTarget(ComposerShell.WORKSPACE, null)
        stageImage(target.key, target)
        assertMultilineInputVisible("The sandbox page does not match iOS, remove by month and support daily and weekly views")
    }

    @Test fun sessionWithAttachmentShowsSecondLineWhenKeyboardShrinksViewport() {
        signIn(); openSession()
        stageImage(ComposerShell.SESSION)
        assertMultilineInputVisible("first line\nsecond line")
    }

    @Test fun draftWithErrorBannerStillShowsSecondLine() {
        ComposerShell.answers["POST sessions"] = { ApiResponse(400, """{"message":"Workspace busy"}""".encodeToByteArray()) }
        signIn(); openDraft()
        compose.onNodeWithTag("composer-input").performTextReplacement("trigger")
        compose.onNodeWithTag("composer-send").performClick()
        awaitText("Workspace busy")
        assertMultilineInputVisible("first line\nsecond line")
    }

    @Config(qualifiers = "w411dp-h320dp")
    @Test fun shortViewportWithAttachmentAndLongDraftKeepsInputSelfScrollingAndSendVisible() {
        signIn(); openDraft()
        val target = DraftTarget(ComposerShell.WORKSPACE, null)
        stageImage(target.key, target)
        compose.onNodeWithTag("composer-input").performTextReplacement((1..10).joinToString("\n") { "line $it" })
        compose.waitForIdle()
        val input = compose.onNodeWithTag("composer-input").fetchSemanticsNode()
        assertTrue(
            "Expected bounded input to scroll internally instead of being clipped by an outer scroll container " +
                "(visible=${input.boundsInRoot.height}, measured=${input.size.height})",
            input.boundsInRoot.height >= input.size.height - 1f,
        )
        compose.onNodeWithTag("composer-send").assertIsDisplayed()
    }
}

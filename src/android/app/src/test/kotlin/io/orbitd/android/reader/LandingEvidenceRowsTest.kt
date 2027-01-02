package io.orbitd.android.reader

import android.graphics.Bitmap
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.requiredWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.landing.LandingEvidenceCheck
import io.orbitd.android.core.landing.LandingEvidenceMark
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.net.NetworkException
import io.orbitd.android.ui.OrbitTheme
import java.io.ByteArrayOutputStream
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.awaitCancellation
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The landing card's screenshots (board docs/mocks/landing-card-screenshots): a row per check and one viewer over all of them. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h1400dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class LandingEvidenceRowsTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val long = "The Save button is cut off at the right edge on a 393 pt wide screen. The board gives the footer 16 pt on both sides; " +
        "the page draws 16 pt on the left and 0 on the right, so the last letters of the label fall under the edge. It happens in light and dark."
    private val short = "The rows line up."
    private val failed = LandingEvidenceCheck("bad", "Settings page", listOf("a1", "a2", "a3"), long, LandingEvidenceMark.FAILED)
    private val passed = LandingEvidenceCheck("ok", "Projects list", listOf("b1", "b2"), short, LandingEvidenceMark.PASSED)

    private fun picture(name: String, width: Int = 40, height: Int = 30): LandingEvidencePicture {
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val png = ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        return LandingEvidencePicture(bitmap.asImageBitmap(), name, "image/png", png)
    }

    private fun show(vararg checks: LandingEvidenceCheck, width: Int = 361, load: (suspend (String) -> LandingEvidencePicture?)? = { picture("$it.png") }) {
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    Column(Modifier.requiredWidth(width.dp).verticalScroll(rememberScrollState())) { LandingEvidenceRows(checks.toList(), load, "ev") }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun waitFor(matcher: SemanticsMatcher) =
        compose.waitUntil(10_000) { compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty() }
    private fun head(id: String) = compose.onNodeWithTag("ev:$id:head")
    private fun swipeLeft() = compose.onNodeWithTag("image-viewer").performTouchInput { swipeLeft(startX = right * 0.9f, endX = right * 0.1f) }
    private fun swipeRight() = compose.onNodeWithTag("image-viewer").performTouchInput { swipeRight(startX = right * 0.1f, endX = right * 0.9f) }
    private fun assertViewing(position: String, name: String, text: String) {
        waitFor(hasText(position))
        compose.onNodeWithTag("image-viewer:caption:name").assertTextEquals(name)
        compose.onNodeWithTag("image-viewer:caption:text").assertTextEquals(text)
    }

    @Test fun aRowNamesItsCheckAndCountsEveryScreenshot() {
        val five = passed.copy(fileIds = listOf("c1", "c2", "c3", "c4", "c5"))
        show(failed, five)
        head("bad").assertContentDescriptionEquals("Failed, Settings page, 3 screenshots")
        head("ok").assertContentDescriptionEquals("Passed, Projects list, 5 screenshots")
        // Three places at most; the third says how many are not shown.
        compose.onNodeWithTag("ev:ok:picture:2").assertTextEquals("+2").assertContentDescriptionEquals("Projects list: screenshot 3 of 5")
        compose.onNodeWithTag("ev:ok:picture:3").assertDoesNotExist()
        compose.onNodeWithText("+", substring = true, useUnmergedTree = true).assertTextEquals("+2")
        // The failed check, given first, is drawn first.
        assertTrue(head("bad").getUnclippedBoundsInRoot().top < head("ok").getUnclippedBoundsInRoot().top)
        // No stored file name on the card.
        compose.onNodeWithText("c1.png", useUnmergedTree = true).assertDoesNotExist()
    }

    @Test fun placesKeepTheirSizeWhileThePicturesLoad() {
        val gate = CompletableDeferred<Unit>()
        show(failed) { gate.await(); picture(it, 30, 60) }
        val loading = compose.onNodeWithTag("ev:bad:picture:0")
        loading.assertHeightIsEqualTo(112.dp)
        assertEquals("loading image", loading.fetchSemanticsNode().config[SemanticsProperties.StateDescription])
        head("bad").assertContentDescriptionEquals("Failed, Settings page, 3 screenshots")
        val before = compose.onNodeWithTag("ev:bad").getUnclippedBoundsInRoot()
        gate.complete(Unit)
        compose.waitUntil(10_000) { SemanticsProperties.StateDescription !in loading.fetchSemanticsNode().config }
        assertEquals(before, compose.onNodeWithTag("ev:bad").getUnclippedBoundsInRoot())
    }

    @Test fun oneSlowPictureHoldsUpNoOther() {
        val one = passed.copy(stepId = "one", fileIds = listOf("slow"))
        val five = passed.copy(stepId = "five", fileIds = listOf("c1", "c2", "c3", "c4", "c5"))
        val asked = mutableListOf<String>()
        show(one, failed, five) { asked += it; if (it == "slow") awaitCancellation() else picture("$it.png") }
        val loading = SemanticsMatcher.keyIsDefined(SemanticsProperties.StateDescription)
        compose.waitUntil(10_000) { compose.onAllNodes(loading).fetchSemanticsNodes().size == 1 }
        compose.onNode(loading).assert(hasTestTag("ev:one:picture:0")).assertHeightIsEqualTo(160.dp)
        // Every file was asked for once, those behind "+2" as well.
        compose.waitUntil(10_000) { asked.size == 9 }
        assertEquals(listOf("slow") + failed.fileIds + five.fileIds, asked.sorted().sortedBy { it != "slow" })
    }

    @Test fun picturesThatLoadTogetherFailRetryAndEndOnTheirOwn() {
        val asked = mutableListOf<String>()
        var offline = true
        var ended = false
        show(failed.copy(fileIds = listOf("slow", "gone", "a2")), passed) {
            asked += it
            when {
                it == "slow" -> try { awaitCancellation() } finally { ended = true }
                it == "gone" -> throw ApiError.parse(404, "{}".encodeToByteArray())
                it == "a2" && offline -> throw NetworkException()
                else -> picture("$it.png")
            }
        }
        val loading = SemanticsMatcher.keyIsDefined(SemanticsProperties.StateDescription)
        waitFor(hasText("Retry"))
        compose.waitUntil(10_000) { compose.onAllNodes(loading).fetchSemanticsNodes().size == 1 }
        head("bad").assertContentDescriptionEquals("Failed, Settings page, 2 screenshots")
        offline = false
        asked.clear()
        compose.onNodeWithText("Retry").performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Retry").fetchSemanticsNodes().isEmpty() }
        compose.onNode(loading).assert(hasTestTag("ev:bad:picture:0"))
        assertEquals(listOf("a2"), asked)
        // Leaving the card ends the load that is still running.
        assertFalse(ended)
        compose.runOnUiThread { compose.activity.setContent { } }
        compose.waitForIdle()
        assertTrue(ended)
    }

    @Test fun heightsFollowTheRowsWidthAndWhetherThePictureIsAlone() {
        val one = passed.copy(fileIds = listOf("only"))
        show(one)
        compose.onNodeWithTag("ev:ok:picture:0").assertHeightIsEqualTo(160.dp)
        show(one, width = 500)
        compose.onNodeWithTag("ev:ok:picture:0").assertHeightIsEqualTo(220.dp)
        show(passed, width = 500)
        compose.onNodeWithTag("ev:ok:picture:0").assertHeightIsEqualTo(148.dp)
    }

    @Test fun aFailedDownloadKeepsItsPlaceAndRetryReadsIt() {
        var offline = true
        show(failed) { if (it == "a2" && offline) throw NetworkException() else picture("$it.png") }
        waitFor(hasText("Retry"))
        val place = compose.onNodeWithTag("ev:bad:picture:1")
        place.assertTextEquals("Couldn't load the picture.", "Retry")
            .assertContentDescriptionEquals("Retry opening Settings page: screenshot 2 of 3").assertHeightIsEqualTo(112.dp)
        head("bad").assertContentDescriptionEquals("Failed, Settings page, 3 screenshots")
        offline = false
        place.performClick()
        waitFor(hasTestTag("ev:bad:picture:1") and hasContentDescriptionExactly("Settings page: screenshot 2 of 3"))
        compose.onNodeWithText("Retry").assertDoesNotExist()
        // Retry reads the picture again; it does not open the viewer.
        compose.onNodeWithTag("image-viewer").assertDoesNotExist()
    }

    @Test fun aFailedDownloadCanBeRetriedInTheViewerToo() {
        var offline = true
        show(failed) { if (it == "a2" && offline) throw NetworkException() else picture("$it.png") }
        waitFor(hasText("Retry"))
        compose.onNodeWithTag("ev:bad:picture:0").performClick()
        assertViewing("1 / 3", "Settings page", long)
        swipeLeft()
        assertViewing("2 / 3", "Settings page", long)
        waitFor(hasTestTag("image-viewer:retry"))
        compose.onNodeWithTag("image-viewer:retry").assertContentDescriptionEquals("Retry opening Settings page: screenshot 2 of 3")
        offline = false
        compose.onNodeWithTag("image-viewer:retry").performClick()
        waitFor(hasContentDescriptionExactly("Settings page: screenshot 2 of 3") and hasTestTag("image-viewer:image"))
        // The row has it as well.
        compose.onNodeWithTag("ev:bad:picture:1").assertContentDescriptionEquals("Settings page: screenshot 2 of 3")
    }

    @Test fun aFileThatIsNoPictureOrWasNeverStoredIsNeitherDrawnNorCounted() {
        val notes = passed.copy(stepId = "notes", fileIds = listOf("note", "gone"))
        show(failed.copy(fileIds = listOf("note", "a1", "gone", "a2")), notes) {
            when (it) {
                "note" -> null
                "gone" -> throw ApiError.parse(404, "{}".encodeToByteArray())
                else -> picture("$it.png")
            }
        }
        waitFor(hasContentDescriptionExactly("Failed, Settings page, 2 screenshots"))
        compose.onNodeWithTag("ev:bad:picture:2").assertDoesNotExist()
        // None left: no row.
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("ev:notes").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithTag("ev:bad:picture:1").performClick()
        assertViewing("2 / 2", "Settings page", long)

        show(notes) { null }
        compose.onNodeWithTag("ev").assertDoesNotExist()
        show(failed, load = null)
        compose.onNodeWithTag("ev").assertDoesNotExist()
    }

    @Test fun aTapOpensThatPictureAndSwipingCrossesToTheNextCheck() {
        show(failed, passed)
        compose.onNodeWithTag("ev:bad:picture:1").performClick()
        assertViewing("2 / 5", "Settings page", long)
        swipeLeft()
        assertViewing("3 / 5", "Settings page", long)
        // The failed check's last picture, then the passed one's first.
        swipeLeft()
        assertViewing("4 / 5", "Projects list", short)
        compose.onNodeWithTag("image-viewer:caption:toggle").assertDoesNotExist()
        swipeLeft()
        assertViewing("5 / 5", "Projects list", short)
        // It does not wrap.
        swipeLeft()
        assertViewing("5 / 5", "Projects list", short)
        swipeRight(); assertViewing("4 / 5", "Projects list", short)
        swipeRight(); assertViewing("3 / 5", "Settings page", long)
    }

    @Test fun thePlaceThatCarriesPlusNOpensItsOwnPicture() {
        show(passed.copy(fileIds = listOf("c1", "c2", "c3", "c4", "c5")))
        compose.onNodeWithTag("ev:ok:picture:2").performClick()
        assertViewing("3 / 5", "Projects list", short)
    }

    @Test fun theViewerStaysOnItsPictureWhenAnEarlierFileTurnsOutToBeNoPicture() {
        val gate = CompletableDeferred<Unit>()
        show(failed, passed) { if (it == "a1") { gate.await(); null } else picture("$it.png") }
        compose.onNodeWithTag("ev:ok:picture:0").performClick()
        assertViewing("4 / 5", "Projects list", short)
        gate.complete(Unit)
        assertViewing("3 / 4", "Projects list", short)
    }

    @Test fun aLongConclusionExpandsInPlaceOnTheCard() {
        show(failed, passed)
        val text = compose.onNodeWithTag("ev:bad:conclusion")
        val collapsed = text.getUnclippedBoundsInRoot()
        compose.onNodeWithTag("ev:ok:toggle").assertDoesNotExist()
        val toggle = compose.onNodeWithTag("ev:bad:toggle")
        toggle.assertTextEquals("Show more").assertContentDescriptionEquals("Show more of the conclusion of Settings page")
            .assertTouchHeightIsEqualTo(48.dp)
        toggle.performClick()
        toggle.assertTextEquals("Show less").assertContentDescriptionEquals("Show less of the conclusion of Settings page")
        val open = text.getUnclippedBoundsInRoot()
        assertTrue("the whole text is laid out", open.bottom - open.top > (collapsed.bottom - collapsed.top) * 2)
        compose.onNodeWithTag("image-viewer").assertDoesNotExist()
        toggle.performClick()
        assertEquals(collapsed, text.getUnclippedBoundsInRoot())
    }

    @Test fun theViewersConclusionExpandsAndASwipeCollapsesIt() {
        show(failed, passed)
        compose.onNodeWithTag("ev:bad:picture:0").performClick()
        assertViewing("1 / 5", "Settings page", long)
        waitFor(hasTestTag("image-viewer:image"))
        val picture = compose.onNodeWithTag("image-viewer:image").getUnclippedBoundsInRoot()
        val caption = compose.onNodeWithTag("image-viewer:caption")
        val rest = caption.getUnclippedBoundsInRoot()
        assertTrue("the picture rests above the caption", picture.bottom <= rest.top)
        compose.onNodeWithTag("image-viewer:caption:toggle").assertTextEquals("Show more").performClick()
        compose.onNodeWithTag("image-viewer:caption:toggle").assertTextEquals("Show less")
        assertTrue(caption.getUnclippedBoundsInRoot().top < rest.top)
        assertEquals("the picture does not move", picture, compose.onNodeWithTag("image-viewer:image").getUnclippedBoundsInRoot())
        // Touching the caption leaves the viewer open.
        compose.onNodeWithTag("image-viewer:caption:name").performTouchInput { click() }
        compose.mainClock.advanceTimeBy(450)
        compose.onNodeWithTag("image-viewer").assertIsDisplayed()
        swipeLeft(); assertViewing("2 / 5", "Settings page", long)
        swipeRight(); assertViewing("1 / 5", "Settings page", long)
        compose.onNodeWithTag("image-viewer:caption:toggle").assertTextEquals("Show more")
    }

    @Test fun zoomingFadesTheCaptionInTheSameViewer() {
        show(failed)
        compose.onNodeWithTag("ev:bad:picture:0").performClick()
        waitFor(hasTestTag("image-viewer:image"))
        compose.onNodeWithTag("image-viewer").performTouchInput { doubleClick(center) }
        compose.mainClock.advanceTimeBy(1_000)
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("image-viewer:caption").fetchSemanticsNodes().isEmpty() }
        compose.onAllNodesWithTag("image-viewer").assertCountEquals(1)
    }

    @Test fun aSinglePictureWithNothingToSayHasNoCaption() {
        show(LandingEvidenceCheck("x", null, listOf("a"), null, LandingEvidenceMark.FAILED))
        head("x").assertContentDescriptionEquals("Failed, 1 screenshot")
        compose.onNodeWithTag("ev:x:picture:0").assertContentDescriptionEquals("Image 1 of 1").performClick()
        waitFor(hasTestTag("image-viewer:image"))
        compose.onNodeWithTag("image-viewer:caption").assertDoesNotExist()
        compose.onNodeWithTag("image-viewer:counter").assertDoesNotExist()
    }
}

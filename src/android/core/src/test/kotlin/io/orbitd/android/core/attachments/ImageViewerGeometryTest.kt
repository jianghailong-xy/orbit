package io.orbitd.android.core.attachments

import org.junit.Assert.*
import org.junit.Test

/** Direct parity with OrbitKit `ImageViewerGeometryTests`. */
class ImageViewerGeometryTest {
    private fun onPhone(width: Double, height: Double) =
        ImageViewerGeometry(imageWidth = width, imageHeight = height, viewportWidth = 393.0, viewportHeight = 852.0)

    @Test fun aViewportThatIsNotTheScreenGoesByTheShapeItIsGiven() {
        fun between(width: Double, height: Double) =
            ImageViewerGeometry(width, height, 402.0, 640.0, longerThan = 2.4)

        val screenshot = between(780.0, 1688.0)
        assertFalse(screenshot.fillsWidth)
        assertEquals(640.0, screenshot.restHeight, 1e-9)
        assertEquals(780.0 * 640.0 / 1688.0, screenshot.restWidth, 1e-9)
        assertEquals(0.0, screenshot.travel, 1e-9)
        assertEquals(0.0, screenshot.restOffsetY, 1e-9)

        val page = between(780.0, 6000.0)
        assertTrue(page.fillsWidth)
        assertEquals(402.0, page.restWidth, 1e-9)
        assertEquals(6000.0 * 402.0 / 780.0 - 640.0, page.travel, 1e-9)

        assertTrue(ImageViewerGeometry(780.0, 1688.0, 402.0, 640.0).fillsWidth)
    }

    @Test fun aLongImageFillsTheWidthAndOpensAtItsTop() {
        val long = onPhone(962.0, 2230.0)
        assertTrue(long.fillsWidth)
        assertEquals(393.0, long.restWidth, 1e-9)
        assertEquals(2230.0 * 393.0 / 962.0, long.restHeight, 1e-9)
        assertEquals(2230.0 * 393.0 / 962.0 - 852.0, long.travel, 1e-9)
        assertEquals(0.0, 852.0 / 2.0 + long.restOffsetY - long.restHeight / 2.0, 1e-9)
    }

    @Test fun aWideImageIsFittedAndCentred() {
        val wide = onPhone(1600.0, 900.0)
        assertFalse(wide.fillsWidth)
        assertEquals(393.0, wide.restWidth, 1e-9)
        assertEquals(900.0 * 393.0 / 1600.0, wide.restHeight, 1e-9)
        assertEquals(0.0, wide.travel, 1e-9)
        assertEquals(0.0, wide.restOffsetY, 1e-9)
    }

    @Test fun aScreenshotOfThisPhoneHasNothingToScroll() {
        val screenshot = onPhone(1179.0, 2556.0)
        assertEquals(852.0, screenshot.restHeight, 1e-9)
        assertEquals(0.0, screenshot.travel, 1e-9)
    }

    @Test fun turnedToLandscapeAPhotoStillJustFits() {
        val photo = ImageViewerGeometry(1600.0, 1200.0, 852.0, 393.0)
        assertFalse(photo.fillsWidth)
        assertEquals(393.0, photo.restHeight, 1e-9)
        assertEquals(0.0, photo.travel, 1e-9)

        val long = ImageViewerGeometry(962.0, 2230.0, 852.0, 393.0)
        assertTrue(long.fillsWidth)
        assertEquals(852.0, long.restWidth, 1e-9)
    }

    @Test fun zoomKeepsThePointAtTheCentreOfTheScreenInPlace() {
        val long = onPhone(962.0, 2230.0)
        val scrolled = -20.0
        val zoomed = long.pan(0.0, scrolled, rescaledFrom = 1.0, to = 2.6)
        val before = -(long.restOffsetY + scrolled) / 1.0
        val after = -(long.restOffsetY + zoomed.y) / 2.6
        assertEquals(before, after, 1e-9)
        assertEquals(0.0, zoomed.x, 1e-9)
    }

    @Test fun zoomingInAndBackOutReturnsALongImageToWhereItWas() {
        val long = onPhone(962.0, 4000.0)
        val midway = -long.travel / 2.0
        val zoomed = long.pan(0.0, midway, rescaledFrom = 1.0, to = 3.0)
        val back = long.pan(zoomed.x, zoomed.y, rescaledFrom = 3.0, to = 1.0)
        assertEquals(midway, back.y, 1e-9)
    }

    @Test fun backAtZoomOneALongImageStaysInsideItsScrollRange() {
        val long = onPhone(962.0, 4000.0)
        val back = long.pan(300.0, -9000.0, rescaledFrom = 3.0, to = 1.0)
        assertEquals(0.0, back.x, 1e-9)
        assertEquals(-long.travel, back.y, 1e-9)
    }

    @Test fun backAtZoomOneAFittedImageIsCentredAgain() {
        val back = onPhone(1600.0, 900.0).pan(140.0, -60.0, rescaledFrom = 3.0, to = 1.0)
        assertEquals(0.0, back.x, 1e-9)
        assertEquals(0.0, back.y, 1e-9)
    }

    @Test fun theScrollStopsAtEitherEndAndGivesALittlePastThem() {
        val long = onPhone(962.0, 4000.0)
        assertEquals(0.0, long.clampedScroll(50.0), 1e-9)
        assertEquals(-100.0, long.clampedScroll(-100.0), 1e-9)
        assertEquals(-long.travel, long.clampedScroll(-long.travel - 50.0), 1e-9)

        assertEquals(-100.0, long.rubberBanded(-100.0), 1e-9)
        assertEquals(14.0, long.rubberBanded(40.0), 1e-9)
        assertEquals(-long.travel - 14.0, long.rubberBanded(-long.travel - 40.0), 1e-9)
    }

    @Test fun sizesNotKnownYetGiveZeroRatherThanNaN() {
        val pending = onPhone(0.0, 0.0)
        val unlaidOut = ImageViewerGeometry(962.0, 2230.0, 0.0, 0.0)
        for (geometry in listOf(pending, unlaidOut)) {
            assertFalse(geometry.fillsWidth)
            assertEquals(0.0, geometry.restWidth, 1e-9)
            assertEquals(0.0, geometry.restHeight, 1e-9)
            assertEquals(0.0, geometry.travel, 1e-9)
            assertEquals(0.0, geometry.restOffsetY, 1e-9)
        }
    }
}

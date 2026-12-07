package io.orbitd.android.directory

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Exact Android counterpart of OrbitKit's `RowSwipeGeometryTests.swift`. */
class RowSwipeGeometryTest {
    private val open = RowSwipeGeometry(
        leadingWidth = 150.0,
        trailingWidth = 80.0,
        rowWidth = 393.0,
        leadingFullSwipe = true,
    )

    @Test fun theSlotsAreIos26sOwn() {
        assertEquals(150.0, RowSwipeGeometry.openWidth(listOf(60.0, 60.0)), 1e-9)
        assertEquals(80.0, RowSwipeGeometry.openWidth(listOf(60.0)), 1e-9)
        assertEquals(220.0, RowSwipeGeometry.openWidth(listOf(60.0, 60.0, 60.0)), 1e-9)
        assertEquals(174.0, RowSwipeGeometry.openWidth(listOf(84.0, 60.0)), 1e-9)
        assertEquals(0.0, RowSwipeGeometry.openWidth(emptyList()), 1e-9)
    }

    @Test fun theRowFollowsTheFingerUpToEachSide() {
        assertEquals(0.0, open.dragged(0.0), 1e-9)
        assertEquals(120.0, open.dragged(120.0), 1e-9)
        assertEquals(-80.0, open.dragged(-80.0), 1e-9)
    }

    @Test fun pastTheButtonsTheRowGivesGrudgingly() {
        assertEquals(-86.0, open.dragged(-100.0), 1e-9)
        val noFull = RowSwipeGeometry(leadingWidth = 150.0, trailingWidth = 80.0, rowWidth = 393.0, leadingFullSwipe = false)
        assertEquals(165.0, noFull.dragged(200.0), 1e-9)
        val leadingOnly = RowSwipeGeometry(leadingWidth = 150.0, trailingWidth = 0.0, rowWidth = 393.0, leadingFullSwipe = true)
        assertEquals(-12.0, leadingOnly.dragged(-40.0), 1e-9)
    }

    @Test fun aFullSwipeFollowsTheFingerAndCompletes() {
        assertEquals(300.0, open.dragged(300.0), 1e-9)
        assertEquals(235.8, open.fullSwipePoint, 1e-9)
        assertFalse(open.isFullSwipe(230.0))
        assertTrue(open.isFullSwipe(240.0))
        assertEquals(RowSwipeGeometry.Rest.FULL_SWIPE, open.rest(offset = 240.0, velocity = 0.0))
        assertEquals(393.0, open.offset(at = RowSwipeGeometry.Rest.FULL_SWIPE), 1e-9)
    }

    @Test fun aNarrowRowStillNeedsASlotPastTheButtons() {
        val narrow = RowSwipeGeometry(leadingWidth = 150.0, trailingWidth = 80.0, rowWidth = 300.0, leadingFullSwipe = true)
        assertEquals(210.0, narrow.fullSwipePoint, 1e-9)
    }

    @Test fun withoutAFullSwipeALongSwipeJustOpens() {
        val noFull = RowSwipeGeometry(leadingWidth = 150.0, trailingWidth = 80.0, rowWidth = 393.0, leadingFullSwipe = false)
        assertFalse(noFull.isFullSwipe(300.0))
        assertEquals(RowSwipeGeometry.Rest.LEADING, noFull.rest(offset = 165.0, velocity = 0.0))
    }

    @Test fun aLetGoRowOpensPastHalfway() {
        assertEquals(RowSwipeGeometry.Rest.LEADING, open.rest(offset = 80.0, velocity = 0.0))
        assertEquals(RowSwipeGeometry.Rest.CLOSED, open.rest(offset = 70.0, velocity = 0.0))
        assertEquals(RowSwipeGeometry.Rest.TRAILING, open.rest(offset = -50.0, velocity = 0.0))
        assertEquals(RowSwipeGeometry.Rest.CLOSED, open.rest(offset = -30.0, velocity = 0.0))
    }

    @Test fun aFlickDecidesByItsDirection() {
        assertEquals(RowSwipeGeometry.Rest.LEADING, open.rest(offset = 20.0, velocity = 800.0))
        assertEquals(RowSwipeGeometry.Rest.CLOSED, open.rest(offset = 140.0, velocity = -800.0))
        assertEquals(RowSwipeGeometry.Rest.TRAILING, open.rest(offset = -20.0, velocity = -800.0))
        assertEquals(RowSwipeGeometry.Rest.CLOSED, open.rest(offset = -75.0, velocity = 800.0))
    }

    @Test fun aSideWithoutButtonsNeverOpens() {
        val leadingOnly = RowSwipeGeometry(leadingWidth = 150.0, trailingWidth = 0.0, rowWidth = 393.0, leadingFullSwipe = true)
        assertEquals(RowSwipeGeometry.Rest.CLOSED, leadingOnly.rest(offset = -12.0, velocity = -800.0))
        assertEquals(RowSwipeGeometry.Rest.CLOSED, open.rest(offset = 0.0, velocity = 0.0))
    }

    @Test fun aLoneButtonGrowsInOverItsLastThirtyDp() {
        val delete = listOf(60.0)
        assertEquals(0.0, RowSwipeGeometry.reveal(0, delete, 50.0), 1e-9)
        assertEquals(0.2, RowSwipeGeometry.reveal(0, delete, 56.0), 1e-9)
        assertEquals(0.5, RowSwipeGeometry.reveal(0, delete, 65.0), 1e-9)
        assertEquals(1.0, RowSwipeGeometry.reveal(0, delete, 80.0), 1e-9)
        assertEquals(1.0, RowSwipeGeometry.reveal(0, delete, 140.0), 1e-9)
    }

    @Test fun buttonsGrowInFromTheEdgeInward() {
        val leading = listOf(60.0, 60.0)
        assertEquals(1.0, RowSwipeGeometry.reveal(0, leading, 103.0), 1e-9)
        assertEquals(0.0, RowSwipeGeometry.reveal(1, leading, 103.0), 1e-9)
        assertEquals(0.5, RowSwipeGeometry.reveal(1, leading, 135.0), 1e-9)
        assertEquals(1.0, RowSwipeGeometry.reveal(1, leading, 150.0), 1e-9)
        assertEquals(0.2, RowSwipeGeometry.reveal(1, listOf(84.0, 60.0), 150.0), 1e-9)
        assertEquals(0.0, RowSwipeGeometry.reveal(2, leading, 150.0), 1e-9)
    }

    @Test fun aButtonFadesInAheadOfItsSize() {
        assertEquals(0.0, RowSwipeGeometry.revealOpacity(0.0), 1e-9)
        assertEquals(0.32, RowSwipeGeometry.revealOpacity(0.2), 1e-9)
        assertEquals(1.0, RowSwipeGeometry.revealOpacity(1.0), 1e-9)
    }

    @Test fun eachRestHasItsOffset() {
        assertEquals(0.0, open.offset(RowSwipeGeometry.Rest.CLOSED), 1e-9)
        assertEquals(150.0, open.offset(RowSwipeGeometry.Rest.LEADING), 1e-9)
        assertEquals(-80.0, open.offset(RowSwipeGeometry.Rest.TRAILING), 1e-9)
    }
}

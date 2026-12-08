package io.orbitd.android.core.realtime

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The line under the phone list's workspace name (iOS `OpenListFreshnessTests`, docs/mocks/ios-launch-updating). */
class OpenListFreshnessTest {
    private val t0 = 1_000_000_000L
    private fun at(ms: Long) = t0 + ms

    @Test fun nothingUntilARoundBegins() {
        val f = OpenListFreshness()
        assertNull(f.status(at(0)))
        assertNull(f.nextChange(at(0)))
    }

    @Test fun aQuickReadNeverShowsTheLine() {
        val f = OpenListFreshness()
        f.begin(at(0))
        assertNull(f.status(at(390)))
        f.finish(f.round, ok = true, nowMs = at(300))
        assertNull(f.status(at(400)))
        assertNull(f.status(at(5_000)))
        assertNull(f.nextChange(at(300)))
    }

    @Test fun updatingThenConnectingThenOffline() {
        val f = OpenListFreshness()
        f.begin(at(0))
        assertEquals(at(400), f.nextChange(at(0)))
        assertEquals(OpenListFreshness.Status.UPDATING, f.status(at(400)))
        assertEquals(at(4_000), f.nextChange(at(400)))
        assertEquals(OpenListFreshness.Status.CONNECTING, f.status(at(4_000)))
        assertEquals(at(15_000), f.nextChange(at(4_000)))
        assertEquals(OpenListFreshness.Status.OFFLINE, f.status(at(15_000)))
        assertNull(f.nextChange(at(15_000)))
    }

    @Test fun aLineShownStaysUpForItsMinimumThenGoes() {
        val f = OpenListFreshness()
        f.begin(at(0))
        f.finish(f.round, ok = true, nowMs = at(500))
        assertEquals(OpenListFreshness.Status.UPDATING, f.status(at(900)))
        assertEquals(at(1_000), f.nextChange(at(500)))
        assertNull(f.status(at(1_010)))
        assertNull(f.nextChange(at(1_010)))
    }

    @Test fun aReadLongAfterTheLineShowedTakesItDownAtOnce() {
        val f = OpenListFreshness()
        f.begin(at(0))
        f.finish(f.round, ok = true, nowMs = at(6_000))
        assertNull(f.status(at(6_000)))
    }

    @Test fun aFailedReadIsOfflineAtOnceUntilAReadGetsThrough() {
        val f = OpenListFreshness()
        f.begin(at(0))
        f.finish(f.round, ok = false, nowMs = at(200))
        assertEquals(OpenListFreshness.Status.OFFLINE, f.status(at(200)))
        assertEquals(OpenListFreshness.Status.OFFLINE, f.status(at(60_000)))
        assertNull(f.nextChange(at(200)))
        // The next read, in the same round, gets through.
        f.finish(f.round, ok = true, nowMs = at(30_000))
        assertNull(f.status(at(30_000)))
    }

    @Test fun aReadFromBeforeTheRoundSaysNothingAboutIt() {
        val f = OpenListFreshness()
        val before = f.round
        f.begin(at(0))
        f.finish(before, ok = false, nowMs = at(100))
        f.finish(before, ok = true, nowMs = at(200))
        assertEquals(OpenListFreshness.Status.UPDATING, f.status(at(500)))
    }

    @Test fun beginningAgainMidRoundKeepsTheRound() {
        val f = OpenListFreshness()
        f.begin(at(0))
        val round = f.round
        f.begin(at(3_000))
        assertEquals(round, f.round)
        assertEquals(OpenListFreshness.Status.CONNECTING, f.status(at(4_000)))
    }

    @Test fun retryFromOfflineShowsUpdatingAtOnce() {
        val f = OpenListFreshness()
        f.begin(at(0))
        f.finish(f.round, ok = false, nowMs = at(1_000))
        f.begin(at(20_000))
        assertEquals(OpenListFreshness.Status.UPDATING, f.status(at(20_000)))
        assertEquals(OpenListFreshness.Status.CONNECTING, f.status(at(24_000)))
    }

    @Test fun aNewRoundAfterAQuietOneWaitsAgain() {
        val f = OpenListFreshness()
        f.begin(at(0))
        f.finish(f.round, ok = true, nowMs = at(100))
        f.begin(at(100_000))
        assertNull(f.status(at(100_390)))
        assertEquals(OpenListFreshness.Status.UPDATING, f.status(at(100_410)))
    }
}

package io.orbitd.android.directory

import io.orbitd.android.wiki.WikiDate
import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A settled session row's time agrees with the recency heading it sits under: "Nd ago" counts calendar days the way
 * [recencyBucket] does, not elapsed 24-hour periods (OrbitKit `SessionListTimeTests`). */
class SessionRowTimeTest {
    private val utc = ZoneId.of("UTC")
    private val now = Instant.parse("2026-07-08T10:00:00Z")

    private fun row(listedAt: String) = DirectorySession(listedAt, title = listedAt, status = "AWAITING_INPUT", runState = "AWAITING_INPUT",
        lastTurnAt = listedAt, listedAt = listedAt)

    /** The heading the row is drawn under, and its label, from the same `now` and zone. */
    private fun placed(listedAt: String): Pair<String, String> {
        val s = row(listedAt)
        val heading = directoryGroups(listOf(s), SessionView.OPEN, Grouping.RECENCY, now, utc).single().title
        return heading to SessionListTime.format(s, now, utc)!!
    }

    /** The owner's case: 20:00 two days ago is 38 h back at 10:00, but two calendar days. */
    @Test fun thirtyEightHoursAcrossTwoCalendarDaysReadsTwoDays() {
        assertEquals("2–7 days ago" to "2d ago", placed("2026-07-06T20:00:00Z"))
        // The elapsed count it used to show.
        assertEquals("1d ago", WikiDate.relative("2026-07-06T20:00:00Z", now, utc))
    }

    @Test fun sevenCalendarDaysBackReadsSevenDays() {
        assertEquals("2–7 days ago" to "7d ago", placed("2026-07-01T23:59:00Z"))   // 6 d 10 h elapsed
        assertEquals("2–7 days ago" to "7d ago", placed("2026-07-01T00:00:00Z"))   // 7 d 10 h elapsed: was "1w ago"
    }

    @Test fun todayRowsKeepMinutesAndHours() {
        assertEquals("Today" to "3h ago", placed("2026-07-08T07:00:00Z"))
        assertEquals("Today" to "5m ago", placed("2026-07-08T09:55:00Z"))
    }

    @Test fun yesterdayReadsHoursUnderADayThenOneDay() {
        assertEquals("Yesterday" to "10h ago", placed("2026-07-07T23:30:00Z"))
        assertEquals("Yesterday" to "1d ago", placed("2026-07-07T02:00:00Z"))
    }

    @Test fun yesterdayNeverReadsTwoDaysAcrossALongDaylightSavingDay() {
        // New York falls back on 2026-11-01, a 25-hour day: 00:30 that day is 25.5 h before 01:00 the next, still Yesterday.
        val ny = ZoneId.of("America/New_York")
        val at = "2026-11-01T04:30:00Z"   // 00:30 EDT on 11-01
        val later = Instant.parse("2026-11-02T06:00:00Z")   // 01:00 EST on 11-02
        assertEquals("1d ago", sessionRowTime(at, later, ny))
    }

    @Test fun weeksRangeCountsCalendarWeeks() {
        assertEquals("1w ago", placed("2026-06-30T23:00:00Z").second)   // 8 days
        assertEquals("2w ago", placed("2026-06-24T12:00:00Z").second)   // 14 days
        assertEquals("8–30 days ago" to "4w ago", placed("2026-06-08T12:00:00Z"))   // 30 days: was "6/8"
    }

    /** Every hour across 40 days back: the number a label says lies inside its heading's range. */
    @Test fun everyLabelLiesInsideItsHeadingsRange() {
        for (hours in 0 until 40 * 24) {
            val iso = now.minusSeconds(hours * 3600L + 60).toString()
            val (heading, label) = placed(iso)
            val n = label.takeWhile { it.isDigit() }.toIntOrNull()
            val ok = when (heading) {
                "Today" -> label.endsWith("m ago") || label.endsWith("h ago") || label == "just now"
                "Yesterday" -> label.endsWith("h ago") || label == "1d ago"
                "2–7 days ago" -> label.endsWith("d ago") && n in 2..7
                // A week label names 7·w … 7·w+6 days; it must overlap 8–30.
                "8–30 days ago" -> label.endsWith("w ago") && n in 1..4
                "Older" -> !label.endsWith("ago")
                else -> false
            }
            assertTrue("$iso $heading $label", ok)
        }
    }

    @Test fun anUnreadableInstantHasNoTime() = assertNull(sessionRowTime("not a time", now, utc))
}

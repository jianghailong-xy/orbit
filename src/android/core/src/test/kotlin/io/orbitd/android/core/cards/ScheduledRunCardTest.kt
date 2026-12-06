package io.orbitd.android.core.cards

import io.orbitd.android.core.realtime.RunEvent
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/**
 * A scheduled run's opening turn as its card (docs/mocks/scheduled-run-opening-card; web `ScheduledRunCard.test.tsx`): read off the
 * `scheduledRun` field of the echo's payload — never half a card off a payload this does not recognise, and never off an agent's
 * event; a turn without the payload keeps the bubble it had.
 */
class ScheduledRunCardTest {
    private fun payload(
        scheduleId: String? = "sch-1",
        trigger: String = "SCHEDULED",
        firing: Boolean = false,
        lastRun: Boolean = true,
        reported: List<Pair<String, String?>> = listOf(
            "olap-ready:euttp:app55:20260918" to "2026-09-18",
            "olap-ready:euttp:app55:20260914" to "2026-09-14",
            "olap-ready:euttp:app55:20260913" to null),
        reportedMore: Int = 1,
        note: String? = "Reading from the source at 18:01 SGT.",
        prompt: String = "Check EU-TTP's app_id=55 rows and report.",
    ) = buildJsonObject {
        if (scheduleId != null) put("scheduleId", scheduleId) else put("scheduleId", JsonNull)
        put("runNumber", 17)
        put("title", "EU-TTP readiness check, 18:00 daily")
        put("trigger", trigger)
        put("plannedLocal", "18:00 Asia/Singapore")
        put("intent", "Create scheduled tasks separately for US_TTP, EU_TTP, and SG")
        if (lastRun) putJsonObject("lastRun") { put("state", "NO_CHANGE"); put("date", "2026-09-27") } else put("lastRun", JsonNull)
        putJsonArray("reported") { reported.forEach { (key, first) -> addJsonObject {
            put("key", key); if (first != null) put("firstReported", first) else put("firstReported", JsonNull) } } }
        put("reportedMore", reportedMore)
        if (note != null) put("note", note) else put("note", JsonNull)
        put("accessLevel", "OPEN_PR")
        if (firing) putJsonObject("firing") {
            put("condition", "the queue holds more than 10 waiting")
            put("reading", "12 waiting")
            put("held", "3 days")
        } else put("firing", JsonNull)
        put("prompt", prompt)
    }

    private fun turn(card: JsonObject? = payload(), seq: Long = 1, type: String = "user") =
        RunEvent(type, seq, buildJsonObject {
            put("text", "<scheduled-run>\n  Run 17 of \"EU-TTP readiness check, 18:00 daily\", planned 18:00 (Asia/Singapore), started 18:00.\n</scheduled-run>\nCheck EU-TTP's app_id=55 rows and report.")
            card?.let { put("scheduledRun", it) }
        })

    @Test fun theCardReadsOffThePayload() {
        val card = ScheduledRunCards.parse(payload())!!
        assertEquals("sch-1", card.scheduleId)
        assertEquals(17, card.runNumber)
        assertEquals("EU-TTP readiness check, 18:00 daily", card.title)
        assertEquals("SCHEDULED", card.trigger)
        assertEquals("18:00 Asia/Singapore", card.plannedLocal)
        assertEquals(ScheduledRunCard.LastRun("NO_CHANGE", "2026-09-27"), card.lastRun)
        assertEquals(listOf(
            ScheduledRunCard.ReportedKey("olap-ready:euttp:app55:20260918", "2026-09-18"),
            ScheduledRunCard.ReportedKey("olap-ready:euttp:app55:20260914", "2026-09-14"),
            ScheduledRunCard.ReportedKey("olap-ready:euttp:app55:20260913", null)), card.reported)
        assertEquals(1, card.reportedMore)
        assertEquals("Reading from the source at 18:01 SGT.", card.note)
        assertEquals("OPEN_PR", card.accessLevel)
        assertNull(card.firing)
        assertEquals("Check EU-TTP's app_id=55 rows and report.", card.prompt)
        assertEquals(ScheduledRunCards.label, ScheduledRunCards.head(card))
    }

    @Test fun aConditionRunNamesWhatFiredIt() {
        val card = ScheduledRunCards.parse(payload(trigger = "CONDITION", firing = true))!!
        assertEquals(ScheduledRunCards.firedLabel, ScheduledRunCards.head(card))
        assertEquals(ScheduledRunCard.Firing("the queue holds more than 10 waiting", "12 waiting", "3 days"), card.firing)
    }

    @Test fun whatThePayloadCannotSayIsNoCard() {
        assertNull(ScheduledRunCards.parse(buildJsonObject { payload().forEach { (k, v) -> if (k != "runNumber") put(k, v) } }))
        assertNull(ScheduledRunCards.parse(buildJsonObject { payload().forEach { (k, v) -> if (k != "title") put(k, v) } }))
        assertNull(ScheduledRunCards.parse(buildJsonObject { payload().forEach { (k, v) -> if (k != "reported") put(k, v) } }))
        assertNull(ScheduledRunCards.parse(buildJsonObject { payload().forEach { (k, v) -> put(k, v) }; put("trigger", "CRON") }))
        assertNull(ScheduledRunCards.parse(buildJsonObject {
            payload().forEach { (k, v) -> if (k != "reported") put(k, v) }; putJsonArray("reported") { add(JsonPrimitive("x")) } }))
        // A card that names no schedule still parses; the link is simply not drawn.
        assertNull(ScheduledRunCards.parse(payload(scheduleId = null))!!.scheduleId)
    }

    @Test fun theEchoCarriesTheCardAndTheBubbleKeepsTheRest() {
        val cards = transcriptCards(turn())
        val card = cards.single { it.key.endsWith(":scheduledRun") }
        assertEquals("record:1:scheduledRun", card.key)
        assertEquals(CardFamily.SESSION_REQUEST, card.family)
        assertEquals("Scheduled run started", card.title)
        assertEquals("Recorded", card.status)
        assertTrue(transcriptCards(turn(card = null)).isEmpty())
        assertTrue(transcriptCards(turn(type = "assistant")).isEmpty())
        assertTrue(transcriptCards(turn(card = buildJsonObject { put("runNumber", 17) })).isEmpty())
    }

    @Test fun theCopyIsTheWebCardWordForWord() {
        assertEquals("Scheduled run started", ScheduledRunCards.label)
        assertEquals("Condition run started", ScheduledRunCards.firedLabel)
        assertEquals("Run 17", ScheduledRunCards.run(17))
        assertEquals("Asked", ScheduledRunCards.asked)
        assertEquals("Fired because", ScheduledRunCards.firedBecause)
        assertEquals("held 3 days", ScheduledRunCards.held("3 days"))
        assertEquals("Last run", ScheduledRunCards.lastRun)
        assertEquals("None, this is the first", ScheduledRunCards.firstRun)
        assertEquals("Already reported", ScheduledRunCards.reported)
        assertEquals("Nothing yet", ScheduledRunCards.nothingReported)
        assertEquals("baseline", ScheduledRunCards.baseline)
        assertEquals("+2 more", ScheduledRunCards.more(2))
        assertEquals("Note", ScheduledRunCards.note)
        assertEquals("Prompt", ScheduledRunCards.prompt)
        assertEquals("Show details", ScheduledRunCards.showDetails)
        assertEquals("Hide details", ScheduledRunCards.hideDetails)
        assertEquals("Open the scheduled task ↗", ScheduledRunCards.openSchedule)
        assertEquals("planned", ScheduledRunCards.planned)
        assertEquals("fired", ScheduledRunCards.fired)
        assertEquals("Show what the agent was handed", ScheduledRunCards.raw)
        assertEquals("No change", ScheduledRunCards.state("NO_CHANGE"))
        assertEquals("Changed", ScheduledRunCards.state("CHANGED"))
        assertEquals("Failed", ScheduledRunCards.state("FAILED"))
        assertEquals(3, ScheduledRunCards.foldedKeys)
    }

    @Test fun aCalendarDayReadsInNoZone() {
        assertEquals("Sep 27", ScheduledRunCards.day("2026-09-27"))
        assertEquals("Jan 1", ScheduledRunCards.day("2026-01-01"))
        assertEquals("not a date", ScheduledRunCards.day("not a date"))
    }
}

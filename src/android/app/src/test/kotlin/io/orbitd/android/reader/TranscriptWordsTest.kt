package io.orbitd.android.reader

import io.orbitd.android.core.cards.SessionSandbox
import io.orbitd.android.core.cards.SpanWords
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.management.RunnerUpdateNow
import io.orbitd.android.text.SessionFindLogic
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The transcript's words in the reader's language where the English is written elsewhere: spans and ages ([SpanWords]), lines its reading
 * keeps as text ([StoredWords]), the find page ([FindWords]) and the Sandboxes row ([SandboxWords]). English is what those writers
 * already say; Chinese is the catalog's (OrbitKit `TranscriptWordsTests`).
 */
class TranscriptWordsTest {
    private val en = OrbitL10n(UiLanguage.EN)
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)

    @Test fun englishKeepsEveryWritersOwnWords() {
        listOf("45s", "12m", "3m 12s", "3m 05s", "2h", "2h 5m", "3d", "3d 4h", "2w", "$1.20", "never").forEach { assertEquals(it, SpanWords.span(it, en)) }
        listOf("just now", "5m ago", "2h ago", "1w ago", "11/30", "").forEach { assertEquals(it, SpanWords.ago(it, en)) }
        listOf("in 27 sec", "in 11 min", "in 2 hr", "in 3 days", "soon").forEach { assertEquals(it, SpanWords.countdown(it, en)) }
    }

    @Test fun spansAndAgesInChinese() {
        assertEquals(zh.t(Sessions.ownerRequestSpanSeconds, mapOf("count" to 45)), SpanWords.span("45s", zh))
        assertEquals(zh.t(Sessions.transcriptSpanMinutesSeconds, mapOf("minutes" to 3, "seconds" to 12)), SpanWords.span("3m 12s", zh))
        assertEquals(zh.t(Sessions.ownerRequestSpanDaysHours, mapOf("days" to 3, "hours" to 4)), SpanWords.span("3d 4h", zh))
        assertEquals("never", SpanWords.span("never", zh))
        assertEquals(zh.t(Sessions.ownerRequestAgo, mapOf("span" to SpanWords.span("5m", zh))), SpanWords.ago("5m ago", zh))
        assertEquals(zh.t(Sessions.ownerRequestJustNow), SpanWords.ago("just now", zh))
        assertEquals("a date is not an age", "11/30", SpanWords.ago("11/30", zh))
        assertEquals(zh.t(Sessions.transcriptInMinutes, mapOf("count" to 11)), SpanWords.countdown("in 11 min", zh))
    }

    /** Orbit's own lines are drawn in the reader's language; an engine's are its own. */
    @Test fun storedLines() {
        listOf(Sessions.transcriptTurnEndedWithoutReply, Sessions.messageNotAnswered, Sessions.transcriptPositionFailed, Sessions.transcriptMessageNotHere)
            .forEach { key -> assertEquals(zh.t(key), StoredWords.line(en.t(key), zh)) }
        assertEquals(zh.t(Sessions.transcriptRunnerUpdateResume), StoredWords.line(RunnerUpdateNow.RESUME_NOTE, zh))
        for (count in listOf(1, 12)) {
            val withheld = en.t(Sessions.transcriptDiffsWithheld, mapOf("count" to count))
            assertEquals(withheld, StoredWords.line(withheld, en))
            assertEquals(zh.t(Sessions.transcriptDiffsWithheld, mapOf("count" to count)), StoredWords.line(withheld, zh))
        }
        listOf("stream disconnected", "Orbit held back the diff of 1 file.", "").forEach { assertEquals(it, StoredWords.line(it, zh)) }

        val startup = zh.t(Sessions.transcriptDiagnosticStartup)
        assertEquals(startup, StoredWords.diagnosticLabel("Startup", zh))
        assertEquals("$startup · mcp · E_TIMEOUT", StoredWords.diagnosticLabel("Startup · mcp · E_TIMEOUT", zh))
        assertEquals("Startups", StoredWords.diagnosticLabel("Startups", zh))
        assertEquals("Startup · mcp", StoredWords.diagnosticLabel("Startup · mcp", en))

        val invalid = en.t(Sessions.transcriptInvalidPatch)
        assertEquals(invalid, StoredWords.failureReason(invalid, en))
        assertEquals(zh.t(Sessions.transcriptInvalidPatch), StoredWords.failureReason(invalid, zh))
        assertEquals("exit code 1", StoredWords.failureReason("exit code 1", zh))
    }

    /** In English the find page says what [SessionFindLogic] does, for every state it can be in. */
    @Test fun theFindPagesWords() {
        class Case(val query: String, val searching: Boolean, val hits: Int, val total: Int, val capped: Boolean, val cursor: Int?)
        listOf(Case("rate", true, 0, 0, false, null), Case("", false, 0, 0, false, null), Case("  ", false, 3, 3, false, 0),
            Case("rate", false, 0, 0, false, null), Case("rate", false, 1, 1, false, null), Case("rate", false, 14, 14, false, 2),
            Case("rate", false, 200, 312, true, 0), Case("rate", false, 200, 312, false, null)).forEach { c ->
            assertEquals(SessionFindLogic.statusText(c.query, c.searching, c.hits, c.total, c.capped, c.cursor),
                FindWords.status(c.query, c.searching, c.hits, c.total, c.capped, c.cursor, en))
            assertEquals(SessionFindLogic.listSummary(c.hits, c.total, c.capped), FindWords.summary(c.hits, c.total, c.capped, en))
        }
        listOf("user", "assistant", "thinking", "error", "tool_result", "tool_use", "", "novel").forEach { type ->
            assertEquals(SessionFindLogic.hitLabel(type, null), FindWords.hit(type, null, en))
            assertEquals("Bash", FindWords.hit(type, "Bash", zh))
        }
        assertEquals("1 / " + zh.t(Sessions.transcriptFindCountOf, mapOf("shown" to 200, "total" to "312+")),
            FindWords.status("rate", false, 200, 312, true, 0, zh))
        assertEquals(zh.t(Sessions.transcriptFindMatches, mapOf("count" to 14, "total" to "14")), FindWords.summary(14, 14, false, zh))
        assertEquals(zh.t(Sessions.lineYou), FindWords.hit("user", null, zh))
    }

    private fun sandbox(state: String, kind: String? = null, stopReason: String? = null, purgeAt: String? = null, purgedAt: String? = null,
        stopsAt: String? = null, disk: String? = null, position: Int? = null, queuedAt: String? = null, runStartedAt: String? = null) =
        SessionSandbox(id = "$state-$kind-$stopReason-$purgedAt", state = state, runsForSessionId = "s-1", createdAt = "2026-12-21T09:00:00Z", purpose = null,
            imageRef = "docker.io/library/ubuntu:24.04", imageDigest = null, stopReason = stopReason, purgeAt = purgeAt, purgedAt = purgedAt,
            stopsAt = stopsAt, diskUsedBytes = disk, diskGiB = 10, queuePosition = position, queuedAt = queuedAt, kind = kind, runStartedAt = runStartedAt)

    /** In English the Sandboxes row says what [SessionSandbox] does, in every state it can be in. */
    @Test fun theSandboxesRowsWords() {
        val now = Instant.parse("2026-12-21T10:00:00Z")
        val rows = listOf(sandbox("RUNNING", stopsAt = "2026-12-21T11:50:00Z", runStartedAt = "2026-12-21T09:10:00Z", disk = "1288490189"),
            sandbox("RUNNING", stopsAt = "2026-12-21T10:00:20Z"), sandbox("QUEUED", position = 2, queuedAt = "2026-12-21T09:40:00Z"),
            sandbox("PROVISIONING"), sandbox("SEEDING"), sandbox("STOPPING"), sandbox("STOPPED", stopReason = "IDLE", purgeAt = "2027-01-20T09:00:00Z"),
            sandbox("STOPPED", stopReason = "NEWER_REASON"), sandbox("CANCELLED"), sandbox("FAILED"), sandbox("NEWER_STATE"),
            sandbox("PURGED", purgedAt = "2026-12-21T09:55:00Z"), sandbox("PURGED", purgedAt = "2026-12-21T09:59:57Z"), sandbox("PURGED"),
            sandbox("STOPPING", kind = "WINDOWS"), sandbox("PURGED", kind = "WINDOWS", purgedAt = "2026-12-21T08:00:00Z"),
            sandbox("PURGED", kind = "WINDOWS", stopReason = "TTL", purgedAt = "2026-12-21T08:00:00Z"),
            sandbox("PURGED", kind = "ANDROID", purgedAt = "2026-12-21T08:00:00Z"), sandbox("RUNNING", kind = "ANDROID", stopsAt = "2026-12-21T11:00:00Z"))
        rows.forEach { row ->
            assertEquals(row.stateLine(now), SandboxWords.state(row, now, en))
            assertEquals(row.diskLine, SandboxWords.disk(row, en))
            assertEquals(row.timeLine(now), SandboxWords.time(row, now, en))
            row.stopMessage?.let { assertEquals(it, SandboxWords.stopQuestion(row, en)) }
            if (row.state != "NEWER_STATE") assertNotEquals(row.stateLine(now), SandboxWords.state(row, now, zh))
            row.timeLine(now)?.let { assertNotEquals(it, SandboxWords.time(row, now, zh)) }
        }
        assertNull("an Android machine keeps no disk", SandboxWords.disk(rows.last(), zh))
        assertEquals(zh.t(Settings.sandboxesAndroidStopCopy), SandboxWords.stopQuestion(rows.last(), zh))
        assertEquals(zh.t(Sessions.transcriptSandboxStopDesc), SandboxWords.stopQuestion(rows.first(), zh))

        for (list in listOf(rows, rows.filter { it.state == "QUEUED" }, rows.filter { it.state == "RUNNING" }, rows.filter { it.deleted })) {
            val fold = SessionSandbox.fold(list)!!
            assertEquals(fold, SandboxWords.row(fold, en))
            val row = SandboxWords.row(fold, zh)
            assertEquals(zh.t(Sessions.transcriptSandboxes), row.label)
            assertNotEquals(fold.accessibilityLabel, row.accessibilityLabel)
            fold.countLine?.let { assertNotEquals(it, row.countLine) }
        }
    }
}

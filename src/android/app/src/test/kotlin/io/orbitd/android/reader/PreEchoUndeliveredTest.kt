package io.orbitd.android.reader

import io.orbitd.android.core.cards.AntigravityRepair
import io.orbitd.android.core.cards.DshRuntime
import io.orbitd.android.core.realtime.RunEvent
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.*
import org.junit.Test

class PreEchoUndeliveredTest {
    private fun event(type: String, seq: Long, turnId: String? = null, text: String? = null, subtype: String? = null) = RunEvent(
        type = type,
        seq = seq,
        turnId = turnId,
        payload = buildJsonObject {
            text?.let { put("text", it) }
            subtype?.let { put("subtype", it) }
        },
    )

    @Test fun parseExtractsDisplayPromptTurnIdAttachmentsAndFlags() {
        val parsed = RetryMessageData.parse(buildJsonObject {
            put("text", "continuation prompt")
            put("displayPrompt", "original user prompt")
            put("turnId", "t-99")
            putJsonArray("attachments") {
                add(buildJsonObject { put("id", "att-1"); put("name", "shot.png"); put("mimeType", "image/png") })
                add(buildJsonObject { put("id", "att-2"); put("fileName", "log.txt"); put("mime", "text/plain") })
            }
        })
        assertEquals("original user prompt", parsed.shownPrompt)
        assertEquals("t-99", parsed.turnId)
        assertEquals(2, parsed.attachments.size)
        assertEquals(RetryMessageAttachment("att-1", "shot.png", "image/png"), parsed.attachments[0])
        assertEquals(RetryMessageAttachment("att-2", "log.txt", "text/plain"), parsed.attachments[1])
        assertTrue(parsed.isReadersOwn)

        val fallback = RetryMessageData.parse(buildJsonObject { put("text", "only text") })
        assertEquals("only text", fallback.shownPrompt)
        assertNull(fallback.turnId)
        assertTrue(fallback.isReadersOwn)

        val nothing = RetryMessageData.parse(buildJsonObject { put("text", ""); put("nothingToResend", true) })
        assertFalse(nothing.isReadersOwn)

        val fromSession = RetryMessageData.parse(buildJsonObject {
            put("text", "from peer")
            putJsonObject("sessionMessage") { put("fromSessionId", "peer-1") }
        })
        assertFalse(fromSession.isReadersOwn)
    }

    @Test fun bandEngineRepairCoversFailedAndPendingWithoutDuplicatingTranscriptOrUnsupportedPlatform() {
        val dshMissing = buildJsonObject { put("status", "FAILED"); put("error", "DSH_CREDENTIAL_MISSING: add a key") }
        assertEquals(BandEngineRepair.Dsh(DshRuntime.Repair.NEEDS_KEY),
            bandEngineRepair(dshMissing, executesDsh = true, executesAntigravity = false, hasOpenTranscriptRepair = false))
        assertNull("suppress when transcript already renders repair",
            bandEngineRepair(dshMissing, executesDsh = true, executesAntigravity = false, hasOpenTranscriptRepair = true))

        val dshUnsupported = buildJsonObject { put("status", "FAILED"); put("error", "DSH_PLATFORM_UNSUPPORTED: freebsd") }
        assertNull("UNSUPPORTED_PLATFORM belongs to SessionRunStart",
            bandEngineRepair(dshUnsupported, executesDsh = true, executesAntigravity = false, hasOpenTranscriptRepair = false))

        val agyPending = buildJsonObject { put("status", "PENDING"); put("error", "Antigravity requires a newer Orbit runner; update this runner first") }
        assertEquals(BandEngineRepair.Antigravity(AntigravityRepair.UPDATE_RUNNER),
            bandEngineRepair(agyPending, executesDsh = false, executesAntigravity = true, hasOpenTranscriptRepair = false))

        val agyFailed = buildJsonObject { put("status", "FAILED"); put("error", "Antigravity CLI isn't installed on this runner") }
        assertEquals(BandEngineRepair.Antigravity(AntigravityRepair.NOT_INSTALLED),
            bandEngineRepair(agyFailed, executesDsh = false, executesAntigravity = true, hasOpenTranscriptRepair = false))
    }

    @Test fun shownDeduplicatesEchoedAcceptedAndFollowUpTurns() {
        val failedDetail = buildJsonObject { put("status", "FAILED"); put("numTurns", 0) }
        val opening = RetryMessageData("raw", "Fix the blank screen", "turn-1", emptyList(), null, false)

        // Opening failure before any echo -> shown.
        assertEquals(opening, PreEchoUndelivered.shown(
            atTail = true, denied = false, trashed = false, detail = failedDetail,
            events = emptyList(), listedTurns = emptyList(), hasPendingOrSentBubble = false,
            hasSessionRunStartCard = true, hasOpenTranscriptRepair = false, hasBandRepairCard = false,
            retry = opening,
        ))

        // Accepted turn queued -> hidden so it never duplicates.
        val accepted = listOf(buildJsonObject { put("turnId", "turn-2"); put("placement", "accepted") })
        assertNull(PreEchoUndelivered.shown(
            atTail = true, denied = false, trashed = false, detail = failedDetail,
            events = emptyList(), listedTurns = accepted, hasPendingOrSentBubble = false,
            hasSessionRunStartCard = true, hasOpenTranscriptRepair = false, hasBandRepairCard = false,
            retry = opening,
        ))

        // Pre-inbox follow-up after answered turn -> shown until retry echoes.
        val answered = listOf(
            event("user", 1, "turn-1", "First message"),
            event("assistant", 2, "turn-1", "Done"),
            event("turn_end", 3, "turn-1", subtype = "success"),
        )
        val followUp = RetryMessageData("First message", "First message", "turn-2", emptyList(), null, false)
        assertEquals(followUp, PreEchoUndelivered.shown(
            atTail = true, denied = false, trashed = false, detail = failedDetail,
            events = answered, listedTurns = emptyList(), hasPendingOrSentBubble = false,
            hasSessionRunStartCard = false, hasOpenTranscriptRepair = false, hasBandRepairCard = true,
            retry = followUp,
        ))

        // Once the retry echoes (even with a new turn id), it clears cleanly.
        val echoed = answered + event("user", 4, "turn-3", "First message")
        assertNull(PreEchoUndelivered.shown(
            atTail = true, denied = false, trashed = false, detail = failedDetail,
            events = echoed, listedTurns = emptyList(), hasPendingOrSentBubble = false,
            hasSessionRunStartCard = false, hasOpenTranscriptRepair = false, hasBandRepairCard = true,
            retry = followUp,
        ))

        // A turn that never wrote its end, then another message lost: shown only for an answer asked after that echo.
        val crashed = answered.dropLast(1)
        assertFalse(PreEchoUndelivered.failureIsOfNewestEcho(crashed, "runner offline"))
        assertTrue(PreEchoUndelivered.failureIsOfNewestEcho(crashed + event("error", 3, "turn-1", "boom"), "boom"))
        assertFalse(PreEchoUndelivered.isEchoed(followUp.copy(askedAfterSeq = 1), crashed))
        assertTrue(PreEchoUndelivered.isEchoed(followUp.copy(askedAfterSeq = 0), crashed))
        assertTrue(PreEchoUndelivered.isEchoed(followUp.copy(turnId = "turn-1", askedAfterSeq = 1), crashed))

        // Older server without turnId on an already-echoed failed turn does not duplicate.
        val echoedFailed = listOf(
            event("user", 1, "turn-1", "Already echoed"),
            event("turn_end", 2, "turn-1", subtype = "error_during_execution"),
        )
        val noTurnId = RetryMessageData("Already echoed", "Already echoed", null, emptyList(), null, false)
        assertTrue(PreEchoUndelivered.isEchoed(noTurnId, echoedFailed))

        // Queued / running session hides it.
        assertFalse(PreEchoUndelivered.hasFailure(buildJsonObject { put("status", "PENDING") }, false, false, false))
        assertFalse(PreEchoUndelivered.hasFailure(buildJsonObject { put("status", "RUNNING") }, false, false, false))
        // SOURCE_REFUSED counts as failure even if status is still RUNNING.
        assertTrue(PreEchoUndelivered.hasFailure(buildJsonObject { put("status", "RUNNING"); put("sourceState", "REFUSED") }, true, false, false))
    }

    @Test fun aFailedTurnListedAsAcceptedDoesNotHideItsOwnBubble() {
        val failedDetail = buildJsonObject { put("status", "FAILED"); put("numTurns", 0) }
        fun row(turnId: String, placement: String = "accepted", opening: Boolean = false) = buildJsonObject {
            put("turnId", turnId); put("placement", placement); if (opening) put("opening", true)
        }
        fun shown(retry: RetryMessageData, vararg rows: kotlinx.serialization.json.JsonObject) = PreEchoUndelivered.shown(
            atTail = true, denied = false, trashed = false, detail = failedDetail,
            events = emptyList(), listedTurns = rows.toList(), hasPendingOrSentBubble = false,
            hasSessionRunStartCard = true, hasOpenTranscriptRepair = false, hasBandRepairCard = false,
            retry = retry,
        )
        val turnBacked = RetryMessageData("Fix it", "Fix it", "turn-1", emptyList(), null, false)
        val unseeded = turnBacked.copy(turnId = null)

        assertEquals(turnBacked, shown(turnBacked, row("turn-1")))
        assertEquals(unseeded, shown(unseeded, row("turn-synthetic", opening = true)))

        // Any other turn accepted or queued supersedes the failure, alone or beside the failed one.
        assertNull(shown(turnBacked, row("turn-2")))
        assertNull(shown(turnBacked, row("turn-1"), row("turn-2")))
        assertNull(shown(turnBacked, row("turn-1"), row("turn-2", placement = "queued")))
        assertNull(shown(turnBacked, row("turn-1", placement = "queued")))
        assertNull(shown(unseeded, row("turn-2")))
        assertNull(shown(unseeded, row("turn-synthetic", opening = true), row("turn-2")))
    }

    @Test fun anchorRowIndexPlacesBubbleAbovePostTurnEndFailureRow() {
        val events = listOf(
            event("user", 1, "t1", "First"),
            event("assistant", 2, "t1", "Ok"),
            event("turn_end", 3, "t1", subtype = "success"),
            event("error", 4, "t2", "API Error: 529 overloaded"),
        )
        val rows = listOf(
            TranscriptRow(event("user", 1, "t1", "First")),
            TranscriptRow(event("assistant", 2, "t1", "Ok")),
            TranscriptRow(event("auto_retry", 4, "t2", "API Error: 529 overloaded")),
        )
        assertEquals(2, PreEchoUndelivered.anchorRowIndex(rows, events))
        assertNull(PreEchoUndelivered.anchorRowIndex(rows.dropLast(1), events.dropLast(1)))
    }
}

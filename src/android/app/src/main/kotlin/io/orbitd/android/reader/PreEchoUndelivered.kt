package io.orbitd.android.reader

import io.orbitd.android.composer.CoordinatorHandoff
import io.orbitd.android.composer.OrbitModels
import io.orbitd.android.core.cards.AntigravityRepair
import io.orbitd.android.core.cards.ClaudeRegion
import io.orbitd.android.core.cards.DshRuntime
import io.orbitd.android.core.cards.SessionRunStart
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.navigation.ObjectId
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/** One attachment returned by `GET /sessions/:id/retry-message`. */
internal data class RetryMessageAttachment(val id: String, val name: String?, val mime: String?)

/** Parsed payload of `GET /sessions/:id/retry-message`, carrying original `displayPrompt` and `turnId`. */
internal data class RetryMessageData(
    val text: String,
    val displayPrompt: String,
    val turnId: String?,
    val attachments: List<RetryMessageAttachment>,
    val sessionMessage: JsonObject?,
    val nothingToResend: Boolean,
    /** The newest person's message the window held when this was asked ([PreEchoUndelivered.newestEchoSeq]): an answer read before a
     * newer echo names a message that echo replaced. Null when not recorded. */
    val askedAfterSeq: Long? = null,
) {
    val shownPrompt: String get() = displayPrompt.trim().ifEmpty { text.trim() }
    val hasContent: Boolean get() = shownPrompt.isNotEmpty() || attachments.isNotEmpty()
    val isReadersOwn: Boolean get() = !nothingToResend && sessionMessage == null && hasContent
    /** Whether there is a message to draw: the reader's own, or another Orbit session's, drawn as that session's. */
    val isDrawable: Boolean get() = !nothingToResend && hasContent

    companion object {
        fun parse(json: JsonObject): RetryMessageData {
            val text = json.string("text").orEmpty()
            val displayPrompt = json.string("displayPrompt")?.takeIf { it.isNotEmpty() } ?: text
            val turnId = json.string("turnId")?.takeIf { it.isNotEmpty() }
            val attachments = (json["attachments"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>().mapNotNull { att ->
                val id = att.string("id")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
                RetryMessageAttachment(
                    id = id,
                    name = att.string("name") ?: att.string("fileName"),
                    mime = att.string("mime") ?: att.string("mimeType"),
                )
            }
            return RetryMessageData(
                text = text,
                displayPrompt = displayPrompt,
                turnId = turnId,
                attachments = attachments,
                sessionMessage = json["sessionMessage"] as? JsonObject,
                nothingToResend = (json["nothingToResend"] as? JsonPrimitive)?.booleanOrNull == true,
            )
        }
    }
}

/** An engine repair card drawn above the composer for a `PENDING` or `FAILED` session when the transcript has none. */
internal sealed interface BandEngineRepair {
    data class Dsh(val repair: DshRuntime.Repair) : BandEngineRepair
    data class Antigravity(val repair: AntigravityRepair) : BandEngineRepair
}

/** Mirrors Web `Transcript.tsx` `hasOpenTranscriptRepairCard`: whether the tail of [events] already shows an unsettled
 * `AuthErrorCard`, `DshRepairCard`, `AntigravityRepairCard`, or `AutoRetryCard`, so the band does not stack a second card. */
internal fun hasOpenTranscriptRepairCard(events: List<RunEvent>, engine: String?): Boolean {
    var openAuth = false
    var openRepair = false
    var openAutoRetry = false
    for (ev in events) {
        if (!ev.parent().isNullOrEmpty()) continue
        when (ev.type) {
            "user" -> {
                openAuth = false
                openRepair = false
                openAutoRetry = false
            }
            "assistant" -> {
                val text = ev.fields.string("text")?.takeIf { it.isNotEmpty() } ?: continue
                when {
                    EngineAuth.isAuthErrorText(text) -> openAuth = true
                    EngineErrors.isUsageLimitErrorText(text) || EngineErrors.isRetryableApiErrorText(text) -> openAutoRetry = true
                    !EngineErrors.isApiErrorText(text) -> {
                        openAuth = false
                        openRepair = false
                    }
                }
            }
            "error" -> {
                // Orbit's own models stopped it: nothing retries by itself, and the failure card says why.
                if (OrbitModels.isStop(ev.fields.string("code"))) continue
                val msg = EngineStderr.clean(ev.fields.string("message") ?: ev.fields.string("error") ?: ev.fields.string("text") ?: "error")
                if (ClaudeRegion.errorLine(msg) !is ClaudeRegion.ErrorLine.NotRegion) continue
                when {
                    EngineAuth.isAuthErrorText(msg) -> openAuth = true
                    EngineErrors.isUsageLimitErrorText(msg) || EngineErrors.isRetryableApiErrorText(msg) -> openAutoRetry = true
                    (engine == DshRuntime.ENGINE && DshRuntime.repair(msg) != null) ||
                        (engine == "antigravity" && AntigravityRepair.of(msg) != null) -> openRepair = true
                }
            }
        }
    }
    return openAuth || openRepair || openAutoRetry
}

/** Picks the composer-band repair card for a `PENDING`/`QUEUED` or `FAILED` session. Closes the `FAILED` Antigravity/DSH repair
 * dead zone while keeping `UNSUPPORTED_PLATFORM` on `SessionRunStart` (`ENGINE_UNSUPPORTED`) and avoiding duplicate cards. */
internal fun bandEngineRepair(
    detail: JsonObject?,
    executesDsh: Boolean,
    executesAntigravity: Boolean,
    hasOpenTranscriptRepair: Boolean,
): BandEngineRepair? {
    detail ?: return null
    val status = detail.string("runStatus") ?: detail.string("status")
    val runState = detail.string("runState")
    val queued = status == "PENDING" || status == "QUEUED" || runState == "QUEUED"
    val failed = status == "FAILED" || (status == null && runState == "FAILED")
    if (!queued && !failed) return null
    if (failed && hasOpenTranscriptRepair) return null
    val error = detail.string("error")
    if (executesDsh) {
        val dsh = DshRuntime.repair(error)
        if (dsh != null && dsh != DshRuntime.Repair.UNSUPPORTED_PLATFORM) return BandEngineRepair.Dsh(dsh)
    }
    if (executesAntigravity) {
        val agy = AntigravityRepair.of(error)
        if (agy != null) return BandEngineRepair.Antigravity(agy)
    }
    return null
}

/** Rules for rendering a failed pre-echo message from `GET /sessions/:id/retry-message` as an undelivered user bubble. */
internal object PreEchoUndelivered {
    private val NON_FAILURE_SUBTYPES = setOf("success", "completed")
    private val FAILURE_ROW_TYPES = setOf("auto_retry", "auth_error", "error", "orbit_stop")

    fun hasFailure(
        detail: JsonObject?,
        hasSessionRunStartCard: Boolean,
        hasOpenTranscriptRepair: Boolean,
        hasBandRepairCard: Boolean,
    ): Boolean {
        val status = detail?.string("runStatus") ?: detail?.string("status")
        val runState = detail?.string("runState")
        val refused = detail?.string("sourceState") == SessionRunStart.refusedState
        val isQueued = (status == "PENDING" || status == "QUEUED" || runState == "QUEUED") && !refused
        val isRunning = (status == "RUNNING" || runState == "RUNNING") && !refused
        if (isQueued || isRunning) return false
        val isFailed = status == "FAILED" || runState == "FAILED" || refused
        return isFailed || hasOpenTranscriptRepair || hasBandRepairCard || hasSessionRunStartCard
    }

    private fun isTypedUserEvent(event: RunEvent): Boolean =
        event.type == "user" &&
            !CoordinatorHandoff.isNotePrompt(event.fields.string("text")) &&
            (event.fields["steer"] as? JsonPrimitive)?.booleanOrNull != true

    fun hasUserAfterLastTurnEnd(events: List<RunEvent>): Boolean {
        val lastTurnEnd = events.indexOfLast { it.type == "turn_end" }
        return events.drop(lastTurnEnd + 1).any(::isTypedUserEvent)
    }

    fun newestEchoSeq(events: List<RunEvent>): Long = events.lastOrNull(::isTypedUserEvent)?.seq ?: 0L

    /** Whether the window itself says what a failed session failed on (web `failureIsOfNewestEcho`): its newest echoed turn is still
     * open and the session's error is the one failure after it. Otherwise a later message may have failed before its echo. */
    fun failureIsOfNewestEcho(events: List<RunEvent>, error: String?): Boolean {
        val echo = events.indexOfLast(::isTypedUserEvent)
        if (echo < 0) return false
        val since = events.drop(echo + 1)
        if (since.any { it.type == "turn_end" }) return false
        if (error.isNullOrBlank()) return true
        val failures = since.filter { it.parent().isNullOrEmpty() }.mapNotNull { event ->
            when (event.type) {
                "error" -> event.fields.string("message") ?: event.fields.string("error") ?: event.fields.string("text") ?: ""
                "assistant" -> event.fields.string("text")?.takeIf {
                    EngineAuth.isAuthErrorText(it) || EngineErrors.isUsageLimitErrorText(it) || EngineErrors.isRetryableApiErrorText(it)
                }
                else -> null
            }
        }
        return failures.size == 1 && failures[0].trim() == error.trim()
    }

    /** The newest echoed turn never wrote its end (its runner went away) and [retry], asked after that echo, names another turn: the
     * message sent after it was lost, not echoed. */
    private fun followsCrashedTurn(retry: RetryMessageData, events: List<RunEvent>): Boolean {
        val newest = events.lastOrNull(::isTypedUserEvent) ?: return false
        return retry.turnId != null && newest.turnId != null && retry.askedAfterSeq == newest.seq &&
            events.none { ObjectId.same(it.turnId, retry.turnId) && it.seq < newest.seq }
    }

    fun isEchoed(retry: RetryMessageData, events: List<RunEvent>): Boolean {
        val users = events.filter(::isTypedUserEvent)
        if (users.isEmpty()) return false
        if (retry.turnId != null && users.any { ObjectId.same(it.turnId, retry.turnId) }) return true
        if (hasUserAfterLastTurnEnd(events)) return !followsCrashedTurn(retry, events)
        if (retry.turnId == null) {
            val lastTurnEndIndex = events.indexOfLast { it.type == "turn_end" }
            if (lastTurnEndIndex >= 0) {
                val subtype = events[lastTurnEndIndex].fields.string("subtype").orEmpty()
                val lastUser = users.last()
                val prompt = retry.shownPrompt
                if (subtype.isNotEmpty() && subtype !in NON_FAILURE_SUBTYPES && prompt.isNotEmpty()) {
                    val userText = (lastUser.fields["translation"] as? JsonObject)?.string("original")?.trim()?.takeIf { it.isNotEmpty() }
                        ?: lastUser.personWords().trim()
                    if (userText == prompt) return true
                }
            }
        }
        return false
    }

    fun shouldFetch(
        atTail: Boolean,
        denied: Boolean,
        trashed: Boolean,
        detail: JsonObject?,
        events: List<RunEvent>,
        hasSessionRunStartCard: Boolean,
        hasOpenTranscriptRepair: Boolean,
        hasBandRepairCard: Boolean,
    ): Boolean = atTail && !denied && !trashed &&
        hasFailure(detail, hasSessionRunStartCard, hasOpenTranscriptRepair, hasBandRepairCard) &&
        !failureIsOfNewestEcho(events, detail?.string("error"))

    /** Whether a listed row is the failed message itself: the server lists a failed turn no runner echoed as `accepted`. By turn id, or
     * as the opening when no turn was made for it (it is then listed under an id of its own). */
    private fun isFailedPlaceholder(row: JsonObject, retry: RetryMessageData): Boolean =
        row.string("placement") == "accepted" &&
            if (retry.turnId != null) row.string("turnId")?.let { ObjectId.same(it, retry.turnId) } == true
            else (row["opening"] as? JsonPrimitive)?.booleanOrNull == true

    /** The message to draw as not delivered. Every other turn still listed supersedes it, so while this answers one, the only accepted
     * head there can be is the message's own, which it is drawn in place of. */
    fun shown(
        atTail: Boolean,
        denied: Boolean,
        trashed: Boolean,
        detail: JsonObject?,
        events: List<RunEvent>,
        listedTurns: List<JsonObject>,
        hasPendingOrSentBubble: Boolean,
        hasSessionRunStartCard: Boolean,
        hasOpenTranscriptRepair: Boolean,
        hasBandRepairCard: Boolean,
        retry: RetryMessageData?,
    ): RetryMessageData? {
        if (!atTail || denied || trashed || hasPendingOrSentBubble) return null
        if (!hasFailure(detail, hasSessionRunStartCard, hasOpenTranscriptRepair, hasBandRepairCard)) return null
        if (retry == null || !retry.isDrawable) return null
        val superseded = listedTurns.any { row ->
            val isReceipt = row["delivery"] != null && row["delivery"] != JsonNull
            !isReceipt && !isFailedPlaceholder(row, retry)
        }
        if (superseded) return null
        if (isEchoed(retry, events)) return null
        return retry
    }

    /** First transcript row after the last `turn_end` or person's message that renders a failure card (`auto_retry`, `auth_error`, `error`), so a
     * pre-echo undelivered bubble sits immediately above it; null places the bubble at the tail above composer-band cards. */
    fun anchorRowIndex(displayedRows: List<TranscriptRow>, events: List<RunEvent>): Int? {
        val lastTurnEndSeq = events.lastOrNull { it.type == "turn_end" || isTypedUserEvent(it) }?.seq ?: 0L
        val idx = displayedRows.indexOfFirst { row ->
            row.event.seq > lastTurnEndSeq && row.event.type in FAILURE_ROW_TYPES
        }
        return idx.takeIf { it >= 0 }
    }
}

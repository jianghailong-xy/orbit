package io.orbitd.android.core.realtime

import io.orbitd.android.core.translation.Translation
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

private fun JsonObject.toolId() = text("toolUseId") ?: text("tool_use_id") ?: text("id")

@Serializable
data class Transcript(
    val events: List<RunEvent> = emptyList(),
    val resumeSeq: Long = 0,
    val hasMore: Boolean = false,
    val seeded: Boolean = false,
    val textDrafts: Map<String, String> = emptyMap(),
    val thinkingDrafts: Map<String, String> = emptyMap(),
    val thinkingStartedTs: Map<String, String> = emptyMap(),
    val toolOutputs: Map<String, JsonObject> = emptyMap(),
    val backgroundOutputs: Map<String, JsonObject> = emptyMap(),
    val taskProgress: Map<String, JsonObject> = emptyMap(),
    val settledToolIds: Set<String> = emptySet(),
    val markers: List<TimelineMarker> = emptyList(),
) {
    val maxSeq: Long get() = maxOf(resumeSeq, events.lastOrNull()?.seq ?: 0)
    val oldestSeq: Long? get() = events.firstOrNull()?.seq

    /** The engine's guess at the next message (docs/prompt-suggestions-design.md §3.4), while it is
     * still the newest of user / turn_end / prompt_suggestion. It always arrives after its own turn's
     * turn_end, so a later turn_end is a newer turn ending and a later user event is a message from
     * any device. Never drawn as a row: the composer offers it. */
    val promptSuggestion: String? get() {
        for (event in events.asReversed()) when (event.type) {
            // Settings › Translation (3A): offered in the owner's language once the server translated it.
            "prompt_suggestion" -> return Translation.suggestionText(event.fields)
            "user", "turn_end" -> return null
        }
        return null
    }

    /** The server sends the whole current prefix again on each connect. Never persist animation
     * or append that prefix to a draft from a spent connection. */
    fun withoutLive() = copy(textDrafts = emptyMap(), thinkingDrafts = emptyMap(), thinkingStartedTs = emptyMap(),
        toolOutputs = emptyMap(), backgroundOutputs = emptyMap(), taskProgress = emptyMap(), settledToolIds = emptySet())

    fun tail(page: EventPage): Transcript = Transcript().page(page).copy(
        hasMore = page.hasMore,
        markers = TimelineMarker.merge(emptyList(), page.markers, hasOlder = page.hasMore),
    )

    /** REST proves coverage. Live seq is not a contiguous counter (filtered events leave gaps),
     * so persisting its maximum could skip a reordered event after a process dies. Keep a
     * conservative REST frontier alongside the UI high-water and replay the overlap on reconnect. */
    fun page(page: EventPage): Transcript {
        // A thinking block this device filled in (see [apply]) keeps its words over the server's empty copy of it.
        val local = events.associateBy { it.seq }
        val incoming = page.events.filter { it.durable }.map { e -> if (e.type == "thinking") e.keepingStreamed(local[e.seq]?.fields?.text("text")) else e }
        val rows = (events + incoming).associateBy { it.seq }.values.sortedBy { it.seq }
        val frontier = page.events.filter { it.seq in 1 until SENTINEL_SEQ }.maxOfOrNull { it.seq } ?: resumeSeq
        val kept = rows.takeLast(WINDOW_SIZE)
        val trimmed = rows.size > WINDOW_SIZE
        val nextHasMore = hasMore || trimmed
        val mergedMarkers = TimelineMarker.merge(
            markers,
            page.markers,
            hasOlder = nextHasMore,
            minSeq = if (trimmed) kept.firstOrNull()?.seq else null,
        )
        return copy(events = kept, resumeSeq = maxOf(resumeSeq, frontier),
            hasMore = nextHasMore, seeded = true, markers = mergedMarkers)
    }

    fun apply(arrived: RunEvent): Transcript {
        if (arrived.type == "resync" || arrived.type == "ping") return this
        // Settings › Translation (2A): a reply translated, or its translation failed — live-only at seq 0, so before the dedup, and
        // folded into the event it translates as a replay would carry it. One outside the window waits for that replay.
        if (arrived.type == "translation") return Translation.fold(events, arrived.payload)?.let { copy(events = it) } ?: this
        if (arrived.durable && events.any { it.seq == arrived.seq }) return this
        // A late event older than the trimmed window is available through history pagination.
        if (arrived.durable && hasMore && arrived.seq < (oldestSeq ?: 0)) return this
        val parent = arrived.fields.text("parentToolUseId") ?: ""
        // A06-11 (iOS 471b2afbb, web `settleThinking`): the block that closes the stretch streaming now keeps what was streamed
        // into it when the provider closed it with no text of its own — claude always does — on this LOCAL copy only. Cleared
        // with its draft just below, the reasoning would otherwise vanish the moment it finished. The server's copy is never
        // changed, so a transcript read cold still reads the block empty and draws no row for it. A late, reordered block is not
        // the one streaming now, and takes nothing.
        val event = if (arrived.type == "thinking" && arrived.durable && arrived.seq >= maxSeq) arrived.keepingStreamed(thinkingDrafts[parent]) else arrived
        val fields = event.fields
        val text = fields.text("delta") ?: fields.text("text") ?: ""
        val rows = if (event.durable) (events + event).sortedBy { it.seq } else events
        // Live deltas must keep the durable list's identity. Readers project that list once,
        // independently of the changing text/output tail.
        val trimmed = event.durable && rows.size > WINDOW_SIZE
        val keptEvents = if (event.durable) rows.takeLast(WINDOW_SIZE) else events
        val nextHasMore = hasMore || trimmed
        val nextMarkers = if (trimmed) {
            TimelineMarker.merge(markers, emptyList(), hasOlder = true, minSeq = keptEvents.firstOrNull()?.seq)
        } else markers
        var next = copy(events = keptEvents, hasMore = nextHasMore, markers = nextMarkers)
        // Reordered history belongs in its sorted position, without clearing the current draft.
        if (event.durable && event.seq < maxSeq) return if (event.type == "tool_result") {
            val id = fields.toolId() ?: return next
            next.copy(toolOutputs = toolOutputs - id)
        } else next
        when (event.type) {
            "text_delta" -> next = next.copy(textDrafts = textDrafts + (parent to (textDrafts[parent].orEmpty() + text).takeLast(LIVE_TEXT_LIMIT)))
            "thinking_delta" -> {
                val started = if (parent !in thinkingDrafts && !event.ts.isNullOrBlank()) thinkingStartedTs + (parent to event.ts) else thinkingStartedTs
                next = next.copy(
                    thinkingDrafts = thinkingDrafts + (parent to (thinkingDrafts[parent].orEmpty() + text).takeLast(LIVE_TEXT_LIMIT)),
                    thinkingStartedTs = started,
                )
            }
            "assistant" -> next = next.copy(textDrafts = textDrafts - parent)
            "thinking" -> next = next.copy(thinkingDrafts = thinkingDrafts - parent, thinkingStartedTs = thinkingStartedTs - parent)
            "tool_output" -> {
                val id = fields.toolId() ?: return next
                val lastBoundary = events.lastOrNull { it.type in setOf("user", "turn_end", "interrupt", "result") }?.seq ?: 0
                val use = events.lastOrNull { it.type == "tool_use" && it.fields.toolId() == id }
                val settled = events.any { it.type == "tool_result" && it.fields.toolId() == id }
                val background = (use?.fields?.get("input") as? JsonObject)?.text("run_in_background") == "true"
                if (id !in settledToolIds && !settled && !background && (use == null || use.seq > lastBoundary)) {
                    val previous = toolOutputs[id]?.number("snapshotSeq")
                    val version = fields.number("snapshotSeq")
                    if (previous == null || version != null && version > previous) {
                        next = next.copy(toolOutputs = toolOutputs + (id to fields))
                    }
                }
            }
            "tool_result" -> fields.toolId()?.let { next = next.copy(toolOutputs = toolOutputs - it) }
            "tool_use" -> next = next.copy(textDrafts = textDrafts - parent, thinkingDrafts = thinkingDrafts - parent,
                thinkingStartedTs = thinkingStartedTs - parent)
            "background_output" -> (fields.text("toolUseId") ?: fields.text("shellId") ?: fields.text("id") ?: fields.text("taskId"))
                ?.let { next = next.copy(backgroundOutputs = backgroundOutputs + (it to fields)) }
            "task_progress" -> fields.toolId()?.let { next = next.copy(taskProgress = taskProgress + (it to fields)) }
            "user", "turn_end", "interrupt", "result" -> next = next.finishLive()
            "status" -> if (fields.text("status") != "RUNNING") next = next.finishLive()
        }
        return next
    }

    private fun finishLive() = withoutLive().copy(settledToolIds = settledToolIds + toolOutputs.keys +
        events.filter { it.type == "tool_use" }.mapNotNull { it.fields.toolId() })

    /** This block with [streamed] as its words when it has none of its own; a provider that reported its reasoning is the
     * authority on it, and a draft may already hold the next block's first chunks. */
    private fun RunEvent.keepingStreamed(streamed: String?): RunEvent =
        if (streamed.isNullOrEmpty() || !fields.text("text").isNullOrEmpty()) this
        else copy(payload = JsonObject(fields + ("text" to JsonPrimitive(streamed))))

    companion object {
        const val WINDOW_SIZE = 2_000
        private const val LIVE_TEXT_LIMIT = 256 * 1024
    }
}

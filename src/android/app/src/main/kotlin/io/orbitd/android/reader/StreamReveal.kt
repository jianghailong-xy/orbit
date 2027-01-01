package io.orbitd.android.reader

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import kotlinx.coroutines.delay

/** The reply at the end of a conversation: a live draft, or ([seq]) the event the draft became. */
internal data class StreamedReply(val parent: String, val text: String, val seq: Long? = null)

/**
 * Spreads a burst of reply text over about a second of steps (iOS `StreamReveal`).
 *
 * Some model services, and a weak network, deliver a reply as a paragraph every second or two rather than word by word. Drawn whole,
 * each delivery grew the transcript by half a screen in one frame and the followed tail jumped with it. Text that arrives at a
 * readable pace is drawn as it comes; only a burst is held back, and by no more than about a second.
 */
internal class StreamReveal {
    private var parent: String? = null
    private var shown = ""
    /** The reply's length when [step] was decided; [step] is 0 while nothing is held back. */
    private var length = 0
    private var step = 0
    /** A draft is being drawn. A reply first seen finished is history, not something being written. */
    private var live = false
    /** Only a step redraws: text drawn as it comes was drawn by its own arrival. */
    private var steps by mutableIntStateOf(0)

    /** What of [reply] to draw now, or null when all of it is to be drawn. */
    fun held(reply: StreamedReply): String? {
        steps
        val from = from(reply) ?: return null
        val backlog = reply.text.length - from.length
        val stepping = step > 0 && from == shown
        return from.takeIf { backlog <= CATCH_UP && backlog > if (stepping) 0 else BURST }
    }

    /** What is drawn of [reply] already; null when it cannot be continued from that. The finished reply can differ from what was
     * streamed, and a draft read again after a reconnect can be a little behind it. */
    private fun from(reply: StreamedReply): String? = when {
        reply.seq != null && !live -> null
        reply.parent == parent && reply.text.startsWith(shown) -> shown
        reply.seq != null || reply.parent == parent && shown.startsWith(reply.text) -> null
        else -> ""
    }

    /** All of [reply] was drawn. */
    fun settle(reply: StreamedReply) {
        live = reply.seq == null
        parent = reply.parent
        shown = if (live) reply.text else ""
        step = 0
    }

    /** One step further into a reply that is [held]. */
    fun advance(reply: StreamedReply) {
        val from = held(reply) ?: return
        val backlog = reply.text.length - from.length
        if (step == 0 || from != shown || reply.text.length != length) {
            length = reply.text.length
            step = maxOf(MIN_STEP, (backlog + STEPS - 1) / STEPS)
        }
        if (backlog <= step) settle(reply)
        else {
            live = true
            parent = reply.parent
            var end = from.length + step
            if (reply.text[end - 1].isHighSurrogate()) end++
            shown = reply.text.substring(0, end)
        }
        steps++
    }

    companion object {
        const val STEP_MS = 100L
        /** The most characters that appear at once: about three lines of English on a phone. */
        private const val BURST = 120
        /** Past this it is no burst: a session opened mid-reply, given all it had missed. */
        private const val CATCH_UP = 2_000
        private const val STEPS = 10
        private const val MIN_STEP = 20

        /** Only the last thing in the conversation: a row after the reply shows it whole, and so does a translation. */
        fun last(drafts: Map<String, String>, rows: List<TranscriptRow>): StreamedReply? {
            drafts.entries.lastOrNull()?.let { return StreamedReply(it.key, it.value) }
            val row = rows.lastOrNull()?.takeIf { it.event.type == "assistant" && it.steps.isEmpty() && it.exchanges.isEmpty() } ?: return null
            return if (row.event.fields["translation"] != null) null
                else StreamedReply(row.event.parent().orEmpty(), row.event.body(), row.event.seq)
        }
    }
}

/** The last reply cut to what should be on screen now, or null while nothing of it is held back. [follows]: the reader is at the tail;
 * one who scrolled up is moved by nothing below them, so they get it whole. */
@Composable
internal fun rememberRevealedReply(conversation: Any, drafts: Map<String, String>, rows: List<TranscriptRow>, follows: Boolean): StreamedReply? {
    val reveal = remember(conversation) { StreamReveal() }
    val reply = StreamReveal.last(drafts, rows)
    val held = reply?.takeIf { follows }?.let(reveal::held)
    val latest by rememberUpdatedState(reply)
    SideEffect { if (reply != null && held == null) reveal.settle(reply) }
    LaunchedEffect(reveal, held != null) {
        while (held != null) {
            latest?.let(reveal::advance)
            delay(StreamReveal.STEP_MS)
        }
    }
    return held?.let { reply.copy(text = it) }
}

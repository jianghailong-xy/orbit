package io.orbitd.android.core.guests

import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.realtime.ReconnectPolicy
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.core.realtime.SENTINEL_SEQ
import io.orbitd.android.core.realtime.SseFrame
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.joinAll
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.contentOrNull
import io.orbitd.android.core.promptoptimizer.PromptOptimizer
import io.orbitd.android.core.promptoptimizer.PromptOptimizerState
import kotlin.coroutines.ContinuationInterceptor
import kotlin.coroutines.EmptyCoroutineContext

/** What the guest view draws. [events] are the door's, the reader's own messages already read as theirs ([GuestTranscript]). */
data class GuestView(
    val loaded: Boolean = false,
    /** The door answered 404: no longer shared with this account (removed, left, Trash or deleted). */
    val gone: Boolean = false,
    /** The first read failed for any other reason; the view offers to read again. */
    val error: String? = null,
    val title: String = "",
    val ownerName: String = "",
    val state: GuestState = GuestState(),
    val events: List<RunEvent> = emptyList(),
    val hasOlder: Boolean = false,
    val loadingOlder: Boolean = false,
    val draft: String = "",
    /** The images staged for the next message, in the order they were added. */
    val images: List<GuestImage> = emptyList(),
    val sending: Boolean = false,
    val sendError: String? = null,
    /** The agent's reply as the stream types it out, by the sub-agent writing it ("" is the agent itself): the owner's reader's
     *  `Transcript.textDrafts`, gone when the block it becomes is read. */
    val textDrafts: Map<String, String> = emptyMap(),
    /** Its reasoning as it is typed out, the same way (`Transcript.thinkingDrafts`). */
    val thinkingDrafts: Map<String, String> = emptyMap(),
    /** The runner's clock on each live reasoning stretch's first `thinking_delta` (`Transcript.thinkingStartedTs`). */
    val thinkingStartedTs: Map<String, String> = emptyMap(),
    /** Whether the bubble at [seq] is someone else's message still waiting to be delivered (the head's `queued`), drawn as its echo
     *  will be with a "Queued" tag under it (web `othersQueued`). */
    fun queuedFromOthers(seq: Long): Boolean = seq in GuestConversation.OTHERS_QUEUED_SEQS
    /** The queue's line under each message this view sent that the runner has not taken yet, by the seq its bubble is drawn at (web
     *  `QueuedTurnMeta`): queued behind the running turn, which may take minutes and can be cancelled, or on its way into it. */
    val queued: Map<Long, GuestQueuedTurn> = emptyMap(),
    /** The guest's own messages held for their translation (TRANSLATING or FAILED), by the seq their bubble is drawn at: the owner's
     *  chip or failure line under them, with Retry, Send as written and Cancel (board docs/mocks/guest-held-message, frames 5–6). */
    val held: Map<Long, GuestOwnTurn> = emptyMap(),
    /** The session's permission mode as the owner set it (D3): the last one a head said, kept through a head that does not say. */
    val permissionMode: String? = null,
    /** The message quoted into the next send (web `replyQuote`), or none. */
    val replyTo: GuestReply? = null,
    /** ✦ Optimize through the guest door: the same state the owner's composer holds (frames 2–6). */
    val optimizer: PromptOptimizerState = PromptOptimizerState(),
    /** ✦ past the day's cap (D4): the server's sentence, drawn where the failure line is, until dismissed. */
    val optimizerLimit: String? = null,
    /** The guest's own queued messages a Steer is out for. */
    val steering: Set<String> = emptySet(),
) {
    /** An image is still on its way to the door: a send waits for it. */
    val uploading: Boolean get() = images.any { it.uploading }
    /** Words, images or both, and no message already on its way. */
    val canSend: Boolean get() = (draft.isNotBlank() || images.isNotEmpty()) && !sending && !gone
    /** A turn runs now: Send goes into it, holding Send offers Queue for next turn, and a queued message offers Steer (web `running`). */
    val running: Boolean get() = state.live && (state.phase == "RUNNING" || state.resolvedRunState == GuestRunState.RUNNING)
    /** The composer's one read-only line about the owner's limits (D3). */
    val limitsLine: String get() = GuestCopy.limitsLine(ownerName, permissionMode)
}

/** A message quoted into the composer: its words, and who wrote it where known. */
data class GuestReply(val text: String, val author: String? = null)

/** A message this view sent still waiting for the runner: [steer] when it goes into the running turn, else queued for the next. */
data class GuestQueuedTurn(val turnId: String, val steer: Boolean)

/** One image staged for the guest's next message: [attachmentId] once the door has it, [error] when its upload failed. */
data class GuestImage(val id: String, val name: String, val mime: String, val size: Int, val attachmentId: String? = null,
    val error: String? = null) {
    val uploading: Boolean get() = attachmentId == null && error == null
}

/**
 * One guest view's reads and its one write (web `GuestConversation`): the root, the follow over the guest [stream] — or, when it
 * cannot be opened, the follow loop at [GuestFollow]'s cadence — older pages,
 * and a message — words, images or both, each image uploaded as it is staged. A sent message's words are drawn at once, before the
 * door answers, until the runner's echo of its turn replaces them; the send waits for the uploads still running, then asks at once,
 * every [ECHO_MS] while that echo is missing (for up to [ECHO_FOR_MS]), and every 4 s until the run it started has been seen. A 404
 * at any point is the not-shared state, and nothing is read after it. [initial] is the root an owner's 404 already read, so the view opens on it.
 */
class GuestConversation(
    private val api: OrbitApi,
    private val handle: SessionHandle,
    val id: String,
    private val myName: String?,
    private val scope: CoroutineScope,
    initial: GuestSession? = null,
    /** The guest stream; none follows by polling alone. */
    private val stream: GuestStream? = null,
    private val reconnect: ReconnectPolicy = ReconnectPolicy(),
    private val clock: () -> Long = System::currentTimeMillis,
    private val onImageUploaded: suspend (attachmentId: String, bytes: ByteArray) -> Unit = { _, _ -> },
    private val newTurnId: () -> String = { UUID.randomUUID().toString() },
) {
    private val mutable = MutableStateFlow(GuestView())
    val state: StateFlow<GuestView> = mutable.asStateFlow()
    private var raw: List<RunEvent> = emptyList()
    private var after = 0L
    private var expecting = false
    private var followed = false
    private val kick = Channel<Unit>(Channel.CONFLATED)
    private val uploads = mutableMapOf<String, Job>()
    private val imageBytes = mutableMapOf<String, ByteArray>()
    /** What this view sent, drawn until the runner's `user` event for its turn is read. */
    private var sent: List<SentTurn> = emptyList()
    /** The turns sent whose echo has not been read yet, each until when it is asked for every [ECHO_MS]. */
    private val awaitingEcho = mutableMapOf<String, Long>()
    private var sentCount = 0L
    /** The guest's own messages the door lists as not delivered yet; the held ones are drawn with their translation state. */
    private var ownTurns: List<GuestOwnTurn> = emptyList()
    /** What the head lists as still waiting to be delivered (the owner's, or a non-guest outsider's), as last read. */
    private var listedQueued: List<GuestQueuedMessage> = emptyList()
    /** A Retry or Send as written on a held message, so a second press does not ask twice. */
    private val pressed = mutableSetOf<String>()

    private class SentTurn(val key: Long, val turnId: String?, val text: String, val ts: String, val placement: String? = null)
    /** The stream asked for a fresh tail: the gap since its cursor is too long to replay. */
    private class Resync : Exception()
    /** The stream's `gone` frame: access ended (removed, left, revoked, Trash or deleted). */
    private class Gone : Exception()

    init { initial?.let(::seed) }

    private fun seed(root: GuestSession) {
        raw = merge(emptyList(), root.events)
        after = raw.lastOrNull()?.seq ?: 0
        listedQueued = root.queued
        mutable.update { it.copy(loaded = true, error = null, title = root.title, ownerName = root.ownerName, state = root.state,
            permissionMode = root.state.permissionMode ?: it.permissionMode, events = shown(), queued = queuedLines(), held = heldLines(), hasOlder = root.hasMore && raw.isNotEmpty()) }
    }

    /** The door's events, the reader's own read as theirs, then what everyone else still has waiting to be delivered, and below them
     *  what this view sent that is not echoed yet. A drawn message's seq sits just under [SENTINEL_SEQ]: after every real event, and
     *  never one a real event can take. */
    private fun shown(): List<RunEvent> {
        val read = GuestTranscript.ownMessages(raw, myName)
        return read + othersQueued().mapIndexed { index, q -> GuestQueuedMessages.event(q, OTHERS_QUEUED_SEQS.first + index) } +
            heldTurns().map { turn -> GuestHeldTurns.event(turn, heldSeq(turn)) } + waiting().map { turn ->
            RunEvent(type = "user", seq = drawnSeq(turn), turnId = turn.turnId, ts = turn.ts,
                payload = buildJsonObject {
                    put("text", turn.text)
                    putJsonObject("externalSender") { put("source", GuestTranscript.READER_SOURCE) }
                })
        }
    }

    private fun waiting(): List<SentTurn> {
        val echoed = raw.mapNotNullTo(mutableSetOf()) { e -> e.turnId?.takeIf { e.type == "user" } }
        // A message the listing holds is drawn from the listing, with its translation state, not from the send's own drawing.
        val held = heldTurns().mapTo(mutableSetOf()) { it.turnId }
        return sent.filter { it.turnId == null || (it.turnId !in echoed && it.turnId !in held) }
    }

    private fun heldTurns(): List<GuestOwnTurn> = GuestHeldTurns.held(ownTurns)

    /** The head's queued messages still to draw: not one whose echo is read, nor one of the guest's own — sent from this view or on
     *  their own list, which draw it themselves (web `othersQueued`). */
    private fun othersQueued(): List<GuestQueuedMessage> = GuestQueuedMessages.others(listedQueued, raw,
        own = sent.mapNotNull { it.turnId } + ownTurns.map { it.turnId }, myName = myName)

    /** A held message sits after every real event and before every drawn send, in the order the door lists them. */
    private fun heldSeq(turn: GuestOwnTurn) = SENTINEL_SEQ - DRAWN_SEQS - HELD_SEQS + heldTurns().indexOf(turn)

    private fun heldLines(): Map<Long, GuestOwnTurn> = heldTurns().associateBy(::heldSeq)

    private fun drawnSeq(turn: SentTurn) = SENTINEL_SEQ - DRAWN_SEQS + turn.key

    /** The queue's line for each drawn message the server queued or steered: none before it answers, nor for one that started a turn. */
    private fun queuedLines(): Map<Long, GuestQueuedTurn> = waiting().mapNotNull { turn ->
        val turnId = turn.turnId ?: return@mapNotNull null
        if (turn.placement != "queued" && turn.placement != "steer") return@mapNotNull null
        drawnSeq(turn) to GuestQueuedTurn(turnId, steer = turn.placement == "steer")
    }.toMap()

    private fun publish() = mutable.update { it.copy(events = shown(), queued = queuedLines(), held = heldLines()) }

    private fun gone(failure: Throwable) = failure is ApiError && failure.status == 404

    /** The root, when nothing has read it yet. */
    suspend fun load() {
        if (mutable.value.loaded || mutable.value.gone) return
        try { seed(api.guestSession(handle, id)) }
        catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) {
            if (gone(failure)) mutable.update { it.copy(gone = true) }
            else mutable.update { it.copy(error = failure.message ?: GuestCopy.COULD_NOT_LOAD) }
        }
    }

    /** Asks for the root again after a failed first read. */
    fun retryLoad() = mutable.update { it.copy(error = null) }

    /** Follows the conversation until cancelled (the page leaving, or its Activity stopping), over the guest stream while it can be
     *  opened and by polling once it cannot. Started again, it opens the stream again (or reads at once). */
    suspend fun follow() {
        load()
        if (!mutable.value.loaded) return
        // What is held for its translation is known from the first read, whichever way the conversation is followed after.
        readOwnTurns()
        if (stream != null && streamed(stream)) return
        var wait: Long? = if (followed || expecting) 0 else GuestFollow.delay(mutable.value.state, moved = false, expecting = expecting)
        followed = true
        while (!mutable.value.gone) {
            val current = wait
            if (current == null) kick.receive() else if (current > 0) withTimeoutOrNull(current) { kick.receive() }
            wait = read()
        }
    }

    /**
     * Follows over the guest stream from the newest seq read, reconnecting from there when it drops or the server ends it. True once
     * the conversation is no longer shared; false when a stream could not be opened (a refusal, a server without the route, no
     * network), so polling takes over. Frames are handled on the caller's dispatcher, as the sends that share this state are.
     */
    private suspend fun streamed(stream: GuestStream): Boolean {
        val here = currentCoroutineContext()[ContinuationInterceptor] ?: EmptyCoroutineContext
        while (!mutable.value.gone) {
            var opened = false
            var failed = false
            try {
                stream.open(id, after, onOpen = {
                    // The server sends the turn's whole prefix again on each connect: a draft from the last one would double it.
                    withContext(here) { opened = true; mutable.update { it.copy(textDrafts = emptyMap(), thinkingDrafts = emptyMap(), thinkingStartedTs = emptyMap()) } }
                    // The list is read once the stream is open, and again on each `guest_turns_changed` it sends.
                    scope.launch { readOwnTurns() }
                }, onFrame = { frame -> withContext(here) { frame(frame) } })
            } catch (cancel: CancellationException) { throw cancel }
            catch (_: Gone) { break }
            catch (_: Resync) {
                failed = true
                try { reseed() } catch (cancel: CancellationException) { throw cancel }
                catch (failure: Exception) { if (gone(failure)) mutable.update { it.copy(gone = true) } }
            } catch (_: Exception) {
                if (!opened) return mutable.value.gone
                failed = true
            } finally { mutable.update { it.copy(textDrafts = emptyMap(), thinkingDrafts = emptyMap(), thinkingStartedTs = emptyMap()) } }
            if (mutable.value.gone) break
            delay(reconnect.delayMs(failed))
        }
        return true
    }

    /** The newest page again, for a stream whose gap was too long to replay: what was read before is dropped for it. */
    private suspend fun reseed() {
        val root = api.guestSession(handle, id)
        raw = emptyList()
        seed(root)
    }

    /** One frame of the guest stream. */
    private fun frame(frame: SseFrame) {
        val event = try { RunEvent.decode(frame) } catch (_: Exception) { return }
        when (event.type) {
            "ping" -> return
            "resync" -> throw Resync()
            "guest_turns_changed" -> scope.launch { readOwnTurns() }
            "gone" -> { mutable.update { it.copy(gone = true) }; throw Gone() }
            "head" -> {
                val (title, state) = GuestWire.head(event.fields)
                if (state.live) expecting = false
                listedQueued = GuestWire.queued(event.fields)
                mutable.update { view ->
                    view.copy(state = state, events = shown(), title = title ?: view.title, permissionMode = state.permissionMode ?: view.permissionMode,
                        textDrafts = if (state.live) view.textDrafts else emptyMap(),
                        thinkingDrafts = if (state.live) view.thinkingDrafts else emptyMap(),
                        thinkingStartedTs = if (state.live) view.thinkingStartedTs else emptyMap())
                }
            }
            "text_delta", "thinking_delta" -> {
                val parent = event.fields.string("parentToolUseId") ?: ""
                val text = event.fields.string("delta") ?: event.fields.string("text") ?: ""
                mutable.update { view ->
                    if (event.type == "text_delta") view.copy(textDrafts = view.textDrafts + (parent to view.textDrafts[parent].orEmpty() + text))
                    else {
                        val started = if (parent !in view.thinkingDrafts && !event.ts.isNullOrBlank()) view.thinkingStartedTs + (parent to event.ts) else view.thinkingStartedTs
                        view.copy(thinkingDrafts = view.thinkingDrafts + (parent to view.thinkingDrafts[parent].orEmpty() + text),
                            thinkingStartedTs = started)
                    }
                }
            }
            else -> {
                if (!event.durable || raw.any { it.seq == event.seq }) return
                raw = merge(raw, listOf(event))
                after = maxOf(after, event.seq)
                if (event.type == "user") event.turnId?.let(awaitingEcho::remove)
                val parent = event.fields.string("parentToolUseId") ?: ""
                mutable.update { view ->
                    // A block read in full replaces the draft it was typed out as, as the owner's reader's Transcript.apply does.
                    when (event.type) {
                        "assistant" -> view.copy(textDrafts = view.textDrafts - parent)
                        "thinking" -> view.copy(thinkingDrafts = view.thinkingDrafts - parent, thinkingStartedTs = view.thinkingStartedTs - parent)
                        "tool_use" -> view.copy(textDrafts = view.textDrafts - parent, thinkingDrafts = view.thinkingDrafts - parent,
                            thinkingStartedTs = view.thinkingStartedTs - parent)
                        "user", "turn_end", "interrupt", "result" -> view.copy(textDrafts = emptyMap(), thinkingDrafts = emptyMap(),
                            thinkingStartedTs = emptyMap())
                        else -> view
                    }.copy(events = shown(), queued = queuedLines(), held = heldLines())
                }
            }
        }
        reconnect.healthy()
    }

    private fun kotlinx.serialization.json.JsonObject.string(key: String): String? =
        (get(key) as? kotlinx.serialization.json.JsonPrimitive)?.contentOrNull

    /** One follow read; the wait before the next, or null to wait for a send. */
    private suspend fun read(): Long? = try {
        readOwnTurns()
        val answer = api.guestEventsAfter(handle, id, after)
        val added = answer.events.filter { it.seq > after }
        if (added.isNotEmpty()) { raw = merge(raw, added); after = added.last().seq }
        added.forEach { e -> if (e.type == "user") e.turnId?.let(awaitingEcho::remove) }
        val now = clock()
        awaitingEcho.values.removeAll { until -> until <= now }
        if (answer.state.live) expecting = false
        listedQueued = answer.queued
        mutable.update { it.copy(state = answer.state, title = answer.title ?: it.title,
            permissionMode = answer.state.permissionMode ?: it.permissionMode, events = shown(), queued = queuedLines(), held = heldLines()) }
        val next = if (answer.after != null) 0 else GuestFollow.delay(answer.state, added.isNotEmpty(), expecting)
        if (awaitingEcho.isNotEmpty()) minOf(next ?: ECHO_MS, ECHO_MS) else next
    } catch (cancel: CancellationException) { throw cancel }
    catch (failure: Exception) {
        if (gone(failure)) { mutable.update { it.copy(gone = true) }; null } else GuestFollow.WORKING_MS
    }

    /** The page just older than the oldest event shown. */
    fun older() {
        val view = mutable.value
        val before = raw.firstOrNull()?.seq ?: return
        if (!view.hasOlder || view.loadingOlder) return
        mutable.update { it.copy(loadingOlder = true) }
        scope.launch {
            try {
                val page = api.guestEventsBefore(handle, id, before)
                raw = merge(page.events, raw)
                mutable.update { it.copy(hasOlder = page.hasMore && page.events.isNotEmpty()) }
                publish()
            } catch (cancel: CancellationException) { throw cancel }
            catch (failure: Exception) { if (gone(failure)) mutable.update { it.copy(gone = true) } }
            finally { mutable.update { it.copy(loadingOlder = false) } }
        }
    }

    /** One event whole, for a card that came back `truncated`. */
    suspend fun full(seq: Long): RunEvent = api.guestEventFull(handle, id, seq)

    fun edit(text: String) {
        if (text != recalled) { recallIndex = -1; recalled = null }
        mutable.update { it.copy(draft = text, sendError = null) }
    }

    // ↑ / ↓ recall of the guest's OWN earlier messages (D1, web `recallHistory`): what the shared transcript reads as theirs, then what
    // this view sent, oldest first — never the owner's or another guest's words.
    private var recallIndex = -1
    private var recallDraft = ""
    private var recalled: String? = null

    /** The guest's own earlier messages, oldest first, a repeat kept once. */
    fun recallHistory(): List<String> {
        val out = mutableListOf<String>()
        fun append(text: String?) { val t = text?.trim().orEmpty(); if (t.isNotEmpty() && out.lastOrNull() != t) out += t }
        GuestTranscript.ownMessages(raw, myName).forEach { e ->
            val from = e.fields["externalSender"] as? kotlinx.serialization.json.JsonObject
            if (e.type == "user" && (from?.get("source") as? JsonPrimitive)?.contentOrNull == GuestTranscript.READER_SOURCE) {
                val translation = e.fields["translation"] as? kotlinx.serialization.json.JsonObject
                append((translation?.get("original") as? JsonPrimitive)?.contentOrNull ?: (e.fields["text"] as? JsonPrimitive)?.contentOrNull)
            }
        }
        // What this view sent that the transcript does not hold yet (an echo already read is not listed twice).
        val read = out.toSet()
        sentHistory.filterNot { it in read }.forEach(::append)
        return out
    }
    private val sentHistory = mutableListOf<String>()

    /** ↑ ([older]) or ↓ in the box: the next of the guest's own earlier messages, or the draft back past the newest. False when there is
     * nothing to move to, so the key does what it would otherwise. */
    fun recall(older: Boolean): Boolean {
        val history = recallHistory()
        if (history.isEmpty()) return false
        val next = when {
            older && recallIndex == -1 -> history.lastIndex
            older -> (recallIndex - 1).takeIf { it >= 0 } ?: return false
            recallIndex == -1 -> return false
            else -> recallIndex + 1
        }
        if (recallIndex == -1) recallDraft = mutable.value.draft
        val text = if (next > history.lastIndex) recallDraft else history[next]
        recallIndex = if (next > history.lastIndex) -1 else next
        recalled = text.takeIf { recallIndex != -1 }
        mutable.update { it.copy(draft = text, sendError = null) }
        return true
    }

    /** Quote a message from the conversation into the next send (web `onReplyMessage`). */
    fun reply(quote: GuestReply) { if (quote.text.isNotBlank()) mutable.update { it.copy(replyTo = quote) } }

    fun cancelReply() = mutable.update { it.copy(replyTo = null) }

    // ✦ Optimize through the guest door (D1, D4): the owner composer's PromptOptimizerState, its request the guest route. A 404 closes it
    // and is the not-shared state; a 429 says the day's limit is reached.
    private var optimizeJob: Job? = null
    private fun optimizer(change: (PromptOptimizerState) -> PromptOptimizerState) = mutable.update { it.copy(optimizer = change(it.optimizer)) }

    /** ✦ pressed: the draft goes to the guest door. Pressed while busy, it cancels. Nothing in the box changes until Use. */
    fun optimize() {
        val view = mutable.value
        if (view.optimizer.isOptimizing) { cancelOptimize(); return }
        val draft = view.draft
        val trimmed = draft.trim()
        if (trimmed.isEmpty() || view.gone) return
        mutable.update { it.copy(optimizerLimit = null) }
        optimizer { it.start(draft) }
        optimizeJob?.cancel()
        optimizeJob = scope.launch {
            try {
                val result = api.optimizeGuestPrompt(handle, id, trimmed.take(PromptOptimizer.MAX_DRAFT_CHARS))
                optimizer { it.succeeded(result) }
            } catch (cancel: CancellationException) { throw cancel }
            catch (failure: Exception) {
                when {
                    gone(failure) -> mutable.update { it.copy(optimizer = it.optimizer.cancel(), gone = true) }
                    failure is ApiError && (failure.code == GuestCopy.OPTIMIZER_DAILY_LIMIT_CODE || failure.status == 429) ->
                        mutable.update { it.copy(optimizer = it.optimizer.cancel(),
                            optimizerLimit = failure.messages.firstOrNull()?.trim()?.takeIf(String::isNotEmpty) ?: GuestCopy.OPTIMIZER_DAILY_LIMIT) }
                    else -> optimizer { it.failedNow() }
                }
            }
        }
    }

    fun cancelOptimize() { optimizeJob?.cancel(); optimizeJob = null; optimizer { it.cancel() } }

    fun retryOptimize() { optimizer { it.dismiss() }; optimize() }

    /** × on the card, the failure line or the limit line: it goes, the draft stays. */
    fun dismissOptimization() = mutable.update { it.copy(optimizer = it.optimizer.dismiss(), optimizerLimit = null) }

    fun toggleOptimizationGloss() = optimizer { it.toggleGloss() }

    /** Use, or Edit, then use: the suggestion replaces the draft's words. */
    fun useOptimization() {
        val text = mutable.value.optimizer.suggestion?.insertText ?: return
        val current = mutable.value.draft
        optimizer { it.use(current) }
        edit(text)
    }

    /** Undo after Use: the guest's own draft comes back. */
    fun undoOptimization() {
        val o = mutable.value.optimizer
        val current = mutable.value.draft
        val draft = o.undoDraft?.takeIf { o.offersUndo(current) } ?: return
        optimizer { it.undo(current) }
        edit(draft)
    }

    fun forgetOptimizationUndo() = optimizer { it.forgetUndo() }

    /** Stages an image for the next message and uploads it at once. One the door would refuse — not PNG, JPEG, WebP or GIF, or over
     * 5 MB — is not staged: the line under the box says why. */
    fun attach(name: String, mime: String, bytes: ByteArray) {
        if (mutable.value.sending || mutable.value.gone) return
        GuestImages.rejection(mime, bytes.size)?.let { refusal -> mutable.update { it.copy(sendError = refusal) }; return }
        val image = GuestImage(UUID.randomUUID().toString(), name, mime, bytes.size)
        imageBytes[image.id] = bytes
        mutable.update { it.copy(images = it.images + image, sendError = null) }
        val upload = scope.launch(start = CoroutineStart.LAZY) {
            try {
                val attachmentId = api.uploadGuestAttachment(handle, id, name, mime, bytes)
                onImageUploaded(attachmentId, bytes)
                staged(image.id) { it.copy(attachmentId = attachmentId) }
            } catch (cancel: CancellationException) { throw cancel }
            catch (failure: Exception) {
                if (gone(failure)) mutable.update { it.copy(gone = true) }
                else staged(image.id) {
                    it.copy(error = (failure as? ApiError)?.messages?.firstOrNull() ?: failure.message ?: "Upload failed")
                }
            } finally { uploads.remove(image.id) }
        }
        uploads[image.id] = upload
        upload.start()
    }

    private fun staged(imageId: String, change: (GuestImage) -> GuestImage) =
        mutable.update { view -> view.copy(images = view.images.map { if (it.id == imageId) change(it) else it }) }

    /** An image that could not be read on this device: the line under the box says why. */
    fun refuse(message: String) = mutable.update { it.copy(sendError = message) }

    /** Takes a staged image out of the next message, its upload stopped if it is still running. */
    fun removeImage(imageId: String) {
        if (mutable.value.sending) return
        uploads.remove(imageId)?.cancel()
        imageBytes.remove(imageId)
        mutable.update { view -> view.copy(images = view.images.filterNot { it.id == imageId }) }
    }

    /** A staged image's own bytes, for its preview. */
    fun imageBytes(imageId: String): ByteArray? = imageBytes[imageId]

    /** Sends the draft and the staged images as a turn of the owner's session — once every upload still running has finished — then
     * asks at once for its echo and the run it started. A quoted message goes ahead of the words; an unedited ✦ draft carries the
     * optimizer's agent-language prompt (D2); [queueForNextTurn] is Send held while a turn runs. */
    fun send(queueForNextTurn: Boolean = false) {
        val view = mutable.value
        val typed = view.draft.trim()
        if (!view.canSend || (typed.isEmpty() && view.images.isEmpty())) return
        val quote = view.replyTo
        val content = quote?.let { GuestCopy.quoted(it.text, typed) } ?: typed
        val optimized = view.optimizer
        val optimizedTranslation = optimized.optimizedTranslation(typed)?.let { t -> quote?.let { GuestCopy.quoted(it.text, t) } ?: t }
        // Send never waits for the optimizer: a press still out, or a card still open, goes.
        optimizeJob?.cancel(); optimizeJob = null
        if (typed.isNotEmpty() && sentHistory.lastOrNull() != typed) sentHistory += typed
        recallIndex = -1; recalled = null
        // Drawn the moment it is sent: the composer empties and the words sit in the conversation while the send is on its way.
        val key = ++sentCount
        if (content.isNotEmpty()) sent = sent + SentTurn(key, null, content, Instant.ofEpochMilli(clock()).toString())
        mutable.update { it.copy(sending = true, sendError = null, draft = "", replyTo = null, optimizer = PromptOptimizerState(),
            optimizerLimit = null, events = shown(), queued = queuedLines(), held = heldLines()) }
        scope.launch {
            try {
                while (uploads.isNotEmpty()) uploads.values.toList().joinAll()
                if (mutable.value.gone) return@launch
                val images = mutable.value.images
                check(images.all { it.attachmentId != null }) { GuestImages.FAILED_UPLOADS }
                val accepted = api.sendGuestTurn(handle, id, newTurnId(), content, images.mapNotNull { it.attachmentId },
                    nextTurn = queueForNextTurn, optimizedTranslation = optimizedTranslation)
                expecting = true
                images.forEach { imageBytes.remove(it.id) }
                mutable.update { view -> view.copy(images = view.images.filterNot { it in images }) }
                accepted.turnId?.let { awaitingEcho[it] = clock() + ECHO_FOR_MS }
                sent = sent.map { if (it.key == key) SentTurn(key, accepted.turnId, it.text, it.ts, accepted.placement) else it }
                publish()
                readOwnTurns()
                kick.trySend(Unit)
            } catch (cancel: CancellationException) { throw cancel }
            catch (failure: Exception) {
                // Not sent: the bubble goes, and the words go back to the composer unless something new was typed meanwhile — with
                // the quote, and the ✦ draft's translation while the words are still those.
                sent = sent.filterNot { it.key == key }
                mutable.update { now ->
                    val back = now.draft.isBlank()
                    now.copy(events = shown(), queued = queuedLines(), held = heldLines(), draft = if (back) typed else now.draft,
                        replyTo = now.replyTo ?: quote, optimizer = if (back && optimizedTranslation != null) optimized else now.optimizer)
                }
                if (gone(failure)) mutable.update { it.copy(gone = true) }
                else mutable.update { it.copy(sendError = (failure as? ApiError)?.messages?.firstOrNull() ?: failure.message) }
            } finally { mutable.update { it.copy(sending = false) } }
        }
    }

    /** Takes back a message still on the queue: it leaves the conversation and its words go back to the composer, unless something
     *  new was typed meanwhile. One the runner took first stays, with the server's word why under the box (web `cancelQueued`). */
    fun cancelQueued(turnId: String) {
        val turn = sent.firstOrNull { it.turnId == turnId } ?: return
        mutable.update { it.copy(sendError = null) }
        scope.launch {
            try {
                api.cancelGuestTurn(handle, id, turnId)
                sent = sent.filterNot { it.key == turn.key }
                mutable.update { it.copy(events = shown(), queued = queuedLines(), held = heldLines(), draft = it.draft.ifBlank { turn.text }) }
            } catch (cancel: CancellationException) { throw cancel }
            catch (failure: Exception) {
                if (gone(failure)) mutable.update { it.copy(gone = true) }
                else mutable.update { it.copy(sendError = (failure as? ApiError)?.messages?.firstOrNull() ?: failure.message) }
            }
        }
    }

    /** Steer on the guest's own queued message: sent into the turn running now (web `steerQueued`). A refusal leaves it queued, with
     * why under the box. */
    fun steerQueued(turnId: String) {
        if (turnId in mutable.value.steering || sent.none { it.turnId == turnId }) return
        mutable.update { it.copy(sendError = null, steering = it.steering + turnId) }
        scope.launch {
            try {
                val answer = api.steerGuestTurn(handle, id, turnId)
                sent = sent.map { if (it.turnId == turnId) SentTurn(it.key, it.turnId, it.text, it.ts, answer.placement ?: "steer") else it }
                awaitingEcho[turnId] = clock() + ECHO_FOR_MS
                publish()
                readOwnTurns()
                kick.trySend(Unit)
            } catch (cancel: CancellationException) { throw cancel }
            catch (failure: Exception) {
                when {
                    gone(failure) -> mutable.update { it.copy(gone = true) }
                    failure is ApiError && failure.status == 409 && failure.code == "CURRENT_WORK_UNAVAILABLE" -> {
                        val reason = ((failure.body as? kotlinx.serialization.json.JsonObject)?.get("reason") as? JsonPrimitive)?.contentOrNull
                        mutable.update { it.copy(sendError = if (reason == "STEER_UNSUPPORTED") GuestCopy.STEER_UNSUPPORTED else GuestCopy.TURN_OVER) }
                    }
                    else -> mutable.update { it.copy(sendError = (failure as? ApiError)?.messages?.firstOrNull() ?: failure.message) }
                }
            } finally { mutable.update { it.copy(steering = it.steering - turnId) } }
        }
    }

    /** The caller's own not-delivered messages, read again: after a send, a press, the stream's `guest_turns_changed` and every poll. A
     *  failed read leaves what is drawn as it is; the next nudge asks again. */
    private suspend fun readOwnTurns() {
        try {
            val turns = api.guestTurns(handle, id)
            if (turns == ownTurns) return
            ownTurns = turns
            publish()
        } catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { if (gone(failure)) mutable.update { it.copy(gone = true) } }
    }

    /** Retry on a held message whose translation failed (FAILED → TRANSLATING), through the guest door. */
    fun retryHeld(turnId: String) = press(turnId, "Retry") { api.retryGuestTurnTranslation(handle, id, turnId) }

    /** Send as written on a held message: delivered untranslated, through the guest door. */
    fun sendHeldAsWritten(turnId: String) = press(turnId, "Send as written") { api.sendGuestTurnAsWritten(handle, id, turnId) }

    /** One press on a held message: once at a time, the door's answer read back so the bubble wears the server's state, and a refusal
     *  said under the composer. */
    private fun press(turnId: String, verb: String, ask: suspend () -> GuestTranslationAnswer) {
        if (!pressed.add(turnId)) return
        mutable.update { it.copy(sendError = null) }
        scope.launch {
            try {
                val answer = ask()
                ownTurns = ownTurns.map { if (it.turnId == turnId) it.copy(translation = answer.translation) else it }
                publish()
                readOwnTurns()
            } catch (cancel: CancellationException) { throw cancel }
            catch (failure: Exception) {
                if (gone(failure)) mutable.update { it.copy(gone = true) }
                else mutable.update { it.copy(sendError = "$verb failed — ${(failure as? ApiError)?.messages?.firstOrNull() ?: failure.message ?: "try again"}.") }
            } finally { pressed.remove(turnId) }
        }
    }

    /** Cancel on a held message: the guest door withdraws it, it leaves the conversation and the words the guest wrote go back to the
     *  composer, unless something new was typed meanwhile. */
    fun cancelHeld(turnId: String) {
        val turn = ownTurns.firstOrNull { it.turnId == turnId } ?: return
        mutable.update { it.copy(sendError = null) }
        scope.launch {
            try {
                api.cancelGuestTurn(handle, id, turnId)
                ownTurns = ownTurns.filterNot { it.turnId == turnId }
                mutable.update { it.copy(events = shown(), queued = queuedLines(), held = heldLines(), draft = it.draft.ifBlank { GuestHeldTurns.cancelWords(turn) }) }
            } catch (cancel: CancellationException) { throw cancel }
            catch (failure: Exception) {
                if (gone(failure)) mutable.update { it.copy(gone = true) }
                else mutable.update { it.copy(sendError = (failure as? ApiError)?.messages?.firstOrNull() ?: failure.message) }
            }
        }
    }

    internal companion object {
        /** The seqs a held message takes below the drawn sends'. */
        const val HELD_SEQS = 1_000L
        /** The seqs someone else's queued message takes: below the held ones, after every real event. */
        val OTHERS_QUEUED_SEQS = (SENTINEL_SEQ - DRAWN_SEQS - 2 * HELD_SEQS).let { it until it + HELD_SEQS }
        /** How soon it asks again while a message it sent has not come back from the runner: written a moment after the send is
         *  accepted, it was otherwise seen only at the next 4 s read. */
        const val ECHO_MS = 500L
        /** How long it asks that often. A message behind a running turn is echoed only when its turn starts, which can be minutes. */
        const val ECHO_FOR_MS = 10_000L
        /** The seqs below [SENTINEL_SEQ] a drawn message takes, one per message this view sent: far above any session's real events. */
        const val DRAWN_SEQS = 1_000_000_000L
        fun merge(a: List<RunEvent>, b: List<RunEvent>) = (a + b).associateBy { it.seq }.values.sortedBy { it.seq }
    }
}

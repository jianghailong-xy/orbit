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
    /** The queue's line under each message this view sent that the runner has not taken yet, by the seq its bubble is drawn at (web
     *  `QueuedTurnMeta`): queued behind the running turn, which may take minutes and can be cancelled, or on its way into it. */
    val queued: Map<Long, GuestQueuedTurn> = emptyMap(),
    /** The guest's own messages held for their translation (TRANSLATING or FAILED), by the seq their bubble is drawn at: the owner's
     *  chip or failure line under them, with Retry, Send as written and Cancel (board docs/mocks/guest-held-message, frames 5–6). */
    val held: Map<Long, GuestOwnTurn> = emptyMap(),
) {
    /** An image is still on its way to the door: a send waits for it. */
    val uploading: Boolean get() = images.any { it.uploading }
    /** Words, images or both, and no message already on its way. */
    val canSend: Boolean get() = (draft.isNotBlank() || images.isNotEmpty()) && !sending && !gone
}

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
        mutable.update { it.copy(loaded = true, error = null, title = root.title, ownerName = root.ownerName, state = root.state,
            events = shown(), queued = queuedLines(), held = heldLines(), hasOlder = root.hasMore && raw.isNotEmpty()) }
    }

    /** The door's events, the reader's own read as theirs, and below them what this view sent that is not echoed yet. A drawn
     *  message's seq sits just under [SENTINEL_SEQ]: after every real event, and never one a real event can take. */
    private fun shown(): List<RunEvent> {
        val read = GuestTranscript.ownMessages(raw, myName)
        return read + heldTurns().map { turn -> GuestHeldTurns.event(turn, heldSeq(turn)) } + waiting().map { turn ->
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
                mutable.update { view ->
                    view.copy(state = state, title = title ?: view.title,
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
        mutable.update { it.copy(state = answer.state, title = answer.title ?: it.title, events = shown(), queued = queuedLines(), held = heldLines()) }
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

    fun edit(text: String) = mutable.update { it.copy(draft = text, sendError = null) }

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
     * asks at once for its echo and the run it started. */
    fun send() {
        val content = mutable.value.draft.trim()
        if (!mutable.value.canSend || (content.isEmpty() && mutable.value.images.isEmpty())) return
        // Drawn the moment it is sent: the composer empties and the words sit in the conversation while the send is on its way.
        val key = ++sentCount
        if (content.isNotEmpty()) sent = sent + SentTurn(key, null, content, Instant.ofEpochMilli(clock()).toString())
        mutable.update { it.copy(sending = true, sendError = null, draft = "", events = shown(), queued = queuedLines(), held = heldLines()) }
        scope.launch {
            try {
                while (uploads.isNotEmpty()) uploads.values.toList().joinAll()
                if (mutable.value.gone) return@launch
                val images = mutable.value.images
                check(images.all { it.attachmentId != null }) { GuestImages.FAILED_UPLOADS }
                val accepted = api.sendGuestTurn(handle, id, newTurnId(), content, images.mapNotNull { it.attachmentId })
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
                // Not sent: the bubble goes, and the words go back to the composer unless something new was typed meanwhile.
                sent = sent.filterNot { it.key == key }
                mutable.update { it.copy(events = shown(), queued = queuedLines(), held = heldLines(), draft = it.draft.ifBlank { content }) }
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

    private companion object {
        /** The seqs a held message takes below the drawn sends'. */
        const val HELD_SEQS = 1_000L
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

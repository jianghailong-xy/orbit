package io.orbitd.android.core.guests

import io.orbitd.android.core.auth.AuthSession
import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.promptoptimizer.PromptOptimization
import io.orbitd.android.core.promptoptimizer.PromptOptimizer
import io.orbitd.android.core.protocol.SessionFacts
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.core.realtime.SseFrame
import io.orbitd.android.core.translation.Translation
import io.orbitd.android.directory.SessionDisplay
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.add
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.RequestBody.Companion.toRequestBody
import okio.Buffer

// The guest's side of session guests (docs/session-guests-design.md §4, §7): Shared with me and the guest door, as OrbitKit's
// SessionGuests.swift reads them. Every head field is optional on the wire: an older or newer control plane missing one must not fail
// the read.

/** One row of the guest's Shared with me (`GET /guest-sessions`), `@orbit/shared`'s `GuestSessionSummary`. */
data class GuestSessionSummary(
    val id: String,
    val title: String,
    val ownerName: String,
    val status: String? = null,
    val sessionState: String? = null,
    val lifecycleState: String? = null,
    val addedAt: String = "",
    val lastTurnAt: String? = null,
    val facts: JsonObject = JsonObject(emptyMap()),
) {
    /** How the session stands, read from the row's own fields the way the guest view reads its head. */
    val state: GuestState get() = GuestState(runStatus = status, sessionState = sessionState, lifecycleState = lifecycleState,
        phase = SessionFacts.phase(facts), released = SessionFacts.released(facts), lastTurnOutcome = SessionFacts.lastTurnOutcome(facts),
        waitingOn = SessionFacts.waitingOn(facts), endReason = SessionFacts.endReason(facts), workFinished = SessionFacts.workFinished(facts),
        activity = SessionDisplay.facts(facts).activity, pendingApprovals = SessionDisplay.facts(facts).pendingApprovals,
        runningBgCount = SessionDisplay.facts(facts).runningBgCount)
}

/** The head fields the guest door answers beside its events, and whether the agent waits on its owner. */
data class GuestState(
    val runState: String? = null,
    val runStatus: String? = null,
    val sessionState: String? = null,
    val lifecycleState: String? = null,
    val waitingOnOwner: Boolean = false,
    // The session facts (contracts/session-state.contract.json); null from an older server or a word this build does not know.
    val phase: String? = null,
    val released: Boolean? = null,
    val lastTurnOutcome: String? = null,
    val waitingOn: String? = null,
    val endReason: String? = null,
    val workFinished: Boolean? = null,
    // What a mark reads beside the facts, where the payload sends it.
    val activity: String? = null,
    val pendingApprovals: Int = 0,
    val runningBgCount: Int = 0,
    /** The session's permission mode as its owner set it (D3), for the composer's read-only limits line; null from an older server or
     *  a head that does not say. */
    val permissionMode: String? = null,
)

/** The guest view's root (`GET /guest-sessions/:id`): who shared it, how it stands, the newest page of its transcript, and the messages
 * still waiting to be delivered ([queued]; none from an older server). */
data class GuestSession(val title: String, val ownerName: String, val state: GuestState, val events: List<RunEvent>, val hasMore: Boolean,
    val queued: List<GuestQueuedMessage> = emptyList())

/** What `events?after=` answers: the head as it stands now, the events newer than the seq asked after, `after` — where the rest
 * start, null once these reach the newest — and the messages still waiting to be delivered. */
data class GuestSessionNow(val title: String?, val state: GuestState, val events: List<RunEvent>, val after: Long?,
    val queued: List<GuestQueuedMessage> = emptyList())

/** One image on a message still waiting to be delivered. */
data class GuestQueuedAttachment(val id: String, val mimeType: String)

/** A message the runner has not taken yet, as the guest door's head lists it (`queued`, `@orbit/shared`'s `GuestQueuedMessage`): the
 * owner's, or an outsider's other than a guest ([externalSender]). Until a runner takes it there is no transcript event, and a session
 * whose opening is still queued would otherwise open blank. [externalSender] and [translation] are kept as the wire sends them, so the
 * drawn bubble carries what its echo will. */
data class GuestQueuedMessage(val turnId: String, val content: String, val createdAt: String, val attachments: List<GuestQueuedAttachment>,
    val externalSender: JsonObject? = null, val translation: JsonObject? = null)

/** An older page of the guest's transcript (`events?before=`). */
data class GuestEventPage(val events: List<RunEvent>, val hasMore: Boolean)

/** What a guest's message answers: its turn, whether it restarted an ended session, and where the server put it — `queued` behind the
 * running turn, `steer` into it, or `accepted` to start one (null from a server that does not say). */
data class GuestTurnAccepted(val turnId: String?, val revived: Boolean, val placement: String? = null)

/** One image on a listed message of the guest's own. */
data class GuestOwnAttachment(val id: String, val mime: String)

/** One of the guest's own messages not delivered yet (`GET /guest-sessions/:id/turns`, `@orbit/shared`'s `GuestQueuedTurn`): queued, or
 * held for its translation (TRANSLATING / FAILED). Only the caller's own are listed. A [translation] this build does not know reads
 * as none, so it is a message with no state, never a list that fails. */
data class GuestOwnTurn(val turnId: String, val kind: String, val content: String, val attachments: List<GuestOwnAttachment>,
    val translation: Translation.Turn?, val createdAt: String) {
    /** Waiting on its translation, so not delivered: the "Translating…" chip or the failure line. */
    val held: Boolean get() = translation?.held == true
}

/** What Retry and Send as written answer: the turn, and where its translation stands now. */
data class GuestTranslationAnswer(val turnId: String, val translation: Translation.Turn?)

/** Reads the door's answers field by field, so a missing or mistyped field is a default, never a failed read. */
object GuestWire {
    private fun JsonObject.string(key: String): String? = (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    private fun JsonObject.bool(key: String): Boolean? = (get(key) as? JsonPrimitive)?.booleanOrNull
    private fun JsonObject.long(key: String): Long? = (get(key) as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull

    private fun root(bytes: ByteArray): JsonObject = Wire.decode(bytes, JsonObject.serializer())

    private fun events(obj: JsonObject): List<RunEvent> = (obj["events"] as? JsonArray).orEmpty().mapNotNull { event ->
        runCatching { Wire.json.decodeFromJsonElement(RunEvent.serializer(), event) }.getOrNull()
    }

    fun state(obj: JsonObject) = GuestState(
        runState = obj.string("runState"),
        runStatus = obj.string("runStatus") ?: obj.string("status"),
        sessionState = obj.string("sessionState"),
        lifecycleState = obj.string("lifecycleState") ?: obj.string("filingState"),
        waitingOnOwner = obj.bool("waitingOnOwner") ?: false,
        phase = SessionFacts.phase(obj), released = SessionFacts.released(obj), lastTurnOutcome = SessionFacts.lastTurnOutcome(obj),
        waitingOn = SessionFacts.waitingOn(obj), endReason = SessionFacts.endReason(obj), workFinished = SessionFacts.workFinished(obj),
        activity = SessionDisplay.facts(obj).activity, pendingApprovals = SessionDisplay.facts(obj).pendingApprovals,
        runningBgCount = SessionDisplay.facts(obj).runningBgCount,
        permissionMode = obj.string("permissionMode")?.takeIf { it.isNotEmpty() },
    )

    fun list(bytes: ByteArray): List<GuestSessionSummary> = (root(bytes)["sessions"] as? JsonArray).orEmpty()
        .filterIsInstance<JsonObject>().mapNotNull { row ->
            val id = row.string("id") ?: return@mapNotNull null
            GuestSessionSummary(id, row.string("title").orEmpty(), row.string("ownerName").orEmpty(), row.string("status"),
                row.string("sessionState"), row.string("lifecycleState"), row.string("addedAt").orEmpty(), row.string("lastTurnAt"), row)
        }

    fun session(bytes: ByteArray): GuestSession = root(bytes).let {
        GuestSession(it.string("title").orEmpty(), it.string("ownerName").orEmpty(), state(it), events(it), it.bool("hasMore") ?: false,
            queued(it))
    }

    fun now(bytes: ByteArray): GuestSessionNow = root(bytes).let {
        GuestSessionNow(it.string("title"), state(it), events(it), it.long("after"), queued(it))
    }

    /** The head's messages still waiting to be delivered; absent (an older server) or mistyped reads as none, and a row without a turn
     *  is skipped. */
    fun queued(obj: JsonObject): List<GuestQueuedMessage> = (obj["queued"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>()
        .mapNotNull { row ->
            val turnId = row.string("turnId") ?: return@mapNotNull null
            GuestQueuedMessage(turnId, row.string("content").orEmpty(), row.string("createdAt").orEmpty(),
                (row["attachments"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>().mapNotNull { a ->
                    a.string("id")?.let { GuestQueuedAttachment(it, a.string("mimeType").orEmpty()) }
                }, row["externalSender"] as? JsonObject, row["translation"] as? JsonObject)
        }

    fun page(bytes: ByteArray): GuestEventPage = root(bytes).let { GuestEventPage(events(it), it.bool("hasMore") ?: false) }

    /** A `head` frame's payload: the title, when it has one, and the state as `events?after=` states it. Its `queued` is [queued]. */
    fun head(obj: JsonObject): Pair<String?, GuestState> = obj.string("title") to state(obj)

    /** The caller's own not-delivered messages, oldest first; anything that is not a list reads as none. */
    fun turns(bytes: ByteArray): List<GuestOwnTurn> = (runCatching { Wire.decode(bytes, JsonArray.serializer()) }.getOrNull()).orEmpty()
        .filterIsInstance<JsonObject>().mapNotNull { row ->
            val turnId = row.string("turnId") ?: return@mapNotNull null
            GuestOwnTurn(turnId, row.string("kind") ?: "message", row.string("content").orEmpty(),
                (row["attachments"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>().mapNotNull { a ->
                    a.string("id")?.let { GuestOwnAttachment(it, a.string("mimeType").orEmpty()) }
                }, Translation.turn(row["translation"]), row.string("createdAt").orEmpty())
        }

    fun translationAnswer(bytes: ByteArray): GuestTranslationAnswer = root(bytes).let {
        GuestTranslationAnswer(it.string("turnId") ?: error("The door's answer has no turn."), Translation.turn(it["translation"]))
    }

    fun accepted(bytes: ByteArray): GuestTurnAccepted = root(bytes).let { GuestTurnAccepted(it.string("turnId"), it.bool("revived") ?: false, it.string("placement")) }
}

/** The largest payload a listed event carries before it comes back `truncated` (the reader's own `maxPayload`). */
const val GUEST_MAX_PAYLOAD = 2048

private fun guestPath(id: String, vararg rest: String) = listOf("guest-sessions", id) + rest

/** Shared with me: every session this account was invited to reply in. Web parity: `listGuestSessions`. */
suspend fun OrbitApi.guestSessions(handle: SessionHandle): List<GuestSessionSummary> =
    GuestWire.list(request(handle, ApiRequest(listOf("guest-sessions"))).body)

/** Leave a session shared with you: it leaves Shared with me, its guest door answers 404 after, and your messages still queued are
 * withdrawn. Web parity: `leaveGuestSession`. */
suspend fun OrbitApi.leaveGuestSession(handle: SessionHandle, id: String) {
    request(handle, ApiRequest(guestPath(id, "leave"), HttpMethod.POST)).requireSuccess()
}

/** The guest view's root: the head and the newest [limit] events. A 404 is "not shared with you" — removed, left, Trash and deleted
 * all read the same. Web parity: `getGuestSession`. */
suspend fun OrbitApi.guestSession(handle: SessionHandle, id: String, limit: Int = GuestFollow.TAIL_PAGE): GuestSession =
    GuestWire.session(request(handle, ApiRequest(guestPath(id),
        query = listOf("limit" to "$limit", "maxPayload" to "$GUEST_MAX_PAYLOAD"))).body)

/** What the conversation added since [after], and how it stands now. Web parity: `getGuestEventsAfter`. */
suspend fun OrbitApi.guestEventsAfter(handle: SessionHandle, id: String, after: Long, limit: Int = GuestFollow.PAGE_SIZE): GuestSessionNow =
    GuestWire.now(request(handle, ApiRequest(guestPath(id, "events"),
        query = listOf("after" to "$after", "limit" to "$limit", "maxPayload" to "$GUEST_MAX_PAYLOAD"))).body)

/** The page just older than [before]. Web parity: `getGuestEventPage`. */
suspend fun OrbitApi.guestEventsBefore(handle: SessionHandle, id: String, before: Long, limit: Int = GuestFollow.PAGE_SIZE): GuestEventPage =
    GuestWire.page(request(handle, ApiRequest(guestPath(id, "events"),
        query = listOf("before" to "$before", "limit" to "$limit", "maxPayload" to "$GUEST_MAX_PAYLOAD"))).body)

/** One event whole, for a card that came back `truncated`. Web parity: `getGuestEventFull`. */
suspend fun OrbitApi.guestEventFull(handle: SessionHandle, id: String, seq: Long): RunEvent =
    Wire.decode(request(handle, ApiRequest(guestPath(id, "events", "$seq"), maxResponseBytes = 40L * 1024 * 1024)).body, RunEvent.serializer())

/** One image a guest attaches to their next message (`POST /guest-sessions/:id/attachments`, one `file` part): its attachment id. Only
 * PNG, JPEG, WebP or GIF up to 5 MB ([GuestImages]); a 404 is "not shared with you", as on every guest route. Web parity:
 * `uploadGuestAttachment`. */
suspend fun OrbitApi.uploadGuestAttachment(handle: SessionHandle, id: String, name: String, mime: String, bytes: ByteArray): String {
    val multipart = MultipartBody.Builder().setType(MultipartBody.FORM)
        .addFormDataPart("file", name, bytes.toRequestBody(mime.toMediaType())).build()
    val encoded = Buffer().apply { multipart.writeTo(this) }.readByteArray()
    val answer = Wire.decode(request(handle, ApiRequest(guestPath(id, "attachments"), HttpMethod.POST, body = encoded,
        contentType = multipart.contentType().toString())).body, JsonObject.serializer())
    return (answer["id"] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull ?: error("Upload response has no attachment id.")
}

/** A guest's message — its words and the images attached to it ([attachmentIds], from [uploadGuestAttachment]), no mode, model or
 * effort (§5) — a turn of the owner's session, which restarts it when it has ended. [content] may be empty when images go with it.
 * [nextTurn] queues it behind the running turn (`intent: NEXT_TURN`, Send held), and [optimizedTranslation] is the ✦ prompt an
 * unedited optimized draft carries (D2), as on the owner's send. Web parity: `sendGuestTurn`. */
suspend fun OrbitApi.sendGuestTurn(handle: SessionHandle, id: String, clientTurnId: String, content: String,
    attachmentIds: List<String> = emptyList(), nextTurn: Boolean = false, optimizedTranslation: String? = null): GuestTurnAccepted =
    GuestWire.accepted(request(handle, ApiRequest(guestPath(id, "turns"), HttpMethod.POST,
        body = buildJsonObject {
            put("clientTurnId", clientTurnId); put("content", content)
            if (nextTurn) put("intent", "NEXT_TURN")
            if (attachmentIds.isNotEmpty()) putJsonArray("attachmentIds") { attachmentIds.forEach { add(it) } }
            optimizedTranslation?.let { put("optimizedTranslation", it) }
        }.toString().encodeToByteArray())).body)

/** Sends one of the guest's own queued messages into the turn running now. A 409 CURRENT_WORK_UNAVAILABLE leaves it queued. Web
 * parity: `steerGuestTurn`. */
suspend fun OrbitApi.steerGuestTurn(handle: SessionHandle, id: String, turnId: String): GuestTurnAccepted =
    GuestWire.accepted(request(handle, ApiRequest(guestPath(id, "turns", turnId, "steer"), HttpMethod.POST)).body)

/** A guest's ✦ Optimize (`POST /guest-sessions/:id/prompt-optimizations`): built only from the shared transcript's turns. Refusals throw:
 * 404 (no live invitation), 409 PROMPT_OPTIMIZER_OFF, 400, 429 PROMPT_OPTIMIZER_DAILY_LIMIT, 422. Web parity: `optimizeGuestPrompt`. */
suspend fun OrbitApi.optimizeGuestPrompt(handle: SessionHandle, id: String, draft: String): PromptOptimization =
    PromptOptimization.decode(Wire.json.parseToJsonElement(request(handle, ApiRequest(guestPath(id, "prompt-optimizations"), HttpMethod.POST,
        body = buildJsonObject { put("draft", draft) }.toString().encodeToByteArray(),
        readTimeoutSeconds = PromptOptimizer.READ_TIMEOUT_SECONDS)).body.decodeToString()))

/** Withdraws one of the guest's own messages still waiting in the queue (only before the runner picks it up). Web parity:
 * `cancelGuestTurn`. */
suspend fun OrbitApi.cancelGuestTurn(handle: SessionHandle, id: String, turnId: String) {
    request(handle, ApiRequest(guestPath(id, "turns", turnId), HttpMethod.DELETE)).requireSuccess()
}

/** The caller's own messages not delivered yet — queued, or held for their translation — oldest first. Web parity: `getGuestTurns`. */
suspend fun OrbitApi.guestTurns(handle: SessionHandle, id: String): List<GuestOwnTurn> =
    GuestWire.turns(request(handle, ApiRequest(guestPath(id, "turns"))).body)

/** Translates one of the guest's own held messages again (FAILED or lost TRANSLATING → TRANSLATING), as the owner's Retry does. Web
 * parity: `retryGuestTurnTranslation`. */
suspend fun OrbitApi.retryGuestTurnTranslation(handle: SessionHandle, id: String, turnId: String): GuestTranslationAnswer =
    GuestWire.translationAnswer(request(handle, ApiRequest(guestPath(id, "turns", turnId, "translation", "retry"), HttpMethod.POST)).body)

/** Delivers one of the guest's own held messages as they wrote it, untranslated (SENT_AS_WRITTEN), as the owner's Send as written
 * does. Web parity: `sendGuestTurnAsWritten`. */
suspend fun OrbitApi.sendGuestTurnAsWritten(handle: SessionHandle, id: String, turnId: String): GuestTranslationAnswer =
    GuestWire.translationAnswer(request(handle, ApiRequest(guestPath(id, "turns", turnId, "translation", "send-as-written"), HttpMethod.POST)).body)

/** The guest stream (`GET /guest-sessions/:id/stream`, docs/session-viewer-stream-design.md §3): the events after [sinceSeq] — the
 * newest page when it is 0 — then live ones, deltas included, `head` frames for the state, and a `gone` frame when access ends.
 * Web parity: `useSessionStream` on the guest stream. */
fun interface GuestStream {
    /** Returns when the server ends the stream; throws when it cannot be opened or drops. [onOpen] follows the headers. */
    suspend fun open(id: String, sinceSeq: Long, onOpen: suspend () -> Unit, onFrame: suspend (SseFrame) -> Unit)
}

/** The guest stream's request: [sinceSeq] when there is one, and the listed reads' payload cap. */
fun guestStreamRequest(id: String, sinceSeq: Long) = ApiRequest(guestPath(id, "stream"),
    query = (if (sinceSeq > 0) listOf("sinceSeq" to "$sinceSeq") else emptyList()) + ("maxPayload" to "$GUEST_MAX_PAYLOAD"))

/** The guest stream over this account's own SSE transport ([AuthSession.stream], `EventTransport`). */
fun AuthSession.guestStream(handle: SessionHandle) = GuestStream { id, sinceSeq, onOpen, onFrame ->
    stream(handle, guestStreamRequest(id, sinceSeq), onOpen, onFrame)
}

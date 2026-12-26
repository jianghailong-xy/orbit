package io.orbitd.android.composer

import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.reader.personWords
import kotlinx.serialization.json.JsonObject

/**
 * A message typed into a session waits in the conversation as its own bubble from the press on (board
 * docs/mocks/composer-sending-bubble/04-native-parity.html; web lib/pendingSend.ts): dimmed, reading `Sending…`, until the server
 * takes it; refused, or unanswered for 20 s, it reads `⚠ Not sent · Retry · Put back in the composer`. The words in English; the bubble
 * draws the same catalog keys in the reader's language.
 */
object PendingSendCopy {
    val SENDING get() = ENGLISH.t(Sessions.trayStateSending)
    val NOT_SENT get() = ENGLISH.t(Sessions.messageNotSent)
    val RETRY get() = ENGLISH.t(Common.retry)
    val PUT_BACK get() = ENGLISH.t(Sessions.trayPutBack)
    /** Web's `SendNotAnsweredError`: the request was ended, so it may or may not have reached the server. */
    val NOT_ANSWERED get() = ENGLISH.t(Sessions.messageNotAnswered)
    /** How long a send waits for its answer before the request is ended (web `SEND_ANSWER_TIMEOUT_MS`; owner decision 3, 2026-11-27). */
    const val ANSWER_TIMEOUT_MS = 20_000L
}

/** The words the server will echo for this send: its `content` (a `!` command's without the `!`). */
internal val PendingSend.words: String get() = (body["content"] as? kotlinx.serialization.json.JsonPrimitive)?.content ?: text.trim()

/** Whether [events] hold the echo of a message sent after [afterSeq]: the first `user` event after the press carrying [words] — or
 * their translation's original — as web's `acceptedUserTurnLanded` recognises a pending send, which has no turn id to match. */
internal fun echoed(words: String, afterSeq: Long?, events: List<RunEvent>): Boolean {
    val after = afterSeq ?: return false
    if (words.isBlank()) return false
    return events.any { event ->
        event.type == "user" && event.seq > after && (event.personWords().trim() == words ||
            ((event.fields["translation"] as? JsonObject)?.text("original"))?.trim() == words)
    }
}

/** Whether the conversation now draws the message the server took ([SentMessage]): its turn is listed by the queue, or the window
 * holds an event of its turn, or its echo. For a newly created session's [SentMessage.opening], settled once the server lists the
 * opening turn (including a held translation opening) or echoes any `user` event. */
internal fun SentMessage.shownBy(listed: List<JsonObject>, events: List<RunEvent>): Boolean {
    if (opening) {
        return listed.any { row ->
            row.flag("opening") == true || row.text("placement") == "accepted" ||
                (words.isNotBlank() && row.text("content")?.trim() == words)
        } || events.any { it.type == "user" }
    }
    return listed.any { row -> row.text("turnId")?.let { ObjectId.same(it, turnId) } == true } ||
        events.any { event -> event.turnId?.let { ObjectId.same(it, turnId) } == true } || echoed(words, afterSeq, events)
}

/** The newest seq the conversation holds: a send's echo is a `user` event after it (web `newestSeq`). */
internal fun newestSeq(events: List<RunEvent>): Long = events.filter { it.durable }.maxOfOrNull { it.seq } ?: 0L

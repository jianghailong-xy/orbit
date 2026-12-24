package io.orbitd.android.core.cards

import io.orbitd.android.core.realtime.RunEvent
import kotlinx.serialization.json.JsonObject

/**
 * Whether and how the failure card (docs/mocks/session-failure-cards) stands under a conversation — web
 * `lib/sessionFailure.ts`. One card per failure: while it is drawn, the transcript's own error line and sign-in or
 * retry card for the same failure are not (the golden table's `oneCard` rule).
 */
object SessionFailure {

    /** The server's `failureReason` object on the session's detail, or null from an older server. */
    fun reasonOf(detail: JsonObject?): SessionFailureCopy.Reason? =
        detail?.obj("failureReason")?.let { SessionFailureCopy.Reason(it.text("class"), it.text("code"), it.text("said")) }

    /**
     * Whether the failure card stands under the conversation: the session was released by a failure. With the server's
     * class it is the one card for that failure. An older server sends none, so a failure an earlier card already reads
     * out of the error's text ([earlierCard]: a never-started, quota, outage or sign-in card) keeps that card, and any
     * other draws "This run failed".
     */
    fun showsCard(detail: JsonObject?, earlierCard: Boolean, isQuota: Boolean, isApiError: Boolean, isAuthError: Boolean): Boolean {
        detail ?: return false
        if (detail.text("endReason") != null) return false
        val failed = (detail.text("runStatus") ?: detail.text("status")) == "FAILED"
        if (!failed) return false
        if (detail.containsKey("failureReason")) return detail["failureReason"] is JsonObject
        return !earlierCard && !isQuota && !isApiError && !isAuthError
    }

    /** Whether the agent had done anything since the last message, so the card offers to continue rather than to start
     * over. Read off the loaded events, whose tail holds the failure; a window with neither says the engine did. */
    fun workRan(events: List<RunEvent>, error: String?, engineStartedAt: String?): Boolean {
        for (i in events.indices.reversed()) {
            val event = events[i]
            when (event.type) {
                "tool_use", "tool_result", "thinking" -> return true
                // An engine that reports its failure as its own reply has not answered with it.
                "assistant" -> if (event.fields.text("text") != error) return true
                "user" -> return false
            }
        }
        return engineStartedAt != null
    }

    /** The seq of the last message: the transcript's error line after it is the failure the card says. */
    fun lastMessageSeq(events: List<RunEvent>): Long {
        for (i in events.indices.reversed()) if (events[i].type == "user") return events[i].seq
        return 0
    }

    /** The task check's own turn (a shell turn), whose bubble and output View check output scrolls to. */
    fun checkOutputTurnId(events: List<RunEvent>): String? {
        for (i in events.indices.reversed()) {
            val event = events[i]
            if (event.type == "user") return if (event.fields.containsKey("shell")) event.turnId else null
        }
        return null
    }

    /** Whether an error line is the failure the session's card says: the stored error is the line's words, whole or clipped. */
    fun sameFailure(line: String, error: String): Boolean {
        val said = line.trim()
        return said.isNotEmpty() && (error.contains(said) || said.contains(error.trim()))
    }
}

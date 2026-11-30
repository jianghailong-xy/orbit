package io.orbitd.android.core.cards

import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Test

/** Web `questionsCompleteEnds`: which waiting questions a Complete withdraws. */
class CompleteWithQuestionsTest {
    private val now = Instant.parse("2026-11-28T12:00:00Z")
    private fun request(id: String, kind: String = "DECISION", state: String = "PENDING", by: String = "s1", expires: String? = null) =
        OwnerRequest(id = id, kind = kind, state = state, title = "t", askedBySessionId = by, expiresAt = expires, createdAt = "2026-11-28T00:00:00Z")

    @Test fun countsOnlyThisSessionsPendingQuestionsBeforeTheirDeadline() {
        val all = listOf(request("a"), request("b", by = "s2"), request("c", state = "DONE"),
            request("d", expires = "2026-11-28T11:00:00Z"), request("e", expires = "2026-11-28T13:00:00Z"), request("f", kind = "SECRET"))
        assertEquals(listOf("a", "e", "f"), OwnerRequests.questionsCompleteEnds(all, "s1", now).map { it.id })
    }

    @Test fun scheduleAndConditionCardsAreLeftToTheirOwnFlow() {
        val all = listOf("SCHEDULE_FAILED", "SCHEDULE_HELD", "SCHEDULE_APPROVAL", "SCHEDULE_WIDEN", "CONDITION_UNKNOWN", "CONDITION_STILL_WAITING")
            .map { request(it, kind = it) }
        assertEquals(emptyList<OwnerRequest>(), OwnerRequests.questionsCompleteEnds(all, "s1", now))
    }

    @Test fun copyMatchesWeb() {
        assertEquals("This session has a question waiting on you", OwnerRequests.completeWithQuestionsTitle(1))
        assertEquals("This session has 3 questions waiting on you", OwnerRequests.completeWithQuestionsTitle(3))
        assertEquals("Completing it withdraws them unanswered, and the session goes ahead as if nobody answered.", OwnerRequests.completeWithQuestionsDescription(2))
    }
}

package io.orbitd.android.core.cards

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.*
import org.junit.Test

class SessionCardPlacementTest {
    private val created = "2026-12-07T16:00:00Z"
    private val rowTimes = listOf(
        "2026-12-07T17:00:00Z", // 0
        "2026-12-07T19:00:00Z", // 1
        "2026-12-07T23:12:00Z", // 2
    )

    private fun startReceipt(at: String) = InteractionCard(
        key = "receipt:ACCEPTANCE:p1:$at",
        family = CardFamily.ACCEPTANCE,
        title = StartReceipt.heading,
        source = buildJsonObject { put("confirmedAt", at) },
        sessionId = "s1",
        projectId = "p1",
        objectId = "p1",
        binding = at,
        status = "Recorded",
    )

    private fun exceptionCard(id: String, escalatedAt: String? = null, waitingSince: String? = null, settled: Boolean = false) = InteractionCard(
        key = "item:$id",
        family = CardFamily.EXCEPTION,
        title = "Check failed",
        source = buildJsonObject {
            put("itemId", id)
            put("kind", "INTEGRATION_CHECK_FAILED")
            escalatedAt?.let { put("escalatedAt", it) }
            waitingSince?.let { put("waitingSince", it) }
            if (settled) putJsonObject("outcome") { put("state", "RESOLVED") }
        },
        sessionId = "s1",
        projectId = "p1",
        objectId = id,
        binding = id,
        actions = listOf(CardVerb.RETURN_COORDINATOR),
    )

    private fun approvalCard(id: String) = InteractionCard(
        key = "approval:$id",
        family = CardFamily.TOOL,
        title = "Run a command?",
        source = buildJsonObject { put("id", id); put("toolName", "Bash") },
        sessionId = "s1",
        objectId = id,
        binding = "{}",
        actions = listOf(CardVerb.ALLOW, CardVerb.DENY),
    )

    @Test fun pagedWindowHidesHistoricalHeadsAndFutureRecordsButKeepsLiveExceptions() {
        val old = startReceipt("2026-12-07T16:15:00Z")
        val future = startReceipt("2026-12-08T00:00:00Z")
        val live = exceptionCard("old", escalatedAt = "2026-12-07T16:20:00Z")
        val placed = SessionCardPlacement.place(created, rowTimes, listOf(old, future, live), hasOlder = true, detached = true)
        assertEquals(listOf(live), placed.head)
        assertTrue(placed.after.isEmpty())
        assertTrue(placed.tail.isEmpty())
        assertEquals(listOf(old), SessionCardPlacement.place(created, rowTimes, listOf(old)).head)
        val paged = listOf("2026-12-07T16:05:00Z") + rowTimes
        assertEquals(listOf(old), SessionCardPlacement.place(created, paged, listOf(old), hasOlder = true).after[0])
        assertEquals(CoordinatorCleanStart.Placement.Hidden, SessionCardPlacement.placeDoneReceipt(created, rowTimes, future.binding, detached = true))
        assertEquals(CoordinatorCleanStart.Placement.Hidden, SessionCardPlacement.placeDoneReceipt(created, rowTimes, old.binding, hasOlder = true))
        val merge = PromotionReceipt(buildJsonObject {}, future.binding)
        assertTrue(SessionCardPlacement.placeMerges(created, rowTimes, listOf(merge), detached = true).isEmpty)
        val oldMerge = PromotionReceipt(buildJsonObject {}, old.binding)
        assertTrue(SessionCardPlacement.placeMerges(created, rowTimes, listOf(oldMerge), hasOlder = true).isEmpty)
        assertEquals(listOf(oldMerge), SessionCardPlacement.placeMerges(created, rowTimes, listOf(oldMerge)).head)
        assertFalse(SessionCardPlacement.beyondWindow(rowTimes, rowTimes.last(), true))
        assertFalse(SessionCardPlacement.place(created, rowTimes, listOf(future), detached = true, windowTimes = rowTimes + future.binding).isEmpty)
    }

    @Test fun settledExceptionsObeyBothWindowBoundsWhileLiveExceptionsRemainReachable() {
        val old = exceptionCard("old", escalatedAt = "2026-12-07T16:15:00Z", settled = true)
        val future = exceptionCard("future", escalatedAt = "2026-12-08T00:00:00Z", settled = true)
        val live = exceptionCard("live", escalatedAt = "2026-12-07T16:20:00Z")
        val placed = SessionCardPlacement.place(created, rowTimes, listOf(old, future, live), hasOlder = true, detached = true)
        assertEquals(listOf(live), placed.head)
        assertTrue(placed.after.isEmpty())
        assertEquals(listOf(old), SessionCardPlacement.place(created, rowTimes, listOf(old)).head)
        val paged = listOf("2026-12-07T16:00:00Z") + rowTimes
        assertEquals(listOf(old), SessionCardPlacement.place(created, paged, listOf(old), hasOlder = true).after[0])
    }

    @Test fun settledExceptionsBeforeConversationCreatedAtAreFilteredOutWhileLiveOnesCrossBoundary() {
        val beforeSettled = exceptionCard("before-settled", escalatedAt = "2026-12-07T14:00:00Z", settled = true)
        val beforeLive = exceptionCard("before-live", escalatedAt = "2026-12-07T14:00:00Z", settled = false)
        val afterSettled = exceptionCard("after-settled", escalatedAt = "2026-12-07T16:15:00Z", settled = true)

        val placed = SessionCardPlacement.place(created, rowTimes, listOf(beforeSettled, beforeLive, afterSettled))
        assertEquals(listOf(beforeLive, afterSettled), placed.head)
        assertTrue(placed.after.isEmpty())
        assertTrue(placed.tail.isEmpty())

        assertFalse(CoordinatorCleanStart.drawsCard(created, beforeSettled))
        assertTrue(CoordinatorCleanStart.drawsCard(created, beforeLive))
        assertTrue(CoordinatorCleanStart.drawsCard(created, afterSettled))
    }

    @Test fun startReceiptIsPlacedAtItsConfirmedMomentNeverAtTail() {
        val fiveFourteen = startReceipt("2026-12-07T17:14:00Z")
        val approval = approvalCard("a1")
        val placed = SessionCardPlacement.place(created, rowTimes, listOf(fiveFourteen, approval))
        assertTrue(placed.head.isEmpty())
        assertEquals(listOf(fiveFourteen), placed.after[0])
        assertEquals(listOf(approval), placed.tail)
        assertEquals(0, placed.slotOf(fiveFourteen.key))
        assertNull(placed.slotOf(approval.key))
    }

    @Test fun receiptsOlderThanWindowLeadAtHeadOldestFirstAndPreConversationOnesAreHidden() {
        val beforeSession = startReceipt("2026-12-07T15:00:00Z")
        val headSecond = InteractionCard(
            key = "receipt:CRITERIA_CHANGE:i1:",
            family = CardFamily.CRITERIA_CHANGE,
            title = "Decision recorded",
            source = buildJsonObject { put("intentId", "i1"); put("decidedAt", "2026-12-07T16:40:00Z") },
            sessionId = "s1",
            projectId = "p1",
            objectId = "i1",
            binding = "",
            status = "Recorded",
        )
        val headFirst = startReceipt("2026-12-07T16:15:00Z")
        val placed = SessionCardPlacement.place(created, rowTimes, listOf(beforeSession, headSecond, headFirst))
        assertEquals(listOf(headFirst, headSecond), placed.head)
        assertTrue(placed.after.isEmpty())
        assertTrue(placed.tail.isEmpty())
        assertEquals(-1, placed.slotOf(headFirst.key))
    }

    @Test fun exceptionsCrossHandoffBoundaryAndFallbackToTailWithoutTimestamp() {
        val carriedOver = exceptionCard("x-old", escalatedAt = "2026-12-07T14:00:00Z")
        val midSession = exceptionCard("x-mid", waitingSince = "2026-12-07T19:30:00Z")
        val unparseable = exceptionCard("x-bad", waitingSince = "not-a-timestamp")
        val placed = SessionCardPlacement.place(created, rowTimes, listOf(carriedOver, midSession, unparseable))
        assertEquals(listOf(carriedOver), placed.head)
        assertEquals(listOf(midSession), placed.after[1])
        assertEquals(listOf(unparseable), placed.tail)
    }

    @Test fun ownerReceiptsAndReturnedRecordsFollowIosPlacement() {
        val ownerReceipt = InteractionCard(
            key = "owner:t1:r1",
            family = CardFamily.OWNER_CONFIRMATION,
            title = OwnerReview.confirmedHeading,
            source = buildJsonObject { put("id", "d1"); put("decidedAt", "2026-12-07T19:15:00Z") },
            sessionId = "s1",
            objectId = "t1",
            binding = "d1",
            status = "Recorded",
            context = buildJsonObject { put("ownerCard", "receipt") },
        )
        val ownerReturned = InteractionCard(
            key = "owner:t1:r2",
            family = CardFamily.OWNER_CONFIRMATION,
            title = OwnerReview.heading,
            source = buildJsonObject {
                put("requestId", "r2")
                putJsonObject("review") { putJsonObject("returned") { put("recordedAt", "2026-12-07T17:05:00Z") } }
            },
            sessionId = "s1",
            objectId = "t1",
            binding = "r2:returned",
            status = "Recorded",
            context = buildJsonObject { put("ownerCard", "returned") },
        )
        val ownerWaiting = InteractionCard(
            key = "owner:t1:r3",
            family = CardFamily.OWNER_CONFIRMATION,
            title = OwnerReview.heading,
            source = buildJsonObject { put("taskId", "t1") },
            sessionId = "s1",
            objectId = "t1",
            binding = "r3",
            actions = listOf(CardVerb.CONFIRM_OWNER, CardVerb.SEND_BACK),
            context = buildJsonObject { put("ownerCard", "question") },
        )
        val placed = SessionCardPlacement.place(created, rowTimes, listOf(ownerReceipt, ownerReturned, ownerWaiting))
        assertEquals(listOf(ownerReturned), placed.after[0])
        assertEquals(listOf(ownerReceipt), placed.after[1])
        assertEquals(listOf(ownerWaiting), placed.tail)
        assertFalse(CoordinatorCleanStart.drawsCard("2026-12-07T20:00:00Z", ownerReceipt))
    }

    @Test fun blockedPromotionPlacesAtDecidedAtWhileLivePromotionStaysAtTail() {
        val blocked = InteractionCard(
            key = "promotion:p-blocked",
            family = CardFamily.PROMOTION,
            title = "Merge to main blocked",
            source = buildJsonObject {
                put("promotionId", "p-blocked"); put("state", "BLOCKED"); put("decidedAt", "2026-12-07T17:30:00Z")
            },
            sessionId = "s1",
            projectId = "p1",
            objectId = "p-blocked",
            binding = "sha:BLOCKED",
        )
        val ready = InteractionCard(
            key = "promotion:p-ready",
            family = CardFamily.PROMOTION,
            title = "Merge to main",
            source = buildJsonObject { put("promotionId", "p-ready"); put("state", "READY"); put("sourceSha", "abc") },
            sessionId = "s1",
            projectId = "p1",
            objectId = "p-ready",
            binding = "abc:READY",
            actions = listOf(CardVerb.CONFIRM_MERGE, CardVerb.DECLINE_MERGE),
        )
        val placed = SessionCardPlacement.place(created, rowTimes, listOf(blocked, ready))
        assertEquals(listOf(blocked), placed.after[0])
        assertEquals(listOf(ready), placed.tail)
    }

    @Test fun staleQuestionsAreDroppedOnceTheirReceiptsArrive() {
        val start = InteractionCard("start:s1", CardFamily.START, "Start this project?", buildJsonObject {}, "s1", "p1", "s1", "b1")
        val criteria = InteractionCard("criteria:i1", CardFamily.CRITERIA_CHANGE, "Change?", buildJsonObject {}, "s1", "p1", "i1", "b1")
        val evidence = InteractionCard("evidence:t1:rev2", CardFamily.EVIDENCE, "Evidence", buildJsonObject {}, "s1", "p1", "t1", "rev2:s1")
        val approval = approvalCard("a1")
        val current = listOf(
            startReceipt("2026-12-07T17:14:00Z"),
            InteractionCard("receipt:CRITERIA_CHANGE:i1:", CardFamily.CRITERIA_CHANGE, "Decision recorded", buildJsonObject {}, "s1", "p1", "i1", ""),
            InteractionCard("receipt:EVIDENCE:t1:rev2", CardFamily.EVIDENCE, "Decision recorded", buildJsonObject {}, "s1", "p1", "t1", "rev2"),
        )
        val retained = SessionCardPlacement.retainStale(current, listOf(start, criteria, evidence, approval))
        assertEquals(listOf(approval), retained)
    }
}

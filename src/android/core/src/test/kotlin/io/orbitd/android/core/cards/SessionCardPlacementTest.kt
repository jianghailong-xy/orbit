package io.orbitd.android.core.cards

import io.orbitd.android.core.realtime.TimelineMarker
import io.orbitd.android.core.realtime.TimelineMarkerKind
import io.orbitd.android.core.realtime.TimelineMarkerPlacement
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.*
import org.junit.Test

class SessionCardPlacementTest {
    private val rowSeqs = listOf(10L, 20L, 30L)

    private fun marker(kind: String, refId: String, afterSeq: TimelineMarkerPlacement, at: String = "2026-12-07T17:14:00Z") =
        TimelineMarker(
            id = TimelineMarker.id(kind, refId),
            kind = kind,
            afterSeq = afterSeq,
            at = at,
            refId = refId,
        )

    private fun startReceipt(at: String, projectId: String = "p1") = InteractionCard(
        key = "receipt:ACCEPTANCE:$projectId:$at",
        family = CardFamily.ACCEPTANCE,
        title = StartReceipt.heading,
        source = buildJsonObject { put("confirmedAt", at) },
        sessionId = "s1",
        projectId = projectId,
        objectId = projectId,
        binding = at,
        status = "Recorded",
    )

    private fun exceptionCard(id: String, settled: Boolean = false) = InteractionCard(
        key = "item:$id",
        family = CardFamily.EXCEPTION,
        title = "A landing stopped reporting",
        source = buildJsonObject {
            put("itemId", id)
            put("kind", "LANDING_LEASE_EXPIRED")
            if (settled) putJsonObject("outcome") { put("state", "RESOLVED") }
        },
        sessionId = "s1",
        projectId = "p1",
        objectId = id,
        binding = id,
        actions = if (settled) emptyList() else listOf(CardVerb.MARK_HANDLED),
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

    @Test fun headMarkersRenderOnlyWhenNoOlderRowsExist() {
        val old = startReceipt("2026-12-07T16:15:00Z")
        val markers = listOf(marker(TimelineMarkerKind.ACCEPTANCE_CONFIRMATION_RECEIPT, "p1", TimelineMarkerPlacement.Head))

        val pageOne = SessionCardPlacement.place(rowSeqs, markers, listOf(old), hasOlder = false)
        assertEquals(listOf(old), pageOne.head)
        assertTrue(pageOne.after.isEmpty())
        assertTrue(pageOne.tail.isEmpty())
        assertEquals(-1, pageOne.slotOf(old.key))

        val paged = SessionCardPlacement.place(rowSeqs, markers, listOf(old), hasOlder = true)
        assertTrue("head markers are suppressed when older pages remain", paged.isEmpty)
    }

    @Test fun numericAfterSeqPlacesReceiptsAndMergesAndDoneStrictlyBySeq() {
        val receipt = startReceipt("2026-12-07T17:14:00Z")
        val approval = approvalCard("a1")
        val merge = PromotionReceipt(buildJsonObject { put("promotionId", "pr1") }, "2026-12-07T19:00:00Z")
        val markers = listOf(
            marker(TimelineMarkerKind.ACCEPTANCE_CONFIRMATION_RECEIPT, "p1", TimelineMarkerPlacement.Seq(10L)),
            marker(TimelineMarkerKind.PROMOTION_RECEIPT, "pr1", TimelineMarkerPlacement.Seq(20L)),
            marker(TimelineMarkerKind.PROJECT_DONE_RECEIPT, "p1", TimelineMarkerPlacement.Seq(30L)),
        )

        val placed = SessionCardPlacement.place(rowSeqs, markers, listOf(receipt, approval), hasOlder = false)
        assertTrue(placed.head.isEmpty())
        assertEquals(listOf(receipt), placed.after[0])
        assertEquals(listOf(approval), placed.tail)
        assertEquals(0, placed.slotOf(receipt.key))
        assertNull(placed.slotOf(approval.key))

        val merges = SessionCardPlacement.placeMerges(rowSeqs, markers, listOf(merge), hasOlder = false)
        assertEquals(listOf(merge), merges.after[1])
        assertTrue(merges.head.isEmpty())

        assertEquals(2, SessionCardPlacement.placeDoneReceipt(rowSeqs, markers, hasOlder = false))
    }

    @Test fun groupedRowsMatchStepSeqViaRowContains() {
        val receipt = startReceipt("2026-12-07T17:14:00Z")
        val markers = listOf(marker(TimelineMarkerKind.ACCEPTANCE_CONFIRMATION_RECEIPT, "p1", TimelineMarkerPlacement.Seq(15L)))
        val placed = SessionCardPlacement.place(
            rowFirstSeqs = listOf(10L, 20L),
            markers = markers,
            cards = listOf(receipt),
            hasOlder = false,
            rowContains = { idx, seq -> idx == 0 && seq in 10L..19L },
        )
        assertEquals(listOf(receipt), placed.after[0])
    }

    @Test fun settledExceptionsWithoutMarkerStayHiddenWhileLiveExceptionsWaitOrFallbackAtTail() {
        val settledOffWindow = exceptionCard("old-settled", settled = true)
        val liveInWindow = exceptionCard("in-win", settled = false)
        val liveNewUnprojected = exceptionCard("brand-new", settled = false)
        val markers = listOf(
            marker(TimelineMarkerKind.OPEN_ITEM, "in-win", TimelineMarkerPlacement.Seq(20L)),
        )

        val tailWindow = SessionCardPlacement.place(
            rowSeqs, markers, listOf(settledOffWindow, liveInWindow, liveNewUnprojected),
            hasOlder = false, liveTailSeq = 30L,
        )
        assertEquals(listOf(liveInWindow), tailWindow.after[1])
        assertEquals(listOf(liveNewUnprojected), tailWindow.tail)
        assertFalse(settledOffWindow in (tailWindow.head + tailWindow.after.values.flatten() + tailWindow.tail))

        val pagedWindow = SessionCardPlacement.place(
            rowSeqs, markers, listOf(settledOffWindow, liveInWindow, liveNewUnprojected),
            hasOlder = true, liveTailSeq = null,
        )
        assertEquals(listOf(liveInWindow), pagedWindow.after[1])
        assertTrue("when detached/paged, off-window live exceptions do not jump to tail", pagedWindow.tail.isEmpty())
    }

    @Test fun ownerReceiptsAndReturnedRecordsPlaceByMarkerAndOpenQuestionStaysAtTail() {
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
        val markers = listOf(
            marker(TimelineMarkerKind.REVIEWER_RETURN, "r2", TimelineMarkerPlacement.Seq(10L)),
            marker(TimelineMarkerKind.OWNER_DECISION_RECEIPT, "d1", TimelineMarkerPlacement.Seq(20L)),
        )
        val placed = SessionCardPlacement.place(rowSeqs, markers, listOf(ownerReceipt, ownerReturned, ownerWaiting))
        assertEquals(listOf(ownerReturned), placed.after[0])
        assertEquals(listOf(ownerReceipt), placed.after[1])
        assertEquals(listOf(ownerWaiting), placed.tail)
        assertEquals("owner_decision_receipt:d1", SessionCardPlacement.markerIdOf(ownerReceipt))
        assertEquals("reviewer_return:r2", SessionCardPlacement.markerIdOf(ownerReturned))
    }

    @Test fun blockedPromotionPlacesByMarkerWhileLivePromotionStaysAtTail() {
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
        val markers = listOf(marker(TimelineMarkerKind.PROMOTION_BLOCKED, "p-blocked", TimelineMarkerPlacement.Seq(10L)))
        val placed = SessionCardPlacement.place(rowSeqs, markers, listOf(blocked, ready))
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

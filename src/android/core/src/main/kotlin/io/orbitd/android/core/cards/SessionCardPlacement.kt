package io.orbitd.android.core.cards

import io.orbitd.android.core.realtime.TimelineMarker
import io.orbitd.android.core.realtime.TimelineMarkerIndex
import io.orbitd.android.core.realtime.TimelineMarkerKind
import io.orbitd.android.core.realtime.TimelineMarkerPlacement

/**
 * Where each session decision/request card belongs in the conversation, matching Apple `TranscriptRows`
 * ("pointer-from-page, state-from-door", Tier 2 Option B2):
 * - Timeline records and mid-stream cards (receipts, closed questions, merge receipts, blocked merges,
 *   exceptions, reviewer returns, recorded project-done receipts, owner requests, crossings, mode lines,
 *   schedule cards/records/reports) are placed strictly by server-projected `TimelineMarker.afterSeq`
 *   (`Long | "head"`) against loaded transcript row sequences — zero client-side timestamp joins.
 * - Live open standing questions and pending approvals stay at the tail rail.
 */
object SessionCardPlacement {
    data class PlacedCards(
        val head: List<InteractionCard>,
        val after: Map<Int, List<InteractionCard>>,
        val tail: List<InteractionCard>,
    ) {
        val isEmpty: Boolean get() = head.isEmpty() && after.isEmpty() && tail.isEmpty()

        /** Where [cardKey] is placed: `-1` for head, `>= 0` for after that row index, or `null` for tail / absent. */
        fun slotOf(cardKey: String): Int? {
            if (head.any { it.key == cardKey }) return -1
            return after.entries.firstOrNull { (_, cards) -> cards.any { it.key == cardKey } }?.key
        }
    }

    data class PlacedMerges(
        val head: List<PromotionReceipt>,
        val after: Map<Int, List<PromotionReceipt>>,
    ) {
        val isEmpty: Boolean get() = head.isEmpty() && after.isEmpty()
    }

    /**
     * Resolve a server-projected [TimelineMarkerPlacement] to a rendered row index:
     * - `-1` for head (below the older-page spinner / above row 0): emitted for [TimelineMarkerPlacement.Head]
     *   ONLY when `!hasOlder`, or when [TimelineMarkerPlacement.Seq] belongs to an early non-rendered event
     *   preceding row 0 on this page.
     * - `0 until rowFirstSeqs.size` for the row covering or immediately preceding `seq`.
     * - `null` when a `.head` marker is withheld while `hasOlder == true`.
     */
    fun resolveSlot(
        placement: TimelineMarkerPlacement,
        rowFirstSeqs: List<Long>,
        hasOlder: Boolean = false,
        rowContains: ((Int, Long) -> Boolean)? = null,
    ): Int? = when (placement) {
        TimelineMarkerPlacement.Head -> if (!hasOlder) -1 else null
        is TimelineMarkerPlacement.Seq -> {
            val target = placement.seq
            val exact = if (rowContains != null) {
                rowFirstSeqs.indices.firstOrNull { rowContains(it, target) }
            } else null
            if (exact != null) exact
            else {
                var anchor = -1
                for (i in rowFirstSeqs.indices) {
                    if (rowFirstSeqs[i] > target) break
                    anchor = i
                }
                anchor
            }
        }
    }

    /** Identify the `(kind, refId)` server marker backing a timeline/mid-stream [InteractionCard], or null for tail questions. */
    fun markerKeyOf(card: InteractionCard): Pair<String, String>? = when {
        card.key.startsWith("receipt:") && card.family == CardFamily.ACCEPTANCE ->
            TimelineMarkerKind.ACCEPTANCE_CONFIRMATION_RECEIPT to (card.source.text("id") ?: card.objectId)
        card.key.startsWith("receipt:") && card.family == CardFamily.CRITERIA_CHANGE ->
            TimelineMarkerKind.CRITERIA_DECISION_RECEIPT to card.objectId
        card.key.startsWith("receipt:") && card.family == CardFamily.EVIDENCE ->
            TimelineMarkerKind.EVIDENCE_DECISION_RECEIPT to "${card.objectId}@${card.binding}"
        card.family == CardFamily.OWNER_CONFIRMATION && card.context.text("ownerCard") == "receipt" ->
            TimelineMarkerKind.OWNER_DECISION_RECEIPT to (card.source.text("id") ?: card.binding.substringBefore(':'))
        card.family == CardFamily.OWNER_CONFIRMATION && card.context.text("ownerCard") == "returned" ->
            TimelineMarkerKind.REVIEWER_RETURN to (card.source.text("requestId") ?: card.binding.substringBefore(':'))
        card.family == CardFamily.QUESTION_RECORD ->
            TimelineMarkerKind.CLOSED_QUESTION to card.objectId
        card.family == CardFamily.PROMOTION && PromotionCards.stage(card.source) == PromotionStage.BLOCKED ->
            TimelineMarkerKind.PROMOTION_BLOCKED to card.objectId
        card.family == CardFamily.EXCEPTION ->
            TimelineMarkerKind.OPEN_ITEM to card.objectId
        else -> null
    }

    /** Canonical `?around=<markerId>` query value for a marker-backed [InteractionCard], or null for tail questions. */
    fun markerIdOf(card: InteractionCard): String? {
        val (kind, refId) = markerKeyOf(card) ?: return null
        val publicRef = when (kind) {
            TimelineMarkerKind.EVIDENCE_DECISION_RECEIPT -> {
                val sep = refId.indexOf('@')
                if (sep > 0) "${TimelineMarker.toPublicId(refId.substring(0, sep))}@${refId.substring(sep + 1)}" else refId
            }
            else -> TimelineMarker.toPublicId(refId)
        }
        return TimelineMarker.id(kind, publicRef)
    }

    private fun lookupMarker(index: TimelineMarkerIndex, card: InteractionCard): TimelineMarker? {
        val (kind, refId) = markerKeyOf(card) ?: return null
        if (kind == TimelineMarkerKind.ACCEPTANCE_CONFIRMATION_RECEIPT) {
            return index.acceptanceMarker
        }
        return index.find(kind, refId)
    }

    /**
     * Place [cards] strictly by server-projected [markers] (`afterSeq`) against [rowFirstSeqs].
     * Live open questions stay in `tail`. Marker-backed cards absent from [markers] are omitted
     * (off-window) unless present in [liveTailKeys] while at the live tail (`liveTailSeq != null`).
     */
    fun place(
        rowFirstSeqs: List<Long>,
        markers: List<TimelineMarker>,
        cards: List<InteractionCard>,
        hasOlder: Boolean = false,
        rowContains: ((Int, Long) -> Boolean)? = null,
        liveTailSeq: Long? = null,
        liveTailKeys: Set<String> = emptySet(),
    ): PlacedCards {
        val index = TimelineMarkerIndex(markers)
        val head = mutableListOf<Pair<TimelineMarker?, InteractionCard>>()
        val after = linkedMapOf<Int, MutableList<Pair<TimelineMarker?, InteractionCard>>>()
        val tail = mutableListOf<InteractionCard>()
        cards.forEach { card ->
            if (markerKeyOf(card) == null) {
                tail += card
                return@forEach
            }
            val marker = lookupMarker(index, card)
            if (marker == null && !hasOlder && liveTailSeq != null &&
                card.family == CardFamily.EXCEPTION && card.actions.isNotEmpty()
            ) {
                tail += card
                return@forEach
            }
            val placement = marker?.afterSeq ?: if (card.key in liveTailKeys && liveTailSeq != null) {
                if (liveTailSeq > 0L) TimelineMarkerPlacement.Seq(liveTailSeq) else TimelineMarkerPlacement.Head
            } else null
            val slot = placement?.let { resolveSlot(it, rowFirstSeqs, hasOlder, rowContains) } ?: return@forEach
            if (slot < 0) head += marker to card
            else after.getOrPut(slot) { mutableListOf() } += marker to card
        }
        fun sortBucket(list: List<Pair<TimelineMarker?, InteractionCard>>): List<InteractionCard> =
            list.sortedWith { a, b ->
                val ma = a.first
                val mb = b.first
                when {
                    ma != null && mb != null -> TimelineMarker.compare(ma, mb)
                    ma != null -> -1
                    mb != null -> 1
                    else -> 0
                }
            }.map { it.second }
        return PlacedCards(
            head = sortBucket(head),
            after = after.mapValues { (_, list) -> sortBucket(list) },
            tail = tail,
        )
    }

    /** The marker ids of [cards] and [receipts] that [index] does not hold: what no loaded page has given a place. */
    fun unmarked(index: TimelineMarkerIndex, cards: List<InteractionCard>, receipts: List<PromotionReceipt>): Set<String> = buildSet {
        cards.forEach { card -> if (lookupMarker(index, card) == null) markerIdOf(card)?.let(::add) }
        receipts.forEach { receipt ->
            val id = receipt.promotion.text("promotionId") ?: return@forEach
            if (index.find(TimelineMarkerKind.PROMOTION_RECEIPT, id) == null) add(TimelineMarker.id(TimelineMarkerKind.PROMOTION_RECEIPT, id))
        }
    }

    /** Place merged promotion receipts strictly by server `promotion_receipt` markers (`afterSeq`). */
    fun placeMerges(
        rowFirstSeqs: List<Long>,
        markers: List<TimelineMarker>,
        receipts: List<PromotionReceipt>,
        hasOlder: Boolean = false,
        rowContains: ((Int, Long) -> Boolean)? = null,
        liveTailSeq: Long? = null,
        liveTailIds: Set<String> = emptySet(),
    ): PlacedMerges {
        val index = TimelineMarkerIndex(markers)
        val head = mutableListOf<Pair<TimelineMarker?, PromotionReceipt>>()
        val after = linkedMapOf<Int, MutableList<Pair<TimelineMarker?, PromotionReceipt>>>()
        receipts.forEach { receipt ->
            val promotionId = receipt.promotion.text("promotionId") ?: return@forEach
            val marker = index.find(TimelineMarkerKind.PROMOTION_RECEIPT, promotionId)
            val placement = marker?.afterSeq ?: if (receipt.id in liveTailIds && liveTailSeq != null) {
                if (liveTailSeq > 0L) TimelineMarkerPlacement.Seq(liveTailSeq) else TimelineMarkerPlacement.Head
            } else null
            val slot = placement?.let { resolveSlot(it, rowFirstSeqs, hasOlder, rowContains) } ?: return@forEach
            if (slot < 0) head += marker to receipt
            else after.getOrPut(slot) { mutableListOf() } += marker to receipt
        }
        fun sortBucket(list: List<Pair<TimelineMarker?, PromotionReceipt>>): List<PromotionReceipt> =
            list.sortedWith { a, b ->
                val ma = a.first; val mb = b.first
                when {
                    ma != null && mb != null -> TimelineMarker.compare(ma, mb)
                    ma != null -> -1
                    mb != null -> 1
                    else -> 0
                }
            }.map { it.second }
        return PlacedMerges(
            head = sortBucket(head),
            after = after.mapValues { (_, list) -> sortBucket(list) },
        )
    }

    /**
     * Where a recorded project-done receipt belongs from server `project_done_receipt` marker (`afterSeq`):
     * returns `-1` for head, `>= 0` for after that row index, or `null` when not in this page window.
     */
    fun placeDoneReceipt(
        rowFirstSeqs: List<Long>,
        markers: List<TimelineMarker>,
        hasOlder: Boolean = false,
        rowContains: ((Int, Long) -> Boolean)? = null,
        liveTailSeq: Long? = null,
        recordedHere: Boolean = false,
    ): Int? {
        val marker = TimelineMarkerIndex(markers).projectDoneMarker
        val placement = marker?.afterSeq ?: if (recordedHere && liveTailSeq != null) {
            if (liveTailSeq > 0L) TimelineMarkerPlacement.Seq(liveTailSeq) else TimelineMarkerPlacement.Head
        } else null
        return placement?.let { resolveSlot(it, rowFirstSeqs, hasOlder, rowContains) }
    }

    /**
     * Filter retained [previous] cards that [current] no longer publishes: drop any question card whose receipt or terminal record
     * has replaced it (matching iOS `adoptReceipts`, `adoptEvidenceReceipts`, `adoptStartRequest`, `adoptPromotionReceipts`).
     */
    fun retainStale(
        current: List<InteractionCard>,
        previous: List<InteractionCard>,
        mergedIds: Set<String> = emptySet(),
        projectStarted: Boolean = false,
    ): List<InteractionCard> {
        val currentKeys = current.mapTo(HashSet()) { it.key }
        val criteriaReceipts = current.filter { it.key.startsWith("receipt:") && it.family == CardFamily.CRITERIA_CHANGE }
            .mapTo(HashSet()) { it.objectId }
        val evidenceReceipts = current.filter { it.key.startsWith("receipt:") && it.family == CardFamily.EVIDENCE }
            .mapTo(HashSet()) { "${it.objectId}:${it.binding}" }
        val hasStartReceipt = projectStarted || current.any { it.key.startsWith("receipt:") && it.family == CardFamily.ACCEPTANCE }
        return previous.filter { old ->
            if (old.key in currentKeys) return@filter false
            when {
                old.family == CardFamily.CRITERIA_CHANGE && !old.key.startsWith("receipt:") && old.objectId in criteriaReceipts -> false
                old.family == CardFamily.EVIDENCE && !old.key.startsWith("receipt:") &&
                    old.key.removePrefix("evidence:") in evidenceReceipts -> false
                old.family == CardFamily.START && hasStartReceipt -> false
                old.family == CardFamily.PROMOTION && old.objectId in mergedIds -> false
                else -> true
            }
        }
    }
}

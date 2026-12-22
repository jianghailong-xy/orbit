package io.orbitd.android.core.cards

import java.time.Instant

/**
 * Where each session decision/request card belongs in the conversation, matching iOS `TranscriptRows` (`ReceiptAnchor` + `DeliveryAnchor`):
 * - Historical records and timestamped cards (receipts, closed questions, merge receipts, blocked merges, exceptions, reviewer returns,
 *   sent-to-coordinator lines, recorded project-done receipts) sit at their own moment: after the last loaded row at or before that instant,
 *   or at the head of the window (oldest first, above `loadOlder`) when newer than conversation creation but older than every loaded row.
 * - Live questions and pending approvals sit at the tail after the conversation's recap.
 */
object SessionCardPlacement {
    data class Moment(val stamp: String?, val isRecord: Boolean, val fallbackToTail: Boolean)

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

    private fun parse(value: String?): Instant? = value?.let { runCatching { Instant.parse(it) }.getOrNull() }

    /** The clock instant a card is placed by, or null when the card stays in the tail rail. */
    fun momentOf(card: InteractionCard): Moment? = when {
        card.key.startsWith("receipt:") && card.family == CardFamily.ACCEPTANCE ->
            Moment(card.source.text("confirmedAt"), isRecord = true, fallbackToTail = false)
        card.key.startsWith("receipt:") && card.family in setOf(CardFamily.CRITERIA_CHANGE, CardFamily.EVIDENCE) ->
            Moment(card.source.text("decidedAt"), isRecord = true, fallbackToTail = false)
        card.family == CardFamily.OWNER_CONFIRMATION && card.context.text("ownerCard") == "receipt" ->
            Moment(card.source.text("decidedAt"), isRecord = true, fallbackToTail = false)
        card.family == CardFamily.OWNER_CONFIRMATION && card.context.text("ownerCard") == "returned" ->
            Moment(
                card.source.obj("review")?.obj("returned")?.text("recordedAt") ?: card.source.text("requestedAt"),
                isRecord = false,
                fallbackToTail = true,
            )
        card.family == CardFamily.QUESTION_RECORD ->
            Moment(card.source.text("resolvedAt"), isRecord = true, fallbackToTail = false)
        card.family == CardFamily.PROMOTION && PromotionCards.stage(card.source) == PromotionStage.BLOCKED ->
            Moment(card.source.text("decidedAt"), isRecord = true, fallbackToTail = true)
        card.family == CardFamily.EXCEPTION ->
            Moment(card.source.text("escalatedAt") ?: card.source.text("waitingSince"), isRecord = false, fallbackToTail = true)
        CoordinatorQueue.isSent(card) ->
            Moment(card.source.text("deliveredAt"), isRecord = false, fallbackToTail = true)
        else -> null
    }

    /** Place [cards] against [rowTimes] and [createdAt], keeping head and per-row groups oldest-first. */
    fun place(createdAt: String?, rowTimes: List<String?>, cards: List<InteractionCard>, hasOlder: Boolean = false, detached: Boolean = false, windowTimes: List<String?> = rowTimes): PlacedCards {
        val head = mutableListOf<Pair<Instant, InteractionCard>>()
        val after = linkedMapOf<Int, MutableList<Pair<Instant, InteractionCard>>>()
        val tail = mutableListOf<InteractionCard>()
        cards.forEach { card ->
            val moment = momentOf(card)
            if (moment == null) {
                tail += card
                return@forEach
            }
            val stamp = moment.stamp
            val instant = parse(stamp)
            if (stamp == null || instant == null) {
                if (moment.fallbackToTail) tail += card
                return@forEach
            }
            val settledException = card.family == CardFamily.EXCEPTION &&
                card.source["outcome"]?.let { it !is kotlinx.serialization.json.JsonNull } == true
            val historical = moment.isRecord || CoordinatorQueue.isSent(card) || settledException ||
                (card.family == CardFamily.OWNER_CONFIRMATION && card.context.text("ownerCard") == "returned")
            if (historical && beyondWindow(windowTimes, instant, detached)) return@forEach
            when (val placed = CoordinatorCleanStart.place(if (moment.isRecord || settledException) createdAt else null, rowTimes, stamp)) {
                CoordinatorCleanStart.Placement.Hidden -> Unit
                CoordinatorCleanStart.Placement.Head -> if (!hasOlder || !historical) head += instant to card
                is CoordinatorCleanStart.Placement.After -> after.getOrPut(placed.index) { mutableListOf() } += instant to card
            }
        }
        return PlacedCards(
            head = head.sortedBy { it.first }.map { it.second },
            after = after.mapValues { (_, list) -> list.sortedBy { it.first }.map { it.second } },
            tail = tail,
        )
    }

    /** Place merged promotion receipts at their merge instants, matching iOS `adoptPromotionReceipts`. */
    fun placeMerges(createdAt: String?, rowTimes: List<String?>, receipts: List<PromotionReceipt>, hasOlder: Boolean = false, detached: Boolean = false, windowTimes: List<String?> = rowTimes): PlacedMerges {
        val head = mutableListOf<Pair<Instant, PromotionReceipt>>()
        val after = linkedMapOf<Int, MutableList<Pair<Instant, PromotionReceipt>>>()
        receipts.forEach { receipt ->
            val instant = parse(receipt.moment) ?: return@forEach
            if (beyondWindow(windowTimes, instant, detached)) return@forEach
            when (val placed = CoordinatorCleanStart.place(createdAt, rowTimes, receipt.moment)) {
                CoordinatorCleanStart.Placement.Hidden -> Unit
                CoordinatorCleanStart.Placement.Head -> if (!hasOlder) head += instant to receipt
                is CoordinatorCleanStart.Placement.After -> after.getOrPut(placed.index) { mutableListOf() } += instant to receipt
            }
        }
        return PlacedMerges(
            head = head.sortedBy { it.first }.map { it.second },
            after = after.mapValues { (_, list) -> list.sortedBy { it.first }.map { it.second } },
        )
    }

    /** Where a recorded project-done receipt belongs (iOS `ConsoleModel.donePlacement`), or null if unparseable (stays in tail). */
    fun placeDoneReceipt(createdAt: String?, rowTimes: List<String?>, doneAt: String?, hasOlder: Boolean = false, detached: Boolean = false, windowTimes: List<String?> = rowTimes): CoordinatorCleanStart.Placement? {
        val instant = parse(doneAt) ?: return null
        if (beyondWindow(windowTimes, instant, detached)) return CoordinatorCleanStart.Placement.Hidden
        val placement = CoordinatorCleanStart.place(createdAt, rowTimes, doneAt!!)
        return if (hasOlder && placement == CoordinatorCleanStart.Placement.Head) CoordinatorCleanStart.Placement.Hidden else placement
    }

    fun beyondWindow(rowTimes: List<String?>, stamp: String?, detached: Boolean): Boolean =
        parse(stamp)?.let { beyondWindow(rowTimes, it, detached) } == true

    private fun beyondWindow(rowTimes: List<String?>, instant: Instant, detached: Boolean): Boolean =
        detached && rowTimes.mapNotNull(::parse).maxOrNull()?.let { instant > it } == true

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

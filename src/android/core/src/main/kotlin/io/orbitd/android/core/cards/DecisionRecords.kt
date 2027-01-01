package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.generated.Projects
import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import kotlinx.serialization.json.JsonObject

/**
 * Evidence decisions an agent recorded one after another (OrbitKit `DecisionRecords`): with nothing between them they are one card,
 * a row each. One on its own keeps its own card, and so does a person's decision: who decided stays on the face of it.
 */
object DecisionRecords {
    /** How many rows a card shows before the earlier ones fold: the latest are the ones asked about. */
    const val SHOWN = 4

    /** [cards] in order, cut so that each run of agent records is one list and every other card a list of its own. */
    fun runs(cards: List<InteractionCard>): List<List<InteractionCard>> {
        val out = mutableListOf<MutableList<InteractionCard>>()
        cards.forEach { card ->
            val last = out.lastOrNull()
            if (last != null && groups(card) && groups(last.last())) last += card else out += mutableListOf(card)
        }
        return out
    }

    private fun groups(card: InteractionCard) = card.key.startsWith("receipt:") && card.family == CardFamily.EVIDENCE &&
        EvidenceDecisionReceipt.recordedByAgent(card.source)

    fun confirmed(decided: JsonObject) = decided.text("decision") == "CONFIRM"
}

/** `An agent recorded 3 decisions`. */
fun EvidenceDecisionReceiptWords.recordsHeading(count: Int): String = l10n.t(Projects.evidenceRecordsHeading, mapOf("count" to count))

/** From the first to the last, and how many were confirmed; what was sent back is its own run of ink ([recordsSentBack]). */
fun EvidenceDecisionReceiptWords.recordsSummary(decided: List<JsonObject>, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(),
    locale: Locale = Locale.getDefault()): String {
    fun time(record: JsonObject) = record.text("decidedAt").orEmpty().let { OwnerReview.receiptTime(it, now, zone, locale) ?: it }
    val confirmed = decided.count(DecisionRecords::confirmed)
    return listOfNotNull(
        l10n.t(Projects.evidenceRecordsSpan, mapOf("from" to time(decided.first()), "to" to time(decided.last()))),
        when (confirmed) {
            decided.size -> l10n.t(Projects.evidenceRecordsAllConfirmed)
            0 -> null
            else -> l10n.t(Projects.evidenceRecordsConfirmed, mapOf("count" to confirmed))
        },
    ).joinToString(" · ")
}

/** `1 sent back`, or null when none was. */
fun EvidenceDecisionReceiptWords.recordsSentBack(decided: List<JsonObject>): String? =
    decided.count { !DecisionRecords.confirmed(it) }.takeIf { it > 0 }?.let { l10n.t(Projects.evidenceRecordsSentBack, mapOf("count" to it)) }

fun EvidenceDecisionReceiptWords.recordsEarlier(count: Int, open: Boolean): String =
    if (open) l10n.t(Projects.evidenceRecordsHideEarlier) else l10n.t(Projects.evidenceRecordsShowEarlier, mapOf("count" to count))

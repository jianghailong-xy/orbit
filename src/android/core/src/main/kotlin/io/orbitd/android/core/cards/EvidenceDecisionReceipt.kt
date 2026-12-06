package io.orbitd.android.core.cards

import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import kotlinx.serialization.json.JsonObject

/**
 * The record an answered revision of a task's evidence leaves in the conversation where it was decided
 * (OrbitKit `EvidenceDecisions` / `EvidenceDecisionReceiptCard`, web `EvidenceDecisionReceipt`).
 */
object EvidenceDecisionReceipt {
    const val recordedHeading = "Decision recorded"
    const val agentRecordedHeading = "An agent recorded a decision"
    const val confirmAction = "Confirm done"
    const val sendBackAction = "Send back"
    const val receiptNoteLabel = "Note"
    const val receiptReasonLabel = "the reason it was sent back"

    fun recordedByAgent(decided: JsonObject): Boolean = decided.text("decidedByType") == "AGENT"

    fun heading(decided: JsonObject): String = if (recordedByAgent(decided)) agentRecordedHeading else recordedHeading

    /** Which answer, to which revision, and when (`Confirm done · rev 2 · 9:45 AM`). */
    fun receiptLine(decided: JsonObject, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault()): String {
        val action = if (decided.text("decision") == "CONFIRM") confirmAction else sendBackAction
        val revision = decided.text("evidenceRevision").orEmpty()
        val at = decided.text("decidedAt").orEmpty()
        val time = OwnerReview.receiptTime(at, now, zone, locale) ?: at
        return "$action · rev $revision · $time"
    }

    fun note(decided: JsonObject): String? = decided.text("note")?.takeIf { it.isNotEmpty() }

    fun noteLabel(decided: JsonObject): String = if (decided.text("decision") == "CONFIRM") receiptNoteLabel else receiptReasonLabel

    fun noteToggle(decided: JsonObject, open: Boolean): String =
        "${if (open) "Hide" else "Show"} the ${if (decided.text("decision") == "CONFIRM") "note" else "reason"}"

    fun noteLine(decided: JsonObject, note: String): String = "${noteLabel(decided)}：$note"
}

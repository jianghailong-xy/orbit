package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import kotlinx.serialization.json.JsonObject

/**
 * The record an answered revision of a task's evidence leaves in the conversation where it was decided
 * (OrbitKit `EvidenceDecisions` / `EvidenceDecisionReceiptCard`, web `EvidenceDecisionReceipt`).
 */
/** The receipt's words in [l10n]'s language; [EvidenceDecisionReceipt] is the English set. */
open class EvidenceDecisionReceiptWords(val l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)) {
    val recordedHeading get() = l10n.t(Projects.evidenceDecisionRecordedHeading)
    val agentRecordedHeading get() = l10n.t(Projects.evidenceDecisionAgentRecorded)
    val confirmAction get() = l10n.t(Projects.evidenceDecisionConfirm)
    val sendBackAction get() = l10n.t(Projects.evidenceDecisionSendBack)
    val receiptNoteLabel get() = l10n.t(Projects.evidenceReceiptNoteLabel)
    val receiptReasonLabel get() = l10n.t(Projects.evidenceReceiptReasonLabel)

    fun recordedByAgent(decided: JsonObject): Boolean = decided.text("decidedByType") == "AGENT"

    fun heading(decided: JsonObject): String = if (recordedByAgent(decided)) agentRecordedHeading else recordedHeading

    /** Which answer, to which revision, and when (`Confirm done · rev 2 · 9:45 AM`). */
    fun receiptLine(decided: JsonObject, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(),
        locale: Locale = Locale.getDefault()): String {
        val action = if (decided.text("decision") == "CONFIRM") confirmAction else sendBackAction
        val revision = decided.text("evidenceRevision").orEmpty()
        val at = decided.text("decidedAt").orEmpty()
        val time = OwnerReview.receiptTime(at, now, zone, locale) ?: at
        return "$action · ${l10n.t(Projects.evidenceDecisionRev, mapOf("revision" to revision))} · $time"
    }

    fun note(decided: JsonObject): String? = decided.text("note")?.takeIf { it.isNotEmpty() }

    fun noteToggle(decided: JsonObject, open: Boolean): String = l10n.t(if (decided.text("decision") == "CONFIRM") {
        if (open) Projects.evidenceReceiptHideNote else Projects.evidenceReceiptShowNote
    } else if (open) Projects.evidenceReceiptHideReason else Projects.evidenceReceiptShowReason)

    /** `Note: …` under a confirmation, `Reason: …` under a send-back. */
    fun noteLine(decided: JsonObject, note: String): String =
        l10n.t(if (decided.text("decision") == "CONFIRM") Projects.evidenceReceiptNote else Projects.evidenceReceiptReason, mapOf("note" to note))
}

object EvidenceDecisionReceipt : EvidenceDecisionReceiptWords()

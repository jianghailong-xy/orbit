package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Sessions
import kotlinx.serialization.json.JsonObject

/** OrbitAskPreview.swift's server-count wording; no local scheduling guesses. The kinds are [BatchReview.impactRows]', so the
 * line a preview shows and the rows a review draws cannot drift apart. */
fun batchImpactLines(preview: JsonObject, l10n: OrbitL10n = englishWords): List<String> =
    BatchReview.impactRows(preview).map { batchImpactText(it, preview, l10n) }

/** One consequence's whole sentence in the UI language. */
fun batchImpactText(row: BatchImpactRow, preview: JsonObject, l10n: OrbitL10n = englishWords): String {
    fun count(key: String) = preview.number(key) ?: 0
    return when (row.kind) {
        BatchImpactRow.Kind.STARTING -> l10n.t(Sessions.approvalImpactStarting, mapOf("count" to count("startingNow")))
        BatchImpactRow.Kind.WAITING -> l10n.t(Sessions.approvalImpactWaiting, mapOf("count" to count("blocked")))
        BatchImpactRow.Kind.MANUAL_START -> l10n.t(Sessions.approvalImpactManual, mapOf("count" to count("needsManualStart")))
        BatchImpactRow.Kind.CANNOT_RUN -> l10n.t(Sessions.approvalImpactCannotRun, mapOf("count" to count("notDispatchable")))
    }
}

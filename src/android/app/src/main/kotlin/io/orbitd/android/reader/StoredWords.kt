package io.orbitd.android.reader

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions

/**
 * The lines the transcript's own reading writes in English and keeps as text, in the reader's language: its views draw them through
 * here (OrbitKit `StoredWords`). An engine's or the server's own words are themselves.
 */
internal object StoredWords {
    const val STEPS_INCOMPLETE_NOTICE_KIND = "antigravity-steps-incomplete"
    const val STEPS_INCOMPLETE_NOTICE = "Antigravity ended this turn with steps still in progress."
    private val en = OrbitL10n(UiLanguage.EN)
    private val lines = listOf(Sessions.transcriptTurnEndedWithoutReply, Sessions.transcriptRunnerUpdateResume, Sessions.messageNotAnswered,
        Sessions.transcriptPositionFailed, Sessions.transcriptMessageNotHere, Sessions.transcriptStepsIncomplete).associateBy { en.t(it) }

    /** An error, a notice, or why a message was not sent. */
    fun line(text: String, l10n: OrbitL10n): String = lines[text]?.let { l10n.t(it) } ?: withheldDiffs(text, l10n) ?: text

    /** A diagnostic row's label, `Startup · mcp · E_TIMEOUT`: the phase is Orbit's word, the rest the engine's. */
    fun diagnosticLabel(label: String, l10n: OrbitL10n): String {
        val startup = en.t(Sessions.transcriptDiagnosticStartup)
        return if (label == startup || label.startsWith("$startup · ")) l10n.t(Sessions.transcriptDiagnosticStartup) + label.removePrefix(startup)
            else label
    }

    /** Why a call failed, where Orbit's own words stand for the engine's ([ToolFailureSummary], `ToolReceiptError`); any other reason
     * is its own words. */
    fun failureReason(reason: String, l10n: OrbitL10n): String = failureReasons[reason]?.let { l10n.t(it) } ?: reason
    private val failureReasons = listOf(Sessions.transcriptInvalidPatch, Sessions.transcriptExpectedLinesNotFound,
        Sessions.transcriptPatchVerificationFailed, Sessions.transcriptToolCallFailed).associateBy { en.t(it) }

    private fun withheldDiffs(line: String, l10n: OrbitL10n): String? {
        if (!line.startsWith("Orbit held back the diff")) return null
        val count = line.split(' ').firstNotNullOfOrNull { it.toIntOrNull() } ?: return null
        val params = mapOf("count" to count)
        return if (line == en.t(Sessions.transcriptDiffsWithheld, params)) l10n.t(Sessions.transcriptDiffsWithheld, params) else null
    }
}

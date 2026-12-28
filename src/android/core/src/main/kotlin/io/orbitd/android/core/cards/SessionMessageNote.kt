package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Sessions

/**
 * Another session's message carries a block delivery appended for the agent (apiserver `sessionMessageBlock`), which only says
 * what the card already shows the reader — who sent it, its task, the request — so the card does not fold it under itself
 * (owner, 2026-11-12; docs/mocks/session-message-attached-line; web `splitSessionMessageNote`, OrbitKit `SessionMessageCard.splitNote`).
 */
object SessionMessageNote {
    /** [rest] is whatever else delivery appended, still folded under the card; [narrower] the card's line for a narrower sender. */
    data class Split(val rest: String, val narrower: String?)

    private val BLOCK = Regex("<orbit-session-message\\b[^>]*>[\\s\\S]*?</orbit-session-message>")
    private val NARROWER = Regex("The sender runs in (\\S+), which is narrower than this session's (\\S+)\\.")

    /** The permission modes as the mode picker names them (web `MODE_OPTIONS`, OrbitKit `AgentDefaults.label`). */
    private val MODE_LABELS = mapOf("default" to Sessions.pickerModeDefault, "acceptEdits" to Sessions.pickerModeAcceptEdits,
        "plan" to Sessions.pickerModePlan, "auto" to Sessions.pickerModeAuto, "dontAsk" to Sessions.pickerModeDontAsk,
        "bypassPermissions" to Sessions.pickerModeBypass)

    fun narrower(from: String, to: String, l10n: OrbitL10n = englishWords): String {
        fun label(mode: String) = MODE_LABELS[mode]?.let { l10n.t(it) } ?: mode
        return l10n.t(Sessions.messageNarrower, mapOf("from" to label(from), "to" to label(to)))
    }

    fun split(note: String?, l10n: OrbitL10n = englishWords): Split {
        if (note == null) return Split("", null)
        val narrower = BLOCK.findAll(note).firstNotNullOfOrNull { NARROWER.find(it.value) }
        return Split(BLOCK.replace(note, "").trim(), narrower?.let { narrower(it.groupValues[1], it.groupValues[2], l10n) })
    }
}

package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import kotlinx.serialization.json.JsonObject

/**
 * What a skip would let through, read off the `orbit_integration_skip_merge_check` ask (OrbitKit `SkipMergeCheckPreview`, web
 * `SkipMergeCheckBody`). The runner reads it from the project and the landing before it files the card (`runner-go/mcp.go`,
 * `skipMergeCheckFacts`): the command that would NOT run, verbatim, what it said last time, and the agent's reason. A missing
 * field reads as empty; [mainBranch] is the branch's name, `main` where the card names none.
 */
data class SkipMergeCheckCard(val projectTitle: String, val taskTitle: String, val checkCommand: String, val failure: String,
    val reason: String, val mainBranch: String) {
    /** The heading holds one line, so the task's name takes the row under it. */
    fun taskLine(l10n: OrbitL10n) = taskTitle.ifEmpty { l10n.t(Sessions.approvalSkipTaskFallback) }
    fun projectLine(l10n: OrbitL10n) = projectTitle.takeIf { it.isNotEmpty() }?.let { l10n.t(Sessions.approvalSkipIn, mapOf("project" to it)) }
    fun note(l10n: OrbitL10n) = l10n.t(Sessions.approvalSkipNote, mapOf("branch" to mainBranch))
    /** What a refusal names, ahead of the reason to be typed. */
    fun declineName(l10n: OrbitL10n) = taskTitle.ifEmpty { l10n.t(Sessions.cardsBusinessThisLanding) }
    val taskLine get() = taskLine(ENGLISH)
    val projectLine get() = projectLine(ENGLISH)
    val note get() = note(ENGLISH)
    val declineName get() = declineName(ENGLISH)
    private companion object { val ENGLISH = OrbitL10n(UiLanguage.EN) }
}

/** The skip card's names and words ([SkipMergeCheckWords] in the reader's language, English here). The server reads the card back
 * by id, so there is no standing yes to offer. */
open class SkipMergeCheckWords(val l10n: OrbitL10n) {
    val heading get() = l10n.t(Sessions.approvalSkipTitle)
    val commandCaption get() = l10n.t(Sessions.approvalSkipCommand)
    val reasonCaption get() = l10n.t(Sessions.approvalSkipReason)
    val action get() = l10n.t(Sessions.approvalSkipAction)
}

object SkipMergeCheckCards : SkipMergeCheckWords(OrbitL10n(UiLanguage.EN)) {
    const val tool = "orbit_integration_skip_merge_check"

    fun read(input: JsonObject): SkipMergeCheckCard {
        fun text(key: String) = input.text(key).orEmpty()
        return SkipMergeCheckCard(text("projectTitle"), text("taskTitle"), text("checkCommand"), text("failure"), text("reason"),
            input.text("mainBranch")?.removePrefix("refs/heads/")?.takeIf { it.isNotEmpty() } ?: "main")
    }
}

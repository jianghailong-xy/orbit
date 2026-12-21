package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.schedule.StartWhenCardLines

/** The English the approval cards' words default to. */
internal val englishWords = OrbitL10n(UiLanguage.EN)

/** The card model's own headings and presses, which it keeps in English (`CardCatalog`, `CardVerb.label`), in the UI language: said
 * where a card is drawn. Anything it has no words for stays as the model has it. */
object ApprovalWords {
    fun title(card: InteractionCard, l10n: OrbitL10n = englishWords): String {
        if (card.family == CardFamily.QUESTION_RECORD) return CoordinatorQuestions.recordHeading(card.source, l10n)
        val tool = card.source.text("toolName")
        if (!card.key.startsWith("approval:") || tool == null) return card.title
        return when (card.family) {
            CardFamily.QUESTION -> l10n.t(Sessions.approvalInputNeeded)
            CardFamily.PLAN -> l10n.t(Sessions.approvalPlanReadyTitle)
            // A task that starts on a condition has its own heading (`ConditionCopy.createTaskTitle`), which stays the model's.
            CardFamily.CREATE -> when {
                tool != "orbit_task_create" -> l10n.t(Sessions.approvalCreateThisProject)
                StartWhenCardLines.ofCreateInput(card.source.obj("input") ?: emptyObject) != null -> card.title
                else -> l10n.t(Sessions.approvalCreateThisTask)
            }
            CardFamily.BATCH -> l10n.t(Sessions.approvalCreateTheseTasks)
            CardFamily.DAG -> l10n.t(Sessions.approvalDagChange)
            CardFamily.BLOCKER -> l10n.t(Sessions.approvalBlockerResolveThis)
            CardFamily.DELETE -> DeleteCards.title(tool, l10n)
            CardFamily.WORKSPACE_WRITE -> WorkspaceWriteCards.title(tool, l10n)
            CardFamily.PROVIDER -> ProviderWriteCards.title(tool, l10n)
            else -> if (ToolCalls.plain(tool)) ToolCalls.heading(tool, card.source.obj("input") ?: emptyObject, l10n) else card.title
        }
    }

    fun verb(verb: CardVerb, l10n: OrbitL10n = englishWords): String = when (verb) {
        CardVerb.ALLOW -> l10n.t(Sessions.approvalAllow)
        CardVerb.DENY -> l10n.t(Sessions.approvalDeny)
        CardVerb.REMEMBER -> l10n.t(Sessions.approvalAllowRemember).trim()
        CardVerb.ANSWER -> l10n.t(Sessions.approvalQuestionSubmit)
        CardVerb.APPROVE_PLAN -> l10n.t(Sessions.approvalPlanApprove)
        CardVerb.KEEP_PLANNING -> l10n.t(Sessions.approvalPlanKeep)
        CardVerb.CREATE_TASK -> l10n.t(Sessions.approvalCreateTask)
        CardVerb.CREATE_AND_START -> l10n.t(Sessions.approvalCreateAndStart)
        CardVerb.CREATE_PROJECT -> l10n.t(Sessions.approvalCreateProject)
        CardVerb.CREATE_BATCH -> l10n.t(Sessions.approvalCreateTasks)
        CardVerb.CHANGE_DAG -> l10n.t(Sessions.approvalDagApply)
        CardVerb.RESOLVE_BLOCKER -> l10n.t(Sessions.approvalBlockerResolveTitle)
        CardVerb.DELETE_IT -> l10n.t(Sessions.approvalDeleteIt)
        CardVerb.SAVE_CHANGES -> l10n.t(Sessions.approvalSaveChanges)
        CardVerb.CREATE_WORKSPACE -> l10n.t(Sessions.approvalCreateIt)
        CardVerb.ADD_PROVIDER -> l10n.t(Sessions.approvalProviderAdd)
        CardVerb.CHAT -> l10n.t(Sessions.ownerRequestChat)
        CardVerb.OWNER_ANSWER -> l10n.t(Sessions.ownerRequestSendAnswer)
        else -> verb.label
    }

    /** A card's status line: the one a card keeps once the server stopped publishing it, in the UI language. */
    fun status(status: String, l10n: OrbitL10n = englishWords): String =
        if (status == CardPreviews.stale) l10n.t(Sessions.approvalStaleStatus) else status

    private val agoWords = Regex("""^(\d+)([smhd])(?: (\d+)[mh])? ago$""")

    /** An `ago` line ("just now", "12m ago", "3h 20m ago") in the UI language (web `localizedAgo`). Anything else keeps its own words. */
    fun ago(text: String, l10n: OrbitL10n = englishWords): String {
        if (text == "just now") return l10n.t(Sessions.ownerRequestJustNow)
        val (count, unit, rest) = agoWords.matchEntire(text)?.destructured ?: return text
        val span = when (unit) {
            "s" -> l10n.t(Sessions.ownerRequestSpanSeconds, mapOf("count" to count))
            "m" -> l10n.t(Sessions.ownerRequestSpanMinutes, mapOf("count" to count))
            "h" -> if (rest.isEmpty()) l10n.t(Sessions.ownerRequestSpanHours, mapOf("count" to count))
                else l10n.t(Sessions.ownerRequestSpanHoursMinutes, mapOf("hours" to count, "minutes" to rest))
            else -> if (rest.isEmpty()) l10n.t(Sessions.ownerRequestSpanDays, mapOf("count" to count))
                else l10n.t(Sessions.ownerRequestSpanDaysHours, mapOf("days" to count, "hours" to rest))
        }
        return l10n.t(Sessions.ownerRequestAgo, mapOf("span" to span))
    }
}

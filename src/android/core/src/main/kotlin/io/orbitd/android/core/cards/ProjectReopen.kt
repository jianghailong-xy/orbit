package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import java.time.Instant
import java.time.chrono.IsoChronology
import java.time.format.DateTimeFormatterBuilder
import java.time.format.FormatStyle
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

open class ProjectReopenWords(val l10n: OrbitL10n) {
    fun title(projectTitle: String) = l10n.t(Projects.reopenHeading, mapOf("title" to projectTitle))
    val whyLabel get() = l10n.t(Projects.landingChangeWhy)
    val plannedWorkLabel get() = l10n.t(Projects.reopenPlannedWork)
    fun agentSays(why: String) = l10n.t(Sessions.approvalSettingsAgentSays, mapOf("why" to why))
    val reopen get() = l10n.t(Sessions.ownerRequestReopen)
    val chat get() = l10n.t(Sessions.approvalChatEmoji)
    val declinePlaceholder get() = l10n.t(Sessions.approvalSettingsDeclinePlaceholder)
    val decline get() = l10n.t(Sessions.ownerRequestDecline)
    val keep get() = l10n.t(Sessions.ownerRequestKeepIt)
    val projectPageRow get() = l10n.t(Projects.reopenRowTitle)
    val declined get() = l10n.t(Sessions.ownerRequestDeclined)

    /** "↺ Reopen project …?" once, whether or not the server's title already carries the mark. */
    fun heading(title: String) = if (title.startsWith("↺")) title else "↺ $title"

    /** "DONE since Nov 18" / "Cancelled since Nov 18". */
    fun settledLine(status: String?, settledAt: String?, zone: ZoneId = ZoneId.systemDefault()): String {
        val cancelled = status == "CANCELLED"
        val at = OwnerRequests.parse(settledAt) ?: return l10n.t(if (cancelled) Common.statusCancelled else Projects.projectStatusTagDone)
        return l10n.t(if (cancelled) Projects.reopenCancelledSince else Projects.reopenDoneSince, mapOf("date" to monthDay(at, zone)))
    }

    /** "Asked by <session>" outside that session; null when no title is known. */
    fun askedBy(title: String?): String? = title?.takeIf { it.isNotEmpty() }?.let { l10n.t(Projects.reopenAskedByPlain, mapOf("title" to it)) }

    /** "Also asked by A, B" for the askers after the first; null for a lone asker. */
    fun alsoAskedBy(titles: List<String>): String? = titles.takeIf { it.isNotEmpty() }?.let {
        l10n.t(Projects.reopenAlsoAskedBy, mapOf("titles" to it.joinToString(l10n.t(Sessions.ownerRequestListSeparator))))
    }

    /** The collapsed line once answered: "Reopened · Nov 23 14:02" or "Declined: <reason>". */
    fun outcomeLine(request: OwnerRequest, zone: ZoneId = ZoneId.systemDefault()): String {
        val note = request.resolutionNote?.trim().orEmpty()
        return when (request.state) {
            "DECLINED" -> if (note.isEmpty()) declined else l10n.t(Sessions.ownerRequestDeclinedNote, mapOf("note" to note))
            "DONE" -> OwnerRequests.parse(request.resolvedAt)?.let {
                l10n.t(Projects.reopenOutcomeReopenedAt, mapOf("time" to "${monthDay(it, zone)} ${clock(it, zone)}"))
            } ?: l10n.t(Projects.reopenOutcomeReopened)
            "EXPIRED" -> l10n.t(Sessions.ownerRequestExpiredUnanswered)
            "WITHDRAWN" -> if (note.isEmpty()) l10n.t(Sessions.ownerRequestWithdrawn) else l10n.t(Sessions.ownerRequestWithdrawnNote, mapOf("note" to note))
            else -> ""
        }
    }

    /** "Nov 18" in English; the language's own month-and-day otherwise (the year cut from its long date pattern). */
    private fun monthDay(at: Instant, zone: ZoneId): String {
        val locale = Locale.forLanguageTag(l10n.language.tag)
        if (l10n.language == UiLanguage.EN) return DateTimeFormatter.ofPattern("MMM d", locale).withZone(zone).format(at)
        val pattern = DateTimeFormatterBuilder.getLocalizedDateTimePattern(FormatStyle.LONG, null, IsoChronology.INSTANCE, locale)
            .replace(Regex("^[^M]*y+[^M]*"), "")
        return DateTimeFormatter.ofPattern(pattern, locale).withZone(zone).format(at)
    }
    private fun clock(at: Instant, zone: ZoneId) = DateTimeFormatter.ofPattern("HH:mm", Locale.forLanguageTag(l10n.language.tag)).withZone(zone).format(at)
}

/**
 * The PROJECT_REOPEN owner request on Android (docs/project-reopen-request-design.md §6): an agent asking the owner to reopen a settled
 * project. The words of its card and the rules over its payload, with no view in them. iOS `ProjectReopenRequest.swift` (OrbitKit); web card.
 */
object ProjectReopenCopy : ProjectReopenWords(OrbitL10n(UiLanguage.EN))

/** What a PROJECT_REOPEN request's payload holds: `{projectId, statusAtAsk, settledAt, plannedWork, askers}`. */
data class ProjectReopenFacts(val projectId: String, val statusAtAsk: String?, val settledAt: String?, val plannedWork: String,
    val askers: List<Asker>) {
    data class Asker(val sessionId: String, val title: String?)

    /** The titles of the askers after the one whose card this is. */
    fun otherAskerTitles(besides: String): List<String> =
        askers.filter { it.sessionId != besides }.mapNotNull { it.title }.filter { it.isNotEmpty() }

    companion object {
        private fun JsonObject.str(key: String) = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

        /** Null for a request that is not a PROJECT_REOPEN or whose payload names no project. */
        fun of(request: OwnerRequest): ProjectReopenFacts? {
            if (request.kind != OwnerRequests.PROJECT_REOPEN) return null
            val payload = request.payload as? JsonObject
            val projectId = payload?.str("projectId") ?: request.projectId ?: return null
            val askers = (payload?.get("askers") as? JsonArray).orEmpty().mapNotNull { row ->
                val obj = row as? JsonObject ?: return@mapNotNull null
                obj.str("sessionId")?.let { Asker(it, obj.str("title")) }
            }
            return ProjectReopenFacts(projectId, payload?.str("statusAtAsk"), payload?.str("settledAt"), payload?.str("plannedWork").orEmpty(), askers)
        }

        /** The pending PROJECT_REOPEN requests of one project, newest first: what its page draws as its row. */
        fun pending(requests: List<OwnerRequest>, projectId: String): List<OwnerRequest> {
            val key = OwnerRequests.key(projectId)
            return requests.filter { it.kind == OwnerRequests.PROJECT_REOPEN && it.pending && of(it)?.let { f -> OwnerRequests.key(f.projectId) == key } == true }
                .sortedByDescending { OwnerRequests.parse(it.createdAt) ?: Instant.MIN }
        }
    }
}

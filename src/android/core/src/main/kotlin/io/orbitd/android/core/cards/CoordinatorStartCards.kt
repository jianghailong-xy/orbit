package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.core.teams.TeamAccounts
import kotlinx.serialization.json.*
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

// The three cards a coordinator conversation draws after a project starts (board docs/mocks/ios-project-page-and-coordinator-cards/
// board-4): the criteria decision's receipt, the receipt the start left, and Project started. Every word is OrbitKit's
// (`CriteriaDecisions`, `AcceptanceConfirmations`, `ProjectStartedCard`), which is web's; the shared fixtures
// criteria-decision-receipt.fixture.json and coordinator-start-cards.fixture.json hold the three clients to the same cases.

/** One run of a criterion's words: what stayed, what the change dropped (struck through) and what it brought (underlined). */
data class CriterionRun(val side: Side, val text: String) {
    enum class Side { KEPT, REMOVED, ADDED }
}

/**
 * The receipt an answered criteria proposal leaves (OrbitKit `CriteriaDecisionReceiptCard`, web `CriteriaDecisionReceipt`): orange like
 * the question it answers (decision D1 A), the verdict and its check mark green, and under it, folded, what the answer was about.
 */
open class CriteriaReceiptWords(val l10n: OrbitL10n, private val reader: TeamAccounts.Reader? = null) {
    protected fun t(key: String, args: Map<String, Any> = emptyMap()) = l10n.t(key, args)

    val heading get() = t(Sessions.approvalDecisionRecorded)
    val provenance get() = t(Sessions.transcriptFromOrbit)
    val approvedLead get() = t(Projects.criteriaSettledApprovedLead)
    val refusedLead get() = t(Projects.criteriaSettledRefusedLead)
    val noBeforeWords get() = t(Projects.criteriaSettledNoBeforeWords)
    val nothingApplied get() = t(Projects.criteriaSettledNothingApplied)
    val droppedWordsGone get() = t(Projects.criteriaSettledWordsGone)
    val legend get() = t(Projects.criteriaDecisionLegend)
    val methodLabel get() = t(Projects.criteriaDecisionMethod)
    val rewordedWord get() = t(Projects.criteriaDecisionWordReworded)
    val droppedWord get() = t(Projects.criteriaDecisionWordDropped)
    val addedWord get() = t(Projects.criteriaDecisionWordAdded)
    val rewordedLabel get() = t(Projects.criteriaDecisionRewordedLabel)
    val addedLabel get() = t(Projects.criteriaDecisionAddedLabel)
    val droppedLabel get() = t(Projects.criteriaDecisionDroppedLabel)
    private val nothingMoves get() = t(Projects.criteriaDecisionNothingMoves)

    /** "✓ Approved by you at 11/19 23:45" (OrbitKit `receiptLine`): the date before the clock when it is not today (D4 A). */
    fun line(settled: JsonObject, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault()): String {
        val at = settled.text("decidedAt").orEmpty()
        val time = OwnerReview.receiptTime(at, now, zone, locale) ?: at
        val approved = settled.text("decision") == "APPROVE"
        reader?.decidedBy(settled.text("decidedById"), l10n)?.let { name ->
            return t(if (approved) Projects.criteriaDecisionApprovedByMember else Projects.criteriaDecisionRefusedByMember,
                mapOf("name" to name, "time" to time))
        }
        return t(if (approved) Projects.criteriaDecisionApprovedByYou else Projects.criteriaDecisionRefusedByYou,
            mapOf("time" to time))
    }

    private fun lead(settled: JsonObject) = if (settled.text("decision") == "APPROVE") approvedLead else refusedLead

    private fun changeWord(change: String?) = when (change) { "REWORDED" -> rewordedWord; "ADDED" -> addedWord; else -> droppedWord }

    /** "criterion 5 reworded": the one criterion a decision moved, named. */
    private fun oneMoved(ordinal: Int, change: String?) = t(when (change) {
        "REWORDED" -> Projects.criteriaSettledOneReworded; "ADDED" -> Projects.criteriaSettledOneAdded; else -> Projects.criteriaSettledOneDropped
    }, mapOf("ordinal" to ordinal.toString()))

    /** The proposal's closed line when the record kept no diff (web `settledSummary`). */
    fun summary(settled: JsonObject): String {
        val lead = lead(settled)
        val proposal = settled.obj("proposal") ?: return lead
        val counts = listOfNotNull(
            proposal.number("rewordedCount")?.takeIf { it > 0 }?.let { t(Projects.criteriaDecisionCountReworded, mapOf("count" to it.toString())) },
            proposal.number("droppedCount")?.takeIf { it > 0 }?.let { t(Projects.criteriaDecisionCountDropped, mapOf("count" to it.toString())) },
            proposal.number("addedCount")?.takeIf { it > 0 }?.let { t(Projects.criteriaDecisionCountAdded, mapOf("count" to it.toString())) },
        )
        val changed = proposal.objects("changed")
        val only = changed.singleOrNull()
        val ordinal = only?.number("ordinal")
        val moved = if (ordinal != null) oneMoved(ordinal, only.text("change"))
            else counts.ifEmpty { listOf(nothingMoves) }.joinToString(t(Sessions.ownerRequestListSeparator))
        val unchanged = proposal.number("unchangedCount") ?: 0
        return "$lead · $moved · ${t(Projects.criteriaSettledUnchanged, mapOf("count" to unchanged))}"
    }

    /** The fold, or null where the record says nothing of what was answered — an empty fold promises something behind it. */
    fun fold(settled: JsonObject): CriteriaReceipt.Fold? {
        val stored = settled.obj("diff")
        val diff = stored?.takeIf { it.text("state") == "SNAPSHOT" }?.obj("diff")
        if (diff != null) {
            val entries = diff.objects("entries")
            val rows = entries.filter { it.text("change") != "SAME" }.map { entry ->
                val change = entry.text("change")
                val fields = entry.strings("changed")
                val plain = (entry.obj("proposed") ?: entry.obj("onRecord"))?.text("text").orEmpty()
                CriteriaReceipt.Row(entry.number("ordinal"),
                    if (change == "CHANGED" && "text" in fields) runs(entry, "text") else listOf(CriterionRun(CriterionRun.Side.KEPT, plain)),
                    when (change) { "CHANGED" -> rewordedLabel; "NEW" -> addedLabel; "REMOVED" -> droppedLabel; else -> "" },
                    if ("verificationMethod" in fields) runs(entry, "verificationMethod") else null)
            }
            val same = entries.filter { it.text("change") == "SAME" }.map {
                CriteriaReceipt.Row(it.number("ordinal"), listOf(CriterionRun(CriterionRun.Side.KEPT, it.obj("proposed")?.text("text").orEmpty())), "")
            }
            return CriteriaReceipt.Fold("${lead(settled)} · ${CardPreviews.changeSummary(diff, l10n)}",
                legend.takeIf { entries.any { it.text("change") == "CHANGED" } }, rows,
                same.takeIf { it.isNotEmpty() }?.let { unchangedLine(it.size) }, same,
                nothingApplied.takeIf { settled.text("decision") != "APPROVE" })
        }
        val proposal = settled.obj("proposal") ?: return null
        val changed = proposal.objects("changed")
        val placed = changed.filter { it.number("ordinal") != null }.map {
            CriteriaReceipt.Row(it.number("ordinal"), listOf(CriterionRun(CriterionRun.Side.KEPT, it.text("text").orEmpty())), changeWord(it.text("change")))
        }
        val dropped = changed.filter { it.number("ordinal") == null }.map {
            CriteriaReceipt.Row(null, listOf(CriterionRun(CriterionRun.Side.KEPT, droppedWordsGone)), changeWord(it.text("change")))
        }
        return CriteriaReceipt.Fold(summary(settled), null, placed + dropped, null, emptyList(),
            (if (settled.text("decision") != "APPROVE") "$nothingApplied " else "") + noBeforeWords)
    }

    /** "2 criteria are unchanged by this proposal" (OrbitKit `unchangedLine`). */
    fun unchangedLine(count: Int) = t(Projects.criteriaDecisionUnchangedLine, mapOf("count" to count))

    /** The server's cut of one rewritten field, or — from a server older than the cut — both versions whole (OrbitKit `rewriteRuns`). */
    private fun runs(entry: JsonObject, field: String): List<CriterionRun> {
        entry.objects("rewrites").firstOrNull { it.text("field") == field }?.objects("segments")?.takeIf { it.isNotEmpty() }?.let { cut ->
            return cut.map { CriterionRun(when (it.text("side")) {
                "REMOVED" -> CriterionRun.Side.REMOVED; "ADDED" -> CriterionRun.Side.ADDED; else -> CriterionRun.Side.KEPT }, it.text("text").orEmpty()) }
        }
        val was = entry.obj("onRecord")?.text(field).orEmpty()
        val now = entry.obj("proposed")?.text(field).orEmpty()
        return listOfNotNull(was.takeIf { it.isNotEmpty() }?.let { CriterionRun(CriterionRun.Side.REMOVED, it) },
            now.takeIf { it.isNotEmpty() }?.let { CriterionRun(CriterionRun.Side.ADDED, it) })
    }
}

object CriteriaReceipt : CriteriaReceiptWords(OrbitL10n(UiLanguage.EN)) {
    /** The tones it is drawn in: the frame and head in the warning tone, the verdict in the success tone. */
    enum class Tone { WARNING, SUCCESS }
    val tone = Tone.WARNING
    val verdictTone = Tone.SUCCESS

    /** One criterion the fold lists: the server's ordinal (none on a dropped one), its words, its badge, and its procedure where that moved. */
    data class Row(val ordinal: Int?, val words: List<CriterionRun>, val badge: String, val method: List<CriterionRun>? = null) {
        val text: String get() = words.joinToString("") { it.text }
    }

    /** The fold "What this approved · …": its closed line, the legend where a row is struck through, the moved rows, the untouched ones
     * behind their own fold (a stored diff only), and the quiet note under them. */
    data class Fold(val summary: String, val legend: String?, val rows: List<Row>, val unchangedLine: String?, val unchanged: List<Row>,
        val note: String?)
}

/**
 * The record a confirmation of the project's criteria leaves (OrbitKit `AcceptanceConfirmationReceiptCard`, web
 * `AcceptanceConfirmationReceipt`): blue, a green tick, what it was — "You started the project on 5 criteria", or what a later
 * confirmation confirmed — the settings a start was pressed with, who and when, and the fold of what was confirmed.
 */
open class StartReceiptWords(val l10n: OrbitL10n, private val reader: TeamAccounts.Reader? = null) {
    /** The member of a team who confirmed, where that is not the reader. */
    private fun member(confirmation: JsonObject) = reader?.decidedBy(confirmation.text("confirmedById"), l10n)

    val heading get() = l10n.t(Sessions.approvalDecisionRecorded)

    /** A start says it started the project; any other confirmation says what it confirmed (OrbitKit `receiptLine`). */
    fun line(confirmation: JsonObject): String =
        if (StartReceipt.isStart(confirmation)) CardPreviews.startedLine(StartReceipt.count(confirmation), l10n, member(confirmation))
        else CardPreviews.reconfirmedLine(StartReceipt.count(confirmation), confirmation.obj("changes"), l10n, member(confirmation))

    /** "by you at 11/16 23:45"; "by you" where the moment cannot be read (OrbitKit `receiptStamp`). */
    fun stamp(time: String?) = if (time == null) l10n.t(Projects.confirmReceiptByYou) else l10n.t(Projects.confirmReceiptByYouAt, mapOf("time" to time))

    fun stamp(confirmation: JsonObject, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault()): String {
        val time = confirmation.text("confirmedAt")?.let { OwnerReview.receiptTime(it, now, zone, locale) }
        val name = member(confirmation) ?: return stamp(time)
        return l10n.t(Projects.confirmReceiptByMemberAt, mapOf("name" to name, "time" to (time ?: confirmation.text("confirmedAt").orEmpty())))
    }

    /** The fold: what this confirmed, numbered, with its note and seal (`CardPreviews.receipt`). */
    fun fold(confirmation: JsonObject): AcceptanceReceipt? =
        CardPreviews.receipt(confirmation, StartReceipt.count(confirmation), confirmation.text("criteriaDigest"), l10n, member(confirmation))
}

object StartReceipt : StartReceiptWords(OrbitL10n(UiLanguage.EN)) {
    /** The record the acceptance read publishes (`acceptanceConfirmation.confirmation`), or null. */
    fun of(standing: JsonObject?): JsonObject? = standing?.obj("confirmation")?.takeIf { it.text("confirmedAt") != null && it.text("criteriaDigest") != null }

    fun count(confirmation: JsonObject) = confirmation.objects("criteriaMaterial").size

    /** Whether this confirmation record started the project (`startedWith != null`), vs a later re-confirmation. */
    fun isStart(confirmation: JsonObject) = confirmation.obj("startedWith") != null

    /** What a start was pressed with, as it recorded it, and which of those settings were not the coordinator's suggestion. */
    fun startedSettings(confirmation: JsonObject): JsonObject? = confirmation.obj("startedWith")?.obj("settings")
    fun startedDiffers(confirmation: JsonObject): List<String> = confirmation.obj("startedWith")?.strings("differsFromRequest").orEmpty()
}

/** An open task nothing starts but the coordinator. */
data class ProjectStartedTask(val id: String, val title: String)

/** One project start, as the control plane recorded it beside the turn (`projectStarted`; OrbitKit `ProjectStarted`, web
 * `parseProjectStarted`). A payload that is not a card parses as nothing. */
data class ProjectStarted(val by: String, val projectId: String, val projectTitle: String, val criteriaCount: Int?,
    val held: List<ProjectStartedTask>, val heldCount: Int, val settings: JsonObject?, val differsFromRequest: List<String>,
    /** The person who confirmed; null for the switch, and from a server that predates it. */
    val confirmedById: String? = null) {
    companion object {
        // `automatic` is not among them: every project is Automatic, so an old record that lists it marks nothing.
        private val settingKeys = listOf("line", "maxConcurrentTasks", "mergeCheckCommand")

        fun parse(card: JsonObject?): ProjectStarted? {
            card ?: return null
            val by = card.text("by")?.takeIf { it == "CONFIRMATION" || it == "SWITCH" } ?: return null
            val projectId = card.text("projectId")?.takeIf { it.isNotEmpty() } ?: return null
            val title = (card["projectTitle"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
            val held = card.objects("held").mapNotNull { row ->
                val id = row.text("id")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
                ProjectStartedTask(id, row.text("title") ?: return@mapNotNull null)
            }
            val settings = card.obj("settings")?.takeIf(::readable)
            return ProjectStarted(by, projectId, title, count(card["criteriaCount"]), held,
                maxOf(count(card["heldCount"]) ?: 0, held.size), settings,
                if (settings == null) emptyList() else settingKeys.filter { it in card.strings("differsFromRequest") },
                card.text("confirmedById"))
        }

        /** Settings this build can read, or none: drawn whole or not at all. `automatic` is not needed: a record may leave it out. */
        private fun readable(s: JsonObject) = (s.text("line") in setOf("PROJECT_BRANCH", "MAIN") || s["folderNotGit"] == JsonPrimitive(true)) && count(s["maxConcurrentTasks"]) != null &&
            (s["mergeCheckCommand"].let { it == null || it is JsonNull || (it as? JsonPrimitive)?.isString == true })

        private fun count(value: JsonElement?) = (value as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull?.takeIf { it >= 0 }

        /** The project id of a `CONFIRMATION` project-start user turn, or null for any other turn. */
        fun confirmationProject(event: RunEvent): String? =
            event.fields.obj("projectStarted")?.takeIf { event.type == "user" }?.let(::parse)
                ?.takeIf { it.by == "CONFIRMATION" }?.projectId
    }
}

/** What the Project started card says (OrbitKit `ProjectStartedCard`, web `ProjectStartedCard.tsx`). */
open class ProjectStartedWords(val l10n: OrbitL10n, private val reader: TeamAccounts.Reader? = null) {
    protected fun t(key: String, args: Map<String, Any> = emptyMap()) = l10n.t(key, args)

    val startedLabel get() = t(Projects.startStartedLabel)
    val switchedOnLabel get() = t(Projects.startStartedSwitchedOn)
    val kindConfirmation get() = t(Projects.startStartedKindConfirmation)
    val kindSwitch get() = t(Projects.startStartedKindSwitch)
    val noneHeld get() = t(Projects.startStartedNoneHeld)
    val notification get() = t(Projects.startStartedNotification)
    val undelivered get() = t(Sessions.ownerAnswerUndelivered)
    val told get() = t(Projects.startStartedTold)
    val showFewer get() = t(Projects.startStartedShowFewer)

    fun label(by: String) = if (by == "CONFIRMATION") startedLabel else switchedOnLabel
    fun kind(by: String) = if (by == "CONFIRMATION") kindConfirmation else kindSwitch
    fun heldLead(count: Int) = t(Projects.startStartedHeldLead, mapOf("count" to count))
    fun lead(card: ProjectStarted) = if (card.heldCount == 0) noneHeld else heldLead(card.heldCount)
    fun startedBy(card: ProjectStarted): String {
        val name = reader?.decidedBy(card.confirmedById, l10n)
        val by = if (name != null) mapOf("name" to name) else emptyMap()
        return when {
            card.by == "SWITCH" -> t(if (name != null) Projects.startStartedBySwitchByMember else Projects.startStartedBySwitch, by)
            card.criteriaCount == null -> t(if (name != null) Projects.startStartedByMember else Projects.startStartedByYou, by)
            else -> t(if (name != null) Projects.startStartedByMemberConfirming else Projects.startStartedByConfirming, by + mapOf("count" to card.criteriaCount))
        }
    }
    fun showMore(count: Int) = t(Projects.startStartedShowMore, mapOf("count" to count.toString()))
    fun moreInProject(count: Int) = t(Projects.startStartedMoreInProject, mapOf("count" to count.toString()))
    fun tasksToggle(card: ProjectStarted, expanded: Boolean): String? =
        if (card.held.size <= ProjectStartedCopy.tasksShown) null else if (expanded) showFewer else showMore(card.held.size - ProjectStartedCopy.tasksShown)
    /** "Started by you, confirming 5 criteria · a notification, not an interruption · 3m ago". */
    fun meta(card: ProjectStarted, relative: String? = null) = listOfNotNull(startedBy(card), notification, relative).joinToString(" · ")
}

object ProjectStartedCopy : ProjectStartedWords(OrbitL10n(UiLanguage.EN)) {
    const val tasksShown = 3
    /** The tasks the message did not list, which only the project page names. */
    fun unlisted(card: ProjectStarted) = card.heldCount - card.held.size
}

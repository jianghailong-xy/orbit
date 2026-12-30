package io.orbitd.android.projects

import io.orbitd.android.core.cards.*
import io.orbitd.android.core.teams.TeamAccounts
import kotlinx.serialization.json.*
import java.time.Instant
import java.time.ZoneId
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions

/** The done card's follow-up words — branchless work, findings grouped by criterion, Move to a follow-up… and
 * criteria met by confirmation (docs/mocks/project-done-landing-untracked ③④, docs/mocks/project-done-followups 01–03). Each is
 * named as the web's old constant in src/web/src/lib/projectDone.ts and holds the catalog key the web now draws it with
 * (`DoneCopyParityTest`); a view says it with `l10n.t(DoneCopy.X)`. Counted words are plural keys. */
@Suppress("ConstPropertyName")
object DoneCopy {
    // The follow-up details (boards 02 G/I, 03 Confirm sheet and stale row).
    const val MOVED_OUT_CRITERION = Projects.criteriaMovedOutCriterion
    const val MOVED_OUT_UNNUMBERED = Projects.criteriaMovedOutUnnumbered
    const val MOVED_FROM = Projects.criteriaMovedFrom
    const val MOVED_BY_YOU = Projects.criteriaMovedByYou
    const val MOVED_BY_MEMBER = Projects.criteriaMovedByMember
    const val CONFIRM_SHEET_SCREENSHOT = Projects.confirmSheetScreenshot
    const val CONFIRM_SHEET_ATTACH = Projects.confirmSheetAttach
    const val CONFIRM_SHEET_UPLOADING = Projects.confirmSheetUploading
    const val CONFIRM_SHEET_REMOVE = Projects.confirmSheetRemove
    const val CONFIRM_SHEET_NOT_AN_IMAGE = Projects.confirmSheetNotAnImage
    const val CONFIRM_SHEET_NOT_UPLOADED = Projects.confirmSheetNotUploaded
    const val CRITERION_SCREENSHOT = Projects.confirmSheetScreenshot
    const val CRITERION_SCREENSHOTS = Projects.criteriaScreenshots
    const val CRITERION_WHAT_CHANGED = Projects.criteriaWhatChanged
    const val CRITERION_HIDE_CHANGES = Projects.criteriaHideChanges
    const val CRITERION_WORDING_CONFIRMED = Projects.criteriaWordingConfirmed
    const val CRITERION_WORDING_NOW = Projects.criteriaWordingNow
    const val CRITERION_WORDING_NOT_KEPT = Projects.criteriaWordingNotKept

    // The done card's findings, grouped by criterion with the unmet ones first (decided board ③ B–D).
    const val DONE_CARD_STANDS_IN_WAY = Projects.doneCardStandsInWay
    const val DONE_CHECK_UNMET_OPEN_TASKS = Projects.doneCheckUnmetOpenTasks
    const val DONE_CHECK_UNMET_NO_TASK = Projects.doneCheckUnmetNoTask
    const val DONE_CHECK_UNMET_UNCONFIRMED = Projects.doneCheckUnmetUnconfirmed
    const val DONE_CHECK_NO_BRANCH = Projects.doneCheckNoBranch
    const val DONE_CHECK_ON_PROJECT_BRANCH = Projects.doneCheckOnProjectBranch
    const val DONE_CHECK_IN_FLIGHT = Projects.doneCheckInFlight
    const val DONE_CHECK_NOTHING_TO_LAND = Projects.doneCheckNothingToLand
    const val DONE_CHECK_CODELESS = Projects.doneCheckCodeless
    const val DONE_CARD_OPEN = Projects.doneCardOpen
    const val DONE_CARD_MOVE_TO_FOLLOW_UP = Projects.doneCardMoveToFollowUp
    const val DONE_CARD_MOVE_HINT = Projects.doneCardMoveHint
    const val DONE_CARD_ANYWAY_KEEPS = Projects.doneCardAnywayKeeps
    const val DONE_CARD_WAIT_CONFIRMATION = Projects.doneCardWaitConfirmation
    const val LANDING_RAN_WITHOUT_BRANCH = Projects.doneLandingRanWithoutBranch
    const val LANDING_NO_CODE_TO_LAND = Projects.doneLandingNoCodeToLand

    // A criterion met by confirmation (board 03): its mode, who confirmed it, and its Confirm sheet.
    const val CRITERION_MET_BY = Projects.criteriaMetBy
    const val CRITERION_MET_BY_TASKS = Projects.criteriaMetByTasks
    const val CRITERION_MET_BY_CONFIRMATION = Projects.criteriaMetByConfirmation
    const val CRITERION_MODE_TASKS = Projects.criteriaModeTasks
    const val CRITERION_MODE_TASKS_HINT = Projects.criteriaModeTasksHint
    const val CRITERION_MODE_CONFIRMATION = Projects.criteriaModeConfirmation
    const val CRITERION_MODE_CONFIRMATION_HINT = Projects.criteriaModeConfirmationHint
    const val CRITERION_MODE_NOT_CHANGED = Projects.criteriaModeNotChanged
    const val CRITERION_CONFIRMED_BY_YOU = Projects.criteriaConfirmedByYou
    const val CRITERION_CONFIRMED_BY_MEMBER = Projects.criteriaConfirmedByMember
    const val CRITERION_CONFIRMED_BY_COORDINATOR = Projects.criteriaConfirmedByCoordinator
    const val CRITERION_CHECK_PASSED = Projects.criteriaCheckPassed
    const val CRITERION_CHECK_FAILED = Projects.criteriaCheckFailed
    const val CRITERION_CHECK_RUNNING = Projects.criteriaCheckRunning
    const val CRITERION_STALE = Projects.criteriaStale
    const val CRITERION_STALE_DETAIL = Projects.criteriaStaleDetail
    const val CRITERION_WAITS_CONFIRMATION = Projects.criteriaWaitsConfirmation
    const val CRITERION_CHECK_STARTED = Projects.criteriaCheckStarted
    const val CRITERION_PASS_NOTE = Projects.criteriaPassNote
    const val CRITERION_FAIL_NOTE = Projects.criteriaFailNote
    const val CRITERION_WHO_YOU = Projects.criteriaWhoYou
    const val CRITERION_WHO_COORDINATOR = Projects.criteriaWhoCoordinator
    const val CRITERION_WHO_CHECK = Projects.criteriaWhoCheck
    const val DONE_CHECK_ITS_WORK = Projects.doneCheckItsWork
    const val CRITERION_WITHDRAW = Projects.criteriaWithdraw
    const val CRITERION_VIEW_RUN = Projects.criteriaViewRun
    const val CRITERION_OPEN_CONVERSATION = Projects.criteriaOpenConversation
    const val CRITERION_CONFIRM = Projects.criteriaConfirm
    const val CRITERION_CONFIRM_AGAIN = Projects.criteriaConfirmAgain
    const val CRITERION_RUN_CHECK = Projects.criteriaRunCheck
    const val CRITERION_RUN_CHECK_AGAIN = Projects.criteriaRunCheckAgain
    const val CRITERION_ACTION_FAILED = Projects.criteriaActionFailed
    const val CONFIRM_SHEET_TITLE = Projects.confirmSheetTitle
    const val CONFIRM_SHEET_HOW_CHECKED = Projects.confirmSheetHowChecked
    const val CONFIRM_SHEET_WHAT_CHECKED = Projects.confirmSheetWhatChecked
    const val CONFIRM_SHEET_OPTIONAL = Projects.confirmSheetOptional
    const val CONFIRM_SHEET_PLACEHOLDER = Projects.confirmSheetPlaceholder
    const val CONFIRM_SHEET_FOOTNOTE = Projects.confirmSheetFootnote
    const val CONFIRM_SHEET_CONFIRM = Common.confirm
    const val CONFIRM_SHEET_CANCEL = Common.cancel
    const val CONFIRM_SHEET_NOT_RECORDED = Projects.confirmSheetNotRecorded
    const val DONE_ROW_BY_YOU = Projects.doneRowByYou
    const val DONE_ROW_BY_MEMBER = Projects.doneRowByMember
    const val DONE_ROW_BY_COORDINATOR = Projects.doneRowByCoordinator
    const val DONE_ROW_CHECK_PASS = Projects.doneRowCheckPass
    const val DONE_ROW_CHECK_FAILED = Projects.doneRowCheckFailed
    const val DONE_ROW_WAITS = Projects.doneRowWaits
    const val DONE_ROW_STALE = Projects.doneRowStale
    const val DONE_ROW_CHECKING = Projects.doneRowChecking
    const val DONE_ROW_CONFIRMED_BY_YOU = Projects.doneRowConfirmedByYou
    const val DONE_ROW_CONFIRMED_BY_MEMBER = Projects.doneRowConfirmedByMember
    const val DONE_ROW_CONFIRMED_BY_COORDINATOR = Projects.doneRowConfirmedByCoordinator
    const val DONE_ROW_CONFIRMED_BY_CHECK = Projects.doneRowConfirmedByCheck
    const val ACCEPTANCE_STANDING_MIXED = Projects.acceptStandingMixed
    const val ACCEPTANCE_NOTE_MIXED = Projects.acceptNoteMixed

    // Move to a follow-up… (board 02 ⑥): one dialog, two steps.
    const val MOVE_TITLE = Projects.criteriaMoveTitle
    const val MOVE_MOVES = Projects.criteriaMoveMoves
    const val MOVE_AND_OPEN_TASKS = Projects.criteriaMoveOpenTasks
    const val MOVE_STAYS = Projects.criteriaMoveStays
    const val MOVE_KEEPS = Projects.criteriaMoveKeeps
    const val MOVE_KEEPS_ALL_MET = Projects.criteriaMoveKeepsAllMet
    const val MOVE_TO = Projects.criteriaMoveTo
    const val MOVE_NEW_PROJECT = Projects.criteriaMoveNewProject
    const val MOVE_EXISTING_PROJECT = Projects.criteriaMoveExistingProject
    const val MOVE_FOLLOW_UP_TITLE = Projects.criteriaMoveFollowUpTitle
    const val MOVE_FOLLOW_UP_GOAL = Projects.criteriaMoveFollowUpGoal
    const val MOVE_NEW_HINT = Projects.criteriaMoveNewHint
    const val MOVE_SEARCH = Projects.criteriaMoveSearch
    const val MOVE_OPEN_ONLY = Projects.criteriaMoveOpenOnly
    const val MOVE_PROJECT_TASKS = Projects.criteriaMoveProjectTasks
    const val MOVE_NO_OPEN_PROJECTS = Projects.criteriaMoveNoOpenProjects
    const val MOVE_NEXT = Projects.criteriaMoveNext
    const val MOVE_CANCEL = Common.cancel
    const val MOVE_BACK = Common.back
    const val MOVE_CONFIRM_TITLE = Projects.criteriaMoveConfirmTitle
    const val MOVE_CONFIRM_THIS_ALL_MET = Projects.criteriaMoveConfirmThisAllMet
    const val MOVE_CONFIRM_NEW = Projects.criteriaMoveConfirmNew
    const val MOVE_CONFIRM_EXISTING = Projects.criteriaMoveConfirmExisting
    const val MOVE_CONFIRM_RECORD = Projects.criteriaMoveConfirmRecord
    const val MOVE_CONFIRM_ACTION = Projects.criteriaMoveConfirmAction
    const val MOVE_NOT_MOVED = Projects.criteriaMoveNotMoved
}

/** What the cards decide from those words — web's projectDone.ts helpers of the same names, over the same reads. */
open class DoneFollowUpsWords(val l10n: OrbitL10n, private val reader: TeamAccounts.Reader? = null) {
    private fun t(key: String, vararg params: Pair<String, Any>) = l10n.t(key, mapOf(*params))
    private val done get() = ProjectDoneWords(l10n, reader)
    /** [byYou], or [byMember] naming the member of a team who decided, where that is not the reader. */
    private fun byPerson(id: String?, byYou: String, byMember: String) = reader?.decidedBy(id, l10n)?.let { t(byMember, "name" to it) } ?: t(byYou)

    /** `movedOutLead`: "Criterion 4 moved to" — the words before the destination's linked name. */
    fun movedOutLead(moved: JsonObject) = moved.number("ordinal")?.takeIf { it > 0 }?.let { t(DoneCopy.MOVED_OUT_CRITERION, "n" to "$it") }
        ?: t(DoneCopy.MOVED_OUT_UNNUMBERED)
    /** `movedByLine`: "by you · Nov 11, 19:40". */
    fun movedBy(movedAt: String?, movedByUserId: String? = null, format: (String?) -> String? = { done.dateTime(it) }): String {
        val by = byPerson(movedByUserId, DoneCopy.MOVED_BY_YOU, DoneCopy.MOVED_BY_MEMBER)
        return format(movedAt)?.let { "$by · $it" } ?: by
    }
    /** `screenshotCount`: "1 screenshot", "2 screenshots" — or null for none. */
    fun screenshotCount(count: Int) = if (count <= 0) null else t(DoneCopy.CRITERION_SCREENSHOTS, "count" to count)
    private fun listed(values: List<Int>) = values.joinToString(t(Sessions.ownerRequestListSeparator))
    /** `criteriaPhrase`: "criterion 4", "criteria 3 and 4", "criteria 2, 3 and 4". */
    fun criteriaPhrase(ordinals: List<Int>) = if (ordinals.size == 1) t(Projects.donePhraseOne, "n" to "${ordinals[0]}")
        else t(Projects.donePhraseMany, "head" to listed(ordinals.dropLast(1)), "last" to "${ordinals.last()}")

    /** How a criterion is met: by its tasks (the default) or by confirmation. */
    fun byConfirmation(criterion: JsonObject?) = criterion?.text("satisfiedBy") == "CONFIRMATION"
    /** The derived criterion a finding names, by the key `project_get` gives it. */
    fun derivedFor(doc: JsonObject, key: String?): JsonObject? {
        val item = key?.let { ProjectDone.criterion(doc, it) } ?: return null
        return doc.obj("derivedDone")?.objects("criteria")?.firstOrNull { it.text("definitionId") == item.text("id") }
    }
    /** Whether the criterion a finding names is met by confirmation: then no task holds it. */
    fun findingByConfirmation(doc: JsonObject, finding: JsonObject): Boolean {
        val key = finding.obj("criterion")?.text("key")
        return byConfirmation(derivedFor(doc, key)) || byConfirmation(key?.let { ProjectDone.criterion(doc, it) })
    }
    /** How many criteria met by confirmation still wait for one. */
    fun waitingConfirmation(doc: JsonObject) = doc.obj("derivedDone")?.objects("criteria").orEmpty().count { byConfirmation(it) && !it.flag("satisfied") }

    /** `unlandedLine`: why one criterion is not on main, in the words of the reason the check found — only work Orbit saw no
     * merge of reads "not on main". */
    fun unlandedLine(finding: JsonObject, ordinal: String, main: String): String {
        return when (finding.text("reason")) {
            "NO_BRANCH" -> t(DoneCopy.DONE_CHECK_NO_BRANCH, "n" to ordinal, "main" to main, "tasks" to finding.objects("tasks").size.let {
                if (it > 0) t(Projects.doneCheckTasksCount, "count" to it) else t(DoneCopy.DONE_CHECK_ITS_WORK) })
            "ON_PROJECT_BRANCH" -> t(DoneCopy.DONE_CHECK_ON_PROJECT_BRANCH, "n" to ordinal, "main" to main)
            "IN_FLIGHT" -> t(DoneCopy.DONE_CHECK_IN_FLIGHT, "n" to ordinal, "main" to main)
            "NOTHING_TO_LAND" -> t(DoneCopy.DONE_CHECK_NOTHING_TO_LAND, "n" to ordinal)
            "CODELESS" -> t(DoneCopy.DONE_CHECK_CODELESS, "n" to ordinal)
            else -> done.checkUnlanded(ordinal, main)
        }
    }
    /** `unmetLine`: what holds an unmet criterion — its open tasks, no task at all, or the confirmation it waits for. */
    fun unmetLine(finding: JsonObject, ordinal: String, confirmation: Boolean): String {
        val tasks = finding.objects("tasks").size
        return when {
            confirmation -> t(DoneCopy.DONE_CHECK_UNMET_UNCONFIRMED, "n" to ordinal)
            tasks == 0 -> t(DoneCopy.DONE_CHECK_UNMET_NO_TASK, "n" to ordinal)
            else -> t(DoneCopy.DONE_CHECK_UNMET_OPEN_TASKS, "n" to ordinal, "count" to tasks)
        }
    }

    /** The done check's findings as the card groups them (decided board ③ B–D): the unmet criteria by ordinal, then the other
     * refusals — together what stands in the way — and apart from them the warnings about where work landed. */
    fun summarizedWarningLines(findings: DoneFollowUps.Findings, main: String): List<String> = with(findings) {
            val onBranch = warnings.filter { it.text("code") == "DONE_CRITERION_UNLANDED" && it.text("reason") == "ON_PROJECT_BRANCH" }
            val others = warnings.filterNot { it.text("code") == "DONE_CRITERION_UNLANDED" && it.text("reason") == "ON_PROJECT_BRANCH" }
            val lines = mutableListOf<String>()
            if (onBranch.size >= 2) {
                val ordinals = onBranch.mapNotNull { it.obj("criterion")?.number("ordinal") }.filter { it > 0 }
                lines.add(done.checkOnProjectBranchGroup(criteriaRangePhrase(ordinals), main))
            } else {
                onBranch.forEach { lines.add(done.findingLine(it, main)) }
            }
            others.forEach { lines.add(done.findingLine(it, main)) }
            return lines
    }
    fun criteriaRangePhrase(ordinals: List<Int>): String {
        val sorted = ordinals.filter { it > 0 }.distinct().sorted()
        if (sorted.isEmpty()) return t(Projects.donePhraseNone)
        if (sorted.size == 1) return t(Projects.donePhraseCapitalOne, "n" to "${sorted[0]}")
        val contiguous = sorted.zipWithNext().all { (a, b) -> b == a + 1 }
        if (contiguous && sorted.size >= 3) return t(Projects.donePhraseCapitalRange, "first" to "${sorted.first()}", "last" to "${sorted.last()}")
        return t(Projects.donePhraseCapitalMany, "head" to listed(sorted.dropLast(1)), "last" to "${sorted.last()}")
    }
    fun group(findings: List<JsonObject>) = DoneFollowUps.Findings(
        findings.filter { it.text("code") == "DONE_CRITERION_UNSATISFIED" }.sortedBy { it.obj("criterion")?.number("ordinal") ?: 0 },
        findings.filter { it.text("severity") == "REFUSE" && it.text("code") != "DONE_CRITERION_UNSATISFIED" },
        findings.filter { it.text("severity") == "WARN" })
    fun standsInWay(n: Int) = t(DoneCopy.DONE_CARD_STANDS_IN_WAY, "count" to n)
    fun cantProve(n: Int) = done.findingsHeading(n)
    /** What Record as done anyway keeps: the unmet criteria by number — or, with none, the gaps line. */
    fun anywayKeeps(groups: DoneFollowUps.Findings) = if (groups.unmet.isEmpty()) done.findingsAccepted
        else t(DoneCopy.DONE_CARD_ANYWAY_KEEPS, "criteria" to criteriaPhrase(groups.unmet.map { it.obj("criterion")?.number("ordinal") ?: 0 }))
    fun moveHint(ordinal: Int?) = t(DoneCopy.DONE_CARD_MOVE_HINT, "n" to "${ordinal ?: ""}")

    /** `doneCriterionRowState`: met or not, then who confirmed a criterion met by confirmation, or where a met criterion's work is
     * in a project that reads landing. An unmet criterion met by its tasks is "not met" and nothing more. [warn] draws it yellow. */
    fun rowState(criterion: JsonObject, main: String): DoneFollowUps.RowState {
        val satisfied = criterion.flag("satisfied")
        val met = if (satisfied) t(Projects.doneRowMet) else t(Projects.doneRowNotMet)
        if (byConfirmation(criterion)) {
            val standing = criterion.obj("confirmation")
            if (satisfied) {
                val by = when (standing?.obj("current")?.text("confirmerKind")) {
                    "COORDINATOR" -> t(DoneCopy.DONE_ROW_BY_COORDINATOR); "AGENT_CHECK" -> t(DoneCopy.DONE_ROW_CHECK_PASS)
                    else -> byPerson(standing?.obj("current")?.text("decidedById"), DoneCopy.DONE_ROW_BY_YOU, DoneCopy.DONE_ROW_BY_MEMBER) }
                return DoneFollowUps.RowState("$met · $by", false)
            }
            val why = when {
                standing?.obj("checkRunning") != null -> DoneCopy.DONE_ROW_CHECKING
                standing?.text("state") == "CHECK_FAILED" -> DoneCopy.DONE_ROW_CHECK_FAILED
                standing?.text("state") == "STALE" -> DoneCopy.DONE_ROW_STALE
                else -> DoneCopy.DONE_ROW_WAITS
            }
            return DoneFollowUps.RowState("$met · ${t(why)}", standing?.text("state") == "STALE")
        }
        if (!satisfied) return DoneFollowUps.RowState(met, false)
        val reason = criterion.text("landingReason")
        return DoneFollowUps.RowState("$met · ${done.landingReasonLabel(reason, main)}",
            reason == "NO_BRANCH" || reason == "ON_PROJECT_BRANCH" || reason == "NO_RECEIPT")
    }
    /** `confirmationLine`: who confirmed it, when, what they said, and how many screenshots. */
    fun confirmationLine(view: JsonObject?, zone: ZoneId = ZoneId.systemDefault()): String? {
        view ?: return null
        val who = when (view.text("confirmerKind")) { "COORDINATOR" -> t(DoneCopy.DONE_ROW_CONFIRMED_BY_COORDINATOR)
            "AGENT_CHECK" -> t(DoneCopy.DONE_ROW_CONFIRMED_BY_CHECK)
            else -> byPerson(view.text("decidedById"), DoneCopy.DONE_ROW_CONFIRMED_BY_YOU, DoneCopy.DONE_ROW_CONFIRMED_BY_MEMBER) }
        return listOfNotNull(who, done.date(view.text("at"), zone), view.text("note")?.takeIf { it.isNotEmpty() }?.let { "“$it”" },
            screenshotCount(view.strings("attachmentIds").size)).joinToString(" · ")
    }

    /** One criterion met by confirmation on the criteria card (board 03 ⑤): its state sentence, whether it is met, what was said
     * under it, when, the run or conversation it links to, and the confirmation of an earlier wording What changed compares. */
    fun confirmationWork(item: JsonObject, now: Instant, zone: ZoneId = ZoneId.systemDefault()): DoneFollowUps.ConfirmationWork {
        val standing = item.obj("confirmation")
        val current = standing?.obj("current")
        val running = standing?.obj("checkRunning")
        val state = standing?.text("state") ?: "UNCONFIRMED"
        var met = false
        val note: String?
        val sentence = when {
            state == "CONFIRMED" && current != null -> {
                met = true
                val said = current.text("note")?.takeIf { it.isNotEmpty() }
                note = if (current.text("confirmerKind") == "AGENT_CHECK") said?.let { t(DoneCopy.CRITERION_PASS_NOTE, "note" to it) } else said?.let { "“$it”" }
                when (current.text("confirmerKind")) { "COORDINATOR" -> t(DoneCopy.CRITERION_CONFIRMED_BY_COORDINATOR)
                    "AGENT_CHECK" -> t(DoneCopy.CRITERION_CHECK_PASSED)
                    else -> byPerson(current.text("decidedById"), DoneCopy.CRITERION_CONFIRMED_BY_YOU, DoneCopy.CRITERION_CONFIRMED_BY_MEMBER) }
            }
            state == "CHECK_FAILED" && current != null -> {
                note = current.text("note")?.takeIf { it.isNotEmpty() }?.let { t(DoneCopy.CRITERION_FAIL_NOTE, "note" to it) }
                t(DoneCopy.CRITERION_CHECK_FAILED)
            }
            state == "STALE" && current != null -> {
                val who = when (current.text("confirmerKind")) {
                    "OWNER" -> reader?.decidedBy(current.text("decidedById"), l10n)?.replaceFirstChar { it.uppercaseChar() } ?: t(DoneCopy.CRITERION_WHO_YOU)
                    "COORDINATOR" -> t(DoneCopy.CRITERION_WHO_COORDINATOR); else -> t(DoneCopy.CRITERION_WHO_CHECK) }
                note = t(DoneCopy.CRITERION_STALE_DETAIL, "who" to who, "r" to "${current.number("revision") ?: ""}",
                    "date" to done.date(current.text("at"), zone).orEmpty())
                t(DoneCopy.CRITERION_STALE)
            }
            else -> { note = null; t(if (running != null) DoneCopy.CRITERION_CHECK_RUNNING else DoneCopy.CRITERION_WAITS_CONFIRMATION) }
        }
        val shown = if (running != null && state != "CONFIRMED") running else current
        val whenText = shown?.let {
            if (it === running) ProjectTime.parse(it.text("at"))?.let { at -> ProjectTime.between(at, now).let { s ->
                t(DoneCopy.CRITERION_CHECK_STARTED, "ago" to SpanWords.ago(if (s < 10) "just now" else "${io.orbitd.android.taskprojects.SharePanelCopy.span(s)} ago", l10n)) } }
            else done.dateTime(it.text("at"), zone)
        }
        val session = shown?.text("sessionId")
        return DoneFollowUps.ConfirmationWork(sentence, met, state == "CHECK_FAILED", if (state == "STALE") current else null, note, whenText,
            session.takeIf { shown?.text("confirmerKind") == "AGENT_CHECK" }, session.takeIf { shown?.text("confirmerKind") == "COORDINATOR" },
            running != null, state, if (state == "CONFIRMED" || state == "CHECK_FAILED") current?.strings("attachmentIds").orEmpty() else emptyList())
    }

    /** The criteria card's standing line once some criterion is met by confirmation (`ACCEPTANCE_STANDING_MIXED`); null keeps
     * the line it had. */
    fun standingMixed(items: List<JsonObject>): String? {
        val confirmed = items.count { byConfirmation(it) }
        if (confirmed == 0) return null
        return t(DoneCopy.ACCEPTANCE_STANDING_MIXED, "n" to "${items.size}", "a" to "${items.size - confirmed}", "b" to "$confirmed")
    }

    /** The criterion Move to a follow-up… takes, and what the dialog says about the rest (`MoveCriterionSubject`). */
    fun moveSubject(doc: JsonObject, finding: JsonObject): DoneFollowUps.MoveSubject? {
        val criterion = finding.obj("criterion") ?: return null
        val key = criterion.text("key") ?: return null
        val item = ProjectDone.criterion(doc, key)
        val others = doc.obj("derivedDone")?.objects("criteria").orEmpty().filter { it.text("definitionId") != item?.text("id") }
        return DoneFollowUps.MoveSubject(doc.text("id").orEmpty(), doc.text("title").orEmpty(), key, criterion.number("ordinal") ?: 0,
            criterion.text("text").orEmpty(), finding.objects("tasks"), others.size, others.all { it.flag("satisfied") })
    }
    fun moveTasksPhrase(n: Int) = t(DoneCopy.MOVE_AND_OPEN_TASKS, "count" to n)
    fun moveKeeps(subject: DoneFollowUps.MoveSubject) = t(if (subject.keepsAllMet) DoneCopy.MOVE_KEEPS_ALL_MET else DoneCopy.MOVE_KEEPS, "n" to "${subject.keeps}")
    fun moveConfirmThis(subject: DoneFollowUps.MoveSubject) = t(if (subject.keepsAllMet) DoneCopy.MOVE_CONFIRM_THIS_ALL_MET else DoneCopy.MOVE_KEEPS, "n" to "${subject.keeps}")
    /** The second step's sentence about the destination; the open tasks' phrase drops out when none move. */
    fun moveConfirmThere(subject: DoneFollowUps.MoveSubject, newProject: Boolean, destination: String) =
        t(if (newProject) DoneCopy.MOVE_CONFIRM_NEW else DoneCopy.MOVE_CONFIRM_EXISTING, "project" to destination, "n" to "${subject.ordinal}",
            "count" to subject.openTasks.size)
    fun moveBody(subject: DoneFollowUps.MoveSubject, newProject: Boolean, title: String, toProjectId: String?) = buildJsonObject {
        if (newProject) putJsonObject("newProject") {
            put("title", title.trim())
            put("goal", t(DoneCopy.MOVE_FOLLOW_UP_GOAL, "title" to subject.projectTitle, "n" to "${subject.ordinal}"))
        } else put("toProjectId", toProjectId)
    }
    /** The projects a criterion may move to: open ones other than its own, matching the search. */
    fun moveCandidates(projects: List<JsonObject>, self: String, search: String) = projects
        .filter { it.text("status") == "OPEN" && it.text("id") != self }
        .filter { it.text("title").orEmpty().lowercase().contains(search.trim().lowercase()) }

    /** The body a change of one criterion's mode sends: the whole set restated, that one criterion's `satisfiedBy` changed. */
    fun modeBody(items: List<JsonObject>, id: String, mode: String) = buildJsonObject {
        putJsonArray("acceptanceCriteriaItems") {
            items.sortedBy { it.number("ordinal") ?: 0 }.forEach { item -> addJsonObject {
                put("id", item.text("id"))
                put("text", item.text("text").orEmpty())
                put("verificationMethod", item.text("verificationMethod").orEmpty())
                item.text("completionCriterionOverrideReason")?.takeIf { it.isNotEmpty() }?.let { put("completionCriterionOverrideReason", it) }
                put("satisfiedBy", if (item.text("id") == id) mode else item.text("satisfiedBy") ?: "TASKS")
            } }
        }
    }
    /** The Confirm sheet's body: the note if any, the revision read, and the one screenshot. */
    fun confirmBody(note: String, revision: Int?, attachmentId: String?) = buildJsonObject {
        note.trim().takeIf { it.isNotEmpty() }?.let { put("note", it) }
        revision?.takeIf { it > 0 }?.let { put("revision", it) }
        attachmentId?.let { putJsonArray("attachmentIds") { add(it) } }
    }
}

/** [DoneFollowUpsWords] in English, and the shapes its reads come back as. */
object DoneFollowUps : DoneFollowUpsWords(OrbitL10n(UiLanguage.EN)) {
    /** The done check's findings as the card groups them (decided board ③ B–D): the unmet criteria by ordinal, then the other
     * refusals — together what stands in the way — and apart from them the warnings about where work landed. */
    data class Findings(val unmet: List<JsonObject>, val otherRefusals: List<JsonObject>, val warnings: List<JsonObject>) {
        val blocking get() = unmet + otherRefusals
        val hasOnProjectBranchWarnings: Boolean
            get() = warnings.any { it.text("code") == "DONE_CRITERION_UNLANDED" && it.text("reason") == "ON_PROJECT_BRANCH" }
        fun summarizedWarningLines(main: String, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)) = DoneFollowUpsWords(l10n).summarizedWarningLines(this, main)
    }
    /** `doneCriterionRowState`'s answer; [warn] draws it yellow. */
    data class RowState(val text: String, val warn: Boolean)
    /** One criterion met by confirmation on the criteria card: see [DoneFollowUpsWords.confirmationWork]. */
    data class ConfirmationWork(val sentence: String, val met: Boolean, val failed: Boolean, val stale: JsonObject?, val note: String?,
        val whenText: String?, val runSessionId: String?, val conversationId: String?, val running: Boolean, val state: String, val shots: List<String>)
    /** The criterion Move to a follow-up… takes, and what the dialog says about the rest (`MoveCriterionSubject`). */
    data class MoveSubject(val projectId: String, val projectTitle: String, val criterionKey: String, val ordinal: Int, val text: String,
        val openTasks: List<JsonObject>, val keeps: Int, val keepsAllMet: Boolean)
}

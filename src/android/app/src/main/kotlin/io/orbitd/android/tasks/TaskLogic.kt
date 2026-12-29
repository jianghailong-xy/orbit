package io.orbitd.android.tasks

import io.orbitd.android.core.protocol.SessionFacts
import io.orbitd.android.directory.SessionDisplay
import io.orbitd.android.core.teams.TeamAccounts
import io.orbitd.android.directory.localizedWord
import io.orbitd.android.core.cards.*
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.navigation.ObjectId
import kotlinx.serialization.json.*
import java.text.NumberFormat
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.time.chrono.IsoChronology
import java.time.format.DateTimeFormatterBuilder
import java.util.Locale
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings

// The pinned OrbitKit rules and words the iOS Tasks pages draw by (App/TaskListLogic.swift,
// TaskListCopy.swift, TaskDetailPage.swift, TaskReopen.swift, TaskRunHandoff.swift,
// TaskJudgment.swift, OwnerConfirmation.swift). Pure functions over the server's own JSON rows, so
// TaskCopyParityTest can hold every string to the Swift source and every rule is unit tested.

private fun count(n: Int, locale: Locale = Locale.getDefault()): String = NumberFormat.getIntegerInstance(locale).format(n)

/** English, what the server stores and what every word set falls back to. */
internal val ENGLISH_TASK_WORDS = OrbitL10n(UiLanguage.EN)

/** The list's words in [l10n]'s language; [TaskListCopy] is the English set. */
open class TaskListWords(val l10n: OrbitL10n = ENGLISH_TASK_WORDS) {
    private fun t(key: String, vararg args: Pair<String, Any>) = l10n.t(key, args.toMap())
    val allTasks get() = t(Projects.listAllTasks)
    val noList get() = t(Projects.taskNoList)
    val taskListsTitle get() = t(Projects.listTaskListsTitle)
    val searchLists get() = t(Projects.listSearchLists)
    /** "Tasks outside projects. 5 tasks in 3 projects are on their project pages." */
    fun scopeNote(tasks: Int, projects: Int) = t(Projects.listOutsideProjects, "tasks" to "$tasks", "projects" to count(projects))
    val projectsLink get() = t(Projects.listProjectsLink)
    val steeringSession get() = t(Projects.listConsole)
    val happeningNow get() = t(Projects.listHappeningNow)
    fun restHeader(sort: TaskSort, descending: Boolean) = when (sort) {
        TaskSort.CREATED -> if (descending) t(Sessions.transcriptFindNewestFirst) else t(Projects.listOldestFirst)
        TaskSort.STATUS -> t(Projects.listByStatus)
        TaskSort.TITLE -> t(Projects.listByTitle)
        TaskSort.ASSIGNEE -> t(Projects.listByAssignee)
    }
    val prerequisiteCancelled get() = t(Projects.listPrerequisiteCancelled)
    val waitingForPrerequisites get() = t(Projects.taskHintWaiting)
    /** "Starts Sep 26, 4:48 AM". */
    fun starts(local: String) = t(Projects.taskStartsAt, "time" to local)
    val unassigned get() = t(Sessions.orbitLinkUnassigned)
    val selectTasks get() = t(Projects.listSelectTasks)
    val viewAs get() = t(Projects.listViewAs)
    val tasksView get() = t(Common.navTasks)
    val batchesView get() = t(Projects.listBatches)
    val groupedByLabel get() = t(Projects.listGroupedByLabel)
    val sortBy get() = t(Projects.listSortBy)
    val filterByLabel get() = t(Projects.listFilterByLabel)
    val searchTasks get() = t(Projects.listSearch)
    val searchLabels get() = t(Projects.listSearchLabels)
    val labelsTitle get() = t(Sessions.consoleSettingsLabels)
    val clearLabels get() = t(Common.clear)
    val byLabel get() = t(Projects.listByLabel)
    fun left(n: Int) = if (n == 0) t(Projects.listAllDone) else t(Projects.listLeft, "count" to count(n))
    fun showingLargest(shown: Int, total: Int) = t(Projects.listLabelsTruncated, "shown" to count(shown), "total" to count(total))
    fun selected(n: Int) = t(Projects.listSelected, "count" to count(n))
    val selectAll get() = t(Projects.listSelectAll)
    val deselectAll get() = t(Projects.listDeselectAll)
    val run get() = t(Projects.taskRunRun)
    val stop get() = t(Sessions.transcriptStop)
    val setAssignee get() = t(Projects.listSetAssignee)
    val delete get() = t(Common.delete)
    val noneReady get() = t(Projects.listEmptyReady)
    val noneRunning get() = t(Projects.listEmptyRunning)
    val noneInList get() = t(Projects.listEmptyList)
    val noneUnlisted get() = t(Projects.listEmptyUnlisted)
    val noneYet get() = t(Projects.listEmpty)
    fun noneMatch(query: String) = t(Projects.listNoMatch, "query" to query)
    val noLabels get() = t(Projects.listNoLabels)
    // TasksView.swift's own sentences.
    val deleteTitle get() = t(Projects.taskDeleteTitle)
    val deleteMessage get() = t(Projects.taskDeleteMessage)
    val loadFailed get() = t(Projects.listLoadFailedTitle)
    val loadMore get() = t(Projects.listLoadMorePlain)
    val loading get() = t(Common.loading)
    fun batchTitle(action: TaskBatchAction, n: Int) = when (action) {
        TaskBatchAction.RUN -> t(Projects.listRunTitle, "count" to n)
        TaskBatchAction.STOP -> t(Projects.listStopTitle)
        TaskBatchAction.ASSIGN -> setAssignee
        TaskBatchAction.DELETE -> t(Projects.listDeleteTitle, "count" to n)
    }
    fun batchMessage(action: TaskBatchAction, n: Int) = when (action) {
        TaskBatchAction.RUN -> t(Projects.listRunMessage, "count" to "${batchConcurrency(n)}")
        TaskBatchAction.STOP -> t(Projects.listStopBody)
        TaskBatchAction.ASSIGN -> t(Projects.listAssignBody, "count" to "$n")
        TaskBatchAction.DELETE -> t(Projects.listDeleteBody)
    }
    /** The web's default for one batch: a few at once, never more than the batch. */
    fun batchConcurrency(n: Int) = maxOf(1, minOf(n, 3))
    val noMatchingLists get() = t(Projects.listNoMatchingLists)
    fun noListMatches(query: String) = t(Projects.listNoListMatches, "query" to query)
    /** A list whose title has not come back yet. */
    val untitledList get() = t(Projects.listUntitledList)
    fun removeLabel(label: String) = t(Projects.listRemoveLabel, "label" to label)
    fun deleteNamed(title: String) = t(Projects.listDeleteNamed, "title" to title)
    val options get() = t(Projects.listOptions)
    val descendingWord get() = t(Projects.listDescending)
    val ascendingWord get() = t(Projects.listAscending)
    val refresh get() = t(Settings.refresh)
    /** "Done 648 / 704". */
    fun doneOf(done: Int, total: Int) = t(Projects.listDoneOf, "done" to "$done", "total" to "$total")
    val activeGroup get() = t(Projects.listGroupActive)
    val completedGroup get() = t(Common.statusCompleted)
}

object TaskListCopy : TaskListWords()

enum class TaskBatchAction { RUN, STOP, ASSIGN, DELETE }

enum class TaskFilter(val wire: String?, private val key: String) {
    RUNNABLE("RUNNABLE", Projects.listTabReady), ALL(null, Sessions.listAll), RUNNING("RUNNING", Common.running),
    ONGOING("ONGOING", Common.statusOpen), FAILED("FAILED", Common.statusFailed), DONE("DONE", Common.statusDone),
    CANCELLED("CANCELLED", Common.statusCancelled);
    val title: String get() = title(ENGLISH_TASK_WORDS)
    fun title(l10n: OrbitL10n) = l10n.t(key)
    companion object { fun remembered(raw: String?) = entries.firstOrNull { it.name == raw } ?: ALL }
}

enum class TaskSort(private val key: String) {
    CREATED(Projects.listSortCreated), STATUS(Projects.listSortStatus), TITLE(Projects.listSortTitle), ASSIGNEE(Projects.taskAssignee);
    val title: String get() = title(ENGLISH_TASK_WORDS)
    fun title(l10n: OrbitL10n) = l10n.t(key)
}

enum class PillKind { RUNNING, QUEUED, DONE, IN_PROGRESS, OPEN, FAILED, CANCELLED }
data class TaskPill(val kind: PillKind, val label: String)

/** The scope's counts before filter/search (`GET /tasks/counts`). */
data class TaskOverview(val total: Int = 0, val open: Int = 0, val inProgress: Int = 0, val done: Int = 0, val failed: Int = 0,
    val cancelled: Int = 0, val running: Int = 0, val queued: Int = 0, val runnable: Int = 0,
    val inProjectsTasks: Int? = null, val inProjectsProjects: Int? = null) {
    fun count(filter: TaskFilter) = when (filter) {
        TaskFilter.RUNNABLE -> runnable
        TaskFilter.ALL -> total
        TaskFilter.RUNNING -> running
        TaskFilter.ONGOING -> open + inProgress
        TaskFilter.FAILED -> failed
        TaskFilter.DONE -> done
        TaskFilter.CANCELLED -> cancelled
    }
    companion object {
        fun of(counts: JsonObject) = TaskOverview(counts.number("total") ?: 0, counts.number("open") ?: 0,
            counts.number("inProgress") ?: 0, counts.number("done") ?: 0, counts.number("failed") ?: 0,
            counts.number("cancelled") ?: 0, counts.number("running") ?: 0, counts.number("queued") ?: 0,
            counts.number("runnable") ?: 0, counts.obj("inProjects")?.number("tasks"), counts.obj("inProjects")?.number("projects"))
    }
}

/** What a row's second line says after its pill (`TaskRowPhrase`). */
sealed interface TaskRowPhrase {
    data object WaitingForConfirmation : TaskRowPhrase
    data object UnderReview : TaskRowPhrase
    data object PrerequisiteCancelled : TaskRowPhrase
    data object WaitingForPrerequisites : TaskRowPhrase
    data class Starts(val local: String) : TaskRowPhrase
}

/** A session ref's run state: the modern `runState`, else the raw runner status, else the legacy mix. */
fun resolvedRunState(session: JsonObject): String? {
    // The session facts first when sent, as web's task panel reads them (sessionRunStateOf): they count when the phase is a known word
    // and `released` is present. A released session is Finished (`workFinished`, else the end reason or a settled landing), Failed (a failed turn nobody asked to end) or Ended; an unreleased one reads its phase, RUNNING with
    // a non-TURN `activity` (TURN is on every queued or running row) being parked work outside a turn, an interrupted turn staying Interrupted until the release lands.
    val phase = SessionFacts.phase(session)
    val released = SessionFacts.released(session)
    if (phase != null && released != null) {
        if (released) return SessionFacts.afterRelease(session)
        return when (phase) {
            "PENDING" -> "QUEUED"
            // The legacy run status decides first, as web's dispatchedTurnInFlight does: a dispatched turn is running, a parked session
            // stays parked even while its engine runs its own turn (activity TURN); any other word reads the activity.
            "RUNNING" -> when (session.text("runStatus") ?: session.text("status")) {
                "RUNNING", "PENDING", "QUEUED" -> "RUNNING"
                "AWAITING_INPUT" -> "AWAITING_INPUT"
                else -> session.text("activity").let { if (it.isNullOrEmpty() || it == "TURN") "RUNNING" else "AWAITING_INPUT" }
            }
            else -> if (SessionFacts.lastTurnOutcome(session) == "INTERRUPTED") "INTERRUPTED" else "AWAITING_INPUT"
        }
    }
    session.text("runState")?.takeIf { it != "UNKNOWN" && it in RUN_STATES }?.let { return it }
    session.text("status")?.let { status ->
        return when (status) {
            "PENDING" -> "QUEUED"
            "RUNNING" -> "RUNNING"
            "AWAITING_INPUT" -> "AWAITING_INPUT"
            "SUCCEEDED" -> "SUCCEEDED"
            "FAILED" -> "FAILED"
            "INTERRUPTED" -> if (session.text("endReason").isNullOrEmpty()) "INTERRUPTED" else "ENDED"
            "CANCELLED" -> "ENDED"
            else -> null
        }
    }
    return when (session.text("sessionState")) {
        "QUEUED" -> "QUEUED"; "RUNNING" -> "RUNNING"; "AWAITING_INPUT" -> "AWAITING_INPUT"; "COMPLETED" -> "SUCCEEDED"
        "FAILED" -> "FAILED"; "INTERRUPTED" -> "INTERRUPTED"; "DORMANT", "CANCELLED", "ENDED" -> "ENDED"
        else -> null
    }
}
/** Where a run stands for the task it carries (web isTaskRunGoing): a held session whose phase is RUNNING is running, also between turns
 * while a background job or a sub-agent goes on. [resolvedRunState] reads that session as parked, which is right for its conversation and
 * not for its task. */
fun taskRunState(session: JsonObject): String? =
    if (SessionFacts.phase(session) == "RUNNING" && SessionFacts.released(session) == false) "RUNNING" else resolvedRunState(session)
private val RUN_STATES = setOf("QUEUED", "RUNNING", "AWAITING_INPUT", "INTERRUPTED", "SUCCEEDED", "FAILED", "ENDED")

object TaskListLogic {
    fun isRunning(task: JsonObject): Boolean = task.flag("running") ||
        task.objects("sessions").any { taskRunState(it) == "RUNNING" }
    fun isQueued(task: JsonObject): Boolean = !isRunning(task) &&
        (task.flag("queued") || task.objects("sessions").any { taskRunState(it) == "QUEUED" })
    fun isBusy(task: JsonObject) = isRunning(task) || isQueued(task)
    fun isBlocked(task: JsonObject): Boolean = task.flag("blocked") ||
        task.text("dependencyState") in setOf("BLOCKED", "BLOCKED_FAILED") ||
        task.objects("dependsOn").any { it.obj("dependsOnTask")?.text("status") != "DONE" }

    /** Web/server Ready semantics; a server `runnable` wins when the row carries it. */
    fun canStart(task: JsonObject, assigneeHasRunner: Boolean? = null): Boolean {
        if (TaskJudgment.isGateRow(task)) return false
        val runnable = task["runnable"] as? JsonPrimitive
        if (assigneeHasRunner == null && runnable?.booleanOrNull != null) return runnable.boolean
        val hasRunner = assigneeHasRunner ?: (task.obj("assignee")?.obj("runner")?.text("id") != null)
        return task.text("status") != "DONE" && hasRunner && !isBusy(task) && !isBlocked(task)
    }

    /** `projectId` sent by every read: `none` on the browsing scopes, nothing on a picked list or creator. */
    fun projectScope(listId: String?, creatorSessionId: String?): String? =
        if (creatorSessionId != null) null else if (listId == null || listId == "none") "none" else null

    fun isProjectOnlyList(list: JsonObject): Boolean {
        val outside = list.number("tasksOutsideProjects") ?: return false
        return taskCount(list) > 0 && outside == 0
    }
    fun taskCount(list: JsonObject) = list.obj("_count")?.number("tasks") ?: 0
    fun listIsCompleted(list: JsonObject) = list.flag("completed") && (list.number("runningTasks") ?: 0) == 0

    fun rowPhrase(task: JsonObject, zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault(),
        l10n: OrbitL10n = ENGLISH_TASK_WORDS): TaskRowPhrase? {
        if (task.flag("awaitingOwnerConfirmation")) return TaskRowPhrase.WaitingForConfirmation
        if (task.flag("confirmationUnderReview")) return TaskRowPhrase.UnderReview
        if (isBlocked(task)) return if (task.text("dependencyState") == "BLOCKED_FAILED") TaskRowPhrase.PrerequisiteCancelled
            else TaskRowPhrase.WaitingForPrerequisites
        val status = task.text("status")
        if (status != "DONE" && status != "CANCELLED") {
            TaskTime.local(task.text("runAt"), zone, locale, l10n)?.let { return TaskRowPhrase.Starts(it) }
        }
        return null
    }
    /** A task's state in a team's row: its word, or what it needs. */
    fun teamWords(task: JsonObject): Pair<String?, String?> = when (val phrase = rowPhrase(task)) {
        null -> pill(task).label to null
        TaskRowPhrase.WaitingForConfirmation -> null to TeamAccounts.NEEDS_YOUR_CONFIRMATION
        else -> phraseText(task, phrase) to null
    }
    fun phraseText(task: JsonObject, phrase: TaskRowPhrase?, l10n: OrbitL10n = ENGLISH_TASK_WORDS): String {
        val words = TaskListWords(l10n)
        val owner = OwnerConfirmationWords(l10n)
        return when (phrase) {
            TaskRowPhrase.WaitingForConfirmation -> owner.waitingForConfirmation
            TaskRowPhrase.UnderReview -> owner.underReview
            TaskRowPhrase.PrerequisiteCancelled -> words.prerequisiteCancelled
            TaskRowPhrase.WaitingForPrerequisites -> words.waitingForPrerequisites
            is TaskRowPhrase.Starts -> words.starts(phrase.local)
            null -> task.obj("assignee")?.text("name") ?: words.unassigned
        }
    }

    /** "12m" while running, else "2h ago" since the last change. */
    fun rowTime(task: JsonObject, now: Instant = Instant.now(), l10n: OrbitL10n = ENGLISH_TASK_WORDS): String? {
        if (isRunning(task)) task.text("runningSince")?.let { since -> TaskTime.elapsed(since, now, l10n)?.let { return it } }
        val stamp = task.text("updatedAt") ?: task.text("createdAt") ?: return null
        return TaskTime.relative(stamp, now, l10n = l10n)
    }

    fun emptyTitle(listId: String?, filter: TaskFilter, l10n: OrbitL10n = ENGLISH_TASK_WORDS) = TaskListWords(l10n).run {
        when (filter) {
            TaskFilter.RUNNABLE -> noneReady
            TaskFilter.RUNNING -> noneRunning
            else -> when (listId) { null -> noneYet; "none" -> noneUnlisted; else -> noneInList }
        }
    }
    fun pinsHappeningNow(filter: TaskFilter, creatorSessionId: String?, labels: List<String>) =
        filter == TaskFilter.ALL && creatorSessionId == null && labels.isEmpty()
    fun availableFilters(overview: TaskOverview, current: TaskFilter): List<TaskFilter> =
        listOf(TaskFilter.ALL, TaskFilter.ONGOING, TaskFilter.RUNNABLE, TaskFilter.RUNNING, TaskFilter.FAILED, TaskFilter.DONE) +
            if (overview.cancelled > 0 || current == TaskFilter.CANCELLED) listOf(TaskFilter.CANCELLED) else emptyList()

    private fun lifecycleRank(status: String?) = when (status) { "IN_PROGRESS" -> 1; "FAILED" -> 2; "OPEN" -> 3; "DONE" -> 4; "CANCELLED" -> 5; else -> 6 }
    fun statusRank(task: JsonObject) = if (isRunning(task)) 0 else if (isQueued(task)) 1 else lifecycleRank(task.text("status")) + 1

    /** Stable sort; equal pairs keep the server's createdAt-desc order. */
    fun sorted(items: List<JsonObject>, sort: TaskSort, descending: Boolean): List<JsonObject> {
        val compare: (JsonObject, JsonObject) -> Int = when (sort) {
            TaskSort.CREATED -> { a, b -> a.text("createdAt").orEmpty().compareTo(b.text("createdAt").orEmpty()) }
            TaskSort.STATUS -> { a, b -> statusRank(a) - statusRank(b) }
            TaskSort.TITLE -> { a, b -> natural(a.text("title"), b.text("title")) }
            TaskSort.ASSIGNEE -> { a, b -> natural(a.obj("assignee")?.text("name"), b.obj("assignee")?.text("name")) }
        }
        return items.withIndex().sortedWith { a, b ->
            val c = compare(a.value, b.value).let { if (descending) -it else it }
            if (c != 0) c else a.index.compareTo(b.index)
        }.map { it.value }
    }
    /** `.numeric, .caseInsensitive`: digit runs compare by value. */
    internal fun natural(a: String?, b: String?): Int {
        val left = a.orEmpty().lowercase(); val right = b.orEmpty().lowercase()
        var i = 0; var j = 0
        while (i < left.length && j < right.length) {
            if (left[i].isDigit() && right[j].isDigit()) {
                val si = i; while (i < left.length && left[i].isDigit()) i++
                val sj = j; while (j < right.length && right[j].isDigit()) j++
                val x = left.substring(si, i).trimStart('0'); val y = right.substring(sj, j).trimStart('0')
                if (x.length != y.length) return x.length - y.length
                val c = x.compareTo(y); if (c != 0) return c
            } else {
                if (left[i] != right[j]) return left[i] - right[j]
                i++; j++
            }
        }
        return (left.length - i) - (right.length - j)
    }

    fun overlayPill(running: Boolean, queued: Boolean, l10n: OrbitL10n = ENGLISH_TASK_WORDS): TaskPill? =
        if (running) TaskPill(PillKind.RUNNING, l10n.t(Common.running)) else if (queued) TaskPill(PillKind.QUEUED, l10n.t(Sessions.displayQueued)) else null
    fun pill(task: JsonObject, l10n: OrbitL10n = ENGLISH_TASK_WORDS): TaskPill =
        overlayPill(isRunning(task), isQueued(task), l10n) ?: statusPill(task.text("status"), l10n)
    fun statusPill(status: String?, l10n: OrbitL10n = ENGLISH_TASK_WORDS): TaskPill = when (status) {
        "DONE" -> TaskPill(PillKind.DONE, l10n.t(Common.statusDone))
        "IN_PROGRESS" -> TaskPill(PillKind.IN_PROGRESS, l10n.t(Common.statusInProgress))
        "FAILED" -> TaskPill(PillKind.FAILED, l10n.t(Common.statusFailed))
        "CANCELLED" -> TaskPill(PillKind.CANCELLED, l10n.t(Common.statusCancelled))
        else -> TaskPill(PillKind.OPEN, l10n.t(Common.statusOpen))
    }
}

/** Dates in the browser's words (`RelativeTime`, `TaskDetailLogic.formatted`). */
object TaskTime {
    fun parse(iso: String?): Instant? = iso?.let { runCatching { Instant.parse(it) }.getOrNull() }
    fun relative(iso: String, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault(),
        l10n: OrbitL10n = ENGLISH_TASK_WORDS): String? {
        val date = parse(iso) ?: return null
        val diff = Duration.between(date, now).seconds.toDouble()
        val english = when {
            diff < 60 -> "just now"
            diff < 3600 -> "${(diff / 60).toInt()}m ago"
            diff < 86_400 -> "${(diff / 3600).toInt()}h ago"
            diff < 604_800 -> "${(diff / 86_400).toInt()}d ago"
            diff < 4 * 604_800 -> "${(diff / 604_800).toInt()}w ago"
            else -> return monthDay(l10n, locale).format(date.atZone(zone))
        }
        return SpanWords.ago(english, l10n)
    }
    fun elapsed(iso: String, now: Instant = Instant.now(), l10n: OrbitL10n = ENGLISH_TASK_WORDS): String? {
        val date = parse(iso) ?: return null
        val diff = maxOf(0L, Duration.between(date, now).seconds)
        return SpanWords.span(when {
            diff < 60 -> "${diff}s"
            diff < 3600 -> "${diff / 60}m"
            diff < 86_400 -> "${diff / 3600}h"
            else -> "${diff / 86_400}d"
        }, l10n)
    }
    /** "Sep 26, 4:48 AM": the month and day, then the locale's short time; in another interface language, that language's. */
    fun local(iso: String?, zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault(),
        l10n: OrbitL10n = ENGLISH_TASK_WORDS): String? {
        val date = parse(iso)?.atZone(zone) ?: return null
        if (l10n.language != UiLanguage.EN) {
            val ui = Locale.forLanguageTag(l10n.language.tag)
            return monthDay(l10n, ui).format(date) + " " + DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(ui).format(date)
        }
        return DateTimeFormatter.ofPattern("MMM d", locale).format(date) + ", " +
            DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale).format(date)
    }
    /** `Sep 26` in English; in another interface language its own month and day, read off its medium date with the year left out. */
    fun monthDay(l10n: OrbitL10n, locale: Locale = Locale.getDefault()): DateTimeFormatter {
        if (l10n.language == UiLanguage.EN) return DateTimeFormatter.ofPattern("MMM d", locale)
        val ui = Locale.forLanguageTag(l10n.language.tag)
        val pattern = DateTimeFormatterBuilder.getLocalizedDateTimePattern(FormatStyle.MEDIUM, null, IsoChronology.INSTANCE, ui)
        return DateTimeFormatter.ofPattern(pattern.replace(Regex("y+[^Md]*"), "").trim(), ui)
    }
}

open class OwnerConfirmationWords(val l10n: OrbitL10n = ENGLISH_TASK_WORDS) {
    val confirmAction get() = l10n.t(Projects.evidenceDecisionConfirm)
    val waitingForConfirmation get() = l10n.t(Projects.confirmTaskWaiting)
    val underReview get() = l10n.t(Projects.confirmReviewUnder)
}

object OwnerConfirmationCopy : OwnerConfirmationWords()

/** A task page's words in [l10n]'s language; [TaskDetailCopy] is the English set. */
open class TaskDetailWords(val l10n: OrbitL10n = ENGLISH_TASK_WORDS) {
    private fun t(key: String, vararg args: Pair<String, Any>) = l10n.t(key, args.toMap())
    private fun table(keys: Map<String, String>) = keys.mapValues { (_, key) -> t(key) }
    val dependenciesHeading get() = t(Sessions.approvalDagDependencies)
    val acceptanceHeading get() = t(Projects.taskAcceptanceTitle)
    val inputsHeading get() = t(Projects.taskSharedInputs)
    val attributionHeading get() = t(Projects.taskAttrCard)
    val followedByHeading get() = t(Projects.watchFollowedBy)
    val runNow get() = t(Sessions.transcriptCapacityRunNow)
    // The page led by the agent's work (TaskDetailAgentFirst.swift, boards 04–05).
    val nowHeading get() = t(Projects.taskNow)
    /** The evidence card's heading on a done task; `evidenceHeading` on any other. */
    val deliveredHeading get() = t(Projects.taskDelivered)
    val evidenceHeading get() = t(Projects.taskEvidenceTitle)
    val doneMeansHeading get() = t(Projects.taskDoneMeans)
    val briefHeading get() = t(Projects.taskBrief)
    val planHeading get() = t(Projects.taskInPlan)
    val runsWithHeading get() = t(Projects.taskRunsWith)
    val activityHeading get() = t(Projects.taskActivity)
    val showGraph get() = t(Projects.taskShowGraph)
    val hideGraph get() = t(Projects.taskHideGraph)
    val runAgain get() = t(Projects.taskRunAgain)
    val changesApplyToNextRun get() = t(Projects.taskChangesNextRun)
    val toTheRun get() = t(Projects.taskToTheRun)
    val comment get() = t(Projects.taskComment)
    val sentToTheRun get() = t(Projects.taskSentToRun)
    fun messageWhileItWorks(name: String) = t(Projects.taskMessageAgent, "name" to name)
    fun isWorking(name: String) = t(Projects.taskAgentWorking, "name" to name)
    val theAgent get() = t(Projects.taskTheAgent)
    val theAgentInASentence get() = t(Projects.taskTheAgentLower)
    val evidenceAccepted get() = t(Projects.taskEvidenceAccepted)
    val evidenceSentBack get() = t(Projects.taskEvidenceSentBack)
    val evidenceAwaiting get() = t(Projects.taskEvidenceAwaiting)
    val notProven get() = t(Projects.taskNotProven)
    fun showAll(count: Int) = t(Projects.taskEvidenceShowAll, "count" to "$count")
    val evidenceDetails get() = t(Projects.taskEvidenceDetails)
    val evidenceNoteTitle get() = t(Projects.taskEvidenceNoteTitle)
    val evidenceClaimTitle get() = t(Projects.taskEvidenceClaimTitle)
    val evidenceFilesTitle get() = t(Projects.taskEvidenceFilesTitle)
    val evidenceCommitsTitle get() = t(Projects.taskEvidenceCommitsTitle)
    val evidenceRunsTitle get() = t(Projects.taskEvidenceRunsTitle)
    /** "Filed", "Filed by Ada": the word in tag 0 is drawn bold. */
    fun filedSegments(creator: String?) = if (creator == null) l10n.segments(Projects.taskFiled) else l10n.segments(Projects.taskFiledBy, mapOf("name" to creator))
    /** "from Brainstorm", the conversation that filed it. */
    fun fromSession(title: String) = t(Projects.taskFromSession, "title" to title)
    // TasksView.swift's own words for the menu, the Runs with line and its sheet.
    val markDone get() = t(Sessions.ownerRequestMarkDone)
    val agentLabel get() = t(Sessions.approvalAgent)
    val providerDefault get() = t(Projects.taskProviderDefault)
    val noInputFiles get() = t(Projects.taskNoInputFiles)
    fun inputFiles(count: Int) = t(Projects.taskInputFiles, "count" to count)
    fun listNamed(title: String) = t(Projects.taskListNamed, "title" to title)
    val done get() = t(Common.done)
    val nothingStartsThisTask get() = t(Projects.taskHintNothingStarts)
    val assigneeLabel get() = t(Projects.taskAssignee)
    val providerLabel get() = t(Sessions.pickerProvider)
    val modelLabel get() = t(Sessions.pickerModel)
    val listLabel get() = t(Projects.taskListLabel)
    val startAtLabel get() = t(Projects.scheduleStartAt)
    val projectCancelledNote get() = t(Projects.taskProjectCancelledNote)
    val scheduleNotSet get() = t(Settings.statusNotSet)
    val saveSchedule get() = t(Projects.scheduleStartSave)
    val cancelSchedule get() = t(Projects.scheduleStartCancel)
    val scheduleSaved get() = t(Projects.scheduleStartSaved)
    val scheduleCancelled get() = t(Projects.scheduleStartCancelled)
    val scheduleHintUnscheduled get() = t(Projects.scheduleStartOptional)
    val scheduleHintUnreadable get() = t(Projects.scheduleStartUnreadable)
    fun scheduleHint(local: String) = t(Projects.scheduleStartHint, "when" to local)
    val pickDate get() = t(Projects.taskPickDate)
    val pickTime get() = t(Projects.taskPickTime)
    val noDependencies get() = t(Projects.taskNoDependencies)
    val addPrerequisite get() = t(Projects.depAddPrerequisite)
    val autoRunWhenReady get() = t(Projects.taskAutoRunLabel)
    val graphView get() = t(Projects.taskViewGraph)
    val listView get() = t(Projects.taskListLabel)
    val currentTask get() = t(Projects.depListCurrent)
    val noAdjacentRelationships get() = t(Projects.depListNoRelations)
    val removePrerequisiteTitle get() = t(Projects.depRemoveTitle)
    val removePrerequisiteDetail get() = t(Projects.depRemoveDetail)
    fun removePrerequisiteLabel(title: String) = t(Projects.depRemoveLabel, "title" to title)
    fun dependsOn(titles: String) = t(Projects.depListDependsOn, "titles" to titles)
    fun requiredBy(titles: String) = t(Projects.depListRequiredBy, "titles" to titles)
    val noMatchingTasks get() = t(Projects.depNoMatchingTasks)
    val remove get() = t(Projects.taskRemove)
    val graphLimitReached get() = t(Projects.taskGraphLimitReached)
    fun dependencySummary(connected: Int, loaded: Boolean, upstream: Int, downstream: Int) =
        t(if (loaded) Projects.taskConnectedLoaded else Projects.taskSharedConnected,
            "connected" to "$connected", "upstream" to "$upstream", "downstream" to "$downstream")
    fun failedPrerequisites(n: Int) = t(Projects.taskPrerequisiteFailed, "count" to n)
    fun completedPrerequisites(done: Int, total: Int) = t(Projects.taskPrerequisitesComplete, "done" to "$done", "total" to "$total")
    fun graphSnapshotLimit(maxDepth: Int?, maxNodes: Int?, maxEdges: Int?) =
        if (maxEdges == null) t(Projects.depSnapshotLimit, "depth" to "${maxDepth ?: 8}", "nodes" to "${maxNodes ?: 100}")
        else t(Projects.depSnapshotLimitEdges, "depth" to "${maxDepth ?: 8}", "nodes" to "${maxNodes ?: 100}", "edges" to "$maxEdges")
    val showMore get() = t(Sessions.messageShowMore)
    val showLess get() = t(Common.showLess)
    val acceptanceCriteriaLabel get() = t(Projects.taskStartCriteria)
    val automaticJudgementLabel get() = t(Projects.taskAcceptanceAutomatic)
    val edit get() = t(Common.edit)
    val acceptanceEmpty get() = t(Projects.taskAcceptanceEmpty)
    val acceptanceAutomaticHint get() = t(Projects.taskAcceptanceHint)
    val acceptancePairIncomplete get() = t(Projects.taskAcceptanceIncomplete)
    val acceptanceExitCodeNotAnInteger get() = t(Projects.taskAcceptanceNotInteger)
    val acceptanceCriteriaPlaceholder get() = t(Projects.taskAcceptancePlaceholder)
    val acceptanceCommandLabel get() = t(Sessions.composerMenuCommand)
    val acceptanceCommandPlaceholder get() = t(Projects.taskAcceptanceCommandExample, "command" to "npm test -w @orbit/web")
    val doneWhenItExits get() = t(Projects.taskAcceptanceExits)
    val saveAcceptance get() = t(Projects.taskAcceptanceSave)
    val cancel get() = t(Common.cancel)
    val acceptanceSaved get() = t(Projects.taskAcceptanceSaved)
    val inputsHint get() = t(Projects.taskInputsHint)
    val addFile get() = t(Projects.taskInputAdd)
    val removeInputTitle get() = t(Projects.taskInputRemoveTitle)
    val removeInputDetail get() = t(Projects.taskInputRemoveDetail)
    val removeInput get() = t(Projects.taskInputRemove)
    val countsTowardsLabel get() = t(Projects.taskAttrCountsTowards)
    val noticedInLabel get() = t(Projects.taskAttrNoticedIn)
    val crossingLabel get() = t(Projects.taskAttrCrossing)
    val blockedByLabel get() = t(Projects.taskAttrBlockedBy)
    val evidenceOnly get() = t(Projects.taskAttrEvidenceOnly)
    /** "Trigger push": what the work was noticed on. */
    fun trigger(event: String) = t(Projects.taskAttrTriggerEvent, "event" to event)
    fun attributionTask(title: String) = t(Projects.taskAttrTask, "title" to title)
    fun attributionSession(title: String?) = t(Projects.taskAttrSession, "title" to (title ?: t(Projects.taskAttrUntitled)))
    fun owner(owner: String) = t(Projects.taskAttrOwner, "owner" to owner)
    fun nextChecked(time: String) = t(Projects.taskAttrNextChecked, "time" to time)
    val notReported get() = t(Projects.taskAttrNotReported)
    val attributionUnavailable get() = t(Projects.taskAttrLoadFailed)
    val absentReason get() = table(mapOf(
        "FILED_UNDER_NO_PROJECT" to Projects.taskAttrNoProject,
        "NO_DISCOVERY_RECORDED" to Projects.taskAttrNoDiscovery,
        "NO_CROSSING_DECLARED" to Projects.taskAttrNoCrossing,
        "NOTHING_BLOCKING_ATTRIBUTION" to Projects.taskAttrNothingBlocking,
    ))
    val crossingStateLabel get() = table(mapOf("PENDING" to Projects.taskAttrWaitingAnswer, "APPROVED" to Projects.taskAttrApproved,
        "DENIED" to Projects.taskAttrRefused, "APPLIED" to Projects.taskAttrApplied))
    val crossingStateMeaning get() = table(mapOf(
        "PENDING" to Projects.taskAttrPendingMeaning,
        "APPROVED" to Projects.taskAttrApprovedMeaning,
        "DENIED" to Projects.taskAttrRefusedMeaning,
        "APPLIED" to Projects.taskAttrAppliedMeaning,
    ))
    /** What each state means for a request to move this task (iOS 779471b97), where `crossingStateMeaning` speaks for a filing: the
     * task is already filed, so "not filed anywhere until you answer" would be false of it. */
    val moveTaskStateMeaning get() = table(mapOf(
        "PENDING" to Projects.taskAttrMovePending,
        "APPROVED" to Projects.taskAttrMoveApproved,
        "DENIED" to Projects.taskAttrMoveRefused,
        "APPLIED" to Projects.taskAttrMoveApplied,
    ))
    val followTask get() = t(Projects.watchFollowTask)
    val loadingWatches get() = t(Projects.watchLoading)
    val watchesUnavailable get() = t(Projects.watchLoadFailed)
    val nothingWatching get() = t(Projects.watchNoneOnTask)
    val follow get() = t(Projects.watchFollow)
    val watchingLabel get() = t(Sessions.transcriptTasksWatching)
    val waitUntilTheTask get() = t(Projects.watchEditorWaitUntil, "noun" to t(Projects.watchNounTask, "count" to 1))
    val thenLabel get() = t(Projects.watchEditorThen)
    val notifyMe get() = t(Projects.watchEditorNotify)
    val notifyYou get() = t(Projects.watchActionNotify)
    val paused get() = t(Sessions.linePaused)
    val stopWatchingAfter get() = t(Projects.watchEditorStopAfter)
    val followDeadlineHint get() = t(Projects.watchEditorExpires)
    val following get() = t(Projects.watchEditorFollowing)
    val followMatchedAtOnce get() = t(Projects.watchEditorAlreadyTrue)
    val suggestedLabel get() = t(Projects.taskSuggested)
    val noSuggestion get() = t(Projects.taskHintNone)
    val noSuggestionDetail get() = t(Projects.taskHintNoneDetail)
    val modelHintDetail get() = table(mapOf(
        "S" to Projects.taskHintS,
        "M" to Projects.taskHintM,
        "L" to Projects.taskHintL,
        "XL" to Projects.taskHintXL,
    ))
    fun coordinatorReason(reason: String) = t(Projects.taskCoordinatorReason, "reason" to reason)
    val smartSelectionPlaceholder get() = t(Projects.taskSmartSelection)
    val defaultEffort get() = t(Projects.taskDefaultEffort)
    fun wouldHavePicked(pick: String, level: String) = t(Projects.taskRouteWould, "pick" to pick, "level" to level)
    fun why(pick: String) = t(Projects.taskRouteWhy, "pick" to pick)
    val usageLimitNote get() = t(Projects.taskRouteUsageLimit)
    fun policy(version: Int) = t(Projects.taskRoutePolicy, "version" to "$version")
    fun decided(time: String) = t(Projects.taskRouteDecided, "time" to time)
    // The composer's chip on a task run smart selection routed (iOS 6826eed7e, 4622c6a60): its menu's head, its note, and the way to
    // the task; what the chip's spoken name ends on while it carries the ✦.
    fun pickedBySmartSelection(tier: String) = t(Sessions.pickerSmartTier, "level" to tier)
    val chipPickedBySmartSelection get() = t(Sessions.pickerPickedBySmart)
    val modelChangeAppliesToThisRun get() = t(Sessions.pickerSmartNote)
    val openTask get() = t(Sessions.pickerOpenTask)
    // TasksView.swift's own words beside the copy file's.
    val loadFailed get() = t(Projects.taskLoadFailedTitle)
    val unavailable get() = t(Projects.taskUnavailable)
    val runDisabledBlockedFailed get() = t(Projects.taskRunBlockedFailed)
    val runDisabledBlocked get() = t(Projects.taskRunBlocked)
    val runDisabledBusy get() = t(Projects.taskRunBusy)
    val runDisabledUnassigned get() = t(Projects.taskRunUnassigned)
    val runDisabledNoRunner get() = t(Projects.taskRunNoRunner)
    val deleteTask get() = t(Projects.taskDeleteAction)
    val commentPlaceholder get() = t(Projects.taskCommentHint)
    val untitledSession get() = t(Sessions.listUntitled)
    val untitledTask get() = t(Projects.taskUntitled)
    val unknownAuthor get() = t(Projects.taskUnknownAuthor)
    fun startedAt(time: String) = t(Projects.taskStartedAt, "time" to time)
    fun lastProgress(time: String) = t(Projects.taskLastProgress, "time" to time)
}

object TaskDetailCopy : TaskDetailWords()

open class TaskReopenWords(val l10n: OrbitL10n = ENGLISH_TASK_WORDS) {
    val actionLabel get() = l10n.t(Projects.taskReopenAction)
    val modalTitle get() = l10n.t(Projects.taskReopenTitle)
    val modalOK get() = l10n.t(Sessions.ownerRequestReopen)
    val modalBody get() = l10n.t(Projects.taskReopenExplain)
    val modalProject get() = l10n.t(Projects.taskReopenProject)
    val modalRetired get() = l10n.t(Projects.taskReopenRetired)
}

object TaskReopenCopy : TaskReopenWords()

object TaskReopen {
    private val statuses = setOf("DONE", "CANCELLED", "FAILED")
    fun isOffered(task: JsonObject) = task.text("status") in statuses
    fun paragraphs(task: JsonObject?, l10n: OrbitL10n = ENGLISH_TASK_WORDS): List<String> = buildList {
        val words = TaskReopenWords(l10n)
        add(words.modalBody)
        if (!task?.text("projectId").isNullOrEmpty()) add(words.modalProject)
        if (!task?.text("terminalReason").isNullOrEmpty()) add(words.modalRetired)
    }
    /** `status: OPEN` with both retirement fields as an explicit null, in one request. */
    fun request() = buildJsonObject { put("status", "OPEN"); put("supersededByTaskId", JsonNull); put("terminalReason", JsonNull) }
}

open class TaskJudgmentWords(val l10n: OrbitL10n = ENGLISH_TASK_WORDS) {
    private fun table(keys: Map<String, String>) = keys.mapValues { (_, key) -> l10n.t(key) }
    val gateActionLabel get() = l10n.t(Projects.taskGateAction)
    val gateChip get() = l10n.t(Projects.taskGateChip)
    val completionCriterionChip get() = table(mapOf(
        "EXECUTABLE" to Sessions.approvalBatchJudgedCommand,
        "VERIFICATION" to Sessions.approvalBatchJudgedCheck,
        "EVIDENCE_JUDGMENT" to Sessions.approvalBatchJudgedEvidence,
        "OWNER_CONFIRMED" to Sessions.approvalBatchJudgedOwner,
    ))
    val verificationSubjectHint get() = table(mapOf(
        "MISSING" to Projects.taskGateMissing,
        "PENDING" to Projects.taskGatePending,
        "RUNNING" to Projects.taskGateRunning,
        "BLOCKED" to Projects.taskGateBlocked,
        "FAILED" to Projects.taskGateFailed,
        "PASSED" to Projects.taskGatePassed,
    ))
    val verifierCardHeading get() = l10n.t(Projects.taskVerifierHeading)
    val verifierCardEntry get() = l10n.t(Projects.taskVerifierView)
}

object TaskJudgmentCopy : TaskJudgmentWords()

data class TaskJudgmentChip(val isGate: Boolean, val text: String)

object TaskJudgment {
    fun isGateRow(task: JsonObject) = task.text("completionPolicy") == "VERIFICATION_PASSED" &&
        (task["verifiesTaskId"] == null || task["verifiesTaskId"] is JsonNull)
    fun chip(task: JsonObject, l10n: OrbitL10n = ENGLISH_TASK_WORDS, inTeam: Boolean = false): TaskJudgmentChip? {
        val words = TaskJudgmentWords(l10n)
        if (isGateRow(task)) return TaskJudgmentChip(true, words.gateChip)
        if (inTeam && task.text("completionCriterion") == "OWNER_CONFIRMED") return TaskJudgmentChip(false, TeamAccounts.JUDGED_BY_PERSON_IN_CHARGE)
        return words.completionCriterionChip[task.text("completionCriterion")]?.let { TaskJudgmentChip(false, it) }
    }
    fun verifierPill(verifier: JsonObject, l10n: OrbitL10n = ENGLISH_TASK_WORDS): TaskPill = when (verifier.text("verdict")) {
        "PASS" -> TaskPill(PillKind.DONE, l10n.t(Projects.taskVerifierPass))
        "FAIL", "INCONCLUSIVE" -> TaskPill(PillKind.FAILED, l10n.t(Projects.taskVerifierFail))
        else -> TaskPill(PillKind.OPEN, l10n.t(Common.statusOpen))
    }
    fun gateHint(verificationState: String?, l10n: OrbitL10n = ENGLISH_TASK_WORDS): String {
        val hints = TaskJudgmentWords(l10n).verificationSubjectHint
        return hints[verificationState ?: "PENDING"] ?: hints.getValue("PENDING")
    }
}

/** The refusal a Run or message meets when another run holds the task, read by code. */
object TaskRunHandoff {
    private val en get() = ENGLISH_TASK_WORDS
    val heldTitle get() = en.t(Projects.taskRunHeldTitle)
    val heldBody get() = en.t(Projects.taskRunHeldBody)
    val endingTitle get() = en.t(Projects.taskRunEndingTitle)
    val endingBody get() = en.t(Projects.taskRunEndingBody)
    val pinTitle get() = en.t(Projects.taskRunPinTitle)
    val openTheRun get() = openTheRun(en)
    fun openTheRun(l10n: OrbitL10n) = l10n.t(Projects.taskRunOpenRun)
    val clearThePin get() = clearThePin(en)
    fun clearThePin(l10n: OrbitL10n) = l10n.t(Projects.taskRunClearPin)
    val runEntryLabel get() = en.t(Projects.taskRunRun)
    val retryEntryLabel get() = en.t(Common.retry)
    val openRunEntryHint get() = openRunEntryHint(en)
    fun openRunEntryHint(l10n: OrbitL10n) = l10n.t(Projects.taskRunOpenHint)

    enum class Kind { HELD, ENDING, PIN }
    data class Conflict(val kind: Kind, val title: String, val body: String, val sessionId: String?, val taskId: String?)

    /** Null for a code this build has no words for; the caller then shows the server's own sentence. */
    fun readConflict(error: Throwable, l10n: OrbitL10n = ENGLISH_TASK_WORDS): Conflict? {
        if (error !is ApiError || error.status != 409) return null
        val body = error.body as? JsonObject ?: return null
        fun string(key: String) = body.text(key)?.takeIf { it.isNotEmpty() }
        val session = string("conflictingSessionId")
        val task = string("taskId")
        return when (body.text("code")) {
            "TASK_ALREADY_RUNNING" -> if (body.flag("conflictingSessionEnding"))
                Conflict(Kind.ENDING, l10n.t(Projects.taskRunEndingTitle), l10n.t(Projects.taskRunEndingBody), session, task)
                else Conflict(Kind.HELD, l10n.t(Projects.taskRunHeldTitle), l10n.t(Projects.taskRunHeldBody), session, task)
            "TASK_RUN_PIN_CONFLICT" -> {
                val pinned = string("pinnedTo") ?: l10n.t(Projects.taskRunAnotherProvider)
                val running = string("runningOn") ?: l10n.t(Projects.taskRunDifferentOne)
                Conflict(Kind.PIN, l10n.t(Projects.taskRunPinTitle),
                    l10n.t(Projects.taskRunPinBody, mapOf("pinned" to pinned, "running" to running)), session, task)
            }
            else -> null
        }
    }

    enum class EntryKind { RUN, RETRY, OPEN_RUN }
    data class Entry(val kind: EntryKind, val label: String, val sessionId: String?)
    /** The live run wins over `status`, which lags. */
    fun entry(task: JsonObject, l10n: OrbitL10n = ENGLISH_TASK_WORDS): Entry {
        val busy = TaskDetailLogic.liveRun(task)
        if (task.flag("running") || task.flag("queued") || busy != null) return Entry(EntryKind.OPEN_RUN, openTheRun(l10n), busy?.text("id"))
        return if (task.text("status") == "FAILED") Entry(EntryKind.RETRY, l10n.t(Common.retry), null)
            else Entry(EntryKind.RUN, l10n.t(Projects.taskRunRun), null)
    }
}

/** What a task's panel offers about its own confirmation (`OwnerConfirmations.panelAction`). */
sealed interface OwnerPanelAction {
    data class Pointer(val sessionId: String) : OwnerPanelAction
    data class UnderReview(val sessionId: String) : OwnerPanelAction
    data object Confirm : OwnerPanelAction
}

object OwnerConfirmations {
    private val confirmableStatuses = setOf("OPEN", "IN_PROGRESS")
    /** `view` null is the read not having come back: only a task with no runs may confirm then. */
    fun panelAction(view: JsonObject?, task: JsonObject): OwnerPanelAction? {
        view?.obj("waiting")?.let { waiting ->
            val session = waiting.text("sessionId") ?: return null
            return if (waiting.obj("review")?.text("state") == "UNDER_REVIEW") OwnerPanelAction.UnderReview(session)
                else OwnerPanelAction.Pointer(session)
        }
        if (view != null) {
            if (view.text("completionCriterion") != "OWNER_CONFIRMED" || view.text("status") !in confirmableStatuses) return null
            return OwnerPanelAction.Confirm
        }
        if (task.text("completionCriterion") != "OWNER_CONFIRMED" || task.text("status") !in confirmableStatuses) return null
        return if (task.objects("sessions").isEmpty()) OwnerPanelAction.Confirm else null
    }
    /** The panel's press answers no run: an explicit null `requestId`, and a CONFIRM names no review record. */
    fun panelRequest() = buildJsonObject { put("decision", "CONFIRM"); put("requestId", JsonNull); put("reviewRecordId", JsonNull) }
}

/** The two presses under a task's title (`TaskDetailActionRow`). */
data class TaskActionRow(val leading: Leading?, val trailing: Trailing?) {
    sealed interface Leading {
        data class Waiting(val sessionId: String) : Leading
        data class UnderReview(val sessionId: String) : Leading
        data object ConfirmDone : Leading
    }
    sealed interface Trailing {
        data class OpenRun(val sessionId: String?) : Trailing
        data object RunNow : Trailing
        data object Retry : Trailing
        data object Gate : Trailing
    }
    val stacked get() = (leading is Leading.Waiting || leading is Leading.UnderReview) && trailing != null
    val isEmpty get() = leading == null && trailing == null
}

data class AttributionRow(val label: String, val text: String, val absent: Boolean = false, val tags: List<String> = emptyList(),
    val notes: List<String> = emptyList(), val link: Pair<String, String>? = null)

data class DependencyRow(val node: JsonObject, val isFocus: Boolean, val relationships: String, val removable: Boolean) {
    val id get() = node.text("id").orEmpty()
}

data class AcceptanceDraft(val criteria: String = "", val command: String = "", val exitCode: String = "") {
    constructor(task: JsonObject?) : this(task?.text("acceptanceCriteria").orEmpty(), task?.text("acceptanceCommand").orEmpty(),
        (task?.get("acceptanceExpectedExitCode") as? JsonPrimitive)?.longOrNull?.toString().orEmpty())
    val problem: String? get() = problem(ENGLISH_TASK_WORDS)
    fun problem(l10n: OrbitL10n): String? {
        val c = command.trim(); val e = exitCode.trim()
        if (c.isEmpty() && e.isEmpty()) return null
        if (c.isEmpty() || e.isEmpty()) return TaskDetailWords(l10n).acceptancePairIncomplete
        return if (isWholeNumber(e)) null else TaskDetailWords(l10n).acceptanceExitCodeNotAnInteger
    }
    private fun samePair(other: AcceptanceDraft) = command.trim() == other.command.trim() && exitCode.trim() == other.exitCode.trim()
    fun changed(from: AcceptanceDraft) = criteria.trim() != from.criteria.trim() || !samePair(from)
    fun canSave(over: AcceptanceDraft) = changed(over) && problem == null
    /** Only the fields that moved; blank clears, and the command goes with its exit code. */
    fun patch(over: AcceptanceDraft): JsonObject = buildJsonObject {
        if (criteria.trim() != over.criteria.trim()) put("acceptanceCriteria", blankToNull(criteria)?.let(::JsonPrimitive) ?: JsonNull)
        if (!samePair(over)) {
            val c = blankToNull(command)
            if (c != null) {
                put("acceptanceCommand", c)
                put("acceptanceExpectedExitCode", exitCode.trim().toIntOrNull()?.let(::JsonPrimitive) ?: JsonNull)
            } else { put("acceptanceCommand", JsonNull); put("acceptanceExpectedExitCode", JsonNull) }
        }
    }
    companion object {
        fun blankToNull(value: String) = value.takeUnless { it.isBlank() }
        fun isWholeNumber(s: String): Boolean {
            val digits = s.removePrefix("-")
            return digits.isNotEmpty() && digits.all { it in '0'..'9' } && digits.length <= 9
        }
    }
}

object TaskDetailLogic {
    /** What an unpinned task runs on: the server's `runsWith`, the resolution its dispatch makes (its project's coordinator session,
     * else the workspace's newest person-opened session; web `unpinnedRuns`). Null under a pin, which the pins already say, and from
     * an older server, which sends none. */
    fun unpinnedRuns(task: JsonObject): JsonObject? =
        task.obj("runsWith")?.takeIf { it.text("source").let { source -> source != null && source != "TASK_PIN" } }

    /** A stopped task — done or cancelled — draws no run here: Reopen task and Run again are in ⋯ (board 05), as on iOS. */
    fun actionRow(owner: OwnerPanelAction?, status: String?, gate: Boolean, entry: TaskRunHandoff.Entry): TaskActionRow {
        val leading = when (owner) {
            is OwnerPanelAction.Pointer -> TaskActionRow.Leading.Waiting(owner.sessionId)
            is OwnerPanelAction.UnderReview -> TaskActionRow.Leading.UnderReview(owner.sessionId)
            OwnerPanelAction.Confirm -> TaskActionRow.Leading.ConfirmDone
            null -> null
        }
        val trailing = when {
            status == "DONE" || (status == "CANCELLED" && !gate && entry.kind != TaskRunHandoff.EntryKind.OPEN_RUN) -> null
            !gate && entry.kind == TaskRunHandoff.EntryKind.OPEN_RUN -> TaskActionRow.Trailing.OpenRun(entry.sessionId)
            gate -> TaskActionRow.Trailing.Gate
            entry.kind == TaskRunHandoff.EntryKind.RETRY -> TaskActionRow.Trailing.Retry
            else -> TaskActionRow.Trailing.RunNow
        }
        return TaskActionRow(leading, trailing)
    }

    /** The server's finished SOURCE sentence of a task forked from a session (task-fork-from-session §2.3, SR18), shown verbatim;
     * a session's detail carries the same field. Null when absent, null or empty: older servers do not send it. */
    fun forkSource(row: JsonObject): String? = row.text("forkSource")?.takeUnless { it.isBlank() }

    /** Asked first like the browser's: a gate row is not waiting on a prerequisite or a workspace. */
    fun runDisabledHint(task: JsonObject, assigneeHasRunner: Boolean, l10n: OrbitL10n = ENGLISH_TASK_WORDS): String? {
        val words = TaskDetailWords(l10n)
        return when {
            TaskJudgment.isGateRow(task) -> TaskJudgment.gateHint(task.text("verificationState"), l10n)
            TaskListLogic.isBlocked(task) -> if (task.text("dependencyState") == "BLOCKED_FAILED") words.runDisabledBlockedFailed
                else words.runDisabledBlocked
            TaskListLogic.isBusy(task) -> words.runDisabledBusy
            task.obj("assignee") == null -> words.runDisabledUnassigned
            !assigneeHasRunner -> words.runDisabledNoRunner
            else -> null
        }
    }

    /** OrbitKit's `runNowHint`: on a Run that can be taken, that it is the task's only start. Auto-run never picks up an
     * OPEN task in no project that has no prerequisites, and a scheduled start does start it, so only that task gets it —
     * and not from a row that does not carry its prerequisites. */
    fun runNowHint(task: JsonObject, l10n: OrbitL10n = ENGLISH_TASK_WORDS): String? = TaskDetailWords(l10n).nothingStartsThisTask.takeIf {
        task.text("status") == "OPEN" && task.text("projectId") == null && (task["dependsOn"] as? JsonArray)?.isEmpty() == true &&
            task.text("runAt").isNullOrEmpty() &&
            // A startWhen starts it, as a runAt does (docs/condition-triggers-design.md §6.2).
            io.orbitd.android.core.schedule.TaskStartWhenView.parse(task["startWhen"])?.waitingLine == null
    }

    fun scheduleValue(runAt: String?, zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault(),
        l10n: OrbitL10n = ENGLISH_TASK_WORDS): String {
        if (runAt.isNullOrEmpty()) return TaskDetailWords(l10n).scheduleNotSet
        return TaskTime.local(runAt, zone, locale, l10n) ?: runAt
    }
    fun scheduleHint(runAt: String?, zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault(),
        l10n: OrbitL10n = ENGLISH_TASK_WORDS): String {
        val words = TaskDetailWords(l10n)
        if (runAt.isNullOrEmpty()) return words.scheduleHintUnscheduled
        return TaskTime.local(runAt, zone, locale, l10n)?.let(words::scheduleHint) ?: words.scheduleHintUnreadable
    }

    /** The server's component, or until it arrives (or when it could not be read) the direct edges alone. */
    fun dependencyGraph(task: JsonObject, loaded: JsonObject?): JsonObject {
        val id = task.text("id").orEmpty()
        if (loaded != null && ObjectId.same(loaded.text("focusTaskId"), id)) return loaded
        fun node(ref: JsonObject, depth: Int) = buildJsonObject {
            put("id", ref.text("id").orEmpty()); put("title", ref.text("title") ?: ref.text("id").orEmpty())
            put("status", ref.text("status") ?: "OPEN"); put("depth", depth)
        }
        val prerequisites = task.objects("dependsOn").mapNotNull { it.obj("dependsOnTask") }
        val dependents = task.objects("dependedOnBy").mapNotNull { it.obj("task") }
        return buildJsonObject {
            put("focusTaskId", id)
            putJsonArray("nodes") {
                add(node(task, 0)); prerequisites.forEach { add(node(it, 1)) }; dependents.forEach { add(node(it, 1)) }
            }
            putJsonArray("edges") {
                prerequisites.forEach { add(buildJsonObject { put("sourceTaskId", it.text("id").orEmpty()); put("targetTaskId", id) }) }
                dependents.forEach { add(buildJsonObject { put("sourceTaskId", id); put("targetTaskId", it.text("id").orEmpty()) }) }
            }
        }
    }
    fun hasDependencies(task: JsonObject) = task.objects("dependsOn").isNotEmpty() || task.objects("dependedOnBy").isNotEmpty()
    fun dependencySummary(task: JsonObject, graph: JsonObject, l10n: OrbitL10n = ENGLISH_TASK_WORDS): String? {
        if (!hasDependencies(task)) return null
        val counts = graph.obj("counts")
        return TaskDetailWords(l10n).dependencySummary(maxOf(graph.objects("nodes").size - 1, 0), graph.flag("truncated"),
            counts?.number("upstream") ?: task.objects("dependsOn").size, counts?.number("downstream") ?: task.objects("dependedOnBy").size)
    }
    fun blockedNotice(task: JsonObject, l10n: OrbitL10n = ENGLISH_TASK_WORDS): Pair<String, Boolean>? {
        val words = TaskDetailWords(l10n)
        val state = task.text("dependencyState") ?: "NONE"
        if (state != "BLOCKED" && state != "BLOCKED_FAILED") return null
        val prerequisites = task.objects("dependsOn").mapNotNull { it.obj("dependsOnTask") }
        if (state == "BLOCKED_FAILED") return words.failedPrerequisites(prerequisites.count { it.text("status") in setOf("FAILED", "CANCELLED") }) to true
        return words.completedPrerequisites(prerequisites.count { it.text("status") == "DONE" }, prerequisites.size) to false
    }
    fun nodePill(node: JsonObject, l10n: OrbitL10n = ENGLISH_TASK_WORDS): TaskPill =
        TaskListLogic.overlayPill(node.flag("running"), node.flag("queued"), l10n) ?: TaskListLogic.statusPill(node.text("status"), l10n)
    fun prefersGraph(graph: JsonObject) = graph.objects("edges").isNotEmpty()
    fun dependencyRows(graph: JsonObject, l10n: OrbitL10n = ENGLISH_TASK_WORDS): List<DependencyRow> {
        val words = TaskDetailWords(l10n)
        val nodes = graph.objects("nodes")
        val titles = nodes.associate { it.text("id") to (it.text("title") ?: it.text("id").orEmpty()) }
        val incoming = mutableMapOf<String?, MutableList<String?>>()
        val outgoing = mutableMapOf<String?, MutableList<String?>>()
        graph.objects("edges").forEach { edge ->
            incoming.getOrPut(edge.text("targetTaskId")) { mutableListOf() }.add(edge.text("sourceTaskId"))
            outgoing.getOrPut(edge.text("sourceTaskId")) { mutableListOf() }.add(edge.text("targetTaskId"))
        }
        val focus = graph.text("focusTaskId")
        val direct = incoming[focus].orEmpty().toSet()
        return nodes.map { node ->
            val id = node.text("id")
            val needs = incoming[id].orEmpty().mapNotNull { titles[it] }.joinToString(", ")
            val unblocks = outgoing[id].orEmpty().mapNotNull { titles[it] }.joinToString(", ")
            val relationships = listOfNotNull(needs.takeIf { it.isNotEmpty() }?.let(words::dependsOn),
                unblocks.takeIf { it.isNotEmpty() }?.let(words::requiredBy)).joinToString(" · ")
            DependencyRow(node, id == focus, relationships.ifEmpty { words.noAdjacentRelationships }, id != focus && id in direct)
        }
    }
    /** The component in the project graph's terms: every task a mark of its own. */
    fun graphMarks(graph: JsonObject): JsonObject {
        val ids = graph.objects("nodes").mapNotNull { it.text("id") }.toSet()
        return buildJsonObject {
            putJsonArray("marks") { graph.objects("nodes").forEach { node -> add(buildJsonObject {
                put("kind", "TASK"); put("id", node.text("id").orEmpty()); put("taskId", node.text("id").orEmpty())
                put("title", node.text("title") ?: node.text("id").orEmpty()); put("status", node.text("status") ?: "OPEN")
                put("running", node.flag("running")); put("queued", node.flag("queued"))
            }) } }
            putJsonArray("edges") { graph.objects("edges").filter { it.text("sourceTaskId") in ids && it.text("targetTaskId") in ids }.forEach { edge ->
                add(buildJsonObject { put("sourceMarkId", edge.text("sourceTaskId").orEmpty()); put("targetMarkId", edge.text("targetTaskId").orEmpty()) })
            } }
        }
    }
    fun truncationNotice(graph: JsonObject, l10n: OrbitL10n = ENGLISH_TASK_WORDS): String? {
        val words = TaskDetailWords(l10n)
        val remaining = graph.objects("collapsedGroups").filter { (it.number("hiddenCount") ?: 0) > 0 }
        if (remaining.any { !it.text("cursor").isNullOrEmpty() }) {
            val limits = graph.obj("limits")
            return words.graphSnapshotLimit(limits?.number("maxDepth"), limits?.number("maxNodes"), limits?.number("maxEdges"))
        }
        if (remaining.isNotEmpty() || graph.flag("truncatedEdges")) return words.graphLimitReached
        return null
    }

    fun folds(text: String, lines: Int = 10, characters: Int = 600) = text.length > characters || text.split("\n").size > lines
    fun humanSize(bytes: Long): String = when {
        bytes >= 1024 * 1024 -> String.format(Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0))
        bytes >= 1024 -> "${Math.round(bytes / 1024.0)} KB"
        else -> "$bytes B"
    }

    fun attributionRows(view: JsonObject, zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault(),
        l10n: OrbitL10n = ENGLISH_TASK_WORDS): List<AttributionRow> {
        val words = TaskDetailWords(l10n)
        return listOf(countsTowards(view, words), noticedIn(view, words), crossing(view, words), blockedBy(view, zone, locale, words))
    }
    private fun absent(label: String, reason: String?, words: TaskDetailWords) =
        AttributionRow(label, reason?.let { words.absentReason[it] ?: it } ?: words.notReported, absent = true)
    private fun countsTowards(view: JsonObject, words: TaskDetailWords): AttributionRow {
        val owning = view.obj("owning") ?: return absent(words.countsTowardsLabel, view.text("owningAbsentReason"), words)
        return AttributionRow(words.countsTowardsLabel, owning.text("title").orEmpty(), tags = listOfNotNull(owning.text("status")),
            link = owning.text("projectId")?.let { "project" to it })
    }
    private fun noticedIn(view: JsonObject, words: TaskDetailWords): AttributionRow {
        val discovery = view.obj("discovery") ?: return absent(words.noticedInLabel, null, words)
        if (!discovery.flag("recorded")) return absent(words.noticedInLabel, discovery.text("absentReason"), words)
        val lines = listOfNotNull(discovery.obj("project")?.text("title"), discovery.text("triggerEvent")?.let(words::trigger),
            discovery.obj("task")?.let { words.attributionTask(it.text("title").orEmpty()) }, discovery.obj("session")?.let { words.attributionSession(it.text("title")) })
        val authority = discovery.text("authority")
        val tag = if (authority == "EVIDENCE_ONLY") words.evidenceOnly else authority.orEmpty()
        val link = discovery.obj("session")?.text("sessionId")?.let { "session" to it }
            ?: discovery.obj("task")?.text("taskId")?.let { "task" to it }
            ?: discovery.obj("project")?.text("projectId")?.let { "project" to it }
        return AttributionRow(words.noticedInLabel, lines.firstOrNull() ?: tag, tags = listOf(tag), notes = lines.drop(1), link = link)
    }
    private fun crossing(view: JsonObject, words: TaskDetailWords): AttributionRow {
        val crossing = view.obj("crossing") ?: return absent(words.crossingLabel, view.text("crossingAbsentReason"), words)
        val state = crossing.text("state").orEmpty()
        val notes = buildList {
            // A request to move the task reads as a move.
            (if (crossing.text("kind") == "MOVE_TASK") words.moveTaskStateMeaning else words.crossingStateMeaning)[state]?.let(::add)
            val from = crossing.obj("from")?.text("title"); val to = crossing.obj("to")?.text("title")
            if (from != null && to != null) add("$from → $to")
            crossing.text("code")?.let { code -> add(listOfNotNull(code, crossing.text("requiredAction")).joinToString(" ")) }
        }
        return AttributionRow(words.crossingLabel, words.crossingStateLabel[state] ?: state, tags = listOf(state), notes = notes)
    }
    private fun blockedBy(view: JsonObject, zone: ZoneId, locale: Locale, words: TaskDetailWords): AttributionRow {
        val blocker = view.obj("blocker") ?: return absent(words.blockedByLabel, view.text("blockerAbsentReason"), words)
        val notes = listOf("${blocker.text("code") ?: "UNKNOWN"} · ${words.owner(blocker.text("owner").orEmpty())}") +
            listOfNotNull(TaskTime.local(blocker.text("nextCheckAt"), zone, locale, words.l10n)?.let(words::nextChecked))
        return AttributionRow(words.blockedByLabel, blocker.text("requiredAction").orEmpty(), tags = listOfNotNull(blocker.text("kind")), notes = notes)
    }

    /** Watches that name this task: live ones to list, and how many ended. */
    fun followers(taskId: String, watches: List<JsonObject>): Pair<List<JsonObject>, Int> {
        val related = watches.filter { watch -> watch.objects("targets").any { it.text("targetKind") == "TASK" && ObjectId.same(it.text("targetResourceId"), taskId) } }
        val live = related.filter { it.text("state") in LIVE_WATCH_STATES }
        return live to (related.size - live.size)
    }
    private val LIVE_WATCH_STATES = setOf("ACTIVE", "PAUSED")

    val modelHintLevels = listOf("S", "M", "L", "XL")
    data class ModelHintPick(val value: String?, val label: String, val detail: String)
    fun modelHintLabel(level: String, options: List<JsonObject>): String {
        val option = options.firstOrNull { it.text("level") == level }
        return listOfNotNull(level, option?.text("label"), option?.text("effort")).filter { it.isNotEmpty() }.joinToString(" · ")
    }
    fun modelHintPicks(options: List<JsonObject>, l10n: OrbitL10n = ENGLISH_TASK_WORDS): List<ModelHintPick> {
        val words = TaskDetailWords(l10n)
        val details = words.modelHintDetail
        return listOf(ModelHintPick(null, words.noSuggestion, words.noSuggestionDetail)) +
            modelHintLevels.map { ModelHintPick(it, modelHintLabel(it, options), details[it].orEmpty()) }
    }
    fun modelHintNote(task: JsonObject, l10n: OrbitL10n = ENGLISH_TASK_WORDS): String? {
        if (task.text("modelHint").isNullOrEmpty()) return null
        return task.text("modelHintReason")?.takeIf { it.isNotEmpty() }?.let(TaskDetailWords(l10n)::coordinatorReason)
    }
    /** A tier picked by a person is their own: the coordinator's reason is cleared with it. */
    fun modelHintRequest(level: String?) = buildJsonObject { put("modelHint", level?.let(::JsonPrimitive) ?: JsonNull); put("modelHintReason", JsonNull) }

    /** The decision behind a run, when it named a tier. A route with no tier routed nothing, and with the account's switch off
     * (the default) there is none: runs read as before routing (iOS 9fb3ae6ee). */
    fun runRoute(session: JsonObject, smartSelection: Boolean): JsonObject? =
        session.obj("route")?.takeIf { smartSelection && !it.text("level").isNullOrEmpty() }
    fun routePick(route: JsonObject, modelLabel: (String) -> String) =
        listOf(route.text("model")?.let(modelLabel) ?: route.text("provider").orEmpty(), route.text("effort").orEmpty()).filter { it.isNotEmpty() }.joinToString(" · ")
    fun runModelLine(session: JsonObject, smartSelection: Boolean, modelLabel: (String) -> String, l10n: OrbitL10n = ENGLISH_TASK_WORDS): String? {
        val applied = runRoute(session, smartSelection)?.flag("applied") == true
        val ranOn = session.text("model")?.takeIf { it.isNotEmpty() } ?: if (applied) session.obj("route")?.text("model")?.takeIf { it.isNotEmpty() } else null
        ranOn ?: return null
        val ranAt = session.text("effort")?.takeIf { it.isNotEmpty() } ?: if (applied) session.obj("route")?.text("effort")?.takeIf { it.isNotEmpty() } else null
        return "${modelLabel(ranOn)} · ${ranAt ?: TaskDetailWords(l10n).defaultEffort}"
    }
    fun routeTierTag(route: JsonObject) = "✦ ${route.text("level").orEmpty()}${if (route.flag("escalated")) " ↑" else ""}"
    fun routeWhyFooter(route: JsonObject, zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault(),
        l10n: OrbitL10n = ENGLISH_TASK_WORDS): String {
        val words = TaskDetailWords(l10n)
        val decided = TaskTime.local(route.text("decidedAt"), zone, locale, l10n) ?: route.text("decidedAt").orEmpty()
        return (listOf(words.policy(route.number("policyVersion") ?: 0), words.decided(decided)) +
            if (route.flag("escalated")) listOf(words.usageLimitNote) else emptyList()).joinToString(" · ")
    }
    /** A run's state as words: with the session facts, the state from `phase` and its marks (`Idle · Finished`, [SessionDisplay.text]);
     * from an older server, today's word. */
    fun runLabel(session: JsonObject, l10n: OrbitL10n = ENGLISH_TASK_WORDS): String {
        val facts = SessionDisplay.facts(session)
        SessionDisplay.state(facts)?.let { state ->
            return (listOf(state.localizedWord(l10n)) + SessionDisplay.marks(facts).orEmpty().map { it.localizedWord(l10n) }).joinToString(" · ")
        }
        return when (resolvedRunState(session)) {
            "QUEUED" -> l10n.t(if (SessionFacts.present(session) && SessionFacts.waitingOn(session) == "HOLD") Sessions.displayOnHold else Sessions.displayQueued)
            "FINISHED", "SUCCEEDED" -> l10n.t(Sessions.displayFinished); "RUNNING" -> l10n.t(Common.running)
            "AWAITING_INPUT" -> l10n.t(Sessions.displayAwaitingReply)
            "FAILED" -> l10n.t(Sessions.displayFailed); "INTERRUPTED" -> l10n.t(Sessions.displayInterrupted); "ENDED" -> l10n.t(Sessions.displayEnded)
            else -> "—"
        }
    }
}

/** Server words first (`TasksModel.friendly`), then this end's sentence for transport/permission states. */
fun taskError(error: Throwable, l10n: OrbitL10n = ENGLISH_TASK_WORDS): String = when {
    error is ApiError && error.status == 401 -> l10n.t(Sessions.listSessionExpired)
    error is ApiError && error.messages.isNotEmpty() -> error.messages.first()
    error is ApiError && error.status == 403 -> l10n.t(Projects.taskNoPermission)
    error is ApiError && error.status == 404 -> l10n.t(Projects.taskUnavailable)
    error is io.orbitd.android.taskprojects.FeatureWriteUncertain -> l10n.t(Projects.taskWriteUncertain)
    error is io.orbitd.android.taskprojects.FeatureWriteRefused -> l10n.t(Projects.taskWriteRefused)
    // A refusal made on this device names itself; it is not a dropped connection.
    error is IllegalStateException && !error.message.isNullOrBlank() -> deviceRefusal(error.message.orEmpty(), l10n)
    else -> l10n.t(Sessions.listRequestFailed)
}

/** The sentences this device's own refusals are thrown with, said again in [l10n]'s language; any other stays as thrown. */
private val DEVICE_REFUSALS = listOf(Projects.taskWriteBusy, Projects.taskWriteNotAccepted, Projects.taskWriteUncertain, Projects.taskWriteRefused, Projects.taskConfirmInCard, Projects.listConsoleMissing)
internal fun deviceRefusal(message: String, l10n: OrbitL10n): String =
    DEVICE_REFUSALS.firstOrNull { ENGLISH_TASK_WORDS.t(it) == message }?.let { l10n.t(it) } ?: message

/** Copy as Markdown for a task (`ShareMarkdown.task`): the owner's own read with the signed-in link. */
object TaskMarkdown {
    const val listedRuns = 10
    val acceptanceEmpty get() = ENGLISH_TASK_WORDS.t(Projects.taskAcceptanceEmpty)
    fun outcomeLabel(status: String?, terminalReason: String? = null, l10n: OrbitL10n = ENGLISH_TASK_WORDS): String = when {
        terminalReason == "SUPERSEDED" -> l10n.t(Projects.taskOutcomeSuperseded)
        terminalReason == "ABANDONED" -> l10n.t(Projects.taskOutcomeAbandoned)
        else -> when (status.orEmpty()) { "OPEN" -> l10n.t(Common.statusOpen); "IN_PROGRESS" -> l10n.t(Common.statusInProgress)
            "DONE" -> l10n.t(Common.statusDone); "FAILED" -> l10n.t(Common.statusFailed)
            "CANCELLED" -> l10n.t(Common.statusCancelled); else -> status.orEmpty() }
    }
    fun supersessionNote(task: JsonObject, l10n: OrbitL10n = ENGLISH_TASK_WORDS): String? {
        if (task.text("terminalReason") == "SUPERSEDED") {
            if (task.text("supersededByTaskIdAbsentReason") == "SUCCESSOR_DELETED") return l10n.t(Projects.taskSupersededDeleted)
            val chain = task.objects("successorChain")
            val head = chain.lastOrNull() ?: return l10n.t(Projects.taskSupersededLater)
            return if (chain.size == 1) l10n.t(Projects.taskSupersededBy, mapOf("title" to head.text("title").orEmpty()))
                else l10n.t(Projects.taskSupersededChain, mapOf("title" to head.text("title").orEmpty(), "count" to chain.size))
        }
        val replaced = task.objects("supersedes")
        if (replaced.size == 1) return l10n.t(Sessions.transcriptTasksReplaces, mapOf("title" to replaced[0].text("title").orEmpty()))
        if (replaced.size > 1) return l10n.t(Projects.taskReplacesAttempts, mapOf("count" to replaced.size))
        return null
    }
    private fun firstSeparatorAsSpace(chip: String) = chip.replaceFirst(" · ", " ")
    fun task(task: JsonObject, link: String, l10n: OrbitL10n = ENGLISH_TASK_WORDS, time: (String?) -> String): String {
        fun t(key: String, vararg args: Pair<String, Any>) = l10n.t(key, args.toMap())
        val judged = TaskJudgmentWords(l10n).completionCriterionChip[task.text("completionCriterion")]?.let(::firstSeparatorAsSpace)
        val status = listOfNotNull(outcomeLabel(task.text("status"), task.text("terminalReason"), l10n), judged).filter { it.isNotEmpty() }.joinToString(" · ")
        val out = mutableListOf("# ${task.text("title").orEmpty()}", "", t(Projects.taskMdStatus, "status" to status))
        supersessionNote(task, l10n)?.let { out.add(t(Projects.taskMdOutcome, "outcome" to it)) }
        val acceptance = task.text("acceptanceCriteria")?.trim().orEmpty()
        out += listOf(t(Projects.taskMdLink, "link" to link), "", "## ${t(Projects.taskAcceptanceTitle)}", "",
            acceptance.ifEmpty { t(Projects.taskAcceptanceEmpty) })
        val command = task.text("acceptanceCommand")
        val code = (task["acceptanceExpectedExitCode"] as? JsonPrimitive)?.longOrNull
        if (!command.isNullOrEmpty() && code != null) out += listOf("", t(Projects.taskMdCommand, "command" to command, "code" to "$code"))
        val needs = task.objects("dependsOn").mapNotNull { it.obj("dependsOnTask") }
        val unblocks = task.objects("dependedOnBy").mapNotNull { it.obj("task") }
        out += listOf("", "## ${t(Sessions.approvalDagDependencies)}", "")
        if (needs.isEmpty() && unblocks.isEmpty()) out.add(t(Projects.taskNoDependencies))
        needs.forEach { out.add("- " + t(Projects.taskMdNeeds, "title" to it.text("title").orEmpty(), "status" to outcomeLabel(it.text("status"), l10n = l10n))) }
        unblocks.forEach { out.add("- " + t(Projects.taskMdUnblocks, "title" to it.text("title").orEmpty(), "status" to outcomeLabel(it.text("status"), l10n = l10n))) }
        val runs = task.objects("sessions").filter { it["deletedAt"] == null || it["deletedAt"] is JsonNull }
        out += listOf("", "## ${t(Projects.taskRuns)}", "")
        if (runs.isEmpty()) out.add(t(Projects.taskNoRuns)) else out += listOf(t(Projects.taskMdRuns, "count" to runs.size), "")
        runs.take(listedRuns).forEach { run ->
            val workspace = run.obj("agent")?.text("name")?.takeIf { it.isNotEmpty() }?.let { " · $it" }.orEmpty()
            out.add("- ${TaskDetailLogic.runLabel(run, l10n)} · ${time(run.text("createdAt"))}$workspace")
        }
        if (runs.size > listedRuns) out.add("- " + t(Projects.taskMdEarlier, "count" to "${runs.size - listedRuns}"))
        return out.joinToString("\n") + "\n"
    }
}

/** The workspace ids a comment @-mentions by name (`mentionedAgentIDs`): `@Name` at a word start. */
fun mentionedWorkspaceIds(body: String, workspaces: List<JsonObject>): List<String> = workspaces.mapNotNull { workspace ->
    val name = workspace.text("name")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
    val pattern = Regex("(?:^|\\s)@" + Regex.escape(name) + "(?![\\w])", RegexOption.IGNORE_CASE)
    workspace.text("id")?.takeIf { pattern.containsMatchIn(body) }
}

/**
 * One write of a task's run pins (docs/provider-engine-contract.md §1.2, §3.5): [engine] and [provider] are each left as they are
 * (null), taken back (`Pin(null)`) or set, three-state on the wire; the model pin goes with every move, since a model id means
 * something only inside one engine and provider's space.
 */
data class TaskPin(val engine: Pin? = null, val provider: Pin? = null) {
    data class Pin(val value: String?)
    fun request(): JsonObject = buildJsonObject {
        engine?.let { put("engine", it.value?.let(::JsonPrimitive) ?: JsonNull) }
        provider?.let { put("provider", it.value?.let(::JsonPrimitive) ?: JsonNull) }
        put("model", JsonNull)
    }
}

/** What a press on a task's Engine or Provider row writes (board 6; web TaskDetailPanel's pinEngine / pinProvider), or null when it
 * changes nothing. */
object TaskPins {
    /** Pin [engine], or take every pin back (null): the task then runs on what its assignee last ran. A pinned credential the new
     * engine does not run ([providerRuns] are the engines the pinned one runs on) gives way to that engine's default. */
    fun engine(engine: String?, pinnedEngine: String?, pinnedProvider: String?, providerRuns: List<String>): TaskPin? = when {
        engine == pinnedEngine -> null
        engine == null -> TaskPin(TaskPin.Pin(null), TaskPin.Pin(null))
        pinnedProvider != null && engine !in providerRuns -> TaskPin(TaskPin.Pin(engine), TaskPin.Pin(null))
        else -> TaskPin(TaskPin.Pin(engine))
    }

    /** Pin [slug] with the engine it runs on here, [engine] — a task names the pair — or take the credential pin back (null), which
     * leaves the engine's default: its own sign-in on the runner, OpenCode's own configuration, the first DeepSeek key. */
    fun provider(slug: String?, pinnedProvider: String?, engine: String): TaskPin? = when {
        slug == pinnedProvider -> null
        slug == null -> TaskPin(provider = TaskPin.Pin(null))
        else -> TaskPin(TaskPin.Pin(engine), TaskPin.Pin(slug))
    }
}

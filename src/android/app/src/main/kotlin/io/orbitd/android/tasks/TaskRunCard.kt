package io.orbitd.android.tasks

import io.orbitd.android.core.cards.*
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.navigation.ObjectId
import kotlinx.serialization.json.*
import java.time.Instant

// The task card opened from a task's own run conversation (docs/task-run-sidebar-design.md, the web column signed off
// 2026-11-27), as OrbitKit's TaskRunCard.swift writes its rules: the web column's blocks in its order — head with the reasoned
// status pill, the state block, Branch, Done means as a checklist, Runs, then Runs with and Activity on a line each. The pill's
// cause is the shared table's (src/shared/src/taskStatusReason.ts); TaskRunCardTest holds the words to both sources.

/** Why a task's run ended the way it did, as the status pill says it: `Failed · check exited 1`. */
sealed interface TaskStatusReason {
    /** The shared table's key (`TASK_STATUS_REASON_COPY`). */
    val key: String
    val text: String get() = text(ENGLISH_TASK_WORDS)
    fun text(l10n: OrbitL10n): String = l10n.t(key)
    data class CheckExited(val exitCode: Int) : TaskStatusReason {
        override val key get() = Projects.taskReasonCheckExited
        override fun text(l10n: OrbitL10n) = l10n.t(key, mapOf("code" to "$exitCode"))
    }
    data object RunStopped : TaskStatusReason { override val key = Projects.taskReasonRunStopped }
    data object RunInterrupted : TaskStatusReason { override val key = Projects.taskReasonRunInterrupted }
    data object OverBudget : TaskStatusReason { override val key = Projects.taskReasonOverBudget }
    data object RunnerLost : TaskStatusReason { override val key = Projects.taskReasonRunnerLost }
    data object RunFailed : TaskStatusReason { override val key = Projects.taskReasonRunFailed }

    companion object {
        /** What the runner reports for a command that returned no code of its own. */
        private const val NO_COMPARABLE_EXIT_CODE = -1
        private val acceptanceSentence = Regex("""^acceptance command exited (-?\d+); expected (-?\d+)$""")
        private val runnerLost = Regex("""\brunner (offline|lost)\b""", RegexOption.IGNORE_CASE)
        private val overBudget = Regex("""\b(over|exceeded (its|the)) budget\b|\bbudget exceeded\b""", RegexOption.IGNORE_CASE)

        /** Why this run failed, or null when nothing it carries names a cause (`taskFailureReason`): the acceptance rounds Orbit
         * ran, the session's error sentence, then how its last turn ended or why it was ended. */
        fun failure(run: JsonObject?): TaskStatusReason? {
            run ?: return null
            run.objects("acceptanceRounds").firstOrNull()?.let { newest ->
                val exit = newest.int("exitCode")
                if (exit != newest.int("expectedExitCode")) return CheckExited(exit ?: NO_COMPARABLE_EXIT_CODE)
            }
            val error = run.text("error")?.trim().orEmpty()
            acceptanceSentence.find(error)?.let { return CheckExited(it.groupValues[1].toInt()) }
            if (runnerLost.containsMatchIn(error)) return RunnerLost
            if (overBudget.containsMatchIn(error)) return OverBudget
            val endReason = run.text("endReason").orEmpty().lowercase()
            val outcome = run.text("lastTurnOutcome")
            if (outcome == "CANCELLED" || endReason == "cancelled" || endReason == "task_cancelled") return RunStopped
            if (outcome == "INTERRUPTED") return RunInterrupted
            if (error.isNotEmpty() || outcome == "FAILED") return RunFailed
            return null
        }
    }
}

/** The card's words, the web column's, in [l10n]'s language; [TaskRunCardCopy] is the English set. */
open class TaskRunCardWords(val l10n: OrbitL10n = ENGLISH_TASK_WORDS) {
    private fun t(key: String, vararg args: Pair<String, Any>) = l10n.t(key, args.toMap())
    val KICKER get() = t(Sessions.ownerRequestTask)
    val FAILED get() = t(Common.statusFailed)
    /** `Failed · check exited 1`. */
    fun failed(reason: String) = t(Projects.taskPillFailed, "reason" to reason)
    val NEEDS_YOU get() = t(Common.needsYou)
    fun needsYouEvidence(revision: String) = t(Projects.taskPillNeedsYouEvidence, "revision" to revision)
    val REVIEW_THE_EVIDENCE get() = t(Projects.taskReviewEvidence)
    val ACCEPT get() = t(Sessions.approvalAccept)
    val SEND_BACK get() = t(Projects.evidenceDecisionSendBack)
    val DELIVERED get() = t(Projects.taskDelivered)
    fun evidenceAccepted(revision: String, time: String) = t(Projects.taskEvidenceAcceptedAt, "revision" to revision, "time" to time)
    fun checkExited(code: Int, time: String) = t(Projects.taskCheckExitedAt, "code" to "$code", "time" to time)
    val DONE get() = t(Common.statusDone)
    val WHY_IT_FAILED get() = t(Projects.taskWhyFailed)
    fun round(exit: Int?, expected: Int, time: String) =
        t(Projects.taskRound, "code" to (exit?.toString() ?: t(Projects.taskRoundNone)), "expected" to "$expected", "time" to time)
    val OUTPUT get() = t(Sessions.transcriptOutput)
    val PRINTED_NOTHING get() = t(Projects.taskRoundNoOutput)
    fun latestNote(author: String, day: String) = t(Projects.taskLatestNote, "author" to author, "date" to day)
    val READ get() = t(Projects.taskReadNote)
    val SHOW_LESS get() = t(Common.showLess)
    val RERUN_THE_CHECK get() = t(Projects.taskRerunCheck)
    val RETRY_THE_TASK get() = t(Projects.taskRetry)
    val CLOSE_AS_NOT_NEEDED get() = t(Projects.taskCloseNotNeeded)
    val BRANCH get() = t(Sessions.approvalMergeBranch)
    fun versus(main: String) = t(Projects.taskVsMain, "branch" to main)
    fun inMain(main: String) = t(Projects.taskInMain, "branch" to main)
    fun ahead(count: Int) = t(Projects.taskAhead, "count" to "$count")
    val LEFT get() = t(Projects.taskCommitsLeft)
    fun more(count: Int) = t(Projects.taskMoreCommits, "count" to "$count")
    val LANDING get() = t(Sessions.projectJobLanding)
    fun mergedInto(target: String) = t(Projects.taskMergedInto, "branch" to target)
    val NOT_LANDED get() = t(Projects.taskNotLanded)
    val AFTER_YOU_ACCEPT get() = t(Projects.taskLandsAfterAccept)
    val AFTER_ITS_DONE get() = t(Projects.taskLandsAfterDone)
    val DONE_MEANS get() = t(Projects.taskDoneMeans)
    val CRITERIA_TEXT_BRIEF get() = t(Projects.taskCriteriaAndBrief)
    val SHOW get() = t(Sessions.optimizerShow)
    val HIDE get() = t(Sessions.optimizerHide)
    val RUNS get() = t(Projects.taskRuns)
    fun run(number: Int) = t(Projects.taskRunNumber, "number" to "$number")
    /** ` · this conversation`, after the run it was opened over. */
    val HERE_SUFFIX get() = t(Projects.taskHereSuffix)
    val EDIT get() = t(Common.edit)
    fun activity(count: Int) = t(Projects.taskActivityCount, "count" to "$count")
    fun activityFiledFrom(count: Int, title: String) = t(Projects.taskActivityFiledFrom, "count" to "$count", "session" to title)
    val UNTITLED_SESSION get() = t(Sessions.listUntitled)
    val OPEN_FULL_PAGE get() = t(Projects.taskOpenFullPage)
}

object TaskRunCardCopy : TaskRunCardWords()

/** Which state block the card draws first (`compactTaskState`). */
enum class TaskRunCardState { FAILED, RUNNING, NEEDS_YOU, DONE }

/** The card's blocks, top to bottom, as the web column draws them. */
enum class TaskRunCardBlock { HEAD, STATE, BRANCH, DONE_MEANS, RUNS, RUNS_WITH, ACTIVITY }

/** One row of Done means: ✓ passed, ✕ failed, ○ not settled yet. */
data class TaskDoneMeansRow(val key: String, val text: String, val code: Boolean, val mark: Mark) {
    enum class Mark(val glyph: String) { PASSED("✓"), FAILED("✕"), PENDING("○") }
}

private fun JsonObject.int(key: String) = (this[key] as? JsonPrimitive)?.intOrNull

object TaskRunCardLogic {
    /** The state block: a settled task first, then one waiting on the owner, then one with a run going. */
    fun state(status: String?, needsYou: Boolean, running: Boolean): TaskRunCardState? = when {
        status == "DONE" -> TaskRunCardState.DONE
        status == "FAILED" -> TaskRunCardState.FAILED
        needsYou -> TaskRunCardState.NEEDS_YOU
        running -> TaskRunCardState.RUNNING
        else -> null
    }

    /** The blocks the card draws, in the web column's order; a block with nothing to say is left out. */
    fun blocks(state: TaskRunCardState?, hasBranch: Boolean, hasRuns: Boolean): List<TaskRunCardBlock> = buildList {
        add(TaskRunCardBlock.HEAD)
        if (state != null) add(TaskRunCardBlock.STATE)
        if (hasBranch) add(TaskRunCardBlock.BRANCH)
        add(TaskRunCardBlock.DONE_MEANS)
        if (hasRuns) add(TaskRunCardBlock.RUNS)
        add(TaskRunCardBlock.RUNS_WITH)
        add(TaskRunCardBlock.ACTIVITY)
    }

    /** The run whose conversation the task page was opened over (`from`, the frame under it), when it is one of the task's
     * runs. Null anywhere else — the Tasks list, a project, another conversation — where the full page is drawn. */
    fun hereRun(task: JsonObject, from: String?): JsonObject? =
        from?.let { id -> task.objects("sessions").firstOrNull { ObjectId.same(it.text("id"), id) } }

    /** The status pill, carrying its reason: `Failed · check exited 1`, `Needs you · evidence r1`, or the page's own pill.
     * Needs you draws amber, a queued pill's colour; where another member answers, [waitsOn] names them in grey. */
    fun pill(task: JsonObject, state: TaskRunCardState?, run: JsonObject?, evidenceRevision: String?, now: Instant = Instant.now(),
        waitsOn: String? = null, l10n: OrbitL10n = ENGLISH_TASK_WORDS): TaskPill {
        val words = TaskRunCardWords(l10n)
        return when (state) {
            TaskRunCardState.FAILED -> TaskPill(PillKind.FAILED,
                TaskStatusReason.failure(run)?.text(l10n)?.let(words::failed) ?: words.FAILED)
            TaskRunCardState.NEEDS_YOU -> if (waitsOn != null) TaskPill(PillKind.OPEN, waitsOn) else TaskPill(PillKind.QUEUED, evidenceRevision?.let(words::needsYouEvidence) ?: words.NEEDS_YOU)
            else -> TaskDetailLogic.headPill(task, now, l10n)
        }
    }

    /** The line beside the pill: the run's date. A running task's pill already carries its elapsed time. */
    fun meta(state: TaskRunCardState?, run: JsonObject?, day: (String?) -> String?): String? =
        if (state == TaskRunCardState.RUNNING) null else run?.let { day(it.text("createdAt")) }

    /** The round that judges the command row: this run's newest, else the newest any run ran. */
    fun newestRound(task: JsonObject, run: JsonObject?): JsonObject? =
        run?.objects("acceptanceRounds")?.firstOrNull()
            ?: task.objects("sessions").flatMap { it.objects("acceptanceRounds") }.maxByOrNull { it.text("finishedAt").orEmpty() }

    fun roundPassed(round: JsonObject): Boolean = round.int("exitCode") == round.int("expectedExitCode")
    fun roundExit(round: JsonObject): Int? = round.int("exitCode")
    fun roundExpected(round: JsonObject): Int = round.int("expectedExitCode") ?: 0

    private val bullet = Regex("""^([-*•]|\d+[.)])\s+""")

    /** Done means as a checklist (`doneMeansChecklist`): the acceptance command, judged by the newest round Orbit ran, then each
     * criterion of the text, ticked once the task is accepted. A line is never crossed out on its own. */
    fun doneMeans(criteria: String?, command: String?, round: JsonObject?, status: String?, evidenceDecision: String?): List<TaskDoneMeansRow> {
        val rows = mutableListOf<TaskDoneMeansRow>()
        if (!command.isNullOrEmpty()) {
            val mark = when {
                round == null -> TaskDoneMeansRow.Mark.PENDING
                roundPassed(round) -> TaskDoneMeansRow.Mark.PASSED
                else -> TaskDoneMeansRow.Mark.FAILED
            }
            rows += TaskDoneMeansRow("command", command, true, mark)
        }
        val settled = status == "DONE" || evidenceDecision == "CONFIRM"
        val text = criteria?.trim().orEmpty()
        val items = text.split("\n").map { it.trim() }.filter { bullet.containsMatchIn(it) }
        val lines = when {
            items.isNotEmpty() -> items.map { it.replace(bullet, "") }
            text.isNotEmpty() -> listOf(text.replace(Regex("""\s+"""), " "))
            else -> emptyList()
        }
        lines.forEachIndexed { i, line ->
            rows += TaskDoneMeansRow("criterion-$i", line, false, if (settled) TaskDoneMeansRow.Mark.PASSED else TaskDoneMeansRow.Mark.PENDING)
        }
        return rows
    }

    /** The Branch block's Landing line: the landing's own badge, a merge the conversation made, or what landing waits on. */
    fun landingLine(landing: String?, mergeStatus: String?, mergeTarget: String?, main: String, state: TaskRunCardState?,
        l10n: OrbitL10n = ENGLISH_TASK_WORDS): String {
        val words = TaskRunCardWords(l10n)
        return when {
            landing != null -> landing
            mergeStatus == "merged" -> words.mergedInto(mergeTarget ?: main)
            state == TaskRunCardState.DONE || state == TaskRunCardState.FAILED -> words.NOT_LANDED
            state == TaskRunCardState.NEEDS_YOU -> words.AFTER_YOU_ACCEPT
            else -> words.AFTER_ITS_DONE
        }
    }

    /** The first line of a comment, for the Why it failed note. */
    fun firstLine(body: String): String = body.split("\n").map { it.trim() }.firstOrNull { it.isNotEmpty() }.orEmpty()

    /** The Activity line: how many entries, and the conversation the task was filed from. */
    fun activityLine(count: Int, filedFrom: JsonObject?, l10n: OrbitL10n = ENGLISH_TASK_WORDS): String {
        val words = TaskRunCardWords(l10n)
        return filedFrom?.let { words.activityFiledFrom(count, it.text("title")?.takeIf(String::isNotEmpty) ?: words.UNTITLED_SESSION) }
            ?: words.activity(count)
    }
}

package io.orbitd.android.tasks

import io.orbitd.android.core.cards.*
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.teams.TeamAccounts
import kotlinx.serialization.json.*
import java.time.Duration
import java.time.Instant

// The task page led by the agent's work (docs/mocks/task-detail-agent-first, boards 04–05), as OrbitKit's
// TaskDetailAgentFirst.swift writes its rules: one status line, Now, Delivered, Done means with the brief folded,
// In the plan, Runs with as one line, and one Activity timeline. Pure functions over the server's JSON, each unit tested.

/** One entry of the Activity timeline, oldest first. */
sealed interface TaskActivityItem {
    val at: String?
    val key: String
    data class Filed(override val at: String?) : TaskActivityItem { override val key get() = "filed" }
    data class Run(val session: JsonObject) : TaskActivityItem {
        override val at get() = session.text("createdAt"); override val key get() = "run-${session.text("id")}"
    }
    data class EvidenceSubmitted(val revision: String, override val at: String?) : TaskActivityItem { override val key get() = "evidence-$revision" }
    data class EvidenceDecided(val revision: String, val accepted: Boolean, val byOwner: Boolean, override val at: String?,
        /** The person who decided, with [byOwner]. */
        val decidedById: String? = null) : TaskActivityItem {
        override val key get() = "decision-$revision"
    }
    data class Comment(val comment: JsonObject) : TaskActivityItem {
        override val at get() = comment.text("createdAt"); override val key get() = "comment-${comment.text("id")}"
    }
}

/** An evidence version's number in the task's own order, as the server writes it ("1", "2", …). */
fun evidenceRevision(row: JsonObject): String = (row["revision"] as? JsonPrimitive)?.content ?: "?"

private fun JsonObject.int(key: String) = (this[key] as? JsonPrimitive)?.intOrNull

// MARK: the status line

/** How long something has been going: `<1m`, `7m`, `1h 12m`, `2h`. */
fun TaskDetailLogic.elapsedLabel(iso: String?, now: Instant = Instant.now(), l10n: OrbitL10n = ENGLISH_TASK_WORDS): String? {
    val start = TaskTime.parse(iso) ?: return null
    val seconds = Duration.between(start, now).seconds
    if (seconds < 0) return null
    val minutes = seconds / 60
    if (minutes < 1) return l10n.t(Projects.taskElapsedUnderMinute, mapOf("sign" to "<"))
    if (minutes < 60) return SpanWords.span("${minutes}m", l10n)
    val hours = minutes / 60
    return SpanWords.span(if (minutes % 60 == 0L) "${hours}h" else "${hours}h ${minutes % 60}m", l10n)
}

/** The run going now: running first, else queued. Null when nothing is moving. */
fun TaskDetailLogic.liveRun(task: JsonObject): JsonObject? {
    val sessions = task.objects("sessions")
    return sessions.firstOrNull { taskRunState(it) == "RUNNING" } ?: sessions.firstOrNull { taskRunState(it) == "QUEUED" }
}

/** The status pill, with how long the run has been going while one is. */
fun TaskDetailLogic.headPill(task: JsonObject, now: Instant = Instant.now(), l10n: OrbitL10n = ENGLISH_TASK_WORDS): TaskPill {
    val pill = TaskListLogic.pill(task, l10n)
    if (pill.kind != PillKind.RUNNING) return pill
    val started = task.objects("sessions").firstOrNull { taskRunState(it) == "RUNNING" }?.text("createdAt")
    val elapsed = elapsedLabel(started, now, l10n) ?: return pill
    return TaskPill(PillKind.RUNNING, "${pill.label} · $elapsed")
}

// MARK: Now

/** The reported position (`task.progress`), or null for a task that never reported (revision 0) or reported nothing usable. */
fun TaskDetailLogic.progress(task: JsonObject): JsonObject? {
    val progress = task.obj("progress") ?: return null
    if ((progress.int("revision") ?: 0) <= 0) return null
    if (progress.int("current") == null && progress.text("phase") == null && progress.text("message") == null) return null
    return progress
}

/** `Step 3 of 5`, `Step 3`, or null without a count. */
fun TaskDetailLogic.progressStep(progress: JsonObject, l10n: OrbitL10n = ENGLISH_TASK_WORDS): String? {
    val current = progress.int("current") ?: return null
    return progress.int("total")?.let { l10n.t(Projects.taskStepOf, mapOf("current" to "$current", "total" to "$it")) }
        ?: l10n.t(Projects.taskStep, mapOf("current" to "$current"))
}

/** How far along, 0…1, where a total bounds the count. */
fun TaskDetailLogic.progressFraction(progress: JsonObject): Float? {
    val current = progress.int("current") ?: return null
    val total = progress.int("total")?.takeIf { it > 0 } ?: return null
    return minOf(current, total).toFloat() / total
}

// MARK: Delivered

/** The evidence card's chip: its decision, or that none has been made yet. `accepted` null is undecided. */
fun TaskDetailLogic.evidenceOutcome(row: JsonObject, l10n: OrbitL10n = ENGLISH_TASK_WORDS): Pair<String, Boolean?> {
    val words = TaskDetailWords(l10n)
    return when (row.obj("decision")?.text("decision")) {
        "CONFIRM" -> words.evidenceAccepted to true
        "SEND_BACK" -> words.evidenceSentBack to false
        else -> words.evidenceAwaiting to null
    }
}

/** The line beside the chip: which version, and who decided it when, or when it was submitted. */
fun TaskDetailLogic.evidenceMeta(row: JsonObject, `when`: (String?) -> String, l10n: OrbitL10n = ENGLISH_TASK_WORDS,
    reader: TeamAccounts.Reader? = null): String {
    val revision = evidenceRevision(row)
    val decision = row.obj("decision")
        ?: return l10n.t(Projects.taskEvidenceMetaSubmitted, mapOf("revision" to revision, "time" to `when`(row.text("submittedAt"))))
    val you = decision.text("decidedByType") == "USER"
    val name = if (you) reader?.decidedBy(decision.text("decidedById"), l10n) else null
    if (name != null) return l10n.t(if (decision.text("decision") == "CONFIRM") Projects.taskEvidenceMetaAcceptedMember else Projects.taskEvidenceMetaSentBackMember,
        mapOf("revision" to revision, "name" to name, "time" to `when`(decision.text("decidedAt"))))
    val key = if (decision.text("decision") == "CONFIRM") { if (you) Projects.taskEvidenceMetaAcceptedYou else Projects.taskEvidenceMetaAcceptedAgent }
        else { if (you) Projects.taskEvidenceMetaSentBackYou else Projects.taskEvidenceMetaSentBackAgent }
    return l10n.t(key, mapOf("revision" to revision, "time" to `when`(decision.text("decidedAt"))))
}

/** Who decided it and when, after `evidenceOutcome`'s word; or when it was submitted. */
fun TaskDetailLogic.evidenceDecidedLine(row: JsonObject, `when`: (String?) -> String, l10n: OrbitL10n = ENGLISH_TASK_WORDS,
    reader: TeamAccounts.Reader? = null): String {
    val decision = row.obj("decision") ?: return l10n.t(Projects.taskEvidenceSubmittedAt, mapOf("time" to `when`(row.text("submittedAt"))))
    val name = if (decision.text("decidedByType") == "USER") reader?.decidedBy(decision.text("decidedById"), l10n) else null
    if (name != null) return l10n.t(Projects.taskEvidenceByMember, mapOf("name" to name, "time" to `when`(decision.text("decidedAt"))))
    return l10n.t(if (decision.text("decidedByType") == "USER") Projects.taskEvidenceByYou else Projects.taskEvidenceByAgent,
        mapOf("time" to `when`(decision.text("decidedAt"))))
}

/** What the card says the work came to: the claim's first paragraph, which agents are asked to write for the owner. */
fun TaskDetailLogic.evidenceSummary(row: JsonObject): String =
    row.obj("evidence")?.text("claim")?.trim().orEmpty().lines().takeWhile { it.isNotBlank() }.joinToString("\n").trim()

fun evidenceGaps(row: JsonObject): List<String> =
    (row.obj("evidence")?.get("gaps") as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull }

/** How many gaps the card draws, each on two lines, before they are all asked for. */
const val EVIDENCE_GAPS_SHOWN = 3

/** Whether the card holds back some of what is not proven. Decided from the text, as `folds` is. */
fun TaskDetailLogic.evidenceGapsFold(gaps: List<String>): Boolean = gaps.size > EVIDENCE_GAPS_SHOWN || gaps.any { it.length > 90 }

/** `19 cited runs · 3 attachments · cffa5f8fd`: what Details holds, counted. A run is only cited here: whether each one
 * passed is the submitter's word, so no number of passes is claimed. */
fun TaskDetailLogic.evidenceCounts(row: JsonObject, l10n: OrbitL10n = ENGLISH_TASK_WORDS): String {
    val checks = row.obj("evidence")?.objects("checks").orEmpty()
    fun counted(kind: String, key: String) = checks.count { it.text("kind") == kind }.takeIf { it > 0 }?.let { l10n.t(key, mapOf("count" to it)) }
    val commits = checks.filter { it.text("kind") == "COMMIT" }
    return listOfNotNull(counted("TOOL_CALL", Projects.taskEvidenceRuns), counted("FILE", Projects.taskEvidenceAttachments),
        counted("ARTIFACT", Projects.taskEvidenceArtifacts),
        if (commits.size == 1) commits[0].text("ref").orEmpty().take(9) else counted("COMMIT", Projects.taskEvidenceCommits)).joinToString(" · ")
}

/** The checks [kept] takes, each with its place in the envelope, where its citation is. */
fun TaskDetailLogic.evidenceChecks(row: JsonObject, kept: (JsonObject) -> Boolean): List<IndexedValue<JsonObject>> =
    row.obj("evidence")?.objects("checks").orEmpty().withIndex().filter { kept(it.value) }

fun evidenceCheckFailed(check: JsonObject): Boolean = (check["succeeded"] as? JsonPrimitive)?.booleanOrNull == false

/** The check at [index] of a version, in words: the command a tool call ran, else the server's label for the row it
 * cites (`citations`, index for index with the checks), else the kind and its reference. */
fun TaskDetailLogic.evidenceCheckText(row: JsonObject, index: Int, l10n: OrbitL10n = ENGLISH_TASK_WORDS): String {
    val check = row.obj("evidence")?.objects("checks").orEmpty().getOrNull(index) ?: return ""
    if (check.text("kind") == "TOOL_CALL") check.text("command")?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
    row.objects("citations").getOrNull(index)?.text("label")?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
    val ref = check.text("ref").orEmpty()
    return when (val kind = check.text("kind").orEmpty()) {
        "TOOL_CALL" -> l10n.t(Projects.taskEvidenceToolCall, mapOf("ref" to ref))
        "COMMIT" -> l10n.t(Projects.taskEvidenceCommit, mapOf("ref" to ref.take(9)))
        "ARTIFACT" -> l10n.t(Projects.taskEvidenceArtifact, mapOf("ref" to ref))
        "FILE" -> l10n.t(Projects.taskEvidenceFile, mapOf("ref" to ref))
        else -> "$kind $ref"
    }
}

// MARK: In the plan

/** The plan in one sentence: whether anything still blocks the task (only when the blocked notice is not already saying so),
 * and which open task waits on it. */
fun TaskDetailLogic.planSentence(task: JsonObject, l10n: OrbitL10n = ENGLISH_TASK_WORDS): String {
    val prerequisites = task.objects("dependsOn")
    val parts = mutableListOf<String>()
    if (!TaskListLogic.isBlocked(task)) parts += when (prerequisites.size) {
        0 -> l10n.t(Projects.taskPlanNothingBlocks)
        1 -> l10n.t(Projects.taskPlanPrerequisiteDone)
        else -> l10n.t(Projects.taskPlanPrerequisitesDone, mapOf("count" to prerequisites.size))
    }
    val waiting = task.objects("dependedOnBy").mapNotNull { it.obj("task") }.filter { it.text("status") != "DONE" && it.text("status") != "CANCELLED" }
    waiting.firstOrNull()?.let { first ->
        val title = first.text("title") ?: l10n.t(Projects.taskUntitled)
        parts += if (waiting.size == 1) l10n.t(Projects.taskPlanWaits, mapOf("title" to title))
            else l10n.t(Projects.taskPlanWaitMore, mapOf("title" to title, "count" to "${waiting.size - 1}"))
    }
    return parts.joinToString(" ")
}

// MARK: Attribution and Followed by, only when they say something

/** A crossing, a blocker, or work counting towards a project other than the one the header names. */
fun TaskDetailLogic.attributionNeedsCard(view: JsonObject, projectId: String?): Boolean {
    if (view.obj("crossing") != null || view.obj("blocker") != null) return true
    val owning = view.obj("owning") ?: return false
    return owning.text("projectId") != projectId
}

// MARK: Activity

/** Filing, runs, evidence and its decisions, and comments, oldest first. A run in the Trash is not one anybody should be sent to. */
fun TaskDetailLogic.activity(task: JsonObject, evidence: List<JsonObject>): List<TaskActivityItem> {
    val items = mutableListOf<TaskActivityItem>()
    task.text("createdAt")?.let { items += TaskActivityItem.Filed(it) }
    task.objects("sessions").filter { it.text("deletedAt") == null }.forEach { items += TaskActivityItem.Run(it) }
    evidence.forEach { row ->
        val revision = evidenceRevision(row)
        items += TaskActivityItem.EvidenceSubmitted(revision, row.text("submittedAt"))
        row.obj("decision")?.let { decision ->
            items += TaskActivityItem.EvidenceDecided(revision, decision.text("decision") == "CONFIRM", decision.text("decidedByType") == "USER",
                decision.text("decidedAt"), decision.text("decidedById"))
        }
    }
    task.objects("comments").forEach { items += TaskActivityItem.Comment(it) }
    // Stable: entries at the same instant keep the order above.
    return items.sortedBy { TaskTime.parse(it.at) ?: Instant.MIN }
}

/** An evidence entry's words on the timeline. */
fun TaskDetailLogic.activityText(item: TaskActivityItem, l10n: OrbitL10n = ENGLISH_TASK_WORDS, reader: TeamAccounts.Reader? = null): String? = when (item) {
    is TaskActivityItem.EvidenceSubmitted -> l10n.t(Projects.taskActivitySubmitted, mapOf("revision" to item.revision))
    is TaskActivityItem.EvidenceDecided -> (if (item.byOwner) reader?.decidedBy(item.decidedById, l10n) else null)?.let {
        l10n.t(if (item.accepted) Projects.taskActivityAcceptedMember else Projects.taskActivitySentBackMember, mapOf("revision" to item.revision, "name" to it))
    } ?: l10n.t(when {
        item.accepted && item.byOwner -> Projects.taskActivityAcceptedYou
        item.accepted -> Projects.taskActivityAcceptedAgent
        item.byOwner -> Projects.taskActivitySentBackYou
        else -> Projects.taskActivitySentBackAgent
    }, mapOf("revision" to item.revision))
    else -> null
}

// MARK: the composer

/** Whom the comment box writes to by default: the run, when one is going and has a workspace to mention — the mention delivery
 * puts it into that workspace's live run on this task. */
fun TaskDetailLogic.runRecipient(task: JsonObject): String? = if (liveRun(task) == null) null else task.obj("assignee")?.text("id")

/** The mentions a comment carries, with the run's workspace added when it goes to the run. */
fun TaskDetailLogic.mentions(mentioned: List<String>, toRun: String?): List<String> =
    if (toRun == null || toRun in mentioned) mentioned else mentioned + toRun

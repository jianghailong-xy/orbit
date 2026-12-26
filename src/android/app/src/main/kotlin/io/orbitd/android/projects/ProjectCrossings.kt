package io.orbitd.android.projects

import io.orbitd.android.core.cards.*
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.tasks.TaskDetailWords
import kotlinx.serialization.json.*

/** Cross-project crossings on the project page — OrbitKit `ProjectCrossings` (iOS 4dddff557), the web's `ProjectCrossingsCard.tsx`:
 * work an agent wants to take over a project's line (a task filed under another project, a dependency on another project's task, or
 * a task moved into another project), every one waiting on the account owner, in either direction. Answering takes two presses: the
 * first only asks; the second names the subject and both ends, says what follows, and sends the crossing key back, so a list that
 * changed between the read and the press cannot turn one considered answer into an answer about somebody else's work. A yes to a
 * move IS the move, so a move says so in its own words, never in a filing's. */
open class ProjectCrossingsWords(val l10n: OrbitL10n) {
    private fun t(key: String, vararg params: Pair<String, Any>) = l10n.t(key, mapOf(*params))
    val moveKind get() = ProjectCrossings.MOVE_KIND

    val title get() = t(Projects.crossingsTitle)
    val unreadable get() = t(Projects.crossingsNotLoaded)
    /** A project end the server sent no title for. */
    val unnamedProject get() = t(Projects.crossingUnnamedProject)
    /** The "to" end of a move that takes the task out of its project, filed under none. */
    val noProject get() = t(Projects.crossingNoProject)
    val arrow get() = " → "
    val approveAsk get() = t(Projects.crossingApproveEllipsis)
    val refuseAsk get() = t(Projects.crossingRefuseEllipsis)
    val cancel get() = t(Common.cancel)
    /** The head over the second press's crossing key. */
    val crossingKeyLabel get() = t(Projects.taskAttrCrossing)
    /** The head of a refused answer, over the server's code and reason. */
    val notRecorded get() = t(Projects.crossingNotRecorded)
    fun waiting(count: Int) = t(Projects.crossingWaiting, "count" to "$count")
    fun reasonGiven(reason: String) = t(Projects.crossingReasonGiven, "reason" to reason)
    /** The part of the crossing key the second press shows. */
    fun shortKey(key: String) = key.take(12)

    // A move.
    val moveSubjectLabel get() = t(Projects.crossingSubject)
    val moveRequestedCriterionLabel get() = t(Projects.crossingRequestedCriterion)
    val moveWithdrawnCriterionLabel get() = t(Projects.crossingWithdrawnCriterion)
    val moveWithdrawnCriterionNote get() = t(Projects.crossingWithdrawnNote)
    val moveCriterionGone get() = t(Projects.crossingCriterionGone)
    val moveApproveConsequence get() = t(Projects.crossingMoveApprove)
    /** The same, for a move that files the task under no project. */
    val moveOutApproveConsequence get() = t(Projects.crossingOutApprove)
    val moveDenyConsequence get() = t(Projects.crossingMoveDeny)
    // A filing, and a dependency.
    val fileApproveConsequence get() = t(Projects.crossingFileApprove)
    val fileDenyConsequence get() = t(Projects.crossingFileDeny)

    /** What a row cannot be answered without: which row, its source, what it is, where it stands and the key an answer echoes. A
     * list with a row short of one fails as a read — an older server's row with less on it is still a row. The target may be none: a
     * move that takes the task out of its project. */
    fun rows(read: JsonElement): List<JsonObject>? {
        val rows = (read as? JsonArray)?.map { it as? JsonObject ?: return null } ?: return null
        return rows.takeIf { all -> all.all { row -> listOf("id", "fromProjectId", "kind", "crossingKey", "state").all { row.text(it) != null } } }
    }
    /** A row with no target project: a move that files the task under none. */
    fun hasNoTarget(row: JsonObject) = row.text("toProjectId") == null && row.text("toProjectPublicId") == null
    fun isMove(row: JsonObject) = row.text("kind") == moveKind
    /** What a state is called; a state nobody wrote a label for reads as its own code. */
    fun label(state: String) = TaskDetailWords(l10n).crossingStateLabel[state] ?: state
    /** What follows from the row's state, in the words for its kind. */
    fun meaning(row: JsonObject): String {
        val state = row.text("state").orEmpty()
        val words = TaskDetailWords(l10n)
        return (if (isMove(row)) words.moveTaskStateMeaning else words.crossingStateMeaning)[state] ?: state
    }
    /** A crossing that is still a question is the only one that can be answered. */
    fun isAnswerable(state: String?) = state == "PENDING"
    /** The questions oldest first, then everything else newest first (web's `orderCrossings`). */
    fun ordered(rows: List<JsonObject>): List<JsonObject> {
        val (pending, answered) = rows.partition { isAnswerable(it.text("state")) }
        return pending.sortedBy { it.text("requestedAt").orEmpty() } + answered.sortedByDescending { it.text("requestedAt").orEmpty() }
    }
    fun waitingCount(rows: List<JsonObject>) = rows.count { isAnswerable(it.text("state")) }
    /** The rows the project page lists: those no coordinator conversation answers. A target with a live coordinator draws the
     * row as a decision card there, so neither end's page lists it, answered or not. No target, a null `coordinatorSessionId`, or an
     * older server that sends no such key: the row stays — better twice than nowhere to answer it. */
    fun pageRows(rows: List<JsonObject>) = rows.filter { row ->
        (row["toProject"] as? JsonObject)?.get("coordinatorSessionId").let { it == null || it is JsonNull }
    }

    // Ids and names: the id a person can read and paste — Base62 when the server sent it.
    fun fromId(row: JsonObject) = row.text("fromProjectPublicId") ?: row.text("fromProjectId").orEmpty()
    fun toId(row: JsonObject) = row.text("toProjectPublicId") ?: row.text("toProjectId").orEmpty()
    fun subjectId(row: JsonObject) = row.text("subjectTaskPublicId") ?: row.text("subjectTaskId")
    /** A move's task as it reads now; the row's own title is the one it had when the move was asked. */
    fun subjectTitle(row: JsonObject) = row.obj("subjectTask")?.text("title") ?: row.text("title").orEmpty()
    /** The id the decision door is addressed by. */
    fun doorId(row: JsonObject) = row.text("publicId") ?: row.text("id").orEmpty()

    /** What the second press is agreeing to (see [ProjectCrossings.Prompt]). */
    fun prompt(row: JsonObject, approve: Boolean): ProjectCrossings.Prompt {
        val verb = if (approve) t(Sessions.approvalApprove) else t(Projects.criteriaDecisionRefuse)
        val from = row.obj("fromProject")?.text("title") ?: fromId(row)
        val to = if (hasNoTarget(row)) noProject else row.obj("toProject")?.text("title") ?: toId(row)
        val approved = if (hasNoTarget(row)) moveOutApproveConsequence else moveApproveConsequence
        return if (isMove(row)) ProjectCrossings.Prompt(verb, from, to, subjectTitle(row), if (approve) approved else moveDenyConsequence, approve)
            else ProjectCrossings.Prompt(verb, from, to, row.text("title").orEmpty(), if (approve) fileApproveConsequence else fileDenyConsequence, approve)
    }
    /** The second press's question, naming the subject and both ends. */
    fun question(prompt: ProjectCrossings.Prompt) = t(if (prompt.approve) Projects.crossingAskApprove else Projects.crossingAskRefuse,
        "subject" to prompt.subject, "from" to prompt.from, "to" to prompt.to)
    /** The press that sends the answer. */
    fun confirmLabel(prompt: ProjectCrossings.Prompt) = t(if (prompt.approve) Projects.crossingYesApprove else Projects.crossingYesRefuse)
    /** The body of the press: the answer, and the key of the crossing it was given on. */
    fun request(row: JsonObject, approve: Boolean) = buildJsonObject {
        put("decision", if (approve) "APPROVE" else "DENY"); put("acknowledgedCrossingKey", row.text("crossingKey").orEmpty())
    }

    /** Why the door did not take an answer: its own code when it sent one, and its sentence. */
    fun refusal(error: Throwable) = ProjectCrossings.Refusal((error as? ApiError)?.code, failureReason(error))
}

/** [ProjectCrossingsWords] in English, and the shapes its answers come back as. */
object ProjectCrossings : ProjectCrossingsWords(OrbitL10n(UiLanguage.EN)) {
    const val MOVE_KIND = "MOVE_TASK"
    /** What the second press is agreeing to: the answer, the subject, both ends — by title, by id when the server sent none — and what follows. */
    data class Prompt(val verb: String, val from: String, val to: String, val subject: String, val consequence: String, val approve: Boolean = true)
    /** Why the door did not take an answer: its own code when it sent one, and its sentence. */
    data class Refusal(val code: String?, val message: String)
}

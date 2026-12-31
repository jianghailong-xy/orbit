package io.orbitd.android.core.cards

import io.orbitd.android.core.teams.TeamAccounts
import kotlinx.serialization.json.*
import java.time.Instant

/**
 * Five more of Orbit's own turns, drawn as what they are rather than as the reader's bubble or an empty one with the block folded
 * under it (docs/mocks/orbit-turn-cards/; web `OrbitTurnCards.tsx`, OrbitKit `OrbitTurnCards.swift`): a revision handed to the
 * session that dispatched its task, a send-back's note handed to the run, a task run's question and its notice to the coordinator,
 * and the opening of a session Orbit opened. Each is read off the `user` event's payload field of the same name
 * (shared `orbit-turn-cards.ts`); the words are web's, word for word.
 */
object OrbitTurnCards {
    const val evidenceToReview = "Evidence to review"
    const val evidenceSentBack = "Evidence sent back"
    const val questionFromRun = "Question from a task run"
    const val noticeFromRun = "Notice from a task run"
    const val sessionTold = "What this session was told"
    const val runTold = "What the run was told"
    const val coordinatorTold = "What the coordinator was told"
    const val showAll = "Show all"
    const val showLess = "Show less"
    const val showBrief = "Show brief"
    const val hideBrief = "Hide brief"
    const val aTaskRun = "A task run"
    const val noticeState = "Nothing to reply to. It did not reach you."
    const val taskRunFailed = "Task run failed"
    const val acceptanceCheckFailed = "Acceptance check failed"
    const val acceptanceCheckUnavailable = "Acceptance check unavailable"
    const val taskCouldNotStart = "Task could not start"
    const val taskMarkedFailed = "Task marked failed"
    const val taskFailureHandlesIt = "This session handles it."
    const val taskFailureUnavailableState = "No verdict was derived. This session handles it."
    const val taskFailureRetried = "Retried in a newer run."
    const val taskFailureDone = "Task completed."
    const val taskFailureCancelled = "Task cancelled."
    const val taskFailureDeleted = "Task deleted."
    const val taskFailureFiled = "Filed in Completed."

    /** How a state line reads: its words and the tone they are drawn in. */
    enum class Tone { PLAIN, WARNING, SUCCESS }
    data class StateLine(val text: String, val tone: Tone = Tone.PLAIN)

    private fun instant(iso: String?): Instant? = iso?.let { runCatching { Instant.parse(it) }.getOrNull() }
    private fun time(iso: String?, now: Instant): String = iso?.let { OwnerReview.receiptTime(it, now) } ?: ""

    // ── Evidence to review ───────────────────────────────────────────────────────────────────────

    fun isEvidenceReview(card: JsonObject) = listOf("taskId", "title", "revision", "state").none { card.text(it).isNullOrBlank() }

    /** Blue while it waits for a decision; grey once there is nothing to decide. */
    fun evidenceReviewOpen(card: JsonObject) = card.text("state") == "OPEN"

    fun evidenceReviewMeta(card: JsonObject, now: Instant = Instant.now()): String =
        "Revision ${card.text("revision")}" + (card.text("dueAt")?.let { " · Due ${time(it, now)}" } ?: "")

    fun evidenceReviewState(card: JsonObject, now: Instant = Instant.now()): StateLine = when (card.text("state")) {
        "SUPERSEDED" -> StateLine("Revision ${card.text("latestRevision")} replaced it. Nothing to decide.")
        "DECIDED" -> if (card.text("decision") == "CONFIRM") StateLine("Confirmed.", Tone.SUCCESS) else StateLine("Sent back.")
        "CLOSED" -> StateLine("The task is closed. Nothing to decide.")
        else -> {
            val due = instant(card.text("dueAt"))
            when {
                due == null -> StateLine("This session decides it.")
                now.isBefore(due) -> StateLine("This session decides it. If it hasn't by ${time(card.text("dueAt"), now)}, you're asked.")
                else -> StateLine("You were asked at ${time(card.text("dueAt"), now)}.", Tone.WARNING)
            }
        }
    }

    // ── Evidence sent back ───────────────────────────────────────────────────────────────────────

    fun isEvidenceSendBack(card: JsonObject) = listOf("taskId", "title", "revision", "by").none { card.text(it).isNullOrBlank() }

    /** Who sent it back, after "Revision N · by ": you or the team's member who did, the session by its title, or "a session" when it
     * cannot be named. */
    fun sentBackBy(card: JsonObject, reader: TeamAccounts.Reader? = null): String = when {
        card.text("by") == "OWNER" -> reader?.decidedBy(card.text("decidedById")) ?: "you"
        else -> card.text("byTitle")?.takeIf { it.isNotBlank() } ?: "a session"
    }

    fun sentBackPrefix(card: JsonObject) = "Revision ${card.text("revision")} · by "

    // ── Question from a task run ─────────────────────────────────────────────────────────────────

    fun isRunQuestion(card: JsonObject) = listOf("requestId", "runSessionId", "replyBy").none { card.text(it).isNullOrBlank() }

    fun runTaskTitle(card: JsonObject): String = card.text("taskTitle")?.takeIf { it.isNotBlank() } ?: aTaskRun

    fun answered(card: JsonObject) = card.text("answeredBy") == "SESSION" || card.text("answeredBy") == "OWNER"

    /**
     * The card to draw: the turn's card was read when it was handed out, before anyone answered, so while it names no answerer its
     * request's card as it stands now (`GET /session-requests/:id` → `runQuestion`, web `live ?? stored`) is drawn over it. Once the
     * stored card names who answered, that never changes and the request is neither read nor used.
     */
    fun runQuestionShown(stored: JsonObject, request: JsonObject?): JsonObject =
        request?.obj("runQuestion")?.takeIf { !answered(stored) && isRunQuestion(it) } ?: stored

    /** One question as the card lists it: each option, whether it was picked, and any answer in the person's own words. */
    data class Option(val label: String, val picked: Boolean)
    data class Question(val text: String, val options: List<Option>, val ownWords: List<String>)

    fun runQuestions(card: JsonObject): List<Question> {
        val answers = card.obj("answers")
        return card.objects("questions").mapNotNull { row ->
            val text = row.text("question") ?: return@mapNotNull null
            val labels = row.objects("options").mapNotNull { it.text("label") }
            val picked = answers?.strings(text).orEmpty()
            Question(text, labels.map { Option(it, it in picked) }, picked.filter { it !in labels })
        }
    }

    fun runQuestionState(card: JsonObject, now: Instant = Instant.now(), reader: TeamAccounts.Reader? = null): StateLine = when (card.text("answeredBy")) {
        "SESSION" -> StateLine("Answered by this session.", Tone.SUCCESS)
        "OWNER" -> StateLine("Answered by ${reader?.decidedBy(card.text("decidedById")) ?: "you"}.", Tone.SUCCESS)
        else -> {
            val replyBy = instant(card.text("replyBy"))
            when {
                card.text("state") == "OPEN" && replyBy != null && now.isBefore(replyBy) -> StateLine(
                    "The run is waiting. This session answers it; if it hasn't by ${time(card.text("replyBy"), now)}, you're asked.")
                card.text("approvalStatus") == "PENDING" -> StateLine("Passed to you at ${time(card.text("replyBy"), now)}.", Tone.WARNING)
                else -> StateLine("Closed without an answer.")
            }
        }
    }

    // ── Notice from a task run ───────────────────────────────────────────────────────────────────

    fun isRunNotice(card: JsonObject) = listOf("requestId", "runSessionId").none { card.text(it).isNullOrBlank() }

    // ── Session opening ──────────────────────────────────────────────────────────────────────────

    fun isSessionOpening(card: JsonObject) =
        card.text("kind") in setOf("COORDINATOR", "JUDGMENT", "DISPATCH", "MENTION", "OTHER")

    /** The opening's sentence, split around its target so the target can be drawn as a link: (before, target title or null). */
    fun openingSentence(card: JsonObject): Pair<String, String?> {
        val target = card.obj("target")?.text("title")?.takeIf { it.isNotBlank() }
        val lead = when (card.text("kind")) {
            "COORDINATOR" -> "Orbit started this session as the coordinator of "
            "JUDGMENT" -> "Orbit started this session to judge "
            "DISPATCH" -> "Orbit started this session to dispatch the list "
            "MENTION" -> "Orbit started this session for your mention on "
            else -> null
        }
        return if (lead == null || target == null) "Orbit started this session" to null else lead to target
    }

    /** Where the opening's target opens: a project's page, a task's, a list's. */
    fun openingLink(card: JsonObject): String? {
        val target = card.obj("target") ?: return null
        val id = target.text("id") ?: return null
        return when (target.text("kind")) {
            "PROJECT" -> "orbit-project:$id"
            "TASK" -> "orbit-task:$id"
            "LIST" -> "orbit-list:$id"
            else -> null
        }
    }

    /** The owner's own comment a mention's reply was opened for, shown as theirs. */
    fun openingMention(card: JsonObject): String? = card.text("mention")?.takeIf { card.text("kind") == "MENTION" && it.isNotBlank() }

    // ── Standalone task failure ──────────────────────────────────────────────────────────────────

    private val taskFailureKinds = setOf(
        "ACCEPTANCE_FAILED", "ACCEPTANCE_UNAVAILABLE", "RUN_FAILED", "DISPATCH_REFUSED", "TASK_MARKED_FAILED",
    )
    private val taskFailureStates = setOf("OPEN", "RETRIED", "DONE", "CANCELLED", "DELETED", "FILED")
    private fun JsonObject.intValue(key: String): Int? = (get(key) as? JsonPrimitive)?.intOrNull

    fun isTaskFailure(card: JsonObject) =
        card.text("kind") in taskFailureKinds &&
        !card.text("taskId").isNullOrBlank() &&
        !card.text("title").isNullOrBlank() &&
        !card.text("taskStatus").isNullOrBlank() &&
        card.text("state") in taskFailureStates

    fun taskFailureOpen(card: JsonObject) = card.text("state") == "OPEN"

    fun taskFailureHead(card: JsonObject): String = when (card.text("kind")) {
        "ACCEPTANCE_FAILED" -> acceptanceCheckFailed
        "ACCEPTANCE_UNAVAILABLE" -> acceptanceCheckUnavailable
        "DISPATCH_REFUSED" -> taskCouldNotStart
        "TASK_MARKED_FAILED" -> taskMarkedFailed
        else -> taskRunFailed
    }

    fun taskFailureMeta(card: JsonObject): String {
        val status = "Task ${card.text("taskStatus")}"
        val kind = card.text("kind")
        if (kind == "RUN_FAILED") {
            val parts = mutableListOf(status)
            card.text("runtime")?.takeIf { it.isNotBlank() }?.let { parts.add(it) }
            card.intValue("numTurns")?.let { parts.add("$it ${if (it == 1) "turn" else "turns"}") }
            card.intValue("changedFiles")?.let { parts.add("$it ${if (it == 1) "file" else "files"} changed") }
            card.text("branch")?.takeIf { it.isNotBlank() }?.let { parts.add("branch $it") }
            return parts.joinToString(" · ")
        }
        if (kind == "ACCEPTANCE_FAILED") {
            val parts = mutableListOf(status)
            val exitCode = card.intValue("exitCode")
            val expected = card.intValue("expectedExitCode")
            if (exitCode != null && expected != null) parts.add("Exited $exitCode, expected $expected")
            else if (expected != null) parts.add("No exit code, expected $expected")
            card.text("branch")?.takeIf { it.isNotBlank() }?.let { parts.add("branch $it") }
            return parts.joinToString(" · ")
        }
        if (kind == "ACCEPTANCE_UNAVAILABLE") {
            val parts = mutableListOf(status)
            card.intValue("expectedExitCode")?.let { parts.add("Expected exit $it") }
            parts.add("no comparable result")
            return parts.joinToString(" · ")
        }
        if (kind == "DISPATCH_REFUSED") {
            val code = card.text("code")?.takeIf { it.isNotBlank() }
            return if (code != null) "$status · Refused before engine started ($code)"
            else "$status · Refused before engine started"
        }
        return "$status · Reported by run session"
    }

    fun taskFailureState(card: JsonObject): StateLine = when (card.text("state")) {
        "RETRIED" -> StateLine(taskFailureRetried, Tone.SUCCESS)
        "DONE" -> StateLine(taskFailureDone, Tone.SUCCESS)
        "CANCELLED" -> StateLine(taskFailureCancelled)
        "DELETED" -> StateLine(taskFailureDeleted)
        "FILED" -> StateLine(taskFailureFiled)
        else -> when {
            card.text("kind") == "DISPATCH_REFUSED" && !card.text("nextStep").isNullOrBlank() ->
                StateLine(card.text("nextStep")!!.trim())
            card.text("kind") == "ACCEPTANCE_UNAVAILABLE" -> StateLine(taskFailureUnavailableState)
            else -> StateLine(taskFailureHandlesIt)
        }
    }
}

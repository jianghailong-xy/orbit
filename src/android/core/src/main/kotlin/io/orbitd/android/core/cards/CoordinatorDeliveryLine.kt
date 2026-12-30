package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import java.time.Instant
import java.time.ZoneId
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/**
 * A turn Orbit wrote to tell a session about a committed fact (`coordinatorDelivery`, apiserver `readCoordinatorDeliveryCards`): a fact a
 * project's coordinator is told — every notification `buildCoordinatorDeliveryMessage` writes — or the owner's answer to a session's
 * criteria proposal. Its words are written for the agent, a headline and then paragraphs of protocol, so it is drawn as one line —
 * "Evidence revision 1 submitted: <task> · Sent to the coordinator · 08:29" — that opens to those words, instead of the owner's own
 * bubble (web `CoordinatorDeliveryLine.tsx`, OrbitKit `CoordinatorDelivery`).
 *
 * The fields are `CoordinatorDeliveryCard`'s in `@orbit/shared`, in its order: what the line says ([kind]), the task the fact names, the
 * evidence revision, what the fact counts, when this conversation was handed it, and whether this conversation is the project's
 * coordinator ([toCoordinator]) — false for the owner's answer to a criteria proposal a task's run filed, whose line says "Sent to this
 * session" instead.
 */
data class CoordinatorDelivery(val kind: String, val task: Task?, val revision: Long?, val count: Long?, val deliveredAt: String,
    val toCoordinator: Boolean = true) {
    /** The task the fact is about, by the title the coordinator was told. */
    data class Task(val id: String, val title: String)
}

/**
 * The line's words, and the reading of a payload into a card — a copy of the web's `lib/coordinatorDelivery.ts`, held to it entry by
 * entry by `CoordinatorDeliveryCopyParityTest`. A payload that is not a card is no card, and the turn keeps its old reading.
 */
object CoordinatorDeliveryLine {
    /** The link at the foot of the opened line, to the task the fact names (web `COORDINATOR_DELIVERY_ITS_TASK`). */
    const val itsTask = "Its task ↗"
    /** Where the line says it was sent when this conversation is not the project's coordinator — the owner's answer to a criteria
     * proposal a task's run filed (web `COORDINATOR_DELIVERY_SENT_TO_SESSION`) — and the heading its words open under
     * (`COORDINATOR_DELIVERY_SESSION_TOLD`). */
    const val sentToThisSession = "Sent to this session"
    const val toldThisSession = "What this session was told"

    /** The fields of `CoordinatorDeliveryCard`, in its order: the card above is built in this order. */
    val fields = listOf("kind", "task", "revision", "count", "deliveredAt", "toCoordinator")

    /** `COORDINATOR_DELIVERY_KINDS`, in its order: one per sentence a line can say. */
    val kinds = listOf(
        "EVIDENCE_SUBMITTED", "EVIDENCE_MOVED_IN", "DEPENDENT_READY", "TASK_DISPATCH_REFUSED", "PROJECT_BLOCKER_RAISED",
        "TASK_RUN_STOPPED", "CRITERION_UNLANDED", "ACCEPTANCE_LANDED", "ACCEPTANCE_LANDED_HELD", "ACCEPTANCE_LANDED_DONE", "LOOKS_FINISHED",
        "SETTLED_UNMERGED", "MERGED_INTO_MAIN", "LANDING_WORK_READY", "LANDING_CANDIDATE_DECLINED",
        "CRITERIA_APPROVED", "CRITERIA_REJECTED", "NOBODY_HAS_THIS", "EVIDENCE_UNDECIDED",
    )

    /**
     * What each line says, by kind (web `COORDINATOR_DELIVERY_SENTENCES`): `{task}` is the title of the task the fact names, `{revision}`
     * the evidence revision, `{count}` what the fact counts as [counts] says it. A kind needs exactly the fields its sentence names.
     */
    val sentences: Map<String, String> = linkedMapOf(
        "EVIDENCE_SUBMITTED" to "Evidence revision {revision} submitted: {task}",
        "EVIDENCE_MOVED_IN" to "Evidence revision {revision} moved in: {task}",
        "DEPENDENT_READY" to "Can start now: {task}",
        "TASK_DISPATCH_REFUSED" to "Could not start: {task}",
        "PROJECT_BLOCKER_RAISED" to "Blocker raised: {task}",
        "TASK_RUN_STOPPED" to "Run stopped: {task}",
        "CRITERION_UNLANDED" to "Work not on main yet: {count}",
        "ACCEPTANCE_LANDED" to "{count} landed",
        "ACCEPTANCE_LANDED_HELD" to "{count} landed, Done held back",
        "ACCEPTANCE_LANDED_DONE" to "{count} landed, recorded Done",
        "LOOKS_FINISHED" to "Looks finished, not recorded Done",
        "SETTLED_UNMERGED" to "Settled with work not on main: {count}",
        "MERGED_INTO_MAIN" to "Merged into main: {count}",
        "LANDING_WORK_READY" to "Staged work ready to land: {count}",
        "LANDING_CANDIDATE_DECLINED" to "Landing candidate declined",
        "CRITERIA_APPROVED" to "Criteria proposal approved",
        "CRITERIA_REJECTED" to "Criteria proposal rejected",
        "NOBODY_HAS_THIS" to "Nobody has this: {task}",
        "EVIDENCE_UNDECIDED" to "Evidence still undecided: {task}",
    )

    /** How `{count}` is said, by what is counted (web `COORDINATOR_DELIVERY_COUNTS`): the first when there is one, the second (with `{n}`) otherwise. */
    private val tasks = "1 task" to "{n} tasks"
    private val criteria = "The only criterion" to "All {n} criteria"
    private val commits = "1 commit" to "{n} commits"
    val counts: Map<String, Pair<String, String>> = linkedMapOf(
        "CRITERION_UNLANDED" to tasks,
        "ACCEPTANCE_LANDED" to criteria,
        "ACCEPTANCE_LANDED_HELD" to criteria,
        "ACCEPTANCE_LANDED_DONE" to criteria,
        "SETTLED_UNMERGED" to commits,
        "MERGED_INTO_MAIN" to tasks,
        "LANDING_WORK_READY" to tasks,
    )

    /**
     * The card a payload is, read as the web's `parseCoordinatorDelivery` reads it: a kind every client knows, a moment that reads as
     * one, and each field the kind's sentence names — a task with an id and a title, a revision or a count that is a positive whole
     * number. A field the sentence does not name is left out; a payload missing one it does name is no card, never half a line. Only the
     * server's own `false` says this conversation is not the coordinator: a card stored before [CoordinatorDelivery.toCoordinator] existed
     * was drawn as the coordinator's, and reads as it was.
     */
    fun parse(card: JsonObject): CoordinatorDelivery? {
        fun string(value: Any?) = (value as? JsonPrimitive)?.takeIf { it.isString }?.content
        val kind = string(card["kind"])?.takeIf { it in kinds } ?: return null
        val deliveredAt = string(card["deliveredAt"])?.takeIf { runCatching { Instant.parse(it) }.isSuccess } ?: return null
        val sentence = sentences.getValue(kind)
        val task = (card["task"] as? JsonObject)?.let { task ->
            val id = string(task["id"])?.takeIf { it.isNotEmpty() }
            val title = string(task["title"])?.takeIf { it.isNotBlank() }
            if (id != null && title != null) CoordinatorDelivery.Task(id, title) else null
        }
        val revision = positive(card["revision"])
        val count = positive(card["count"])
        if ("{task}" in sentence && task == null) return null
        if ("{revision}" in sentence && revision == null) return null
        if ("{count}" in sentence && count == null) return null
        return CoordinatorDelivery(
            kind,
            task.takeIf { "{task}" in sentence },
            revision.takeIf { "{revision}" in sentence },
            count.takeIf { "{count}" in sentence },
            deliveredAt,
            (card["toCoordinator"] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull != false,
        )
    }

    fun isCard(card: JsonObject): Boolean = parse(card) != null

    /** A whole number above zero, as JSON writes one: the web's `Number.isSafeInteger(value) && value > 0` over a number, never a string. */
    private fun positive(value: Any?): Long? {
        val number = (value as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toDoubleOrNull() ?: return null
        return if (number > 0 && number <= MAX_SAFE_INTEGER && number == Math.floor(number)) number.toLong() else null
    }

    private const val MAX_SAFE_INTEGER = 9007199254740991.0

    /** The sentence the line says, before "Sent to the coordinator · 08:29" — the title last, so its words are never a placeholder. */
    fun sentence(card: CoordinatorDelivery, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String {
        val task = card.task?.title.orEmpty()
        val revision = card.revision ?: 0L
        val count = card.count ?: 0L
        return when (card.kind) {
            "EVIDENCE_SUBMITTED" -> l10n.t(Sessions.deliveryLineEvidenceSubmitted, mapOf("revision" to revision, "task" to task))
            "EVIDENCE_MOVED_IN" -> l10n.t(Sessions.deliveryLineEvidenceMovedIn, mapOf("revision" to revision, "task" to task))
            "DEPENDENT_READY" -> l10n.t(Sessions.deliveryLineDependentReady, mapOf("task" to task))
            "TASK_DISPATCH_REFUSED" -> l10n.t(Sessions.deliveryLineDispatchRefused, mapOf("task" to task))
            "PROJECT_BLOCKER_RAISED" -> l10n.t(Sessions.deliveryLineBlockerRaised, mapOf("task" to task))
            "TASK_RUN_STOPPED" -> l10n.t(Sessions.deliveryLineRunStopped, mapOf("task" to task))
            "CRITERION_UNLANDED" -> l10n.t(Sessions.deliveryLineCriterionUnlanded, mapOf("count" to count))
            "ACCEPTANCE_LANDED" -> l10n.t(Sessions.deliveryLineLanded, mapOf("count" to count))
            "ACCEPTANCE_LANDED_HELD" -> l10n.t(Sessions.deliveryLineLandedHeld, mapOf("count" to count))
            "ACCEPTANCE_LANDED_DONE" -> l10n.t(Sessions.deliveryLineLandedDone, mapOf("count" to count))
            "LOOKS_FINISHED" -> l10n.t(Sessions.deliveryLineLooksFinished)
            "SETTLED_UNMERGED" -> l10n.t(Sessions.deliveryLineSettledUnmerged, mapOf("count" to count))
            "MERGED_INTO_MAIN" -> l10n.t(Sessions.deliveryLineMerged, mapOf("count" to count))
            "LANDING_WORK_READY" -> l10n.t(Sessions.deliveryLineLandingWorkReady, mapOf("count" to count))
            "LANDING_CANDIDATE_DECLINED" -> l10n.t(Sessions.deliveryLineLandingCandidateDeclined)
            "CRITERIA_APPROVED" -> l10n.t(Sessions.deliveryLineCriteriaApproved)
            "CRITERIA_REJECTED" -> l10n.t(Sessions.deliveryLineCriteriaRejected)
            "NOBODY_HAS_THIS" -> l10n.t(Sessions.deliveryLineNobodyHasThis, mapOf("task" to task))
            "EVIDENCE_UNDECIDED" -> l10n.t(Sessions.deliveryLineEvidenceUndecided, mapOf("task" to task))
            else -> ""
        }
    }

    /** The sentence for a payload, or nothing for one that is no card. */
    fun sentence(card: JsonObject, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String = parse(card)?.let { sentence(it, l10n) }.orEmpty()

    /** "Sent to the coordinator · 08:29": the words and the clock every line handed to the coordinator says (`OwnerAnswerLine.line`) —
     * or "Sent to this session · 08:29" where this conversation is not the project's coordinator, on the same clock. */
    fun sent(card: CoordinatorDelivery, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(),
             l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String {
        val time = OwnerReview.receiptTime(card.deliveredAt, now, zone)
            ?: return if (card.toCoordinator) l10n.t(Sessions.ownerAnswerSentNoTime) else ""
        return l10n.t(if (card.toCoordinator) Sessions.ownerAnswerSent else Sessions.deliveryLineSentToSession, mapOf("time" to time))
    }

    /** The heading over the words, once the line is opened: what the coordinator was told, or what this session was told. */
    fun told(card: CoordinatorDelivery, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String =
        l10n.t(if (card.toCoordinator) Sessions.ownerAnswerTold else Sessions.deliveryLineSessionTold)
}

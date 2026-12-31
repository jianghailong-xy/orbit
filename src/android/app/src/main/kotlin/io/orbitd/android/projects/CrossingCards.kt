package io.orbitd.android.projects

import io.orbitd.android.core.cards.*
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.teams.TeamAccounts
import io.orbitd.android.navigation.ObjectId
import java.time.Instant
import java.time.ZoneId
import kotlinx.serialization.json.*

/** One card's worth of crossings: rows from one project, of one kind, asked while the card was still open (`CrossingCards.batches`).
 * [inTarget] is false in the session that ASKED for a move batch (`CrossingCards.batch(read)`): there "here" is not the project the
 * tasks go into, and the copy names it instead. */
data class CrossingBatch(val rows: List<JsonObject>, val inTarget: Boolean = true) {
    val first get() = rows.first()
    /** `crossing-batch-` + the first row's id, the same on every client. */
    val id get() = "crossing-batch-" + ProjectCrossings.doorId(first)
    val kind get() = first.text("kind").orEmpty()
    /** Where the card is placed in the conversation. */
    val moment get() = first.text("requestedAt")
    /** A move with no target takes its tasks out of their project; the session read is the only one that serves it. */
    val out get() = kind == ProjectCrossings.moveKind && ProjectCrossings.hasNoTarget(first)
    val pending get() = rows.filter { ProjectCrossings.isAnswerable(it.text("state")) }
    val live get() = pending.isNotEmpty()
    val verdict: CrossingCards.Verdict? get() = when {
        live -> null
        rows.all { it.text("state") in setOf("APPROVED", "APPLIED") } -> CrossingCards.Verdict.APPROVED
        rows.all { it.text("state") == "DENIED" } -> CrossingCards.Verdict.REFUSED
        else -> CrossingCards.Verdict.MIXED
    }
    /** The latest answer among the rows. */
    val decidedAt get() = rows.mapNotNull { it.text("decidedAt") }.maxWithOrNull(CrossingCards.byTime)
    /** Who gave that latest answer. */
    val decidedBy get() = decidedAt?.let { at -> rows.first { it.text("decidedAt") == at }.text("decidedByUserId") }
}

/** A receipt under an answered card: "Decision recorded" ([head]) and who answered and when ([outcome]). */
data class CrossingReceipt(val head: String?, val outcome: String, val verdict: CrossingCards.Verdict) {
    val line get() = listOfNotNull(head, outcome).joinToString(" · ")
}

/**
 * Cross-project requests (moves, filings, dependencies) as a decision card in the conversation that coordinates their target project,
 * the same family as the criteria decision ("Weaken this ruler?": compact card → review → receipt). The rows are the project page's
 * ([ProjectCrossings]); this groups them into cards and words each card. Held to the shared spec of task 34vT0PEhdlq1lILqsg2WG, which
 * the web and iOS cards follow too.
 */
open class CrossingCardsWords(val l10n: OrbitL10n) {
    private fun t(key: String, vararg params: Pair<String, Any>) = l10n.t(key, mapOf(*params))
    private val crossings get() = ProjectCrossingsWords(l10n)

    /** Who wrote the card, not where the tasks come from: the From/To lines under it say that. */
    val fromOrbit get() = t(Projects.crossingProvenance)
    val decisionRecorded get() = t(Sessions.approvalDecisionRecorded)
    val approve get() = t(Sessions.approvalApprove)
    val refuse get() = t(Projects.criteriaDecisionRefuse)
    val batchMoveConsequence get() = t(Projects.crossingMovesApprove)
    /** [ProjectCrossings.moveOutApproveConsequence], said of more than one task. */
    val batchMoveOutConsequence get() = t(Projects.crossingOutManyApprove)

    private fun many(batch: CrossingBatch) = batch.rows.size != 1
    private fun count(batch: CrossingBatch) = batch.rows.size

    /** The project the batch goes into, by name: what the asking session's card says where the target's conversation says "this project". */
    fun targetTitle(batch: CrossingBatch) = batch.first.obj("toProject")?.text("title")?.takeIf { it.isNotBlank() } ?: crossings.unnamedProject
    /** "this project" in the target's conversation; the target's name in the asking session; "No project" for a move out. */
    fun toText(batch: CrossingBatch) = if (batch.out) noProject else if (batch.inTarget) thisProject else targetTitle(batch)
    val thisProject get() = t(Projects.crossingThisProject)
    val noProject get() = t(Projects.crossingNoProjectEnd)

    /** The heading: the question while it asks, what happened once it is answered. */
    fun title(batch: CrossingBatch): String = batch.verdict?.let { answeredTitle(batch, it) } ?: when {
        batch.out -> t(Projects.crossingAskOut, "count" to count(batch))
        else -> question(batch)
    }

    /** An answered card's heading, in the past tense; a mixed answer says only that. */
    fun answeredTitle(batch: CrossingBatch, verdict: CrossingCards.Verdict): String {
        val n = "count" to count(batch)
        val depend = batch.kind == "DEPEND_ON_TASK"
        val move = batch.kind == ProjectCrossings.MOVE_KIND
        return when (verdict) {
            CrossingCards.Verdict.MIXED -> t(Projects.crossingAnswered, n)
            CrossingCards.Verdict.REFUSED -> when {
                batch.out -> t(Projects.crossingKept, n)
                move -> t(Projects.crossingMoveRefused, n)
                depend -> t(Projects.crossingDependRefused, n)
                else -> t(Projects.crossingFilingRefused, n)
            }
            CrossingCards.Verdict.APPROVED -> when {
                batch.out -> t(Projects.crossingTakenOut, n)
                move -> if (batch.inTarget) t(Projects.crossingMoved, n) else t(Projects.crossingMovedInto, n, "target" to targetTitle(batch))
                depend -> t(Projects.crossingDependAllowed, n)
                else -> t(Projects.crossingFiled, n)
            }
        }
    }

    private fun question(batch: CrossingBatch) = if (batch.kind == ProjectCrossings.MOVE_KIND && !batch.inTarget)
        t(Projects.crossingAskMoveInto, "count" to count(batch), "target" to targetTitle(batch))
    else when (batch.kind) {
        ProjectCrossings.MOVE_KIND -> t(Projects.crossingAskMove, "count" to count(batch))
        "DEPEND_ON_TASK" -> t(Projects.crossingAskDepend, "count" to count(batch))
        else -> t(Projects.crossingAskFile, "count" to count(batch))
    }

    fun badge(batch: CrossingBatch): String = t(when (batch.verdict) {
        null -> when (batch.kind) { ProjectCrossings.MOVE_KIND -> Projects.crossingBadgeMove; "DEPEND_ON_TASK" -> Projects.crossingBadgeDepend; else -> Projects.crossingBadgeFile }
        CrossingCards.Verdict.APPROVED -> if (batch.out) Projects.crossingBadgeTakenOut else if (batch.kind == ProjectCrossings.MOVE_KIND) Projects.crossingBadgeMoved else Projects.crossingBadgeApproved
        CrossingCards.Verdict.REFUSED -> Projects.crossingBadgeRefused
        CrossingCards.Verdict.MIXED -> Projects.crossingBadgeAnswered
    })

    fun listHead(batch: CrossingBatch) = t(if (batch.out) Projects.crossingListOut else when (batch.kind) {
        ProjectCrossings.MOVE_KIND -> Projects.crossingListMove
        "DEPEND_ON_TASK" -> Projects.crossingListDepend
        else -> Projects.crossingListFile
    })

    fun sourceTitle(batch: CrossingBatch) = batch.first.obj("fromProject")?.text("title")?.takeIf { it.isNotBlank() } ?: crossings.unnamedProject

    /** A criterion's 1-based position in its project's list, as the server numbers it; null from an older server or once it is gone. */
    private fun ordinal(criterion: JsonObject) = (criterion["ordinal"] as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull

    /** What a person calls a criterion: "Criterion 4", or its words when the server sends no number. Never its key, which is an
     *  opaque id. Null when it has neither (deleted). */
    fun criterionName(criterion: JsonObject): String? =
        ordinal(criterion)?.let { t(Projects.crossingCriterionName, "ordinal" to "$it") } ?: criterion.text("text")?.trim()?.takeIf { it.isNotEmpty() }

    /** "4–11" when the numbers are a run, else "4, 6, 9". */
    fun criteriaRange(ordinals: Collection<Int>): String {
        val sorted = ordinals.distinct().sorted()
        return if (sorted.size > 1 && sorted.zipWithNext().all { (a, b) -> b == a + 1 }) "${sorted.first()}–${sorted.last()}"
        else sorted.joinToString(t(Sessions.ownerRequestListSeparator))
    }

    /** "for criteria 4–11", "for criteria 4, 6, 9", "for criterion 4" — by number, falling back to a criterion's words where the
     *  number is missing — or null when no row asks for a criterion it can name. */
    fun criteria(batch: CrossingBatch): String? {
        val criteria = batch.rows.mapNotNull { it.obj("requestedCriterion") }.distinctBy { it.text("key") }
        val ordinals = criteria.mapNotNull(::ordinal).distinct()
        val words = criteria.filter { ordinal(it) == null }.mapNotNull { it.text("text")?.trim()?.takeIf(String::isNotEmpty) }.map { "“$it”" }
        val named = ordinals.size + words.size
        if (named == 0) return null
        val parts = listOfNotNull(ordinals.takeIf { it.isNotEmpty() }?.let(::criteriaRange)) + words
        return t(Projects.crossingForCriteria, "count" to named, "criteria" to parts.joinToString(t(Sessions.ownerRequestListSeparator)))
    }

    /** "8 tasks from Runner v1 · for criteria 4–11"; a move out says what it takes out of where, then what became of them. */
    fun summary(batch: CrossingBatch): String {
        val n = "count" to count(batch)
        val source = "source" to sourceTitle(batch)
        if (batch.out) return when (batch.verdict) {
            null -> t(Projects.crossingCountToTakeOut, n, source)
            CrossingCards.Verdict.APPROVED -> t(Projects.crossingCountTakenOut, n, source)
            CrossingCards.Verdict.REFUSED -> t(Projects.crossingCountKept, n, source)
            CrossingCards.Verdict.MIXED -> t(Projects.crossingCountTasks, n, source)
        }
        val head = t(if (batch.kind == "DEPEND_ON_TASK") Projects.crossingCountDependencies else Projects.crossingCountTasks, n, source)
        return listOfNotNull(head, criteria(batch)).joinToString(" · ")
    }

    /** The two buttons, in the words of what they do: a move out takes its tasks out or keeps them here. */
    fun approveLabel(batch: CrossingBatch) = if (!batch.out) approve else t(Projects.crossingTakeOut, "count" to count(batch))
    fun refuseLabel(batch: CrossingBatch) = if (!batch.out) refuse else t(Projects.crossingKeepHere, "count" to count(batch))

    fun link(batch: CrossingBatch) = t(if (batch.live) Sessions.approvalViewAndAct else Sessions.approvalCoordinatorViewDetails)
    val viewDetails get() = t(Sessions.approvalCoordinatorViewDetails)
    val hideDetails get() = t(Sessions.approvalCoordinatorHideDetails)

    /** "move · 8 waiting", under the review's title while it asks. */
    fun waitingLine(batch: CrossingBatch) = "${badge(batch)} · ${crossings.waiting(batch.pending.size)}"

    /** The lines under a row's subject: the criteria it asks for and serves now, and where it stands once answered — unless every
     *  row of its batch went the same way ([showState] false), which the receipt says once. */
    fun rowNotes(row: JsonObject, showState: Boolean = true): List<String> = buildList {
        row.obj("requestedCriterion")?.let { criterion ->
            add(t(Projects.crossingLabelled, "label" to crossings.moveRequestedCriterionLabel, "value" to (criterionName(criterion) ?: crossings.moveCriterionGone)))
        }
        row.obj("withdrawnCriterion")?.let(::criterionName)?.let { add(t(Projects.crossingLabelled, "label" to crossings.moveWithdrawnCriterionLabel, "value" to it)) }
        if (showState) row.text("state")?.takeUnless(ProjectCrossings::isAnswerable)?.let { add(crossings.label(it)) }
    }

    /** "That answer was not recorded CODE", the door's sentence under it. */
    fun refusalHead(refusal: ProjectCrossings.Refusal) = crossings.notRecorded + (refusal.code?.let { " $it" } ?: "")

    /** The label over the quoted reasons: they are the agent's words, under a card Orbit wrote. */
    fun reasonsHead(count: Int) = t(Projects.crossingReasonsHead, "count" to count)

    fun consequence(batch: CrossingBatch) = when {
        batch.out -> if (many(batch)) batchMoveOutConsequence else crossings.moveOutApproveConsequence
        batch.kind != ProjectCrossings.MOVE_KIND -> crossings.fileApproveConsequence
        many(batch) -> batchMoveConsequence
        else -> crossings.moveApproveConsequence
    }

    /** "Show 5 more" past the first three rows. */
    fun showMore(batch: CrossingBatch) = (batch.rows.size - CrossingCards.shownRows).takeIf { it > 0 }?.let { t(Projects.startStartedShowMore, "count" to "$it") }

    /** "1 answer was not recorded", "3 answers were not recorded". */
    fun notRecorded(count: Int) = t(Projects.crossingAnswersNotRecorded, "count" to count)

    /** The receipt under an answered card, or null while it still asks. The time is the batch's latest answer, the press's otherwise. */
    fun receipt(batch: CrossingBatch, answerer: CrossingCards.Answerer, pressedAt: Instant? = null, now: Instant = Instant.now(),
        zone: ZoneId = ZoneId.systemDefault(), reader: TeamAccounts.Reader? = null): CrossingReceipt? {
        val verdict = batch.verdict ?: return null
        if (answerer == CrossingCards.Answerer.ELSEWHERE) return CrossingReceipt(null, t(when (verdict) {
            CrossingCards.Verdict.APPROVED -> Projects.crossingApprovedElsewhere
            CrossingCards.Verdict.REFUSED -> Projects.crossingRefusedElsewhere
            CrossingCards.Verdict.MIXED -> Projects.crossingAnsweredElsewhere
        }), verdict)
        val time = listOfNotNull(batch.decidedAt, pressedAt?.toString()).firstNotNullOfOrNull { OwnerReview.receiptTime(it, now, zone) }
        val name = reader?.decidedBy(batch.decidedBy, l10n)
        val outcome = if (name != null && time != null) t(when (verdict) {
            CrossingCards.Verdict.APPROVED -> Projects.criteriaDecisionApprovedByMember
            CrossingCards.Verdict.REFUSED -> Projects.criteriaDecisionRefusedByMember
            CrossingCards.Verdict.MIXED -> Projects.crossingAnsweredByMember
        }, "name" to name, "time" to time) else if (name != null) t(when (verdict) {
            CrossingCards.Verdict.APPROVED -> Projects.crossingApprovedByMemberUntimed
            CrossingCards.Verdict.REFUSED -> Projects.crossingRefusedByMemberUntimed
            CrossingCards.Verdict.MIXED -> Projects.crossingAnsweredByMemberUntimed
        }, "name" to name) else if (time != null) t(when (verdict) {
            CrossingCards.Verdict.APPROVED -> Projects.criteriaDecisionApprovedByYou
            CrossingCards.Verdict.REFUSED -> Projects.criteriaDecisionRefusedByYou
            CrossingCards.Verdict.MIXED -> Projects.crossingAnsweredByYou
        }, "time" to time) else t(when (verdict) {
            CrossingCards.Verdict.APPROVED -> Projects.crossingApprovedByYouUntimed
            CrossingCards.Verdict.REFUSED -> Projects.crossingRefusedByYouUntimed
            CrossingCards.Verdict.MIXED -> Projects.crossingAnsweredByYouUntimed
        })
        return CrossingReceipt(decisionRecorded, outcome, verdict)
    }
}

/**
 * [CrossingCardsWords] in English, and the rules with no words in them: Cross-project requests (moves, filings, dependencies) as a
 * decision card in the conversation that coordinates their target project, the same family as the criteria decision ("Weaken this
 * ruler?": compact card → review → receipt). The rows are the project page's ([ProjectCrossings]); this groups them into cards. Held
 * to the shared spec of task 34vT0PEhdlq1lILqsg2WG, which the web and iOS cards follow too.
 */
object CrossingCards : CrossingCardsWords(OrbitL10n(UiLanguage.EN)) {
    enum class Verdict { APPROVED, REFUSED, MIXED }
    /** Who answered a batch, as this process knows it. */
    enum class Answerer { HERE, ELSEWHERE }

    /** ISO instants by time where they parse, as strings where they don't. */
    internal val byTime = Comparator<String> { a, b ->
        val x = runCatching { Instant.parse(a) }.getOrNull(); val y = runCatching { Instant.parse(b) }.getOrNull()
        if (x != null && y != null) x.compareTo(y) else a.compareTo(b)
    }

    /** The rows that ask [projectId], as cards, oldest first: by source project and kind, a row joining the batch before it while that
     * batch was still open when the row was asked (a member unanswered then, or answered after it). */
    fun batches(rows: List<JsonObject>, projectId: String): List<CrossingBatch> {
        val asked = rows.filter { ObjectId.same(it.text("toProjectId"), projectId) || ObjectId.same(it.text("toProjectPublicId"), projectId) }
        // A move batch is answered through the session's batch door, which takes one asker's moves out of one project into another:
        // grouping moves by asker as well keeps one card one answer (iOS `CrossingBatches.batches`).
        return asked.groupBy { Triple(ObjectId.canonical(it.text("fromProjectId").orEmpty()) ?: it.text("fromProjectId"), it.text("kind"), asker(it)) }.values.flatMap { group ->
            val batches = mutableListOf<MutableList<JsonObject>>()
            group.sortedWith(compareBy(byTime) { it.text("requestedAt").orEmpty() }).forEach { row ->
                val at = row.text("requestedAt").orEmpty()
                val open = batches.lastOrNull()?.any { member -> member.text("decidedAt").let { it == null || byTime.compare(it, at) > 0 } } == true
                if (open) batches.last() += row else batches += mutableListOf(row)
            }
            batches.map { CrossingBatch(it) }
        }.sortedWith(compareBy(byTime) { it.moment.orEmpty() })
    }

    /** Who asked a move, as one id however it is spelled; null for every other kind. */
    private fun asker(row: JsonObject): String? = if (row.text("kind") != ProjectCrossings.moveKind) null else
        (row.obj("requestedBySession")?.text("id") ?: row.text("requestedBySessionId"))?.let { ObjectId.canonical(it) ?: it }

    /** The same card for a batch a session is served directly (`GET /sessions/:id/task-moves`): the moves it asked for, or the moves
     * into a project it coordinates. Its id is the first row's door, as the project read spells the same batch, so a session at both
     * ends draws ONE card. Null for a read with no moves, and for anything that is not a move (iOS `CrossingBatches.batch(from:)`). */
    fun batch(read: JsonObject): CrossingBatch? {
        val rows = ProjectCrossings.rows(read["moves"] ?: JsonNull)?.takeIf { it.isNotEmpty() } ?: return null
        if (rows.any { it.text("kind") != ProjectCrossings.moveKind }) return null
        return CrossingBatch(rows.sortedWith(compareBy(byTime) { it.text("requestedAt").orEmpty() }),
            inTarget = "TARGET_COORDINATOR" in read.strings("drawnAs"))
    }

    /** The cards a conversation draws, oldest first: the crossings into the project it coordinates ([project]), and the move batches
     * the session read serves ([session]). A batch both reads serve is one card, the project read's: same id, or the same waiting rows
     * in a card the project read grouped from an earlier first row (iOS `ConsoleModel.crossingBatches`). */
    fun merged(project: List<CrossingBatch>, session: List<CrossingBatch>): List<CrossingBatch> {
        val seen = project.map { it.id }.toSet()
        val drawn = project.flatMap { batch -> batch.pending.map(ProjectCrossings::doorId) }.toSet()
        val extra = session.filter { batch -> batch.id !in seen && (batch.pending.isEmpty() || !batch.pending.map(ProjectCrossings::doorId).all(drawn::contains)) }
        return (project + extra).sortedWith(compareBy(byTime) { it.moment.orEmpty() })
    }

    /** The subject a row names: a move's or a dependency's task as it reads now, a filing's title. */
    fun subject(row: JsonObject) = if (row.text("kind") == "FILE_TASK") row.text("title").orEmpty() else ProjectCrossings.subjectTitle(row)

    /** Whether a batch's rows name their own state: while it asks, or once it was answered both ways. */
    fun showsRowStates(batch: CrossingBatch) = batch.verdict == null || batch.verdict == Verdict.MIXED

    /** Each distinct reason once, quoted. */
    fun reasons(batch: CrossingBatch) = batch.rows.mapNotNull { it.text("reason")?.trim()?.takeIf(String::isNotEmpty) }.distinct().map { "“$it”" }

    /** "Show 5 more" past the first three rows. */
    const val shownRows = 3

    /** The ONE body a move batch's Approve or Refuse sends to `POST /sessions/:id/task-moves/decision`: every move still waiting, each
     * with the crossing key the card read. The server writes nothing if any key names another crossing. */
    fun moveRequest(batch: CrossingBatch, approve: Boolean) = buildJsonObject {
        put("decision", if (approve) "APPROVE" else "DENY")
        putJsonArray("moves") { batch.pending.forEach { row -> addJsonObject {
            put("handoffId", ProjectCrossings.doorId(row)); put("crossingKey", row.text("crossingKey").orEmpty())
        } } }
    }

    /** One body per row still waiting, each with its own crossing key: what Approve or Refuse sends. */
    fun requests(batch: CrossingBatch, approve: Boolean) = batch.pending.map { ProjectCrossings.doorId(it) to ProjectCrossings.request(it, approve) }

    /** Who answered: this process when it pressed; another end when it saw the batch waiting and did not press; otherwise the owner,
     * who alone can answer — read back as history. */
    fun answerer(seenLive: Boolean, pressed: Boolean) = if (seenLive && !pressed) Answerer.ELSEWHERE else Answerer.HERE

    /** Place crossing batches strictly by server-projected `crossing_batch` markers (`afterSeq`). */
    fun place(
        rowFirstSeqs: List<Long>,
        markers: List<io.orbitd.android.core.realtime.TimelineMarker>,
        batches: List<CrossingBatch>,
        hasOlder: Boolean = false,
        rowContains: ((Int, Long) -> Boolean)? = null,
        liveTailSeq: Long? = null,
        liveTailIds: Set<String> = emptySet(),
    ): Map<Int, List<CrossingBatch>> {
        val index = io.orbitd.android.core.realtime.TimelineMarkerIndex(markers)
        val grouped = linkedMapOf<Int, MutableList<Pair<io.orbitd.android.core.realtime.TimelineMarker?, CrossingBatch>>>()
        batches.forEach { batch ->
            val marker = index.find(io.orbitd.android.core.realtime.TimelineMarkerKind.CROSSING_BATCH, batch.id)
            val placement = marker?.afterSeq ?: if (batch.id in liveTailIds && liveTailSeq != null) {
                if (liveTailSeq > 0L) io.orbitd.android.core.realtime.TimelineMarkerPlacement.Seq(liveTailSeq)
                else io.orbitd.android.core.realtime.TimelineMarkerPlacement.Head
            } else null
            val slot = placement?.let { io.orbitd.android.core.cards.SessionCardPlacement.resolveSlot(it, rowFirstSeqs, hasOlder, rowContains) }
                ?: return@forEach
            grouped.getOrPut(slot) { mutableListOf() } += marker to batch
        }
        return grouped.mapValues { (_, list) ->
            list.sortedWith { a, b ->
                val ma = a.first; val mb = b.first
                when {
                    ma != null && mb != null -> io.orbitd.android.core.realtime.TimelineMarker.compare(ma, mb)
                    ma != null -> -1
                    mb != null -> 1
                    else -> 0
                }
            }.map { it.second }
        }
    }
}

package io.orbitd.android.directory

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.orbitd.android.core.cards.*
import io.orbitd.android.projects.LandingLine
import io.orbitd.android.projects.ProjectApi
import io.orbitd.android.projects.ProjectDoc
import io.orbitd.android.projects.ProjectPage
import io.orbitd.android.projects.failureReason
import java.time.Instant
import java.time.ZoneId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.serialization.json.JsonObject

/** What the project's sessions page draws under its progress card about main (OrbitKit `ProjectMergeCard`): the candidate's own card
 * while it asks, merges or is blocked, and the merge check's live line before any of that. Nothing at all when none applies. */
object ProjectMergeCard {
    enum class Shape {
        /** The merge check is running on the combined tree; nobody is being asked anything yet. */
        CHECKING, ASKING, MERGING, BLOCKED
    }

    /** The two job kinds that are about main. Their live line belongs to the merge card; a task landing on the project branch is the
     * landing card's. */
    val mergeJobKinds = setOf("CHECK_PROMOTION", "LAND_PROMOTION")

    fun isMergeJob(inFlight: JsonObject?) = inFlight?.text("kind") in mergeJobKinds

    fun shape(promotion: JsonObject?, integration: JsonObject?): Shape? = when (PromotionCards.stage(promotion)) {
        PromotionStage.ASKING_YOU -> Shape.ASKING
        PromotionStage.MERGING -> Shape.MERGING
        PromotionStage.BLOCKED -> Shape.BLOCKED
        PromotionStage.MERGED, null -> if (isMergeJob(integration?.obj("inFlight"))) Shape.CHECKING else null
    }

    /** The merge job's live line, for the merge card — null when the job in flight is not one. */
    fun mergeLandingLine(view: JsonObject, now: Instant, updatedAt: Instant?, refreshFailed: Boolean): LandingLine? =
        if (isMergeJob(view.obj("inFlight"))) ProjectPage.landingLine(view, now, updatedAt, refreshFailed) else null

    /** The merge job in flight, if one is — the round's job, for the timed-out card's doors and its detail. */
    fun mergeJob(view: JsonObject?): JsonObject? = view?.let { ProjectPage.inFlightJobs(it) }.orEmpty().firstOrNull { it.text("kind") in mergeJobKinds }

    /** The word the blocked card and the review print before [blockedByLine]'s sentence (OrbitKit `PromotionCards.blockedByLabel`). */
    const val blockedByLabel = "Blocked by"

    /** Who is in front of a blocked merge, when the project's own line is busy (OrbitKit `PromotionCards.blockedByLine`, web's
     * `promotionBlockedBy`): the landing among the project's current ones (`integration.landTasks`) that is queued or running on the
     * branch the candidate merges from or into, and the server's own sentence about what holds THAT one — "“<task>” is landing on the
     * project line · queued · <blockingReason.summary>". Null when the line is doing nothing on those branches, or the read has no
     * landings to name: a card with nothing to name says nothing rather than inventing a step. */
    fun blockedByLine(view: JsonObject, integration: JsonObject?): String? {
        val same = { a: String?, b: String? -> a != null && b != null && PromotionCards.shortRef(a) == PromotionCards.shortRef(b) }
        val (holding, job) = integration?.objects("landTasks").orEmpty().firstNotNullOfOrNull { landing ->
            landing.obj("integration")?.obj("landTask")?.takeIf { job ->
                job.text("state") in setOf("QUEUED", "RUNNING") &&
                    (same(job.text("targetRef"), view.text("sourceRef")) || same(job.text("targetRef"), view.text("upstreamRef")))
            }?.let { landing to it }
        } ?: return null
        // The step in the same words as the landing line, a sync named by the branch the candidate merges into.
        val state = if (job.text("state") == "RUNNING") ProjectPage.phaseWords(PromotionCards.mainBranch(view))[job.text("phase")] ?: "running" else "queued"
        return listOfNotNull("“${holding.text("taskTitle").orEmpty()}” is landing on the project line", state,
            job.obj("blockingReason")?.text("summary")?.takeIf { it.isNotEmpty() }).joinToString(" · ")
    }
}

/** One recency section of a project's sessions page: its member sessions (OrbitKit `ProjectTimelineSection`). The merges into main the
 * project has made are not on this timeline any more: they are rows of the project's Landings window, which the page's Landings row
 * opens (owner 2026-10-27, contract §2.9 LS6 and §3.6, revision 28). */
data class ProjectTimelineSection(val id: String, val title: String, val sessions: List<DirectorySession>)

object ProjectTimeline {
    /** The buckets and their titles are the list's own, without Pinned: the project's page has none. Each is placed and ordered by
     * listedAt (createdAt when null), then createdAt, then id, as the rows' times read (contracts/session-list-order.fixtures.json). */
    fun sections(sessions: List<DirectorySession>, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault()): List<ProjectTimelineSection> {
        val today = now.atZone(zone).toLocalDate()
        val buckets = List(recencyTitles.size) { mutableListOf<DirectorySession>() }
        val created = { s: DirectorySession -> runCatching { Instant.parse(s.createdAt) }.getOrNull() ?: Instant.MIN }
        val ordered = sessions.sortedWith(compareByDescending<DirectorySession> { it.listedInstant() ?: Instant.MIN }
            .thenByDescending(created).thenBy { it.id })
        for (session in ordered) buckets[recencyBucket(session.listedInstant(), today, zone)] += session
        return buckets.mapIndexedNotNull { i, rows -> if (rows.isEmpty()) null else ProjectTimelineSection("time:$i", recencyTitles[i], rows) }
    }
}

/** Refresh the facts shown alongside the current merge candidate. */
object ProjectMergePolls {
    data class Due(val items: Boolean, val criteria: Boolean)

    fun due(force: Boolean, moved: Boolean, stage: PromotionStage?, now: Instant, itemsReadAt: Instant?,
        criteriaReadAt: Instant?): Due {
        fun older(at: Instant?, seconds: Long) = at == null || now.toEpochMilli() - at.toEpochMilli() > seconds * 1_000
        return Due(
            items = force || (stage == PromotionStage.BLOCKED && (moved || older(itemsReadAt, 20))),
            criteria = stage == PromotionStage.ASKING_YOU && (force || older(criteriaReadAt, 60)))
    }
}

@Stable
class ProjectMergeModel(private val api: ProjectApi, val projectId: String, private val clock: () -> Instant = Instant::now) {
    /** The candidate on offer, or null while the project is asking nothing. */
    var current by mutableStateOf<JsonObject?>(null); private set
    /** The project's open items, or null until read: a blocked candidate's holder is one of them. */
    var openItems by mutableStateOf<JsonObject?>(null); private set
    private var criteria by mutableStateOf<List<JsonObject>>(emptyList())
    private var itemsReadAt: Instant? = null
    private var criteriaReadAt: Instant? = null
    /** Bumped by every read and press, so an older poll that lands after a press cannot put back the state the press moved the
     * candidate out of. */
    private var generation = 0

    /** Null until the criteria have been read — "0 of 0 met" would be a claim nobody checked. */
    val criteriaMet: Pair<Int, Int>? get() = criteria.takeIf { it.isNotEmpty() }?.let { items -> items.count { ProjectDoc.satisfied(it) == true } to items.size }
    /** The candidate a review was opened on, while it is still the one on offer. */
    fun standing(promotionId: String): JsonObject? = current?.takeIf { it.text("promotionId") == promotionId }

    suspend fun load(force: Boolean = false) {
        val mine = ++generation
        val before = current
        try {
            val read = api.currentPromotion(projectId)
            if (mine != generation) return
            current = read
        } catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { if (mine != generation) return }
        val moved = before?.text("promotionId") != current?.text("promotionId") || before?.text("state") != current?.text("state")
        val due = ProjectMergePolls.due(force, moved, PromotionCards.stage(current), clock(), itemsReadAt, criteriaReadAt)
        suspend fun <T> attempt(read: suspend () -> T): T? = try { read() } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { null }
        coroutineScope {
            val itemsRead = if (due.items) async { attempt { api.openItems(projectId) } } else null
            val criteriaRead = if (due.criteria) async { attempt { api.document(projectId) } } else null
            itemsRead?.await()?.let { if (mine == generation) { openItems = it; itemsReadAt = clock() } }
            criteriaRead?.await()?.let { if (mine == generation) {
                criteria = it.objects("acceptanceCriteriaItems")
                criteriaReadAt = clock()
            } }
        }
    }

    /** M-T4: merge it, with the candidate's own source SHA. */
    suspend fun confirm(view: JsonObject): String? = press("That merge was not confirmed") {
        api.confirmPromotion(projectId, view.text("promotionId").orEmpty(), checkNotNull(view.text("sourceSha")) { "The card is incomplete. Refresh it" })
    }
    /** M-T5: not now. */
    suspend fun decline(view: JsonObject): String? = press("That was not recorded") { api.declinePromotion(projectId, view.text("promotionId").orEmpty()) }
    /** M-T10: call it back, while its job has not reached the push. */
    suspend fun cancel(view: JsonObject): String? = press("That merge was not called back") { api.cancelPromotion(projectId, view.text("promotionId").orEmpty()) }

    /** The door's answer is the candidate's new state, drawn at once; then everything the card is drawn from is read again. The failure
     * is returned for the card or the review to show where the press was made. */
    private suspend fun press(failure: String, door: suspend () -> JsonObject?): String? {
        generation++
        var refused: String? = null
        try { door()?.let { current = it } }
        catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) { refused = "$failure — ${failureReason(error).trimEnd('.')}." }
        load(force = true)
        return refused
    }
}

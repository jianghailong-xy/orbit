package io.orbitd.android.directory

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.orbitd.android.core.cards.*
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.landing.LandingDeclineKind
import io.orbitd.android.core.landing.ProjectLandingCandidate
import io.orbitd.android.core.landing.ProjectLandingPolicy
import io.orbitd.android.core.landing.ProjectListActiveCandidate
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
    fun mergeLandingLine(view: JsonObject, now: Instant, updatedAt: Instant?, refreshFailed: Boolean, l10n: OrbitL10n = MERGE_ENGLISH): LandingLine? =
        if (isMergeJob(view.obj("inFlight"))) ProjectPage.landingLine(view, now, updatedAt, refreshFailed, l10n) else null

    /** The merge job in flight, if one is — the round's job, for the timed-out card's doors and its detail. */
    fun mergeJob(view: JsonObject?): JsonObject? = view?.let { ProjectPage.inFlightJobs(it) }.orEmpty().firstOrNull { it.text("kind") in mergeJobKinds }

    /** The word the blocked card and the review print before [blockedByLine]'s sentence (OrbitKit `PromotionCards.blockedByLabel`). */
    val blockedByLabel get() = blockedByLabel(MERGE_ENGLISH)
    fun blockedByLabel(l10n: OrbitL10n) = l10n.t(Projects.mergeBlockedBy)

    /** Who is in front of a blocked merge, when the project's own line is busy (OrbitKit `PromotionCards.blockedByLine`, web's
     * `promotionBlockedBy`): the landing among the project's current ones (`integration.landTasks`) that is queued or running on the
     * branch the candidate merges from or into, and the server's own sentence about what holds THAT one — "“<task>” is landing on the
     * project line · queued · <blockingReason.summary>". Null when the line is doing nothing on those branches, or the read has no
     * landings to name: a card with nothing to name says nothing rather than inventing a step. */
    fun blockedByLine(view: JsonObject, integration: JsonObject?, l10n: OrbitL10n = MERGE_ENGLISH): String? {
        val same = { a: String?, b: String? -> a != null && b != null && PromotionCards.shortRef(a) == PromotionCards.shortRef(b) }
        val (holding, job) = integration?.objects("landTasks").orEmpty().firstNotNullOfOrNull { landing ->
            landing.obj("integration")?.obj("landTask")?.takeIf { job ->
                job.text("state") in setOf("QUEUED", "RUNNING") &&
                    (same(job.text("targetRef"), view.text("sourceRef")) || same(job.text("targetRef"), view.text("upstreamRef")))
            }?.let { landing to it }
        } ?: return null
        // The step in the same words as the landing line, a sync named by the branch the candidate merges into.
        val state = if (job.text("state") == "RUNNING") ProjectPage.phaseWords(PromotionCards.mainBranch(view), l10n)[job.text("phase")]
            ?: l10n.t(Projects.mergeInFrontRunning) else l10n.t(Projects.mergeInFrontQueued)
        return listOfNotNull(l10n.t(Projects.mergeInFrontLanding, mapOf("task" to holding.text("taskTitle").orEmpty())), state,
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

private val MERGE_ENGLISH = OrbitL10n(UiLanguage.EN)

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

/**
 * Single-slot Project Merge precedence (Agent-First Landing Visibility Phase 2):
 *  1. Active (non-terminal) Agent-First Landing candidate -> [ActiveCandidate]
 *  2. Sealed Landing Policy (`landingPolicy?.isConfirmed == true`) with no active candidate -> [None]
 *     (zero chrome when settled, and skip legacy `/promotions/current` polling)
 *  3. Legacy project (no sealed Landing Policy) -> [Legacy] when legacy merge card applies, else [None]
 *
 * Settled/terminal candidates (`LANDED`, `FAILED`, `CONFLICT`, `DECLINED`, `CANCELLED`, `SUPERSEDED`)
 * are never rendered in the project merge slot.
 */
sealed interface ProjectMergeSlot {
    data class ActiveCandidate(val candidate: ProjectLandingCandidate) : ProjectMergeSlot
    data class Legacy(val shape: ProjectMergeCard.Shape) : ProjectMergeSlot
    data object None : ProjectMergeSlot
}

object ProjectMergeTakeover {
    fun resolve(
        candidates: List<ProjectLandingCandidate>,
        landingPolicy: ProjectLandingPolicy?,
        promotion: JsonObject?,
        integration: JsonObject?,
    ): ProjectMergeSlot {
        val active = candidates.firstOrNull { !it.isTerminal }
        if (active != null) return ProjectMergeSlot.ActiveCandidate(active)
        if (landingPolicy?.isConfirmed == true) return ProjectMergeSlot.None
        val legacyShape = ProjectMergeCard.shape(promotion, integration)
        return if (legacyShape != null) ProjectMergeSlot.Legacy(legacyShape) else ProjectMergeSlot.None
    }

    /** Whether legacy `/promotions/current` (legacy `/merge`) polling must be skipped. */
    fun skipLegacyMergePolling(landingPolicy: ProjectLandingPolicy?): Boolean =
        landingPolicy?.isConfirmed == true

    /** Whether the page should poll `GET /projects/:id/landings?state=active` every 4s. */
    fun shouldFastPoll(integration: JsonObject?, activeCandidate: ProjectLandingCandidate? = null): Boolean =
        activeCandidate?.let { !it.isTerminal } == true ||
            ProjectListActiveCandidate.fromIntegration(integration)?.let { !it.isTerminal } == true ||
            (integration?.number("activeJobCount") ?: 0) > 0 ||
            ProjectPage.landingInFlight(integration)
}

@Stable
class ProjectMergeModel(private val api: ProjectApi, val projectId: String, private val clock: () -> Instant = Instant::now) {
    /** The reader's language, which a refused press is said in; the views keep it current. */
    var l10n: OrbitL10n = MERGE_ENGLISH
    /** The active (non-terminal) Agent-First Landing candidate, or null when settled. */
    var activeCandidate by mutableStateOf<ProjectLandingCandidate?>(null); private set
    /** The project's landing policy summary returned by `GET /projects/:id/landings?state=active`. */
    var landingPolicy by mutableStateOf<ProjectLandingPolicy?>(null); private set
    /** The legacy candidate on offer, or null while the project is asking nothing. */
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
            val landings = api.landings(projectId, state = "active")
            if (mine != generation) return
            landingPolicy = landings.landingPolicy
            activeCandidate = landings.activeCandidate
        } catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { if (mine != generation) return }
        if (activeCandidate != null || ProjectMergeTakeover.skipLegacyMergePolling(landingPolicy)) {
            current = null
            return
        }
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

    /** Agent-First Landing owner approval with strict CAS (`candidateTreeSha` + `policyRevision`). */
    suspend fun approveCandidate(candidate: ProjectLandingCandidate): String? = pressCandidate {
        api.approveLandingCandidate(projectId, candidate.id, candidate.candidateTreeSha.orEmpty(), candidate.policyRevision)
    }

    /** Agent-First Landing owner decline (`Decline…`), with the kind the owner picked. */
    suspend fun declineCandidate(candidate: ProjectLandingCandidate, kind: LandingDeclineKind, reason: String): String? = pressCandidate {
        api.declineLandingCandidate(projectId, candidate.id, reason, kind)
    }

    /** E2's "It's safe · let agents continue": clears the injection flag and hands the work back to agents. */
    suspend fun clearInjectionCandidate(candidate: ProjectLandingCandidate): String? = pressCandidate {
        api.clearInjectionLandingCandidate(projectId, candidate.id)
    }

    /** Agent-First Landing owner cancel of an in-flight candidate. */
    suspend fun cancelCandidate(candidate: ProjectLandingCandidate): String? = pressCandidate {
        api.cancelLandingCandidate(projectId, candidate.id)
    }

    private suspend fun pressCandidate(door: suspend () -> ProjectLandingCandidate?): String? {
        generation++
        var refused: String? = null
        try {
            val updated = door()
            if (updated != null) activeCandidate = updated.takeUnless { it.isTerminal }
        } catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) { refused = failureReason(error, l10n) }
        load(force = true)
        return refused
    }

    /** M-T4: merge it, with the candidate's own source SHA. */
    suspend fun confirm(view: JsonObject): String? = press(Projects.mergeNotConfirmedWhy) {
        api.confirmPromotion(projectId, view.text("promotionId").orEmpty(), checkNotNull(view.text("sourceSha")) { "The card is incomplete. Refresh it" })
    }
    /** M-T5: not now. */
    suspend fun decline(view: JsonObject): String? = press(Projects.mergeNotRecordedWhy) { api.declinePromotion(projectId, view.text("promotionId").orEmpty()) }
    /** M-T10: call it back, while its job has not reached the push. */
    suspend fun cancel(view: JsonObject): String? = press(Projects.mergeNotCalledBackWhy) { api.cancelPromotion(projectId, view.text("promotionId").orEmpty()) }

    /** The door's answer is the candidate's new state, drawn at once; then everything the card is drawn from is read again. The failure
     * is returned for the card or the review to show where the press was made. */
    private suspend fun press(failureKey: String, door: suspend () -> JsonObject?): String? {
        generation++
        var refused: String? = null
        try { door()?.let { current = it } }
        catch (cancel: CancellationException) { throw cancel }
        catch (error: Exception) { refused = l10n.t(failureKey, mapOf("reason" to failureReason(error, l10n).trimEnd('.'))) }
        load(force = true)
        return refused
    }
}

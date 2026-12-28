package io.orbitd.android.reader

import io.orbitd.android.core.cards.*
import io.orbitd.android.core.landing.ProjectLandingCandidate
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import kotlinx.serialization.json.JsonObject

// A LANDING session's read (contract §2.9 LS6): what `GET /sessions/:id`'s landing view carries, decoded for the two places that
// still read one — the session destination, which tells a landing from a conversation, and the author's fix card, which reads
// the landing's record for its `Landing <sha> again` line. The landing page and the Landings window that drew the rest went with
// web 3a432a788b and Swift 19079501ce.

/**
 * The merge card's words for a timed-out merge job (board v4 04 c5/c6, revision 16), in the reader's language: the catalog keys the
 * web's `projectMerge.ts` / `landingSession.ts` and OrbitKit's `PromotionCards` (App/OwnerItemCards.swift) draw.
 * LandingSessionCopyParityTest holds every key to both.
 */
open class LandingSessionWords(val l10n: OrbitL10n) {
    val ABANDON get() = l10n.t(Projects.mergeAbandon)
    val RERUN_THE_CHECK get() = l10n.t(Projects.mergeRerunCheck)
    /** What the merge card's Re-run the check records as its reason: the owner route requires one (`RetryIntegrationDto.reason`)
     *  (web's `RERUN_CHECK_REASON`, Swift's `rerunCheckReason`). The server keeps it, so it stays English. */
    val RERUN_CHECK_REASON = "Re-run the timed-out check from the merge card."
    val ABANDON_FAILED get() = l10n.t(Projects.landingPageAbandonFailed)
    val RERUN_FAILED get() = l10n.t(Projects.landingPageRerunFailed)

    /** A door that did not go through, under the card: "Re-run failed — <why>." */
    fun rerunFailed(reason: String) = l10n.t(Projects.mergeRerunFailedWhy, mapOf("reason" to reason.trimEnd('.')))
    fun abandonFailed(reason: String) = l10n.t(Projects.mergeAbandonFailedWhy, mapOf("reason" to reason.trimEnd('.')))

    /** The others beside the merge job, when the card does not list them: `+1 job queued` (web `moreJobsQueued`). */
    fun moreJobsQueued(count: Int): String? {
        val others = count - 1
        if (others <= 0) return null
        return l10n.t(Projects.mergeMoreJobsQueued, mapOf("count" to others))
    }
}

/** [LandingSessionWords] in English. */
object LandingSessionCopy : LandingSessionWords(OrbitL10n(UiLanguage.EN))

/** The check a v2 claim is running, as the landing view carries it (the project integration read's `ProjectIntegrationCheck`). */
data class LandingAttemptCheck(val name: String?, val index: Int, val count: Int, val budgetSeconds: Int, val startedAt: String?)

/** The landing's newest attempt, whatever its state (`SessionLandingAttempt`). */
data class LandingAttempt(
    val jobId: String,
    val kind: String,
    val state: String,
    val generation: Int,
    val phase: String?,
    val round: Int?,
    val step: String?,
    val claim: Int,
    val runnerName: String?,
    val sourceSessionId: String?,
    val targetRef: String,
    val startedAt: String,
    val heartbeatAt: String?,
    val outputMovedAt: String?,
    val progressProtocol: String?,
    val check: LandingAttemptCheck?,
    val liveness: String?,
    val timedOut: Boolean,
    val limitSeconds: Int?,
    val retryable: Boolean,
    val pushBoundaryPassed: Boolean,
    /** Why a queued attempt waits, in the server's own sentence (the view's `blockingReason.summary`). */
    val blockingSummary: String?,
)

/** One line of the server-written timeline (`IntegrationTimelineEntry`); [text] is the whole sentence, [data] the
 *  structured fields it was written from (a check's exit codes, a result's state). */
data class LandingEntry(val kind: String, val at: String, val claim: Int, val round: Int?, val checkName: String?, val checkIndex: Int?,
    val phase: String?, val reason: String?, val text: String, val data: JsonObject? = null)
data class LandingSection(val title: String, val jobId: String, val kind: String, val generation: Int, val state: String,
    val entries: List<LandingEntry>)
data class LandingFact(val kind: String, val text: String)
data class LandingTimeline(val sections: List<LandingSection>, val facts: List<LandingFact>, val truncated: Boolean)

/** One finished check's result, as the runner reports it (`LandingCheckResult`). */
data class LandingCheckResult(val name: String?, val exitCode: Int?, val expectedExitCode: Int?, val timedOut: Boolean, val durationMs: Int?, val scope: String? = null,
    /** GitHub's name for a required check that failed on the pull request (`name == "GITHUB_CHECK"`). */
    val command: String? = null) {
    /** No timeout, and the exit code the command declared (or none reported). */
    val passed: Boolean get() = !timedOut && (exitCode == null || exitCode == expectedExitCode)
}

/** `GET /sessions/:id`'s landing view (`SessionLandingView`). Optional slots an older server omits read null/empty. */
data class LandingView(
    val sessionId: String,
    val projectId: String,
    val subject: String,
    val taskId: String?,
    val promotionId: String?,
    val episode: Int,
    val openedAt: String,
    val settledAt: String?,
    val settledAs: String?,
    val checks: List<LandingCheckResult>,
    val currentAttempt: LandingAttempt?,
    val timeline: LandingTimeline?,
    /** The pull request the landing waits on or ended in (design §8); null without one and from a server that predates it. */
    val pullRequest: JsonObject? = null,
    /** Candidate details when `subject == "CANDIDATE"` (Agent-First Landing §10.2). */
    val candidate: ProjectLandingCandidate? = null,
)

object LandingSessionModel {
    /** Whether a `GET /sessions/:id` answer is a landing's (LS6): the detail's own `sessionKind`, never a list row's `kind`. */
    fun isLanding(detail: JsonObject?) = detail?.text("sessionKind") == "LANDING"

    /** The landing view a session detail carries — present on a landing, absent on a conversation and an older server. */
    fun view(detail: JsonObject?): LandingView? = detail?.obj("landing")?.let(::read)

    /** One attempt, from the view's `currentAttempt` or an integration read's `inFlightJobs` entry (the same names): every field an
     *  older server — or the job's shorter shape — omits reads as the fact it did not send. */
    private fun attempt(a: JsonObject) = LandingAttempt(
        jobId = a.text("jobId").orEmpty(), kind = a.text("kind").orEmpty(), state = a.text("state").orEmpty(),
        generation = a.number("generation") ?: 1, phase = a.text("phase"), round = a.number("round"), step = a.text("step"),
        claim = a.number("claim") ?: 0, runnerName = a.text("runnerName"), sourceSessionId = a.text("sourceSessionId"),
        targetRef = a.text("targetRef").orEmpty(), startedAt = a.text("startedAt").orEmpty(), heartbeatAt = a.text("heartbeatAt"),
        outputMovedAt = a.text("outputMovedAt"), progressProtocol = a.text("progressProtocol"),
        check = a.obj("check")?.let { c -> LandingAttemptCheck(c.text("name"), c.number("index") ?: 1, c.number("count") ?: 1,
            c.number("budgetSeconds") ?: 0, c.text("startedAt")) },
        liveness = a.text("liveness"), timedOut = a.flag("timedOut"), limitSeconds = a.number("limitSeconds"),
        retryable = a.flag("retryable"), pushBoundaryPassed = a.flag("pushBoundaryPassed"),
        blockingSummary = a.obj("blockingReason")?.text("summary")?.takeIf { it.isNotEmpty() },
    )

    /** Decode the landing view. The timeline and its slots are optional (a server that predates them), and every attempt
     *  field an older server omits reads as the fact it did not send. */
    fun read(json: JsonObject): LandingView {
        val attempt = json.obj("currentAttempt")?.let(::attempt)
        val timeline = json.obj("timeline")?.let { t ->
            LandingTimeline(
                sections = t.objects("sections").map { s ->
                    LandingSection(s.text("title").orEmpty(), s.text("jobId").orEmpty(), s.text("kind").orEmpty(),
                        s.number("generation") ?: 1, s.text("state").orEmpty(), s.objects("entries").map { e ->
                            LandingEntry(e.text("kind").orEmpty(), e.text("at").orEmpty(), e.number("claim") ?: 0, e.number("round"),
                                e.obj("check")?.text("name"), e.obj("check")?.number("index"), e.text("phase"), e.text("reason"),
                                e.text("text").orEmpty(), e.obj("data"))
                        })
                },
                facts = t.objects("facts").map { LandingFact(it.text("kind").orEmpty(), it.text("text").orEmpty()) },
                truncated = t.flag("truncated"),
            )
        }
        return LandingView(
            sessionId = json.text("sessionId").orEmpty(), projectId = json.text("projectId").orEmpty(),
            subject = json.text("subject").orEmpty(), taskId = json.text("taskId"), promotionId = json.text("promotionId"),
            episode = json.number("episode") ?: 1, openedAt = json.text("openedAt").orEmpty(), settledAt = json.text("settledAt"),
            settledAs = json.text("settledAs"),
            checks = json.objects("checks").map {
                LandingCheckResult(it.text("name"), it.number("exitCode"), it.number("expectedExitCode"), it.flag("timedOut"), it.number("durationMs"), it.text("scope"), it.text("command"))
            },
            currentAttempt = attempt, timeline = timeline, pullRequest = json.obj("pullRequest"),
            candidate = ProjectLandingCandidate.decode(json.obj("candidate")),
        )
    }
}

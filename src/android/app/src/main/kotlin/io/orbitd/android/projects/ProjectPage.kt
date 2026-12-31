package io.orbitd.android.projects

import io.orbitd.android.core.cards.*
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.landing.*
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.teams.TeamAccounts
import io.orbitd.android.directory.ProjectMergeCard
import kotlinx.serialization.json.*
import java.time.Instant
import java.time.ZoneId
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

// OrbitKit's project page rules and words (App/ProjectPage.swift, ProjectPageSections.swift,
// ProjectRunSettings.swift, StartProject.swift, ShareMarkdown.swift), ported as pure functions over
// the server's JSON. ProjectPageTest holds them to the Swift cases and sources.

/** English, the words every function below says when no language is passed. */
private val en = OrbitL10n(UiLanguage.EN)
private fun seconds(from: Instant, to: Instant) = (to.toEpochMilli() - from.toEpochMilli()) / 1000.0

/** The project document's reads that every section shares (`ProjectDocument`). */
object ProjectDoc {
    fun taskCount(doc: JsonObject) = doc.obj("_count")?.number("tasks") ?: 0
    /** Read off `startedAt` and nothing else; null when the server did not say. */
    fun started(doc: JsonObject): Boolean? = if (!doc.containsKey("startedAt")) null else doc["startedAt"] !is JsonNull
    fun status(doc: JsonObject) = doc.text("status") ?: "UNKNOWN"
    /** "Not started" before the start, "Completed" for DONE, else the status word. */
    fun statusLabel(doc: JsonObject, l10n: OrbitL10n = en): String = when {
        status(doc) == "OPEN" && started(doc) == false -> l10n.t(Projects.startNotStarted)
        status(doc) == "DONE" -> l10n.t(Common.statusCompleted)
        status(doc) == "OPEN" -> l10n.t(Common.statusOpen)
        status(doc) == "CANCELLED" -> l10n.t(Common.statusCancelled)
        else -> status(doc)
    }
    fun satisfied(criterion: JsonObject): Boolean? = (criterion["satisfied"] as? JsonPrimitive)?.booleanOrNull
}

enum class Glyph { DISC, TRIANGLE, SQUARE, HOURGLASS, CHECK, CROSS, SLASH, SPINNER, BRANCH }
enum class TagTone { NEUTRAL, BRAND, WARNING, DANGER, SUCCESS, VERIFICATION }
data class OverviewCell(val key: String, val label: String, val value: Int, val footnote: String, val glyph: Glyph)
/** §7.2 V6's head facts, once the server sends them (iOS `LandingLiveness`): the current step's clock against its budget — the
 * head's main number, "2m 40s of 60m" — the clauses after the state word, and whether the local clock may advance between reads
 * (LIVE / QUIET, on a read no older than 90 s). */
data class LandingLiveness(val clock: String, val clauses: List<String>, val ticking: Boolean)
/** `timedOut`: the server judged the job's runner silent past its limit — the row says so in the warning ink, a triangle where
 * the ring was, and nothing spins. `wait`: what a claimed job waited for a runner before its clock began, "2m 24s".
 * `liveness`: §7.2 V6's facts, null from a server that does not send them. */
data class LandingLine(val word: String, val what: String?, val running: Boolean, val state: String, val clock: String, val clockLabel: String, val updated: String?,
    val wait: String? = null, val timedOut: Boolean = false, val liveness: LandingLiveness? = null) {
    /** The head's two slots ([ProjectPage.landingHead]), from this line's own facts, in the language the line was made in. */
    val head: LandingHead get() = head()
    fun head(l10n: OrbitL10n = en): LandingHead = ProjectPage.landingHead(state, timedOut, clockLabel, clock, wait, updated, liveness, l10n)
}
/** The two slots under a landing head's title (iOS 3b23aa163, board docs/mocks/project-merge-check-row): `right` is the live clock —
 * or, for a job with no clock left that moves, its state — and `detail` the one line under the title: the state, the wait and the
 * freshness, "checking · waited 1m 20s · updated just now". */
data class LandingHead(val right: String, val isClock: Boolean, val detail: String)
/** One job of the list the landing row opens, drawn as the row itself: `taskId` is what a press opens, `detail` what a timed-out or
 * retried job adds under it, and Retry is offered on the server's `retryable`, never inferred from `timedOut`.
 * `landingSessionId` is the landing this job belongs to (§2.9); `mergeJob` is a round of merging into main, whose row's only way in
 * is "Open landing ›" — the merge card is that round's other way. */
data class LandingJobLine(val jobId: String, val taskId: String?, val line: LandingLine, val detail: String?, val retryable: Boolean,
    val landingSessionId: String? = null, val mergeJob: Boolean = false, val skippable: Boolean = false, val skipCheck: String? = null)
data class Pill(val label: String, val tone: TagTone)
data class Tag(val text: String, val tone: TagTone)
data class TaskGroup(val key: String, val heading: String, val tasks: List<JsonObject>, val settled: Boolean = false)
data class CriterionWork(val state: String, val landing: String?, val landingWarning: String?, val landingFlagged: Boolean, val reasons: List<Reason>) {
    data class Reason(val sentence: String, val heldUpBy: List<HeldUp>)
    data class HeldUp(val taskId: String, val title: String, val action: String)
}
data class BlockerHeadline(val tag: String, val tone: TagTone, val title: String)
data class BlockerDecision(val question: String, val acceptLabel: String, val keepLabel: String)

/** The project page's blocks, in the order the page draws them — the web's Agent-First order
 * (docs/mocks/project-page-agent-first; web 08c5f5b889, 5023ec5e99, b8a274686a, 558d004642):
 * header, folded goal, one-line status overview, coordinator row, open items, promotion card,
 * blockers, crossings, task graph, acceptance criteria, run queue, Details links, integration line,
 * How it runs, instructions, and tasks. */
enum class ProjectPageRow(val key: String) {
    HEADER("header"),
    GOAL("goal"),
    OVERVIEW("overview"),
    COORDINATOR("coordinator"),
    OPEN_ITEMS("open-items"),
    PROMOTION("promotion"),
    BLOCKERS("blockers"),
    CROSSINGS("crossings"),
    GRAPH("task-graph"),
    CRITERIA("acceptance-criteria"),
    RUN_QUEUE("run-queue"),
    DETAILS("details"),
    INTEGRATION_LINE("integration-line"),
    RUN_SETTINGS("run-settings"),
    INSTRUCTIONS("instructions"),
    TASKS("tasks"),
}

object ProjectPageListLogic {
    val rows: List<ProjectPageRow> = ProjectPageRow.entries
}

object ProjectPage {
    // MARK: work overview
    val readyUntilStarted: String get() = en.t(Projects.projectReadyUntilStarted)
    val readyWhilePaused: String get() = en.t(Projects.projectReadyWhilePaused)
    fun reportsIntegrationLanes(b: JsonObject) = b["integrating"] is JsonPrimitive && b["onIntegrationLine"] is JsonPrimitive && b["onUpstream"] is JsonPrimitive
    private fun JsonObject.n(key: String) = number(key) ?: 0

    /** The lanes; the two that say where work is name the project's main branch, `main` (web's `integrationLanes`). */
    fun overviewCells(b: JsonObject, taskCount: Int, line: String?, started: Boolean?, paused: Boolean = false, manualReadyCount: Int = 0,
        main: String = RunSettings.defaultMainBranch, noLine: Boolean = false, l10n: OrbitL10n = en): List<OverviewCell> {
        val readyFootnote = l10n.t(if (started == false) Projects.projectReadyUntilStarted else if (paused) Projects.projectReadyWhilePaused
            else if (b.n("ready") > 0 && manualReadyCount == b.n("ready")) Projects.projectLaneCanStartManually else Projects.projectLaneCanStart)
        val running = l10n.t(Common.running); val ready = l10n.t(Projects.projectScopeReady); val waiting = l10n.t(Projects.projectAttentionWaiting)
        val awaiting = l10n.t(Projects.projectBucketAwaitingVerification); val inProgress = l10n.t(Projects.projectLaneInProgress)
        val dependencies = l10n.t(Projects.projectLaneWaitingDependencies); val verifier = l10n.t(Projects.projectLaneVerifier)
        val failed = l10n.t(Common.statusFailed); val continuation = l10n.t(Projects.projectLaneContinuation)
        val cancelled = l10n.t(Common.statusCancelled); val closed = l10n.t(Projects.projectLaneClosed)
        // A project that started with no line has no landing to count (§12.16): the lanes without the landing ones.
        if (reportsIntegrationLanes(b) && !noLine) {
            val landing = b.n("waitingForLanding")
            val lanes = mutableListOf(
                OverviewCell("running", running, b.n("running"), inProgress, Glyph.DISC),
                OverviewCell("ready", ready, b.n("ready"), readyFootnote, Glyph.TRIANGLE),
                OverviewCell("blocked", waiting, b.n("blocked"), if (landing > 0) l10n.t(Projects.projectLaneWaitingLanding, mapOf("count" to landing)) else dependencies, Glyph.SQUARE),
                OverviewCell("integrating", l10n.t(Projects.projectGroupPendingLanding), b.n("integrating"), l10n.t(Projects.projectLaneNoReceipt), Glyph.HOURGLASS),
            )
            if (line != "MAIN") lanes += OverviewCell("onIntegrationLine", l10n.t(Projects.projectLaneOnProjectBranch), b.n("onIntegrationLine"),
                l10n.t(Projects.projectLaneNotOnMain, mapOf("branch" to main)), Glyph.BRANCH)
            lanes += OverviewCell("onUpstream", l10n.t(Projects.projectLandedOn, mapOf("branch" to main)), b.n("onUpstream"),
                l10n.t(Projects.projectLaneLandedOn, mapOf("branch" to main)), Glyph.CHECK)
            return lanes + listOf(
                OverviewCell("doneNotIntegrated", l10n.t(Common.statusDone), b.n("doneNotIntegrated"), l10n.t(Projects.projectLaneNothingToLand), Glyph.CHECK),
                OverviewCell("awaitingVerification", awaiting, b.n("awaitingVerification"), verifier, Glyph.HOURGLASS),
                OverviewCell("failed", failed, b.n("failed"), continuation, Glyph.CROSS),
                OverviewCell("cancelled", cancelled, b.n("cancelled"), closed, Glyph.SLASH),
            ).filter { it.value > 0 }
        }
        val complete = if (taskCount > 0) l10n.t(Projects.projectPercentComplete, mapOf("percent" to (b.n("done").toDouble() / taskCount * 100).roundToInt()))
            else l10n.t(Projects.projectLaneNoTasks)
        return listOf(
            OverviewCell("running", running, b.n("running"), inProgress, Glyph.DISC),
            OverviewCell("ready", ready, b.n("ready"), readyFootnote, Glyph.TRIANGLE),
            OverviewCell("blocked", waiting, b.n("blocked"), dependencies, Glyph.SQUARE),
            OverviewCell("awaitingVerification", awaiting, b.n("awaitingVerification"), verifier, Glyph.HOURGLASS),
            OverviewCell("done", l10n.t(Common.statusDone), b.n("done"), complete, Glyph.CHECK),
            OverviewCell("failed", failed, b.n("failed"), continuation, Glyph.CROSS),
            OverviewCell("cancelled", cancelled, b.n("cancelled"), closed, Glyph.SLASH),
        )
    }
    data class StatusCount(val cell: OverviewCell, val text: String)
    data class StatusLine(val total: String, val counts: List<StatusCount>)
    val noTasksYet: String get() = en.t(Projects.projectNoTasksYet)

    /** The overview as one status line (web's `project-status-line`, OrbitKit `ProjectPage.statusLine`):
     * the task count, then every lane that holds something, in the lanes' order, each as its count and
     * its own word lowercased. Ready work waiting on the start or a pause says so in the line. */
    fun statusLine(cells: List<OverviewCell>, taskCount: Int, started: Boolean?, paused: Boolean, l10n: OrbitL10n = en): StatusLine {
        if (taskCount <= 0) return StatusLine(l10n.t(Projects.projectNoTasksYet), emptyList())
        val held = started == false || paused
        val counts = cells.filter { it.value > 0 }.map { cell ->
            val base = l10n.t(Projects.projectTallyCount, mapOf("count" to cell.value, "label" to cell.label.lowercase()))
            StatusCount(cell, if (cell.key == "ready" && held) "$base · ${cell.footnote}" else base)
        }
        return StatusLine(l10n.t(Projects.projectTaskCount, mapOf("count" to taskCount)), counts)
    }

    val integrationJobWords: Map<String, String> get() = jobWords(RunSettings.defaultMainBranch)
    val integrationPhaseWords: Map<String, String> get() = phaseWords(RunSettings.defaultMainBranch)
    /** The two above, the merge and the sync named by the project's main branch (web's `jobWords` / `jobPhases`). */
    fun jobWords(main: String, l10n: OrbitL10n = en) = mapOf("LAND_TASK" to l10n.t(Sessions.projectJobLanding),
        "CHECK_PROMOTION" to l10n.t(Projects.projectJobMergeCheck), "LAND_PROMOTION" to l10n.t(Projects.projectJobMergeTo, mapOf("branch" to main)))
    fun phaseWords(main: String, l10n: OrbitL10n = en) = mapOf("FETCH" to l10n.t(Sessions.projectPhaseFetching),
        "MAIN_SYNC" to l10n.t(Sessions.projectPhaseSyncing, mapOf("branch" to main)), "REBASE" to l10n.t(Sessions.projectPhaseRebasing),
        "MERGE" to l10n.t(Sessions.projectPhaseMerging), "CHECK" to l10n.t(Sessions.projectPhaseChecking), "VERIFY" to l10n.t(Projects.projectPhaseVerifying),
        "PUSH" to l10n.t(Sessions.projectPhasePushing))
    /** The branch a landing's words name: the integration view's own `upstreamRef`. */
    private fun mainOf(view: JsonObject) = RunSettings.mainBranchName(view.text("upstreamRef"))
    // The job list's words (iOS 3a5c576fc).
    val landingTimedOut: String get() = en.t(Projects.projectLandingTimedOut)
    val landingNoReportFor: String get() = en.t(Projects.projectLandingNoReportForLabel)
    val landingRetry: String get() = en.t(Common.retry)
    val landingRetryFailed: String get() = en.t(Projects.projectLandingRetryFailed)
    val landingNoPushRecorded: String get() = en.t(Projects.projectLandingNoPush)
    val landingMayHaveBeenPushed: String get() = en.t(Projects.projectLandingMayHavePushed)
    val landingRetriedByOwner: String get() = en.t(Projects.projectLandingRetriedByYou)
    val landingRetriedByCoordinator: String get() = en.t(Projects.projectLandingRetriedByCoordinator)
    // The card's own three (iOS 749d995c5): the branch the work lands on, the sentence that takes the reader off the hook while it
    // lands, and the way into the jobs from the card that also offers Retry.
    const val landingOnto = "onto"
    const val landingNothingToDo = "Nothing to do — it lands on its own."
    const val landingAllJobs = "All jobs"
    val landingSkipCheck: String get() = en.t(Projects.projectLandingSkipCheck)
    val landingSkipCheckConfirm: String get() = en.t(Projects.projectLandingSkipCheckConfirm)
    val landingSkipCheckGo: String get() = en.t(Projects.projectLandingSkipCheckGo)
    val landingSkipCheckCancel: String get() = en.t(Projects.projectLandingSkipCheckCancel)
    val landingSkipCheckFailed: String get() = en.t(Projects.projectLandingSkipCheckFailed)
    /** Sent to the server as the skip's reason, never drawn: it stays English (web `SKIP_CHECK_REASON`). */
    const val landingSkipCheckReason = "The owner chose to land this without waiting for the landing check."
    val landingSkipCheckStopping: String get() = en.t(Projects.projectLandingSkipCheckStopping)
    val landingSkipCheckSkipped: String get() = en.t(Projects.projectLandingSkipCheckSkipped)
    /** The state word of a claimed job waiting for its runner's local lock: it has not started its work, so it is not fetching and has
     * no output to be quiet about (web `LANDING_LIVENESS_WORDS.WAITING`). */
    val landingWaiting: String get() = en.t(Projects.projectLandingWaiting)
    /** "round 2 of 3" for a task's landing, "round 1" for a merge check or a merge into main (iOS `landingRoundClause`): the M is the
     * kind's own most rounds per claim (`ExceptionCards.landTaskRoundsPerClaim`), never the check's count, and a kind with one round —
     * or one this client does not know — names no M. */
    fun landingRoundClause(round: Int, kind: String?, l10n: OrbitL10n = en): String =
        if (kind == "LAND_TASK") l10n.t(Projects.projectLivenessRoundOf, mapOf("round" to round, "total" to ExceptionCards.landTaskRoundsPerClaim))
        else l10n.t(Projects.projectLivenessRound, mapOf("round" to round))
    /** The state of a job whose runner has stopped reporting (iOS befc9694c): a fact about the REPORTS — never "timed out", which is
     * the job's own verdict and the server's to word, and never "Update unavailable", which is this app failing to read the server. */
    val landingNoReport: String get() = en.t(Projects.projectLandingNoReport)
    /** The same fact with its age, in the line's freshness slot: "No report for 11m". */
    fun landingNoReportFor(minutes: Int, l10n: OrbitL10n = en) = l10n.t(Projects.projectLandingNoReportFor, mapOf("count" to minutes))
    /** …and for a claimed job whose runner has never reported at all. */
    val landingNoReportYet: String get() = en.t(Projects.projectLandingNoReportYet)
    /** Minutes and seconds always: this number is watched while it moves. */
    fun landingClock(seconds: Double, l10n: OrbitL10n = en): String {
        val whole = max(0.0, seconds).toInt(); return l10n.t(Projects.projectClock, mapOf("minutes" to whole / 60, "seconds" to whole % 60))
    }
    /** The name slot when more than one job is in flight: "2 jobs", or "2 jobs · 1 timed out". */
    fun landingJobsCount(jobs: Int, timedOut: Int, l10n: OrbitL10n = en) = if (timedOut > 0)
        l10n.t(Projects.projectLandingJobsTimedOut, mapOf("count" to jobs, "timedOut" to timedOut)) else l10n.t(Projects.projectLandingJobs, mapOf("count" to jobs))
    /** A timed-out job's limit, in minutes rounded as the web's `Math.round` rounds them: "limit 10m". */
    fun landingLimit(seconds: Int, l10n: OrbitL10n = en) = l10n.t(Projects.projectLandingLimit, mapOf("count" to Math.round(seconds / 60.0)))
    /** The job list's title: "1 job in flight", "2 jobs in flight". */
    fun landingJobsTitle(jobs: Int) = "$jobs ${if (jobs == 1) "job" else "jobs"} in flight"
    /** "20:07": a local 24-hour clock time, as the job list says when a runner took a job and when a retry was asked for. */
    fun landingClockTime(at: Instant, zone: ZoneId = ZoneId.systemDefault()) = at.atZone(zone).let { "%02d:%02d".format(it.hour, it.minute) }

    /** Every job the two counts count, in `inFlight`'s order; null from a server that does not list them — which is not none in flight. */
    fun inFlightJobs(view: JsonObject): List<JsonObject>? = (view["inFlightJobs"] as? JsonArray)?.takeIf { jobs -> jobs.all { it is JsonObject } }?.map { it as JsonObject }

    /** Whether the line ([view], its integration read) has a landing or a merge into main in flight. No event announces one (§2.9 LS6:
     * a LANDING session publishes nothing), so a page that draws it keeps a bounded poll of its own while this holds. */
    fun landingInFlight(view: JsonObject?): Boolean = view != null && (view.obj("inFlight") != null ||
        (view.number("integratingCount") ?: 0) > 0 || (view.number("queuedCount") ?: 0) > 0 ||
        ProjectListActiveCandidate.fromIntegration(view)?.isMoving == true)

    /** Whether [view] carries a live (non-terminal) Agent-First Landing candidate. */
    fun hasActiveCandidate(view: JsonObject?): Boolean =
        ProjectListActiveCandidate.fromIntegration(view)?.let { !it.isTerminal } == true

    /** Compact stage summary for a moving Agent-First Landing candidate on the project header integration line. */
    fun activeCandidateSummary(view: JsonObject?, now: Instant, l10n: OrbitL10n = en): String? {
        val candidate = ProjectListActiveCandidate.fromIntegration(view)?.takeIf { it.isMoving } ?: return null
        if (candidate.quiet) {
            val minutes = candidate.quietSeconds?.let { (it / 60).coerceAtLeast(1) }
                ?: ProjectTime.parse(candidate.startedAt)?.let { (max(0.0, seconds(it, now)) / 60).toInt().coerceAtLeast(1) }
                ?: 1
            return l10n.t(Projects.landingCandidateNoProgress, mapOf("minutes" to minutes))
        }
        val stage = when (candidate.state) {
            LandingCandidateStates.PREPARING -> l10n.t(Projects.landingStatePreparing)
            LandingCandidateStates.PLANNING -> l10n.t(Projects.landingStatePlanning)
            LandingCandidateStates.VERIFYING -> candidate.stepProgress?.takeIf { it.total > 0 }
                ?.let { l10n.t(Projects.landingStateVerifyingCount, mapOf("done" to it.completed, "total" to it.total)) }
                ?: l10n.t(Projects.landingStateVerifying)
            LandingCandidateStates.JUDGING -> l10n.t(Projects.landingStateReviewingResults)
            LandingCandidateStates.QUEUED_TO_LAND -> candidate.queuePosition?.takeIf { it > 0 }
                ?.let { l10n.t(Projects.landingCardQueuedToLandPos, mapOf("position" to it.toString())) }
                ?: l10n.t(Projects.landingCardQueuedToLand)
            LandingCandidateStates.LANDING -> l10n.t(Projects.landingStateLanding)
            LandingCandidateStates.PULL_REQUEST -> l10n.t(Projects.landingStateAwaitingPr)
            else -> return null
        }
        val elapsed = ProjectAttention.elapsedLabel(candidate.startedAt, now, l10n)
        return listOfNotNull(l10n.t(Projects.landingCandidate), stage, elapsed).joinToString(" · ")
    }

    /** The landing in flight, or null when nothing is (`landingLine`). "Update unavailable" is only ever this app unable to read the
     * server — its last read failed or is more than 90 s old — and it outranks what the last read said. A server that lists its jobs
     * judges a silent runner itself, and a job it judged timed out says so. An older server leaves the reading of the reports here: a
     * claimed job whose runner has said nothing since the claim lease reads "No report" (iOS befc9694c), its clock frozen at the last
     * report. A claimed job also says what it waited for a runner before its clock began (`inFlight.waitMs`). */
    fun landingLine(view: JsonObject, now: Instant, updatedAt: Instant?, refreshFailed: Boolean, l10n: OrbitL10n = en): LandingLine? {
        val inFlight = view.obj("inFlight") ?: return null
        val running = inFlight.text("state") == "RUNNING"
        val jobs = view.n("integratingCount") + view.n("queuedCount")
        val listed = inFlightJobs(view)
        val timedOutJobs = listed?.count { it.flag("timedOut") } ?: 0
        val heartbeatAt = inFlight.text("heartbeatAt")?.let(ProjectTime::parse)
        // No report at all, or none since the claim lease the server itself uses — read only where the server gives no verdict of
        // its own: one that sends liveness has already judged the claim, and LEGACY's quiet is the protocol, not a stall.
        val silent = inFlight.text("liveness") == null && listed == null && running && (heartbeatAt?.let { seconds(it, now) > 600 } ?: true)
        val unavailable = cannotRead(now, updatedAt, refreshFailed)
        val main = mainOf(view)
        val word = jobWords(main, l10n)[inFlight.text("kind")] ?: l10n.t(Sessions.projectJobIntegration)
        // A merge lands no single task (§2.9): a task title on the row would attribute the round to work it never touched.
        val mergeJob = inFlight.text("kind") in ProjectMergeCard.mergeJobKinds
        val what = if (jobs > 1) landingJobsCount(jobs, timedOutJobs, l10n) else if (mergeJob) null else inFlight.text("taskTitle")
        // Only a claimed job has a wait to show: a queued job's whole clock is that wait, which "Queued for" says.
        val wait = if (running) inFlight.number("waitMs")?.takeIf { it > 0 }?.let { landingClock(it / 1000.0, l10n) } else null
        val lead = listed?.firstOrNull()
        if (!unavailable && lead != null && lead.flag("timedOut")) return timedOutLine(lead, word, what, now, wait, l10n)
        return liveLine(word, what, running, inFlight.text("phase"), inFlight.text("startedAt"), inFlight.text("heartbeatAt"), now, updatedAt, unavailable, main,
            silent, wait, inFlight.text("runner"), inFlight.text("kind"), inFlight.number("claim"), inFlight.number("round"), inFlight.obj("check"),
            inFlight.text("stepStartedAt"), inFlight.text("outputMovedAt"), inFlight.number("typicalMs"), inFlight.text("liveness"),
            firstStartedAt(view, inFlight.text("jobId")), inFlight.obj("blockingReason"), inFlight.text("state") == "PULL_REQUEST", l10n)
    }

    /** When the attempt behind a job FIRST started: the `landTask` row's own `startedAt` is the column a claim leaves alone across
     * a takeover, while the integration line's `startedAt` is the claim now holding it — the fact "Taken over 17:31 · first started
     * 17:03" needs. It exists only for a job that lands a task (iOS `firstStartedAt`). */
    private fun firstStartedAt(view: JsonObject, jobId: String?): String? = jobId?.let { id ->
        view.objects("landTasks").firstNotNullOfOrNull { task ->
            task.obj("integration")?.obj("landTask")?.takeIf { land -> land.text("jobId") == id }
        }?.text("startedAt")
    }

    /** The head's two slots (iOS `landingHead`): the clock at the right, and under the title the state, the wait and the freshness —
     * the freshness's capital folded away, as the line reads as one sentence. A timed-out job has no clock that moves, so its state
     * takes the right slot and its line measures the silence against its limit; an older server's "No report" is said once. */
    fun landingHead(state: String, timedOut: Boolean, clockLabel: String, clock: String, wait: String?, updated: String?,
        liveness: LandingLiveness? = null, l10n: OrbitL10n = en): LandingHead {
        if (timedOut) return LandingHead(state, false, listOfNotNull("$clockLabel $clock", updated).joinToString(" · "))
        // The V6 head: the step's clock against its budget at the right, and the state plus the server's facts in one line.
        if (liveness != null) return LandingHead(liveness.clock, true, (listOf(state) + liveness.clauses).joinToString(" · "))
        if (state == l10n.t(Projects.projectLandingNoReport)) return LandingHead(clock, true, updated ?: state)
        return LandingHead(clock, true, listOfNotNull(state, wait?.let { l10n.t(Projects.projectLandingWaited, mapOf("duration" to it)) },
            updated?.replaceFirstChar { it.lowercase() }).joinToString(" · "))
    }

    /** Every job in flight, one line each in `inFlightJobs`' order; none from a server that does not list them. Each is the landing row's
     * own rendering of that job, its task's title in the name slot, on the row's terms: this app unable to read the server first, then
     * the server's judgement that the runner went silent, then the job's own clock. */
    fun landingJobLines(view: JsonObject, now: Instant, updatedAt: Instant?, refreshFailed: Boolean, zone: ZoneId = ZoneId.systemDefault(),
        l10n: OrbitL10n = en, reader: TeamAccounts.Reader? = null): List<LandingJobLine> {
        val unavailable = cannotRead(now, updatedAt, refreshFailed)
        val main = mainOf(view)
        return inFlightJobs(view).orEmpty().map { job ->
            val word = jobWords(main, l10n)[job.text("kind")] ?: l10n.t(Sessions.projectJobIntegration)
            val mergeJob = job.text("kind") in ProjectMergeCard.mergeJobKinds
            // A merge into main lands no single task (§2.9): its row shows the word, never a task it never touched.
            val what = if (mergeJob) null else job.text("taskTitle")
            val line = if (job.flag("timedOut") && !unavailable) timedOutLine(job, word, what, now, l10n = l10n)
                else liveLine(word, what, (job.text("state") ?: "QUEUED") == "RUNNING", job.text("phase"), job.text("startedAt"),
                    job.text("heartbeatAt"), now, updatedAt, unavailable, main, runner = job.text("runnerName"), kind = job.text("kind"),
                    claim = job.number("claim"), round = job.number("round"), check = job.obj("check"), stepStartedAt = job.text("stepStartedAt"),
                    outputMovedAt = job.text("outputMovedAt"), typicalMs = job.number("typicalMs"), livenessWord = job.text("liveness"),
                    firstStartedAt = firstStartedAt(view, job.text("jobId")), blockingReason = job.obj("blockingReason"), onPullRequest = job.text("state") == "PULL_REQUEST", l10n = l10n)
            LandingJobLine(job.text("jobId").orEmpty(), job.text("taskId"), line, landingJobDetail(job, zone, main, l10n, reader), job.flag("retryable"),
                job.text("landingSessionId")?.takeIf { it.isNotEmpty() }, mergeJob, job.flag("skippable"), job.text("skipCheck"))
        }
    }

    /** Whether this app has lost the server: its last read failed, or is more than 90 s old. */
    private fun cannotRead(now: Instant, updatedAt: Instant?, refreshFailed: Boolean) = refreshFailed || updatedAt?.let { seconds(it, now) > 90 } == true

    /** §7.2 V6's head facts, or null for a server that does not send them (or a claim the server gave no liveness: a queued job,
     * and LEASE_EXPIRED, which the timed-out line words). The main number is the CURRENT STEP's own clock — from `stepStartedAt`,
     * not the claim — against the check's budget: "2m 40s of 60m". The local clock runs only for LIVE and QUIET on a read no older
     * than 90 s; SILENT freezes it at the runner's last word, and LEGACY at the read it came with (iOS `landingLiveness`). */
    private fun landingLiveness(liveness: String?, running: Boolean, startedAt: String?, heartbeatAt: String?, kind: String?, claim: Int?, round: Int?,
        check: JsonObject?, stepStartedAt: String?, outputMovedAt: String?, typicalMs: Int?, runner: String?, firstStartedAt: String?,
        now: Instant, updatedAt: Instant?, lockWait: String? = null, l10n: OrbitL10n = en): LandingLiveness? {
        if (liveness == null || liveness == "LEASE_EXPIRED" || !running) return null
        val stepStart = ProjectTime.parse(stepStartedAt ?: startedAt.orEmpty())
        val heartbeat = heartbeatAt?.let(ProjectTime::parse)
        val outputMoved = outputMovedAt?.let(ProjectTime::parse)
        val fresh = updatedAt?.let { seconds(it, now) <= 90 } ?: true
        val ticking = (liveness == "LIVE" || liveness == "QUIET") && fresh
        val elapsedAt = when {
            ticking -> now
            liveness == "SILENT" -> heartbeat ?: stepStart ?: now
            else -> updatedAt ?: now
        }
        val stepClock = landingClock(stepStart?.let { seconds(it, elapsedAt) } ?: 0.0, l10n)
        val budget = check?.number("budgetSeconds")?.let { Math.round(it / 60.0).toInt() }
        fun minutes(at: Instant) = max(0, seconds(at, now).toInt() / 60)
        // The liveness sentence leads the line, right after the step word: the narrow cards (the sessions page's Landing card,
        // the 360 dp Android card) elide everything past it, and the board says the liveness there — "checking · output 1s ago"
        // (v4 04 and 07). The claim, round and the usual duration follow it and are read in full on the wider rows.
        val clauses = mutableListOf<String>()
        // A job waiting for its runner's local lock has not started: what holds it leads the line, and the step's clock is the wait's.
        if (lockWait != null) clauses += lockWait
        else when (liveness) {
            "LIVE" -> if (outputMoved != null) clauses += l10n.t(Projects.projectLivenessOutput, mapOf("count" to max(0, Math.round(seconds(outputMoved, now)))))
            "QUIET" -> {
                if (outputMoved != null) clauses += l10n.t(Projects.projectLivenessNoOutput, mapOf("count" to minutes(outputMoved)))
                if (budget != null) clauses += l10n.t(Projects.projectLivenessBudget, mapOf("count" to budget))
            }
            "SILENT" -> {
                val since = heartbeat ?: stepStart ?: now
                clauses += runner?.takeIf { it.isNotEmpty() }?.let { l10n.t(Projects.projectLivenessNoWordFrom, mapOf("runner" to it, "count" to minutes(since))) }
                    ?: l10n.t(Projects.projectLivenessNoWord, mapOf("count" to minutes(since)))
            }
            "LEGACY" -> clauses += l10n.t(Projects.projectLivenessLegacy)
        }
        if (check?.text("name") == "MERGE_CHECK" && typicalMs != null) clauses += l10n.t(Projects.projectLivenessUsually, mapOf("count" to Math.round(typicalMs / 60_000.0)))
        if (claim != null && claim >= 1) {
            clauses += l10n.t(Projects.projectLivenessClaim, mapOf("claim" to claim))
            if (round != null) clauses += landingRoundClause(round, kind, l10n)
        }
        if (claim != null && claim > 1 && startedAt?.let(ProjectTime::parse) != null) {
            val claimedAt = ProjectTime.parse(startedAt)!!
            val first = firstStartedAt?.let(ProjectTime::parse)
            clauses += if (first != null) l10n.t(Projects.projectLivenessTakenOverFirst, mapOf("time" to landingClockTime(claimedAt), "first" to landingClockTime(first)))
                else l10n.t(Projects.projectLivenessTakenOver, mapOf("time" to landingClockTime(claimedAt)))
        }
        return LandingLiveness(if (budget != null) l10n.t(Projects.projectLivenessClockOf, mapOf("clock" to stepClock, "count" to budget)) else stepClock, clauses, ticking)
    }

    /** The server's sentence about a claimed job waiting for its runner's local lock, naming the job holding it — or null for any
     * other job. A SILENT runner keeps its own words (web `localLockWait`). */
    private fun localLockWait(running: Boolean, liveness: String?, blockingReason: JsonObject?): String? {
        if (!running || liveness == "SILENT" || liveness == "LEASE_EXPIRED") return null
        return if (blockingReason?.text("code") == "WAITING_LOCAL_LOCK") blockingReason.text("summary") else null
    }

    /** A job running or waiting its turn. `unavailable` freezes the clock at the last update the app had and stops the row claiming
     * activity; `silent` freezes it at the last REPORT instead — the same freeze, reached from the runner's silence rather than this
     * app's read — and the freshness slot then says where the reports stand rather than a false "Updated". */
    private fun liveLine(word: String, what: String?, running: Boolean, phase: String?, startedAt: String?, heartbeatAt: String?, now: Instant,
        updatedAt: Instant?, unavailable: Boolean, main: String, silent: Boolean = false, wait: String? = null, runner: String? = null,
        kind: String? = null, claim: Int? = null, round: Int? = null, check: JsonObject? = null, stepStartedAt: String? = null, outputMovedAt: String? = null,
        typicalMs: Int? = null, livenessWord: String? = null, firstStartedAt: String? = null, blockingReason: JsonObject? = null, onPullRequest: Boolean = false,
        l10n: OrbitL10n = en): LandingLine {
        val lockWait = localLockWait(running, livenessWord, blockingReason)
        // A queued job's heartbeat and phase can be an earlier claim's: only a running job's count.
        val reported = heartbeatAt?.let(ProjectTime::parse)
        val lastUpdate = if (running) reported ?: updatedAt else updatedAt
        val elapsedAt = if (unavailable || silent) minOf(now, lastUpdate ?: now) else now
        val age = lastUpdate?.let { (max(0.0, seconds(it, now)) / 60).toInt() }
        val elapsed = startedAt?.let(ProjectTime::parse)?.let { seconds(it, elapsedAt) } ?: 0.0
        val report = if (silent) (if (reported != null) age?.let { landingNoReportFor(it, l10n) } else null) ?: l10n.t(Projects.projectLandingNoReportYet)
            else age?.let { if (it == 0) l10n.t(Projects.projectLandingUpdatedNow) else l10n.t(Projects.projectLandingUpdatedAgo, mapOf("count" to it)) }
        val state = when { unavailable -> l10n.t(Projects.projectLandingUpdateUnavailable); silent -> l10n.t(Projects.projectLandingNoReport)
            running && lockWait != null -> l10n.t(Projects.projectLandingWaiting)
            running -> phaseWords(main, l10n)[phase] ?: l10n.t(Projects.projectLandingRunning)
            // Held on its pull request, not queued: GitHub is what it waits for (design §4.2).
            onPullRequest -> l10n.t(Projects.projectLandingWaitingGitHub); else -> l10n.t(Projects.projectLandingQueuedState) }
        val v6 = if (unavailable) null else landingLiveness(livenessWord, running, startedAt, heartbeatAt, kind, claim, round, check, stepStartedAt,
            outputMovedAt, typicalMs, runner, firstStartedAt, now, updatedAt, lockWait, l10n)
        // A legacy claim's runner reports only between steps, so its quiet is not a stall: the ring keeps turning and the line says
        // why. SILENT is the state that stops it.
        return LandingLine(word, what, running && !unavailable && !silent && livenessWord != "SILENT", state,
            v6?.clock ?: landingClock(elapsed, l10n), l10n.t(if (running) Projects.projectLandingElapsed else Projects.projectLandingQueuedFor), report, wait, liveness = v6)
    }

    /** A job the server judged timed out: how long its runner has said nothing, in whole minutes, against the limit it went past. */
    private fun timedOutLine(job: JsonObject, word: String, what: String?, now: Instant, wait: String? = null, l10n: OrbitL10n = en): LandingLine {
        val minutes = (job.text("heartbeatAt") ?: job.text("startedAt"))?.let(ProjectTime::parse)?.let { max(0, (seconds(it, now) / 60).toInt()) } ?: 0
        return LandingLine(word, what, false, l10n.t(Projects.projectLandingTimedOut), l10n.t(Projects.projectClockMinutes, mapOf("count" to minutes)),
            l10n.t(Projects.projectLandingNoReportForLabel), landingLimit(job.number("limitSeconds") ?: 600, l10n), wait, timedOut = true)
    }

    /** The line under a job: what a timed-out job's runner did, or which generation a retried job is and who asked for it. Whether a
     * push may have happened is read off the step it stopped at. */
    private fun landingJobDetail(job: JsonObject, zone: ZoneId, main: String, l10n: OrbitL10n = en, reader: TeamAccounts.Reader? = null): String? {
        // An instant the clock cannot read is said to be one, never a wrong time.
        fun time(iso: String?) = iso?.let(ProjectTime::parse)?.let { landingClockTime(it, zone) } ?: "--:--"
        if (job.flag("timedOut")) {
            val step = phaseWords(main, l10n)[job.text("phase")] ?: l10n.t(Projects.projectLandingRunning)
            // A merge check never pushes: J12's "may have been pushed" is about a landing's push, and a check that stopped has
            // nothing to say about one.
            val push = if (job.text("kind") == "CHECK_PROMOTION") null
                else l10n.t(if (job.text("phase") == "PUSH" || job.text("phase") == "VERIFY") Projects.projectLandingMayHavePushed else Projects.projectLandingNoPush)
            val took = job.text("runnerName")?.takeIf { it.isNotEmpty() }
                ?.let { l10n.t(Projects.projectLandingTookItRunner, mapOf("runner" to it, "time" to time(job.text("startedAt")), "step" to step)) }
                ?: l10n.t(Projects.projectLandingTookIt, mapOf("time" to time(job.text("startedAt")), "step" to step))
            return took + (push?.let { " · $it" } ?: "")
        }
        val retriedBy = job.text("retriedBy") ?: return null
        val generation = mapOf("generation" to (job.number("generation") ?: 1), "time" to time(job.text("queuedAt")))
        if (retriedBy != "OWNER") return l10n.t(Projects.projectLandingGenerationCoordinator, generation)
        return reader?.decidedBy(job.text("retryRequestedByUserId"), l10n)?.let { l10n.t(Projects.projectLandingGenerationMember, generation + ("name" to it)) }
            ?: l10n.t(Projects.projectLandingGenerationYou, generation)
    }

    // MARK: criteria
    val metByItsWork get() = en.t(Projects.acceptMet)
    val notMetByItsWork get() = en.t(Projects.acceptNotMet)
    private val unmetClause = mapOf(
        "NO_WORK_SERVES_IT" to Projects.acceptClauseNoWork,
        "SERVING_WORK_UNSETTLED" to Projects.acceptClauseUnsettled,
        "DECLARATION_STALE" to Projects.acceptClauseStale,
    )
    private val requiredActionSentence = mapOf(
        "RUN_ACCEPTANCE_COMMAND" to Projects.acceptActionCommand,
        "OBTAIN_INDEPENDENT_VERIFICATION_PASS" to Projects.acceptActionVerification,
        "RECORD_VERIFICATION_VERDICT" to Projects.acceptActionVerdict,
        "SUBMIT_EVIDENCE_AND_AWAIT_INDEPENDENT_DECISION" to Projects.acceptActionEvidence,
    )
    /** null when the read did not answer for it: a third state, never "not met". Where met work landed names the project's main
     * branch, `main`. */
    fun criterionWork(c: JsonObject, integrationRef: String?, main: String = RunSettings.defaultMainBranch, l10n: OrbitL10n = en): CriterionWork? {
        val satisfied = ProjectDoc.satisfied(c) ?: return null
        var landing: String? = null; var warning: String? = null
        // D2 A: a landing reason read for it decides the half-sentence, in the Done card's words; an unmet criterion says none. Absent
        // (a public page, an older server) the row keeps the words its `landing` lane gives it.
        val reasoned = "landingReason" in c
        if (reasoned) landing = criterionLandingHalfSentence(satisfied, c.text("landingReason"), main)
        else if (satisfied) c.text("landing")?.let { raw -> when (raw) {
            "ON_INTEGRATION_LINE" -> {
                landing = integrationRef?.let { l10n.t(Projects.acceptLandingOn, mapOf("branch" to it)) } ?: l10n.t(Projects.acceptLandingOnProjectBranch)
                warning = l10n.t(Projects.acceptLandingNotOn, mapOf("main" to main))
            }
            "LANDED" -> landing = l10n.t(Projects.acceptLandingOn, mapOf("branch" to main))
            "UNKNOWN" -> landing = l10n.t(Projects.acceptLandingUnknown)
            else -> landing = raw
        } }
        val reasons = c.objects("unmet").map { reason ->
            CriterionWork.Reason(unmetClause[reason.text("clause")]?.let { l10n.t(it) } ?: reason.text("clause").orEmpty(), reason.objects("heldUpBy").map {
                CriterionWork.HeldUp(it.text("taskId").orEmpty(), it.text("title").orEmpty(),
                    requiredActionSentence[it.text("requiredAction")]?.let { key -> l10n.t(key) } ?: it.text("requiredAction").orEmpty())
            })
        }
        val flagged = if (reasoned) c.text("landingReason") in setOf("NO_RECEIPT", "NO_BRANCH") else c.text("landing") == "UNKNOWN"
        return CriterionWork(l10n.t(if (satisfied) Projects.acceptMet else Projects.acceptNotMet), landing, warning, satisfied && flagged, reasons)
    }
    /** A criterion's landing half-sentence on the project page (D2 A): the Done card's words for its `landingReason`, and none for a
     * criterion its work has not met — that work has not landed anywhere yet, whatever the landing lane says. Web's and OrbitKit's
     * `criterionLandingHalfSentence`, held to src/shared/src/project-page-labels.fixture.json. */
    fun criterionLandingHalfSentence(satisfied: Boolean?, landingReason: String?, main: String = RunSettings.defaultMainBranch): String? =
        if (satisfied == true) ProjectDone.landingReasonLabel(landingReason, main) else null
    /** Each criterion with its `landingReason` from the done read, matched by id — the items do not carry it. Web's and OrbitKit's
     * `withLandingReasons`. */
    fun withLandingReasons(criteria: List<JsonObject>, derivedDone: JsonObject?): List<JsonObject> {
        if (derivedDone == null) return criteria
        val byId = derivedDone.objects("criteria").filter { it.text("definitionId") != null }
            .associate { it.text("definitionId")!! to (it["landingReason"] ?: JsonNull) }
        if (byId.isEmpty()) return criteria
        return criteria.map { c -> byId[c.text("id")]?.let { JsonObject(c + ("landingReason" to it)) } ?: c }
    }
    const val criteriaPreviewCompact = 4
    fun criteriaStanding(count: Int, l10n: OrbitL10n = en) = l10n.t(Projects.acceptStanding, mapOf("count" to count))
    val noCriteria get() = en.t(Projects.acceptNone)
    fun criteriaDisclosure(total: Int, limit: Int, expanded: Boolean, l10n: OrbitL10n = en): Pair<String, String>? {
        if (total <= limit) return null
        return (if (expanded) l10n.t(Projects.acceptShowFirst, mapOf("count" to limit)) else l10n.t(Projects.acceptViewAll, mapOf("count" to total))) to
            (if (expanded) l10n.t(Projects.acceptShowingAll, mapOf("count" to total)) else l10n.t(Projects.acceptMoreHidden, mapOf("count" to total - limit)))
    }
    val criteriaOutcomeNote get() = en.t(Projects.acceptNoteCompact)
    val howItsChecked get() = en.t(Projects.acceptHowChecked)
    val instructionsHeading get() = en.t(Projects.projectInstructions)
    val noInstructions get() = en.t(Projects.projectNoInstructions)

    // MARK: goal
    val goalHeading get() = en.t(Projects.projectGoal)
    val noGoal get() = en.t(Projects.projectNoGoal)
    const val goalFoldedLines = 2
    fun goalToggle(expanded: Boolean, l10n: OrbitL10n = en) = l10n.t(if (expanded) Common.showLess else Projects.projectShowFullGoal)

    // MARK: details
    enum class DetailsLink(private val key: String) {
        TASKS(Projects.projectTasks),
        HOW_IT_RUNS(Projects.projectHowItRuns),
        INSTRUCTIONS(Projects.projectInstructions);
        val label: String get() = label(en)
        fun label(l10n: OrbitL10n) = l10n.t(key)
    }
    val detailsTitle get() = en.t(Projects.projectDetails)
    fun detailsLinks(started: Boolean?): List<DetailsLink> =
        if (RunSettings.shown(started)) listOf(DetailsLink.TASKS, DetailsLink.HOW_IT_RUNS, DetailsLink.INSTRUCTIONS)
        else listOf(DetailsLink.TASKS, DetailsLink.INSTRUCTIONS)

    // MARK: coordinator
    fun coordinatorFinished(status: JsonObject) = status.text("state") == "LIVE" &&
        status.obj("coordination")?.obj("session")?.text("lifecycleState") in setOf("COMPLETED", "ARCHIVED")
    fun coordinatorPill(status: JsonObject, l10n: OrbitL10n = en): Pill {
        val session = status.obj("coordination")?.obj("session")
        if (status.text("state") == "LIVE" && session != null && !coordinatorFinished(status)) {
            // What waits on the reader (cards and owner decisions, both in `pendingApprovals`) comes before
            // Working; a turn that ended on its own is the resting state and reads Idle (owner, 2026-10-15).
            if ((session.number("pendingApprovals") ?: 0) > 0) return Pill(l10n.t(Common.needsYou), TagTone.WARNING)
            val run = session.text("runState")
            if (run == "RUNNING" || (run == "AWAITING_INPUT" && session.flag("engineTurnActive"))) return Pill(l10n.t(Sessions.listSectionWorking), TagTone.BRAND)
            return Pill(l10n.t(Sessions.displayIdle), TagTone.NEUTRAL)
        }
        if (coordinatorFinished(status)) return Pill(l10n.t(Common.statusCompleted), TagTone.NEUTRAL)
        return when (status.text("state")) {
            "NEVER_OPENED" -> Pill(l10n.t(Projects.projectCoordinatorNotStarted), TagTone.NEUTRAL)
            "TRASHED" -> Pill(l10n.t(Projects.projectCoordinatorDeleted), TagTone.NEUTRAL)
            else -> Pill(l10n.t(Projects.projectCoordinatorUnavailable), TagTone.DANGER)
        }
    }
    /** Whether the coordinator draws as one row under the status line (web's `LiveRow`, OrbitKit `coordinatorRow`):
     * a live or completed conversation; every other state keeps the full card. */
    fun coordinatorRow(status: JsonObject) = status.text("state") == "LIVE" && status.obj("coordination")?.obj("session") != null
    val coordinatorRowLabel get() = en.t(Projects.projectCoordinator)
    private val wakeupWord = mapOf("DELIVERED" to Projects.projectWakeupDelivered, "QUEUED" to Projects.projectWakeupQueued,
        "RETURNED" to Projects.projectWakeupReturned, "NONE" to Projects.projectWakeupNone)
    fun wakeupsLine(w: JsonObject, now: Instant, l10n: OrbitL10n = en): String {
        val state = w.text("state").orEmpty()
        val word = wakeupWord[state]?.let { l10n.t(it) } ?: state
        val ago = w.text("at")?.let { ProjectTime.ago(it, now, l10n) } ?: return word
        return if (state == "DELIVERED") "$word · ${l10n.t(Projects.projectWakeupLast, mapOf("ago" to ago))}" else "$word · $ago"
    }
    fun selfStartedLine(f: JsonObject, l10n: OrbitL10n = en): String {
        val limit = f.number("limit")
        val count = if (limit != null) l10n.t(Projects.projectSelfStartedOf, mapOf("count" to f.n("selfStartedToday").toString(), "limit" to limit.toString()))
            else l10n.t(Projects.projectSelfStartedNoLimit, mapOf("count" to f.n("selfStartedToday").toString()))
        return if (f.flag("paused")) "$count · ${l10n.t(Projects.projectSelfStartedPaused)}" else count
    }
    fun selfStartedFraction(f: JsonObject): Float? { val limit = f.number("limit")?.takeIf { it > 0 } ?: return null; return min(1f, f.n("selfStartedToday").toFloat() / limit) }
    fun coordinatorPress(finished: Boolean, waiting: Int, l10n: OrbitL10n = en) =
        if (finished || waiting == 0) l10n.t(Projects.projectOpenCoordinator) else l10n.t(Projects.projectReviewRequests, mapOf("count" to waiting))
    val startNewCoordinator get() = en.t(Sessions.composerNewCoordinator)
    fun startNewCoordinatorDetail(finished: Boolean, l10n: OrbitL10n = en) =
        l10n.t(if (finished) Projects.projectSplitReplaceFinished else Projects.projectSplitReplaceOpen)
    val replaceCoordinatorQuestion get() = en.t(Projects.projectReplaceTitleOpen)
    val replaceCoordinatorDetail get() = en.t(Projects.projectReplaceBodyOpen)
    val replaceCoordinatorConfirm get() = en.t(Projects.projectReplaceConfirmOpen)
    val replaceCoordinatorKeep get() = en.t(Projects.projectReplaceCancel)

    // MARK: open items
    val openItemsHeading get() = en.t(Projects.projectOpenItems)
    val needsYouGroup get() = en.t(Projects.projectNeedsYouGroup)
    val noOpenItems get() = en.t(Projects.projectNativeNoOpenItems)
    val openItemsUnread get() = en.t(Projects.projectNativeOpenItemsUnread)
    /** What the toolbar's Open items says aloud before its read has answered, or once it has failed. */
    val openItemsLoading get() = en.t(Projects.projectNativeOpenItemsLoading)
    val openItemsCantLoad get() = en.t(Projects.projectNativeOpenItemsCantLoad)
    val closeOpenItems get() = en.t(Projects.projectNativeCloseOpenItems)
    val nothingNeedsYou get() = en.t(Projects.projectNothingNeedsYou)
    val openItemsUnreadable get() = en.t(Projects.projectNeedsYouUnread)
    val openItemsRetry get() = en.t(Common.retry)
    data class OpenItemsSection(val hint: String, val start: JsonObject?, val done: JsonObject?, val needsYou: List<JsonObject>,
        val beingFixed: List<JsonObject> = emptyList()) {
        val drawsNeedsYou get() = needsYou.isNotEmpty() || start != null || done != null
    }
    sealed interface OpenItemsBlock {
        data class Items(val section: OpenItemsSection) : OpenItemsBlock
        data object NothingNeedsYou : OpenItemsBlock
        data object Unreadable : OpenItemsBlock
    }
    fun openItemsHint(needsYou: Int, l10n: OrbitL10n = en) = l10n.t(Projects.projectNeedYouOldest, mapOf("count" to needsYou.toString()))
    fun openItemsSection(doc: JsonObject, items: JsonObject?, l10n: OrbitL10n = en): OpenItemsSection? {
        if (items == null) return null
        val status = ProjectDoc.status(doc)
        val started = ProjectDoc.started(doc)
        val start = (StartProjectCopy.pageRow(status, started, items) as? StartProjectCopy.PageRow.Asked)?.row
        val done = (ProjectDone.pageRow(doc, items) as? ProjectDone.PageRow.Asked)?.row
        val needsYou = needsYouRows(items)
        val beingFixed = io.orbitd.android.reader.LandingFix.beingFixed(items)
        val counted = needsYou.count { it.text("kind") != "FUSE_PAUSED" } + (if (start != null) 1 else 0) + (if (ProjectDone.live(items, status) != null) 1 else 0)
        val section = OpenItemsSection(openItemsHint(counted, l10n), start, done, needsYou, beingFixed)
        return if (section.drawsNeedsYou || section.beingFixed.isNotEmpty()) section else null
    }
    /** What the page's Open items block draws (web's `ProjectOpenItems` with `sayWhenEmpty`):
     * "Nothing needs you." only after a read that succeeded and found nothing; on a failed read,
     * "Couldn't check what needs you." with Retry; null while the first read is still on its way. */
    fun openItemsBlock(doc: JsonObject, items: JsonObject?, readFailed: Boolean, l10n: OrbitL10n = en): OpenItemsBlock? {
        if (readFailed) return OpenItemsBlock.Unreadable
        if (items == null) return null
        return openItemsSection(doc, items, l10n)?.let(OpenItemsBlock::Items) ?: OpenItemsBlock.NothingNeedsYou
    }
    data class OpenItemsSummary(val needsYou: Int) {
        val count get() = needsYou
        val attention get() = attention(en)
        val subtitle get() = subtitle(en)
        fun attention(l10n: OrbitL10n) = if (needsYou <= 0) null else l10n.t(Projects.projectNativeItemsNeedYou, mapOf("count" to needsYou))
        fun subtitle(l10n: OrbitL10n) = attention(l10n) ?: l10n.t(Projects.projectNativeNoOpenItems)
    }
    /** A missing read is not an empty inbox. A start request counts only while the page can answer it, and the coordinator's
     * request to record the project done while it is OPEN; the owner's own Start… and Record as done… are actions nobody waits on. */
    fun openItemsSummary(doc: JsonObject, items: JsonObject?): OpenItemsSummary? {
        if (items == null) return null
        val asked = StartProjectCopy.pageRow(ProjectDoc.status(doc), ProjectDoc.started(doc), items) is StartProjectCopy.PageRow.Asked
        val done = ProjectDone.live(items, ProjectDoc.status(doc)) != null
        return OpenItemsSummary(needsYouRows(items).size + (if (asked) 1 else 0) + (if (done) 1 else 0))
    }
    /** The owner's rows, without the request to record the project done should a server ever list it there too: it has a row of
     * its own (`ProjectDone.PageRow`). */
    fun needsYouRows(items: JsonObject) = items.objects("needsYou").filter { it.obj("doneRequest") == null }
    fun who(row: JsonObject, l10n: OrbitL10n = en) = l10n.t(if (row.text("assignee") == "COORDINATOR") Projects.projectCoordinator else Projects.projectWhoYou)
    fun waitingLabel(row: JsonObject, now: Instant, l10n: OrbitL10n = en): String {
        val since = row.text("waitingSince")?.let(ProjectTime::parse) ?: now
        val waited = ProjectTime.span(seconds(since, now), l10n)
        row.text("escalatedAt")?.let { at -> ProjectTime.ago(at, now, l10n)?.let { return l10n.t(Projects.projectEscalatedAgo, mapOf("ago" to it)) } }
        return l10n.t(Projects.projectWaited, mapOf("span" to waited))
    }
    fun actionLabel(action: String, l10n: OrbitL10n = en) = when (action) {
        "REVIEW" -> Projects.projectActionReview; "ANSWER" -> Projects.projectActionAnswer; "RESUME" -> Projects.projectActionResume
        "OPEN_COORDINATOR" -> Projects.projectOpenCoordinator; "OPEN_TASK_SESSION" -> Projects.projectActionOpenTaskSession
        "ABANDON" -> Projects.projectActionAbandon
        else -> null
    }?.let { l10n.t(it) }
    /** The first action the server listed that this client can carry out; never Resume for a team's viewer ([mayWork] false). */
    fun primaryAction(row: JsonObject, mayWork: Boolean = true): String? = row.strings("actions").firstOrNull { action -> when (action) {
        "REVIEW", "ANSWER", "OPEN_COORDINATOR" -> true
        "RESUME" -> mayWork && row.text("fuseEpisodeId") != null
        "OPEN_TASK_SESSION" -> row.text("sessionId") != null || row.text("taskId") != null
        "ABANDON" -> !row.text("integrationJobId").isNullOrEmpty()
        else -> false
    } }

    // MARK: integration line
    /** The row under the title; where the line stands against main names the project's main branch, its `upstreamRef`. */
    fun integrationFacts(view: JsonObject, now: Instant, l10n: OrbitL10n = en): List<String>? {
        val line = view.text("line")?.takeIf { it == "MAIN" || it == "PROJECT_BRANCH" } ?: return null
        val branch = line == "PROJECT_BRANCH"
        val main = mainOf(view)
        val facts = mutableListOf(if (branch) view.text("ref") ?: l10n.t(Projects.projectNativeProjectBranch) else main)
        if (branch) view.number("commitsAheadOfUpstream")?.let { facts += l10n.t(Projects.projectCommitsAhead, mapOf("count" to it, "main" to main)) }
        if (branch) view.text("lastUpstreamSyncAt")?.let { ProjectTime.ago(it, now, l10n) }?.let { facts += l10n.t(Projects.projectSyncedWith, mapOf("main" to main, "ago" to it)) }
        val candidateLine = activeCandidateSummary(view, now, l10n)
        if (candidateLine != null) {
            facts += candidateLine
        } else {
            facts += "${l10n.t(Projects.projectRunningJobs)} ${view.n("integratingCount")} · ${l10n.t(Projects.projectQueuedJobs)} ${view.n("queuedCount")}"
            facts += "${l10n.t(Projects.projectLastLandingCheck)} ${l10n.t(when (view.text("mergeCheckOnTip")) {
                "PASSING" -> Projects.projectTipPassing; "FAILING" -> Projects.projectTipFailing; else -> Projects.projectTipNotChecked })}"
        }
        return facts
    }

    // MARK: tasks
    fun workState(t: JsonObject): String {
        t.text("workState")?.let { return it }
        if (t.text("completionPolicy") == "VERIFICATION_PASSED" && (t["verifiesTaskId"] == null || t["verifiesTaskId"] is JsonNull)) return "AWAITING_VERIFICATION"
        return when (val status = t.text("status")) { "DONE", "CANCELLED", "FAILED" -> status; "IN_PROGRESS" -> "RUNNING"; else -> "BLOCKED" }
    }
    fun waitsForLanding(t: JsonObject) = t.text("dependencyState") != "READY" && (t.number("landingWaitCount") ?: 0) > 0
    /** An AGENT_PUSH task not yet seen on its line (§10.9) has no receipt either, so it waits with the work still landing. */
    private val integratingStates = setOf("QUEUED", "RUNNING", "CONFLICT", "CHECK_FAILED", "ERROR", "FIXING", "AWAITING_OWNER", "AWAITING_OBSERVATION")
    /** The task's own work session that is fixing its landing (revision 42, §12.7: `integration.state = FIXING`), which its row opens. */
    fun fixingSession(t: JsonObject): String? = t.obj("integration")?.takeIf { it.text("state") == "FIXING" }?.text("workSessionId")?.takeIf { it.isNotEmpty() }
    private val landedStates = setOf("ON_INTEGRATION_LINE", "ON_UPSTREAM")
    /** "integrating" / "landed" for a done task, by its integration state. */
    fun integrationStage(t: JsonObject): String? {
        if (workState(t) != "DONE") return null
        val state = t.obj("integration")?.text("state") ?: return null
        return if (state in integratingStates) "integrating" else if (state in landedStates) "landed" else null
    }
    /** A running task whose background jobs have said nothing for ten minutes (`runStalled`; web `RUN_STALLED`). */
    val runStalled get() = en.t(Projects.projectRunStalled)
    /** A task set to start by hand (`autoRunWhenReady: false`), as its row says it: the Project started card's words for the same
     * tasks. Web's `PROJECT_TASK_STARTS_BY_HAND`, OrbitKit's `ProjectPage.startsByHand`. */
    val startsByHand get() = en.t(Projects.startTaskByHand)
    private val runReasonLabel = mapOf("TURN" to Projects.projectRunReasonTurn, "BACKGROUND_JOB" to Projects.projectRunReasonBackground,
        "WAITING" to Projects.projectRunReasonWaiting)
    /** What a running task says it is doing: "Running · Background job", and "· no output 10+ min" when it stalled; null when the
     * server gave no reason. Web's and OrbitKit's `runningLabel`. */
    fun runningLabel(runReason: String?, runStalled: Boolean, l10n: OrbitL10n = en): String? {
        if (runReason.isNullOrEmpty()) return null
        val label = "${l10n.t(Common.running)} · ${runReasonLabel[runReason]?.let { l10n.t(it) } ?: runReason}"
        return if (runStalled) "$label · ${l10n.t(Projects.projectRunStalled)}" else label
    }
    fun workTag(t: JsonObject, l10n: OrbitL10n = en): Tag? {
        val state = workState(t)
        // Held for a person to start (G5): said on the row in the Project started card's words. `false`, not absent — an older server
        // sends no flag, and that is no claim.
        if (t["autoRunWhenReady"] == JsonPrimitive(false) && (state == "READY" || (state == "BLOCKED" && !waitsForLanding(t))))
            return if (state == "READY") Tag(l10n.t(Projects.projectWorkReadyByHand), TagTone.WARNING) else Tag(l10n.t(Projects.projectWorkBlockedByHand), TagTone.NEUTRAL)
        return workTagByState(t, state, l10n)
    }
    private fun workTagByState(t: JsonObject, state: String, l10n: OrbitL10n): Tag? = when (state) {
        "READY" -> Tag(l10n.t(if (t.flag("autoRunWhenReady")) Projects.projectWorkReadyAutomatic else Projects.projectWorkReadyNow), TagTone.WARNING)
        // A stalled run (G4) says so on its row as well as in the run queue.
        "RUNNING" -> if (t.flag("runStalled")) Tag(l10n.t(Projects.projectWorkRunningStalled), TagTone.WARNING) else Tag(l10n.t(Common.running), TagTone.BRAND)
        "BLOCKED" -> if (waitsForLanding(t)) null else Tag(l10n.t(Projects.projectWorkBlocked), TagTone.NEUTRAL)
        "AWAITING_VERIFICATION" -> Tag(l10n.t(when (t.text("verificationState")) {
            "FAILED" -> Projects.projectVerificationFailed; "MISSING" -> Projects.projectVerifierMissing; "RUNNING" -> Projects.projectAwaitingVerifierRunning
            "BLOCKED" -> Projects.projectAwaitingVerifierBlocked; "PASSED" -> Projects.projectAwaitingApplyingResult; else -> Projects.projectAwaitingVerification
        }), if (t.text("verificationState") == "FAILED") TagTone.DANGER else TagTone.VERIFICATION)
        "FAILED" -> Tag(l10n.t(Common.statusFailed), TagTone.DANGER)
        else -> null
    }
    fun integrationTag(t: JsonObject, ref: String?, upstreamRef: String?, l10n: OrbitL10n = en): Tag? {
        if (waitsForLanding(t)) return Tag(l10n.t(Projects.projectWaitsToLand, mapOf("count" to t.n("landingWaitCount"))), TagTone.NEUTRAL)
        val integration = t.obj("integration") ?: return null
        val you = integration.text("handler") == "OWNER"
        return when (integration.text("state")) {
            "QUEUED" -> Tag(l10n.t(Projects.projectLandingQueued), TagTone.NEUTRAL)
            "RUNNING" -> if (integration["checksRunningForMs"] == null || integration["checksRunningForMs"] is JsonNull) Tag(l10n.t(Projects.projectLandingIntegrating), TagTone.BRAND)
                else Tag(l10n.t(Projects.projectLandingChecking), TagTone.BRAND)
            "CONFLICT" -> Tag(l10n.t(if (you) Projects.projectLandingConflictYou else Projects.projectLandingConflictCoordinator), TagTone.DANGER)
            "CHECK_FAILED" -> Tag(l10n.t(if (you) Projects.projectLandingChecksFailedYou else Projects.projectLandingChecksFailedCoordinator), TagTone.DANGER)
            "ERROR" -> Tag(l10n.t(if (you) Projects.projectLandingErrorYou else Projects.projectLandingErrorCoordinator), TagTone.DANGER)
            // Revision 42 (board ④ e ②): its own session is fixing it, which asks nothing of anyone else.
            "FIXING" -> Tag(l10n.t(Projects.projectLandingFixing), TagTone.VERIFICATION)
            "AWAITING_OWNER" -> Tag(l10n.t(Projects.projectLandingAwaitingApproval), TagTone.WARNING)
            "AWAITING_OBSERVATION" -> Tag(waitingToBeSeenOn(upstreamRef ?: "main", integration.text("deliveredSha"), l10n), TagTone.NEUTRAL)
            "ON_INTEGRATION_LINE" -> Tag(ref?.let { l10n.t(Projects.projectLandedOn, mapOf("branch" to it)) } ?: l10n.t(Projects.projectLandedOnProjectBranch), TagTone.SUCCESS)
            "ON_UPSTREAM" -> Tag(l10n.t(Projects.projectLandedOn, mapOf("branch" to (upstreamRef ?: "main"))), TagTone.SUCCESS)
            else -> null
        }
    }
    /** §10.9's second segment for an AGENT_PUSH task its line has not been seen to carry yet: "Waiting to be seen on main · 9f1c2ab" —
     * the commit it was delivered as, short — and the words alone while that commit is not frozen (`deliveredSha` null). Once seen, the
     * row reads `On <branch>` (the browser's `waitingToBeSeenOn`). */
    fun waitingToBeSeenOn(branch: String, deliveredSha: String?, l10n: OrbitL10n = en): String {
        val words = l10n.t(Projects.projectWaitingToBeSeen, mapOf("branch" to branch))
        return if (deliveredSha.isNullOrEmpty()) words else "$words · ${deliveredSha.take(7)}"
    }
    /** The web's bands, the server's order kept inside each (`taskGroups`). */
    fun taskGroups(items: List<JsonObject>, l10n: OrbitL10n = en): List<TaskGroup> {
        val running = mutableListOf<JsonObject>(); val integrating = mutableListOf<JsonObject>(); val ready = mutableListOf<JsonObject>()
        val awaiting = mutableListOf<JsonObject>(); val failed = mutableListOf<JsonObject>(); val landing = mutableListOf<JsonObject>()
        val landed = mutableListOf<JsonObject>(); val settled = mutableListOf<JsonObject>(); val byLevel = sortedMapOf<Int, MutableList<JsonObject>>()
        items.forEach { task ->
            val stage = integrationStage(task); val state = workState(task)
            when {
                state == "RUNNING" -> running += task
                stage == "integrating" -> integrating += task
                stage == "landed" -> landed += task
                state == "READY" -> ready += task
                state == "AWAITING_VERIFICATION" -> awaiting += task
                state == "FAILED" -> failed += task
                state == "DONE" || state == "CANCELLED" -> settled += task
                waitsForLanding(task) -> landing += task
                else -> byLevel.getOrPut(task.number("topoLevel") ?: 0) { mutableListOf() } += task
            }
        }
        return buildList {
            fun add(key: String, heading: String, tasks: List<JsonObject>, settled: Boolean = false) { if (tasks.isNotEmpty()) add(TaskGroup(key, heading, tasks, settled)) }
            add("running", l10n.t(Common.running), running)
            add("integrating", l10n.t(Projects.projectGroupPendingLanding), integrating)
            add("ready", l10n.t(Projects.projectWorkReadyNow), ready)
            add("awaiting-verification", l10n.t(Projects.projectGroupAwaitingVerification), awaiting)
            add("failed", l10n.t(Projects.projectGroupFailed), failed)
            add("waiting-for-landing", l10n.t(Projects.projectGroupWaitingForLanding), landing)
            byLevel.forEach { (level, tasks) -> add("level-$level",
                if (level == 0) l10n.t(Projects.projectGroupBlocked) else l10n.t(Projects.projectGroupBlockedLevel, mapOf("level" to level.toString())), tasks) }
            add("landed", l10n.t(Projects.projectGroupLanded), landed)
            add("settled", l10n.t(Projects.projectGroupSettled), settled, settled = true)
        }
    }
    /** [noLine]: the project started with no line (§12.16), and its rows have no landing segment. [heading] is the band's heading in
     * the same language as [l10n], so a tag that repeats it is left out. */
    fun rowTags(task: JsonObject, heading: String, ref: String?, upstreamRef: String?, noLine: Boolean = false, l10n: OrbitL10n = en): List<Tag> = buildList {
        workTag(task, l10n)?.let { lane -> if (lane.text != heading && !heading.startsWith(lane.text + " · ")) add(lane) }
        if (!noLine) integrationTag(task, ref, upstreamRef, l10n)?.let(::add)
    }
    fun taskGlyph(t: JsonObject) = when (t.text("status")) { "IN_PROGRESS" -> Glyph.DISC; "OPEN" -> Glyph.TRIANGLE; "DONE" -> Glyph.CHECK; "FAILED" -> Glyph.CROSS; else -> Glyph.SQUARE }

    // MARK: work overview when the work is not moving
    fun manualReady(queue: JsonObject?, status: String, started: Boolean?, paused: Boolean): JsonObject? {
        if (status != "OPEN" || started == false || paused) return null
        return queue?.obj("manualReady")?.takeIf { (it.number("count") ?: 0) > 0 }
    }
    val manualReadyTitle get() = en.t(Projects.projectManualReadyTitle)
    val manualReadyPress get() = en.t(Projects.projectOpenTask)
    fun manualReadySentence(count: Int, l10n: OrbitL10n = en) = l10n.t(Projects.projectManualReady, mapOf("count" to count))
    fun wrappingUp(status: String, b: JsonObject, inFlight: JsonObject?): Boolean =
        status == "OPEN" && b.n("running") == 0 && b.n("ready") == 0 && b.n("blocked") == 0 && b.n("awaitingVerification") == 0 && b.n("failed") == 0 &&
            b.n("done") + b.n("cancelled") > 0 && b.n("integrating") == 0 && b.n("onIntegrationLine") == 0 && inFlight == null
    val wrapUpTitle get() = en.t(Projects.projectWrapUpTitle)
    fun wrapUpSentence(settled: Int, l10n: OrbitL10n = en) = l10n.t(Projects.projectWrapUp, mapOf("count" to settled))

    // MARK: blockers
    private val blockerReasonHeadlines = mapOf(
        "OUTSIDE_DECLARED_SCOPE" to Triple(Projects.projectBlockerNeedsApproval, TagTone.WARNING, Projects.projectBlockerOutsideScope),
        "ACCEPTANCE_STANDARD_MOVED" to Triple(Projects.projectBlockerStandardMoved, TagTone.WARNING, Projects.projectBlockerCriterionChanged),
        "CRITERION_EXEMPTION_ARGUED" to Triple(Projects.projectBlockerNeedsDecision, TagTone.WARNING, Projects.projectBlockerExemption),
        "MERGE_REFUSED_BY_GIT" to Triple(Projects.projectBlockerMergeConflict, TagTone.DANGER, Projects.projectBlockerGitRefused),
    )
    /** The web's `KIND_TITLE` (ProjectBlockers.tsx): each kind's words, the same English its code read as words would give. */
    private val blockerKindTitle = mapOf(
        "WHO_UNRESOLVED" to Projects.projectBlockerKindWhoUnresolved,
        "WHO_NOT_IN_TEAM" to Projects.projectBlockerKindWhoNotInTeam,
        "WHO_DISABLED" to Projects.projectBlockerKindWhoDisabled,
        "PROVIDER_UNAVAILABLE" to Projects.projectBlockerKindProviderUnavailable,
        "RUNTIME_REQUIREMENT_UNMET" to Projects.projectBlockerKindRuntimeUnmet,
        "NO_PROJECT_WORKSPACE" to Projects.projectBlockerKindNoWorkspace,
        "NO_MATCHING_RUNNER" to Projects.projectBlockerKindNoRunner,
        "TEST_FAILED" to Projects.projectBlockerKindTestFailed,
        "VERIFICATION_FAILED" to Projects.projectBlockerKindVerificationFailed,
        "BUDGET_EXHAUSTED" to Projects.projectBlockerKindBudgetExhausted,
        "AWAITING_USER_APPROVAL" to Projects.projectBlockerKindAwaitingApproval,
        "AWAITING_USER_INPUT" to Projects.projectBlockerKindAwaitingInput,
        "POLICY_MANUAL_HOLD" to Projects.projectBlockerKindManualHold,
        "DEPENDENCY_CYCLE" to Projects.projectBlockerKindDependencyCycle,
        "COORDINATOR_UNAVAILABLE" to Projects.projectBlockerKindCoordinatorUnavailable,
        "COORDINATOR_NO_PROGRESS" to Projects.projectBlockerKindCoordinatorNoProgress,
        "HUMAN_DECISION_REQUIRED" to Projects.projectBlockerKindHumanDecision,
        "UNKNOWN_FAILURE" to Projects.projectBlockerKindUnknownFailure,
    )
    private fun reason(blocker: JsonObject) = blocker.obj("detail")?.text("reason")
    fun blockerHeadline(blocker: JsonObject, l10n: OrbitL10n = en): BlockerHeadline {
        reason(blocker)?.let { blockerReasonHeadlines[it] }?.let { (title, tone, what) -> return BlockerHeadline(l10n.t(title), tone, l10n.t(what)) }
        val (tag, tone) = when (blocker.text("owner")) {
            "USER" -> l10n.t(Common.needsYou) to TagTone.WARNING
            "COORDINATOR" -> l10n.t(Projects.projectCoordinator) to TagTone.BRAND
            else -> l10n.t(Projects.projectBlockerOwnerSystem) to TagTone.NEUTRAL
        }
        val kind = blocker.text("kind").orEmpty()
        // A refused source says why in the words the run's own card uses (A08-5; iOS 698b707ea).
        if (kind == SessionRunStart.unresolvedBlockerKind) return BlockerHeadline(tag, tone,
            SessionRunStart.refusalProse(blocker.obj("detail")?.text("fixAction"), l10n).first)
        blockerKindTitle[kind]?.let { return BlockerHeadline(tag, tone, l10n.t(it)) }
        val words = kind.lowercase().split("_").filter { it.isNotEmpty() }.joinToString(" ")
        return BlockerHeadline(tag, tone, if (words.isEmpty()) kind else words.replaceFirstChar { it.uppercase() })
    }
    fun blockerSubjectLine(blocker: JsonObject, l10n: OrbitL10n = en): String? {
        val parts = listOfNotNull(blocker.text("subjectTitle")?.takeIf { it.isNotEmpty() }) +
            if (reason(blocker) == "ACCEPTANCE_STANDARD_MOVED" && blocker.number("criterionOrdinal") != null && blocker.number("criterionRevision") != null)
                listOf(l10n.t(Projects.projectBlockerCriterionRevision,
                    mapOf("ordinal" to blocker.number("criterionOrdinal").toString(), "revision" to blocker.number("criterionRevision").toString()))) else emptyList()
        return parts.takeIf { it.isNotEmpty() }?.joinToString(" · ")
    }
    private val blockerDecisions = mapOf(
        "CRITERION_EXEMPTION_ARGUED" to Triple(Projects.projectBlockerAskExemption, Projects.projectBlockerAcceptExplanation, Projects.projectBlockerLeaveOpen),
        "OUTSIDE_DECLARED_SCOPE" to Triple(Projects.projectBlockerAskFiles, Projects.projectBlockerAcceptFiles, Projects.projectBlockerLeaveOpen),
        "ACCEPTANCE_STANDARD_MOVED" to Triple(Projects.projectBlockerAskCriterion, Projects.projectBlockerConfirmCriterion, Projects.projectBlockerLeaveOpen),
        "MERGE_REFUSED_BY_GIT" to Triple(Projects.projectBlockerAskConflict, Projects.projectBlockerConflictResolved, Projects.projectBlockerLeaveOpen),
    )
    fun blockerDecision(blocker: JsonObject, l10n: OrbitL10n = en) = reason(blocker)?.let { blockerDecisions[it] }
        ?.let { (question, accept, keep) -> BlockerDecision(l10n.t(question), l10n.t(accept), l10n.t(keep)) }
    fun blockerPathsLine(paths: List<String>): String? {
        val first = paths.firstOrNull() ?: return null
        val folder = first.lastIndexOf('/').let { if (it >= 0) first.substring(0, it + 1) else "" }
        val shown = paths.take(2).mapIndexed { index, path ->
            val rest = path.drop(folder.length)
            if (index > 0 && folder.isNotEmpty() && path.startsWith(folder) && '/' !in rest) rest else path
        }
        val hidden = paths.size - shown.size
        return (shown + if (hidden > 0) listOf("+$hidden") else emptyList()).joinToString(" · ")
    }
    fun blockerSince(firstSeenAt: String?, now: Instant, l10n: OrbitL10n = en): String {
        val at = firstSeenAt?.let(ProjectTime::parse) ?: return l10n.t(Projects.projectSinceNow)
        val elapsed = seconds(at, now)
        return when {
            elapsed < 60 -> l10n.t(Projects.projectSinceNow)
            elapsed < 3_600 -> l10n.t(Projects.projectSinceMinutes, mapOf("count" to (elapsed / 60).toInt().toString()))
            elapsed < 86_400 -> l10n.t(Projects.projectSinceHours, mapOf("count" to (elapsed / 3_600).toInt().toString()))
            else -> l10n.t(Projects.projectSinceDays, mapOf("count" to (elapsed / 86_400).toInt().toString()))
        }
    }
    fun blockerResolution(blocker: JsonObject, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en, reader: TeamAccounts.Reader? = null): String {
        val whenText = blocker.text("resolvedAt")?.let(ProjectTime::parse)?.atZone(zone)?.let { " (%02d-%02d %02d:%02d)".format(it.monthValue, it.dayOfMonth, it.hour, it.minute) } ?: ""
        val note = blocker.text("resolutionNote")?.trim().orEmpty()
        return when (blocker.text("resolvedBy")) {
            "AUTO" -> l10n.t(Projects.projectBlockerAutoResolved, mapOf("note" to note.ifEmpty { l10n.t(Projects.projectBlockerConditionGone) }, "when" to whenText))
            "USER" -> mapOf("note" to note.ifEmpty { l10n.t(Projects.projectBlockerNoReason) }, "when" to whenText).let { said ->
                reader?.decidedBy(blocker.text("resolvedByUserId"), l10n)?.let { l10n.t(Projects.projectBlockerResolvedByMember, said + ("name" to it)) }
                    ?: l10n.t(Projects.projectBlockerResolvedByYou, said)
            }
            "COORDINATOR" -> if (note.isEmpty()) l10n.t(Projects.projectBlockerResolvedByCoordinator, mapOf("when" to whenText))
                else l10n.t(Projects.projectBlockerResolvedByCoordinatorNote, mapOf("note" to note, "when" to whenText))
            else -> l10n.t(Projects.projectBlockerResolved, mapOf("when" to whenText))
        }
    }
    fun blockersOpen(count: Int, l10n: OrbitL10n = en) = l10n.t(Projects.projectBlockersOpen, mapOf("count" to count.toString()))
    fun blockerName(blocker: JsonObject, l10n: OrbitL10n = en) =
        listOf(blockerHeadline(blocker, l10n).title, blocker.text("subjectTitle").orEmpty()).filter { it.isNotEmpty() }.joinToString(" · ")
    fun blockerResolvedLine(blocker: JsonObject, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en, reader: TeamAccounts.Reader? = null) =
        "${blockerName(blocker, l10n)} — ${blockerResolution(blocker, zone, l10n, reader)}"
    fun blockersResolvedSummary(blockers: JsonObject, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en, reader: TeamAccounts.Reader? = null): String? {
        val count = blockers.number("resolvedCount") ?: 0
        val latest = blockers.objects("resolved").firstOrNull()
        if (count <= 0 || latest == null) return null
        return l10n.t(Projects.projectBlockersResolved, mapOf("count" to count.toString(), "line" to blockerResolution(latest, zone, l10n, reader)))
    }
    val resolveBlockerNote get() = en.t(Projects.projectBlockerRecords)
    val blockerDecisionLabel get() = en.t(Projects.projectBlockerYourDecision)
    val blockerArgumentLabel get() = en.t(Projects.projectAgentExplanation)
    val blockerCriterionLabel get() = en.t(Projects.projectCurrentCriterion)
    val blockerFilesLabel get() = en.t(Projects.projectBlockerFiles)
    const val blockerReasonLimit = 2000
    fun resolveBlockerMessage(blocker: JsonObject, l10n: OrbitL10n = en): String {
        val r = reason(blocker)
        val argument = blocker.text("agentArgument")?.trim().orEmpty()
        val criterion = blocker.text("criterionText")?.trim().orEmpty()
        val paths = blocker.obj("detail")?.strings("paths").orEmpty()
        return buildList {
            add(blockerName(blocker, l10n))
            blockerDecision(blocker, l10n)?.let { add("${l10n.t(Projects.projectBlockerYourDecision)}\n${it.question}") }
            if (r == "CRITERION_EXEMPTION_ARGUED" && argument.isNotEmpty()) add("${l10n.t(Projects.projectAgentExplanation)}\n$argument")
            if ((r == "CRITERION_EXEMPTION_ARGUED" || r == "ACCEPTANCE_STANDARD_MOVED") && criterion.isNotEmpty())
                add("${l10n.t(Projects.projectCurrentCriterion)}\n$criterion")
            if (paths.isNotEmpty()) add((listOf(l10n.t(Projects.projectBlockerFiles)) + paths).joinToString("\n"))
            add("${l10n.t(Projects.projectBlockerRecords)}.")
        }.joinToString("\n\n")
    }
    fun resolveBlockerPress(blocker: JsonObject, l10n: OrbitL10n = en) =
        l10n.t(if (blockerDecision(blocker) == null) Projects.projectBlockerResolveEllipsis else Projects.projectBlockerReview)
    fun resolveBlockerTitle(blocker: JsonObject, l10n: OrbitL10n = en) =
        l10n.t(if (blockerDecision(blocker) == null) Projects.projectBlockerResolveTitle else Projects.projectBlockerReviewTitle)
    fun resolveBlockerQuestion(blocker: JsonObject, l10n: OrbitL10n = en) =
        l10n.t(if (blockerDecision(blocker) == null) Projects.projectBlockerWhyGone else Projects.projectBlockerWhatVerified)
    fun resolveBlockerConfirm(blocker: JsonObject, l10n: OrbitL10n = en) = blockerDecision(blocker, l10n)?.acceptLabel ?: l10n.t(Projects.projectBlockerResolve)
    fun resolveBlockerKeep(blocker: JsonObject, l10n: OrbitL10n = en) = blockerDecision(blocker, l10n)?.keepLabel ?: l10n.t(Common.cancel)

    // MARK: run queue
    fun queueSummary(q: JsonObject, l10n: OrbitL10n = en): String {
        fun count(key: String, field: String) = l10n.t(key, mapOf("count" to q.n(field).toString()))
        val parts = buildList {
            if (q.n("runningCount") > 0) add(count(Projects.projectQueueRunning, "runningCount"))
            if (q.n("queuedCount") > 0) add(count(Projects.projectQueueQueued, "queuedCount"))
            add(count(Projects.projectQueueReady, "readyCount"))
            if (q.n("pausedCount") > 0) add(count(Projects.projectQueueReadyPaused, "pausedCount"))
        }
        val active = q.n("runningCount") + q.n("queuedCount") > 0
        val ranking = l10n.t(if (q.obj("impactTruncated") != null) (if (active) Projects.projectQueueOrderActiveStable else Projects.projectQueueOrderStable)
            else if (active) Projects.projectQueueOrderReadyByImpact else Projects.projectQueueOrderByImpact)
        return (parts + ranking).joinToString(" · ")
    }
    fun queueHelp(q: JsonObject, l10n: OrbitL10n = en) = buildList {
        if (q.n("runningCount") + q.n("queuedCount") > 0) add(l10n.t(Projects.projectQueueHelpActive))
        if (q.n("readyCount") > 0) add(l10n.t(Projects.projectQueueHelpReady))
        if (q.n("pausedCount") > 0) add(l10n.t(Projects.projectQueueHelpPaused))
    }.joinToString(" ")
    val queueEmpty get() = en.t(Projects.projectRunQueueEmpty)
    fun queueImpactTruncated(maxTasks: Int, l10n: OrbitL10n = en) = l10n.t(Projects.projectImpactNotComputed) to
        l10n.t(Projects.projectImpactNotComputedBody, mapOf("count" to maxTasks.toString()))
    fun queueRowState(item: JsonObject, l10n: OrbitL10n = en) = when (item.text("runState")) {
        "RUNNING" -> runningLabel(item.text("runReason"), item.flag("runStalled"), l10n) ?: l10n.t(Projects.projectWorkInProgress)
        "QUEUED" -> l10n.t(Projects.projectWaitingForRunner)
        "PAUSED" -> l10n.t(Projects.projectListPaused).let { paused -> item.obj("pausedList")?.text("title")?.takeIf { it.isNotEmpty() }?.let { "$paused · $it" } ?: paused }
        else -> l10n.t(Projects.projectPrerequisitesComplete)
    }
    fun queueImpact(item: JsonObject, l10n: OrbitL10n = en): String {
        val n = item.number("downstreamBlocked") ?: return l10n.t(when (item.text("runState")) {
            "READY" -> Projects.projectReadyNow; "PAUSED" -> Projects.projectReadyAfterResume; else -> Projects.projectImpactNotRanked })
        return l10n.t(Projects.projectUnblocks, mapOf("count" to n))
    }
    val runPress get() = en.t(Projects.projectRun)
    val runPressStarting get() = en.t(Projects.projectRunStarting)
    val openRunSession get() = en.t(Projects.projectOpenSession)
    val resumeListPress get() = en.t(Projects.projectResumeList)
    /** Sent to the server as the resume's note: English, whatever the reader's language. */
    const val resumeListNote = "Resumed from the project Run queue"
    fun queueRowTag(state: String?, l10n: OrbitL10n = en) =
        l10n.t(when (state) { "RUNNING" -> Common.running; "PAUSED" -> Projects.projectPaused; else -> Projects.projectQueued })
    fun resumeListQuestion(list: JsonObject, l10n: OrbitL10n = en) = l10n.t(Projects.projectResumeTitle, mapOf("title" to list.text("title").orEmpty()))
    fun resumeListDetail(item: JsonObject, l10n: OrbitL10n = en): String {
        val list = item.obj("pausedList") ?: return l10n.t(Projects.projectResumeNeeded)
        val auto = list.n("autoRunReadyCount")
        val immediate = if (auto > 0) l10n.t(Projects.projectResumeImmediate, mapOf("count" to auto)) else ""
        return l10n.t(Projects.projectResumeBody, mapOf("count" to list.n("readyCount"), "immediate" to immediate))
    }

    // MARK: the ⋯ menu's status questions (ProjectsView.swift)
    fun confirmTitle(status: String, title: String, l10n: OrbitL10n = en) = l10n.t(when (status) {
        "DONE" -> Projects.projectPressDoneTitle; "CANCELLED" -> Projects.projectPressCancelTitle; else -> Projects.projectPressReopenTitle
    }, mapOf("project" to title))
    fun confirmButton(status: String, l10n: OrbitL10n = en) =
        l10n.t(when (status) { "DONE" -> Projects.projectPressDone; "CANCELLED" -> Projects.projectPressCancel; else -> Projects.projectPressReopen })
    fun confirmMessage(status: String, doc: JsonObject, buckets: JsonObject?, l10n: OrbitL10n = en): String = when (status) {
        "DONE" -> ProjectDone.recordAsDoneTally(doc)
        "CANCELLED" -> {
            val unfinished = buckets?.let { it.n("running") + it.n("ready") + it.n("blocked") + it.n("awaitingVerification") + it.n("failed") } ?: 0
            "${l10n.t(Projects.projectPressCancelUnfinished, mapOf("count" to unfinished))} ${l10n.t(Projects.projectNativeRunNotStopped)}"
        }
        else -> l10n.t(Projects.projectNativeReopenBody)
    }
    enum class MenuAction(private val key: String) {
        START(Projects.projectMenuStart),
        DONE(Projects.projectPressDoneEntry),
        CANCELLED(Projects.projectPressCancelEntry),
        REOPEN(Projects.projectPressReopenEntry),
        DELETE(Projects.projectMenuDelete);
        val label: String get() = label(en)
        fun label(l10n: OrbitL10n) = l10n.t(key)
        companion object {
            val moreLabel get() = en.t(Projects.projectMoreActions)
        }
    }
    fun menuStatusActions(status: String, started: Boolean?): List<MenuAction> {
        if (status != "OPEN") return listOf(MenuAction.REOPEN)
        return (if (started == false) listOf(MenuAction.START) else emptyList()) + listOf(MenuAction.DONE, MenuAction.CANCELLED)
    }
    fun menuOffersDelete(taskCount: Int) = taskCount == 0
    fun deleteTitle(title: String, l10n: OrbitL10n = en) = l10n.t(Projects.projectDeleteTitle, mapOf("title" to title))
    val deleteMessage get() = en.t(Projects.projectDeleteBody)
    val deleteConfirm get() = en.t(Common.delete)
    val gone get() = en.t(Projects.projectNativeGone)
    val goneDetail get() = en.t(Projects.projectNativeGoneDetail)
    val loadFailed get() = en.t(Projects.projectNativeLoadFailed)
    val listLoadFailed get() = en.t(Projects.projectNativeListLoadFailed)
    val listLoadFailedDetail get() = en.t(Projects.projectNativeListLoadFailedDetail)
    val noProjects get() = en.t(Projects.projectNativeNoProjects)
    val noProjectsDetail get() = en.t(Projects.projectNativeNoProjectsDetail)
    val searchProjects get() = en.t(Projects.projectSearchLabel)
}

/** "Start this project?" as the project page, the owner's sheet and the coordinator's card say it — OrbitKit's
 * `StartProject` (StartProject.swift, ProjectRunSettings.swift) with `CriteriaDecision.swift`'s seal words. */
object StartProjectCopy : StartProjectWords(OrbitL10n(UiLanguage.EN)) {
    const val maxConcurrentTasks = 100
    /** The project branch as the first option names it, without `refs/heads/`: the one the request names, else the server's default
     * ([defaultProjectBranchName], a full ref), else `project/<id>` for a server that sends neither. */
    fun branch(projectBranchName: String?, defaultProjectBranchName: String?, projectId: String) =
        (projectBranchName ?: defaultProjectBranchName ?: "refs/heads/project/$projectId").removePrefix("refs/heads/")

    data class ComesToYouItem(val text: String, val detail: String? = null)
    // The plan, by level.
    /** What the plan calls a task: the marker or code its title opens with, else the title, cut short. */
    fun planTaskLabel(title: String): String {
        val text = title.trim()
        val points = text.codePoints().toArray()
        points.firstOrNull()?.let { first -> if (first in 0x2460..0x2473 || first in 0x2776..0x277F) return String(Character.toChars(first)) }
        leadingMarker(points)?.let { return it }
        leadingCode(points)?.let { return it }
        if (points.size <= 24) return text
        return String(points, 0, 23) + "…"
    }
    /** Swift's `Unicode.Scalar.Properties.isWhitespace`: the White_Space property. */
    private fun white(c: Int) = c in 0x09..0x0D || c == 0x20 || c == 0x85 || c == 0xA0 || c == 0x1680 || c in 0x2000..0x200A ||
        c == 0x2028 || c == 0x2029 || c == 0x202F || c == 0x205F || c == 0x3000
    private fun digit(c: Int) = c in '0'.code..'9'.code
    private fun among(c: Int, set: String) = set.codePoints().anyMatch { it == c }
    /** One ASCII letter or one or two digits, then `.`, `)`, `:` or `：`, or spaces and a lone `· - – — : ： |`. */
    private fun leadingMarker(s: IntArray): String? {
        val first = s.firstOrNull() ?: return null
        val lengths = when {
            first < 128 && Character.isLetter(first) -> listOf(1)
            digit(first) -> if (s.size > 1 && digit(s[1])) listOf(2, 1) else listOf(1)
            else -> return null
        }
        fun separatorFollows(p: Int): Boolean {
            if (p >= s.size) return false
            if (among(s[p], ".):：")) return true
            var q = p
            while (q < s.size && white(s[q])) q++
            if (q <= p || q >= s.size || !among(s[q], "·-–—:：|")) return false
            return q + 1 == s.size || white(s[q + 1])
        }
        return lengths.firstOrNull { separatorFollows(it) }?.let { String(s, 0, it) }
    }
    /** A capital, one or two digits and at most one small letter — "P1", "D12", "P1a" — then `.`, `)`, `:`, `：` or a space. */
    private fun leadingCode(s: IntArray): String? {
        if (s.size <= 2 || s[0] !in 'A'.code..'Z'.code || !digit(s[1])) return null
        var length = if (digit(s[2])) 3 else 2
        if (length < s.size && s[length] in 'a'.code..'z'.code) length++
        if (length >= s.size || !(among(s[length], ".):：") || white(s[length]))) return null
        return String(s, 0, length)
    }
    /** A task's title without the label the plan calls it by: "P1a · wiki-worker …" → "wiki-worker …". */
    fun planTaskRest(title: String, label: String): String {
        val text = title.trim()
        if (label == text || !text.startsWith(label)) return text
        var rest = text.substring(label.length).codePoints().toArray().dropWhile(::white)
        if (rest.isNotEmpty() && among(rest.first(), ".):：·-–—|")) rest = rest.drop(1)
        val trimmed = rest.dropWhile(::white)
        return if (trimmed.isEmpty()) text else String(trimmed.toIntArray(), 0, trimmed.size)
    }
    data class PlanTask(val id: String, val title: String, val after: List<String> = emptyList(), val completionCriterion: String? = null,
        val autoRunWhenReady: Boolean? = null)
    /** One task as a level lists it: `now` — first level and not set to start by hand; `you` — the owner confirms it. */
    data class LevelTask(val id: String, val label: String, val title: String, val now: Boolean, val you: Boolean)
    data class NamedTask(val label: String, val title: String)
    /** A task sits one level after the deepest of what it waits on; an edge out of the plan waits on nothing, a cycle is cut. */
    fun planLevels(tasks: List<PlanTask>): List<List<LevelTask>> {
        val known = tasks.map { it.id }.toSet()
        val prerequisites = tasks.associate { task -> task.id to task.after.filter { it in known && it != task.id }.distinct() }
        val level = mutableMapOf<String, Int>()
        fun depth(id: String, seen: MutableSet<String>): Int {
            level[id]?.let { return it }
            if (!seen.add(id)) return 0
            val at = prerequisites[id].orEmpty().maxOfOrNull { 1 + depth(it, seen) } ?: 0
            level[id] = at
            return at
        }
        val levels = mutableListOf<MutableList<LevelTask>>()
        tasks.forEach { task ->
            val at = depth(task.id, mutableSetOf())
            while (levels.size <= at) levels += mutableListOf<LevelTask>()
            levels[at] += LevelTask(task.id, planTaskLabel(task.title), task.title, at == 0 && task.autoRunWhenReady != false,
                task.completionCriterion == "OWNER_CONFIRMED")
        }
        return levels.filter { it.isNotEmpty() }
    }
    /** The shrink down to which the plan is drawn whole (iOS `planGraphMinFit`, the browser's `MIN_FIT_ZOOM`); below it the plan is
     * the wide column's pannable graph or one column's fixed-height preview ([planOutcome]). */
    const val planGraphMinFit = 0.7
    // The start card's other shared numbers (docs/design/start-card-system.md, section 7), in dp, with the fit scale above;
    // StartCardSystemParityTest pins all six across the clients.
    /** The review's layout is compact below this surface width, and regular from it. */
    const val reviewCompactBelow = 720.0
    /** The review's layout is wide from this surface width, and regular below it. */
    const val reviewWideFrom = 1100.0
    /** The plan column in the wide layout. */
    const val reviewPlanColumn = 680.0
    /** The scale the pannable plan graph opens at. */
    const val planGraphReadableScale = 0.75
    /** The fixed height of the one-column plan preview. */
    const val planPreviewHeight = 260.0
    /** The plan drawn as the project page's task graph: its layout, the edges it routes and the shrink it is drawn at. */
    data class PlanGraph(val layout: ProjectGraphLayout.Layout, val edges: List<GraphEdge>, val scale: Double)

    // The review surface (docs/design/start-card-system.md, sections 3 to 6).
    /** The control that opens the full-screen graph; what it says to a screen reader is [openGraphLabel]. */
    const val openGraph = "⤢"
    /** The key hint the primary button carries where the buttons are not stretched (Enter starts while the review is open). */
    const val enterHint = "⏎"

    /** The three layouts, chosen by the review surface's own width (section 3): 720 belongs to regular, 1100 to wide. */
    enum class ReviewLayout { COMPACT, REGULAR, WIDE }
    fun reviewLayout(surfaceWidth: Double): ReviewLayout = when {
        surfaceWidth < reviewCompactBelow -> ReviewLayout.COMPACT
        surfaceWidth < reviewWideFrom -> ReviewLayout.REGULAR
        else -> ReviewLayout.WIDE
    }

    /** How zone C draws (section 4): the whole graph fitted, the pannable graph of the wide column, the fixed-height preview of one
     * column, or the levels — only when there is no graph to draw. [pan] is where the graph opens: its frontier near the top. */
    sealed interface PlanOutcome {
        data class Fitted(val graph: PlanGraph) : PlanOutcome
        data class Pannable(val layout: ProjectGraphLayout.Layout, val edges: List<GraphEdge>, val pan: ProjectGraphLayout.Point) : PlanOutcome
        data class Preview(val layout: ProjectGraphLayout.Layout, val edges: List<GraphEdge>, val pan: ProjectGraphLayout.Point) : PlanOutcome
        data object Levels : PlanOutcome
    }
    /** The rule's one decision, for a plan area [planWidth] dp wide (the column less its padding) in [layout]. A graph that did not
     * come, came cut short or folded, or lays out empty is no graph to draw; anything else is drawn, whatever its size. */
    fun planOutcome(graph: DependencyGraph?, planWidth: Double, layout: ReviewLayout): PlanOutcome {
        if (graph == null || planWidth <= 0 || graph.truncated || graph.marks.any { it.kind != MarkKind.TASK }) return PlanOutcome.Levels
        val (marks, edges) = ProjectGraphLayout.prepare(graph, emptySet())
        if (marks.isEmpty()) return PlanOutcome.Levels
        val drawn = ProjectGraphLayout.layout(marks, edges, ProjectGraphLayout.Direction.TOP_TO_BOTTOM, planWidth)
        val scale = drawn.fit(planWidth)
        if (scale >= planGraphMinFit) return PlanOutcome.Fitted(PlanGraph(drawn, edges, scale))
        // The pannable graph's chip sits over its top edge, so its frontier opens below the chip.
        return if (layout == ReviewLayout.WIDE) PlanOutcome.Pannable(drawn, edges, frontierPan(drawn, planGraphReadableScale, planWidth, top = 48.0))
            else PlanOutcome.Preview(drawn, edges, frontierPan(drawn, planGraphReadableScale, planWidth))
    }
    /** The offset (dp) that opens [layout] at [scale] in a view [viewWidth] wide on its frontier — the tasks ready to run, else the
     * first rank — with their top [top] dp down and their middle in the middle, never past the graph's own sides. */
    fun frontierPan(layout: ProjectGraphLayout.Layout, scale: Double, viewWidth: Double, top: Double = 16.0): ProjectGraphLayout.Point {
        val ready = layout.placements.filter { ProjectGraphLayout.tone(it.mark) == ProjectGraphLayout.Tone.READY }
        val first = ready.ifEmpty { layout.placements.minByOrNull { it.box.y }?.let { lead -> layout.placements.filter { it.box.y == lead.box.y } }.orEmpty() }
        if (first.isEmpty()) return ProjectGraphLayout.Point(0.0, 0.0)
        val y = first.minOf { it.box.y }
        val middle = (first.minOf { it.box.x } + first.maxOf { it.box.maxX }) / 2
        val width = layout.width * scale
        val x = if (width <= viewWidth) (viewWidth - width) / 2 else (viewWidth / 2 - middle * scale).coerceIn(viewWidth - width, 0.0)
        return ProjectGraphLayout.Point(x, top - y * scale)
    }

    /** One row of How it runs (section 5), in the order they are drawn. */
    enum class SettingRow { COORDINATOR, NO_LINE, LINE, DELIVERY, MAIN_BRANCH, AT_MOST }
    /** The rows a draft draws: a request with no line has its one sentence in place of the line, its delivery, and its main branch
     * (ruling D1); Delivery is there only on a main line, and Main branch only for a project with a repository. */
    fun settingRows(draft: Draft): List<SettingRow> = buildList {
        add(SettingRow.COORDINATOR)
        if (draft.line == null) add(SettingRow.NO_LINE) else {
            add(SettingRow.LINE)
            if (draft.line == "MAIN" && draft.deliveryMode != null) add(SettingRow.DELIVERY)
            if (draft.upstream != null) add(SettingRow.MAIN_BRANCH)
        }
        add(SettingRow.AT_MOST)
    }
    /** The value's mark: › closed, ⌄ while its editor is open in place. */
    fun rowChevron(open: Boolean) = if (open) "⌄" else "›"
    /** The plan as the card reads it: `levels` null when the graph came back folded (a plan too big to list). */
    data class PlanView(val count: Int, val levels: List<List<LevelTask>>?, val ownerConfirmed: List<NamedTask> = emptyList(),
        val startsNow: List<String> = emptyList())
    /** Off the project's graph: the tasks nothing cancelled, in levels; settled ones are counted and not listed. */
    fun planView(graph: DependencyGraph?, fallbackCount: Int): PlanView {
        if (graph == null || graph.truncated || graph.marks.any { it.kind != MarkKind.TASK }) return PlanView(graph?.taskCount ?: fallbackCount, null)
        val tasks = graph.marks.filter { it.status != "CANCELLED" }
        val planned = tasks.filter { it.status != "DONE" }.map { mark ->
            PlanTask(mark.id, mark.title, graph.edges.filter { it.target == mark.id }.map { it.source }, mark.completionCriterion, mark.autoRunWhenReady)
        }
        val levels = if (planned.isEmpty()) null else planLevels(planned)
        return PlanView(tasks.size, levels,
            planned.filter { it.completionCriterion == "OWNER_CONFIRMED" }.map { val label = planTaskLabel(it.title); NamedTask(label, planTaskRest(it.title, label)) },
            levels?.firstOrNull().orEmpty().filter { it.now }.map { it.label })
    }

    /** The start's row in Open items (`StartProject.PageRow`): the coordinator's request, answered on its card, or the owner's own Start…. */
    sealed interface PageRow { data class Asked(val row: JsonObject) : PageRow; data object Own : PageRow }
    /** Only an OPEN project nobody has started draws one, and the owner's own Start… only once the open-items read has answered:
     * a request still on its way is not a project nobody asked about. */
    fun pageRow(status: String, started: Boolean?, openItems: JsonObject?): PageRow? {
        if (status != "OPEN" || started != false || openItems == null) return null
        return openItems.obj("startRequest")?.let { PageRow.Asked(it) } ?: PageRow.Own
    }
    /** The plan has dependencies when a run is filed or a live edge joins two live marks. */
    fun planHasDependencies(graph: DependencyGraph): Boolean {
        fun status(mark: GraphMark) = if (mark.kind == MarkKind.TASK) mark.status.orEmpty() else when {
            (mark.statusCounts["FAILED"] ?: 0) > 0 -> "FAILED"; (mark.statusCounts["IN_PROGRESS"] ?: 0) > 0 -> "IN_PROGRESS"
            (mark.statusCounts["OPEN"] ?: 0) > 0 -> "OPEN"; else -> "DONE"
        }
        val live = graph.marks.filter { status(it) != "CANCELLED" }.map { it.id }.toSet()
        return graph.marks.any { it.kind == MarkKind.RUN } || graph.edges.any { it.source in live && it.target in live }
    }
    /** `upstreamRef` is the main branch as a full ref: a coordinator's suggestion, or the one the project already stands on. `line` is
     * null on a coordinator's request that names none (§12.15 P-M2). */
    data class Settings(val line: String?, val projectBranchName: String?, val maxConcurrentTasks: Int, val mergeCheckCommand: String?,
        val upstreamRef: String? = null, val landingCheckCommand: String? = null,
        val landingCheckTimeoutSeconds: Int? = null, val mergeCheckTimeoutSeconds: Int? = null,
        val landingPolicy: ProjectLandingPolicyInput? = null, val verifiedWikiGuideCount: Int = 0)
    /** `StartProject.defaultSettings`: the decided line, else a branch when the plan has dependencies — and the main branch the
     * project already stands on, which a start that names none would keep (the card's own order puts the owner's choices first). */
    fun defaultSettings(view: JsonObject?, maxConcurrentTasks: Int?, graph: DependencyGraph?): Settings {
        val decided = view?.text("line")?.takeIf { it == "MAIN" || it == "PROJECT_BRANCH" }
        val line = decided ?: if (graph?.let(::planHasDependencies) == true) "PROJECT_BRANCH" else "MAIN"
        val branch = if (decided == "PROJECT_BRANCH") view?.text("ref")?.takeIf { it.isNotEmpty() }?.let { "refs/heads/$it" } else null
        return Settings(line, branch, maxConcurrentTasks ?: 1, view?.text("mergeCheckCommand"),
            view?.text("upstreamRef")?.takeIf { it.isNotEmpty() }?.let(RunSettings::mainBranchRef),
            view?.text("landingCheckCommand"), view?.number("landingCheckTimeoutSeconds"), view?.number("mergeCheckTimeoutSeconds"))
    }

    /** The main branch a start opens with, by name: the first of the one this project's owner already chose for it, the one they
     * chose last for its repository, the one the coordinator suggests ([suggested], a full ref), and main (contract L6) — an
     * earlier choice of the owner's outranks a suggestion (web's `startMainBranch`). */
    fun startMainBranch(suggested: String?, view: JsonObject?): String = RunSettings.mainBranchName(
        (if (ProjectMainBranch.chosenAt(view) != null) view?.text("upstreamRef") else null) ?: ProjectMainBranch.lastChoice(view)?.branch ?: suggested)

    /** What the card is drawn from (`ProjectStartRequest`): the coordinator's request, or the owner's own with nobody quoted. */
    data class Request(val settings: Settings, val why: String, val criteriaDigest: String, val defaultProjectBranchName: String? = null)
    /** [defaultProjectBranchName] is a full ref; the integration read names it short, so the caller adds `refs/heads/`. It only labels the card. */
    fun ownerRequest(settings: Settings, criteriaDigest: String, defaultProjectBranchName: String? = null) = Request(settings, "", criteriaDigest, defaultProjectBranchName)
    /** The open `START_REQUEST` row's request, or null when its settings are not whole settings this build can read. */
    fun request(row: JsonObject?): Request? {
        val asked = row?.obj("startRequest") ?: return null
        val settings = asked.obj("settings") ?: return null
        // No line is a request of its own (§12.15 P-M2); a line this build cannot name is not.
        val line = when (val named = settings["line"]) { null, JsonNull -> null
            else -> (named as? JsonPrimitive)?.contentOrNull?.takeIf { it == "MAIN" || it == "PROJECT_BRANCH" } ?: return null }
        // `automatic` is not read: every project is Automatic, and a request may leave it out.
        val count = settings.number("maxConcurrentTasks")?.takeIf { it >= 0 } ?: return null
        val check = when (val value = settings["mergeCheckCommand"]) { null, JsonNull -> null; is JsonPrimitive -> if (value.isString) value.content else return null; else -> return null }
        val digest = asked.text("criteriaDigest") ?: return null
        val landingPolicy = settings.obj("landingPolicy")?.let { raw ->
            runCatching { Wire.json.decodeFromJsonElement(ProjectLandingPolicyInput.serializer(), raw) }.getOrNull()
        }
        val wikiCount = settings.number("verifiedWikiGuideCount")
            ?: asked.number("verifiedWikiGuideCount")
            ?: settings.objects("wikiSourcesUsed").count { it.flag("verified") }.takeIf { it > 0 }
            ?: asked.objects("wikiSourcesUsed").count { it.flag("verified") }
        return Request(Settings(line, settings.text("projectBranchName"), count, check, settings.text("upstreamRef"),
            settings.text("landingCheckCommand"), settings.number("landingCheckTimeoutSeconds"), settings.number("mergeCheckTimeoutSeconds"),
            landingPolicy, wikiCount), asked.text("why").orEmpty(), digest,
            asked.text("defaultProjectBranchName"))
    }
    /** The settings as the card edits them (`StartSettingsDraft`). `upstream` is
     * the main branch by name, `refs/heads/` left off: what the row shows and the picker takes — null for a project with no
     * repository, which has no main branch to choose, and for an integration read that did not answer. `deliveryMode` is how the work
     * reaches it (§10.5 O-L1, A-Q21) — null where the card offers no choice: a read that does not say, or a server that predates it. */
    data class Draft(val line: String?, val maxConcurrentTasks: Int, val mergeCheckCommand: String = "",
        val upstream: String? = null, val deliveryMode: String? = null, val landingCheckCommand: String = "",
        val landingCheckTimeoutSeconds: Int? = null, val mergeCheckTimeoutSeconds: Int? = null,
        val landingPolicy: LandingPolicyDraft? = null) {
        val complete get() = (line == null || line == "MAIN" || line == "PROJECT_BRANCH") && maxConcurrentTasks in 1..StartProjectCopy.maxConcurrentTasks && (landingCheckTimeoutSeconds == null || landingCheckTimeoutSeconds > 0) && (mergeCheckTimeoutSeconds == null || mergeCheckTimeoutSeconds > 0)
        val hasMergeCheck get() = mergeCheckCommand.isNotBlank()
        /** The branch every sentence about where work goes names: the one on the card, or main for a project with none. */
        val main get() = upstream ?: RunSettings.defaultMainBranch
        /** The agent pushes its own work only on a main line (§10.5 O-L2): then no merge into main asks anybody. */
        val agentPushes get() = RunSettings.delivery(line, deliveryMode) == "AGENT_PUSH"
        companion object {
            /** [view] is the project's integration read: only a project with a repository has a main branch to choose, and only a read
             * that says how the work reaches it offers that choice — opened on what the project already chose when that is AGENT_PUSH
             * on a line that stays main, and otherwise on PLATFORM, the default. */
            fun of(settings: Settings, view: JsonObject? = null): Draft {
                // A folder that is not a git repository: nothing lands, so whatever was suggested about landing is left out.
                if (RunSettings.folderNotGit(view)) return Draft(null, settings.maxConcurrentTasks)
                val policyDraft = settings.landingPolicy?.let { lp ->
                    LandingPolicyDraft(
                        authority = lp.authority ?: LandingAuthorities.ASK_OWNER,
                        policyText = lp.policyText,
                        proposedPolicyText = lp.policyText,
                        hardGuardrails = lp.hardGuardrails.orEmpty(),
                        verifiedWikiCount = settings.verifiedWikiGuideCount,
                    )
                }
                val upstream = when {
                    policyDraft != null -> startMainBranch(settings.landingPolicy.upstreamRef ?: settings.upstreamRef, view)
                    settings.line != null && ProjectMainBranch.repository(view) != null -> startMainBranch(settings.upstreamRef, view)
                    else -> null
                }
                return Draft(settings.line, settings.maxConcurrentTasks, settings.mergeCheckCommand.orEmpty(),
                    upstream,
                    view?.text("deliveryMode")?.takeIf { settings.line != null }?.let { RunSettings.delivery(settings.line, it) }, settings.landingCheckCommand.orEmpty(),
                    settings.landingCheckTimeoutSeconds, settings.mergeCheckTimeoutSeconds, policyDraft)
            }
        }
    }
    /** `StartProject.body`: the seal, every setting, and the request answered — the branch only with a project branch, a blank check
     * as none, the main branch whenever the card offered one: it is the owner's choice once pressed — and how the work reaches it. */
    fun body(request: Request, draft: Draft, requestId: String?): JsonObject = buildJsonObject {
        val branch = request.settings.projectBranchName.orEmpty()
        val check = draft.mergeCheckCommand.trim()
        put("criteriaDigest", request.criteriaDigest)
        // A request with no line is answered with none (§12.15 P-M2), and nothing that only a line means rides with it.
        draft.line?.let { put("line", it) }
        if (draft.line == "PROJECT_BRANCH" && branch.isNotEmpty()) put("projectBranchName", branch)
        if (draft.line != null) draft.upstream?.let { put("upstreamRef", RunSettings.mainBranchRef(it)) }
        put("maxConcurrentTasks", draft.maxConcurrentTasks)
        put("mergeCheckCommand", if (check.isEmpty()) JsonNull else JsonPrimitive(check))
        if (draft.line == "PROJECT_BRANCH") {
            put("landingCheckCommand", draft.landingCheckCommand.takeIf { it.isNotBlank() }?.let(::JsonPrimitive) ?: JsonNull)
            put("landingCheckTimeoutSeconds", draft.landingCheckTimeoutSeconds?.let(::JsonPrimitive) ?: JsonNull)
        }
        put("mergeCheckTimeoutSeconds", draft.mergeCheckTimeoutSeconds?.let(::JsonPrimitive) ?: JsonNull)
        // With a main line only: the door refuses AGENT_PUSH anywhere else, and a card that offered no choice records none.
        if (draft.line == "MAIN") draft.deliveryMode?.let { put("deliveryMode", it) }
        draft.landingPolicy?.let { put("landingPolicy", it.toInput(draft.upstream).toJson()) }
        put("requestId", requestId?.let(::JsonPrimitive) ?: JsonNull)
    }

    /** The request asked about right now: the open `START_REQUEST` of a project nobody has started, or null — also while a read has not answered. */
    fun live(openItems: JsonObject?, started: Boolean?): JsonObject? {
        if (started != false) return null
        val row = openItems?.obj("startRequest") ?: return null
        return row.takeIf { request(it) != null }
    }
    enum class Standing { LIVE, GONE, UNREAD }
    /** Where the card drawn for request `itemId` stands, from the reads alone. */
    fun standing(itemId: String, request: Request, openItems: JsonObject?, confirmation: JsonObject?, started: Boolean?): Standing {
        val digest = confirmation?.obj("currentVersion")?.text("digest")
        if (openItems == null || digest == null || started == null) return Standing.UNREAD
        val live = live(openItems, started)
        return if (live?.text("itemId") == itemId && digest == request.criteriaDigest) Standing.LIVE else Standing.GONE
    }
    /** A card whose request no longer stands stays on screen, dimmed, and is not pointed at. */
    fun isOpen(standing: Standing) = standing != Standing.GONE
}

object RunSettings {
    fun shown(started: Boolean?) = started != false
    /** The project's folder is known not to be a git repository, and nothing landed for it: Orbit merges nothing there, so no setting
     * about landing is drawn. False while the read has not answered, and from a server that predates it. */
    fun folderNotGit(view: JsonObject?) = view?.flag("folderNotGit") == true
    val tasksLandOn get() = en.t(Projects.startRunTasksLandOn)
    val lineProjectBranch get() = en.t(Projects.startRunLineProjectBranch)
    val lineProjectBranchHint get() = en.t(Projects.startRunLineProjectBranchHint)
    val lineMain get() = lineMain(defaultMainBranch)
    val lineMainHint get() = lineMainHint(defaultMainBranch)
    /** The two above, said of the project's main branch. */
    fun lineMain(main: String, l10n: OrbitL10n = en) = l10n.t(Projects.startRunLineMain, mapOf("main" to main))
    fun lineMainHint(main: String, l10n: OrbitL10n = en) = l10n.t(Projects.startRunLineMainHint, mapOf("main" to main))
    /** Directly into main's hint once the agent pushes there: no merge into main asks anybody (§10.5 O-L2). */
    fun lineMainHintAgentPush(main: String, l10n: OrbitL10n = en) = l10n.t(Projects.startRunLineMainHintAgentPush, mapOf("main" to main))

    // How a finished task's work reaches the main branch (§10.5 O-L1, A-Q21): Orbit lands it — the default, and what every project did
    // before the choice existed — or the agent pushes it there itself, which only a project that lands directly into its main branch
    // can choose (409 `DELIVERY_MODE_NEEDS_MAIN_LINE` otherwise). Each hint is the owner's half of what the task prompt tells the agent
    // (O-L3). Web's lib/projectStart.ts, word for word.
    val delivery get() = en.t(Projects.startRunDelivery)
    val deliveryPlatform get() = en.t(Projects.startRunDeliveryPlatform)
    val deliveryAgentPush get() = en.t(Projects.startRunDeliveryAgentPush)
    fun deliveryPlatformHint(main: String, l10n: OrbitL10n = en) = l10n.t(Projects.startRunDeliveryPlatformHint, mapOf("main" to main))
    fun deliveryAgentPushHint(main: String, l10n: OrbitL10n = en) = l10n.t(Projects.startRunDeliveryAgentPushHint, mapOf("main" to main))
    /** Why the agent may not push here: the project lands on a project branch, or no line is decided. */
    fun deliveryNeedsMainLine(main: String, l10n: OrbitL10n = en) = l10n.t(Projects.startRunDeliveryNeedsMainLine, mapOf("main" to main))
    /** The delivery a line stands for: the agent pushes only on a main line, so on any other — a project branch, or none decided — it
     * is Orbit's, whatever was chosen while the line was main. */
    fun delivery(line: String?, mode: String?) = if (line == "MAIN" && mode == "AGENT_PUSH") "AGENT_PUSH" else "PLATFORM"
    /** How it runs asks before the agent takes over while a merge into main is still live: one the check is on, one asking the owner,
     * or one confirmed and merging. Those stay; only the tasks finished from then on are the agent's. */
    fun agentPushConfirmTitle(main: String, l10n: OrbitL10n = en) = l10n.t(Projects.startRunAgentPushConfirmTitle, mapOf("main" to main))
    fun agentPushConfirmBody(main: String, l10n: OrbitL10n = en) = l10n.t(Projects.startRunAgentPushConfirmBody, mapOf("main" to main))
    val agentPushConfirm get() = en.t(Projects.startRunAgentPushConfirm)
    private val liveMergeStates = setOf("CHECKING", "READY", "CONFIRMED", "RECHECKING")
    /** Whether [promotion] (`GET /projects/:id/promotions/current`) is a merge still live — the case that asks first. */
    fun mergeLive(promotion: JsonObject?) = promotion?.text("state") in liveMergeStates

    // The main branch: the branch a project's tasks start from and its finished work ends up on (`project_codebase.upstream_ref`),
    // main until the owner chooses another. Every sentence here that says where work goes names the project's own, so a project on
    // master reads "Directly into master" and one on main reads exactly as it always did: each is a function of the branch beside
    // the constant that says it of main, the constants being the words the parity tests read (web's lib/projectStart.ts).
    const val defaultMainBranch = "main"
    val mainBranch get() = en.t(Projects.startRunMainBranch)
    val mainBranchHint get() = en.t(Projects.startRunMainBranchHint)
    /** Under the start card's row while it shows the branch remembered for this repository. */
    fun lastChoiceFor(repository: String, l10n: OrbitL10n = en) = l10n.t(Projects.startRunLastChoiceFor, mapOf("repository" to repository))
    /** How it runs: what choosing one there also decides. */
    fun mainBranchRemembers(repository: String, l10n: OrbitL10n = en) = l10n.t(Projects.startRunMainBranchRemembers, mapOf("repository" to repository))
    /** The remembered branch's tag in the picker. */
    val lastChosen get() = en.t(Projects.startRunLastChosen)
    /** The picker's head: whose branches it lists, or that there is no list to pick from. */
    fun branchesIn(workspace: String, l10n: OrbitL10n = en) = l10n.t(Projects.startRunBranchesIn, mapOf("workspace" to workspace))
    val typeABranch get() = en.t(Projects.startRunTypeABranch)
    /** A typed name the runner never reported, offered as itself. */
    fun useBranch(name: String, l10n: OrbitL10n = en) = l10n.t(Projects.startRunUseBranch, mapOf("name" to name))
    /** A main branch as the doors take it, and as a sentence names it. */
    fun mainBranchRef(name: String) = "refs/heads/$name"
    fun mainBranchName(ref: String?) = ref?.takeIf { it.isNotEmpty() }?.removePrefix("refs/heads/") ?: defaultMainBranch
    /** Near enough to git's rule for a branch name to refuse a typo before the door does: no whitespace, no `~ ^ : ? * [` or
     * backslash, no `..`, no leading `-` or `/`, no trailing `/` or `.lock` (web's `MainBranchSelect`). */
    private val branchName = Regex("""^(?![-/])(?!.*\.\.)(?!.*/$)(?!.*\.lock$)[^\s~^:?*\[\\]+$""")
    fun isBranchName(name: String) = branchName.matches(name)

    /** How it runs' row for the coordinator: every project is Automatic, so the row has no switch, only the sentence under it — the
     * one place the page says what the coordinator does (board docs/mocks/all-projects-automatic ①, web `RUN_COORDINATOR`). */
    val coordinator get() = en.t(Projects.startRunCoordinator)
    val automaticHintProjectBranch get() = automaticHint("PROJECT_BRANCH")
    val automaticHintMain get() = automaticHint("MAIN")
    /** The sentence the start card's How it runs opens with, for the line and merge check chosen (`automaticSays`). */
    val automaticOnChecked get() = automaticSays("PROJECT_BRANCH", true)
    val automaticOnUnchecked get() = automaticSays("PROJECT_BRANCH", false)
    val automaticOnMain get() = automaticSays("MAIN", true)
    /** …said of the project's main branch: the three above, for a project on main. */
    fun automaticSays(line: String?, hasMergeCheck: Boolean, main: String = defaultMainBranch, l10n: OrbitL10n = en) = when {
        // A request with no line (§12.15 P-M2) decides nothing about where work lands: no sentence names a branch (web's runAutomaticSays).
        line == null -> l10n.t(Projects.startRunAutomaticOnNoLine)
        line == "MAIN" -> l10n.t(Projects.startRunAutomaticOnMain, mapOf("main" to main))
        else -> l10n.t(if (hasMergeCheck) Projects.startRunAutomaticOnChecked else Projects.startRunAutomaticOnUnchecked, mapOf("main" to main))
    }
    /** The start card's sentence for a project whose agent pushes its own work (§10.5 O-L2): no merge into main asks anybody,
     * because Orbit merges nothing there. */
    fun automaticSaysAgentPush(main: String = defaultMainBranch, l10n: OrbitL10n = en) =
        l10n.t(Projects.startRunAutomaticOnAgentPush, mapOf("main" to main))
    /** How it runs' Coordinator sentence for the same project: the merging half is the agent's. */
    fun automaticHintAgentPush(main: String = defaultMainBranch, l10n: OrbitL10n = en) =
        l10n.t(Projects.startRunAutomaticHintAgentPush, mapOf("main" to main))
    val atMost get() = en.t(Projects.startRunAtMost)
    val appliesFromNextTask get() = en.t(Projects.startRunAppliesFromNextTask)
    val save get() = en.t(Common.save)
    val notSaved get() = en.t(Projects.startRunNotSaved)
    val pause get() = en.t(Projects.startRunPause)
    val pauseHint get() = pauseHint(defaultMainBranch)
    fun pauseHint(main: String, l10n: OrbitL10n = en) = l10n.t(Projects.startRunPauseHint, mapOf("main" to main))
    val resume get() = en.t(Projects.startRunResume)
    val notPaused get() = en.t(Projects.startRunNotPaused)
    val notResumed get() = en.t(Projects.startRunNotResumed)
    val notLoaded get() = en.t(Projects.projectRunSettingsLoadFailed)
    val lineDecidedAtStart get() = en.t(Projects.startRunLineDecidedAtStart)
    val lineSuggested get() = en.t(Projects.startRunLineSuggested)
    /** What the coordinator does on the line — the two above, said of the project's main branch. A main line points at the
     * Delivery row that skips the card; a read with no delivery mode draws no such row ([hasDelivery] false), and says why it asks. */
    fun automaticHint(line: String?, main: String = defaultMainBranch, hasDelivery: Boolean = true, l10n: OrbitL10n = en) = l10n.t(
        if (line != "MAIN") Projects.startRunAutomaticHintProjectBranch
        else if (hasDelivery) Projects.startRunAutomaticHintMain else Projects.startRunAutomaticHintMainNoDelivery, mapOf("main" to main))
    fun tasksAtATime(count: Int?, l10n: OrbitL10n = en) = l10n.t(Projects.startRunTasksAtATime, mapOf("count" to (count ?: 0)))
    /** A branch as a row names it, `refs/heads/` off. Only the old bare-id form `project/<20+ base62 chars>` is cut to
     * `project/xxxxx…`; a readable `project/foo-352xNyEH`, `project/352xNyEH` and any other name show in full (so does one with a newline). */
    private val bareProjectId = Regex("[0-9A-Za-z]{20,}")
    fun shortBranch(ref: String): String {
        val name = ref.removePrefix("refs/heads/")
        if (!name.startsWith("project/")) return name
        val id = name.removePrefix("project/")
        if (!bareProjectId.matches(id)) return name
        return "project/${id.take(5)}…"
    }
    fun lineInSentence(line: String?, main: String = defaultMainBranch, l10n: OrbitL10n = en) =
        if (line == "MAIN") l10n.t(Projects.startRunLineInSentenceMain, mapOf("main" to main)) else l10n.t(Projects.startRunLineInSentenceBranch)
    /** …directly into the main branch the start card would open with, [main]. */
    fun undecidedLine(suggested: String?, main: String = defaultMainBranch, l10n: OrbitL10n = en): String {
        val decided = "${l10n.t(Projects.startRunTasksLandOn)}: ${l10n.t(Projects.startRunLineDecidedAtStart)}"
        if (suggested != "MAIN" && suggested != "PROJECT_BRANCH") return decided
        return "$decided — ${l10n.t(Projects.startRunLineSuggested)} ${lineInSentence(suggested, main, l10n)}"
    }
    fun lineLocked(since: String?, l10n: OrbitL10n = en) =
        since?.let { l10n.t(Projects.startRunLineLockedSince, mapOf("since" to it)) } ?: l10n.t(Projects.startRunLineLocked)
    /** The same, said under Main branch on a project that has one to show: the line and its main branch lock together, and the
     * branch it merges into is the project's own. */
    fun mainBranchLocked(since: String?, main: String, l10n: OrbitL10n = en) =
        since?.let { l10n.t(Projects.startRunMainBranchLockedSince, mapOf("since" to it, "main" to main)) }
            ?: l10n.t(Projects.startRunMainBranchLocked, mapOf("main" to main))
    fun pauseFootnote(pausedAt: String?, now: Instant, main: String = defaultMainBranch, l10n: OrbitL10n = en, notGit: Boolean = false): String {
        val hint = if (notGit) l10n.t(Projects.startRunNotGitPauseHint) else pauseHint(main, l10n)
        val since = pausedAt?.let { ProjectTime.ago(it, now, l10n) } ?: return hint
        return "${l10n.t(Projects.startRunPausedSince, mapOf("since" to since))} $hint"
    }
    /** One control, one write; null when nothing would change. A line moved off main while the agent pushes takes the delivery back
     * to Orbit's in the same write, which is what the door asks of it (409 `DELIVERY_MODE_NEEDS_MAIN_LINE` otherwise). */
    fun lineWrite(view: JsonObject, to: String): JsonObject? =
        if (view.flag("locked") || to == view.text("line")) null else buildJsonObject {
            put("line", to)
            if (to != "MAIN" && view.text("deliveryMode") == "AGENT_PUSH") put("deliveryMode", "PLATFORM")
        }
    /** How the work reaches main, chosen (§10.5 O-L1): written whether or not the line has locked, and only where it can hold — the
     * agent pushes only on a main line. Null when nothing would change, and on a server that reports no mode. */
    fun deliveryWrite(view: JsonObject, to: String): JsonObject? {
        val stored = view.text("deliveryMode") ?: return null
        if (to == stored || (to == "AGENT_PUSH" && view.text("line") != "MAIN")) return null
        return buildJsonObject { put("deliveryMode", to) }
    }
    /** The main branch, chosen by name: written as a full ref, and only while the line can still move — a locked line and its main
     * branch are refused together. Choosing it is the owner's choice, and the one their next project in the repository starts with. */
    fun mainBranchWrite(view: JsonObject, to: String): JsonObject? =
        if (view.flag("locked") || to == ProjectMainBranch.stored(view)) null else buildJsonObject { put("upstreamRef", mainBranchRef(to)) }
    /** Concurrency goes out under the revision the page read; the server refuses a stale one. */
    fun authorization(doc: JsonObject, maxConcurrentTasks: Int? = null): JsonObject? {
        val revision = doc.text("configRevision") ?: return null
        return buildJsonObject {
            maxConcurrentTasks?.let { put("maxConcurrentTasks", it) }
            put("expectedConfigRevision", revision)
        }
    }
}

/** Copy as Markdown for a project (`ShareMarkdown.project`), in the reader's language (`l10n`). */
object ProjectMarkdown {
    val landingWords get() = landingWords(RunSettings.defaultMainBranch)
    /** Where met work landed, said of the project's main branch by name. */
    fun landingWords(main: String, l10n: OrbitL10n = en) = landingKeys.mapValues { l10n.t(it.value, mapOf("main" to main)) }
    /** Where a criterion's met work is, as catalog keys (`ShareMarkdown.landingKeys`). */
    val landingKeys = mapOf("LANDED" to Projects.projectCopyOnMain, "ON_INTEGRATION_LINE" to Projects.projectCopyOnBranch,
        "UNKNOWN" to Projects.projectCopyNoReceipt)
    fun statusWord(status: String, l10n: OrbitL10n = en) = when (status) {
        "OPEN" -> l10n.t(Common.statusOpen); "DONE" -> l10n.t(Common.statusCompleted); "CANCELLED" -> l10n.t(Common.statusCancelled); else -> status
    }
    fun taskStatusLabel(status: String, running: Boolean, l10n: OrbitL10n = en) = if (running) l10n.t(Common.running) else when (status) {
        "DONE" -> l10n.t(Common.statusDone); "IN_PROGRESS" -> l10n.t(Common.statusInProgress); "OPEN" -> l10n.t(Common.statusOpen)
        "FAILED" -> l10n.t(Common.statusFailed); "CANCELLED" -> l10n.t(Common.statusCancelled); else -> status
    }
    private val lanes = listOf("done" to Projects.projectCopyDone, "running" to Projects.projectCopyRunning, "ready" to Projects.projectCopyReady,
        "blocked" to Projects.projectCopyWaiting, "awaitingVerification" to Projects.projectCopyAwaitingVerification,
        "failed" to Projects.projectCopyFailed, "cancelled" to Projects.projectCopyCancelled)
    fun project(doc: JsonObject, link: String, buckets: JsonObject?, tasks: List<JsonObject>?, l10n: OrbitL10n = en): String {
        val status = mutableListOf(statusWord(ProjectDoc.status(doc), l10n), l10n.t(Projects.projectTaskCount, mapOf("count" to ProjectDoc.taskCount(doc))))
        buckets?.let { b ->
            val progress = lanes.mapNotNull { (key, word) -> (b.number(key) ?: 0).takeIf { it > 0 }?.let { l10n.t(word, mapOf("count" to it.toString())) } }
                .joinToString(l10n.t(Projects.projectListSeparator))
            if (progress.isNotEmpty()) status += progress
        }
        val out = mutableListOf("# ${doc.text("title").orEmpty()}", "", l10n.t(Projects.projectCopyStatus, mapOf("status" to status.joinToString(" · "))),
            l10n.t(Projects.projectCopyLink, mapOf("link" to link)))
        val goal = doc.text("goal")?.trim().orEmpty()
        out += listOf("", "## ${l10n.t(Projects.projectGoal)}", "", goal.ifEmpty { l10n.t(Projects.projectNoGoal) })
        out += listOf("", "## ${l10n.t(Projects.projectAcceptanceCriteria)}", "")
        val criteria = doc.objects("acceptanceCriteriaItems")
        if (criteria.isEmpty()) out += l10n.t(Projects.projectCopyNoCriteria)
        val words = landingWords(RunSettings.mainBranchName(doc.obj("integration")?.text("upstreamRef")), l10n)
        criteria.forEach { criterion ->
            var answer = ""
            when (ProjectDoc.satisfied(criterion)) {
                true -> {
                    answer = " — ${l10n.t(Projects.projectCopyMet)}"
                    criterion.text("landing")?.takeIf { it.isNotEmpty() }?.let { answer += " · ${words[it] ?: it}" }
                }
                false -> answer = " — ${l10n.t(Projects.projectCopyNotMet)}"
                null -> {}
            }
            out += "${criterion.number("ordinal") ?: 0}. ${criterion.text("text")?.trim().orEmpty()}$answer"
        }
        tasks?.let {
            out += listOf("", "## ${l10n.t(Projects.projectTasks)}", "")
            if (it.isEmpty()) out += l10n.t(Projects.projectNoTopLevelTasks)
            it.forEach { task ->
                out += "- ${task.text("title").orEmpty()} — ${taskStatusLabel(task.text("status").orEmpty(), task.text("workState") == "RUNNING", l10n)}"
            }
        }
        return out.joinToString("\n") + "\n"
    }
}

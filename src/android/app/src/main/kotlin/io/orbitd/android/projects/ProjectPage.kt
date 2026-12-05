package io.orbitd.android.projects

import io.orbitd.android.core.cards.*
import io.orbitd.android.directory.ProjectMergeCard
import io.orbitd.android.taskprojects.SharePanelCopy
import kotlinx.serialization.json.*
import java.time.Instant
import java.time.ZoneId
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

// OrbitKit's project page rules and words (App/ProjectPage.swift, ProjectPageSections.swift,
// ProjectRunSettings.swift, StartProject.swift, ShareMarkdown.swift), ported as pure functions over
// the server's JSON. ProjectPageTest holds them to the Swift cases and sources.

private fun plural(n: Int, one: String, many: String) = "$n ${if (n == 1) one else many}"
private fun seconds(from: Instant, to: Instant) = (to.toEpochMilli() - from.toEpochMilli()) / 1000.0

/** The project document's reads that every section shares (`ProjectDocument`). */
object ProjectDoc {
    fun taskCount(doc: JsonObject) = doc.obj("_count")?.number("tasks") ?: 0
    /** Read off `startedAt` and nothing else; null when the server did not say. */
    fun started(doc: JsonObject): Boolean? = if (!doc.containsKey("startedAt")) null else doc["startedAt"] !is JsonNull
    fun status(doc: JsonObject) = doc.text("status") ?: "UNKNOWN"
    /** "Not started" before the start, "Completed" for DONE, else the status word. */
    fun statusLabel(doc: JsonObject): String = when {
        status(doc) == "OPEN" && started(doc) == false -> StartProjectCopy.notStarted
        status(doc) == "DONE" -> "Completed"
        status(doc) == "OPEN" -> "Open"
        status(doc) == "CANCELLED" -> "Cancelled"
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
    /** The head's two slots ([ProjectPage.landingHead]), from this line's own facts. */
    val head: LandingHead get() = ProjectPage.landingHead(state, timedOut, clockLabel, clock, wait, updated, liveness)
}
/** The two slots under a landing head's title (iOS 3b23aa163, board docs/mocks/project-merge-check-row): `right` is the live clock —
 * or, for a job with no clock left that moves, its state — and `detail` the one line under the title: the state, the wait and the
 * freshness, "checking · waited 1m 20s · updated just now". */
data class LandingHead(val right: String, val isClock: Boolean, val detail: String)
/** The landing in flight as a card of its own (iOS 749d995c5, docs/mocks/project-landing-card): the landing line's head, then what is
 * landing — one task's title, or a row per job — the branch the lead job lands on, and where a timed-out runner stopped.
 * `mergeJob`: the card holds one job — by the same counts its head is named by — and it is a round of merging into main, read off
 * `inFlight` (so a server that lists no jobs says it too); it lands no task, so the card says no "Nothing to do" (board v4 04 draws no
 * body under that head). */
data class LandingCard(val word: String, val title: String, val state: String, val running: Boolean, val timedOut: Boolean, val what: String?,
    val jobs: List<Job>, val target: String?, val clock: String, val clockLabel: String, val wait: String?, val updated: String?,
    val liveness: LandingLiveness?, val detail: String?, val retryJobId: String?, val mergeJob: Boolean = false,
    val skipTaskId: String? = null, val skipNote: String? = null,
    /** The `pullRequest` block of the one job in flight, when the landing waits on GitHub (design §8). */
    val pullRequest: JsonObject? = null) {
    /** One job in flight, as the card's body draws it: its task's title (null for a job that lands no task) and its own state.
     * `landingSessionId` is the landing it belongs to (§2.9), or null where the server named none; `mergeJob` is a round of
     * merging into main, whose way in is the merge card — its row carries no "Open landing ›". */
    data class Job(val jobId: String, val taskId: String?, val title: String?, val state: String, val running: Boolean, val timedOut: Boolean,
        val retryable: Boolean, val detail: String?, val landingSessionId: String? = null, val mergeJob: Boolean = false,
        val skippable: Boolean = false, val skipCheck: String? = null)
    val head: LandingHead get() = ProjectPage.landingHead(state, timedOut, clockLabel, clock, wait, updated, liveness)
}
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

object ProjectPage {
    // MARK: work overview
    const val readyUntilStarted = "starts when you start"
    const val readyWhilePaused = "project is paused"
    fun reportsIntegrationLanes(b: JsonObject) = b["integrating"] is JsonPrimitive && b["onIntegrationLine"] is JsonPrimitive && b["onUpstream"] is JsonPrimitive
    private fun JsonObject.n(key: String) = number(key) ?: 0

    /** The lanes; the two that say where work is name the project's main branch, `main` (web's `integrationLanes`). */
    fun overviewCells(b: JsonObject, taskCount: Int, line: String?, started: Boolean?, paused: Boolean = false, manualReadyCount: Int = 0,
        main: String = RunSettings.defaultMainBranch, noLine: Boolean = false): List<OverviewCell> {
        val readyFootnote = if (started == false) readyUntilStarted else if (paused) readyWhilePaused
            else if (b.n("ready") > 0 && manualReadyCount == b.n("ready")) "can start manually" else "can start now"
        // A project that started with no line has no landing to count (§12.16): the lanes without the landing ones.
        if (reportsIntegrationLanes(b) && !noLine) {
            val landing = b.n("waitingForLanding")
            val lanes = mutableListOf(
                OverviewCell("running", "Running", b.n("running"), "task work in progress", Glyph.DISC),
                OverviewCell("ready", "Ready", b.n("ready"), readyFootnote, Glyph.TRIANGLE),
                OverviewCell("blocked", "Waiting", b.n("blocked"), if (landing > 0) "$landing waiting for a prerequisite to land" else "waiting on dependencies", Glyph.SQUARE),
                OverviewCell("integrating", "Pending landing", b.n("integrating"), "no landing receipt yet", Glyph.HOURGLASS),
            )
            if (line != "MAIN") lanes += OverviewCell("onIntegrationLine", "On project branch", b.n("onIntegrationLine"), "not on $main yet", Glyph.BRANCH)
            lanes += OverviewCell("onUpstream", "On $main", b.n("onUpstream"), "landed on $main", Glyph.CHECK)
            return lanes + listOf(
                OverviewCell("doneNotIntegrated", "Done", b.n("doneNotIntegrated"), "nothing to land", Glyph.CHECK),
                OverviewCell("awaitingVerification", "Awaiting verification", b.n("awaitingVerification"), "verifier must conclude", Glyph.HOURGLASS),
                OverviewCell("failed", "Failed", b.n("failed"), "coordinated continuation", Glyph.CROSS),
                OverviewCell("cancelled", "Cancelled", b.n("cancelled"), "closed without completion", Glyph.SLASH),
            ).filter { it.value > 0 }
        }
        val complete = if (taskCount > 0) "${(b.n("done").toDouble() / taskCount * 100).roundToInt()}% complete" else "no tasks yet"
        return listOf(
            OverviewCell("running", "Running", b.n("running"), "task work in progress", Glyph.DISC),
            OverviewCell("ready", "Ready", b.n("ready"), readyFootnote, Glyph.TRIANGLE),
            OverviewCell("blocked", "Waiting", b.n("blocked"), "waiting on dependencies", Glyph.SQUARE),
            OverviewCell("awaitingVerification", "Awaiting verification", b.n("awaitingVerification"), "verifier must conclude", Glyph.HOURGLASS),
            OverviewCell("done", "Done", b.n("done"), complete, Glyph.CHECK),
            OverviewCell("failed", "Failed", b.n("failed"), "coordinated continuation", Glyph.CROSS),
            OverviewCell("cancelled", "Cancelled", b.n("cancelled"), "closed without completion", Glyph.SLASH),
        )
    }
    fun overviewSubtitle(shape: JsonObject) = "${plural(shape.n("taskCount"), "task", "tasks")} · ${plural(shape.n("edgeCount"), "dependency", "dependencies")}"

    val integrationJobWords = mapOf("LAND_TASK" to "Landing", "CHECK_PROMOTION" to "Merge check", "LAND_PROMOTION" to "Merge to main")
    val integrationPhaseWords = mapOf("FETCH" to "fetching", "MAIN_SYNC" to "syncing main", "REBASE" to "rebasing", "MERGE" to "merging",
        "CHECK" to "checking", "VERIFY" to "verifying", "PUSH" to "pushing")
    /** The two above, the merge and the sync named by the project's main branch (web's `jobWords` / `jobPhases`). */
    fun jobWords(main: String) = integrationJobWords + ("LAND_PROMOTION" to "Merge to $main")
    fun phaseWords(main: String) = integrationPhaseWords + ("MAIN_SYNC" to "syncing $main")
    /** The branch a landing's words name: the integration view's own `upstreamRef`. */
    private fun mainOf(view: JsonObject) = RunSettings.mainBranchName(view.text("upstreamRef"))
    // The job list's words (iOS 3a5c576fc).
    const val landingTimedOut = "Timed out"
    const val landingNoReportFor = "No report for"
    const val landingRetry = "Retry"
    const val landingRetryFailed = "Retry failed"
    const val landingNoPushRecorded = "no push recorded"
    const val landingMayHaveBeenPushed = "may have been pushed"
    const val landingRetriedByOwner = "retried by you"
    const val landingRetriedByCoordinator = "retried by the coordinator"
    // The card's own three (iOS 749d995c5): the branch the work lands on, the sentence that takes the reader off the hook while it
    // lands, and the way into the jobs from the card that also offers Retry.
    const val landingOnto = "onto"
    const val landingNothingToDo = "Nothing to do — it lands on its own."
    const val landingAllJobs = "All jobs"
    const val landingSkipCheck = "Land without the check"
    const val landingSkipCheckConfirm = "The landing check won't run for this landing. It stops now and lands again without the check, recorded as skipped by you."
    const val landingSkipCheckGo = "Land without it"
    const val landingSkipCheckCancel = "Keep checking"
    const val landingSkipCheckFailed = "Could not skip the check"
    const val landingSkipCheckReason = "The owner chose to land this without waiting for the landing check."
    const val landingSkipCheckStopping = "Stopping — it lands again without the landing check."
    const val landingSkipCheckSkipped = "Landing without the landing check — you skipped it."
    /** "waited 1m 20s": the wait as a clause of the head's one line (iOS 3b23aa163). */
    const val landingWaited = "waited"
    // §7.2 V6's words (board docs/mocks/landing-session/v4, 05), every one of them declared in OrbitKit's ProjectPage.swift
    // (ProjectCopyParityTest is the one-way check).
    const val landingOutput = "Output"
    const val landingNoOutputFor = "No output for"
    const val landingWithinIts = "within its"
    const val landingBudget = "budget"
    const val landingNoWordFromRunner = "No word from runner"
    const val landingNoWordFromTheRunner = "No word from the runner"
    const val landingReportsOnlyBetweenSteps = "Reports only between steps"
    const val landingClaim = "claim"
    const val landingRound = "round"
    const val landingOf = "of"
    const val landingTakenOver = "Taken over"
    const val landingFirstStarted = "first started"
    const val landingUsually = "usually"
    /** The state word of a claimed job waiting for its runner's local lock: it has not started its work, so it is not fetching and has
     * no output to be quiet about (web `LANDING_LIVENESS_WORDS.WAITING`). */
    const val landingWaiting = "waiting"
    /** "round 2 of 3" for a task's landing, "round 1" for a merge check or a merge into main (iOS `landingRoundClause`): the M is the
     * kind's own most rounds per claim (`ExceptionCards.landTaskRoundsPerClaim`), never the check's count, and a kind with one round —
     * or one this client does not know — names no M. */
    fun landingRoundClause(round: Int, kind: String?): String =
        if (kind == "LAND_TASK") "$landingRound $round $landingOf ${ExceptionCards.landTaskRoundsPerClaim}" else "$landingRound $round"
    /** The state of a job whose runner has stopped reporting (iOS befc9694c): a fact about the REPORTS — never "timed out", which is
     * the job's own verdict and the server's to word, and never "Update unavailable", which is this app failing to read the server. */
    const val landingNoReport = "No report"
    /** The same fact with its age, in the line's freshness slot: "No report for 11m". */
    fun landingNoReportFor(minutes: Int) = "$landingNoReportFor ${minutes}m"
    /** …and for a claimed job whose runner has never reported at all. */
    const val landingNoReportYet = "No report yet"
    /** Minutes and seconds always: this number is watched while it moves. */
    fun landingClock(seconds: Double): String { val whole = max(0.0, seconds).toInt(); return "${whole / 60}m ${whole % 60}s" }
    /** The name slot when more than one job is in flight: "2 jobs", or "2 jobs · 1 timed out". */
    fun landingJobsCount(jobs: Int, timedOut: Int) = if (timedOut > 0) "$jobs jobs · $timedOut timed out" else "$jobs jobs"
    /** A timed-out job's limit, in minutes rounded as the web's `Math.round` rounds them: "limit 10m". */
    fun landingLimit(seconds: Int) = "limit ${Math.round(seconds / 60.0)}m"
    /** The job list's title: "1 job in flight", "2 jobs in flight". */
    fun landingJobsTitle(jobs: Int) = "$jobs ${if (jobs == 1) "job" else "jobs"} in flight"
    /** "20:07": a local 24-hour clock time, as the job list says when a runner took a job and when a retry was asked for. */
    fun landingClockTime(at: Instant, zone: ZoneId = ZoneId.systemDefault()) = at.atZone(zone).let { "%02d:%02d".format(it.hour, it.minute) }

    /** Every job the two counts count, in `inFlight`'s order; null from a server that does not list them — which is not none in flight. */
    fun inFlightJobs(view: JsonObject): List<JsonObject>? = (view["inFlightJobs"] as? JsonArray)?.takeIf { jobs -> jobs.all { it is JsonObject } }?.map { it as JsonObject }

    /** Whether the line ([view], its integration read) has a landing or a merge into main in flight. No event announces one (§2.9 LS6:
     * a LANDING session publishes nothing), so a page that draws it keeps a bounded poll of its own while this holds. */
    fun landingInFlight(view: JsonObject?): Boolean = view != null && (view.obj("inFlight") != null ||
        (view.number("integratingCount") ?: 0) > 0 || (view.number("queuedCount") ?: 0) > 0)

    /** The landing in flight, or null when nothing is (`landingLine`). "Update unavailable" is only ever this app unable to read the
     * server — its last read failed or is more than 90 s old — and it outranks what the last read said. A server that lists its jobs
     * judges a silent runner itself, and a job it judged timed out says so. An older server leaves the reading of the reports here: a
     * claimed job whose runner has said nothing since the claim lease reads "No report" (iOS befc9694c), its clock frozen at the last
     * report. A claimed job also says what it waited for a runner before its clock began (`inFlight.waitMs`). */
    fun landingLine(view: JsonObject, now: Instant, updatedAt: Instant?, refreshFailed: Boolean): LandingLine? {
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
        val word = jobWords(main)[inFlight.text("kind")] ?: "Integration"
        // A merge lands no single task (§2.9): a task title on the row would attribute the round to work it never touched.
        val mergeJob = inFlight.text("kind") in ProjectMergeCard.mergeJobKinds
        val what = if (jobs > 1) landingJobsCount(jobs, timedOutJobs) else if (mergeJob) null else inFlight.text("taskTitle")
        // Only a claimed job has a wait to show: a queued job's whole clock is that wait, which "Queued for" says.
        val wait = if (running) inFlight.number("waitMs")?.takeIf { it > 0 }?.let { landingClock(it / 1000.0) } else null
        val lead = listed?.firstOrNull()
        if (!unavailable && lead != null && lead.flag("timedOut")) return timedOutLine(lead, word, what, now, wait)
        return liveLine(word, what, running, inFlight.text("phase"), inFlight.text("startedAt"), inFlight.text("heartbeatAt"), now, updatedAt, unavailable, main,
            silent, wait, inFlight.text("runner"), inFlight.text("kind"), inFlight.number("claim"), inFlight.number("round"), inFlight.obj("check"),
            inFlight.text("stepStartedAt"), inFlight.text("outputMovedAt"), inFlight.number("typicalMs"), inFlight.text("liveness"),
            firstStartedAt(view, inFlight.text("jobId")), inFlight.obj("blockingReason"), inFlight.text("state") == "PULL_REQUEST")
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
        liveness: LandingLiveness? = null): LandingHead {
        if (timedOut) return LandingHead(state, false, listOfNotNull("$clockLabel $clock", updated).joinToString(" · "))
        // The V6 head: the step's clock against its budget at the right, and the state plus the server's facts in one line.
        if (liveness != null) return LandingHead(liveness.clock, true, (listOf(state) + liveness.clauses).joinToString(" · "))
        if (state == landingNoReport) return LandingHead(clock, true, updated ?: state)
        return LandingHead(clock, true, listOfNotNull(state, wait?.let { "$landingWaited $it" }, updated?.replaceFirstChar { it.lowercase() }).joinToString(" · "))
    }

    /** The card, or null when nothing is landing (iOS `landingCard`). Its head is the landing line's; what it adds — the several jobs,
     * the branch the lead job lands on, where a timed-out lead's runner stopped and whether a Retry takes it — is read off the same
     * integration read, so the card can never say what the line could not. */
    fun landingCard(view: JsonObject, now: Instant, updatedAt: Instant?, refreshFailed: Boolean, zone: ZoneId = ZoneId.systemDefault()): LandingCard? {
        val line = landingLine(view, now, updatedAt, refreshFailed) ?: return null
        val jobs = landingJobLines(view, now, updatedAt, refreshFailed, zone).map { job ->
            // A merge job lands no single task, so its row is named by its word — "Merge to main", "Merge check" — not left blank.
            LandingCard.Job(job.jobId, job.taskId, job.line.what ?: job.line.word, job.line.state, job.line.running,
                job.line.timedOut, job.retryable, job.detail, job.landingSessionId, job.mergeJob, job.skippable, job.skipCheck)
        }
        // The line's own rule for the name slot, one row down: several jobs are a count in the head and a row each in the body.
        val several = view.n("integratingCount") + view.n("queuedCount") > 1
        val lead = jobs.firstOrNull()
        val singleJob = jobs.singleOrNull()?.takeUnless { several }
        val skipTaskId = singleJob?.takeIf { it.skippable }?.taskId?.takeIf { it.isNotEmpty() }
        val skipNote = when (singleJob?.skipCheck) {
            "STOPPING" -> landingSkipCheckStopping
            "SKIPPED" -> landingSkipCheckSkipped
            else -> null
        }
        return LandingCard(line.word, if (several) listOfNotNull(line.word, line.what).joinToString(" ") else line.word, line.state, line.running,
            line.timedOut, if (several) null else line.what, jobs, lead?.let { landingTarget(view, it.jobId) }, line.clock, line.clockLabel, line.wait,
            line.updated, line.liveness, if (line.timedOut) lead?.detail else null, lead?.takeIf { it.retryable }?.jobId,
            !several && ProjectMergeCard.isMergeJob(view.obj("inFlight")), skipTaskId, skipNote,
            if (several) null else LandingPullRequest.of(view.obj("inFlight")))
    }

    /** The branch a job lands on, short, off the project's own landings (`landTasks[].integration.landTask`) — the task page's Target
     * row. Null when the job is not one of them (a merge, a merge check, a server that lists none) or names no branch. */
    private fun landingTarget(view: JsonObject, jobId: String): String? = view.objects("landTasks")
        .firstNotNullOfOrNull { landing -> landing.obj("integration")?.obj("landTask")?.takeIf { it.text("jobId") == jobId } }
        ?.text("targetRef")?.takeIf { it.isNotEmpty() }?.let(PromotionCards::shortRef)

    /** Every job in flight, one line each in `inFlightJobs`' order; none from a server that does not list them. Each is the landing row's
     * own rendering of that job, its task's title in the name slot, on the row's terms: this app unable to read the server first, then
     * the server's judgement that the runner went silent, then the job's own clock. */
    fun landingJobLines(view: JsonObject, now: Instant, updatedAt: Instant?, refreshFailed: Boolean, zone: ZoneId = ZoneId.systemDefault()): List<LandingJobLine> {
        val unavailable = cannotRead(now, updatedAt, refreshFailed)
        val main = mainOf(view)
        return inFlightJobs(view).orEmpty().map { job ->
            val word = jobWords(main)[job.text("kind")] ?: "Integration"
            val mergeJob = job.text("kind") in ProjectMergeCard.mergeJobKinds
            // A merge into main lands no single task (§2.9): its row shows the word, never a task it never touched.
            val what = if (mergeJob) null else job.text("taskTitle")
            val line = if (job.flag("timedOut") && !unavailable) timedOutLine(job, word, what, now)
                else liveLine(word, what, (job.text("state") ?: "QUEUED") == "RUNNING", job.text("phase"), job.text("startedAt"),
                    job.text("heartbeatAt"), now, updatedAt, unavailable, main, runner = job.text("runnerName"), kind = job.text("kind"),
                    claim = job.number("claim"), round = job.number("round"), check = job.obj("check"), stepStartedAt = job.text("stepStartedAt"),
                    outputMovedAt = job.text("outputMovedAt"), typicalMs = job.number("typicalMs"), livenessWord = job.text("liveness"),
                    firstStartedAt = firstStartedAt(view, job.text("jobId")), blockingReason = job.obj("blockingReason"), onPullRequest = job.text("state") == "PULL_REQUEST")
            LandingJobLine(job.text("jobId").orEmpty(), job.text("taskId"), line, landingJobDetail(job, zone, main), job.flag("retryable"),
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
        now: Instant, updatedAt: Instant?, lockWait: String? = null): LandingLiveness? {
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
        val stepClock = landingClock(stepStart?.let { seconds(it, elapsedAt) } ?: 0.0)
        val budget = check?.number("budgetSeconds")?.let { Math.round(it / 60.0).toInt() }
        fun minutes(at: Instant) = max(0, seconds(at, now).toInt() / 60)
        // The liveness sentence leads the line, right after the step word: the narrow cards (the sessions page's Landing card,
        // the 360 dp Android card) elide everything past it, and the board says the liveness there — "checking · output 1s ago"
        // (v4 04 and 07). The claim, round and the usual duration follow it and are read in full on the wider rows.
        val clauses = mutableListOf<String>()
        // A job waiting for its runner's local lock has not started: what holds it leads the line, and the step's clock is the wait's.
        if (lockWait != null) clauses += lockWait
        else when (liveness) {
            "LIVE" -> if (outputMoved != null) clauses += "${landingOutput.replaceFirstChar { it.lowercase() }} " +
                "${max(0, Math.round(seconds(outputMoved, now)))}s ago"
            "QUIET" -> {
                if (outputMoved != null) clauses += "${landingNoOutputFor.replaceFirstChar { it.lowercase() }} ${minutes(outputMoved)}m"
                if (budget != null) clauses += "$landingWithinIts ${budget}m $landingBudget"
            }
            "SILENT" -> {
                val since = heartbeat ?: stepStart ?: now
                val who = runner?.takeIf { it.isNotEmpty() }?.let { "${landingNoWordFromRunner.replaceFirstChar { c -> c.lowercase() }} $it" }
                    ?: landingNoWordFromTheRunner.replaceFirstChar { it.lowercase() }
                clauses += "$who for ${minutes(since)}m"
            }
            "LEGACY" -> clauses += landingReportsOnlyBetweenSteps.replaceFirstChar { it.lowercase() }
        }
        if (check?.text("name") == "MERGE_CHECK" && typicalMs != null) clauses += "$landingUsually ~${Math.round(typicalMs / 60_000.0)}m"
        if (claim != null && claim >= 1) {
            clauses += "$landingClaim $claim"
            if (round != null) clauses += landingRoundClause(round, kind)
        }
        if (claim != null && claim > 1 && startedAt?.let(ProjectTime::parse) != null) {
            val claimedAt = ProjectTime.parse(startedAt)!!
            val first = firstStartedAt?.let(ProjectTime::parse)
            clauses += if (first != null) "$landingTakenOver ${landingClockTime(claimedAt)} · $landingFirstStarted ${landingClockTime(first)}"
                else "$landingTakenOver ${landingClockTime(claimedAt)}"
        }
        return LandingLiveness(if (budget != null) "$stepClock $landingOf ${budget}m" else stepClock, clauses, ticking)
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
        typicalMs: Int? = null, livenessWord: String? = null, firstStartedAt: String? = null, blockingReason: JsonObject? = null, onPullRequest: Boolean = false): LandingLine {
        val lockWait = localLockWait(running, livenessWord, blockingReason)
        // A queued job's heartbeat and phase can be an earlier claim's: only a running job's count.
        val reported = heartbeatAt?.let(ProjectTime::parse)
        val lastUpdate = if (running) reported ?: updatedAt else updatedAt
        val elapsedAt = if (unavailable || silent) minOf(now, lastUpdate ?: now) else now
        val age = lastUpdate?.let { (max(0.0, seconds(it, now)) / 60).toInt() }
        val elapsed = startedAt?.let(ProjectTime::parse)?.let { seconds(it, elapsedAt) } ?: 0.0
        val report = if (silent) (if (reported != null) age?.let { landingNoReportFor(it) } else null) ?: landingNoReportYet
            else age?.let { if (it == 0) "Updated just now" else "Updated ${it}m ago" }
        val state = when { unavailable -> "Update unavailable"; silent -> landingNoReport; running && lockWait != null -> landingWaiting
            running -> phaseWords(main)[phase] ?: "running"
            // Held on its pull request, not queued: GitHub is what it waits for (design §4.2).
            onPullRequest -> "waiting for GitHub"; else -> "queued" }
        val v6 = if (unavailable) null else landingLiveness(livenessWord, running, startedAt, heartbeatAt, kind, claim, round, check, stepStartedAt,
            outputMovedAt, typicalMs, runner, firstStartedAt, now, updatedAt, lockWait)
        // A legacy claim's runner reports only between steps, so its quiet is not a stall: the ring keeps turning and the line says
        // why. SILENT is the state that stops it.
        return LandingLine(word, what, running && !unavailable && !silent && livenessWord != "SILENT", state,
            v6?.clock ?: landingClock(elapsed), if (running) "Elapsed" else "Queued for", report, wait, liveness = v6)
    }

    /** A job the server judged timed out: how long its runner has said nothing, in whole minutes, against the limit it went past. */
    private fun timedOutLine(job: JsonObject, word: String, what: String?, now: Instant, wait: String? = null): LandingLine {
        val minutes = (job.text("heartbeatAt") ?: job.text("startedAt"))?.let(ProjectTime::parse)?.let { max(0, (seconds(it, now) / 60).toInt()) } ?: 0
        return LandingLine(word, what, false, landingTimedOut, "${minutes}m", landingNoReportFor, landingLimit(job.number("limitSeconds") ?: 600), wait,
            timedOut = true)
    }

    /** The line under a job: what a timed-out job's runner did, or which generation a retried job is and who asked for it. Whether a
     * push may have happened is read off the step it stopped at. */
    private fun landingJobDetail(job: JsonObject, zone: ZoneId, main: String): String? {
        // An instant the clock cannot read is said to be one, never a wrong time.
        fun time(iso: String?) = iso?.let(ProjectTime::parse)?.let { landingClockTime(it, zone) } ?: "--:--"
        if (job.flag("timedOut")) {
            val runner = job.text("runnerName")?.takeIf { it.isNotEmpty() }?.let { "Runner $it" } ?: "The runner"
            val step = phaseWords(main)[job.text("phase")] ?: "running"
            // A merge check never pushes: J12's "may have been pushed" is about a landing's push, and a check that stopped has
            // nothing to say about one.
            val push = if (job.text("kind") == "CHECK_PROMOTION") null
                else if (job.text("phase") == "PUSH" || job.text("phase") == "VERIFY") landingMayHaveBeenPushed else landingNoPushRecorded
            return "$runner took it at ${time(job.text("startedAt"))} · stopped at $step" + (push?.let { " · $it" } ?: "")
        }
        val retriedBy = job.text("retriedBy") ?: return null
        val who = if (retriedBy == "OWNER") landingRetriedByOwner else landingRetriedByCoordinator
        return "Generation ${job.number("generation") ?: 1} · $who at ${time(job.text("queuedAt"))}"
    }

    // MARK: criteria
    const val metByItsWork = "Met by its work"
    const val notMetByItsWork = "Not met by its work"
    private val unmetClause = mapOf(
        "NO_WORK_SERVES_IT" to "No task says it serves this criterion.",
        "SERVING_WORK_UNSETTLED" to "Work filed under it has not settled by the criterion that work declared.",
        "DECLARATION_STALE" to "Work here was filed against an earlier wording of this criterion.",
    )
    private val requiredActionSentence = mapOf(
        "RUN_ACCEPTANCE_COMMAND" to "needs its acceptance command to run",
        "OBTAIN_INDEPENDENT_VERIFICATION_PASS" to "needs an independent verification pass",
        "RECORD_VERIFICATION_VERDICT" to "needs its verdict recorded",
        "SUBMIT_EVIDENCE_AND_AWAIT_INDEPENDENT_DECISION" to "needs evidence submitted, then an independent decision",
    )
    /** null when the read did not answer for it: a third state, never "not met". Where met work landed names the project's main
     * branch, `main`. */
    fun criterionWork(c: JsonObject, integrationRef: String?, main: String = RunSettings.defaultMainBranch): CriterionWork? {
        val satisfied = ProjectDoc.satisfied(c) ?: return null
        var landing: String? = null; var warning: String? = null
        // D2 A: a landing reason read for it decides the half-sentence, in the Done card's words; an unmet criterion says none. Absent
        // (a public page, an older server) the row keeps the words its `landing` lane gives it.
        val reasoned = "landingReason" in c
        if (reasoned) landing = criterionLandingHalfSentence(satisfied, c.text("landingReason"), main)
        else if (satisfied) c.text("landing")?.let { raw -> when (raw) {
            "ON_INTEGRATION_LINE" -> { landing = "on ${integrationRef ?: "the project branch"}"; warning = "not on $main yet" }
            "LANDED" -> landing = "on $main"
            "UNKNOWN" -> landing = "no merge receipt either way"
            else -> landing = raw
        } }
        val reasons = c.objects("unmet").map { reason ->
            CriterionWork.Reason(unmetClause[reason.text("clause")] ?: reason.text("clause").orEmpty(), reason.objects("heldUpBy").map {
                CriterionWork.HeldUp(it.text("taskId").orEmpty(), it.text("title").orEmpty(), requiredActionSentence[it.text("requiredAction")] ?: it.text("requiredAction").orEmpty())
            })
        }
        val flagged = if (reasoned) c.text("landingReason") in setOf("NO_RECEIPT", "NO_BRANCH") else c.text("landing") == "UNKNOWN"
        return CriterionWork(if (satisfied) metByItsWork else notMetByItsWork, landing, warning, satisfied && flagged, reasons)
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
    fun criteriaStanding(count: Int) = "$count ${if (count == 1) "criterion" else "criteria"} stated. Whether one is met is read off the work filed under it; nothing in Orbit judges the criteria themselves."
    const val noCriteria = "No criteria are stated for this project."
    fun criteriaDisclosure(total: Int, limit: Int, expanded: Boolean): Pair<String, String>? {
        if (total <= limit) return null
        return (if (expanded) "Show first $limit criteria" else "View all $total criteria") to
            (if (expanded) "Showing all $total criteria" else "${total - limit} more not shown")
    }
    const val criteriaOutcomeNote = "Tasks track process · Nothing judges these criteria."
    const val howItsChecked = "How it's checked"
    const val instructionsHeading = "Instructions"
    const val noInstructions = "No instructions set"

    // MARK: coordinator
    fun coordinatorFinished(status: JsonObject) = status.text("state") == "LIVE" &&
        status.obj("coordination")?.obj("session")?.text("lifecycleState") in setOf("COMPLETED", "ARCHIVED")
    fun coordinatorPill(status: JsonObject): Pill {
        val session = status.obj("coordination")?.obj("session")
        if (status.text("state") == "LIVE" && session != null && !coordinatorFinished(status)) {
            // What waits on the reader (cards and owner decisions, both in `pendingApprovals`) comes before
            // Working; a turn that ended on its own is the resting state and reads Idle (owner, 2026-10-15).
            if ((session.number("pendingApprovals") ?: 0) > 0) return Pill("Needs you", TagTone.WARNING)
            val run = session.text("runState")
            if (run == "RUNNING" || (run == "AWAITING_INPUT" && session.flag("engineTurnActive"))) return Pill("Working", TagTone.BRAND)
            return Pill("Idle", TagTone.NEUTRAL)
        }
        if (coordinatorFinished(status)) return Pill("Completed", TagTone.NEUTRAL)
        return when (status.text("state")) {
            "NEVER_OPENED" -> Pill("Not started", TagTone.NEUTRAL)
            "TRASHED" -> Pill("Deleted", TagTone.NEUTRAL)
            else -> Pill("Cannot be opened", TagTone.DANGER)
        }
    }
    fun coordinatorOrdinal(generation: String?): String {
        val n = (generation?.toIntOrNull() ?: 0) + 1
        val suffix = if (n % 100 in 11..13) "th" else when (n % 10) { 1 -> "st"; 2 -> "nd"; 3 -> "rd"; else -> "th" }
        return "$n$suffix coordinator of this project"
    }
    fun lastActive(session: JsonObject, readAt: String?): String? {
        val newest = listOf("lastTurnAt", "startedAt", "finishedAt", "completedAt").mapNotNull { session.text(it)?.let(ProjectTime::parse) }.maxOrNull() ?: return null
        val now = readAt?.let(ProjectTime::parse) ?: return null
        val diff = seconds(newest, now)
        return when {
            diff < 60 -> "last active just now"
            diff < 3_600 -> "last active ${(diff / 60).toInt()}m ago"
            diff < 86_400 -> "last active ${(diff / 3_600).toInt()}h ago"
            else -> "last active ${(diff / 86_400).toInt()}d ago"
        }
    }
    private val wakeupWord = mapOf("DELIVERED" to "delivered", "QUEUED" to "queued", "RETURNED" to "returned", "NONE" to "none yet")
    fun wakeupsLine(w: JsonObject, now: Instant): String {
        val state = w.text("state").orEmpty()
        val word = wakeupWord[state] ?: state
        val ago = w.text("at")?.let { SharePanelCopy.ago(it, now) } ?: return word
        return if (state == "DELIVERED") "$word · last $ago" else "$word · $ago"
    }
    fun selfStartedLine(f: JsonObject): String {
        val limit = f.number("limit")
        val count = if (limit != null) "${f.n("selfStartedToday")} of $limit" else "${f.n("selfStartedToday")} · no limit"
        return if (f.flag("paused")) "$count · paused" else count
    }
    fun selfStartedFraction(f: JsonObject): Float? { val limit = f.number("limit")?.takeIf { it > 0 } ?: return null; return min(1f, f.n("selfStartedToday").toFloat() / limit) }
    fun coordinatorPress(finished: Boolean, waiting: Int) =
        if (finished || waiting == 0) "Open coordinator" else "Review $waiting request${if (waiting == 1) "" else "s"}"
    fun dispatchNote(openTaskCount: Int?, finished: Boolean): Pair<String, String> {
        if (finished) return "Open work" to when (openTaskCount) {
            null -> "A completed conversation is told nothing new, and this project still points at it."
            0 -> "A completed conversation is told nothing new. No open tasks remain."
            else -> "A completed conversation is told nothing new — and $openTaskCount open task${if (openTaskCount == 1) " still points" else "s still point"} at it."
        }
        return "Manual dispatch" to when (openTaskCount) {
            null -> "Open tasks are coordinated from this conversation."
            0 -> "No open tasks remain."
            else -> "$openTaskCount open task${if (openTaskCount == 1) " is" else "s are"} coordinated from this conversation."
        }
    }
    const val finishedCoordinatorNote = "A new coordinator opens empty — this conversation stays completed and readable, and stops being the one this project is coordinated from."
    const val startNewCoordinator = "Start a new coordinator"
    fun startNewCoordinatorDetail(finished: Boolean) = if (finished)
        "Opens empty. This conversation stays completed and readable, and stops being the one this project is coordinated from."
        else "Completes this conversation first, then opens an empty one here. Nothing is deleted — it stays readable."
    const val replaceCoordinatorQuestion = "Complete this conversation and start a new coordinator?"
    const val replaceCoordinatorDetail = "The current conversation is completed — a turn in flight finishes first — and this project starts coordinating from a new, empty one. Nothing is deleted: the completed conversation stays readable."
    const val replaceCoordinatorConfirm = "Complete and start a new one"
    const val replaceCoordinatorKeep = "Keep this coordinator"

    // MARK: open items
    const val openItemsHeading = "Open items"
    const val needsYouGroup = "Needs you"
    const val noOpenItems = "No open items"
    const val openItemsUnread = "Open items couldn't be loaded"
    /** What the toolbar's Open items says aloud before its read has answered, or once it has failed. */
    const val openItemsLoading = "Loading"
    const val openItemsCantLoad = "Couldn't load open items"
    const val closeOpenItems = "Close open items"
    data class OpenItemsSummary(val needsYou: Int) {
        val count get() = needsYou
        val attention get() = if (needsYou <= 0) null else if (needsYou == 1) "1 item needs you" else "$needsYou items need you"
        val subtitle get() = attention ?: noOpenItems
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
    fun who(row: JsonObject) = if (row.text("assignee") == "COORDINATOR") "Coordinator" else "You"
    fun waitingLabel(row: JsonObject, now: Instant): String {
        val since = row.text("waitingSince")?.let(ProjectTime::parse) ?: now
        val waited = SharePanelCopy.span(seconds(since, now))
        if (row.text("assignee") == "COORDINATOR") {
            val escalateAt = row.text("escalateAt")?.let(ProjectTime::parse) ?: return "waiting $waited"
            val left = seconds(now, escalateAt)
            return if (left > 0) "$waited · goes to you in ${SharePanelCopy.span(left)}" else "$waited · due to come to you"
        }
        row.text("escalatedAt")?.let { at -> SharePanelCopy.ago(at, now)?.let { return "escalated $it" } }
        return "waiting $waited"
    }
    fun actionLabel(action: String) = when (action) {
        "REVIEW" -> "Review"; "ANSWER" -> "Answer"; "RESUME" -> "Resume"; "OPEN_COORDINATOR" -> "Open coordinator"; "OPEN_TASK_SESSION" -> "Open task session"
        // §2.9 LS6's two landing doors (board v4 07): the way into the landing an item is about, and the owner's end of a timed-out
        // attempt (J-T10). The words are `LandingSessionCopy`'s and `ExceptionCards`' own on the cards; these are the project page's.
        "OPEN_LANDING" -> "Open landing"; "ABANDON" -> "Abandon"
        else -> null
    }
    /** The first action the server listed that this client can carry out. */
    fun primaryAction(row: JsonObject): String? = row.strings("actions").firstOrNull { action -> when (action) {
        "REVIEW", "ANSWER", "OPEN_COORDINATOR" -> true
        "RESUME" -> row.text("fuseEpisodeId") != null
        "OPEN_TASK_SESSION" -> row.text("sessionId") != null || row.text("taskId") != null
        // A reading door onto the landing this item is about, and the one job an Abandon ends; either is drawn only where the row
        // carries the address it needs.
        "OPEN_LANDING" -> !row.text("landingSessionId").isNullOrEmpty()
        "ABANDON" -> !row.text("integrationJobId").isNullOrEmpty()
        else -> false
    } }

    // MARK: integration line
    /** The row under the title; where the line stands against main names the project's main branch, its `upstreamRef`. */
    fun integrationFacts(view: JsonObject, now: Instant): List<String>? {
        val line = view.text("line")?.takeIf { it == "MAIN" || it == "PROJECT_BRANCH" } ?: return null
        val branch = line == "PROJECT_BRANCH"
        val main = mainOf(view)
        val facts = mutableListOf(if (branch) view.text("ref") ?: "project branch" else main)
        if (branch) view.number("commitsAheadOfUpstream")?.let { facts += "$it commit${if (it == 1) "" else "s"} ahead of $main at last measurement" }
        if (branch) view.text("lastUpstreamSyncAt")?.let { SharePanelCopy.ago(it, now) }?.let { facts += "synced with $main $it" }
        facts += "Running jobs ${view.n("integratingCount")} · Queued ${view.n("queuedCount")}"
        facts += "Last landing check ${when (view.text("mergeCheckOnTip")) { "PASSING" -> "✓ passing"; "FAILING" -> "✕ failing"; else -> "not checked" }}"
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
    const val runStalled = "no output 10+ min"
    /** A task set to start by hand (`autoRunWhenReady: false`), as its row says it: the Project started card's words for the same
     * tasks. Web's `PROJECT_TASK_STARTS_BY_HAND`, OrbitKit's `ProjectPage.startsByHand`. */
    const val startsByHand = "set to start by hand"
    private val runReasonLabel = mapOf("TURN" to "Turn in progress", "BACKGROUND_JOB" to "Background job", "WAITING" to "Waiting to be woken")
    /** What a running task says it is doing: "Running · Background job", and "· no output 10+ min" when it stalled; null when the
     * server gave no reason. Web's and OrbitKit's `runningLabel`. */
    fun runningLabel(runReason: String?, runStalled: Boolean): String? {
        if (runReason.isNullOrEmpty()) return null
        val label = "Running · ${runReasonLabel[runReason] ?: runReason}"
        return if (runStalled) "$label · ${ProjectPage.runStalled}" else label
    }
    fun workTag(t: JsonObject): Tag? {
        val state = workState(t)
        // Held for a person to start (G5): said on the row in the Project started card's words. `false`, not absent — an older server
        // sends no flag, and that is no claim.
        if (t["autoRunWhenReady"] == JsonPrimitive(false) && (state == "READY" || (state == "BLOCKED" && !waitsForLanding(t))))
            return if (state == "READY") Tag("Ready · $startsByHand", TagTone.WARNING) else Tag("Blocked · $startsByHand", TagTone.NEUTRAL)
        return workTagByState(t, state)
    }
    private fun workTagByState(t: JsonObject, state: String): Tag? = when (state) {
        "READY" -> Tag(if (t.flag("autoRunWhenReady")) "Ready · automatic dispatch" else "Ready · can start now", TagTone.WARNING)
        // A stalled run (G4) says so on its row as well as in the run queue.
        "RUNNING" -> if (t.flag("runStalled")) Tag("Running · $runStalled", TagTone.WARNING) else Tag("Running", TagTone.BRAND)
        "BLOCKED" -> if (waitsForLanding(t)) null else Tag("Blocked", TagTone.NEUTRAL)
        "AWAITING_VERIFICATION" -> Tag(when (t.text("verificationState")) {
            "FAILED" -> "Verification failed"; "MISSING" -> "Missing verifier"; "RUNNING" -> "Awaiting verification · verifier running"
            "BLOCKED" -> "Awaiting verification · verifier blocked"; "PASSED" -> "Awaiting verification · applying result"; else -> "Awaiting verification"
        }, if (t.text("verificationState") == "FAILED") TagTone.DANGER else TagTone.VERIFICATION)
        "FAILED" -> Tag("Failed", TagTone.DANGER)
        else -> null
    }
    fun integrationTag(t: JsonObject, ref: String?, upstreamRef: String?): Tag? {
        if (waitsForLanding(t)) { val n = t.n("landingWaitCount"); return Tag("Waits for $n task${if (n == 1) "" else "s"} to land", TagTone.NEUTRAL) }
        val integration = t.obj("integration") ?: return null
        val who = if (integration.text("handler") == "OWNER") "you" else "coordinator"
        return when (integration.text("state")) {
            "QUEUED" -> Tag("Queued for integration", TagTone.NEUTRAL)
            "RUNNING" -> if (integration["checksRunningForMs"] == null || integration["checksRunningForMs"] is JsonNull) Tag("Integrating", TagTone.BRAND) else Tag("Integrating · checking", TagTone.BRAND)
            "CONFLICT" -> Tag("Conflict · $who", TagTone.DANGER)
            "CHECK_FAILED" -> Tag("Checks failed · $who", TagTone.DANGER)
            "ERROR" -> Tag("Integration error · $who", TagTone.DANGER)
            // Revision 42 (board ④ e ②): its own session is fixing it, which asks nothing of anyone else.
            "FIXING" -> Tag(io.orbitd.android.reader.LandingFixWindowCopy.LANDING_FIXING, TagTone.VERIFICATION)
            "AWAITING_OWNER" -> Tag("Awaiting your approval", TagTone.WARNING)
            "AWAITING_OBSERVATION" -> Tag(waitingToBeSeenOn(upstreamRef ?: "main", integration.text("deliveredSha")), TagTone.NEUTRAL)
            "ON_INTEGRATION_LINE" -> Tag("On ${ref ?: "the project branch"}", TagTone.SUCCESS)
            "ON_UPSTREAM" -> Tag("On ${upstreamRef ?: "main"}", TagTone.SUCCESS)
            else -> null
        }
    }
    /** §10.9's second segment for an AGENT_PUSH task its line has not been seen to carry yet: "Waiting to be seen on main · 9f1c2ab" —
     * the commit it was delivered as, short — and the words alone while that commit is not frozen (`deliveredSha` null). Once seen, the
     * row reads `On <branch>` (the browser's `waitingToBeSeenOn`). */
    fun waitingToBeSeenOn(branch: String, deliveredSha: String?): String {
        val words = "Waiting to be seen on $branch"
        return if (deliveredSha.isNullOrEmpty()) words else "$words · ${deliveredSha.take(7)}"
    }
    /** The web's bands, the server's order kept inside each (`taskGroups`). */
    fun taskGroups(items: List<JsonObject>): List<TaskGroup> {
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
            add("running", "Running", running)
            add("integrating", "Pending landing", integrating)
            add("ready", "Ready · can start now", ready)
            add("awaiting-verification", "Awaiting verification · subject work must not be started", awaiting)
            add("failed", "Failed · coordinated continuation", failed)
            add("waiting-for-landing", "Waiting · for a prerequisite to land", landing)
            byLevel.forEach { (level, tasks) -> add("level-$level", if (level == 0) "Blocked · no executable work at this level" else "Blocked · topology level $level", tasks) }
            add("landed", "Landed", landed)
            add("settled", "Done / Cancelled", settled, settled = true)
        }
    }
    /** [noLine]: the project started with no line (§12.16), and its rows have no landing segment. */
    fun rowTags(task: JsonObject, heading: String, ref: String?, upstreamRef: String?, noLine: Boolean = false): List<Tag> = buildList {
        workTag(task)?.let { lane -> if (lane.text != heading && !heading.startsWith(lane.text + " · ")) add(lane) }
        if (!noLine) integrationTag(task, ref, upstreamRef)?.let(::add)
    }
    fun taskGlyph(t: JsonObject) = when (t.text("status")) { "IN_PROGRESS" -> Glyph.DISC; "OPEN" -> Glyph.TRIANGLE; "DONE" -> Glyph.CHECK; "FAILED" -> Glyph.CROSS; else -> Glyph.SQUARE }

    // MARK: work overview when the work is not moving
    fun manualReady(queue: JsonObject?, status: String, started: Boolean?, paused: Boolean): JsonObject? {
        if (status != "OPEN" || started == false || paused) return null
        return queue?.obj("manualReady")?.takeIf { (it.number("count") ?: 0) > 0 }
    }
    const val manualReadyTitle = "Ready to start"
    const val manualReadyPress = "Open task"
    fun manualReadySentence(count: Int) = "$count task${if (count == 1) " is" else "s are"} set to start manually."
    fun wrappingUp(status: String, b: JsonObject, inFlight: JsonObject?): Boolean =
        status == "OPEN" && b.n("running") == 0 && b.n("ready") == 0 && b.n("blocked") == 0 && b.n("awaitingVerification") == 0 && b.n("failed") == 0 &&
            b.n("done") + b.n("cancelled") > 0 && b.n("integrating") == 0 && b.n("onIntegrationLine") == 0 && inFlight == null
    const val wrapUpTitle = "Ready to wrap up"
    fun wrapUpSentence(settled: Int) = "All $settled task${if (settled == 1) " is" else "s are"} settled. The project stays open until its outcome is confirmed."

    // MARK: blockers
    private val blockerReasonHeadlines = mapOf(
        "OUTSIDE_DECLARED_SCOPE" to BlockerHeadline("Needs your approval", TagTone.WARNING, "Changed files it didn’t declare"),
        "ACCEPTANCE_STANDARD_MOVED" to BlockerHeadline("Standard moved", TagTone.WARNING, "Its acceptance criterion changed after it started"),
        "CRITERION_EXEMPTION_ARGUED" to BlockerHeadline("Needs your decision", TagTone.WARNING, "Agent says this criterion doesn’t apply"),
        "MERGE_REFUSED_BY_GIT" to BlockerHeadline("Merge conflict", TagTone.DANGER, "Git refused to merge it"),
    )
    private fun reason(blocker: JsonObject) = blocker.obj("detail")?.text("reason")
    fun blockerHeadline(blocker: JsonObject): BlockerHeadline {
        reason(blocker)?.let { blockerReasonHeadlines[it] }?.let { return it }
        val (tag, tone) = when (blocker.text("owner")) { "USER" -> "Needs you" to TagTone.WARNING; "COORDINATOR" -> "Coordinator" to TagTone.BRAND; else -> "System" to TagTone.NEUTRAL }
        val kind = blocker.text("kind").orEmpty()
        // A refused source says why in the words the run's own card uses (A08-5; iOS 698b707ea).
        if (kind == SessionRunStart.unresolvedBlockerKind) return BlockerHeadline(tag, tone,
            SessionRunStart.refusalProse(blocker.obj("detail")?.text("fixAction")).first)
        val words = kind.lowercase().split("_").filter { it.isNotEmpty() }.joinToString(" ")
        return BlockerHeadline(tag, tone, if (words.isEmpty()) kind else words.replaceFirstChar { it.uppercase() })
    }
    fun blockerSubjectLine(blocker: JsonObject): String? {
        val parts = listOfNotNull(blocker.text("subjectTitle")?.takeIf { it.isNotEmpty() }) +
            if (reason(blocker) == "ACCEPTANCE_STANDARD_MOVED" && blocker.number("criterionOrdinal") != null && blocker.number("criterionRevision") != null)
                listOf("criterion ${blocker.number("criterionOrdinal")} is now revision ${blocker.number("criterionRevision")}") else emptyList()
        return parts.takeIf { it.isNotEmpty() }?.joinToString(" · ")
    }
    private val blockerDecisions = mapOf(
        "CRITERION_EXEMPTION_ARGUED" to BlockerDecision("Does the agent’s explanation make this criterion inapplicable to this work?", "Accept the explanation", "Leave it open"),
        "OUTSIDE_DECLARED_SCOPE" to BlockerDecision("Are these extra files part of the delivery you want to accept?", "Accept these files", "Leave it open"),
        "ACCEPTANCE_STANDARD_MOVED" to BlockerDecision("Does this delivery satisfy the criterion as it reads today?", "Confirm it meets the criterion", "Leave it open"),
        "MERGE_REFUSED_BY_GIT" to BlockerDecision("Has the merge conflict been resolved and checked?", "Mark the conflict resolved", "Leave it open"),
    )
    fun blockerDecision(blocker: JsonObject) = reason(blocker)?.let { blockerDecisions[it] }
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
    fun blockerSince(firstSeenAt: String?, now: Instant): String {
        val at = firstSeenAt?.let(ProjectTime::parse) ?: return "since just now"
        val elapsed = seconds(at, now)
        return when { elapsed < 60 -> "since just now"; elapsed < 3_600 -> "since ${(elapsed / 60).toInt()}m"; elapsed < 86_400 -> "since ${(elapsed / 3_600).toInt()}h"; else -> "since ${(elapsed / 86_400).toInt()}d" }
    }
    fun blockerResolution(blocker: JsonObject, zone: ZoneId = ZoneId.systemDefault()): String {
        val whenText = blocker.text("resolvedAt")?.let(ProjectTime::parse)?.atZone(zone)?.let { " (%02d-%02d %02d:%02d)".format(it.monthValue, it.dayOfMonth, it.hour, it.minute) } ?: ""
        val note = blocker.text("resolutionNote")?.trim().orEmpty()
        return when (blocker.text("resolvedBy")) {
            "AUTO" -> "Auto-resolved — ${note.ifEmpty { "its condition no longer holds" }}$whenText"
            "USER" -> "Resolved by you — ${note.ifEmpty { "no reason was recorded" }}$whenText"
            "COORDINATOR" -> "Resolved by the coordinator${if (note.isEmpty()) "" else " — $note"}$whenText"
            else -> "Resolved$whenText"
        }
    }
    fun blockersOpen(count: Int) = "$count open"
    fun blockerName(blocker: JsonObject) = listOf(blockerHeadline(blocker).title, blocker.text("subjectTitle").orEmpty()).filter { it.isNotEmpty() }.joinToString(" · ")
    fun blockerResolvedLine(blocker: JsonObject, zone: ZoneId = ZoneId.systemDefault()) = "${blockerName(blocker)} — ${blockerResolution(blocker, zone)}"
    fun blockersResolvedSummary(blockers: JsonObject, zone: ZoneId = ZoneId.systemDefault()): String? {
        val count = blockers.number("resolvedCount") ?: 0
        val latest = blockers.objects("resolved").firstOrNull()
        if (count <= 0 || latest == null) return null
        return "$count resolved · latest: ${blockerResolution(latest, zone)}"
    }
    const val resolveBlockerNote = "Accepting records your name and note"
    const val blockerDecisionLabel = "Your decision"
    const val blockerArgumentLabel = "Agent’s explanation"
    const val blockerCriterionLabel = "Current criterion"
    const val blockerFilesLabel = "Files this blocker names"
    const val blockerReasonLimit = 2000
    fun resolveBlockerMessage(blocker: JsonObject): String {
        val r = reason(blocker)
        val argument = blocker.text("agentArgument")?.trim().orEmpty()
        val criterion = blocker.text("criterionText")?.trim().orEmpty()
        val paths = blocker.obj("detail")?.strings("paths").orEmpty()
        return buildList {
            add(blockerName(blocker))
            blockerDecision(blocker)?.let { add("$blockerDecisionLabel\n${it.question}") }
            if (r == "CRITERION_EXEMPTION_ARGUED" && argument.isNotEmpty()) add("$blockerArgumentLabel\n$argument")
            if ((r == "CRITERION_EXEMPTION_ARGUED" || r == "ACCEPTANCE_STANDARD_MOVED") && criterion.isNotEmpty()) add("$blockerCriterionLabel\n$criterion")
            if (paths.isNotEmpty()) add((listOf(blockerFilesLabel) + paths).joinToString("\n"))
            add("$resolveBlockerNote.")
        }.joinToString("\n\n")
    }
    fun resolveBlockerPress(blocker: JsonObject) = if (blockerDecision(blocker) == null) "Resolve…" else "Review…"
    fun resolveBlockerTitle(blocker: JsonObject) = if (blockerDecision(blocker) == null) "Resolve this blocker" else "Review this blocker"
    fun resolveBlockerQuestion(blocker: JsonObject) = if (blockerDecision(blocker) == null) "Why is it no longer blocking?" else "What did you verify?"
    fun resolveBlockerConfirm(blocker: JsonObject) = blockerDecision(blocker)?.acceptLabel ?: "Resolve"
    fun resolveBlockerKeep(blocker: JsonObject) = blockerDecision(blocker)?.keepLabel ?: "Cancel"

    // MARK: run queue
    fun queueSummary(q: JsonObject): String {
        val parts = buildList {
            if (q.n("runningCount") > 0) add("${q.n("runningCount")} running")
            if (q.n("queuedCount") > 0) add("${q.n("queuedCount")} queued")
            add("${q.n("readyCount")} ready")
            if (q.n("pausedCount") > 0) add("${q.n("pausedCount")} ready in paused lists")
        }
        val active = q.n("runningCount") + q.n("queuedCount") > 0
        val ranking = if (q.obj("impactTruncated") != null) (if (active) "active first · remaining tasks in stable order" else "stable order")
            else if (active) "ready tasks sorted by work unblocked" else "sorted by work unblocked"
        return (parts + ranking).joinToString(" · ")
    }
    fun queueHelp(q: JsonObject) = buildList {
        if (q.n("runningCount") + q.n("queuedCount") > 0) add("Active tasks stay here until their run ends.")
        if (q.n("readyCount") > 0) add("Ready tasks can start now.")
        if (q.n("pausedCount") > 0) add("Paused candidates meet every other run requirement; resume their task list to make Run available.")
    }.joinToString(" ")
    const val queueEmpty = "No tasks are ready, running, or otherwise ready inside a paused task list. A task appears here when its prerequisites are complete and it has an assigned workspace."
    fun queueImpactTruncated(maxTasks: Int) = "Impact ranking not computed" to
        "This project has more than $maxTasks unfinished tasks, so tasks are shown without downstream impact ranking."
    fun queueRowState(item: JsonObject) = when (item.text("runState")) {
        "RUNNING" -> runningLabel(item.text("runReason"), item.flag("runStalled")) ?: "Work in progress"
        "QUEUED" -> "Waiting for runner"
        "PAUSED" -> item.obj("pausedList")?.text("title")?.takeIf { it.isNotEmpty() }?.let { "List paused · $it" } ?: "List paused"
        else -> "Prerequisites complete"
    }
    fun queueImpact(item: JsonObject): String {
        val n = item.number("downstreamBlocked") ?: return when (item.text("runState")) { "READY" -> "Ready now"; "PAUSED" -> "Ready after resume"; else -> "Impact not ranked" }
        return "Unblocks $n ${if (n == 1) "task" else "tasks"}"
    }
    const val runPress = "Run"
    const val runPressStarting = "Starting"
    const val openRunSession = "Open session"
    const val resumeListPress = "Resume list"
    const val resumeListNote = "Resumed from the project Run queue"
    fun queueRowTag(state: String?) = when (state) { "RUNNING" -> "Running"; "PAUSED" -> "Paused"; else -> "Queued" }
    fun resumeListQuestion(list: JsonObject) = "Resume “${list.text("title").orEmpty()}”?"
    fun resumeListDetail(item: JsonObject): String {
        val list = item.obj("pausedList") ?: return "This task list must be resumed before the task can run."
        val ready = list.n("readyCount")
        val eligible = "$ready otherwise-ready ${if (ready == 1) "task" else "tasks"}"
        val auto = list.n("autoRunReadyCount")
        val immediate = if (auto > 0) " $auto ${if (auto == 1) "is" else "are"} configured to auto-run and may start immediately." else ""
        return "This removes the pause from the entire list. $eligible will become eligible.$immediate Other automatic or scheduled work in the list can also dispatch once resumed."
    }

    // MARK: the ⋯ menu's status questions (ProjectsView.swift)
    fun confirmTitle(status: String, title: String) = when (status) {
        "DONE" -> "Record “$title” as done?"; "CANCELLED" -> "Stop pursuing “$title”?"; else -> "Reopen “$title”?"
    }
    fun confirmButton(status: String) = when (status) { "DONE" -> "Record as done"; "CANCELLED" -> "Record as cancelled"; else -> "Reopen" }
    fun confirmMessage(status: String, doc: JsonObject, buckets: JsonObject?): String = when (status) {
        "DONE" -> ProjectDone.recordAsDoneTally(doc)
        "CANCELLED" -> {
            val unfinished = buckets?.let { it.n("running") + it.n("ready") + it.n("blocked") + it.n("awaitingVerification") + it.n("failed") } ?: 0
            "$unfinished unfinished ${if (unfinished == 1) "task stays" else "tasks stay"} filed under it and won’t start. A run already going is not stopped."
        }
        else -> "Reopening puts this project back to Open, so its tasks can start again, and changes nothing else: its tasks, its stated criteria and its history stay as they are."
    }
    const val deleteTitle = "Delete this project?"
    const val deleteMessage = "Only a project with no tasks can be deleted."
    const val deletePress = "Delete project"
    const val gone = "This project is gone"
    const val goneDetail = "It was deleted, or it belongs to another account."
    const val loadFailed = "The project couldn't be loaded"
    const val listLoadFailed = "Projects couldn't be loaded"
    const val listLoadFailedDetail = "Check the connection, then try again."
    const val noProjects = "No projects"
    const val noProjectsDetail = "Ask an agent in any session to start a project: it files the goal, the criteria and the first tasks, and the project shows up here."
    const val searchProjects = "Search projects"
}

/** "Start this project?" as the project page, the owner's sheet and the coordinator's card say it — OrbitKit's
 * `StartProject` (StartProject.swift, ProjectRunSettings.swift) with `CriteriaDecision.swift`'s seal words. */
object StartProjectCopy {
    const val title = "Start this project?"
    const val readyToStart = "Ready to start"
    const val doneWhen = "Done when"
    const val plan = "Plan"
    const val howItRuns = "How it runs"
    const val viewTasks = "View tasks ›"
    /** Beside it, while the plan is listed by level: the project page's task graph, full screen. */
    const val taskGraph = "Task graph"
    const val action = "Start the project"
    const val nobodyAsked = "Nobody asked yet"
    const val noCoordinatorYet = "no coordinator yet"
    const val coordinator = "Coordinator"
    const val more = "More"
    const val less = "Less"
    const val notRecorded = "That start was not recorded"
    const val requestGone = "The plan changed after the coordinator asked, so this request no longer stands. Orbit " +
        "shows the card again when the coordinator asks to start the new plan."
    const val opensCoordinator = "This project has no coordinator yet. Orbit opens one where its tasks run when it starts."
    const val now = "Now"
    const val you = "You"
    const val notStarted = "Not started"
    const val rowAsked = "The coordinator asked"
    const val rowOwn = "Start…"
    const val rowNotAsked = "not asked yet"
    const val coordinatorAsked = "The coordinator asked"
    const val showLess = "Show less"
    fun readAll(count: Int) = "Read all $count in full"
    /** `AcceptanceConfirmations.staleExplanation(nil)`: the seal could not be read, so no press is offered. */
    const val unreadSeal = "This card could not be re-read just now, so the version it would confirm cannot be named — and a confirmation " +
        "that names no version is not one. The criteria themselves are untouched by this."
    const val maxConcurrentTasks = 100
    /** The escalation window a project has when the read does not say. */
    const val defaultEscalationSeconds = 7_200
    /** `CriteriaDecisions.shortSeal`: enough to tell two seals apart. */
    fun shortSeal(seal: String) = if (seal.isEmpty()) "(unreadable)" else seal.take(12)
    /** The project branch as the first option names it, without `refs/heads/`: the one the request names, else the server's default
     * ([defaultProjectBranchName], a full ref), else `project/<id>` for a server that sends neither. */
    fun branch(projectBranchName: String?, defaultProjectBranchName: String?, projectId: String) =
        (projectBranchName ?: defaultProjectBranchName ?: "refs/heads/project/$projectId").removePrefix("refs/heads/")

    fun doneWhenHead(count: Int) = "$doneWhen · $count ${if (count == 1) "criterion" else "criteria"}"
    /** "Plan · 12 tasks in 7 levels": the levels only when there are more than one. */
    fun planHead(count: Int, levels: Int = 1): String {
        val head = "$plan · $count ${if (count == 1) "task" else "tasks"}"
        return if (levels > 1) "$head in $levels levels" else head
    }
    /** "The coordinator asked 56m ago"; a time the clock cannot say is the words alone. */
    fun askedLine(ago: String?) = ago?.let { "$coordinatorAsked $it" } ?: coordinatorAsked
    fun nobodyAskedLine(hasCoordinator: Boolean) = if (hasCoordinator) nobodyAsked else "$nobodyAsked · $noCoordinatorYet"
    fun explanation(count: Int) = "Orbit derives done from these $count criteria and nothing else. If they change later, it " +
        "asks you to confirm the new version — the project keeps running."
    /** What pressing Start does: who it opens, what starts at once, what it confirms — the seal left out when it opens a coordinator. */
    fun barCaption(opensCoordinator: Boolean, startsNow: List<String>, criteria: Int, seal: String): String {
        val parts = buildList {
            if (opensCoordinator) add("opens a coordinator")
            if (startsNow.isNotEmpty()) add("starts ${joinAnd(startsNow)} now")
            add(if (criteria == 1) "confirms this criterion" else "confirms these $criteria criteria")
            if (!opensCoordinator) add("seal $seal")
        }
        val line = parts.joinToString(" · ")
        return line.take(1).uppercase() + line.drop(1)
    }

    // The footnote under How it runs.
    const val automaticByDefault = "Automatic is on by default"
    const val coordinatorSuggestedOff = "the coordinator suggested off"
    const val restSuggested = "The rest is the coordinator’s suggestion."
    const val changeLater = "You can change any of these later on the project page."
    // The approved board's footnote (docs/mocks/all-projects-automatic ③), web's START_SETTINGS_SUGGESTED and START_CHANGE_THEM_LATER.
    const val settingsSuggested = "These settings are the coordinator’s suggestion."
    const val changeThemLater = "You can change any of them later on the project page."
    /** Whose settings these are: the coordinator's suggestion when one asked. Every project is Automatic, so it no longer names it. */
    fun howItRunsNote(asked: Boolean): String = if (asked) "$settingsSuggested $changeThemLater" else changeLater
    /** The same, for a caller that still passes what the coordinator suggested: it is not said. */
    fun howItRunsNote(asked: Boolean, @Suppress("UNUSED_PARAMETER") suggestedOff: Boolean): String = howItRunsNote(asked)
    /** How a start's record says what it was pressed with, in one read-only line: "Automatic · project/cards · Main branch: main ·
     * Merge check: Set · At most 2 tasks at a time". [branch] is the project branch, named when tasks land on it. */
    fun settingsLine(draft: Draft, branch: String): String = listOfNotNull(
        if (draft.automatic) RunSettings.automatic else "${RunSettings.automatic} off",
        when (draft.line) { null -> LandingMeasuredCopy.landsWhenATaskCommits; "MAIN" -> RunSettings.lineMain(draft.main); else -> branch },
        draft.upstream?.let { "${RunSettings.mainBranch}: $it" },
        "${RunSettings.mergeCheck}: ${if (draft.hasMergeCheck) RunSettings.mergeCheckSet else RunSettings.mergeCheckNone}",
        "${RunSettings.atMost} ${draft.maxConcurrentTasks} ${RunSettings.tasksAtATime(draft.maxConcurrentTasks)}",
    ).joinToString(" · ")

    // What still comes to the owner under the Automatic switch.
    const val comesToYou = "Comes to you"
    const val decideDone = "Whether each task is done"
    const val youConfirm = "you confirm it"
    const val problems = "Problems along the way"
    const val problemsDetail = "conflicts, failed checks"
    const val mergingIntoMain = "Merging the branch into main"
    const val eachMergeIntoMain = "Each merge into main"
    /** The two above, said of the project's main branch. */
    fun mergingInto(main: String) = "Merging the branch into $main"
    fun eachMergeInto(main: String) = "Each merge into $main"
    const val criteriaChanges = "Any change to the criteria"
    fun reviews(count: Int) = "$count ${if (count == 1) "review" else "reviews"}"
    fun tasksYouConfirm(count: Int) = "$count tasks you confirm"
    fun problemsUnresolved(within: String) = "Problems it can’t resolve within $within"
    /** An escalation window as the list says it: "30 min", "2 h". */
    fun within(seconds: Int) = if (seconds < 3600) "${max(1, (seconds / 60.0).roundToInt())} min" else "${(seconds / 3600.0).roundToInt()} h"
    data class ComesToYouItem(val text: String, val detail: String? = null)
    /** The Automatic switch's consequence, listed (`StartProject.comesToYou`); the merges name the project's main branch. An agent
     * that pushes its own work to main ([deliveryMode] AGENT_PUSH) asks nobody to merge it (§10.5 O-L2): no merge comes to the owner. */
    fun comesToYou(automatic: Boolean, line: String?, ownerConfirmed: List<NamedTask>, evidenceJudged: Int, escalationSeconds: Int,
        main: String = RunSettings.defaultMainBranch, deliveryMode: String? = null): List<ComesToYouItem> {
        val confirms = if (ownerConfirmed.size > 3) listOf(ComesToYouItem(tasksYouConfirm(ownerConfirmed.size)))
            else ownerConfirmed.map { ComesToYouItem("${it.label} · ${it.title}", youConfirm) }
        // A request with no line decides nothing about merging, so no merge comes to the owner on it.
        val merges = if (line == null) emptyList() else if (line == "MAIN") { if (deliveryMode == "AGENT_PUSH") emptyList() else listOf(ComesToYouItem(eachMergeInto(main))) }
            else if (automatic) emptyList() else listOf(ComesToYouItem(mergingInto(main)))
        val criteria = ComesToYouItem(criteriaChanges)
        if (automatic) return confirms + merges + criteria + ComesToYouItem(problemsUnresolved(within(escalationSeconds)))
        return listOf(ComesToYouItem(decideDone, if (evidenceJudged > 0) reviews(evidenceJudged) else null)) + confirms +
            ComesToYouItem(problems, problemsDetail) + merges + criteria
    }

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
    /** "A, B and C". */
    fun joinAnd(words: List<String>) = if (words.size <= 1) words.firstOrNull().orEmpty() else "${words.dropLast(1).joinToString(", ")} and ${words.last()}"
    /** A task's title without the label the plan calls it by: "P1a · wiki-worker …" → "wiki-worker …". */
    fun planTaskRest(title: String, label: String): String {
        val text = title.trim()
        if (label == text || !text.startsWith(label)) return text
        var rest = text.substring(label.length).codePoints().toArray().dropWhile(::white)
        if (rest.isNotEmpty() && among(rest.first(), ".):：·-–—|")) rest = rest.drop(1)
        val trimmed = rest.dropWhile(::white)
        return if (trimmed.isEmpty()) text else String(trimmed.toIntArray(), 0, trimmed.size)
    }
    fun inParallel(count: Int) = "$count in parallel"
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
    /** Under the review's title, as web's dialog and the iOS sheet carry it. */
    const val fromOrbit = ProjectDone.provenanceBadge
    /** At the foot of the one-column plan preview: a press anywhere on it opens the whole graph (web `START_OPEN_WHOLE_GRAPH`). */
    const val openWholeGraph = "Open the whole graph ⤢"
    /** The pannable graph's chip ends with this, after the graph's own tally. */
    const val zoomOutForWholePlan = "zoom out for the whole plan"
    /** The control that opens the full-screen graph, and what it says to a screen reader. */
    const val openGraph = "⤢"
    const val openGraphLabel = "Open the whole graph"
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
    enum class SettingRow { AUTOMATIC, NO_LINE, LINE, DELIVERY, MAIN_BRANCH, LANDING_CHECK, MERGE_CHECK, AT_MOST }
    /** The rows a draft draws: a request with no line has its one sentence in place of the line, its delivery, its main branch and
     * the landing check (ruling D1); Delivery is there only on a main line, and Main branch only for a project with a repository. */
    fun settingRows(draft: Draft): List<SettingRow> = buildList {
        add(SettingRow.AUTOMATIC)
        if (draft.line == null) add(SettingRow.NO_LINE) else {
            add(SettingRow.LINE)
            if (draft.line == "MAIN" && draft.deliveryMode != null) add(SettingRow.DELIVERY)
            if (draft.upstream != null) add(SettingRow.MAIN_BRANCH)
            add(SettingRow.LANDING_CHECK)
        }
        add(SettingRow.MERGE_CHECK)
        add(SettingRow.AT_MOST)
    }
    /** A row's name and its current value, as the row shows them — null for the two rows that are not a name and a value. */
    fun settingRow(row: SettingRow, draft: Draft): Pair<String, String>? = when (row) {
        SettingRow.AUTOMATIC, SettingRow.NO_LINE -> null
        SettingRow.LINE -> RunSettings.tasksLandOn to (if (draft.line == "MAIN") RunSettings.lineMain(draft.main) else RunSettings.lineProjectBranch)
        SettingRow.DELIVERY -> RunSettings.delivery to (if (draft.agentPushes) RunSettings.deliveryAgentPush else RunSettings.deliveryPlatform)
        SettingRow.MAIN_BRANCH -> RunSettings.mainBranch to draft.main
        // Nothing lands on a project branch on a main line, so nothing runs there: Not used, its editor saying why.
        SettingRow.LANDING_CHECK -> LandingCheckCopy.label to when {
            draft.line == "MAIN" -> RunSettings.landingCheckNotUsed
            draft.landingCheckCommand.isBlank() -> LandingCheckCopy.inherits
            else -> RunSettings.mergeCheckSet
        }
        SettingRow.MERGE_CHECK -> RunSettings.mergeCheck to (if (draft.hasMergeCheck) RunSettings.mergeCheckSet else RunSettings.mergeCheckNone)
        SettingRow.AT_MOST -> RunSettings.atMost to "${draft.maxConcurrentTasks} ${RunSettings.tasksAtATime(draft.maxConcurrentTasks)}"
    }
    /** The value's mark: › closed, ⌄ while its editor is open in place. */
    fun rowChevron(open: Boolean) = if (open) "⌄" else "›"
    /** The plan as the card reads it: `levels` null when the graph came back folded (a plan too big to list). */
    data class PlanView(val count: Int, val levels: List<List<LevelTask>>?, val ownerConfirmed: List<NamedTask> = emptyList(),
        val evidenceJudged: Int = 0, val startsNow: List<String> = emptyList())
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
            planned.count { it.completionCriterion == "EVIDENCE_JUDGMENT" }, levels?.firstOrNull().orEmpty().filter { it.now }.map { it.label })
    }

    /** The request's row: who asked and what it suggests — directly into the main branch the start opens with ([startMainBranch]),
     * which a page holding no integration read takes from the suggestion alone. A request that names no line says so in the start
     * card's own sentence ([LandingMeasuredCopy.landsWhenATaskCommits]), never "a project branch". */
    fun requestSummary(settings: JsonObject, main: String = RunSettings.mainBranchName(settings.text("upstreamRef"))) = listOf(rowAsked,
        settings.text("line")?.let { RunSettings.lineInSentence(it, main) } ?: LandingMeasuredCopy.landsWhenATaskCommits,
        "at most ${settings.number("maxConcurrentTasks") ?: 1} at a time").joinToString(" · ")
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
    data class Settings(val line: String?, val projectBranchName: String?, val automatic: Boolean, val maxConcurrentTasks: Int, val mergeCheckCommand: String?,
        val upstreamRef: String? = null, val landingCheckCommand: String? = null,
        val landingCheckTimeoutSeconds: Int? = null, val mergeCheckTimeoutSeconds: Int? = null)
    /** `StartProject.defaultSettings`: the decided line, else a branch when the plan has dependencies — and the main branch the
     * project already stands on, which a start that names none would keep (the card's own order puts the owner's choices first). */
    fun defaultSettings(view: JsonObject?, maxConcurrentTasks: Int?, graph: DependencyGraph?): Settings {
        val decided = view?.text("line")?.takeIf { it == "MAIN" || it == "PROJECT_BRANCH" }
        val line = decided ?: if (graph?.let(::planHasDependencies) == true) "PROJECT_BRANCH" else "MAIN"
        val branch = if (decided == "PROJECT_BRANCH") view?.text("ref")?.takeIf { it.isNotEmpty() }?.let { "refs/heads/$it" } else null
        return Settings(line, branch, true, maxConcurrentTasks ?: 1, view?.text("mergeCheckCommand"),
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
        val automatic = (settings["automatic"] as? JsonPrimitive)?.booleanOrNull ?: return null
        val count = settings.number("maxConcurrentTasks")?.takeIf { it >= 0 } ?: return null
        val check = when (val value = settings["mergeCheckCommand"]) { null, JsonNull -> null; is JsonPrimitive -> if (value.isString) value.content else return null; else -> return null }
        val digest = asked.text("criteriaDigest") ?: return null
        return Request(Settings(line, settings.text("projectBranchName"), automatic, count, check, settings.text("upstreamRef"),
            settings.text("landingCheckCommand"), settings.number("landingCheckTimeoutSeconds"), settings.number("mergeCheckTimeoutSeconds")), asked.text("why").orEmpty(), digest,
            asked.text("defaultProjectBranchName"))
    }
    /** The settings as the card edits them — opened with Automatic on whatever was suggested (`StartSettingsDraft`). `upstream` is
     * the main branch by name, `refs/heads/` left off: what the row shows and the picker takes — null for a project with no
     * repository, which has no main branch to choose, and for an integration read that did not answer. `deliveryMode` is how the work
     * reaches it (§10.5 O-L1, A-Q21) — null where the card offers no choice: a read that does not say, or a server that predates it. */
    data class Draft(val line: String?, val automatic: Boolean, val maxConcurrentTasks: Int, val mergeCheckCommand: String = "",
        val upstream: String? = null, val deliveryMode: String? = null, val landingCheckCommand: String = "",
        val landingCheckTimeoutSeconds: Int? = null, val mergeCheckTimeoutSeconds: Int? = null) {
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
            fun of(settings: Settings, view: JsonObject? = null) = Draft(settings.line, true, settings.maxConcurrentTasks, settings.mergeCheckCommand.orEmpty(),
                // A request with no line offers no main branch: nothing about the line is written at the start.
                if (settings.line != null && ProjectMainBranch.repository(view) != null) startMainBranch(settings.upstreamRef, view) else null,
                view?.text("deliveryMode")?.takeIf { settings.line != null }?.let { RunSettings.delivery(settings.line, it) }, settings.landingCheckCommand.orEmpty(),
                settings.landingCheckTimeoutSeconds, settings.mergeCheckTimeoutSeconds)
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
        put("automatic", draft.automatic); put("maxConcurrentTasks", draft.maxConcurrentTasks)
        put("mergeCheckCommand", if (check.isEmpty()) JsonNull else JsonPrimitive(check))
        if (draft.line == "PROJECT_BRANCH") {
            put("landingCheckCommand", draft.landingCheckCommand.takeIf { it.isNotBlank() }?.let(::JsonPrimitive) ?: JsonNull)
            put("landingCheckTimeoutSeconds", draft.landingCheckTimeoutSeconds?.let(::JsonPrimitive) ?: JsonNull)
        }
        put("mergeCheckTimeoutSeconds", draft.mergeCheckTimeoutSeconds?.let(::JsonPrimitive) ?: JsonNull)
        // With a main line only: the door refuses AGENT_PUSH anywhere else, and a card that offered no choice records none.
        if (draft.line == "MAIN") draft.deliveryMode?.let { put("deliveryMode", it) }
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
    fun staleExplanation(standing: Standing) = when (standing) { Standing.LIVE -> null; Standing.GONE -> requestGone; Standing.UNREAD -> unreadSeal }
    /** A card whose request no longer stands stays on screen, dimmed, and is not pointed at. */
    fun isOpen(standing: Standing) = standing != Standing.GONE
}

object RunSettings {
    const val tasksLandOn = "Tasks land on"
    const val lineProjectBranch = "A project branch"
    const val lineProjectBranchHint = "Recommended when tasks depend on each other: they land here first and are checked together."
    const val lineMain = "Directly into main"
    const val lineMainHint = "For a single task or an urgent fix. Every merge into main asks you."
    /** The two above, said of the project's main branch. */
    fun lineMain(main: String) = "Directly into $main"
    fun lineMainHint(main: String) = "For a single task or an urgent fix. Every merge into $main asks you."
    /** Directly into main's hint once the agent pushes there: no merge into main asks anybody (§10.5 O-L2). */
    fun lineMainHintAgentPush(main: String) = "For a single task or an urgent fix. The agent pushes each task’s work to $main itself."

    // How a finished task's work reaches the main branch (§10.5 O-L1, A-Q21): Orbit lands it — the default, and what every project did
    // before the choice existed — or the agent pushes it there itself, which only a project that lands directly into its main branch
    // can choose (409 `DELIVERY_MODE_NEEDS_MAIN_LINE` otherwise). Each hint is the owner's half of what the task prompt tells the agent
    // (O-L3). Web's lib/projectStart.ts, word for word.
    const val delivery = "Delivery"
    const val deliveryPlatform = "Orbit lands it"
    const val deliveryAgentPush = "The agent pushes it"
    fun deliveryPlatformHint(main: String) = "The agent doesn’t push to $main: Orbit lands its branch once the work is accepted."
    fun deliveryAgentPushHint(main: String) = "No merge card. The agent pushes to $main itself, and Orbit records each commit once it sees it there."
    /** Why the agent may not push here: the project lands on a project branch, or no line is decided. */
    fun deliveryNeedsMainLine(main: String) = "The agent can push only on a project that lands directly into $main. On a project branch, " +
        "Orbit lands the work."
    /** The delivery a line stands for: the agent pushes only on a main line, so on any other — a project branch, or none decided — it
     * is Orbit's, whatever was chosen while the line was main. */
    fun delivery(line: String?, mode: String?) = if (line == "MAIN" && mode == "AGENT_PUSH") "AGENT_PUSH" else "PLATFORM"
    /** How it runs asks before the agent takes over while a merge into main is still live: one the check is on, one asking the owner,
     * or one confirmed and merging. Those stay; only the tasks finished from then on are the agent's. */
    fun agentPushConfirmTitle(main: String) = "Let the agent push to $main?"
    fun agentPushConfirmBody(main: String) = "Tasks finished from now on are pushed by their agent: no merge card, and Orbit merges nothing " +
        "into $main. Merges already waiting for you stay until you answer them."
    const val agentPushConfirm = "Let the agent push"
    private val liveMergeStates = setOf("CHECKING", "READY", "CONFIRMED", "RECHECKING")
    /** Whether [promotion] (`GET /projects/:id/promotions/current`) is a merge still live — the case that asks first. */
    fun mergeLive(promotion: JsonObject?) = promotion?.text("state") in liveMergeStates

    // The main branch: the branch a project's tasks start from and its finished work ends up on (`project_codebase.upstream_ref`),
    // main until the owner chooses another. Every sentence here that says where work goes names the project's own, so a project on
    // master reads "Directly into master" and one on main reads exactly as it always did: each is a function of the branch beside
    // the constant that says it of main, the constants being the words the parity tests read (web's lib/projectStart.ts).
    const val defaultMainBranch = "main"
    const val mainBranch = "Main branch"
    const val mainBranchHint = "Tasks start from it, and the project’s work ends up on it."
    /** Under the start card's row while it shows the branch remembered for this repository. */
    fun lastChoiceFor(repository: String) = "Your last choice for $repository"
    /** How it runs: what choosing one there also decides. */
    fun mainBranchRemembers(repository: String) = "New projects in $repository start with your last choice."
    /** The remembered branch's tag in the picker. */
    const val lastChosen = "last chosen"
    /** The picker's head: whose branches it lists, or that there is no list to pick from. */
    fun branchesIn(workspace: String) = "Branches in $workspace"
    const val typeABranch = "Type a branch name"
    /** A typed name the runner never reported, offered as itself. */
    fun useBranch(name: String) = "Use “$name”"
    /** A main branch as the doors take it, and as a sentence names it. */
    fun mainBranchRef(name: String) = "refs/heads/$name"
    fun mainBranchName(ref: String?) = ref?.takeIf { it.isNotEmpty() }?.removePrefix("refs/heads/") ?: defaultMainBranch
    /** Near enough to git's rule for a branch name to refuse a typo before the door does: no whitespace, no `~ ^ : ? * [` or
     * backslash, no `..`, no leading `-` or `/`, no trailing `/` or `.lock` (web's `MainBranchSelect`). */
    private val branchName = Regex("""^(?![-/])(?!.*\.\.)(?!.*/$)(?!.*\.lock$)[^\s~^:?*\[\\]+$""")
    fun isBranchName(name: String) = branchName.matches(name)

    const val automatic = "Automatic"
    const val automaticHintProjectBranch = "The coordinator runs it for you: it decides when each task is done, handles conflicts and " +
        "failed checks, and merges the branch into main once the merge check passes — with a " +
        "receipt you can revert. The criteria and anything irreversible stay yours."
    const val automaticHintMain = "The coordinator runs it for you: it decides when each task is done and handles conflicts " +
        "and failed checks. Merging into main always asks you — to skip that card, choose “The agent pushes it” under Delivery. " +
        "The criteria and anything irreversible stay yours."
    /** The start card's one sentence under the switch, for the line and merge check chosen (`automaticSays`). */
    const val automaticOnChecked = "The coordinator decides when each task is done and merges into main once the merge check " +
        "passes — with a receipt you can revert."
    const val automaticOnUnchecked = "The coordinator decides when each task is done and merges into main by itself — with a " +
        "receipt you can revert."
    const val automaticOnMain = "The coordinator decides when each task is done. Each merge into main still asks you."
    const val automaticOff = "You decide when each task is done and when the branch goes into main."
    const val automaticOffMain = "You decide when each task is done, and each merge into main asks you."
    /** …said of the project's main branch: the five constants above, for a project on main. */
    fun automaticSays(automatic: Boolean, line: String?, hasMergeCheck: Boolean, main: String = defaultMainBranch) = when {
        // A request with no line (§12.15 P-M2) decides nothing about where work lands: no sentence names a branch (web's runAutomaticSays).
        line == null -> if (automatic) "The coordinator decides when each task is done." else "You decide when each task is done."
        !automatic -> if (line == "MAIN") "You decide when each task is done, and each merge into $main asks you."
            else "You decide when each task is done and when the branch goes into $main."
        line == "MAIN" -> "The coordinator decides when each task is done. Each merge into $main still asks you."
        else -> if (hasMergeCheck) "The coordinator decides when each task is done and merges into $main once the merge check " +
            "passes — with a receipt you can revert."
            else "The coordinator decides when each task is done and merges into $main by itself — with a " +
            "receipt you can revert."
    }
    /** The start card's sentence under the switch for a project whose agent pushes its own work (§10.5 O-L2): no merge into main asks
     * anybody, because Orbit merges nothing there. */
    fun automaticSaysAgentPush(automatic: Boolean, main: String = defaultMainBranch) =
        "${if (automatic) "The coordinator decides" else "You decide"} when each task is done. The agent pushes each task’s work to $main itself."
    /** How it runs' Automatic sentence for the same project: the merging half is the agent's. */
    fun automaticHintAgentPush(main: String = defaultMainBranch) = "The coordinator runs it for you: it decides when each task is done and " +
        "handles failed tasks and work not seen on $main. The agent pushes each task’s work to $main itself. The criteria and anything " +
        "irreversible stay yours."
    /** The start card's merge check row, folded to its value, and what an empty one means. */
    const val mergeCheckSet = "Set"
    const val mergeCheckNone = "None"
    /** The landing check row's value on a main line, which has no landing step; its editor says why (web `RUN_LANDING_CHECK_NOT_USED`). */
    const val landingCheckNotUsed = "Not used"
    const val mergeCheckNoneSays = "Work lands once it rebases cleanly."
    const val atMost = "At most"
    const val mergeCheck = "Merge check"
    const val mergeCheckHint = "Runs before merging into main."
    fun mergeCheckHint(main: String) = "Runs before merging into $main."
    /** …while the agent pushes its own work: the check is the agent's, on its work rebased onto main, and Orbit runs none. */
    fun mergeCheckHintAgentPush(main: String) = "Run by the agent before it pushes, on its work rebased onto $main. Orbit doesn’t run it."
    /** The check's budget, under its command: seconds it may run before the landing is stopped; empty is the one-hour default (web `RUN_MERGE_CHECK_TIMEOUT`). */
    const val mergeCheckTimeout = "Times out after (seconds)"
    const val mergeCheckTimeoutPlaceholder = "3600"
    const val mergeCheckTimeoutHint = "How long the check may run on the combined tree before the landing is stopped. One hour unless set — leave the box empty for that."
    const val mergeCheckPlaceholder = "No check — work lands once it rebases cleanly"
    const val noMergeCheckWarning = "No merge check: the branch merges into main with nothing run on the combined tree."
    fun noMergeCheckWarning(main: String) = "No merge check: the branch merges into $main with nothing run on the combined tree."
    const val appliesFromNextTask = "applies from the next task"
    const val escalateAfter = "Escalate after"
    const val escalateHint = "Items the coordinator hasn’t handled by then come to you."
    const val save = "Save"
    const val notSaved = "These settings were not saved"
    const val pause = "Pause project"
    const val pauseHint = "Stops new tasks, wake-ups and merges into main. Running tasks finish."
    fun pauseHint(main: String) = "Stops new tasks, wake-ups and merges into $main. Running tasks finish."
    const val resume = "Resume project"
    const val notPaused = "The project was not paused"
    const val notResumed = "The project was not resumed"
    const val notLoaded = "How it runs could not be loaded"
    const val lineDecidedAtStart = "decided when you start"
    const val lineSuggested = "the coordinator suggests"
    /** What Automatic means for the line — the two constants above, said of the project's main branch. A main line points at the
     * Delivery row that skips the card; a read with no delivery mode draws no such row ([hasDelivery] false), and says why it asks. */
    fun automaticHint(line: String?, main: String = defaultMainBranch, hasDelivery: Boolean = true) = if (line == "MAIN") {
        if (hasDelivery) "The coordinator runs it for you: it decides when each task is done and handles conflicts and failed checks. " +
            "Merging into $main always asks you — to skip that card, choose “The agent pushes it” under Delivery. The criteria and " +
            "anything irreversible stay yours."
        else "The coordinator runs it for you: it decides when each task is done and handles conflicts and failed checks. Merging into " +
            "$main always asks you — a project that lands directly on $main never merges by itself. The criteria and anything irreversible stay yours."
    }
        else "The coordinator runs it for you: it decides when each task is done, handles conflicts and failed checks, and merges the " +
        "branch into $main once the merge check passes — with a receipt you can revert. The criteria and anything irreversible stay yours."
    fun tasksAtATime(count: Int?) = "${if (count == 1) "task" else "tasks"} at a time"
    fun mergeCheckMissing(line: String?, automatic: Boolean, mergeCheckCommand: String?) =
        automatic && line == "PROJECT_BRANCH" && mergeCheckCommand.orEmpty().isBlank()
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
    fun lineInSentence(line: String?, main: String = defaultMainBranch) = if (line == "MAIN") "directly into $main" else "a project branch"
    /** …directly into the main branch the start card would open with, [main]. */
    fun undecidedLine(suggested: String?, main: String = defaultMainBranch): String {
        val decided = "$tasksLandOn: $lineDecidedAtStart"
        if (suggested != "MAIN" && suggested != "PROJECT_BRANCH") return decided
        return "$decided — $lineSuggested ${lineInSentence(suggested, main)}"
    }
    fun lineLocked(since: String?) = "This project started integrating${since?.let { " $it" } ?: ""}, so the line it lands on can " +
        "no longer change. Merge it into main, or give up the branch, to start another."
    /** The same, said under Main branch on a project that has one to show: the line and its main branch lock together, and the
     * branch it merges into is the project's own. */
    fun mainBranchLocked(since: String?, main: String) = "This project started integrating${since?.let { " $it" } ?: ""}, so the line it " +
        "lands on and its main branch can no longer change. Merge it into $main, or give up the branch, to start another."
    fun pauseFootnote(pausedAt: String?, now: Instant, main: String = defaultMainBranch): String {
        val since = pausedAt?.let { SharePanelCopy.ago(it, now) } ?: return pauseHint(main)
        return "Paused $since. ${pauseHint(main)}"
    }
    val escalationChoices = listOf(1800 to "30 minutes", 3600 to "1 hour", 7200 to "2 hours", 14400 to "4 hours", 28800 to "8 hours", 86400 to "24 hours")
    fun escalationLabel(seconds: Int): String {
        escalationChoices.firstOrNull { it.first == seconds }?.let { return it.second }
        if (seconds % 3600 == 0) { val hours = seconds / 3600; return "$hours hour${if (hours == 1) "" else "s"}" }
        val minutes = (seconds / 60.0).roundToInt()
        return "$minutes minute${if (minutes == 1) "" else "s"}"
    }
    fun escalationOptions(current: Int) = if (escalationChoices.any { it.first == current }) escalationChoices else escalationChoices + (current to escalationLabel(current))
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
    fun mergeCheckWrite(view: JsonObject, to: String): JsonObject? {
        val next = to.trim().ifEmpty { null }
        if (next == view.text("mergeCheckCommand")) return null
        return buildJsonObject { put("mergeCheckCommand", next?.let(::JsonPrimitive) ?: JsonNull) }
    }
    fun escalationWrite(view: JsonObject, to: Int): JsonObject? =
        if (to == view.number("escalationSeconds")) null else buildJsonObject { put("exceptionEscalationSeconds", to) }
    /** Automatic and concurrency go out under the revision the page read; the server refuses a stale one. */
    fun authorization(doc: JsonObject, automatic: Boolean? = null, maxConcurrentTasks: Int? = null): JsonObject? {
        val revision = doc.text("configRevision") ?: return null
        return buildJsonObject {
            automatic?.let { put("automatic", it) }
            maxConcurrentTasks?.let { put("maxConcurrentTasks", it) }
            put("expectedConfigRevision", revision)
        }
    }
}

/** Copy as Markdown for a project (`ShareMarkdown.project`). */
object ProjectMarkdown {
    val landingWords = mapOf("LANDED" to "on main", "ON_INTEGRATION_LINE" to "on the project branch · not on main yet", "UNKNOWN" to "no merge receipt either way")
    /** The same, said of the project's main branch by name — [landingWords] for a project on main. */
    fun landingWords(main: String) = landingWords + mapOf("LANDED" to "on $main", "ON_INTEGRATION_LINE" to "on the project branch · not on $main yet")
    fun statusWord(status: String) = when (status) { "OPEN" -> "Open"; "DONE" -> "Completed"; "CANCELLED" -> "Cancelled"; else -> status }
    fun taskStatusLabel(status: String, running: Boolean) = if (running) "Running" else when (status) {
        "DONE" -> "Done"; "IN_PROGRESS" -> "In progress"; "OPEN" -> "Open"; "FAILED" -> "Failed"; "CANCELLED" -> "Cancelled"; else -> status
    }
    fun project(doc: JsonObject, link: String, buckets: JsonObject?, tasks: List<JsonObject>?): String {
        val count = ProjectDoc.taskCount(doc)
        val status = mutableListOf(statusWord(ProjectDoc.status(doc)), "$count task${if (count == 1) "" else "s"}")
        buckets?.let { b ->
            val lanes = listOf("done" to "done", "running" to "running", "ready" to "ready", "blocked" to "waiting",
                "awaitingVerification" to "awaiting verification", "failed" to "failed", "cancelled" to "cancelled")
            val progress = lanes.mapNotNull { (key, word) -> (b.number(key) ?: 0).takeIf { it > 0 }?.let { "$it $word" } }.joinToString(", ")
            if (progress.isNotEmpty()) status += progress
        }
        val out = mutableListOf("# ${doc.text("title").orEmpty()}", "", "**Status:** ${status.joinToString(" · ")}", "**Link:** $link")
        val goal = doc.text("goal")?.trim().orEmpty()
        out += listOf("", "## Goal", "", goal.ifEmpty { "No goal set" })
        out += listOf("", "## Acceptance criteria", "")
        val criteria = doc.objects("acceptanceCriteriaItems")
        if (criteria.isEmpty()) out += ProjectPage.noCriteria
        val words = landingWords(RunSettings.mainBranchName(doc.obj("integration")?.text("upstreamRef")))
        criteria.forEach { criterion ->
            var answer = ""
            when (ProjectDoc.satisfied(criterion)) {
                true -> { answer = " — Met by its work"; criterion.text("landing")?.takeIf { it.isNotEmpty() }?.let { answer += " · ${words[it] ?: it}" } }
                false -> answer = " — Not met by its work"
                null -> {}
            }
            out += "${criterion.number("ordinal") ?: 0}. ${criterion.text("text")?.trim().orEmpty()}$answer"
        }
        tasks?.let {
            out += listOf("", "## Tasks", "")
            if (it.isEmpty()) out += "No top-level tasks yet"
            it.forEach { task -> out += "- ${task.text("title").orEmpty()} — ${taskStatusLabel(task.text("status").orEmpty(), task.text("workState") == "RUNNING")}" }
        }
        return out.joinToString("\n") + "\n"
    }
}

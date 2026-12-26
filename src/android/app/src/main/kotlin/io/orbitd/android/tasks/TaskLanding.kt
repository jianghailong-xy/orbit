package io.orbitd.android.tasks

import io.orbitd.android.core.cards.LandingCheckWords
import io.orbitd.android.core.cards.SpanWords
import io.orbitd.android.core.cards.obj
import io.orbitd.android.core.cards.text
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.formatDate
import io.orbitd.android.core.i18n.formatTime
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.projects.ProjectPage
import io.orbitd.android.projects.ProjectTime
import io.orbitd.android.taskprojects.SharePanelCopy
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import kotlin.math.max
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.longOrNull

// A task's newest LAND_TASK, as the server's read model describes it (contract §2.7a) — on the
// task's page in the web's `LandTaskStatus` and iOS `TaskLandingLogic` words. DONE is the task's
// status; this is its landing. The two are drawn apart because a DONE task whose work is still
// waiting, running or stopped is not on its branch yet. Read-only by design: no retry, merge or
// release door lives here; the one press is the way into its landing session (A-1).

/** The section's words, the web's `LandTaskStatus` catalog keys: [TaskLandingWords] in the reader's language, [TaskLandingCopy]
 * in English. */
open class TaskLandingWords(val l10n: OrbitL10n) {
    val landingSection get() = l10n.t(Sessions.projectJobLanding)

    /** What each state of a landing attempt is called, wherever one is shown (web `landingTask…`, once `LANDING_LABELS`). */
    val labels get() = LABEL_KEYS.mapValues { (_, key) -> l10n.t(key) }

    /** `generation 3` beside the section's title. */
    fun generation(number: String) = l10n.t(Projects.landingTaskGeneration, mapOf("number" to number))
    fun stoppedWhile(step: String) = l10n.t(Projects.landingTaskStoppedWhile, mapOf("step" to step))
    fun on(main: String) = l10n.t(Projects.landingTaskOn, mapOf("main" to main))
    val waitingNotQueued get() = l10n.t(Projects.landingTaskNotQueued)

    /** The two receipt sentences: a receipt says where the work IS, and no attempt after it takes that back. */
    fun receiptOn(main: String): String = l10n.t(Projects.landingTaskReceipt, mapOf("branch" to main))
    val receiptOnBranch get() = l10n.t(Projects.landingTaskReceiptProject)

    /** The fact rows under the badge, in the web's order. */
    val targetLabel get() = l10n.t(Projects.landingTaskTarget)
    val queueWaitLabel get() = l10n.t(Projects.landingTaskQueueWait)
    val queuedLabel get() = l10n.t(Projects.landingTaskQueuedAt)
    val startedLabel get() = l10n.t(Projects.landingTaskStartedAt)
    val heartbeatLabel get() = l10n.t(Projects.landingTaskHeartbeat)
    val finishedLabel get() = l10n.t(Projects.landingTaskFinishedAt)

    private companion object {
        val LABEL_KEYS = mapOf(
            "QUEUED" to Projects.landingTaskQueued,
            "RUNNING" to Projects.landingTaskRunning,
            "LANDED" to Projects.landingTaskLanded,
            "ALREADY_LANDED" to Projects.landingTaskAlreadyLanded,
            "NOTHING_TO_LAND" to Projects.landingTaskNothingToLand,
            "READY" to Projects.landingTaskReady,
            "CONFLICT" to Projects.landingTaskConflict,
            "CHECK_FAILED" to Projects.landingTaskCheckFailed,
            "ERROR" to Projects.landingTaskError,
            "CANCELLED" to Projects.landingTaskCancelled,
            "SUPERSEDED" to Projects.landingTaskSuperseded,
        )
    }
}

object TaskLandingCopy : TaskLandingWords(OrbitL10n(UiLanguage.EN)) {
    /** The badge's ink per state: amber, blue, green, muted or red. */
    val tones = mapOf(
        "QUEUED" to "amber",
        "RUNNING" to "blue",
        "LANDED" to "green",
        "ALREADY_LANDED" to "green",
        "NOTHING_TO_LAND" to "muted",
        "READY" to "amber",
        "CONFLICT" to "red",
        "CHECK_FAILED" to "red",
        "ERROR" to "red",
        "CANCELLED" to "muted",
        "SUPERSEDED" to "muted",
    )
}

/** One task's newest LAND_TASK generation, as the read model's own row says it (§2.7a). */
internal data class LandTaskView(
    val state: String,
    val jobId: String,
    val generation: String? = null,
    val phase: String? = null,
    val heartbeatAt: String? = null,
    val targetRef: String? = null,
    val waitMs: Long? = null,
    val queuedAt: String? = null,
    val startedAt: String? = null,
    val finishedAt: String? = null,
    /** `blockingReason.summary`: why the attempt waits or where it stopped, in the server's words. */
    val blockingReason: String? = null,
    val blockingCode: String? = null,
    /** The pull request this landing waits on or ended in (design §8); null without one and from a server that predates it. */
    val pullRequest: JsonObject? = null,
) {
    companion object {
        fun of(integration: JsonObject): LandTaskView? {
            val job = integration.obj("landTask") ?: return null
            val state = job.text("state") ?: return null
            return LandTaskView(
                state = state,
                jobId = job.text("jobId").orEmpty(),
                generation = job.text("generation"),
                phase = job.text("phase"),
                heartbeatAt = job.text("heartbeatAt"),
                targetRef = job.text("targetRef"),
                waitMs = (job["waitMs"] as? JsonPrimitive)?.longOrNull,
                queuedAt = job.text("queuedAt"),
                startedAt = job.text("startedAt"),
                finishedAt = job.text("finishedAt"),
                blockingReason = job.obj("blockingReason")?.text("summary"),
                blockingCode = job.obj("blockingReason")?.text("code"),
                pullRequest = job.obj("pullRequest"),
            )
        }
    }
}

/** A task's own integration read (§2.7a): where its work stands between DONE and main. */
internal data class TaskIntegrationView(val state: String, val landTask: LandTaskView?) {
    companion object {
        /** Null on a server that predates the unified read — and then the page draws no Landing section. */
        fun of(task: JsonObject?): TaskIntegrationView? = task?.obj("integration")?.let { view ->
            TaskIntegrationView(view.text("state") ?: "NOT_APPLICABLE", LandTaskView.of(view))
        }
    }
}

/** One task's Landing section, as its page draws it. */
internal data class TaskLandingStatus(
    val badge: Badge?,
    val generation: String?,
    /** `checking`, or `stopped while checking` for an attempt that stopped at a step. */
    val step: String?,
    val noReport: String?,
    val reason: String?,
    val receipt: String?,
    val facts: List<Fact>,
    val pullRequest: JsonObject? = null,
    val targetRef: String? = null,
) {
    data class Badge(val label: String, val tone: String)
    data class Fact(val label: String, val value: String)
}

internal object TaskLandingLogic {
    /** The stops a page reads a step word for. */
    private val stopped = setOf("CONFLICT", "CHECK_FAILED", "ERROR")

    /** The badge a task's page puts beside its status: the newest attempt when there is one, otherwise
     * where the receipts say the work is. Null when the task has no landing to speak of. */
    fun badge(integration: TaskIntegrationView, main: String = "main", l10n: OrbitL10n = TaskLandingCopy.l10n): TaskLandingStatus.Badge? {
        val words = TaskLandingWords(l10n)
        val job = integration.landTask
        if (job != null) return TaskLandingStatus.Badge(
            words.labels[job.state] ?: job.state,
            TaskLandingCopy.tones[job.state] ?: "muted")
        return when (integration.state) {
            // Done code work on a line whose landing has not been queued yet (§2.3 J-T1d).
            "QUEUED" -> TaskLandingStatus.Badge(words.labels.getValue("QUEUED"), TaskLandingCopy.tones.getValue("QUEUED"))
            "ON_INTEGRATION_LINE" -> TaskLandingStatus.Badge(words.labels.getValue("LANDED"), TaskLandingCopy.tones.getValue("LANDED"))
            "ON_UPSTREAM" -> TaskLandingStatus.Badge(words.on(main), "green")
            else -> null
        }
    }

    /** The section, or null for a task with no landing to speak of. */
    fun status(integration: TaskIntegrationView?, now: Instant = Instant.now(),
        zone: ZoneId = ZoneId.systemDefault(), main: String = "main", l10n: OrbitL10n = TaskLandingCopy.l10n): TaskLandingStatus? {
        if (integration == null) return null
        val words = TaskLandingWords(l10n)
        val badge = badge(integration, main, l10n) ?: return null
        val job = integration.landTask
        val step = job?.phase?.takeIf { job.state == "RUNNING" || job.state in stopped }?.let { ProjectPage.phaseWords(main, l10n)[it] }
        val receipt = integration.state == "ON_INTEGRATION_LINE" || integration.state == "ON_UPSTREAM"
        // A claimed job whose runner has gone quiet: no report at all, or none since the claim lease
        // the project page uses. A silent runner is neither a stop nor a timeout — the job's own
        // verdict is the only thing that ever says "timed out", and it arrives as the reason below.
        val heartbeat = job?.heartbeatAt?.let(ProjectTime::parse)
        val reported = heartbeat != null
        val minutes = heartbeat?.let { max(0L, (now.toEpochMilli() - it.toEpochMilli()) / 60_000).toInt() } ?: 0
        val silent = job?.state == "RUNNING" && (heartbeat == null || now.toEpochMilli() - heartbeat.toEpochMilli() > CLAIM_STALE_MS)
        val noReport = when {
            !silent -> null
            reported -> ProjectPage.landingNoReportFor(minutes, l10n)
            else -> l10n.t(Projects.landingTaskNoReportYet)
        }
        val receiptLine = if (receipt && job != null && job.state != "LANDED" && job.state != "ALREADY_LANDED") {
            if (integration.state == "ON_UPSTREAM") words.receiptOn(main) else words.receiptOnBranch
        } else null
        // A task on a line whose landing has not been queued yet says so, as the web does.
        val check = LandingCheckWords(l10n)
        val reason = if (job?.blockingCode == "WAITING_BASELINE") listOf(
            check.waiting, job.blockingReason.orEmpty(), check.resumes).joinToString("\n") else job?.blockingReason
            ?: if (job == null && integration.state == "QUEUED") words.waitingNotQueued else null
        return TaskLandingStatus(
            badge = badge,
            generation = job?.generation,
            step = step?.let { word -> if (job?.state == "RUNNING") word else words.stoppedWhile(word) },
            noReport = noReport,
            reason = reason,
            receipt = receiptLine,
            facts = facts(job, zone, l10n),
            pullRequest = job?.pullRequest,
            targetRef = job?.targetRef,
        )
    }

    /** The six rows under the badge, from the job row's own columns. */
    fun facts(job: LandTaskView?, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = TaskLandingCopy.l10n): List<TaskLandingStatus.Fact> {
        if (job == null) return emptyList()
        val words = TaskLandingWords(l10n)
        fun time(iso: String?) = ProjectTime.parse(iso)?.let {
            if (l10n.language == UiLanguage.EN) instant.withLocale(Locale.forLanguageTag(l10n.language.tag)).withZone(zone).format(it)
            else "${l10n.formatDate(Date.from(it), TimeZone.getTimeZone(zone))} ${l10n.formatTime(Date.from(it), TimeZone.getTimeZone(zone))}"
        } ?: "—"
        val wait = SpanWords.span(job.waitMs?.let { if (it < 1_000) "0s" else SharePanelCopy.span(it / 1_000.0) } ?: "0s", l10n)
        return listOf(
            TaskLandingStatus.Fact(words.targetLabel, branch(job.targetRef)),
            TaskLandingStatus.Fact(words.queueWaitLabel, wait),
            TaskLandingStatus.Fact(words.queuedLabel, time(job.queuedAt)),
            TaskLandingStatus.Fact(words.startedLabel, time(job.startedAt)),
            TaskLandingStatus.Fact(words.heartbeatLabel, time(job.heartbeatAt)),
            TaskLandingStatus.Fact(words.finishedLabel, time(job.finishedAt)),
        )
    }

    /** `refs/heads/project/x` as a branch is spoken of. */
    fun branch(ref: String?): String = ref.orEmpty().replace("refs/heads/", "")

    /** §2.7a's cadence for the task page: a landing that RUNS is read every 4 s, a queued one every
     * 15 s, and a settled one not at all. Milliseconds for the page's poll loop. */
    fun refetchInterval(integration: TaskIntegrationView?): Long? = when (integration?.landTask?.state ?: integration?.state) {
        "RUNNING" -> 4_000
        "QUEUED" -> 15_000
        else -> null
    }


    /** The claim lease the project page reads a heartbeat against when the server sends no verdict. */
    private const val CLAIM_STALE_MS = 10 * 60_000L

    private val instant = DateTimeFormatter.ofPattern("MMM d, h:mm:ss a")
}

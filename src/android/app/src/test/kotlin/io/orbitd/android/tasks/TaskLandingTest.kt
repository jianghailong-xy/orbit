package io.orbitd.android.tasks

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.projects.ProjectPage
import java.time.Instant
import java.time.ZoneOffset
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** The task page's Landing section (contract §2.7a): what a task's newest LAND_TASK says in the
 * web's `LandTaskStatus` and iOS `TaskLandingLogic` words, what a task with no attempt says from its
 * read, and the two cadences the page follows it at. */
class TaskLandingTest {
    private val now = Instant.parse("2026-10-18T11:05:00Z")
    private val zone = ZoneOffset.UTC

    private fun at(minutesAgo: Long): String = now.minusSeconds(minutesAgo * 60).toString()

    private fun JsonObjectBuilder.string(key: String, value: String?) {
        put(key, value?.let(::JsonPrimitive) ?: JsonNull)
    }

    private fun job(state: String = "RUNNING", phase: String? = "CHECK", heartbeatAt: String? = at(0),
        generation: String? = "3", queuedAt: String? = at(7), startedAt: String? = at(6), finishedAt: String? = null,
        waitMs: Long? = 60_000, targetRef: String? = "refs/heads/project/P1", blockingReason: JsonObject? = null,
        landingSessionId: String? = "L1"): JsonObject = buildJsonObject {
        put("jobId", "j1")
        put("state", state)
        string("phase", phase)
        string("generation", generation)
        string("queuedAt", queuedAt)
        string("startedAt", startedAt)
        string("heartbeatAt", heartbeatAt)
        string("finishedAt", finishedAt)
        string("targetRef", targetRef)
        put("waitMs", waitMs?.let { JsonPrimitive(it) } ?: JsonNull)
        put("blockingReason", blockingReason ?: JsonNull)
        string("landingSessionId", landingSessionId)
    }

    private fun integration(state: String = "RUNNING", landTask: JsonObject? = job()): JsonObject = buildJsonObject {
        put("state", state)
        put("landTask", landTask ?: JsonNull)
    }

    private fun task(integration: JsonObject?): JsonObject = buildJsonObject {
        put("id", "t1")
        if (integration != null) put("integration", integration)
    }

    private fun status(integration: JsonObject?, now: Instant = this.now) =
        TaskLandingLogic.status(TaskIntegrationView.of(task(integration)), now, zone)

    // MARK: decoding

    @Test fun theReadModelDecodesEveryLandingField() {
        val view = TaskIntegrationView.of(task(integration("RUNNING", job(
            state = "CHECK_FAILED", phase = "CHECK", generation = "3",
            queuedAt = at(7), startedAt = at(6), heartbeatAt = at(0), finishedAt = at(1), waitMs = 60_000,
            targetRef = "refs/heads/project/P1", landingSessionId = "L1",
            blockingReason = buildJsonObject { put("code", "CHECK_FAILED"); put("summary", "Task acceptance exited 1 (expected 0).") }))))
        assertNotNull(view)
        assertEquals("RUNNING", view!!.state)
        val job = view.landTask!!
        assertEquals("j1", job.jobId)
        assertEquals("CHECK_FAILED", job.state)
        assertEquals("CHECK", job.phase)
        assertEquals("3", job.generation)
        assertEquals(at(7), job.queuedAt)
        assertEquals(at(6), job.startedAt)
        assertEquals(at(0), job.heartbeatAt)
        assertEquals(at(1), job.finishedAt)
        assertEquals(60_000L, job.waitMs)
        assertEquals("refs/heads/project/P1", job.targetRef)
        assertEquals("Task acceptance exited 1 (expected 0).", job.blockingReason)
    }

    @Test fun baselineWaitHasOnlyItsApprovedHeadingAndKeepsTheSummary() {
        val summary = "Waiting to land: the project branch with the latest main fails its checks on its own; 3 landings wait until that is fixed"
        val held = job(state = "QUEUED", blockingReason = buildJsonObject { put("code", "WAITING_BASELINE"); put("summary", summary) })
        assertEquals("Waiting for baseline fix\n$summary\nLandings resume automatically when this open item is resolved.", status(integration("QUEUED", held))!!.reason)
        val serial = job(state = "QUEUED", blockingReason = buildJsonObject { put("code", "WAITING_SERIAL_SLOT"); put("summary", "Waiting for its turn") })
        assertEquals("Waiting for its turn", status(integration("QUEUED", serial))!!.reason)
    }

    @Test fun anOldServerDrawsNoSection() {
        // No `integration` at all: a server that predates the unified read model.
        assertNull(TaskIntegrationView.of(task(null)))
        assertNull(TaskIntegrationView.of(null))
        assertNull(status(null))
        // An integration with no attempt and nothing to say reads as no section.
        assertNull(status(integration("NOT_APPLICABLE", landTask = null)))
        // A task whose landing was never queued is a section with a sentence and no job.
        val queued = status(integration("QUEUED", landTask = null))!!
        assertEquals("Waiting to land", queued.badge?.label)
        assertEquals(TaskLandingCopy.waitingNotQueued, queued.reason)
        assertTrue(queued.facts.isEmpty())
        assertNull(queued.generation)
    }

    // MARK: badge and words

    @Test fun everyLandingStateHasItsWordAndInk() {
        val words = mapOf(
            "QUEUED" to ("Waiting to land" to "amber"),
            "RUNNING" to ("Landing" to "blue"),
            "LANDED" to ("Landed" to "green"),
            "ALREADY_LANDED" to ("Already landed" to "green"),
            "NOTHING_TO_LAND" to ("Nothing to land" to "muted"),
            "READY" to ("Ready to merge" to "amber"),
            "CONFLICT" to ("Landing conflict" to "red"),
            "CHECK_FAILED" to ("Landing checks failed" to "red"),
            "ERROR" to ("Landing error" to "red"),
            "CANCELLED" to ("Landing cancelled" to "muted"),
            "SUPERSEDED" to ("Landing superseded" to "muted"),
        )
        words.forEach { (state, word) ->
            val badge = status(integration("RUNNING", job(state = state)))?.badge
            assertEquals("state $state", word.first, badge?.label)
            assertEquals("state $state tone", word.second, badge?.tone)
        }
        // An unknown state is drawn with the server's own word, never dropped.
        assertEquals("SOMETHING_NEW", status(integration("RUNNING", job(state = "SOMETHING_NEW")))?.badge?.label)
        assertEquals("muted", status(integration("RUNNING", job(state = "SOMETHING_NEW")))?.badge?.tone)
    }

    @Test fun aTaskWithoutAnAttemptReadsItsReceipts() {
        val onLine = status(integration("ON_INTEGRATION_LINE", landTask = null))!!
        assertEquals("Landed", onLine.badge?.label)
        assertEquals("green", onLine.badge?.tone)
        val upstream = status(integration("ON_UPSTREAM", landTask = null))!!
        assertEquals("On main", upstream.badge?.label)
        assertEquals("green", upstream.badge?.tone)
        // The state that has nothing to say draws nothing.
        assertNull(status(integration("NOT_APPLICABLE", landTask = null)))
        assertNull(status(integration("AWAITING_OWNER", landTask = null)))
    }

    @Test fun aRunningAttemptNamesItsStepAndAStoppedOneSaysWhereItStopped() {
        assertEquals("checking", status(integration("RUNNING", job(state = "RUNNING", phase = "CHECK")))?.step)
        assertEquals("pushing", status(integration("RUNNING", job(state = "RUNNING", phase = "PUSH")))?.step)
        assertEquals("stopped while checking", status(integration("CHECK_FAILED", job(state = "CHECK_FAILED", phase = "CHECK")))?.step)
        assertEquals("stopped while syncing main", status(integration("CONFLICT", job(state = "CONFLICT", phase = "MAIN_SYNC")))?.step)
        // A settled attempt that was not stopped at a step says no step at all.
        assertNull(status(integration("ON_INTEGRATION_LINE", job(state = "LANDED", phase = "CHECK")))?.step)
        assertNull(status(integration("RUNNING", job(state = "RUNNING", phase = null)))?.step)
    }

    // MARK: a silent runner

    @Test fun aSilentRunnerIsSaidInTheProjectPagesWords() {
        // No verdict from the server (§2.7a's task read carries none): the project page's claim lease
        // decides, so a heartbeat past ten minutes, or none at all, is the section's own fact.
        assertEquals("No report for 12m", status(integration("RUNNING", job(state = "RUNNING", heartbeatAt = at(12))))?.noReport)
        assertEquals("No report yet", status(integration("RUNNING", job(state = "RUNNING", heartbeatAt = null)))?.noReport)
        assertNull(status(integration("RUNNING", job(state = "RUNNING", heartbeatAt = at(5))))?.noReport)
        // Only a running attempt can be silent: a queued or settled one has no clock to miss.
        assertNull(status(integration("QUEUED", job(state = "QUEUED", heartbeatAt = at(30))))?.noReport)
        assertNull(status(integration("CHECK_FAILED", job(state = "CHECK_FAILED", heartbeatAt = at(30))))?.noReport)
        // The age is read from the passed clock, so a page that keeps looking sees it grow.
        assertEquals("No report for 40m", status(integration("RUNNING", job(state = "RUNNING", heartbeatAt = at(12))),
            now.plusSeconds(28 * 60))?.noReport)
    }

    // MARK: reason and receipt

    @Test fun theReasonIsTheServersOwnSentenceAndAReceiptOutranksAnOlderAttempt() {
        val stopped = job(state = "CHECK_FAILED", phase = "CHECK",
            blockingReason = buildJsonObject { put("code", "CHECK_FAILED"); put("summary", "Task acceptance exited 1 (expected 0).") })
        val failed = status(integration("CHECK_FAILED", stopped))!!
        assertEquals("Task acceptance exited 1 (expected 0).", failed.reason)
        assertNull(failed.receipt)

        val onBranch = status(integration("ON_INTEGRATION_LINE", job(state = "ERROR", phase = "PUSH")))!!
        assertEquals("Its work is on the project branch by an existing receipt.", onBranch.receipt)
        val onMain = status(integration("ON_UPSTREAM", job(state = "ERROR", phase = "PUSH")))!!
        assertEquals("Its work is on main by an existing receipt.", onMain.receipt)
        // A landed attempt needs no receipt sentence, and nothing is said without an attempt.
        assertNull(status(integration("ON_INTEGRATION_LINE", job(state = "LANDED")))?.receipt)
        assertNull(status(integration("ON_UPSTREAM", landTask = null))?.receipt)
        // A healthy attempt has no reason to give.
        assertNull(status(integration("RUNNING", job(state = "RUNNING")))?.reason)
    }

    // MARK: facts

    @Test fun theSixFactsComeFromTheRowsOwnColumns() {
        val facts = status(integration("CHECK_FAILED", job(state = "CHECK_FAILED", waitMs = 60_000,
            queuedAt = "2026-10-18T11:02:12Z", startedAt = "2026-10-18T11:03:00Z", heartbeatAt = "2026-10-18T11:07:02Z",
            finishedAt = null, targetRef = "refs/heads/project/P1")))!!.facts
        assertEquals(listOf("Target", "Queue wait", "Queued", "Started", "Heartbeat", "Finished"), facts.map { it.label })
        assertEquals(listOf("project/P1", "1m", "Oct 18, 11:02:12 AM", "Oct 18, 11:03:00 AM", "Oct 18, 11:07:02 AM", "—"),
            facts.map { it.value })
        // A wait under a second is nothing, and a missing wait is nothing rather than a dash.
        assertEquals("0s", status(integration("RUNNING", job(waitMs = 500)))!!.facts[1].value)
        assertEquals("0s", status(integration("RUNNING", job(waitMs = null)))!!.facts[1].value)
        assertEquals("", status(integration("RUNNING", job(targetRef = null)))!!.facts[0].value)
        assertTrue(status(integration("ON_INTEGRATION_LINE", landTask = null))!!.facts.isEmpty())
    }

    // MARK: in Chinese

    /** The section reads in the reader's language from the web's `landingTask…` keys; the server's own sentence stays as written. */
    @Test fun theSectionReadsInChinese() {
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        fun zhStatus(integration: JsonObject?) = TaskLandingLogic.status(TaskIntegrationView.of(task(integration)), now, zone, l10n = zh)
        val keys = mapOf("QUEUED" to Projects.landingTaskQueued, "RUNNING" to Projects.landingTaskRunning, "LANDED" to Projects.landingTaskLanded,
            "ALREADY_LANDED" to Projects.landingTaskAlreadyLanded, "NOTHING_TO_LAND" to Projects.landingTaskNothingToLand,
            "READY" to Projects.landingTaskReady, "CONFLICT" to Projects.landingTaskConflict, "CHECK_FAILED" to Projects.landingTaskCheckFailed,
            "ERROR" to Projects.landingTaskError, "CANCELLED" to Projects.landingTaskCancelled, "SUPERSEDED" to Projects.landingTaskSuperseded)
        keys.forEach { (state, key) ->
            val label = zhStatus(integration("RUNNING", job(state = state)))?.badge?.label
            assertEquals("state $state", zh.t(key), label)
            assertNotEquals("state $state", status(integration("RUNNING", job(state = state)))?.badge?.label, label)
        }
        assertEquals(zh.t(Projects.landingTaskOn, mapOf("main" to "main")), zhStatus(integration("ON_UPSTREAM", landTask = null))?.badge?.label)
        assertEquals(zh.t(Projects.landingTaskReceipt, mapOf("branch" to "main")),
            zhStatus(integration("ON_UPSTREAM", job(state = "ERROR", phase = "PUSH")))?.receipt)
        assertEquals(zh.t(Projects.landingTaskReceiptProject), zhStatus(integration("ON_INTEGRATION_LINE", job(state = "ERROR", phase = "PUSH")))?.receipt)
        assertEquals(zh.t(Projects.landingTaskNotQueued), zhStatus(integration("QUEUED", landTask = null))?.reason)
        assertEquals(zh.t(Projects.landingTaskNoReportYet), zhStatus(integration("RUNNING", job(state = "RUNNING", heartbeatAt = null)))?.noReport)
        val stopped = zhStatus(integration("CHECK_FAILED", job(state = "CHECK_FAILED", phase = "CHECK")))!!
        assertEquals(zh.t(Projects.landingTaskStoppedWhile, mapOf("step" to ProjectPage.phaseWords("main", zh).getValue("CHECK"))), stopped.step)
        assertNotEquals("stopped while checking", stopped.step)
        assertEquals(listOf(Projects.landingTaskTarget, Projects.landingTaskQueueWait, Projects.landingTaskQueuedAt, Projects.landingTaskStartedAt,
            Projects.landingTaskHeartbeat, Projects.landingTaskFinishedAt).map { zh.t(it) }, stopped.facts.map { it.label })
        val words = TaskLandingWords(zh)
        assertEquals(zh.t(Projects.landingTaskGeneration, mapOf("number" to "3")), words.generation("3"))
        assertEquals("generation 3", TaskLandingCopy.generation("3"))
        assertEquals("Landing", TaskLandingCopy.landingSection)
        assertNotEquals(TaskLandingCopy.landingSection, words.landingSection)
        // The baseline wait's heading and foot are the landing check's words in the same language; the summary is the server's.
        val baseline = zhStatus(integration("RUNNING", job(state = "QUEUED",
            blockingReason = buildJsonObject { put("code", "WAITING_BASELINE"); put("summary", "main is red") })))!!
        assertEquals(listOf(zh.t(Projects.landingCheckWaiting), "main is red", zh.t(Projects.landingCheckResumes)).joinToString("\n"), baseline.reason)
    }

    @Test fun thePageFollowsALiveLandingAtTwoCadences() {
        fun every(integration: JsonObject?) = TaskLandingLogic.refetchInterval(TaskIntegrationView.of(task(integration)))
        assertEquals(4_000L, every(integration("RUNNING", job(state = "RUNNING"))))
        assertEquals("the attempt's own state decides", 4_000L, every(integration("QUEUED", job(state = "RUNNING"))))
        assertEquals(15_000L, every(integration("QUEUED", job(state = "QUEUED"))))
        assertEquals(15_000L, every(integration("QUEUED", landTask = null)))
        // Settled landings are read once, not followed.
        assertNull(every(integration("RUNNING", job(state = "LANDED"))))
        assertNull(every(integration("CHECK_FAILED", job(state = "CHECK_FAILED"))))
        assertNull(every(integration("ON_INTEGRATION_LINE", landTask = null)))
        assertNull(every(integration("NOT_APPLICABLE", landTask = null)))
        assertNull(every(null))
    }
}

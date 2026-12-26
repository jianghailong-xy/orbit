package io.orbitd.android.directory

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.projects.ProjectPage
import java.io.File
import java.time.Instant
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** A project row and its sessions page say the web's words and main's iOS words (A05-6, A05-7): every catalog key SessionProjects.kt
 * says is one the web's `sessionProjects.ts` or the Swift sources of the same row say, and every word of the web's
 * `sessionProjectCopy` is one Android says or is named here. A missing counterpart is a failure, never a skip. */
class SessionProjectCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }
    private fun source(path: String) = File(root, path).readText()
    private val kotlin = source("src/android/app/src/main/kotlin/io/orbitd/android/directory/SessionProjects.kt")
    private val web = source("src/web/src/lib/sessionProjects.ts")
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)

    private fun keys(text: String, pattern: String) =
        Regex(pattern).findAll(text).map { "${it.groupValues[1].lowercase()}.${it.groupValues[2]}" }.toSet()
    private fun webKeys(text: String) = keys(text, "'(sessions|common)\\.(\\w+)'")
    private val kotlinKeys = keys(kotlin, "l10n\\.t\\([^\\n]*?\\b(Sessions|Common)\\.(\\w+)") + keys(kotlin, "(?:->|else) (Sessions|Common)\\.(\\w+)")

    /** The web's words Android does not say here: the progress hover, which a phone has no pointer for; Open Coordinator, which no
     * session list draws; and the page's empty and failed states, which [SessionProjectPage] draws itself. */
    private val notHere = setOf("sessions.projectProgressHint", "sessions.projectOpenCoordinator", "sessions.listNoSessions", "sessions.projectUnread",
        "common.retry")

    @Test fun everyWebWordIsHeldHereOrNamed() {
        val table = web.substringAfter("export const sessionProjectCopy = ", "").substringBefore("\n});", "")
        val said = webKeys(table)
        assertTrue("no words read from sessionProjectCopy", said.size > 40)
        assertEquals(notHere, said - kotlinKeys)
    }

    @Test fun everyWordHereIsTheWebsOrTheSwifts() {
        assertTrue("no words read from SessionProjects.kt", kotlinKeys.size > 60)
        val swift = listOf("OrbitKit/Sources/OrbitKit/App/SessionProjectCopy.swift", "OrbitKit/Sources/OrbitKit/App/SessionListL10n.swift",
            "OrbitApp/Sources/OrbitApp/Views/SessionProjectPage.swift")
            .flatMap { keys(source("src/macos/$it"), "OrbitL10n\\.(Sessions|Common)\\.(\\w+)") }.toSet()
        // The Undo of a Pause is a labelled button only here: iOS's toast names it Undo alone.
        assertEquals(setOf("sessions.projectUndoDescription"), kotlinKeys - webKeys(web) - swift)
    }

    @Test fun theEnglishStays() {
        assertEquals(listOf("No coordinator", "Open Session", "Complete", "Sessions", "Open Project", "Pin", "Unpin", "Move…", "Project", "Coordinator",
            "Review and start", "The coordinator hasn’t asked yet", "Opens the start card: the criteria, the plan and how it runs.", "timed out", "no word from runner",
            "blocked by merge conflict"),
            listOf(SessionProjectCopy.noCoordinator, SessionProjectCopy.openSession, SessionProjectCopy.complete, SessionProjectCopy.sessions,
                SessionProjectCopy.openProject, SessionProjectCopy.pin, SessionProjectCopy.unpin, SessionProjectCopy.move, SessionProjectCopy.pageSubtitleLoading,
                SessionProjectCopy.coordinatorSection, SessionProjectCopy.startReview, SessionProjectCopy.startNotAsked, SessionProjectCopy.startHint,
                SessionProjectCopy.landingTimedOut, SessionProjectCopy.landingNoWordFromRunner, SessionProjectCopy.landingBlockedByConflict))
        assertEquals("23/24", SessionProjectCopy.progress(23, 24))
        assertEquals("Decision for you · Build", SessionProjectCopy.waitingSession("Decision for you", "Build"))
        assertEquals("Launch · open its sessions", SessionProjectCopy.markHint("Launch"))
        assertEquals("Launch · 23/24 done · open its sessions", SessionProjectCopy.markProgressHint("Launch", 23, 24))
        assertEquals("Project · 23 sessions", SessionProjectCopy.pageSubtitle(23))
        assertEquals("23/24 done · 25 running", SessionProjectCopy.pageProgress(23, 24, 25))
        assertEquals(listOf("Not started · 1 task", "Not started · 23 tasks"), listOf(1, 23).map { SessionProjectCopy.pageNotStarted(it) })
        assertEquals("asked 2h ago", SessionProjectCopy.startAsked("2h ago"))
        assertEquals("Directly into main · 2 at a time",
            SessionProjectCopy.startSuggestion(buildJsonObject { put("line", "MAIN"); put("automatic", false); put("maxConcurrentTasks", 2) }))
        assertEquals(listOf("no report yet", "no report for 23m"), listOf(null, 23).map { SessionProjectCopy.landingSilentWord(it) })
        assertEquals(listOf("Coordinator failed", "Coordinator retrying", "Coordinator ended"),
            listOf(CoordinatorDownCopy.coordinatorFailed, CoordinatorDownCopy.coordinatorRetrying, CoordinatorDownCopy.pausedCoordinatorEnded))
        assertEquals("Paused at the daily limit · 6/6 today", ProjectPauseCopy.pausedAtLimit(6, 6))
        assertEquals("Paused at the daily limit", ProjectPauseCopy.pausedAtLimit(null, null))
        assertEquals(listOf("Paused · 1 run finishing", "Paused · 2 runs finishing", "Paused · 2h", "Paused"),
            listOf(ProjectPauseCopy.pausedByYou(1, "2h"), ProjectPauseCopy.pausedByYou(2, "2h"), ProjectPauseCopy.pausedByYou(0, "2h"), ProjectPauseCopy.pausedByYou(0, null)))
        assertEquals(listOf("Pause", "Resume", "Complete", "Pin", "Unpin", "Move…"), ProjectRowAction.entries.map { it.label })
    }

    @Test fun theWordsFollowTheLanguage() {
        assertEquals("\u6ca1\u6709\u534f\u8c03\u8005", SessionProjectCopy.noCoordinator(zh))
        ProjectRowAction.entries.forEach { assertTrue("${it.label} has no translation", it.label(zh) != it.label) }
        assertTrue(SessionProjectCopy.pageNotStarted(5, zh).let { it != SessionProjectCopy.pageNotStarted(5) && "5" in it })
        val now = Instant.parse("2026-10-05T11:24:00Z")
        val job = buildJsonObject { put("activeJobCount", 1); putJsonObject("inFlight") {
            put("state", "RUNNING"); put("kind", "LAND_PROMOTION"); put("phase", "CHECK"); put("startedAt", "2026-10-05T11:20:00Z"); put("liveness", "LIVE") } }
        assertEquals("Merge to main · checking · 4m", SessionProjectCopy.landingLine(job, now)!!.text)
        assertTrue("checking" !in SessionProjectCopy.landingLine(job, now, l10n = zh)!!.text)
        assertTrue(SessionProjectCopy.landingLine(job, now, l10n = zh)!!.text.endsWith(" · 4 分钟"))
    }

    /** The landing line says a job's kind and phase as the project page does. */
    @Test fun theLandingWordsAreTheProjectPages() {
        val now = Instant.parse("2026-10-05T11:24:00Z")
        fun text(kind: String, phase: String) = SessionProjectCopy.landingLine(buildJsonObject { put("activeJobCount", 1); putJsonObject("inFlight") {
            put("state", "RUNNING"); put("kind", kind); put("phase", phase); put("startedAt", "2026-10-05T11:20:00Z"); put("liveness", "LIVE") } }, now, "trunk")!!.text
        ProjectPage.jobWords("trunk").forEach { (kind, word) -> assertEquals("$word · fetching · 4m", text(kind, "FETCH")) }
        ProjectPage.phaseWords("trunk").forEach { (phase, word) -> assertEquals("Landing · $word · 4m", text("LAND_TASK", phase)) }
        assertEquals("Integration · running · 4m", text("SOMETHING_NEW", "SOMETHING_NEW"))
        assertEquals(listOf("Landing · 1 job", "Landing · 23 jobs"), listOf(1, 23).map {
            SessionProjectCopy.landingLine(buildJsonObject { put("activeJobCount", it) }, now)!!.text })
        assertEquals("Integration 23 jobs · queued · 4m", SessionProjectCopy.landingLine(buildJsonObject { put("activeJobCount", 23)
            putJsonObject("inFlight") { put("state", "QUEUED"); put("startedAt", "2026-10-05T11:20:00Z"); put("kind", "SOMETHING_NEW") } }, now)!!.text)
    }

    /** §7.2 V6: the row's timeout and its SILENT claim, composed from the two new fixed words. */
    @Test fun theLivenessLinesAreTheSwifts() {
        val now = Instant.parse("2026-10-05T11:24:00Z")
        fun line(liveness: String, heartbeat: String?) = SessionProjectCopy.landingLine(buildJsonObject {
            put("activeJobCount", 1)
            putJsonObject("inFlight") {
                put("state", "RUNNING"); put("kind", "LAND_PROMOTION"); put("phase", "CHECK")
                put("startedAt", "2026-10-05T10:53:00Z"); heartbeat?.let { put("heartbeatAt", it) }; put("liveness", liveness)
            }
        }, now)!!
        val timedOut = line("LEASE_EXPIRED", "2026-10-05T11:01:00Z")
        assertEquals("Merge to main · timed out · no report for 23m", timedOut.text)
        assertEquals(SessionLine.Tone.WARNING, timedOut.tone)
        assertEquals("Merge to main · no word from runner · 4m", line("SILENT", "2026-10-05T11:20:00Z").text)
    }

    /** A queued job held by a merge conflict is blocked, in amber; any other wait is queued. */
    @Test fun aJobHeldByAMergeConflictIsBlocked() {
        fun line(code: String, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)) = SessionProjectCopy.landingLine(buildJsonObject {
            put("activeJobCount", 1)
            putJsonObject("inFlight") {
                put("state", "QUEUED"); put("kind", "LAND_TASK"); put("startedAt", "2026-10-05T11:20:00Z")
                putJsonObject("blockingReason") { put("code", code); put("summary", "Waiting") }
            }
        }, Instant.parse("2026-10-05T11:24:00Z"), l10n = l10n)!!
        assertEquals("Landing · blocked by merge conflict · 4m", line("WAITING_MAIN_SYNC").text)
        assertEquals(SessionLine.Tone.WARNING, line("WAITING_MAIN_SYNC").tone)
        assertTrue(line("WAITING_MAIN_SYNC", zh).text.contains(SessionProjectCopy.landingBlockedByConflict(zh)))
        assertEquals("Landing · queued · 4m", line("WAITING_RUNNER").text)
    }

    /** Each kind of coordinator item says the web's key. */
    @Test fun theCoordinatorLeadsAreTheWebs() {
        listOf("INTEGRATION_CONFLICT", "INTEGRATION_CHECK_FAILED", "INTEGRATION_ERROR", "TASK_FAILED", "DELIVERY_REVIEW", "LANDING_UNOBSERVED").forEach { kind ->
            val key = Regex("\"$kind\" -> l10n\\.t\\(Sessions\\.(\\w+)\\)").find(kotlin)?.groupValues?.get(1) ?: throw AssertionError("no words for $kind")
            assertTrue("sessionProjects.ts no longer says $key for $kind", web.contains("$kind: 'sessions.$key',"))
        }
        assertEquals("Checks failed", SessionProjectCopy.coordinatorLead("INTEGRATION_CHECK_FAILED"))
    }

    /** A project row read aloud, and the status a row says without the sidebar (`ProjectStatus.label`). */
    @Test fun theRowsSpokenWords() {
        val row = SessionProjectRow("p1", "Launch", "DONE", emptyList(), 0, null, null, null, null, null, false, false, null,
            SessionLine("x", SessionLine.Tone.PREVIEW), SessionProjectRow.Target.Project("p1"), null, 0)
        assertEquals("Waiting for you", SessionProjectCopy.statusWords(row.copy(indicator = SessionProjectRow.Indicator.NEEDS_YOU)))
        assertEquals("Session running", SessionProjectCopy.statusWords(row.copy(indicator = SessionProjectRow.Indicator.RUNNING)))
        assertEquals("Done", SessionProjectCopy.statusWords(row))
        assertEquals(listOf("Open", "Done", "Cancelled", "Unknown"),
            listOf("OPEN", "DONE", "CANCELLED", "SOMETHING_NEW").map { SessionProjectCopy.statusLabel(it) })
    }

    /** Design §4.3 (owner 2026-11-07), as iOS's `offersComplete(in:)`: a DONE or CANCELLED project's row leads its menu with Complete,
     * in Open only; an OPEN project's row has no completion. */
    @Test fun onlyAFinishedProjectInOpenOffersComplete() {
        val row = SessionProjectRow("p1", "Launch", "OPEN", emptyList(), 0, null, null, null, null, null, false, false, null,
            SessionLine("x", SessionLine.Tone.PREVIEW), SessionProjectRow.Target.Project("p1"), null, 0)
        for (status in listOf("OPEN", "DONE", "CANCELLED", "SOMETHING_NEW")) for (view in SessionView.entries) {
            assertEquals("$status in $view", view == SessionView.OPEN && status in setOf("DONE", "CANCELLED"),
                row.copy(status = status).offersComplete(view))
        }
    }
}

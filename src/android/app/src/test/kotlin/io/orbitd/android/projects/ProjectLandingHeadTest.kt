package io.orbitd.android.projects

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

class ProjectLandingHeadTest {
    private val now = Instant.parse("2026-10-11T09:07:00Z")
    private fun iso(secondsBeforeNow: Long) = now.minusSeconds(secondsBeforeNow).toString()

    /** One `inFlightJobs` element, its instants counted in seconds before `now`. */
    private fun job(id: String, kind: String = "LAND_TASK", state: String = "RUNNING", phase: String? = "CHECK", taskId: String? = "t-c5",
        title: String? = "C5 · 托管 runner", started: Long = 66, heartbeat: Long? = 0, runner: String? = "workstation-gpu", timedOut: Boolean = false,
        limit: Int? = 600, retryable: Boolean = false, skippable: Boolean? = null, skipCheck: String? = null) = buildJsonObject {
        put("jobId", id); put("kind", kind); put("state", state); put("phase", phase); put("taskId", taskId); put("taskTitle", title); put("generation", 1)
        put("startedAt", iso(started)); put("queuedAt", iso(started + 32)); put("heartbeatAt", heartbeat?.let(::iso)); put("runnerName", runner)
        put("retriedBy", null as String?); put("timedOut", timedOut); put("limitSeconds", limit); put("retryable", retryable)
        skippable?.let { put("skippable", it) }
        skipCheck?.let { put("skipCheck", it) }
    }

    /** One of the project's landings, as `landTasks` serves it — the branch a job lands on. */
    private fun landing(jobId: String, targetRef: String = "refs/heads/project/34bmzOkov3xN2yLPrnsCk", state: String = "RUNNING") = buildJsonObject {
        put("taskId", "t-c5"); put("taskTitle", "C5 · 托管 runner")
        putJsonObject("integration") { putJsonObject("landTask") { put("jobId", jobId); put("state", state); put("phase", "CHECK"); put("targetRef", targetRef) } }
    }

    /** The 9:07 screen: tasks landing on the project branch, the lead's runner reporting as it works. `inFlight` is the lead of the jobs
     * it is handed, as the server's read gives it. */
    private fun running(jobs: List<JsonObject>, landTasks: List<JsonObject>? = null) = buildJsonObject {
        val lead = jobs.firstOrNull()
        put("integratingCount", jobs.count { it.text("state") == "RUNNING" }); put("queuedCount", jobs.count { it.text("state") == "QUEUED" })
        putJsonObject("inFlight") {
            put("taskTitle", lead?.text("taskTitle") ?: "C5 · 托管 runner"); put("state", lead?.text("state") ?: "RUNNING")
            put("startedAt", lead?.text("startedAt") ?: iso(66)); put("kind", lead?.text("kind") ?: "LAND_TASK"); put("phase", lead?.text("phase") ?: "CHECK")
            put("heartbeatAt", lead?.text("heartbeatAt") ?: iso(0))
        }
        put("landTasks", JsonArray(landTasks ?: jobs.map { landing(it.text("jobId")!!) }))
        put("inFlightJobs", JsonArray(jobs))
    }
    private fun JsonObject.text(key: String) = (get(key) as? JsonPrimitive)?.contentOrNull

    private fun head(state: String, timedOut: Boolean = false, clock: String = "2m 40s", clockLabel: String = "Elapsed", wait: String? = null,
        updated: String? = null) = ProjectPage.landingHead(state, timedOut, clockLabel, clock, wait, updated)

    @Test fun runningLeadsWithTheClockAndItsState() {
        // The freshness's own capital folds away: the line reads as one sentence.
        assertEquals(LandingHead("2m 40s", true, "checking · updated 2m ago"), head("checking", updated = "Updated 2m ago"))
    }

    @Test fun theWaitIsAClauseOfTheLineAndOnlyWhenThereWasOne() {
        assertEquals("checking · waited 1m 20s · updated just now", head("checking", wait = "1m 20s", updated = "Updated just now").detail)
        assertEquals("queued · updated just now", head("queued", updated = "Updated just now").detail)
        assertEquals("checking", head("checking").detail)
    }

    @Test fun queuedIsTheSameRowWithTheClockStandingStill() {
        assertEquals(LandingHead("1m 5s", true, "queued · updated just now"), head("queued", clock = "1m 5s", updated = "Updated just now"))
    }

    @Test fun anUnreadableServerFreezesTheClockAndSaysSo() {
        assertEquals(LandingHead("2m 40s", true, "Update unavailable · updated 12m ago"), head("Update unavailable", updated = "Updated 12m ago"))
    }

    @Test fun aTimedOutJobLosesTheClockAndLeadsWithItsStateInTheLine() {
        assertEquals(LandingHead("Timed out", false, "No report for 110m · limit 10m"),
            head("Timed out", timedOut = true, clock = "110m", clockLabel = "No report for", updated = "limit 10m"))
    }

    /** An older server's silence IS the state word, so the line is its own sentence — never "No report · No report for 5m". */
    @Test fun anOlderServersSilenceIsSaidOnce() {
        assertEquals(LandingHead("5m", true, "No report for 5m"), head(ProjectPage.landingNoReport, clock = "5m", clockLabel = "No report for", updated = "No report for 5m"))
        assertEquals(ProjectPage.landingNoReportYet, head(ProjectPage.landingNoReport, updated = ProjectPage.landingNoReportYet).detail)
    }

    /** The card and the line share the one function, so a card can never word a job differently from the row beside it. */
    @Test fun theCardAndTheLineComposeTheSameHead() {
        val line = LandingLine("Landing", "C5 · 托管 runner", false, "queued", "1m 5s", "Queued for", "Updated just now")
        assertEquals(head("queued", clock = "1m 5s", clockLabel = "Queued for", updated = "Updated just now"), line.head)
        // A merge check the read hands over as working: "Merge check  2m 40s" over "checking · updated just now".
        val check = buildJsonObject {
            put("integratingCount", 1); put("queuedCount", 0); put("landTasks", JsonArray(emptyList()))
            putJsonObject("inFlight") { put("taskTitle", JsonNull); put("state", "RUNNING"); put("startedAt", iso(160)); put("kind", "CHECK_PROMOTION")
                put("phase", "CHECK"); put("heartbeatAt", iso(0)) }
        }
        val read = ProjectPage.landingLine(check, now, now, false)!!
        assertEquals("Merge check", read.word); assertEquals(LandingHead("2m 40s", true, "checking · updated just now"), read.head)
    }

    /** §7.2 V6: once the server sends the step, claim and liveness facts, the card's head and the jobs list's rows draw them — and a
     * server that sends none keeps the card above, word for word. */
    @Test fun theV6FactsReachTheCardAndEveryRow() {
        val v6 = { liveness: String -> buildJsonObject {
            put("taskTitle", "C5 · 托管 runner"); put("state", "RUNNING"); put("kind", "LAND_TASK"); put("phase", "CHECK")
            put("startedAt", iso(110)); put("heartbeatAt", iso(0)); put("jobId", "j-c5"); put("taskId", "t-c5"); put("runner", "workstation-gpu")
            put("claim", 1); put("round", 1)
            put("check", Json.parseToJsonElement("""{"name":"TASK_ACCEPTANCE","index":1,"count":3,"budgetSeconds":3600,"startedAt":"${iso(110)}"}"""))
            put("stepStartedAt", iso(110)); put("outputMovedAt", iso(6)); put("progressProtocol", "v2"); put("typicalMs", null)
            put("liveness", liveness)
        } }
        val view = { liveness: String -> buildJsonObject {
            put("integratingCount", 1); put("queuedCount", 0)
            put("inFlight", v6(liveness))
            put("landTasks", JsonArray(listOf(landing("j-c5"))))
            put("inFlightJobs", JsonArray(listOf(Json.parseToJsonElement(v6(liveness).toString()))))
        } }
        val card = ProjectPage.landingLine(view("LIVE"), now, now, false)!!
        val expected = LandingHead("1m 50s of 60m", true, "checking · output 6s ago · claim 1 · round 1 of 3")
        assertEquals(expected, card.head)
        assertEquals("1m 50s of 60m", card.clock); assertEquals(true, card.liveness?.ticking)
        assertEquals(expected, ProjectPage.landingJobLines(view("LIVE"), now, now, false).single().line.head)
        // LEGACY keeps its clock but never infers silence; the head says why it is quiet.
        assertEquals(LandingHead("1m 50s of 60m", true, "checking · reports only between steps · claim 1 · round 1 of 3"),
            ProjectPage.landingLine(view("LEGACY"), now, now, false)!!.head)
        // A server without the fields: the card is the one this file's first test draws, unchanged.
        val older = running(listOf(job("j-c5")))
        assertEquals(LandingHead("1m 6s", true, "checking · updated just now"), ProjectPage.landingLine(older, now, now, false)!!.head)
    }
}

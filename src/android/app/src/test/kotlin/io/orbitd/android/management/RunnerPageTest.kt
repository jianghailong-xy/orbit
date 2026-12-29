package io.orbitd.android.management

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.time.ZoneId

/** HPC, 2026-10-07 (OrbitKit RunnerPageFormatTests.hpcJSON): a heartbeat carrying one provider alone, so Claude comes flat,
 * every added account's own snapshot at the payload's top level beside Default's windows. */
internal val hpcRunner: JsonObject = Json.parseToJsonElement("""
    {"id":"0199a0c4-7a1e-7c3e-9d4f-2a6b8c0d1e31","name":"workstation-gpu","displayName":"HPC","hostname":"workstation","status":"ONLINE",
     "online":true,"version":"0.1.219","lastHeartbeatAt":"2026-10-07T05:50:00Z","enrolledAt":"2026-06-18T02:00:00Z","maxConcurrent":16,
     "activeSessions":7,"runsAsRoot":true,"minFreeDiskMb":null,
     "engines":[{"engine":"claude","installed":true,"version":"2.1.292 (Claude Code)","auth":"yes",
       "accounts":[{"id":"default","name":"jianghailong.wikova@gmail.com","home":"/root/.claude","auth":"yes"},
                   {"id":"1e84046c","name":"jianghailong.rd@gmail.com","home":"/root/.orbit/claude-accounts/1e84046c","auth":"yes"},
                   {"id":"44bf2acd","name":"jianghailong.orbit@gmail.com","home":"/root/.orbit/claude-accounts/44bf2acd","auth":"yes"}]}],
     "planUsage":{"provider":"claude","fiveHour":{"utilization":84,"resetsAt":"2026-10-06T22:50:00.392895+00:00"},
       "sevenDay":{"utilization":77,"resetsAt":"2026-10-09T04:00:00.392921+00:00"},
       "accounts":{"1e84046c":{"provider":"claude","fiveHour":{"utilization":0,"resetsAt":"2026-10-07T03:09:59.561135+00:00"},
                               "sevenDay":{"utilization":41,"resetsAt":"2026-10-12T10:59:59.561155+00:00"}},
                   "44bf2acd":{"provider":"claude","fiveHour":{"utilization":0},"sevenDay":{"utilization":0,"resetsAt":"2026-10-13T22:00:00+00:00"}}},
       "fetchedAt":"2026-10-06T22:18:26Z"}}""").jsonObject

/**
 * The web's runner-attention rule (src/web/src/lib/runnerAttention.cases.json), run case by case on the
 * Android port, as OrbitKit's RunnerAttentionCasesTests runs it on iOS's. Missing file is a failure.
 */
class RunnerPageTest {
    private val cases: List<JsonObject> by lazy {
        var dir: File? = File("").absoluteFile
        repeat(8) {
            val candidate = File(dir, "src/web/src/lib/runnerAttention.cases.json")
            if (candidate.isFile) return@lazy Json.parseToJsonElement(candidate.readText()).jsonArray.map { it.jsonObject }
            dir = dir?.parentFile
        }
        fail("runnerAttention.cases.json not found above ${File("").absolutePath}"); emptyList()
    }

    private fun input(name: String) = cases.first { it.text("name") == name }["input"]!!.jsonObject
    private fun items(input: JsonObject) = RunnerPage.attention(input["runner"]!!.jsonObject, input.list("workspaces"),
        input["nowMs"]!!.jsonPrimitive.long, input.str("latestVersion"), managed = managedIn(input),
        team = input.bool("team") == true, readerId = input.str("readerId"))
    /** The case's `managed`: the account's managed runner (Orbit Cloud). */
    private fun managedIn(input: JsonObject) = (input["managed"] as? JsonPrimitive)?.booleanOrNull == true

    @Test fun everyCaseSaysWhatTheWebRuleSays() {
        assertTrue("the case file holds no cases", cases.size >= 60)
        assertEquals(cases.size, cases.map { it.text("name") }.toSet().size)
        for (case in cases) {
            val name = case.text("name")
            val input = case["input"]!!.jsonObject
            val expected = case["expected"]!!.jsonObject
            val found = items(input)
            assertEquals(name, expected.list("items").map {
                listOf(it.str("kind"), it.str("tone"), it.str("short"), it.str("title"), it.str("actionKind"))
            }, found.map { listOf(it.kind, it.tone, it.short, it.title, it.action?.kind) })
            assertEquals(name, expected.str("listLine"), RunnerPage.listAttentionLine(found))
            assertEquals(name, expected.str("subtitle"), RunnerPage.listSubtitle(input["runner"]!!.jsonObject, input["nowMs"]!!.jsonPrimitive.long, managedIn(input)))
            val disk = expected.obj("disk")
            assertEquals(name, disk?.let { RunnerDisk(it.long("freeBytes")!!, it.long("totalBytes")!!, it.int("usedPercent")!!) },
                RunnerPage.runnerDisk(input.list("workspaces")))
        }
    }

    /** A workspace whose primary machine is another is on this one too, with this machine's folder and disk. */
    @Test fun aWorkspaceIsOnEveryMachineItIsAttachedTo() {
        val workspaces = Json.parseToJsonElement("""[
            {"id":"shared","name":"shared","runnerId":"hpc","workDir":"/srv/primary","workDirFreeBytes":"1","workDirTotalBytes":"100",
             "repoHealth":{"state":"MERGING"},"machines":[
              {"runnerId":"hpc","workDir":"/srv/primary","workDirFreeBytes":"1","workDirTotalBytes":"100"},
              {"runnerId":"cloud","workDir":"/srv/attached","workDirFreeBytes":"60","workDirTotalBytes":"100"}]},
            {"id":"other","name":"other","runnerId":"hpc","workDir":"/srv/other"}]""").jsonArray.map { it.jsonObject }
        val cloud = RunnerPage.workspacesOnRunner("cloud", workspaces)
        assertEquals(listOf("shared"), cloud.map { it.text("id") })
        assertEquals("/srv/attached", RunnerPage.workspaceLine(cloud.single()))
        assertEquals(RunnerDisk(60, 100, 40), RunnerPage.runnerDisk(cloud))
        assertNull(cloud.single().obj("repoHealth"))
        assertEquals(workspaces, RunnerPage.workspacesOnRunner("hpc", workspaces))
        assertEquals(emptyList<JsonObject>(), RunnerPage.workspacesOnRunner("mac", workspaces))
    }

    /** machines-list-quiet-attention: red only for a machine nothing can run on; an engine signed out beside others that still run is
     * amber in the list (OrbitKit RunnerPageFormatTests.testTheListLineIsRedOnlyWhenNothingCanRun). */
    @Test fun theListLineIsRedOnlyWhenNothingCanRun() {
        val nowMs = java.time.Instant.parse("2026-10-07T09:00:00.000Z").toEpochMilli()
        fun runner(engines: String) = Json.parseToJsonElement("""{"id":"r1","name":"wikova","online":true,"version":"0.1.219",
            "lastHeartbeatAt":"2026-10-07T08:59:50.000Z","maxConcurrent":12,"activeSessions":4,"engines":[$engines]}""").jsonObject
        val onClaude = listOf(Json.parseToJsonElement("""{"id":"w1","name":"orbit","runnerId":"r1","lastProvider":"claude"}""").jsonObject)
        val claudeOut = runner("""{"engine":"claude","installed":true,"auth":"no"},{"engine":"kimi","installed":true,"auth":"yes"}""")
        val some = RunnerPage.attention(claudeOut, onClaude, nowMs, "0.1.197")
        assertEquals("engineSignedOut", some.first().kind)
        assertEquals("bad", some.first().tone) // the machine's own page keeps it red
        assertEquals("warn", RunnerPage.listTone(some))

        val allOut = runner("""{"engine":"claude","installed":true,"auth":"no"},{"engine":"kimi","installed":true,"auth":"no"}""")
        val none = RunnerPage.attention(allOut, emptyList(), nowMs, "0.1.197")
        assertTrue(none.any { it.kind == "noCliSignedIn" })
        assertEquals("bad", RunnerPage.listTone(none))
    }

    /** GET /runners says `managed` on the managed runner's row, so it is Orbit Cloud with no managed status read yet (or one that
     * failed) — the drawer's Set up row included, never its stored name `orbit-cloud`; the owner's name still wins, and a row marked
     * false keeps its own name. */
    @Test fun theRowsManagedFlagMakesItOrbitCloudWithNoManagedStatus() {
        val id = "0199a0c4-7a1e-7c3e-9d4f-2a6b8c0d1e99"
        fun row(name: String, managed: Boolean?, displayName: String? = null, rowId: String = id) = buildJsonObject {
            put("id", rowId); put("name", name); put("online", true); put("lastHeartbeatAt", java.time.Instant.now().toString())
            displayName?.let { put("displayName", it) }; managed?.let { put("managed", it) }
        }
        val flagged = row("orbit-cloud", true)
        assertTrue(RunnerPage.isManaged(flagged, managedRunnerId = null))
        assertEquals("Orbit Cloud", RunnerPage.displayName(flagged, managedRunnerId = null))
        assertEquals("Orbit Cloud", RunnerPage.nameOf(id, "orbit-cloud", null, managedRunnerId = null, managed = true))
        assertEquals("Team cloud", RunnerPage.displayName(row("orbit-cloud", true, "Team cloud"), managedRunnerId = null))
        assertEquals("Team cloud", RunnerPage.nameOf(id, "orbit-cloud", "Team cloud", managedRunnerId = null, managed = true))
        val other = row("build-box", false, rowId = "0199a0c4-7a1e-7c3e-9d4f-2a6b8c0d1e10")
        assertFalse(RunnerPage.isManaged(other, managedRunnerId = null))
        assertEquals("build-box", RunnerPage.displayName(other, managedRunnerId = null))
        // An older server sends no flag: the managed status's runnerId still decides.
        assertEquals("orbit-cloud", RunnerPage.displayName(row("orbit-cloud", null), managedRunnerId = null))
        assertEquals("Orbit Cloud", RunnerPage.displayName(row("orbit-cloud", null), managedRunnerId = id))
        // The drawer's Set up rows, with the runner list in and no managed status.
        val previous = io.orbitd.android.composer.ManagedRunnerIdentity.runnerId
        io.orbitd.android.composer.ManagedRunnerIdentity.runnerId = null
        try {
            val setUp = io.orbitd.android.composer.MachineSetup.machinesToSetUp(listOf(other, flagged), emptyList(), managedStatus = null)
            assertEquals(listOf("Orbit Cloud", "build-box"), setUp.map { it.name })
        } finally {
            io.orbitd.android.composer.ManagedRunnerIdentity.runnerId = previous
        }
    }

    @Test fun osReadsTheReportedCapabilityAndNothingWithoutOne() {
        fun row(vararg capabilities: String) = buildJsonObject { put("capabilities", JsonArray(capabilities.map { JsonPrimitive(it) })) }
        assertEquals("linux", RunnerPage.os(row("session-worktree-ops-v1", "os:linux")))
        assertEquals("darwin", RunnerPage.os(row("os:darwin")))
        assertNull(RunnerPage.os(row("provider:dsh")))
        assertNull(RunnerPage.os(buildJsonObject { put("id", "r1") }))
    }

    @Test fun managedRunnerFirstKeepsTheOtherMachinesInServerOrder() {
        fun row(id: String, managed: Boolean? = null) = buildJsonObject {
            put("id", id)
            managed?.let { put("managed", it) }
        }
        val first = row("b", false)
        val second = row("a")
        val id = "0199a0c4-7a1e-7c3e-9d4f-2a6b8c0d1e99"
        val flagged = row(id, true)
        val legacy = row(id)
        assertEquals(listOf(flagged, first, second), RunnerPage.managedRunnerFirst(listOf(first, flagged, second), null))
        val runners = listOf(first, second, legacy)
        assertEquals(listOf(legacy, first, second), RunnerPage.managedRunnerFirst(runners, id))
        assertEquals(runners, RunnerPage.managedRunnerFirst(runners, null))
    }

    /** The account's managed runner is Orbit Cloud — told by the managed status's runnerId, never by its stored name — unless its owner
     * named it; its version line is its release or that Orbit keeps it up to date, and it is never told its updates are turned off. */
    @Test fun theManagedRunnerIsOrbitCloudWithAReadableVersionAndNoUpdatesOffCard() {
        val id = "0199a0c4-7a1e-7c3e-9d4f-2a6b8c0d1e99"
        fun runner(name: String, displayName: String? = null, version: String = "managed-95884b154feb3d4e2a575fb012c4185b20c282ac") = buildJsonObject {
            put("id", id); put("name", name); displayName?.let { put("displayName", it) }; put("version", version)
        }
        assertEquals("Orbit Cloud", RunnerPage.displayName(runner("orbit-cloud"), managedRunnerId = id))
        // By id, not by name: any stored name is Orbit Cloud, and orbit-cloud on a runner that isn't the account's stays as it is.
        assertEquals("Orbit Cloud", RunnerPage.displayName(runner("some-pod"), managedRunnerId = id))
        assertEquals("orbit-cloud", RunnerPage.displayName(runner("orbit-cloud"), managedRunnerId = null))
        assertEquals("orbit-cloud", RunnerPage.displayName(runner("orbit-cloud"), managedRunnerId = "0199a0c4-0000-7c3e-9d4f-2a6b8c0d1e99"))
        assertEquals("Lab pod", RunnerPage.displayName(runner("orbit-cloud", "Lab pod"), managedRunnerId = id))
        assertEquals("Orbit Cloud", RunnerPage.nameOf(id, "orbit-cloud", null, managedRunnerId = id))
        assertEquals("orbit-cloud", RunnerPage.nameOf(id, "orbit-cloud", " ", managedRunnerId = null))

        // The head's line and About's Version: never the image hash.
        assertEquals("Kept up to date by Orbit", RunnerPage.hostLine(runner("orbit-cloud"), managed = true))
        assertEquals("Kept up to date by Orbit", RunnerPage.versionValue(runner("orbit-cloud"), "0.1.197", managed = true))
        assertEquals("v0.1.190", RunnerPage.hostLine(runner("orbit-cloud", version = "0.1.190"), managed = true))
        assertEquals("0.1.190 · Orbit moves it to each new build.", RunnerPage.versionValue(runner("orbit-cloud", version = "0.1.190"), "0.1.197", managed = true))
        assertFalse(RunnerPage.hostLine(runner("orbit-cloud"), managed = true).contains("managed-"))

        // The head's line leads with the country its IP is in, once a check has decided one; the words are OrbitKit's.
        fun located(viaProxy: Boolean) = buildJsonObject {
            put("id", id); put("name", "orbit-cloud"); put("version", "0.1.190")
            put("region", buildJsonObject { put("verdict", "allowed"); put("country", "JP"); put("name", "Japan"); put("viaProxy", viaProxy); put("checkedAt", "2026-09-28T11:57:00Z") })
        }
        assertEquals("📍 Japan · v0.1.190", RunnerPage.headLine(located(false), managed = true))
        assertEquals("📍 Japan (via proxy) · v0.1.190", RunnerPage.headLine(located(true), managed = true))
        assertEquals("v0.1.190", RunnerPage.headLine(runner("orbit-cloud", version = "0.1.190"), managed = true))
        val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }.first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }
        val swift = File(root, "src/macos/OrbitKit/Sources/OrbitKit/App/RunnerPageCopy.swift").readText()
        assertTrue(swift.contains("OrbitL10n.Settings.runnerLocation"))
        assertTrue(swift.contains("OrbitL10n.Settings.runnerLocationViaProxy"))

        // ORBIT_NO_SELFUPDATE and behind: no card on the managed runner, the card unchanged on a self-hosted one.
        val behind = case("selfUpdate disabledByEnv and behind")
        assertEquals(listOf("Updates are turned off"), items(behind).map { it.title })
        assertEquals(emptyList<AttentionItem>(), items(JsonObject(behind + ("managed" to JsonPrimitive(true)))))
    }

    // OrbitKit RunnerSelfUpdateTests: what the case file can't carry about the selfUpdate machines.
    private fun case(prefix: String) = cases.single { it.text("name").startsWith(prefix) }["input"]!!.jsonObject
    /** That case with its runner's report replaced; null takes it out, as an older runner sends it. */
    private fun reporting(prefix: String, report: JsonObject?): JsonObject {
        val input = case(prefix)
        val runner = input["runner"]!!.jsonObject
        return JsonObject(input + ("runner" to JsonObject(if (report == null) runner - "selfUpdate" else runner + ("selfUpdate" to report))))
    }
    private fun report(state: String, reason: String? = null) = buildJsonObject { put("state", state); reason?.let { put("reason", it) } }
    private fun card(input: JsonObject) = items(input).single { it.kind != "offline" }
    private fun runnerOf(input: JsonObject) = input["runner"]!!.jsonObject

    @Test fun eachSelfUpdateStateSaysWhatOrbitKitSays() {
        val behind = "still on 0.1.190, latest is 0.1.197"
        // sudo runs the binary by its path in that folder: it looks a bare `orbit` up only on its secure_path.
        val folder = card(case("selfUpdate dirNotWritable and behind"))
        assertEquals("It can’t write to /usr/local/bin, so it can’t replace its own binary — $behind. On that machine, run " +
            "sudo /usr/local/bin/orbit upgrade once; after that it updates itself.", folder.detail)
        assertEquals(AttentionAction("copyCommand", command = "sudo /usr/local/bin/orbit upgrade"), folder.action)
        // An account's own copy, by its path the same way.
        val own = buildJsonObject { put("state", "dirNotWritable"); put("installDir", "/home/lab/.orbit/bin") }
        assertEquals(AttentionAction("copyCommand", command = "sudo /home/lab/.orbit/bin/orbit upgrade"),
            card(reporting("selfUpdate dirNotWritable and behind", own)).action)
        // A runner that didn't say which folder: the command as it always was.
        assertEquals("It can’t write to its install folder, so it can’t replace its own binary — $behind. On that machine, run sudo orbit upgrade " +
            "once; after that it updates itself.", card(reporting("selfUpdate dirNotWritable and behind", report("dirNotWritable"))).detail)

        val off = card(case("selfUpdate disabledByEnv and behind"))
        assertEquals("ORBIT_NO_SELFUPDATE is set, so it doesn’t update itself — $behind. To turn them back on, remove ORBIT_NO_SELFUPDATE from the " +
            "runner’s environment and restart it — on a Mac, opening the latest Orbit app does this.", off.detail)
        assertNull(off.action)
        fun offBecause(reason: String?) = card(reporting("selfUpdate disabledByEnv and behind", report("disabledByEnv", reason))).detail
        assertEquals("Development build, so it doesn’t update itself — $behind.", offBecause("development build"))
        assertEquals("Its updater is switched off, so it doesn’t update itself — $behind.", offBecause(null))

        val failed = card(case("selfUpdate failed and behind"))
        assertEquals("Installing 0.1.197: sha256 mismatch for orbit-linux-amd64.gz. Still on 0.1.190, latest is 0.1.197. It retries every 10 min — " +
            "Update Runner Now tries again right away.", failed.detail)
        assertEquals(AttentionAction("updateRunner"), failed.action)
        fun failedBecause(reason: String?) = card(reporting("selfUpdate failed and behind", report("failed", reason))).detail
        assertEquals("Cannot read the release to install: 502 Bad Gateway. Still on 0.1.190, latest is 0.1.197. It retries every 10 min — " +
            "Update Runner Now tries again right away.", failedBecause("cannot read the release to install: 502 Bad Gateway."))
        assertEquals("Its last update didn’t go through. Still on 0.1.190, latest is 0.1.197. It retries every 10 min — " +
            "Update Runner Now tries again right away.", failedBecause(null))

        // A runner that reports nothing keeps the card it always had; a root one still gets none.
        for (old in listOf(card(reporting("selfUpdate dirNotWritable and behind", null)), card(case("selfUpdate null")))) {
            assertEquals("Can’t update itself", old.title)
            assertEquals(AttentionAction("copyCommand", command = "sudo orbit upgrade"), old.action)
        }
        assertEquals(emptyList<AttentionItem>(), items(reporting("selfUpdate failed and behind", null)))
    }

    @Test fun updateRunnerNowAndAboutFollowTheReport() {
        fun can(prefix: String) = case(prefix).let { RunnerPage.canUpdateNow(runnerOf(it), it["nowMs"]!!.jsonPrimitive.long) }
        assertEquals(listOf(true, true, true, true, false, false, false, false),
            listOf("selfUpdate failed and behind", "selfUpdate enabled and behind", "selfUpdate waitingForIdle and behind", "selfUpdate heldByRollout and behind",
                "selfUpdate dirNotWritable and behind", "selfUpdate disabledByEnv and behind", "selfUpdate failed while offline", "selfUpdate null").map(::can))
        val failed = reporting("selfUpdate failed and behind", null)
        assertFalse("a runner too old to report it", RunnerPage.canUpdateNow(runnerOf(failed), failed["nowMs"]!!.jsonPrimitive.long))

        fun version(prefix: String) = RunnerPage.versionValue(runnerOf(case(prefix)), "0.1.197")
        assertEquals("0.1.190 · 0.1.197 installs when no turn is running", version("selfUpdate waitingForIdle and behind"))
        assertEquals("0.1.190 · 0.1.197 installs when no turn is running", version("selfUpdate enabled and behind"))
        assertEquals("0.1.190 · 0.1.197 not rolled out to it yet", version("selfUpdate heldByRollout and behind"))
        assertEquals("0.1.190", version("selfUpdate failed and behind"))
        assertEquals("0.1.197 · Latest", version("selfUpdate dirNotWritable on the latest release"))
        assertEquals("0.1.190", version("selfUpdate null"))
        assertEquals("0.1.190 · 0.1.197 installs when no turn is running", RunnerPage.versionValue(runnerOf(failed), "0.1.197"))

        val shanghai = ZoneId.of("Asia/Shanghai")
        assertEquals("Updated from 0.1.189 · Sep 20, 4:00 PM", RunnerPage.lastUpdate(runnerOf(case("selfUpdate enabled and behind")), shanghai))
        assertNull(RunnerPage.lastUpdate(runnerOf(case("selfUpdate heldByRollout and behind")), shanghai))
        assertNull(RunnerPage.lastUpdate(runnerOf(case("selfUpdate null")), shanghai))
        val movedByHand = JsonObject(runnerOf(case("selfUpdate enabled and behind")) + ("version" to JsonPrimitive("0.1.191")))
        assertNull("another version since, by hand", RunnerPage.lastUpdate(movedByHand, shanghai))
        assertEquals("0.1.190" to "0.1.197 installs when no turn is running",
            RunnerPage.versionParts(runnerOf(case("selfUpdate enabled and behind")), "0.1.197"))
    }

    @Test fun workspacesListThoseWithSomethingRunningFirstThenByName() {
        fun row(id: String, name: String) = JsonObject(mapOf("id" to JsonPrimitive(id), "name" to JsonPrimitive(name)))
        fun count(id: String, running: Int) = JsonObject(mapOf("workspaceId" to JsonPrimitive(id), "running" to JsonPrimitive(running)))
        assertEquals(listOf("alpha", "zeta", "Beta", "gamma"), RunnerPage.listedWorkspaces(
            listOf(row("1", "gamma"), row("2", "zeta"), row("3", "Beta"), row("4", "alpha")), listOf(count("2", 14), count("4", 1))).map { it.text("name") })
    }

    @Test fun detailsActionsAndOfflineWaitMatchOrbitKit() {
        val wikova = items(input("real wikova: Claude weekly 98% and a 95% full disk"))
        assertEquals("wikova-develop runs on this machine’s Claude login — its sessions pause if the limit runs out.", wikova[0].detail)
        assertEquals("2026-10-02T03:59:59Z", wikova[0].resetsAt)
        assertEquals("9.4 GB free of 197 GB. No reserve is set, so task runs keep landing here until the disk fills.", wikova[1].detail)
        val mac = items(input("real longdeMac-mini.local: offline 14 days and can’t update itself; its failing Claude update is not raised while offline"))
        assertEquals("Start the runner on that machine — it reconnects within 30 seconds.", mac[0].detail)
        assertEquals("It runs as a regular user, so it can’t replace its own binary — still on 0.1.155, latest is 0.1.197. On that machine, run sudo orbit upgrade.", mac[1].detail)
        assertEquals(AttentionAction("copyCommand", command = "sudo orbit upgrade"), mac[1].action)
        val offline = input("offline for 5 hours")
        fun waiting(sessions: Int) = items(JsonObject(offline + ("runner" to JsonObject(offline["runner"]!!.jsonObject + ("activeSessions" to JsonPrimitive(sessions)))))).first().detail
        assertEquals("Its 1 session waits until it checks in again. Start the runner on that machine — it reconnects within 30 seconds.", waiting(1))
        assertEquals("Its 3 sessions wait until it checks in again. Start the runner on that machine — it reconnects within 30 seconds.", waiting(3))
        val quota = items(input("all Claude accounts near their limits: the account with most room supplies its own fullest window")).first()
        assertEquals("2026-09-29T03:00:00Z", quota.resetsAt)
        assertEquals("Resets Tue, Sep 29 at 3:00 AM. ${quota.detail}", RunnerPage.attentionDetail(quota, 0L, ZoneId.of("UTC")))
    }

    /** Max Concurrent's use: the slots taken of it — none while offline, when the count is stale. */
    @Test fun runningIsTheSlotsTakenWhileOnline() {
        fun runner(online: Boolean) = buildJsonObject { put("online", online); put("maxConcurrent", 12); put("activeSessions", 4) }
        assertEquals(4 to 12, RunnerPage.slots(runner(true), System.currentTimeMillis()))
        assertEquals("4 of 12 running", RunnerCopy.runningOf(4, 12))
        assertEquals(null, RunnerPage.slots(runner(false), System.currentTimeMillis()))
    }

    @Test fun queuedCapacityAndLandingJobsAreParsedAndClamped() {
        val now = System.currentTimeMillis()
        fun runner(active: Int, queued: Int, jobs: String = "null") = Json.parseToJsonElement("""{"online":true,"maxConcurrent":8,
            "activeSessions":$active,"queuedSessions":$queued,"hasActiveWork":true,"integrationJobs":$jobs}""").jsonObject
        val partial = RunnerPage.capacity(runner(2, 3, """{"running":1,"queued":2,"maxConcurrent":4}"""), now)!!
        assertEquals(.25f, partial.runFraction)
        assertEquals(.375f, partial.queuedFraction)
        assertTrue(partial.hasActiveWork)
        assertEquals(RunnerPage.LandingJobs(1, 2, 4, false), partial.landingJobs)
        assertEquals(1f, RunnerPage.capacity(runner(8, 90, """{"running":4,"queued":0,"maxConcurrent":4}"""), now)!!.runFraction)
        assertEquals(0f, RunnerPage.capacity(runner(8, 90), now)!!.queuedFraction)
        assertEquals(RunnerPage.LandingJobs(4, 0, 4, true), RunnerPage.capacity(runner(0, 0,
            """{"running":4,"queued":0,"maxConcurrent":4}"""), now)!!.landingJobs)
        assertNull(RunnerPage.capacity(runner(0, 0), now)!!.landingJobs)
        assertNull(RunnerPage.capacity(JsonObject(runner(0, 4).toMutableMap().apply { put("online", JsonPrimitive(false)) }), now))
        assertEquals("4 queued", RunnerCopy.queuedCount(4))
        assertEquals("2 running · 4 queued", RunnerCopy.dialogStatus(2, 4))
        assertEquals("2 running", RunnerCopy.dialogStatus(2, 0))
    }

    @Test fun everyHoldReasonMatchesAndIsSuppressedAtCapacity() {
        val reasons = mapOf(
            "runner_memory_low" to RunnerCopy.HOLD_MEMORY_LOW, "disk_below_floor" to RunnerCopy.HOLD_DISK_LOW,
            "runner_updating" to RunnerCopy.HOLD_UPDATING, "runner_stopping" to RunnerCopy.HOLD_STOPPING,
            "checkout_busy" to RunnerCopy.HOLD_CHECKOUT_BUSY, "limit_held" to RunnerCopy.HOLD_LIMIT_HELD,
            "runner_at_capacity" to RunnerCopy.HOLD_AT_CAPACITY)
        for ((reason, expected) in reasons) {
            fun runner(active: Int) = buildJsonObject {
                put("online", true); put("maxConcurrent", 8); put("activeSessions", active); put("queuedSessions", 1); put("queuedHoldReason", reason)
            }
            assertEquals(reason, expected, RunnerPage.capacity(runner(2), System.currentTimeMillis())?.holdNote)
            assertNull(reason, RunnerPage.capacity(runner(8), System.currentTimeMillis())?.holdNote)
        }
    }

    @Test fun queuedCapacityCopyMatchesRunnerCopyTs() {
        val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .first { File(it, "src/web/src/lib/runnerCopy.ts").isFile }
        val ts = File(root, "src/web/src/lib/runnerCopy.ts").readText()
        val keys = listOf(
            "runnerLandingJobs", "runnerQueuedCount",
            "runnerHoldMemoryLow", "runnerHoldDiskLow", "runnerHoldUpdating",
            "runnerHoldStopping", "runnerHoldCheckoutBusy", "runnerHoldLimitHeld", "runnerHoldAtCapacity",
        )
        for (key in keys) {
            assertTrue("runnerCopy.ts missing settings.$key", ts.contains("settings.$key"))
        }
        val zh = io.orbitd.android.core.i18n.OrbitL10n(io.orbitd.android.core.i18n.UiLanguage.ZH_HANS)
        assertTrue(RunnerCopy.queuedCount(4, zh) != RunnerCopy.queuedCount(4))
        val held = buildJsonObject {
            put("online", true); put("maxConcurrent", 8); put("activeSessions", 2); put("queuedSessions", 1); put("queuedHoldReason", "runner_memory_low")
        }
        assertTrue(RunnerPage.capacity(held, System.currentTimeMillis(), zh)?.holdNote != RunnerCopy.HOLD_MEMORY_LOW)
    }

    /** OrbitKit testAMachineWithNoCodingCLISignedInNamesItsCLIsAndSignsInTheFirst (rule 10 of docs/mocks/first-workspace-in-conversation/04):
     * one item, naming every CLI installed there by its own name, in the engines' order, and signing in the first. When it is raised is
     * the case file's, above. */
    @Test fun aMachineWithNoCodingCliSignedInNamesItsClisAndSignsInTheFirst() {
        val item = items(input("no CLI signed in and no workspace: one item, signing in the first CLI (orbit@austin)")).single()
        assertEquals("Nothing can run on this machine until one is. Claude Code and Codex are installed here.", item.detail)
        assertEquals(AttentionAction("signIn", engine = "claude"), item.action)
        assertEquals("Nothing can run on this machine until one is. Codex is installed here.", RunnerPage.noCliSignedInDetail(listOf("codex")))
        assertEquals("Nothing can run on this machine until one is. Claude Code, Kimi Code and Antigravity are installed here.",
            RunnerPage.noCliSignedInDetail(listOf("claude", "kimi", "antigravity")))
        assertEquals("Nothing can run on this machine until one is. Claude Code, Codex, Kimi Code, Antigravity, Cursor CLI and Grok Build are installed here.",
            RunnerPage.noCliSignedInDetail(RunnerPage.loginEngines))

        fun runner(engines: String) = Json.parseToJsonElement("""{"id":"r","name":"lab","engines":$engines}""").jsonObject
        fun workspace(provider: String?) = buildJsonObject { put("id", "w"); put("name", "orbit"); provider?.let { put("lastProvider", it) } }
        // Listed and signed in by the engines' order, whatever order the runner reports them in.
        val reported = runner("""[{"engine":"cursor","installed":true,"auth":"no"},{"engine":"kimi","installed":true,"auth":"no"},
            {"engine":"codex","installed":true,"auth":"no"},{"engine":"opencode","installed":true,"auth":"unknown"},
            {"engine":"claude","installed":false,"auth":"no"}]""")
        assertEquals(listOf("codex", "kimi", "cursor"), RunnerPage.noCliSignedIn(reported, emptyList()))
        // Not while one is signed in or unknown, nor where none is installed.
        assertNull(RunnerPage.noCliSignedIn(runner("""[{"engine":"claude","installed":true,"auth":"no"},{"engine":"codex","installed":true,"auth":"unknown"}]"""), emptyList()))
        assertNull(RunnerPage.noCliSignedIn(runner("[]"), emptyList()))
        assertNull(RunnerPage.noCliSignedIn(runner("null"), emptyList()))
        // A workspace on a key or a pool runs with nothing signed in; one on a login, or not run yet, is no key.
        val claudeOut = runner("""[{"engine":"claude","installed":true,"auth":"no"}]""")
        for (provider in listOf("deepseek", "anthropic-2", "local-vllm", "dsh", "opencode")) {
            assertNull(provider, RunnerPage.noCliSignedIn(claudeOut, listOf(workspace(provider))))
        }
        for (provider in listOf("claude", "codex", "kimi", "antigravity", "cursor", "", "  ", null)) {
            assertEquals("$provider", listOf("claude"), RunnerPage.noCliSignedIn(claudeOut, listOf(workspace(provider))))
        }
    }

    /** The new sentences share catalog keys with OrbitKit's RunnerPageCopy (itself held to web runnerCopy.ts). */
    @Test fun theNoCliSentencesAreIosOwn() {
        val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
            .first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }
        val swift = File(root, "src/macos/OrbitKit/Sources/OrbitKit/App/RunnerPageCopy.swift").readText()
        val kt = File(root, "src/android/app/src/main/kotlin/io/orbitd/android/management/RunnerPage.kt").readText()
        for (key in listOf(
            "attentionNoCliSignedInShort",
            "attentionNoCliSignedIn",
            "runnerNamesComma",
            "attentionNoCliSignedInDetail",
            "attentionNoCliSignedInDetailMany",
            "runnerNamesTwo",
            "runnerVersionInstallsWhenQuiet",
            "runnerUpdateAvailableBodyQuiet",
        )) {
            assertTrue("RunnerPageCopy.swift missing OrbitL10n.Settings.$key", swift.contains("OrbitL10n.Settings.$key"))
            assertTrue("RunnerPage.kt missing Settings.$key", kt.contains("Settings.$key"))
        }

        val teamConstants = mapOf("RUNNER_TEAMS" to RunnerCopy.TEAMS, "RUNNER_TEAM_ADD" to RunnerCopy.TEAM_ADD, "RUNNER_TEAM_SAVE" to RunnerCopy.TEAM_SAVE,
            "RUNNER_TEAM_TAKE_BACK" to RunnerCopy.TEAM_TAKE_BACK)
        for ((name, said) in teamConstants) {
            assertTrue("RunnerPageCopy.$name is not \"$said\"", Regex("static let $name =\\s*\"${Regex.escape(said)}\"").containsMatchIn(swift))
        }
        val teamTitle = RunnerCopy.teamAddTitle("\\(team)")
        val body = Regex("static func runnerTeamAddTitle\\(team: String\\) -> String \\{\\s*\"((?:[^\"\\\\]|\\\\.)*)\"\\s*\\}").find(swift)?.groupValues?.get(1)
        assertEquals("runnerTeamAddTitle(team: String)", teamTitle, body)
        assertEquals("No coding CLI signed in", RunnerCopy.NO_CLI_SIGNED_IN_SHORT)
        assertEquals("No coding CLI is signed in", RunnerCopy.NO_CLI_SIGNED_IN)
        assertEquals(", ", RunnerCopy.NAMES_COMMA)
    }

    /** The Claude region check's item (docs/claude-region-check-contract.md): what the case file cannot carry — its detail and its
     * action — as the web spec and OrbitKit's ClaudeRegionCopyParityTests say it. */
    @Test fun aMachineBlockedForTheClaudeRegionSaysWhereAndOffersCheckAgain() {
        val found = items(input("Claude region blocked: Claude Code can’t use Anthropic here, with Check again"))
        assertEquals(1, found.size)
        val item = found.single()
        assertEquals("claudeRegionUnsupported", item.kind)
        assertEquals("Claude Code can’t use Anthropic here", item.title)
        assertEquals("Anthropic doesn’t offer Claude in mainland China.", item.detail)
        assertEquals(AttentionAction("checkRegion"), item.action)
        // A signed-out Claude Code there is no CLI to sign in; without the region it is, as before.
        val lone = input("Claude region blocked, Claude the only CLI and signed out: the region, not no CLI signed in")
        assertNull(RunnerPage.noCliSignedIn(lone["runner"]!!.jsonObject, lone.list("workspaces")))
        val noRegion = JsonObject(lone["runner"]!!.jsonObject - "region")
        assertEquals(listOf("claude"), RunnerPage.noCliSignedIn(noRegion, lone.list("workspaces")))
    }

    @Test fun pageFormatsVersionsCapacityAccountsAndCodes() {
        assertTrue(RunnerPage.compareRunnerVersions("0.1.99", "0.1.100") < 0)
        assertEquals("0.1.197", RunnerPage.latestRunnerVersion("0.1.155", listOf("0.1.197", null, "0.1.9")))
        assertEquals("2.1.284", RunnerPage.engineVersion("2.1.284 (Claude Code)"))
        assertEquals("0.158.0", RunnerPage.engineVersion("codex-cli 0.158.0"))
        assertEquals("Off", RunnerPage.keepFreeLabel(0))
        assertEquals(listOf("Off", "10 GB", "20 GB", "50 GB", "15 GB"), RunnerPage.keepFreeChoices(15_360).map { it.second })
        assertEquals("ABCDE-FGH23", RunnerPage.deviceCode("abcde fgh23"))
        assertNull(RunnerPage.deviceCode("abcde-fgh2"))
        assertEquals("~/orbit", RunnerPage.tildePath("/root/orbit"))
        assertEquals("~/src/app", RunnerPage.tildePath("/home/dev/src/app"))
        assertEquals("/srv/app", RunnerPage.tildePath("/srv/app"))
        assertEquals("https://one.example:8443", RunnerPage.origin("https://one.example:8443/orbit/"))
        val accounts = listOf(buildJsonObject { put("id", "default"); put("auth", "yes") },
            buildJsonObject { put("id", "1fda3f43"); put("auth", "no"); put("name", "Work") })
        assertEquals("Account 3", RunnerPage.defaultAccountName(accounts))
        val health = buildJsonObject { put("engine", "claude"); put("installed", true); put("auth", "yes"); put("accounts", JsonArray(accounts)) }
        assertEquals(RunnerCopy.SIGNED_OUT to "warn", RunnerPage.engineStatus(health))
        assertTrue(RunnerPage.needsSignIn(health))
        assertEquals(listOf("Default", "Work"), RunnerPage.accountLines(health).map { it.name })
        assertEquals("1fda3f43", RunnerPage.accountLines(health)[1].signInAccount)
        val single = buildJsonObject { put("engine", "kimi"); put("installed", true); put("auth", "yes") }
        assertNull(RunnerPage.accountLines(single).single().signInAccount)
        assertTrue(RunnerPage.engineUpdateInFlight(buildJsonObject { put("mode", "update"); put("status", "installing") }))
        assertEquals(listOf(RunnerPage.UpdateRelayLine("Nothing to update.")),
            RunnerPage.updateRelayLines(buildJsonObject { put("mode", "update"); put("status", "done") }))
    }

    @Test fun updateEnginesNowListsOnlyWhatNeedsSomeoneAsIosDoes() {
        fun run(vararg lines: String) = buildJsonObject {
            put("mode", "update"); put("status", "failed"); put("message", lines.joinToString("\n"))
        }
        assertEquals(listOf(RunnerPage.UpdateRelayLine("Nothing here needs your attention.")), RunnerPage.updateRelayLines(run(
            "Claude Code updated 2.1.284 → 2.1.290",
            "Codex — 5 sessions running, it'll update once they finish",
            "Kimi Code — updater finished, but its version couldn't be read",
        )))
        assertEquals(listOf(
            RunnerPage.UpdateRelayLine("OpenCode — update timed out after 5m0s", failed = true),
            RunnerPage.UpdateRelayLine("Antigravity — installed but does not run: signal: killed", failed = true),
            RunnerPage.UpdateRelayLine("Gemini — owned by another user, left alone"),
            RunnerPage.UpdateRelayLine("Cursor CLI — update failed: npm error code EACCES", failed = true),
        ), RunnerPage.updateRelayLines(run(
            "Claude Code — already up to date (2.1.323)",
            "OpenCode — update timed out after 5m0s",
            "Antigravity — installed but does not run: signal: killed",
            "Gemini — owned by another user, left alone",
            "Cursor CLI — update failed: npm error code EACCES",
            "DeepSeek Harness — fixed supported version 0.2.0-rc.2",
        )))
        assertTrue(RunnerPage.updateRelayLines(buildJsonObject { put("mode", "install"); put("status", "pending") }).isEmpty())
    }

    @Test fun theWindowsTabOffersThePowerShellCommandAndNamesGitForWindows() {
        assertEquals("irm https://orbitd.io/install.ps1 | iex", RunnerPage.installCommand("Windows", "https://orbitd.io"))
        assertEquals("curl -fsSL https://orbitd.io/install.sh | bash", RunnerPage.installCommand("Linux", "https://orbitd.io"))
        assertEquals("Run this in PowerShell. It needs Git for Windows, and offers to install it if it is missing.", RunnerCopy.WINDOWS_NOTE)
    }

    @Test fun usageRowsLabelWindowsAsIosDoes() {
        val claude = buildJsonObject {
            put("fiveHour", buildJsonObject { put("utilization", 89.6) })
            put("sevenDay", buildJsonObject { put("utilization", 98) })
        }
        assertEquals(listOf("5-hour limit" to 90, "Weekly · all models" to 98), usageRows(claude).map { it.label to it.percent })
        assertFalse(usageRows(claude).first().nearLimit)
        val codex = buildJsonObject {
            put("provider", "codex")
            put("primary", buildJsonObject { put("utilization", 93); put("windowDurationMins", 300) })
            put("secondary", buildJsonObject { put("utilization", 12); put("windowDurationMins", 10080) })
            put("rateLimits", buildJsonArray {
                add(buildJsonObject { put("limitId", "codex"); put("primary", buildJsonObject { put("utilization", 93); put("windowDurationMins", 300) }) })
                add(buildJsonObject { put("limitId", "gpt-5"); put("limitName", "GPT-5"); put("primary", buildJsonObject { put("utilization", 5); put("windowDurationMins", 1440) }) })
            })
        }
        assertEquals(listOf("5h limit", "GPT-5 Daily limit"), usageRows(codex).map { it.label })
        val nested = buildJsonObject {
            put("claude", buildJsonObject { put("fiveHour", buildJsonObject { put("utilization", 1) })
                put("accounts", buildJsonObject { put("1fda3f43", buildJsonObject { put("sevenDay", buildJsonObject { put("utilization", 40) }) }) }) })
        }
        assertEquals(listOf("5-hour limit"), accountSnapshot(planUsageSnapshot(nested, "claude"), "default")!!.let(::usageRows).map { it.label })
        assertEquals(40, accountSnapshot(planUsageSnapshot(nested, "claude"), "1fda3f43")!!.let(::usageRows).single().percent)
        assertNull(planUsageSnapshot(nested, "kimi"))
        assertNull(planUsageSnapshot(nested, "opencode"))
    }

    /** A13-6: rebuilding the flat snapshot without `accounts` left every added account "No quota reported" while Default read. */
    @Test fun aFlatPayloadKeepsEveryAddedAccountsOwnQuota() {
        val now = java.time.Instant.parse("2026-10-06T22:00:00Z").toEpochMilli()
        assertEquals(listOf(0, 41), RunnerPage.accountWindows(hpcRunner, "claude", "1e84046c", now).map { it.percent })
        assertEquals(listOf(0, 0), RunnerPage.accountWindows(hpcRunner, "claude", "44bf2acd", now).map { it.percent })
        assertEquals("Default's are the flat payload's own windows, not an added account's", listOf(84, 77),
            RunnerPage.accountWindows(hpcRunner, "claude", "default", now).map { it.percent })
        assertEquals("a flat Claude payload is no Codex snapshot", emptyList<UsageRow>(), RunnerPage.accountWindows(hpcRunner, "codex", "1e84046c", now))
    }

    /** A13-5: one window per Engines row — the one that stops that login first — and every window on the engine page; with two
     * accounts, the window of the one a new session starts on. Times are the clock's, as the page's are. */
    @Test fun anEngineRowCarriesOneWindowEvenWithSeveralAccounts() {
        val now = java.time.Instant.now()
        fun at(hours: Long) = now.plusSeconds(hours * 3600).toString()
        val runner = Json.parseToJsonElement("""{"id":"r","name":"wikova","online":true,"lastHeartbeatAt":"$now",
            "engines":[{"engine":"claude","installed":true,"auth":"yes"},
              {"engine":"codex","installed":true,"auth":"yes","accounts":[{"id":"default","auth":"yes"},{"id":"1fda3f43","name":"Work","auth":"yes"}]}],
            "planUsage":{"claude":{"fiveHour":{"utilization":14,"resetsAt":"${at(2)}"},"sevenDay":{"utilization":98,"resetsAt":"${at(50)}"}},
              "codex":{"provider":"codex","primary":{"utilization":20,"windowDurationMins":300,"resetsAt":"${at(3)}"},
                "accounts":{"1fda3f43":{"provider":"codex","primary":{"utilization":91,"windowDurationMins":300,"resetsAt":"${at(1)}"}}}}}}""").jsonObject
        assertEquals(listOf("Weekly · all models" to 98), RunnerPage.engineWindows(runner, "claude").map { it.label to it.percent })
        assertEquals(listOf("5-hour limit", "Weekly · all models"), RunnerPage.accountWindows(runner, "claude", "default", now.toEpochMilli()).map { it.label })
        // Work's 5 hours are nearly spent (91%): a new session starts on Default, whose window the row carries.
        assertEquals(listOf(20), RunnerPage.engineWindows(runner, "codex").map { it.percent })
        assertEquals(listOf(91), RunnerPage.accountWindows(runner, "codex", "1fda3f43", now.toEpochMilli()).map { it.percent })
    }

    @Test fun aDraggedRowTakesTheNextPlaceOncePastHalfOfIt() {
        val heights = mapOf("a" to 100, "b" to 100, "c" to 100)
        val start = RunnerDrag("a", listOf("a", "b", "c"), 0f)
        assertEquals(listOf("a", "b", "c"), start.moved(40f, heights).order)
        start.moved(60f, heights).let { assertEquals(listOf("b", "a", "c"), it.order); assertEquals(-40f, it.offset) }
        start.moved(160f, heights).let { assertEquals(listOf("b", "c", "a"), it.order); assertEquals(-40f, it.offset) }
        RunnerDrag("c", listOf("a", "b", "c"), 0f).moved(-260f, heights).let { assertEquals(listOf("c", "a", "b"), it.order); assertEquals(-60f, it.offset) }
    }

    /** A drag on a row no longer in the order (removed meanwhile) moves nothing: it ran removeAt(-1) once past half a row. */
    @Test fun aDragOnARowNotInTheOrderMovesNothing() {
        val heights = mapOf("gone" to 100, "b" to 100, "c" to 100)
        assertEquals(listOf("b", "c"), RunnerDrag("gone", listOf("b", "c"), 0f).moved(160f, heights).order)
        assertEquals(listOf("b", "c"), RunnerDrag("gone", listOf("b", "c"), 0f).moved(-160f, heights).order)
    }

    /** DeepSeek Harness on a machine (board 1 ⑤): last among its engines, by its CLI's name, saying it uses API keys — it has no
     * sign-in, every session runs on a DeepSeek key — or why it can't run there, as the server admits it. */
    @Test fun harnessIsAnEngineThatUsesApiKeys() {
        fun runner(health: String, capabilities: String = "\"provider:dsh\"") = Json.parseToJsonElement(
            """{"id":"r","capabilities":[$capabilities],"engines":[$health,{"engine":"claude","installed":true,"auth":"yes"}]}""").jsonObject
        val ready = runner("""{"engine":"dsh","installed":true,"version":"0.2.0-rc.2","dsh":{"versionCompatible":true}}""")
        assertEquals(listOf("claude", "antigravity", "dsh"), RunnerPage.engines(ready).map { it.str("engine") })
        val harness = RunnerPage.engines(ready).last()
        assertEquals("DeepSeek Harness", RunnerPage.engineName("dsh"))
        assertEquals(RunnerCopy.USES_API_KEYS to "muted", RunnerPage.engineStatus(harness, ready))
        assertFalse("nothing to sign in", RunnerPage.needsSignIn(harness))
        fun status(health: String, capabilities: String = "\"provider:dsh\"") = runner(health, capabilities).let { r ->
            RunnerPage.engineStatus(RunnerPage.engines(r).single { it.str("engine") == "dsh" }, r)?.first }
        assertEquals("Update runner", status("""{"engine":"dsh","installed":true}""", capabilities = ""))
        assertEquals("Not supported here", status("""{"engine":"dsh","installed":false,"installationError":"DSH_PLATFORM_UNSUPPORTED: darwin"}"""))
        assertEquals("Not installed", status("""{"engine":"dsh","installed":false}"""))
        assertEquals("Unsupported version", status("""{"engine":"dsh","installed":true,"dsh":{"versionCompatible":false}}"""))
    }

    // Dismiss until the next release (web runnerEngines.test.ts / runnerAttention.cases.json's dismissal cases)

    private val dismissedCase = "Codex update warning dismissed against the release that is still the latest"
    /** The dismissal case's runner, with Codex's latest and the dismissal set as given. */
    private fun dismissal(latest: String, dismissed: String?): JsonObject {
        val input = case(dismissedCase)
        val runner = runnerOf(input)
        val engines = runner.list("engines").map { e ->
            if (e.str("engine") != "codex") e else JsonObject(e + ("update" to JsonObject(e.obj("update")!! + ("latest" to JsonPrimitive(latest)))))
        }
        val dismissals = dismissed?.let { buildJsonObject { put("codex", it) } } ?: JsonNull
        return JsonObject(input + ("runner" to JsonObject(runner + mapOf("engines" to JsonArray(engines), "engineUpdateDismissals" to dismissals))))
    }
    private fun codexUpdate(input: JsonObject) = runnerOf(input).list("engines").first { it.str("engine") == "codex" }.obj("update")

    @Test fun aWarningDismissedAgainstTheLatestGoesQuietAndANewerLatestWarnsAgain() {
        val now = case(dismissedCase)["nowMs"]!!.jsonPrimitive.long
        val still = dismissal("0.169.0", "0.169.0")
        assertEquals("quiet" to "13d behind 0.169.0 · warning dismissed", RunnerPage.updateNoteOf(codexUpdate(still), now, dismissed = "0.169.0"))
        assertEquals("0.169.0", RunnerPage.engineUpdateDismissedFor(runnerOf(still), "codex"))
        val newer = dismissal("0.170.0", "0.169.0")
        assertEquals("warn" to "13d behind 0.170.0", RunnerPage.updateNoteOf(codexUpdate(newer), now, dismissed = "0.169.0"))
        assertEquals("not dismissed", "warn" to "13d behind 0.169.0", RunnerPage.updateNoteOf(codexUpdate(still), now))
        assertEquals("an empty dismissal is none", "warn" to "13d behind 0.169.0", RunnerPage.updateNoteOf(codexUpdate(still), now, dismissed = ""))
        // A note that was not a warning is left as it is.
        val quiet = buildJsonObject { put("status", "skipped"); put("latest", "0.169.0") }
        assertEquals("quiet" to "not auto-updated", RunnerPage.updateNoteOf(quiet, now, dismissed = "0.169.0"))
        assertNull("an older server sends no dismissals", RunnerPage.engineUpdateDismissedFor(runnerOf(dismissal("0.169.0", null)), "codex"))
    }

    @Test fun aDismissedEngineRaisesNoItemNorCountsUntilTheLatestMoves() {
        val now = case(dismissedCase)["nowMs"]!!.jsonPrimitive.long
        val still = dismissal("0.169.0", "0.169.0")
        assertEquals(emptyList<AttentionItem>(), items(still))
        assertNull("the machine is not in Needs Attention", RunnerPage.listAttentionLine(items(still)))
        assertFalse(RunnerPage.offersUpdateDismiss(runnerOf(still), "codex", now))
        assertNull(RunnerPage.updateFailedLine(runnerOf(still).list("engines")[1], now, ZoneId.of("UTC"), dismissed = "0.169.0"))
        assertFalse(MachinesAndModels.summary(runnerOf(still), now).contains("not updating"))

        val newer = dismissal("0.170.0", "0.169.0")
        assertEquals(listOf("engineNotUpdating"), items(newer).map { it.kind })
        assertEquals("Codex update failed", RunnerPage.listAttentionLine(items(newer)))
        assertTrue(RunnerPage.offersUpdateDismiss(runnerOf(newer), "codex", now))
        assertEquals("1 engine not updating", MachinesAndModels.summary(runnerOf(newer), now))
        assertEquals("Dismiss until next Codex release", RunnerCopy.dismissUntilNextRelease(RunnerPage.engineName("codex")))
        assertEquals("runners/r1/engines/codex/update-warning/dismiss", RunnerPage.updateDismissPath("r1", "codex"))
    }

    // Fix with an agent (agent-fix contract; RunnerAgentFix in src/shared/src/dto.ts)

    private fun fixRunner(blocked: String? = null, fixing: String = "") = Json.parseToJsonElement("""{"id":"r1","agentFix":{
        "workspaceId":"w1","workspaceName":"orbit-dev","engine":"claude","engineName":"Claude Code",
        "blocked":${blocked?.let { """{"code":"$it","message":"Why: $it."}""" } ?: "null"},"fixing":[$fixing]}}""").jsonObject
    private fun fixingEntry(kind: String, engine: String?) =
        """{"kind":"$kind","engine":${engine?.let { "\"$it\"" } ?: "null"},"sessionId":"s1","workspaceId":"w1","workspaceName":"orbit-dev"}"""
    private fun item(kind: String, engine: String? = null) = AttentionItem(kind, "warn", kind, kind, "", engine?.let { AttentionAction("updateEngines", engine = it) })

    @Test fun agentFixDecodesFromTheRunnerAndAnOlderServerSendsNone() {
        val fix = RunnerPage.agentFixOf(fixRunner("engineSignedOut", fixingEntry("engineNotUpdating", "codex") + "," + fixingEntry("cannotSelfUpdate", null)))!!
        assertEquals(AgentFix("w1", "orbit-dev", "claude", "Claude Code", "engineSignedOut", "Why: engineSignedOut.", listOf(
            AgentFixing("engineNotUpdating", "codex", "s1", "w1", "orbit-dev"), AgentFixing("cannotSelfUpdate", null, "s1", "w1", "orbit-dev"))), fix)
        assertNull(RunnerPage.agentFixOf(buildJsonObject { put("id", "r1") }))
        assertNull(RunnerPage.agentFixOf(buildJsonObject { put("id", "r1"); put("agentFix", JsonNull) }))
        val none = Json.parseToJsonElement("""{"agentFix":{"workspaceId":null,"workspaceName":null,"engine":null,"engineName":null,
            "blocked":{"code":"noWorkspace","message":"No workspace runs on this machine yet."},"fixing":[]}}""").jsonObject
        assertEquals(AgentFix(null, null, null, null, "noWorkspace", "No workspace runs on this machine yet.", emptyList()), RunnerPage.agentFixOf(none))
    }

    // The transcript's missing-bubblewrap warning (docs/mocks/codex-sandbox-fix-with-agent).
    @Test fun theSandboxWarningOffersTheAgentThenShowsTheOneThatFinished() {
        fun runner(blocked: String? = null, fixing: String = "", handled: String = "") =
            Json.parseToJsonElement("""{"id":"r1","agentFix":{"workspaceId":"w1","workspaceName":"orbit-develop",
                "engine":"codex","engineName":"Codex","blocked":${blocked?.let { """{"code":"$it","message":"Why: $it."}""" } ?: "null"},
                "fixing":[$fixing],"handled":[$handled]}}""").jsonObject

        assertEquals(SandboxFixView.Ready("Starts a session in orbit-develop on this machine, with Codex."),
            RunnerPage.sandboxFixView(runner()))
        assertEquals(SandboxFixView.Fixing(AgentFixing("sandboxMissing", "codex", "s1", "w1", "orbit-dev")),
            RunnerPage.sandboxFixView(runner(fixing = fixingEntry("sandboxMissing", "codex"))))
        assertEquals(SandboxFixView.Handled("s2", "orbit-develop"), RunnerPage.sandboxFixView(runner(handled =
            """{"kind":"sandboxMissing","engine":"codex","sessionId":"s2","workspaceId":"w1","workspaceName":"orbit-develop","status":"SUCCEEDED"}""")))
        assertEquals(SandboxFixView.Blocked("Why: engineSignedOut. Sign in to Codex on the machine page to use this."),
            RunnerPage.sandboxFixView(runner(blocked = "engineSignedOut")))
        assertNull("an older server sends no agentFix", RunnerPage.sandboxFixView(buildJsonObject { put("id", "r1") }))
    }

    @Test fun onlyAnEngineThatWontUpdateAndARunnerThatCantUpdateItselfGetTheButton() {
        val runner = fixRunner()
        assertEquals(AgentFixView(null, true, null), RunnerPage.agentFixOnCard(runner, item("engineNotUpdating", "codex")))
        assertEquals(AgentFixView(null, true, null), RunnerPage.agentFixOnCard(runner, AttentionItem("cannotSelfUpdate", "warn", "", "", "")))
        for (kind in listOf("offline", "signedOut", "noCliSignedIn", "quota", "disk", "checkout", "claudeRegion")) {
            assertNull(kind, RunnerPage.agentFixOnCard(runner, item(kind)))
        }
        assertNull("no agentFix, no button", RunnerPage.agentFixOnCard(buildJsonObject { put("id", "r1") }, item("engineNotUpdating", "codex")))
        assertNull("offline draws nothing at all", RunnerPage.agentFixOnCard(fixRunner("offline"), item("engineNotUpdating", "codex")))
        assertEquals(AgentFixView(null, false, "Why: noWorkspace."), RunnerPage.agentFixOnCard(fixRunner("noWorkspace"), item("engineNotUpdating", "codex")))
        assertEquals("the card adds no sign-in hint", AgentFixView(null, false, "Why: engineSignedOut."),
            RunnerPage.agentFixOnCard(fixRunner("engineSignedOut"), AttentionItem("cannotSelfUpdate", "warn", "", "", "")))
    }

    @Test fun aFixingEntryOfTheSameKindAndEngineTakesTheButtonsPlace() {
        val codex = fixRunner(fixing = fixingEntry("engineNotUpdating", "codex"))
        val entry = AgentFixing("engineNotUpdating", "codex", "s1", "w1", "orbit-dev")
        assertEquals(AgentFixView(entry, false, null), RunnerPage.agentFixOnCard(codex, item("engineNotUpdating", "codex")))
        assertEquals("another engine's card still offers it", AgentFixView(null, true, null), RunnerPage.agentFixOnCard(codex, item("engineNotUpdating", "claude")))
        assertEquals("another kind's too", AgentFixView(null, true, null), RunnerPage.agentFixOnCard(codex, AttentionItem("cannotSelfUpdate", "warn", "", "", "")))
        assertEquals(AgentFixView(null, true, RunnerCopy.agentFixStarts("orbit-dev", "Claude Code")), RunnerPage.agentFixOnInstall(codex, "codex"))
        val self = fixRunner(fixing = fixingEntry("cannotSelfUpdate", null))
        assertEquals(AgentFixing("cannotSelfUpdate", null, "s1", "w1", "orbit-dev"),
            RunnerPage.agentFixOnCard(self, AttentionItem("cannotSelfUpdate", "warn", "", "", ""))?.fixing)
        val installing = fixRunner("engineSignedOut", fixingEntry("installFailed", "codex"))
        assertEquals("fixing outranks a later block", AgentFixing("installFailed", "codex", "s1", "w1", "orbit-dev"), RunnerPage.agentFixOnInstall(installing, "codex")?.fixing)
        assertEquals("An agent is fixing this in orbit-dev · ", RunnerCopy.agentFixing("orbit-dev"))
    }

    @Test fun theInstallFailedLineSaysWhereTheSessionStartsOrWhyNot() {
        assertEquals(AgentFixView(null, true, "Starts a session in orbit-dev on this machine, with Claude Code."), RunnerPage.agentFixOnInstall(fixRunner(), "codex"))
        assertEquals(AgentFixView(null, false, "Why: engineSignedOut. Sign in to Claude Code above to use this."),
            RunnerPage.agentFixOnInstall(fixRunner("engineSignedOut"), "codex"))
        assertEquals(AgentFixView(null, false, "Why: noWorkspace."), RunnerPage.agentFixOnInstall(fixRunner("noWorkspace"), "codex"))
        assertEquals("offline is said here, the button off", AgentFixView(null, false, "Why: offline."), RunnerPage.agentFixOnInstall(fixRunner("offline"), "codex"))
        assertNull(RunnerPage.agentFixOnInstall(buildJsonObject { put("id", "r1") }, "codex"))
    }

    @Test fun thePressPostsTheKindWithItsEngineOrTheLatestRelease() {
        assertEquals("runners/r1/attention/installFailed/fix", RunnerPage.agentFixPath("r1", "installFailed"))
        assertEquals(buildJsonObject { put("engine", "codex") }, RunnerPage.agentFixBody("engineNotUpdating", "codex", "0.1.250"))
        assertEquals(buildJsonObject { put("engine", "codex") }, RunnerPage.agentFixBody("installFailed", "codex", null))
        assertEquals(buildJsonObject { put("latest", "0.1.250") }, RunnerPage.agentFixBody("cannotSelfUpdate", null, "0.1.250"))
        assertEquals(buildJsonObject { }, RunnerPage.agentFixBody("cannotSelfUpdate", null, null))
        assertEquals(buildJsonObject { }, RunnerPage.agentFixBody("engineUpdateFailed", null, "0.1.250"))
    }

    // Under the Update Engines Now report (docs/mocks/engine-update-fix-with-agent/03-mobile.png)

    /** [fixRunner] after an Update Engines Now that ended [status], reporting [message]. */
    private fun updated(blocked: String? = null, fixing: String = "", status: String = "failed",
                        message: String = "Codex — updated 0.168.2 → 0.169.0\nOpenCode — update timed out after 5m0s"): JsonObject =
        buildJsonObject {
            fixRunner(blocked, fixing).forEach { (k, v) -> put(k, v) }
            put("install", buildJsonObject {
                put("status", status); put("engine", JsonNull); put("command", "orbit engine-update"); put("message", message); put("mode", "update")
            })
        }

    @Test fun theUpdateReportOffersItOnlyWhileARunFailed() {
        assertEquals(AgentFixView(null, true, "Starts a session in orbit-dev on this machine, with Claude Code."), RunnerPage.agentFixOnUpdate(updated()))
        assertNull("nothing failed", RunnerPage.agentFixOnUpdate(updated(status = "done", message = "OpenCode — updated 1.0.98 → 1.0.112")))
        assertNull("still running", RunnerPage.agentFixOnUpdate(updated(status = "installing")))
        assertNull("no report", RunnerPage.agentFixOnUpdate(fixRunner()))
        assertNull("an older server", RunnerPage.agentFixOnUpdate(buildJsonObject {
            put("id", "r1"); put("install", updated()["install"]!!)
        }))
    }

    @Test fun theUpdateReportIsBlockedOrFixingAsThePanelIs() {
        assertEquals(AgentFixView(null, false, "Why: engineSignedOut. Sign in to Claude Code above to use this."),
            RunnerPage.agentFixOnUpdate(updated("engineSignedOut")))
        assertEquals(AgentFixing("engineUpdateFailed", null, "s1", "w1", "orbit-dev"),
            RunnerPage.agentFixOnUpdate(updated(fixing = fixingEntry("engineUpdateFailed", null)))?.fixing)
        assertEquals("another warning's agent is not this one's", AgentFixView(null, true, RunnerCopy.agentFixStarts("orbit-dev", "Claude Code")),
            RunnerPage.agentFixOnUpdate(updated(fixing = fixingEntry("installFailed", "codex"))))
    }

    @Test fun aPauseWaitsForTheWeeklyResetItCanReach() {
        val now = 1_790_000_000_000L
        val hour = 3_600_000L
        fun row(label: String, hours: Long?) = UsageRow(label, label, null, buildJsonObject {
            put("utilization", 50); hours?.let { put("resetsAt", java.time.Instant.ofEpochMilli(now + it * hour).toString()) }
        })
        // The weekly one, although the 5-hour window resets later; of two weekly ones, the last.
        assertEquals("Weekly · all models", RunnerPage.pauseReset(listOf(row("5-hour limit", 4), row("Weekly · all models", 2)), now)?.label)
        assertEquals("Weekly · Opus", RunnerPage.pauseReset(listOf(row("Weekly · all models", 40), row("Weekly · Opus", 50)), now)?.label)
        // Without a weekly one a pause can wait for, whichever it can: a month is out of its reach.
        assertEquals("5h limit", RunnerPage.pauseReset(listOf(row("5h limit", 4), row("Monthly limit", 400)), now)?.label)
        assertNull(RunnerPage.pauseReset(listOf(row("Weekly limit", -1), row("Monthly limit", 169), row("5h limit", null)), now))
        assertEquals(60, RunnerPage.pauseMinutesUntil(now + hour, now))
        assertEquals(61, RunnerPage.pauseMinutesUntil(now + hour + 1, now))
        assertEquals(10_080, RunnerPage.pauseMinutesUntil(now + 168 * hour, now))
        assertNull(RunnerPage.pauseMinutesUntil(now, now))
        assertNull(RunnerPage.pauseMinutesUntil(now + 168 * hour + 1, now))
    }
}

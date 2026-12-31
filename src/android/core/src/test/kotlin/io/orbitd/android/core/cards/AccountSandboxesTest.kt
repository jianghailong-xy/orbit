package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.booleanOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset

/**
 * Pure Settings → Sandboxes decoding, ordering, formatting, resource strip, and chart math verified against
 * real apiserver captures (`src/web/src/test/sandboxSettingsPayloads.json`), matching web `sandboxRows.ts`
 * and OrbitKit `SandboxesSettingsTests.swift`.
 */
class AccountSandboxesTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/web/src/test/sandboxSettingsPayloads.json").isFile }

    private fun capture(): JsonObject =
        Wire.json.parseToJsonElement(File(root, "src/web/src/test/sandboxSettingsPayloads.json").readText()) as JsonObject

    @Test fun decodesRealServerCaptureAndOrdersRowsLikeWeb() {
        val cap = capture()
        val me = cap["me"] as JsonObject
        assertEquals(true, (me["sandboxesAvailable"] as? JsonPrimitive)?.booleanOrNull)
        assertTrue(AccountSandboxes.sandboxesOn(me["preferences"] as? JsonObject))

        val rows = AccountSandboxes.decodeSandboxes(cap["sandboxes"]!!)
        assertEquals(6, rows.size)

        val ordered = AccountSandboxes.orderedHistory(rows)
        assertEquals(listOf("RUNNING", "RUNNING", "CANCELLED", "FAILED", "STOPPED", "PURGED"), ordered.map { it.state })
        assertEquals(AccountSandboxes.groupRank("STOPPED"), AccountSandboxes.groupRank("CANCELLED"))
        assertEquals(AccountSandboxes.groupRank("CANCELLED"), AccountSandboxes.groupRank("FAILED"))
        assertEquals(AccountSandboxes.groupRank("CANCELLED"), AccountSandboxes.groupRank("PURGED"))
        assertEquals(AccountSandboxes.DotKind.STOPPED, AccountSandboxes.dotKind("CANCELLED"))
        assertTrue("CANCELLED" in AccountSandboxes.settledStates)

        val usage = AccountSandboxes.decodeUsage(cap["usageOff"]!!)
        val current = usage.months.first()
        val active = AccountSandboxes.activeRows(rows, current)
        val canary = rows.first { it.purpose?.contains("canary") == true }
        val webBuilder = rows.first { it.purpose?.contains("web client") == true }
        assertEquals(2, active.size)
        assertEquals(canary.id, active[0].row.id)
        assertTrue(active[0].coreHours > active[1].coreHours)
        assertEquals(webBuilder.id, active[1].row.id)
        // A queued one adds nothing while it waits: no share, even when it ran earlier this month.
        val waiting = canary.copy(state = "QUEUED")
        assertEquals(0.0, AccountSandboxes.activeRows(listOf(waiting), current).single().coreHours, 1e-9)

        assertEquals(2, AccountSandboxes.stoppedByTurningOff(rows).size)
        val cancelledRow = rows.first { it.state == "CANCELLED" }
        assertTrue(AccountSandboxes.stoppedByTurningOff(listOf(cancelledRow)).isEmpty())

        val emptyUsage = AccountSandboxes.decodeUsage(cap["emptyUsage"]!!)
        assertEquals(0.0, emptyUsage.months.first().coreHours, 1e-9)
        assertTrue(emptyUsage.days.orEmpty().isEmpty())
    }

    @Test fun formattingMatchesSandboxRowsTs() {
        val cap = capture()
        val rows = AccountSandboxes.decodeSandboxes(cap["sandboxes"]!!)
        val running = rows.first { it.purpose?.contains("canary") == true }
        val cancelled = rows.first { it.state == "CANCELLED" }
        val failed = rows.first { it.state == "FAILED" }
        val stopped = rows.first { it.state == "STOPPED" }
        val purged = rows.first { it.state == "PURGED" }

        assertEquals("Run the apiserver pg specs for the canary fix", AccountSandboxes.billName(running))
        assertEquals("Linux · orbit-sandbox", AccountSandboxes.machineLabel(running))
        assertEquals("1.2 GB of 20 GB", AccountSandboxes.accountDiskLine(running))
        assertEquals("Cancelled: stopped by an agent", AccountSandboxes.stateLine(cancelled))
        assertEquals("10 GB disk", AccountSandboxes.accountDiskLine(cancelled))
        assertEquals("Failed: the unpack Pod ended (exit 1, Error). The sandbox's disk is 10 GiB", AccountSandboxes.failureLine(failed))
        assertEquals("Stopped: its time ran out", AccountSandboxes.stateLine(stopped))
        assertEquals("Stopped: no core-hours left", AccountSandboxes.stateLine(stopped.copy(stopReason = "PLAN_LIMIT")))
        assertEquals(
            "Stopped: the plan has not started · Files deleted",
            AccountSandboxes.stateLine(stopped.copy(kind = "WINDOWS", state = "PURGED", stopReason = "PLAN_NOT_STARTED")),
        )
        assertEquals(
            "Stopped: no core-hours left · Device discarded",
            AccountSandboxes.stateLine(stopped.copy(kind = "ANDROID", state = "PURGED", stopReason = "PLAN_LIMIT")),
        )
        assertEquals("Stopped: SOMETHING_NEW", AccountSandboxes.stateLine(stopped.copy(stopReason = "SOMETHING_NEW")))
        assertEquals(
            "Stopped: no core-hours left",
            AccountSandboxes.historyLine(SandboxEvent(id = "e-pl", kind = "STOPPED", at = "2026-12-04T00:00:00Z", stopReason = "PLAN_LIMIT")),
        )
        assertEquals(
            "Stopped: the plan has not started",
            AccountSandboxes.historyLine(SandboxEvent(id = "e-pns", kind = "STOPPED", at = "2026-12-04T00:00:00Z", stopReason = "PLAN_NOT_STARTED")),
        )
        assertEquals("10 GB disk", AccountSandboxes.accountDiskLine(purged))
        assertEquals(
            "Deleted on Nov 14, 2026: 30 days after its last stop",
            AccountSandboxes.deletedLine(purged, ZoneOffset.UTC),
        )

        // Running resource strip & starting size line
        assertEquals("2 cores · 8 GB · 20 GB disk", AccountSandboxes.sandboxSizeLine(running))
        val strip = AccountSandboxes.sandboxResourceStrip(running)
        assertEquals("2 cores", strip.cpu)
        assertEquals("8 GB", strip.memory)
        assertEquals("1.2 / 20 GB", strip.diskDetail)
        assertEquals(6, strip.diskPercent)
        assertFalse(strip.diskWarn)

        val warnRow = running.copy(diskGiB = 10, diskUsedBytes = (9_880_000_000L).toString())
        assertTrue(AccountSandboxes.sandboxResourceStrip(warnRow).diskWarn)

        // Core-hours & running-now copy
        assertEquals("0 core-hours", AccountSandboxes.coreHoursLine(0.0))
        assertEquals("1 core-hour", AccountSandboxes.coreHoursLine(1.0))
        assertEquals("1.67 core-hours", AccountSandboxes.coreHoursLine(1.668))
        assertEquals("32.51", AccountSandboxes.coreHoursNumber(32.51))
        assertEquals("Nothing running now", AccountSandboxes.runningNowLine(0, 0.0))
        assertEquals(
            "2 running now · 4 cores · adds 4 core-hours an hour",
            AccountSandboxes.runningNowLine(2, 4.0),
        )
        assertEquals(
            "1 running now · 1 core · adds 1 core-hour an hour · 2 waiting for room",
            AccountSandboxes.runningNowLine(1, 1.0, queued = 2),
        )

        // Queued copy (S35: since, no until)
        val queued = running.copy(state = "QUEUED", queuePosition = 2, queuedAt = "2026-12-04T14:02:00Z")
        assertEquals("Waiting for room · position 2 · since 14:02", AccountSandboxes.timeLine(queued, Instant.EPOCH, ZoneOffset.UTC))
        assertEquals("Queued: waiting for room since 14:02", AccountSandboxes.queuedLine(queued, ZoneOffset.UTC))
        assertEquals("Queued · position 2", AccountSandboxes.queuedPlaceLine(queued))

        // Confirmations
        assertEquals(
            "No sandbox is running. Agents cannot create or wake a sandbox until you turn this on again.",
            AccountSandboxes.turnOffQuestion(0).description,
        )
        assertEquals(
            "1 running sandbox will stop. It keeps its disk for 30 days. Agents cannot create or wake a sandbox until you turn this on again.",
            AccountSandboxes.turnOffQuestion(1).description,
        )
        assertEquals(
            "2 running sandboxes will stop. Each keeps its disk for 30 days. Agents cannot create or wake a sandbox until you turn this on again.",
            AccountSandboxes.turnOffQuestion(2).description,
        )
        val delQ = AccountSandboxes.deleteQuestion(running)
        assertEquals("Delete this sandbox (orbit-sandbox)?", delQ.title)
        assertEquals(
            "This deletes its disk (1.2 GB of 20 GB used) and everything on it now, not after 30 days. It cannot be undone.",
            delQ.description,
        )

        // History events
        val historyMap = cap["history"] as JsonObject
        val events = AccountSandboxes.decodeHistory(historyMap[purged.id]!!)
        assertEquals(listOf("Created", "Stopped: stopped by an agent", "Woken"), events.take(3).map(AccountSandboxes::historyLine))
        assertEquals("Queued for room", AccountSandboxes.historyLine(SandboxEvent("q1", "QUEUED", "2026-12-04T00:00:00Z")))
        assertEquals(
            "Started after 12 min 5 s in the queue",
            AccountSandboxes.historyLine(SandboxEvent("q2", "QUEUE_ENDED", "2026-12-04T00:00:00Z", queueOutcome = "STARTED", waitedMs = 725_000)),
        )
        assertEquals(
            "Started after 2 h 10 min in the queue",
            AccountSandboxes.historyLine(SandboxEvent("q2h", "QUEUE_ENDED", "2026-12-04T00:00:00Z", queueOutcome = "STARTED", waitedMs = 7_800_000)),
        )
        assertEquals(
            "Left the queue: stopped",
            AccountSandboxes.historyLine(SandboxEvent("q3", "QUEUE_ENDED", "2026-12-04T00:00:00Z", queueOutcome = "CANCELLED")),
        )
    }

    /** The History row's strip (web `runWhen`, `historyResources`) and the running line's start (web `timeLine`), in UTC. */
    @Test fun historyStripMatchesSandboxRowsTs() {
        val utc = ZoneOffset.UTC
        val now = Instant.parse("2026-12-17T15:00:00Z")
        fun row(state: String, start: String? = null, stop: String? = null, stopsAt: String? = null,
                requested: String? = "2026-12-17T14:03:00Z", used: String? = null) =
            AccountSandbox(id = "s", state = state, createdAt = "2026-12-17T11:30:00Z", imageRef = "orbit-sandbox",
                cpuMillis = 4000, memoryMiB = 16384, diskGiB = 40, diskUsedBytes = used,
                stopsAt = stopsAt, runStartedAt = start, stoppedAt = stop, requestedAt = requested)
        fun whenOf(r: AccountSandbox) = AccountSandboxes.runWhen(r, now, utc)?.let { "${it.first} ${it.second}" }
        assertEquals("Started 12:40", whenOf(row("RUNNING", "2026-12-17T12:40:00Z")))
        assertEquals("Since 14:03", whenOf(row("STARTING")))
        assertEquals("Started 09:12", whenOf(row("STOPPED", "2026-12-17T09:12:00Z", "2026-12-17T09:59:00Z")))
        assertEquals("Started Dec 16, 22:40", whenOf(row("STOPPED", "2026-12-16T22:40:00Z", "2026-12-17T01:10:00Z")))
        assertEquals("Started Oct 15, 2025, 10:02", whenOf(row("PURGED", "2025-10-15T10:02:00Z", "2025-10-15T10:44:00Z")))
        assertEquals("Made 11:30", whenOf(row("FAILED")))
        assertNull(whenOf(row("QUEUED")))
        assertNull("an older apiserver sends no times", whenOf(row("FAILED", requested = null)))

        val measured = AccountSandboxes.historyResources(row("STOPPED", used = (6L * 1_073_741_824).toString()))
        assertEquals(listOf("4 cores", "16 GB", "6 / 40 GB"), listOf(measured.cpu, measured.memory, measured.diskDetail))
        assertEquals(15, measured.diskPercent)
        val deleted = AccountSandboxes.historyResources(row("PURGED", used = "1073741824"))
        assertEquals("40 GB", deleted.diskDetail)
        assertNull(deleted.diskPercent)

        val running = row("RUNNING", "2026-12-17T12:40:00Z", stopsAt = "2026-12-17T16:17:00Z")
        assertEquals("started 12:40 · 1h 17m left", AccountSandboxes.timeLine(running, now, utc))
        assertEquals("1h 17m left", AccountSandboxes.timeLine(running, now, utc, withStart = false))
        assertEquals("1h 17m left", AccountSandboxes.timeLine(row("RUNNING", stopsAt = "2026-12-17T16:17:00Z"), now, utc))
    }

    @Test fun chartMathAndHomeRowValue() {
        assertEquals(1.0, AccountSandboxes.chartTop(0.0), 1e-9)
        assertEquals(6.0, AccountSandboxes.chartTop(5.7), 1e-9)
        assertEquals(40.0, AccountSandboxes.chartTop(35.4), 1e-9)
        assertEquals("35", AccountSandboxes.chartNumber(35.4))
        assertEquals("40", AccountSandboxes.chartNumber(40.0))
        assertEquals("100", AccountSandboxes.chartNumber(100.0))
        assertEquals("5.7", AccountSandboxes.chartNumber(5.7))
        assertEquals("0.69", AccountSandboxes.chartNumber(0.69))
        assertEquals("3", AccountSandboxes.chartNumber(3.0))
        assertEquals("December 2026", AccountSandboxes.monthLabel("2026-12"))
        assertEquals("Dec 15", AccountSandboxes.dayLabel("2026-12", 15))
        assertEquals(31, AccountSandboxes.daysInMonth("2026-12"))
        assertEquals(28, AccountSandboxes.daysInMonth("2026-02"))
        assertEquals("2026-12", AccountSandboxes.shiftMonth("2026-12", 0))
        assertEquals("2026-11", AccountSandboxes.shiftMonth("2026-12", -1))
        assertEquals("2025-12", AccountSandboxes.shiftMonth("2026-01", -1))
        assertEquals("2027-01", AccountSandboxes.shiftMonth("2026-12", 1))
        assertEquals(5, AccountSandboxes.dayOfMonth("2026-12-05T12:05:54.609Z", ZoneOffset.UTC))
        assertEquals(6, AccountSandboxes.dayOfMonth("2026-12-05T20:05:54.609Z", ZoneId.of("Asia/Shanghai")))

        val usageWithMonthDays = SandboxUsage(
            asOf = "2026-12-05T12:05:54.609Z",
            months = listOf(
                SandboxMonthUsage("2026-12", 2.0),
                SandboxMonthUsage("2026-11", 1.5, days = listOf(SandboxDayUsage("2026-11-30", 1.5, 1))),
            ),
            days = listOf(SandboxDayUsage("2026-12-05", 2.0, 2)),
        )
        assertEquals(listOf(SandboxDayUsage("2026-12-05", 2.0, 2)), AccountSandboxes.monthDays(usageWithMonthDays, "2026-12"))
        assertEquals(listOf(SandboxDayUsage("2026-11-30", 1.5, 1)), AccountSandboxes.monthDays(usageWithMonthDays, "2026-11"))
        assertEquals(emptyList<SandboxDayUsage>(), AccountSandboxes.monthDays(usageWithMonthDays, "2026-09"))

        assertEquals(AccountSandboxes.HomeRowValue("Off", false), AccountSandboxes.homeRowValue(false, emptyList()))
        assertNull(AccountSandboxes.homeRowValue(true, null))
        assertNull(AccountSandboxes.homeRowValue(true, emptyList()))

        val rows = AccountSandboxes.decodeSandboxes(capture()["sandboxes"]!!)
        assertEquals(AccountSandboxes.HomeRowValue("2 running", true), AccountSandboxes.homeRowValue(true, rows))
        // Cancelled and stopped rows are settled: only the running one and the queued one count.
        val mixed = listOf("RUNNING", "QUEUED", "CANCELLED", "CANCELLED", "STOPPED").mapIndexed { i, state ->
            AccountSandbox(id = "s$i", state = state, createdAt = "2026-12-15T00:00:00Z", imageRef = "orbit")
        }
        assertEquals(AccountSandboxes.HomeRowValue("1 running · 1 queued", true), AccountSandboxes.homeRowValue(true, mixed))
    }

    /** Windows sandboxes as a real apiserver answered them (sandboxWindowsPayloads.json), read as web `sandboxRows.ts`
     *  reads them (W7) and as the owner approved for the natives (W10 board). */
    @Test fun windowsRowsReadAsWeb() {
        val windows = Wire.json.parseToJsonElement(File(root, "src/web/src/test/sandboxWindowsPayloads.json").readText()) as JsonObject
        fun items(scene: String, list: String) =
            AccountSandboxes.decodeSandboxes(((windows[scene] as JsonObject)[list] as JsonObject)["items"]!!)
        val all = items("runningAndQueued", "all")
        assertEquals(4, all.size)
        for (row in all) {
            assertTrue(row.isWindows)
            assertTrue(row.isEphemeral)
            assertEquals("Windows · win11-dev", AccountSandboxes.machineLabel(row))
            assertNull(AccountSandboxes.accountDiskLine(row))
            assertEquals("2 cores · 8 GB", AccountSandboxes.sandboxSizeLine(row))
        }
        val running = all.single { it.state == "RUNNING" }
        assertEquals("Running", AccountSandboxes.stateLine(running))
        assertEquals("It stops adding core-hours. Stopping this Windows sandbox deletes its files and installed programs.",
            AccountSandboxes.stopDescription(running))
        val queued = all.single { it.state == "QUEUED" }
        assertEquals("Queued · position 2", AccountSandboxes.queuedPlaceLine(queued))
        assertTrue(AccountSandboxes.queuedLine(queued, ZoneOffset.UTC).startsWith("Queued: waiting for room since "))
        val purged = all.filter { it.deleted }
        assertEquals(listOf("Stopped: its time ran out · Files deleted", "Stopped: stopped by you · Files deleted"),
            purged.map { AccountSandboxes.stateLine(it) }.sorted())
        for (row in purged) {
            assertNull("nothing is kept, so nothing says until when", AccountSandboxes.timeLine(row, Instant.now()))
            val line = AccountSandboxes.deletedLine(row, ZoneOffset.UTC)!!
            assertTrue(line, line.startsWith(AccountSandboxes.stateLine(row) + " on "))
        }
        assertEquals("Stopped · Files deleted", AccountSandboxes.stateLine(running.copy(state = "PURGED", stopReason = null)))

        val later = items("resettingAndStopping", "active")
        assertEquals("Resetting", AccountSandboxes.stateLine(later.single { it.state == "STOPPING" && it.stopReason == null }))
        assertEquals("Stopping", AccountSandboxes.stateLine(later.single { it.state == "STOPPING" && it.stopReason != null }))
        // An Android device's reset reads the same (web W7).
        assertEquals("Resetting", AccountSandboxes.stateLine(running.copy(state = "STOPPING", kind = "ANDROID")))

        // Turning sandboxes off, word for word with web `turnOffQuestion`.
        assertEquals("1 sandbox will stop. Windows sandboxes are discarded with their files and installed programs. " +
            "Agents cannot create a sandbox or wake a Linux sandbox until you turn this on again.",
            AccountSandboxes.turnOffQuestion(running = 1, windows = 1).description)
        assertEquals("3 sandboxes will stop. Android devices are discarded. Windows sandboxes are discarded with their files " +
            "and installed programs. Linux disks are kept for 30 days. Agents cannot create a sandbox or wake a Linux " +
            "sandbox until you turn this on again.",
            AccountSandboxes.turnOffQuestion(running = 3, android = 1, windows = 1).description)

        // The switch's description: the owner's choice (W10 Q1), the same words as web's settingsIndex.ts.
        assertEquals("Agents can create Orbit Cloud sandboxes and wake stopped Linux sandboxes for this account. Turning this " +
            "off stops every running sandbox. Linux disks are kept for 30 days. Android devices are discarded. Windows and " +
            "macOS sandboxes are discarded with their files and installed programs.", AccountSandboxes.ENABLE_DESCRIPTION)
    }

    /** macOS sandboxes as a real apiserver answered them (sandboxMacosPayloads.json), in the words of the owner's board
     *  (docs/mocks/macos-sandbox). */
    @Test fun macosRowsReadAsWeb() {
        val macos = Wire.json.parseToJsonElement(File(root, "src/web/src/test/sandboxMacosPayloads.json").readText()) as JsonObject
        fun items(scene: String, list: String) =
            AccountSandboxes.decodeSandboxes(((macos[scene] as JsonObject)[list] as JsonObject)["items"]!!)
        // The server keeps a queued one out of History, so it is on the active page alone.
        val queued = items("runningAndQueued", "active").single { it.state == "QUEUED" }
        val all = items("runningAndQueued", "all") + queued
        assertEquals(5, all.size)
        for (row in all) {
            assertTrue(row.isMacos)
            assertTrue(row.isEphemeral)
            assertEquals("macOS · macos26-dev", AccountSandboxes.machineLabel(row))
            assertNull(AccountSandboxes.accountDiskLine(row))
            assertEquals("4 cores · 6 GB", AccountSandboxes.sandboxSizeLine(row))
        }
        assertEquals("It stops adding core-hours. Stopping this macOS sandbox deletes its files and installed programs.",
            AccountSandboxes.stopDescription(all.single { it.state == "RUNNING" }))
        assertEquals("Queued · position 2", AccountSandboxes.queuedPlaceLine(queued))
        assertEquals(setOf("Stopped · Files deleted", "Stopped: its time ran out · Files deleted", "Stopped: stopped by you · Files deleted"),
            all.filter { it.deleted }.map { AccountSandboxes.stateLine(it) }.toSet())
        assertEquals(setOf("Resetting", "Stopping"), items("resettingAndStopping", "active").map { AccountSandboxes.stateLine(it) }.toSet())
        assertEquals("Failed: The Mac that runs macOS sandboxes is locked. Unlock it, then create the sandbox again",
            AccountSandboxes.failureLine(items("locked", "all").single { it.state == "FAILED" }))
        assertEquals("2 sandboxes will stop. macOS sandboxes are discarded with their files and installed programs. " +
            "Agents cannot create a sandbox or wake a Linux sandbox until you turn this on again.",
            AccountSandboxes.turnOffQuestion(running = 2, macos = 2).description)
        assertTrue(AccountSandboxes.turnOffQuestion(running = 3, android = 1, windows = 1, macos = 1).description.contains(
            "Android devices are discarded. Windows and macOS sandboxes are discarded with their files and installed programs."))
    }

    /** A payload from before kinds is Linux: its image, its disk, and the stop that keeps the disk. The capture's rows
     *  say LINUX; dropping the field gives what an apiserver from before kinds answered. */
    @Test fun aKindlessPayloadStillReadsAsLinux() {
        val rows = (capture()["sandboxes"] as kotlinx.serialization.json.JsonArray)
            .map { AccountSandboxes.decodeSandbox(JsonObject(it as JsonObject - "kind")) }
        for (row in rows) {
            assertNull(row.kind)
            assertFalse(row.isEphemeral)
            assertTrue(AccountSandboxes.machineLabel(row).startsWith("Linux · "))
            assertTrue(AccountSandboxes.sandboxSizeLine(row).endsWith("GB disk"))
        }
        val running = rows.first { it.state == "RUNNING" }
        assertTrue(AccountSandboxes.stopDescription(running).startsWith("It stops adding core-hours. Its disk is kept for 30 days"))
        assertTrue(AccountSandboxes.deletedLine(rows.single { it.deleted }, ZoneOffset.UTC)!!.startsWith("Deleted"))
    }

    /** The types on offer read the shared catalog keys the web's `SANDBOX_OS` maps each kind to; a kind this build
     *  does not know has no name rather than Linux's. */
    @Test fun theTypesOfSandboxReadAsWeb() {
        val web = File(root, "src/web/src/lib/sandboxRows.ts").readText()
        for (os in SandboxOs.entries) {
            assertTrue(web.contains("${os.name}: { name: '${os.titleKey}', use: '${os.useKey}' }"))
            assertEquals("the system's name is its own in every language", os.title(), os.title(OrbitL10n(UiLanguage.ZH_HANS)))
            assertNotEquals("${os.name} use is translated", os.use(), os.use(OrbitL10n(UiLanguage.ZH_HANS)))
        }
        val usage = Wire.json.parseToJsonElement("""{"asOf":"2026-12-22T00:00:00Z","kinds":["LINUX","WINDOWS","PLAN9"]}""")
        assertEquals(listOf("LINUX", "WINDOWS", "PLAN9"), AccountSandboxes.decodeUsage(usage).kinds)
        // Dropping the field gives what an apiserver from before kinds answered.
        val old = JsonObject(capture()["emptyUsage"]!!.jsonObject - "kinds")
        assertEquals(emptyList<String>(), AccountSandboxes.decodeUsage(old).kinds)
        assertEquals(SandboxOs.LINUX, SandboxOs.of(null))
        assertNull(SandboxOs.of("PLAN9"))
    }

    /** One type's usage and page as a real apiserver answered them (sandboxTypeFilterPayloads.json, docs/sandbox-design.md S39). */
    @Test fun oneTypeReadsItsOwnMonthsAndPage() {
        val answers = Wire.json.parseToJsonElement(File(root, "src/web/src/test/sandboxTypeFilterPayloads.json").readText()).jsonObject
        val usage = AccountSandboxes.decodeUsage(answers["usage"]!!)
        assertEquals(listOf(SandboxOs.LINUX, SandboxOs.WINDOWS, SandboxOs.ANDROID, SandboxOs.MACOS), usage.types)
        val macos = usage.narrowed(SandboxOs.MACOS)!!
        assertEquals(10.003, macos.months.first().coreHours, 0.0)
        assertEquals(4, AccountSandboxes.monthDays(macos, "2026-12").size)
        assertEquals(usage.months.first().coreHours, SandboxOs.entries.sumOf { usage.narrowed(it)!!.months.first().coreHours }, 0.002)
        for (os in SandboxOs.entries) {
            val page = AccountSandboxes.decodeTypePage(answers["byKind"]!!.jsonObject[os.name]!!.jsonObject["all"]!!, os)
            assertEquals(page.items.size, page.total)
            assertTrue(page.items.all(os::matches))
        }
        // An older apiserver: no usage by type, and a page that answers every type without naming one.
        assertNull(AccountSandboxes.decodeUsage(JsonObject(answers["usage"]!!.jsonObject - "byKind")).narrowed(SandboxOs.MACOS))
        assertTrue(runCatching { AccountSandboxes.decodeTypePage(answers["all"]!!, SandboxOs.MACOS) }.isFailure)
        assertEquals("All macOS sandboxes", SandboxOs.MACOS.allLabel())
        assertEquals("No Android sandbox is running or starting.", SandboxOs.ANDROID.emptyRunning())
        assertEquals("No Android sandbox yet.", SandboxOs.ANDROID.emptyHistory())
    }
}

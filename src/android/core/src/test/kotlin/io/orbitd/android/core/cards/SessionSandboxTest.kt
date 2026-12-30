package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/**
 * The Sandboxes row's words and its fold, over the answers of a real apiserver: `src/web/src/test/sandboxPayloads.json`
 * is what `GET /sandboxes`, `GET /sandboxes?runsForSessionId=`, `POST /sandboxes/:id/stop` and `DELETE /sandboxes/:id`
 * answered (apiserver managed-runners/sandbox-wire.pg.spec.ts writes it and holds it to the server's shape), and web's
 * `SessionSandboxesStrip.test.tsx` draws it. A missing fixture is a failure, never a skip, as for the Background row's
 * own parity test. The six fold cases here are the ones web pins: one running + one stopped, three running, none
 * running, deleted only, another session's rows, and — in the reader's `SandboxesTrayTest` — the 404.
 */
class SessionSandboxTest {
    private val fixture: JsonObject by lazy { read(FIXTURE) }
    private val queue: JsonObject by lazy { read(QUEUE_FIXTURE) }

    private fun read(path: String): JsonObject {
        val file = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
            .map { File(it, path) }.firstOrNull { it.isFile }
        assertNotNull("$path was not found above ${System.getProperty("user.dir")}; if it moved, move this check with it.", file)
        return Wire.json.parseToJsonElement(file!!.readText()).jsonObject
    }

    private fun rows(key: String) = fixture[key]!!.jsonArray.map { SessionSandbox.of(it.jsonObject) }
    private val sessions get() = fixture["sessions"]!!.jsonObject.keys.toList()
    private val sessionId get() = sessions[0]
    private val otherSessionId get() = sessions[1]
    private val idleSessionId get() = sessions[2]

    private val accountList get() = rows("accountList")
    private val list get() = rows("list")
    private val afterStop get() = rows("listAfterStop")
    private val afterDelete get() = rows("listAfterDelete")
    private fun byDisk(rows: List<SessionSandbox>, diskGiB: Int) = rows.single { it.diskGiB == diskGiB }

    private val running get() = byDisk(list, 10)
    private val stopped get() = byDisk(list, 20)
    private val others get() = byDisk(accountList, 15)
    private val terminal get() = byDisk(accountList, 5)

    /** The capture's own clock: a minute after the running sandbox was created, as web's test pins it. */
    private val capturedNow: Instant get() = Instant.parse(running.createdAt).plusSeconds(60)

    // MARK: the words (web sandboxRows.ts)

    @Test fun theSessionRowsComeRunningFirstAndOnlyTheSessionsOwn() {
        assertEquals(listOf(running.id, stopped.id), SessionSandbox.ordered(list, sessionId).map { it.id })
        val own = SessionSandbox.ordered(accountList, sessionId)
        assertEquals(setOf(running.id, stopped.id), own.map { it.id }.toSet())
        assertEquals(listOf(others.id), SessionSandbox.ordered(accountList, otherSessionId).map { it.id })
        assertTrue(SessionSandbox.ordered(accountList, idleSessionId).isEmpty())
        assertNull(terminal.runsForSessionId)
    }

    @Test fun everyCapturedImageShortensToItsLastNameAndTag() {
        assertEquals("Run the apiserver pg specs for the canary fix", running.purposeLine)
        assertEquals("orbit-sandbox", running.image)
        assertNull(stopped.purposeLine)
        assertEquals("postgres:17", stopped.image)
        assertEquals("Try the release build on Ubuntu 24.04", terminal.purposeLine)
        assertEquals("ubuntu:24.04", terminal.image)
        assertEquals("Build the web client", others.purposeLine)
        assertEquals("web-builder:2", others.image)
        // A registry with a port and no path is not taken for a tag.
        assertEquals("orbit-sandbox",
            running.copy(imageRef = "10.66.0.1:5000/orbit-sandbox@${running.imageDigest}").image)
        assertNull(running.copy(purpose = "   ").purposeLine)
    }

    @Test fun theDiskReadsUsedOfItsSizeOrJustItsSize() {
        assertEquals("1.2 GB of 10 GB", running.diskLine)
        assertEquals("4 GB of 20 GB", stopped.diskLine)
        assertEquals("100 MB of 15 GB", others.diskLine)
        assertEquals("50 MB of 5 GB", terminal.diskLine)
        assertEquals("20 GB disk", stopped.copy(diskUsedBytes = null).diskLine)
        // A deleted one says only its size (web `accountDiskLine`).
        assertEquals("20 GB disk", byDisk(afterDelete, 20).diskLine)
    }

    @Test fun theSizeIsItsCoresAndItsMemory() {
        assertEquals("1 core · 4 GB memory", running.computeLine())
        assertEquals("2 cores · 8 GB memory", stopped.computeLine())
        assertEquals("1.5 cores · 0.5 GB memory", running.copy(cpuMillis = 1500, memoryMiB = 512).computeLine())
        assertEquals("2 核 · 8 GB 内存", stopped.computeLine(OrbitL10n(UiLanguage.ZH_HANS)))
        assertNull(running.copy(memoryMiB = null).computeLine())
    }

    @Test fun theTimeIsHowLongItRunsOrHowLongItsDiskIsKept() {
        // The capture's running row says when its run started, on the reader's clock (web `timeLine`).
        val started = "started " + DateTimeFormatter.ofPattern("HH:mm").format(Instant.parse(running.runStartedAt!!).atZone(ZoneId.systemDefault()))
        assertEquals("$started · 1h 50m left", running.timeLine(capturedNow))
        assertTrue("Disk kept until …", stopped.timeLine(capturedNow)!!
            .matches(Regex("Disk kept until [A-Z][a-z]{2} \\d+, \\d{4}")))
        assertNull(terminal.copy(stopsAt = null).timeLine(capturedNow))
        assertEquals("$started · stops now", running.copy(stopsAt = capturedNow.toString()).timeLine(capturedNow))
        assertEquals("Stops now", running.copy(stopsAt = capturedNow.toString(), runStartedAt = null).timeLine(capturedNow))
    }

    @Test fun theStateReadsItsOwnFacts() {
        assertEquals("Running", running.stateLine(capturedNow))
        assertEquals("Stopped: idle for 15 minutes", stopped.stateLine(capturedNow))
        assertEquals("Stopped: no room to wake it right now", stopped.copy(stopReason = "NO_CAPACITY").stateLine(capturedNow))
        assertEquals("Stopping", SessionSandbox.of(fixture["stopReply"]!!.jsonObject).stateLine(capturedNow))
        val deleted = byDisk(afterDelete, 20)
        val purgedAt = Instant.parse(deleted.purgedAt!!)
        assertEquals("Deleted 1m ago", deleted.stateLine(purgedAt.plusSeconds(60)))
        assertEquals("Deleted just now", deleted.stateLine(purgedAt.plusSeconds(5)))
        assertEquals("Deleted 2h ago", deleted.stateLine(purgedAt.plusSeconds(2 * 3600 + 30)))
        assertEquals("an unknown state falls back to its own name", "HIBERNATING",
            running.copy(state = "HIBERNATING").stateLine(capturedNow))
    }

    @Test fun aSandboxBetweenStatesReadsAgainSoon() {
        assertTrue(SessionSandbox.of(fixture["stopReply"]!!.jsonObject).transitioning)
        assertFalse(running.transitioning)
        assertFalse(stopped.transitioning)
        assertFalse(byDisk(afterDelete, 20).transitioning)
    }

    /** A sandbox waiting for room (§16.8), as a real apiserver answered it (sandbox-queue-wire.pg.spec.ts): a smaller
     *  one running beside a queued wake. */
    @Test fun aQueuedOneSaysItsPlaceAndSinceWhen() {
        fun queued(key: String) = queue[key]!!.jsonArray.map { SessionSandbox.of(it.jsonObject) }
        val waiting = queued("listRunningAndQueued").single { it.state == "QUEUED" }
        val since = DateTimeFormatter.ofPattern("HH:mm").format(Instant.parse(waiting.queuedAt!!).atZone(ZoneId.systemDefault()))
        assertEquals("Queued", waiting.stateLine(capturedNow))
        assertEquals("Waiting for room · position 2 · since $since", waiting.timeLine(capturedNow))
        assertTrue(waiting.transitioning)
        assertEquals(listOf(2, 3), queued("listQueued").mapNotNull { it.queuePosition }.sorted())
        // Listed with the running one.
        assertEquals(listOf("RUNNING", "QUEUED", "CANCELLED"),
            SessionSandbox.ordered(queued("listRunningAndQueued"), waiting.runsForSessionId!!).take(3).map { it.state })
        // A create stopped while it waited is cancelled, with no place and no time.
        val stopped = SessionSandbox.of(queue["stopWaitingReply"]!!.jsonObject)
        assertEquals("Cancelled: stopped by you", stopped.stateLine(capturedNow))
        assertNull(stopped.timeLine(capturedNow))
        assertFalse(stopped.transitioning)
    }

    @Test fun theFoldCountsAQueuedOneApartFromTheRunning() {
        fun queued(key: String) = queue[key]!!.jsonArray.map { SessionSandbox.of(it.jsonObject) }
        val mixed = queued("listRunningAndQueued")
        val session = mixed.single { it.state == "QUEUED" }.runsForSessionId!!
        fun foldOf(rows: List<SessionSandbox>) = SessionSandbox.fold(SessionSandbox.ordered(rows, session))!!
        assertEquals("1 running · 1 queued", foldOf(mixed).countLine)
        assertEquals(listOf("1 running", "1 queued"), foldOf(mixed).countParts.map { it.text })
        assertEquals("Sandboxes, 1 running · 1 queued", foldOf(mixed).accessibilityLabel)
        assertEquals("1 queued", foldOf(mixed.filter { it.state != "RUNNING" }).countLine)
        // Alone too, still marked as the running ones are.
        val alone = foldOf(mixed.filter { it.state == "QUEUED" })
        assertEquals("1 queued", alone.countLine)
        assertEquals(BackgroundRow.Mark.RUNNING, (alone.name as BackgroundRow.Name.One).item.mark)
        assertEquals("2 queued", foldOf(queued("listQueued")).countLine)
    }

    // MARK: the fold (web SessionSandboxesStrip.tsx over the shared Background row rule)

    private fun folded(rows: List<SessionSandbox>) = SessionSandbox.fold(SessionSandbox.ordered(rows, sessionId))

    @Test fun oneRunningAndOneStoppedFoldsToItsPurposeAndOneRunning() {
        val row = folded(list)!!
        assertEquals("Sandboxes", row.label)
        val name = row.name as BackgroundRow.Name.One
        assertEquals("Run the apiserver pg specs for the canary fix", name.item.name)
        assertEquals(BackgroundRow.Mark.RUNNING, name.item.mark)
        assertEquals("1 running", row.countLine)
        assertEquals("Sandboxes, 1 running", row.accessibilityLabel)
    }

    @Test fun threeRunningRotateNewestFirstWithTheCount() {
        val three = listOf(running, others, terminal).map { it.copy(runsForSessionId = sessionId) }
        val row = folded(three)!!
        val rotate = row.name as BackgroundRow.Name.Rotate
        assertEquals(listOf("Build the web client", "Try the release build on Ubuntu 24.04",
            "Run the apiserver pg specs for the canary fix"), rotate.items.map { it.name })
        assertEquals(BackgroundRow.ROTATE_PER_NAME_MS, rotate.perNameMs)
        assertEquals(BackgroundRow.ROTATE_CHANGE_MS, rotate.changeMs)
        assertEquals("3 running", row.countLine)
        assertEquals("Sandboxes, 3 running", row.accessibilityLabel)
    }

    @Test fun withNoneRunningTheOneThatStoppedLastIsNamedWithNoCount() {
        val row = folded(afterStop)!!
        val name = row.name as BackgroundRow.Name.One
        assertEquals("Run the apiserver pg specs for the canary fix", name.item.name)
        assertEquals(BackgroundRow.Mark.KILLED, name.item.mark)
        assertNull(row.countLine)
        assertEquals("Sandboxes, Run the apiserver pg specs for the canary fix", row.accessibilityLabel)
    }

    @Test fun deletedOnlyIsNamedWithNoCountAndNoMark() {
        val row = folded(afterDelete.filter { it.deleted })!!
        val name = row.name as BackgroundRow.Name.One
        assertEquals("Linux · postgres:17", name.item.name)
        assertEquals(BackgroundRow.Mark.KILLED, name.item.mark)
        assertNull(row.countLine)
    }

    @Test fun anotherSessionsRowsAreIgnoredAndASessionWithNoneHidesTheRow() {
        assertNull(SessionSandbox.fold(SessionSandbox.ordered(accountList, idleSessionId)))
    }

    // MARK: Windows (sandboxWindowsPayloads.json, which windows-sandbox-wire.pg.spec.ts writes; web W7, owner's W10 board)

    private val windows: JsonObject by lazy { read(WINDOWS_FIXTURE) }
    private fun windowsRows(scene: String): List<SessionSandbox> = SessionSandbox.ordered(
        windows[scene]!!.jsonObject["session"]!!.jsonArray.map { SessionSandbox.of(it.jsonObject) },
        windows["sessionId"]!!.jsonPrimitive.content,
    )
    private val windowsNow: Instant
        get() = Instant.parse(windows["runningAndQueued"]!!.jsonObject["usage"]!!.jsonObject["asOf"]!!.jsonPrimitive.content)

    @Test fun windowsRowsReadAsWeb() {
        val rows = windowsRows("runningAndQueued")
        assertEquals(listOf("QUEUED", "RUNNING", "PURGED", "PURGED"), rows.map { it.state })
        for (row in rows) {
            assertEquals("Windows · win11-dev", row.machineLabel)
            assertNull("a Windows machine keeps no disk", row.diskLine)
            assertTrue(row.isEphemeral)
        }
        val (queued, running, byYou, ranOut) = rows
        assertEquals("Queued", queued.stateLine(windowsNow))
        assertTrue(queued.timeLine(windowsNow)!!.startsWith("Waiting for room · position 2 · since "))
        assertEquals("Running", running.stateLine(windowsNow))
        assertEquals("1h 15m left", running.timeLine(windowsNow))
        assertEquals("Stopping this Windows sandbox deletes its files and installed programs.", running.stopMessage)
        assertEquals("Stopped: stopped by you · Files deleted 45m ago", byYou.stateLine(windowsNow))
        assertEquals("Stopped: its time ran out · Files deleted 1h ago", ranOut.stateLine(windowsNow))
        assertNull("nothing is kept, so nothing says until when", byYou.timeLine(windowsNow))

        val later = windowsRows("resettingAndStopping")
        assertEquals("Resetting", later.single { it.state == "STOPPING" && it.stopReason == null }.stateLine(windowsNow))
        assertEquals("Stopping", later.single { it.state == "STOPPING" && it.stopReason != null }.stateLine(windowsNow))

        // An Android device's reset reads the same (web W7); a Linux one stopping is stopping.
        assertEquals("Resetting", running.copy(state = "STOPPING", kind = "ANDROID", profile = "api36-phone").stateLine(windowsNow))
        assertEquals("Stopping", running.copy(state = "STOPPING", kind = "LINUX").stateLine(windowsNow))
        assertEquals("Android · api36-phone", running.copy(kind = "ANDROID", profile = "api36-phone").machineLabel)
        assertEquals("Stopped · Files deleted", byYou.copy(stopReason = null, purgedAt = null).stateLine(windowsNow))
    }

    /** macOS sandboxes as a real apiserver answered them (macos-sandbox-clients.pg.spec.ts → sandboxMacosPayloads.json), in the
     *  words of the owner's board (docs/mocks/macos-sandbox). */
    @Test fun macosRowsReadAsWeb() {
        val macos = read(MACOS_FIXTURE)
        fun rows(scene: String) = SessionSandbox.ordered(
            macos[scene]!!.jsonObject["session"]!!.jsonArray.map { SessionSandbox.of(it.jsonObject) },
            macos["sessionId"]!!.jsonPrimitive.content,
        )
        val now = Instant.parse(macos["runningAndQueued"]!!.jsonObject["usage"]!!.jsonObject["asOf"]!!.jsonPrimitive.content)
        val rows = rows("runningAndQueued")
        assertEquals(listOf("Queued", "Running", "Stopped: stopped by you · Files deleted 45m ago",
            "Stopped: its time ran out · Files deleted 1h ago", "Stopped · Files deleted 2h ago"), rows.map { it.stateLine(now) })
        for (row in rows) {
            assertEquals("macOS · macos26-dev", row.machineLabel)
            assertNull(row.diskLine)
            assertNull(row.failureLine)
        }
        assertTrue(rows[0].timeLine(now)!!.startsWith("Waiting for room · position 2 · since "))
        assertTrue(rows[1].timeLine(now)!!.endsWith("1h 15m left"))
        assertEquals("Stopping this macOS sandbox deletes its files and installed programs.", rows[1].stopMessage)
        assertEquals(listOf("Resetting", "Stopping"), rows("resettingAndStopping").take(2).map { it.stateLine(now) })

        // The one new line of the board (Q2): why it failed, for macOS alone.
        val failed = rows("locked").single { it.state == "FAILED" }
        assertEquals("Failed", failed.stateLine(now))
        assertEquals("The Mac that runs macOS sandboxes is locked. Unlock it, then create the sandbox again", failed.failureLine)
        assertNull(failed.copy(kind = "WINDOWS").failureLine)
    }

    /** A payload from before kinds is Linux: image and digest, its disk, the stop body that promises 30 days. The
     *  capture's rows say LINUX; dropping the field gives what an apiserver from before kinds answered. */
    @Test fun aKindlessPayloadStillReadsAsLinux() {
        fun kindless(key: String) = fixture[key]!!.jsonArray.map { SessionSandbox.of(JsonObject(it.jsonObject - "kind")) }
        val accountList = kindless("accountList")
        val afterDelete = kindless("listAfterDelete")
        val stopped = byDisk(kindless("list"), 20)
        val running = byDisk(kindless("list"), 10)
        for (row in accountList + afterDelete) {
            assertNull(row.kind)
            assertFalse(row.isEphemeral)
            assertEquals("Linux · ${row.image}", row.machineLabel)
            assertNull("Linux keeps the tray's own stop body", row.stopMessage)
        }
        assertEquals("Linux · postgres:17", stopped.machineLabel)
        assertNotNull(running.diskLine)
        assertTrue(afterDelete.first { it.deleted }.stateLine(capturedNow).startsWith("Deleted"))
    }

    private companion object {
        const val FIXTURE = "src/web/src/test/sandboxPayloads.json"
        const val QUEUE_FIXTURE = "src/web/src/test/sandboxQueuePayloads.json"
        const val MACOS_FIXTURE = "src/web/src/test/sandboxMacosPayloads.json"
        const val WINDOWS_FIXTURE = "src/web/src/test/sandboxWindowsPayloads.json"
    }
}

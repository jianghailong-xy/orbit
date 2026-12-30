package io.orbitd.android.reader

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.cards.BackgroundRow
import io.orbitd.android.core.cards.SessionSandbox
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.realtime.SandboxDoor
import io.orbitd.android.ui.OrbitTheme
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import io.orbitd.android.core.teams.AccountRole
import io.orbitd.android.teams.AccountsState
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.teams.accountsAs
import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * The Sandboxes row of the session panel as it is drawn (docs/sandbox-design.md §9; web `SessionSandboxesStrip.test.tsx`,
 * OrbitKit `SessionSandboxesBand`), over the same captured apiserver answers (`src/web/src/test/sandboxPayloads.json`):
 * the fold's six cases — one running + one stopped, three running, none running, deleted only, another session's rows
 * and the 404 — the opened list's order and words, and Stop and Delete behind their questions calling their routes.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp")
class SandboxesTrayTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createComposeRule()

    @Before fun manualClock() { compose.mainClock.autoAdvance = false }

    private class Owner : LifecycleOwner {
        val registry = LifecycleRegistry(this).apply { currentState = Lifecycle.State.RESUMED }
        override val lifecycle: Lifecycle get() = registry
    }

    private val fixture: JsonObject by lazy {
        val file = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
            .map { File(it, FIXTURE) }.firstOrNull { it.isFile }
        assertNotNull("$FIXTURE was not found above ${System.getProperty("user.dir")}; if it moved, move this check with it.", file)
        Wire.json.parseToJsonElement(file!!.readText()).jsonObject
    }

    private fun rows(key: String) = fixture[key]!!.jsonArray.map { it.jsonObject }
    private val sessions get() = fixture["sessions"]!!.jsonObject.keys.toList()
    private val sessionId get() = sessions[0]
    private val idleSessionId get() = sessions[2]
    private val list get() = rows("list")
    private val afterStop get() = rows("listAfterStop")
    private val afterDelete get() = rows("listAfterDelete")

    private fun byDisk(key: String, diskGiB: Int) =
        rows(key).single { it["diskGiB"]!!.jsonPrimitive.content == diskGiB.toString() }
    private val running get() = byDisk("list", 10)
    private val stopped get() = byDisk("list", 20)
    private val others get() = byDisk("accountList", 15)
    private val terminal get() = byDisk("accountList", 5)
    private fun forSession(row: JsonObject) = JsonObject(row + ("runsForSessionId" to kotlinx.serialization.json.JsonPrimitive(sessionId)))

    /** The capture's own clock: a minute after the running sandbox was created, as web's test pins it. */
    private val capturedNow: Instant get() = Instant.parse(running["createdAt"]!!.jsonPrimitive.content).plusSeconds(60)

    private class FakeDoor(var answer: List<JsonObject>?) : SandboxDoor {
        var listCalls = 0
        val stoppedIds = mutableListOf<String>()
        override suspend fun list(): List<JsonObject>? { listCalls++; return answer }
        override suspend fun stop(id: String) { stoppedIds += id }
    }

    private fun setTray(door: FakeDoor, openId: String = sessionId, accounts: AccountsState = AccountsState(), clock: () -> Instant = { capturedNow }) {
        compose.setContent {
            CompositionLocalProvider(LocalLifecycleOwner provides Owner(), LocalAccounts provides accounts) {
                OrbitTheme { SandboxesTray(door, openId, clock = clock) }
            }
        }
        settle()
    }

    private fun row() = compose.onNodeWithTag("sandboxes-tray:row")
    private fun shown(): String = row().fetchSemanticsNode().config[BackgroundTrayLogic.ShownName]
    private fun frames(ms: Long) { compose.mainClock.advanceTimeBy(ms); settle() }
    /** A state change or a press drawn: its snapshot applied, one frame, and the UI idle again (the clock is the test's). */
    private fun settle() { compose.waitForIdle(); compose.mainClock.advanceTimeByFrame(); compose.waitForIdle() }
    private fun spinner() = compose.onAllNodesWithTag("background-status:running", useUnmergedTree = true)

    // MARK: the fold's six cases

    @Test fun oneRunningAndOneStoppedFoldsToThePurposeOneRunningAndTheSpinner() {
        setTray(FakeDoor(list))
        assertEquals("Run the apiserver pg specs for the canary fix", shown())
        compose.onNodeWithContentDescription("Sandboxes, 1 running").assertExists()
        spinner().assertCountEquals(1)
        row().performClick(); settle()
        compose.onNodeWithTag("sandboxes-tray:header").assertExists()
        compose.onNodeWithText("Sandboxes").assertExists()
        compose.onNodeWithText("1 running").assertExists()
        // Running first, then stopped, each headed by its purpose or its image line.
        compose.onNodeWithText("Run the apiserver pg specs for the canary fix").assertExists()
        compose.onNodeWithText("Linux · postgres:17").assertExists()
        compose.onNodeWithText("Linux · orbit-sandbox · 1 core · 4 GB memory · 1.2 GB of 10 GB · started ${clock(running["runStartedAt"]!!.jsonPrimitive.content)} · 1h 50m left").assertExists()
        compose.onNodeWithText("Running").assertExists()
        compose.onNodeWithText("Stopped: idle for 15 minutes").assertExists()
        compose.onNodeWithText("2 cores · 8 GB memory · 4 GB of 20 GB · Disk kept until ${keptUntil(stopped)}", substring = true).assertExists()
        // Stop on the running one, and nothing else: no row offers Delete (owner ruling 2026-12-04 — a stopped
        // sandbox is deleted by itself 30 days after its last stop; Settings keeps Delete).
        compose.onNodeWithTag("sandbox-row:${running.id()}:stop").assertExists()
        compose.onNodeWithTag("sandbox-row:${running.id()}:delete").assertDoesNotExist()
        compose.onNodeWithTag("sandbox-row:${stopped.id()}:stop").assertDoesNotExist()
        compose.onNodeWithTag("sandbox-row:${stopped.id()}:delete").assertDoesNotExist()
        compose.onAllNodesWithText("Delete").assertCountEquals(0)
    }

    @Test fun threeRunningRotateNewestFirstEvery3000MsWithTheCountAndSpinner() {
        setTray(FakeDoor(listOf(running, others, terminal).map(::forSession)))
        assertEquals("Build the web client", shown())
        compose.onNodeWithContentDescription("Sandboxes, 3 running").assertExists()
        spinner().assertCountEquals(1)
        frames(2_900)
        assertEquals("not before 3000 ms", "Build the web client", shown())
        frames(200)
        assertEquals("Try the release build on Ubuntu 24.04", shown())
        frames(3_000)
        assertEquals("Run the apiserver pg specs for the canary fix", shown())
        frames(3_000)
        assertEquals("and round again", "Build the web client", shown())
    }

    @Test fun withNoneRunningTheOneThatStoppedLastIsNamedWithNoCountAndNoMark() {
        setTray(FakeDoor(afterStop))
        assertEquals("Run the apiserver pg specs for the canary fix", shown())
        spinner().assertCountEquals(0)
        compose.onNodeWithContentDescription("Sandboxes, Run the apiserver pg specs for the canary fix").assertExists()
    }

    @Test fun deletedOnlyIsShownNamedWithNoCountAndNoMark() {
        val deleted = afterDelete.filter { it["state"]!!.jsonPrimitive.content == "PURGED" }
        val purgedAt = Instant.parse(deleted.single()["purgedAt"]!!.jsonPrimitive.content)
        setTray(FakeDoor(deleted), clock = { purgedAt.plusSeconds(60) })
        assertEquals("Linux · postgres:17", shown())
        spinner().assertCountEquals(0)
        compose.onNodeWithContentDescription("Sandboxes, Linux · postgres:17").assertExists()
        row().performClick(); settle()
        // A deleted row is muted, says "Deleted <ago>" and has no actions.
        compose.onNodeWithText("Deleted 1m ago").assertExists()
        compose.onNodeWithTag("sandbox-row:${deleted.single().id()}:stop").assertDoesNotExist()
        compose.onNodeWithTag("sandbox-row:${deleted.single().id()}:delete").assertDoesNotExist()
    }

    @Test fun aSessionWithNoneDrawsNothing() {
        setTray(FakeDoor(rows("accountList")), openId = idleSessionId)
        compose.onAllNodesWithTag("sandboxes-tray").assertCountEquals(0)
    }

    @Test fun theWholeAccountsAnswerKeepsOnlyThisSessionsRows() {
        setTray(FakeDoor(rows("accountList")))
        assertEquals("Run the apiserver pg specs for the canary fix", shown())
        row().performClick(); settle()
        compose.onNodeWithText("Build the web client").assertDoesNotExist()
        compose.onNodeWithText("Try the release build on Ubuntu 24.04").assertDoesNotExist()
        compose.onNodeWithText("Linux · postgres:17").assertExists()
    }

    @Test fun a404SaysSandboxesAreOffAndNothingIsDrawnOrRetried() {
        val door = FakeDoor(null)
        setTray(door)
        compose.onAllNodesWithTag("sandboxes-tray").assertCountEquals(0)
        frames(31_000)
        assertEquals("a 404 is answered once, never retried", 1, door.listCalls)
    }

    /** The device shots read the fixture from androidTest assets; the copy must be the shared file byte for byte. */
    @Test fun theAssetCopyTheDeviceShotsReadIsTheSharedFixtureByteForByte() {
        val root = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
            .first { File(it, FIXTURE).isFile }
        assertArrayEquals(File(root, FIXTURE).readBytes(), File(root, ASSET).readBytes())
    }

    // MARK: Stop and Delete behind their questions

    @Test fun stopAsksFirstThenCallsTheStopRouteAndShowsTheKeptDisk() {
        val door = FakeDoor(list)
        setTray(door)
        row().performClick(); settle()
        compose.onNodeWithTag("sandbox-row:${running.id()}:stop").performClick(); settle()
        compose.onNodeWithText("Stop this sandbox?").assertExists()
        compose.onNodeWithText("Its processes end. Its disk is kept for 30 days, and it can be woken with everything as it was.").assertExists()
        assertTrue(door.stoppedIds.isEmpty())
        door.answer = afterStop
        compose.onNodeWithTag("sandbox-stop-confirm").performClick(); settle()
        assertEquals(listOf(running.id()), door.stoppedIds)
        // The list is read again right after the stop.
        frames(1_000)
        compose.onNodeWithText("Stopped: stopped by you").assertExists()
        compose.onNodeWithText("1 core · 4 GB memory · 1.2 GB of 10 GB · Disk kept until ${keptUntil(byDisk("listAfterStop", 10))}", substring = true).assertExists()
    }

    @Test fun noRowOffersDeleteNotEvenAKeptOne() {
        val door = FakeDoor(afterDelete)
        val purgedAt = Instant.parse(byDisk("listAfterDelete", 20)["purgedAt"]!!.jsonPrimitive.content)
        setTray(door, clock = { purgedAt.plusSeconds(60) })
        row().performClick(); settle()
        // The live row still takes Stop; the muted deleted row offers nothing, and Delete appears nowhere.
        compose.onNodeWithTag("sandbox-row:${byDisk("listAfterDelete", 10).id()}:stop").assertExists()
        compose.onNodeWithTag("sandbox-row:${byDisk("listAfterDelete", 20).id()}:stop").assertDoesNotExist()
        compose.onNodeWithTag("sandbox-row:${byDisk("listAfterDelete", 20).id()}:delete").assertDoesNotExist()
        compose.onNodeWithText("Deleted 1m ago").assertExists()
        compose.onAllNodesWithText("Delete").assertCountEquals(0)
    }

    // MARK: a sandbox waiting for room (§16.8), as a real apiserver answered it (sandbox-queue-wire.pg.spec.ts)

    @Test fun aQueuedRowSaysItsPlaceAndSinceWhenAndStopWaitingStopsItAtOnce() {
        val file = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
            .map { File(it, QUEUE_FIXTURE) }.first { it.isFile }
        val queue = Wire.json.parseToJsonElement(file.readText()).jsonObject
        val answered = queue["listRunningAndQueued"]!!.jsonArray.map { it.jsonObject }
        val waiting = answered.single { it["state"]!!.jsonPrimitive.content == "QUEUED" }
        val session = waiting["runsForSessionId"]!!.jsonPrimitive.content
        val queuedAt = Instant.parse(waiting["queuedAt"]!!.jsonPrimitive.content)
        val since = DateTimeFormatter.ofPattern("HH:mm").format(queuedAt.atZone(ZoneId.systemDefault()))
        val door = FakeDoor(answered)
        setTray(door, openId = session, clock = { queuedAt.plusSeconds(360) })
        row().performClick(); settle()
        compose.onNodeWithText("Queued").assertExists()
        compose.onNodeWithText("Waiting for room · position 2 · since $since", substring = true).assertExists()
        compose.onNodeWithTag("sandbox-row:${waiting.id()}:stop").assertDoesNotExist()
        compose.onNodeWithText("Stop waiting").assertExists()
        compose.onAllNodesWithText("Delete").assertCountEquals(0)
        compose.onNodeWithTag("sandbox-row:${waiting.id()}:stop-waiting").performClick(); settle()
        compose.onNodeWithTag("sandbox-stop-dialog").assertDoesNotExist()
        assertEquals(listOf(waiting.id()), door.stoppedIds)
        assertTrue("the list is read again right after", door.listCalls >= 2)
    }

    @Test fun theFoldedHeaderCountsAQueuedOneApartFromTheRunningAndKeepsTheSpinner() {
        val file = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
            .map { File(it, QUEUE_FIXTURE) }.first { it.isFile }
        val answered = Wire.json.parseToJsonElement(file.readText()).jsonObject["listRunningAndQueued"]!!.jsonArray.map { it.jsonObject }
        val session = answered.first { it["state"]!!.jsonPrimitive.content == "QUEUED" }["runsForSessionId"]!!.jsonPrimitive.content
        val door = FakeDoor(answered)
        setTray(door, openId = session)
        compose.onNodeWithContentDescription("Sandboxes, 1 running · 1 queued").assertExists()
        spinner().assertCountEquals(1)
        // With none running the queued one is counted alone, and the spinner stays as it was.
        door.answer = answered.filter { it["state"]!!.jsonPrimitive.content != "RUNNING" }
        frames(31_000)
        compose.onNodeWithContentDescription("Sandboxes, 1 queued").assertExists()
        spinner().assertCountEquals(1)
        row().performClick(); settle()
        compose.onNodeWithText("1 queued").assertExists()
    }

    // MARK: what a role is offered (apiserver auth/team-role-cases.ts: a stop needs a MEMBER)

    private fun stopsAs(role: AccountRole?): List<Int> {
        val session = windowsSession("runningAndQueued")
        setTray(FakeDoor(session), openId = windowsSessionId, accounts = accountsAs(role), clock = { windowsNow })
        row().performClick(); settle()
        return listOf("RUNNING" to "stop", "QUEUED" to "stop-waiting").map { (state, tag) ->
            val id = session.single { it["state"]!!.jsonPrimitive.content == state }.id()
            compose.onNodeWithTag("sandbox-row:$id").assertExists()
            compose.onAllNodesWithTag("sandbox-row:$id:$tag").fetchSemanticsNodes().size
        }
    }

    @Test fun aPersonalAccountStopsItsSandboxes() = assertEquals(listOf(1, 1), stopsAs(null))
    @Test fun anOwnerStopsATeamsSandboxes() = assertEquals(listOf(1, 1), stopsAs(AccountRole.OWNER))
    @Test fun anAdminStopsATeamsSandboxes() = assertEquals(listOf(1, 1), stopsAs(AccountRole.ADMIN))
    @Test fun aMemberStopsATeamsSandboxes() = assertEquals(listOf(1, 1), stopsAs(AccountRole.MEMBER))
    @Test fun aViewerIsOfferedNoStop() = assertEquals(listOf(0, 0), stopsAs(AccountRole.VIEWER))

    // MARK: its place in the band

    @Test fun theRowStandsAfterTheCreatedTasksCardWhereTheAgentsRowStands() {
        val reader = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
            .map { File(it, "app/src/main/kotlin/io/orbitd/android/reader/SessionReader.kt") }.first { it.isFile }.readText()
        val tasks = reader.indexOf("SessionTasksCard(app, handle, route.id!!")
        val sandboxes = reader.indexOf("SandboxesTray(sandboxDoor")
        val worktree = reader.indexOf("WorktreeBar(worktree")
        assertTrue("all three are in the band: $tasks $sandboxes $worktree", tasks > 0 && sandboxes > 0 && worktree > 0)
        assertTrue("Tasks, then Sandboxes, then Worktree", tasks < sandboxes && sandboxes < worktree)
        assertEquals("one Sandboxes row", sandboxes, reader.lastIndexOf("SandboxesTray("))
    }

    // MARK: Windows, as a real apiserver answered it (windows-sandbox-wire.pg.spec.ts); web W7, the owner's W10 board

    private val windows: JsonObject by lazy {
        val file = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
            .map { File(it, WINDOWS_FIXTURE) }.first { it.isFile }
        Wire.json.parseToJsonElement(file.readText()).jsonObject
    }
    private fun windowsSession(scene: String) = windows[scene]!!.jsonObject["session"]!!.jsonArray.map { it.jsonObject }
    private val windowsSessionId get() = windows["sessionId"]!!.jsonPrimitive.content
    private val windowsNow: Instant
        get() = Instant.parse(windows["runningAndQueued"]!!.jsonObject["usage"]!!.jsonObject["asOf"]!!.jsonPrimitive.content)

    @Test fun windowsRowsSayTheMachineAndADiscardedOnesStateGoesOnItsSecondLine() {
        val session = windowsSession("runningAndQueued")
        setTray(FakeDoor(session), openId = windowsSessionId, clock = { windowsNow })
        row().performClick(); settle()
        compose.onNodeWithText("Windows · win11-dev · 2 cores · 8 GB memory · Waiting for room · position 2 · since", substring = true).assertExists()
        compose.onNodeWithText("Windows · win11-dev · 2 cores · 8 GB memory · 1h 15m left").assertExists()
        compose.onAllNodesWithText("GB disk", substring = true).assertCountEquals(0)
        compose.onAllNodesWithText("@cccccccccccc", substring = true).assertCountEquals(0)
        // A discarded one says why and when after the machine, under its head, not beside it (owner, W10 Q4).
        compose.onNodeWithText("Windows · win11-dev · 2 cores · 8 GB memory · Stopped: stopped by you · Files deleted 45m ago").assertExists()
        compose.onNodeWithText("Windows · win11-dev · 2 cores · 8 GB memory · Stopped: its time ran out · Files deleted 1h ago").assertExists()
        compose.onNodeWithText("Stopped: stopped by you · Files deleted 45m ago").assertDoesNotExist()
        compose.onNodeWithText("Check the Edge WebView2 login page").assertExists()
        // Live rows keep their state beside the head.
        compose.onNodeWithText("Running").assertExists()
        compose.onNodeWithText("Queued").assertExists()

        val running = session.single { it["state"]!!.jsonPrimitive.content == "RUNNING" }
        compose.onNodeWithTag("sandbox-row:${running.id()}:stop").performClick(); settle()
        compose.onNodeWithText("Stopping this Windows sandbox deletes its files and installed programs.").assertExists()
        compose.onNodeWithText("Its disk is kept for 30 days", substring = true).assertDoesNotExist()
    }

    @Test fun aWindowsResetReadsResettingAndAStopStopping() {
        setTray(FakeDoor(windowsSession("resettingAndStopping")), openId = windowsSessionId, clock = { windowsNow })
        row().performClick(); settle()
        compose.onNodeWithText("Resetting").assertExists()
        compose.onNodeWithText("Stopping").assertExists()
    }

    @Test fun theWindowsAssetCopyTheDeviceShotsReadIsTheSharedFixtureByteForByte() {
        val root = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
            .first { File(it, WINDOWS_FIXTURE).isFile }
        assertArrayEquals(File(root, WINDOWS_FIXTURE).readBytes(), File(root, WINDOWS_ASSET).readBytes())
    }

    // MARK: macOS, as a real apiserver answered it (macos-sandbox-clients.pg.spec.ts); board docs/mocks/macos-sandbox

    private val macos: JsonObject by lazy {
        val file = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
            .map { File(it, MACOS_FIXTURE) }.first { it.isFile }
        Wire.json.parseToJsonElement(file.readText()).jsonObject
    }
    private fun setMacosTray(scene: String) {
        val data = macos[scene]!!.jsonObject
        val now = Instant.parse(data["usage"]!!.jsonObject["asOf"]!!.jsonPrimitive.content)
        setTray(FakeDoor(data["session"]!!.jsonArray.map { it.jsonObject }), openId = macos["sessionId"]!!.jsonPrimitive.content, clock = { now })
        row().performClick(); settle()
    }

    @Test fun macosRowsSayTheMachineAndStopDeletesTheirFiles() {
        setMacosTray("runningAndQueued")
        compose.onNodeWithText("macOS · macos26-dev · 4 cores · 6 GB memory · Waiting for room · position 2 · since", substring = true).assertExists()
        compose.onNode(hasText("macOS · macos26-dev · 4 cores · 6 GB memory · started ", substring = true) and hasText(" · 1h 15m left", substring = true)).assertExists()
        compose.onNodeWithText("macOS · macos26-dev · 4 cores · 6 GB memory · Stopped: stopped by you · Files deleted 45m ago").assertExists()
        compose.onNodeWithText("macOS · macos26-dev · 4 cores · 6 GB memory · Stopped: its time ran out · Files deleted 1h ago").assertExists()
        compose.onNodeWithText("macOS · macos26-dev · 4 cores · 6 GB memory · Stopped · Files deleted 2h ago").assertExists()
        compose.onAllNodesWithText("GB disk", substring = true).assertCountEquals(0)

        val running = macos["runningAndQueued"]!!.jsonObject["session"]!!.jsonArray.map { it.jsonObject }.single { it["state"]!!.jsonPrimitive.content == "RUNNING" }
        compose.onNodeWithTag("sandbox-row:${running.id()}:stop").performClick(); settle()
        compose.onNodeWithText("Stopping this macOS sandbox deletes its files and installed programs.").assertExists()
        compose.onNodeWithText("Its disk is kept for 30 days", substring = true).assertDoesNotExist()
    }

    @Test fun aMacosResetReadsResettingAndAStopStopping() {
        setMacosTray("resettingAndStopping")
        compose.onNodeWithText("Resetting").assertExists()
        compose.onNodeWithText("Stopping").assertExists()
    }

    @Test fun aFailedMacosRowSaysTheMacIsLocked() {
        setMacosTray("locked")
        compose.onNodeWithText("Failed").assertExists()
        compose.onNodeWithText("The Mac that runs macOS sandboxes is locked. Unlock it, then create the sandbox again", substring = true).assertExists()
        compose.onAllNodesWithText("RESTORE_FAILED", substring = true).assertCountEquals(0)
    }

    private fun JsonObject.id() = this["id"]!!.jsonPrimitive.content

    /** When a run started, on the reader's clock, as the row says it. */
    private fun clock(iso: String) = DateTimeFormatter.ofPattern("HH:mm", Locale.US).format(Instant.parse(iso).atZone(ZoneId.systemDefault()))

    /** The captured purge date as the row says it, in whatever zone the tests run. */
    private fun keptUntil(row: JsonObject) = DateTimeFormatter.ofPattern("MMM d, yyyy", Locale.US)
        .format(Instant.parse(row["purgeAt"]!!.jsonPrimitive.content).atZone(ZoneId.systemDefault()))

    private companion object {
        const val FIXTURE = "src/web/src/test/sandboxPayloads.json"
        const val QUEUE_FIXTURE = "src/web/src/test/sandboxQueuePayloads.json"
        const val ASSET = "src/android/app/src/androidTest/assets/sandboxPayloads.json"
        const val WINDOWS_FIXTURE = "src/web/src/test/sandboxWindowsPayloads.json"
        const val MACOS_FIXTURE = "src/web/src/test/sandboxMacosPayloads.json"
        const val WINDOWS_ASSET = "src/android/app/src/androidTest/assets/sandboxWindowsPayloads.json"
    }
}

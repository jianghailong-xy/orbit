package io.orbitd.android

import io.orbitd.android.composer.ComposerMachine
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.directory.*
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.*
import org.junit.Test

/** docs/workspace-machines-design.md §2 and §9.2: the multi-machine fields of `GET /workspaces` as the server sends them (explicit
 * nulls included), the sidebar's machine badge, and a GitHub workspace with no machine still listed and openable. */
class WorkspaceMachinesModelTest {
    private fun workspace(json: String) = Wire.json.decodeFromString<DirectoryWorkspace>(json)
    private fun machine(id: String, runner: String, mode: String = "AUTO", clone: String = "READY", online: Boolean? = true) =
        """{"id":"$id","runnerId":"$runner","position":0,"schedulingMode":"$mode","workDir":null,"cloneState":"$clone","cloneError":null,
           "runner":{"id":"$runner","name":"$runner","displayName":null,"status":null,"online":$online,"lastHeartbeatAt":null,"capabilities":null}}"""
    private fun github(vararg machines: String, runnerId: String? = "r1") = workspace(
        """{"id":"w","name":"web","runnerId":${runnerId?.let { "\"$it\"" } ?: "null"},"source":"GITHUB","recommendedMachineId":null,
           "machines":[${machines.joinToString(",")}]}""")

    @Test fun theServersMachineRowsDecodeWithTheirNulls() {
        val w = github(machine("m1", "r1"), machine("m2", "r2", mode = "MANUAL", online = null))
        assertEquals(listOf("r1", "r2"), w.machines!!.map { it.runnerId })
        assertEquals(listOf(false, true), w.machines!!.map { it.manual })
        assertNull(w.machines!![1].runner!!.online)
        assertTrue(w.usesRunner("r2"))
        assertFalse(w.hasNoMachine)
    }

    @Test fun aWorkspaceBeforeMultiMachineHasNoBadge() {
        val legacy = workspace("""{"id":"w","name":"api","runnerId":"r1"}""")
        assertNull(legacy.machineBadge())
        assertNull("a machine workspace shows its runner, not a count",
            workspace("""{"id":"w","name":"api","runnerId":"r1","source":"MACHINE","machines":[${machine("m1", "r1")}]}""").machineBadge())
    }

    @Test fun theMachinesAreNamedInPriorityOrder() {
        val w = github(machine("m1", "cloud"), machine("m2", "r2"), machine("m3", "r3"))
        val runners = listOf(DirectoryRunner("cloud", "orbit-cloud-1", managed = true), DirectoryRunner("r2", "mac-studio"))
        // Orbit Cloud by its label; a runner the account list lacks by the machine's own runner.
        assertEquals(listOf("Orbit Cloud", "mac-studio", "r3"), w.machineNames(runners))
        assertEquals(emptyList<String>(), workspace("""{"id":"w","name":"api","runnerId":"r1","source":"MACHINE","machines":[${machine("m1", "r1")}]}""").machineNames(runners))
    }

    @Test fun theBadgeCountsMachinesAndWarnsWhenNoneCanTakeAuto() {
        assertNull("several healthy machines are listed on a long press, not counted",
            github(machine("m1", "r1"), machine("m2", "r2", online = false)).machineBadge())
        assertEquals(MachineBadge("2 machines", WorkspaceMachinesCopy.NO_AUTO_MACHINE),
            github(machine("m1", "r1", online = false), machine("m2", "r2", mode = "MANUAL")).machineBadge())
        assertNull("one healthy machine is named, not counted", github(machine("m1", "r1")).machineBadge())
        assertEquals(MachineBadge("1 machine", WorkspaceMachinesCopy.NO_AUTO_MACHINE), github(machine("m1", "r1", mode = "MANUAL")).machineBadge())
        assertEquals("a failed clone takes nothing", WorkspaceMachinesCopy.NO_AUTO_MACHINE,
            github(machine("m1", "r1", clone = "FAILED")).machineBadge()!!.warning)
        assertEquals("every Auto machine offline", WorkspaceMachinesCopy.NO_AUTO_MACHINE,
            github(machine("m1", "r1", online = false)).machineBadge()!!.warning)
        assertNull("an asleep Orbit Cloud wakes for the session", github(machine("m1", "r1", online = false)).machineBadge("r1"))
        assertEquals(MachineBadge("0 machines", WorkspaceMachinesCopy.NO_MACHINES_ATTACHED), github(runnerId = null).machineBadge())
        val zh = io.orbitd.android.core.i18n.OrbitL10n(io.orbitd.android.core.i18n.UiLanguage.ZH_HANS)
        assertEquals(zh.t(io.orbitd.android.core.i18n.generated.Projects.listNoMachines), github(runnerId = null).machineBadge(l10n = zh)!!.warning)
        assertEquals(zh.t(io.orbitd.android.core.i18n.generated.Projects.listNoAutoMachine), github(machine("m1", "r1", mode = "MANUAL")).machineBadge(l10n = zh)!!.warning)
    }

    /** §9.4: its last machine gone with its runner, a GitHub workspace keeps its place among the workspaces and opens. */
    @Test fun aGithubWorkspaceWithNoMachineStaysListedAndOpenable() {
        val empty = github(runnerId = null)
        assertTrue(empty.hasNoMachine)
        assertTrue(empty.isOpenable)
        assertFalse(workspace("""{"id":"c","name":"Config","runnerId":null}""").isOpenable)
        val ordered = orderedWorkspaces(listOf(
            workspace("""{"id":"c","name":"Config","runnerId":null,"createdAt":"2026-10-08T01:00:01.000Z"}"""),
            empty.copy(createdAt = "2026-10-08T01:00:03.000Z"),
        ))
        assertEquals("the openable one first, though newer", listOf("web", "Config"), ordered.map { it.name })
    }

    @Test fun machinePillShowsPickForMeAndFullSlotDetails() {
        val w = github(machine("m1", "HPC"), machine("m2", "Mac mini", mode = "MANUAL"))
        val hpc = w.machines!![0]
        val mac = w.machines!![1]
        val preview = ComposerMachine.Preview.of(Wire.json.decodeFromString<JsonObject>(
            """{"machineId":"m1","machines":[{"machineId":"m1","reason":"All of its slots are busy."},{"machineId":"m2","reason":"Manual only"}],
                "full":{"busy":8,"waiting":9,"total":8}}"""))

        assertEquals(ComposerMachine.SlotUse(busy = 8, waiting = 9, total = 8), preview.full)
        assertEquals("Pick for me · HPC", ComposerMachine.pillLabel(recommended = hpc, picked = null))
        assertEquals("HPC", ComposerMachine.pillLabel(recommended = hpc, picked = hpc))
        assertEquals("No machine ready", ComposerMachine.pillLabel(recommended = null, picked = null))

        assertEquals(preview.full, ComposerMachine.activeFull(recommended = hpc, picked = null, preview = preview))
        assertNull(ComposerMachine.activeFull(recommended = hpc, picked = hpc, preview = preview))

        assertEquals(
            "Now: HPC · all 8 slots busy, so it waits for one. No other machine can take it.",
            ComposerMachine.autoDetail(recommended = hpc, picked = null, preview = preview),
        )
        assertEquals(
            "Now: HPC · first ready machine in priority order",
            ComposerMachine.autoDetail(recommended = hpc, picked = hpc, preview = preview),
        )
        assertEquals(
            "Online · All 8 slots busy · 9 waiting",
            ComposerMachine.detailLine(hpc, null, ComposerMachine.machineReason(hpc, hpc, null, preview)),
        )
        val noWaiting = preview.copy(full = ComposerMachine.SlotUse(busy = 4, waiting = 0, total = 4))
        assertEquals(
            "Online · All 4 slots busy",
            ComposerMachine.detailLine(hpc, null, ComposerMachine.machineReason(hpc, hpc, null, noWaiting)),
        )
        assertEquals(
            "Online · Manual only",
            ComposerMachine.detailLine(mac, null, ComposerMachine.machineReason(mac, hpc, null, preview)),
        )
        assertEquals("Runs on HPC, picked automatically, all slots busy", WorkspaceMachinesCopy.runsAutomatically("HPC", full = true))
        assertEquals("Runs on HPC, picked automatically", WorkspaceMachinesCopy.runsAutomatically("HPC", full = false))
    }
}

package io.orbitd.android

import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.directory.*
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

    @Test fun theBadgeCountsMachinesAndWarnsWhenNoneCanTakeAuto() {
        assertEquals(MachineBadge("2 machines", null), github(machine("m1", "r1"), machine("m2", "r2", online = false)).machineBadge())
        assertNull("one healthy machine is named, not counted", github(machine("m1", "r1")).machineBadge())
        assertEquals(MachineBadge("1 machine", WorkspaceMachinesCopy.NO_AUTO_MACHINE), github(machine("m1", "r1", mode = "MANUAL")).machineBadge())
        assertEquals("a failed clone takes nothing", WorkspaceMachinesCopy.NO_AUTO_MACHINE,
            github(machine("m1", "r1", clone = "FAILED")).machineBadge()!!.warning)
        assertEquals("every Auto machine offline", WorkspaceMachinesCopy.NO_AUTO_MACHINE,
            github(machine("m1", "r1", online = false)).machineBadge()!!.warning)
        assertNull("an asleep Orbit Cloud wakes for the session", github(machine("m1", "r1", online = false)).machineBadge("r1"))
        assertEquals(MachineBadge("0 machines", WorkspaceMachinesCopy.NO_MACHINES_ATTACHED), github(runnerId = null).machineBadge())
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
}

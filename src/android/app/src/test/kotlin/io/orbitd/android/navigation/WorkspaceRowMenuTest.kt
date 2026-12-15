package io.orbitd.android.navigation

import io.orbitd.android.composer.ManagedRunner
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.directory.DirectoryWorkspace
import io.orbitd.android.navigation.WorkspaceRowItem.*
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Test

/** A drawer workspace row's long-press menu (board docs/mocks/workspace-row-menu): which entries, in which order. */
class WorkspaceRowMenuTest {
    private fun workspace(json: String) = Wire.json.decodeFromString<DirectoryWorkspace>(json)
    private val machine = """{"id":"m1","runnerId":"r1","schedulingMode":"AUTO","cloneState":"READY"}"""
    private fun managed(state: String, canWake: Boolean = true, runnerId: String = "cloud", desired: String = "SLEEPING") = ManagedRunner.status(
        Json.parseToJsonElement("""{"contractVersion":${ManagedRunner.CONTRACT_VERSION},"enabled":true,"revision":3,"managementState":"$state",
            "desiredState":"$desired","runnerId":"$runnerId","usable":false,"initialProvider":"claude",
            "actions":{"canEnsure":false,"canWake":$canWake,"canRetry":false}}"""))!!

    @Test fun aFolderWorkspaceOnARunner() =
        assertEquals(listOf(NEW_SESSION, DIVIDER, SETTINGS), workspaceRowMenu(workspace("""{"id":"w","name":"api","runnerId":"r1"}"""), null))

    @Test fun aGitHubWorkspaceWithMachines() = assertEquals(listOf(NEW_SESSION, DIVIDER, ADD_MACHINE, SETTINGS),
        workspaceRowMenu(workspace("""{"id":"w","name":"web","runnerId":null,"source":"GITHUB","machines":[$machine]}"""), null))

    @Test fun aGitHubWorkspaceWithNoMachineLeadsWithAddMachine() = assertEquals(listOf(ADD_MACHINE, DIVIDER, SETTINGS),
        workspaceRowMenu(workspace("""{"id":"w","name":"web","runnerId":null,"source":"GITHUB","machines":[]}"""), null))

    @Test fun aConfigOnlyWorkspaceHasOnlySettings() =
        assertEquals(listOf(SETTINGS), workspaceRowMenu(workspace("""{"id":"w","name":"notes","runnerId":null}"""), null))

    @Test fun anAsleepManagedRunnerOffersAWakeFirst() {
        val onCloud = workspace("""{"id":"w","name":"api","runnerId":"cloud"}""")
        assertEquals(listOf(WAKE, NEW_SESSION, DIVIDER, SETTINGS), workspaceRowMenu(onCloud, managed("SLEEPING")))
        assertEquals("going to sleep counts as asleep", listOf(WAKE, NEW_SESSION, DIVIDER, SETTINGS), workspaceRowMenu(onCloud, managed("DRAINING")))
    }

    @Test fun noWakeUnlessTheServerOffersOneForThisRunnerAsleep() {
        val onCloud = workspace("""{"id":"w","name":"api","runnerId":"cloud"}""")
        val plain = listOf(NEW_SESSION, DIVIDER, SETTINGS)
        assertEquals("no wake offered", plain, workspaceRowMenu(onCloud, managed("SLEEPING", canWake = false)))
        assertEquals("already waking", plain, workspaceRowMenu(onCloud, managed("SLEEPING", desired = "RUNNING")))
        assertEquals("awake", plain, workspaceRowMenu(onCloud, managed("READY")))
        assertEquals("another runner", plain, workspaceRowMenu(workspace("""{"id":"w","name":"api","runnerId":"r1"}"""), managed("SLEEPING")))
    }
}

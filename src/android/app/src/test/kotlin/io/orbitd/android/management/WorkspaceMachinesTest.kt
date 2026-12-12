package io.orbitd.android.management

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.cards.LocalSettingsAnchor
import io.orbitd.android.composer.ADD_MACHINE_ANCHOR
import io.orbitd.android.composer.ghShot
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.directory.WorkspaceMachinesCopy as Copy
import io.orbitd.android.ui.OrbitTheme
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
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
import org.robolectric.annotation.GraphicsMode

/**
 * Workspace settings → Machines (docs/workspace-machines-design.md §9.3, board docs/mocks/workspace-machines `machines`, `add`,
 * `add-existing`, `last`, `local-settings`, `empty-settings`): what a GitHub workspace's panel lists and writes, the last machine kept,
 * the panel opened from the composer's Add a machine, and a local-folder workspace's read-only card. Each state is drawn to a PNG.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = ManagementShellApplication::class, qualifiers = "w393dp-h1400dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class WorkspaceMachinesTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()
    private val fixture = ManagementFixture
    private val w = ManagementFixture.WORKSPACE

    @Before fun start() = fixture.reset()

    private fun api(): ManagementApi {
        val session = fixture.session()
        runBlocking { fixture.signIn(session) }
        return ManagementApi(session, (session.state.value as AuthState.SignedIn).handle)
    }
    private fun await(text: String) = compose.waitUntil(60_000) {
        compose.onAllNodesWithText(text, substring = true, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
    }
    private fun written(prefix: String) = fixture.bodies.filter { it.startsWith(prefix) }
    private fun settings(api: ManagementApi, anchor: String? = null, done: () -> Unit = {}) = compose.setContent {
        OrbitTheme(darkTheme = false) {
            CompositionLocalProvider(LocalSettingsAnchor provides anchor) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    Column { WorkspaceSettings(api, w, 0, done, {}, {}) }
                }
            }
        }
    }

    @Test fun aGithubWorkspaceListsItsMachinesInPriorityOrderAndWritesEachChange() {
        fixture.workspaceExtra = ""","source":"GITHUB","recommendedMachineId":"m1","machines":[${MACHINE_CLOUD},${MACHINE_MAC},${MACHINE_GPU}]"""
        val api = api()
        settings(api)
        await(Copy.attached(3))
        await(Copy.MACHINES_REORDER)
        await(Copy.FIRST_PRIORITY)
        await("Lab Mac"); await("macOS"); await(Copy.READY); await(Copy.FAILED)
        await(Copy.MANUAL_NOTE)
        // A path of their own each: the workspace's single Working directory is not offered beside them.
        compose.onAllNodesWithText("Working directory", useUnmergedTree = true).assertCountEquals(0)
        compose.onNodeWithTag("machine-remove:m1").assertIsEnabled()
        compose.onNodeWithTag("machine-handle:m2").assertExists()
        compose.onNodeWithTag("workspace-machines").performScrollTo()
        compose.ghShot("wm-01-machines")

        compose.onNodeWithTag("machine-retry:m3").performScrollTo().performClick()
        compose.waitUntil(30_000) { written("POST workspaces/$w/machines/m3/clone/retry").isNotEmpty() }

        compose.onNodeWithContentDescription(Copy.routing("Lab Mac")).performScrollTo().performClick()
        compose.onAllNodesWithText(Copy.MANUAL_ONLY).onLast().performClick()
        compose.waitUntil(30_000) { written("PATCH workspaces/$w/machines/m2").isNotEmpty() }
        assertEquals("""{"schedulingMode":"MANUAL"}""", written("PATCH workspaces/$w/machines/m2").single().substringAfter("m2 "))

        compose.onNodeWithTag("machine-remove:m3").performScrollTo().performClick()
        compose.waitUntil(30_000) { fixture.calls.contains("DELETE workspaces/$w/machines/m3") }
    }

    @Test fun addAMachineClonesByDefaultOrAttachesAFolderThatIsThere() {
        fixture.secondRunner = true
        fixture.workspaceExtra = ""","source":"GITHUB","machines":[{"id":"m1","runnerId":"${ManagementFixture.RUNNER}","position":0,"schedulingMode":"AUTO","workDir":"/home/dev/repos/orbit-docs","cloneState":"READY","cloneError":null,"runner":{"id":"${ManagementFixture.RUNNER}","name":"box","displayName":"Old alias","online":true,"capabilities":["os:linux"]}}]"""
        val api = api()
        settings(api)
        await(Copy.attached(1))
        await(Copy.LAST_MACHINE)
        compose.onNodeWithTag("machine-remove:m1").assertIsNotEnabled()
        compose.onNodeWithTag("machine-handle:m1").assertDoesNotExist()
        compose.ghShot("wm-02-last-machine")

        compose.onNodeWithTag("machines-add").performScrollTo().performClick()
        await(Copy.attachTo("Alpha"))
        // Only the machine not attached yet is offered.
        await("Spare box")
        await(Copy.clonesOnto("Spare box"))
        compose.ghShot("wm-03-add-machine")
        compose.onNodeWithTag("add-machine-existing").performClick()
        await(Copy.FOLDER_ROOTS)
        compose.onNodeWithTag("add-machine-confirm").assertIsNotEnabled()
        compose.onNodeWithTag("add-machine-folder").performTextInput("/home/dev/repos/orbit-docs")
        compose.ghShot("wm-04-add-existing-folder")
        compose.onNodeWithTag("add-machine-confirm").performClick()
        compose.waitUntil(30_000) { written("POST workspaces/$w/machines ").isNotEmpty() }
        assertEquals(buildJsonObject { put("runnerId", ManagementFixture.RUNNER_TWO); put("workDir", "/home/dev/repos/orbit-docs") },
            Json.parseToJsonElement(written("POST workspaces/$w/machines ").single().substringAfter("machines ")))
    }

    /** Runner deletion can leave a GitHub workspace with none (§9.3): it recovers in place, and the composer's Add a machine opens here. */
    @Test fun noMachinesRecoversInPlaceAndTheComposersRouteOpensAddAMachine() {
        fixture.workspaceExtra = ""","source":"GITHUB","machines":[]"""
        val api = api()
        settings(api, anchor = ADD_MACHINE_ANCHOR)
        // The composer's route opens the Add a machine step in place of the list; Cancel goes back to the empty list.
        await(Copy.ADD_MACHINE_TITLE)
        compose.onNodeWithTag("add-machine-form").assertExists()
        compose.onAllNodesWithText(Copy.CANCEL).onLast().performClick()
        await(Copy.NO_MACHINES)
        compose.onNodeWithTag("machines-add").assertIsEnabled()
        compose.ghShot("wm-05-no-machines")
    }

    @Test fun aLocalFolderWorkspaceShowsItsOneMachineReadOnly() {
        fixture.workspaceExtra = ""","source":"MACHINE","machines":[{"id":"m1","runnerId":"${ManagementFixture.RUNNER}","position":0,"schedulingMode":"AUTO","workDir":"/Users/dev/repos/orbit-docs","cloneState":null,"runner":{"id":"${ManagementFixture.RUNNER}","name":"lab","displayName":"Lab Mac","online":true,"capabilities":["os:darwin","dir-probe/v1"]}}]"""
        var done = 0
        val api = api()
        settings(api) { done++ }
        await(Copy.LOCAL_ONE_MACHINE)
        await("Lab Mac"); await("~/repos/orbit-docs")
        compose.onAllNodesWithText(Copy.REMOVE, useUnmergedTree = true).assertCountEquals(0)
        compose.onAllNodesWithText(Copy.ADD_MACHINE_BUTTON, useUnmergedTree = true).assertCountEquals(0)
        compose.onAllNodesWithText(Copy.FIRST_PRIORITY, useUnmergedTree = true).assertCountEquals(0)
        compose.onNodeWithTag("workspace-machines").performScrollTo()
        compose.ghShot("wm-06-local-folder")
        // Saving the form writes no single path over the machine's own.
        compose.onNode(hasSetTextAction() and hasText("Name")).performTextReplacement("Docs")
        compose.onNodeWithText("Done").performClick()
        compose.waitUntil(30_000) { done == 1 }
        assertFalse(written("PATCH workspaces/$w ").single().contains("workDir"))
    }

    @Test fun theLogicNamesChipsClonesAndOrder() {
        val machine = WorkspaceMachinesLogic.workspace(Json.parseToJsonElement("""{"id":"w","name":"n","source":"GITHUB","machines":[$MACHINE_GPU]}""").jsonObject)!!
            .machines!!.single()
        assertEquals(listOf("Linux", "GPU"), WorkspaceMachinesLogic.chips(machine))
        assertEquals("Cloning 42%", WorkspaceMachinesLogic.cloneLabel("CLONING", 42))
        assertEquals(Copy.CLONING, WorkspaceMachinesLogic.cloneLabel("CLONING", null))
        assertNull(WorkspaceMachinesLogic.cloneLabel(null, null))
        assertEquals(listOf("b", "a", "c"), WorkspaceMachinesLogic.reordered(listOf("a", "b", "c"), 0, 1))
        assertEquals(listOf("c", "a", "b"), WorkspaceMachinesLogic.reordered(listOf("a", "b", "c"), 2, 0))
        assertNull(WorkspaceMachinesLogic.reordered(listOf("a", "b"), 1, 1))
        assertNull(WorkspaceMachinesLogic.reordered(listOf("a", "b"), 1, 2))
        assertEquals(buildJsonObject { put("runnerId", "r") }, WorkspaceMachinesLogic.attachBody("r", "  "))
        assertEquals(buildJsonObject { put("runnerId", "r"); put("workDir", "/x") }, WorkspaceMachinesLogic.attachBody("r", " /x "))
    }

    private companion object {
        val MACHINE_CLOUD = """{"id":"m1","runnerId":"${ManagementFixture.RUNNER}","position":0,"schedulingMode":"AUTO","workDir":"/home/orbit/repos/orbit-docs","cloneState":"READY","cloneError":null,"env":null,"runner":{"id":"${ManagementFixture.RUNNER}","name":"box","displayName":"Orbit Cloud","status":"ONLINE","online":false,"lastHeartbeatAt":null,"capabilities":["os:linux","clone-workdir/v1"]}}"""
        val MACHINE_MAC = """{"id":"m2","runnerId":"r-mac","position":1,"schedulingMode":"AUTO","workDir":"/Users/dev/Development/orbit-docs","cloneState":"CLONING","cloneError":null,"runner":{"id":"r-mac","name":"lab","displayName":"Lab Mac","online":true,"capabilities":["os:darwin"]}}"""
        val MACHINE_GPU = """{"id":"m3","runnerId":"r-gpu","position":2,"schedulingMode":"MANUAL","workDir":"/home/dev/repos/orbit-docs","cloneState":"FAILED","cloneError":"auth","runner":{"id":"r-gpu","name":"render","displayName":"Render Station","online":false,"capabilities":["os:linux","gpu","dir-probe/v1"]}}"""
    }
}

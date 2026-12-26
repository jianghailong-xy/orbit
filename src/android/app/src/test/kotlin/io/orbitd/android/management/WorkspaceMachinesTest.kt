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
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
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
        await(Copy.MACHINES_REORDER)
        // One status each: Lab Mac is up and cloning, Orbit Cloud and Render Station are off (the failed clone is said under it).
        await("Lab Mac"); await("macOS"); await(Copy.CLONING_NOW); await(Copy.cloneFailure("auth"))
        compose.onNodeWithTag("machine-status:m1").assertTextContains(Copy.OFFLINE, substring = true)
        // Ranks: the Auto machines 1 and 2, the Manual only one none.
        compose.onNodeWithContentDescription(Copy.priority(2), useUnmergedTree = true).assertExists()
        compose.onNodeWithContentDescription(Copy.MANUAL_RANK, useUnmergedTree = true).assertExists()
        // The routing menu says what Manual only means; the card carries no note about it (web, iOS).
        compose.onAllNodesWithText("Manual-only machines", substring = true).assertCountEquals(0)
        // A path of their own each: the workspace's single Working directory is not offered beside them.
        compose.onAllNodesWithText("Working directory", useUnmergedTree = true).assertCountEquals(0)
        compose.onNodeWithTag("machine-more:m1").performScrollTo().performClick()
        compose.onNodeWithTag("machine-remove:m1").assertIsEnabled()
        compose.onNodeWithText(Copy.MOVE_UP).assertIsNotEnabled()
        compose.onNodeWithText(Copy.MOVE_DOWN).performClick()
        compose.waitUntil(30_000) { written("POST workspaces/$w/machines/reorder").isNotEmpty() }
        compose.onNodeWithTag("machine-handle:m2").assertExists()
        compose.onNodeWithTag("workspace-machines").performScrollTo()
        compose.ghShot("wm-01-machines")

        compose.onNodeWithTag("machine-retry:m3").performScrollTo().performClick()
        compose.waitUntil(30_000) { written("POST workspaces/$w/machines/m3/clone/retry").isNotEmpty() }

        compose.onNodeWithContentDescription(Copy.routing("Lab Mac")).performScrollTo().performClick()
        compose.onAllNodesWithText(Copy.MANUAL_ONLY).onLast().performClick()
        compose.waitUntil(30_000) { written("PATCH workspaces/$w/machines/m2").isNotEmpty() }
        assertEquals("""{"schedulingMode":"MANUAL"}""", written("PATCH workspaces/$w/machines/m2").single().substringAfter("m2 "))

        compose.onNodeWithTag("machine-more:m3").performScrollTo().performClick()
        compose.onNodeWithTag("machine-remove:m3").performClick()
        compose.waitUntil(30_000) { fixture.calls.contains("DELETE workspaces/$w/machines/m3") }
    }

    @Test fun addAMachineClonesByDefaultOrAttachesAFolderThatIsThere() {
        fixture.secondRunner = true
        fixture.workspaceExtra = ""","source":"GITHUB","machines":[{"id":"m1","runnerId":"${ManagementFixture.RUNNER}","position":0,"schedulingMode":"AUTO","workDir":"/home/dev/repos/orbit-docs","cloneState":"READY","cloneError":null,"runner":{"id":"${ManagementFixture.RUNNER}","name":"box","displayName":"Old alias","online":true,"capabilities":["os:linux"]}}]"""
        val api = api()
        settings(api)
        await(Copy.LAST_MACHINE)
        compose.onNodeWithTag("machine-status:m1").assertTextContains(Copy.READY, substring = true)
        compose.onNodeWithTag("machine-more:m1").performScrollTo().performClick()
        compose.onNodeWithTag("machine-remove:m1").assertIsNotEnabled()
        compose.onNodeWithTag("machine-remove:m1").performClick()
        compose.waitForIdle()
        assertTrue(fixture.calls.none { it.startsWith("DELETE workspaces/$w/machines") })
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

    /** Add a machine lists Orbit Cloud first and chosen, each machine with its OS, providers and status (web `MachineChoice`). */
    @Test fun addAMachineListsOrbitCloudFirstWithEachMachinesStatus() {
        fixture.secondRunner = true
        fixture.runnerOrder = listOf(ManagementFixture.RUNNER, ManagementFixture.RUNNER_TWO, ManagementFixture.CLOUD_RUNNER)
        fixture.runnerTwoExtra = ""","capabilities":["os:linux","provider:claude","provider:codex"]"""
        fixture.cloudRunnerExtra = ""","capabilities":["os:linux","provider:claude","provider:codex","provider:opencode"]"""
        fixture.workspaceExtra = ""","source":"GITHUB","machines":[{"id":"m1","runnerId":"${ManagementFixture.RUNNER}","position":0,"schedulingMode":"AUTO","workDir":"/home/dev/repos/orbit-docs","cloneState":"READY","cloneError":null,"runner":{"id":"${ManagementFixture.RUNNER}","name":"box","online":true,"capabilities":["os:linux"]}}]"""
        val api = api()
        settings(api)
        await(Copy.LAST_MACHINE)
        compose.onNodeWithTag("machines-add").performScrollTo().performClick()
        // Orbit Cloud leads and is the one chosen.
        await(Copy.clonesOnto("Orbit Cloud"))
        compose.onNodeWithTag("add-machine-picker").assertTextContains("Orbit Cloud", substring = true)
        compose.onNodeWithTag("add-machine-picker").performClick()
        await("Claude, Codex, OpenCode")
        val options = compose.onAllNodes(hasTestTag("add-machine-option:${ManagementFixture.CLOUD_RUNNER}") or
            hasTestTag("add-machine-option:${ManagementFixture.RUNNER_TWO}")).fetchSemanticsNodes()
            .sortedBy { it.boundsInRoot.top }.map { it.config[androidx.compose.ui.semantics.SemanticsProperties.TestTag] }
        assertEquals(listOf("add-machine-option:${ManagementFixture.CLOUD_RUNNER}", "add-machine-option:${ManagementFixture.RUNNER_TWO}"), options)
        // TalkBack reads each option as one node: the machine, its OS and providers, and its status.
        compose.onNodeWithTag("add-machine-option:${ManagementFixture.RUNNER_TWO}")
            .assertTextEquals("Spare box", "Linux", "Claude, Codex", Copy.ONLINE)
        compose.onNodeWithTag("add-machine-picker").assertTextContains(Copy.ONLINE, substring = true)
        compose.ghShot("wm-07-add-machine-open")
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
        compose.onAllNodesWithTag("machine-more:m1", useUnmergedTree = true).assertCountEquals(0)
        compose.onAllNodesWithContentDescription(Copy.priority(1), useUnmergedTree = true).assertCountEquals(0)
        compose.onNodeWithTag("workspace-machines").performScrollTo()
        compose.ghShot("wm-06-local-folder")
        // Saving the form writes no single path over the machine's own.
        compose.onNode(hasSetTextAction() and hasText("Name")).performTextReplacement("Docs")
        compose.onNode(hasSetTextAction() and hasText("Name")).performImeAction()
        compose.waitUntil(30_000) { written("PATCH workspaces/$w ").isNotEmpty() }
        assertFalse(written("PATCH workspaces/$w ").single().contains("workDir"))
    }

    @Test fun theLogicNamesOsProvidersRanksStatusAndOrder() {
        val machines = WorkspaceMachinesLogic.workspace(Json.parseToJsonElement(
            """{"id":"w","name":"n","source":"GITHUB","machines":[$MACHINE_MAC,$MACHINE_GPU,$MACHINE_CLOUD]}""").jsonObject)!!.machines!!
        assertEquals("Linux", WorkspaceMachinesLogic.os(machines[1]))
        assertEquals(listOf("Claude", "DeepSeek Harness", "Newengine"), WorkspaceMachinesLogic.providers(machines[0]))
        assertEquals(listOf(1, null, 2), WorkspaceMachinesLogic.ranks(machines))
        fun status(online: Boolean, presence: String, state: String?, clones: Boolean = true, progress: Int? = null) =
            WorkspaceMachinesLogic.status(online, presence, state, clones, progress).let { it.label to it.tone }
        assertEquals(Copy.OFFLINE to WorkspaceMachinesLogic.Tone.OFF, status(false, Copy.OFFLINE, "FAILED"))
        assertEquals(Copy.CLONE_FAILED to WorkspaceMachinesLogic.Tone.ERROR, status(true, Copy.ONLINE, "FAILED"))
        assertEquals("Cloning 42%" to WorkspaceMachinesLogic.Tone.BUSY, status(true, Copy.ONLINE, "CLONING", progress = 42))
        assertEquals(Copy.CLONING_NOW to WorkspaceMachinesLogic.Tone.BUSY, status(true, Copy.ONLINE, "CLONING"))
        assertEquals(Copy.WAITING_TO_CLONE to WorkspaceMachinesLogic.Tone.BUSY, status(true, Copy.ONLINE, "PENDING"))
        assertEquals(Copy.READY to WorkspaceMachinesLogic.Tone.READY, status(true, Copy.ONLINE, "READY"))
        assertEquals(Copy.READY to WorkspaceMachinesLogic.Tone.READY, status(true, Copy.ONLINE, "PENDING", clones = false))
        assertEquals("Running" to WorkspaceMachinesLogic.Tone.READY, status(true, "Running", null))
        assertEquals("Couldn't clone: auth", Copy.cloneFailure("auth"))
        assertEquals(Copy.CLONE_FAILURE, Copy.cloneFailure(""))
        assertEquals(listOf("b", "a", "c"), WorkspaceMachinesLogic.reordered(listOf("a", "b", "c"), 0, 1))
        assertEquals(listOf("c", "a", "b"), WorkspaceMachinesLogic.reordered(listOf("a", "b", "c"), 2, 0))
        assertNull(WorkspaceMachinesLogic.reordered(listOf("a", "b"), 1, 1))
        assertNull(WorkspaceMachinesLogic.reordered(listOf("a", "b"), 1, 2))
        assertEquals(Copy.ONLINE to WorkspaceMachinesLogic.Tone.READY, WorkspaceMachinesLogic.choiceStatus(false, null).let { it.label to it.tone })
        assertEquals(Copy.OFFLINE to WorkspaceMachinesLogic.Tone.OFF, WorkspaceMachinesLogic.choiceStatus(true, null).let { it.label to it.tone })
        val runners = listOf("""{"id":"a","name":"a"}""", """{"id":"c","name":"c","managed":true}""", """{"id":"b","name":"b"}""")
            .map { Json.parseToJsonElement(it).jsonObject }
        assertEquals(listOf("c", "a", "b"), WorkspaceMachinesLogic.unattached(runners, emptyList()).map { it.text("id") })
        assertEquals(buildJsonObject { put("runnerId", "r") }, WorkspaceMachinesLogic.attachBody("r", "  "))
        assertEquals(buildJsonObject { put("runnerId", "r"); put("workDir", "/x") }, WorkspaceMachinesLogic.attachBody("r", " /x "))
    }

    /** The whole form as iOS draws it (board docs/mocks/workspace-settings-redesign): Worktree isolation under Sessions, saved at once
     *  like the runner page's switch, a text routing menu and a ringed ⋯ on each row, and Delete workspace in Danger zone. */
    @Test fun theFormHasIosSectionsAndControls() {
        fun ready(id: String, runner: String, name: String, os: String, dir: String) = """{"id":"$id","runnerId":"$runner","position":0,""" +
            """"schedulingMode":"AUTO","workDir":"$dir","cloneState":"READY","cloneError":null,"runner":{"id":"$runner","name":"$name",""" +
            """"displayName":"$name","online":true,"capabilities":["os:$os","provider:claude","provider:codex"]}}"""
        fixture.workspaceExtra = ""","source":"GITHUB","enableWorktree":true,"repoUrl":"https://github.com/acme/orbit.git",""" +
            """"landing":{"mode":"PUSH_AS_ME","pushAsMe":{"available":true},"lastRefusal":null},"machines":[""" +
            ready("m1", ManagementFixture.RUNNER, "Orbit Cloud", "linux", "/home/orbit/orbit") + "," +
            ready("m2", "r-mac", "Studio Mac mini", "darwin", "/Users/me/orbit") + "]"
        val api = api()
        settings(api)
        await("Studio Mac mini"); await("Claude, Codex")
        compose.onNodeWithContentDescription(Copy.routing("Orbit Cloud")).assertHasClickAction()
        compose.onNodeWithTag("machine-more:m2").assertHasClickAction()
        compose.onNodeWithTag("worktree-isolation:$w").performScrollTo().assertIsOn()
        compose.onNodeWithText("Each session runs in its own git worktree.").assertExists()
        compose.onNodeWithText("Delete workspace").performScrollTo().assertHasClickAction()
        // Landing's header sits above its card, not under it.
        compose.onNodeWithText(io.orbitd.android.core.cards.WorkspaceLandingWords.SECTION).performScrollTo().assertIsDisplayed()
        compose.onAllNodesWithText("Delete agent").assertCountEquals(0)
        // The sections' order, as the web's: General, Landing, Machines, Sessions.
        val tops = listOf("General", io.orbitd.android.core.cards.WorkspaceLandingWords.SECTION, Copy.MACHINES, "Sessions")
            .map { compose.onAllNodesWithText(it)[0].fetchSemanticsNode().positionInRoot.y }
        assertEquals(tops.sorted(), tops)
        compose.onNodeWithTag("workspace-machines").performScrollTo()
        compose.ghShot("wm-07-form")
    }

    /** The rows say what the web's panel says (board docs/mocks/workspace-settings-redesign). */
    @Test fun theRowsWordsAreTheWebPanels() {
        val root = generateSequence(java.io.File(System.getProperty("user.dir"))) { it.parentFile }
            .first { java.io.File(it, "src/web/src/components/settings").isDirectory }
        val web = java.io.File(root, "src/web/src/components/settings/WorkspaceMachinesPanel.tsx").readText()
        // The panel draws each word from the catalog: the same key, and this copy is that key's English.
        val en = io.orbitd.android.core.i18n.OrbitL10n(io.orbitd.android.core.i18n.UiLanguage.EN)
        val zh = io.orbitd.android.core.i18n.OrbitL10n(io.orbitd.android.core.i18n.UiLanguage.ZH_HANS)
        listOf(
            Projects.machinePanelLastMachine to Copy.LAST_MACHINE,
            Projects.machinePanelAutoHint to Copy.AUTO_TIP,
            Projects.machinePanelManualHint to Copy.MANUAL_TIP,
            Projects.machinePanelManualNever to Copy.MANUAL_RANK,
            Projects.machinePanelRemove to Copy.REMOVE,
            Common.retry to Copy.RETRY,
            Projects.machinePanelAdd to Copy.ADD_MACHINE_BUTTON,
            Projects.landingPageReady to Copy.READY,
            Settings.machineSetupCloneWaiting to Copy.WAITING_TO_CLONE,
            Projects.machinePanelCloning to Copy.CLONING_NOW,
            Sessions.pickerMachineCloneFailed to Copy.CLONE_FAILED,
            Projects.machinePanelCloneFailed to Copy.CLONE_FAILURE,
        ).forEach { (key, words) ->
            assertTrue("the web panel draws $key", web.contains("'$key'"))
            assertEquals(en.t(key), words)
            assertNotEquals("$key has no Chinese of its own", words, zh.t(key))
        }
        assertEquals("无法移除最后一台机器。请改为删除工作区。", zh.t(Projects.machinePanelLastMachine))
        assertTrue("the web panel names DeepSeek Harness", web.contains("dsh: 'DeepSeek Harness'"))
    }

    private companion object {
        val MACHINE_CLOUD = """{"id":"m1","runnerId":"${ManagementFixture.RUNNER}","position":0,"schedulingMode":"AUTO","workDir":"/home/orbit/repos/orbit-docs","cloneState":"READY","cloneError":null,"env":null,"runner":{"id":"${ManagementFixture.RUNNER}","name":"box","displayName":"Orbit Cloud","status":"ONLINE","online":false,"lastHeartbeatAt":null,"capabilities":["os:linux","clone-workdir/v1"]}}"""
        val MACHINE_MAC = """{"id":"m2","runnerId":"r-mac","position":1,"schedulingMode":"AUTO","workDir":"/Users/dev/Development/orbit-docs","cloneState":"CLONING","cloneError":null,"runner":{"id":"r-mac","name":"lab","displayName":"Lab Mac","online":true,"capabilities":["os:darwin","provider:claude","provider:dsh","provider:newengine"]}}"""
        val MACHINE_GPU = """{"id":"m3","runnerId":"r-gpu","position":2,"schedulingMode":"MANUAL","workDir":"/home/dev/repos/orbit-docs","cloneState":"FAILED","cloneError":"auth","runner":{"id":"r-gpu","name":"render","displayName":"Render Station","online":false,"capabilities":["os:linux","gpu","dir-probe/v1"]}}"""
    }
}

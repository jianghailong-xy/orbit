package io.orbitd.android.increments

import androidx.compose.ui.test.*
import androidx.test.ext.junit.runners.AndroidJUnit4
import io.orbitd.android.startNewSession
import okhttp3.mockwebserver.MockResponse
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Multi-machine workspaces on a device (docs/workspace-machines-design.md §9, board docs/mocks/workspace-machines): a GitHub workspace
 * on three machines — the new session's machine pill reading the server's recommendation and its menu, then Workspace Settings →
 * Machines and its Add a machine step — and the same workspace once its last machine went with its runner (§9.4).
 */
@RunWith(AndroidJUnit4::class)
class WorkspaceMachinesDeviceTest : IncrementDeviceTest() {
    private val mac = "34A15cRunnerMacStudio1"
    private val gpu = "34A15cRunnerGpuBox0001"
    private val spare = "34A15cRunnerSpare00001"
    override val ids get() = listOf(workspace, runner, mac, gpu, spare)
    private var attached = true

    private fun machine(id: String, runnerId: String, name: String, position: Int, online: Boolean, mode: String = "AUTO",
        clone: String = "READY", error: String? = null, caps: String = "[]") =
        """{"id":"$id","runnerId":"$runnerId","position":$position,"schedulingMode":"$mode","workDir":"/home/orbit/orbit-repos/orbit-web",
            "cloneState":"$clone","cloneError":${error?.let(::quote) ?: "null"},"runner":{"id":"$runnerId","name":"$name","displayName":null,
            "status":"${if (online) "ONLINE" else "OFFLINE"}","online":$online,"lastHeartbeatAt":"${ago(if (online) 0 else 180)}","capabilities":$caps}}"""
    private val machines get() = if (!attached) "[]" else listOf(
        machine("m1", mac, "mac-studio", 0, true, caps = """["os:darwin"]"""),
        machine("m2", runner, "Fixture runner", 1, true, caps = """["os:linux","gpu"]"""),
        machine("m3", gpu, "gpu-box", 2, false, mode = "MANUAL", clone = "FAILED", error = "git clone: could not resolve host"),
    ).joinToString(",", "[", "]")

    override fun workspaceJson() = """{"id":"$workspace","name":"orbit-web","runnerId":${if (attached) "\"$mac\"" else "null"},"enabled":true,
        "position":0,"provider":"claude","model":"claude-opus-5-5","createdAt":"2026-10-01T01:00:00.000Z","source":"GITHUB",
        "repoUrl":"https://github.com/orbit-labs/orbit-web.git","recommendedMachineId":${if (attached) "\"m1\"" else "null"},"machines":$machines}"""
    private fun runner(id: String, name: String, online: Boolean) = """{"id":"$id","name":"$name","online":$online,
        "status":"${if (online) "ONLINE" else "OFFLINE"}","version":"0.1.262","engines":[{"engine":"claude","installed":true,"auth":"yes"}],
        "modelCatalog":{"claude":[{"value":"claude-opus-5-5","label":"Opus 5.5"}]}}"""

    override fun answer(req: Req): MockResponse? = when {
        req.path == "runners" -> json(listOf(runnerJson(), runner(mac, "mac-studio", true), runner(gpu, "gpu-box", false),
            runner(spare, "build-01", true)).joinToString(",", "[", "]"))
        req.path == "workspaces/$workspace/resolve-machine" -> json("""{"machineId":"m1","runnerId":"$mac","reason":"First online Auto machine",
            "machines":[{"machineId":"m1","reason":"First online Auto machine"},{"machineId":"m2","reason":"Second in priority"},
            {"machineId":"m3","reason":"Manual only"}]}""")
        else -> null
    }

    /** The drawer's row for the workspace, from the signed-in root: its machine count in the runner's place (§9.2). Closed again with Back. */
    private fun drawer(label: String, shot: String) {
        compose.onAllNodesWithContentDescription("Open navigation").onFirst().performClick(); settle()
        await("the drawer's machine badge") { says("workspace-machines", label) }
        capture(shot)
        back(); settle()
    }

    /** The drawer's row for a workspace on several healthy machines names none; a long press opens its menu (board
     * docs/mocks/workspace-row-menu): New session, then Add machine… and Settings. */
    private fun drawerMachineNames(shot: String) {
        compose.onAllNodesWithContentDescription("Open navigation").onFirst().performClick(); settle()
        await("the drawer's workspace row") { exists(hasText("orbit-web"), unmerged = true) }
        verify("no count in the row", !exists(hasTestTag("workspace-machines"), unmerged = true))
        compose.onAllNodesWithText("orbit-web").onFirst().performTouchInput { longClick() }; settle()
        awaitTag("workspace-row-menu")
        verify("the row's menu", listOf("New session", "Add machine…", "Settings").all {
            exists(hasText(it) and hasAnyAncestor(hasTestTag("workspace-row-menu")), unmerged = true) })
        capture(shot)
        // The menu is a popup window: a real Back key reaches it, the activity's dispatcher would close the drawer under it.
        androidx.test.platform.app.InstrumentationRegistry.getInstrumentation().uiAutomation
            .executeShellCommand("input keyevent KEYCODE_BACK").close()
        await("the row's menu closed") { !exists(hasTestTag("workspace-row-menu"), unmerged = true) }
        back(); settle()
    }

    @Test fun theMachinePillAndTheMachinesPanel() = journey {
        signIn()
        drawerMachineNames("wm-drawer-machine-names")
        open("orbit-workspace:$workspace")
        compose.startNewSession()
        awaitTag("new-session-machine")
        await("the recommendation read") { calls.any { it == "POST workspaces/$workspace/resolve-machine" } }
        verify("the machine pill shows Pick for me with the recommended machine",
            says("new-session-machine", "Pick for me · mac-studio", substring = true))
        capture("wm-composer-auto")
        compose.onNodeWithTag("new-session-machine", useUnmergedTree = true).performClick(); settle()
        awaitTag("new-session-machine-menu")
        verify("the menu opens with Pick for me", exists(hasText("Pick for me") and hasAnyAncestor(hasTestTag("new-session-machine-menu")),
            unmerged = true))
        capture("wm-composer-menu")
        compose.onAllNodes(hasText("Fixture runner", substring = true) and hasAnyAncestor(hasTestTag("new-session-machine-menu")))
            .onFirst().performClick(); settle()
        verify("the pick shows on the pill", says("new-session-machine", "Fixture runner", substring = true))
        capture("wm-composer-override")
        back(); settle()
        open("orbit-workspace:$workspace")
        compose.onAllNodes(hasContentDescription("Session scope", substring = true)).onFirst().performClick(); settle()
        compose.onNodeWithText("Settings").performClick(); settle()
        awaitTag("workspace-machine:m1")
        verify("the failed clone offers Retry", exists(hasTestTag("machine-retry:m3"), unmerged = true))
        capture("wm-settings-machines")
        compose.onNodeWithTag("machines-add", useUnmergedTree = true).performScrollTo().performClick(); settle()
        awaitTag("add-machine-form")
        verify("only the unattached machine is offered", says("add-machine-form", "build-01", substring = true))
        capture("wm-add-machine")
    }

    @Test fun aWorkspaceWithNoMachine() = journey {
        attached = false
        signIn()
        drawer("0 machines", "wm-drawer-no-machines")
        open("orbit-workspace:$workspace")
        compose.startNewSession()
        awaitTag("empty-machine-workspace")
        verify("the composer is the notice, not a box to type in", exists(hasTestTag("empty-machine-composer"), unmerged = true) &&
            !exists(hasTestTag("composer-input"), unmerged = true))
        capture("wm-empty-composer")
        compose.onNodeWithTag("empty-machine-add", useUnmergedTree = true).performClick(); settle()
        awaitTag("add-machine-form")
        capture("wm-empty-add-machine")
    }
}

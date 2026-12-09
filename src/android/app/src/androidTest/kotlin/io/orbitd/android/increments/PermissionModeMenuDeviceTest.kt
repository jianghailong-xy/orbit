package io.orbitd.android.increments

import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.test.ext.junit.runners.AndroidJUnit4
import okhttp3.mockwebserver.MockResponse
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The composer's Mode capsule and its menu on the emulator, beside the board docs/mocks/permission-mode-actual (frames 03-android-01,
 * 02, 04 and 09): the capsule is a bordered pill with ▾ — amber-bordered with its dot where a gap stands — and its menu lists Default,
 * Plan, Accept Edits, Auto, Don't Ask and Bypass, Bypass greyed with why on this root runner, the ticked row tinted, opening at the
 * toolbar's left above the capsule. The runner's catalogue and the sessions' mode facts are the ones a real apiserver answered
 * (core/src/test/resources/wire/permission-mode, root-runner and no-auto-model).
 */
@RunWith(AndroidJUnit4::class)
class PermissionModeMenuDeviceTest : IncrementDeviceTest() {
    private val running = "35PermModeMenuAuto01"
    private val gap = "35PermModeMenuGap001"
    override val ids get() = listOf(workspace, runner, running, gap)

    override fun runnerJson() = """{"id":"$runner","name":"workstation-gpu","online":true,"status":"ONLINE","version":"0.1.262",
        "runsAsRoot":true,
        "engines":[{"engine":"claude","installed":true,"auth":"yes","accounts":[{"id":"default","home":"/root/.claude","auth":"yes","activeSessions":0}]}],
        "modelCatalog":{"claude":[
          {"label":"Opus 5.5","value":"claude-opus-5-5","permissionModes":["default","acceptEdits","plan","dontAsk","bypassPermissions","auto"],"reasoningLevels":["low","medium","high","max"]},
          {"label":"Haiku 4.5","value":"claude-haiku-4-5","permissionModes":["default","acceptEdits","plan","dontAsk","bypassPermissions"],"reasoningLevels":["low","medium","high"]}]}}"""

    override fun workspaceJson() = """{"id":"$workspace","name":"orbit","runnerId":"$runner","enabled":true,"position":0,
        "provider":"claude","model":"claude-opus-5-5","effort":"max","permissionMode":"auto","createdAt":"2026-10-01T01:00:00.000Z"}"""

    private fun detail(id: String, model: String, effort: String, actual: String, changes: String) = """{
        "id":"$id","title":"Staging migration check","status":"AWAITING_INPUT","runStatus":"AWAITING_INPUT","runState":"AWAITING_INPUT",
        "lifecycleState":"OPEN","phase":"AWAITING_INPUT",
        "provider":"claude","engine":"claude","model":"$model","effort":"$effort","permissionMode":"auto",
        "actualPermissionMode":"$actual","actualPermissionModeAt":"${ago(5)}","permissionModeChanges":$changes,
        "assignedRunnerId":"$runner","agent":{"id":"$workspace","name":"orbit"},"agentId":"$workspace",
        "createdAt":"${ago(30)}","lastTurnAt":"${ago(5)}",
        "capabilities":{"canSend":true,"canResume":false,"canComplete":true},"tags":[],"pendingApprovals":0}"""

    private fun runningJson() = detail(running, "claude-opus-5-5", "max", "auto",
        """[{"fromMode":null,"toMode":"auto","cause":"CLAIM","client":null,"at":"${ago(6)}","seq":1}]""")
    private fun gapJson() = detail(gap, "claude-haiku-4-5", "high", "default",
        """[{"fromMode":null,"toMode":"auto","cause":"CLAIM","client":null,"at":"${ago(7)}","seq":1},
            {"fromMode":"auto","toMode":"default","cause":"ENGINE_REPORT","client":null,"at":"${ago(6)}","seq":2}]""")

    override fun sessions(view: String, project: String?) = if (view == "open") "[${runningJson()},${gapJson()}]" else "[]"

    private fun transcript() = page(listOf(
        event(1, "user", """{"text":"Run the staging migration check and tell me what fails."}""", ago(6), "t-1"),
        event(2, "assistant", """{"text":"Ran it against staging: 14 of 14 checks passed. The slowest step was the index rebuild on sessions (41 s)."}""", ago(5), "t-1"),
        event(3, "turn_end", """{"durationMs":4000}""", ago(5), "t-1")))

    override fun answer(req: Req): MockResponse? = when (req.path) {
        "sessions/$running" -> json(runningJson())
        "sessions/$gap" -> json(gapJson())
        "sessions/$running/events/page", "sessions/$gap/events/page" -> json(transcript())
        else -> null
    }

    private fun bounds(tag: String) = compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().first().boundsInRoot
    private fun top(mode: String) = bounds("composer-toolbar-mode:$mode").top
    private val order = listOf("default", "plan", "acceptEdits", "auto", "dontAsk", "bypassPermissions")

    private fun openMenu() {
        compose.onNode(hasTestTag("composer-mode")).performSemanticsAction(SemanticsActions.OnClick)
        awaitTag("composer-toolbar-mode:bypassPermissions")
        settle()
    }

    /** What every open menu holds: the board's order, Bypass greyed with why, the ticked Auto row said as selected, and the menu at the
     * toolbar's left above the capsule. */
    private fun checkMenu() {
        val tops = order.map(::top)
        verify("menu order is Default, Plan, Accept Edits, Auto, Don't Ask, Bypass ($tops)", tops == tops.sorted())
        val bypass = compose.onAllNodesWithTag("composer-toolbar-mode:bypassPermissions").fetchSemanticsNodes().first()
        verify("Bypass is greyed on a root runner", bypass.config.getOrNull(SemanticsProperties.Disabled) != null)
        verify("Bypass says Unavailable on a root runner", says("composer-toolbar-mode:bypassPermissions", "Unavailable on a root runner"))
        val auto = compose.onAllNodesWithTag("composer-toolbar-mode:auto").fetchSemanticsNodes().first()
        verify("the ticked row is Auto, selected", auto.config.getOrNull(SemanticsProperties.Selected) == true)
        val pill = bounds("composer-mode-pill")
        val menu = bounds("composer-toolbar-mode:default")
        verify("the menu opens at or left of the capsule (${menu.left} ≤ ${pill.left})", menu.left <= pill.left)
        verify("the menu opens above the capsule (${bounds("composer-toolbar-mode:bypassPermissions").bottom} ≤ ${pill.top})",
            bounds("composer-toolbar-mode:bypassPermissions").bottom <= pill.top)
    }

    @Test fun autoCapsuleAndMenu() = journey {
        signIn()
        open("orbit-session:$running")
        await("the capsule reads Auto") { exists(hasTestTag("composer-mode") and hasText("Auto")) }
        awaitText("Ran it against staging", substring = true)
        verify("the capsule is a pill with ▾", exists(hasTestTag("composer-mode-pill"), true) && exists(hasTestTag("composer-mode-arrow"), true))
        verify("no gap dot", !exists(hasTestTag("composer-mode-gap"), true))
        capture("01-auto-closed")
        openMenu()
        checkMenu()
        capture("02-auto-open")
    }

    @Test fun lastingGapCapsuleAndMenu() = journey {
        signIn()
        open("orbit-session:$gap")
        await("the capsule reads Default") { exists(hasTestTag("composer-mode") and hasText("Default")) }
        awaitTag("composer-mode-gap")
        val pill = bounds("composer-mode-pill")
        val dot = bounds("composer-mode-gap")
        val arrow = bounds("composer-mode-arrow")
        verify("the dot and ▾ sit inside the amber pill", dot.left >= pill.left && arrow.right <= pill.right && dot.left < arrow.left)
        capture("04-gap-closed")
        openMenu()
        awaitTag("composer-mode-head")
        checkMenu()
        verify("Auto says it runs as Default on Haiku 4.5", says("composer-toolbar-mode:auto", "Not on Haiku 4.5, runs as Default"))
        capture("04-gap-open")
    }

    @Test fun newSessionMenu() = journey {
        signIn()
        val start = hasContentDescription("Start a new session with orbit")
        await("the workspace's new-session button") { exists(start) }
        compose.onNode(start).performSemanticsAction(SemanticsActions.OnClick)
        await("the draft's capsule reads Auto") { exists(hasTestTag("composer-mode") and hasText("Auto") and isEnabled()) }
        settle()
        capture("09-new-session-draft")
        openMenu()
        checkMenu()
        capture("09-new-session-menu")
    }
}

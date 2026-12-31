package io.orbitd.android.management

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.lifecycle.Lifecycle
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.cards.ClaudeRegionCopy
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.OrbitRoute
import kotlinx.coroutines.runBlocking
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

/**
 * A13-17 (iOS 5e75edbde): the Machines & models page reads top to bottom Needs you, What
 * your agents can run on, Machines, Add Runner, Account pools and API keys — each line of Needs you with its way out in the app — and
 * reads the machines again every 15 s while it is up. Settings opens it in two halves, Machines and Providers (iOS 32ba83348).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = ManagementShellApplication::class)
class MachinesAndModelsPageTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()
    private val fixture = ManagementFixture
    private var revision by mutableLongStateOf(0L)
    private val opened = mutableListOf<OrbitRoute>()

    @Before fun start() { fixture.reset() }

    private fun api(): ManagementApi {
        val session = fixture.session()
        runBlocking { fixture.signIn(session) }
        return ManagementApi(session, (session.state.value as AuthState.SignedIn).handle)
    }
    private fun page() {
        val api = api()
        compose.setContent { MachinesAndModelsSettings(api, revision, null, { opened += it }, {}) }
    }
    private fun await(text: String) = compose.waitUntil(60_000) { compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() }
    /** Where [text] starts down the page, scrolled out of view or not (boundsInRoot clips to what is on screen). */
    private fun top(text: String) = compose.onNodeWithText(text).fetchSemanticsNode().positionInRoot.y
    /** The machine's own row on Settings: a workspace's row under Workspaces names the same machine. */
    private fun machineRow() = hasText("Old alias") and hasText("running", substring = true) and hasClickAction()
    private fun runnerReads() = fixture.calls.count { it == "GET runners" }
    /** Moves the test clock on by [ms] in frames: a delay in an effect elapses only when the clock moves. */
    private fun advance(ms: Long) { repeat((ms / 500).toInt()) { compose.mainClock.advanceTimeBy(500); compose.waitForIdle() } }

    /** Codex signed out on the fixture's machine, and Claude Code signed in there. */
    private fun codexSignedOut() {
        fixture.runnerEngines = """[{"engine":"claude","installed":true,"auth":"yes"},{"engine":"codex","installed":true,"auth":"no"}]"""
    }

    @Test fun theFiveSectionsComeInIosOrderWithIosWords() {
        codexSignedOut()
        // The pool's people couldn't be read, so its own account — signed out — is all it has: Needs you's one line.
        fixture.loginState = "SIGNED_OUT"; fixture.accessFails = true
        fixture.providersMine = """[{"id":"${fixture.KEY_OPENAI}","slug":"openai","label":"OpenAI","runtime":"codex","presetSlug":"openai",
            "hasApiKey":true,"enabled":false,"defaultModel":"gpt-5","models":[{"value":"gpt-5","label":"GPT-5"}],"engines":["codex","opencode"]}]"""
        page()
        await(MachinesAndModels.NEEDS_YOU)
        val sections = listOf(MachinesAndModels.NEEDS_YOU, MachinesAndModels.MACHINES, RunnerCopy.ADD, MachinesAndModels.ACCOUNT_POOLS,
            MachinesAndModels.API_KEYS)
        sections.forEach { compose.onAllNodesWithText(it).assertCountEquals(1) }
        val tops = sections.map(::top)
        assertEquals("top to bottom: $sections", tops.sorted(), tops)
        // Each block's words, as iOS says them.
        listOf(MachinesAndModels.MACHINES_DETAIL, RunnerCopy.ADD_FOOTER, MachinesAndModels.ACCOUNT_POOLS_DETAIL,
            "${MachinesAndModels.API_KEYS_DETAIL} ${DeepSeekBalance.EDIT_ON_WEB}").forEach { compose.onNodeWithText(it).assertExists() }
        compose.onNodeWithText("1 machine · 0 / 2 slots busy").assertExists()
        // The machine's row: its slots and where its engines stand — Codex signed out there is no count of its own, as on the web's card.
        compose.onNodeWithText("0 / 2 running · 1 of 3 engines signed in", useUnmergedTree = true).assertExists()
        // A key switched off says so, beside its model and the engines it runs on.
        compose.onNodeWithText("GPT-5", useUnmergedTree = true).assertExists()
        compose.onNodeWithText(MachinesAndModels.DISABLED, useUnmergedTree = true).assertExists()
        compose.onNodeWithText("Codex · OpenCode", useUnmergedTree = true).assertExists()
        // The old pages' words are gone with them.
        listOf("On your runners", "Your API keys", "Providers").forEach { compose.onAllNodesWithText(it, substring = true).assertCountEquals(0) }
    }

    /** machines-list-quiet-attention, A (iOS 0dcc890868): what needs a person takes the engines' summary's place on the row's second
     * line — the slots, then the first item — with no ⚠ and no third line. */
    @Test fun aMachineThatNeedsAPersonSaysSoOnItsSecondLine() {
        // Claude signed out while Codex still runs: the workspace on it makes it the machine's one attention.
        fixture.runnerEngines = """[{"engine":"claude","installed":true,"auth":"no"},{"engine":"codex","installed":true,"auth":"yes"}]"""
        page()
        await("Claude signed out")
        compose.onNodeWithText("0 / 2 running · Claude signed out").assertExists()
        compose.onAllNodesWithText("0 / 2 running · 1 of 3 engines signed in").assertCountEquals(0)
        compose.onAllNodesWithText("⚠", substring = true).assertCountEquals(0)
    }

    /** machines-list-quiet-attention on Orbit Cloud's row (review of b2d3926ac5): a Ready managed row has no detail line, so what needs
     * a person still takes the engines' summary's place on its second line — iOS 0dcc890868's order is detail, then attention, then the
     * summary. */
    @Test fun aReadyManagedRowShowsWhatNeedsAPersonOnItsSecondLine() {
        fixture.capabilities = ManagementFixture.MANAGED_ON
        fixture.managedStatus = ManagementFixture.managed("READY", runnerId = ManagementFixture.CLOUD_RUNNER, usable = true)
        fixture.secondRunner = true
        fixture.runnerOrder = listOf(ManagementFixture.CLOUD_RUNNER, ManagementFixture.RUNNER)
        fixture.cloudRunnerExtra = ""","maxConcurrent":2,"activeSessions":1,"engines":[{"engine":"claude","installed":true,"auth":"yes"}],"region":{"verdict":"blocked","name":"China"}"""
        page()
        await("Orbit Cloud")
        compose.onNodeWithText("1 / 2 running · ${ClaudeRegionCopy.CLAUDE_REGION_ATTENTION}").assertExists()
        compose.onAllNodesWithText("1 / 2 running · All signed in").assertCountEquals(0)
        compose.onAllNodesWithText("⚠", substring = true).assertCountEquals(0)
    }

    @Test fun eachLineOfNeedsYouOpensItsWayOutInTheApp() {
        codexSignedOut()
        fixture.secondRunner = true; fixture.runnerTwoOnline = false
        // The pool's people couldn't be read, so its own account — signed out — is all it has.
        fixture.loginState = "SIGNED_OUT"; fixture.accessFails = true
        page()
        await("Spare box is offline")
        compose.onNodeWithText("Last seen 1d ago · its subscriptions are unavailable until it’s back").assertExists()
        compose.onNodeWithText("Team Codex is unavailable").assertExists()
        compose.onNodeWithText("Signed out · no session can start on it").assertExists()
        // Codex signed out on Old alias is no line, as the web's machine card draws it nothing.
        compose.onAllNodesWithText("is signed out on", substring = true).assertCountEquals(0)
        fun press(line: String, action: String) = compose.onNode(hasText(action) and hasClickAction() and
            hasAnyAncestor(hasTestTag(line))).performScrollTo().performClick()
        press("needs-you:offline:${fixture.RUNNER_TWO}", MachinesAndModels.DETAILS)
        press("needs-you:pool:${fixture.POOL}", MachinesAndModels.MANAGE)
        compose.runOnIdle {
            assertEquals(listOf(OrbitRoute(Destination.RUNNER, fixture.RUNNER_TWO),
                OrbitRoute(Destination.SETTINGS, "machines-and-models", recordId = "own:${fixture.POOL}")), opened)
        }
    }

    /** The machines are read again every 15 s while the page is in front — what needs you moves with them — and not while the app is in
     * the background. */
    @Test fun theMachinesAreReadAgainEvery15sWhileThePageIsUp() {
        fixture.secondRunner = true
        page()
        await("Spare box")
        compose.waitForIdle()
        val first = runnerReads()
        fixture.runnerTwoOnline = false
        advance(14_000)
        assertEquals("not before 15 s", first, runnerReads())
        compose.onAllNodesWithText("Spare box is offline").assertCountEquals(0)
        advance(1_500)
        compose.waitUntil(60_000) { runnerReads() == first + 1 }
        await("Spare box is offline")
        advance(15_000)
        compose.waitUntil(60_000) { runnerReads() == first + 2 }
        // In the background nothing is read; back in front, the page reads at once and keeps the pace.
        compose.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        compose.waitForIdle()
        val paused = runnerReads()
        advance(45_000)
        assertEquals("no reads while the app is in the background", paused, runnerReads())
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        compose.waitUntil(60_000) { runnerReads() == paused + 1 }
    }

    private fun settings() {
        val api = api()
        compose.setContent {
            SettingsScreen(api, OrbitRoute(Destination.SETTINGS), revision, { opened += it }, {}, logout = {}, changed = {}, workspaceDeleted = {},
                deviceAlerts = { true }, notifications = {}, about = {})
        }
    }

    /** Settings' Machines group (iOS SettingsHome): headed Machines with what needs you on the header, each machine a row that opens it,
     * and Add machine last — then Integrations, then Providers' one row, which says "1 needs you" for a pool only. */
    @Test fun settingsListsTheMachinesInlineAfterPersonal() {
        // Codex signed out on the one machine is nothing for the group to count, as the web's machine card draws it nothing. The pool's
        // people couldn't be read, so its own account — signed out — is all it has: one line about a pool, and none about a machine.
        codexSignedOut()
        fixture.loginState = "SIGNED_OUT"; fixture.accessFails = true
        settings()
        await("1 of 1 online")
        compose.onNode(hasText("1 of 1 online")).assertExists()
        compose.waitUntil(60_000) { compose.onAllNodes(hasText(SETTINGS_PROVIDERS) and hasText("1 needs you")).fetchSemanticsNodes().isNotEmpty() }
        listOf("Runners", MachinesAndModels.TITLE, "Preferences", "Account").forEach { compose.onAllNodesWithText(it).assertCountEquals(0) }
        assertEquals("Add a machine", MachinesAndModels.ADD_MACHINE)
        // Open-only rows (owner, 2026-11-30): no drag handle and no ⋯ menu in Settings, so the machine's lines keep the width.
        compose.onAllNodesWithTag("runner-handle:${fixture.RUNNER}").assertCountEquals(0)
        compose.onAllNodesWithContentDescription("More for Old alias").assertCountEquals(0)
        // ...and iOS's disclosure chevron in their place.
        compose.onAllNodesWithTag("runner-chevron:${fixture.RUNNER}").assertCountEquals(1)
        val machine = compose.onNode(machineRow()).fetchSemanticsNode().positionInRoot.y
        assertTrue("Personal, then Providers, Machines, its machine, Add machine, then Integrations",
            top(SETTINGS_PERSONAL) < top(SETTINGS_PROVIDERS) && top(SETTINGS_PROVIDERS) < top(MachinesAndModels.MACHINES) &&
            top(MachinesAndModels.MACHINES) < machine && machine < top(MachinesAndModels.ADD_MACHINE) &&
            top(MachinesAndModels.ADD_MACHINE) < top(GithubCopy.INTEGRATIONS))
        // A machine offline is the Machines header's to count, and not the Providers row's.
        fixture.secondRunner = true; fixture.runnerTwoOnline = false
        revision++
        compose.waitUntil(60_000) { compose.onAllNodes(hasText("1 needs you")).fetchSemanticsNodes().size >= 2 }
        compose.onNode(hasText(SETTINGS_PROVIDERS) and hasText("1 needs you") and hasClickAction()).performScrollTo().performClick()
        compose.onNode(machineRow()).performScrollTo().performClick()
        compose.runOnIdle { assertEquals(listOf(OrbitRoute(Destination.SETTINGS, "providers"), OrbitRoute(Destination.RUNNER, fixture.RUNNER)), opened) }
        assertEquals(SETTINGS_PROVIDERS, settingsTitle("providers"))
        assertEquals(MachinesAndModels.MACHINES, settingsTitle("machines"))
    }

    /** Orbit Cloud is part of the account and the server refuses to remove it: its row has no menu, an added machine's keeps its own. */
    @Test fun theManagedRowOffersNoRemove() {
        fixture.capabilities = ManagementFixture.MANAGED_ON
        fixture.managedStatus = ManagementFixture.managed("READY", runnerId = ManagementFixture.CLOUD_RUNNER, usable = true)
        fixture.secondRunner = true
        fixture.runnerOrder = listOf(ManagementFixture.CLOUD_RUNNER, ManagementFixture.RUNNER)
        val api = api()
        compose.setContent { MachinesAndModelsPage(api, revision, { opened += it }, part = MachinesAndModelsPart.MACHINES) }
        await("Orbit Cloud")
        compose.onAllNodesWithContentDescription("More for Old alias").assertCountEquals(1)
        compose.onAllNodesWithContentDescription("More for Orbit Cloud").assertCountEquals(0)
    }

    /** Nor does its page offer Rotate Token or Remove, both refused for it; another machine's page keeps both. */
    @Test fun theManagedRunnersPageOffersNeitherRotateNorRemove() {
        fixture.secondRunner = true
        fixture.runnerOrder = listOf(ManagementFixture.CLOUD_RUNNER, ManagementFixture.RUNNER)
        val api = api()
        var id by mutableStateOf(ManagementFixture.RUNNER)
        compose.setContent { key(id) { RunnerScreen(api, id, null, revision, {}, {}, {}) } }
        await(RunnerCopy.ABOUT_LAST_CHECK_IN)
        listOf(RunnerCopy.ROTATE_TOKEN, RunnerCopy.REMOVE).forEach { compose.onAllNodesWithText(it).assertCountEquals(1) }
        id = ManagementFixture.CLOUD_RUNNER
        await("Orbit Cloud")
        await(RunnerCopy.ABOUT_LAST_CHECK_IN)
        listOf(RunnerCopy.ROTATE_TOKEN, RunnerCopy.REMOVE).forEach { compose.onAllNodesWithText(it).assertCountEquals(0) }
    }

    /** Add machine opens the Add Runner dialog the Machines & models page's button opens. */
    @Test fun addMachineOpensTheAddRunnerDialog() {
        settings()
        await(MachinesAndModels.ADD_MACHINE)
        compose.onNode(hasText(MachinesAndModels.ADD_MACHINE) and hasClickAction()).performScrollTo().performClick()
        compose.waitUntil(60_000) { compose.onAllNodes(isDialog()).fetchSemanticsNodes().isNotEmpty() }
    }

    /** The two halves of the Machines & models page (iOS RunnersListView's part): Machines holds a machine's Needs you lines, the
     * machines and Add Runner; Providers a pool's lines, the account pools, the API keys and the model tiers. */
    @Test fun machinesAndProvidersEachShowTheirOwnHalf() {
        codexSignedOut()
        fixture.secondRunner = true; fixture.runnerTwoOnline = false
        fixture.loginState = "SIGNED_OUT"; fixture.accessFails = true
        val api = api()
        var part by mutableStateOf(MachinesAndModelsPart.MACHINES)
        compose.setContent { MachinesAndModelsPage(api, revision, { opened += it }, part = part) }
        await("Spare box is offline")
        listOf(MachinesAndModels.NEEDS_YOU, MachinesAndModels.MACHINES_DETAIL, RunnerCopy.ADD).forEach { compose.onNodeWithText(it).assertExists() }
        listOf("Team Codex is unavailable", MachinesAndModels.ACCOUNT_POOLS, MachinesAndModels.API_KEYS)
            .forEach { compose.onAllNodesWithText(it).assertCountEquals(0) }
        part = MachinesAndModelsPart.PROVIDERS
        await("Team Codex is unavailable")
        listOf(MachinesAndModels.NEEDS_YOU, MachinesAndModels.ACCOUNT_POOLS, MachinesAndModels.API_KEYS).forEach { compose.onNodeWithText(it).assertExists() }
        listOf("Spare box is offline", MachinesAndModels.MACHINES_DETAIL, RunnerCopy.ADD).forEach { compose.onAllNodesWithText(it).assertCountEquals(0) }
    }

    /** A pool's page and a DeepSeek key's are titled by their name once read, as iOS titles them; Machines & models until then. */
    @Test fun aPoolsPageIsTitledByItsName() {
        assertEquals(MachinesAndModels.TITLE, settingsTitle("machines-and-models"))
        assertEquals(MachinesAndModels.TITLE, settingsTitle("machines-and-models", "shared:never-read"))
        val api = api()
        compose.setContent { MachinesAndModelsSettings(api, revision, "own:${fixture.POOL}", {}, {}) }
        await("Team Codex")
        assertEquals("Team Codex", settingsTitle("machines-and-models", "own:${fixture.POOL}"))
        assertEquals(MachinesAndModels.TITLE, runnerTitle(null, null, null))
    }
}

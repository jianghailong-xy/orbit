package io.orbitd.android.management

import io.orbitd.android.pickFromSessionOptions
import io.orbitd.android.hasRowMenu
import io.orbitd.android.openRowMenu
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.core.view.WindowCompat
import io.orbitd.android.MainActivity
import io.orbitd.android.OrbitApplication
import io.orbitd.android.core.auth.AuthState
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The A13 pages inside the real shell, over the controlled server: what a page shows when it is opened again, and what it may still write. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = ManagementShellApplication::class)
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class ManagementShellTest {
    @get:Rule(order = 0)
    val mainDispatcher = object : TestWatcher() {
        override fun starting(description: Description) { Dispatchers.setMain(UnconfinedTestDispatcher()) }
        override fun finished(description: Description) { Dispatchers.resetMain() }
    }
    @get:Rule(order = 1)
    val compose = createAndroidComposeRule<MainActivity>()
    private val fixture = ManagementFixture

    @Before fun start() { fixture.reset() }

    @Test fun workspaceSettingsStartsFromTheServerAndSavesEditsImmediately() {
        signIn()
        compose.pickFromSessionOptions("Settings")
        await("Working directory")
        name().assert(hasText("Alpha"))
        back()
        await("Fixture session")
        compose.waitUntil(60_000) { compose.onAllNodesWithText("Working directory").fetchSemanticsNodes().isEmpty() }
        assertTrue(fixture.writes("workspaces/${fixture.WORKSPACE}").isEmpty())
        // Renamed elsewhere while the form was closed: reopening starts fresh from the server and writes nothing back.
        fixture.workspaceName = "Web alpha"
        compose.pickFromSessionOptions("Settings")
        await("Working directory")
        name().assert(hasText("Web alpha"))
        back()
        await("Fixture session")
        compose.waitUntil(60_000) { compose.onAllNodesWithText("Working directory").fetchSemanticsNodes().isEmpty() }
        assertTrue(fixture.writes("workspaces/${fixture.WORKSPACE}").isEmpty())
        // Typing a new name saves immediately once on Done.
        compose.pickFromSessionOptions("Settings")
        await("Working directory")
        name().performTextReplacement("Renamed workspace")
        name().performImeAction()
        compose.waitUntil(60_000) { fixture.workspaceName == "Renamed workspace" }
        assertEquals(listOf("PATCH workspaces/${fixture.WORKSPACE}"), fixture.writes("workspaces/${fixture.WORKSPACE}"))
    }

    @Test fun aWorkspaceNameTypedIsSavedWhenTheFormGoesAndIsThereWhenItOpensAgain() {
        signIn()
        compose.pickFromSessionOptions("Settings")
        await("Working directory")
        name().performTextReplacement("Typed name")
        back()
        await("Fixture session")
        compose.pickFromSessionOptions("Settings")
        name("Typed name")
        assertEquals(listOf("PATCH workspaces/${fixture.WORKSPACE}"), fixture.writes("workspaces/${fixture.WORKSPACE}"))
    }

    @Test fun theRunnerNamePageStartsFromTheServerAndNeverWritesAnOldDraftBack() {
        signIn()
        runnerNamePage()
        name("Old alias")
        back()
        await("About")
        // Renamed elsewhere (the web) while the page was closed.
        fixture.runnerAlias = "Web alias"
        compose.onNode(hasText(RunnerCopy.ABOUT_NAME) and hasClickAction()).performScrollTo().performClick()
        compose.waitUntil(60_000) { compose.onAllNodes(hasSetTextAction() and hasText("Web alias")).fetchSemanticsNodes().isNotEmpty() }
        back()
        await("About")
        compose.waitForIdle()
        assertEquals("No rename goes out when nothing was typed", emptyList<String>(), fixture.writes("runners/${fixture.RUNNER}"))
        assertEquals("Web alias", fixture.runnerAlias)
    }

    @Test fun aNameTypedOnTheRunnerNamePageIsSavedWhenThePageGoes() {
        signIn()
        runnerNamePage()
        name("Old alias")
        compose.onNode(hasSetTextAction()).performTextReplacement("Typed alias")
        back()
        await("About")
        compose.waitUntil(60_000) { fixture.runnerAlias == "Typed alias" }
        assertEquals(listOf("PATCH runners/${fixture.RUNNER}"), fixture.writes("runners/${fixture.RUNNER}"))
    }

    @Test fun maxConcurrentIsChangedInItsDialog() {
        signIn()
        compose.onAllNodesWithContentDescription("Open navigation").onFirst().performClick()
        compose.onNodeWithTag("drawer:settings").performClick()
        compose.waitUntil(60_000) { compose.onAllNodes(machineRow()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(machineRow()).performScrollTo().performClick()
        await("About")
        // A meter: `0 of 2 running`; Edit opens the dialog that changes the limit.
        compose.onNodeWithText("0 of 2 running").performScrollTo()
        val change = hasContentDescription("Edit Max Concurrent")
        // Cancel sends nothing.
        compose.onNode(change).performClick()
        compose.onNodeWithContentDescription("Increase Max Concurrent").performClick()
        compose.onNode(hasText("Cancel") and hasClickAction()).performClick()
        compose.waitForIdle()
        assertTrue(fixture.writes("runners/${fixture.RUNNER}").isEmpty())
        // Two presses and Save: one write.
        compose.onNode(change).performClick()
        compose.onNodeWithContentDescription("Increase Max Concurrent").performClick()
        compose.onNodeWithContentDescription("Increase Max Concurrent").performClick()
        compose.onNode(hasText("Save") and hasClickAction()).performClick()
        compose.waitUntil(60_000) { fixture.runnerCapacity == 4 }
        assertEquals("Two presses, one write", 1, fixture.writes("runners/${fixture.RUNNER}").size)
    }

    @Test fun maxConcurrentStopsAtTheCeilingTheServerSends() {
        // Orbit Cloud's memory ceiling: 3 sessions, so + stops at 3 and Save sends 3.
        fixture.runnerExtra = ",\"maxConcurrentCeiling\":3"
        signIn()
        compose.onAllNodesWithContentDescription("Open navigation").onFirst().performClick()
        compose.onNodeWithTag("drawer:settings").performClick()
        compose.waitUntil(60_000) { compose.onAllNodes(machineRow()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(machineRow()).performScrollTo().performClick()
        await("About")
        compose.onNodeWithText("0 of 2 running").performScrollTo()
        compose.onNode(hasContentDescription("Edit Max Concurrent")).performClick()
        compose.onNodeWithContentDescription("Increase Max Concurrent").performClick()
        compose.onNodeWithContentDescription("Increase Max Concurrent").assertIsNotEnabled()
        compose.onNode(hasText("Save") and hasClickAction()).performClick()
        compose.waitUntil(60_000) { fixture.runnerCapacity == 3 }
    }

    @Test fun updateRunnerNowIsOfferedOnlyWhereTheRunnersUpdaterCanActAndAsksItToCheck() {
        fixture.selfUpdate = "disabledByEnv"
        signIn()
        runnerPage()
        compose.onAllNodes(hasText(RunnerCopy.UPDATE_RUNNER_NOW)).assertCountEquals(0)
        back()
        fixture.selfUpdate = "enabled"
        compose.waitUntil(60_000) { compose.onAllNodes(machineRow()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(machineRow()).performScrollTo().performClick()
        compose.waitUntil(60_000) { compose.onAllNodes(hasText(RunnerCopy.UPDATE_RUNNER_NOW) and hasClickAction()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(hasText(RunnerCopy.UPDATE_RUNNER_NOW) and hasClickAction()).performScrollTo().performClick()
        compose.waitUntil(60_000) { fixture.calls.contains("POST runners/${fixture.RUNNER}/self-update") }
        await(RunnerCopy.UPDATE_RUNNER_REQUESTED)
    }

    @Test fun theSharePanelStopsWritingWhenTheDirectoryIsNoLongerCurrent() {
        signIn()
        await("Fixture session")
        compose.onNode(hasRowMenu("Options for Fixture session")).openRowMenu()
        compose.onNode(hasText("Share…") and hasClickAction()).performClick()
        await("Tool calls and output")
        compose.onNode(hasText("Only you") and isSelectable()).assertIsEnabled()
        // The control stream drops: nothing tells this panel any more what the link has become.
        fixture.drop.complete(Unit)
        compose.waitUntil(60_000) { !app().realtime.state.value.directoryFresh }
        compose.waitForIdle()
        compose.onNode(hasText("Only you") and isSelectable()).assertIsNotEnabled()
        compose.onNode(hasText("Tool calls and output") and isToggleable()).assertIsNotEnabled()
    }

    @Test fun theStatusBarFollowsTheAccountsAppearanceNotTheSystems() {
        fixture.theme = "dark"
        signIn()
        compose.waitUntil(60_000) { fixture.calls.contains("GET users/me") }
        val window = compose.activity.window
        fun lightIcons() = WindowCompat.getInsetsController(window, window.decorView).isAppearanceLightStatusBars
        // The fixture sees the read when it is asked; the answer reaches the activity on a real thread, later on a loaded host.
        compose.waitUntil(60_000) { compose.runOnIdle { !lightIcons() } }
        assertFalse("Dark app, light system: the status bar's icons must be light", lightIcons())
    }

    private fun app() = compose.activity.application as OrbitApplication
    private fun signIn() {
        compose.waitUntil(60_000) { app().session.state.value is AuthState.SignedOut }
        app().realtime.setNetwork(true, "fixture")
        runBlocking { fixture.signIn(app().session) }
        compose.waitUntil(60_000) { app().session.state.value is AuthState.SignedIn && app().realtime.state.value.directoryFresh }
        compose.waitUntil(60_000) { compose.onAllNodesWithTag("directory-list").fetchSemanticsNodes().isNotEmpty() }
    }
    /** The machine's own row on Settings: a workspace's row under Workspaces names the same machine. */
    private fun machineRow() = hasText("Old alias") and hasText("running", substring = true) and hasClickAction()
    private fun runnerPage() {
        compose.onAllNodesWithContentDescription("Open navigation").onFirst().performClick()
        compose.onNodeWithTag("drawer:settings").performClick()
        compose.waitUntil(60_000) { compose.onAllNodes(machineRow()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(machineRow()).performScrollTo().performClick()
        await("About")
    }
    private fun runnerNamePage() {
        runnerPage()
        compose.onNode(hasText(RunnerCopy.ABOUT_NAME) and hasClickAction()).performScrollTo().performClick()
    }
    private fun name() = compose.onNode(hasSetTextAction() and hasText("Name"))
    private fun name(expected: String) = compose.waitUntil(60_000) {
        compose.onAllNodes(hasSetTextAction() and hasText(expected)).fetchSemanticsNodes().isNotEmpty()
    }
    private fun back() = compose.activityRule.scenario.onActivity { it.onBackPressedDispatcher.onBackPressed() }
    private fun await(text: String) = compose.waitUntil(60_000) { compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() }
}

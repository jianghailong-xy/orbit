package io.orbitd.android.composer

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.UriHandler
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import io.orbitd.android.core.teams.AccountRole
import io.orbitd.android.directory.WorkspaceMachinesCopy
import io.orbitd.android.management.ManagementFixture
import io.orbitd.android.teams.AccountsState
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.teams.accountsAs
import io.orbitd.android.ui.OrbitTheme
import kotlinx.serialization.json.JsonObject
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
import java.util.concurrent.CopyOnWriteArrayList

/**
 * The setup card's From GitHub (board docs/mocks/workspace-machines `github` / `local` frames, web `MachineSetupCard.tsx` +
 * `GithubFolderOption.tsx`): one of the card's two peer sources, offered only where the deployment has the App, which swaps the folder
 * step for the picker and back again with From a machine;
 * Connect until the account is connected, the repository list, a picked repository with its folder's verdict, the Name following its
 * folder, and what Create workspace sends. Each state is drawn to a PNG.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = io.orbitd.android.management.ManagementShellApplication::class, qualifiers = "w411dp-h1100dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class GithubFolderOptionTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()

    private val opened = CopyOnWriteArrayList<String>()
    private val created = CopyOnWriteArrayList<Pair<PickedFolder, String>>()
    private val probed = CopyOnWriteArrayList<String>()
    private val settingsOpened = CopyOnWriteArrayList<Unit>()
    private val ranOn = CopyOnWriteArrayList<List<String>>()

    private var accounts by mutableStateOf(AccountsState())

    @Before fun reset() = ManagementFixture.reset()

    /** The machine's answer about a folder: `orbit-web` is there already, anything else is free. */
    private suspend fun probe(path: String): DirProbeRelay.Outcome {
        probed += path
        val taken = path.endsWith("/orbit-web")
        return DirProbeRelay.Outcome.Answered(DirProbe(path, exists = taken, isDir = taken, isGit = taken, isHome = false))
    }

    private fun card(github: FakeGithub, runner: JsonObject = cloningRunner(), online: Boolean = true,
        runners: List<JsonObject> = listOf(runner)) {
        compose.setContent {
            OrbitTheme(darkTheme = false) {
                CompositionLocalProvider(LocalUriHandler provides object : UriHandler { override fun openUri(uri: String) { opened += uri } },
                    LocalAccounts provides accounts) {
                    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                        Column(Modifier.verticalScroll(rememberScrollState()).padding(14.dp)) {
                            MachineSetupCard(
                                runner = runner, online = online,
                                probeDir = { _, path, _ -> probe(path) },
                                onCreate = { folder, name, runnerIds -> created += folder to name; ranOn += runnerIds },
                                creating = false, createError = null, onOpenMachine = {},
                                github = github, onOpenGithubSettings = { settingsOpened += Unit },
                                runners = runners,
                            )
                        }
                    }
                }
            }
        }
    }

    private fun chooseFromGithub() {
        compose.ghAwait(MachineSetupCopy.SETUP_FROM_GITHUB)
        compose.onNodeWithTag("setup-source-github").performClick()
        compose.waitForIdle()
    }

    private fun createButton() = compose.onNodeWithTag("setup-create")
    private fun nameField() = compose.onNodeWithTag("setup-workspace-name")

    @Test fun notOfferedWhereTheDeploymentHasNoApp() {
        card(FakeGithub(GithubIntegration(available = false, connected = false)))
        compose.ghAwait(MachineSetupCopy.SETUP_FOLDER_HINT)
        compose.waitForIdle()
        compose.onAllNodesWithText(MachineSetupCopy.SETUP_FROM_GITHUB, useUnmergedTree = true).assertCountEquals(0)
        compose.onAllNodesWithTag("setup-source-github", useUnmergedTree = true).assertCountEquals(0)
        compose.onNodeWithText(WorkspaceMachinesCopy.MACHINE_HELP).assertExists()
    }

    /** Board `local` / `github`: source first — From GitHub and From a machine are peers, the machine's folder step by default, the picker
     *  in its place once From GitHub is chosen, and back again. */
    @Test fun theSourcePairSwapsTheFolderStepForThePickerAndBack() {
        card(FakeGithub(FakeGithub.connected()))
        compose.ghAwait(MachineSetupCopy.SETUP_FROM_GITHUB)
        compose.ghAwait(MachineSetupCopy.SETUP_FOLDER_HINT)
        compose.onNode(hasText(WorkspaceMachinesCopy.CREATE_TITLE) and !hasTestTag("setup-create")).assertExists()
        compose.onNodeWithText(WorkspaceMachinesCopy.MACHINE_HELP).assertExists()
        compose.onNodeWithTag("setup-source-machine").assertIsSelected()
        compose.onNodeWithTag("setup-source-github").assertIsNotSelected().assertIsEnabled()
        compose.onNodeWithTag("setup-machine-picker").assertExists()
        compose.onNodeWithTag("setup-folder-new").assertIsSelected()
        compose.onNodeWithTag("setup-new-folder-name").assertExists()
        compose.ghShot("00-source-from-a-machine")

        chooseFromGithub()
        compose.ghAwait(MachineSetupCopy.setupGithubAccount("ada", 14))
        compose.onNodeWithTag("setup-source-github").assertIsSelected()
        compose.onNodeWithText(WorkspaceMachinesCopy.GITHUB_HELP).assertExists()
        compose.onNodeWithTag("setup-new-folder-name").assertDoesNotExist()
        compose.onNodeWithTag("setup-machine-picker").assertDoesNotExist()
        // One machine: no Run on to choose from (board `onboarding`).
        compose.onNodeWithTag("setup-run-on").assertDoesNotExist()
        compose.onNodeWithText(MachineSetupCopy.SETUP_FOLDER, useUnmergedTree = true).assertExists()
        // The picker takes the folder field's place; the Name and Create workspace stay.
        nameField().assertExists()
        createButton().assertExists()

        compose.onNodeWithTag("setup-source-machine").performClick()
        compose.waitForIdle()
        compose.ghAwait(MachineSetupCopy.SETUP_FOLDER_HINT)
        compose.onNodeWithTag("setup-new-folder-name").assertExists()
        compose.onAllNodesWithText(MachineSetupCopy.SETUP_GITHUB_SEARCH, useUnmergedTree = true).assertCountEquals(0)
    }

    /** Adding a machine to a team needs an ADMIN (apiserver auth/team-role-cases.ts); a personal account's is its own to add. */
    @Test fun onlyWhoMayAddAMachineIsOfferedToConnectOne() {
        card(FakeGithub(GithubIntegration(available = false, connected = false)))
        listOf(null to true, AccountRole.OWNER to true, AccountRole.ADMIN to true, AccountRole.MEMBER to false, AccountRole.VIEWER to false).forEach { (role, offered) ->
            accounts = accountsAs(role)
            compose.waitForIdle()
            compose.onNodeWithTag("setup-machine-picker").performClick()
            compose.waitForIdle()
            // The picker's own line and the machine's in its menu: the menu is open for every role.
            val machine = compose.onAllNodesWithText("orbit@austin", substring = true).fetchSemanticsNodes().size
            assertTrue("$role: the menu lists the machine", machine > 1)
            assertEquals("$role", if (offered) 1 else 0, compose.onAllNodesWithText("Connect a machine…").fetchSemanticsNodes().size)
            compose.onAllNodesWithText("orbit@austin", substring = true).onLast().performClick()
            compose.waitForIdle()
        }
    }

    /** Run on lists Orbit Cloud first wherever the machine list has it; the machine the card opened on stays the one ticked. */
    @Test fun runOnListsOrbitCloudFirst() {
        val cloud = JsonObject(cloningRunner() + ghJson("""{"id":"r9","displayName":null,"managed":true}"""))
        card(FakeGithub(FakeGithub.connected()), runners = listOf(cloningRunner(), cloud))
        chooseFromGithub()
        compose.ghAwait("Orbit Cloud")
        val first = compose.onNodeWithTag("setup-run-on:r9").assertIsOff().fetchSemanticsNode().positionInRoot
        val second = compose.onNodeWithTag("setup-run-on:r1").assertIsOn().fetchSemanticsNode().positionInRoot
        assertTrue(first.y < second.y || first.y == second.y && first.x < second.x)
    }

    /** From GitHub is not the folder field's lock: a machine too old to make folders may still clone. */
    @Test fun aMachineTooOldToMakeFoldersMayStillChooseGithub() {
        card(FakeGithub(FakeGithub.connected()), runner = cloningRunner(makesFolders = false))
        compose.ghAwait(MachineSetupCopy.SETUP_FROM_GITHUB)
        compose.onNodeWithTag("setup-source-github").assertIsEnabled()
        chooseFromGithub()
        compose.ghAwait(MachineSetupCopy.setupGithubAccount("ada", 14))
    }

    /** The source is a choice, not a request: an offline machine's card still offers both, and says the machine is offline. */
    @Test fun anOfflineMachineStillOffersBothSources() {
        card(FakeGithub(FakeGithub.connected()), online = false)
        compose.ghAwait(MachineSetupCopy.SETUP_FROM_GITHUB)
        compose.onNodeWithTag("setup-source-github").assertIsEnabled()
        compose.ghAwait(MachineSetupCopy.setupOfflineCreate("orbit@austin"))
        createButton().assertIsNotEnabled()
    }

    /** Board `local` / `local-new`: an existing folder is its full path; a name typed there is refused before anything is asked. */
    @Test fun anExistingFolderTakesAFullPathOnly() {
        card(FakeGithub(GithubIntegration(available = false, connected = false)))
        compose.ghAwait(MachineSetupCopy.SETUP_FOLDER_HINT)
        compose.onNodeWithTag("setup-folder-existing").performClick()
        compose.waitForIdle()
        compose.ghAwait(WorkspaceMachinesCopy.EXISTING_PATH_HINT)
        compose.onNodeWithTag("setup-new-folder-name").performTextInput("orbit-web")
        compose.waitForIdle()
        createButton().assertIsNotEnabled()
        compose.onNodeWithTag("setup-new-folder-name").performTextReplacement("/Users/austin/orbit-repos/orbit-web")
        compose.waitUntil(10_000) { probed.contains("/Users/austin/orbit-repos/orbit-web") }
        compose.waitUntil(10_000) { runCatching { createButton().assertIsEnabled() }.isSuccess }
        nameField().assert(hasText("orbit-web"))
        createButton().performClick()
        compose.waitForIdle()
        assertEquals(listOf("r1"), ranOn.single())
        compose.ghShot("06-from-a-machine-existing-folder")
    }

    @Test fun notConnectedOffersConnectAndStaysChosenAcrossTheTripToGithub() {
        val github = FakeGithub(GithubIntegration(available = true, connected = false))
        card(github)
        chooseFromGithub()
        compose.ghAwait(MachineSetupCopy.SETUP_GITHUB_META)
        compose.ghAwait(MachineSetupCopy.SETUP_CONNECT_GITHUB_META)
        // Nothing to create until the account is connected: the field offers Connect, and the way back.
        createButton().assertIsNotEnabled()
        compose.onNodeWithTag("setup-source-machine").assertExists()
        compose.ghShot("01-from-github-not-connected")

        compose.onNodeWithTag("setup-github-connect").performClick()
        compose.waitUntil(10_000) { opened.isNotEmpty() }
        assertEquals("start ${GithubFlow.RETURN_PATH}", github.calls.first { it.startsWith("start") })
        assertEquals("https://github.com/login/oauth/authorize?client_id=fixture", opened.single())

        // GitHub's sign-in in the browser; the app comes back to the front connected.
        github.view = FakeGithub.connected()
        compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
        compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
        compose.ghAwait(MachineSetupCopy.setupGithubAccount("ada", 14))
        // Still on the picker it left from, not back on the folder's name.
        compose.onNodeWithTag("setup-new-folder-name").assertDoesNotExist()
        compose.onNodeWithTag("setup-source-github").assertIsSelected()
    }

    @Test fun needsReconnectSaysWhoAndAFailedStartSaysWhy() {
        val github = FakeGithub(GithubIntegration(available = true, connected = true, login = "ada", needsReconnect = true), failStart = "GitHub is down")
        card(github, runner = cloningRunner(clones = false))
        chooseFromGithub()
        compose.ghAwait(MachineSetupCopy.setupGithubSignInAgain("ada"))
        compose.ghAwait(MachineSetupCopy.SETUP_RECONNECT_GITHUB)
        compose.ghAwait(MachineSetupCopy.setupCloneUpdating("orbit@austin"))
        compose.onNodeWithTag("setup-github-connect").performClick()
        compose.ghAwait(MachineSetupCopy.setupGithubConnectFailed("Couldn't load this from Orbit. Please try again."))
        assertTrue(opened.isEmpty())
    }

    @Test fun theListShowsTheFirstEightThenWhatTheSearchFinds() {
        val github = FakeGithub(FakeGithub.connected())
        card(github)
        chooseFromGithub()
        compose.ghAwait("orbit-web")
        compose.ghAwait(MachineSetupCopy.setupGithubAccount("ada", 14))
        compose.ghAwait(MachineSetupCopy.SETUP_GITHUB_ADD_REPOSITORIES)
        compose.onAllNodesWithTag("setup-github-repo", useUnmergedTree = true).assertCountEquals(MachineSetup.FIRST_REPOSITORIES)
        compose.onAllNodesWithContentDescription(MachineSetupCopy.SETUP_GITHUB_PRIVATE, useUnmergedTree = true).fetchSemanticsNodes()
            .let { assertEquals(4, it.size) }
        compose.ghShot("02-from-github-repo-list")

        compose.onNodeWithTag("setup-github-settings").performClick()
        assertEquals(1, settingsOpened.size)

        compose.onNodeWithTag("setup-github-search").performTextInput("site")
        compose.waitUntil(10_000) { github.calls.contains("repos?q=site") }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("setup-github-repo", useUnmergedTree = true).fetchSemanticsNodes().size == 2 }
        compose.onNodeWithTag("setup-github-search").performTextReplacement("nothing-like-it")
        compose.ghAwait(MachineSetupCopy.SETUP_GITHUB_NONE)
    }

    @Test fun aListGitHubRefusesSaysWhy() {
        card(FakeGithub(FakeGithub.connected(), failList = "rate limited"))
        chooseFromGithub()
        compose.ghAwait(MachineSetupCopy.setupGithubListFailed("Couldn't load this from Orbit. Please try again."))
    }

    @Test fun aPickedRepositoryIsClonedOnlyIntoAFolderThatIsNotThere() {
        val github = FakeGithub(FakeGithub.connected())
        card(github)
        chooseFromGithub()
        compose.ghAwait("orbit-web")
        compose.onAllNodesWithTag("setup-github-repo", useUnmergedTree = true)[0].performClick()
        compose.waitForIdle()
        // Its folder by default is its name, which is there already on this machine.
        compose.ghAwait(MachineSetupCopy.setupGithubFolderExists("orbit@austin"))
        compose.ghAwait(MachineSetupCopy.SETUP_GITHUB_CLONED_META)
        assertTrue(probed.contains("/Users/austin/orbit-repos/orbit-web"))
        createButton().assertIsNotEnabled()
        compose.ghShot("03-from-github-picked-folder-exists")

        compose.onNodeWithTag("setup-github-folder").performTextReplacement("bad/name")
        compose.ghAwait(MachineSetupCopy.SETUP_NEW_FOLDER_INVALID)
        createButton().assertIsNotEnabled()

        compose.onNodeWithTag("setup-github-folder").performTextReplacement("orbit-web-2")
        compose.waitUntil(10_000) { probed.contains("/Users/austin/orbit-repos/orbit-web-2") }
        compose.waitUntil(10_000) { runCatching { createButton().assertIsEnabled() }.isSuccess }
        // Found: where the clone goes, and the Name follows its folder.
        compose.ghAwait("orbit-labs/orbit-web → ~/orbit-repos/orbit-web-2")
        compose.ghAwait(MachineSetupCopy.SETUP_GITHUB_DONE)
        nameField().assert(hasText("orbit-web-2"))
        compose.onNodeWithTag("setup-github-other-branch").performClick()
        compose.waitUntil(10_000) { github.calls.contains("branches 101") }
        compose.ghAwait("release/1.4")
        compose.onNodeWithTag("setup-github-branch").performTextInput("de")
        compose.onNodeWithText("dev", useUnmergedTree = true).performClick()
        compose.waitForIdle()
        compose.ghShot("04-from-github-picked-free-other-branch")

        createButton().performClick()
        compose.waitForIdle()
        val (folder, name) = created.single()
        val picked = folder as PickedFolder.Github
        assertEquals("orbit-web-2", name)
        assertEquals(GithubPick(101, "orbit-labs/orbit-web", true, "main", "dev", "orbit-web-2", "/Users/austin/orbit-repos/orbit-web-2"), picked.pick)
        assertEquals(ghJson("""{"name":"orbit-web-2","runnerId":"r1","github":{"repoId":101,"folder":"orbit-web-2","ref":"dev"}}"""),
            MachineSetup.createWorkspaceBody(name, "r1", picked))
    }

    /** An edited Name stays the person's; From a machine drops the repository, and the Name follows the typed folder again. */
    @Test fun anEditedNameIsSentAndTheWayBackDropsTheRepository() {
        card(FakeGithub(FakeGithub.connected()))
        chooseFromGithub()
        compose.ghAwait("orbit-api")
        compose.onAllNodesWithTag("setup-github-repo", useUnmergedTree = true)[1].performClick()
        compose.ghAwait("orbit-labs/orbit-api → ~/orbit-repos/orbit-api")
        nameField().assert(hasText("orbit-api"))
        compose.ghShot("05-from-github-picked-ready")

        nameField().performTextReplacement("api")
        createButton().assertIsEnabled().performClick()
        compose.waitForIdle()
        assertEquals("api", created.single().second)
        assertEquals(ghJson("""{"github":{"repoId":102,"folder":"orbit-api"}}"""), created.single().first.newWorkspace.toJson())

        compose.onNodeWithTag("setup-source-machine").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("setup-new-folder-name").assertExists()
        compose.onAllNodesWithText("orbit-labs/orbit-api → ~/orbit-repos/orbit-api", useUnmergedTree = true).assertCountEquals(0)
        createButton().assertIsNotEnabled()
    }
}

package io.orbitd.android.management

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.composer.MachineSetup
import io.orbitd.android.composer.ManagedRunner
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.protocol.User
import io.orbitd.android.core.teams.AccountKind
import io.orbitd.android.core.teams.AccountMember
import io.orbitd.android.core.teams.AccountMembers
import io.orbitd.android.core.teams.AccountRole
import io.orbitd.android.core.teams.AccountSummary
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.teams.AccountsState
import io.orbitd.android.teams.LocalAccounts
import java.time.ZoneOffset
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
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
 * A team's Cloud Machines and its members' own sign-ins (docs/team-design.md §6.1 and §6.2; boards 11 and 12 of
 * docs/mocks/team-accounts), over the controlled server: whose each machine is in the list and on its page, assigning it, why a member
 * gets none, what a member may do on a runner and its engines, what an admin sees of everybody's sign-ins — and none of it in a
 * personal account.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = ManagementShellApplication::class, qualifiers = "w411dp-h891dp")
class TeamMachinesTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createAndroidComposeRule<ComponentActivity>()
    private val fixture = ManagementFixture
    private val team = "0198f3a2-9999-7000-8000-000000000009"
    private val opened = mutableListOf<OrbitRoute>()

    @Before fun start() { fixture.reset(); fixture.runnerAlias = "Cloud Machine 1" }

    // The server.

    private val mine = """{"id":"${ManagementFixture.ME}","name":"Fixture"}"""
    private val meis = """{"id":"${ManagementFixture.OTHER}","name":"Mei"}"""
    /** The first runner as a team's Cloud Machine, assigned to [holder]. */
    private fun cloud(holder: String?, more: String = "") { fixture.runnerExtra = ""","managed":true,"assignedTo":$holder$more""" }
    private val seats = "Every seat of this team has its Cloud Machine already. An admin can assign one of them to you."
    private fun status(state: String, canEnsure: Boolean = false, runnerId: String? = null, reason: String? = null, says: String? = null) {
        fixture.capabilities = ManagementFixture.MANAGED_ON
        fixture.managedStatus = fixture.managed(state, runnerId, canEnsure = canEnsure, reason = reason, usable = state == "READY")
            .let { if (says == null) it else it.replace("\"message\":null", "\"message\":\"$says\"") }
    }
    /** The reader's accounts of Claude Code as a team's server sends them: Default left out. */
    private fun claude(vararg accounts: String) = if (accounts.isEmpty()) """{"engine":"claude","installed":true,"auth":"no","version":"2.1.287"}"""
        else """{"engine":"claude","installed":true,"auth":"yes","version":"2.1.287","removedDefault":{"home":"/","auth":"no"},
            "accounts":[${accounts.joinToString()}]}"""
    private fun account(id: String, name: String, auth: String = "yes") = """{"id":"$id","name":"$name","home":"/root/.orbit/accounts/$id","auth":"$auth"}"""

    // The app.

    /** The page as somebody with [role] in the team reads it, or in their own account without one. */
    private fun show(role: AccountRole?, page: @androidx.compose.runtime.Composable (ManagementApi) -> Unit) {
        val session = fixture.session()
        runBlocking { fixture.signIn(session) }
        val own = (session.state.value as AuthState.SignedIn).handle
        val handle = if (role == null) own else runBlocking { session.switchAccount(own, team) }
        val state = AccountsState(
            all = listOfNotNull(AccountSummary("own", AccountKind.PERSONAL, "Fixture"), role?.let { AccountSummary(team, AccountKind.TEAM, "Acme", role = it) }),
            handle = handle, user = User(ManagementFixture.ME, "a13@example.test", "Fixture"),
            members = role?.let { AccountMembers(listOf(AccountMember(ManagementFixture.ME, role = it, name = "Fixture"),
                AccountMember(ManagementFixture.OTHER, role = AccountRole.MEMBER, name = "Mei"))) })
        assertEquals("the team this test means to be in", role != null, state.team != null)
        val api = ManagementApi(session, handle)
        compose.setContent { CompositionLocalProvider(LocalAccounts provides state) { page(api) } }
    }
    private fun runner(role: AccountRole?, record: String? = null) {
        show(role) { RunnerScreen(it, ManagementFixture.RUNNER, record, 0, { r -> opened += r }, {}, {}) }
        if (record == null) await(RunnerCopy.CAPACITY)
    }
    private fun machines(role: AccountRole?) {
        show(role) { MachinesAndModelsPage(it, 0, { r -> opened += r }) }
        await(MachinesAndModels.NO_KEYS); await("Cloud Machine 1"); compose.waitForIdle()
    }
    private fun count(text: String, substring: Boolean = false) = compose.onAllNodesWithText(text, substring = substring, useUnmergedTree = true).fetchSemanticsNodes().size
    private fun tagged(tag: String) = compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().size
    private fun await(text: String) = compose.waitUntil(60_000) { count(text) > 0 }
    private fun awaitTag(tag: String) = compose.waitUntil(60_000) { tagged(tag) > 0 }
    private fun shown(vararg texts: String) = texts.forEach { assertTrue(it, count(it) > 0) }
    private fun absent(vararg texts: String) = texts.forEach { assertEquals(it, 0, count(it)) }
    private fun menu(name: String) { compose.onNodeWithContentDescription("More for $name").performScrollTo().performClick(); compose.waitForIdle() }

    // Whose a machine is.

    @Test fun theListSaysWhoseEachMachineIs() {
        cloud(mine)
        fixture.secondRunner = true
        fixture.runnerTwoExtra = ""","managed":true,"assignedTo":$meis"""
        fixture.runnerTwoOnline = false
        machines(AccountRole.MEMBER)
        shown("Assigned to Fixture", "Assigned to Mei")
        assertEquals("another member's machine away is not the reader's to see to", 0, tagged("needs-you:offline:${ManagementFixture.RUNNER_TWO}"))
        assertEquals("removing is an admin's", 0, compose.onAllNodesWithContentDescription("More for Cloud Machine 1").fetchSemanticsNodes().size)
    }

    @Test fun nobodysMachineSaysSoInTheListToo() { cloud("null"); machines(AccountRole.ADMIN); shown("Assigned to nobody yet") }

    @Test fun onesOwnMachineSaysSoAndIsNotAMembersToAssign() {
        cloud(mine)
        status("FAILED", runnerId = ManagementFixture.RUNNER)
        fixture.managedStatus = fixture.managedStatus.replace("\"canRetry\":false", "\"canRetry\":true")
        runner(AccountRole.MEMBER)
        shown("Assigned to", "Fixture", "Your Cloud Machine. Your sessions start here.")
        absent("Assign…")
        // Its state and its Retry are the member's own.
        awaitTag("managed-runner-notice")
        compose.onNodeWithText("Retry").performScrollTo().assertIsEnabled().performClick()
        compose.waitUntil(60_000) { "POST managed-runner/retry" in fixture.calls }
    }

    @Test fun anotherMembersMachineSaysSoAndShowsNoStateOfIt() {
        cloud(meis)
        status("NOT_PROVISIONED", reason = "MANAGED_RUNNER_SEATS_TAKEN", says = seats)
        runner(AccountRole.MEMBER)
        shown("Mei", "Their sessions start here.")
        absent("Assign…", RunnerCopy.REMOVE, RunnerCopy.ROTATE_TOKEN)
        assertEquals(0, tagged("managed-runner-notice"))
    }

    /** The first read of its status fails, and the page asks again by itself. */
    @Test fun aFailedReadOfItsStatusIsMadeAgainWhileThePageIsOpen() {
        cloud(mine)
        status("READY", runnerId = ManagementFixture.RUNNER)
        fixture.managedFailures = 1
        runner(AccountRole.MEMBER)
        compose.waitUntil(60_000) { count("Ready", substring = true) > 0 }
        assertTrue(fixture.calls.count { it == "GET managed-runner" } > 1)
        assertEquals("the head says it is ready, and no box says it again", 0, tagged("managed-runner-notice"))
    }

    @Test fun everyCloudMachineInTheListHasTheCloudAndTheWholeOfItsMembersName() {
        cloud("null")
        fixture.secondRunner = true
        fixture.runnerTwoExtra = ""","managed":true,"assignedTo":$meis"""
        machines(AccountRole.MEMBER)
        assertEquals(2, tagged("managed-runner-icon"))
    }

    @Test fun aCloudMachinesVersionHasItsNoteOnALineOfItsOwn() {
        cloud(meis)
        runner(AccountRole.MEMBER)
        shown("Version", "0.1.200", "Orbit moves it to each new build.")
    }

    // Max Concurrent and the first workspace, an admin's.

    private fun maxConcurrentEdits() = compose.onAllNodesWithContentDescription("Edit Max Concurrent").fetchSemanticsNodes().size

    private fun admins(role: AccountRole?) {
        runner(role)
        compose.onNodeWithContentDescription("Edit Max Concurrent").performScrollTo().performClick()
        await("Save")
        compose.onNodeWithText("Save").assertIsEnabled()
    }
    @Test fun anOwnerEditsMaxConcurrent() = admins(AccountRole.OWNER)
    @Test fun anAdminEditsMaxConcurrent() = admins(AccountRole.ADMIN)
    @Test fun aPersonalAccountEditsMaxConcurrent() = admins(null)

    /** A machine with no workspace of its own on it. */
    private fun bare(role: AccountRole?) { fixture.workspaceExtra = ""","runnerId":"${ManagementFixture.RUNNER_TWO}""""; runner(role) }

    @Test fun aMemberIsNotToldToStartASessionTheyHaveNoButtonFor() {
        bare(AccountRole.MEMBER)
        await("No workspaces yet")
        assertEquals(0, count("Start a session", substring = true))
    }

    @Test fun anAdminIsToldToStartASessionAndHasTheButton() {
        bare(AccountRole.ADMIN)
        compose.waitUntil(60_000) { count("Start a session and pick the folder", substring = true) > 0 }
        shown("Start a session")
    }

    // Assigning it.

    @Test fun anAdminAssignsItToAMember() {
        cloud("null")
        runner(AccountRole.ADMIN)
        shown("Nobody yet", "An admin can assign it to a member.")
        compose.onNodeWithTag("machine-assign").performScrollTo().performClick()
        awaitTag("machine-assign-sheet")
        compose.onNodeWithText("Assign Cloud Machine 1").assertExists()
        compose.onNodeWithTag("machine-assign:nobody").assertIsSelected().assertTextContains("Has it now")
        compose.onNodeWithTag("machine-assign:${ManagementFixture.ME}").assertTextContains("Admin")
        compose.onNodeWithTag("machine-assign-confirm").assertIsNotEnabled()
        compose.onNodeWithTag("machine-assign:${ManagementFixture.OTHER}").assertTextContains("Member").performClick()
        shown("• Mei's next sessions start on this machine.", "• What runs here now goes on.", "• The disk stays as it is.",
            "• Members' sign-ins stay theirs.", "• The machine's browser is cleared.")
        fixture.onAssign = { cloud(meis) }
        compose.onNodeWithTag("machine-assign-confirm").performScrollTo().performClick()
        compose.waitUntil(60_000) { tagged("machine-assign-sheet") == 0 }
        shown("Mei", "Their sessions start here.")
        assertEquals(listOf("""{"userId":"${ManagementFixture.OTHER}"}"""), fixture.assignBodies.toList())
    }

    @Test fun toNobodyIsSentAsNullAndTheReadersOwnStatusIsReadAgain() {
        cloud(mine)
        status("READY", runnerId = ManagementFixture.RUNNER)
        runner(AccountRole.OWNER)
        compose.onNodeWithTag("machine-assign").performScrollTo().performClick()
        awaitTag("machine-assign-sheet")
        compose.onNodeWithTag("machine-assign:${ManagementFixture.ME}").assertIsSelected().assertTextContains("Has it now")
        compose.onNodeWithTag("machine-assign:nobody").performClick()
        shown("• No member's sessions start on this machine by default.", "• Fixture's sign-ins stay theirs.")
        val reads = fixture.calls.count { it == "GET managed-runner" }
        fixture.onAssign = { cloud("null") }
        compose.onNodeWithTag("machine-assign-confirm").performScrollTo().performClick()
        compose.waitUntil(60_000) { tagged("machine-assign-sheet") == 0 }
        assertEquals(listOf("""{"userId":null}"""), fixture.assignBodies.toList())
        assertTrue(fixture.calls.count { it == "GET managed-runner" } > reads)
        shown("Nobody yet")
    }

    @Test fun aRefusalStaysOnTheSheetInTheServersWords() {
        cloud("null")
        val refusal = "Mei has Cloud Machine 2 already, and a member has one Cloud Machine."
        fixture.assignRefusal = refusal
        runner(AccountRole.ADMIN)
        compose.onNodeWithTag("machine-assign").performScrollTo().performClick()
        awaitTag("machine-assign-sheet")
        compose.onNodeWithTag("machine-assign:${ManagementFixture.OTHER}").performClick()
        compose.onNodeWithTag("machine-assign-confirm").performScrollTo().performClick()
        awaitTag("machine-assign-failure")
        compose.onNodeWithTag("machine-assign-failure").assertTextEquals(refusal)
        compose.onNodeWithTag("machine-assign-confirm").assertIsEnabled()
    }

    // Having none.

    @Test fun aMemberSetsUpTheirOwn() {
        cloud(meis)
        status("NOT_PROVISIONED", canEnsure = true)
        machines(AccountRole.MEMBER)
        awaitTag("managed-runner-entry")
        absent(RunnerCopy.ADD)
    }

    @Test fun withEverySeatTakenTheServerSaysWhyAndThereIsNoButton() {
        cloud(meis)
        status("NOT_PROVISIONED", reason = "MANAGED_RUNNER_SEATS_TAKEN", says = seats)
        machines(AccountRole.MEMBER)
        awaitTag("managed-runner-seats")
        compose.onNodeWithTag("managed-runner-seats").assertTextEquals(seats).assertHasNoClickAction()
        assertEquals(0, tagged("managed-runner-entry"))
    }

    @Test fun aViewerIsOfferedNone() {
        cloud(meis)
        status("NOT_PROVISIONED", reason = "MANAGED_RUNNER_NOT_ELIGIBLE", says = "A viewer has no Cloud Machine.")
        machines(AccountRole.VIEWER)
        assertEquals(0, tagged("managed-runner-entry") + tagged("managed-runner-seats"))
    }

    // Sign-ins.

    @Test fun aMemberOpensAnEngineAndNothingOfAnAdmins() {
        fixture.runnerAlias = "acme-build"
        fixture.runnerEngines = "[${claude()}]"
        runner(AccountRole.MEMBER)
        shown("Your sign-ins here are used only for sessions you ask for.")
        absent("Assigned to", "Members' sign-ins", RunnerCopy.ROTATE_TOKEN, RunnerCopy.REMOVE, RunnerCopy.UPDATE_ENGINES_NOW)
        assertEquals("the page is not closed to a member", 0, tagged("team-admin-only"))
        shown("Max Concurrent")
        assertEquals("capacity is an admin's", 0, maxConcurrentEdits())
        compose.onNodeWithTag("engine-row:claude").performScrollTo().performClick()
        assertEquals("engine:claude", opened.single().recordId)
    }

    @Test fun theFirstSignInNamesNoAccountAndTakesTheServersOwn() {
        fixture.runnerEngines = "[${claude()}]"
        // The server makes the account, under a slot this page never asked for.
        fixture.loginStarted = """{"status":"awaiting_code","engine":"claude","account":"3f9a1c2e","url":"https://claude.ai/oauth"}"""
        runner(AccountRole.MEMBER, "engine:claude")
        awaitTag("own-sign-in")
        absent("Default")
        compose.onNodeWithTag("own-sign-in").performClick()
        await(AccountCopy.CANCEL)
        assertEquals("""{"engine":"claude"}""", fixture.loginBodies.single().toString())
        compose.waitUntil(60_000) { compose.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().isNotEmpty() }
        fixture.onCode = { fixture.runnerEngines = "[${claude(account("3f9a1c2e", "Fixture"))}]" }
        fixture.codeSent = """{"status":"done","engine":"claude","account":"3f9a1c2e"}"""
        compose.onNode(hasSetTextAction()).performTextInput("code")
        compose.onNodeWithText("Submit", substring = true).performScrollTo().performClick()
        await("Fixture")
        compose.waitUntil(60_000) { count("Add Account") > 0 }
        absent("Default")
    }

    @Test fun aRefusedSignInSaysWhyInTheServersWords() {
        val refusal = "Another member is signing in on this runner. Try again when they are done."
        fixture.runnerEngines = "[${claude()}]"
        fixture.loginRelay = """{"status":"awaiting_code","engine":"claude","account":"9d1b77aa","url":"https://claude.ai/oauth"}"""
        fixture.loginRefusal = refusal
        runner(AccountRole.MEMBER, "engine:claude")
        awaitTag("own-sign-in")
        compose.onNodeWithTag("own-sign-in").performClick()
        await(refusal)
        assertEquals("nothing of the other member's sign-in", 0, compose.onAllNodes(hasSetTextAction()).fetchSemanticsNodes().size)
    }

    @Test fun aMembersOwnAccountIsRenamedPausedAndRemovedAndHasNoDefault() {
        fixture.runnerExtra = ""","capabilities":["claude-account-swap/v1","claude-account-move/v1","claude-default-sign-out/v1"]"""
        fixture.runnerEngines = "[${claude(account("3f9a1c2e", "Fixture"))}]"
        runner(AccountRole.MEMBER, "engine:claude")
        await("Fixture")
        shown("Your sign-ins here are used only for sessions you ask for.")
        absent("Default", RunnerAccountCopy.USE_AGAIN, RunnerCopy.UPDATE_ENGINES_NOW)
        menu("Fixture")
        shown("Rename…", "Pause…", "Remove…")
        assertEquals(0, tagged("account-set-default") + tagged("account-sign-out"))
        compose.onNodeWithText("Remove…").performClick()
        await("Its sign-in is deleted from Cloud Machine 1. Your sessions that need it wait until you sign in again.")
        absent("Default")
        assertEquals("the removal's words name no Default", 0, count("Default", substring = true))
    }

    @Test fun aViewerOnlySignsOut() {
        fixture.runnerEngines = "[${claude(account("3f9a1c2e", "Fixture", auth = "no"))}]"
        runner(AccountRole.VIEWER, "engine:claude")
        await("Fixture")
        awaitTag("team-admin-only")
        absent("Sign In", "Add Account")
        menu("Fixture")
        shown("Remove…")
        absent("Rename…", "Pause…")
    }

    @Test fun grokIsSignedOutByTheMemberWhoseItIs() {
        fixture.runnerExtra = ""","capabilities":["account-sign-out/v1"]"""
        fixture.runnerEngines = """[{"engine":"grok","installed":true,"auth":"yes","version":"1.2.0"}]"""
        runner(AccountRole.MEMBER, "engine:grok")
        await("Default")
        menu("Default")
        compose.onNodeWithTag("account-sign-out").performClick()
        await("Its sign-in is deleted from Cloud Machine 1. Your sessions that need it wait until you sign in again.")
        compose.onNodeWithTag("sign-out-confirm").performClick()
        compose.waitUntil(60_000) { "POST runners/${ManagementFixture.RUNNER}/accounts/grok/default/sign-out" in fixture.calls }
    }

    @Test fun anAdminReadsWhoseTheSignInsAre() {
        fixture.runnerExtra = ""","memberLogins":[{"engine":"claude","member":$meis,"signedInAt":"2026-12-03T12:00:00.000Z"},
            {"engine":"codex","member":null,"signedInAt":"2026-12-09T12:00:00.000Z"}]"""
        runner(AccountRole.ADMIN)
        shown("Members' sign-ins", "Mei", "Claude Code · Since Dec 3, 2026", "Somebody who left the team",
            "Codex · Since Dec 9, 2026 · Still to be signed out", "Only the member who signed in can change a sign-in.")
        compose.onNodeWithTag("member-sign-in:0").assertHasNoClickAction()
    }

    @Test fun noSignInsYetSaysSo() {
        fixture.runnerExtra = ""","memberLogins":[]"""
        runner(AccountRole.OWNER)
        shown("Members' sign-ins", "No member has signed in here yet.")
    }

    // A personal account.

    private val signedOut = """[{"engine":"claude","installed":true,"auth":"no","version":"2.1.287"},{"engine":"codex","installed":true,"auth":"no","version":"0.1"}]"""

    @Test fun aTeamSaysTheReaderIsNotSignedIn() {
        fixture.runnerAlias = "acme-build"
        fixture.runnerEngines = signedOut
        runner(AccountRole.MEMBER)
        await("You're not signed in here")
        assertTrue(count("Your sessions can't run on a subscription here until you sign in.", substring = true) > 0)
        absent("No coding CLI is signed in")
        assertEquals(0, count("Nothing can run on this machine until one is", substring = true))
    }

    @Test fun anotherMembersMachineLeavesTheNoCliCardOut() {
        cloud(meis)
        fixture.runnerEngines = signedOut
        runner(AccountRole.MEMBER)
        absent("You're not signed in here", "No coding CLI is signed in")
    }

    @Test fun aTeamMachineListSaysTheReaderIsNotSignedIn() {
        fixture.runnerEngines = signedOut
        machines(AccountRole.MEMBER)
        compose.waitUntil(60_000) { count("You're not signed in here", substring = true) > 0 }
        assertEquals(0, count("No coding CLI signed in", substring = true))
    }

    @Test fun anotherMembersMachineListLeavesTheNoCliLineOut() {
        cloud(meis)
        fixture.runnerEngines = signedOut
        machines(AccountRole.MEMBER)
        absent("You're not signed in here", "No coding CLI is signed in", "No coding CLI signed in")
        assertEquals(0, count("you're not signed in here", substring = true))
    }

    @Test fun aPersonalAccountKeepsTheNoCliWords() {
        fixture.runnerEngines = """[{"engine":"claude","installed":true,"auth":"no","version":"2.1.287"}]"""
        runner(null)
        await("No coding CLI is signed in")
        assertTrue(count("Nothing can run on this machine until one is", substring = true) > 0)
        absent("You're not signed in here")
    }

    @Test fun aPersonalMachineListKeepsTheNoCliWords() {
        fixture.runnerEngines = """[{"engine":"claude","installed":true,"auth":"no","version":"2.1.287"}]"""
        machines(null)
        compose.waitUntil(60_000) { count("No coding CLI signed in", substring = true) > 0 }
        absent("You're not signed in here")
    }

    @Test fun aPersonalAccountIsAsItWas() {
        fixture.runnerAlias = "HPC"
        fixture.runnerExtra = ""","capabilities":["claude-account-swap/v1","claude-account-move/v1","claude-default-sign-out/v1"]"""
        fixture.runnerEngines = """[{"engine":"claude","installed":true,"auth":"yes","version":"2.1.287","accounts":[${account("default", "")},${account("3f9a1c2e", "Work")}]}]"""
        runner(null)
        absent("Assigned to", "Assign…", "Members' sign-ins", "Your sign-ins here are used only for sessions you ask for.")
        shown(RunnerCopy.ROTATE_TOKEN, RunnerCopy.REMOVE, RunnerCopy.UPDATE_ENGINES_NOW)
    }

    @Test fun aPersonalAccountsEnginePageKeepsItsDefault() {
        fixture.runnerExtra = ""","capabilities":["claude-account-swap/v1","claude-account-move/v1","claude-default-sign-out/v1"]"""
        fixture.runnerEngines = """[{"engine":"claude","installed":true,"auth":"yes","version":"2.1.287","accounts":[${account("default", "")},${account("3f9a1c2e", "Work")}]}]"""
        runner(null, "engine:claude")
        await("Default"); shown("Work", RunnerCopy.UPDATE_ENGINES_NOW)
        absent("Your sign-ins here are used only for sessions you ask for.")
        menu("Work")
        awaitTag("account-set-default")
        compose.onNodeWithText("Remove…").performClick()
        await(RunnerAccountCopy.REMOVE_DETAIL)
    }

    @Test fun aPersonalAccountsRefusedSignInReadsAsItDid() {
        fixture.runnerEngines = "[${claude()}]"
        fixture.loginRefusal = "Not now."
        runner(null, "engine:claude")
        await("Default")
        compose.onNodeWithText("Sign In").performScrollTo().performClick()
        compose.waitUntil(60_000) { fixture.loginBodies.isNotEmpty() && count("Request failed", substring = true) > 0 }
        absent("Not now.")
    }

    // The words and the picks, on their own.

    private fun machine(vararg fields: Pair<String, JsonObject?>) = JsonObject(buildJsonObject { put("id", "r1"); put("name", "orbit-cloud"); put("managed", true) } +
        fields.associate { (key, value) -> key to (value ?: kotlinx.serialization.json.JsonNull) })
    private val person = buildJsonObject { put("id", "u2"); put("name", "Mei") }

    @Test fun nobodysIsToldFromAMachineThatIsNoTeams() {
        assertNull(TeamMachines.listLine(machine()))
        assertEquals("Assigned to nobody yet", TeamMachines.listLine(machine("assignedTo" to null)))
        assertEquals("Assigned to Mei", TeamMachines.listLine(machine("assignedTo" to person)))
        assertFalse(TeamMachines.isAnothers(machine("assignedTo" to null), null))
        assertTrue(TeamMachines.isAnothers(machine("assignedTo" to person), null))
        assertFalse(TeamMachines.isAnothers(machine("assignedTo" to person), "u2"))
    }

    @Test fun aTeamsMachineKeepsItsNameWhereAPersonsIsOrbitCloud() {
        val workspace = buildJsonObject { put("id", "w1"); put("runnerId", "r1") }
        val named = JsonObject(machine() + ("displayName" to kotlinx.serialization.json.JsonPrimitive("Cloud Machine 3")))
        assertEquals(RunnerCopy.MANAGED_RUNNER_LABEL, settingsWorkspaceMachineLabel(workspace, listOf(named), null))
        assertEquals("Cloud Machine 3", settingsWorkspaceMachineLabel(workspace, listOf(JsonObject(named + ("assignedTo" to person))), null))
    }

    private fun online(id: String, vararg fields: Pair<String, JsonObject?>) = JsonObject(machine(*fields) + mapOf("id" to JsonPrimitive(id),
        "online" to JsonPrimitive(true), "lastHeartbeatAt" to JsonPrimitive(java.time.Instant.now().toString())))

    @Test fun nothingIsSetUpOrStartedOnAnotherMembersMachine() {
        val meis = online("r1", "assignedTo" to person)
        assertEquals(emptyList<Any>(), MachineSetup.machinesToSetUp(listOf(meis), emptyList(), readerId = "u1"))
        assertNull(MachineSetup.firstOnlineRunnerId(listOf(meis), readerId = "u1"))
        assertEquals("Assigned to Mei", MachineSetup.newWorkspaceMachines(listOf(meis), emptyList()).single().whose)
        assertEquals("r1", MachineSetup.firstOnlineRunnerId(listOf(meis), readerId = "u2"))
    }

    /** No status is passed: the reader's own machine is known by the person it is assigned to, before its status has been read. */
    @Test fun aNewSessionStartsOnTheReadersOwnMachineAndNotOnNobodys() {
        val nobodys = online("r0", "assignedTo" to null)
        val own = online("r1", "assignedTo" to person)
        assertEquals("r1", MachineSetup.firstOnlineRunnerId(listOf(nobodys, own), readerId = "u2"))
        assertEquals("nobody's, where there is no other", "r0", MachineSetup.firstOnlineRunnerId(listOf(nobodys), readerId = "u2"))
        val build = JsonObject(online("r2") - "managed")
        assertEquals("the list's order otherwise", "r2", MachineSetup.firstOnlineRunnerId(listOf(nobodys, build, own), readerId = "u2"))
    }

    @Test fun aSignInsDayIsTheReaders() = assertEquals("Codex · Since Dec 9, 2026", TeamMachines.signInLine(buildJsonObject {
        put("engine", "codex"); put("signedInAt", "2026-12-09T12:00:00.000Z"); put("member", person) }, ZoneOffset.UTC))
}

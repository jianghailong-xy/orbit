package io.orbitd.android.teams

import android.content.Intent
import android.net.Uri
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.EXTRA_ACCOUNT
import io.orbitd.android.MainActivity
import io.orbitd.android.NavShell
import io.orbitd.android.NavShellApplication
import io.orbitd.android.OrbitApplication
import io.orbitd.android.awaitSignedIn
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.teams.TeamLink
import io.orbitd.android.core.teams.TeamPage
import io.orbitd.android.hasRowMenu
import io.orbitd.android.navigation.ObjectId
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Team accounts on a phone (docs/mocks/team-accounts, boards 3 and 5): the production Activity, store and navigation over [NavShell],
 * for somebody in a team where they are an Admin and in a second one. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = NavShellApplication::class, qualifiers = "w411dp-h891dp")
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class TeamAccountsShellTest {
    @get:Rule(order = 0)
    val mainDispatcher = object : TestWatcher() {
        override fun starting(description: Description) { Dispatchers.setMain(UnconfinedTestDispatcher()) }
        override fun finished(description: Description) { Dispatchers.resetMain() }
    }
    @get:Rule(order = 1)
    val compose = createAndroidComposeRule<MainActivity>()

    private val acme = "34A05cAccountAcme00001"
    private val lab = "34A05cAccountLab000001"
    private val mei = "34A05cMemberMei0000001"
    private val mine = "34A05cSessionTeamMine1"
    private val hers = "34A05cSessionTeamHers1"
    private val inLab = "34A05cSessionLabKeys01"
    /** Every request with the account it was asked in, `-` for the person's own. */
    private val asked = CopyOnWriteArrayList<String>()
    @Volatile private var shared = false
    private val myTask = "34A05cTaskTeamMine0001"
    private val herTask = "34A05cTaskTeamHers0001"
    private val move = "34A05cMoveRequest00001"
    @Volatile private var taskShared = false
    @Volatile private var moves = false
    @Volatile private var asking = false

    @Before fun start() { NavShell.reset() }

    @Test fun somebodyInNoTeamSeesNothingOfTeams() {
        NavShell.inAccount = { _, api -> if (api.path == listOf("accounts")) ok("[${own()}]") else null }
        signIn()
        await { exists(hasRowMenu("Options for Plain notes")) && app().accounts.state.value.all.size == 1 }
        compose.onAllNodesWithTag("account-chip").assertCountEquals(0)
        compose.onAllNodesWithTag("work-scope").assertCountEquals(0)
        openDrawer()
        compose.onAllNodesWithTag("account-row", useUnmergedTree = true).assertCountEquals(0)
        // Create a team is in Settings instead, and Cancel goes back there.
        compose.onNodeWithTag("drawer:settings").performClick()
        await { exists(hasText("Create a team") and hasClickAction()) }
        compose.onNode(hasText("Create a team") and hasClickAction()).performScrollTo().performClick()
        await { exists(hasTestTag("team-name")) }
        compose.onNodeWithText("Cancel").performClick()
        await { !exists(hasTestTag("team-pages")) }
        compose.onNode(hasText("Create a team") and hasClickAction()).assertExists()
    }

    /** A team made here opens on what it needs next, and one key makes one team however often it is sent. */
    @Test fun aNewTeamOpensOnGetStarted() {
        var tries = 0
        var made = false
        NavShell.inAccount = { account, api ->
            val path = api.path.joinToString("/")
            asked += "${api.method} $path" + api.body?.let { " " + it.decodeToString() }.orEmpty()
            when {
                path == "accounts" && api.method == HttpMethod.POST -> if (tries++ == 0) ApiResponse(500, ByteArray(0)) else { made = true; ok(harbor()) }
                path == "accounts" -> ok(if (made) "[${own()},${harbor()}]" else "[${own()}]")
                account == null -> null
                path == "account/members" -> ok("""{"members":[{"userId":"u1","role":"OWNER","name":"Owner"}],"invites":[]}""")
                path == "account/join-link" -> ok(if (api.method == HttpMethod.POST) """{"link":"https://orbit.example/join#l1"}""" else """{"link":null}""")
                path == "workspaces" || path == "sessions" || path == "projects" -> ok("[]")
                path == "tasks/page" -> ok("""{"items":[],"nextCursor":null}""")
                path == "account/invites" -> if ("full" in api.body!!.decodeToString()) ApiResponse(409, """{"code":"TEAM_SEATS_FULL","message":"Full"}""".encodeToByteArray())
                    else ok("""{"email":"lee@acme.test","emailQueued":false,"link":"https://orbit.example/team-invite#t1"}""")
                else -> null
            }
        }
        signIn()
        await { app().accounts.state.value.all.size == 1 }
        compose.runOnIdle { app().accounts.open(TeamPage.CREATE) }
        await { exists(hasTestTag("team-name")) }
        compose.onNodeWithTag("team-name").performTextInput("Harbor")
        compose.onNodeWithTag("create-team-send").performClick()
        await { exists(hasText("Couldn't create the team"), true) }
        compose.onNodeWithTag("create-team-send").performClick()
        await { app().accounts.state.value.team?.name == "Harbor" && exists(hasText("Get Harbor started")) }
        val sent = asked.filter { it.startsWith("POST accounts ") }
        assertEquals("$sent", 2, sent.size)
        assertEquals("the same key both times", 1, sent.toSet().size)
        await { app().accounts.state.value.joinLinkRead }
        compose.onNodeWithTag("copy-team-link").performScrollTo().performClick()
        await { exists(hasText("https://orbit.example/join#l1")) }
        // Several at once: the one that was sent leaves the field, the rest say why they stay.
        compose.onNodeWithText("Invite by email").performScrollTo().performClick()
        await { exists(hasTestTag("invite-emails")) }
        compose.onNodeWithTag("invite-emails").performTextInput("lee@acme.test, nobody, full@acme.test")
        compose.onNodeWithTag("invite-send").performScrollTo().performClick()
        await { exists(hasTestTag("invite-links")) && exists(hasText("nobody is not a full email address.")) && exists(hasText("1 invitation was not sent.")) }
        compose.onNodeWithTag("invite-emails").assertTextContains("nobody, full@acme.test")
        compose.onNodeWithText("Done").performScrollTo().performClick()
        await { exists(hasText("Get Harbor started")) }
        compose.onNodeWithTag("team-page-close").performClick()
        await { !exists(hasTestTag("team-pages")) }
        openDrawer()
        compose.onNodeWithTag("drawer:get-started").performClick()
        await { exists(hasText("Get Harbor started")) }
    }

    /** A team's own link: signed out it says what it is for, signed in it asks, and it tells what came of it. */
    @Test fun somebodyAsksToJoinByTheTeamsLink() {
        var request: String? = null
        NavShell.inAccount = { _, api -> when (api.path.joinToString("/")) {
            "accounts" -> ok("[${own()}]")
            "accounts/join/view" -> ok("""{"teamName":"Acme","invitedBy":"Mei"}""")
            "accounts/join/mine" -> ok("""{"account":null,"request":$request}""")
            "accounts/join" -> { request = """{"id":"q1","state":"PENDING","teamName":"Acme"}"""; ok("""{"account":null,"request":$request}""") }
            "accounts/join/q1" -> { request = null; ok("{}") }
            else -> null
        } }
        signIn()
        compose.runOnIdle { app().accounts.open(TeamLink.Join("tok")) }
        await { exists(hasText("Ask to join Acme")) && exists(hasText("Mei invited you.")) }
        compose.onNodeWithTag("team-link-action").performScrollTo().performClick()
        await { exists(hasText("You asked to join Acme")) }
        compose.onNodeWithText("Withdraw request").performScrollTo().performClick()
        await { exists(hasText("Ask to join Acme")) }
        compose.onNodeWithText("Not now").performScrollTo().performClick()
        await { !exists(hasTestTag("team-pages")) }
    }

    /** An Admin lets in somebody who asked, as a Viewer. */
    @Test fun anAdminLetsSomebodyIn() {
        asking = true
        NavShell.inAccount = ::answer
        signIn()
        await { app().accounts.state.value.all.size == 3 }
        compose.runOnIdle { app().accounts.switchTo(app().accounts.state.value.all.first { it.name == "Acme" }) }
        await { app().accounts.state.value.joinRequests.size == 1 }
        openDrawer()
        compose.onNodeWithTag("account-row").performClick()
        await { exists(hasText("Waiting on you") and hasClickAction()) }
        compose.onNode(hasText("Waiting on you") and hasClickAction()).performClick()
        await { exists(hasTestTag("join-request:q1")) }
        compose.onNodeWithText("lee@acme.test asks to join Acme").assertExists()
        compose.onNodeWithContentDescription("Role for lee@acme.test: Member").performClick()
        compose.onNodeWithText("Viewer").performClick()
        compose.onNodeWithText("Let in").performScrollTo().performClick()
        await { asked.any { it == """POST account/join-requests/q1/approve $acme {"role":"VIEWER"}""" } && !exists(hasTestTag("join-request:q1")) }
    }

    /** The notification of somebody who asks to join, pressed in the person's own account: that team, on their request. */
    @Test fun aJoinNotificationOpensItsRequest() {
        val request = "34A05cJoinRequest00009"
        val rest = (1..9).joinToString("") { """,{"id":"q$it","name":"Lee","email":"lee$it@acme.test"}""" }
        NavShell.inAccount = { account, api ->
            if (api.path.joinToString("/") == "account/join-requests") ok("""[{"id":"q0","name":"Lee","email":"lee0@acme.test"}$rest,{"id":"$request","name":"Wang","email":"wang@acme.test"}]""")
            else answer(account, api)
        }
        signIn()
        await { app().accounts.state.value.all.size == 3 }
        compose.activityRule.scenario.onActivity {
            val launch = it.intent
            MainActivity::class.java.getDeclaredMethod("onNewIntent", Intent::class.java).apply { isAccessible = true }
                .invoke(it, Intent(Intent.ACTION_VIEW, Uri.parse("orbit://join-request/${ObjectId.canonical(request)}")).setClass(it, MainActivity::class.java)
                    .putExtra(EXTRA_ACCOUNT, ObjectId.canonical(acme)).setIdentifier("orbit:push"))
            it.intent = launch
        }
        await { app().accounts.state.value.team?.name == "Acme" && exists(hasTestTag("join-request:$request")) }
        compose.waitForIdle()
        compose.onNodeWithText("wang@acme.test asks to join Acme").assertIsDisplayed()
        compose.onNodeWithText("lee0@acme.test asks to join Acme").assertIsNotDisplayed()
        compose.onNodeWithTag("team-page-close").performClick()
        await { !exists(hasTestTag("team-pages")) }
    }

    /** Nor on a task's page: its run still waits for them, in the words it always had. */
    @Test fun somebodyInNoTeamSeesTheTaskPageAsItWas() {
        NavShell.inAccount = { _, api ->
            val path = api.path.joinToString("/") { if (ObjectId.same(it, myTask)) myTask else it }
            if (path == "accounts") ok("[${own()}]") else taskAnswer(path, "")
        }
        signIn()
        await { app().accounts.state.value.all.size == 1 }
        compose.runOnIdle { app().accounts.openIn("u1", "orbit-task:$myTask") }
        await { exists(hasTestTag("task-owner-waiting")) }
        compose.onNodeWithText("Waiting for your confirmation", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("Judged by · the account owner", substring = true, useUnmergedTree = true).assertExists()
        for (tag in listOf("session-audience", "account-chip", "team-row-line")) compose.onAllNodesWithTag(tag, useUnmergedTree = true).assertCountEquals(0)
        compose.onAllNodesWithContentDescription("Account: Owner", useUnmergedTree = true).assertCountEquals(0)
    }

    @Test fun theAccountRowSwitchesAndTheTeamsListSaysWhoseWorkItIs() {
        NavShell.inAccount = ::answer
        signIn()
        await { app().accounts.state.value.all.size == 3 && exists(hasRowMenu("Options for Plain notes")) }
        // The list's bar does not say whose account it is: the drawer does.
        compose.onAllNodesWithTag("account-chip", useUnmergedTree = true).assertCountEquals(0)
        openDrawer()
        compose.onNodeWithTag("account-row-waiting", useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("account-row").performClick()
        await { exists(hasTestTag("account-acme")) }
        compose.onNode(hasTestTag("account-lab") and hasAnyDescendant(hasContentDescription("3 waiting on you")), useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("account-acme").performClick()

        // Mine: a private session of the reader's, with its lock.
        await { exists(hasRowMenu("Options for Rotate the keys")) && exists(hasTestTag("work-scope")) }
        assertTrue("$asked", "GET sessions $acme" in asked)
        assertTrue("what the last account listed is gone", !exists(hasRowMenu("Options for Plain notes")))
        compose.onNodeWithTag("session-mark-lock", useUnmergedTree = true).assertExists()
        compose.onAllNodesWithTag("needs-you-toast", useUnmergedTree = true).assertCountEquals(0) // It waited there before the switch: no news.
        // Team: what its members share, with who is in charge, and what waits on them is not asked of the reader.
        compose.onNodeWithTag("work-scope:TEAM").performClick()
        await { exists(hasRowMenu("Options for Ship the parser")) }
        assertTrue("$asked", "GET sessions?scope=team $acme" in asked)
        compose.onNodeWithText("Waiting on Mei", useUnmergedTree = true).assertExists()
        compose.onNodeWithContentDescription("In charge: Mei", useUnmergedTree = true).assertExists()
        openDrawer()
        compose.onNodeWithContentDescription("Account: Acme, team").assertExists()
    }

    /** ㉑: a card on another member's work says whose answer it is, with its buttons off, and an Admin may put somebody else in charge. */
    @Test fun aCardOnAnotherMembersWorkIsTheirsToAnswer() {
        NavShell.inAccount = ::answer
        signIn()
        await { app().accounts.state.value.all.size == 3 }
        compose.runOnIdle { app().accounts.openIn(acme, "orbit-session:$hers") }
        await { exists(hasTestTag("card-answers-to"), true) }
        compose.onNodeWithText("Answers to Mei. Only the person in charge decides.", useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("card-hand-over", useUnmergedTree = true).performScrollTo().performClick()
        await { exists(hasTestTag("hand-over:u1")) }
        compose.onNodeWithTag("hand-over-save").assertIsNotEnabled()
        compose.onNodeWithTag("hand-over:u1").performClick()
        compose.onNodeWithTag("hand-over-save").assertIsEnabled().performClick()
        await { asked.any { it.startsWith("PATCH account/work/session/$hers/responsible $acme") } }
    }

    /** ⑳: a session's title says it is private, and opens who can see it. */
    @Test fun aSessionsTitleOpensWhoCanSeeIt() {
        NavShell.inAccount = ::answer
        signIn()
        await { app().accounts.state.value.all.size == 3 }
        compose.runOnIdle { app().accounts.openIn(acme, "orbit-session:$mine") }
        await { exists(hasContentDescription("Rotate the keys, only you see it")) }
        compose.onNodeWithTag("session-audience").performClick()
        await { exists(hasTestTag("session-audience-change")) }
        compose.onNodeWithTag("session-audience-change").performScrollTo().performClick()
        await { shared && exists(hasContentDescription("Rotate the keys, shared with the team")) }
        assertEquals("""PATCH account/work/session/$mine/visibility $acme {"visibility":"TEAM"}""", asked.single { it.startsWith("PATCH") })
    }

    /** The task page has the session's control: the person in charge shares their task, and makes it private again. */
    @Test fun aTasksTitleOpensWhoCanSeeIt() {
        NavShell.inAccount = ::answer
        signIn()
        await { app().accounts.state.value.all.size == 3 }
        compose.runOnIdle { app().accounts.openIn(acme, "orbit-task:$myTask") }
        await { exists(hasContentDescription("Rename the job, only you see it")) }
        compose.onNodeWithContentDescription("Account: Acme").assertExists()
        compose.onNodeWithText("Waiting for your confirmation", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("Judged by · the person in charge", substring = true, useUnmergedTree = true).assertExists()
        for ((says, sent) in listOf("shared with the team" to "TEAM", "only you see it" to "PRIVATE")) {
            compose.onNodeWithTag("session-audience").performClick()
            await { exists(hasTestTag("session-audience-change")) }
            compose.onNodeWithText("Who can see this task").assertExists()
            compose.onNodeWithTag("session-audience-change").performScrollTo().performClick()
            await { exists(hasContentDescription("Rename the job, $says")) && !exists(hasTestTag("session-audience-sheet")) }
            assertEquals("""PATCH account/work/task/$myTask/visibility $acme {"visibility":"$sent"}""", asked.last { it.startsWith("PATCH") })
        }
    }

    /** A colleague's task names whom it waits on, and says who sees it with nothing to change that. */
    @Test fun aColleaguesTaskWaitsOnThem() {
        NavShell.inAccount = ::answer
        signIn()
        await { app().accounts.state.value.all.size == 3 }
        compose.runOnIdle { app().accounts.openIn(acme, "orbit-task:$herTask") }
        await { exists(hasText("Waiting on Mei"), true) }
        compose.onAllNodesWithText("Waiting for your confirmation", useUnmergedTree = true).assertCountEquals(0)
        compose.onNodeWithText("Shared with Acme · in charge: Mei", useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("session-audience").performClick()
        await { exists(hasText("Only the person in charge can change who sees it."), true) }
        compose.onAllNodesWithTag("session-audience-change").assertCountEquals(0)
    }

    /** An Admin answers a member's request to take a task out of the team, in Waiting on you. */
    @Test fun anAdminAnswersARequestToTakeATaskOut() {
        moves = true
        NavShell.inAccount = ::answer
        signIn()
        await { app().accounts.state.value.all.size == 3 }
        compose.runOnIdle { app().accounts.switchTo(app().accounts.state.value.all.first { it.name == "Acme" }) }
        await { app().accounts.state.value.moveRequests.size == 1 }
        openDrawer()
        compose.onNodeWithTag("account-row").performClick()
        await { exists(hasText("Waiting on you") and hasClickAction()) }
        compose.onNode(hasText("Waiting on you") and hasClickAction()).performClick()
        await { exists(hasTestTag("move-request:$move")) }
        compose.onNodeWithText("Mei asks to move a task out of Acme").assertExists()
        compose.onNodeWithText("Decline").assertExists()
        compose.onNodeWithText("Approve").performClick()
        await { asked.any { it.startsWith("POST account/move-requests/$move/approve $acme") } && !exists(hasTestTag("move-request:$move")) }
        // A Member is not asked, and their app does not read what only an Admin may.
        assertTrue("$asked", asked.none { "move-requests" in it && lab in it })
    }

    /** ⑬: a notification of another account opens that account, and its item in it. */
    @Test fun aNotificationOpensItsOwnAccount() {
        NavShell.inAccount = ::answer
        signIn()
        await { app().accounts.state.value.all.size == 3 }
        compose.activityRule.scenario.onActivity {
            val launch = it.intent
            MainActivity::class.java.getDeclaredMethod("onNewIntent", Intent::class.java).apply { isAccessible = true }
                .invoke(it, Intent(Intent.ACTION_VIEW, Uri.parse("orbit-session:$inLab")).setClass(it, MainActivity::class.java)
                    .putExtra(EXTRA_ACCOUNT, ObjectId.canonical(lab)).setIdentifier("orbit:push"))
            it.intent = launch
        }
        await { app().accounts.state.value.team?.name == "Lab" && exists(hasContentDescription("Session actions")) }
        assertTrue("$asked", "GET sessions/$inLab $lab" in asked)
        assertTrue("never asked of the account it was opened from: $asked", asked.none { it.startsWith("GET sessions/$inLab -") })
    }

    /** ㉔: an invitation for another address leads to the sign-in, and is kept for whoever signs in next. */
    @Test fun anInvitationForAnotherAddressLeadsToTheSignIn() {
        NavShell.inAccount = { _, api -> when (api.path.joinToString("/")) {
            "accounts" -> ok("[${own()}]")
            "accounts/invites/view" -> ok("""{"teamName":"Acme","invitedBy":"Mei","role":"MEMBER","email":"o…@acme.test"}""")
            "accounts/invites/accept" -> ApiResponse(409, """{"code":"TEAM_INVITE_OTHER_EMAIL","message":"Refused"}""".encodeToByteArray())
            else -> null
        } }
        signIn()
        compose.runOnIdle { app().accounts.open(TeamLink.Invitation("tok")) }
        await { exists(hasText("Join Acme on Orbit")) }
        compose.onNodeWithTag("team-link-action").performScrollTo().performClick()
        await { exists(hasText("This invitation is for another address")) }
        compose.onNodeWithText("Not now").assertExists()
        compose.onNodeWithText("Use another account").performScrollTo().performClick()
        await { app().session.state.value is AuthState.SignedOut && exists(hasText("Sign in to join")) && !exists(hasTestTag("team-pages")) }
        assertEquals(TeamLink.Invitation("tok"), app().accounts.link)
    }

    /** Before any sign-in an invitation says what it is for, and to which address it was sent. */
    @Test fun anInvitationIsReadBeforeAnySignIn() {
        NavShell.inAccount = { _, api -> if (api.path.joinToString("/") == "accounts/invites/view")
            ok("""{"teamName":"Acme","invitedBy":"Mei","role":"MEMBER","email":"o…@acme.test"}""") else null }
        compose.waitUntil(60_000) { app().session.state.value is AuthState.SignedOut }
        compose.runOnIdle { app().accounts.open(TeamLink.Invitation("tok")) }
        await { exists(hasText("Join Acme on Orbit")) }
        compose.onNodeWithText("Sign in with the address it was sent to: o…@acme.test.").assertExists()
        compose.onNodeWithTag("team-link-action").performScrollTo().performClick()
        await { !exists(hasTestTag("team-pages")) }
        assertEquals(TeamLink.Invitation("tok"), app().accounts.link)
    }

    // The server.

    private fun own() = """{"id":"u1","kind":"PERSONAL","name":"Owner","slug":"owner","role":"OWNER","memberCount":1,"waitingCount":0}"""
    private fun harbor() = """{"id":"34A05cAccountHarbor001","kind":"TEAM","name":"Harbor","slug":"harbor","role":"OWNER","memberCount":1,"waitingCount":0}"""
    private fun ok(body: String) = ApiResponse(200, body.encodeToByteArray())
    private fun standing(id: String) = if (id == hers) ""","visibility":"TEAM","requestedById":"$mei","responsibleId":"$mei","handedOverToOwners":false"""
        else ""","visibility":"${if (id == mine && !shared) "PRIVATE" else "TEAM"}","requestedById":"u1","responsibleId":"u1","handedOverToOwners":false"""

    private fun answer(account: String?, api: ApiRequest): ApiResponse? {
        fun spelled(part: String) = listOf(acme, lab, mei, mine, hers, inLab, myTask, herTask, move).firstOrNull { ObjectId.same(it, part) } ?: part
        val path = api.path.joinToString("/", transform = ::spelled)
        val team = account?.let(::spelled)
        val scope = api.query.firstOrNull { it.first == "scope" }?.let { "?scope=${it.second}" }.orEmpty()
        asked += "${api.method} $path$scope ${team ?: "-"}" + api.body?.let { " " + it.decodeToString() }.orEmpty()
        if (path == "accounts") return ok("""[${own()},{"id":"$acme","kind":"TEAM","name":"Acme","slug":"acme","role":"ADMIN","memberCount":2,"waitingCount":0},
            {"id":"$lab","kind":"TEAM","name":"Lab","slug":"lab","role":"MEMBER","memberCount":2,"waitingCount":3}]""")
        if (team == null) return null
        val view = api.query.firstOrNull { it.first == "view" }?.second
        taskAnswer(path, if (path.startsWith("tasks/$herTask")) standing(hers)
            else ""","visibility":"${if (taskShared) "TEAM" else "PRIVATE"}","requestedById":"u1","responsibleId":"u1","handedOverToOwners":false""")?.let { return it }
        return when {
            path == "account/members" -> ok("""{"members":[{"userId":"u1","role":"${if (team == acme) "ADMIN" else "MEMBER"}","name":"Owner"},
                {"userId":"$mei","role":"MEMBER","name":"Mei"}],"invites":[]}""")
            path == "account/push-as-me" -> ok("""{"answer":"ALLOWED","ask":false}""")
            path == "account/approvals" -> ok("[]")
            path == "account/work/session/$mine/visibility" -> { shared = true; ok("""{"visibility":"TEAM"}""") }
            path == "account/work/task/$myTask/visibility" -> { taskShared = "TEAM" in api.body!!.decodeToString(); ok("{}") }
            path == "account/move-requests" -> ok(if (moves) """[{"id":"$move","kind":"task","requestedById":"$mei","createdAt":"2026-10-09T01:00:00Z","state":"PENDING"}]""" else "[]")
            path == "account/join-requests" -> ok(if (asking && team == acme) """[{"id":"q1","name":"Lee","email":"lee@acme.test"}]""" else "[]")
            path.startsWith("account/join-requests/") -> { asking = false; ok("{}") }
            path.startsWith("account/move-requests/") -> { moves = false; ok("{}") }
            path.startsWith("account/work/") -> ok("{}")
            path == "sessions" && view == "open" -> ok(when {
                team == lab -> "[${NavShell.row(inLab, "Lab keys", fields = standing(inLab))}]"
                scope.isEmpty() -> "[${NavShell.row(mine, "Rotate the keys", pending = 1, fields = standing(mine))}]"
                else -> "[${NavShell.row(hers, "Ship the parser", pending = 1, fields = standing(hers))}]"
            })
            path in listOf(mine, hers, inLab).map { "sessions/$it" } -> ok(NavShell.row(api.path[1].let(::spelled), when (spelled(api.path[1])) {
                mine -> "Rotate the keys"; hers -> "Ship the parser"; else -> "Lab keys" }, pending = if (path.endsWith(inLab)) 0 else 1,
                fields = standing(spelled(api.path[1])) + ""","engine":"claude","tags":[]"""))
            path == "sessions/$hers/approvals" -> ok("""[{"id":"34A05cApprovalMei00001","sessionId":"$hers","toolName":"orbit_task_create","status":"PENDING",
                "input":{"title":"Write the parser tests","description":"Cover the empty file."},"createdAt":"2026-10-09T01:00:00Z",
                "decider":{"userId":"$mei","admins":false,"you":false}}]""")
            path.endsWith("/page") -> ok("""{"events":[],"hasMore":false,"lastSeq":0,"latestSeq":0}""")
            else -> null
        }
    }

    /** Two tasks, each with a run that waits for its person's confirmation. */
    private fun taskAnswer(path: String, standing: String): ApiResponse? {
        val id = listOf(myTask, herTask).firstOrNull { path.startsWith("tasks/$it") } ?: return null
        val run = if (id == myTask) mine else hers
        return when (path.removePrefix("tasks/$id")) {
            "" -> ok("""{"id":"$id","title":"${if (id == myTask) "Rename the job" else "Yearly prices"}","status":"IN_PROGRESS","completionCriterion":"OWNER_CONFIRMED",
                "createdAt":"2026-10-08T08:00:00Z","updatedAt":"2026-10-09T01:00:00Z","dependsOn":[],"dependedOnBy":[],"comments":[],
                "sessions":[{"id":"$run","title":"Run","status":"AWAITING_INPUT","runState":"AWAITING_INPUT","createdAt":"2026-10-09T01:00:00Z"}]$standing}""")
            "/owner-confirmation" -> ok("""{"taskId":"$id","status":"IN_PROGRESS","completionCriterion":"OWNER_CONFIRMED",
                "waiting":{"requestId":"34A05cRequest000000001","sessionId":"$run"}}""")
            else -> null
        }
    }

    // The app.

    private fun exists(matcher: SemanticsMatcher, unmerged: Boolean = false) = compose.onAllNodes(matcher, unmerged).fetchSemanticsNodes().isNotEmpty()
    private fun openDrawer() { compose.onNodeWithContentDescription("Open navigation").performClick(); compose.waitForIdle() }
    private fun app() = compose.activity.application as OrbitApplication
    private fun signIn() {
        compose.waitUntil(60_000) { app().session.state.value is AuthState.SignedOut }
        app().realtime.setNetwork(true, "fixture")
        runBlocking { NavShell.signIn(app().session) }
        compose.awaitSignedIn()
    }
    private fun await(condition: () -> Boolean) = compose.waitUntil(60_000) { compose.waitForIdle(); condition() }
}

package io.orbitd.android.increments

import android.Manifest
import android.app.Activity
import android.app.NotificationManager
import android.os.SystemClock
import androidx.compose.ui.test.*
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import io.orbitd.android.push.PushMessage
import java.time.Instant
import java.util.UUID
import okhttp3.mockwebserver.MockResponse
import org.junit.Test

/**
 * Team accounts on the phone (docs/mocks/team-accounts, boards 3 and 5, and what goes with them), against a fixture shaped like the
 * boards' own rows: Hailong's own account, Acme (six people, an Admin there) and Lab. Each step leaves a screenshot under
 * files/a15c/TeamAccountsDeviceTest/<test>, named for its frame.
 */
class TeamAccountsDeviceTest : IncrementDeviceTest() {
    private val acme = "34A2TeamAccountAcme001"
    private val lab = "34A2TeamAccountLab0001"
    private val harbor = "34A2TeamAccountHarbor1"
    private val mei = "34A2TeamMemberMei00001"
    private val login = "34A2TeamSessionLogin01"
    private val plans = "34A2TeamSessionPlans01"
    private val rotate = "34A2TeamSessionRotate1"
    private val approvalMine = "34A2TeamApprovalMine01"
    private val approvalMei = "34A2TeamApprovalMei001"
    private val web = "34A2TeamWorkspaceWeb01"
    private val project = "34A2TeamProjectPlans01"
    private val schedule = "34A2TeamScheduleSweep1"
    override val ids get() = listOf(acme, lab, harbor, mei, login, plans, rotate, approvalMine, approvalMei, web, project, schedule, loginTask, retryTask, meiTask, move, workspace, runner)

    private val loginTask = "34A2TeamTask0000000002"
    private val retryTask = "34A2TeamTask0000000003"
    private val meiTask = "34A2TeamTask0000000005"
    private val move = "34A2TeamMoveRequest001"
    /** Times that stay as they are from one read to the next: a row that moved would be a new wait. */
    private val began = Instant.now()
    private fun at(minutes: Long) = began.minusSeconds(minutes * 60).toString()

    @Volatile private var created = false
    @Volatile private var joined = false
    @Volatile private var pushAsks = false
    @Volatile private var pushAnswer: String? = null
    @Volatile private var newWork = "PRIVATE"
    @Volatile private var loginShared = false
    @Volatile private var invited = false
    @Volatile private var retryShared = false
    @Volatile private var moves = false
    @Volatile private var asked = false

    override fun userJson() = """{"id":"u1","email":"hailong@acme.test","name":"Hailong"}"""
    override fun workspaceJson() = """{"id":"$workspace","name":"acme-api","runnerId":"$runner","enabled":true,"position":0,
        "provider":"claude","model":"claude-opus-5-5","createdAt":"2026-10-01T01:00:00.000Z"}"""
    private fun workspaces(account: String?) = if (account == null) """[{"id":"$workspace","name":"dotfiles","runnerId":"$runner","enabled":true,"position":0,
        "provider":"claude","createdAt":"2026-10-01T01:00:00.000Z"}]""" else """[${workspaceJson()},{"id":"$web","name":"acme-web","runnerId":"$runner",
        "enabled":true,"position":1,"provider":"claude","createdAt":"2026-10-02T01:00:00.000Z"}]"""

    // The server.

    private fun account(id: String, name: String, role: String, members: Int, waiting: Int, kind: String = "TEAM") =
        """{"id":"$id","kind":"$kind","name":"$name","slug":"${name.lowercase()}","role":"$role","memberCount":$members,"waitingCount":$waiting}"""
    private fun accounts() = listOfNotNull(account("u1", "Hailong", "OWNER", 1, 1, "PERSONAL"), account(acme, "Acme", "ADMIN", 6, 0),
        account(lab, "Lab", "MEMBER", 3, 1).takeIf { joined }, account(harbor, "Harbor", "OWNER", 1, 0).takeIf { created }).joinToString(",", "[", "]")
    private fun members(account: String?): String {
        fun member(id: String, role: String, name: String) = """{"userId":"$id","role":"$role","name":"$name","email":"${name.lowercase()}@acme.test"}"""
        val people = if (account == harbor) listOf(member("u1", "OWNER", "Hailong")) else if (account == lab) listOf(member("u9", "OWNER", "Ines"),
            member("u1", "MEMBER", "Hailong"), member(mei, "MEMBER", "Mei")) else listOf(member("u2", "OWNER", "Ada"), member("u1", "ADMIN", "Hailong"),
            member(mei, "MEMBER", "Mei"), member("u3", "MEMBER", "Jonas"), member("u4", "MEMBER", "Priya"), member("u5", "VIEWER", "Sam"))
        val invites = if (invited) """{"id":"i1","email":"lee@acme.test","role":"MEMBER","expiresAt":"${at(-60 * 24 * 7)}"}""" else ""
        return """{"members":${people.joinToString(",", "[", "]")},"invites":[$invites]}"""
    }

    private fun standing(shared: Boolean, asked: String = "u1", inCharge: String = "u1") =
        ""","visibility":"${if (shared) "TEAM" else "PRIVATE"}","requestedById":"$asked","responsibleId":"$inCharge","handedOverToOwners":false"""
    private fun session(id: String, title: String, standing: String, status: String = "AWAITING_INPUT", pending: Int = 0, at: Long = 4, more: String = "") =
        """{"id":"$id","title":"$title","status":"$status","runState":"$status","lifecycleState":"OPEN","provider":"claude","engine":"claude",
        "model":"claude-opus-5-5","assignedRunnerId":"$runner","agentId":"$workspace","agent":{"id":"$workspace","name":"acme-api"},"createdAt":"${at(90)}",
        "lastTurnAt":"${at(at)}","listedAt":"${at(at)}","pendingApprovals":$pending,"capabilities":{"canSend":true,"canComplete":true},"tags":[]$standing$more}"""
    private fun loginRow() = session(login, "Fix login redirect", standing(loginShared), pending = 1, more = ""","taskId":"$loginTask","taskTitle":"Fix login redirect after Google sign-in","lastAssistantText":"Recorded. Shall I start it?"""")
    private fun plansRow() = session(plans, "Annual plans", standing(true, mei, mei), pending = 1, at = 12, more = ""","lastAssistantText":"The pricing table needs a decision."""")
    private fun rotateRow() = session(rotate, "Rotate the staging certificates", standing(true, "u9", "u1"), pending = 1, at = 1)
    private fun teamSessions(everyone: Boolean) = listOfNotNull(loginRow(), session("34A2TeamSessionRetry01", "Try the new retry policy", standing(false), at = 40,
        more = ""","lastAssistantText":"The backoff now caps at 30 seconds."""").takeUnless { everyone }, session("34A2TeamSessionPg00001", "Upgrade Postgres to 17", standing(true),
        "RUNNING", at = 1, more = ""","lastToolUse":"Bash: npm run migrate""""), plansRow().takeIf { everyone }, session("34A2TeamSessionDocs001", "Write the billing guide",
        standing(true, "u3", "u3"), at = 55, more = ""","lastAssistantText":"The first draft is in docs/billing.md."""").takeIf { everyone })
        .filter { !everyone || loginShared || "\"id\":\"$login\"" !in it }.joinToString(",", "[", "]")

    private fun approval(id: String, session: String, title: String, decider: String) = """[{"id":"$id","sessionId":"$session","toolName":"orbit_task_create",
        "status":"PENDING","createdAt":"${at(2)}","input":{"title":"$title","assigneeId":"$workspace","startNow":true},"decider":$decider}]"""
    private fun transcript(id: String) = page(if (id == plans) listOf(
        event(1, "user", """{"text":"Add yearly prices to the billing page."}""", at(14), "t1"),
        event(2, "assistant", """{"text":"The yearly prices are on a branch. Showing them needs a task of its own, which waits for an answer."}""", at(13), "t1"))
        else listOf(event(1, "user", """{"text":"File a task for the login redirect bug and start it."}""", at(5), "t1"),
        event(2, "assistant", """{"text":"The redirect drops the return address after Google sign-in. I can file it and start it on acme-api."}""", at(4), "t1")))

    private fun task(id: String, title: String, standing: String, more: String = "") = """{"id":"34A2TeamTask00000000$id","title":"$title","status":"OPEN","priority":0,
        "createdAt":"${at(200)}","updatedAt":"${at(6)}","creatorType":"USER","sessions":[],"dependsOn":[],"dependedOnBy":[]$standing$more}"""
    private fun tasks(everyone: Boolean) = listOfNotNull(
        task("01", "Rotate the staging certificates", standing(true, mei), ""","awaitingOwnerConfirmation":true"""),
        task("02", "Fix login redirect after Google sign-in", standing(false), ""","running":true,"runningSince":"${at(9)}"""").takeUnless { everyone },
        task("03", "Try the new retry policy", standing(retryShared)).takeUnless { everyone },
        task("04", "Upgrade Postgres to 17", standing(true), ""","running":true,"runningSince":"${at(31)}""""),
        task("05", "Annual plans on the billing page", standing(true, mei, mei), ""","awaitingOwnerConfirmation":true""").takeIf { everyone },
        task("06", "Write the billing guide", standing(true, "u3", "u3")).takeIf { everyone },
        task("07", "Move the nightly backups", standing(true, "u2", "u4"), ""","running":true,"runningSince":"${at(3)}"""").takeIf { everyone })
    /** A task's page: each has a run that waits for the confirmation of the person in charge. */
    private fun taskPage(id: String, title: String, standing: String, run: String) = """{"id":"$id","title":"$title","status":"IN_PROGRESS","priority":0,
        "completionCriterion":"OWNER_CONFIRMED","acceptanceCriteria":"The page shows it, and the tests pass.","description":"See the billing notes.",
        "createdAt":"${at(200)}","updatedAt":"${at(6)}","creatorType":"USER","assignee":{"id":"$workspace","name":"acme-api"},"dependsOn":[],"dependedOnBy":[],"comments":[],
        "sessions":[{"id":"$run","title":"Run","status":"AWAITING_INPUT","runState":"AWAITING_INPUT","createdAt":"${at(30)}","model":"claude-opus-5-5",
        "agent":{"name":"acme-api"}}]$standing}"""
    private fun confirmation(id: String, run: String) = """{"taskId":"$id","status":"IN_PROGRESS","completionCriterion":"OWNER_CONFIRMED",
        "waiting":{"requestId":"34A2TeamRequest0000001","sessionId":"$run"}}"""
    private fun projects(everyone: Boolean) = listOfNotNull(
        """{"id":"34A2TeamProjectLogin01","title":"One sign-in for every app","status":"OPEN","goal":"","lastActivityAt":"${at(9)}",
            "buckets":{"running":2,"ready":1,"blocked":0,"awaitingVerification":0,"done":4,"cancelled":0}${standing(false)}}""".takeUnless { everyone },
        """{"id":"$project","title":"Annual plans","status":"OPEN","goal":"","lastActivityAt":"${at(12)}",
            "buckets":{"running":1,"ready":3,"blocked":0,"awaitingVerification":0,"done":2,"cancelled":0}${standing(true, mei, mei)}}""".takeIf { everyone },
        """{"id":"34A2TeamProjectPg00001","title":"Postgres 17","status":"OPEN","goal":"","lastActivityAt":"${at(31)}",
            "buckets":{"running":1,"ready":0,"blocked":1,"awaitingVerification":0,"done":6,"cancelled":0}${standing(true)}}""").joinToString(",", "[", "]")
    private fun schedules(everyone: Boolean) = (listOf(Triple(schedule, "Nightly spec sweep", standing(true))) +
        if (everyone) listOf(Triple("34A2TeamScheduleCost01", "Weekly cost report", standing(true, mei, mei))) else listOf(Triple("34A2TeamScheduleNotes1", "Release notes draft", standing(false))))
        .joinToString(",", """{"schedules":[""", """],"runs":[],"waitingTasks":[]}""") { (id, title, standing) ->
            """{"id":"$id","title":"$title","rule":{"kind":"DAILY","time":"09:00"},"timezone":"UTC","workspaceId":"$workspace","workspaceName":"acme-api",
            "state":"ACTIVE","nextDueAt":"${at(-600)}"$standing}""" }

    override fun answer(req: Req): MockResponse? {
        val everyone = req.q("scope") == "team"
        // About the person: every account answers alike.
        when ("${req.method} ${req.path}") {
            "GET accounts" -> return json(accounts())
            "POST accounts" -> { created = true; return json(account(harbor, "Harbor", "OWNER", 1, 0)) }
            "POST accounts/invites/view" -> return json("""{"teamName":"Lab","invitedBy":"Ines","role":"MEMBER","email":"h…@acme.test"}""")
            "POST accounts/join/view" -> return json("""{"teamName":"Lab","invitedBy":"Ines"}""")
            "POST accounts/join/mine" -> return json("""{"account":null,"request":${if (asked) """{"id":"q1","state":"PENDING","teamName":"Lab"}""" else "null"}}""")
            "POST accounts/join" -> { asked = true; return json("""{"account":null,"request":{"id":"q1","state":"PENDING","teamName":"Lab"}}""") }
            "POST accounts/invites/accept" -> { joined = true; return json(account(lab, "Lab", "MEMBER", 3, 0)) }
        }
        if (req.path == "workspaces") return json(workspaces(req.account))
        if (req.account == null) return null
        return when (req.path) {
            "account/members" -> json(members(req.account))
            "account/invites" -> { invited = true; json("""{"email":"lee@acme.test","emailQueued":true,"link":"https://orbit.example/team-invite#demo"}""") }
            "account/join-link" -> json("""{"link":"https://orbit.example/join#3f9c2b7e51d84a06"}""")
            "account/join-requests" -> json(if (req.account == acme) """[{"id":"q2","name":"Lee","email":"lee@acme.test"}]""" else "[]")
            "account/push-as-me" -> {
                if (req.method == "PUT") { pushAnswer = if ("ALLOWED" in req.body) "ALLOWED" else "REFUSED"; pushAsks = false }
                json("""{"answer":${pushAnswer?.let { "\"$it\"" } ?: "null"},"answeredAt":null,"ask":$pushAsks}""")
            }
            "account/visibility-default" -> json("""{"visibility":"$newWork"}""")
            "account/members/u1/visibility-default" -> { newWork = if ("TEAM" in req.body) "TEAM" else "PRIVATE"; json("""{"visibility":"$newWork"}""") }
            "account/approvals" -> json("[]")
            "account/move-requests" -> json(if (moves) """[{"id":"$move","kind":"task","requestedById":"$mei","createdAt":"${at(7)}","state":"PENDING"}]""" else "[]")
            "account/move-requests/$move/approve", "account/move-requests/$move/decline" -> { moves = false; json("{}") }
            "account/work/task/$retryTask/visibility" -> { retryShared = "TEAM" in req.body; json("{}") }
            "tasks/$retryTask" -> json(taskPage(retryTask, "Try the new retry policy", standing(retryShared), login))
            "tasks/$retryTask/owner-confirmation" -> json(confirmation(retryTask, login))
            "tasks/$meiTask" -> json(taskPage(meiTask, "Annual plans on the billing page", standing(true, mei, mei), plans))
            "tasks/$meiTask/owner-confirmation" -> json(confirmation(meiTask, plans))
            "account/work/task/$loginTask/visibility" -> { loginShared = "TEAM" in req.body; json("""{"visibility":"TEAM"}""") }
            "sessions" -> if (req.method != "GET") null else json(when {
                req.q("view") != "open" && req.q("view") != null -> "[]"
                req.account == lab -> "[${rotateRow()}]"
                req.account == harbor -> "[]"
                else -> teamSessions(everyone)
            })
            "sessions/$login" -> json(loginRow())
            "sessions/$plans" -> json(plansRow())
            "sessions/$rotate" -> json(rotateRow())
            "sessions/$login/approvals" -> json(approval(approvalMine, login, "Fix login redirect after Google sign-in", """{"userId":"u1","admins":false,"you":true}"""))
            "sessions/$plans/approvals" -> json(approval(approvalMei, plans, "Show yearly prices", """{"userId":"$mei","admins":false,"you":false}"""))
            "sessions/$rotate/approvals" -> json(approval("34A2TeamApprovalLab001", rotate, "Rotate the staging certificates", """{"userId":"u1","admins":false,"you":true}"""))
            "sessions/$login/events/page", "sessions/$plans/events/page", "sessions/$rotate/events/page" -> json(transcript(req.parts[1]))
            "tasks/page" -> tasks(everyone).let { rows -> json("""{"items":[${rows.joinToString(",")}],"nextCursor":null,"total":${rows.size}}""") }
            "tasks/counts" -> json("""{"total":${tasks(false).size},"byStatus":{"OPEN":4}}""")
            "tasks/active" -> json("""{"items":[],"total":0}""")
            "projects" -> json(projects(everyone))
            "schedules" -> json(schedules(everyone))
            "schedules/drafts" -> json("""{"drafts":[]}""")
            else -> null
        }
    }

    // The app.

    private fun drawer() { compose.onNodeWithContentDescription("Open navigation").performClick(); awaitTag("account-row") }
    private fun switcher() { drawer(); compose.onNodeWithTag("account-row").performClick(); awaitTag("account-switcher") }
    private fun enterAcme() {
        await("the accounts") { app.accounts.state.value.all.size > 1 }
        compose.runOnIdle { app.accounts.switchTo(app.accounts.state.value.all.first { it.isTeam }) }
        await("Acme's own list") { app.accounts.state.value.reader?.members != null && exists(hasTestTag("work-scope")) && exists(hasText("Fix login redirect"), unmerged = true) }
        compose.mainClock.advanceTimeBy(8_000) // The toast of the change of account leaves.
        settle()
    }
    private fun drawerPage(name: String) { drawer(); compose.onNode(hasText(name) and hasClickAction()).performClick(); settle() }

    /** Board 3 ⑪ ⑫: the account beside the drawer's title and the sheet of the others. */
    @Test fun theDrawerAndTheSwitchSheet() = journey {
        joined = true
        signIn()
        await("the accounts") { app.accounts.state.value.all.size == 3 }
        drawer()
        capture("11a-drawer-personal")
        back()
        enterAcme()
        drawer()
        capture("11-drawer-team")
        compose.onNodeWithTag("account-row").performClick()
        awaitTag("account-acme")
        verify("what waits in the others is counted", exists(hasContentDescription("1 waiting on you"), unmerged = true))
        capture("12-switch-sheet")
        compose.onNodeWithTag("account-lab").performClick()
        await("Lab, with the drawer closed") { app.accounts.state.value.team?.name == "Lab" && exists(hasText("Rotate the staging certificates"), unmerged = true) }
        compose.mainClock.advanceTimeBy(1_000)
        capture("12b-switched")
        compose.onNodeWithTag("work-scope:TEAM").performClick()
        await("a tap on the page") { app.accounts.state.value.sessionScope.name == "TEAM" }
    }

    /** Board 3 ⑬: the account on the page, on a card and in the composer; another account's notification opens that account. */
    @Test fun aSessionAndANotificationOfAnotherAccount() = journey {
        joined = true
        instrumentation.uiAutomation.grantRuntimePermission(app.packageName, Manifest.permission.POST_NOTIFICATIONS)
        signIn()
        enterAcme()
        compose.onNodeWithText("Fix login redirect").performClick()
        awaitTag("card-where")
        awaitText("Only you see it · answers to you", substring = true)
        awaitText("Ask an agent in Acme…")
        capture("13a-session")
        val payload = """{"title":"Task needs your confirmation · Lab","body":"Rotate the staging certificates","kind":"decision-card","sessionID":"$rotate",
            "accountID":"$lab","accountName":"Lab"}"""
        val data = mapOf("version" to "1", "type" to "alert", "registrationKey" to UUID.randomUUID().toString(), "eventId" to UUID.randomUUID().toString(),
            "notificationKey" to "decision-$rotate", "sentAt" to at(0), "payload" to payload)
        verify("the alert of Lab is shown", app.push.notifications.show(PushMessage.parse(data)!!, data))
        SystemClock.sleep(1_200)
        capture("13-session-notification")
        val screen = compose.activity
        val launch = screen.intent
        app.getSystemService(NotificationManager::class.java).activeNotifications.single { it.tag?.startsWith("orbit:") == true }.notification.contentIntent.send()
        await("Lab, on the session it is about") {
            app.accounts.state.value.team?.name == "Lab" && exists(hasText("Rotate the staging certificates", substring = true), unmerged = true) && exists(hasTestTag("card-where"), unmerged = true)
        }
        verify("read in Lab and in no other account", calls.any { it.startsWith("GET sessions/$rotate") })
        capture("13b-after-the-tap")
        var resumed = emptyList<Activity>()
        instrumentation.runOnMainSync {
            resumed = ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED).toList()
            screen.intent = launch // The rule knows the Activity by the intent it launched it with.
        }
        verify("the tap came to the screen already open", resumed.singleOrNull() === screen)
    }

    /** Board 5 ⑲, on every list a team has. */
    @Test fun everyListOpensOnMine() = journey {
        signIn()
        enterAcme()
        verify("Sessions opens on Mine", exists(hasTestTag("work-scope:MINE") and isSelected()))
        capture("19a-sessions-mine")
        compose.onNodeWithTag("work-scope:TEAM").performClick()
        await("what the team shares") { exists(hasText("Waiting on Mei"), unmerged = true) }
        capture("19b-sessions-team")
        drawerPage("Tasks")
        await("the reader's own tasks") { exists(hasText("Mine 4"), unmerged = true) && exists(hasText("Team 5"), unmerged = true) }
        awaitText("Only you · Running", substring = true)
        verify("Tasks opens on Mine", exists(hasTestTag("work-scope:MINE") and isSelected()))
        capture("19-tasks-mine")
        compose.onNodeWithTag("work-scope:TEAM").performClick()
        await("the team's tasks") { exists(hasText("Move the nightly backups"), unmerged = true) }
        capture("19c-tasks-team")
        drawerPage("Projects")
        // The Brief, which opens first, counts projects and names none: the list is All projects.
        awaitTag("projects-tab-all")
        verify("Projects opens on Mine", exists(hasTestTag("work-scope:MINE") and isSelected()))
        compose.onNodeWithTag("projects-tab-all").performClick()
        await("the reader's own projects") { exists(hasTestTag("work-scope:MINE") and isSelected()) && exists(hasText("One sign-in for every app"), unmerged = true) }
        verify("and not a colleague's", !exists(hasText("Annual plans"), unmerged = true))
        capture("19d-projects-mine")
        compose.onNodeWithTag("work-scope:TEAM").performClick()
        await("the team's projects") { exists(hasText("Annual plans"), unmerged = true) }
        capture("19e-projects-team")
        drawerPage("Scheduled")
        await("the schedules") { exists(hasText("Release notes draft"), unmerged = true) }
        verify("Scheduled opens on Mine", exists(hasTestTag("work-scope:MINE") and isSelected()))
        capture("19f-scheduled-mine")
        compose.onNodeWithTag("work-scope:TEAM").performClick()
        await("the team's schedules") { exists(hasText("Weekly cost report"), unmerged = true) }
        verify("nothing of the reader's own is offered on the team's list", !exists(hasTestTag("schedule-quick-add"), unmerged = true))
        capture("19g-scheduled-team")
    }

    /** Board 5 ⑳: the title says who sees the session, and shares it. */
    @Test fun aSessionsTitleOpensWhoCanSeeIt() = journey {
        signIn()
        enterAcme()
        compose.onNodeWithText("Fix login redirect").performClick()
        awaitTag("session-audience")
        compose.onNodeWithTag("session-audience").performClick()
        awaitTag("session-audience-change")
        awaitText("Share with Acme")
        awaitText("Sharing includes its task", substring = true)
        capture("20-who-can-see")
        compose.onNodeWithTag("session-audience-change").performClick()
        await("the title without its lock") { exists(hasContentDescription("Fix login redirect, shared with the team")) }
        capture("20b-shared")
    }

    /** The task page has the session's control: its person shares it and makes it private again; a colleague's says whom it waits on. */
    @Test fun aTasksTitleOpensWhoCanSeeIt() = journey {
        signIn()
        enterAcme()
        drawerPage("Tasks")
        awaitText("Try the new retry policy")
        compose.onNodeWithText("Try the new retry policy").performClick()
        await("the private task") { exists(hasContentDescription("Try the new retry policy, only you see it")) && exists(hasContentDescription("Account: Acme"), unmerged = true) }
        awaitText("Waiting for your confirmation")
        awaitText("Judged by · the person in charge", substring = true)
        capture("23a-task-private")
        compose.onNodeWithTag("session-audience").performClick()
        awaitTag("session-audience-change")
        awaitText("Who can see this task")
        awaitText("Share with Acme")
        capture("23b-share-a-task")
        compose.onNodeWithTag("session-audience-change").performClick()
        await("the task without its lock") { exists(hasContentDescription("Try the new retry policy, shared with the team")) && !exists(hasTestTag("session-audience-sheet")) }
        settle()
        capture("23c-task-shared")
        compose.onNodeWithTag("session-audience").performClick()
        awaitText("Make private")
        capture("23d-make-private")
        compose.onNodeWithTag("session-audience-change").performClick()
        await("the lock again") { exists(hasContentDescription("Try the new retry policy, only you see it")) && !retryShared }
        back()
        awaitTag("work-scope")
        compose.onNodeWithTag("work-scope:TEAM").performClick()
        awaitText("Annual plans on the billing page")
        compose.onNodeWithText("Annual plans on the billing page").performClick()
        awaitText("Waiting on Mei")
        verify("it asks nothing of the reader", !exists(hasText("Waiting for your confirmation"), unmerged = true))
        capture("23e-a-colleagues-task")
        compose.onNodeWithTag("session-audience").performClick()
        awaitText("Only the person in charge can change who sees it.")
        verify("nothing to change it with", !exists(hasTestTag("session-audience-change")))
        capture("23f-a-colleagues-task-who-can-see")
    }

    /** An Admin's Waiting on you: a member asks to take a task out of the team. */
    @Test fun anAdminAnswersARequestToTakeATaskOut() = journey {
        moves = true
        signIn()
        enterAcme()
        switcher()
        compose.onNodeWithText("Waiting on you").performClick()
        awaitTag("move-request:$move")
        awaitText("Mei asks to move a task out of Acme")
        capture("35-take-out-request")
        compose.onNodeWithText("Approve").performClick()
        await("the request answered") { !moves && !exists(hasTestTag("move-request:$move")) }
        verify("approved, once", calls.count { it == "POST account/move-requests/$move/approve" } == 1)
        capture("35b-answered")
    }

    /** Board 5 ㉑: another member's card, and an Admin's way to put somebody else in charge. */
    @Test fun aCardOnSomebodyElsesWork() = journey {
        signIn()
        enterAcme()
        compose.onNodeWithTag("work-scope:TEAM").performClick()
        awaitText("Annual plans")
        compose.onNodeWithText("Annual plans").performClick()
        awaitText("Answers to Mei. Only the person in charge decides.")
        awaitText("Put someone else in charge…")
        capture("21-answers-to-mei")
        compose.onNodeWithTag("card-hand-over", useUnmergedTree = true).performClick()
        awaitTag("hand-over:u1")
        compose.onNodeWithTag("hand-over:u1").performClick()
        capture("21b-put-in-charge")
    }

    /** Board 5 ㉒, with the rest of the team's part of Settings. */
    @Test fun theTeamsPartOfSettings() = journey {
        pushAnswer = "ALLOWED"
        signIn()
        enterAcme()
        for ((page, name) in listOf("team-visibility" to "22-visibility", "team-members" to "22b-members", "team-pushing" to "22c-pushing")) {
            compose.runOnIdle { app.accounts.switchTo(app.accounts.state.value.current!!,
                route = io.orbitd.android.navigation.OrbitRoute(io.orbitd.android.navigation.Destination.SETTINGS, page)) }
            awaitTag(page)
            settle()
            capture(name)
            if (page == "team-visibility") {
                compose.onNodeWithTag("visibility:team").performClick()
                await("the choice sent") { newWork == "TEAM" }
            }
        }
        compose.runOnIdle { app.accounts.switchTo(app.accounts.state.value.current!!,
            route = io.orbitd.android.navigation.OrbitRoute(io.orbitd.android.navigation.Destination.SETTINGS)) }
        awaitText("Pushing to GitHub")
        compose.onNodeWithText("Visibility").performScrollTo()
        capture("22d-settings-home")
    }

    /** A team's own link (docs/mocks/team-create, board 4 ⑥), and an Admin's people with somebody asking to join. */
    @Test fun askingToJoin() = journey {
        signIn()
        await("the accounts") { app.accounts.state.value.all.size == 2 }
        open(server.url("/join").toString() + "#demo-token")
        awaitText("Ask to join Lab")
        capture("36-ask-to-join")
        compose.onNodeWithTag("team-link-action").performScrollTo().performClick()
        awaitText("You asked to join Lab")
        capture("36b-asked")
        compose.onNodeWithText("Go to Orbit").performClick()
        enterAcme()
        switcher()
        compose.onNodeWithText("Waiting on you").performClick()
        awaitTag("join-request:q2")
        capture("37-asks-to-join")
    }

    /** Create a team, invite somebody by email, accept an invitation from its link, and the question asked once in each team. */
    @Test fun createInviteAcceptAndTheQuestion() = journey {
        signIn()
        await("the accounts") { app.accounts.state.value.all.size == 2 }
        switcher()
        compose.onNodeWithText("Create a team").performClick()
        awaitTag("team-name")
        compose.onNodeWithTag("team-name").performTextInput("Harbor")
        capture("30-create-a-team")
        compose.onNodeWithText("Create team").performClick()
        await("what the new team needs") { app.accounts.state.value.team?.name == "Harbor" && exists(hasText("Get Harbor started")) && app.accounts.state.value.anyShared != null }
        capture("30b-get-started")
        compose.onNodeWithText("Invite by email").performScrollTo().performClick()
        awaitTag("invite-emails")
        compose.onNodeWithTag("invite-emails").performTextInput("lee@acme.test")
        capture("31-invite-people")
        compose.onNodeWithTag("invite-send").performScrollTo().performClick()
        awaitText("1 invitation sent.")
        dropFocus()
        capture("31b-invited-by-email")
        pushAsks = true
        open(server.url("/team-invite").toString() + "#demo-token")
        awaitText("Join Lab on Orbit")
        capture("32-invitation")
        compose.onNodeWithTag("team-link-action").performScrollTo().performClick()
        await("the team joined and shown") { app.accounts.state.value.team?.name == "Lab" && exists(hasText("Welcome to Lab")) && exists(hasText("See all shared work")) }
        capture("33-welcome")
        compose.onNodeWithTag("team-page-close").performClick()
        await("the team under it") { !exists(hasTestTag("team-pages")) }
        switcher()
        compose.onNodeWithText("Waiting on you").performClick()
        awaitTag("push-as-me")
        capture("34-push-as-me")
    }
}

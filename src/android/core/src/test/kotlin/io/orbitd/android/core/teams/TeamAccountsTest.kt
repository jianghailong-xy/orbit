package io.orbitd.android.core.teams

import io.orbitd.android.core.auth.AccountKey
import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.realtime.RealtimeRest
import io.orbitd.android.core.teams.TeamAccounts.RowLine
import java.time.Instant
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

private const val me = "0190a000-0000-7000-8000-000000000001"
private const val mei = "0190a000-0000-7000-8000-000000000002"
private const val team = "0190a000-0000-7000-8000-00000000000a"

/** The same cases as OrbitKit's TeamAccountsTests: one behaviour and one set of words on every client. */
class TeamAccountsTest {
    private val reader = TeamAccounts.Reader(me.uppercase(), "Acme", AccountMembers(listOf(
        AccountMember(me, AccountRole.ADMIN, name = "Hailong"), AccountMember(mei, AccountRole.MEMBER, name = "Mei"),
        AccountMember(team, AccountRole.VIEWER, name = " ", email = "lee@acme.test"))))
    private fun json(text: String): JsonObject = Wire.json.parseToJsonElement(text).jsonObject

    @Test fun anAccountRow() {
        val rows = Wire.decode("""
            [{"id":"$me","kind":"PERSONAL","name":"Hailong","slug":"hailong","role":"OWNER","memberCount":1,"waitingCount":0},
             {"id":"$team","kind":"TEAM","name":"Acme","slug":"acme","role":"ADMIN","memberCount":6,"waitingCount":3}]
            """.encodeToByteArray(), ListSerializer(AccountSummary.serializer()))
        assertEquals(listOf("Personal · only you", "Team · 6 members · Admin"), rows.map(TeamAccounts::sheetSubtitle))
        assertEquals("Acme", TeamAccounts.current(rows, team.uppercase())?.name)
        assertEquals("Hailong", TeamAccounts.current(rows, null)?.name)
        assertEquals("3 waiting in other accounts:", TeamAccounts.waitingElsewhere(rows, rows[0]))
        assertNull(TeamAccounts.waitingElsewhere(rows, rows[1]))
        // A team just created or joined comes without a count.
        val made = Wire.decode("""{"id":"$team","kind":"TEAM","name":"Harbor","slug":"harbor","role":"OWNER","memberCount":1}""".encodeToByteArray(),
            AccountSummary.serializer())
        assertEquals(AccountSummary(team, AccountKind.TEAM, "Harbor", "harbor"), made)
    }

    @Test fun aTeamsColourComesFromItsName() {
        assertEquals(listOf(7, 7, 4, 7, 5, 3, 7, 6),
            listOf("Acme", " acme ", "Lab", "Orbit", "\u56e2\u961f", "Ops", "Design", "Payments").map(TeamAccounts::colorIndex))
        assertEquals(listOf("A", "L", "?", "\u56e2"), listOf("acme", " lab", "", "\u56e2\u961f").map(TeamAccounts::monogram))
    }

    @Test fun aRowsStandingIsReadFromTheRowItself() {
        assertEquals(WorkStanding(WorkVisibility.ONLY_ME, mei, me, false),
            WorkStanding.of(json("""{"id":"s","visibility":"PRIVATE","requestedById":"$mei","responsibleId":"$me","handedOverToOwners":false}""")))
        assertNull("a personal account's row has none", WorkStanding.of(json("""{"id":"s","status":"RUNNING"}""")))
        assertNull(CardDecider.of(json("""{"id":"a"}""")))
        assertEquals(CardDecider(admins = true, you = true), CardDecider.of(json("""{"decider":{"userId":null,"admins":true,"you":true}}""")))
    }

    @Test fun whoMayPauseOrResumeAProject() {
        val meis = WorkStanding(WorkVisibility.TEAM, responsibleId = mei)
        val mine = WorkStanding(WorkVisibility.TEAM, responsibleId = me)
        assertFalse(TeamAccounts.mayDecide(meis, AccountRole.VIEWER, reader))
        assertFalse(TeamAccounts.mayDecide(meis, AccountRole.MEMBER, reader))
        assertTrue(TeamAccounts.mayDecide(mine, AccountRole.MEMBER, reader))
        assertTrue(TeamAccounts.mayDecide(null, AccountRole.MEMBER, reader))
    }

    @Test fun whatAnotherMemberIsAskedIsNotAskedOfTheReader() {
        fun row(person: String, more: String = "") = AccountReader.forReader(
            json("""{"id":"s","pendingApprovals":1,"ownerItems":[{"kind":"MERGE"}],"waitingOn":"PERSON","visibility":"TEAM","responsibleId":"$person"$more}"""), me)
        val mine = row(me)
        assertEquals(JsonPrimitive(1), mine["pendingApprovals"])
        assertNull(mine[AccountReader.WAITS_ON_ANOTHER])
        val meis = row(mei)
        assertEquals(JsonPrimitive(0), meis["pendingApprovals"])
        assertEquals("[]", meis["ownerItems"].toString())
        assertEquals("null", meis["waitingOn"].toString())
        assertEquals(JsonPrimitive(true), meis[AccountReader.WAITS_ON_ANOTHER])
        assertSame("read once is read", meis, AccountReader.forReader(meis, me))
        // What somebody left behind asks the owners, and a personal account's row asks its person.
        assertEquals(JsonPrimitive(1), row(mei, ""","handedOverToOwners":true""")["pendingApprovals"])
        val own = json("""{"id":"s","pendingApprovals":1}""")
        assertSame(own, AccountReader.forReader(own, me))
    }

    @Test fun theOpenListIsReadAsTheReader() = runTest {
        val api = object : OrbitApi {
            override suspend fun request(handle: SessionHandle, request: ApiRequest) = ApiResponse(200,
                """[{"id":"s1","pendingApprovals":2,"visibility":"TEAM","responsibleId":"$mei"},{"id":"s2","pendingApprovals":1,"visibility":"TEAM","responsibleId":"$me"}]""".encodeToByteArray())
        }
        val rest = RealtimeRest(api)
        val handle = SessionHandle(AccountKey("https://orbit.example/", me, team))
        val rows = rest.open(handle, null)
        assertEquals(listOf("0", "1"), rows.map { it["pendingApprovals"].toString() })
        val again = rest.open(handle, rows)
        assertSame("an unchanged row is the one held", rows[0], again[0])
        assertSame(rows[1], again[1])
    }

    @Test fun mineSaysWhoSeesTheRowAndWhoAskedForIt() {
        fun line(visibility: WorkVisibility, asked: String, status: String?, waiting: String?) =
            TeamAccounts.rowLine(WorkStanding(visibility, asked, me), WorkScope.MINE, reader, status, waiting)
        assertEquals(RowLine("Shared with Acme · asked by Mei", waitsOnYou = "Needs your confirmation"),
            line(WorkVisibility.TEAM, mei, null, "Needs your confirmation"))
        assertEquals(RowLine("Only you · Running", locked = true), line(WorkVisibility.ONLY_ME, me, "Running", null))
        assertEquals(RowLine("Shared with Acme · Running"), line(WorkVisibility.TEAM, me, "Running", null))
        assertEquals(RowLine("Only you and Mei", locked = true), line(WorkVisibility.ONLY_ME, mei, null, null))
        val asked = WorkStanding(WorkVisibility.TEAM, me, mei)
        assertEquals("Shared with Acme · in charge: Mei", TeamAccounts.rowLine(asked, WorkScope.MINE, reader, null).text)
        // Until the members are read nobody is called a former one.
        assertEquals("Shared with Acme", TeamAccounts.rowLine(asked, WorkScope.MINE, TeamAccounts.Reader(me, "Acme"), null).text)
    }

    @Test fun teamSaysWhoIsInCharge() {
        fun line(inCharge: String?, asked: String, waiting: String?) =
            TeamAccounts.rowLine(WorkStanding(WorkVisibility.TEAM, asked, inCharge), WorkScope.TEAM, reader, null, waiting)
        assertEquals("In charge: Mei", line(mei, mei, null).text)
        assertEquals(RowLine("Waiting on Mei"), line(mei, mei, "Needs confirmation"))
        assertEquals("In charge: you · asked by Mei", line(me, mei, null).text)
        assertEquals("In charge: a former member · asked by Mei", line("019cd000-0000-7000-8000-0000000000ff", mei, null).text)
        val left = WorkStanding(WorkVisibility.TEAM, mei, handedOverToOwners = true)
        assertEquals("In charge: the owners · asked by Mei", TeamAccounts.rowLine(left, WorkScope.TEAM, reader, null).text)
        assertNull(TeamAccounts.rowPerson(left, reader))
        assertEquals("Needs confirmation", line(me, me, "Needs confirmation").waitsOnYou)
        assertEquals(listOf("Hailong", "Mei", "lee@acme.test"),
            listOf(me, mei, team).map { TeamAccounts.rowPerson(WorkStanding(WorkVisibility.TEAM, mei, it), reader)?.shownName })
    }

    @Test fun whoACardAnswersTo() {
        assertNull(TeamAccounts.answersTo(null, reader))
        assertNull(TeamAccounts.answersTo(CardDecider(me, you = true), reader))
        assertEquals("Answers to Mei. Only the person in charge decides.", TeamAccounts.answersTo(CardDecider(mei, you = false), reader))
        assertEquals("Answers to an admin. This changes what the whole team shares.",
            TeamAccounts.answersTo(CardDecider(admins = true, you = false), reader))
        assertEquals("Answers to Mei, whose turn is running.", TeamAccounts.answersTo(CardDecider(mei, you = false), reader, byTurn = true))
        assertTrue(TeamAccounts.answersByTurn("Bash"))
        assertFalse(TeamAccounts.answersByTurn("orbit_task_create"))
    }

    @Test fun aCardThatNamesNobodyAnswersToWhoeverIsInCharge() {
        assertNull(TeamAccounts.decider(null, AccountRole.OWNER, reader))
        assertNull(TeamAccounts.decider(WorkStanding(WorkVisibility.TEAM, responsibleId = mei), AccountRole.OWNER, null))
        assertEquals(CardDecider(me, you = true), TeamAccounts.decider(WorkStanding(WorkVisibility.TEAM, responsibleId = me), AccountRole.MEMBER, reader))
        val meis = CardDecider(mei, you = false)
        assertEquals(meis, TeamAccounts.decider(WorkStanding(WorkVisibility.TEAM, responsibleId = mei), AccountRole.OWNER, reader))
        assertEquals("Waiting on Mei", TeamAccounts.waitingOn(meis, reader))
        assertEquals("Waiting on an admin", TeamAccounts.waitingOn(CardDecider(admins = true, you = false), reader))
        val left = WorkStanding(WorkVisibility.TEAM, handedOverToOwners = true)
        assertEquals(listOf(true, false), listOf(AccountRole.OWNER, AccountRole.ADMIN).map { TeamAccounts.decider(left, it, reader)?.you })
    }

    @Test fun whoMaySharePutInChargeAndBePutInCharge() {
        val meis = WorkStanding(WorkVisibility.TEAM, responsibleId = mei)
        val own = WorkStanding(WorkVisibility.ONLY_ME, responsibleId = me)
        val left = WorkStanding(WorkVisibility.ONLY_ME, handedOverToOwners = true)
        fun hands(role: AccountRole, work: WorkStanding) = TeamAccounts.handsOver(role, work, reader)
        fun shares(role: AccountRole, work: WorkStanding) = TeamAccounts.shares(role, work, reader)
        assertEquals(listOf(true, false, true, false),
            listOf(hands(AccountRole.ADMIN, meis), hands(AccountRole.MEMBER, meis), hands(AccountRole.MEMBER, own), hands(AccountRole.VIEWER, own)))
        assertEquals(listOf(false, true, false, true),
            listOf(shares(AccountRole.OWNER, meis), shares(AccountRole.MEMBER, own), shares(AccountRole.ADMIN, left), shares(AccountRole.OWNER, left)))
        assertFalse(TeamAccounts.handsOver(AccountRole.OWNER, own, null))
        assertEquals(listOf("Hailong"), TeamAccounts.successors(meis, reader).map { it.shownName })
    }

    @Test fun theWorkASessionGoesBy() {
        fun work(more: String) = WorkRef.of(json("""{"id":"s","title":"S","status":"RUNNING"$more}"""))
        val shared = ""","visibility":"TEAM""""
        assertNull(work(""))
        assertEquals(WorkKind.SESSION, work(shared)?.kind)
        assertEquals(listOf("task", "t", "T"), work("""$shared,"taskId":"t","taskTitle":"T"""")!!.let { listOf(it.kind.wire, it.id, it.title) })
        assertEquals(listOf("project", "p", "P"), work("""$shared,"projectId":"p","projectTitle":"P"""")!!.let { listOf(it.kind.wire, it.id, it.title) })
        assertEquals("Sharing includes its task “T”. You stay in charge, and you can make it private again.",
            TeamAccounts.sharingNote(WorkRef(WorkKind.TASK, "t", "T", WorkStanding(WorkVisibility.ONLY_ME))))
    }

    @Test fun theWorkATaskGoesBy() {
        fun work(more: String) = WorkRef.ofTask(json("""{"id":"t","title":"T","status":"OPEN"$more}"""))
        val shared = ""","visibility":"TEAM""""
        assertNull("a personal account's task has none", work(""))
        val alone = work(shared)!!
        assertEquals(listOf("task", "t", "T"), listOf(alone.kind.wire, alone.id, alone.title))
        val inProject = work("""$shared,"projectId":"p","project":{"id":"p","title":"P"}""")!!
        assertEquals(listOf("project", "p", "P"), listOf(inProject.kind.wire, inProject.id, inProject.title))
        // On the task's own page the task is not something that comes with it.
        assertEquals("You stay in charge, and you can make it private again.", TeamAccounts.sharingNote(alone, WorkKind.TASK))
        assertEquals("Sharing includes its project “P”. You stay in charge, and you can make it private again.", TeamAccounts.sharingNote(inProject, WorkKind.TASK))
        assertEquals("The rest of Acme stops seeing it. What members have already read, they have read.", TeamAccounts.privateNote(alone, "Acme", WorkKind.TASK))
        assertEquals("6 members will see its sessions and comments", TeamAccounts.teamSeesTask(6))
    }

    @Test fun aTaskSaysWhomItWaitsOn() {
        fun waits(standing: WorkStanding?, role: AccountRole = AccountRole.ADMIN, by: TeamAccounts.Reader? = reader) = TeamAccounts.waitingOnAnother(standing, role, by)
        assertNull(waits(null))
        assertNull(waits(WorkStanding(WorkVisibility.TEAM, responsibleId = me)))
        assertEquals("Waiting on Mei", waits(WorkStanding(WorkVisibility.TEAM, responsibleId = mei)))
        assertEquals("Waiting on another member", waits(WorkStanding(WorkVisibility.TEAM, responsibleId = mei), by = TeamAccounts.Reader(me, "Acme")))
        assertEquals("Waiting on nobody yet", waits(WorkStanding(WorkVisibility.TEAM)))
        // What somebody left behind waits on the owners, and is asked of nobody else.
        val left = WorkStanding(WorkVisibility.TEAM, mei, handedOverToOwners = true)
        assertEquals("Waiting on the owners", waits(left))
        assertNull(waits(left, AccountRole.OWNER))
        assertEquals(RowLine("Waiting on the owners"), TeamAccounts.rowLine(left, WorkScope.TEAM, reader, null, TeamAccounts.NEEDS_YOUR_CONFIRMATION))
        val owner = TeamAccounts.Reader(me, "Acme", AccountMembers(listOf(AccountMember(me, AccountRole.OWNER))))
        assertEquals(TeamAccounts.NEEDS_YOUR_CONFIRMATION, TeamAccounts.rowLine(left, WorkScope.TEAM, owner, null, TeamAccounts.NEEDS_YOUR_CONFIRMATION).waitsOnYou)
    }

    @Test fun aColleaguesTasksRunsAskTheReaderNothing() {
        fun task(person: String) = json("""{"id":"t","visibility":"TEAM","responsibleId":"$person","sessions":[{"id":"s","pendingApprovals":1,"waitingOn":"PERSON"}]}""")
        val own = task(me)
        assertSame(own, AccountReader.taskForReader(own, me))
        val run = (AccountReader.taskForReader(task(mei), me)["sessions"] as kotlinx.serialization.json.JsonArray).single().jsonObject
        assertEquals(JsonPrimitive(0), run["pendingApprovals"])
        assertEquals(kotlinx.serialization.json.JsonNull, run["waitingOn"])
        val personal = json("""{"id":"t","sessions":[{"id":"s","pendingApprovals":1}]}""")
        assertSame(personal, AccountReader.taskForReader(personal, me))
    }

    @Test fun aRequestToTakeATaskOutNamesWhoAsks() {
        assertEquals("Mei asks to move a task out of Acme", TeamAccounts.moveRequestTitle(MoveRequest("r", "task", mei), reader, "Acme"))
        assertEquals("A former member asks to move a task out of Acme", TeamAccounts.moveRequestTitle(MoveRequest("r", "task", "gone"), reader, "Acme"))
    }

    @Test fun whereWhatACardCreatesGoes() {
        val acme = AccountSummary(team, AccountKind.TEAM, "Acme")
        val own = AccountSummary(me, AccountKind.PERSONAL, "Hailong")
        fun line(account: AccountSummary, visibility: WorkVisibility?, project: Boolean, decider: CardDecider?) =
            TeamAccounts.whereLine(account, visibility, project, decider, reader)
        assertEquals(RowLine("Only you see it · answers to you · runs on Acme’s runner", locked = true),
            line(acme, WorkVisibility.ONLY_ME, false, CardDecider(me, you = true)))
        assertEquals(RowLine("Everyone in Acme sees it · answers to Mei · runs on Acme’s runner"),
            line(acme, WorkVisibility.TEAM, false, CardDecider(mei, you = false)))
        assertEquals("Seen by whoever sees the project · answers to you · runs on Acme’s runner", line(acme, WorkVisibility.TEAM, true, null).text)
        assertEquals(RowLine("Only you see it · answers to you · runs on your runner", locked = true), line(own, null, false, null))
        assertEquals(RowLine("answers to you · runs on Acme’s runner"), line(acme, null, false, null))
    }

    @Test fun roles() {
        assertEquals(listOf("Owner", "Admin", "Member", "Viewer"), TeamAccounts.grantable(AccountRole.OWNER).map { it.label })
        assertEquals(listOf("Admin", "Member", "Viewer"), TeamAccounts.grantable(AccountRole.ADMIN).map { it.label })
        assertEquals(emptyList<AccountRole>(), TeamAccounts.grantable(AccountRole.MEMBER))
        assertFalse(TeamAccounts.manages(AccountRole.ADMIN, AccountRole.OWNER))
        assertTrue(TeamAccounts.manages(AccountRole.ADMIN, AccountRole.ADMIN))
    }

    @Test fun links() {
        assertEquals(TeamLink.Invitation("abc-1"), TeamAccounts.link("https://orbit.example/team-invite#abc-1"))
        assertEquals(TeamLink.Join("abc-1"), TeamAccounts.link("https://orbit.example/join#abc-1"))
        listOf("https://orbit.example/team-invite", "https://orbit.example/join#", "https://orbit.example/sessions#abc", "https://orbit.example/drive/join#abc",
            "orbit://team-invite#abc", "not a url").forEach { assertNull(it, TeamAccounts.link(it)) }
        assertEquals("acme" to "https://orbit.example/tasks/x?tab=1#r", TeamAccounts.page("https://orbit.example/a/acme/tasks/x?tab=1#r"))
        assertEquals("acme" to "https://orbit.example/", TeamAccounts.page("https://orbit.example/a/acme"))
        assertNull(TeamAccounts.page("https://orbit.example/tasks/x"))
        assertNull(TeamAccounts.page("orbit://session/x"))
    }

    @Test fun whenAnInvitationExpires() {
        val now = Instant.parse("2026-12-23T00:00:00Z")
        assertEquals(listOf("expires in 6 days", "expires within a day", "expired today", "expired yesterday", "expired 3 days ago", "invited"),
            listOf("2026-12-28T12:00:00.000Z", "2026-12-23T01:00:00Z", "2026-12-22T23:00:00Z", "2026-12-22T00:00:00Z", "2026-12-20T00:00:00Z", null)
                .map { TeamAccounts.expiry(it, now, OrbitL10n(UiLanguage.EN)) })
        assertTrue(TeamAccounts.expired(AccountInvite("i", "a@b.c", AccountRole.MEMBER, "2026-12-22T23:00:00Z"), now))
        assertFalse(TeamAccounts.expired(AccountInvite("i", "a@b.c", AccountRole.MEMBER), now))
    }

    @Test fun refusalsATeamSaysBetter() {
        fun refused(code: String) = ApiError.parse(409, """{"code":"$code","message":"m"}""".encodeToByteArray())
        assertEquals("A team needs an owner. Make somebody else an owner first.", TeamAccounts.refusal(refused("TEAM_LAST_OWNER")))
        assertNull(TeamAccounts.refusal(refused("SOMETHING_ELSE")))
        val en = OrbitL10n(UiLanguage.EN)
        assertEquals("This invitation has expired", TeamAccounts.InviteCopy.refusal(refused("TEAM_INVITE_EXPIRED"), en)?.first)
        assertNull(TeamAccounts.InviteCopy.refusal(IllegalStateException(), en))
    }

    @Test fun theTeamRoutes() = runTest {
        val asked = mutableListOf<String>()
        val api = AccountsApi(object : OrbitApi {
            override suspend fun request(handle: SessionHandle, request: ApiRequest): ApiResponse {
                asked += "${request.method} ${request.path.joinToString("/")} ${request.account.of(handle.account.accountId) ?: "-"} ${request.body?.decodeToString().orEmpty()}".trim()
                return ApiResponse(200, when (request.path.last()) {
                    "accounts" -> if (request.body == null) "[]" else """{"id":"$team","kind":"TEAM","name":"Lab"}"""
                    "accept" -> """{"id":"$team","kind":"TEAM","name":"Lab"}"""
                    else -> """{"visibility":"TEAM","answer":"ALLOWED","ask":false,"email":"a@b.c","emailQueued":false,"link":"l"}"""
                }.encodeToByteArray())
            }
        }, SessionHandle(AccountKey("https://orbit.example/", me, "acme")))
        api.accounts(); api.create("Lab", "k1"); api.acceptInvite("tok")
        assertEquals(WorkVisibility.TEAM, api.visibilityDefault())
        api.setVisibilityDefault(WorkVisibility.ONLY_ME, me)
        val work = WorkRef(WorkKind.SESSION, "s", "S", WorkStanding(WorkVisibility.ONLY_ME))
        api.setVisibility(work, WorkVisibility.TEAM)
        api.putInCharge(work.copy(kind = WorkKind.TASK, id = "t"), mei)
        assertFalse(api.invite("a@b.c", AccountRole.VIEWER).emailQueued)
        assertEquals(PushAsMe(PushAsMeAnswer.ALLOWED, false), api.answerPushAsMe(PushAsMeAnswer.ALLOWED))
        api.leave()
        assertEquals(listOf("GET accounts -", """POST accounts - {"name":"Lab","key":"k1"}""", """POST accounts/invites/accept - {"token":"tok"}""",
            "GET account/visibility-default acme", """PATCH account/members/$me/visibility-default acme {"visibility":"PRIVATE"}""",
            """PATCH account/work/session/s/visibility acme {"visibility":"TEAM"}""", """PATCH account/work/task/t/responsible acme {"userId":"$mei"}""",
            """POST account/invites acme {"email":"a@b.c","role":"VIEWER"}""", """PUT account/push-as-me acme {"answer":"ALLOWED"}""", "POST account/leave acme"), asked)
    }
}

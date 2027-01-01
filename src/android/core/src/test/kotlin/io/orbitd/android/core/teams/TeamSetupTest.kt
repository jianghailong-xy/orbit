package io.orbitd.android.core.teams

import io.orbitd.android.core.auth.AccountKey
import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.core.net.NetworkException
import io.orbitd.android.core.protocol.SignInMethods
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** What the pages that make a team and welcome people to it decide (docs/team-onboarding-design.md). */
class TeamSetupTest {
    @Test fun addressesAreReadOutOfWhatWasPasted() {
        assertEquals(listOf("a@acme.com", "b@acme.com", "c@acme.com", "d@acme.com"),
            TeamSetup.addresses("a@acme.com, B@Acme.com;a@acme.com\n<c@acme.com>\uFF0Cd@acme.com "))
        assertEquals(emptyList<String>(), TeamSetup.addresses(" , \n"))
        assertTrue(TeamSetup.isAddress("a.b+c@mail.acme.com"))
        listOf("mei", "mei@acme", "mei@.com", "a@b@c.com").forEach { assertFalse(it, TeamSetup.isAddress(it)) }
    }

    @Test fun oneRefusedAddressDoesNotStopTheOthersButALimitDoes() {
        fun refused(status: Int, code: String = "") = ApiError.parse(status, """{"code":"$code"}""".encodeToByteArray())
        assertFalse(TeamSetup.stopsAll(refused(409, "TEAM_ALREADY_MEMBER")))
        assertFalse(TeamSetup.stopsAll(refused(400)))
        listOf(refused(409, "TEAM_SEATS_FULL"), refused(429), refused(500), NetworkException()).forEach { assertTrue("$it", TeamSetup.stopsAll(it)) }
    }

    @Test fun getStartedSaysWhatIsKnownToBeLeft() {
        assertFalse("still being read", TeamSetup.Progress(true, null, null).unfinished)
        assertTrue(TeamSetup.Progress(false, null, null).unfinished)
        assertEquals(Settings.teamStartLead, TeamSetup.Progress(true, false, true).lead)
        assertEquals(Settings.teamStartLeadReady, TeamSetup.Progress(true, true, false).lead)
        assertEquals("not done before that is known", Settings.teamStartLeadReady, TeamSetup.Progress(true, true, null).lead)
        assertEquals(Settings.teamStartLeadDone, TeamSetup.Progress(true, true, true).lead)
    }

    @Test fun whoCanOpenAnAccountHere() {
        assertEquals(Settings.teamJoinSignupGoogle, TeamSetup.signupLine(SignInMethods(google = true, googleSignup = true)))
        assertEquals(Settings.teamJoinNoSignup, TeamSetup.signupLine(SignInMethods(google = true)))
    }

    @Test fun theJoinRoutes() = runTest {
        val asked = mutableListOf<String>()
        fun answer(request: ApiRequest, account: String?): ApiResponse {
            asked += "${request.method} ${request.path.joinToString("/")}${request.query.joinToString("") { " ${it.first}=${it.second}" }} ${account ?: "-"} ${request.body?.decodeToString().orEmpty()}".trim()
            val row = """{"id":"w","title":"Work","visibility":"TEAM","requestedById":"u","responsibleId":"u","handedOverToOwners":false}"""
            return ApiResponse(200, when (request.path.joinToString("/")) {
                "accounts/invites", "account/join-requests" -> "[]"
                "accounts/invites/view" -> """{"teamName":"Lab","invitedBy":null,"role":"MEMBER","email":"a…@b.c","expiresAt":"2026-12-30T00:00:00Z"}"""
                "accounts/join/view" -> """{"teamName":"Lab","invitedBy":"Mei"}"""
                "accounts/invites/i/accept" -> """{"id":"t","kind":"TEAM","name":"Lab"}"""
                "accounts/join" -> """{"account":null,"request":{"id":"q","state":"DECLINED","teamName":"Lab"}}"""
                "account/join-link" -> """{"link":null}"""
                "sessions" -> "[$row,$row]"
                "tasks/page" -> """{"items":[$row]}"""
                else -> "{}"
            }.encodeToByteArray())
        }
        val api = AccountsApi(object : OrbitApi {
            override suspend fun request(handle: SessionHandle, request: ApiRequest) = answer(request, request.account.of(handle.account.accountId))
        }, SessionHandle(AccountKey("https://orbit.example/", "u", "acme")))
        val public = TeamLinksApi { answer(it, null) }
        assertEquals("Lab", public.invitation("tok").teamName)
        assertEquals("Mei", public.link("tok").invitedBy)
        api.myInvites(); api.acceptMyInvite("i"); api.joinStanding("tok")
        assertTrue(api.askToJoin("tok").request!!.declined)
        api.withdrawJoin("q")
        assertEquals(null, api.joinLink())
        api.makeJoinLink(replace = false); api.makeJoinLink(replace = true); api.endJoinLink()
        api.joinRequests(); api.answerJoin("q", AccountRole.VIEWER); api.answerJoin("q", null)
        assertEquals(1, api.shared(WorkKind.SESSION, 1).size)
        assertEquals(WorkKind.TASK, api.shared(WorkKind.TASK, 5).single().kind)
        assertEquals(listOf("""POST accounts/invites/view - {"token":"tok"}""", """POST accounts/join/view - {"token":"tok"}""",
            "GET accounts/invites -", "POST accounts/invites/i/accept -", """POST accounts/join/mine - {"token":"tok"}""",
            """POST accounts/join - {"token":"tok"}""", "DELETE accounts/join/q -", "GET account/join-link acme", "POST account/join-link acme {}",
            """POST account/join-link acme {"replace":true}""", "DELETE account/join-link acme", "GET account/join-requests acme",
            """POST account/join-requests/q/approve acme {"role":"VIEWER"}""", "POST account/join-requests/q/decline acme",
            "GET sessions view=all limit=1 scope=team acme", "GET tasks/page limit=5 counts=none scope=team acme"), asked)
    }
}

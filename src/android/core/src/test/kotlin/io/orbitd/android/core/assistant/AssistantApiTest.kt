package io.orbitd.android.core.assistant

import io.orbitd.android.core.auth.AccountKey
import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.core.net.RequestAccount
import io.orbitd.android.core.protocol.ProtocolException
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Each door: its path, what it sends, and what it reads. */
class AssistantApiTest {
    private val handle = SessionHandle(AccountKey("https://orbit.example/", "owner"))

    private class Server(var body: String = """{"id":"q1"}""", var status: Int = 200) : OrbitApi {
        val requests = mutableListOf<ApiRequest>()
        val asked get() = requests.map { "${it.method} ${it.path.joinToString("/")}" + (it.body?.let { body -> " ${body.decodeToString()}" } ?: "") }
        override suspend fun request(handle: SessionHandle, request: ApiRequest): ApiResponse {
            requests += request
            return ApiResponse(status, body.encodeToByteArray())
        }
    }

    private val server = Server()
    private val api = AssistantApi(server, handle)

    @Test fun onlyAServerThatSaysSoHasAnAssistant() = runTest {
        suspend fun enabled(body: String): Boolean { server.body = body; return api.enabled() }
        assertTrue(enabled("""{"helpAsk":{"enabled":true}}"""))
        for (off in listOf("""{"helpAsk":{"enabled":false}}""", """{"helpAsk":{"enabled":"true"}}""", """{"helpAsk":{}}""", """{"helpAsk":true}""", "{}")) {
            assertFalse(off, enabled(off))
        }
        assertEquals("GET auth/capabilities", server.asked.first())
    }

    @Test fun askingAndFollowingUp() = runTest {
        assertEquals("q1", api.ask("Why?", listOf("i1", "i2")))
        assertEquals("q1", api.followUp("q1", "And?", emptyList()).id)
        assertEquals("q1", api.conversation("q1").id)
        assertEquals(listOf("""POST help/ask {"content":"Why?","surface":"drawer","attachmentIds":["i1","i2"]}""",
            """POST help/ask/q1/messages {"content":"And?"}""", "GET help/ask/q1"), server.asked)
        server.body = """{"questions":[{"id":"q1","title":"Why?","origin":"Machines","outcome":"answered","createdAt":"2026-12-30T10:00:00Z","sentTo":null},{"title":"no id"}]}"""
        assertEquals(listOf("q1"), api.conversations().map { it.id })
        assertEquals("GET help/ask/conversations", server.asked.last())
    }

    @Test fun collectingSendingAndDiscardingChecks() = runTest {
        api.collectChecks("q1", "m1", listOf(AssistantCheckItem("engine-status", engine = "CLAUDE"), AssistantCheckItem("workspace-repo", workspaceId = "w1"),
            AssistantCheckItem("runner-log")))
        api.sendChecks("q1", "c1")
        api.discardChecks("q1", "c2")
        assertEquals(listOf(
            """POST help/ask/q1/checks {"machineId":"m1","probes":[{"name":"engine-status","engine":"CLAUDE"},{"name":"workspace-repo","workspaceId":"w1"},{"name":"runner-log"}]}""",
            "POST help/ask/q1/checks/c1/send", "POST help/ask/q1/checks/c2/discard"), server.asked)
    }

    @Test fun decidingAChangeAndUndoingIt() = runTest {
        api.approve("q1", "a1")
        api.dismiss("q1", "a2")
        api.saveSetting("projectAutoMerge", JsonPrimitive(false))
        assertEquals(listOf("POST help/ask/q1/actions/a1/approve", "POST help/ask/q1/actions/a2/dismiss",
            """PATCH users/me/preferences {"projectAutoMerge":false}"""), server.asked)
    }

    @Test fun feedbackVotesAndStillStuck() = runTest {
        api.sendFeedback("q1", "f1", "request", "Title", "Report", true, listOf("i1"))
        api.readFeedbackUpdates("q1", "f1", "u1")
        api.replyToFeedback("q1", "f1", "Still fails.")
        api.sendReply("q1", "p1", "It works.", "f1")
        api.vote("q1", 2, false)
        api.recordStuckRetry("q1")
        server.body = """{"admin":{"name":"Sam"},"sentToAdmin":null}"""
        assertEquals(AssistantStuck(AssistantAdmin("Sam")), api.stuck("q1"))
        server.body = """{"taskId":"t1","adminName":"Sam","at":"2026-12-30T10:00:00Z"}"""
        assertEquals("Sam", api.askAdmin("q1").adminName)
        assertEquals(listOf("""POST help/ask/q1/feedback/f1 {"feedback":"request","title":"Title","report":"Report","includePage":true,"attachmentIds":["i1"]}""",
            "POST help/ask/q1/feedback/f1/updates/u1/read", """POST help/ask/q1/feedback/f1/replies {"note":"Still fails."}""",
            """POST help/ask/q1/replies/p1 {"note":"It works.","feedbackId":"f1"}""", """POST help/feedback {"kind":"answer","id":"q1:2","helpful":false}""",
            """POST help/ask/q1/stuck {"choice":"retry"}""", "GET help/ask/q1/stuck", "POST help/ask/q1/admin"), server.asked)
    }

    @Test fun imagesAreKeptInThePersonsOwnAccount() = runTest {
        server.body = """{"id":"i1"}"""
        assertEquals("i1", api.uploadImage("shot.png", "image/png", "PIXELS".encodeToByteArray()))
        api.image("i1")
        assertEquals(listOf(RequestAccount.Person, RequestAccount.Person), server.requests.map { it.account })
        assertTrue(server.requests[0].contentType!!.startsWith("multipart/form-data; boundary="))
        assertTrue(server.requests[0].body!!.decodeToString().contains("""name="file"; filename="shot.png""""))
        assertEquals(listOf("attachments", "i1"), server.requests[1].path)
    }

    @Test fun aRefusalAndAnUnreadableAnswerSayWhichTheyAre() = runTest {
        server.status = 409; server.body = """{"message":"It changed since.","code":"HELP_ACTION_STALE"}"""
        assertEquals(409, (runCatching { api.approve("q1", "a1") }.exceptionOrNull() as ApiError).status)
        server.status = 200; server.body = "<html>"
        assertTrue(runCatching { api.conversation("q1") }.exceptionOrNull() is ProtocolException)
        server.body = "{}"
        assertTrue(runCatching { api.ask("Why?", emptyList()) }.exceptionOrNull() is ProtocolException)
    }
}

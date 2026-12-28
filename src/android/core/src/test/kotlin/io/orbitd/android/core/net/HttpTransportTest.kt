package io.orbitd.android.core.net

import io.orbitd.android.core.auth.AuthSession
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.auth.MemoryCredentials
import io.orbitd.android.core.auth.MemoryData
import io.orbitd.android.core.auth.MemoryInstances
import io.orbitd.android.core.auth.tokens
import io.orbitd.android.core.protocol.SignInMethods
import io.orbitd.android.core.protocol.Wire
import java.net.InetAddress
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.encodeToString
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import org.junit.Assert.*
import org.junit.Test

class HttpTransportTest {
    private fun MockWebServer.address() = ServerAddress.parse(url("/prefix").toString(), true)

    @Test fun uploadProgressReportsChunkWritesWithoutChangingBytesOrRetrying503() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setResponseCode(503))
            val bytes = ByteArray(240_123) { (it % 251).toByte() }
            val progress = java.util.concurrent.CopyOnWriteArrayList<Pair<Long, Long>>()
            val response = OkHttpTransport().execute(HttpRequest(server.address(), ApiRequest(listOf("attachments"),
                HttpMethod.POST, body = bytes, contentType = "application/octet-stream", onUploadProgress = { sent, total -> progress += sent to total }), "test"))
            assertEquals(503, response.status); assertEquals(1, server.requestCount)
            assertArrayEquals(bytes, server.takeRequest().body.readByteArray())
            assertEquals(0L, progress.first().first); assertEquals(bytes.size.toLong(), progress.last().first)
            assertTrue(progress.size > 3); assertTrue(progress.all { it.second == bytes.size.toLong() })
            assertTrue(progress.zipWithNext().all { (a, b) -> a.first < b.first })
        }
    }

    @Test fun readingLimitsBoundBothDeclaredAndChunkedBinaryResponses() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setBody("x".repeat(100)))
            server.enqueue(MockResponse().setChunkedBody("x".repeat(100), 5))
            server.enqueue(MockResponse().setBody("12345678"))
            val transport = OkHttpTransport()
            val request = HttpRequest(server.address(), ApiRequest(listOf("attachments", "id"), maxResponseBytes = 8), "test")
            repeat(2) {
                try { transport.execute(request); fail("Oversized resource must not be buffered") }
                catch (_: NetworkException) { }
            }
            assertEquals("12345678", transport.execute(request).body.decodeToString())
        }
    }

    @Test fun loginRefreshRetryAndLogoutUseTheWireContractAndIdenticalMutationBody() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setBody(Wire.json.encodeToString(tokens())))
            server.enqueue(MockResponse().setResponseCode(401))
            server.enqueue(MockResponse().setBody(Wire.json.encodeToString(tokens(version = 1))))
            server.enqueue(MockResponse().setBody("{}"))
            server.enqueue(MockResponse().setBody("{\"success\":true}"))
            val client = AuthSession(OkHttpTransport { UiLanguage.ZH_HANS }, MemoryCredentials(), MemoryInstances(), MemoryData(), "0.1.0-a03", true)
            val handle = client.login(server.address(), "alice@example.test", "fixture-password")
            val body = """{"clientTurnId":"same-turn","message":"Hello"}""".encodeToByteArray()
            client.request(handle, ApiRequest(listOf("sessions", "s1", "turn"), HttpMethod.POST, body = body))
            client.logout()
            val calls = List(5) { server.takeRequest(60, TimeUnit.SECONDS)!! }
            assertTrue(calls.all { it.getHeader("X-Orbit-Client") == "android/0.1.0-a03" })
            assertTrue(calls.all { it.getHeader("X-Orbit-Locale") == "zh-Hans" })
            assertEquals(listOf("/prefix/api/auth/login", "/prefix/api/sessions/s1/turn", "/prefix/api/auth/refresh", "/prefix/api/sessions/s1/turn", "/prefix/api/auth/logout"), calls.map { it.path })
            assertNull(calls[0].getHeader("Authorization"))
            assertNull(calls[2].getHeader("Authorization"))
            assertNull(calls[4].getHeader("Authorization"))
            assertTrue(calls[1].getHeader("Authorization") == "Bearer ${tokens().accessToken}")
            assertTrue(calls[3].getHeader("Authorization") == "Bearer ${tokens(version = 1).accessToken}")
            assertArrayEquals(body, calls[1].body.readByteArray())
            assertArrayEquals(body, calls[3].body.readByteArray())
            assertTrue(calls[4].body.readUtf8().contains(tokens(version = 1).refreshToken))
        }
    }

    @Test fun signInMethodsAndGoogleExchangeUseTheWireContract() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setBody("""{"password":true,"google":true,"googleSignup":true}"""))
            server.enqueue(MockResponse().setBody(Wire.json.encodeToString(tokens())))
            val client = AuthSession(OkHttpTransport(), MemoryCredentials(), MemoryInstances(), MemoryData(), "0.1.0-d1", true)
            assertEquals(SignInMethods(google = true, googleSignup = true), client.signInMethods(server.address()))
            client.loginWithGoogleTicket(server.address(), "fixture-ticket", "fixture-verifier")
            val (methods, exchange) = List(2) { server.takeRequest(60, TimeUnit.SECONDS)!! }
            assertEquals("GET /prefix/api/auth/methods", "${methods.method} ${methods.path}")
            assertEquals("POST /prefix/api/auth/google/exchange", "${exchange.method} ${exchange.path}")
            assertTrue(listOf(methods, exchange).all { it.getHeader("X-Orbit-Client") == "android/0.1.0-d1" && it.getHeader("Authorization") == null })
            assertEquals("application/json; charset=utf-8", exchange.getHeader("Content-Type"))
            assertEquals("""{"ticket":"fixture-ticket","codeVerifier":"fixture-verifier"}""", exchange.body.readUtf8())
        }
    }

    @Test fun signInMethodsSurvivesAPooledConnectionTheServerClosed() = runBlocking {
        MockWebServer().use { server ->
            // The first answer ends its connection afterwards, as a server's idle keep-alive timeout does.
            server.enqueue(MockResponse().setBody("""{"password":true,"google":false,"googleSignup":false}""")
                .setSocketPolicy(SocketPolicy.DISCONNECT_AT_END))
            server.enqueue(MockResponse().setBody("""{"password":true,"google":true,"googleSignup":false}"""))
            val client = AuthSession(OkHttpTransport(), MemoryCredentials(), MemoryInstances(), MemoryData(), "test", true)
            assertEquals(SignInMethods(), client.signInMethods(server.address()))
            Thread.sleep(200)
            assertEquals(SignInMethods(google = true), client.signInMethods(server.address()))
        }
    }

    @Test fun redirectsAndHttp503NeverResubmitAuthCredentials() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setResponseCode(307).setHeader("Location", server.url("/leak")))
            server.enqueue(MockResponse().setResponseCode(503).setHeader("Retry-After", "0"))
            val transport = OkHttpTransport()
            val request = HttpRequest(server.address(), ApiRequest(listOf("auth", "refresh"), HttpMethod.POST,
                body = "{\"refreshToken\":\"fixture-refresh\"}".encodeToByteArray()), "test")
            assertEquals(307, transport.execute(request).status)
            assertEquals(1, server.requestCount)
            assertEquals(503, transport.execute(request).status)
            assertEquals(2, server.requestCount)
        }
    }

    @Test fun aReadTimeoutOnLocalhostLeavesTheNextCallsReachingTheServer() = runBlocking {
        MockWebServer().use { server ->
            // localhost is 127.0.0.1 and ::1, and nothing listens on ::1. OkHttp tries an address it timed out on last, so
            // the next call reaches the server only by falling back from the refused ::1; without that, every later call failed.
            server.start(InetAddress.getByName("127.0.0.1"), 0)
            server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
            repeat(5) { server.enqueue(MockResponse().setBody("{}")) }
            val transport = OkHttpTransport()
            val address = ServerAddress.parse("http://localhost:${server.port}/", true)
            try { transport.execute(HttpRequest(address, ApiRequest(listOf("sessions")), "test")); fail("A silent server times out") }
            catch (_: NetworkException) { }
            val turn = """{"clientTurnId":"same-turn","message":"Hello"}""".encodeToByteArray()
            val send = ApiRequest(listOf("sessions", "s1", "turn"), HttpMethod.POST, body = turn)
            assertEquals(200, transport.execute(HttpRequest(address, send, "test")).status)
            repeat(4) { assertEquals(200, transport.execute(HttpRequest(address, ApiRequest(listOf("sessions")), "test")).status) }
            assertEquals(6, server.requestCount)
            server.takeRequest()
            assertArrayEquals(turn, server.takeRequest().body.readByteArray())
        }
    }

    @Test fun aRequestWithoutABodyIsNotSentAgainAfterADroppedConnectionOrA408() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setBody("{}"))
            // The pooled connection drops once the server has read the request.
            server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST))
            server.enqueue(MockResponse().setResponseCode(408))
            server.enqueue(MockResponse().setBody("{}"))
            val transport = OkHttpTransport()
            val delete = HttpRequest(server.address(), ApiRequest(listOf("sessions", "s1", "auto-retry"), HttpMethod.DELETE),
                "test", "fixture-token")
            assertEquals(200, transport.execute(delete).status)
            try { transport.execute(delete); fail("The request may have reached the server") }
            catch (_: NetworkException) { }
            assertEquals(2, server.requestCount)
            assertEquals(408, transport.execute(delete).status)
            assertEquals(3, server.requestCount)
        }
    }

    @Test fun callerCancellationCancelsTheSocketCall() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
            val call = async(kotlinx.coroutines.Dispatchers.IO) {
                OkHttpTransport().execute(HttpRequest(server.address(), ApiRequest(listOf("users", "me")), "test"))
            }
            assertNotNull(server.takeRequest(60, TimeUnit.SECONDS))
            call.cancel()
            withTimeout(2_000) { call.join() }
            assertTrue(call.isCancelled)
        }
    }
}

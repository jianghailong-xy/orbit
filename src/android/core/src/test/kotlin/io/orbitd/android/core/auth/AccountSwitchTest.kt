package io.orbitd.android.core.auth

import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.core.net.HttpRequest
import io.orbitd.android.core.net.RequestAccount
import io.orbitd.android.core.realtime.EventTransport
import io.orbitd.android.core.realtime.SseFrame
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class AccountSwitchTest {
    private val read = ApiRequest(listOf("sessions"))
    private val AuthSession.handle get() = (state.value as AuthState.SignedIn).handle

    @Test fun everyRequestNamesTheTeamItsHandleIsInAndThePersonsOwnNamesNone() = runTest {
        val h = Harness(this)
        val own = h.seed()
        h.client.request(own, read)
        val acme = h.client.switchAccount(own, "acme")
        assertSame(acme, h.client.handle)
        assertEquals(AccountKey(serverA.value, "alice", "acme"), acme.account)
        h.client.request(acme, read)
        // What is about the person, and what is asked of an account that is not on screen, say so themselves.
        h.client.request(acme, ApiRequest(listOf("accounts"), account = RequestAccount.Person))
        h.client.request(acme, ApiRequest(listOf("sessions"), account = RequestAccount.Named("lab")))
        h.client.request(h.client.switchAccount(acme, null), read)
        assertEquals(listOf(null, "acme", null, "lab", null), h.requests.map { it.accountId })
        assertEquals("the sign-in is the same one", 1, h.requests.map { it.accessToken }.distinct().size)
        assertEquals(tokens(), h.credentials.value!!.credentials)
    }

    @Test fun aSwitchEndsWhatWasAskedInTheAccountLeftAndKeepsItsData() = runTest {
        val h = Harness(this)
        val own = h.seed()
        h.client.writeData(own, DataKind.DRAFT, "s1", byteArrayOf(1))
        h.handler = { CompletableDeferred<Unit>().await(); ok() }
        val late = async { runCatching { h.client.request(own, read) } }
        runCurrent()
        val acme = h.client.switchAccount(own, "acme")
        assertTrue(late.await().exceptionOrNull() is SessionChanged)
        assertTrue(runCatching { h.client.readData(own, DataKind.DRAFT, "s1") }.exceptionOrNull() is SessionChanged)
        assertNull("a team reads none of the person's own", h.client.readData(acme, DataKind.DRAFT, "s1"))
        h.client.writeData(acme, DataKind.DRAFT, "s1", byteArrayOf(2))
        assertSame("asking for the account on screen changes nothing", acme, h.client.switchAccount(acme, "acme"))
        val back = h.client.switchAccount(acme, null)
        assertArrayEquals(byteArrayOf(1), h.client.readData(back, DataKind.DRAFT, "s1"))
        assertArrayEquals(byteArrayOf(2), h.client.readData(h.client.switchAccount(back, "acme"), DataKind.DRAFT, "s1"))
    }

    /** The refresh token is spent once it is sent: a switch that dropped the answer would sign the person out. */
    @Test fun aSwitchWaitsForTheTokenRotationUnderWay() = runTest {
        val h = Harness(this)
        val own = h.seed()
        val rotated = CompletableDeferred<Unit>()
        h.handler = { req ->
            when {
                req.api.path.last() == "refresh" -> { rotated.await(); response(tokens(version = 1)) }
                req.accessToken == tokens().accessToken -> unauthorized()
                else -> ok()
            }
        }
        val waiting = async { runCatching { h.client.request(own, read) } }
        runCurrent()
        val switched = async { h.client.switchAccount(own, "acme") }
        runCurrent()
        assertFalse(switched.isCompleted)
        rotated.complete(Unit)
        val acme = switched.await()
        waiting.await()
        assertEquals(tokens(version = 1), h.credentials.value!!.credentials)
        assertEquals(200, h.client.request(acme, read).status)
        assertEquals(1, h.refreshes.size)
    }

    @Test fun theAccountLastOpenIsOpenedByTheNextLaunchAndTheNextSignIn() = runTest {
        val h = Harness(this)
        h.client.switchAccount(h.seed(), "acme")
        h.launch().let { next -> next.restore(); assertEquals("acme", next.handle.account.accountId) }
        h.handler = { req -> if (req.api.path.last() == "login") response(tokens(if ("bob" in req.api.body!!.decodeToString()) "bob" else "alice")) else ok() }
        h.client.logout()
        assertNull("another person here is in their own", h.client.login(serverA, "bob@example.test", "pw").account.accountId)
        assertEquals("acme", h.client.login(serverA, "alice@example.test", "pw").account.accountId)
        h.client.switchAccount(h.client.handle, null)
        h.launch().let { next -> next.restore(); assertNull(next.handle.account.accountId) }
    }

    @Test fun aTeamThatAnswersTheyAreNotInItIsNamedAndLeftWithNothingKept() = runTest {
        val h = Harness(this)
        val own = h.seed()
        h.client.writeData(own, DataKind.CACHE, "k", byteArrayOf(1))
        val acme = h.client.switchAccount(own, "acme")
        h.client.writeData(acme, DataKind.CACHE, "k", byteArrayOf(2))
        h.handler = { ApiResponse(404, """{"message":"session not found"}""".encodeToByteArray()) }
        runCatching { h.client.request(acme, read) }
        assertNull("any other 404 is only that", h.client.lostAccount.value)
        h.handler = { ApiResponse(404, """{"code":"ACCOUNT_NOT_FOUND","message":"account not found"}""".encodeToByteArray()) }
        runCatching { h.client.request(acme, ApiRequest(listOf("sessions"), account = RequestAccount.Named("lab"))) }
        assertNull("another account's answer says nothing of this one", h.client.lostAccount.value)
        runCatching { h.client.request(acme, read) }
        assertSame(acme, h.client.lostAccount.value)
        val back = h.client.leaveAccount(acme)
        assertNull(back.account.accountId)
        assertArrayEquals(byteArrayOf(1), h.client.readData(back, DataKind.CACHE, "k"))
        assertEquals(1, h.data.values.size)
    }

    @Test fun aStreamIsOfItsHandlesAccount() = runTest {
        val asked = mutableListOf<String?>()
        val stream = object : EventTransport {
            override suspend fun stream(request: HttpRequest, onOpen: suspend () -> Unit, onFrame: suspend (SseFrame) -> Unit) { asked += request.accountId }
        }
        val credentials = MemoryCredentials().apply { value = StoredSession(serverA.value, tokens()) }
        val auth = AuthSession({ ok() }, credentials, MemoryInstances(), MemoryData(), "test",
            dispatcher = StandardTestDispatcher(testScheduler), eventTransport = stream)
        auth.restore()
        auth.stream(auth.handle, ApiRequest(listOf("events")), {}, {})
        auth.stream(auth.switchAccount(auth.handle, "acme"), ApiRequest(listOf("events")), {}, {})
        assertEquals(listOf(null, "acme"), asked)
    }
}

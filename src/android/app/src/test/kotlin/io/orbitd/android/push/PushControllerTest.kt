package io.orbitd.android.push

import android.app.Activity
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import androidx.test.core.app.ApplicationProvider
import io.orbitd.android.core.auth.*
import io.orbitd.android.core.net.*
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.realtime.ConnectionState
import io.orbitd.android.core.realtime.EventTransport
import io.orbitd.android.core.realtime.RealtimeStore
import io.orbitd.android.core.realtime.SseFrame
import io.orbitd.android.navigation.ObjectId
import java.io.File
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = Application::class)
class PushControllerTest {
    private val app get() = ApplicationProvider.getApplicationContext<Application>()
    private lateinit var fixture: Fixture
    @Before fun setup() { File(app.noBackupFilesDir, "push").deleteRecursively(); fixture = Fixture() }
    @After fun cleanup() { fixture.close() }

    @Test fun retriesReplaceOnceAndNewApprovalAfterClearStillAppears() = runBlocking {
        fixture.signIn()
        val first = fixture.data()
        assertTrue(fixture.push.receive(first))
        assertEquals(1, fixture.active().size)
        val reads = fixture.requests.count { it.path == listOf("sessions", sid, "approvals") }
        fixture.push.receive(first)
        assertEquals(reads, fixture.requests.count { it.path == listOf("sessions", sid, "approvals") })
        fixture.push.receive(fixture.data())
        assertEquals(1, fixture.active().size)
        fixture.pending = false
        val sync = fixture.sync()
        assertTrue(fixture.push.receive(sync))
        val afterSync = fixture.requests.size
        assertTrue(fixture.push.receive(sync))
        assertEquals(afterSync, fixture.requests.size)
        assertTrue(fixture.active().isEmpty())
        fixture.pending = true
        fixture.push.receive(fixture.data())
        assertEquals(1, fixture.active().size)
    }

    @Test fun syncRechecksAuthorityAndDoesNotEraseUnrelatedFinishedOrANewerApproval() = runBlocking {
        fixture.signIn()
        fixture.push.receive(fixture.data())
        fixture.push.receive(fixture.data(kind = "finished", sessionId = settled))
        fixture.push.receive(fixture.sync()) // stale clearSessions delta, but server still needs this owner.
        assertEquals(2, fixture.active().size)
        fixture.pending = false
        fixture.push.receive(fixture.sync())
        assertEquals(listOf("finished"), fixture.active().map { it.payload.kind })
    }

    @Test fun offlineIsRetryableAndCannotCreateOrResolveAnActionableNotification() = runBlocking {
        fixture.signIn()
        fixture.push.receive(fixture.data())
        fixture.unavailable = true
        assertFalse(fixture.push.receive(fixture.data()))
        assertFalse(fixture.push.receive(fixture.sync()))
        assertEquals(1, fixture.active().size)
        fixture.unavailable = false
        fixture.denied = true
        fixture.push.receive(fixture.sync())
        assertTrue(fixture.active().isEmpty())
    }

    /** A foreground approval stays in the tray, silently; the app notices it from the Open snapshot (`NeedsYouToasts`). */
    @Test fun foregroundApprovalStaysInTheTrayAndAuthorityClearsIt() = runBlocking {
        fixture.signIn()
        fixture.push.onActivityStarted(Activity())
        val first = fixture.data()
        fixture.push.receive(first)
        assertEquals(1, fixture.active().size)
        fixture.push.receive(first)
        fixture.push.receive(fixture.data())
        fixture.pending = false
        fixture.push.receive(fixture.sync())
        assertTrue(fixture.active().isEmpty())
    }

    @Test fun foregroundAlertsStayInTheTraySilentlyAndBackgroundAlertsStillSound() = runBlocking {
        fixture.signIn()
        val manager = app.getSystemService(NotificationManager::class.java)
        val activity = Activity()
        fixture.push.onActivityStarted(activity)
        // A headless agent message used to be marked seen and dropped in the foreground.
        val headless = fixture.data(kind = "agent-message").let { data ->
            val payload = Wire.json.parseToJsonElement(data.getValue("payload")).jsonObject
            data + ("payload" to JsonObject(payload - "sessionID").toString()) + ("notificationKey" to UUID.randomUUID().toString())
        }
        assertTrue(fixture.push.receive(headless))
        val silent = manager.activeNotifications.single()
        assertEquals(PushNotifications.SILENT_GROUP, silent.notification.group)
        assertEquals(Notification.GROUP_ALERT_SUMMARY, silent.notification.groupAlertBehavior)
        fixture.push.onActivityStopped(activity)
        assertTrue(fixture.push.receive(fixture.data(kind = "finished", sessionId = settled)))
        val sounding = manager.activeNotifications.single { it.notification.extras.getString(Notification.EXTRA_TITLE) == "Controlled approval" && it.tag != silent.tag }
        assertNull(sounding.notification.group)
    }

    /** D2 (docs/list-freshness-design.md §2.3): with a notification showing, an account event is checked against the notification's own
     * record, and the Open list is read once for it — the store's read — not a second time for the notification. */
    @Test fun anEventWhileANotificationShowsReadsTheOpenListOnlyForTheStore() = runBlocking {
        // As the application does: what follows the account's events and reconciles is started with the controller.
        fixture.push.start()
        fixture.push.onActivityStarted(Activity())
        fixture.signIn()
        delay(1_000); fixture.push.reconcile()
        assertTrue(fixture.push.receive(fixture.data()))
        assertEquals(1, fixture.active().size)
        fixture.realtime.setNetwork(true, "wifi"); fixture.realtime.setForeground(true)
        withTimeout(30_000) { fixture.realtime.state.first { it.directoryFresh && it.controlConnection == ConnectionState.CONNECTED } }
        withTimeout(30_000) { fixture.realtime.rereadDirectory() }
        fixture.quiet()
        val before = fixture.requests.size
        fixture.pending = false
        fixture.emit("""{"type":"approval.resolved","sessionId":"$sid","data":{"pendingApprovals":0}}""")
        withTimeout(30_000) { while (fixture.active().isNotEmpty()) delay(20) }
        fixture.quiet()
        val after = fixture.requests.drop(before).map { it.path.joinToString("/") + it.query.joinToString("&", "?") { (k, v) -> "$k=$v" } }
        assertEquals("the store's read, and no other: $after", 1, after.count { it.substringBefore("&since=") == "sessions?view=open" })
        assertTrue("the notification was checked against its own record: $after", "sessions/$sid/approvals?status=PENDING" in after)
    }

    /** Criterion 4: no push, resume or reconcile sends a plain flat `GET /sessions`: every read of the sessions list, whoever asks, is the
     * store's `since=` delta. A burst of SYNC pushes and two resumes, with a notification showing, each reconcile against that read. */
    @Test fun syncPushesAndResumesSendNoPlainFlatSessionsRead() = runBlocking {
        fixture.push.start()
        val activity = Activity()
        fixture.push.onActivityStarted(activity)
        fixture.signIn()
        assertTrue(fixture.push.receive(fixture.data()))
        fixture.realtime.setNetwork(true, "wifi"); fixture.realtime.setForeground(true)
        withTimeout(30_000) { fixture.realtime.state.first { it.directoryFresh && it.controlConnection == ConnectionState.CONNECTED } }
        fixture.quiet()
        val before = fixture.requests.size
        repeat(5) { assertTrue(fixture.push.receive(fixture.sync("badge-sync-$it"))) }
        fixture.push.onActivityResumed(activity); fixture.push.onActivityResumed(activity)
        fixture.push.reconcile()
        fixture.quiet()
        val flat = fixture.requests.drop(before).filter { it.path == listOf("sessions") }
        assertTrue("the store read the Open list for them", flat.isNotEmpty())
        assertTrue("every sessions read is a since= delta: ${flat.map { it.query }}", flat.all { r -> r.query.any { it.first == "since" } })
    }

    /** A SYNC push arrives with the Activity stopped and the stream closed. The reminder of an item that left needs-you still clears, by one
     * `since=` read on the store's cursor — never a plain flat read, and not depending on the stream being up. */
    @Test fun aSyncPushWithTheStreamClosedClearsAnAnsweredReminderBySinceRead() = runBlocking {
        fixture.signIn()
        assertTrue(fixture.push.receive(fixture.data()))
        assertEquals(1, fixture.active().size)
        assertTrue("the stream is not connected", fixture.realtime.state.value.controlConnection != ConnectionState.CONNECTED)
        val before = fixture.requests.size
        fixture.leftOpen = true
        assertTrue(fixture.push.receive(fixture.sync("badge-sync-closed")))
        assertTrue("the reminder left with the item", fixture.active().isEmpty())
        val flat = fixture.requests.drop(before).filter { it.path == listOf("sessions") }
        assertEquals("one Open read: $flat", 1, flat.size)
        assertTrue("it is a since= read: ${flat.map { it.query }}", flat.all { r -> r.query.any { it.first == "since" } })
    }

    @Test fun permissionAnswerIsRecordedInTheBackgroundAndAnUnwritableStoreDoesNotThrow() = runBlocking {
        val directory = File(app.noBackupFilesDir, "push")
        fixture.close()
        directory.deleteRecursively(); directory.writeText("blocked")
        fixture = Fixture()
        val uncaught = CopyOnWriteArrayList<Throwable>()
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { _, error -> uncaught += error }
        try {
            fixture.push.permissionPromptFinished() // The write fails on an IO thread and is isolated there.
            delay(300)
        } finally { Thread.setDefaultUncaughtExceptionHandler(previous) }
        assertEquals(emptyList<Throwable>(), uncaught)
        assertTrue(directory.isFile)
        fixture.close()
        directory.delete()
        fixture = Fixture()
        fixture.push.permissionPromptFinished()
        withTimeout(5_000) { while (!PushStorage(directory).permissionPrompted()) delay(20) }
    }

    @Test fun coldControllerAdoptsPersistedBindingBeforeCheckingMessage() = runBlocking {
        fixture.signIn()
        val data = fixture.data()
        val registrations = fixture.requests.count { it.path == listOf("push", "register") }
        fixture.restart()
        assertNull(fixture.push.registration.activeBinding())
        assertTrue(fixture.push.receive(data))
        assertEquals(1, fixture.active().size)
        assertEquals(registrations, fixture.requests.count { it.path == listOf("push", "register") })
    }

    @Test fun logoutClearsLocalStateAndOldBindingCannotTargetNextLogin() = runBlocking {
        fixture.signIn()
        val old = fixture.data()
        fixture.push.receive(old)
        fixture.push.beforeSignOut()
        assertTrue(fixture.active().isEmpty())
        fixture.session.logout()
        fixture.signIn()
        fixture.push.receive(old)
        assertTrue(fixture.active().isEmpty())
        fixture.push.receive(fixture.data())
        assertEquals(1, fixture.active().size)
        assertTrue(fixture.requests.any { it.path == listOf("push", "unregister") })
    }

    @Test fun permissionPromptNeedsSignInConfigurationAndARuntimePermission() = runBlocking {
        assertFalse(fixture.push.claimPermissionPrompt()) // Signed out.
        fixture.signIn()
        // API 29–32 grant notifications at install; there is no runtime request to spend.
        assertFalse(fixture.push.claimPermissionPrompt())
        fixture.available = false
        assertFalse(fixture.push.claimPermissionPrompt())
    }

    @Test fun disabledBuildRejectsAPersistedBindingAndBackgroundWorkExpires() = runBlocking {
        fixture.signIn()
        val data = fixture.data()
        fixture.available = false
        fixture.push.receive(data)
        assertTrue(fixture.active().isEmpty())
        assertTrue(PushWorker.expired(1, 300_002))
        assertTrue(PushWorker.expired(5_000, 4_999))
        assertTrue(PushWorker.expired(0, 1))
        assertFalse(PushWorker.expired(10_000, 10_001))
    }

    /** An owner request's alert stands while the request waits on the owner; Later's re-post brings it back only then, and one ended
     * anywhere takes its notification with it. */
    @Test fun anOwnerRequestAlertsWhileItWaitsAndComesBackAfterLaterOnlyThen() = runBlocking {
        fixture.signIn()
        val data = fixture.ownerRequest()
        assertTrue(fixture.push.receive(data))
        val shown = fixture.active().single()
        assertEquals(ownerRequestId, shown.payload.ownerRequestId)
        assertTrue(fixture.requests.any { it.path == listOf("owner-requests", ownerRequestId) })
        // Later took it away; the hour is up.
        fixture.push.notifications.cancel(shown)
        fixture.push.repost(data)
        assertEquals(listOf(ownerRequestId), fixture.active().map { it.payload.ownerRequestId })
        // Ended on another device: the next reconcile removes it, and a due re-post brings nothing back.
        fixture.ownerRequestState = "DONE"
        assertTrue(fixture.push.reconcile())
        assertTrue(fixture.active().isEmpty())
        fixture.push.repost(data)
        assertTrue(fixture.active().isEmpty())
    }

    /** docs/team-design.md §8.2: a person hears of every account they are in. An alert is read in the one it names, its tap opens that one,
     * and going from one to another keeps the device's binding and what it shows. */
    @Test fun anAlertIsOfTheAccountItNamesWhicheverOneTheAppShows() = runBlocking {
        fixture.signIn()
        val lab = ObjectId.canonical("019a0000-0000-7000-8000-00000000000a")!!
        fun registers() = fixture.requests.filter { it.path == listOf("push", "register") }
        assertEquals(listOf(RequestAccount.Person), registers().map { it.account })
        fixture.leftOpen = true // The account shown has nothing waiting.
        assertTrue(fixture.push.receive(fixture.data(account = lab)))
        assertEquals(RequestAccount.Named(lab), fixture.requests.last { it.path == listOf("sessions", sid, "approvals") }.account)
        val shown = app.getSystemService(NotificationManager::class.java).activeNotifications.single().notification
        assertEquals(lab, org.robolectric.Shadows.shadowOf(shown.contentIntent).savedIntent.getStringExtra(io.orbitd.android.EXTRA_ACCOUNT))
        // The shown account's Open list says nothing of another's reminder, and its own is gone by that list alone.
        assertTrue(fixture.push.receive(fixture.data(sessionId = settled)))
        assertTrue(fixture.push.reconcile())
        assertEquals(listOf(lab), fixture.active().map { it.payload.accountId })
        val key = fixture.push.registration.activeBinding()!!.registrationKey
        fixture.session.switchAccount((fixture.session.state.value as AuthState.SignedIn).handle, lab)
        fixture.push.registration.onAuthStateChanged()
        assertEquals(key, fixture.push.registration.activeBinding()?.registrationKey)
        assertEquals("the device is the person's", 1, registers().size)
        assertEquals(1, fixture.active().size)
    }

    /** Fault 1 (sync/reconcile): an active approval alert stays when its session becomes hidden (absent from Open and 404 on
     *  GET /sessions/:id) while GET /account/approvals still lists the member's approval, and is removed once answered. */
    @Test fun activeApprovalStaysOnSyncAndReconcileAfterSessionBecomesHiddenAndClearsOnceAnswered() = runBlocking {
        fixture.signIn()
        val lab = ObjectId.canonical("019a0000-0000-7000-8000-00000000000a")!!
        fixture.session.switchAccount((fixture.session.state.value as AuthState.SignedIn).handle, lab)
        fixture.push.registration.onAuthStateChanged()
        assertTrue(fixture.push.receive(fixture.data(account = lab)))
        assertEquals(1, fixture.active().size)
        // Session is now hidden from this member, but its approval still waits on them.
        fixture.leftOpen = true
        fixture.sessionHidden = true
        fixture.waitingApprovalsJson = """[{"id":"$aid","sessionId":"$sid","sessionTitle":null,"status":"PENDING"}]"""
        assertTrue(fixture.push.receive(fixture.sync("sync-while-hidden")))
        assertEquals("sync must keep active approval whose session became hidden", 1, fixture.active().size)
        assertTrue(fixture.push.reconcile())
        assertEquals("reconcile must keep active approval whose session became hidden", 1, fixture.active().size)
        // Answered or no longer theirs: cleared on next sync.
        fixture.waitingApprovalsJson = "[]"
        assertTrue(fixture.push.receive(fixture.sync("sync-after-answered")))
        assertTrue("sync must clear approval once answered", fixture.active().isEmpty())
    }

    /** Fault 2 (arrival & lifecycle): an alert for an already-hidden session (approvalID, no sessionID) is shown with only the
     *  server's text, opens Waiting on you in that team, stays while waiting, and clears once answered without touching settled alerts. */
    @Test fun alreadyHiddenSessionApprovalIsShownKeptOnSyncAndClearedOnceAnswered() = runBlocking {
        fixture.signIn()
        val lab = ObjectId.canonical("019a0000-0000-7000-8000-00000000000a")!!
        fixture.waitingApprovalsJson = """[{"id":"$aid","sessionId":"$sid","sessionTitle":null,"status":"PENDING"}]"""
        assertTrue(fixture.push.receive(fixture.data(kind = "finished", sessionId = settled)))
        assertTrue(fixture.push.receive(fixture.hiddenApproval(aid, account = lab)))
        val active = fixture.active()
        assertEquals("both settled and hidden-session approval alerts should be active", 2, active.size)
        val manager = app.getSystemService(NotificationManager::class.java)
        val shown = manager.activeNotifications.single { it.tag.endsWith("approval-$aid") }.notification
        assertEquals(PushNotifications.NEEDS_YOU, shown.channelId)
        assertEquals("Mina asks · Lab", shown.extras.getString(Notification.EXTRA_TITLE))
        assertEquals("Needs your reply · Bash", shown.extras.getString(Notification.EXTRA_TEXT))
        val intent = org.robolectric.Shadows.shadowOf(shown.contentIntent).savedIntent
        assertEquals("orbit://account/waiting", intent.dataString)
        assertEquals(lab, intent.getStringExtra(io.orbitd.android.EXTRA_ACCOUNT))
        // Sync & reconcile while still waiting keep it.
        assertTrue(fixture.push.receive(fixture.sync("sync-hidden-waiting")))
        assertTrue(fixture.push.reconcile())
        assertEquals(2, fixture.active().size)
        // Answered: removed while finished alert stays.
        fixture.waitingApprovalsJson = "[]"
        assertTrue(fixture.push.receive(fixture.sync("sync-hidden-answered")))
        assertEquals(listOf("finished"), fixture.active().map { it.payload.kind })
    }

    private inner class Fixture {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val credentials = object : CredentialStore {
            var value: StoredSession? = null
            override suspend fun load() = value
            override suspend fun save(session: StoredSession) { value = session }
            override suspend fun clear() { value = null }
        }
        val requests = CopyOnWriteArrayList<ApiRequest>()
        /** The account stream: it opens and carries what [emit] sends. */
        private val frames = Channel<String>(Channel.UNLIMITED)
        private val events = object : EventTransport {
            override suspend fun stream(request: HttpRequest, onOpen: suspend () -> Unit, onFrame: suspend (SseFrame) -> Unit) {
                onOpen()
                if (request.api.path == listOf("events")) for (frame in frames) onFrame(SseFrame(frame, null, null))
                awaitCancellation()
            }
        }
        fun emit(json: String) { frames.trySend(json) }
        /** Until no request has been made for a second and a half: what was asked has been answered. */
        suspend fun quiet() = withTimeout(30_000) {
            var seen = -1
            while (seen != requests.size) { seen = requests.size; delay(1_500) }
        }
        var pending = true
        /** The Open list no longer holds the session (answered elsewhere), though its approval record still says PENDING. */
        var leftOpen = false
        /** GET /sessions/$sid returns 404 (session became hidden from this member). */
        var sessionHidden = false
        /** Response body for GET /account/approvals. */
        var waitingApprovalsJson = "[]"
        /** The owner request an `owner-request` push names, as its read says it stands. */
        var ownerRequestState = "PENDING"
        var unavailable = false
        var denied = false
        var available = true
        val source = object : PushTokenSource {
            override val available get() = this@Fixture.available
            override fun requestToken(receive: (String) -> Unit) = Unit
        }
        var session = makeSession()
        var realtime = RealtimeStore(session, scope)
        var push = PushController(app, session, realtime, scope, source)
        suspend fun signIn() {
            session.login(ServerAddress.parse("https://fixture.example"), "fixture@example.test", "password")
            push.registration.updateToken(listOf("controlled", "push", "token").joinToString("-"))
            check(push.registration.activeBinding() != null)
        }
        fun restart() {
            realtime.close()
            session = makeSession(); realtime = RealtimeStore(session, scope)
            push = PushController(app, session, realtime, scope, source)
        }
        fun active() = push.notifications.active()
        fun close() { push.notifications.clear(); realtime.close(); scope.cancel() }
        fun data(kind: String = "approval", sessionId: String = sid, account: String? = null): Map<String, String> = envelope("alert", buildJsonObject {
            put("kind", kind); put("title", "Controlled approval"); put("body", "Needs your reply · Bash"); put("sessionID", sessionId)
            account?.let { put("accountID", it); put("accountName", "Lab") }
        }, "$kind-$sessionId")
        fun hiddenApproval(approvalId: String = aid, account: String? = null): Map<String, String> = envelope("alert", buildJsonObject {
            put("kind", "approval")
            put("title", if (account != null) "Mina asks · Lab" else "Mina asks")
            put("body", "Needs your reply · Bash")
            put("approvalID", approvalId)
            put("badge", 1)
            account?.let { put("accountID", it); put("accountName", "Lab") }
        }, "approval-$approvalId")
        fun ownerRequest(): Map<String, String> = envelope("alert", buildJsonObject {
            put("kind", "owner-request"); put("title", "Key needed"); put("body", "Staging Stripe key"); put("sessionID", sid)
            put("ownerRequestID", ownerRequestId); put("ownerRequestKind", "SECRET"); put("category", "ORBIT_OWNER_REQUEST_SECRET")
        }, "owner-request-$ownerRequestId")
        fun sync(key: String = "badge-sync") = envelope("sync", buildJsonObject { put("badge", 0); put("clearSessions", JsonArray(listOf(JsonPrimitive(sid)))) }, key)
        private fun envelope(type: String, payload: JsonObject, key: String) = mapOf("version" to "1", "type" to type,
            "registrationKey" to push.registration.activeBinding()!!.registrationKey, "eventId" to UUID.randomUUID().toString(),
            "notificationKey" to key, "sentAt" to "2026-10-04T00:00:00.000Z", "payload" to payload.toString())
        private fun makeSession() = AuthSession(HttpTransport { request ->
            val path = request.api.path
            requests.add(request.api)
            val body = when {
                path == listOf("auth", "login") -> """{"accessToken":"test-access","refreshToken":"test-refresh","user":{"id":"u1","email":"fixture@example.test","name":"Fixture"}}"""
                path == listOf("push", "register") -> """{"ok":true,"registrationKey":"${UUID.randomUUID()}"}"""
                path.firstOrNull() in setOf("push", "auth") -> "{}"
                unavailable -> return@HttpTransport ApiResponse(503, "{}".encodeToByteArray())
                denied -> return@HttpTransport ApiResponse(403, "{}".encodeToByteArray())
                path == listOf("sessions") -> if (pending && !leftOpen) """[{"id":"$sid","status":"RUNNING","lifecycleState":"OPEN","pendingApprovals":1}]""" else "[]"
                path == listOf("account", "approvals") -> waitingApprovalsJson
                path == listOf("sessions", sid, "approvals") -> if (sessionHidden) return@HttpTransport ApiResponse(404, "{}".encodeToByteArray()) else if (pending) """[{"id":"1","status":"PENDING"}]""" else "[]"
                path == listOf("sessions", sid) -> if (sessionHidden) return@HttpTransport ApiResponse(404, "{}".encodeToByteArray()) else """{"id":"$sid","status":"RUNNING","lifecycleState":"OPEN"}"""
                path == listOf("sessions", settled) -> """{"id":"$settled","status":"SUCCEEDED","lifecycleState":"OPEN"}"""
                path == listOf("users", "me") -> """{"id":"u1","preferences":{}}"""
                path == listOf("owner-requests", ownerRequestId) -> """{"id":"$ownerRequestId","kind":"SECRET","state":"$ownerRequestState","title":"Staging Stripe key","createdAt":"2026-10-04T00:00:00.000Z"}"""
                else -> "[]"
            }
            ApiResponse(200, body.encodeToByteArray())
        }, credentials, object : InstanceStore {
            override suspend fun load(): String? = null
            override suspend fun save(server: String) = Unit
        }, object : SessionDataStore {
            override suspend fun read(account: AccountKey, kind: DataKind, key: String): ByteArray? = null
            override suspend fun write(account: AccountKey, kind: DataKind, key: String, bytes: ByteArray) = Unit
            override suspend fun clearAll() = Unit
        }, "test", eventTransport = events)
    }
    companion object {
        private const val sid = "019a0000-0000-7000-8000-000000000002"
        private const val settled = "019a0000-0000-7000-8000-000000000003"
        private const val ownerRequestId = "019a0000-0000-7000-8000-000000000004"
        private const val aid = "019a0000-0000-7000-8000-000000000005"
    }
}

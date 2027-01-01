package io.orbitd.android.schedule

import androidx.activity.compose.setContent
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.auth.*
import io.orbitd.android.core.net.OkHttpTransport
import io.orbitd.android.core.net.ServerAddress
import io.orbitd.android.core.schedule.ConditionWaitingItem
import io.orbitd.android.core.schedule.ScheduleWaitingItem
import io.orbitd.android.core.teams.AccountRole
import io.orbitd.android.teams.LocalAccounts
import io.orbitd.android.teams.accountsAs
import io.orbitd.android.ui.OrbitTheme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Pausing and resuming a schedule need a MEMBER of the team (apiserver auth/team-role-cases.ts): a viewer reads that it is paused, held or
 * failing and is offered neither, in the row's menu, on the schedule's sheet and on its Waiting on you cards, where a member and
 * somebody in their own account are. The production page over a loopback server. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h1400dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ViewerScheduleTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    @Volatile private var state = "ACTIVE"

    private fun schedule() = """{"id":"s1","title":"Nightly check","intent":"Check it every morning","rule":{"kind":"DAILY","time":"09:07"},
        "timezone":"UTC","workspaceId":"w","workspaceName":"tea-cli","accessLevel":"CHECK_ONLY","state":"$state","revision":2,
        "nextDueAt":"2099-01-01T09:07:00.000Z","lastRun":{"id":"r1","scheduleId":"s1","plannedAt":"2026-11-25T09:07:00.000Z",
        "state":"NO_CHANGE","sessionId":"run-session"}}"""

    private val server = MockWebServer().apply {
        dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                fun json(body: String) = MockResponse().setHeader("Content-Type", "application/json").setBody(body)
                return when (request.requestUrl!!.encodedPath) {
                    "/api/auth/login" -> json("""{"accessToken":"a","refreshToken":"r","user":{"id":"u","email":"u@example.test","name":"U"}}""")
                    "/api/schedules" -> json("""{"schedules":[${schedule()}],"runs":[]}""")
                    "/api/schedules/drafts" -> json("""{"drafts":[]}""")
                    "/api/schedules/s1" -> json("""{"schedule":${schedule()},"recentRuns":[],"findings":[],"history":[],"pendingCards":[]}""")
                    "/api/conditions/c1" -> json("""{"id":"c1","workspaceId":"w","text":"Root disk below 5%","unit":"%","state":"UNKNOWN",
                        "probe":{"command":"df","timeoutSeconds":20},"compare":{"op":"LT","value":5},"intervalSeconds":300,"samples":[],"events":[],
                        "scheduleId":"s1"}""")
                    else -> MockResponse().setResponseCode(404).setBody("{}")
                }
            }
        }
        start()
    }

    private val auth = AuthSession(OkHttpTransport(), object : CredentialStore {
        private var saved: StoredSession? = null
        override suspend fun load() = saved
        override suspend fun save(session: StoredSession) { saved = session }
        override suspend fun clear() { saved = null }
    }, object : InstanceStore {
        override suspend fun load(): String? = null
        override suspend fun save(server: String) {}
    }, object : SessionDataStore {
        override suspend fun read(account: AccountKey, kind: DataKind, key: String): ByteArray? = null
        override suspend fun write(account: AccountKey, kind: DataKind, key: String, bytes: ByteArray) {}
        override suspend fun clearAll() {}
    }, "test", allowLoopbackHttp = true)
    private lateinit var store: ScheduledStore

    @Before fun setUp() {
        val handle = runBlocking {
            auth.login(ServerAddress.parse(server.url("/").toString(), allowLoopbackHttp = true), "u@example.test", "fixture-password")
        }
        store = ScheduledStore(auth, handle, scope)
    }

    @After fun tearDown() { scope.cancel(); runBlocking { auth.logout() }; server.shutdown() }

    /** The page as each reader sees it, null being somebody in their own account. */
    private fun forEachReader(waiting: List<ScheduleWaitingItem> = emptyList(), conditions: List<ConditionWaitingItem> = emptyList(),
        check: (who: String, mayWork: Boolean) -> Unit) {
        for (role in listOf(null, AccountRole.OWNER, AccountRole.ADMIN, AccountRole.MEMBER, AccountRole.VIEWER)) {
            compose.runOnUiThread { compose.activity.setContent {
                CompositionLocalProvider(LocalAccounts provides accountsAs(role)) { OrbitTheme(darkTheme = false) {
                    ScheduledPage(store, listOf("w" to "tea-cli"), "w", null, openSession = {}, openRun = {}, change = {},
                        waiting = waiting, conditionWaiting = conditions)
                } }
            } }
            waitFor(hasTestTag("schedule-row"))
            check(role?.name ?: "own account", role != AccountRole.VIEWER)
            // The next reader starts from a page of their own.
            compose.runOnUiThread { store.inspect(null); compose.activity.setContent {} }
            compose.waitForIdle()
        }
    }
    private fun count(matcher: SemanticsMatcher) = compose.onAllNodes(matcher, useUnmergedTree = true).fetchSemanticsNodes().size
    private fun waitFor(matcher: SemanticsMatcher) = compose.waitUntil(10_000) { count(matcher) > 0 }
    private fun offers(who: String, tag: String, offered: Boolean) = assertEquals("$who: $tag", if (offered) 1 else 0, count(hasTestTag(tag)))

    @Test fun theRowsMenuOffersPauseOrResume() {
        for (now in listOf("ACTIVE", "PAUSED", "HELD")) {
            state = now
            runBlocking { store.loadNow() }
            forEachReader { who, mayWork ->
                compose.onNodeWithTag("schedule-row").performTouchInput { longClick() }
                waitFor(hasTestTag("schedule-menu-rename"))
                offers("$now, $who", "schedule-menu-toggle", mayWork)
            }
        }
    }

    @Test fun theSchedulesSheetOffersPauseOrResume() {
        for ((now, door) in listOf("ACTIVE" to "Pause", "PAUSED" to "Resume", "HELD" to "Resume")) {
            state = now
            runBlocking { store.loadNow() }
            forEachReader { who, mayWork ->
                compose.onNodeWithTag("schedule-row").performClick()
                waitFor(hasTestTag("schedule-door-Change…"))
                compose.waitUntil(10_000) { store.state.value.run { schedule("s1")?.state == now && detail("s1")?.schedule?.state == now } }
                compose.waitForIdle()
                offers("$now, $who", "schedule-door-$door", mayWork)
            }
        }
    }

    @Test fun theWaitingCardsOfferPauseAndResume() = forEachReader(
        listOf(ScheduleWaitingItem(id = "o1", kind = "SCHEDULE_FAILED", scheduleId = "s1"),
            ScheduleWaitingItem(id = "o2", kind = "SCHEDULE_HELD", scheduleId = "s1")),
        listOf(ConditionWaitingItem(id = "o3", kind = "CONDITION_UNKNOWN", title = "Can't read: Root disk below 5%", conditionId = "c1"))) { who, mayWork ->
        waitFor(hasTestTag("condition-waiting-Look into it"))
        // The condition's schedule is known once it has been read.
        compose.waitUntil(10_000) { store.state.value.condition("c1")?.scheduleId == "s1" }
        compose.waitForIdle()
        offers(who, "schedule-waiting-Open run", true)
        offers(who, "schedule-waiting-Pause schedule", mayWork)
        offers(who, "schedule-waiting-Open schedule", true)
        offers(who, "schedule-waiting-Resume", mayWork)
        offers(who, "condition-waiting-Pause", mayWork)
    }
}

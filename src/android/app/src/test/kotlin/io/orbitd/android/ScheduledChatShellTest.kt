package io.orbitd.android

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.navigation.ObjectId
import java.io.File
import java.time.Instant
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TestWatcher
import org.junit.runner.Description
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** The Scheduled chat's routes over NavShell's account: sample data with neutral names only (Alpha, dev-box, laptop). */
internal object ScheduledChatFake {
    val posts = CopyOnWriteArrayList<Pair<String, JsonObject?>>()
    /** The chat the account has open (`GET /schedules/chat`), or none. */
    @Volatile var hasChat = true
    @Volatile var assistant = "Moved the nightly check to 02:00."
    @Volatile var needsYou = 0

    fun reset() { posts.clear(); hasChat = true; assistant = "Moved the nightly check to 02:00."; needsYou = 0 }

    private fun ok(body: String) = ApiResponse(200, body.encodeToByteArray())
    private fun ago(minutes: Long) = Instant.now().minusSeconds(minutes * 60).toString()
    private fun schedule(id: String, title: String, state: String, time: String) = """{"id":"$id","title":"$title","intent":"$title","prompt":"$title",
        "timezone":"UTC","workspaceId":"${NavShell.ALPHA}","workspaceName":"Alpha","accessLevel":"CHECK_ONLY","runsPerWeek":7,"state":"$state","revision":2,
        "consecutiveFailures":0,"nextDueAt":"${Instant.now().plusSeconds(7200)}","rule":{"kind":"DAILY","time":"$time"},"createdAt":"${ago(60 * 24)}"}"""

    val list get() = """{"schedules":[${schedule("s-dev", "Dev-box nightly check", "ACTIVE", "02:00")},${schedule("s-laptop", "Laptop sync", "PAUSED", "09:00")},
        ${schedule("s-old", "Old export", "ENDED", "05:00")}],"runs":[],"waitingTasks":[]}"""

    private val record get() = """{"scheduleId":"s-dev","title":"Dev-box nightly check","revision":2,"changedBy":"USER","sessionId":"${NavShell.SESSION}",
        "before":{"rule":{"kind":"DAILY","time":"03:00"}},"after":{"rule":{"kind":"DAILY","time":"02:00"}},"askedText":"Move the nightly check to 02:00",
        "createdAt":"${ago(8)}","undo":{"path":"/api/schedules/s-dev/undo","body":{"revision":2}}}"""

    private val events get() = """[{"type":"user","seq":1,"turnId":"t-1","ts":"${ago(10)}","payload":{"text":"Move the nightly check to 02:00 and show me the laptop one"}},
        {"type":"assistant","seq":2,"turnId":"t-1","ts":"${ago(9)}","payload":{"text":${JsonPrimitive(assistant)}}}]"""

    /** The marker the server projects for [record]: after the agent's reply. */
    private val markers get() = """[{"id":"schedule_record:s-dev:2","kind":"schedule_record","refId":"s-dev:2","at":"${ago(8)}","afterSeq":2}]"""

    private val opening = """{"counts":{"total":2,"active":1,"paused":1,"held":0,"failing":0},"next":null,
        "summary":"You have 2 scheduled tasks: 1 active, 1 paused, none failing.","nextText":"Next: Dev-box nightly check, today at 02:00 on Alpha.",
        "examplesLead":"Ask about them, or tell me what to change. For example:",
        "examples":["Pause everything on my laptop until Monday","Why did the last run take so long?","Every weekday at 09:00, check a changelog and tell me what's new"],
        "closing":"Moving a time applies at once, and you can undo it."}"""

    fun answer(api: ApiRequest): ApiResponse? {
        val p = api.path
        val body = api.body?.let { Wire.json.parseToJsonElement(it.decodeToString()) as? JsonObject }
        val method = api.method.name
        if (method == "POST") posts += p.joinToString("/") to body
        return when {
            p == listOf("schedules") -> ok(list)
            p == listOf("schedules", "drafts") -> ok("""{"drafts":[]}""")
            p == listOf("owner-requests") -> ok("""{"requests":[]}""")
            p == listOf("schedules", "chat") && method == "GET" ->
                ok("""{"sessionId":${if (hasChat) "\"${NavShell.SESSION}\"" else "null"},"opening":$opening}""")
            p == listOf("schedules", "chat") -> { hasChat = true; ok("""{"sessionId":"${NavShell.SESSION}","created":true}""") }
            p.size == 2 && p[0] == "schedules" && method == "GET" -> {
                val (title, state, time) = when (p[1]) { "s-dev" -> Triple("Dev-box nightly check", "ACTIVE", "02:00"); else -> Triple("Laptop sync", "PAUSED", "09:00") }
                ok("""{"schedule":${schedule(p[1], title, state, time)},"recentRuns":[]}""")
            }
            p.size == 3 && p[0] == "schedules" && p[2] == "run" -> ok("""{"run":{"id":"run-1","scheduleId":"${p[1]}","plannedAt":"${Instant.now()}","state":"RUNNING","sessionId":"${NavShell.RUN}"}}""")
            p.size == 3 && p[0] == "schedules" && p[2] == "undo" -> ok("""{"outcome":"APPLIED"}""")
            p.size == 3 && p[0] == "sessions" && p[2] == "schedule-cards" && ObjectId.same(p[1], NavShell.SESSION) ->
                ok("""{"run":null,"cards":[],"records":[$record]}""")
            p.size == 3 && p[0] == "sessions" && p[2] == "page" && ObjectId.same(p[1], NavShell.SESSION) -> ok("""{"events":$events,"hasMore":false,"lastSeq":2,"latestSeq":2,"markers":$markers}""")
            p.size == 4 && p[0] == "sessions" && p[2] == "events" && ObjectId.same(p[1], NavShell.SESSION) -> ok("""{"events":$events,"hasMore":false,"markers":$markers}""")
            p == listOf("sessions") && api.query.toMap()["view"] == "open" && "scheduled" !in api.query.toMap() ->
                ok("[" + (if (hasChat) listOf(NavShell.row(NavShell.SESSION, "Move the nightly check", at = ago(9), pending = needsYou,
                    fields = ""","chatOrigin":"SCHEDULE_CHAT"""")) else emptyList()).joinToString(",") + "]")
            else -> null
        }
    }
}

/**
 * The Scheduled chat on Android (docs/scheduled-chat-design.md §6, following iOS): the toolbar action, the bottom sheet over the page, a change
 * line with Undo, the Run now card (and when it is not drawn), a schedule's name opening its own sheet with ‹ Chat, and the first message
 * through `POST /schedules/chat`. With ORBIT_SCHEDULED_CHAT_SHOTS set, each state is also drawn to a PNG for the side-by-side with iOS.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = NavShellApplication::class, qualifiers = "w411dp-h891dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class ScheduledChatShellTest {
    @get:Rule(order = 0)
    val mainDispatcher = object : TestWatcher() {
        override fun starting(description: Description) { Dispatchers.setMain(UnconfinedTestDispatcher()) }
        override fun finished(description: Description) { Dispatchers.resetMain() }
    }
    @get:Rule(order = 1) val compose = createAndroidComposeRule<MainActivity>()

    private val shots: File? by lazy { System.getenv("ORBIT_SCHEDULED_CHAT_SHOTS")?.let { File(it).also { dir -> dir.mkdirs() } } }

    @Before fun start() {
        NavShell.reset(); ScheduledChatFake.reset()
        NavShell.routes = ScheduledChatFake::answer
    }

    @Test fun theToolbarActionOpensTheChatAsABottomSheetOverTheStillScrollablePage() {
        openScheduled()
        await { exists("scheduled-chat-button") }
        compose.onNodeWithContentDescription("Agent").assertExists()
        shot("01-page-with-chat-action")
        compose.onNodeWithTag("scheduled-chat-button").performClick()
        await { exists("chat-sheet-half") }
        compose.onNodeWithTag("chat-title").assertTextContains("Move the nightly check")
        // Non-modal: the list behind is still there.
        compose.onNodeWithTag("scheduled-page").assertExists()
        compose.onNodeWithTag("chat-close").performClick()
        await { !exists("chat-sheet-half") }
    }

    @Test fun aChangeLineCarriesUndoAndThePressGoesToTheSchedulesDoor() {
        openChat()
        await { exists("schedule-record-line") }
        compose.onNode(hasText("Changed Dev-box nightly check", substring = true) and hasAnyAncestor(hasTestTag("schedule-record-line")), useUnmergedTree = true).assertExists()
        shot("02-chat-change-line")
        compose.onNodeWithTag("schedule-record-undo-2", useUnmergedTree = true).performScrollTo().performClick()
        await { ScheduledChatFake.posts.any { it.first == "schedules/s-dev/undo" } }
        assertEquals(2, ScheduledChatFake.posts.first { it.first == "schedules/s-dev/undo" }.second!!["revision"]!!.jsonPrimitive.int)
    }

    @Test fun anOfferedRunNowIsACardInThePlaceOfTheLinkAndItsPressIsTheOwnersDoor() {
        ScheduledChatFake.assistant = "The nightly check is ready.\n\n[Run now](orbit-run-now:s-dev)"
        openChat()
        await { exists("scheduled-run-now") }
        compose.onNode(hasText("Dev-box nightly check") and hasAnyAncestor(hasTestTag("scheduled-run-now")), useUnmergedTree = true).assertExists()
        assertTrue("the link text reads once: the card stands in its place", compose.onAllNodesWithText("[Run now]", substring = true, useUnmergedTree = true)
            .fetchSemanticsNodes().isEmpty())
        shot("03-chat-run-now-card")
        compose.onNodeWithTag("scheduled-run-now-button", useUnmergedTree = true).performScrollTo().performClick()
        await { exists("scheduled-run-now-started") }
        assertTrue("the press goes through the owner's door", ScheduledChatFake.posts.any { it.first == "schedules/s-dev/run" })
        compose.onNodeWithText("Started", substring = true, useUnmergedTree = true).assertExists()
        compose.onNodeWithText("open run", useUnmergedTree = true).assertExists()
        shot("04-chat-run-now-started")
    }

    @Test fun noCardIsDrawnForAScheduleTheListDoesNotHoldOrOneThatEnded() {
        ScheduledChatFake.assistant = "Which one?\n\n[Run now](orbit-run-now:s-nowhere)\n\n[Run now](orbit-run-now:s-old)"
        openChat()
        await { shows("Which one?") }
        // Give the page's own reads time to land: a card would be there by now.
        compose.waitForIdle()
        compose.onAllNodesWithTag("scheduled-run-now", useUnmergedTree = true).assertCountEquals(0)
    }

    @Test fun aNameOpensThatSchedulesSheetWithBackToTheChat() {
        openChat()
        await { exists("schedule-record-line") }
        compose.onNode(hasText("Open") and hasAnyAncestor(hasTestTag("schedule-record-line")), useUnmergedTree = true).performScrollTo().performClick()
        await { exists("schedule-detail-panel") }
        // The chat folded away; the schedule's own sheet has ‹ Chat at its head, in place of Close.
        assertFalse(exists("chat-sheet-half"))
        compose.onNodeWithTag("schedule-detail-back-to-chat", useUnmergedTree = true).assertExists()
        assertTrue(compose.onAllNodes(hasText("Dev-box nightly check") and hasAnyAncestor(hasTestTag("schedule-detail-panel")), useUnmergedTree = true)
            .fetchSemanticsNodes().isNotEmpty())
        shot("05-schedule-sheet-back-to-chat")
        compose.onNodeWithTag("schedule-detail-back-to-chat", useUnmergedTree = true).performClick()
        await { exists("chat-sheet-half") }
        assertFalse(exists("schedule-detail-panel"))
        compose.onNodeWithTag("chat-title").assertTextContains("Move the nightly check")
    }

    @Test fun aNewChatShowsOrbitsOpeningAndTheFirstMessageOpensItThroughTheSchedulesDoor() {
        ScheduledChatFake.hasChat = false
        openScheduled()
        await { exists("scheduled-chat-button") }
        compose.onNodeWithTag("scheduled-chat-button").performClick()
        await { exists("chat-sheet-half") }
        compose.onNodeWithTag("chat-title").assertTextContains("New chat")
        await { shows("You have 2 scheduled tasks: 1 active, 1 paused, none failing.") }
        compose.onNodeWithText("Next: Dev-box nightly check, today at 02:00 on Alpha.", substring = true).assertExists()
        compose.onAllNodesWithTag("chat-example").assertCountEquals(3)
        await { shows("Alpha") }
        shot("06-new-chat-opening")
        compose.onAllNodesWithTag("chat-example")[0].performClick()
        await { compose.onAllNodes(hasTestTag("composer-send") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("composer-send").performClick()
        val until = System.currentTimeMillis() + 60_000
        while (ScheduledChatFake.posts.none { it.first == "schedules/chat" } && System.currentTimeMillis() < until) {
            org.robolectric.shadows.ShadowLooper.idleMainLooper(); Thread.sleep(50)
        }
        val sent = ScheduledChatFake.posts.first { it.first == "schedules/chat" }.second!!
        assertEquals("Pause everything on my laptop until Monday", sent["text"]!!.jsonPrimitive.content)
        assertEquals(NavShell.ALPHA, sent["workspaceId"]!!.jsonPrimitive.content)
        await { compose.onAllNodesWithTag("chat-title").fetchSemanticsNodes().isNotEmpty() && exists("schedule-record-line") }
    }

    @Test fun aCardWaitingInTheChatCountsOnTheToolbarAction() {
        ScheduledChatFake.needsYou = 2
        openScheduled()
        await { exists("scheduled-chat-count") }
        compose.onNodeWithContentDescription("Agent, 2 waiting").assertExists()
        shot("07-page-with-count")
    }

    private fun openChat() {
        openScheduled()
        await { exists("scheduled-chat-button") }
        compose.onNodeWithTag("scheduled-chat-button").performClick()
        await { exists("chat-sheet-half") }
    }

    private fun exists(tag: String) = compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
    private fun shows(text: String) = compose.onAllNodesWithText(text, substring = true, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
    private fun drawerRow(text: String) = hasText(text) and SemanticsMatcher.expectValue(SemanticsProperties.Role, Role.Tab)
    private fun openScheduled() {
        signIn()
        compose.onNodeWithContentDescription("Open navigation").performClick()
        compose.waitForIdle()
        await { compose.onAllNodes(drawerRow("Scheduled")).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(drawerRow("Scheduled")).performClick()
        await { exists("scheduled-page") }
    }
    private fun app() = compose.activity.application as OrbitApplication
    private fun signIn() {
        compose.waitUntil(60_000) { app().session.state.value is AuthState.SignedOut }
        app().realtime.setNetwork(true, "fixture")
        runBlocking { NavShell.signIn(app().session) }
        compose.waitUntil(60_000) { app().session.state.value is AuthState.SignedIn && app().realtime.state.value.directoryFresh }
    }
    private fun await(condition: () -> Boolean) = compose.waitUntil(60_000, condition)

    private fun shot(name: String) {
        val dir = shots ?: return
        compose.waitForIdle()
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        view.draw(canvas)
        // A modal sheet is a window of its own: drawn over the page it opened on.
        org.robolectric.shadows.ShadowDialog.getLatestDialog()?.window?.decorView?.takeIf { it.width > 0 }?.let { sheet ->
            val at = IntArray(2).also(sheet::getLocationOnScreen)
            canvas.save(); canvas.translate(at[0].toFloat(), at[1].toFloat()); sheet.draw(canvas); canvas.restore()
        }
        File(dir, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }
}

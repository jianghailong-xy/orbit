package io.orbitd.android.increments

import androidx.compose.ui.test.*
import io.orbitd.android.navigation.ObjectId
import okhttp3.mockwebserver.MockResponse
import org.junit.Test

/**
 * The Scheduled page's chat on the emulator (docs/scheduled-chat-design.md §6, board docs/mocks/scheduled-chat/01-board-4.png), against a
 * fixture with neutral sample data (workspace Alpha, schedules "Dev-box nightly check" and "Laptop sync"): the toolbar action, the half
 * and full sheet with a change line + Undo and the Run now card, a schedule's sheet opened from Open with ‹ Chat back, and a new chat's
 * opening with Runs in. Each step leaves a screenshot under files/a15c/ScheduledChatDeviceTest/<test>.
 */
class ScheduledChatDeviceTest : IncrementDeviceTest() {
    private val chat = "34A1SchedChatSession01"
    private val dev = "34A1SchedDevNightly001"
    private val laptop = "34A1SchedLaptopSync001"
    override val ids get() = listOf(chat, dev, laptop, workspace, runner)
    private var hasChat = true

    private fun schedule(id: String, title: String, state: String, time: String) = """{"id":"$id","title":"$title","intent":"$title","prompt":"$title",
        "rule":{"kind":"DAILY","time":"$time"},"timezone":"UTC","workspaceId":"$workspace","workspaceName":"Alpha","accessLevel":"CHECK_ONLY","runsPerWeek":7,
        "envelope":{"workspaceId":"$workspace","accessLevel":"CHECK_ONLY","runsPerWeek":7},"state":"$state","revision":2,"consecutiveFailures":0,
        "nextDueAt":"${java.time.Instant.now().plusSeconds(7200)}","createdAt":"${ago(6000)}"}"""

    private fun list() = """{"schedules":[${schedule(dev, "Dev-box nightly check", "ACTIVE", "02:00")},${schedule(laptop, "Laptop sync", "PAUSED", "09:00")}],
        "runs":[],"waitingTasks":[]}"""

    private fun chatDetail() = """{"id":"$chat","title":"Move the nightly check","status":"AWAITING_INPUT","runState":"AWAITING_INPUT","lifecycleState":"OPEN",
        "provider":"claude","engine":"claude","model":"claude-sonnet","assignedRunnerId":"$runner","agentId":"$workspace","chatOrigin":"SCHEDULE_CHAT",
        "agent":{"id":"$workspace","name":"Alpha"},"createdAt":"${ago(10)}","lastTurnAt":"${ago(2)}","pendingApprovals":0,
        "capabilities":{"canSend":true,"canComplete":true},"tags":[]}"""

    private fun events() = listOf(
        event(1, "user", """{"text":"Move the nightly check to 02:00, then let me run it once."}""", ago(6), "t-1"),
        event(2, "assistant", """{"text":"Done: the nightly check now runs at 02:00.\n\n[Run now](orbit-run-now:$dev)"}""", ago(5), "t-1"),
        event(3, "turn_end", """{"subtype":"success"}""", ago(5), "t-1"),
    )

    private fun cards() = """{"run":null,"cards":[],"records":[{"scheduleId":"$dev","title":"Dev-box nightly check","revision":2,"changedBy":"USER",
        "sessionId":"$chat","before":{"rule":{"kind":"DAILY","time":"03:00"}},"after":{"rule":{"kind":"DAILY","time":"02:00"}},
        "createdAt":"${ago(5)}","undo":{"path":"/schedules/$dev/undo","body":{"revision":2}}}]}"""

    private val opening = """{"counts":{"total":2,"active":1,"paused":1,"held":0,"failing":0},"next":null,
        "summary":"You have 2 scheduled tasks: 1 active, 1 paused, none failing.","nextText":"Next: Dev-box nightly check, today at 02:00 on Alpha.",
        "examplesLead":"Ask about them, or tell me what to change. For example:",
        "examples":["Pause everything on my laptop until Monday","Why did the last run take so long?","Every weekday at 09:00, check a changelog and tell me what's new"],
        "closing":"Moving a time applies at once, and you can undo it."}"""

    override fun sessions(view: String, project: String?) = if (view == "open" && hasChat) "[${chatDetail()}]" else "[]"

    override fun answer(req: Req): MockResponse? = when {
        req.path == "schedules" && req.method == "GET" -> json(list())
        req.path == "schedules/drafts" -> json("""{"drafts":[]}""")
        req.path == "schedules/chat" && req.method == "GET" -> json("""{"sessionId":${if (hasChat) "\"$chat\"" else "null"},"opening":$opening}""")
        req.parts.size == 2 && req.parts[0] == "schedules" && req.method == "GET" -> json("""{"schedule":${schedule(req.parts[1], "Dev-box nightly check", "ACTIVE", "02:00")},"recentRuns":[]}""")
        req.path == "owner-requests" -> json("""{"requests":[]}""")
        req.path == "sessions/$chat/schedule-cards" -> json(cards())
        req.path == "sessions/$chat" && req.method == "GET" -> json(chatDetail())
        req.path == "sessions/$chat/events/page" -> json(page(events()))
        req.path.endsWith("/schedule-cards") -> json("""{"run":null,"cards":[],"records":[]}""")
        else -> null
    }

    private fun openScheduled() {
        signIn()
        compose.onNodeWithContentDescription("Open navigation").performClick()
        awaitTag("drawer:scheduled")
        compose.onNodeWithTag("drawer:scheduled").performClick()
        await("the page") { exists(hasTestTag("scheduled-page")) && exists(hasText("Dev-box nightly check"), unmerged = true) }
        awaitTag("scheduled-chat-button")
    }

    private fun openChat() {
        openScheduled()
        compose.onNodeWithTag("scheduled-chat-button").performClick()
        awaitTag("chat-sheet-half")
        awaitTag("scheduled-run-now")
        awaitTag("schedule-record-line")
    }

    @Test fun theSheetWithItsChangeLineAndRunNow() = journey {
        openScheduled()
        capture("1-toolbar-action")
        compose.onNodeWithTag("scheduled-chat-button").performClick()
        awaitTag("chat-sheet-half")
        awaitTag("scheduled-run-now")
        awaitTag("schedule-record-line")
        verify("the link's text reads once: the card stands in its place", !exists(hasText("[Run now]", substring = true), unmerged = true))
        verify("Undo is on the change line", exists(hasTestTag("schedule-record-undo-2"), unmerged = true))
        capture("2-sheet-half")
        compose.onNodeWithTag("chat-sheet-handle").performClick()
        awaitTag("chat-sheet-full")
        capture("3-sheet-full")
    }

    @Test fun aScheduleOpenedFromTheChatGoesBackToIt() = journey {
        openChat()
        compose.onAllNodes(hasText("Open") and hasAnyAncestor(hasTestTag("schedule-record-line")), useUnmergedTree = true).onFirst().performClick()
        awaitTag("schedule-detail-panel")
        awaitTag("schedule-detail-back-to-chat")
        capture("4-schedule-sheet-back-to-chat")
        compose.onNodeWithTag("schedule-detail-back-to-chat", useUnmergedTree = true).performClick()
        awaitTag("chat-sheet-half")
        verify("the chat is back", exists(hasTestTag("chat-title"), unmerged = true))
    }

    @Test fun aNewChatShowsOrbitsOpeningWithRunsIn() = journey {
        hasChat = false
        openScheduled()
        compose.onNodeWithTag("scheduled-chat-button").performClick()
        awaitTag("chat-sheet-half")
        awaitText("You have 2 scheduled tasks", substring = true)
        verify("Runs in", exists(hasText("Runs in"), unmerged = true))
        capture("5-new-chat-opening")
    }
}

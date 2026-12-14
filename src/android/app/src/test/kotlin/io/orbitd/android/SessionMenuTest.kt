package io.orbitd.android

import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.net.Uri
import android.view.View
import android.view.WindowManager
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.core.auth.AuthState
import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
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

/** A05-3 (iOS d2858a5e8): the session page's ⋯ in the bar replaces its Share button — Share… / Copy Link; Rename… /
 * Pin / Move… / Tags…; Open Task or Open Project for a session one of them runs; Complete Session or Move to Open; Move
 * to Trash. A trashed session offers only Move to Open and, asked first, Delete Permanently; what would stop a live run
 * says so. Settings (docs/mocks/session-settings ⑤) follows Tags…, and comes first in a trashed session's; it took in what
 * Android's own Session details showed, and that item is gone. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = NavShellApplication::class, qualifiers = "w411dp-h891dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
class SessionMenuTest {
    @get:Rule(order = 0)
    val mainDispatcher = object : TestWatcher() {
        override fun starting(description: Description) { Dispatchers.setMain(UnconfinedTestDispatcher()) }
        override fun finished(description: Description) { Dispatchers.resetMain() }
    }
    @get:Rule(order = 1)
    val compose = createAndroidComposeRule<MainActivity>()

    @Before fun start() { NavShell.reset(); io.orbitd.android.directory.CompleteAsk.dismiss() }

    @Test fun aTasksOpenSessionOffersIosItemsInIosOrder() {
        NavShell.ended = setOf(NavShell.SESSION)
        signIn(); open("orbit-session:${NavShell.SESSION}")
        menu()
        assertEquals(listOf("Share…", "Copy Link", "Find in session", "Rename…", "Pin", "Move…", "Tags…", "Settings", "Open Task", "Complete Session",
            "Move to Trash"), items())
        assertTrue("an ended run has nothing to stop", compose.onAllNodes(hasText("Stops the current run")).fetchSemanticsNodes().isEmpty())
        compose.onAllNodesWithContentDescription("Share session").assertCountEquals(0)
    }

    @Test fun aSessionInNoTaskOrProjectHasNoOpenItem() {
        signIn(); open("orbit-session:${NavShell.PLAIN}")
        menu()
        assertEquals(listOf("Share…", "Copy Link", "Find in session", "Rename…", "Pin", "Move…", "Tags…", "Settings", "Complete Session", "Move to Trash"), items())
    }

    @Test fun whatWouldStopALiveRunSaysSo() {
        NavShell.running = setOf(NavShell.SESSION)
        signIn(); open("orbit-session:${NavShell.SESSION}")
        menu()
        listOf("Complete Session", "Move to Trash").forEach { item ->
            compose.onNode(hasText(item) and hasText("Stops the current run") and hasAnyAncestor(isPopup())).assertExists()
        }
    }

    @Test fun copyLinkCopiesTheSignedInAddressAndSaysSo() {
        signIn(); open("orbit-session:${NavShell.SESSION}")
        menu()
        item("Copy Link").performClick()
        val clip = (compose.activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).primaryClip?.getItemAt(0)?.text?.toString()
        assertEquals("https://a05c.test/sessions/${NavShell.SESSION}", clip)
        await { compose.onAllNodes(hasText("Link copied") and hasAnyAncestor(hasTestTag("toast"))).fetchSemanticsNodes().isNotEmpty() }
    }

    @Test fun aCompletedSessionOffersMoveToOpen() {
        NavShell.lifecycle = NavShell.lifecycle + (NavShell.SESSION to "COMPLETED")
        signIn(); open("orbit-session:${NavShell.SESSION}")
        menu()
        assertEquals(listOf("Share…", "Copy Link", "Find in session", "Rename…", "Pin", "Move…", "Tags…", "Settings", "Open Task", "Move to Open",
            "Move to Trash"), items())
    }

    @Test fun findInSessionOpensSearchListAndCollapsesToCompactTopPillOnHitTap() {
        NavShell.routes = { api ->
            if (api.path.size == 4 && api.path[0] == "sessions" && api.path[2] == "events" && api.path[3] == "search") {
                io.orbitd.android.core.net.ApiResponse(
                    200,
                    """{"q":"rate","total":2,"totalCapped":false,"hits":[
                        {"seq":2,"type":"assistant","toolName":null,"ts":"2026-12-10T12:00:00Z","snippet":"Handled the rate limit header."},
                        {"seq":1,"type":"user","toolName":null,"ts":"2026-12-10T11:55:00Z","snippet":"Check the rate limit behavior"}
                    ]}""".encodeToByteArray(),
                )
            } else null
        }
        signIn(); open("orbit-session:${NavShell.PLAIN}")
        menu()
        item("Find in session").performClick()
        await { compose.onAllNodesWithTag("session-find-input").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("session-find-input").performTextInput("rate")
        compose.mainClock.advanceTimeBy(300)
        await {
            org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()
            compose.onAllNodes(hasText("2 matches")).fetchSemanticsNodes().isNotEmpty()
        }
        compose.onNode(hasText("Handled the rate limit header.", substring = true)).performClick()
        await { compose.onAllNodesWithTag("session-find-pill").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("1 / 2").assertExists()
        compose.onNodeWithContentDescription("Close find").performClick()
        await { compose.onAllNodesWithTag("session-find-pill").fetchSemanticsNodes().isEmpty() }
    }

    @Test fun aTrashedSessionOffersMoveToOpenAndDeletePermanentlyAskedFirst() {
        NavShell.lifecycle = NavShell.lifecycle + (NavShell.SESSION to "TRASH")
        signIn(); open("orbit-session:${NavShell.SESSION}")
        menu()
        assertEquals(listOf("Settings", "Move to Open", "Delete Permanently"), items())
        item("Delete Permanently").performClick()
        compose.onNodeWithText("Delete permanently?").assertExists()
        compose.onNodeWithText("This session and its full transcript will be permanently deleted. This can't be undone.").assertExists()
        assertTrue("nothing is deleted before it is confirmed", NavShell.calls.none { it.startsWith("DELETE") })
    }

    /** ⑥-⑦: Settings opens a whole page — Session, Environment, Notifications, Info — and what Session details showed (worktree
     * and git, the diff, background work) is a page down from Info. */
    @Test fun settingsOpensTheFullPageWithFourGroupsAndTheFormerDetailsUnderInfo() {
        signIn(); open("orbit-session:${NavShell.PLAIN}")
        menu()
        item("Settings").performClick()
        await { compose.onAllNodesWithTag("session-settings").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Session settings").assertExists()
        listOf("Session", "Labels", "Public link", "Environment", "Working directory", "Compact at", "Variables", "Restart",
            "Notifications", "When the session finishes", "When it needs you", "Mute this session",
            "Info", "Engine", "Claude Code 2.4.1", "Tokens", "1.82M", "in 1.71M · out 108K · cache 1.52M", "Cost", "$4.37", "23 turns",
            "Session ID", "Worktree and background jobs").forEach { text ->
            compose.onNodeWithTag("session-settings").performScrollToNode(hasText(text))
            compose.onNode(hasText(text) and hasAnyAncestor(hasTestTag("session-settings"))).assertExists()
        }
        compose.onNodeWithText("Worktree and background jobs").performClick()
        await { compose.onAllNodesWithTag("session-work").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Worktree / Git").assertExists()
        compose.onNodeWithText("View changed files and diff").assertExists()
        compose.onNodeWithTag("session-work").performScrollToNode(hasText("Background work"))
        compose.onNodeWithContentDescription("Back to settings").performClick()
        await { compose.onAllNodesWithTag("session-settings").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription("Close settings").performClick()
        await { compose.onAllNodesWithTag("session-settings").fetchSemanticsNodes().isEmpty() }
    }

    /** No Save: a switch is sent as it is pressed, and Restart goes to the engine. */
    @Test fun settingsSaveAtOnce() {
        signIn(); open("orbit-session:${NavShell.PLAIN}")
        menu()
        item("Settings").performClick()
        await { compose.onAllNodesWithTag("session-settings").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("session-settings").performScrollToNode(hasText("Restart"))
        // The page takes no second write while one is on its way, and a press on a disabled switch is dropped: the server having
        // the restart is not the page having its answer, so each press waits for its switch.
        await { compose.onAllNodes(hasText("Restart") and hasClickAction() and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(hasText("Restart") and hasClickAction()).performClick()
        await { NavShell.calls.any { it == "POST sessions/${NavShell.PLAIN}/restart" } }
        compose.onNodeWithTag("session-settings").performScrollToNode(hasText("Mute this session"))
        await { compose.onAllNodes(hasText("Mute this session") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Mute this session").performClick()
        await { NavShell.calls.any { it == "PATCH sessions/${NavShell.PLAIN}/settings" } }
        await { NavShell.muted }
    }

    @Test fun openTaskOpensTheTaskOverTheSession() {
        signIn(); open("orbit-session:${NavShell.SESSION}")
        menu()
        item("Open Task").performClick()
        await { compose.onAllNodesWithTag("task-runs-with").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription("Back").assertExists()
    }

    @Test fun completingFromTheMenuLeavesThePageAndOffersUndo() {
        signIn(); open("orbit-session:${NavShell.PLAIN}")
        menu()
        item("Complete Session").performClick()
        await { NavShell.calls.any { it == "POST sessions/${NavShell.PLAIN}/complete" } }
        await { compose.onAllNodes(hasText("Session completed") and hasAnyAncestor(hasTestTag("toast"))).fetchSemanticsNodes().isNotEmpty() }
        await { compose.onAllNodesWithTag("transcript-list").fetchSemanticsNodes().isEmpty() }
        compose.onNode(hasText("Undo") and hasAnyAncestor(hasTestTag("toast"))).assertExists()
    }

    /** Complete asks first when the session has a question waiting on the owner (web `COMPLETE_WITH_QUESTIONS_COPY`). */
    private fun ask(kind: String = "DECISION", state: String = "PENDING") {
        val request = """{"id":"34Question0000000001","kind":"$kind","state":"$state","title":"Which?","askedBySessionId":"${NavShell.PLAIN}",
            "createdAt":"2026-11-28T00:00:00Z","expiresAt":null}"""
        NavShell.routes = { api ->
            if (api.path == listOf("owner-requests")) io.orbitd.android.core.net.ApiResponse(200, """{"requests":[$request]}""".encodeToByteArray()) else null
        }
    }
    /** The Open owner-request list the app keeps read, as Complete counts from it. */
    private fun askLoaded() {
        // Complete counts from the store of the handle signed in when it is pressed, and a sign-in can hand over a new handle
        // after the first: read the current one on every poll, and load its list if nothing has yet. The store reads on the
        // app's Main scope, so drain the paused main looper while waiting, or the read can sit queued past the wait.
        var asked: io.orbitd.android.cards.OwnerRequestStore? = null
        await {
            org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()
            val handle = (app().session.state.value as? AuthState.SignedIn)?.handle ?: return@await false
            val store = io.orbitd.android.cards.OwnerRequestStore.of(app().session, handle, app().processScope)
            if (asked !== store) { asked = store; store.load(io.orbitd.android.cards.OwnerRequestStore.OPEN) }
            store.questionsCompleteEnds(NavShell.PLAIN).isNotEmpty() ||
                store.state.value.lists.containsKey(io.orbitd.android.cards.OwnerRequestStore.OPEN)
        }
    }
    private fun completeBodies() = NavShell.bodies.filter { it.first == "POST sessions/${NavShell.PLAIN}/complete" }.map { it.second }

    /** [await] for the Complete-asks-first cases, saying on a timeout which wait it was and where Complete stood. */
    private fun awaitAsk(what: String, condition: () -> Boolean) {
        try { await(condition) } catch (timeout: androidx.compose.ui.test.ComposeTimeoutException) {
            val handle = (app().session.state.value as? AuthState.SignedIn)?.handle
            val waiting = handle?.let { io.orbitd.android.cards.OwnerRequestStore.of(app().session, it, app().processScope).questionsCompleteEnds(NavShell.PLAIN).size }
            throw AssertionError("timed out waiting for $what: dialog=${io.orbitd.android.directory.CompleteAsk.ask.value != null} " +
                "waiting=$waiting completeBodies=${completeBodies()} lifecycle=${NavShell.lifecycle[NavShell.PLAIN]}", timeout)
        }
    }

    @Test fun aWaitingQuestionOpensTheConfirmationInsteadOfCompleting() {
        ask(); signIn(); open("orbit-session:${NavShell.PLAIN}"); askLoaded()
        menu(); item("Complete Session").performClick()
        awaitAsk("the confirmation") { compose.onAllNodesWithTag("complete-ask").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("This session has a question waiting on you").assertExists()
        compose.onNodeWithText("Completing it withdraws the question unanswered, and the session goes ahead as if nobody answered.").assertExists()
        assertTrue(completeBodies().isEmpty())
    }

    @Test fun completeAndWithdrawSendsTheFlagAndTheSessionLeavesOpen() {
        ask(); signIn(); open("orbit-session:${NavShell.PLAIN}"); askLoaded()
        menu(); item("Complete Session").performClick()
        awaitAsk("the confirmation") { compose.onAllNodesWithTag("complete-ask").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Complete and withdraw").performClick()
        awaitAsk("the Complete request") { completeBodies().isNotEmpty() }
        assertEquals(listOf("""{"withdrawPendingQuestions":true}"""), completeBodies())
        awaitAsk("the session page to close") { compose.onAllNodesWithTag("transcript-list").fetchSemanticsNodes().isEmpty() }
    }

    @Test fun keepItOpenSendsNothing() {
        ask(); signIn(); open("orbit-session:${NavShell.PLAIN}"); askLoaded()
        menu(); item("Complete Session").performClick()
        awaitAsk("the confirmation") { compose.onAllNodesWithTag("complete-ask").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Keep it open").performClick()
        compose.waitForIdle()
        assertTrue(compose.onAllNodesWithTag("complete-ask").fetchSemanticsNodes().isEmpty())
        assertTrue(completeBodies().isEmpty())
        assertEquals("OPEN", NavShell.lifecycle[NavShell.PLAIN])
    }

    @Test fun aScheduleCardIsNotAQuestionAndCompleteSendsTheUnchangedRequest() {
        ask(kind = "SCHEDULE_FAILED"); signIn(); open("orbit-session:${NavShell.PLAIN}"); askLoaded()
        menu(); item("Complete Session").performClick()
        awaitAsk("the Complete request") { completeBodies().isNotEmpty() }
        assertEquals(listOf(""), completeBodies())
        assertTrue(compose.onAllNodesWithTag("complete-ask").fetchSemanticsNodes().isEmpty())
    }

    /** A05-9 (iOS 62b7009ca `deleteSession` → `dropIfOpen` on the tap): Move to Trash takes the page away on the press, before the
     * server has answered; the toast follows the answer. */
    @Test fun movingToTrashFromTheMenuLeavesThePageOnThePress() {
        signIn(); open("orbit-session:${NavShell.PLAIN}")
        menu()
        val answer = CompletableDeferred<Unit>()
        NavShell.holdDelete = answer
        item("Move to Trash").performClick()
        await { NavShell.calls.any { it == "DELETE sessions/${NavShell.PLAIN}" } }
        await { compose.onAllNodesWithTag("transcript-list").fetchSemanticsNodes().isEmpty() }
        assertTrue(compose.onAllNodes(hasText("Moved to Trash") and hasAnyAncestor(hasTestTag("toast"))).fetchSemanticsNodes().isEmpty())
        answer.complete(Unit)
        await { compose.onAllNodes(hasText("Moved to Trash") and hasAnyAncestor(hasTestTag("toast"))).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(hasText("Undo") and hasAnyAncestor(hasTestTag("toast"))).assertExists()
    }

    /** iOS floating menu geometry: 250–280 dp card width and extra vertical spacing across section dividers. */
    @Test fun sessionMenuMatchesIosCardSizingAndDividersLight() {
        NavShell.running = setOf(NavShell.SESSION)
        signIn(); open("orbit-session:${NavShell.SESSION}")
        menu()
        val density = compose.activity.resources.displayMetrics.density
        val menuBounds = compose.onNodeWithTag("session-menu").fetchSemanticsNode().boundsInRoot
        val widthDp = menuBounds.width / density
        assertTrue("menu width $widthDp dp should be in 250..280 dp", widthDp in 249.5f..281f)

        val shareBounds = item("Share…").fetchSemanticsNode().boundsInRoot
        val copyBounds = item("Copy Link").fetchSemanticsNode().boundsInRoot
        val renameBounds = item("Rename…").fetchSemanticsNode().boundsInRoot
        val completeBounds = item("Complete Session").fetchSemanticsNode().boundsInRoot
        val trashBounds = item("Move to Trash").fetchSemanticsNode().boundsInRoot
        val normalGap = copyBounds.top - shareBounds.bottom
        val shareToRenameGap = renameBounds.top - copyBounds.bottom
        val completeToTrashGap = trashBounds.top - completeBounds.bottom
        assertTrue("expected divider gap ($shareToRenameGap) > normal row gap ($normalGap)", shareToRenameGap > normalGap + 4f)
        assertTrue("expected destructive divider gap ($completeToTrashGap) > normal row gap ($normalGap)", completeToTrashGap > normalGap + 4f)
        capture("session-menu-light")
    }

    @Config(qualifiers = "+night")
    @Test fun sessionMenuMatchesIosCardDark() {
        NavShell.running = setOf(NavShell.SESSION)
        signIn(); open("orbit-session:${NavShell.SESSION}")
        menu()
        val density = compose.activity.resources.displayMetrics.density
        val widthDp = compose.onNodeWithTag("session-menu").fetchSemanticsNode().boundsInRoot.width / density
        assertTrue("menu width $widthDp dp should be in 250..280 dp", widthDp in 249.5f..281f)
        capture("session-menu-dark")
    }

    private fun capture(name: String) {
        compose.waitForIdle()
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        view.draw(canvas)
        // Composite open popup windows (the DropdownMenu) over the activity window at their screen coordinates.
        runCatching {
            val wmg = Class.forName("android.view.WindowManagerGlobal")
            val inst = wmg.getMethod("getInstance").invoke(null)
            val views = wmg.getDeclaredField("mViews").apply { isAccessible = true }.get(inst) as List<*>
            val baseLoc = IntArray(2).also { view.getLocationOnScreen(it) }
            for (v in views) {
                val root = v as? View ?: continue
                if (root === view || root.visibility != View.VISIBLE || root.width <= 0 || root.height <= 0) continue
                val loc = IntArray(2).also { root.getLocationOnScreen(it) }
                val lp = root.layoutParams as? WindowManager.LayoutParams
                val dx = if (loc[0] != 0 || loc[1] != 0) loc[0] - baseLoc[0] else (lp?.x ?: 0)
                val dy = if (loc[0] != 0 || loc[1] != 0) loc[1] - baseLoc[1] else (lp?.y ?: 0)
                canvas.save()
                canvas.translate(dx.toFloat(), dy.toFloat())
                root.draw(canvas)
                canvas.restore()
            }
        }
        val out = File(System.getProperty("user.dir"), "build/evidence/session-menu").also { it.mkdirs() }
        val file = File(out, "$name.png")
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        assertTrue("$name was empty", file.length() > 0)
    }

    /** The ⋯ is offered once the session's read is in, within frames: in frames, not seconds, so a slow machine neither fails nor
     * passes it. Drawn in the shell's bar, which keeps the content a page first hands it, it once waited for the store's refresh a
     * minute later (3,750 frames, 40–70 s on a loaded runner) whenever the read landed as the bar first drew it. */
    private fun menu() {
        val offered = { compose.onAllNodes(hasContentDescription("Session actions") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        var frames = 0
        while (!offered() && frames < 300) { compose.mainClock.advanceTimeByFrame(); Thread.sleep(10); frames++ }
        assertTrue("the ⋯ is offered within 300 frames of the page, not after the store's refresh a minute later", offered())
        compose.onNodeWithContentDescription("Session actions").performClick()
        compose.waitForIdle()
    }
    private fun items() = compose.onAllNodes(hasAnyAncestor(isPopup()) and hasClickAction()).fetchSemanticsNodes()
        .mapNotNull { node -> node.config.getOrNull(SemanticsProperties.Text)?.firstOrNull()?.text }
    private fun item(text: String) = compose.onNode(hasText(text) and hasAnyAncestor(isPopup()) and hasClickAction())
    private fun app() = compose.activity.application as OrbitApplication
    private fun signIn() {
        compose.waitUntil(60_000) { app().session.state.value is AuthState.SignedOut }
        app().realtime.setNetwork(true, "fixture")
        runBlocking { NavShell.signIn(app().session) }
        compose.waitUntil(60_000) { app().session.state.value is AuthState.SignedIn && app().realtime.state.value.directoryFresh }
    }
    /** A link as Android delivers one to the running Activity; the launch intent is put back for ActivityScenario. */
    private fun open(link: String) {
        compose.activityRule.scenario.onActivity {
            val launch = it.intent
            MainActivity::class.java.getDeclaredMethod("onNewIntent", Intent::class.java).apply { isAccessible = true }
                .invoke(it, Intent(Intent.ACTION_VIEW, Uri.parse(link)).setClass(it, MainActivity::class.java))
            it.intent = launch
        }
        compose.waitForIdle()
    }
    private fun await(condition: () -> Boolean) = compose.waitUntil(60_000, condition)
}

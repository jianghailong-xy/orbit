package io.orbitd.android.reader

import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.*
import android.view.*
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.orbitd.android.auth.chooseServer
import io.orbitd.android.auth.pressSignIn
import io.orbitd.android.*
import io.orbitd.android.core.auth.AuthState
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Real MainActivity/AuthSession/HTTP/SSE entry; loopback fixture is explicitly not a deployment. */
@RunWith(AndroidJUnit4::class)
class TranscriptDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val instrument get() = InstrumentationRegistry.getInstrumentation()
    private val app get() = instrument.targetContext.applicationContext as OrbitApplication
    private val args get() = InstrumentationRegistry.getArguments()
    private val server get() = args.getString("a06_server") ?: "http://127.0.0.1:18766"
    private val evidence get() = File(app.filesDir, "a06-reader").also { it.mkdirs() }
    private val session = "01a0cca7-8609-70ed-a0e2-d4b55b832b60"
    private val workspace = "01a0cca7-8609-70ed-a0e2-d4b55b832b61"
    private val record = "01a0cca7-8609-70ed-a0e2-d4b55b832b63"

    @Test fun reviewOrdinaryDenialWithdrawsAndStaysWithdrawnOffline() = journey("review-page-denial") {
        reviewSession()
        scrollHistory()
        control("{\"page_denial\":404,\"snapshot_status\":503}")
        compose.onNodeWithTag("transcript-list").performScrollToIndex(0)
        assertUnavailable()
        capture("review-page-withdrawn")
        compose.runOnIdle { app.realtime.setNetwork(false) }
        compose.onNodeWithContentDescription("Back").performClick()
        awaitText("Long conversation")
        compose.onNodeWithText("Long conversation").performClick()
        assertUnavailable()
        compose.activityRule.scenario.recreate()
        assertUnavailable()
        capture("review-page-offline-restored")
        recoverReviewSession()
    }

    @Test fun reviewRecordRevocationInvalidatesDefaultRouteBookmark() = journey("review-route-revocation") {
        reviewSession()
        scrollHistory()
        compose.onNodeWithTag("transcript-list").performScrollToNode(hasTestTag("event:350"))
        SystemClock.sleep(600)
        openRecord()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("event:110").fetchSemanticsNodes().isNotEmpty() }
        control("{\"snapshot_status\":403}")
        compose.runOnIdle { app.realtime.refreshSession() }
        assertUnavailable()
        compose.runOnIdle { app.realtime.setNetwork(false) }
        control("{\"snapshot_status\":503}")
        instrument.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
        assertUnavailable()
        compose.onNodeWithContentDescription("Back").performClick()
        awaitText("Long conversation")
        compose.onNodeWithText("Long conversation").performClick()
        assertUnavailable()
        compose.activityRule.scenario.recreate()
        assertUnavailable()
        capture("review-bookmarks-revoked")
        recoverReviewSession()
    }

    @Test fun reviewFullAndAroundDistinguishMissingRecordFromDeniedSession() = journey("review-record-denial") {
        reviewSession()
        control("{\"record_denial\":404}")
        openRecord()
        awaitText("That message is not in this session")
        compose.onNodeWithText("Session unavailable").assertDoesNotExist()
        capture("review-missing-record")
        instrument.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
        awaitText("Protected latest 420")
        scrollHistory()
        compose.onNodeWithTag("transcript-list").performScrollToNode(hasTestTag("event:419"))
        compose.onNode(hasText("Read full message") and hasAnyAncestor(hasTestTag("event:419"))).performClick()
        awaitText("Couldn't load full message · Retry")
        compose.onNodeWithText("Session unavailable").assertDoesNotExist()
        control("{\"record_denial\":403,\"snapshot_status\":503}")
        compose.onNodeWithText("Couldn't load full message · Retry").performClick()
        assertUnavailable()
        capture("review-full-forbidden")
        recoverReviewSession()
        control("{\"record_denial\":404,\"snapshot_status\":404}")
        openRecord()
        assertUnavailable()
        capture("review-around-session-missing")
    }

    @Test fun reviewFailedTurnAndLinkedImagesUseProductDestinations() = journey("review-rendering") {
        reviewSession()
        scrollHistory()
        val list = compose.onNodeWithTag("transcript-list")
        val notice = "This turn ended without a reply — send the message again to retry."
        list.performScrollToNode(hasText(notice))
        compose.onNodeWithText(notice).assertIsDisplayed()
        compose.onNode(hasText("Copy message") and hasAnyAncestor(hasTestTag("event:416"))).performClick()
        compose.waitUntil(5_000) { (app.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).primaryClip?.getItemAt(0)?.text?.toString() == notice }
        capture("review-failed-turn")
        list.performScrollToNode(hasContentDescription("Task preview"))
        compose.onNodeWithContentDescription("Task preview").performClick()
        compose.onNodeWithTag("image-viewer").assertIsDisplayed()
        capture("review-linked-image-zoom")
        compose.onNodeWithTag("image-viewer").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("image-viewer").fetchSemanticsNodes().isEmpty() }
        list.performScrollToNode(hasText("Open link") and hasAnyAncestor(hasTestTag("event:417")))
        compose.onNode(hasText("Open link") and hasAnyAncestor(hasTestTag("event:417"))).performClick()
        awaitText("Related reading task")
        capture("review-image-task-destination")
        instrument.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
        awaitActions()
        val opened = java.util.concurrent.atomic.AtomicReference<String?>()
        val monitor = object : android.app.Instrumentation.ActivityMonitor() {
            override fun onStartActivity(intent: Intent): android.app.Instrumentation.ActivityResult? {
                if (intent.action != Intent.ACTION_VIEW) return null
                opened.set(intent.dataString)
                return android.app.Instrumentation.ActivityResult(android.app.Activity.RESULT_CANCELED, null)
            }
        }
        instrument.addMonitor(monitor)
        try {
            list.performScrollToNode(hasText("Open link") and hasAnyAncestor(hasTestTag("event:418")))
            compose.onNode(hasText("Open link") and hasAnyAncestor(hasTestTag("event:418"))).performClick()
            compose.waitUntil(5_000) { opened.get() != null }
            assertEquals("https://example.test/related", opened.get())
            File(evidence, "review-link-targets.txt").writeText("orbit=Related reading task\nhttps=${opened.get()}\nexternalIntentIntercepted=true\n")
            capture("review-image-web-destination")
        } finally { instrument.removeMonitor(monitor) }
    }

    /**
     * A06c over fixture mode A06C, through the real login, directory and reader: the sticky question — since A06-18 a
     * capsule in the bar, off the live tail only — and its jump, hidden appended context, engine stderr/notice/transient
     * rows, a workflow's agents, an image file link, the worktree bar's merge and changed files (a binary file's
     * preview), and the tail kept in view when the keyboard rises.
     */
    @Test fun a06cReaderIncrements() = journey("a06c") {
        login(); control("{\"reset\":true,\"mode\":\"A06C\"}")
        openSession(); awaitText("Latest answer A06C", substring = true)
        compose.waitUntil(15_000) { compose.onAllNodesWithText("Reconnecting", substring = true).fetchSemanticsNodes().isEmpty() }
        val list = compose.onNodeWithTag("transcript-list")
        val bar = hasAnyAncestor(hasTestTag("question-capsule"))
        // The phone-sized reader shows a few lines between its chrome: bring each target into view before tapping it.
        fun tap(target: SemanticsMatcher) { list.performScrollToNode(target); compose.onNode(target).performClick() }
        // A06-18: at the live tail the bar carries no question and no title, between back and the ⋯.
        compose.waitForIdle()
        assertTrue("no capsule at the tail", compose.onAllNodesWithTag("question-capsule").fetchSemanticsNodes().isEmpty())
        assertTrue("nothing written in the bar at the tail", compose.onAllNodes(hasAnyAncestor(hasTestTag("app-bar")) and
            hasText("", substring = true), useUnmergedTree = true).fetchSemanticsNodes().isEmpty())
        capture("a06f-tail-bar-empty")
        // Scrolled back a little — a slow drag that stops before it lifts — the capsule names the question above the fold.
        list.performTouchInput { down(center); repeat(10) { moveBy(androidx.compose.ui.geometry.Offset(0f, height / 40f)) }; advanceEventTime(200); up() }
        compose.waitUntil(15_000) { compose.onAllNodes(hasText("Second question: ship the reader") and bar, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(hasText("↑") and bar, useUnmergedTree = true).assertIsDisplayed()
        capture("a06c-sticky-question")
        measureCapsule("second-question")
        compose.onNodeWithContentDescription("Jump to your last question").performClick()
        compose.waitUntil(15_000) { compose.onAllNodes(hasText("First question: plan the reader increments") and bar, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Second question: ship the reader").assertIsDisplayed()
        capture("a06c-sticky-jumped")
        measureCapsule("first-question")
        // Appended context stays out of the transcript (owner, 2026-11-18).
        compose.onAllNodesWithText("Orbit attached", substring = true, useUnmergedTree = true).assertCountEquals(0)
        compose.onAllNodesWithText("<list-conditions", substring = true, useUnmergedTree = true).assertCountEquals(0)
        // Engine stderr, a recoverable diagnostic and a notice, and Codex's exhausted 429 as a transient row (A06-1, A06-2).
        list.performScrollToNode(hasText("--dangerously-skip-permissions cannot be used with root/sudo privileges"))
        // The diagnostic is brought into view too: at 360×640 dp over API 29's three-button bar, the stderr row ends just
        // above the reader's bottom bar and the row after it is not composed.
        // It is a diagnostic row: its label stands apart from the engine's words, which lose the log's preamble.
        list.performScrollToNode(hasText("Startup · model_catalog · codex_model_catalog_auth"))
        compose.onNodeWithText("Startup · model_catalog · codex_model_catalog_auth").assertExists()
        compose.onNodeWithText("failed to refresh available models: unexpected status 401 Unauthorized").assertExists()
        list.performScrollToNode(hasText("exceeded retry limit, last status: 429 Too Many Requests", substring = true))
        compose.onNodeWithText("Provider unavailable").assertIsDisplayed()
        // The notice is a row of its own, brought into view as the others are: since A07c's auto-retry card, the 429 is
        // tall enough that the row beside it is not composed at this size.
        list.performScrollToNode(hasText("Switched to Wikova · Pro", substring = true))
        compose.onNodeWithText("Switched to Wikova · Pro", substring = true).assertExists()
        capture("a06c-engine-rows")
        // A workflow's progress and an agent row that opens to what it did (baseline, A06-6).
        list.performScrollToNode(hasText("Review the reader increments"))
        tap(hasTestTag("tool-row") and hasParent(hasTestTag("event:15")))
        list.performScrollToNode(hasText("design:sticky-header"))
        compose.onNodeWithText("12 tool calls · 17m").assertExists()
        tap(hasText("design:sticky-header") and hasClickAction())
        awaitText("claude-opus-5-5")
        list.performScrollToNode(hasText("claude-opus-5-5"))
        capture("a06c-workflow-agent")
        // A06-3: a linked screenshot is the image file row and opens the image viewer.
        list.performScrollToNode(hasContentDescription("runner.png"))
        compose.waitUntil(15_000) { compose.onAllNodesWithText("PNG image · Tap to preview").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("transcript-list", useUnmergedTree = true).performScrollToNode(hasText("PNG image · Tap to preview"))
        capture("a06c-image-file-row")
        tap(hasContentDescription("runner.png"))
        compose.onNodeWithTag("image-viewer").assertIsDisplayed()
        capture("a06c-image-file-viewer")
        compose.onNodeWithTag("image-viewer").performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("image-viewer").fetchSemanticsNodes().isEmpty() }
        // The worktree bar and its merge (baseline): the fixture's runner answers a second later.
        compose.onNodeWithContentDescription("Jump to latest").performClick()
        awaitText("Merge to main")
        capture("a06c-worktree-bar")
        compose.onNodeWithText("Merge to main").performClick()
        compose.waitUntil(20_000) { compose.onAllNodesWithText("✓ Merged").fetchSemanticsNodes().isNotEmpty() }
        awaitText("Merged into main")
        capture("a06c-worktree-merged")
        val posts = URL("$server/__stats").readText()
        File(evidence, "a06c-posts.json").writeText(posts)
        assertTrue(posts, posts.contains("\"path\":\"merge\",\"body\":{\"targetBranch\":\"main\"}"))
        // The changed files: a text diff, a binary image's current bytes and an unpreviewable archive (A06-7).
        compose.onNodeWithText("+12 −3 · 3 files", substring = true, useUnmergedTree = true).performClick()
        awaitText("Worktree changes")
        capture("a06c-worktree-files")
        compose.onNodeWithText("new.png", substring = true, useUnmergedTree = true).performClick()
        compose.waitUntil(15_000) { compose.onAllNodesWithText("Scroll to explore").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("1440 × 2560").assertIsDisplayed()
        capture("a06c-binary-image")
        compose.onNodeWithText("‹ Worktree changes").performClick()
        compose.onNodeWithText("app.zip", substring = true, useUnmergedTree = true).performClick()
        awaitText("No preview available")
        capture("a06c-binary-zip")
        compose.onNodeWithText("Done").performClick()
        // A06-5: at the bottom, focusing the composer raises the keyboard and the last line stays in view. At the
        // script's 360×640 dp that is only possible because the chrome folds away while the composer holds the
        // keyboard (iOS `ConsoleView.foldsChrome`): the bar, the rows under it and the cards above the composer.
        awaitText("Latest answer A06C", substring = true)
        if (compose.onAllNodesWithContentDescription("Jump to latest").fetchSemanticsNodes().isNotEmpty()) compose.onNodeWithContentDescription("Jump to latest").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Context:", substring = true).assertExists()
        compose.onNodeWithTag("composer-input").performClick()
        compose.waitUntil(15_000) { imeVisible() }
        compose.waitUntil(15_000) { compose.onAllNodesWithTag("app-bar").fetchSemanticsNodes().isEmpty() }
        compose.waitUntil(15_000) { compose.onAllNodesWithText("Context:", substring = true).fetchSemanticsNodes().isEmpty() }
        compose.waitUntil(15_000) { compose.onAllNodesWithContentDescription("Jump to your last question").fetchSemanticsNodes().isEmpty() }
        SystemClock.sleep(1_500)
        compose.waitForIdle()
        val latest = compose.onNodeWithText("Latest answer A06C", substring = true).fetchSemanticsNode().boundsInWindow
        val visible = list.fetchSemanticsNode().boundsInWindow
        File(evidence, "a06c-tail.txt").writeText(shell("wm size") + shell("wm density") + "ime=${imeVisible()}\nlatest=$latest list=$visible\n")
        assertTrue("the last line stays above the keyboard: $latest in $visible", latest.bottom <= visible.bottom + 2f && latest.top >= visible.top)
        capture("a06c-tail-pinned-keyboard")
        // The keyboard going gives the chrome back, as it was.
        shell("input keyevent KEYCODE_BACK")
        compose.waitUntil(15_000) { !imeVisible() }
        compose.waitUntil(15_000) { compose.onAllNodesWithTag("app-bar").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Context:", substring = true).assertExists()
        capture("a06c-tail-restored")
    }
    /**
     * A06-18 at this script's 360 dp: what the bar leaves the capsule beside back, ⋯, ☰ and refresh, and how much of the line
     * shows — the line's laid-out width against its whole width.
     */
    private fun measureCapsule(name: String) {
        val density = app.resources.displayMetrics.density
        fun dp(px: Float) = "%.1f".format(px / density)
        val capsule = compose.onNodeWithTag("question-capsule").fetchSemanticsNode().boundsInWindow
        val texts = compose.onAllNodes(hasAnyAncestor(hasTestTag("question-capsule")) and hasText("", substring = true), useUnmergedTree = true)
        val lines = texts.fetchSemanticsNodes().indices.map { index ->
            val node = texts[index].fetchSemanticsNode()
            val layouts = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
            node.config[androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult].action?.invoke(layouts)
            val whole = layouts.firstOrNull()?.multiParagraph?.intrinsics?.maxIntrinsicWidth ?: 0f
            val text = node.config[androidx.compose.ui.semantics.SemanticsProperties.Text].joinToString("") { it.text }
            "text=\"$text\" widthDp=${dp(node.boundsInWindow.width)} wholeDp=${dp(whole)} cut=${node.boundsInWindow.width < kotlin.math.ceil(whole)}"
        }
        File(evidence, "a06f-capsule-$name.txt").writeText(shell("wm size") + shell("wm density") +
            "windowWidthDp=${dp(compose.onRoot().fetchSemanticsNode().boundsInWindow.width)}\ncapsuleLeftDp=${dp(capsule.left)} capsuleWidthDp=${dp(capsule.width)}" +
            " capsuleHeightDp=${dp(capsule.height)}\n" + lines.joinToString("\n") + "\n")
    }
    private fun shell(command: String): String =
        ParcelFileDescriptor.AutoCloseInputStream(instrument.uiAutomation.executeShellCommand(command)).bufferedReader().use { it.readText() }
    private fun imeVisible(): Boolean {
        var shown = false
        compose.activityRule.scenario.onActivity { shown = ViewCompat.getRootWindowInsets(it.window.decorView)?.isVisible(WindowInsetsCompat.Type.ime()) == true }
        return shown
    }

    private fun reviewSession() {
        login(); control("{\"reset\":true,\"mode\":\"REVIEW\"}")
        openSession(); awaitText("Protected latest 420")
    }
    private fun assertUnavailable() {
        awaitText("Session unavailable")
        compose.onNodeWithTag("transcript-list").assertDoesNotExist()
        compose.onAllNodesWithText("Copy message").assertCountEquals(0)
    }
    private fun recoverReviewSession() {
        control("{\"page_denial\":0,\"record_denial\":0,\"snapshot_status\":0}")
        compose.runOnIdle { app.realtime.setNetwork(true) }
        compose.onNodeWithText("Retry").performClick()
        awaitText("Protected latest 420")
        compose.onNodeWithText("Session unavailable").assertDoesNotExist()
    }

    @Test fun readingPagingSelectionLinksAndRestoration() = journey("reading") {
        login()
        openSession()
        awaitText("Latest answer 9999", substring = true)
        capture("latest")
        compose.runOnIdle { (app.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).clearPrimaryClip() }
        SystemClock.sleep(350)
        // Native long press must produce a selectable substring, not only a whole-message button.
        val prose = compose.onNodeWithText("Latest answer 9999", substring = true)
        longPress(prose)
        compose.waitForIdle()
        compose.mainClock.advanceTimeBy(100)
        capture("selection-pressed")
        copyFromNativeToolbar()
        compose.waitForIdle()
        val clipboard = app.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        var copied = ""
        compose.runOnIdle { copied = clipboard.primaryClip?.getItemAt(0)?.coerceToText(app)?.toString().orEmpty() }
        assertTrue("Native Copy must contain selected message text: $copied", copied.isNotBlank() && "Latest answer 9999. Select these words for native partial copy.".contains(copied))
        File(evidence, "selection.txt").writeText("native_long_press=true\nclipboard=$copied\n")
        scrollHistory()
        compose.onNodeWithTag("transcript-list").performScrollToNode(hasTestTag("event:9801"))
        val anchor = compose.onNodeWithTag("event:9801")
        anchor.assertIsDisplayed()
        capture("prepend-before")
        compose.onNodeWithTag("transcript-list").performScrollToIndex(0)
        compose.waitUntil(10_000) { app.realtime.state.value.session?.transcript?.seeded == true && compose.onAllNodesWithTag("transcript-load-older").fetchSemanticsNodes().isEmpty() }
        compose.waitForIdle()
        val after = screenTop(compose.onNodeWithTag("event:9801"))
        val density = app.resources.displayMetrics.density
        File(evidence, "prepend.txt").writeText("seq=9801\nafterPx=$after\ndensity=$density\n")
        capture("prepend-after")
        control("{\"stream\":true}")
        SystemClock.sleep(2_000)
        val streamingPosition = screenTop(compose.onNodeWithTag("event:9801"))
        assertTrue(kotlin.math.abs(streamingPosition-after)/density <= 8f)
        control("{\"stream\":false}")
        capture("history-stream")
        compose.activityRule.scenario.recreate()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("event:9801").fetchSemanticsNodes().isNotEmpty() }
        val firstAvailable = screenTop(compose.onNodeWithTag("event:9801"))
        capture("restored")
        compose.waitForIdle()
        val restored = screenTop(compose.onNodeWithTag("event:9801"))
        File(evidence, "recreated-position.txt").writeText("beforePx=$after\nfirstAvailablePx=$firstAvailable\nsettledPx=$restored\ndensity=$density\n")
        assertTrue("Rotation/recreation preserves saved seq+offset", kotlin.math.abs(restored-after)/density <= 8f)
        // Rich message, image and object links use the product's one return stack.
        compose.onNodeWithContentDescription("Jump to latest").performClick()
        awaitText("Latest answer 9999", true)
        scrollHistory()
        compose.onNodeWithTag("transcript-list").performScrollToNode(hasText("Reading fixture"))
        compose.onNodeWithText("Reading fixture").assertIsDisplayed()
        capture("markdown")
        compose.onNodeWithTag("transcript-list").performScrollToNode(hasContentDescription("Fixed 1440 × 2560 image"))
        compose.waitUntil(10_000) { compose.onAllNodesWithContentDescription("Fixed 1440 × 2560 image").fetchSemanticsNodes().isNotEmpty() }
        capture("image")
        compose.onNodeWithContentDescription("Fixed 1440 × 2560 image").performClick()
        compose.onNodeWithTag("image-viewer").assertIsDisplayed().performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("image-viewer").fetchSemanticsNodes().isEmpty() }
        openRecord()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("event:4899").fetchSemanticsNodes().isNotEmpty() }
        capture("record-anchor")
        compose.onNodeWithTag("event:4899").assertIsDisplayed()
        assertTrue("Around endpoint must preserve the gap", compose.onAllNodesWithContentDescription("Jump to latest").fetchSemanticsNodes().isNotEmpty())
        // A05 toolbar/system back must return to the original reader, then the directory.
        instrument.sendKeyDownUpSync(KeyEvent.KEYCODE_BACK)
        awaitActions()
        compose.onNodeWithContentDescription("Back").performClick()
        awaitText("Long conversation")
        compose.onNodeWithText("Long conversation").performClick()
        awaitActions()
        control("{\"denial\":403}")
        compose.runOnIdle { app.realtime.refreshSession() }
        awaitText("Session unavailable")
        compose.onNodeWithTag("transcript-list").assertDoesNotExist()
        capture("permission")
        control("{\"denial\":0}")
        compose.onNodeWithText("Retry").performClick()
        compose.waitUntil(15_000) { app.realtime.state.value.session?.fresh == true }
        compose.onNodeWithContentDescription("Session actions").assertIsDisplayed().assertIsEnabled()
    }

    @Test fun toolOutputWorktreeAndSubagentReading() = journey("tools") {
        login(); openSession()
        awaitText("Latest answer 9999", true)
        scrollHistory()
        compose.onNodeWithTag("transcript-list").performScrollToNode(hasTestTag("event:9982"))
        compose.runOnUiThread {
            compose.onNodeWithTag("event:9982").fetchSemanticsNode()
                .config[androidx.compose.ui.semantics.SemanticsActions.CustomActions]
                .first { it.label == "Copy message" }.action()
        }
        val directCopy = app.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        compose.waitUntil(10_000) { directCopy.primaryClip?.getItemAt(0)?.text?.count { it == '\n' } == 161 }
        compose.onNode(hasTestTag("tool-row") and hasParent(hasTestTag("event:9982"))).performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("Loading messages…").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithTag("transcript-list").performScrollToNode(hasText("View all 162 lines"))
        compose.onNodeWithText("View all 162 lines").performClick()
        compose.onNodeWithText("Copy all").performClick()
        val clipboard = app.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
        var copied = ""
        compose.runOnIdle { copied = clipboard.primaryClip?.getItemAt(0)?.text.toString() }
        assertTrue(copied.startsWith("Output 9990\n") && copied.count { it == '\n' } == 161)
        capture("full-output")
        compose.onNodeWithText("Close output").performClick()
        compose.onNodeWithTag("transcript-list").performScrollToNode(hasText("Open subagent transcript"))
        compose.onNodeWithText("Open subagent transcript").performClick()
        compose.onNodeWithText("Close subagent transcript").assertIsDisplayed()
        capture("subagent")
        compose.onNodeWithText("Close subagent transcript").performClick()
        // What Session details showed is Settings → Info → Worktree and background jobs (docs/mocks/session-settings).
        compose.onNodeWithContentDescription("Session actions").performClick()
        compose.onNode(hasText("Settings") and hasAnyAncestor(isPopup()) and hasClickAction()).performClick()
        compose.onNodeWithTag("session-settings").performScrollToNode(hasText("Worktree and background jobs"))
        compose.onNodeWithText("Worktree and background jobs").performClick()
        compose.onNodeWithText("View changed files and diff").performClick()
        awaitText("reader.kt")
        capture("diff")
        compose.onNodeWithText("Close diff").performClick()
        compose.onNodeWithTag("session-work").performScrollToNode(hasText("BUILD SUCCESSFUL", substring = true))
        compose.onNodeWithText("BUILD SUCCESSFUL", substring = true).assertIsDisplayed()
        // An agent is named by its kind and opens to its progress rather than output (iOS's background rows, A06c).
        compose.onNodeWithTag("session-work").performScrollToNode(hasText("Review documentation"))
        compose.onNodeWithText("Agent").assertIsDisplayed()
        compose.onNodeWithTag("session-work").performScrollToNode(hasText("Show progress"))
        compose.onNodeWithText("Show progress").performClick()
        compose.onNodeWithTag("session-work").performScrollToNode(hasText("No progress reported yet."))
        capture("background-work")
        compose.onNodeWithContentDescription("Back to settings").performClick()
        compose.onNodeWithContentDescription("Close settings").performClick()
    }

    @Test fun longMarkdownTableAndCode() = journey("rich-long") {
        login(); openSession(); awaitText("Latest answer 9999", true)
        openRecord("01a0cca7-8609-70ed-a0e2-d4b55b832b65")
        awaitText("H0")
        compose.onNodeWithTag("transcript-list").performScrollToNode(hasText("H0") and hasAnyAncestor(hasTestTag("event:418")))
        val table = compose.onNode(hasTestTag("markdown-table") and hasAnyAncestor(hasTestTag("event:418")))
        repeat(6) { table.performTouchInput { swipeLeft() } }
        compose.onNode(hasText("H7") and hasAnyAncestor(hasTestTag("event:418"))).assertIsDisplayed()
        capture("table-30x8")
        openRecord("01a0cca7-8609-70ed-a0e2-d4b55b832b66")
        awaitText("View all 500 lines")
        compose.onNodeWithTag("transcript-list").performScrollToNode(hasText("View all 500 lines") and hasAnyAncestor(hasTestTag("event:618")))
        compose.onNode(hasText("View all 500 lines") and hasAnyAncestor(hasTestTag("event:618"))).performClick()
        compose.onNodeWithTag("long-output").performScrollToNode(hasText("val line499", substring = true))
        compose.onNodeWithText("Copy all").performClick()
        var copied = ""
        compose.runOnIdle { copied = (app.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).primaryClip?.getItemAt(0)?.text.toString() }
        assertTrue(copied.contains("val line499") && copied.count { it == '\n' } == 499)
        capture("code-500")
        compose.onNodeWithText("Close output").performClick()
        openRecord("01a0cca7-8609-70ed-a0e2-d4b55b832b67")
        compose.waitUntil(15_000) { compose.onAllNodesWithTag("event:18").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("event:18").assertIsDisplayed()
        capture("long-markdown")
        scrollHistory()
        compose.onNodeWithContentDescription("Jump to latest").performClick()
        awaitText("Latest answer 9999", true)
    }

    @Test fun sustainedStreamAndBoundedHistory() = journey("stream") {
        login(); openSession(); awaitText("Latest answer 9999", true)
        val frames = CopyOnWriteArrayList<String>()
        val handlerThread = HandlerThread("a06-frames").apply { start() }
        val listener = Window.OnFrameMetricsAvailableListener { _, metrics, dropped ->
            frames += "${SystemClock.elapsedRealtimeNanos()},${metrics.getMetric(FrameMetrics.TOTAL_DURATION)},$dropped"
        }
        compose.runOnIdle { compose.activity.window.addOnFrameMetricsAvailableListener(listener, Handler(handlerThread.looper)) }
        control("{\"stream\":true}")
        val duration = args.getString("a06_stream_seconds")?.toInt() ?: 12
        val started = SystemClock.elapsedRealtime()
        val memory = mutableListOf<String>()
        try {
            for (second in 0 until duration) {
                if (second % 20 == 5) scrollHistory()
                if (second % 20 == 12) compose.onAllNodesWithContentDescription("Jump to latest").fetchSemanticsNodes().takeIf { it.isNotEmpty() }?.let { compose.onNodeWithContentDescription("Jump to latest").performClick() }
                SystemClock.sleep(1_000)
                val sample = Debug.MemoryInfo().also(Debug::getMemoryInfo)
                memory += "${SystemClock.elapsedRealtime()-started},${sample.totalPss}"
                assertTrue("A04 replay window remains bounded", app.realtime.state.value.session!!.transcript.events.size <= 2_000)
            }
        } finally {
            control("{\"stream\":false}")
            compose.runOnIdle { compose.activity.window.removeOnFrameMetricsAvailableListener(listener) }
            handlerThread.quitSafely()
            File(evidence, "frames.csv").writeText("elapsedRealtimeNs,hwuiTotalDurationNs,droppedCallbacks\n" + frames.joinToString("\n") + "\n")
            File(evidence, "memory.csv").writeText("elapsedMs,processTotalPssKiB\n" + memory.joinToString("\n") + "\n")
            File(evidence, "stream-duration.txt").writeText("requestedSeconds=$duration\nelapsedMs=${SystemClock.elapsedRealtime()-started}\nmetric=HWUI TOTAL_DURATION diagnostic; not frameDurationCpuMs/frameOverrunMs\n")
        }
        assertTrue(frames.isNotEmpty())
        val transcript = app.realtime.state.value.session!!.transcript
        assertEquals(transcript.events.size, transcript.events.map { it.seq }.distinct().size)
        capture("stream-end")
    }

    @Test fun extremeHistoryTwentyPages() = journey("extreme") {
        login()
        control("{\"reset\":true,\"mode\":\"DS4\"}")
        openSession(); awaitText("Message 99999", true)
        scrollHistory()
        // The call is behind its turn's steps line: open the line, then the call.
        compose.onNodeWithTag("transcript-list").performScrollToNode(hasTestTag("steps:99982"))
        compose.onNode(hasTestTag("steps-line") and hasAnyAncestor(hasTestTag("steps:99982"))).performClick()
        compose.onNodeWithTag("transcript-list").performScrollToNode(hasTestTag("event:99982"))
        compose.onNode(hasTestTag("tool-row") and hasParent(hasTestTag("event:99982"))).performClick()
        compose.waitUntil(10_000) { compose.onAllNodesWithText("View full output").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag("transcript-list").performScrollToNode(hasText("View full output"))
        compose.onNodeWithText("View full output").performClick()
        compose.onNodeWithText("Select a portion to copy, or save the complete text.").assertIsDisplayed()
        compose.onNode(hasText("Save text") and hasAnyAncestor(isDialog())).assertIsDisplayed()
        compose.onNodeWithTag("long-output").performTouchInput { swipeUp() }
        capture("output-512KiB")
        compose.onNodeWithText("Close output").performClick()
        val measurements = mutableListOf<String>()
        repeat(20) { page ->
            val seq = 99_801 - page * 200
            compose.onNodeWithTag("transcript-list").performScrollToIndex(0)
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("transcript-load-older").fetchSemanticsNodes().isEmpty() }
            compose.waitForIdle()
            val after = compose.onNodeWithTag("event:$seq").fetchSemanticsNode().boundsInRoot.top
            measurements += "$page,$seq,$after"
        }
        File(evidence, "extreme-prepend.csv").writeText("page,seq,afterPx\n"+measurements.joinToString("\n")+"\n")
        capture("extreme-history")
        val expected = compose.onNodeWithTag("event:96001").fetchSemanticsNode().boundsInRoot.top
        repeat(10) {
            compose.onNodeWithContentDescription("Back").performClick()
            awaitText("Long conversation")
            compose.onNodeWithText("Long conversation").performClick()
            compose.waitUntil(10_000) { compose.onAllNodesWithTag("event:96001").fetchSemanticsNodes().isNotEmpty() }
            val actual = compose.onNodeWithTag("event:96001").fetchSemanticsNode().boundsInRoot.top
            File(evidence, "extreme-switch-positions.csv").appendText("$it,$expected,$actual\n")
            assertTrue("Switch $it: anchor $expected -> $actual", kotlin.math.abs(actual-expected)/app.resources.displayMetrics.density <= 8f)
        }
        File(evidence, "extreme-switches.txt").writeText("10 directory/session switches; seq=96001; drift <= 8dp\n")
        compose.onNodeWithContentDescription("Jump to latest").performClick()
        awaitText("Message 99999", true)
    }

    /**
     * Real-device verification of iOS-parity load-newer pagination: scrolling the bottom of a detached
     * record window into view draws the centered spinner above the jump disc (no "Load newer messages"
     * button), fetches `after=` automatically without cascading, holds the reader's place steady, clears
     * once the live tail is reached, and lets Jump to latest skip the gap straight to the tail.
     */
    @Test fun loadNewerAutoLoadsOnScrollAndKeepsPosition() = journey("load-newer") {
        login(); control("{\"reset\":true,\"mode\":\"REVIEW\"}")
        openSession(); awaitActions()
        openRecord()
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("event:110").fetchSemanticsNodes().isNotEmpty() }
        compose.waitForIdle()
        assertTrue("no legacy Load newer messages button", compose.onAllNodesWithText("Load newer messages").fetchSemanticsNodes().isEmpty())
        assertTrue("jump disc shows while detached", compose.onAllNodesWithTag("transcript-jump").fetchSemanticsNodes().isNotEmpty())
        val statsBefore = stats()
        assertFalse("no eager after= fetch while at record anchor: $statsBefore", statsBefore.contains("after=219"))

        // Delay the first after= page long enough to observe and capture the spinner above the jump disc.
        control("{\"after_delay_ms\":2500}")
        val list = compose.onNodeWithTag("transcript-list")
        list.performScrollToNode(hasTestTag("transcript-load-newer"))
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("transcript-load-newer").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription("Loading newer messages…").assertIsDisplayed()
        assertTrue("still no Load newer messages button text", compose.onAllNodesWithText("Load newer messages").fetchSemanticsNodes().isEmpty())
        val beforeTop = screenTop(compose.onNodeWithTag("event:219"))
        capture("load-newer-loading")

        // Let the after=219 page land (220..419, after=419): event:219 stays steady and no cascade fires.
        compose.waitUntil(15_000) { compose.onAllNodesWithTag("event:220").fetchSemanticsNodes().isNotEmpty() }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("transcript-load-newer").fetchSemanticsNodes().isEmpty() }
        compose.waitForIdle()
        val afterTop = screenTop(compose.onNodeWithTag("event:219"))
        val driftDp = kotlin.math.abs(afterTop - beforeTop) / app.resources.displayMetrics.density
        File(evidence, "load-newer-drift.txt").writeText("beforePx=$beforeTop\nafterPx=$afterTop\ndriftDp=$driftDp\n")
        assertTrue("appending holds event:219 within 8dp (drift=${driftDp}dp)", driftDp <= 8f)
        capture("load-newer-appended")
        val statsMid = stats()
        assertTrue("first fetch used after=219", statsMid.contains("after=219"))
        assertFalse("must not cascade into after=419: $statsMid", statsMid.contains("after=419"))

        // Clear delay and scroll to the new bottom: loads after=419 (event:420, after=null) and clears spinner.
        control("{\"after_delay_ms\":0}")
        list.performScrollToNode(hasTestTag("transcript-tail"))
        compose.waitUntil(15_000) { stats().contains("after=419") }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("transcript-load-newer").fetchSemanticsNodes().isEmpty() }
        list.performScrollToNode(hasTestTag("event:420"))
        compose.onNodeWithText("Protected latest 420").assertIsDisplayed()
        capture("load-newer-tail")

        // From a detached record window, tapping Jump to latest skips the gap straight to the tail.
        openRecord("01a0cca7-8609-70ed-a0e2-d4b55b832b67")
        compose.waitUntil(10_000) { compose.onAllNodesWithTag("event:18").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithContentDescription("Jump to latest").performClick()
        compose.waitUntil(15_000) {
            compose.onAllNodesWithTag("event:18").fetchSemanticsNodes().isEmpty() &&
                compose.onAllNodesWithTag("transcript-load-newer").fetchSemanticsNodes().isEmpty()
        }
        list.performScrollToNode(hasTestTag("event:420"))
        compose.onNodeWithText("Protected latest 420").assertIsDisplayed()
    }

    private fun stats(): String = (URL("$server/__stats").openConnection() as HttpURLConnection).run {
        connectTimeout = 5_000; readTimeout = 5_000
        try { inputStream.bufferedReader().use { it.readText() } } finally { disconnect() }
    }

    private fun login() {
        compose.waitUntil(10_000) { app.session.state.value !is AuthState.Restoring }
        assertTrue(app.session.state.value is AuthState.SignedOut)
        control("{\"reset\":true}")
        compose.chooseServer(server)
        compose.onNodeWithText("Email").performTextReplacement("a06@example.test")
        compose.onNodeWithText("Password").performTextReplacement("a06-fixture-password")
        compose.pressSignIn()
        compose.waitUntil(15_000) { app.session.state.value is AuthState.SignedIn && app.realtime.state.value.directoryFresh }
    }
    private fun openSession() {
        awaitText("Long conversation")
        compose.onNodeWithText("Long conversation").performClick()
    }
    private fun openRecord(target: String = record) {
        compose.activityRule.scenario.onActivity { activity ->
            val original = activity.intent
            MainActivity::class.java.getDeclaredMethod("onNewIntent", Intent::class.java).apply { isAccessible = true }
                .invoke(activity, Intent(Intent.ACTION_VIEW, Uri.parse("orbit-session:$session?at=$target")).setClass(activity, MainActivity::class.java))
            activity.intent = original
        }
    }
    private fun scrollHistory() { compose.onNodeWithTag("transcript-list").performTouchInput { swipeDown(durationMillis = 500) } }
    private fun screenTop(node: SemanticsNodeInteraction): Float {
        val bounds = node.fetchSemanticsNode().boundsInWindow
        val location = IntArray(2)
        compose.runOnIdle { compose.activity.window.decorView.getLocationOnScreen(location) }
        val top = bounds.top + location[1]
        File(evidence, "screen-positions.txt").appendText("windowTop=${bounds.top} decorY=${location[1]} screenTop=$top\n")
        return top
    }
    /** The reader is up: the session's ⋯ in the bar (A05-3) has its session to act on. */
    private fun awaitActions() {
        compose.waitUntil(15_000) { compose.onAllNodes(hasContentDescription("Session actions") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
    }
    private fun awaitText(text: String, substring: Boolean = false) {
        compose.waitUntil(15_000) { compose.onAllNodesWithText(text, substring = substring).fetchSemanticsNodes().isNotEmpty() }
    }
    private fun control(body: String) {
        (URL("$server/__control").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"; doOutput = true; connectTimeout = 5_000; readTimeout = 5_000
            outputStream.use { it.write(body.toByteArray()) }; check(responseCode == 200); inputStream.close(); disconnect()
        }
    }
    private fun longPress(node: SemanticsNodeInteraction) {
        val bounds = node.fetchSemanticsNode().boundsInWindow
        val location = IntArray(2); compose.activity.window.decorView.getLocationOnScreen(location)
        val x = bounds.left + 35f + location[0]; val y = bounds.top + 22f + location[1]
        val time = SystemClock.uptimeMillis()
        File(evidence, "selection-input.txt").writeText("bounds=$bounds location=${location.toList()} x=$x y=$y toolType=FINGER\n")
        listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP).forEach { action ->
            val pointer = MotionEvent.PointerProperties().apply { id = 0; toolType = MotionEvent.TOOL_TYPE_FINGER }
            val coordinates = MotionEvent.PointerCoords().apply { this.x = x; this.y = y; pressure = 1f; size = 1f }
            val event = MotionEvent.obtain(time, SystemClock.uptimeMillis(), action, 1, arrayOf(pointer), arrayOf(coordinates),
                0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0)
            check(instrument.uiAutomation.injectInputEvent(event, true)); event.recycle()
            if (action == MotionEvent.ACTION_DOWN) {
                // Native injection does not advance Compose test delay time. Keep the finger down
                // while the controlled long-press timer elapses; manual device checks use wall time.
                instrument.waitForIdleSync()
                compose.waitForIdle()
                compose.mainClock.advanceTimeBy(900)
                SystemClock.sleep(800)
            }
        }
    }
    private fun copyFromNativeToolbar() {
        val automation = instrument.uiAutomation
        val info = automation.serviceInfo
        val oldFlags = info.flags
        info.flags = oldFlags or android.accessibilityservice.AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS or
            android.accessibilityservice.AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS
        automation.serviceInfo = info
        fun find(node: android.view.accessibility.AccessibilityNodeInfo?): android.view.accessibility.AccessibilityNodeInfo? {
            if (node == null) return null
            if (node.text?.toString() == "Copy" && node.viewIdResourceName?.startsWith("android:id/") == true) return node
            for (i in 0 until node.childCount) find(node.getChild(i))?.let { return it }
            return null
        }
        try {
            var found: android.view.accessibility.AccessibilityNodeInfo? = null
            compose.waitUntil(8_000) { found = automation.windows.firstNotNullOfOrNull { find(it.root) }; found != null }
            val label = found!!
            var button: android.view.accessibility.AccessibilityNodeInfo? = label
            while (button != null && !button.isClickable) button = button.parent
            File(evidence, "selection-action.txt").writeText("native_toolbar_id=${label.viewIdResourceName}\naction=ACTION_CLICK\n")
            assertTrue("Click the platform's Copy action", button?.performAction(android.view.accessibility.AccessibilityNodeInfo.ACTION_CLICK) == true)
        } finally { info.flags = oldFlags; automation.serviceInfo = info }
    }
    private fun capture(name: String) {
        SystemClock.sleep(300) // Let platform window/toolbar animations settle outside the Compose clock.
        val bitmap = instrument.uiAutomation.takeScreenshot()
        File(evidence, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }; bitmap.recycle()
    }
    private fun journey(name: String, block: () -> Unit) {
        instrument.sendStatus(0, Bundle().apply { putString("a06_pid", Process.myPid().toString()) })
        File(evidence, "identity.txt").writeText("sha=${BuildConfig.SOURCE_SHA}\ndirty=${BuildConfig.SOURCE_DIRTY}\nsdk=${Build.VERSION.SDK_INT}\n")
        try { block(); File(evidence, "$name-result.txt").writeText("PASS\n") }
        catch (failure: Throwable) { capture("$name-failure"); File(evidence, "$name-result.txt").writeText(failure.stackTraceToString()); throw failure }
        finally { control("{\"stream\":false,\"denial\":0}"); runBlocking { app.session.logout() } }
    }
}

package io.orbitd.android.reader

import android.graphics.Bitmap
import android.os.Bundle
import android.os.ParcelFileDescriptor
import android.os.Process
import android.os.SystemClock
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import io.orbitd.android.BuildConfig
import io.orbitd.android.MainActivity
import io.orbitd.android.OrbitApplication
import io.orbitd.android.auth.chooseServer
import io.orbitd.android.auth.pressSignIn
import io.orbitd.android.cards.CardFocus
import io.orbitd.android.core.auth.AuthState
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A scheduled run's opening turn as its card, on a device over scripts/transcript-fixture.py's SCHEDULED_RUN mode (a loopback
 * fixture, not a deployment; docs/mocks/scheduled-run-opening-card): the whole card — head, facts, prompt, links, footnote and
 * the raw disclosure — folded and expanded, light and dark, two shots a state where the card is taller than the screen, plus one
 * with the verbatim turn open. Scrolls go through CardFocus.bringIn, the app's own door for bringing a card into view, so they
 * count as no drag of the reader's: the jump disc stays away and the night-mode recreate restores no off-tail bookmark (whose
 * row highlight framed the first revision's dark captures). Screenshots land in files/a06-reader, where
 * reader-device-test.sh collects them.
 */
@RunWith(AndroidJUnit4::class)
class ScheduledRunCardDeviceTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val instrument get() = InstrumentationRegistry.getInstrumentation()
    private val app get() = instrument.targetContext.applicationContext as OrbitApplication
    private val server get() = InstrumentationRegistry.getArguments().getString("a06_server") ?: "http://127.0.0.1:18766"
    private val evidence get() = File(app.filesDir, "a06-reader").also { it.mkdirs() }
    private val session = "01a0cca7-8609-70ed-a0e2-d4b55b832b60"
    private val card = hasAnyAncestor(hasTestTag("event:1"))

    @Test fun theOpeningTurnIsTheScheduledRunStartedCard() {
        instrument.sendStatus(0, Bundle().apply { putString("a06_pid", Process.myPid().toString()) })
        File(evidence, "identity.txt").writeText("sha=${BuildConfig.SOURCE_SHA}\ndirty=${BuildConfig.SOURCE_DIRTY}\nsdk=${android.os.Build.VERSION.SDK_INT}\n")
        try {
            login()
            control("{\"reset\":true,\"mode\":\"SCHEDULED_RUN\"}")
            awaitText("Long conversation")
            compose.onNodeWithText("Long conversation").performClick()
            awaitText("I'll work out the target business day first")
            awaitSettled()
            // An earlier run's reading bookmark can reopen the session off its tail (the disc, and the restored row's
            // highlight): the reader's own jump back clears both before the captures.
            jumpToTailIfOffered()

            // Folded, light: the whole card in two shots — its head and facts from the top, its prompt, links, footnote and the
            // raw disclosure's fold at the tail. Never the reader's bubble.
            File(evidence, "probe.txt").writeText("at open: disc=${discShown()}\n")
            bringTo(hasTestTag("turn-scheduled-run"), toTop = true)
            File(evidence, "probe.txt").appendText("after first bringTo: disc=${discShown()}\n")
            listOf("Scheduled run started", "Run 17", "EU-TTP readiness check, 18:00 daily",
                "Asked: “Create scheduled tasks separately for US_TTP, EU_TTP, and SG with app_id = 55”",
                "Last run", "No change · Sep 27", "Already reported", "+2 more", "Note").forEach { word ->
                assertTrue("folded top says: $word", exists(hasText(word, substring = true) and card))
            }
            listOf("You", "Copy message", "<scheduled-run>").forEach { word ->
                assertTrue("no $word on the card's turn", !exists(hasText(word, substring = true) and card))
            }
            capture("01-folded-light-top")
            bringTo(hasText("Show what the agent was handed") and card)
            listOf("Prompt", "Show details", "Open the scheduled task ↗",
                "Run 17 · planned 18:00 Asia/Singapore").forEach { word ->
                assertTrue("folded bottom says: $word", exists(hasText(word, substring = true) and card))
            }
            capture("02-folded-light-bottom")

            // Expanded, light: every key with its first-reported day, the note and prompt unfolded.
            click(hasText("Show details") and card)
            bringTo(hasTestTag("turn-scheduled-run"), toTop = true)
            listOf("Hide details", "olap-ready:euttp:app55:20260910", "baseline", "Sep 18", "Sep 14", "+1 more").forEach { word ->
                assertTrue("expanded top says: $word", exists(hasText(word, substring = true) and card))
            }
            capture("03-expanded-light-top")
            bringTo(hasText("Show what the agent was handed") and card)
            capture("04-expanded-light-bottom")

            // The turn the agent was handed, verbatim, behind its disclosure.
            click(hasText("Show what the agent was handed") and card)
            bringTo(hasTestTag("record:1:scheduledRun:raw:words"))
            listOf("The person asked:", "Run 17 of \"EU-TTP readiness check, 18:00 daily\"").forEach { word ->
                assertTrue("raw says: $word", exists(hasText(word, substring = true)))
            }
            capture("05-expanded-light-raw")
            click(hasText("Show what the agent was handed") and card)
            click(hasText("Hide details") and card)

            // Dark. The recreate opens at the tail; the card is expanded again before its shots, as a returning reader opens it.
            shell("cmd uimode night yes")
            awaitCompose("I'll work out the target business day first")
            awaitSettled()
            jumpToTailIfOffered()
            click(hasText("Show details") and card)
            bringTo(hasTestTag("turn-scheduled-run"), toTop = true)
            assertTrue("dark expanded shows the head", exists(hasText("Scheduled run started") and card))
            assertTrue("dark expanded shows a key's day", exists(hasText("Sep 18") and card))
            capture("06-expanded-dark-top")
            bringTo(hasText("Show what the agent was handed") and card)
            capture("07-expanded-dark-bottom")

            // Dark, folded.
            click(hasText("Hide details") and card)
            bringTo(hasTestTag("turn-scheduled-run"), toTop = true)
            assertTrue("dark folded shows the head", exists(hasText("Scheduled run started") and card))
            capture("08-folded-dark-top")
            bringTo(hasText("Show what the agent was handed") and card)
            capture("09-folded-dark-bottom")

            File(evidence, "scheduled-run-result.txt").writeText("PASS\n")
        } catch (failure: Throwable) {
            capture("scheduled-run-failure")
            File(evidence, "scheduled-run-result.txt").writeText(failure.stackTraceToString())
            throw failure
        } finally {
            shell("cmd uimode night no")
            control("{\"stream\":false,\"denial\":0}")
            runBlocking { app.session.logout() }
        }
    }

    /** Scrolls until [target] shows, through the app's own bring-into-view door: not the reader's drag, so the jump disc stays
     * away and no off-tail bookmark is saved for a recreate to highlight. The hold is engaged before any scroll — an
     * unguarded one would count as the reader's and wake the disc. [toTop] then drags the transcript down — the same door,
     * so it is still no drag — until the list's first row sits at the viewport's top: the reverse-anchored list aligns a
     * scrolled-to row by its foot, which cuts the card's head away otherwise. */
    private fun bringTo(target: SemanticsMatcher, toTop: Boolean = false) {
        // The hold engages on the main thread, where the reader reads it for every scroll; a hold taken on another thread
        // races that read and a scroll slips through as the reader's own drag (the disc and the off-tail bookmark return).
        // And it outlasts the injection: a swipe's fling lands after it returns, and that fling is a scroll too.
        val engaged = kotlinx.coroutines.CompletableDeferred<Unit>()
        val release = kotlinx.coroutines.CompletableDeferred<Unit>()
        kotlinx.coroutines.MainScope().launch { CardFocus.bringIn(session) { engaged.complete(Unit); release.await() } }
        runBlocking { engaged.await() }
        File(evidence, "probe.txt").appendText("bringTo($target): holdActive=${CardFocus.bringing(session)}\n")
        try {
            compose.onNodeWithTag("transcript-list").performScrollToNode(target)
            compose.waitForIdle()
            if (toTop) {
                repeat(3) {
                    compose.onNodeWithTag("transcript-list").performTouchInput { swipeDown(durationMillis = 300) }
                    compose.waitForIdle()
                }
            }
            SystemClock.sleep(900) // Every fling and the clamped swipes' stretch overscroll settle under the hold.
        } finally { release.complete(Unit) }
    }

    private fun click(target: SemanticsMatcher) {
        bringTo(target)
        compose.onNode(target).performClick()
        compose.waitForIdle()
        SystemClock.sleep(700) // Let the press ripple and any focus pill settle before the next capture.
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

    private fun discShown(): Boolean =
        runCatching { compose.onAllNodesWithContentDescription("Jump to latest").fetchSemanticsNodes().isNotEmpty() }
            .getOrDefault(false)

    /** The floating disc's own press, when it is offered: back to the tail, following again, no restored row to highlight.
     * A restored reading bookmark turns it on a beat after the transcript seeds, so wait for it rather than check once. */
    private fun jumpToTailIfOffered() {
        compose.waitForIdle()
        val offered = runCatching {
            compose.waitUntil(4_000) {
                runCatching { compose.onAllNodesWithContentDescription("Jump to latest").fetchSemanticsNodes().isNotEmpty() }
                    .getOrDefault(false)
            }
        }.isSuccess
        if (offered) {
            compose.onNodeWithContentDescription("Jump to latest").performClick()
            compose.waitForIdle()
            SystemClock.sleep(400)
        }
    }

    /** Everything drawn, and the stream reconnected: no "Reconnecting" bar in a capture. */
    private fun awaitSettled() {
        compose.waitUntil(20_000) {
            runCatching { compose.onAllNodesWithText("Reconnecting", substring = true).fetchSemanticsNodes().isEmpty() }.getOrDefault(false)
        }
        compose.waitForIdle()
    }

    /** [awaitText] across the night-mode recreate, whose window has no compose hierarchy for a moment. */
    private fun awaitCompose(text: String) {
        compose.waitUntil(20_000) {
            runCatching { compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() }.getOrDefault(false)
        }
    }

    private fun exists(matcher: SemanticsMatcher) = compose.onAllNodes(matcher, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
    private fun awaitText(text: String) {
        compose.waitUntil(15_000) { compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() }
    }
    private fun control(body: String) {
        (URL("$server/__control").openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"; doOutput = true; connectTimeout = 5_000; readTimeout = 5_000
            outputStream.use { it.write(body.toByteArray()) }; check(responseCode == 200); inputStream.close(); disconnect()
        }
    }
    private fun shell(command: String): String =
        ParcelFileDescriptor.AutoCloseInputStream(instrument.uiAutomation.executeShellCommand(command)).bufferedReader().use { it.readText() }
    private fun capture(name: String) {
        SystemClock.sleep(300) // Let platform window/toolbar animations settle outside the Compose clock.
        val bitmap = instrument.uiAutomation.takeScreenshot()
        File(evidence, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }
}

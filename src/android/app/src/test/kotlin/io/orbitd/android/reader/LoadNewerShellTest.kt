package io.orbitd.android.reader

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.compose.ui.test.*
import io.orbitd.android.composer.ComposerShell
import io.orbitd.android.composer.ComposerShellApplication
import io.orbitd.android.composer.ComposerShellTest
import io.orbitd.android.core.net.ApiResponse
import java.io.File
import java.time.Instant
import kotlinx.coroutines.CompletableDeferred
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Mirrors iOS `ConsoleView` (.bottom when detached): the bottom of a detached transcript window draws
 * a centered spinner instead of a "Load newer messages" text button, stays un-fetched while the reader
 * reads higher in the window, fetches automatically when scrolled into view, keeps the reader's place
 * steady without cascading into another page, and clears once the live tail is reached (or jumped to).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = ComposerShellApplication::class, qualifiers = "w393dp-h852dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class LoadNewerShellTest : ComposerShellTest() {
    private val record = "34A06fLoadNewerRecord1"
    private val now = Instant.now()

    private fun event(seq: Int) = buildJsonObject {
        put("type", if (seq % 2 == 1) "user" else "assistant")
        put("seq", seq)
        put("ts", now.minusSeconds(120L + (80 - seq) * 30L).toString())
        put("payload", buildJsonObject { put("text", "History message $seq\n\nLong enough to take vertical space in the transcript list.") })
    }

    private fun pageJson(from: Int, to: Int, hasMore: Boolean = false, after: Int? = null, anchorSeq: Int? = null) = buildJsonObject {
        put("events", JsonArray((from..to).map(::event)))
        put("hasMore", hasMore)
        if (after != null) put("after", after)
        if (anchorSeq != null) put("anchor", buildJsonObject {
            put("kind", "event")
            put("id", record)
            put("seq", anchorSeq)
        })
    }.toString()

    private fun afterCalls() = ComposerShell.calls.filter { it.contains("events/page?after=") }

    private fun shot(name: String) {
        compose.waitForIdle()
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888).also { view.draw(Canvas(it)) }
        val file = File(System.getProperty("user.dir"), "build/evidence/load-newer/$name.png").also { it.parentFile?.mkdirs() }
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun scrollingToBottomAutoLoadsNewerPageAndKeepsPositionWithoutCascade() {
        val newerGate = CompletableDeferred<Unit>()
        ComposerShell.answers["GET sessions/${ComposerShell.SESSION}/events/page"] = {
            val last = ComposerShell.calls.last()
            val body = when {
                last.contains("around=") -> pageJson(1, 30, hasMore = false, after = 30, anchorSeq = 5)
                last.contains("after=30") -> pageJson(31, 60, hasMore = false, after = 60)
                last.contains("after=60") -> pageJson(61, 80, hasMore = false, after = null)
                last.contains("after=80") -> """{"events":[],"hasMore":false}"""
                else -> pageJson(61, 80, hasMore = true)
            }
            ApiResponse(200, body.encodeToByteArray())
        }

        signIn()
        open("orbit-session:${ComposerShell.SESSION}?at=$record")
        await { has(hasTestTag("event:5")) }
        repeat(3) { compose.mainClock.advanceTimeBy(100); compose.waitForIdle() }

        // Reading near the record: no legacy "Load newer messages" button and no eager after= fetch.
        assertFalse("legacy text button is gone", has(hasText("Load newer messages")))
        assertTrue("staying above the gap fires no after= fetch: ${afterCalls()}", afterCalls().isEmpty())
        assertTrue("jump disc stays available while detached", has(hasTestTag("transcript-jump")))

        // Hold the next page fetch so we can verify the spinner and position while in flight.
        ComposerShell.pageGate = newerGate

        // Scroll down until the bottom spinner comes into view.
        compose.onNodeWithTag("transcript-list").performScrollToNode(hasTestTag("transcript-load-newer"))

        await { has(hasTestTag("transcript-load-newer")) && afterCalls().size == 1 }
        assertTrue("spinner exposes TalkBack description", has(hasContentDescription("Loading newer messages…")))
        assertFalse("no Load newer messages button text", has(hasText("Load newer messages")))
        val beforeTop = compose.onNodeWithTag("event:30").fetchSemanticsNode().boundsInWindow.top
        compose.mainClock.advanceTimeBy(450)
        shot("01-loading-newer")

        // Release the newer page: event:30 stays steady and no second after= cascade fires.
        ComposerShell.pageGate = null
        newerGate.complete(Unit)
        await { !has(hasTestTag("transcript-load-newer")) }
        repeat(3) { compose.mainClock.advanceTimeBy(100); compose.waitForIdle() }

        val afterTop = compose.onNodeWithTag("event:30").fetchSemanticsNode().boundsInWindow.top
        val driftDp = kotlin.math.abs(afterTop - beforeTop) / compose.density.density
        assertTrue("appending holds event:30 within 8dp (drift=${driftDp}dp)", driftDp <= 8f)
        assertEquals("only one newer page fetched without cascading: ${afterCalls()}", 1, afterCalls().size)
        assertTrue("first fetch used after=30", afterCalls().single().contains("after=30"))
        assertTrue("next page event is now below event:30", has(hasTestTag("event:31")))
        shot("02-after-append")

        // Scrolling down to the new bottom loads the final page (after=null) and clears the spinner.
        compose.onNodeWithTag("transcript-list").performScrollToNode(hasTestTag("transcript-tail"))
        await { afterCalls().size == 2 }
        assertTrue("second fetch used after=60", afterCalls().last().contains("after=60"))
        await { !has(hasTestTag("transcript-load-newer")) }
        compose.onNodeWithTag("transcript-list").performScrollToNode(hasTestTag("event:80"))
        await { has(hasTestTag("event:80")) }
        assertFalse("spinner disappears once the live tail is reached", has(hasTestTag("transcript-load-newer")))
    }

    @Test fun jumpToLatestFromDetachedWindowSkipsGapAndReachesTail() {
        ComposerShell.answers["GET sessions/${ComposerShell.SESSION}/events/page"] = {
            val last = ComposerShell.calls.last()
            val body = when {
                last.contains("around=") -> pageJson(1, 30, hasMore = false, after = 30, anchorSeq = 5)
                last.contains("after=80") -> """{"events":[],"hasMore":false}"""
                else -> pageJson(61, 80, hasMore = true)
            }
            ApiResponse(200, body.encodeToByteArray())
        }

        signIn()
        open("orbit-session:${ComposerShell.SESSION}?at=$record")
        await { has(hasTestTag("event:5")) && has(hasTestTag("transcript-jump")) }

        compose.onNodeWithContentDescription("Jump to latest").performClick()
        await { has(hasTestTag("event:80")) && !has(hasTestTag("transcript-jump")) }
        assertFalse("spinner is gone at the live tail", has(hasTestTag("transcript-load-newer")))
        assertTrue("jump to latest did not page forward through the gap", afterCalls().isEmpty())
    }
}

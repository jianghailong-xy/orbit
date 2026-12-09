package io.orbitd.android.reader

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.compose.ui.geometry.Offset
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
 * Mirrors iOS `ConsoleView` (.loadOlder): the top of a transcript with earlier history draws a centered
 * spinner instead of a "Load earlier messages" text button, stays un-fetched while the reader stays at
 * the live tail, fetches automatically when scrolled into view, holds the pre-prepend anchor steady,
 * and stops without cascading into another page.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = ComposerShellApplication::class, qualifiers = "w393dp-h852dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class LoadEarlierShellTest : ComposerShellTest() {
    private val now = Instant.now()
    private fun event(seq: Int) = buildJsonObject {
        put("type", if (seq % 2 == 1) "user" else "assistant")
        put("seq", seq)
        put("ts", now.minusSeconds(120L + (80 - seq) * 30L).toString())
        put("payload", buildJsonObject { put("text", "History message $seq\n\nLong enough to take vertical space in the transcript list.") })
    }

    private fun pageJson(from: Int, to: Int, hasMore: Boolean) = buildJsonObject {
        put("events", JsonArray((from..to).map(::event)))
        put("hasMore", hasMore)
    }.toString()

    private fun beforeCalls() = ComposerShell.calls.filter { it.contains("events/page?") && it.contains("before=") }

    private fun shot(name: String) {
        compose.waitForIdle()
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888).also { view.draw(Canvas(it)) }
        val file = File(System.getProperty("user.dir"), "build/evidence/load-earlier/$name.png").also { it.parentFile?.mkdirs() }
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun scrollingToTopAutoLoadsEarlierPageAndPinsAnchorWithoutCascade() {
        val olderGate = CompletableDeferred<Unit>()
        ComposerShell.answers["GET sessions/${ComposerShell.SESSION}/events/page"] = {
            val last = ComposerShell.calls.last()
            val body = when {
                last.contains("before=51") -> pageJson(26, 50, hasMore = true)
                last.contains("before=26") -> pageJson(1, 25, hasMore = false)
                else -> pageJson(51, 80, hasMore = true)
            }
            ApiResponse(200, body.encodeToByteArray())
        }

        signIn()
        openSession()
        await { has(hasTestTag("event:80")) }
        repeat(3) { compose.mainClock.advanceTimeBy(100); compose.waitForIdle() }

        // At the tail: no legacy "Load earlier messages" button and no eager before= fetch.
        assertFalse("legacy text button is gone", has(hasText("Load earlier messages")))
        assertTrue("staying at the tail fires no before= fetch: ${beforeCalls()}", beforeCalls().isEmpty())

        // Hold the next page fetch so we can verify the spinner and pre-prepend anchor while in flight.
        ComposerShell.pageGate = olderGate

        // Drag up so the reader unpins, then scroll to the top spinner.
        compose.onNodeWithTag("transcript-list").performTouchInput {
            down(center)
            moveBy(Offset(0f, 300f))
            up()
        }
        compose.waitForIdle()
        compose.onNodeWithTag("transcript-list").performScrollToNode(hasTestTag("transcript-load-older"))

        await { has(hasTestTag("transcript-load-older")) && beforeCalls().size == 1 }
        assertTrue("spinner exposes TalkBack description", has(hasContentDescription("Loading earlier messages")))
        assertFalse("no Load earlier messages button text", has(hasText("Load earlier messages")))
        val beforeTop = compose.onNodeWithTag("event:51").fetchSemanticsNode().boundsInWindow.top
        compose.mainClock.advanceTimeBy(450)
        shot("01-loading-earlier")

        // Release the older page: event:51 stays pinned and no second before= cascade fires.
        ComposerShell.pageGate = null
        olderGate.complete(Unit)
        await { !has(hasTestTag("transcript-load-older")) }
        repeat(3) { compose.mainClock.advanceTimeBy(100); compose.waitForIdle() }

        val afterTop = compose.onNodeWithTag("event:51").fetchSemanticsNode().boundsInWindow.top
        val driftDp = kotlin.math.abs(afterTop - beforeTop) / compose.density.density
        assertTrue("prepending holds anchor event:51 within 8dp (drift=${driftDp}dp)", driftDp <= 8f)
        assertEquals("only one older page fetched without cascading: ${beforeCalls()}", 1, beforeCalls().size)
        assertTrue("first fetch used before=51", beforeCalls().single().contains("before=51"))
        shot("02-after-prepend")

        // Scrolling to the new top loads the final page (hasMore=false) and clears the spinner.
        compose.onNodeWithTag("transcript-list").performScrollToIndex(0)
        await { beforeCalls().size == 2 }
        await { !has(hasTestTag("transcript-load-older")) }
        compose.onNodeWithTag("transcript-list").performScrollToIndex(0)
        await { has(hasTestTag("event:1")) }
        assertFalse("spinner disappears once the start of history is loaded", has(hasTestTag("transcript-load-older")))
    }

    @Test fun retryAfterFailedOlderFetchResumesLoadingWhileAtTop() {
        var failNextBefore = true
        ComposerShell.answers["GET sessions/${ComposerShell.SESSION}/events/page"] = {
            val last = ComposerShell.calls.last()
            when {
                last.contains("before=51") && failNextBefore -> {
                    failNextBefore = false
                    ApiResponse(503, """{"error":"temporary"}""".encodeToByteArray())
                }
                last.contains("before=51") -> ApiResponse(200, pageJson(1, 50, hasMore = false).encodeToByteArray())
                else -> ApiResponse(200, pageJson(51, 80, hasMore = true).encodeToByteArray())
            }
        }

        signIn()
        openSession()
        await { has(hasTestTag("event:80")) }
        repeat(3) { compose.mainClock.advanceTimeBy(100); compose.waitForIdle() }

        compose.onNodeWithTag("transcript-list").performTouchInput {
            down(center)
            moveBy(Offset(0f, 300f))
            up()
        }
        compose.waitForIdle()
        compose.onNodeWithTag("transcript-list").performScrollToNode(hasTestTag("transcript-load-older"))

        await { beforeCalls().size == 1 && has(hasText("Couldn't load messages")) }
        repeat(3) { compose.mainClock.advanceTimeBy(100); compose.waitForIdle() }
        assertEquals("failed older fetch does not loop without user retry", 1, beforeCalls().size)

        compose.onNodeWithText("Retry").performClick()
        await { beforeCalls().size == 2 && !has(hasTestTag("transcript-load-older")) }
        compose.onNodeWithTag("transcript-list").performScrollToIndex(0)
        await { has(hasTestTag("event:1")) }
    }
}

package io.orbitd.android.reader

import androidx.activity.compose.setContent
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.realtime.RunEvent
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** iOS `StreamRevealTests`, and the composable that paces it. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class)
class StreamRevealTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private fun draft(text: String) = StreamedReply("", text)
    private fun row(text: String, seq: Long, type: String = "assistant") =
        TranscriptRow(RunEvent(type, seq, buildJsonObject { put("text", text) }, "t1", "2027-01-01T00:00:00Z"))

    /** One publish, as the composable makes it: the length then on screen. */
    private fun StreamReveal.draw(reply: StreamedReply): Int {
        if (held(reply) == null) settle(reply) else advance(reply)
        return held(reply)?.length ?: reply.text.length
    }

    @Test fun textAtAReadablePaceIsShownAsItComes() {
        val reveal = StreamReveal()
        for (n in 60..600 step 60) assertEquals(n, reveal.draw(draft("a".repeat(n))))
    }

    @Test fun aBurstIsSpreadOverEvenStepsAndEndsWhole() {
        val reveal = StreamReveal()
        val full = draft("建议同时建立".repeat(50))
        assertEquals((30..300 step 30).toList(), List(10) { reveal.draw(full) })
        assertNull(reveal.held(full))
    }

    @Test fun moreTextMidBurstNeverFallsFurtherBehindThanASecond() {
        val reveal = StreamReveal()
        for (n in 1..40) assertTrue(n * 100 - reveal.draw(draft("a".repeat(n * 100))) <= 1_000)
    }

    @Test fun whatIsNotABurstIsShownWhole() {
        val long = "a".repeat(300)
        assertEquals("a finished reply first seen finished", 300, StreamReveal().draw(StreamedReply("", long, 3)))
        assertEquals("a session opened mid-reply", 5_000, StreamReveal().draw(draft("a".repeat(5_000))))
        val rewritten = StreamReveal().apply { draw(draft(long)) }
        assertNull(rewritten.held(StreamedReply("", "The finished reply reads otherwise.", 4)))
    }

    @Test fun aReconnectTakesNoTextBackAndTheNextReplyStartsAfresh() {
        val reveal = StreamReveal()
        reveal.draw(draft("a".repeat(100)))
        reveal.draw(draft("a".repeat(200)))
        assertEquals(190, reveal.draw(draft("a".repeat(190))))
        assertEquals(210, reveal.draw(draft("a".repeat(390))))
        assertEquals(30, reveal.draw(draft("b".repeat(300))))
    }

    @Test fun aStepNeverEndsInsideAnEmoji() {
        val reveal = StreamReveal()
        val full = draft("a" + "😀".repeat(100))
        repeat(9) { reveal.draw(full); reveal.held(full)?.let { assertTrue(!it.last().isHighSurrogate()) } }
    }

    private var drafts by mutableStateOf(emptyMap<String, String>())
    private var rows by mutableStateOf(emptyList<TranscriptRow>())
    private var follows by mutableStateOf(true)
    private val drawn = mutableListOf<StreamedReply?>()

    private fun show() {
        compose.mainClock.autoAdvance = false
        compose.runOnUiThread { compose.activity.setContent { drawn += rememberRevealedReply("s", drafts, rows, follows) } }
        compose.mainClock.advanceTimeByFrame()
    }

    private fun change(block: () -> Unit) {
        compose.runOnUiThread { drawn.clear(); block(); Snapshot.sendApplyNotifications() }
        // The change is drawn on the frame after the one that hears of it.
        repeat(2) { compose.mainClock.advanceTimeByFrame() }
    }

    @Test fun aReplyThatFinishesMidBurstKeepsAppearingFromWhereItWas() {
        show()
        change { drafts = mapOf("" to "a".repeat(100)) }
        change { drafts = mapOf("" to "a".repeat(400)) }
        compose.mainClock.advanceTimeBy(250)
        val before = drawn.last()!!.text.length
        assertTrue("$before", before in 130..220)
        change { drafts = emptyMap(); rows = listOf(row("a".repeat(400), 9)) }
        // Never whole for a frame, nor shorter than it was.
        assertTrue("$drawn", drawn.all { it != null && it.seq == 9L && it.text.length >= before })
        compose.mainClock.advanceTimeBy(1_500)
        assertNull(drawn.last())
        val lengths = drawn.filterNotNull().map { it.text.length }
        assertEquals(lengths.sorted(), lengths)
    }

    @Test fun aRowAfterTheReplyOrAReaderWhoScrolledUpGetsItWhole() {
        show()
        change { drafts = mapOf("" to "a".repeat(400)) }
        assertTrue(drawn.last() != null)
        change { follows = false }
        assertNull(drawn.last())
        change { follows = true }
        assertNull(drawn.last())
        change { drafts = mapOf("" to "a".repeat(800)) }
        assertTrue(drawn.last() != null)
        change { drafts = emptyMap(); rows = listOf(row("a".repeat(800), 5), row("next", 6, "user")) }
        assertNull(drawn.last())
    }
}

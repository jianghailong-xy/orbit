package io.orbitd.android.reader

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.compose.setContent
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.auth.AccountKey
import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.guests.GuestConversation
import io.orbitd.android.core.guests.GuestQueuedMessage
import io.orbitd.android.core.guests.GuestSession
import io.orbitd.android.core.guests.GuestState
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.ui.OrbitTheme
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The messages a shared session still has waiting to be delivered (the guest door head's `queued`; web GuestSessionPage
 * `othersQueued`), drawn by the production [GuestConversationView] on a 411 dp phone: after the transcript, each as the user bubble its
 * echo will be — the owner's headed as the owner's echo is, an outsider's `From <name>` — with "Queued" under it; one whose echo is
 * already in the transcript is drawn once. PNGs go under `app/build/evidence/guest-queued-messages-android/`, not committed.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class GuestQueuedMessagesShotsTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val handle = SessionHandle::class.java.getConstructor(AccountKey::class.java).newInstance(AccountKey("https://orbit.example/", "bo"))
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    @After fun stop() = scope.cancel()

    /** A guest door that answers every read with nothing new: the view stays on the root it was given. */
    private object Door : OrbitApi {
        override suspend fun request(handle: SessionHandle, request: ApiRequest) = ApiResponse(200, "[]".encodeToByteArray())
    }

    private fun queued(turnId: String, content: String, from: JsonObject? = null) =
        GuestQueuedMessage(turnId, content, "2026-12-17T10:00:00.000Z", emptyList(), from)

    private fun sender(source: String, name: String) = buildJsonObject { put("source", source); put("name", name) }

    private fun show(events: List<RunEvent>, queued: List<GuestQueuedMessage>) {
        val root = GuestSession("Weekly report page", "Ana", GuestState(runState = "QUEUED", lifecycleState = "OPEN"), events, false, queued)
        val model = GuestConversation(Door, handle, "34A", "Bo", scope, initial = root)
        compose.runOnUiThread { compose.activity.setContent { OrbitTheme(darkTheme = false) {
            Surface(color = MaterialTheme.colorScheme.background) { GuestConversationView(model) }
        } } }
        compose.waitForIdle()
    }

    private fun count(matcher: SemanticsMatcher) = compose.onAllNodes(matcher, useUnmergedTree = true).fetchSemanticsNodes().size
    private val tagged = hasTestTag("guest-others-queued")

    @Test fun anEmptyTranscriptWhoseOpeningIsQueuedDrawsTheOpeningTaggedQueued() {
        show(emptyList(), listOf(queued("q1", "Build the weekly report page, with totals per project and a chart of the last eight weeks.")))
        assertEquals(1, count(tagged))
        compose.onNode(hasText("Build the weekly report page, with totals per project and a chart of the last eight weeks.") and hasAnyAncestor(tagged),
            useUnmergedTree = true).assertIsDisplayed()
        compose.onNode(hasText("Queued") and hasAnyAncestor(tagged), useUnmergedTree = true).assertIsDisplayed()
        // The owner's message is headed as the owner's echo is on this page.
        compose.onNode(hasText("Ana") and hasAnyAncestor(tagged), useUnmergedTree = true).assertExists()
        shot("1-opening-queued")
    }

    @Test fun eachQueuedMessageKeepsItsEchosAttribution() {
        show(emptyList(), listOf(queued("q1", "Build the report"), queued("q2", "Add a chart", sender("FEISHU", "Dee")),
            queued("q3", "And totals", sender("ORBIT_GUEST", "Cy"))))
        assertEquals(3, count(tagged))
        assertEquals(3, count(hasText("Queued") and hasAnyAncestor(tagged)))
        compose.onNode(hasText("From Feishu · Dee") and hasAnyAncestor(tagged), useUnmergedTree = true).assertExists()
        compose.onNode(hasText("From Cy") and hasAnyAncestor(tagged), useUnmergedTree = true).assertExists()
        // The reader's own words are never listed as someone else's: one named as the reader is left to the reader's own list.
        assertEquals(0, count(hasText("You") and hasAnyAncestor(tagged)))
        shot("2-attribution")
    }

    @Test fun aQueuedMessageWhoseEchoIsInTheTranscriptIsDrawnOnce() {
        val echo = RunEvent("user", 1, Wire.json.parseToJsonElement("""{"text":"Build the report"}"""), "q1", "2026-12-17T10:00:05Z")
        show(listOf(echo), listOf(queued("q1", "Build the report"), queued("q2", "Then the chart")))
        assertEquals(1, count(hasText("Build the report")))
        assertEquals(0, count(hasText("Build the report") and hasAnyAncestor(tagged)))
        assertEquals(1, count(tagged))
        compose.onNode(hasText("Then the chart") and hasAnyAncestor(tagged), useUnmergedTree = true).assertExists()
        shot("3-echo-drawn-once")
    }

    @Test fun theReadersOwnMessageFromTheHeadIsNotDrawnAsSomeoneElses() {
        show(emptyList(), listOf(queued("q1", "Mine", sender("ORBIT_GUEST", "Bo")), queued("q2", "The owner's")))
        assertEquals(1, count(tagged))
        assertEquals(0, count(hasText("Mine")))
    }

    private val output = File("build/evidence/guest-queued-messages-android").apply { mkdirs() }

    private fun shot(name: String) {
        compose.waitForIdle()
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        val pixels = IntArray(bitmap.width * bitmap.height).also { bitmap.getPixels(it, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height) }
        assertTrue("$name: the shot is blank", pixels.any { it != 0 })
        File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}

package io.orbitd.android.reader

import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.composer.GUEST_PLUS_DESCRIPTION
import io.orbitd.android.core.auth.AccountKey
import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.guests.GuestConversation
import io.orbitd.android.core.guests.GuestSession
import io.orbitd.android.core.guests.GuestState
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.management.LocalPromptOptimizer
import io.orbitd.android.ui.OrbitTheme
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The guest view's composer in its guest role (project 3504qZwKVUy7ccEQYo3HR, D1–D4; web GuestSessionPage + SessionComposer
 * role="guest"), drawn by the production [GuestConversationView] over a guest door fixture on a 411 dp phone: idle with the limits
 * line and none of the owner's limit-setting controls, the ✦ card from the guest route, the daily limit, a reply-to quote, and the
 * guest's own queued message with Steer and Cancel. PNGs (and each one's semantics) go under
 * `app/build/evidence/guest-composer-role-android/`, not committed; a shot that drew nothing fails.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class GuestComposerRoleShotsTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val handle = SessionHandle::class.java.getConstructor(AccountKey::class.java).newInstance(AccountKey("https://orbit.example/", "bo"))
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    @After fun stop() = scope.cancel()

    /** What the guest door was asked, and its answers by route. */
    private class Door(val routes: MutableMap<String, Pair<Int, String>>) : OrbitApi {
        val asked = mutableListOf<Pair<String, JsonObject?>>()
        override suspend fun request(handle: SessionHandle, request: ApiRequest): ApiResponse {
            val route = "${request.method} ${request.path.joinToString("/")}"
            asked += route to request.body?.decodeToString()?.let { Wire.json.parseToJsonElement(it) as JsonObject }
            val (status, body) = routes[route] ?: (200 to "[]")
            return ApiResponse(status, body.encodeToByteArray()).requireSuccess()
        }
    }

    private val optimization = """{"segments":[{"text":"Before we ship, please add a CSV export ","added":false},
        {"text":"to the weekly report page the owner's agent built in the last turn","added":true},{"text":", with the same columns.","added":false}],
        "language":"en","contextUsed":[{"kind":"TURNS","count":6}]}"""

    private fun door() = Door(mutableMapOf(
        "POST guest-sessions/34A/prompt-optimizations" to (200 to optimization),
        "POST guest-sessions/34A/turns" to (201 to """{"turnId":"T","revived":false,"placement":"queued"}"""),
        "POST guest-sessions/34A/turns/T/steer" to (201 to """{"turnId":"T","seq":9,"kind":"message","placement":"steer"}"""),
    ))

    private fun event(seq: Long, type: String, text: String, from: String? = null) = RunEvent(type, seq,
        Wire.json.parseToJsonElement(buildString {
            append("""{"text":${JsonPrimitive(text)}""")
            if (from != null) append(""","externalSender":{"source":"ORBIT_GUEST","name":"$from"}""")
            append("}")
        }), "t$seq", "2026-12-09T10:0$seq:00Z")

    private val root = GuestSession("Weekly report page", "Ana", GuestState(runState = "RUNNING", lifecycleState = "OPEN", permissionMode = "auto"),
        listOf(event(1, "user", "Can you build the weekly report page?", from = "Bo"),
            event(2, "assistant", "Done — the weekly report page is live at /reports/weekly, with totals per project and a chart of the last eight weeks.")),
        hasMore = false)

    private fun show(door: Door): GuestConversation {
        val model = GuestConversation(door, handle, "34A", "Bo", scope, initial = root, newTurnId = { "k1" })
        compose.runOnUiThread { compose.activity.setContent { OrbitTheme(darkTheme = false) {
            CompositionLocalProvider(LocalPromptOptimizer provides true) {
                Surface(color = MaterialTheme.colorScheme.background) { GuestConversationView(model) }
            }
        } } }
        compose.waitForIdle()
        return model
    }

    private fun has(matcher: SemanticsMatcher) = compose.onAllNodes(matcher, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
    private fun await(condition: () -> Boolean) = compose.waitUntil(30_000) { condition() }

    @Test fun idleDrawsTheLimitsLineAndNoneOfTheOwnersLimitSettingControls() {
        show(door())
        compose.onNodeWithText("Message Ana’s agent…", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithTag("guest-limits", useUnmergedTree = true).assertTextEquals("Ana’s agent · Auto · Ana approves risky steps")
        // The owner's mode, model, usage gauge and Stop are not drawn for a guest.
        for (tag in listOf("composer-model", "composer-context", "composer-usage", "composer-switch-note")) assertFalse(tag, has(hasTestTag(tag)))
        assertFalse(has(hasTestTag("composer-toolbar-mode:auto")))
        assertFalse(has(hasContentDescription("Stop")))
        // Nothing typed: no ✦ yet, and Send is off.
        assertFalse(has(hasTestTag("composer-optimize")))
        compose.onNodeWithTag("guest-send").assertIsNotEnabled()
        shot("1-idle")
        // The + holds pictures only: no File, Drive, Shell, Skill or Command.
        compose.onNodeWithContentDescription(GUEST_PLUS_DESCRIPTION).performClick()
        await { has(hasText("Image")) }
        for (item in listOf("File", "Drive", "Shell", "Skill", "Command")) assertFalse(item, has(hasText(item)))
        shot("1b-plus-menu")
    }

    /** The card's border, which the session's own composer draws too, does not darken while the box has the cursor (as on iOS and the web). */
    @Test fun theCardsBorderIsTheSameWithTheCursorInTheBox() {
        show(door())
        val input = hasTestTag("guest-composer-input")
        assertFalse(has(input and isFocused()))
        val atRest = cardBorder()
        compose.onNode(input).performClick()
        await { has(input and isFocused()) }
        assertEquals(Integer.toHexString(atRest), Integer.toHexString(cardBorder()))
    }

    @Test fun optimizeOpensTheCardFromTheGuestRouteAndUseReplacesTheDraft() {
        val door = door()
        val model = show(door)
        compose.onNodeWithTag("guest-composer-input").performTextInput("add csv export to the report before ship")
        await { has(hasTestTag("composer-optimize")) }
        compose.onNodeWithTag("composer-optimize").performClick()
        await { has(hasTestTag("composer-optimization-sheet")) }
        assertEquals(listOf("POST guest-sessions/34A/prompt-optimizations"), door.asked.map { it.first }.filter { "optimiz" in it })
        compose.onNodeWithText("Used this session's last 6 turns", useUnmergedTree = true).assertExists()
        shot("2-optimize-card")
        compose.onNodeWithTag("composer-optimization-use").performClick()
        await { model.state.value.draft.startsWith("Before we ship") }
        await { has(hasTestTag("composer-optimization-undo-toast")) }
        shot("2b-after-use")
    }

    @Test fun pastTheDailyCapTheLineSaysSo() {
        val door = door()
        door.routes["POST guest-sessions/34A/prompt-optimizations"] = 429 to
            """{"code":"PROMPT_OPTIMIZER_DAILY_LIMIT","message":"You’ve optimized 100 drafts in this conversation today, the most a guest can. Try again after midnight UTC."}"""
        show(door)
        compose.onNodeWithTag("guest-composer-input").performTextInput("add csv export")
        await { has(hasTestTag("composer-optimize")) }
        compose.onNodeWithTag("composer-optimize").performClick()
        await { has(hasTestTag("guest-optimizer-limit")) }
        compose.onNodeWithText("You’ve optimized 100 drafts in this conversation today, the most a guest can. Try again after midnight UTC.",
            useUnmergedTree = true).assertIsDisplayed()
        assertFalse(has(hasTestTag("composer-optimization-sheet")))
        shot("3-daily-limit")
    }

    @Test fun replyQuotesTheMessageAndTheSendCarriesTheQuote() {
        val door = door()
        show(door)
        // Under the guest's own message and under the agent's reply.
        assertEquals(2, compose.onAllNodesWithTag("guest-reply", useUnmergedTree = true).fetchSemanticsNodes().size)
        compose.onAllNodesWithTag("guest-reply", useUnmergedTree = true)[1].performClick()
        await { has(hasTestTag("guest-reply-to")) }
        compose.onNodeWithText("Replying to: \"Done — the weekly report page is live at /reports/weekly, with totals per project and a chart of th…\"",
            useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("guest-composer-input").performTextInput("Can it export CSV too?")
        shot("4-reply-to")
        compose.onNodeWithTag("guest-send").performClick()
        await { door.asked.any { it.first == "POST guest-sessions/34A/turns" } }
        val content = door.asked.first { it.first == "POST guest-sessions/34A/turns" }.second!!["content"] as JsonPrimitive
        assertTrue(content.content.startsWith("> Done — the weekly report page is live"))
        assertTrue(content.content.endsWith("\n\nCan it export CSV too?"))
        await { !has(hasTestTag("guest-reply-to")) }
    }

    @Test fun theGuestsOwnQueuedMessageOffersSteerAndCancel() {
        val door = door()
        show(door)
        compose.onNodeWithTag("guest-composer-input").performTextInput("Also add a CSV button")
        compose.onNodeWithTag("guest-send").performClick()
        await { has(hasTestTag("guest-queued-steer")) }
        compose.onNodeWithText("Queued for next turn", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithTag("guest-queued-cancel", useUnmergedTree = true).assertIsDisplayed()
        shot("5-queued-steer")
        compose.onNodeWithTag("guest-queued-steer", useUnmergedTree = true).performClick()
        await { door.asked.any { it.first == "POST guest-sessions/34A/turns/T/steer" } }
        await { !has(hasTestTag("guest-queued-steer")) }
        compose.onNodeWithText("Sending…", useUnmergedTree = true).assertExists()
    }

    /** The pixel in the middle of the card's top edge, told from the fill under it. */
    private fun cardBorder(): Int {
        compose.waitForIdle()
        val card = compose.onNodeWithTag("composer-card").fetchSemanticsNode().boundsInWindow
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        val (x, y) = card.center.x.toInt() to card.top.toInt()
        val (edge, fill) = bitmap.getPixel(x, y) to bitmap.getPixel(x, y + 4)
        bitmap.recycle()
        assertTrue("no border at the card's top edge", edge != fill)
        return edge
    }

    private val output: File by lazy { File(System.getProperty("user.dir"), "build/evidence/guest-composer-role-android").also { it.mkdirs() } }

    /** The activity's window with any open sheet or menu composited over it, as ComposerCardShotsTest takes them. */
    private fun shot(name: String) {
        compose.waitForIdle()
        File(output, "$name-semantics.txt").writeText(compose.onAllNodes(isRoot(), useUnmergedTree = true).fetchSemanticsNodes()
            .indices.joinToString("\n") { compose.onAllNodes(isRoot(), useUnmergedTree = true)[it].printToString() })
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        view.draw(canvas)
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
                canvas.save(); canvas.translate(dx.toFloat(), dy.toFloat()); root.draw(canvas); canvas.restore()
            }
        }
        val pixels = IntArray(bitmap.width * bitmap.height).also { bitmap.getPixels(it, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height) }
        assertTrue("$name: the shot is blank", pixels.any { it != 0 })
        File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }
}

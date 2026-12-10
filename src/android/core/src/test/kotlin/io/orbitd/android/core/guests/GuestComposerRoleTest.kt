package io.orbitd.android.core.guests

import io.orbitd.android.core.auth.AccountKey
import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.realtime.RunEvent
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The guest view's composer in its guest role (project 3504qZwKVUy7ccEQYo3HR, D1–D4; web GuestSessionPage with SessionComposer
 * role="guest"): ✦ Optimize through the guest door, reply-to, ↑ recall of the guest's own messages, queue/steer/cancel of their own
 * queued message, and the read-only limits line. */
@OptIn(ExperimentalCoroutinesApi::class)
class GuestComposerRoleTest {
    private val handle = SessionHandle(AccountKey("https://orbit.example/", "bo"))

    private class Asked(val method: HttpMethod, val path: String, val body: JsonObject?)

    /** A guest door that answers each route with [routes]'s answer for it, keeping what was asked. */
    private class Door(val routes: (HttpMethod, String) -> Pair<Int, String>?) : OrbitApi {
        val asked = mutableListOf<Asked>()
        override suspend fun request(handle: SessionHandle, request: ApiRequest): ApiResponse {
            val path = request.path.joinToString("/")
            asked += Asked(request.method, path, request.body?.decodeToString()?.let { Wire.json.parseToJsonElement(it) as JsonObject })
            val (status, body) = routes(request.method, path) ?: when {
                request.method == HttpMethod.GET && path == "guest-sessions/34A/turns" -> 200 to "[]"
                request.method == HttpMethod.POST && path == "guest-sessions/34A/turns" -> 201 to """{"turnId":"T","revived":false,"placement":"queued"}"""
                else -> 200 to """{"events":[],"hasMore":false,"runState":"RUNNING","lifecycleState":"OPEN"}"""
            }
            return ApiResponse(status, body.encodeToByteArray()).requireSuccess()
        }
        fun posted(path: String) = asked.filter { it.method == HttpMethod.POST && it.path == path }
    }

    private fun user(seq: Long, text: String, from: String) = RunEvent(type = "user", seq = seq, turnId = "u$seq",
        payload = Wire.json.parseToJsonElement("""{"text":"$text","externalSender":{"source":"ORBIT_GUEST","name":"$from"}}"""))

    private fun root(vararg events: RunEvent, runState: String = "RUNNING", mode: String? = "auto") = GuestSession("Fix it", "Ana",
        GuestState(runState = runState, lifecycleState = "OPEN", permissionMode = mode), events.toList(), hasMore = false)

    private fun view(door: Door, scope: kotlinx.coroutines.CoroutineScope, root: GuestSession = root()) =
        GuestConversation(door, handle, "34A", "Bo", scope, initial = root, newTurnId = { "k1" })

    // D3: the read-only limits line

    @Test fun theLimitsLineSaysWhoseAgentTheModeInWordsAndWhoApproves() {
        assertEquals("Ana’s agent · Auto · Ana approves risky steps", GuestCopy.limitsLine("Ana", "auto"))
        assertEquals("Ana’s agent · Accept edits · Ana approves risky steps", GuestCopy.limitsLine("Ana", "acceptEdits"))
        assertEquals("Ana’s agent · Don't ask · Ana approves risky steps", GuestCopy.limitsLine("Ana", "dontAsk"))
        assertEquals("Ana’s agent · Bypass · Ana approves risky steps", GuestCopy.limitsLine("Ana", "bypassPermissions"))
        // No mode known: no mode word. A mode this build does not know is said as the server wrote it.
        assertEquals("Ana’s agent · Ana approves risky steps", GuestCopy.limitsLine("Ana", null))
        assertEquals("Ana’s agent · newMode · Ana approves risky steps", GuestCopy.limitsLine("Ana", "newMode"))
    }

    @Test fun theHeadsPermissionModeIsReadAndAHeadWithoutOneKeepsTheLastKnown() = runTest {
        var mode: String? = null
        val door = Door { method, path ->
            if (method == HttpMethod.GET && path == "guest-sessions/34A/events")
                200 to """{"events":[],"runState":"RUNNING","lifecycleState":"OPEN"${mode?.let { ",\"permissionMode\":\"$it\"" } ?: ""},"after":null}"""
            else null
        }
        assertEquals("plan", GuestWire.state(Wire.json.parseToJsonElement("""{"permissionMode":"plan"}""") as JsonObject).permissionMode)
        val view = view(door, backgroundScope)
        assertEquals("Ana’s agent · Auto · Ana approves risky steps", view.state.value.limitsLine)
        val follow = backgroundScope.launch { view.follow() }
        advanceTimeBy(4_001)
        assertTrue(door.asked.any { it.path == "guest-sessions/34A/events" })
        assertEquals("auto", view.state.value.permissionMode)
        mode = "plan"
        advanceTimeBy(4_001)
        assertEquals("Ana’s agent · Plan · Ana approves risky steps", view.state.value.limitsLine)
        follow.cancel()
    }

    // ✦ Optimize through the guest door

    private val optimized = """{"segments":[{"text":"Please add a CSV export ","added":false},{"text":"to the report page","added":true}],
        "language":"en","gloss":"请给报告页加上 CSV 导出","contextUsed":[{"kind":"TURNS","count":4}]}"""

    @Test fun optimizeCallsTheGuestRouteAndUseThenAnUneditedSendCarriesTheAgentLanguagePrompt() = runTest {
        val door = Door { method, path -> if (method == HttpMethod.POST && path == "guest-sessions/34A/prompt-optimizations") 200 to optimized else null }
        val view = view(door, backgroundScope)
        view.edit("  csv export pls ")
        view.optimize()
        assertTrue(view.state.value.optimizer.isOptimizing)
        runCurrent()
        assertEquals(JsonPrimitive("csv export pls"), door.posted("guest-sessions/34A/prompt-optimizations").single().body!!["draft"])
        // The owner's route is never asked.
        assertTrue(door.asked.none { it.path == "prompt-optimizations" })
        val suggestion = view.state.value.optimizer.suggestion!!
        assertEquals(listOf("this session's last 4 turns"), suggestion.chips)
        assertEquals("csv export pls", view.state.value.draft.trim())
        view.useOptimization()
        assertEquals("请给报告页加上 CSV 导出", view.state.value.draft)
        assertTrue(view.state.value.optimizer.offersUndo(view.state.value.draft))
        view.send()
        runCurrent()
        val body = door.posted("guest-sessions/34A/turns").single().body!!
        assertEquals(JsonPrimitive("请给报告页加上 CSV 导出"), body["content"])
        assertEquals(JsonPrimitive("Please add a CSV export to the report page"), body["optimizedTranslation"])
        assertNull(view.state.value.optimizer.suggestion)
    }

    @Test fun undoPutsTheGuestsOwnDraftBackAndAnEditedDraftCarriesNoTranslation() = runTest {
        val door = Door { method, path -> if (method == HttpMethod.POST && path == "guest-sessions/34A/prompt-optimizations") 200 to optimized else null }
        val view = view(door, backgroundScope)
        view.edit("csv export pls")
        view.optimize(); runCurrent()
        view.useOptimization()
        view.undoOptimization()
        assertEquals("csv export pls", view.state.value.draft)
        view.optimize(); runCurrent()
        view.useOptimization()
        view.edit(view.state.value.draft + "!")
        view.send(); runCurrent()
        assertFalse("optimizedTranslation" in door.posted("guest-sessions/34A/turns").single().body!!)
    }

    @Test fun pastTheDailyCapTheCardSaysTheLimitIsReachedInTheServersWords() = runTest {
        var message = "You’ve optimized 100 drafts in this conversation today, the most a guest can. Try again after midnight UTC."
        val door = Door { method, path ->
            if (method == HttpMethod.POST && path == "guest-sessions/34A/prompt-optimizations")
                429 to """{"statusCode":429,"code":"PROMPT_OPTIMIZER_DAILY_LIMIT","message":"$message"}""" else null
        }
        val view = view(door, backgroundScope)
        view.edit("csv export")
        view.optimize(); runCurrent()
        assertEquals(message, view.state.value.optimizerLimit)
        assertFalse(view.state.value.optimizer.isOptimizing)
        assertFalse(view.state.value.optimizer.failed)
        assertFalse(view.state.value.gone)
        assertEquals("csv export", view.state.value.draft)
        view.dismissOptimization()
        assertNull(view.state.value.optimizerLimit)
        // A 429 with no sentence of its own says the fallback.
        message = ""
        view.optimize(); runCurrent()
        assertEquals("You've reached today's limit for ✦ Optimize.", view.state.value.optimizerLimit)
    }

    @Test fun aFourOhFourClosesTheCardAndIsTheNotSharedState() = runTest {
        val door = Door { method, path ->
            if (method == HttpMethod.POST && path == "guest-sessions/34A/prompt-optimizations") 404 to """{"statusCode":404,"message":"Not Found"}""" else null
        }
        val view = view(door, backgroundScope)
        view.edit("csv export")
        view.optimize(); runCurrent()
        assertTrue(view.state.value.gone)
        assertFalse(view.state.value.optimizer.isOptimizing)
        assertNull(view.state.value.optimizer.suggestion)
        assertNull(view.state.value.optimizerLimit)
    }

    @Test fun anyOtherRefusalIsTheFailureLineAndTryAgainAsksAgain() = runTest {
        var answer = 409 to """{"code":"PROMPT_OPTIMIZER_OFF","message":"The prompt optimizer is off for this account."}"""
        val door = Door { method, path -> if (method == HttpMethod.POST && path == "guest-sessions/34A/prompt-optimizations") answer else null }
        val view = view(door, backgroundScope)
        view.edit("csv export")
        view.optimize(); runCurrent()
        assertTrue(view.state.value.optimizer.failed)
        assertNull(view.state.value.optimizerLimit)
        answer = 200 to optimized
        view.retryOptimize(); runCurrent()
        assertEquals(2, door.posted("guest-sessions/34A/prompt-optimizations").size)
        assertTrue(view.state.value.optimizer.suggestion != null)
    }

    // Reply-to

    @Test fun aReplyQuotesTheMessageAheadOfTheGuestsWordsAndClearsAfterTheSend() = runTest {
        val door = Door { _, _ -> null }
        val view = view(door, backgroundScope)
        view.reply(GuestReply("Deployed to staging.\nCheck the CSV.", author = "agent"))
        assertEquals("Replying to: \"Deployed to staging. Check the CSV.\"", GuestCopy.replyingTo(view.state.value.replyTo!!.text))
        view.edit("Looks good")
        view.send(); runCurrent()
        assertEquals(JsonPrimitive("> Deployed to staging.\n> Check the CSV.\n\nLooks good"),
            door.posted("guest-sessions/34A/turns").single().body!!["content"])
        assertNull(view.state.value.replyTo)
        // Cancel reply drops the quote; a long one is cut at 100 characters in its banner.
        view.reply(GuestReply("x".repeat(150)))
        assertEquals("Replying to: \"${"x".repeat(99)}…\"", GuestCopy.replyingTo(view.state.value.replyTo!!.text))
        view.cancelReply()
        assertNull(view.state.value.replyTo)
    }

    @Test fun aFailedSendGivesTheQuoteAndTheWordsBack() = runTest {
        val door = Door { method, path -> if (method == HttpMethod.POST && path == "guest-sessions/34A/turns") 400 to """{"message":"Nope"}""" else null }
        val view = view(door, backgroundScope)
        view.reply(GuestReply("Deployed."))
        view.edit("Thanks")
        view.send(); runCurrent()
        assertEquals("Thanks", view.state.value.draft)
        assertEquals(GuestReply("Deployed."), view.state.value.replyTo)
        assertEquals("Nope", view.state.value.sendError)
    }

    // ↑ recall of the guest's OWN earlier messages

    @Test fun upRecallsOnlyTheGuestsOwnMessagesAndDownComesBackToTheDraft() = runTest {
        val door = Door { _, _ -> null }
        val view = view(door, backgroundScope, root(user(1, "first of mine", "Bo"), user(2, "the owner's or Cy's", "Cy"), user(3, "second of mine", "Bo")))
        assertEquals(listOf("first of mine", "second of mine"), view.recallHistory())
        view.edit("half typed")
        assertTrue(view.recall(older = true))
        assertEquals("second of mine", view.state.value.draft)
        assertTrue(view.recall(older = true))
        assertEquals("first of mine", view.state.value.draft)
        // Nothing older: the key is the box's own.
        assertFalse(view.recall(older = true))
        assertTrue(view.recall(older = false))
        assertTrue(view.recall(older = false))
        assertEquals("half typed", view.state.value.draft)
        assertFalse(view.recall(older = false))
        // What this view sends joins the history.
        view.edit("third of mine")
        view.send(); runCurrent()
        assertEquals(listOf("first of mine", "second of mine", "third of mine"), view.recallHistory())
    }

    // Queue / steer / cancel of the guest's own queued message

    @Test fun holdingSendQueuesForTheNextTurnAndAPlainSendLeavesTheRoutingToTheServer() = runTest {
        val door = Door { _, _ -> null }
        val view = view(door, backgroundScope)
        assertTrue(view.state.value.running)
        view.edit("plain"); view.send(); runCurrent()
        view.edit("later"); view.send(queueForNextTurn = true); runCurrent()
        val bodies = door.posted("guest-sessions/34A/turns").map { it.body!! }
        assertFalse("intent" in bodies[0])
        assertEquals(JsonPrimitive("NEXT_TURN"), bodies[1]["intent"])
        assertFalse(view(door, backgroundScope, root(runState = "ENDED")).state.value.running)
    }

    @Test fun steerSendsTheGuestsQueuedMessageIntoTheRunningTurn() = runTest {
        val door = Door { method, path ->
            if (method == HttpMethod.POST && path == "guest-sessions/34A/turns/T/steer") 201 to """{"turnId":"T","seq":9,"kind":"message","placement":"steer"}""" else null
        }
        val view = view(door, backgroundScope)
        view.edit("Use the staging DB"); view.send(); runCurrent()
        val seq = view.state.value.events.last().seq
        assertEquals(mapOf(seq to GuestQueuedTurn("T", steer = false)), view.state.value.queued)
        view.steerQueued("T")
        assertEquals(setOf("T"), view.state.value.steering)
        runCurrent()
        assertEquals(1, door.posted("guest-sessions/34A/turns/T/steer").size)
        assertEquals(mapOf(seq to GuestQueuedTurn("T", steer = true)), view.state.value.queued)
        assertEquals(emptySet<String>(), view.state.value.steering)
        // Only a message this view sent can be steered.
        view.steerQueued("someone-else")
        runCurrent()
        assertTrue(door.asked.none { it.path.endsWith("someone-else/steer") })
    }

    @Test fun aRefusedSteerLeavesTheMessageQueuedAndSaysWhy() = runTest {
        var reason = "STEER_UNSUPPORTED"
        val door = Door { method, path ->
            if (method == HttpMethod.POST && path == "guest-sessions/34A/turns/T/steer")
                409 to """{"code":"CURRENT_WORK_UNAVAILABLE","reason":"$reason","message":"no"}""" else null
        }
        val view = view(door, backgroundScope)
        view.edit("Use the staging DB"); view.send(); runCurrent()
        view.steerQueued("T"); runCurrent()
        assertEquals("This agent can't take a message mid-turn. It stays queued for the next turn.", view.state.value.sendError)
        assertEquals(listOf(false), view.state.value.queued.values.map { it.steer })
        reason = "TURN_ENDED"
        view.steerQueued("T"); runCurrent()
        assertEquals("The turn is over or being stopped. It stays queued for the next turn.", view.state.value.sendError)
        // Cancel still takes it back to the box.
        view.cancelQueued("T"); runCurrent()
        assertEquals(emptyMap<Long, GuestQueuedTurn>(), view.state.value.queued)
        assertEquals("Use the staging DB", view.state.value.draft)
    }
}

package io.orbitd.android.composer

import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import io.orbitd.android.core.net.ApiResponse
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.*
import org.junit.Test

/**
 * A message sent into a session, on the session page over the controlled server (board
 * docs/mocks/composer-sending-bubble/04-native-parity.html; owner decisions of 2026-11-27): it waits in the conversation as a dimmed
 * bubble reading `Sending…`, becomes the ordinary bubble once taken, and — refused — reads `⚠ Not sent · Retry · Put back in the
 * composer` with the server's reason printed under it. No strip above the box says any of it.
 */
class SendingBubbleShellTest : ComposerShellTest() {
    private val turns = "POST sessions/${ComposerShell.SESSION}/turns"
    private val words = "Ship the quarterly report"
    private val sending = hasTestTag("pending-send:sending")
    private val notSent = hasTestTag("pending-send:not-sent")
    private val sent = hasTestTag("pending-send:sent")
    private val inList = hasAnyAncestor(hasTestTag("transcript-list"))

    private fun input() = compose.onNodeWithTag("composer-input").fetchSemanticsNode().config.getOrNull(SemanticsProperties.EditableText)?.text
    private fun refuse() { ComposerShell.answers[turns] = { ApiResponse(409, """{"statusCode":409,"message":"the session has ended"}""".encodeToByteArray()) } }
    private fun copies() = compose.onAllNodes(hasText(words) and inList, useUnmergedTree = true).fetchSemanticsNodes().size
    private fun sendWords() {
        ComposerShell.events = listOf(ComposerShell.obj("""{"type":"user","seq":1,"turnId":"t-0","payload":{"text":"Fix the sign-up test"}}"""),
            ComposerShell.obj("""{"type":"assistant","seq":2,"turnId":"t-0","payload":{"text":"Done — the sign-up test now waits on the cookie too."}}"""))
        signIn(); openSession()
        await { has(hasText("Done — the sign-up test now waits on the cookie too.")) }
        compose.onNodeWithTag("composer-input").performTextInput(words)
        await { input() == words && has(hasTestTag("composer-send") and isEnabled()) }
        compose.onNodeWithTag("composer-send").performClick()
    }
    private fun clientTurnIds() = ComposerShell.bodies.filter { it.first == turns }.map { ComposerShell.obj(it.second)["clientTurnId"].toString() }

    @Test fun aMessageWaitsAsSendingThenBecomesTheOrdinaryBubble() {
        val held = CompletableDeferred<Unit>(); ComposerShell.gates[turns] = held
        sendWords()
        await { has(sending and inList) }
        assertTrue(has(hasText(PendingSendCopy.SENDING) and hasAnyAncestor(sending)))
        assertEquals("the words left the box at the press", "", input())
        assertTrue("Send is a plain disabled arrow", has(hasTestTag("composer-send") and isNotEnabled()))
        assertFalse("no spinner in Send", has(hasAnyAncestor(hasTestTag("composer-send")) and hasProgressBarRangeInfo(ProgressBarRangeInfo.Indeterminate), unmerged = true))
        assertFalse("no strip above the box", shows("Delivery unconfirmed: $words") || shows("Retry saved send"))
        assertFalse("nothing to press while it is out", has(hasText(PendingSendCopy.RETRY) and hasAnyAncestor(sending)))
        assertFalse("nothing works under a Sending… bubble yet", has(hasTestTag("working-indicator")))
        held.complete(Unit)
        await { !has(sending) }
        // Taken (the fixture answers PENDING, and no queue listing yet): the ordinary bubble at full strength, nothing in its foot,
        // and the working indicator at the tail (iOS SendingBubbleSendTests).
        await { has(sent and inList) }
        assertTrue("working indicator appears once server accepts the message", has(hasTestTag("working-indicator") and inList))
        assertFalse(has(notSent))
        assertFalse("no Message queued. line above the box", shows("Message queued.") || shows("Message accepted."))
        assertEquals(1, copies())
        // The echo lands: it replaces the local row, never stands beside it.
        ComposerShell.push("""{"type":"user","seq":3,"turnId":"turn-1","payload":{"text":"$words"}}""")
        await { has(hasTestTag("event:3")) && !has(sent) }
        compose.waitForIdle()
        assertEquals("drawn once", 1, copies())
    }

    @Test fun aRefusalReadsNotSentWithItsReasonAndRetrySendsTheSameKey() {
        refuse(); sendWords()
        await { has(notSent and inList) }
        assertTrue(has(hasText("⚠ ${PendingSendCopy.NOT_SENT}") and hasAnyAncestor(notSent)))
        assertTrue(has(hasText(PendingSendCopy.RETRY) and hasAnyAncestor(notSent)))
        assertTrue(has(hasText(PendingSendCopy.PUT_BACK) and hasAnyAncestor(notSent)))
        assertTrue("the reason, printed: a touch screen has no hover", has(hasText("the session has ended") and hasAnyAncestor(notSent)))
        assertEquals("nothing is put back by itself", "", input())
        assertFalse("said on the bubble, not above the box", has(hasText("Dismiss error")) || has(hasContentDescription("Dismiss error")))
        assertFalse("nothing works under a Not sent bubble", has(hasTestTag("working-indicator")))
        ComposerShell.answers.remove(turns)
        compose.onNode(hasTestTag("pending-send:retry") and hasAnyAncestor(notSent)).performClick()
        await { !has(notSent) && !has(sending) }
        val keys = clientTurnIds()
        assertEquals(2, keys.size)
        assertEquals("Retry reuses the saved clientTurnId", keys[0], keys[1])
    }

    @Test fun putBackReturnsTheWordsToTheBoxAndTheBubbleGoes() {
        refuse(); sendWords()
        await { has(notSent and inList) }
        compose.onNodeWithTag("composer-input").performTextInput("and the notes")
        await { input() == "and the notes" }
        compose.onNode(hasTestTag("pending-send:put-back") and hasAnyAncestor(notSent)).performClick()
        await { input() == "and the notes\n\n$words" }
        await { !has(notSent) }
        assertEquals("nothing more is sent", 1, ComposerShell.bodies.count { it.first == turns })
    }

    @Test fun theEchoOfAMessageTheServerTookReplacesItsNotSentBubble() {
        refuse(); sendWords()
        await { has(notSent and inList) }
        // It did reach the server after all: its echo replaces the bubble, and Retry is no longer offered.
        ComposerShell.push("""{"type":"user","seq":3,"turnId":"turn-1","payload":{"text":"$words"}}""")
        await { has(hasTestTag("event:3")) && !has(notSent) }
        compose.waitForIdle()
        assertEquals("drawn once", 1, copies())
        val model = app().composer(signedInHandle(), ComposerShell.SESSION)
        await { model.state.value.draft.pending == null }
    }

    /** A newly created session opens with its opening message and model immediately, before its first snapshot read returns — never
     * flashing "No messages yet", "Saved messages · Reconnecting…", "Reconnect to send. Your draft is saved." or "Model" — and
     * settles seamlessly into a held translation opening turn (`placement: "queued", opening: true`) without duplicating or showing
     * "No messages yet". */
    @Test fun aNewSessionOpensWithItsFirstMessageAndNoReconnectOrEmptyFlash() {
        val created = "34A07cCreatedSession01"
        val openingId = "0195c0de-0000-7000-8000-0000000000b2"
        val createdDetail = """{"id":"$created","title":"$words","status":"PENDING","runState":"PENDING","lifecycleState":"OPEN",
            "provider":"claude","model":"claude-opus-5-5","assignedRunnerId":"${ComposerShell.RUNNER}",
            "agent":{"id":"${ComposerShell.WORKSPACE}","name":"Alpha"},"agentId":"${ComposerShell.WORKSPACE}",
            "capabilities":{"canSend":true,"canResume":false,"canComplete":true}}"""
        val heldSnapshot = CompletableDeferred<Unit>()
        ComposerShell.answers["POST sessions"] = { ApiResponse(200, createdDetail.encodeToByteArray()) }
        ComposerShell.gates["GET sessions/$created"] = heldSnapshot
        ComposerShell.answers["GET sessions/$created"] = { ApiResponse(200, createdDetail.encodeToByteArray()) }
        ComposerShell.answers["GET sessions/$created/events/page"] = { ApiResponse(200, """{"events":[],"hasMore":false}""".encodeToByteArray()) }
        ComposerShell.answers["GET sessions/$created/turns"] = {
            ApiResponse(200, """[{"turnId":"$openingId","kind":"message","placement":"queued","opening":true,"content":"$words",
                "attachments":[],"createdAt":"2026-12-06T04:40:00.000Z","translation":{"state":"TRANSLATING","from":"zh-Hans","original":"$words"}}]""".encodeToByteArray())
        }
        signIn(); openDraft()
        compose.onNodeWithTag("composer-input").performTextInput(words)
        await { input() == words && has(hasTestTag("composer-send") and isEnabled()) }
        compose.onNodeWithTag("composer-send").performClick()

        // Navigated to SessionReader while the initial snapshot read is still held and events/page already returned empty.
        await { app().realtime.state.value.session?.id == created && app().realtime.state.value.session?.transcript?.seeded == true }
        await { has(sent and inList) }
        compose.waitForIdle()
        assertEquals("the first message stays visible across navigation", 1, copies())
        assertTrue("working indicator shows under accepted opening message", has(hasTestTag("working-indicator") and inList))
        assertFalse("no empty state before or with the first message", shows("No messages yet"))
        assertFalse("no loading spinner over the first message", shows("Loading messages…"))
        assertFalse("not reconnecting on first open", has(hasTestTag("reconnecting")))
        assertFalse("no reconnect prompt on first open", shows("Reconnect to send. Your draft is saved."))
        assertTrue("model chip seeded from created session", has(hasText("Opus 5.5", substring = true) and hasAnyAncestor(hasTestTag("composer-model")), unmerged = true) ||
            has(hasText("claude-opus-5-5", substring = true) and hasAnyAncestor(hasTestTag("composer-model")), unmerged = true))

        // Snapshot lands with the held translation opening turn: SentBubble settles into QueuedTurnRow once, still no empty text.
        heldSnapshot.complete(Unit)
        await { app().realtime.state.value.session?.fresh == true && !has(sent) }
        compose.waitForIdle()
        assertEquals("drawn once after settling into held opening", 1, copies())
        assertFalse("working indicator hides while held for translation", has(hasTestTag("working-indicator")))
        assertFalse("no empty state with held opening turn", shows("No messages yet"))
        assertFalse(has(hasTestTag("reconnecting")))
        assertFalse(shows("Reconnect to send. Your draft is saved."))
    }

    /** After sending a message in an existing session, the background snapshot refresh must not drop `fresh` or flash
     * "Saved messages · Reconnecting…" / "Reconnect to send. Your draft is saved.". */
    @Test fun sendingInAnExistingSessionDoesNotFlashReconnectingWhileSnapshotRefreshes() {
        val heldTurn = CompletableDeferred<Unit>()
        ComposerShell.gates[turns] = heldTurn
        sendWords()
        await { has(sending and inList) }
        val heldRefresh = CompletableDeferred<Unit>()
        ComposerShell.gates["GET sessions/${ComposerShell.SESSION}"] = heldRefresh
        heldTurn.complete(Unit)
        await { !has(sending) && has(sent and inList) }
        // Also nudge via a control event while the refresh is still in flight.
        ComposerShell.pushControl("""{"type":"session.updated","sessionId":"${ComposerShell.SESSION}","data":{}}""")
        compose.waitForIdle()
        assertTrue("session stays fresh during post-send refresh", app().realtime.state.value.session?.fresh == true)
        assertFalse("no reconnecting banner after send", has(hasTestTag("reconnecting")))
        assertFalse("no reconnect-to-send line after send", shows("Reconnect to send. Your draft is saved."))
        heldRefresh.complete(Unit)
    }

    private fun signedInHandle() = (app().session.state.value as io.orbitd.android.core.auth.AuthState.SignedIn).handle
}

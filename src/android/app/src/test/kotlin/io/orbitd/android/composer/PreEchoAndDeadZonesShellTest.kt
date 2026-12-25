package io.orbitd.android.composer

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.directory.QueuedMemoryLow
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** End-to-end Robolectric shell tests for live error/numTurns/queuedReason adoption, SSE status reason,
 * FAILED Antigravity/DSH repair dead zones, in-session runner_memory_low wait card, and pre-echo
 * Not delivered + Put back in the composer bubbles. */
class PreEchoAndDeadZonesShellTest : ComposerShellTest() {
    private fun input() = compose.onNodeWithTag("composer-input")
        .fetchSemanticsNode().config.getOrNull(SemanticsProperties.EditableText)?.text

    private fun preEchoCount(text: String) =
        compose.onAllNodes(hasText(text) and hasAnyAncestor(hasTestTag("transcript-list")), useUnmergedTree = true)
            .fetchSemanticsNodes().size

    @Test fun memoryLowCardAppearsAndClearsLiveFromSessionUpdated() {
        ComposerShell.session = ComposerShell.fields("""{"status":"PENDING","runStatus":"PENDING","runState":"QUEUED","queuedReason":"runner_memory_low"}""")
        signIn(); openSession()
        await { has(hasTestTag("memory-low-card")) }
        assertTrue(shows(QueuedMemoryLow.TITLE))
        assertTrue(shows(QueuedMemoryLow.WAIT))

        // Clearing queuedReason over session.updated hides the card without reload.
        ComposerShell.session = ComposerShell.fields("""{"status":"PENDING","runStatus":"PENDING","runState":"QUEUED","queuedReason":null}""")
        ComposerShell.pushControl("""{"type":"session.updated","sessionId":"${ComposerShell.SESSION}","data":{"id":"${ComposerShell.SESSION}","status":"PENDING","runStatus":"PENDING","runState":"QUEUED","queuedReason":null}}""")
        await { !has(hasTestTag("memory-low-card")) }
    }

    @Test fun liveSessionUpdatedAndSseStatusReasonShowRunStartCardAndPreEchoBubble() {
        ComposerShell.retryMessage = """{"text":"delivered text","displayPrompt":"Original user prompt","turnId":"turn-open","attachments":[{"id":"att-1","name":"notes.txt","mime":"text/plain"}]}"""
        ComposerShell.attachments = mapOf("att-1" to "hello world".encodeToByteArray())
        signIn(); openSession()

        // Hold REST session detail refresh so only the live SSE status event updates the UI.
        val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
        ComposerShell.gates["GET sessions/${ComposerShell.SESSION}"] = gate
        ComposerShell.push("""{"type":"status","seq":9007199254740991,"payload":{"status":"FAILED","final":true,"reason":"antigravity runtime not initialized"}}""")
        awaitText("This run never started")
        await { has(hasTestTag("pre-echo-undelivered")) }
        assertTrue(shows("Original user prompt"))
        assertTrue(shows("notes.txt"))
        assertTrue(shows("Not delivered"))
        assertTrue(shows("Put back in the composer"))

        // Put back restores words and remote attachment into the composer without sending.
        compose.onNode(hasTestTag("steer-state:put-back")).performScrollTo().performClick()
        await { input() == "Original user prompt" }
        await {
            compose.onAllNodes(
                hasText("notes.txt", substring = true) and hasAnyAncestor(hasTestTag("composer-attachments")),
                useUnmergedTree = true,
            ).fetchSemanticsNodes().isNotEmpty()
        }
        assertNull("nothing is sent by Put back", ComposerShell.body("POST sessions/${ComposerShell.SESSION}/turns"))

        // The server's answer follows the echo it recorded.
        ComposerShell.retryMessage = """{"text":"Original user prompt","turnId":"turn-retry"}"""
        // Pushing the retried user echo clears the pre-echo bubble with exactly one copy in the transcript.
        ComposerShell.push("""{"type":"user","seq":1,"turnId":"turn-retry","payload":{"text":"Original user prompt"}}""")
        await { !has(hasTestTag("pre-echo-undelivered")) }
        assertEquals(1, preEchoCount("Original user prompt"))
        gate.complete(Unit)
    }

    @Test fun failedAntigravityAndDshShowRepairCardAndPreEchoBubble() {
        ComposerShell.session = mapOf(
            "provider" to JsonPrimitive("antigravity"),
            "engine" to JsonPrimitive("antigravity"),
            "status" to JsonPrimitive("FAILED"),
            "runStatus" to JsonPrimitive("FAILED"),
            "runState" to JsonPrimitive("FAILED"),
            "error" to JsonPrimitive("Antigravity CLI isn't installed on this runner"),
            "numTurns" to JsonPrimitive(0),
        )
        ComposerShell.retryMessage = """{"text":"Run agy check","displayPrompt":"Run agy check","turnId":"turn-agy"}"""
        signIn(); openSession()
        await { has(hasTestTag("antigravity-repair")) }
        await { has(hasTestTag("pre-echo-undelivered")) }
        assertTrue(shows("Run agy check"))
        assertTrue(shows("Not delivered"))
    }

    @Test fun failedDshRepairDeadZoneIsClosed() {
        ComposerShell.session = mapOf(
            "provider" to JsonPrimitive("deepseek"),
            "engine" to JsonPrimitive("dsh"),
            "status" to JsonPrimitive("FAILED"),
            "runStatus" to JsonPrimitive("FAILED"),
            "runState" to JsonPrimitive("FAILED"),
            "error" to JsonPrimitive("DSH_CREDENTIAL_MISSING: configure a DeepSeek Harness API key"),
            "numTurns" to JsonPrimitive(0),
        )
        ComposerShell.retryMessage = """{"text":"Check DSH","displayPrompt":"Check DSH","turnId":"turn-dsh"}"""
        signIn(); openSession()
        await { has(hasTestTag("dsh-repair")) }
        await { has(hasTestTag("pre-echo-undelivered")) }
        assertTrue(shows("Check DSH"))
        assertTrue(shows("Not delivered"))
    }

    @Test fun turnOneAutoRetryCardRendersUndeliveredBubbleAboveAndClearsOnRetryEcho() {
        ComposerShell.session = mapOf(
            "status" to JsonPrimitive("FAILED"),
            "runStatus" to JsonPrimitive("FAILED"),
            "runState" to JsonPrimitive("FAILED"),
            "retryAttempts" to JsonPrimitive(1),
            "numTurns" to JsonPrimitive(0),
        )
        ComposerShell.events = listOf(
            ComposerShell.obj("""{"type":"error","seq":1,"payload":{"message":"API Error: 529 overloaded"}}"""),
        )
        ComposerShell.retryMessage = """{"text":"Ship release","displayPrompt":"Ship release","turnId":"turn-1"}"""
        signIn(); openSession()
        await { has(hasTestTag("auto-retry-card")) }
        await { has(hasTestTag("pre-echo-undelivered")) }
        assertTrue(shows("Ship release"))
        assertTrue(shows("Not delivered"))
        assertFalse("must not duplicate RunNeverStartedCard", has(hasTestTag("session-run-start")))

        ComposerShell.push("""{"type":"user","seq":2,"turnId":"turn-2","payload":{"text":"Ship release"}}""")
        await { !has(hasTestTag("pre-echo-undelivered")) }
        assertEquals(1, preEchoCount("Ship release"))
    }

    @Test fun preInboxReapedFollowUpTurnRendersUndeliveredBubbleAndClearsOnRetryEcho() {
        ComposerShell.session = mapOf(
            "status" to JsonPrimitive("FAILED"),
            "runStatus" to JsonPrimitive("FAILED"),
            "runState" to JsonPrimitive("FAILED"),
            "numTurns" to JsonPrimitive(1),
            "error" to JsonPrimitive("runner offline"),
        )
        ComposerShell.events = listOf(
            ComposerShell.obj("""{"type":"user","seq":1,"turnId":"turn-1","payload":{"text":"First question"}}"""),
            ComposerShell.obj("""{"type":"assistant","seq":2,"turnId":"turn-1","payload":{"text":"First answer"}}"""),
            ComposerShell.obj("""{"type":"turn_end","seq":3,"turnId":"turn-1","payload":{"subtype":"success"}}"""),
        )
        ComposerShell.retryMessage = """{"text":"Follow-up question","displayPrompt":"Follow-up question","turnId":"turn-2","attachments":[{"id":"att-2","name":"trace.log","mime":"text/plain"}]}"""
        ComposerShell.attachments = mapOf("att-2" to "trace data".encodeToByteArray())
        signIn(); openSession()

        await { has(hasTestTag("pre-echo-undelivered")) }
        assertTrue(shows("First question"))
        assertTrue(shows("Follow-up question"))
        assertTrue(shows("trace.log"))
        assertTrue(shows("Not delivered"))
        assertTrue(shows("Put back in the composer"))

        ComposerShell.retryMessage = """{"text":"Follow-up question","turnId":"turn-2-retry"}"""
        ComposerShell.push("""{"type":"user","seq":4,"turnId":"turn-2-retry","payload":{"text":"Follow-up question"}}""")
        await { !has(hasTestTag("pre-echo-undelivered")) }
        assertEquals(1, preEchoCount("Follow-up question"))
    }

    /** The session failed before any echo, and the server lists its message as accepted too ([row]). */
    private fun openFailedListing(row: String, retryTurnId: String?) {
        ComposerShell.session = mapOf(
            "status" to JsonPrimitive("FAILED"), "runStatus" to JsonPrimitive("FAILED"), "runState" to JsonPrimitive("FAILED"),
            "numTurns" to JsonPrimitive(0), "error" to JsonPrimitive("runner offline"),
        )
        ComposerShell.answers["GET sessions/${ComposerShell.SESSION}/turns"] = { ApiResponse(200, "[$row]".encodeToByteArray()) }
        ComposerShell.retryMessage = """{"text":"Ship release","turnId":${retryTurnId?.let { "\"$it\"" }}}"""
        signIn(); openSession()
        await { has(hasTestTag("pre-echo-undelivered")) }
        assertEquals("one bubble, the undelivered one", 1, preEchoCount("Ship release"))
        assertTrue(shows("Not delivered"))
        assertTrue(shows("Put back in the composer"))
    }

    @Test fun aFailedTurnListedAsAcceptedIsDrawnOnceAsUndelivered() = openFailedListing(
        """{"turnId":"turn-1","kind":"message","placement":"accepted","content":"Ship release","attachments":[]}""", "turn-1")

    @Test fun anUnseededOpeningListedAsAcceptedIsDrawnOnceAsUndelivered() = openFailedListing(
        """{"turnId":"turn-synthetic","kind":"message","placement":"accepted","opening":true,"content":"Ship release","attachments":[]}""", null)

    @Test fun aMessageLostAfterACrashedTurnStandsAfterIt() {
        ComposerShell.session = mapOf(
            "status" to JsonPrimitive("FAILED"), "runStatus" to JsonPrimitive("FAILED"), "runState" to JsonPrimitive("FAILED"),
            "numTurns" to JsonPrimitive(1), "error" to JsonPrimitive("runner offline"),
        )
        // The first turn never wrote its end: its runner went away.
        ComposerShell.events = listOf(
            ComposerShell.obj("""{"type":"user","seq":1,"turnId":"turn-1","payload":{"text":"First question"}}"""),
            ComposerShell.obj("""{"type":"assistant","seq":2,"turnId":"turn-1","payload":{"text":"Halfway there"}}"""),
        )
        ComposerShell.retryMessage = """{"text":"Lost question","displayPrompt":"Lost question","turnId":"turn-2"}"""
        signIn(); openSession()
        await { has(hasTestTag("pre-echo-undelivered")) }
        assertTrue(shows("Lost question"))
        assertTrue(shows("Not delivered"))
    }

    @Test fun anotherSessionsLostMessageIsDrawnAsThatSessionsWithNothingToPutBack() {
        ComposerShell.session = mapOf(
            "status" to JsonPrimitive("FAILED"), "runStatus" to JsonPrimitive("FAILED"), "runState" to JsonPrimitive("FAILED"),
            "numTurns" to JsonPrimitive(0), "error" to JsonPrimitive("runner offline"),
        )
        ComposerShell.retryMessage = """{"text":"Please review","turnId":"turn-1","sessionMessage":{"fromSessionId":"peer","fromTitle":"Peer session"}}"""
        signIn(); openSession()
        await { has(hasTestTag("pre-echo-undelivered")) }
        assertTrue(shows("Peer session"))
        assertTrue(shows("Not delivered"))
        assertFalse(shows("Put back in the composer"))
    }

    @Test fun aFailedCloneDrawsTheNeverStartedCardWithItsRetry() {
        ComposerShell.session = ComposerShell.fields("""{"status":"PENDING","runStatus":"PENDING","runState":"QUEUED","queuedReason":"WORKSPACE_CLONE_FAILED",
            "workspace":{"id":"${ComposerShell.WORKSPACE}","name":"Alpha","repoUrl":"https://github.com/acme/api.git","cloneState":"FAILED","cloneError":"git clone exited 128"}}""")
        signIn(); openSession()
        await { has(hasTestTag("session-run-start:RETRY_CLONE")) }
        assertTrue(shows("This run never started"))
        assertTrue(has(hasText("couldn’t clone acme/api", substring = true)))
        assertTrue(shows("git clone exited 128"))
        assertFalse("one failure, one card", has(hasTestTag("clone-wait")))
        compose.onNodeWithTag("session-run-start:RETRY_CLONE").performClick()
        await { ComposerShell.calls.any { it.startsWith("POST workspaces/${ComposerShell.WORKSPACE}/clone/retry") } }
    }

    @Test fun checkoutSourceRefusalRendersRunStartCardAndPreEchoBubble() {
        ComposerShell.session = mapOf(
            "status" to JsonPrimitive("FAILED"),
            "runStatus" to JsonPrimitive("FAILED"),
            "runState" to JsonPrimitive("FAILED"),
            "taskId" to JsonPrimitive("task-1"),
            "sourceState" to JsonPrimitive("PINNED"),
            "sourceRef" to JsonPrimitive("refs/heads/project/p1"),
            "error" to JsonPrimitive("DEPENDENCY_BASE_NOT_LANDED: commit decda058 missing"),
        )
        ComposerShell.retryMessage = """{"text":"Run pinned task","displayPrompt":"Run pinned task","turnId":"turn-pin"}"""
        signIn(); openSession()

        await { has(hasTestTag("session-run-start")) }
        assertTrue(shows("This run never started"))
        assertTrue(shows("The line hasn't absorbed what the prerequisite landed"))
        await { has(hasTestTag("pre-echo-undelivered")) }
        assertTrue(shows("Run pinned task"))
        assertTrue(shows("Not delivered"))
    }
}

package io.orbitd.android.reader

import io.orbitd.android.core.realtime.RunEvent
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WorkingIndicatorTest {
    private fun show(
        atTail: Boolean = true,
        denied: Boolean = false,
        regionHeld: Boolean = false,
        queuedHeld: Boolean = false,
        pendingApprovals: Boolean = false,
        hasPendingSend: Boolean = false,
        hasHeldTranslation: Boolean = false,
        sessionRunning: Boolean = false,
        hasSentBubble: Boolean = false,
        hasAcceptedHead: Boolean = false,
        hasStreamingDraft: Boolean = false,
        lastRowRunningTool: Boolean = false,
    ) = WorkingIndicatorLogic.shouldShow(
        atTail = atTail,
        denied = denied,
        regionHeld = regionHeld,
        queuedHeld = queuedHeld,
        pendingApprovals = pendingApprovals,
        hasPendingSend = hasPendingSend,
        hasHeldTranslation = hasHeldTranslation,
        sessionRunning = sessionRunning,
        hasSentBubble = hasSentBubble,
        hasAcceptedHead = hasAcceptedHead,
        hasStreamingDraft = hasStreamingDraft,
        lastRowRunningTool = lastRowRunningTool,
    )

    @Test fun shownOnceMessageIsAcceptedOrSessionIsRunning() {
        assertTrue(show(hasSentBubble = true))
        assertTrue(show(hasAcceptedHead = true))
        assertTrue(show(sessionRunning = true))
        assertFalse(show())
    }

    @Test fun suppressedWhenUnsentHeldStreamingApprovalOrRunningTool() {
        assertFalse("nothing works under a Sending… / Not sent bubble", show(sessionRunning = true, hasPendingSend = true))
        assertFalse("suppressed while waiting on translation", show(sessionRunning = true, hasHeldTranslation = true))
        assertFalse("suppressed when region held", show(hasAcceptedHead = true, regionHeld = true))
        assertFalse("suppressed when runner/capacity/clone/disk held", show(hasAcceptedHead = true, queuedHeld = true))
        assertFalse("suppressed when approval pending", show(sessionRunning = true, pendingApprovals = true))
        assertFalse("suppressed when streaming draft already animates", show(sessionRunning = true, hasStreamingDraft = true))
        assertFalse("suppressed when last row is an active tool call", show(sessionRunning = true, lastRowRunningTool = true))
        assertTrue("shown again when a new sent bubble follows a running tool", show(sessionRunning = true, hasSentBubble = true, lastRowRunningTool = true))
        assertFalse("never shown off tail or denied", show(atTail = false, sessionRunning = true))
        assertFalse(show(denied = true, sessionRunning = true))
    }

    @Test fun detectsRunningToolCallAndRunningStepGroup() {
        val call = RunEvent("tool_use", seq = 1)
        val result = RunEvent("tool_result", seq = 2)
        assertTrue(WorkingIndicatorLogic.isRunningToolRow(TranscriptRow(call)))
        assertFalse(WorkingIndicatorLogic.isRunningToolRow(TranscriptRow(call, result = result)))
        assertTrue(WorkingIndicatorLogic.isRunningToolRow(TranscriptRow(call, steps = listOf(TranscriptRow(call, result = result), TranscriptRow(call)))))
        assertFalse(WorkingIndicatorLogic.isRunningToolRow(TranscriptRow(call, steps = listOf(TranscriptRow(call, result = result)))))
        assertFalse(WorkingIndicatorLogic.isRunningToolRow(TranscriptRow(RunEvent("user", seq = 1))))
    }
}

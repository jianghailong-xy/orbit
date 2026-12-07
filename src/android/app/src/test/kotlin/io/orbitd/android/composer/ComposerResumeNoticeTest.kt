package io.orbitd.android.composer

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Composer resume and blocked-send notices match iOS `ComposerLogic` / `ComposerView`:
 * - Only Completed sessions show the reopen notice ("Completed · Send a message to reopen this session."), and only
 *   when capabilities do not explicitly deny resume.
 * - Open ended/released sessions show no resume notice above the composer.
 * - Blocked sessions map `resumeBlockedReason` to the iOS copy and offer Check Again only for transient reasons.
 */
class ComposerResumeNoticeTest {
    private fun detail(json: String) = Json.parseToJsonElement(json).jsonObject

    @Test fun completedResumeNoticeHonorsLifecycleAndCapabilities() {
        val allowed = """{"canSend":true,"canResume":true,"canComplete":false,"canRestore":true}"""
        val blocked = """{"canSend":false,"canResume":false,"resumeBlockedReason":"MISSING_CONTEXT","canComplete":false,"canRestore":true}"""

        assertTrue(showsCompletedResumeNotice(detail("""{"lifecycleState":"COMPLETED","capabilities":$allowed}""")))
        assertTrue(showsCompletedResumeNotice(detail("""{"lifecycleState":"COMPLETED"}""")))
        assertTrue(showsCompletedResumeNotice(detail("""{"lifecycleState":"ARCHIVED","capabilities":$allowed}""")))
        assertTrue(showsCompletedResumeNotice(detail("""{"completedAt":"2026-10-09T01:00:00Z","capabilities":$allowed}""")))
        assertFalse(showsCompletedResumeNotice(detail("""{"lifecycleState":"COMPLETED","capabilities":$blocked}""")))
        assertFalse(showsCompletedResumeNotice(detail("""{"lifecycleState":"OPEN","status":"ENDED","released":true,"capabilities":$allowed}""")))
        assertFalse(showsCompletedResumeNotice(detail("""{"lifecycleState":"TRASH","capabilities":$allowed}""")))
        assertFalse(showsCompletedResumeNotice(detail("""{"deletedAt":"2026-10-09T01:00:00Z","completedAt":"2026-10-08T01:00:00Z"}""")))
    }

    @Test fun blockedMessageMatchesIosForReleasedAndLiveSessions() {
        val resumable = detail("""{"status":"SUCCEEDED","released":true,"capabilities":{"canSend":true,"canResume":true}}""")
        assertNull(composerBlockedMessage(resumable, resumable["capabilities"]?.jsonObject))

        val resumeOnly = detail("""{"status":"ENDED","capabilities":{"canSend":false,"canResume":true}}""")
        assertNull(composerBlockedMessage(resumeOnly, resumeOnly["capabilities"]?.jsonObject))

        val stillLive = detail("""{"status":"FAILED","capabilities":{"canSend":true,"canResume":false,"resumeBlockedReason":"NOT_TERMINAL"}}""")
        assertNull(composerBlockedMessage(stillLive, stillLive["capabilities"]?.jsonObject))

        val missing = detail("""{"status":"ENDED","released":true,"capabilities":{"canSend":false,"canResume":false,"resumeBlockedReason":"MISSING_CONTEXT"}}""")
        assertEquals("The previous session context is no longer available.", composerBlockedMessage(missing, missing["capabilities"]?.jsonObject))
        assertFalse(canRefreshBlockedSend(missing["capabilities"]?.jsonObject))

        val trashedReleased = detail("""{"status":"ENDED","released":true,"capabilities":{"canSend":false,"canResume":false,"resumeBlockedReason":"TRASHED"}}""")
        assertEquals("Move this session to Open before resuming.", composerBlockedMessage(trashedReleased, trashedReleased["capabilities"]?.jsonObject))
        assertFalse(canRefreshBlockedSend(trashedReleased["capabilities"]?.jsonObject))

        val trashedLive = detail("""{"status":"AWAITING_INPUT","released":false,"capabilities":{"canSend":false,"canResume":false,"resumeBlockedReason":"TRASHED"}}""")
        assertEquals("Move this session to Open before sending a message.", composerBlockedMessage(trashedLive, trashedLive["capabilities"]?.jsonObject))

        val endingLive = detail("""{"status":"RUNNING","released":false,"capabilities":{"canSend":false,"canResume":false,"resumeBlockedReason":"ENDING"}}""")
        assertEquals("This session is ending and cannot accept messages right now.", composerBlockedMessage(endingLive, endingLive["capabilities"]?.jsonObject))
        assertTrue(canRefreshBlockedSend(endingLive["capabilities"]?.jsonObject))

        val offlineReleased = detail("""{"status":"SUCCEEDED","capabilities":{"canSend":false,"canResume":false,"resumeBlockedReason":"RUNNER_OFFLINE"}}""")
        assertEquals("The assigned runner is offline.", composerBlockedMessage(offlineReleased, offlineReleased["capabilities"]?.jsonObject))
        assertTrue(canRefreshBlockedSend(offlineReleased["capabilities"]?.jsonObject))

        val offlineLive = detail("""{"status":"AWAITING_INPUT","capabilities":{"canSend":false,"canResume":false,"resumeBlockedReason":"RUNNER_OFFLINE"}}""")
        assertEquals("The assigned runner is offline, so this session cannot accept messages.", composerBlockedMessage(offlineLive, offlineLive["capabilities"]?.jsonObject))
        assertTrue(canRefreshBlockedSend(offlineLive["capabilities"]?.jsonObject))

        val unknownReleased = detail("""{"status":"CANCELLED","capabilities":{"canSend":false,"canResume":false,"resumeBlockedReason":"FUTURE_REASON"}}""")
        assertEquals("This session cannot be resumed right now.", composerBlockedMessage(unknownReleased, unknownReleased["capabilities"]?.jsonObject))
        assertFalse(canRefreshBlockedSend(unknownReleased["capabilities"]?.jsonObject))

        val unknownLive = detail("""{"status":"AWAITING_INPUT","capabilities":{"canSend":false,"canResume":false,"resumeBlockedReason":"FUTURE_REASON"}}""")
        assertEquals("This session cannot accept messages right now.", composerBlockedMessage(unknownLive, unknownLive["capabilities"]?.jsonObject))
    }

    @Test fun managedRunnerAcceptingWorkLiftsOnlyOfflineRefusal() {
        val offline = detail("""{"status":"ENDED","released":true,"capabilities":{"canSend":false,"canResume":false,"resumeBlockedReason":"RUNNER_OFFLINE"}}""")
        assertNull(composerBlockedMessage(offline, effectiveSendCapabilities(offline, managedAcceptsWork = true)))
        assertEquals("The assigned runner is offline.", composerBlockedMessage(offline, effectiveSendCapabilities(offline, managedAcceptsWork = false)))

        val missing = detail("""{"status":"ENDED","released":true,"capabilities":{"canSend":false,"canResume":false,"resumeBlockedReason":"MISSING_CONTEXT"}}""")
        assertEquals("The previous session context is no longer available.", composerBlockedMessage(missing, effectiveSendCapabilities(missing, managedAcceptsWork = true)))
    }
}

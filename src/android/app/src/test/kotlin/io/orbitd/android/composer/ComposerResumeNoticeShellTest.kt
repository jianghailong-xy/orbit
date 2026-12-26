package io.orbitd.android.composer

import androidx.compose.ui.test.*
import io.orbitd.android.core.i18n.generated.Sessions
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * End-to-end Compose shell tests verifying Android's composer resume and blocked notices match iOS `ComposerView`.
 */
class ComposerResumeNoticeShellTest : ComposerShellTest() {
    @Test fun openEndedResumableSessionShowsNoResumeLineAboveComposer() {
        ComposerShell.session = ComposerShell.fields(
            """{"status":"ENDED","runState":"ENDED","lifecycleState":"OPEN","released":true,
                "capabilities":{"canSend":true,"canResume":true,"resumeBlockedReason":null,"canComplete":true,"canRestore":false}}"""
        )
        signIn(); openSession()
        assertFalse(has(hasTestTag("composer-completed-resume-notice")))
        assertFalse(has(hasTestTag("composer-blocked-notice")))
        assertFalse(shows("Sending a message will resume this session in Open."))
        assertFalse(shows(ENGLISH.t(Sessions.composerCompletedNotice)))
        compose.onNodeWithTag("composer-input").performTextInput("Continue")
        compose.onNodeWithTag("composer-send").assertIsEnabled()
    }

    @Test fun completedResumableSessionShowsIosCompletedReopenNotice() {
        ComposerShell.session = ComposerShell.fields(
            """{"status":"ENDED","runState":"ENDED","lifecycleState":"COMPLETED","released":true,
                "capabilities":{"canSend":true,"canResume":true,"resumeBlockedReason":null,"canComplete":false,"canRestore":true}}"""
        )
        signIn(); openSession()
        await { has(hasTestTag("composer-completed-resume-notice") and hasAnyAncestor(hasTestTag("composer-card"))) }
        assertTrue(shows(ENGLISH.t(Sessions.composerCompletedNotice)))
        assertFalse(shows("Sending a message will resume this session in Open."))
        assertFalse(has(hasTestTag("composer-blocked-notice")))
        compose.onNodeWithTag("composer-input").performTextInput("Reopen this")
        compose.onNodeWithTag("composer-send").assertIsEnabled()
    }

    @Test fun completedSessionDeniedResumeShowsOnlyBlockedReasonAndDisablesSend() {
        ComposerShell.session = ComposerShell.fields(
            """{"status":"ENDED","runState":"ENDED","lifecycleState":"COMPLETED","released":true,
                "capabilities":{"canSend":false,"canResume":false,"resumeBlockedReason":"MISSING_CONTEXT","canComplete":false,"canRestore":true}}"""
        )
        signIn(); openSession()
        await { has(hasTestTag("composer-blocked-notice") and hasAnyAncestor(hasTestTag("composer-card"))) }
        assertFalse(has(hasTestTag("composer-completed-resume-notice")))
        assertFalse(shows(ENGLISH.t(Sessions.composerCompletedNotice)))
        assertTrue(shows("The previous session context is no longer available."))
        assertFalse(has(hasTestTag("composer-check-again")))
        compose.onNodeWithTag("composer-input").performTextInput("Cannot send")
        compose.onNodeWithTag("composer-send").assertIsNotEnabled()
    }

    @Test fun runnerOfflineBlockedNoticeOffersCheckAgainThatRefreshesSession() {
        ComposerShell.session = ComposerShell.fields(
            """{"status":"ENDED","runState":"ENDED","lifecycleState":"OPEN","released":true,
                "capabilities":{"canSend":false,"canResume":false,"resumeBlockedReason":"RUNNER_OFFLINE","canComplete":true,"canRestore":false}}"""
        )
        signIn(); openSession()
        await { has(hasTestTag("composer-blocked-notice") and hasAnyAncestor(hasTestTag("composer-card"))) }
        assertTrue(shows("The assigned runner is offline."))
        assertTrue(has(hasTestTag("composer-check-again") and hasAnyAncestor(hasTestTag("composer-card"))))
        val readsBefore = ComposerShell.calls.count { it == "GET sessions/${ComposerShell.SESSION}" }
        compose.onNodeWithTag("composer-check-again").performClick()
        await { ComposerShell.calls.count { it == "GET sessions/${ComposerShell.SESSION}" } > readsBefore }
    }
}

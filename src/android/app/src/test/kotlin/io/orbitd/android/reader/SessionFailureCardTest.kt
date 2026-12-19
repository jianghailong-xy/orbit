package io.orbitd.android.reader

import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.performClick
import io.orbitd.android.composer.ComposerShell
import io.orbitd.android.composer.ComposerShellTest
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The failure card (docs/mocks/session-failure-cards; web SessionFailureCard): one card per failure, in the class's tone and
 * words (the shared golden table), with the transcript's own error line and retry card for the same failure giving way. An
 * older server, which sends no failureReason, keeps the earlier cards.
 */
class SessionFailureCardTest : ComposerShellTest() {
    private fun failed(cls: String, code: String, error: String, vararg events: String, extra: Map<String, kotlinx.serialization.json.JsonElement> = emptyMap()) {
        ComposerShell.runner = ComposerShell.obj("""{"id":"${ComposerShell.RUNNER}","name":"studio-mac","online":true,"status":"ONLINE",
            "version":"0.1.230","engines":[{"engine":"claude","installed":true,"auth":"yes"}],
            "modelCatalog":{"claude":[{"value":"claude-opus-5-5","label":"Opus 5.5"}]}}""")
        ComposerShell.session = buildMap {
            put("status", JsonPrimitive("FAILED"))
            put("runStatus", JsonPrimitive("FAILED"))
            put("error", JsonPrimitive(error))
            put("failureReason", ComposerShell.obj("""{"class":"$cls","code":"$code","said":null,"canRetry":true}"""))
            put("assignedRunner", ComposerShell.obj("""{"id":"${ComposerShell.RUNNER}","name":"studio-mac"}"""))
            putAll(extra)
        }
        ComposerShell.events = events.map(ComposerShell::obj)
    }
    private fun user(seq: Int, text: String) = """{"type":"user","seq":$seq,"payload":{"text":"$text"}}"""
    private fun error(seq: Int, message: String) = """{"type":"error","seq":$seq,"payload":{"message":"$message"}}"""
    private fun button(text: String) = hasText(text) and hasClickAction() and isEnabled()
    private fun showsPart(text: String) = has(hasText(text, substring = true))
    private fun awaitPart(text: String) = await { showsPart(text) }

    @Test fun aHarnessFailureDrawsTheOrbitCardAndTheTranscriptLineGivesWay() {
        val said = "Engine process exited unexpectedly."
        failed("HARNESS", "ENGINE_EXITED", said, user(1, "Ship it"), error(2, said))
        signIn(); openSession()
        awaitText("Orbit hit a problem")
        awaitText("This wasn't caused by your message or your task. Nothing had run yet, so it's safe to try again.")
        assertTrue(has(button("Try again")))
        assertTrue(has(button("Chat about this")))
        assertTrue("the transcript's own error line gives way to the card", !shows(said))
        compose.onNode(hasTestTag("session-failure-card:details-toggle")).performClick()
        awaitText("Code: ENGINE_EXITED")
        assertTrue("the details hold the raw error", shows(said))
    }

    @Test fun aLimitReachedIsAGreyWaitWithTheAutoRetrySwitch() {
        // A second credential that runs Claude, so the board's second press has somewhere to go (the review's finding).
        ComposerShell.providers = """[{"slug":"youdao-1","label":"Youdao","engines":["claude"]}]"""
        failed("PROVIDER_LIMIT", "USAGE_LIMIT", "You've hit your session limit · resets 6:20pm (Europe/Berlin)",
            user(1, "Ship it"), error(2, "You've hit your session limit · resets 6:20pm (Europe/Berlin)"),
            // The limit's window counts from the failure: the reset reads ahead of now, so the switch can be armed.
            extra = mapOf("lastTurnAt" to JsonPrimitive(java.time.Instant.now().toString())))
        signIn(); openSession()
        awaitText("5-hour limit reached")
        awaitPart("studio-mac's limit on Claude is used up.")
        assertTrue("the switch row carries the Auto-retry press", has(hasTestTag("session-failure-card:auto-retry")))
        awaitText("Switch account or model")
        assertFalse("no retry card of the transcript's beside it", has(hasTestTag("auto-retry-card")))
    }

    @Test fun aProjectRuleStoppedTheRunIsAWaitNotAFailure() {
        failed("POLICY_GATE", "DEPENDENCY_BASE_NOT_LANDED", "DEPENDENCY_BASE_NOT_LANDED: missing",
            user(1, "Ship it"),
            extra = mapOf("sourceRef" to JsonPrimitive("refs/heads/project/release"),
                "sourceState" to JsonPrimitive("REFUSED")))
        signIn(); openSession()
        awaitText("Waiting for a prerequisite")
        awaitText("project/release doesn't have the work this task depends on yet. Orbit stopped the run before it started.")
        assertFalse("the never-started card gives way to the failure card", shows("This run never started"))
        assertTrue(has(button("Chat about this")))
    }

    @Test fun aClassThisBuildDoesNotKnowDrawsTheGenericCard() {
        failed("SOMETHING_NEWER", "X", "The engine exited unexpectedly.", user(1, "Ship it"), error(2, "The engine exited unexpectedly."))
        signIn(); openSession()
        awaitText("This run failed")
        awaitText("The engine exited unexpectedly.")
        assertTrue(has(button("Try again")))
    }

    @Test fun anOlderServerKeepsTheRetryCardItAlwaysDrew() {
        // No failureReason: the failure an earlier card reads out of the error's text keeps that card (web showsFailureCard).
        val quota = "You've hit your session limit · resets 6:20pm (Europe/Berlin)"
        ComposerShell.session = buildMap {
            put("status", JsonPrimitive("FAILED"))
            put("error", JsonPrimitive(quota))
            put("assignedRunner", ComposerShell.obj("""{"id":"${ComposerShell.RUNNER}","name":"studio-mac"}"""))
        }
        ComposerShell.events = listOf(user(1, "Ship it"), """{"type":"assistant","seq":2,"payload":{"text":"$quota"}}""").map(ComposerShell::obj)
        signIn(); openSession()
        awaitText("5-hour limit reached")
        assertTrue(has(hasTestTag("auto-retry-card")))
        assertFalse("no failure card without the server's failureReason", has(hasTestTag("session-failure-card")))
    }

    @Test fun aTaskCheckNamesBothExitCodes() {
        failed("TASK_CHECK", "CHECK_MISMATCH", "acceptance command exited 1; expected 0", user(1, "Ship it"),
            extra = mapOf("taskId" to JsonPrimitive("task-1")))
        signIn(); openSession()
        awaitText("The task's check failed")
        awaitText("The command exited with 1. The task expects 0.")
        assertTrue(has(hasTestTag("session-failure-card:START_IT_AGAIN")))
    }
}

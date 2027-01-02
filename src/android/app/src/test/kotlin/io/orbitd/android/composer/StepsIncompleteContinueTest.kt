package io.orbitd.android.composer

import androidx.compose.ui.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/**
 * `antigravity-steps-incomplete` notice row (parity with web `StepsIncompleteNoticeRow` and Apple `ConsoleView`):
 * offers an inline `"Continue"` button sending `AutoRetryLogic.continueMessage` while idle and unsettled, and hides
 * the button once a subsequent user message has moved the conversation past it.
 */
class StepsIncompleteContinueTest : ComposerShellTest() {
    private val at = "2027-01-02T04:06:36.000Z"

    private fun setup(settled: Boolean) {
        ComposerShell.runner = ComposerShell.obj(
            """{"id":"${ComposerShell.RUNNER}","name":"HPC","displayName":"HPC","online":true,"status":"ONLINE",
                "version":"0.2.5","engines":[{"engine":"antigravity","installed":true,"auth":"yes"}],
                "modelCatalog":{"antigravity":[{"value":"gemini-4-carbon","label":"Gemini Carbon"}]}}"""
        )
        ComposerShell.session = mapOf(
            "provider" to JsonPrimitive("antigravity"),
            "engine" to JsonPrimitive("antigravity"),
            "status" to JsonPrimitive("AWAITING_INPUT"),
            "runState" to JsonPrimitive("AWAITING_INPUT"),
            "runStatus" to JsonPrimitive("AWAITING_INPUT"),
            "phase" to JsonPrimitive("IDLE"),
            "released" to JsonPrimitive(false),
            "lastTurnAt" to JsonPrimitive(at),
            "assignedRunner" to ComposerShell.obj("""{"id":"${ComposerShell.RUNNER}","name":"HPC","displayName":"HPC"}"""),
        )
        val base = mutableListOf(
            ComposerShell.obj("""{"type":"user","seq":1,"ts":"$at","payload":{"text":"Design 3-day billing emails"}}"""),
            ComposerShell.obj("""{"type":"assistant","seq":2,"ts":"$at","payload":{"text":"Next I will invoke Fable to review."}}"""),
            ComposerShell.obj("""{"type":"system","seq":3,"ts":"$at","payload":{"notice":"Antigravity ended this turn with steps still in progress.","noticeKind":"antigravity-steps-incomplete","provider":"antigravity"}}"""),
            ComposerShell.obj("""{"type":"turn_end","seq":4,"ts":"$at","payload":{"subtype":"success"}}"""),
        )
        if (settled) {
            base += ComposerShell.obj("""{"type":"user","seq":5,"ts":"$at","payload":{"text":"Continue where you left off."}}""")
        }
        ComposerShell.events = base
    }

    @Test fun unsettledNoticeOffersContinueAndSendsContinueMessage() {
        setup(settled = false)
        signIn(); openSession()
        awaitText("Antigravity ended this turn with steps still in progress.")
        compose.onNodeWithTag("steps-incomplete:continue").performScrollTo().performClick()
        await { ComposerShell.body("POST sessions/${ComposerShell.SESSION}/turns") != null }
        val sent = ComposerShell.body("POST sessions/${ComposerShell.SESSION}/turns")!!
        assertEquals("Continue where you left off.", sent["content"]?.jsonPrimitive?.content)
    }

    @Test fun settledNoticeMutesAndDropsContinueButton() {
        setup(settled = true)
        signIn(); openSession()
        awaitText("Antigravity ended this turn with steps still in progress.")
        assertEquals(0, compose.onAllNodesWithTag("steps-incomplete:continue").fetchSemanticsNodes().size)
    }
}

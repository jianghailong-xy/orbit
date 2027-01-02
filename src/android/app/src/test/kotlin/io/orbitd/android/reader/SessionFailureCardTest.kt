package io.orbitd.android.reader

import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isEnabled
import androidx.compose.ui.test.performClick
import io.orbitd.android.composer.ComposerCatalog
import io.orbitd.android.composer.ComposerShell
import io.orbitd.android.composer.ComposerShellTest
import io.orbitd.android.composer.OrbitModels
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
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

    // Continue on another engine (docs/limit-engine-switch-design.md; web WorkspaceView.failureCard.test)

    private val limit = "You've hit your session limit · resets 6:20pm (Europe/Berlin)"
    private fun limited(codexUsed: Int, vararg events: String, canSwitch: Boolean = true) {
        failed("PROVIDER_LIMIT", "USAGE_LIMIT", limit, *events, extra = mapOf("canSwitchEngine" to JsonPrimitive(canSwitch),
            "provider" to JsonPrimitive("claude"), "engine" to JsonPrimitive("claude"), "permissionMode" to JsonPrimitive("auto")))
        val later = java.time.Instant.now().plusSeconds(3600)
        ComposerShell.runner = ComposerShell.obj("""{"id":"${ComposerShell.RUNNER}","name":"studio-mac","online":true,"status":"ONLINE",
            "version":"0.1.230","engines":[{"engine":"claude","installed":true,"auth":"yes"},{"engine":"codex","installed":true,"auth":"yes"}],
            "modelCatalog":{"claude":[{"value":"claude-opus-5-5","label":"Opus 5.5"}],"codex":[{"value":"gpt-6","label":"GPT-6"}]},
            "planUsage":{"codex":{"provider":"codex","primary":{"utilization":$codexUsed,"resetsAt":"$later","windowDurationMins":300}}}}""")
    }
    private fun openChooser() {
        signIn(); openSession()
        await { has(button("Switch account or model")) }
        compose.onNode(hasTestTag("session-failure-card:SWITCH_ACCOUNT_OR_MODEL")).performClick()
        awaitText("Continues from Orbit's record")
    }
    private fun confirmSwitch(door: String): kotlinx.serialization.json.JsonObject {
        compose.onNode(hasTestTag("session-failure-card:engine:codex")).performClick()
        awaitText("Continue on GPT-6?")
        awaitText("Codex starts a new conversation from Orbit's record of this one. Long history is summarized.")
        awaitText("This session's history will be sent to OpenAI.")
        assertFalse("the mode stays, so nothing is said of it", showsPart("Permission mode changes"))
        compose.onNode(button("Continue")).performClick()
        await { ComposerShell.bodies.any { it.first == "POST sessions/${ComposerShell.SESSION}/$door" } }
        return ComposerShell.obj(ComposerShell.bodies.last { it.first == "POST sessions/${ComposerShell.SESSION}/$door" }.second)
    }

    @Test fun aLimitOffersAnotherEngineAndSendsTheFailedMessageThere() {
        limited(29, user(1, "Ship it"), error(2, limit))
        openChooser()
        assertTrue(has(hasText("Codex · GPT-6")))
        assertTrue(has(hasText("71% left")))
        val body = confirmSwitch("retry-message")
        assertEquals(ComposerShell.obj("""{"engine":"codex","switchEngine":true,"provider":"codex","model":"gpt-6"}"""), body)
    }

    @Test fun aTurnThatHadWorkedContinuesThere() {
        limited(29, user(1, "Ship it"), """{"type":"tool_use","seq":2,"payload":{"id":"t1","name":"Bash","input":{"command":"ls"}}}""", error(3, limit))
        openChooser()
        val body = confirmSwitch("resume")
        assertEquals(JsonPrimitive("Continue where you left off."), body["content"])
        assertEquals(JsonPrimitive("codex"), body["engine"])
        assertEquals(JsonPrimitive(true), body["switchEngine"])
    }

    @Test fun aSpentEngineIsListedButNotPickable() {
        limited(100, user(1, "Ship it"), error(2, limit))
        openChooser()
        assertTrue(showsPart("Resets "))
        assertTrue(has(hasTestTag("session-failure-card:engine:codex") and !isEnabled()))
    }

    @Test fun nothingIsOfferedWhereTheServerDoesNotAllowIt() {
        limited(29, user(1, "Ship it"), error(2, limit), canSwitch = false)
        signIn(); openSession()
        awaitText("5-hour limit reached")
        await { ComposerShell.calls.any { it.startsWith("GET runners") } }
        assertFalse(has(button("Switch account or model")))
    }

    @Test fun orbitsOwnModelsAreNeverAmongTheEnginesToContinueOn() {
        val runner = ComposerShell.obj("""{"id":"r","engines":[{"engine":"claude","installed":true,"auth":"yes"},{"engine":"opencode","installed":true}]}""")
        val orbit = ComposerShell.obj("""{"slug":"${OrbitModels.PROVIDER}","label":"Orbit","runtime":"opencode","engines":["opencode"],
            "models":[{"value":"deepseek-flash","label":"DeepSeek V4.1 Flash"}],"defaultModel":"deepseek-flash"}""")
        val detail = ComposerShell.obj("""{"canSwitchEngine":true,"failureReason":{"class":"PROVIDER_LIMIT","code":"USAGE_LIMIT"}}""")
        val catalog = ComposerCatalog(runner, listOf(orbit))
        assertTrue("a new session may pick them", catalog.engines().any { engine -> engine.providers.any { it.id == OrbitModels.PROVIDER } })
        assertEquals(listOf("opencode"), EngineSwitch.targets(detail, "claude", catalog, 0).map { it.provider })
        // Nor where they are the only thing an engine could run on.
        val signedOut = ComposerShell.obj("""{"id":"r","engines":[{"engine":"claude","installed":true,"auth":"yes"},{"engine":"codex","installed":true,"auth":"no"}]}""")
        val alone = ComposerShell.obj("""{"slug":"${OrbitModels.PROVIDER}","label":"Orbit","runtime":"codex","engines":["codex"],
            "models":[{"value":"deepseek-flash","label":"DeepSeek V4.1 Flash"}],"defaultModel":"deepseek-flash"}""")
        assertEquals(emptyList<EngineSwitchTarget>(), EngineSwitch.targets(detail, "claude", ComposerCatalog(signedOut, listOf(alone)), 0))
    }

    @Test fun aSessionOrbitsOwnModelsStoppedIsOfferedNoOtherEngine() {
        val catalog = ComposerCatalog(ComposerShell.obj("""{"id":"r","engines":[{"engine":"claude","installed":true,"auth":"yes"},{"engine":"opencode","installed":true}]}"""), emptyList())
        fun offered(code: String) = EngineSwitch.targets(ComposerShell.obj(
            """{"canSwitchEngine":true,"failureReason":{"class":"PROVIDER_LIMIT","code":"$code"}}"""), "opencode", catalog, 0).map { it.engine }
        assertEquals(listOf("claude"), offered("USAGE_LIMIT"))
        // The last two come with paying, and have no card in this app.
        (OrbitModels.STOP_CODES + listOf("ORBIT_MODELS_BALANCE_EMPTY", "ORBIT_MODELS_MONTHLY_LIMIT")).forEach {
            assertEquals(it, emptyList<String>(), offered(it))
        }
    }

    @Test fun theConversationSaysWhereItChangedEngine() {
        fun switched(seq: Long, to: String) = io.orbitd.android.core.realtime.RunEvent("system", seq, ComposerShell.obj(
            """{"noticeKind":"engine-switched","notice":"raw","fromEngine":"claude","toEngine":"$to","model":"gpt-6"}"""))
        val rows = transcriptRows(listOf(switched(1, "codex"), switched(2, "later-engine"))).map { it.event }
        assertEquals(listOf(EngineSwitch.ROW, "notice"), rows.map { it.type })
        assertEquals("Continued on Codex (gpt-6). It ran on Claude Code before.", EngineSwitch.line(rows[0].fields))
        assertEquals("an engine this app doesn't know keeps the event's own sentence", "raw", rows[1].body())
    }
}

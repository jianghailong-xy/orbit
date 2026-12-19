package io.orbitd.android.composer

import androidx.compose.ui.test.*
import io.orbitd.android.core.net.ApiResponse
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/**
 * Transcript sign-in card (`AuthErrorCard`, parity with web `AuthErrorCard` and iOS `AuthErrorCardView`):
 * - draws an actionable sign-in card for open `auth_error` events, quoting pre-inbox failed messages via `GET /retry-message`
 *   rather than an already-answered earlier turn bubble;
 * - transitions to a neutral `"Signed in to <Engine> on “<Runner>”"` ready state once authentication completes after the failure,
 *   while ignoring stale pre-failure `auth == "yes"` cache entries;
 * - offers `"Continue"` (`Sends “Continue where you left off.”`) when the failed turn had no user message (`nothingToResend`).
 */
class AuthErrorCardTest : ComposerShellTest() {
    private val failedAt = "2026-12-19T00:30:00.000Z"
    private val loginAt = "2026-12-19T00:35:00.000Z"
    private val recapAt = "2026-12-18T04:25:00.000Z"
    private val refused =
        "Failed to authenticate: Claude Code is installed on this runner but not signed in — sign in from here, or run `claude auth login` on that machine."
    private val lostTurn = "Check why both Android unit-test jobs failed and rerun them."

    private fun button(text: String) = hasText(text) and hasClickAction() and isEnabled()

    private fun setupSession(auth: String, loginJson: String, heartbeatAt: String? = null) {
        val beat = heartbeatAt?.let { ""","lastHeartbeatAt":"$it"""" }.orEmpty()
        ComposerShell.runner = ComposerShell.obj(
            """{"id":"${ComposerShell.RUNNER}","name":"Orbit Cloud","displayName":"Orbit Cloud","online":true,"status":"ONLINE",
                "version":"0.1.230"$beat,"engines":[{"engine":"claude","installed":true,"auth":"$auth"}],
                "modelCatalog":{"claude":[{"value":"claude-opus-5-5","label":"Opus 5.5"}]}}"""
        )
        ComposerShell.answers["GET runners/${ComposerShell.RUNNER}/login"] = {
            ApiResponse(200, loginJson.encodeToByteArray())
        }
        ComposerShell.session = mapOf(
            "provider" to JsonPrimitive("claude"),
            "engine" to JsonPrimitive("claude"),
            "status" to JsonPrimitive("FAILED"),
            "runState" to JsonPrimitive("FAILED"),
            "runStatus" to JsonPrimitive("FAILED"),
            "finishedAt" to JsonPrimitive(failedAt),
            "lastTurnAt" to JsonPrimitive(failedAt),
            "assignedRunner" to ComposerShell.obj("""{"id":"${ComposerShell.RUNNER}","name":"Orbit Cloud","displayName":"Orbit Cloud"}"""),
        )
        ComposerShell.events = listOf(
            ComposerShell.obj("""{"type":"user","seq":1,"ts":"$recapAt","payload":{"text":"Investigate the Android CI failure on main."}}"""),
            ComposerShell.obj("""{"type":"assistant","seq":2,"ts":"$recapAt","payload":{"text":"Delegating the Gradle check."}}"""),
            ComposerShell.obj("""{"type":"turn_end","seq":3,"ts":"$recapAt","payload":{"subtype":"success"}}"""),
            buildJsonObject {
                put("type", "error")
                put("seq", 4)
                put("ts", failedAt)
                putJsonObject("payload") { put("message", refused) }
            },
        )
    }

    @Test fun preInboxFailureWhileSignedOutQuotesServerRetryMessageInsteadOfAnsweredTurn() {
        ComposerShell.retryMessage = """{"text":"$lostTurn"}"""
        setupSession(auth = "no", loginJson = """{"status":null,"engine":null,"url":null,"userCode":null,"message":null}""")
        signIn(); openSession()
        awaitText("Sign-in expired on “Orbit Cloud”")
        await { shows(lostTurn) }
        assertTrue(has(button("Sign in to Claude Code")))
        assertTrue(has(button("Retry — re-send my last message")))
    }

    @Test fun postFailureLoginFlipsCardToReadyAndRetriesThroughRetryDoor() {
        ComposerShell.retryMessage = """{"text":"$lostTurn"}"""
        setupSession(
            auth = "yes",
            loginJson = """{"status":"done","engine":"claude","account":null,"at":"$loginAt"}""",
            heartbeatAt = loginAt,
        )
        signIn(); openSession()
        awaitText("Signed in to Claude Code on “Orbit Cloud”")
        assertTrue(shows("This runner is ready."))
        assertTrue(shows(lostTurn))
        assertFalse(shows("Sign-in expired on “Orbit Cloud”"))
        compose.onNode(button("Retry — re-send my last message")).performScrollTo().performClick()
        await { ComposerShell.calls.any { it == "POST sessions/${ComposerShell.SESSION}/retry-message" } }
    }

    @Test fun emptyWakeFailureAfterReauthenticationOffersContinue() {
        ComposerShell.retryMessage = """{"text":"","nothingToResend":true}"""
        setupSession(
            auth = "yes",
            loginJson = """{"status":"done","engine":"claude","account":null,"at":"$loginAt"}""",
            heartbeatAt = loginAt,
        )
        signIn(); openSession()
        awaitText("Signed in to Claude Code on “Orbit Cloud”")
        assertTrue(shows("This runner is ready — nothing to re-send, so continue where it left off."))
        assertTrue(shows("Sends “Continue where you left off.”"))
        compose.onNode(button("Continue")).performScrollTo().performClick()
        await { ComposerShell.body("POST sessions/${ComposerShell.SESSION}/turns") != null }
        val sent = ComposerShell.body("POST sessions/${ComposerShell.SESSION}/turns")!!
        assertEquals("Continue where you left off.", sent["content"]?.jsonPrimitive?.content)
    }

    @Test fun stalePreFailureAuthYesWithoutPostFailureLoginStaysSignedOut() {
        ComposerShell.retryMessage = """{"text":"$lostTurn"}"""
        setupSession(auth = "yes", loginJson = """{"status":null,"engine":null,"url":null,"userCode":null,"message":null}""")
        signIn(); openSession()
        awaitText("Sign-in expired on “Orbit Cloud”")
        assertFalse(shows("Signed in to Claude Code on “Orbit Cloud”"))
    }
}

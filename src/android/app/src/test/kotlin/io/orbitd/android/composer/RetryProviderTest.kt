package io.orbitd.android.composer

import androidx.compose.ui.test.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** A07-8 (iOS 163e67872): a Retry pressed after picking a provider in the composer re-sends on it — the retry door gets the pick,
 * with the session's engine beside it (contract §3.5), and its account (RetryIdentityDto) — and one pressed with nothing picked
 * re-sends where the session is. */
class RetryProviderTest : ComposerShellTest() {
    private fun failedSession() {
        ComposerShell.providers = """[{"slug":"deepseek","label":"DeepSeek","runtime":"claude","presetSlug":"deepseek",
            "models":[{"value":"deepseek-chat","label":"DeepSeek Chat"}]}]"""
        ComposerShell.session = mapOf("status" to JsonPrimitive("FAILED"), "runState" to JsonPrimitive("FAILED"), "runStatus" to JsonPrimitive("FAILED"),
            "retryAttempts" to JsonPrimitive(3),
            "capabilities" to ComposerShell.obj("""{"canSend":false,"canResume":true,"canComplete":true}"""))
        ComposerShell.events = listOf(
            ComposerShell.obj("""{"type":"user","seq":1,"payload":{"text":"Run the migration"}}"""),
            ComposerShell.obj(buildJsonObject {
                put("type", "assistant"); put("seq", 2)
                putJsonObject("payload") { put("text", "API Error: 529 {\"type\":\"overloaded_error\",\"message\":\"Overloaded\"}") }
            }.toString()),
        )
    }
    private fun retryFromTheCard() {
        val retry = hasText("Retry now") and hasClickAction() and isEnabled()
        await { has(retry) }
        compose.onNode(retry).performScrollTo().performClick()
        await { ComposerShell.calls.any { it == "POST sessions/${ComposerShell.SESSION}/retry-message" } }
    }

    @Test fun aRetryAfterAProviderPickRunsOnThePick() {
        failedSession()
        signIn(); openSession(); openModelMenu()
        compose.onNode(hasText("DeepSeek") and hasClickAction() and hasAnyAncestor(isDialog())).performScrollTo().performClick()
        // What the pick will do, and when (A07-19 (a)): the session has ended, so its next message.
        awaitText("Your next message uses DeepSeek.")
        compose.onNode(hasText("Close") and hasAnyAncestor(isDialog())).performClick()
        retryFromTheCard()
        assertEquals(buildJsonObject { put("provider", "deepseek"); put("engine", "claude") },
            ComposerShell.body("POST sessions/${ComposerShell.SESSION}/retry-message"))
    }

    @Test fun aRetryWithNothingPickedGoesWhereTheSessionIs() {
        failedSession()
        signIn(); openSession()
        retryFromTheCard()
        assertEquals(JsonObject(emptyMap()), ComposerShell.body("POST sessions/${ComposerShell.SESSION}/retry-message") ?: JsonObject(emptyMap()))
    }
}

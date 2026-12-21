package io.orbitd.android.management

import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

/**
 * Fix with an agent (docs/mocks/provider-connect-fix-with-agent): the message a New Session opens with holds the key's name and slug,
 * its kind, protocol and endpoint, the model tested and the error — scrubbed — and never the key. The same cases as OrbitKit
 * `KeyFixTests` and web's lib/keyFixPrompt.ts.
 */
class KeyFixTest {
    private val key = "sk-cp-abcdefghijklmnopqrstuvwxyz0123456789"

    private fun facts(error: String, model: String? = "qwen3.8-27b", baseUrl: String = "https://llm.example.internal/v1", runtime: String = "claude",
        savedOff: Boolean = true) = KeyFix.Facts("My endpoint", "my-endpoint", KeyFix.kind(null), runtime, baseUrl, model, error, savedOff)

    @Test fun theMessageIsTheBoards() {
        val error = """404 Not Found from https://llm.example.internal/v1/messages — model "qwen3.8-27b" does not exist"""
        assertEquals("The API key “My endpoint” (slug my-endpoint, custom endpoint, Anthropic Messages protocol, " +
            "base URL https://llm.example.internal/v1) failed its connection test with model qwen3.8-27b: " +
            """404 Not Found from https://llm.example.internal/v1/messages — model "qwen3.8-27b" does not exist. """ +
            "It is saved as disabled. Find out why and fix its settings with provider_update (endpoint, " +
            "protocol or models). You cannot see the key itself: if the key is what's wrong, tell me instead.", KeyFix.prompt(facts(error)))
    }

    @Test fun theMessageNeverHoldsTheKey() {
        val text = KeyFix.prompt(facts("401 Unauthorized: invalid api key $key"), secrets = listOf(key))
        assertTrue(text.contains("slug my-endpoint"))
        assertTrue(text.contains("401 Unauthorized"))
        assertTrue(text.contains("provider_update"))
        assertFalse(text.contains(key))
        // Not even when the caller forgot to name it: an `sk-…` key is taken out by its shape.
        assertFalse(KeyFix.prompt(facts("invalid api key $key")).contains(key))
        // No model tested, nothing said about one; a key not saved off says nothing about that either.
        val plain = KeyFix.prompt(facts("timeout", model = null, savedOff = false))
        assertTrue(plain.contains("failed its connection test: timeout."))
        assertFalse(plain.contains("saved as disabled"))
    }

    @Test fun theEndpointLosesWhatACredentialCouldRideIn() {
        assertEquals("https://llm.example.internal/v1", KeyFix.scrubEndpoint(" https://user:secret@llm.example.internal/v1/?key=abc#frag "))
        assertEquals("https://api.deepseek.com/anthropic", KeyFix.scrubEndpoint("https://api.deepseek.com/anthropic"))
        // Not a URL at all: scrubbed as text.
        assertEquals("token=[redacted]", KeyFix.scrubEndpoint("token=abcdef"))
    }

    @Test fun textLosesAnythingShapedLikeACredential() {
        assertEquals("sent Bearer [redacted] back", KeyFix.scrubText("sent Bearer abc.def-ghi back"))
        assertEquals("""{"api_key": "[redacted]"}""", KeyFix.scrubText("""{"api_key": "abc123"}"""))
        assertEquals("used [redacted] here", KeyFix.scrubText("used sk-live_1234567890 here"))
        assertEquals("id [redacted] refused", KeyFix.scrubText("id 0123456789abcdef0123456789abcdef0 refused"))
        assertEquals("mine is [redacted] ok", KeyFix.scrubText("mine is hunter22 ok", secrets = listOf("hunter22", "  ")))
        // A short secret is not worth hunting: it would take out ordinary words.
        assertEquals("the cat sat", KeyFix.scrubText("the cat sat", secrets = listOf("cat")))
    }

    @Test fun theKindAndProtocolNameTheKeyForAPerson() {
        assertEquals("custom endpoint", KeyFix.kind(null))
        assertEquals("custom endpoint", KeyFix.kind(""))
        assertEquals("DeepSeek key", KeyFix.kind("deepseek"))
        assertEquals("DeepSeek key", KeyFix.kind("deepseek-harness"))
        assertEquals("Moonshot (Kimi) key", KeyFix.kind("moonshot"))
        assertEquals("Qwen key", KeyFix.kind("qwen-coding-plan"))
        assertTrue(KeyFix.prompt(facts("x", runtime = "codex")).contains("OpenAI Responses protocol"))
        assertTrue(KeyFix.prompt(facts("x", runtime = "next")).contains("next protocol"))
    }

    @Test fun theTestAsksWithTheModelASessionWouldGet() {
        fun key(raw: String) = Wire.json.parseToJsonElement(raw).jsonObject
        val two = key("""{"slug":"k","runtime":"claude","models":[{"value":"m-1","label":"M 1"},{"value":"m-2","label":"M 2"}],"defaultModel":"m-2"}""")
        assertEquals("m-2", KeyFix.probeModel(two))
        assertEquals("m-1", KeyFix.probeModel(two, picked = "m-1"))
        assertEquals("m-1", KeyFix.probeModel(key("""{"slug":"k","runtime":"claude","models":[{"value":"m-1","label":"M 1"}]}""")))
        assertEquals("", KeyFix.probeModel(key("""{"slug":"k","runtime":"claude","models":[]}""")))
    }

    @Test fun thePanelsWords() {
        assertEquals("Connection test failed", KeyFix.TEST_FAILED)
        assertEquals("Fix with an agent", KeyFix.FIX_WITH_AGENT)
        assertEquals("Save anyway", KeyFix.SAVE_ANYWAY)
        assertEquals("Saves this key as disabled and prepares a message for you to review and send.", KeyFix.HELP)
        assertEquals("Test and enable", KeyFix.TEST_AND_ENABLE)
        assertEquals("A message to fix “My endpoint” is ready.", KeyFix.ready("My endpoint"))
        assertEquals("Use it", KeyFix.USE_IT)
        assertEquals("Dismiss", KeyFix.DISMISS)
    }
}

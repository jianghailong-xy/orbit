package io.orbitd.android.management

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

/** iOS's ProviderKeyEditTests, word for word: only what changed is sent. */
class KeyEditTest {
    private val key = Json.parseToJsonElement("""{"id":"k1","slug":"deepseek","label":"DeepSeek","baseUrl":"https://api.deepseek.com/anthropic",
        "defaultModel":"deepseek-v4-pro","enabled":true,
        "models":[{"value":"deepseek-v4-pro","label":"DeepSeek V4 Pro"},{"value":"deepseek-v4.1-flash","label":""}]}""").jsonObject

    private fun changes(name: String = "DeepSeek", apiKey: String = "", endpoint: String = "https://api.deepseek.com/anthropic",
                        defaultModel: String? = "deepseek-v4-pro", enabled: Boolean = true) =
        KeyEdit.changes(key, name, apiKey, endpoint, defaultModel, enabled)?.toString()

    @Test fun nothingChangedSendsNothing() {
        assertNull(changes())
        assertNull(changes(name = " DeepSeek ", apiKey = "   "))
        assertFalse(KeyEdit.canSave(key, "DeepSeek", "", "https://api.deepseek.com/anthropic", "deepseek-v4-pro", true))
    }

    @Test fun onlyWhatChangedIsSent() {
        assertEquals("""{"label":"Work DeepSeek"}""", changes(name = "Work DeepSeek "))
        assertEquals("""{"apiKey":"sk-new"}""", changes(apiKey = " sk-new "))
        assertEquals("""{"baseUrl":"https://proxy.example/anthropic"}""", changes(endpoint = "https://proxy.example/anthropic"))
        assertEquals("""{"defaultModel":"deepseek-v4.1-flash"}""", changes(defaultModel = "deepseek-v4.1-flash"))
        assertEquals("""{"enabled":false}""", changes(enabled = false))
    }

    @Test fun anEmptyNameOrEndpointCannotBeSaved() {
        assertFalse(KeyEdit.canSave(key, "  ", "", "https://api.deepseek.com/anthropic", "deepseek-v4-pro", true))
        assertFalse(KeyEdit.canSave(key, "DeepSeek", "", " ", "deepseek-v4-pro", true))
        assertTrue(KeyEdit.canSave(key, "DeepSeek", "", "https://api.deepseek.com/anthropic", "deepseek-v4-pro", false))
    }

    @Test fun theModelsAreNamedByTheirListElseTheirId() {
        assertEquals(listOf("deepseek-v4-pro" to "DeepSeek V4 Pro", "deepseek-v4.1-flash" to "deepseek-v4.1-flash"), KeyEdit.models(key))
        assertEquals("Delete “DeepSeek”?", KeyEdit.deleteTitle("DeepSeek"))
    }
}

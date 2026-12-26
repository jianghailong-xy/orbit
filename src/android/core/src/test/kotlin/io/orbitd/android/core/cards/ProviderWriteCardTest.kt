package io.orbitd.android.core.cards

import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/**
 * A provider write asked on the owner's card (OrbitKit `ProviderWritePreview`, web `ProviderWriteBody`): the card reads the fields the
 * write sets by name and the models one a row, its yes says what it does, there is no standing yes, and the key is never a value.
 */
class ProviderWriteCardTest {
    private val update = buildJsonObject {
        put("slug", "ollama-hpc-responses")
        putJsonArray("models") {
            addJsonObject { put("label", "Qwen3.8 27B (Ollama, 64K)"); put("value", "qwen3.8:27b"); put("contextWindow", 65536) }
            addJsonObject { put("label", "Qwen3 Coder 30B (Ollama, 64K)"); put("value", "qwen3-coder:30b"); put("contextWindow", 65536) }
        }
        put("defaultModel", "qwen3.8:27b")
    }
    private val create = buildJsonObject {
        put("label", "Local vLLM"); put("runtime", "codex"); put("baseUrl", "http://127.0.0.1:8000/v1"); put("apiKey", "(set — not shown)")
    }
    private fun card(tool: String, input: JsonObject): InteractionCard {
        val source = fixture().obj("snapshot")!!
        val approval = buildJsonObject {
            put("id", "p1"); put("sessionId", fixture().text("sessionId")); put("toolName", tool); put("input", input); put("status", "PENDING")
        }
        return cardList(JsonObject(source + ("approvals" to JsonArray(listOf(approval))))).single { it.key == "approval:p1" }
    }

    @Test fun eachWriteHasItsOwnHeadingAndYesAndNoStandingYes() {
        val change = card(ProviderWriteCards.updateTool, update)
        assertEquals(CardFamily.PROVIDER, change.family)
        assertEquals("Change this provider?", change.title)
        assertEquals(listOf(CardVerb.SAVE_CHANGES, CardVerb.DENY), change.actions)
        val add = card(ProviderWriteCards.createTool, create)
        assertEquals("Add this provider?", add.title)
        assertEquals(listOf(CardVerb.ADD_PROVIDER, CardVerb.DENY), add.actions)
        assertEquals("Add it", CardVerb.ADD_PROVIDER.label)
        val delete = card(ProviderWriteCards.deleteTool, buildJsonObject { put("slug", "old") })
        assertEquals("Delete this provider?", delete.title)
        assertEquals(listOf(CardVerb.DELETE_IT, CardVerb.DENY), delete.actions)
    }

    @Test fun theYesAllowsAndTheNoDenies() {
        val change = card(ProviderWriteCards.updateTool, update)
        fun behavior(verb: CardVerb) = Wire.json.parseToJsonElement(CardRequests.build(change, verb).body!!.decodeToString()).jsonObject.text("behavior")
        assertEquals("allow", behavior(CardVerb.SAVE_CHANGES))
        assertEquals("deny", behavior(CardVerb.DENY))
    }

    @Test fun anUpdateReadsAsItsFieldsAndModels() {
        val read = ProviderWriteCards.read(ProviderWriteCards.updateTool, update)
        assertEquals("ollama-hpc-responses", read.name)
        assertEquals("nothing the write leaves alone", listOf(ProviderWriteField("Default model", "qwen3.8:27b", true)), read.fields)
        assertEquals(listOf(true, false), read.models?.map { it.isDefault })
        assertEquals("Qwen3 Coder 30B (Ollama, 64K) · 64K context", read.models?.get(1)?.detail)
    }

    @Test fun anAddNamesItsProtocolAndNeverShowsAKey() {
        val read = ProviderWriteCards.read(ProviderWriteCards.createTool, buildJsonObject {
            create.forEach { (k, v) -> put(k, v) }; put("token", "secret-value"); put("region", "eu")
        })
        assertEquals("Local vLLM", read.name)
        assertEquals(listOf("OpenAI Responses (codex)", "http://127.0.0.1:8000/v1", "Set — not shown", "eu", "Set — not shown"), read.fields.map { it.value })
        assertFalse(read.fields.any { "secret-value" in it.value })
        assertNull(read.models)
        assertEquals("64K", ProviderWriteCards.contextSize(65536))
        assertEquals("200K", ProviderWriteCards.contextSize(200_000))
        assertEquals("1M", ProviderWriteCards.contextSize(1_048_576))
        assertEquals("1M", ProviderWriteCards.contextSize(1_000_000))
    }

    /** The words are the web's, by the catalog keys both read. */
    @Test fun everyClientSaysTheCardTheSameWay() {
        ApprovalCopyParity.assertShared("ProviderWriteCards.kt", listOf("approvalProviderLabel", "approvalProviderProtocol", "approvalProviderBaseUrl", "approvalProviderApiKey",
            "approvalProviderKeySet", "approvalProviderDefaultModel", "approvalProviderContext", "approvalProviderModels",
            "approvalProviderModelsReplace", "approvalProviderChangeNote", "approvalProviderDeleteNote"))
        ApprovalCopyParity.assertShared("ApprovalWords.kt", listOf("approvalProviderAdd", "approvalSaveChanges", "approvalDeleteIt"))
        assertEquals("Models · replaces the current list", ProviderWriteCards.modelsReplace)
        assertEquals("Only the fields shown change. Everything else stays as it is.", ProviderWriteCards.changeNote)
        assertEquals("The provider and its key are removed from your account.", ProviderWriteCards.deleteNote)
        ApprovalCopyParity.assertTranslated("Change this provider?") { ProviderWriteCards.title(ProviderWriteCards.updateTool, it) }
        ApprovalCopyParity.assertTranslated("Default model") { ProviderWriteCards.read(ProviderWriteCards.updateTool, update, it).fields.single().caption }
        ApprovalCopyParity.assertTranslated("Qwen3 Coder 30B (Ollama, 64K) · 64K context") {
            ProviderWriteCards.read(ProviderWriteCards.updateTool, update, it).models!![1].detail
        }
    }
}

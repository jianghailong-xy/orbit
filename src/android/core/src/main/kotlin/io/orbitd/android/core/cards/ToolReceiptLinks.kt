package io.orbitd.android.core.cards

import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.json.*

/**
 * The objects a successful Orbit create wrote, as the links its receipt names (`src/runner-go/tool_receipt.go`: `link`, and each
 * batch item's `link`).
 *
 * A "Create task" row draws the card of what it filed under itself (docs/mocks/task-create-card, A), and only once the receipt says
 * `ok: true, outcome: "written"`: a card still waiting on the owner, a declined one or a refusal wrote nothing, so there is nothing
 * to show.
 *
 * Hand copy of @orbit/shared `toolReceiptLinks.ts`; `src/shared/src/tool-receipt-links.fixture.json` is the contract all clients are
 * proved against.
 */
object ToolReceiptLinks {
    /** Orbit's creates, whose row draws what they wrote under it. */
    val createTools = setOf("mcp__orbit__task_create", "mcp__orbit__task_create_batch", "mcp__orbit__project_create")

    private val linkShape = Regex("^orbit-[a-z]+:\\S+$")

    /** The `orbit-<kind>:<id>` links a written receipt names, in input order; empty for anything else. */
    fun written(result: String?): List<String> {
        if (result == null) return emptyList()
        val trimmed = result.trimStart()
        if (!trimmed.startsWith("{") || !trimmed.contains("\"receiptVersion\"")) return emptyList()

        val root = runCatching { Wire.json.parseToJsonElement(trimmed) as? JsonObject }.getOrNull() ?: return emptyList()
        val doc = when {
            hasNumber(root["receiptVersion"]) -> root
            else -> (root["structuredContent"] as? JsonObject)?.takeIf { hasNumber(it["receiptVersion"]) }
        } ?: return emptyList()

        val ok = (doc["ok"] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
        val outcome = (doc["outcome"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        if (ok != true || outcome != "written") return emptyList()

        link(doc["link"])?.let { return listOf(it) }
        val items = doc["items"] as? JsonArray ?: return emptyList()
        return items.mapNotNull { link((it as? JsonObject)?.get("link")) }
    }

    private fun link(value: JsonElement?): String? =
        (value as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { linkShape.matches(it) }

    private fun hasNumber(value: JsonElement?): Boolean {
        val primitive = value as? JsonPrimitive ?: return false
        return !primitive.isString && primitive.doubleOrNull != null
    }
}

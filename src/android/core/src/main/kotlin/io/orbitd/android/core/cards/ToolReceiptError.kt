package io.orbitd.android.core.cards

import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.json.*

/**
 * Human-readable failure reason extracted from a failed Orbit v1 tool receipt (`src/runner-go/tool_receipt.go`).
 *
 * A failed receipt is pretty-printed JSON whose metadata lines (`receiptVersion`, `ok`, `outcome`, `operation`, …, `approval`,
 * `idempotency`) fill the first ~18 lines before `error` even starts, so a 16-line folded preview hides the actual reason behind
 * "Show N more lines". Clients surface [message] (and [code]) directly and leave the raw receipt behind a toggle.
 *
 * Hand copy of @orbit/shared `toolReceiptError.ts`; `src/shared/src/tool-receipt-error.fixture.json` is the contract all clients
 * are proved against.
 */
data class ToolReceiptError(
    val message: String,
    val code: String?,
    val outcome: String?,
) {
    companion object {
        /**
         * Extracts the failure reason from a failed Orbit tool receipt (`receiptVersion` + `ok: false`, excluding `outcome: "chat"`
         * which is an owner reply handled by [OwnerChatReply]). Returns null for non-receipt output, successful receipts, chat
         * replies, and unparseable JSON.
         */
        fun parse(result: String?): ToolReceiptError? {
            if (result == null) return null
            val trimmed = result.trimStart()
            if (!trimmed.startsWith("{") || !trimmed.contains("\"receiptVersion\"")) return null

            val root = runCatching { Wire.json.parseToJsonElement(trimmed) as? JsonObject }.getOrNull() ?: return null
            val doc = when {
                hasNumber(root["receiptVersion"]) -> root
                else -> (root["structuredContent"] as? JsonObject)?.takeIf { hasNumber(it["receiptVersion"]) }
            } ?: return null

            val ok = (doc["ok"] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
            if (ok != false) return null

            val outcome = nonEmptyString(doc["outcome"])
            if (outcome == "chat") return null

            val error = doc["error"] as? JsonObject
            val approval = doc["approval"] as? JsonObject
            val recoveryError = (doc["recovery"] as? JsonObject)?.get("error") as? JsonObject

            val code = nonEmptyString(error?.get("code"))
            val message = nonEmptyString(error?.get("message"))
                ?: violationMessage(error?.get("violations"))
                ?: nonEmptyString(approval?.get("message"))
                ?: nonEmptyString(recoveryError?.get("message"))
                ?: nonEmptyString(doc["text"])
                ?: firstNote(doc["notes"])
                ?: outcome?.replaceFirstChar { it.uppercaseChar() }
                ?: "Tool call failed"

            return ToolReceiptError(message = message, code = code, outcome = outcome)
        }

        private fun hasNumber(value: JsonElement?): Boolean {
            val primitive = value as? JsonPrimitive ?: return false
            if (primitive.isString) return false
            return primitive.doubleOrNull != null
        }

        private fun nonEmptyString(value: JsonElement?): String? {
            val primitive = value as? JsonPrimitive ?: return null
            if (!primitive.isString) return null
            return primitive.content.trim().ifEmpty { null }
        }

        private fun violationMessage(value: JsonElement?): String? {
            val items = value as? JsonArray ?: return null
            val parts = mutableListOf<String>()
            for (item in items) {
                val obj = item as? JsonObject ?: continue
                val msg = nonEmptyString(obj["message"])
                if (msg != null) {
                    parts += msg
                    continue
                }
                val path = nonEmptyString(obj["path"])
                val problem = nonEmptyString(obj["problem"])
                if (path != null && problem != null) parts += "$path: $problem"
                else if (problem != null) parts += problem
            }
            return parts.takeIf { it.isNotEmpty() }?.joinToString("; ")
        }

        private fun firstNote(value: JsonElement?): String? {
            val items = value as? JsonArray ?: return null
            for (item in items) {
                val note = nonEmptyString(item)
                if (note != null) return note
            }
            return null
        }
    }
}

package io.orbitd.android.core.cards

import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class AgyHooksTrustTest {
    private val path = "/home/orbit/eric/.agents/hooks.json"
    private val program = "/home/orbit/.local/bin/rico-guard-agy"
    private val hash = "3f9a" + "0".repeat(56) + "c21e"
    private val input = buildJsonObject {
        put("path", path); put("sha256", hash); put("content", "{\n  \"rico\": {}\n}\n")
        putJsonArray("hooks") {
            addJsonObject {
                put("group", "rico"); put("matcher", "delegate|session_create")
                put("command", "$program --strict"); put("timeoutSeconds", 10)
            }
        }
        putJsonArray("executables") { addJsonObject { put("path", program); put("sha256", "a".repeat(64)) } }
        put("runnerId", "r1"); put("runnerName", "instance-1")
    }

    @Test fun readsTheSnapshotAndShortensOnlyLongHashes() {
        val card = AgyHooksTrust.read(input)
        assertEquals(AgyHooksTrustCard(path, hash, "{\n  \"rico\": {}\n}\n",
            listOf(AgyHookLine("rico", "delegate|session_create", "$program --strict", 10.0)),
            listOf(AgyHookExecutable(program, "a".repeat(64))), "r1", "instance-1"), card)
        assertEquals("Before delegate and session_create calls · timeout 10s", AgyHooksTrust.before(card.hooks.single()))
        assertEquals("3f9a…c21e", AgyHooksTrust.shortSha256(hash))
        assertEquals("123456789012", AgyHooksTrust.shortSha256("123456789012"))
        assertFalse(card.bypassUnavailable)
        assertTrue(AgyHooksTrust.read(JsonObject(input + ("bypassUnavailable" to JsonPrimitive(true)))).bypassUnavailable)
    }

    @Test fun namesPlainToolsAndLeavesPatternsAlone() {
        listOf("", " * ", ".*").forEach { assertEquals("every tool call", AgyHooksTrust.matcherWords(it)) }
        assertEquals("a calls", AgyHooksTrust.matcherWords(" a "))
        assertEquals("a, b and C.d:e-f_1 calls", AgyHooksTrust.matcherWords("a | b|C.d:e-f_1"))
        assertEquals("tool calls matching ^a.*|b", AgyHooksTrust.matcherWords(" ^a.*|b "))
    }

    @Test fun trustIsAnOrdinaryAllowAndOnlyBypassAddsTheFlagToADenial() {
        val tool = "orbit_agy_hooks_trust"
        assertEquals(CardFamily.AGY_HOOKS_TRUST, approvalFamily(tool))
        assertTrue(ApprovalRules.remember(tool, input).isEmpty())
        fun approval(data: JsonObject): InteractionCard {
            val row = buildJsonObject { put("id", "a1"); put("toolName", tool); put("input", data); put("status", "PENDING") }
            val source = fixture().obj("snapshot")!!
            return cardList(JsonObject(source + ("approvals" to JsonArray(listOf(row))))).single { it.key == "approval:a1" }
        }
        val card = approval(input)
        assertEquals("Antigravity found hooks in this folder", card.title)
        assertEquals(listOf(CardVerb.ALLOW, CardVerb.USE_BYPASS), card.actions)
        fun decision(verb: CardVerb): JsonObject {
            val request = CardRequests.build(card, verb)
            assertEquals(HttpMethod.POST, request.method)
            assertEquals(listOf("sessions", card.sessionId, "approvals", "a1", "decision"), request.path)
            return Wire.json.parseToJsonElement(request.body!!.decodeToString()).jsonObject
        }
        assertEquals(buildJsonObject { put("behavior", "allow") }, decision(CardVerb.ALLOW))
        assertEquals(buildJsonObject { put("behavior", "deny"); put("useBypass", true) }, decision(CardVerb.USE_BYPASS))
        val root = approval(JsonObject(input + ("bypassUnavailable" to JsonPrimitive(true))))
        assertEquals(listOf(CardVerb.ALLOW), root.actions)
        assertThrows(IllegalArgumentException::class.java) { CardRequests.build(root, CardVerb.USE_BYPASS) }
    }
}

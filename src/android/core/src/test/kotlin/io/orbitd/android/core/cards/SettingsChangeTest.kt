package io.orbitd.android.core.cards

import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.protocol.Wire
import java.time.Instant
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/** Settings from a conversation, decoded and worded as iOS's `SettingsFromConversationTests` and the web card do. */
class SettingsChangeTest {
    private val request = Wire.decode("""{"id":"01a0d6a9-d763-70e1-b4cf-8793e971b505","kind":"SETTINGS_CHANGE","state":"PENDING","title":"Change 3 settings?",
        "why":"You asked for Chinese.","createdAt":"2026-11-20T08:00:00.000Z","payload":{"changes":[
        {"key":"translationEnabled","from":false,"to":true,"tier":1},
        {"key":"translationLanguage","from":"en","to":"zh-Hans","tier":1},
        {"key":"defaultPermissionMode","from":"default","to":"plan","tier":2},
        {"key":"notAKnownKey","from":1,"to":2,"tier":1}]}}""".encodeToByteArray(), OwnerRequest.serializer())

    @Test fun thePayloadDecodesInTheOrderFiledAndLeavesOutUnknownKeys() {
        val entries = SettingsFromConversation.entries(request.payload)
        assertEquals(listOf("translationEnabled", "translationLanguage", "defaultPermissionMode"), entries.map { it.key })
        assertEquals(listOf(1, 1, 2), entries.map { it.tier })
        assertEquals(JsonPrimitive("zh-Hans"), entries[1].to)
        assertTrue(OwnerRequests.SETTINGS_CHANGE in OwnerRequests.kinds)
        assertTrue(SettingsFromConversation.entries(null).isEmpty())
    }

    @Test fun anOlderRequestWithNoPayloadStillDecodes() {
        val bare = Wire.decode("""{"id":"x","kind":"CONFIRM","state":"PENDING","title":"t","createdAt":"2026-11-20T08:00:00.000Z"}""".encodeToByteArray(), OwnerRequest.serializer())
        assertNull(bare.payload)
    }

    @Test fun rowsOnOnePageShareOnePathLine() {
        val groups = SettingsFromConversation.groups(SettingsFromConversation.entries(request.payload))
        assertEquals(listOf("Settings › General › Translation", "Settings › General › New sessions"), groups.map { it.first })
        assertEquals(listOf(2, 1), groups.map { it.second.size })
    }

    @Test fun valuesReadAsSettingsShowThem() {
        assertEquals("On", SettingsFromConversation.valueLabel("translationEnabled", JsonPrimitive(true)))
        assertEquals("Off", SettingsFromConversation.valueLabel("recaps", JsonPrimitive(false)))
        assertEquals("Chinese (Simplified)", SettingsFromConversation.valueLabel("translationLanguage", JsonPrimitive("zh-Hans")))
        assertEquals("Dark", SettingsFromConversation.valueLabel("theme", JsonPrimitive("dark")))
        assertEquals("System", SettingsFromConversation.valueLabel("uiLanguage", JsonPrimitive("system")))
        assertEquals("English", SettingsFromConversation.valueLabel("uiLanguage", JsonPrimitive("en")))
        assertEquals("简体中文", SettingsFromConversation.valueLabel("uiLanguage", JsonPrimitive("zh-Hans")))
        assertEquals("Accept Edits", SettingsFromConversation.valueLabel("defaultPermissionMode", JsonPrimitive("acceptEdits")))
        assertEquals("Intelligence", SettingsFromConversation.valueLabel("optimizeFor", JsonPrimitive("intelligence")))
        assertEquals("None", SettingsFromConversation.valueLabel("subagentBlockedProviders", JsonArray(emptyList())))
        assertEquals("5 minutes", SettingsFromConversation.valueLabel("coordinatorLivenessWindowSeconds", JsonPrimitive(300)))
        assertEquals("2 hours", SettingsFromConversation.valueLabel("coordinatorLivenessWindowSeconds", JsonPrimitive(7200)))
        assertEquals("7 days", SettingsFromConversation.valueLabel("coordinatorLivenessWindowSeconds", JsonPrimitive(604800)))
        assertEquals("45 seconds", SettingsFromConversation.valueLabel("coordinatorLivenessWindowSeconds", JsonPrimitive(45)))
        assertEquals("Default", SettingsFromConversation.valueLabel("theme", JsonNull))
        val gateway = mapOf("label" to JsonPrimitive("Company gateway · Claude Code"))
        assertEquals("Same as the workspace", SettingsFromConversation.valueLabel("dingtalkSessionModel", JsonNull))
        assertEquals("Company gateway · Claude Code · glm-5.3", SettingsFromConversation.valueLabel("dingtalkSessionModel", JsonObject(gateway + ("model" to JsonPrimitive("glm-5.3")))))
        assertEquals("Company gateway · Claude Code · Default model", SettingsFromConversation.valueLabel("dingtalkSessionModel", JsonObject(gateway + ("model" to JsonNull))))
        assertEquals("Model for the DingTalk bot's new sessions", SettingsFromConversation.title("dingtalkSessionModel"))
    }

    @Test fun theCopyIsTheWebAndIosStrings() {
        assertEquals("⚙️ Confirm: change 2 settings?", SettingsChangeCopy.heading(2))
        assertEquals("⚙️ Confirm: change 1 setting?", SettingsChangeCopy.heading(1))
        assertEquals("The agent says: because", SettingsChangeCopy.agentSays("because"))
        assertEquals("Applies to new sessions only.", SettingsChangeCopy.newSessionsOnly)
        assertEquals("Only these change. You can change them back in Settings.", SettingsChangeCopy.foot)
        assertEquals("Save changes", SettingsChangeCopy.save)
        assertEquals("💬 Chat about this", SettingsChangeCopy.chat)
        assertEquals("✓ Changed 2 settings", SettingsChangeCopy.changed(2))
        assertEquals("This setting changed since it was proposed.", SettingsChangeCopy.stale)
        assertEquals("Open in Settings", SettingsChangeCopy.openInSettings)
        assertFalse(listOf(SettingsChangeCopy.save, SettingsChangeCopy.chat, SettingsChangeCopy.foot).any { it.contains("Always allow") })
    }

    @Test fun theOrbitSettingsLinkNamesARowInEitherSpelling() {
        assertEquals("Settings › General › Translation", SettingsFromConversation.pathLabel(SettingsFromConversation.loneLink("[Open](orbit-settings:translationEnabled)")!!))
        assertEquals("translationAgentLanguage", SettingsFromConversation.loneLink("[x](orbit-settings:agentLanguage)")?.key)
        assertEquals("Settings › Appearance", SettingsFromConversation.pathLabel(SettingsFromConversation.place("theme")!!))
        assertEquals(SettingsFromConversation.APPEARANCE_PAGE, SettingsFromConversation.place("theme")!!.page)
        assertEquals("Settings › Appearance", SettingsFromConversation.pathLabel(SettingsFromConversation.place("uiLanguage")!!))
        assertEquals(SettingsFromConversation.APPEARANCE_PAGE, SettingsFromConversation.place("uiLanguage")!!.page)
        // The routing switches are on Providers → Model routing, a page with no sections (web settingPathLabel).
        for (key in listOf("modelRouting", "optimizeFor", "relaxBlockedPins", "subagentBlockedProviders")) {
            assertEquals("Settings › Model routing", SettingsFromConversation.pathLabel(key))
            assertEquals(SettingsFromConversation.MODEL_ROUTING_PAGE, SettingsFromConversation.place(key)!!.page)
        }
        assertNull(SettingsFromConversation.place("coordinatorLivenessWindowSeconds"))
        assertEquals("Coordinator liveness window", SettingsFromConversation.title("coordinatorLivenessWindowSeconds"))
        assertNull(SettingsFromConversation.loneLink("see [x](orbit-settings:translationEnabled) now"))
        assertNull(SettingsFromConversation.loneLink("[x](orbit-settings:nothing)"))
    }

    private val user = Wire.decode("""{"id":"u","changedBy":{
        "translationEnabled":{"sessionId":"s1","requestId":"01a0d6a9-d763-70e1-b4cf-8793e971b505","at":"2026-11-20T07:58:00.000Z","from":false,"sessionTitle":"Translate the docs"},
        "translationLanguage":{"sessionId":"s1","requestId":"01a0d6a9-d763-70e1-b4cf-8793e971b505","at":"2026-11-20T07:58:00.000Z","from":"en"},
        "recaps":{"sessionId":"s2","requestId":"01a0d6a9-d763-70e1-b4cf-8793e971b999","at":"2026-11-20T07:00:00.000Z","from":true,"sessionTitle":""},
        "broken":7}}""".encodeToByteArray(), JsonObject.serializer())

    @Test fun theChangedByMarksDecodeAndABrokenOneCostsOnlyItself() {
        val marks = SettingsFromConversation.changedBy(user)
        assertEquals(setOf("translationEnabled", "translationLanguage", "recaps"), marks.keys)
        assertTrue(SettingsFromConversation.changedBy(null).isEmpty())
    }

    @Test fun theSettingsRowLineNamesTheConversation() {
        val now = Instant.parse("2026-11-20T08:00:00Z")
        val marks = SettingsFromConversation.changedBy(user)
        assertEquals("Turned on from Translate the docs · 2m ago · ", SettingsFromConversation.changedLine(marks.getValue("translationEnabled"), now))
        assertEquals("Set from a conversation · 2m ago · ", SettingsFromConversation.changedLine(marks.getValue("translationLanguage"), now))
        assertEquals("Turned off from Untitled conversation · 1h ago · ", SettingsFromConversation.changedLine(marks.getValue("recaps"), now))
    }

    @Test fun undoPutsBackOnlyTheKeysThisRequestStillMarks() {
        val body = SettingsFromConversation.undoBody(request, user)
        assertEquals(setOf("translationEnabled", "translationLanguage"), body.keys)
        assertEquals(JsonPrimitive(false), body["translationEnabled"])
        assertEquals(JsonPrimitive("en"), body["translationLanguage"])
        assertTrue(SettingsFromConversation.undoBody(request, null).isEmpty())
    }

    @Test fun aStaleApplyIsA409WithItsCode() {
        fun error(status: Int, body: String) = ApiError.parse(status, body.encodeToByteArray())
        assertTrue(SettingsFromConversation.isStale(error(409, """{"code":"SETTINGS_STALE","message":"SETTINGS_STALE"}""")))
        assertFalse(SettingsFromConversation.isStale(error(409, """{"message":"another conflict"}""")))
        assertFalse(SettingsFromConversation.isStale(error(500, """{"code":"SETTINGS_STALE"}""")))
        assertFalse(SettingsFromConversation.isStale(IllegalStateException()))
    }
}

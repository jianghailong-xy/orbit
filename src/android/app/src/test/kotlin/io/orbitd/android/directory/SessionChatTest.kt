package io.orbitd.android.directory

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The same words as the web's session-chat.spec.ts and OrbitKit's SessionChatTests. */
class SessionChatTest {
    private val crew = SessionChatPlace(SessionChat.FEISHU, group = true, name = "Release crew")

    @Test fun saysWhereASessionCameFromAndWhoElseReadsTheAnswer() {
        assertEquals("Feishu", SessionChat.originTag("FEISHU"))
        assertEquals("DingTalk", SessionChat.originTag("DINGTALK"))
        assertNull(SessionChat.originTag("SCHEDULE_CHAT"))
        assertEquals("Feishu · Release crew", SessionChat.badge("FEISHU", crew))
        assertEquals("DingTalk group", SessionChat.badge("DINGTALK", SessionChatPlace(SessionChat.DINGTALK, true, null)))
        assertEquals("DingTalk", SessionChat.badge("DINGTALK", null))
        assertNull(SessionChat.badge(null, null))
        assertEquals("The answer is also posted in the Feishu group Release crew.", SessionChat.answersToLine(crew))
        assertEquals("The answer is also posted in a DingTalk group.", SessionChat.answersToLine(SessionChatPlace(SessionChat.DINGTALK, true, null)))
        assertEquals("The answer is also sent to Li Wei in Feishu.", SessionChat.answersToLine(SessionChatPlace(SessionChat.FEISHU, false, "Li Wei")))
    }

    @Test fun readsAPlaceOfTheDetailAndNothingItDoesNotKnow() {
        assertEquals(crew, SessionChat.parse(Json.parseToJsonElement("""{"source":"FEISHU","kind":"GROUP","name":"Release crew"}""")))
        assertNull(SessionChat.parse(Json.parseToJsonElement("null")))
        assertNull(SessionChat.parse(Json.parseToJsonElement("""{"source":"OTHER","kind":"GROUP"}""")))
    }
}

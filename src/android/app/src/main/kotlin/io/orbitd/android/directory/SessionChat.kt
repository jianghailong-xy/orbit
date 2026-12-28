package io.orbitd.android.directory

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** A Feishu or DingTalk chat other people read (`@orbit/shared` and OrbitKit `SessionChatPlace`): a group, or someone else's direct
 * chat. The owner's own direct chat is never one. [name] is null when the chat app gave none. */
internal data class SessionChatPlace(val source: String, val group: Boolean, val name: String?)

/** A session opened from Feishu or DingTalk, by the web's words (src/shared/src/session-chat.ts, docs/mocks/session-chat-origin): the
 * row's tag names the app, the badge the group or person, and a line above the message box who else is sent the next answer. */
internal object SessionChat {
    const val FEISHU = "FEISHU"
    const val DINGTALK = "DINGTALK"

    /** `chatPlace` or `answersTo` of a session's detail; null for none, and for a place this build does not know. */
    fun parse(value: JsonElement?): SessionChatPlace? {
        val place = value as? JsonObject ?: return null
        fun text(key: String) = (place[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
        val source = text("source")?.takeIf { it == FEISHU || it == DINGTALK } ?: return null
        val kind = text("kind")?.takeIf { it == "GROUP" || it == "PERSON" } ?: return null
        return SessionChatPlace(source, kind == "GROUP", text("name"))
    }

    fun originTag(origin: String?, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? = when (origin) {
        FEISHU -> l10n.t(Sessions.chatFeishu)
        DINGTALK -> l10n.t(Sessions.chatDingTalk)
        else -> null
    }

    fun badge(origin: String?, place: SessionChatPlace?, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? {
        val app = originTag(origin, l10n) ?: return null
        val feishu = origin == FEISHU
        place?.name?.let { return l10n.t(if (feishu) Sessions.chatFeishuNamed else Sessions.chatDingTalkNamed, mapOf("name" to it)) }
        return if (place?.group == true) l10n.t(if (feishu) Sessions.chatFeishuGroup else Sessions.chatDingTalkGroup) else app
    }

    fun answersToLine(place: SessionChatPlace, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String {
        val feishu = place.source == FEISHU
        val name = place.name?.let { mapOf("name" to it) }
        return when {
            place.group && name != null -> l10n.t(if (feishu) Sessions.answersToFeishuGroupNamed else Sessions.answersToDingTalkGroupNamed, name)
            place.group -> l10n.t(if (feishu) Sessions.answersToFeishuGroup else Sessions.answersToDingTalkGroup)
            name != null -> l10n.t(if (feishu) Sessions.answersToFeishuPersonNamed else Sessions.answersToDingTalkPersonNamed, name)
            else -> l10n.t(if (feishu) Sessions.answersToFeishuPerson else Sessions.answersToDingTalkPerson)
        }
    }
}

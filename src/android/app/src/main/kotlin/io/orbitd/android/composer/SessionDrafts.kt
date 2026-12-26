package io.orbitd.android.composer

import io.orbitd.android.core.auth.AuthSession
import io.orbitd.android.core.auth.DataKind
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.navigation.ObjectId
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.MapSerializer
import kotlinx.serialization.builtins.serializer

/** One-line summary of a session's unsent Composer draft for its row in the session list
 *  (Option B + P1: neutral Draft pill beside flattened single-line text or attachment count,
 *  leaving live status spinners and Needs you chips intact). */
@Serializable
data class SessionDraftPreview(val text: String, val attachmentOnly: Boolean = false) {
    val hint: String get() = "Draft: $text"

    /** [text] as a row shows it: the words themselves, or in the reader's language how many attachments stand in for them — which are
     * kept in English, as the saved index holds them. */
    fun shown(l10n: OrbitL10n): String {
        val count = text.takeIf { attachmentOnly }?.substringBefore(' ')?.toIntOrNull() ?: return text
        return l10n.t(if ("image" in text) Sessions.trayImages else if ("file" in text) Sessions.trayFiles else Sessions.composerAttachments,
            mapOf("count" to count))
    }
}

object SessionDrafts {
    fun format(text: String?, attachmentMimeTypes: List<String> = emptyList()): SessionDraftPreview? {
        val trimmed = text?.trim().orEmpty()
        if (trimmed.isNotEmpty()) {
            val flat = trimmed.replace(Regex("\\s+"), " ")
            return SessionDraftPreview(text = flat, attachmentOnly = false)
        }
        if (attachmentMimeTypes.isEmpty()) return null
        val imageCount = attachmentMimeTypes.count { it.lowercase().startsWith("image/") }
        val count = attachmentMimeTypes.size
        val key = when (imageCount) { count -> Sessions.trayImages; 0 -> Sessions.trayFiles; else -> Sessions.composerAttachments }
        return SessionDraftPreview(text = ENGLISH.t(key, mapOf("count" to count)), attachmentOnly = true)
    }
}

/** Account-scoped live and persisted index of existing-session Composer draft previews so the
 *  session list renders drafts immediately on launch and as the user edits in any session. */
class SessionDraftIndex {
    private val mutable = MutableStateFlow<Map<String, SessionDraftPreview>>(emptyMap())
    private val disk = Mutex()
    val all: StateFlow<Map<String, SessionDraftPreview>> = mutable.asStateFlow()

    fun preview(sessionId: String): SessionDraftPreview? = mutable.value[keyOf(sessionId)]

    /** Updates one session's draft preview in memory. Returns true when the map changed. */
    fun update(sessionId: String, text: String?, attachmentMimeTypes: List<String> = emptyList()): Boolean {
        val key = keyOf(sessionId)
        val next = SessionDrafts.format(text, attachmentMimeTypes)
        var changed = false
        mutable.update { current ->
            val prev = current[key]
            if (prev == next) {
                current
            } else {
                changed = true
                if (next == null) current - key else current + (key to next)
            }
        }
        return changed
    }

    /** Restores persisted draft previews for the signed-in account. */
    suspend fun load(auth: AuthSession, handle: SessionHandle) {
        val bytes = auth.readData(handle, DataKind.DRAFT, INDEX_KEY) ?: return
        val restored = runCatching { Wire.decode(bytes, serializer) }.getOrNull() ?: return
        if (restored.isEmpty()) return
        mutable.update { current -> restored + current }
    }

    /** Persists the current index for the signed-in account, bounded to the most recent entries. */
    suspend fun save(auth: AuthSession, handle: SessionHandle) = disk.withLock {
        val snapshot = mutable.value
        val trimmed = if (snapshot.size > MAX_ENTRIES) {
            snapshot.entries.toList().takeLast(MAX_ENTRIES).associate { it.key to it.value }
        } else {
            snapshot
        }
        val bytes = if (trimmed.isEmpty()) ByteArray(0) else Wire.json.encodeToString(serializer, trimmed).encodeToByteArray()
        auth.writeData(handle, DataKind.DRAFT, INDEX_KEY, bytes)
    }

    fun clear() {
        mutable.value = emptyMap()
    }

    companion object {
        private const val INDEX_KEY = "session-draft-index-v1"
        private const val MAX_ENTRIES = 200
        private val serializer = MapSerializer(String.serializer(), SessionDraftPreview.serializer())

        fun keyOf(sessionId: String): String = ObjectId.canonical(sessionId) ?: sessionId
    }
}

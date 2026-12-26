package io.orbitd.android.reader

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Sessions

/** The find page's words in the reader's language, for what `SessionFindLogic` counted and matched (OrbitKit `FindWords`). */
internal object FindWords {
    /** Beside the query: `3 / 14`, `14`, `3 / 200 of 312+`, `Searching…`, `No matches`. */
    fun status(query: String, isSearching: Boolean, hitsCount: Int, total: Int, totalCapped: Boolean, cursor: Int?, l10n: OrbitL10n): String {
        if (isSearching) return l10n.t(Sessions.transcriptFindSearching)
        if (query.isBlank()) return ""
        if (total == 0 || hitsCount == 0) return l10n.t(Sessions.listNoMatches)
        val place = cursor?.let { "${it + 1} / " }.orEmpty()
        return place + if (total > hitsCount)
            l10n.t(Sessions.transcriptFindCountOf, mapOf("shown" to hitsCount, "total" to all(total, totalCapped))) else "$hitsCount"
    }

    /** Over the list: `14 matches`, `1 match`, `200 of 312+ matches`. */
    fun summary(hitsCount: Int, total: Int, totalCapped: Boolean, l10n: OrbitL10n): String {
        if (total == 0 || hitsCount == 0) return l10n.t(Sessions.listNoMatches)
        val all = all(total, totalCapped)
        return if (total > hitsCount) l10n.t(Sessions.transcriptFindShownOf, mapOf("shown" to hitsCount, "total" to all))
            else l10n.t(Sessions.transcriptFindMatches, mapOf("count" to total, "total" to all))
    }

    /** What kind of event matched. A tool's name and a kind this build does not know are themselves. */
    fun hit(type: String, toolName: String?, l10n: OrbitL10n): String = toolName?.takeIf { it.isNotEmpty() } ?: when (type) {
        "user" -> l10n.t(Sessions.lineYou)
        "assistant" -> l10n.t(Sessions.messageReply)
        "thinking" -> l10n.t(Sessions.transcriptFindThinking)
        "error" -> l10n.t(Sessions.transcriptFindError)
        "tool_result" -> l10n.t(Sessions.transcriptToolOutput)
        "tool_use" -> l10n.t(Sessions.transcriptToolCall)
        else -> type.ifEmpty { l10n.t(Sessions.exchangeMessage) }
    }

    private fun all(total: Int, capped: Boolean) = "$total${if (capped) "+" else ""}"
}

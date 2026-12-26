package io.orbitd.android.reader

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions

/**
 * What a folded, still-running background task's card says it is on right now (A06-17, iOS ea175e5af `liveActivity`, web
 * `SubagentLiveLine`): the last thing its sub-agent's own transcript — the records nested under the call — did. A tool call
 * reads as its label and the file it touched, or its label and what it did; a stretch of reasoning as "Thinking…"; a reply as
 * its first line. Records that say none of those (an error, an unmatched result) are passed over for the one before.
 */
internal object SubagentLiveLine {
    fun of(nested: List<TranscriptRow>, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? {
        for (child in nested.asReversed()) {
            val event = child.event
            when (event.type) {
                "tool_use" -> return ToolDisplay.describe(
                    name = event.fields.string("name") ?: event.fields.string("toolName") ?: "tool",
                    input = event.fields["input"],
                    id = event.toolId().orEmpty(),
                    l10n = l10n,
                ).liveLine
                // Only a block with words of its own is a row at all (`transcriptRows`); an empty one is never "Thinking…".
                "thinking" -> if (child.thinkingText().isNotEmpty()) return l10n.t(Sessions.transcriptThinking)
                "assistant" -> event.body().lines().firstOrNull { it.isNotBlank() }?.let { return it }
            }
        }
        return null
    }
}

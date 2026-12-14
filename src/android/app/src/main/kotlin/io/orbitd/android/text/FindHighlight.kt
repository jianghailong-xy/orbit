package io.orbitd.android.text

import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString

/** Active in-session find highlight propagated to [MarkdownText] so matching words paint without
 * mutating Markdown sources. Null when in-session find is closed. */
internal data class FindHighlight(
    val query: String,
    val isCurrentRow: Boolean,
)

internal val LocalFindHighlight = compositionLocalOf<FindHighlight?> { null }

internal val FindHighlightAllBg = Color(0x6BFACC15)
internal val FindHighlightCurrentBg = Color(0xFFF5A623)
internal val FindHighlightCurrentFg = Color(0xFF1F2329)

/** Pure, UI-free logic for in-session find (`GET /sessions/:id/events/search`), mirroring
 * OrbitKit `SessionFindLogic` and web `SessionFind.tsx`. */
internal object SessionFindLogic {
    const val MAX_LOAD_PAGES = 30
    const val DEBOUNCE_MS = 200L
    const val SEARCH_LIMIT = 200

    data class Segment(val text: String, val match: Boolean)

    fun hitLabel(type: String, toolName: String?): String {
        if (!toolName.isNullOrEmpty()) return toolName
        return when (type) {
            "user" -> "You"
            "assistant" -> "Reply"
            "thinking" -> "Thinking"
            "error" -> "Error"
            "tool_result" -> "Tool output"
            "tool_use" -> "Tool call"
            else -> type.ifEmpty { "Message" }
        }
    }

    fun isToolHit(type: String, toolName: String?): Boolean =
        !toolName.isNullOrEmpty() || type == "tool_use" || type == "tool_result"

    /** Phrase (with `*` / `` ` `` stripped and whitespace collapsed) plus individual words,
     * sorted longest-first so a phrase match wins over its component words. */
    fun queryWords(query: String): List<String> {
        val cleaned = query.replace("*", "").replace("`", "")
        val words = cleaned.trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
        if (words.isEmpty()) return emptyList()
        val phrase = words.joinToString(" ")
        val seen = LinkedHashSet<String>()
        val unique = ArrayList<String>()
        for (candidate in listOf(phrase) + words) {
            if (seen.add(candidate.lowercase())) unique.add(candidate)
        }
        return unique.sortedWith(compareByDescending<String> { it.length }.thenBy { it })
    }

    /** Every non-overlapping case-insensitive match of [queryWords] in [text], capped at [limit]. */
    fun matchRanges(text: String, query: String, limit: Int = 500): List<IntRange> {
        val needles = queryWords(query)
        if (text.isEmpty() || needles.isEmpty() || limit <= 0) return emptyList()
        val regex = Regex(needles.joinToString("|") { Regex.escape(it) }, RegexOption.IGNORE_CASE)
        val out = ArrayList<IntRange>()
        for (match in regex.findAll(text)) {
            if (match.range.isEmpty()) continue
            out.add(match.range)
            if (out.size >= limit) break
        }
        return out
    }

    fun splitHighlight(text: String, query: String): List<Segment> {
        if (text.isEmpty()) return emptyList()
        val ranges = matchRanges(text, query, limit = 200)
        if (ranges.isEmpty()) return listOf(Segment(text, false))
        val out = ArrayList<Segment>()
        var cursor = 0
        for (r in ranges) {
            if (r.first > cursor) out.add(Segment(text.substring(cursor, r.first), false))
            out.add(Segment(text.substring(r.first, r.last + 1), true))
            cursor = r.last + 1
        }
        if (cursor < text.length) out.add(Segment(text.substring(cursor), false))
        return out
    }

    fun stepIndex(current: Int?, delta: Int, count: Int): Int? {
        if (count <= 0) return null
        if (current == null) return if (delta >= 0) 0 else count - 1
        return ((current + delta) % count + count) % count
    }

    fun statusText(
        query: String,
        isSearching: Boolean,
        hitsCount: Int,
        total: Int,
        totalCapped: Boolean,
        cursor: Int?,
    ): String {
        val trimmed = query.trim()
        if (isSearching) return "Searching…"
        if (trimmed.isEmpty()) return ""
        if (total == 0 || hitsCount == 0) return "No matches"
        val capped = total > hitsCount
        val totalLabel = "$total${if (totalCapped) "+" else ""}"
        val prefix = cursor?.let { "${it + 1} / " } ?: ""
        return if (capped) "$prefix$hitsCount of $totalLabel" else "$prefix$hitsCount"
    }

    fun listSummary(hitsCount: Int, total: Int, totalCapped: Boolean): String {
        if (total == 0 || hitsCount == 0) return "No matches"
        val totalLabel = "$total${if (totalCapped) "+" else ""}"
        if (total > hitsCount) return "$hitsCount of $totalLabel matches"
        return if (total == 1) "1 match" else "$totalLabel matches"
    }
}

/** Layer yellow/amber highlight spans onto [annotated] for [highlight]. No-op when null or blank. */
internal fun applyFindHighlight(annotated: AnnotatedString, highlight: FindHighlight?): AnnotatedString {
    if (highlight == null || highlight.query.isBlank() || annotated.text.isEmpty()) return annotated
    val ranges = SessionFindLogic.matchRanges(annotated.text, highlight.query)
    if (ranges.isEmpty()) return annotated
    return buildAnnotatedString {
        append(annotated)
        ranges.forEachIndexed { idx, range ->
            val end = (range.last + 1).coerceAtMost(annotated.length)
            if (range.first < end) {
                val style = if (highlight.isCurrentRow && idx == 0) {
                    SpanStyle(background = FindHighlightCurrentBg, color = FindHighlightCurrentFg)
                } else {
                    SpanStyle(background = FindHighlightAllBg)
                }
                addStyle(style, range.first, end)
            }
        }
    }
}

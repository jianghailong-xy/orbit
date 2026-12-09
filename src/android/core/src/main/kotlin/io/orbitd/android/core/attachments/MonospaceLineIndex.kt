package io.orbitd.android.core.attachments

import java.text.NumberFormat
import kotlin.math.roundToInt

/**
 * Logical line index for the monospace attachment viewer (mirroring OrbitKit `MonospaceLineIndex.swift`).
 *
 * Splits text into logical lines once so the viewer can:
 * - render the pinned left line-number gutter with steady minimum width (`gutterDigits >= 2`),
 * - track drift-free 0..1 scroll progress and live header copy (`"Line 248 of 678"` vs `"678 lines"`),
 * - map scrub-rail dragging directly to logical lines and show the floating HUD (`"Line 248 / 678"`), and
 * - estimate natural horizontal content width from `maxLineColumns` when line wrapping is off.
 */
class MonospaceLineIndex(text: String) {
    /** Logical lines without their terminating newline characters; empty when [text] is empty. */
    val lines: List<String>

    /** Total UTF-16 code-unit length of the indexed string. */
    val utf16Length: Int = text.length

    /** Maximum visual column count across all lines (tabs expanded to 4-column stops; CJK/fullwidth and surrogate pairs = 2). */
    val maxLineColumns: Int

    val lineCount: Int get() = lines.size
    val isEmpty: Boolean get() = lines.isEmpty()

    /** Minimum decimal digits needed for the highest line number (at least 2 so the gutter stays steady). */
    val gutterDigits: Int
        get() {
            if (lineCount <= 0) return 2
            var n = lineCount
            var digits = 0
            while (n > 0) {
                digits += 1
                n /= 10
            }
            return maxOf(2, digits)
        }

    init {
        if (text.isEmpty()) {
            lines = emptyList()
            maxLineColumns = 0
        } else {
            val out = ArrayList<String>(minOf(maxOf(16, text.length / 32), 32_768))
            var maxCols = 0
            var col = 0
            var lineStart = 0
            var i = 0
            val len = text.length
            while (i < len) {
                val ch = text[i]
                when {
                    ch == '\n' || ch == '\u000B' || ch == '\u000C' || ch == '\u0085' || ch == '\u2028' || ch == '\u2029' -> {
                        if (col > maxCols) maxCols = col
                        out.add(text.substring(lineStart, i))
                        col = 0
                        i += 1
                        lineStart = i
                    }
                    ch == '\r' -> {
                        if (col > maxCols) maxCols = col
                        out.add(text.substring(lineStart, i))
                        col = 0
                        i += if (i + 1 < len && text[i + 1] == '\n') 2 else 1
                        lineStart = i
                    }
                    ch == '\t' -> {
                        col += 4 - (col % 4)
                        i += 1
                    }
                    ch.code in 0x2E80..0x9FFF || ch.code in 0xAC00..0xD7AF || ch.code in 0xFF00..0xFFEF -> {
                        col += 2
                        i += 1
                    }
                    Character.isHighSurrogate(ch) -> {
                        col += 2
                        i += if (i + 1 < len && Character.isLowSurrogate(text[i + 1])) 2 else 1
                    }
                    else -> {
                        col += 1
                        i += 1
                    }
                }
            }
            if (lineStart < len) {
                if (col > maxCols) maxCols = col
                out.add(text.substring(lineStart, len))
            }
            lines = out
            maxLineColumns = maxCols
        }
    }

    /** 1-based line number shown in the scrub HUD for a 0..1 rail progress. */
    fun lineNumber(forProgress: Double): Int {
        if (isEmpty) return 0
        val p = clamped(forProgress)
        if (lineCount <= 1) return 1
        return 1 + ((lineCount - 1) * p).roundToInt()
    }

    /** 1-based line to position at the top of the viewport for a 0..1 rail progress. */
    fun targetTopLine(forProgress: Double, visibleLineSpan: Int): Int {
        if (isEmpty) return 0
        val p = clamped(forProgress)
        val span = visibleLineSpan.coerceIn(1, lineCount)
        val maxTopLine = maxOf(1, lineCount - span + 1)
        return 1 + ((maxTopLine - 1) * p).roundToInt()
    }

    /** Drift-free 0..1 scroll progress derived from the visible 1-based logical line range. */
    fun progress(topVisibleLine: Int, bottomVisibleLine: Int, atTop: Boolean, atBottom: Boolean): Double? {
        if (lineCount <= 1) return null
        val top = topVisibleLine.coerceIn(1, lineCount)
        val bottom = bottomVisibleLine.coerceIn(top, lineCount)
        val visibleSpan = maxOf(1, bottom - top + 1)
        val scrollableLines = lineCount - visibleSpan
        if (scrollableLines <= 0) return null
        if (atTop) return 0.0
        if (atBottom) return 1.0
        return clamped((top - 1).toDouble() / scrollableLines.toDouble())
    }

    /** Case-insensitive match positions across [lines] for in-file Find. */
    fun findMatches(query: String): List<TextMatch> {
        if (query.isEmpty() || isEmpty) return emptyList()
        val matches = ArrayList<TextMatch>()
        for (lineIdx in lines.indices) {
            val line = lines[lineIdx]
            var start = 0
            while (start <= line.length - query.length) {
                val found = line.indexOf(query, startIndex = start, ignoreCase = true)
                if (found < 0) break
                matches.add(TextMatch(lineIndex = lineIdx, start = found, end = found + query.length))
                start = found + maxOf(1, query.length)
            }
        }
        return matches
    }

    data class TextMatch(val lineIndex: Int, val start: Int, val end: Int)

    companion object {
        /** Subheader copy: `"Line 248 of 678"` while scrolled or scrubbing, otherwise `"678 lines"` / `"1 line"`. */
        fun headerLabel(lineCount: Int, activeLine: Int?, isScrolledOrScrubbing: Boolean): String {
            val fmt = NumberFormat.getIntegerInstance()
            val total = maxOf(0, lineCount)
            if (isScrolledOrScrubbing && total > 0 && activeLine != null) {
                val clampedLine = activeLine.coerceIn(1, total)
                return "Line ${fmt.format(clampedLine)} of ${fmt.format(total)}"
            }
            return "${fmt.format(total)} ${if (total == 1) "line" else "lines"}"
        }

        /** Compact floating HUD copy while dragging the scrub rail: `"Line 248 / 678"`. */
        fun scrubHUDLabel(line: Int, lineCount: Int): String {
            val fmt = NumberFormat.getIntegerInstance()
            val total = maxOf(1, lineCount)
            val clampedLine = line.coerceIn(1, total)
            return "Line ${fmt.format(clampedLine)} / ${fmt.format(total)}"
        }

        private fun clamped(value: Double): Double = if (value.isFinite()) value.coerceIn(0.0, 1.0) else 0.0
    }
}

/**
 * Geometry for the trailing scrub rail (mirroring OrbitKit `ScrubRailGeometry.swift`).
 */
data class ScrubRailGeometry(val trackHeight: Double, val thumbHeight: Double) {
    val travel: Double get() = maxOf(0.0, trackHeight - thumbHeight)

    fun thumbTop(forProgress: Double): Double = travel * clamped(forProgress)

    fun progress(forThumbCenter: Double): Double {
        if (travel <= 0.0) return 0.0
        return clamped((forThumbCenter - thumbHeight / 2.0) / travel)
    }

    companion object {
        fun progress(offset: Double, minOffset: Double, maxOffset: Double): Double {
            val range = maxOffset - minOffset
            if (range <= 0.0) return 0.0
            return clamped((offset - minOffset) / range)
        }

        fun offset(forProgress: Double, minOffset: Double, maxOffset: Double): Double {
            if (maxOffset <= minOffset) return minOffset
            return minOffset + (maxOffset - minOffset) * clamped(forProgress)
        }

        private fun clamped(value: Double): Double = if (value.isFinite()) value.coerceIn(0.0, 1.0) else 0.0
    }
}

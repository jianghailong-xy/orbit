package io.orbitd.android.core.attachments

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MonospaceLineIndexTest {
    @Test fun emptyTextHasZeroLinesAndTwoGutterDigits() {
        val index = MonospaceLineIndex("")
        assertTrue(index.isEmpty)
        assertEquals(0, index.lineCount)
        assertEquals(2, index.gutterDigits)
        assertEquals(0, index.maxLineColumns)
        assertEquals(0, index.lineNumber(forProgress = 0.5))
        assertEquals(0, index.targetTopLine(forProgress = 0.5, visibleLineSpan = 20))
        assertNull(index.progress(topVisibleLine = 1, bottomVisibleLine = 1, atTop = true, atBottom = true))
    }

    @Test fun splitsUnixWindowsAndClassicMacLineEndings() {
        val index = MonospaceLineIndex("alpha\nbeta\r\ngamma\rdelta\n")
        assertEquals(listOf("alpha", "beta", "gamma", "delta"), index.lines)
        assertEquals(4, index.lineCount)
        assertEquals(5, index.maxLineColumns)
    }

    @Test fun measuresTabAndWideCharacterColumns() {
        val index = MonospaceLineIndex("🚀a\n\t你好\n")
        assertEquals(2, index.lineCount)
        // "\t你好" -> tab stop to 4 + 2 + 2 = 8 columns
        assertEquals(8, index.maxLineColumns)
    }

    @Test fun gutterDigitsScaleWithLineCount() {
        assertEquals(2, MonospaceLineIndex("a\nb").gutterDigits)
        assertEquals(2, MonospaceLineIndex((1..99).joinToString("\n") { "x" }).gutterDigits)
        assertEquals(3, MonospaceLineIndex((1..100).joinToString("\n") { "x" }).gutterDigits)
        assertEquals(4, MonospaceLineIndex((1..1000).joinToString("\n") { "x" }).gutterDigits)
    }

    @Test fun progressAndScrubMappingsMatchIOS() {
        val index = MonospaceLineIndex((1..100).joinToString("\n") { "line $it" })
        assertEquals(1, index.lineNumber(forProgress = 0.0))
        assertEquals(100, index.lineNumber(forProgress = 1.0))
        assertEquals(1, index.targetTopLine(forProgress = 0.0, visibleLineSpan = 20))
        assertEquals(81, index.targetTopLine(forProgress = 1.0, visibleLineSpan = 20))
        assertEquals(0.0, index.progress(1, 20, atTop = true, atBottom = false)!!, 1e-6)
        assertEquals(1.0, index.progress(81, 100, atTop = false, atBottom = true)!!, 1e-6)
        assertEquals(0.5, index.progress(41, 60, atTop = false, atBottom = false)!!, 1e-6)
        assertNull(MonospaceLineIndex("a\nb\nc").progress(1, 3, atTop = true, atBottom = true))
    }

    @Test fun headerAndHudLabelsMatchIOSCopy() {
        assertEquals("678 lines", MonospaceLineIndex.headerLabel(678, activeLine = 1, isScrolledOrScrubbing = false))
        assertEquals("1 line", MonospaceLineIndex.headerLabel(1, activeLine = 1, isScrolledOrScrubbing = false))
        assertEquals("0 lines", MonospaceLineIndex.headerLabel(0, activeLine = null, isScrolledOrScrubbing = false))
        assertEquals("Line 248 of 678", MonospaceLineIndex.headerLabel(678, activeLine = 248, isScrolledOrScrubbing = true))
        assertEquals("Line 678 of 678", MonospaceLineIndex.headerLabel(678, activeLine = 999, isScrolledOrScrubbing = true))
        assertEquals("Line 248 / 678", MonospaceLineIndex.scrubHUDLabel(248, 678))
    }

    @Test fun findMatchesIsCaseInsensitiveAndMultiMatchPerLine() {
        val index = MonospaceLineIndex("Foo bar foo\nbaz\nFOO!")
        val matches = index.findMatches("foo")
        assertEquals(
            listOf(
                MonospaceLineIndex.TextMatch(0, 0, 3),
                MonospaceLineIndex.TextMatch(0, 8, 11),
                MonospaceLineIndex.TextMatch(2, 0, 3),
            ),
            matches,
        )
        assertTrue(index.findMatches("").isEmpty())
    }

    @Test fun scrubRailGeometryClampsAndMapsCenterToProgress() {
        val rail = ScrubRailGeometry(trackHeight = 600.0, thumbHeight = 44.0)
        assertEquals(556.0, rail.travel, 1e-6)
        assertEquals(0.0, rail.thumbTop(0.0), 1e-6)
        assertEquals(556.0, rail.thumbTop(1.0), 1e-6)
        assertEquals(0.0, rail.progress(forThumbCenter = 22.0), 1e-6)
        assertEquals(0.5, rail.progress(forThumbCenter = 300.0), 1e-6)
        assertEquals(1.0, rail.progress(forThumbCenter = 578.0), 1e-6)
        assertEquals(0.0, ScrubRailGeometry.offset(Double.NaN, 0.0, 1000.0), 1e-6)
        assertEquals(0.25, ScrubRailGeometry.progress(60_000.0, 0.0, 240_000.0), 1e-6)
    }
}

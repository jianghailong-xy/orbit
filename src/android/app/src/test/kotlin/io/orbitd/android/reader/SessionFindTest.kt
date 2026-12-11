package io.orbitd.android.reader

import androidx.compose.ui.text.AnnotatedString
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.realtime.EventSearchResponse
import io.orbitd.android.text.FindHighlight
import io.orbitd.android.text.FindHighlightAllBg
import io.orbitd.android.text.FindHighlightCurrentBg
import io.orbitd.android.text.FindHighlightCurrentFg
import io.orbitd.android.text.SessionFindLogic
import io.orbitd.android.text.applyFindHighlight
import org.junit.Assert.*
import org.junit.Test

class SessionFindTest {
    @Test fun decodesEventSearchResponse() {
        val raw = """
            {
              "q": "rate limit",
              "total": 312,
              "totalCapped": true,
              "hits": [
                {
                  "seq": 42,
                  "type": "tool_result",
                  "toolName": "Bash",
                  "ts": "2026-12-10T12:00:00.000Z",
                  "snippet": "HTTP 429 rate limit exceeded"
                },
                {
                  "seq": 10,
                  "type": "user",
                  "toolName": null,
                  "ts": "2026-12-10T11:30:00.000Z",
                  "snippet": "Can we log the rate limit?"
                }
              ]
            }
        """.trimIndent()
        val decoded = Wire.decode(raw.toByteArray(), EventSearchResponse.serializer())
        assertEquals("rate limit", decoded.q)
        assertEquals(312, decoded.total)
        assertTrue(decoded.totalCapped)
        assertEquals(2, decoded.hits.size)
        assertEquals(42L, decoded.hits[0].seq)
        assertEquals("Bash", decoded.hits[0].toolName)
        assertEquals("user", decoded.hits[1].type)
        assertNull(decoded.hits[1].toolName)
    }

    @Test fun hitLabelsMatchWebCopy() {
        assertEquals("You", SessionFindLogic.hitLabel("user", null))
        assertEquals("Reply", SessionFindLogic.hitLabel("assistant", null))
        assertEquals("Thinking", SessionFindLogic.hitLabel("thinking", null))
        assertEquals("Error", SessionFindLogic.hitLabel("error", null))
        assertEquals("Tool output", SessionFindLogic.hitLabel("tool_result", null))
        assertEquals("Bash", SessionFindLogic.hitLabel("tool_use", "Bash"))
        assertTrue(SessionFindLogic.isToolHit("tool_result", null))
        assertTrue(SessionFindLogic.isToolHit("tool_use", "Read"))
        assertFalse(SessionFindLogic.isToolHit("assistant", null))
    }

    @Test fun queryWordsAndSnippetHighlightingHandleMultiWordAndMarkdown() {
        assertEquals(listOf("rate limit", "limit", "rate"), SessionFindLogic.queryWords("  **rate**  `limit` "))
        assertEquals(emptyList<String>(), SessionFindLogic.queryWords("   "))

        assertEquals(
            listOf(
                SessionFindLogic.Segment("Hit a ", false),
                SessionFindLogic.Segment("Rate Limit", true),
                SessionFindLogic.Segment(" today", false),
            ),
            SessionFindLogic.splitHighlight("Hit a Rate Limit today", "rate limit"),
        )
        assertEquals(
            listOf(
                SessionFindLogic.Segment("codex-", false),
                SessionFindLogic.Segment("rate", true),
                SessionFindLogic.Segment("-", false),
                SessionFindLogic.Segment("limit", true),
                SessionFindLogic.Segment(".spec.ts", false),
            ),
            SessionFindLogic.splitHighlight("codex-rate-limit.spec.ts", "rate limit"),
        )
    }

    @Test fun stepIndexWrapsAroundAndEntersFromNull() {
        assertNull(SessionFindLogic.stepIndex(null, 1, 0))
        assertEquals(0, SessionFindLogic.stepIndex(null, 1, 5))
        assertEquals(4, SessionFindLogic.stepIndex(null, -1, 5))
        assertEquals(0, SessionFindLogic.stepIndex(4, 1, 5))
        assertEquals(4, SessionFindLogic.stepIndex(0, -1, 5))
        assertEquals(3, SessionFindLogic.stepIndex(2, 1, 5))
    }

    @Test fun statusTextAndListSummary() {
        assertEquals("Searching…", SessionFindLogic.statusText("rate", true, 0, 0, false, null))
        assertEquals("No matches", SessionFindLogic.statusText("rate", false, 0, 0, false, null))
        assertEquals("3 / 14", SessionFindLogic.statusText("rate", false, 14, 14, false, 2))
        assertEquals("1 / 200 of 312+", SessionFindLogic.statusText("rate", false, 200, 312, true, 0))
        assertEquals("1 match", SessionFindLogic.listSummary(1, 1, false))
        assertEquals("14 matches", SessionFindLogic.listSummary(14, 14, false))
        assertEquals("200 of 312+ matches", SessionFindLogic.listSummary(200, 312, true))
    }

    @Test fun applyFindHighlightPaintsCurrentMatchInAmberAndOthersInYellow() {
        val text = AnnotatedString("rate limit hit and another rate limit")
        val same = applyFindHighlight(text, null)
        assertSame(text, same)

        val current = applyFindHighlight(text, FindHighlight("rate limit", isCurrentRow = true))
        assertEquals(2, current.spanStyles.size)
        assertEquals(FindHighlightCurrentBg, current.spanStyles[0].item.background)
        assertEquals(FindHighlightCurrentFg, current.spanStyles[0].item.color)
        assertEquals(0, current.spanStyles[0].start)
        assertEquals(10, current.spanStyles[0].end)
        assertEquals(FindHighlightAllBg, current.spanStyles[1].item.background)

        val secondary = applyFindHighlight(text, FindHighlight("rate limit", isCurrentRow = false))
        assertEquals(2, secondary.spanStyles.size)
        assertEquals(FindHighlightAllBg, secondary.spanStyles[0].item.background)
        assertEquals(FindHighlightAllBg, secondary.spanStyles[1].item.background)
    }
}

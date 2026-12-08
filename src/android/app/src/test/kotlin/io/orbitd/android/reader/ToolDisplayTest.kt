package io.orbitd.android.reader

import io.orbitd.android.core.protocol.Wire
import org.junit.Assert.*
import org.junit.Test

/** Unit coverage for [ToolDisplay] and [MonospaceOutputLayout] (parity with OrbitKit ToolDisplayTests & MonospaceOutputLayoutTests). */
class ToolDisplayTest {
    private fun json(s: String) = Wire.json.parseToJsonElement(s)

    @Test fun readWriteEditSplitPathsAndBadges() {
        val read = ToolDisplay.describe("Read", json("""{"file_path":"/repo/src/sessions/SessionListScreen.kt","offset":1,"limit":120}"""), "t1")
        assertEquals("Read", read.label)
        assertEquals(ToolTone.READ, read.tone)
        assertEquals(PathParts("SessionListScreen.kt", "…/sessions/"), read.path)
        assertEquals("L1–121", read.meta)
        assertFalse(read.hasBody)

        val readOffsetOnly = ToolDisplay.describe("Read", json("""{"path":"a.kt","offset":50}"""), "t2")
        assertEquals(PathParts("a.kt", ""), readOffsetOnly.path)
        assertEquals("L50+", readOffsetOnly.meta)

        val edit = ToolDisplay.describe("Edit", json("""{"file_path":"/a/b.kt","old_string":"old","new_string":"new"}"""), "t3")
        assertEquals(ToolTone.WRITE, edit.tone)
        assertTrue(edit.body is ToolBody.Diff)
        assertEquals(listOf(DiffLine.Kind.DEL, DiffLine.Kind.ADD), (edit.body as ToolBody.Diff).hunks.single().map { it.kind })

        val editNoSides = ToolDisplay.describe("Edit", json("""{"file_path":"/a/b.kt"}"""), "t4")
        assertEquals(ToolBody.None, editNoSides.body)

        val multi = ToolDisplay.describe("MultiEdit", json("""{"file_path":"/a/b.kt","edits":[{"old_string":"a","new_string":"b"},{"old_string":"c","new_string":"d"}]}"""), "t5")
        assertEquals("2 edits", multi.meta)
        assertEquals(2, (multi.body as ToolBody.Diff).hunks.size)

        val patch = ToolDisplay.describe("apply_patch", json("""{"files":["/repo/a.kt","/repo/b.kt"],"patch":"@@ -1 +1 @@"}"""), "t6")
        assertEquals("2 files", patch.meta)
        assertEquals(PathParts("a.kt", "…/repo/"), patch.path)
        assertEquals(ToolBody.Code("@@ -1 +1 @@"), patch.body)
    }

    @Test fun bashAndShellDescribeAndUnwrapCommands() {
        val described = ToolDisplay.describe("Bash", json("""{"command":"git status","description":"Check git status"}"""), "t1")
        assertEquals("Bash", described.label)
        assertEquals(ToolTone.EXEC, described.tone)
        assertEquals("Check git status", described.summary)
        assertFalse(described.summaryMono)
        assertEquals(ToolBody.Command("git status"), described.body)
        assertFalse(described.autoOpen)

        val wrapped = ToolDisplay.describe("Bash", json("""{"command":"/bin/bash -lc \"rg -n foo  src/\""}"""), "t2")
        assertEquals("rg -n foo src/", wrapped.summary)
        assertTrue(wrapped.summaryMono)

        val userShell = ToolDisplay.describe("Bash", json("""{"command":"ls -la"}"""), "shell-1")
        assertEquals("Shell", userShell.label)
        assertTrue(userShell.autoOpen)
        assertEquals(ToolBody.Command("ls -la"), userShell.body)
    }

    @Test fun searchMcpPlanAndFallbackTools() {
        val grep = ToolDisplay.describe("Grep", json("""{"pattern":"TopAppBar","path":"src","glob":"*.kt"}"""), "t1")
        assertEquals("TopAppBar  ·  src  ·  *.kt", grep.summary)
        assertTrue(grep.summaryMono)

        val mcp = ToolDisplay.describe("mcp__orbit__wiki_search", json("""{"query":"steps","limit":5}"""), "t2")
        assertEquals("orbit · wiki_search", mcp.label)
        assertEquals(ToolTone.PLAIN, mcp.tone)
        assertEquals("limit: 5  ·  query: steps", mcp.summary)

        val plan = ToolDisplay.describe("ExitPlanMode", json("""{"plan":"# Plan\nStep 1"}"""), "t3")
        assertEquals("Plan", plan.label)
        assertEquals(ToolTone.AGENT, plan.tone)
        assertTrue(plan.autoOpen)
        assertEquals(ToolBody.Markdown("# Plan\nStep 1"), plan.body)

        val task = ToolDisplay.describe("mcp__orbit__task_create", json("""{"title":"Ship tool rows","description":"Match iOS"}"""), "t4")
        assertEquals("Create task", task.label)
        assertEquals("Ship tool rows", task.summary)
        assertEquals(ToolBody.Markdown("Match iOS"), task.body)
    }

    @Test fun diffCollapsesUnchangedContextAndNumbersLines() {
        val oldLines = (1..15).map { "line $it" }.joinToString("\n")
        val newLines = (1..15).map { if (it == 8) "CHANGED 8" else "line $it" }.joinToString("\n")
        val collapsed = ToolDisplay.collapseCtx(ToolDisplay.lineDiff(oldLines, newLines), ctx = 3)
        assertTrue(collapsed.any { it.kind == DiffLine.Kind.GAP && it.gapCount == 4 })
        assertTrue(collapsed.any { it.kind == DiffLine.Kind.DEL && it.text == "line 8" })
        assertTrue(collapsed.any { it.kind == DiffLine.Kind.ADD && it.text == "CHANGED 8" })
        val numbered = ToolDisplay.numbered(collapsed)
        val del = numbered.first { it.line.kind == DiffLine.Kind.DEL }
        val add = numbered.first { it.line.kind == DiffLine.Kind.ADD }
        assertEquals(8, del.oldNumber)
        assertNull(del.newNumber)
        assertNull(add.oldNumber)
        assertEquals(8, add.newNumber)
    }

    @Test fun monospaceOutputLayoutCapsPreviewAndRoutesHugeOutputToViewer() {
        val short = MonospaceOutputLayout("one\ntwo\nthree")
        assertFalse(short.isCollapsible)
        assertFalse(short.requiresDedicatedViewer)
        assertEquals(3, short.lineCount)

        val medium = MonospaceOutputLayout((1..30).joinToString("\n") { "line $it" })
        assertTrue(medium.isCollapsible)
        assertFalse(medium.requiresDedicatedViewer)
        assertEquals(14, medium.hiddenLineCount)
        assertEquals("Show 14 more lines", medium.inlineToggleLabel(false))
        assertEquals("Show less", medium.inlineToggleLabel(true))
        assertEquals(16, medium.transcriptText(expanded = false).lines().size)
        assertEquals(30, medium.transcriptText(expanded = true).lines().size)

        val manyLines = MonospaceOutputLayout((1..162).joinToString("\n") { "line $it" })
        assertTrue(manyLines.requiresDedicatedViewer)
        assertEquals("View all 162 lines", manyLines.viewerLabel())

        val singleHuge = MonospaceOutputLayout("😀x".repeat(3_000))
        assertTrue(singleHuge.requiresDedicatedViewer)
        assertEquals("View full output", singleHuge.viewerLabel())
        assertTrue(singleHuge.previewText.endsWith("…"))
        assertFalse(singleHuge.previewText.dropLast(1).last().isHighSurrogate())
    }
}

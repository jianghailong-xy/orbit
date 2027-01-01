package io.orbitd.android.reader

import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.navigation.*
import io.orbitd.android.text.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.commonmark.node.*
import org.commonmark.ext.gfm.tables.*

class TranscriptRenderingTest {
    @Test fun legacySecretPatchNoticesFoldOnlyConsecutiveTemporaryNotices() {
        val pending = "Orbit is still checking this runner's checkouts for a secret the owner removed, so it left this diff out of what it reports for now. Nothing in the file is known to hold a secret; its diff shows again with the session's next report."
        val unreadable = "Orbit could not read its record of files that held a secret's value on this runner, so it left this diff out of what it reports. Nothing in the file is known to hold a secret."
        fun notice(seq: Long, text: String, subtype: String = "secret_patch_withheld", turn: String = "one") =
            RunEvent("system", seq, buildJsonObject {
                put("subtype", subtype); put("path", "file"); put("notice", text)
            }, turnId = turn)
        val rows = transcriptRows(listOf(
            notice(1, "file: $pending"), notice(2, "file: $unreadable"),
            notice(3, "file holds the value of a secret"), notice(4, "Unknown notice"),
            notice(5, "Record summary", "secret_patches_withheld"),
            notice(6, "file: $pending"), notice(7, "file: $pending", turn = "two")
        ))
        assertEquals(listOf(
            "Orbit held back the diffs of 2 files while it checked this runner for a removed secret. No secret was found in them.",
            "file holds the value of a secret", "Unknown notice", "Record summary",
            "Orbit held back the diff of 1 file while it checked this runner for a removed secret. No secret was found in it.",
            "Orbit held back the diff of 1 file while it checked this runner for a removed secret. No secret was found in it."
        ), rows.map { it.event.body() })
    }

    @Test fun giantSingleLineOutputHasBoundedSurrogateSafeDisplayChunks() {
        val source = "😀x".repeat(180_000)
        val chunks = io.orbitd.android.text.outputChunks(source)
        assertEquals(source, chunks.joinToString("").replace("\n", ""))
        assertTrue(chunks.all { it.lines().size <= 32 && it.lines().all { line -> line.length <= 2_048 && !line.last().isHighSurrogate() } })
    }
    private fun event(seq: Long, type: String, payload: String) = RunEvent(type, seq, Wire.json.parseToJsonElement(payload))
    @Test fun childToolResultSurvivesWhenParentIsOutsideThePage() {
        val rows = transcriptRows(listOf(event(10, "tool_use", """{"id":"child","parentToolUseId":"outside"}"""),
            event(11, "tool_result", """{"tool_use_id":"child","parentToolUseId":"outside","content":"Keep this result"}""")))
        assertEquals(1, rows.size)
        // The call it nests under stands in for the one outside the page (OutOfWindowSubagentTest), and keeps the child's place.
        assertEquals("outside", rows.single().event.toolId())
        assertEquals("Keep this result", rows.single().children.single().result!!.body())
        assertEquals("event:10", anchorRow(rows, 11)!!.key)
    }
    @Test fun toolsAndSubagentsKeepResultAnchorsAndOrphanResults() {
        val events = listOf(event(1, "tool_use", """{"id":"agent","name":"Task"}"""),
            event(2, "assistant", """{"text":"Child","parentToolUseId":"agent"}"""),
            event(3, "tool_use", """{"id":"nested","name":"Read","parentToolUseId":"agent"}"""),
            event(4, "tool_result", """{"toolUseId":"nested","content":"nested output","parentToolUseId":"agent"}"""),
            event(5, "tool_result", """{"toolUseId":"agent","content":"parent output"}"""),
            event(6, "tool_result", """{"toolUseId":"outside-window","content":"orphan output"}"""))
        val rows = transcriptRows(events)
        assertEquals(2, rows.size)
        assertEquals(2, rows.first().children.size)
        assertEquals("parent output", rows.first().result!!.body())
        assertEquals("event:1", anchorRow(rows, 4)!!.key)
        assertEquals("event:6", anchorRow(rows, 7)!!.key)
    }
    @Test fun mcpWrapperAndImagesAreReadWithoutPrintingBase64() {
        val value = Wire.json.parseToJsonElement("""{"content":[{"type":"text","text":"useful output"},{"type":"image","mimeType":"image/png","data":"YQ=="}]}""")
        assertEquals("useful output", contentText(value))
        assertEquals(listOf("data:image/png;base64,YQ=="), contentImages(value))
    }
    @Test fun streamingFenceNeverReflowsUnclosedBlockAndDropsNoText() {
        val source = "完成段落\n\n~~~~kotlin\nval x = 1\n\n```\n"
        assertEquals(StreamingParts("完成段落\n\n", "", "~~~~kotlin\nval x = 1\n\n```\n"), streamingSplit(source))
    }
    @Test fun streamingFenceIsItsOwnPartFromItsFirstLineAndCompletesAtItsLast() {
        assertEquals(StreamingParts("", "run this:\n", "```sh\nls"), streamingSplit("run this:\n```sh\nls"))
        // Its closing line completes it: it does not go back to plain text until a blank line.
        assertEquals(StreamingParts("```sh\nls\n```\n", "done", ""), streamingSplit("```sh\nls\n```\ndone"))
        assertEquals(StreamingParts("```sh\nls\n```", "", ""), streamingSplit("```sh\nls\n```"))
        // Inline code in three backticks opens nothing, and a fence deep in a list stays plain until it closes.
        assertEquals(StreamingParts("", "```ls``` lists", ""), streamingSplit("```ls``` lists"))
        assertEquals(StreamingParts("", "- a\n  - b\n    ```sh\n    ls", ""), streamingSplit("- a\n  - b\n    ```sh\n    ls"))
    }
    @Test fun streamingSplitDropsNoTextWhereverItIsCut() {
        val source = "一段\n\n## 结构\n\n```text\nZadig\n\n├── AI\n```\n接着写\n~~~\n`x`\n~~~\n\n| a | b |\n|---|---|\n| 1 | 2 |\n```\nx\n```\n| 完"
        for (length in 0..source.length) {
            val cut = source.take(length)
            val parts = streamingSplit(cut)
            assertEquals(cut, parts.stable + parts.tail + parts.open + parts.undecided)
        }
    }
    @Test fun aStreamingTableIsDrawnAsOneFromItsSecondLine() {
        // Its first line waits, undrawn, for the line that decides it.
        assertEquals(StreamingParts("intro\n\n", "", "", "| a |"), streamingSplit("intro\n\n| a |"))
        assertEquals(StreamingParts("", "", "", "| a |\n"), streamingSplit("| a |\n"))
        assertEquals(StreamingParts("", "", "", "| a |\n|--"), streamingSplit("| a |\n|--"))
        assertEquals(StreamingParts("", "", "| a |\n|---|\n"), streamingSplit("| a |\n|---|\n"))
        assertEquals(StreamingParts("", "see:\n", "| a |\n|---|\n| 1"), streamingSplit("see:\n| a |\n|---|\n| 1"))
        assertEquals(StreamingParts("| a |\n|---|\n| 1 |\n\n", "next", ""), streamingSplit("| a |\n|---|\n| 1 |\n\nnext"))
        assertEquals(StreamingParts("| a |\n|---|\n", "", "```sh\nls"), streamingSplit("| a |\n|---|\n```sh\nls"))
    }
    @Test fun aStreamingLineWithBarsThatIsNoTableIsPlainText() {
        assertEquals(StreamingParts("", "| a |\nprose", ""), streamingSplit("| a |\nprose"))
        assertEquals(StreamingParts("", "a | b\nprose", ""), streamingSplit("a | b\nprose"))
        assertEquals(StreamingParts("| a |\n\n", "prose", ""), streamingSplit("| a |\n\nprose"))
    }
    /** Every length a reveal can stop at: the table is one table, with nothing below it. */
    @Test fun aStreamingTableCutAnywhereIsNeverDrawnWithItsBars() {
        val table = "| a | b |\n|---|:-:|\n| 1 | 2 |\n| 3 | 4 |\n"
        for (length in 1..table.length) {
            val parts = streamingSplit(table.take(length))
            assertEquals("at $length", "", parts.tail)
            val blocks = markdownParser.parse(parts.open).children()
            assertTrue("at $length: $blocks", blocks.isEmpty() || blocks.size == 1 && blocks[0] is TableBlock)
        }
        assertEquals(StreamingParts("", "", "| a |\n|---|\n", "|"), streamingSplit("| a |\n|---|\n|"))
    }
    @Test fun commonMarkParsesGfmTableCodeAndTaskListWithChinese() {
        val source = "# 中文\n\n| A | B |\n| :- | -: |\n| **bold** | \\| |\n\n- [x] done\n\n~~~diff\n-old\n+new\n~~~\n\n![image](orbit-attachment:123)"
        val children = markdownParser.parse(source).children()
        assertTrue(children.any { it is TableBlock })
        assertTrue(children.any { it is FencedCodeBlock && it.info == "diff" })
        assertTrue(children.any { it is BulletList })
    }
    @Test fun recordLinksAndArtifactPathsStayWithinSession() {
        val id = "01a0cca7-8609-70ed-a0e2-d4b55b832b60"
        val record = "01a0cca7-8609-70ed-a0e2-d4b55b832b61"
        assertEquals(record, OrbitLinks.parse("orbit-session:$id?at=$record")!!.recordId)
        assertEquals(record, OrbitLinks.parse("https://orbit.test/sessions/$id?at=$record", "https://orbit.test")!!.recordId)
        assertNotNull(resourceRequest("/root/.orbit/worktrees/$id/src/a.kt:4:2", id))
        assertNotNull(resourceRequest("file:///home/orbit/.orbit/worktrees/$id/src/web/src/pages/LoginPage.tsx", id))
        assertNotNull(resourceRequest("file:///home/orbit/.orbit/worktrees/$id/src/web/public/llms.txt#L39", id))
        assertNull(resourceRequest("/root/.orbit/worktrees/$record/x.png", id))
        assertNull(resourceRequest("/root/.orbit/worktrees/$id/../private", id))
        assertNull(resourceRequest("file:///etc/passwd", id))
        assertNull(resourceRequest("https://elsewhere.test/image.png", id))
        assertTrue(isSourceFileLink("src/web/public/llms.txt:39"))
        assertTrue(isSourceFileLink("file:///home/orbit/.orbit/worktrees/$id/LoginPage.tsx"))
        assertFalse(isSourceFileLink("orbit-task:$id"))
    }
    @Test fun backgroundTaskEventsDrawNoTranscriptRowsAndDoNotSplitSteps() {
        val events = listOf(
            event(1, "tool_use", """{"id":"t1","name":"Read","input":{"file_path":"a.kt"}}"""),
            event(2, "tool_result", """{"toolUseId":"t1","content":"ok"}"""),
            event(3, "background_task", """{"shellId":"bgj_1","toolUseId":"bgj_1","status":"running","kind":"job","command":"gh run watch 47785865536"}"""),
            event(4, "background_task", """{"shellId":"bgj_1","toolUseId":"bgj_1","status":"completed","kind":"job","exitCode":0}"""),
            event(5, "tool_use", """{"id":"t2","name":"Grep","input":{"pattern":"foo"}}"""),
            event(6, "tool_result", """{"toolUseId":"t2","content":"bar"}"""),
        )
        val rows = transcriptRows(events)
        assertEquals(listOf(1L, 5L), rows.map { it.event.seq })
        assertTrue(rows.none { it.event.type == "background_task" })
        // Because background_task draws no row (iOS TranscriptReducer.upsertBackground), adjacent steps stay one group.
        val grouped = Steps.group(rows)
        assertEquals(1, grouped.size)
        assertEquals(listOf(1L, 5L), grouped.single().steps.map { it.event.seq })
    }
    @Test fun promptSuggestionEventsDrawNoTranscriptRows() {
        val events = listOf(
            event(1, "user", """{"text":"Check CI"}"""),
            event(2, "assistant", """{"text":"CI is red on one test."}"""),
            event(3, "turn_end", """{"subtype":"success"}"""),
            event(4, "prompt_suggestion", """{"text":"file a task for the frames test gloss timeout","source":"engine"}"""),
        )
        val rows = transcriptRows(events)
        assertEquals(listOf(1L, 2L), rows.map { it.event.seq })
        assertTrue(rows.none { it.event.type == "prompt_suggestion" })
    }
    @Test fun aGuestReadsAnAttachmentThroughTheGuestDoor() {
        val id = "01a0cca7-8609-70ed-a0e2-d4b55b832b60"
        val attachment = "01a0cca7-8609-70ed-a0e2-d4b55b832b61"
        assertEquals(listOf("attachments", attachment), resourceRequest("orbit-attachment:$attachment", null)!!.path)
        assertEquals(listOf("guest-sessions", "34A", "attachments", attachment),
            resourceRequest("orbit-attachment:$attachment", null, guestSessionId = "34A")!!.path)
        // A guest has no artifact route: a worktree path stays words.
        assertNull(resourceRequest("/root/.orbit/worktrees/$id/x.png", null, guestSessionId = id))
    }
}

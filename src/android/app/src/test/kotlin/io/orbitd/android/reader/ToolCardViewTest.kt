package io.orbitd.android.reader

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import io.orbitd.android.composer.ComposerShell
import io.orbitd.android.composer.ComposerShellApplication
import io.orbitd.android.composer.ComposerShellTest
import java.io.File
import java.time.Instant
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Verifies compact iOS-parity tool rows inside an expanded steps group (`ToolCardView`, `StepsRows`):
 * no `Copy message` button, no standalone `Complete` text line, no `Show input and output` button;
 * tapping a row expands its formatted command, edit diff, or tinted OUTPUT/ERROR panel in place.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = ComposerShellApplication::class, qualifiers = "w360dp-h780dp")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ToolCardViewTest : ComposerShellTest() {
    private val now = Instant.now().toString()
    private fun ev(seq: Long, type: String, payload: JsonObject) = buildJsonObject {
        put("type", type); put("seq", seq); put("ts", now); put("payload", payload)
    }
    private fun said(seq: Long, type: String, text: String) = ev(seq, type, buildJsonObject { put("text", text) })
    private fun tool(seq: Long, name: String, input: JsonObject, output: String, isError: Boolean = false) = listOf(
        ev(seq, "tool_use", buildJsonObject { put("id", "t$seq"); put("name", name); put("input", input) }),
        ev(seq + 1, "tool_result", buildJsonObject { put("toolUseId", "t$seq"); put("content", output); put("isError", isError) }),
    )

    @Test fun expandedStepsShowCompactToolRowsAndExpandDetailInPlace() {
        ComposerShell.events = listOf(
            said(1, "user", "Review the completed and trash list top-right menu button."),
        ) + tool(
            2, "Read",
            buildJsonObject { put("file_path", "/repo/src/android/app/sessions/SessionListScreen.kt"); put("offset", 1); put("limit", 120) },
            "1  TopAppBar(\n2    title = { Text(\"Trash\") }\n3  )",
        ) + tool(
            4, "Bash",
            buildJsonObject { put("command", "rg -n OverflowMenu src/android"); put("description", "Check menu actions") },
            "SessionListScreen.kt:142: OverflowMenu()",
        ) + listOf(
            ev(6, "thinking", buildJsonObject { put("text", "Checking the trash menu action next."); put("thinkingMs", 1_200) }),
        ) + tool(
            7, "Edit",
            buildJsonObject {
                put("file_path", "/repo/src/android/app/sessions/TrashScreen.kt")
                put("old_string", "IconButton(onClick = { open = true })")
                put("new_string", "OrbitMenuButton(onClick = { open = true })")
            },
            "Updated TrashScreen.kt",
        ) + tool(
            9, "Bash",
            buildJsonObject { put("command", "./gradlew :app:testDebugUnitTest"); put("description", "Run session list unit tests") },
            "TrashScreenTest FAILED\nExit code 1",
            isError = true,
        ) + listOf(
            said(11, "assistant", "Found the mismatch on the Completed and Trash menus."),
        )

        signIn(); openSession()
        await { has(hasTestTag("steps-line")) }

        // Open the steps group.
        compose.onNodeWithTag("steps-line").performClick()
        await { has(hasTestTag("steps-detail")) }

        // None of the old placeholder controls remain on tool rows.
        assertEquals(0, compose.onAllNodes(hasText("Copy message"), useUnmergedTree = true).fetchSemanticsNodes().size)
        assertEquals(0, compose.onAllNodes(hasText("Show input and output"), useUnmergedTree = true).fetchSemanticsNodes().size)
        assertEquals(0, compose.onAllNodes(hasText("Complete"), useUnmergedTree = true).fetchSemanticsNodes().size)

        // Compact folded rows show tool label, filename/summary, badge, and status glyph semantics.
        assertTrue(has(hasText("Read"), unmerged = true))
        assertTrue(has(hasText("SessionListScreen.kt"), unmerged = true))
        assertTrue(has(hasText("L1–121"), unmerged = true))
        assertTrue(has(hasText("Check menu actions"), unmerged = true))
        assertTrue(has(hasText("TrashScreen.kt"), unmerged = true))
        assertTrue(has(hasContentDescription("Failed") and hasAnyAncestor(hasTestTag("event:9")), unmerged = true))
        // Failed call stays folded until tapped.
        assertFalse(has(hasText("ERROR"), unmerged = true))
        shot("01-steps-expanded")

        // Tap Bash row to open its command box and OUTPUT panel.
        val bashRow = compose.onNode(hasTestTag("tool-row") and hasAnyAncestor(hasTestTag("event:4")))
        bashRow.assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Collapsed"))
        bashRow.performClick()
        await { has(hasText("OUTPUT") and hasAnyAncestor(hasTestTag("event:4")), unmerged = true) }
        assertTrue(has(hasText("rg -n OverflowMenu src/android", substring = true) and hasAnyAncestor(hasTestTag("event:4")), unmerged = true))
        bashRow.assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Expanded"))

        // Tap Edit row to open its diff hunk.
        compose.onNode(hasTestTag("tool-row") and hasAnyAncestor(hasTestTag("event:7"))).performClick()
        await { has(hasText("OrbitMenuButton(onClick = { open = true })") and hasAnyAncestor(hasTestTag("event:7")), unmerged = true) }

        // Tap failed Bash row to reveal its ERROR panel.
        compose.onNode(hasTestTag("tool-row") and hasAnyAncestor(hasTestTag("event:9"))).performClick()
        await { has(hasText("ERROR") and hasAnyAncestor(hasTestTag("event:9")), unmerged = true) }
        assertTrue(has(hasText("TrashScreenTest FAILED", substring = true) and hasAnyAncestor(hasTestTag("event:9")), unmerged = true))
        shot("02-cards-expanded")

        // Tapping Bash again collapses it cleanly.
        bashRow.performClick()
        await { !has(hasText("OUTPUT") and hasAnyAncestor(hasTestTag("event:4")), unmerged = true) }
    }

    @Test fun failedOrbitReceiptShowsFailureReasonAndRawToggle() {
        val receipt = """
            {
              "receiptVersion": 1,
              "ok": false,
              "outcome": "invalid",
              "operation": "task_create_batch",
              "action": "create",
              "entityType": "task",
              "id": null,
              "status": null,
              "changedFields": [],
              "approval": {
                "required": false,
                "kind": "card",
                "outcome": "not_asked"
              },
              "idempotency": {
                "kind": "none"
              },
              "error": {
                "code": "INVALID_ARGUMENTS",
                "message": "task_create_batch was not sent, and nothing was written or asked: \"tasks\" is required.",
                "retryable": false,
                "retry": "fix_input"
              }
            }
        """.trimIndent()
        ComposerShell.events = listOf(
            said(1, "user", "Create the tasks."),
        ) + tool(
            2, "mcp__orbit__task_create_batch",
            buildJsonObject {},
            receipt,
            isError = true,
        ) + listOf(
            said(4, "assistant", "Retrying with a non-empty tasks array."),
        )

        signIn(); openSession()
        await { has(hasTestTag("tool-row") and hasAnyAncestor(hasTestTag("event:2")), unmerged = true) }

        compose.onNode(hasTestTag("tool-row") and hasAnyAncestor(hasTestTag("event:2"))).performClick()
        await { has(hasText("INVALID_ARGUMENTS") and hasAnyAncestor(hasTestTag("event:2")), unmerged = true) }
        assertTrue(has(hasText("task_create_batch was not sent", substring = true) and hasAnyAncestor(hasTestTag("event:2")), unmerged = true))
        assertTrue(has(hasText("Show raw receipt") and hasAnyAncestor(hasTestTag("event:2")), unmerged = true))
        assertFalse(has(hasText("\"receiptVersion\"", substring = true) and hasAnyAncestor(hasTestTag("event:2")), unmerged = true))

        compose.onNode(hasText("Show raw receipt") and hasAnyAncestor(hasTestTag("event:2")), useUnmergedTree = true).performClick()
        await { has(hasText("Hide raw receipt") and hasAnyAncestor(hasTestTag("event:2")), unmerged = true) }
        assertTrue(has(hasText("\"receiptVersion\"", substring = true) and hasAnyAncestor(hasTestTag("event:2")), unmerged = true))
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        val view = compose.activity.window.decorView
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888).also { view.draw(Canvas(it)) }
        val file = File(System.getProperty("user.dir"), "build/evidence/android-tool-rows/$name.png").also { it.parentFile?.mkdirs() }
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}

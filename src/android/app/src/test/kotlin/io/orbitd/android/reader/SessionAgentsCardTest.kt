package io.orbitd.android.reader

import androidx.activity.compose.setContent
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.realtime.RunEvent
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class)
class SessionAgentsCardTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private fun run(
        id: String = "toolu_1",
        status: String = "DONE",
        description: String? = "Verify Windows mounts",
        engine: String? = "claude",
        model: String? = "claude-opus-5-5",
        modelLabel: String? = "Opus 5.5",
        workspaceName: String? = null,
        createdAt: String = "2026-12-06T20:00:00.000Z",
        endedAt: String? = "2026-12-06T20:01:12.000Z",
        changedFiles: List<String> = emptyList(),
    ) = SubagentRun(
        toolUseId = id,
        type = "general",
        background = true,
        status = status,
        model = model,
        modelLabel = modelLabel,
        createdAt = createdAt,
        endedAt = endedAt,
        workspaceName = workspaceName,
        changedFiles = changedFiles,
        description = description,
        engine = engine,
    )

    @Test fun summaryReturnsNullForEmptyRuns() {
        assertNull(SubagentSessionSummary.make(emptyList()))
    }

    @Test fun summaryTracksCountsModelsMachinesAndStripsBuildNumber() {
        val runs = listOf(
            run(id = "a", createdAt = "2026-12-06T20:00:00.000Z"),
            run(id = "b", workspaceName = "orbit-prod", createdAt = "2026-12-06T20:02:00.000Z"),
            run(id = "c", engine = "dsh", model = "deepseek-v4.1-flash", modelLabel = "DeepSeek V4.1 Flash 1017",
                createdAt = "2026-12-06T20:04:00.000Z"),
        )
        val summary = SubagentSessionSummary.make(runs, parentEngine = "claude", parentModel = "claude-opus-5-5")!!
        assertEquals(3, summary.count)
        assertEquals(0, summary.running)
        assertEquals("3", summary.band)
        assertTrue(summary.elsewhere)
        assertTrue(summary.spread)
        assertEquals(2, summary.machines.size)
        assertEquals("Opus 5.5", summary.models.first().label)
        assertEquals(2, summary.models.first().count)
        assertEquals("DeepSeek V4.1 Flash", SubagentSessionSummary.sheetModelLabel(runs[2]))
    }

    @Test fun summaryRunningLinePrefersNewestRunningDescription() {
        val runs = listOf(
            run(id = "a", status = "RUNNING", endedAt = null, description = "Older task", createdAt = "2026-12-06T20:00:00.000Z"),
            run(id = "b", status = "RUNNING", endedAt = null, description = "Newer task", createdAt = "2026-12-06T20:05:00.000Z"),
            run(id = "c", status = "DONE", description = "Finished task", createdAt = "2026-12-06T20:01:00.000Z"),
        )
        val summary = SubagentSessionSummary.make(runs)!!
        assertEquals("2 running · Newer task", summary.band)
        assertEquals(listOf("b", "a", "c"), summary.rows.map { it.toolUseId })
    }

    @Test fun signatureSeesAgentBackgroundAndWakeTurnsAboveTailWindow() {
        val bgRunning = buildJsonObject {
            put("toolUseId", "toolu_above")
            put("kind", "agent")
            put("status", "running")
        }
        val bgDone = buildJsonObject {
            put("toolUseId", "toolu_above")
            put("kind", "agent")
            put("status", "completed")
        }
        val s1 = SubagentRuns.signature(emptyList(), listOf(bgRunning))
        val s2 = SubagentRuns.signature(emptyList(), listOf(bgDone))
        assertEquals("toolu_above:running", s1)
        assertNotEquals(s1, s2)

        val wakeNote = """
            <orbit-subagent-finished>
              SubAgent Find callers (run 34y5Qcall0000000000001) finished: DONE
              (no result)
              The control plane opened this turn for it.
            </orbit-subagent-finished>
        """.trimIndent()
        val wake = RunEvent(seq = 500, type = "user", ts = "2026-12-06T20:10:00.000Z", payload = buildJsonObject {
            put("controlPlaneNote", wakeNote)
        })
        assertEquals("wake:34y5Qcall0000000000001:DONE", SubagentRuns.signature(listOf(wake)))
    }

    @Test fun cardExpandsAndRevealsTappedRun() {
        val revealed = mutableListOf<String>()
        val runs = listOf(
            run(id = "toolu_a", description = "Check Windows mounts", workspaceName = "orbit-prod", changedFiles = listOf("a.go", "b.go")),
            run(id = "toolu_b", engine = "dsh", model = "deepseek-v4.1-flash", modelLabel = "DeepSeek V4.1 Flash 1017",
                description = "Audit beta.179 notes"),
        )
        compose.activityRule.scenario.onActivity { activity ->
            activity.setContent {
                MaterialTheme {
                    SessionAgentsCard(
                        sessionId = "s1",
                        runs = runs,
                        parentEngine = "claude",
                        parentModel = "claude-opus-5-5",
                        onReveal = { revealed += it },
                    )
                }
            }
        }
        compose.onNodeWithTag("session-agents:line", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithTag("session-agents:list", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithTag("session-agents:line", useUnmergedTree = true).performClick()
        compose.onNodeWithTag("session-agents:list", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithTag("session-agents:row:toolu_b", useUnmergedTree = true).assertIsDisplayed()
        compose.onNode(
            hasAnyAncestor(hasTestTag("session-agents:row:toolu_b")) and hasText("DeepSeek V4.1 Flash", substring = true),
            useUnmergedTree = true,
        ).assertIsDisplayed()
        compose.onNode(
            hasAnyAncestor(hasTestTag("session-agents:row:toolu_b")) and hasText("1017", substring = true),
            useUnmergedTree = true,
        ).assertDoesNotExist()
        compose.onNodeWithTag("session-agents:row:toolu_a", useUnmergedTree = true).performClick()
        assertEquals(listOf("toolu_a"), revealed)
        compose.onNodeWithTag("session-agents:list", useUnmergedTree = true).assertDoesNotExist()
    }
}

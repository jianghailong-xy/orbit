package io.orbitd.android.cards

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.cards.*
import io.orbitd.android.core.realtime.SessionSnapshot
import io.orbitd.android.ui.OrbitTheme
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp")
class AgyHooksTrustCardViewTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val pressed = mutableListOf<CardVerb>()
    private val path = "/home/orbit/eric/.agents/hooks.json"
    private val program = "/home/orbit/.local/bin/rico-guard-agy"
    private val command = "$program --strict --check-session --require-review --all-tools"
    private val content = "{\n  \"rico\": {}\n}\n"

    private fun show(status: String = "PENDING", bypassUnavailable: Boolean = false) {
        val row = buildJsonObject {
            put("id", "a1"); put("toolName", "orbit_agy_hooks_trust"); put("status", status)
            putJsonObject("input") {
                put("path", path); put("sha256", "a".repeat(64)); put("content", content)
                if (bypassUnavailable) put("bypassUnavailable", true)
                putJsonArray("hooks") {
                    addJsonObject { put("group", "rico"); put("matcher", "delegate|session_create"); put("command", command); put("timeoutSeconds", 10) }
                    addJsonObject { put("group", "rico"); put("matcher", ""); put("command", "$program --audit") }
                }
                putJsonArray("executables") { addJsonObject { put("path", program); put("sha256", "b".repeat(64)) } }
            }
        }
        val card = CardCatalog.session("s1", SessionSnapshot(buildJsonObject {}, listOf(row), emptyList(), emptyList(), emptyMap())).single()
        compose.runOnUiThread { compose.activity.setContent { OrbitTheme(darkTheme = false) {
            Column(Modifier.verticalScroll(rememberScrollState())) { BusinessCard(card, fresh = true, open = {}, submit = { verb, _ -> pressed += verb }) }
        } } }
        compose.waitForIdle()
    }

    @Test fun showsEveryCommandAndOpensTheSnapshotWithoutDeciding() {
        show()
        listOf("Antigravity found hooks in this folder", "$path runs these before the session's tool calls:",
            "Before delegate and session_create calls · timeout 10s", command, "Before every tool call", "$program --audit",
            "Programs pinned with it", "$program sha256 bbbb…bbbb", AgyHooksTrust.footnote, "Waiting for you · message held"
        ).forEach { compose.onNodeWithText(it).assertExists() }
        val buttons = compose.onAllNodes(hasClickAction()).assertCountEquals(3)
        buttons[0].assertTextEquals("Review and trust")
        buttons[1].assertTextEquals("Open file")
        buttons[2].assertTextEquals("Use Bypass for this session")
        compose.onNodeWithText(content).assertDoesNotExist()
        buttons[1].performClick()
        compose.onNodeWithText("$path · sha256 aaaa…aaaa").assertExists()
        compose.onNodeWithText(content).assertExists()
        compose.onNodeWithText("Hide file").performClick()
        compose.onNodeWithText(content).assertDoesNotExist()
        assertTrue(pressed.isEmpty())
        buttons[0].performClick()
        buttons[2].performClick()
        compose.waitForIdle()
        assertEquals(listOf(CardVerb.ALLOW, CardVerb.USE_BYPASS), pressed)
    }

    @Test fun aRootRunnerDisablesOnlyBypassAndSaysWhy() {
        show(bypassUnavailable = true)
        val buttons = compose.onAllNodes(hasClickAction()).assertCountEquals(3)
        buttons[2].assertTextEquals("Use Bypass for this session").assertIsNotEnabled()
        compose.onNodeWithText("Waiting for you · message held · This runner runs as root, so its sessions can’t use Bypass.").assertExists()
        buttons[1].assertTextEquals("Open file").assertIsEnabled().performClick()
        compose.onNodeWithText(content).assertExists()
        buttons[0].assertTextEquals("Review and trust").assertIsEnabled().performClick()
        compose.waitForIdle()
        assertEquals(listOf(CardVerb.ALLOW), pressed)
    }

    @Test fun onlyTheFileButtonStillWorksAfterTheDecision() {
        show("DENIED")
        compose.onNodeWithText("Waiting for you · message held").assertDoesNotExist()
        compose.onNodeWithText("Review and trust").assertIsNotEnabled()
        compose.onNodeWithText("Use Bypass for this session").assertIsNotEnabled()
        compose.onNodeWithText("Open file").assertIsEnabled().performClick()
        compose.onNodeWithText(content).assertExists()
        assertTrue(pressed.isEmpty())
    }
}

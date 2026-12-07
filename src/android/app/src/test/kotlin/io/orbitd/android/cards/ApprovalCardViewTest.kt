package io.orbitd.android.cards

import android.graphics.Bitmap
import android.graphics.Canvas
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.cards.*
import io.orbitd.android.core.realtime.SessionSnapshot
import io.orbitd.android.ui.OrbitTheme
import java.io.File
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Approval cards rendered to match iOS `ToolApprovalCard` (`ApprovalCards.swift`): orange chrome with hairline border, compact
 * single-row `ApprovalHeader` with trailing tool/kind badge (no "From Orbit" / "PENDING" clutter), framed command block, capped
 * "Allow & remember" scope in monospace, and stacked rounded-rect actions ordered Allow -> Allow & remember -> Deny.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h920dp")
class ApprovalCardViewTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private fun approvalCard(id: String, tool: String, input: JsonObject, engine: String = "claude"): InteractionCard {
        val approval = buildJsonObject {
            put("id", id); put("sessionId", "s1"); put("toolName", tool); put("status", "PENDING"); put("input", input)
        }
        val snapshot = SessionSnapshot(
            buildJsonObject { put("id", "s1"); put("engine", engine) },
            listOf(approval), emptyList(), emptyList(), emptyMap(),
        )
        return CardCatalog.session("s1", snapshot).single()
    }

    private fun show(cards: List<InteractionCard>, dark: Boolean = false, submit: (CardVerb, CardInput) -> Unit = { _, _ -> }) {
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = dark) {
                    Surface(Modifier.fillMaxSize()) {
                        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp),
                            verticalArrangement = Arrangement.spacedBy(16.dp)) {
                            cards.forEach { card -> BusinessCard(card, fresh = true, open = {}, submit = submit) }
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    @Test fun bashApprovalCapsRememberLabelOrdersActionsLikeIosAndHidesRawPendingNoise() {
        val command = (listOf("echo HEAD-OF-THE-WAITING-CARD") + (1..60).map { "retry-line-$it" } + "echo FOOT").joinToString("\n")
        val card = approvalCard("a1", "Bash", buildJsonObject {
            put("command", command)
            put("description", "Retry the quota read")
            put("timeout", 600_000)
            put("dangerouslyDisableSandbox", true)
        })
        val pressed = mutableListOf<CardVerb>()
        show(listOf(card)) { verb, _ -> pressed += verb }

        compose.onNodeWithText("Run a command?", useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("tool-call:badge", useUnmergedTree = true).assertTextEquals("Bash")
        compose.onNodeWithText("Retry the quota read", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("Show 50 more lines", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("timeout 10 min", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("sandbox off", useUnmergedTree = true).assertExists()

        // No raw provenance or PENDING clutter on tool approvals, matching iOS ToolApprovalCard.
        compose.onNodeWithText("From Orbit", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithText("PENDING", useUnmergedTree = true).assertDoesNotExist()

        // Allow & remember is capped at four names and sits between Allow and Deny.
        val allow = compose.onNodeWithTag("approval:a1:ALLOW")
        val remember = compose.onNodeWithTag("approval:a1:REMEMBER")
        val deny = compose.onNodeWithTag("approval:a1:DENY")
        allow.assertTextEquals("Allow")
        remember.assertTextEquals("Allow & remember echo, retry-line-1, retry-line-2, retry-line-3 +57")
        deny.assertTextEquals("Deny")

        val allowBounds = allow.fetchSemanticsNode().boundsInRoot
        val rememberBounds = remember.fetchSemanticsNode().boundsInRoot
        val denyBounds = deny.fetchSemanticsNode().boundsInRoot
        assertTrue("Allow sits above Allow & remember: $allowBounds vs $rememberBounds", allowBounds.top < rememberBounds.top)
        assertTrue("Allow & remember sits above Deny: $rememberBounds vs $denyBounds", rememberBounds.top < denyBounds.top)
        assertTrue("Remember button stays compact (not an inflated circle): ${rememberBounds.height}",
            rememberBounds.height < allowBounds.height * 2.5f)

        allow.performClick()
        remember.performClick()
        deny.performClick()
        compose.waitForIdle()
        assertEquals(listOf(CardVerb.ALLOW, CardVerb.REMEMBER, CardVerb.DENY), pressed)
    }

    @Test fun captureLightAndDarkApprovalCards() {
        val longBash = approvalCard("a-bash", "Bash", buildJsonObject {
            put("command", (listOf("echo HEAD-OF-THE-WAITING-CARD") + (1..60).map { "retry-line-$it" }).joinToString("\n"))
            put("description", "Retry the quota read")
            put("timeout", 600_000)
            put("dangerouslyDisableSandbox", true)
        })
        val createTask = approvalCard("a-create", "orbit_task_create", buildJsonObject {
            put("title", "Rotate the signing key")
            put("description", "Replace the key the release job signs with.")
            put("completionCriterion", "EVIDENCE_JUDGMENT")
            put("acceptsStartAfterCreate", true)
            putJsonObject("preview") {
                put("taskCount", 1)
                put("needsManualStart", 1)
                putJsonArray("lists") { addJsonObject { put("id", "l1"); put("title", "Backlog") } }
            }
        })
        listOf(false to "approval-cards-light", true to "approval-cards-dark").forEach { (dark, name) ->
            show(listOf(longBash, createTask), dark = dark)
            shot(name)
        }
    }

    private fun shot(name: String) {
        compose.waitForIdle()
        val root = generateSequence(File(System.getProperty("user.dir") ?: ".").absoluteFile) { it.parentFile }
            .first { File(it, "src/android/settings.gradle.kts").isFile }
        val output = File(root, "src/android/build/evidence/approval-card").also { it.mkdirs() }
        val view = compose.activity.window.decorView
        assertTrue("$name: view was never laid out", view.width > 0 && view.height > 0)
        val bitmap = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bitmap))
        File(output, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bitmap.recycle()
    }
}

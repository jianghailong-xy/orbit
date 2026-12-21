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
import io.orbitd.android.core.translation.Translation
import io.orbitd.android.translation.BilingualEnglish
import io.orbitd.android.translation.InterleavedReply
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
 * Alignment with iOS decision/request cards and bilingual inline Markdown:
 * - No legacy "Decisions and requests" heading or "Check status" button in `SessionCards`.
 * - Preview cards and `QuestionRecordCard` render their header icons and clean layout.
 * - `BilingualEnglish` and `InterleavedReply` render inline Markdown (bold, code, links) rather than raw syntax.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h1000dp")
class DecisionCardsIosParityTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private fun setUi(content: @androidx.compose.runtime.Composable () -> Unit) {
        compose.runOnUiThread { compose.activity.setContent { OrbitTheme(darkTheme = false) { Surface(Modifier.fillMaxSize()) { content() } } } }
        compose.waitForIdle()
    }

    @Test fun bilingualEnglishAndInterleavedRenderInlineMarkdownWithoutRawMarkers() {
        val opened = mutableListOf<String>()
        val source = "**Next:** Once P1a lands, Orbit will close `35AYDE3nUIwhL4xfYN1MY` and dispatch [P1b: Implement Go runner](orbit-task:35ASwSYVh1dOx5JdijA6r)."
        setUi {
            Column {
                InterleavedReply(
                    listOf(Translation.BilingualPair(Translation.BlockKind.PARAGRAPH, 0, null, "下一步：等待合并。", source)),
                    open = { opened += it },
                )
                BilingualEnglish(source, open = { opened += it })
            }
        }
        // Raw Markdown tokens are gone; rendered labels remain.
        compose.onAllNodesWithText("**Next:**", substring = true, useUnmergedTree = true).assertCountEquals(0)
        compose.onAllNodesWithText("](orbit-task:", substring = true, useUnmergedTree = true).assertCountEquals(0)
        // The task reference draws its kind icon inline before its title; the icon's placeholder reads as U+2060.
        val rendered = "Next: Once P1a lands, Orbit will close 35AYDE3nUIwhL4xfYN1MY and dispatch \u2060P1b: Implement Go runner."
        compose.onNodeWithTag("translation-original", useUnmergedTree = true)
            .assertTextContains(rendered, substring = true)
        compose.onNodeWithTag("translation-english-text", useUnmergedTree = true)
            .assertTextContains(rendered, substring = true)
    }

    @Test fun openCoordinatorQuestionPreviewAndQuestionRecordRenderCleanly() {
        val openQuestion = InteractionCard(
            key = "item:q1",
            family = CardFamily.OWNER_QUESTION,
            title = "Coordinator question",
            source = buildJsonObject {
                put("itemId", "q1")
                put("assignee", "OWNER")
                putJsonObject("question") { put("question", "Should we ship today?") }
            },
            sessionId = "s1",
            projectId = "p1",
            objectId = "q1",
            binding = "b1",
            actions = listOf(CardVerb.OWNER_ANSWER),
        )
        val closedQuestion = InteractionCard(
            key = "item:q2",
            family = CardFamily.QUESTION_RECORD,
            title = "Answered",
            source = buildJsonObject {
                put("itemId", "q2")
                put("resolution", "ANSWERED")
                put("resolvedBy", "USER")
                put("resolvedAt", "2026-12-07T17:14:00Z")
                putJsonObject("question") { put("question", "Keep the check?") }
                putJsonObject("answer") { put("text", "Yes") }
            },
            sessionId = "s1",
            projectId = "p1",
            objectId = "q2",
            binding = "b2",
            status = "Recorded",
        )
        val preview = CardPreviews.preview(openQuestion)!!
        setUi {
            Column {
                CardPreviewView(openQuestion, preview) {}
                QuestionRecordCard(closedQuestion)
            }
        }
        compose.onNodeWithText("The coordinator has a question", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("View details & act", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("Keep the check?", useUnmergedTree = true).assertExists()
        compose.onAllNodesWithText("Decisions and requests", useUnmergedTree = true).assertCountEquals(0)
        compose.onAllNodesWithText("Check status", useUnmergedTree = true).assertCountEquals(0)
    }

    @Test fun captureCardPreviewsReceiptsAndBilingualShowcase() {
        val openQuestion = InteractionCard(
            key = "item:q1",
            family = CardFamily.OWNER_QUESTION,
            title = "Coordinator question",
            source = buildJsonObject {
                put("itemId", "q1"); put("assignee", "OWNER")
                putJsonObject("question") { put("question", "Should we keep the strict merge check for P1b and P1c?") }
            },
            sessionId = "s1", projectId = "p1", objectId = "q1", binding = "b1",
            actions = listOf(CardVerb.OWNER_ANSWER),
        )
        val closedQuestion = InteractionCard(
            key = "item:q2",
            family = CardFamily.QUESTION_RECORD,
            title = "Answered",
            source = buildJsonObject {
                put("itemId", "q2"); put("resolution", "ANSWERED"); put("resolvedBy", "USER")
                put("resolvedAt", "2026-12-07T09:14:00Z")
                putJsonObject("question") {
                    put("question", "Use project branch or land straight to main?")
                    putJsonArray("options") { addJsonObject { put("label", "Project branch") } }
                }
                putJsonObject("answer") { put("option", 0) }
            },
            sessionId = "s1", projectId = "p1", objectId = "q2", binding = "b2", status = "Recorded",
        )
        val startReceipt = InteractionCard(
            key = "receipt:ACCEPTANCE:p1:2026-12-07T09:14:00Z",
            family = CardFamily.ACCEPTANCE,
            title = StartReceipt.heading,
            source = buildJsonObject {
                put("confirmedAt", "2026-12-07T09:14:00Z")
                put("confirmedBy", "USER")
                put("criteriaDigest", "d49d35d7511eabcd")
                put("wordingRecorded", true)
                putJsonArray("criteriaMaterial") {
                    addJsonObject { put("ordinal", 1); put("text", "Policy gate runs two-turn check") }
                    addJsonObject { put("ordinal", 2); put("text", "Landing verifier passes on candidate commit") }
                }
                putJsonObject("changes") {
                    putJsonArray("added") {
                        addJsonObject { put("ordinal", 2); put("key", "c2"); put("text", "Landing verifier passes on candidate commit") }
                    }
                }
                putJsonArray("criteria") {
                    addJsonObject { put("ordinal", 1); put("key", "c1"); put("text", "Policy gate runs two-turn check"); put("since", "EDITED") }
                    addJsonObject { put("ordinal", 2); put("key", "c2"); put("text", "Landing verifier passes on candidate commit") }
                }
                putJsonObject("startedWith") {
                    putJsonObject("settings") {
                        put("line", "PROJECT_BRANCH")
                        put("projectBranchName", "project/agent-first-landing-policy-governed-35ASnjiu")
                        put("maxConcurrentTasks", 3)
                        put("mergeCheckCommand", "npm test")
                    }
                    putJsonArray("differsFromRequest") {}
                }
            },
            sessionId = "s1", projectId = "p1", objectId = "p1", binding = "b3", status = "Recorded",
        )
        val criteriaChange = InteractionCard(
            key = "criteria:i1",
            family = CardFamily.CRITERIA_CHANGE,
            title = "Change the criteria?",
            source = buildJsonObject {
                put("intentId", "i1")
                putJsonObject("diff") {
                    put("changedCount", 1); put("removedCount", 0); put("newCount", 1); put("sameCount", 5)
                    putJsonArray("entries") { addJsonObject { put("ordinal", 1); put("change", "REWORDED") } }
                }
            },
            sessionId = "s1", projectId = "p1", objectId = "i1", binding = "b4",
            actions = listOf(CardVerb.APPROVE_CRITERIA, CardVerb.REJECT_CRITERIA),
        )
        val bilingualOriginal = "**Next:** Once P1a lands, Orbit will automatically close open item `35AYDE3nUIwhL4xfYN1MY` and dispatch [P1b: Implement Go runner candidate jobs](orbit-task:35ASwSYVh1dOx5JdijA6r) and [P1c: Implement candidate state machine](orbit-task:35ASwSZsIdEBamm43RVKl) in parallel."
        setUi {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)) {
                InterleavedReply(
                    listOf(Translation.BilingualPair(
                        Translation.BlockKind.PARAGRAPH, 0, null,
                        "下一步：P1a 合并后，Orbit 会自动关闭并并行派发 P1b 和 P1c。",
                        bilingualOriginal,
                    )),
                    open = {},
                )
                StartReceiptCard(startReceipt)
                CardPreviewView(openQuestion, CardPreviews.preview(openQuestion)!!) {}
                QuestionRecordCard(closedQuestion)
                CardPreviewView(criteriaChange, CardPreviews.preview(criteriaChange)!!) {}
            }
        }
        // Expand the StartReceiptCard fold so the changes panel + capsule tags are visible in the screenshot.
        compose.onNodeWithTag("${startReceipt.key}:receipt-toggle", useUnmergedTree = true).performClick()
        compose.waitForIdle()
        val root = generateSequence(File(System.getProperty("user.dir") ?: ".").absoluteFile) { it.parentFile }
            .first { File(it, "src/android/settings.gradle.kts").isFile }
        val output = File(root, "src/android/build/evidence/decisions-ios-parity").also { it.mkdirs() }
        val view = compose.activity.window.decorView
        assertTrue("view laid out", view.width > 0 && view.height > 0)
        val bmp = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        view.draw(Canvas(bmp))
        File(output, "cards-and-bilingual-showcase.png").outputStream().use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }
        bmp.recycle()
    }
}

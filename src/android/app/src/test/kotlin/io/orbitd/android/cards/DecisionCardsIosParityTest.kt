package io.orbitd.android.cards

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.cards.*
import io.orbitd.android.core.translation.Translation
import io.orbitd.android.translation.BilingualEnglish
import io.orbitd.android.translation.InterleavedReply
import io.orbitd.android.ui.OrbitTheme
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Alignment with iOS decision/request cards and bilingual inline Markdown:
 * - No legacy "Decisions and requests" heading or "Check status" button in `SessionCards`.
 * - Preview cards and `QuestionRecordCard` render their header icons and clean layout.
 * - `BilingualEnglish` and `InterleavedReply` render inline Markdown (bold, code, links) rather than raw syntax.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp")
class DecisionCardsIosParityTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createComposeRule()

    @Test fun bilingualEnglishAndInterleavedRenderInlineMarkdownWithoutRawMarkers() {
        val opened = mutableListOf<String>()
        val source = "**Next:** Once P1a lands, Orbit will close `35AYDE3nUIwhL4xfYN1MY` and dispatch [P1b: Implement Go runner](orbit-task:35ASwSYVh1dOx5JdijA6r)."
        compose.setContent {
            OrbitTheme(darkTheme = false) {
                Column {
                    InterleavedReply(
                        listOf(Translation.BilingualPair(Translation.BlockKind.PARAGRAPH, 0, null, "下一步：等待合并。", source)),
                        open = { opened += it },
                    )
                    BilingualEnglish(source, open = { opened += it })
                }
            }
        }
        compose.waitForIdle()
        // Raw Markdown tokens are gone; rendered labels remain.
        compose.onAllNodesWithText("**Next:**", substring = true, useUnmergedTree = true).assertCountEquals(0)
        compose.onAllNodesWithText("](orbit-task:", substring = true, useUnmergedTree = true).assertCountEquals(0)
        compose.onNodeWithTag("translation-original", useUnmergedTree = true)
            .assertTextContains("Next: Once P1a lands, Orbit will close 35AYDE3nUIwhL4xfYN1MY and dispatch P1b: Implement Go runner.", substring = true)
        compose.onNodeWithTag("translation-english-text", useUnmergedTree = true)
            .assertTextContains("Next: Once P1a lands, Orbit will close 35AYDE3nUIwhL4xfYN1MY and dispatch P1b: Implement Go runner.", substring = true)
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
        compose.setContent {
            OrbitTheme(darkTheme = false) {
                Column {
                    CardPreviewView(openQuestion, preview) {}
                    QuestionRecordCard(closedQuestion)
                }
            }
        }
        compose.waitForIdle()
        compose.onNodeWithText("The coordinator has a question", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("View details & act", useUnmergedTree = true).assertExists()
        compose.onNodeWithText("Keep the check?", useUnmergedTree = true).assertExists()
        compose.onAllNodesWithText("Decisions and requests", useUnmergedTree = true).assertCountEquals(0)
        compose.onAllNodesWithText("Check status", useUnmergedTree = true).assertCountEquals(0)
    }
}

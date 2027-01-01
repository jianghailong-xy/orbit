package io.orbitd.android.cards

import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.text.TextLayoutResult
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.cards.*
import io.orbitd.android.ui.OrbitTheme
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp")
class EvidenceReceiptCardTest {
    @get:Rule(order = 0) val host = object : ExternalResource() {
        override fun before() {
            val app = RuntimeEnvironment.getApplication()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app, ComponentActivity::class.java))
        }
    }
    @get:Rule(order = 1) val compose = createComposeRule()

    private fun show(content: @androidx.compose.runtime.Composable () -> Unit) {
        compose.setContent { OrbitTheme(darkTheme = false) { Column { content() } } }
        compose.waitForIdle()
    }

    private fun shows(tag: String, words: String, substring: Boolean = false) =
        compose.onAllNodes(hasText(words, substring = substring) and hasAnyAncestor(hasTestTag(tag)), useUnmergedTree = true)
            .fetchSemanticsNodes().isNotEmpty()

    private fun receiptCard(source: JsonObject): InteractionCard {
        val task = source.text("taskId") ?: "t1"
        val rev = source.text("evidenceRevision") ?: "1"
        return InteractionCard("receipt:EVIDENCE:$task:$rev", CardFamily.EVIDENCE, EvidenceDecisionReceipt.heading(source),
            source, "s", objectId = task, binding = rev, status = "Recorded")
    }

    @Test fun agentConfirmReceiptFoldsLongNoteLikeIosAndOmitsRawFields() {
        val note = "Verified commit 1d9b54f71e against all six acceptance criteria."
        val card = receiptCard(buildJsonObject {
            put("taskId", JsonPrimitive("t1"))
            put("title", JsonPrimitive("Reclaim failed task sessions when superseded, settled, deleted, or handled by creator"))
            put("evidenceRevision", JsonPrimitive("1"))
            put("decision", JsonPrimitive("CONFIRM"))
            put("decidedAt", JsonPrimitive("2026-12-06T17:43:39.243Z"))
            put("decidedByType", JsonPrimitive("AGENT"))
            put("note", JsonPrimitive(note))
        })

        show { EvidenceReceiptCard(card) }

        assertTrue(shows(card.key, "An agent recorded a decision"))
        assertTrue(shows(card.key, "Reclaim failed task sessions", substring = true))
        assertTrue(shows(card.key, "Confirm done · rev 1 · ", substring = true))
        assertTrue(shows(card.key, "Show the note"))
        assertFalse("note is folded by default", shows(card.key, note, substring = true))
        assertFalse("no raw JSON labels", shows(card.key, "Decided By Type"))
        assertFalse("no raw enum value", shows(card.key, "CONFIRM"))
        assertFalse("no generic From Orbit subtitle", shows(card.key, "From Orbit"))
        assertFalse("no generic Recorded status", shows(card.key, "Recorded"))

        compose.onNodeWithTag("${card.key}:note-toggle", useUnmergedTree = true).performClick()
        compose.waitForIdle()

        assertTrue(shows(card.key, "Hide the note"))
        assertTrue(shows(card.key, "Note: $note"))

        compose.onNodeWithTag("${card.key}:note-toggle", useUnmergedTree = true).performClick()
        compose.waitForIdle()

        assertTrue(shows(card.key, "Show the note"))
        assertFalse("note folds back", shows(card.key, note, substring = true))
    }

    @Test fun ownerSendBackReceiptUsesReasonToggleAndNoToggleWhenNoteAbsent() {
        val sentBack = receiptCard(buildJsonObject {
            put("taskId", JsonPrimitive("t2"))
            put("title", JsonPrimitive("P4.3 keyboard windows"))
            put("evidenceRevision", JsonPrimitive("2"))
            put("decision", JsonPrimitive("SEND_BACK"))
            put("decidedAt", JsonPrimitive("2026-11-02T07:00:00.000Z"))
            put("decidedByType", JsonPrimitive("USER"))
            put("note", JsonPrimitive("Firefox is missing."))
        })
        val bare = receiptCard(buildJsonObject {
            put("taskId", JsonPrimitive("t3"))
            put("title", JsonPrimitive("Clean confirm"))
            put("evidenceRevision", JsonPrimitive("3"))
            put("decision", JsonPrimitive("CONFIRM"))
            put("decidedAt", JsonPrimitive("2026-11-02T07:00:00.000Z"))
            put("decidedByType", JsonPrimitive("USER"))
        })

        show {
            EvidenceReceiptCard(sentBack)
            EvidenceReceiptCard(bare)
        }

        assertTrue(shows(sentBack.key, "Decision recorded"))
        assertTrue(shows(sentBack.key, "Send back · rev 2 · ", substring = true))
        assertTrue(shows(sentBack.key, "Show the reason"))
        assertFalse(shows(sentBack.key, "Firefox is missing.", substring = true))

        compose.onNodeWithTag("${sentBack.key}:note-toggle", useUnmergedTree = true).performClick()
        compose.waitForIdle()
        assertTrue(shows(sentBack.key, "Hide the reason"))
        assertTrue(shows(sentBack.key, "Reason: Firefox is missing."))

        assertTrue(shows(bare.key, "Decision recorded"))
        assertTrue(shows(bare.key, "Confirm done · rev 3 · ", substring = true))
        assertTrue("no note toggle when note is absent",
            compose.onAllNodes(hasTestTag("${bare.key}:note-toggle"), useUnmergedTree = true).fetchSemanticsNodes().isEmpty())
    }

    /** Native graphics: the default ones do not measure words, and no title would ever wrap. */
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    @Test fun titlesThatDifferOnlyAtTheEndAreDrawnWhole() {
        val card = receiptCard(buildJsonObject {
            put("taskId", JsonPrimitive("t4"))
            put("title", JsonPrimitive("Merge main again, keep both ledger entries, and renumber the machine move migration past 2375"))
            put("evidenceRevision", JsonPrimitive("1"))
            put("decision", JsonPrimitive("CONFIRM"))
            put("decidedAt", JsonPrimitive("2026-12-22T20:08:00.000Z"))
            put("decidedByType", JsonPrimitive("AGENT"))
        })

        show { EvidenceReceiptCard(card) }

        val layouts = mutableListOf<TextLayoutResult>()
        compose.onNodeWithTag("${card.key}:title", useUnmergedTree = true)
            .performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layouts) }
        val title = layouts.single()
        assertTrue("a long title wraps", title.lineCount > 1)
        assertFalse("and is not cut", title.isLineEllipsized(title.lineCount - 1))
    }

    private fun record(n: Int, decision: String = "CONFIRM", by: String = "AGENT") = receiptCard(buildJsonObject {
        put("taskId", JsonPrimitive("t$n"))
        put("title", JsonPrimitive("Task number $n"))
        put("evidenceRevision", JsonPrimitive("1"))
        put("decision", JsonPrimitive(decision))
        put("decidedAt", JsonPrimitive("2026-12-2${n}T05:02:00.000Z"))
        put("decidedByType", JsonPrimitive(by))
        put("note", JsonPrimitive("Note $n"))
    })

    @Test fun recordsInARowAreOneCardWhoseRowsOpenInPlace() {
        val run = listOf(record(1), record(2), record(3, "SEND_BACK"))
        assertEquals(listOf(run), DecisionRecords.runs(run))
        show { DecisionRecordsCard(run) }

        val card = "records:${run.first().key}"
        assertTrue(shows(card, "An agent recorded 3 decisions"))
        assertTrue(shows(card, " · 2 confirmed · 1 sent back", substring = true))
        assertFalse(shows(card, "Note: Note 2"))
        compose.onNodeWithTag(run[1].key, useUnmergedTree = true).performClick()
        compose.waitForIdle()
        assertTrue(shows(card, "Note: Note 2"))
        assertFalse("only the row pressed opens", shows(card, "Note: Note 1"))
    }

    @Test fun aLongRunShowsItsLatestFourUntilAsked() {
        val run = (1..6).map { record(it, if (it == 1) "SEND_BACK" else "CONFIRM") }
        show { DecisionRecordsCard(run) }

        val card = "records:${run.first().key}"
        assertFalse(shows(card, "Task number 2"))
        assertTrue(shows(card, "Task number 3"))
        assertTrue("a send-back folded away is still named", shows(card, "Show 2 earlier · 1 sent back"))
        compose.onNodeWithTag("$card:earlier", useUnmergedTree = true).performClick()
        compose.waitForIdle()
        assertTrue(shows(card, "Task number 1"))
    }

    @Test fun aPersonsDecisionAndOneOnItsOwnKeepTheirOwnCards() {
        val mixed = listOf(record(1), record(2), record(3, by = "USER"), record(4))
        assertEquals(listOf(mixed.take(2), listOf(mixed[2]), listOf(mixed[3])), DecisionRecords.runs(mixed))
    }
}

package io.orbitd.android.cards

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.cards.ScheduledRunCards
import io.orbitd.android.core.cards.transcriptCards
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.OrbitLinks
import io.orbitd.android.reader.TranscriptRowView
import io.orbitd.android.reader.transcriptRows
import io.orbitd.android.ui.OrbitTheme
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

private val EN = OrbitL10n(UiLanguage.EN)

/**
 * A scheduled run's opening turn as the card the reader draws (docs/mocks/scheduled-run-opening-card; web
 * `ScheduledRunCard.test.tsx`): folded, the head and its Run chip, the title, what the person asked, the raised facts with the
 * newest three keys and the rest counted, the prompt folded, the footnote — and Show details opening every fold with each key's
 * day; the turn the agent was handed verbatim one disclosure away; the schedule's page a link away only when the card names it.
 * The row is the card alone, never the reader's bubble; a turn without the payload keeps the bubble it had.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp")
class ScheduledRunCardViewTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    private val text = "<scheduled-run>\n  Run 17 of \"EU-TTP readiness check, 18:00 daily\", planned 18:00 (Asia/Singapore), started 18:00.\n" +
        "  The person asked: \"Create scheduled tasks separately for US_TTP, EU_TTP, and SG\"\n</scheduled-run>\nCheck EU-TTP's app_id=55 rows and report."

    private fun payload(
        scheduleId: String? = "019a0000-0000-7000-8000-000000000010",
        trigger: String = "SCHEDULED",
        firing: Boolean = false,
        keys: Int = 4,
        reportedMore: Int = 1,
        note: Boolean = true,
    ) = buildJsonObject {
        if (scheduleId != null) put("scheduleId", scheduleId) else put("scheduleId", JsonNull)
        put("runNumber", 17)
        put("title", "EU-TTP readiness check, 18:00 daily")
        put("trigger", trigger)
        put("plannedLocal", "18:00 Asia/Singapore")
        put("intent", "Create scheduled tasks separately for US_TTP, EU_TTP, and SG")
        putJsonObject("lastRun") { put("state", "NO_CHANGE"); put("date", "2026-09-27") }
        // The block lists the keys oldest first; the folded card names the newest — the array's end.
        putJsonArray("reported") { (1..keys).forEach { n -> addJsonObject {
            val day = 13 + n
            put("key", "olap-ready:euttp:app55:202609$day")
            if (n > 1) put("firstReported", "2026-09-$day") else put("firstReported", JsonNull) } } }
        put("reportedMore", reportedMore)
        if (note) put("note", "Reading from the source at 18:01 SGT.") else put("note", JsonNull)
        put("accessLevel", "OPEN_PR")
        if (firing) putJsonObject("firing") {
            put("condition", "the queue holds more than 10 waiting"); put("reading", "12 waiting"); put("held", "3 days")
        } else put("firing", JsonNull)
        put("prompt", "Check EU-TTP's app_id=55 rows and report.")
    }

    private fun echo(card: JsonObject? = payload(), words: String = text) =
        RunEvent("user", 9, buildJsonObject { put("text", words); card?.let { put("scheduledRun", it) } }, "turn-scheduled")

    private fun show(dark: Boolean = false, content: @Composable () -> Unit) {
        compose.runOnUiThread { compose.activity.setContent {
            OrbitTheme(darkTheme = dark) { Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                Column(Modifier.padding(16.dp)) { content() }
            } }
        } }
        compose.waitForIdle()
    }

    private fun showCard(card: JsonObject = payload(), opened: MutableList<String> = mutableListOf(), dark: Boolean = false) {
        val event = echo(card)
        show(dark) { TranscriptCardView(transcriptCards(event).single(), { opened += it }, event) }
    }

    @Test fun theFoldedCardSaysWhichRunWhatWasAskedAndWhatCarriesOver() {
        showCard()
        compose.onNodeWithTag("turn-scheduled-run", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Scheduled run started", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Run 17", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("EU-TTP readiness check, 18:00 daily", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Asked: “Create scheduled tasks separately for US_TTP, EU_TTP, and SG”", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Last run", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("No change · Sep 27", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Already reported", useUnmergedTree = true).assertIsDisplayed()
        // The newest three, the oldest counted with the block's own remainder: 4 listed, 1 more → +2.
        compose.onNodeWithText("olap-ready:euttp:app55:20260917", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("olap-ready:euttp:app55:20260916", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("olap-ready:euttp:app55:20260915", useUnmergedTree = true).assertIsDisplayed()
        compose.onAllNodesWithText("olap-ready:euttp:app55:20260914", useUnmergedTree = true).assertCountEquals(0)
        compose.onNodeWithText("+2 more", useUnmergedTree = true).assertIsDisplayed()
        // Folded, no key names its day yet.
        compose.onAllNodesWithText("Sep 16", useUnmergedTree = true).assertCountEquals(0)
        compose.onNodeWithText("Note", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Prompt", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Run 17 · planned 18:00 Asia/Singapore", useUnmergedTree = true, substring = true).assertIsDisplayed()
        compose.onNodeWithText("Show details", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Open the scheduled task ↗", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Show what the agent was handed", useUnmergedTree = true).assertIsDisplayed()
        // The turn itself is one disclosure away, not on the card.
        compose.onAllNodesWithText("The person asked:", substring = true, useUnmergedTree = true).assertCountEquals(0)
    }

    @Test fun showDetailsOpensEveryFoldWithEachKeysFirstReportedDay() {
        showCard()
        compose.onNodeWithText("Show details", useUnmergedTree = true).performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Hide details", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("olap-ready:euttp:app55:20260914", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("baseline", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Sep 17", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Sep 16", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Sep 15", useUnmergedTree = true).assertIsDisplayed()
        // Open, the listed keys are all named; only the block's own remainder is counted.
        compose.onNodeWithText("+1 more", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Hide details", useUnmergedTree = true).performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Show details", useUnmergedTree = true).assertIsDisplayed()
        compose.onAllNodesWithText("olap-ready:euttp:app55:20260914", useUnmergedTree = true).assertCountEquals(0)
    }

    @Test fun theTurnTheAgentWasHandedStaysVerbatimOneDisclosureAway() {
        val note = "\nAdditional delivery context."
        val event = RunEvent("user", 9, buildJsonObject {
            put("text", text + note)
            put("controlPlaneNote", note)
            put("scheduledRun", payload())
        })
        show { TranscriptCardView(transcriptCards(event).single(), {}, event) }
        compose.onNodeWithText("Show what the agent was handed", useUnmergedTree = true).performClick()
        compose.waitForIdle()
        compose.onNodeWithText(text + note, useUnmergedTree = true).assertIsDisplayed()
    }

    @Test fun theSchedulesPageIsALinkAwayOnlyWhenTheCardNamesIt() {
        val opened = mutableListOf<String>()
        showCard(opened = opened)
        compose.onNodeWithText("Open the scheduled task ↗", useUnmergedTree = true).performClick()
        compose.waitForIdle()
        val route = OrbitLinks.parse(opened.single())
        assertEquals(Destination.SCHEDULED, route?.destination)
        assertEquals("019a0000-0000-7000-8000-000000000010", route?.id)
        showCard(payload(scheduleId = null))
        compose.onAllNodesWithText("Open the scheduled task ↗", useUnmergedTree = true).assertCountEquals(0)
    }

    @Test fun aConditionRunSaysWhatFiredItFirst() {
        showCard(payload(trigger = "CONDITION", firing = true))
        compose.onNodeWithText("Condition run started", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Fired because", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("the queue holds more than 10 waiting · 12 waiting, held 3 days", useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText("Run 17 · fired 18:00 Asia/Singapore", useUnmergedTree = true, substring = true).assertIsDisplayed()
    }

    @Test fun theRowIsTheCardAloneAndATurnWithoutThePayloadKeepsItsBubble() {
        val rows = transcriptRows(listOf(echo(), RunEvent("user", 10, buildJsonObject {
            put("text", "Deploy the fix when the check passes.") }, "turn-own")))
        show { rows.forEach { row -> TranscriptRowView(row, { error("no full read") }, null, {}) } }
        val card = hasAnyAncestor(hasTestTag("event:9"))
        compose.onAllNodes(hasTestTag("turn-scheduled-run") and card, useUnmergedTree = true).assertCountEquals(1)
        listOf("You", "Copy message").forEach { word ->
            compose.onAllNodes(hasText(word) and card, useUnmergedTree = true).assertCountEquals(0)
        }
        // The block's protocol sentences are not drawn as a message either.
        compose.onAllNodes(hasText("<scheduled-run>", substring = true) and card, useUnmergedTree = true).assertCountEquals(0)
        val own = hasAnyAncestor(hasTestTag("event:10"))
        compose.onAllNodes(hasTestTag("user-bubble") and own, useUnmergedTree = true).assertCountEquals(1)
        compose.onAllNodes(hasText("Deploy the fix when the check passes.") and own, useUnmergedTree = true).assertCountEquals(1)
    }

    @Test fun theCardReadsInLightAndInDark() {
        for (dark in listOf(false, true)) {
            showCard(dark = dark)
            compose.onNodeWithTag("turn-scheduled-run", useUnmergedTree = true).assertIsDisplayed()
            compose.onNodeWithText("Scheduled run started", useUnmergedTree = true).assertIsDisplayed()
            compose.onNodeWithText("No change · Sep 27", useUnmergedTree = true).assertIsDisplayed()
            compose.onNodeWithText("Show details", useUnmergedTree = true).assertIsDisplayed()
        }
    }

    @Test fun aFirstRunAndNothingReportedSaySo() {
        showCard(buildJsonObject {
            payload(keys = 0, reportedMore = 0, note = false).forEach { (k, v) -> if (k != "lastRun") put(k, v) }
            put("lastRun", JsonNull)
        })
        compose.onNodeWithText(EN.t(ScheduledRunCards.firstRun), useUnmergedTree = true).assertIsDisplayed()
        compose.onNodeWithText(EN.t(ScheduledRunCards.nothingReported), useUnmergedTree = true).assertIsDisplayed()
        compose.onAllNodesWithText(EN.t(ScheduledRunCards.note), useUnmergedTree = true).assertCountEquals(0)
    }
}

package io.orbitd.android.cards

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.cards.*
import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The owner's exception card as the conversation draws it (A08-17; iOS `OwnerItemCardView`): what has to happen next first, who is on
 * it, each door with its line and in its weight, Review only beside its merge card, the owner's own ending with the draft it keeps, the
 * pause, and a card whose item went. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h891dp")
class ExceptionCardViewTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val pressed = mutableListOf<Pair<CardVerb, CardInput>>()
    private val opened = mutableListOf<String>()
    private val reviewed = mutableListOf<String>()
    private val key = "item:01a0bb0b-b3fb-744c-b9a6-2fd68b4420b4"

    private fun row(kind: String, actions: List<String>, promotionId: String? = null, taskId: String? = "t1", sessionId: String? = "s9",
        requiredAction: String? = null, handledBy: List<String> = emptyList(), facts: JsonElement = JsonNull, fuseEpisodeId: String? = null,
        reason: String = "ESCALATED", primaryAction: String? = null, landingSessionId: String? = null, integrationJobId: String? = null,
        lease: JsonElement = JsonNull, title: String = "A landing stopped reporting", handledByState: String = "OPEN") = buildJsonObject {
        put("itemId", "01a0bb0b-b3fb-744c-b9a6-2fd68b4420b4"); put("kind", kind); put("title", title)
        put("detailLine", "no report since 18:35"); put("assignee", "OWNER"); put("assigneeReason", reason)
        put("waitingSince", "2026-09-19T19:01:41.497Z"); put("escalatedAt", if (reason == "ESCALATED") "2026-09-19T21:02:23.903Z" else null)
        put("taskId", taskId); put("sessionId", sessionId); put("promotionId", promotionId); put("fuseEpisodeId", fuseEpisodeId)
        put("landingSessionId", landingSessionId); put("integrationJobId", integrationJobId)
        putJsonObject("delivery") { put("state", "NOT_REQUIRED"); put("sessionId", JsonNull); put("at", JsonNull) }
        putJsonArray("actions") { actions.forEach { add(it) } }
        requiredAction?.let { put("requiredAction", it) }
        primaryAction?.let { put("primaryAction", it) }
        if (handledBy.isNotEmpty()) putJsonArray("handledBy") { handledBy.forEach { addJsonObject { put("taskId", "01a0bb0b-b3fb-744c-b9a6-2fd68b4420f0"); put("title", it); put("state", handledByState) } } }
        put("question", JsonNull); put("facts", facts); put("lease", lease)
    }
    private fun card(row: JsonObject) = CardCatalog.project("s1", "p1", mapOf("project" to buildJsonObject { put("id", "p1") },
        "openItems" to buildJsonObject { putJsonArray("needsYou") { add(row) }; putJsonArray("withCoordinator") {} })).single()

    private fun show(card: InteractionCard, mergeCard: String? = null, main: String = "main") {
        compose.runOnUiThread { compose.activity.setContent { MaterialTheme { Column(Modifier.verticalScroll(rememberScrollState())) {
            ExceptionCard(card, fresh = true, result = CardActionState(), mergeCard = mergeCard, open = { opened += it }, discuss = null,
                review = { reviewed += it }, main = main) { verb, input -> pressed += verb to input }
        } } } }
        compose.waitForIdle()
    }
    private fun top(tag: String) = compose.onNodeWithTag(tag, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot.top

    private val lease = buildJsonObject { put("jobKind", "LAND_TASK"); put("progressProtocol", "v2"); put("pushReported", false)
        put("generation", 2); put("runner", "workstation-gpu"); put("phase", "REBASE"); put("claimGeneration", 1); put("round", 1)
        put("checkCount", 3); put("lastReportAt", "2026-09-19T18:35:00Z") }

    @Test fun itOpensWithWhatHasToHappenNextThenTheDoorsEachWithItsLine() {
        show(card(row("LANDING_LEASE_EXPIRED", listOf("ABANDON", "REVIEW"), promotionId = "pr1", integrationJobId = "j-1", lease = lease,
            requiredAction = "Abandon this landing, or wait for the runner to come back.", handledBy = listOf("Fix the branch"), handledByState = "DONE")), mergeCard = "pr1")
        // Its repair has ended, so the card is the plain one: no Fixing tag, no one linked line.
        compose.onNodeWithTag("$key:fixing-tag", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithTag("$key:fixing", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithTag("$key:title", useUnmergedTree = true).assertTextEquals("Escalated to you")
        compose.onNodeWithTag("$key:required", useUnmergedTree = true).assertTextEquals("Abandon this landing, or wait for the runner to come back.")
        compose.onNodeWithTag("$key:handled-by", useUnmergedTree = true).assertTextEquals("The coordinator is fixing this in Fix the branch.")
        assertTrue("what has to happen next comes first", top("$key:required") < top("$key:handled-by"))
        assertTrue(top("$key:handled-by") < top("$key:ABANDON")); assertTrue(top("$key:ABANDON") < top("$key:REVIEW"))
        compose.onNodeWithTag("$key:REVIEW:consequence", useUnmergedTree = true).assertTextEquals("Open the current merge card.")
        compose.onNodeWithTag("$key:MARK_HANDLED:consequence", useUnmergedTree = true).assertTextEquals(ExceptionCards.markHandledConsequence)
        assertTrue("the ending comes last", top("$key:REVIEW") < top("$key:MARK_HANDLED"))
        assertTrue("the doors come before the facts", top("$key:MARK_HANDLED") < top("$key:fact:Landing"))
        compose.onNodeWithTag("$key:owner", useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("$key:REVIEW").performClick()
        assertEquals(listOf("pr1"), reviewed)
    }

    /** Board card-ui-polish ① (iOS `fixingBlock`/`quietRow`, web `ItemCard`): while a repair task is live the card wears the blue
     * Fixing tag, says "Being fixed in <task ↗>" once — the title opening the task — with "In progress · nothing for you to do unless it
     * fails." under it, in place of the server's sentence and the handled-by line, and every door is a quiet link with no line, in one
     * row with the owner's ending, under the facts. The Into row names the branch, not its ref. */
    @Test fun aLiveRepairIsOneLinkedLineAndQuietDoors() {
        val into = Wire.json.parseToJsonElement("""{"task":null,"targetRef":"refs/heads/main","targetSha":"928ed7e0000","files":[],"nothingLanded":true,
            "check":null,"branchUnchanged":false,"errorCode":null,"failure":null}""")
        show(card(row("LANDING_LEASE_EXPIRED", listOf("ABANDON", "OPEN_TASK_SESSION"), integrationJobId = "j-1",
            requiredAction = "Abandon this landing, or wait for the runner to come back.", handledBy = listOf("Fix the branch"), facts = into)))
        compose.onNodeWithTag("$key:fixing-tag", useUnmergedTree = true).assertTextEquals(ExceptionCards.fixingTag)
        compose.onNodeWithTag("$key:being-fixed", useUnmergedTree = true).assertTextEquals("Being fixed in Fix the branch ↗")
        compose.onNodeWithTag("$key:nothing-for-you", useUnmergedTree = true).assertTextEquals(ExceptionCards.fixingNothingForYou)
        compose.onNodeWithTag("$key:required", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithTag("$key:handled-by", useUnmergedTree = true).assertDoesNotExist()
        compose.onAllNodes(hasTestTag("$key:ABANDON:consequence") or hasTestTag("$key:OPEN_TASK_SESSION:consequence")
            or hasTestTag("$key:MARK_HANDLED:consequence"), useUnmergedTree = true).assertCountEquals(0)
        listOf("ABANDON", "OPEN_TASK_SESSION", "MARK_HANDLED").forEach {
            compose.onNode(hasTestTag("$key:$it") and hasAnyAncestor(hasTestTag("$key:quiet")), useUnmergedTree = true).assertExists()
        }
        assertTrue("the quiet row waits under the facts", top("$key:fact:Into") < top("$key:quiet"))
        compose.onNode(hasText("main at 928ed7e · nothing landed") and hasAnyAncestor(hasTestTag("$key:fact:Into")), useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("$key:being-fixed", useUnmergedTree = true)
            .performFirstLinkClick({ (it.item as? androidx.compose.ui.text.LinkAnnotation.Clickable)?.tag == "orbit-task:01a0bb0b-b3fb-744c-b9a6-2fd68b4420f0" })
        compose.waitForIdle()
        assertEquals(listOf("orbit-task:01a0bb0b-b3fb-744c-b9a6-2fd68b4420f0"), opened)
        compose.onNodeWithTag("$key:ABANDON").performClick()
        assertEquals(listOf(CardVerb.ABANDON), pressed.map { it.first })
    }

    @Test fun reviewIsDrawnOnlyWhereTheMergeCardIs() {
        show(card(row("LANDING_LEASE_EXPIRED", listOf("ABANDON", "REVIEW"), promotionId = "pr1", integrationJobId = "j-1")), mergeCard = null)
        compose.onNodeWithTag("$key:ABANDON").assertExists()
        compose.onNodeWithTag("$key:REVIEW").assertDoesNotExist()
        compose.onNodeWithTag("$key:REVIEW:consequence", useUnmergedTree = true).assertDoesNotExist()
    }

    /** X-E5 (§4.6, board v4 06): the heading is how long the runner has been silent, Abandon is the lead in its solid weight, Open
     * landing follows it, and both lines say what they do — J12's push verdict under Abandon. */
    @Test fun theXe5CardAllowsAbandon() {
        show(card(row("LANDING_LEASE_EXPIRED", listOf("ABANDON", "OPEN_LANDING"), taskId = "t1", sessionId = null, primaryAction = "ABANDON",
            landingSessionId = "L1", integrationJobId = "j-1", lease = lease, title = "A landing stopped reporting",
            requiredAction = "The runner stopped reporting; abandon this landing, or wait for the runner to come back.")))
        compose.onNodeWithTag("$key:heading", useUnmergedTree = true).assertTextEquals("Now yours — no report from the runner for 147m")
        compose.onNodeWithTag("$key:ABANDON").assertTextEquals("Abandon")
        compose.onNodeWithTag("$key:ABANDON:consequence", useUnmergedTree = true)
            .assertTextEquals("Ends this attempt. Nothing was pushed, and nothing is queued again.")
        compose.onNodeWithTag("$key:OPEN_LANDING").assertDoesNotExist()
        compose.onNodeWithTag("$key:ABANDON").performClick()
        assertEquals(listOf(CardVerb.ABANDON), pressed.map { it.first })
        // The lease block draws the claim, not the item's sentence; the footer says the wait alone.
        compose.onNodeWithTag("$key:fact:Landing", useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("$key:owner", useUnmergedTree = true).assertExists()
        assertTrue("Mark as handled closes X-E5 too", compose.onAllNodesWithTag("$key:MARK_HANDLED", useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty())
    }

    @Test fun theOwnersEndingKeepsItsDraftAndWaitsForAReason() {
        show(card(row("LANDING_LEASE_EXPIRED", listOf("ABANDON"), integrationJobId = "j-1")))
        compose.onNodeWithTag("$key:MARK_HANDLED").performScrollTo().performClick()
        compose.onNodeWithText(ExceptionCards.markHandledTitle).assertExists()
        compose.onNodeWithText(ExceptionCards.markHandledBody).assertExists()
        compose.onNodeWithTag("$key:mark-handled-confirm").assertIsNotEnabled()
        compose.onNodeWithTag("$key:reason").performTextInput("landed by hand")
        compose.onNodeWithTag("$key:mark-handled-confirm").assertIsEnabled()
        compose.onNodeWithTag("$key:mark-handled-back").performScrollTo().performClick()
        compose.onNodeWithTag("$key:mark-handled-panel").assertDoesNotExist()
        compose.onNodeWithTag("$key:MARK_HANDLED").performScrollTo().performClick()
        compose.onNodeWithTag("$key:reason").assertTextContains("landed by hand")
        compose.onNodeWithTag("$key:reason").performTextReplacement("x".repeat(2_100))
        compose.waitForIdle()
        val held = compose.onNodeWithTag("$key:reason").fetchSemanticsNode().config[SemanticsProperties.EditableText].text
        assertEquals("the field stops where the door does", 2_000, held.length)
        compose.onNodeWithTag("$key:mark-handled-confirm").performScrollTo().performClick()
        assertEquals(CardVerb.MARK_HANDLED, pressed.single().first)
        assertEquals(2_000, pressed.single().second.text.length)
    }

    @Test fun aPauseIsItsOwnCardWithOneDoor() {
        show(card(row("FUSE_PAUSED", listOf("RESUME"), taskId = null, sessionId = null, fuseEpisodeId = "ep1", reason = "DEFAULT")))
        compose.onNodeWithTag("$key:title", useUnmergedTree = true).assertTextEquals("Paused")
        compose.onNodeWithTag("$key:RESUME:consequence", useUnmergedTree = true).assertTextEquals("The coordinator resumes and held work can continue.")
        compose.onNodeWithTag("$key:MARK_HANDLED").assertDoesNotExist()
        compose.onNodeWithTag("$key:RESUME").performClick()
        assertEquals(listOf(CardVerb.RESUME), pressed.map { it.first })
    }

    /** §10.7: work that reached main without the owner's confirmation is theirs from birth — its own kind word heads the card, its
     * §10.7 title is the first line, Accept leads and sends the owner's door, and nothing closes it by hand. */
    @Test fun workThatLandedWithoutYourConfirmationIsAcceptedFromItsCard() {
        show(card(row("LANDED_WITHOUT_CONFIRMATION", listOf("ACCEPT", "OPEN_TASK_SESSION"), reason = "DEFAULT", primaryAction = "ACCEPT",
            title = "Reached main without your confirmation: Fix the login redirect",
            requiredAction = "This work reached main without your confirmation — accept it, or use Chat about this to have the coordinator file a task that reverts it.")))
        compose.onNodeWithTag("$key:title", useUnmergedTree = true).assertTextEquals("Landed without your confirmation")
        compose.onNodeWithTag("$key:heading", useUnmergedTree = true).assertTextEquals("Reached main without your confirmation: Fix the login redirect")
        compose.onNodeWithTag("$key:ACCEPT").assertTextEquals("Accept")
        compose.onNodeWithTag("$key:ACCEPT:consequence", useUnmergedTree = true).assertTextEquals("You accept the work as it landed, and this item closes.")
        assertTrue("Accept leads", top("$key:ACCEPT") < top("$key:OPEN_TASK_SESSION"))
        compose.onNodeWithTag("$key:MARK_HANDLED").assertDoesNotExist()
        compose.onNodeWithTag("$key:handling").assertDoesNotExist()
        compose.onNodeWithTag("$key:ACCEPT").performClick()
        assertEquals(listOf(CardVerb.ACCEPT), pressed.map { it.first })
    }

    @Test fun aCardWhoseItemWentSaysSoAndOffersNothing() {
        show(SessionCardsModel.stale(card(row("LANDING_LEASE_EXPIRED", listOf("ABANDON"), integrationJobId = "j-1"))))
        compose.onNodeWithTag("$key:gone", useUnmergedTree = true).assertTextEquals(ExceptionCards.gone)
        compose.onNodeWithTag("$key:ABANDON").assertDoesNotExist()
        compose.onNodeWithTag("$key:next").assertDoesNotExist()
    }
}

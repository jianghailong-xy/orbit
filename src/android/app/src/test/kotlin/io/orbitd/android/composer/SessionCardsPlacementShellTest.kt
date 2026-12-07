package io.orbitd.android.composer

import androidx.compose.ui.test.*
import io.orbitd.android.core.net.ApiResponse
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.*
import org.junit.Test

/**
 * Decision and request cards align with iOS `TranscriptRows`:
 * - Historical records (like the project-start `Decision recorded` receipt) render at their own timestamp — inline after the row at or
 *   before that instant, or at the head of the window above `loadOlder` when older than every loaded row — never piled at the bottom under
 *   Recap.
 * - No legacy "Decisions and requests" heading or "Check status" button renders in the transcript.
 */
class SessionCardsPlacementShellTest : ComposerShellTest() {
    private val projectId = "35StartReceiptProject1"
    private val confirmedAt = "2026-10-08T17:14:00Z"

    private fun seedCoordinatorStanding() {
        ComposerShell.session = mapOf(
            "projectId" to JsonPrimitive(projectId),
            "createdAt" to JsonPrimitive("2026-10-08T16:00:00Z"),
            "recapText" to JsonPrimitive("Baseline fix landed; standing by."),
            "recapAt" to JsonPrimitive("2026-10-08T23:12:00Z"),
        )
        fun ok(json: String) = { ApiResponse(200, json.encodeToByteArray()) }
        ComposerShell.answers["GET projects/$projectId"] = ok(
            """{"id":"$projectId","title":"Policy governed","status":"OPEN","startedAt":"$confirmedAt",
                "acceptanceCriteriaItems":[{"ordinal":1,"text":"Merge check passes"}],"_count":{"tasks":2}}""",
        )
        ComposerShell.answers["GET projects/$projectId/acceptance/confirmation"] = ok(
            """{"state":"CONFIRMED","confirmed":true,"currentVersion":{"digest":"seal1234567890ab","material":["Merge check passes"]},
                "confirmation":{"confirmedAt":"$confirmedAt","confirmedBy":"USER","criteriaDigest":"seal1234567890ab",
                    "criteriaMaterial":["Merge check passes"],"wordingRecorded":true,
                    "criteria":[{"ordinal":1,"key":"c1","text":"Merge check passes"}],
                    "startedWith":{"settings":{"line":"PROJECT_BRANCH","projectBranchName":"project/demo","maxConcurrentTasks":3,"mergeCheckCommand":"npm test"},
                        "differsFromRequest":[]}}}""",
        )
        ComposerShell.answers["GET projects/$projectId/acceptance/criteria-decisions"] = ok("""{"pending":[],"settled":[]}""")
        ComposerShell.answers["GET projects/$projectId/open-items"] = ok("""{"needsYou":[],"withCoordinator":[],"closedQuestions":[]}""")
        ComposerShell.answers["GET projects/$projectId/promotions/current"] = ok("null")
        ComposerShell.answers["GET projects/$projectId/promotions/merged"] = ok("[]")
    }

    @Test fun startReceiptRendersInlineAtItsMomentAboveLaterMessagesAndWithoutLegacyHeading() {
        seedCoordinatorStanding()
        ComposerShell.events = listOf(
            ComposerShell.obj("""{"type":"user","seq":1,"turnId":"t-1","ts":"2026-10-08T17:00:00Z","payload":{"text":"Start the project"}}"""),
            ComposerShell.obj("""{"type":"assistant","seq":2,"turnId":"t-1","ts":"2026-10-08T17:10:00Z","payload":{"text":"Plan ready."}}"""),
            ComposerShell.obj("""{"type":"assistant","seq":3,"turnId":"t-2","ts":"2026-10-08T23:10:00Z","payload":{"text":"Standing by for the next Orbit notification."}}"""),
        )
        signIn()
        openSession()
        val receiptKey = "receipt:ACCEPTANCE:$projectId:$confirmedAt"
        await { has(hasTestTag(receiptKey), unmerged = true) && shows("Standing by for the next Orbit notification.") }

        assertFalse("no legacy Decisions and requests heading", shows("Decisions and requests"))
        assertFalse("no legacy Check status button", shows("Check status"))
        assertFalse("start receipt is not in tail interaction-cards",
            has(hasTestTag(receiptKey) and hasAnyAncestor(hasTestTag("interaction-cards")), unmerged = true))

        val receiptBounds = compose.onNodeWithTag(receiptKey, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val planBounds = compose.onNodeWithText("Plan ready.", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val laterBounds = compose.onNodeWithText("Standing by for the next Orbit notification.", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        assertTrue("start receipt sits after 17:10 message ($planBounds vs $receiptBounds)", receiptBounds.top > planBounds.top)
        assertTrue("start receipt sits before 23:10 message ($receiptBounds vs $laterBounds)", receiptBounds.bottom <= laterBounds.top + 1f)
    }

    @Test fun startReceiptOlderThanLoadedWindowLeadsAtHeadAboveOlderSpinner() {
        seedCoordinatorStanding()
        ComposerShell.answers["GET sessions/${ComposerShell.SESSION}/events/page"] = {
            ApiResponse(
                200,
                """{"events":[{"type":"assistant","seq":50,"turnId":"t-50","ts":"2026-10-08T23:10:00Z",
                    "payload":{"text":"Standing by for the next Orbit notification."}}],"hasOlder":true,"oldestSeq":50,"newestSeq":50}""".encodeToByteArray(),
            )
        }
        signIn()
        openSession()
        val receiptKey = "receipt:ACCEPTANCE:$projectId:$confirmedAt"
        await { has(hasTestTag("head-decision-cards"), unmerged = true) && has(hasTestTag(receiptKey), unmerged = true) }

        assertTrue("start receipt sits in head-decision-cards",
            has(hasTestTag(receiptKey) and hasAnyAncestor(hasTestTag("head-decision-cards")), unmerged = true))
        assertFalse("start receipt is not in tail interaction-cards",
            has(hasTestTag(receiptKey) and hasAnyAncestor(hasTestTag("interaction-cards")), unmerged = true))
        assertFalse("no legacy Decisions and requests heading", shows("Decisions and requests"))
        assertFalse("no legacy Check status button", shows("Check status"))
    }
}

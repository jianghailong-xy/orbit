package io.orbitd.android.reader

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.cards.LandingFixCardView
import io.orbitd.android.core.cards.CardFamily
import io.orbitd.android.core.cards.InteractionCard
import io.orbitd.android.core.landing.*
import io.orbitd.android.ui.OrbitTheme
import java.time.Instant
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Compose UI tests for Landings Window `CandidateReceiptCard` (§11.4, mockups
 * `03-live-inspection-and-receipt.png` and `04-failure-routing-and-escalation.png`) and upgraded
 * `LandingFixCardView` with `AGENT_CHECK` failure screenshots (§11.3).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h1600dp")
class CandidateLandingsAndFixCardTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val now = Instant.parse("2026-12-07T14:20:00Z")

    @Test fun completedReceiptShowsSmartCatchUpMixedStepsEvidenceThumbnailsAndIntentionallySkipped() {
        val candidate = ProjectLandingCandidate(
            id = "cand-done",
            projectId = "proj-1",
            landingId = "land-1",
            landingSessionId = "sess-land-1",
            policyRevision = 2,
            upstreamRef = "refs/heads/main",
            sourceTaskIds = listOf("t1", "t2", "t3", "t4"),
            candidateTreeSha = "5e5bfca00000",
            landedSha = "3f1c2a900000",
            state = LandingCandidateStates.LANDED,
            catchUpFromId = "cand-prev",
            catchUpAttempt = 1,
            policySessionId = "sess-pol-1",
            gateVerdict = "PASS",
            gateSummary = "All checks clean across desktop & mobile.",
            createdAt = "2026-12-07T14:10:00Z",
            settledAt = "2026-12-07T14:12:14Z",
            plan = ProjectLandingPlan(
                id = "plan-1",
                candidateId = "cand-done",
                riskLevel = "LOW",
                rationale = "14 files changed in src/web/ and docs/.",
                explicitlySkipped = listOf(
                    ExplicitlySkippedCheck("Full Postgres / API suite (~75m)", "no files touched in src/apiserver/ or prisma/."),
                ),
                steps = listOf(
                    ProjectLandingPlanStep(
                        id = "st1",
                        kind = LandingPlanStepKinds.SHELL,
                        name = "Web typecheck & affected vitest",
                        status = LandingPlanStepStatuses.PASSED,
                        startedAt = "2026-12-07T14:10:05Z",
                        finishedAt = "2026-12-07T14:10:39Z",
                    ),
                    ProjectLandingPlanStep(
                        id = "st2",
                        kind = LandingPlanStepKinds.AGENT_CHECK,
                        name = "Browser visual check · Settings & Start Card",
                        status = LandingPlanStepStatuses.PASSED,
                        verifierSessionId = "sess-ver-1",
                        summary = "Verified desktop & mobile layouts; zero clipping or console errors.",
                        evidenceFileIds = listOf("settings-desktop.png", "start-card-compact.png"),
                        startedAt = "2026-12-07T14:10:40Z",
                        finishedAt = "2026-12-07T14:11:59Z",
                    ),
                ),
            ),
        )

        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        CandidateReceiptCard(candidate = candidate, now = now)
                    }
                }
            }
        }
        compose.waitForIdle()

        val tag = "candidate-receipt:cand-done"
        compose.onNodeWithTag("$tag:title").assertTextEquals("✓ Landed into main · 4 tasks")
        compose.onNodeWithTag("$tag:status").assertTextEquals("Gate Passed")
        compose.onNodeWithTag("$tag:catchup").assertExists()
        compose.onNodeWithTag("$tag:step:st1:kind").assertTextEquals("SHELL")
        compose.onNodeWithTag("$tag:step:st2:kind").assertTextEquals("AGENT")
        compose.onNodeWithTag("$tag:evidence:0:id").assertTextEquals("settings-desktop.png")
        compose.onNodeWithTag("$tag:evidence:1:id").assertTextEquals("start-card-compact.p")
        compose.onNodeWithTag("$tag:skipped:0").assertTextContains("Full Postgres / API suite (~75m)", substring = true)
        compose.onNodeWithTag("$tag:tree-seal").assertTextEquals("✓ verified tree 5e5bfca == landed tree 5e5bfca")
    }

    @Test fun highRiskApprovalAndSingleTaskFailureCardsRenderMockup04Details() {
        var approved = false
        val opened = mutableListOf<String>()

        val highRisk = ProjectLandingCandidate(
            id = "cand-hr",
            projectId = "proj-1",
            policyRevision = 3,
            upstreamRef = "refs/heads/main",
            sourceTaskIds = listOf("t1", "t2", "t3"),
            candidateTreeSha = "c91f44e00000",
            state = LandingCandidateStates.AWAITING_OWNER,
            policySessionId = "sess-pol-hr",
            gateVerdict = "PASS",
            pullRequest = Json.parseToJsonElement("""{"number":418,"state":"GREEN"}""").jsonObject,
            plan = ProjectLandingPlan(
                id = "plan-hr",
                candidateId = "cand-hr",
                riskLevel = "HIGH",
                rationale = "Diff adds prisma/migrations/2140_landing_policy. Escalated to migration dry-run and full Postgres suite.",
                wikiSourcesUsed = listOf(WikiSourceUsed("w-mig", "Migrations can break distant pg specs", verified = true)),
                steps = listOf(
                    ProjectLandingPlanStep(id = "m1", kind = "SHELL", name = "Migration dry-run & schema check", status = "PASSED"),
                    ProjectLandingPlanStep(id = "m2", kind = "AGENT_CHECK", name = "Schema & lock-safety diff review", status = "PASSED", summary = "No table-rewrite locks."),
                ),
            ),
        )

        val failed = ProjectLandingCandidate(
            id = "cand-fail",
            projectId = "proj-1",
            policyRevision = 3,
            upstreamRef = "refs/heads/main",
            sourceTaskIds = listOf("t1"),
            candidateTreeSha = "8c4e10b00000",
            state = LandingCandidateStates.FAILED,
            failureCode = "AGENT_CHECK_FAILED",
            plan = ProjectLandingPlan(
                id = "plan-fail",
                candidateId = "cand-fail",
                riskLevel = "LOW",
                rationale = "Frontend diff",
                steps = listOf(
                    ProjectLandingPlanStep(id = "f1", kind = "SHELL", name = "Web typecheck", status = "PASSED"),
                    ProjectLandingPlanStep(
                        id = "f2",
                        kind = "AGENT_CHECK",
                        name = "Browser visual check · Mobile 375px",
                        status = "FAILED",
                        summary = "Horizontal overflow on policy box (+28px) in LandingPolicyCard.",
                        evidenceFileIds = listOf("mobile-375px-overflow.png"),
                    ),
                ),
            ),
        )

        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        CandidateReceiptCard(
                            candidate = highRisk,
                            onApprove = { approved = true; null },
                            onDecline = { null },
                            now = now,
                        )
                        CandidateReceiptCard(
                            candidate = failed,
                            onOpenSession = { opened += it },
                            routedTaskTitle = "Web Settings & Start UI",
                            routedSessionId = "sess-author-1",
                            routedRound = 1,
                            now = now,
                        )
                    }
                }
            }
        }
        compose.waitForIdle()

        // High-risk approval card
        compose.onNodeWithTag("candidate-receipt:cand-hr:status").assertTextEquals("High-risk diff")
        compose.onNodeWithTag("candidate-receipt:cand-hr:wiki-trap").assertTextEquals("Wiki trap matched")
        compose.onNodeWithTag("candidate-receipt:cand-hr:step:github").assertExists()
        compose.onNodeWithTag("candidate-receipt:cand-hr:approve").performScrollTo().performClick()
        compose.waitForIdle()
        assertTrue(approved)

        // Single-task failure routing card
        compose.onNodeWithTag("candidate-receipt:cand-fail:status").performScrollTo().assertTextEquals("Fixing in author session")
        compose.onNodeWithTag("candidate-receipt:cand-fail:routed").performScrollTo().assertExists()
        compose.onNodeWithTag("candidate-receipt:cand-fail:open-task-session").performScrollTo().performClick()
        assertEquals("sess-author-1", opened.last())
    }

    @Test fun upgradedLandingFixCardDisplaysAgentCheckFailureAndScreenshotEvidence() {
        val fixTurnText = """
            Orbit could not land your work for "Web Settings & Start UI" into main (candidate 35Cand001).

            Failing runtime verifier check(s):
            - Browser visual check · Mobile 375px (FAILED): Horizontal overflow on policy box (+28px) in LandingPolicyCard.

            Copied verifier evidence attached to this turn (readable via file_fetch):
            - mobile-375px-overflow.png — Annotated failing element attached to fix turn (image/png, fileId: 35ShotId1, step: Browser visual check · Mobile 375px)

            Nothing was merged. main is unchanged.

            Fix it on your own branch, in this checkout:
            1. Address the failure above and verify your fix locally.
            2. Commit your fix, then end your turn.

            Orbit will automatically stage your new commit and create the next landing candidate generation. Do not push main.
            If this is not yours to fix, end your turn without committing and say why; the project coordinator will take over.
            The full record: landing 35LandSess1.
        """.trimIndent()
        val card = InteractionCard(
            key = "landing-fix:1",
            family = CardFamily.EXCEPTION,
            title = "Landing fix",
            source = buildJsonObject { put("text", fixTurnText) },
            sessionId = "sess-author",
            objectId = "1",
            binding = "b1",
        )

        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        LandingFixCardView(card, event = null, open = {})
                    }
                }
            }
        }
        compose.waitForIdle()

        compose.onNodeWithTag("landing-fix:1:kind").assertTextEquals("Agent check failed")
        compose.onNodeWithTag("landing-fix:1:agent-check:0").assertExists()
        compose.onNodeWithTag("landing-fix:1:evidence:0:name").assertTextEquals("mobile-375px-overflow.png")
    }
}

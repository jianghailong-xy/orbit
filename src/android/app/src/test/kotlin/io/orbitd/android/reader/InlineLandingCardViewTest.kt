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
import io.orbitd.android.cards.LandingApprovalRevealCard
import io.orbitd.android.core.landing.*
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.ui.OrbitTheme
import java.time.Instant
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Compose UI & logic tests for the inline Live Landing Card in Coordinator Chat (§11.3, mockup
 * `05-coordinator-chat-inline-landing.png`): in-flight 5-stage progress strip, Policy Agent
 * Turn 1/Turn 2 notes with `Transcript ›`, live `SHELL`/`AGENT` rows (`Log ›`/`Watch ›`),
 * inline `Not now` / `Merge into main`, and auto-collapsed settled receipt.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h1400dp")
class InlineLandingCardViewTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val now = Instant.parse("2026-12-07T14:15:00Z")

    private fun sampleSteps(allPassed: Boolean = false) = listOf(
        ProjectLandingPlanStep(
            id = "s1",
            kind = LandingPlanStepKinds.SHELL,
            name = "Web typecheck & affected vitest",
            spec = InspectionStepSpec(kind = "SHELL", command = "tsc --noEmit && vitest run"),
            status = LandingPlanStepStatuses.PASSED,
            startedAt = "2026-12-07T14:12:00Z",
            finishedAt = "2026-12-07T14:12:34Z",
        ),
        ProjectLandingPlanStep(
            id = "s2",
            kind = LandingPlanStepKinds.SHELL,
            name = "English copy check",
            spec = InspectionStepSpec(kind = "SHELL", command = "vitest run copyLanguage.test.ts"),
            status = LandingPlanStepStatuses.PASSED,
            startedAt = "2026-12-07T14:12:34Z",
            finishedAt = "2026-12-07T14:12:37Z",
        ),
        ProjectLandingPlanStep(
            id = "s3",
            kind = LandingPlanStepKinds.AGENT_CHECK,
            name = "Browser visual check · Settings & Start Card",
            status = if (allPassed) LandingPlanStepStatuses.PASSED else LandingPlanStepStatuses.RUNNING,
            verifierSessionId = "sess-verifier-1",
            evidenceFileIds = listOf("shot-1", "shot-2"),
            summary = if (allPassed) "Verified desktop & mobile layouts; zero console errors." else null,
            startedAt = "2026-12-07T14:12:38Z",
            finishedAt = if (allPassed) "2026-12-07T14:13:57Z" else null,
        ),
    )

    private fun sampleCandidate(state: String, allPassed: Boolean = false, verdict: String? = null, gateSummary: String? = null) =
        ProjectLandingCandidate(
            id = "cand-ui-1",
            projectId = "proj-1",
            landingId = "land-1",
            landingSessionId = "sess-land-1",
            policyRevision = 2,
            upstreamRef = "refs/heads/main",
            sourceTaskIds = listOf("t1", "t2", "t3", "t4"),
            candidateTreeSha = "5e5bfca99999",
            landedSha = if (state == LandingCandidateStates.LANDED) "3f1c2a988888" else null,
            state = state,
            policySessionId = "sess-policy-1",
            gateVerdict = verdict,
            gateSummary = gateSummary,
            createdAt = "2026-12-07T14:12:00Z",
            settledAt = if (state == LandingCandidateStates.LANDED) "2026-12-07T14:14:14Z" else null,
            plan = ProjectLandingPlan(
                id = "plan-1",
                candidateId = "cand-ui-1",
                riskLevel = "LOW",
                rationale = "14 files in src/web/ & docs/. Static diff clean; skipped 75m Postgres suite.",
                explicitlySkipped = listOf(ExplicitlySkippedCheck("Postgres suite", "no server files touched")),
                steps = sampleSteps(allPassed),
            ),
        )

    @Test fun sandboxedShellStepsCarryTheSandboxBadgeAndASandboxFailureSaysSo() {
        val steps = listOf(
            sampleSteps()[0],
            sampleSteps()[1].copy(spec = InspectionStepSpec(kind = "SHELL", command = "npm test", sandbox = ShellStepSandboxSpec())),
            sampleSteps()[1].copy(
                id = "s4",
                name = "Integration tests",
                status = LandingPlanStepStatuses.FAILED,
                summary = "SANDBOX_PROVISION_FAILED: the sandbox was not running after 25m0s (last PROVISIONING)",
                spec = InspectionStepSpec(
                    kind = "SHELL",
                    command = "npm run test:integration",
                    sandbox = ShellStepSandboxSpec(image = "ghcr.io/acme/ci-node:22-bookworm", cpu = 2.0),
                ),
            ),
        )
        val base = sampleCandidate(LandingCandidateStates.FAILED)
        val candidate = base.copy(failureCode = "STEP_SANDBOX_FAILED", plan = base.plan!!.copy(steps = steps))

        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        InlineLandingCandidateCard(candidate = candidate, onOpenSession = {}, now = now)
                    }
                }
            }
        }
        compose.waitForIdle()

        val tag = "inline-landing:cand-ui-1"
        compose.onNodeWithTag("$tag:title").assertTextEquals("✕ Landing blocked · Sandbox couldn't run a check")
        compose.onNodeWithTag("$tag:steps:s1:sandbox").assertDoesNotExist()
        compose.onNodeWithTag("$tag:steps:s2:sandbox").assertTextEquals("Sandbox")
        compose.onNodeWithTag("$tag:steps:s4:sandbox").assertTextEquals("Sandbox · ci-node:22-bookworm · 2 CPU")
        assertEquals("0.5 CPU", LandingCandidateCopy.sandboxCpu(0.5))
        assertEquals("Landing blocked · CHECK_FAILED", LandingCandidateCopy.blockedTitle("CHECK_FAILED", "Failed"))
    }

    @Test fun inFlightCardShowsFiveStageStripTurn1PlanLiveStepsAndCancel() {
        val opened = mutableListOf<String>()
        var cancelled = false
        val candidate = sampleCandidate(LandingCandidateStates.VERIFYING)

        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        InlineLandingCandidateCard(
                            candidate = candidate,
                            onOpenSession = { opened += it },
                            onCancel = { cancelled = true; null },
                            now = now,
                        )
                    }
                }
            }
        }
        compose.waitForIdle()

        val tag = "inline-landing:cand-ui-1"
        compose.onNodeWithTag("$tag:live").assertExists()
        compose.onNodeWithTag("$tag:title").assertTextContains("Landing into main · 4 tasks batched", substring = true)
        compose.onNodeWithTag("$tag:stages:prepare").assertTextEquals("✓ Prepare")
        compose.onNodeWithTag("$tag:stages:plan").assertTextEquals("✓ Plan")
        compose.onNodeWithTag("$tag:stages:verify").assertTextEquals("↻ Verify 2/3")
        compose.onNodeWithTag("$tag:stages:judge").assertTextEquals("○ Judge")
        compose.onNodeWithTag("$tag:stages:land").assertTextEquals("○ Land")

        // Policy Agent Turn 1 + Transcript ›
        compose.onNodeWithTag("$tag:policy-agent:transcript").performClick()
        assertEquals("sess-policy-1", opened.last())

        compose.onNodeWithTag("$tag:steps:s1:kind").assertTextEquals("SHELL")
        compose.onNodeWithTag("$tag:steps:s1:action").assertDoesNotExist()
        compose.onNodeWithTag("$tag:open-landings").assertDoesNotExist()

        compose.onNodeWithTag("$tag:steps:s3:kind").assertTextEquals("AGENT")
        compose.onNodeWithTag("$tag:steps:s3:action").assertTextEquals("Watch ›").performClick()
        assertEquals("sess-verifier-1", opened.last())

        // Cancel landing
        compose.onNodeWithTag("$tag:cancel").performClick()
        compose.waitForIdle()
        assertTrue(cancelled)
    }

    @Test fun awaitingOwnerCardShowsTurn2SignOffAndInlineNotNowAndMergeButtons() {
        var approved = false
        var declined = false
        val candidate = sampleCandidate(
            state = LandingCandidateStates.AWAITING_OWNER,
            allPassed = true,
            verdict = "PASS",
            gateSummary = "Reviewed all 3 receipts on 5e5bfca: 48/48 vitest assertions ran, 2 visual screenshots confirmed clean.",
        )

        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        InlineLandingCandidateCard(
                            candidate = candidate,
                            onApprove = { approved = true; null },
                            onDecline = { declined = true; null },
                            now = now,
                        )
                    }
                }
            }
        }
        compose.waitForIdle()

        val tag = "inline-landing:cand-ui-1"
        compose.onNodeWithTag("$tag:approval").assertExists()
        compose.onNodeWithTag("$tag:stages:judge").assertTextEquals("✓ Judge PASS")
        compose.onNodeWithTag("$tag:stages:land").assertTextEquals("↻ Approve")
        compose.onNodeWithTag("$tag:policy-agent:verdict").assertTextEquals("Verdict: PASS")
        compose.onNodeWithTag("$tag:verified-tree").assertTextEquals("✓ verified tree 5e5bfca")

        compose.onNodeWithTag("$tag:decline").assertTextEquals("Not now").performClick()
        compose.waitForIdle()
        assertTrue(declined)

        compose.onNodeWithTag("$tag:approve").assertTextEquals("Merge into main").performClick()
        compose.waitForIdle()
        assertTrue(approved)
    }

    @Test fun awaitingOwnerCardHidesMergeWhenOwnerActionsMergeIsFalse() {
        val refused = sampleCandidate(state = LandingCandidateStates.AWAITING_OWNER, allPassed = true, verdict = "NEEDS_OWNER")
            .copy(ownerActions = LandingCandidateOwnerActions(merge = false, decline = true, clearInjection = false))

        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        InlineLandingCandidateCard(candidate = refused, onApprove = { null }, onDecline = { null }, now = now)
                    }
                }
            }
        }
        compose.waitForIdle()

        val tag = "inline-landing:cand-ui-1"
        compose.onNodeWithTag("$tag:decline").assertTextEquals("Not now")
        compose.onNodeWithTag("$tag:approve").assertDoesNotExist()
    }

    @Test fun ownerActionsDecodeAndAMissingFieldKeepsMerge() {
        val withField = ProjectLandingCandidate.decode(buildJsonObject {
            put("id", "c1")
            put("state", LandingCandidateStates.AWAITING_OWNER)
            put("ownerActions", buildJsonObject { put("merge", false); put("decline", true); put("clearInjection", true) })
        })!!
        assertEquals(LandingCandidateOwnerActions(merge = false, decline = true, clearInjection = true), withField.ownerActions)
        assertFalse(withField.ownerMayMerge)

        val olderServer = ProjectLandingCandidate.decode(buildJsonObject {
            put("id", "c2")
            put("state", LandingCandidateStates.AWAITING_OWNER)
        })!!
        assertNull(olderServer.ownerActions)
        assertTrue(olderServer.ownerMayMerge)
    }

    @Test fun settledLandedCardCollapsesCompactlyAndExpandsInPlace() {
        val candidate = sampleCandidate(
            state = LandingCandidateStates.LANDED,
            allPassed = true,
            verdict = "PASS",
            gateSummary = "All receipts verified.",
        )

        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        InlineLandingCandidateCard(candidate = candidate, now = now)
                    }
                }
            }
        }
        compose.waitForIdle()

        val tag = "inline-landing:cand-ui-1"
        compose.onNodeWithTag("$tag:settled").assertExists()
        compose.onNodeWithTag("$tag:title").assertTextContains("Landed into main · 3f1c2a9 · 4 tasks", substring = true)
        compose.onNodeWithTag("$tag:tree-seal").assertTextEquals("✓ verified tree 5e5bfca == landed tree 5e5bfca")
        compose.onNodeWithTag("$tag:steps").assertDoesNotExist()

        // Expand reveals step receipts and Turn 2 sign-off
        compose.onNodeWithTag("$tag:expand").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("$tag:steps").assertExists()
        compose.onNodeWithTag("$tag:turn2").assertExists()
    }

    @Test fun parseReceiptReadsSubmitCandidateToolResponse() {
        val receipt = InlineLandingCalls.parseReceipt(
            """{"projectId":"proj-99","candidateId":"cand-99","landingId":"land-99","landingSessionId":"sess-99","upstreamRef":"refs/heads/main","policyRevision":4,"state":"PREPARING","sourceTaskIds":["t1","t2"]}""",
        )!!
        assertEquals("proj-99", receipt.projectId)
        assertEquals("cand-99", receipt.candidateId)
        assertEquals("sess-99", receipt.landingSessionId)
        assertEquals("main", receipt.targetBranch)
        assertEquals(2, receipt.taskCount)
    }

    @Test fun inlineToolRowFollowsSmartCatchUpLineageToActiveDescendant() {
        val c1 = sampleCandidate(LandingCandidateStates.SUPERSEDED).copy(id = "cand-old")
        val c2 = sampleCandidate(LandingCandidateStates.VERIFYING).copy(
            id = "cand-child",
            catchUpFromId = "cand-old",
            catchUpAttempt = 1,
        )
        val callEvent = RunEvent(
            "tool_use",
            10L,
            buildJsonObject {
                put("id", "toolu_1")
                put("name", "mcp__orbit__landing_submit_candidate")
                putJsonArray("taskIds") { }
            },
        )
        val resultEvent = RunEvent(
            "tool_result",
            11L,
            buildJsonObject {
                put("toolUseId", "toolu_1")
                put("content", """{"projectId":"proj-1","candidateId":"cand-old","state":"PREPARING","upstreamRef":"refs/heads/main"}""")
            },
        )
        val row = TranscriptRow(callEvent, result = resultEvent)
        val host = LandingCandidateHost(
            candidates = mapOf(c1.id to c1, c2.id to c2),
            lineageByAncestor = mapOf(c1.id to c2),
            activeCandidate = c2,
            projectId = "proj-1",
        )

        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    androidx.compose.runtime.CompositionLocalProvider(LocalLandingCandidates provides host) {
                        Column(Modifier.verticalScroll(rememberScrollState())) {
                            InlineLandingToolRowView(row = row, highlighted = false, open = {})
                        }
                    }
                }
            }
        }
        compose.waitForIdle()

        // Displays descendant C2 (with its Smart Catch-Up banner) instead of freezing on superseded C1.
        compose.onNodeWithTag("inline-landing:cand-child:live").assertExists()
        compose.onNodeWithTag("inline-landing:cand-child:catchup").assertExists()
        compose.onNodeWithTag("inline-landing:cand-old:live").assertDoesNotExist()
    }

    @Test fun sessionCardsLandingApprovalRevealCardTriggersRevealOnTap() {
        var revealed = false
        val awaiting = sampleCandidate(
            state = LandingCandidateStates.AWAITING_OWNER,
            allPassed = true,
            verdict = "PASS",
            gateSummary = "All checks passed.",
        )

        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    LandingApprovalRevealCard(candidate = awaiting, onReveal = { revealed = true })
                }
            }
        }
        compose.waitForIdle()

        val tag = "landing-approval:cand-ui-1"
        compose.onNodeWithTag("$tag:title", useUnmergedTree = true).assertTextEquals("Ready to merge into main · 4 tasks")
        compose.onNodeWithTag("$tag:review", useUnmergedTree = true).assertTextEquals("Review ›")
        compose.onNodeWithTag(tag).performClick()
        compose.waitForIdle()
        assertTrue(revealed)
    }
}

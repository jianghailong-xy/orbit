package io.orbitd.android.reader

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.runtime.key
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.cards.LandingApprovalRevealCard
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.landing.*
import io.orbitd.android.i18n.LocalOrbitL10n
import androidx.compose.runtime.CompositionLocalProvider
import io.orbitd.android.core.net.NetworkException
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.ui.OrbitTheme
import java.time.Instant
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Compose UI & logic tests for the inline Live Landing Card in Coordinator Chat (§11.3, mockup
 * `05-coordinator-chat-inline-landing.png`): in-flight 5-stage progress strip, Policy Agent
 * Turn 1/Turn 2 notes with `Transcript ›`, live `SHELL`/`AGENT` rows (`Log ›`/`Watch ›`),
 * inline `Decline…` / `Merge into main`, and auto-collapsed settled receipt.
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

    @Test fun aLongLineOfAShellChecksOutputStaysWholeAndKeepsItsWidthOutOfView() {
        val base = sampleCandidate(LandingCandidateStates.VERIFYING)
        val ended = sampleSteps()[0].copy(integrationJobId = "job-1")
        val candidate = base.copy(plan = base.plan!!.copy(steps = listOf(ended)))
        val words = listOf("alpha", "bravo", "charlie", "delta", "echo")
        val text = "x".repeat(300) + "\n" + (0 until 60).joinToString("\n") { words[it % 5] } + "\n" + "y".repeat(100_000) + "\nlast\n"
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    InlineLandingCandidateCard(candidate = candidate, now = now, compact = true,
                        readLog = { _, _, _ -> LandingLogPage(listOf(LandingLogEntry(seq = 0, text = text))) })
                }
            }
        }
        val output = "inline-landing:cand-ui-1:steps:s1:output"
        compose.onNodeWithTag("inline-landing:cand-ui-1:details").performClick()
        compose.onNodeWithTag("inline-landing:cand-ui-1:steps:s1:toggle", useUnmergedTree = true).performScrollTo().performClick()
        compose.waitUntil(5_000) { compose.onAllNodesWithText("last").fetchSemanticsNodes().isNotEmpty() }
        val screen = compose.activity.resources.displayMetrics.widthPixels
        fun width() = compose.onNodeWithTag(output).fetchSemanticsNode().size.width
        assertTrue("the output does not scroll sideways", width() > screen)
        compose.onNodeWithTag(output).performScrollToIndex(20)
        compose.waitForIdle()
        assertTrue("the width went with the long lines", width() > screen)
        compose.onNodeWithTag(output).performScrollToIndex(0)
        compose.waitForIdle()
        val layouts = mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
        compose.onAllNodesWithTag("$output:line", useUnmergedTree = true)[0]
            .performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult) { it(layouts) }
        assertEquals("a long line wrapped", 1, layouts.single().lineCount)
    }

    @Test fun aShellCheckOpensInDetailsOnItsCommandAndWhatItPrinted() {
        val base = sampleCandidate(LandingCandidateStates.VERIFYING)
        val running = sampleSteps()[0].copy(status = LandingPlanStepStatuses.RUNNING, finishedAt = null, integrationJobId = "job-1")
        val candidate = base.copy(plan = base.plan!!.copy(steps = listOf(running)))
        val asked = mutableListOf<Triple<String, String, String?>>()
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    InlineLandingCandidateCard(candidate = candidate, now = now, compact = true, readLog = { session, job, cursor ->
                        asked += Triple(session, job, cursor)
                        if (cursor == null) LandingLogPage(listOf(LandingLogEntry(seq = 0, text = "==> web\n")), "c1")
                        else LandingLogPage(listOf(LandingLogEntry(seq = 1, text = "\u001B[32mok\u001B[0m\n")))
                    })
                }
            }
        }
        compose.onNodeWithTag("inline-landing:cand-ui-1:details").performClick()
        compose.onNodeWithTag("inline-landing:cand-ui-1:steps:s1:output", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithTag("inline-landing:cand-ui-1:steps:s1:toggle", useUnmergedTree = true).performScrollTo().performClick()
        compose.waitUntil(5_000) { asked.size >= 2 }
        compose.onNodeWithTag("inline-landing:cand-ui-1:steps:s1:output").assertExists()
        compose.onNodeWithText("==> web").assertExists()
        compose.onNodeWithText("ok").assertExists()
        compose.onNodeWithText("Live").assertExists()
        assertEquals(listOf(Triple("sess-land-1", "job-1", null), Triple("sess-land-1", "job-1", "c1")), asked.take(2))
    }

    @Test fun thePolicyAgentCanBeWatchedWhileItWritesThePlan() {
        val candidate = sampleCandidate(LandingCandidateStates.PLANNING).copy(plan = null)
        var opened: String? = null
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    InlineLandingCandidateCard(candidate = candidate, onOpenSession = { opened = it }, now = now)
                }
            }
        }
        compose.onNodeWithTag("inline-landing:cand-ui-1:policy-agent:transcript").assertTextEquals("Watch ›").performClick()
        assertEquals("sess-policy-1", opened)
    }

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
        compose.onNodeWithTag("$tag:title").assertTextEquals("↻ Landing into main")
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

    @Test fun awaitingOwnerCardShowsTurn2SignOffAndInlineDeclineAndMergeButtons() {
        var approved = false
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
                            onDecline = { _, _, _ -> null },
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

        compose.onNodeWithText("Not now").assertDoesNotExist()
        compose.onNodeWithTag("$tag:steps:shell").assertExists()
        compose.onNodeWithTag("$tag:steps:s1").assertDoesNotExist()
        compose.onNodeWithTag("$tag:decline").assertTextEquals("Decline…").assertIsEnabled()
        // The device Compose test exercises the dialog and its text input.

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
                        InlineLandingCandidateCard(candidate = refused, onApprove = { null }, onDecline = { _, _, _ -> null }, now = now)
                    }
                }
            }
        }
        compose.waitForIdle()

        val tag = "inline-landing:cand-ui-1"
        compose.onNodeWithTag("$tag:decline").assertTextEquals("Decline…")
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
        compose.onNodeWithTag("$tag:title").assertTextEquals("✓ Landed into main · 3f1c2a9")
        compose.onNodeWithTag("$tag:summary").assertTextContains("4 tasks · ", substring = true)
        compose.onNodeWithTag("$tag:tree-seal").assertTextEquals("✓ verified tree 5e5bfca == landed tree 5e5bfca")
        compose.onNodeWithTag("$tag:steps").assertDoesNotExist()

        // Expand reveals step receipts and Turn 2 sign-off
        compose.onNodeWithTag("$tag:expand").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("$tag:steps").assertExists()
        compose.onNodeWithTag("$tag:turn2").assertExists()
    }

    // ── A check the verifier left without a result (board docs/mocks/landing-card-needs-owner-native step 1) ──────────────

    private val macNote = "Couldn't run: this verifier has no Mac to reach (the step needs os:darwin), so the menu bar was never " +
        "opened. Nothing on macOS was checked; a person or a Mac verifier has to run it."

    private fun noResultCandidate(state: String, holder: String? = null, status: String = LandingPlanStepStatuses.NEEDS_OWNER) =
        sampleCandidate(state).let { base ->
            base.copy(
                reviewHolder = holder,
                plan = base.plan!!.copy(steps = sampleSteps().take(2) + ProjectLandingPlanStep(
                    id = "mac",
                    kind = LandingPlanStepKinds.AGENT_CHECK,
                    name = "Check the menu bar sync badge on macOS",
                    status = status,
                    verifierSessionId = "sess-verifier-mac",
                    summary = macNote,
                    evidenceFileIds = listOf("note-1", "note-2"),
                    startedAt = "2026-12-07T14:12:38Z",
                    finishedAt = "2026-12-07T14:16:48Z",
                )),
            )
        }

    private fun picture(name: String): LandingEvidencePicture {
        val bitmap = android.graphics.Bitmap.createBitmap(4, 4, android.graphics.Bitmap.Config.ARGB_8888)
        val png = java.io.ByteArrayOutputStream().also { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        return LandingEvidencePicture(bitmap.asImageBitmap(), name, "image/png", png)
    }

    /** Every file loads as a picture, so a row that is missing was left out by the card, not by the loader. */
    private val everyFileAPicture: suspend (String) -> LandingEvidencePicture? = { picture("$it.png") }

    private fun show(candidate: ProjectLandingCandidate, hasCoordinator: Boolean, load: (suspend (String) -> LandingEvidencePicture?)? = everyFileAPicture) {
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    // Each frame its own composition: a note opened in one case is not carried into the next.
                    key(candidate, hasCoordinator, load) {
                        Column(Modifier.verticalScroll(rememberScrollState())) {
                            InlineLandingCandidateCard(candidate = candidate, now = now, hasCoordinator = hasCoordinator, loadEvidence = load)
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private val row = "inline-landing:cand-ui-1:steps:mac"

    private fun assertHandedOver(line: String) {
        compose.onNodeWithTag("$row:mark").assertTextEquals("◇")
        compose.onNodeWithTag("$row:no-result").assertTextEquals(line)
        compose.onNodeWithTag("$row:needs-decision").assertDoesNotExist()
        compose.onNodeWithTag("$row:sub").assertDoesNotExist()
        // The note is folded behind "Verifier's note ⌄" and opens in place.
        compose.onNodeWithTag("$row:verifier-note:body").assertDoesNotExist()
        compose.onNodeWithTag("$row:verifier-note").assertTextEquals("Verifier's note ⌄").performScrollTo().performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("$row:verifier-note:body").assertTextEquals(macNote)
        compose.onNodeWithTag("$row:verifier-note").assertTextEquals("Verifier's note ⌃")
        // Its two files are the verifier's notes, not evidence for the owner: no row.
        compose.onNodeWithTag("inline-landing:cand-ui-1:evidence").assertDoesNotExist()
    }

    private fun assertOwnerDecides() {
        compose.onNodeWithTag("$row:mark").assertTextEquals("◆")
        compose.onNodeWithTag("$row:needs-decision").assertTextEquals("Needs a decision")
        compose.onNodeWithTag("$row:sub").assertTextEquals(macNote)
        compose.onNodeWithTag("$row:no-result").assertDoesNotExist()
        compose.onNodeWithTag("$row:verifier-note").assertDoesNotExist()
    }

    @Test fun verifyingWithACoordinatorReadsNoResultYetWithTheNoteFolded() {
        for (status in listOf(LandingPlanStepStatuses.NEEDS_OWNER, LandingPlanStepStatuses.INCONCLUSIVE)) {
            show(noResultCandidate(LandingCandidateStates.VERIFYING, status = status), hasCoordinator = true)
            assertHandedOver("No result from the verifier yet")
        }
    }

    @Test fun anAwaitingReviewTheCoordinatorHoldsSaysTheCoordinatorIsHandlingIt() {
        show(noResultCandidate(LandingCandidateStates.AWAITING_OWNER, LandingReviewHolders.COORDINATOR), hasCoordinator = true)
        compose.onNodeWithTag("inline-landing:cand-ui-1:approval").assertExists()
        assertHandedOver("No result from the verifier · the coordinator is handling it")
    }

    @Test fun theOwnerHoldingItOrNoCoordinatorGetsTheAmberMarkThePillAndTheWholeNote() {
        show(noResultCandidate(LandingCandidateStates.AWAITING_OWNER, LandingReviewHolders.OWNER), hasCoordinator = true)
        assertOwnerDecides()
        show(noResultCandidate(LandingCandidateStates.VERIFYING, status = LandingPlanStepStatuses.INCONCLUSIVE), hasCoordinator = false)
        assertOwnerDecides()
        // The owner's to decide: its files are evidence again.
        compose.onNodeWithTag("inline-landing:cand-ui-1:evidence:mac").assertExists()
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
        compose.onNodeWithTag("inline-landing:cand-child:compact").assertExists()
        compose.onNodeWithTag("inline-landing:cand-child:catchup", useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("inline-landing:cand-old:compact").assertDoesNotExist()
    }

    // The conversation's card is compact in every state; its details open in a sheet (board landing-card-compact-popup).

    private fun showCompact(
        candidate: ProjectLandingCandidate,
        opened: MutableList<String> = mutableListOf(),
        onApprove: (suspend (ProjectLandingCandidate) -> String?)? = null,
        onCancel: (suspend (ProjectLandingCandidate) -> String?)? = null,
        review: LandingReviewContext = LandingReviewContext(),
        callLabel: Boolean = true,
        load: (suspend (String) -> LandingEvidencePicture?)? = null,
    ) {
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        InlineLandingCandidateCard(
                            candidate = candidate,
                            callLabel = callLabel,
                            onOpenSession = { opened += it },
                            onApprove = onApprove,
                            onDecline = { _, _, _ -> null },
                            onCancel = onCancel,
                            now = now,
                            compact = true,
                            loadEvidence = load,
                            review = review,
                        )
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    @Test fun compactChatCardNamesTheRunningCheckAndKeepsTheRowsInItsDetailsSheet() {
        val opened = mutableListOf<String>()
        showCompact(sampleCandidate(LandingCandidateStates.VERIFYING), opened, onCancel = { null })
        val tag = "inline-landing:cand-ui-1"
        compose.onNodeWithTag("$tag:compact").assertExists()
        compose.onNodeWithTag("$tag:title", useUnmergedTree = true).assertTextEquals("↻ Landing into main")
        compose.onNodeWithTag("$tag:stages:verify", useUnmergedTree = true).assertTextEquals("↻ Verify 2/3")
        compose.onNodeWithTag("$tag:line", useUnmergedTree = true).assertTextEquals("Browser visual check · Settings & Start Card · 2m 22s")
        compose.onNodeWithTag("$tag:cancel").assertExists()
        compose.onNodeWithTag("$tag:steps:s1:kind").assertDoesNotExist()
        compose.onNodeWithTag("$tag:policy-agent").assertDoesNotExist()

        compose.onNodeWithTag("$tag:details").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("$tag:details-sheet").assertExists()
        compose.onNodeWithTag("$tag:steps:s1:kind").assertTextEquals("SHELL")
        compose.onNodeWithTag("$tag:policy-agent").assertExists()
        // A session link in the sheet opens the session and closes the sheet.
        compose.onNodeWithTag("$tag:steps:s3:action").assertTextEquals("Watch ›").performClick()
        compose.waitForIdle()
        assertEquals("sess-verifier-1", opened.last())
        compose.onNodeWithTag("$tag:details-sheet").assertDoesNotExist()
    }

    // The conversation's card shows the screenshot rows itself, below the summary (board landing-card-screenshots).

    private val card = "inline-landing:cand-ui-1"
    private val rows = "$card:compact-evidence"
    private val longConclusion = "The Save button is cut off at the right edge. ".repeat(12).trim()

    /** One check with three screenshots, on a landing in [state]. */
    private fun shotCandidate(state: String, files: List<String> = listOf("shot-1", "shot-2", "shot-3")) =
        sampleCandidate(state, allPassed = true).let { base ->
            base.copy(plan = base.plan!!.copy(steps = base.plan!!.steps.dropLast(1) +
                base.plan!!.steps.last().copy(name = "Settings page", evidenceFileIds = files, summary = longConclusion)))
        }

    /** The card as the conversation draws it, under the coordinator's landing_submit_candidate call. */
    private fun showInConversation(candidate: ProjectLandingCandidate, load: suspend (String) -> LandingEvidencePicture? = everyFileAPicture) {
        val call = RunEvent("tool_use", 1L, buildJsonObject { put("id", "toolu_1"); put("name", "mcp__orbit__landing_submit_candidate") })
        val result = RunEvent("tool_result", 2L, buildJsonObject {
            put("toolUseId", "toolu_1")
            put("content", """{"projectId":"proj-1","candidateId":"${candidate.id}","state":"PREPARING","upstreamRef":"refs/heads/main"}""")
        })
        val host = LandingCandidateHost(candidates = mapOf(candidate.id to candidate), projectId = "proj-1", loadEvidence = load)
        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    CompositionLocalProvider(LocalLandingCandidates provides host) {
                        key(candidate, load) {
                            Column(Modifier.verticalScroll(rememberScrollState())) {
                                InlineLandingToolRowView(row = TranscriptRow(call, result = result), highlighted = false, open = {})
                            }
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    private fun waitFor(matcher: SemanticsMatcher) =
        compose.waitUntil(10_000) { compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty() }
    private fun assertDetailsClosed() = compose.onNodeWithTag("$card:details-sheet").assertDoesNotExist()

    @Test fun conversationCardShowsTheScreenshotRowsInEveryState() {
        for (state in listOf(LandingCandidateStates.VERIFYING, LandingCandidateStates.JUDGING, LandingCandidateStates.AWAITING_OWNER,
            LandingCandidateStates.LANDING, LandingCandidateStates.LANDED, LandingCandidateStates.FAILED, LandingCandidateStates.DECLINED)) {
            showInConversation(shotCandidate(state))
            compose.onNodeWithTag("$rows:s3:head").assertContentDescriptionEquals("Passed, Settings page, 3 screenshots")
            // Below the summary and its buttons.
            val summary = compose.onNodeWithTag("$card:compact").getUnclippedBoundsInRoot()
            assertTrue(state, compose.onNodeWithTag(rows).getUnclippedBoundsInRoot().top >= summary.bottom)
            assertDetailsClosed()
        }
    }

    @Test fun aTapOnTheConversationCardsSecondPictureOpensTheViewerThereAndNotTheDetails() {
        showInConversation(shotCandidate(LandingCandidateStates.VERIFYING))
        compose.onNodeWithTag("$rows:s3:picture:1").performClick()
        waitFor(hasText("2 / 3"))
        compose.onNodeWithTag("image-viewer:caption:name").assertTextEquals("Settings page")
        assertDetailsClosed()
    }

    // Native graphics measure the text, so the long conclusion is cut and offers Show more.
    @GraphicsMode(GraphicsMode.Mode.NATIVE)
    @Test fun retryAndShowMoreOnTheConversationCardLeaveTheDetailsClosed() {
        var offline = true
        showInConversation(shotCandidate(LandingCandidateStates.VERIFYING)) {
            if (it == "shot-2" && offline) throw NetworkException() else picture("$it.png")
        }
        waitFor(hasText("Retry"))
        offline = false
        compose.onNodeWithTag("$rows:s3:picture:1").performClick()
        waitFor(hasTestTag("$rows:s3:picture:1") and hasContentDescriptionExactly("Settings page: screenshot 2 of 3"))
        assertDetailsClosed()

        compose.onNodeWithTag("$rows:s3:toggle").assertTextEquals("Show more").performClick()
        compose.onNodeWithTag("$rows:s3:toggle").assertTextEquals("Show less")
        assertDetailsClosed()
    }

    @Test fun aTapOnTheConversationCardsSummaryOpensTheDetailsWithTheirOwnRows() {
        showInConversation(shotCandidate(LandingCandidateStates.VERIFYING))
        compose.onNodeWithTag("$card:title", useUnmergedTree = true).performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("$card:details-sheet").assertExists()
        compose.onNodeWithTag("$card:evidence:s3").assertExists()
        compose.onNodeWithTag("$rows:s3").assertExists()
    }

    @Test fun aConversationCardWithoutScreenshotsEndsAtItsSummary() {
        fun border() = compose.onNodeWithTag(card).getUnclippedBoundsInRoot().bottom
        fun summary() = compose.onNodeWithTag("$card:compact").getUnclippedBoundsInRoot().bottom
        showInConversation(shotCandidate(LandingCandidateStates.VERIFYING, files = emptyList()))
        compose.onNodeWithTag(rows).assertDoesNotExist()
        assertEquals(summary(), border())
        // Files that turn out to be no pictures leave no gap either.
        showInConversation(shotCandidate(LandingCandidateStates.VERIFYING)) { null }
        compose.waitUntil(10_000) { compose.onAllNodesWithTag(rows).fetchSemanticsNodes().isEmpty() }
        assertEquals(summary(), border())
    }

    @Test fun aLandingANewerOneTookOverDrawsNoScreenshots() {
        showInConversation(shotCandidate(LandingCandidateStates.SUPERSEDED).copy(replacedByCandidateId = "cand-new"))
        compose.onNodeWithTag("$card:title", useUnmergedTree = true).assertTextEquals("↷ This landing moved on")
        compose.onNodeWithTag(rows).assertDoesNotExist()
        compose.onNodeWithTag("$card:evidence").assertDoesNotExist()
    }

    @Test fun projectPagesKeepTheScreenshotsInTheDetails() {
        showCompact(shotCandidate(LandingCandidateStates.VERIFYING), callLabel = false, load = everyFileAPicture)
        compose.onNodeWithTag("$card:compact").assertExists()
        compose.onNodeWithTag(rows).assertDoesNotExist()
        compose.onNodeWithTag("$card:details").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("$card:evidence:s3").assertExists()
    }

    @Test fun projectPageCardLeavesOutTheToolCallLabel() {
        val label = "landing_submit_candidate"
        showCompact(sampleCandidate(LandingCandidateStates.VERIFYING))
        compose.onNodeWithText(label, substring = true).assertExists()
        showCompact(sampleCandidate(LandingCandidateStates.VERIFYING), callLabel = false)
        compose.onNodeWithTag("inline-landing:cand-ui-1:compact").assertExists()
        compose.onNodeWithText(label, substring = true).assertDoesNotExist()
    }

    @Test fun compactChatCardCancelsWithoutOpeningAndATapOnTheCardOpensTheDetails() {
        var cancelled = false
        showCompact(sampleCandidate(LandingCandidateStates.VERIFYING), onCancel = { cancelled = true; null })
        val tag = "inline-landing:cand-ui-1"
        compose.onNodeWithTag("$tag:cancel").performClick()
        compose.waitForIdle()
        assertTrue(cancelled)
        compose.onNodeWithTag("$tag:details-sheet").assertDoesNotExist()

        compose.onNodeWithTag("$tag:title", useUnmergedTree = true).performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("$tag:details-sheet").assertExists()
    }

    @Test fun compactChatCardKeepsDeclineAndMergeOnTheCard() {
        var approved = false
        showCompact(
            sampleCandidate(LandingCandidateStates.AWAITING_OWNER, allPassed = true, verdict = "PASS"),
            onApprove = { approved = true; null },
        )
        val tag = "inline-landing:cand-ui-1"
        compose.onNodeWithTag("$tag:line", useUnmergedTree = true).assertTextEquals("✓ verified tree 5e5bfca")
        compose.onNodeWithText("Not now").assertDoesNotExist()
        compose.onNodeWithTag("$tag:decline").assertTextEquals("Decline…").assertIsEnabled()
        // The Decline… dialog never idles under Robolectric (its line breaker spins); LandingOwnerReviewDeviceTest
        // opens it from this card on the emulator and checks the kind and note it sends.
        compose.onNodeWithTag("$tag:approve").assertTextEquals("Merge into main").performClick()
        compose.waitForIdle()
        assertTrue(approved)
        compose.onNodeWithTag("$tag:details-sheet").assertDoesNotExist()
    }

    @Test fun compactChatCardHidesMergeWhenOwnerActionsMergeIsFalse() {
        showCompact(
            sampleCandidate(LandingCandidateStates.AWAITING_OWNER, allPassed = true, verdict = "NEEDS_OWNER")
                .copy(ownerActions = LandingCandidateOwnerActions(merge = false, decline = true, clearInjection = false)),
            onApprove = { null },
        )
        val tag = "inline-landing:cand-ui-1"
        compose.onNodeWithTag("$tag:decline").assertTextEquals("Decline…")
        compose.onNodeWithTag("$tag:approve").assertDoesNotExist()
    }

    // Frames C–G on the compact card: the web's compact card (CandidateReceiptCard `compact`) state by state.

    private val reviewProject = Json.parseToJsonElement("""{"title":"Acme Notes","coordinatorSessionId":"coordinator"}""").jsonObject

    private fun heldCandidate(holder: String, reason: String) = sampleCandidate(LandingCandidateStates.AWAITING_OWNER, allPassed = true).copy(
        reviewHolder = holder,
        needsOwnerReason = reason,
        gateVerdict = "NEEDS_OWNER",
        gateSummary = "Check 7 needs uploaded screenshots to pass, but the policy forbids uploads.",
    )

    private fun boundQuestion(candidateId: String): JsonObject = Json.parseToJsonElement("""
        {"needsYou":[{"itemId":"item-1","kind":"COORDINATOR_QUESTION",
          "landingApproval":{"candidateId":"$candidateId","candidateTreeSha":"5e5bfca99999"},
          "question":{"question":"How should this land?","recommendedOption":1,"options":[
            {"label":"Allow uploads for this check"},{"label":"Land on local evidence"},{"label":"Don't land this work"}]}}]}
    """.trimIndent()).jsonObject

    @Test fun compactCoordinatorHandlingSaysWhyAndOpensTheCoordinatorNotTheButtons() {
        val opened = mutableListOf<String>()
        showCompact(heldCandidate(LandingReviewHolders.COORDINATOR, "OWNER_JUDGMENT"), opened, review = LandingReviewContext(project = reviewProject))
        val tag = "inline-landing:cand-ui-1"
        compose.onNodeWithTag("$tag:title", useUnmergedTree = true).assertTextEquals("◐ Coordinator is sorting out one check")
        compose.onNodeWithTag("$tag:status", useUnmergedTree = true).assertTextEquals("Coordinator handling")
        compose.onNodeWithTag("$tag:stages:judge", useUnmergedTree = true).assertTextEquals("◆ Judge")
        compose.onNodeWithTag("$tag:stages:land", useUnmergedTree = true).assertTextEquals("○ Land")
        compose.onNodeWithTag("$tag:line", useUnmergedTree = true)
            .assertTextEquals("Why it stopped: Check 7 needs uploaded screenshots to pass, but the policy forbids uploads.")
        compose.onNodeWithTag("$tag:approve").assertDoesNotExist()
        compose.onNodeWithTag("$tag:decline").assertDoesNotExist()
        compose.onNodeWithTag("$tag:open-conversation").assertTextEquals("Open conversation ›").performClick()
        compose.waitForIdle()
        assertEquals(listOf("coordinator"), opened)

        // The full card, with Decide myself ›, is in Details.
        compose.onNodeWithTag("$tag:details").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("$tag:details-sheet").assertExists()
        compose.onNode(hasText("Coordinator · Acme Notes") and hasAnyAncestor(hasTestTag("$tag:details-sheet")), useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("$tag:decide-myself").assertTextEquals("Decide myself ›").performClick()
        compose.waitForIdle()
        compose.onNode(hasTestTag("$tag:decline") and hasAnyAncestor(hasTestTag("$tag:details-sheet"))).assertTextEquals("Decline…")
    }

    @Test fun compactQuestionShowsTheQuestionAndAnswerOpensItInDetails() {
        showCompact(
            heldCandidate(LandingReviewHolders.COORDINATOR, "OWNER_JUDGMENT"),
            review = LandingReviewContext(project = reviewProject, openItems = boundQuestion("cand-ui-1"), onAnswer = { _, _ -> null }),
        )
        val tag = "inline-landing:cand-ui-1"
        compose.onNodeWithTag("$tag:title", useUnmergedTree = true).assertTextEquals("◆ One question before landing into main")
        compose.onNodeWithTag("$tag:status", useUnmergedTree = true).assertTextEquals("Needs you")
        compose.onNodeWithTag("$tag:stages:land", useUnmergedTree = true).assertTextEquals("◆ Your answer")
        compose.onNodeWithTag("$tag:line", useUnmergedTree = true).assertTextEquals("Coordinator asks How should this land?")
        compose.onNodeWithTag("$tag:approve").assertDoesNotExist()
        compose.onNodeWithTag("$tag:details").assertDoesNotExist()
        compose.onNodeWithTag("$tag:answer").assertTextEquals("Answer ›").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("$tag:details-sheet").assertExists()
        compose.onNodeWithTag("$tag:question:answer").assertExists()
    }

    @Test fun compactUntrustedReviewLeadsWithTheWarningAndKeepsTheOwnersButtons() {
        showCompact(heldCandidate(LandingReviewHolders.OWNER, "PROMPT_INJECTION"))
        val tag = "inline-landing:cand-ui-1"
        compose.onNodeWithTag("$tag:title", useUnmergedTree = true).assertTextEquals("◆ The diff tried to steer the reviewer")
        compose.onNodeWithTag("$tag:status", useUnmergedTree = true).assertTextEquals("Needs you")
        compose.onNodeWithTag("$tag:line", useUnmergedTree = true).assertTextEquals("The diff tried to steer the reviewer.")
        compose.onNodeWithTag("$tag:decline").assertTextEquals("Decline…")
        compose.onNodeWithTag("$tag:approve").assertTextEquals("Merge into main")
    }

    @Test fun compactUntrustedReviewHidesMergeWhenOwnerActionsMergeIsFalse() {
        showCompact(
            heldCandidate(LandingReviewHolders.OWNER, "PROMPT_INJECTION")
                .copy(ownerActions = LandingCandidateOwnerActions(merge = false, decline = true, clearInjection = true)),
            onApprove = { null },
        )
        val tag = "inline-landing:cand-ui-1"
        compose.onNodeWithTag("$tag:title", useUnmergedTree = true).assertTextEquals("◆ The diff tried to steer the reviewer")
        compose.onNodeWithTag("$tag:decline").assertTextEquals("Decline…")
        compose.onNodeWithTag("$tag:approve").assertDoesNotExist()
    }

    @Test fun compactDeclinedReceiptSaysWhoDeclinedAndThatNothingWasPushed() {
        showCompact(
            heldCandidate(LandingReviewHolders.OWNER, "OWNER_JUDGMENT").copy(
                state = LandingCandidateStates.DECLINED,
                settledAt = "2026-12-07T14:13:00Z",
                declineReason = "Needs changes",
                declineReasonKind = LandingDeclineKind.NEEDS_CHANGES.name,
            ),
        )
        val tag = "inline-landing:cand-ui-1"
        compose.onNodeWithTag("$tag:title", useUnmergedTree = true).assertTextContains("× You declined this landing", substring = true)
        compose.onNodeWithTag("$tag:status", useUnmergedTree = true).assertTextEquals("Declined")
        compose.onNodeWithTag("$tag:stages", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithTag("$tag:line", useUnmergedTree = true).assertTextEquals("tree 5e5bfca · nothing pushed to main")
        compose.onNodeWithTag("$tag:approve").assertDoesNotExist()
        compose.onNodeWithTag("$tag:details").performClick()
        compose.waitForIdle()
        compose.onNodeWithText("“Needs changes”").assertExists()
        compose.onNodeWithText("Coordinator is revising").assertExists()
    }

    @Test fun compactChatCardSaysWhatLandedAndOpensTheFullReceipt() {
        showCompact(sampleCandidate(LandingCandidateStates.LANDED, allPassed = true, verdict = "PASS"))
        val tag = "inline-landing:cand-ui-1"
        compose.onNodeWithTag("$tag:title", useUnmergedTree = true).assertTextEquals("✓ Landed into main · 3f1c2a9")
        compose.onNodeWithTag("$tag:stages", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithTag("$tag:line", useUnmergedTree = true).assertTextContains("Shell", substring = true)
        compose.onNodeWithTag("$tag:details").performClick()
        compose.waitForIdle()
        compose.onNodeWithTag("$tag:tree-seal").assertTextEquals("✓ verified tree 5e5bfca == landed tree 5e5bfca")
        compose.onNodeWithTag("$tag:steps:s1:kind").assertExists()
        // The sheet's receipt is drawn open, with nothing to fold it.
        compose.onNodeWithTag("$tag:expand").assertDoesNotExist()
    }

    @Test fun chatLineNamesTheFailedCheckAndTheQuietWait() {
        val failedStep = sampleSteps()[0].copy(status = LandingPlanStepStatuses.FAILED, summary = "3 failed\nmore")
        val failed = sampleCandidate(LandingCandidateStates.FAILED).let { it.copy(plan = it.plan!!.copy(steps = listOf(failedStep))) }
        assertEquals(LandingChatLine.Failed("✕ Web typecheck & affected vitest — 3 failed"), InlineLandingCalls.chatLine(failed, now))
        val quiet = sampleCandidate(LandingCandidateStates.VERIFYING).copy(quiet = true, quietSeconds = 360)
        assertEquals(LandingChatLine.Quiet("Quiet · no output for 6m"), InlineLandingCalls.chatLine(quiet, now))
        val running = sampleCandidate(LandingCandidateStates.VERIFYING)
        assertEquals(LandingChatLine.Running("Browser visual check · Settings & Start Card", "2m 22s", 0), InlineLandingCalls.chatLine(running, now))
    }

    @Test fun compactTitleLeavesTheCountToTheCallLabelAndNamesTheKindOfBlock() {
        val failedShell = sampleSteps()[0].copy(status = LandingPlanStepStatuses.FAILED)
        val failed = sampleCandidate(LandingCandidateStates.FAILED).let {
            it.copy(failureCode = "STEP_FAILED", plan = it.plan!!.copy(steps = listOf(failedShell)))
        }
        assertEquals("✕ Landing blocked · Shell check failed", InlineLandingCalls.compactTitle(failed))
        val failedAgent = failedShell.copy(kind = LandingPlanStepKinds.AGENT_CHECK)
        assertEquals("✕ Landing blocked · Agent check failed",
            InlineLandingCalls.compactTitle(failed.copy(plan = failed.plan!!.copy(steps = listOf(failedAgent)))))
        assertEquals("✕ Landing blocked · Conflict", InlineLandingCalls.compactTitle(failed.copy(state = LandingCandidateStates.CONFLICT)))
        assertEquals("✕ Landing blocked", InlineLandingCalls.compactTitle(failed.copy(plan = null)))
        assertEquals("◆ Ready to merge into main", InlineLandingCalls.compactTitle(sampleCandidate(LandingCandidateStates.AWAITING_OWNER)))
        assertEquals("↻ Landing into main", InlineLandingCalls.compactTitle(sampleCandidate(LandingCandidateStates.VERIFYING)))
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

    @Test fun queuedToLandAndFastCarriedRenderQueuePositionAndReceiptCopy() {
        val fastStep = sampleSteps(allPassed = true)[0].copy(
            id = "fc1",
            status = LandingPlanStepStatuses.FAST_CARRIED,
            originalReceiptBaseSha = "1111111222222233333333444444445555555566",
        )
        val base = sampleCandidate(LandingCandidateStates.QUEUED_TO_LAND, allPassed = true, verdict = "PASS")
        val queued = base.copy(
            queuedToLandAt = "2026-12-22T12:00:00Z",
            queuePosition = 2,
            queueLength = 3,
            queuedBy = "OWNER",
            fastCarried = true,
            fastCarryFromBaseSha = "1111111222222233333333444444445555555566",
            baseSha = "aaaaaaabbbbbbbcccccccddddddddeeeeeeeffff",
            candidatePatchDigest = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
            approvalCarried = true,
            plan = base.plan!!.copy(steps = listOf(fastStep)),
        )

        compose.runOnUiThread {
            compose.activity.setContent {
                OrbitTheme(darkTheme = false) {
                    Column(Modifier.verticalScroll(rememberScrollState())) {
                        InlineLandingCandidateCard(candidate = queued, now = now)
                    }
                }
            }
        }
        compose.waitForIdle()

        val tag = "inline-landing:cand-ui-1"
        compose.onNodeWithTag("$tag:status").assertTextEquals("Approved · Queued (#2)")
        compose.onNodeWithTag("$tag:fast-carried").assertTextContains("Fast-carried onto main · rebased 1111111 → aaaaaaa", substring = true)
        compose.onNodeWithTag("$tag:queued-banner").assertTextEquals("Approved — waiting for another landing on main to finish.")
        compose.onNodeWithTag("$tag:approval-carried").assertTextEquals("Owner approval carried · patch unchanged (abcdef01)")
        compose.onNodeWithTag("$tag:stages:verify").assertTextEquals("✓ Verify 1/1")
        compose.onNodeWithTag("$tag:stages:land").assertTextEquals("○ Land")
        compose.onNodeWithTag("$tag:approve").assertDoesNotExist()
    }

    // ── The reader's language ──────────────────────────────────────────────────────────────────────────────────────────

    private fun render(l10n: OrbitL10n, candidate: ProjectLandingCandidate) {
        compose.runOnUiThread {
            compose.activity.setContent {
                CompositionLocalProvider(LocalOrbitL10n provides l10n) {
                    OrbitTheme(darkTheme = false) {
                        Column(Modifier.verticalScroll(rememberScrollState())) {
                            InlineLandingCandidateCard(candidate = candidate, onApprove = { null }, onDecline = { _, _, _ -> null },
                                onCancel = { null }, now = now)
                        }
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    /** The card in Chinese: every word is the catalog's (`projects.landingCard…`, `landingReview…`), names and shas as they are. */
    @Test fun theCardReadsInTheReadersLanguage() {
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val tag = "inline-landing:cand-ui-1"

        render(zh, sampleCandidate(LandingCandidateStates.VERIFYING))
        compose.onNodeWithTag("$tag:title").assertTextEquals("↻ " + zh.t(Projects.landingCardLandingIntoBranch, mapOf("branch" to "main")))
        compose.onNodeWithTag("$tag:stages:prepare").assertTextEquals("✓ " + zh.t(Projects.landingCardPrepare))
        compose.onNodeWithTag("$tag:stages:verify").assertTextEquals("↻ " + zh.t(Projects.landingCardVerify) + " 2/3")
        compose.onNodeWithTag("$tag:steps:s1:kind").assertTextEquals(zh.t(Projects.landingCardShellBadge))
        compose.onNodeWithTag("$tag:steps:s3:action").assertTextEquals(zh.t(Projects.landingCardWatch) + " ›")
        compose.onNodeWithTag("$tag:cancel").assertTextEquals(zh.t(Common.cancel))

        render(zh, sampleCandidate(LandingCandidateStates.AWAITING_OWNER, allPassed = true, verdict = "PASS", gateSummary = "All good."))
        compose.onNodeWithTag("$tag:stages:land").assertTextEquals("↻ " + zh.t(Projects.landingCardApprove))
        compose.onNodeWithTag("$tag:policy-agent:verdict").assertTextEquals(zh.t(Projects.landingCardVerdictLabel, mapOf("verdict" to "PASS")))
        compose.onNodeWithTag("$tag:verified-tree").assertTextEquals("✓ " + zh.t(Projects.landingCardVerifiedTree, mapOf("sha" to "5e5bfca")))
        compose.onNodeWithTag("$tag:decline").assertTextEquals(zh.t(Projects.landingReviewDeclineEllipsis))
        compose.onNodeWithTag("$tag:approve").assertTextEquals(zh.t(Projects.landingCardMergeInto, mapOf("branch" to "main")))
        assertNotEquals("Merge into main", zh.t(Projects.landingCardMergeInto, mapOf("branch" to "main")))

        val fastStep = sampleSteps(allPassed = true)[0].copy(
            id = "fc1",
            status = LandingPlanStepStatuses.FAST_CARRIED,
            originalReceiptBaseSha = "1111111222222233333333444444445555555566",
        )
        val baseQueued = sampleCandidate(LandingCandidateStates.QUEUED_TO_LAND, allPassed = true, verdict = "PASS")
        render(zh, baseQueued.copy(
            queuePosition = 2,
            queuedBy = "OWNER",
            fastCarried = true,
            fastCarryFromBaseSha = "1111111222222233333333444444445555555566",
            baseSha = "aaaaaaabbbbbbbcccccccddddddddeeeeeeeffff",
            candidatePatchDigest = "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
            approvalCarried = true,
            plan = baseQueued.plan!!.copy(steps = listOf(fastStep)),
        ))
        compose.onNodeWithTag("$tag:status").assertTextEquals(zh.t(Projects.landingCardApprovedQueuedPos, mapOf("position" to "2")))
        compose.onNodeWithTag("$tag:queued-banner").assertTextEquals(zh.t(Projects.landingCardApprovedQueuedSubtitle, mapOf("branch" to "main")))
        compose.onNodeWithTag("$tag:approval-carried").assertTextEquals(zh.t(Projects.landingCardApprovalCarriedDigest, mapOf("digest" to "abcdef01")))

        render(zh, sampleCandidate(LandingCandidateStates.LANDED, allPassed = true, verdict = "PASS", gateSummary = "All receipts verified."))
        compose.onNodeWithTag("$tag:title").assertTextEquals("✓ " + zh.t(Projects.landingCardLandedIntoBranchSha, mapOf("branch" to "main", "sha" to "3f1c2a9")))
        compose.onNodeWithTag("$tag:summary").assertTextContains(zh.t(Projects.mergeTaskCount, mapOf("count" to 4)), substring = true)
        compose.onNodeWithTag("$tag:expand").assertTextEquals(zh.t(Projects.landingCardExpand) + " ⌄")
    }

    /** The calls the card draws from, in Chinese: the stage chips, the tally, the spans and the seal. */
    @Test fun theCardsLinesReadInTheReadersLanguage() {
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val landed = sampleCandidate(LandingCandidateStates.LANDED, allPassed = true, verdict = "PASS")
        assertEquals(listOf("✓ " + zh.t(Projects.landingCardShellCount, mapOf("count" to "2")),
            "✓ " + zh.t(Projects.landingCardAgentCountScreenshots, mapOf("agents" to "1", "count" to 2)),
            zh.t(Projects.landingCardSkippedChecks, mapOf("checks" to "Postgres suite"))).joinToString(" · "),
            InlineLandingCalls.compactReceiptSummary(landed, zh))
        assertEquals("✓ 2 Shell · ✓ 1 Agent (2 screenshots) · Skipped: Postgres suite", InlineLandingCalls.compactReceiptSummary(landed))
        val signed = landed.copy(plan = landed.plan!!.copy(explicitlySkipped = emptyList()))
        assertEquals("✓ 2 Shell · ✓ 1 Agent (2 screenshots) · Policy Agent signed PASS", InlineLandingCalls.compactReceiptSummary(signed))
        assertTrue(InlineLandingCalls.compactReceiptSummary(signed, zh).endsWith(zh.t(Projects.landingCardPolicySigned, mapOf("verdict" to "PASS"))))
        assertEquals(zh.t(Sessions.transcriptSpanMinutesSeconds, mapOf("minutes" to "2", "seconds" to "14")),
            InlineLandingCalls.durationLabel("2026-12-07T14:00:00Z", "2026-12-07T14:02:14Z", now, zh))
        assertEquals("2m 14s", InlineLandingCalls.durationLabel("2026-12-07T14:00:00Z", "2026-12-07T14:02:14Z", now))
        assertEquals("1h 2m", InlineLandingCalls.durationLabel("2026-12-07T13:00:00Z", "2026-12-07T14:02:14Z", now))
        assertEquals("34s", InlineLandingCalls.durationLabel("2026-12-07T14:00:00Z", "2026-12-07T14:00:34Z", now))
        val stages = InlineLandingCalls.stages(sampleCandidate(LandingCandidateStates.AWAITING_OWNER, verdict = "PASS"), zh)
        assertEquals(listOf(Projects.landingCardPrepare, Projects.landingCardPlan).map { zh.t(it) }, stages.take(2).map { it.label })
        assertEquals(zh.t(Projects.landingCardApprove), stages.last().label)
        assertEquals("◆ " + zh.t(Projects.mergeRecoveryReadyToMerge, mapOf("branch" to "main")),
            InlineLandingCalls.compactTitle(sampleCandidate(LandingCandidateStates.AWAITING_OWNER), zh))
    }
}

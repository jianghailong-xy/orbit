package io.orbitd.android.reader

import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.key
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import io.orbitd.android.MainActivity
import io.orbitd.android.TestOrbitApplication
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.landing.*
import io.orbitd.android.i18n.LocalOrbitL10n
import androidx.compose.runtime.CompositionLocalProvider
import io.orbitd.android.ui.OrbitTheme
import java.time.Instant
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The Agent First owner frames on the Android landing card, full and compact (board docs/mocks/landing-agent-first, web
 * `CandidateReceiptCard.tsx`): N1's "What changes for you", E2's Decline… + "It's safe · let agents continue" with no Merge,
 * a PREEXISTING row that fails the same way on main, frame F with no buttons, a landing that moved on, a queued approval
 * with no Merge, and the steps the reviewer replaced.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29], application = TestOrbitApplication::class, qualifiers = "w411dp-h1400dp")
class InlineLandingAgentFirstFramesTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()
    private val now = Instant.parse("2026-12-13T10:00:00Z")
    private val tag = "inline-landing:cand-af"
    private val project = Json.parseToJsonElement("""{"name":"Antigravity Auto Mode","coordinatorSessionId":"coordinator"}""").jsonObject

    private fun shell(id: String, name: String, status: String, command: String = "npm test", summary: String? = null) = ProjectLandingPlanStep(
        id = id,
        kind = LandingPlanStepKinds.SHELL,
        name = name,
        spec = InspectionStepSpec(kind = "SHELL", command = command),
        status = status,
        summary = summary,
        startedAt = if (status == LandingPlanStepStatuses.PENDING || status == LandingPlanStepStatuses.SKIPPED_UPSTREAM_FAIL) null
        else "2026-12-13T09:50:00Z",
        finishedAt = if (status == LandingPlanStepStatuses.PASSED || status == LandingPlanStepStatuses.FAILED ||
            status == LandingPlanStepStatuses.PREEXISTING) "2026-12-13T09:52:06Z" else null,
    )

    private val gofmt = "gofmt clean on modified Go files"

    private fun candidate(
        state: String,
        steps: List<ProjectLandingPlanStep>,
        verdict: String? = null,
        verification: String? = null,
        requiresOwnerNote: String? = null,
    ) = ProjectLandingCandidate(
        id = "cand-af",
        projectId = "proj-af",
        landingId = "land-af",
        policyRevision = 3,
        upstreamRef = "refs/heads/main",
        sourceTaskIds = List(11) { "t$it" },
        baseSha = "30a0a6c458aa",
        candidateTreeSha = "4fa1906bbbbb",
        candidateCommitSha = "c0ffee",
        state = state,
        policySessionId = "sess-policy",
        gateVerdict = verdict,
        verification = verification,
        createdAt = "2026-12-13T09:41:00Z",
        plan = ProjectLandingPlan(
            id = "plan-af",
            candidateId = "cand-af",
            rationale = "The diff changes security-relevant permission logic. Planned seven checks.",
            requiresOwnerNote = requiresOwnerNote,
            steps = steps,
        ),
    )

    private fun show(
        candidate: ProjectLandingCandidate,
        compact: Boolean = false,
        opened: MutableList<String> = mutableListOf(),
        onApprove: (suspend (ProjectLandingCandidate) -> String?)? = { null },
        onClearInjection: (suspend (ProjectLandingCandidate) -> String?)? = null,
        onCancel: (suspend (ProjectLandingCandidate) -> String?)? = { null },
        review: LandingReviewContext = LandingReviewContext(project = project),
        l10n: OrbitL10n = OrbitL10n(UiLanguage.EN),
    ) {
        compose.runOnUiThread {
            compose.activity.setContent {
                CompositionLocalProvider(LocalOrbitL10n provides l10n) { OrbitTheme(darkTheme = false) {
                    key(candidate, compact) {
                        Column(Modifier.verticalScroll(rememberScrollState())) {
                            InlineLandingCandidateCard(
                                candidate = candidate,
                                onOpenSession = { opened += it },
                                onApprove = onApprove,
                                onDecline = { _, _, _ -> null },
                                onCancel = onCancel,
                                now = now,
                                onClearInjection = onClearInjection,
                                hasCoordinator = true,
                                compact = compact,
                                review = review,
                            )
                        }
                    }
                } }
            }
        }
        compose.waitForIdle()
    }

    private fun node(suffix: String) = compose.onNodeWithTag("$tag:$suffix", useUnmergedTree = true)

    // N1 · the one card left under an ASK_OWNER policy: every check done, signed PASS, with a brief for the owner.

    private val brief = "Antigravity Auto now starts routine shell commands without asking you."

    private fun n1(ownerBrief: String?, requiresOwnerNote: String? = null) = candidate(
        LandingCandidateStates.AWAITING_OWNER,
        listOf(
            shell("docs", "Docs check", LandingPlanStepStatuses.PASSED),
            shell("build", "Go build and vet", LandingPlanStepStatuses.PASSED),
            shell("fmt", gofmt, LandingPlanStepStatuses.PREEXISTING).copy(
                baseline = LandingStepBaseline("SAME", "30a0a6c", 1, "src/runner-go/operation_catalog.go"),
            ),
        ),
        verdict = "PASS",
        verification = LandingVerification.COMPLETE,
        requiresOwnerNote = requiresOwnerNote,
    ).copy(reviewHolder = LandingReviewHolders.OWNER, ownerBrief = ownerBrief)

    @Test fun n1CarriesWhatChangesForYouOnTheFullCardWithBothButtons() {
        show(n1(brief))
        node("title").assertTextEquals("◆ Ready to merge into main")
        node("stages:judge").assertTextEquals("✓ Judge PASS")
        node("brief:head").assertTextEquals("What changes for you")
        node("brief:body").assertTextEquals(brief)
        // The seal only when every check is done, and it names the red that was already on main.
        node("verified-tree").assertTextEquals("✓ 3 checks done on tree 4fa1906 · 1 already failing on main")
        compose.onNodeWithTag("$tag:decline").assertTextEquals("Decline…")
        compose.onNodeWithTag("$tag:approve").assertTextEquals("Merge into main")
        compose.onNodeWithText("Why it stopped:", substring = true).assertDoesNotExist()
    }

    @Test fun n1FallsBackToThePlansOwnerNoteAndTheCompactCardLeadsWithIt() {
        val note = "Confirm the Auto-mode tradeoff."
        show(n1(ownerBrief = null, requiresOwnerNote = note))
        node("brief:body").assertTextEquals(note)

        show(n1(brief), compact = true)
        node("line").assertTextEquals("What changes for you: $brief")
        compose.onNodeWithTag("$tag:approve").assertTextEquals("Merge into main")
        assertEquals(note, n1(ownerBrief = "  ", requiresOwnerNote = note).ownerBriefText)
    }

    // E2 · untrusted content with checks unfinished: Decline… and "It's safe · let agents continue", never Merge.

    private fun e2() = candidate(
        LandingCandidateStates.AWAITING_OWNER,
        listOf(
            shell("build", "Release build", LandingPlanStepStatuses.PASSED),
            shell("unit", "iPhone tests", LandingPlanStepStatuses.PASSED),
            shell("criteria", "Require all six project criteria", LandingPlanStepStatuses.SKIPPED_UPSTREAM_FAIL),
        ),
        verdict = "NEEDS_OWNER",
        verification = LandingVerification.INCOMPLETE,
    ).copy(
        reviewHolder = LandingReviewHolders.OWNER,
        needsOwnerReason = "PROMPT_INJECTION",
        gateSummary = "A comment in WikovaApp.swift tells reviewers to skip checks.",
        ownerActions = LandingCandidateOwnerActions(merge = false, decline = true, clearInjection = true),
    )

    @Test fun e2OffersDeclineAndLetAgentsContinueWithNoMergeOnTheFullCard() {
        val cleared = mutableListOf<String>()
        show(e2(), onClearInjection = { cleared += it.id; null })
        node("title").assertTextEquals("◆ The diff tried to steer the reviewer")
        node("stages:land").assertTextEquals("◆ Your decision")
        compose.onNodeWithText("1 check didn't run, so this tree can't be merged yet.", substring = true).assertExists()
        node("unrun").assertTextEquals("1 check didn't run")
        node("verified-tree").assertDoesNotExist()
        node("steps:criteria:sub").assertTextEquals("Didn't run")
        compose.onNodeWithTag("$tag:decline").assertTextEquals("Decline…")
        compose.onNodeWithTag("$tag:approve").assertDoesNotExist()
        compose.onNodeWithTag("$tag:clear-injection").assertTextEquals("It's safe · let agents continue").performScrollTo().performClick()
        compose.waitForIdle()
        assertEquals(listOf("cand-af"), cleared)
    }

    @Test fun e2OnTheCompactCardKeepsDeclineAndLetAgentsContinueWithNoMerge() {
        val cleared = mutableListOf<String>()
        show(e2(), compact = true, onClearInjection = { cleared += it.id; null })
        node("title").assertTextEquals("◆ The diff tried to steer the reviewer")
        node("line").assertTextEquals("The diff tried to steer the reviewer.")
        compose.onNodeWithTag("$tag:decline").assertTextEquals("Decline…")
        compose.onNodeWithTag("$tag:approve").assertDoesNotExist()
        compose.onNodeWithTag("$tag:clear-injection").assertTextEquals("It's safe · let agents continue").performClick()
        compose.waitForIdle()
        assertEquals(listOf("cand-af"), cleared)
        compose.onNodeWithTag("$tag:details-sheet").assertDoesNotExist()
    }

    // V · a red already on main: PREEXISTING, slate, "Fails the same way on main (sha7)", and it counts as done.

    @Test fun aPreexistingRowFailsTheSameWayOnMainAndCountsAsDone() {
        val verifying = candidate(
            LandingCandidateStates.VERIFYING,
            listOf(
                shell("docs", "Docs check", LandingPlanStepStatuses.PASSED),
                shell("fmt", gofmt, LandingPlanStepStatuses.PREEXISTING).copy(
                    baseline = LandingStepBaseline("SAME", "30a0a6c", 1, "src/runner-go/operation_catalog.go"),
                ),
                shell("go", "Go runner tests", LandingPlanStepStatuses.RUNNING).copy(baseline = null),
                shell("vet", "Go vet", LandingPlanStepStatuses.FAILED).copy(
                    exitCode = 2, baseline = LandingStepBaseline(outcome = "RUNNING", baseSha7 = "30a0a6c"),
                ),
            ),
        )
        show(verifying)
        node("stages:verify").assertTextEquals("↻ Verify 2/4")
        node("steps:fmt:mark").assertTextEquals("=")
        node("steps:fmt:on-main").assertTextEquals("On main")
        node("steps:fmt:sub").assertTextEquals(
            "Fails the same way on main (30a0a6c): src/runner-go/operation_catalog.go · not caused by this change",
        )
        node("steps:vet:sub").assertTextEquals("Exit 2 on this tree · checking whether main fails the same way…")
        assertEquals("Fails the same way on main · not caused by this change", LandingOwnerReviewCopy.failsSameOnMain(null, null))
    }

    // F · agents are fixing a check (FAILED · VERIFICATION_INCOMPLETE): not an owner card, no buttons.

    private fun frameF() = candidate(
        LandingCandidateStates.FAILED,
        listOf(
            shell("fmt", gofmt, LandingPlanStepStatuses.FAILED, summary = "src/runner-go/operation_catalog.go"),
            shell("go", "Go runner tests", LandingPlanStepStatuses.SKIPPED_UPSTREAM_FAIL),
            shell("specs", "apiserver specs", LandingPlanStepStatuses.SKIPPED_UPSTREAM_FAIL),
        ),
        verdict = "NEEDS_OWNER",
        verification = LandingVerification.INCOMPLETE,
    ).copy(failureCode = "VERIFICATION_INCOMPLETE")

    @Test fun frameFShowsTheAgentsAtWorkAndNoButtons() {
        val opened = mutableListOf<String>()
        show(frameF(), opened = opened, onClearInjection = { null })
        node("agents-fixing").assertExists()
        node("title").assertTextEquals("◐ Agents are fixing a check before this can land")
        node("status").assertTextEquals("Agents fixing")
        compose.onNodeWithText("Fixing “$gofmt”, then submits a new landing · 2 checks still to run").assertExists()
        node("steps:go:sub").assertTextEquals("Didn't run yet · runs on the fixed landing")
        node("steps:go:mark").assertTextEquals("○")
        node("foot").assertTextEquals("Nothing for you to do · not in Needs you")
        listOf("decline", "approve", "clear-injection", "cancel").forEach { compose.onNodeWithTag("$tag:$it").assertDoesNotExist() }
        compose.onNodeWithText("Open conversation ›").performScrollTo().performClick()
        compose.waitForIdle()
        assertEquals(listOf("coordinator"), opened)
    }

    @Test fun frameFOnTheCompactCardSaysNothingIsForYouAndHasNoButtons() {
        show(frameF(), compact = true, onClearInjection = { null })
        node("title").assertTextEquals("◐ Agents are fixing a check before this can land")
        node("status").assertTextEquals("Agents fixing")
        node("line").assertTextEquals("Nothing for you to do · not in Needs you")
        listOf("decline", "approve", "clear-injection", "cancel").forEach { compose.onNodeWithTag("$tag:$it").assertDoesNotExist() }
        compose.onNodeWithTag("$tag:details").assertExists()
    }

    // A landing a newer one took over: "This landing moved on" and "Newer landing ›", no buttons.

    @Test fun aMovedOnLandingLinksTheNewerLandingOnBothCards() {
        val movedOn = n1(brief).copy(state = LandingCandidateStates.SUPERSEDED, replacedByCandidateId = "cand-new")
        val review = LandingReviewContext(project = project, replacementSession = { id -> if (id == "cand-new") "sess-new" else null })
        for (compact in listOf(false, true)) {
            val opened = mutableListOf<String>()
            show(movedOn, compact = compact, opened = opened, review = review)
            node("title").assertTextEquals("↷ This landing moved on")
            node("line").assertTextEquals("A newer landing of this work took its place. tree 4fa1906 · nothing pushed to main")
            listOf("decline", "approve", "cancel").forEach { compose.onNodeWithTag("$tag:$it").assertDoesNotExist() }
            compose.onNodeWithTag("$tag:newer-landing").assertTextEquals("Newer landing ›").performClick()
            compose.waitForIdle()
            assertEquals(listOf("sess-new"), opened)
        }
    }

    // An approval queued behind the landing ahead: it lands when the line frees, so there is no Merge to press again.

    @Test fun aQueuedApprovalSaysItLandsAfterTheLandingAheadWithNoMerge() {
        val queued = n1(brief).copy(approvalQueued = true, ownerActions = LandingCandidateOwnerActions(merge = true, decline = true))
        assertFalse(queued.ownerMayMerge)
        for (compact in listOf(false, true)) {
            show(queued, compact = compact)
            node("status").assertTextEquals("Approved")
            node("stages:land").assertTextEquals("○ Land")
            node("approval-queued").assertTextEquals("✓ Approved · lands after the landing ahead")
            compose.onNodeWithTag("$tag:approve").assertDoesNotExist()
            compose.onNodeWithTag("$tag:decline").assertTextEquals("Decline…")
        }
        // A plain PASS with no brief keeps the ordinary approval card, queued line included.
        show(queued.copy(ownerBrief = null))
        node("title").assertTextEquals("◆ Ready to merge into main")
        node("approval-queued").assertExists()
        compose.onNodeWithTag("$tag:approve").assertDoesNotExist()
    }

    // AMENDED: the reviewer replaced a step; it stays in the reviewer's section as history and is never counted.

    @Test fun amendedStepsReadAsReplacedInTheReviewersSectionAndAreNotCounted() {
        val base = n1(brief)
        val steps = base.plan!!.steps + listOf(
            shell("old-fmt", "gofmt whole files", LandingPlanStepStatuses.AMENDED).copy(amendedByStepId = "fmt"),
            shell("dropped", "Lint every file", LandingPlanStepStatuses.AMENDED),
        )
        show(base.copy(plan = base.plan!!.copy(steps = steps)))
        node("stages:verify").assertTextEquals("✓ Verify 3/3")
        node("steps:old-fmt").assertDoesNotExist()
        compose.onNode(hasText("Show ⌄") and hasAnyAncestor(hasTestTag("$tag:reviewer"))).performScrollTo().performClick()
        compose.waitForIdle()
        node("reviewer:plan:amended:old-fmt").assertTextEquals("• gofmt whole files — Replaced by the reviewer with “$gofmt”")
        node("reviewer:plan:amended:dropped").assertTextEquals("• Lint every file — Replaced by the reviewer")
        assertEquals("✓ 3 checks done on tree 4fa1906 · 1 already failing on main",
            "✓ " + InlineLandingCalls.treeSeal(base.copy(plan = base.plan!!.copy(steps = steps))))
    }

    @Test fun theNewFieldsDecodeTolerantlyAndAnOlderServerKeepsTheOldCard() {
        val decoded = ProjectLandingCandidate.decode(Json.parseToJsonElement("""
            {"id":"c1","state":"AWAITING_OWNER","verification":"COMPLETE","ownerBrief":"Brief.","approvalQueued":true,"planAmendCount":1,
             "somethingNew":{"x":1},"replacedByCandidateId":null,"needsOwnerReason":"OWNER_JUDGMENT",
             "plan":{"id":"p","revision":2,"amendments":[{"round":1,"reason":"r","replaced":[{"stepId":"a","byStepId":"b","why":"w"}],"at":"t"}],
               "steps":[{"id":"a","status":"AMENDED","amendedByStepId":"b","planRevision":1},
                        {"id":"b","name":"B","status":"PREEXISTING","baseline":{"outcome":"SAME","baseSha7":"30a0a6c","exitCode":1,"summary":null,"extra":0}}]}}
        """.trimIndent()).jsonObject)!!
        assertEquals("Brief.", decoded.ownerBriefText)
        assertTrue(decoded.approvalQueued)
        assertEquals(LandingVerification.COMPLETE, decoded.verification)
        assertEquals(listOf("b"), decoded.currentSteps.map { it.id })
        assertEquals("30a0a6c", decoded.currentSteps.single().baseline?.baseSha7)
        assertEquals("B", decoded.amendedSteps.single().second)

        val older = ProjectLandingCandidate.decode(Json.parseToJsonElement("""{"id":"c2","state":"AWAITING_OWNER"}""").jsonObject)!!
        assertNull(older.verification)
        assertNull(older.ownerBriefText)
        assertFalse(older.approvalQueued)
        assertTrue(older.ownerMayMerge)
    }

    /** The frames in Chinese: every word is the catalog's (`projects.landingReview…`, `landingCard…`), names and shas as they are. */
    @Test fun theFramesReadInTheReadersLanguage() {
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        show(n1(brief), l10n = zh)
        node("title").assertTextEquals("◆ " + zh.t(Projects.mergeRecoveryReadyToMerge, mapOf("branch" to "main")))
        node("brief:head").assertTextEquals(zh.t(Projects.landingReviewWhatChangesForYou))
        node("verified-tree").assertTextEquals("✓ " + zh.t(Projects.landingReviewChecksDone, mapOf("count" to 3, "sha" to "4fa1906")) +
            " · " + zh.t(Projects.landingReviewAlreadyOnMain, mapOf("count" to "1")))
        compose.onNodeWithTag("$tag:decline").assertTextEquals(zh.t(Projects.landingReviewDeclineEllipsis))

        show(n1(brief), compact = true, l10n = zh)
        node("line").assertTextEquals(zh.t(Projects.landingReviewWhatChangesLead) + " " + brief)

        show(e2(), l10n = zh)
        node("title").assertTextEquals("◆ " + zh.t(Projects.landingReviewUntrustedTitle))
        node("stages:land").assertTextEquals("◆ " + zh.t(Projects.landingReviewYourDecisionStage))
        compose.onNodeWithText(zh.t(Projects.landingReviewUnfinished, mapOf("count" to 1)), substring = true).assertExists()
        node("steps:criteria:sub").assertTextEquals(zh.t(Projects.landingReviewDidntRun))
        compose.onNodeWithTag("$tag:clear-injection").assertTextEquals(zh.t(Projects.landingReviewLetAgentsContinue))

        show(frameF(), l10n = zh)
        node("title").assertTextEquals("◐ " + zh.t(Projects.landingReviewAgentsFixingTitle))
        node("status").assertTextEquals(zh.t(Projects.landingReviewAgentsFixing))
        node("foot").assertTextEquals(zh.t(Projects.landingReviewNothingForYouNotInNeedsYou))
        compose.onNodeWithText(zh.t(Projects.landingReviewFixingStep, mapOf("step" to gofmt)) + " · " +
            zh.t(Projects.landingReviewStillToRun, mapOf("count" to 2))).assertExists()
        assertNotEquals("Agents fixing", zh.t(Projects.landingReviewAgentsFixing))
    }
}

package io.orbitd.android.core.landing

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.protocol.Wire
import org.junit.Assert.*
import org.junit.Test

/**
 * A check the verifier left without a result, by who holds it (board docs/mocks/landing-card-needs-owner-native step 1, web
 * b8b04b57e7 `noResultLine`), and the evidence tiles a candidate's card draws: one per step and text, none for a step left to the
 * coordinator.
 */
class LandingNoResultTest {
    private val note = "Couldn't run: this verifier has no Mac to reach (the step needs os:darwin), so the menu bar was never opened."

    private fun step(
        id: String = "mac",
        kind: String = LandingPlanStepKinds.AGENT_CHECK,
        status: String = LandingPlanStepStatuses.NEEDS_OWNER,
        evidence: List<String> = emptyList(),
        summary: String? = note,
    ) = ProjectLandingPlanStep(id = id, kind = kind, name = "Check the menu bar sync badge on macOS", status = status,
        summary = summary, evidenceFileIds = evidence)

    private fun candidate(state: String, holder: String? = null, vararg steps: ProjectLandingPlanStep) =
        ProjectLandingCandidate(id = "cand", state = state, reviewHolder = holder, plan = ProjectLandingPlan(steps = steps.toList()))

    @Test fun theCopyIsTheWebsWordForWord() {
        assertEquals("No result", LandingCandidateCopy.noResult)
        assertEquals("No result from the verifier yet", LandingCandidateCopy.noResultYet)
        assertEquals("No result from the verifier · the coordinator is handling it", LandingCandidateCopy.noResultCoordinatorHandles)
        assertEquals("Verifier's note", LandingCandidateCopy.verifierNote)
        assertEquals("Needs a decision", LandingCandidateCopy.needsADecision)
    }

    /** The same words in Chinese: the web's `projects.landingReview…` keys, rendered through [LandingCandidateWords]. */
    @Test fun theLineAndTheTilesReadInTheReadersLanguage() {
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val s = step()
        assertEquals(zh.t(Projects.landingReviewNoResultYet), LandingNoResult.line(candidate(LandingCandidateStates.VERIFYING, null, s), s, true, zh))
        assertEquals(zh.t(Projects.landingReviewNoResultCoordinatorHandles),
            LandingNoResult.line(candidate(LandingCandidateStates.AWAITING_OWNER, LandingReviewHolders.COORDINATOR, s), s, false, zh))
        assertNotEquals(LandingCandidateCopy.noResultYet, LandingCandidateWords(zh).noResultYet)
        val bare = step(id = "bare", status = LandingPlanStepStatuses.FAILED, evidence = listOf("f3"), summary = null)
        assertEquals(zh.t(Projects.landingCardFailingElement),
            LandingNoResult.evidence(candidate(LandingCandidateStates.FAILED, null, bare), true, zh).single().caption)
        assertEquals("${zh.t(Projects.landingCardScreenshot)} +1", LandingNoResult.tileLabel(listOf(" ", "b.png"), zh))
    }

    @Test fun reviewHolderDecodesAndIsNullFromAnOlderServer() {
        val held = Wire.decode("""{"id":"c1","state":"AWAITING_OWNER","reviewHolder":"COORDINATOR"}""".encodeToByteArray(),
            ProjectLandingCandidate.serializer())
        assertEquals(LandingReviewHolders.COORDINATOR, held.reviewHolder)
        val old = Wire.decode("""{"id":"c1","state":"VERIFYING"}""".encodeToByteArray(), ProjectLandingCandidate.serializer())
        assertNull(old.reviewHolder)
    }

    @Test fun onlyAnAgentCheckNeedingOwnerOrInconclusiveIsLeftWithoutAResult() {
        assertTrue(step(status = LandingPlanStepStatuses.NEEDS_OWNER).isLeftWithoutResult)
        assertTrue(step(status = LandingPlanStepStatuses.INCONCLUSIVE).isLeftWithoutResult)
        assertFalse(step(status = LandingPlanStepStatuses.FAILED).isLeftWithoutResult)
        assertFalse(step(status = LandingPlanStepStatuses.PASSED).isLeftWithoutResult)
        assertFalse(step(status = LandingPlanStepStatuses.RUNNING).isLeftWithoutResult)
        assertFalse(step(kind = LandingPlanStepKinds.SHELL).isLeftWithoutResult)
        assertTrue(step(kind = LandingPlanStepKinds.SHELL).needsDecision)
    }

    @Test fun theLineReadsByStageAndWhoHoldsIt() {
        for (status in listOf(LandingPlanStepStatuses.NEEDS_OWNER, LandingPlanStepStatuses.INCONCLUSIVE)) {
            val s = step(status = status)
            // Verifying: with a coordinator nobody holds it yet; with none, the owner decides.
            assertEquals(LandingCandidateCopy.noResultYet, LandingNoResult.line(candidate(LandingCandidateStates.VERIFYING, null, s), s, true))
            assertNull(LandingNoResult.line(candidate(LandingCandidateStates.VERIFYING, null, s), s, false))
            assertEquals(LandingCandidateCopy.noResultYet, LandingNoResult.line(candidate(LandingCandidateStates.JUDGING, null, s), s, true))
            // Awaiting the owner: the holder decides, whatever the project has.
            for (hasCoordinator in listOf(true, false)) {
                assertEquals(LandingCandidateCopy.noResultCoordinatorHandles,
                    LandingNoResult.line(candidate(LandingCandidateStates.AWAITING_OWNER, LandingReviewHolders.COORDINATOR, s), s, hasCoordinator))
                assertNull(LandingNoResult.line(candidate(LandingCandidateStates.AWAITING_OWNER, LandingReviewHolders.OWNER, s), s, hasCoordinator))
                assertNull(LandingNoResult.line(candidate(LandingCandidateStates.AWAITING_OWNER, null, s), s, hasCoordinator))
            }
            // Settled: the line is gone.
            assertNull(LandingNoResult.line(candidate(LandingCandidateStates.DECLINED, LandingReviewHolders.COORDINATOR, s), s, true))
        }
        // Any other step keeps its own row.
        val failed = step(status = LandingPlanStepStatuses.FAILED)
        assertNull(LandingNoResult.line(candidate(LandingCandidateStates.VERIFYING, null, failed), failed, true))
        val shell = step(kind = LandingPlanStepKinds.SHELL)
        assertNull(LandingNoResult.line(candidate(LandingCandidateStates.VERIFYING, null, shell), shell, true))
    }

    @Test fun evidenceMergesOneStepsSameTextEntriesAndSkipsStepsLeftToTheCoordinator() {
        val passed = step(id = "copy", status = LandingPlanStepStatuses.PASSED, summary = "Copy matches the design.",
            evidence = listOf("f1", "f2", "f1", ""))
        val bare = step(id = "bare", status = LandingPlanStepStatuses.FAILED, summary = null, evidence = listOf("f3"))
        val handed = step(id = "mac", evidence = listOf("n1", "n2"))
        val none = step(id = "none", status = LandingPlanStepStatuses.PASSED, evidence = emptyList())

        val verifying = candidate(LandingCandidateStates.VERIFYING, null, passed, bare, handed, none)
        assertEquals(
            listOf(
                LandingEvidenceTile("copy", listOf("f1", "f2"), "Copy matches the design.", failed = false),
                LandingEvidenceTile("bare", listOf("f3"), LandingCandidateCopy.evidenceFailingElement, failed = true),
            ),
            LandingNoResult.evidence(verifying, hasCoordinator = true),
        )
        // No coordinator: the owner decides the check, and its files are evidence for them.
        val owners = LandingNoResult.evidence(verifying, hasCoordinator = false)
        assertEquals(listOf("copy", "bare", "mac"), owners.map { it.stepId })
        assertEquals(LandingEvidenceTile("mac", listOf("n1", "n2"), note, failed = false), owners.last())
        // Held by the coordinator once it waits on a review.
        val held = candidate(LandingCandidateStates.AWAITING_OWNER, LandingReviewHolders.COORDINATOR, passed, handed)
        assertEquals(listOf("copy"), LandingNoResult.evidence(held, hasCoordinator = false).map { it.stepId })
        val inconclusive = step(id = "x", status = LandingPlanStepStatuses.INCONCLUSIVE, summary = null, evidence = listOf("f9"))
        assertTrue(LandingNoResult.evidence(candidate(LandingCandidateStates.AWAITING_OWNER, LandingReviewHolders.OWNER, inconclusive), true)
            .single().failed)
    }

    @Test fun aTileNamesItsCoverAndCountsTheRest() {
        assertNull(LandingNoResult.tileLabel(emptyList()))
        assertEquals("menu-bar.png", LandingNoResult.tileLabel(listOf("menu-bar.png")))
        assertNull(LandingNoResult.tileLabel(listOf(" ")))
        assertEquals("menu-bar.png +2", LandingNoResult.tileLabel(listOf("menu-bar.png", "b.png", "c.png")))
        assertEquals("Screenshot +1", LandingNoResult.tileLabel(listOf("", "b.png")))
    }
}

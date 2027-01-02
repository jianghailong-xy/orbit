package io.orbitd.android.core.landing

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.protocol.Wire
import org.junit.Assert.*
import org.junit.Test

/**
 * A check the verifier left without a result, by who holds it (board docs/mocks/landing-card-needs-owner-native step 1, web
 * b8b04b57e7 `noResultLine`), and the screenshot rows a candidate's card draws: one per check, failed first, none for a step left to
 * the coordinator.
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
    @Test fun theLineAndTheRowsReadInTheReadersLanguage() {
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        val s = step()
        assertEquals(zh.t(Projects.landingReviewNoResultYet), LandingNoResult.line(candidate(LandingCandidateStates.VERIFYING, null, s), s, true, zh))
        assertEquals(zh.t(Projects.landingReviewNoResultCoordinatorHandles),
            LandingNoResult.line(candidate(LandingCandidateStates.AWAITING_OWNER, LandingReviewHolders.COORDINATOR, s), s, false, zh))
        assertNotEquals(LandingCandidateCopy.noResultYet, LandingCandidateWords(zh).noResultYet)
        val bare = step(id = "bare", status = LandingPlanStepStatuses.FAILED, evidence = listOf("f3"), summary = null)
        assertEquals(zh.t(Projects.landingCardFailingElement),
            LandingNoResult.evidence(candidate(LandingCandidateStates.FAILED, null, bare), true, zh).single().conclusion)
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

    @Test fun evidenceIsOneRowPerCheckAndSkipsStepsLeftToTheCoordinator() {
        val passed = step(id = "copy", status = LandingPlanStepStatuses.PASSED, summary = "Copy matches the design.",
            evidence = listOf("f1", "f2", "f1", ""))
        val bare = step(id = "bare", status = LandingPlanStepStatuses.FAILED, summary = null, evidence = listOf("f3"))
        val handed = step(id = "mac", evidence = listOf("n1", "n2"))
        val none = step(id = "none", status = LandingPlanStepStatuses.PASSED, evidence = emptyList())
        val name = "Check the menu bar sync badge on macOS"

        val verifying = candidate(LandingCandidateStates.VERIFYING, null, passed, bare, handed, none)
        assertEquals(
            listOf(
                LandingEvidenceCheck("bare", name, listOf("f3"), LandingCandidateCopy.evidenceFailingElement, LandingEvidenceMark.FAILED),
                LandingEvidenceCheck("copy", name, listOf("f1", "f2"), "Copy matches the design.", LandingEvidenceMark.PASSED),
            ),
            LandingNoResult.evidence(verifying, hasCoordinator = true),
        )
        // No coordinator: the owner decides the check, and its files are evidence for them, after the failed one.
        val owners = LandingNoResult.evidence(verifying, hasCoordinator = false)
        assertEquals(listOf("bare", "mac", "copy"), owners.map { it.stepId })
        assertEquals(LandingEvidenceCheck("mac", name, listOf("n1", "n2"), note, LandingEvidenceMark.NEEDS_DECISION), owners[1])
        // Held by the coordinator once it waits on a review.
        val held = candidate(LandingCandidateStates.AWAITING_OWNER, LandingReviewHolders.COORDINATOR, passed, handed)
        assertEquals(listOf("copy"), LandingNoResult.evidence(held, hasCoordinator = false).map { it.stepId })
    }

    @Test fun failedChecksComeFirstThenDecisionsThenTheRestInThePlansOrder() {
        fun of(id: String, status: String) = step(id = id, status = status, evidence = listOf("file-$id"))
        val mixed = candidate(LandingCandidateStates.AWAITING_OWNER, LandingReviewHolders.OWNER,
            of("p1", LandingPlanStepStatuses.PASSED), of("d1", LandingPlanStepStatuses.INCONCLUSIVE), of("r1", LandingPlanStepStatuses.RUNNING),
            of("f1", LandingPlanStepStatuses.FAILED), of("p2", LandingPlanStepStatuses.FAST_CARRIED), of("d2", LandingPlanStepStatuses.NEEDS_OWNER),
            of("m1", LandingPlanStepStatuses.PREEXISTING), of("f2", LandingPlanStepStatuses.FAILED))
        val rows = LandingNoResult.evidence(mixed, hasCoordinator = true)
        assertEquals(listOf("f1", "f2", "d1", "d2", "p1", "r1", "p2", "m1"), rows.map { it.stepId })
        assertEquals(listOf("✕", "✕", "◆", "◆", "✓", "↻", "✓", "="), rows.map { it.mark.glyph })
    }

    @Test fun aRowPlacesThreeAndCountsTheRestWithoutTheDroppedFiles() {
        fun row(count: Int) = LandingEvidenceCheck("s", "Settings page", (1..count).map { "f$it" }, null, LandingEvidenceMark.PASSED)
        val en = OrbitL10n(UiLanguage.EN)
        assertEquals("1 screenshot", row(1).total(en))
        assertEquals("3 screenshots", row(3).total(en))
        assertEquals(listOf(0, 0, 0, 1, 2), (1..5).map { row(it).hidden })
        assertEquals(listOf("f1", "f2", "f3"), row(5).placed)
        val left = row(5).without(setOf("f2", "other"))!!
        assertEquals("4 screenshots", left.total(en))
        assertEquals(listOf("f1", "f3", "f4"), left.placed)
        assertEquals(1, left.hidden)
        assertNull(row(2).without(setOf("f1", "f2")))
    }

    @Test fun aPictureIsNamedByItsCheckAndItsPlace() {
        val en = OrbitL10n(UiLanguage.EN)
        val row = LandingEvidenceCheck("s", "Settings page", listOf("a", "b"), null, LandingEvidenceMark.FAILED, labels = mapOf("b" to "Dark"))
        assertEquals("Settings page: screenshot 2 of 2", row.pictureLabel("b", en))
        assertEquals("Image 1 of 2", row.copy(name = null).pictureLabel("a", en))
        assertEquals("Settings page", row.viewerName("a"))
        assertEquals("Settings page · Dark", row.viewerName("b"))
        assertNull(row.copy(name = null).viewerName("b"))
    }
}

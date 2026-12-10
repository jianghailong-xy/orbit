package io.orbitd.android.reader

import io.orbitd.android.core.landing.LandingCandidateCopy
import io.orbitd.android.core.landing.LandingPolicyCopy
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Agent-First Landing 3-client copy parity (Web `landingPolicy.ts` -> Swift `LandingPolicyCopy.swift` -> Kotlin).
 * The legacy Landings ledger window (`LandingSessionPage.swift` / `LandingSessionPageView.swift`) was retired in
 * `19079501ce`, matching `3a432a788b` on web and `46a5745dce` on Android.
 */
class LandingSessionCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }
    private val kit = "src/macos/OrbitKit/Sources/OrbitKit/App/"

    // MARK: Agent-First Landing 3-Client Copy Parity (Web -> Swift -> Kotlin, §11.1–11.4, §12 Phase 3)

    private fun webPolicySource(): String = File(root, "src/web/src/lib/landingPolicy.ts").readText()
        .replace(Regex("""['`]\s*\+\s*['`]"""), "")
        .replace(Regex("""\s+"""), " ")

    private fun swiftPolicySource(): String = File(root, "${kit}LandingPolicyCopy.swift").readText()
        .replace(Regex("""\"\s*\+\s*\""""), "")

    private fun assertThreeClientParity(web: String, swift: String, webKey: String, kotlinValue: String) {
        assertTrue("Web landingPolicy.ts drifted on $webKey: expected '$kotlinValue'", web.contains("$webKey: '$kotlinValue',"))
        assertTrue("Swift LandingPolicyCopy.swift drifted on $webKey: expected \"$kotlinValue\"", swift.contains("\"$kotlinValue\""))
    }

    @Test fun agentFirstLandingSettingsCopyMatchesWebAndSwiftByteForByte() {
        val web = webPolicySource()
        val swift = swiftPolicySource()
        listOf(
            "SECTION" to LandingPolicyCopy.sectionTitle,
            "TARGET" to LandingPolicyCopy.targetLabel,
            "TARGET_HINT" to LandingPolicyCopy.topologyHint,
            "TRANSPORT_DIRECT_PR" to LandingPolicyCopy.transportDirectPrFallback,
            "TRANSPORT_GITHUB_PR" to LandingPolicyCopy.transportGithubPr,
            "TRANSPORT_PUSH_AS_ME" to LandingPolicyCopy.transportPushAsMe,
            "AUTHORITY_AUTOMATIC" to LandingPolicyCopy.automatic,
            "AUTHORITY_ASK_OWNER" to LandingPolicyCopy.askMe,
            "AUTHORITY_AUTOMATIC_HINT" to LandingPolicyCopy.automaticHint,
            "AUTHORITY_ASK_OWNER_HINT" to LandingPolicyCopy.askMeHint,
            "POLICY_LABEL" to LandingPolicyCopy.landingPolicyLabel,
            "YOUR_POLICY" to LandingPolicyCopy.yourPolicyBadge,
            "CONFIRMED_AT_START" to LandingPolicyCopy.confirmedAtStart,
            "UNCONFIRMED_DRAFT" to LandingPolicyCopy.notConfirmedYet,
            "EDIT_POLICY" to LandingPolicyCopy.editPolicy,
            "DONE_EDITING" to LandingPolicyCopy.doneEditing,
            "POLICY_PLACEHOLDER" to LandingPolicyCopy.policyPlaceholder,
            "POLICY_HINT" to LandingPolicyCopy.policyWikiHint,
            "HARD_GUARDRAILS" to LandingPolicyCopy.hardGuardrailsLabel,
            "HARD_GUARDRAILS_HINT" to LandingPolicyCopy.hardGuardrailsSub,
            "HARD_GUARDRAILS_NONE" to LandingPolicyCopy.none,
            "GUARDRAIL_REQUIRE_PR" to LandingPolicyCopy.requireGithubPrLabel,
            "GUARDRAIL_ADD_COMMAND" to LandingPolicyCopy.addShellGuardrail,
            "GUARDRAIL_NAME_PLACEHOLDER" to LandingPolicyCopy.guardrailNamePlaceholder,
            "GUARDRAIL_COMMAND_PLACEHOLDER" to LandingPolicyCopy.guardrailCommandPlaceholder,
            "GUARDRAIL_REMOVE" to LandingPolicyCopy.removeGuardrail,
            "LEGACY_MERGE_CHECK_NOTE" to LandingPolicyCopy.legacyGuardrailNote,
        ).forEach { (key, value) -> assertThreeClientParity(web, swift, key, value) }

        assertEquals("Into main", LandingPolicyCopy.intoTarget("main"))
        assertEquals("None", LandingPolicyCopy.guardrailSummary(0, false))
        assertEquals("1 guardrail", LandingPolicyCopy.guardrailSummary(1, false))
        assertEquals("3 guardrails", LandingPolicyCopy.guardrailSummary(3, false))
    }

    @Test fun agentFirstStartCardAndPolicyChangeCopyMatchesWebAndSwiftByteForByte() {
        val web = webPolicySource()
        val swift = swiftPolicySource()
        listOf(
            "COMES_TO_YOU_POLICY" to LandingPolicyCopy.startComesToYou,
            "LANDS_INTO" to LandingPolicyCopy.startLandsInto,
            "AUTHORITY_AUTOMATIC_VALUE" to LandingPolicyCopy.startAutomaticWhenPolicyPasses,
            "AUTHORITY_ASK_OWNER_VALUE" to LandingPolicyCopy.startAskMeBeforeMerging,
            "LANDING_POLICY" to LandingPolicyCopy.landingPolicyLabel,
            "POLICY_PROPOSED" to LandingPolicyCopy.startPolicyProposed,
            "POLICY_CUSTOM" to LandingPolicyCopy.startPolicyCustom,
            "POLICY_NONE" to LandingPolicyCopy.none,
            "POLICY_EDITOR_HINT" to LandingPolicyCopy.startPolicyEditorHint,
            "POLICY_PLACEHOLDER" to LandingPolicyCopy.startPolicyPlaceholder,
            "SEALS_LANDING_POLICY" to LandingPolicyCopy.startSealsLandingPolicy,
            "TAG" to LandingPolicyCopy.changeTag,
            "PRIMARY" to LandingPolicyCopy.changePrimary,
            "DECLINE" to LandingPolicyCopy.changeDecline,
            "KEEP" to LandingPolicyCopy.changeKeep,
            "CHAT" to LandingPolicyCopy.changeChat,
            "DECLINE_PLACEHOLDER" to LandingPolicyCopy.changeDeclinePlaceholder,
            "CURRENT_POLICY" to LandingPolicyCopy.changeCurrentLabel,
            "PROPOSED_POLICY" to LandingPolicyCopy.changeProposedLabel,
            "PROPOSED_AUTHORITY" to LandingPolicyCopy.changeAuthorityLabel,
            "PROPOSED_GUARDRAILS" to LandingPolicyCopy.changeGuardrailsLabel,
            "NO_PREVIOUS_POLICY" to LandingPolicyCopy.changeNoPreviousPolicy,
            "FOOT" to LandingPolicyCopy.changeFoot,
            "STALE" to LandingPolicyCopy.changeStaleNote,
            "APPLIED" to LandingPolicyCopy.changeAppliedOutcome,
            "DECLINED" to LandingPolicyCopy.changeDeclinedOutcome,
        ).forEach { (key, value) -> assertThreeClientParity(web, swift, key, value) }

        assertEquals("Grounded in 1 verified Repo Wiki guide", LandingPolicyCopy.groundedInWikiGuides(1))
        assertEquals("Grounded in 4 verified Repo Wiki guides", LandingPolicyCopy.groundedInWikiGuides(4))
        assertEquals("confirms this criterion & landing policy", LandingPolicyCopy.startFooterCriteriaAndPolicy(1))
        assertEquals("confirms these 3 criteria & landing policy", LandingPolicyCopy.startFooterCriteriaAndPolicy(3))
    }

    @Test fun agentFirstInlineCardAndReceiptCopyMatchesWebAndSwiftByteForByte() {
        val web = webPolicySource()
        val swift = swiftPolicySource()
        listOf(
            "TOOL_LABEL" to LandingCandidateCopy.toolLabel,
            "EXPAND" to LandingCandidateCopy.expand,
            "COLLAPSE" to LandingCandidateCopy.collapse,
            "TRANSCRIPT" to LandingCandidateCopy.transcript,
            "LOG" to LandingCandidateCopy.log,
            "WATCH" to LandingCandidateCopy.watch,
            "REPORT" to LandingCandidateCopy.report,
            "NOTES" to LandingCandidateCopy.notes,
            "SCREENSHOT" to LandingCandidateCopy.screenshot,
            "PR" to LandingCandidateCopy.pr,
            "VIEW_DIFF" to LandingCandidateCopy.viewDiff,
            "OPEN_TASK_SESSION" to LandingCandidateCopy.openTaskSession,
            "CANCEL" to LandingCandidateCopy.cancel,
            "CANCEL_LANDING" to LandingCandidateCopy.cancelLanding,
            "NOT_NOW" to LandingCandidateCopy.notNow,
            "LANDING_BLOCKED" to LandingCandidateCopy.landingBlockedBase,
            "LANDING_BLOCKED_AGENT" to LandingCandidateCopy.landingBlockedAgent,
            "LANDING_BLOCKED_SHELL" to LandingCandidateCopy.landingBlockedShell,
            "LANDING_BLOCKED_CONFLICT" to LandingCandidateCopy.landingBlockedConflict,
            "AWAITING_APPROVAL" to LandingCandidateCopy.awaitingYourApproval,
            "GATE_PASSED" to LandingCandidateCopy.gatePassed,
            "HIGH_RISK_DIFF" to LandingCandidateCopy.highRiskDiff,
            "WIKI_TRAP_MATCHED" to LandingCandidateCopy.wikiTrapMatched,
            "FIXING_IN_AUTHOR" to LandingCandidateCopy.fixingInAuthorSession,
            "POLICY_AGENT_INDEPENDENT" to LandingCandidateCopy.policyAgentIndependentGate,
            "POLICY_AGENT_TURN1" to LandingCandidateCopy.policyAgentTurn1,
            "POLICY_AGENT_TURN2" to LandingCandidateCopy.policyAgentTurn2,
            "POLICY_AGENT_ESCALATED" to LandingCandidateCopy.policyAgentEscalatedDepth,
            "INTENTIONALLY_SKIPPED" to LandingCandidateCopy.intentionallySkippedHead,
            "SMART_CATCH_UP" to LandingCandidateCopy.smartCatchUpPrefix,
            "LIVENESS_HEALTHY_FULL" to LandingCandidateCopy.livenessHealthy,
            "LIVENESS_HEALTHY" to LandingCandidateCopy.livenessHealthyCompact,
            "QUIET_BADGE" to LandingCandidateCopy.badgeQuiet,
            "SHELL_BADGE" to LandingCandidateCopy.badgeShell,
            "AGENT_BADGE" to LandingCandidateCopy.badgeAgent,
            "GITHUB_BADGE" to LandingCandidateCopy.badgeGithub,
            "REUSED_BADGE" to LandingCandidateCopy.badgeReused,
            "VERIFIER_LIVE" to LandingCandidateCopy.readOnlyVerifierLive,
            "PREPARE" to LandingCandidateCopy.stagePrepare,
            "PLAN" to LandingCandidateCopy.stagePlan,
            "VERIFY" to LandingCandidateCopy.stageVerify,
            "JUDGE" to LandingCandidateCopy.stageJudge,
            "LAND" to LandingCandidateCopy.stageLand,
            "APPROVE" to LandingCandidateCopy.stageApprove,
        ).forEach { (key, value) -> assertThreeClientParity(web, swift, key, value) }

        assertEquals("Merge into main", LandingCandidateCopy.mergeInto("main"))
        assertEquals("Landing into main · 3 tasks batched", LandingCandidateCopy.landingInto("main", 3, true))
        assertEquals("Landing into main · 1 task", LandingCandidateCopy.landingInto("main", 1, false))
        assertEquals("Landed into main · 8a4f2c1 · 3 tasks", LandingCandidateCopy.landedInto("main", "8a4f2c1", 3))
        assertEquals("Ready to merge into main · 2 tasks", LandingCandidateCopy.readyToMerge("main", 2))
        assertEquals("Ready for your approval · main", LandingCandidateCopy.readyForApproval("main"))
        assertEquals("Quiet for 15m", LandingCandidateCopy.quietFor(15))
        assertEquals("verified tree 8a4f2c1", LandingCandidateCopy.verifiedTree("8a4f2c1"))
        assertEquals("verified tree 8a4f2c1 == landed tree 8a4f2c1", LandingCandidateCopy.verifiedEqualsLanded("8a4f2c1"))
        assertEquals("All 3 checks verified on tree 8a4f2c1", LandingCandidateCopy.allChecksVerified(3, "8a4f2c1"))
        assertEquals("nothing pushed to main", LandingCandidateCopy.nothingPushedTo("main"))
    }

    @Test fun deadV1LandingUiAndCopyArePrunedAcrossAllThreeClients() {
        listOf(
            "src/web/src/components/ProjectLandingChanges.tsx",
            "src/web/src/components/TaskLandingExempt.tsx",
            "src/macos/OrbitApp/Sources/OrbitApp/Views/LandingMeasuredViews.swift",
            "src/android/app/src/main/kotlin/io/orbitd/android/projects/LandingMeasured.kt",
        ).forEach { path ->
            assertFalse("Dead v1 file must remain deleted: $path", File(root, path).exists())
        }
        val webCheck = File(root, "src/web/src/lib/landingCheck.ts").readText()
        listOf("LANDING_MODE_COPY", "LANDING_CHECK_ORIGIN_COPY", "CHANGES_COPY", "TASK_EXEMPT_COPY").forEach {
            assertFalse("landingCheck.ts still declares pruned $it", webCheck.contains(it))
        }
    }
}

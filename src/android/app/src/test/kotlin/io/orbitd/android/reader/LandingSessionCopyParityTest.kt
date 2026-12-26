package io.orbitd.android.reader

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.landing.LandingCandidateCopy
import io.orbitd.android.core.landing.LandingPolicyCopy
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The merge card's words for a timed-out merge job ([LandingSessionCopy]) are the Swift's and the web's: every fixed word is a literal
 * in OrbitKit's `OwnerItemCards.swift` (`PromotionCards`) and in the web's `projectMerge.ts` / `landingSession.ts`, and the queued-jobs
 * line is the web's `moreJobsQueued`. The agent-first landing copy below is held to web and Swift byte for byte.
 *
 * The landing page and the Landings window these words once shared went on all three clients (web 3a432a788b, Swift 19079501ce,
 * Android 46a5745dce and this test's commit): [thePagesWordsAndTheirModelAreGoneOnAllThreeClients] keeps them gone.
 */
class LandingSessionCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }
    private val kit = "src/macos/OrbitKit/Sources/OrbitKit/App/"
    private val views = "src/macos/OrbitApp/Sources/OrbitApp/Views/"
    private val source = File(root, "${kit}OwnerItemCards.swift").readText()
        // `"a" + "b"` across lines is one sentence to a reader.
        .replace(Regex("\"\\s*\\+\\s*\""), "")
    private val web = listOf("src/web/src/lib/projectMerge.ts", "src/web/src/lib/landingSession.ts").joinToString("\n") { File(root, it).readText() }

    private fun strings(owner: Any): Map<String, String> = owner.javaClass.declaredFields
        .flatMap { field ->
            field.isAccessible = true
            when (val value = runCatching { field.get(owner) }.getOrNull()) {
                is String -> listOf(field.name to value)
                is Map<*, *> -> value.filterValues { it is String }.map { (k, v) -> "${field.name}[$k]" to v as String }
                else -> emptyList()
            }
        }.toMap()

    @Test fun everyWordIsTheSwifts() {
        val missing = strings(LandingSessionCopy).filterValues { !source.contains("\"$it\"") }
        assertTrue("LandingSessionCopy strings not in OwnerItemCards.swift: $missing", missing.isEmpty())
    }

    @Test fun everyWordIsTheWebs() {
        val missing = strings(LandingSessionCopy).filter { (name, value) -> !web.contains("$name: '$value'") && !web.contains("$name = '$value';") }
        assertTrue("LandingSessionCopy strings not in projectMerge.ts / landingSession.ts under their own names: $missing", missing.isEmpty())
    }

    @Test fun theQueuedJobsLineIsTheWebs() {
        assertEquals("+1 job queued", LandingSessionCopy.moreJobsQueued(2))
        assertEquals("+2 jobs queued", LandingSessionCopy.moreJobsQueued(3))
        assertNull(LandingSessionCopy.moreJobsQueued(1))
        assertTrue("projectMerge.ts no longer builds the queued-jobs line",
            web.contains("return t('projects.mergeMoreJobsQueued', { count: others });"))
        assertEquals(en.t(Projects.mergeMoreJobsQueued, mapOf("count" to 1)), LandingSessionCopy.moreJobsQueued(2))
        assertEquals(en.t(Projects.mergeMoreJobsQueued, mapOf("count" to 2)), LandingSessionCopy.moreJobsQueued(3))
        assertTrue(zh.t(Projects.mergeMoreJobsQueued, mapOf("count" to 2)) != LandingSessionCopy.moreJobsQueued(3))
    }

    /** The page's files are gone from the Swift, and the page's model from Android: what is left decodes a landing, nothing draws it. */
    @Test fun thePagesWordsAndTheirModelAreGoneOnAllThreeClients() {
        listOf("${kit}LandingSessionPage.swift", "${kit}LandingSteps.swift", "${views}LandingSessionPageView.swift",
            "${views}ProjectLandingsWindowView.swift", "src/web/src/components/ProjectLandingsWindow.tsx",
            "src/android/app/src/main/kotlin/io/orbitd/android/reader/LandingSteps.kt",
        ).forEach { assertFalse("the landing page's $it is back", File(root, it).exists()) }
        listOf("attemptCard", "outcomeCard", "mergeReceipt", "gates", "menuItems", "headerTitle", "timeoutLine", "pushSentence").forEach { name ->
            assertFalse("LandingSessionModel.$name is back", LandingSessionModel::class.java.declaredMethods.any { it.name == name })
        }
    }

    // MARK: Agent-First Landing 3-Client Copy Parity (Web -> Swift -> Kotlin, §11.1–11.4, §12 Phase 3)

    private fun webPolicySource(): String = File(root, "src/web/src/lib/landingPolicy.ts").readText()
        .replace(Regex("""['`]\s*\+\s*['`]"""), "")
        .replace(Regex("""\s+"""), " ")

    private fun swiftPolicySource(): String = File(root, "${kit}LandingPolicyCopy.swift").readText()
        .replace(Regex("""\"\s*\+\s*\""""), "")

    private val en = OrbitL10n(UiLanguage.EN)
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)

    /** The web draws [webKey] from one catalog key (`WEB_KEY: t('ns.key'),`), the Swift draws the same key, and this end's [kotlinValue]
     * is that key's English. A name two of the web's copy objects both use (`POLICY_PLACEHOLDER`) passes on the one that says it. */
    private fun assertThreeClientParity(web: String, swift: String, webKey: String, kotlinValue: String) {
        // A name that is not copy (the tool's own name, `landing_submit_candidate`) is still one literal on every client.
        if (web.contains("$webKey: '$kotlinValue',")) {
            assertTrue("Swift LandingPolicyCopy.swift drifted on $webKey: expected \"$kotlinValue\"", swift.contains("\"$kotlinValue\""))
            return
        }
        val keys = Regex("""\b$webKey: t\('([a-z]+)\.([A-Za-z0-9]+)'\),""").findAll(web).map { it.destructured }.toList()
        assertTrue("Web landingPolicy.ts drifted on $webKey: it no longer draws a catalog key", keys.isNotEmpty())
        val said = keys.filter { (namespace, name) -> en.t("$namespace.$name") == kotlinValue }
        assertTrue("Web landingPolicy.ts drifted on $webKey: no key it draws says '$kotlinValue'", said.isNotEmpty())
        assertTrue("Swift LandingPolicyCopy.swift drifted on $webKey: it no longer draws ${said.map { "${it.component1()}.${it.component2()}" }}",
            said.any { (_, name) -> Regex("""\.$name\b""").containsMatchIn(swift) })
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

        assertTrue(zh.t(Projects.landingSettingsSection) != LandingPolicyCopy.sectionTitle)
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
            "PROPOSED_POLICY" to LandingPolicyCopy.changeProposedLabel,
            "VIEW_CHANGES" to LandingPolicyCopy.changeViewChanges,
            "VIEW_PROPOSED" to LandingPolicyCopy.changeViewProposed,
            "VIEW_PREVIOUS" to LandingPolicyCopy.changeViewPrevious,
            "TEXT_UNCHANGED" to LandingPolicyCopy.changeTextUnchanged,
            "REASON_LEAD" to LandingPolicyCopy.changeReasonLead,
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
            "FAST_CARRIED_BADGE" to LandingCandidateCopy.badgeFastCarried,
            "QUEUED_TO_LAND" to LandingCandidateCopy.queuedToLand,
            "FAST_CARRIED_RATIONALE" to LandingCandidateCopy.fastCarriedRationale,
        ).forEach { (key, value) -> assertThreeClientParity(web, swift, key, value) }

        val zhCard = io.orbitd.android.core.landing.LandingCandidateWords(zh)
        assertEquals("Queued to land (#2)", LandingCandidateCopy.queuedToLandPos(2))
        assertEquals("Queued to land (#1 · priority)", LandingCandidateCopy.queuedToLandPos(1, priority = true))
        assertEquals("Approved · Queued (#3)", LandingCandidateCopy.approvedQueuedPos(3))
        assertEquals("Fast-carried onto main · rebased 1111111 → 2222222", LandingCandidateCopy.fastCarriedOnto("main", "1111111", "2222222"))
        assertEquals("Carried from verified receipt on 1111111", LandingCandidateCopy.fastCarriedStepDetail("1111111"))
        assertEquals("Owner approval carried · patch unchanged (abcdef12)", LandingCandidateCopy.approvalCarried("abcdef12"))
        assertEquals(zh.t(Projects.landingCardQueuedToLandPos, mapOf("position" to "2")), zhCard.queuedToLandPos(2))
        assertEquals(zh.t(Projects.landingCardQueuedToLandPriorityPos, mapOf("position" to "1")), zhCard.queuedToLandPos(1, priority = true))
        assertEquals(zh.t(Projects.landingCardApprovedQueuedPos, mapOf("position" to "3")), zhCard.approvedQueuedPos(3))
        assertEquals(zh.t(Projects.landingCardFastCarriedOntoRebased, mapOf("branch" to "main", "from" to "1111111", "to" to "2222222")),
            zhCard.fastCarriedOnto("main", "1111111", "2222222"))
        assertEquals(zh.t(Projects.landingCardFastCarriedStepDetail, mapOf("sha" to "1111111")), zhCard.fastCarriedStepDetail("1111111"))
        assertEquals(zh.t(Projects.landingCardApprovalCarriedDigest, mapOf("digest" to "abcdef12")), zhCard.approvalCarried("abcdef12"))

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

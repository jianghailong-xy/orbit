package io.orbitd.android.reader

import io.orbitd.android.core.landing.LandingCandidateCopy
import io.orbitd.android.core.landing.LandingPolicyCopy
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A landing's card, record, menu and receipt in the Landings window say the Swift's words (project rule: Kotlin ⊆ Swift). Every
 * fixed word of [LandingSessionCopy] is a literal in OrbitKit's `LandingSessionPage.swift`, and every built sentence — rendered
 * with sentinels, put back as Swift's own interpolations — is one literal there too.
 *
 * The ⋯ menu's labels are the one deliberate difference: the board's v4 07 frame draws Android's menu in sentence case
 * (`Open task`, `Stop landing`), where the Swift page holds iOS's Title Case (`Open Task`, `Stop Landing`). Those six are
 * compared ignoring case, below, and the rest of the object is compared byte for byte.
 */
class LandingSessionCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }
    private val kit = "src/macos/OrbitKit/Sources/OrbitKit/App/"
    private val views = "src/macos/OrbitApp/Sources/OrbitApp/Views/"
    private val source = listOf("${kit}LandingSessionPage.swift", "${kit}ProjectPage.swift", "${kit}ProjectPageSections.swift",
        "${views}LandingSessionPageView.swift").joinToString("\n") { File(root, it).readText() }
        // `"a" + "b"` across lines is one sentence to a reader.
        .replace(Regex("\"\\s*\\+\\s*\""), "")

    /** The menu's six, as the Swift page declares them: Android folds the first letter, as v4 07 draws it. */
    private val menuCase = mapOf(
        "OPEN_TASK" to "Open Task", "OPEN_SOURCE_SESSION" to "Open Source Session", "OPEN_COORDINATOR" to "Open Coordinator",
        "REVIEW_CARD" to "Review Card", "STOP_LANDING" to "Stop Landing", "CANCEL_MERGE" to "Cancel Merge",
    )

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
        val missing = strings(LandingSessionCopy).filterKeys { it !in menuCase.keys }
            .filterValues { !source.contains("\"$it\"") }
        assertTrue("LandingSessionCopy strings not in the Swift source: $missing", missing.isEmpty())
    }

    /** `Open task` is `Open Task` with its first letter folded — the board's sentence case, not another word. */
    @Test fun theMenusSentenceCaseIsTheBoardsDifferenceAndNothingElse() {
        val words = strings(LandingSessionCopy)
        menuCase.forEach { (field, swift) ->
            val android = words.getValue(field)
            assertEquals("the menu's $field is the Swift word, sentence-cased", swift.lowercase(), android.lowercase())
            assertTrue("the Swift page no longer declares \"$swift\"", source.contains("\"$swift\""))
            assertTrue("the Android menu's $field differs from the board's sentence case",
                android == swift.lowercase().replaceFirstChar(Char::uppercaseChar))
        }
    }

    @Test fun everyBuiltSentenceIsOneSwiftLiteral() {
        fun sentence(rendered: String, vararg values: Pair<String, String>) {
            val template = values.fold(rendered) { text, (from, to) -> text.replace(from, to) }
            assertTrue("the Swift no longer contains \"$template\"", source.contains("\"$template\""))
        }
        sentence(LandingSessionCopy.taskAcceptanceExited("§a", "§b"), "§a" to "\\(code)", "§b" to "\\(expected)")
        sentence(LandingSessionCopy.mayHavePushedAt("§t"), "§t" to "\\(time)")
        assertEquals("+2 jobs queued", LandingSessionCopy.moreJobsQueued(3)); assertNull(LandingSessionCopy.moreJobsQueued(1))
        sentence("+2 jobs queued", "2" to "\\(others)", "jobs" to "job\\(others == 1 ? \"\" : \"s\")")
        sentence(LandingSessionCopy.bytesOmitted(2048), "2048" to "\\(bytes)")
    }

    /** A merge row's receipt (board 03 e) is the Swift's `mergeReceipt`, expression for expression: the heading, the check that
     *  passed on the combined tree, and the tree that landed. */
    @Test fun theMergeReceiptIsTheSwiftsExpression() {
        val page = File(root, "${kit}LandingSessionPage.swift").readText()
        listOf("heading = \"\\(LandingPageCopy.nowOn) \\(main) · \\(plural(promotion.taskIds.count, \"task\"))\"",
            "heading = \"\\(LandingPageCopy.nowOn) \\(main)\"",
            "treeLine = \"\\(LandingPageCopy.landedExactly) \\(String(sha.prefix(7))) · \\(landsAs)\"",
            "checkLine: passed ? \"\\(LandingPageCopy.passedOnTheTree) · \\(duration(ms: durationMs))\" : nil,",
            "if checks.isEmpty {").forEach {
            assertTrue("LandingSessionPage.swift no longer builds the receipt with $it", page.contains(it))
        }
    }

    /** The results that give the status card its red ✕ head are OrbitKit's three, read from the attempt's state, and both draw the
     *  head from it; the budget bar is the same fraction (Swift: the step's seconds over the budget's seconds). */
    @Test fun theFailureStatesAndTheBudgetFractionAreTheSwifts() {
        val page = File(root, "${kit}LandingSessionPage.swift").readText()
        val states = LandingSessionModel.FAILURE_STATES.joinToString(", ") { "\"$it\"" }
        listOf("public static let failureStates = [$states]",
            "stoppedOnFailure: LandingPageCopy.failureStates.contains(attempt.state))",
            "let budget = Double(check.budgetSeconds)\n").forEach {
            assertTrue("LandingSessionPage.swift no longer says $it", page.contains(it))
        }
        val view = File(root, "${views}LandingSessionPageView.swift").readText()
        // Since 308a40d62 the Swift head is one line whose mark is red for a failure or a timeout, as Android's head is.
        assertTrue(view.contains("line(kind: card.stoppedOnFailure || card.timedOut ? .failed : .running,"))
    }

    /** The landing page's own header line and read-only footer went with the page (owner 2026-10-27): the window has its own
     *  footer, in [io.orbitd.android.directory.SessionLandingsCopy]. None of their words is left here, nor in the Swift. */
    @Test fun thePagesHeaderAndFooterWordsAreGone() {
        val page = File(root, "${kit}LandingSessionPage.swift").readText()
        val words = strings(LandingSessionCopy)
        listOf("settled", "Orbit runs this landing — nothing to type here.", "This landing is complete — nothing to type here.",
            "A clean pass merges on its own", "Merging is decided on the merge card").forEach {
            assertFalse("LandingSessionCopy still says \"$it\"", words.containsValue(it))
            assertFalse("LandingSessionPage.swift still says \"$it\"", page.contains("\"$it\""))
        }
        listOf("headerSub", "footer", "nextMergeOpens").forEach { name ->
            assertFalse("LandingSessionModel.$name is still here", LandingSessionModel::class.java.declaredMethods.any { it.name == name })
            assertFalse("LandingSessionCopy.$name is still here", LandingSessionCopy::class.java.declaredMethods.any { it.name == name })
        }
    }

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
            "OPEN_LANDINGS" to LandingCandidateCopy.openLandings,
            "LANDINGS" to LandingCandidateCopy.landings,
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

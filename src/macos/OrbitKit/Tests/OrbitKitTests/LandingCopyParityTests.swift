import Foundation
import XCTest
@testable import OrbitKit

/// A landing's words in the Landings window, the Landings row's and window's own, the entrances', the
/// X-E5 card's and the task page's Landing section, looked up one by one in the web source they were ported from. The web
/// defines them; OrbitKit reads the same sentences to the same readers. A missing counterpart is a
/// FAILURE, never an `XCTSkip`.
final class LandingCopyParityTests: XCTestCase {
    private static let landingPage = "src/web/src/lib/landingSession.ts"
    private static let sessionProjects = "src/web/src/lib/sessionProjects.ts"
    private static let panorama = "src/web/src/components/ProjectPanoramaHeader.tsx"
    private static let progressStatus = "src/web/src/components/ProjectProgressStatus.tsx"
    private static let landTaskStatus = "src/web/src/components/LandTaskStatus.tsx"
    private static let deliveryCard = "src/web/src/components/OpenItemDeliveryCard.tsx"
    private static let projectMerge = "src/web/src/lib/projectMerge.ts"
    private static let landingPolicy = "src/web/src/lib/landingPolicy.ts"
    private static let landingCheck = "src/web/src/lib/landingCheck.ts"
    private static let projectStart = "src/web/src/lib/projectStart.ts"
    private static let sharedProgress = "src/shared/src/project-progress.ts"

    private struct Missing: Error, CustomStringConvertible {
        let file: String
        var description: String {
            "\(file) was not found above this test file. The native landing page is one half of a "
                + "pair; if the web half moved, move this check with it rather than deleting it."
        }
    }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
                    .replacingOccurrences(of: "['`]\\s*\\+\\s*['`]", with: "", options: .regularExpression)
                    .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw Missing(file: relative)
    }

    private func assertSays(_ web: String, _ literal: String, in file: String,
                            line: UInt = #line) {
        XCTAssertTrue(web.contains(literal), "\(file) no longer says \(literal)", line: line)
    }

    /// The owner card's landing doors — their labels, consequences and J12's push half.
    func testTheOwnerCardsLandingDoorsAreTheWebsOwn() throws {
        let web = try source(Self.progressStatus)
        assertSays(web, "ABANDON: '\(ExceptionCards.abandon)',", in: Self.progressStatus)
        for (action, consequence) in ExceptionCards.actionConsequences where action != .openLanding {
            // The map's one-line consequences, each the browser's own sentence.
            assertSays(web, consequence, in: Self.progressStatus)
        }
        assertSays(web, "export const ABANDON_MAY_HAVE_PUSHED = '\(ExceptionCards.abandonMayHavePushed)';",
                   in: Self.progressStatus)
        assertSays(web, "export const ABANDON_FAILED = '\(ExceptionCards.abandonFailed)';",
                   in: Self.progressStatus)
        // §4.6 X-E5: escalated at birth, its heading counts the claim's silence.
        assertSays(web, "'Now yours — no report from the runner'", in: Self.progressStatus)
        assertSays(web, "`Now yours — no report from the runner for ${silent}m`",
                   in: Self.progressStatus)
        assertSays(web, "`Owner: you · ${waited}`", in: Self.progressStatus)
    }

    /// The task page's Landing section: the badge words, `generation N`, `stopped while …`, and the
    /// six fact rows.
    func testTheTaskPagesLandingWordsAreTheWebsOwn() throws {
        let web = try source(Self.landTaskStatus)
        for (state, label) in TaskLandingCopy.labels {
            assertSays(web, "\(state): '\(label)',", in: Self.landTaskStatus)
        }
        assertSays(web, "generation {job.generation}", in: Self.landTaskStatus)
        assertSays(web, "`stopped while ${step}`", in: Self.landTaskStatus)
        assertSays(web, "Task {taskStatus}", in: Self.landTaskStatus)
        assertSays(web, "`On ${main}`", in: Self.landTaskStatus)
        assertSays(web, "Waiting to land: the landing has not been queued yet", in: Self.landTaskStatus)
        assertSays(web, "by an existing receipt.", in: Self.landTaskStatus)
        for label in [TaskLandingCopy.targetLabel, TaskLandingCopy.queueWaitLabel,
                      TaskLandingCopy.queuedLabel, TaskLandingCopy.startedLabel,
                      TaskLandingCopy.heartbeatLabel, TaskLandingCopy.finishedLabel] {
            assertSays(web, "<dt>\(label)</dt>", in: Self.landTaskStatus)
        }
        assertSays(web, "data-liveness=\"LEGACY\"", in: Self.landTaskStatus)
        let panorama = try source(Self.panorama)
        assertSays(panorama, "REPORTS_ONLY_BETWEEN_STEPS", in: Self.panorama)
        XCTAssertEqual(TaskLandingCopy.reportsOnlyBetweenSteps, ProjectPage.landingReportsOnlyBetweenSteps)
    }

    /// The X-E5 card's three lease rows and footer, and the merge card's cancelling words.
    func testTheXE5LeaseRowsAndTheCancellingWordsAreTheWebsOwn() throws {
        let web = try source(Self.progressStatus)
        for label in [ExceptionCards.landingFactLabel, ExceptionCards.runnerFactLabel,
                      ExceptionCards.stepFactLabel] {
            assertSays(web, "<FactRow label=\"\(label)\">", in: Self.progressStatus)
        }
        assertSays(web, "const generation = lease.generation != null ? `generation ${lease.generation}` : null;",
                   in: Self.progressStatus)
        assertSays(web, "reported ? `last report ${reported}` : null",
                   in: Self.progressStatus)
        assertSays(web, "expired ? `lease expired ${expired}` : null",
                   in: Self.progressStatus)
        assertSays(web, "lease.runner ?? 'The runner'", in: Self.progressStatus)
        assertSays(web, "lease.claimGeneration != null ? `claim ${lease.claimGeneration}` : null",
                   in: Self.progressStatus)
        // The round's M is the job kind's (§7.2 V6), never the lease's `checkCount`.
        assertSays(web, "const round = lease.round != null ? landingRoundClause(lease.round, lease.jobKind) : null;",
                   in: Self.progressStatus)
        // The item is escalated at birth: the footer says the wait alone.
        assertSays(web, "if (row.kind === 'LANDING_LEASE_EXPIRED') return `Owner: you · ${waited}`;",
                   in: Self.progressStatus)
        // The hand-close door is the same kind's (web `HAND_CLOSABLE_KINDS`).
        assertSays(web, "'LANDING_LEASE_EXPIRED',", in: Self.progressStatus)
        assertSays(web, "'DELIVERY_REVIEW',", in: Self.progressStatus)

        let merge = try source(Self.projectMerge)
        for (key, word) in [("CANCELLING_THE_MERGE", PromotionCards.cancellingTheMerge),
                            ("TOO_LATE_TO_CANCEL", PromotionCards.tooLateToCancel),
                            ("CANCEL_STOPS_SOON", PromotionCards.cancelStopsSoon),
                            ("CANCEL_MAY_STILL_MERGE", PromotionCards.cancelMayStillMerge),
                            ("CANCEL_REQUESTED", PromotionCards.cancelRequestedLabel),
                            ("STOP_REQUESTED", PromotionCards.stopRequestedClause),
                            ("RERUN_THE_CHECK", PromotionCards.rerunTheCheck),
                            ("RERUN_CHECK_REASON", PromotionCards.rerunCheckReason),
                            ("ABANDON", PromotionCards.abandon)] {
            assertSays(merge, "export const \(key) = '\(word)';", in: Self.projectMerge)
        }
    }

    /// "round N of M": M is the most rounds one claim of the job's kind can run (§7.2 V6), the same
    /// number on both ends, and only a task's landing names it.
    func testTheRoundsPerClaimAreTheWebsOwn() throws {
        let shared = try source(Self.sharedProgress)
        assertSays(shared, "export const LAND_TASK_ROUNDS_PER_CLAIM = \(ProjectPage.landTaskRoundsPerClaim);",
                   in: Self.sharedProgress)
        XCTAssertEqual(ProjectPage.landTaskRoundsPerClaim, 3)
        let panorama = try source(Self.panorama)
        assertSays(panorama, "return kind === 'LAND_TASK' ? `${LANDING_LIVENESS_WORDS.ROUND} ${round} "
                   + "${LANDING_LIVENESS_WORDS.OF} ${LAND_TASK_ROUNDS_PER_CLAIM}` : `${LANDING_LIVENESS_WORDS.ROUND} ${round}`;",
                   in: Self.panorama)
        XCTAssertEqual(ProjectPage.landingRoundClause(2, kind: "LAND_TASK"), "round 2 of 3")
        XCTAssertEqual(ProjectPage.landingRoundClause(1, kind: "CHECK_PROMOTION"), "round 1")
        XCTAssertEqual(ProjectPage.landingRoundClause(1, kind: "LAND_PROMOTION"), "round 1")
        XCTAssertEqual(ProjectPage.landingRoundClause(1, kind: nil), "round 1")
        XCTAssertEqual(ProjectPage.landingRoundClause(1, kind: ""), "round 1")
    }

    /// The task page's cadence: 4 s running, 15 s queued.
    func testTheTaskLandingCadenceMatchesTheWeb() {
        let running = TaskIntegrationView(state: "RUNNING", landTask: LandTaskIntegrationView(
            jobId: "j", state: "RUNNING", targetRef: "r"))
        XCTAssertEqual(TaskLandingCopy.refetchInterval(running), 4)
        let queued = TaskIntegrationView(state: "QUEUED")
        XCTAssertEqual(TaskLandingCopy.refetchInterval(queued), 15)
        XCTAssertNil(TaskLandingCopy.refetchInterval(TaskIntegrationView(state: "ON_UPSTREAM")))
    }

    // MARK: - Agent-First Landing 3-Client Copy Parity (§11.1–11.4, §12 Phase 3)

    /// Settings → `LANDING` copy locked byte-for-byte against `src/web/src/lib/landingPolicy.ts`.
    func testAgentFirstLandingSettingsCopyMatchesWebByteForByte() throws {
        let web = try source(Self.landingPolicy)
        let pairs: [(String, String)] = [
            ("SECTION", LandingSettingsCopy.sectionTitle),
            ("TARGET", LandingSettingsCopy.target),
            ("TARGET_HINT", LandingSettingsCopy.targetHint),
            ("TRANSPORT_DIRECT_PR", LandingSettingsCopy.transportDirectOrPr),
            ("TRANSPORT_GITHUB_PR", LandingSettingsCopy.transportGithubPr),
            ("TRANSPORT_PUSH_AS_ME", LandingSettingsCopy.transportPushAsMe),
            ("AUTHORITY_AUTOMATIC", LandingSettingsCopy.authorityAutomatic),
            ("AUTHORITY_ASK_OWNER", LandingSettingsCopy.authorityAskMe),
            ("AUTHORITY_AUTOMATIC_HINT", LandingSettingsCopy.authorityAutomaticHint),
            ("AUTHORITY_ASK_OWNER_HINT", LandingSettingsCopy.authorityAskMeHint),
            ("POLICY_LABEL", LandingSettingsCopy.landingPolicy),
            ("YOUR_POLICY", LandingSettingsCopy.yourPolicyBadge),
            ("CONFIRMED_AT_START", LandingSettingsCopy.confirmedAtStart),
            ("UNCONFIRMED_DRAFT", LandingSettingsCopy.draftPolicyBadge),
            ("EDIT_POLICY", LandingSettingsCopy.editPolicy),
            ("DONE_EDITING", LandingSettingsCopy.doneEditing),
            ("POLICY_PLACEHOLDER", LandingSettingsCopy.policyPlaceholder),
            ("POLICY_HINT", LandingSettingsCopy.policyWikiHint),
            ("HARD_GUARDRAILS", LandingSettingsCopy.hardGuardrails),
            ("HARD_GUARDRAILS_HINT", LandingSettingsCopy.hardGuardrailsHint),
            ("HARD_GUARDRAILS_NONE", LandingSettingsCopy.hardGuardrailsNone),
            ("GUARDRAIL_REQUIRE_PR", LandingSettingsCopy.requireGithubPr),
            ("GUARDRAIL_ADD_COMMAND", LandingSettingsCopy.addShellGuardrail),
            ("GUARDRAIL_NAME_PLACEHOLDER", LandingSettingsCopy.guardrailNamePlaceholder),
            ("GUARDRAIL_COMMAND_PLACEHOLDER", LandingSettingsCopy.guardrailCommandPlaceholder),
            ("GUARDRAIL_REMOVE", LandingSettingsCopy.removeGuardrail),
            ("LEGACY_MERGE_CHECK_NOTE", LandingSettingsCopy.legacyGuardrailNote),
        ]
        for (key, value) in pairs {
            assertSays(web, "\(key): '\(value)',", in: Self.landingPolicy)
        }
        assertSays(web, "INTO_BRANCH: (branch: string = DEFAULT_MAIN_BRANCH): string => `Into ${branch}`,", in: Self.landingPolicy)
        XCTAssertEqual(LandingSettingsCopy.intoTarget("main"), "Into main")
        assertSays(web, "HARD_GUARDRAILS_COUNT: (count: number): string => `${count} ${count === 1 ? 'guardrail' : 'guardrails'}`,", in: Self.landingPolicy)
        XCTAssertEqual(LandingSettingsCopy.hardGuardrailsCount(0), "None")
        XCTAssertEqual(LandingSettingsCopy.hardGuardrailsCount(1), "1 guardrail")
        XCTAssertEqual(LandingSettingsCopy.hardGuardrailsCount(3), "3 guardrails")
    }

    /// Start Card Landing Policy & `LANDING_POLICY_CHANGE` owner request copy locked byte-for-byte.
    func testAgentFirstStartCardAndPolicyChangeCopyMatchesWebByteForByte() throws {
        let web = try source(Self.landingPolicy)
        let startPairs: [(String, String)] = [
            ("COMES_TO_YOU_POLICY", StartPolicyCopy.comesToYouBody),
            ("LANDS_INTO", StartPolicyCopy.landsInto),
            ("AUTHORITY_AUTOMATIC_VALUE", StartPolicyCopy.automaticWhenPolicyPasses),
            ("AUTHORITY_ASK_OWNER_VALUE", StartPolicyCopy.askMeBeforeMerging),
            ("LANDING_POLICY", StartPolicyCopy.landingPolicy),
            ("POLICY_PROPOSED", StartPolicyCopy.proposed),
            ("POLICY_CUSTOM", StartPolicyCopy.custom),
            ("POLICY_NONE", StartPolicyCopy.none),
            ("POLICY_EDITOR_HINT", StartPolicyCopy.proposedHint),
            ("POLICY_PLACEHOLDER", StartPolicyCopy.policyPlaceholder),
            ("SEALS_LANDING_POLICY", StartPolicyCopy.sealsLandingPolicy),
        ]
        for (key, value) in startPairs {
            assertSays(web, "\(key): '\(value)',", in: Self.landingPolicy)
        }
        XCTAssertEqual(StartPolicyCopy.intoTarget("release"), "Into release")
        assertSays(web, "`Grounded in ${count} verified Repo Wiki ${count === 1 ? 'guide' : 'guides'}`", in: Self.landingPolicy)
        XCTAssertEqual(StartPolicyCopy.groundedInWiki(1), "Grounded in 1 verified Repo Wiki guide")
        XCTAssertEqual(StartPolicyCopy.groundedInWiki(4), "Grounded in 4 verified Repo Wiki guides")

        let changePairs: [(String, String)] = [
            ("TAG", LandingPolicyChangeCopy.tag),
            ("PRIMARY", LandingPolicyChangeCopy.apply),
            ("DECLINE", LandingPolicyChangeCopy.decline),
            ("KEEP", LandingPolicyChangeCopy.keep),
            ("CHAT", LandingPolicyChangeCopy.chat),
            ("DECLINE_PLACEHOLDER", LandingPolicyChangeCopy.declinePlaceholder),
            ("PROPOSED_POLICY", LandingPolicyChangeCopy.proposedPolicy),
            ("VIEW_CHANGES", LandingPolicyChangeCopy.viewChanges),
            ("VIEW_PROPOSED", LandingPolicyChangeCopy.viewProposed),
            ("VIEW_PREVIOUS", LandingPolicyChangeCopy.viewPrevious),
            ("TEXT_UNCHANGED", LandingPolicyChangeCopy.textUnchanged),
            ("REASON_LEAD", LandingPolicyChangeCopy.reasonLead),
            ("PROPOSED_AUTHORITY", LandingPolicyChangeCopy.proposedAuthority),
            ("PROPOSED_GUARDRAILS", LandingPolicyChangeCopy.proposedGuardrails),
            ("NO_PREVIOUS_POLICY", LandingPolicyChangeCopy.noPreviousPolicy),
            ("FOOT", LandingPolicyChangeCopy.foot),
            ("STALE", LandingPolicyChangeCopy.stale),
            ("APPLIED", LandingPolicyChangeCopy.applied),
            ("DECLINED", LandingPolicyChangeCopy.declined),
            ("SHOW_MORE", LandingPolicyChangeCopy.showMore),
            ("SHOW_LESS", LandingPolicyChangeCopy.showLess),
        ]
        for (key, value) in changePairs {
            assertSays(web, "\(key): '\(value)',", in: Self.landingPolicy)
        }
    }

    /// Inline Coordinator Chat Landing Card & Landings Window Receipts copy locked byte-for-byte.
    func testAgentFirstInlineLandingAndReceiptCopyMatchesWebByteForByte() throws {
        let web = try source(Self.landingPolicy)
        let pairs: [(String, String)] = [
            ("TOOL_LABEL", InlineLandingCopy.landingSubmitTitle),
            ("EXPAND", InlineLandingCopy.expand),
            ("COLLAPSE", InlineLandingCopy.collapse),
            ("TRANSCRIPT", InlineLandingCopy.transcriptLink),
            ("LOG", InlineLandingCopy.logLink),
            ("WATCH", InlineLandingCopy.watchLink),
            ("REPORT", InlineLandingCopy.reportLink),
            ("NOTES", InlineLandingCopy.notesLink),
            ("SCREENSHOT", InlineLandingCopy.screenshotLink),
            ("PR", InlineLandingCopy.prLink),
            ("VIEW_DIFF", InlineLandingCopy.viewDiff),
            ("OPEN_TASK_SESSION", InlineLandingCopy.openTaskSession),
            ("CANCEL", InlineLandingCopy.cancel),
            ("CANCEL_LANDING", InlineLandingCopy.cancelLanding),
            ("NOT_NOW", InlineLandingCopy.notNow),
            ("LANDING_BLOCKED", InlineLandingCopy.landingBlocked),
            ("LANDING_BLOCKED_AGENT", InlineLandingCopy.landingBlockedAgent),
            ("LANDING_BLOCKED_SHELL", InlineLandingCopy.landingBlockedShell),
            ("LANDING_BLOCKED_CONFLICT", InlineLandingCopy.landingBlockedConflict),
            ("AWAITING_APPROVAL", InlineLandingCopy.awaitingYourApproval),
            ("GATE_PASSED", InlineLandingCopy.gatePassed),
            ("HIGH_RISK_DIFF", InlineLandingCopy.highRiskDiff),
            ("WIKI_TRAP_MATCHED", InlineLandingCopy.wikiTrapMatched),
            ("FIXING_IN_AUTHOR", InlineLandingCopy.fixingInAuthorSession),
            ("POLICY_AGENT_INDEPENDENT", InlineLandingCopy.policyAgentIndependentGate),
            ("POLICY_AGENT_TURN1", InlineLandingCopy.policyAgentTurn1Plan),
            ("POLICY_AGENT_TURN2", InlineLandingCopy.policyAgentTurn2SignOff),
            ("POLICY_AGENT_ESCALATED", InlineLandingCopy.policyAgentEscalatedDepth),
            ("INTENTIONALLY_SKIPPED", InlineLandingCopy.intentionallySkippedHeader),
            ("SMART_CATCH_UP", InlineLandingCopy.smartCatchUpTitle),
            ("LIVENESS_HEALTHY_FULL", InlineLandingCopy.livenessHealthyReceipt),
            ("LIVENESS_HEALTHY", InlineLandingCopy.livenessHealthy),
            ("QUIET_BADGE", InlineLandingCopy.badgeQuiet),
            ("SHELL_BADGE", InlineLandingCopy.badgeShell),
            ("AGENT_BADGE", InlineLandingCopy.badgeAgent),
            ("GITHUB_BADGE", InlineLandingCopy.badgeGithub),
            ("REUSED_BADGE", InlineLandingCopy.badgeReused),
            ("VERIFIER_LIVE", InlineLandingCopy.readOnlyVerifierLive),
            ("PREPARE", InlineLandingCopy.stagePrepare),
            ("PLAN", InlineLandingCopy.stagePlan),
            ("VERIFY", InlineLandingCopy.stageVerify),
            ("JUDGE", InlineLandingCopy.stageJudge),
            ("LAND", InlineLandingCopy.stageLand),
            ("APPROVE", InlineLandingCopy.stageApprove),
            ("FAST_CARRIED_BADGE", InlineLandingCopy.fastCarriedBadge),
            ("QUEUED_TO_LAND", InlineLandingCopy.queuedToLand),
        ]
        for (key, value) in pairs {
            assertSays(web, "\(key): '\(value)',", in: Self.landingPolicy)
        }
        assertSays(web, "FAST_CARRIED_RATIONALE: \"\(InlineLandingCopy.fastCarriedRationale)\",", in: Self.landingPolicy)
        XCTAssertEqual(InlineLandingCopy.queuedToLandPos(2), "Queued to land (#2)")
        XCTAssertEqual(InlineLandingCopy.queuedToLandPos(1, priority: true), "Queued to land (#1 · priority)")
        XCTAssertEqual(InlineLandingCopy.approvedQueuedPos(3), "Approved · Queued (#3)")
        XCTAssertEqual(InlineLandingCopy.fastCarriedOnto("main", fromBase7: "1111111", toBase7: "2222222"),
                       "Fast-carried onto main · rebased 1111111 → 2222222")
        XCTAssertEqual(InlineLandingCopy.fastCarriedStepDetail("1111111"), "Carried from verified receipt on 1111111")
        XCTAssertEqual(InlineLandingCopy.approvalCarried("abcdef12"), "Owner approval carried · patch unchanged (abcdef12)")
        // Template parity
        XCTAssertEqual(InlineLandingCopy.mergeInto("main"), "Merge into main")
        XCTAssertEqual(InlineLandingCopy.landingIntoTitle("main", taskCount: 3, batched: true), "Landing into main · 3 tasks batched")
        XCTAssertEqual(InlineLandingCopy.landingIntoTitle("main", taskCount: 1, batched: false), "Landing into main · 1 task")
        XCTAssertEqual(InlineLandingCopy.landedIntoTitle("main", sha: "8a4f2c1999", taskCount: 3), "Landed into main · 8a4f2c1 · 3 tasks")
        XCTAssertEqual(InlineLandingCopy.readyToMergeTitle("main", taskCount: 2), "Ready to merge into main · 2 tasks")
        XCTAssertEqual(InlineLandingCopy.readyForApprovalTitle("main"), "Ready for your approval · main")
        XCTAssertEqual(InlineLandingCopy.quietLabel(seconds: 900), "Quiet for 15m")
        XCTAssertEqual(InlineLandingCopy.verifiedTree("8a4f2c1999"), "verified tree 8a4f2c1")
        XCTAssertEqual(InlineLandingCopy.verifiedEqualsLanded("8a4f2c1999"), "verified tree 8a4f2c1 == landed tree 8a4f2c1")
        XCTAssertEqual(InlineLandingCopy.allChecksVerified(count: 3, treeSha: "8a4f2c1999"), "All 3 checks verified on tree 8a4f2c1")
        assertSays(web, "`Merge into ${branch}`", in: Self.landingPolicy)
        assertSays(web, "`Ready for your approval · ${branch}`", in: Self.landingPolicy)
        assertSays(web, "`Quiet for ${Math.max(1, minutes)}m`", in: Self.landingPolicy)
        XCTAssertEqual(CompactLandingCopy.quietNoOutput(seconds: 360), "Quiet · no output for 6m")
        assertSays(web, "`Quiet · no output for ${Math.max(1, minutes)}m`", in: Self.landingPolicy)
        assertSays(web, "`verified tree ${sha7}`", in: Self.landingPolicy)
        assertSays(web, "`verified tree ${treeSha7} == landed tree ${landedTreeSha7}`", in: Self.landingPolicy)
        assertSays(web, "`All ${count} ${count === 1 ? 'check' : 'checks'} verified on tree ${sha7}`", in: Self.landingPolicy)
        assertSays(web, "`nothing pushed to ${branch}`", in: Self.landingPolicy)
    }

    /// The NEEDS_OWNER review and decline words (board landing-card-needs-owner-native, frames C–G), key by key
    /// against web `OWNER_REVIEW_LANDING_COPY` and `COMPACT_LANDING_COPY`.
    func testOwnerReviewLandingCopyMatchesWebByteForByte() throws {
        let web = try source(Self.landingPolicy)
        let pairs: [(String, String)] = [
            ("COORDINATOR_SORTING", OwnerReviewLandingCopy.coordinatorSorting),
            ("COORDINATOR_HANDLING", OwnerReviewLandingCopy.coordinatorHandling),
            ("WHY_IT_STOPPED", OwnerReviewLandingCopy.whyItStopped),
            ("COORDINATOR", OwnerReviewLandingCopy.coordinator),
            ("COORDINATOR_WORKING", OwnerReviewLandingCopy.coordinatorWorking),
            ("OPEN_CONVERSATION", OwnerReviewLandingCopy.openConversation),
            ("NOTHING_TO_DO_YET", OwnerReviewLandingCopy.nothingToDoYet),
            ("DECIDE_MYSELF", OwnerReviewLandingCopy.decideMyself),
            ("NEEDS_A_DECISION", InlineLandingCopy.needsADecision),
            ("WAITS_FOR_CHECK_ABOVE", OwnerReviewLandingCopy.waitsForCheckAbove),
            ("NO_RESULT", InlineLandingCopy.noResult),
            ("NO_RESULT_YET", InlineLandingCopy.noResultYet),
            ("NO_RESULT_COORDINATOR_HANDLES", InlineLandingCopy.noResultCoordinatorHandles),
            ("VERIFIER_NOTE", InlineLandingCopy.verifierNote),
            ("SHOW", OwnerReviewLandingCopy.show),
            ("HIDE", OwnerReviewLandingCopy.hide),
            ("REVIEWER_PLAN_AND_SIGN_OFF", OwnerReviewLandingCopy.reviewerPlanAndSignOff),
            ("NEEDS_YOU", OwnerReviewLandingCopy.needsYou),
            ("COORDINATOR_ASKS", OwnerReviewLandingCopy.coordinatorAsks),
            ("RECOMMENDED", OwnerReviewLandingCopy.recommended),
            ("ANSWER", OwnerReviewLandingCopy.answer),
            ("ANSWER", CompactLandingCopy.answer),
            ("YOUR_ANSWER_STAGE", OwnerReviewLandingCopy.yourAnswerStage),
            ("YOUR_DECISION_STAGE", OwnerReviewLandingCopy.yourDecisionStage),
            ("UNTRUSTED_TITLE", OwnerReviewLandingCopy.untrustedTitle),
            ("UNTRUSTED_LEAD", OwnerReviewLandingCopy.untrustedLead),
            ("UNTRUSTED_TAIL", OwnerReviewLandingCopy.untrustedTail),
            ("DECLINE_ELLIPSIS", OwnerReviewLandingCopy.declineEllipsis),
            ("DECLINE_TITLE", OwnerReviewLandingCopy.declineTitle),
            ("DECLINE_NEEDS_CHANGES", OwnerReviewLandingCopy.declineNeedsChanges),
            ("DECLINE_NEEDS_CHANGES_HINT", OwnerReviewLandingCopy.declineNeedsChangesHint),
            ("DECLINE_DO_NOT_LAND", OwnerReviewLandingCopy.declineDoNotLand),
            ("DECLINE_DO_NOT_LAND_HINT", OwnerReviewLandingCopy.declineDoNotLandHint),
            ("DECLINE_NOTE", OwnerReviewLandingCopy.declineNote),
            ("DECLINE", OwnerReviewLandingCopy.decline),
            ("YOU_DECLINED", OwnerReviewLandingCopy.youDeclined),
            ("DECLINED", OwnerReviewLandingCopy.declined),
            ("COORDINATOR_STOPPED", OwnerReviewLandingCopy.coordinatorStopped),
            ("COORDINATOR_STOPPED_TAIL", OwnerReviewLandingCopy.coordinatorStoppedTail),
            ("COORDINATOR_REVISING", OwnerReviewLandingCopy.coordinatorRevising),
            ("COORDINATOR_REVISING_TAIL", OwnerReviewLandingCopy.coordinatorRevisingTail),
            ("NEW_LANDING", OwnerReviewLandingCopy.newLanding),
            ("COORDINATOR_NOTIFIED", OwnerReviewLandingCopy.coordinatorNotified),
            ("COORDINATOR_NOTIFIED_TAIL", OwnerReviewLandingCopy.coordinatorNotifiedTail),
            ("SHOW_CHECKS", OwnerReviewLandingCopy.showChecks),
            ("HIDE_CHECKS", OwnerReviewLandingCopy.hideChecks),
            // docs/landing-agent-first-design.md §3.4: the Agent First owner frames.
            ("WHAT_CHANGES_FOR_YOU", OwnerReviewLandingCopy.whatChangesForYou),
            ("ON_MAIN_BADGE", OwnerReviewLandingCopy.onMainBadge),
            ("ALREADY_FAILING_ON_MAIN", OwnerReviewLandingCopy.alreadyFailingOnMain),
            ("CANT_MERGE_YET", OwnerReviewLandingCopy.cantMergeYet),
            ("DIDNT_RUN", OwnerReviewLandingCopy.didntRun),
            ("DIDNT_RUN_YET", OwnerReviewLandingCopy.didntRunYet),
            ("LET_AGENTS_CONTINUE", OwnerReviewLandingCopy.letAgentsContinue),
            ("AGENTS_FIXING_TITLE", OwnerReviewLandingCopy.agentsFixingTitle),
            ("AGENTS_FIXING", OwnerReviewLandingCopy.agentsFixing),
            ("AGENTS", OwnerReviewLandingCopy.agents),
            ("NOTHING_FOR_YOU_NOT_IN_NEEDS_YOU", OwnerReviewLandingCopy.nothingForYouNotInNeedsYou),
            ("APPROVED", OwnerReviewLandingCopy.approved),
            ("APPROVED_WAITS_FOR_LINE", OwnerReviewLandingCopy.approvedWaitsForLine),
            ("MOVED_ON", OwnerReviewLandingCopy.movedOn),
            ("MOVED_ON_LINE", OwnerReviewLandingCopy.movedOnLine),
            ("NEWER_LANDING", OwnerReviewLandingCopy.newerLanding),
            ("REPLACED_BY_REVIEWER", OwnerReviewLandingCopy.replacedByReviewer),
        ]
        for (key, value) in pairs {
            // The web quotes a sentence with an apostrophe in double quotes, every other one in single quotes.
            XCTAssertTrue(web.contains("\(key): '\(value)',") || web.contains("\(key): \"\(value)\","),
                          "\(Self.landingPolicy) no longer says \(key) = \(value)")
        }
        XCTAssertEqual(OwnerReviewLandingCopy.shellChecksPassed(1), "1 shell check passed")
        XCTAssertEqual(OwnerReviewLandingCopy.shellChecksPassed(6), "6 shell checks passed")
        XCTAssertEqual(OwnerReviewLandingCopy.oneQuestionBeforeLanding("main"), "One question before landing into main")
        XCTAssertEqual(OwnerReviewLandingCopy.appliesToTree("01e76c4"), "Applies to tree 01e76c4 only")
        XCTAssertEqual(OwnerReviewLandingCopy.declineLead("main"), "Nothing is pushed to main. The coordinator is told your reason.")
        XCTAssertEqual(OwnerReviewLandingCopy.treeNothingPushed("01e76c4", "main"), "tree 01e76c4 · nothing pushed to main")
        assertSays(web, "`${count} shell ${count === 1 ? 'check' : 'checks'} passed`", in: Self.landingPolicy)
        assertSays(web, "`One question before landing into ${branch}`", in: Self.landingPolicy)
        assertSays(web, "`Applies to tree ${sha7} only`", in: Self.landingPolicy)
        assertSays(web, "`Nothing is pushed to ${branch}. The coordinator is told your reason.`", in: Self.landingPolicy)
        assertSays(web, "`tree ${sha7} · nothing pushed to ${branch}`", in: Self.landingPolicy)
        // The Agent First templates, by their output (web `landingPolicy.parity.test.ts` and the Android port).
        XCTAssertEqual(OwnerReviewLandingCopy.failsSameOnMain("30a0a6c", "lint.ts:4 unused"),
                       "Fails the same way on main (30a0a6c): lint.ts:4 unused · not caused by this change")
        XCTAssertEqual(OwnerReviewLandingCopy.failsSameOnMain(nil, nil), "Fails the same way on main · not caused by this change")
        XCTAssertEqual(OwnerReviewLandingCopy.checkingMain(1), "Exit 1 on this tree · checking whether main fails the same way…")
        XCTAssertEqual(OwnerReviewLandingCopy.checkingMain(nil), "Failed on this tree · checking whether main fails the same way…")
        XCTAssertEqual(OwnerReviewLandingCopy.checksDone(7, "4fa1906"), "7 checks done on tree 4fa1906")
        XCTAssertEqual(OwnerReviewLandingCopy.checksDone(1, "4fa1906"), "1 check done on tree 4fa1906")
        XCTAssertEqual(OwnerReviewLandingCopy.alreadyOnMain(1), "1 already failing on main")
        XCTAssertEqual(OwnerReviewLandingCopy.checksDidntRun(1), "1 check didn't run")
        XCTAssertEqual(OwnerReviewLandingCopy.checksDidntRun(3), "3 checks didn't run")
        XCTAssertEqual(OwnerReviewLandingCopy.agentsFixingLine("Unit tests", 2),
                       "Fixing “Unit tests”, then submits a new landing · 2 checks still to run")
        XCTAssertEqual(OwnerReviewLandingCopy.agentsFixingLine(nil, 0), "Fixing the checks, then submits a new landing")
        XCTAssertEqual(OwnerReviewLandingCopy.replacedByStep("Unit tests (web)"), "Replaced by the reviewer with “Unit tests (web)”")
        assertSays(web, "`${count} ${count === 1 ? 'check' : 'checks'} done on tree ${sha7}`", in: Self.landingPolicy)
        assertSays(web, "`${count} already failing on main`", in: Self.landingPolicy)
        assertSays(web, "`${count} ${count === 1 ? \"check didn't\" : \"checks didn't\"} run`", in: Self.landingPolicy)
        assertSays(web, "· not caused by this change`", in: Self.landingPolicy)
        assertSays(web, "· checking whether main fails the same way…`", in: Self.landingPolicy)
        assertSays(web, "`Fixing “${stepName}”, then submits a new landing`", in: Self.landingPolicy)
        assertSays(web, "`Replaced by the reviewer with “${stepName}”`", in: Self.landingPolicy)
    }

    /// Dead v1 landing-check controls and copy constants stay pruned from Web & Apple.
    func testDeadV1LandingControlsAndCopyStayPruned() throws {
        let check = try source(Self.landingCheck)
        for pruned in ["LANDING_MODE_COPY", "LANDING_CHECK_ORIGIN_COPY", "CHANGES_COPY", "TASK_EXEMPT_COPY",
                       "Timeout (seconds)", "Uses merge check", "Who can set it", "Set at start"] {
            XCTAssertFalse(check.contains(pruned), "\(Self.landingCheck) still contains pruned v1 token \(pruned)")
        }
        let start = try source(Self.projectStart)
        for pruned in ["RUN_ESCALATE_AFTER", "RUN_ESCALATE_HINT", "RUN_MERGE_CHECK_TIMEOUT", "RUN_LANDING_CHECK_NOT_USED"] {
            XCTAssertFalse(start.contains(pruned), "\(Self.projectStart) still contains pruned v1 token \(pruned)")
        }
    }
}

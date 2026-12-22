import Foundation

// Agent-First Landing copy constants and pure presentation logic
// (docs/design/agent-first-landing.md §11.1–11.4 and UI mockups 01–05).
// Locked byte-for-byte against `src/web/src/lib/landingPolicy.ts` by `LandingCopyParityTests`.

// MARK: - §11.1 Project Settings -> LANDING

public enum LandingSettingsCopy {
    public static let sectionTitle = "LANDING"
    public static let target = "Target"
    public static let targetHint = "Staging topology is fluid — the coordinator may batch tasks, use a staging branch, or land directly."

    public static let transportDirectOrPr = "Direct push · PR fallback"
    public static let transportGithubPr = "GitHub PR"
    public static let transportPushAsMe = "Push as me"

    public static func intoTarget(_ branch: String) -> String { "Into \(branch)" }
    public static let authorityAutomatic = "Automatic"
    public static let authorityAskMe = "Ask me"
    public static let authorityAutomaticHint = "Merges automatically once an independent Policy Agent verifies the candidate tree against your policy below."
    public static let authorityAskMeHint = "Waits for your approval once an independent Policy Agent verifies the candidate tree against your policy below."

    public static let landingPolicy = "Landing policy"
    public static let yourPolicyBadge = "Your policy"
    public static let draftPolicyBadge = "Not confirmed yet"
    public static let confirmedAtStart = "Confirmed at start"
    public static func confirmed(ago: String?) -> String {
        guard let ago, !ago.isEmpty else { return confirmedAtStart }
        return "\(confirmedAtStart) · \(ago)"
    }
    public static let editPolicy = "Edit policy"
    public static let doneEditing = "Done"
    public static let savePolicy = "Save policy"
    public static let cancelEdit = "Cancel"
    public static let policyPlaceholder = "Describe verification expectations, staging cadence, and high-risk paths…"
    public static let policyEmptyNote = "No landing policy sealed yet. Add rules to govern how the Policy Agent verifies candidates."
    public static let policyWikiHint = "Repo testing commands & known pitfalls are read from verified Repo Wiki. The coordinator cannot edit this policy without your confirmation."

    public static let hardGuardrails = "Hard guardrails"
    public static let hardGuardrailsHint = "Optional floor (e.g. GitHub PR checks or mandatory command)"
    public static let hardGuardrailsNone = "None"
    public static func hardGuardrailsCount(_ count: Int) -> String {
        count == 0 ? hardGuardrailsNone : "\(count) \(count == 1 ? "guardrail" : "guardrails")"
    }
    public static let requireGithubPr = "Require GitHub PR checks"
    public static let requireGithubPrHint = "Always open a GitHub pull request and wait for required checks before merging."
    public static let addShellGuardrail = "Add mandatory command"
    public static let guardrailNamePlaceholder = "Guardrail name (e.g. Migration dry-run)"
    public static let guardrailCommandPlaceholder = "Command (e.g. npm run test:migrations)"
    public static let legacyGuardrailNote = "Legacy merge check guardrail is active until you seal a landing policy."
    public static let removeGuardrail = "Remove"
    public static let saveGuardrails = "Save guardrails"
    public static let policyNotSaved = "Landing policy was not saved"
    public static let policyNotLoaded = "Landing policy could not be loaded"

    /// Workspace transport chip shown beside Target in Settings -> LANDING (§11.1).
    public static func transportChip(policy: ProjectLandingPolicy?,
                                     deliveryMode: DeliveryMode?,
                                     githubPrRequired: Bool = false) -> String {
        if githubPrRequired || policy?.effectiveHardGuardrails.contains(where: { $0 == .requireGithubPr }) == true {
            return transportGithubPr
        }
        if deliveryMode == .agentPush {
            return transportPushAsMe
        }
        return transportDirectOrPr
    }

    public static func authorityHint(_ authority: LandingAuthority) -> String {
        authority == .automatic ? authorityAutomaticHint : authorityAskMeHint
    }
}

// MARK: - §11.2 Start Card Landing Policy

public enum StartPolicyCopy {
    public static let comesToYouBody = "Policy edits, coordinator stalls, and anything the Policy Agent flags as needing human judgment."
    public static let landsInto = "Lands into"
    public static func intoTarget(_ branch: String) -> String { "Into \(branch)" }
    public static let automaticWhenPolicyPasses = "Automatic when policy passes"
    public static let askMeBeforeMerging = "Ask me before merging"
    public static let landingPolicy = "Landing policy"
    public static let proposed = "Proposed"
    public static let custom = "Custom"
    public static let none = "None"
    public static let proposedHint = "Proposed by coordinator for this project’s scope. Press Start to seal it as the immutable landing ruler."
    public static let customHint = "Edited for this project’s scope. Press Start to seal it as the immutable landing ruler."
    public static let policyPlaceholder = "Describe verification rules and staging cadence for this project…"
    public static let sealsLandingPolicy = "& landing policy"

    public static func groundedInWiki(_ count: Int) -> String {
        "Grounded in \(count) verified Repo Wiki \(count == 1 ? "guide" : "guides")"
    }

    public static func authorityValue(_ authority: LandingAuthority) -> String {
        authority == .automatic ? automaticWhenPolicyPasses : askMeBeforeMerging
    }

    /// Footer caption extension confirming both criteria and landing policy (§11.2).
    public static func barCaption(opensCoordinator: Bool, startsNow: [String], criteria: Int,
                                  seal: String, sealsPolicy: Bool) -> String {
        guard sealsPolicy else {
            return StartProject.barCaption(opensCoordinator: opensCoordinator, startsNow: startsNow,
                                           criteria: criteria, seal: seal)
        }
        var parts: [String] = []
        if opensCoordinator { parts.append("opens a coordinator") }
        if !startsNow.isEmpty { parts.append("starts \(StartProject.joinAnd(startsNow)) now") }
        let confirm = criteria == 1
            ? "confirms this criterion & landing policy"
            : "confirms these \(criteria) criteria & landing policy"
        parts.append(confirm)
        if !opensCoordinator { parts.append("seal \(seal)") }
        let joined = parts.joined(separator: " · ")
        return joined.prefix(1).uppercased() + joined.dropFirst()
    }
}

// MARK: - §11.3 & §11.4 Inline Coordinator Chat Card & Landings Receipts

public enum InlineLandingCopy {
    // 5-stage progress strip
    public static let stagePrepare = "Prepare"
    public static let stagePlan = "Plan"
    public static let stageVerify = "Verify"
    public static let stageJudge = "Judge"
    public static let stageLand = "Land"
    public static let stageApprove = "Approve"

    // Headers & badges
    public static let policyAgentIndependentGate = "POLICY AGENT · INDEPENDENT GATE"
    public static let policyAgentEscalatedDepth = "POLICY AGENT · ESCALATED DEPTH"
    public static let policyAgentTurn1Plan = "POLICY AGENT · TURN 1 PLAN"
    public static let policyAgentTurn2SignOff = "POLICY AGENT · TURN 2 SIGN-OFF"
    public static let wikiTrapMatched = "Wiki trap matched"
    public static let highRiskDiff = "High-risk diff"
    public static let awaitingYourApproval = "Awaiting your approval"
    public static let gatePassed = "Gate Passed"
    public static let fixingInAuthorSession = "Fixing in author session"

    // Step modality badges & links
    public static let badgeShell = "SHELL"
    public static let badgeAgent = "AGENT"
    public static let badgeGithub = "GITHUB"
    public static let badgeReused = "REUSED"
    public static let badgeSandbox = "Sandbox"
    public static let sandboxTitleDefault = "Runs in a fresh Orbit sandbox (default image)."
    public static let badgeQuiet = "QUIET"
    public static let transcriptLink = "Transcript"
    public static let logLink = "Log"
    public static let watchLink = "Watch"
    public static let reportLink = "Report"
    public static let notesLink = "Notes"
    public static let screenshotLink = "Screenshot"
    public static let noResult = "No result"
    public static let noResultYet = "No result from the verifier yet"
    public static let noResultCoordinatorHandles = "No result from the verifier · the coordinator is handling it"
    public static let verifierNote = "Verifier's note"
    public static let needsADecision = "Needs a decision"
    public static let prLink = "PR"
    public static let viewDiff = "View diff"
    public static let openTaskSession = "Open task session"
    public static let expand = "Expand"
    public static let collapse = "Collapse"
    public static let details = "Details"
    public static let landingDetails = "Landing details"
    public static func moreRunning(_ count: Int) -> String { "+ \(count) more running" }

    // Actions
    public static let cancel = "Cancel"
    public static let cancelLanding = "Cancel landing"
    public static let notNow = "Not now"
    public static func mergeInto(_ branch: String) -> String { "Merge into \(branch)" }

    // Sections & liveness
    public static let intentionallySkippedHeader = "INTENTIONALLY SKIPPED (DECLARED BY POLICY AGENT)"
    public static let skippedInlinePrefix = "Skipped:"
    public static let smartCatchUpTitle = "Smart Catch-Up"
    public static let livenessHealthy = "liveness healthy"
    public static let noActiveJob = "No active job"
    public static let verificationPending = "Verification pending"
    public static let awaitingJobResult = "Waiting for job result to be applied"
    public static let livenessHealthyReceipt = "Liveness healthy · no static timeout"
    public static let nothingPushedPrefix = "nothing pushed to"
    public static let autoRoutedPrefix = "Auto-routed to task session"
    public static let autoRoutedSuffix = "Fixing on its own branch with the failing screenshot attached. Orbit will re-verify once it commits."
    public static let readOnlyVerifierLive = "Read-only verifier · live"
    public static let reusedFromPrior = "Reused from prior verified receipt"
    public static let fastCarriedBadge = "Fast-carried"
    public static let queuedToLand = "Queued to land"
    public static let fastCarriedRationale = "Upstream changes were disjoint from this candidate's scope; 0 extra checks needed."
    public static func queuedToLandPos(_ pos: Int?, priority: Bool = false) -> String {
        guard let pos, pos > 0 else { return queuedToLand }
        return priority ? "Queued to land (#\(pos) · priority)" : "Queued to land (#\(pos))"
    }
    public static func approvedQueuedPos(_ pos: Int?) -> String {
        guard let pos, pos > 0 else { return "Approved · Queued" }
        return "Approved · Queued (#\(pos))"
    }
    public static func queuedWaitingSubtitle(_ branch: String) -> String {
        "Waiting for another landing on \(branch) to finish."
    }
    public static func approvedQueuedSubtitle(_ branch: String) -> String {
        "Approved — waiting for another landing on \(branch) to finish."
    }
    public static func queuedPrioritySubtitle(_ branch: String) -> String {
        "Caught up with \(branch) — next in line to land."
    }
    public static func fastCarriedOnto(_ branch: String, fromBase7: String? = nil, toBase7: String? = nil) -> String {
        if let fromBase7, let toBase7, !fromBase7.isEmpty, !toBase7.isEmpty {
            return "Fast-carried onto \(branch) · rebased \(fromBase7) → \(toBase7)"
        }
        return "Fast-carried onto \(branch)"
    }
    public static func fastCarriedStepDetail(_ origBase7: String) -> String {
        "Carried from verified receipt on \(origBase7)"
    }
    public static func approvalCarried(_ digest8: String? = nil) -> String {
        if let digest8, !digest8.isEmpty {
            return "Owner approval carried · patch unchanged (\(digest8))"
        }
        return "Owner approval carried · patch unchanged"
    }
    public static let hardGuardrailBadge = "Guardrail"
    public static let mergedIntoPrefix = "Merged into"
    public static let sentToCoordinator = "Sent to coordinator"
    public static let landingSubmitTitle = "landing_submit_candidate"

    public static func stepLeftWithoutResult(_ step: ProjectLandingPlanStep) -> Bool {
        step.kind == .agentCheck && (step.status == .needsOwner || step.status == .inconclusive)
    }

    public static func noResultLine(for step: ProjectLandingPlanStep, candidate: ProjectLandingCandidate,
                                    hasCoordinator: Bool) -> String? {
        guard !candidate.state.isTerminal, stepLeftWithoutResult(step) else { return nil }
        if candidate.state == .awaitingOwner {
            return candidate.reviewHolder == .coordinator ? noResultCoordinatorHandles : nil
        }
        return hasCoordinator ? noResultYet : nil
    }

    public struct EvidenceItem: Equatable, Sendable {
        public let stepId: String
        public let fileIds: [String]
        public let caption: String
        public let isFailure: Bool
    }

    public static func evidenceItems(for candidate: ProjectLandingCandidate, hasCoordinator: Bool) -> [EvidenceItem] {
        (candidate.plan?.steps ?? []).compactMap { step in
            guard noResultLine(for: step, candidate: candidate, hasCoordinator: hasCoordinator) == nil else { return nil }
            var seen = Set<String>()
            let fileIds = step.evidenceFileIds.filter { !$0.isEmpty && seen.insert($0).inserted }
            guard !fileIds.isEmpty else { return nil }
            let isFailure = step.status.isRed
            let caption = step.summary.flatMap { $0.isEmpty ? nil : $0 }
                ?? (isFailure ? "Annotated failing element" : "Verified evidence")
            return EvidenceItem(stepId: step.id, fileIds: fileIds, caption: caption, isFailure: isFailure)
        }
    }

    public static func quietLabel(seconds: Int?) -> String {
        let mins = max(1, (seconds ?? 900) / 60)
        return "Quiet for \(mins)m"
    }

    public static func landingIntoTitle(_ branch: String, taskCount: Int, batched: Bool = true) -> String {
        let tasks = taskCountLabel(taskCount)
        if batched && taskCount > 1 {
            return "Landing into \(branch) · \(tasks) batched"
        }
        return taskCount > 0 ? "Landing into \(branch) · \(tasks)" : "Landing into \(branch)"
    }

    public static func landedIntoTitle(_ branch: String, sha: String? = nil, taskCount: Int) -> String {
        var parts = ["Landed into \(branch)"]
        if let sha, !sha.isEmpty { parts.append(shortSha(sha)) }
        if taskCount > 0 { parts.append(taskCountLabel(taskCount)) }
        return parts.joined(separator: " · ")
    }

    public static func readyToMergeTitle(_ branch: String, taskCount: Int) -> String {
        taskCount > 0
            ? "Ready to merge into \(branch) · \(taskCountLabel(taskCount))"
            : "Ready to merge into \(branch)"
    }

    public static func readyForApprovalTitle(_ branch: String) -> String {
        "Ready for your approval · \(branch)"
    }

    public static let landingBlocked = "Landing blocked"
    public static let landingBlockedAgent = "Landing blocked · Agent check failed"
    public static let landingBlockedShell = "Landing blocked · Shell check failed"
    public static let landingBlockedSandbox = "Landing blocked · Sandbox couldn't run a check"
    public static let landingBlockedConflict = "Landing blocked · Conflict"

    public static func blockedTitle(agentCheckFailed: Bool, failureCode: String? = nil) -> String {
        if failureCode == "STEP_SANDBOX_FAILED" { return landingBlockedSandbox }
        return agentCheckFailed ? landingBlockedAgent : landingBlocked
    }

    /// "2 CPU", "0.5 CPU" — the way web prints a step sandbox's cpu.
    public static func sandboxCPU(_ cpu: Double) -> String {
        cpu == cpu.rounded() ? "\(Int(cpu)) CPU" : "\(cpu) CPU"
    }

    /// The Sandbox badge's detail: a custom image's last path segment and a set cpu ("ci-node:22-bookworm · 2 CPU");
    /// nil for the default image at the default size.
    public static func sandboxDetail(_ sandbox: LandingStepSandbox) -> String? {
        let parts = [sandbox.image.map { $0.split(separator: "/").last.map(String.init) ?? $0 },
                     sandbox.cpu.map(sandboxCPU)].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// The Sandbox badge's hover text, with the full image reference.
    public static func sandboxHelp(_ sandbox: LandingStepSandbox) -> String {
        let full = [sandbox.image, sandbox.cpu.map(sandboxCPU)].compactMap { $0 }
        return full.isEmpty ? sandboxTitleDefault : "Runs in a fresh Orbit sandbox: \(full.joined(separator: " · "))"
    }

    public static func verifiedTree(_ sha: String) -> String {
        "verified tree \(shortSha(sha))"
    }

    public static func verifiedEqualsLanded(_ sha: String) -> String {
        let s = shortSha(sha)
        return "verified tree \(s) == landed tree \(s)"
    }

    public static func allChecksVerified(count: Int, treeSha: String) -> String {
        "All \(count) \(count == 1 ? "check" : "checks") verified on tree \(shortSha(treeSha))"
    }

    public static func taskCountLabel(_ count: Int) -> String {
        "\(count) \(count == 1 ? "task" : "tasks")"
    }

    public static func screenshotsLabel(_ count: Int) -> String {
        "\(count) \(count == 1 ? "screenshot" : "screenshots")"
    }

    public static func smartCatchUpSummary(attempt: Int) -> String {
        "Target branch advanced during verification (catch-up cycle \(attempt)). Rebased onto new tip and ran a delta plan instead of restarting from scratch."
    }

    public static func shortSha(_ sha: String) -> String {
        String(sha.prefix(7))
    }

    public static func shortBranch(_ ref: String) -> String {
        ref.hasPrefix("refs/heads/") ? String(ref.dropFirst("refs/heads/".count)) : ref
    }

    public static func stepDuration(_ step: ProjectLandingPlanStep, now: Date = Date()) -> String? {
        guard let start = step.startedAt.flatMap(RelativeTime.parse) else { return nil }
        let end = step.finishedAt.flatMap(RelativeTime.parse) ?? now
        let secs = max(0, Int(end.timeIntervalSince(start).rounded()))
        if secs < 60 { return "\(secs)s" }
        let mins = secs / 60
        let rem = secs % 60
        return "\(mins)m \(rem)s"
    }

    public static func candidateElapsed(_ candidate: ProjectLandingCandidate, now: Date = Date()) -> String? {
        guard let start = RelativeTime.parse(candidate.createdAt) else { return nil }
        let end = candidate.settledAt.flatMap(RelativeTime.parse) ?? now
        let secs = max(0, Int(end.timeIntervalSince(start).rounded()))
        if secs < 60 { return "\(secs)s" }
        let mins = secs / 60
        let rem = secs % 60
        return "\(mins)m \(rem)s"
    }

    public static func stateBadge(_ candidate: ProjectLandingCandidate, now: Date = Date()) -> String {
        let elapsed = candidateElapsed(candidate, now: now)
        switch candidate.state {
        case .preparing: return elapsed.map { "Preparing · \($0)" } ?? "Preparing"
        case .planning: return elapsed.map { "Planning · \($0)" } ?? "Planning"
        case .verifying: return elapsed.map { "Verifying · \($0)" } ?? "Verifying"
        case .judging: return elapsed.map { "Judging · \($0)" } ?? "Judging"
        case .awaitingOwner: return candidate.approvalQueued ? OwnerReviewLandingCopy.approved : awaitingYourApproval
        case .queuedToLand:
            if candidate.queuedBy == "OWNER" { return approvedQueuedPos(candidate.queuePosition) }
            let priority = candidate.catchUpAttempt > 0 || candidate.catchUpFromId != nil
            return queuedToLandPos(candidate.queuePosition, priority: priority)
        case .landing: return elapsed.map { "Landing · \($0)" } ?? "Landing"
        case .pullRequest: return "Pull Request"
        case .landed: return elapsed.map { "Automatically · \($0)" } ?? gatePassed
        case .conflict: return "Conflict"
        case .failed: return "Failed"
        case .declined: return "Declined"
        case .cancelled: return "Cancelled"
        case .superseded: return "Superseded"
        case .unknown: return "Landing"
        }
    }

    // MARK: 5-stage progress strip model

    public enum StageState: Equatable, Sendable {
        case done
        case active
        case pending
        case failed
        case awaitingOwner
        /// The amber ◆ of a stage that needs a person's judgment, never a failure (web `decision`).
        case decision
        /// The red ◆ of untrusted content only the owner may review (frame E, web `decision-urgent`).
        case decisionUrgent
    }

    public struct StagePill: Equatable, Sendable, Identifiable {
        public let id: String
        public let label: String
        public let state: StageState

        public init(id: String, label: String, state: StageState) {
            self.id = id
            self.label = label
            self.state = state
        }
    }

    /// Computes the 5-stage strip (`Prepare -> Plan -> Verify -> Judge -> Land`/`Approve`) for a candidate.
    public static func stages(for candidate: ProjectLandingCandidate) -> [StagePill] {
        let steps = candidate.currentSteps
        let passedCount = steps.filter { $0.status.isGreen || $0.status == .preexisting }.count
        let totalSteps = steps.count
        let verifyLabel = totalSteps > 0 ? "\(stageVerify) \(passedCount)/\(totalSteps)" : stageVerify
        let judgeLabel: String = {
            if let v = candidate.gateVerdict, v != .unknown {
                return "\(stageJudge) \(v.rawValue)"
            }
            return stageJudge
        }()
        let finalLabel = candidate.state == .awaitingOwner ? stageApprove : stageLand

        func pill(_ id: String, _ label: String, _ state: StageState) -> StagePill {
            StagePill(id: id, label: label, state: state)
        }

        switch candidate.state {
        case .preparing:
            return [
                pill("prepare", stagePrepare, .active),
                pill("plan", stagePlan, .pending),
                pill("verify", verifyLabel, .pending),
                pill("judge", judgeLabel, .pending),
                pill("land", finalLabel, .pending),
            ]
        case .planning:
            return [
                pill("prepare", stagePrepare, .done),
                pill("plan", stagePlan, .active),
                pill("verify", verifyLabel, .pending),
                pill("judge", judgeLabel, .pending),
                pill("land", finalLabel, .pending),
            ]
        case .verifying:
            return [
                pill("prepare", stagePrepare, .done),
                pill("plan", stagePlan, .done),
                pill("verify", verifyLabel, .active),
                pill("judge", judgeLabel, .pending),
                pill("land", finalLabel, .pending),
            ]
        case .judging:
            return [
                pill("prepare", stagePrepare, .done),
                pill("plan", stagePlan, .done),
                pill("verify", verifyLabel, .done),
                pill("judge", judgeLabel, .active),
                pill("land", finalLabel, .pending),
            ]
        case .awaitingOwner:
            return [
                pill("prepare", stagePrepare, .done),
                pill("plan", stagePlan, .done),
                pill("verify", verifyLabel, .done),
                pill("judge", judgeLabel, .done),
                candidate.approvalQueued
                    ? pill("land", stageLand, .pending)
                    : pill("land", stageApprove, .awaitingOwner),
            ]
        case .queuedToLand:
            return [
                pill("prepare", stagePrepare, .done),
                pill("plan", stagePlan, .done),
                pill("verify", verifyLabel, .done),
                pill("judge", judgeLabel, .done),
                pill("land", stageLand, .pending),
            ]
        case .landing, .pullRequest:
            return [
                pill("prepare", stagePrepare, .done),
                pill("plan", stagePlan, .done),
                pill("verify", verifyLabel, .done),
                pill("judge", judgeLabel, .done),
                pill("land", stageLand, .active),
            ]
        case .landed:
            return [
                pill("prepare", stagePrepare, .done),
                pill("plan", stagePlan, .done),
                pill("verify", verifyLabel, .done),
                pill("judge", judgeLabel, .done),
                pill("land", stageLand, .done),
            ]
        case .conflict:
            return [
                pill("prepare", stagePrepare, .failed),
                pill("plan", stagePlan, .pending),
                pill("verify", verifyLabel, .pending),
                pill("judge", judgeLabel, .pending),
                pill("land", stageLand, .pending),
            ]
        case .failed:
            let hasPlan = candidate.plan != nil
            let anyStepFailed = steps.contains { $0.status.isRed }
            let judgeFailed = candidate.gateVerdict == .fail
            return [
                pill("prepare", stagePrepare, .done),
                pill("plan", stagePlan, hasPlan ? .done : .failed),
                pill("verify", verifyLabel, !hasPlan ? .pending : (anyStepFailed ? .failed : .done)),
                pill("judge", judgeLabel, !hasPlan || anyStepFailed ? .pending : (judgeFailed ? .failed : .done)),
                pill("land", stageLand, !hasPlan || anyStepFailed || judgeFailed ? .pending : .failed),
            ]
        case .declined:
            return [
                pill("prepare", stagePrepare, .done),
                pill("plan", stagePlan, .done),
                pill("verify", verifyLabel, .done),
                pill("judge", judgeLabel, .done),
                pill("land", stageApprove, .failed),
            ]
        case .cancelled, .superseded, .unknown:
            let hasPlan = candidate.plan != nil
            return [
                pill("prepare", stagePrepare, candidate.candidateTreeSha != nil ? .done : .pending),
                pill("plan", stagePlan, hasPlan ? .done : .pending),
                pill("verify", verifyLabel, .pending),
                pill("judge", judgeLabel, .pending),
                pill("land", stageLand, .pending),
            ]
        }
    }

    /// The one line the conversation's compact card keeps under its stage chips
    /// (board docs/mocks/landing-card-compact-popup); everything else is in the Details sheet.
    public enum ChatLine: Equatable, Sendable {
        case running(name: String, duration: String?, more: Int)
        case quiet(String)
        case verified(String)
        case failed(String)
        case plain(String)
        /// A bold lead and the sentence after it: "Why it stopped: …", "Coordinator asks …".
        case lead(String, String)
    }

    public static func chatLine(for candidate: ProjectLandingCandidate, now: Date = Date()) -> ChatLine {
        let steps = candidate.currentSteps
        let branch = shortBranch(candidate.upstreamRef)
        let tree = candidate.candidateTreeSha.map(shortSha)
        switch candidate.state {
        case .landed:
            let summary = settledSummaryLine(for: candidate)
            if !summary.isEmpty { return .plain(summary) }
            return candidate.candidateTreeSha.map { .verified(verifiedEqualsLanded($0)) } ?? .plain(gatePassed)
        case .queuedToLand:
            if candidate.queuedBy == "OWNER" { return .plain(approvedQueuedSubtitle(branch)) }
            let priority = candidate.catchUpAttempt > 0 || candidate.catchUpFromId != nil
            return .plain(priority ? queuedPrioritySubtitle(branch) : queuedWaitingSubtitle(branch))
        case .awaitingOwner:
            return OwnerReviewLanding.treeSeal(candidate).map { .verified($0) } ?? .plain(awaitingYourApproval)
        case .failed, .conflict:
            if let step = steps.first(where: { $0.status.isRed }) {
                let summary = step.summary?.split(separator: "\n").first.map(String.init)
                return .failed("✕ \(step.name)\(summary.map { " — \($0)" } ?? "")")
            }
            return .plain([tree.map { "candidate tree \($0)" }, "\(nothingPushedPrefix) \(branch)"]
                .compactMap { $0 }.joined(separator: " · "))
        default:
            if candidate.quiet { return .quiet(CompactLandingCopy.quietNoOutput(seconds: candidate.quietSeconds)) }
            let running = steps.filter { $0.status == .running }
            if let first = running.first {
                return .running(name: first.name, duration: stepDuration(first, now: now), more: running.count - 1)
            }
            return .plain([tree.map { "candidate tree \($0)" }, livenessHealthy].compactMap { $0 }.joined(separator: " · "))
        }
    }

    /// Compact settled summary: `2 Shell ✓ · 1 Agent ✓ (2 screenshots) · Policy Agent signed PASS`.
    public static func settledSummaryLine(for candidate: ProjectLandingCandidate) -> String {
        let steps = candidate.currentSteps
        let shellCount = steps.filter { $0.kind == .shell }.count
        let agentCount = steps.filter { $0.kind == .agentCheck }.count
        let screenshots = steps.flatMap(\.evidenceFileIds).count
        var parts: [String] = []
        if candidate.fastCarried {
            parts.append(fastCarriedOnto(shortBranch(candidate.upstreamRef)))
        }
        if shellCount > 0 { parts.append("\(shellCount) Shell ✓") }
        if agentCount > 0 {
            let suffix = screenshots > 0 ? " (\(screenshotsLabel(screenshots)))" : ""
            parts.append("\(agentCount) Agent ✓\(suffix)")
        }
        if let verdict = candidate.gateVerdict, verdict != .unknown {
            parts.append("Policy Agent signed \(verdict.rawValue)")
        }
        return parts.joined(separator: " · ")
    }
}

// MARK: - Owner review of a NEEDS_OWNER landing and its decline (board landing-card-needs-owner-native, frames C–G)

/// Web `OWNER_REVIEW_LANDING_COPY`, word for word (`landingPolicy.parity.test.ts` locks it across the three clients;
/// the few words step 1 already drew stay in `InlineLandingCopy`).
public enum OwnerReviewLandingCopy {
    public static let coordinatorSorting = "Coordinator is sorting out one check"
    public static let coordinatorHandling = "Coordinator handling"
    public static let whyItStopped = "Why it stopped:"
    public static let coordinator = "Coordinator"
    public static let coordinatorWorking = "Reading the reviewer's report · will fix the plan or ask you one question"
    public static let openConversation = "Open conversation"
    public static let nothingToDoYet = "Nothing for you to do yet"
    public static let decideMyself = "Decide myself"
    // NEEDS_A_DECISION, NO_RESULT, NO_RESULT_YET, NO_RESULT_COORDINATOR_HANDLES and VERIFIER_NOTE are InlineLandingCopy's.
    public static let waitsForCheckAbove = "Waits for the check above"
    public static func shellChecksPassed(_ count: Int) -> String { "\(count) shell \(count == 1 ? "check" : "checks") passed" }
    public static let show = "Show"
    public static let hide = "Hide"
    public static let reviewerPlanAndSignOff = "Reviewer's plan and sign-off"
    public static func oneQuestionBeforeLanding(_ branch: String) -> String { "One question before landing into \(branch)" }
    public static let needsYou = "Needs you"
    public static let coordinatorAsks = "Coordinator asks"
    public static let recommended = "Recommended"
    public static func appliesToTree(_ sha7: String) -> String { "Applies to tree \(sha7) only" }
    public static let answer = "Answer"
    public static let yourAnswerStage = "Your answer"
    public static let yourDecisionStage = "Your decision"
    public static let untrustedTitle = "The diff tried to steer the reviewer"
    public static let untrustedLead = "The diff tried to steer the reviewer."
    public static let untrustedTail = "Agents don't handle this one; only you decide."
    public static let declineEllipsis = "Decline…"
    public static let declineTitle = "Decline this landing?"
    public static func declineLead(_ branch: String) -> String { "Nothing is pushed to \(branch). The coordinator is told your reason." }
    public static let declineNeedsChanges = "Needs changes"
    public static let declineNeedsChangesHint = "The coordinator revises it and submits a new landing."
    public static let declineDoNotLand = "Don't land this work"
    public static let declineDoNotLandHint = "The coordinator stops and won't resubmit."
    public static let declineNote = "Add a note (optional)"
    public static let decline = "Decline"
    public static let youDeclined = "You declined this landing"
    public static let declined = "Declined"
    public static let coordinatorStopped = "Coordinator stopped."
    public static let coordinatorStoppedTail = "It won't resubmit this work."
    public static let coordinatorRevising = "Coordinator is revising"
    public static let coordinatorRevisingTail = "the plan after your “Needs changes”."
    public static let newLanding = "New landing"
    public static let coordinatorNotified = "Coordinator notified."
    public static let coordinatorNotifiedTail = "It has your reason and decides what to do next."
    public static let showChecks = "Show checks"
    public static let hideChecks = "Hide checks"
    public static func treeNothingPushed(_ sha7: String, _ branch: String) -> String { "tree \(sha7) · nothing pushed to \(branch)" }
    // docs/landing-agent-first-design.md §3.4 (board docs/mocks/landing-agent-first).
    public static let whatChangesForYou = "What changes for you"
    public static let onMainBadge = "On main"
    public static let alreadyFailingOnMain = "Already failing on main"
    public static func failsSameOnMain(_ sha7: String?, _ detail: String?) -> String {
        "Fails the same way on main\(sha7.map { " (\($0))" } ?? "")\(detail.map { ": \($0)" } ?? "") · not caused by this change"
    }
    public static func checkingMain(_ exitCode: Int?) -> String {
        "\(exitCode.map { "Exit \($0) on this tree" } ?? "Failed on this tree") · checking whether main fails the same way…"
    }
    public static func checksDone(_ count: Int, _ sha7: String) -> String { "\(count) \(count == 1 ? "check" : "checks") done on tree \(sha7)" }
    public static func alreadyOnMain(_ count: Int) -> String { "\(count) already failing on main" }
    public static func checksDidntRun(_ count: Int) -> String { "\(count) \(count == 1 ? "check didn't" : "checks didn't") run" }
    public static let cantMergeYet = "so this tree can't be merged yet."
    public static let didntRun = "Didn't run"
    public static let didntRunYet = "Didn't run yet · runs on the fixed landing"
    public static let letAgentsContinue = "It's safe · let agents continue"
    public static let agentsFixingTitle = "Agents are fixing a check before this can land"
    public static let agentsFixing = "Agents fixing"
    public static let agents = "Agents"
    public static func agentsFixingLine(_ stepName: String?, _ toRun: Int) -> String {
        [stepName.map { "Fixing “\($0)”, then submits a new landing" } ?? "Fixing the checks, then submits a new landing",
         toRun > 0 ? "\(toRun) \(toRun == 1 ? "check" : "checks") still to run" : nil].compactMap { $0 }.joined(separator: " · ")
    }
    public static let nothingForYouNotInNeedsYou = "Nothing for you to do · not in Needs you"
    // design §3.6 / §10: a queued approval, a landing that moved on, and a step the reviewer replaced.
    public static let approved = "Approved"
    public static let approvedWaitsForLine = "Approved · lands after the landing ahead"
    public static let movedOn = "This landing moved on"
    public static let movedOnLine = "A newer landing of this work took its place."
    public static let newerLanding = "Newer landing"
    public static let replacedByReviewer = "Replaced by the reviewer"
    public static func replacedByStep(_ stepName: String) -> String { "Replaced by the reviewer with “\(stepName)”" }
}

/// Web `COMPACT_LANDING_COPY`: the compact chat card's own words (board landing-card-compact-popup).
public enum CompactLandingCopy {
    public static let answer = "Answer"
    /// The compact card's quiet badge (board landing-card-compact-popup, H3).
    public static func quietNoOutput(seconds: Int?) -> String {
        "Quiet · no output for \(max(1, (seconds ?? 900) / 60))m"
    }
}

/// Who an `AWAITING_OWNER` candidate is in front of, as the card draws it (web `OwnerReviewMode`):
/// `coordinator` (C) — the coordinator holds it and has asked nothing yet; `question` (D) — it holds it and a
/// question bound to it is open; `untrusted` (E1/E2) — the owner holds it because the gate saw untrusted content;
/// `ownerReview` (N1, web `decision`) — the owner holds a mergeable candidate: a NEEDS_OWNER verdict for any other
/// reason, or a PASS that carries a brief for the owner ("What changes for you").
public enum OwnerReviewMode: Equatable, Sendable {
    case coordinator
    case question
    case untrusted
    case ownerReview
}

/// One owner button on an `AWAITING_OWNER` candidate, in the order the card draws them (design §2.4).
public enum OwnerLandingButton: Equatable, Sendable {
    case decline
    /// E2's "It's safe · let agents continue".
    case clearInjection
    case merge
}

/// What the coordinator did with a decline (frame G), from the server's own fields.
public enum LandingDeclinedNext: Equatable, Sendable {
    case stopped
    case revising
    case notified
}

public enum OwnerReviewLanding {
    /// Web `ownerReviewMode`: null for anything else, including a PASS with no brief that waits on the owner's approval.
    public static func mode(for candidate: ProjectLandingCandidate, boundQuestion: ProjectOpenItemRow?) -> OwnerReviewMode? {
        guard candidate.state == .awaitingOwner else { return nil }
        if candidate.reviewHolder == .coordinator { return boundQuestion != nil ? .question : .coordinator }
        if candidate.needsOwnerReason == .promptInjection { return .untrusted }
        // A queued approval keeps its decision frame: the card then says it lands after the landing ahead.
        if !candidate.ownerMayMerge && !candidate.approvalQueued { return nil }
        if candidate.gateVerdict == .needsOwner { return .ownerReview }
        if candidate.gateVerdict == .pass && candidate.ownerBriefText != nil { return .ownerReview }
        return nil
    }

    /// The owner buttons the server's `ownerActions` allows (web `candidateOwnerActions`): a drawn button is never
    /// refused, so there is no Merge when `ownerActions.merge` is false or an approval is already queued.
    public static func ownerButtons(for candidate: ProjectLandingCandidate) -> [OwnerLandingButton] {
        guard candidate.state == .awaitingOwner else { return [] }
        var buttons: [OwnerLandingButton] = []
        if candidate.ownerMayDecline { buttons.append(.decline) }
        if candidate.ownerMayClearInjection { buttons.append(.clearInjection) }
        if candidate.ownerMayMerge { buttons.append(.merge) }
        return buttons
    }

    /// Whether the conversation's landing card waits on the owner's own press, so the conversation's
    /// capsule counts it and a tap scrolls to it, as it does an approval: an `AWAITING_OWNER` candidate
    /// with a button to press. Not one whose approval is already queued (the owner has answered), nor
    /// one the coordinator holds — its bound question is that conversation's own card, counted there.
    public static func waitsOnOwner(_ candidate: ProjectLandingCandidate) -> Bool {
        candidate.reviewHolder != .coordinator && !candidate.approvalQueued
            && !ownerButtons(for: candidate).isEmpty
    }

    /// The tree seal (web `treeSeal`, design §3.4), without its ✓: only once every check is done, naming the reds
    /// already on main; nil with no tree or unfinished checks. An older server sends no verification: "verified tree".
    public static func treeSeal(_ candidate: ProjectLandingCandidate) -> String? {
        guard let tree = candidate.candidateTreeSha.map(InlineLandingCopy.shortSha) else { return nil }
        guard let verification = candidate.verification else { return InlineLandingCopy.verifiedTree(tree) }
        guard verification == .complete else { return nil }
        let steps = candidate.currentSteps
        if steps.isEmpty { return InlineLandingCopy.verifiedTree(tree) }
        let preexisting = steps.filter { $0.status == .preexisting }.count
        return OwnerReviewLandingCopy.checksDone(steps.count, tree)
            + (preexisting > 0 ? " · \(OwnerReviewLandingCopy.alreadyOnMain(preexisting))" : "")
    }

    /// E2: the checks an untrusted landing never ran (its verification INCOMPLETE), 0 otherwise.
    public static func unfinishedInjectionCount(_ candidate: ProjectLandingCandidate, mode: OwnerReviewMode?) -> Int {
        guard mode == .untrusted, candidate.verification == .incomplete else { return 0 }
        return candidate.currentSteps.filter(\.status.neverRan).count
    }

    /// E2's banner tail: "2 checks didn't run, so this tree can't be merged yet."; nil on E1 and every other frame.
    public static func unfinishedInjectionLine(_ candidate: ProjectLandingCandidate, mode: OwnerReviewMode?) -> String? {
        let unrun = unfinishedInjectionCount(candidate, mode: mode)
        return unrun > 0 ? "\(OwnerReviewLandingCopy.checksDidntRun(unrun)), \(OwnerReviewLandingCopy.cantMergeYet)" : nil
    }

    /// The line under a check that never ran: behind the red above, unrun on an incomplete tree, or to run on the
    /// agents' fixed landing (frame F); nil for a step that ran. `folded` is whether the card draws the board's folds.
    public static func waitLine(for step: ProjectLandingPlanStep, candidate: ProjectLandingCandidate, folded: Bool) -> String? {
        let incomplete = candidate.verification == .incomplete
        if candidate.isAgentsFixing, step.status.neverRan { return OwnerReviewLandingCopy.didntRunYet }
        if incomplete, step.status.neverRan, folded { return OwnerReviewLandingCopy.didntRun }
        if folded, step.status == .skippedUpstreamFail { return OwnerReviewLandingCopy.waitsForCheckAbove }
        return nil
    }

    /// A PREEXISTING step's line ("Fails the same way on main (30a0a6c): … · not caused by this change"), or the
    /// line of a failing shell step while main is being checked; nil otherwise.
    public static func baselineLine(for step: ProjectLandingPlanStep) -> String? {
        if step.status == .preexisting {
            let base = step.baseline?.baseSha7.isEmpty == false ? step.baseline?.baseSha7 : nil
            let detail = [step.baseline?.summary, step.summary]
                .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.first { !$0.isEmpty }
            return OwnerReviewLandingCopy.failsSameOnMain(base, detail)
        }
        if step.baseline?.outcome == "RUNNING" { return OwnerReviewLandingCopy.checkingMain(step.exitCode) }
        return nil
    }

    /// Frame F's coordinator row: who fixes it and what is left to run.
    public static func agentsFixingDetail(_ candidate: ProjectLandingCandidate) -> String {
        let steps = candidate.currentSteps
        return OwnerReviewLandingCopy.agentsFixingLine(steps.first { $0.status.isRed }?.name,
                                                       steps.filter(\.status.neverRan).count)
    }

    /// Frame F's and the moved-on card's foot line: the tree and that nothing was pushed.
    public static func nothingPushedLine(_ candidate: ProjectLandingCandidate) -> String {
        let branch = InlineLandingCopy.shortBranch(candidate.upstreamRef)
        return candidate.candidateTreeSha.map { OwnerReviewLandingCopy.treeNothingPushed(InlineLandingCopy.shortSha($0), branch) }
            ?? "\(InlineLandingCopy.nothingPushedPrefix) \(branch)"
    }

    /// Web `boundLandingQuestion`: the open coordinator question bound to this candidate, if any.
    public static func boundQuestion(in rows: [ProjectOpenItemRow], candidateId: String) -> ProjectOpenItemRow? {
        rows.first { $0.kind == .coordinatorQuestion && $0.question != nil && $0.landingApproval?.candidateId == candidateId }
    }

    /// Web `stepNeedsDecision`: a step that stopped for a person's judgment rather than failing.
    public static func stepNeedsDecision(_ step: ProjectLandingPlanStep) -> Bool {
        step.status == .needsOwner || step.status == .inconclusive
    }

    /// Web `stepWaitsUpstream`: a step that never ran because one before it stopped.
    public static func stepWaitsUpstream(_ step: ProjectLandingPlanStep) -> Bool {
        step.status == .skippedUpstreamFail
    }

    /// Web `ownerReviewStagePills`: Judge is the amber ◆ that stopped it, and the last stage says what it waits on.
    public static func stages(for candidate: ProjectLandingCandidate, mode: OwnerReviewMode) -> [InlineLandingCopy.StagePill] {
        // A signed PASS that waits on the owner's approval (N1) keeps "✓ Judge PASS → Approve".
        if mode == .ownerReview && candidate.gateVerdict == .pass { return InlineLandingCopy.stages(for: candidate) }
        return InlineLandingCopy.stages(for: candidate).map { pill in
            switch pill.id {
            case "judge":
                return .init(id: pill.id, label: InlineLandingCopy.stageJudge, state: .decision)
            case "land":
                if candidate.approvalQueued {
                    return .init(id: pill.id, label: InlineLandingCopy.stageLand, state: .pending)
                }
                switch mode {
                case .coordinator: return .init(id: pill.id, label: InlineLandingCopy.stageLand, state: .pending)
                case .question: return .init(id: pill.id, label: OwnerReviewLandingCopy.yourAnswerStage, state: .decision)
                case .untrusted: return .init(id: pill.id, label: OwnerReviewLandingCopy.yourDecisionStage, state: .decisionUrgent)
                case .ownerReview: return .init(id: pill.id, label: OwnerReviewLandingCopy.yourDecisionStage, state: .decision)
                }
            default:
                return pill
            }
        }
    }

    /// The card's title in a review mode (web `reviewTitle`): N1 is "Ready to merge into main · 11 tasks".
    public static func title(_ mode: OwnerReviewMode, branch: String, taskCount: Int = 0) -> String {
        switch mode {
        case .coordinator: return OwnerReviewLandingCopy.coordinatorSorting
        case .question: return OwnerReviewLandingCopy.oneQuestionBeforeLanding(branch)
        case .untrusted: return OwnerReviewLandingCopy.untrustedTitle
        case .ownerReview: return InlineLandingCopy.readyToMergeTitle(branch, taskCount: taskCount)
        }
    }

    /// The status pill in a review mode.
    public static func pill(_ mode: OwnerReviewMode) -> String {
        mode == .coordinator ? OwnerReviewLandingCopy.coordinatorHandling : OwnerReviewLandingCopy.needsYou
    }

    /// Web `firstSentence`: the text up to its first sentence end, without the stop.
    public static func firstSentence(_ text: String?) -> String? {
        guard let trimmed = text?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
        var sentence = trimmed
        var index = trimmed.startIndex
        while index < trimmed.endIndex {
            let next = trimmed.index(after: index)
            if ".!?".contains(trimmed[index]), index > trimmed.startIndex,
               next == trimmed.endIndex || trimmed[next].isWhitespace {
                sentence = String(trimmed[...index])
                break
            }
            index = next
        }
        if let last = sentence.last, ".!?".contains(last) { sentence.removeLast() }
        return sentence
    }

    /// "Why it stopped": the gate's summary, else the deciding step's note — its first sentence when the
    /// coordinator handles that step (web `why`).
    public static func why(_ candidate: ProjectLandingCandidate, hasCoordinator: Bool = false) -> String? {
        if let summary = candidate.gateSummary?.trimmingCharacters(in: .whitespacesAndNewlines), !summary.isEmpty {
            return summary
        }
        guard let step = candidate.plan?.steps.first(where: stepNeedsDecision) else { return nil }
        if InlineLandingCopy.noResultLine(for: step, candidate: candidate, hasCoordinator: hasCoordinator) != nil {
            return firstSentence(step.summary)
        }
        let note = step.summary?.trimmingCharacters(in: .whitespacesAndNewlines)
        return note?.isEmpty == false ? note : nil
    }

    /// The compact card's one line in a review mode or after a decline (web `compact`), nil when it has none.
    public static func chatLine(for candidate: ProjectLandingCandidate, mode: OwnerReviewMode?,
                                question: String?) -> InlineLandingCopy.ChatLine? {
        if candidate.state == .declined { return .plain(nothingPushedLine(candidate)) }
        if candidate.isAgentsFixing { return .plain(OwnerReviewLandingCopy.nothingForYouNotInNeedsYou) }
        guard let mode else { return nil }
        if mode == .untrusted { return .failed(OwnerReviewLandingCopy.untrustedLead) }
        if mode == .question, let question { return .lead(OwnerReviewLandingCopy.coordinatorAsks, question) }
        if mode == .ownerReview {
            if let brief = candidate.ownerBriefText { return .lead("\(OwnerReviewLandingCopy.whatChangesForYou):", brief) }
            return treeSeal(candidate).map { .verified($0) }
        }
        return why(candidate).map { .lead(OwnerReviewLandingCopy.whyItStopped, $0) }
    }

    /// The decline's `reason`: the kind's own words, then the owner's note (web `DeclineLandingDialog`).
    public static func declineReason(kind: LandingDeclineReasonKind, note: String) -> String {
        let label = kind == .doNotLand ? OwnerReviewLandingCopy.declineDoNotLand : OwnerReviewLandingCopy.declineNeedsChanges
        let trimmed = note.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? label : "\(label): \(trimmed)"
    }

    /// "You declined this landing · 10:23".
    public static func declinedTitle(_ candidate: ProjectLandingCandidate, now: Date = Date()) -> String {
        guard let at = candidate.settledAt.flatMap({ OwnerConfirmations.receiptTime($0, now: now) }) else {
            return OwnerReviewLandingCopy.youDeclined
        }
        return "\(OwnerReviewLandingCopy.youDeclined) · \(at)"
    }

    public static func declinedNext(_ candidate: ProjectLandingCandidate) -> LandingDeclinedNext {
        if candidate.declineReasonKind == .doNotLand { return .stopped }
        if candidate.replacedByCandidateId?.isEmpty == false { return .revising }
        return .notified
    }

    /// Web Q4: every passed shell check folds into one row once there are two or more of them; one that fails the
    /// same way on main stays on its own row.
    public static func foldedShellSteps(_ steps: [ProjectLandingPlanStep]) -> [ProjectLandingPlanStep]? {
        let shell = steps.filter { $0.kind == .shell }
        let passed = shell.filter(\.status.isGreen)
        guard passed.count >= 2, shell.allSatisfy({ $0.status.isGreen || $0.status == .preexisting }) else { return nil }
        return passed
    }

    /// The folded shell row's total time, as web `formatDurationSeconds` writes it; nil with none recorded.
    public static func totalDuration(_ steps: [ProjectLandingPlanStep]) -> String? {
        let seconds = steps.reduce(0.0) { sum, step in
            guard let start = step.startedAt.flatMap(RelativeTime.parse),
                  let end = step.finishedAt.flatMap(RelativeTime.parse) else { return sum }
            return sum + end.timeIntervalSince(start)
        }
        guard seconds > 0 else { return nil }
        let safe = Int(seconds.rounded())
        if safe < 60 { return "\(safe)s" }
        return safe % 60 == 0 ? "\(safe / 60)m" : "\(safe / 60)m \(safe % 60)s"
    }

    /// The folded reviewer row's one-line summary: the plan's first sentence and the verdict.
    public static func reviewerSummary(_ candidate: ProjectLandingCandidate) -> String {
        [firstSentence(candidate.plan?.rationale),
         candidate.gateVerdict.map { "verdict \($0.rawValue)" }].compactMap { $0 }.joined(separator: " · ")
    }
}

// MARK: - Compact iOS Hybrid Card & Tabbed Audit Sheet Presentation

public enum InlineLandingCompact {
    public enum AuditTab: String, Identifiable, CaseIterable, Sendable {
        case policy
        case steps
        case skipped

        public var id: String { rawValue }
    }

    public struct StepGroups: Equatable, Sendable {
        public let passed: [ProjectLandingPlanStep]
        public let active: [ProjectLandingPlanStep]
        public let queued: [ProjectLandingPlanStep]

        public init(passed: [ProjectLandingPlanStep],
                    active: [ProjectLandingPlanStep],
                    queued: [ProjectLandingPlanStep]) {
            self.passed = passed
            self.active = active
            self.queued = queued
        }

        public var totalCount: Int { passed.count + active.count + queued.count }

        /// Fold completed and queued rows into 1-line disclosures once a plan has more than 2 steps;
        /// active/failing/needs-owner steps are never folded.
        public var foldsPassed: Bool { !passed.isEmpty && (totalCount > 2 || passed.count >= 2) }
        public var foldsQueued: Bool { !queued.isEmpty && (totalCount > 2 || queued.count >= 2) }
    }

    public static let fullReceiptLink = "Full receipt"
    public static let reviewLink = "Review"
    public static let doneButton = "Done"
    public static let reusedTag = "Reused"
    public static let wikiTrapShort = "Wiki trap"
    public static let policyReviewSummary = "Policy rationale & plan"

    public static func groupSteps(_ steps: [ProjectLandingPlanStep]) -> StepGroups {
        var passed: [ProjectLandingPlanStep] = []
        var active: [ProjectLandingPlanStep] = []
        var queued: [ProjectLandingPlanStep] = []
        for step in steps {
            if step.status.isGreen {
                passed.append(step)
            } else if step.status == .running || step.status.isRed || step.status == .needsOwner {
                active.append(step)
            } else {
                queued.append(step)
            }
        }
        return StepGroups(passed: passed, active: active, queued: queued)
    }

    public static func availableTabs(for candidate: ProjectLandingCandidate) -> [AuditTab] {
        var tabs: [AuditTab] = []
        let hasPolicy = candidate.plan != nil
            || (candidate.gateSummary?.isEmpty == false && candidate.gateVerdict != nil)
        let hasSteps = !(candidate.plan?.steps.isEmpty ?? true) || candidate.pullRequest != nil
        let hasSkipped = !(candidate.plan?.explicitlySkipped.isEmpty ?? true)
        if hasPolicy { tabs.append(.policy) }
        if hasSteps { tabs.append(.steps) }
        if hasSkipped { tabs.append(.skipped) }
        return tabs.isEmpty ? [.steps] : tabs
    }

    public static func tabTitle(_ tab: AuditTab, candidate: ProjectLandingCandidate) -> String {
        switch tab {
        case .policy:
            let findings = candidate.plan?.staticDiffFindings.count ?? 0
            return findings > 0 ? "Policy (\(findings))" : "Policy"
        case .steps:
            let steps = candidate.plan?.steps ?? []
            if steps.isEmpty { return "Steps" }
            let passed = steps.filter { $0.status.isGreen }.count
            return "Steps (\(passed)/\(steps.count))"
        case .skipped:
            let count = candidate.plan?.explicitlySkipped.count ?? 0
            return count > 0 ? "Skipped (\(count))" : "Skipped"
        }
    }

    public static func compactTitle(branch: String, taskCount: Int,
                                    state: ProjectLandingCandidateState,
                                    agentCheckFailed: Bool, failureCode: String? = nil) -> String {
        switch state {
        case .landed:
            return InlineLandingCopy.landedIntoTitle(branch, taskCount: taskCount)
        case .awaitingOwner:
            return InlineLandingCopy.readyForApprovalTitle(branch)
        case .conflict, .failed:
            return InlineLandingCopy.blockedTitle(agentCheckFailed: agentCheckFailed, failureCode: failureCode)
        default:
            return InlineLandingCopy.landingIntoTitle(branch, taskCount: taskCount, batched: false)
        }
    }

    public static func auditSheetTitle(candidate: ProjectLandingCandidate, branch: String) -> String {
        if let tree = candidate.candidateTreeSha, !tree.isEmpty {
            return "Landing Audit · \(InlineLandingCopy.shortSha(tree))"
        }
        return "Landing into \(branch)"
    }

    public static func passedFoldLabel(_ steps: [ProjectLandingPlanStep]) -> (primary: String, detail: String?) {
        let reused = steps.filter { $0.status == .reused }.count
        let detail = reused > 0 ? "(\(reused) reused)" : nil
        return ("\(steps.count) passed", detail)
    }

    public static func queuedFoldLabel(_ steps: [ProjectLandingPlanStep]) -> (primary: String, detail: String?) {
        let shell = steps.filter { $0.kind == .shell }.count
        let agent = steps.filter { $0.kind == .agentCheck }.count
        var parts: [String] = []
        if shell > 0 { parts.append("\(shell) shell") }
        if agent > 0 { parts.append("\(agent) agent") }
        let detail = parts.isEmpty ? nil : "· \(parts.joined(separator: ", "))"
        return ("\(steps.count) queued", detail)
    }

    public static func findingsCountLabel(_ count: Int) -> String {
        "\(count) \(count == 1 ? "static finding" : "static findings")"
    }

    public static func staticDiffFindingsHeader(_ count: Int) -> String {
        "STATIC DIFF FINDINGS (\(count))"
    }

    public static func skippedRowLabel(_ count: Int) -> String {
        "\(count) \(count == 1 ? "check" : "checks") intentionally skipped"
    }

    /// Shortens reused receipt UUID strings (e.g. `Reused verified receipt a7ece36e-e5b7-...`)
    /// so compact step rows stay single-line without a 36-char UUID wrap.
    public static func compactStepSubtitle(_ step: ProjectLandingPlanStep) -> String? {
        if step.status == .reused {
            if let reusedId = step.reusedStepId, !reusedId.isEmpty {
                return "Verified receipt \(String(reusedId.prefix(8)))"
            }
            if let summary = step.summary, summary.hasPrefix("Reused verified receipt ") {
                let tail = summary.dropFirst("Reused verified receipt ".count)
                    .trimmingCharacters(in: CharacterSet(charactersIn: ". "))
                if !tail.isEmpty {
                    return "Verified receipt \(String(tail.prefix(8)))"
                }
                return "Verified receipt"
            }
            return step.summary?.isEmpty == false ? step.summary : InlineLandingCopy.reusedFromPrior
        }
        if let summary = step.summary, !summary.isEmpty { return summary }
        if step.kind == .agentCheck && step.status == .running {
            return InlineLandingCopy.readOnlyVerifierLive
        }
        return step.spec?.command ?? step.why
    }
}

// MARK: - §9.3 LANDING_POLICY_CHANGE Owner Request Copy

public enum LandingPolicyChangeCopy {
    public static let tag = "LANDING POLICY"
    public static let apply = "Confirm policy update"
    public static let decline = "Decline"
    public static let keep = "Keep it"
    public static let chat = "Chat about this"
    public static let declinePlaceholder = "Why? The coordinator reads this."
    public static let applied = "Landing policy updated"
    public static let declined = "Declined landing policy change"
    public static let showMore = "Show more"
    public static let showLess = "Show less"
    public static let stale = "The landing policy changed since this proposal was filed."
    public static let proposedPolicy = "Proposed policy"
    public static let viewChanges = "Changes"
    public static let viewProposed = "Proposed"
    public static let viewPrevious = "Previous"
    public static let textUnchanged = "Policy text unchanged"
    public static let reasonLead = "Coordinator says"
    public static let proposedAuthority = "Proposed merge setting for main"
    public static let proposedGuardrails = "Hard guardrails"
    public static let noPreviousPolicy = "No policy sealed yet."
    public static let foot = "Only you can edit a project’s sealed landing policy. Confirming bumps the policy revision and applies to future candidates."
    public static let reason = "Why"

    public static func outcomeLine(_ request: OwnerRequest) -> String {
        let note = request.resolutionNote?.trimmingCharacters(in: .whitespacesAndNewlines)
        switch request.state {
        case .done: return applied
        case .declined: return note.map { $0.isEmpty ? "Declined" : "Declined: “\($0)”" } ?? "Declined"
        case .expired: return "Expired before anyone answered"
        case .withdrawn: return note.map { $0.isEmpty ? "Withdrawn" : "Withdrawn: “\($0)”" } ?? "Withdrawn"
        case .pending: return ""
        }
    }
}

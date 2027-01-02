import Foundation

// Agent-First Landing copy constants and pure presentation logic
// (docs/design/agent-first-landing.md §11.1–11.4 and UI mockups 01–05).
// Every word is a shared catalog key (`projects.landing…`); `LandingCopyParityTests` holds the keys to the web's
// `src/web/src/lib/landingPolicy.ts`. Each table's `Words` reads one UI language; the static members are English.

private typealias PK = OrbitL10n.Projects

// MARK: - §11.1 Project Settings -> LANDING

public enum LandingSettingsCopy {
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }
        private func w(_ key: String) -> String { l10n.t(key) }

        public var sectionTitle: String { w(PK.landingSettingsSection) }
        public var target: String { w(PK.landingSettingsTarget) }
        public var targetHint: String { w(PK.landingSettingsTargetHint) }
        public var transportDirectOrPr: String { w(PK.landingSettingsTransportDirectPr) }
        public var transportGithubPr: String { w(PK.landingSettingsTransportGithubPr) }
        public var transportPushAsMe: String { w(PK.landingSettingsTransportPushAsMe) }
        public func intoTarget(_ branch: String) -> String { l10n.t(PK.landingIntoBranch, ["branch": .text(branch)]) }
        public var authorityAutomatic: String { w(PK.landingSettingsAuthorityAutomatic) }
        public var authorityAskMe: String { w(PK.landingSettingsAuthorityAskOwner) }
        public var authorityAutomaticHint: String { w(PK.landingSettingsAuthorityAutomaticHint) }
        public var authorityAskMeHint: String { w(PK.landingSettingsAuthorityAskOwnerHint) }
        public var landingPolicy: String { w(PK.landingSettingsPolicyLabel) }
        public var yourPolicyBadge: String { w(PK.landingSettingsYourPolicy) }
        public var draftPolicyBadge: String { w(PK.landingSettingsUnconfirmedDraft) }
        public var confirmedAtStart: String { w(PK.landingSettingsConfirmedAtStart) }
        public func confirmed(ago: String?) -> String {
            guard let ago, !ago.isEmpty else { return confirmedAtStart }
            return "\(confirmedAtStart) · \(ago)"
        }
        public var editPolicy: String { w(PK.landingSettingsEditPolicy) }
        public var doneEditing: String { w(OrbitL10n.Common.done) }
        public var savePolicy: String { w(PK.landingSettingsSavePolicy) }
        public var cancelEdit: String { w(OrbitL10n.Common.cancel) }
        public var policyPlaceholder: String { w(PK.landingSettingsPolicyPlaceholder) }
        public var policyEmptyNote: String { w(PK.landingSettingsPolicyEmptyNote) }
        public var policyWikiHint: String { w(PK.landingSettingsPolicyHint) }
        public var hardGuardrails: String { w(PK.landingSettingsHardGuardrails) }
        public var hardGuardrailsHint: String { w(PK.landingSettingsHardGuardrailsHint) }
        public var hardGuardrailsNone: String { w(OrbitL10n.Common.none) }
        public func hardGuardrailsCount(_ count: Int) -> String {
            count == 0 ? hardGuardrailsNone : l10n.t(PK.landingSettingsHardGuardrailsCount, ["count": .number(count)])
        }
        public var requireGithubPr: String { w(PK.landingSettingsGuardrailRequirePr) }
        public var requireGithubPrHint: String { w(PK.landingSettingsRequirePrHint) }
        public var addShellGuardrail: String { w(PK.landingSettingsGuardrailAddCommand) }
        public var guardrailNamePlaceholder: String { w(PK.landingSettingsGuardrailNamePlaceholder) }
        public var guardrailCommandPlaceholder: String { w(PK.landingSettingsGuardrailCommandPlaceholder) }
        public var legacyGuardrailNote: String { w(PK.landingSettingsLegacyMergeCheckNote) }
        public var removeGuardrail: String { w(PK.landingSettingsGuardrailRemove) }
        public var saveGuardrails: String { w(PK.landingSettingsSaveGuardrails) }
        public var policyNotSaved: String { w(PK.landingSettingsPolicyNotSaved) }
        public var policyNotLoaded: String { w(PK.landingSettingsPolicyNotLoaded) }

        /// Workspace transport chip shown beside Target in Settings -> LANDING (§11.1).
        public func transportChip(policy: ProjectLandingPolicy?, deliveryMode: DeliveryMode?,
                                  githubPrRequired: Bool = false) -> String {
            if githubPrRequired || policy?.effectiveHardGuardrails.contains(where: { $0 == .requireGithubPr }) == true {
                return transportGithubPr
            }
            if deliveryMode == .agentPush {
                return transportPushAsMe
            }
            return transportDirectOrPr
        }

        public func authorityHint(_ authority: LandingAuthority) -> String {
            authority == .automatic ? authorityAutomaticHint : authorityAskMeHint
        }
    }

    static let en = Words(OrbitL10n(.en))

    public static var sectionTitle: String { en.sectionTitle }
    public static var target: String { en.target }
    public static var targetHint: String { en.targetHint }
    public static var transportDirectOrPr: String { en.transportDirectOrPr }
    public static var transportGithubPr: String { en.transportGithubPr }
    public static var transportPushAsMe: String { en.transportPushAsMe }
    public static func intoTarget(_ branch: String) -> String { en.intoTarget(branch) }
    public static var authorityAutomatic: String { en.authorityAutomatic }
    public static var authorityAskMe: String { en.authorityAskMe }
    public static var authorityAutomaticHint: String { en.authorityAutomaticHint }
    public static var authorityAskMeHint: String { en.authorityAskMeHint }
    public static var landingPolicy: String { en.landingPolicy }
    public static var yourPolicyBadge: String { en.yourPolicyBadge }
    public static var draftPolicyBadge: String { en.draftPolicyBadge }
    public static var confirmedAtStart: String { en.confirmedAtStart }
    public static func confirmed(ago: String?) -> String { en.confirmed(ago: ago) }
    public static var editPolicy: String { en.editPolicy }
    public static var doneEditing: String { en.doneEditing }
    public static var savePolicy: String { en.savePolicy }
    public static var cancelEdit: String { en.cancelEdit }
    public static var policyPlaceholder: String { en.policyPlaceholder }
    public static var policyEmptyNote: String { en.policyEmptyNote }
    public static var policyWikiHint: String { en.policyWikiHint }
    public static var hardGuardrails: String { en.hardGuardrails }
    public static var hardGuardrailsHint: String { en.hardGuardrailsHint }
    public static var hardGuardrailsNone: String { en.hardGuardrailsNone }
    public static func hardGuardrailsCount(_ count: Int) -> String { en.hardGuardrailsCount(count) }
    public static var requireGithubPr: String { en.requireGithubPr }
    public static var requireGithubPrHint: String { en.requireGithubPrHint }
    public static var addShellGuardrail: String { en.addShellGuardrail }
    public static var guardrailNamePlaceholder: String { en.guardrailNamePlaceholder }
    public static var guardrailCommandPlaceholder: String { en.guardrailCommandPlaceholder }
    public static var legacyGuardrailNote: String { en.legacyGuardrailNote }
    public static var removeGuardrail: String { en.removeGuardrail }
    public static var saveGuardrails: String { en.saveGuardrails }
    public static var policyNotSaved: String { en.policyNotSaved }
    public static var policyNotLoaded: String { en.policyNotLoaded }

    /// Workspace transport chip shown beside Target in Settings -> LANDING (§11.1).
    public static func transportChip(policy: ProjectLandingPolicy?,
                                     deliveryMode: DeliveryMode?,
                                     githubPrRequired: Bool = false) -> String {
        en.transportChip(policy: policy, deliveryMode: deliveryMode, githubPrRequired: githubPrRequired)
    }

    public static func authorityHint(_ authority: LandingAuthority) -> String { en.authorityHint(authority) }
}

// MARK: - §11.2 Start Card Landing Policy

public enum StartPolicyCopy {
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }
        private func w(_ key: String) -> String { l10n.t(key) }

        public var comesToYouBody: String { w(PK.landingStartComesToYouPolicy) }
        public var landsInto: String { w(PK.landingStartLandsInto) }
        public func intoTarget(_ branch: String) -> String { l10n.t(PK.landingIntoBranch, ["branch": .text(branch)]) }
        public var automaticWhenPolicyPasses: String { w(PK.landingStartAuthorityAutomaticValue) }
        public var askMeBeforeMerging: String { w(PK.landingStartAuthorityAskOwnerValue) }
        public var landingPolicy: String { w(PK.landingStartLandingPolicy) }
        public var proposed: String { w(PK.landingStartPolicyProposed) }
        public var custom: String { w(PK.landingStartPolicyCustom) }
        public var none: String { w(OrbitL10n.Common.none) }
        public var proposedHint: String { w(PK.landingStartPolicyEditorHint) }
        public var customHint: String { w(PK.landingStartPolicyCustomHint) }
        public var policyPlaceholder: String { w(PK.landingStartPolicyPlaceholder) }
        public var sealsLandingPolicy: String { w(PK.landingStartSealsLandingPolicy) }
        public func groundedInWiki(_ count: Int) -> String {
            l10n.t(PK.landingStartGroundedInWiki, ["count": .number(count)])
        }
        public func authorityValue(_ authority: LandingAuthority) -> String {
            authority == .automatic ? automaticWhenPolicyPasses : askMeBeforeMerging
        }
    }

    static let en = Words(OrbitL10n(.en))

    public static var comesToYouBody: String { en.comesToYouBody }
    public static var landsInto: String { en.landsInto }
    public static func intoTarget(_ branch: String) -> String { en.intoTarget(branch) }
    public static var automaticWhenPolicyPasses: String { en.automaticWhenPolicyPasses }
    public static var askMeBeforeMerging: String { en.askMeBeforeMerging }
    public static var landingPolicy: String { en.landingPolicy }
    public static var proposed: String { en.proposed }
    public static var custom: String { en.custom }
    public static var none: String { en.none }
    public static var proposedHint: String { en.proposedHint }
    public static var customHint: String { en.customHint }
    public static var policyPlaceholder: String { en.policyPlaceholder }
    public static var sealsLandingPolicy: String { en.sealsLandingPolicy }

    public static func groundedInWiki(_ count: Int) -> String { en.groundedInWiki(count) }

    public static func authorityValue(_ authority: LandingAuthority) -> String { en.authorityValue(authority) }

    /// Footer caption extension confirming both criteria and landing policy (§11.2).
    public static func barCaption(opensCoordinator: Bool, startsNow: [String], criteria: Int,
                                  seal: String, sealsPolicy: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard sealsPolicy else {
            return StartProject.barCaption(opensCoordinator: opensCoordinator, startsNow: startsNow,
                                           criteria: criteria, seal: seal, l10n: l10n)
        }
        var parts: [String] = []
        if opensCoordinator { parts.append(l10n.t(PK.startBarOpensCoordinator)) }
        if !startsNow.isEmpty {
            parts.append(l10n.t(PK.startBarStartsNow, ["tasks": .text(StartProject.joinAnd(startsNow, l10n: l10n))]))
        }
        parts.append(l10n.t(PK.startBarConfirmsPolicy, ["count": .number(criteria)]))
        if !opensCoordinator { parts.append(l10n.t(PK.startBarSeal, ["seal": .text(seal)])) }
        let joined = parts.joined(separator: " · ")
        return joined.prefix(1).uppercased() + joined.dropFirst()
    }
}

// MARK: - §11.3 & §11.4 Inline Coordinator Chat Card & Landings Receipts

public enum InlineLandingCopy {
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }
        private func w(_ key: String) -> String { l10n.t(key) }

        // 5-stage progress strip
        public var stagePrepare: String { w(PK.landingCardPrepare) }
        public var stagePlan: String { w(PK.landingCardPlan) }
        public var stageVerify: String { w(PK.landingCardVerify) }
        public var stageJudge: String { w(PK.landingCardJudge) }
        public var stageLand: String { w(PK.landingCardLand) }
        public var stageApprove: String { w(PK.landingCardApprove) }

        // Headers & badges
        public var policyAgentIndependentGate: String { w(PK.landingCardPolicyAgentIndependent) }
        public var policyAgentEscalatedDepth: String { w(PK.landingCardPolicyAgentEscalated) }
        public var policyAgentTurn1Plan: String { w(PK.landingCardPolicyAgentTurn1) }
        public var policyAgentTurn2SignOff: String { w(PK.landingCardPolicyAgentTurn2) }
        public var wikiTrapMatched: String { w(PK.landingCardWikiTrapMatched) }
        public var highRiskDiff: String { w(PK.landingCardHighRiskDiff) }
        public var awaitingYourApproval: String { w(PK.landingCardAwaitingApproval) }
        public var gatePassed: String { w(PK.landingCardGatePassed) }
        public var fixingInAuthorSession: String { w(PK.landingCardFixingInAuthor) }

        // Step modality badges & links
        public var badgeShell: String { w(PK.landingCardShellBadge) }
        public var badgeAgent: String { w(PK.landingCardAgentBadge) }
        public var badgeGithub: String { w(PK.landingCardGithubBadge) }
        public var badgeReused: String { w(PK.landingCardReusedBadge) }
        public var badgeSandbox: String { w(PK.landingCardSandboxBadge) }
        public var sandboxTitleDefault: String { w(PK.landingCardSandboxTitleDefault) }
        public var badgeQuiet: String { w(PK.landingCardQuietBadge) }
        public var transcriptLink: String { w(PK.landingCardTranscript) }
        public var logLink: String { w(PK.landingCardLog) }
        public var watchLink: String { w(PK.landingCardWatch) }
        public var reportLink: String { w(PK.landingCardReport) }
        public var notesLink: String { w(PK.landingCardNotes) }
        public var screenshotLink: String { w(PK.landingCardScreenshot) }
        public var noResult: String { w(PK.landingReviewNoResult) }
        public var noResultYet: String { w(PK.landingReviewNoResultYet) }
        public var noResultCoordinatorHandles: String { w(PK.landingReviewNoResultCoordinatorHandles) }
        public var verifierNote: String { w(PK.landingReviewVerifierNote) }
        public var needsADecision: String { w(PK.landingReviewNeedsADecision) }
        public var prLink: String { w(PK.landingCardPr) }
        public var viewDiff: String { w(PK.landingCardViewDiff) }
        public var openTaskSession: String { w(PK.landingCardOpenTaskSession) }
        public var expand: String { w(PK.landingCardExpand) }
        public var collapse: String { w(PK.landingCardCollapse) }
        public var details: String { w(PK.landingCardDetails) }
        public var landingDetails: String { w(PK.landingCardLandingDetails) }
        public func moreRunning(_ count: Int) -> String { l10n.t(PK.landingCardMoreRunning, ["count": .number(count)]) }

        // Actions
        public var cancel: String { w(OrbitL10n.Common.cancel) }
        public var cancelLanding: String { w(PK.landingCardCancelLanding) }
        public var notNow: String { w(PK.landingCardNotNow) }
        public func mergeInto(_ branch: String) -> String { l10n.t(PK.landingCardMergeInto, ["branch": .text(branch)]) }

        // Sections & liveness
        public var intentionallySkippedHeader: String { w(PK.landingCardIntentionallySkipped) }
        public var skippedInlinePrefix: String { w(PK.landingCardSkippedLead) }
        public var smartCatchUpTitle: String { w(PK.landingCardSmartCatchUp) }
        public var livenessHealthy: String { w(PK.landingCardLivenessHealthy) }
        public var noActiveJob: String { w(PK.landingCardNoActiveJob) }
        public var verificationPending: String { w(PK.landingCardVerificationPending) }
        public var awaitingJobResult: String { w(PK.landingCardAwaitingJobResult) }
        public var livenessHealthyReceipt: String { w(PK.landingCardLivenessHealthyFull) }
        /// "nothing pushed to main".
        public func nothingPushed(_ branch: String) -> String { l10n.t(PK.landingCardNothingPushed, ["branch": .text(branch)]) }
        /// "Auto-routed to task session “Fix nav”:", the bold lead before `autoRoutedSuffix`.
        public func autoRouted(_ taskTitle: String) -> String { l10n.t(PK.landingCardAutoRouted, ["title": .text(taskTitle)]) }
        public var autoRoutedSuffix: String { w(PK.landingCardAutoRoutedTail) }
        public var readOnlyVerifierLive: String { w(PK.landingCardVerifierLive) }
        public var reusedFromPrior: String { w(PK.landingCardReusedFromPrior) }
        public var fastCarriedBadge: String { w(PK.landingCardFastCarriedBadge) }
        public var queuedToLand: String { w(PK.landingCardQueuedToLand) }
        public var fastCarriedRationale: String { w(PK.landingCardFastCarriedRationale) }
        public func queuedToLandPos(_ pos: Int?, priority: Bool = false) -> String {
            guard let pos, pos > 0 else { return queuedToLand }
            return l10n.t(priority ? PK.landingCardQueuedToLandPriorityPos : PK.landingCardQueuedToLandPos,
                          ["position": .number(pos)])
        }
        public func approvedQueuedPos(_ pos: Int?) -> String {
            guard let pos, pos > 0 else { return w(PK.landingCardApprovedQueued) }
            return l10n.t(PK.landingCardApprovedQueuedPos, ["position": .number(pos)])
        }
        public func queuedWaitingSubtitle(_ branch: String) -> String {
            l10n.t(PK.landingCardQueuedWaitingSubtitle, ["branch": .text(branch)])
        }
        public func approvedQueuedSubtitle(_ branch: String) -> String {
            l10n.t(PK.landingCardApprovedQueuedSubtitle, ["branch": .text(branch)])
        }
        public func queuedPrioritySubtitle(_ branch: String) -> String {
            l10n.t(PK.landingCardQueuedPrioritySubtitle, ["branch": .text(branch)])
        }
        public func fastCarriedOnto(_ branch: String, fromBase7: String? = nil, toBase7: String? = nil) -> String {
            if let fromBase7, let toBase7, !fromBase7.isEmpty, !toBase7.isEmpty {
                return l10n.t(PK.landingCardFastCarriedOntoRebased,
                              ["branch": .text(branch), "from": .text(fromBase7), "to": .text(toBase7)])
            }
            return l10n.t(PK.landingCardFastCarriedOnto, ["branch": .text(branch)])
        }
        public func fastCarriedStepDetail(_ origBase7: String) -> String {
            l10n.t(PK.landingCardFastCarriedStepDetail, ["sha": .text(origBase7)])
        }
        public func approvalCarried(_ digest8: String? = nil) -> String {
            if let digest8, !digest8.isEmpty {
                return l10n.t(PK.landingCardApprovalCarriedDigest, ["digest": .text(digest8)])
            }
            return w(PK.landingCardApprovalCarried)
        }
        public var hardGuardrailBadge: String { w(PK.landingCardGuardrailBadge) }
        public var mergedIntoPrefix: String { w(PK.landingPageMergedInto) }

        public func quietLabel(seconds: Int?) -> String {
            l10n.t(PK.landingCardQuietFor, ["minutes": .number(max(1, (seconds ?? 900) / 60))])
        }

        public func landingIntoTitle(_ branch: String, taskCount: Int, batched: Bool = true) -> String {
            if batched && taskCount > 1 {
                return l10n.t(PK.landingCardLandingIntoBatched, ["branch": .text(branch), "count": .number(taskCount)])
            }
            return taskCount > 0
                ? l10n.t(PK.landingCardLandingInto, ["branch": .text(branch), "count": .number(taskCount)])
                : l10n.t(PK.landingCardLandingIntoBranch, ["branch": .text(branch)])
        }

        public func landedIntoTitle(_ branch: String, sha: String? = nil, taskCount: Int) -> String {
            let sha7 = sha.flatMap { $0.isEmpty ? nil : InlineLandingCopy.shortSha($0) }
            if taskCount > 0 {
                return sha7.map {
                    l10n.t(PK.landingCardLandedIntoSha, ["branch": .text(branch), "sha": .text($0), "count": .number(taskCount)])
                } ?? l10n.t(PK.landingCardLandedInto, ["branch": .text(branch), "count": .number(taskCount)])
            }
            return [l10n.t(PK.landingCardLandedIntoBranch, ["branch": .text(branch)]), sha7]
                .compactMap { $0 }.joined(separator: " · ")
        }

        public func readyToMergeTitle(_ branch: String, taskCount: Int) -> String {
            taskCount > 0
                ? l10n.t(PK.landingCardReadyToMerge, ["branch": .text(branch), "count": .number(taskCount)])
                : l10n.t(PK.landingCardReadyToMergeBranch, ["branch": .text(branch)])
        }

        public func readyForApprovalTitle(_ branch: String) -> String {
            l10n.t(PK.landingCardReadyForApproval, ["branch": .text(branch)])
        }

        public var landingBlocked: String { w(PK.landingCardLandingBlocked) }
        public var landingBlockedAgent: String { w(PK.landingCardLandingBlockedAgent) }
        public var landingBlockedShell: String { w(PK.landingCardLandingBlockedShell) }
        public var landingBlockedSandbox: String { w(PK.landingCardLandingBlockedSandbox) }
        public var landingBlockedConflict: String { w(PK.landingCardLandingBlockedConflict) }

        public func blockedTitle(agentCheckFailed: Bool, failureCode: String? = nil) -> String {
            if failureCode == "STEP_SANDBOX_FAILED" { return landingBlockedSandbox }
            return agentCheckFailed ? landingBlockedAgent : landingBlocked
        }

        /// "2 CPU", "0.5 CPU" — the way web prints a step sandbox's cpu.
        public func sandboxCPU(_ cpu: Double) -> String {
            l10n.t(PK.landingCardSandboxCpu, ["count": .text(cpu == cpu.rounded() ? "\(Int(cpu))" : "\(cpu)")])
        }

        /// The Sandbox badge's detail: the system when it is not Linux, a custom image's last path segment and a set cpu
        /// ("ci-node:22-bookworm · 2 CPU"); nil for Linux's default image at the default size.
        public func sandboxDetail(_ sandbox: LandingStepSandbox) -> String? {
            let parts = [sandbox.system, sandbox.image.map { $0.split(separator: "/").last.map(String.init) ?? $0 },
                         sandbox.cpu.map(sandboxCPU)].compactMap { $0 }
            return parts.isEmpty ? nil : parts.joined(separator: " · ")
        }

        /// The Sandbox badge's hover text, with the full image reference.
        public func sandboxHelp(_ sandbox: LandingStepSandbox) -> String {
            let full = [sandbox.system, sandbox.image, sandbox.cpu.map(sandboxCPU)].compactMap { $0 }
            return full.isEmpty ? sandboxTitleDefault
                : l10n.t(PK.landingCardSandboxTitle, ["detail": .text(full.joined(separator: " · "))])
        }

        public func verifiedTree(_ sha: String) -> String {
            l10n.t(PK.landingCardVerifiedTree, ["sha": .text(InlineLandingCopy.shortSha(sha))])
        }

        public func verifiedEqualsLanded(_ sha: String) -> String {
            let s = InlineLandingCopy.shortSha(sha)
            return l10n.t(PK.landingCardVerifiedEqualsLanded, ["tree": .text(s), "landed": .text(s)])
        }

        public func allChecksVerified(count: Int, treeSha: String) -> String {
            l10n.t(PK.landingCardAllChecksVerified, ["count": .number(count), "sha": .text(InlineLandingCopy.shortSha(treeSha))])
        }

        public func taskCountLabel(_ count: Int) -> String { l10n.t(PK.mergeTaskCount, ["count": .number(count)]) }

        public func screenshotsLabel(_ count: Int) -> String { l10n.t(PK.landingCardScreenshots, ["count": .number(count)]) }

        public func smartCatchUpSummary(attempt: Int) -> String {
            l10n.t(PK.landingCardCatchUpSummary, ["attempt": .number(attempt)])
        }

        /// "⚡ Smart Catch-Up · 2 of 3", without its bolt.
        public func smartCatchUpAttempt(_ attempt: Int) -> String {
            l10n.t(PK.landingCardCatchUpAttempt, ["attempt": .number(attempt)])
        }

        /// "12s", "1m 5s": a step's or a candidate's time, minutes and seconds at every length.
        public func clock(_ seconds: Int) -> String {
            seconds < 60
                ? l10n.t(OrbitL10n.Sessions.ownerRequestSpanSeconds, ["count": .number(seconds)])
                : l10n.t(OrbitL10n.Sessions.transcriptSpanMinutesSeconds,
                         ["minutes": .number(seconds / 60), "seconds": .number(seconds % 60)])
        }
    }

    static let en = Words(OrbitL10n(.en))

    // 5-stage progress strip
    public static var stagePrepare: String { en.stagePrepare }
    public static var stagePlan: String { en.stagePlan }
    public static var stageVerify: String { en.stageVerify }
    public static var stageJudge: String { en.stageJudge }
    public static var stageLand: String { en.stageLand }
    public static var stageApprove: String { en.stageApprove }

    // Headers & badges
    public static var policyAgentIndependentGate: String { en.policyAgentIndependentGate }
    public static var policyAgentEscalatedDepth: String { en.policyAgentEscalatedDepth }
    public static var policyAgentTurn1Plan: String { en.policyAgentTurn1Plan }
    public static var policyAgentTurn2SignOff: String { en.policyAgentTurn2SignOff }
    public static var wikiTrapMatched: String { en.wikiTrapMatched }
    public static var highRiskDiff: String { en.highRiskDiff }
    public static var awaitingYourApproval: String { en.awaitingYourApproval }
    public static var gatePassed: String { en.gatePassed }
    public static var fixingInAuthorSession: String { en.fixingInAuthorSession }

    // Step modality badges & links
    public static var badgeShell: String { en.badgeShell }
    public static var badgeAgent: String { en.badgeAgent }
    public static var badgeGithub: String { en.badgeGithub }
    public static var badgeReused: String { en.badgeReused }
    public static var badgeSandbox: String { en.badgeSandbox }
    public static var sandboxTitleDefault: String { en.sandboxTitleDefault }
    public static var badgeQuiet: String { en.badgeQuiet }
    public static var transcriptLink: String { en.transcriptLink }
    public static var logLink: String { en.logLink }
    public static var watchLink: String { en.watchLink }
    public static var reportLink: String { en.reportLink }
    public static var notesLink: String { en.notesLink }
    public static var screenshotLink: String { en.screenshotLink }
    public static var noResult: String { en.noResult }
    public static var noResultYet: String { en.noResultYet }
    public static var noResultCoordinatorHandles: String { en.noResultCoordinatorHandles }
    public static var verifierNote: String { en.verifierNote }
    public static var needsADecision: String { en.needsADecision }
    public static var prLink: String { en.prLink }
    public static var viewDiff: String { en.viewDiff }
    public static var openTaskSession: String { en.openTaskSession }
    public static var expand: String { en.expand }
    public static var collapse: String { en.collapse }
    public static var details: String { en.details }
    public static var landingDetails: String { en.landingDetails }
    public static func moreRunning(_ count: Int) -> String { en.moreRunning(count) }

    // Actions
    public static var cancel: String { en.cancel }
    public static var cancelLanding: String { en.cancelLanding }
    public static var notNow: String { en.notNow }
    public static func mergeInto(_ branch: String) -> String { en.mergeInto(branch) }

    // Sections & liveness
    public static var intentionallySkippedHeader: String { en.intentionallySkippedHeader }
    public static var skippedInlinePrefix: String { en.skippedInlinePrefix }
    public static var smartCatchUpTitle: String { en.smartCatchUpTitle }
    public static var livenessHealthy: String { en.livenessHealthy }
    public static var noActiveJob: String { en.noActiveJob }
    public static var verificationPending: String { en.verificationPending }
    public static var awaitingJobResult: String { en.awaitingJobResult }
    public static var livenessHealthyReceipt: String { en.livenessHealthyReceipt }
    public static func nothingPushed(_ branch: String) -> String { en.nothingPushed(branch) }
    public static func autoRouted(_ taskTitle: String) -> String { en.autoRouted(taskTitle) }
    public static var autoRoutedSuffix: String { en.autoRoutedSuffix }
    public static var readOnlyVerifierLive: String { en.readOnlyVerifierLive }
    public static var reusedFromPrior: String { en.reusedFromPrior }
    public static var fastCarriedBadge: String { en.fastCarriedBadge }
    public static var queuedToLand: String { en.queuedToLand }
    public static var fastCarriedRationale: String { en.fastCarriedRationale }
    public static func queuedToLandPos(_ pos: Int?, priority: Bool = false) -> String {
        en.queuedToLandPos(pos, priority: priority)
    }
    public static func approvedQueuedPos(_ pos: Int?) -> String { en.approvedQueuedPos(pos) }
    public static func queuedWaitingSubtitle(_ branch: String) -> String { en.queuedWaitingSubtitle(branch) }
    public static func approvedQueuedSubtitle(_ branch: String) -> String { en.approvedQueuedSubtitle(branch) }
    public static func queuedPrioritySubtitle(_ branch: String) -> String { en.queuedPrioritySubtitle(branch) }
    public static func fastCarriedOnto(_ branch: String, fromBase7: String? = nil, toBase7: String? = nil) -> String {
        en.fastCarriedOnto(branch, fromBase7: fromBase7, toBase7: toBase7)
    }
    public static func fastCarriedStepDetail(_ origBase7: String) -> String { en.fastCarriedStepDetail(origBase7) }
    public static func approvalCarried(_ digest8: String? = nil) -> String { en.approvalCarried(digest8) }
    public static var hardGuardrailBadge: String { en.hardGuardrailBadge }
    public static var mergedIntoPrefix: String { en.mergedIntoPrefix }
    /// The coordinator's tool, by its own name.
    public static let landingSubmitTitle = "landing_submit_candidate"

    public static func stepLeftWithoutResult(_ step: ProjectLandingPlanStep) -> Bool {
        step.kind == .agentCheck && (step.status == .needsOwner || step.status == .inconclusive)
    }

    public static func noResultLine(for step: ProjectLandingPlanStep, candidate: ProjectLandingCandidate,
                                    hasCoordinator: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard !candidate.state.isTerminal, stepLeftWithoutResult(step) else { return nil }
        let words = Words(l10n)
        if candidate.state == .awaitingOwner {
            return candidate.reviewHolder == .coordinator ? words.noResultCoordinatorHandles : nil
        }
        return hasCoordinator ? words.noResultYet : nil
    }

    public typealias EvidenceItem = LandingEvidenceGallery.Check

    public static func evidenceItems(for candidate: ProjectLandingCandidate, hasCoordinator: Bool,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> [EvidenceItem] {
        (candidate.plan?.steps ?? []).compactMap { step in
            guard noResultLine(for: step, candidate: candidate, hasCoordinator: hasCoordinator) == nil else { return nil }
            var seen = Set<String>()
            let fileIds = step.evidenceFileIds.filter { !$0.isEmpty && seen.insert($0).inserted }
            guard !fileIds.isEmpty else { return nil }
            let isFailure = step.status.isRed
            let caption = step.summary.flatMap { $0.isEmpty ? nil : $0 }
                ?? l10n.t(isFailure ? PK.landingCardFailingElement : PK.landingCardVerifiedEvidence)
            let status: LandingEvidenceGallery.Status =
                isFailure ? .failed : (step.status == .needsOwner ? .needsDecision : .passed)
            return EvidenceItem(stepId: step.id, name: step.name, fileIds: fileIds, caption: caption, status: status)
        }
    }

    public static func quietLabel(seconds: Int?) -> String { en.quietLabel(seconds: seconds) }

    public static func landingIntoTitle(_ branch: String, taskCount: Int, batched: Bool = true) -> String {
        en.landingIntoTitle(branch, taskCount: taskCount, batched: batched)
    }

    public static func landedIntoTitle(_ branch: String, sha: String? = nil, taskCount: Int) -> String {
        en.landedIntoTitle(branch, sha: sha, taskCount: taskCount)
    }

    public static func readyToMergeTitle(_ branch: String, taskCount: Int) -> String {
        en.readyToMergeTitle(branch, taskCount: taskCount)
    }

    public static func readyForApprovalTitle(_ branch: String) -> String { en.readyForApprovalTitle(branch) }

    public static var landingBlocked: String { en.landingBlocked }
    public static var landingBlockedAgent: String { en.landingBlockedAgent }
    public static var landingBlockedShell: String { en.landingBlockedShell }
    public static var landingBlockedSandbox: String { en.landingBlockedSandbox }
    public static var landingBlockedConflict: String { en.landingBlockedConflict }

    public static func blockedTitle(agentCheckFailed: Bool, failureCode: String? = nil) -> String {
        en.blockedTitle(agentCheckFailed: agentCheckFailed, failureCode: failureCode)
    }

    /// "2 CPU", "0.5 CPU" — the way web prints a step sandbox's cpu.
    public static func sandboxCPU(_ cpu: Double) -> String { en.sandboxCPU(cpu) }

    /// The Sandbox badge's detail: a custom image's last path segment and a set cpu ("ci-node:22-bookworm · 2 CPU");
    /// nil for the default image at the default size.
    public static func sandboxDetail(_ sandbox: LandingStepSandbox) -> String? { en.sandboxDetail(sandbox) }

    /// The Sandbox badge's hover text, with the full image reference.
    public static func sandboxHelp(_ sandbox: LandingStepSandbox) -> String { en.sandboxHelp(sandbox) }

    public static func verifiedTree(_ sha: String) -> String { en.verifiedTree(sha) }

    public static func verifiedEqualsLanded(_ sha: String) -> String { en.verifiedEqualsLanded(sha) }

    public static func allChecksVerified(count: Int, treeSha: String) -> String {
        en.allChecksVerified(count: count, treeSha: treeSha)
    }

    public static func taskCountLabel(_ count: Int) -> String { en.taskCountLabel(count) }

    public static func screenshotsLabel(_ count: Int) -> String { en.screenshotsLabel(count) }

    public static func smartCatchUpSummary(attempt: Int) -> String { en.smartCatchUpSummary(attempt: attempt) }

    public static func shortSha(_ sha: String) -> String {
        String(sha.prefix(7))
    }

    public static func shortBranch(_ ref: String) -> String {
        ref.hasPrefix("refs/heads/") ? String(ref.dropFirst("refs/heads/".count)) : ref
    }

    public static func stepDuration(_ step: ProjectLandingPlanStep, now: Date = Date(),
                                    l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let start = step.startedAt.flatMap(RelativeTime.parse) else { return nil }
        let end = step.finishedAt.flatMap(RelativeTime.parse) ?? now
        return Words(l10n).clock(max(0, Int(end.timeIntervalSince(start).rounded())))
    }

    public static func candidateElapsed(_ candidate: ProjectLandingCandidate, now: Date = Date(),
                                        l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let start = RelativeTime.parse(candidate.createdAt) else { return nil }
        let end = candidate.settledAt.flatMap(RelativeTime.parse) ?? now
        return Words(l10n).clock(max(0, Int(end.timeIntervalSince(start).rounded())))
    }

    public static func stateBadge(_ candidate: ProjectLandingCandidate, now: Date = Date(),
                                  l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let elapsed = candidateElapsed(candidate, now: now, l10n: l10n)
        let words = Words(l10n)
        func timed(_ key: String) -> String {
            let word = l10n.t(key)
            return elapsed.map { "\(word) · \($0)" } ?? word
        }
        switch candidate.state {
        case .preparing: return timed(PK.landingStatePreparing)
        case .planning: return timed(PK.landingStatePlanning)
        case .verifying: return timed(PK.landingStateVerifying)
        case .judging: return timed(PK.landingStateJudging)
        case .awaitingOwner:
            return candidate.approvalQueued ? OwnerReviewLandingCopy.Words(l10n).approved : words.awaitingYourApproval
        case .queuedToLand:
            if candidate.queuedBy == "OWNER" { return words.approvedQueuedPos(candidate.queuePosition) }
            let priority = candidate.catchUpAttempt > 0 || candidate.catchUpFromId != nil
            return words.queuedToLandPos(candidate.queuePosition, priority: priority)
        case .landing: return timed(PK.landingStateLanding)
        case .pullRequest: return l10n.t(PK.landingStatePullRequestTitle)
        case .landed:
            return elapsed.map { l10n.t(PK.landingCardAutomatically, ["duration": .text($0)]) } ?? words.gatePassed
        case .conflict: return l10n.t(PK.landingFixConflict)
        case .failed: return l10n.t(PK.landingCardStepFailed)
        case .declined: return l10n.t(PK.landingReviewDeclined)
        case .cancelled: return l10n.t(PK.landingPageCancelled)
        case .superseded: return l10n.t(PK.projectTagSuperseded)
        case .unknown: return l10n.t(PK.landingStateLanding)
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
    public static func stages(for candidate: ProjectLandingCandidate, l10n: OrbitL10n = OrbitL10n(.en)) -> [StagePill] {
        let words = Words(l10n)
        let stagePrepare = words.stagePrepare, stagePlan = words.stagePlan, stageVerify = words.stageVerify
        let stageJudge = words.stageJudge, stageLand = words.stageLand, stageApprove = words.stageApprove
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

    public static func chatLine(for candidate: ProjectLandingCandidate, now: Date = Date(),
                                l10n: OrbitL10n = OrbitL10n(.en)) -> ChatLine {
        let words = Words(l10n)
        let steps = candidate.currentSteps
        let branch = shortBranch(candidate.upstreamRef)
        let tree = candidate.candidateTreeSha.map { l10n.t(PK.landingCardCandidateTree, ["sha": .text(shortSha($0))]) }
        switch candidate.state {
        case .landed:
            let summary = settledSummaryLine(for: candidate, l10n: l10n)
            if !summary.isEmpty { return .plain(summary) }
            return candidate.candidateTreeSha.map { .verified(words.verifiedEqualsLanded($0)) } ?? .plain(words.gatePassed)
        case .queuedToLand:
            if candidate.queuedBy == "OWNER" { return .plain(words.approvedQueuedSubtitle(branch)) }
            let priority = candidate.catchUpAttempt > 0 || candidate.catchUpFromId != nil
            return .plain(priority ? words.queuedPrioritySubtitle(branch) : words.queuedWaitingSubtitle(branch))
        case .awaitingOwner:
            return OwnerReviewLanding.treeSeal(candidate, l10n: l10n).map { .verified($0) } ?? .plain(words.awaitingYourApproval)
        case .failed, .conflict:
            if let step = steps.first(where: { $0.status.isRed }) {
                let summary = step.summary?.split(separator: "\n").first.map(String.init)
                return .failed("✕ \(step.name)\(summary.map { " — \($0)" } ?? "")")
            }
            return .plain([tree, words.nothingPushed(branch)].compactMap { $0 }.joined(separator: " · "))
        default:
            if candidate.quiet {
                return .quiet(CompactLandingCopy.Words(l10n).quietNoOutput(seconds: candidate.quietSeconds))
            }
            let running = steps.filter { $0.status == .running }
            if let first = running.first {
                return .running(name: first.name, duration: stepDuration(first, now: now, l10n: l10n), more: running.count - 1)
            }
            return .plain([tree, words.livenessHealthy].compactMap { $0 }.joined(separator: " · "))
        }
    }

    /// Compact settled summary: `2 Shell ✓ · 1 Agent ✓ (2 screenshots) · Policy Agent signed PASS`.
    public static func settledSummaryLine(for candidate: ProjectLandingCandidate, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let steps = candidate.currentSteps
        let shellCount = steps.filter { $0.kind == .shell }.count
        let agentCount = steps.filter { $0.kind == .agentCheck }.count
        let screenshots = steps.flatMap(\.evidenceFileIds).count
        var parts: [String] = []
        if candidate.fastCarried {
            parts.append(Words(l10n).fastCarriedOnto(shortBranch(candidate.upstreamRef)))
        }
        if shellCount > 0 { parts.append(l10n.t(PK.landingCardShellDone, ["count": .number(shellCount)])) }
        if agentCount > 0 {
            parts.append(screenshots > 0
                ? l10n.t(PK.landingCardAgentDoneScreenshots, ["agents": .number(agentCount), "count": .number(screenshots)])
                : l10n.t(PK.landingCardAgentDone, ["count": .number(agentCount)]))
        }
        if let verdict = candidate.gateVerdict, verdict != .unknown {
            parts.append(l10n.t(PK.landingCardPolicySigned, ["verdict": .text(verdict.rawValue)]))
        }
        return parts.joined(separator: " · ")
    }
}

// MARK: - Owner review of a NEEDS_OWNER landing and its decline (board landing-card-needs-owner-native, frames C–G)

/// Web `OWNER_REVIEW_LANDING_COPY`, key for key (`LandingCopyParityTests` locks the keys across the clients;
/// the few words step 1 already drew stay in `InlineLandingCopy`).
public enum OwnerReviewLandingCopy {
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }
        private func w(_ key: String) -> String { l10n.t(key) }

        public var coordinatorSorting: String { w(PK.landingReviewCoordinatorSorting) }
        public var coordinatorHandling: String { w(PK.landingReviewCoordinatorHandling) }
        public var whyItStopped: String { w(PK.landingReviewWhyItStopped) }
        public var coordinator: String { w(PK.landingReviewCoordinator) }
        public var coordinatorWorking: String { w(PK.landingReviewCoordinatorWorking) }
        public var openConversation: String { w(PK.landingReviewOpenConversation) }
        public var nothingToDoYet: String { w(PK.landingReviewNothingToDoYet) }
        public var decideMyself: String { w(PK.landingReviewDecideMyself) }
        // NEEDS_A_DECISION, NO_RESULT, NO_RESULT_YET, NO_RESULT_COORDINATOR_HANDLES and VERIFIER_NOTE are InlineLandingCopy's.
        public var waitsForCheckAbove: String { w(PK.landingReviewWaitsForCheckAbove) }
        public func shellChecksPassed(_ count: Int) -> String {
            l10n.t(PK.landingReviewShellChecksPassed, ["count": .number(count)])
        }
        public var show: String { w(PK.landingReviewShow) }
        public var hide: String { w(PK.landingReviewHide) }
        public var reviewerPlanAndSignOff: String { w(PK.landingReviewReviewerPlanAndSignOff) }
        public func oneQuestionBeforeLanding(_ branch: String) -> String {
            l10n.t(PK.landingReviewOneQuestionBeforeLanding, ["branch": .text(branch)])
        }
        public var needsYou: String { w(OrbitL10n.Common.needsYou) }
        public var coordinatorAsks: String { w(PK.landingReviewCoordinatorAsks) }
        public var recommended: String { w(PK.landingReviewRecommended) }
        public func appliesToTree(_ sha7: String) -> String { l10n.t(PK.landingReviewAppliesToTree, ["sha": .text(sha7)]) }
        public var answer: String { w(PK.landingReviewAnswer) }
        public var yourAnswerStage: String { w(PK.landingReviewYourAnswerStage) }
        public var yourDecisionStage: String { w(PK.landingReviewYourDecisionStage) }
        public var untrustedTitle: String { w(PK.landingReviewUntrustedTitle) }
        public var untrustedLead: String { w(PK.landingReviewUntrustedLead) }
        public var untrustedTail: String { w(PK.landingReviewUntrustedTail) }
        public var declineEllipsis: String { w(PK.landingReviewDeclineEllipsis) }
        public var declineTitle: String { w(PK.landingReviewDeclineTitle) }
        public func declineLead(_ branch: String) -> String { l10n.t(PK.landingReviewDeclineLead, ["branch": .text(branch)]) }
        public var declineNeedsChanges: String { w(PK.landingReviewDeclineNeedsChanges) }
        public var declineNeedsChangesHint: String { w(PK.landingReviewDeclineNeedsChangesHint) }
        public var declineDoNotLand: String { w(PK.landingReviewDeclineDoNotLand) }
        public var declineDoNotLandHint: String { w(PK.landingReviewDeclineDoNotLandHint) }
        public var declineNote: String { w(PK.landingReviewDeclineNote) }
        public var decline: String { w(PK.landingReviewDecline) }
        public var youDeclined: String { w(PK.landingReviewYouDeclined) }
        public var declined: String { w(PK.landingReviewDeclined) }
        public var coordinatorStopped: String { w(PK.landingReviewCoordinatorStopped) }
        public var coordinatorStoppedTail: String { w(PK.landingReviewCoordinatorStoppedTail) }
        public var coordinatorRevising: String { w(PK.landingReviewCoordinatorRevising) }
        public var coordinatorRevisingTail: String { w(PK.landingReviewCoordinatorRevisingTail) }
        public var newLanding: String { w(PK.landingReviewNewLanding) }
        public var coordinatorNotified: String { w(PK.landingReviewCoordinatorNotified) }
        public var coordinatorNotifiedTail: String { w(PK.landingReviewCoordinatorNotifiedTail) }
        public var showChecks: String { w(PK.landingReviewShowChecks) }
        public var hideChecks: String { w(PK.landingReviewHideChecks) }
        public func treeNothingPushed(_ sha7: String, _ branch: String) -> String {
            l10n.t(PK.landingReviewTreeNothingPushed, ["sha": .text(sha7), "branch": .text(branch)])
        }
        // docs/landing-agent-first-design.md §3.4 (board docs/mocks/landing-agent-first).
        public var whatChangesForYou: String { w(PK.landingReviewWhatChangesForYou) }
        /// "What changes for you:", the bold lead of the brief.
        public var whatChangesForYouLead: String { w(PK.landingReviewWhatChangesLead) }
        public var onMainBadge: String { w(PK.landingReviewOnMainBadge) }
        public var alreadyFailingOnMain: String { w(PK.landingReviewAlreadyFailingOnMain) }
        public func failsSameOnMain(_ sha7: String?, _ detail: String?) -> String {
            switch (sha7, detail) {
            case let (sha?, detail?):
                return l10n.t(PK.landingReviewFailsSameOnMainShaDetail, ["sha": .text(sha), "detail": .text(detail)])
            case let (sha?, nil): return l10n.t(PK.landingReviewFailsSameOnMainSha, ["sha": .text(sha)])
            case let (nil, detail?): return l10n.t(PK.landingReviewFailsSameOnMainDetail, ["detail": .text(detail)])
            case (nil, nil): return w(PK.landingReviewFailsSameOnMain)
            }
        }
        public func checkingMain(_ exitCode: Int?) -> String {
            exitCode.map { l10n.t(PK.landingReviewCheckingMainExit, ["code": .number($0)]) }
                ?? w(PK.landingReviewCheckingMain)
        }
        public func checksDone(_ count: Int, _ sha7: String) -> String {
            l10n.t(PK.landingReviewChecksDone, ["count": .number(count), "sha": .text(sha7)])
        }
        public func alreadyOnMain(_ count: Int) -> String { l10n.t(PK.landingReviewAlreadyOnMain, ["count": .number(count)]) }
        public func checksDidntRun(_ count: Int) -> String { l10n.t(PK.landingReviewChecksDidntRun, ["count": .number(count)]) }
        public var cantMergeYet: String { w(PK.landingReviewCantMergeYet) }
        /// E2's banner tail: "2 checks didn't run, so this tree can't be merged yet."
        public func unfinished(_ count: Int) -> String { l10n.t(PK.landingReviewUnfinished, ["count": .number(count)]) }
        public var didntRun: String { w(PK.landingReviewDidntRun) }
        public var didntRunYet: String { w(PK.landingReviewDidntRunYet) }
        public var letAgentsContinue: String { w(PK.landingReviewLetAgentsContinue) }
        public var agentsFixingTitle: String { w(PK.landingReviewAgentsFixingTitle) }
        public var agentsFixing: String { w(PK.landingReviewAgentsFixing) }
        public var agents: String { w(PK.landingReviewAgents) }
        public func agentsFixingLine(_ stepName: String?, _ toRun: Int) -> String {
            [stepName.map { l10n.t(PK.landingReviewFixingStep, ["step": .text($0)]) } ?? w(PK.landingReviewFixingChecks),
             toRun > 0 ? l10n.t(PK.landingReviewStillToRun, ["count": .number(toRun)]) : nil]
                .compactMap { $0 }.joined(separator: " · ")
        }
        public var nothingForYouNotInNeedsYou: String { w(PK.landingReviewNothingForYouNotInNeedsYou) }
        // design §3.6 / §10: a queued approval, a landing that moved on, and a step the reviewer replaced.
        public var approved: String { w(PK.landingReviewApproved) }
        public var approvedWaitsForLine: String { w(PK.landingReviewApprovedWaitsForLine) }
        public var movedOn: String { w(PK.landingReviewMovedOn) }
        public var movedOnLine: String { w(PK.landingReviewMovedOnLine) }
        public var newerLanding: String { w(PK.landingReviewNewerLanding) }
        public var replacedByReviewer: String { w(PK.landingReviewReplacedByReviewer) }
        public func replacedByStep(_ stepName: String) -> String {
            l10n.t(PK.landingReviewReplacedByStep, ["step": .text(stepName)])
        }
    }

    static let en = Words(OrbitL10n(.en))

    public static var coordinatorSorting: String { en.coordinatorSorting }
    public static var coordinatorHandling: String { en.coordinatorHandling }
    public static var whyItStopped: String { en.whyItStopped }
    public static var coordinator: String { en.coordinator }
    public static var coordinatorWorking: String { en.coordinatorWorking }
    public static var openConversation: String { en.openConversation }
    public static var nothingToDoYet: String { en.nothingToDoYet }
    public static var decideMyself: String { en.decideMyself }
    public static var waitsForCheckAbove: String { en.waitsForCheckAbove }
    public static func shellChecksPassed(_ count: Int) -> String { en.shellChecksPassed(count) }
    public static var show: String { en.show }
    public static var hide: String { en.hide }
    public static var reviewerPlanAndSignOff: String { en.reviewerPlanAndSignOff }
    public static func oneQuestionBeforeLanding(_ branch: String) -> String { en.oneQuestionBeforeLanding(branch) }
    public static var needsYou: String { en.needsYou }
    public static var coordinatorAsks: String { en.coordinatorAsks }
    public static var recommended: String { en.recommended }
    public static func appliesToTree(_ sha7: String) -> String { en.appliesToTree(sha7) }
    public static var answer: String { en.answer }
    public static var yourAnswerStage: String { en.yourAnswerStage }
    public static var yourDecisionStage: String { en.yourDecisionStage }
    public static var untrustedTitle: String { en.untrustedTitle }
    public static var untrustedLead: String { en.untrustedLead }
    public static var untrustedTail: String { en.untrustedTail }
    public static var declineEllipsis: String { en.declineEllipsis }
    public static var declineTitle: String { en.declineTitle }
    public static func declineLead(_ branch: String) -> String { en.declineLead(branch) }
    public static var declineNeedsChanges: String { en.declineNeedsChanges }
    public static var declineNeedsChangesHint: String { en.declineNeedsChangesHint }
    public static var declineDoNotLand: String { en.declineDoNotLand }
    public static var declineDoNotLandHint: String { en.declineDoNotLandHint }
    public static var declineNote: String { en.declineNote }
    public static var decline: String { en.decline }
    public static var youDeclined: String { en.youDeclined }
    public static var declined: String { en.declined }
    public static var coordinatorStopped: String { en.coordinatorStopped }
    public static var coordinatorStoppedTail: String { en.coordinatorStoppedTail }
    public static var coordinatorRevising: String { en.coordinatorRevising }
    public static var coordinatorRevisingTail: String { en.coordinatorRevisingTail }
    public static var newLanding: String { en.newLanding }
    public static var coordinatorNotified: String { en.coordinatorNotified }
    public static var coordinatorNotifiedTail: String { en.coordinatorNotifiedTail }
    public static var showChecks: String { en.showChecks }
    public static var hideChecks: String { en.hideChecks }
    public static func treeNothingPushed(_ sha7: String, _ branch: String) -> String { en.treeNothingPushed(sha7, branch) }
    public static var whatChangesForYou: String { en.whatChangesForYou }
    public static var onMainBadge: String { en.onMainBadge }
    public static var alreadyFailingOnMain: String { en.alreadyFailingOnMain }
    public static func failsSameOnMain(_ sha7: String?, _ detail: String?) -> String { en.failsSameOnMain(sha7, detail) }
    public static func checkingMain(_ exitCode: Int?) -> String { en.checkingMain(exitCode) }
    public static func checksDone(_ count: Int, _ sha7: String) -> String { en.checksDone(count, sha7) }
    public static func alreadyOnMain(_ count: Int) -> String { en.alreadyOnMain(count) }
    public static func checksDidntRun(_ count: Int) -> String { en.checksDidntRun(count) }
    public static var cantMergeYet: String { en.cantMergeYet }
    public static var didntRun: String { en.didntRun }
    public static var didntRunYet: String { en.didntRunYet }
    public static var letAgentsContinue: String { en.letAgentsContinue }
    public static var agentsFixingTitle: String { en.agentsFixingTitle }
    public static var agentsFixing: String { en.agentsFixing }
    public static var agents: String { en.agents }
    public static func agentsFixingLine(_ stepName: String?, _ toRun: Int) -> String { en.agentsFixingLine(stepName, toRun) }
    public static var nothingForYouNotInNeedsYou: String { en.nothingForYouNotInNeedsYou }
    public static var approved: String { en.approved }
    public static var approvedWaitsForLine: String { en.approvedWaitsForLine }
    public static var movedOn: String { en.movedOn }
    public static var movedOnLine: String { en.movedOnLine }
    public static var newerLanding: String { en.newerLanding }
    public static var replacedByReviewer: String { en.replacedByReviewer }
    public static func replacedByStep(_ stepName: String) -> String { en.replacedByStep(stepName) }
}

/// Web `COMPACT_LANDING_COPY`: the compact chat card's own words (board landing-card-compact-popup).
public enum CompactLandingCopy {
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        public var answer: String { l10n.t(PK.landingReviewAnswer) }
        /// The compact card's quiet badge (board landing-card-compact-popup, H3).
        public func quietNoOutput(seconds: Int?) -> String {
            l10n.t(PK.landingCompactQuietNoOutput, ["minutes": .number(max(1, (seconds ?? 900) / 60))])
        }
    }

    static let en = Words(OrbitL10n(.en))

    public static var answer: String { en.answer }
    /// The compact card's quiet badge (board landing-card-compact-popup, H3).
    public static func quietNoOutput(seconds: Int?) -> String { en.quietNoOutput(seconds: seconds) }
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
    public static func treeSeal(_ candidate: ProjectLandingCandidate, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let tree = candidate.candidateTreeSha.map(InlineLandingCopy.shortSha) else { return nil }
        let inline = InlineLandingCopy.Words(l10n), review = OwnerReviewLandingCopy.Words(l10n)
        guard let verification = candidate.verification else { return inline.verifiedTree(tree) }
        guard verification == .complete else { return nil }
        let steps = candidate.currentSteps
        if steps.isEmpty { return inline.verifiedTree(tree) }
        let preexisting = steps.filter { $0.status == .preexisting }.count
        return review.checksDone(steps.count, tree)
            + (preexisting > 0 ? " · \(review.alreadyOnMain(preexisting))" : "")
    }

    /// E2: the checks an untrusted landing never ran (its verification INCOMPLETE), 0 otherwise.
    public static func unfinishedInjectionCount(_ candidate: ProjectLandingCandidate, mode: OwnerReviewMode?) -> Int {
        guard mode == .untrusted, candidate.verification == .incomplete else { return 0 }
        return candidate.currentSteps.filter(\.status.neverRan).count
    }

    /// E2's banner tail: "2 checks didn't run, so this tree can't be merged yet."; nil on E1 and every other frame.
    public static func unfinishedInjectionLine(_ candidate: ProjectLandingCandidate, mode: OwnerReviewMode?,
                                               l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let unrun = unfinishedInjectionCount(candidate, mode: mode)
        return unrun > 0 ? OwnerReviewLandingCopy.Words(l10n).unfinished(unrun) : nil
    }

    /// The line under a check that never ran: behind the red above, unrun on an incomplete tree, or to run on the
    /// agents' fixed landing (frame F); nil for a step that ran. `folded` is whether the card draws the board's folds.
    public static func waitLine(for step: ProjectLandingPlanStep, candidate: ProjectLandingCandidate, folded: Bool,
                                l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let words = OwnerReviewLandingCopy.Words(l10n)
        let incomplete = candidate.verification == .incomplete
        if candidate.isAgentsFixing, step.status.neverRan { return words.didntRunYet }
        if incomplete, step.status.neverRan, folded { return words.didntRun }
        if folded, step.status == .skippedUpstreamFail { return words.waitsForCheckAbove }
        return nil
    }

    /// A PREEXISTING step's line ("Fails the same way on main (30a0a6c): … · not caused by this change"), or the
    /// line of a failing shell step while main is being checked; nil otherwise.
    public static func baselineLine(for step: ProjectLandingPlanStep, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let words = OwnerReviewLandingCopy.Words(l10n)
        if step.status == .preexisting {
            let base = step.baseline?.baseSha7.isEmpty == false ? step.baseline?.baseSha7 : nil
            let detail = [step.baseline?.summary, step.summary]
                .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.first { !$0.isEmpty }
            return words.failsSameOnMain(base, detail)
        }
        if step.baseline?.outcome == "RUNNING" { return words.checkingMain(step.exitCode) }
        return nil
    }

    /// Frame F's coordinator row: who fixes it and what is left to run.
    public static func agentsFixingDetail(_ candidate: ProjectLandingCandidate, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let steps = candidate.currentSteps
        return OwnerReviewLandingCopy.Words(l10n).agentsFixingLine(steps.first { $0.status.isRed }?.name,
                                                                   steps.filter(\.status.neverRan).count)
    }

    /// Frame F's and the moved-on card's foot line: the tree and that nothing was pushed.
    public static func nothingPushedLine(_ candidate: ProjectLandingCandidate, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let branch = InlineLandingCopy.shortBranch(candidate.upstreamRef)
        return candidate.candidateTreeSha.map {
            OwnerReviewLandingCopy.Words(l10n).treeNothingPushed(InlineLandingCopy.shortSha($0), branch)
        } ?? InlineLandingCopy.Words(l10n).nothingPushed(branch)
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
    public static func stages(for candidate: ProjectLandingCandidate, mode: OwnerReviewMode,
                              l10n: OrbitL10n = OrbitL10n(.en)) -> [InlineLandingCopy.StagePill] {
        // A signed PASS that waits on the owner's approval (N1) keeps "✓ Judge PASS → Approve".
        if mode == .ownerReview && candidate.gateVerdict == .pass { return InlineLandingCopy.stages(for: candidate, l10n: l10n) }
        let inline = InlineLandingCopy.Words(l10n), review = OwnerReviewLandingCopy.Words(l10n)
        return InlineLandingCopy.stages(for: candidate, l10n: l10n).map { pill in
            switch pill.id {
            case "judge":
                return .init(id: pill.id, label: inline.stageJudge, state: .decision)
            case "land":
                if candidate.approvalQueued {
                    return .init(id: pill.id, label: inline.stageLand, state: .pending)
                }
                switch mode {
                case .coordinator: return .init(id: pill.id, label: inline.stageLand, state: .pending)
                case .question: return .init(id: pill.id, label: review.yourAnswerStage, state: .decision)
                case .untrusted: return .init(id: pill.id, label: review.yourDecisionStage, state: .decisionUrgent)
                case .ownerReview: return .init(id: pill.id, label: review.yourDecisionStage, state: .decision)
                }
            default:
                return pill
            }
        }
    }

    /// The card's title in a review mode (web `reviewTitle`): N1 is "Ready to merge into main · 11 tasks".
    public static func title(_ mode: OwnerReviewMode, branch: String, taskCount: Int = 0,
                             l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let review = OwnerReviewLandingCopy.Words(l10n)
        switch mode {
        case .coordinator: return review.coordinatorSorting
        case .question: return review.oneQuestionBeforeLanding(branch)
        case .untrusted: return review.untrustedTitle
        case .ownerReview: return InlineLandingCopy.Words(l10n).readyToMergeTitle(branch, taskCount: taskCount)
        }
    }

    /// The status pill in a review mode.
    public static func pill(_ mode: OwnerReviewMode, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let review = OwnerReviewLandingCopy.Words(l10n)
        return mode == .coordinator ? review.coordinatorHandling : review.needsYou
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
                                question: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> InlineLandingCopy.ChatLine? {
        let review = OwnerReviewLandingCopy.Words(l10n)
        if candidate.state == .declined { return .plain(nothingPushedLine(candidate, l10n: l10n)) }
        if candidate.isAgentsFixing { return .plain(review.nothingForYouNotInNeedsYou) }
        guard let mode else { return nil }
        if mode == .untrusted { return .failed(review.untrustedLead) }
        if mode == .question, let question { return .lead(review.coordinatorAsks, question) }
        if mode == .ownerReview {
            if let brief = candidate.ownerBriefText { return .lead(review.whatChangesForYouLead, brief) }
            return treeSeal(candidate, l10n: l10n).map { .verified($0) }
        }
        return why(candidate).map { .lead(review.whyItStopped, $0) }
    }

    /// The decline's `reason`: the kind's own words, then the owner's note (web `DeclineLandingDialog`). Always
    /// English: the coordinator reads it, and `declineReasonWords` shows it back in the reader's language.
    public static func declineReason(kind: LandingDeclineReasonKind, note: String) -> String {
        let label = kind == .doNotLand ? OwnerReviewLandingCopy.declineDoNotLand : OwnerReviewLandingCopy.declineNeedsChanges
        let trimmed = note.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? label : "\(label): \(trimmed)"
    }

    /// A decline's recorded reason (`Needs changes: <note>`, in English for the coordinator) with its choice in the
    /// reader's words (web `declineReasonWords`); any other reason as it was written.
    public static func declineReasonWords(_ candidate: ProjectLandingCandidate, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let doNotLand = candidate.declineReasonKind == .doNotLand
        let recorded = doNotLand ? OwnerReviewLandingCopy.declineDoNotLand : OwnerReviewLandingCopy.declineNeedsChanges
        let review = OwnerReviewLandingCopy.Words(l10n)
        let chosen = doNotLand ? review.declineDoNotLand : review.declineNeedsChanges
        let reason = candidate.declineReason ?? ""
        if reason == recorded { return chosen }
        guard reason.hasPrefix("\(recorded): ") else { return reason }
        return l10n.t(PK.landingReviewDeclineReason,
                      ["reason": .text(chosen), "note": .text(String(reason.dropFirst(recorded.count + 2)))])
    }

    /// "You declined this landing · 10:23".
    public static func declinedTitle(_ candidate: ProjectLandingCandidate, now: Date = Date(),
                                     l10n: OrbitL10n = OrbitL10n(.en), reader: TeamAccounts.Reader? = nil) -> String {
        let declined = l10n.decided(PK.landingReviewYouDeclined, PK.landingReviewMemberDeclined,
                                    by: reader?.decidedBy(candidate.decidedById, l10n: l10n))
        guard let at = candidate.settledAt.flatMap({ OwnerConfirmations.receiptTime($0, now: now) }) else {
            return declined
        }
        return "\(declined) · \(at)"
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
    public static func totalDuration(_ steps: [ProjectLandingPlanStep], l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let seconds = steps.reduce(0.0) { sum, step in
            guard let start = step.startedAt.flatMap(RelativeTime.parse),
                  let end = step.finishedAt.flatMap(RelativeTime.parse) else { return sum }
            return sum + end.timeIntervalSince(start)
        }
        guard seconds > 0 else { return nil }
        let safe = Int(seconds.rounded())
        if safe < 60 { return l10n.t(OrbitL10n.Sessions.ownerRequestSpanSeconds, ["count": .number(safe)]) }
        return safe % 60 == 0
            ? l10n.t(OrbitL10n.Sessions.ownerRequestSpanMinutes, ["count": .number(safe / 60)])
            : l10n.t(OrbitL10n.Sessions.transcriptSpanMinutesSeconds,
                     ["minutes": .number(safe / 60), "seconds": .number(safe % 60)])
    }

    /// The folded reviewer row's one-line summary: the plan's first sentence and the verdict.
    public static func reviewerSummary(_ candidate: ProjectLandingCandidate, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        [firstSentence(candidate.plan?.rationale),
         candidate.gateVerdict.map { l10n.t(PK.landingCardVerdictClause, ["verdict": .text($0.rawValue)]) }]
            .compactMap { $0 }.joined(separator: " · ")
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

    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        public var fullReceiptLink: String { l10n.t(PK.landingAuditFullReceipt) }
        public var reviewLink: String { l10n.t(PK.mergeReview) }
        public var doneButton: String { l10n.t(OrbitL10n.Common.done) }
        public var reusedTag: String { l10n.t(PK.landingAuditReused) }
        public var wikiTrapShort: String { l10n.t(PK.landingAuditWikiTrap) }
        public var policyReviewSummary: String { l10n.t(PK.landingAuditPolicyReview) }
    }

    static let en = Words(OrbitL10n(.en))

    public static var fullReceiptLink: String { en.fullReceiptLink }
    public static var reviewLink: String { en.reviewLink }
    public static var doneButton: String { en.doneButton }
    public static var reusedTag: String { en.reusedTag }
    public static var wikiTrapShort: String { en.wikiTrapShort }
    public static var policyReviewSummary: String { en.policyReviewSummary }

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

    public static func tabTitle(_ tab: AuditTab, candidate: ProjectLandingCandidate,
                                l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch tab {
        case .policy:
            let findings = candidate.plan?.staticDiffFindings.count ?? 0
            return findings > 0 ? l10n.t(PK.landingAuditTabPolicyCount, ["count": .number(findings)])
                : l10n.t(PK.landingAuditTabPolicy)
        case .steps:
            let steps = candidate.plan?.steps ?? []
            if steps.isEmpty { return l10n.t(PK.landingAuditTabSteps) }
            let passed = steps.filter { $0.status.isGreen }.count
            return l10n.t(PK.landingAuditTabStepsCount, ["passed": .number(passed), "total": .number(steps.count)])
        case .skipped:
            let count = candidate.plan?.explicitlySkipped.count ?? 0
            return count > 0 ? l10n.t(PK.landingAuditTabSkippedCount, ["count": .number(count)])
                : l10n.t(PK.evidenceReportSkipped)
        }
    }

    public static func compactTitle(branch: String, taskCount: Int,
                                    state: ProjectLandingCandidateState,
                                    agentCheckFailed: Bool, failureCode: String? = nil,
                                    l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let inline = InlineLandingCopy.Words(l10n)
        switch state {
        case .landed:
            return inline.landedIntoTitle(branch, taskCount: taskCount)
        case .awaitingOwner:
            return inline.readyForApprovalTitle(branch)
        case .conflict, .failed:
            return inline.blockedTitle(agentCheckFailed: agentCheckFailed, failureCode: failureCode)
        default:
            return inline.landingIntoTitle(branch, taskCount: taskCount, batched: false)
        }
    }

    public static func auditSheetTitle(candidate: ProjectLandingCandidate, branch: String,
                                       l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let tree = candidate.candidateTreeSha, !tree.isEmpty {
            return l10n.t(PK.landingAuditTitle, ["sha": .text(InlineLandingCopy.shortSha(tree))])
        }
        return l10n.t(PK.landingCardLandingIntoBranch, ["branch": .text(branch)])
    }

    public static func passedFoldLabel(_ steps: [ProjectLandingPlanStep],
                                       l10n: OrbitL10n = OrbitL10n(.en)) -> (primary: String, detail: String?) {
        let reused = steps.filter { $0.status == .reused }.count
        let detail = reused > 0 ? l10n.t(PK.landingAuditReusedCount, ["count": .number(reused)]) : nil
        return (l10n.t(PK.landingAuditPassed, ["count": .number(steps.count)]), detail)
    }

    public static func queuedFoldLabel(_ steps: [ProjectLandingPlanStep],
                                       l10n: OrbitL10n = OrbitL10n(.en)) -> (primary: String, detail: String?) {
        let shell = steps.filter { $0.kind == .shell }.count
        let agent = steps.filter { $0.kind == .agentCheck }.count
        var parts: [String] = []
        if shell > 0 { parts.append(l10n.t(PK.landingAuditShell, ["count": .number(shell)])) }
        if agent > 0 { parts.append(l10n.t(PK.landingAuditAgent, ["count": .number(agent)])) }
        let detail = parts.isEmpty ? nil : "· \(parts.joined(separator: l10n.t(PK.landingDiffComma)))"
        return (l10n.t(PK.landingAuditQueued, ["count": .number(steps.count)]), detail)
    }

    public static func findingsCountLabel(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(PK.landingAuditFindings, ["count": .number(count)])
    }

    public static func staticDiffFindingsHeader(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(PK.landingAuditFindingsHeader, ["count": .number(count)])
    }

    public static func skippedRowLabel(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(PK.landingAuditSkippedRow, ["count": .number(count)])
    }

    /// Shortens reused receipt UUID strings (e.g. `Reused verified receipt a7ece36e-e5b7-...`)
    /// so compact step rows stay single-line without a 36-char UUID wrap.
    public static func compactStepSubtitle(_ step: ProjectLandingPlanStep, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        if step.status == .reused {
            if let reusedId = step.reusedStepId, !reusedId.isEmpty {
                return l10n.t(PK.landingAuditVerifiedReceiptId, ["id": .text(String(reusedId.prefix(8)))])
            }
            // The server's own sentence, read for its receipt id.
            if let summary = step.summary, summary.hasPrefix("Reused verified receipt ") {
                let tail = summary.dropFirst("Reused verified receipt ".count)
                    .trimmingCharacters(in: CharacterSet(charactersIn: ". "))
                if !tail.isEmpty {
                    return l10n.t(PK.landingAuditVerifiedReceiptId, ["id": .text(String(tail.prefix(8)))])
                }
                return l10n.t(PK.landingAuditVerifiedReceipt)
            }
            return step.summary?.isEmpty == false ? step.summary : InlineLandingCopy.Words(l10n).reusedFromPrior
        }
        if let summary = step.summary, !summary.isEmpty { return summary }
        if step.kind == .agentCheck && step.status == .running {
            return InlineLandingCopy.Words(l10n).readOnlyVerifierLive
        }
        return step.spec?.command ?? step.why
    }
}

// MARK: - §9.3 LANDING_POLICY_CHANGE Owner Request Copy

public enum LandingPolicyChangeCopy {
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }
        private func w(_ key: String) -> String { l10n.t(key) }

        public var tag: String { w(OrbitL10n.Sessions.ownerRequestTagLandingPolicy) }
        public var apply: String { w(PK.landingChangePrimary) }
        public var decline: String { w(PK.landingChangeDecline) }
        public var keep: String { w(PK.landingChangeKeep) }
        public var chat: String { w(PK.landingChangeChat) }
        public var declinePlaceholder: String { w(PK.landingChangeDeclinePlaceholder) }
        public var applied: String { w(PK.landingChangeApplied) }
        public var declined: String { w(PK.landingChangeDeclined) }
        public var showMore: String { w(PK.landingChangeShowMore) }
        public var showLess: String { w(OrbitL10n.Common.showLess) }
        public var stale: String { w(PK.landingChangeStale) }
        public var proposedPolicy: String { w(PK.landingChangeProposedPolicy) }
        public var viewChanges: String { w(PK.landingChangeViewChanges) }
        public var viewProposed: String { w(PK.landingChangeViewProposed) }
        public var viewPrevious: String { w(PK.landingChangeViewPrevious) }
        public var textUnchanged: String { w(PK.landingChangeTextUnchanged) }
        public var reasonLead: String { w(PK.landingChangeReasonLead) }
        /// "Coordinator says: “…”", the proposal's reason quoted.
        public func reasonQuote(_ text: String) -> String { l10n.t(PK.landingChangeReason, ["text": .text(text)]) }
        public var proposedAuthority: String { w(PK.landingChangeProposedAuthority) }
        public var proposedGuardrails: String { w(PK.landingChangeProposedGuardrails) }
        public var noPreviousPolicy: String { w(PK.landingChangeNoPreviousPolicy) }
        public var foot: String { w(PK.landingChangeFoot) }
        public var reason: String { w(PK.landingChangeWhy) }
    }

    static let en = Words(OrbitL10n(.en))

    public static var tag: String { en.tag }
    public static var apply: String { en.apply }
    public static var decline: String { en.decline }
    public static var keep: String { en.keep }
    public static var chat: String { en.chat }
    public static var declinePlaceholder: String { en.declinePlaceholder }
    public static var applied: String { en.applied }
    public static var declined: String { en.declined }
    public static var showMore: String { en.showMore }
    public static var showLess: String { en.showLess }
    public static var stale: String { en.stale }
    public static var proposedPolicy: String { en.proposedPolicy }
    public static var viewChanges: String { en.viewChanges }
    public static var viewProposed: String { en.viewProposed }
    public static var viewPrevious: String { en.viewPrevious }
    public static var textUnchanged: String { en.textUnchanged }
    public static var reasonLead: String { en.reasonLead }
    public static var proposedAuthority: String { en.proposedAuthority }
    public static var proposedGuardrails: String { en.proposedGuardrails }
    public static var noPreviousPolicy: String { en.noPreviousPolicy }
    public static var foot: String { en.foot }
    public static var reason: String { en.reason }

    public static func outcomeLine(_ request: OwnerRequest, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let note = request.resolutionNote?.trimmingCharacters(in: .whitespacesAndNewlines)
        let said = note?.isEmpty == false ? note : nil
        switch request.state {
        case .done: return Words(l10n).applied
        case .declined:
            return said.map { l10n.t(OrbitL10n.Sessions.ownerRequestDeclinedNote, ["note": .text($0)]) }
                ?? l10n.t(OrbitL10n.Sessions.ownerRequestDeclined)
        case .expired: return l10n.t(OrbitL10n.Sessions.ownerRequestExpiredUnanswered)
        case .withdrawn:
            return said.map { l10n.t(OrbitL10n.Sessions.ownerRequestWithdrawnNote, ["note": .text($0)]) }
                ?? l10n.t(OrbitL10n.Sessions.ownerRequestWithdrawn)
        case .pending: return ""
        }
    }
}

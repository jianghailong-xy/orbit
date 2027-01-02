import SwiftUI
import OrbitKit

/// Reusable 5-stage progress strip (`Prepare -> Plan -> Verify -> Judge -> Land`/`Approve`)
/// shown in the inline Coordinator chat card (§11.3) and candidate receipts.
struct LandingStageStripView: View {
    let stages: [InlineLandingCopy.StagePill]
    var compact: Bool = false

    var body: some View {
        HorizontalScrollView(showsIndicators: false) {
            HStack(spacing: compact ? 3 : 4) {
                ForEach(Array(stages.enumerated()), id: \.element.id) { index, pill in
                    if index > 0 {
                        Image(systemName: "arrow.right")
                            .font(.orbitMicro.weight(.semibold))
                            .foregroundStyle(.tertiary)
                    }
                    stageBadge(pill)
                }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("landing-stage-strip")
    }

    private func stageBadge(_ pill: InlineLandingCopy.StagePill) -> some View {
        let fg: Color
        let bg: Color
        let border: Color
        switch pill.state {
        case .done:
            fg = .green
            bg = Color.green.opacity(0.11)
            border = Color.green.opacity(0.28)
        case .active:
            fg = .accentColor
            bg = Color.accentColor.opacity(0.12)
            border = Color.accentColor.opacity(0.35)
        case .awaitingOwner:
            fg = .purple
            bg = Color.purple.opacity(0.14)
            border = Color.purple.opacity(0.38)
        case .failed, .decisionUrgent:
            fg = .red
            bg = Color.red.opacity(0.12)
            border = Color.red.opacity(0.35)
        case .decision:
            fg = .orange
            bg = Color.orange.opacity(0.12)
            border = Color.orange.opacity(0.35)
        case .pending:
            fg = .secondary
            bg = Color.secondary.opacity(0.07)
            border = Color.secondary.opacity(0.20)
        }
        return HStack(spacing: compact ? 3 : 4) {
            switch pill.state {
            case .done:
                Image(systemName: "checkmark").font(.orbitMicro.weight(.bold))
            case .active:
                ProgressView().controlSize(.mini)
            case .awaitingOwner, .decision, .decisionUrgent:
                Image(systemName: "diamond.fill").font(.orbitPip)
            case .failed:
                Image(systemName: "xmark").font(.orbitMicro.weight(.bold))
            case .pending:
                Circle().strokeBorder(fg, lineWidth: 1.2).frame(width: 7, height: 7)
            }
            Text(pill.label)
                .font(.orbitMeta.weight(.semibold))
                .lineLimit(1)
        }
        .foregroundStyle(fg)
        .padding(.horizontal, compact ? 6 : 8)
        .padding(.vertical, compact ? 2.5 : 3)
        .background(bg, in: RoundedRectangle(cornerRadius: 6))
        .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(border, lineWidth: 1))
    }
}

/// Full Landings Window & detailed candidate card (§11.4, mockups 03 & 04):
/// Policy Agent Turn 1/Turn 2 notes with `Transcript ›`, mixed `SHELL`/`AGENT`/`GITHUB` rows,
/// read-derived `QUIET` liveness, `Intentionally skipped`, evidence thumbnails, Smart Catch-Up banner,
/// `verified tree == landed tree` seal, single-task failure routing, and `Decline…` / `Merge into main`.
/// A NEEDS_OWNER review and a decline draw the board's frames C–G (docs/mocks/landing-card-needs-owner-native):
/// the compact chat card carries the title, pill, stages, one line and one action; the full receipt (the Mac's
/// Details sheet, the iPhone's card) carries the steps, the question, Decide myself and the decline outcome.
struct LandingCandidateReceiptView: View {
    let candidate: ProjectLandingCandidate
    let now: Date
    let acting: Bool
    let actionError: String?
    var hasCoordinator = false
    var routedTaskTitle: String? = nil
    var routedTaskSessionId: String? = nil
    var showStageStrip: Bool = false
    /// The conversation's card on Mac and iPad: compact in every state, the full receipt in a Details sheet
    /// (board docs/mocks/landing-card-compact-popup). iPhone keeps its hybrid card and audit sheet.
    var chatCard: Bool = false
    /// The coordinator's open question bound to this candidate (frame D, `landingApproval.candidateId`).
    var boundQuestion: ProjectOpenItemRow? = nil
    /// The project's name and coordinator conversation, for frame C's coordinator row.
    var projectName: String? = nil
    var coordinatorSessionId: String? = nil
    /// The landing session of the coordinator's resubmission, for frame G's "New landing ›".
    var newLandingSessionId: String? = nil
    var onApprove: (() -> Void)? = nil
    /// Decline… sends what the decline means for the work and its reason (frame F).
    var onDecline: ((LandingDeclineReasonKind, String) -> Void)? = nil
    var onCancel: (() -> Void)? = nil
    /// Answers the bound question with an option index (frame D).
    var onAnswer: ((Int) -> Void)? = nil
    /// E2's "It's safe · let agents continue" (`POST …/clear-injection`), drawn only when `ownerActions.clearInjection`.
    var onClearInjection: (() -> Void)? = nil
    /// Closes the Details sheet once a session is opened from it: beside a conversation the card stays, and so would the sheet.
    var onLeave: (() -> Void)? = nil

    @Environment(\.openURL) private var openURL
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app: AppModel?
    /// The card's words in the reader's language.
    private var inline: InlineLandingCopy.Words { InlineLandingCopy.Words(l10n) }
    private var review: OwnerReviewLandingCopy.Words { OwnerReviewLandingCopy.Words(l10n) }
    private var compactCopy: CompactLandingCopy.Words { CompactLandingCopy.Words(l10n) }
    private var audit: InlineLandingCompact.Words { InlineLandingCompact.Words(l10n) }
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var hSize
    #endif
    @State private var passedStepsExpanded = false
    @State private var queuedStepsExpanded = false
    @State private var auditSheetTab: InlineLandingCompact.AuditTab?
    @State private var detailsOpen = false
    @State private var declineOpen = false
    @State private var decideMyself = false
    @State private var shellFoldOpen = false
    @State private var reviewerFoldOpen = false
    @State private var declinedChecksOpen = false
    @State private var chosenOption: Int?

    private var isCompactPhone: Bool {
        #if os(iOS)
        return hSize == .compact
        #else
        return false
        #endif
    }

    private var branch: String { InlineLandingCopy.shortBranch(candidate.upstreamRef) }
    /// The plan's current steps: a step the reviewer replaced (AMENDED) is history in the reviewer's fold only.
    private var steps: [ProjectLandingPlanStep] { candidate.currentSteps }
    private var reviewMode: OwnerReviewMode? { OwnerReviewLanding.mode(for: candidate, boundQuestion: boundQuestion) }
    private var isDeclined: Bool { candidate.state == .declined }
    /// Frame F: agents fix a check before this can land; not an owner card, no buttons.
    private var isAgentsFixing: Bool { candidate.isAgentsFixing }
    /// The board's folds and "Waits for the check above" apply to the cards it drew: a review, a decline and F.
    private var folded: Bool { reviewMode != nil || isDeclined || isAgentsFixing }
    private var agentCheckFailed: Bool {
        steps.contains { $0.kind == .agentCheck && $0.status.isRed }
    }
    private var isBlocked: Bool {
        candidate.state == .failed || candidate.state == .conflict
    }
    private var isHighRisk: Bool {
        candidate.plan?.riskLevel == .high
    }
    private var evidenceItems: [InlineLandingCopy.EvidenceItem] {
        InlineLandingCopy.evidenceItems(for: candidate, hasCoordinator: hasCoordinator, l10n: l10n)
    }

    var body: some View {
        Group {
            if isCompactPhone {
                compactCardBody
            } else if chatCard {
                chatCardBody
            } else {
                fullCardBody
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(cardFill, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(cardBorder, lineWidth: 1))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("landing-candidate-card-\(candidate.id)")
        .sheet(isPresented: $declineOpen) {
            LandingDeclineSheet(branch: branch, busy: acting) { kind, reason in
                declineOpen = false
                onDecline?(kind, reason)
            }
        }
        .sheet(item: $auditSheetTab) { initialTab in
            LandingCandidateAuditSheet(
                candidate: candidate,
                now: now,
                acting: acting,
                actionError: actionError,
                hasCoordinator: hasCoordinator,
                routedTaskTitle: routedTaskTitle,
                routedTaskSessionId: routedTaskSessionId,
                initialTab: initialTab,
                reviewMode: reviewMode,
                onApprove: onApprove,
                onDecline: onDecline,
                onCancel: onCancel,
                onClearInjection: onClearInjection,
                onOpenSession: openSession)
        }
    }

    @ViewBuilder private var fullCardBody: some View {
        if candidate.isMovedOn {
            movedOnBody(compact: false)
        } else if isDeclined {
            declinedBody(compact: false)
        } else if isAgentsFixing {
            agentsFixingBody(compact: false)
        } else if let reviewMode {
            reviewBody(reviewMode, compact: false)
        } else {
            receiptBody
        }
    }

    private var receiptBody: some View {
        VStack(alignment: .leading, spacing: 10) {
            header
            if showStageStrip {
                LandingStageStripView(stages: InlineLandingCopy.stages(for: candidate, l10n: l10n))
            }
            if candidate.fastCarried {
                fastCarriedBanner
            } else if candidate.catchUpAttempt > 0 || candidate.catchUpFromId != nil {
                smartCatchUpBanner
            }
            if candidate.state == .queuedToLand {
                queuedToLandBanner
            }
            if candidate.approvalCarried {
                approvalCarriedChip
            }
            if let plan = candidate.plan {
                policyAgentTurn1Box(plan)
            } else if let sessionId = candidate.planningSessionId {
                policyAgentPlanningRow(sessionId)
            }
            if let gateSummary = candidate.gateSummary, !gateSummary.isEmpty, candidate.gateVerdict != nil {
                policyAgentTurn2Box(summary: gateSummary, verdict: candidate.gateVerdict)
            }
            if !steps.isEmpty || candidate.pullRequest != nil {
                stepListBox
            }
            if !evidenceItems.isEmpty {
                LandingEvidenceThumbnailGrid(items: evidenceItems)
            }
            if let skipped = candidate.plan?.explicitlySkipped, !skipped.isEmpty {
                skippedBox(skipped)
            }
            if isBlocked, let routedTaskTitle {
                routedToAuthorBanner(taskTitle: routedTaskTitle, sessionId: routedTaskSessionId)
            }
            if let actionError, !actionError.isEmpty {
                Text(actionError)
                    .font(.orbitMeta)
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            }
            footer
        }
        .padding(14)
    }

    // MARK: - Compact chat card (Mac, iPad) and its Details sheet

    @ViewBuilder private var chatCardBody: some View {
        if candidate.isMovedOn {
            movedOnBody(compact: false)
        } else {
            chatCardContent
        }
    }

    private var chatCardContent: some View {
        VStack(alignment: .leading, spacing: 10) {
            chatCardSummary
                .contentShape(Rectangle())
                .onTapGesture { detailsOpen = true }
            if !evidenceItems.isEmpty {
                LandingEvidenceThumbnailGrid(items: evidenceItems)
            }
        }
        .padding(14)
        .sheet(isPresented: $detailsOpen) { detailsSheet }
    }

    private var chatCardSummary: some View {
        VStack(alignment: .leading, spacing: 10) {
            header
            if candidate.state != .landed && !isDeclined {
                LandingStageStripView(stages: reviewMode.map { OwnerReviewLanding.stages(for: candidate, mode: $0, l10n: l10n) }
                                      ?? InlineLandingCopy.stages(for: candidate, l10n: l10n))
            }
            if let actionError, !actionError.isEmpty {
                Text(actionError)
                    .font(.orbitMeta)
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 10) {
                if candidate.catchUpAttempt > 0 || candidate.catchUpFromId != nil {
                    Text("⚡ \(inline.smartCatchUpAttempt(max(1, candidate.catchUpAttempt)))")
                        .font(.orbitMeta.weight(.semibold))
                        .foregroundStyle(.orange)
                        .lineLimit(1)
                        .fixedSize()
                }
                chatLine
                Spacer(minLength: 8)
                chatActions
                if reviewMode == .question {
                    Button("\(compactCopy.answer) ›") { detailsOpen = true }
                        .buttonStyle(.borderedProminent)
                        .controlSize(.small)
                        .accessibilityIdentifier("landing-candidate-answer")
                } else {
                    Button("\(inline.details) ›") { detailsOpen = true }
                        .buttonStyle(.borderless)
                        .font(.orbitLabel.weight(.semibold))
                        .accessibilityIdentifier("landing-candidate-details")
                }
            }
        }
    }

    /// A review or a decline says its own line (or none); every other state says where the landing is.
    private var chatLineModel: InlineLandingCopy.ChatLine? {
        if folded {
            return OwnerReviewLanding.chatLine(for: candidate, mode: reviewMode,
                                               question: boundQuestion?.question?.question, l10n: l10n)
        }
        return InlineLandingCopy.chatLine(for: candidate, now: now, l10n: l10n)
    }

    @ViewBuilder private var chatLine: some View {
        switch chatLineModel {
        case .none:
            EmptyView()
        case let .lead(lead, text):
            (Text(lead).fontWeight(.semibold) + Text(" \(text)"))
                .font(.orbitMeta)
                .foregroundStyle(.primary)
                .lineLimit(1)
                .accessibilityIdentifier("landing-candidate-line")
        case let .running(name, duration, more):
            (Text([name, duration].compactMap { $0 }.joined(separator: " · ")).foregroundStyle(Color.accentColor)
             + Text(more > 0 ? "  \(inline.moreRunning(more))" : "").foregroundStyle(.secondary))
                .font(.orbitMeta)
                .lineLimit(1)
                .accessibilityIdentifier("landing-candidate-running-step")
        case let .quiet(text):
            // A badge, as the board draws it (landing-card-compact-popup, H3).
            Text(text)
                .font(.orbitMeta.weight(.semibold))
                .foregroundStyle(.orange)
                .lineLimit(1)
                .padding(.horizontal, 6)
                .padding(.vertical, 1)
                .background(Color.orange.opacity(0.16), in: Capsule())
        case let .verified(text):
            Label(text, systemImage: "checkmark")
                .font(.orbitMono)
                .foregroundStyle(.green)
                .lineLimit(1)
        case let .failed(text):
            Text(text)
                .font(.orbitMeta)
                .foregroundStyle(.red)
                .lineLimit(1)
        case let .plain(text):
            Text(text)
                .font(.orbitMeta)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
    }

    @ViewBuilder private var chatActions: some View {
        if reviewMode == .coordinator {
            if let coordinatorSessionId {
                Button("\(review.openConversation) ›") { openSession(coordinatorSessionId) }
                    .buttonStyle(.borderless)
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(Color.accentColor)
                    .accessibilityIdentifier("landing-candidate-open-conversation")
            }
        } else if reviewMode == .question {
            // Answer › opens the question in Details.
        } else if candidate.state == .awaitingOwner {
            ownerButtons()
        } else if candidate.state.isCancellable, let onCancel {
            Button(inline.cancel, role: .destructive, action: onCancel)
                .buttonStyle(.borderless)
                .font(.orbitLabel.weight(.semibold))
                .disabled(acting)
                .accessibilityIdentifier("landing-candidate-cancel")
        }
    }

    /// The full receipt, live: the sheet reads the same candidate the chat card polls.
    private var detailsSheet: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Text(inline.landingDetails)
                    .font(.orbitSubtext.weight(.bold))
                Spacer(minLength: 8)
                Button(audit.doneButton) { detailsOpen = false }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("landing-details-done")
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            Divider()
            ScrollView {
                LandingCandidateReceiptView(
                    candidate: candidate,
                    now: now,
                    acting: acting,
                    actionError: actionError,
                    hasCoordinator: hasCoordinator,
                    routedTaskTitle: routedTaskTitle,
                    routedTaskSessionId: routedTaskSessionId,
                    showStageStrip: true,
                    boundQuestion: boundQuestion,
                    projectName: projectName,
                    coordinatorSessionId: coordinatorSessionId,
                    newLandingSessionId: newLandingSessionId,
                    onApprove: onApprove,
                    onDecline: onDecline,
                    onCancel: onCancel,
                    onAnswer: onAnswer,
                    onClearInjection: onClearInjection,
                    onLeave: { detailsOpen = false })
                    .padding(16)
            }
        }
        #if os(macOS)
        .frame(minWidth: 640, idealWidth: 760, minHeight: 480, idealHeight: 720)
        #endif
        .accessibilityIdentifier("landing-details-sheet")
    }

    // MARK: - Compact iOS Hybrid Inline Layout

    private var hasAuditSheetContent: Bool {
        candidate.plan != nil
            || !steps.isEmpty
            || candidate.pullRequest != nil
            || (candidate.gateSummary?.isEmpty == false && candidate.gateVerdict != nil)
    }

    private var defaultAuditTab: InlineLandingCompact.AuditTab {
        if !steps.isEmpty || candidate.pullRequest != nil { return .steps }
        return InlineLandingCompact.availableTabs(for: candidate).first ?? .policy
    }

    @ViewBuilder private var compactCardBody: some View {
        if candidate.isMovedOn {
            movedOnBody(compact: true)
        } else if isDeclined {
            declinedBody(compact: true)
        } else if isAgentsFixing {
            agentsFixingBody(compact: true)
        } else if let reviewMode {
            reviewBody(reviewMode, compact: true)
        } else {
            hybridBody
        }
    }

    private var hybridBody: some View {
        VStack(alignment: .leading, spacing: 9) {
            compactHeader
            if showStageStrip {
                LandingStageStripView(stages: InlineLandingCopy.stages(for: candidate, l10n: l10n), compact: true)
            }
            if candidate.fastCarried {
                fastCarriedBanner
            } else if candidate.catchUpAttempt > 0 || candidate.catchUpFromId != nil {
                smartCatchUpBanner
            }
            if candidate.state == .queuedToLand {
                queuedToLandBanner
            }
            if candidate.approvalCarried {
                approvalCarriedChip
            }
            if !steps.isEmpty || candidate.pullRequest != nil {
                compactStepListBox
            }
            if !evidenceItems.isEmpty {
                LandingEvidenceThumbnailGrid(items: evidenceItems)
            }
            if let gateSummary = candidate.gateSummary, !gateSummary.isEmpty, candidate.gateVerdict != nil {
                compactTurn2Box(summary: gateSummary, verdict: candidate.gateVerdict)
            }
            if let plan = candidate.plan {
                compactPolicyDrillInRow(plan)
            } else if let sessionId = candidate.planningSessionId {
                policyAgentPlanningRow(sessionId)
            }
            if let skipped = candidate.plan?.explicitlySkipped, !skipped.isEmpty {
                compactSkippedDrillInRow(skipped)
            }
            if isBlocked, let routedTaskTitle {
                routedToAuthorBanner(taskTitle: routedTaskTitle, sessionId: routedTaskSessionId)
            }
            if let actionError, !actionError.isEmpty {
                Text(actionError)
                    .font(.orbitMeta)
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            }
            footer
        }
        .padding(12)
    }

    private var compactHeader: some View {
        let count = max(candidate.sourceTaskIds.count, candidate.sourceCommits.count)
        // Q4: a review state's title may wrap to two lines on iPhone, beside a pill that never shrinks.
        let title = reviewMode != nil || isAgentsFixing ? headerTitle : InlineLandingCompact.compactTitle(
            branch: branch, taskCount: count, state: candidate.state, agentCheckFailed: agentCheckFailed,
            failureCode: candidate.failureCode, l10n: l10n)
        return VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: reviewMode != nil ? .top : .center, spacing: 7) {
                headerGlyph
                    .padding(.top, reviewMode != nil ? 3 : 0)
                Text(title)
                    .font(.orbitSubtext.weight(.semibold))
                    .lineLimit(reviewMode != nil ? 2 : 1)
                    .minimumScaleFactor(reviewMode != nil ? 1 : 0.9)
                    .fixedSize(horizontal: false, vertical: reviewMode != nil)
                Spacer(minLength: 6)
                Text(headerPillText)
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(headerPillColor)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(headerPillColor.opacity(0.13), in: Capsule())
                    .lineLimit(1)
                    .fixedSize()
            }
            HStack(alignment: .center, spacing: 6) {
                if !compactSubtitleMeta.isEmpty {
                    Text(compactSubtitleMeta)
                        .font(.orbitMono)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 6)
                if hasAuditSheetContent {
                    Button("\(audit.fullReceiptLink) ›") {
                        auditSheetTab = defaultAuditTab
                    }
                    .buttonStyle(.borderless)
                    .font(.orbitMeta.weight(.semibold))
                    .accessibilityIdentifier("landing-compact-full-receipt")
                }
            }
        }
    }

    private var compactSubtitleMeta: String {
        var parts: [String] = []
        if candidate.state == .landed, let landed = candidate.landedSha {
            parts.append(l10n.t(OrbitL10n.Projects.landingCardCommit, ["sha": .text(InlineLandingCopy.shortSha(landed))]))
            if let elapsed = InlineLandingCopy.candidateElapsed(candidate, now: now, l10n: l10n) {
                parts.append(elapsed)
            }
        } else {
            if let tree = candidate.candidateTreeSha {
                parts.append(l10n.t(OrbitL10n.Projects.landingCardTree, ["sha": .text(InlineLandingCopy.shortSha(tree))]))
            }
            if isBlocked {
                parts.append(inline.nothingPushed(branch))
            } else if let base = candidate.baseSha {
                parts.append(l10n.t(OrbitL10n.Projects.landingCardBase, ["sha": .text(InlineLandingCopy.shortSha(base))]))
            }
            let count = candidate.sourceTaskIds.count
            if reviewMode != nil && count > 0 {
                parts.append(inline.taskCountLabel(count))
            }
        }
        return parts.joined(separator: " · ")
    }

    private var compactStepListBox: some View {
        let groups = InlineLandingCompact.groupSteps(steps)
        let hasPassedSection = !groups.passed.isEmpty
        let hasActiveSection = !groups.active.isEmpty
        let hasQueuedSection = !groups.queued.isEmpty
        return VStack(alignment: .leading, spacing: 0) {
            if hasPassedSection {
                if groups.foldsPassed {
                    compactPassedFoldSection(groups.passed)
                } else {
                    ForEach(Array(groups.passed.enumerated()), id: \.element.id) { idx, step in
                        if idx > 0 { Divider() }
                        compactStepRow(step, isActiveHighlight: false)
                    }
                }
            }
            if hasActiveSection {
                if hasPassedSection { Divider() }
                ForEach(Array(groups.active.enumerated()), id: \.element.id) { idx, step in
                    if idx > 0 { Divider() }
                    compactStepRow(step, isActiveHighlight: step.status == .running)
                }
            }
            if hasQueuedSection {
                if hasPassedSection || hasActiveSection { Divider() }
                if groups.foldsQueued {
                    compactQueuedFoldSection(groups.queued)
                } else {
                    ForEach(Array(groups.queued.enumerated()), id: \.element.id) { idx, step in
                        if idx > 0 { Divider() }
                        compactStepRow(step, isActiveHighlight: false)
                    }
                }
            }
            if let pr = candidate.pullRequest {
                if !steps.isEmpty { Divider() }
                githubPrStepRow(pr)
            }
        }
        .background(Color.primary.opacity(0.02), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.secondary.opacity(0.18), lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }

    @ViewBuilder
    private func compactPassedFoldSection(_ passed: [ProjectLandingPlanStep]) -> some View {
        let label = InlineLandingCompact.passedFoldLabel(passed, l10n: l10n)
        Button {
            withAnimation(.easeInOut(duration: 0.15)) { passedStepsExpanded.toggle() }
        } label: {
            HStack(spacing: 7) {
                Image(systemName: "checkmark")
                    .font(.orbitMeta.weight(.bold))
                    .foregroundStyle(.green)
                    .frame(width: 16, alignment: .center)
                Text(label.primary)
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(.primary)
                if let detail = label.detail {
                    Text(detail)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 6)
                Image(systemName: passedStepsExpanded ? "chevron.up" : "chevron.down")
                    .font(.orbitMicro.weight(.semibold))
                    .foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .background(passedStepsExpanded ? Color.green.opacity(0.05) : Color.secondary.opacity(0.03))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("landing-compact-passed-fold")
        if passedStepsExpanded {
            ForEach(passed) { step in
                Divider()
                compactStepRow(step, isActiveHighlight: false)
            }
        }
    }

    @ViewBuilder
    private func compactQueuedFoldSection(_ queued: [ProjectLandingPlanStep]) -> some View {
        let label = InlineLandingCompact.queuedFoldLabel(queued, l10n: l10n)
        Button {
            withAnimation(.easeInOut(duration: 0.15)) { queuedStepsExpanded.toggle() }
        } label: {
            HStack(spacing: 7) {
                Circle()
                    .strokeBorder(Color.secondary, lineWidth: 1.2)
                    .frame(width: 8, height: 8)
                    .frame(width: 16, alignment: .center)
                Text(label.primary)
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(.primary)
                if let detail = label.detail {
                    Text(detail)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 6)
                Image(systemName: queuedStepsExpanded ? "chevron.up" : "chevron.down")
                    .font(.orbitMicro.weight(.semibold))
                    .foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .background(Color.secondary.opacity(0.03))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("landing-compact-queued-fold")
        if queuedStepsExpanded {
            ForEach(queued) { step in
                Divider()
                compactStepRow(step, isActiveHighlight: false)
            }
        }
    }

    private func compactStepRow(_ step: ProjectLandingPlanStep, isActiveHighlight: Bool) -> some View {
        let waitLine = OwnerReviewLanding.waitLine(for: step, candidate: candidate, folded: folded, l10n: l10n)
        let waits = waitLine != nil
        let noResult = InlineLandingCopy.noResultLine(for: step, candidate: candidate, hasCoordinator: hasCoordinator, l10n: l10n)
        let needsDecision = InlineLandingCopy.stepLeftWithoutResult(step) && noResult == nil
        let baseline = OwnerReviewLanding.baselineLine(for: step, l10n: l10n)
        let ownLine = step.status.isRed || step.fromHardGuardrail || step.quiet || baseline != nil
        let subtitle = waitLine ?? baseline ?? InlineLandingCompact.compactStepSubtitle(step, l10n: l10n)
        return LandingStepOpener(
            step: step, landingSessionId: candidate.landingSessionId,
            fill: isActiveHighlight ? Color.accentColor.opacity(0.04)
                : needsDecision && folded ? Color.orange.opacity(0.06) : Color.clear
        ) {
            HStack(alignment: .top, spacing: 8) {
                stepStatusGlyph(step, noResult: noResult, l10n: l10n)
                    .frame(width: 16, alignment: .center)
                    .padding(.top, 2)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(step.name)
                            .font(.orbitSubtext.weight(.semibold))
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 4)
                        HStack(spacing: 6) {
                            if step.status == .reused {
                                Text(audit.reusedTag)
                                    .font(.orbitMeta)
                                    .foregroundStyle(.secondary)
                            } else if !waits, let dur = InlineLandingCopy.stepDuration(step, now: now, l10n: l10n) {
                                Text(dur)
                                    .font(.orbitMeta)
                                    .foregroundStyle(step.status == .running ? Color.accentColor : Color.secondary)
                                    .monospacedDigit()
                            }
                            stepTrailingLink(step)
                        }
                    }
                    HStack(spacing: 5) {
                        Text(step.kind == .agentCheck ? inline.badgeAgent : inline.badgeShell)
                            .font(.orbitMicroLabel.weight(.bold))
                            .foregroundStyle(step.kind == .agentCheck ? Color.purple : Color.secondary)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1.5)
                            .background((step.kind == .agentCheck ? Color.purple : Color.secondary).opacity(0.12),
                                        in: RoundedRectangle(cornerRadius: 4))
                        if needsDecision { needsDecisionCapsule(l10n) }
                        if step.status == .fastCarried { fastCarriedStepCapsule(l10n) }
                        if step.status == .preexisting { onMainCapsule(l10n) }
                        LandingSandboxBadge(step: step, detailed: false)
                        if step.fromHardGuardrail {
                            Text(inline.hardGuardrailBadge)
                                .font(.orbitMicro.weight(.semibold))
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 5).padding(.vertical, 1.5)
                                .background(Color.secondary.opacity(0.12), in: Capsule())
                        }
                        if step.quiet {
                            Text(inline.quietLabel(seconds: step.quietSeconds))
                                .font(.orbitMicroLabel.weight(.semibold))
                                .foregroundStyle(.orange)
                                .padding(.horizontal, 5).padding(.vertical, 1.5)
                                .background(Color.orange.opacity(0.14), in: Capsule())
                        }
                        if !needsDecision, noResult == nil,
                           let detail = subtitle, !detail.isEmpty, !ownLine {
                            Text(detail)
                                .font(step.kind == .shell && step.summary == nil && !waits ? .orbitMono : .orbitMeta)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                    }
                    if InlineLandingCopy.stepLeftWithoutResult(step) {
                        noResultStepDetail(line: noResult, note: step.summary, l10n: l10n)
                            .font(.orbitLabel)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    } else if let detail = subtitle, !detail.isEmpty, ownLine {
                        Text(detail)
                            .font(step.kind == .shell && step.summary == nil ? .orbitMono : .orbitLabel)
                            .foregroundStyle(step.status.isRed ? Color.red : Color.secondary)
                            .lineLimit(step.status.isRed ? 3 : 1)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
        }
    }

    private func compactTurn2Box(summary: String, verdict: GateVerdict?) -> some View {
        Button {
            auditSheetTab = .policy
        } label: {
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 6) {
                    Image(systemName: "sparkle").font(.orbitMeta.weight(.bold)).foregroundStyle(.purple)
                    Text(inline.policyAgentTurn2SignOff)
                        .font(.orbitMeta.weight(.bold))
                        .foregroundStyle(.purple)
                        .lineLimit(1)
                    Spacer(minLength: 6)
                    Text("\(audit.reviewLink) ›")
                        .font(.orbitMeta.weight(.semibold))
                        .foregroundStyle(.purple)
                }
                Text(summary + (verdict.map { " " + l10n.t(OrbitL10n.Projects.landingCardVerdict, ["verdict": .text($0.rawValue)]) } ?? ""))
                    .font(.orbitLabel)
                    .foregroundStyle(.primary)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
            }
            .padding(9)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.purple.opacity(0.07), in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.purple.opacity(0.24), lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("landing-policy-turn2-box")
    }

    private func compactPolicyDrillInRow(_ plan: ProjectLandingPlan) -> some View {
        let verifiedWiki = plan.wikiSourcesUsed.filter(\.verified)
        let findingsCount = plan.staticDiffFindings.count
        return Button {
            auditSheetTab = .policy
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Image(systemName: "sparkle").font(.orbitMeta.weight(.bold)).foregroundStyle(.purple)
                    Text(isHighRisk ? inline.policyAgentEscalatedDepth : inline.policyAgentIndependentGate)
                        .font(.orbitMeta.weight(.bold))
                        .foregroundStyle(.purple)
                        .lineLimit(1)
                    Spacer(minLength: 6)
                    if isHighRisk && !verifiedWiki.isEmpty {
                        Text(audit.wikiTrapShort)
                            .font(.orbitMicroLabel.weight(.semibold))
                            .foregroundStyle(.purple)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 1.5)
                            .background(Color.purple.opacity(0.12), in: Capsule())
                    }
                }
                HStack(spacing: 6) {
                    if findingsCount > 0 {
                        Text(InlineLandingCompact.findingsCountLabel(findingsCount, l10n: l10n))
                            .font(.orbitLabel.weight(.semibold))
                            .foregroundStyle(.purple)
                            .lineLimit(1)
                    } else if !plan.rationale.isEmpty {
                        Text(plan.rationale)
                            .font(.orbitLabel)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    } else {
                        Text(audit.policyReviewSummary)
                            .font(.orbitLabel)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 6)
                    Text("\(audit.reviewLink) ›")
                        .font(.orbitMeta.weight(.semibold))
                        .foregroundStyle(.purple)
                }
            }
            .padding(9)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.purple.opacity(0.07), in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.purple.opacity(0.22), lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("landing-compact-policy-row")
    }

    private func compactSkippedDrillInRow(_ skipped: [LandingSkippedCheck]) -> some View {
        Button {
            auditSheetTab = .skipped
        } label: {
            HStack(spacing: 6) {
                Text(InlineLandingCompact.skippedRowLabel(skipped.count, l10n: l10n))
                    .font(.orbitLabel.weight(.medium))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                Spacer(minLength: 6)
                Image(systemName: "chevron.right")
                    .font(.orbitMicro.weight(.semibold))
                    .foregroundStyle(.tertiary)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.secondary.opacity(0.05), in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.secondary.opacity(0.16), lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("landing-intentionally-skipped")
    }

    private var isApprovalQueued: Bool { candidate.state == .awaitingOwner && candidate.approvalQueued }

    private var cardFill: Color {
        if isDeclined || isAgentsFixing || candidate.isMovedOn { return Color.secondary.opacity(0.04) }
        if isApprovalQueued { return Color.green.opacity(0.04) }
        if reviewMode == .untrusted { return Color.red.opacity(0.04) }
        if reviewMode != nil { return Color.orange.opacity(0.05) }
        if candidate.state == .landed { return Color.green.opacity(0.04) }
        if isBlocked { return Color.red.opacity(0.04) }
        if candidate.state == .awaitingOwner { return Color.purple.opacity(0.04) }
        return Color.secondary.opacity(0.04)
    }

    private var cardBorder: Color {
        if isDeclined || isAgentsFixing || candidate.isMovedOn { return Color.secondary.opacity(0.25) }
        if isApprovalQueued { return Color.green.opacity(0.32) }
        if reviewMode == .untrusted { return Color.red.opacity(0.32) }
        if reviewMode != nil { return Color.orange.opacity(0.35) }
        if candidate.state == .landed { return Color.green.opacity(0.32) }
        if isBlocked { return Color.red.opacity(0.32) }
        if candidate.state == .awaitingOwner { return Color.purple.opacity(0.35) }
        return Color.accentColor.opacity(0.28)
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                headerGlyph
                Text(headerTitle)
                    .font(.orbitSubtext.weight(.semibold))
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                Text(headerPillText)
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(headerPillColor)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(headerPillColor.opacity(0.13), in: Capsule())
                    .lineLimit(1)
            }
            if !isDeclined {
                Text(subtitleMeta)
                    .font(.orbitMono)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
            }
        }
    }

    @ViewBuilder private var headerGlyph: some View {
        if isDeclined {
            // The chat card marks a decline ×; the full card keeps the DECLINED minus.circle (board G).
            Image(systemName: chatCard && !isCompactPhone ? "xmark" : "minus.circle")
                .font(.orbitSubtext.weight(chatCard ? .bold : .regular)).foregroundStyle(.secondary)
        } else if isApprovalQueued {
            Image(systemName: "checkmark").font(.orbitSubtext.weight(.bold)).foregroundStyle(.green)
        } else if isAgentsFixing {
            Image(systemName: "circle.lefthalf.filled").font(.orbitMeta).foregroundStyle(.secondary)
        } else if let reviewMode {
            switch reviewMode {
            case .coordinator:
                Image(systemName: "circle.lefthalf.filled").font(.orbitMeta).foregroundStyle(.orange)
            case .untrusted:
                Image(systemName: "diamond.fill").font(.orbitMeta).foregroundStyle(.red)
            case .question, .ownerReview:
                Image(systemName: "diamond.fill").font(.orbitMeta).foregroundStyle(.orange)
            }
        } else {
            stateGlyph
        }
    }

    @ViewBuilder private var stateGlyph: some View {
        switch candidate.state {
        case .landed:
            Image(systemName: "checkmark").font(.orbitSubtext.weight(.bold)).foregroundStyle(.green)
        case .conflict, .failed:
            Image(systemName: "xmark").font(.orbitSubtext.weight(.bold)).foregroundStyle(.red)
        case .awaitingOwner:
            Image(systemName: "diamond.fill").font(.orbitMeta).foregroundStyle(.purple)
        case .queuedToLand:
            Image(systemName: "clock").font(.orbitMeta.weight(.semibold)).foregroundStyle(candidate.queuedBy == "OWNER" ? .green : .blue)
        case .declined, .cancelled, .superseded:
            Image(systemName: "minus.circle").font(.orbitSubtext).foregroundStyle(.secondary)
        default:
            ProgressView().controlSize(.mini)
        }
    }

    private var headerTitle: String {
        if isDeclined { return OwnerReviewLanding.declinedTitle(candidate, now: now, l10n: l10n, reader: app?.teamReader) }
        if isAgentsFixing { return review.agentsFixingTitle }
        let count = max(candidate.sourceTaskIds.count, candidate.sourceCommits.count)
        if let reviewMode { return OwnerReviewLanding.title(reviewMode, branch: branch, taskCount: count, l10n: l10n) }
        switch candidate.state {
        case .landed:
            return inline.landedIntoTitle(branch, taskCount: count)
        case .awaitingOwner:
            return inline.readyForApprovalTitle(branch)
        case .conflict, .failed:
            return inline.blockedTitle(agentCheckFailed: agentCheckFailed, failureCode: candidate.failureCode)
        default:
            return inline.landingIntoTitle(branch, taskCount: count)
        }
    }

    private var headerPillText: String {
        if isDeclined { return review.declined }
        if isApprovalQueued { return review.approved }
        if isAgentsFixing { return review.agentsFixing }
        if let reviewMode { return OwnerReviewLanding.pill(reviewMode, l10n: l10n) }
        if candidate.state == .landed { return inline.gatePassed }
        if candidate.state == .awaitingOwner && isHighRisk { return inline.highRiskDiff }
        if isBlocked && routedTaskSessionId != nil { return inline.fixingInAuthorSession }
        // The chat card's line already says how long it has been quiet; its pill keeps the state, as on web and Android.
        if candidate.quiet && !chatCard { return inline.quietLabel(seconds: candidate.quietSeconds) }
        return InlineLandingCopy.stateBadge(candidate, now: now, l10n: l10n)
    }

    private var headerPillColor: Color {
        if isDeclined || isAgentsFixing { return .secondary }
        if isApprovalQueued { return .green }
        if reviewMode == .untrusted { return .red }
        if reviewMode != nil { return .orange }
        if candidate.state == .landed { return .green }
        if isBlocked { return .red }
        if candidate.quiet && !chatCard { return .orange }
        if candidate.state == .awaitingOwner { return isHighRisk ? .orange : .purple }
        if candidate.state == .queuedToLand { return candidate.queuedBy == "OWNER" ? .green : .blue }
        return .accentColor
    }

    private var subtitleMeta: String {
        var parts: [String] = []
        if candidate.state == .landed, let landed = candidate.landedSha {
            parts.append(l10n.t(OrbitL10n.Projects.landingCardCommit, ["sha": .text(InlineLandingCopy.shortSha(landed))]))
            if let elapsed = InlineLandingCopy.candidateElapsed(candidate, now: now, l10n: l10n) {
                parts.append(l10n.t(OrbitL10n.Projects.landingCardTotal, ["duration": .text(elapsed)]))
            }
        } else {
            if let tree = candidate.candidateTreeSha {
                parts.append(l10n.t(OrbitL10n.Projects.landingCardCandidateTree, ["sha": .text(InlineLandingCopy.shortSha(tree))]))
            }
            if isBlocked {
                parts.append(inline.nothingPushed(branch))
            } else if let base = candidate.baseSha {
                parts.append(l10n.t(OrbitL10n.Projects.landingCardBase, ["sha": .text(InlineLandingCopy.shortSha(base))]))
            }
            let count = candidate.sourceTaskIds.count
            if candidate.state == .awaitingOwner && count > 0 {
                parts.append(inline.taskCountLabel(count))
            }
        }
        return parts.joined(separator: " · ")
    }

    private var fastCarriedBanner: some View {
        let from7 = candidate.fastCarryFromBaseSha.map(InlineLandingCopy.shortSha)
        let to7 = candidate.baseSha.map(InlineLandingCopy.shortSha)
        return VStack(alignment: .leading, spacing: 2) {
            Text(inline.fastCarriedOnto(branch, fromBase7: from7, toBase7: to7))
                .font(.orbitLabel.weight(.semibold))
                .foregroundStyle(.green)
            Text(inline.fastCarriedRationale)
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.green.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.green.opacity(0.24), lineWidth: 1))
        .accessibilityIdentifier("landing-fast-carried-banner")
    }

    private var queuedToLandBanner: some View {
        let priority = candidate.catchUpAttempt > 0 || candidate.catchUpFromId != nil
        let subtitle = candidate.queuedBy == "OWNER"
            ? inline.approvedQueuedSubtitle(branch)
            : (priority ? inline.queuedPrioritySubtitle(branch) : inline.queuedWaitingSubtitle(branch))
        return Text(subtitle)
            .font(.orbitLabel)
            .foregroundStyle(.secondary)
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.blue.opacity(0.07), in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.blue.opacity(0.22), lineWidth: 1))
            .accessibilityIdentifier("landing-queued-banner")
    }

    private var approvalCarriedChip: some View {
        let digest8 = candidate.candidatePatchDigest.map { String($0.prefix(8)) }
        return Text(inline.approvalCarried(digest8))
            .font(.orbitMicroLabel.weight(.semibold))
            .foregroundStyle(.green)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(Color.green.opacity(0.10), in: Capsule())
            .accessibilityIdentifier("landing-approval-carried-chip")
    }

    private var smartCatchUpBanner: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "bolt.fill")
                .font(.orbitSubtext)
                .foregroundStyle(.orange)
            VStack(alignment: .leading, spacing: 2) {
                Text(inline.smartCatchUpTitle)
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(.primary)
                Text(inline.smartCatchUpSummary(attempt: max(1, candidate.catchUpAttempt)))
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.accentColor.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.accentColor.opacity(0.24), lineWidth: 1))
        .accessibilityIdentifier("landing-smart-catchup-banner")
    }

    /// The Policy Agent while it is still writing the plan: nothing to read yet, but its session is live.
    private func policyAgentPlanningRow(_ sessionId: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "sparkle").font(.orbitMeta.weight(.bold)).foregroundStyle(.purple)
            Text(inline.policyAgentIndependentGate)
                .font(.orbitMeta.weight(.bold))
                .foregroundStyle(.purple)
                .lineLimit(1)
            Spacer(minLength: 6)
            Button("\(inline.watchLink) ›") { openSession(sessionId) }
                .buttonStyle(.borderless)
                .font(.orbitMeta.weight(.semibold))
                .foregroundStyle(.purple)
                .accessibilityIdentifier("landing-policy-watch-link")
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.purple.opacity(0.07), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.purple.opacity(0.22), lineWidth: 1))
    }

    private func policyAgentTurn1Box(_ plan: ProjectLandingPlan) -> some View {
        let verifiedWiki = plan.wikiSourcesUsed.filter(\.verified)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "sparkle").font(.orbitMeta.weight(.bold)).foregroundStyle(.purple)
                Text(isHighRisk ? inline.policyAgentEscalatedDepth : inline.policyAgentIndependentGate)
                    .font(.orbitMeta.weight(.bold))
                    .foregroundStyle(.purple)
                Spacer(minLength: 6)
                if isHighRisk && !verifiedWiki.isEmpty {
                    Text(inline.wikiTrapMatched)
                        .font(.orbitMeta.weight(.semibold))
                        .foregroundStyle(.purple)
                }
                if let sessionId = candidate.policySessionId, !sessionId.isEmpty {
                    Button("\(inline.transcriptLink) ›") {
                        openSession(sessionId)
                    }
                    .buttonStyle(.borderless)
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(.purple)
                    .accessibilityIdentifier("landing-policy-transcript-link")
                }
            }
            if !plan.rationale.isEmpty {
                Text(plan.rationale)
                    .font(.orbitSubtext)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !plan.staticDiffFindings.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(plan.staticDiffFindings, id: \.self) { finding in
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text("•").foregroundStyle(.purple)
                            Text(finding).font(.orbitLabel).foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
            }
            // The steps the reviewer replaced stay here as history, struck through, and are never counted.
            ForEach(candidate.amendedSteps) { amended in
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("•").foregroundStyle(.purple)
                    (Text(amended.step.name).strikethrough()
                     + Text(" — \(amended.replacedBy.map(review.replacedByStep) ?? review.replacedByReviewer)"))
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityIdentifier("landing-amended-step-\(amended.step.id)")
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.purple.opacity(0.07), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.purple.opacity(0.22), lineWidth: 1))
    }

    private func policyAgentTurn2Box(summary: String, verdict: GateVerdict?) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "sparkle").font(.orbitMeta.weight(.bold)).foregroundStyle(.purple)
                Text(inline.policyAgentTurn2SignOff)
                    .font(.orbitMeta.weight(.bold))
                    .foregroundStyle(.purple)
                Spacer(minLength: 6)
                if let sessionId = candidate.policySessionId, !sessionId.isEmpty {
                    Button("\(inline.transcriptLink) ›") {
                        openSession(sessionId)
                    }
                    .buttonStyle(.borderless)
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(.purple)
                }
            }
            Text(summary + (verdict.map { " " + l10n.t(OrbitL10n.Projects.landingCardVerdict, ["verdict": .text($0.rawValue)]) } ?? ""))
                .font(.orbitSubtext)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.purple.opacity(0.07), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.purple.opacity(0.24), lineWidth: 1))
        .accessibilityIdentifier("landing-policy-turn2-box")
    }

    private var stepListBox: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(steps.enumerated()), id: \.element.id) { index, step in
                if index > 0 { Divider() }
                stepRow(step)
            }
            if let pr = candidate.pullRequest {
                if !steps.isEmpty { Divider() }
                githubPrStepRow(pr)
            }
        }
        .background(Color.primary.opacity(0.02), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.secondary.opacity(0.18), lineWidth: 1))
    }

    private func stepRow(_ step: ProjectLandingPlanStep) -> some View {
        let waitLine = OwnerReviewLanding.waitLine(for: step, candidate: candidate, folded: folded, l10n: l10n)
        let waits = waitLine != nil
        let noResult = InlineLandingCopy.noResultLine(for: step, candidate: candidate, hasCoordinator: hasCoordinator, l10n: l10n)
        let needsDecision = InlineLandingCopy.stepLeftWithoutResult(step) && noResult == nil
        return LandingStepOpener(
            step: step, landingSessionId: candidate.landingSessionId,
            fill: needsDecision && folded ? Color.orange.opacity(0.06) : Color.clear
        ) {
            HStack(alignment: .top, spacing: 8) {
                stepStatusGlyph(step, noResult: noResult, l10n: l10n)
                    .frame(width: 16, alignment: .center)
                    .padding(.top, 2)
                Text(step.kind == .agentCheck ? inline.badgeAgent : inline.badgeShell)
                    .font(.orbitMicroLabel.weight(.bold))
                    .foregroundStyle(step.kind == .agentCheck ? Color.purple : Color.secondary)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background((step.kind == .agentCheck ? Color.purple : Color.secondary).opacity(0.12),
                                in: RoundedRectangle(cornerRadius: 4))
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(step.name)
                            .font(.orbitSubtext.weight(.semibold))
                            .fixedSize(horizontal: false, vertical: true)
                        if needsDecision { needsDecisionCapsule(l10n) }
                        if step.status == .fastCarried { fastCarriedStepCapsule(l10n) }
                        if step.status == .preexisting { onMainCapsule(l10n) }
                        LandingSandboxBadge(step: step, detailed: true)
                        if step.fromHardGuardrail {
                            Text(inline.hardGuardrailBadge)
                                .font(.orbitMicro.weight(.semibold))
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 5).padding(.vertical, 1)
                                .background(Color.secondary.opacity(0.12), in: Capsule())
                        }
                        if step.quiet {
                            Text(inline.quietLabel(seconds: step.quietSeconds))
                                .font(.orbitMicroLabel.weight(.semibold))
                                .foregroundStyle(.orange)
                                .padding(.horizontal, 6).padding(.vertical, 1)
                                .background(Color.orange.opacity(0.14), in: Capsule())
                        }
                    }
                    if InlineLandingCopy.stepLeftWithoutResult(step) {
                        noResultStepDetail(line: noResult, note: step.summary, l10n: l10n)
                            .font(.orbitLabel)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    } else if let detail = waitLine ?? OwnerReviewLanding.baselineLine(for: step, l10n: l10n) ?? stepSubtitle(step), !detail.isEmpty {
                        Text(detail)
                            .font(step.kind == .shell && step.summary == nil && !waits ? .orbitMono : .orbitLabel)
                            .foregroundStyle(step.status.isRed ? Color.red : Color.secondary)
                            .lineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 6)
                HStack(spacing: 6) {
                    if !waits, let dur = InlineLandingCopy.stepDuration(step, now: now, l10n: l10n) {
                        Text(dur)
                            .font(.orbitMeta)
                            .foregroundStyle(step.status == .running ? Color.accentColor : Color.secondary)
                            .monospacedDigit()
                    }
                    stepTrailingLink(step)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
        }
    }

    private func stepSubtitle(_ step: ProjectLandingPlanStep) -> String? {
        if step.status == .fastCarried, let base = step.originalReceiptBaseSha, !base.isEmpty {
            return inline.fastCarriedStepDetail(InlineLandingCopy.shortSha(base))
        }
        if let summary = step.summary, !summary.isEmpty { return summary }
        if step.status == .reused { return inline.reusedFromPrior }
        if step.kind == .agentCheck && step.status == .running {
            return inline.readOnlyVerifierLive
        }
        return step.spec?.command ?? step.why
    }

    @ViewBuilder private func stepTrailingLink(_ step: ProjectLandingPlanStep) -> some View {
        if step.kind == .agentCheck, let verifierId = step.verifierSessionId, !verifierId.isEmpty {
            let label = step.status == .running
                ? inline.watchLink
                : (step.status == .failed && !step.evidenceFileIds.isEmpty ? inline.screenshotLink : inline.reportLink)
            Button("\(label) ›") { openSession(verifierId) }
                .buttonStyle(.borderless)
                .font(.orbitMeta.weight(.semibold))
        }
    }

    private func githubPrStepRow(_ pr: LandingPullRequestView) -> some View {
        HStack(spacing: 8) {
            Image(systemName: pr.state == "MERGED" ? "checkmark" : "arrow.triangle.pull")
                .font(.orbitMeta.weight(.bold))
                .foregroundStyle(pr.state == "MERGED" ? .green : .accentColor)
                .frame(width: 16)
            Text(inline.badgeGithub)
                .font(.orbitMicroLabel.weight(.bold))
                .foregroundStyle(.blue)
                .padding(.horizontal, 6).padding(.vertical, 2)
                .background(Color.blue.opacity(0.12), in: RoundedRectangle(cornerRadius: 4))
            Text(pr.number.map { "PR #\($0)" } ?? "PR")
                .font(.orbitSubtext.weight(.semibold))
            Spacer(minLength: 6)
            if let urlStr = pr.url, let url = URL(string: urlStr) {
                Button("\(inline.prLink) ›") { openURL(url) }
                    .buttonStyle(.borderless)
                    .font(.orbitMeta.weight(.semibold))
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
    }

    private func skippedBox(_ skipped: [LandingSkippedCheck]) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(inline.intentionallySkippedHeader)
                .font(.orbitMicroLabel.weight(.bold))
                .foregroundStyle(.secondary)
            ForEach(skipped) { item in
                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    Text("·").foregroundStyle(.secondary)
                    (Text(item.checkName).fontWeight(.semibold)
                     + Text(" — \(item.reason)").foregroundColor(.secondary))
                        .font(.orbitLabel)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.secondary.opacity(0.05), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.secondary.opacity(0.16), lineWidth: 1))
        .accessibilityIdentifier("landing-intentionally-skipped")
    }

    private func routedToAuthorBanner(taskTitle: String, sessionId: String?) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            (Text("\(inline.autoRouted(taskTitle)) ").fontWeight(.semibold)
             + Text(inline.autoRoutedSuffix))
                .font(.orbitLabel)
                .fixedSize(horizontal: false, vertical: true)
            if let sessionId, !sessionId.isEmpty {
                Button("\(inline.openTaskSession) ›") { openSession(sessionId) }
                    .buttonStyle(.borderless)
                    .font(.orbitLabel.weight(.semibold))
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.orange.opacity(0.10), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.orange.opacity(0.28), lineWidth: 1))
    }

    private var footer: some View {
        HStack(spacing: 10) {
            if candidate.state == .landed, let tree = candidate.candidateTreeSha {
                Label(inline.verifiedEqualsLanded(tree), systemImage: "checkmark")
                    .font(.orbitMono)
                    .foregroundStyle(.green)
                    .lineLimit(1)
            } else if candidate.state == .awaitingOwner, let seal = awaitingSeal {
                Label(seal, systemImage: "checkmark")
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(.green)
                    .lineLimit(1)
            } else {
                Text(candidate.quiet
                     ? inline.quietLabel(seconds: candidate.quietSeconds)
                     : inline.livenessHealthyReceipt)
                    .font(.orbitMeta)
                    .foregroundStyle(candidate.quiet ? .orange : .secondary)
                    .lineLimit(1)
            }
            Spacer(minLength: 8)
            if candidate.state == .awaitingOwner {
                ownerButtons()
            } else if candidate.state.isCancellable, let onCancel {
                Button(inline.cancelLanding, role: .destructive, action: onCancel)
                    .buttonStyle(.borderless)
                    .font(.orbitLabel.weight(.semibold))
                    .disabled(acting)
                    .accessibilityIdentifier("landing-candidate-cancel")
            }
        }
    }

    /// The awaiting footer's seal: "All 7 checks verified" from an older server, the design's seal once every check is
    /// done, and nothing while checks are unfinished.
    private var awaitingSeal: String? {
        guard let tree = candidate.candidateTreeSha else { return nil }
        if candidate.verification == nil { return inline.allChecksVerified(count: steps.count, treeSha: tree) }
        return OwnerReviewLanding.treeSeal(candidate, l10n: l10n)
    }

    private func openSession(_ id: String) {
        onLeave?()
        if let url = URL(string: "orbit-session:\(PublicID.toPublic(id))") {
            openURL(url)
        }
    }
}

/// Tabbed native audit sheet opened from the compact iOS Hybrid Landing card.
/// Keeps long Policy Agent rationale, static diff findings, full step receipts, and skipped check
/// justifications readable at full sheet width without hijacking chat transcript scrollback.
struct LandingCandidateAuditSheet: View {
    let candidate: ProjectLandingCandidate
    let now: Date
    let acting: Bool
    let actionError: String?
    let hasCoordinator: Bool
    let routedTaskTitle: String?
    let routedTaskSessionId: String?
    let reviewMode: OwnerReviewMode?
    let onApprove: (() -> Void)?
    let onDecline: ((LandingDeclineReasonKind, String) -> Void)?
    let onCancel: (() -> Void)?
    let onClearInjection: (() -> Void)?
    let onOpenSession: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.l10n) private var l10n
    /// The card's words in the reader's language.
    private var inline: InlineLandingCopy.Words { InlineLandingCopy.Words(l10n) }
    private var review: OwnerReviewLandingCopy.Words { OwnerReviewLandingCopy.Words(l10n) }
    private var compactCopy: CompactLandingCopy.Words { CompactLandingCopy.Words(l10n) }
    private var audit: InlineLandingCompact.Words { InlineLandingCompact.Words(l10n) }
    @State private var selectedTab: InlineLandingCompact.AuditTab
    @State private var declineOpen = false

    init(candidate: ProjectLandingCandidate,
         now: Date,
         acting: Bool,
         actionError: String?,
         hasCoordinator: Bool,
         routedTaskTitle: String?,
         routedTaskSessionId: String?,
         initialTab: InlineLandingCompact.AuditTab,
         reviewMode: OwnerReviewMode?,
         onApprove: (() -> Void)?,
         onDecline: ((LandingDeclineReasonKind, String) -> Void)?,
         onCancel: (() -> Void)?,
         onClearInjection: (() -> Void)? = nil,
         onOpenSession: @escaping (String) -> Void) {
        self.candidate = candidate
        self.now = now
        self.acting = acting
        self.actionError = actionError
        self.hasCoordinator = hasCoordinator
        self.routedTaskTitle = routedTaskTitle
        self.routedTaskSessionId = routedTaskSessionId
        self.reviewMode = reviewMode
        self.onApprove = onApprove
        self.onDecline = onDecline
        self.onCancel = onCancel
        self.onClearInjection = onClearInjection
        self.onOpenSession = onOpenSession
        let tabs = InlineLandingCompact.availableTabs(for: candidate)
        let resolved = tabs.contains(initialTab) ? initialTab : (tabs.first ?? .steps)
        _selectedTab = State(initialValue: resolved)
    }

    private var branch: String { InlineLandingCopy.shortBranch(candidate.upstreamRef) }
    private var steps: [ProjectLandingPlanStep] { candidate.currentSteps }
    private var tabs: [InlineLandingCompact.AuditTab] { InlineLandingCompact.availableTabs(for: candidate) }
    private var isHighRisk: Bool { candidate.plan?.riskLevel == .high }
    private var isBlocked: Bool { candidate.state == .failed || candidate.state == .conflict }

    private var evidenceItems: [InlineLandingCopy.EvidenceItem] {
        InlineLandingCopy.evidenceItems(for: candidate, hasCoordinator: hasCoordinator, l10n: l10n)
    }

    /// "All 7 checks verified" from an older server, the design's seal once every check is done, else nothing.
    private var awaitingSeal: String? {
        guard let tree = candidate.candidateTreeSha else { return nil }
        if candidate.verification == nil { return inline.allChecksVerified(count: steps.count, treeSha: tree) }
        return OwnerReviewLanding.treeSeal(candidate, l10n: l10n)
    }

    private var sheetSubtitle: String {
        var parts: [String] = []
        let count = max(candidate.sourceTaskIds.count, candidate.sourceCommits.count)
        if count > 0 {
            parts.append(inline.taskCountLabel(count))
        }
        parts.append(InlineLandingCopy.stateBadge(candidate, now: now, l10n: l10n))
        return parts.joined(separator: " · ")
    }

    var body: some View {
        VStack(spacing: 0) {
            sheetHeader
            Divider()
            if tabs.count > 1 {
                Picker("", selection: $selectedTab) {
                    ForEach(tabs) { tab in
                        Text(InlineLandingCompact.tabTitle(tab, candidate: candidate, l10n: l10n))
                            .tag(tab)
                    }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .padding(.horizontal, 16)
                .padding(.top, 10)
                .padding(.bottom, 6)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    switch selectedTab {
                    case .policy:
                        policyTabContent
                    case .steps:
                        stepsTabContent
                    case .skipped:
                        skippedTabContent
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
            }
            Divider()
            sheetFooter
        }
        #if os(iOS)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
        #endif
        .sheet(isPresented: $declineOpen) {
            LandingDeclineSheet(branch: branch, busy: acting) { kind, reason in
                declineOpen = false
                onDecline?(kind, reason)
            }
        }
        .accessibilityIdentifier("landing-candidate-audit-sheet")
    }

    private var sheetHeader: some View {
        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(InlineLandingCompact.auditSheetTitle(candidate: candidate, branch: branch, l10n: l10n))
                    .font(.orbitSubtext.weight(.bold))
                    .lineLimit(1)
                Text(sheetSubtitle)
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            Spacer(minLength: 8)
            Button(audit.doneButton) {
                dismiss()
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
            .accessibilityIdentifier("landing-audit-sheet-done")
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
    }

    @ViewBuilder
    private var policyTabContent: some View {
        if let gateSummary = candidate.gateSummary, !gateSummary.isEmpty, candidate.gateVerdict != nil {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 6) {
                    Image(systemName: "sparkle").font(.orbitMeta.weight(.bold)).foregroundStyle(.purple)
                    Text(inline.policyAgentTurn2SignOff)
                        .font(.orbitMeta.weight(.bold))
                        .foregroundStyle(.purple)
                    Spacer(minLength: 6)
                    transcriptButton
                }
                Text(gateSummary + (candidate.gateVerdict.map { " " + l10n.t(OrbitL10n.Projects.landingCardVerdict, ["verdict": .text($0.rawValue)]) } ?? ""))
                    .font(.orbitSubtext)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.purple.opacity(0.07), in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.purple.opacity(0.24), lineWidth: 1))
        }

        if let plan = candidate.plan {
            let verifiedWiki = plan.wikiSourcesUsed.filter(\.verified)
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: "sparkle").font(.orbitMeta.weight(.bold)).foregroundStyle(.purple)
                    Text(isHighRisk ? inline.policyAgentEscalatedDepth : inline.policyAgentIndependentGate)
                        .font(.orbitMeta.weight(.bold))
                        .foregroundStyle(.purple)
                        .lineLimit(1)
                    Spacer(minLength: 6)
                    transcriptButton
                }
                if isHighRisk && !verifiedWiki.isEmpty {
                    Text(inline.wikiTrapMatched)
                        .font(.orbitMicroLabel.weight(.semibold))
                        .foregroundStyle(.purple)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 2)
                        .background(Color.purple.opacity(0.12), in: Capsule())
                }
                if !plan.rationale.isEmpty {
                    Text(plan.rationale)
                        .font(.orbitSubtext)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.purple.opacity(0.07), in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.purple.opacity(0.22), lineWidth: 1))

            if !plan.staticDiffFindings.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    Text(InlineLandingCompact.staticDiffFindingsHeader(plan.staticDiffFindings.count, l10n: l10n))
                        .font(.orbitMicroLabel.weight(.bold))
                        .foregroundStyle(.secondary)
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(plan.staticDiffFindings, id: \.self) { finding in
                            HStack(alignment: .firstTextBaseline, spacing: 6) {
                                Text("•").foregroundStyle(.purple).font(.orbitLabel.weight(.bold))
                                Text(finding)
                                    .font(.orbitLabel)
                                    .foregroundStyle(.primary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.primary.opacity(0.03), in: RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.secondary.opacity(0.18), lineWidth: 1))
                }
            }
        }
    }

    @ViewBuilder
    private var stepsTabContent: some View {
        LandingStageStripView(stages: reviewMode.map { OwnerReviewLanding.stages(for: candidate, mode: $0, l10n: l10n) }
                              ?? InlineLandingCopy.stages(for: candidate, l10n: l10n), compact: true)
        if candidate.catchUpAttempt > 0 || candidate.catchUpFromId != nil {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "bolt.fill")
                    .font(.orbitSubtext)
                    .foregroundStyle(.orange)
                VStack(alignment: .leading, spacing: 2) {
                    Text(inline.smartCatchUpTitle)
                        .font(.orbitLabel.weight(.semibold))
                    Text(inline.smartCatchUpSummary(attempt: max(1, candidate.catchUpAttempt)))
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.accentColor.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.accentColor.opacity(0.24), lineWidth: 1))
        }
        if !steps.isEmpty || candidate.pullRequest != nil {
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(steps.enumerated()), id: \.element.id) { index, step in
                    if index > 0 { Divider() }
                    sheetStepRow(step)
                }
                if let pr = candidate.pullRequest {
                    if !steps.isEmpty { Divider() }
                    HStack(spacing: 8) {
                        Image(systemName: pr.state == "MERGED" ? "checkmark" : "arrow.triangle.pull")
                            .font(.orbitMeta.weight(.bold))
                            .foregroundStyle(pr.state == "MERGED" ? .green : .accentColor)
                            .frame(width: 16)
                        Text(inline.badgeGithub)
                            .font(.orbitMicroLabel.weight(.bold))
                            .foregroundStyle(.blue)
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background(Color.blue.opacity(0.12), in: RoundedRectangle(cornerRadius: 4))
                        Text(pr.number.map { "PR #\($0)" } ?? "PR")
                            .font(.orbitSubtext.weight(.semibold))
                        Spacer(minLength: 6)
                        if let urlStr = pr.url, let url = URL(string: urlStr) {
                            Button("\(inline.prLink) ›") { openURL(url) }
                                .buttonStyle(.borderless)
                                .font(.orbitMeta.weight(.semibold))
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                }
            }
            .background(Color.primary.opacity(0.02), in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.secondary.opacity(0.18), lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: 10))
        }
        if !evidenceItems.isEmpty {
            LandingEvidenceThumbnailGrid(items: evidenceItems)
        }
        if isBlocked, let routedTaskTitle {
            VStack(alignment: .leading, spacing: 6) {
                (Text("\(inline.autoRouted(routedTaskTitle)) ").fontWeight(.semibold)
                 + Text(inline.autoRoutedSuffix))
                    .font(.orbitLabel)
                    .fixedSize(horizontal: false, vertical: true)
                if let sessionId = routedTaskSessionId, !sessionId.isEmpty {
                    Button("\(inline.openTaskSession) ›") {
                        dismiss()
                        onOpenSession(sessionId)
                    }
                    .buttonStyle(.borderless)
                    .font(.orbitLabel.weight(.semibold))
                }
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.orange.opacity(0.10), in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.orange.opacity(0.28), lineWidth: 1))
        }
    }

    @ViewBuilder
    private var skippedTabContent: some View {
        if let skipped = candidate.plan?.explicitlySkipped, !skipped.isEmpty {
            Text(inline.intentionallySkippedHeader)
                .font(.orbitMicroLabel.weight(.bold))
                .foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 10) {
                ForEach(Array(skipped.enumerated()), id: \.element.id) { index, item in
                    if index > 0 { Divider() }
                    VStack(alignment: .leading, spacing: 3) {
                        Text(item.checkName)
                            .font(.orbitSubtext.weight(.semibold))
                            .fixedSize(horizontal: false, vertical: true)
                        Text(item.reason)
                            .font(.orbitLabel)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.primary.opacity(0.03), in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.secondary.opacity(0.18), lineWidth: 1))
        }
    }

    private func sheetStepRow(_ step: ProjectLandingPlanStep) -> some View {
        let noResult = InlineLandingCopy.noResultLine(for: step, candidate: candidate, hasCoordinator: hasCoordinator, l10n: l10n)
        let needsDecision = InlineLandingCopy.stepLeftWithoutResult(step) && noResult == nil
        return LandingStepOpener(
            step: step, landingSessionId: candidate.landingSessionId,
            fill: step.status == .running ? Color.accentColor.opacity(0.04) : Color.clear
        ) {
            HStack(alignment: .top, spacing: 8) {
                stepStatusGlyph(step, noResult: noResult, l10n: l10n)
                    .frame(width: 16, alignment: .center)
                    .padding(.top, 2)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(step.name)
                            .font(.orbitSubtext.weight(.semibold))
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 4)
                        HStack(spacing: 6) {
                            if step.status == .reused {
                                Text(audit.reusedTag)
                                    .font(.orbitMeta)
                                    .foregroundStyle(.secondary)
                            } else if let dur = InlineLandingCopy.stepDuration(step, now: now, l10n: l10n) {
                                Text(dur)
                                    .font(.orbitMeta)
                                    .foregroundStyle(step.status == .running ? Color.accentColor : Color.secondary)
                                    .monospacedDigit()
                            }
                            if step.kind == .agentCheck, let verifierId = step.verifierSessionId, !verifierId.isEmpty {
                                let label = step.status == .running
                                    ? inline.watchLink
                                    : (step.status == .failed && !step.evidenceFileIds.isEmpty
                                       ? inline.screenshotLink
                                       : inline.reportLink)
                                Button("\(label) ›") {
                                    dismiss()
                                    onOpenSession(verifierId)
                                }
                                .buttonStyle(.borderless)
                                .font(.orbitMeta.weight(.semibold))
                            }
                        }
                    }
                    HStack(spacing: 5) {
                        Text(step.kind == .agentCheck ? inline.badgeAgent : inline.badgeShell)
                            .font(.orbitMicroLabel.weight(.bold))
                            .foregroundStyle(step.kind == .agentCheck ? Color.purple : Color.secondary)
                            .padding(.horizontal, 5).padding(.vertical, 1.5)
                            .background((step.kind == .agentCheck ? Color.purple : Color.secondary).opacity(0.12),
                                        in: RoundedRectangle(cornerRadius: 4))
                        if needsDecision { needsDecisionCapsule(l10n) }
                        if step.status == .fastCarried { fastCarriedStepCapsule(l10n) }
                        if step.status == .preexisting { onMainCapsule(l10n) }
                        LandingSandboxBadge(step: step, detailed: true)
                        if step.fromHardGuardrail {
                            Text(inline.hardGuardrailBadge)
                                .font(.orbitMicro.weight(.semibold))
                                .foregroundStyle(.secondary)
                                .padding(.horizontal, 5).padding(.vertical, 1.5)
                                .background(Color.secondary.opacity(0.12), in: Capsule())
                        }
                        if step.quiet {
                            Text(inline.quietLabel(seconds: step.quietSeconds))
                                .font(.orbitMicroLabel.weight(.semibold))
                                .foregroundStyle(.orange)
                                .padding(.horizontal, 5).padding(.vertical, 1.5)
                                .background(Color.orange.opacity(0.14), in: Capsule())
                        }
                    }
                    if step.kind == .shell, let image = step.spec?.sandbox?.image {
                        // A phone has no hover, so the full reference gets its own line here.
                        Text(image)
                            .font(.orbitMono)
                            .foregroundStyle(.secondary)
                            .lineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if InlineLandingCopy.stepLeftWithoutResult(step) {
                        noResultStepDetail(line: noResult, note: step.summary, l10n: l10n)
                            .font(.orbitLabel)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    } else if let detail = OwnerReviewLanding.waitLine(for: step, candidate: candidate, folded: reviewMode != nil, l10n: l10n)
                                ?? OwnerReviewLanding.baselineLine(for: step, l10n: l10n) ?? InlineLandingCompact.compactStepSubtitle(step, l10n: l10n),
                              !detail.isEmpty {
                        Text(detail)
                            .font(step.kind == .shell && step.summary == nil ? .orbitMono : .orbitLabel)
                            .foregroundStyle(step.status.isRed ? Color.red : Color.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
        }
    }

    @ViewBuilder
    private var transcriptButton: some View {
        if let sessionId = candidate.policySessionId, !sessionId.isEmpty {
            Button("\(inline.transcriptLink) ›") {
                dismiss()
                onOpenSession(sessionId)
            }
            .buttonStyle(.borderless)
            .font(.orbitMeta.weight(.semibold))
            .foregroundStyle(.purple)
            .accessibilityIdentifier("landing-policy-transcript-link")
        }
    }

    private var sheetFooter: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let actionError, !actionError.isEmpty {
                Text(actionError)
                    .font(.orbitMeta)
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 10) {
                if candidate.state == .landed, let tree = candidate.candidateTreeSha {
                    Label(inline.verifiedEqualsLanded(tree), systemImage: "checkmark")
                        .font(.orbitMono)
                        .foregroundStyle(.green)
                        .lineLimit(1)
                } else if candidate.state == .awaitingOwner, let seal = awaitingSeal {
                    Label(seal, systemImage: "checkmark")
                        .font(.orbitMeta.weight(.semibold))
                        .foregroundStyle(.green)
                        .lineLimit(1)
                } else {
                    Text(candidate.quiet
                         ? inline.quietLabel(seconds: candidate.quietSeconds)
                         : inline.livenessHealthyReceipt)
                        .font(.orbitMeta)
                        .foregroundStyle(candidate.quiet ? .orange : .secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 8)
                // The coordinator's review keeps its doors on the card (Decide myself, Answer); the sheet only reads.
                if candidate.state == .awaitingOwner && reviewMode != .coordinator && reviewMode != .question {
                    // Only the buttons the server's ownerActions allows (design §2.4): no Merge when merge is false.
                    let buttons = OwnerReviewLanding.ownerButtons(for: candidate)
                    if buttons.contains(.decline), onDecline != nil {
                        Button(review.declineEllipsis) { declineOpen = true }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                            .disabled(acting)
                    }
                    if buttons.contains(.clearInjection), let onClearInjection {
                        Button(review.letAgentsContinue, action: onClearInjection)
                            .buttonStyle(.borderedProminent)
                            .controlSize(.small)
                            .disabled(acting)
                            .accessibilityIdentifier("landing-sheet-clear-injection")
                    }
                    if buttons.contains(.merge), let onApprove {
                        Button(inline.mergeInto(branch), action: onApprove)
                            .buttonStyle(.borderedProminent)
                            .controlSize(.small)
                            .disabled(acting)
                            .accessibilityIdentifier("landing-sheet-approve")
                    }
                } else if candidate.state.isCancellable, let onCancel {
                    Button(inline.cancelLanding, role: .destructive, action: onCancel)
                        .buttonStyle(.borderless)
                        .font(.orbitLabel.weight(.semibold))
                        .disabled(acting)
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
    }
}

/// The teal Sandbox badge on a SHELL step that runs in its own Orbit sandbox (agent-first-landing.md §6.4.1).
/// `detailed` adds a custom image's last segment and a set cpu; the hover text carries the full reference.
@ViewBuilder
private func stepStatusGlyph(_ step: ProjectLandingPlanStep, noResult: String?, l10n: OrbitL10n) -> some View {
    let inline = InlineLandingCopy.Words(l10n)
    let review = OwnerReviewLandingCopy.Words(l10n)
    if noResult != nil {
        Image(systemName: "diamond").font(.orbitMicro).foregroundStyle(.secondary)
            .accessibilityLabel(inline.noResult)
    } else if InlineLandingCopy.stepLeftWithoutResult(step) {
        Image(systemName: "diamond.fill").font(.orbitMicro).foregroundStyle(.orange)
            .accessibilityLabel(inline.needsADecision)
    } else {
        switch step.status {
        case .passed, .reused, .fastCarried:
            Image(systemName: "checkmark").font(.orbitMeta.weight(.bold)).foregroundStyle(.green)
        case .preexisting:
            // Fails the same way on main: slate, not red; it does not count against the change (board frame V).
            Text(verbatim: "=").font(.orbitMeta.weight(.bold)).foregroundStyle(.secondary)
                .accessibilityLabel(review.alreadyFailingOnMain)
        case .running:
            ProgressView().controlSize(.mini)
        case .failed, .inconclusive:
            Image(systemName: "xmark").font(.orbitMeta.weight(.bold)).foregroundStyle(.red)
        case .needsOwner:
            Image(systemName: "diamond.fill").font(.orbitMicro).foregroundStyle(.purple)
        default:
            Circle().strokeBorder(Color.secondary, lineWidth: 1.2).frame(width: 8, height: 8)
        }
    }
}

private func fastCarriedStepCapsule(_ l10n: OrbitL10n) -> some View {
    Text(InlineLandingCopy.Words(l10n).fastCarriedBadge)
        .font(.orbitMicroLabel.weight(.semibold))
        .foregroundStyle(.green)
        .padding(.horizontal, 5).padding(.vertical, 1.5)
        .background(Color.green.opacity(0.14), in: Capsule())
        .fixedSize()
        .accessibilityIdentifier("landing-step-fast-carried")
}

/// The "On main" badge on a step that fails the same way on main.
private func onMainCapsule(_ l10n: OrbitL10n) -> some View {
    Text(OwnerReviewLandingCopy.Words(l10n).onMainBadge)
        .font(.orbitMicroLabel.weight(.semibold))
        .foregroundStyle(.secondary)
        .padding(.horizontal, 5).padding(.vertical, 1.5)
        .background(Color.secondary.opacity(0.14), in: Capsule())
        .fixedSize()
        .accessibilityIdentifier("landing-step-on-main")
}

private func needsDecisionCapsule(_ l10n: OrbitL10n) -> some View {
    Text(InlineLandingCopy.Words(l10n).needsADecision)
        .font(.orbitMicroLabel.weight(.semibold))
        .foregroundStyle(.orange)
        .padding(.horizontal, 5).padding(.vertical, 1.5)
        .background(Color.orange.opacity(0.14), in: Capsule())
        .fixedSize()
}

@ViewBuilder
private func noResultStepDetail(line: String?, note: String?, l10n: OrbitL10n) -> some View {
    if let line {
        Text(line)
        if let note, !note.isEmpty {
            DisclosureGroup(InlineLandingCopy.Words(l10n).verifierNote) {
                Text(note).fixedSize(horizontal: false, vertical: true)
            }
        }
    } else if let note, !note.isEmpty {
        Text(note).fixedSize(horizontal: false, vertical: true)
    }
}

private struct LandingSandboxBadge: View {
    let step: ProjectLandingPlanStep
    let detailed: Bool
    @Environment(\.l10n) private var l10n
    private var inline: InlineLandingCopy.Words { InlineLandingCopy.Words(l10n) }

    // The web badge's teal (`.candidate-sandbox-badge`). Kept here rather than in OrbitTokens, which is macOS-only,
    // because this view is also compiled into the iPhone app.
    private static let ink = Color(light: Color(red: 14 / 255, green: 116 / 255, blue: 144 / 255),
                                   dark: Color(red: 103 / 255, green: 232 / 255, blue: 249 / 255))
    private static let fill = Color(light: Color(red: 8 / 255, green: 145 / 255, blue: 178 / 255, opacity: 0.13),
                                    dark: Color(red: 34 / 255, green: 211 / 255, blue: 238 / 255, opacity: 0.18))

    var body: some View {
        if step.kind == .shell, let sandbox = step.spec?.sandbox {
            HStack(spacing: 3) {
                Image(systemName: "shippingbox")
                    .font(.orbitMicro.weight(.semibold))
                Text(inline.badgeSandbox)
                if detailed, let detail = inline.sandboxDetail(sandbox) {
                    Text("· \(detail)")
                        .font(.orbitMicroLabel.monospaced())
                        .truncationMode(.tail)
                }
            }
            .font(.orbitMicroLabel.weight(.semibold))
            .lineLimit(1)
            .foregroundStyle(Self.ink)
            .padding(.horizontal, 6)
            .padding(.vertical, 1.5)
            .background(Self.fill, in: Capsule())
            .help(inline.sandboxHelp(sandbox))
            .accessibilityElement(children: .combine)
        }
    }
}

// MARK: - Owner review (frames C, D, E) and after a decline (frame G): the full receipt's own layout

extension LandingCandidateReceiptView {
    /// Decline… (opening the reason sheet), E2's "It's safe · let agents continue" and Merge into main, wherever the
    /// owner holds the decision: only the buttons the server's ownerActions allows (design §2.4), so no Merge when
    /// `ownerActions.merge` is false or an approval already waits for the landing ahead.
    @ViewBuilder fileprivate func ownerButtons(stacked: Bool = false) -> some View {
        let buttons = OwnerReviewLanding.ownerButtons(for: candidate)
        let fixed = !stacked
        if buttons.contains(.decline), onDecline != nil {
            Button { declineOpen = true } label: {
                ownerButtonTitle(review.declineEllipsis, stacked: stacked)
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
            .disabled(acting)
            .accessibilityIdentifier("landing-candidate-decline")
            .fixedSize(horizontal: fixed, vertical: fixed)
        }
        if buttons.contains(.clearInjection), let onClearInjection {
            Button(action: onClearInjection) {
                ownerButtonTitle(review.letAgentsContinue, stacked: stacked)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.small)
            .disabled(acting)
            .accessibilityIdentifier("landing-candidate-clear-injection")
            .fixedSize(horizontal: fixed, vertical: fixed)
        }
        if candidate.approvalQueued {
            Label(review.approvedWaitsForLine, systemImage: "checkmark")
                .font(.orbitMeta.weight(.semibold))
                .foregroundStyle(.green)
                .lineLimit(1)
                .accessibilityIdentifier("landing-candidate-approval-queued")
        }
        if buttons.contains(.merge), let onApprove {
            Button(action: onApprove) {
                ownerButtonTitle(inline.mergeInto(branch), stacked: stacked)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.small)
            .disabled(acting || candidate.candidateTreeSha == nil)
            .accessibilityIdentifier("landing-candidate-approve")
            .fixedSize(horizontal: fixed, vertical: fixed)
        }
    }

    /// In the compact footer's stacked fallback the label fills the card and wraps instead of
    /// forcing the card wider than the screen at accessibility text sizes.
    @ViewBuilder private func ownerButtonTitle(_ title: String, stacked: Bool) -> some View {
        if stacked {
            Text(title)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
        } else {
            Text(title)
        }
    }

    /// C, D and E: who holds it, why it stopped, the coordinator's row or its question, the folded checks, and
    /// the doors the holder leaves the owner. One layout for the Mac's Details sheet and the iPhone's card.
    fileprivate func reviewBody(_ mode: OwnerReviewMode, compact: Bool) -> some View {
        VStack(alignment: .leading, spacing: compact ? 9 : 10) {
            if compact { compactHeader } else { header }
            LandingStageStripView(stages: OwnerReviewLanding.stages(for: candidate, mode: mode, l10n: l10n), compact: compact)
            reviewProblemBox(mode)
            if mode == .ownerReview || mode == .untrusted, let brief = candidate.ownerBriefText {
                ownerBriefBlock(brief)
            }
            if mode == .coordinator {
                coordinatorRow(compact: compact)
            }
            if mode == .question, let boundQuestion, let question = boundQuestion.question {
                questionBlock(boundQuestion, question)
            }
            if !steps.isEmpty || candidate.pullRequest != nil {
                reviewStepList(compact: compact)
            }
            reviewerFold(compact: compact)
            if !evidenceItems.isEmpty {
                LandingEvidenceThumbnailGrid(items: evidenceItems)
            }
            if let actionError, !actionError.isEmpty {
                Text(actionError)
                    .font(.orbitMeta)
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            }
            reviewFooter(mode, compact: compact)
        }
        .padding(compact ? 12 : 14)
        .accessibilityIdentifier("landing-review-\(mode)")
    }

    @ViewBuilder private func reviewProblemBox(_ mode: OwnerReviewMode) -> some View {
        if mode == .untrusted {
            let summary = candidate.gateSummary?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let unrun = OwnerReviewLanding.unfinishedInjectionLine(candidate, mode: mode, l10n: l10n)
            (Text(review.untrustedLead).fontWeight(.semibold)
             + Text(summary.isEmpty ? "" : " \(summary)")
             + Text(" \(review.untrustedTail)")
             + Text(unrun.map { " \($0)" } ?? ""))
                .font(.orbitLabel)
                .fixedSize(horizontal: false, vertical: true)
                .reviewBox(tint: .red)
                .accessibilityIdentifier("landing-untrusted-banner")
        } else if mode == .ownerReview {
            // N1 has no banner: what it needs is "What changes for you"; the reviewer's reasoning is in its fold.
            EmptyView()
        } else if mode != .question, let why = OwnerReviewLanding.why(candidate, hasCoordinator: hasCoordinator) {
            (Text(review.whyItStopped).fontWeight(.semibold) + Text(" \(why)"))
                .font(.orbitLabel)
                .fixedSize(horizontal: false, vertical: true)
                .reviewBox(tint: .orange)
                .accessibilityIdentifier("landing-why-it-stopped")
        }
    }

    /// N1 · "What changes for you": the reviewer's brief for the owner, in owner terms.
    private func ownerBriefBlock(_ brief: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(review.whatChangesForYou)
                .font(.orbitMeta.weight(.semibold))
                .foregroundStyle(Color.accentColor)
            Text(brief)
                .font(.orbitLabel)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.accentColor.opacity(0.05), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.accentColor.opacity(0.35), lineWidth: 1))
        .accessibilityIdentifier("landing-owner-brief")
    }

    private var coordinatorMark: some View {
        Text(verbatim: "C")
            .font(.orbitMicroLabel.weight(.bold))
            .foregroundStyle(.purple)
            .frame(width: 18, height: 18)
            .background(Color.purple.opacity(0.12), in: Circle())
            .accessibilityHidden(true)
    }

    /// Frame C: the coordinator works on it, and its conversation is one press away.
    private func coordinatorRow(compact: Bool) -> some View {
        HStack(alignment: .center, spacing: 8) {
            coordinatorMark
            VStack(alignment: .leading, spacing: 2) {
                (Text(review.coordinator).fontWeight(.semibold)
                 + Text(projectName.map { " · \($0)" } ?? ""))
                    .font(.orbitLabel)
                Text(review.coordinatorWorking)
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if compact { openConversationLink }
            }
            Spacer(minLength: 6)
            if !compact { openConversationLink }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.primary.opacity(0.025), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.secondary.opacity(0.18), lineWidth: 1))
        .accessibilityIdentifier("landing-coordinator-row")
    }

    @ViewBuilder private var openConversationLink: some View {
        if let coordinatorSessionId {
            Button("\(review.openConversation) ›") { openSession(coordinatorSessionId) }
                .buttonStyle(.borderless)
                .font(.orbitLabel.weight(.semibold))
                .foregroundStyle(Color.accentColor)
                .accessibilityIdentifier("landing-candidate-open-conversation")
        }
    }

    /// Frame D: the coordinator's question bound to this tree, the recommended answer first. The rows are the
    /// question card's own (`ApprovalChoiceRow`); the answer goes by option index and the server applies the binding.
    private func questionBlock(_ row: ProjectOpenItemRow, _ question: CoordinatorQuestion) -> some View {
        var order = Array(question.options.indices)
        if let recommended = question.recommendedOption, order.contains(recommended) {
            order.removeAll { $0 == recommended }
            order.insert(recommended, at: 0)
        }
        let chosen = chosenOption ?? question.recommendedOption
        let tree = row.landingApproval?.candidateTreeSha.map(InlineLandingCopy.shortSha)
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                coordinatorMark
                Text(review.coordinatorAsks)
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
            }
            Text(question.question)
                .font(.orbitSubtext)
                .fixedSize(horizontal: false, vertical: true)
            ForEach(order, id: \.self) { index in
                let option = question.options[index]
                let selected = chosen == index
                ApprovalChoiceRow(selected: selected, label: option.label, why: option.description,
                                  recommended: index == question.recommendedOption) { chosenOption = index }
                    .padding(.horizontal, 10)
                    .background(selected ? Color.blue.opacity(0.06) : Color.clear, in: RoundedRectangle(cornerRadius: 8))
                    .overlay(RoundedRectangle(cornerRadius: 8)
                        .strokeBorder(selected ? Color.blue.opacity(0.55) : Color.secondary.opacity(0.2), lineWidth: 1))
            }
            HStack(spacing: 8) {
                if let tree {
                    Text(review.appliesToTree(tree))
                        .font(.orbitMono)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 6)
                Button(review.answer) {
                    if let chosen { onAnswer?(chosen) }
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.small)
                .disabled(chosen == nil || acting || onAnswer == nil)
                .accessibilityIdentifier("landing-question-answer")
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.primary.opacity(0.025), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.secondary.opacity(0.18), lineWidth: 1))
        .accessibilityIdentifier("landing-bound-question")
    }

    /// Q4: every passed shell check folds into one row ("6 shell checks passed · Show"); the rest stay listed.
    fileprivate func reviewStepList(compact: Bool) -> some View {
        let foldedShell = OwnerReviewLanding.foldedShellSteps(steps)
        let foldedIds = Set(foldedShell?.map(\.id) ?? [])
        let rest = steps.filter { !foldedIds.contains($0.id) }
        return VStack(alignment: .leading, spacing: 0) {
            if let foldedShell {
                shellFoldRow(foldedShell, compact: compact)
                if shellFoldOpen {
                    ForEach(foldedShell) { step in
                        Divider()
                        reviewStepRow(step, compact: compact)
                    }
                }
            }
            ForEach(Array(rest.enumerated()), id: \.element.id) { index, step in
                if index > 0 || foldedShell != nil { Divider() }
                reviewStepRow(step, compact: compact)
            }
            if let pr = candidate.pullRequest {
                if !steps.isEmpty { Divider() }
                githubPrStepRow(pr)
            }
        }
        .background(Color.primary.opacity(0.02), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.secondary.opacity(0.18), lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }

    @ViewBuilder private func reviewStepRow(_ step: ProjectLandingPlanStep, compact: Bool) -> some View {
        if compact {
            compactStepRow(step, isActiveHighlight: false)
        } else {
            stepRow(step)
        }
    }

    /// The passed-fold row (the iPhone's `compactPassedFoldSection`) in the web's words.
    private func shellFoldRow(_ shell: [ProjectLandingPlanStep], compact: Bool) -> some View {
        Button {
            withAnimation(.easeInOut(duration: 0.15)) { shellFoldOpen.toggle() }
        } label: {
            Group {
                if compact {
                    ViewThatFits(in: .horizontal) {
                        shellFoldContent(shell, compact: true)
                            .fixedSize(horizontal: true, vertical: false)
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(spacing: 7) {
                                shellFoldCheckmark
                                shellFoldBadge
                                Text(review.shellChecksPassed(shell.count))
                                    .font(.orbitSubtext.weight(.semibold))
                                    .foregroundStyle(.primary)
                                    .lineLimit(2)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            HStack(spacing: 6) {
                                Spacer(minLength: 0)
                                shellFoldDuration(shell)
                                shellFoldAction
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                } else {
                    shellFoldContent(shell, compact: false)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("landing-shell-fold")
    }

    private func shellFoldContent(_ shell: [ProjectLandingPlanStep], compact: Bool) -> some View {
        HStack(spacing: 7) {
            shellFoldCheckmark
            shellFoldBadge
            Text(review.shellChecksPassed(shell.count))
                .font(.orbitSubtext.weight(.semibold))
                .foregroundStyle(.primary)
                .lineLimit(1)
                .layoutPriority(1)
            if !compact {
                Text(shell.map(\.name).joined(separator: ", "))
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            Spacer(minLength: 6)
            shellFoldDuration(shell)
            shellFoldAction
        }
    }

    private var shellFoldCheckmark: some View {
        Image(systemName: "checkmark")
            .font(.orbitMeta.weight(.bold))
            .foregroundStyle(.green)
            .frame(width: 16, alignment: .center)
    }

    private var shellFoldBadge: some View {
        Text(inline.badgeShell)
            .font(.orbitMicroLabel.weight(.bold))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 5)
            .padding(.vertical, 1.5)
            .background(Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: 4))
            .fixedSize()
    }

    @ViewBuilder private func shellFoldDuration(_ shell: [ProjectLandingPlanStep]) -> some View {
        if let total = OwnerReviewLanding.totalDuration(shell, l10n: l10n) {
            Text(total)
                .font(.orbitMeta)
                .foregroundStyle(.secondary)
                .monospacedDigit()
                .fixedSize()
        }
    }

    private var shellFoldAction: some View {
        Text(shellFoldOpen ? "\(review.hide) ⌃" : "\(review.show) ⌄")
            .font(.orbitMeta.weight(.semibold))
            .foregroundStyle(Color.accentColor)
            .fixedSize()
    }

    /// Q4: the reviewer's plan and sign-off fold into one purple row. On the Mac it opens in place; on the
    /// iPhone it is the `compactPolicyDrillInRow` into the audit sheet's Policy page.
    @ViewBuilder fileprivate func reviewerFold(compact: Bool) -> some View {
        if candidate.plan != nil || candidate.gateVerdict != nil || candidate.gateSummary?.isEmpty == false {
            Button {
                if compact {
                    auditSheetTab = .policy
                } else {
                    withAnimation(.easeInOut(duration: 0.15)) { reviewerFoldOpen.toggle() }
                }
            } label: {
                Group {
                    if compact {
                        ViewThatFits(in: .horizontal) {
                            reviewerFoldRow(compact: true)
                            VStack(alignment: .leading, spacing: 4) {
                                reviewerFoldTitle
                                    .lineLimit(2)
                                    .fixedSize(horizontal: false, vertical: true)
                                HStack(spacing: 6) {
                                    reviewerFoldSummary
                                    Spacer(minLength: 6)
                                    reviewerFoldAction(compact: true)
                                }
                            }
                        }
                    } else {
                        reviewerFoldRow(compact: false)
                    }
                }
                .padding(9)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.purple.opacity(0.07), in: RoundedRectangle(cornerRadius: 8))
                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.purple.opacity(0.22), lineWidth: 1))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("landing-reviewer-fold")
            if !compact && reviewerFoldOpen {
                if let plan = candidate.plan {
                    policyAgentTurn1Box(plan)
                }
                if let gateSummary = candidate.gateSummary, !gateSummary.isEmpty {
                    policyAgentTurn2Box(summary: gateSummary, verdict: candidate.gateVerdict)
                }
            }
        }
    }

    private func reviewerFoldRow(compact: Bool) -> some View {
        HStack(spacing: 6) {
            reviewerFoldTitle
                .lineLimit(1)
                .fixedSize()
            reviewerFoldSummary
            Spacer(minLength: 6)
            reviewerFoldAction(compact: compact)
        }
    }

    private var reviewerFoldTitle: some View {
        Text("✦ \(review.reviewerPlanAndSignOff)")
            .font(.orbitMeta.weight(.bold))
            .foregroundStyle(.purple)
    }

    private var reviewerFoldSummary: some View {
        Text(OwnerReviewLanding.reviewerSummary(candidate, l10n: l10n))
            .font(.orbitLabel)
            .foregroundStyle(.secondary)
            .lineLimit(1)
    }

    private func reviewerFoldAction(compact: Bool) -> some View {
        Text(compact ? "\(review.show) ›"
             : reviewerFoldOpen ? "\(review.hide) ⌃" : "\(review.show) ⌄")
            .font(.orbitMeta.weight(.semibold))
            .foregroundStyle(Color.accentColor)
            .fixedSize()
    }

    /// The tree seal only once every check is done (design §3.4); E2 counts the checks that never ran instead.
    @ViewBuilder private func verifiedSeal(compact: Bool = false) -> some View {
        let unrun = OwnerReviewLanding.unfinishedInjectionCount(candidate, mode: reviewMode)
        if unrun > 0 {
            Text(review.checksDidntRun(unrun))
                .font(.orbitMeta)
                .foregroundStyle(.secondary)
                .lineLimit(compact ? nil : 1)
                .fixedSize(horizontal: false, vertical: compact)
                .accessibilityIdentifier("landing-unrun-checks")
        } else if let seal = OwnerReviewLanding.treeSeal(candidate, l10n: l10n) {
            if compact {
                // A wrapped Label puts its continuation line under the icon; this style keeps the Label's own icon
                // and hangs the text, so the one-line look is unchanged.
                Label(seal, systemImage: "checkmark")
                    .labelStyle(HangingSealLabelStyle())
                    .font(.orbitMono)
                    .foregroundStyle(.green)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(seal)
            } else {
                Label(seal, systemImage: "checkmark")
                    .font(.orbitMono)
                    .foregroundStyle(.green)
                    .lineLimit(1)
            }
        }
    }

    /// Q2: while the coordinator holds it, "Decide myself ›" sits quiet and grey on the right and swaps the bar to
    /// Decline… / Merge into main; a question leaves only the seal (its Answer is above); E offers the doors.
    private func reviewFooter(_ mode: OwnerReviewMode, compact: Bool) -> some View {
        HStack(spacing: 10) {
            if mode == .coordinator && !decideMyself {
                Text(review.nothingToDoYet)
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                Spacer(minLength: 8)
                Button("\(review.decideMyself) ›") {
                    withAnimation(.easeInOut(duration: 0.15)) { decideMyself = true }
                }
                .buttonStyle(.borderless)
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .accessibilityIdentifier("landing-decide-myself")
            } else {
                // The iPhone card is too narrow for the seal and both buttons on one line: rather than squeezing them
                // (seal and Decline… truncated, Merge into main wrapped onto two lines), the seal takes its own line.
                if compact {
                    VStack(alignment: .trailing, spacing: 8) {
                        verifiedSeal(compact: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if mode != .question {
                            ViewThatFits(in: .horizontal) {
                                HStack(spacing: 10) { ownerButtons() }
                                VStack(alignment: .trailing, spacing: 8) { ownerButtons(stacked: true) }
                            }
                        }
                    }
                } else {
                    verifiedSeal()
                    Spacer(minLength: 8)
                    if mode != .question { ownerButtons() }
                }
            }
        }
    }

    /// A landing a newer one took over: one line and "Newer landing ›", no buttons, in the conversation and in Details.
    fileprivate func movedOnBody(compact: Bool) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: "arrow.uturn.right")
                    .font(.orbitSubtext)
                    .foregroundStyle(.secondary)
                Text(review.movedOn)
                    .font(.orbitSubtext.weight(.semibold))
            }
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("\(review.movedOnLine) \(OwnerReviewLanding.nothingPushedLine(candidate, l10n: l10n))")
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                if let newLandingSessionId {
                    Button("\(review.newerLanding) ›") { openSession(newLandingSessionId) }
                        .buttonStyle(.borderless)
                        .font(.orbitLabel.weight(.semibold))
                        .foregroundStyle(Color.accentColor)
                        .fixedSize()
                        .accessibilityIdentifier("landing-moved-on-newer")
                }
            }
        }
        .padding(compact ? 12 : 14)
        .accessibilityIdentifier("landing-moved-on")
    }

    /// F · Agents are fixing a check before this can land (`FAILED` · `VERIFICATION_INCOMPLETE`): the coordinator or the
    /// author's session holds it, so it is not an owner card: no buttons, nothing pushed, and the checks that never ran
    /// wait for the fixed landing.
    fileprivate func agentsFixingBody(compact: Bool) -> some View {
        VStack(alignment: .leading, spacing: compact ? 9 : 10) {
            if compact { compactHeader } else { header }
            HStack(alignment: .center, spacing: 8) {
                coordinatorMark
                VStack(alignment: .leading, spacing: 2) {
                    Text([coordinatorSessionId != nil ? review.coordinator : review.agents,
                          projectName].compactMap { $0 }.joined(separator: " · "))
                        .font(.orbitLabel.weight(.semibold))
                    Text(OwnerReviewLanding.agentsFixingDetail(candidate, l10n: l10n))
                        .font(.orbitMeta)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    if compact { openConversationLink }
                }
                Spacer(minLength: 6)
                if !compact { openConversationLink }
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.primary.opacity(0.025), in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.secondary.opacity(0.18), lineWidth: 1))
            if !steps.isEmpty || candidate.pullRequest != nil {
                reviewStepList(compact: compact)
            }
            reviewerFold(compact: compact)
            Text(review.nothingForYouNotInNeedsYou)
                .font(.orbitMeta)
                .foregroundStyle(.secondary)
                .accessibilityIdentifier("landing-agents-fixing-foot")
        }
        .padding(compact ? 12 : 14)
        .accessibilityIdentifier("landing-agents-fixing")
    }

    /// G: one line that says who, when, why and what happens next; the checks stay one press away.
    fileprivate func declinedBody(compact: Bool) -> some View {
        VStack(alignment: .leading, spacing: compact ? 9 : 10) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: "minus.circle")
                    .font(.orbitSubtext)
                    .foregroundStyle(.secondary)
                Text(OwnerReviewLanding.declinedTitle(candidate, now: now, l10n: l10n, reader: app?.teamReader))
                    .font(.orbitSubtext.weight(.semibold))
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                Text(review.declined)
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(.secondary)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(Color.secondary.opacity(0.13), in: Capsule())
                    .lineLimit(1)
                    .fixedSize()
            }
            if let reason = candidate.declineReason, !reason.isEmpty {
                Text("“\(OwnerReviewLanding.declineReasonWords(candidate, l10n: l10n))”")
                    .font(.orbitLabel)
                    .italic()
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("landing-declined-reason")
            }
            declinedCoordinatorLine
            if declinedChecksOpen {
                if !steps.isEmpty || candidate.pullRequest != nil {
                    reviewStepList(compact: compact)
                }
                reviewerFold(compact: compact)
            }
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(candidate.candidateTreeSha.map {
                    review.treeNothingPushed(InlineLandingCopy.shortSha($0), branch)
                } ?? inline.nothingPushed(branch))
                    .font(.orbitMono)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                Button(declinedChecksOpen ? "\(review.hideChecks) ⌃" : "\(review.showChecks) ⌄") {
                    withAnimation(.easeInOut(duration: 0.15)) { declinedChecksOpen.toggle() }
                }
                .buttonStyle(.borderless)
                .font(.orbitMeta.weight(.semibold))
                .foregroundStyle(Color.accentColor)
                .fixedSize()
                .accessibilityIdentifier("landing-declined-show-checks")
            }
        }
        .padding(compact ? 12 : 14)
        .accessibilityIdentifier("landing-declined")
    }

    private var declinedCoordinatorLine: some View {
        let next = OwnerReviewLanding.declinedNext(candidate)
        let line: Text
        switch next {
        case .stopped:
            line = Text(review.coordinatorStopped).fontWeight(.semibold)
                + Text(" \(review.coordinatorStoppedTail)")
        case .revising:
            line = Text(review.coordinatorRevising).fontWeight(.semibold)
                + Text(" \(review.coordinatorRevisingTail)")
        case .notified:
            line = Text(review.coordinatorNotified).fontWeight(.semibold)
                + Text(" \(review.coordinatorNotifiedTail)")
        }
        return HStack(alignment: .center, spacing: 8) {
            coordinatorMark
            line
                .font(.orbitLabel)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 6)
            if next == .revising, let newLandingSessionId {
                Button("\(review.newLanding) ›") { openSession(newLandingSessionId) }
                    .buttonStyle(.borderless)
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(Color.accentColor)
                    .fixedSize()
                    .accessibilityIdentifier("landing-declined-new-landing")
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.primary.opacity(0.025), in: RoundedRectangle(cornerRadius: 8))
        .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.secondary.opacity(0.18), lineWidth: 1))
        .accessibilityIdentifier("landing-declined-next")
    }
}

private extension View {
    /// The amber "Why it stopped" box, or E's red untrusted-content banner.
    func reviewBox(tint: Color) -> some View {
        padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(tint.opacity(0.09), in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(tint.opacity(0.28), lineWidth: 1))
    }
}

/// Frame F, "Decline…" (owner pick Q5): why the owner says no, as the reason kind the server acts on — Needs changes
/// (the default) lets the coordinator revise, Don't land stops it — and an optional note, sent together.
/// macOS draws it as a window sheet with Cancel / Decline at its foot; the iPhone as a half-height sheet with
/// Cancel / Decline in its top bar.
struct LandingDeclineSheet: View {
    let branch: String
    let busy: Bool
    let onDecline: (LandingDeclineReasonKind, String) -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.l10n) private var l10n
    private var review: OwnerReviewLandingCopy.Words { OwnerReviewLandingCopy.Words(l10n) }
    private var inline: InlineLandingCopy.Words { InlineLandingCopy.Words(l10n) }
    @State private var kind: LandingDeclineReasonKind = .needsChanges
    @State private var note = ""

    var body: some View {
        #if os(iOS)
        NavigationStack {
            ScrollView { form.padding(16) }
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(inline.cancel) { dismiss() }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button { submit() } label: {
                            Text(review.decline).fontWeight(.semibold).foregroundStyle(.red)
                        }
                        .disabled(busy)
                        .accessibilityIdentifier("landing-decline-submit")
                    }
                }
        }
        .presentationDetents([.medium])
        .accessibilityIdentifier("landing-decline-sheet")
        #else
        VStack(alignment: .leading, spacing: 14) {
            form
            HStack(spacing: 8) {
                Spacer()
                Button(inline.cancel) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(review.decline) { submit() }
                    .buttonStyle(.borderedProminent)
                    .tint(.red)
                    .keyboardShortcut(.defaultAction)
                    .disabled(busy)
                    .accessibilityIdentifier("landing-decline-submit")
            }
        }
        .padding(18)
        .frame(width: 400)
        .accessibilityIdentifier("landing-decline-sheet")
        #endif
    }

    private var form: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(review.declineTitle)
                #if os(iOS)
                .font(.orbitHeading(2).weight(.bold))
                #else
                .font(.orbitCardTitle)
                #endif
            Text(review.declineLead(branch))
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            VStack(spacing: 0) {
                option(.needsChanges, review.declineNeedsChanges, review.declineNeedsChangesHint)
                Divider()
                option(.doNotLand, review.declineDoNotLand, review.declineDoNotLandHint)
            }
            .padding(.horizontal, 10)
            .background(Color.primary.opacity(0.025), in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.secondary.opacity(0.18), lineWidth: 1))
            TextField(review.declineNote, text: $note, axis: .vertical)
                .lineLimit(2...6)
                .textFieldStyle(.plain)
                .font(.orbitLabel)
                .padding(8)
                .background(Color.primary.opacity(0.025), in: RoundedRectangle(cornerRadius: 8))
                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Color.secondary.opacity(0.25), lineWidth: 1))
                .accessibilityIdentifier("landing-decline-note")
        }
    }

    private func option(_ value: LandingDeclineReasonKind, _ label: String, _ hint: String) -> some View {
        ApprovalChoiceRow(selected: kind == value, label: label, why: hint, recommended: false) { kind = value }
            .accessibilityIdentifier("landing-decline-kind-\(value.rawValue)")
    }

    private func submit() {
        onDecline(kind, OwnerReviewLanding.declineReason(kind: kind, note: note))
    }
}

/// The compact checks line: the Label's icon, then text that may wrap with its continuation lines under its first
/// character. An icon-only Label draws the icon at the size and in the box the stock style gives it, and the stock
/// style puts its title 16pt after that box at every text size, so one line looks exactly as the stock Label did.
private struct HangingSealLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 16) {
            Label { EmptyView() } icon: { configuration.icon }
            configuration.title.fixedSize(horizontal: false, vertical: true)
        }
    }
}

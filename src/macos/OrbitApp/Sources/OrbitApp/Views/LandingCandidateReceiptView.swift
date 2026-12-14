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
        case .failed:
            fg = .red
            bg = Color.red.opacity(0.12)
            border = Color.red.opacity(0.35)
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
            case .awaitingOwner:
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
/// `verified tree == landed tree` seal, single-task failure routing, and `Not now` / `Merge into main`.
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
    var onApprove: (() -> Void)? = nil
    var onDecline: (() -> Void)? = nil
    var onCancel: (() -> Void)? = nil

    @Environment(\.openURL) private var openURL
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var hSize
    #endif
    @State private var passedStepsExpanded = false
    @State private var queuedStepsExpanded = false
    @State private var auditSheetTab: InlineLandingCompact.AuditTab?
    @State private var detailsOpen = false

    private var isCompactPhone: Bool {
        #if os(iOS)
        return hSize == .compact
        #else
        return false
        #endif
    }

    private var branch: String { InlineLandingCopy.shortBranch(candidate.upstreamRef) }
    private var steps: [ProjectLandingPlanStep] { candidate.plan?.steps ?? [] }
    private var agentCheckFailed: Bool {
        steps.contains { $0.kind == .agentCheck && $0.status.isRed }
    }
    private var isBlocked: Bool {
        candidate.state == .failed || candidate.state == .conflict
    }
    private var isHighRisk: Bool {
        candidate.plan?.riskLevel == .high
    }
    private var evidenceItems: [LandingEvidenceThumbnailGrid.Item] {
        InlineLandingCopy.evidenceItems(for: candidate, hasCoordinator: hasCoordinator)
            .map(LandingEvidenceThumbnailGrid.Item.init)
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
                onApprove: onApprove,
                onDecline: onDecline,
                onCancel: onCancel,
                onOpenSession: openSession)
        }
    }

    private var fullCardBody: some View {
        VStack(alignment: .leading, spacing: 10) {
            header
            if showStageStrip {
                LandingStageStripView(stages: InlineLandingCopy.stages(for: candidate))
            }
            if candidate.catchUpAttempt > 0 || candidate.catchUpFromId != nil {
                smartCatchUpBanner
            }
            if let plan = candidate.plan {
                policyAgentTurn1Box(plan)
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

    private var chatCardBody: some View {
        VStack(alignment: .leading, spacing: 10) {
            header
            if candidate.state != .landed {
                LandingStageStripView(stages: InlineLandingCopy.stages(for: candidate))
            }
            if let actionError, !actionError.isEmpty {
                Text(actionError)
                    .font(.orbitMeta)
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 10) {
                if candidate.catchUpAttempt > 0 || candidate.catchUpFromId != nil {
                    Text("⚡ \(InlineLandingCopy.smartCatchUpTitle) · \(max(1, candidate.catchUpAttempt)) of 3")
                        .font(.orbitMeta.weight(.semibold))
                        .foregroundStyle(.orange)
                        .lineLimit(1)
                        .fixedSize()
                }
                chatLine
                Spacer(minLength: 8)
                chatActions
                Button("\(InlineLandingCopy.details) ›") { detailsOpen = true }
                    .buttonStyle(.borderless)
                    .font(.orbitLabel.weight(.semibold))
                    .accessibilityIdentifier("landing-candidate-details")
            }
        }
        .padding(14)
        .contentShape(Rectangle())
        .onTapGesture { detailsOpen = true }
        .sheet(isPresented: $detailsOpen) { detailsSheet }
    }

    @ViewBuilder private var chatLine: some View {
        switch InlineLandingCopy.chatLine(for: candidate, now: now) {
        case let .running(name, duration, more):
            (Text([name, duration].compactMap { $0 }.joined(separator: " · ")).foregroundStyle(Color.accentColor)
             + Text(more > 0 ? "  \(InlineLandingCopy.moreRunning(more))" : "").foregroundStyle(.secondary))
                .font(.orbitMeta)
                .lineLimit(1)
                .accessibilityIdentifier("landing-candidate-running-step")
        case let .quiet(text):
            Text("\(InlineLandingCopy.badgeQuiet) · \(text)")
                .font(.orbitMeta.weight(.semibold))
                .foregroundStyle(.orange)
                .lineLimit(1)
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
        if candidate.state == .awaitingOwner {
            if let onDecline {
                Button(InlineLandingCopy.notNow, action: onDecline)
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .disabled(acting)
                    .accessibilityIdentifier("landing-candidate-decline")
            }
            if let onApprove {
                Button(InlineLandingCopy.mergeInto(branch), action: onApprove)
                    .buttonStyle(.borderedProminent)
                    .controlSize(.small)
                    .disabled(acting)
                    .accessibilityIdentifier("landing-candidate-approve")
            }
        } else if candidate.state.isCancellable, let onCancel {
            Button(InlineLandingCopy.cancel, role: .destructive, action: onCancel)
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
                Text(InlineLandingCopy.landingDetails)
                    .font(.orbitSubtext.weight(.bold))
                Spacer(minLength: 8)
                Button(InlineLandingCompact.doneButton) { detailsOpen = false }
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
                    routedTaskTitle: routedTaskTitle,
                    routedTaskSessionId: routedTaskSessionId,
                    showStageStrip: true,
                    onApprove: onApprove,
                    onDecline: onDecline,
                    onCancel: onCancel)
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

    private var compactCardBody: some View {
        VStack(alignment: .leading, spacing: 9) {
            compactHeader
            if showStageStrip {
                LandingStageStripView(stages: InlineLandingCopy.stages(for: candidate), compact: true)
            }
            if candidate.catchUpAttempt > 0 || candidate.catchUpFromId != nil {
                smartCatchUpBanner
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
        let title = InlineLandingCompact.compactTitle(
            branch: branch, taskCount: count, state: candidate.state, agentCheckFailed: agentCheckFailed,
            failureCode: candidate.failureCode)
        return VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .center, spacing: 7) {
                headerGlyph
                Text(title)
                    .font(.orbitSubtext.weight(.semibold))
                    .lineLimit(1)
                    .minimumScaleFactor(0.9)
                Spacer(minLength: 6)
                Text(headerPillText)
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(headerPillColor)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(headerPillColor.opacity(0.13), in: Capsule())
                    .lineLimit(1)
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
                    Button("\(InlineLandingCompact.fullReceiptLink) ›") {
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
            parts.append("commit \(InlineLandingCopy.shortSha(landed))")
            if let elapsed = InlineLandingCopy.candidateElapsed(candidate, now: now) {
                parts.append(elapsed)
            }
        } else {
            if let tree = candidate.candidateTreeSha {
                parts.append("tree \(InlineLandingCopy.shortSha(tree))")
            }
            if isBlocked {
                parts.append("\(InlineLandingCopy.nothingPushedPrefix) \(branch)")
            } else if let base = candidate.baseSha {
                parts.append("base \(InlineLandingCopy.shortSha(base))")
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
        let label = InlineLandingCompact.passedFoldLabel(passed)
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
        let label = InlineLandingCompact.queuedFoldLabel(queued)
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
        let noResult = InlineLandingCopy.noResultLine(for: step, candidate: candidate, hasCoordinator: hasCoordinator)
        let needsDecision = InlineLandingCopy.stepLeftWithoutResult(step) && noResult == nil
        return HStack(alignment: .top, spacing: 8) {
            stepStatusGlyph(step, noResult: noResult)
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
                            Text(InlineLandingCompact.reusedTag)
                                .font(.orbitMeta)
                                .foregroundStyle(.secondary)
                        } else if let dur = InlineLandingCopy.stepDuration(step, now: now) {
                            Text(dur)
                                .font(.orbitMeta)
                                .foregroundStyle(step.status == .running ? Color.accentColor : Color.secondary)
                                .monospacedDigit()
                        }
                        stepTrailingLink(step)
                    }
                }
                HStack(spacing: 5) {
                    Text(step.kind == .agentCheck ? InlineLandingCopy.badgeAgent : InlineLandingCopy.badgeShell)
                        .font(.orbitMicroLabel.weight(.bold))
                        .foregroundStyle(step.kind == .agentCheck ? Color.purple : Color.secondary)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1.5)
                        .background((step.kind == .agentCheck ? Color.purple : Color.secondary).opacity(0.12),
                                    in: RoundedRectangle(cornerRadius: 4))
                    if needsDecision { needsDecisionCapsule }
                    LandingSandboxBadge(step: step, detailed: false)
                    if step.fromHardGuardrail {
                        Text(InlineLandingCopy.hardGuardrailBadge)
                            .font(.orbitMicro.weight(.semibold))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 5).padding(.vertical, 1.5)
                            .background(Color.secondary.opacity(0.12), in: Capsule())
                    }
                    if step.quiet {
                        Text(InlineLandingCopy.quietLabel(seconds: step.quietSeconds))
                            .font(.orbitMicroLabel.weight(.semibold))
                            .foregroundStyle(.orange)
                            .padding(.horizontal, 5).padding(.vertical, 1.5)
                            .background(Color.orange.opacity(0.14), in: Capsule())
                    }
                    if !needsDecision, noResult == nil,
                       let detail = InlineLandingCompact.compactStepSubtitle(step), !detail.isEmpty,
                       !step.status.isRed, !step.fromHardGuardrail && !step.quiet {
                        Text(detail)
                            .font(step.kind == .shell && step.summary == nil ? .orbitMono : .orbitMeta)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }
                if InlineLandingCopy.stepLeftWithoutResult(step) {
                    noResultStepDetail(line: noResult, note: step.summary)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                } else if let detail = InlineLandingCompact.compactStepSubtitle(step), !detail.isEmpty,
                   (step.status.isRed || step.fromHardGuardrail || step.quiet) {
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
        .background(isActiveHighlight ? Color.accentColor.opacity(0.04) : Color.clear)
    }

    private func compactTurn2Box(summary: String, verdict: GateVerdict?) -> some View {
        Button {
            auditSheetTab = .policy
        } label: {
            VStack(alignment: .leading, spacing: 5) {
                HStack(spacing: 6) {
                    Image(systemName: "sparkle").font(.orbitMeta.weight(.bold)).foregroundStyle(.purple)
                    Text(InlineLandingCopy.policyAgentTurn2SignOff)
                        .font(.orbitMeta.weight(.bold))
                        .foregroundStyle(.purple)
                        .lineLimit(1)
                    Spacer(minLength: 6)
                    Text("\(InlineLandingCompact.reviewLink) ›")
                        .font(.orbitMeta.weight(.semibold))
                        .foregroundStyle(.purple)
                }
                Text(summary + (verdict.map { " Verdict: \($0.rawValue)." } ?? ""))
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
                    Text(isHighRisk ? InlineLandingCopy.policyAgentEscalatedDepth : InlineLandingCopy.policyAgentIndependentGate)
                        .font(.orbitMeta.weight(.bold))
                        .foregroundStyle(.purple)
                        .lineLimit(1)
                    Spacer(minLength: 6)
                    if isHighRisk && !verifiedWiki.isEmpty {
                        Text(InlineLandingCompact.wikiTrapShort)
                            .font(.orbitMicroLabel.weight(.semibold))
                            .foregroundStyle(.purple)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 1.5)
                            .background(Color.purple.opacity(0.12), in: Capsule())
                    }
                }
                HStack(spacing: 6) {
                    if findingsCount > 0 {
                        Text(InlineLandingCompact.findingsCountLabel(findingsCount))
                            .font(.orbitLabel.weight(.semibold))
                            .foregroundStyle(.purple)
                            .lineLimit(1)
                    } else if !plan.rationale.isEmpty {
                        Text(plan.rationale)
                            .font(.orbitLabel)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    } else {
                        Text(InlineLandingCompact.policyReviewSummary)
                            .font(.orbitLabel)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 6)
                    Text("\(InlineLandingCompact.reviewLink) ›")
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
                Text(InlineLandingCompact.skippedRowLabel(skipped.count))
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

    private var cardFill: Color {
        if candidate.state == .landed { return Color.green.opacity(0.04) }
        if isBlocked { return Color.red.opacity(0.04) }
        if candidate.state == .awaitingOwner { return Color.purple.opacity(0.04) }
        return Color.secondary.opacity(0.04)
    }

    private var cardBorder: Color {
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
            Text(subtitleMeta)
                .font(.orbitMono)
                .foregroundStyle(.secondary)
                .lineLimit(2)
        }
    }

    @ViewBuilder private var headerGlyph: some View {
        switch candidate.state {
        case .landed:
            Image(systemName: "checkmark").font(.orbitSubtext.weight(.bold)).foregroundStyle(.green)
        case .conflict, .failed:
            Image(systemName: "xmark").font(.orbitSubtext.weight(.bold)).foregroundStyle(.red)
        case .awaitingOwner:
            Image(systemName: "diamond.fill").font(.orbitMeta).foregroundStyle(.purple)
        case .declined, .cancelled, .superseded:
            Image(systemName: "minus.circle").font(.orbitSubtext).foregroundStyle(.secondary)
        default:
            ProgressView().controlSize(.mini)
        }
    }

    private var headerTitle: String {
        let count = max(candidate.sourceTaskIds.count, candidate.sourceCommits.count)
        switch candidate.state {
        case .landed:
            return InlineLandingCopy.landedIntoTitle(branch, taskCount: count)
        case .awaitingOwner:
            return InlineLandingCopy.readyForApprovalTitle(branch)
        case .conflict, .failed:
            return InlineLandingCopy.blockedTitle(agentCheckFailed: agentCheckFailed, failureCode: candidate.failureCode)
        default:
            return InlineLandingCopy.landingIntoTitle(branch, taskCount: count)
        }
    }

    private var headerPillText: String {
        if candidate.state == .landed { return InlineLandingCopy.gatePassed }
        if candidate.state == .awaitingOwner && isHighRisk { return InlineLandingCopy.highRiskDiff }
        if isBlocked && routedTaskSessionId != nil { return InlineLandingCopy.fixingInAuthorSession }
        if candidate.quiet { return InlineLandingCopy.quietLabel(seconds: candidate.quietSeconds) }
        return InlineLandingCopy.stateBadge(candidate, now: now)
    }

    private var headerPillColor: Color {
        if candidate.state == .landed { return .green }
        if isBlocked { return .red }
        if candidate.quiet { return .orange }
        if candidate.state == .awaitingOwner { return isHighRisk ? .orange : .purple }
        return .accentColor
    }

    private var subtitleMeta: String {
        var parts: [String] = []
        if candidate.state == .landed, let landed = candidate.landedSha {
            parts.append("commit \(InlineLandingCopy.shortSha(landed))")
            if let elapsed = InlineLandingCopy.candidateElapsed(candidate, now: now) {
                parts.append("\(elapsed) total")
            }
        } else {
            if let tree = candidate.candidateTreeSha {
                parts.append("candidate tree \(InlineLandingCopy.shortSha(tree))")
            }
            if isBlocked {
                parts.append("\(InlineLandingCopy.nothingPushedPrefix) \(branch)")
            } else if let base = candidate.baseSha {
                parts.append("base \(InlineLandingCopy.shortSha(base))")
            }
            let count = candidate.sourceTaskIds.count
            if candidate.state == .awaitingOwner && count > 0 {
                parts.append(InlineLandingCopy.taskCountLabel(count))
            }
        }
        return parts.joined(separator: " · ")
    }

    private var smartCatchUpBanner: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "bolt.fill")
                .font(.orbitSubtext)
                .foregroundStyle(.orange)
            VStack(alignment: .leading, spacing: 2) {
                Text(InlineLandingCopy.smartCatchUpTitle)
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(.primary)
                Text(InlineLandingCopy.smartCatchUpSummary(attempt: max(1, candidate.catchUpAttempt)))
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

    private func policyAgentTurn1Box(_ plan: ProjectLandingPlan) -> some View {
        let verifiedWiki = plan.wikiSourcesUsed.filter(\.verified)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "sparkle").font(.orbitMeta.weight(.bold)).foregroundStyle(.purple)
                Text(isHighRisk ? InlineLandingCopy.policyAgentEscalatedDepth : InlineLandingCopy.policyAgentIndependentGate)
                    .font(.orbitMeta.weight(.bold))
                    .foregroundStyle(.purple)
                Spacer(minLength: 6)
                if isHighRisk && !verifiedWiki.isEmpty {
                    Text(InlineLandingCopy.wikiTrapMatched)
                        .font(.orbitMeta.weight(.semibold))
                        .foregroundStyle(.purple)
                }
                if let sessionId = candidate.policySessionId, !sessionId.isEmpty {
                    Button("\(InlineLandingCopy.transcriptLink) ›") {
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
                Text(InlineLandingCopy.policyAgentTurn2SignOff)
                    .font(.orbitMeta.weight(.bold))
                    .foregroundStyle(.purple)
                Spacer(minLength: 6)
                if let sessionId = candidate.policySessionId, !sessionId.isEmpty {
                    Button("\(InlineLandingCopy.transcriptLink) ›") {
                        openSession(sessionId)
                    }
                    .buttonStyle(.borderless)
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(.purple)
                }
            }
            Text(summary + (verdict.map { " Verdict: \($0.rawValue)." } ?? ""))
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
        let noResult = InlineLandingCopy.noResultLine(for: step, candidate: candidate, hasCoordinator: hasCoordinator)
        let needsDecision = InlineLandingCopy.stepLeftWithoutResult(step) && noResult == nil
        return HStack(alignment: .top, spacing: 8) {
            stepStatusGlyph(step, noResult: noResult)
                .frame(width: 16, alignment: .center)
                .padding(.top, 2)
            Text(step.kind == .agentCheck ? InlineLandingCopy.badgeAgent : InlineLandingCopy.badgeShell)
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
                    if needsDecision { needsDecisionCapsule }
                    LandingSandboxBadge(step: step, detailed: true)
                    if step.fromHardGuardrail {
                        Text(InlineLandingCopy.hardGuardrailBadge)
                            .font(.orbitMicro.weight(.semibold))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 5).padding(.vertical, 1)
                            .background(Color.secondary.opacity(0.12), in: Capsule())
                    }
                    if step.quiet {
                        Text(InlineLandingCopy.quietLabel(seconds: step.quietSeconds))
                            .font(.orbitMicroLabel.weight(.semibold))
                            .foregroundStyle(.orange)
                            .padding(.horizontal, 6).padding(.vertical, 1)
                            .background(Color.orange.opacity(0.14), in: Capsule())
                    }
                }
                if InlineLandingCopy.stepLeftWithoutResult(step) {
                    noResultStepDetail(line: noResult, note: step.summary)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                } else if let detail = stepSubtitle(step), !detail.isEmpty {
                    Text(detail)
                        .font(step.kind == .shell && step.summary == nil ? .orbitMono : .orbitLabel)
                        .foregroundStyle(step.status.isRed ? Color.red : Color.secondary)
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 6)
            HStack(spacing: 6) {
                if let dur = InlineLandingCopy.stepDuration(step, now: now) {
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

    private func stepSubtitle(_ step: ProjectLandingPlanStep) -> String? {
        if let summary = step.summary, !summary.isEmpty { return summary }
        if step.status == .reused { return InlineLandingCopy.reusedFromPrior }
        if step.kind == .agentCheck && step.status == .running {
            return InlineLandingCopy.readOnlyVerifierLive
        }
        return step.spec?.command ?? step.why
    }

    @ViewBuilder private func stepTrailingLink(_ step: ProjectLandingPlanStep) -> some View {
        if step.kind == .agentCheck, let verifierId = step.verifierSessionId, !verifierId.isEmpty {
            let label = step.status == .running
                ? InlineLandingCopy.watchLink
                : (step.status == .failed && !step.evidenceFileIds.isEmpty ? InlineLandingCopy.screenshotLink : InlineLandingCopy.reportLink)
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
            Text(InlineLandingCopy.badgeGithub)
                .font(.orbitMicroLabel.weight(.bold))
                .foregroundStyle(.blue)
                .padding(.horizontal, 6).padding(.vertical, 2)
                .background(Color.blue.opacity(0.12), in: RoundedRectangle(cornerRadius: 4))
            Text(pr.number.map { "PR #\($0)" } ?? "PR")
                .font(.orbitSubtext.weight(.semibold))
            Spacer(minLength: 6)
            if let urlStr = pr.url, let url = URL(string: urlStr) {
                Button("\(InlineLandingCopy.prLink) ›") { openURL(url) }
                    .buttonStyle(.borderless)
                    .font(.orbitMeta.weight(.semibold))
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
    }

    private func skippedBox(_ skipped: [LandingSkippedCheck]) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(InlineLandingCopy.intentionallySkippedHeader)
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
            (Text("\(InlineLandingCopy.autoRoutedPrefix) “\(taskTitle)”: ").fontWeight(.semibold)
             + Text(InlineLandingCopy.autoRoutedSuffix))
                .font(.orbitLabel)
                .fixedSize(horizontal: false, vertical: true)
            if let sessionId, !sessionId.isEmpty {
                Button("\(InlineLandingCopy.openTaskSession) ›") { openSession(sessionId) }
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
                Label(InlineLandingCopy.verifiedEqualsLanded(tree), systemImage: "checkmark")
                    .font(.orbitMono)
                    .foregroundStyle(.green)
                    .lineLimit(1)
            } else if candidate.state == .awaitingOwner, let tree = candidate.candidateTreeSha {
                Label(InlineLandingCopy.allChecksVerified(count: steps.count, treeSha: tree), systemImage: "checkmark")
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(.green)
                    .lineLimit(1)
            } else {
                Text(candidate.quiet
                     ? InlineLandingCopy.quietLabel(seconds: candidate.quietSeconds)
                     : InlineLandingCopy.livenessHealthyReceipt)
                    .font(.orbitMeta)
                    .foregroundStyle(candidate.quiet ? .orange : .secondary)
                    .lineLimit(1)
            }
            Spacer(minLength: 8)
            if candidate.state == .awaitingOwner {
                if let onDecline {
                    Button(InlineLandingCopy.notNow, action: onDecline)
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .disabled(acting)
                        .accessibilityIdentifier("landing-candidate-decline")
                }
                if let onApprove {
                    Button(InlineLandingCopy.mergeInto(branch), action: onApprove)
                        .buttonStyle(.borderedProminent)
                        .controlSize(.small)
                        .disabled(acting)
                        .accessibilityIdentifier("landing-candidate-approve")
                }
            } else if candidate.state.isCancellable, let onCancel {
                Button(InlineLandingCopy.cancelLanding, role: .destructive, action: onCancel)
                    .buttonStyle(.borderless)
                    .font(.orbitLabel.weight(.semibold))
                    .disabled(acting)
                    .accessibilityIdentifier("landing-candidate-cancel")
            }
        }
    }

    private func openSession(_ id: String) {
        if let url = URL(string: "orbit-session:\(PublicID.toPublic(id))") {
            openURL(url)
        }
    }
}

/// Tabbed native audit sheet opened from the compact iOS Hybrid Landing card.
/// Keeps long Policy Agent rationale, static diff findings, full step receipts, and skipped check
/// justifications readable at full sheet width without hijacking chat transcript scrollback.
private struct LandingCandidateAuditSheet: View {
    let candidate: ProjectLandingCandidate
    let now: Date
    let acting: Bool
    let actionError: String?
    let hasCoordinator: Bool
    let routedTaskTitle: String?
    let routedTaskSessionId: String?
    let onApprove: (() -> Void)?
    let onDecline: (() -> Void)?
    let onCancel: (() -> Void)?
    let onOpenSession: (String) -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @State private var selectedTab: InlineLandingCompact.AuditTab

    init(candidate: ProjectLandingCandidate,
         now: Date,
         acting: Bool,
         actionError: String?,
         hasCoordinator: Bool,
         routedTaskTitle: String?,
         routedTaskSessionId: String?,
         initialTab: InlineLandingCompact.AuditTab,
         onApprove: (() -> Void)?,
         onDecline: (() -> Void)?,
         onCancel: (() -> Void)?,
         onOpenSession: @escaping (String) -> Void) {
        self.candidate = candidate
        self.now = now
        self.acting = acting
        self.actionError = actionError
        self.hasCoordinator = hasCoordinator
        self.routedTaskTitle = routedTaskTitle
        self.routedTaskSessionId = routedTaskSessionId
        self.onApprove = onApprove
        self.onDecline = onDecline
        self.onCancel = onCancel
        self.onOpenSession = onOpenSession
        let tabs = InlineLandingCompact.availableTabs(for: candidate)
        let resolved = tabs.contains(initialTab) ? initialTab : (tabs.first ?? .steps)
        _selectedTab = State(initialValue: resolved)
    }

    private var branch: String { InlineLandingCopy.shortBranch(candidate.upstreamRef) }
    private var steps: [ProjectLandingPlanStep] { candidate.plan?.steps ?? [] }
    private var tabs: [InlineLandingCompact.AuditTab] { InlineLandingCompact.availableTabs(for: candidate) }
    private var isHighRisk: Bool { candidate.plan?.riskLevel == .high }
    private var isBlocked: Bool { candidate.state == .failed || candidate.state == .conflict }

    private var evidenceItems: [LandingEvidenceThumbnailGrid.Item] {
        InlineLandingCopy.evidenceItems(for: candidate, hasCoordinator: hasCoordinator)
            .map(LandingEvidenceThumbnailGrid.Item.init)
    }

    private var sheetSubtitle: String {
        var parts: [String] = []
        let count = max(candidate.sourceTaskIds.count, candidate.sourceCommits.count)
        if count > 0 {
            parts.append(InlineLandingCopy.taskCountLabel(count))
        }
        parts.append(InlineLandingCopy.stateBadge(candidate, now: now))
        return parts.joined(separator: " · ")
    }

    var body: some View {
        VStack(spacing: 0) {
            sheetHeader
            Divider()
            if tabs.count > 1 {
                Picker("", selection: $selectedTab) {
                    ForEach(tabs) { tab in
                        Text(InlineLandingCompact.tabTitle(tab, candidate: candidate))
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
        .accessibilityIdentifier("landing-candidate-audit-sheet")
    }

    private var sheetHeader: some View {
        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(InlineLandingCompact.auditSheetTitle(candidate: candidate, branch: branch))
                    .font(.orbitSubtext.weight(.bold))
                    .lineLimit(1)
                Text(sheetSubtitle)
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            Spacer(minLength: 8)
            Button(InlineLandingCompact.doneButton) {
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
                    Text(InlineLandingCopy.policyAgentTurn2SignOff)
                        .font(.orbitMeta.weight(.bold))
                        .foregroundStyle(.purple)
                    Spacer(minLength: 6)
                    transcriptButton
                }
                Text(gateSummary + (candidate.gateVerdict.map { " Verdict: \($0.rawValue)." } ?? ""))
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
                    Text(isHighRisk ? InlineLandingCopy.policyAgentEscalatedDepth : InlineLandingCopy.policyAgentIndependentGate)
                        .font(.orbitMeta.weight(.bold))
                        .foregroundStyle(.purple)
                        .lineLimit(1)
                    Spacer(minLength: 6)
                    transcriptButton
                }
                if isHighRisk && !verifiedWiki.isEmpty {
                    Text(InlineLandingCopy.wikiTrapMatched)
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
                    Text(InlineLandingCompact.staticDiffFindingsHeader(plan.staticDiffFindings.count))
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
        LandingStageStripView(stages: InlineLandingCopy.stages(for: candidate), compact: true)
        if candidate.catchUpAttempt > 0 || candidate.catchUpFromId != nil {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "bolt.fill")
                    .font(.orbitSubtext)
                    .foregroundStyle(.orange)
                VStack(alignment: .leading, spacing: 2) {
                    Text(InlineLandingCopy.smartCatchUpTitle)
                        .font(.orbitLabel.weight(.semibold))
                    Text(InlineLandingCopy.smartCatchUpSummary(attempt: max(1, candidate.catchUpAttempt)))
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
                        Text(InlineLandingCopy.badgeGithub)
                            .font(.orbitMicroLabel.weight(.bold))
                            .foregroundStyle(.blue)
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background(Color.blue.opacity(0.12), in: RoundedRectangle(cornerRadius: 4))
                        Text(pr.number.map { "PR #\($0)" } ?? "PR")
                            .font(.orbitSubtext.weight(.semibold))
                        Spacer(minLength: 6)
                        if let urlStr = pr.url, let url = URL(string: urlStr) {
                            Button("\(InlineLandingCopy.prLink) ›") { openURL(url) }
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
                (Text("\(InlineLandingCopy.autoRoutedPrefix) “\(routedTaskTitle)”: ").fontWeight(.semibold)
                 + Text(InlineLandingCopy.autoRoutedSuffix))
                    .font(.orbitLabel)
                    .fixedSize(horizontal: false, vertical: true)
                if let sessionId = routedTaskSessionId, !sessionId.isEmpty {
                    Button("\(InlineLandingCopy.openTaskSession) ›") {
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
            Text(InlineLandingCopy.intentionallySkippedHeader)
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
        let noResult = InlineLandingCopy.noResultLine(for: step, candidate: candidate, hasCoordinator: hasCoordinator)
        let needsDecision = InlineLandingCopy.stepLeftWithoutResult(step) && noResult == nil
        return HStack(alignment: .top, spacing: 8) {
            stepStatusGlyph(step, noResult: noResult)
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
                            Text(InlineLandingCompact.reusedTag)
                                .font(.orbitMeta)
                                .foregroundStyle(.secondary)
                        } else if let dur = InlineLandingCopy.stepDuration(step, now: now) {
                            Text(dur)
                                .font(.orbitMeta)
                                .foregroundStyle(step.status == .running ? Color.accentColor : Color.secondary)
                                .monospacedDigit()
                        }
                        if step.kind == .agentCheck, let verifierId = step.verifierSessionId, !verifierId.isEmpty {
                            let label = step.status == .running
                                ? InlineLandingCopy.watchLink
                                : (step.status == .failed && !step.evidenceFileIds.isEmpty
                                   ? InlineLandingCopy.screenshotLink
                                   : InlineLandingCopy.reportLink)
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
                    Text(step.kind == .agentCheck ? InlineLandingCopy.badgeAgent : InlineLandingCopy.badgeShell)
                        .font(.orbitMicroLabel.weight(.bold))
                        .foregroundStyle(step.kind == .agentCheck ? Color.purple : Color.secondary)
                        .padding(.horizontal, 5).padding(.vertical, 1.5)
                        .background((step.kind == .agentCheck ? Color.purple : Color.secondary).opacity(0.12),
                                    in: RoundedRectangle(cornerRadius: 4))
                    if needsDecision { needsDecisionCapsule }
                    LandingSandboxBadge(step: step, detailed: true)
                    if step.fromHardGuardrail {
                        Text(InlineLandingCopy.hardGuardrailBadge)
                            .font(.orbitMicro.weight(.semibold))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 5).padding(.vertical, 1.5)
                            .background(Color.secondary.opacity(0.12), in: Capsule())
                    }
                    if step.quiet {
                        Text(InlineLandingCopy.quietLabel(seconds: step.quietSeconds))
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
                    noResultStepDetail(line: noResult, note: step.summary)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                } else if let detail = InlineLandingCompact.compactStepSubtitle(step), !detail.isEmpty {
                    Text(detail)
                        .font(step.kind == .shell && step.summary == nil ? .orbitMono : .orbitLabel)
                        .foregroundStyle(step.status.isRed ? Color.red : Color.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(step.status == .running ? Color.accentColor.opacity(0.04) : Color.clear)
    }

    @ViewBuilder
    private var transcriptButton: some View {
        if let sessionId = candidate.policySessionId, !sessionId.isEmpty {
            Button("\(InlineLandingCopy.transcriptLink) ›") {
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
                    Label(InlineLandingCopy.verifiedEqualsLanded(tree), systemImage: "checkmark")
                        .font(.orbitMono)
                        .foregroundStyle(.green)
                        .lineLimit(1)
                } else if candidate.state == .awaitingOwner, let tree = candidate.candidateTreeSha {
                    Label(InlineLandingCopy.allChecksVerified(count: steps.count, treeSha: tree), systemImage: "checkmark")
                        .font(.orbitMeta.weight(.semibold))
                        .foregroundStyle(.green)
                        .lineLimit(1)
                } else {
                    Text(candidate.quiet
                         ? InlineLandingCopy.quietLabel(seconds: candidate.quietSeconds)
                         : InlineLandingCopy.livenessHealthyReceipt)
                        .font(.orbitMeta)
                        .foregroundStyle(candidate.quiet ? .orange : .secondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 8)
                if candidate.state == .awaitingOwner {
                    if let onDecline {
                        Button(InlineLandingCopy.notNow, action: onDecline)
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                            .disabled(acting)
                    }
                    if let onApprove {
                        Button(InlineLandingCopy.mergeInto(branch), action: onApprove)
                            .buttonStyle(.borderedProminent)
                            .controlSize(.small)
                            .disabled(acting)
                    }
                } else if candidate.state.isCancellable, let onCancel {
                    Button(InlineLandingCopy.cancelLanding, role: .destructive, action: onCancel)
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
private func stepStatusGlyph(_ step: ProjectLandingPlanStep, noResult: String?) -> some View {
    if noResult != nil {
        Image(systemName: "diamond").font(.orbitMicro).foregroundStyle(.secondary)
            .accessibilityLabel(InlineLandingCopy.noResult)
    } else if InlineLandingCopy.stepLeftWithoutResult(step) {
        Image(systemName: "diamond.fill").font(.orbitMicro).foregroundStyle(.orange)
            .accessibilityLabel(InlineLandingCopy.needsADecision)
    } else {
        switch step.status {
        case .passed, .reused:
            Image(systemName: "checkmark").font(.orbitMeta.weight(.bold)).foregroundStyle(.green)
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

private var needsDecisionCapsule: some View {
    Text(InlineLandingCopy.needsADecision)
        .font(.orbitMicroLabel.weight(.semibold))
        .foregroundStyle(.orange)
        .padding(.horizontal, 5).padding(.vertical, 1.5)
        .background(Color.orange.opacity(0.14), in: Capsule())
        .fixedSize()
}

@ViewBuilder
private func noResultStepDetail(line: String?, note: String?) -> some View {
    if let line {
        Text(line)
        if let note, !note.isEmpty {
            DisclosureGroup(InlineLandingCopy.verifierNote) {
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
                    .font(.system(size: 9, weight: .semibold))
                Text(InlineLandingCopy.badgeSandbox)
                if detailed, let detail = InlineLandingCopy.sandboxDetail(sandbox) {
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
            .help(InlineLandingCopy.sandboxHelp(sandbox))
            .accessibilityElement(children: .combine)
        }
    }
}

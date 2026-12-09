import SwiftUI
import OrbitKit

/// Reusable 5-stage progress strip (`Prepare -> Plan -> Verify -> Judge -> Land`/`Approve`)
/// shown in the inline Coordinator chat card (§11.3) and candidate receipts.
struct LandingStageStripView: View {
    let stages: [InlineLandingCopy.StagePill]

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                ForEach(Array(stages.enumerated()), id: \.element.id) { index, pill in
                    if index > 0 {
                        Image(systemName: "arrow.right")
                            .font(.system(size: 9, weight: .semibold))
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
        return HStack(spacing: 4) {
            switch pill.state {
            case .done:
                Image(systemName: "checkmark").font(.system(size: 9, weight: .bold))
            case .active:
                ProgressView().controlSize(.mini)
            case .awaitingOwner:
                Image(systemName: "diamond.fill").font(.system(size: 8))
            case .failed:
                Image(systemName: "xmark").font(.system(size: 9, weight: .bold))
            case .pending:
                Circle().strokeBorder(fg, lineWidth: 1.2).frame(width: 7, height: 7)
            }
            Text(pill.label)
                .font(.orbitMeta.weight(.semibold))
                .lineLimit(1)
        }
        .foregroundStyle(fg)
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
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
    var routedTaskTitle: String? = nil
    var routedTaskSessionId: String? = nil
    var showStageStrip: Bool = false
    var onApprove: (() -> Void)? = nil
    var onDecline: (() -> Void)? = nil
    var onCancel: (() -> Void)? = nil

    @Environment(\.openURL) private var openURL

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
        steps.flatMap { step in
            step.evidenceFileIds.enumerated().map { idx, fileId in
                LandingEvidenceThumbnailGrid.Item(
                    fileId: fileId,
                    title: step.evidenceFileIds.count == 1 ? step.name : "\(step.name) #\(idx + 1)",
                    subtitle: step.summary,
                    isFailure: step.status.isRed)
            }
        }
    }

    var body: some View {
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
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(cardFill, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(cardBorder, lineWidth: 1))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("landing-candidate-card-\(candidate.id)")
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
            return InlineLandingCopy.blockedTitle(agentCheckFailed: agentCheckFailed)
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
        HStack(alignment: .top, spacing: 8) {
            stepStatusGlyph(step.status)
                .frame(width: 16, alignment: .center)
                .padding(.top, 2)
            Text(step.kind == .agentCheck ? InlineLandingCopy.badgeAgent : InlineLandingCopy.badgeShell)
                .font(.system(size: 10, weight: .bold))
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
                    if step.fromHardGuardrail {
                        Text(InlineLandingCopy.hardGuardrailBadge)
                            .font(.system(size: 9, weight: .semibold))
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 5).padding(.vertical, 1)
                            .background(Color.secondary.opacity(0.12), in: Capsule())
                    }
                    if step.quiet {
                        Text(InlineLandingCopy.quietLabel(seconds: step.quietSeconds))
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(.orange)
                            .padding(.horizontal, 6).padding(.vertical, 1)
                            .background(Color.orange.opacity(0.14), in: Capsule())
                    }
                }
                if let detail = stepSubtitle(step), !detail.isEmpty {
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

    @ViewBuilder private func stepStatusGlyph(_ status: LandingPlanStepStatus) -> some View {
        switch status {
        case .passed, .reused:
            Image(systemName: "checkmark").font(.orbitMeta.weight(.bold)).foregroundStyle(.green)
        case .running:
            ProgressView().controlSize(.mini)
        case .failed, .inconclusive:
            Image(systemName: "xmark").font(.orbitMeta.weight(.bold)).foregroundStyle(.red)
        case .needsOwner:
            Image(systemName: "diamond.fill").font(.system(size: 9)).foregroundStyle(.purple)
        default:
            Circle().strokeBorder(Color.secondary, lineWidth: 1.2).frame(width: 8, height: 8)
        }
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
                : (step.status.isRed && !step.evidenceFileIds.isEmpty ? InlineLandingCopy.screenshotLink : InlineLandingCopy.reportLink)
            Button("\(label) ›") { openSession(verifierId) }
                .buttonStyle(.borderless)
                .font(.orbitMeta.weight(.semibold))
        } else if step.kind == .shell, let landingSessionId = candidate.landingSessionId, !landingSessionId.isEmpty {
            Button("\(InlineLandingCopy.logLink) ›") { openSession(landingSessionId) }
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
                .font(.system(size: 10, weight: .bold))
                .foregroundStyle(.blue)
                .padding(.horizontal, 6).padding(.vertical, 2)
                .background(Color.blue.opacity(0.12), in: RoundedRectangle(cornerRadius: 4))
            Text("PR #\(pr.number)")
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
                .font(.system(size: 10, weight: .bold))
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

import SwiftUI
import OrbitKit

/// Inline Live Landing Card in the Coordinator Session Dialog (docs/design/agent-first-landing.md §11.3,
/// mockup 05): renders directly under `landing_submit_candidate` tool calls with a 5-stage strip
/// (`Prepare -> Plan -> Verify -> Judge -> Land`), Policy Agent Turn 1/Turn 2 notes + `Transcript ›`,
/// live `SHELL`/`AGENT` step rows (`Log ›`/`Watch ›`), inline `Not now` / `Merge into main`,
/// and an automatically collapsed compact settled receipt once `LANDED`.
struct InlineLandingCandidateCardView: View {
    let call: LandingCandidateCall

    @Environment(AppModel.self) private var app
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var hSize
    #endif
    @State private var candidate: ProjectLandingCandidate?
    @State private var hasCoordinator = false
    @State private var expandedWhenSettled = false
    @State private var acting = false
    @State private var actionError: String?

    private var isCompactPhone: Bool {
        #if os(iOS)
        return hSize == .compact
        #else
        return false
        #endif
    }

    private var api: APIClient? {
        guard let baseURL = app.baseURL else { return nil }
        return APIClient(baseURL: baseURL, tokenStore: app.tokenStore)
    }

    private var branch: String {
        InlineLandingCopy.shortBranch(candidate?.upstreamRef ?? call.upstreamRef)
    }

    private var taskCount: Int {
        if let candidate {
            return max(candidate.sourceTaskIds.count, candidate.sourceCommits.count)
        }
        return call.taskCount
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            toolHeaderBar
            if let candidate {
                if isCompactPhone && candidate.state == .landed && !expandedWhenSettled {
                    compactSettledReceipt(candidate)
                } else {
                    LandingCandidateReceiptView(
                        candidate: candidate,
                        now: Date(),
                        acting: acting,
                        actionError: actionError,
                        hasCoordinator: hasCoordinator,
                        showStageStrip: true,
                        chatCard: true,
                        onApprove: candidate.state == .awaitingOwner && candidate.ownerMayMerge
                            ? { approve(candidate) } : nil,
                        onDecline: candidate.state == .awaitingOwner ? { decline(candidate) } : nil,
                        onCancel: candidate.state.isCancellable ? { cancel(candidate) } : nil)
                    if isCompactPhone && candidate.state == .landed {
                        Button("\(InlineLandingCopy.collapse) ⌃") {
                            withAnimation(.easeInOut(duration: 0.15)) { expandedWhenSettled = false }
                        }
                        .buttonStyle(.borderless)
                        .font(.orbitMeta.weight(.semibold))
                    }
                }
            } else {
                loadingPlaceholder
            }
        }
        .orbitCardWidth()
        .task(id: "\(call.projectId)|\(call.candidateId ?? "")") {
            await pollCandidate()
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("inline-landing-candidate-card")
    }

    private var toolHeaderBar: some View {
        let hideDuplicateTasks = isCompactPhone && candidate != nil && candidate?.state != .landed
        return HStack(spacing: 6) {
            Text(InlineLandingCopy.landingSubmitTitle)
                .font(.orbitMono.weight(.semibold))
                .foregroundStyle(.primary)
            if taskCount > 0 && !hideDuplicateTasks {
                Text("· \(InlineLandingCopy.taskCountLabel(taskCount))")
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
        }
    }

    private func compactSettledReceipt(_ candidate: ProjectLandingCandidate) -> some View {
        let sha = candidate.landedSha ?? candidate.candidateCommitSha
        let summary = InlineLandingCopy.settledSummaryLine(for: candidate)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "checkmark")
                    .font(.orbitSubtext.weight(.bold))
                    .foregroundStyle(.green)
                Text(InlineLandingCopy.landedIntoTitle(branch, sha: sha, taskCount: taskCount))
                    .font(.orbitSubtext.weight(.semibold))
                Spacer(minLength: 6)
                Text(InlineLandingCopy.stateBadge(candidate))
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(.green)
                    .padding(.horizontal, 8).padding(.vertical, 2)
                    .background(Color.green.opacity(0.14), in: Capsule())
            }
            HStack(spacing: 8) {
                if let tree = candidate.candidateTreeSha {
                    Label(InlineLandingCopy.verifiedEqualsLanded(tree), systemImage: "checkmark")
                        .font(.orbitMono)
                        .foregroundStyle(.green)
                        .lineLimit(1)
                }
                Spacer(minLength: 6)
                Button("\(InlineLandingCopy.expand) ⌄") {
                    withAnimation(.easeInOut(duration: 0.15)) { expandedWhenSettled = true }
                }
                .buttonStyle(.borderless)
                .font(.orbitMeta.weight(.semibold))
                .accessibilityIdentifier("inline-landing-expand")
            }
            if !summary.isEmpty {
                Text(summary)
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.green.opacity(0.05), in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Color.green.opacity(0.32), lineWidth: 1))
        .accessibilityIdentifier("inline-landing-settled-receipt")
    }

    private var loadingPlaceholder: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text(InlineLandingCopy.landingIntoTitle(branch, taskCount: taskCount))
                    .font(.orbitSubtext.weight(.semibold))
                Spacer(minLength: 0)
            }
            LandingStageStripView(stages: InlineLandingCopy.stages(
                for: ProjectLandingCandidate(id: call.candidateId ?? "", projectId: call.projectId,
                                             upstreamRef: call.upstreamRef, state: call.initialState)))
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.accentColor.opacity(0.04), in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Color.accentColor.opacity(0.25), lineWidth: 1))
    }

    private func pollCandidate() async {
        guard let api, !call.projectId.isEmpty else { return }
        hasCoordinator = false
        var loadedCoordinator = false
        while !Task.isCancelled {
            if let resp = try? await api.projectLandingCandidates(call.projectId, candidateId: call.candidateId) {
                if let match = call.candidateId.flatMap({ id in resp.candidates.first(where: { $0.id == id }) })
                    ?? resp.candidates.first {
                    if !loadedCoordinator, !match.state.isTerminal, match.state != .awaitingOwner,
                       match.plan?.steps.contains(where: InlineLandingCopy.stepLeftWithoutResult) == true,
                       let project = try? await api.projectCriteria(projectID: call.projectId) {
                        hasCoordinator = project.coordinatorSessionId?.isEmpty == false
                        loadedCoordinator = true
                    }
                    guard !Task.isCancelled else { return }
                    candidate = match
                    if match.state.isTerminal { return }
                }
            }
            try? await Task.sleep(nanoseconds: 4_000_000_000)
        }
    }

    private func approve(_ candidate: ProjectLandingCandidate) {
        guard let api, let tree = candidate.candidateTreeSha, !acting else { return }
        acting = true
        actionError = nil
        Task {
            do {
                _ = try await api.approveLandingCandidate(
                    projectID: candidate.projectId.isEmpty ? call.projectId : candidate.projectId,
                    candidateID: candidate.id,
                    ApproveLandingCandidateBody(candidateTreeSha: tree, policyRevision: candidate.policyRevision))
                if let resp = try? await api.projectLandingCandidates(call.projectId, candidateId: candidate.id),
                   let updated = resp.candidates.first {
                    self.candidate = updated
                }
            } catch {
                actionError = APIClient.failureReason(error)
            }
            acting = false
        }
    }

    private func decline(_ candidate: ProjectLandingCandidate) {
        guard let api, !acting else { return }
        acting = true
        actionError = nil
        Task {
            do {
                _ = try await api.declineLandingCandidate(
                    projectID: candidate.projectId.isEmpty ? call.projectId : candidate.projectId,
                    candidateID: candidate.id)
                if let resp = try? await api.projectLandingCandidates(call.projectId, candidateId: candidate.id),
                   let updated = resp.candidates.first {
                    self.candidate = updated
                }
            } catch {
                actionError = APIClient.failureReason(error)
            }
            acting = false
        }
    }

    private func cancel(_ candidate: ProjectLandingCandidate) {
        guard let api, !acting else { return }
        acting = true
        actionError = nil
        Task {
            do {
                _ = try await api.cancelLandingCandidate(
                    projectID: candidate.projectId.isEmpty ? call.projectId : candidate.projectId,
                    candidateID: candidate.id)
                if let resp = try? await api.projectLandingCandidates(call.projectId, candidateId: candidate.id),
                   let updated = resp.candidates.first {
                    self.candidate = updated
                }
            } catch {
                actionError = APIClient.failureReason(error)
            }
            acting = false
        }
    }
}

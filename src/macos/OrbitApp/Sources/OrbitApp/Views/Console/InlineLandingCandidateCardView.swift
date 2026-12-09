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
    @Environment(\.openURL) private var openURL
    @State private var candidate: ProjectLandingCandidate?
    @State private var expandedWhenSettled = false
    @State private var acting = false
    @State private var actionError: String?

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
                if candidate.state == .landed && !expandedWhenSettled {
                    compactSettledReceipt(candidate)
                } else {
                    LandingCandidateReceiptView(
                        candidate: candidate,
                        now: Date(),
                        acting: acting,
                        actionError: actionError,
                        showStageStrip: true,
                        onApprove: candidate.state == .awaitingOwner ? { approve(candidate) } : nil,
                        onDecline: candidate.state == .awaitingOwner ? { decline(candidate) } : nil,
                        onCancel: candidate.state.isCancellable ? { cancel(candidate) } : nil)
                    if candidate.state == .landed {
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
        HStack(spacing: 6) {
            Text(InlineLandingCopy.landingSubmitTitle)
                .font(.orbitMono.weight(.semibold))
                .foregroundStyle(.primary)
            if taskCount > 0 {
                Text("· \(InlineLandingCopy.taskCountLabel(taskCount))")
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            Button("\(InlineLandingCopy.openLandings) ›") {
                openLandings()
            }
            .buttonStyle(.borderless)
            .font(.orbitLabel.weight(.semibold))
            .accessibilityIdentifier("inline-landing-open-landings")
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

                Button("\(InlineLandingCopy.landings) ›") {
                    openLandings()
                }
                .buttonStyle(.borderless)
                .font(.orbitMeta.weight(.semibold))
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
        while !Task.isCancelled {
            if let resp = try? await api.projectLandingCandidates(call.projectId, candidateId: call.candidateId) {
                if let match = call.candidateId.flatMap({ id in resp.candidates.first(where: { $0.id == id }) })
                    ?? resp.candidates.first {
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

    private func openLandings() {
        if let landingSessionId = candidate?.landingSessionId ?? call.landingSessionId,
           !landingSessionId.isEmpty,
           let url = URL(string: "orbit-session:\(PublicID.toPublic(landingSessionId))") {
            openURL(url)
            return
        }
        if !call.projectId.isEmpty {
            app.push(.landings(projectID: call.projectId))
        }
    }
}

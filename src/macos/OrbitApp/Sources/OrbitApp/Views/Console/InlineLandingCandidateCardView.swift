import SwiftUI
import OrbitKit

/// Inline Live Landing Card in the Coordinator Session Dialog (docs/design/agent-first-landing.md §11.3,
/// mockup 05): renders directly under `landing_submit_candidate` tool calls with a 5-stage strip
/// (`Prepare -> Plan -> Verify -> Judge -> Land`), Policy Agent Turn 1/Turn 2 notes + `Transcript ›`,
/// live `SHELL`/`AGENT` step rows (`Log ›`/`Watch ›`), inline `Decline…` / `Merge into main`,
/// and an automatically collapsed compact settled receipt once `LANDED`. A NEEDS_OWNER review reads the
/// coordinator question bound to it and the project's coordinator; a decline reads its resubmission (frames C–G).
struct InlineLandingCandidateCardView: View {
    let call: LandingCandidateCall
    /// The `landing_submit_candidate` line over the card: the tool call's own header in a
    /// conversation, left off where the card stands alone (the project's sessions page).
    var showsToolHeader = true
    /// The call's row in a conversation, so the conversation's capsule can count this card while it
    /// waits on the owner and scroll to it (`ConsoleModel.noteLandingCard`); nil where it stands alone.
    var rowID: String? = nil

    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    @Environment(\.landingCardWaits) private var landingCardWaits
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var hSize
    #endif
    @State private var candidate: ProjectLandingCandidate?
    @State private var hasCoordinator = false
    @State private var boundQuestion: ProjectOpenItemRow?
    @State private var projectName: String?
    @State private var coordinatorSessionId: String?
    @State private var newLandingSessionId: String?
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
            if showsToolHeader { toolHeaderBar }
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
                        boundQuestion: boundQuestion,
                        projectName: projectName,
                        coordinatorSessionId: coordinatorSessionId,
                        newLandingSessionId: newLandingSessionId,
                        onApprove: candidate.state == .awaitingOwner && candidate.ownerMayMerge
                            ? { approve(candidate) } : nil,
                        onDecline: candidate.state == .awaitingOwner ? { kind, reason in
                            decline(candidate, kind: kind, reason: reason)
                        } : nil,
                        onCancel: candidate.state.isCancellable ? { cancel(candidate) } : nil,
                        onAnswer: { option in answer(option) },
                        onClearInjection: candidate.ownerMayClearInjection ? { clearInjection(candidate) } : nil)
                    if isCompactPhone && candidate.state == .landed {
                        Button("\(InlineLandingCopy.Words(l10n).collapse) ⌃") {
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
        // Only once a candidate has been read: a card drawn again after the list recycled it starts
        // with none, and saying "not waiting" then would drop it from the capsule until the read lands.
        .onChange(of: candidate.map(OwnerReviewLanding.waitsOnOwner), initial: true) { _, waits in
            guard let rowID, let waits else { return }
            landingCardWaits((rowID, waits))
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
                Text("· \(InlineLandingCopy.Words(l10n).taskCountLabel(taskCount))")
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
        }
    }

    private func compactSettledReceipt(_ candidate: ProjectLandingCandidate) -> some View {
        let sha = candidate.landedSha ?? candidate.candidateCommitSha
        let summary = InlineLandingCopy.settledSummaryLine(for: candidate, l10n: l10n)
        let words = InlineLandingCopy.Words(l10n)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "checkmark")
                    .font(.orbitSubtext.weight(.bold))
                    .foregroundStyle(.green)
                Text(words.landedIntoTitle(branch, sha: sha, taskCount: taskCount))
                    .font(.orbitSubtext.weight(.semibold))
                Spacer(minLength: 6)
                Text(InlineLandingCopy.stateBadge(candidate, l10n: l10n))
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(.green)
                    .padding(.horizontal, 8).padding(.vertical, 2)
                    .background(Color.green.opacity(0.14), in: Capsule())
            }
            HStack(spacing: 8) {
                if let tree = candidate.candidateTreeSha {
                    Label(words.verifiedEqualsLanded(tree), systemImage: "checkmark")
                        .font(.orbitMono)
                        .foregroundStyle(.green)
                        .lineLimit(1)
                }
                Spacer(minLength: 6)
                Button("\(words.expand) ⌄") {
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
                Text(InlineLandingCopy.Words(l10n).landingIntoTitle(branch, taskCount: taskCount))
                    .font(.orbitSubtext.weight(.semibold))
                Spacer(minLength: 0)
            }
            LandingStageStripView(stages: InlineLandingCopy.stages(
                for: ProjectLandingCandidate(id: call.candidateId ?? "", projectId: call.projectId,
                                             upstreamRef: call.upstreamRef, state: call.initialState), l10n: l10n))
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
                // A landing that caught up with main goes on as a new candidate: this card draws that one.
                if let match = resp.shown(for: call.candidateId) {
                    let verifyingWithoutResult = !match.state.isTerminal && match.state != .awaitingOwner
                        && match.plan?.steps.contains(where: InlineLandingCopy.stepLeftWithoutResult) == true
                    let coordinatorHeld = match.state == .awaitingOwner && match.reviewHolder == .coordinator
                    if !loadedCoordinator, verifyingWithoutResult || coordinatorHeld || match.isAgentsFixing,
                       let project = try? await api.projectCriteria(projectID: call.projectId) {
                        hasCoordinator = project.coordinatorSessionId?.isEmpty == false
                        coordinatorSessionId = project.coordinatorSessionId?.isEmpty == false ? project.coordinatorSessionId : nil
                        let title = project.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                        projectName = title.isEmpty ? nil : title
                        loadedCoordinator = true
                    }
                    // Frame D: the coordinator's question bound to this candidate is one of the owner's open items.
                    if coordinatorHeld {
                        if let items = try? await api.projectOpenItems(projectID: call.projectId) {
                            boundQuestion = OwnerReviewLanding.boundQuestion(in: items.needsYou, candidateId: match.id)
                        }
                    } else {
                        boundQuestion = nil
                    }
                    // Frame G: "New landing ›" opens the coordinator's resubmission; a moved-on landing's "Newer landing ›" too.
                    if match.state == .declined || match.isMovedOn, let replacement = match.replacedByCandidateId, !replacement.isEmpty,
                       newLandingSessionId == nil,
                       let next = try? await api.projectLandingCandidates(call.projectId, candidateId: replacement) {
                        newLandingSessionId = (next.candidates.first { $0.id == replacement } ?? next.candidates.first)?
                            .landingSessionId
                    }
                    guard !Task.isCancelled else { return }
                    candidate = match
                    // A decline that lets the coordinator revise keeps reading until its resubmission appears.
                    let awaitingResubmission = match.state == .declined && match.declineReasonKind != .doNotLand
                        && newLandingSessionId == nil
                    if match.state.isTerminal && !awaitingResubmission { return }
                }
            }
            try? await Task.sleep(nanoseconds: candidate?.state == .declined ? 15_000_000_000 : 4_000_000_000)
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

    /// E2: "It's safe · let agents continue" clears the flag and hands the work back to agents (no Merge on this tree).
    private func clearInjection(_ candidate: ProjectLandingCandidate) {
        guard let api, !acting else { return }
        acting = true
        actionError = nil
        Task {
            do {
                self.candidate = try await api.clearInjectionLandingCandidate(
                    projectID: candidate.projectId.isEmpty ? call.projectId : candidate.projectId,
                    candidateID: candidate.id)
            } catch {
                actionError = APIClient.failureReason(error)
            }
            acting = false
        }
    }

    private func decline(_ candidate: ProjectLandingCandidate, kind: LandingDeclineReasonKind, reason: String) {
        guard let api, !acting else { return }
        acting = true
        actionError = nil
        Task {
            do {
                _ = try await api.declineLandingCandidate(
                    projectID: candidate.projectId.isEmpty ? call.projectId : candidate.projectId,
                    candidateID: candidate.id, reason: reason, reasonKind: kind)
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

    /// Frame D's Answer: the option goes to the question as on every question card; the server applies the binding.
    private func answer(_ option: Int) {
        guard let api, let row = boundQuestion, !acting else { return }
        acting = true
        actionError = nil
        Task {
            do {
                _ = try await api.answerOpenItem(projectID: call.projectId, itemID: row.itemId,
                                                 OwnerAnswerRequest(option: option))
                boundQuestion = nil
                if let resp = try? await api.projectLandingCandidates(call.projectId, candidateId: row.landingApproval?.candidateId),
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

private struct LandingCardWaitsKey: EnvironmentKey {
    static let defaultValue = EquatableAction<(String, Bool)>(id: "default") { _ in }
}

extension EnvironmentValues {
    /// Where a conversation's landing card says whether it waits on the owner (row id, waits).
    var landingCardWaits: EquatableAction<(String, Bool)> {
        get { self[LandingCardWaitsKey.self] }
        set { self[LandingCardWaitsKey.self] = newValue }
    }
}

import SwiftUI
import OrbitKit

// An agent asking to reopen a settled project (docs/project-reopen-request-design.md §6): the PROJECT_REOPEN card in the
// conversation that asked, and the same card as a row above the project page's header. Every word is
// `ProjectReopenCopy` in OrbitKit.

/// A PROJECT_REOPEN request: pending, the whole card; answered, one line saying how.
struct ProjectReopenCardView: View {
    @Environment(AppModel.self) private var appModel
    @Environment(\.l10n) private var l10n
    let model: OwnerRequestsModel
    let request: OwnerRequest
    /// Hands a talk about the request to the conversation's composer. Nil on the project page, where Chat about this
    /// opens the decline form instead: the reason goes to the asking session.
    var onChat: ((OwnerRequest) -> Void)? = nil
    var onProjectPage = false

    @Environment(\.opensPagesOverConsole) private var overConsole
    @State private var declining = false
    @State private var open = false
    @State private var reason = ""
    @State private var busy = false
    @State private var failure: String?

    private var facts: ProjectReopenFacts? { ProjectReopenFacts(request) }

    var body: some View {
        Group {
            if request.state == .declined {
                folded(symbol: "xmark.circle.fill", tint: .red)
            } else if request.state == .done {
                folded(symbol: "checkmark.circle.fill", tint: .green)
            } else {
                card
            }
        }
        .accessibilityIdentifier("owner-request-\(request.id)")
    }

    private var heading: String {
        let title = OwnerRequests.displayTitle(request, l10n: l10n)
        return title.hasPrefix("↺") ? title : "↺ \(title)"
    }

    #if os(macOS)
    private var card: some View {
        MacAskCard(title: heading, face: MacCardFace()) {
            if onProjectPage {
                Text(ProjectReopenCopy.Words(l10n).projectPageRow).font(.orbitLabel.weight(.semibold)).foregroundStyle(.secondary)
            }
            asked
            Text(ProjectReopenCopy.Words(l10n).foot).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text3)
                .fixedSize(horizontal: false, vertical: true)
            if let asker = askerLine {
                Text(asker).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            failureLine
        } actions: {
            if declining { declineForm } else { actions }
        }
    }

    /// What was asked: when the project was settled, the agent's reason, and the planned work.
    @ViewBuilder private var asked: some View {
        if let facts {
            HStack(spacing: 6) {
                Text(ProjectReopenCopy.settledLine(status: facts.statusAtAsk, settledAt: facts.settledAt, l10n: l10n))
                if !onProjectPage {
                    Text("·")
                    Button(ProjectReopenCopy.Words(l10n).openProject) {
                        appModel.openProjectFromConversation(facts.projectId, overConsole: overConsole)
                    }
                    .buttonStyle(.plain).underline()
                    .accessibilityIdentifier("project-reopen-open-project")
                }
            }
            .font(.orbitProse).foregroundStyle(OrbitTokens.Palette.text2)
        }
        if !request.why.isEmpty {
            Text(ProjectReopenCopy.Words(l10n).agentSays(request.why))
                .font(.orbitProse).foregroundStyle(OrbitTokens.Palette.text2)
                .fixedSize(horizontal: false, vertical: true)
        }
        if let plan = facts?.plannedWork, !plan.isEmpty {
            VStack(alignment: .leading, spacing: 2) {
                CardCaption(ProjectReopenCopy.Words(l10n).plannedWorkLabel)
                Text(plan).font(.orbitProse).fixedSize(horizontal: false, vertical: true)
            }
        }
    }
    #else
    private var card: some View {
        VStack(alignment: .leading, spacing: 10) {
            if onProjectPage {
                Text(ProjectReopenCopy.Words(l10n).projectPageRow).font(.orbitLabel.weight(.semibold)).foregroundStyle(.secondary)
            }
            Text(heading).font(.headline)
            asked
            if let asker = askerLine { Text(asker).font(.orbitLabel).foregroundStyle(.secondary) }
            failureLine
            CardAnswer { if declining { declineForm } else { actions } }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.orange.opacity(0.03), in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(Color.orange.opacity(0.45)))
    }

    /// What was asked: when the project was settled, the agent's reason, and the planned work.
    @ViewBuilder private var asked: some View {
        if let facts {
            Text(ProjectReopenCopy.settledLine(status: facts.statusAtAsk, settledAt: facts.settledAt, l10n: l10n))
                .font(.orbitSubtext).foregroundStyle(.secondary)
        }
        if !request.why.isEmpty {
            labelled(ProjectReopenCopy.Words(l10n).whyLabel, ProjectReopenCopy.Words(l10n).agentSays(request.why))
        }
        if let plan = facts?.plannedWork, !plan.isEmpty {
            labelled(ProjectReopenCopy.Words(l10n).plannedWorkLabel, plan)
        }
    }

    private func labelled(_ label: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.orbitLabel.weight(.semibold)).foregroundStyle(.secondary)
            Text(text).font(.orbitProse).fixedSize(horizontal: false, vertical: true)
        }
    }
    #endif

    @ViewBuilder private var failureLine: some View {
        if let failure {
            Label { Text("\(l10n.t(OrbitL10n.Sessions.ownerRequestNotRecorded)): \(failure)") } icon: {
                Image(systemName: "exclamationmark.triangle.fill")
            }
            .font(.orbitLabel).foregroundStyle(.red)
        }
    }

    /// "Asked by <session>" outside that session, then "Also asked by …" for the others.
    private var askerLine: String? {
        let others = facts?.otherAskerTitles(besides: request.askedBySessionId) ?? []
        let parts = [onProjectPage ? ProjectReopenCopy.askedBy(request.askedBySessionTitle, l10n: l10n) : nil,
                     ProjectReopenCopy.alsoAskedBy(others, l10n: l10n)].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private var actions: some View {
        ApprovalActions {
            Button { reopen() } label: {
                HStack(spacing: 6) {
                    Text(ProjectReopenCopy.Words(l10n).reopen).bold().approvalActionLabel()
                    #if os(macOS)
                    // The key that presses it, as web's button says.
                    if !busy { Text(StartProject.enterHint).font(.orbitCardFoot).opacity(0.8) }
                    #endif
                }
            }
            .cardAction(.primary)
            .keyboardShortcut(.defaultAction)
            .disabled(busy)
            .accessibilityIdentifier("project-reopen-reopen")
            Button {
                #if os(macOS)
                // The card's own form, as web's: an answer that closes the request, not a message.
                declining = true
                #else
                if let onChat { onChat(request) } else { declining = true }
                #endif
            } label: {
                Text(ProjectReopenCopy.Words(l10n).chat).approvalActionLabel()
            }
            .cardAction(.secondary)
            .disabled(busy)
            .accessibilityIdentifier("project-reopen-chat")
        }
        .lineLimit(1)
    }

    private var declineForm: some View {
        VStack(alignment: .leading, spacing: 8) {
            TextField(ProjectReopenCopy.Words(l10n).declinePlaceholder, text: $reason, axis: .vertical)
                .lineLimit(2...6)
                .textFieldStyle(.roundedBorder)
            HStack(spacing: 12) {
                Button(ProjectReopenCopy.Words(l10n).decline) { decline() }
                    .cardAction(.primary)
                    .disabled(busy || reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                Button(ProjectReopenCopy.Words(l10n).keep) { declining = false }.keepAction()
            }
        }
    }

    private func folded(symbol: String, tint: Color) -> some View {
        let by = appModel.byAnother(request, l10n)
        return VStack(alignment: .leading, spacing: 4) {
            #if os(macOS)
            Text((request.state == .done ? ProjectReopenCopy.reopenedLine(request, l10n: l10n) : ProjectReopenCopy.outcomeLine(request, l10n: l10n)) + by)
            #else
            Label { Text(ProjectReopenCopy.outcomeLine(request, l10n: l10n) + by) } icon: { Image(systemName: symbol).foregroundStyle(tint) }
            #endif
            OwnerRequestDetails(open: $open) { asked }
        }
        .foldedRequestRow(done: request.state == .done)
    }

    private func reopen() {
        busy = true
        failure = nil
        Task { @MainActor in
            do {
                try await model.reopenProject(request)
                if let id = facts?.projectId { await appModel.projects?.detail(id).load() }
            } catch {
                failure = error.localizedDescription
            }
            busy = false
        }
    }

    private func decline() {
        busy = true
        failure = nil
        let words = reason.trimmingCharacters(in: .whitespacesAndNewlines)
        Task { @MainActor in
            do { try await model.decline(request, reason: words) } catch { failure = error.localizedDescription }
            busy = false
        }
    }
}

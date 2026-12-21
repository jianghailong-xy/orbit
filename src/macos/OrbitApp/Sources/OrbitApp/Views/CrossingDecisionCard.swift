import SwiftUI
import OrbitKit

/// One batch of cross-project requests into the project this conversation coordinates — moves,
/// filings, dependencies — built like `CriteriaDecisionCard`: a compact preview in the transcript,
/// the review page with Approve/Refuse in the bottom bar, and, once answered, the dimmed card with
/// its receipt line under it (board `docs/mocks/handoff-in-chat/01-board.html`, ③–⑤). Every word
/// is `CrossingBatches`'.
struct CrossingDecisionCard: View {
    let console: ConsoleModel
    let batchID: String
    @Environment(\.inApprovalReview) private var inReview
    @Environment(\.l10n) private var l10n
    @State private var deciding = false
    @State private var showAll = false
    @Environment(AppModel.self) private var app: AppModel?
    /// Settings › Translation: every crossing's title and reason flip back to the asker's words.
    @State private var showOriginal = false
    private var owner: TranslationLanguage? { OwnerCardTranslations.ownerLanguage(app?.user) }

    var body: some View {
        if let batch = console.crossingBatch(batchID) {
            card(batch, standing: console.crossingStanding(batch))
                // The session's move batches, re-read when the card comes into view: one answered
                // at another end — the project page, a browser — must become its receipt here.
                .task(id: batchID) { await console.refreshTaskMoves() }
        }
    }

    @ViewBuilder
    private func card(_ batch: CrossingBatch, standing: CrossingBatches.Standing) -> some View {
        let live = standing == .live
        VStack(alignment: .leading, spacing: 6) {
            ApprovalReviewLayout(title: CrossingBatches.title(batch, l10n: l10n), symbol: "arrow.left.arrow.right",
                                 tone: .orange, summary: CrossingBatches.summary(batch, l10n: l10n),
                                 dimmed: !live,
                                 badge: inReview && live ? CrossingBatches.waitingLine(batch, l10n: l10n)
                                                         : CrossingBatches.badge(batch, l10n: l10n)) {
                review(batch.shown(owner: owner, showOriginal: showOriginal))
                TranslationFootView(parts: batch.translationFoot(owner: owner, showOriginal: showOriginal)) { _ in
                    showOriginal.toggle()
                }
            } actions: {
                if live {
                    ApprovalActions {
                        Button { decide(.approve) } label: {
                            Text(CrossingBatches.approveLabel(for: batch, l10n: l10n)).approvalActionLabel()
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(deciding)
                        Button { decide(.deny) } label: {
                            Text(CrossingBatches.refuseLabel(for: batch, l10n: l10n)).approvalActionLabel()
                        }
                        .buttonStyle(.bordered)
                        .disabled(deciding)
                    }
                } else {
                    receipt(standing)
                }
            }
            if let refusal = console.crossingBatchRefusals[batch.id] {
                refused(refusal)
            }
            if !inReview {
                if let note = CrossingBatches.refusalNote(refusedCount(batch), l10n: l10n) {
                    Label(note, systemImage: "exclamationmark.circle.fill")
                        .font(.orbitLabel).foregroundStyle(.red)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                if !live { receipt(standing) }
            }
        }
    }

    /// The batch door's refusal — the one answer it gives for a MOVE_TASK batch: its code and its
    /// sentence, which names every move whose crossing key no longer matches.
    private func refused(_ refusal: ProjectCrossings.Refusal) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Label(ProjectCrossings.Words(l10n).notRecorded, systemImage: "exclamationmark.circle.fill")
                .font(.orbitLabel.weight(.semibold))
                .foregroundStyle(.red)
            (Text(refusal.code.map { "\($0) " } ?? "").font(.orbitMonoFine) + Text(refusal.message))
                .font(.orbitLabel)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
    }

    /// `Decision recorded · ✓ Approved by you at 5:34 PM`, or `Approved at another end`.
    @ViewBuilder
    private func receipt(_ standing: CrossingBatches.Standing) -> some View {
        if let verdict = CrossingBatches.receiptVerdict(standing, l10n: l10n) {
            Group {
                if case .elsewhere = standing {
                    Text(verdict).foregroundStyle(.secondary)
                } else {
                    Text("\(CrossingBatches.Words(l10n).recordedHead) · ").foregroundStyle(.secondary)
                        + Text(verdict).foregroundStyle(.green).fontWeight(.semibold)
                }
            }
            .font(.orbitLabel)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
        }
    }

    /// The review page: who is speaking, the two ends, the rows, the reasons and what approving does.
    @ViewBuilder
    private func review(_ batch: CrossingBatch) -> some View {
        Text(CrossingBatches.Words(l10n).provenance)
            .font(.orbitLabel).foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
        VStack(alignment: .leading, spacing: 2) {
            (Text("\(CrossingBatches.Words(l10n).fromLabel) ").foregroundStyle(.secondary) + Text(batch.sourceTitle(l10n)))
            (Text("\(CrossingBatches.Words(l10n).toLabel) ").foregroundStyle(.secondary) + Text(CrossingBatches.toText(batch, l10n: l10n)))
        }
        .font(.orbitProse)
        .frame(maxWidth: .infinity, alignment: .leading)

        Text(CrossingBatches.listHead(for: batch, l10n: l10n))
            .font(.orbitLabel.weight(.semibold)).foregroundStyle(.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
        let shown = showAll ? batch.rows : Array(batch.rows.prefix(CrossingBatches.shownRows))
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(shown.enumerated()), id: \.element.id) { index, row in
                if index > 0 { Divider() }
                rowView(row, in: batch)
            }
            if batch.rows.count > shown.count {
                Divider()
                Button(CrossingBatches.showMore(batch.rows.count - shown.count, l10n: l10n)) { showAll = true }
                    .buttonStyle(.plain)
                    .font(.orbitLabel.weight(.semibold)).foregroundStyle(Color.accentColor)
                    .padding(.horizontal, 10).padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))

        let reasons = CrossingBatches.reasons(batch)
        if !reasons.isEmpty {
            Text(CrossingBatches.reasonsHead(reasons.count, l10n: l10n))
                .font(.orbitLabel.weight(.semibold)).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        ForEach(reasons, id: \.self) { reason in
            Text(reason)
                .font(.orbitLabel).foregroundStyle(.secondary)
                .padding(.horizontal, 10).padding(.vertical, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.primary.opacity(0.05),
                            in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
        }
        // What a yes does, only while there is a yes to give.
        if batch.verdict == nil {
            Text(CrossingBatches.consequence(batch, l10n: l10n))
                .font(.orbitLabel).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func rowView(_ row: ProjectCrossing, in batch: CrossingBatch) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(CrossingBatches.rowTitle(row))
                .font(.orbitProse)
                .lineLimit(2)
            if let line = CrossingBatches.requestedLine(row, l10n: l10n) {
                Text(line).font(.orbitLabel).foregroundStyle(.secondary)
            }
            if let line = CrossingBatches.withdrawnLine(row, l10n: l10n) {
                Text(line).font(.orbitLabel).foregroundStyle(.secondary)
            }
            if let state = CrossingBatches.stateLine(row, in: batch, l10n: l10n) {
                Text(state).font(.orbitLabel.weight(.semibold)).foregroundStyle(.secondary)
            }
            if ProjectCrossings.isAnswerable(row.state), let refusal = console.crossingRefusals[row.id] {
                (Text(ProjectCrossings.Words(l10n).notRecorded).fontWeight(.semibold)
                    + Text(refusal.code.map { " \($0)" } ?? "").font(.orbitMonoFine)
                    + Text(" \(refusal.message)"))
                    .font(.orbitLabel).foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.horizontal, 10).padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// Rows still waiting whose last answer the door refused.
    private func refusedCount(_ batch: CrossingBatch) -> Int {
        batch.pending.filter { console.crossingRefusals[$0.id] != nil }.count
    }

    private func decide(_ decision: ProjectCrossingDecision) {
        guard !deciding else { return }
        PlatformHaptics.tap()
        deciding = true
        Task {
            await console.decideCrossingBatch(batchID, decision)
            deciding = false
        }
    }
}

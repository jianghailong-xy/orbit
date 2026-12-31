import SwiftUI
import OrbitKit

/// One batch of cross-project requests into the project this conversation coordinates — moves,
/// filings, dependencies — drawn inline in the conversation with no pop-up sheet: while live, the
/// full card with route, tasks, reason, consequence and Approve/Refuse actions stands inline in
/// the warning tone; once answered, it folds into a neutral record card with its receipt inside
/// that expands and collapses in place (`View details` / `Hide details`), matching
/// `CoordinatorQuestionRecordView` and web `CrossingDecisionCard`. Every word is `CrossingBatches`'.
struct CrossingDecisionCard: View {
    let console: ConsoleModel
    let batchID: String
    @Environment(\.l10n) private var l10n
    @State private var open = false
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
        let shown = batch.shown(owner: owner, showOriginal: showOriginal)
        if live {
            #if os(macOS)
            MacAskCard(title: CrossingBatches.title(batch, l10n: l10n),
                       face: MacCardFace(tone: .warning, symbol: "arrow.left.arrow.right",
                                         badge: CrossingBatches.waitingLine(batch, l10n: l10n))) {
                question(batch, shown)
            } actions: {
                answers(batch)
            }
            #else
            VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
                ApprovalHeader(symbol: "arrow.left.arrow.right", title: CrossingBatches.title(batch, l10n: l10n),
                               tone: .orange, badge: CrossingBatches.waitingLine(batch, l10n: l10n))
                question(batch, shown)
                Divider()
                answers(batch)
            }
            .approvalChrome(.orange)
            #endif
        } else {
            VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
                Button { open.toggle() } label: {
                    VStack(alignment: .leading, spacing: ApprovalMetrics.spacing) {
                        ApprovalHeader(symbol: "arrow.left.arrow.right", title: CrossingBatches.title(batch, l10n: l10n),
                                       tone: .gray, badge: CrossingBatches.badge(batch, l10n: l10n))
                        Text(CrossingBatches.summary(batch, l10n: l10n))
                            .font(.orbitLabel).foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        receipt(standing, of: batch)
                        if !open {
                            Divider()
                            HStack {
                                Text(CrossingBatches.viewDetails(l10n: l10n))
                                Spacer(minLength: 8)
                                Image(systemName: "chevron.right")
                            }
                            .font(.orbitLabel.weight(.semibold)).foregroundStyle(Color.accentColor)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                if open {
                    Divider()
                    details(shown)
                    TranslationFootView(parts: batch.translationFoot(owner: owner, showOriginal: showOriginal)) { _ in
                        showOriginal.toggle()
                    }
                    Button { open.toggle() } label: {
                        HStack(spacing: 6) {
                            Text(CrossingBatches.hideDetails(l10n: l10n))
                            Image(systemName: "chevron.up")
                        }
                        .font(.orbitLabel.weight(.semibold)).foregroundStyle(Color.accentColor)
                    }
                    .buttonStyle(.plain)
                }
            }
            .approvalChrome(.gray)
            .contentShape(Rectangle())
        }
    }

    /// What a live batch asks, and why its last answer did not land.
    @ViewBuilder
    private func question(_ batch: CrossingBatch, _ shown: CrossingBatch) -> some View {
        details(shown)
        TranslationFootView(parts: batch.translationFoot(owner: owner, showOriginal: showOriginal)) { _ in
            showOriginal.toggle()
        }
        if let refusal = console.crossingBatchRefusals[batch.id] {
            refused(refusal)
        }
        if let note = CrossingBatches.refusalNote(refusedCount(batch), l10n: l10n) {
            Label(note, systemImage: "exclamationmark.circle.fill")
                .font(.orbitLabel).foregroundStyle(.red)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func answers(_ batch: CrossingBatch) -> some View {
        ApprovalActions {
            Button { decide(.approve) } label: {
                Text(CrossingBatches.approveLabel(for: batch, l10n: l10n)).approvalActionLabel()
            }
            .cardAction(.primary)
            .disabled(deciding)
            Button { decide(.deny) } label: {
                Text(CrossingBatches.refuseLabel(for: batch, l10n: l10n)).approvalActionLabel()
            }
            .cardAction(.secondary)
            .disabled(deciding)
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
    private func receipt(_ standing: CrossingBatches.Standing, of batch: CrossingBatch) -> some View {
        if let verdict = CrossingBatches.receiptVerdict(standing, l10n: l10n, by: app?.teamReader?.decidedBy(batch.decidedBy, l10n: l10n)) {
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

    /// Who is speaking, the two ends, the rows, the reasons and (while live) what approving does.
    @ViewBuilder
    private func details(_ batch: CrossingBatch) -> some View {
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

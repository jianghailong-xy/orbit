#if os(macOS)
import OrbitKit
import SwiftUI

/// The record of an answer to one version of a task's evidence, as web's desktop draws it
/// (`EvidenceDecisionReceipt`): the verdict and the task on two quiet lines. What it answered — the
/// note, the claim, the files and the gaps — is behind the fold, and read only when that is opened.
struct MacEvidenceReceipt: View {
    let api: APIClient
    let decided: RecordedEvidenceDecision

    private enum Answered { case reading, unread, read(claim: String, gaps: [String]) }

    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app: AppModel?
    @Environment(\.opensPagesOverConsole) private var overConsole
    @Environment(\.openEvidenceFiles) private var openFiles
    @State private var open = false
    @State private var answered = Answered.reading
    @State private var hoveringTitle = false

    private typealias Palette = OrbitTokens.Palette
    private var confirmed: Bool { decided.decision == .confirm }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 10)
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: 5) {
                verdict
                subject.padding(.leading, 20)
            }
            .padding(.horizontal, 14).padding(.vertical, 10)
            if open {
                Rectangle().fill(Palette.borderSubtle).frame(height: 1)
                details
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.leading, 34).padding(.trailing, 14).padding(.top, 10).padding(.bottom, 12)
                    .background { Rectangle().fill(Palette.bgSubtle) }
                    .task { await read() }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .background(Palette.bgRaised, in: shape)
        .clipShape(shape)
        .overlay { shape.strokeBorder(Palette.border) }
        .background { GeometryReader { RowHeightNudge(open: $0.size.height.rounded()) } }
    }

    private var verdict: some View {
        let words = EvidenceDecisions.Words(l10n)
        return HStack(alignment: .firstTextBaseline, spacing: 7) {
            Text(confirmed ? "✓" : "↩").font(.orbitProseAside.weight(.bold))
                .foregroundStyle(confirmed ? Palette.successSolid : Palette.warning)
                .accessibilityHidden(true)
            Text(confirmed ? words.receiptConfirmed : words.receiptSentBack)
                .font(.orbitProseAside.weight(.semibold)).foregroundStyle(Palette.text1).fixedSize()
            Text(EvidenceDecisions.receiptMeta(decided, l10n: l10n, reader: app?.teamReader))
                .font(.orbitLabel).foregroundStyle(Palette.text3).lineLimit(1)
            Spacer(minLength: 0)
            Text(EvidenceDecisions.receiptTime(decided.decidedAt, l10n: l10n))
                .font(.orbitLabel).foregroundStyle(Palette.text3).fixedSize()
            MacCardChip(chip: .init(text: EvidenceDecisions.receiptProvenance,
                                    help: OwnerConfirmations.Words(l10n).authorshipTitle), quiet: true)
        }
    }

    private var subject: some View {
        let words = EvidenceDecisions.Words(l10n)
        return HStack(alignment: .firstTextBaseline, spacing: 12) {
            // A plain button: a default-styled Link in the transcript's List takes the whole row.
            Button {
                app?.openFromConversation(.task(PublicID.toPublic(decided.taskId)), overConsole: overConsole)
            } label: {
                (Text(decided.title).underline(hoveringTitle)
                    .foregroundStyle(hoveringTitle ? Palette.brand : Palette.text1)
                    + Text(" ↗").foregroundStyle(Palette.brand))
                    .font(.orbitProseAside.weight(.medium))
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { hoveringTitle = $0 }
            Spacer(minLength: 0)
            Button { open.toggle() } label: {
                HStack(spacing: 5) {
                    Text(open ? words.receiptHide : words.receiptOpen)
                        .foregroundStyle(Palette.text2)
                    Text(open ? "▴" : "▾").foregroundStyle(Palette.text3)
                }
                .font(.orbitLabel).fixedSize().contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }

    private var details: some View {
        let words = EvidenceDecisions.Words(l10n)
        return VStack(alignment: .leading, spacing: 8) {
            if let note = decided.note, !note.isEmpty {
                (Text("\(EvidenceDecisions.noteLabel(decided, l10n: l10n)):").fontWeight(.semibold)
                    .foregroundStyle(Palette.text2) + Text(" \(note)").foregroundStyle(Palette.text1))
                    .font(.orbitNote).textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
            switch answered {
            case .reading: quiet(words.receiptLoading)
            case .unread: quiet(words.receiptUnread)
            case .read(let claim, let gaps):
                if claim.isEmpty {
                    quiet(words.noClaim)
                } else {
                    Text(claim).font(.orbitProseAside).foregroundStyle(Palette.text1)
                        .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                }
                if decided.citesFiles == true { filesEntry }
                gapsBox(gaps)
            }
        }
    }

    private func quiet(_ text: String) -> some View {
        Text(text).font(.orbitNote).foregroundStyle(Palette.text3)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var filesEntry: some View {
        Button {
            openFiles(EvidenceFilesTarget(taskID: decided.taskId, revision: decided.evidenceRevision, citations: []))
        } label: {
            HStack(spacing: 6) {
                Text(EvidenceFiles.Words(l10n).title)
                Image(systemName: "chevron.right").font(.orbitChevronFine)
            }
            .font(.orbitNote).foregroundStyle(Palette.brand).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func gapsBox(_ gaps: [String]) -> some View {
        let shape = RoundedRectangle(cornerRadius: 8)
        return VStack(alignment: .leading, spacing: 4) {
            Text(EvidenceDecisions.gapsHeading(gaps.count, l10n: l10n)).font(.orbitCaps).foregroundStyle(Palette.warning)
            ForEach(Array(gaps.enumerated()), id: \.offset) { _, gap in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text("•")
                    Text(gap).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                }
                .font(.orbitProseAside).foregroundStyle(Palette.text1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 10).padding(.vertical, 8)
        .background(Palette.warningBg, in: shape)
        .overlay { shape.strokeBorder(Palette.warningBorder) }
    }

    private func read() async {
        if case .read = answered { return }
        answered = .reading
        let revisions = try? await api.taskEvidence(decided.taskId)
        guard !Task.isCancelled else { return }
        guard let revision = revisions?.first(where: { $0.revision == decided.evidenceRevision }) else {
            answered = .unread
            return
        }
        answered = .read(claim: (revision.evidence?.claim ?? "").trimmingCharacters(in: .whitespacesAndNewlines),
                         gaps: revision.evidence?.gaps ?? [])
    }
}
#endif

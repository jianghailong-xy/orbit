#if os(iOS)
import OrbitKit
import SwiftUI

/// Evidence decisions an agent recorded one after another, in one card (`DecisionRecords`).
struct DecisionRecordsCard: View {
    @Environment(\.l10n) private var l10n
    @Environment(\.openEvidenceFiles) private var openFiles
    let decided: [RecordedEvidenceDecision]
    @State private var opened: Set<String> = []
    @State private var earlierOpen = false
    /// Lines an opened row's note and files up with its title, past the icon.
    @ScaledMetric(relativeTo: .footnote) private var titleInset: CGFloat = 24

    var body: some View {
        let earlier = DecisionRecords.earlier(decided)
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 4) {
                Text(DecisionRecords.heading(decided, l10n: l10n)).font(.orbitProse.bold())
                summary(Text(DecisionRecords.summary(decided, l10n: l10n)), decided)
                    .font(.orbitLabel).foregroundStyle(.secondary)
            }
            if !earlier.isEmpty {
                Divider()
                Button {
                    PlatformHaptics.tap()
                    earlierOpen.toggle()
                } label: {
                    HStack(spacing: 4) {
                        summary(Text(earlierOpen ? l10n.t(OrbitL10n.Projects.evidenceRecordsHideEarlier)
                                     : l10n.t(OrbitL10n.Projects.evidenceRecordsShowEarlier, ["count": .number(earlier.count)])),
                                earlierOpen ? [] : earlier)
                        Image(systemName: earlierOpen ? "chevron.up" : "chevron.down").font(.orbitMeta)
                        Spacer(minLength: 0)
                    }
                    .font(.orbitLabel).foregroundStyle(Color.accentColor)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            ForEach(earlierOpen ? decided : Array(decided.suffix(DecisionRecords.shown))) { record in
                Divider()
                row(record)
            }
        }
        .approvalChrome(.blue)
    }

    /// `line`, and how many of `records` were sent back, in orange.
    private func summary(_ line: Text, _ records: [RecordedEvidenceDecision]) -> Text {
        guard let sentBack = DecisionRecords.sentBack(records, l10n: l10n) else { return line }
        return line + Text(" · ") + Text(sentBack).foregroundStyle(Color.orange)
    }

    private func row(_ record: RecordedEvidenceDecision) -> some View {
        let confirmed = record.decision == .confirm
        let note = record.note.flatMap { $0.isEmpty ? nil : $0 }
        let opens = note != nil || record.citesFiles == true
        let open = opened.contains(record.id)
        return VStack(alignment: .leading, spacing: 8) {
            Button {
                PlatformHaptics.tap()
                if open { opened.remove(record.id) } else { opened.insert(record.id) }
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Image(systemName: confirmed ? "checkmark.circle.fill" : "arrow.uturn.backward.circle.fill")
                        .font(.orbitLabel).foregroundStyle(confirmed ? Color.blue : Color.orange)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(record.title).font(.orbitLabel)
                        Text(EvidenceDecisions.receiptLine(record, l10n: l10n))
                            .font(.orbitLabel).foregroundStyle(.secondary)
                    }
                    .multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if opens {
                        Image(systemName: open ? "chevron.up" : "chevron.down")
                            .font(.orbitMeta).foregroundStyle(.secondary)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(!opens)
            if open {
                if let note {
                    Text(EvidenceDecisions.noteLine(record, note: note, l10n: l10n))
                        .font(.orbitLabel).foregroundStyle(.secondary)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(10)
                        .background(Color.blue.opacity(0.08), in: RoundedRectangle(cornerRadius: ApprovalMetrics.rowRadius))
                        .padding(.leading, titleInset)
                }
                if record.citesFiles == true {
                    Button {
                        PlatformHaptics.tap()
                        openFiles(EvidenceFilesTarget(taskID: record.taskId, revision: record.evidenceRevision, citations: []))
                    } label: {
                        HStack(spacing: 6) {
                            Text(EvidenceFiles.Words(l10n).title).font(.orbitLabel).foregroundStyle(Color.accentColor)
                            Spacer(minLength: 0)
                            Image(systemName: "chevron.right").font(.orbitMeta).foregroundStyle(.secondary)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .padding(.leading, titleInset)
                }
            }
        }
    }
}
#endif

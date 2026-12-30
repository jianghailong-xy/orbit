import SwiftUI
import OrbitKit

// A task's completion evidence as the task page shows it (docs/mocks/task-evidence-card): what the work came to and
// what is not proven, with everything it cites one press away in Details. Web's `TaskEvidence.tsx`.

/// What the card says after its decision: the outcome, any check that failed, what is not proven, and the way to the rest.
struct TaskEvidenceBody: View {
    @Environment(\.l10n) private var l10n
    let row: TaskEvidenceRevision
    /// Opens `TaskEvidenceDetails`. The page presents it: a sheet on a List row goes when the row scrolls out.
    let showDetails: () -> Void
    @State private var allGaps = false

    var body: some View {
        let summary = TaskDetailLogic.evidenceSummary(row)
        let gaps = row.evidence?.gaps ?? []
        let counts = TaskDetailLogic.evidenceCounts(row, l10n: l10n)
        VStack(alignment: .leading, spacing: 8) {
            if !summary.isEmpty {
                Text(summary).font(.orbitSubtext).lineLimit(6).fixedSize(horizontal: false, vertical: true)
            }
            TaskEvidenceChecks(row: row) { $0.succeeded == false }
            if !gaps.isEmpty {
                Divider()
                HStack(spacing: 5) {
                    Text(l10n.taskDetail.notProven).fontWeight(.semibold)
                    Text(String(gaps.count)).foregroundStyle(.secondary)
                }
                .font(.orbitLabel)
                ForEach(Array(gaps.prefix(allGaps ? gaps.count : TaskDetailLogic.evidenceGapsShown).enumerated()), id: \.offset) { _, gap in
                    TaskEvidenceGap(text: gap, lines: allGaps ? nil : 2)
                }
                if TaskDetailLogic.evidenceGapsFold(gaps) {
                    Button { allGaps.toggle() } label: {
                        Text(allGaps ? l10n.taskDetail.showLess
                             : gaps.count > TaskDetailLogic.evidenceGapsShown ? l10n.taskDetail.showAll(gaps.count) : l10n.taskDetail.showMore)
                            .font(.orbitLabel.weight(.semibold))
                            .foregroundStyle(.tint)
                            .padding(.vertical, 12)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless)
                    .padding(.vertical, -10)
                }
            }
            Divider()
            Button(action: showDetails) {
                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(l10n.taskDetail.evidenceDetails).font(.orbitSubtext.weight(.semibold)).foregroundStyle(.primary)
                        if !counts.isEmpty { Text(counts).font(.orbitLabel).foregroundStyle(.secondary) }
                    }
                    Spacer(minLength: 8)
                    Image(systemName: "chevron.right").font(.orbitLabel).foregroundStyle(.tertiary)
                }
                .padding(.vertical, 4)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
    }
}

private struct TaskEvidenceGap: View {
    let text: String
    var lines: Int?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 7) {
            Text("•")
            Text(text).lineLimit(lines).fixedSize(horizontal: false, vertical: true)
        }
        .font(.orbitLabel)
        .foregroundStyle(.secondary)
    }
}

/// The checks `kept` takes, one a line.
private struct TaskEvidenceChecks: View {
    @Environment(\.l10n) private var l10n
    let row: TaskEvidenceRevision
    let kept: (TaskEvidenceRevision.Check) -> Bool

    var body: some View {
        ForEach(TaskDetailLogic.evidenceChecks(row, where: kept), id: \.index) { index, check in
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                Text(check.succeeded == false ? "✕" : check.succeeded == true ? "✓" : "•")
                    .font(.orbitSubtext.weight(.bold))
                    .foregroundStyle(check.succeeded == false ? Color.red : check.succeeded == true ? Color.green : Color.secondary)
                    .frame(width: 14)
                Text(TaskDetailLogic.evidenceCheckText(row, at: index, l10n: l10n))
                    .font(check.kind == "TOOL_CALL" ? .orbitMono : .orbitSubtext)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
        }
    }
}

/// Everything one version submitted, whole.
struct TaskEvidenceDetails: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let taskID: String
    let row: TaskEvidenceRevision
    /// The conversation of the run that submitted it: its files are read, saved and pinned through it.
    @State private var console: ConsoleModel?
    @State private var files: EvidenceFilesTarget?

    private func has(_ kinds: String...) -> Bool {
        row.evidence?.checks.contains { kinds.contains($0.kind) } ?? false
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Text(TaskDetailLogic.evidenceMeta(row, when: { $0.flatMap { RelativeTime.format($0) }.map(l10n.agoWords) ?? "" }, l10n: l10n, reader: model.teamReader))
                        .font(.orbitLabel).foregroundStyle(.secondary)
                }
                if let note = row.decision?.note, !note.isEmpty {
                    Section(l10n.taskDetail.evidenceNoteTitle) { whole(note) }
                }
                if let claim = row.evidence?.claim, !claim.isEmpty {
                    Section(l10n.taskDetail.evidenceClaimTitle) { whole(claim) }
                }
                if let gaps = row.evidence?.gaps, !gaps.isEmpty {
                    Section(l10n.taskDetail.notProven) {
                        // Not `\.offset` alone: the checks below are numbered too, and the Mac's List draws one row for two of one id.
                        ForEach(Array(gaps.enumerated()), id: \.offset.description) { _, gap in TaskEvidenceGap(text: gap).textSelection(.enabled) }
                    }
                }
                if has("FILE") {
                    Section(l10n.taskDetail.evidenceFilesTitle) {
                        if let console {
                            EvidenceFilesArea(console: console, taskID: taskID, revision: row.revision, citations: row.citations)
                        } else {
                            TaskEvidenceChecks(row: row) { $0.kind == "FILE" }
                        }
                    }
                }
                if has("COMMIT", "ARTIFACT") {
                    Section(l10n.taskDetail.evidenceCommitsTitle) { TaskEvidenceChecks(row: row) { ["COMMIT", "ARTIFACT"].contains($0.kind) } }
                }
                if has("TOOL_CALL") {
                    Section(l10n.taskDetail.evidenceRunsTitle) { TaskEvidenceChecks(row: row) { $0.kind == "TOOL_CALL" } }
                }
            }
            .navigationTitle(l10n.taskDetail.evidenceHeading)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar { ApprovalReviewCloseButton { dismiss() } }
        }
        .task {
            if has("FILE"), let session = row.sourceSessionId { console = model.consoleRegistry?.model(for: session) }
        }
        .environment(\.openEvidenceFiles, EquatableAction(id: "task-evidence") { files = $0 })
        .sheet(item: $files) { target in
            if let console { EvidenceFilesPage(console: console, target: target) }
        }
        #if os(macOS)
        .frame(minWidth: 520, minHeight: 560)
        #endif
    }

    private func whole(_ text: String) -> some View {
        Text(text.trimmingCharacters(in: .whitespacesAndNewlines))
            .font(.orbitSubtext)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)
    }
}

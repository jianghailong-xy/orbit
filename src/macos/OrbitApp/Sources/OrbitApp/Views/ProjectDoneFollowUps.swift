import SwiftUI
import OrbitKit

// MARK: - The done card's follow-ups

/// What the done card's follow-ups press, handed in by whoever draws the card — the project page
/// (`ProjectDetailModel`) or the coordinator conversation (`ConsoleModel`). A press left nil is not
/// drawn. Every write answers nil when it went through, or the sentence to show.
struct ProjectDoneFollowUpActions {
    /// Open, on a task holding an unmet criterion.
    var openTask: ((String) -> Void)? = nil
    /// Move to a follow-up… — the owner's alone.
    var move: ((_ criterionKey: String, _ body: MoveCriterionBody) async -> String?)? = nil
    /// The open projects a criterion can move to.
    var openProjects: (() async -> [ProjectSummary])? = nil
    /// The Confirm sheet's press, and the screenshot it is given with.
    var confirm: ((_ criterionID: String, _ body: ConfirmCriterionBody) async -> String?)? = nil
    var upload: ((_ data: Data, _ filename: String, _ mimeType: String) async throws -> String)? = nil
}

/// What the done check found, grouped the way the decided board ③ draws it: what stands in the way
/// — each unmet criterion naming its open tasks with Open, and Move to a follow-up…; then the other
/// refusals — and apart from it what Orbit cannot prove about where work landed.
struct DoneFindingsView: View {
    @Environment(\.l10n) private var l10n
    private var done: ProjectDone.Words { ProjectDone.Words(l10n) }
    private static let followUpRowSurface = Color(light: .white, dark: Color.black.opacity(0.25))
    let subject: ProjectDoneSubject
    let findings: [ProjectDoneFinding]
    var openTask: ((String) -> Void)? = nil
    var onMove: ((ProjectDoneFinding) -> Void)? = nil
    var onAskCoordinatorToLand: (() -> Void)? = nil
    var landBusy = false

    var body: some View {
        let grouped = ProjectDone.Findings(findings)
        VStack(alignment: .leading, spacing: 8) {
            if let heading = grouped.blockingHeading {
                VStack(alignment: .leading, spacing: 8) {
                    Text(heading).bold()
                    ForEach(Array(grouped.unmet.enumerated()), id: \.offset) { _, finding in
                        unmetRow(finding)
                    }
                    ForEach(Array(grouped.otherRefusals.enumerated()), id: \.offset) { _, finding in
                        Text(finding.line(main: subject.main, l10n: l10n))
                    }
                }
                .font(.orbitLabel)
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.red.opacity(0.07), in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.red.opacity(0.3)))
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("done-blockers")
            }
            if let heading = grouped.warningsHeading {
                VStack(alignment: .leading, spacing: 6) {
                    Text(heading).bold()
                    ForEach(Array(grouped.summarizedWarningLines(main: subject.main, l10n: l10n).enumerated()), id: \.offset) { _, line in
                        Text(line).fixedSize(horizontal: false, vertical: true)
                    }
                    if grouped.hasOnProjectBranchWarnings {
                        Text(ProjectDone.Words(l10n).checkOnProjectBranchNoMerge)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if grouped.hasOnProjectBranchWarnings, let onAskCoordinatorToLand {
                        Button(action: onAskCoordinatorToLand) {
                            HStack(spacing: 8) {
                                Text(done.landOnMain(subject.main))
                                    .foregroundStyle(.primary)
                                    .fixedSize(horizontal: false, vertical: true)
                                Spacer(minLength: 4)
                                Text("\(done.askCoordinatorLand) ›")
                                    .font(.orbitLabel.weight(.semibold))
                                    .foregroundStyle(Color.accentColor)
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 8)
                            .background(Self.followUpRowSurface, in: RoundedRectangle(cornerRadius: 8))
                            .overlay(RoundedRectangle(cornerRadius: 8).stroke(Color.orange.opacity(0.35)))
                        }
                        .buttonStyle(.plain)
                        .disabled(landBusy)
                        .accessibilityIdentifier("done-ask-coordinator-land")
                    }
                }
                .font(.orbitLabel)
                .foregroundStyle(ProjectPalette.warningInk)
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.orange.opacity(0.09), in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color.orange.opacity(0.35)))
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("done-findings")
            }
            Text(grouped.explanation(l10n))
                .font(.orbitLabel).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func unmetRow(_ finding: ProjectDoneFinding) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text("\(finding.criterion?.ordinal ?? 0)").monospacedDigit().foregroundStyle(.secondary)
                Text(finding.line(main: subject.main,
                                  confirmation: ProjectDone.confirmationMode(finding, subject: subject), l10n: l10n))
                    .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(finding.tasks, id: \.taskId) { task in
                HStack(alignment: .center, spacing: 8) {
                    Circle().fill(Color.orange).frame(width: 6, height: 6)
                    Text(task.title.isEmpty ? task.taskId : task.title)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 4)
                    if let openTask {
                        Button(done.cardOpen) { openTask(task.taskId) }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                            .accessibilityIdentifier("done-open-\(task.taskId)")
                    }
                }
                .padding(8)
                .background(Self.followUpRowSurface, in: RoundedRectangle(cornerRadius: 8))
            }
            if let onMove, let ordinal = finding.criterion?.ordinal {
                HStack(alignment: .center, spacing: 8) {
                    Button(done.moveToFollowUp) { onMove(finding) }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .accessibilityIdentifier("done-move-\(ordinal)")
                    Text(ProjectDone.moveHint(ordinal, l10n: l10n))
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }
}

/// Board 02 G: the criteria this project moved out — "Criterion 4 moved to <project> by you · <when>".
struct MovedOutLines: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app: AppModel?
    private var done: ProjectDone.Words { ProjectDone.Words(l10n) }
    let movedOut: [CriterionMovedOut]
    var openProject: ((String) -> Void)? = nil

    var body: some View {
        ForEach(movedOut) { moved in
            // One sentence that wraps as one, the destination's name in the link colour.
            let line = Text("\(ProjectDone.movedOutLead(moved, l10n: l10n)) ").foregroundColor(.secondary)
                + Text(moved.toProjectTitle).foregroundColor(.accentColor)
                + Text(" \(ProjectDone.movedByLine(moved.movedAt, l10n: l10n, movedByUserId: moved.movedByUserId, reader: app?.teamReader))").foregroundColor(.secondary)
            Group {
                if let openProject {
                    Button { openProject(moved.toProjectId) } label: { line.multilineTextAlignment(.leading) }
                        .buttonStyle(.plain)
                } else {
                    line
                }
            }
            .font(.orbitLabel)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("moved-out-\(moved.ordinal ?? 0)")
        }
    }
}

// MARK: - Move to a follow-up…

/// The criterion the done card offers to move, and what the sheet needs to say about the rest.
struct MoveCriterionSubject: Identifiable {
    let projectTitle: String
    let criterionKey: String
    let ordinal: Int
    let text: String
    let openTasks: [ProjectDoneFinding.Task]
    let keeps: Int
    let keepsAllMet: Bool
    let currentProjectID: String?

    var id: String { criterionKey }

    init(subject: ProjectDoneSubject, finding: ProjectDoneFinding) {
        let key = finding.criterion?.key ?? ""
        let item = subject.criterion(key)
        let others = (subject.derivedDone?.criteria ?? []).filter { $0.definitionId != item?.id }
        projectTitle = subject.title
        criterionKey = key
        ordinal = finding.criterion?.ordinal ?? item?.ordinal ?? 0
        text = finding.criterion?.text.isEmpty == false ? finding.criterion!.text : (item?.text ?? "")
        openTasks = finding.tasks
        keeps = others.count
        keepsAllMet = others.allSatisfy(\.satisfied)
        currentProjectID = subject.projectID
    }
}

/// "Move to a follow-up…" (board 02 ②–④): one sheet, two steps. The first says what moves, what
/// stays and where to; the second says what each project becomes, and its press is the move.
struct MoveCriterionSheet: View {
    @Environment(\.l10n) private var l10n
    private var done: ProjectDone.Words { ProjectDone.Words(l10n) }
    let subject: MoveCriterionSubject
    let move: (_ criterionKey: String, _ body: MoveCriterionBody) async -> String?
    var openProjects: (() async -> [ProjectSummary])? = nil
    @Environment(\.dismiss) private var dismiss
    @State private var confirming = false
    @State private var newProject = true
    @State private var title = ""
    @State private var search = ""
    @State private var picked: ProjectSummary?
    @State private var projects: [ProjectSummary] = []
    @State private var moving = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                if confirming { confirmStep } else { pickStep }
            }
            .formStyle(.grouped)
            .navigationTitle(done.moveTitle)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if confirming {
                        Button(done.moveBack) { confirming = false }.disabled(moving)
                    } else {
                        Button(done.moveCancel) { dismiss() }
                    }
                }
                if !confirming {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(done.moveNext) { confirming = true }
                            .disabled(!ready)
                            .accessibilityIdentifier("move-next")
                    }
                }
            }
        }
        .onAppear { if title.isEmpty { title = ProjectDone.moveFollowUpTitle(subject.projectTitle, l10n: l10n) } }
        .task {
            let all = await openProjects?() ?? []
            projects = all.filter { $0.status == .open && $0.id != subject.currentProjectID }
        }
        #if os(macOS)
        .frame(minWidth: 460, minHeight: 520)
        #endif
    }

    private var ready: Bool {
        newProject ? !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty : picked != nil
    }

    private var destination: String {
        newProject ? title.trimmingCharacters(in: .whitespacesAndNewlines) : (picked?.title ?? "")
    }

    @ViewBuilder
    private var pickStep: some View {
        Section(done.moveMoves) {
            HStack(alignment: .top, spacing: 8) {
                Text("\(subject.ordinal)").monospacedDigit().bold()
                Text(subject.text).fixedSize(horizontal: false, vertical: true)
            }
            if !subject.openTasks.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text(ProjectDone.moveTasksPhrase(subject.openTasks.count, l10n: l10n)).foregroundStyle(.secondary)
                    ForEach(subject.openTasks, id: \.taskId) { task in
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Circle().fill(Color.orange).frame(width: 6, height: 6)
                            Text(task.title.isEmpty ? task.taskId : task.title)
                        }
                    }
                }
                .font(.orbitLabel)
            }
        }
        Section {
            Text("\(done.moveStays) \(ProjectDone.moveKeepsLine(subject.keeps, allMet: subject.keepsAllMet, l10n: l10n))")
                .font(.orbitLabel).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        Section(done.moveTo) {
            Picker(done.moveTo, selection: $newProject) {
                Text(done.moveNewProject).tag(true)
                Text(done.moveExistingProject).tag(false)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            if newProject {
                TextField(done.moveNewProject, text: $title, axis: .vertical)
                Text(done.moveNewHint)
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                TextField(done.moveSearch, text: $search)
                let shown = projects.filter {
                    search.isEmpty || $0.title.localizedCaseInsensitiveContains(search.trimmingCharacters(in: .whitespaces))
                }
                ForEach(shown) { row in
                    Button {
                        picked = row
                    } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(row.title).foregroundStyle(.primary)
                                Text(ProjectDone.moveProjectTasks(row.taskCount, l10n: l10n))
                                    .font(.orbitLabel).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if picked?.id == row.id { Image(systemName: "checkmark").foregroundStyle(Color.accentColor) }
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
                Text(projects.isEmpty ? done.moveNoOpenProjects : done.moveOpenOnly)
                    .font(.orbitLabel).foregroundStyle(.secondary)
            }
        }
    }

    @ViewBuilder
    private var confirmStep: some View {
        Section {
            Text(ProjectDone.moveConfirmTitle(subject.ordinal, project: destination, l10n: l10n))
                .font(.orbitProse.weight(.semibold))
                .fixedSize(horizontal: false, vertical: true)
            Text(ProjectDone.moveKeepsLine(subject.keeps, allMet: subject.keepsAllMet, confirming: true, l10n: l10n))
                .fixedSize(horizontal: false, vertical: true)
            Text(ProjectDone.moveConfirmDestination(destination, ordinal: subject.ordinal,
                                                    openTasks: subject.openTasks.count, newProject: newProject, l10n: l10n))
                .fixedSize(horizontal: false, vertical: true)
            Text(done.moveConfirmRecord)
                .font(.orbitLabel).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        Section {
            Button {
                Task { await press() }
            } label: {
                Text(ProjectDone.moveConfirmAction(subject.ordinal, l10n: l10n)).frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .disabled(moving)
            .accessibilityIdentifier("move-confirm")
            if let error {
                Text("\(done.moveNotMoved) — \(error)").font(.orbitLabel).foregroundStyle(.red)
            }
        }
    }

    private func press() async {
        guard !moving else { return }
        moving = true
        defer { moving = false }
        let body: MoveCriterionBody = newProject
            ? .new(title: destination, goal: ProjectDone.moveFollowUpGoal(subject.projectTitle, ordinal: subject.ordinal, l10n: l10n))
            : .existing(picked?.id ?? "")
        if let refused = await move(subject.criterionKey, body) {
            error = refused
        } else {
            dismiss()
        }
    }
}

// MARK: - the Confirm sheet

/// The criterion a Confirm sheet confirms.
struct ConfirmCriterionSubject: Identifiable {
    let criterionID: String
    let ordinal: Int
    let text: String
    let verificationMethod: String?
    let revision: Int?

    var id: String { criterionID }
}

/// The Confirm sheet (board 03 ④): the criterion and how it is checked on top, then the optional
/// "What did you check?" and one optional screenshot. The server keeps who and when.
struct ConfirmCriterionSheet: View {
    @Environment(\.l10n) private var l10n
    private var done: ProjectDone.Words { ProjectDone.Words(l10n) }
    let subject: ConfirmCriterionSubject
    let confirm: (_ criterionID: String, _ body: ConfirmCriterionBody) async -> String?
    var upload: ((_ data: Data, _ filename: String, _ mimeType: String) async throws -> String)? = nil
    @Environment(\.dismiss) private var dismiss
    @State private var note = ""
    @State private var pickingPhoto = false
    @State private var shotID: String?
    @State private var uploading = false
    @State private var shotError: String?
    @State private var sending = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(subject.text).fixedSize(horizontal: false, vertical: true)
                        if let method = subject.verificationMethod, !method.isEmpty {
                            Text("\(done.confirmSheetHowChecked) \(method)")
                                .font(.orbitLabel).foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                Section {
                    TextField(done.confirmSheetPlaceholder, text: $note, axis: .vertical)
                        .lineLimit(3...6)
                        .accessibilityIdentifier("confirm-note")
                } header: {
                    Text("\(done.confirmSheetWhatChecked) · \(done.confirmSheetOptional)")
                }
                if upload != nil {
                    Section {
                        if shotID != nil {
                            HStack {
                                Label(done.confirmSheetScreenshot, systemImage: "photo")
                                Spacer()
                                Button(done.confirmSheetRemove) { shotID = nil }
                                    .linkButtonStyle()
                            }
                        } else {
                            Button { pickingPhoto = true } label: {
                                Label(uploading ? done.confirmSheetUploading : done.confirmSheetAttach,
                                      systemImage: "plus")
                            }
                            .disabled(uploading || sending)
                        }
                        if let shotError {
                            Text("\(done.confirmSheetNotUploaded) — \(shotError)")
                                .font(.orbitLabel).foregroundStyle(.red)
                        }
                    } header: {
                        Text("\(done.confirmSheetScreenshot) · \(done.confirmSheetOptional)")
                    } footer: {
                        Text(done.confirmSheetFootnote)
                    }
                } else {
                    Section { } footer: { Text(done.confirmSheetFootnote) }
                }
                if let error {
                    Text("\(done.confirmSheetNotRecorded) — \(error)").font(.orbitLabel).foregroundStyle(.red)
                }
            }
            .formStyle(.grouped)
            .navigationTitle(ProjectDone.confirmSheetTitle(subject.ordinal, l10n: l10n))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(done.confirmSheetCancel) { dismiss() }.disabled(sending)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(done.confirmSheetConfirm) { Task { await press() } }
                        .disabled(sending || uploading)
                        .accessibilityIdentifier("confirm-press")
                }
            }
            .orbitPhotoPicker(isPresented: $pickingPhoto) { items in
                guard let item = items.first, let upload else { return }
                Task { await take(item, upload) }
            }
        }
        #if os(macOS)
        .frame(minWidth: 440, minHeight: 420)
        #endif
    }

    private func take(_ item: PickedMedia,
                      _ upload: (Data, String, String) async throws -> String) async {
        uploading = true
        defer { uploading = false }
        do {
            shotID = try await upload(try await item.data(), "screenshot.png", "image/png")
            shotError = nil
        } catch {
            shotError = APIClient.failureReason(error)
        }
    }

    private func press() async {
        guard !sending else { return }
        sending = true
        defer { sending = false }
        let body = ConfirmCriterionBody(note: note, revision: subject.revision, attachmentIds: shotID.map { [$0] })
        if let refused = await confirm(subject.criterionID, body) {
            error = refused
        } else {
            dismiss()
        }
    }
}

import SwiftUI
import OrbitKit

// The pieces of the task page that are not the page itself: the bar's title once the header has
// scrolled away, the three sheets its rows open (Start at, Acceptance, Follow task), the dependency
// graph, an input's thumbnail and long text that folds. Every word comes from `TaskDetailCopy`.

#if os(iOS)
/// The bar's title once the page's own header has scrolled away — the session and project pages'
/// shape: the name over a status line, centred, cut short rather than wrapped.
struct TaskNavTitle: View {
    @Environment(\.l10n) private var l10n
    let task: TaskItem

    var body: some View {
        VStack(spacing: 1) {
            Text(task.title)
                .font(.headline)
                .lineLimit(1)
                .truncationMode(.tail)
            Text([TaskListLogic.pill(task, l10n: l10n).label, task.assignee?.name].compactMap { $0 }.joined(separator: " · "))
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
        .frame(maxWidth: 240)
        .clipped()
    }
}
#endif

/// A description or a comment: drawn whole when it is short, folded with `Show more` when it is not.
/// Whether it folds is decided from the text (`TaskDetailLogic.folds`), never from a measured height.
struct FoldableMarkdown: View {
    @Environment(\.l10n) private var l10n
    let source: String
    let foldedHeight: CGFloat
    @State private var open = false

    var body: some View {
        let folds = TaskDetailLogic.folds(source)
        let folded = folds && !open
        VStack(alignment: .leading, spacing: 6) {
            MarkdownView(source: source)
                .font(.orbitProse)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .frame(maxHeight: folded ? foldedHeight : nil, alignment: .top)
                .clipped()
                .mask {
                    if folded {
                        LinearGradient(stops: [.init(color: .black, location: 0), .init(color: .black, location: 0.72),
                                               .init(color: .clear, location: 1)],
                                       startPoint: .top, endPoint: .bottom)
                    } else {
                        Rectangle()
                    }
                }
            if folds {
                Button(open ? l10n.taskDetail.showLess : l10n.taskDetail.showMore) {
                    withAnimation(.easeOut(duration: 0.2)) { open.toggle() }
                }
                .font(.orbitSubtext.weight(.semibold))
                .buttonStyle(.borderless)
            }
        }
    }
}

/// The dependency component drawn with the project graph's layout and marks, scaled to the row's
/// width, the task being read outlined. Tapping another task opens it.
struct TaskDependencyGraphView: View {
    let graph: TaskDependencyGraph
    let onOpenTask: (String) -> Void

    @State private var width: CGFloat = 0

    private static let maxInlineHeight: CGFloat = 420
    private static let minInlineScale: CGFloat = 0.5

    var body: some View {
        let drawn = TaskDetailLogic.graphMarks(graph)
        VStack(spacing: 0) {
            if width > 0 {
                let layout = ProjectGraph.layout(marks: drawn.marks, edges: drawn.edges, availableWidth: Double(width))
                ProjectGraphInlineViewport(layout: layout, edges: drawn.edges, availableWidth: width,
                                           maxHeight: Self.maxInlineHeight, minScale: Self.minInlineScale,
                                           onOpenMark: { mark in
                                               guard mark.id != graph.focusTaskId else { return }
                                               onOpenTask(mark.taskId ?? mark.id)
                                           }, focusID: graph.focusTaskId)
            }
        }
        .frame(maxWidth: .infinity)
        .onGeometryChange(for: CGFloat.self) { $0.size.width.rounded(.down) } action: { width = $0 }
    }
}

/// An input's picture when it is one, its kind otherwise.
struct TaskInputThumbnail: View {
    @Environment(AppModel.self) private var model: AppModel?
    @Environment(AttachmentImageStore.self) private var envStore: AttachmentImageStore?
    let input: TaskInput

    private var store: AttachmentImageStore? { envStore ?? model?.consoleRegistry?.attachments }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 7, style: .continuous)
        Group {
            if input.isImage, let image = store?.image(for: input.id) {
                Image(platformImage: image).resizable().scaledToFill()
            } else {
                Image(systemName: input.isImage ? "photo" : "doc")
                    .font(.orbitGlyph)
                    .foregroundStyle(.secondary)
            }
        }
        .frame(width: 36, height: 36)
        .background(Color.secondary.opacity(0.1), in: shape)
        .clipShape(shape)
        .loadsAttachmentImage(input.id, from: input.isImage ? store : nil)
    }
}

/// `Start at`: the one time the task starts by itself. Saved explicitly — a wheel scrolled through
/// past times must not schedule each of them on the way.
struct TaskScheduleSheet: View {
    @Environment(\.l10n) private var l10n
    @Environment(\.dismiss) private var dismiss
    let task: TaskItem
    /// True when the write went through; the page says so.
    let onSave: (Date) async -> Bool
    let onCancelSchedule: () async -> Bool

    @State private var date: Date
    @State private var saving = false

    init(task: TaskItem, onSave: @escaping (Date) async -> Bool, onCancelSchedule: @escaping () async -> Bool) {
        self.task = task
        self.onSave = onSave
        self.onCancelSchedule = onCancelSchedule
        let stored = task.runAt.flatMap { RelativeTime.parse($0) }
        _date = State(initialValue: stored ?? Self.nextHour())
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    DatePicker(l10n.taskDetail.startAtLabel, selection: $date, in: Date()...,
                               displayedComponents: [.date, .hourAndMinute])
                        .datePickerStyle(.graphical)
                } footer: {
                    Text(TaskDetailLogic.scheduleHint(task.runAt, l10n: l10n))
                }
                if task.runAt != nil {
                    Section {
                        Button(l10n.taskDetail.cancelSchedule, role: .destructive) { cancelSchedule() }
                            .disabled(saving)
                    }
                }
            }
            .formStyle(.grouped)
            .navigationTitle(l10n.taskDetail.startAtLabel)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(l10n.taskDetail.cancel) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(l10n.taskDetail.saveSchedule) { save() }
                        .disabled(saving)
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 560)
        #endif
    }

    private func save() {
        saving = true
        Task {
            if await onSave(date) { dismiss() } else { saving = false }
        }
    }

    private func cancelSchedule() {
        saving = true
        Task {
            if await onCancelSchedule() { dismiss() } else { saving = false }
        }
    }

    private static func nextHour() -> Date {
        let calendar = Calendar.current
        let now = Date()
        let hour = calendar.dateInterval(of: .hour, for: now)?.start ?? now
        return calendar.date(byAdding: .hour, value: 1, to: hour) ?? now.addingTimeInterval(3_600)
    }
}

/// The acceptance block's editor: the criteria, and the command with the exit code that counts as
/// done — saved together or not at all (`TaskAcceptanceDraft`).
struct TaskAcceptanceSheet: View {
    @Environment(\.l10n) private var l10n
    @Environment(\.dismiss) private var dismiss
    let current: TaskAcceptanceDraft
    let onSave: (UpdateTaskRequest) async -> Bool

    @State private var draft: TaskAcceptanceDraft
    @State private var saving = false

    init(current: TaskAcceptanceDraft, onSave: @escaping (UpdateTaskRequest) async -> Bool) {
        self.current = current
        self.onSave = onSave
        _draft = State(initialValue: current)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(l10n.taskDetail.acceptanceCriteriaPlaceholder, text: $draft.criteria, axis: .vertical)
                        .lineLimit(3...10)
                } header: {
                    Text(l10n.taskDetail.acceptanceCriteriaLabel)
                }
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(l10n.taskDetail.acceptanceCommandLabel)
                            .font(.orbitLabel)
                            .foregroundStyle(.secondary)
                        TextField(l10n.taskDetail.acceptanceCommandPlaceholder, text: $draft.command)
                            .font(.orbitMono)
                            .autocorrectionDisabled()
                            #if os(iOS)
                            .textInputAutocapitalization(.never)
                            #endif
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        Text(l10n.taskDetail.doneWhenItExits)
                            .font(.orbitLabel)
                            .foregroundStyle(.secondary)
                        TextField("0", text: $draft.exitCode)
                            .font(.orbitMono)
                            #if os(iOS)
                            .keyboardType(.numbersAndPunctuation)
                            #endif
                    }
                } header: {
                    Text(l10n.taskDetail.automaticJudgementLabel)
                } footer: {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(l10n.taskDetail.acceptanceAutomaticHint)
                        if let problem = draft.problem(l10n: l10n) {
                            Text(problem).foregroundStyle(.red)
                        }
                    }
                }
            }
            .formStyle(.grouped)
            .navigationTitle(l10n.taskDetail.acceptanceHeading)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(l10n.taskDetail.cancel) { dismiss() }
                        .disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(l10n.taskDetail.saveAcceptance) { save() }
                        .disabled(saving || !draft.canSave(over: current))
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 460, minHeight: 520)
        #endif
    }

    private func save() {
        saving = true
        let request = draft.patch(over: current)
        Task {
            if await onSave(request) { dismiss() } else { saving = false }
        }
    }
}

/// Follow task: wait for a condition on this task, then notify you — until a deadline. The web's
/// Follow dialog over one task target; resuming a session is the browser's alone for now.
struct TaskFollowSheet: View {
    @Environment(\.l10n) private var l10n
    @Environment(\.dismiss) private var dismiss
    let task: TaskItem
    let store: WatchesModel
    let onFollowed: (Watch) -> Void

    @State private var condition: WatchPredicate = TaskDetailLogic.followConditions.first ?? .all(.taskTerminal)
    @State private var ttlSeconds = TaskDetailLogic.defaultFollowDeadline
    @State private var saving = false
    @State private var errorText: String?
    /// One key per sheet: a retried Follow returns the watch the first press made.
    @State private var idempotencyKey = UUID().uuidString.lowercased()

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text(task.title).lineLimit(3)
                } header: {
                    Text(l10n.taskDetail.watchingLabel)
                }
                Section {
                    Picker(l10n.taskDetail.waitUntilTheTask, selection: $condition) {
                        ForEach(TaskDetailLogic.followConditions, id: \.self) { predicate in
                            Text(WatchProjection.condition(predicate, targetCount: 1, l10n: l10n)).tag(predicate)
                        }
                    }
                    .pickerStyle(.inline)
                    .labelsHidden()
                } header: {
                    Text(l10n.taskDetail.waitUntilTheTask)
                }
                Section {
                    Label(l10n.taskDetail.notifyMe, systemImage: "bell")
                } header: {
                    Text(l10n.taskDetail.thenLabel)
                }
                Section {
                    Picker(l10n.taskDetail.stopWatchingAfter, selection: $ttlSeconds) {
                        ForEach(TaskDetailLogic.followDeadlines, id: \.self) { seconds in
                            Text(WatchEditing.deadlineTitle(seconds, l10n: l10n)).tag(seconds)
                        }
                    }
                } footer: {
                    Text(l10n.taskDetail.followDeadlineHint)
                }
                if let errorText {
                    Section {
                        Text(errorText).foregroundStyle(.red)
                    }
                }
            }
            .formStyle(.grouped)
            .navigationTitle(l10n.taskDetail.followTask)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(l10n.taskDetail.cancel) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(l10n.taskDetail.follow) { follow() }
                        .disabled(saving)
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 460, minHeight: 520)
        #endif
    }

    private func follow() {
        saving = true
        errorText = nil
        let request = CreateWatchRequest(taskID: task.id, predicate: condition, ttlSeconds: ttlSeconds,
                                         idempotencyKey: idempotencyKey)
        Task {
            let result = await store.create(request)
            if let watch = result.watch {
                onFollowed(watch)
                dismiss()
            } else {
                errorText = result.failure
                saving = false
            }
        }
    }
}

/// The Why of one routed run (docs/model-routing-design.md §9): what smart selection picked for it
/// — or would have — the decision's reasons as the router wrote them, and its policy and time.
struct TaskRouteWhy: Identifiable, Equatable {
    /// The run's session id.
    let id: String
    let title: String
    let reasons: [String]
    let footer: String
}

/// The web panel's `tdp-route-why` block, as a sheet: a phone has no room to open it under the row.
struct TaskRouteWhySheet: View {
    @Environment(\.l10n) private var l10n
    @Environment(\.dismiss) private var dismiss
    let why: TaskRouteWhy

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(Array(why.reasons.enumerated()), id: \.offset) { index, reason in
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Text("\(index + 1)")
                                .font(.orbitLabel.weight(.semibold))
                                .foregroundStyle(Color.accentColor)
                            Text(reason)
                                .fixedSize(horizontal: false, vertical: true)
                                .textSelection(.enabled)
                        }
                    }
                } header: {
                    // A Mac sheet draws no navigation title: the pick is said here instead.
                    #if os(macOS)
                    Text(why.title).font(.headline).textCase(nil)
                    #endif
                } footer: {
                    Text(why.footer)
                }
            }
            .navigationTitle(why.title)
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button(l10n.t(OrbitL10n.Common.done)) { dismiss() }
                }
            }
        }
        #if os(iOS)
        .presentationDetents([.medium, .large])
        #else
        .frame(minWidth: 420, minHeight: 320)
        #endif
    }
}

extension View {
    /// Preview a task's image inputs: on iOS the shared full-screen `ImagePagerView` with zoom
    /// transition; on macOS a dark sheet over the same `AttachmentImageStore`.
    @ViewBuilder
    func taskInputImagePreview(_ target: Binding<ImagePreviewTarget?>, inputs: [TaskInput],
                               ns: Namespace.ID, store: AttachmentImageStore?) -> some View {
        #if os(iOS)
        self.imagePreview(target,
                          images: inputs.map { .attachment(id: $0.id, attachmentID: $0.id) },
                          ns: ns, store: store)
        #else
        self.sheet(item: target) { item in
            TaskInputImageSheet(inputs: inputs, startIndex: item.index, store: store)
        }
        #endif
    }
}

#if os(macOS)
/// Full-size preview for a task's image inputs on macOS (iOS uses `ImagePagerView`).
struct TaskInputImageSheet: View {
    @Environment(\.l10n) private var l10n
    let inputs: [TaskInput]
    let store: AttachmentImageStore?
    @Environment(\.dismiss) private var dismiss
    @State private var index: Int

    init(inputs: [TaskInput], startIndex: Int, store: AttachmentImageStore?) {
        self.inputs = inputs
        self.store = store
        let clamped = inputs.isEmpty ? 0 : min(max(0, startIndex), inputs.count - 1)
        _index = State(initialValue: clamped)
    }

    private var current: TaskInput? {
        inputs.indices.contains(index) ? inputs[index] : nil
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Button(l10n.t(OrbitL10n.Common.done)) { dismiss() }
                    .buttonStyle(.plain)
                    .font(.orbitProse)
                    .foregroundStyle(Color.accentColor)
                    .keyboardShortcut(.cancelAction)
                Spacer(minLength: 0)
                if let current {
                    Text(current.fileName ?? current.mimeType)
                        .font(.orbitProse.weight(.semibold))
                        .foregroundStyle(.white)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                Spacer(minLength: 0)
                if inputs.count > 1 {
                    Text("\(index + 1) / \(inputs.count)")
                        .font(.orbitLabel).monospacedDigit()
                        .foregroundStyle(.white.opacity(0.75))
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)

            ZStack {
                if let current, let store {
                    Group {
                        if let image = store.image(for: current.id) {
                            Image(platformImage: image).resizable().scaledToFit()
                        } else if let expired = store.expiry(current.id) {
                            Text(EvidenceFiles.expiredLine(expired.expiredAt, l10n: l10n))
                                .font(.orbitProse).foregroundStyle(.white.opacity(0.6))
                        } else if store.isNotImage(current.id) {
                            Image(systemName: "photo").font(.orbitHeroGlyph).foregroundStyle(.white.opacity(0.4))
                        } else {
                            ProgressView()
                        }
                    }
                    .loadsAttachmentImage(current.id, from: store)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    ProgressView()
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }

                if inputs.count > 1 {
                    HStack {
                        arrow("chevron.left", key: .leftArrow, to: index - 1)
                        Spacer(minLength: 0)
                        arrow("chevron.right", key: .rightArrow, to: index + 1)
                    }
                    .padding(.horizontal, 12)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .clipped()
        }
        .background(Color.black.ignoresSafeArea())
        .environment(\.colorScheme, .dark)
        .frame(minWidth: 720, minHeight: 560)
    }

    private func arrow(_ symbol: String, key: KeyEquivalent, to page: Int) -> some View {
        Button { index = page } label: {
            Image(systemName: symbol)
                .font(.orbitHeading(2)).foregroundStyle(.white)
                .frame(width: 36, height: 36)
                .background(.white.opacity(0.16), in: Circle())
        }
        .buttonStyle(.plain)
        .keyboardShortcut(key, modifiers: [])
        .disabled(!inputs.indices.contains(page))
        .opacity(inputs.indices.contains(page) ? 1 : 0.3)
    }
}
#endif

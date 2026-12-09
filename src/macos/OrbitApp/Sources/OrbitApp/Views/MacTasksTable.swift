#if os(macOS)
import SwiftUI
import OrbitKit

/// The Mac's Tasks page while nothing is selected, drawn as the web's: the title with its scope menu, the progress
/// line, the note about tasks in projects, the tabs with their counts beside the search field and the assignee chip,
/// then the table — checkbox, Status, Task. A ticked row turns the tabs into the web's batch actions.
struct MacTasksTable<Banners: View>: View {
    @Environment(AppModel.self) private var model
    @Environment(\.macSidebarCollapsed) private var macSidebarCollapsed
    @Environment(\.macWindowFullScreen) private var macWindowFullScreen
    let tasks: TasksModel
    /// The row's actions and menu, as the narrow list attaches them.
    let decorate: (AnyView, TaskItem) -> AnyView
    @ViewBuilder let banners: Banners

    private enum Batch: Identifiable {
        case run, stop, assign, delete
        var id: Self { self }
    }

    @State private var picked: Set<String> = []
    @State private var asking: Batch?

    private static var checkWidth: CGFloat { 28 }
    private static var statusWidth: CGFloat { 180 }
    private static var assigneeWidth: CGFloat { 160 }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
                .padding(.horizontal, OrbitTokens.Space.pageSide)
            banners
                .padding(.horizontal, 20)
            columnHead
                .padding(.horizontal, OrbitTokens.Space.pageSide)
            rows
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .onChange(of: tasks.queryKey) { _, _ in picked.removeAll() }
        .orbitConfirmation({ title($0) }, isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }),
                           presenting: asking) { action in
            buttons(action)
            Button("Cancel", role: .cancel) { asking = nil }
        } message: { action in
            Text(message(action))
        }
    }

    // MARK: header

    private var header: some View {
        let extraLeading = max(
            0,
            MacChromeLayout.headerLeading(
                collapsed: macSidebarCollapsed,
                fullScreen: macWindowFullScreen,
                natural: OrbitTokens.Space.pageSide
            ) - OrbitTokens.Space.pageSide
        )
        return VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                scopeMenu
                if case .list(let listID) = tasks.scope, tasks.creatorFilter == nil {
                    Button(TaskListCopy.steeringSession) {
                        Task {
                            if let sessionID = await tasks.openListConsole(listID) {
                                model.route(to: .session(sessionID))
                            }
                        }
                    }
                    .buttonStyle(MacWebButtonStyle(small: true))
                    .disabled(tasks.openingConsole)
                }
                Spacer(minLength: 0)
            }
            .frame(height: MacChromeLayout.panelHeaderHeight)
            .padding(.leading, extraLeading)
            if tasks.overview.total > 0 {
                progress
                    .padding(.top, 14)
                    .padding(.bottom, 4)
            }
            if tasks.projectScope != nil, let inProjects = tasks.overview.inProjects, inProjects.tasks > 0 {
                scopeNote(inProjects)
                    .padding(.top, 6)
            }
            Group {
                if picked.isEmpty { filterBar } else { bulkBar }
            }
            .padding(.top, 16)
            .padding(.bottom, 8)
        }
    }

    private var scopeMenu: some View {
        OrbitMenu(align: .leading, minWidth: 260, maxWidth: 420) {
            OrbitMenuSection {
                scopeAction("All tasks", .all)
                if tasks.unlistedCount > 0 || tasks.scope == .unlisted {
                    scopeAction("No list", .unlisted, count: tasks.unlistedCount)
                }
            }
            // A project's lists are reached from that project's page: their tasks are not here.
            let lists = tasks.lists.filter { !TaskListLogic.isProjectOnlyList($0) }
            if !lists.isEmpty {
                OrbitMenuSection {
                    for list in lists {
                        scopeAction(list.title, .list(list.id), count: list.taskCount)
                    }
                }
            }
        } label: { _ in
            HStack(spacing: 6) {
                Text(tasks.scopeTitle)
                    .font(.orbitPageTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .lineLimit(1)
                Image(systemName: "arrowtriangle.down.fill")
                    .font(.orbitSectionLabel)
                    .foregroundStyle(OrbitTokens.Palette.text3)
            }
            .contentShape(Rectangle())
        }
        .fixedSize()
        .help("Choose which tasks to show")
        .accessibilityAddTraits(.isHeader)
    }

    private func scopeAction(_ title: String, _ scope: TaskScope, count: Int? = nil) -> OrbitMenuNode {
        .action(OrbitMenuAction(
            title,
            selected: tasks.scope == scope,
            trailing: count.map { .text("\($0)") }
        ) {
            tasks.selectScope(scope)
        })
    }

    private var progress: some View {
        let overview = tasks.overview
        return HStack(spacing: 14) {
            GeometryReader { geo in
                let total = CGFloat(max(overview.total, 1))
                HStack(spacing: 0) {
                    OrbitTokens.Palette.successSolid.frame(width: geo.size.width * CGFloat(overview.done) / total)
                    OrbitTokens.Palette.brand.frame(width: geo.size.width * CGFloat(overview.running) / total)
                    Spacer(minLength: 0)
                }
            }
            .frame(height: 8)
            .background(OrbitTokens.Palette.borderSubtle)
            .clipShape(Capsule())
            .accessibilityHidden(true)
            HStack(spacing: 8) {
                HStack(spacing: 4) {
                    Text("Done")
                    Text(overview.done.formatted()).fontWeight(.semibold).foregroundStyle(OrbitTokens.Palette.text1)
                    Text("/ \(overview.total.formatted())")
                }
                tally("Open", overview.open + overview.inProgress)
                if overview.running > 0 { tally("Running", overview.running) }
                if overview.queued > 0 { tally("Queued", overview.queued) }
                if overview.failed > 0 { tally("Failed", overview.failed) }
            }
            .font(.orbitSubtext)
            .foregroundStyle(OrbitTokens.Palette.text2)
            .fixedSize()
        }
    }

    private func tally(_ label: String, _ count: Int) -> some View {
        HStack(spacing: 8) {
            Text("·").foregroundStyle(OrbitTokens.Palette.border)
            Text("\(label) \(count.formatted())")
        }
    }

    private func scopeNote(_ inProjects: TaskInProjectsCount) -> some View {
        let words = TaskListCopy.scopeNote(tasks: inProjects.tasks, projects: inProjects.projects)
        return HStack(spacing: 7) {
            Image(systemName: "square.grid.2x2")
            HStack(spacing: 4) {
                Text(words.lead)
                Text(words.count).fontWeight(.semibold).foregroundStyle(OrbitTokens.Palette.text2)
                Text(words.tail)
            }
            .lineLimit(1)
            Button(TaskListCopy.projectsLink) {
                model.selectedSection = .projects
                model.selectedProjectID = nil
            }
            .buttonStyle(.plain)
            .foregroundStyle(OrbitTokens.Palette.brand)
            .fixedSize()
        }
        .font(.orbitNote)
        .foregroundStyle(OrbitTokens.Palette.text3)
    }

    // MARK: tabs, search, chip

    /// The assignee every shown task shares, which the web says once as a chip instead of a column.
    private var shared: String? {
        let names = Set((tasks.visiblePinned + tasks.visibleRest).map { $0.assignee?.name })
        return names.count == 1 ? (names.first ?? nil) : nil
    }

    private var showsAssigneeColumn: Bool {
        Set((tasks.visiblePinned + tasks.visibleRest).map { $0.assignee?.name }).count > 1
    }

    private var filterBar: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) {
                tabs
                searchField
                labelMenu
                Spacer(minLength: 0)
                assigneeChip
            }
            VStack(alignment: .trailing, spacing: 8) {
                HStack(spacing: 12) {
                    tabs
                    searchField
                    labelMenu
                    Spacer(minLength: 0)
                }
                assigneeChip
            }
        }
    }

    private var tabs: some View {
        let overview = tasks.overview
        var filters: [TaskFilter] = [.all, .ongoing, .runnable, .running, .failed, .done]
        if tasks.filter == .cancelled { filters.append(.cancelled) }
        return MacSegmented(options: filters.map { filter in
            MacSegmented<TaskFilter>.Option(value: filter, label: filter.title, count: overview.count(for: filter),
                                            alarm: filter == .failed && overview.count(for: filter) > 0)
        }, selection: tasks.filter) { tasks.selectFilter($0) }
        .fixedSize()
    }

    private var searchField: some View {
        @Bindable var tasks = tasks
        return MacSearchField(prompt: "Search tasks", text: $tasks.searchText, height: 24)
            .frame(width: 200)
    }

    @ViewBuilder private var labelMenu: some View {
        let rows = tasks.labelSummary?.items ?? []
        if !rows.isEmpty {
            OrbitMenu(align: .leading, minWidth: 200) {
                for row in rows {
                    let isOn = tasks.labelFilter.contains(row.label)
                    OrbitMenuAction(
                        row.label,
                        checked: isOn,
                        trailing: .text("\(row.total)"),
                        closeOnSelect: false
                    ) {
                        if isOn { tasks.removeLabel(row.label) }
                        else { tasks.applyLabels(tasks.labelFilter + [row.label]) }
                    }
                }
            } label: { isOpen in
                HStack(spacing: 6) {
                    Text(tasks.labelFilter.isEmpty ? "Labels" : tasks.labelFilter.joined(separator: ", "))
                        .font(.orbitLabel)
                        .foregroundStyle(tasks.labelFilter.isEmpty ? OrbitTokens.Palette.text2 : OrbitTokens.Palette.text1)
                        .lineLimit(1)
                    Image(systemName: "chevron.down")
                        .font(.orbitChevronFine)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                }
                .padding(.horizontal, 10)
                .frame(height: 24)
                .background(
                    RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                        .fill(isOpen ? OrbitTokens.Palette.bgHover : OrbitTokens.Palette.bgBase)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                        .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1)
                )
            }
            .frame(maxWidth: 220)
            .fixedSize()
        }
    }

    @ViewBuilder private var assigneeChip: some View {
        HStack(spacing: 8) {
            if let creator = tasks.creatorFilter {
                chip {
                    Text(SessionCreatedTasksCopy.createdIn(creator.sessionTitle)).lineLimit(1)
                    Button { tasks.clearCreatorFilter() } label: { Image(systemName: "xmark") }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Remove this filter")
                }
            }
            if let name = shared {
                chip {
                    initial(name, diameter: 18)
                    Text(name).lineLimit(1)
                }
            }
        }
    }

    private func chip<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        HStack(spacing: 6, content: content)
            .font(.orbitLabel)
            .foregroundStyle(OrbitTokens.Palette.text3)
            .padding(.horizontal, 8)
            .frame(height: 22)
            .background(OrbitTokens.Palette.fillMuted, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
    }

    private func initial(_ name: String, diameter: CGFloat) -> some View {
        Circle()
            .fill(OrbitTokens.Palette.brandTintHover)
            .frame(width: diameter, height: diameter)
            .overlay(Text(String(name.prefix(1)).uppercased())
                .font(.orbitBadge)
                .foregroundStyle(OrbitTokens.Palette.brand))
    }

    private var bulkBar: some View {
        HStack(spacing: 8) {
            Text("\(picked.count) selected")
                .font(.orbitSubtext)
                .foregroundStyle(OrbitTokens.Palette.text2)
            Button { asking = .run } label: { Label(TaskListCopy.run, systemImage: "play.circle") }
                .buttonStyle(MacWebButtonStyle(kind: .primary, small: true))
            Button { asking = .stop } label: { Label(TaskListCopy.stop, systemImage: "stop.circle") }
                .buttonStyle(MacWebButtonStyle(small: true))
            Button { asking = .assign } label: { Label(TaskListCopy.setAssignee, systemImage: "person") }
                .buttonStyle(MacWebButtonStyle(small: true))
            Button { asking = .delete } label: { Label(TaskListCopy.delete, systemImage: "trash") }
                .buttonStyle(MacWebButtonStyle(kind: .danger, small: true))
            Button("Clear") { picked.removeAll() }
                .buttonStyle(MacWebButtonStyle(kind: .text, small: true))
            Spacer(minLength: 0)
        }
        .frame(minHeight: 32)
    }

    // MARK: table

    private var allPicked: Bool {
        let all = Set((tasks.visiblePinned + tasks.visibleRest).map(\.id))
        return !all.isEmpty && all.isSubset(of: picked)
    }

    private var columnHead: some View {
        VStack(spacing: 0) {
            Divider().overlay(OrbitTokens.Palette.borderSubtle)
            HStack(spacing: 12) {
                Toggle("Select all", isOn: Binding(
                    get: { allPicked },
                    set: { on in
                        picked = on ? Set((tasks.visiblePinned + tasks.visibleRest).map(\.id)) : []
                    }))
                    .toggleStyle(.checkbox)
                    .labelsHidden()
                    .frame(width: Self.checkWidth)
                sortHead("Status", .status).frame(width: Self.statusWidth, alignment: .leading)
                sortHead("Task", .title).frame(maxWidth: .infinity, alignment: .leading)
                if showsAssigneeColumn {
                    sortHead("Assignee", .assignee).frame(width: Self.assigneeWidth, alignment: .leading)
                }
            }
            .padding(.horizontal, 12)
            .frame(height: 38)
            Divider().overlay(OrbitTokens.Palette.borderSubtle)
        }
    }

    /// A press on a column cycles it: ascending, descending, back to newest first.
    private func sortHead(_ label: String, _ field: TaskSort) -> some View {
        let active = tasks.sort == field
        return Button {
            if !active { tasks.sort = field }
            else if !tasks.descending { tasks.descending = true }
            else { tasks.sort = .created }
        } label: {
            HStack(spacing: 6) {
                Text(label)
                if active { Image(systemName: tasks.descending ? "chevron.down" : "chevron.up") }
            }
            .font(.orbitLabel)
            .foregroundStyle(active ? OrbitTokens.Palette.text2 : OrbitTokens.Palette.text3)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private var rows: some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                if !tasks.visiblePinned.isEmpty {
                    sectionHead(TaskListCopy.happeningNow, count: tasks.pinnedTotal)
                    ForEach(tasks.visiblePinned) { task in row(task) }
                    if !tasks.visibleRest.isEmpty {
                        sectionHead(TaskListCopy.restHeader(sort: tasks.sort, descending: tasks.descending), count: nil)
                    }
                }
                ForEach(tasks.visibleRest) { task in row(task) }
                if tasks.hasMore {
                    Button(tasks.loadingMore ? "Loading…" : "Load more") { Task { await tasks.loadMore() } }
                        .buttonStyle(MacWebButtonStyle(kind: .text, small: true))
                        .disabled(tasks.loadingMore)
                        .padding(16)
                        .onAppear { Task { await tasks.loadMore() } }
                }
                if tasks.visible.isEmpty && tasks.visiblePinned.isEmpty { empty.padding(.top, 48) }
            }
            .padding(.horizontal, OrbitTokens.Space.pageSide)
            .padding(.bottom, 16)
        }
    }

    private func sectionHead(_ title: String, count: Int?) -> some View {
        HStack(spacing: 8) {
            Text(title).font(.orbitNote.weight(.semibold)).foregroundStyle(OrbitTokens.Palette.text1)
            if let count {
                Text(count.formatted()).font(.orbitFine).foregroundStyle(OrbitTokens.Palette.text3)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12)
        .padding(.top, 12)
        .padding(.bottom, 6)
        .accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder private var empty: some View {
        if tasks.loading && tasks.items.isEmpty {
            ProgressView()
        } else if tasks.items.isEmpty, tasks.errorText != nil {
            VStack(spacing: 10) {
                Text("Tasks couldn't be loaded")
                Button("Retry") { Task { await tasks.load() } }.buttonStyle(MacWebButtonStyle())
            }
        } else {
            let query = tasks.searchText.trimmingCharacters(in: .whitespacesAndNewlines)
            Text(query.isEmpty ? TaskListLogic.emptyTitle(scope: tasks.scope, filter: tasks.filter)
                               : TaskListCopy.noneMatch(query))
                .font(.orbitSubtext)
                .foregroundStyle(OrbitTokens.Palette.text3)
        }
    }

    private func row(_ task: TaskItem) -> some View {
        decorate(AnyView(MacTaskRow(
            task: task,
            checked: picked.contains(task.id),
            showsAssignee: showsAssigneeColumn,
            busy: tasks.isMutating(task.id),
            toggle: { if !picked.insert(task.id).inserted { picked.remove(task.id) } },
            open: { model.selectedTaskID = task.id },
            run: { Task { _ = await tasks.execute(task.id) } })), task)
    }

    // MARK: batch questions, in the web's words

    private var concurrency: Int { max(1, min(picked.count, 3)) }

    private func title(_ action: Batch?) -> String {
        let n = picked.count
        switch action {
        case .run?:    return "Run \(n) selected task\(n == 1 ? "" : "s")?"
        case .stop?:   return "Stop selected tasks?"
        case .assign?: return TaskListCopy.setAssignee
        case .delete?: return "Delete \(n) selected task\(n == 1 ? "" : "s")?"
        case nil:      return ""
        }
    }

    private func message(_ action: Batch) -> String {
        switch action {
        case .run:    return "At most \(concurrency) run at once; the rest queue and start as slots free up."
        case .stop:   return "Cancels each selected task's running or queued run."
        case .assign: return "Set the assignee (responsible workspace) for \(picked.count) selected task(s)."
        case .delete: return "Runs still in flight are stopped. This action cannot be undone."
        }
    }

    @ViewBuilder private func buttons(_ action: Batch) -> some View {
        let ids = Array(picked)
        switch action {
        case .run:
            Button(TaskListCopy.run) { finish { await tasks.batchRun(ids, maxConcurrent: concurrency) } }
        case .stop:
            Button(TaskListCopy.stop, role: .destructive) { finish { await tasks.batchStop(ids) } }
        case .assign:
            ForEach(model.orderedAgents) { agent in
                Button(agent.name) { finish { await tasks.batchAssign(ids, assigneeId: agent.id) } }
            }
            Button(TaskListCopy.unassigned) { finish { await tasks.batchAssign(ids, assigneeId: nil) } }
        case .delete:
            Button(TaskListCopy.delete, role: .destructive) { finish { await tasks.batchDelete(ids) } }
        }
    }

    private func finish(_ operation: @escaping () async -> Bool) {
        asking = nil
        Task { if await operation() { picked.removeAll() } }
    }
}

/// One 44pt table row. Opening is the row's press; the checkbox and Run are their own.
private struct MacTaskRow: View {
    let task: TaskItem
    let checked: Bool
    let showsAssignee: Bool
    let busy: Bool
    let toggle: () -> Void
    let open: () -> Void
    let run: () -> Void
    @State private var hovering = false

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Toggle("Select \(task.title)", isOn: Binding(get: { checked }, set: { _ in toggle() }))
                    .toggleStyle(.checkbox)
                    .labelsHidden()
                    .frame(width: 28)
                Button(action: open) {
                    HStack(spacing: 12) {
                        TaskStatusPill(pill: TaskListLogic.pill(task))
                            .frame(width: 180, alignment: .leading)
                        title
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if showsAssignee {
                            Text(task.assignee?.name ?? TaskListCopy.unassigned)
                                .font(.orbitSubtext)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                                .lineLimit(1)
                                .frame(width: 160, alignment: .leading)
                        }
                    }
                    .frame(maxHeight: .infinity)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 12)
            .frame(minHeight: 43)
            .overlay(alignment: .trailing) {
                if hovering, TaskListLogic.canStart(task) {
                    Button(action: run) {
                        Image(systemName: task.status == .failed ? "arrow.clockwise" : "play.fill")
                    }
                    .buttonStyle(MacWebButtonStyle(small: true))
                    .disabled(busy)
                    .help(TaskRunHandoff.entry(for: task).label)
                    .padding(.trailing, 8)
                }
            }
            .background(hovering || checked ? OrbitTokens.Palette.bgHover : Color.clear)
            Divider().overlay(OrbitTokens.Palette.bgHover)
        }
        .onHover { hovering = $0 }
    }

    private var title: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 10) {
                Text(task.title)
                    .font(.orbitListTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .lineLimit(1)
                if TaskListLogic.isBlocked(task) {
                    Image(systemName: "lock.fill")
                        .font(.orbitLabel)
                        .foregroundStyle(task.dependencyState == "BLOCKED_FAILED" ? OrbitTokens.Palette.errorSolid : OrbitTokens.Palette.text3)
                        .help(task.dependencyState == "BLOCKED_FAILED"
                              ? "A prerequisite failed or was cancelled"
                              : "Waiting for prerequisites")
                }
                note
            }
            if TaskAccountHoldCopy.showsOnRow(task.accountHold, signInHold: task.hold, running: task.running == true,
                                              queued: task.queued == true), let hold = task.accountHold {
                TaskAccountHoldLine(hold: hold)
            }
        }
    }

    /// What the web says beside a title: waiting on the owner, under review, or when it starts.
    @ViewBuilder private var note: some View {
        switch TaskListLogic.rowPhrase(task) {
        case .waitingForConfirmation?:
            Text(OwnerConfirmations.waitingForConfirmation).font(.orbitLabel).foregroundStyle(.orange)
        case .underReview?:
            Text(OwnerConfirmations.underReview).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
        case .starts(let local)?:
            Text(TaskListCopy.startsPrefix + local).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
        default:
            EmptyView()
        }
    }
}
#endif

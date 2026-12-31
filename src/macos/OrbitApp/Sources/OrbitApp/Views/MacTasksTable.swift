#if os(macOS)
import SwiftUI
import OrbitKit

/// The Mac's Tasks page, drawn as the web's: the title with its scope menu, the Tasks | Batches switch where the scope
/// has labels, the progress line, the note about tasks in projects, the tabs with their counts beside the search field
/// and the assignee chip, then the table — checkbox, Status, Task. A ticked row turns the tabs into the web's batch
/// actions. With a task open the table stays, beside the task's panel (`MacPagePanel`), its open row tinted and its
/// Assignee column hidden, as the web's. Batches is the web's per-label progress table in place of the rows.
struct MacTasksTable<Banners: View>: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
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
            // The table keeps its columns and is cut at the list's right edge beside an open task, as the web's is;
            // its width no longer widens the header above it past the list.
            Group {
                if batches {
                    MacBatchesTable(tasks: tasks)
                        .padding(.horizontal, OrbitTokens.Space.pageSide)
                } else {
                    columnHead
                        .padding(.horizontal, OrbitTokens.Space.pageSide)
                    rows
                }
            }
            .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .onChange(of: tasks.queryKey) { _, _ in picked.removeAll() }
        .orbitConfirmation({ title($0) }, isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }),
                           presenting: asking) { action in
            buttons(action)
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) { asking = nil }
        } message: { action in
            Text(message(action))
        }
    }

    /// Batches is showing: the switch is drawn only where the scope has labels, so with none it is the task rows.
    private var batches: Bool { tasks.viewMode == .batches && hasLabels }
    private var hasLabels: Bool { !(tasks.labelSummary?.items ?? []).isEmpty }
    /// A task is open beside the table (web: the Assignee column hides while the panel is open).
    private var taskOpen: Bool { model.selectedTaskID != nil }

    // MARK: header

    private var header: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                scopeMenu
                if case .list(let listID) = tasks.scope, tasks.creatorFilter == nil {
                    Button(l10n.taskList.steeringSession) {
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
                PageAccountChip()
            }
            // The pre-bar 44pt band centred on the 24pt head row; the view switch and rows keep their original spacing.
            .frame(height: MacChromeLayout.panelHeaderHeight)
            .padding(.vertical, -(MacChromeLayout.panelHeaderHeight - 24) / 2)
            .padding(.top, 25 + 5)
            // The gaps below are measured by ink against the web's header (`.tasks-viewswitch`, `.task-progress`,
            // `.tasks-scope-note`, `.tasks-toolbar`), whose controls are taller than the Mac's: each line lands on the web's.
            WorkScopeBar(scope: tasks.workScope, mine: tasks.pageCounts?.total, team: tasks.teamTotal) { tasks.selectWorkScope($0) }
                .padding(.top, 12)
            if hasLabels {
                viewSwitch
                    .padding(.top, 16)
            }
            if tasks.showsTallies, tasks.overview.total > 0 {
                progress
                    .padding(.top, 17)
                    .padding(.bottom, 4)
            }
            if tasks.showsTallies, tasks.projectScope != nil, let inProjects = tasks.overview.inProjects, inProjects.tasks > 0 {
                scopeNote(inProjects)
                    .padding(.top, 4)
            }
            if !batches {
                Group {
                    if picked.isEmpty { filterBar } else { bulkBar }
                }
                .padding(.top, 17)
                .padding(.bottom, 8)
            } else {
                Color.clear.frame(height: 12)
            }
        }
    }

    /// The web's small `Segmented` under the title: Tasks | Batches.
    private var viewSwitch: some View {
        HStack(spacing: 0) {
            ForEach([TaskListViewMode.tasks, .batches], id: \.self) { mode in
                let on = tasks.viewMode == mode
                Button {
                    tasks.viewMode = mode
                    if mode == .batches { Task { await tasks.loadLabelSummary() } }
                } label: {
                    Text(mode == .tasks ? l10n.taskList.tasksView : l10n.taskList.batchesView)
                        .font(.orbitSubtext)
                        .foregroundStyle(on ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text2)
                        .padding(.horizontal, 8)
                        .frame(height: 20)
                        .background {
                            if on {
                                RoundedRectangle(cornerRadius: 4, style: .continuous)
                                    .fill(OrbitTokens.Palette.bgBase)
                                    .shadow(color: .black.opacity(0.08), radius: 1.5, y: 1)
                            }
                        }
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
        .padding(2)
        .background(OrbitTokens.Palette.fillMuted, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
        .fixedSize()
    }

    private var scopeMenu: some View {
        OrbitMenu(align: .leading, minWidth: 260, maxWidth: 420) {
            OrbitMenuSection {
                scopeAction(l10n.taskList.allTasks, .all)
                if tasks.unlistedCount > 0 || tasks.scope == .unlisted {
                    scopeAction(l10n.taskList.noList, .unlisted, count: tasks.unlistedCount)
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
                Text(tasks.scopeTitle(l10n))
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
        .help(l10n.t(OrbitL10n.Projects.listChooseScope))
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
                    let words = l10n.taskList.doneOfTotal(done: overview.done, total: overview.total)
                    Text(words.lead)
                    Text(words.done).fontWeight(.semibold).foregroundStyle(OrbitTokens.Palette.text1)
                    Text(words.tail)
                }
                tally(OrbitL10n.Projects.listOpenCount, overview.open + overview.inProgress)
                if overview.running > 0 { tally(OrbitL10n.Projects.listRunningCount, overview.running) }
                if overview.queued > 0 { tally(OrbitL10n.Projects.listQueuedCount, overview.queued) }
                if overview.failed > 0 { tally(OrbitL10n.Projects.listFailedCount, overview.failed) }
            }
            .font(.orbitSubtext)
            .foregroundStyle(OrbitTokens.Palette.text2)
            .fixedSize()
        }
    }

    private func tally(_ key: String, _ count: Int) -> some View {
        HStack(spacing: 8) {
            Text("·").foregroundStyle(OrbitTokens.Palette.border)
            Text(l10n.t(key, ["count": .text(count.formatted())]))
        }
    }

    private func scopeNote(_ inProjects: TaskInProjectsCount) -> some View {
        let words = l10n.taskList.scopeNote(tasks: inProjects.tasks, projects: inProjects.projects)
        // One run of words that wraps in a narrow list (beside an open task), the link beside it, as the web's.
        return HStack(spacing: 7) {
            Image(systemName: "square.grid.2x2")
            (Text(words.lead + " ")
                + Text(words.count).fontWeight(.semibold).foregroundStyle(OrbitTokens.Palette.text2)
                + Text(" " + words.tail))
                // Every line it needs, as the web's; never measured under 72pt wide, where a word a line once made
                // the page taller than the window. 72, not more: beside an open task at 1100 the web's note is ~75
                // wide, and a wider floor pushes the whole header past the list's edge instead of wrapping.
                .frame(minWidth: 72, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
                .layoutPriority(1)
            Button(l10n.taskList.projectsLink) {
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
        !taskOpen && Set((tasks.visiblePinned + tasks.visibleRest).map { $0.assignee?.name }).count > 1
    }

    /// The web's wrapping filter row: tabs, search, Labels and the chip on one line when they fit; else Labels and the
    /// chip on the next; in the narrow list beside an open task the tabs scroll, search and Labels go under them (side
    /// by side, or one over the other at full width), and the chip under those. Wrapped lines are the web's 12 apart.
    private var filterBar: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) {
                tabs
                searchField
                labelMenu()
                Spacer(minLength: 0)
                assigneeChip
            }
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 12) {
                    tabs
                    searchField
                    Spacer(minLength: 0)
                }
                HStack(spacing: 12) {
                    labelMenu()
                    Spacer(minLength: 0)
                    assigneeChip
                }
            }
            VStack(alignment: .leading, spacing: 12) {
                ScrollView(.horizontal, showsIndicators: false) { tabs }
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) {
                        searchField
                        labelMenu()
                        Spacer(minLength: 0)
                    }
                    VStack(alignment: .leading, spacing: 12) {
                        MacSearchField(prompt: l10n.taskList.searchTasks, text: searchText, height: 24)
                        labelMenu(fill: true)
                    }
                }
                assigneeChip
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
    }

    private var tabs: some View {
        let overview = tasks.overview
        var filters: [TaskFilter] = [.all, .ongoing, .runnable, .running, .failed, .done]
        if tasks.filter == .cancelled { filters.append(.cancelled) }
        return MacSegmented(options: filters.map { filter in
            MacSegmented<TaskFilter>.Option(value: filter, label: filter.title(l10n), count: tasks.showsTallies ? overview.count(for: filter) : nil,
                                            alarm: tasks.showsTallies && filter == .failed && overview.count(for: filter) > 0)
        }, selection: tasks.filter) { tasks.selectFilter($0) }
        .fixedSize()
    }

    private var searchText: Binding<String> {
        Binding(get: { tasks.searchText }, set: { tasks.searchText = $0 })
    }

    private var searchField: some View {
        MacSearchField(prompt: l10n.taskList.searchTasks, text: searchText, height: 24)
            .frame(minWidth: 120, maxWidth: 200)
    }

    /// The web's Labels select: a framed 24pt box, 168 wide (the row's whole width when stacked), its words grey
    /// until a label is picked, and a chevron; it opens the labels to tick.
    @ViewBuilder private func labelMenu(fill: Bool = false) -> some View {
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
                    Text(tasks.labelFilter.isEmpty ? l10n.taskList.labelsTitle : tasks.labelFilter.joined(separator: ", "))
                        .foregroundStyle(tasks.labelFilter.isEmpty ? OrbitTokens.Palette.text4 : OrbitTokens.Palette.text1)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.down")
                        .font(.orbitChevron)
                        .foregroundStyle(OrbitTokens.Palette.text4)
                }
                .font(.orbitSubtext)
                .padding(.horizontal, 11)
                .frame(height: 24)
                .frame(maxWidth: fill ? .infinity : 168)
                .background(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                    .fill(isOpen ? OrbitTokens.Palette.bgHover : OrbitTokens.Palette.bgBase))
                .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                    .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
                .contentShape(Rectangle())
            }
            .frame(width: fill ? nil : 168)
            .frame(maxWidth: fill ? .infinity : nil)
        }
    }

    @ViewBuilder private var assigneeChip: some View {
        HStack(spacing: 8) {
            if let creator = tasks.creatorFilter {
                chip {
                    Text(l10n.t(OrbitL10n.Projects.listCreatedIn, ["title": .text(creator.sessionTitle)])).lineLimit(1)
                    Button { tasks.clearCreatorFilter() } label: { Image(systemName: "xmark") }
                        .buttonStyle(.plain)
                        .accessibilityLabel(l10n.t(OrbitL10n.Projects.listRemoveFilter))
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
            Button { asking = .assign } label: { Label(l10n.taskList.setAssignee, systemImage: "person") }
                .buttonStyle(MacWebButtonStyle(small: true))
            Button { asking = .delete } label: { Label(l10n.taskList.delete, systemImage: "trash") }
                .buttonStyle(MacWebButtonStyle(kind: .danger, small: true))
            Button(l10n.t(OrbitL10n.Common.clear)) { picked.removeAll() }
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
                Toggle(l10n.t(OrbitL10n.Sessions.consoleSelectAll), isOn: Binding(
                    get: { allPicked },
                    set: { on in
                        picked = on ? Set((tasks.visiblePinned + tasks.visibleRest).map(\.id)) : []
                    }))
                    .toggleStyle(.checkbox)
                    .labelsHidden()
                    .frame(width: Self.checkWidth)
                sortHead(l10n.t(OrbitL10n.Sessions.approvalMergeStatus), .status).frame(width: Self.statusWidth, alignment: .leading)
                sortHead(l10n.t(OrbitL10n.Sessions.ownerRequestTask), .title).frame(maxWidth: .infinity, alignment: .leading)
                if showsAssigneeColumn {
                    sortHead(l10n.t(OrbitL10n.Projects.taskAssignee), .assignee).frame(width: Self.assigneeWidth, alignment: .leading)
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
                    sectionHead(l10n.taskList.happeningNow, count: tasks.pinnedTotal)
                    ForEach(tasks.visiblePinned) { task in row(task) }
                    if !tasks.visibleRest.isEmpty {
                        sectionHead(l10n.taskList.restHeader(sort: tasks.sort, descending: tasks.descending), count: nil)
                    }
                }
                ForEach(tasks.visibleRest) { task in row(task) }
                if tasks.hasMore {
                    Button(tasks.loadingMore ? l10n.t(OrbitL10n.Common.loading) : l10n.t(OrbitL10n.Projects.listLoadMorePlain)) { Task { await tasks.loadMore() } }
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
                Text(l10n.t(OrbitL10n.Projects.listLoadFailedTitle))
                Button(l10n.t(OrbitL10n.Common.retry)) { Task { await tasks.load() } }.buttonStyle(MacWebButtonStyle())
            }
        } else {
            let query = tasks.searchText.trimmingCharacters(in: .whitespacesAndNewlines)
            Text(query.isEmpty ? emptyTitle
                               : l10n.taskList.noneMatch(query))
                .font(.orbitSubtext)
                .foregroundStyle(OrbitTokens.Palette.text3)
        }
    }

    private var emptyTitle: String {
        if tasks.filter == .all, let nothing = model.accounts.nothingShared("task", in: tasks.workScope) { return nothing }
        return TaskListLogic.emptyTitle(scope: tasks.scope, filter: tasks.filter)
    }

    private func row(_ task: TaskItem) -> some View {
        // Beside an open task a row is wider than the list; the LazyVStack would centre it, so it keeps to the
        // leading edge and the list's right edge cuts it, as the web's is.
        decorate(AnyView(MacTaskRow(
            task: task,
            checked: picked.contains(task.id),
            selected: model.selectedTaskID == task.id,
            showsAssignee: showsAssigneeColumn,
            busy: tasks.isMutating(task.id),
            toggle: { if !picked.insert(task.id).inserted { picked.remove(task.id) } },
            open: { model.selectedTaskID = task.id },
            run: { Task { _ = await tasks.execute(task.id) } })), task)
        .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
    }

    // MARK: batch questions, in the web's words

    private var concurrency: Int { max(1, min(picked.count, 3)) }

    private func title(_ action: Batch?) -> String {
        let n = picked.count
        switch action {
        case .run?:    return l10n.t(OrbitL10n.Projects.listRunTitle, ["count": .number(n)])
        case .stop?:   return l10n.t(OrbitL10n.Projects.listStopTitle)
        case .assign?: return l10n.taskList.setAssignee
        case .delete?: return l10n.t(OrbitL10n.Projects.listDeleteTitle, ["count": .number(n)])
        case nil:      return ""
        }
    }

    private func message(_ action: Batch) -> String {
        switch action {
        case .run:    return l10n.t(OrbitL10n.Projects.listRunMessage, ["count": .text(String(concurrency))])
        case .stop:   return l10n.t(OrbitL10n.Projects.listStopBody)
        case .assign: return l10n.t(OrbitL10n.Projects.listAssignBody, ["count": .text(String(picked.count))])
        case .delete: return l10n.t(OrbitL10n.Projects.listDeleteBody)
        }
    }

    @ViewBuilder private func buttons(_ action: Batch) -> some View {
        let ids = Array(picked)
        switch action {
        case .run:
            Button(l10n.taskList.run) { finish { await tasks.batchRun(ids, maxConcurrent: concurrency) } }
        case .stop:
            Button(l10n.taskList.stop, role: .destructive) { finish { await tasks.batchStop(ids) } }
        case .assign:
            ForEach(model.orderedAgents) { agent in
                Button(agent.name) { finish { await tasks.batchAssign(ids, assigneeId: agent.id) } }
            }
            Button(l10n.taskList.unassigned) { finish { await tasks.batchAssign(ids, assigneeId: nil) } }
        case .delete:
            Button(l10n.taskList.delete, role: .destructive) { finish { await tasks.batchDelete(ids) } }
        }
    }

    private func finish(_ operation: @escaping () async -> Bool) {
        asking = nil
        Task { if await operation() { picked.removeAll() } }
    }
}

/// One 44pt table row. Opening is the row's press; the checkbox and Run are their own.
private struct MacTaskRow: View {
    @Environment(\.l10n) private var l10n
    let task: TaskItem
    let checked: Bool
    /// The task open in the panel beside the table: tinted as the web's selected row.
    let selected: Bool
    let showsAssignee: Bool
    let busy: Bool
    let toggle: () -> Void
    let open: () -> Void
    let run: () -> Void
    @State private var hovering = false

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Toggle(l10n.t(OrbitL10n.Projects.taskSelectNamed, ["title": .text(task.title)]), isOn: Binding(get: { checked }, set: { _ in toggle() }))
                    .toggleStyle(.checkbox)
                    .labelsHidden()
                    .frame(width: 28)
                Button(action: open) {
                    HStack(spacing: 12) {
                        TaskStatusPill(pill: TaskListLogic.pill(task, l10n: l10n))
                            .frame(width: 180, alignment: .leading)
                        title
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if showsAssignee {
                            Text(task.assignee?.name ?? l10n.taskList.unassigned)
                                .font(.orbitSubtext)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                                .lineLimit(1)
                                .frame(width: 160, alignment: .leading)
                        }
                        TeamRowMark(standing: task.standing, size: 22)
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
                    .help(TaskRunHandoff.entry(for: task, l10n: l10n).label)
                    .padding(.trailing, 8)
                }
            }
            .background(selected ? OrbitTokens.Palette.brandTint
                        : (hovering || checked ? OrbitTokens.Palette.bgHover : Color.clear))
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
                              ? l10n.t(OrbitL10n.Projects.taskBlockedFailedTip)
                              : l10n.taskList.waitingForPrerequisites)
                }
                note
            }
            if TaskAccountHoldCopy.showsOnRow(task.accountHold, signInHold: task.hold, running: task.running == true,
                                              queued: task.queued == true), let hold = task.accountHold {
                TaskAccountHoldLine(hold: hold).workspace(task.assigneeId)
            }
            // The state has a column of its own here.
            TeamRowLine(standing: task.standing, waiting: TeamAccounts.taskWords(task).waiting)
        }
        .padding(.vertical, task.standing == nil ? 0 : 6)
    }

    /// What the web says beside a title: waiting on the owner, under review, or when it starts.
    @ViewBuilder private var note: some View {
        switch TaskListLogic.rowPhrase(task) {
        case .waitingForConfirmation? where task.standing == nil:
            Text(OwnerConfirmations.Words(l10n).waitingForConfirmation).font(.orbitLabel).foregroundStyle(.orange)
        case .underReview?:
            Text(OwnerConfirmations.Words(l10n).underReview).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
        case .starts(let local)?:
            Text(l10n.taskList.starts(local)).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
        default:
            EmptyView()
        }
    }
}

/// Batches (web `BatchesTable`): one row per label — its name, a progress meter (done, then in progress), Done, Total
/// and Left — in label order, or by most done or most left from a press on that head. A row's press shows that label's
/// tasks under Tasks.
private struct MacBatchesTable: View {
    @Environment(\.l10n) private var l10n
    let tasks: TasksModel

    private enum Sort { case label, done, remaining }
    @State private var sort: Sort = .label

    private static var number: CGFloat { 76 }

    var body: some View {
        let rows = tasks.labelSummary?.items ?? []
        VStack(alignment: .leading, spacing: 0) {
            if tasks.labelSummary == nil {
                ProgressView().frame(maxWidth: .infinity).padding(48)
            } else if rows.isEmpty {
                Text(l10n.taskList.noLabels)
                    .font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text3)
                    .padding(.horizontal, 16).padding(.vertical, 24)
            } else {
                head
                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(sorted(rows), id: \.label) { row in rowView(row) }
                        if let summary = tasks.labelSummary, summary.truncated {
                            Text(l10n.taskList.showingLargest(rows.count, of: summary.labelTotal))
                                .font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text3)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.horizontal, 16).padding(.vertical, 10)
                        }
                    }
                    .padding(.bottom, 16)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .task { if tasks.labelSummary == nil { await tasks.loadLabelSummary() } }
    }

    private func sorted(_ rows: [TaskLabelRow]) -> [TaskLabelRow] {
        func share(_ r: TaskLabelRow) -> Double { r.total == 0 ? 0 : Double(r.done) / Double(r.total) }
        switch sort {
        case .label: return rows.sorted { $0.label.localizedCompare($1.label) == .orderedAscending }
        case .done: return rows.sorted { share($0) != share($1) ? share($0) > share($1) : $0.label < $1.label }
        case .remaining:
            return rows.sorted { ($0.total - $0.done) != ($1.total - $1.done) ? ($0.total - $0.done) > ($1.total - $1.done) : $0.label < $1.label }
        }
    }

    private var head: some View {
        HStack(spacing: 12) {
            sortHead(l10n.t(OrbitL10n.Projects.listLabelColumn), .label).frame(minWidth: 150, idealWidth: 220, maxWidth: 220, alignment: .leading)
            Text(l10n.t(OrbitL10n.Projects.listProgress)).frame(minWidth: 120, idealWidth: 460, maxWidth: 460, alignment: .leading)
            sortHead(l10n.t(OrbitL10n.Common.statusDone), .done).frame(width: Self.number, alignment: .trailing)
            Text(l10n.t(OrbitL10n.Settings.deepseekTotal)).frame(width: Self.number, alignment: .trailing)
            sortHead(l10n.t(OrbitL10n.Projects.taskCommitsLeft), .remaining).frame(width: Self.number, alignment: .trailing)
            Spacer(minLength: 0)
        }
        .font(.orbitLabel)
        .foregroundStyle(OrbitTokens.Palette.text3)
        .padding(.horizontal, 16)
        .frame(height: 34)
        .overlay(alignment: .bottom) { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
    }

    private func sortHead(_ title: String, _ key: Sort) -> some View {
        Button { sort = key } label: {
            HStack(spacing: 4) {
                Text(title)
                if sort == key { Text("↓").font(.orbitFine) }
            }
            .foregroundStyle(sort == key ? OrbitTokens.Palette.text2 : OrbitTokens.Palette.text3)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func rowView(_ row: TaskLabelRow) -> some View {
        Button {
            tasks.applyLabels([row.label])
            tasks.viewMode = .tasks
        } label: {
            HStack(spacing: 12) {
                Text(row.label)
                    .font(.orbitBatchLabel)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .lineLimit(1).truncationMode(.tail)
                    .frame(minWidth: 150, idealWidth: 220, maxWidth: 220, alignment: .leading)
                meter(row).frame(minWidth: 120, idealWidth: 460, maxWidth: 460)
                Text(row.done.formatted()).fontWeight(.semibold).foregroundStyle(OrbitTokens.Palette.text1)
                    .frame(width: Self.number, alignment: .trailing)
                Text(row.total.formatted()).foregroundStyle(OrbitTokens.Palette.text2)
                    .frame(width: Self.number, alignment: .trailing)
                Text((row.total - row.done).formatted()).foregroundStyle(OrbitTokens.Palette.text3)
                    .frame(width: Self.number, alignment: .trailing)
                Spacer(minLength: 0)
            }
            .font(.orbitNote)
            .monospacedDigit()
            .padding(.horizontal, 16)
            .frame(height: 34)
            .contentShape(Rectangle())
        }
        .buttonStyle(MacBatchRowStyle())
        .overlay(alignment: .bottom) { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
        .help(l10n.t(OrbitL10n.Projects.listLabelHint, ["count": .text(row.total.formatted()), "label": .text(row.label)]))
    }

    /// The page header's meter at 6pt: done in green, then in progress in the brand's blue.
    private func meter(_ row: TaskLabelRow) -> some View {
        GeometryReader { geo in
            let total = CGFloat(max(row.total, 1))
            let done = geo.size.width * CGFloat(row.done) / total
            let running = geo.size.width * CGFloat(row.inProgress) / total
            HStack(spacing: done > 0 && running > 0 ? 2 : 0) {
                if done > 0 { OrbitTokens.Palette.successSolid.frame(width: done) }
                if running > 0 { OrbitTokens.Palette.brand.frame(width: running) }
                Spacer(minLength: 0)
            }
        }
        .frame(height: 6)
        .background(OrbitTokens.Palette.borderSubtle)
        .clipShape(Capsule())
    }
}

/// A batch row's hover: the web's `--bg-hover`.
private struct MacBatchRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        MacBatchRowBody(configuration: configuration)
    }
}

private struct MacBatchRowBody: View {
    let configuration: ButtonStyle.Configuration
    @State private var hovering = false

    var body: some View {
        configuration.label
            .background(hovering || configuration.isPressed ? OrbitTokens.Palette.bgHover : Color.clear)
            .onHover { hovering = $0 }
    }
}
#endif

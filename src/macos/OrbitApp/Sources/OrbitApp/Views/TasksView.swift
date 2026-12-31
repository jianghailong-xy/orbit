import Foundation
import SwiftUI
import UniformTypeIdentifiers
import OrbitKit

/// Native Tasks list. Its information architecture and predicates mirror Web, while controls use
/// mobile-native menus/search/swipes instead of squeezing the desktop table onto an iPhone.
struct TasksListView: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    /// How this list's rows navigate — the container fact the Agents column already names
    /// (`SessionRowNavigation`): a plain `List` in a `NavigationStack` takes no selection taps at
    /// all in non-edit mode, so the compact shell's rows carry their own destinations and push
    /// them (`AppModel.push`), while the three-column shells keep the `List`'s selection. Defaults
    /// to the selection shape, which is what the split shells want.
    var rowNavigation: SessionRowNavigation = .selection
    @State private var taskToDelete: TaskItem?
    #if os(iOS)
    /// Select Tasks: the web's checkboxes and bulk bar, as the system's edit mode and a bottom bar.
    @State private var selecting = false
    @State private var selectedIDs: Set<String> = []
    @State private var batchConfirm: TaskBatchAction?
    /// The title switcher's sheet — the directory of lists, the Sessions page's workspace sheet's shape.
    @State private var showListsSheet = false
    @State private var showLabelsSheet = false
    /// Batches' search: the field under the bar narrows the labels while Batches is showing.
    @State private var labelQuery = ""
    #endif

    var body: some View {
        if let tasks = model.tasks {
            @Bindable var tasks = tasks
            Group {
                #if os(macOS)
                // The web's table, over the whole panel or beside the open task's panel (`MacPagePanel`). Under a task
                // opened over another page, the narrow list.
                if rowNavigation == .selection && model.taskOverPageID == nil {
                    MacTasksTable(tasks: tasks, decorate: { row, task in AnyView(rowActions(row, tasks, task)) }) {
                        if let error = tasks.errorText { errorBanner(error, tasks: tasks) }
                        if let conflict = tasks.runConflict { runConflictBanner(conflict, tasks: tasks) }
                    }
                } else {
                    listColumn(tasks)
                        .searchable(text: $tasks.searchText, prompt: l10n.taskList.searchTasks)
                }
                #else
                listColumn(tasks)
                #endif
            }
            #if os(iOS)
            // The Sessions list's bar, which the Projects list took too: nothing in the middle — the
            // title is the switcher beside ☰ — and the search field held under the bar rather than
            // floating at the bottom of the phone. `.inline` even with no title, so the page does not
            // reserve a large-title band (see `AgentContentColumn`).
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: tasks.viewMode == .batches ? $labelQuery : $tasks.searchText,
                        placement: .navigationBarDrawer(displayMode: .always),
                        prompt: tasks.viewMode == .batches ? l10n.taskList.searchLabels : l10n.taskList.searchTasks)
            #else
            .navigationTitle(tasks.scopeTitle(l10n))
            #endif
            .environment(\.workScope, tasks.workScope)
            .task { await navigationRefreshLoop(tasks) }
            .task(id: tasks.queryKey) { await listRefreshLoop(tasks) }
            // Hosted once on the list instead of per row so SwiftUI does not register N modal
            // preference emitters in `List` / `MacTasksTable`.
            .orbitConfirmation(l10n.t(OrbitL10n.Projects.taskDeleteTitle), isPresented: deletePresented) {
                if let task = taskToDelete {
                    Button(l10n.t(OrbitL10n.Projects.listDeleteNamed, ["title": .text(task.title)]), role: .destructive) {
                        let id = task.id
                        taskToDelete = nil
                        Task {
                            if await tasks.deleteTask(id), model.selectedTaskID == id {
                                model.selectedTaskID = nil
                            }
                        }
                    }
                    .disabled(tasks.isMutating(task.id))
                }
                Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) { taskToDelete = nil }
            } message: {
                Text(l10n.t(OrbitL10n.Projects.taskDeleteMessage))
            }
            #if os(iOS)
            .toolbar { compactToolbar(tasks) }
            .environment(\.editMode, .constant(selecting ? .active : .inactive))
            .sheet(isPresented: $showListsSheet) {
                TaskListsDirectoryView(tasks: tasks, inSheet: true)
            }
            .sheet(isPresented: $showLabelsSheet) {
                TaskLabelsSheet(rows: tasks.labelSummary?.items ?? [], initial: tasks.labelFilter) {
                    tasks.applyLabels($0)
                }
            }
            .orbitConfirmation({ batchTitle($0) },
                               isPresented: batchPresented, presenting: batchConfirm) { action in
                batchButtons(action, tasks: tasks)
                Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
            } message: { action in
                Text(batchMessage(action))
            }
            .onChange(of: tasks.viewMode) { _, mode in
                if mode == .batches { Task { await tasks.loadLabelSummary() } }
                endSelecting()
            }
            .onChange(of: tasks.queryKey) { _, _ in selectedIDs.removeAll() }
            #endif
        } else {
            ProgressView()
        }
    }

    private func listColumn(_ tasks: TasksModel) -> some View {
        VStack(spacing: 0) {
            #if !os(iOS)
            WorkScopeBar(scope: tasks.workScope, mine: tasks.pageCounts?.total, team: tasks.teamTotal) { tasks.selectWorkScope($0) }
                .padding(.top, 8)
            if tasks.showsTallies, tasks.overview.total > 0 { TaskProgressSummary(overview: tasks.overview) }
            #endif
            if let error = tasks.errorText { errorBanner(error, tasks: tasks) }
            if let conflict = tasks.runConflict { runConflictBanner(conflict, tasks: tasks) }
            #if !os(iOS)
            if let creator = tasks.creatorFilter { creatorChip(creator, tasks: tasks) }
            toolbar(tasks)
            Divider()
            #endif
            taskList(tasks, selection: listSelection)
        }
    }

    #if os(iOS)
    /// The bar: the title switcher beside ☰ and one trailing button — the Sessions list's
    /// arrangement — or, while selecting, the system's edit-mode bar with the bulk actions below.
    @ToolbarContentBuilder
    private func compactToolbar(_ tasks: TasksModel) -> some ToolbarContent {
        if selecting {
            ToolbarItem(placement: .topBarLeading) {
                Button(allSelected(tasks) ? l10n.taskList.deselectAll : l10n.taskList.selectAll) {
                    if allSelected(tasks) { selectedIDs.removeAll() }
                    else { selectedIDs = Set((tasks.visiblePinned + tasks.visibleRest).map(\.id)) }
                }
            }
            ToolbarItem(placement: .principal) {
                Text(l10n.taskList.selected(selectedIDs.count)).font(.headline)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button(l10n.t(OrbitL10n.Common.done)) { endSelecting() }.fontWeight(.semibold)
            }
            ToolbarItemGroup(placement: .bottomBar) {
                Button(l10n.taskList.run) { batchConfirm = .run }
                Spacer()
                Button(l10n.taskList.stop) { batchConfirm = .stop }
                Spacer()
                Button(l10n.taskList.setAssignee) { batchConfirm = .assign }
                Spacer()
                Button(l10n.taskList.delete, role: .destructive) { batchConfirm = .delete }
            }
        } else {
            // The same switcher the Sessions list draws for its workspace, at the leading slot and
            // off the shared glass (`.sharedBackgroundVisibility(.hidden)`, iOS 26), so ☰ keeps
            // its own circle and the name sits on the bar. What it switches is which tasks the
            // page lists: All tasks, No list, or one list — the directory of lists, as a sheet.
            if #available(iOS 26.0, *) {
                ToolbarItem(placement: .topBarLeading) { scopeSwitcher(tasks) }
                    .sharedBackgroundVisibility(.hidden)
            } else {
                ToolbarItem(placement: .topBarLeading) { scopeSwitcher(tasks) }
            }
            ToolbarItem(placement: .topBarTrailing) { PageAccountChip() }
            ToolbarItem(placement: .topBarTrailing) { optionsMenu(tasks) }
        }
    }

    private func scopeSwitcher(_ tasks: TasksModel) -> some View {
        WorkspaceTitleSwitcher(name: tasks.scopeTitle(l10n), subject: l10n.taskList.tasksView, maxNameWidth: 210) {
            showListsSheet = true
        }
    }

    /// The one trailing button, with the Sessions list's icon (filled while a label narrows the
    /// page, as that list fills it for a tag): the web's row checkboxes, its Tasks | Batches
    /// switch, its column-header sort and its Labels picker, in one menu.
    private func optionsMenu(_ tasks: TasksModel) -> some View {
        @Bindable var tasks = tasks
        return Menu {
            Button { beginSelecting() } label: {
                Label(l10n.taskList.selectTasks, systemImage: "checkmark.circle")
            }
            .disabled(tasks.viewMode == .batches)
            Section(l10n.taskList.viewAs) {
                Toggle(isOn: Binding(get: { tasks.viewMode == .tasks },
                                     set: { if $0 { tasks.viewMode = .tasks } })) {
                    Text(l10n.taskList.tasksView)
                }
                // Two Texts so the second reads as the item's subtitle (a `Label` drops it).
                Toggle(isOn: Binding(get: { tasks.viewMode == .batches },
                                     set: { if $0 { tasks.viewMode = .batches } })) {
                    Text(l10n.taskList.batchesView)
                    Text(l10n.taskList.groupedByLabel)
                }
            }
            Menu {
                Picker(l10n.taskList.sortBy, selection: $tasks.sort) {
                    ForEach(TaskSort.allCases) { Text($0.title(l10n)).tag($0) }
                }
                Picker(l10n.t(OrbitL10n.Settings.storageFilesOrderAria), selection: $tasks.descending) {
                    Text(l10n.t(OrbitL10n.Projects.listDescending)).tag(true)
                    Text(l10n.t(OrbitL10n.Projects.listAscending)).tag(false)
                }
            } label: {
                Text(l10n.taskList.sortBy)
                Text(l10n.taskList.restHeader(sort: tasks.sort, descending: tasks.descending))
            }
            Button { showLabelsSheet = true } label: {
                Label(l10n.taskList.filterByLabel, systemImage: "tag")
            }
        } label: {
            Image(systemName: tasks.labelFilter.isEmpty
                  ? "line.3.horizontal.decrease"
                  : "line.3.horizontal.decrease.circle.fill")
        }
        .accessibilityLabel(l10n.t(OrbitL10n.Projects.listOptions))
    }

    private func beginSelecting() {
        selectedIDs.removeAll()
        selecting = true
        // Set assignee offers the agents by name, as the task page's picker does.
        if model.agents?.items.isEmpty == true { Task { await model.agents?.load() } }
    }

    private func endSelecting() {
        selecting = false
        selectedIDs.removeAll()
    }

    private func allSelected(_ tasks: TasksModel) -> Bool {
        let all = Set((tasks.visiblePinned + tasks.visibleRest).map(\.id))
        return !all.isEmpty && all.isSubset(of: selectedIDs)
    }

    private var batchPresented: Binding<Bool> {
        Binding(get: { batchConfirm != nil }, set: { if !$0 { batchConfirm = nil } })
    }

    /// The bulk bar's questions, in the web's words where the web asks them.
    private func batchTitle(_ action: TaskBatchAction?) -> String {
        let n = selectedIDs.count
        switch action {
        case .run?:    return l10n.t(OrbitL10n.Projects.listRunTitle, ["count": .number(n)])
        case .stop?:   return l10n.t(OrbitL10n.Projects.listStopTitle)
        case .assign?: return l10n.taskList.setAssignee
        case .delete?: return l10n.t(OrbitL10n.Projects.listDeleteTitle, ["count": .number(n)])
        case nil:      return ""
        }
    }

    private func batchMessage(_ action: TaskBatchAction) -> String {
        switch action {
        case .run:
            return l10n.t(OrbitL10n.Projects.listRunMessage, ["count": .text(String(batchConcurrency))])
        case .stop:
            return l10n.t(OrbitL10n.Projects.listStopBody)
        case .assign:
            return l10n.t(OrbitL10n.Projects.listAssignBody, ["count": .text(String(selectedIDs.count))])
        case .delete:
            return l10n.t(OrbitL10n.Projects.listDeleteBody)
        }
    }

    /// The web's default for one batch: a few at once, never more than the batch.
    private var batchConcurrency: Int { max(1, min(selectedIDs.count, 3)) }

    @ViewBuilder
    private func batchButtons(_ action: TaskBatchAction, tasks: TasksModel) -> some View {
        let ids = Array(selectedIDs)
        switch action {
        case .run:
            Button(l10n.taskList.run) { finishBatch { await tasks.batchRun(ids, maxConcurrent: batchConcurrency) } }
        case .stop:
            Button(l10n.taskList.stop, role: .destructive) { finishBatch { await tasks.batchStop(ids) } }
        case .assign:
            ForEach(model.orderedAgents) { agent in
                Button(agent.name) { finishBatch { await tasks.batchAssign(ids, assigneeId: agent.id) } }
            }
            Button(l10n.taskList.unassigned) { finishBatch { await tasks.batchAssign(ids, assigneeId: nil) } }
        case .delete:
            Button(l10n.taskList.delete, role: .destructive) { finishBatch { await tasks.batchDelete(ids) } }
        }
        Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) { batchConfirm = nil }
    }

    private func finishBatch(_ operation: @escaping () async -> Bool) {
        batchConfirm = nil
        Task {
            if await operation() { endSelecting() }
        }
    }
    #endif

    private var deletePresented: Binding<Bool> {
        Binding(
            get: { taskToDelete != nil },
            set: { if !$0 { taskToDelete = nil } }
        )
    }

    /// What the List's selection is bound to: the projection onto the Tasks stack in the
    /// three-column shape — the same projection the Agents column binds — and nothing at all in the
    /// compact one, whose rows carry their own destinations. Written as its own property so its
    /// type is decided here, not at the call site.
    private var listSelection: Binding<String?>? {
        guard rowNavigation == .selection else { return nil }
        return Binding(
            get: { model.selectedTaskID },
            set: { model.selectedTaskID = $0 })
    }

    private func scopeBinding(_ tasks: TasksModel) -> Binding<TaskScope> {
        Binding(
            get: { tasks.scope },
            set: { scope in
                model.selectedTaskID = nil
                tasks.selectScope(scope)
            }
        )
    }

    @ViewBuilder
    private func toolbar(_ tasks: TasksModel) -> some View {
        @Bindable var tasks = tasks
        HStack(spacing: 10) {
            Picker(l10n.taskDetail.listLabel, selection: scopeBinding(tasks)) {
                Text(l10n.taskList.allTasks).tag(TaskScope.all)
                if tasks.unlistedCount > 0 || tasks.scope == .unlisted {
                    Text("\(l10n.taskList.noList) (\(tasks.unlistedCount))").tag(TaskScope.unlisted)
                }
                // A project's lists are reached from that project's page: their tasks are not here.
                ForEach(tasks.lists.filter { !TaskListLogic.isProjectOnlyList($0) }) { list in
                    Text("\(list.title) (\(list.taskCount))").tag(TaskScope.list(list.id))
                }
            }
            .pickerStyle(.menu)
            .labelsHidden()

            Picker(l10n.t(OrbitL10n.Projects.listFilterLabel), selection: $tasks.filter) {
                ForEach(tasks.availableFilters) { filter in
                    Text(tasks.showsTallies ? "\(filter.title(l10n)) (\(tasks.overview.count(for: filter)))" : filter.title(l10n)).tag(filter)
                }
            }
            .pickerStyle(.menu)
            .labelsHidden()

            Spacer(minLength: 0)

            Picker(l10n.t(OrbitL10n.Projects.listSortLabel), selection: $tasks.sort) {
                ForEach(TaskSort.allCases) { Text($0.title(l10n)).tag($0) }
            }
            .pickerStyle(.menu)
            .labelsHidden()
            .fixedSize()

            Button { tasks.descending.toggle() } label: {
                Image(systemName: tasks.descending ? "arrow.down" : "arrow.up")
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(l10n.t(tasks.descending ? OrbitL10n.Projects.listSortDescendingLabel : OrbitL10n.Projects.listSortAscendingLabel))
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
    }

    @ViewBuilder
    private func taskList(_ tasks: TasksModel, selection: Binding<String?>?) -> some View {
        #if os(iOS)
        // Selecting swaps the list's selection for a set — the system's multi-select, in edit mode —
        // so the same rows can be checked instead of opened.
        let rows = TaskListLogic.compactRows(batches: tasks.viewMode == .batches,
                                             pinned: tasks.visiblePinned, rest: tasks.visibleRest,
                                             hasMore: tasks.hasMore)
        Group {
            if selecting {
                List(selection: $selectedIDs) {
                    ForEach(rows) { row in compactRow(tasks, row) }
                }
            } else {
                List(selection: selection) {
                    ForEach(rows) { row in compactRow(tasks, row) }
                }
            }
        }
        .orbitRevealSurface()
        // Sessions use a calm, full-width plain list on iPhone; Tasks share that surface.
        .listStyle(.plain)
        .softTopEdgeEffect()
        .overlay { emptyOverlay(tasks) }
        #else
        List(selection: selection) {
            ForEach(TaskListLogic.listRows(tasks.visible, hasMore: tasks.hasMore)) { row in
                macTaskListRow(tasks, row)
            }
        }
        .orbitRevealSurface()
        .orbitListSelectionByRows()
        .overlay { emptyOverlay(tasks) }
        #endif
    }

    #if os(macOS)
    /// Statically unary macOS task list row: wrapping the `TaskListRow` switch in `ZStack` keeps
    /// `ForEach` out of SwiftUI's `DynamicViewList` O(N^2) diffing path while preserving outer
    /// `.tag`, `.selectionDisabled`, `.orbitListRow`, `.swipeActions`, and `.contextMenu`.
    private func macTaskListRow(_ tasks: TasksModel, _ row: TaskListRow) -> some View {
        let task: TaskItem?
        switch row {
        case .task(let item): task = item
        case .loadMore:       task = nil
        }
        return ZStack {
            switch row {
            case .task(let item): TaskRowView(task: item)
            case .loadMore:       loadMoreRow(tasks)
            }
        }
        .swipeActions(edge: .leading, allowsFullSwipe: false) {
            if let task, TaskListLogic.canStart(task) {
                runButton(tasks, task)
                    .tint(task.status == .failed ? .orange : .blue)
            }
        }
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if let task {
                Button(role: .destructive) { taskToDelete = task } label: {
                    Label(l10n.t(OrbitL10n.Common.delete), systemImage: "trash")
                }
                .disabled(tasks.isMutating(task.id))
            }
        }
        .contextMenu {
            if let task { rowMenu(tasks, task) }
        }
        .tag(task?.id ?? "")
        .selectionDisabled(task == nil)
        .orbitListRow(selected: task.map { model.selectedTaskID == $0.id } ?? false,
                      minHeight: OrbitTokens.ListRow.taskHeight)
    }
    #endif

    private func loadMoreRow(_ tasks: TasksModel) -> some View {
        Button {
            Task { await tasks.loadMore() }
        } label: {
            HStack {
                Spacer()
                if tasks.loadingMore { ProgressView().controlSize(.small) }
                Text(tasks.loadingMore ? l10n.t(OrbitL10n.Common.loading) : l10n.t(OrbitL10n.Projects.listLoadMorePlain))
                Spacer()
            }
        }
        .disabled(tasks.loadingMore)
    }

    #if os(iOS)
    /// One row of the phone's Tasks list — the web page's blocks in its order: progress, the line
    /// about projects, the tabs, the scope's tokens, then Happening now over the rest of the rows (or
    /// Batches in their place).
    @ViewBuilder
    private func compactRow(_ tasks: TasksModel, _ row: TaskCompactListRow) -> some View {
        switch row {
        case .header:
            headerRows(tasks)
        case .batches:
            batchRows(tasks)
        case .pinnedHeader:
            TaskListSectionHeader(title: l10n.taskList.happeningNow, count: tasks.pinnedTotal)
                .listRowSeparator(.hidden)
                .selectionDisabled()
        case .pinned(let task):
            taskRow(tasks, task)
        case .restHeader:
            TaskListSectionHeader(title: l10n.taskList.restHeader(sort: tasks.sort, descending: tasks.descending))
                .listRowSeparator(.hidden)
                .selectionDisabled()
        case .rest(let task):
            taskRow(tasks, task)
        case .loadMore:
            loadMoreRow(tasks).selectionDisabled()
        }
    }

    @ViewBuilder
    private func headerRows(_ tasks: TasksModel) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            WorkScopeBar(scope: tasks.workScope, mine: tasks.pageCounts?.total, team: tasks.teamTotal) { tasks.selectWorkScope($0) }
            // A list's own page: the conversation it is steered from, where the web puts it
            // beside the title.
            if case .list(let listID) = tasks.scope, tasks.creatorFilter == nil {
                TaskSteeringSessionButton(opening: tasks.openingConsole) {
                    Task {
                        if let sessionID = await tasks.openListConsole(listID) {
                            model.route(to: .session(sessionID))
                        }
                    }
                }
            }
            if tasks.showsTallies, tasks.overview.total > 0 { TaskProgressLine(overview: tasks.overview) }
            if tasks.showsTallies, tasks.projectScope != nil, let inProjects = tasks.overview.inProjects, inProjects.tasks > 0 {
                // The drawer's Projects row: the index, not wherever that section was left.
                TaskScopeNote(inProjects: inProjects) {
                    model.selectedSection = .projects
                    model.nav.popToRoot()
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 8)
        .listRowInsets(EdgeInsets())
        .listRowSeparator(.hidden)
        .selectionDisabled()
        if tasks.viewMode == .tasks {
            TaskFilterChips(filters: tasks.availableFilters, overview: tasks.showsTallies ? tasks.overview : nil,
                            selected: tasks.filter) { tasks.selectFilter($0) }
                .listRowInsets(EdgeInsets(top: 6, leading: 0, bottom: 4, trailing: 0))
                .listRowSeparator(.hidden)
                .selectionDisabled()
        }
        if tasks.creatorFilter != nil || !tasks.labelFilter.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    if let creator = tasks.creatorFilter {
                        TaskScopeToken(text: SessionCreatedTasksCopy.Words(l10n).createdIn(creator.sessionTitle)) {
                            tasks.clearCreatorFilter()
                        }
                    }
                    ForEach(tasks.labelFilter, id: \.self) { label in
                        TaskScopeToken(text: label) { tasks.removeLabel(label) }
                    }
                }
                .padding(.horizontal, 16)
            }
            .listRowInsets(EdgeInsets(top: 2, leading: 0, bottom: 2, trailing: 0))
            .listRowSeparator(.hidden)
            .selectionDisabled()
        }
    }

    /// Batches: each label's progress, the web's table as rows. Tapping one lists that batch, as a
    /// web row click does.
    @ViewBuilder
    private func batchRows(_ tasks: TasksModel) -> some View {
        let summary = tasks.labelSummary
        let rows = matchingBatches(summary)
        TaskListSectionHeader(title: l10n.taskList.batchesView, count: summary?.labelTotal, hint: l10n.taskList.byLabel)
            .listRowSeparator(.hidden)
        ForEach(rows, id: \.label) { row in
            Button {
                tasks.applyLabels([row.label])
                tasks.viewMode = .tasks
            } label: {
                TaskBatchRow(row: row)
            }
            .buttonStyle(.plain)
        }
        if let summary, summary.truncated {
            Text(l10n.taskList.showingLargest(summary.items.count, of: summary.labelTotal))
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity)
                .listRowSeparator(.hidden)
        }
    }

    /// The batches the field under the bar leaves: a label containing what was typed.
    private func matchingBatches(_ summary: TaskLabelSummary?) -> [TaskLabelRow] {
        let all: [TaskLabelRow] = summary?.items ?? []
        let needle = labelQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !needle.isEmpty else { return all }
        return all.filter { $0.label.localizedCaseInsensitiveContains(needle) }
    }
    #endif

    /// One row, wrapped for the container it is in — the same shape as `SessionListRow`. The
    /// row view itself is the same either way, actions included; what changes is who moves the
    /// screen: the three-column `List`'s selection, or the row's own destination value on the
    /// compact stack. There is no third state for "highlighted but not openable" to live in, because
    /// the highlight IS the pushed detail in both shapes.
    @ViewBuilder
    private func taskRow(_ tasks: TasksModel, _ task: TaskItem) -> some View {
        let row = TaskRowView(task: task)
        #if os(iOS)
        if selecting {
            row.tag(task.id)
        } else {
            navigableRow(tasks, task, row)
        }
        #else
        navigableRow(tasks, task, row)
        #endif
    }

    @ViewBuilder
    private func navigableRow(_ tasks: TasksModel, _ task: TaskItem, _ row: TaskRowView) -> some View {
        switch rowNavigation {
        case .selection:
            rowActions(row, tasks, task).tag(task.id)
                #if os(macOS)
                .orbitListRow(selected: model.selectedTaskID == task.id, minHeight: OrbitTokens.ListRow.taskHeight)
                #endif
        case .push:
            // A `Button`, not a `NavigationLink(value:)`: the link's disclosure indicator has no
            // usable hiding place on iOS 17/18 (see `AppModel.push` — which also keeps the detail
            // store in step with the page this puts up). `.foregroundStyle(.primary)`: a button's
            // label otherwise inherits the accent tint, and the row is unchanged by design (only
            // the wrapper is new). The row's actions wrap that `Button` — a `Button` does not pass
            // `.swipeActions` / `.contextMenu` up from its label, so nested inside it (where they
            // were) a swipe and a long press do nothing; see `rowActions`.
            rowActions(Button { model.push(.taskDetail(taskID: task.id)) } label: {
                row.foregroundStyle(.primary)
            }, tasks, task)
        }
    }

    /// The row's swipe actions and long-press menu, attached to the row itself rather than to the
    /// row's content: `.swipeActions` and `.contextMenu` are read off the view the `List` hosts as
    /// its row, and a `Button` does not pass them up from its label — leaving them inside the
    /// compact row's label (where they were) is a swipe and a long press that do nothing.
    private func rowActions<V: View>(_ row: V, _ tasks: TasksModel, _ task: TaskItem) -> some View {
        row
            .swipeActions(edge: .leading, allowsFullSwipe: false) {
                if TaskListLogic.canStart(task) {
                    runButton(tasks, task)
                        .tint(task.status == .failed ? .orange : .blue)
                }
            }
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                Button(role: .destructive) { taskToDelete = task } label: {
                    Label(l10n.t(OrbitL10n.Common.delete), systemImage: "trash")
                }
                .disabled(tasks.isMutating(task.id))
            }
            .contextMenu { rowMenu(tasks, task) }
    }

    @ViewBuilder
    private func rowMenu(_ tasks: TasksModel, _ task: TaskItem) -> some View {
        // A task that is already going offers the run instead of a press that can only be refused
        // — and that entry is offered whether or not the task would otherwise be startable, since
        // "something of this is running" is precisely why `canStart` says no.
        let entry = TaskRunHandoff.entry(for: task, l10n: l10n)
        if entry.kind == .openRun { openRunButton(entry, task) }
        else if TaskListLogic.canStart(task) { runButton(tasks, task) }
        Button(role: .destructive) { taskToDelete = task } label: {
            Label(l10n.t(OrbitL10n.Common.delete), systemImage: "trash")
        }
        .disabled(tasks.isMutating(task.id))
    }

    private func runButton(_ tasks: TasksModel, _ task: TaskItem) -> some View {
        let entry = TaskRunHandoff.entry(for: task, l10n: l10n)
        return Button {
            Task { _ = await tasks.execute(task.id) }
        } label: {
            Label(entry.label,
                  systemImage: entry.kind == .retry ? "arrow.clockwise" : "play.fill")
        }
        .disabled(tasks.isMutating(task.id))
    }

    /// Where a row sends a reader when the task is already going. A list row carries the live flags
    /// but no session ids, so there is nothing here to route to — it opens the task, where the run
    /// is named. Guessing at a run from a row that has none is the mistake this whole change is
    /// about, in the other direction.
    private func openRunButton(_ entry: TaskRunHandoff.Entry, _ task: TaskItem) -> some View {
        Button {
            if let id = entry.sessionID { model.route(to: .session(id)) }
            else { model.route(to: .task(task.id)) }
        } label: {
            Label(entry.label, systemImage: "arrow.right")
        }
    }

    private func emptyTitle(_ tasks: TasksModel) -> String {
        if tasks.filter == .all, let nothing = model.accounts.nothingShared("task", in: tasks.workScope) { return nothing }
        return TaskListLogic.emptyTitle(scope: tasks.scope, filter: tasks.filter)
    }

    @ViewBuilder
    private func emptyOverlay(_ tasks: TasksModel) -> some View {
        if tasks.loading && tasks.items.isEmpty {
            ProgressView().controlSize(.large)
        } else if tasks.items.isEmpty, let error = tasks.errorText {
            VStack(spacing: 10) {
                ContentUnavailableView(l10n.t(OrbitL10n.Projects.listLoadFailedTitle), systemImage: "wifi.exclamationmark",
                                       description: Text(TasksModel.localizedError(error, l10n)))
                Button(l10n.t(OrbitL10n.Common.retry)) { Task { await tasks.load() } }
            }
        } else if tasks.viewMode == .batches {
            if tasks.labelSummary?.items.isEmpty == true {
                ContentUnavailableView(l10n.taskList.batchesView, systemImage: "tag",
                                       description: Text(l10n.taskList.noLabels))
            }
        } else if tasks.visible.isEmpty && tasks.visiblePinned.isEmpty {
            let query = tasks.searchText.trimmingCharacters(in: .whitespacesAndNewlines)
            ContentUnavailableView(
                query.isEmpty ? emptyTitle(tasks)
                              : l10n.taskList.noneMatch(query),
                systemImage: query.isEmpty ? "checklist" : "magnifyingglass"
            )
        }
    }

    private func errorBanner(_ error: String, tasks: TasksModel) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
            Text(TasksModel.localizedError(error, l10n)).font(.orbitLabel).lineLimit(2)
            Spacer(minLength: 0)
            Button { tasks.errorText = nil } label: { Image(systemName: "xmark") }
                .buttonStyle(.borderless)
                .accessibilityLabel(l10n.t(OrbitL10n.Sessions.composerDismissError))
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Color.orange.opacity(0.12))
    }

    /// `Created in ‹session›`: the page is narrowed to what that session created — where its "Tasks
    /// created here" card's `View all in Tasks ›` lands. The ✕ takes only that narrowing off.
    private func creatorChip(_ creator: TaskCreatorFilter, tasks: TasksModel) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "checkmark.square").font(.orbitMeta).foregroundStyle(.secondary)
            Text(SessionCreatedTasksCopy.Words(l10n).createdIn(creator.sessionTitle))
                .font(.orbitLabel).lineLimit(1).truncationMode(.tail)
            Button { tasks.clearCreatorFilter() } label: { Image(systemName: "xmark.circle.fill") }
                .buttonStyle(.plain).foregroundStyle(.secondary)
                .accessibilityLabel(l10n.t(OrbitL10n.Projects.listRemoveCreatedInFilter))
        }
        .padding(.horizontal, 8).padding(.vertical, 4)
        .background(Color.accentColor.opacity(0.1), in: Capsule())
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
    }

    /// The same card the console shows, over the list — where a Run press is made and so where its
    /// answer belongs. A list row names no run, so `Open the run` appears only when the refusal
    /// itself named one, which it does.
    private func runConflictBanner(_ conflict: TaskRunHandoff.Conflict,
                                   tasks: TasksModel) -> some View {
        let clearPin: (() -> Void)? = conflict.taskID.map { id in
            { Task { await tasks.clearRunPin(id) } }
        }
        return TaskRunHandoffCard(conflict: conflict,
                                  onOpenRun: { model.route(to: .session($0)) },
                                  onClearPin: clearPin,
                                  onDismiss: { tasks.clearRunConflict() })
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
    }

    private func listRefreshLoop(_ tasks: TasksModel) async {
        // Debounce server-backed filter/search changes for every scope, including named lists;
        // their contents now use the same bounded page endpoint as All and No-list.
        do { try await Task.sleep(nanoseconds: 250_000_000) }
        catch { return }
        let loaded = await tasks.load()
        var lastSnapshot = loaded ? Date() : .distantPast
        while !Task.isCancelled {
            let delay: UInt64 = tasks.hasBusyTasks ? 5_000_000_000 : 15_000_000_000
            do { try await Task.sleep(nanoseconds: delay) }
            catch { return }
            // Nothing timed is read while the app cannot be seen (docs/list-freshness-design.md §4 R3).
            if !model.appVisible { continue }
            // The owner stream now applies task.changed by id. Polling the same page underneath a
            // healthy stream both duplicates that work and, on a large Ready scope, repeats its
            // aggregate query forever. Keep a slow one-minute reconciliation for count drift and
            // rolling-version gaps; reconnect also performs an immediate snapshot.
            if model.controlPlaneLive, Date().timeIntervalSince(lastSnapshot) < 60 { continue }
            let now = Date()
            let refreshCounts = tasks.countsRefreshedAt.map {
                now.timeIntervalSince($0) >= 60
            } ?? false
            if await tasks.load(refreshCounts: refreshCounts) { lastSnapshot = now }
        }
    }

    private func navigationRefreshLoop(_ tasks: TasksModel) async {
        await tasks.loadNavigation()
        var lastSnapshot = Date()
        while !Task.isCancelled {
            let busy = tasks.lists.contains { ($0.runningTasks ?? 0) > 0 }
            do { try await Task.sleep(nanoseconds: busy ? 5_000_000_000 : 15_000_000_000) }
            catch { return }
            if !model.appVisible { continue }
            if model.controlPlaneLive, Date().timeIntervalSince(lastSnapshot) < 60 { continue }
            await tasks.loadNavigation()
            lastSnapshot = Date()
        }
    }
}

#if os(iOS)
/// The complete task-list directory lives one level deeper than the drawer. This keeps the drawer
/// useful as a quick switcher while giving large workspaces a native searchable, grouped surface.
struct TaskListsDirectoryView: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let tasks: TasksModel
    /// Opened from the Tasks page's title switcher, as the Sessions page opens its workspace sheet:
    /// it offers All tasks too, and picking closes the sheet rather than popping a page.
    var inSheet = false
    @State private var query = ""

    var body: some View {
        if inSheet {
            NavigationStack {
                directory
                    .toolbar {
                        ToolbarItem(placement: .topBarTrailing) {
                            Button(l10n.t(OrbitL10n.Common.done)) { dismiss() }.fontWeight(.semibold)
                        }
                    }
            }
            .presentationDetents([.medium, .large])
        } else {
            directory
        }
    }

    private var directory: some View {
        List {
            if normalizedQuery.isEmpty {
                Section {
                    if inSheet {
                        scopeRow(.all, title: l10n.taskList.allTasks, count: nil, systemImage: "checklist")
                    }
                    scopeRow(.unlisted, title: l10n.taskList.noList, count: tasks.unlistedCount,
                             systemImage: "tray")
                }
            }

            if !matchingActiveLists.isEmpty {
                Section(l10n.t(OrbitL10n.Projects.listGroupActive)) {
                    ForEach(matchingActiveLists) { list in listRow(list, completed: false) }
                }
            }

            if !matchingCompletedLists.isEmpty {
                Section(l10n.t(OrbitL10n.Common.statusCompleted)) {
                    ForEach(matchingCompletedLists) { list in listRow(list, completed: true) }
                }
            }
        }
        .listStyle(.plain)
        .softTopEdgeEffect()
        .navigationTitle(l10n.taskList.taskListsTitle)
        .navigationBarTitleDisplayMode(inSheet ? .inline : .large)
        .searchable(text: $query, prompt: l10n.taskList.searchLists)
        .refreshable { await tasks.loadNavigation() }
        .overlay {
            if !normalizedQuery.isEmpty
                && matchingActiveLists.isEmpty
                && matchingCompletedLists.isEmpty {
                ContentUnavailableView(
                    l10n.t(OrbitL10n.Projects.listNoMatchingLists),
                    systemImage: "magnifyingglass",
                    description: Text(l10n.t(OrbitL10n.Projects.listNoListMatches, ["query": .text(normalizedQuery)]))
                )
            }
        }
        .task {
            if tasks.lists.isEmpty { await tasks.loadNavigation() }
        }
    }

    private var normalizedQuery: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    // A project's lists are reached from that project's page: their tasks are not on Tasks.
    private var matchingActiveLists: [TaskListSummary] {
        matching(tasks.switcherActiveLists)
    }

    private var matchingCompletedLists: [TaskListSummary] {
        matching(tasks.switcherCompletedLists)
    }

    private func matching(_ lists: [TaskListSummary]) -> [TaskListSummary] {
        guard !normalizedQuery.isEmpty else { return lists }
        return lists.filter { $0.title.localizedCaseInsensitiveContains(normalizedQuery) }
    }

    private func scopeRow(_ scope: TaskScope, title: String, count: Int?,
                          systemImage: String) -> some View {
        Button { open(scope) } label: {
            HStack(spacing: 12) {
                Label(title, systemImage: systemImage)
                    .foregroundStyle(.primary)
                Spacer(minLength: 8)
                if let count {
                    Text("\(count)").font(.orbitMeta).foregroundStyle(.secondary)
                }
                if tasks.scope == scope {
                    Image(systemName: "checkmark")
                        .font(.orbitMeta.weight(.semibold))
                        .foregroundStyle(Color.accentColor)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func listRow(_ list: TaskListSummary, completed: Bool) -> some View {
        let running = (list.runningTasks ?? 0) > 0
        let selected = tasks.scope == .list(list.id)
        return Button { open(.list(list.id)) } label: {
            HStack(spacing: 12) {
                Group {
                    if running {
                        ProgressView().controlSize(.mini).tint(.blue)
                    } else {
                        Image(systemName: completed ? "checkmark.circle.fill" : "circle.fill")
                            .font(.orbitMeta)
                            .foregroundStyle(completed ? Color.green : Color.secondary.opacity(0.5))
                    }
                }
                .frame(width: 20)

                Text(list.title)
                    .lineLimit(1)
                    .foregroundStyle(completed ? .secondary : .primary)
                Spacer(minLength: 8)
                Text("\(list.taskCount)")
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
                if selected {
                    Image(systemName: "checkmark")
                        .font(.orbitMeta.weight(.semibold))
                        .foregroundStyle(Color.accentColor)
                }
            }
            .padding(.vertical, 2)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityValue(l10n.t(running ? OrbitL10n.Projects.listTasksValueRunning
                                   : completed ? OrbitL10n.Projects.listTasksValueCompleted : OrbitL10n.Projects.listTasksValue,
                                   ["count": .text(String(list.taskCount))]))
    }

    /// Picking a list closes the directory onto it. The close is a pop of this page off the Tasks
    /// stack now, so the list you pick is the page underneath rather than a boolean being lowered
    /// over whatever the shell happened to be showing.
    private func open(_ scope: TaskScope) {
        model.selectedTaskID = nil
        tasks.selectScope(scope)
        if inSheet { dismiss() } else { model.taskListsDirectoryPresented = false }
    }
}

/// The directory of every named task list, pushed onto the compact Tasks stack — the
/// `.taskListsDirectory` frame. Its one entry point is the drawer's "View All Lists" row.
struct TaskListsDirectoryPage: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        if let tasks = model.tasks {
            TaskListsDirectoryView(tasks: tasks)
        } else {
            ProgressView()
        }
    }
}
#endif

private struct TaskProgressSummary: View {
    @Environment(\.l10n) private var l10n
    let overview: TaskOverview

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            ProgressView(value: Double(overview.done), total: Double(max(overview.total, 1)))
                .tint(.green)
            Text(summary)
                .font(.orbitMeta)
                .foregroundStyle(.secondary)
                .lineLimit(2)
        }
        .padding(.horizontal, 12)
        .padding(.top, 8)
        .padding(.bottom, 4)
    }

    private var summary: String {
        func count(_ n: Int) -> [String: OrbitL10n.Argument] { ["count": .text(String(n))] }
        var parts = [l10n.t(OrbitL10n.Projects.listDoneOf, ["done": .text(String(overview.done)), "total": .text(String(overview.total))]),
                     l10n.t(OrbitL10n.Projects.listOpenCount, count(overview.open + overview.inProgress))]
        if overview.running > 0 { parts.append(l10n.t(OrbitL10n.Projects.listRunningCount, count(overview.running))) }
        if overview.queued > 0 { parts.append(l10n.t(OrbitL10n.Projects.listQueuedCount, count(overview.queued))) }
        if overview.failed > 0 { parts.append(l10n.t(OrbitL10n.Projects.listFailedCount, count(overview.failed))) }
        return parts.joined(separator: " · ")
    }
}

struct TaskRowView: View {
    @Environment(\.l10n) private var l10n
    let task: TaskItem

    /// In a team the line under the title is who sees it and its state in one (board 5 ⑲).
    private var teamLine: some View {
        let words = TeamAccounts.taskWords(task)
        return TeamRowLine(standing: task.standing, status: words.status, waiting: words.waiting)
    }

    var body: some View {
        TeamRow(standing: task.standing) { row }
    }

    @ViewBuilder private var row: some View {
        #if os(iOS)
        compactRow
        #else
        HStack(spacing: 8) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(task.title).lineLimit(2)
                    if TaskListLogic.isBlocked(task) {
                        Image(systemName: "lock.fill")
                            .font(.orbitMeta)
                            .foregroundStyle(task.dependencyState == "BLOCKED_FAILED" ? .red : .secondary)
                            .help(task.dependencyState == "BLOCKED_FAILED"
                                  ? l10n.t(OrbitL10n.Projects.taskBlockedFailedTip)
                                  : l10n.taskList.waitingForPrerequisites)
                    }
                }
                accountHoldLine
                if task.standing != nil {
                    teamLine
                } else {
                    HStack(spacing: 7) {
                        TaskStatusPill(pill: TaskListLogic.pill(task, l10n: l10n))
                        Text(task.assignee?.name ?? l10n.taskList.unassigned)
                            .font(.orbitListSubtitle)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    }
                }
            }
            Spacer(minLength: 4)
            if let count = task.commentCount, count > 0 {
                Label("\(count)", systemImage: "text.bubble")
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 3)
        #endif
    }

    /// A held task's one quiet line under its title (contract §3): not while it runs or is queued, nor
    /// when the sign-in hold stands.
    @ViewBuilder
    private var accountHoldLine: some View {
        if TaskAccountHoldCopy.showsOnRow(task.accountHold, signInHold: task.hold, running: task.running == true,
                                          queued: task.queued == true), let hold = task.accountHold {
            TaskAccountHoldLine(hold: hold).workspace(task.assigneeId)
        }
    }

    #if os(iOS)
    /// The compact Session row's rhythm: the title and its time on top; below, the status pill (the
    /// web row's and the task page's) and ONE phrase — whichever is true first of waiting on you, a
    /// failed prerequisite, a running one, a scheduled start — else who it is assigned to, then its
    /// first label. The comment count is gone: the web row never showed it, and its `Label` pulled
    /// the row's separator over to its own text, leaving a stub of a line at the trailing edge.
    private var compactRow: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Text(task.title).lineLimit(1)
                Spacer(minLength: 8)
                if let time = TaskListLogic.rowTime(task) {
                    Text(time)
                        .font(.orbitMeta)
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                }
            }
            accountHoldLine
            if task.standing != nil { teamLine } else { stateLine }
        }
        .padding(.vertical, 2)
        // The separator starts under the title, whatever the row holds.
        .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
        .accessibilityElement(children: .combine)
    }

    private var stateLine: some View {
        HStack(spacing: 7) {
            TaskStatusPill(pill: TaskListLogic.pill(task, l10n: l10n))
            phrase
            if let label = task.labels?.first {
                Text(label)
                    .font(.orbitMeta.weight(.medium))
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(.quaternary, in: RoundedRectangle(cornerRadius: 5))
                    .layoutPriority(-1)
            }
            Spacer(minLength: 0)
        }
    }

    @ViewBuilder
    private var phrase: some View {
        switch TaskListLogic.rowPhrase(task) {
        case .waitingForConfirmation?:
            Text(OwnerConfirmations.Words(l10n).waitingForConfirmation)
                .font(.orbitListSubtitle.weight(.medium))
                .foregroundStyle(.orange)
                .lineLimit(1)
        case .underReview?:
            // Its report is still with its reviewer: in the same place, in the quiet tone.
            HStack(spacing: 4) {
                Image(systemName: "clock").font(.orbitMeta)
                Text(OwnerConfirmations.Words(l10n).underReview).font(.orbitListSubtitle).lineLimit(1)
            }
            .foregroundStyle(.secondary)
        case .prerequisiteCancelled?:
            HStack(spacing: 4) {
                Image(systemName: "lock.fill").font(.orbitMeta)
                Text(l10n.taskList.prerequisiteCancelled).font(.orbitListSubtitle).lineLimit(1)
            }
            .foregroundStyle(.red)
        case .waitingForPrerequisites?:
            HStack(spacing: 4) {
                Image(systemName: "lock.fill").font(.orbitMeta)
                Text(l10n.taskList.waitingForPrerequisites).font(.orbitListSubtitle).lineLimit(1)
            }
            .foregroundStyle(.secondary)
        case .starts(let local)?:
            Text(l10n.taskList.starts(local))
                .font(.orbitListSubtitle)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        case nil:
            Text(task.assignee?.name ?? l10n.taskList.unassigned)
                .font(.orbitListSubtitle)
                .foregroundStyle(.secondary)
                .lineLimit(1)
        }
    }
    #endif
}

/// Shape + color + text makes status readable without relying on color alone.
struct TaskStatusPill: View {
    let pill: TaskPill

    var body: some View {
        #if os(macOS)
        // The web's `.status-pill`: 22 high, 12 semibold, an 8pt dot (a square while in progress, a ring while open).
        HStack(spacing: 5) {
            if pill.kind == .running { SpinnerGlyph(color: color).scaleEffect(0.8).frame(width: 10, height: 10) }
            else { dot.frame(width: 8, height: 8) }
            Text(pill.label).font(.orbitLabel.weight(.semibold)).lineLimit(1)
        }
        .padding(.leading, 7)
        .padding(.trailing, 9)
        .frame(height: 22)
        .background(fill, in: Capsule())
        .foregroundStyle(ink)
        #else
        HStack(spacing: 4) {
            // The session list's spinner, not `ProgressView`: that one bridges to a UIKit activity
            // indicator that draws blank once a List row is detached and reattached (open a task,
            // come back, and a running pill had lost its spinner) — see `SpinnerGlyph`.
            if pill.kind == .running { SpinnerGlyph(color: color).scaleEffect(0.7).frame(width: 9, height: 9) }
            else { Circle().fill(color).frame(width: 6, height: 6) }
            Text(pill.label).font(.orbitMeta)
        }
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(color.opacity(0.15), in: Capsule())
        .foregroundStyle(color)
        #endif
    }

    #if os(macOS)
    @ViewBuilder private var dot: some View {
        switch pill.kind {
        case .open:       Circle().strokeBorder(OrbitTokens.Palette.text4, lineWidth: 1.5)
        case .cancelled:  Circle().strokeBorder(OrbitTokens.Palette.border, lineWidth: 1.5)
        case .inProgress: RoundedRectangle(cornerRadius: 2).fill(OrbitTokens.Palette.brand)
        default:          Circle().fill(color)
        }
    }

    private var fill: Color {
        switch pill.kind {
        case .open, .cancelled:     return OrbitTokens.Palette.fillMuted
        case .inProgress, .running: return OrbitTokens.Palette.brandTint
        default:                    return color.opacity(0.12)
        }
    }

    private var ink: Color {
        switch pill.kind {
        case .open:                 return OrbitTokens.Palette.text2
        case .cancelled:            return OrbitTokens.Palette.text3
        case .inProgress, .running: return OrbitTokens.Palette.brandStrong
        default:                    return color
        }
    }
    #endif

    private var color: Color {
        switch pill.kind {
        case .running, .inProgress: return .blue
        case .queued:               return .orange
        case .done:                 return .green
        case .open:                 return .secondary
        case .failed:               return .red
        case .cancelled:            return .gray
        }
    }
}

/// Selected task detail. Busy/blocked state is derived from detail sessions/dependencyState rather
/// than absent list-only flags, fixing duplicate Run actions on iOS.
struct TaskDetailView: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model

    var body: some View {
        if let tasks = model.tasks, let id = model.selectedTaskID {
            #if os(macOS)
            // The Mac's Tasks page opens it beside the table, as the web's panel (`MacPagePanel`).
            TaskDetailContent(tasks: tasks, taskID: id, besideTable: true).id(id)
            #else
            TaskDetailContent(tasks: tasks, taskID: id).id(id)
            #endif
        } else {
            ContentUnavailableView(l10n.t(OrbitL10n.Projects.taskSelectPrompt), systemImage: "checklist",
                                   description: Text(l10n.t(OrbitL10n.Projects.taskDetailsAppearHere)))
        }
    }
}

/// One task's detail, pushed onto the compact Tasks stack — the `.taskDetail` frame. The
/// three-column shells render the same content inline in the detail pane (`TaskDetailView`); the
/// container is what differs, not the page, so this one renders the task the frame carries instead
/// of reading a second selection back out of the stack.
struct TaskDetailPage: View {
    @Environment(AppModel.self) private var model
    let taskID: String
    /// Drawn over another page rather than as a stack frame — the wide shells' panel
    /// (`TaskOverPagePanel`). The page's task presses then replace it instead of leaving the page
    /// under it (owner decision 2026-11-12).
    var overPage = false
    /// Docked as a right sidebar beside a conversation on iPad or macOS (`docs/task-run-sidebar-design.md`).
    var docked = false
    /// The conversation beside which this task is docked, if any.
    var hereSessionID: String? = nil
    /// Closes the docked right sidebar (`✕`).
    var onClose: (() -> Void)? = nil

    var body: some View {
        if let tasks = model.tasks {
            TaskDetailContent(tasks: tasks, taskID: taskID, overPage: overPage,
                              docked: docked, hereSessionID: hereSessionID, onClose: onClose).id(taskID)
        } else {
            ProgressView()
        }
    }
}

private struct TaskDetailContent: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let tasks: TasksModel
    let taskID: String
    /// Shown over another page (see `TaskDetailPage.overPage`).
    var overPage = false
    /// The Mac's Tasks page, beside the table: the web's panel, with its top bar (the presses, ⋮ and ✕) and Runs with
    /// as chips (`macPanel`).
    var besideTable = false
    /// Docked as a right sidebar beside a conversation (see `TaskDetailPage.docked`).
    var docked = false
    /// The conversation beside which this task is docked, if any.
    var hereSessionID: String? = nil
    /// Closes the docked right sidebar (`✕`).
    var onClose: (() -> Void)? = nil

    @State private var newComment = ""
    @State private var confirmingDelete = false
    @State private var confirmingReopen = false
    @State private var showingDependencyPicker = false
    /// The Share panel, and whether the task has a public link open — what the menu's Share… says
    /// under itself. Read when the task opens; the panel hands back every change made in it.
    @State private var sharing = false
    @State private var shareRead: ShareLinkRead?
    /// Whether the page's own header is on screen; once it scrolls away the bar takes the title.
    @State private var headerOnScreen = true
    @State private var editingSchedule = false
    @State private var editingAcceptance = false
    @State private var following = false
    @State private var importingInput = false
    /// The project's record of this task's exemption from the landing check: who marked it and when
    /// (board 04 b); nil until read.
    @State private var inputToRemove: TaskInput?
    @State private var prerequisiteToRemove: TaskDependencyListRow?
    /// The reader's Graph/List choice; nil follows the component (`TaskDetailLogic.prefersGraph`).
    @State private var dependencyView: DependencyView?
    /// The run whose Why is open: the decision smart selection made for it.
    @State private var routeWhy: TaskRouteWhy?
    /// Who can see the task, in a team: the sheet its account line opens.
    @State private var audience: WorkRef?
    /// Runs with → its sheet, the plan's graph opened in place, the sheet's own file picker, and whom
    /// the comment box writes to (nil: the run while one is going).
    @State private var editingEnvelope = false
    @State private var planOpen = false
    @State private var showingEvidence = false
    @State private var importingInputInSheet = false
    @State private var composeTo: ComposeTarget?
    @Namespace private var inputPreviewNS
    @State private var inputPreviewTarget: ImagePreviewTarget?
    @State private var inputPreviewItems: [TaskInput] = []
    @Namespace private var sheetInputPreviewNS
    @State private var sheetInputPreviewTarget: ImagePreviewTarget?
    @State private var sheetInputPreviewItems: [TaskInput] = []
    /// The task card over one of the task's own runs (docs/task-run-sidebar-design.md): the branch that
    /// run works on, what is unfolded, and whether ⤢ asked for the whole page instead.
    @State fileprivate var cardSession: SessionDetail?
    @State fileprivate var cardDoneMeansShown = false
    @State fileprivate var cardActivityShown = false
    @State fileprivate var cardNoteShown = false
    @State fileprivate var cardOutputShown: String?
    @State fileprivate var cardFullPage = false

    private enum DependencyView: Hashable { case graph, list }
    private enum ComposeTarget: Hashable { case run, comment }

    /// A press that leaves this page. Opened over a page (`overPage`, owner decision 2026-11-12), a
    /// task — a dependency, the verifier — replaces the task on screen rather than stacking or
    /// switching sections; anything else takes the page down and goes where it always did.
    private func openRoute(_ route: Route) {
        if overPage {
            if case .task(let id) = route { return model.openTaskOverPage(id) }
            model.closeTaskOverPage()
        }
        model.route(to: route)
    }

    /// The project line over the title. Over a page it is the way out to the project: the task goes
    /// down and the project opens as it does from anywhere else.
    private func openTaskProject(_ id: String) {
        if overPage { model.closeTaskOverPage() }
        model.openTaskProject(id)
    }

    var body: some View {
        let loadedTask = tasks.detail?.id == taskID ? tasks.detail : nil
        let dockedHere = loadedTask.flatMap { TaskRunCardLogic.hereRun($0, path: model.nav.path, hereSessionID: hereSessionID) }
        VStack(spacing: 0) {
            if docked {
                dockedTopBar(task: loadedTask, here: dockedHere)
            }
            Group {
                if let task = loadedTask {
                    page(task)
                } else if let error = tasks.detailErrorText {
                    VStack(spacing: 12) {
                        ContentUnavailableView("Task couldn't be loaded", systemImage: "exclamationmark.triangle",
                                               description: Text(error))
                        Button(l10n.t(OrbitL10n.Common.retry)) { Task { await loadDetail() } }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    ProgressView().controlSize(.large).frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
        }
        #if os(iOS)
        // The session and project pages' bar: nothing while the page's own header shows the title,
        // then the title over a status line, centred, once it has scrolled away.
        .navigationTitle("")
        .navigationBarTitleDisplayMode(.inline)
        #else
        .navigationTitle(docked ? "" : (loadedTask?.title ?? l10n.t(OrbitL10n.Sessions.ownerRequestTask)))
        #endif
        .toolbar {
            #if os(iOS)
            if !docked {
                if !headerOnScreen, let task = tasks.detail, task.id == taskID {
                    ToolbarItem(placement: .principal) { TaskNavTitle(task: task) }
                }
            }
            #endif
            // On the Mac's Tasks page the panel's own top bar holds ⋮ (`panelTopBar`), as the web's does.
            if !docked && !macPanel, let task = loadedTask {
                ToolbarItem(placement: .primaryAction) {
                    taskActionsMenu(task, icon: "ellipsis.circle")
                }
            }
        }
        .orbitConfirmation(l10n.t(OrbitL10n.Projects.taskDeleteTitle), isPresented: $confirmingDelete) {
            Button(l10n.t(OrbitL10n.Projects.taskDeleteAction), role: .destructive) {
                Task {
                    if await tasks.deleteTask(taskID) {
                        if overPage { model.closeTaskOverPage() }
                        else if model.selectedTaskID == taskID { model.selectedTaskID = nil }
                    }
                }
            }
            .disabled(tasks.isMutating(taskID))
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) { }
        } message: {
            Text(l10n.t(OrbitL10n.Projects.taskDeleteMessage))
        }
        .task(id: taskID) {
            await loadDetail()
            // After the detail, so the panel's owner-confirmation rule has both halves of what it
            // reads: this task's criterion and status, and what a run of it is waiting on.
            await tasks.loadOwnerConfirmation(taskID)
            await tasks.loadAttribution(taskID)
            await tasks.loadEvidence(taskID)
            await tasks.loadDependencyGraph(taskID)
            if model.agents?.items.isEmpty == true { await model.agents?.load() }
            await tasks.loadNavigation()
            await model.watches?.load()
        }
        // Reopen is asked from ⋯ now; the question and its sentences are the browser's, as before.
        .orbitConfirmation(l10n.taskReopen.modalTitle, isPresented: $confirmingReopen) {
            Button(l10n.taskReopen.modalOK) {
                Task { _ = await tasks.reopen(taskID) }
            }
            .disabled(tasks.isMutating(taskID))
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) { }
        } message: {
            Text(TaskReopen.paragraphs(tasks.detail, l10n: l10n).joined(separator: "\n\n"))
        }
        .task(id: detailPollKey) { await pollBusyDetail() }
        .task(id: landingPollKey) { await pollLanding() }
        .task(id: taskID) {
            guard let baseURL = model.baseURL else { return }
            // Nil when it could not be read: the menu then says nothing rather than guessing.
            shareRead = try? await APIClient(baseURL: baseURL, tokenStore: model.tokenStore).shareLink(.task, taskID)
        }
        .sheet(item: $audience) { SessionAudienceSheet(taskID: taskID, opened: $0) }
        .sheet(isPresented: $sharing) {
            if let baseURL = model.baseURL {
                ShareSheet(kind: .task, rootID: taskID, baseURL: baseURL, tokenStore: model.tokenStore) {
                    shareRead = $0
                }
            }
        }
        .sheet(isPresented: $showingDependencyPicker) {
            let existing = Set((tasks.detail?.dependsOn ?? []).compactMap { $0.dependsOnTask?.id })
            TaskDependencyPicker(tasks: tasks, taskID: taskID, existing: existing)
        }
        .sheet(isPresented: $editingAcceptance) {
            if let task = tasks.detail, task.id == taskID {
                TaskAcceptanceSheet(current: TaskAcceptanceDraft(task: task)) { request in
                    let saved = await tasks.saveAcceptance(task.id, request)
                    if saved { model.showToast(l10n.taskDetail.acceptanceSaved) }
                    return saved
                }
            }
        }
        .sheet(isPresented: $following) {
            if let task = tasks.detail, task.id == taskID, let store = model.watches {
                TaskFollowSheet(task: task, store: store) { watch in
                    model.showToast(TaskDetailLogic.followedToast(watch, l10n: l10n))
                }
            }
        }
        .sheet(item: $routeWhy) { why in
            TaskRouteWhySheet(why: why)
        }
        .sheet(isPresented: $editingEnvelope) { envelopeSheet }
        .sheet(isPresented: $showingEvidence) {
            if let latest = tasks.evidence.last { TaskEvidenceDetails(taskID: taskID, row: latest) }
        }
        .taskInputImagePreview($inputPreviewTarget, inputs: inputPreviewItems, ns: inputPreviewNS,
                               store: model.consoleRegistry?.attachments)
        .fileImporter(isPresented: $importingInput, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            guard case .success(let urls) = result else { return }
            Task { await addInputs(urls) }
        }
    }

    /// Drawn as the web's panel: beside the Mac's task table (`besideTable`), or over a page as the web's
    /// `.project-task-panel` (`overPage`, not docked beside a conversation, owner ruling 2026-12-04 H). Never on the iPhone.
    private var macPanel: Bool {
        #if os(macOS)
        besideTable || (overPage && !docked)
        #else
        false
        #endif
    }

    /// The title: the web panel's 16 semibold (`.tdp-title`) beside the Mac's table, the page's own size elsewhere.
    private var titleFont: Font {
        #if os(macOS)
        macPanel ? .orbitProjectCardTitle : .title2.weight(.bold)
        #else
        .title2.weight(.bold)
        #endif
    }

    private var detailPollKey: String {
        let busy = tasks.detail.map(TaskListLogic.isBusy) ?? false
        return "\(taskID)|\(busy)"
    }

    /// §2.7a's cadence for the Landing section: a landing that RUNS is read every 4 s, a queued one
    /// every 15 s. The key changes when the attempt's state does, restarting the loop at the new
    /// pace — and the loop stops once the landing settles.
    private var landingPollKey: String {
        let pace = TaskLandingCopy.refetchInterval(tasks.detail?.id == taskID
            ? tasks.detail?.integration : nil)
        return "\(taskID)|\(pace.map { String($0) } ?? "none")"
    }

    private func pollLanding() async {
        while !Task.isCancelled {
            guard tasks.detail?.id == taskID,
                  let interval = TaskLandingCopy.refetchInterval(tasks.detail?.integration)
            else { return }
            do { try await Task.sleep(nanoseconds: UInt64(interval * 1_000_000_000)) }
            catch { return }
            guard tasks.detail?.id == taskID else { return }
            // A landing in flight is read at §2.7a's cadence — while the app can be seen.
            if !model.appVisible { continue }
            _ = await tasks.loadDetail(taskID)
        }
    }

    private func loadDetail() async {
        let loaded = await tasks.loadDetail(taskID)
        if !loaded, tasks.detailMissing, model.taskDetailIsOpen(taskID) {
            if overPage { model.closeTaskOverPage() }
            else { model.selectedTaskID = nil }
        }
    }

    /// Pull to refresh: the detail and every read beside it.
    private func reload() async {
        await loadDetail()
        await tasks.loadOwnerConfirmation(taskID)
        await tasks.loadAttribution(taskID)
        await tasks.loadEvidence(taskID)
        await tasks.loadDependencyGraph(taskID)
        await model.watches?.load()
    }

    private func pollBusyDetail() async {
        // This task fires when the detail's busy flag flips — which is exactly when a run ended its
        // turn, and therefore when the owner may have just been asked something. The read is what
        // turns that into the card's pointer rather than into a stale `Confirm done`.
        await tasks.loadOwnerConfirmation(taskID)
        // The same moment is when a run that just stopped has submitted its evidence.
        await tasks.loadEvidence(taskID)
        guard let task = tasks.detail, task.id == taskID, TaskListLogic.isBusy(task) else { return }
        while !Task.isCancelled {
            do { try await Task.sleep(nanoseconds: 4_000_000_000) }
            catch { return }
            guard model.taskDetailIsOpen(taskID) else { return }
            // A run in flight is read every 4 s — while the app can be seen (§4 R3).
            if !model.appVisible { continue }
            _ = await tasks.loadDetail(taskID)
            guard let current = tasks.detail, TaskListLogic.isBusy(current) else { return }
        }
    }

    /// The docked right sidebar's pinned top bar (`Task`, `⤢`, `⋯`, `✕`), matching the web column's
    /// `.tdp-compact-bar` (`docs/task-run-sidebar-design.md`).
    private func dockedTopBar(task: TaskItem?, here: SessionRef?) -> some View {
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                Text(cardWords.kicker)
                    .font(.orbitLabel.weight(.medium))
                    .foregroundStyle(.secondary)
                Spacer(minLength: 8)
                if task != nil, here != nil {
                    Button { cardFullPage.toggle() } label: {
                        Image(systemName: cardFullPage
                              ? "arrow.down.right.and.arrow.up.left"
                              : "arrow.up.left.and.arrow.down.right")
                            .font(.orbitLabel.weight(.medium))
                            .foregroundStyle(.secondary)
                            .frame(width: 28, height: 28)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help(l10n.t(cardFullPage ? OrbitL10n.Projects.taskShowCompactCard : OrbitL10n.Projects.taskOpenFullPage))
                    .accessibilityLabel(l10n.t(cardFullPage ? OrbitL10n.Projects.taskShowCompactCard : OrbitL10n.Projects.taskOpenFullPage))
                }
                if let task {
                    taskActionsMenu(task, icon: "ellipsis")
                        .help(l10n.t(OrbitL10n.Projects.taskActions))
                }
                Button {
                    if let onClose { onClose() } else { model.closeTaskOverPage() }
                } label: {
                    Image(systemName: "xmark")
                        .font(.orbitLabel.weight(.medium))
                        .foregroundStyle(.secondary)
                        .frame(width: 28, height: 28)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .keyboardShortcut(.cancelAction)
                .help(l10n.t(OrbitL10n.Common.close))
                .accessibilityLabel(l10n.t(OrbitL10n.Common.close))
            }
            .padding(.leading, 16)
            .padding(.trailing, 10)
            #if os(iOS)
            .frame(height: 52)
            .background(Color(uiColor: .systemBackground))
            #else
            .padding(.top, 8)
            .padding(.bottom, 6)
            #endif
            Divider()
        }
    }

    private func taskActionsMenu(_ task: TaskItem, icon: String) -> some View {
        let shareStatus = SharePanel.menuStatus(shareRead, l10n: l10n)
        return OrbitMenu(align: .trailing, minWidth: 220) {
            OrbitMenuSection {
                // The presses a stopped task's header no longer draws, and the two that used to
                // be blocks of their own (docs/mocks/task-detail-agent-first, board 05).
                if TaskReopen.isOffered(task) {
                    OrbitMenuAction(l10n.taskReopen.actionLabel, systemImage: "arrow.uturn.backward",
                                    disabled: tasks.isMutating(taskID)) {
                        confirmingReopen = true
                    }
                }
                if (task.status == .done || task.status == .cancelled) && !TaskJudgment.isGateRow(task) {
                    OrbitMenuAction(l10n.taskDetail.runAgain, systemImage: "arrow.clockwise",
                                    disabled: !canStart(task) || tasks.isMutating(taskID)) {
                        Task { _ = await tasks.execute(task.id) }
                    }
                }
                OrbitMenuAction(l10n.taskDetail.followTask, systemImage: "eye", disabled: model.watches == nil) {
                    following = true
                }
                if !TaskDetailLogic.hasDependencies(task) {
                    OrbitMenuAction(l10n.taskDetail.addPrerequisite, systemImage: "plus.circle",
                                    disabled: tasks.isMutating(taskID)) {
                        showingDependencyPicker = true
                    }
                }
            }
            OrbitMenuSection {
                // Two words for two links (docs/share-links-design.md §8). Copy Link is the
                // signed-in address, for yourself; Share… is the public read-only link, and
                // says under itself whether one is open. Copy as Markdown needs neither.
                if let url = model.taskWebURL(taskID) {
                    OrbitMenuAction(l10n.t(OrbitL10n.Settings.sharedLinksCopyLinkTitle), systemImage: "link") {
                        PlatformPasteboard.copyString(url.absoluteString)
                        PlatformHaptics.success()
                        model.showToast(l10n.t(OrbitL10n.Settings.sharedLinksLinkCopied))
                    }
                }
                OrbitMenuAction(l10n.t(OrbitL10n.Settings.shareMenuAction), systemImage: "globe",
                                trailing: shareStatus.map { .text($0, tone: .ok) }) {
                    sharing = true
                }
                if let url = model.taskWebURL(taskID) {
                    OrbitMenuAction(l10n.t(OrbitL10n.Settings.shareCopyAsMarkdown), systemImage: "doc.plaintext") {
                        PlatformPasteboard.copyString(ShareMarkdown.task(task, link: url.absoluteString, l10n: l10n))
                        PlatformHaptics.success()
                        model.showToast(l10n.t(OrbitL10n.Settings.shareMarkdownCopied))
                    }
                }
            }
            // Setting the status by hand starts nothing and confirms nothing, so it is held
            // here rather than beside the presses under the title — where, on a task its
            // owner confirms, it read as a second `Confirm done`.
            if task.status != .done {
                OrbitMenuSection {
                    OrbitMenuAction(l10n.t(OrbitL10n.Sessions.ownerRequestMarkDone), systemImage: "checkmark", disabled: tasks.isMutating(taskID)) {
                        Task { await tasks.setStatus(task.id, .done) }
                    }
                }
            }
            OrbitMenuSection {
                OrbitMenuAction(l10n.t(OrbitL10n.Projects.taskDeleteAction), systemImage: "trash", role: .destructive,
                                disabled: tasks.isMutating(taskID)) {
                    confirmingDelete = true
                }
            }
        } label: { isOpen in
            #if os(macOS)
            // Beside the Mac's task table, the web panel's ⋮: upright, 32pt, in the second ink.
            MacMenuIconTrigger(systemImage: icon, isOpen: isOpen, size: docked ? 28 : (macPanel ? 32 : 30), cornerRadius: 8,
                               font: docked ? .orbitLabel.weight(.medium) : .orbitGlyph,
                               foreground: docked || macPanel ? OrbitTokens.Palette.text2 : OrbitTokens.Palette.text1)
                .rotationEffect(.degrees(macPanel ? 90 : 0))
            #else
            if docked {
                Image(systemName: icon)
                    .font(.orbitLabel.weight(.medium))
                    .foregroundStyle(.secondary)
                    .frame(width: 28, height: 28)
                    .contentShape(Rectangle())
            } else {
                Image(systemName: icon)
            }
            #endif
        }
        .accessibilityLabel(l10n.t(OrbitL10n.Projects.taskActions))
    }

    // MARK: the page

    /// Opened from one of the task's own runs, the task card (`TaskRunCardLogic.hereRun`); anywhere
    /// else, or once ⤢ asked for it, the whole page.
    @ViewBuilder
    private func page(_ task: TaskItem) -> some View {
        if !cardFullPage, let here = TaskRunCardLogic.hereRun(task, path: model.nav.path, hereSessionID: hereSessionID) {
            runCard(task, here)
        } else {
            fullPage(task)
        }
    }

    /// The web's `TaskDetailPanel`, block for block and in its order since the page leads with the
    /// agent's work (docs/mocks/task-detail-agent-first, boards 04–05): the head and its presses,
    /// [the check that settles the row], Now, Delivered, [Landing], Done means, the brief, In the plan,
    /// Runs with, [Inputs], [Attribution], [Followed by], Activity — and the comment box, which stays
    /// on screen. A bracketed block is drawn only when it has something to say.
    private func fullPage(_ task: TaskItem) -> some View {
        List {
            ForEach(TaskDetailPageListLogic.rows(
                hasVerifier: TaskJudgment.isGateRow(task) || task.verifier != nil,
                hasLiveRun: TaskDetailLogic.liveRun(task) != nil,
                hasEvidence: tasks.evidence.last != nil,
                hasLanding: TaskLandingLogic.status(task.integration,
                                                    taskStatus: task.status.rawValue, l10n: l10n) != nil,
                hasDependencies: TaskDetailLogic.hasDependencies(task),
                hasInputs: !(task.attachments ?? []).isEmpty,
                hasAttribution: tasks.attribution.map {
                    TaskDetailLogic.attributionNeedsCard($0, projectId: task.projectId)
                } ?? false,
                hasFollowers: hasFollowers(task))) { row in
                pageRow(task, row)
            }
        }
        .taskPageListStyle()
        .dockedListBackdrop(docked)
        #if os(macOS)
        .safeAreaInset(edge: .top, spacing: 0) {
            if macPanel { panelTopBar(task) }
        }
        #endif
        .safeAreaInset(edge: .bottom) { composer(task) }
        .refreshable { await reload() }
    }

    #if os(macOS)
    /// The web panel's first row (`.tdp-toolbar`): the project on the left; on the right the presses — the owner's,
    /// then Run now (or the way into the run going) as the web's primary button, its reason on hover — then ⋮ and ✕.
    private func panelTopBar(_ task: TaskItem) -> some View {
        let row = actionRow(task)
        return HStack(spacing: 4) {
            if let project = task.project { projectLine(project) }
            Spacer(minLength: 8)
            if let leading = row.leading { panelLeading(leading, task) }
            if let trailing = row.trailing { panelTrailing(trailing, task) }
            taskActionsMenu(task, icon: "ellipsis")
                .fixedSize()
                .help(l10n.t(OrbitL10n.Sessions.listMoreActions))
            Button {
                if overPage { model.closeTaskOverPage() } else { model.selectedTaskID = nil }
            } label: {
                Image(systemName: "xmark")
                    .font(.orbitGlyph)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .frame(width: 32, height: 32)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .keyboardShortcut(overPage ? KeyboardShortcut.cancelAction : nil)
            .accessibilityLabel(l10n.t(OrbitL10n.Common.close))
            .help(l10n.t(OrbitL10n.Common.close))
        }
        .frame(minHeight: 32)
        // Beside the table the panel reaches the window's top (MacPagePanel.taskSplit), so the card's own gap comes
        // first; over a page the floating card already starts that gap down (`TaskOverPagePanel`).
        .padding(.top, (overPage ? 0 : OrbitTokens.Space.panelGap) + 12)
        .padding(.leading, 20)
        .padding(.trailing, 12)
        .padding(.bottom, -1)
        .background(OrbitTokens.Palette.bgBase)
    }

    @ViewBuilder
    private func panelLeading(_ leading: TaskDetailActionRow.Leading, _ task: TaskItem) -> some View {
        switch leading {
        case .waitingForConfirmation(let sessionID):
            Button(waitingOnAnother(task) ?? OwnerConfirmations.Words(l10n).waitingForConfirmation) { openRoute(.session(sessionID)) }
                .buttonStyle(MacWebButtonStyle(kind: .link))
        case .underReview(let sessionID):
            Button(OwnerConfirmations.Words(l10n).underReview) { openRoute(.session(sessionID)) }
                .buttonStyle(MacWebButtonStyle(kind: .link))
        case .confirmDone:
            Button(OwnerConfirmations.Words(l10n).confirmAction) { Task { _ = await tasks.confirmOwner(task.id) } }
                .buttonStyle(MacWebButtonStyle())
                .disabled(tasks.isMutating(task.id) || confirmsElsewhere(task) != nil)
                .help(confirmsElsewhere(task)?.said ?? "")
        }
    }

    @ViewBuilder
    private func panelTrailing(_ trailing: TaskDetailActionRow.Trailing, _ task: TaskItem) -> some View {
        let hint = canStart(task) ? TaskDetailLogic.runNowHint(task, l10n: l10n) : runDisabledHint(task)
        switch trailing {
        case .openRun(let sessionID):
            Button { if let sessionID { openRoute(.session(sessionID)) } } label: {
                Label(TaskRunHandoff.Words(l10n).openTheRun, systemImage: "arrow.right")
            }
            .buttonStyle(MacWebButtonStyle(kind: .primary))
            .disabled(sessionID == nil)
        case .runNow, .retry, .gate:
            Button { Task { _ = await tasks.execute(task.id) } } label: {
                Label(trailing == .gate ? l10n.taskJudgment.gateActionLabel
                      : trailing == .retry ? l10n.t(OrbitL10n.Common.retry) : l10n.taskDetail.runNow,
                      systemImage: trailing == .gate ? "checkmark.shield"
                      : trailing == .retry ? "arrow.clockwise" : "play.circle")
            }
            .buttonStyle(MacWebButtonStyle(kind: .primary))
            .disabled(!canStart(task) || tasks.isMutating(task.id))
            .help(hint ?? "")
        }
    }
    #endif

    /// One block of the task page. Which blocks are in the array is the logic's; this draws the one
    /// it was handed, so the List's ForEach closure holds no branch of its own.
    @ViewBuilder
    private func pageRow(_ task: TaskItem, _ row: TaskDetailPageListRow) -> some View {
        switch row {
        case .header:
            Section {
                header(task)
                    .onAppear { headerOnScreen = true }
                    .onDisappear { headerOnScreen = false }
                banners(task)
                actions(task)
            }
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
        case .verifier:
            verifierSection(task)
        case .now:
            if let run = TaskDetailLogic.liveRun(task) {
                #if os(macOS)
                if macPanel { webNowSection(task, run) } else { nowSection(task, run) }
                #else
                nowSection(task, run)
                #endif
            }
        case .evidence:
            if let latest = tasks.evidence.last { evidenceSection(task, latest) }
        case .landing:
            if let landing = TaskLandingLogic.status(task.integration, taskStatus: task.status.rawValue, l10n: l10n) {
                landingSection(landing, task: task)
            }
        case .acceptance:
            acceptanceSection(task)
        case .brief:
            briefSection(task)
        case .plan:
            planSection(task)
        case .runsWith:
            runsWithSection(task)
        case .inputs:
            inputsSection(task, addFile: { importingInput = true })
        case .attribution:
            if tasks.attribution != nil {
                attributionSection(task)
            }
        case .followedBy:
            #if os(macOS)
            if macPanel { webFollowedBySection(task) } else { followedBySection(task) }
            #else
            followedBySection(task)
            #endif
        case .activity:
            #if os(macOS)
            if macPanel { webActivitySection(task) } else { activitySection(task) }
            #else
            activitySection(task)
            #endif
        }
    }

    private func header(_ task: TaskItem) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            // The project it is filed under — the web panel's line over the title. A project's tasks
            // are not listed on Tasks, so a task opened from a link names its project, and says so
            // when that project was cancelled — and that, then, no door starts this task.
            if let project = task.project {
                if !macPanel { projectLine(project) }
                if project.status == ProjectStatus.cancelled.rawValue {
                    Text(l10n.taskDetail.projectCancelledNote)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Text(task.title)
                .font(titleFont)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            accountLine(task)
            // The browser's status line: one status (with how long a run has been going), who has the
            // task, and what its newest run is on. When it was filed is on the Activity timeline.
            HStack(spacing: 8) {
                TaskStatusPill(pill: TaskDetailLogic.headPill(task, l10n: l10n))
                if let assignee = task.assignee {
                    HStack(spacing: 5) {
                        TaskAvatar(name: assignee.name)
                        Text(assignee.name ?? l10n.taskList.unassigned).lineLimit(1)
                    }
                }
                if let ranOn = (task.sessions ?? []).first(where: { $0.model != nil })?.model {
                    Text(runModelName(ranOn, task)).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            .font(.orbitSubtext)
            // Where a task forked from a session took its checkout from (SR18), in the server's
            // own words. Absent on an older server.
            if let fork = task.forkSource {
                Text(fork)
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("task-fork-source")
            }
            // No account that could run it can run now (contract §3): Held, why, and where to fix it.
            if let hold = task.accountHold {
                TaskAccountHoldNote(hold: hold).workspace(task.assigneeId)
            }
            // How this row is judged, which nothing else on the page said.
            if let chip = TaskJudgment.chip(task, inTeam: model.accounts.team != nil, l10n: l10n) { judgmentChip(chip) }
        }
        // In the Mac's panel the title follows its head row as closely as the web's (`.tdp-title`): with the inset
        // list's own top margin, the 4 over it and the bar's 2 under it put it 7pt under the web's. Under the head the
        // panel's first section (Now, or Done means) keeps the web's distance with 3pt more than the list's 4.
        .listRowInsets(EdgeInsets(top: macPanel ? 0 : 4, leading: 4, bottom: macPanel ? 7 : 4, trailing: 4))
    }

    private func projectLine(_ project: TaskProjectRef) -> some View {
        // Over that project's page (a row of it opened this task) it is the way back down to it.
        Button { openTaskProject(project.id) } label: {
            HStack(spacing: 5) {
                Image(systemName: AppSection.projects.systemImage)
                Text(project.title).lineLimit(1)
                if project.status == ProjectStatus.cancelled.rawValue {
                    Text(ProjectStatus.cancelled.label)
                        .font(.orbitMeta.weight(.semibold))
                        .foregroundStyle(Color.secondary)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 1)
                        .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(Color.secondary.opacity(0.4),
                                                                                lineWidth: 0.5))
                }
            }
            .font(.orbitLabel)
            .foregroundStyle(Color.accentColor)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    /// The account the task is in and who sees it there, which whoever is in charge changes (web `WorkAccessMenu`);
    /// anybody else reads it, with who that is. Nothing for a person in no team.
    @ViewBuilder
    private func accountLine(_ task: TaskItem) -> some View {
        let accounts = model.accounts
        if accounts.several {
            let reader = accounts.reader(model.user)
            HStack(spacing: 8) {
                PageAccountChip()
                if let standing = task.standing {
                    if TeamAccounts.shares(role: accounts.role, standing: standing, reader: reader)
                        || TeamAccounts.handsOver(role: accounts.role, standing: standing, reader: reader) {
                        SessionAudienceButton(task: task) { audience = $0 }
                    } else if standing.visibility == .team {
                        AudienceLabel(visibility: .team)
                            .font(.orbitLabel.weight(.medium)).foregroundStyle(.secondary)
                            .accessibilityIdentifier("task-audience-label")
                    }
                    if TeamAccounts.waitsOnAnother(standing, reader: reader) {
                        TeamRowLine(standing: standing).environment(\.workScope, .team)
                    }
                }
            }
        }
    }

    /// The judgment chip: a gate row reads apart from the method chips, because it says something
    /// different in kind — not which method settles the row, but that no run of it can.
    private func judgmentChip(_ chip: TaskJudgmentChip) -> some View {
        HStack(spacing: 4) {
            Image(systemName: chip.isGate ? "checkmark.shield" : "checkmark.seal")
                .foregroundStyle(chip.isGate ? Color.orange : Color.green)
            // One line, as on the web: a narrow width cuts the method short rather than wrapping the chip.
            Text(chip.text).foregroundStyle(chip.isGate ? Color.orange : Color.secondary)
                .lineLimit(1).truncationMode(.tail)
        }
        .font(.orbitLabel)
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .overlay(Capsule().strokeBorder((chip.isGate ? Color.orange : Color.secondary).opacity(0.35), lineWidth: 0.5))
        .background(chip.isGate ? Color.orange.opacity(0.1) : Color.clear, in: Capsule())
    }

    /// The task's Landing section, in the web's `LandTaskStatus` words: the badge, the generation,
    /// the step it is on or stopped at, the reason, and the six facts — then the one way into the
    /// segment's landing session.
    private func landingSection(_ status: TaskLandingStatus, task: TaskItem) -> some View {
        Section(TaskLandingCopy.Words(l10n).landingSection) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    if let badge = status.badge {
                        Text(badge.label)
                            .font(.orbitLabel.weight(.semibold))
                            .foregroundStyle(ink(badge.tone))
                            .padding(.horizontal, 8).padding(.vertical, 2)
                            .background(ink(badge.tone).opacity(0.14), in: Capsule())
                    }
                    if let generation = status.generation {
                        Text(TaskLandingCopy.Words(l10n).generation(generation))
                            .font(.orbitMeta).foregroundStyle(.secondary)
                    }
                    if let step = status.step {
                        Text(step).font(.orbitMeta).foregroundStyle(.secondary)
                            .lineLimit(2)
                    }
                }
                if let legacy = status.legacy {
                    Text(legacy).font(.orbitMeta).foregroundStyle(.secondary)
                }
                if let noReport = status.noReport {
                    Text(noReport).font(.orbitMeta.weight(.semibold)).foregroundStyle(.orange)
                }
                if let reason = status.reason {
                    Text(reason).font(.orbitMeta).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let receipt = status.receipt {
                    Text(receipt).font(.orbitMeta).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let job = task.integration?.landTask, let pullRequest = job.pullRequest {
                    LandingPullRequestBlock(pullRequest: pullRequest, main: TaskLandingLogic.branch(job.targetRef))
                }
                if !status.facts.isEmpty {
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(status.facts, id: \.label) { fact in
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Text(fact.label)
                                    .font(.orbitMeta).foregroundStyle(.secondary)
                                    .frame(width: 92, alignment: .leading)
                                Text(fact.value)
                                    .font(.orbitMeta.monospacedDigit())
                                    .lineLimit(1).truncationMode(.middle)
                            }
                        }
                    }
                    .padding(.top, 2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func ink(_ tone: String) -> Color {
        switch tone {
        case "amber": return .orange
        case "blue": return .blue
        case "green": return .green
        case "red": return .red
        default: return .secondary
        }
    }

    /// What went wrong the last time, above the presses it is about.
    @ViewBuilder
    private func banners(_ task: TaskItem) -> some View {
        if let error = tasks.detailErrorText {
            detailErrorBanner(error, canRetry: true)
        }
        if let error = tasks.errorText { detailErrorBanner(error) }
        if let conflict = tasks.runConflict {
            // Offered only when the refusal named the task — clearing a pin edits the TASK, so
            // without one there is nothing for the button to act on.
            let clearPin: (() -> Void)? = conflict.taskID.map { id in
                { Task { await tasks.clearRunPin(id) } }
            }
            TaskRunHandoffCard(conflict: conflict,
                               onOpenRun: { openRoute(.session($0)) },
                               onClearPin: clearPin,
                               onDismiss: { tasks.clearRunConflict() })
        }
    }

    // MARK: actions

    private func actionRow(_ task: TaskItem) -> TaskDetailActionRow {
        let read = tasks.ownerConfirmation?.taskId == task.id ? tasks.ownerConfirmation : nil
        let owner = OwnerConfirmations.panelAction(
            read,
            taskIsOwnerConfirmed: task.completionCriterion == OwnerConfirmations.ownerConfirmedCriterion,
            taskUnsettled: task.status == .open || task.status == .inProgress,
            taskHasRuns: !(task.sessions ?? []).isEmpty)
        // The detail carries the task's sessions, so when a run has it this knows WHICH one and
        // links straight there. The live run wins over `status`, which lags.
        return TaskDetailLogic.actionRow(owner: owner, status: task.status,
                                         gate: TaskJudgment.isGateRow(task), entry: TaskRunHandoff.entry(for: task, l10n: l10n))
    }

    /// At most two presses, each half the row and on one line: the one that concludes the task on
    /// the left, the one that moves it forward on the right. The pointer to a waiting run's card is
    /// too long to share the row, so in that one state the two stack.
    @ViewBuilder
    private func actions(_ task: TaskItem) -> some View {
        // Beside the Mac's table the presses are the top bar's (`panelTopBar`), as the web's are.
        let row = macPanel ? TaskDetailActionRow(leading: nil, trailing: nil) : actionRow(task)
        // A task that starts when its condition holds says so where a task says why it has not started
        // (docs/condition-triggers-design.md §6.2): "Waiting for: 3 or more OSDs are in", and the newest reading.
        if let waiting = ConditionDisplay.taskWaiting(task.startWhen, now: Date(), l10n: l10n) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: "gauge.with.dots.needle.33percent").foregroundStyle(Color.accentColor)
                VStack(alignment: .leading, spacing: 2) {
                    Text(waiting.line).font(.orbitSubtext)
                    if let reading = waiting.reading {
                        Text(reading).font(.orbitLabel).foregroundStyle(.secondary)
                    }
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("task-waiting-line")
            .listRowInsets(EdgeInsets(top: 8, leading: 0, bottom: 4, trailing: 0))
        }
        if !row.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                if let answerer = confirmsElsewhere(task) { AnswersToStrip(answerer: answerer) }
                if row.stacked {
                    if let leading = row.leading { leadingButton(leading, task) }
                    if let trailing = row.trailing { trailingButton(trailing, task, prominent: false) }
                } else {
                    HStack(spacing: 10) {
                        if let leading = row.leading { leadingButton(leading, task) }
                        if let trailing = row.trailing { trailingButton(trailing, task, prominent: true) }
                    }
                }
                // Why the press cannot be taken, or — when it can — that it is the task's only start; a
                // live run's button already says where it goes.
                if let trailing = row.trailing, !isOpenRun(trailing),
                   let hint = canStart(task) ? TaskDetailLogic.runNowHint(task, l10n: l10n) : runDisabledHint(task) {
                    Text(hint).font(.orbitLabel).foregroundStyle(.secondary)
                        #if os(iOS)
                        .padding(.horizontal, 16)   // clear of the card's round corner, which cuts the row's last line
                        #endif
                }
            }
            .labelStyle(ActionRowLabelStyle())
            .listRowInsets(EdgeInsets(top: 8, leading: 0, bottom: 4, trailing: 0))
        }
    }

    private func isOpenRun(_ trailing: TaskDetailActionRow.Trailing) -> Bool {
        if case .openRun = trailing { return true }
        return false
    }

    private func canStart(_ task: TaskItem) -> Bool {
        TaskListLogic.canStart(task, assigneeHasRunner: assigneeHasRunner(task))
    }

    /// The owner's confirmation, for a task an OWNER_CONFIRMED criterion settles: a pointer to the
    /// card while a run of it is waiting on the owner, `Confirm done` when no run is — one state, one
    /// place to answer (`OwnerConfirmations.panelAction`). Or, on a stopped task, the way back.
    @ViewBuilder
    private func leadingButton(_ leading: TaskDetailActionRow.Leading, _ task: TaskItem) -> some View {
        switch leading {
        case .waitingForConfirmation(let sessionID):
            let another = waitingOnAnother(task)
            let button = Button { openRoute(.session(sessionID)) } label: {
                Label(another ?? OwnerConfirmations.Words(l10n).waitingForConfirmation, systemImage: "arrow.turn.down.right")
                    .lineLimit(1)
                    .frame(maxWidth: .infinity)
            }
            .controlSize(.large)
            // Orange asks the reader, and this asks somebody else.
            if another == nil {
                button.buttonStyle(.borderedProminent).tint(.orange)
            } else {
                button.buttonStyle(.bordered)
            }
        case .underReview(let sessionID):
            // The same way to the card while its report is still with its reviewer — not orange:
            // nobody is asking the owner yet (contract §5 N3).
            Button { openRoute(.session(sessionID)) } label: {
                Label(OwnerConfirmations.Words(l10n).underReview, systemImage: "clock")
                    .lineLimit(1)
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .controlSize(.large)
        case .confirmDone:
            Button { Task { _ = await tasks.confirmOwner(task.id) } } label: {
                Label(OwnerConfirmations.Words(l10n).confirmAction, systemImage: "checkmark.seal")
                    .lineLimit(1)
                    .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .controlSize(.large)
            .disabled(tasks.isMutating(task.id) || confirmsElsewhere(task) != nil)
        }
    }

    /// Whose confirmation the task waits for, where it is not the reader's to give.
    private func confirmsElsewhere(_ task: TaskItem) -> CardAnswerer? {
        actionRow(task).leading == .confirmDone ? answersElsewhere(task) : nil
    }

    /// "Waiting on Mei", where what the task waits for is another member's to give.
    private func waitingOnAnother(_ task: TaskItem) -> String? {
        TeamAccounts.waitingOnAnother(task.standing, reader: model.accounts.reader(model.user))
    }

    /// The same for one of its runs, where that run waits on a person.
    private func waitingOnAnother(_ run: SessionRef, _ task: TaskItem) -> String? {
        run.waitingOn == .person ? waitingOnAnother(task) : nil
    }

    private func runFacts(_ run: SessionRef, _ task: TaskItem) -> SessionDisplayFacts {
        run.displayFacts(asksAnother: waitingOnAnother(task) != nil)
    }

    private func answersElsewhere(_ task: TaskItem) -> CardAnswerer? {
        let reader = model.accounts.reader(model.user)
        guard let decider = TeamAccounts.decider(of: task.standing, role: model.accounts.role, reader: reader),
              let said = TeamAccounts.answersTo(decider, reader: reader) else { return nil }
        return CardAnswerer(said: said, waitingOn: TeamAccounts.waitingOn(decider, reader: reader),
                            person: reader?.members?.member(decider.userId))
    }

    /// The press that moves the task forward: into its live run when one is going, else the run it
    /// can start. A gate row's button says what it cannot do rather than naming the press it will
    /// not take.
    @ViewBuilder
    private func trailingButton(_ trailing: TaskDetailActionRow.Trailing, _ task: TaskItem,
                                prominent: Bool) -> some View {
        let busy = tasks.isMutating(task.id)
        let button = Group {
            switch trailing {
            case .openRun(let sessionID):
                Button { if let sessionID { openRoute(.session(sessionID)) } } label: {
                    Label(TaskRunHandoff.Words(l10n).openTheRun, systemImage: "arrow.right")
                        .lineLimit(1)
                        .frame(maxWidth: .infinity)
                }
                .disabled(sessionID == nil)
            case .runNow, .retry:
                Button { Task { _ = await tasks.execute(task.id) } } label: {
                    Label(trailing == .retry ? l10n.t(OrbitL10n.Common.retry) : l10n.taskDetail.runNow,
                          systemImage: trailing == .retry ? "arrow.clockwise" : "play.fill")
                        .lineLimit(1)
                        .frame(maxWidth: .infinity)
                }
                .disabled(!canStart(task) || busy)
            case .gate:
                Button { Task { _ = await tasks.execute(task.id) } } label: {
                    Label(l10n.taskJudgment.gateActionLabel, systemImage: "checkmark.shield")
                        .lineLimit(1)
                        .frame(maxWidth: .infinity)
                }
                .disabled(!canStart(task) || busy)
            }
        }
        .controlSize(.large)
        if prominent {
            button.buttonStyle(.borderedProminent)
        } else {
            button.buttonStyle(.bordered)
        }
    }

    private func assigneeHasRunner(_ task: TaskItem) -> Bool {
        if let summary = tasks.item(task.id), summary.assignee?.id == task.assignee?.id,
           summary.assignee?.runner?.id != nil {
            return true
        }
        guard let id = task.assignee?.id else { return false }
        return model.agents?.agent(id)?.runnerId != nil
    }

    private func runDisabledHint(_ task: TaskItem) -> String? {
        // Asked first, like the browser's: a gate row is not waiting for a prerequisite or a
        // workspace, and telling it about one would describe a press it was never going to take.
        if TaskJudgment.isGateRow(task) { return TaskJudgment.gateHint(task.verificationState, l10n: l10n) }
        if TaskListLogic.isBlocked(task) {
            return task.dependencyState == "BLOCKED_FAILED"
                ? l10n.t(OrbitL10n.Projects.taskRunBlockedFailed)
                : l10n.t(OrbitL10n.Projects.taskRunBlocked)
        }
        if TaskListLogic.isBusy(task) { return l10n.t(OrbitL10n.Projects.taskRunBusy) }
        if task.assignee == nil { return l10n.t(OrbitL10n.Projects.taskRunUnassigned) }
        if !assigneeHasRunner(task) { return l10n.t(OrbitL10n.Projects.taskRunNoRunner) }
        return nil
    }

    // MARK: now, delivered

    /// What the agent is doing now: the run that is going and the position it last reported
    /// (`task_progress_report`). The card is the way into the run, as the header's press is.
    private func nowSection(_ task: TaskItem, _ run: SessionRef) -> some View {
        let agentName = run.agent?.name ?? task.assignee?.name
        let name = agentName ?? l10n.t(OrbitL10n.Projects.taskTheAgent)
        let progress = TaskDetailLogic.progress(task)
        return Section {
            Button { openRoute(.session(run.id)) } label: {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 10) {
                        TaskAvatar(name: name)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(run.taskRunState == .running ? l10n.taskDetail.isWorking(agentName) : sessionLabel(run, task))
                                .font(.orbitSubtext.weight(.semibold))
                                .foregroundStyle(Color.primary)
                            Text(nowSubline(run, task))
                                .font(.orbitLabel)
                                .foregroundStyle(Color.secondary)
                                .lineLimit(1)
                        }
                        Spacer(minLength: 0)
                        Image(systemName: "chevron.right")
                            .font(.orbitLabel.weight(.semibold))
                            .foregroundStyle(Color.secondary.opacity(0.7))
                    }
                    if let progress {
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            if let step = TaskDetailLogic.progressStep(progress, l10n: l10n) {
                                Text(step).font(.orbitSubtext.weight(.semibold)).foregroundStyle(Color.primary)
                            }
                            if let phase = progress.phase {
                                Text(phase).font(.orbitSubtext).foregroundStyle(Color.secondary).lineLimit(2)
                            }
                        }
                        if let fraction = TaskDetailLogic.progressFraction(progress) {
                            ProgressView(value: fraction).tint(.accentColor)
                        }
                        if let message = progress.message {
                            Text(message)
                                .font(.orbitSubtext)
                                .foregroundStyle(Color.primary)
                                .fixedSize(horizontal: false, vertical: true)
                                .padding(8)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 8))
                        }
                        if let at = progress.lastProgressAt, let ago = RelativeTime.format(at) {
                            Text(l10n.taskDetail.lastProgress(l10n.agoWords(ago))).font(.orbitLabel).foregroundStyle(Color.secondary)
                        }
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        } header: {
            sectionHeader(l10n.taskDetail.nowHeading)
        }
    }

    /// `Started 7m ago · Opus 5.5`.
    private func nowSubline(_ run: SessionRef, _ task: TaskItem) -> String {
        [run.createdAt.flatMap { RelativeTime.format($0) }.map { l10n.taskDetail.startedAt(l10n.agoWords($0)) },
         run.model.map { runModelName($0, task) }]
            .compactMap { $0 }
            .joined(separator: " · ")
    }

    /// What the work delivered, and on what grounds: the newest evidence version and its decision.
    private func evidenceSection(_ task: TaskItem, _ row: TaskEvidenceRevision) -> some View {
        let outcome = TaskDetailLogic.evidenceOutcome(row, l10n: l10n)
        let tint: Color = outcome.accepted == true ? .green : outcome.accepted == false ? .orange : .secondary
        let decided = TaskDetailLogic.evidenceDecidedLine(row, when: { $0.flatMap { RelativeTime.format($0) }.map(l10n.agoWords) ?? "" }, l10n: l10n, reader: model.teamReader)
        return Section {
            VStack(alignment: .leading, spacing: 8) {
                (Text((outcome.accepted == true ? "✓ " : "") + outcome.label).fontWeight(.semibold).foregroundStyle(tint) + Text(" " + decided))
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                if row.decision?.decision == "SEND_BACK", let note = row.decision?.note, !note.isEmpty {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(l10n.taskDetail.evidenceNoteTitle).font(.orbitLabel.weight(.semibold))
                        Text(note).font(.orbitSubtext).lineLimit(4)
                    }
                    Divider()
                }
                TaskEvidenceBody(row: row) { showingEvidence = true }.id("\(task.id)#\(row.revision)")
            }
            .padding(.vertical, 2)
        } header: {
            sectionHeader(task.status == .done ? l10n.taskDetail.deliveredHeading : l10n.taskDetail.evidenceHeading)
        }
    }

    // MARK: verification task

    /// The check that settles this row, under the row it checks — the relation the database has
    /// always held and no native surface showed: what the check is called, where it stands, and the
    /// way into it.
    private func verifierSection(_ task: TaskItem) -> some View {
        Section {
            if let verifier = task.verifier {
                HStack(spacing: 8) {
                    Text(verifier.title ?? l10n.t(OrbitL10n.Projects.taskUntitled)).font(.orbitSubtext).lineLimit(2)
                    TaskStatusPill(pill: TaskJudgment.pill(verifier, l10n: l10n))
                    Spacer(minLength: 8)
                    Button(l10n.taskJudgment.verifierCardEntry) { openRoute(.task(verifier.id)) }
                        .buttonStyle(.bordered)
                }
            } else {
                Text(l10n.taskJudgment.verifierCardEmpty)
                    .font(.orbitSubtext)
                    .foregroundStyle(.secondary)
            }
        } header: {
            sectionHeader(l10n.taskJudgment.verifierCardHeading)
        }
    }

    // MARK: details

    // MARK: runs with (the envelope)

    /// Who runs the task and on what, as one line at rest: tapping it opens the fields in a sheet
    /// (board 05 D), where the schedule and the inputs are too.
    @ViewBuilder
    private func runsWithSection(_ task: TaskItem) -> some View {
        #if os(macOS)
        if macPanel { runsWithChips(task) } else { runsWithLine(task) }
        #else
        runsWithLine(task)
        #endif
    }

    #if os(macOS)
    /// The web panel's Runs with (`.tdp-envelope`): the title with Edit at its right, one chip per field — its label in
    /// grey, its value — wrapping, and the list and inputs under them.
    private func runsWithChips(_ task: TaskItem) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                FlowLayout(spacing: 6) {
                    // The web capitalises the provider at rest ("Sign-in on build-linux"); a name stays as it is.
                    ForEach(envelopePairs(task).map {
                        ($0.0, $0.0 == l10n.taskDetail.providerLabel ? $0.1.prefix(1).uppercased() + $0.1.dropFirst() : $0.1)
                    }, id: \.0) { pair in
                        HStack(alignment: .firstTextBaseline, spacing: 5) {
                            Text(pair.0).fontWeight(.medium).foregroundStyle(OrbitTokens.Palette.text3)
                            Text(pair.1).foregroundStyle(OrbitTokens.Palette.text1)
                        }
                        .font(.orbitNote)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 2)
                        .background(OrbitTokens.Palette.fillMuted,
                                    in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    }
                }
                Text(envelopeNote(task))
                    .font(.orbitLabel)
                    .foregroundStyle(OrbitTokens.Palette.text3)
            }
        } header: {
            sectionHeader(l10n.taskDetail.runsWithHeading) {
                Button(l10n.t(OrbitL10n.Common.edit)) { editingEnvelope = true }
                    .buttonStyle(MacWebButtonStyle(kind: .link))
            }
        }
    }
    #endif

    private func runsWithLine(_ task: TaskItem) -> some View {
        Section {
            Button { editingEnvelope = true } label: {
                HStack(spacing: 8) {
                    envelopeLine(task)
                        .font(.orbitSubtext)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: "chevron.right")
                        .font(.orbitLabel.weight(.semibold))
                        .foregroundStyle(Color.secondary.opacity(0.7))
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        } header: {
            sectionHeader(l10n.taskDetail.runsWithHeading)
        } footer: {
            Text(envelopeNote(task))
        }
    }

    /// Runs with's fields at rest: Agent, Engine, Provider, Model.
    private func envelopePairs(_ task: TaskItem) -> [(String, String)] {
        let pin = runPin(task)
        let inheritedModel = pin.runsWithModel.map { runModelName($0, task) }
        return [
            (l10n.t(OrbitL10n.Sessions.approvalAgent), task.assignee?.name ?? l10n.taskList.unassigned),
            (l10n.taskDetail.engineLabel, ProviderEngines.cliName(pin.runEngine)),
            (l10n.taskDetail.providerLabel, providerSummary(task)),
            (l10n.taskDetail.modelLabel, task.model.map { runModelName($0, task) }
                ?? (smartSelection
                    ? l10n.taskDetail.smartSelectionPlaceholder : inheritedModel ?? l10n.t(OrbitL10n.Projects.taskProviderDefault))),
        ]
    }

    /// `Agent orbit-develop · Engine Claude Code · Provider … · Model …`, labels in grey.
    private func envelopeLine(_ task: TaskItem) -> Text {
        let pairs = envelopePairs(task)
        return pairs.enumerated().reduce(Text("")) { line, entry in
            let (index, pair) = entry
            let label = Text("\(pair.0) ").foregroundStyle(Color.secondary)
            let value = Text(pair.1).foregroundStyle(Color.primary)
            return index == 0 ? line + label + value : line + Text("  ·  ").foregroundStyle(Color.secondary) + label + value
        }
    }

    /// A login credential's name: the runner it signs in on, or the runner's own sign-in.
    private func signInLabel(_ runnerName: String?) -> String {
        runnerName.map { l10n.t(OrbitL10n.Projects.taskSignInOnCapital, ["runner": .text($0)]) }
            ?? l10n.t(OrbitL10n.Projects.taskRunnerSignInCapital)
    }

    /// What the Provider field reads at rest: the pinned credential, the key the server's `runsWith`
    /// names for an unpinned task, or what Engine default runs on.
    private func providerSummary(_ task: TaskItem) -> String {
        let pin = runPin(task)
        let sources = pinSources(task)
        let firstDeepSeekKey = SessionProviderChoices.providers(for: "dsh", sources: sources).first { $0.kind == .key }
        let runnerName = assigneeRunner(task).map { RunnerPageFormat.displayName($0, l10n: l10n) }
        guard let pinned = task.provider ?? pin.runsWithKey else {
            return TaskRunPin.engineDefaultLabel(engine: pin.runEngine, firstDeepSeekKey: firstDeepSeekKey?.label,
                                                 runnerName: runnerName, l10n: l10n)
        }
        if ProviderEngines.isLoginProvider(pinned) { return signInLabel(runnerName) }
        if pinned == OrbitModels.provider { return OrbitModels.name(l10n: l10n) }
        let rows = SessionProviderChoices.providers(for: pin.runEngine, sources: sources)
        return SessionProviderChoices.current(engine: pin.runEngine, provider: pinned, in: rows, sources: sources).label
    }

    /// Under the line: the list, the schedule when there is one, and the inputs.
    private func envelopeNote(_ task: TaskItem) -> String {
        let list = task.listId.flatMap { id in tasks.lists.first { $0.id == id }?.title }
        let inputs = (task.attachments ?? []).count
        return [list.map { l10n.t(OrbitL10n.Projects.taskListNamed, ["title": .text($0)]) } ?? l10n.taskList.noList,
                task.runAt.map { _ in "\(l10n.taskDetail.startAtLabel) \(TaskDetailLogic.scheduleValue(task.runAt, l10n: l10n))" },
                inputs == 0 ? l10n.t(OrbitL10n.Projects.taskNoInputFiles) : l10n.t(OrbitL10n.Projects.taskInputFiles, ["count": .number(inputs)])]
            .compactMap { $0 }
            .joined(separator: " · ")
    }

    /// One field of the Run settings sheet, in the order `TaskEnvelopeListLogic` gives them.
    @ViewBuilder
    private func envelopeRow(_ task: TaskItem, _ row: TaskEnvelopeListRow) -> some View {
        switch row {
        case .assignee: assigneePicker(task)
        case .suggested: suggestedPicker(task)
        case .engine:   enginePicker(task)
        case .provider: providerPicker(task)
        case .model:    modelPicker(task)
        case .list:     listPicker(task)
        case .startAt:
            Button { editingSchedule = true } label: {
                detailRow(l10n.taskDetail.startAtLabel, value: TaskDetailLogic.scheduleValue(task.runAt, l10n: l10n),
                          glyph: "chevron.up.chevron.down")
            }
            .disabled(tasks.isMutating(task.id))
        }
    }

    /// The fields, as the platform's form rows in a sheet: the label on the left, the value on the
    /// right in grey with its chooser mark. Start at opens its own sheet from here, and the inputs
    /// are listed under them.
    @ViewBuilder
    private var envelopeSheet: some View {
        if let task = tasks.detail, task.id == taskID {
            NavigationStack {
                List {
                    Section {
                        ForEach(TaskEnvelopeListLogic.rows(smartSelection: smartSelection)) { row in
                            envelopeRow(task, row)
                        }
                    } footer: {
                        VStack(alignment: .leading, spacing: 4) {
                            // The coordinator's reason for the suggested tier, in grey under the card.
                            if smartSelection, let note = TaskDetailLogic.modelHintNote(task, l10n: l10n) {
                                Text(note)
                            }
                            if TaskListLogic.isBusy(task) { Text(l10n.taskDetail.changesApplyToNextRun) }
                        }
                    }
                    inputsSection(task, inSheet: true, addFile: { importingInputInSheet = true })
                }
                .taskPageListStyle()
                .navigationTitle(l10n.taskDetail.runsWithHeading)
                #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
                #endif
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button(l10n.t(OrbitL10n.Common.done)) { editingEnvelope = false }
                    }
                }
            }
            #if os(macOS)
            .frame(minWidth: 460, minHeight: 520)
            #endif
            .sheet(isPresented: $editingSchedule) {
                if let task = tasks.detail, task.id == taskID {
                    TaskScheduleSheet(task: task, onSave: { date in
                        let saved = await tasks.setRunAt(task.id, date)
                        if saved { model.showToast(l10n.taskDetail.scheduleSaved) }
                        return saved
                    }, onCancelSchedule: {
                        let cancelled = await tasks.setRunAt(task.id, nil)
                        if cancelled { model.showToast(l10n.taskDetail.scheduleCancelled) }
                        return cancelled
                    })
                }
            }
            .taskInputImagePreview($sheetInputPreviewTarget, inputs: sheetInputPreviewItems,
                                   ns: sheetInputPreviewNS, store: model.consoleRegistry?.attachments)
            .fileImporter(isPresented: $importingInputInSheet, allowedContentTypes: [.item],
                          allowsMultipleSelection: true) { result in
                guard case .success(let urls) = result else { return }
                Task { await addInputs(urls) }
            }
        }
    }

    /// A row that opens something — a sheet, a session — drawn like the pickers beside it. Concrete
    /// colours rather than hierarchical styles: a button's label otherwise inherits the accent tint.
    private func detailRow(_ label: String, value: String, glyph: String) -> some View {
        HStack(spacing: 8) {
            Text(label).foregroundStyle(Color.primary)
            Spacer(minLength: 12)
            Text(value)
                .foregroundStyle(Color.secondary)
                .lineLimit(1)
                .truncationMode(.tail)
            Image(systemName: glyph)
                .font(.orbitLabel.weight(.semibold))
                .foregroundStyle(Color.secondary.opacity(0.7))
        }
        .contentShape(Rectangle())
    }

    private func assigneePicker(_ task: TaskItem) -> some View {
        let agents = model.agents?.items ?? []
        let current = task.assignee
        return Picker(l10n.taskDetail.assigneeLabel, selection: Binding(
            get: { task.assignee?.id },
            set: { id in Task { await tasks.setAssignee(task.id, id) } }
        )) {
            Text(l10n.taskList.unassigned).tag(String?.none)
            ForEach(agents) { agent in
                Text(agent.name).tag(Optional(agent.id))
            }
            // The assignee keeps its name before the agent list has loaded, or when it is not in it.
            if let current, !agents.contains(where: { $0.id == current.id }) {
                Text(current.name ?? current.id).tag(Optional(current.id))
            }
        }
        .pickerStyle(.menu)
        .disabled(tasks.isMutating(task.id))
    }

    /// The tier suggested for the task (docs/model-routing-design.md §3.1): No suggestion, or S / M /
    /// L / XL with the model and effort the server resolved each to for this task (`modelHintOptions`)
    /// and the work it is for. A suggestion, not a pin: a failed run still moves the next one up, and
    /// a model picked below wins over both.
    private func suggestedPicker(_ task: TaskItem) -> some View {
        let picks = TaskDetailLogic.modelHintPicks(task.modelHintOptions, l10n: l10n)
        let current = picks.first { $0.value == task.modelHint }?.label ?? task.modelHint ?? l10n.taskDetail.noSuggestion
        return LabeledContent(l10n.taskDetail.suggestedLabel) {
            OrbitMenu(align: .trailing, minWidth: 260, maxWidth: 340, wrapLabels: true) {
                for pick in picks {
                    OrbitMenuAction(
                        TaskDetailLogic.menuTitle(pick.label),
                        subtitle: pick.detail,
                        selected: pick.value == task.modelHint
                    ) {
                        guard pick.value != task.modelHint else { return }
                        Task { await tasks.setModelHint(task.id, pick.value) }
                    }
                }
            } label: { _ in
                HStack(spacing: 6) {
                    Text(current)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    Image(systemName: "chevron.up.chevron.down")
                        .font(.orbitLabel.weight(.semibold))
                }
                #if os(iOS)
                .foregroundStyle(Color.accentColor)
                #else
                .foregroundStyle(OrbitTokens.Palette.text2)
                #endif
            }
            .borderlessMenuStyle()
            #if os(macOS)
            .fixedSize()
            #endif
        }
        .disabled(tasks.isMutating(task.id))
    }

    /// The account's switch for smart model selection. Off (the default), none of it is drawn here:
    /// no Suggested, no ✦ placeholder, and runs read as they did before routing — as on the web.
    private var smartSelection: Bool { model.user?.preferences?.smartModelSelection ?? false }

    /// The agent this task runs on, resolved from the loaded agent list — its provider is what an
    /// unpinned task inherits, and its runner is where the model catalogue comes from.
    private func assigneeAgent(_ task: TaskItem) -> Agent? {
        guard let id = task.assignee?.id else { return nil }
        return model.agents?.items.first { $0.id == id }
    }

    /// The keys and the account pools — the shared ones first — as the pins read them, a pool resolved
    /// like a key (web's `configuredProviders` in TaskDetailPanel).
    private var pinConfigured: [ConfiguredProvider] {
        (model.agents?.configuredProviders ?? []) + ProviderPools.asProviders(model.agents?.allPools ?? [])
    }

    /// The machine the task's assignee runs on — where its models, its sign-in and DeepSeek Harness are.
    private func assigneeRunner(_ task: TaskItem) -> Runner? {
        assigneeAgent(task)?.runnerId.flatMap { model.runners?.runner($0) }
    }

    /// What the pins judge the engine's credentials by: the account's keys and pools, and what the
    /// assignee's runner says about DeepSeek Harness and Antigravity — the two the server admits on the
    /// runner's own word. No engine health: this panel has none to judge (web parity).
    private func pinSources(_ task: TaskItem) -> ChoiceSources {
        let runner = assigneeRunner(task)
        return ChoiceSources(configured: pinConfigured,
                             catalog: model.agents?.modelCatalog(for: assigneeAgent(task)?.runnerId),
                             runtimeDefaults: runner?.runtimeDefaultModels, pools: model.agents?.allPools ?? [],
                             antigravity: runner?.antigravity,
                             antigravityKeyAvailable: SessionProviderChoices.antigravityKeyAvailable(
                                workspace: assigneeAgent(task), runner: runner),
                             dshState: runner.map { DshRuntime.state(of: $0) },
                             cursorState: runner.map { CursorRuntime.state(of: $0) },
                             showsCursor: ProviderEngines.appleShowsEngine(CursorRuntime.engine,
                                                                           runners: model.runners?.runners))
    }

    /// The pins as the task holds them, with the account's runners in view: Cursor CLI is an Engine choice
    /// once one of them knows it (`ProviderEngines.appleShowsEngine`).
    private func runPin(_ task: TaskItem) -> TaskRunPin {
        TaskRunPin(task: task, assignee: assigneeAgent(task), configured: pinConfigured, runners: model.runners?.runners)
    }

    /// The engine this task's runs use (board 6 ①): the assignee's, or one of the six by its CLI's
    /// name. Moving it clears a pinned credential the new engine does not run, and the model with it.
    private func enginePicker(_ task: TaskItem) -> some View {
        let pin = runPin(task)
        return Picker(l10n.taskDetail.engineLabel, selection: Binding(
            get: { pin.pinnedEngine },
            set: { engine in
                guard let request = pin.engineRequest(engine, configured: pinConfigured) else { return }
                Task { await tasks.pinRun(task.id, request) }
            }
        )) {
            Text(pin.inheritedEngine(l10n: l10n)).tag(String?.none)
            ForEach(pin.engineChoices, id: \.self) { engine in
                #if os(macOS)
                Label {
                    Text(ProviderEngines.cliName(engine))
                } icon: {
                    ProviderMenuIcon.tileImage(provider: engine, brandKey: SessionProviderChoices.enginePreset[engine],
                                               label: ProviderEngines.cliName(engine))
                }
                .tag(Optional(engine))
                #else
                Text(ProviderEngines.cliName(engine)).tag(Optional(engine))
                #endif
            }
        }
        .pickerStyle(.menu)
        .disabled(tasks.isMutating(task.id))
    }

    /// The credential of that engine its runs spend (board 6 ②): Engine default — the runner's own
    /// sign-in, OpenCode's own configuration, DeepSeek Harness's first DeepSeek key — then the account
    /// pools and the keys the engine runs, and nothing it does not. A pin it does not list is kept, so
    /// the field still says what is pinned.
    private func providerPicker(_ task: TaskItem) -> some View {
        let pin = runPin(task)
        let sources = pinSources(task)
        let rows = SessionProviderChoices.providers(for: pin.runEngine, sources: sources)
            .filter { $0.kind == .pool || $0.kind == .key || $0.kind == .orbit }
        let firstDeepSeekKey = SessionProviderChoices.providers(for: "dsh", sources: sources).first { $0.kind == .key }
        let runner = assigneeRunner(task)
        let runnerName = runner.map { RunnerPageFormat.displayName($0, l10n: l10n) }
        let engineDefault = TaskRunPin.engineDefaultLabel(engine: pin.runEngine, firstDeepSeekKey: firstDeepSeekKey?.label,
                                                          runnerName: runnerName, l10n: l10n)
        let pools = rows.filter { $0.kind == .pool }
        let keys = rows.filter { $0.kind == .key }
        let orbit = rows.filter { $0.kind == .orbit }
        return Picker(l10n.taskDetail.providerLabel, selection: Binding(
            get: { task.provider },
            set: { slug in
                // A credential this machine can't run isn't a pin — it's a request for the install or the
                // sign-in that would make it one, so go to that engine's page on the runner.
                if let slug, let row = rows.first(where: { $0.slug == slug }), row.unavailable != nil {
                    if let rid = runner?.id, let engine = row.fixEngine { model.openRunnerEngine(rid, engine: engine) }
                    return
                }
                guard let request = pin.providerRequest(slug) else { return }
                Task { await tasks.pinRun(task.id, request) }
            }
        )) {
            Text(l10n.taskDetail.engineDefault(engineDefault)).tag(String?.none)
            if !pools.isEmpty {
                Section(l10n.t(OrbitL10n.Settings.pageAccountPools)) {
                    ForEach(pools) { row in
                        #if os(macOS)
                        Label {
                            Text(row.label)
                        } icon: {
                            ProviderMenuIcon.tileImage(provider: row.slug, brandKey: row.brandKey, label: row.label)
                        }
                        .tag(Optional(row.slug))
                        #else
                        Text(row.label).tag(Optional(row.slug))
                        #endif
                    }
                }
            }
            if !keys.isEmpty {
                Section(l10n.t(pin.runEngine == "dsh" ? OrbitL10n.Projects.taskYourDeepSeekKeys : OrbitL10n.Projects.taskYourKeys)) {
                    ForEach(keys) { row in
                        let title = row.unavailable.map { "\(row.label) — \($0) →" } ?? row.label
                        #if os(macOS)
                        Label {
                            Text(title)
                        } icon: {
                            ProviderMenuIcon.tileImage(provider: row.slug, brandKey: row.brandKey, label: row.label)
                        }
                        .tag(Optional(row.slug))
                        #else
                        Text(title).tag(Optional(row.slug))
                        #endif
                    }
                }
            }
            if !orbit.isEmpty {
                Section(l10n.t(OrbitL10n.Sessions.pickerGroupOrbit)) {
                    ForEach(orbit) { row in
                        Text(row.unavailable.map { "\(row.label) — \($0) →" } ?? row.label).tag(Optional(row.slug))
                    }
                }
            }
            if let pinned = task.provider, !rows.contains(where: { $0.slug == pinned }) {
                if ProviderEngines.isLoginProvider(pinned) {
                    Text(signInLabel(runnerName))
                        .tag(Optional(pinned))
                } else {
                    let choice = SessionProviderChoices.current(engine: pin.runEngine, provider: pinned, in: rows,
                                                                sources: sources)
                    #if os(macOS)
                    Label {
                        Text(choice.label)
                    } icon: {
                        ProviderMenuIcon.tileImage(provider: choice.slug, brandKey: choice.brandKey, label: choice.label)
                    }
                    .tag(Optional(pinned))
                    #else
                    Text(choice.label).tag(Optional(pinned))
                    #endif
                }
            }
        }
        .pickerStyle(.menu)
        .disabled(tasks.isMutating(task.id))
    }

    private func modelPicker(_ task: TaskItem) -> some View {
        let pin = runPin(task)
        let sources = pinSources(task)
        let firstDeepSeekKey = SessionProviderChoices.providers(for: "dsh", sources: sources).first { $0.kind == .key }
        let options = AgentDefaults.models(
            engine: pin.runEngine, provider: pin.runProvider(firstDeepSeekKey: firstDeepSeekKey?.slug),
            catalog: model.agents?.modelCatalog(for: assigneeAgent(task)?.runnerId),
            configured: pinConfigured)
        // Unpinned with the account's smart selection on, each run's model is picked for it.
        // Otherwise a task in a coordinated project inherits its coordinator's model by default.
        let inheritedModel = pin.runsWithModel.map { runModelName($0, task) }
        let unpinned = smartSelection
            ? l10n.taskDetail.smartSelectionPlaceholder
            : inheritedModel.map { l10n.t(OrbitL10n.Projects.taskCoordinatorModel, ["model": .text($0)]) } ?? l10n.t(OrbitL10n.Projects.taskProviderDefault)
        return Picker(l10n.taskDetail.modelLabel, selection: Binding(
            get: { task.model },
            set: { id in Task { await tasks.setModel(task.id, id) } }
        )) {
            Text(unpinned).tag(String?.none)
            ForEach(options) { option in
                Text(option.name).tag(Optional(option.id))
            }
            // A pinned id the catalogue doesn't name still has to read as itself, not vanish.
            if let pinned = task.model, !options.contains(where: { $0.id == pinned }) {
                Text(pinned).tag(Optional(pinned))
            }
        }
        .pickerStyle(.menu)
        .disabled(tasks.isMutating(task.id))
    }

    private func listPicker(_ task: TaskItem) -> some View {
        Picker(l10n.taskDetail.listLabel, selection: Binding(
            get: { task.listId },
            set: { id in Task { await tasks.setList(task.id, id) } }
        )) {
            Text(l10n.taskList.noList).tag(String?.none)
            ForEach(tasks.lists) { list in
                Text(list.title).tag(Optional(list.id))
            }
            if let listId = task.listId, !tasks.lists.contains(where: { $0.id == listId }) {
                Text(l10n.t(OrbitL10n.Projects.listUntitledList)).tag(Optional(listId))
            }
        }
        .pickerStyle(.menu)
        .disabled(tasks.isMutating(task.id))
    }

    // MARK: dependencies

    /// Where the task sits in the plan: whether anything blocks it and what waits on it, in one
    /// sentence; the graph, the list and the prerequisite controls open in place. Drawn only for a
    /// task with relations — ⋯ → Add prerequisite starts the first one.
    private func planSection(_ task: TaskItem) -> some View {
        let graph = TaskDetailLogic.dependencyGraph(for: task, loaded: tasks.dependencyGraph)
        let related = TaskDetailLogic.hasDependencies(task)
        let showGraph = (dependencyView ?? (TaskDetailLogic.prefersGraph(graph) ? .graph : .list)) == .graph
        return Section {
            if let notice = TaskDetailLogic.blockedNotice(for: task, l10n: l10n) {
                Label(notice.text, systemImage: notice.failed ? "exclamationmark.lock.fill" : "lock.fill")
                    .font(.orbitSubtext)
                    .foregroundStyle(notice.failed ? Color.red : Color.orange)
            }
            let sentence = TaskDetailLogic.planSentence(task, l10n: l10n)
            if !sentence.isEmpty {
                Text(sentence).font(.orbitSubtext).fixedSize(horizontal: false, vertical: true)
            }
            Button { planOpen.toggle() } label: {
                HStack(spacing: 8) {
                    Text(planOpen ? l10n.taskDetail.hideGraph : l10n.taskDetail.showGraph)
                        .foregroundStyle(Color.accentColor)
                    Spacer(minLength: 8)
                    if let summary = TaskDetailLogic.dependencySummary(for: task, graph: graph, l10n: l10n) {
                        Text(summary).font(.orbitLabel).foregroundStyle(Color.secondary).lineLimit(1)
                    }
                    Image(systemName: planOpen ? "chevron.down" : "chevron.right")
                        .font(.orbitLabel.weight(.semibold))
                        .foregroundStyle(Color.secondary.opacity(0.7))
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if planOpen {
                planDetail(task, graph: graph, related: related, showGraph: showGraph)
            }
        } header: {
            sectionHeader(l10n.taskDetail.planHeading)
        }
    }

    /// The component itself, as the Dependencies block drew it before: Graph or List, the truncation
    /// note, the auto-run switch and Add prerequisite.
    @ViewBuilder
    private func planDetail(_ task: TaskItem, graph: TaskDependencyGraph, related: Bool, showGraph: Bool) -> some View {
        if !related {
            Text(l10n.taskDetail.noDependencies).foregroundStyle(.secondary)
        } else {
            Picker(l10n.taskDetail.dependenciesHeading, selection: Binding(
                get: { showGraph ? DependencyView.graph : .list },
                set: { dependencyView = $0 }
            )) {
                Text(l10n.taskDetail.graphView).tag(DependencyView.graph)
                Text(l10n.taskDetail.listView).tag(DependencyView.list)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            if showGraph {
                TaskDependencyGraphView(graph: graph) { openRoute(.task($0)) }
            } else {
                ForEach(TaskDetailLogic.dependencyRows(graph, l10n: l10n)) { row in dependencyRow(row) }
            }
            if let notice = TaskDetailLogic.truncationNotice(graph, l10n: l10n) {
                Text(notice).font(.orbitLabel).foregroundStyle(.secondary)
            }
        }
        if !(task.dependsOn ?? []).isEmpty {
            Toggle(l10n.taskDetail.autoRunWhenReady, isOn: Binding(
                get: { task.autoRunWhenReady ?? true },
                set: { value in Task { await tasks.setAutoRun(task.id, value) } }
            ))
            .disabled(tasks.isMutating(task.id))
        }
        Button { showingDependencyPicker = true } label: {
            Label(l10n.taskDetail.addPrerequisite, systemImage: "plus.circle")
        }
        .disabled(tasks.isMutating(task.id))
    }

    /// One task of the component: its status, its title (the task being read says so), how it
    /// relates to its neighbours, and — for a direct prerequisite — the way to drop it.
    private func dependencyRow(_ row: TaskDependencyListRow) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Button {
                if !row.isFocus { openRoute(.task(row.id)) }
            } label: {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        TaskStatusPill(pill: TaskDetailLogic.pill(row.node, l10n: l10n))
                        Text(row.node.title)
                            .font(.orbitSubtext.weight(row.isFocus ? .semibold : .regular))
                            .foregroundStyle(Color.primary)
                            .lineLimit(2)
                        if row.isFocus {
                            Text(l10n.taskDetail.currentTask)
                                .font(.orbitMeta.weight(.semibold))
                                .foregroundStyle(Color.accentColor)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1)
                                .background(Color.accentColor.opacity(0.12), in: Capsule())
                        }
                    }
                    Text(row.relationships)
                        .font(.orbitLabel)
                        .foregroundStyle(Color.secondary)
                        .lineLimit(2)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if row.removable {
                Button { prerequisiteToRemove = row } label: {
                    Image(systemName: "xmark.circle.fill")
                }
                .buttonStyle(.borderless)
                .foregroundStyle(.secondary)
                .accessibilityLabel(l10n.taskDetail.removePrerequisiteLabel(row.node.title))
                .disabled(tasks.isMutating(taskID))
                // On the row's own button, so the panel opens against it rather than at the top of
                // the page.
                .orbitConfirmation({ _ in l10n.taskDetail.removePrerequisiteTitle },
                                    isPresented: Binding(get: { prerequisiteToRemove != nil },
                                                         set: { if !$0 { prerequisiteToRemove = nil } }),
                                    presenting: prerequisiteToRemove) { row in
                    Button(l10n.taskDetail.remove, role: .destructive) {
                        Task { await tasks.removeDependency(taskID, dependsOn: row.id) }
                    }
                    Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) { }
                } message: { _ in
                    Text(l10n.taskDetail.removePrerequisiteDetail)
                }
            }
        }
    }

    // MARK: description, acceptance

    /// The instructions the agent was given, under what done means: written for the agent and
    /// long, so folded to a few lines under `Show more`.
    @ViewBuilder
    private func briefSection(_ task: TaskItem) -> some View {
        if let description = task.description, !description.isEmpty {
            Section {
                // Written as agent-ready prompts, so rendered as Markdown like comments are.
                FoldableMarkdown(source: description, foldedHeight: 120)
            } header: {
                sectionHeader(l10n.taskDetail.briefHeading)
            }
        }
    }

    /// What "done" means for this task, and who decides it: the criteria, and — when it is set — the
    /// command with the exit code that settles it with nobody in the loop. Before the brief: it is
    /// the contract the run and its reader are both held to.
    private func acceptanceSection(_ task: TaskItem) -> some View {
        let draft = TaskAcceptanceDraft(task: task)
        let command = draft.command.trimmingCharacters(in: .whitespacesAndNewlines)
        let exit = draft.exitCode.trimmingCharacters(in: .whitespacesAndNewlines)
        let judged = !command.isEmpty && !exit.isEmpty
        return Section {
            VStack(alignment: .leading, spacing: 6) {
                Text(l10n.taskDetail.acceptanceCriteriaLabel).font(.orbitLabel).foregroundStyle(.secondary)
                if let criteria = TaskAcceptanceDraft.blankToNull(draft.criteria) {
                    FoldableMarkdown(source: criteria, foldedHeight: 360)
                } else {
                    Text(l10n.taskDetail.acceptanceEmpty).foregroundStyle(.secondary)
                }
            }
            // Unset, the pair is not drawn: its "a person decides" contradicted a task judged by
            // evidence or a check. Edit still opens it.
            if judged {
                VStack(alignment: .leading, spacing: 4) {
                    Text(l10n.taskDetail.automaticJudgementLabel).font(.orbitLabel).foregroundStyle(.secondary)
                    Text(command).font(.orbitMono).textSelection(.enabled)
                    catalogText(l10n.segments(OrbitL10n.Projects.taskAcceptanceExitsCode, ["code": .text(exit)])) { _, code in
                        Text(code).font(.orbitMono)
                    }
                        .font(.orbitSubtext)
                        .foregroundStyle(.secondary)
                }
            }
        } header: {
            sectionHeader(l10n.taskDetail.doneMeansHeading) {
                Button(l10n.taskDetail.edit) { editingAcceptance = true }
                    .disabled(tasks.isMutating(task.id))
            }
        } footer: {
            if judged { Text(l10n.taskDetail.acceptanceAutomaticHint) }
        }
    }

    // MARK: inputs

    /// The task's input files. On the page when there are some, and in the Runs with sheet, each
    /// with its own file picker (`addFile`): a sheet cannot raise the page's.
    /// Whether the "Remove input?" confirmation is up, written back to nil when it closes.
    private var inputToRemovePresented: Binding<Bool> {
        Binding(get: { inputToRemove != nil },
                set: { if !$0 { inputToRemove = nil } })
    }

    private func inputsSection(_ task: TaskItem, inSheet: Bool = false, addFile: @escaping () -> Void) -> some View {
        let inputs = task.attachments ?? []
        let previewNS = inSheet ? sheetInputPreviewNS : inputPreviewNS
        return Section {
            Text(l10n.taskDetail.inputsHint).font(.orbitSubtext).foregroundStyle(.secondary)
            ForEach(inputs) { input in
                inputListRow(input, task: task, inputs: inputs, inSheet: inSheet, previewNS: previewNS)
            }
            Button { addFile() } label: {
                Label(l10n.taskDetail.addFile, systemImage: "paperclip")
            }
            .disabled(tasks.isMutating(task.id))
        } header: {
            sectionHeader(l10n.taskDetail.inputsHeading, detail: "\(inputs.count)")
        }
    }

    private func inputListRow(_ input: TaskInput, task: TaskItem, inputs: [TaskInput],
                              inSheet: Bool, previewNS: Namespace.ID) -> some View {
        HStack(spacing: 10) {
            if input.isImage {
                HStack(spacing: 10) {
                    TaskInputThumbnail(input: input)
                        .imageTap({ openInputPreview(input, in: inputs, inSheet: inSheet) },
                                  sourceID: input.id, ns: previewNS)
                    inputMeta(input)
                    Spacer(minLength: 8)
                }
                .contentShape(Rectangle())
                .onTapGesture { openInputPreview(input, in: inputs, inSheet: inSheet) }
                .accessibilityAddTraits(.isButton)
            } else {
                TaskInputThumbnail(input: input)
                inputMeta(input)
                Spacer(minLength: 8)
            }
            Button { inputToRemove = input } label: {
                Image(systemName: "trash")
            }
            .buttonStyle(.borderless)
            .foregroundStyle(.secondary)
            .accessibilityLabel(l10n.taskDetail.removeInput)
            .disabled(tasks.isMutating(task.id))
            // On the row's own button, so the panel opens against it rather than at the top
            // of the page.
            .orbitConfirmation({ _ in l10n.taskDetail.removeInputTitle },
                                isPresented: inputToRemovePresented,
                                presenting: inputToRemove) { input in
                Button(l10n.taskDetail.remove, role: .destructive) {
                    Task { await tasks.removeInput(taskID, inputID: input.id) }
                }
                Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) { }
            } message: { _ in
                Text(l10n.taskDetail.removeInputDetail)
            }
        }
    }

    private func inputMeta(_ input: TaskInput) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(input.fileName ?? input.mimeType).lineLimit(1).truncationMode(.middle)
            Text(TaskDetailLogic.humanSize(input.sizeBytes))
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
        }
    }

    private func openInputPreview(_ input: TaskInput, in inputs: [TaskInput], inSheet: Bool) {
        let images = inputs.filter(\.isImage)
        guard let index = images.firstIndex(where: { $0.id == input.id }) else { return }
        let target = ImagePreviewTarget(index: index, id: input.id)
        if inSheet {
            sheetInputPreviewItems = images
            sheetInputPreviewTarget = target
        } else {
            inputPreviewItems = images
            inputPreviewTarget = target
        }
    }

    /// Upload the picked files, one input each, then say how it went once.
    private func addInputs(_ urls: [URL]) async {
        var added = 0
        for url in urls {
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: url) else { continue }
            let mime = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
            if await tasks.addInput(taskID, filename: url.lastPathComponent, mimeType: mime, data: data) {
                added += 1
            }
        }
        if added > 0 { PlatformHaptics.success() }
    }

    // MARK: attribution

    private func attributionSection(_ task: TaskItem) -> some View {
        Section {
            if let view = tasks.attribution {
                ForEach(TaskDetailLogic.attributionRows(view, l10n: l10n)) { row in attributionRow(row) }
            } else if tasks.attributionFailed {
                Label(l10n.taskDetail.attributionUnavailable, systemImage: "exclamationmark.triangle")
                    .font(.orbitSubtext)
                    .foregroundStyle(.orange)
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
        } header: {
            sectionHeader(l10n.taskDetail.attributionHeading)
        }
    }

    @ViewBuilder
    private func attributionRow(_ row: TaskAttributionRow) -> some View {
        let fact = VStack(alignment: .leading, spacing: 3) {
            Text(row.label).font(.orbitLabel).foregroundStyle(Color.secondary)
            Text(row.text)
                .font(.orbitSubtext)
                .foregroundStyle(row.absent ? Color.secondary : Color.primary)
                .fixedSize(horizontal: false, vertical: true)
            if !row.tags.isEmpty || !row.notes.isEmpty {
                ForEach(Array(row.notes.enumerated()), id: \.offset) { _, note in
                    Text(note).font(.orbitLabel).foregroundStyle(Color.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                HStack(spacing: 5) {
                    ForEach(row.tags, id: \.self) { tag in
                        Text(tag)
                            .font(.orbitMeta.weight(.semibold))
                            .foregroundStyle(Color.secondary)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(Color.secondary.opacity(0.4),
                                                                                    lineWidth: 0.5))
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        if let link = row.link {
            Button { open(link) } label: {
                HStack(spacing: 8) {
                    fact
                    Image(systemName: "chevron.right")
                        .font(.orbitLabel.weight(.semibold))
                        .foregroundStyle(Color.secondary.opacity(0.7))
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        } else {
            fact
        }
    }

    private func open(_ link: TaskAttributionRow.Link) {
        switch link {
        case .session(let id): openRoute(.session(id))
        case .task(let id): openRoute(.task(id))
        case .project(let id): openTaskProject(id)
        }
    }

    // MARK: followed by

    /// Whether anything follows the task, live or ended — the block is drawn only then; Follow task
    /// is in ⋯.
    private func hasFollowers(_ task: TaskItem) -> Bool {
        let followers = TaskDetailLogic.followers(of: task.id, in: model.watches?.watches ?? [])
        return !followers.live.isEmpty || followers.ended > 0
    }

    private func followedBySection(_ task: TaskItem) -> some View {
        let store = model.watches
        let followers = TaskDetailLogic.followers(of: task.id, in: store?.watches ?? [])
        return Section {
            if let store, !store.loadState.hasLoaded, store.loadState.loading {
                Text(l10n.taskDetail.loadingWatches).foregroundStyle(.secondary)
            } else if let store, store.loadState.lastLoadFailed, !store.loadState.hasLoaded {
                Text(l10n.taskDetail.watchesUnavailable).foregroundStyle(.secondary)
            } else if followers.live.isEmpty {
                Text(l10n.taskDetail.nothingWatching).foregroundStyle(.secondary)
            } else {
                ForEach(followers.live) { watch in
                    WatchRow(watch: watch, now: Date())
                }
            }
            Button { following = true } label: {
                Label(l10n.taskDetail.followTask, systemImage: "eye")
            }
            .disabled(store == nil)
        } header: {
            sectionHeader(l10n.taskDetail.followedByHeading, detail: "\(followers.live.count)")
        }
    }

    // MARK: activity

    /// One timeline: when the task was filed, its runs, its evidence and decisions, and the comments
    /// — oldest first, so the newest sits above the comment box.
    private func activitySection(_ task: TaskItem) -> some View {
        Section {
            ForEach(TaskDetailLogic.activity(task, evidence: tasks.evidence)) { item in
                activityRow(item, task)
            }
        } header: {
            sectionHeader(l10n.taskDetail.activityHeading)
        }
    }

    @ViewBuilder
    private func activityRow(_ item: TaskActivityItem, _ task: TaskItem) -> some View {
        switch item {
        case .filed(let at):
            filedRow(task, at: at)
        case .run(let session):
            runEntry(session, task)
        case .comment(let comment):
            commentEntry(comment)
        case .evidenceSubmitted(_, let at), .evidenceDecided(_, _, _, let at, _):
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(TaskDetailLogic.activityText(item, l10n: l10n, reader: model.teamReader) ?? "").font(.orbitSubtext)
                Spacer(minLength: 8)
                if let at, let when = RelativeTime.format(at).map(l10n.agoWords) {
                    Text(when).font(.orbitLabel).foregroundStyle(.secondary)
                }
            }
        }
    }

    /// `Filed by orbit · from <session>`: who made the task, and the conversation it came from.
    private func filedRow(_ task: TaskItem, at: String?) -> some View {
        let creator = TaskDetailLogic.creatorName(task, agents: model.agents?.items ?? [])
            ?? tasks.item(task.id)?.creatorName
        return HStack(alignment: .firstTextBaseline, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                catalogText(l10n.taskDetail.filed(by: creator, from: nil)) { _, words in
                    Text(words).fontWeight(.semibold)
                }
                .font(.orbitSubtext)
                if let source = task.creatorSession {
                    Button { openRoute(.session(source.id)) } label: {
                        Text(l10n.t(OrbitL10n.Projects.taskFromSession, ["title": .text(source.title ?? l10n.t(OrbitL10n.Sessions.listUntitled))]))
                            .font(.orbitLabel)
                            .foregroundStyle(Color.accentColor)
                            .lineLimit(1)
                    }
                    .buttonStyle(.plain)
                }
            }
            Spacer(minLength: 8)
            if let at, let when = RelativeTime.format(at).map(l10n.agoWords) {
                Text(when).font(.orbitLabel).foregroundStyle(.secondary)
            }
        }
    }

    /// A run on the timeline: the row is the way into the run; ⓘ beside a routed one answers why.
    private func runEntry(_ session: SessionRef, _ task: TaskItem) -> some View {
        HStack(spacing: 8) {
            Button { openRoute(.session(session.id)) } label: { runRow(session, task) }
                .buttonStyle(.plain)
            if let route = TaskDetailLogic.runRoute(session, smartSelection: smartSelection) {
                let pick = TaskDetailLogic.routePick(route) { runModelName($0, task) }
                Button {
                    routeWhy = TaskRouteWhy(id: session.id, title: l10n.taskDetail.why(pick),
                                            reasons: route.reasons,
                                            footer: TaskDetailLogic.routeWhyFooter(route, l10n: l10n))
                } label: {
                    Image(systemName: "info.circle")
                        .font(.orbitControl)
                        .frame(minWidth: 32, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(l10n.taskDetail.why(pick))
            }
            // The way in too, beside ⓘ rather than under it: the row's own press, again.
            Button { openRoute(.session(session.id)) } label: {
                Image(systemName: "chevron.right")
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(Color.secondary.opacity(0.7))
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHidden(true)
        }
    }

    /// The session list's rhythm: who ran it and when on the first line, where it stands on the
    /// second with what it ran on (model routing §9) — `Succeeded · Sonnet 5.5 · medium` and, on a
    /// run smart selection put on its pick, the tier it was routed at; a spinner while it runs. A run
    /// on an Agent without smart selection says in purple what it would have picked.
    private func runRow(_ session: SessionRef, _ task: TaskItem) -> some View {
        let route = TaskDetailLogic.runRoute(session, smartSelection: smartSelection)
        let name: (String) -> String = { runModelName($0, task) }
        // The state from `phase` and its marks (`SessionDisplay`); nil from an older server.
        let facts = runFacts(session, task)
        let state = SessionDisplay.state(facts)
        let running = state.map { $0 == .running } ?? (session.resolvedRunState == .running)
        return HStack(spacing: 10) {
            Group {
                if running {
                    ProgressView().controlSize(.small)
                } else {
                    Circle().fill(state != nil ? Color.secondary : sessionColor(session)).frame(width: 8, height: 8)
                }
            }
            .frame(width: 18)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 8) {
                    Text(session.agent?.name ?? session.title ?? l10n.t(OrbitL10n.Sessions.listUntitled))
                        .foregroundStyle(Color.primary)
                        .lineLimit(1)
                    Spacer(minLength: 8)
                    if let created = session.createdAt, let when = runTime(session, created) {
                        Text(when).font(.orbitSubtext).foregroundStyle(Color.secondary)
                    }
                }
                HStack(spacing: 6) {
                    if let state {
                        // The state word, its marks, then what it ran on.
                        Text(state.localizedWord(l10n)).foregroundStyle(running ? Color.accentColor : Color.secondary)
                        SessionMarkPills(marks: SessionDisplay.marks(facts) ?? [])
                        if let waiting = waitingOnAnother(session, task) {
                            Text("· \(waiting)").foregroundStyle(Color.secondary).lineLimit(1)
                        }
                        if let ranOn = TaskDetailLogic.runModelLine(session, smartSelection: smartSelection, modelLabel: name, l10n: l10n) {
                            Text("· \(ranOn)").foregroundStyle(Color.secondary)
                                .lineLimit(1)
                                .truncationMode(.tail)
                        }
                    } else {
                        // One run of text, so the dot sits evenly between where it stands and what it ran on.
                        let status = Text(sessionLabel(session, task))
                            .foregroundStyle(session.resolvedRunState == .running ? Color.accentColor : sessionColor(session))
                        if let ranOn = TaskDetailLogic.runModelLine(session, smartSelection: smartSelection, modelLabel: name, l10n: l10n) {
                            (status + Text(" · \(ranOn)").foregroundStyle(Color.secondary))
                                .lineLimit(1)
                                .truncationMode(.tail)
                        } else {
                            status
                        }
                    }
                    if let route, route.applied {
                        routeTierTag(route)
                    }
                }
                .font(.orbitSubtext)
                if let route, !route.applied {
                    Text(l10n.taskDetail.wouldHavePicked(TaskDetailLogic.routePick(route, modelLabel: name),
                                                        level: route.level ?? ""))
                        .font(.orbitSubtext)
                        .foregroundStyle(Color.purple)
                        .fixedSize(horizontal: false, vertical: true)
                }
                // A pinned run that went elsewhere says which pin, where it ran and why (contract §3).
                if let relaxed = session.route?.relaxedRun {
                    RelaxedRunNote(sentence: relaxed)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .contentShape(Rectangle())
    }

    /// `✦ M` on a light blue ground; amber, `✦ L ↑`, when a failed run moved this one up a tier.
    private func routeTierTag(_ route: TaskRunRoute) -> some View {
        let tint = route.escalated ? Color.orange : Color.blue
        return Text(TaskDetailLogic.routeTierTag(route))
            .font(.orbitLabel.weight(.semibold))
            .foregroundStyle(tint)
            .padding(.horizontal, 5)
            .padding(.vertical, 1)
            .background(tint.opacity(0.12), in: RoundedRectangle(cornerRadius: 4, style: .continuous))
            .fixedSize()
    }

    /// A run's model by the name the catalogues give it — the Suggested picker's own tiers first, then
    /// the assignee's runner, then any runner's (a run outlives its assignee).
    private func runModelName(_ id: String, _ task: TaskItem) -> String {
        let own = model.agents?.modelCatalog(for: assigneeAgent(task)?.runnerId)
        let every = Array((model.agents?.runnerModelCatalog ?? [:]).values)
        return TaskDetailLogic.modelLabel(id, options: task.modelHintOptions,
                                          catalogs: (own.map { [$0] } ?? []) + every,
                                          configured: model.agents?.configuredProviders)
    }

    /// How long a run has been going while it goes; when it started, once it has stopped.
    private func runTime(_ session: SessionRef, _ created: String) -> String? {
        session.taskRunState == .running ? RelativeTime.elapsed(created).map(l10n.spanWords) : RelativeTime.format(created).map(l10n.agoWords)
    }

    /// Where a run stands, in the task panel's words (`ShareMarkdown.runLabel`, in the UI language).
    private func sessionLabel(_ session: SessionRef, _ task: TaskItem) -> String {
        let facts = runFacts(session, task)
        if let state = SessionDisplay.state(facts) {
            return ([state.localizedWord(l10n)] + (SessionDisplay.marks(facts) ?? []).map { $0.localizedWord(l10n) }
                    + [waitingOnAnother(session, task)].compactMap { $0 })
                .joined(separator: " · ")
        }
        if session.resolvedRunState == .queued && session.waitingOn == .hold { return l10n.t(OrbitL10n.Sessions.displayOnHold) }
        switch session.resolvedRunState {
        case .queued: return l10n.t(OrbitL10n.Settings.runnerUpdatingQueued)
        case .running: return l10n.t(OrbitL10n.Common.running)
        case .succeeded: return l10n.t(OrbitL10n.Sessions.displayFinished)
        case .failed: return l10n.t(OrbitL10n.Common.statusFailed)
        case .awaitingInput: return l10n.t(OrbitL10n.Sessions.displayAwaitingReply)
        case .interrupted: return l10n.t(OrbitL10n.Sessions.displayInterrupted)
        case .ended: return l10n.t(OrbitL10n.Sessions.displayEnded)
        case .unknown, nil: return "—"
        }
    }

    private func sessionColor(_ session: SessionRef) -> Color {
        switch session.resolvedRunState {
        case .running:             return .blue
        case .queued, .awaitingInput: return .orange
        case .succeeded:           return .green
        case .failed:              return .red
        default:                   return .secondary
        }
    }

    /// A comment on the timeline, as the Comments block drew it.
    private func commentEntry(_ comment: TaskComment) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 6) {
                TaskAvatar(name: comment.authorName)
                Text(comment.authorName ?? l10n.t(OrbitL10n.Projects.taskUnknownAuthor)).font(.orbitSubtext.weight(.semibold))
                if let created = comment.createdAt, let relative = RelativeTime.format(created).map(l10n.agoWords) {
                    Text("· \(relative)").font(.orbitSubtext).foregroundStyle(.secondary)
                }
            }
            FoldableMarkdown(source: comment.body, foldedHeight: 140)
        }
        .padding(.vertical, 2)
    }

    /// The comment box, held at the bottom of the screen rather than at the bottom of the page, so a
    /// comment — the way an agent is asked about this task — is one tap away wherever the reader is.
    private func composer(_ task: TaskItem) -> some View {
        // To the run while one is going: the comment mentions the run's workspace, and the mention
        // delivery puts it into that workspace's live run on this task (board 04 ⑤).
        let recipient = TaskDetailLogic.runRecipient(task)
        let target: ComposeTarget = recipient == nil ? .comment : (composeTo ?? .run)
        return HStack(alignment: .bottom, spacing: 8) {
            if recipient != nil {
                OrbitMenu(side: .top, align: .leading, minWidth: 160) {
                    OrbitMenuAction(l10n.taskDetail.toTheRun, selected: target == .run) { composeTo = .run }
                    OrbitMenuAction(l10n.taskDetail.comment, selected: target == .comment) { composeTo = .comment }
                } label: { _ in
                    HStack(spacing: 3) {
                        Text(target == .run ? l10n.taskDetail.toTheRun : l10n.taskDetail.comment)
                        Image(systemName: "chevron.down").font(.orbitMeta.weight(.semibold))
                    }
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(target == .run ? Color.accentColor : Color.secondary)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 6)
                    .background((target == .run ? Color.accentColor : Color.secondary).opacity(0.12), in: Capsule())
                }
                .fixedSize()
                .padding(.bottom, 3)
            }
            TextField(target == .run
                      ? l10n.taskDetail.messageWhileItWorks(task.assignee?.name)
                      : l10n.t(OrbitL10n.Projects.taskCommentHint), text: $newComment, axis: .vertical)
                .textFieldStyle(.plain)
                .lineLimit(1...4)
                .padding(.vertical, 6)
            Button {
                let body = newComment.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !body.isEmpty else { return }
                let toRun = target == .run ? recipient : nil
                Task {
                    if await tasks.addComment(task.id, body,
                                              mentions: TaskDetailLogic.mentions(mentionedAgentIDs(in: body), toRun: toRun)) {
                        newComment = ""
                        if toRun != nil { model.showToast(l10n.taskDetail.sentToTheRun) }
                    }
                }
            } label: {
                Image(systemName: "paperplane.fill")
                    .frame(width: 30, height: 30)
            }
            .buttonStyle(.borderless)
            .disabled(newComment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                      || tasks.isMutating(task.id))
            .accessibilityLabel(l10n.t(OrbitL10n.Projects.taskSendComment))
        }
        .padding(.leading, 16)
        .padding(.trailing, 8)
        .padding(.vertical, 5)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(Color.primary.opacity(0.08),
                                                                                    lineWidth: 0.5))
        .padding(.horizontal, 16)
        .padding(.top, 6)
        .padding(.bottom, 8)
    }

    private func mentionedAgentIDs(in body: String) -> [String] {
        guard let agents = model.agents?.items else { return [] }
        return agents.compactMap { agent in
            let name = NSRegularExpression.escapedPattern(for: agent.name)
            let pattern = "(?:^|\\s)@\(name)(?![\\w])"
            guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else {
                return nil
            }
            let range = NSRange(body.startIndex..<body.endIndex, in: body)
            return regex.firstMatch(in: body, range: range) == nil ? nil : agent.id
        }
    }

    private func detailErrorBanner(_ error: String, canRetry: Bool = false) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
            Text(error).font(.orbitLabel)
            Spacer(minLength: 0)
            if canRetry {
                Button(l10n.t(OrbitL10n.Common.retry)) { Task { await loadDetail() } }
                    .buttonStyle(.borderless)
            }
            Button {
                if canRetry { tasks.clearDetailError() }
                else { tasks.errorText = nil }
            } label: {
                Image(systemName: "xmark")
            }
                .buttonStyle(.borderless)
                .accessibilityLabel(l10n.t(OrbitL10n.Sessions.composerDismissError))
        }
        .padding(10)
        .background(Color.orange.opacity(0.1), in: RoundedRectangle(cornerRadius: 8))
    }

    /// A section's heading, the project page's way: the word, then a count or a short fact beside it
    /// in grey, and — for a block with an editor — the press that opens it at the far end.
    private func sectionHeader(_ title: String, detail: String? = nil) -> some View {
        sectionHeader(title, detail: detail) { EmptyView() }
    }

    private func sectionHeader<Trailing: View>(_ title: String, detail: String? = nil,
                                               @ViewBuilder trailing: () -> Trailing) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(title)
            if let detail {
                Text(detail).font(.orbitLabel).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 0)
            trailing().font(.orbitControl).textCase(nil)
        }
        .textCase(nil)
    }
}

// MARK: - the task card over one of the task's own runs

/// The task card (docs/task-run-sidebar-design.md): the web column's blocks in its order —
/// `TaskRunCardLogic.blocks` — drawn from the page's own sections, not a second look. The phone keeps
/// its ⋯ → Open Task entry (owner ruling 2026-11-26), so the card is the page that entry opens.
extension TaskDetailContent {
    /// The task card's words in the reader's language.
    fileprivate var cardWords: TaskRunCardCopy.Words { TaskRunCardCopy.Words(l10n) }

    /// The owner's confirmation as the page reads it: the card's Needs you.
    private func cardOwnerAction(_ task: TaskItem) -> OwnerConfirmations.PanelAction? {
        let read = tasks.ownerConfirmation?.taskId == task.id ? tasks.ownerConfirmation : nil
        return OwnerConfirmations.panelAction(
            read,
            taskIsOwnerConfirmed: task.completionCriterion == OwnerConfirmations.ownerConfirmedCriterion,
            taskUnsettled: task.status == .open || task.status == .inProgress,
            taskHasRuns: !(task.sessions ?? []).isEmpty)
    }

    private func cardState(_ task: TaskItem) -> TaskRunCardState? {
        TaskRunCardLogic.state(status: task.status, needsYou: cardOwnerAction(task) != nil,
                               running: TaskDetailLogic.liveRun(task) != nil)
    }

    func runCard(_ task: TaskItem, _ here: SessionRef) -> some View {
        let state = cardState(task)
        return List {
            ForEach(TaskRunCardLogic.blocks(state: state, hasBranch: cardSession?.branch != nil,
                                            hasRuns: !(task.sessions ?? []).isEmpty)) { block in
                cardBlock(task, here, state, block)
            }
        }
        .taskPageListStyle()
        .dockedListBackdrop(docked)
        .refreshable {
            await reload()
            await loadCardSession(here.id)
        }
        .task(id: here.id) { await loadCardSession(here.id) }
    }

    /// The branch the conversation works on: its own detail, the read the session page already makes.
    private func loadCardSession(_ id: String) async {
        guard let baseURL = model.baseURL else { return }
        if let detail = try? await APIClient(baseURL: baseURL, tokenStore: model.tokenStore).sessionDetail(id) {
            cardSession = detail
        }
    }

    @ViewBuilder
    private func cardBlock(_ task: TaskItem, _ here: SessionRef, _ state: TaskRunCardState?,
                           _ block: TaskRunCardBlock) -> some View {
        switch block {
        case .head:
            Section {
                cardHead(task, here, state)
                banners(task)
            }
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
        case .state:
            cardStateBlock(task, here, state)
        case .branch:
            if let session = cardSession { cardBranch(task, session, state) }
        case .doneMeans:
            cardDoneMeans(task, here)
            if cardDoneMeansShown {
                acceptanceSection(task)
                briefSection(task)
            }
        case .runs:
            cardRuns(task, here)
        case .runsWith:
            Section {
                HStack(spacing: 8) {
                    Text(cardRunsWithLine(task))
                        .font(.orbitSubtext)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Button(cardWords.edit) { editingEnvelope = true }
                        .font(.orbitSubtext)
                        .buttonStyle(.borderless)
                }
            }
        case .activity:
            Section {
                Button { cardActivityShown.toggle() } label: {
                    HStack(spacing: 8) {
                        Text(TaskRunCardLogic.activityLine(count: TaskDetailLogic.activity(task, evidence: tasks.evidence).count,
                                                           filedFrom: task.creatorSession, l10n: l10n))
                            .font(.orbitSubtext)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Image(systemName: "chevron.right")
                            .font(.orbitLabel.weight(.semibold))
                            .foregroundStyle(Color.secondary.opacity(0.7))
                            .rotationEffect(.degrees(cardActivityShown ? 90 : 0))
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("task-card-activity")
                if cardActivityShown {
                    ForEach(TaskDetailLogic.activity(task, evidence: tasks.evidence)) { item in
                        #if os(macOS)
                        if docked { webActivityRow(item, task) } else { activityRow(item, task) }
                        #else
                        activityRow(item, task)
                        #endif
                    }
                }
            }
        }
    }

    // MARK: head

    private func cardHead(_ task: TaskItem, _ here: SessionRef, _ state: TaskRunCardState?) -> some View {
        let pill = TaskRunCardLogic.pill(task, state: state, run: here,
                                         evidenceRevision: tasks.evidence.last?.revision,
                                         waitingOnAnother: waitingOnAnother(task), l10n: l10n)
        let landing = TaskLandingLogic.status(task.integration, taskStatus: task.status.rawValue, l10n: l10n)?.badge
        return VStack(alignment: .leading, spacing: 8) {
            if !docked {
                HStack(spacing: 8) {
                    Text(cardWords.kicker)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                    Spacer(minLength: 0)
                    Button { cardFullPage = true } label: {
                        Image(systemName: "arrow.up.left.and.arrow.down.right")
                            .font(.orbitLabel.weight(.semibold))
                            .frame(minWidth: 32, minHeight: 32)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(l10n.t(OrbitL10n.Projects.taskOpenFullPage))
                }
            }
            Text(task.title)
                .font(.title3.weight(.bold))
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
            // Beside a conversation, that one's header says it.
            if !docked { accountLine(task) }
            HStack(spacing: 8) {
                TaskStatusPill(pill: pill)
                    .accessibilityIdentifier("task-card-pill")
                if state == .done, let landing {
                    Text(landing.label)
                        .font(.orbitMeta)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(cardTone(landing.tone).opacity(0.15), in: Capsule())
                        .foregroundStyle(cardTone(landing.tone))
                        .lineLimit(1)
                }
                if let meta = TaskRunCardLogic.meta(state: state, run: here, day: cardDay) {
                    Text(meta).font(.orbitSubtext).foregroundStyle(.secondary).lineLimit(1)
                }
            }
        }
        .listRowInsets(EdgeInsets(top: 4, leading: 4, bottom: 4, trailing: 4))
    }

    // MARK: the state block

    @ViewBuilder
    private func cardStateBlock(_ task: TaskItem, _ here: SessionRef, _ state: TaskRunCardState?) -> some View {
        switch state {
        case .running:
            if let run = TaskDetailLogic.liveRun(task) {
                // Docked beside the conversation on the Mac, the web column's Now card (owner ruling 2026-12-04 G).
                #if os(macOS)
                if docked { webNowSection(task, run) } else { nowSection(task, run) }
                #else
                nowSection(task, run)
                #endif
            }
        case .needsYou:
            cardTinted(.orange) {
                Text(cardWords.reviewTheEvidence).font(.orbitSubtext.weight(.semibold))
                if let latest = tasks.evidence.last {
                    TaskEvidenceBody(row: latest) { showingEvidence = true }.id("\(task.id)#\(latest.revision)")
                }
                if let answerer = answersElsewhere(task) { AnswersToStrip(answerer: answerer) }
                HStack(spacing: 10) {
                    Button(cardWords.accept) { cardAccept(task, here) }
                        .buttonStyle(.borderedProminent)
                        .disabled(tasks.isMutating(task.id) || answersElsewhere(task) != nil)
                    Button(cardWords.sendBack) { cardOpenConfirmationCard(task, here) }
                        .buttonStyle(.bordered)
                }
                .padding(.top, 2)
            }
        case .done:
            let latest = tasks.evidence.last
            let round = TaskRunCardLogic.newestRound(task, run: here)
            let landing = TaskLandingLogic.status(task.integration, taskStatus: task.status.rawValue, l10n: l10n)?.badge
            cardTinted(.green) {
                Text(cardWords.delivered).font(.orbitSubtext.weight(.semibold))
                if let latest, latest.decision?.decision == "CONFIRM" {
                    cardCheckLine("✓", passed: true, Text(cardWords.evidenceAccepted(
                        latest.revision, cardClock(latest.decision?.decidedAt) ?? "")))
                } else if let round, round.exitCode == round.expectedExitCode, let code = round.exitCode {
                    cardCheckLine("✓", passed: true, Text(cardWords.checkExited(code, cardClock(round.finishedAt) ?? "")))
                } else {
                    cardCheckLine("✓", passed: true, Text(cardWords.done))
                }
                let landed = landing?.tone == "green"
                cardCheckLine(landed ? "✓" : "○", passed: landed ? true : nil,
                              Text(cardLandingLine(task, state)))
            }
        case .failed:
            let rounds = here.acceptanceRounds ?? []
            let note = task.comments?.last
            let executable = task.completionCriterion == "EXECUTABLE"
                && !(task.acceptanceCommand ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            cardTinted(.red) {
                Text(cardWords.whyItFailed).font(.orbitSubtext.weight(.semibold))
                if !rounds.isEmpty {
                    ForEach(rounds) { round in cardRoundLine(round) }
                } else if let error = here.error, !error.isEmpty {
                    Text(error).font(.orbitSubtext).fixedSize(horizontal: false, vertical: true)
                }
                if let note {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text("↳").font(.orbitLabel).foregroundStyle(.secondary)
                        VStack(alignment: .leading, spacing: 2) {
                            (Text(cardWords.latestNote(note.authorName ?? l10n.t(OrbitL10n.Projects.taskUnknownAuthor), cardDay(note.createdAt) ?? ""))
                                + Text(cardNoteShown ? note.body : TaskRunCardLogic.firstLine(note.body)))
                                .font(.orbitLabel)
                                .foregroundStyle(.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                            Button(cardNoteShown ? cardWords.showLess : cardWords.read) { cardNoteShown.toggle() }
                                .font(.orbitLabel)
                                .buttonStyle(.borderless)
                        }
                    }
                }
                // Three presses, as the web column's: the check, the task, or closing it.
                HStack(spacing: 8) {
                    if executable {
                        Button(cardWords.rerunTheCheck) { Task { _ = await tasks.rerunCheck(task.id) } }
                            .buttonStyle(.borderedProminent)
                    }
                    if executable {
                        Button(cardWords.retryTheTask) { Task { _ = await tasks.execute(task.id) } }
                            .buttonStyle(.bordered)
                            .disabled(!canStart(task))
                    } else {
                        Button(cardWords.retryTheTask) { Task { _ = await tasks.execute(task.id) } }
                            .buttonStyle(.borderedProminent)
                            .disabled(!canStart(task))
                    }
                }
                .disabled(tasks.isMutating(task.id))
                .padding(.top, 2)
                Button(cardWords.closeAsNotNeeded) { Task { await tasks.setStatus(task.id, .cancelled) } }
                    .buttonStyle(.bordered)
                    .disabled(tasks.isMutating(task.id))
            }
        case nil:
            EmptyView()
        }
    }

    /// One tinted card, the web column's `tdp-state`.
    private func cardTinted<Content: View>(_ tint: Color, @ViewBuilder _ content: () -> Content) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 7) { content() }
                .padding(.vertical, 4)
                .frame(maxWidth: .infinity, alignment: .leading)
                .listRowBackground(tint.opacity(0.1))
        }
    }

    /// A ✓ / ✕ / ○ line of the state block and the Done means checklist.
    private func cardCheckLine(_ glyph: String, passed: Bool?, _ text: Text, code: Bool = false) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 7) {
            Text(glyph)
                .font(.orbitSubtext.weight(.bold))
                .foregroundStyle(passed == true ? Color.green : passed == false ? Color.red : Color.secondary)
                .frame(width: 14)
            text
                .font(code ? .orbitMono : .orbitSubtext)
                .foregroundStyle(passed == nil ? Color.secondary : Color.primary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    /// `Acceptance check · exit 1, expected 0 · 06:53 on 432e94c · Output`; Output unfolds the round's tail
    /// (the conversation it scrolls to on the web is the page under this one).
    private func cardRoundLine(_ round: TaskAcceptanceRound) -> some View {
        let passed = round.exitCode == round.expectedExitCode
        let time = cardClock(round.finishedAt) ?? ""
        let line: Text = round.branchSha.map { sha in
            catalogText(l10n.segments(OrbitL10n.Projects.taskRoundOn, [
                "code": .text(round.exitCode.map(String.init) ?? l10n.t(OrbitL10n.Projects.taskRoundNone)),
                "expected": .text(String(round.expectedExitCode)), "time": .text(time),
                "sha": .text(String(sha.prefix(7)))])) { _, words in Text(verbatim: words) }
        } ?? Text(cardWords.round(exit: round.exitCode, expected: round.expectedExitCode, time: time))
        return VStack(alignment: .leading, spacing: 4) {
            cardCheckLine(passed ? "✓" : "✕", passed: passed, line)
            Button(cardWords.output) { cardOutputShown = cardOutputShown == round.id ? nil : round.id }
                .font(.orbitLabel)
                .buttonStyle(.borderless)
                .padding(.leading, 21)
            if cardOutputShown == round.id {
                Text((round.outputTail ?? "").isEmpty ? cardWords.printedNothing : (round.outputTail ?? ""))
                    .font(.orbitMonoFine)
                    .lineLimit(12)
                    .padding(6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.secondary.opacity(0.1), in: RoundedRectangle(cornerRadius: 6))
            }
        }
    }

    /// Accept answers from here when nothing else has to be answered with it: the task's own confirmation,
    /// or a waiting run whose report has no reviewer. A report under review is answered on its card.
    private func cardAccept(_ task: TaskItem, _ here: SessionRef) {
        let read = tasks.ownerConfirmation?.taskId == task.id ? tasks.ownerConfirmation : nil
        if case .confirm = cardOwnerAction(task) {
            Task { _ = await tasks.confirmOwner(task.id) }
        } else if let waiting = read?.waiting, waiting.review == nil {
            Task { _ = await tasks.confirmOwner(task.id, requestId: waiting.requestId) }
        } else {
            cardOpenConfirmationCard(task, here)
        }
    }

    /// The confirmation card is the conversation's: back down to it when it is this run's, else to that run.
    private func cardOpenConfirmationCard(_ task: TaskItem, _ here: SessionRef) {
        let read = tasks.ownerConfirmation?.taskId == task.id ? tasks.ownerConfirmation : nil
        if let waiting = read?.waiting, PublicID.storageKey(waiting.sessionId) != PublicID.storageKey(here.id) {
            openRoute(.session(waiting.sessionId))
        } else if overPage {
            if let onClose { onClose() } else { model.closeTaskOverPage() }
        } else {
            model.nav.pop()
        }
    }

    // MARK: Branch, Done means, Runs

    private func cardLandingLine(_ task: TaskItem, _ state: TaskRunCardState?) -> String {
        TaskRunCardLogic.landingLine(
            landing: TaskLandingLogic.status(task.integration, taskStatus: task.status.rawValue, l10n: l10n)?.badge?.label,
            mergeStatus: cardSession?.mergeStatus, mergeTarget: cardSession?.mergeTarget,
            // "Once you accept" is the reader's to do.
            main: cardMain(task), state: state == .needsYou && waitingOnAnother(task) != nil ? nil : state, l10n: l10n)
    }

    private func cardMain(_ task: TaskItem) -> String { task.integration?.mainBranch ?? "main" }

    private func cardBranch(_ task: TaskItem, _ session: SessionDetail, _ state: TaskRunCardState?) -> some View {
        let main = cardMain(task)
        let commits = session.branchCommits ?? []
        let merged = session.branchMerged == true
        return Section {
            Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 6) {
                cardKV(cardWords.branch) {
                    Text(session.branch ?? "").font(.orbitMono).lineLimit(1).truncationMode(.middle)
                }
                cardKV(cardWords.versus(main)) {
                    Text(merged ? cardWords.inMain(main) : cardWords.ahead(commits.count))
                }
                if !commits.isEmpty && !merged {
                    cardKV(cardWords.left) {
                        VStack(alignment: .leading, spacing: 3) {
                            ForEach(commits.prefix(3)) { commit in
                                (Text(commit.sha.prefix(7)).font(.orbitMono) + Text(" \(commit.subject)"))
                                    .lineLimit(2)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            if commits.count > 3 {
                                Text(cardWords.more(commits.count - 3)).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                cardKV(cardWords.landing) { Text(cardLandingLine(task, state)) }
            }
            .font(.orbitSubtext)
        } header: {
            sectionHeader(cardWords.branch)
        }
    }

    private func cardKV<Value: View>(_ label: String, @ViewBuilder _ value: () -> Value) -> some View {
        GridRow {
            Text(label).foregroundStyle(.secondary).gridColumnAlignment(.leading)
            value().frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func cardDoneMeans(_ task: TaskItem, _ here: SessionRef) -> some View {
        let executable = task.completionCriterion == "EXECUTABLE"
        let rows = TaskRunCardLogic.doneMeans(
            criteria: task.acceptanceCriteria,
            command: executable ? task.acceptanceCommand : nil,
            round: TaskRunCardLogic.newestRound(task, run: here),
            status: task.status,
            evidenceDecision: tasks.evidence.last?.decision?.decision)
        return Section {
            ForEach(rows) { row in
                cardCheckLine(row.glyph, passed: row.mark == .passed ? true : row.mark == .failed ? false : nil,
                              Text(row.code ? AttributedString(row.text) : cardInlineCode(row.text)), code: row.code)
            }
            HStack {
                Text(cardWords.criteriaTextBrief).font(.orbitLabel).foregroundStyle(.secondary)
                Spacer(minLength: 8)
                Button(cardDoneMeansShown ? cardWords.hide : cardWords.show) { cardDoneMeansShown.toggle() }
                    .font(.orbitLabel)
                    .buttonStyle(.borderless)
            }
        } header: {
            sectionHeader(cardWords.doneMeans)
        }
    }

    /// A criterion line with its `code` spans drawn as code, as the Markdown it was written in would.
    private func cardInlineCode(_ text: String) -> AttributedString {
        var out = AttributedString()
        for (i, part) in text.components(separatedBy: "`").enumerated() {
            var piece = AttributedString(part)
            if i % 2 == 1 { piece.swiftUI.font = Font.orbitMono }
            out += piece
        }
        return out
    }

    private func cardRuns(_ task: TaskItem, _ here: SessionRef) -> some View {
        let runs = task.sessions ?? []
        return Section {
            ForEach(Array(runs.enumerated()), id: \.element.id) { index, run in
                let isHere = PublicID.storageKey(run.id) == PublicID.storageKey(here.id)
                let sub = cardDay(run.createdAt)
                let line = HStack(spacing: 8) {
                    Circle().fill(sessionColor(run)).frame(width: 8, height: 8)
                    (Text(cardWords.run(runs.count - index)).fontWeight(.semibold)
                        + Text(sub.map { " · \($0)" } ?? "")
                        + Text(isHere ? cardWords.hereSuffix : "").foregroundStyle(Color.secondary))
                        .font(.orbitSubtext)
                    Spacer(minLength: 0)
                }
                if isHere {
                    line
                } else {
                    Button { openRoute(.session(run.id)) } label: { line.contentShape(Rectangle()) }
                        .buttonStyle(.plain)
                }
            }
        } header: {
            sectionHeader(cardWords.runs)
        }
    }

    /// `orbit-ws01 · Opus 5.5 · Claude Code`.
    private func cardRunsWithLine(_ task: TaskItem) -> String {
        let pin = runPin(task)
        let ranOn = task.model
            ?? (task.sessions ?? []).first(where: { $0.model != nil })?.model
            ?? (smartSelection ? nil : pin.runsWithModel)
        return [task.assignee?.name ?? l10n.t(OrbitL10n.Sessions.orbitLinkUnassigned), ranOn.map { runModelName($0, task) },
                ProviderEngines.cliName(pin.runEngine)]
            .compactMap { $0 }
            .joined(separator: " · ")
    }

    // MARK: words

    private func cardDay(_ iso: String?) -> String? {
        iso.flatMap(RelativeTime.parse)?.formatted(.dateTime.month(.abbreviated).day())
    }

    private func cardClock(_ iso: String?) -> String? {
        iso.flatMap(RelativeTime.parse)?.formatted(date: .omitted, time: .shortened)
    }

    private func cardTone(_ tone: String) -> Color {
        switch tone {
        case "green": return .green
        case "red": return .red
        case "amber": return .orange
        case "blue": return .blue
        default: return .secondary
        }
    }
}

/// A person or an agent as the browser draws one beside its name: the initial on the accent's tint.
#if os(macOS)
/// `webClock`'s two formatters per locale and time zone. Building a `DateFormatter` costs far more than
/// formatting with one, and the panel's Activity list formatted every row with two new ones per body pass.
private enum WebClockFormatters {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var cache: [String: (DateFormatter, DateFormatter)] = [:]

    static func pair(locale: Locale, timeZone: TimeZone) -> (day: DateFormatter, time: DateFormatter) {
        let key = locale.identifier + "|" + timeZone.identifier
        lock.lock()
        defer { lock.unlock() }
        if let hit = cache[key] { return hit }
        func make(_ template: String) -> DateFormatter {
            let f = DateFormatter()
            f.locale = locale
            f.timeZone = timeZone
            f.setLocalizedDateFormatFromTemplate(template)
            return f
        }
        let pair = (make("MMMd"), make("jmm"))
        cache[key] = pair
        return pair
    }
}

// MARK: - the web panel's Now, Followed by and Activity (owner ruling 2026-12-04 I)

/// The blocks the web's `TaskDetailPanel` draws, for the Mac's panel (`macPanel`): the Now card as a tinted box, the
/// watches as `.watch-row` cards under "Followed by (N)", and Activity with the web's clock time leading each row.
/// The iPhone keeps the page's own blocks.
extension TaskDetailContent {
    /// The web's `fmt`: short month, day, hour and minute in the reader's locale ("Dec 9, 5:10 AM"); "—" for none.
    static func webClock(_ iso: String?, locale: Locale = .current, timeZone: TimeZone = .current) -> String {
        guard let iso, let date = RelativeTime.parse(iso) else { return "—" }
        let (day, time) = WebClockFormatters.pair(locale: locale, timeZone: timeZone)
        return "\(day.string(from: date)), \(time.string(from: date))"
    }

    /// `.tdp-now`: a 10pt-round box on `--brand-tint` with a `--brand-border` edge; the avatar, "<agent> is working"
    /// and `Started Dec 9, 5:10 AM · Opus 5.5`, then the position it last reported.
    func webNowSection(_ task: TaskItem, _ run: SessionRef) -> some View {
        let agentName = run.agent?.name ?? task.assignee?.name
        let name = agentName ?? l10n.t(OrbitL10n.Projects.taskTheAgent)
        let progress = TaskDetailLogic.progress(task)
        let sub = [l10n.taskDetail.startedAt(Self.webClock(run.createdAt)), run.model.map { runModelName($0, task) }]
            .compactMap { $0 }
            .joined(separator: " · ")
        return Section {
            Button { openRoute(.session(run.id)) } label: {
                VStack(alignment: .leading, spacing: 10) {
                    HStack(spacing: 10) {
                        TaskAvatar(name: name, size: 24)
                        // The web's line boxes: a 14 px title on a 21 px line, the 12 px sub on an 18 px one.
                        VStack(alignment: .leading, spacing: 0) {
                            Text(run.taskRunState == .running ? l10n.taskDetail.isWorking(agentName) : sessionLabel(run, task))
                                .font(.orbitProseStrong)
                                .foregroundStyle(OrbitTokens.Palette.text1)
                                .frame(minHeight: 21)
                            Text(sub)
                                .font(.orbitLabel)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                                .lineLimit(1)
                                .frame(minHeight: 18)
                        }
                        Spacer(minLength: 0)
                    }
                    if let progress {
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                if let step = TaskDetailLogic.progressStep(progress, l10n: l10n) {
                                    Text(step).font(.orbitSubtext.weight(.semibold)).foregroundStyle(OrbitTokens.Palette.text1)
                                }
                                if let phase = progress.phase {
                                    Text(phase).font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text2).lineLimit(2)
                                }
                            }
                            if let fraction = TaskDetailLogic.progressFraction(progress) {
                                ProgressView(value: fraction).tint(.accentColor)
                            }
                            if let message = progress.message {
                                Text(message).font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text1)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            if let at = progress.lastProgressAt {
                                Text(l10n.taskDetail.lastProgress(Self.webClock(at)))
                                    .font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text2)
                            }
                        }
                    }
                }
                .padding(.vertical, 11)   // the web's 10 px padding inside its 1 px border
                .padding(.horizontal, 13)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(OrbitTokens.Palette.brandTint, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(OrbitTokens.Palette.brandBorder, lineWidth: 1))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            // The web's 41 pt from Now to its card; the Form row gives 38.
            .padding(.top, 3)
        } header: {
            sectionHeader(l10n.taskDetail.nowHeading)
        }
    }

    /// The web's `TaskFollowedBy`: "Followed by (N)" with Follow task at its right, each live watch as a
    /// `.watch-row` card (state, condition, `Then notify you · 0 met · checked 2m ago · expires in 6d`),
    /// and the ended ones counted under them.
    func webFollowedBySection(_ task: TaskItem) -> some View {
        let store = model.watches
        let followers = TaskDetailLogic.followers(of: task.id, in: store?.watches ?? [])
        let now = Date()
        return Section {
            VStack(alignment: .leading, spacing: 6) {
                if let store, !store.loadState.hasLoaded, store.loadState.loading {
                    Text(l10n.taskDetail.loadingWatches).font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text3)
                } else if let store, store.loadState.lastLoadFailed, !store.loadState.hasLoaded {
                    Text(l10n.taskDetail.watchesUnavailable).font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text3)
                } else if followers.live.isEmpty {
                    Text(l10n.taskDetail.nothingWatching).font(.orbitSubtext).foregroundStyle(OrbitTokens.Palette.text3)
                } else {
                    ForEach(followers.live) { watch in webWatchRow(watch, now: now) }
                }
            }
        } header: {
            sectionHeader(l10n.taskDetail.followedByHeading(count: followers.live.count)) {
                Button { following = true } label: {
                    Label(l10n.taskDetail.followTask, systemImage: "eye")
                }
                .buttonStyle(MacWebButtonStyle(small: true))
                .disabled(store == nil)
            }
        }
    }

    /// `.watch-row`: the state pill, the condition in semibold over its line, and Open at the right, on a raised card.
    private func webWatchRow(_ watch: Watch, now: Date) -> some View {
        let problem = WatchProjection.cardProblem(for: watch, l10n: l10n)
        let then: String
        if let problem { then = problem.title }
        else if watch.action == .notifyUser { then = l10n.t(OrbitL10n.Projects.watchThenNotify) }
        else {
            then = l10n.t(OrbitL10n.Projects.watchThenResume, ["session": .text(watch.observerSessionId.flatMap { model.session(id: $0)?.title }
                ?? l10n.t(OrbitL10n.Projects.watchWaitingSession))])
        }
        var parts = [then, WatchProjection.cardProgress(for: watch, l10n: l10n), watch.lastEvaluatedAt == nil
            ? l10n.t(OrbitL10n.Projects.watchCheckedNever)
            : l10n.t(OrbitL10n.Projects.watchChecked, ["ago": .text(WatchProjection.cardAgo(watch.lastEvaluatedAt, now: now, l10n: l10n))])]
        if WatchStateMachine.isLive(watch.state), let expiry = WatchProjection.cardExpiry(for: watch, now: now, l10n: l10n) {
            parts.append(l10n.t(OrbitL10n.Projects.watchExpires, ["when": .text(expiry.text)]))
        }
        let edge: Color = problem?.tone == .error ? OrbitTokens.Palette.error.opacity(0.4)
            : problem?.tone == .warning ? OrbitTokens.Palette.warningBorder : OrbitTokens.Palette.borderSubtle
        let paused = watch.state == .paused
        let ink = paused ? OrbitTokens.Palette.text2 : OrbitTokens.Palette.brand
        return HStack(spacing: 8) {
            HStack(spacing: 5) {
                Circle().fill(ink).frame(width: 6, height: 6)
                Text(l10n.t(paused ? OrbitL10n.Sessions.linePaused : OrbitL10n.Sessions.transcriptTasksWatching)).font(.orbitCaps).foregroundStyle(ink)
            }
            .padding(.horizontal, 8)
            .frame(height: 20)
            .background(paused ? OrbitTokens.Palette.bgSunken : OrbitTokens.Palette.brandTint, in: Capsule())
            .overlay(Capsule().strokeBorder(paused ? OrbitTokens.Palette.border : OrbitTokens.Palette.brandBorder))
            .fixedSize()
            VStack(alignment: .leading, spacing: 1) {
                Text(WatchProjection.cardCondition(for: watch, l10n: l10n))
                    .font(.orbitSubtext.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .lineLimit(1)
                Text(parts.joined(separator: " · "))
                    .font(.orbitLabel)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.vertical, 7)
        .padding(.horizontal, 8)
        .background(OrbitTokens.Palette.bgBase, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(edge, lineWidth: 1))
    }

    /// The web's Activity: one timeline, oldest first. A filed, evidence or decision row leads with its clock time in a
    /// 96pt column (`.tdp-activity-row`); a run is the web's `.tdp-session` row; a comment its `.tdp-comment`.
    func webActivitySection(_ task: TaskItem) -> some View {
        Section {
            ForEach(TaskDetailLogic.activity(task, evidence: tasks.evidence)) { item in
                webActivityRow(item, task)
            }
        } header: {
            sectionHeader(l10n.taskDetail.activityHeading)
        }
    }

    @ViewBuilder
    func webActivityRow(_ item: TaskActivityItem, _ task: TaskItem) -> some View {
        switch item {
        case .filed(let at):
            let creator = TaskDetailLogic.creatorName(task, agents: model.agents?.items ?? [])
                ?? tasks.item(task.id)?.creatorName
            webTimedRow(at) {
                let source = task.creatorSession
                let segments = l10n.taskDetail.filed(
                    by: creator, from: source.map { $0.title ?? l10n.t(OrbitL10n.Sessions.listUntitled) })
                HStack(alignment: .firstTextBaseline, spacing: 0) {
                    ForEach(Array(segments.enumerated()), id: \.offset) { _, segment in
                        switch segment {
                        case .text(let words):
                            Text(verbatim: words)
                        case .tag(0, let inner):
                            Text(verbatim: catalogPlain(inner)).fontWeight(.semibold)
                        case .tag(_, let inner):
                            Button { if let source { openRoute(.session(source.id)) } } label: {
                                Text(verbatim: catalogPlain(inner)).foregroundStyle(OrbitTokens.Palette.brand).lineLimit(1)
                            }
                            .buttonStyle(.plain)
                            .help(l10n.taskDetail.filedFromHint)
                        }
                    }
                }
            }
        case .run(let session):
            webRunRow(session, task)
        case .comment(let comment):
            webCommentRow(comment)
        case .evidenceSubmitted(_, let at), .evidenceDecided(_, _, _, let at, _):
            webTimedRow(at) { Text(TaskDetailLogic.activityText(item, l10n: l10n, reader: model.teamReader) ?? "").fontWeight(.semibold) }
        }
    }

    private func webTimedRow<Content: View>(_ at: String?, @ViewBuilder _ content: () -> Content) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text(Self.webClock(at))
                .font(.orbitLabel)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .frame(minWidth: 96, alignment: .leading)
            content()
                .font(.orbitSubtext)
                .foregroundStyle(OrbitTokens.Palette.text1)
            Spacer(minLength: 0)
        }
        .padding(.vertical, 6)
    }

    /// `.tdp-session`: the state dot, the workspace (or "This conversation") over `Dec 8, 5:10 AM · Opus 5.5 · default
    /// effort` and its tier tag, the state's badge at the right; a failed run on `--error-bg`. The row is the way in.
    private func webRunRow(_ session: SessionRef, _ task: TaskItem) -> some View {
        let route = TaskDetailLogic.runRoute(session, smartSelection: smartSelection)
        let name: (String) -> String = { runModelName($0, task) }
        let facts = runFacts(session, task)
        let state = SessionDisplay.state(facts)
        let running = state.map { $0 == .running } ?? (session.resolvedRunState == .running)
        let failed = (SessionDisplay.marks(facts) ?? []).contains(.failed) || session.resolvedRunState == .failed
        let here = hereSessionID.map { PublicID.storageKey($0) == PublicID.storageKey(session.id) } ?? false
        let ranOn = TaskDetailLogic.runModelLine(session, smartSelection: smartSelection, modelLabel: name, l10n: l10n)
        let dot: Color = running ? OrbitTokens.Palette.brand
            : failed ? OrbitTokens.Palette.error
            : session.resolvedRunState == .succeeded ? OrbitTokens.Palette.successSolid : OrbitTokens.Palette.text3.opacity(0.55)
        return VStack(alignment: .leading, spacing: 4) {
            Button { if !here { openRoute(.session(session.id)) } } label: {
                HStack(spacing: 8) {
                    Circle().fill(dot).frame(width: 8, height: 8)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(here ? l10n.t(OrbitL10n.Projects.taskThisConversation) : (session.agent?.name ?? session.title ?? l10n.t(OrbitL10n.Sessions.listUntitled)))
                            .font(.orbitSubtext)
                            .foregroundStyle(OrbitTokens.Palette.text1)
                            .lineLimit(1)
                        HStack(spacing: 6) {
                            Text([Self.webClock(session.createdAt), ranOn].compactMap { $0 }.joined(separator: " · "))
                                .font(.orbitBadge)
                                .foregroundStyle(OrbitTokens.Palette.text3)
                                .lineLimit(1)
                            if let route, route.applied { routeTierTag(route) }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Text(state?.word ?? sessionLabel(session, task))
                        .font(.orbitBadge)
                        .foregroundStyle(running ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text2)
                        .padding(.horizontal, 7)
                        .frame(height: 18)
                        .background(running ? OrbitTokens.Palette.brandTint : OrbitTokens.Palette.bgSunken, in: Capsule())
                        .overlay(Capsule().strokeBorder(running ? OrbitTokens.Palette.brandBorder : OrbitTokens.Palette.border))
                        .fixedSize()
                    SessionMarkPills(marks: SessionDisplay.marks(facts) ?? [])
                    if let waiting = waitingOnAnother(session, task) {
                        Text(waiting).font(.orbitBadge).foregroundStyle(OrbitTokens.Palette.text2).fixedSize()
                    }
                }
                .padding(.vertical, 8)
                .padding(.horizontal, 10)
                .background(failed ? OrbitTokens.Palette.error.opacity(0.08) : Color.clear,
                            in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if let route, !route.applied {
                Button {
                    routeWhy = TaskRouteWhy(id: session.id, title: l10n.taskDetail.why(TaskDetailLogic.routePick(route, modelLabel: name)),
                                            reasons: route.reasons, footer: TaskDetailLogic.routeWhyFooter(route, l10n: l10n))
                } label: {
                    Text(l10n.taskDetail.wouldHavePicked(TaskDetailLogic.routePick(route, modelLabel: name), level: route.level ?? ""))
                        .font(.orbitLabel)
                        .foregroundStyle(Color.purple)
                }
                .buttonStyle(.plain)
                .padding(.leading, 26)
            }
            if let relaxed = session.route?.relaxedRun { RelaxedRunNote(sentence: relaxed) }
        }
    }

    /// `.tdp-comment`: the 24pt avatar, the author and the clock time, then the body.
    private func webCommentRow(_ comment: TaskComment) -> some View {
        HStack(alignment: .top, spacing: 10) {
            TaskAvatar(name: comment.authorName, size: 24)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 8) {
                    Text(comment.authorName ?? l10n.t(OrbitL10n.Projects.taskUnknownAuthor)).font(.orbitSubtext.weight(.semibold))
                    Text(Self.webClock(comment.createdAt)).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
                }
                FoldableMarkdown(source: comment.body, foldedHeight: 140)
            }
        }
        .padding(.vertical, 6)
    }
}
#endif

/// An action row button's icon and words, centred as one and both in the button's own colour. A list row's own label
/// style tints the icon with the accent, which cannot be seen on a prominent button and leaves its words off centre.
private struct ActionRowLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 6) {
            configuration.icon
            configuration.title
        }
    }
}

private struct TaskAvatar: View {
    let name: String?
    /// 20 on the page; the web panel's Now card and comments draw theirs at 24 (`Avatar size={24}`).
    var size: CGFloat = 20

    var body: some View {
        Text(String((name ?? "?").prefix(1)).uppercased())
            .font(.orbitMeta.weight(.bold))
            .foregroundStyle(Color.accentColor)
            .frame(width: size, height: size)
            .background(Color.accentColor.opacity(0.14), in: Circle())
            .accessibilityHidden(true)
    }
}

private extension View {
    /// Grouped cards on iOS — the project page's — and the platform's plain inset list on macOS.
    @ViewBuilder func taskPageListStyle() -> some View {
        #if os(iOS)
        self.listStyle(.insetGrouped)
            .headerProminence(.increased)
        #else
        self.listStyle(.inset)
        #endif
    }

    /// Docked in a right sidebar, hide the system list backdrop so rows sit directly on the
    /// column's own white (`OrbitTokens.Palette.bgBase`, the iPad's `systemBackground`).
    @ViewBuilder func dockedListBackdrop(_ docked: Bool) -> some View {
        if docked {
            self.scrollContentBackground(.hidden)
        } else {
            self
        }
    }
}

/// Bounded, server-searched prerequisite picker.
private struct TaskDependencyPicker: View {
    @Environment(\.l10n) private var l10n
    @Environment(\.dismiss) private var dismiss
    let tasks: TasksModel
    let taskID: String
    let existing: Set<String>
    @State private var query = ""

    var body: some View {
        NavigationStack {
            List {
                if tasks.dependencyCandidatesLoading && tasks.dependencyCandidates.isEmpty {
                    ProgressView().frame(maxWidth: .infinity)
                } else {
                    ForEach(candidates) { candidate in
                        Button {
                            add(candidate)
                        } label: {
                            HStack(spacing: 8) {
                                TaskStatusPill(pill: TaskListLogic.pill(candidate, l10n: l10n))
                                Text(candidate.title).foregroundStyle(.primary).lineLimit(2)
                            }
                        }
                        .disabled(tasks.isMutating(taskID))
                    }
                }
            }
            .overlay {
                if !tasks.dependencyCandidatesLoading && candidates.isEmpty {
                    ContentUnavailableView(l10n.t(OrbitL10n.Projects.depNoMatchingTasks), systemImage: "magnifyingglass")
                }
            }
            .navigationTitle(l10n.taskDetail.addPrerequisite)
            .searchable(text: $query, prompt: l10n.t(OrbitL10n.Projects.listSearch))
            .task(id: query) {
                tasks.beginDependencyCandidateSearch()
                do { try await Task.sleep(nanoseconds: 250_000_000) }
                catch { return }
                await tasks.loadDependencyCandidates(query: query)
            }
            .onDisappear { tasks.clearDependencyCandidates() }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(l10n.t(OrbitL10n.Common.cancel)) { dismiss() } }
            }
        }
    }

    private var candidates: [TaskItem] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return tasks.dependencyCandidates.filter { candidate in
            candidate.id != taskID
                && !existing.contains(candidate.id)
                && (needle.isEmpty || candidate.title.localizedCaseInsensitiveContains(needle))
        }
    }

    /// Add the picked task as this one's prerequisite, and close once the server takes it.
    private func add(_ candidate: TaskItem) {
        Task {
            if await tasks.addDependency(taskID, dependsOn: candidate.id) {
                dismiss()
            }
        }
    }
}
/// A catalog sentence with tagged runs, as one `Text`: plain runs verbatim, each tag drawn by `style`.
fileprivate func catalogText(_ segments: [OrbitL10n.Segment], _ style: (Int, String) -> Text) -> Text {
    segments.reduce(Text(verbatim: "")) { line, segment in
        switch segment {
        case .text(let words): return line + Text(verbatim: words)
        case .tag(let tag, let inner): return line + style(tag, catalogPlain(inner))
        }
    }
}

/// The words of catalog segments with their tags dropped.
fileprivate func catalogPlain(_ segments: [OrbitL10n.Segment]) -> String {
    segments.map { segment in
        switch segment {
        case .text(let words): return words
        case .tag(_, let inner): return catalogPlain(inner)
        }
    }.joined()
}

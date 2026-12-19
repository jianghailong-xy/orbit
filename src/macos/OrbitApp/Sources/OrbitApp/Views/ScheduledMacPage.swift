#if os(macOS)
import SwiftUI
import OrbitKit

// The Scheduled section on the Mac (docs/mocks/scheduled-tasks/web/01-board.png, 02-board.png ⑤): the Mac follows the
// WEB board, not the phone's. The session column holds the timeline — "Scheduled 7", the workspace filter and Show
// past runs, the groups with the web's long row line, and the line at the end — and the detail column is the
// right-hand panel: a row's detail or a draft's create card. Every rule and word is OrbitKit's
// (ScheduleDisplay, ScheduleCopy); the rows, detail panel, draft panel
// and cards are I1's views, shared with the phone (ScheduledPage.swift, ScheduleCards.swift).

private typealias SC = ScheduleCopy

/// The timeline column (web board 01 ① ② ③ ⑤).
struct ScheduledMacPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.macSidebarCollapsed) private var macSidebarCollapsed
    @Environment(\.macWindowFullScreen) private var macWindowFullScreen
    @State private var typed = ""
    @State private var asking = false
    @AppStorage("scheduled.quickAddWorkspace") private var chosenWorkspace = ""
    /// The schedule a row's right-click asked to delete, and the run it asked to stop, while the question is up.
    @State private var deleting: ScheduleView?
    @State private var stopping: ScheduleRunView?

    var body: some View {
        Group {
            if let scheduled = model.scheduled {
                content(scheduled)
            }
        }
        .navigationTitle(SC.Page.title)
    }

    private func content(_ scheduled: ScheduledModel) -> some View {
        let now = Date()
        let groups = scheduled.timeline(now: now)
        let empty = scheduled.loaded && scheduled.shownSchedules.isEmpty && scheduled.drafts.isEmpty
            && scheduled.shownWaitingTasks.isEmpty && scheduled.workspaceFilter == nil
        return ScrollViewReader { proxy in
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                header(scheduled)
                // A condition's items and a scheduled task's, whole, under the head: each answers at its own door. There is
                // no Waiting on you sheet (docs/mocks/waiting-on-you-removal; the owner, 2026-11-16).
                ForEach(model.ownerRequests?.conditionItems ?? []) { item in
                    ConditionWaitingCardView(item: item).padding(.vertical, 6)
                }
                ForEach(model.ownerRequests?.scheduleItems ?? []) { item in
                    ScheduleWaitingCardView(item: item).padding(.vertical, 6)
                }
                if empty {
                    // Empty (board ⑤): the tools row holds the Chat button alone, then the lead, the line, and three
                    // examples a click puts on the line.
                    HStack { Spacer(); chatButton }.padding(.top, 6)
                    Text(SC.Empty.lead)
                        .font(.orbitSubtext).foregroundStyle(.secondary)
                        .padding(.top, 10).padding(.bottom, 14)
                    quickAdd(scheduled)
                    ForEach(SC.Empty.examples, id: \.self) { example in
                        Button { typed = example } label: {
                            Text("“\(example)”").font(.orbitSubtext).foregroundStyle(.secondary)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.vertical, 7)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        Divider()
                    }
                } else {
                    tools(scheduled)
                    ForEach(groups) { group in
                        groupHeader(group, first: group.id == groups.first?.id)
                        ForEach(ScheduleTimelineRows.rows(group, scheduled: scheduled, now: now, wide: true,
                                                          openTask: { id in model.route(to: .task(id)) })) { row in
                            // A clicked past run is the tinted row, not its schedule's row further down.
                            rowView(row, scheduled, selected: isSelected(row, scheduled))
                                .id(row.id)
                        }
                    }
                    quickAdd(scheduled).padding(.top, 23)
                }
                if let error = scheduled.errorText {
                    Text(error).font(.orbitLabel).foregroundStyle(.red).padding(.top, 6)
                }
            }
            .padding(.horizontal, 44)
            .padding(.bottom, 28)
        }
        // ↑ / ↓ move the selection to the row above or below, as a click on it would, and stop at the ends (the web's
        // ScheduledPage keyboard). Typing, sheets and other tables keep the keys (`MacArrowKeyHandling`).
        .onMacSessionListArrowStep(
            isEnabled: {
                model.selectedSection == .scheduled && !model.searchOpen && !model.settingsPresented
                    && deleting == nil && stopping == nil
            },
            onStep: { step($0, scheduled, proxy: proxy) }
        )
        }
        .task {
            await scheduled.load()
            // A server that sends the window's runs with the list needs no other read to draw the page.
            if scheduled.listRuns == nil {
                for s in scheduled.schedules { await scheduled.loadDetail(s.id) }
            }
        }
        // The column's session streams while it is the one shown (a run's, or a change conversation).
        .onChange(of: scheduled.columnSessionID, initial: true) { _, _ in model.syncConsoleFocus() }
        .onDisappear { model.syncConsoleFocus() }
        // A row's Delete and Stop ask first, as the detail panel's ⋯ → Delete does.
        .orbitConfirmation({ ScheduleDisplay.deleteTitle($0.title) },
                           isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                           presenting: deleting) { schedule in
            Button(SC.DeleteConfirm.confirm, role: .destructive) {
                Task { @MainActor in await scheduled.delete(schedule.id) }
            }
            Button(SC.DeleteConfirm.cancel, role: .cancel) {}
        } message: { _ in
            Text(SC.DeleteConfirm.body)
        }
        .orbitConfirmation({ _ in SC.StopConfirm.title },
                           isPresented: Binding(get: { stopping != nil }, set: { if !$0 { stopping = nil } }),
                           presenting: stopping) { run in
            Button(SC.StopConfirm.confirm, role: .destructive) {
                Task { @MainActor in await scheduled.stop(runID: run.id, scheduleID: run.scheduleId) }
            }
            Button(SC.StopConfirm.cancel, role: .cancel) {}
        } message: { _ in
            Text(SC.StopConfirm.body)
        }
        .accessibilityIdentifier("scheduled-mac-page")
    }

    /// The row the open panel is for: a clicked run's row, else the schedule's own row, or a draft's.
    private func isSelected(_ row: ScheduleRowModel, _ scheduled: ScheduledModel) -> Bool {
        if case .draft(let card) = row.kind {
            return scheduled.inspectedID == nil
                && scheduled.draftPanel?.sessionID == (card.askedBySessionId ?? card.id)
        }
        return row.runID.map { $0 == scheduled.inspectedRunID }
            ?? (scheduled.inspectedRunID == nil && row.scheduleID.map {
                PublicID.storageKey($0) == scheduled.inspectedID.map(PublicID.storageKey)
            } ?? false)
    }

    /// One ↑ / ↓ press: opens the row above or below the selected one, top to bottom as drawn. A waiting task's row
    /// opens the task page instead of selecting, so the cursor steps over it. A selected run whose row is no longer
    /// drawn steps on from its schedule's row; nothing selected starts at the first (↓) or the last (↑) row.
    private func step(_ direction: StepDirection, _ scheduled: ScheduledModel, proxy: ScrollViewProxy) -> Bool {
        let now = Date()
        let rows = scheduled.timeline(now: now)
            .flatMap { ScheduleTimelineRows.rows($0, scheduled: scheduled, now: now, wide: true) }
            .filter { if case .task = $0.kind { return false } else { return true } }
        guard !rows.isEmpty else { return false }
        let inspected = scheduled.inspectedID.map(PublicID.storageKey)
        let at = rows.firstIndex { isSelected($0, scheduled) }
            ?? rows.firstIndex { row in
                scheduled.inspectedRunID != nil && inspected != nil
                    && row.scheduleID.map(PublicID.storageKey) == inspected
            }
        let down = direction == .next
        let next = at.map { $0 + (down ? 1 : -1) } ?? (down ? 0 : rows.count - 1)
        // At an end the key is still ours: nothing else on the page should move.
        guard rows.indices.contains(next) else { return true }
        rows[next].open()
        proxy.scrollTo(rows[next].id)
        return true
    }

    /// "Scheduled" in the boards' blue and the count at the right (Reminders' head).
    private func header(_ scheduled: ScheduledModel) -> some View {
        let extraLeading = max(
            0,
            MacChromeLayout.headerLeading(
                collapsed: macSidebarCollapsed,
                fullScreen: macWindowFullScreen,
                natural: 44
            ) - 44
        )
        return HStack(alignment: .firstTextBaseline) {
            Text(SC.Page.title)
                .font(.orbitDisplayTitle)
                .foregroundStyle(OrbitTokens.Palette.brand)
            Spacer()
            Text("\(scheduled.shownSchedules.count + scheduled.shownWaitingTasks.count)")
                .font(.orbitDisplayTitle)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .accessibilityIdentifier("scheduled-count")
        }
        // The 44pt band centred on the 34pt title line, whose ink is 48 down the window as the web's (its `h1` starts
        // at 35, in a 47pt line): 8 under the web's page top. The 11 under it keeps the filter on the web's place.
        .frame(height: MacChromeLayout.panelHeaderHeight)
        .padding(.vertical, -MacChromeLayout.bandOverhang(onRow: 34))
        .padding(.leading, extraLeading)
        .padding(.top, MacChromeLayout.webPageTop + 8)
        .padding(.bottom, 11)
    }

    /// The workspace filter (web board ① ④).
    private func tools(_ scheduled: ScheduledModel) -> some View {
        @Bindable var scheduled = scheduled
        let label = scheduled.workspaceFilter.flatMap { id in scheduled.workspaces.first { $0.id == id }?.name }
            ?? SC.Page.allWorkspaces
        return HStack {
            OrbitMenu(align: .leading, minWidth: 200) {
                OrbitMenuAction(SC.Page.allWorkspaces, selected: scheduled.workspaceFilter == nil) {
                    scheduled.workspaceFilter = nil
                }
                for w in scheduled.workspaces {
                    OrbitMenuAction(w.name, selected: scheduled.workspaceFilter == w.id) {
                        scheduled.workspaceFilter = w.id
                    }
                }
            } label: { isOpen in
                Text("\(label) ▾")
                    .font(.orbitLabel)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .padding(.horizontal, 8).padding(.vertical, 3)
                    .background(Capsule().fill(isOpen ? OrbitTokens.Palette.bgHover : Color.clear))
                    .overlay(Capsule().strokeBorder(OrbitTokens.Palette.border))
            }
            .fixedSize()
            .accessibilityIdentifier("scheduled-filter")
            Spacer()
            chatButton
        }
        .padding(.top, 6)
    }

    /// The chat's button at the tools row's far right, as the web's (board scheduled-chat 01 ①, 4): it opens the third
    /// column beside the panel. In the page, not the window's toolbar, because the web draws it there. (A toolbar item
    /// once trapped the app beside the unified-titlebar hook's own NSToolbar; main 973c69d913 lets SwiftUI own the
    /// toolbar, so that trap is gone either way.)
    private var chatButton: some View {
        ScheduledChatButton()
            .buttonStyle(.plain)
            .font(.orbitLabel)
            .padding(.horizontal, 7).padding(.vertical, 3)
            .background(RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(chatOpen ? OrbitTokens.Palette.brandTint : OrbitTokens.Palette.bgRaised))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
                .strokeBorder(chatOpen ? OrbitTokens.Palette.brandBorder : OrbitTokens.Palette.border))
            .contentShape(Rectangle())
            .fixedSize()
    }

    private var chatOpen: Bool { model.scheduledChat.map { $0.presented && !$0.asSheet } ?? false }

    /// "Today  Fri, Nov 14"; Paused grey (web board ① 2–3).
    private func groupHeader(_ group: ScheduleDisplay.TimelineGroup, first: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(group.title)
                .font(.orbitHeader)
                .foregroundStyle(group.key == .paused ? OrbitTokens.Palette.text3 : OrbitTokens.Palette.text1)
            if let subtitle = group.subtitle {
                Text(subtitle).font(.orbitSubtext).foregroundStyle(.secondary)
            }
            Spacer()
        }
        // The web's `.sched-group > h2`: 20 over the group, its rule 25pt under the heading's ink, 2 under the rule. Under
        // the tools row the first takes 7 more, the Mac's chips making that row 7 shorter than the web's 28.
        .padding(.top, first ? 27 : 20).padding(.bottom, 11)
        .overlay(alignment: .bottom) { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
        .padding(.bottom, 2)
    }

    /// One row: the state circle, the title with its tag and time at the end, and the long line under it. The row a
    /// panel is open for is tinted, as the web's selected row.
    private func rowView(_ row: ScheduleRowModel, _ scheduled: ScheduledModel, selected: Bool) -> some View {
        // The phone's long-press menu on a right-click (ScheduleRowActions); the Mac has no row swipes.
        let actions = ScheduleRowActions(row.kind, model: model, scheduled: scheduled,
                                         askRename: { s in
                                             // The schedule's detail opens, its title already a field.
                                             scheduled.draftPanel = nil
                                             scheduled.changeDraft = nil
                                             scheduled.inspectedID = s.id
                                             scheduled.inspectedAsSchedule = true
                                             scheduled.renamingID = s.id
                                         },
                                         askDelete: { deleting = $0 }, askStop: { stopping = $0 },
                                         openTask: { id in model.route(to: .task(id)) })
        return Button(action: row.open) {
            HStack(alignment: .top, spacing: 10) {
                ScheduleCircleGlyph(view: row.circle, size: 18).padding(.top, 1)
                // The web's row (`.sched-row`): a 21pt title line, 1 under it the 18pt line, 9 over and 9 under, and
                // the rule: 59pt from row to row.
                VStack(alignment: .leading, spacing: 1) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(row.title)
                            .font(.orbitControl)
                            .italic(row.draft)
                            .foregroundStyle(row.draft || row.paused ? .secondary : .primary)
                            .lineLimit(1)
                        Spacer(minLength: 8)
                        if let tag = row.circle.tag, row.circle.circle != .done, row.circle.circle != .muted {
                            Text(tag.text).font(.orbitMeta.weight(.semibold)).foregroundStyle(tag.tone.color)
                                .fixedSize()
                        }
                        if let reading = row.reading {
                            // A condition's row (condition-triggers board ④ ②): "6.9% · 1 min ago" where a timed row
                            // has its time, how far from firing and whether the probe is still alive.
                            (Text(reading.value).font(.orbitLabel.weight(.semibold)).foregroundColor(.primary)
                             + Text(reading.age.map { "\(SC.separator)\($0)" } ?? "").font(.orbitLabel)
                                .foregroundColor(.secondary))
                                .monospacedDigit()
                                .fixedSize()
                                .accessibilityIdentifier("schedule-row-reading")
                        } else if !row.time.isEmpty {
                            Text(row.time).font(.orbitListTitle).foregroundStyle(.secondary).monospacedDigit()
                                .fixedSize()
                        }
                    }
                    .frame(minHeight: 21)
                    HStack(alignment: .firstTextBaseline, spacing: 4) {
                        if row.repeats { Text("↻").accessibilityHidden(true) }
                        Text(row.line).truncationMode(.tail)
                    }
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .frame(minHeight: 18)
                    // The planned end on its own line, so the 400 pt column never cuts it off.
                    if let end = row.end {
                        Text(end).font(.orbitLabel).foregroundStyle(.secondary).accessibilityIdentifier("schedule-row-end")
                    }
                    if let last = row.last { ScheduleLastRunText(line: last) }
                }
            }
            .padding(.top, 9).padding(.bottom, 10).padding(.horizontal, 8)
            .background(selected ? OrbitTokens.Palette.brandTint : Color.clear,
                        in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .overlay(alignment: .bottom) {
                Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
                    .padding(.leading, 36).opacity(selected ? 0 : 1)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, -8)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("schedule-row")
        .contextMenu { actions.menuContent }
    }

    /// The line at the end (web board ③): one sentence and the workspace it goes to, ↵ asks. Not a form: an agent sets
    /// the schedule up from it in an ordinary conversation, and its card comes back here as a draft.
    private func quickAdd(_ scheduled: ScheduledModel) -> some View {
        let agents = model.orderedAgents
        let workspace = agents.first { $0.id == chosenWorkspace }
            ?? agents.first { $0.id == scheduled.workspaceFilter } ?? agents.first
        return HStack(spacing: 10) {
            Image(systemName: "plus.circle.fill")
                .font(.title3)
                .foregroundStyle(Color.accentColor)
            TextField(SC.QuickAdd.placeholder, text: $typed)
                .textFieldStyle(.plain)
                .font(.orbitControl)
                .disabled(asking)
                .onSubmit {
                    let sentence = typed.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !sentence.isEmpty, let workspace else { return }
                    asking = true
                    Task { @MainActor in
                        if await scheduled.ask(sentence, workspaceID: workspace.id) {
                            typed = ""
                            chosenWorkspace = workspace.id
                            scheduled.inspectedID = nil
                        }
                        asking = false
                    }
                }
                .accessibilityIdentifier("schedule-quick-add")
            if let workspace {
                OrbitMenu(side: .top, align: .trailing, minWidth: 180) {
                    for agent in agents {
                        OrbitMenuAction(agent.name, selected: agent.id == workspace.id) {
                            chosenWorkspace = agent.id
                        }
                    }
                } label: { isOpen in
                    Text("\(workspace.name) ▾")
                        .font(.orbitLabel)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .padding(.horizontal, 8).padding(.vertical, 3)
                        .background(Capsule().fill(isOpen ? OrbitTokens.Palette.bgHover : Color.clear))
                        .overlay(Capsule().strokeBorder(Color.secondary.opacity(0.35)))
                }
                .fixedSize()
                .accessibilityIdentifier("schedule-quick-add-workspace")
            }
            if !typed.isEmpty {
                Text(SC.QuickAdd.hint).font(.orbitMeta).foregroundStyle(.secondary).fixedSize()
            }
        }
        .padding(.vertical, 8)
        .overlay(alignment: .bottom) {
            Rectangle().fill(typed.isEmpty ? Color.secondary.opacity(0.25) : Color.accentColor).frame(height: 1)
        }
    }
}

/// The detail panel's title while it is renamed (§8.4, board schedule-rename ②): a field in place. Return or
/// leaving it saves the trimmed text; Esc, an empty field or unchanged text saves nothing.
struct ScheduleTitleField: View {
    let title: String
    let save: (String) -> Void
    let done: () -> Void

    @State private var draft: String
    /// The name the field opened with: left as it was, it saves nothing even if renamed elsewhere meanwhile.
    @State private var opened: String
    @State private var finished = false
    @FocusState private var focused: Bool

    init(title: String, save: @escaping (String) -> Void, done: @escaping () -> Void) {
        self.title = title
        self.save = save
        self.done = done
        _draft = State(initialValue: title)
        _opened = State(initialValue: title)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            TextField(SC.History.fields["title"] ?? "", text: $draft)
                .textFieldStyle(.plain)
                .font(.title2.weight(.bold))
                .padding(.horizontal, 6).padding(.vertical, 3)
                .background(Color.scheduleCardFill, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(Color.accentColor, lineWidth: 2))
                .focused($focused)
                .onSubmit { finish(saving: true) }
                .onExitCommand { finish(saving: false) }
                .onChange(of: draft) { _, text in
                    if text.count > 200 { draft = String(text.prefix(200)) }
                }
                .accessibilityIdentifier("schedule-title-field")
            Text(SessionFolderCopy.editHint).font(.orbitMeta).foregroundStyle(.secondary)
        }
        // On the next turn of the run loop, after a menu that asked for the field has given focus back.
        .onAppear { DispatchQueue.main.async { focused = true } }
        .onChange(of: focused) { was, now in
            if was && !now { finish(saving: true) }
        }
        // A click on another row keeps this field focused until the panel goes.
        .onDisappear { finish(saving: true) }
    }

    private func finish(saving: Bool) {
        guard !finished else { return }
        finished = true
        if saving, let renamed = ScheduleDisplay.renameTitle(draft, from: opened) { save(renamed) }
        done()
    }
}

/// The detail column beside the timeline. A row's click shows what the web's column shows (docs/mocks/
/// schedule-run-session): a run's session, or the schedule's change conversation led by its Not started card; Schedule ›
/// there shows the schedule's detail. A draft's row shows its create card.
struct ScheduledMacDetail: View {
    @Environment(AppModel.self) private var model

    @ViewBuilder
    private func column(_ scheduled: ScheduledModel, _ id: String) -> some View {
        let schedule = scheduled.schedule(id)
        let run = scheduled.inspectedRunID.flatMap { scheduled.run($0, of: id) }
        if scheduled.inspectedAsSchedule || schedule == nil {
            ScheduleDetailPanel(scheduleID: id)
                .id(id)
        } else if let schedule, let run, let session = run.sessionId {
            ScheduleRunPane(schedule: schedule, run: run, sessionID: session)
                .id(run.id)
        } else if let schedule {
            // A run that never had a session (missed, skipped, held) opens its schedule's column, its card saying so.
            ScheduleNotStartedPane(schedule: schedule, run: run)
                .id("\(schedule.id)-\(run?.id ?? "")")
        }
    }

    var body: some View {
        if let scheduled = model.scheduled, let draft = scheduled.changeDraft {
            // The draft change conversation (board 03-change ③): the Mac draws it in this panel, as the web does.
            ScheduleChangePage(scheduleID: draft.scheduleID)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .id(draft.scheduleID)
        } else if let scheduled = model.scheduled, let id = scheduled.inspectedID {
            column(scheduled, id)
        } else if let scheduled = model.scheduled, let panel = scheduled.draftPanel {
            ScheduleDraftPanel(panel: panel)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                .background(Color.schedulePanelFill)
                .id(panel.sessionID)
        } else {
            ContentUnavailableView(SC.Page.title, systemImage: AppSection.scheduled.systemImage,
                                   description: Text("Select a scheduled task to see its details."))
        }
    }
}
#endif

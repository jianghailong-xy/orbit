#if os(iOS)
import SwiftUI
import OrbitKit

// Settings → Sandboxes on iOS (docs/sandbox-design.md §9; docs/mocks/ios-settings-sandboxes):
// 1:1 structural parity with Web mobile (`SandboxesPage.tsx`, `SandboxUsageCharts.tsx`, `sandboxRows.ts`),
// drawn as an inset-grouped Form inside Settings' sheet:
//   1. Enable sandboxes (switch + footer; turning off asks via `.orbitConfirmation`)
//   2. Sandbox types: each narrows everything below it to itself (docs/mocks/sandbox-type-filter)
//   3. Swipeable monthly core-hours hero + interactive By day bar chart
//   4. Running and pending (each active sandbox with share bar, core-hours, session link, Stop)
//   5. History (collapsible All sandboxes with inline History timeline, ⋯ menu, and swipe-to-delete)

struct SandboxesSettingsPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @Environment(\.horizontalSizeClass) private var hSize

    @State private var now = Date()
    @State private var askingTurnOff = false
    @State private var pendingStop: AccountSandbox?
    @State private var pendingDelete: AccountSandbox?
    @State private var monthsBack = 0
    /// The type picked under Sandbox types; `kind` in `body` is it while the server can narrow to it.
    @State private var picked: SandboxOS?
    @State private var historyOpen = false
    @State private var expandedHistory: Set<String> = []
    @State private var selectedDay: Int?
    @State private var notice: String?
    @State private var savingSwitch = false

    init() {}

    /// Opens with All sandboxes shown, at `now`, on Stop's question for `asking` and on the type `kind`: only the shots use it.
    init(historyOpen: Bool, now: Date, asking: AccountSandbox? = nil, kind: SandboxOS? = nil) {
        _picked = State(initialValue: kind)
        _historyOpen = State(initialValue: historyOpen)
        _now = State(initialValue: now)
        _pendingStop = State(initialValue: asking)
    }

    var body: some View {
        let store = model.sandboxes
        let usage = store?.usage
        let types = usage?.types ?? []
        let kindUsage = picked.flatMap { types.contains($0) ? usage?.narrowed(to: $0) : nil }
        let kind = kindUsage == nil ? nil : picked
        // Every sandbox of the account: the switch's question is about all of them, whatever the type.
        let allRows = store?.sandboxes ?? []
        let rows = kind.map { os in allRows.filter(os.matches) } ?? allRows
        // One type's History is the server's pages; those of the type before are never this one's.
        let narrowed = store?.kind == kind
        let historyCount = kind == nil ? allRows.count : narrowed ? store?.totalCount ?? 0 : 0
        let months = usage?.months ?? []
        let current = months.first
        let running = rows.filter { AccountSandboxes.meteredStates.contains($0.state) }
        let cores = running.reduce(0.0) { $0 + Double($1.cpuMillis) / 1000.0 }
        let queued = rows.filter { $0.state == "QUEUED" }.count
        let active = AccountSandboxes.activeRows(rows, currentMonth: current)
        let largest = active.map(\.coreHours).max() ?? 0
        let ordered = kind == nil ? AccountSandboxes.orderedHistory(allRows) : narrowed ? store?.historySandboxes ?? [] : []
        let hasLoaded = store?.loadState.hasLoaded == true
        let counted = kind == nil ? hasLoaded : narrowed && store?.kindTotalCount != nil
        let enabled = model.user?.preferences?.sandboxesOn ?? true
        let stopping = AccountSandboxes.stoppedByTurningOff(allRows)
        let turnOffPrompt = AccountSandboxes.turnOffQuestion(running: stopping.count,
                                                             android: stopping.filter(\.isAndroid).count,
                                                             windows: stopping.filter(\.isWindows).count,
                                                             macos: stopping.filter(\.isMacos).count,
                                                             l10n: l10n)

        Form {
            // Page lead + Enable sandboxes switch (1:1 with web board 05)
            Section {
                Toggle(l10n.t(OrbitL10n.Settings.sandboxesEnableTitle), isOn: Binding(
                    get: { enabled },
                    set: { on in
                        guard !savingSwitch else { return }
                        if on {
                            Task { await setSandboxesEnabled(true) }
                        } else {
                            askingTurnOff = true
                        }
                    }
                ))
                .disabled(savingSwitch)
                .settingRow("sandboxesEnabled")
                SettingChangedLineView(key: "sandboxesEnabled")
            } header: {
                pageLead
            } footer: {
                Text(l10n.t(OrbitL10n.Settings.sandboxesDescription))
            }

            // Load failure notice if first load failed
            if let store, !hasLoaded, store.loadState.lastLoadFailed, let error = store.errorText {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(error).foregroundStyle(.secondary)
                        Button(l10n.t(OrbitL10n.Common.retry)) { Task { await store.load() } }
                    }
                }
            }

            // The types of sandbox this server runs (docs/mocks/sandbox-os-label); nothing from an apiserver that does not say.
            if !types.isEmpty {
                Section {
                    SandboxTypeTiles(types: types, card: Self.card, border: .clear, showsUse: hSize != .compact, selected: kind,
                                     select: usage?.byKind == nil ? nil : { os in pick(os == kind ? nil : os) })
                        // Clear of the section's own corners, rounder than a tile's: they cut the picked tile's border.
                        .listRowInsets(EdgeInsets(top: 4, leading: 4, bottom: 4, trailing: 4))
                        .listRowBackground(Color.clear)
                } header: {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        SettingsHeader(l10n.t(OrbitL10n.Settings.sandboxesTypesHeader))
                        Spacer(minLength: 8)
                        if kind != nil {
                            Button(l10n.t(OrbitL10n.Settings.sandboxesShowAllTypes)) { pick(nil) }
                                .font(.orbitLabel)
                                .textCase(nil)
                                .buttonStyle(.borderless)
                        }
                    }
                }
            }

            // Monthly hero + By day chart (swipe left/right to switch months)
            Section {
                heroCard(current: current, usage: kindUsage ?? usage, kind: kind,
                         runningCount: running.count, cores: cores, queued: queued)
            }

            // Running and pending
            Section {
                if active.isEmpty {
                    Text(hasLoaded ? kind?.emptyRunning(l10n) ?? l10n.t(OrbitL10n.Settings.sandboxesEmptyRunning) : l10n.t(OrbitL10n.Settings.sandboxesLoading))
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(active) { item in
                        billRow(item, largest: largest)
                    }
                }
            } header: {
                SettingsHeader(l10n.t(OrbitL10n.Settings.sandboxesRunningAndPending))
            }

            // History (All sandboxes)
            Section {
                if historyCount == 0 {
                    Text(kind != nil && narrowed && !counted && store?.kindLoadFailed == true
                         ? l10n.t(OrbitL10n.Settings.sandboxesCouldNotLoad)
                         : counted ? kind?.emptyHistory(l10n) ?? l10n.t(OrbitL10n.Settings.sandboxesEmptyHistory) : l10n.t(OrbitL10n.Settings.sandboxesLoading))
                        .foregroundStyle(.secondary)
                } else {
                    Button {
                        withAnimation(.easeInOut(duration: 0.18)) { historyOpen.toggle() }
                        if historyOpen, kind != nil { Task { await store?.narrow(to: kind, historyOpen: true) } }
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: historyOpen ? "chevron.down" : "chevron.right")
                                .font(.orbitMeta.weight(.semibold))
                                .foregroundStyle(.secondary)
                                .frame(width: 12)
                            Text(kind?.allLabel(l10n) ?? l10n.t(OrbitL10n.Settings.sandboxesAllSandboxes))
                                .foregroundStyle(historyOpen ? Color.primary : Color.secondary)
                            Spacer(minLength: 8)
                            Text("\(historyCount)")
                                .foregroundStyle(.secondary)
                                .monospacedDigit()
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("sandboxes.allHistory")

                    if historyOpen {
                        ForEach(ordered) { row in
                            historyRow(row)
                        }
                        if kind != nil, narrowed, let store { typeHistoryFoot(store) }
                    }
                }
            } header: {
                SettingsHeader(l10n.t(OrbitL10n.Settings.sandboxesHistory))
            }
        }
        .settingsAnchorScroll()
        .navigationTitle(SettingsPage.sandboxes.title(l10n: l10n))
        .orbitConfirmation(turnOffPrompt.title, isPresented: $askingTurnOff) {
            Button(l10n.t(OrbitL10n.Settings.sandboxesTurnOffConfirm), role: .destructive) {
                Task { await setSandboxesEnabled(false) }
            }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: {
            Text(turnOffPrompt.description)
        }
        .orbitConfirmation({ _ in l10n.t(OrbitL10n.Settings.sandboxesStopTitle) },
                           isPresented: Binding(get: { pendingStop != nil }, set: { if !$0 { pendingStop = nil } }),
                           presenting: pendingStop) { row in
            Button(l10n.t(OrbitL10n.Settings.sandboxesStop), role: .destructive) {
                Task { await stop(row) }
            }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: { row in
            Text(AccountSandboxes.stopDescription(for: row, l10n: l10n))
        }
        .orbitConfirmation({ AccountSandboxes.deleteQuestion($0, l10n: l10n).title },
                           isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }),
                           presenting: pendingDelete) { row in
            Button(l10n.t(OrbitL10n.Settings.sandboxesDeleteConfirm), role: .destructive) {
                Task { await delete(row) }
            }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: { row in
            Text(AccountSandboxes.deleteQuestion(row, l10n: l10n).description)
        }
        .overlay(alignment: .bottom) {
            if let notice {
                Text(notice)
                    .font(.orbitListSubtitle.weight(.semibold))
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(.regularMaterial, in: Capsule())
                    .padding(.bottom, 24)
                    .transition(.opacity)
            }
        }
        .animation(.default, value: notice)
        .refreshable {
            now = Date()
            await model.sandboxes?.load()
            await refreshTypeHistory()
        }
        .task(id: kind) {
            await model.sandboxes?.narrow(to: kind, historyOpen: historyOpen)
        }
        .task {
            await model.sandboxes?.load()
            await ViewPoll.run(model, every: 30, inFlight: {
                AccountSandboxes.hasTransitioning(model.sandboxes?.sandboxes ?? []) ? 3 : 30
            }) {
                now = Date()
                await model.sandboxes?.loadList()
                await model.sandboxes?.loadKindTotal()
            }
        }
        .task {
            await ViewPoll.run(model, every: 60, inFlight: { 60 }) {
                await model.sandboxes?.loadUsage()
            }
        }
    }

    private static let card = Color(uiColor: .secondarySystemGroupedBackground)

    private var pageLead: some View {
        Text(l10n.t(OrbitL10n.Settings.sandboxesPageDescription))
            .font(.orbitListSubtitle)
            .foregroundStyle(.secondary)
            .textCase(nil)
    }

    private func osMark(_ row: AccountSandbox) -> some View {
        SandboxOSMark(kind: row.kind, card: Self.card) {
            SandboxStateDot(kind: AccountSandboxes.dotKind(row.state))
        }
        .foregroundStyle(row.deleted ? Color.secondary : Color.primary)
        .padding(.top, 2)
    }

    /// What it runs, before what it is doing. Empty on a row with no purpose: the machine heads that one already.
    private func machineLead(_ row: AccountSandbox) -> Text {
        guard AccountSandboxes.purposeLine(row) != nil else { return Text(verbatim: "") }
        return sandboxMachineLead(kind: row.kind, detail: AccountSandboxes.machineDetail(row),
                                  strong: row.deleted ? .secondary : .primary, l10n: l10n)
    }

    // MARK: - Hero card & Daily chart

    private func heroCard(current: SandboxMonthUsage?, usage: SandboxUsage?, kind: SandboxOS?,
                          runningCount: Int, cores: Double, queued: Int) -> some View {
        let isCurrentMonth = monthsBack == 0
        let viewedMonth = current.map { AccountSandboxes.shiftMonth($0.month, by: -monthsBack) }
        let viewedData = viewedMonth.flatMap { month in usage?.months.first(where: { $0.month == month }) }
        let viewedDays: [SandboxDayUsage] = {
            guard let viewedMonth, let usage else { return [] }
            return AccountSandboxes.monthDays(usage: usage, month: viewedMonth)
        }()
        let today: Int? = {
            guard isCurrentMonth, let usage else { return nil }
            return AccountSandboxes.dayOfMonth(usage.asOf)
        }()

        return VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .center, spacing: 8) {
                    Text(viewedMonth.map {
                        let m = AccountSandboxes.monthLabel($0, l10n: l10n)
                        let label = isCurrentMonth ? l10n.t(OrbitL10n.Settings.sandboxesMonthSoFar, ["month": .text(m)]) : m
                        return [kind?.title(l10n), label].compactMap { $0 }.joined(separator: " · ")
                    } ?? l10n.t(OrbitL10n.Settings.sandboxesThisMonth))
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                    Spacer(minLength: 8)
                    if viewedMonth != nil {
                        HStack(spacing: 4) {
                            Button {
                                switchMonth(delta: 1)
                            } label: {
                                Image(systemName: "chevron.left")
                                    .font(.orbitMeta.weight(.semibold))
                                    .frame(width: 28, height: 28)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.borderless)
                            .foregroundStyle(.secondary)
                            .accessibilityLabel(l10n.t(OrbitL10n.Settings.sandboxesPrevMonth))

                            Button {
                                switchMonth(delta: -1)
                            } label: {
                                Image(systemName: "chevron.right")
                                    .font(.orbitMeta.weight(.semibold))
                                    .frame(width: 28, height: 28)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.borderless)
                            .foregroundStyle(.secondary)
                            .disabled(isCurrentMonth)
                            .opacity(isCurrentMonth ? 0.35 : 1)
                            .accessibilityLabel(l10n.t(OrbitL10n.Settings.sandboxesNextMonth))
                        }
                    }
                }
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(viewedMonth != nil ? AccountSandboxes.coreHoursNumber(viewedData?.coreHours ?? 0, l10n: l10n) : "…")
                        .font(.orbitFigure)
                        .monospacedDigit()
                    Text(l10n.t(OrbitL10n.Settings.sandboxesCoreHoursUnit))
                        .font(.orbitFigureUnit)
                        .foregroundStyle(.secondary)
                }
            }

            if isCurrentMonth {
                HStack(alignment: .center, spacing: 7) {
                    if runningCount > 0 {
                        SandboxStateDot(kind: .live)
                    }
                    Text(AccountSandboxes.runningNowLine(count: runningCount, cores: cores, queued: queued, l10n: l10n))
                        .font(.orbitLabel)
                        .foregroundStyle(runningCount > 0 ? Color.primary : Color.secondary)
                }
            }

            if let viewedMonth, usage != nil {
                SandboxDailyChart(month: viewedMonth, days: viewedDays, today: today, selectedDay: $selectedDay)
                    .padding(.top, 4)
            }

            Divider()
            Text(l10n.t(OrbitL10n.Settings.sandboxesHeroNote))
                .font(.orbitMeta)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.vertical, 6)
        .contentShape(Rectangle())
        .simultaneousGesture(
            DragGesture(minimumDistance: 24)
                .onEnded { value in
                    guard current != nil else { return }
                    // Preserve iOS's left-edge back-swipe gesture.
                    guard value.startLocation.x >= 28 else { return }
                    let dx = value.translation.width
                    let dy = value.translation.height
                    guard abs(dx) >= 40, abs(dx) > abs(dy) * 1.2 else { return }
                    if dx > 0 {
                        switchMonth(delta: 1)
                    } else {
                        switchMonth(delta: -1)
                    }
                }
        )
    }

    private func pick(_ os: SandboxOS?) {
        withAnimation(.easeInOut(duration: 0.18)) {
            picked = os
            selectedDay = nil
        }
    }

    private func switchMonth(delta: Int) {
        let next = max(0, monthsBack + delta)
        guard next != monthsBack else { return }
        withAnimation(.easeInOut(duration: 0.18)) {
            monthsBack = next
            selectedDay = nil
        }
    }

    // MARK: - Running and pending row

    private func billRow(_ item: AccountSandboxes.ActiveRow, largest: Double) -> some View {
        let row = item.row
        let live = row.state == "RUNNING"
        let stateText: String = {
            if live {
                return [l10n.t(OrbitL10n.Settings.sandboxesStateRunning), AccountSandboxes.timeLine(row, now: now, l10n: l10n)].compactMap { $0 }.joined(separator: " · ")
            }
            if row.state == "QUEUED" { return AccountSandboxes.queuedPlaceLine(row, l10n: l10n) }
            return AccountSandboxes.stateLine(row, l10n: l10n)
        }()
        let busy = model.sandboxes?.busyID == row.id

        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 9) {
                osMark(row)
                VStack(alignment: .leading, spacing: 3) {
                    Text(AccountSandboxes.billName(row, l10n: l10n))
                        .font(.orbitSubtext.weight(.medium))
                        .lineLimit(2)
                    sessionFactsLine(lead: machineLead(row), stateText: stateText, sessionID: row.runsForSessionId,
                                     sessionTitle: row.runsForSessionTitle)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }

            HStack(spacing: 10) {
                SandboxShareBar(fraction: AccountSandboxes.shareFraction(coreHours: item.coreHours, largest: largest))
                Text(AccountSandboxes.coreHoursLine(item.coreHours, l10n: l10n))
                    .font(.orbitLabel.weight(.medium))
                    .monospacedDigit()
                Spacer(minLength: 8)
                if live, model.accounts.mayWork {
                    Button(l10n.t(OrbitL10n.Settings.sandboxesStop)) { pendingStop = row }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .disabled(busy)
                }
            }
            .padding(.leading, 43)
        }
        .padding(.vertical, 4)
        .opacity(busy ? 0.55 : 1)
    }

    @ViewBuilder
    private func sessionFactsLine(lead: Text, stateText: String, sessionID: String?, sessionTitle: String?) -> some View {
        if sessionID == nil {
            (lead + Text("\(stateText) · \(l10n.t(OrbitL10n.Settings.sandboxesForOwnTerminal))"))
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
        } else if let sessionID, let title = sessionTitle {
            let label = title.isEmpty ? l10n.t(OrbitL10n.Settings.sandboxesUntitledConversation) : title
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                Button { openSession(sessionID) } label: {
                    lead + Text("\(stateText) · \(l10n.t(OrbitL10n.Settings.sandboxesForPrefix))")
                        .foregroundStyle(.secondary)
                    + Text(label)
                        .foregroundStyle(.secondary)
                        .underline()
                }
                .buttonStyle(.plain)
                .multilineTextAlignment(.leading)
            }
            .font(.orbitLabel)
            .foregroundStyle(.secondary)
        } else {
            (lead + Text(stateText))
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
        }
    }

    /// Under one type's rows: the next page, read as this comes into view, or what stands in for the first one.
    @ViewBuilder
    private func typeHistoryFoot(_ store: SandboxesModel) -> some View {
        if store.historyErrorText != nil {
            VStack(alignment: .leading, spacing: 8) {
                Text(l10n.t(OrbitL10n.Settings.sandboxesCouldNotLoad)).foregroundStyle(.secondary)
                Button(l10n.t(OrbitL10n.Common.retry)) {
                    Task { store.historyLoadState.hasLoaded ? await store.loadMoreHistory() : await store.loadHistoryFirstPage() }
                }
            }
        } else if !store.historyLoadState.hasLoaded {
            Text(l10n.t(OrbitL10n.Settings.sandboxesLoading)).foregroundStyle(.secondary)
        } else if store.historyNextCursor != nil {
            Button(l10n.t(OrbitL10n.Settings.sandboxesShowMore)) { Task { await store.loadMoreHistory() } }
                .disabled(store.historyLoadingMore)
                .onAppear { Task { await store.loadMoreHistory() } }
        }
    }

    // MARK: - History row

    private func historyRow(_ row: AccountSandbox) -> some View {
        let isOpen = expandedHistory.contains(row.id)
        let isFailed = row.state == "FAILED"
        let isQueued = row.state == "QUEUED"
        let headline = AccountSandboxes.purposeLine(row) ?? AccountSandboxes.machineLabel(row, l10n: l10n)
        let busy = model.sandboxes?.busyID == row.id

        // First line: what it is. Its strip under it: when it ran, and what it holds (web SandboxRow,
        // docs/mocks/sandbox-run-start-native/history-rows.png).
        let factsText: String = {
            if isQueued { return AccountSandboxes.queuedLine(row, l10n: l10n) }
            let lead = row.deleted
                ? [AccountSandboxes.deletedLine(row, l10n: l10n)]
                : [AccountSandboxes.stateLine(row, l10n: l10n), AccountSandboxes.timeLine(row, now: now, withStart: false, l10n: l10n)]
            return lead.compactMap { $0 }.joined(separator: " · ")
        }()

        return VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top, spacing: 9) {
                osMark(row)
                VStack(alignment: .leading, spacing: 3) {
                    Text(headline)
                        .font(.orbitSubtext.weight(row.deleted ? .regular : .medium))
                        .foregroundStyle(row.deleted ? Color.secondary : Color.primary)
                        .lineLimit(2)
                    if isFailed {
                        (machineLead(row) + Text(AccountSandboxes.failureLine(row, l10n: l10n)).foregroundStyle(Color.red))
                            .font(.orbitLabel)
                            .foregroundStyle(.secondary)
                    } else {
                        (machineLead(row) + Text(factsText))
                            .font(.orbitLabel)
                            .foregroundStyle(.secondary)
                    }
                    SandboxHistoryStrip(row: row, now: now)
                        .padding(.top, 3)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }

            HStack(spacing: 8) {
                Spacer()
                Button(isOpen ? l10n.t(OrbitL10n.Settings.sandboxesHideHistoryButton) : l10n.t(OrbitL10n.Settings.sandboxesHistoryButton)) {
                    toggleHistory(row.id)
                }
                .buttonStyle(.borderless)
                .font(.orbitLabel)
                .foregroundStyle(Color.accentColor)

                if !row.deleted, model.accounts.mayWork {
                    OrbitMenu(align: .trailing, minWidth: 180) {
                        if isQueued {
                            OrbitMenuAction(l10n.t(OrbitL10n.Settings.sandboxesStopWaiting), systemImage: "stop.circle") {
                                Task { await stop(row) }
                            }
                        }
                        OrbitMenuAction(l10n.t(OrbitL10n.Settings.sandboxesDeleteMenu), systemImage: "trash", role: .destructive) {
                            pendingDelete = row
                        }
                    } label: { isOpen in
                        #if os(macOS)
                        MacMenuIconTrigger(systemImage: "ellipsis", isOpen: isOpen, size: 28, cornerRadius: 8,
                                           foreground: isOpen ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text3)
                        #else
                        Image(systemName: "ellipsis")
                            .foregroundStyle(.secondary)
                            .frame(width: 28, height: 24)
                            .contentShape(Rectangle())
                        #endif
                    }
                    .disabled(busy)
                    .accessibilityLabel(l10n.t(OrbitL10n.Settings.moreForItem, ["title": .text(headline)]))
                }
            }
            .padding(.leading, 43)

            if isOpen {
                historyTimeline(for: row.id)
                    .padding(.leading, 43)
            }
        }
        .padding(.vertical, 4)
        .opacity(busy ? 0.55 : 1)
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if !row.deleted, model.accounts.mayWork {
                Button(l10n.t(OrbitL10n.Settings.sandboxesDeleteConfirm), role: .destructive) {
                    pendingDelete = row
                }
                if isQueued {
                    Button(l10n.t(OrbitL10n.Settings.sandboxesStopWaiting)) {
                        Task { await stop(row) }
                    }
                    .tint(.orange)
                }
            }
        }
    }

    @ViewBuilder
    private func historyTimeline(for id: String) -> some View {
        let store = model.sandboxes
        VStack(alignment: .leading, spacing: 7) {
            if store?.historyErrors[id] != nil {
                Text(l10n.t(OrbitL10n.Settings.sandboxesHistoryLoadFailed))
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
            } else if let events = store?.histories[id] {
                ForEach(events) { event in
                    historyEventRow(event)
                }
            } else {
                HStack(spacing: 6) {
                    ProgressView().controlSize(.mini)
                    Text(l10n.t(OrbitL10n.Settings.sandboxesLoading))
                        .font(.orbitMeta)
                        .foregroundStyle(.secondary)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(10)
        .background(Color(uiColor: .secondarySystemGroupedBackground).opacity(0.6),
                    in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous)
            .strokeBorder(Color(uiColor: .separator).opacity(0.35), lineWidth: 0.5))
    }

    @ViewBuilder
    private func historyEventRow(_ event: SandboxEvent) -> some View {
        let by: String? = event.kind == "CREATED"
            ? l10n.t(OrbitL10n.Settings.sandboxesHistoryCreatedBy)
            : event.kind == "WOKEN" ? l10n.t(OrbitL10n.Settings.sandboxesHistoryWokenFor) : nil
        let text = AccountSandboxes.historyLine(event, l10n: l10n)
        VStack(alignment: .leading, spacing: 1) {
            Text(AccountSandboxes.historyTime(event.at, l10n: l10n))
                .font(.orbitMeta)
                .foregroundStyle(.secondary)
                .monospacedDigit()
            if let by, let sessionID = event.sessionId, let title = event.sessionTitle {
                let label = title.isEmpty ? l10n.t(OrbitL10n.Settings.sandboxesUntitledConversation) : title
                Button { openSession(sessionID) } label: {
                    (Text(text + by).foregroundStyle(Color.primary)
                     + Text(label).foregroundStyle(Color.accentColor).underline())
                        .font(.orbitLabel)
                        .multilineTextAlignment(.leading)
                }
                .buttonStyle(.plain)
            } else {
                Text(text)
                    .font(.orbitLabel)
                    .foregroundStyle(Color.primary)
            }
        }
    }

    // MARK: - Actions

    private func toggleHistory(_ id: String) {
        if expandedHistory.contains(id) {
            expandedHistory.remove(id)
        } else {
            expandedHistory.insert(id)
            if model.sandboxes?.histories[id] == nil {
                Task { await model.sandboxes?.loadHistory(id) }
            }
        }
    }

    private func setSandboxesEnabled(_ on: Bool) async {
        savingSwitch = true
        defer { savingSwitch = false }
        await model.savePreferences(UpdatePreferencesRequest(sandboxesEnabled: on))
        await model.sandboxes?.load()
        await refreshTypeHistory()
    }

    /// One type's rows are read apart from the account's list, so what changes that list reads them again too.
    private func refreshTypeHistory() async {
        guard let store = model.sandboxes, store.kind != nil else { return }
        await store.loadKindTotal()
        if historyOpen { await store.loadHistoryFirstPage() }
    }

    private func stop(_ row: AccountSandbox) async {
        guard let store = model.sandboxes else { return }
        if let reason = await store.stop(row.id) {
            show(reason)
        }
        await refreshTypeHistory()
    }

    private func delete(_ row: AccountSandbox) async {
        guard let store = model.sandboxes else { return }
        if let reason = await store.delete(row.id) {
            show(reason)
        }
        await refreshTypeHistory()
    }

    private func openSession(_ id: String) {
        model.settingsPresented = false
        model.route(to: .session(id))
    }

    private func show(_ text: String) {
        notice = text
        Task {
            try? await Task.sleep(for: .seconds(2.5))
            if notice == text { notice = nil }
        }
    }
}

// MARK: - State dot & share bar

private struct SandboxStateDot: View {
    let kind: AccountSandboxes.DotKind

    var body: some View {
        Group {
            switch kind {
            case .live:
                Circle().fill(RunnerInk.green)
            case .pending:
                Circle().strokeBorder(RunnerInk.green, lineWidth: 1.5)
            case .stopped:
                Circle().strokeBorder(Color.secondary, lineWidth: 1.5)
            case .failed:
                Circle().fill(Color.red)
            case .purged:
                Circle().stroke(Color.secondary.opacity(0.65), style: StrokeStyle(lineWidth: 1.5, dash: [2, 2]))
            }
        }
        .frame(width: 8, height: 8)
        .accessibilityHidden(true)
    }
}

/// A History row's strip, two by two at phone width (web `.sandbox-history-meters`): when it ran, then its CPU,
/// memory and disk. A cell with nothing to say (a queued row's time, an Android or Windows disk) stays empty.
private struct SandboxHistoryStrip: View {
    @Environment(\.l10n) private var l10n
    let row: AccountSandbox
    let now: Date

    var body: some View {
        let ran = AccountSandboxes.runWhen(row, now: now, l10n: l10n)
        let res = AccountSandboxes.historyResources(row, l10n: l10n)
        let columns = [GridItem(.flexible(), alignment: .leading), GridItem(.flexible(), alignment: .leading)]
        LazyVGrid(columns: columns, alignment: .leading, spacing: 6) {
            cell(ran?.label, ran?.value)
            cell(l10n.t(OrbitL10n.Settings.sandboxesCpuLabel), res.cpu)
            cell(res.memory == nil ? nil : l10n.t(OrbitL10n.Settings.sandboxesMemoryLabel), res.memory)
            HStack(spacing: 6) {
                cell(res.disk == nil ? nil : l10n.t(OrbitL10n.Settings.sandboxesDiskLabel), res.disk?.detail, warn: res.disk?.warn == true)
                if let percent = res.disk?.percent {
                    SandboxDiskTrack(percent: percent, warn: res.disk?.warn == true)
                }
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
            .strokeBorder(Color.secondary.opacity(0.18), lineWidth: 0.5))
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private func cell(_ label: String?, _ value: String?, warn: Bool = false) -> some View {
        if let label, let value {
            HStack(spacing: 5) {
                Text(label)
                    .foregroundStyle(.secondary)
                Text(value)
                    .fontWeight(.semibold)
                    .monospacedDigit()
                    .foregroundStyle(warn ? Color.orange : Color.primary)
                    .lineLimit(1)
            }
            .font(.orbitLabel)
        } else {
            Color.clear.frame(height: 1).accessibilityHidden(true)
        }
    }
}

private struct SandboxDiskTrack: View {
    let percent: Int
    let warn: Bool

    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.secondary.opacity(0.18))
                if percent > 0 {
                    Capsule()
                        .fill(warn ? Color.orange : Color.accentColor)
                        .frame(width: max(2, proxy.size.width * CGFloat(min(100, percent)) / 100.0))
                }
            }
        }
        .frame(width: 36, height: 4)
        .accessibilityHidden(true)
    }
}

private struct SandboxShareBar: View {
    let fraction: Double

    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.secondary.opacity(0.18))
                if fraction > 0 {
                    Capsule()
                        .fill(Color.accentColor)
                        .frame(width: max(4, proxy.size.width * fraction))
                }
            }
        }
        .frame(width: 56, height: 5)
        .accessibilityHidden(true)
    }
}

// MARK: - Daily chart

/// A month's core-hours by day (the device's time zone's): 3 round gridlines, peak & Today values printed, Today in lighter tint,
/// and tap-to-inspect callout pill (since iOS has no hover).
struct SandboxDailyChart: View {
    @Environment(\.l10n) private var l10n
    let month: String
    let days: [SandboxDayUsage]
    let today: Int?
    @Binding var selectedDay: Int?

    var body: some View {
        let count = AccountSandboxes.daysInMonth(month)
        let byDay: [Int: SandboxDayUsage] = Dictionary(uniqueKeysWithValues: days.compactMap { entry in
            guard entry.day.hasPrefix(month), let d = Int(entry.day.suffix(2)) else { return nil }
            return (d, entry)
        })
        let top = AccountSandboxes.chartTop(byDay.values.map(\.coreHours).max() ?? 0)
        let busiestDay: Int? = byDay.max(by: { $0.value.coreHours < $1.value.coreHours })?.key

        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(l10n.t(OrbitL10n.Settings.sandboxesByDay))
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(.secondary)
                Spacer(minLength: 8)
                if let picked = selectedDay, today.map({ picked <= $0 }) ?? true {
                    Text(AccountSandboxes.dayDetailLabel(month: month, day: picked, today: today, usage: byDay[picked], l10n: l10n))
                        .font(.orbitMeta)
                        .foregroundStyle(Color.accentColor)
                        .monospacedDigit()
                        .lineLimit(1)
                }
            }

            HStack(alignment: .top, spacing: 6) {
                // Y-axis ticks (top, half, 0)
                VStack(alignment: .trailing) {
                    Text(AccountSandboxes.chartNumber(top))
                    Spacer()
                    Text(AccountSandboxes.chartNumber(top / 2))
                    Spacer()
                    Text("0")
                }
                .font(.orbitMeta)
                .foregroundStyle(.secondary)
                .monospacedDigit()
                .frame(width: 24, height: 96, alignment: .trailing)

                VStack(spacing: 4) {
                    ZStack(alignment: .bottom) {
                        VStack {
                            Divider()
                            Spacer()
                            Divider()
                            Spacer()
                            Divider()
                        }
                        HStack(alignment: .bottom, spacing: 2) {
                            ForEach(1...count, id: \.self) { day in
                                let isFuture = today.map { day > $0 } ?? false
                                let usage = isFuture ? nil : byDay[day]
                                let value = usage?.coreHours ?? 0
                                let isToday = today == day
                                let isSelected = selectedDay == day
                                let showLabel = (day == busiestDay && value > 0) || (isToday && value > 0)
                                GeometryReader { geo in
                                    let h = value > 0 ? max(3, geo.size.height * min(1, value / top)) : 0
                                    VStack(spacing: 2) {
                                        Spacer(minLength: 0)
                                        if showLabel {
                                            Text(AccountSandboxes.chartNumber(value))
                                                .font(.orbitMeta)
                                                .foregroundStyle(.secondary)
                                                .monospacedDigit()
                                                .fixedSize()
                                                .frame(width: 0)
                                        }
                                        if value > 0 {
                                            RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                                                .fill(isToday ? Color.accentColor.opacity(0.45) : Color.accentColor)
                                                .frame(width: geo.size.width, height: h)
                                                .overlay {
                                                    if isSelected {
                                                        RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                                                            .strokeBorder(Color.primary, lineWidth: 1)
                                                    }
                                                }
                                        }
                                    }
                                    .frame(width: geo.size.width, height: geo.size.height, alignment: .bottom)
                                }
                                .zIndex(showLabel ? 1 : 0)
                                .contentShape(Rectangle())
                                .onTapGesture {
                                    guard !isFuture else { return }
                                    selectedDay = (selectedDay == day) ? nil : day
                                }
                            }
                        }
                    }
                    .frame(height: 96)

                    // X-axis labels: 1st, weekly ticks (yielding if too close to Today), and Today
                    HStack(spacing: 0) {
                        ForEach(1...count, id: \.self) { day in
                            let isToday = today == day
                            let shown = isToday || (day % 7 == 1 && (today.map { abs(day - $0) > 2 } ?? true))
                            Text(shown ? (isToday ? l10n.t(OrbitL10n.Settings.sandboxesToday) : AccountSandboxes.dayLabel(month, day: day, l10n: l10n)) : "")
                                .font(.orbitMeta.weight(isToday ? .semibold : .regular))
                                .foregroundStyle(isToday ? Color.primary : Color.secondary)
                                .fixedSize()
                                .frame(maxWidth: .infinity)
                        }
                    }
                }
            }
        }
    }
}
#endif

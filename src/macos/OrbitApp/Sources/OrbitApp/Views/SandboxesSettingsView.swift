#if os(iOS)
import SwiftUI
import OrbitKit

// Settings → Sandboxes on iOS (docs/sandbox-design.md §9; docs/mocks/ios-settings-sandboxes):
// 1:1 structural parity with Web mobile (`SandboxesPage.tsx`, `SandboxUsageCharts.tsx`, `sandboxRows.ts`),
// drawn as an inset-grouped Form inside Settings' sheet:
//   1. Enable sandboxes (switch + footer; turning off asks via `.orbitConfirmation`)
//   2. This month's core-hours hero + interactive By day bar chart
//   3. Running and pending (each active sandbox with share bar, core-hours, session link, Stop)
//   4. By month (interactive monthly bar chart + expandable earlier-month per-sandbox shares)
//   5. History (collapsible All sandboxes with inline History timeline, ⋯ menu, and swipe-to-delete)

struct SandboxesSettingsPage: View {
    @Environment(AppModel.self) private var model

    @State private var now = Date()
    @State private var askingTurnOff = false
    @State private var pendingStop: AccountSandbox?
    @State private var pendingDelete: AccountSandbox?
    @State private var openMonth: String?
    @State private var historyOpen = false
    @State private var expandedHistory: Set<String> = []
    @State private var selectedDay: Int?
    @State private var notice: String?
    @State private var savingSwitch = false

    var body: some View {
        let store = model.sandboxes
        let rows = store?.sandboxes ?? []
        let byID = Dictionary(uniqueKeysWithValues: rows.map { ($0.id, $0) })
        let usage = store?.usage
        let months = usage?.months ?? []
        let current = months.first
        let earlier = Array(months.dropFirst())
        let running = rows.filter { AccountSandboxes.meteredStates.contains($0.state) }
        let cores = running.reduce(0.0) { $0 + Double($1.cpuMillis) / 1000.0 }
        let queued = rows.filter { $0.state == "QUEUED" }.count
        let active = AccountSandboxes.activeRows(rows, currentMonth: current)
        let largest = active.map(\.coreHours).max() ?? 0
        let ordered = AccountSandboxes.orderedHistory(rows)
        let hasLoaded = store?.loadState.hasLoaded == true
        let enabled = model.user?.preferences?.sandboxesOn ?? true
        let turnOffCount = AccountSandboxes.stoppedByTurningOff(rows).count
        let turnOffPrompt = AccountSandboxes.turnOffQuestion(running: turnOffCount)

        Form {
            // Page lead + Enable sandboxes switch (1:1 with web board 05)
            Section {
                Toggle(AccountSandboxes.enableTitle, isOn: Binding(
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
                Text(AccountSandboxes.pageDescription)
                    .font(.orbitListSubtitle)
                    .foregroundStyle(.secondary)
                    .textCase(nil)
            } footer: {
                Text(AccountSandboxes.enableDescription)
            }

            // Load failure notice if first load failed
            if let store, !hasLoaded, store.loadState.lastLoadFailed, let error = store.errorText {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(error).foregroundStyle(.secondary)
                        Button(SharePanelCopy.retry) { Task { await store.load() } }
                    }
                }
            }

            // This month hero + By day chart
            Section {
                heroCard(current: current, earlierFirst: earlier.first, usage: usage,
                         runningCount: running.count, cores: cores, queued: queued)
            }

            // Running and pending
            Section {
                if active.isEmpty {
                    Text(hasLoaded ? AccountSandboxes.emptyRunning : AccountSandboxes.loading)
                        .foregroundStyle(.secondary)
                } else {
                    ForEach(active) { item in
                        billRow(item, largest: largest)
                    }
                }
            } header: {
                SettingsHeader(AccountSandboxes.runningAndPendingHeader)
            }

            // By month (only when earlier months exist, matching web)
            if !earlier.isEmpty, let current {
                Section {
                    SandboxMonthChart(months: months, current: current.month, open: openMonth) { month in
                        withAnimation(.easeInOut(duration: 0.18)) {
                            openMonth = (openMonth == month) ? nil : month
                        }
                    }
                    .padding(.vertical, 4)

                    ForEach(earlier) { month in
                        monthFoldRow(month, byID: byID)
                    }
                } header: {
                    SettingsHeader(AccountSandboxes.byMonthHeader)
                }
            }

            // History (All sandboxes)
            Section {
                if rows.isEmpty {
                    Text(hasLoaded ? AccountSandboxes.emptyHistory : AccountSandboxes.loading)
                        .foregroundStyle(.secondary)
                } else {
                    Button {
                        withAnimation(.easeInOut(duration: 0.18)) { historyOpen.toggle() }
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: historyOpen ? "chevron.down" : "chevron.right")
                                .font(.orbitMeta.weight(.semibold))
                                .foregroundStyle(.secondary)
                                .frame(width: 12)
                            Text(AccountSandboxes.allSandboxesLabel)
                                .foregroundStyle(historyOpen ? Color.primary : Color.secondary)
                            Spacer(minLength: 8)
                            Text("\(rows.count)")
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
                    }
                }
            } header: {
                SettingsHeader(AccountSandboxes.historyHeader)
            }
        }
        .settingsAnchorScroll()
        .navigationTitle(SettingsPage.sandboxes.title)
        .orbitConfirmation(turnOffPrompt.title, isPresented: $askingTurnOff) {
            Button(AccountSandboxes.turnOffConfirm, role: .destructive) {
                Task { await setSandboxesEnabled(false) }
            }
            Button(SharePanelCopy.cancel, role: .cancel) {}
        } message: {
            Text(turnOffPrompt.description)
        }
        .orbitConfirmation({ _ in AccountSandboxes.stopTitle },
                           isPresented: Binding(get: { pendingStop != nil }, set: { if !$0 { pendingStop = nil } }),
                           presenting: pendingStop) { row in
            Button(AccountSandboxes.stopConfirm, role: .destructive) {
                Task { await stop(row) }
            }
            Button(SharePanelCopy.cancel, role: .cancel) {}
        } message: { _ in
            Text(AccountSandboxes.stopDescription)
        }
        .orbitConfirmation({ AccountSandboxes.deleteQuestion($0).title },
                           isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }),
                           presenting: pendingDelete) { row in
            Button(AccountSandboxes.deleteConfirm, role: .destructive) {
                Task { await delete(row) }
            }
            Button(SharePanelCopy.cancel, role: .cancel) {}
        } message: { row in
            Text(AccountSandboxes.deleteQuestion(row).description)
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
        }
        .task {
            await model.sandboxes?.load()
            await ViewPoll.run(model, every: 30, inFlight: {
                AccountSandboxes.hasTransitioning(model.sandboxes?.sandboxes ?? []) ? 3 : 30
            }) {
                now = Date()
                await model.sandboxes?.loadList()
            }
        }
        .task {
            await ViewPoll.run(model, every: 60, inFlight: { 60 }) {
                await model.sandboxes?.loadUsage()
            }
        }
    }

    // MARK: - Hero card & Daily chart

    private func heroCard(current: SandboxMonthUsage?, earlierFirst: SandboxMonthUsage?,
                          usage: SandboxUsage?, runningCount: Int, cores: Double, queued: Int) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(current.map { "\(AccountSandboxes.monthLabel($0.month)) so far" }
                     ?? AccountSandboxes.thisMonthFallback)
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(current.map { AccountSandboxes.coreHoursNumber($0.coreHours) } ?? "…")
                        .font(.orbitFigure)
                        .monospacedDigit()
                    Text(AccountSandboxes.coreHoursUnit)
                        .font(.orbitFigureUnit)
                        .foregroundStyle(.secondary)
                }
            }

            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .center, spacing: 7) {
                    if runningCount > 0 {
                        SandboxStateDot(kind: .live)
                    }
                    Text(AccountSandboxes.runningNowLine(count: runningCount, cores: cores, queued: queued))
                        .font(.orbitLabel)
                        .foregroundStyle(runningCount > 0 ? Color.primary : Color.secondary)
                }
                if let earlierFirst {
                    Text("\(AccountSandboxes.monthLabel(earlierFirst.month)): \(AccountSandboxes.coreHoursLine(earlierFirst.coreHours))")
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                }
            }

            if let current, let usage {
                let monthDays = (usage.days ?? []).filter { $0.day.hasPrefix(current.month) }
                let today = AccountSandboxes.utcDayOfMonth(usage.asOf)
                SandboxDailyChart(month: current.month, days: monthDays, today: today, selectedDay: $selectedDay)
                    .padding(.top, 4)
            }

            Divider()
            Text(AccountSandboxes.heroNote)
                .font(.orbitMeta)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.vertical, 6)
    }

    // MARK: - Running and pending row

    private func billRow(_ item: AccountSandboxes.ActiveRow, largest: Double) -> some View {
        let row = item.row
        let live = row.state == "RUNNING"
        let stateText: String = {
            if live {
                return ["Running", AccountSandboxes.timeLine(row, now: now)].compactMap { $0 }.joined(separator: " · ")
            }
            if row.state == "QUEUED" { return AccountSandboxes.queuedPlaceLine(row) }
            return AccountSandboxes.stateLine(row)
        }()
        let busy = model.sandboxes?.busyID == row.id

        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top, spacing: 9) {
                SandboxStateDot(kind: AccountSandboxes.dotKind(row.state))
                    .padding(.top, 5)
                VStack(alignment: .leading, spacing: 3) {
                    Text(AccountSandboxes.billName(row))
                        .font(.orbitSubtext.weight(.medium))
                        .lineLimit(2)
                    sessionFactsLine(stateText: stateText, sessionID: row.runsForSessionId,
                                     sessionTitle: row.runsForSessionTitle)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }

            HStack(spacing: 10) {
                SandboxShareBar(fraction: AccountSandboxes.shareFraction(coreHours: item.coreHours, largest: largest))
                Text(AccountSandboxes.coreHoursLine(item.coreHours))
                    .font(.orbitLabel.weight(.medium))
                    .monospacedDigit()
                Spacer(minLength: 8)
                if live {
                    Button(AccountSandboxes.stopButton) { pendingStop = row }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .disabled(busy)
                }
            }
            .padding(.leading, 17)
        }
        .padding(.vertical, 4)
        .opacity(busy ? 0.55 : 1)
    }

    @ViewBuilder
    private func sessionFactsLine(stateText: String, sessionID: String?, sessionTitle: String?) -> some View {
        if sessionID == nil {
            Text("\(stateText) · \(AccountSandboxes.forYourOwnTerminal)")
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
        } else if let sessionID, let title = sessionTitle {
            let label = title.isEmpty ? AccountSandboxes.untitledConversation : title
            HStack(alignment: .firstTextBaseline, spacing: 0) {
                Button { openSession(sessionID) } label: {
                    Text("\(stateText) · for ")
                        .foregroundStyle(.secondary)
                    + Text(label)
                        .foregroundStyle(.secondary)
                        .underline()
                }
                .buttonStyle(.plain)
                .multilineTextAlignment(.leading)
            }
            .font(.orbitLabel)
        } else {
            Text(stateText)
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
        }
    }

    // MARK: - Earlier month fold row

    @ViewBuilder
    private func monthFoldRow(_ month: SandboxMonthUsage, byID: [String: AccountSandbox]) -> some View {
        let isOpen = openMonth == month.month
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(.easeInOut(duration: 0.18)) {
                    openMonth = isOpen ? nil : month.month
                }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: isOpen ? "chevron.down" : "chevron.right")
                        .font(.orbitMeta.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 12)
                    Text(AccountSandboxes.monthLabel(month.month))
                        .foregroundStyle(Color.primary)
                    Spacer(minLength: 8)
                    Text(AccountSandboxes.coreHoursLine(month.coreHours))
                        .font(.orbitListSubtitle)
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if isOpen {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(month.sandboxes) { share in
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Text(byID[share.sandboxId].map { AccountSandboxes.billName($0) }
                                 ?? AccountSandboxes.aSandbox)
                                .font(.orbitLabel)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                            Spacer(minLength: 8)
                            Text(AccountSandboxes.coreHoursLine(share.coreHours))
                                .font(.orbitLabel)
                                .foregroundStyle(.secondary)
                                .monospacedDigit()
                        }
                    }
                }
                .padding(.top, 8)
                .padding(.leading, 20)
            }
        }
        .padding(.vertical, 2)
    }

    // MARK: - History row

    private func historyRow(_ row: AccountSandbox) -> some View {
        let isOpen = expandedHistory.contains(row.id)
        let isFailed = row.state == "FAILED"
        let isQueued = row.state == "QUEUED"
        let image = AccountSandboxes.imageLine(row)
        let headline = AccountSandboxes.purposeLine(row) ?? AccountSandboxes.imageParts(row).image
        let busy = model.sandboxes?.busyID == row.id

        let factsText: String = {
            if isQueued {
                return [AccountSandboxes.queuedLine(row), AccountSandboxes.accountDiskLine(row)]
                    .joined(separator: " · ")
            }
            let lead = row.deleted
                ? [AccountSandboxes.deletedLine(row)]
                : [AccountSandboxes.stateLine(row), AccountSandboxes.timeLine(row, now: now)]
            return (lead + [AccountSandboxes.accountDiskLine(row)])
                .compactMap { $0 }
                .joined(separator: " · ")
        }()

        return VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top, spacing: 9) {
                SandboxStateDot(kind: AccountSandboxes.dotKind(row.state))
                    .padding(.top, 5)
                VStack(alignment: .leading, spacing: 3) {
                    Text(headline)
                        .font(.orbitSubtext.weight(row.deleted ? .regular : .medium))
                        .foregroundStyle(row.deleted ? Color.secondary : Color.primary)
                        .lineLimit(2)
                    if isFailed {
                        (Text(AccountSandboxes.failureLine(row)).foregroundStyle(Color.red)
                         + Text(" · \(image)").foregroundStyle(Color.secondary))
                            .font(.orbitLabel)
                    } else {
                        Text("\(factsText) · \(image)")
                            .font(.orbitLabel)
                            .foregroundStyle(.secondary)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }

            HStack(spacing: 8) {
                Spacer()
                Button(isOpen ? AccountSandboxes.hideHistoryButton : AccountSandboxes.historyButton) {
                    toggleHistory(row.id)
                }
                .buttonStyle(.borderless)
                .font(.orbitLabel)
                .foregroundStyle(Color.accentColor)

                if !row.deleted {
                    Menu {
                        if isQueued {
                            Button {
                                Task { await stop(row) }
                            } label: {
                                Label(AccountSandboxes.stopWaiting, systemImage: "stop.circle")
                            }
                        }
                        Button(role: .destructive) {
                            pendingDelete = row
                        } label: {
                            Label(AccountSandboxes.deleteMenu, systemImage: "trash")
                        }
                    } label: {
                        Image(systemName: "ellipsis")
                            .foregroundStyle(.secondary)
                            .frame(width: 28, height: 24)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless)
                    .disabled(busy)
                    .accessibilityLabel("More for \(headline)")
                }
            }
            .padding(.leading, 17)

            if isOpen {
                historyTimeline(for: row.id)
                    .padding(.leading, 17)
            }
        }
        .padding(.vertical, 4)
        .opacity(busy ? 0.55 : 1)
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if !row.deleted {
                Button(AccountSandboxes.deleteConfirm, role: .destructive) {
                    pendingDelete = row
                }
                if isQueued {
                    Button(AccountSandboxes.stopWaiting) {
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
                Text(AccountSandboxes.historyLoadFailed)
                    .font(.orbitMeta)
                    .foregroundStyle(.secondary)
            } else if let events = store?.histories[id] {
                ForEach(events) { event in
                    historyEventRow(event)
                }
            } else {
                HStack(spacing: 6) {
                    ProgressView().controlSize(.mini)
                    Text(AccountSandboxes.loading)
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
        let by = event.kind == "CREATED" ? " by " : event.kind == "WOKEN" ? " for " : nil
        let text = AccountSandboxes.historyLine(event)
        VStack(alignment: .leading, spacing: 1) {
            Text(AccountSandboxes.historyTime(event.at))
                .font(.orbitMeta)
                .foregroundStyle(.secondary)
                .monospacedDigit()
            if let by, let sessionID = event.sessionId, let title = event.sessionTitle {
                let label = title.isEmpty ? AccountSandboxes.untitledConversation : title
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
    }

    private func stop(_ row: AccountSandbox) async {
        guard let store = model.sandboxes else { return }
        if let reason = await store.stop(row.id) {
            show(reason)
        }
    }

    private func delete(_ row: AccountSandbox) async {
        guard let store = model.sandboxes else { return }
        if let reason = await store.delete(row.id) {
            show(reason)
        }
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

// MARK: - Charts (By day & By month)

/// This month's core-hours by UTC day: 3 round gridlines, peak & Today values printed, Today in lighter tint,
/// and tap-to-inspect callout pill (since iOS has no hover).
private struct SandboxDailyChart: View {
    let month: String
    let days: [SandboxDayUsage]
    let today: Int
    @Binding var selectedDay: Int?

    var body: some View {
        let count = AccountSandboxes.daysInMonth(month)
        let byDay: [Int: SandboxDayUsage] = Dictionary(uniqueKeysWithValues: days.compactMap { entry in
            guard let d = Int(entry.day.suffix(2)) else { return nil }
            return (d, entry)
        })
        let top = AccountSandboxes.chartTop(days.map(\.coreHours).max() ?? 0)
        let busiestDay: Int? = days.max(by: { $0.coreHours < $1.coreHours }).flatMap { Int($0.day.suffix(2)) }

        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline) {
                Text(AccountSandboxes.byDayTitle)
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(.secondary)
                Spacer(minLength: 8)
                if let picked = selectedDay, picked <= today {
                    Text(AccountSandboxes.dayDetailLabel(month: month, day: picked, today: today, usage: byDay[picked]))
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
                                let usage = day <= today ? byDay[day] : nil
                                let value = usage?.coreHours ?? 0
                                let isToday = day == today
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
                                        }
                                        if value > 0 {
                                            RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                                                .fill(isToday ? Color.accentColor.opacity(0.45) : Color.accentColor)
                                                .frame(height: h)
                                                .overlay {
                                                    if isSelected {
                                                        RoundedRectangle(cornerRadius: 2.5, style: .continuous)
                                                            .strokeBorder(Color.primary, lineWidth: 1)
                                                    }
                                                }
                                        }
                                    }
                                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
                                }
                                .contentShape(Rectangle())
                                .onTapGesture {
                                    guard day <= today else { return }
                                    selectedDay = (selectedDay == day) ? nil : day
                                }
                            }
                        }
                    }
                    .frame(height: 96)

                    // X-axis labels: 1st, weekly ticks (yielding if too close to Today), and Today
                    HStack(spacing: 0) {
                        ForEach(1...count, id: \.self) { day in
                            let shown = day == today || (day % 7 == 1 && abs(day - today) > 2)
                            Text(shown ? (day == today ? "Today" : AccountSandboxes.dayLabel(month, day: day)) : "")
                                .font(.orbitMeta.weight(day == today ? .semibold : .regular))
                                .foregroundStyle(day == today ? Color.primary : Color.secondary)
                                .fixedSize()
                                .frame(maxWidth: .infinity)
                        }
                    }
                }
            }
        }
    }
}

/// Monthly core-hours bar chart (6–12 months), tapping an earlier month bar expands its breakdown row below.
private struct SandboxMonthChart: View {
    let months: [SandboxMonthUsage]
    let current: String
    let open: String?
    let onToggle: (String) -> Void

    var body: some View {
        let slots = AccountSandboxes.monthSlots(months, current: current)
        let byMonth = Dictionary(uniqueKeysWithValues: months.map { ($0.month, $0.coreHours) })
        let top = AccountSandboxes.chartTop(slots.compactMap { byMonth[$0] }.max() ?? 0)

        HStack(alignment: .top, spacing: 6) {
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
            .frame(width: 24, height: 92, alignment: .trailing)

            VStack(spacing: 5) {
                ZStack(alignment: .bottom) {
                    VStack {
                        Divider()
                        Spacer()
                        Divider()
                        Spacer()
                        Divider()
                    }
                    HStack(alignment: .bottom, spacing: 10) {
                        ForEach(slots, id: \.self) { slot in
                            let value = byMonth[slot] ?? 0
                            let isNow = slot == current
                            let isOpen = open == slot
                            let tappable = !isNow && value > 0
                            GeometryReader { geo in
                                let h = value > 0 ? max(4, geo.size.height * min(1, value / top)) : 0
                                VStack(spacing: 2) {
                                    Spacer(minLength: 0)
                                    if value > 0 {
                                        Text(AccountSandboxes.chartNumber(value))
                                            .font(.orbitMeta)
                                            .foregroundStyle(.secondary)
                                            .monospacedDigit()
                                            .fixedSize()
                                        RoundedRectangle(cornerRadius: 4, style: .continuous)
                                            .fill(isNow ? Color.accentColor.opacity(0.45) : Color.accentColor)
                                            .frame(maxWidth: 24)
                                            .frame(height: h)
                                            .overlay {
                                                if isOpen {
                                                    RoundedRectangle(cornerRadius: 4, style: .continuous)
                                                        .strokeBorder(Color.primary, lineWidth: 1.5)
                                                }
                                            }
                                    }
                                }
                                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
                            }
                            .contentShape(Rectangle())
                            .onTapGesture {
                                if tappable { onToggle(slot) }
                            }
                        }
                    }
                    .padding(.horizontal, 6)
                }
                .frame(height: 92)

                HStack(spacing: 10) {
                    ForEach(slots, id: \.self) { slot in
                        Text(AccountSandboxes.monthShortLabel(slot))
                            .font(.orbitMeta.weight(slot == current ? .semibold : .regular))
                            .foregroundStyle(slot == current ? Color.primary : Color.secondary)
                            .frame(maxWidth: .infinity)
                    }
                }
                .padding(.horizontal, 6)
            }
        }
    }
}
#endif

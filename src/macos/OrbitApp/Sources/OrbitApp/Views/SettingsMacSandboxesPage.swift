#if os(macOS)
import AppKit
import SwiftUI
import OrbitKit

// Settings → Sandboxes on macOS (docs/sandbox-design.md §9): 1:1 structural and behavioral parity with
// web's `SandboxesPage.tsx` and `SandboxUsageCharts.tsx`:
//   1. Enable sandboxes (switch card + confirmation when turning off)
//   2. Sandbox types: each narrows everything below it to itself (docs/mocks/sandbox-type-filter)
//   3. Usage hero card (month switcher, monthly core-hours figure, running-now line, By day chart, UTC note)
//   4. Running and pending (active sandboxes with share bar, core-hours, Stop, and requested resources meter strip)
//   5. History (collapsible All sandboxes backed by cursor pagination via `GET /sandboxes/account/page`)

struct SettingsMacSandboxesPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @Environment(\.openURL) private var openURL

    @State private var now: Date
    @State private var askingTurnOff = false
    @State private var askingTurnOffPreviews = false
    @State private var pendingStop: AccountSandbox?
    @State private var monthsBack = 0
    /// The type picked under Sandbox types; `kind` in `body` is it while the server can narrow to it.
    @State private var picked: SandboxOS?
    @State private var historyOpen: Bool
    @State private var hoveredDay: Int?
    @State private var savingSwitch = false
    @State private var savingPreviewsSwitch = false

    /// `asking` opens on Stop's question for that sandbox, `kind` on that type: only the shots pass them.
    init(initialHistoryOpen: Bool = false, initialNow: Date? = nil, asking: AccountSandbox? = nil, kind: SandboxOS? = nil) {
        _picked = State(initialValue: kind)
        _historyOpen = State(initialValue: initialHistoryOpen)
        _now = State(initialValue: initialNow ?? Date())
        _pendingStop = State(initialValue: asking)
    }

    var body: some View {
        let store = model.sandboxes
        let usage = store?.usage
        let types = usage?.types ?? []
        let kindUsage = picked.flatMap { types.contains($0) ? usage?.narrowed(to: $0) : nil }
        let kind = kindUsage == nil ? nil : picked
        // Every sandbox running or on its way, which this read lists whole: the switch's question is about all of them.
        let allActive = store?.activeSandboxes ?? []
        let activeRows = kind.map { os in allActive.filter(os.matches) } ?? allActive
        // The pages of the type before are never this one's.
        let narrowed = store?.kind == kind
        let historyRows = narrowed ? store?.historySandboxes ?? [] : []
        let totalCount = narrowed ? store?.totalCount ?? 0 : 0
        let months = usage?.months ?? []
        let current = months.first
        let running = activeRows.filter { AccountSandboxes.meteredStates.contains($0.state) }
        let cores = running.reduce(0.0) { $0 + Double($1.cpuMillis) / 1000.0 }
        let held = activeRows.filter { $0.state == "QUEUED" && $0.hold != nil }.count
        let queued = activeRows.filter { $0.state == "QUEUED" }.count - held
        let active = AccountSandboxes.activeRows(activeRows, currentMonth: current)
        let largest = active.map(\.coreHours).max() ?? 0
        let totalOf = Dictionary(uniqueKeysWithValues: (usage?.sandboxes ?? []).map { ($0.sandboxId, $0.coreHours) })
        let hasLoaded = store?.activeLoadState.hasLoaded == true
        let enabled = model.user?.preferences?.sandboxesOn ?? true
        let previewsAvailable = model.user?.previewsAvailable == true
        let previewsEnabled = model.user?.preferences?.previewsOn ?? true
        let billingAvailable = model.user?.billingAvailable == true
        let counted = kind == nil ? hasLoaded : narrowed && store?.kindTotalCount != nil
        let stopping = AccountSandboxes.stoppedByTurningOff(allActive)
        let turnOffPrompt = AccountSandboxes.turnOffQuestion(running: stopping.count,
                                                             android: stopping.filter(\.isAndroid).count,
                                                             windows: stopping.filter(\.isWindows).count,
                                                             macos: stopping.filter(\.isMacos).count,
                                                             l10n: l10n)

        SettingsMacPageBody {
            VStack(alignment: .leading, spacing: 16) {
                if billingAvailable {
                    MacBillingNoticeView(billing: model.billing?.view, low: true)
                }

                enableCard(enabled: enabled, previewsAvailable: previewsAvailable, previewsEnabled: previewsEnabled)

                if let store, !hasLoaded, store.activeLoadState.lastLoadFailed, let error = store.activeErrorText {
                    SettingsMacCard {
                        HStack(spacing: 10) {
                            Text(error)
                                .font(.orbitSubtext)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                            Spacer(minLength: 8)
                            Button(l10n.t(OrbitL10n.Common.retry)) { Task { await store.loadActiveAndUsage() } }
                                .buttonStyle(MacWebButtonStyle(small: true))
                        }
                        .padding(.vertical, 12)
                    }
                }

                // The types of sandbox this server runs (docs/mocks/sandbox-os-label); nothing from an apiserver that does not say.
                if !types.isEmpty {
                    SettingsMacSection(title: l10n.t(OrbitL10n.Settings.sandboxesTypesHeader),
                                       action: kind.map { _ in
                                           AnyView(Button(l10n.t(OrbitL10n.Settings.sandboxesShowAllTypes)) { pick(nil) }
                                               .buttonStyle(MacWebButtonStyle(small: true)))
                                       }) {
                        SandboxTypeTiles(types: types, card: OrbitTokens.Palette.bgBase, border: OrbitTokens.Palette.border,
                                         selected: kind,
                                         select: usage?.byKind == nil ? nil : { os in pick(os == kind ? nil : os) })
                    }
                    .padding(.top, 8)
                }

                heroCard(current: current, usage: kindUsage ?? usage, kind: kind,
                         runningCount: running.count, cores: cores, queued: queued, held: held)
            }

            SettingsMacSection(title: l10n.t(OrbitL10n.Settings.sandboxesRunningAndPending)) {
                SettingsMacCard {
                    if active.isEmpty {
                        emptyRow(hasLoaded ? kind?.emptyRunning(l10n) ?? l10n.t(OrbitL10n.Settings.sandboxesEmptyRunning) : l10n.t(OrbitL10n.Settings.sandboxesLoading))
                    } else {
                        ForEach(Array(active.enumerated()), id: \.element.id) { index, item in
                            billRow(item, largest: largest, first: index == 0)
                        }
                    }
                }
            }

            if previewsAvailable && (kind == nil || kind == .linux) {
                activePreviewsSection(rows: activeRows, hasLoaded: hasLoaded)
            }

            SettingsMacSection(title: l10n.t(OrbitL10n.Settings.sandboxesHistory)) {
                SettingsMacCard {
                    if totalCount == 0 {
                        if kind != nil, narrowed, !counted, store?.kindLoadFailed == true {
                            emptyRow(l10n.t(OrbitL10n.Settings.sandboxesCouldNotLoad))
                        } else {
                            emptyRow(counted ? kind?.emptyHistory(l10n) ?? l10n.t(OrbitL10n.Settings.sandboxesEmptyHistory) : l10n.t(OrbitL10n.Settings.sandboxesLoading))
                        }
                    } else {
                        historyFoldButton(totalCount: totalCount, kind: kind)

                        if historyOpen {
                            if let store, store.historyErrorText != nil, historyRows.isEmpty {
                                HStack(spacing: 10) {
                                    Text(l10n.t(OrbitL10n.Settings.sandboxesCouldNotLoad))
                                        .font(.orbitSubtext)
                                        .foregroundStyle(OrbitTokens.Palette.text3)
                                    Button(l10n.t(OrbitL10n.Common.retry)) { Task { await store.loadHistoryFirstPage() } }
                                        .buttonStyle(MacWebButtonStyle(small: true))
                                }
                                .padding(.vertical, 14)
                                .overlay(alignment: .top) { subtleDivider }
                            } else if store?.historyLoadState.hasLoaded != true {
                                emptyRow(l10n.t(OrbitL10n.Settings.sandboxesLoading))
                                    .overlay(alignment: .top) { subtleDivider }
                            } else {
                                ForEach(historyRows) { row in
                                    historyRow(row, totalOf: totalOf, hasUsage: usage != nil)
                                }
                                if let store, store.historyNextCursor != nil {
                                    historyMoreRow(store: store, shownCount: historyRows.count, totalCount: totalCount)
                                }
                            }
                        }
                    }
                }
            }
        }
        .settingsAnchorScroll()
        .orbitConfirmation(turnOffPrompt.title, isPresented: $askingTurnOff) {
            Button(l10n.t(OrbitL10n.Settings.sandboxesTurnOffConfirm), role: .destructive) {
                Task { await setSandboxesEnabled(false) }
            }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: {
            Text(turnOffPrompt.description)
        }
        .orbitConfirmation(l10n.t(OrbitL10n.Settings.sandboxesTurnOffPreviewsTitle), isPresented: $askingTurnOffPreviews) {
            Button(l10n.t(OrbitL10n.Settings.sandboxesTurnOffConfirm), role: .destructive) {
                Task { await setPreviewsEnabled(false) }
            }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: {
            Text(l10n.t(OrbitL10n.Settings.sandboxesTurnOffPreviewsDesc))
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
        .task {
            await model.sandboxes?.loadActiveAndUsage()
            await ViewPoll.run(model, every: 30, inFlight: {
                let rows = model.sandboxes?.activeSandboxes ?? []
                return (AccountSandboxes.hasTransitioning(rows) || AccountSandboxes.previewsNeedFastRefresh(rows)) ? 3 : 30
            }) {
                now = Date()
                await model.sandboxes?.loadActive()
                await model.sandboxes?.loadKindTotal()
            }
        }
        .task(id: kind) {
            await model.sandboxes?.narrow(to: kind, historyOpen: historyOpen)
        }
        .task {
            if model.user?.billingAvailable == true {
                await model.billing?.load()
            }
            await ViewPoll.run(model, every: 60, inFlight: { 60 }) {
                await model.sandboxes?.loadUsage()
                if model.user?.billingAvailable == true {
                    await model.billing?.load()
                }
            }
        }
    }

    // MARK: - Enable switch card

    private func enableCard(enabled: Bool, previewsAvailable: Bool, previewsEnabled: Bool) -> some View {
        SettingsMacCard {
            VStack(alignment: .leading, spacing: 0) {
                SettingsMacRow(title: l10n.t(OrbitL10n.Settings.sandboxesEnableTitle),
                               description: l10n.t(OrbitL10n.Settings.sandboxesDescription),
                               first: true) {
                    SettingsMacSwitch(label: l10n.t(OrbitL10n.Settings.sandboxesEnableTitle), isOn: Binding(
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
                }
                if model.user?.changedBy?["sandboxesEnabled"] != nil {
                    SettingChangedLineView(key: "sandboxesEnabled")
                        .padding(.bottom, 10)
                }
            }
            .settingRow("sandboxesEnabled")

            if previewsAvailable {
                VStack(alignment: .leading, spacing: 0) {
                    SettingsMacRow(title: l10n.t(OrbitL10n.Settings.sandboxesEnablePreviewsTitle),
                                   description: l10n.t(OrbitL10n.Settings.previewsDescription),
                                   first: false) {
                        SettingsMacSwitch(label: l10n.t(OrbitL10n.Settings.sandboxesEnablePreviewsTitle), isOn: Binding(
                            get: { previewsEnabled },
                            set: { on in
                                guard !savingPreviewsSwitch else { return }
                                if on {
                                    Task { await setPreviewsEnabled(true) }
                                } else {
                                    askingTurnOffPreviews = true
                                }
                            }
                        ))
                        .disabled(savingPreviewsSwitch)
                    }
                    if model.user?.changedBy?["previewsEnabled"] != nil {
                        SettingChangedLineView(key: "previewsEnabled")
                            .padding(.bottom, 10)
                    }
                }
                .settingRow("previewsEnabled")
            }
        }
    }

    // MARK: - Usage hero card & daily chart

    private func heroCard(current: SandboxMonthUsage?, usage: SandboxUsage?, kind: SandboxOS?,
                          runningCount: Int, cores: Double, queued: Int, held: Int) -> some View {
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

        return SettingsMacCard {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .center, spacing: 12) {
                    Text(viewedMonth.map {
                        let m = AccountSandboxes.monthLabel($0, l10n: l10n)
                        let label = isCurrentMonth ? l10n.t(OrbitL10n.Settings.sandboxesMonthSoFar, ["month": .text(m)]) : m
                        return [kind?.title(l10n), label].compactMap { $0 }.joined(separator: " · ")
                    } ?? l10n.t(OrbitL10n.Settings.sandboxesThisMonth))
                        .font(.orbitSubtext)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                    Spacer(minLength: 8)
                    if viewedMonth != nil {
                        HStack(spacing: 2) {
                            MacHeroMonthNavButton(systemImage: "chevron.left",
                                                  label: l10n.t(OrbitL10n.Settings.sandboxesPrevMonth),
                                                  disabled: false) {
                                switchMonth(delta: 1)
                            }
                            MacHeroMonthNavButton(systemImage: "chevron.right",
                                                  label: l10n.t(OrbitL10n.Settings.sandboxesNextMonth),
                                                  disabled: isCurrentMonth) {
                                switchMonth(delta: -1)
                            }
                        }
                    }
                }

                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(viewedMonth != nil ? AccountSandboxes.coreHoursNumber(viewedData?.coreHours ?? 0, l10n: l10n) : "…")
                        .font(.orbitSandboxHeroFigure)
                        .monospacedDigit()
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    Text(l10n.t(OrbitL10n.Settings.sandboxesCoreHoursUnit))
                        .font(.orbitSandboxHeroUnit)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                }
                .padding(.top, 2)

                if isCurrentMonth {
                    HStack(alignment: .center, spacing: 8) {
                        if runningCount > 0 {
                            MacSandboxStateDot(kind: .live)
                        }
                        Text(AccountSandboxes.runningNowLine(count: runningCount, cores: cores, queued: queued, held: held, l10n: l10n))
                            .font(.orbitSubtext)
                            .foregroundStyle(OrbitTokens.Palette.text1)
                    }
                    .padding(.top, 12)
                }

                if let viewedMonth, usage != nil {
                    MacSandboxDailyChart(month: viewedMonth, days: viewedDays, today: today, hoveredDay: $hoveredDay)
                        .padding(.top, 16)
                        .padding(.bottom, 4)
                }

                subtleDivider
                    .padding(.top, 12)

                Text(l10n.t(OrbitL10n.Settings.sandboxesHeroNote))
                    .font(.orbitLabel)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 12)
            }
            .padding(.top, 20)
            .padding(.bottom, 18)
        }
    }

    private func pick(_ os: SandboxOS?) {
        picked = os
        hoveredDay = nil
    }

    private func switchMonth(delta: Int) {
        let next = max(0, monthsBack + delta)
        guard next != monthsBack else { return }
        monthsBack = next
        hoveredDay = nil
    }

    private func osMark(_ row: AccountSandbox) -> some View {
        SandboxOSMark(kind: row.kind, card: OrbitTokens.Palette.bgBase) {
            MacSandboxStateDot(kind: AccountSandboxes.dotKind(row.state))
        }
        .foregroundStyle(row.deleted ? OrbitTokens.Palette.text2 : OrbitTokens.Palette.text1)
        .padding(.top, 2)
    }

    /// What it runs, before what it is doing. Empty on a row with no purpose: the machine heads that one already.
    private func machineLead(_ row: AccountSandbox) -> Text {
        guard AccountSandboxes.purposeLine(row) != nil else { return Text(verbatim: "") }
        return sandboxMachineLead(kind: row.kind, detail: AccountSandboxes.machineDetail(row),
                                  strong: row.deleted ? OrbitTokens.Palette.text2 : OrbitTokens.Palette.text1, l10n: l10n)
    }

    // MARK: - Running and pending row

    private func billRow(_ item: AccountSandboxes.ActiveRow, largest: Double, first: Bool) -> some View {
        let row = item.row
        let live = row.state == "RUNNING"
        let metered = AccountSandboxes.meteredStates.contains(row.state)
        let stateText: String = {
            if live {
                return [l10n.t(OrbitL10n.Settings.sandboxesStateRunning), AccountSandboxes.timeLine(row, now: now, l10n: l10n)].compactMap { $0 }.joined(separator: " · ")
            }
            if row.state == "QUEUED" { return AccountSandboxes.queuedPlaceLine(row, l10n: l10n) }
            if AccountSandboxes.startingStates.contains(row.state) {
                return "\(AccountSandboxes.stateLine(row, l10n: l10n)) · \(AccountSandboxes.sandboxSizeLine(row, l10n: l10n))"
            }
            return AccountSandboxes.stateLine(row, l10n: l10n)
        }()
        let busy = model.sandboxes?.busyID == row.id

        return VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top, spacing: 12) {
                osMark(row)

                VStack(alignment: .leading, spacing: 2) {
                    Text(AccountSandboxes.billName(row, l10n: l10n))
                        .font(.orbitListTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .lineLimit(1)
                    billFactsLine(machine: machineLead(row),
                                  stateText: stateText,
                                  sessionID: row.runsForSessionId,
                                  sessionTitle: row.runsForSessionTitle)
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                HStack(spacing: 8) {
                    MacSandboxShareBar(fraction: AccountSandboxes.shareFraction(coreHours: item.coreHours, largest: largest))
                    Text(AccountSandboxes.coreHoursLine(item.coreHours, l10n: l10n))
                        .font(.orbitSubtext)
                        .monospacedDigit()
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .lineLimit(1)
                        .frame(minWidth: 112, alignment: .trailing)
                    HStack {
                        if live && model.accounts.mayWork {
                            Button(l10n.t(OrbitL10n.Settings.sandboxesStop)) { pendingStop = row }
                                .buttonStyle(MacWebButtonStyle(small: true))
                                .disabled(busy)
                        }
                    }
                    .frame(minWidth: 60, alignment: .trailing)
                }
            }

            if metered {
                resourceMetersStrip(for: row)
                    .padding(.leading, 46)
                    .padding(.top, 10)
            }
        }
        .padding(.vertical, 12)
        .opacity(busy ? 0.55 : 1)
        .overlay(alignment: .top) {
            if !first { subtleDivider }
        }
    }

    @ViewBuilder
    private func billFactsLine(machine: Text, stateText: String,
                               sessionID: String?, sessionTitle: String?) -> some View {
        if sessionID == nil {
            (machine + Text("\(stateText) · \(l10n.t(OrbitL10n.Settings.sandboxesForOwnTerminal))"))
                .font(.orbitNote)
                .foregroundStyle(OrbitTokens.Palette.text2)
                .lineLimit(1)
        } else if let sessionID, let title = sessionTitle {
            let label = title.isEmpty ? l10n.t(OrbitL10n.Settings.sandboxesUntitledConversation) : title
            HStack(spacing: 0) {
                (machine + Text("\(stateText) · \(l10n.t(OrbitL10n.Settings.sandboxesForPrefix))"))
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .lineLimit(1)
                    .layoutPriority(1)
                Button { openSession(sessionID) } label: {
                    Text(label)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                        .underline()
                        .lineLimit(1)
                }
                .buttonStyle(.plain)
            }
        } else {
            (machine + Text(stateText))
                .font(.orbitNote)
                .foregroundStyle(OrbitTokens.Palette.text2)
                .lineLimit(1)
        }
    }

    private func resourceMetersStrip(for row: AccountSandbox) -> some View {
        let res = AccountSandboxes.sandboxResourceStrip(row, l10n: l10n)
        return HStack(spacing: 16) {
            meterCell(label: l10n.t(OrbitL10n.Settings.sandboxesCpuLabel), value: res.cpu)
            if let memory = res.memory {
                meterCell(label: l10n.t(OrbitL10n.Settings.sandboxesMemoryLabel), value: memory)
            }
            if !row.isEphemeral {
                HStack(spacing: 8) {
                    Text(l10n.t(OrbitL10n.Settings.sandboxesDiskLabel))
                        .font(.orbitNote.weight(.medium))
                        .foregroundStyle(OrbitTokens.Palette.text2)
                    Text(res.disk.detail)
                        .font(.orbitNote.weight(.semibold))
                        .monospacedDigit()
                        .foregroundStyle(res.disk.warn ? OrbitTokens.Palette.warningSolid : OrbitTokens.Palette.text1)
                        .lineLimit(1)
                    if let percent = res.disk.percent {
                        Spacer(minLength: 4)
                        MacSandboxDiskMeterTrack(percent: percent, warn: res.disk.warn)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                // Keep 3-column grid alignment with Linux rows above (matching web `.sandbox-meters`).
                Color.clear
                    .frame(maxWidth: .infinity, maxHeight: 1)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(OrbitTokens.Palette.bgSunken, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
            .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1))
        .accessibilityElement(children: .combine)
        .accessibilityLabel(l10n.t(OrbitL10n.Settings.sandboxesResourcesAria, ["name": .text(AccountSandboxes.billName(row, l10n: l10n))]))
    }

    /// A History row's strip (web `.sandbox-history-meters`): when it ran, then its CPU, memory and disk. A cell with
    /// nothing to say (a queued row's time, an Android or Windows disk) stays empty, so the columns line up.
    private func historyMetersStrip(for row: AccountSandbox) -> some View {
        let ran = AccountSandboxes.runWhen(row, now: now, l10n: l10n)
        let res = AccountSandboxes.historyResources(row, l10n: l10n)
        // Room for "Started Dec 16, 22:40" and for "Disk 18.4 / 20 GB" with its bar; CPU and memory share the rest.
        let ranWidth: CGFloat = 150, diskWidth: CGFloat = 185
        return HStack(spacing: 16) {
            if let ran {
                meterCell(label: ran.label, value: ran.value)
                    .frame(width: ranWidth)
            } else {
                Color.clear.frame(width: ranWidth, height: 1).accessibilityHidden(true)
            }
            meterCell(label: l10n.t(OrbitL10n.Settings.sandboxesCpuLabel), value: res.cpu)
            if let memory = res.memory {
                meterCell(label: l10n.t(OrbitL10n.Settings.sandboxesMemoryLabel), value: memory)
            } else {
                Color.clear.frame(maxWidth: .infinity, maxHeight: 1).accessibilityHidden(true)
            }
            if let disk = res.disk {
                HStack(spacing: 8) {
                    Text(l10n.t(OrbitL10n.Settings.sandboxesDiskLabel))
                        .font(.orbitNote.weight(.medium))
                        .foregroundStyle(OrbitTokens.Palette.text2)
                    Text(disk.detail)
                        .font(.orbitNote.weight(.semibold))
                        .monospacedDigit()
                        .foregroundStyle(disk.warn ? OrbitTokens.Palette.warningSolid : OrbitTokens.Palette.text1)
                        .lineLimit(1)
                    if let percent = disk.percent {
                        MacSandboxDiskMeterTrack(percent: percent, warn: disk.warn)
                    }
                }
                .frame(width: diskWidth, alignment: .leading)
            } else {
                Color.clear.frame(width: diskWidth, height: 1).accessibilityHidden(true)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(OrbitTokens.Palette.bgSunken, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
            .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1))
        .accessibilityElement(children: .combine)
    }

    private func meterCell(label: String, value: String) -> some View {
        HStack(spacing: 8) {
            Text(label)
                .font(.orbitNote.weight(.medium))
                .foregroundStyle(OrbitTokens.Palette.text2)
            Text(value)
                .font(.orbitNote.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(OrbitTokens.Palette.text1)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: - History (All sandboxes)

    private func historyFoldButton(totalCount: Int, kind: SandboxOS?) -> some View {
        Button {
            let willOpen = !historyOpen
            withAnimation(.easeInOut(duration: 0.15)) { historyOpen = willOpen }
            if willOpen, model.sandboxes?.historyLoadState.hasLoaded != true {
                Task { await model.sandboxes?.loadHistoryFirstPage() }
            }
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "chevron.right")
                    .font(.orbitChevronFine)
                    .rotationEffect(.degrees(historyOpen ? 90 : 0))
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .frame(width: 12)
                Text(kind?.allLabel(l10n) ?? l10n.t(OrbitL10n.Settings.sandboxesAllSandboxes))
                    .font(.orbitSubtext)
                    .foregroundStyle(historyOpen ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text2)
                Spacer(minLength: 8)
                Text("\(totalCount)")
                    .font(.orbitSubtext)
                    .monospacedDigit()
                    .foregroundStyle(OrbitTokens.Palette.text3)
            }
            .padding(.vertical, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("sandboxes.allHistory")
    }

    private func historyRow(_ row: AccountSandbox, totalOf: [String: Double], hasUsage: Bool) -> some View {
        let gone = row.deleted
        let isFailed = row.state == "FAILED"
        let isQueued = row.state == "QUEUED"
        let headline = AccountSandboxes.purposeLine(row) ?? AccountSandboxes.machineLabel(row, l10n: l10n)
        // First line: what it is. Its strip under it: when it ran, and what it holds (web SandboxRow,
        // docs/mocks/sandbox-run-start-native/history-rows.png).
        let factsText: String = {
            let said: [String?] = isQueued
                ? [AccountSandboxes.queuedLine(row, l10n: l10n)]
                : [gone ? AccountSandboxes.deletedLine(row, l10n: l10n) : AccountSandboxes.stateLine(row, l10n: l10n),
                   gone ? nil : AccountSandboxes.timeLine(row, now: now, withStart: false, l10n: l10n)]
            return said.compactMap { $0 }.joined(separator: " · ")
        }()
        let coreHours: Double? = row.coreHours ?? (hasUsage ? (totalOf[row.id] ?? 0) : nil)

        return HStack(alignment: .top, spacing: 12) {
            osMark(row)

            VStack(alignment: .leading, spacing: 2) {
                Text(headline)
                    .font(.orbitListTitle)
                    .foregroundStyle(gone ? OrbitTokens.Palette.text2 : OrbitTokens.Palette.text1)
                    .lineLimit(1)
                if isFailed {
                    (machineLead(row)
                     + Text(AccountSandboxes.failureLine(row, l10n: l10n)).foregroundStyle(OrbitTokens.Palette.errorSolid))
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                        // Why a macOS one failed is read whole: a person may have to unlock the Mac.
                        .lineLimit(row.isMacos ? nil : 1)
                } else {
                    (machineLead(row) + Text(factsText))
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                        .lineLimit(1)
                }
                historyMetersStrip(for: row)
                    .padding(.top, 4)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            Text(coreHours.map { AccountSandboxes.coreHoursLine($0, l10n: l10n) } ?? "…")
                .font(.orbitSubtext)
                .monospacedDigit()
                .foregroundStyle(OrbitTokens.Palette.text1)
                .lineLimit(1)
                .frame(minWidth: 112, alignment: .trailing)
        }
        .padding(.vertical, 12)
        .overlay(alignment: .top) { subtleDivider }
    }

    private func historyMoreRow(store: SandboxesModel, shownCount: Int, totalCount: Int) -> some View {
        HStack(spacing: 12) {
            Button(l10n.t(OrbitL10n.Settings.sandboxesShowMore)) {
                Task { await store.loadMoreHistory() }
            }
            .buttonStyle(MacWebButtonStyle(small: true))
            .disabled(store.historyLoadingMore)
            Spacer(minLength: 8)
            if totalCount > shownCount {
                Text(AccountSandboxes.showingCount(shownCount, of: totalCount, l10n: l10n))
                    .font(.orbitNote)
                    .monospacedDigit()
                    .foregroundStyle(OrbitTokens.Palette.text3)
            }
        }
        .padding(.vertical, 12)
        .overlay(alignment: .top) { subtleDivider }
        .onAppear {
            if store.historyErrorText == nil, !store.historyLoadingMore {
                Task { await store.loadMoreHistory() }
            }
        }
    }

    private func emptyRow(_ text: String) -> some View {
        Text(text)
            .font(.orbitSubtext)
            .foregroundStyle(OrbitTokens.Palette.text3)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 14)
    }

    private var subtleDivider: some View {
        Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
    }

    // MARK: - Active previews (`ActivePreviewsSection` in web `SandboxesPage.tsx`)

    private struct PreviewItem: Identifiable {
        let row: AccountSandbox
        let preview: SandboxPreview
        var id: String { preview.id }
    }

    private func activePreviewsSection(rows: [AccountSandbox], hasLoaded: Bool) -> some View {
        let items = rows.flatMap { row in
            (row.previews ?? [])
                .filter { $0.state != "REVOKED" }
                .map { PreviewItem(row: row, preview: $0) }
        }
        let canManage = model.accounts.manages
        let canWork = model.accounts.mayWork

        return SettingsMacSection(title: l10n.t(OrbitL10n.Settings.sandboxesActivePreviews)) {
            SettingsMacCard {
                if items.isEmpty {
                    emptyRow(hasLoaded ? l10n.t(OrbitL10n.Settings.sandboxesEmptyPreviews) : l10n.t(OrbitL10n.Settings.sandboxesLoading))
                } else {
                    ForEach(Array(items.enumerated()), id: \.element.id) { index, item in
                        previewRow(item, first: index == 0, canManage: canManage, canWork: canWork)
                    }
                }
            }
        }
    }

    private func previewRow(_ item: PreviewItem, first: Bool, canManage: Bool, canWork: Bool) -> some View {
        let row = item.row
        let preview = item.preview
        let isPublic = preview.visibility == "public" && preview.publicUntil != nil
        let chip = isPublic
            ? l10n.t(OrbitL10n.Settings.sandboxesPreviewPublicUntil, ["time": .text(AccountSandboxes.formatPublicUntil(preview.publicUntil!, l10n: l10n))])
            : l10n.t(OrbitL10n.Settings.sandboxesPreviewOnlyYou)
        let title = AccountSandboxes.purposeLine(row) ?? AccountSandboxes.machineLabel(row, l10n: l10n)
        let canOpen = preview.state != "STOPPED" && preview.state != "FAILED"
        let stateLabel = AccountSandboxes.previewStatusLine(sandbox: row, preview: preview, l10n: l10n)
        let busy = model.sandboxes?.busyPreviewID == preview.id

        return HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text("\(title) · \(l10n.t(OrbitL10n.Settings.sandboxesPreviewPort, ["port": .number(preview.port)]))")
                        .font(.orbitListTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .lineLimit(1)
                    Text(chip)
                        .font(.orbitBadge.weight(.medium))
                        .foregroundStyle(isPublic ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text2)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(isPublic ? OrbitTokens.Palette.brandTint : OrbitTokens.Palette.fillMuted,
                                    in: Capsule())
                }
                Text("\(preview.url) · \(stateLabel)")
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            HStack(spacing: 6) {
                Button(l10n.t(OrbitL10n.Settings.sandboxesPreviewOpen)) {
                    Task { await openPreview(preview) }
                }
                .buttonStyle(MacWebButtonStyle(small: true))
                .disabled(!canOpen || !canManage || busy)

                Button(l10n.t(OrbitL10n.Settings.sandboxesPreviewCopyUrl)) {
                    NSPasteboard.general.clearContents()
                    if NSPasteboard.general.setString(preview.url, forType: .string) {
                        model.showToast(l10n.t(OrbitL10n.Settings.sandboxesPreviewUrlCopied))
                    } else {
                        model.showToast(l10n.t(OrbitL10n.Settings.sandboxesPreviewCopyUrlFailed), tone: .error)
                    }
                }
                .buttonStyle(MacWebButtonStyle(small: true))

                Button(l10n.t(isPublic ? OrbitL10n.Settings.sandboxesPreviewMakePrivate : OrbitL10n.Settings.sandboxesPreviewMakePublic)) {
                    Task { await togglePreviewVisibility(sandboxID: row.id, preview: preview, makePublic: !isPublic) }
                }
                .buttonStyle(MacWebButtonStyle(small: true))
                .disabled(!canWork || busy)

                if AccountSandboxes.previewShowsTryAgain(preview) {
                    Button(l10n.t(OrbitL10n.Settings.sandboxesPreviewTryAgain)) {
                        Task { await retryPreview(sandboxID: row.id, preview: preview) }
                    }
                    .buttonStyle(MacWebButtonStyle(small: true))
                    .disabled(!canWork || busy)
                }

                Button(l10n.t(OrbitL10n.Settings.sandboxesPreviewRemove)) {
                    Task { await removePreview(sandboxID: row.id, preview: preview) }
                }
                .buttonStyle(MacWebButtonStyle(kind: .danger, small: true))
                .disabled(!canWork || busy)
            }
        }
        .padding(.vertical, 12)
        .opacity(busy ? 0.55 : 1)
        .overlay(alignment: .top) {
            if !first { subtleDivider }
        }
    }

    // MARK: - Actions

    private func setSandboxesEnabled(_ on: Bool) async {
        savingSwitch = true
        defer { savingSwitch = false }
        await model.savePreferences(UpdatePreferencesRequest(sandboxesEnabled: on))
        await model.sandboxes?.loadActiveAndUsage()
        if historyOpen { await model.sandboxes?.loadHistoryFirstPage() }
    }

    private func setPreviewsEnabled(_ on: Bool) async {
        savingPreviewsSwitch = true
        defer { savingPreviewsSwitch = false }
        await model.savePreferences(UpdatePreferencesRequest(previewsEnabled: on))
        await model.sandboxes?.loadActiveAndUsage()
        await model.sharedLinks?.load()
    }

    private func openPreview(_ preview: SandboxPreview) async {
        guard let store = model.sandboxes else { return }
        do {
            let url = try await store.grantPreviewURL(for: preview)
            openURL(url)
        } catch {
            model.showToast(APIClient.failureReason(error), tone: .error)
        }
    }

    private func togglePreviewVisibility(sandboxID: String, preview: SandboxPreview, makePublic: Bool) async {
        guard let store = model.sandboxes else { return }
        if let err = await store.setPreviewVisibility(sandboxID: sandboxID, preview: preview, visibility: makePublic ? "public" : "owner") {
            model.showToast(err, tone: .error)
        } else {
            model.showToast(l10n.t(makePublic ? OrbitL10n.Settings.sandboxesPreviewNowPublic : OrbitL10n.Settings.sandboxesPreviewNowPrivate))
            await model.sharedLinks?.load()
        }
    }

    private func retryPreview(sandboxID: String, preview: SandboxPreview) async {
        guard let store = model.sandboxes else { return }
        if let err = await store.retryPreview(sandboxID: sandboxID, preview: preview) {
            model.showToast(err, tone: .error)
        }
    }

    private func removePreview(sandboxID: String, preview: SandboxPreview) async {
        guard let store = model.sandboxes else { return }
        if let err = await store.removePreview(sandboxID: sandboxID, preview: preview) {
            model.showToast(err, tone: .error)
        } else {
            model.showToast(l10n.t(OrbitL10n.Settings.sandboxesPreviewRemoved))
            await model.sharedLinks?.load()
        }
    }

    private func stop(_ row: AccountSandbox) async {
        guard let store = model.sandboxes else { return }
        if let reason = await store.stopFromPage(row.id, refreshHistory: historyOpen) {
            model.showToast(reason, tone: .error)
        }
    }

    private func openSession(_ id: String) {
        model.selectedSection = .agents
        model.route(to: .session(id))
    }
}

// MARK: - Supporting controls & chart

struct MacHeroMonthNavButton: View {
    let systemImage: String
    let label: String
    let disabled: Bool
    let action: () -> Void

    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .font(.orbitChevron)
                .foregroundStyle(hovering && !disabled ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text2)
                .frame(width: 26, height: 26)
                .background(hovering && !disabled ? OrbitTokens.Palette.bgHover : Color.clear,
                            in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .opacity(disabled ? 0.35 : 1)
        .accessibilityLabel(label)
        .help(label)
        .onHover { hovering = $0 }
    }
}

struct MacSandboxStateDot: View {
    let kind: AccountSandboxes.DotKind

    var body: some View {
        Group {
            switch kind {
            case .live:
                Circle().fill(OrbitTokens.Palette.successSolid)
            case .pending:
                Circle().strokeBorder(OrbitTokens.Palette.successSolid, lineWidth: 1.5)
            case .stopped:
                Circle().strokeBorder(OrbitTokens.Palette.text3, lineWidth: 1.5)
            case .failed:
                Circle().fill(OrbitTokens.Palette.errorSolid)
            case .purged:
                Circle().stroke(OrbitTokens.Palette.text3.opacity(0.6),
                                style: StrokeStyle(lineWidth: 1.5, dash: [2, 2]))
            }
        }
        .frame(width: 8, height: 8)
        .accessibilityHidden(true)
    }
}

struct MacSandboxShareBar: View {
    let fraction: Double

    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule().fill(OrbitTokens.Palette.fillMuted)
                if fraction > 0 {
                    Capsule()
                        .fill(OrbitTokens.Palette.brand)
                        .frame(width: max(2, proxy.size.width * fraction))
                }
            }
        }
        .frame(width: 96, height: 6)
        .accessibilityHidden(true)
    }
}

private struct MacSandboxDiskMeterTrack: View {
    let percent: Int
    let warn: Bool

    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule().fill(OrbitTokens.Palette.fillMuted)
                if percent > 0 {
                    Capsule()
                        .fill(warn ? OrbitTokens.Palette.warningSolid : OrbitTokens.Palette.brand)
                        .frame(width: max(2, proxy.size.width * CGFloat(min(100, max(0, percent))) / 100.0))
                }
            }
        }
        .frame(width: 56, height: 5)
        .accessibilityHidden(true)
    }
}

/// Monthly core-hours by day (the device's time zone's) matching web's `DailyChart` (`SandboxUsageCharts.tsx`):
/// 3 round gridlines, Y-axis ticks, column per day (today in lighter tint), busiest & today value labels,
/// hover highlight + live detail readout, and weekly X-axis ticks + Today.
struct MacSandboxDailyChart: View {
    @Environment(\.l10n) private var l10n
    let month: String
    let days: [SandboxDayUsage]
    let today: Int?
    @Binding var hoveredDay: Int?
    var unit: AccountSandboxes.ChartUnit = .sandbox

    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        let count = AccountSandboxes.daysInMonth(month)
        let byDay: [Int: SandboxDayUsage] = Dictionary(uniqueKeysWithValues: days.compactMap { entry in
            guard entry.day.hasPrefix(month), let d = Int(entry.day.suffix(2)) else { return nil }
            return (d, entry)
        })
        let top = AccountSandboxes.chartTop(byDay.values.map(\.coreHours).max() ?? 0)
        let busiestDay: Int? = byDay.max(by: { $0.value.coreHours < $1.value.coreHours })?.key
        let todayTintOpacity = colorScheme == .dark ? 0.6 : 0.4

        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(l10n.t(OrbitL10n.Settings.sandboxesByDay))
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text2)
                Spacer(minLength: 8)
                if let picked = hoveredDay, today.map({ picked <= $0 }) ?? true {
                    Text(AccountSandboxes.dayDetailLabel(month: month, day: picked, today: today, usage: byDay[picked], unit: unit, l10n: l10n))
                        .font(.orbitBadge)
                        .monospacedDigit()
                        .foregroundStyle(OrbitTokens.Palette.brand)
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
                .font(.orbitBadge)
                .monospacedDigit()
                .foregroundStyle(OrbitTokens.Palette.text3)
                .frame(width: 22, height: 96, alignment: .trailing)

                VStack(spacing: 6) {
                    ZStack(alignment: .bottom) {
                        VStack {
                            Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
                            Spacer()
                            Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
                            Spacer()
                            Rectangle().fill(OrbitTokens.Palette.border).frame(height: 1)
                        }
                        HStack(alignment: .bottom, spacing: 0) {
                            ForEach(1...count, id: \.self) { day in
                                let isFuture = today.map { day > $0 } ?? false
                                let usage = isFuture ? nil : byDay[day]
                                let value = usage?.coreHours ?? 0
                                let isToday = today == day
                                let isHovered = !isFuture && hoveredDay == day
                                let showLabel = (day == busiestDay && value > 0) || (isToday && value > 0)
                                let tip = isFuture ? "" : AccountSandboxes.dayDetailLabel(month: month, day: day, today: today, usage: usage, unit: unit, l10n: l10n)

                                GeometryReader { geo in
                                    let barHeight = value > 0 ? max(2, geo.size.height * min(1, value / top)) : 0
                                    let barWidth = min(14, max(3, geo.size.width * 0.7))
                                    ZStack(alignment: .bottom) {
                                        if isHovered {
                                            UnevenRoundedRectangle(topLeadingRadius: 4, topTrailingRadius: 4)
                                                .fill(OrbitTokens.Palette.bgHover)
                                        }
                                        if value > 0 {
                                            UnevenRoundedRectangle(topLeadingRadius: 4, topTrailingRadius: 4)
                                                .fill(isToday ? OrbitTokens.Palette.brand.opacity(todayTintOpacity) : OrbitTokens.Palette.brand)
                                                .frame(width: barWidth, height: barHeight)
                                                .overlay(alignment: .top) {
                                                    if showLabel {
                                                        Text(AccountSandboxes.chartNumber(value))
                                                            .font(.orbitBadge)
                                                            .monospacedDigit()
                                                            .foregroundStyle(OrbitTokens.Palette.text2)
                                                            .fixedSize()
                                                            .offset(y: -17)
                                                    }
                                                }
                                        }
                                    }
                                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
                                }
                                .contentShape(Rectangle())
                                .help(tip)
                                .accessibilityLabel(tip)
                                .onHover { inside in
                                    guard !isFuture else { return }
                                    if inside {
                                        hoveredDay = day
                                    } else if hoveredDay == day {
                                        hoveredDay = nil
                                    }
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
                                .font(.orbitBadge.weight(isToday ? .semibold : .regular))
                                .foregroundStyle(isToday ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text3)
                                .fixedSize()
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                }
            }
            .padding(.top, 10)
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(l10n.t(OrbitL10n.Settings.sandboxesByDayAria, ["month": .text(AccountSandboxes.monthLabel(month, l10n: l10n))]))
    }
}
#endif

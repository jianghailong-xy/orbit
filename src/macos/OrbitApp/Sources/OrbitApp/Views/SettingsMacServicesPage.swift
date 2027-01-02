#if os(macOS)
import SwiftUI
import OrbitKit

/// Settings → Apps on macOS (`docs/cloud-services-design.md` §6): 1:1 structural and behavioral parity with
/// web's `ServicesPage.tsx`. Clicking an app opens `MacAppPanel` in the Settings window's right-hand panel.
struct SettingsMacServicesPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    let nav: SettingsMacNav

    @State private var now = Date()
    @State private var askingTurnOff = false
    @State private var monthsBack = 0
    @State private var hoveredDay: Int?
    @State private var savingSwitch = false
    @State private var hoveredServiceID: String?

    var body: some View {
        let store = model.services
        let rows = store?.services ?? []
        let usage = store?.usage
        let current = usage?.months.first
        let enabled = model.user?.preferences?.servicesOn ?? true
        let running = rows.filter { $0.state == "RUNNING" }
        let runningCores = running.reduce(0.0) { $0 + Double($1.cpuMillis) / 1000.0 }
        let shareOf = Dictionary(uniqueKeysWithValues: (current?.services ?? []).map { ($0.serviceId, $0.coreHours) })
        let largestShare = rows.map { shareOf[$0.id] ?? 0 }.max() ?? 0
        let backupsOff = rows.contains { $0.backup.state == "OFF" }

        SettingsMacPageBody {
            VStack(alignment: .leading, spacing: 16) {
                betaNotice(rowsEmpty: rows.isEmpty, backupsOff: backupsOff)
                enableCard(enabled: enabled)
                heroCard(current: current, usage: usage, runningCount: running.count, runningCores: runningCores)
            }

            SettingsMacSection(title: l10n.t(OrbitL10n.Settings.servicesSectionYourApps)) {
                SettingsMacCard {
                    if store?.loadState.hasLoaded != true {
                        if store?.loadState.lastLoadFailed == true {
                            emptyRow(l10n.t(OrbitL10n.Settings.servicesCouldNotLoad, ["reason": .text(store?.errorText ?? "")]))
                        } else {
                            ProgressView()
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 20)
                        }
                    } else if rows.isEmpty {
                        emptyRow(l10n.t(OrbitL10n.Settings.servicesEmpty))
                    } else {
                        ForEach(Array(rows.enumerated()), id: \.element.id) { index, service in
                            serviceRow(service,
                                       share: shareOf[service.id] ?? 0,
                                       largestShare: largestShare,
                                       first: index == 0)
                        }
                    }
                }
            }
        }
        .settingsAnchorScroll()
        .orbitConfirmation(l10n.t(OrbitL10n.Settings.servicesTurnOffTitle), isPresented: $askingTurnOff) {
            Button(l10n.t(OrbitL10n.Settings.sandboxesTurnOffConfirm), role: .destructive) {
                Task { await setServicesEnabled(false) }
            }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: {
            Text(l10n.t(OrbitL10n.Settings.servicesTurnOffDesc))
        }
        .task {
            await model.services?.load()
            await ViewPoll.run(model, every: 15, inFlight: {
                let rows = model.services?.services ?? []
                return rows.contains(where: { AccountServices.activePollStates.contains($0.state) }) ? 3 : 15
            }) {
                now = Date()
                await model.services?.loadList()
            }
        }
        .task {
            await ViewPoll.run(model, every: 60, inFlight: { 60 }) {
                await model.services?.loadUsage()
            }
        }
    }

    private func betaNotice(rowsEmpty: Bool, backupsOff: Bool) -> some View {
        let bodyKey = rowsEmpty
            ? OrbitL10n.Settings.servicesBetaNoApps
            : (backupsOff ? OrbitL10n.Settings.servicesBetaBackupsOff : OrbitL10n.Settings.servicesBetaBackupsOn)
        return (Text(l10n.t(OrbitL10n.Settings.servicesBetaLabel)).font(.orbitNote.weight(.semibold))
                + Text(" " + l10n.t(bodyKey)).font(.orbitNote))
            .foregroundStyle(OrbitTokens.Palette.text2)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(OrbitTokens.Palette.bgSubtle, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous)
                .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1))
    }

    private func enableCard(enabled: Bool) -> some View {
        SettingsMacCard {
            VStack(alignment: .leading, spacing: 0) {
                SettingsMacRow(title: l10n.t(OrbitL10n.Settings.servicesEnableTitle),
                               description: l10n.t(OrbitL10n.Settings.servicesDescription),
                               first: true) {
                    SettingsMacSwitch(label: l10n.t(OrbitL10n.Settings.servicesEnableTitle), isOn: Binding(
                        get: { enabled },
                        set: { on in
                            guard !savingSwitch else { return }
                            if on {
                                Task { await setServicesEnabled(true) }
                            } else {
                                askingTurnOff = true
                            }
                        }
                    ))
                    .disabled(savingSwitch)
                }
                if model.user?.changedBy?["servicesEnabled"] != nil {
                    SettingChangedLineView(key: "servicesEnabled")
                        .padding(.bottom, 10)
                }
            }
            .settingRow("servicesEnabled")
        }
    }

    private func heroCard(current: SandboxMonthUsage?, usage: SandboxUsage?,
                          runningCount: Int, runningCores: Double) -> some View {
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
                        return isCurrentMonth ? l10n.t(OrbitL10n.Settings.sandboxesMonthSoFar, ["month": .text(m)]) : m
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
                        Text(AccountServices.runningNowLine(runningCount: runningCount, cores: runningCores, l10n: l10n))
                            .font(.orbitSubtext)
                            .foregroundStyle(OrbitTokens.Palette.text1)
                    }
                    .padding(.top, 12)
                }

                if let viewedMonth, usage != nil {
                    MacSandboxDailyChart(month: viewedMonth, days: viewedDays, today: today,
                                         hoveredDay: $hoveredDay, unit: .service)
                        .padding(.top, 16)
                        .padding(.bottom, 4)
                }

                Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
                    .padding(.top, 12)

                Text(l10n.t(OrbitL10n.Settings.servicesHeroNote))
                    .font(.orbitLabel)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 12)
            }
            .padding(.top, 20)
            .padding(.bottom, 18)
        }
    }

    private func serviceRow(_ service: HostedService, share: Double, largestShare: Double, first: Bool) -> some View {
        let selected = nav.selectedServiceID == service.id
        let hovering = hoveredServiceID == service.id
        let problem = AccountServices.appProblem(service, l10n: l10n)
        let note = AccountServices.backupNote(service, now: now, l10n: l10n)
        let visLabel: String = {
            if service.visibility == "public" {
                return service.publicUntil != nil ? AccountServices.publicLabel(service, l10n: l10n) : l10n.t(OrbitL10n.Settings.servicesVisPublic)
            }
            if service.publicBlocked { return l10n.t(OrbitL10n.Settings.servicesVisPublicRevoked) }
            if service.pendingPublicApproval { return l10n.t(OrbitL10n.Settings.servicesVisPendingApproval) }
            return l10n.t(OrbitL10n.Settings.servicesVisOnlyYou)
        }()
        let hostText = service.url?.replacingOccurrences(of: "https://", with: "") ?? l10n.t(OrbitL10n.Settings.servicesNoAddress)
        let gib = Int((Double(service.memoryMiB) / 1024.0).rounded())
        let sizeText = "\(AccountServices.coresText(service.cpuMillis, l10n: l10n)) · \(l10n.t(OrbitL10n.Settings.servicesGiB, ["gib": .number(gib)]))"
        let desc = [hostText, visLabel, sizeText].joined(separator: " · ")

        return Button {
            nav.selectedServiceID = service.id
        } label: {
            HStack(alignment: .top, spacing: 14) {
                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 8) {
                        Text(service.name)
                            .font(.orbitListTitle.weight(.medium))
                            .foregroundStyle(OrbitTokens.Palette.text1)
                            .lineLimit(1)
                        MacServiceStateBadge(service: service)
                    }

                    Text(desc)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                        .lineLimit(1)

                    HStack(spacing: 8) {
                        ForEach(service.components) { component in
                            HStack(spacing: 4) {
                                Image(systemName: component.preset == "postgres" ? "cylinder" : "globe")
                                    .font(.orbitBadge)
                                Text(AccountServices.partLabel(component))
                                    .font(.orbitBadge)
                            }
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(OrbitTokens.Palette.fillMuted, in: RoundedRectangle(cornerRadius: 5, style: .continuous))
                        }

                        Text(note)
                            .font(.orbitBadge)
                            .foregroundStyle(service.backup.state == "LATE" ? OrbitTokens.Palette.warning : OrbitTokens.Palette.text3)
                            .lineLimit(1)
                    }

                    if let problem {
                        Text(problem.text)
                            .font(.orbitNote)
                            .foregroundStyle(problem.tone == .danger ? OrbitTokens.Palette.error : OrbitTokens.Palette.warning)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                VStack(alignment: .trailing, spacing: 6) {
                    Text(AccountSandboxes.coreHoursLine(share, l10n: l10n))
                        .font(.orbitSubtext)
                        .monospacedDigit()
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .lineLimit(1)
                    MacSandboxShareBar(fraction: AccountSandboxes.shareFraction(coreHours: share, largest: largestShare))
                }
            }
            .padding(.vertical, 12)
            .padding(.horizontal, 8)
            .background(selected ? OrbitTokens.Palette.brandTint : (hovering ? OrbitTokens.Palette.bgHover : Color.clear),
                        in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, -8)
        .onHover { inside in
            if inside { hoveredServiceID = service.id } else if hoveredServiceID == service.id { hoveredServiceID = nil }
        }
        .overlay(alignment: .top) {
            if !first { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
        }
    }

    private func emptyRow(_ text: String) -> some View {
        Text(text)
            .font(.orbitSubtext)
            .foregroundStyle(OrbitTokens.Palette.text3)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 14)
    }

    private func switchMonth(delta: Int) {
        let next = max(0, monthsBack + delta)
        guard next != monthsBack else { return }
        monthsBack = next
        hoveredDay = nil
    }

    private func setServicesEnabled(_ on: Bool) async {
        savingSwitch = true
        defer { savingSwitch = false }
        await model.savePreferences(UpdatePreferencesRequest(servicesEnabled: on))
        await model.services?.load()
        await model.sharedLinks?.load()
    }
}

/// Pill state badge shared between `SettingsMacServicesPage` and `MacAppPanel`, matching web `AppStateBadge` / `Badge`.
struct MacServiceStateBadge: View {
    @Environment(\.l10n) private var l10n
    let label: String?
    let tone: AccountServices.Tone

    init(service: HostedService) {
        self.label = nil
        self.tone = .stopped
        self.serviceRef = service
    }

    init(label: String, tone: AccountServices.Tone) {
        self.label = label
        self.tone = tone
        self.serviceRef = nil
    }

    private var serviceRef: HostedService?

    var body: some View {
        let resolved: (label: String, tone: AccountServices.Tone) = {
            if let service = serviceRef {
                return AccountServices.badgeInfo(service, l10n: l10n)
            }
            return (label ?? "", tone)
        }()
        let colors = Self.colors(for: resolved.tone)
        Text(resolved.label)
            .font(.orbitBadge.weight(.medium))
            .foregroundStyle(colors.fg)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(colors.bg, in: Capsule())
    }

    private static func colors(for tone: AccountServices.Tone) -> (fg: Color, bg: Color) {
        switch tone {
        case .healthy:
            return (OrbitTokens.Palette.successSolid, OrbitTokens.Palette.successSolid.opacity(0.14))
        case .deploying:
            return (OrbitTokens.Palette.brand, OrbitTokens.Palette.brandTint)
        case .warning:
            return (OrbitTokens.Palette.warning, OrbitTokens.Palette.warningBg)
        case .danger:
            return (OrbitTokens.Palette.error, OrbitTokens.Palette.errorSolid.opacity(0.14))
        case .stopped:
            return (OrbitTokens.Palette.text2, OrbitTokens.Palette.fillMuted)
        }
    }
}
#endif

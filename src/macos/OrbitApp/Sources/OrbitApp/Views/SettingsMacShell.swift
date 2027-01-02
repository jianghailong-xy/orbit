#if os(macOS)
import SwiftUI
import OrbitKit

/// Which Settings page the Mac shows, and where "Back to Orbit" returns to. Owned by `MainView`, read by the
/// Settings sidebar and the page.
@Observable
final class SettingsMacNav {
    var page: SettingsMacPage = .general
    /// The section that was showing when Settings opened.
    var back: AppSection = .agents
    var search = ""
    /// The workspace whose page is open (the Workspaces group); nil while `page` is.
    var workspaceID: String?
    /// The hosted app whose right-hand detail panel is open on Settings → Apps.
    var selectedServiceID: String?

    /// Handles bare `Esc` inside macOS Settings: closes an open app detail panel first, then clears a
    /// visible sidebar search, then pops an open machine sub-page (engine, name, or connected This Mac),
    /// then leaves Settings back to `back` (matching web's `SettingsLayout` + `AppPanel`).
    @discardableResult
    func handleEscape(
        sidebarVisible: Bool,
        popSubpage: () -> Bool = { false },
        leave: (AppSection) -> Void
    ) -> Bool {
        if selectedServiceID != nil {
            selectedServiceID = nil
            return true
        }
        if sidebarVisible, !search.isEmpty {
            search = ""
            return true
        }
        if popSubpage() {
            return true
        }
        leave(back)
        return true
    }
}

/// The web's Settings sidebar (board docs/mocks/macos-web-alignment, Settings): it replaces the app's sidebar while
/// Settings, or one of its machines, is open. "Back to Orbit", the title, a search field, the account's identity row
/// (web `settings-nav-profile`, main 12fb613cb4 / 339c200e31), then Personal, Resources, Integrations and Machines.
/// Machines lists This Mac and then each machine; a machine is a page inside Settings. Then Providers (API keys, Account
/// pools, Model routing) and Workspaces, one row per workspace, as the web's. One web entry is not listed, because
/// OrbitKit has no calls for it: Connect a provider (task 357IEEfGVGpReQ3DaE6ob).
struct SettingsMacSidebar: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    let nav: SettingsMacNav
    @State private var addingRunner = false
    @Environment(\.openURL) private var openURL
    @State private var hoveringMachines = false
    @State private var hoveringProfile = false

    var body: some View {
        @Bindable var nav = nav
        VStack(alignment: .leading, spacing: 0) {
            // Keep the sidebar below the shell's window bar; the bar owns the toggle and search.
            Color.clear
                .frame(height: MacChromeLayout.sidebarTopBarHeight)

            Button { model.selectedSection = nav.back } label: {
                Label(l10n.t(OrbitL10n.Settings.backToOrbit), systemImage: "chevron.left")
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.text2)
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 20)
            Text(l10n.t(OrbitL10n.Settings.title))
                .font(.orbitHeader)
                .foregroundStyle(OrbitTokens.Palette.text1)
                // 12 over and 5 under: with the search field's 30 this ends the head at 134 down the window, so the
                // identity row starts at the web's 144 (`profileRow`'s 10 over it).
                .padding(.horizontal, 20).padding(.top, 12).padding(.bottom, 5)
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(OrbitTokens.Palette.text3)
                TextField(l10n.t(OrbitL10n.Settings.searchSettings), text: $nav.search)
                    .textFieldStyle(.plain)
                    .font(.orbitListSubtitle)
            }
            .padding(.horizontal, 10).padding(.vertical, 7)
            .background(OrbitTokens.Palette.fillMuted, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row))
            .padding(.horizontal, 12)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    // The web's sidebar from the identity row down (1100×720, pt down the window): the row 144–192, then
                    // each group 16 under the last, a 32 pt head and 36 pt rows: Personal 208, General 240.
                    profileRow
                    if let team = model.accounts.team {
                        group(team.name, pages: [.teamMembers, .teamVisibility, .teamPushing])
                    }
                    group(model.accounts.team == nil ? l10n.t(OrbitL10n.Settings.groupPersonal) : "You", pages: [.general, .notifications, .appearance, .sharedLinks, .accessTokens, .secrets])
                    // Storage only while the server has Drive on, and Sandboxes only while the server has them, as the web's
                    // nav leaves them out; the group goes when neither is there.
                    group(l10n.t(OrbitL10n.Settings.groupResources), pages: SettingsMacPage.resources(model))
                    group(l10n.t(OrbitL10n.Settings.groupIntegrations), pages: [.feishu, .github])
                    machinesGroup
                    providersGroup
                    workspacesGroup
                }
                .padding(.bottom, 12)
            }
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .ignoresSafeArea(.container, edges: .top)
        .background(OrbitTokens.Palette.canvas.ignoresSafeArea())
        .sheet(isPresented: $addingRunner) { AddRunnerSheet() }
        .task { await model.runners?.load() }
        .task { await model.runnerControl?.refreshTrayStatus() }
        .task { await model.managedRunner?.refreshIfDue() }
        .task { await model.agents?.loadOwnKeys() }
        .task { await model.agents?.reloadPools() }
    }

    private var inSettings: Bool { model.selectedSection == .settings }

    /// The web's identity row (`settings-nav-profile`): the 28 pt avatar, the name at 14 semibold and the email at 12
    /// under it, 48 tall; it opens Profile. Found by the search under its name, its email or "Profile".
    @ViewBuilder private var profileRow: some View {
        let name = model.user?.name?.trimmingCharacters(in: .whitespaces)
        let email = model.user?.email
        let profileLabel = SettingsMacPage.profile.title(l10n: l10n)
        let title = (name?.isEmpty == false ? name : nil) ?? email ?? profileLabel
        let sub: String? = (name?.isEmpty == false && email != nil && name != email) ? email
            : email != nil ? profileLabel : nil
        if matches(title) || matches(profileLabel) || matches(SettingsMacPage.profile.title) || (email.map(matches) ?? false) {
            let selected = inSettings && nav.workspaceID == nil && nav.page == .profile
            Button {
                nav.page = .profile
                nav.workspaceID = nil
                nav.selectedServiceID = nil
                model.selectedSection = .settings
            } label: {
                HStack(spacing: 10) {
                    AccountAvatar(name: title, diameter: 28, font: .orbitSubtext.weight(.semibold))
                    VStack(alignment: .leading, spacing: 0) {
                        Text(title).font(.orbitSidebarLabel.weight(.semibold)).lineLimit(1)
                            .foregroundStyle(selected ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text1)
                        if let sub {
                            Text(sub).font(.orbitLabel).lineLimit(1).truncationMode(.tail)
                                .foregroundStyle(selected ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text3)
                        }
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, OrbitTokens.Space.sidebarRowPadding)
                .frame(minHeight: 48)
                .background(selected ? OrbitTokens.Palette.brandTint : (hoveringProfile ? OrbitTokens.Palette.bgHover : Color.clear),
                            in: RoundedRectangle(cornerRadius: 8))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .onHover { hoveringProfile = $0 }
            .padding(.horizontal, OrbitTokens.Space.sidebarInset)
            .padding(.top, 10)
        }
    }

    private func matches(_ text: String) -> Bool {
        nav.search.isEmpty || text.localizedCaseInsensitiveContains(nav.search)
    }

    @ViewBuilder private func group(_ title: String, pages: [SettingsMacPage]) -> some View {
        let shown = pages.filter {
            matches($0.title(l10n: l10n)) || matches($0.title)
        }
        if !shown.isEmpty {
            head(title)
            ForEach(shown) { item in
                row(icon: item.symbol, title: item.title(l10n: l10n), selected: inSettings && nav.workspaceID == nil && nav.page == item) {
                    if nav.page != item { nav.selectedServiceID = nil }
                    nav.page = item
                    nav.workspaceID = nil
                    model.selectedSection = .settings
                }
            }
        }
    }

    @ViewBuilder private var machinesGroup: some View {
        let now = Date()
        let managedStatus = model.managedRunner?.status
        let managedID = model.managedRunner?.display == nil ? nil : managedStatus?.runnerId
        let runners = RunnerPageFormat.managedFirst(model.runners?.runners ?? [], managedRunnerID: managedID)
        let cloudRunner = runners.first.flatMap { RunnerPageFormat.isOwnManaged($0, managedRunnerID: managedID) ? $0 : nil }
        let cloud = cloudRunner.flatMap {
            LocalMacSidebarState.matchesRunner($0, query: nav.search, managedRunnerID: managedID, l10n: l10n) ? $0 : nil
        }
        let control = model.runnerControl
        let shared = TeamMachines.shared(runners).flatMap {
            LocalMacSidebarState.matchesRunner($0, query: nav.search, managedRunnerID: managedID, l10n: l10n) ? $0 : nil
        }
        let nonCloud = runners.filter { !RunnerPageFormat.leads($0, managedRunnerID: managedID) }
        let localRunner = control.flatMap { c in nonCloud.first { c.matchesLocalRunner($0.id) } }
        let own = nonCloud.filter { runner in
            !(control?.matchesLocalRunner(runner.id) ?? false)
                && LocalMacSidebarState.matchesRunner(runner, query: nav.search, managedRunnerID: managedID, l10n: l10n)
        }
        let localAttention = localRunner.map { runnerHasAttention($0, now: now) } ?? false
        let localState = LocalMacSidebarState.resolve(
            hasLocalRunner: control?.hasLocalRunner ?? false,
            matchesCurrentServer: control?.matchesCurrentServer ?? true,
            serverRunnerMissing: control?.serverRunnerMissing ?? false,
            serviceRunning: control?.status.running ?? false,
            isStarting: control?.isStarting ?? false,
            installError: control?.installError,
            configName: control?.config?.name,
            localRunner: localRunner,
            serverRunner: control?.serverRunner,
            hasAttention: localAttention,
            now: now
        , l10n: l10n)
        let localHostname = localRunner?.hostname ?? control?.hostName
        let showLocalMac = LocalMacSidebarState.matches(
            query: nav.search,
            title: localState.title,
            hostname: localHostname,
            l10n: l10n
        )
        let seatsTaken = nav.search.isEmpty ? TeamMachines.seatsTaken(managedStatus, role: model.accounts.team?.role) : nil
        if cloud != nil || shared != nil || showLocalMac || !own.isEmpty || seatsTaken != nil {
            // Orbit Cloud leads the Machines group (main c8f511c6b6), as on the web. This Mac sits
            // second — unified with its server runner record when enrolled on the current server so
            // the local machine never appears twice in the sidebar.
            VStack(alignment: .leading, spacing: 0) {
                head(l10n.t(OrbitL10n.Settings.groupMachines)) {
                    // The web's group +: under the pointer only (`.settings-nav-add`), 22 pt square.
                    if model.accounts.manages {
                        Button { addingRunner = true } label: {
                            Image(systemName: "plus").font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
                                .frame(width: 22, height: 22).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .help(l10n.t(OrbitL10n.Settings.addMachine))
                        .opacity(hoveringMachines ? 1 : 0)
                    }
                }
                if let seatsTaken {
                    TeamSeatsTakenNote(text: seatsTaken)
                        .padding(.horizontal, 20).padding(.vertical, 6)
                }
                ForEach([cloud, shared].compactMap { $0 }) { cloud in
                    let managedStatus = model.managedRunner?.status(for: cloud.id)
                    let managedRow = ManagedRunnerLogic.row(runnerID: cloud.id, status: managedStatus, l10n: l10n)
                    let updateAvailable = managedRow != nil && ManagedRunnerUpdateLogic.showsDot(managedStatus)
                    row(icon: "cloud", iconColor: OrbitTokens.Palette.brand,
                        title: RunnerPageFormat.displayName(cloud, managedRunnerID: managedID, l10n: l10n),
                        subtitle: TeamMachines.listLine(cloud, l10n: l10n),
                        selected: model.selectedSection == .runners && model.selectedRunnerID == cloud.id,
                        trailing: AnyView(cloudRowTrailing(cloud, managedRow: managedRow, updateAvailable: updateAvailable))) {
                        nav.workspaceID = nil
                        model.selectedRunnerID = cloud.id
                        model.selectedSection = .runners
                    }
                    if cloud.teamShared == true, model.teamMachineNeedsKey, nav.search.isEmpty {
                        row(icon: "plus", title: l10n.t(OrbitL10n.Settings.teamMachineAddKey),
                            subtitle: l10n.t(OrbitL10n.Settings.teamMachineAddKeyDetail), selected: false) {
                            if let url = model.newProviderURL { openURL(url) }
                        }
                    }
                }
                if showLocalMac {
                    let localSelected = (inSettings && nav.workspaceID == nil && nav.page == .thisMac)
                        || (model.selectedSection == .runners
                            && model.selectedRunnerID.map { control?.matchesLocalRunner($0) ?? false } == true)
                    let openLocalSubpage = LocalMacSidebarState.prefersLocalSubpage(
                        query: nav.search, title: localState.title, hostname: localHostname, l10n: l10n
                    )
                    machineRow(
                        os: "darwin",
                        title: localState.title,
                        selected: localSelected,
                        trailing: AnyView(localMacRowTrailing(localState, selected: localSelected))
                    ) {
                        if let runnerID = localState.runnerID, !openLocalSubpage {
                            nav.workspaceID = nil
                            model.selectedRunnerID = runnerID
                            model.selectedSection = .runners
                        } else {
                            nav.page = .thisMac
                            nav.workspaceID = nil
                            model.selectedSection = .settings
                        }
                    }
                }
                ForEach(own, id: \.id) { runner in
                    let selected = model.selectedSection == .runners && model.selectedRunnerID == runner.id
                    machineRow(
                        os: RunnerPageFormat.os(runner),
                        title: RunnerPageFormat.displayName(runner, managedRunnerID: managedID, l10n: l10n),
                        subtitle: TeamMachines.listLine(runner, l10n: l10n),
                        selected: selected,
                        trailing: AnyView(machineRowDot(runner, now: now))
                    ) {
                        nav.workspaceID = nil
                        model.selectedRunnerID = runner.id
                        model.selectedSection = .runners
                    }
                }
                if model.offersOwnMachine, nav.search.isEmpty {
                    row(icon: "plus", title: l10n.t(OrbitL10n.Settings.teamMachineSetUp),
                        subtitle: model.managedRunner?.errorText ?? l10n.t(OrbitL10n.Settings.teamMachineSetUpDetail), selected: false) {
                        Task {
                            await model.managedRunner?.ensure(offered: true) { id in
                                Task { await model.runners?.load() }
                                nav.workspaceID = nil
                                model.selectedRunnerID = id
                                model.selectedSection = .runners
                            }
                        }
                    }
                }
            }
            .onHover { hoveringMachines = $0 }
        }
    }

    private func runnerHasAttention(_ runner: Runner, now: Date) -> Bool {
        guard let runnersModel = model.runners else { return false }
        let items = RunnerAttention.runnerAttention(
            runner: runner,
            workspaces: runnersModel.agents(forRunner: runner.id),
            nowMs: RunnerPageFormat.nowMs(now),
            latestVersion: runnersModel.latestVersion,
            managed: false
        , l10n: l10n, team: model.accounts.team != nil)
        return !items.isEmpty
    }

    @ViewBuilder
    private func machineRowDot(_ runner: Runner, now: Date) -> some View {
        let presence = RunnerPageFormat.presence(runner, now: now)
        let color: Color = {
            switch presence {
            case .offline: return RunnerInk.idle
            case .online: return runnerHasAttention(runner, now: now) ? RunnerInk.amber : RunnerInk.dot(.online)
            }
        }()
        Circle()
            .fill(color)
            .frame(width: 8, height: 8)
            .accessibilityHidden(true)
    }

    @ViewBuilder
    private func localMacRowTrailing(_ state: LocalMacSidebarState, selected: Bool) -> some View {
        HStack(spacing: 6) {
            if let tag = state.trailingTag {
                Text(tag)
                    .font(.orbitShortcutHint)
                    .foregroundStyle(selected ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text3)
                    .lineLimit(1)
            }
            switch state.indicator {
            case .notConnected:
                EmptyView()
            case .progress:
                ProgressView().controlSize(.mini)
            case .online:
                Circle().fill(RunnerInk.dot(.online)).frame(width: 8, height: 8)
            case .attention:
                Circle().fill(RunnerInk.amber).frame(width: 8, height: 8)
            case .offline:
                Circle().fill(RunnerInk.idle).frame(width: 8, height: 8)
            }
        }
    }

    private func machineRow(os: String?, title: String, subtitle: String? = nil, selected: Bool,
                            trailing: AnyView? = nil, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: OrbitTokens.Space.sidebarRowGap) {
                Group {
                    if subtitle != nil {
                        Image(systemName: "cloud").font(.orbitSidebarIcon)
                    } else if let path = MachineOSMark.path(os) {
                        VectorMark(pathData: path).frame(width: 14, height: 14)
                    } else {
                        Image(systemName: "desktopcomputer").font(.orbitSidebarIcon)
                    }
                }
                .foregroundStyle(selected ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text1)
                .frame(width: 18)
                rowName(title, subtitle)
                Spacer(minLength: 0)
                if let trailing { trailing }
            }
            .foregroundStyle(selected ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text1)
            .padding(.horizontal, OrbitTokens.Space.sidebarRowPadding)
            .frame(height: rowHeight(subtitle))
            .background(selected ? OrbitTokens.Palette.brandTint : Color.clear,
                        in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, OrbitTokens.Space.sidebarInset)
    }

    @ViewBuilder
    private func cloudRowTrailing(_ runner: Runner, managedRow: ManagedRunnerRow?, updateAvailable: Bool) -> some View {
        if let managedRow {
            if updateAvailable && managedRow.tone == .ready {
                HStack(spacing: 5) {
                    Circle()
                        .fill(OrbitTokens.Palette.brand)
                        .frame(width: 8, height: 8)
                    Text(RunnerPageCopy.managedUpdateRowLabel(l10n))
                        .font(.orbitShortcutHint)
                        .foregroundStyle(OrbitTokens.Palette.brand)
                        .lineLimit(1)
                }
            } else {
                HStack(spacing: 5) {
                    if managedRow.tone == .progress {
                        ProgressView().controlSize(.mini)
                    } else {
                        Circle()
                            .fill(managedDotColor(managedRow.tone))
                            .frame(width: 8, height: 8)
                    }
                    meta(managedRow.label)
                }
            }
        } else {
            RunnerStatusDot(presence: RunnerPageFormat.presence(runner, now: Date()), size: 8)
        }
    }

    private func managedDotColor(_ tone: ManagedRunnerRowTone) -> Color {
        switch tone {
        case .ready: return RunnerInk.dot(.online)
        case .attention: return RunnerInk.amber
        case .idle, .progress: return RunnerInk.idle
        }
    }

    /// Providers, as the web's: API keys and Account pools, each with its count, then Model routing.
    @ViewBuilder private var providersGroup: some View {
        let keys = model.agents?.ownKeys.count ?? 0
        let pools = model.agents?.providerPools.count ?? 0
        let pages: [(SettingsMacPage, Int?)] = [(.apiKeys, keys), (.pools, pools), (.routing, nil)]
        let shown = pages.filter { matches($0.0.title(l10n: l10n)) || matches($0.0.title) }
        if !shown.isEmpty {
            head(l10n.t(OrbitL10n.Settings.groupProviders))
            ForEach(shown, id: \.0) { entry in
                row(icon: entry.0.symbol, title: entry.0.title(l10n: l10n),
                    selected: inSettings && nav.workspaceID == nil && nav.page == entry.0,
                    trailing: entry.1.flatMap { $0 > 0 ? AnyView(meta("\($0)")) : nil }) {
                    nav.page = entry.0
                    nav.workspaceID = nil
                    nav.selectedServiceID = nil
                    model.selectedSection = .settings
                }
            }
        }
    }

    /// Workspaces, as the web's: each one by name with its machine at the end, most recently used first.
    @ViewBuilder private var workspacesGroup: some View {
        let runners = model.runners?.runners ?? []
        let managedID = model.managedRunner?.display == nil ? nil : model.managedRunner?.status?.runnerId
        let all = Self.byRecentUse(model.agents?.items ?? [])
        let shown = all.filter { matches($0.name) }
        if !shown.isEmpty {
            head(l10n.t(OrbitL10n.Settings.groupWorkspaces))
            ForEach(shown) { workspace in
                let machine = workspace.runnerId.flatMap { id in runners.first { $0.id == id } }.map {
                    RunnerPageFormat.displayName($0, managedRunnerID: managedID, l10n: l10n)
                }
                row(icon: "folder", title: workspace.name, selected: inSettings && nav.workspaceID == workspace.id,
                    trailing: machine.map { AnyView(meta($0)) }) {
                    nav.workspaceID = workspace.id
                    nav.selectedServiceID = nil
                    model.selectedSection = .settings
                }
            }
        }
    }

    /// The web's `byRecentUse`: the workspace a session last did anything in first; one never used (or from an older
    /// server, with no `lastActiveAt`) after them, in the list's own order.
    static func byRecentUse(_ workspaces: [Agent]) -> [Agent] {
        let at = { (w: Agent) in w.lastActiveAt.flatMap(RelativeTime.parse)?.timeIntervalSince1970 ?? 0 }
        return workspaces.enumerated()
            .sorted { at($0.element) != at($1.element) ? at($0.element) > at($1.element) : $0.offset < $1.offset }
            .map(\.element)
    }

    private func meta(_ text: String) -> some View {
        Text(text).font(.orbitShortcutHint).foregroundStyle(OrbitTokens.Palette.text3).lineLimit(1)
    }

    /// A group's head, as the web's `.settings-nav-heading`: 16 under the group above (or the identity row), a 32 pt
    /// line with the title at its middle and the group's + at its end.
    private func head<Trailing: View>(_ title: String, @ViewBuilder trailing: () -> Trailing = { EmptyView() }) -> some View {
        HStack(spacing: 0) {
            Text(title)
                .font(.orbitSidebarGroup)
                .foregroundStyle(OrbitTokens.Palette.text2)
            Spacer(minLength: 0)
            trailing()
        }
        .frame(height: 32)
        .padding(.leading, 20).padding(.trailing, 16)
        .padding(.top, 16)
    }

    /// A row's name, and under it whose a team's Cloud Machine is.
    private func rowName(_ title: String, _ subtitle: String?) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title)
                .font(.orbitSidebarLabel)
                .lineLimit(1)
            if let subtitle {
                Text(subtitle)
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .lineLimit(1)
            }
        }
    }

    private func rowHeight(_ subtitle: String?) -> CGFloat {
        OrbitTokens.Sidebar.rowHeight + (subtitle == nil ? 0 : OrbitTextScale.points(14))
    }

    private func row(icon: String, iconColor: Color? = nil, title: String, subtitle: String? = nil,
                     selected: Bool, trailing: AnyView? = nil,
                     action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: OrbitTokens.Space.sidebarRowGap) {
                Image(systemName: icon)
                    .font(.orbitSidebarIcon)
                    .foregroundStyle(iconColor ?? (selected ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text1))
                    .frame(width: 18)
                rowName(title, subtitle)
                Spacer(minLength: 0)
                if let trailing { trailing }
            }
            .foregroundStyle(selected ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text1)
            .padding(.horizontal, OrbitTokens.Space.sidebarRowPadding)
            .frame(height: rowHeight(subtitle))
            .background(selected ? OrbitTokens.Palette.brandTint : Color.clear,
                        in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, OrbitTokens.Space.sidebarInset)
    }
}

/// The web's `.settings-column` (Settings.css): 880 wide (1080 on a `settings-page--wide` page), centred, with 24 pt
/// sides. A page's head and body take `inset`, so the title and the first card row sit on the web's lines.
enum SettingsMacColumn {
    static let width: CGFloat = 880
    static let wideWidth: CGFloat = 1080
    static let inset: CGFloat = 24
}

/// The panel's content while Settings or one of its machines is open: a page's title and sub line over its form,
/// in the web's settings column (`SettingsMacColumn`), or the machine's own page, or the machines overview.
struct SettingsMacContent: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    let nav: SettingsMacNav

    var body: some View {
        Group {
            if model.selectedSection == .runners {
                if model.selectedRunnerID != nil {
                    RunnerDetailView().teamMachinePage().centered()
                } else {
                    VStack(alignment: .leading, spacing: 0) {
                        head(SettingsMacPage.machines.title(l10n: l10n), SettingsMacPage.machines.subtitle(l10n: l10n))
                        RunnersListView()
                    }
                    .centered()
                }
            } else if let id = nav.workspaceID {
                // The page draws its own head: its line and its ⋯ menu read the workspace's own read.
                SettingsMacWorkspacePage(workspaceID: id)
                    .teamAdminOnly()
                    .centered()
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    if nav.page == .thisMac,
                       let local = model.runnerControl?.localRunner(in: model.runners?.runners ?? []) {
                        MacSettingsSubpageBackBar(title: RunnerPageFormat.displayName(local, l10n: l10n)) {
                            nav.workspaceID = nil
                            model.selectedRunnerID = local.id
                            model.selectedSection = .runners
                        }
                    }
                    // Account pools has no page head on the web: its section's own title and line say it. Storage draws its
                    // own, and its Trash the web's. Access tokens draws its own, with the web's New token at its end.
                    if nav.page != .pools && nav.page != .storage && nav.page != .accessTokens {
                        SettingsMacHead(title: nav.page.title(l10n: l10n), subtitle: nav.page.subtitle(l10n: l10n))
                    }
                    page
                }
                // The pages re-aligned after main's rewrite (0401c40755) take the web's line heights, as a workspace's page
                // does, so their heads and rows sit on the web's lines.
                .environment(\.settingsMacWebLineHeights, Self.webLineHeightPages.contains(nav.page))
                // The web's wide pages (`settings-page--wide`: Model routing, Shared links, Access tokens, Secrets) take
                // its 1080 column. Storage centres itself: its Trash is the web's own page, as wide as the panel.
                .centered(columnWidth)
            }
        }
        .padding(.top, contentTop)
    }

    /// Where the pre-bar page starts inside its white panel: a settings page takes the 25pt head inset plus 5;
    /// a machine's form takes 15 so its own head keeps the original spacing.
    private var contentTop: CGFloat {
        model.selectedSection == .runners && model.selectedRunnerID != nil
            ? 25 - 10
            : 25 + 5
    }

    /// The Settings pages drawn with the web's line heights (`settingsMacWebLineHeights`).
    private static let webLineHeightPages: Set<SettingsMacPage> = [.general, .profile, .feishu, .github, .accessTokens]

    /// The width the page is centred at.
    private var columnWidth: CGFloat {
        if model.selectedSection == .runners || nav.workspaceID != nil { return SettingsMacColumn.width }
        switch nav.page {
        case .routing, .sharedLinks, .accessTokens, .secrets: return SettingsMacColumn.wideWidth
        case .storage: return .infinity
        default: return SettingsMacColumn.width
        }
    }

    /// Every Settings page draws its own web-aligned view.
    @ViewBuilder private var page: some View {
        switch nav.page {
        case .general: SettingsMacGeneralPage()
        case .notifications: SettingsMacNotificationsPage()
        case .appearance: SettingsMacAppearancePage()
        case .storage: SettingsMacStoragePage()
        case .sandboxes: SettingsMacSandboxesPage()
        case .services: SettingsMacServicesPage(nav: nav)
        case .billing: SettingsMacBillingPage()
        case .profile: SettingsMacProfilePage()
        case .sharedLinks: SettingsMacSharedLinksPage()
        case .accessTokens: SettingsMacAccessTokensPage()
        case .secrets: SettingsMacSecretsPage().teamAdminOnly()
        case .feishu: SettingsMacFeishuPage()
        case .github: SettingsMacGithubPage()
        case .apiKeys: SettingsMacKeysPage().teamAdminOnly()
        case .pools: SettingsMacPoolsPage().teamAdminOnly()
        case .routing: SettingsMacRoutingPage().teamAdminOnly()
        case .thisMac: SettingsMacThisMacPage()
        case .machines: EmptyView()
        case .teamMembers: TeamSettingsPage(page: .members)
        case .teamVisibility: TeamSettingsPage(page: .visibility)
        case .teamPushing: TeamSettingsPage(page: .pushing)
        }
    }

    private func head(_ title: String, _ subtitle: String) -> some View {
        SettingsMacHead(title: title, subtitle: subtitle)
    }
}

/// A Settings page's head (web `SettingsHeader`): its title and the line under it, and the page's action at the end.
struct SettingsMacHead<Action: View>: View {
    static var innerPadding: CGFloat { SettingsMacColumn.inset }
    let title: String
    let subtitle: String
    @ViewBuilder var action: Action
    @Environment(\.settingsMacWebLineHeights) private var webLineHeights

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            // With the web's line heights: a 35 pt title line (22 px at 1.6), 6 pt, a 20.5 pt subtitle line.
            VStack(alignment: .leading, spacing: webLineHeights ? 6 : 4) {
                Text(title).font(.orbitSettingsTitle).foregroundStyle(OrbitTokens.Palette.text1)
                    .frame(minHeight: webLineHeights ? 35 : nil, alignment: .leading)
                    .accessibilityAddTraits(.isHeader)
                if !subtitle.isEmpty {
                    // The web's 13 px line at 1.6 (20.5 pt a line; 41 for two): the Mac's 16 pt line with 2.25 over
                    // and under it and 4.5 between lines (parity run 48770795377 read 21 a line as +1 under the head).
                    Text(subtitle).font(.orbitListSubtitle).foregroundStyle(OrbitTokens.Palette.text2)
                        .lineSpacing(webLineHeights ? 4.5 : 0)
                        .padding(.vertical, webLineHeights ? 2.25 : 0)
                        .frame(minHeight: webLineHeights ? 20 : nil, alignment: .leading)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            action
        }
        .padding(.horizontal, Self.innerPadding)
        // The line's 10 (with the web's line heights) or 16 over the title preserves the pre-bar head spacing.
        .padding(.top, webLineHeights ? 10 : 16).padding(.bottom, webLineHeights ? 12 : 6)
    }
}

extension SettingsMacHead where Action == EmptyView {
    init(title: String, subtitle: String) {
        self.init(title: title, subtitle: subtitle) { EmptyView() }
    }
}

/// In-column back bar for macOS Settings sub-pages (machine engine, machine name, and connected
/// This Mac controls). Lives inside the page column below the window bar so it stays visible in
/// fullscreen and never competes with the window bar title.
struct MacSettingsSubpageBackBar: View {
    let title: String
    let action: () -> Void

    var body: some View {
        HStack(spacing: 0) {
            Button(action: action) {
                HStack(spacing: 5) {
                    Image(systemName: "chevron.left")
                        .font(.orbitChevronFine.weight(.semibold))
                    Text(title)
                        .font(.orbitListSubtitle.weight(.medium))
                        .lineLimit(1)
                }
                .foregroundStyle(OrbitTokens.Palette.brand)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(OrbitTokens.Palette.brandTint, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, SettingsMacHead<EmptyView>.innerPadding)
        .padding(.top, 8)
        .padding(.bottom, 2)
    }
}

/// Settings → Storage (docs/mocks/drive-mac-android-files-native ③): Drive's Storage, and its Trash a step in.
private struct SettingsMacStoragePage: View {
    @Environment(AppModel.self) private var model
    @State private var inTrash = false

    var body: some View {
        if let drive = model.drive {
            if inTrash {
                DriveTrashPane(model: drive) { inTrash = false }
            } else {
                DriveStoragePane(model: drive) { inTrash = true }.centered()
            }
        }
    }
}

private extension View {
    func centered(_ width: CGFloat = SettingsMacColumn.width) -> some View {
        frame(maxWidth: width).frame(maxWidth: .infinity)
    }
}
#endif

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

    /// Handles bare `Esc` inside macOS Settings: clears a visible sidebar search first,
    /// then leaves Settings back to `back` (matching web's `SettingsLayout`).
    @discardableResult
    func handleEscape(sidebarVisible: Bool, leave: (AppSection) -> Void) -> Bool {
        if sidebarVisible, !search.isEmpty {
            search = ""
            return true
        }
        leave(back)
        return true
    }
}

/// The web's Settings sidebar (board docs/mocks/macos-web-alignment, Settings): it replaces the app's sidebar while
/// Settings, or one of its machines, is open. "Back to Orbit", the title, a search field, then Personal, Integrations
/// and Machines. Machines lists the overview (Needs you, Add a machine, API keys, Model tiers, the Mac's extras on
/// the old list page) and then each machine; a machine is a page inside Settings. Then Providers (API keys, Account
/// pools, Model routing) and Workspaces, one row per workspace, as the web's. Two web entries are not listed, because
/// OrbitKit has no calls for them: Integrations → Feishu, and Connect a provider (task 357IEEfGVGpReQ3DaE6ob).
struct SettingsMacSidebar: View {
    @Environment(AppModel.self) private var model
    @Environment(\.macSidebarCollapsed) private var isSidebarCollapsed
    let nav: SettingsMacNav
    var onToggleSidebar: () -> Void = { NotificationCenter.default.post(name: .orbitToggleMacSidebar, object: nil) }
    @State private var addingRunner = false

    var body: some View {
        @Bindable var nav = nav
        VStack(alignment: .leading, spacing: 0) {
            // Top 52pt chrome band (8pt top offset + 44pt row -> center_y = 30pt): aligns the sidebar
            // toggle to the same top-right edge as `SidebarBrandRow` and keeps "Back to Orbit" at y = 52pt.
            HStack(spacing: 0) {
                Spacer(minLength: 0)
                SidebarToggleButton(collapsed: isSidebarCollapsed, action: onToggleSidebar)
            }
            .padding(.leading, 16)
            .padding(.trailing, MacChromeLayout.sidebarTopBarTrailingInset)
            .frame(height: MacChromeLayout.panelHeaderHeight)
            .padding(.top, OrbitTokens.Space.panelGap)

            Button { model.selectedSection = nav.back } label: {
                Label("Back to Orbit", systemImage: "chevron.left")
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.text2)
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 20)
            Text("Settings")
                .font(.orbitHeader)
                .foregroundStyle(OrbitTokens.Palette.text1)
                .padding(.horizontal, 20).padding(.top, 14).padding(.bottom, 10)
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass").foregroundStyle(OrbitTokens.Palette.text3)
                TextField("Search settings", text: $nav.search)
                    .textFieldStyle(.plain)
                    .font(.orbitListSubtitle)
            }
            .padding(.horizontal, 10).padding(.vertical, 7)
            .background(OrbitTokens.Palette.fillMuted, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row))
            .padding(.horizontal, 12)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    // Storage only while the server has Drive on, and Sandboxes only while the server has them, as the web's nav leaves them out.
                    group("Personal", pages: [.general, .notifications, .appearance, .storage, .sandboxes, .profile, .sharedLinks,
                                              .accessTokens, .secrets, .updates].filter {
                        ($0 != .storage || model.drive?.shown == true)
                            && ($0 != .sandboxes || model.user?.sandboxesAvailable == true)
                    })
                    group("Integrations", pages: [.github])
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
        .task { await model.managedRunner?.refreshIfDue() }
        .task { await model.agents?.loadOwnKeys() }
        .task { await model.agents?.reloadPools() }
    }

    private var inSettings: Bool { model.selectedSection == .settings }

    private func matches(_ text: String) -> Bool {
        nav.search.isEmpty || text.localizedCaseInsensitiveContains(nav.search)
    }

    @ViewBuilder private func group(_ title: String, pages: [SettingsMacPage]) -> some View {
        let shown = pages.filter {
            matches($0.title)
                || ($0 == .general && (matches(LaunchAtLoginCopy.sectionTitle) || matches(LaunchAtLoginCopy.toggleTitle)))
        }
        if !shown.isEmpty {
            head(title)
            ForEach(shown) { item in
                row(icon: item.symbol, title: item.title, selected: inSettings && nav.workspaceID == nil && nav.page == item) {
                    nav.page = item
                    nav.workspaceID = nil
                    model.selectedSection = .settings
                }
            }
        }
    }

    @ViewBuilder private var machinesGroup: some View {
        let managedStatus = model.managedRunner?.status
        let managedID = model.managedRunner?.display == nil ? nil : managedStatus?.runnerId
        let runners = RunnerPageFormat.managedFirst(model.runners?.runners ?? [], managedRunnerID: managedID)
        let shown = runners.filter { matches(RunnerPageFormat.displayName($0, managedRunnerID: managedID)) }
        let cloud = shown.first.flatMap { RunnerPageFormat.isManaged($0, managedRunnerID: managedID) ? $0 : nil }
        let own = cloud == nil ? shown : Array(shown.dropFirst())
        let thisMacMatches = matches(SettingsMacPage.thisMac.title)
            || matches("proxy")
            || matches("local runner")
        if cloud != nil || thisMacMatches || !own.isEmpty {
            HStack {
                head("Machines")
                Spacer()
                Button { addingRunner = true } label: {
                    Image(systemName: "plus").foregroundStyle(OrbitTokens.Palette.text3)
                }
                .buttonStyle(.plain)
                .help("Add a machine")
                .padding(.trailing, 20).padding(.top, 14)
            }
            if let cloud {
                let managedRow = ManagedRunnerLogic.row(runnerID: cloud.id, status: managedStatus)
                let updateAvailable = managedRow != nil && ManagedRunnerUpdateLogic.showsDot(managedStatus)
                row(icon: "cloud", iconColor: OrbitTokens.Palette.brand,
                    title: RunnerPageFormat.displayName(cloud, managedRunnerID: managedID),
                    boldTitle: true,
                    selected: model.selectedSection == .runners && model.selectedRunnerID == cloud.id,
                    trailing: AnyView(cloudRowTrailing(cloud, managedRow: managedRow, updateAvailable: updateAvailable))) {
                    model.selectedRunnerID = cloud.id
                    model.selectedSection = .runners
                }
            }
            if thisMacMatches {
                let running = model.runnerControl?.status.running == true
                row(icon: SettingsMacPage.thisMac.symbol, title: SettingsMacPage.thisMac.title,
                    selected: inSettings && nav.workspaceID == nil && nav.page == .thisMac,
                    trailing: AnyView(
                        Circle()
                            .fill(running ? RunnerInk.green : OrbitTokens.Palette.text3.opacity(0.45))
                            .frame(width: 8, height: 8)
                    )) {
                    nav.page = .thisMac
                    nav.workspaceID = nil
                    model.selectedSection = .settings
                }
            }
            ForEach(own, id: \.id) { runner in
                row(icon: "desktopcomputer", title: RunnerPageFormat.displayName(runner, managedRunnerID: managedID),
                    selected: model.selectedSection == .runners && model.selectedRunnerID == runner.id,
                    trailing: AnyView(RunnerStatusDot(presence: RunnerPageFormat.presence(runner, now: Date()), size: 8))) {
                    model.selectedRunnerID = runner.id
                    model.selectedSection = .runners
                }
            }
        }
    }

    @ViewBuilder
    private func cloudRowTrailing(_ runner: Runner, managedRow: ManagedRunnerRow?, updateAvailable: Bool) -> some View {
        if let managedRow {
            if updateAvailable && managedRow.tone == .ready {
                HStack(spacing: 5) {
                    Circle()
                        .fill(OrbitTokens.Palette.brand)
                        .frame(width: 8, height: 8)
                    Text(RunnerPageCopy.MANAGED_UPDATE_ROW_LABEL)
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
        let shown = pages.filter { matches($0.0.title) }
        if !shown.isEmpty {
            head("Providers")
            ForEach(shown, id: \.0) { entry in
                row(icon: entry.0.symbol, title: entry.0.title,
                    selected: inSettings && nav.workspaceID == nil && nav.page == entry.0,
                    trailing: entry.1.flatMap { $0 > 0 ? AnyView(meta("\($0)")) : nil }) {
                    nav.page = entry.0
                    nav.workspaceID = nil
                    model.selectedSection = .settings
                }
            }
        }
    }

    /// Workspaces, as the web's: each one by name with its machine at the end, most recently used first.
    @ViewBuilder private var workspacesGroup: some View {
        let runners = model.runners?.runners ?? []
        let managedID = model.managedRunner?.display == nil ? nil : model.managedRunner?.status?.runnerId
        let all = model.agents?.items ?? []
        let shown = all.filter { matches($0.name) }
        if !shown.isEmpty {
            head("Workspaces")
            ForEach(shown) { workspace in
                let machine = workspace.runnerId.flatMap { id in runners.first { $0.id == id } }.map {
                    RunnerPageFormat.displayName($0, managedRunnerID: managedID)
                }
                row(icon: "folder", title: workspace.name, selected: inSettings && nav.workspaceID == workspace.id,
                    trailing: machine.map { AnyView(meta($0)) }) {
                    nav.workspaceID = workspace.id
                    model.selectedSection = .settings
                }
            }
        }
    }

    private func meta(_ text: String) -> some View {
        Text(text).font(.orbitShortcutHint).foregroundStyle(OrbitTokens.Palette.text3).lineLimit(1)
    }

    private func head(_ title: String) -> some View {
        Text(title)
            .font(.orbitSidebarGroup)
            .foregroundStyle(OrbitTokens.Palette.text2)
            .padding(.horizontal, 20).padding(.top, 14).padding(.bottom, 4)
    }

    private func row(icon: String, iconColor: Color? = nil, title: String, boldTitle: Bool = false,
                     selected: Bool, trailing: AnyView? = nil,
                     action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: OrbitTokens.Space.sidebarRowGap) {
                Image(systemName: icon)
                    .font(.orbitSidebarIcon)
                    .foregroundStyle(iconColor ?? (selected ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text1))
                    .frame(width: 18)
                Text(title)
                    .font(boldTitle ? .orbitSidebarLabel.weight(.semibold) : .orbitSidebarLabel)
                    .lineLimit(1)
                Spacer(minLength: 0)
                if let trailing { trailing }
            }
            .foregroundStyle(selected ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text1)
            .padding(.horizontal, OrbitTokens.Space.sidebarRowPadding)
            .frame(height: OrbitTokens.Sidebar.rowHeight)
            .background(selected ? OrbitTokens.Palette.brandTint : Color.clear,
                        in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, OrbitTokens.Space.sidebarInset)
    }
}

/// The panel's content while Settings or one of its machines is open: a page's title and sub line over its form,
/// 860 wide and centred as the web's settings pages are, or the machine's own page, or the machines overview.
struct SettingsMacContent: View {
    @Environment(AppModel.self) private var model
    @Environment(\.macSidebarCollapsed) private var macSidebarCollapsed
    @Environment(\.macWindowFullScreen) private var macWindowFullScreen
    let nav: SettingsMacNav
    @State private var panelWidth: CGFloat = 0

    var body: some View {
        Group {
            if model.selectedSection == .runners {
                if model.selectedRunnerID != nil {
                    RunnerDetailView()
                        .centered()
                } else {
                    VStack(alignment: .leading, spacing: 0) {
                        head(SettingsMacPage.machines.title, SettingsMacPage.machines.subtitle)
                        RunnersListView()
                    }
                    .centered()
                }
            } else if let id = nav.workspaceID {
                VStack(alignment: .leading, spacing: 0) {
                    if let workspace = model.agents?.agent(id) {
                        head(workspace.name, SettingsMacWorkspacePage.headline(workspace, runners: model.runners?.runners ?? []))
                    }
                    SettingsMacWorkspacePage(workspaceID: id)
                }
                .centered()
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    head(nav.page.title, nav.page.subtitle)
                    page
                }
                .centered()
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { panelWidth = $0 }
    }

    /// Every Settings page draws its own web-aligned view.
    @ViewBuilder private var page: some View {
        switch nav.page {
        case .general: SettingsMacGeneralPage()
        case .notifications: SettingsMacNotificationsPage()
        case .appearance: SettingsMacAppearancePage()
        case .storage: SettingsMacStoragePage()
        case .sandboxes: SettingsMacSandboxesPage()
        case .profile: SettingsMacProfilePage()
        case .sharedLinks: SettingsMacSharedLinksPage()
        case .accessTokens: SettingsMacAccessTokensPage()
        case .secrets: SettingsMacSecretsPage()
        case .updates: SettingsMacUpdatesPage()
        case .github: SettingsMacGithubPage()
        case .apiKeys: SettingsMacKeysPage()
        case .pools: SettingsMacPoolsPage()
        case .routing: ModelRoutingPage(showsDescription: false)
        case .thisMac: SettingsMacThisMacPage()
        case .machines: EmptyView()
        }
    }

    private func head(_ title: String, _ subtitle: String) -> some View {
        let innerPadding = OrbitTokens.Space.paneGutter + 16
        let extraLeading = MacChromeLayout.centeredRowExtraLeading(
            collapsed: macSidebarCollapsed,
            fullScreen: macWindowFullScreen,
            containerWidth: panelWidth,
            maxColumnWidth: 860,
            horizontalPadding: 0,
            innerLeading: innerPadding
        )
        return VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.orbitSettingsTitle)
                .foregroundStyle(OrbitTokens.Palette.text1)
                .padding(.leading, extraLeading)
            if !subtitle.isEmpty {
                Text(subtitle).font(.orbitListSubtitle).foregroundStyle(OrbitTokens.Palette.text2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, innerPadding)
        .padding(.top, 8).padding(.bottom, 6)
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
                DriveStoragePane(model: drive) { inTrash = true }
            }
        }
    }
}

private extension View {
    func centered() -> some View {
        frame(maxWidth: 860).frame(maxWidth: .infinity)
    }
}
#endif

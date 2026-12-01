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
}

/// The web's Settings sidebar (board docs/mocks/macos-web-alignment, Settings): it replaces the app's sidebar while
/// Settings, or one of its machines, is open. "Back to Orbit", the title, a search field, then Personal, Integrations
/// and Machines. Machines lists the overview (Needs you, Add a machine, API keys, Model tiers, the Mac's extras on
/// the old list page) and then each machine; a machine is a page inside Settings. Entries the web has and the Mac has
/// no page for yet are not listed (task 357IEEfGVGpReQ3DaE6ob).
struct SettingsMacSidebar: View {
    @Environment(AppModel.self) private var model
    let nav: SettingsMacNav
    @State private var addingRunner = false

    var body: some View {
        @Bindable var nav = nav
        VStack(alignment: .leading, spacing: 0) {
            Button { model.selectedSection = nav.back } label: {
                Label("Back to Orbit", systemImage: "chevron.left")
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.text2)
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 20).padding(.top, 48)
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
                    group("Personal", pages: [.general, .profile, .accessTokens, .updates])
                    group("Integrations", pages: [.github])
                    machinesGroup
                }
                .padding(.bottom, 12)
            }
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .background(OrbitTokens.Palette.canvas)
        .sheet(isPresented: $addingRunner) { AddRunnerSheet() }
        .task { await model.runners?.load() }
    }

    private var inSettings: Bool { model.selectedSection == .settings }

    private func matches(_ text: String) -> Bool {
        nav.search.isEmpty || text.localizedCaseInsensitiveContains(nav.search)
    }

    @ViewBuilder private func group(_ title: String, pages: [SettingsMacPage]) -> some View {
        let shown = pages.filter { matches($0.title) }
        if !shown.isEmpty {
            head(title)
            ForEach(shown) { item in
                row(icon: item.symbol, title: item.title, selected: inSettings && nav.page == item) {
                    nav.page = item
                    model.selectedSection = .settings
                }
            }
        }
    }

    @ViewBuilder private var machinesGroup: some View {
        let runners = model.runners?.runners ?? []
        let shown = runners.filter { matches(RunnerPageFormat.displayName($0)) }
        let overview = matches(SettingsMacPage.machines.title)
        if overview || !shown.isEmpty {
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
            if overview {
                row(icon: SettingsMacPage.machines.symbol, title: SettingsMacPage.machines.title,
                    selected: model.selectedSection == .runners && model.selectedRunnerID == nil) {
                    model.selectedRunnerID = nil
                    model.selectedSection = .runners
                }
            }
            ForEach(shown, id: \.id) { runner in
                row(icon: "desktopcomputer", title: RunnerPageFormat.displayName(runner),
                    selected: model.selectedSection == .runners && model.selectedRunnerID == runner.id,
                    trailing: AnyView(RunnerStatusDot(presence: RunnerPageFormat.presence(runner, now: Date()), size: 8))) {
                    model.selectedRunnerID = runner.id
                    model.selectedSection = .runners
                }
            }
        }
    }

    private func head(_ title: String) -> some View {
        Text(title)
            .font(.orbitSidebarGroup)
            .foregroundStyle(OrbitTokens.Palette.text2)
            .padding(.horizontal, 20).padding(.top, 14).padding(.bottom, 4)
    }

    private func row(icon: String, title: String, selected: Bool, trailing: AnyView? = nil,
                     action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: OrbitTokens.Space.sidebarRowGap) {
                Image(systemName: icon).font(.orbitSidebarIcon).frame(width: 18)
                Text(title).font(.orbitSidebarLabel).lineLimit(1)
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
    let nav: SettingsMacNav

    var body: some View {
        if model.selectedSection == .runners {
            if model.selectedRunnerID != nil {
                RunnerDetailView().centered()
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    head(SettingsMacPage.machines.title, SettingsMacPage.machines.subtitle)
                    RunnersListView()
                }
                .centered()
            }
        } else {
            VStack(alignment: .leading, spacing: 0) {
                head(nav.page.title, nav.page.subtitle)
                SettingsView(macPage: nav.page)
            }
            .centered()
        }
    }

    private func head(_ title: String, _ subtitle: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.orbitSettingsTitle).foregroundStyle(OrbitTokens.Palette.text1)
            Text(subtitle).font(.orbitListSubtitle).foregroundStyle(OrbitTokens.Palette.text2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, OrbitTokens.Space.paneGutter + 16)
        .padding(.top, 16).padding(.bottom, 6)
    }
}

private extension View {
    func centered() -> some View {
        frame(maxWidth: 860).frame(maxWidth: .infinity)
    }
}
#endif

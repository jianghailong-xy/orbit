#if os(iOS)
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import OrbitKit

// Settings on iOS: a sheet over whatever is on screen, in the ChatGPT-style shape the owner picked
// from the mockups — the account at the top, then grouped rows that each name a thing and where it
// stands, and every explanation one page in. What the list holds, in what order and with which
// words, is `SettingsHome` in OrbitKit, where it is tested; this file draws it. macOS uses the
// in-window `SettingsMacShell` instead.

extension View {
    /// Hosts Settings. The drawer's gear — on iPhone, and in the iPad's sidebar, which is the same
    /// drawer — opens this sheet instead of switching section (`AppModel.settingsPresented`), so
    /// closing it lands on the page it covered. Applied at the signed-in root, beside the ⌘K
    /// palette, so both shells share it.
    func settingsSheet(_ model: AppModel) -> some View {
        @Bindable var model = model
        return sheet(isPresented: $model.settingsPresented) { SettingsSheet().modifier(SettingsSheetSizing()) }
    }
}

/// On an iPad, Settings opens wide enough for its list beside the page (docs/mocks/ipad-settings-split):
/// the size `SettingsHome.sheetSize` gives the window, which a fitted sheet takes. A window without room
/// for two columns, and every phone, keeps the system's sheet.
private struct SettingsSheetSizing: ViewModifier {
    /// The window as the sheet last saw it; until then, the key window's.
    @State private var window: WindowRoom?

    func body(content: Content) -> some View {
        let room = window ?? WindowRoom.key
        sized(content, room)
            .background(WindowRoomReader { window = $0 })
    }

    @ViewBuilder
    private func sized(_ content: Content, _ room: WindowRoom) -> some View {
        if #available(iOS 18.0, *), UIDevice.current.userInterfaceIdiom == .pad, room.regular,
           let size = SettingsHome.sheetSize(windowWidth: Double(room.size.width), windowHeight: Double(room.size.height)) {
            content
                .frame(idealWidth: size.width, idealHeight: size.height)
                .presentationSizing(.fitted)
        } else {
            content
        }
    }
}

/// In the two-column sheet, the page the list has selected — the root of the page column's stack;
/// nil in the one-column list, where a row pushes its page instead.
private struct SettingsSelectionKey: EnvironmentKey {
    static let defaultValue: Binding<NavNode?>? = nil
}

private extension EnvironmentValues {
    var settingsSelection: Binding<NavNode?>? {
        get { self[SettingsSelectionKey.self] }
        set { self[SettingsSelectionKey.self] = newValue }
    }
}

/// Settings' own stack: the list at its root, and each page it opens as a frame of
/// `NavState.settingsPath` — the `SettingsPage`s; from the Machines group a machine's record and its
/// engine and name pages, and from Providers a pool's page. A form row pushes with its
/// `NavigationLink` value; a list row inside a page pushes through `AppModel.push`, which lands here
/// while the sheet is up.
///
/// Where the sheet has room (an iPad, docs/mocks/ipad-settings-split) the list stands beside the page
/// instead: the same stack, its first frame the page the list has selected and the rest what that page
/// pushed, drawn in a stack of the page column's own. Measured rather than read from the size class,
/// which says compact for any sheet on an iPad whatever its size.
struct SettingsSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @Environment(\.dismiss) private var dismiss
    @State private var width: CGFloat = 0

    var body: some View {
        ZStack {
            if UIDevice.current.userInterfaceIdiom == .pad, width >= SettingsHome.twoColumnsFrom {
                columns
            } else {
                stack
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        // A sheet is a presentation of its own: without this, picking Light or Dark here would only
        // show once the sheet closed.
        .preferredColorScheme(model.preferredColorScheme)
    }

    private var stack: some View {
        @Bindable var model = model
        return NavigationStack(path: $model.nav.settingsPath) {
            SettingsHomeView()
                .toolbar { closeButton }
                .navigationDestination(for: NavNode.self) { node in
                    destination(node)
                        .toolbar { closeButton }
                }
        }
    }

    /// The list, then the page it has selected with what that page pushed. The page column is never
    /// empty: Settings opens on General when nothing asked for another page.
    private var columns: some View {
        let shown = model.nav.settingsPath.first ?? .settingsPage(.general)
        let selection = Binding<NavNode?>(
            get: { shown },
            set: { if let node = $0 { model.nav.settingsPath = [node] } })
        let pushed = Binding<[NavNode]>(
            get: { Array(model.nav.settingsPath.dropFirst()) },
            set: { model.nav.settingsPath = [shown] + $0 })
        return HStack(spacing: 0) {
            NavigationStack {
                SettingsHomeView()
                    .environment(\.settingsSelection, selection)
            }
            .frame(width: SettingsHome.listColumnWidth)
            Divider().ignoresSafeArea()
            NavigationStack(path: pushed) {
                destination(shown)
                    .toolbar { closeButton }
                    .navigationDestination(for: NavNode.self) { node in
                        destination(node)
                            .toolbar { closeButton }
                    }
            }
        }
        // A page pushed while the list had selected nothing would become the selection itself.
        .onAppear(perform: selectGeneral)
        .onChange(of: model.nav.settingsPath.isEmpty) { selectGeneral() }
    }

    private func selectGeneral() {
        if model.nav.settingsPath.isEmpty { model.nav.settingsPath = [.settingsPage(.general)] }
    }

    /// The view a frame of Settings' stack names.
    private func destination(_ node: NavNode) -> some View {
        Group {
            switch node {
            case .runnerDetail(let runnerID): RunnerDetailView(runnerID: runnerID).teamMachinePage()
            case .runnerEngine(let runnerID, let engine): RunnerEnginePage(runnerID: runnerID, engine: engine).teamMachinePage()
            case .runnerName(let runnerID):   RunnerNamePage(runnerID: runnerID).teamAdminOnly()
            // Inline, as the list is: a page pushed from the list inherits that, but
            // one the sheet opens directly on (the composer's translation tag opens
            // Sessions) would otherwise get a large title drawn over its first row.
            case .settingsPage(let page):     SettingsPageView(page: page).navigationBarTitleDisplayMode(.inline)
            case .accountPool(let poolID):    AccountPoolSettingsPage(poolID: poolID).teamAdminOnly()
            case .sharedPool(let poolID):     SharedPoolSettingsPage(poolID: poolID).teamMembersOnly()
            case .providerDetail(let providerID): ProviderDetailSettingsPage(providerID: providerID).teamAdminOnly()
            // Storage's Drive card, then that page's Trash row, pushed through `AppModel.push`.
            case .driveSpace:                 DriveSpacePage().navigationBarTitleDisplayMode(.inline)
            case .driveTrash:                 DriveTrashPage().navigationBarTitleDisplayMode(.inline)
            case .workspaceSettings(let workspaceID, let opensAddMachine):
                SettingsWorkspacePage(workspaceID: workspaceID, opensAddMachine: opensAddMachine)
                    .teamAdminOnly()
                    .navigationBarTitleDisplayMode(.inline)
            default:                          EmptyView()
            }
        }
    }

    private var closeButton: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            // Use the sheet's dismiss action at every depth, rather than popping a page.
            Button { dismiss() } label: { Image(systemName: "xmark") }
                .accessibilityLabel(l10n.t(OrbitL10n.Common.close))
        }
    }
}

/// The page a `SettingsPage` frame names.
private struct SettingsPageView: View {
    let page: SettingsPage

    var body: some View {
        switch page {
        case .general:        SessionSettingsPage()
        case .notifications:  NotificationSettingsPage()
        case .appearance:     AppearanceSettingsPage()
        // Drive's Storage: one card, which opens the Drive's page with Trash on it.
        case .storage:        DriveStoragePage()
        case .sandboxes:      SandboxesSettingsPage()
        case .profile:        ProfileSettingsPage()
        case .github:         GithubSettingsPage()
        case .sharedLinks:    SharedLinksSettingsPage()
        case .accessTokens:   AccessTokensSettingsPage()
        // The Machines & models page's pools half, as the web's Settings nav has Providers; the machines
        // are the list's own Machines group.
        case .providers:      RunnersListView(rowNavigation: .push, part: .providers).teamAdminOnly()
        case .changePassword: ChangePasswordPage()
        case .modelRouting:   ModelRoutingPage().teamAdminOnly()
        case .teamMembers:    TeamSettingsPage(page: .members).navigationTitle(page.title)
        case .teamVisibility: TeamSettingsPage(page: .visibility).navigationTitle(page.title)
        case .teamPushing:    TeamSettingsPage(page: .pushing).navigationTitle(page.title)
        }
    }
}

// MARK: - The list

/// Settings' root: the account, then `SettingsHome`'s groups, then Sign out.
struct SettingsHomeView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @Environment(\.scenePhase) private var scenePhase
    /// Set in the two-column sheet, where the list stands beside the page it has selected.
    @Environment(\.settingsSelection) private var selection

    /// This device's own answer to "may Orbit alert you" — nil until asked.
    @State private var alertsAllowed: Bool?
    @State private var confirmingSignOut = false
    /// Delete Account: asked first, then the request under way, then why it failed if it did.
    @State private var confirmingDelete = false
    @State private var deletingAccount = false
    @State private var deleteFailure: String?
    /// The avatar and name are the page's title while they are on screen; the bar names the page
    /// once they have scrolled under it.
    @State private var headerScrolledAway = false
    /// The edit-profile card, which the avatar and name open.
    @State private var editingProfile = false

    var body: some View {
        Form {
            if selection == nil { header } else { accountRow }
            if alertsAllowed == false { alertsOffCard }
            ForEach(SettingsHome.Group.allCases, id: \.self) { group in
                if group == .machines {
                    SettingsMachinesSection()
                } else if group == .workspaces {
                    SettingsWorkspacesSection()
                } else {
                    // Storage only while Drive is on; Sandboxes only while the server offers them, as on the web.
                    let shownRows = SettingsHome.rows(group).filter { row in
                        if row == .storage { return model.drive?.shown == true }
                        if row == .sandboxes { return model.user?.sandboxesAvailable == true }
                        if group == .team { return model.accounts.team != nil }
                        return true
                    }
                    if !shownRows.isEmpty {
                        Section {
                            ForEach(shownRows, id: \.self) { row in
                                self.row(row)
                            }
                            // In a team the drawer's account switcher has it.
                            if group == .personal, model.accounts.all.count == 1 { createTeamRow }
                        } header: {
                            if let team = model.accounts.team, group == .team || group == .personal {
                                SettingsHeader(group == .team ? team.name : "You")
                            } else if let header = SettingsHome.header(group, l10n: l10n) { SettingsHeader(header) }
                        }
                    }
                }
            }
            signOutSection
            deleteAccountSection
        }
        .settingsAnchorScroll()
        .navigationTitle(l10n.t(OrbitL10n.Settings.title))
        // Beside the page the list has no header to stand in for its title, so it says it large.
        .navigationBarTitleDisplayMode(selection == nil ? .inline : .large)
        .toolbar {
            if selection == nil {
                ToolbarItem(placement: .principal) {
                    Text(l10n.t(OrbitL10n.Settings.title)).font(.headline).opacity(headerScrolledAway ? 1 : 0)
                }
            }
        }
        // Signing out asks first, in the shape the width calls for (see `ConfirmationStyle`): an alert
        // on a phone, the anchored panel on a tablet.
        .orbitConfirmation(l10n.t(OrbitL10n.Settings.signOutTitle), isPresented: $confirmingSignOut) {
            Button(l10n.t(OrbitL10n.Auth.signOut), role: .destructive) { model.logout() }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        }
        // Deleting the account (App Store Review Guideline 5.1.1(v)) says what it does before it is done.
        .orbitConfirmation(l10n.t(OrbitL10n.Settings.deleteAccountTitle), isPresented: $confirmingDelete) {
            Button(l10n.t(OrbitL10n.Settings.deleteAccount), role: .destructive) { deleteAccount() }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: {
            Text(l10n.t(OrbitL10n.Settings.deleteAccountMessage))
        }
        .alert(l10n.t(OrbitL10n.Settings.deleteAccountFailed), isPresented: Binding(
            get: { deleteFailure != nil }, set: { if !$0 { deleteFailure = nil } })) {
            Button(l10n.t(OrbitL10n.Common.ok), role: .cancel) {}
        } message: {
            Text(deleteFailure ?? "")
        }
        .sheet(isPresented: $editingProfile) {
            ProfileEditSheet(name: model.user?.name ?? "")
        }
        // Each row's value is its own read, so they are asked for side by side. The Machines group's count
        // and Providers' value are what Needs you holds: the machines, and the pools — a Codex one of the
        // account's own with its people and keys, which say whether it can run.
        .task { alertsAllowed = await model.notifications.alertsAllowed() }
        .task { await model.runners?.load() }
        .task { if model.agents?.items.isEmpty == true { await model.agents?.load() } }
        .task { await model.agents?.reloadPools() }
        .task { await model.agents?.loadOwnKeys() }
        .task { await model.sharedPools?.load() }
        .task { await model.drive?.loadUsage() }
        .task(id: model.user?.sandboxesAvailable) {
            if model.user?.sandboxesAvailable == true { await model.sandboxes?.load() }
        }
        .task(id: MachinesAndModelsLists.codexPoolIDs(model)) {
            for id in MachinesAndModelsLists.codexPoolIDs(model) { await model.sharedPools?.loadAccess(id) }
        }
        .task { await model.sharedLinks?.load() }
        .task { await model.accessTokens?.load() }
        .task { await model.loadGithub() }
        // Back from the system's Settings, where the card sends you: say what it is now.
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active else { return }
            Task { alertsAllowed = await model.notifications.alertsAllowed() }
        }
    }

    private var displayName: String {
        if let name = model.user?.name, !name.isEmpty { return name }
        return model.user?.email ?? ""
    }

    /// The account, as ChatGPT's sheet opens: the avatar with a pencil on it and the name under it,
    /// both one button that opens the edit-profile card.
    private var header: some View {
        Section {
            Button { editingProfile = true } label: {
                VStack(spacing: 8) {
                    AccountAvatar(name: displayName, diameter: 72, font: .largeTitle.weight(.medium))
                        .overlay(alignment: .bottomTrailing) { EditBadge() }
                    Text(displayName)
                        .font(.headline)
                        .foregroundStyle(Color.primary)
                        .lineLimit(1)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(l10n.t(OrbitL10n.Settings.pageEditProfile))
            .accessibilityValue(displayName)
            .frame(maxWidth: .infinity)
            .onGeometryChange(for: Bool.self) { proxy in
                proxy.frame(in: .scrollView).maxY < 0
            } action: { away in
                headerScrolledAway = away
            }
        }
        .listRowBackground(Color.clear)
    }

    /// The account beside the page (docs/mocks/ipad-settings-split ①): one row, the avatar by the name,
    /// opening the same edit-profile card, so the settings start where the list does.
    private var accountRow: some View {
        Section {
            Button { editingProfile = true } label: {
                HStack(spacing: 12) {
                    AccountAvatar(name: displayName, diameter: 44, font: .title3.weight(.medium))
                    VStack(alignment: .leading, spacing: 1) {
                        Text(displayName)
                            .font(.headline)
                            .foregroundStyle(Color.primary)
                            .lineLimit(1)
                        Text(l10n.t(OrbitL10n.Settings.pageEditProfile))
                            .font(.orbitListSubtitle)
                            .foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(l10n.t(OrbitL10n.Settings.pageEditProfile))
            .accessibilityValue(displayName)
        }
    }

    /// While this device won't show Orbit's alerts at all — the slot ChatGPT gives its upgrade card.
    private var alertsOffCard: some View {
        Section {
            HStack(spacing: 14) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(l10n.t(OrbitL10n.Settings.notificationsOffTitle)).font(.headline)
                    Text(l10n.t(OrbitL10n.Settings.notificationsOffDetail))
                        .font(.orbitListSubtitle)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 8)
                Button(l10n.t(OrbitL10n.Settings.turnOn)) {
                    Task { alertsAllowed = await turnOnAlerts(model, now: alertsAllowed) }
                }
                .buttonStyle(.borderedProminent)
                .buttonBorderShape(.capsule)
            }
            .padding(.vertical, 4)
        }
    }

    private var createTeamRow: some View {
        Button { model.open(.create) } label: {
            Label(l10n.t(OrbitL10n.Settings.teamCreateTitle), systemImage: "person.2")
                .foregroundStyle(Color.primary)
        }
        .accessibilityIdentifier("create-team")
    }

    @ViewBuilder private func row(_ row: SettingsHome.Row) -> some View {
        let label = SettingsRowLabel(row)
        switch row {
        case .providers:
            SettingsLink(NavNode.settingsPage(.providers)) {
                LabeledContent {
                    if let value = providersValue {
                        // What needs a person is said in amber, as the mock's row says it.
                        Text(value.text)
                            .foregroundStyle(value.needsYou ? RunnerInk.amber : Color.secondary)
                    }
                } label: { label }
            }
        case .sandboxes:
            SettingsLink(NavNode.settingsPage(.sandboxes)) {
                LabeledContent {
                    if let value = sandboxesValue {
                        Text(value.text)
                            .foregroundStyle(value.active ? RunnerInk.green : Color.secondary)
                    }
                } label: { label }
            }
        case .general, .notifications, .appearance, .storage, .profile, .sharedLinks, .accessTokens, .github,
             .teamMembers, .teamVisibility, .teamPushing:
            if let page = SettingsHome.page(row) {
                SettingsLink(NavNode.settingsPage(page)) {
                    LabeledContent { if let value = value(of: row) { Text(value) } } label: { label }
                }
            }
        }
    }

    /// How many pools the Providers page's Needs you holds, once every list has answered; nothing else.
    private var providersValue: (text: String, needsYou: Bool)? {
        let lists = MachinesAndModelsLists(model)
        guard lists.settled,
              let text = SettingsHome.needsYouValue(lists.attention.filter { !$0.isMachine }.count, l10n: l10n) else { return nil }
        return (text, true)
    }

    /// Settings → Sandboxes row value: "Off" when disabled, active running/queued count in green, else nil.
    private var sandboxesValue: (text: String, active: Bool)? {
        AccountSandboxes.homeRowValue(enabled: model.user?.preferences?.sandboxesOn ?? true,
                                      rows: model.sandboxes?.loadedSandboxes)
    }

    private func value(of row: SettingsHome.Row) -> String? {
        switch row {
        case .notifications:
            return SettingsHome.notificationsValue(allowed: alertsAllowed, l10n: l10n)
        case .sharedLinks:
            return model.sharedLinks?.activeCount.map { SettingsHome.sharedLinksValue(active: $0, l10n: l10n) }
        case .accessTokens:
            return model.accessTokens?.activeCount.map { SettingsHome.accessTokensValue(active: $0, l10n: l10n) }
        case .github:
            return SettingsHome.githubValue(model.github)
        case .storage:
            return model.drive?.usage.map { DriveLogic.storageSize($0.totalBytes) }
        default:
            return nil
        }
    }

    /// Delete Account, last and apart from Sign out: the account and everything in it, for good.
    private var deleteAccountSection: some View {
        Section {
            Button(role: .destructive) { confirmingDelete = true } label: {
                Label {
                    Text(deletingAccount ? l10n.t(OrbitL10n.Settings.deletingAccount) : l10n.t(OrbitL10n.Settings.deleteAccount))
                } icon: {
                    if deletingAccount {
                        ProgressView()
                    } else {
                        Image(systemName: "person.crop.circle.badge.xmark").foregroundStyle(Color.red)
                    }
                }
            }
            .disabled(deletingAccount)
        }
    }

    private func deleteAccount() {
        deletingAccount = true
        Task {
            let failure = await model.deleteAccount()
            deletingAccount = false
            deleteFailure = failure
        }
    }

    private var signOutSection: some View {
        Section {
            // The glyph in the word's red, as ChatGPT's Log out: the role colours only the word, and a
            // form row's icon would otherwise take the accent.
            Button(role: .destructive) { confirmingSignOut = true } label: {
                Label {
                    Text(l10n.t(OrbitL10n.Auth.signOut))
                } icon: {
                    Image(systemName: "rectangle.portrait.and.arrow.right").foregroundStyle(Color.red)
                }
            }
        }
    }
}

/// The pencil on the header's avatar, where ChatGPT puts it: a grey disc rimmed in the page's own
/// colour, so it reads as set into the avatar's corner.
private struct EditBadge: View {
    var body: some View {
        Image(systemName: "pencil")
            .font(.orbitLabel.weight(.semibold))
            .foregroundStyle(Color.primary)
            .frame(width: 30, height: 30)
            .background(Color(uiColor: .systemGray5), in: Circle())
            .overlay(Circle().strokeBorder(Color(uiColor: .systemGroupedBackground), lineWidth: 2))
    }
}

/// Settings' Machines group (owner, 2026-11-25): every machine, in the Machines & models page's order
/// and drawn as its rows are, each opening its own record on Settings' stack — one tap from the list,
/// where a Machines row and its page made it two — then Add machine. The header says what the old
/// row did: how many of the machines' lines need a person, or with none how many are online. The
/// managed runner's setup card leads the group while the server offers it, as it leads the page.
private struct SettingsMachinesSection: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @State private var addingRunner = false

    var body: some View {
        let runners = model.runners
        let status = model.managedRunner?.status
        let managedID = model.managedRunner?.display == nil ? nil : status?.runnerId
        let onboarding = runners?.loadState.hasLoaded == true && TeamMachines.shared(runners?.runners ?? []) == nil
            ? ManagedRunnerLogic.onboarding(model.managedRunner?.display, runnerCount: runners?.runners.count ?? 0,
                                            status: status, teamRole: model.accounts.team?.role)
            : nil
        Section {
            if let onboarding {
                ManagedRunnerBanner(display: onboarding, runnerID: status?.runnerId,
                                    confirmsSetup: ManagedRunnerLogic.confirmsSetup(
                                        runnerCount: runners?.runners.count ?? 0,
                                        workspaceCount: model.agents?.items.count ?? 0)) { id in
                    Task { await model.runners?.load() }
                    model.push(.runnerDetail(runnerID: id))
                }
            }
            if let seatsTaken = TeamMachines.seatsTaken(status, role: model.accounts.team?.role) {
                TeamSeatsTakenNote(text: seatsTaken)
            }
            ForEach(RunnerPageFormat.managedFirst(runners?.runners ?? [], managedRunnerID: managedID)) { r in
                let status = model.managedRunner?.status(for: r.id)
                let managed = ManagedRunnerLogic.row(runnerID: r.id, status: status, l10n: l10n)
                SettingsLink(NavNode.runnerDetail(runnerID: r.id)) {
                    RunnerRow(runner: r, workspaces: runners?.agents(forRunner: r.id) ?? [],
                              latestVersion: runners?.latestVersion, managed: managed,
                              isManaged: RunnerPageFormat.isManaged(r, managedRunnerID: managedID),
                              updateAvailable: managed != nil && ManagedRunnerUpdateLogic.showsDot(status))
                }
                if r.teamShared == true, model.teamMachineNeedsKey { TeamMachineAddKeyRow() }
            }
            if model.offersOwnMachine {
                TeamMachineSetUpRow { id in
                    Task { await model.runners?.load() }
                    model.push(.runnerDetail(runnerID: id))
                }
            }
            if model.accounts.manages {
                Button { addingRunner = true } label: {
                    Label(MachinesAndModels.addMachine(l10n), systemImage: "plus")
                }
                .sheet(isPresented: $addingRunner) { AddRunnerSheet() }
            }
        } header: {
            HStack(alignment: .firstTextBaseline) {
                SettingsHeader(MachinesAndModels.machines(l10n))
                Spacer(minLength: 8)
                if let value = machinesValue {
                    // What needs a person is said in amber, as the old row said it.
                    Text(value.text)
                        .font(.subheadline)
                        .foregroundStyle(value.needsYou ? RunnerInk.amber : Color.secondary)
                        .textCase(nil)
                }
            }
        }
    }

    /// Only an answer the server gave — never the empty list a model starts with: how many of the
    /// machines' lines the page's Needs you holds, or with none how many machines are online.
    private var machinesValue: (text: String, needsYou: Bool)? {
        guard let runners = model.runners, runners.loadState.hasLoaded else { return nil }
        // A machine's own lines; a pool's lines are Providers'.
        let lists = MachinesAndModelsLists(model)
        let needsYou = lists.attention(l10n: l10n).filter(\.isMachine).count
        return (SettingsHome.machinesAndModelsValue(needsYou: needsYou, runners: runners.runners, l10n: l10n), needsYou > 0)
    }
}

/// Settings' Workspaces group (docs/mocks/mobile-workspace-settings): every workspace, most recently
/// used first with no fold, each opening its own Settings page on Settings' stack (or selecting in
/// the iPad two-column sheet), followed by New workspace when at least one machine exists.
private struct SettingsWorkspacesSection: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n

    var body: some View {
        let runners = model.runners?.runners ?? []
        let managedID = model.managedRunner?.display == nil ? nil : model.managedRunner?.status?.runnerId
        let workspaces = SettingsHome.workspacesByRecentUse(model.agents?.items ?? [])
        let newWorkspaceMachines = model.accounts.manages ? model.agents?.newWorkspaceMachines ?? [] : []
        if !workspaces.isEmpty || !newWorkspaceMachines.isEmpty {
            Section {
                ForEach(workspaces) { workspace in
                    let machine = SettingsHome.workspaceMachineLabel(workspace, runners: runners, managedRunnerID: managedID, l10n: l10n)
                    SettingsLink(NavNode.workspaceSettings(workspaceID: workspace.id)) {
                        LabeledContent {
                            if let machine { Text(machine) }
                        } label: {
                            Label {
                                Text(workspace.name)
                                    .foregroundStyle(Color.primary)
                                    .lineLimit(1)
                            } icon: {
                                Image(systemName: "folder")
                                    .foregroundStyle(Color.primary)
                            }
                        }
                    }
                }
                if let initial = newWorkspaceMachines.first {
                    Button { model.openNewWorkspace(initial.id) } label: {
                        Label(l10n.t(OrbitL10n.Settings.newWorkspace), systemImage: "plus")
                    }
                }
            } header: {
                if let header = SettingsHome.header(.workspaces, l10n: l10n) { SettingsHeader(header) }
            }
        }
    }
}

/// One workspace's Settings page inside `SettingsSheet` (docs/mocks/mobile-workspace-settings): reuses
/// `AgentFormContent` in Settings mode (immediate per-control save, subtitle + "Open workspace ›",
/// no Cancel/Done bar collision), and pops/switches cleanly if deleted.
private struct SettingsWorkspacePage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.settingsSelection) private var selection
    let workspaceID: String
    var opensAddMachine = false

    var body: some View {
        if let agents = model.agents, let agent = agents.agent(workspaceID) {
            let runners = model.runners?.runners ?? []
            let managedID = model.managedRunner?.display == nil ? nil : model.managedRunner?.status?.runnerId
            let subtitle = SettingsHome.workspaceSubtitle(agent, runners: runners, managedRunnerID: managedID)
            AgentFormContent(
                agents: agents,
                agent: agent,
                opensAddMachine: opensAddMachine,
                inSettings: true,
                subtitle: subtitle,
                onOpenWorkspace: {
                    model.settingsPresented = false
                    model.openAgent(agent.id)
                },
                onDeleted: {
                    model.nav.settingsPath = SettingsHome.pathAfterDeletingWorkspace(
                        agent.id, remaining: agents.items, twoColumns: selection != nil)
                })
                .id(workspaceID)
                .navigationTitle(agent.name)
        } else {
            ContentUnavailableView(
                "Workspace not found",
                systemImage: "folder",
                description: Text("This workspace doesn't exist, or isn't yours."))
                .navigationTitle("Workspace")
        }
    }
}

/// A list row that opens `node`. In the one-column list it is the link that pushes the page, with the
/// platform's arrow; beside the page (docs/mocks/ipad-settings-split ②) it selects the page instead,
/// and is filled in the accent colour while that page is the one shown, its words light on the fill.
private struct SettingsLink<Content: View>: View {
    @Environment(\.settingsSelection) private var selection
    @Environment(\.colorScheme) private var colorScheme
    let node: NavNode
    let content: Content

    init(_ node: NavNode, @ViewBuilder content: () -> Content) {
        self.node = node
        self.content = content()
    }

    var body: some View {
        if let selection {
            let selected = Self.matches(selection.wrappedValue, node)
            Button { selection.wrappedValue = node } label: {
                content
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                    .environment(\.colorScheme, selected ? .dark : colorScheme)
            }
            .buttonStyle(.plain)
            .listRowBackground(selected ? Color.accentColor : nil)
            .accessibilityAddTraits(selected ? .isSelected : [])
        } else {
            NavigationLink(value: node) { content }
        }
    }

    private static func matches(_ selected: NavNode?, _ node: NavNode) -> Bool {
        if selected == node { return true }
        if case .workspaceSettings(let a, _) = selected, case .workspaceSettings(let b, _) = node { return a == b }
        return false
    }
}

/// A row's glyph and name, both in the label colour: a form row's icon would otherwise take the
/// accent, and inside a button's label even `.primary` resolves to it.
private struct SettingsRowLabel: View {
    @Environment(\.l10n) private var l10n
    let row: SettingsHome.Row

    init(_ row: SettingsHome.Row) { self.row = row }

    var body: some View {
        Label {
            Text(SettingsHome.title(row, l10n: l10n)).foregroundStyle(Color.primary)
        } icon: {
            Image(systemName: SettingsHome.systemImage(row)).foregroundStyle(Color.primary)
        }
    }
}

/// A group's heading: title case in the secondary colour, as the list's own groups read.
struct SettingsHeader: View {
    let text: String

    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text)
            .font(.headline)
            .foregroundStyle(.secondary)
            .textCase(nil)
    }
}

/// Ask for alerts when this device has never been asked; once refused, only the system's Settings
/// can change it, so that is where the press goes. Answers the state to show now.
@MainActor
private func turnOnAlerts(_ model: AppModel, now: Bool?) async -> Bool? {
    if now == nil {
        let allowed = await model.notifications.askForAlerts()
        if allowed { model.enablePush() }
        return allowed
    }
    if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
        _ = await UIApplication.shared.open(url)
    }
    return now
}

// MARK: - Edit profile

/// The card the header opens — ChatGPT's edit-profile card, with what an Orbit account has: the
/// photo and the name, the avatar following the field while there is no photo. The photo is changed
/// from the avatar's menu, as ChatGPT's is: the library, the camera or Files, each through the round
/// crop screen (`AvatarCropView`) — or removed.
/// Nothing is written until Save, which writes the photo and then the name (`ProfileEdit.steps`);
/// Cancel or a swipe down leaves the account as it was. A save that fails keeps the card up and says
/// why where the caption was — and what had already landed stays landed.
private struct ProfileEditSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @Environment(\.dismiss) private var dismiss

    @State private var draft: String
    @State private var photo: ProfileEdit.Photo = .unchanged
    /// The chosen photo, decoded once for the card to show until Save.
    @State private var chosenImage: PlatformImage?
    @State private var showingLibrary = false
    @State private var choosingFile = false
    /// The camera, or a new photo on its way through the crop screen.
    @State private var photoFlow: PhotoFlow?
    @State private var saving = false
    @State private var failure: String?
    /// The card is as tall as what it holds, as ChatGPT's is — this is that height as last measured.
    @State private var height: CGFloat = 440

    init(name: String) {
        _draft = State(initialValue: name)
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                Menu {
                    Button { showingLibrary = true } label: {
                        Label(l10n.t(OrbitL10n.Settings.photoLibrary), systemImage: "photo.on.rectangle")
                    }
                    if UIImagePickerController.isSourceTypeAvailable(.camera) {
                        Button { photoFlow = .camera } label: {
                            Label(l10n.t(OrbitL10n.Settings.takePhoto), systemImage: "camera")
                        }
                    }
                    Button { choosingFile = true } label: {
                        Label(l10n.t(OrbitL10n.Settings.chooseFile), systemImage: "folder")
                    }
                    if showsPhoto {
                        Button(role: .destructive) {
                            photo = .removed
                            chosenImage = nil
                        } label: {
                            Label(l10n.t(OrbitL10n.Settings.removePhoto), systemImage: "trash")
                        }
                    }
                } label: {
                    avatar.overlay(alignment: .bottomTrailing) { CameraBadge() }
                }
                .disabled(saving)
                .accessibilityLabel(l10n.t(OrbitL10n.Settings.choosePhoto))
                .padding(.top, 28)
                .orbitPhotoPicker(isPresented: $showingLibrary) { items in
                    Task {
                        guard let data = try? await items.first?.data(),
                              let image = UIImage(data: data) else { return }
                        photoFlow = .crop(image)
                    }
                }
                .fileImporter(isPresented: $choosingFile, allowedContentTypes: [.image]) { result in
                    guard case .success(let url) = result else { return }
                    let scoped = url.startAccessingSecurityScopedResource()
                    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                    guard let data = try? Data(contentsOf: url), let image = UIImage(data: data) else {
                        failure = SettingsCopy.photoNotSaved(l10n.t(OrbitL10n.Settings.photoUnreadable), l10n: l10n)
                        return
                    }
                    photoFlow = .crop(image)
                }

                VStack(alignment: .leading, spacing: 8) {
                    Text(l10n.t(OrbitL10n.Settings.name))
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 16)
                    TextField(l10n.t(OrbitL10n.Settings.namePlaceholder), text: $draft)
                        .font(.orbitControl)
                        .textContentType(.name)
                        .textInputAutocapitalization(.words)
                        .submitLabel(.done)
                        .onSubmit(save)
                        .disabled(saving)
                        .accessibilityLabel(l10n.t(OrbitL10n.Settings.name))
                        .padding(.horizontal, 16)
                        .frame(minHeight: 50)
                        .overlay(Capsule().strokeBorder(Color(uiColor: .separator), lineWidth: 1))
                    Text(failure ?? l10n.t(OrbitL10n.Settings.nameCaption))
                        .font(.orbitLabel)
                        .foregroundStyle(failure == nil ? Color.secondary : Color.red)
                        .padding(.horizontal, 16)
                        .padding(.top, 2)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 24)

                Button(action: save) {
                    Text(l10n.t(OrbitL10n.Settings.saveProfile))
                        .fontWeight(.semibold)
                        .opacity(saving ? 0 : 1)
                        .overlay { if saving { ProgressView().tint(.white) } }
                        .padding(.horizontal, 12)
                }
                .buttonStyle(.borderedProminent)
                .buttonBorderShape(.capsule)
                .controlSize(.large)
                .disabled(!ProfileEdit.canSave(draft, saved: model.user?.name, photo: photo))
                .padding(.top, 28)

                Button(l10n.t(OrbitL10n.Common.cancel)) { dismiss() }
                    .padding(.vertical, 12)
                    .padding(.top, 4)
            }
            .padding(.horizontal, 24)
            .padding(.bottom, 12)
            .onGeometryChange(for: CGFloat.self) { proxy in
                proxy.size.height
            } action: { measured in
                height = measured
            }
        }
        .scrollBounceBehavior(.basedOnSize)
        .presentationDetents([.height(height)])
        .interactiveDismissDisabled(saving)
        .onChange(of: draft) { _, _ in failure = nil }
        .onChange(of: photo) { _, _ in failure = nil }
        .fullScreenCover(item: $photoFlow) { flow in
            switch flow {
            case .camera:
                CameraPicker { taken in photoFlow = taken.map(PhotoFlow.crop) }
                    .ignoresSafeArea()
            case .crop(let image):
                AvatarCropView(image: image, cancel: { photoFlow = nil }) { jpeg in
                    photo = .replaced(jpeg)
                    chosenImage = PlatformImage(data: jpeg)
                    photoFlow = nil
                }
            }
        }
        // A presentation of its own, like the Settings sheet under it.
        .preferredColorScheme(model.preferredColorScheme)
    }

    /// The avatar as it will be after Save: the chosen photo, none, or the account's own.
    @ViewBuilder private var avatar: some View {
        switch photo {
        case .replaced:
            if let chosenImage { AvatarPhoto(image: chosenImage, diameter: 96) } else { monogram }
        case .removed:
            monogram
        case .unchanged:
            if let saved = model.avatarImage { AvatarPhoto(image: saved, diameter: 96) } else { monogram }
        }
    }

    private var monogram: some View {
        AvatarMonogram(name: draft, diameter: 96, font: .orbitHeroGlyph.weight(.medium))
    }

    /// Whether there is a photo to remove — the chosen one, or the account's.
    private var showsPhoto: Bool {
        switch photo {
        case .replaced: return true
        case .removed: return false
        case .unchanged: return model.user?.avatarUpdatedAt != nil
        }
    }

    private func save() {
        let steps = ProfileEdit.steps(draft, saved: model.user?.name, photo: photo)
        guard !saving, !steps.isEmpty else { return }
        saving = true
        Task {
            for step in steps {
                // A photo that landed is the account's now, so a second Save does not send it again.
                let failed: String?
                switch step {
                case .setPhoto(let jpeg):
                    failed = await model.saveAvatar(jpeg)
                    if failed == nil { photo = .unchanged }
                case .removePhoto:
                    failed = await model.removeAvatar()
                    if failed == nil { photo = .unchanged }
                case .rename(let name):
                    failed = await model.saveName(name)
                }
                if let failed {
                    failure = failed
                    saving = false
                    return
                }
            }
            saving = false
            dismiss()
        }
    }
}

/// The camera on the card's avatar, where ChatGPT puts it: a white disc that opens the photo's
/// actions.
private struct CameraBadge: View {
    var body: some View {
        Image(systemName: "camera")
            .font(.orbitLabel.weight(.semibold))
            .foregroundStyle(Color.primary)
            .frame(width: 32, height: 32)
            .background(Color(uiColor: .systemBackground), in: Circle())
            .shadow(color: .black.opacity(0.12), radius: 3, y: 1)
    }
}

/// The camera, or a new photo in the crop screen — one full-screen cover for both, so a photo just
/// taken goes on to its crop without the cover closing in between (the same id throughout).
private enum PhotoFlow: Identifiable {
    case camera
    case crop(UIImage)

    var id: String { "photo" }
}

/// UIKit's camera, handing back the photo as taken (nil when cancelled); the crop is Orbit's own.
private struct CameraPicker: UIViewControllerRepresentable {
    let done: (UIImage?) -> Void

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ picker: UIImagePickerController, context: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(done: done) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let done: (UIImage?) -> Void

        init(done: @escaping (UIImage?) -> Void) { self.done = done }

        func imagePickerController(_ picker: UIImagePickerController,
                                   didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            done(info[.originalImage] as? UIImage)
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { done(nil) }
    }
}

/// The crop screen a new photo passes through, as ChatGPT's does: the photo under a round window on
/// black, dragged and pinched into place (`AvatarCrop` keeps the circle covered), Cancel (×) and Save
/// along the bottom. Save hands back the circle's square as the JPEG that is sent.
private struct AvatarCropView: View {
    let image: UIImage
    let cancel: () -> Void
    let save: (Data) -> Void

    @State private var zoom: CGFloat = 1
    @State private var zoomAtStart: CGFloat = 1
    @State private var offset: CGSize = .zero
    @State private var offsetAtStart: CGSize = .zero

    var body: some View {
        GeometryReader { geo in
            let circle = max(1, min(geo.size.width, geo.size.height) - 88)
            let fitted = AvatarCrop.fitted(image.size, circle: circle)
            ZStack {
                Image(uiImage: image)
                    .resizable()
                    .frame(width: fitted.width * zoom, height: fitted.height * zoom)
                    .offset(offset)
                // Everything outside the circle dimmed, and the circle's edge drawn.
                Rectangle()
                    .fill(Color.black.opacity(0.6))
                    .mask {
                        Rectangle()
                            .overlay { Circle().frame(width: circle, height: circle).blendMode(.destinationOut) }
                            .compositingGroup()
                    }
                    .allowsHitTesting(false)
                Circle()
                    .strokeBorder(Color.white.opacity(0.7), lineWidth: 1)
                    .frame(width: circle, height: circle)
                    .allowsHitTesting(false)
            }
            .frame(width: geo.size.width, height: geo.size.height)
            .clipped()
            .contentShape(Rectangle())
            .gesture(
                DragGesture()
                    .onChanged { value in
                        let moved = CGSize(width: offsetAtStart.width + value.translation.width,
                                           height: offsetAtStart.height + value.translation.height)
                        offset = AvatarCrop.clampedOffset(moved, fitted: fitted, circle: circle, zoom: zoom)
                    }
                    .onEnded { _ in offsetAtStart = offset }
                    .simultaneously(with: MagnifyGesture()
                        .onChanged { value in
                            zoom = AvatarCrop.clampedZoom(zoomAtStart * value.magnification)
                            offset = AvatarCrop.clampedOffset(offset, fitted: fitted, circle: circle, zoom: zoom)
                        }
                        .onEnded { _ in
                            zoomAtStart = zoom
                            offsetAtStart = offset
                        })
            )
            .overlay(alignment: .bottom) {
                HStack {
                    Button(action: cancel) {
                        Image(systemName: "xmark")
                            .font(.orbitControl.weight(.semibold))
                            .frame(width: 48, height: 48)
                            .background(.regularMaterial, in: Circle())
                    }
                    .accessibilityLabel(SharePanelCopy.cancel)
                    Spacer()
                    Button {
                        let square = AvatarCrop.cropRect(image: image.size, circle: circle, zoom: zoom, offset: offset)
                        if let jpeg = image.orbitAvatarJPEG(crop: square) { save(jpeg) }
                    } label: {
                        Text(SettingsCopy.savePhoto)
                            .font(.orbitControl.weight(.semibold))
                            .padding(.horizontal, 22)
                            .frame(height: 48)
                            .background(.regularMaterial, in: Capsule())
                    }
                }
                .buttonStyle(.plain)
                .foregroundStyle(Color.primary)
                .padding(.horizontal, 20)
                .padding(.bottom, 12)
            }
        }
        .background(Color.black.ignoresSafeArea())
        .environment(\.colorScheme, .dark)
        .preferredColorScheme(.dark)
    }
}

// MARK: - Sessions

/// The account's session settings, which the list's Sessions row opens (`SessionSettings`): each
/// in a section of its own with the web's hint as its footer, as the Notifications page below draws
/// its switches. Each is written the moment it changes, guarded against the value the account
/// already has, so seeding them never writes.
private struct SessionSettingsPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n

    @State private var permMode: PermissionMode = .default
    /// The account's one orchestration switch. Absent on the server means on.
    @State private var orchestration = true
    /// Tasks a session files without asking (0–50; absent = 8).
    @State private var cardFreeTaskCreates = 8
    /// The account's switch for suggested replies. Absent on the server means on.
    @State private var promptSuggestions = true
    /// The account's switch for session recaps. Absent on the server means on.
    @State private var recaps = true
    /// Settings › Translation: the account's switch. Absent on the server means off.
    @State private var translation = false
    /// Settings › Prompt optimizer: the account's switch. Absent on the server means on.
    @State private var promptOptimizer = true
    /// "Show both languages" (02-bilingual.png, mark A). Absent on the server means off.
    @State private var bilingual = false
    /// Updates › Beta updates (docs/runner-beta-updates-design.md). Absent on the server means off.
    @State private var betaUpdates = false
    @State private var seeded = false

    // One long modifier chain does not type-check in reasonable time in an iOS Release
    // archive (v0.2.2-beta.19), so the body is split into pieces the compiler takes one at a time.
    var body: some View {
        followsAccount(savesSwitches(savesSessionDefaults(form)))
    }

    private var form: some View {
        Form {
            ForEach(SessionSettings.groups, id: \.self) { group in
                groupSection(group)
            }
        }
        .settingsAnchorScroll()
        .navigationTitle(SettingsPage.general.title(l10n: l10n))
        .onAppear(perform: seed)
    }

    @ViewBuilder private func groupSection(_ group: SessionSettings.Group) -> some View {
        switch group {
        case .row(let row):
            Section {
                control(row).settingRow(Self.key(row))
                SettingChangedLineView(key: Self.key(row))
            } footer: {
                Text(SessionSettings.footer(row, l10n: l10n))
            }
            if row == .orchestration {
                cardFreeTaskCreatesSection
            }
        case .translation:
            translationSection
        case .promptOptimizer:
            promptOptimizerSection
        case .updates:
            updatesSection
        }
    }

    private func savesSessionDefaults(_ content: some View) -> some View {
        content
        .onChange(of: permMode) { _, value in
            let saved = model.user?.preferences?.defaultPermissionMode
                ?? AgentDefaults.defaultPermissionMode.rawValue
            guard saved != value.rawValue else { return }
            Task { await model.savePreferences(UpdatePreferencesRequest(defaultPermissionMode: value.rawValue)) }
        }
        .onChange(of: orchestration) { _, value in
            guard (model.user?.preferences?.enableOrchestration ?? true) != value else { return }
            Task { await model.savePreferences(UpdatePreferencesRequest(enableOrchestration: value)) }
        }
        .onChange(of: cardFreeTaskCreates) { _, value in
            let saved = model.user?.preferences?.cardFreeTaskAllowance ?? 8
            guard saved != value else { return }
            Task { await model.savePreferences(UpdatePreferencesRequest(cardFreeTaskCreates: value)) }
        }
        .onChange(of: promptSuggestions) { _, value in
            guard (model.user?.preferences?.suggestedReplies ?? true) != value else { return }
            Task { await model.savePreferences(UpdatePreferencesRequest(promptSuggestions: value)) }
        }
        .onChange(of: recaps) { _, value in
            guard (model.user?.preferences?.showRecaps ?? true) != value else { return }
            Task { await model.savePreferences(UpdatePreferencesRequest(recaps: value)) }
        }
    }

    private func savesSwitches(_ content: some View) -> some View {
        content
        .onChange(of: translation) { _, value in
            guard (model.user?.preferences?.translationEnabled ?? false) != value else { return }
            Task { await model.savePreferences(UpdatePreferencesRequest(translationEnabled: value)) }
        }
        .onChange(of: promptOptimizer) { _, value in
            // A server without a key draws it off; that is not the owner turning it off.
            guard !PromptOptimizer.unavailable(model.user),
                  PromptOptimizer.switchedOn(model.user?.preferences) != value else { return }
            Task { await model.savePreferences(UpdatePreferencesRequest(promptOptimizer: value)) }
        }
        .onChange(of: bilingual) { _, value in
            guard (model.user?.preferences?.translationBilingual ?? false) != value else { return }
            Task { await model.savePreferences(UpdatePreferencesRequest(translationBilingual: value)) }
        }
        .onChange(of: betaUpdates) { _, value in
            guard (model.user?.preferences?.betaUpdatesOn ?? false) != value else { return }
            Task { await model.savePreferences(UpdatePreferencesRequest(acceptBetaUpdates: value)) }
        }
    }

    private func followsAccount(_ content: some View) -> some View {
        // Another client changed it: follow the account.
        content
        .onChange(of: model.user?.preferences?.translationBilingual) { _, value in bilingual = value == true }
        .onChange(of: model.user?.preferences?.acceptBetaUpdates) { _, value in betaUpdates = value == true }
        .onChange(of: model.user?.preferences?.cardFreeTaskCreates) { _, value in
            cardFreeTaskCreates = model.user?.preferences?.cardFreeTaskAllowance ?? 8
        }
    }

    private var cardFreeTaskCreatesSection: some View {
        Section {
            Stepper(value: $cardFreeTaskCreates, in: 0...50) {
                HStack {
                    Text(SettingsCopy.cardFreeTaskCreatesTitle)
                    Spacer()
                    Text("\(cardFreeTaskCreates)")
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                }
            }
            .settingRow("cardFreeTaskCreates")
            .accessibilityIdentifier("settings-card-free-task-creates")
            SettingChangedLineView(key: "cardFreeTaskCreates")
        } footer: {
            Text(SettingsCopy.cardFreeTaskCreatesShortHint)
        }
    }

    /// The preference key a General row writes.
    private static func key(_ row: SessionSettings.Row) -> String {
        switch row {
        case .defaultPermission: return "defaultPermissionMode"
        case .orchestration:     return "enableOrchestration"
        case .promptSuggestions: return "promptSuggestions"
        case .recaps:            return "recaps"
        }
    }

    /// A row's own control: the mode is a menu on the row, as the list's Appearance is; the other three
    /// are the account's switches.
    @ViewBuilder private func control(_ row: SessionSettings.Row) -> some View {
        let title = SessionSettings.title(row, l10n: l10n)
        switch row {
        case .defaultPermission:
            Picker(title, selection: $permMode) {
                ForEach(AgentDefaults.permissionModes, id: \.self) { mode in
                    Text(AgentDefaults.label(mode)).tag(mode)
                }
            }
        case .orchestration:     Toggle(title, isOn: $orchestration)
        case .promptSuggestions: Toggle(title, isOn: $promptSuggestions)
        case .recaps:            Toggle(title, isOn: $recaps)
        }
    }

    /// Settings › Translation (board frame 7): the switch, Your language and Agents work in (each a
    /// pushed list of the one shared list) and the web's words as the footer, naming the agent
    /// language. A server without a DeepSeek key draws it all disabled with frame 2's notice.
    @ViewBuilder private var translationSection: some View {
        let unavailable = SessionTranslation.unavailable(model.user)
        let prefs = model.user?.preferences
        Section {
            Toggle(l10n.t(OrbitL10n.Settings.translateConversations), isOn: $translation)
                .accessibilityIdentifier(TranslationCopy.toggleIdentifier)
                .settingRow("translationEnabled")
            SettingChangedLineView(key: "translationEnabled")
            if unavailable {
                Text(l10n.t(OrbitL10n.Settings.translationUnavailable))
                    .font(.orbitLabel)
                    .foregroundStyle(.orange)
            }
            NavigationLink {
                TranslationLanguagePicker(side: .owner)
            } label: {
                LabeledContent(l10n.t(OrbitL10n.Settings.yourLanguage), value: SessionTranslation.language(prefs).name)
            }
            .settingRow("translationLanguage")
            SettingChangedLineView(key: "translationLanguage")
            NavigationLink {
                TranslationLanguagePicker(side: .agent)
            } label: {
                LabeledContent(l10n.t(OrbitL10n.Settings.agentsWorkIn), value: SessionTranslation.agentLanguage(prefs).name)
            }
            .settingRow("translationAgentLanguage")
            SettingChangedLineView(key: "translationAgentLanguage")
            // Only while translation is on (mark A).
            if translation {
                Toggle(l10n.t(OrbitL10n.Settings.showBothLanguages), isOn: $bilingual)
                    .accessibilityIdentifier(TranslationCopy.bilingualIdentifier)
                    .settingRow("translationBilingual")
                SettingChangedLineView(key: "translationBilingual")
            }
        } header: {
            SettingsHeader(l10n.t(OrbitL10n.Settings.sectionTranslation))
        } footer: {
            Text(l10n.t(OrbitL10n.Settings.translateConversationsDescription, ["language": .text(SessionTranslation.agentLanguage(prefs).name)])
                 + " " + l10n.t(OrbitL10n.Settings.translationBilingualFootnote)
                 + " " + l10n.t(OrbitL10n.Settings.translationFootnote))
        }
        .disabled(unavailable)
    }

    /// Settings › Prompt optimizer (board frame 1): one account-wide switch, off by default, under
    /// Suggested replies. A server without a DeepSeek key draws it disabled with frame 1b's notice.
    @ViewBuilder private var promptOptimizerSection: some View {
        let unavailable = PromptOptimizer.unavailable(model.user)
        Section {
            Toggle(l10n.t(OrbitL10n.Settings.promptOptimizer), isOn: $promptOptimizer)
            .accessibilityIdentifier(PromptOptimizerCopy.toggleIdentifier)
            .settingRow("promptOptimizer")
            SettingChangedLineView(key: "promptOptimizer")
            if unavailable {
                Text(l10n.t(OrbitL10n.Settings.promptOptimizerUnavailable))
                    .font(.orbitLabel)
                    .foregroundStyle(.orange)
            }
        } footer: {
            Text(l10n.t(OrbitL10n.Settings.promptOptimizerDescription))
        }
        .disabled(unavailable)
    }

    /// Updates (docs/runner-beta-updates-design.md): the account's Beta updates switch, off unless turned on, with the
    /// shared row's description as its footer. It covers the account's runners, Orbit Cloud included, and the Mac app.
    @ViewBuilder private var updatesSection: some View {
        Section {
            Toggle(l10n.t(OrbitL10n.Settings.betaUpdates), isOn: $betaUpdates)
                .accessibilityIdentifier("settings-beta-updates")
                .settingRow("acceptBetaUpdates")
            SettingChangedLineView(key: "acceptBetaUpdates")
        } header: {
            SettingsHeader(l10n.t(OrbitL10n.Settings.updates))
        } footer: {
            Text(l10n.t(OrbitL10n.Settings.betaUpdatesDescription))
        }
    }

    private func seed() {
        guard !seeded else { return }
        seeded = true
        let p = model.user?.preferences
        // An unset preference is the server's floor (Auto), not Default — showing Default would name
        // a mode the account isn't actually running.
        permMode = PermissionMode(rawValue: p?.defaultPermissionMode ?? "") ?? AgentDefaults.defaultPermissionMode
        orchestration = p?.enableOrchestration ?? true
        cardFreeTaskCreates = p?.cardFreeTaskAllowance ?? 8
        promptSuggestions = p?.suggestedReplies ?? true
        recaps = p?.showRecaps ?? true
        translation = !SessionTranslation.unavailable(model.user) && p?.translationEnabled == true
        promptOptimizer = !PromptOptimizer.unavailable(model.user) && PromptOptimizer.switchedOn(p)
        bilingual = p?.translationBilingual == true
        betaUpdates = p?.betaUpdatesOn ?? false
    }
}

/// Your language or Agents work in: the one shared list, one ticked, written the moment one is
/// picked (board frame 7's pushed single-choice list).
private struct TranslationLanguagePicker: View {
    enum Side { case owner, agent }
    let side: Side
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n

    var body: some View {
        let prefs = model.user?.preferences
        let current = side == .owner ? SessionTranslation.language(prefs) : SessionTranslation.agentLanguage(prefs)
        Form {
            Section {
                ForEach(TranslationLanguage.allCases, id: \.self) { lang in
                    Button {
                        guard lang != current else { return }
                        let patch = side == .owner
                            ? UpdatePreferencesRequest(translationLanguage: lang.rawValue)
                            : UpdatePreferencesRequest(translationAgentLanguage: lang.rawValue)
                        Task { await model.savePreferences(patch) }
                    } label: {
                        HStack {
                            Text(lang.name).foregroundStyle(Color.primary)
                            Spacer()
                            if lang == current {
                                Image(systemName: "checkmark").foregroundStyle(.tint)
                            }
                        }
                        .contentShape(Rectangle())
                    }
                }
            } footer: {
                Text(side == .owner ? l10n.t(OrbitL10n.Settings.yourLanguageDescription) : l10n.t(OrbitL10n.Settings.agentsWorkInDescription))
            }
        }
        .navigationTitle(side == .owner ? l10n.t(OrbitL10n.Settings.yourLanguage) : l10n.t(OrbitL10n.Settings.agentsWorkIn))
    }
}

// MARK: - Notifications

/// This device's own switch, the account's two switches (the web page's, in its words), and the
/// alerts neither of them governs.
private struct NotificationSettingsPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @Environment(\.scenePhase) private var scenePhase

    @State private var alertsAllowed: Bool?
    @State private var sessionFinished = true
    @State private var agentMessage = true
    @State private var seeded = false

    var body: some View {
        Form {
            Section {
                Button {
                    Task { alertsAllowed = await turnOnAlerts(model, now: alertsAllowed) }
                } label: {
                    HStack {
                        Text(l10n.t(OrbitL10n.Settings.notificationsAllow)).foregroundStyle(Color.primary)
                        Spacer()
                        if let value = SettingsHome.notificationsValue(allowed: alertsAllowed, l10n: l10n) {
                            Text(value).foregroundStyle(Color.secondary)
                        }
                        Image(systemName: "arrow.up.forward")
                            .imageScale(.small)
                            .foregroundStyle(Color.secondary)
                    }
                }
            } header: {
                SettingsHeader(SettingsCopy.deviceHeader(UIDevice.current.localizedModel, l10n: l10n))
            } footer: {
                Text(l10n.t(OrbitL10n.Settings.notificationsIosFooter))
            }

            Section {
                Toggle(l10n.t(OrbitL10n.Settings.notifySessionFinished), isOn: $sessionFinished).settingRow("notifySessionFinished")
                SettingChangedLineView(key: "notifySessionFinished")
            } header: {
                SettingsHeader(l10n.t(OrbitL10n.Settings.notificationsSentAllDevices))
            } footer: {
                Text(l10n.t(OrbitL10n.Settings.notifySessionFinishedDescription))
            }

            Section {
                Toggle(l10n.t(OrbitL10n.Settings.notifyAgentMessage), isOn: $agentMessage).settingRow("notifyAgentMessage")
                SettingChangedLineView(key: "notifyAgentMessage")
            } footer: {
                Text(l10n.t(OrbitL10n.Settings.notifyAgentMessageDescription))
            }

            Section {
                ForEach(SettingsCopy.alwaysSent(l10n: l10n), id: \.self) { kind in
                    LabeledContent(kind, value: l10n.t(OrbitL10n.Settings.notificationsAlways))
                }
            } header: {
                SettingsHeader(l10n.t(OrbitL10n.Settings.notificationsAlwaysHeader))
            } footer: {
                Text(l10n.t(OrbitL10n.Settings.notificationsAlwaysFooter))
            }
        }
        .settingsAnchorScroll()
        .navigationTitle(SettingsPage.notifications.title(l10n: l10n))
        .onAppear {
            guard !seeded else { return }
            seeded = true
            // Absent means on: only opting out is ever written.
            sessionFinished = model.user?.preferences?.notifySessionFinished ?? true
            agentMessage = model.user?.preferences?.notifyAgentMessage ?? true
        }
        .onChange(of: sessionFinished) { _, _ in save() }
        .onChange(of: agentMessage) { _, _ in save() }
        .task { alertsAllowed = await model.notifications.alertsAllowed() }
        .onChange(of: scenePhase) { _, phase in
            guard phase == .active else { return }
            Task { alertsAllowed = await model.notifications.alertsAllowed() }
        }
    }

    /// Only the switch that moved, so the other keeps whatever it is on the server.
    private func save() {
        let p = model.user?.preferences
        let finished = sessionFinished != (p?.notifySessionFinished ?? true) ? sessionFinished : nil
        let message = agentMessage != (p?.notifyAgentMessage ?? true) ? agentMessage : nil
        guard finished != nil || message != nil else { return }
        Task {
            await model.savePreferences(UpdatePreferencesRequest(notifySessionFinished: finished,
                                                                 notifyAgentMessage: message))
        }
    }
}

// MARK: - Appearance

/// Settings → Appearance (web `AppearancePage.tsx`): theme and UI language, account-synced and
/// independent of Session Translation.
private struct AppearanceSettingsPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @State private var theme = "system"
    @State private var uiLanguage = "system"
    @State private var seeded = false

    var body: some View {
        Form {
            Section {
                Picker(l10n.t(OrbitL10n.Settings.theme), selection: $theme) {
                    Text(l10n.t(OrbitL10n.Settings.system)).tag("system")
                    Text(l10n.t(OrbitL10n.Settings.light)).tag("light")
                    Text(l10n.t(OrbitL10n.Settings.dark)).tag("dark")
                }
                .settingRow("theme")
                SettingChangedLineView(key: "theme")
            } footer: {
                Text(l10n.t(OrbitL10n.Settings.themeDescription))
            }

            Section {
                Picker(l10n.t(OrbitL10n.Settings.language), selection: $uiLanguage) {
                    ForEach(UiLanguagePreference.allCases) { option in
                        Text(option == .system ? l10n.t(OrbitL10n.Settings.system) : option.displayName).tag(option.rawValue)
                    }
                }
                .settingRow("uiLanguage")
                SettingChangedLineView(key: "uiLanguage")
            } footer: {
                Text(l10n.t(OrbitL10n.Settings.languageDescription))
            }
        }
        .settingsAnchorScroll()
        .navigationTitle(SettingsPage.appearance.title(l10n: l10n))
        .onAppear {
            guard !seeded else { return }
            seeded = true
            theme = model.theme
            uiLanguage = model.uiLanguage
        }
        .onChange(of: theme) { _, value in
            model.saveTheme(value)
        }
        .onChange(of: uiLanguage) { _, value in
            model.saveUiLanguage(value)
        }
        .onChange(of: model.theme) { _, value in
            if theme != value { theme = value }
        }
        .onChange(of: model.uiLanguage) { _, value in
            if uiLanguage != value { uiLanguage = value }
        }
    }
}

// MARK: - Change password

/// The web Profile page, as far as the header's card leaves it: the email the account signs in with,
/// and Change password, which the web opens as a dialog and a phone as a page.
private struct ProfileSettingsPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n

    var body: some View {
        Form {
            Section {
                LabeledContent(l10n.t(OrbitL10n.Settings.email), value: model.user?.email ?? "")
            }
            Section {
                NavigationLink(SettingsPage.changePassword.title(l10n: l10n), value: NavNode.settingsPage(.changePassword))
            }
        }
        .navigationTitle(SettingsPage.profile.title(l10n: l10n))
    }
}

/// The web Profile page's Change password dialog: the current password, and the new one twice.
private struct ChangePasswordPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n

    @State private var current = ""
    @State private var fresh = ""
    @State private var confirm = ""
    @State private var busy = false
    @State private var outcome: String?

    var body: some View {
        Form {
            Section {
                SecureField(l10n.t(OrbitL10n.Settings.currentPassword), text: $current)
                    .textContentType(.password)
                SecureField(l10n.t(OrbitL10n.Settings.newPassword), text: $fresh)
                    .textContentType(.newPassword)
                SecureField(l10n.t(OrbitL10n.Settings.confirmNewPassword), text: $confirm)
                    .textContentType(.newPassword)
            } footer: {
                Text(footer)
            }

            Section {
                Button(l10n.t(OrbitL10n.Settings.changePassword)) { Task { await submit() } }
                    .disabled(!canSubmit || busy)
            }
        }
        .navigationTitle(SettingsPage.changePassword.title(l10n: l10n))
        .onChange(of: fresh) { _, _ in outcome = nil }
    }

    private var canSubmit: Bool { !current.isEmpty && fresh.count >= 6 && confirm == fresh }

    private var footer: String {
        if let outcome { return outcome }
        if !confirm.isEmpty && confirm != fresh { return l10n.t(OrbitL10n.Settings.passwordsDoNotMatch) }
        return l10n.t(OrbitL10n.Settings.passwordRule)
    }

    private func submit() async {
        busy = true
        defer { busy = false }
        if let error = await model.changePassword(current: current, new: fresh) {
            outcome = error
            return
        }
        current = ""
        fresh = ""
        confirm = ""
        outcome = l10n.t(OrbitL10n.Settings.passwordChanged)
    }
}

// MARK: - Account pools

/// An account pool's page: the pool as Machines & models last read it, with account pause controls; for a
/// Codex pool of one's own, its page (`CodexPoolPageView`) with its people and keys read beside its ChatGPT
/// accounts, run from here: an account signed in, in again or out, keys and people added and taken out,
/// the pool deleted. Deleting the pool closes the page. Pushed from Machines & models' Account pools, on
/// Settings' stack or the Machines & models section's own.
struct AccountPoolSettingsPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.l10n) private var l10n
    let poolID: String

    var body: some View {
        let key = PublicID.storageKey(poolID)
        if let agents = model.agents,
           let pool = agents.providerPools.first(where: { PublicID.storageKey($0.id) == key }) {
            if CodexLoginPool.isLoginPool(pool),
               let page = CodexPoolPage(own: pool, access: model.sharedPools?.access(pool.id)) {
                CodexPoolPageView(
                    page: page,
                    accountActions: CodexPoolActions(
                        start: { try await agents.startCodexLogin(pool) },
                        poll: { try await agents.pollCodexLogin(pool) },
                        cancel: { await agents.cancelCodexLogin(pool) },
                        signOut: { login in await agents.signOutCodexLogin(pool, login) },
                        refresh: { await agents.reloadPools() }),
                    accessActions: accessActions(page),
                    exit: { await close(agents, pool) },
                    pause: { member, minutes in
                        let failure = await agents.pausePoolMember(pool, member: member, durationMinutes: minutes)
                        if failure == nil { await model.sharedPools?.loadAccess(pool.id) }
                        return failure
                    },
                    health: health)
                    .task { await model.sharedPools?.loadAccess(pool.id) }
                    .task { await model.runners?.loadHealth() }
                    .task(id: page.pool.members.map(\.pausedUntil)) {
                        await refreshAfterPauses(page.pool) {
                            await agents.reloadPools()
                            await model.sharedPools?.loadAccess(pool.id)
                        }
                    }
            } else {
                AccountPoolPageView(pool: pool, pause: !model.accounts.manages ? nil : { member, minutes in
                    await agents.pausePoolMember(pool, member: member, durationMinutes: minutes)
                }, health: health)
                .task { await model.runners?.loadHealth() }
                .task(id: pool.members.map(\.pausedUntil)) {
                    await refreshAfterPauses(pool) { await agents.reloadPools() }
                }
            }
        } else {
            ContentUnavailableView(ProvidersOverview.poolGone(l10n), systemImage: "person.3")
        }
    }

    /// The blocked accounts, as the runners model last read them.
    private var health: AccountHealthRows { model.runners.map(AccountHealthRows.init) ?? AccountHealthRows() }

    /// What its people's and keys' presses do, once they are read.
    private func accessActions(_ page: CodexPoolPage) -> PoolAccessActions? {
        guard let pools = model.sharedPools, let access = page.access else { return nil }
        return poolAccessActions(pools, access)
    }

    private func close(_ agents: AgentsModel, _ pool: ProviderPool) async -> String? {
        if let failure = await agents.deletePool(pool) { return failure }
        model.sharedPools?.forget(pool.id)
        dismiss()
        return nil
    }
}

/// One of the account's own keys' page: the key as the account's own list last read it — a DeepSeek key with the
/// balance of its DeepSeek account, read with the list, and asked of DeepSeek again by Refresh or Retry — with
/// Edit key and Delete key; a Cursor key's is its own. Pushed from Machines & models' API keys, on Settings'
/// stack or the Machines & models section's own.
struct ProviderDetailSettingsPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.l10n) private var l10n
    let providerID: String

    var body: some View {
        let key = PublicID.storageKey(providerID)
        if let agents = model.agents,
           let provider = (agents.personalProviders + agents.ownKeys)
            .first(where: { $0.providerID.map(PublicID.storageKey) == key }) {
            if CursorRuntime.isKey(provider) {
                CursorKeyPageView(key: provider,
                                  model: MachinesAndModels.cursorModel((model.runners?.runners ?? []).filter { $0.online == true }),
                                  checkAgain: { await agents.recheckCursorKey(providerID) })
            } else {
                DeepSeekKeyPageView(key: provider, reading: agents.deepSeekBalances[providerID],
                                    refresh: { await agents.refreshDeepSeekBalance(providerID) },
                                    edit: model.accounts.manages ? agents.keyEditActions(providerID, fix: { model.openKeyFix($0) }) : nil,
                                    delete: !model.accounts.manages ? nil : {
                                        if let failure = await agents.deleteKey(providerID) { return failure }
                                        dismiss()
                                        return nil
                                    })
            }
        } else {
            ContentUnavailableView(ProvidersOverview.keyGone(l10n), systemImage: "key")
        }
    }
}

/// A Codex pool the account is in as one of its people — a shared pool, or somebody else's own — run from
/// here: each press goes to the server, and the pool it answers with is the one drawn. Deleting the pool
/// (its owner, or a team's admins) or leaving it (anybody else) closes the page.
struct SharedPoolSettingsPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.l10n) private var l10n
    let poolID: String

    var body: some View {
        if let pools = model.sharedPools, let pool = pools.pool(poolID),
           let page = CodexPoolPage(own: nil, access: pool, teamName: model.accounts.team?.name) {
            CodexPoolPageView(page: page, accountActions: accountActions(pools, pool),
                              accessActions: poolAccessActions(pools, pool),
                              exit: { await close(pools, pool, delete: page.deletes) },
                              pause: { member, minutes in
                                  await pools.pauseMember(pool, member: member, durationMinutes: minutes)
                              },
                              openMembers: { model.openTeamSettings(.members) },
                              health: model.runners.map(AccountHealthRows.init) ?? AccountHealthRows())
                .task { await model.runners?.loadHealth() }
                .task(id: page.pool.members.map(\.pausedUntil)) {
                    await refreshAfterPauses(page.pool) { await pools.load() }
                }
        } else {
            ContentUnavailableView(ProvidersOverview.poolGone(l10n), systemImage: "person.3")
        }
    }

    /// A member's presses on the pool's ChatGPT accounts, where its own rule lets them sign one of their
    /// own in (migration 0371): the same device sign-in, the pool read again afterwards. Nil where it does
    /// not, which leaves the rows read-only.
    private func accountActions(_ pools: SharedPoolsModel, _ pool: SharedPool) -> CodexPoolActions? {
        guard SharedPoolPage.canAddAccount(pool) else { return nil }
        return CodexPoolActions(
            start: { try await pools.startCodexLogin(pool) },
            poll: { try await pools.pollCodexLogin(pool) },
            cancel: { await pools.cancelCodexLogin(pool) },
            signOut: { login in await pools.signOutCodexLogin(pool, login) },
            refresh: { await pools.load() })
    }

    private func close(_ pools: SharedPoolsModel, _ pool: SharedPool, delete: Bool) async -> String? {
        if let failure = await pools.exit(pool, delete: delete) { return failure }
        dismiss()
        return nil
    }
}

/// Re-read the server's NEXT selection as each pause expires while its page is open.
private func refreshAfterPauses(_ pool: ProviderPool, refresh: () async -> Void) async {
    let deadlines = Set(pool.members.compactMap(\.pausedUntil).compactMap(RelativeTime.parse))
        .filter { $0 > Date() }.sorted()
    for deadline in deadlines {
        do {
            try await Task.sleep(for: .seconds(max(0, deadline.timeIntervalSinceNow)))
        } catch { return }
        guard !Task.isCancelled else { return }
        await refresh()
    }
}

/// What a Codex pool's page asks of its people and keys, sent for `pool` as the server last answered it.
private func poolAccessActions(_ pools: SharedPoolsModel, _ pool: SharedPool) -> PoolAccessActions {
    PoolAccessActions(
        addKey: { await pools.addKey(pool, $0) },
        replaceKey: { await pools.replaceKey(pool, $0, secret: $1) },
        removeKey: { await pools.removeKey(pool, $0) },
        switchKey: { await pools.switchKey(pool, $0, on: $1) },
        setRules: { await pools.setRules(pool, $0) },
        share: { await pools.share(pool, emails: $0, membersCanAdd: $1) },
        keepToSelf: { await pools.keepToSelf(pool) },
        setRole: { await pools.setRole(pool, $0, $1) },
        removePerson: { await pools.removePerson(pool, $0) })
}

// MARK: - Shared links

/// Every public link this account has made, by where it stands — the web page's tabs, lines and
/// words. A link is copied or shared from its context menu and turned off by a swipe, which asks
/// first: whoever has the link loses it at once.
private struct SharedLinksSettingsPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n

    @State private var tab: SharedLinksList.Tab = .active
    @State private var pendingTurnOff: OrbitKit.ShareLink?
    @State private var sharing: OrbitKit.ShareLink?
    @State private var notice: String?

    var body: some View {
        let links = model.sharedLinks?.links ?? []
        let shown = SharedLinksList.links(links, in: tab)
        List {
            Section {
                Picker(l10n.t(OrbitL10n.Settings.pageSharedLinks), selection: $tab) {
                    ForEach(SharedLinksList.Tab.allCases) { tab in
                        Text("\(tab.label(l10n: l10n)) \(SharedLinksList.links(links, in: tab).count)").tag(tab)
                    }
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
            } footer: {
                Text(l10n.t(OrbitL10n.Settings.sharedLinksSubtitle))
            }

            Section {
                switch LoadFailureLogic.presentation(model.sharedLinks?.loadState ?? ListLoadState(),
                                                     isEmpty: links.isEmpty) {
                case .loading:
                    HStack { Spacer(); ProgressView(); Spacer() }
                case .failed:
                    VStack(alignment: .leading, spacing: 8) {
                        Text(model.sharedLinks?.errorReason.map { "\(l10n.t(OrbitL10n.Settings.sharedLinksCouldNotLoad)) \($0)" }
                             ?? l10n.t(OrbitL10n.Settings.sharedLinksCouldNotLoad))
                            .foregroundStyle(.secondary)
                        Button(l10n.t(OrbitL10n.Common.retry)) { Task { await model.sharedLinks?.load() } }
                    }
                case .empty, .content:
                    if shown.isEmpty {
                        Text(tab.empty(l10n: l10n)).foregroundStyle(.secondary)
                    }
                    ForEach(shown) { link in
                        row(link)
                    }
                }
            }
        }
        .navigationTitle(l10n.t(OrbitL10n.Settings.pageSharedLinks))
        .task { await model.sharedLinks?.load() }
        .refreshable { await model.sharedLinks?.load() }
        // A row's press and its ⋯ → Settings… open the link's own Share panel; what changed there is
        // read back when it closes.
        .sheet(item: $sharing, onDismiss: { Task { await model.sharedLinks?.load() } }) { link in
            if let base = model.baseURL, let rootKind = link.kind.rootKind {
                ShareSheet(kind: rootKind, rootID: link.root.id, baseURL: base, tokenStore: model.tokenStore)
            }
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
    }

    private var turnOffAsked: Binding<Bool> {
        Binding(get: { pendingTurnOff != nil }, set: { if !$0 { pendingTurnOff = nil } })
    }

    /// One link (docs/mocks/share-links/13-row-buttons, web's row): a press opens an active link's
    /// Share panel; a borderless copy button stays out; the rest is in its ⋯ and its long-press menu,
    /// Turn off… last. A swipe still turns it off.
    private func row(_ link: OrbitKit.ShareLink) -> some View {
        let url = link.state == .active ? model.baseURL.map { SharedLinksList.publicURL(link, base: $0) } : nil
        return HStack(spacing: 12) {
            if SharedLinksList.opens(link) {
                Button { sharing = link } label: { words(link) }
                    .buttonStyle(.plain)
            } else {
                words(link)
            }
            if let url {
                Button { copy(url) } label: {
                    Image(systemName: "doc.on.doc")
                        .foregroundStyle(.secondary)
                        .frame(width: 32, height: 32)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(l10n.t(OrbitL10n.Settings.sharedLinksCopyLinkTitle))
            }
            if SharedLinksList.canTurnOff(link) {
                Menu { menuItems(link, url: url) } label: {
                    Image(systemName: "ellipsis")
                        .foregroundStyle(.secondary)
                        .frame(width: 32, height: 32)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.borderless)
                .accessibilityLabel(SharedLinksList.moreLabel(link, l10n: l10n))
            }
        }
        .padding(.vertical, 2)
        .swipeActions(edge: .trailing) {
            if SharedLinksList.canTurnOff(link) {
                Button(l10n.t(OrbitL10n.Settings.sharedLinksTurnOff), role: .destructive) { pendingTurnOff = link }
            }
        }
        .contextMenu { menuItems(link, url: url) }
        // On the link's own row — the swipe, the ⋯ and the long-press menu all raise it — so the panel opens
        // against that row rather than at the top of the page.
        .orbitConfirmation({ _ in l10n.t(OrbitL10n.Settings.sharedLinksTurnOffTitle) },
                           isPresented: turnOffAsked, presenting: pendingTurnOff) { link in
            Button(l10n.t(OrbitL10n.Settings.sharedLinksTurnOff), role: .destructive) { Task { await turnOff(link) } }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: { _ in
            Text(l10n.t(OrbitL10n.Settings.sharedLinksTurnOffDetail))
        }
    }

    private func words(_ link: OrbitKit.ShareLink) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(link.root.title ?? SharedLinksList.kindWord(link.kind, l10n: l10n))
                .lineLimit(2)
            Text(SharedLinksList.whereLine(link, l10n: l10n))
                .font(.orbitListSubtitle)
                .foregroundStyle(.secondary)
            Text(SharePanelCopy.viewsLine(viewCount: link.viewCount, lastViewedAt: link.lastViewedAt, now: Date(), l10n: l10n))
                .font(.orbitListSubtitle)
                .foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }

    /// The ⋯ and the long-press menu alike: an active link's Copy Link, Share Link… and Settings…,
    /// then Turn off… for any link that can still be ended.
    @ViewBuilder
    private func menuItems(_ link: OrbitKit.ShareLink, url: URL?) -> some View {
        if let url {
            Button { copy(url) } label: {
                Label(l10n.t(OrbitL10n.Settings.sharedLinksCopyLinkTitle), systemImage: "doc.on.doc")
            }
            SwiftUI.ShareLink(item: url) {
                Label(l10n.t(OrbitL10n.Settings.sharedLinksShareLinkTitle), systemImage: "square.and.arrow.up")
            }
            if SharedLinksList.opens(link) {
                Button { sharing = link } label: {
                    Label(l10n.t(OrbitL10n.Settings.sharedLinksSettingsMenu), systemImage: "slider.horizontal.3")
                }
            }
        }
        if SharedLinksList.canTurnOff(link) {
            if url != nil { Divider() }
            Button(role: .destructive) { pendingTurnOff = link } label: {
                Label(l10n.t(OrbitL10n.Settings.sharedLinksTurnOffMenu), systemImage: "xmark.circle")
            }
        }
    }

    private func copy(_ url: URL) {
        UIPasteboard.general.url = url
        show(l10n.t(OrbitL10n.Settings.sharedLinksLinkCopied))
    }

    private func turnOff(_ link: OrbitKit.ShareLink) async {
        guard let count = await model.sharedLinks?.turnOff([link.id]) else {
            show(model.sharedLinks?.errorReason.map { l10n.t(OrbitL10n.Settings.sharedLinksCouldNotTurnOff, ["reason": .text($0)]) }
                 ?? l10n.t(OrbitL10n.Settings.sharedLinksTurnOff))
            return
        }
        show(SharedLinksList.turnedOff(count, l10n: l10n))
    }

    /// A line over the list's foot for a moment — the app's toast lives under this sheet.
    private func show(_ text: String) {
        notice = text
        Task {
            try? await Task.sleep(for: .seconds(2))
            if notice == text { notice = nil }
        }
    }
}

// MARK: - Access tokens

/// Every personal access token this account has issued, by whether it still works — the web page's
/// tabs, lines and words. A token that works is revoked by a swipe or from its context menu, which
/// asks first: anything using it stops working at once. A new token is issued on the web only
/// (docs/personal-access-token-design.md §9), which the page's footer says.
private struct AccessTokensSettingsPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n

    @State private var tab: AccessTokensList.Tab = .active
    @State private var pendingRevoke: AccessToken?
    @State private var notice: String?

    var body: some View {
        let tokens = model.accessTokens?.tokens ?? []
        let shown = AccessTokensList.tokens(tokens, in: tab)
        List {
            Section {
                Picker(l10n.t(OrbitL10n.Settings.pageAccessTokens), selection: $tab) {
                    ForEach(AccessTokensList.Tab.allCases) { tab in
                        Text("\(tab.label(l10n: l10n)) \(AccessTokensList.tokens(tokens, in: tab).count)").tag(tab)
                    }
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
                .listRowInsets(EdgeInsets())
            } footer: {
                Text(l10n.t(OrbitL10n.Settings.subtitleAccessTokens) + " " + l10n.t(OrbitL10n.Settings.accessTokensIssuedOnWeb))
            }

            Section {
                switch LoadFailureLogic.presentation(model.accessTokens?.loadState ?? ListLoadState(),
                                                     isEmpty: tokens.isEmpty) {
                case .loading:
                    HStack { Spacer(); ProgressView(); Spacer() }
                case .failed:
                    VStack(alignment: .leading, spacing: 8) {
                        Text(model.accessTokens?.errorReason.map { "\(l10n.t(OrbitL10n.Settings.accessTokensCouldNotLoad)) \($0)" }
                             ?? l10n.t(OrbitL10n.Settings.accessTokensCouldNotLoad))
                            .foregroundStyle(.secondary)
                        Button(l10n.t(OrbitL10n.Common.retry)) { Task { await model.accessTokens?.load() } }
                    }
                case .empty, .content:
                    if shown.isEmpty {
                        Text(tab.empty(l10n: l10n)).foregroundStyle(.secondary)
                    }
                    ForEach(shown) { token in
                        row(token)
                    }
                }
            }
        }
        .navigationTitle(l10n.t(OrbitL10n.Settings.pageAccessTokens))
        .task { await model.accessTokens?.load() }
        .refreshable { await model.accessTokens?.load() }
        .orbitConfirmation({ AccessTokensList.revokeTitle($0, l10n: l10n) }, isPresented: revokeAsked,
                           presenting: pendingRevoke) { token in
            Button(l10n.t(OrbitL10n.Settings.accessTokensRevoke), role: .destructive) { Task { await revoke(token) } }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: { _ in
            Text(l10n.t(OrbitL10n.Settings.accessTokensRevokeDetail))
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
    }

    private var revokeAsked: Binding<Bool> {
        Binding(get: { pendingRevoke != nil }, set: { if !$0 { pendingRevoke = nil } })
    }

    private func row(_ token: AccessToken) -> some View {
        AccessTokenRow(token: token, now: Date())
            .opacity(model.accessTokens?.revokingID == token.id ? 0.5 : 1)
            .swipeActions(edge: .trailing) {
                if AccessTokensList.canRevoke(token) {
                    Button(l10n.t(OrbitL10n.Settings.accessTokensRevoke), role: .destructive) { pendingRevoke = token }
                }
            }
            .contextMenu {
                if AccessTokensList.canRevoke(token) {
                    Button(role: .destructive) { pendingRevoke = token } label: {
                        Label(l10n.t(OrbitL10n.Settings.accessTokensRevoke), systemImage: "xmark.circle")
                    }
                }
            }
    }

    private func revoke(_ token: AccessToken) async {
        guard let accessTokens = model.accessTokens else { return }
        if let reason = await accessTokens.revoke(token) {
            show(AccessTokensList.notRevoked(reason, l10n: l10n))
        } else {
            show(l10n.t(OrbitL10n.Settings.accessTokensRevoked))
        }
    }

    /// A line over the list's foot for a moment — the app's toast lives under this sheet.
    private func show(_ text: String) {
        notice = text
        Task {
            try? await Task.sleep(for: .seconds(2))
            if notice == text { notice = nil }
        }
    }
}
#endif

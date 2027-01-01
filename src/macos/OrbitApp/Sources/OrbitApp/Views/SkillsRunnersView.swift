import SwiftUI
import OrbitKit

/// A grouped row's minimum width (A26): the machine page's cards take the Settings pages' web column, where a macOS
/// grouped Form otherwise caps its card at about 600 pt. Zero (iOS, or before the form is measured) changes nothing.
struct MachineFormColumn: ViewModifier {
    let minWidth: CGFloat

    @ViewBuilder func body(content: Content) -> some View {
        #if os(macOS)
        content.frame(minWidth: minWidth, alignment: .leading)
        #else
        content
        #endif
    }
}

/// The machine form's rows' minimum width, set on the Form so a Section drawn by another view takes it too.
private struct MachineFormMinWidthKey: EnvironmentKey { static let defaultValue: CGFloat = 0 }

extension EnvironmentValues {
    var machineFormMinWidth: CGFloat {
        get { self[MachineFormMinWidthKey.self] }
        set { self[MachineFormMinWidthKey.self] = newValue }
    }
}

// Batch E (1/2): the Skills directory + the Runners list/detail, both reading the shared
// `RunnersModel` off `AppModel`. Skills grouping comes from the verified OrbitKit `SkillsLogic`.
// SwiftUI is parse-checked only — verify on a Mac.

// MARK: - Skills

/// Skills directory: every runner's skills/commands grouped by owning agent (Shared last),
/// searchable. A browse-only page, so it lives entirely in the middle column.
struct SkillsView: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    @State private var search = ""

    var body: some View {
        if let runners = model.runners {
            let groups = SkillsLogic.grouped(runners: runners.runners,
                                             agentName: { runners.agentName($0) },
                                             search: search)
            List {
                ForEach(groups) { g in
                    SkillsGroupSection(group: g)
                }
            }
            .orbitRevealSurface()   // macOS: reveal the unified `orbitSurface`
            .searchable(text: $search)
            .modifier(RunnersLoadOverlay(runners: runners, isEmpty: groups.isEmpty,
                                         failedTitle: l10n.t(OrbitL10n.Projects.runnerSkillsLoadFailed),
                                         emptyTitle: l10n.t(OrbitL10n.Projects.runnerSkillsEmpty), systemImage: "wand.and.stars"))
            .navigationTitle(l10n.t(OrbitL10n.Common.navSkills))
            .task { await runners.load() }
        } else {
            ProgressView()
        }
    }
}

/// One agent's skills and commands under a section title. A child view so the Skills list's ForEach
/// draws one group per row and no second ForEach sits under it.
private struct SkillsGroupSection: View {
    let group: SkillGroup

    var body: some View {
        Section {
            ForEach(group.skills) { SkillRow(item: $0, isSkill: true) }
            ForEach(group.commands) { SkillRow(item: $0, isSkill: false) }
        } header: {
            HStack(spacing: 6) {
                Text(group.title)
                Text(group.runnerName).font(.orbitLabel).foregroundStyle(.secondary)
                if !group.online {
                    Image(systemName: "moon.zzz").font(.orbitMeta).foregroundStyle(.secondary)
                }
                Spacer()
                Text("\(group.count)").font(.orbitLabel).foregroundStyle(.secondary)
            }
        }
    }
}

struct SkillRow: View {
    let item: SlashCommandInfo
    let isSkill: Bool
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Image(systemName: isSkill ? "wand.and.stars" : "terminal")
                    .font(.orbitMeta).foregroundStyle(.secondary)
                Text("/\(item.name)").font(.callout).fontDesign(.monospaced)
            }
            if let d = item.description, !d.isEmpty {
                Text(d).font(.orbitLabel).foregroundStyle(.secondary).lineLimit(2)
            }
        }
        .padding(.vertical, 1)
    }
}

// MARK: - Runners

/// The Machines & models page (docs/mocks/infrastructure-page/03-ios.png): the Machines & models section's list
/// on a Mac and an iPad, the section's own page on a phone, and Settings › Machines & models there — what needs
/// a person, the machines (each opening its record; reordered and removed here), then the account pools
/// and the API keys. Every way out stays in the app: an engine is signed in on its page, a machine on its
/// record, a pool on its page — iOS's own; the Mac has none.
///
/// iOS Settings opens its Providers half (what needs a person about a pool, the pools, the keys, the
/// Model routing row), as the web's Settings nav has that group; Settings lists the machines itself, in its
/// own Machines group. Everywhere else it is the whole page.
struct RunnersListView: View {
    enum Part { case all, providers }

    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    /// How this list's rows navigate. Defaults to the three-column shape; the compact shell and Settings,
    /// whose stacks know their own pushes, pass `.push`.
    var rowNavigation: SessionRowNavigation = .selection
    /// Which of the page's halves it shows.
    var part: Part = .all
    @Environment(\.teamReadOnly) private var readOnly
    @State private var addingRunner = false
    @State private var pendingRemoval: Runner?

    var body: some View {
        @Bindable var model = model
        if let runners = model.runners {
            let lists = MachinesAndModelsLists(model)
            // The managed runner's entry above the machines: for an account with no runner at all,
            // and for an existing account while the server offers it one (`ManagedRunnerLogic.onboarding`,
            // D1). Once mapped it is one machine row instead (D4).
            // Beside the Team Cloud Machine it is a row of its own, under the machines (board 14).
            let managed = runners.loadState.hasLoaded && TeamMachines.shared(runners.runners) == nil
                ? ManagedRunnerLogic.onboarding(model.managedRunner?.display, runnerCount: runners.runners.count,
                                                status: model.managedRunner?.status, teamRole: model.accounts.team?.role)
                : nil
            let shared = TeamMachines.shared(runners.runners)
            let seatsTaken = TeamMachines.seatsTaken(model.managedRunner?.status, role: model.accounts.team?.role)
            // Runners' stack projection — the record on top — and only where there is a detail
            // column to select into.
            List(selection: rowNavigation == .selection ? $model.selectedRunnerID : nil) {
                #if os(iOS)
                if part != .providers, let managed {
                    Section {
                        ManagedRunnerBanner(display: managed, runnerID: model.managedRunner?.status?.runnerId,
                                            confirmsSetup: confirmsSetup, onEnsured: openManagedRunner)
                    }
                }
                if part != .providers, let seatsTaken {
                    Section { TeamSeatsTakenNote(text: seatsTaken) }
                }
                #endif
                if lists.settled {
                    // The managed runner's heartbeat "offline" is not said of it: its shared state is.
                    let attention = lists.attention(l10n: l10n).filter { !isManagedOffline($0) && shows($0) }
                    if !attention.isEmpty {
                        MachinesAndModelsNeedsYouSection(
                            items: attention, opensPools: opensPools, open: openAttention)
                            .disabled(poolsOff)
                    }
                }
                if part != .providers {
                    let managedID = model.managedRunner?.display == nil ? nil : model.managedRunner?.status?.runnerId
                    let order = RunnerPageFormat.managedFirst(runners.runners, managedRunnerID: managedID)
                    let pinned = order.first.flatMap { RunnerPageFormat.isOwnManaged($0, managedRunnerID: managedID) ? $0 : nil }
                    let movable = order.filter { !RunnerPageFormat.leads($0, managedRunnerID: managedID) }
                    Section {
                        if let pinned {
                            row(pinned, isManaged: true, separates: shared != nil || !movable.isEmpty)
                                .listRowSeparator(.hidden, edges: .bottom)
                        }
                        if let shared {
                            row(shared, isManaged: true)
                                .listRowSeparator(pinned != nil ? .hidden : .automatic, edges: .top)
                        }
                        if model.teamMachineNeedsKey { TeamMachineAddKeyRow() }
                        ForEach(movable) { r in
                            row(r, isManaged: r.assignedTo != nil)
                                .listRowSeparator(pinned != nil && shared == nil && r.id == movable.first?.id ? .hidden : .automatic,
                                                  edges: .top)
                                // Another member's Cloud Machine, or nobody's: the server removes none.
                                .deleteDisabled(r.assignedTo != nil)
                        }
                        .onMove { moveRunners(runners, movable: movable, from: $0, to: $1) }
                        .onDelete { offsets in
                            guard let index = offsets.first, movable.indices.contains(index) else { return }
                            pendingRemoval = movable[index]
                        }
                    } header: {
                        RunnerSectionHeader(MachinesAndModels.machines(l10n),
                                            trailing: MachinesAndModels.machinesCount(runners.runners, l10n: l10n))
                    } footer: {
                        Text(MachinesAndModels.machinesDetail(l10n))
                    }
                    if model.offersOwnMachine {
                        Section { TeamMachineSetUpRow(onEnsured: openManagedRunner) }
                    }
                    if model.accounts.manages { RunnerAddSection { addingRunner = true } }
                }
                MachinesAndModelsPoolsSection(memberPools: lists.memberPools, ownPools: lists.ownPools,
                                           open: opensPools ? push : nil)
                    .disabled(poolsOff)
                MachinesAndModelsKeysSection(keys: lists.keys, balances: model.agents?.deepSeekBalances ?? [:],
                                          cursorModel: MachinesAndModels.cursorModel(lists.runners.filter { $0.online == true }),
                                          open: opensPools ? push : nil, health: AccountHealthRows(runners))
                    .disabled(readOnly)
                modelRoutingSection
                    .disabled(readOnly)
            }
            .orbitRevealSurface()   // macOS: reveal the unified `orbitSurface`
            .modifier(ManagedRunnerAboveList(display: managed, seatsTaken: seatsTaken, runnerID: model.managedRunner?.status?.runnerId,
                                             confirmsSetup: confirmsSetup, onEnsured: openManagedRunner))
            .modifier(RunnersLoadOverlay(runners: runners, isEmpty: part != .providers && runners.runners.isEmpty,
                                         failedTitle: l10n.t(OrbitL10n.Settings.machinesLoadFailed),
                                         emptyTitle: nil, systemImage: "desktopcomputer"))
            .modifier(RunnerListEditing(runners: runners, addingRunner: $addingRunner,
                                        pendingRemoval: $pendingRemoval))
            .navigationTitle(title)
            #if os(iOS)
            // The board's phone page under Settings' back button: a centred title, and the Needs
            // you section — the first thing on the page — fully visible under it.
            .navigationBarTitleDisplayMode(.inline)
            #endif
            // Each list is its own read, so they are asked for side by side. A machine checks in every
            // 30s: the machines are read again while the page is up, so where each one stands — its row,
            // and what needs you — moves with it, as a machine's own page does. No event reports a
            // machine checking in, so this keeps its cadence whatever the control stream does — but
            // only while the app can be seen, backing off while reads fail (`ViewPoll`), and the app's
            // own runner snapshot takes each read instead of making its own (`RunnersModel.onRead`).
            .task {
                await runners.load()
                await ViewPoll.run(model, every: 15, inFlight: { 15 }) { await runners.load() }
            }
            .task { await self.model.agents?.reloadPools() }
            .task { await self.model.agents?.loadOwnKeys() }
            .task { await self.model.agents?.loadDeepSeekBalances() }
            .task { await self.model.sharedPools?.load() }
            .task(id: MachinesAndModelsLists.codexPoolIDs(model)) {
                for id in MachinesAndModelsLists.codexPoolIDs(self.model) { await self.model.sharedPools?.loadAccess(id) }
            }
        } else {
            ProgressView()
        }
    }

    /// One row, wrapped for the container it is in — the three-column `List`'s selection, or the
    /// compact row's own destination on Runners' stack. The row view is the same either way, and the
    /// managed runner's row carries its shared state label instead of the heartbeat's (D4).
    @ViewBuilder private func row(_ r: Runner, isManaged: Bool = false, separates: Bool = false) -> some View {
        let row = VStack(spacing: 6) {
            RunnerRow(runner: r, workspaces: model.runners?.agents(forRunner: r.id) ?? [],
                      latestVersion: model.runners?.latestVersion,
                      managed: ManagedRunnerLogic.row(runnerID: r.id, status: model.managedRunner?.status(for: r.id), l10n: l10n),
                      isManaged: isManaged,
                      updateAvailable: ManagedRunnerLogic.row(runnerID: r.id, status: model.managedRunner?.status(for: r.id)) != nil
                          && ManagedRunnerUpdateLogic.showsDot(model.managedRunner?.status(for: r.id)),
                      disclosure: rowNavigation == .push)
            if separates { Divider() }
        }
        switch rowNavigation {
        case .selection:
            row.tag(r.id)
        case .push:
            // A `Button`, not a `NavigationLink(value:)`: the link's disclosure indicator has no
            // usable hiding place on iOS 17/18 (see `AppModel.push`), so the row draws its own.
            // `Color.primary`, not `.primary`: a button's label otherwise inherits the accent tint,
            // and inside one `.primary` resolves to the tint too.
            Button { model.push(.runnerDetail(runnerID: r.id)) } label: {
                row.foregroundStyle(Color.primary)
            }
        }
    }

    /// The row to Model routing, where the model tiers are, as the web has it under Providers: it says how routing
    /// runs now — Off, or the Optimize For it routes by. A stack pushes the page; the three-column pane shows it in the
    /// detail, as a selected machine's record.
    private var modelRoutingSection: some View {
        Section {
            Button(action: openModelRouting) {
                LabeledContent {
                    HStack(spacing: 6) {
                        Text(ModelRouting.rowValue(model.user?.preferences, l10n: l10n)).foregroundStyle(Color.secondary)
                        Image(systemName: "chevron.right").foregroundStyle(.tertiary)
                    }
                } label: {
                    Label(l10n.t(OrbitL10n.Settings.pageModelRouting), systemImage: "list.number")
                }
                .foregroundStyle(Color.primary)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("providers.modelRouting")
        } footer: {
            Text(l10n.t(OrbitL10n.Settings.modelRoutingDescription))
        }
    }

    private func openModelRouting() {
        if rowNavigation == .push {
            model.push(.settingsPage(.modelRouting))
        } else {
            model.nav.popRunnerPages()
            model.nav.replaceTop(with: .settingsPage(.modelRouting))
        }
    }

    private var title: String {
        switch part {
        case .all:       return AppSection.runners.title
        case .providers: return SettingsPage.providers.title
        }
    }

    /// Whether a Needs you line belongs to the half shown.
    private func shows(_ item: MachinesAndModels.Attention) -> Bool {
        switch part {
        case .all:       return true
        case .providers: return !item.isMachine
        }
    }

    /// A pool's page — and a DeepSeek key's — is pushed where the page is a stack's (iOS); the three-column
    /// pane shows records only.
    private var opensPools: Bool { rowNavigation == .push }

    /// A team's pools open for its members, who put keys and accounts of their own in; for a viewer they are off.
    private var poolsOff: Bool { readOnly && model.accounts.role < .member }

    /// Set up on an account that already has a machine or a workspace asks first (D3); a new account's
    /// one-click landing is unchanged.
    private var confirmsSetup: Bool {
        ManagedRunnerLogic.confirmsSetup(runnerCount: model.runners?.runners.count ?? 0,
                                         workspaceCount: model.agents?.items.count ?? 0)
    }

    /// Where the server's Set up answer lands: the managed runner's own machine page (D1) — pushed on
    /// a stack, selected in the three-column pane — with the machines read again so its row is there.
    private func openManagedRunner(_ id: String) {
        Task { await model.runners?.load() }
        if rowNavigation == .push {
            model.push(.runnerDetail(runnerID: id))
        } else {
            model.selectedRunnerID = id
        }
    }

    private func push(_ page: NavNode) { model.push(page) }

    /// Whether a Needs you line is the heartbeat saying a managed runner is offline: its shared state
    /// (Preparing, Asleep…) is shown instead, on its row.
    private func isManagedOffline(_ item: MachinesAndModels.Attention) -> Bool {
        guard case .offline(let runnerID) = item.kind else { return false }
        return ManagedRunnerLogic.row(runnerID: runnerID, status: model.managedRunner?.status(for: runnerID)) != nil
    }

    /// A line of Needs you, opened: the machine's record, the pool's page.
    private func openAttention(_ item: MachinesAndModels.Attention) {
        switch item.kind {
        case .offline(let runnerID), .noCliSignedIn(let runnerID), .updating(let runnerID):
            if rowNavigation == .selection {
                model.selectedRunnerID = runnerID
            } else {
                model.push(.runnerDetail(runnerID: runnerID))
            }
        case .poolUnavailable(let poolID, let own):
            model.push(own ? .accountPool(poolID: poolID) : .sharedPool(poolID: poolID))
        }
    }
}

/// How a `RunnersModel` list shows its load outcome, the way TasksView shows its own: a failed fetch
/// with nothing in hand says so with Retry instead of reading as an empty list, and rows left from an
/// earlier fetch stay up under a dismissible notice. `LoadFailureLogic.presentation` decides which, so
/// "No runners" / "No skills" only ever follows a fetch that succeeded. A list with something under
/// its rows — the runners lists' Add Runner — passes no empty title, and shows that instead.
private struct RunnersLoadOverlay: ViewModifier {
    @Environment(\.l10n) private var l10n
    let runners: RunnersModel
    /// Whether the list has no rows to show.
    let isEmpty: Bool
    let failedTitle: String
    let emptyTitle: String?
    let systemImage: String

    func body(content: Content) -> some View {
        let presentation = LoadFailureLogic.presentation(runners.loadState, isEmpty: isEmpty)
        return content
            // The notice sits where iOS 26 hangs the pull's spinner, and the phone's lists pull to
            // refresh (see `topInsetClearOfRefresh`).
            .topInsetClearOfRefresh {
                if presentation == .content(showsError: true), let error = runners.errorText {
                    HStack(spacing: 8) {
                        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                        Text(error).font(.orbitLabel).lineLimit(2)
                        Spacer(minLength: 0)
                        Button { runners.errorText = nil } label: { Image(systemName: "xmark") }
                            .buttonStyle(.borderless)
                            .accessibilityLabel(l10n.t(OrbitL10n.Sessions.composerDismissError))
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(Color.orange.opacity(0.12))
                }
            }
            .overlay {
                switch presentation {
                case .loading:
                    ContentUnavailableView(l10n.t(OrbitL10n.Common.loading), systemImage: systemImage)
                case .failed:
                    VStack(spacing: 10) {
                        ContentUnavailableView(failedTitle, systemImage: "wifi.exclamationmark",
                                               description: Text(runners.errorText ?? l10n.t(OrbitL10n.Sessions.listRequestFailed)))
                        Button(l10n.t(OrbitL10n.Common.retry)) { Task { await runners.load() } }
                    }
                case .empty:
                    if let emptyTitle {
                        ContentUnavailableView(emptyTitle, systemImage: systemImage)
                    }
                case .content:
                    EmptyView()
                }
            }
    }
}

/// The list's last card: Add Runner, and what it will ask of the new machine.
/// The managed runner above Machines & models' list on the Mac (`ManagedRunnerLogic.onboarding`). A Mac
/// list is a table that keeps its rows where they were when a row or a top inset that arrives after it
/// has drawn changes its height, so there the banner takes room of its own above the list; on iOS it is
/// the list's first section.
private struct ManagedRunnerAboveList: ViewModifier {
    let display: ManagedRunnerDisplay?
    let seatsTaken: String?
    let runnerID: String?
    let confirmsSetup: Bool
    let onEnsured: ((String) -> Void)?

    func body(content: Content) -> some View {
        #if os(macOS)
        VStack(spacing: 0) {
            if let display {
                ManagedRunnerBanner(display: display, runnerID: runnerID,
                                    confirmsSetup: confirmsSetup, onEnsured: onEnsured)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
            }
            if let seatsTaken {
                TeamSeatsTakenNote(text: seatsTaken)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 20)
                    .padding(.vertical, 8)
            }
            content
        }
        #else
        content
        #endif
    }
}

private struct RunnerAddSection: View {
    @Environment(\.l10n) private var l10n
    let add: () -> Void

    var body: some View {
        Section {
            Button(RunnerPageCopy.add(l10n), action: add)
                #if os(macOS)
                .buttonStyle(.link)
                #endif
        } footer: {
            Text(RunnerPageCopy.addFooter(l10n))
        }
    }
}

/// What both runners lists add around their rows: Add Runner's sheet; removing a runner, which asks
/// first in the words its own page's Remove card says.
private struct RunnerListEditing: ViewModifier {
    @Environment(\.l10n) private var l10n
    let runners: RunnersModel
    @Binding var addingRunner: Bool
    @Binding var pendingRemoval: Runner?
    @Environment(AppModel.self) private var model

    func body(content: Content) -> some View {
        content
            .sheet(isPresented: $addingRunner) { AddRunnerSheet() }
            .orbitConfirmation({ _ in removalTitle },
                               isPresented: removalAsked, presenting: pendingRemoval) { runner in
                Button(RunnerPageCopy.remove(l10n), role: .destructive) {
                    Task { await remove(runner) }
                }
                Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
            } message: { _ in
                Text(RunnerPageCopy.removeFooter(l10n))
            }
            .task { await runners.loadReleaseVersion() }
    }

    private var removalAsked: Binding<Bool> {
        Binding(get: { pendingRemoval != nil }, set: { if !$0 { pendingRemoval = nil } })
    }

    private var removalTitle: String {
        guard let runner = pendingRemoval else { return RunnerPageCopy.remove(l10n) }
        return l10n.t(OrbitL10n.Projects.runnerRemoveTitle, ["name": .text(RunnerPageFormat.displayName(runner, l10n: l10n))])
    }

    private func remove(_ runner: Runner) async {
        #if os(macOS)
        if let control = model.runnerControl, control.matchesLocalRunner(runner.id) {
            await control.unregister()
            return
        }
        #endif
        if let failure = await runners.delete(runner.id) { runners.errorText = failure }
    }
}

/// A drag in Edit: the rows move at once, and the server's order settles it.
@MainActor private func moveRunners(_ runners: RunnersModel, movable: [Runner], from source: IndexSet, to destination: Int) {
    var order = movable
    order.move(fromOffsets: source, toOffset: destination)
    let ids = order.map(\.id)
    Task { await runners.reorder(ids) }
}

/// One machine in the list (03-ios.png): its status dot and name, the bar of its slots in use at the end
/// of the line — or Offline; under it how many of them run and how many of its engines are signed out,
/// in amber, or where its engines stand (`MachinesAndModels.machineLine`); and, only when something needs a
/// person, the list's third line in amber or red — `RunnerAttention`'s, the line the web card and the
/// machine's own page say.
struct RunnerRow: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let runner: Runner
    /// The runner's workspaces: what its attention line is weighed against.
    var workspaces: [Agent] = []
    var latestVersion: String? = nil
    /// The account's managed runner, as its machine row shows it (D4): the shared short label in
    /// place of the heartbeat's Online/Offline, and the asleep line whole. Nil for every other runner,
    /// and with the feature off.
    var managed: ManagedRunnerRow? = nil
    var isManaged = false
    /// A newer build is available for the managed runner (`ManagedRunnerUpdateLogic.showsDot`).
    var updateAvailable = false
    /// Whether the row draws the disclosure a pushing row needs; a selection row has none.
    var disclosure = false
    var now = Date()
    #if os(iOS)
    /// Edit puts the list's own delete and move controls on the row, and a disclosure has no place
    /// beside them — the one a `NavigationLink` draws goes too.
    @Environment(\.editMode) private var editMode
    #endif

    var body: some View {
        let nowMs = RunnerPageFormat.nowMs(now)
        let items = RunnerAttention.runnerAttention(runner: runner, workspaces: workspaces, nowMs: nowMs,
                                                    latestVersion: latestVersion, l10n: l10n, team: model.accounts.team != nil)
        HStack(spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                mark
                    .alignmentGuide(.firstTextBaseline) { d in d[VerticalAlignment.center] + 5 }
                if isManaged {
                    Image(systemName: "cloud")
                        .foregroundStyle(Color.accentColor)
                        .accessibilityHidden(true)
                } else {
                    // Every other machine by the OS it reported (docs/mocks/machine-menu-icons, A).
                    MachineOSMark(runner: runner)
                }
                VStack(alignment: .leading, spacing: 2) {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(RunnerPageFormat.displayName(runner, l10n: l10n))
                            .lineLimit(1)
                        if updateAvailable {
                            // An older build is running: the machine row's update dot.
                            Circle()
                                .fill(Color.accentColor)
                                .frame(width: 7, height: 7)
                                .accessibilityLabel(RunnerPageCopy.managedUpdateRowTitle(l10n))
                                .accessibilityIdentifier("runner-update-dot")
                        }
                        Spacer(minLength: 8)
                        if let managed {
                            Text(managed.label)
                                .font(.orbitListSubtitle)
                                .foregroundStyle(managed.ink)
                                .lineLimit(1)
                        } else if let slots = RunnerPageFormat.slots(runner, now: now) {
                            RunnerSlotBar(slots: slots)
                                .alignmentGuide(.firstTextBaseline) { d in d[VerticalAlignment.center] + 4 }
                        } else if RunnerPageFormat.isOffline(runner, now: now) {
                            Text(RunnerPageCopy.offline(l10n))
                                .font(.orbitListSubtitle)
                                .foregroundStyle(Color.secondary)
                        }
                    }
                    if let assigned = TeamMachines.listLine(runner, l10n: l10n) {
                        Text(assigned)
                            .font(.orbitListSubtitle)
                            .foregroundStyle(Color.secondary)
                            .lineLimit(1)
                    }
                    // An asleep managed runner says when it wakes, whole — never cut to one line.
                    if let detail = managed?.detail {
                        Text(detail)
                            .font(.orbitListSubtitle)
                            .foregroundStyle(Color.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    } else if let line = MachinesAndModels.attentionLine(runner, items: items, l10n: l10n) {
                        // What needs a person takes the engines' summary's place on this line, only its
                        // words coloured — no triangle, no third line (docs/mocks/machines-list-quiet-attention, A).
                        let ink = RunnerInk.attention(RunnerPageFormat.listTone(items) ?? .warn)
                        (Text(line.lead) + Text(line.attention).foregroundColor(ink)
                            + Text(line.more.map { " " + $0 } ?? ""))
                            .font(.orbitListSubtitle)
                            .foregroundStyle(Color.secondary)
                            .lineLimit(2)
                    } else if runner.teamShared != true {
                        Text(MachinesAndModels.machineLine(runner, now: now, l10n: l10n))
                            .font(.orbitListSubtitle)
                            .foregroundStyle(Color.secondary)
                            .lineLimit(2)
                    }
                }
            }
            if showsDisclosure {
                RunnerChevron()
            }
        }
        .padding(.vertical, 2)
    }

    /// The state mark: the managed runner's shared tone — a spinner while it moves by itself, grey
    /// asleep, green ready, orange when it needs a person — else the heartbeat's dot.
    @ViewBuilder private var mark: some View {
        if let managed {
            if managed.tone == .progress {
                ProgressView().controlSize(.small)
            } else {
                Circle()
                    .fill(managed.ink)
                    .frame(width: 9, height: 9)
                    .padding(2.5)
                    .background(Circle().fill(managed.ink.opacity(0.2)))
            }
        } else {
            RunnerStatusDot(presence: RunnerPageFormat.presence(runner, now: now), ringed: true)
        }
    }

    private var showsDisclosure: Bool {
        #if os(iOS)
        disclosure && editMode?.wrappedValue.isEditing != true
        #else
        disclosure
        #endif
    }
}

extension ManagedRunnerRow {
    /// The row's ink for its tone: green ready, orange needing a person, grey everything that is
    /// merely asleep or on its way (asleep is never the colour of a fault).
    var ink: Color {
        switch tone {
        case .ready: return RunnerInk.green
        case .attention: return RunnerInk.amber
        case .idle, .progress: return Color.secondary
        }
    }
}

struct RunnerDetailView: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    /// The runner to show. The compact stack hands the page the id its own frame carries; the
    /// three-column detail passes nothing and reads the section's stack instead (the same frame).
    var runnerID: String? = nil

    var body: some View {
        // In the three-column shell the record's own pages — an engine's, its name's — take the
        // detail pane in its place, with a way back to it; a stack draws them as pushes of its own.
        switch runnerID == nil ? model.nav.path.last : nil {
        case .runnerEngine(let id, let engine)?:
            RunnerEnginePage(runnerID: id, engine: engine)
                .modifier(RunnerSubpageBack(runnerID: id))
        case .runnerName(let id)?:
            RunnerNamePage(runnerID: id)
                .teamAdminOnly()
                .modifier(RunnerSubpageBack(runnerID: id))
        case .settingsPage(.modelRouting)?:
            // Opened from the list's Model routing row, in place of a record.
            ModelRoutingPage().teamAdminOnly()
        default:
            record
        }
    }

    @ViewBuilder private var record: some View {
        if let runners = model.runners, let id = runnerID ?? model.selectedRunnerID,
           let r = runners.runner(id) {
            RunnerDetailContent(runners: runners, runner: r).id(r.id)
        } else {
            // A new account with no machine lands here: the welcome card (docs/mocks/new-user-onboarding).
            NoMachineWelcomeGate {
                ContentUnavailableView(l10n.t(OrbitL10n.Projects.runnerSelectPrompt), systemImage: "desktopcomputer",
                                       description: Text(l10n.t(OrbitL10n.Projects.runnerSelectHint)))
            }
        }
    }
}

/// The three-column pane's way back from a runner's own page to its record: the pane is no stack,
/// so it has no back button of its own. On macOS, uses an in-column back bar so it remains visible
/// in fullscreen when `WebWindowChromeModifier` hides the window toolbar.
private struct RunnerSubpageBack: ViewModifier {
    @Environment(\.l10n) private var l10n
    let runnerID: String
    @Environment(AppModel.self) private var model

    private var backTitle: String {
        if let runner = model.runners?.runner(runnerID) {
            let managedID = model.managedRunner?.display == nil ? nil : model.managedRunner?.status?.runnerId
            return RunnerPageFormat.displayName(runner, managedRunnerID: managedID, l10n: l10n)
        }
        return l10n.t(OrbitL10n.Common.back)
    }

    func body(content: Content) -> some View {
        #if os(macOS)
        VStack(alignment: .leading, spacing: 0) {
            MacSettingsSubpageBackBar(title: backTitle) { model.nav.pop() }
            content
        }
        #else
        content.toolbar {
            ToolbarItem(placement: .navigation) {
                Button { model.nav.pop() } label: {
                    Label(l10n.t(OrbitL10n.Common.back), systemImage: "chevron.backward")
                }
            }
        }
        #endif
    }
}

/// A runner's page (ios-detail.png), in the order the questions come: what it needs from me (Needs
/// Attention), how busy the machine is (Resources), how much it gets (Capacity), what it runs
/// (Engines), where (Workspaces), what it is (About This Runner) — and the two ways to be done with it, each on a card of its own that asks
/// first. iOS and macOS draw the same grouped form.
struct RunnerDetailContent: View {
    @Environment(\.l10n) private var l10n
    let runners: RunnersModel
    let runner: Runner
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.machineAccess) private var access
    #if os(macOS)
    @Environment(LaunchAtLoginModel.self) private var launchAtLogin: LaunchAtLoginModel?
    #endif
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var hSize
    #endif

    /// Max Concurrent's sheet (A1 centered hero stepper; auto-saves as it changes).
    @State private var editingMax = false
    /// Keep Free as the picker shows it; nil is Off. Saved as it changes.
    @State private var keepFree: Int?
    @State private var seeded = false
    @State private var choosingReserve = false
    @State private var confirmingRotate = false
    @State private var confirmingRemove = false
    /// The postponed Update card's Update Now… asks first (a runner without `self-update-now/v1`).
    @State private var confirmingUpdateNow = false
    /// A Fix with an agent press is on its way: its button holds until the list read after it.
    @State private var fixPressing = false
    /// The token a rotation just minted: shown on this page once, and gone with it.
    @State private var rotatedToken: String?
    @State private var notice: String?
    /// The form's drawn width, so its grouped cards take the Settings pages' web column (A26).
    @State private var formWidth: CGFloat = 0
    #if os(macOS)
    /// The one sign-in / add-account card open inside the Engines table on this machine.
    @State private var tableSignIn: String?
    #endif

    var body: some View {
        let now = Date()
        let workspaces = runners.agents(forRunner: runner.id)
        let offline = RunnerPageFormat.isOffline(runner, now: now)
        // When this machine is the account's managed runner: its state in the shared words, its
        // banner on top (D4), and — before it first reports — no readings or engines to show.
        let managed = managedRow
        let managedDisplay = self.managedDisplay
        let managedWaiting = managed.map {
            $0.kind != .available && (runner.version?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "").isEmpty
        } ?? false
        let items = RunnerAttention.runnerAttention(runner: runner, workspaces: workspaces,
                                                    nowMs: RunnerPageFormat.nowMs(now),
                                                    latestVersion: runners.latestVersion,
                                                    managed: isCloudMachine, l10n: l10n, team: access.inTeam)
            // The managed runner's heartbeat "offline" card is not repeated beside its shared state.
            .filter { !(managed != nil && $0.kind == .offline) }
        Form {
            head(now: now)
            if teamShared {
                TeamMachineSharedBySection(runner: runner)
                TeamMachinePowerSection(runnerID: runner.id)
            } else {
                sharedSection
                assignedSection
            }
            // The Team Cloud Machine has no sign-in to ask for: its Engines say which key is missing.
            if let managedDisplay, managedDisplay.kind != .available, !(teamShared && managedDisplay.kind == .modelUnavailable) {
                Section {
                    ManagedRunnerBanner(display: managedDisplay, runnerID: runner.id)
                }
                .disabled(teamShared ? !access.manages : !access.signsIn)
                .modifier(MachineFormColumn(minWidth: machineColumnMinWidth))
            }
            // A managed runner that has not reported yet has no release, readings or engines to show:
            // no Update card, and one quiet line where Resources and Engines would be.
            if managed != nil, let managedRunner = model.managedRunner?.model(for: runner.id) {
                if !teamShared || access.manages {
                    ManagedRunnerUpdateSection(managedRunner: managedRunner, onNotice: show)
                        .disabled(!access.signsIn)
                }
            } else if !managedWaiting, (!teamShared || access.manages), let latest = RunnerBetaHeld.held(runner.betaHeld) {
                // Held back from a newer beta by the account's Beta updates: that line, in the Update card's place.
                RunnerBetaHeldSection(latest: latest)
                    .disabled(!access.manages)
            } else if !managedWaiting, (!teamShared || access.manages), let card = RunnerPageFormat.updateCard(runner, now: now, l10n: l10n) {
                updateSection(card)
                    .disabled(!access.manages)
            }
            if !items.isEmpty, !teamShared || access.manages {
                attentionSection(items, now: now)
            }
            #if os(macOS)
            if let control = model.runnerControl, control.matchesLocalRunner(runner.id) {
                thisMacSection(control)
                    .disabled(!access.manages)
            }
            #endif
            if teamShared { enginesSection(offline: offline, now: now) }
            #if os(macOS)
            // The web's order: Resources, Engines, then Capacity. The iPhone keeps its own below.
            if managedWaiting {
                managedWaitingSection(RunnerPageCopy.resources(l10n))
                if !teamShared { managedWaitingSection(RunnerPageCopy.engines(l10n)) }
                capacitySection(now: now)
                    .disabled(!access.manages)
            } else {
                resourcesSection(workspaces, now: now)
                if !teamShared {
                    enginesSection(offline: offline, now: now)
                    memberLoginsSection
                }
                capacitySection(now: now)
                    .disabled(!access.manages)
            }
            #else
            if managedWaiting {
                managedWaitingSection(RunnerPageCopy.resources(l10n))
                capacitySection(now: now)
                    .disabled(!access.manages)
                if !teamShared { managedWaitingSection(RunnerPageCopy.engines(l10n)) }
            } else {
                resourcesSection(workspaces, now: now)
                capacitySection(now: now)
                    .disabled(!access.manages)
                if !teamShared {
                    enginesSection(offline: offline, now: now)
                    memberLoginsSection
                }
            }
            #endif
            Group {
                workspacesSection(workspaces)
                teamsSection
                aboutSection(now: now)
            }
            .disabled(!access.manages)
            // Orbit Cloud is part of the account: the server refuses both for it, so neither is offered. Nor is either to a
            // team's member or viewer, whom it refuses too.
            if !RunnerPageFormat.isManaged(runner), access.manages {
                rotateSection
                removeSection
            }
        }
        .formStyle(.grouped)
        .orbitRevealSurface()   // macOS: reveal the unified `orbitSurface` behind the grouped form
        #if os(macOS)
        // A26: the grouped Form's card is centred in its column; the rows take the Settings pages' web column, so the
        // card's edges land on the web's (305–1067 at 1100, 521–1351 at 1600).
        .environment(\.machineFormMinWidth, machineColumnMinWidth)
        // Measured on a frame that takes the panel's width whatever the rows ask for: the rows' minimum comes from this
        // number, so measuring the form itself left it stuck wide after a large step down.
        .frame(minWidth: 0, maxWidth: .infinity)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { formWidth = $0 }
        #endif
        .navigationTitle(RunnerPageFormat.displayName(runner, managedRunnerID: managedRow?.runnerID, l10n: l10n))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .runnerNotice(notice)
        .onAppear(perform: seed)
        .onChange(of: runner.minFreeDiskMb) { _, value in
            keepFree = RunnerPageFormat.keepFreeValue(value)
        }
        .onChange(of: keepFree) { _, value in
            guard seeded, value != RunnerPageFormat.keepFreeValue(runner.minFreeDiskMb) else { return }
            saveKeepFree(value)
        }
        .task {
            await runners.loadReleaseVersion()
            await runners.loadSessionCounts()
        }
        // A machine checks in every 30s: read it again while its page is up, so the page moves with it
        // — while the app can be seen (`ViewPoll`).
        .task(id: runner.id) {
            await runners.loadTeams(runner.id)
            await ViewPoll.run(model, every: 15, inFlight: { 15 }) {
                await runners.load()
                await runners.loadSessionCounts()
            }
        }
        // Resources asks again every heartbeat while the machine is online, once when it is not, and
        // never for a runner that reads none (MachineResources).
        .task(id: "\(runner.id)|\(offline)|\(MachineResources.reports(runner))") {
            guard MachineResources.reports(runner) else { return }
            await runners.loadResources(runner.id)
            guard !offline else { return }
            await ViewPoll.run(model, every: MachineResources.pollSeconds,
                               inFlight: { MachineResources.pollSeconds }) {
                await runners.loadResources(runner.id)
            }
        }
        .refreshable {
            await runners.load()
            await runners.loadSessionCounts()
        }
        .sheet(isPresented: $editingMax) { maxConcurrentSheet }
    }

    // MARK: sections, in the page's order

    /// The minimum width each grouped row takes so the form's card is the web's settings-column card (831 pt at a
    /// 1600-wide window, 763 at 1100; the grouped style draws 20 pt wider than a row's minimum). It follows the form
    /// down to the narrowest window, so the card never runs past the panel.
    private var machineColumnMinWidth: CGFloat {
        #if os(macOS)
        max(0, min(formWidth, SettingsMacColumn.width) - 69)
        #else
        0
        #endif
    }

    /// The machine, where it stands and what it is — the Codex pool page's head, with a machine for
    /// its mark. The managed runner's state is the shared short label (Asleep, never Offline), in its
    /// tone's colour.
    @ViewBuilder private func head(now: Date) -> some View {
        // The country its IP is in, ahead of the host and version.
        #if os(macOS)
        // The web's head ends with when the machine last checked in.
        let checkIn = RunnerPageFormat.lastCheckIn(runner, now: now, l10n: l10n).map { RunnerPageCopy.aboutLastCheckIn(l10n) + " " + $0 }
        #else
        let checkIn: String? = nil
        #endif
        let host = [RunnerPageFormat.location(runner, l10n: l10n), RunnerPageFormat.hostLine(runner, managed: isCloudMachine, l10n: l10n), checkIn]
            .compactMap { $0?.isEmpty == false ? $0 : nil }
            .joined(separator: RunnerPageCopy.lineSeparator(l10n))
        Section {
            #if os(macOS)
            // The web's head: the name, a status pill ("Online · 0 of 6 running") and the host line; no tile.
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 10) {
                    Text(RunnerPageFormat.displayName(runner, managedRunnerID: managedRow?.runnerID, l10n: l10n))
                        .font(.orbitMachineName)
                        .lineLimit(2)
                    HStack(spacing: 6) {
                        RunnerStatusDot(presence: RunnerPageFormat.presence(runner, now: now), size: 8)
                        if let managed = managedRow {
                            Text(managed.label).foregroundStyle(managed.ink)
                        } else {
                            Text(statusLine(now: now)).foregroundStyle(OrbitTokens.Palette.text1)
                        }
                    }
                    .font(.orbitMeta)
                    .padding(.horizontal, 10).padding(.vertical, 3)
                    .background(OrbitTokens.Palette.fillMuted, in: Capsule())
                    Spacer(minLength: 0)
                }
                if !host.isEmpty {
                    // The web's host line is 14pt further down than the name's line (owner ruling F, 2026-12-03).
                    Text(host).font(.orbitListSubtitle).foregroundStyle(OrbitTokens.Palette.text2)
                        .padding(.top, 8)
                }
            }
            .padding(.leading, -11)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
            #else
            HStack(spacing: 14) {
                RunnerMachineTile(presence: RunnerPageFormat.presence(runner, now: now), cloud: isCloudMachine)
                VStack(alignment: .leading, spacing: 2) {
                    Text(RunnerPageFormat.displayName(runner, managedRunnerID: managedRow?.runnerID, l10n: l10n))
                        .font(.title3.weight(.bold))
                        .lineLimit(2)
                    if let managed = managedRow {
                        Text(managed.label)
                            .font(.orbitListSubtitle)
                            .foregroundStyle(managed.ink)
                    } else {
                        Text(statusLine(now: now))
                            .font(.orbitListSubtitle)
                            .foregroundStyle(Color.secondary)
                    }
                    if !host.isEmpty {
                        Text(host)
                            .font(.orbitListSubtitle)
                            .foregroundStyle(Color.secondary)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 4)
            .listRowBackground(Color.clear)
            .listRowInsets(EdgeInsets(top: 0, leading: 0, bottom: 0, trailing: 0))
            #endif
        }
        .modifier(MachineFormColumn(minWidth: machineColumnMinWidth))
    }

    /// Under the head where other members' agents run on the machine too: what that means for a private session here.
    @ViewBuilder private var sharedSection: some View {
        if let notice = runner.sharedNotice {
            Section {
                Text(notice)
                    .font(.orbitListSubtitle)
                    .foregroundStyle(Color.secondary)
            }
            .modifier(MachineFormColumn(minWidth: machineColumnMinWidth))
        }
    }

    /// Whose this Cloud Machine is, in a team: a section every member reads.
    @ViewBuilder private var assignedSection: some View {
        if let whose = TeamMachines.whose(runner) {
            RunnerAssignedSection(runner: runner, whose: whose, runners: runners)
        }
    }

    /// Who has signed in here, for the team's owners and admins.
    @ViewBuilder private var memberLoginsSection: some View {
        if access.inTeam, access.manages, let logins = runner.memberLogins {
            RunnerMemberLoginsSection(logins: logins)
        }
    }

    private var teamShared: Bool { runner.teamShared == true }

    /// A Cloud Machine by its build and version: the reader's own, or in a team another member's or nobody's, whose managed
    /// status is not the reader's to read.
    private var isCloudMachine: Bool { managedRow != nil || runner.assignedTo != nil }

    /// The teams its person is in, on a machine of their own. Nothing for somebody in no team.
    @ViewBuilder private var teamsSection: some View {
        if let answer = runners.teams[runner.id], !answer.teams.isEmpty {
            RunnerTeamsSection(runnerID: runner.id, answer: answer, runners: runners)
        }
    }

    /// This machine as the managed runner's row, when it is the account's managed runner (D4): nil for
    /// any other runner, and with the feature off.
    private var managedRow: ManagedRunnerRow? {
        ManagedRunnerLogic.row(runnerID: runner.id, status: model.managedRunner?.status(for: runner.id), l10n: l10n)
    }

    /// The managed runner's shared display for this machine's page: nil for any other runner, and
    /// with the feature off.
    private var managedDisplay: ManagedRunnerDisplay? {
        guard let status = model.managedRunner?.status(for: runner.id), let id = status.runnerId,
              PublicID.storageKey(id) == PublicID.storageKey(runner.id) else { return nil }
        return ManagedRunnerLogic.display(status)
    }

    /// A managed runner that has not reported yet: one quiet sentence where a section would be, not
    /// controls for a machine still being started.
    private func managedWaitingSection(_ title: String) -> some View {
        Section {
            Text(ManagedRunnerCopy.notReported(l10n))
                .foregroundStyle(Color.secondary)
        } header: {
            RunnerSectionHeader(title)
        }
        .modifier(MachineFormColumn(minWidth: machineColumnMinWidth))
    }

    /// The Update card (board 4): a release this runner is behind, in the phase it reports — amber
    /// while it holds work back or restarts, and Updated for a day after. Later ▾ while draining;
    /// Change ▾ once postponed. Update Now… (`RunnerUpdateNowControl`) while available, draining or
    /// postponed for a runner that declares `self-update-now/v1`; one without it keeps the postponed
    /// card's Update Now…, which asks for Update Runner Now.
    /// One turn the update waits for: its session's title, and how long it has run when it says.
    /// The turn is the row the section's ForEach draws, so that closure holds no branch.
    private func updateTurnRow(_ turn: RunnerPageFormat.UpdateCard.Turn) -> some View {
        Button { openSession(turn.id) } label: {
            HStack(alignment: .firstTextBaseline) {
                Text(turn.title)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer(minLength: 8)
                if let running = turn.running {
                    Text(running)
                        .font(.orbitLabel)
                        .foregroundStyle(Color.secondary)
                        .lineLimit(1)
                }
                RunnerChevron()
            }
            .foregroundStyle(Color.primary)
            .contentShape(Rectangle())
        }
        .runnerRowButtonStyle()
    }

    @ViewBuilder private func updateSection(_ card: RunnerPageFormat.UpdateCard) -> some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .firstTextBaseline) {
                    Text(card.title)
                        .fontWeight(.semibold)
                    Spacer(minLength: 8)
                    Text(card.tag)
                        .font(.orbitLabel)
                        .foregroundStyle(card.warn ? RunnerInk.amber : Color.secondary)
                        .lineLimit(1)
                }
                if !card.body.isEmpty {
                    Text(card.body)
                        .foregroundStyle(Color.secondary)
                }
                if let label = card.progressLabel {
                    Text(label)
                        .font(.orbitLabel)
                        .foregroundStyle(Color.secondary)
                        .padding(.top, 4)
                    ProgressView(value: card.progress ?? 0)
                        .tint(RunnerInk.amber)
                }
            }
            .padding(.vertical, 4)
            .listRowBackground(card.warn ? Color.orange.opacity(0.08) : nil)
            // The turns it waits for (board 4): each opens its session.
            ForEach(card.turns, id: \.id) { turn in
                updateTurnRow(turn)
            }
            if card.phase == "available", RunnerUpdateNow.offered(runner) {
                RunnerUpdateNowControl(runnerID: runner.id, machine: RunnerPageFormat.displayName(runner, l10n: l10n),
                                       onNotice: show)
            }
            if card.phase == "draining" || card.phase == "postponed" {
                HStack(spacing: 8) {
                    RunnerUpdateLaterControl(runnerID: runner.id, version: runner.selfUpdate?.targetVersion,
                                             machine: RunnerPageFormat.displayName(runner, l10n: l10n),
                                             change: card.phase == "postponed")
                    if RunnerUpdateNow.offered(runner) {
                        RunnerUpdateNowControl(runnerID: runner.id, machine: RunnerPageFormat.displayName(runner, l10n: l10n),
                                               onNotice: show)
                    } else if card.phase == "postponed" {
                        Button(RunnerPageCopy.updateNow(l10n)) { confirmingUpdateNow = true }
                            .buttonStyle(.bordered)
                            .accessibilityIdentifier("runner-update-now")
                    }
                }
                .orbitConfirmation(RunnerPageCopy.runnerUpdateNowConfirmTitle(version: runner.selfUpdate?.targetVersion ?? "", l10n: l10n),
                                   isPresented: $confirmingUpdateNow) {
                    Button(RunnerPageCopy.updateNowConfirm(l10n)) { updateRunner() }
                    Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
                } message: {
                    Text(RunnerPageCopy.updateNowConfirmBody(l10n))
                }
            }
        }
        .modifier(MachineFormColumn(minWidth: machineColumnMinWidth))
    }

    /// A turn the Update card names: its conversation, after the Settings sheet comes down.
    private func openSession(_ id: String) {
        model.settingsPresented = false
        model.route(to: .session(id))
    }

    /// Only what needs a person, most severe first, each with what to do about it.
    @ViewBuilder private func attentionSection(_ items: [RunnerAttentionItem], now: Date) -> some View {
        Section {
            ForEach(items.indices, id: \.self) { index in
                let item = items[index]
                RunnerAttentionRow(item: item, detail: attentionText(item, now: now)) {
                    attentionAction(item)
                }
            }
        } header: {
            RunnerSectionHeader(RunnerPageCopy.needsAttention(l10n))
        }
        .modifier(MachineFormColumn(minWidth: machineColumnMinWidth))
    }

    /// The machine's CPU, memory and disk, each with its last hour (docs/mocks/runner-resource-monitor):
    /// three tiles side by side, stacked as rows on a phone.
    @ViewBuilder private func resourcesSection(_ workspaces: [Agent], now: Date) -> some View {
        let answer = runners.resources[runner.id]
        let section = MachineResources.section(runner: runner, answer: answer,
                                               workspaceDisk: RunnerAttention.runnerDisk(workspaces, forRunner: runner.id), now: now, l10n: l10n)
        let draw = { (tile: MachineResources.Tile) in
            RunnerResourceTile(tile: tile, line: section.showsLines
                ? MachineResources.line(answer?.samples ?? [], kind: tile.kind, endMs: section.endMs) : nil)
        }
        Section {
            #if os(iOS)
            if hSize == .compact {
                ForEach(section.tiles) { draw($0).padding(.vertical, 6) }
            } else {
                resourceTilesInARow(section, draw)
            }
            #else
            resourceTilesInARow(section, draw)
            #endif
        } header: {
            RunnerResourcesHeader(note: section.note, dot: section.dot)
                #if os(macOS)
                // Resources on the web's line, 2pt over where the form's own header gap puts it (owner ruling F).
                .padding(.top, -2)
                #endif
        }
        .modifier(MachineFormColumn(minWidth: machineColumnMinWidth))
    }

    private func resourceTilesInARow(_ section: MachineResources.Section,
                                     _ draw: @escaping (MachineResources.Tile) -> RunnerResourceTile) -> some View {
        HStack(alignment: .top, spacing: 16) {
            ForEach(section.tiles) { tile in
                if tile.kind != section.tiles.first?.kind { Divider() }
                draw(tile)
            }
        }
        #if os(macOS)
        // The web's tiles have their name 6pt further down from the card's top (owner ruling F, 2026-12-03).
        .padding(.top, 12)
        .padding(.bottom, 6)
        #else
        .padding(.vertical, 6)
        #endif
    }

    /// How much it is given: slots, saved when the stepper lets go; and the reserve under which task
    /// runs stop being sent here.
    @ViewBuilder private func capacitySection(now: Date) -> some View {
        Section {
            // A meter: the name, `3 of 16 running` (and ` · Q queued` in amber) and Edit on a line, a
            // two-segment bar under them (online only), amber once all are. Edit opens the sheet that
            // changes the limit.
            let slots = RunnerPageFormat.slots(runner, now: now)
            let landingJobs = RunnerPageFormat.landingJobs(runner, now: now)
            let limit = runner.maxConcurrent ?? 1
            VStack(alignment: .leading, spacing: 9) {
                HStack(alignment: .firstTextBaseline) {
                    Text(RunnerPageCopy.maxConcurrent(l10n))
                    Spacer(minLength: 8)
                    if let slots {
                        capacityValueLabel(active: slots.active, max: slots.max, queued: slots.queued)
                    } else {
                        Text(verbatim: "\(limit)")
                            .font(.orbitListSubtitle)
                            .foregroundStyle(Color.secondary)
                            .monospacedDigit()
                    }
                    if !teamShared || access.manages {
                        Button(RunnerPageCopy.edit(l10n)) {
                            editingMax = true
                        }
                        .buttonStyle(.borderless)
                        .accessibilityLabel("\(RunnerPageCopy.edit(l10n)) \(RunnerPageCopy.maxConcurrent(l10n))")
                    }
                }
                if let slots {
                    RunnerGauge(fraction: slots.fraction,
                                tint: slots.full ? RunnerInk.full : Color.accentColor,
                                queuedFraction: slots.queuedFraction,
                                height: 7)
                    if let holdNote = slots.holdNote(l10n) {
                        Text(holdNote)
                            .font(.orbitListSubtitle)
                            .foregroundStyle(RunnerInk.amber)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                }
            }
            .padding(.vertical, slots == nil ? 0 : 4)
            if let landingJobs {
                VStack(alignment: .leading, spacing: 9) {
                    HStack(alignment: .firstTextBaseline) {
                        Text(RunnerPageCopy.landingJobs(l10n))
                        Spacer(minLength: 8)
                        capacityValueLabel(active: landingJobs.running,
                                           max: landingJobs.maxConcurrent,
                                           queued: landingJobs.queued)
                    }
                    RunnerGauge(fraction: landingJobs.fraction,
                                tint: landingJobs.full ? RunnerInk.full : Color.accentColor,
                                queuedFraction: landingJobs.queuedFraction,
                                height: 7)
                }
                .padding(.vertical, 4)
            }
            if teamShared && !access.manages {
                aboutRow(RunnerPageCopy.keepFree(l10n), RunnerAttention.keepFreeLabel(runner.minFreeDiskMb, l10n: l10n))
            } else {
                Picker(RunnerPageCopy.keepFree(l10n), selection: $keepFree) {
                    ForEach(RunnerPageFormat.keepFreeChoices(runner.minFreeDiskMb, l10n: l10n), id: \.label) { tier in
                        Text(tier.label).tag(tier.mb)
                    }
                }
                .pickerStyle(.menu)
            }
        } header: {
            RunnerSectionHeader(RunnerPageCopy.capacity(l10n))
        } footer: {
            VStack(alignment: .leading, spacing: 4) {
                Text(RunnerPageCopy.capacityFooter(l10n))
                TeamAdminOnlyNote()
            }
        }
        .modifier(MachineFormColumn(minWidth: machineColumnMinWidth))
    }

    @ViewBuilder private func capacityValueLabel(active: Int, max: Int, queued: Int) -> some View {
        HStack(spacing: 0) {
            Text(verbatim: RunnerPageCopy.runnerRunningOf(active: active, max: max, l10n: l10n))
                .foregroundStyle(Color.secondary)
            if queued > 0 {
                Text(verbatim: RunnerPageCopy.lineSeparator(l10n))
                    .foregroundStyle(Color.secondary)
                Text(verbatim: RunnerPageCopy.runnerQueuedCount(queued: queued, l10n: l10n))
                    .foregroundStyle(RunnerInk.amber)
            }
        }
        .font(.orbitListSubtitle)
        .monospacedDigit()
    }

    /// Max Concurrent's sheet (docs/mocks/ios-max-concurrent-sheet/02-board.png A1): content-fitted
    /// centered hero numeral flanked by circular −/+ buttons, saving automatically as it changes.
    private var maxConcurrentSheet: some View {
        let slots = RunnerPageFormat.slots(runner, now: Date())
        return MaxConcurrentSheet(
            initialLimit: runner.maxConcurrent ?? 1,
            range: RunnerPageFormat.maxConcurrentRange(ceiling: runner.maxConcurrentCeiling),
            activeRunning: slots?.active,
            queued: slots?.queued
        ) { value in
            saveMaxConcurrent(value)
        }
        #if os(iOS)
        .preferredColorScheme(model.preferredColorScheme)
        #endif
    }

    /// What it runs: each engine — a row that opens the engine's page — and the two presses that act
    /// on all of them.
    @ViewBuilder private func enginesSection(offline: Bool, now: Date) -> some View {
        Section {
            if teamShared {
                TeamMachineEngineRows(runner: runner)
            } else {
                if runner.engines == nil {
                    Text(l10n.t(OrbitL10n.Projects.runnerEnginesNotReported))
                        .foregroundStyle(Color.secondary)
                }
                // Cursor CLI's row once a runner of the account knows it — on this machine too if it predates it.
                ForEach(RunnerPageFormat.engines(runner, fleet: runners.runners)) { health in
                    engineRow(health, offline: offline, now: now)
                }
            }
            // Every engine on the machine at once: an owner's or admin's in a team.
            if !offline, access.manages {
                Button(RunnerPageCopy.updateEnginesNow(l10n)) { updateEngines() }
                    .disabled(RunnerPageFormat.engineUpdateInFlight(runner.install))
                let relay = RunnerPageFormat.updateRelayLines(runner.install, l10n: l10n)
                if !relay.isEmpty {
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(Array(relay.enumerated()), id: \.offset) { _, line in
                            Text(line.text)
                                .font(.orbitLabel)
                                .foregroundStyle(line.failed ? RunnerInk.red : Color.secondary)
                        }
                    }
                }
                // A failed line: an agent can be sent to fix it, under the report
                // (docs/mocks/engine-update-fix-with-agent/03-mobile.png).
                if let fix = RunnerAgentFixLogic.engineUpdateState(runner, l10n: l10n) {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 12) {
                            RunnerAgentFixButton(state: fix, pressing: fixPressing) {
                                fixWithAnAgent(RunnerAgentFixTarget(kind: .engineUpdateFailed, engine: nil))
                            }
                            #if os(macOS)
                            if runner.install?.mode == "update",
                               runner.install?.status == "done" || runner.install?.status == "failed" {
                                Button(l10n.t(OrbitL10n.Common.dismiss)) { dismissEngineUpdate() }
                                    .linkButtonStyle()
                                    .font(.orbitLabel)
                            }
                            #endif
                        }
                        RunnerAgentFixLine(state: fix) { openSession($0) }
                    }
                } else {
                    #if os(macOS)
                    if runner.install?.mode == "update",
                       runner.install?.status == "done" || runner.install?.status == "failed" {
                        Button(l10n.t(OrbitL10n.Common.dismiss)) { dismissEngineUpdate() }
                            .linkButtonStyle()
                            .font(.orbitLabel)
                    }
                    #endif
                }
                Button(RunnerPageCopy.refreshModelLists(l10n)) { refreshModels() }
            }
            #if os(macOS)
            // The web's card foot: the account's API keys as the other way to run the engines above.
            if access.manages && !teamShared { EngineKeysFootView(runner: runner) }
            #endif
        } header: {
            RunnerSectionHeader(RunnerPageCopy.engines(l10n),
                                trailing: RunnerPageFormat.enginesNote(runner, now: now, l10n: l10n))
        } footer: {
            // A machine blocked for the Claude region says why under its engines, and where Claude's
            // connection came out (board 03's group footnote) — not that a session spends a
            // subscription signed in here, which its Claude ones don't.
            if teamShared {
                Text(l10n.t(OrbitL10n.Settings.teamMachineEnginesNote))
            } else if let region = RunnerPageFormat.claudeRegionNote(runner, now: now, l10n: l10n) {
                ClaudeRegionNoteView(region: region, offline: offline)
            } else if access.inTeam {
                VStack(alignment: .leading, spacing: 4) {
                    Text(TeamMachines.signInsNote)
                    if offline { Text(RunnerPageCopy.enginesOfflineFooter(l10n)) }
                }
            } else {
                Text(RunnerPageFormat.enginesFooter(runner, fleet: runners.runners, offline: offline, l10n: l10n))
            }
        }
        .modifier(MachineFormColumn(minWidth: machineColumnMinWidth))
        .task { if teamShared { await model.agents?.loadOwnKeys() } }
    }

    /// Where it runs: each workspace and how many of its sessions are running. A row opens the
    /// workspace's sessions; with none yet, the way in is a session (board rule 12).
    @ViewBuilder private func workspacesSection(_ workspaces: [Agent]) -> some View {
        Section {
            if workspaces.isEmpty {
                Text(MachineSetupCopy.machineEmptyHere(machine: RunnerPageFormat.displayName(runner, l10n: l10n), l10n: l10n))
                    .foregroundStyle(Color.secondary)
                if !teamShared || access.manages {
                    Button(MachineSetupCopy.startASession(l10n)) { startSession() }
                }
            }
            ForEach(RunnerPageFormat.listedWorkspaces(workspaces, counts: runners.sessionCounts)) { workspace in
                let row = RunnerWorkspaceRow(workspace: workspace, runnerID: runner.id,
                                             running: RunnerPageFormat.runningCount(workspace, counts: runners.sessionCounts))
                if teamShared && !access.manages {
                    row
                } else {
                    Button { openWorkspace(workspace.id) } label: {
                        row
                            .foregroundStyle(Color.primary)
                            .contentShape(Rectangle())
                    }
                    .runnerRowButtonStyle()
                }
            }
            // One more workspace on this machine (docs/mocks/new-workspace-form/02-apple-entry, owner A). With none yet,
            // Start a session above is the way to its first.
            if !workspaces.isEmpty, model.accounts.manages {
                Button { newWorkspace() } label: {
                    Label(NewWorkspaceCopy.newWorkspace(l10n), systemImage: "plus.circle")
                        .foregroundStyle(Color.accentColor)
                        .contentShape(Rectangle())
                }
                .runnerRowButtonStyle()
                .accessibilityIdentifier("machine-new-workspace")
            }
        } header: {
            RunnerSectionHeader(RunnerPageCopy.workspaces(l10n),
                                trailing: workspaces.isEmpty ? nil : "\(workspaces.count)")
        } footer: {
            if !workspaces.isEmpty, model.accounts.manages {
                Text(MachineSetupCopy.runnerWorkspacesTap(l10n))
            }
        }
        .modifier(MachineFormColumn(minWidth: machineColumnMinWidth))
    }

    #if os(macOS)
    /// Inline local-Mac controls + drill-down to Settings → This Mac (At login, proxy, logs)
    /// when this runner record belongs to the Mac running Orbit.
    @ViewBuilder private func thisMacSection(_ control: RunnerControl) -> some View {
        let statusLine = LocalRunnerStatus.line(
            hasConfig: control.hasLocalRunner,
            installed: control.serviceInstalled,
            status: control.status
        , l10n: l10n)
        let proxySummary = control.proxyConfig.isEnabled
            ? l10n.t(OrbitL10n.Projects.runnerLocalProxyOn, ["url": .text(control.proxyConfig.redactedDisplayURL)])
            : l10n.t(OrbitL10n.Projects.runnerLocalProxyOff)
        let startupSummary: String = {
            if let login = launchAtLogin {
                let state = login.isEnabled ? l10n.t(OrbitL10n.Common.on) : l10n.t(OrbitL10n.Common.off)
                return l10n.t(OrbitL10n.Projects.runnerLocalLoginSummary, ["state": .text(state), "proxy": .text(proxySummary)])
            }
            return proxySummary
        }()
        Section {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(l10n.t(OrbitL10n.Projects.runnerLocalBackground))
                    if control.installing {
                        HStack(spacing: 6) {
                            ProgressView().controlSize(.mini)
                            Text(control.enrollStage ?? l10n.t(OrbitL10n.Projects.runnerLocalSettingUp))
                                .font(.orbitListSubtitle)
                                .foregroundStyle(Color.secondary)
                        }
                    } else if let failure = control.installError {
                        Text(failure)
                            .font(.orbitListSubtitle)
                            .foregroundStyle(RunnerInk.amber)
                    } else if let message = control.message {
                        Text(message)
                            .font(.orbitListSubtitle)
                            .foregroundStyle(Color.secondary)
                    } else {
                        Text(l10n.t(OrbitL10n.Projects.runnerLocalBackgroundHint))
                            .font(.orbitListSubtitle)
                            .foregroundStyle(Color.secondary)
                    }
                }
                Spacer(minLength: 8)
                HStack(spacing: 7) {
                    if control.installError != nil {
                        Button(l10n.t(OrbitL10n.Projects.runnerLocalTryAgain)) { Task { await control.installService() } }
                            .buttonStyle(MacWebButtonStyle(small: true))
                            .disabled(control.isBusy)
                    } else {
                        Button { Task { await control.start() } } label: {
                            Label(l10n.t(OrbitL10n.Common.menuBarStart), systemImage: "play.fill")
                        }
                        .buttonStyle(MacWebButtonStyle(small: true))
                        .disabled(control.status.running || control.isBusy)
                    }
                    Button { Task { await control.stop() } } label: {
                        Label(l10n.t(OrbitL10n.Common.menuBarStop), systemImage: "stop.fill")
                    }
                    .buttonStyle(MacWebButtonStyle(small: true))
                    .disabled(!control.status.running || control.isBusy)

                    Button { Task { await control.restart() } } label: {
                        Label(l10n.t(OrbitL10n.Common.menuBarRestart), systemImage: "arrow.clockwise")
                    }
                    .buttonStyle(MacWebButtonStyle(small: true))
                    .disabled(!control.serviceInstalled || control.isBusy)
                }
            }
            .task(id: runner.id) {
                await control.refreshTrayStatus()
                await launchAtLogin?.refresh()
            }

            Button { model.openSettings(page: .thisMac) } label: {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(l10n.t(OrbitL10n.Projects.runnerLocalStartupTitle))
                        Text(l10n.t(OrbitL10n.Projects.runnerLocalStartupHint))
                            .font(.orbitListSubtitle)
                            .foregroundStyle(Color.secondary)
                    }
                    Spacer(minLength: 8)
                    Text(startupSummary)
                        .font(.orbitListSubtitle)
                        .foregroundStyle(Color.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    RunnerChevron()
                }
                .foregroundStyle(Color.primary)
                .contentShape(Rectangle())
            }
            .runnerRowButtonStyle()
        } header: {
            RunnerSectionHeader(l10n.t(OrbitL10n.Macos.thisMac), trailing: statusLine)
        }
        .modifier(MachineFormColumn(minWidth: machineColumnMinWidth))
    }
    #endif

    /// What it is. The name is a page of its own; the rest is read-only.
    @ViewBuilder private func aboutSection(now: Date) -> some View {
        Section {
            if access.manages {
                Button { model.push(.runnerName(runnerID: runner.id)) } label: {
                    HStack {
                        Text(RunnerPageCopy.aboutName(l10n))
                        Spacer(minLength: 8)
                        Text(RunnerPageFormat.displayName(runner, l10n: l10n))
                            .foregroundStyle(Color.secondary)
                            .lineLimit(1)
                        RunnerChevron()
                    }
                    .foregroundStyle(Color.primary)
                    .contentShape(Rectangle())
                }
                .runnerRowButtonStyle()
            } else {
                aboutRow(RunnerPageCopy.aboutName(l10n), RunnerPageFormat.displayName(runner, l10n: l10n))
            }
            // A managed runner never installs a release into itself: Orbit replaces its image.
            let lastUpdate = !isCloudMachine ? RunnerPageFormat.lastUpdate(runner, l10n: l10n) : nil
            #if os(macOS)
            aboutRow(RunnerPageCopy.aboutVersion(l10n),
                     RunnerPageFormat.versionValue(runner, latest: runners.latestVersion, managed: isCloudMachine, l10n: l10n),
                     details: [lastUpdate])
            #else
            // The release that waits takes a line of its own: beside the version it wraps on a phone.
            let version = RunnerPageFormat.versionParts(runner, latest: runners.latestVersion, managed: isCloudMachine, l10n: l10n)
            aboutRow(RunnerPageCopy.aboutVersion(l10n), version?.version, details: [lastUpdate, version?.waiting])
            #endif
            // Only while a release is waiting: a check with nothing newer to install is not offered, nor one for a beta
            // the account's Beta updates holds back.
            if RunnerPageFormat.isBehindLatest(runner, latest: runners.latestVersion), RunnerBetaHeld.held(runner.betaHeld) == nil, !teamShared,
               RunnerAttention.runnerCanUpdateNow(runner, nowMs: RunnerPageFormat.nowMs(now)) {
                Button(RunnerPageCopy.updateRunnerNow(l10n)) { updateRunner() }
            }
            aboutRow(RunnerPageCopy.aboutRunsAs(l10n), RunnerPageFormat.runsAsValue(runner, l10n: l10n),
                     details: [runner.runsAsRoot == true ? l10n.t(OrbitL10n.Settings.runnerRootNoBypassHere) : nil])
            aboutRow(RunnerPageCopy.aboutReposFolder(l10n), runner.reposRoot.map(RunnerPageFormat.tildePath))
            aboutRow(RunnerPageCopy.aboutHostname(l10n), runner.hostname)
            #if !os(macOS)
            // The Mac's head says it, as the web's does; a phone's has no room for it.
            aboutRow(RunnerPageCopy.aboutLastCheckIn(l10n), RunnerPageFormat.lastCheckIn(runner, now: now, l10n: l10n))
            #endif
            aboutRow(RunnerPageCopy.aboutRegistered(l10n), RunnerPageFormat.registered(runner, now: now, l10n: l10n))
        } header: {
            RunnerSectionHeader(RunnerPageCopy.about(l10n))
        }
        .modifier(MachineFormColumn(minWidth: machineColumnMinWidth))
    }

    private var isLocalMacRunner: Bool {
        #if os(macOS)
        return model.runnerControl?.matchesLocalRunner(runner.id) ?? false
        #else
        return false
        #endif
    }

    private var rotateFooterText: String {
        isLocalMacRunner
            ? l10n.t(OrbitL10n.Projects.runnerTokenRotateLocalBody)
            : RunnerPageCopy.rotateTokenFooter(l10n)
    }

    /// A new credential for the machine — asked first, and shown here once.
    private var rotateSection: some View {
        Section {
            Button(RunnerPageCopy.rotateToken(l10n)) { confirmingRotate = true }
                .orbitConfirmation(l10n.t(OrbitL10n.Projects.runnerTokenRotateTitle, ["machine": .text(RunnerPageFormat.displayName(runner, l10n: l10n))]),
                                   isPresented: $confirmingRotate) {
                    Button(l10n.t(OrbitL10n.Projects.runnerTokenRotateButton), role: .destructive) { rotate() }
                    Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
                } message: {
                    Text(rotateFooterText)
                }
            if let token = rotatedToken {
                Text(token)
                    .font(.orbitMono)
                    .textSelection(.enabled)
                Button(RunnerPageCopy.copy(l10n)) { copy(token) }
            }
        } footer: {
            Text(runnerStyledText(rotateFooterText, code: ["~/.orbit/config.json"]))
        }
        .modifier(MachineFormColumn(minWidth: machineColumnMinWidth))
    }

    /// Off the account, with its workspaces — asked first. For this Mac, disconnects the local
    /// LaunchAgent and removes `~/.orbit/config.json` together with the server record.
    private var removeSection: some View {
        Section {
            if isLocalMacRunner {
                Button(role: .destructive) { confirmingRemove = true } label: {
                    Text(l10n.t(OrbitL10n.Projects.runnerLocalDisconnectButton))
                        .frame(maxWidth: .infinity)
                }
                .orbitConfirmation(l10n.t(OrbitL10n.Projects.runnerLocalDisconnectTitle, ["name": .text(RunnerPageFormat.displayName(runner, l10n: l10n))]),
                                   isPresented: $confirmingRemove) {
                    Button(l10n.t(OrbitL10n.Projects.runnerLocalDisconnectConfirm), role: .destructive) { remove() }
                    Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
                } message: {
                    Text(l10n.t(OrbitL10n.Projects.runnerLocalDisconnectRemoves))
                }
            } else {
                Button(role: .destructive) { confirmingRemove = true } label: {
                    Text(RunnerPageCopy.remove(l10n))
                        .frame(maxWidth: .infinity)
                }
                .orbitConfirmation(l10n.t(OrbitL10n.Projects.runnerRemoveTitle, ["name": .text(RunnerPageFormat.displayName(runner, l10n: l10n))]),
                                   isPresented: $confirmingRemove) {
                    Button(RunnerPageCopy.remove(l10n), role: .destructive) { remove() }
                    Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
                } message: {
                    Text(RunnerPageCopy.removeFooter(l10n))
                }
            }
        } header: {
            Text(l10n.t(OrbitL10n.Settings.dangerZone)).foregroundStyle(.red)
        } footer: {
            if isLocalMacRunner {
                Text(runnerStyledText(l10n.t(OrbitL10n.Projects.runnerLocalDisconnectRemoves), code: ["~/.orbit/config.json"]))
            } else {
                Text(RunnerPageCopy.removeFooter(l10n))
            }
        }
        .modifier(MachineFormColumn(minWidth: machineColumnMinWidth))
    }

    // MARK: rows

    /// `Online · 4 of 12 running`, the status word in its colour.
    private func statusLine(now: Date) -> AttributedString {
        let word = RunnerPageFormat.statusWord(runner, now: now, l10n: l10n)
        return runnerLeadingWord(RunnerPageFormat.statusLine(runner, now: now, l10n: l10n), word: word,
                                 colour: word == RunnerPageCopy.online(l10n) ? RunnerInk.green : Color.secondary)
    }

    private func attentionText(_ item: RunnerAttentionItem, now: Date) -> AttributedString {
        runnerStyledText(RunnerPageFormat.attentionDetail(item, now: now, l10n: l10n),
                         strong: RunnerPageFormat.attentionNames(item),
                         code: RunnerPageFormat.attentionCode(item))
    }

    @ViewBuilder private func attentionAction(_ item: RunnerAttentionItem) -> some View {
        // Fix with an agent, on an engine not updating and a runner that can't update itself: after the
        // card's own press, before its dismissal; the line under the row says why it is greyed, or which
        // session is fixing it.
        let fix = RunnerAgentFixLogic.attentionState(runner, item: item)
        if let fix, let target = RunnerAgentFixLogic.target(item) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 12) {
                    if let action = item.action {
                        attentionButton(action)
                            .buttonStyle(RunnerCapsuleButtonStyle())
                    }
                    RunnerAgentFixButton(state: fix, pressing: fixPressing) { fixWithAnAgent(target) }
                        .disabled(!access.manages)
                    if let engine = RunnerPageFormat.updateWarningDismissEngine(item) {
                        Button(RunnerPageCopy.attentionDismissUntilNextRelease(
                            engine: RunnerPageFormat.engineName(engine), l10n: l10n)) { dismissUpdateWarning(engine) }
                            .linkButtonStyle()
                            .disabled(!access.manages)
                            .font(.orbitListSubtitle)
                            .padding(.top, 7)
                    }
                }
                RunnerAgentFixLine(state: fix) { openSession($0) }
            }
        } else if let action = item.action {
            // An engine not updating against a known latest can be dismissed until its next release,
            // beside Update Engines Now.
            if let engine = RunnerPageFormat.updateWarningDismissEngine(item) {
                HStack(spacing: 12) {
                    attentionButton(action)
                        .buttonStyle(RunnerCapsuleButtonStyle())
                    Button(RunnerPageCopy.attentionDismissUntilNextRelease(
                        engine: RunnerPageFormat.engineName(engine), l10n: l10n)) { dismissUpdateWarning(engine) }
                        .linkButtonStyle()
                        .disabled(!access.manages)
                        .font(.orbitListSubtitle)
                        .padding(.top, 7)
                }
            } else {
                attentionButton(action)
                    .buttonStyle(RunnerCapsuleButtonStyle())
            }
        }
    }

    /// In a team only its Sign In is a member's to press.
    private func attentionButton(_ action: RunnerAttentionAction) -> some View {
        attentionPress(action).disabled(!(action.kind == .signIn || access.manages))
    }

    @ViewBuilder private func attentionPress(_ action: RunnerAttentionAction) -> some View {
        switch action.kind {
        case .signIn:
            Button(RunnerPageCopy.signIn(l10n)) {
                model.push(.runnerEngine(runnerID: runner.id, engine: action.engine ?? ""))
            }
        case .repair:
            Button(RunnerPageCopy.repair(l10n)) { repair(action.workspaceId) }
        case .setReserve:
            Button(RunnerPageCopy.setAReserve(l10n)) { choosingReserve = true }
                // On the button that asks, so the panel opens against it rather than at the top of
                // the page.
                .orbitConfirmation(RunnerPageCopy.keepFree(l10n), isPresented: $choosingReserve) {
                    ForEach(RunnerAttention.keepFreeTiers(l10n).filter { $0.mb != nil }, id: \.label) { tier in
                        Button(tier.label) { keepFree = tier.mb }
                    }
                    Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
                } message: {
                    Text(RunnerPageCopy.capacityFooter(l10n))
                }
        case .copyCommand:
            Button { copy(action.command) } label: {
                Label(RunnerPageCopy.copyCommand(l10n), systemImage: "doc.on.doc")
            }
        case .updateEngines:
            Button(RunnerPageCopy.updateEnginesNow(l10n)) { updateEngines() }
                .disabled(RunnerPageFormat.engineUpdateInFlight(runner.install))
        case .updateRunner:
            Button(RunnerPageCopy.updateRunnerNow(l10n)) { updateRunner() }
        case .checkRegion:
            Button(ClaudeRegionCopy.checkAgainTitle(l10n)) { checkRegion() }
                .disabled(runners.regionChecking.contains(runner.id))
        }
    }

    /// An engine the machine has opens its page, as does one it lacks whose page installs it; any other is
    /// only a line.
    @ViewBuilder private func engineRow(_ health: RunnerEngineHealth, offline: Bool, now: Date) -> some View {
        #if os(macOS)
        RunnerEngineTableRow(runners: runners, health: health, runner: runner, offline: offline, now: now,
                             open: health.engine != "dsh" && RunnerEngineRow.opensPage(health, runner: runner)
                                ? { model.push(.runnerEngine(runnerID: runner.id, engine: health.engine)) } : nil,
                             show: { show($0) },
                             sharedSignIn: $tableSignIn,
                             openSession: { openSession($0) })
        #else
        let row = RunnerEngineRow(health: health, runner: runner, offline: offline, now: now)
        if RunnerPageFormat.claudeRegionBlocked(runner, engine: health.engine) {
            // Check Again stands where Sign In would (board 03), and is a press of its own: the row's
            // push and the check are siblings, so neither takes the other's tap.
            VStack(alignment: .leading, spacing: 0) {
                if RunnerEngineRow.opensPage(health, runner: runner) {
                    Button { model.push(.runnerEngine(runnerID: runner.id, engine: health.engine)) } label: {
                        row.foregroundStyle(Color.primary)
                            .contentShape(Rectangle())
                    }
                    .runnerRowButtonStyle()
                } else {
                    row
                }
                Button(ClaudeRegionCopy.checkAgainTitle(l10n)) { checkRegion() }
                    .buttonStyle(RunnerCapsuleButtonStyle())
                    .disabled(offline || !access.manages || runners.regionChecking.contains(runner.id))
                    .padding(.leading, RunnerEngineRow.textInset)
                    .padding(.bottom, 4)
            }
        } else if DshRuntime.offersAddKey(health, runner: runner), let base = model.baseURL {
            // DeepSeek Harness runs on the account's DeepSeek keys: Add key opens the web's form for one, a
            // press of its own beside the row's push. The keys are the account's, so offline doesn't hold it.
            VStack(alignment: .leading, spacing: 0) {
                Button { model.push(.runnerEngine(runnerID: runner.id, engine: health.engine)) } label: {
                    row.foregroundStyle(Color.primary)
                        .contentShape(Rectangle())
                }
                .runnerRowButtonStyle()
                // The API keys list's "+ Add key": a blue text link, not a capsule (provider-engine-decoupling board).
                Button { openURL(base.appendingPathComponent("providers/new/\(DshRuntime.keyPreset)")) } label: {
                    Label(DshRuntime.addKeyWords(l10n), systemImage: "plus")
                        .font(.orbitListSubtitle)
                        .foregroundStyle(Color.accentColor)
                }
                    .buttonStyle(.borderless)
                    .disabled(!access.manages)
                    .padding(.leading, RunnerEngineRow.textInset)
                    .padding(.bottom, 4)
            }
        } else if RunnerEngineRow.opensPage(health, runner: runner) {
            Button { model.push(.runnerEngine(runnerID: runner.id, engine: health.engine)) } label: {
                row.foregroundStyle(Color.primary)
                    .contentShape(Rectangle())
            }
            .runnerRowButtonStyle()
        } else {
            row
        }
        #endif
    }

    /// A label and its value; `details` says more about the value, under the label on the Mac and across
    /// the row on a phone.
    @ViewBuilder private func aboutRow(_ label: String, _ value: String?, details: [String?] = []) -> some View {
        let lines = details.compactMap { $0 }
        if let value, !value.isEmpty {
            if lines.isEmpty {
                LabeledContent(label, value: value)
            } else {
                #if os(macOS)
                // Not LabeledContent: in a narrow window it drops a long value under the label.
                HStack(alignment: .firstTextBaseline, spacing: 16) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(label)
                        aboutDetails(lines)
                    }
                    .layoutPriority(1)
                    Spacer(minLength: 0)
                    Text(value)
                        .foregroundStyle(Color.secondary)
                        .multilineTextAlignment(.trailing)
                }
                #else
                VStack(alignment: .leading, spacing: 2) {
                    LabeledContent(label, value: value)
                    aboutDetails(lines)
                }
                #endif
            }
        }
    }

    private func aboutDetails(_ lines: [String]) -> some View {
        ForEach(lines, id: \.self) { line in
            Text(line)
                .font(.orbitListSubtitle)
                .foregroundStyle(Color.secondary)
        }
    }

    // MARK: presses

    private func seed() {
        guard !seeded else { return }
        keepFree = RunnerPageFormat.keepFreeValue(runner.minFreeDiskMb)
        seeded = true
    }

    private func saveMaxConcurrent(_ value: Int) {
        let id = runner.id
        Task {
            guard let failure = await runners.setMaxConcurrent(id, value) else { return }
            show(failure)
        }
    }

    private func saveKeepFree(_ value: Int?) {
        let id = runner.id
        Task {
            guard let failure = await runners.setKeepFree(id, value) else { return }
            keepFree = RunnerPageFormat.keepFreeValue(runners.runner(id)?.minFreeDiskMb)
            show(failure)
        }
    }

    private func updateEngines() {
        let id = runner.id
        Task {
            if let failure = await runners.updateEngines(id) { show(failure) }
        }
    }

    #if os(macOS)
    private func dismissEngineUpdate() {
        let id = runner.id
        Task {
            if let failure = await runners.cancelInstall(id) { show(failure) }
        }
    }
    #endif

    private func dismissUpdateWarning(_ engine: String) {
        let id = runner.id
        Task {
            if let failure = await runners.dismissEngineUpdateWarning(id, engine: engine) { show(failure) }
        }
    }

    /// One press, no sheet: the session starts and the list read after it turns the button into the
    /// fixing line; the page stays where it is. A refusal is the server's own sentence.
    private func fixWithAnAgent(_ target: RunnerAgentFixTarget) {
        let id = runner.id
        fixPressing = true
        Task {
            if let failure = await runners.fixAttention(id, target: target) {
                show("\(RunnerPageCopy.agentFixFailed(l10n)) — \(failure)")
            }
            fixPressing = false
        }
    }

    private func refreshModels() {
        let id = runner.id
        Task {
            show(await runners.refreshModels(id)
                 ?? l10n.t(OrbitL10n.Projects.machineModelsRefreshing))
        }
    }

    private func updateRunner() {
        let id = runner.id
        Task {
            show(await runners.updateRunner(id) ?? RunnerPageCopy.updateRunnerRequested(l10n))
        }
    }

    /// Check again (docs/claude-region-check-contract.md §7): the press holds until the check it asked
    /// for has come back (`RunnersModel.checkRegion`).
    private func checkRegion() {
        let id = runner.id
        Task {
            if let failure = await runners.checkRegion(id) {
                show("\(ClaudeRegionCopy.checkFailed(l10n)) — \(failure)")
            }
        }
    }

    private func repair(_ workspaceID: String?) {
        guard let workspaceID else { return }
        Task {
            if let failure = await runners.repair(workspaceID) { show(failure) }
        }
    }

    private func rotate() {
        let id = runner.id
        Task {
            #if os(macOS)
            if let control = model.runnerControl, control.matchesLocalRunner(id) {
                switch await control.rotateLocalToken(using: runners, runnerID: id) {
                case .updatedAndRestarted:
                    rotatedToken = nil
                    show(l10n.t(OrbitL10n.Projects.runnerTokenRotatedRestarted))
                case .updatedNotRunning:
                    rotatedToken = nil
                    show(l10n.t(OrbitL10n.Projects.runnerTokenRotatedSaved))
                case .writeFailed(let token, let reason):
                    rotatedToken = token
                    show(l10n.t(OrbitL10n.Projects.runnerTokenRotatedWriteFailed, ["reason": .text(reason)]))
                case .failed(let reason):
                    show(reason)
                }
                return
            }
            #endif
            switch await runners.rotateToken(id) {
            case .success(let token): rotatedToken = token
            case .failure(let failure): show(failure.reason)
            }
        }
    }

    private func remove() {
        let id = runner.id
        Task {
            #if os(macOS)
            if let control = model.runnerControl, control.matchesLocalRunner(id) {
                await control.unregister()
                model.openSettings(page: .thisMac)
                return
            }
            #endif
            if let failure = await runners.delete(id) {
                show(failure)
            } else {
                #if os(macOS)
                if let next = runners.runners.first(where: { $0.id != id }) {
                    model.selectedRunnerID = next.id
                } else {
                    model.openSettings(page: .general)
                }
                #else
                dismiss()
                #endif
            }
        }
    }

    /// Its sessions are the workspace's own list, under Settings on a phone: the sheet comes down
    /// first, then the workspace opens the way its drawer row opens it.
    private func openWorkspace(_ id: String) {
        model.settingsPresented = false
        model.openAgent(id)
    }

    /// New workspace on this machine: its new session page with the setup card, after the Settings sheet comes down.
    private func newWorkspace() {
        model.openNewWorkspace(runner.id)
    }

    /// Start a session: this machine's new session page, after the Settings sheet comes down.
    private func startSession() {
        model.settingsPresented = false
        model.startSession(onMachine: runner.id)
    }

    private func copy(_ text: String?) {
        guard let text else { return }
        PlatformPasteboard.copyString(text)
        PlatformHaptics.success()
        show(l10n.t(OrbitL10n.Sessions.transcriptCopied))
    }

    private func show(_ text: String) {
        notice = text
        Task {
            try? await Task.sleep(for: .seconds(3))
            if notice == text { notice = nil }
        }
    }
}

#if os(macOS)
/// The foot of a machine's Engines card (web's `EngineKeysFooter`): a tag, one sentence about the account's
/// API keys, and a press to Connect a provider (the web's form) or Manage the keys.
private struct EngineKeysFootView: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    @Environment(\.openURL) private var openURL
    let runner: Runner

    var body: some View {
        let foot = EngineKeysFooter.make(keys: model.agents?.ownKeys ?? [], runner: runner, l10n: l10n)
        HStack(alignment: .center, spacing: 14) {
            Text(foot.tag)
                .font(.orbitCaps)
                .textCase(.uppercase)
                .tracking(0.66)
                .foregroundStyle(Color.secondary)
            (Text(foot.lead).fontWeight(.semibold).foregroundStyle(Color.primary) + Text(" " + foot.rest))
                .font(.orbitLabel)
                .foregroundStyle(Color.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button(foot.button) { press(foot) }
                .controlSize(.small)
        }
        .task { await model.agents?.loadOwnKeys() }
    }

    private func press(_ foot: EngineKeysFooter) {
        if foot.hasKeys {
            model.push(.settingsPage(.providers))
        } else if let base = model.baseURL {
            openURL(base.appendingPathComponent("providers/new"))
        }
    }
}
#endif

/// Max Concurrent's sheet (docs/mocks/ios-max-concurrent-sheet/02-board.png, A1): a content-fitted
/// sheet with the adjustable numeral as the centerpiece between circular −/+ buttons. Changes save
/// automatically after a short settle (and flush on dismiss so a fast swipe never drops a press).
private struct MaxConcurrentSheet: View {
    @Environment(\.l10n) private var l10n
    let range: ClosedRange<Int>
    let activeRunning: Int?
    let queued: Int?
    let onCommit: (Int) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var draft: Int
    @State private var lastCommitted: Int
    @State private var saveTask: Task<Void, Never>?
    #if os(iOS)
    @State private var contentHeight: CGFloat = 260
    @State private var detent: PresentationDetent = .height(260)

    private var fitted: PresentationDetent {
        .height(max(contentHeight, 220))
    }
    #endif

    init(initialLimit: Int, range: ClosedRange<Int>, activeRunning: Int?, queued: Int? = nil, onCommit: @escaping (Int) -> Void) {
        let clamped = min(range.upperBound, max(range.lowerBound, initialLimit))
        self.range = range
        self.activeRunning = activeRunning
        self.queued = queued
        self.onCommit = onCommit
        _draft = State(initialValue: clamped)
        _lastCommitted = State(initialValue: clamped)
    }

    var body: some View {
        #if os(iOS)
        ScrollView {
            sheetBody
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { measured in
                    contentHeight = measured
                }
        }
        .scrollBounceBehavior(.basedOnSize)
        .presentationDetents([fitted, .large], selection: $detent)
        .presentationDragIndicator(.visible)
        .onChange(of: fitted) { _, now in
            if detent != .large { detent = now }
        }
        .onDisappear(perform: flushSave)
        #else
        sheetBody
            .frame(width: 340)
            .fixedSize(horizontal: false, vertical: true)
            .onDisappear(perform: flushSave)
        #endif
    }

    private var sheetBody: some View {
        let warning = RunnerPageFormat.maxConcurrentNote(limit: draft, active: activeRunning, l10n: l10n)
        return VStack(spacing: 0) {
            ZStack {
                Text(RunnerPageCopy.maxConcurrent(l10n))
                    .font(.headline)
                HStack {
                    Spacer()
                    Button { dismiss() } label: {
                        Image(systemName: "xmark")
                            .font(.orbitListSubtitle.weight(.semibold))
                            .foregroundStyle(Color.primary)
                            .frame(width: 32, height: 32)
                            .background(Color.primary.opacity(0.08), in: Circle())
                            .frame(width: 44, height: 44)
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(l10n.t(OrbitL10n.Common.done))
                    #if os(macOS)
                    .keyboardShortcut(.cancelAction)
                    #endif
                }
            }
            .padding(.bottom, 12)

            HStack(spacing: 28) {
                stepButton(symbol: "minus", label: RunnerPageCopy.maxConcurrentDecrease(l10n),
                           disabled: draft <= range.lowerBound) {
                    step(-1)
                }
                Text(verbatim: "\(draft)")
                    .font(.orbitHeroFigure)
                    .monospacedDigit()
                    .foregroundStyle(warning != nil ? RunnerInk.amber : Color.primary)
                    .contentTransition(.numericText(value: Double(draft)))
                    .animation(.snappy(duration: 0.18), value: draft)
                    .frame(minWidth: 84)
                    .accessibilityLabel(RunnerPageCopy.maxConcurrent(l10n))
                    .accessibilityValue("\(draft) \(RunnerPageFormat.maxConcurrentUnit(count: draft, l10n: l10n))")
                stepButton(symbol: "plus", label: RunnerPageCopy.maxConcurrentIncrease(l10n),
                           disabled: draft >= range.upperBound) {
                    step(1)
                }
            }

            HStack(spacing: 0) {
                if let activeRunning {
                    Text(verbatim: RunnerPageFormat.maxConcurrentCaption(count: draft, active: activeRunning, l10n: l10n))
                        .foregroundStyle(Color.secondary)
                    if let queued, queued > 0 {
                        Text(verbatim: RunnerPageCopy.lineSeparator(l10n))
                            .foregroundStyle(Color.secondary)
                        Text(verbatim: RunnerPageCopy.runnerQueuedCount(queued: queued, l10n: l10n))
                            .foregroundStyle(RunnerInk.amber)
                    }
                } else {
                    Text(verbatim: RunnerPageFormat.maxConcurrentCaption(count: draft, active: nil, l10n: l10n))
                        .foregroundStyle(Color.secondary)
                }
            }
            .font(.orbitListSubtitle)
            .monospacedDigit()
            .multilineTextAlignment(.center)
            .padding(.top, 10)

            if let warning {
                Text(warning)
                    .font(.orbitLabel)
                    .foregroundStyle(RunnerInk.amber)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(RunnerInk.attentionWash(.warn), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    .overlay {
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .strokeBorder(RunnerInk.amber.opacity(0.28), lineWidth: 1)
                    }
                    .padding(.top, 16)
            }
        }
        .padding(.horizontal, 20)
        .padding(.top, 20)
        .padding(.bottom, 20)
    }

    private func stepButton(symbol: String, label: String, disabled: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.title2.weight(.regular))
                .foregroundStyle(Color.primary)
                .frame(width: 48, height: 48)
                .background(Color.primary.opacity(0.09), in: Circle())
                .overlay(Circle().strokeBorder(Color.primary.opacity(0.12), lineWidth: 1))
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .opacity(disabled ? 0.32 : 1)
        .accessibilityLabel(label)
    }

    private func step(_ delta: Int) {
        let next = min(range.upperBound, max(range.lowerBound, draft + delta))
        guard next != draft else { return }
        draft = next
        PlatformHaptics.tap()
        scheduleSave(next)
    }

    private func scheduleSave(_ value: Int) {
        saveTask?.cancel()
        saveTask = Task {
            try? await Task.sleep(for: .milliseconds(350))
            guard !Task.isCancelled else { return }
            commit(value)
        }
    }

    private func flushSave() {
        saveTask?.cancel()
        saveTask = nil
        commit(draft)
    }

    private func commit(_ value: Int) {
        guard value != lastCommitted else { return }
        lastCommitted = value
        onCommit(value)
    }
}

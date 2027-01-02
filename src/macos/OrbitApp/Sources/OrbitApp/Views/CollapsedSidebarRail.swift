#if os(macOS)
import SwiftUI
import OrbitKit

/// macOS's collapsed sidebar icon rail, mirroring the web's `.app-nav.collapsed .tp-rail`:
/// a 52pt top spacer below the grey window bar (which holds the traffic lights and the stationary
/// shell-level Show Sidebar button), the fixed top navigation icons (Projects, Tasks, Scheduled, Wiki, Drive) with amber needs-you
/// badges, a short divider, scrollable circular workspace monogram avatars with activity/attention
/// marks, and the account avatar pinned to the foot. Shown on the leading edge of the detail pane
/// whenever the sidebar is collapsed outside Settings (board docs/mocks/macos-collapsed-rail Ⓐ).
struct CollapsedSidebarRail: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    /// The web's 56pt, windowed and fullscreen alike (`MacChromeLayout.railWidth`).
    var width: CGFloat = OrbitTokens.Sidebar.collapsedWidth
    /// The workspace whose settings its avatar's right-click menu opened.
    @State private var editingWorkspace: Agent?
    @State private var opensAddMachine = false

    private var selectedProjectID: String? {
        let openProjects = model.projects?.drawerProjects(coordinators: model.projectCoordinators) ?? []
        return SidebarLogic.activeProjectRowID(
            section: model.selectedSection,
            destinationProjectID: model.projectSessionsColumnDestination?.projectID,
            detailProjectID: model.selectedProjectID,
            composingSession: model.composingAgentSession,
            guestSessionID: model.guestSessionID,
            machineDraftRunnerID: model.machineDraftRunnerID,
            openProjectIDs: openProjects.map(\.id)
        )
    }

    private var currentSelection: SidebarSelection {
        SidebarLogic.selection(
            section: model.selectedSection,
            agentID: model.selectedAgentID,
            machineDraftRunnerID: model.machineDraftRunnerID,
            projectID: selectedProjectID,
            guestSessionID: model.guestSessionID,
            drivePlace: .drive
        )
    }

    var body: some View {
        let agents = model.agents
        let sections = AgentListLogic.sidebarSections(
            AppSection.workSections,
            wiki: model.wiki?.shown == true,
            wikiWaiting: model.wiki?.waiting ?? 0,
            scheduled: model.scheduled.map { !$0.unsupported } ?? false,
            scheduledNeedsYou: model.scheduled?.needsYouCount ?? 0,
            scheduledRunning: model.scheduled?.running ?? false,
            drive: model.drive?.shown == true
        )
        let workspaces = agents?.orderedItems ?? []
        let shortcutIndex = model.agentShortcutIndex
        let selection = currentSelection
        let activeSection = CollapsedRailLogic.selectedSection(for: selection)
        let activeAgentID = CollapsedRailLogic.selectedAgentID(for: selection)

        VStack(spacing: 0) {
            // The top 52pt band: the traffic lights and the shell-level sidebar toggle sit on the grey window bar
            // above the rail; the rail's own items begin at y = 52pt.
            Color.clear
                .frame(maxWidth: .infinity)
                .frame(height: OrbitTextScale.points(MacChromeLayout.sidebarTopBarHeight))
            ScrollView(.vertical) {
                VStack(spacing: OrbitTextScale.points(4)) {

                    ForEach(sections) { row in
                        let selected = activeSection == row.section
                        CollapsedRailSectionItem(row: row, selected: selected) {
                            if row.section == .drive { model.drive?.place = .drive }
                            if row.section == .projects, model.selectedProjectID != nil { model.selectedProjectID = nil }
                            model.selectedSection = row.section
                        }
                    }

                    if !workspaces.isEmpty {
                        Rectangle()
                            .fill(OrbitTokens.Palette.borderSubtle)
                            .frame(width: OrbitTokens.Sidebar.railDividerWidth, height: 1)
                            .padding(.vertical, OrbitTextScale.points(4))
                    }

                    ForEach(workspaces) { agent in
                        let runnerLabel = agent.machineCountLabel(l10n) ?? agents?.runnerLabel(agent.recommendedRunnerID) ?? ""
                        let managed = ManagedRunnerLogic.row(runnerID: agent.recommendedRunnerID,
                                                             status: model.managedRunner?.status(for: agent.recommendedRunnerID), l10n: l10n)
                        let mark = CollapsedRailLogic.workspaceMark(
                            managed: managed,
                            offline: agents?.runnerIsOffline(agent.recommendedRunnerID) ?? false,
                            running: model.runningWorkspaceIDs.contains(agent.id),
                            diskHeld: model.diskHeldWorkspaceIDs.contains(agent.id),
                            needsYou: model.agentNeedsYou[agent.id] ?? 0
                        )
                        let tooltip = CollapsedRailLogic.workspaceTooltip(
                            name: agent.name,
                            runnerLabel: runnerLabel,
                            shortcut: shortcutIndex[agent.id]
                        )
                        CollapsedRailWorkspaceItem(
                            name: agent.name,
                            runnerLabel: runnerLabel,
                            selected: activeAgentID == agent.id,
                            mark: mark,
                            tooltip: tooltip
                        ) {
                            openWorkspace(agent.id)
                        }
                        .accessibilityIdentifier("rail-workspace-\(agent.id)")
                        .contextMenu { workspaceMenu(agent) }
                    }
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, OrbitTextScale.points(8))
            }
            .scrollIndicators(.never)
            .frame(maxHeight: .infinity)
            Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
            AccountFooter(collapsed: true)
        }
        .frame(width: width)
        .frame(maxHeight: .infinity)
        .overlay(alignment: .top) { TeamColorLine() }
        .background(OrbitTokens.Palette.canvas.ignoresSafeArea())
        .ignoresSafeArea(.container, edges: .top)
        .sheet(item: $editingWorkspace) { agent in
            if let agents = model.agents {
                AgentSettingsSheet(agents: agents, agent: agent, opensAddMachine: opensAddMachine)
            }
        }
        // If the app launches with the sidebar already collapsed, `SectionSidebar` may not mount
        // until expanded — ensure the rail's own data loads immediately (including over a launch snapshot).
        .task { if model.agents?.loadState.hasLoaded != true { await model.loadAgentsThenLand() } }
        .task { if model.wiki?.spaces.isEmpty ?? true { await model.wiki?.loadSpaces() } }
        .task { if model.projects?.projects.isEmpty ?? true { await model.projects?.load() } }
        .task { if model.drive?.shown != true { await model.drive?.loadCapabilities() } }
        .task { await model.scheduled?.load() }
    }

    private func openWorkspace(_ id: String) {
        if model.selectedAgentID == id, model.folderColumn != nil { model.leaveFolder() }
        model.openAgent(id)
    }

    /// A workspace row's right-click menu (docs/mocks/workspace-row-menu).
    private func workspaceMenu(_ agent: Agent) -> some View {
        ForEach(WorkspaceRowMenuItem.items(for: agent, managedStatus: model.managedRunner?.status(for: agent.runnerId)), id: \.self) { item in
            switch item {
            case .wakeMachine:
                Button(l10n.t(OrbitL10n.Common.wakeMachine)) { Task { await model.managedRunner?.wake(for: agent) } }
                    .disabled(model.managedRunner?.model(for: agent.runnerId).acting == true)
            case .newSession:
                Button(l10n.t(OrbitL10n.Macos.newSession)) {
                    openWorkspace(agent.id)
                    model.newSessionInCurrentAgent()
                }
            case .divider:
                Divider()
            case .addMachine:
                Button(l10n.t(OrbitL10n.Common.addMachineEllipsis)) {
                    opensAddMachine = true
                    editingWorkspace = agent
                }
            case .settings:
                Button(l10n.t(OrbitL10n.Macos.settings)) {
                    opensAddMachine = false
                    editingWorkspace = agent
                }
            }
        }
    }
}

/// One fixed section icon button in the collapsed rail (`.tp-rail-item`), with its top-right amber
/// needs-you badge when items wait on the user.
struct CollapsedRailSectionItem: View {
    @Environment(\.l10n) private var l10n
    let row: SidebarSectionRow
    let selected: Bool
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            ZStack {
                Image(systemName: row.section.systemImage)
                    .font(.orbitSidebarIcon)
                    .foregroundStyle(selected ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text2)
            }
            .frame(width: OrbitTokens.Sidebar.railItemSize, height: OrbitTokens.Sidebar.railItemSize)
            .background(
                RoundedRectangle(cornerRadius: OrbitTokens.Radius.railItem, style: .continuous)
                    .fill(selected ? OrbitTokens.Palette.brandTint
                          : hovering ? OrbitTokens.Palette.bgHover : Color.clear)
            )
            .overlay(alignment: .topTrailing) {
                if row.waiting > 0 {
                    CollapsedRailNeedsYouBadge(count: row.waiting)
                        .padding(.top, 1)
                        .padding(.trailing, 1)
                }
            }
            .overlay(alignment: .bottomTrailing) {
                // A scheduled run running: a workspace avatar's running dot, in the same corner.
                if row.running {
                    Circle()
                        .fill(OrbitTokens.Palette.brand)
                        .frame(width: OrbitTextScale.points(6), height: OrbitTextScale.points(6))
                        .overlay(Circle().stroke(OrbitTokens.Palette.canvas, lineWidth: 1.5))
                        .padding(.trailing, OrbitTextScale.points(4))
                        .padding(.bottom, OrbitTextScale.points(4))
                        .accessibilityLabel(l10n.t(OrbitL10n.Common.scheduledRunRunning))
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .orbitTooltip(row.section.title(l10n: l10n), side: .trailing)
        .accessibilityIdentifier("rail-\(row.section.rawValue)")
        .accessibilityLabel(row.waiting > 0 ? "\(row.section.title(l10n: l10n)), \(l10n.t(OrbitL10n.Common.waitingOnYou, ["count": .number(row.waiting)]))" : row.section.title(l10n: l10n))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// One workspace monogram avatar button in the collapsed rail (`.tp-rail-item` + `.tp-rail-avatar`),
/// with its top-right amber needs-you pill and bottom-right activity/exceptional mark.
struct CollapsedRailWorkspaceItem: View {
    @Environment(\.l10n) private var l10n
    let name: String
    let runnerLabel: String
    let selected: Bool
    let mark: CollapsedRailWorkspaceMark
    let tooltip: String
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            ZStack {
                Circle()
                    .fill(selected ? OrbitTokens.Palette.brand : OrbitTokens.Palette.bgHoverStrong)
                    .frame(width: OrbitTokens.Sidebar.railAvatarSize, height: OrbitTokens.Sidebar.railAvatarSize)
                    .overlay(
                        Text(CollapsedRailLogic.monogram(for: name))
                            .font(.orbitLabel.weight(.semibold))
                            .foregroundStyle(selected ? Color.white : OrbitTokens.Palette.text2)
                    )
            }
            .frame(width: OrbitTokens.Sidebar.railItemSize, height: OrbitTokens.Sidebar.railItemSize)
            .background(
                RoundedRectangle(cornerRadius: OrbitTokens.Radius.railItem, style: .continuous)
                    .fill(selected ? OrbitTokens.Palette.brandTint
                          : hovering ? OrbitTokens.Palette.bgHover : Color.clear)
            )
            .overlay(alignment: .topTrailing) {
                if let count = mark.needsYou {
                    CollapsedRailNeedsYouBadge(count: count)
                        .padding(.top, 1)
                        .padding(.trailing, 1)
                }
            }
            .overlay(alignment: .bottomTrailing) {
                cornerMark
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .orbitTooltip(tooltip, side: .trailing)
        .accessibilityLabel(tooltip)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    @ViewBuilder
    private var cornerMark: some View {
        switch mark.corner {
        case .running:
            // Calm static brand-blue dot (web `.app-nav.collapsed .tp-rail-running::after`),
            // cut out cleanly from the avatar with a canvas ring.
            Circle()
                .fill(OrbitTokens.Palette.brand)
                .frame(width: OrbitTextScale.points(6), height: OrbitTextScale.points(6))
                .overlay(Circle().stroke(OrbitTokens.Palette.canvas, lineWidth: 1.5))
                .padding(.trailing, OrbitTextScale.points(4))
                .padding(.bottom, OrbitTextScale.points(4))
                .accessibilityLabel(l10n.t(OrbitL10n.Common.sessionRunning))
        case .offline:
            Image(systemName: "wifi.slash")
                .font(.orbitMicroLabel.weight(.semibold))
                .foregroundStyle(OrbitTokens.Palette.text3)
                .padding(OrbitTextScale.points(2))
                .background(OrbitTokens.Palette.canvas, in: Circle())
                .padding(.trailing, 1)
                .padding(.bottom, 1)
                .accessibilityLabel(runnerLabel.isEmpty ? l10n.t(OrbitL10n.Common.runnerOffline) : l10n.t(OrbitL10n.Common.runnerIsOffline, ["name": .text(runnerLabel)]))
        case .diskHeld:
            Image(systemName: "exclamationmark.circle.fill")
                .font(.orbitLabel.weight(.semibold))
                .foregroundStyle(OrbitTokens.Palette.warningSolid)
                .background(OrbitTokens.Palette.canvas, in: Circle())
                .padding(.trailing, OrbitTextScale.points(2))
                .padding(.bottom, OrbitTextScale.points(2))
                .accessibilityLabel(QueuedDiskLow.title(l10n))
        case .managed(let tone):
            let fill: Color = {
                switch tone {
                case .attention: return OrbitTokens.Palette.warningSolid
                case .ready: return OrbitTokens.Palette.successSolid
                case .progress, .idle: return OrbitTokens.Palette.text4
                }
            }()
            Circle()
                .fill(fill)
                .frame(width: OrbitTextScale.points(8), height: OrbitTextScale.points(8))
                .overlay(Circle().stroke(OrbitTokens.Palette.canvas, lineWidth: 1.5))
                .padding(.trailing, OrbitTextScale.points(3))
                .padding(.bottom, OrbitTextScale.points(3))
        case nil:
            EmptyView()
        }
    }
}

/// Solid amber count pill tucked into a collapsed rail item's top-right corner (`.tp-rail-badge.needs-you`).
struct CollapsedRailNeedsYouBadge: View {
    @Environment(\.l10n) private var l10n
    let count: Int

    var body: some View {
        Text("\(count)")
            .font(.orbitBadge.weight(.semibold))
            .monospacedDigit()
            .foregroundStyle(Color.white)
            .padding(.horizontal, OrbitTextScale.points(4))
            .frame(minWidth: OrbitTextScale.points(16), minHeight: OrbitTextScale.points(16))
            .background(OrbitTokens.Palette.warningSolid, in: Capsule())
            .accessibilityLabel(l10n.t(OrbitL10n.Common.waitingOnYou, ["count": .number(count)]))
    }
}
#endif

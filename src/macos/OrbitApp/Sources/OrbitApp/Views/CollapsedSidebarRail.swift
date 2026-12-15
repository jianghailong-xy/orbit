#if os(macOS)
import SwiftUI
import OrbitKit

/// macOS's collapsed sidebar icon rail, mirroring the web's `.app-nav.collapsed .tp-rail`:
/// the Show Sidebar button (the web's `.tp-collapse-btn`), the fixed top navigation icons (Projects, Tasks, Scheduled, Wiki, Drive) with amber needs-you
/// badges, a short divider, scrollable circular workspace monogram avatars with activity/attention
/// marks, and the account avatar pinned to the foot. Shown on the leading edge of the detail pane
/// whenever the sidebar is collapsed outside Settings (board docs/mocks/macos-collapsed-rail Ⓐ).
struct CollapsedSidebarRail: View {
    @Environment(AppModel.self) private var model
    @Environment(\.macWindowFullScreen) private var isFullScreen
    /// 80pt while the traffic lights show, the web's 56pt in fullscreen (`MacChromeLayout.railWidth`).
    var width: CGFloat = OrbitTokens.Sidebar.collapsedWidth
    var onToggleSidebar: () -> Void = {}
    /// The workspace whose settings its avatar's right-click menu opened.
    @State private var editingWorkspace: Agent?
    @State private var opensAddMachine = false

    private var selectedProjectID: String? {
        guard model.selectedSection == .agents, let address = model.projectSessionsColumnDestination else { return nil }
        let key = PublicID.storageKey(address.projectID)
        return model.projects?.projects.first { PublicID.storageKey($0.id) == key }?.id ?? address.projectID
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
            projectsWaiting: model.projects?.needsYouCount ?? 0,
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
            // The top 52pt band: the traffic lights sit there on the rail's canvas when windowed, so Show Sidebar is
            // the rail's first item below it; in fullscreen the band is empty and holds the button on the
            // center_y = 30pt horizon, where the web's collapsed brand row has it.
            ZStack(alignment: .top) {
                if isFullScreen {
                    CollapsedRailToggleItem(action: onToggleSidebar)
                        .padding(.top, MacChromeLayout.horizonCenterY - OrbitTokens.Sidebar.railItemSize / 2)
                }
            }
            .frame(maxWidth: .infinity)
            .frame(height: OrbitTokens.Sidebar.brandHeight)
            ScrollView(.vertical) {
                VStack(spacing: OrbitTextScale.points(4)) {
                    if !isFullScreen {
                        CollapsedRailToggleItem(action: onToggleSidebar)
                    }

                    ForEach(sections) { row in
                        let selected = activeSection == row.section
                        CollapsedRailSectionItem(row: row, selected: selected) {
                            if row.section == .drive { model.drive?.place = .drive }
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
                        let runnerLabel = agent.machineCountLabel ?? agents?.runnerLabel(agent.recommendedRunnerID) ?? ""
                        let managed = ManagedRunnerLogic.row(runnerID: agent.recommendedRunnerID,
                                                             status: model.managedRunner?.status)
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
        if model.selectedAgentID == id, model.projectSessionsColumn != nil { model.leaveProjectSessions() }
        if model.selectedAgentID == id, model.folderColumn != nil { model.leaveFolder() }
        model.openAgent(id)
    }

    /// A workspace row's right-click menu (docs/mocks/workspace-row-menu).
    private func workspaceMenu(_ agent: Agent) -> some View {
        ForEach(WorkspaceRowMenuItem.items(for: agent, managedStatus: model.managedRunner?.status), id: \.self) { item in
            switch item {
            case .wakeMachine:
                Button("Wake Machine") { Task { await model.managedRunner?.wake(for: agent) } }
                    .disabled(model.managedRunner?.acting == true)
            case .newSession:
                Button("New Session") {
                    openWorkspace(agent.id)
                    model.newSessionInCurrentAgent()
                }
            case .divider:
                Divider()
            case .addMachine:
                Button("Add Machine…") {
                    opensAddMachine = true
                    editingWorkspace = agent
                }
            case .settings:
                Button("Settings…") {
                    opensAddMachine = false
                    editingWorkspace = agent
                }
            }
        }
    }
}

/// The rail's Show Sidebar button (the web's `.tp-collapse-btn` in the collapsed brand row), sized as a rail item.
struct CollapsedRailToggleItem: View {
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Image(systemName: "sidebar.leading")
                .font(.orbitSidebarIcon)
                .foregroundStyle(hovering ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text3)
                .frame(width: OrbitTokens.Sidebar.railItemSize, height: OrbitTokens.Sidebar.railItemSize)
                .background(
                    RoundedRectangle(cornerRadius: OrbitTokens.Radius.railItem, style: .continuous)
                        .fill(hovering ? OrbitTokens.Palette.bgHover : Color.clear)
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .orbitTooltip("Show Sidebar (⌥⌘S)", side: .trailing)
        .accessibilityIdentifier("rail-show-sidebar")
        .accessibilityLabel("Show Sidebar")
    }
}

/// One fixed section icon button in the collapsed rail (`.tp-rail-item`), with its top-right amber
/// needs-you badge when items wait on the user.
struct CollapsedRailSectionItem: View {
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
                        .accessibilityLabel("A scheduled run is running")
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .orbitTooltip(row.section.title, side: .trailing)
        .accessibilityIdentifier("rail-\(row.section.rawValue)")
        .accessibilityLabel(row.waiting > 0 ? "\(row.section.title), \(row.waiting) waiting on you" : row.section.title)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// One workspace monogram avatar button in the collapsed rail (`.tp-rail-item` + `.tp-rail-avatar`),
/// with its top-right amber needs-you pill and bottom-right activity/exceptional mark.
struct CollapsedRailWorkspaceItem: View {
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
                .accessibilityLabel("Session running")
        case .offline:
            Image(systemName: "wifi.slash")
                .font(.orbitMicroLabel.weight(.semibold))
                .foregroundStyle(OrbitTokens.Palette.text3)
                .padding(OrbitTextScale.points(2))
                .background(OrbitTokens.Palette.canvas, in: Circle())
                .padding(.trailing, 1)
                .padding(.bottom, 1)
                .accessibilityLabel(runnerLabel.isEmpty ? "Runner offline" : "\(runnerLabel) is offline")
        case .diskHeld:
            Image(systemName: "exclamationmark.circle.fill")
                .font(.orbitLabel.weight(.semibold))
                .foregroundStyle(OrbitTokens.Palette.warningSolid)
                .background(OrbitTokens.Palette.canvas, in: Circle())
                .padding(.trailing, OrbitTextScale.points(2))
                .padding(.bottom, OrbitTextScale.points(2))
                .accessibilityLabel(QueuedDiskLow.title)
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
    let count: Int

    var body: some View {
        Text("\(count)")
            .font(.orbitBadge.weight(.semibold))
            .monospacedDigit()
            .foregroundStyle(Color.white)
            .padding(.horizontal, OrbitTextScale.points(4))
            .frame(minWidth: OrbitTextScale.points(16), minHeight: OrbitTextScale.points(16))
            .background(OrbitTokens.Palette.warningSolid, in: Capsule())
            .accessibilityLabel("\(count) waiting on you")
    }
}
#endif

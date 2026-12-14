import SwiftUI
import OrbitKit
#if os(macOS)
import AppKit
#endif

/// Trigger pill + searchable picker for where a new session runs (`NewSessionView.placePill`,
/// docs/mocks/new-session-place 02 option D; web's `PlacePill`).
/// - macOS: single-column floating menu (`300pt`, pinned search bar) with a cascading folder submenu
///   (`250pt`) opening beside the hovered workspace row — matching Option D and web's `PlacePill`.
/// - iOS: native searchable sheet with workspace drill-in, matching `EngineSwitchSheet` and `SessionMoveSheet`.
struct NewSessionPlacePill: View {
    let currentAgent: Agent
    let currentFolderID: String?
    let allAgents: [Agent]
    let sessionFolders: [SessionFolder]
    let runnerNames: [String: String]
    let onPick: (_ workspaceID: String, _ folderID: String?) -> Void

    @State private var isOpen = false
    @State private var hoveringPill = false
    #if os(macOS)
    @State private var menuController = MacPlaceMenuController()
    @State private var anchorBox = MacPlaceAnchorBox()
    #endif

    private var currentFolder: SessionFolder? {
        sessionFolders.first { $0.workspaceId == currentAgent.id && $0.id == currentFolderID }
    }

    private var accessibilityLabelText: String {
        currentFolder.map { "\(currentAgent.name) / \($0.name)" } ?? currentAgent.name
    }

    private var orderedWorkspaces: [NewSessionPlaceWorkspace] {
        NewSessionPlaceLogic.orderedWorkspaces(
            current: currentAgent,
            all: allAgents,
            folders: sessionFolders,
            runnerNames: runnerNames
        )
    }

    var body: some View {
        Button {
            #if os(macOS)
            toggleMacMenu()
            #else
            isOpen.toggle()
            #endif
        } label: {
            pillLabel
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Runs in: \(accessibilityLabelText)")
        #if os(macOS)
        .background(MacPlaceAnchorRepresentable(box: anchorBox))
        .onHover { hoveringPill = $0 }
        .help(accessibilityLabelText)
        .onDisappear { menuController.close() }
        #else
        .sheet(isPresented: $isOpen) {
            IOSPlacePickerSheet(
                workspaces: orderedWorkspaces,
                currentWorkspaceID: currentAgent.id,
                currentFolderID: currentFolder?.id,
                onPick: { workspaceID, folderID in
                    isOpen = false
                    onPick(workspaceID, folderID)
                }
            )
        }
        #endif
    }

    #if os(macOS)
    private func toggleMacMenu() {
        if menuController.isOpen {
            menuController.close()
            return
        }
        guard let anchorView = anchorBox.view else { return }
        isOpen = true
        menuController.open(
            from: anchorView,
            workspaces: orderedWorkspaces,
            currentWorkspaceID: currentAgent.id,
            currentFolderID: currentFolder?.id,
            onPick: { workspaceID, folderID in
                onPick(workspaceID, folderID)
            },
            onClose: {
                isOpen = false
            }
        )
    }
    #endif

    @ViewBuilder
    private var pillLabel: some View {
        #if os(macOS)
        let iconColor = isOpen ? OrbitTokens.Palette.brandStrong : OrbitTokens.Palette.text3
        HStack(spacing: 6) {
            Image(systemName: "terminal")
                .font(.orbitListSubtitle)
                .foregroundStyle(iconColor)
            Text(currentAgent.name)
                .font(.orbitListSubtitle)
                .foregroundStyle(OrbitTokens.Palette.text1)
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(maxWidth: 200)
            if let folder = currentFolder {
                Text("/")
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.text4)
                Image(systemName: "folder")
                    .font(.orbitListSubtitle)
                    .foregroundStyle(iconColor)
                Text(folder.name)
                    .font(.orbitListSubtitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(maxWidth: 200)
            }
            Image(systemName: "chevron.down")
                .font(.orbitChevron)
                .foregroundStyle(iconColor)
        }
        .padding(.horizontal, 12)
        .frame(height: 30)
        .background(
            Capsule()
                .stroke(isOpen ? OrbitTokens.Palette.brandTint : Color.clear, lineWidth: 6)
        )
        .background(
            Capsule().fill(
                isOpen ? OrbitTokens.Palette.brandTint
                    : hoveringPill ? OrbitTokens.Palette.bgHover
                    : OrbitTokens.Palette.bgBase
            )
        )
        .overlay(
            Capsule().strokeBorder(
                isOpen ? OrbitTokens.Palette.brand : OrbitTokens.Palette.border,
                lineWidth: 1
            )
        )
        .contentShape(Capsule())
        .fixedSize()
        #else
        HStack(spacing: 6) {
            Image(systemName: "terminal").foregroundStyle(isOpen ? Color.accentColor : .secondary)
            Text(currentAgent.name).lineLimit(1).frame(maxWidth: 160)
            if let folder = currentFolder {
                Text("/").foregroundStyle(.tertiary)
                Image(systemName: "folder").foregroundStyle(isOpen ? Color.accentColor : .secondary)
                Text(folder.name).lineLimit(1).frame(maxWidth: 140)
            }
            Image(systemName: "chevron.down")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(isOpen ? Color.accentColor : .secondary)
        }
        .font(.callout)
        .foregroundStyle(.primary)
        .padding(.horizontal, 12)
        .frame(height: 32)
        .background(
            Capsule().fill(isOpen ? Color.accentColor.opacity(0.12) : Color.clear)
        )
        .overlay(
            Capsule().strokeBorder(isOpen ? Color.accentColor : Color.secondary.opacity(0.35), lineWidth: 1)
        )
        .contentShape(Capsule())
        .fixedSize()
        #endif
    }
}

#if os(macOS)
// MARK: - macOS Option D Floating Menu + Cascading Submenu

private final class MacPlaceAnchorBox {
    weak var view: NSView?
}

private struct MacPlaceAnchorRepresentable: NSViewRepresentable {
    let box: MacPlaceAnchorBox

    func makeNSView(context: Context) -> NSView {
        let view = NSView()
        box.view = view
        return view
    }

    func updateNSView(_ nsView: NSView, context: Context) {
        box.view = nsView
    }
}

/// Borderless panel that can accept key focus for the pinned search field while floating above its parent window.
private final class KeyableMenuPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

private struct RowFramesPreferenceKey: PreferenceKey {
    static var defaultValue: [String: CGRect] = [:]
    static func reduce(value: inout [String: CGRect], nextValue: () -> [String: CGRect]) {
        value.merge(nextValue(), uniquingKeysWith: { _, rhs in rhs })
    }
}

/// Shared observable state between the main menu panel and its floating cascading submenu panel.
@MainActor
@Observable
final class MacPlaceMenuState {
    var openSubmenuWorkspaceID: String?
    var rowFrames: [String: CGRect] = [:]
}

/// Presents Option D on macOS: one floating `300pt` menu card anchored under the pill, with a
/// second floating `250pt` submenu card positioned beside the hovered workspace row when it has folders.
@MainActor
final class MacPlaceMenuController {
    static var menuWidth: CGFloat { OrbitTextScale.points(300) }
    static var submenuWidth: CGFloat { OrbitTextScale.points(250) }
    static var menuMaxHeight: CGFloat { OrbitTextScale.points(440) }
    static var submenuMaxHeight: CGFloat { OrbitTextScale.points(400) }
    static var shadowInset: CGFloat { OrbitTokens.Menu.shadowInset }

    private weak var parentWindow: NSWindow?
    private weak var anchorView: NSView?
    private var mainPanel: KeyableMenuPanel?
    private var submenuPanel: KeyableMenuPanel?
    private var clickMonitor: Any?
    private var observers: [NSObjectProtocol] = []
    private var submenuCloseTask: Task<Void, Never>?
    private var pointerInSubmenu = false
    private var onCloseCallback: (() -> Void)?
    private var onPickCallback: ((String, String?) -> Void)?
    private var workspaces: [NewSessionPlaceWorkspace] = []
    private var currentWorkspaceID = ""
    private var currentFolderID: String?
    private var state = MacPlaceMenuState()

    var isOpen: Bool { mainPanel != nil }

    func open(
        from anchorView: NSView,
        workspaces: [NewSessionPlaceWorkspace],
        currentWorkspaceID: String,
        currentFolderID: String?,
        onPick: @escaping (String, String?) -> Void,
        onClose: @escaping () -> Void
    ) {
        close()
        guard let parentWindow = anchorView.window else {
            onClose()
            return
        }

        self.parentWindow = parentWindow
        self.anchorView = anchorView
        self.workspaces = workspaces
        self.currentWorkspaceID = currentWorkspaceID
        self.currentFolderID = currentFolderID
        self.onPickCallback = onPick
        self.onCloseCallback = onClose
        self.state = MacPlaceMenuState()
        self.pointerInSubmenu = false

        let cardHeight = Self.estimatedMenuHeight(workspaces: workspaces)
        let cardView = MacPlaceMenuCard(
            workspaces: workspaces,
            currentWorkspaceID: currentWorkspaceID,
            currentFolderID: currentFolderID,
            menuState: state,
            onHoverWorkspace: { [weak self] workspace in
                self?.handleWorkspaceHover(workspace)
            },
            onLeaveMenu: { [weak self] in
                self?.scheduleSubmenuClose()
            },
            onSearchActiveChanged: { [weak self] active in
                if active { self?.hideSubmenu() }
            },
            onPick: { [weak self] wsID, folderID in
                self?.pickAndClose(workspaceID: wsID, folderID: folderID)
            },
            onClose: { [weak self] in
                self?.close()
            }
        )
        .frame(height: cardHeight)
        .padding(Self.shadowInset)

        let host = NSHostingView(rootView: cardView)
        let panelSize = NSSize(width: Self.menuWidth + Self.shadowInset * 2, height: cardHeight + Self.shadowInset * 2)
        let panelOrigin = Self.mainPanelOrigin(
            anchorView: anchorView,
            parentWindow: parentWindow,
            cardSize: NSSize(width: Self.menuWidth, height: cardHeight)
        )

        let panel = makePanel(frame: NSRect(origin: panelOrigin, size: panelSize), appearance: parentWindow.effectiveAppearance)
        panel.contentView = host
        parentWindow.addChildWindow(panel, ordered: .above)
        panel.makeKeyAndOrderFront(nil)
        self.mainPanel = panel

        installMonitors(parentWindow: parentWindow)
    }

    func close() {
        submenuCloseTask?.cancel()
        submenuCloseTask = nil
        hideSubmenu()

        if let monitor = clickMonitor {
            NSEvent.removeMonitor(monitor)
            clickMonitor = nil
        }
        for observer in observers {
            NotificationCenter.default.removeObserver(observer)
        }
        observers.removeAll()

        if let panel = mainPanel {
            parentWindow?.removeChildWindow(panel)
            panel.orderOut(nil)
            mainPanel = nil
        }

        let callback = onCloseCallback
        onCloseCallback = nil
        onPickCallback = nil
        parentWindow = nil
        anchorView = nil
        callback?()
    }

    private func pickAndClose(workspaceID: String, folderID: String?) {
        let pick = onPickCallback
        close()
        pick?(workspaceID, folderID)
    }

    private func handleWorkspaceHover(_ workspace: NewSessionPlaceWorkspace) {
        if workspace.folders.isEmpty {
            scheduleSubmenuClose()
            return
        }
        submenuCloseTask?.cancel()
        submenuCloseTask = nil
        showSubmenu(for: workspace)
    }

    private func scheduleSubmenuClose() {
        submenuCloseTask?.cancel()
        submenuCloseTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 160_000_000)
            guard let self, !Task.isCancelled, !self.pointerInSubmenu else { return }
            self.hideSubmenu()
        }
    }

    private func showSubmenu(for workspace: NewSessionPlaceWorkspace) {
        guard let mainPanel, let parentWindow else { return }
        if state.openSubmenuWorkspaceID == workspace.id, submenuPanel != nil { return }

        hideSubmenu()
        state.openSubmenuWorkspaceID = workspace.id

        let subHeight = Self.estimatedSubmenuHeight(folderCount: workspace.folders.count)
        let subView = MacPlaceSubmenuCard(
            workspace: workspace,
            currentFolderID: workspace.isCurrent ? currentFolderID : nil,
            onPick: { [weak self] folderID in
                self?.pickAndClose(workspaceID: workspace.id, folderID: folderID)
            },
            onHoverChange: { [weak self] inside in
                guard let self else { return }
                self.pointerInSubmenu = inside
                if inside {
                    self.submenuCloseTask?.cancel()
                    self.submenuCloseTask = nil
                } else {
                    self.scheduleSubmenuClose()
                }
            }
        )
        .frame(height: subHeight)
        .padding(Self.shadowInset)

        let host = NSHostingView(rootView: subView)
        let panelSize = NSSize(width: Self.submenuWidth + Self.shadowInset * 2, height: subHeight + Self.shadowInset * 2)
        let rowMinY = state.rowFrames[workspace.id]?.minY ?? 48
        let origin = Self.submenuPanelOrigin(
            mainPanel: mainPanel,
            rowMinYInCard: rowMinY,
            submenuCardSize: NSSize(width: Self.submenuWidth, height: subHeight)
        )

        let panel = makePanel(frame: NSRect(origin: origin, size: panelSize), appearance: parentWindow.effectiveAppearance)
        panel.contentView = host
        parentWindow.addChildWindow(panel, ordered: .above)
        panel.orderFront(nil)
        self.submenuPanel = panel
    }

    private func hideSubmenu() {
        state.openSubmenuWorkspaceID = nil
        pointerInSubmenu = false
        if let panel = submenuPanel {
            parentWindow?.removeChildWindow(panel)
            panel.orderOut(nil)
            submenuPanel = nil
        }
    }

    private func makePanel(frame: NSRect, appearance: NSAppearance) -> KeyableMenuPanel {
        let panel = KeyableMenuPanel(
            contentRect: frame,
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.level = .popUpMenu
        panel.collectionBehavior = [.moveToActiveSpace, .transient]
        panel.appearance = appearance
        return panel
    }

    private func installMonitors(parentWindow: NSWindow) {
        clickMonitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] event in
            guard let self else { return event }
            let screenPoint = NSEvent.mouseLocation
            if self.pointInsideCard(screenPoint, of: self.mainPanel) || self.pointInsideCard(screenPoint, of: self.submenuPanel) {
                return event
            }
            let clickedAnchor = self.pointInsideAnchor(screenPoint)
            self.close()
            // Consume clicks on the trigger pill itself so it toggles closed cleanly instead of reopening.
            return clickedAnchor ? nil : event
        }

        let nc = NotificationCenter.default
        observers = [
            nc.addObserver(forName: NSApplication.didResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
                Task { @MainActor in self?.close() }
            },
            nc.addObserver(forName: NSWindow.didMoveNotification, object: parentWindow, queue: .main) { [weak self] _ in
                Task { @MainActor in self?.close() }
            },
            nc.addObserver(forName: NSWindow.didResizeNotification, object: parentWindow, queue: .main) { [weak self] _ in
                Task { @MainActor in self?.close() }
            },
        ]
    }

    private func pointInsideCard(_ screenPoint: NSPoint, of panel: NSPanel?) -> Bool {
        guard let panel else { return false }
        let cardRect = panel.frame.insetBy(dx: Self.shadowInset, dy: Self.shadowInset)
        return cardRect.contains(screenPoint)
    }

    private func pointInsideAnchor(_ screenPoint: NSPoint) -> Bool {
        guard let anchorView, let window = anchorView.window else { return false }
        let inWindow = anchorView.convert(anchorView.bounds, to: nil)
        let onScreen = window.convertToScreen(inWindow)
        return onScreen.contains(screenPoint)
    }

    static func estimatedMenuHeight(workspaces: [NewSessionPlaceWorkspace]) -> CGFloat {
        // Search bar (48pt) + rows (36pt each, 46pt with duplicate subtitle) + 12pt vertical padding.
        let rows = workspaces.reduce(CGFloat(0)) { sum, ws in
            sum + (ws.showMachineName ? 46 : 36) + 2
        }
        return min(max(48 + rows + 12, 112), menuMaxHeight)
    }

    static func estimatedSubmenuHeight(folderCount: Int) -> CGFloat {
        // None row + folder rows + 12pt padding.
        let rows = CGFloat(folderCount + 1) * 38
        return min(max(rows + 12, 88), submenuMaxHeight)
    }

    private static func mainPanelOrigin(anchorView: NSView, parentWindow: NSWindow, cardSize: NSSize) -> NSPoint {
        let inWindow = anchorView.convert(anchorView.bounds, to: nil)
        let anchorRect = parentWindow.convertToScreen(inWindow)
        let visible = (parentWindow.screen ?? NSScreen.main)?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)

        let gap: CGFloat = 6
        var cardX = anchorRect.midX - cardSize.width / 2
        cardX = min(max(cardX, visible.minX + 8), visible.maxX - cardSize.width - 8)

        var cardY = anchorRect.minY - gap - cardSize.height
        if cardY < visible.minY + 8 {
            // Flip above the pill if there is not enough room below.
            let aboveY = anchorRect.maxY + gap
            if aboveY + cardSize.height <= visible.maxY - 8 {
                cardY = aboveY
            } else {
                cardY = visible.minY + 8
            }
        }
        return NSPoint(x: cardX - shadowInset, y: cardY - shadowInset)
    }

    private static func submenuPanelOrigin(mainPanel: NSPanel, rowMinYInCard: CGFloat, submenuCardSize: NSSize) -> NSPoint {
        let mainCardRect = mainPanel.frame.insetBy(dx: shadowInset, dy: shadowInset)
        let visible = (mainPanel.screen ?? NSScreen.main)?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let overlap: CGFloat = 4

        var cardX = mainCardRect.maxX - overlap
        if cardX + submenuCardSize.width > visible.maxX - 8 {
            cardX = mainCardRect.minX - submenuCardSize.width + overlap
        }
        cardX = max(cardX, visible.minX + 8)

        // Align the submenu card's top (with 6pt padding) with the hovered row's top edge.
        let rowTopOnScreen = mainCardRect.maxY - rowMinYInCard
        var cardY = rowTopOnScreen + 6 - submenuCardSize.height
        cardY = min(max(cardY, visible.minY + 8), visible.maxY - submenuCardSize.height - 8)

        return NSPoint(x: cardX - shadowInset, y: cardY - shadowInset)
    }
}

/// Option D main menu card (`width: 300`, `max-height: 440`): pinned search bar above a single-column
/// workspace list (or flat search matches across workspaces and folders).
struct MacPlaceMenuCard: View {
    let workspaces: [NewSessionPlaceWorkspace]
    let currentWorkspaceID: String
    let currentFolderID: String?
    let menuState: MacPlaceMenuState
    let onHoverWorkspace: (NewSessionPlaceWorkspace) -> Void
    let onLeaveMenu: () -> Void
    let onSearchActiveChanged: (Bool) -> Void
    let onPick: (_ workspaceID: String, _ folderID: String?) -> Void
    let onClose: () -> Void

    @State private var query: String
    @State private var hoveredWorkspaceID: String?
    @FocusState private var searchFocused: Bool

    init(
        workspaces: [NewSessionPlaceWorkspace],
        currentWorkspaceID: String,
        currentFolderID: String?,
        menuState: MacPlaceMenuState,
        initialQuery: String = "",
        onHoverWorkspace: @escaping (NewSessionPlaceWorkspace) -> Void,
        onLeaveMenu: @escaping () -> Void,
        onSearchActiveChanged: @escaping (Bool) -> Void,
        onPick: @escaping (_ workspaceID: String, _ folderID: String?) -> Void,
        onClose: @escaping () -> Void
    ) {
        self.workspaces = workspaces
        self.currentWorkspaceID = currentWorkspaceID
        self.currentFolderID = currentFolderID
        self.menuState = menuState
        self.onHoverWorkspace = onHoverWorkspace
        self.onLeaveMenu = onLeaveMenu
        self.onSearchActiveChanged = onSearchActiveChanged
        self.onPick = onPick
        self.onClose = onClose
        _query = State(initialValue: initialQuery)
    }

    private var isSearching: Bool {
        !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var searchResults: NewSessionPlaceSearchResults {
        NewSessionPlaceLogic.search(
            query: query,
            workspaces: workspaces,
            currentWorkspaceID: currentWorkspaceID,
            currentFolderID: currentFolderID
        )
    }

    var body: some View {
        VStack(spacing: 0) {
            searchBar
            if isSearching {
                searchList
            } else {
                workspaceList
            }
        }
        .frame(width: MacPlaceMenuController.menuWidth)
        .frame(maxHeight: MacPlaceMenuController.menuMaxHeight)
        .clipShape(RoundedRectangle(cornerRadius: OrbitTokens.Menu.cornerRadius, style: .continuous))
        .background(
            RoundedRectangle(cornerRadius: OrbitTokens.Menu.cornerRadius, style: .continuous)
                .fill(OrbitTokens.Menu.background)
                .shadow(color: .black.opacity(0.08), radius: 16, y: 8)
                .shadow(color: .black.opacity(0.04), radius: 3, y: 2)
        )
        .overlay(
            RoundedRectangle(cornerRadius: OrbitTokens.Menu.cornerRadius, style: .continuous)
                .strokeBorder(OrbitTokens.Menu.border, lineWidth: 1)
        )
        .coordinateSpace(name: "placeMenu")
        .onPreferenceChange(RowFramesPreferenceKey.self) { frames in
            menuState.rowFrames = frames
        }
        .onHover { inside in
            if !inside {
                hoveredWorkspaceID = nil
                onLeaveMenu()
            }
        }
        .onChange(of: isSearching) { _, active in
            onSearchActiveChanged(active)
        }
        .task {
            await Task.yield()
            searchFocused = true
        }
        .onExitCommand {
            if !query.isEmpty {
                query = ""
            } else {
                onClose()
            }
        }
    }

    private var searchBar: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.orbitListSubtitle)
                .foregroundStyle(OrbitTokens.Palette.text3)
            TextField("Find a workspace or folder", text: $query)
                .textFieldStyle(.plain)
                .font(.orbitListTitle)
                .foregroundStyle(OrbitTokens.Palette.text1)
                .focused($searchFocused)
                .onSubmit {
                    if let hit = searchResults.firstPick {
                        onPick(hit.workspaceID, hit.folderID)
                    }
                }
            if !query.isEmpty {
                Button { query = "" } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.orbitListSubtitle)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear search")
            }
        }
        .padding(.horizontal, 10)
        .frame(height: 34)
        .background(
            RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous)
                .fill(OrbitTokens.Palette.bgHover)
        )
        .padding(.horizontal, 8)
        .padding(.top, 8)
        .padding(.bottom, 6)
    }

    private var workspaceList: some View {
        ScrollView(.vertical) {
            LazyVStack(alignment: .leading, spacing: 2) {
                ForEach(workspaces) { ws in
                    MacPlaceWorkspaceRow(
                        workspace: ws,
                        isHovered: hoveredWorkspaceID == ws.id,
                        isSubmenuOpen: menuState.openSubmenuWorkspaceID == ws.id,
                        showsFolderMeta: true
                    ) {
                        onPick(ws.id, nil)
                    }
                    .background(
                        GeometryReader { geo in
                            Color.clear.preference(
                                key: RowFramesPreferenceKey.self,
                                value: [ws.id: geo.frame(in: .named("placeMenu"))]
                            )
                        }
                    )
                    .onHover { inside in
                        if inside {
                            hoveredWorkspaceID = ws.id
                            onHoverWorkspace(ws)
                        } else if hoveredWorkspaceID == ws.id {
                            hoveredWorkspaceID = nil
                        }
                    }
                }
            }
            .padding(.horizontal, OrbitTokens.Menu.cardPadding)
            .padding(.bottom, OrbitTokens.Menu.cardPadding)
        }
    }

    private var searchList: some View {
        let results = searchResults
        return ScrollView(.vertical) {
            LazyVStack(alignment: .leading, spacing: 2) {
                if results.isEmpty {
                    Text("No matches")
                        .font(.orbitListTitle)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
                        .padding(.horizontal, 10)
                } else {
                    if !results.workspaces.isEmpty {
                        groupLabel("Workspaces")
                        ForEach(results.workspaces) { ws in
                            MacPlaceWorkspaceRow(
                                workspace: ws,
                                isHovered: hoveredWorkspaceID == ws.id,
                                isSubmenuOpen: false,
                                showsFolderMeta: false
                            ) {
                                onPick(ws.id, nil)
                            }
                            .onHover { inside in
                                if inside { hoveredWorkspaceID = ws.id }
                                else if hoveredWorkspaceID == ws.id { hoveredWorkspaceID = nil }
                            }
                        }
                    }
                    if !results.folders.isEmpty {
                        groupLabel("Folders")
                            .padding(.top, results.workspaces.isEmpty ? 0 : 4)
                        ForEach(results.folders) { hit in
                            MacPlaceSearchFolderRow(hit: hit) {
                                onPick(hit.workspaceID, hit.folder.id)
                            }
                        }
                    }
                }
            }
            .padding(.horizontal, OrbitTokens.Menu.cardPadding)
            .padding(.bottom, OrbitTokens.Menu.cardPadding)
        }
    }

    private func groupLabel(_ title: String) -> some View {
        Text(title)
            .font(.orbitNote)
            .foregroundStyle(OrbitTokens.Palette.text3)
            .padding(.horizontal, 10)
            .padding(.top, 4)
            .padding(.bottom, 2)
    }
}

/// Option D cascading folder submenu card (`width: 250`, `max-height: 400`), opened beside the
/// hovered workspace row: `None` (plain, no icon) followed by each folder with a folder icon.
struct MacPlaceSubmenuCard: View {
    let workspace: NewSessionPlaceWorkspace
    let currentFolderID: String?
    let onPick: (_ folderID: String?) -> Void
    let onHoverChange: (Bool) -> Void

    var body: some View {
        ScrollView(.vertical) {
            LazyVStack(alignment: .leading, spacing: 2) {
                MacPlaceFolderRow(
                    title: "None",
                    systemImage: nil,
                    isSelected: workspace.isCurrent && currentFolderID == nil,
                    isMuted: true
                ) {
                    onPick(nil)
                }
                ForEach(workspace.folders) { folder in
                    MacPlaceFolderRow(
                        title: folder.name,
                        systemImage: "folder",
                        isSelected: workspace.isCurrent && currentFolderID == folder.id,
                        isMuted: false
                    ) {
                        onPick(folder.id)
                    }
                }
            }
            .padding(OrbitTokens.Menu.cardPadding)
        }
        .frame(width: MacPlaceMenuController.submenuWidth)
        .frame(maxHeight: MacPlaceMenuController.submenuMaxHeight)
        .clipShape(RoundedRectangle(cornerRadius: OrbitTokens.Menu.cornerRadius, style: .continuous))
        .background(
            RoundedRectangle(cornerRadius: OrbitTokens.Menu.cornerRadius, style: .continuous)
                .fill(OrbitTokens.Menu.background)
                .shadow(color: .black.opacity(0.08), radius: 16, y: 8)
                .shadow(color: .black.opacity(0.04), radius: 3, y: 2)
        )
        .overlay(
            RoundedRectangle(cornerRadius: OrbitTokens.Menu.cornerRadius, style: .continuous)
                .strokeBorder(OrbitTokens.Menu.border, lineWidth: 1)
        )
        .onHover { onHoverChange($0) }
    }
}

private struct MacPlaceWorkspaceRow: View {
    let workspace: NewSessionPlaceWorkspace
    let isHovered: Bool
    let isSubmenuOpen: Bool
    let showsFolderMeta: Bool
    let action: () -> Void

    private var backgroundFill: Color {
        if workspace.isCurrent { return OrbitTokens.Menu.itemSelectedBg }
        if isHovered || isSubmenuOpen { return OrbitTokens.Menu.itemHoverBg }
        return .clear
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(systemName: "terminal")
                    .font(.orbitListSubtitle)
                    .foregroundStyle(workspace.isCurrent ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text3)
                    .frame(width: 16)
                VStack(alignment: .leading, spacing: 1) {
                    Text(workspace.name)
                        .font(.orbitListTitle)
                        .fontWeight(workspace.isCurrent ? .semibold : .regular)
                        .foregroundStyle(workspace.isCurrent ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text1)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    if let machine = workspace.disambiguator {
                        Text(machine)
                            .font(.orbitFine)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                }
                Spacer(minLength: 8)
                if showsFolderMeta && !workspace.folders.isEmpty {
                    Text("\(workspace.folders.count)")
                        .font(.orbitNote)
                        .monospacedDigit()
                        .foregroundStyle(OrbitTokens.Palette.text4)
                }
                if workspace.isCurrent {
                    Image(systemName: "checkmark")
                        .font(.orbitBadge.weight(.semibold))
                        .foregroundStyle(OrbitTokens.Palette.brand)
                }
                if showsFolderMeta && !workspace.folders.isEmpty {
                    Image(systemName: "chevron.right")
                        .font(.orbitChevronFine)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, workspace.showMachineName ? 5 : 7)
            .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: OrbitTokens.Menu.itemCornerRadius, style: .continuous)
                    .fill(backgroundFill)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(workspace.isCurrent ? .isSelected : [])
    }
}

private struct MacPlaceFolderRow: View {
    let title: String
    let systemImage: String?
    let isSelected: Bool
    let isMuted: Bool
    let action: () -> Void
    @State private var hovering = false

    private var titleColor: Color {
        if isSelected { return OrbitTokens.Palette.brand }
        return isMuted ? OrbitTokens.Palette.text2 : OrbitTokens.Palette.text1
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if let systemImage {
                    Image(systemName: systemImage)
                        .font(.orbitListSubtitle)
                        .foregroundStyle(isSelected ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text3)
                        .frame(width: 16)
                }
                Text(title)
                    .font(.orbitListTitle)
                    .fontWeight(isSelected ? .semibold : .regular)
                    .foregroundStyle(titleColor)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer(minLength: 6)
                if isSelected {
                    Image(systemName: "checkmark")
                        .font(.orbitBadge.weight(.semibold))
                        .foregroundStyle(OrbitTokens.Palette.brand)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: OrbitTokens.Menu.itemCornerRadius, style: .continuous)
                    .fill(isSelected ? OrbitTokens.Menu.itemSelectedBg : hovering ? OrbitTokens.Menu.itemHoverBg : .clear)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .accessibilityAddTraits(isSelected ? .isSelected : [])
    }
}

private struct MacPlaceSearchFolderRow: View {
    let hit: NewSessionPlaceFolderHit
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(systemName: "folder")
                    .font(.orbitListSubtitle)
                    .foregroundStyle(hit.isCurrent ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text3)
                    .frame(width: 16)
                Text(hit.folder.name)
                    .font(.orbitListTitle)
                    .fontWeight(hit.isCurrent ? .semibold : .regular)
                    .foregroundStyle(hit.isCurrent ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text1)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer(minLength: 8)
                Text(hit.locationCaption)
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text4)
                    .lineLimit(1)
                    .truncationMode(.tail)
                if hit.isCurrent {
                    Image(systemName: "checkmark")
                        .font(.orbitBadge.weight(.semibold))
                        .foregroundStyle(OrbitTokens.Palette.brand)
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: OrbitTokens.Menu.itemCornerRadius, style: .continuous)
                    .fill(hit.isCurrent ? OrbitTokens.Menu.itemSelectedBg : hovering ? OrbitTokens.Menu.itemHoverBg : .clear)
            )
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .accessibilityAddTraits(hit.isCurrent ? .isSelected : [])
    }
}
#else
/// Native searchable sheet for iOS/iPadOS, matching `EngineSwitchSheet` and `SessionMoveSheet`:
/// workspaces at the root (with search across workspaces and folders) and folder drill-in on tap.
private struct IOSPlacePickerSheet: View {
    let workspaces: [NewSessionPlaceWorkspace]
    let currentWorkspaceID: String
    let currentFolderID: String?
    let onPick: (_ workspaceID: String, _ folderID: String?) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    private var isSearching: Bool {
        !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var searchResults: NewSessionPlaceSearchResults {
        NewSessionPlaceLogic.search(
            query: query,
            workspaces: workspaces,
            currentWorkspaceID: currentWorkspaceID,
            currentFolderID: currentFolderID
        )
    }

    var body: some View {
        NavigationStack {
            List {
                if isSearching {
                    if searchResults.isEmpty {
                        Text("No matches")
                            .foregroundStyle(.secondary)
                    } else {
                        if !searchResults.workspaces.isEmpty {
                            Section("Workspaces") {
                                ForEach(searchResults.workspaces) { ws in
                                    Button { onPick(ws.id, nil) } label: {
                                        workspaceRowLabel(ws, showsCount: false)
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                        }
                        if !searchResults.folders.isEmpty {
                            Section("Folders") {
                                ForEach(searchResults.folders) { hit in
                                    Button { onPick(hit.workspaceID, hit.folder.id) } label: {
                                        folderSearchRowLabel(hit)
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                        }
                    }
                } else {
                    Section {
                        ForEach(workspaces) { ws in
                            IOSPlaceWorkspaceRow(ws: ws, onPick: onPick)
                        }
                    }
                }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always),
                        prompt: "Find a workspace or folder")
            .navigationTitle("Runs in")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") { dismiss() }
                }
            }
            .navigationDestination(for: NewSessionPlaceWorkspace.self) { ws in
                IOSPlaceFoldersPage(
                    workspace: ws,
                    currentFolderID: ws.isCurrent ? currentFolderID : nil,
                    onPick: onPick,
                    onDone: { dismiss() }
                )
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func workspaceRowLabel(_ ws: NewSessionPlaceWorkspace, showsCount: Bool) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "terminal")
                .foregroundStyle(ws.isCurrent ? Color.accentColor : .secondary)
                .frame(width: 22)
            VStack(alignment: .leading, spacing: 2) {
                Text(ws.name)
                    .fontWeight(ws.isCurrent ? .semibold : .regular)
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                if let machine = ws.disambiguator {
                    Text(machine)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            if ws.isCurrent {
                Image(systemName: "checkmark")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Color.accentColor)
            }
            if showsCount && !ws.folders.isEmpty {
                Text("\(ws.folders.count)")
                    .font(.orbitLabel)
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
            }
        }
        .contentShape(Rectangle())
    }

    private func folderSearchRowLabel(_ hit: NewSessionPlaceFolderHit) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "folder")
                .foregroundStyle(hit.isCurrent ? Color.accentColor : .secondary)
                .frame(width: 22)
            VStack(alignment: .leading, spacing: 2) {
                Text(hit.folder.name)
                    .fontWeight(hit.isCurrent ? .semibold : .regular)
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                Text(hit.locationCaption)
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
            }
            Spacer(minLength: 8)
            if hit.isCurrent {
                Image(systemName: "checkmark")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Color.accentColor)
            }
        }
        .contentShape(Rectangle())
    }
}

private struct IOSPlaceFoldersPage: View {
    let workspace: NewSessionPlaceWorkspace
    let currentFolderID: String?
    let onPick: (_ workspaceID: String, _ folderID: String?) -> Void
    let onDone: () -> Void

    var body: some View {
        List {
            Section("Folders in \(workspace.name)") {
                Button { onPick(workspace.id, nil) } label: {
                    HStack(spacing: 12) {
                        Text("None")
                            .fontWeight(workspace.isCurrent && currentFolderID == nil ? .semibold : .regular)
                            .foregroundStyle(workspace.isCurrent && currentFolderID == nil ? .primary : .secondary)
                        Spacer(minLength: 8)
                        if workspace.isCurrent && currentFolderID == nil {
                            Image(systemName: "checkmark")
                                .font(.body.weight(.semibold))
                                .foregroundStyle(Color.accentColor)
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                ForEach(workspace.folders) { folder in
                    IOSPlaceFolderRow(
                        folder: folder,
                        isSelected: workspace.isCurrent && currentFolderID == folder.id,
                        onPick: { onPick(workspace.id, folder.id) }
                    )
                }
            }
        }
        .navigationTitle(workspace.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button("Done") { onDone() }
            }
        }
    }
}

private struct IOSPlaceWorkspaceRow: View {
    let ws: NewSessionPlaceWorkspace
    let onPick: (_ workspaceID: String, _ folderID: String?) -> Void

    var body: some View {
        if ws.folders.isEmpty {
            Button { onPick(ws.id, nil) } label: { label(showsCount: false) }
                .buttonStyle(.plain)
        } else {
            NavigationLink(value: ws) { label(showsCount: true) }
        }
    }

    private func label(showsCount: Bool) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "terminal")
                .foregroundStyle(ws.isCurrent ? Color.accentColor : .secondary)
                .frame(width: 22)
            VStack(alignment: .leading, spacing: 2) {
                Text(ws.name)
                    .fontWeight(ws.isCurrent ? .semibold : .regular)
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                if let machine = ws.disambiguator {
                    Text(machine)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            if ws.isCurrent {
                Image(systemName: "checkmark")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(Color.accentColor)
            }
            if showsCount && !ws.folders.isEmpty {
                Text("\(ws.folders.count)")
                    .font(.orbitLabel)
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
            }
        }
        .contentShape(Rectangle())
    }
}

private struct IOSPlaceFolderRow: View {
    let folder: SessionFolder
    let isSelected: Bool
    let onPick: () -> Void

    var body: some View {
        Button(action: onPick) {
            HStack(spacing: 12) {
                Image(systemName: "folder")
                    .foregroundStyle(isSelected ? Color.accentColor : .secondary)
                    .frame(width: 22)
                Text(folder.name)
                    .fontWeight(isSelected ? .semibold : .regular)
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                Spacer(minLength: 8)
                if isSelected {
                    Image(systemName: "checkmark")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(Color.accentColor)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}
#endif

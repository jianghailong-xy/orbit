import SwiftUI
import OrbitKit

/// One row of a session list, whichever kind it is. This is the shell every row goes through, so a
/// row feature — the tap wrapper, the swipe actions, the long-press menu, the drag source and the
/// selection tag — is built once instead of once per row kind. What differs is passed in: the
/// content, the actions, and what a tap opens. There is no branch here on whether the subject is a
/// plain session or a project's coordinator; both are sessions, and a project row names its
/// coordinator as the subject.
struct SessionListRow<Content: View>: View {
    @Environment(AppModel.self) private var app
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.inProjectColumn) private var inProjectColumn
    /// Lights the row for a conversation other than its own subject's: a project row's member.
    let lit: Bool
    #endif
    /// The session behind the row: the session itself, or a project's coordinator. Its id is the
    /// row's selection tag and what a drag carries.
    let subject: Session
    /// Set for a project row in the workspace's session list so the Mac keeps that row highlighted
    /// while any member of its project is open in the conversation pane (web `ProjectEntryRow`).
    let projectID: String?
    /// The next row in the same section on macOS, so this row hides its bottom hairline whenever
    /// the row immediately below it draws a rounded selection or hover pill.
    let nextSessionID: String?
    let nextProjectID: String?
    let navigation: SessionRowNavigation
    /// What a tap opens. Nil opens the subject itself: through the `List`'s selection in the
    /// three-column shell, through `AppModel.openSessionRow` in the compact one. A project row passes
    /// its own target — the project's sessions page, or the member waiting on you.
    let onOpen: (() -> Void)?
    let leading: () -> [RowSwipeAction]
    let trailing: () -> [RowSwipeAction]
    /// Whether a full swipe runs the first leading action.
    let leadingFullSwipe: Bool
    /// Whether the row may be picked up and dropped on a folder (the Mac and the iPad).
    let draggable: Bool
    let drag: SessionDragState?
    /// The title the drag's preview card shows.
    let dragTitle: String
    let content: Content
    // Erased at the lazy closure boundary so every row kind does not embed its full `@ViewBuilder`
    // menu opaque type into `SessionListRow` / `MacSessionRowHighlight` generic metadata (which drove
    // ~78% of `SessionListRow.body` startup time in `swift_getTypeByMangledName`).
    let menu: () -> AnyView
    #if os(macOS)
    let hoverMenuItems: ((SessionPick?) -> [OrbitMenuNode])?
    #endif

    init<Menu: View>(subject: Session, projectID: String? = nil,
         nextSessionID: String? = nil, nextProjectID: String? = nil,
         navigation: SessionRowNavigation, onOpen: (() -> Void)? = nil,
         leading: @autoclosure @escaping () -> [RowSwipeAction] = [],
         trailing: @autoclosure @escaping () -> [RowSwipeAction] = [],
         leadingFullSwipe: Bool = false,
         draggable: Bool = false, drag: SessionDragState? = nil, dragTitle: String,
         lit: Bool = false,
         hoverMenuItems: ((SessionPick?) -> [OrbitMenuNode])? = nil,
         @ViewBuilder content: () -> Content, @ViewBuilder menu: @escaping () -> Menu) {
        self.subject = subject
        self.projectID = projectID
        self.nextSessionID = nextSessionID
        self.nextProjectID = nextProjectID
        self.navigation = navigation
        self.onOpen = onOpen
        self.leading = leading
        self.trailing = trailing
        self.leadingFullSwipe = leadingFullSwipe
        self.draggable = draggable
        self.drag = drag
        self.dragTitle = dragTitle
        #if os(macOS)
        self.hoverMenuItems = hoverMenuItems
        #else
        self.lit = lit
        #endif
        self.content = content()
        self.menu = { AnyView(menu()) }
    }

    var body: some View {
        #if os(macOS)
        // Keeping the row body a single statically unary `ZStack` (with `.tag`, `.contextMenu`,
        // drag and row chrome attached directly to it) lets SwiftUI's `ForEach` / `OutlineListCoordinator`
        // prove `viewsPerElement == 1` and index rows in O(1) instead of scanning `DynamicViewList`
        // linearly per row (O(N²) on every list diff).
        ZStack(alignment: .leading) {
            if let onOpen {
                Button(action: onOpen) { label }
                    .buttonStyle(.plain)
            } else {
                label
            }
        }
        .frame(maxWidth: .infinity, minHeight: OrbitTokens.ListRow.sessionHeight, alignment: .leading)
        .contentShape(Rectangle())
        .tag(subject.id)
        .contextMenu { LazyContextMenu(build: menu) }
        .sessionDragSource(subject, enabled: draggable, drag: drag, title: dragTitle)
        // The web's session row: 52 tall (main 59acdc1847), 14pt title, brand tint when selected, grey wash + trailing ⋯ on hover,
        // and a faint full-row-width hairline inside the 20pt pane gutter.
        // Isolated in its own modifier so changing the selected/hovered row never re-evaluates the row's
        // content or eagerly builds its menu.
        .modifier(MacSessionRowHighlight(sessionID: subject.id, projectID: projectID,
                                         nextSessionID: nextSessionID, nextProjectID: nextProjectID,
                                         menu: menu, hoverMenuItems: hoverMenuItems))
        .listRowInsets(EdgeInsets())
        .listRowSeparator(.hidden)
        .listRowBackground(Color.clear)
        #else
        swipeable(wrapped)
            // Both are read off the view the `List` hosts as its row, so they attach here — outside
            // the `Button` where the compact shape has one, never to its label (see `wrapped`).
            // Only the three-column shell (the iPad) picks a row up; the phone keeps its long press.
            .sessionDragSource(subject, enabled: draggable && navigation == .selection, drag: drag, title: dragTitle)
            .listRowInsets(inProjectColumn
                ? EdgeInsets(top: 4, leading: ProjectColumnLayout.gutter, bottom: 4, trailing: ProjectColumnLayout.gutter)
                : nil)
            // The open conversation's row, in both of the iPad's lists: a soft rounded fill the row's
            // own colours stay readable on, in place of the system's full-width block.
            .listRowBackground(selected ? SessionRowSelectionFill() : nil)
            .listRowSeparator(selected ? .hidden : .automatic)
        #endif
    }

    #if os(iOS)
    private var selected: Bool {
        navigation == .selection && (lit || app.isHighlightedRow(storageKey: PublicID.storageKey(subject.id)))
    }
    #endif

    /// Who moves the screen: the three-column `List`'s selection, or the compact row's own press.
    /// A row with its own open target is a `Button` in either shape; the project row is the one that
    /// is, so a click still opens the project's sessions page while its tag lets the arrow keys
    /// select the coordinator beside it.
    @ViewBuilder private var wrapped: some View {
        switch navigation {
        case .selection:
            if let onOpen {
                Button(action: onOpen) { label }
                    .buttonStyle(.plain)
                    .tag(subject.id)
            } else {
                label.tag(subject.id)
            }
        case .push:
            // A `Button`, not a `NavigationLink(value:)`: the link's disclosure indicator has no
            // usable hiding place on iOS 17/18 (see `AppModel.push`). `.foregroundStyle(.primary)`:
            // a button's label otherwise inherits the accent tint, and the rows are unchanged by
            // design (only the wrapper is new).
            Button {
                if let onOpen { onOpen() } else { app.openSessionRow(subject) }
            } label: {
                label
            }
        }
    }

    private var label: some View {
        #if os(macOS)
        content.foregroundStyle(OrbitTokens.Palette.text1)
        #else
        // `Color.primary`, not `.primary`: a list with focus gives its selected row a white style for
        // the block it would draw, and `.primary` is the first level of that.
        content.foregroundStyle(Color.primary)
        #endif
    }

    /// The compact list's rows draw their own circles on iOS 26. The regular-width list keeps the
    /// system's buttons: its rows are selected in place, and the circles draw the row's separators
    /// themselves, which a selected row's would need to follow. macOS uses the right-click context
    /// menu only (skipping eager swipe-action construction per row).
    @ViewBuilder private func swipeable<Row: View>(_ row: Row) -> some View {
        #if os(iOS)
        if #available(iOS 26.0, *),
           SessionListPresentation.resolve(isCompactWidth: horizontalSizeClass == .compact) == .compact {
            let leading = self.leading()
            let trailing = self.trailing()
            row
                .contextMenu { LazyContextMenu(build: menu) }
                .circleSwipeActions(id: subject.id, leading: leading, trailing: trailing,
                                    leadingFullSwipe: leadingFullSwipe)
        } else {
            systemSwipeActions(row)
        }
        #else
        row.contextMenu { LazyContextMenu(build: menu) }
        #endif
    }

    private func systemSwipeActions<Row: View>(_ row: Row) -> some View {
        let leading = self.leading()
        let trailing = self.trailing()
        return row
            .swipeActions(edge: .leading, allowsFullSwipe: leadingFullSwipe) {
                ForEach(leading) { $0.menuItem }
            }
            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                ForEach(trailing) { $0.menuItem }
            }
            .contextMenu { LazyContextMenu(build: menu) }
    }
}

#if os(iOS)
/// The open conversation's row on the iPad, as the web and the Mac tint theirs.
private struct SessionRowSelectionFill: View {
    /// Stronger on black, where the light tint all but disappears. A dynamic colour, resolved as it is
    /// drawn: the list keeps a row's background when only the appearance changes.
    private static let tint = Color(uiColor: UIColor { traits in
        UIColor(Color.accentColor).resolvedColor(with: traits)
            .withAlphaComponent(traits.userInterfaceStyle == .dark ? 0.28 : 0.12)
    })

    var body: some View {
        RoundedRectangle(cornerRadius: 8, style: .continuous)
            .fill(Self.tint)
            .padding(.horizontal, 6)
            .padding(.vertical, 1)
    }
}

extension EnvironmentValues {
    /// Set on the rows of the iPad's right-hand project column, which draw for its narrow width.
    @Entry var inProjectColumn = false
}

extension DynamicTypeSize {
    /// A right sidebar's text on the iPad: three steps under the reader's own (Large's 17pt body
    /// becomes 14, the web's size), so a larger choice still grows it.
    var sidebar: DynamicTypeSize {
        let sizes = DynamicTypeSize.allCases
        return sizes[max(0, (sizes.firstIndex(of: self) ?? 0) - 3)]
    }
}
#endif

/// Defers evaluating the row's menu builder until the context menu actually opens. SwiftUI's
/// `.contextMenu(menuItems:)` invokes its `@ViewBuilder` closure eagerly during row layout, so
/// wrapping the builder in a child `View` avoids building every row's menu items upfront.
private struct LazyContextMenu: View {
    let build: () -> AnyView
    var body: some View { build() }
}

#if os(macOS)
private struct MacSessionRowHoverProbeIDKey: EnvironmentKey {
    static let defaultValue: String? = nil
}

extension EnvironmentValues {
    /// Test-only hook used by `MacSessionRowHoverShotsTests` to toggle a row's `@State hovering`
    /// after the `List` (`NSTableView`) has mounted, verifying live cell repainting on macOS.
    var macSessionRowHoverProbeID: String? {
        get { self[MacSessionRowHoverProbeIDKey.self] }
        set { self[MacSessionRowHoverProbeIDKey.self] = newValue }
    }
}

/// Preconverted dynamic hover colors for macOS session rows (hoisted outside the generic
/// `MacSessionRowHighlight<MenuContent>` since Swift forbids static stored properties on generic types).
private enum MacSessionRowHoverPalette {
    /// Opaque composited surface for the trailing fade behind the hover `⋯` button on a selected or
    /// picked row, matching web's `linear-gradient(var(--session-menu-surface), …), var(--bg-base)`.
    static let selectedHoverSurface = Color(
        light: Color(red: 225 / 255, green: 235 / 255, blue: 255 / 255),
        dark: Color(red: 45 / 255, green: 57 / 255, blue: 86 / 255)
    )
    /// The `⋯` button fill on a selected/picked row (`color-mix(in srgb, var(--brand) 10%, var(--session-menu-surface))`).
    static let selectedKebabFill = Color(
        light: Color(red: 208 / 255, green: 223 / 255, blue: 255 / 255),
        dark: Color(red: 50 / 255, green: 65 / 255, blue: 103 / 255)
    )
}

/// Applies the macOS web-parity row chrome (20pt pane gutter, faint full-width bottom hairline,
/// selection/hover fills, and hover-revealed `⋯` actions button) in its own modifier so changing the
/// selected or hovered session only re-evaluates this row's chrome instead of the row's content or
/// eagerly building menus for unhovered rows.
private struct MacSessionRowHighlight: ViewModifier {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app
    @Environment(\.sessionPick) private var pick
    @Environment(\.macSessionRowHoverProbeID) private var hoverProbeID
    @Environment(\.sessionRowShowsHairline) private var rowShowsHairline
    let sessionID: String
    let sessionStorageKey: String
    let projectID: String?
    let projectStorageKey: String?
    let nextSessionID: String?
    let nextSessionStorageKey: String?
    let nextProjectStorageKey: String?
    let menu: () -> AnyView
    let hoverMenuItems: ((SessionPick?) -> [OrbitMenuNode])?
    @State private var hovering = false
    @State private var menuOpen = false
    @State private var hoverID = UUID()

    init(sessionID: String, projectID: String?,
         nextSessionID: String?, nextProjectID: String?,
         menu: @escaping () -> AnyView,
         hoverMenuItems: ((SessionPick?) -> [OrbitMenuNode])?) {
        self.sessionID = sessionID
        self.sessionStorageKey = PublicID.storageKey(sessionID)
        self.projectID = projectID
        self.projectStorageKey = projectID.map(PublicID.storageKey)
        self.nextSessionID = nextSessionID
        self.nextSessionStorageKey = nextSessionID.map(PublicID.storageKey)
        self.nextProjectStorageKey = nextProjectID.map(PublicID.storageKey)
        self.menu = menu
        self.hoverMenuItems = hoverMenuItems
    }

    private var isSelected: Bool {
        if let pick { return pick.ids.contains(sessionID) }
        // This row's own cell: a switch redraws only the rows whose highlight changes.
        if app.isHighlightedRow(storageKey: sessionStorageKey) { return true }
        // A project row also lights for any member open in the conversation, so it (one of few) still
        // follows the selection itself.
        guard let projectStorageKey, let selectedID = app.selectedAgentSessionID else { return false }
        guard let selectedProjectID = app.session(id: selectedID)?.projectMembership?.projectId else { return false }
        return PublicID.storageKey(selectedProjectID) == projectStorageKey
    }

    /// True when the row directly below this one draws a rounded selection or hover pill, so this
    /// row hides its bottom hairline instead of letting square hairline ends overhang those corners.
    private var nextRowHighlighted: Bool {
        if let nextSessionStorageKey {
            if let pick, let nextSessionID, pick.ids.contains(nextSessionID) { return true }
            if app.isHighlightedRow(storageKey: nextSessionStorageKey) { return true }
            if OrbitExclusiveRowHover.isSessionHovered(storageKey: nextSessionStorageKey) { return true }
        }
        guard let nextProjectStorageKey, let selectedID = app.selectedAgentSessionID else { return false }
        guard let selectedProjectID = app.session(id: selectedID)?.projectMembership?.projectId else { return false }
        return PublicID.storageKey(selectedProjectID) == nextProjectStorageKey
    }

    func body(content: Content) -> some View {
        let selected = isSelected
        let activeHover = (hovering && !OrbitExclusiveRowHover.isOnHeldRow) || menuOpen
        let showHairline = rowShowsHairline && !selected && !activeHover && !nextRowHighlighted
        content
            .orbitListRowContentBackground(selected: selected, hovered: activeHover, minHeight: OrbitTokens.ListRow.sessionHeight)
            .overlay(alignment: .trailing) {
                if activeHover {
                    hoverMenu(selected: selected)
                }
            }
            .overlay(alignment: .bottom) {
                if showHairline {
                    Rectangle()
                        .fill(OrbitTokens.Palette.bgHover)
                        .frame(height: 1)
                }
            }
            .contentShape(Rectangle())
            .onHover { inside in
                hovering = inside
                let hovering = $hovering
                OrbitExclusiveRowHover.set(hoverID, hovering: inside) { hovering.wrappedValue = false }
            }
            .onChange(of: activeHover) { _, active in
                OrbitExclusiveRowHover.setSessionHovered(storageKey: sessionStorageKey, active: active)
            }
            .onDisappear {
                if hovering || menuOpen {
                    OrbitExclusiveRowHover.setSessionHovered(storageKey: sessionStorageKey, active: false)
                }
            }
            .onChange(of: hoverProbeID) { _, id in
                if let id { hovering = (id == sessionID) } else if hovering { hovering = false }
            }
            .padding(.leading, OrbitTokens.Space.listRowPaneLeading)
            .padding(.trailing, OrbitTokens.Space.listRowPaneTrailing)
    }

    private func hoverMenu(selected: Bool) -> some View {
        let surface = selected ? MacSessionRowHoverPalette.selectedHoverSurface : OrbitTokens.Palette.bgHover
        let buttonFill = selected ? MacSessionRowHoverPalette.selectedKebabFill : OrbitTokens.Palette.bgHoverStrong
        return ZStack(alignment: .trailing) {
            LinearGradient(
                stops: [
                    .init(color: surface.opacity(0), location: 0),
                    .init(color: surface, location: 0.42),
                    .init(color: surface, location: 1),
                ],
                startPoint: .leading,
                endPoint: .trailing
            )
            .frame(width: OrbitTextScale.points(68))
            .clipShape(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
            .allowsHitTesting(false)

            if let hoverMenuItems {
                OrbitMenu(align: .trailing, minWidth: 200, onOpenChange: { menuOpen = $0 }) {
                    hoverMenuItems(pick)
                } label: { _ in
                    Image(systemName: "ellipsis")
                        .font(.orbitSidebarIcon)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .frame(width: OrbitTextScale.points(32), height: OrbitTextScale.points(32))
                        .background(
                            RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                                .fill(buttonFill)
                        )
                        .contentShape(Rectangle())
                }
                .accessibilityLabel(l10n.t(OrbitL10n.Sessions.listMoreActions))
                .padding(.trailing, OrbitTextScale.points(8))
            } else {
                Menu {
                    LazyContextMenu(build: menu)
                } label: {
                    Image(systemName: "ellipsis")
                        .font(.orbitSidebarIcon)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .frame(width: OrbitTextScale.points(32), height: OrbitTextScale.points(32))
                        .background(
                            RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                                .fill(buttonFill)
                        )
                        .contentShape(Rectangle())
                }
                .macPlainMenu()
                .accessibilityLabel(l10n.t(OrbitL10n.Sessions.listMoreActions))
                .padding(.trailing, OrbitTextScale.points(8))
            }
        }
    }
}
#endif

/// One entry of a session list: a project's row (backed by its coordinator), or a plain session's,
/// both through `SessionListRow`. The workspace list and a folder's page draw every entry through
/// this one builder, so the two shells cannot drift apart.
struct SessionListEntryRow: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app
    /// The session the list's grouping produced. For a project entry this is the synthetic session
    /// keyed by the project's id (`SessionProjectEntry.timeGroupingSession`), which is how the
    /// caller finds `project` in its rows.
    let session: Session
    /// This entry's own project row and mark, looked up by the caller: never the list's whole
    /// dictionaries, which SwiftUI would compare in full for every row on every list update
    /// (a watchdog kill on iOS, 2026-12-04).
    let project: SessionProjectRow?
    let mark: SessionProjectMark?
    let view: SessionView
    let agentID: String
    let navigation: SessionRowNavigation
    let drag: SessionDragState
    /// Whether the list offers somewhere to drop a row (folder rows, or a folder's page head).
    let dropTargets: Bool
    var nextSessionID: String? = nil
    var nextProjectID: String? = nil
    let onTag: (Session) -> Void
    let onShare: (Session) -> Void
    let onMove: (Session) -> Void

    var body: some View {
        #if os(macOS)
        // One unconditional `SessionListRow` shell (no top-level `_ConditionalContent` between
        // project and plain rows) so macOS's `List` sees a statically unary row view and diffs in
        // O(N) rather than O(N²). Project vs plain content switches inside `SessionListRow`'s
        // unary `ZStack`, and menus build lazily inside `LazyContextMenu`.
        let rowSubject = project?.coordinator ?? session
        let rowDraggable: Bool = if let project {
            project.coordinator.map {
                navigation == .selection && SessionFolderDrag.draggable(
                    projectCoordinator: $0, view: view, dropTargets: dropTargets)
            } ?? false
        } else {
            SessionFolderDrag.draggable(session, view: view, hasProjectMark: mark != nil,
                                        dropTargets: dropTargets)
        }
        SessionListRow(
            subject: rowSubject,
            projectID: project?.projectId,
            nextSessionID: nextSessionID,
            nextProjectID: nextProjectID,
            navigation: navigation,
            onOpen: project.map { row in { openProjectRow(row) } },
            draggable: rowDraggable,
            drag: drag,
            dragTitle: project?.title ?? session.title ?? l10n.t(OrbitL10n.Sessions.listUntitled),
            hoverMenuItems: { pick in
                if let project {
                    return SessionProjectListRow.menuNodes(
                        row: project, view: view, agentID: agentID, app: app, onMove: onMove
                    )
                }
                return SessionRowContextMenu.menuNodes(
                    session: session,
                    model: app,
                    pick: pick,
                    scope: view,
                    onTag: { onTag(session) },
                    onMove: { onMove(session) },
                    onSessions: mark.map { mark in
                        { app.openMacProjectSessions(SessionProjectAddress(projectID: mark.projectId,
                                                                           agentID: agentID, view: view),
                                                     opening: session) }
                    }
                )
            },
            content: {
                if let project {
                    SessionProjectRowView(row: project).equatable()
                } else {
                    AgentSessionRow(
                        session: session,
                        deleted: view == .trash,
                        showCompletedMark: view == .all && session.effectiveLifecycleState == .completed,
                        projectMark: mark
                    ).equatable()
                }
            },
            menu: {
                if let project {
                    SessionProjectListRow(row: project, view: view, agentID: agentID,
                                          navigation: navigation, drag: drag, dropTargets: dropTargets,
                                          onMove: onMove, menuOnly: true)
                } else {
                    SessionRowContextMenu(
                        session: session, scope: view,
                        onTag: { onTag(session) },
                        onMove: { onMove(session) },
                        onSessions: mark.map { mark in
                            { app.openMacProjectSessions(SessionProjectAddress(projectID: mark.projectId,
                                                                               agentID: agentID, view: view),
                                                         opening: session) }
                        })
                }
            })
        #else
        if let project {
            SessionProjectListRow(row: project, view: view, agentID: agentID, navigation: navigation,
                                  drag: drag, dropTargets: dropTargets, onMove: onMove)
        } else {
            SessionRow(
                session: session, navigation: navigation, scope: view, projectMark: mark,
                onTag: { onTag(session) }, onShare: { onShare(session) }, onMove: { onMove(session) },
                onSessions: mark.map { mark in
                    { app.openProjectSessions(SessionProjectAddress(projectID: mark.projectId,
                                                                    agentID: agentID, view: view)) }
                },
                draggable: SessionFolderDrag.draggable(session, view: view, hasProjectMark: mark != nil,
                                                       dropTargets: dropTargets),
                drag: drag)
        }
        #endif
    }

    #if os(macOS)
    private func openProjectRow(_ row: SessionProjectRow) {
        let address = SessionProjectAddress(projectID: row.projectId, agentID: agentID, view: view)
        app.openMacProjectRow(row, address: address)
    }
    #endif
}

extension SessionListEntryRow: Equatable {
    static func == (lhs: SessionListEntryRow, rhs: SessionListEntryRow) -> Bool {
        lhs.session == rhs.session
            && lhs.project == rhs.project
            && lhs.mark == rhs.mark
            && lhs.view == rhs.view
            && lhs.agentID == rhs.agentID
            && lhs.navigation == rhs.navigation
            && lhs.drag === rhs.drag
            && lhs.dropTargets == rhs.dropTargets
            && lhs.nextSessionID == rhs.nextSessionID
            && lhs.nextProjectID == rhs.nextProjectID
    }
}

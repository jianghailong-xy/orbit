import SwiftUI
import OrbitKit
#if os(macOS)
import AppKit
import QuartzCore
#endif

/// The app shell: a three-column split mirroring the web AppShell — navigation/Workspaces, the
/// selected section's list, and a detail pane. On iPad the first column is the iPhone's navigation
/// drawer itself; macOS draws the same rail as a source list (`SectionSidebar`).
struct MainView: View {
    @Environment(AppModel.self) private var model
    /// Whether the first column is on screen. It routes — app sections plus a workspace picker —
    /// rather than being a level you read through, and every section swaps both columns to its
    /// right, so holding it resident spends width the detail pane never gets back. iPad starts it
    /// collapsed; macOS keeps its source list open. Either way the last choice is remembered, and
    /// SwiftUI keeps the toggle on the leading edge of whichever column is leftmost, so the way
    /// back is always on screen.
    #if os(iOS)
    @AppStorage("shell.sidebarVisible") private var sidebarVisible = false
    #else
    @AppStorage("shell.sidebarVisible") private var sidebarVisible = true
    #endif
    /// `.doubleColumn` hides only the sidebar — `.detailOnly` would take the session list with it.
    @State private var columnVisibility: NavigationSplitViewVisibility = .doubleColumn
    /// The first column folded for the shell rather than by the reader: while the wiki chat is a column beside the
    /// page (wiki-chat design §9: the directory, the page and the chat), so the page keeps its width, or while an iPad
    /// window is taller than wide, where three columns leave the detail too narrow to read. It comes back as it was
    /// once neither holds, and is never saved as the reader's choice.
    @State private var folded = false
    /// The window is taller than wide: an iPad turned to portrait, or a tall Stage Manager window.
    @State private var portrait = false
    #if os(iOS)
    /// The iPad window's width, used with `portrait` to decide whether a task run's right sidebar
    /// opens by default (`TaskRunSidebarLayout.iPadRoomy`).
    @State private var windowWidth: CGFloat = 0
    #endif
    #if os(macOS)
    /// Settings and its machines are one full page on the web: its own sidebar, its own pages (`SettingsMacShell`).
    @State private var settingsNav = SettingsMacNav()
    /// Whether `MacPagePanel` currently has room to dock the task right sidebar beside the conversation.
    @State private var macTaskSidebarRoomy = false
    /// The sidebar's width as dragged on the Mac, starting at the web's 280pt rail.
    @State private var macSidebarWidth: CGFloat = MacChromeLayout.webSidebarWidth
    /// The main window's width, which caps how far the rail grows with the text size.
    @State private var macWindowWidth: CGFloat = 0
    /// `macSidebarWidth` is kept at actual size; it is drawn at the text size (⌘+ / ⌘−), so the rail grows with its
    /// words, up to a quarter of the window.
    private var macSidebarDrawnWidth: CGFloat { OrbitTextScale.column(macSidebarWidth, share: 0.25, of: macWindowWidth) }
    /// Whether the main window is currently in native macOS fullscreen (traffic lights hidden).
    @State private var macWindowFullScreen = false
    /// True during a sidebar collapse/expand animation so `MacPagePanel` defers intermediate
    /// geometry threshold updates until the width glide settles.
    @State private var macSidebarAnimating = false
    /// True from `willEnter`/`willExitFullScreen` to the matching `did…`: the window resizes live through the
    /// transition, and a `List` destroyed then (the project column moving between docked and overlay, or the task
    /// panel undocking) reloads its rows mid-teardown and traps in SwiftUI's environment lookup (beta.200 crash).
    /// `MacPagePanel` holds those swaps until the transition ends, as it does for the sidebar glide.
    @State private var macWindowFullScreenTransition = false
    /// Whether the pointer is peeking the collapsed sidebar from the window's leading edge.
    @State private var macSidebarPeek = false
    /// Pending hover open/close task for the edge-peek drawer so brisk cursor passes don't flicker.
    @State private var macSidebarPeekTask: Task<Void, Never>?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private var inSettings: Bool { model.selectedSection == .settings || model.selectedSection == .runners }
    #endif

    #if os(iOS)
    private var iPadSidebarColumn: some View {
        sidebar
            // Wide enough that a workspace and its runner both survive: two rows can share a
            // name ("orbit" on two different runners) and the runner is what tells them apart,
            // so truncating it costs the only distinguishing text on the row.
            .navigationSplitViewColumnWidth(min: 260, ideal: 320, max: 360)
    }

    /// Drive's column while its chat is docked: the window less the sidebar (when it shows) and the Wiki card's width
    /// with its 8pt gaps, so Drive's card is as wide as the Wiki's.
    private var driveColumnWidth: CGFloat {
        let sidebar: CGFloat = columnVisibility == .all ? 320 : 0
        let card = CGFloat(WikiChatLogic.Column.ideal(Double(windowWidth))) + 16
        return max(320, windowWidth - sidebar - card - 1)
    }

    private var iPadDetailColumn: some View {
        // The page is kept mounted under the task, so the conversation's scroll position and
        // its live transcript are exactly what closing returns to. Over an active conversation
        // on a roomy iPad window, the task docks as a trailing column beside the conversation
        // (`AgentConsoleDetail`) instead of covering it; narrow windows and other pages keep
        // the overlay here.
        let dockedTask = iPadTaskSidebarDocked
        return ZStack {
            SectionDetail(section: model.selectedSection)
                .environment(\.iPadTaskSidebarWidth, iPadTaskSidebarWidth)
                .environment(\.wikiChatBesideShell, true)
                .orbitPaneBackground()
                .accessibilityHidden(model.taskOverPageID != nil && !dockedTask)
            if model.taskOverPageID != nil && !dockedTask { TaskOverPagePanel() }
        }
    }
    #endif

    var body: some View {
        @Bindable var model = model
        Group {
            #if os(iOS)
            // The wiki chat's card stands beside the whole split view, not inside the page's column, so the page's
            // toolbar stays over the page and the chat's head is the top of its card (the web's and the Mac's).
            HStack(spacing: 0) {
                if model.selectedSection == .drive && !DriveChatDock.docked(model) {
                    // Drive with its chat folded (or on Trash, Storage) has no middle column: the drive is the page,
                    // the whole width. Two columns fold the sidebar to `.detailOnly` where three fold it to
                    // `.doubleColumn`; the binding maps one onto the other so the kept preference is unchanged.
                    NavigationSplitView(columnVisibility: Binding(
                        get: { columnVisibility == .all ? .all : .detailOnly },
                        set: { columnVisibility = $0 == .detailOnly ? .doubleColumn : .all })) {
                        iPadSidebarColumn
                    } detail: {
                        iPadDetailColumn
                    }
                } else if model.selectedSection == .drive {
                    // With its chat open, Drive is the middle column and the chat's card the last, as wide as the
                    // Wiki's card: the drive's column is sized to leave exactly that, so the drive stays the page and
                    // its title, search and toolbar end where the card begins. `.balanced` tiles the columns with the
                    // sidebar folded too: the automatic style overlays them there (portrait), which left the chat
                    // alone on screen. The drive's minimum lets iPadOS narrow it rather than drop it.
                    NavigationSplitView(columnVisibility: $columnVisibility) {
                        iPadSidebarColumn
                    } content: {
                        SectionContent(section: model.selectedSection)
                            .orbitPaneBackground()
                            .navigationSplitViewColumnWidth(min: 320, ideal: driveColumnWidth, max: driveColumnWidth)
                    } detail: {
                        iPadDetailColumn
                    }
                    .navigationSplitViewStyle(.balanced)
                } else {
                    NavigationSplitView(columnVisibility: $columnVisibility) {
                        iPadSidebarColumn
                    } content: {
                        SectionContent(section: model.selectedSection)
                            .orbitPaneBackground()
                            // The regular-iPad session column carries a visible three-way scope control and
                            // two-line rows — but SwiftUI reads *this column's own* width for the size class
                            // the column sees. At the previous 330 ideal it settled near 282pt and reported
                            // `.compact`, which quietly routed the column through the iPhone layout: large
                            // title instead of inline, no scope control, iPhone row density. Ask for width
                            // that clears the regular threshold, and leave SwiftUI free to collapse the split
                            // when the window narrows.
                            // While Scheduled's chat card is the detail column, the list takes the rest so the
                            // card keeps the Wiki card's width (`iPadChatCardListWidth`).
                            .navigationSplitViewColumnWidth(min: 320, ideal: iPadChatCardListWidth ?? 420,
                                                            max: max(480, iPadChatCardListWidth ?? 0))
                    } detail: {
                        iPadDetailColumn
                    }
                }
                if let open = iPadWikiChat {
                    WikiChatSideCard(chat: open.chat, scope: open.space.id,
                                     width: CGFloat(WikiChatLogic.Column.ideal(Double(windowWidth))))
                        .transition(.move(edge: .trailing).combined(with: .opacity))
                }
            }
            .animation(.snappy(duration: 0.25), value: iPadWikiChat != nil)
            #else
            // The web's shell (board docs/mocks/macos-web-alignment, Shared foundation): a flat sidebar sitting
            // directly on the grey canvas (not `NavigationSplitView`, which macOS 26 wraps in a floating Liquid Glass
            // card), beside one white rounded panel holding the section's list and detail (`MacPagePanel`, which keeps
            // the page mounted under a task opened over it).
            //
            // One window bar (project "macOS one window bar", layout A): the 44pt band from y = 8 to 52pt is grey
            // canvas across the whole window. The traffic lights and each column's head sit on it (center_y = 30pt);
            // every white card starts under it at y = 52pt (`MacChromeLayout.panelTop`).
            //
            // When collapsed, the left drawer glides to the web's 56pt icon rail (`CollapsedSidebarRail`), windowed
            // and fullscreen alike: the lights reach past it onto the bar, never over a white card. Settings has no
            // rail on the web: there the drawer glides to 0pt while `MacPagePanel` keeps its 8pt canvas frame (gliding
            // only its leading margin 0 -> 8pt), and `[◧]` anchors beside the traffic lights (or at x=14pt in
            // fullscreen) on the bar unless the drawer is peeking.
            let sidebarOpen = columnVisibility == .all
            let railShown = !sidebarOpen && !inSettings
            let railWidth = MacChromeLayout.railWidth(fullScreen: macWindowFullScreen)
            let sidebarContainerWidth: CGFloat = sidebarOpen ? macSidebarDrawnWidth : railShown ? railWidth : 0
            ZStack(alignment: .topLeading) {
                HStack(spacing: 0) {
                    ZStack(alignment: .topLeading) {
                        if sidebarOpen {
                            macSidebarContent
                                .frame(width: macSidebarDrawnWidth)
                                .overlay(alignment: .trailing) {
                                    SidebarResizeHandle(width: Binding(get: { macSidebarDrawnWidth },
                                                                       set: { macSidebarWidth = $0 / OrbitTextScale.shared.factor }),
                                                        range: OrbitTextScale.points(OrbitTokens.Sidebar.minWidth)...OrbitTextScale.points(OrbitTokens.Sidebar.maxWidth))
                                }
                                .transition(.opacity)
                        } else if railShown {
                            CollapsedSidebarRail(width: railWidth)
                                .transition(.opacity)
                        }
                    }
                    .frame(width: sidebarContainerWidth, alignment: .leading)
                    .clipped()

                    MacPagePanel(section: model.selectedSection, settingsNav: inSettings ? settingsNav : nil,
                                 taskSidebarRoomy: $macTaskSidebarRoomy,
                                 sidebarVisible: sidebarOpen || railShown,
                                 sidebarAnimating: macSidebarAnimating || macWindowFullScreenTransition)
                        .frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity)
                }
                .frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                .ignoresSafeArea(.container, edges: .top)

                if !sidebarOpen && !railShown {
                    // Hovering the leading edge below the 52pt chrome band peeks the collapsed drawer
                    // as a floating overlay without pushing the workspace.
                    Color.clear
                        .frame(width: 8)
                        .frame(maxHeight: .infinity)
                        .padding(.top, MacChromeLayout.sidebarTopBarHeight)
                        .contentShape(Rectangle())
                        .onHover { inside in
                            if inside { scheduleMacSidebarPeek(open: true) }
                        }
                        .accessibilityHidden(true)

                    if macSidebarPeek {
                        macSidebarContent
                            .frame(width: macSidebarDrawnWidth)
                            .frame(maxHeight: .infinity)
                            .background(OrbitTokens.Palette.canvas.ignoresSafeArea())
                            .overlay(alignment: .trailing) {
                                Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(width: 1)
                            }
                            .shadow(color: .black.opacity(0.14), radius: 18, x: 6, y: 0)
                            .ignoresSafeArea(.container, edges: .top)
                            .onHover { inside in
                                scheduleMacSidebarPeek(open: inside)
                            }
                            .onExitCommand { setMacSidebarPeek(false) }
                            .transition(.move(edge: .leading).combined(with: .opacity))
                    }
                }

                // Stationary shell-level sidebar toggle (`[◧]`) on the grey window bar:
                // Windowed: x = 75..103pt (8pt clear of zoom button at x = 67pt), center_y = 30pt.
                // Fullscreen (no traffic lights): x = 14..42pt, center_y = 30pt.
                // Drawn above Settings' edge-peek drawer so it stays stationary there too, and below
                // `DriveFileViewer` and `WorkspaceDrawerHost`.
                SidebarToggleButton(collapsed: !sidebarOpen) { toggleMacSidebar() }
                    .background(MacWindowBarDragArea(identifier: NSUserInterfaceItemIdentifier("orbit.sidebarToggleDragArea")))
                    .padding(.leading, MacChromeLayout.toggleLeading(fullScreen: macWindowFullScreen))
                    .padding(.top, MacChromeLayout.toggleTopY)
                    .ignoresSafeArea(.container, edges: .top)

                // A Drive file opens over the whole window, as the web's viewer (board drive-mac-video-play, Q2 A).
                if model.selectedSection == .drive, let drive = model.drive, drive.viewing != nil {
                    DriveFileViewer(model: drive)
                        .ignoresSafeArea()
                        .transition(.opacity)
                }
            }
            .background(OrbitTokens.Palette.canvas.ignoresSafeArea())
            .environment(\.macWindowFullScreen, macWindowFullScreen)
            .environment(\.macSidebarCollapsed, !sidebarOpen && !railShown)
            .environment(\.macWindowBarLeadingClearance,
                         MacChromeLayout.windowBarLeadingClearance(railShown: railShown,
                                                                   collapsed: !sidebarOpen && !railShown,
                                                                   fullScreen: macWindowFullScreen))
            .onChange(of: model.selectedSection) { old, now in
                // "Back to Orbit" returns to what was showing when Settings (or one of its machines) opened.
                let was = old == .settings || old == .runners
                if (now == .settings || now == .runners) && !was { settingsNav.back = old }
                if macSidebarPeek { setMacSidebarPeek(false) }
            }
            .onChange(of: model.selectedAgentID) { _, _ in
                if macSidebarPeek { setMacSidebarPeek(false) }
            }
            // A workspace's Environment variables and Instructions drawers, over the whole window as the web's.
            .overlay { WorkspaceDrawerHost() }
            .onChange(of: model.settingsPageAsked, initial: true) { _, page in
                guard let page else { return }
                settingsNav.page = page
                settingsNav.workspaceID = nil
                model.settingsPageAsked = nil
            }
            .onReceive(NotificationCenter.default.publisher(for: .orbitToggleMacSidebar)) { _ in
                toggleMacSidebar()
            }
            // If the app launches with the sidebar collapsed, `SectionSidebar` is not mounted until opened —
            // kick off the same guarded startup loads here so sections and shortcuts populate immediately.
            // Check `loadState.hasLoaded` rather than `items.isEmpty`: a restored launch snapshot fills `items`
            // before any server fetch has answered.
            .task { if model.agents?.loadState.hasLoaded != true { await model.loadAgentsThenLand() } }
            .task { if model.wiki?.spaces.isEmpty ?? true { await model.wiki?.loadSpaces() } }
            .task { if model.projects?.projects.isEmpty ?? true { await model.projects?.load() } }
            .task { if model.drive?.shown != true { await model.drive?.loadCapabilities() } }
            .task { await model.scheduled?.load() }
            .task { await model.followSharedWithMe() }
            .orbitWebWindowChrome(onFullScreenChange: { macWindowFullScreen = $0 },
                                  onFullScreenTransition: { macWindowFullScreenTransition = $0 })
            // ⌘↑ / ⌘↓: step to the workspace above or below the open one in sidebar order, matching
            // web's TasksSidePanel (stays active even when the sidebar rail is collapsed).
            .onMacWorkspaceArrowStep(
                isEnabled: { !model.searchOpen && !model.settingsPresented },
                onStep: { model.stepWorkspace($0) }
            )
            // Esc in Settings (or one of its machine pages): clears a visible sidebar search first,
            // then pops a machine sub-page (engine, name, or connected This Mac), then returns to the
            // section Settings was opened from — matching web's SettingsLayout.
            .onMacEscape(
                isEnabled: { inSettings && !model.searchOpen },
                onEscape: { _ in
                    settingsNav.handleEscape(
                        sidebarVisible: sidebarOpen || macSidebarPeek,
                        popSubpage: {
                            if model.selectedSection == .runners {
                                switch model.nav.path.last {
                                case .runnerEngine?, .runnerName?:
                                    model.nav.pop()
                                    return true
                                default:
                                    break
                                }
                            } else if model.selectedSection == .settings,
                                      settingsNav.workspaceID == nil,
                                      settingsNav.page == .thisMac,
                                      let local = model.runnerControl?.localRunner(in: model.runners?.runners ?? []) {
                                model.selectedRunnerID = local.id
                                model.selectedSection = .runners
                                return true
                            }
                            return false
                        },
                        leave: { back in
                            model.selectedSection = back
                        }
                    )
                }
            )
            // Pause 30Hz row spinners/badges when the Mac window is hidden, minimized, or occluded.
            .environment(\.liveRowCues, model.windowVisible)
            // The web's brand blue, not the reader's system accent, for links, controls and the selection.
            .tint(OrbitTokens.Palette.brand)
            #endif
        }
        .task { model.startPolling() }
        // The wide shells' pages all open a pressed task over themselves (owner decision
        // 2026-11-12): said once here, so a conversation, a wiki entry and every card in them give
        // the same answer. The phone's shell never sets it.
        .environment(\.opensTasksOverPage, true)
        // A task opened over a page belongs to that page: choosing another page from the sidebar
        // takes it down with it (owner decision 2026-11-12). The shell's own write, so the model's
        // section setter stays a plain section switch. A task opened together with its own section (a task's
        // address on the Mac, over its project's page) was opened on the section now showing, so it stays.
        .onChange(of: model.selectedSection) { _, now in
            if model.taskOverPageSection != now { model.closeTaskOverPage() }
        }
        #if os(iOS)
        .onGeometryChange(for: Bool.self) { $0.size.width < $0.size.height } action: { now in
            portrait = now
            refold()
        }
        #endif
        #if os(iOS)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { windowWidth = $0 }
        #else
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { macWindowWidth = $0 }
        #endif
        .onAppear {
            columnVisibility = sidebarVisible ? .all : .doubleColumn
            refold(animated: false)
        }
        .onChange(of: columnVisibility) { _, now in
            #if os(iOS)
            // A full-screen image viewer coming or going re-picks the split's columns by itself;
            // that is not the reader's choice, so put back what they had instead of saving it. A
            // fold the shell wants (a turn to portrait under the viewer) still goes through.
            if FullScreenCoverHold.shared.holding {
                let open = folded ? !(wikiChatColumn || taskSidebarColumn || portrait) : sidebarVisible
                let kept: NavigationSplitViewVisibility = open ? .all : .doubleColumn
                if now != kept {
                    columnVisibility = kept
                    return
                }
            }
            #endif
            // Brought back by hand while folded: the reader's again, nothing to restore.
            if now == .all { folded = false }
            if !folded { sidebarVisible = (now == .all) }
        }
        .onChange(of: wikiChatColumn) { _, _ in refold() }
        .onChange(of: taskSidebarColumn) { _, _ in refold() }
        .background { TaskSidebarSyncObserver(roomy: taskSidebarRoomy) }
        // Stream lifecycle: start exactly the focused session's SSE and stop any other, from the
        // always-present shell so it never depends on a console view unmounting (see syncConsoleFocus).
        .onChange(of: model.focusedConsoleSessionID, initial: true) { _, _ in model.syncConsoleFocus() }
        .toastHost()
    }

    #if os(macOS)
    @ViewBuilder
    private var macSidebarContent: some View {
        if inSettings {
            SettingsMacSidebar(nav: settingsNav)
        } else {
            sidebar
        }
    }

    private var macSidebarToggleAnimation: Animation {
        reduceMotion ? .easeInOut(duration: 0.12) : .snappy(duration: 0.22, extraBounce: 0)
    }

    /// Animate the flat Mac sidebar width between expanded (`macSidebarWidth`) and full-collapse (`0pt`),
    /// deferring `MacPagePanel`'s docked-column threshold recalculations until the glide finishes.
    private func setMacColumnVisibility(_ next: NavigationSplitViewVisibility, animated: Bool = true) {
        guard columnVisibility != next else { return }
        macSidebarPeekTask?.cancel()
        macSidebarPeekTask = nil
        if animated {
            macSidebarAnimating = true
            withAnimation(macSidebarToggleAnimation) {
                if next == .all { macSidebarPeek = false }
                columnVisibility = next
            } completion: {
                macSidebarAnimating = false
            }
        } else {
            if next == .all { macSidebarPeek = false }
            columnVisibility = next
        }
    }

    /// Fold or show the flat Mac sidebar, keeping `columnVisibility` / `sidebarVisible` in sync.
    private func toggleMacSidebar() {
        setMacColumnVisibility(columnVisibility == .all ? .doubleColumn : .all, animated: true)
    }

    private func scheduleMacSidebarPeek(open: Bool) {
        macSidebarPeekTask?.cancel()
        guard open != macSidebarPeek else { return }
        let delayMs = open ? 120 : 180
        macSidebarPeekTask = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(delayMs))
            guard !Task.isCancelled else { return }
            setMacSidebarPeek(open)
        }
    }

    private func setMacSidebarPeek(_ open: Bool) {
        macSidebarPeekTask?.cancel()
        macSidebarPeekTask = nil
        guard macSidebarPeek != open else { return }
        withAnimation(macSidebarToggleAnimation) {
            macSidebarPeek = open
        }
    }
    #endif

    /// Folds an open first column while the chat column, task right sidebar, or a portrait window
    /// wants the width, and brings it back once none does — only if the shell folded it; one hidden
    /// by hand stays hidden.
    private func refold(animated: Bool = true) {
        let wantsFold = wikiChatColumn || portrait || taskSidebarColumn
        #if os(macOS)
        let willChange = (wantsFold && columnVisibility == .all) || (!wantsFold && folded && columnVisibility != .all)
        if animated && willChange {
            macSidebarPeekTask?.cancel()
            macSidebarPeekTask = nil
            macSidebarAnimating = true
            withAnimation(macSidebarToggleAnimation) {
                if !wantsFold, folded { macSidebarPeek = false }
                applyRefold(wantsFold: wantsFold)
            } completion: {
                macSidebarAnimating = false
            }
            return
        }
        if !wantsFold, folded { macSidebarPeek = false }
        #endif
        applyRefold(wantsFold: wantsFold)
    }

    private func applyRefold(wantsFold: Bool) {
        if wantsFold, columnVisibility == .all {
            folded = true
            columnVisibility = .doubleColumn
        } else if !wantsFold, folded {
            columnVisibility = .all
        }
    }

    /// The active session conversation shown in the Agents detail pane, or nil when composing,
    /// viewing a guest/machine draft, or on another section.
    private var activeConversationSessionID: String? {
        guard model.selectedSection == .agents,
              !model.composingAgentSession,
              model.guestSessionID == nil,
              model.machineDraftRunnerID == nil else { return nil }
        return model.selectedAgentSessionID
    }

    #if os(iOS)
    /// Width of the docked right sidebar beside an iPad conversation, or `nil` when not docked
    /// (portrait, narrow Split View, non-conversation page, or no task open).
    private var iPadTaskSidebarWidth: CGFloat? {
        guard activeConversationSessionID != nil, model.taskOverPageID != nil,
              let width = TaskRunSidebarLayout.iPadSidebarWidth(windowWidth: Double(windowWidth), isPortrait: portrait)
        else { return nil }
        return CGFloat(width)
    }

    /// Whether the task panel is docked as a trailing column beside the iPad conversation.
    private var iPadTaskSidebarDocked: Bool {
        iPadTaskSidebarWidth != nil
    }
    #endif

    /// The task right sidebar open as a trailing column beside an iPad conversation, folding the
    /// leftmost rail like `wikiChatColumn` so the conversation keeps its width.
    private var taskSidebarColumn: Bool {
        #if os(iOS)
        return iPadTaskSidebarDocked
        #else
        return false
        #endif
    }

    private var taskSidebarRoomy: Bool {
        #if os(iOS)
        TaskRunSidebarLayout.iPadRoomy(windowWidth: Double(windowWidth), isPortrait: portrait)
        #else
        macTaskSidebarRoomy
        #endif
    }

    /// The wiki chat open as a column beside the Wiki's page — the inspector, not a phone's sheet.
    private var wikiChatColumn: Bool {
        if model.selectedSection == .scheduled, let scheduled = model.scheduledChat {
            // The Scheduled chat's column wants the width too (design §6: the sidebar folds below 1440).
            return scheduled.presented && scheduled.asSheet == false
        }
        #if os(macOS)
        // The web keeps its rail beside the wiki's chat; the Mac's rail stays too.
        return false
        #else
        guard model.selectedSection == .wiki, let chat = model.wikiChat else { return false }
        return chat.presented && !chat.asSheet
        #endif
    }

    #if os(iOS)
    /// The wiki chat open beside the iPad's page: the Wiki's own host decided it is a column, not a phone's sheet.
    private var iPadWikiChat: (chat: WikiChatModel, space: WikiSpace)? {
        guard model.selectedSection == .wiki, let chat = model.wikiChat, chat.presented, !chat.asSheet,
              let space = model.wiki?.currentSpace,
              WikiChatLogic.fabShown(settingsOnTop: model.nav.wikiSettingsOnTop, hasSpace: true) else { return nil }
        return (chat, space)
    }

    /// The list column's width while Scheduled's chat card is the detail column: the window less the sidebar, when
    /// shown, and the Wiki card's width, so the cards are as wide. Nil otherwise. Drive has its own split
    /// (`driveColumnWidth`).
    private var iPadChatCardListWidth: CGFloat? {
        let open = model.selectedSection == .scheduled
            && (model.scheduledChat.map { $0.presented && !$0.asSheet } ?? false)
        guard open, windowWidth > 0 else { return nil }
        let sidebar: CGFloat = columnVisibility == .all ? 320 : 0
        let card = CGFloat(WikiChatLogic.Column.ideal(Double(windowWidth))) + 16   // the card and its 8pt gaps
        return max(320, windowWidth - sidebar - card - 1)
    }
    #endif

    /// A drawer row tapped in portrait folds the sidebar laid over the list. It folds as the shell's
    /// portrait fold does (`folded`), so it is not saved as the reader's choice and comes back once
    /// the iPad turns to landscape.
    private func closeSidebarOverPortrait() {
        guard portrait, columnVisibility == .all else { return }
        folded = true
        columnVisibility = .doubleColumn
    }

    /// The first column. The iPad seats the phone's drawer here — the same rows, counts, state marks
    /// and New session / Settings bar, so the two are one rail. In landscape it closes nothing, since
    /// the column sits beside the list; in portrait it lies over the list a tap just changed, so a
    /// tap folds it (`closeSidebarOverPortrait`). macOS keeps its source list.
    @ViewBuilder
    private var sidebar: some View {
        #if os(iOS)
        NavigationDrawer(close: closeSidebarOverPortrait, live: true, inSidebarColumn: true)
        #else
        SectionSidebar()
        #endif
    }
}

/// Observes the active conversation's session record in its own zero-layout view so `MainView.body`
/// does not subscribe to `model.sessions` and re-evaluate the entire window shell on every poll.
private struct TaskSidebarSyncObserver: View {
    @Environment(AppModel.self) private var model
    let roomy: Bool

    private struct Key: Equatable {
        let sessionID: String?
        let taskID: String?
        let trashed: Bool
        let roomy: Bool
    }

    private var activeConversationSessionID: String? {
        guard model.selectedSection == .agents,
              !model.composingAgentSession,
              model.guestSessionID == nil,
              model.machineDraftRunnerID == nil else { return nil }
        return model.selectedAgentSessionID
    }

    private var syncKey: Key {
        let sid = activeConversationSessionID
        let session = sid.flatMap { model.session(id: $0) }
        return Key(
            sessionID: sid,
            taskID: session?.taskId,
            trashed: session?.effectiveLifecycleState == .trash,
            roomy: roomy
        )
    }

    var body: some View {
        Color.clear
            .onChange(of: syncKey, initial: true) { old, now in
                guard model.selectedSection == .agents else { return }
                let sessionChanged = old.sessionID.map(PublicID.storageKey) != now.sessionID.map(PublicID.storageKey)
                model.syncTaskRunSidebar(sessionID: now.sessionID, roomy: now.roomy, sessionChanged: sessionChanged)
            }
    }
}

#if os(macOS)
/// macOS's leftmost rail (docs/mocks/macos-sidebar, 01): the iPad's sidebar — the iPhone's drawer —
/// in a Mac source list. The work leads (Projects, Tasks, Wiki, with the drawer's
/// amber counts), then the Workspaces one line each with the drawer's state slot, then every open
/// project. Mac-sized rows, the system's selection and foldable groups; no New session here (⌘N and
/// File ▸ New Session start one), and no Settings row: the footer's gear opens
/// Settings, and its account menu carries it. The Wiki row is drawn only for an account the
/// server has the wiki on for, as the drawer draws it.
struct SectionSidebar: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @AppStorage("sidebar.workspacesExpanded") private var workspacesExpanded = true
    @AppStorage("sidebar.projectsExpanded") private var projectsExpanded = true
    @AppStorage("sidebar.sharedWithMeExpanded") private var sharedWithMeExpanded = true
    /// The workspace whose settings its row's menu opened.
    @State private var editingWorkspace: Agent?
    @State private var opensAddMachine = false
    /// The Shared with me row whose Leave… is asking first, and why the last leave failed.
    @State private var leavingShared: GuestSessionSummary?
    @State private var leaveFailure: String?
    /// The rail's ONE selection. A row's click writes this value; the navigation it asks for runs
    /// in `.onChange(of: selection)`, after the rail has drawn the update — never inside a Binding
    /// setter, where a model write would land in the middle of SwiftUI's own update.
    @State private var selection: SidebarSelection?
    /// The rail has the keyboard: a click on one of its rows gives it, as the source list's did, and then ↑/↓
    /// walk the rows (`step`).
    @FocusState private var railFocused: Bool
    /// ⌘ is held down: only then do the workspace rows show their ⌘1…⌘9.
    @State private var commandHeld = false
    /// What was last read from or written to the model, so a re-sync cannot re-run the side effects.
    @State private var applied: SidebarSelection?
    /// Where the drawn rows sit in the scrolling list, so a selection only scrolls it when its row is out of view.
    @State private var rowFrames = SidebarRowFrames()

    /// The project the session column is showing, in the project list's own spelling of the id (the
    /// spelling the row's tag uses), or nil when no project's sessions page is in the column. A page a
    /// session list's coordinator row opened leaves the workspace selected (owner, 2026-11-14).
    private var selectedProjectID: String? {
        guard model.selectedSection == .agents, let address = model.projectSessionsColumnDestination else { return nil }
        let key = PublicID.storageKey(address.projectID)
        return model.projects?.projects.first { PublicID.storageKey($0.id) == key }?.id ?? address.projectID
    }

    /// The navigation state as one value — what a deep link, a shortcut or a notification moved.
    private var modelSelection: SidebarSelection {
        SidebarLogic.selection(section: model.selectedSection, agentID: model.selectedAgentID,
                               machineDraftRunnerID: model.machineDraftRunnerID,
                               projectID: selectedProjectID,
                               guestSessionID: model.guestSessionID,
                               // Trash and Storage have no sidebar rows here: the Drive row stays lit over them.
                               drivePlace: .drive)
    }

    var body: some View {
        let agents = model.agents
        // One read of the models, one snapshot: the work rows (the Wiki's visibility is DATA here),
        // the Workspaces rows and the open projects. Each area draws one ForEach over its rows.
        let sections = AgentListLogic.sidebarSections(
            AppSection.workSections,
            wiki: model.wiki?.shown == true,
            wikiWaiting: model.wiki?.waiting ?? 0,
            // Scheduled under Tasks with the schedules failing or held (web board 01 ①): account-wide, never a
            // row of a workspace's list; away while the server predates scheduled tasks.
            scheduled: model.scheduled.map { !$0.unsupported } ?? false,
            scheduledNeedsYou: model.scheduled?.needsYouCount ?? 0,
            scheduledRunning: model.scheduled?.running ?? false,
            // Documents under the Wiki, no count (board 03-mac ①), only while the server has it on.
            drive: model.drive?.shown == true)
        // Trash and Storage, the rows under Drive (③): data too, one flat row array.
        // The web has no rows for them: Trash and Storage are the Drive page's own gear menu (`DriveListColumn.header`).
        let drivePlaces: [DrivePlace] = []
        let openProjects = model.projects?.drawerProjects(coordinators: model.projectCoordinators) ?? []
        let projects = AgentListLogic.sidebarProjects(openProjects, coordinators: model.projectCoordinators)
        let shortcutIndex = model.agentShortcutIndex   // agentID → ⌘N slot, computed once per render
        // The web's rail (board docs/mocks/macos-web-alignment, Shared foundation: sidebar rows and group heads): the
        // brand row, the fixed rows, a line, then the groups, on the window's canvas. Drawn rather than a source list,
        // so a row is 36 tall and a selected one wears the brand tint; each area is still one ForEach over its rows.
        // The rows in the order they are drawn, the ones of folded groups left out: what ↑/↓ walk through.
        let keyboardOrder = SidebarKeyboardOrder.rows(
            sections: sections.map(\.section), drivePlaces: drivePlaces,
            workspaces: workspacesExpanded ? AgentListLogic.sidebarRows(agents?.orderedItems ?? [], machines: agents?.machinesToSetUp ?? []) : [],
            projects: projectsExpanded ? projects.map(\.id) : [],
            sharedWithMe: sharedWithMeExpanded && SharedWithMe.showsGroup(model.sharedWithMe) ? model.sharedWithMe.map(\.id) : [])
        return VStack(spacing: 0) {
            // Above the list: in a window (not fullscreen) the toolbar lets the rows draw up into this band, and the
            // later sibling won the clicks, so ◧ and 🔍 landed on the first row instead.
            SidebarBrandRow()
                .zIndex(1)
            ScrollViewReader { proxy in
            VStack(spacing: 0) {
            // The fixed rows and their line stay pinned under the brand row; only the groups below them scroll.
            VStack(spacing: 0) {
                ForEach(sections) { row in
                    sectionRow(row)
                }
                ForEach(drivePlaces, id: \.self) { place in
                    drivePlaceRow(place)
                }
            }
            .padding(.horizontal, OrbitTokens.Space.sidebarInset)
            Rectangle()
                .fill(OrbitTokens.Palette.borderSubtle)
                .frame(height: 1)
                .padding(.vertical, OrbitTokens.Space.sidebarDividerV)
                .padding(.horizontal, OrbitTokens.Space.sidebarDividerH)
            ScrollView {
                // Each group's head is held at the top while its rows pass under it, as the web's sticky
                // `.tp-group-head` is (docs/mocks/sidebar-projects-scroll, 03).
                LazyVStack(alignment: .leading, spacing: 0, pinnedViews: [.sectionHeaders]) {
                    // New workspace on any machine (docs/mocks/new-workspace-form/02-apple-entry, owner A): the + at the
                    // head's trailing edge, a menu of machines or the one machine's page.
                    SidebarGroup(title: AppSection.agents.title(l10n: l10n), count: model.agents?.orderedItems.count,
                                 expanded: $workspacesExpanded, first: true) {
                        workspaceRows(shortcutIndex: shortcutIndex)
                    } trailing: { hovering in
                        NewWorkspaceButton(machines: model.agents?.newWorkspaceMachines ?? [], visible: hovering) { model.openNewWorkspace($0) }
                    }

                    // A group, not a row: an account with no open project draws no Projects group at all.
                    if !projects.isEmpty {
                        SidebarGroup(title: AppSection.projects.title(l10n: l10n), count: projects.count, expanded: $projectsExpanded) {
                            ForEach(projects) { row in
                                projectRow(row)
                            }
                        } trailing: { _ in EmptyView() }
                    }

                    // Shared with me, the rail's last group (docs/session-guests-design.md §4): the sessions
                    // other people invited this account to reply in. No group while there is none.
                    if SharedWithMe.showsGroup(model.sharedWithMe) {
                        SidebarGroup(title: GuestCopy.sharedWithMe, count: model.sharedWithMe.count,
                                     expanded: $sharedWithMeExpanded) {
                            ForEach(model.sharedWithMe) { session in
                                sharedWithMeRow(session)
                            }
                        } trailing: { _ in EmptyView() }
                    }
                }
                .padding(.bottom, OrbitTextScale.points(12))
            }
            .scrollIndicators(.never)
            .coordinateSpace(.named(SidebarRowFrames.space))
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { rowFrames.viewportHeight = $0 }
            .clipped()
            .rememberMacScrollPosition(key: "sidebar")
            }
            // The source list's keyboard (owner ruling 4, the Mac's conventions): a click on a row gives the rail the
            // keyboard, and ↑/↓ move the selection through the rows in order, opening each row's page.
            .focusable()
            .focused($railFocused)
            .focusEffectDisabled()
            .simultaneousGesture(TapGesture().onEnded { railFocused = true })
            .onKeyPress(keys: [.downArrow, .upArrow]) { press in
                guard press.modifiers.isEmpty else { return .ignored }
                return step(press.key == .downArrow ? 1 : -1, through: keyboardOrder, proxy: proxy)
            }
            .onChange(of: modelSelection) { _, now in
                // A row just clicked in this rail is already under the pointer: never scroll the list out
                // from under the click, even if the row sits partly at an edge or its frame has not settled.
                if rowFrames.consumeClick(now) { return }
                // Keep a workspace reached by ⌘↑/⌘↓ or ⌘1…⌘9 in view when its row is scrolled off-screen. A row already
                // in view leaves the list where it is, as the web's does (`TasksSidePanel`): scrollTo moved it even then.
                guard !rowFrames.inView(now) else { return }
                proxy.scrollTo(now)
            }
            }
        }
        // The brand row adapts to macOS windowed vs. fullscreen: windowed reserves Row 1 for the traffic lights and
        // trailing search/collapse controls with the brand below; fullscreen collapses Row 1 into one 52pt row.
        .ignoresSafeArea(.container, edges: .top)
        .background(OrbitTokens.Palette.canvas.ignoresSafeArea())
        .trackCommandKeyHeld($commandHeld)
        .navigationTitle("Orbit")
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: 0) {
                Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
                AccountFooter()
            }
            .background(OrbitTokens.Palette.canvas)
        }
        .sheet(item: $editingWorkspace) { agent in
            if let agents = model.agents {
                AgentSettingsSheet(agents: agents, agent: agent, opensAddMachine: opensAddMachine)
            }
        }
        // Leave… asks first: it cannot be undone, only its owner inviting you again brings it back.
        .alert(leavingShared.map(SharedWithMe.leaveTitle) ?? "", isPresented: Binding(
            get: { leavingShared != nil }, set: { if !$0 { leavingShared = nil } }), presenting: leavingShared) { session in
            Button(SharedWithMe.leaveConfirm, role: .destructive) {
                Task { leaveFailure = await model.leaveSharedSession(session) }
            }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: { session in
            Text(SharedWithMe.leaveMessage(session))
        }
        .alert(l10n.t(OrbitL10n.Sessions.listLeaveFailed), isPresented: Binding(
            get: { leaveFailure != nil }, set: { if !$0 { leaveFailure = nil } })) {
            Button(l10n.t(OrbitL10n.Common.ok), role: .cancel) {}
        } message: {
            Text(leaveFailure ?? "")
        }
        .task { await model.loadAgentsThenLand() }
        // Whether the Wiki row is drawn at all is the spaces read's answer (WIKI_DISABLED, `WikiLogic.shown`) —
        // and it reaches the rail as data, in the snapshot's section rows.
        .task { await model.wiki?.loadSpaces() }
        // The last group lists the open projects, each with its own count of what waits on you.
        .task { await model.projects?.load() }
        // Whether the Drive row is drawn is the capabilities read's answer (`DriveLogic.shown`).
        .task { await model.drive?.loadCapabilities() }
        // Scheduled's number — the schedules failing or held — read with the rail like the others.
        .task { await model.scheduled?.load() }
        .task { await model.followSharedWithMe() }
        .onChange(of: selection) { _, now in
            guard now != applied else { return }
            applied = now
            switch SidebarLogic.target(now) {
            case .section(let section):
                if section == .drive { model.drive?.place = .drive }
                model.selectedSection = section
            case .drive(let place):
                model.drive?.place = place
                model.selectedSection = .drive
            case .agent(let id):
                openWorkspace(id)
            case .machine(let runnerID):
                model.openMachineDraft(runnerID)
            case .project(let id):
                model.openProjectSessions(id, inColumn: true)
                // Wide-screen sidebar lights the coordinator's workspace, not the project row
                // (web TasksSidePanel, owner 2026-11-14). Sync immediately when the workspace did not change.
                let resolved = modelSelection
                if selection != resolved {
                    applied = resolved
                    selection = resolved
                }
            case .guestSession(let id):
                model.openGuestSession(id)
            case .none:
                break
            }
        }
        .onChange(of: modelSelection, initial: true) { _, now in
            // A deep link, ⌘N or a notification moved the model: bring the list's stored value along.
            guard now != selection else { return }
            applied = now
            selection = now
        }
    }

    /// Projects, Tasks or the Wiki, with the drawer's amber count of what waits on you there. One
    /// view per row from the snapshot; a count of 0 is drawn hidden, not removed.
    private func sectionRow(_ row: SidebarSectionRow) -> some View {
        let tag = SidebarSelection.section(row.section)
        return HStack(spacing: OrbitTokens.Space.sidebarRowGap) {
            SidebarIcon(systemImage: row.section.systemImage, selected: selection == tag)
                // A scheduled run running: the web's dot on the icon's corner (a folder's, board
                // docs/mocks/ios-folder-row-trailing A), beside any count.
                .overlay(alignment: .bottomTrailing) {
                    if row.running {
                        Circle()
                            .fill(OrbitTokens.Palette.brand)
                            .frame(width: 6, height: 6)
                            .background(Circle().fill(OrbitTokens.Palette.canvas).frame(width: 9, height: 9))
                            .offset(x: 3, y: 2)
                            .accessibilityLabel(l10n.t(OrbitL10n.Common.scheduledRunRunning))
                    }
                }
            Text(row.section.title(l10n: l10n)).lineLimit(1)
            Spacer(minLength: 6)
            Text("\(row.waiting)")
                .font(.orbitMeta.weight(.semibold))
                .monospacedDigit()
                .foregroundStyle(OrbitTokens.Palette.warningSolid)
                .opacity(row.waiting > 0 ? 1 : 0)
                .accessibilityHidden(row.waiting == 0)
                .accessibilityLabel(l10n.t(OrbitL10n.Common.waitingOnYou, ["count": .number(row.waiting)]))
        }
        .sidebarRow(tag, selection: $selection, frames: rowFrames)
        .accessibilityIdentifier("sidebar-\(row.section.rawValue)")
    }

    /// Trash or Storage, indented under Drive.
    private func drivePlaceRow(_ place: DrivePlace) -> some View {
        let tag = SidebarSelection.drive(place)
        return HStack(spacing: OrbitTokens.Space.sidebarRowGap) {
            SidebarIcon(systemImage: place.systemImage, selected: selection == tag)
            Text(place.title).lineLimit(1)
            Spacer(minLength: 0)
        }
        .padding(.leading, OrbitTextScale.points(14))
        .sidebarRow(tag, selection: $selection, frames: rowFrames)
        .accessibilityIdentifier("sidebar-drive-\(place.rawValue)")
    }

    /// ↑ or ↓ on the rail: the row before or after the selected one becomes the selection (and `onChange(of: selection)`
    /// opens its page), kept in view. With nothing selected, ↓ takes the first row and ↑ the last.
    private func step(_ delta: Int, through order: [SidebarSelection], proxy: ScrollViewProxy) -> KeyPress.Result {
        guard !order.isEmpty else { return .ignored }
        let next: Int
        if let current = selection, let index = order.firstIndex(of: current) {
            next = min(max(index + delta, 0), order.count - 1)
        } else {
            next = delta > 0 ? 0 : order.count - 1
        }
        selection = order[next]
        if !rowFrames.inView(order[next]) { proxy.scrollTo(order[next]) }
        return .handled
    }

    /// The line standing in for an empty workspace list. It says there are none only after a fetch
    /// that succeeded — offline the list couldn't be fetched, which isn't the same thing.
    private func emptyWorkspacesText(_ none: String) -> String {
        switch model.agents?.listPresentation {
        case .failed?: return l10n.t(OrbitL10n.Common.couldNotLoadWorkspaces)
        case .empty?: return none
        default: return l10n.t(OrbitL10n.Common.loading)
        }
    }

    /// The Workspaces one line each, in the web's global workspace order, then a Set up row per machine
    /// with no workspace. One flat ForEach over `AgentListLogic.sidebarRows`, one view per row. Each row shows
    /// its ⌘1…⌘9 only while ⌘ is held, so the hints are there when reaching for one and out of the way otherwise.
    private func workspaceRows(shortcutIndex: [String: Int]) -> some View {
        let agents = model.agents
        // The runner is named always on a row whose name another workspace also has ("orbit" on two
        // machines): there it is what tells them apart. Anywhere else it repeated one machine's name
        // down the whole list, so it shows only on the row the pointer is on (Mac; board
        // docs/mocks/workspace-runner-label E1). The row's menu (Show Machine) still says where it runs.
        let sharedNames = Set(Dictionary(grouping: agents?.orderedItems ?? [], by: \.name)
            .filter { $0.value.count > 1 }.keys)
        return ForEach(AgentListLogic.sidebarRows(agents?.orderedItems ?? [], machines: agents?.machinesToSetUp ?? [])) { row in
            switch row {
            case .agent(let agent):
                let configured = agents?.configuredProviders ?? []
                WorkspaceNavigationRow(
                    agent: agent,
                    runnerLabel: agents?.runnerLabel(agent.recommendedRunnerID) ?? "",
                    // The selected row is drawn in the brand colour, its folder too.
                    selected: selection == .agent(agent.id),
                    offline: agents?.runnerIsOffline(agent.recommendedRunnerID) ?? false,
                    running: model.runningWorkspaceIDs.contains(agent.id),
                    diskHeld: model.diskHeldWorkspaceIDs.contains(agent.id),
                    waiting: model.agentNeedsYou[agent.id] ?? 0,
                    capacityHeld: model.capacityHeldByWorkspace[agent.id] ?? 0,
                    shortcut: commandHeld ? shortcutIndex[agent.id] : nil,
                    runnerOnHover: !sharedNames.contains(agent.name),
                    // What the two-line row used to say under the name: what its next session starts on, and where.
                    hint: SessionProviderChoices.engineVia(engine: agent.defaultEngine(configured: configured),
                                                           provider: agent.defaultProvider,
                                                           configured: configured)
                        + (agent.workDir.map { " · \($0)" } ?? "")
                )
                .sidebarRow(.agent(agent.id), selection: $selection, frames: rowFrames)
                .contextMenu { workspaceMenu(agent) }
            case .setUp(let machine):
                setUpRow(machine, separates: machine.isManaged && (agents?.machinesToSetUp.count ?? 0) > 1)
                    .sidebarRow(.machine(machine.id), selection: $selection, frames: rowFrames)
            case .placeholder:
                Text(emptyWorkspacesText(l10n.t(OrbitL10n.Common.noWorkspaces)))
                    .font(.orbitLabel).foregroundStyle(.secondary)
                    .padding(.horizontal, OrbitTokens.Space.sidebarRowPadding)
                    .frame(maxWidth: .infinity, minHeight: OrbitTokens.Sidebar.rowHeight, alignment: .leading)
            }
        }
    }

    /// A workspace row's right-click menu (docs/mocks/workspace-row-menu).
    private func workspaceMenu(_ agent: Agent) -> some View {
        ForEach(WorkspaceRowMenuItem.items(for: agent, managedStatus: model.managedRunner?.status), id: \.self) { item in
            switch item {
            case .wakeMachine:
                Button(l10n.t(OrbitL10n.Common.wakeMachine)) { Task { await model.managedRunner?.wake(for: agent) } }
                    .disabled(model.managedRunner?.acting == true)
            case .newSession:
                Button(l10n.t(OrbitL10n.Common.newSession)) {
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

    /// The workspace's own session list, off any folder page that covered it.
    private func openWorkspace(_ id: String) {
        if model.selectedAgentID == id, model.folderColumn != nil { model.leaveFolder() }
        model.openAgent(id)
    }

    /// In the tint, as on the phone's drawer, until it is the row selected: blue on the selection's
    /// blue can't be read, and the list knows what a selected row's text should be.
    private func setUpRow(_ machine: MachineToSetUp, separates: Bool) -> some View {
        let ink = model.machineDraftRunnerID == machine.id ? AnyShapeStyle(.primary) : AnyShapeStyle(Color.accentColor)
        return VStack(alignment: .leading, spacing: OrbitTextScale.points(4)) {
            Label {
                Text(MachineSetupCopy.setupTitle(machine: machine.name, l10n: l10n))
                    .foregroundStyle(ink)
            } icon: {
                Image(systemName: machine.isManaged ? "cloud" : "folder.badge.plus")
                    .foregroundStyle(machine.isManaged ? AnyShapeStyle(Color.accentColor) : ink)
            }
            if separates { Divider() }
        }
    }

    /// An open project: the web's `ProjectRow` — a status dot centred in the icon column (grey when
    /// idle, breathing brand blue while work is in flight), the title, and the amber count at the far
    /// end when items wait on you. Both can show at once.
    private func projectRow(_ row: SidebarProjectRow) -> some View {
        HStack(spacing: OrbitTokens.Space.sidebarRowGap) {
            SidebarProjectDot(working: row.working)
            Text(row.title).lineLimit(1)
            Spacer(minLength: 6)
            if row.needsYou > 0 {
                NeedsYouCountCapsule(count: row.needsYou)
            }
        }
        .sidebarRow(.project(row.id), selection: $selection, frames: rowFrames)
    }
}

/// Shared geometry constants for macOS's unified window-bar header on the grey canvas (y = 8..52pt).
/// Every top-bar control (`● ● ●`, `[🔍]`, `[◧]`) and every column header sits on `horizonCenterY`
/// (30pt from the window top), and every white panel card starts below the bar at y = 52pt (`panelTop`).
enum MacChromeLayout {
    /// Window top-down Y of the unified window-bar centerline (8pt `windowBarTop` + 22pt half of 44pt `windowBarHeight`).
    static let horizonCenterY: CGFloat = 30
    /// Total height of the sidebar's top chrome band (8pt top offset + 44pt row = 52pt, matching body start).
    static let sidebarTopBarHeight: CGFloat = 52
    /// Height of the window-bar header band above `MacPagePanel` (y_window = 8..52pt). It grows with
    /// the text size (⌘+ / ⌘−), so a column's or page's title keeps room above what it heads.
    static var panelHeaderHeight: CGFloat { OrbitTextScale.points(44) }
    /// The open sidebar's top row (`[🔍]`, level with `● ● ●` and the stationary `[◧]`): window chrome, so it
    /// keeps its size at every text size.
    static let sidebarTopRowHeight: CGFloat = 44
    /// The web's sidebar as it opens: `DEFAULT_SIDEBAR_WIDTH` (src/web/src/lib/sidebarWidth.ts), which the app's rail
    /// and the Settings nav take at run time over `.app-nav`'s 264 (`OrbitTokens.Sidebar.width`). With it the panel
    /// starts where the web's does, 280 across the window, so the session list's day head and titles are on the
    /// web's columns (task 35CVXGwW: 284 / 318 against the web's 301 / 337 at 264).
    static let webSidebarWidth: CGFloat = 280

    /// Horizontal gap between top-bar action buttons in the open sidebar.
    static let sidebarTopBarActionGap: CGFloat = 4
    /// Trailing inset of the open sidebar's top-bar action (`[🔍]`).
    static let sidebarTopBarTrailingInset: CGFloat = 10
    /// Size and stationary window-bar leading origin of the `[◧]` sidebar toggle button.
    static let toggleSize: CGFloat = 28
    static let toggleLeadingWindowed: CGFloat = 75
    static let toggleLeadingFullScreen: CGFloat = 14
    static let toggleTopY: CGFloat = horizonCenterY - toggleSize / 2
    /// Leading clearance inside `MacPagePanel` (which starts at x_window = 8pt when collapsed) so Row 1 of the
    /// leftmost column sits 8pt clear of the stationary `[◧]` button:
    /// - Windowed collapsed: (75 + 28 + 8) - 8 = 103pt inside the card (x_window = 111pt).
    /// - Fullscreen collapsed (no traffic lights): (14 + 28 + 8) - 8 = 42pt inside the card (x_window = 50pt).
    static let collapsedHeaderLeadingWindowed: CGFloat = 103
    static let collapsedHeaderLeadingFullScreen: CGFloat = 42
    /// Extra width added to the Agents session list column while collapsed in windowed mode so
    /// `< folderName  Open ⌄  ⋯` has comfortable room beside `● ● ●  [◧]` without truncating.
    /// Not needed in fullscreen, where no traffic lights exist and collapsed leading clearance is only 42pt.
    static let collapsedAgentsListExtraWidth: CGFloat = 64
    /// Width of the collapsed icon rail: the web's 56pt (`.app-nav.collapsed`) windowed and fullscreen alike. The
    /// traffic lights (x 13…67pt) reach past it, but they sit on the grey window bar above the panels (y 8…52pt),
    /// so no light ever overlaps a white panel (project "macOS one window bar", layout A).
    static func railWidth(fullScreen: Bool) -> CGFloat {
        OrbitTokens.Sidebar.collapsedWidth
    }

    /// The window bar: the 44pt grey band on the canvas from y = 8 to 52pt, centred on `horizonCenterY`. The traffic
    /// lights and each column's head row sit on it; every white panel card starts below it, at `panelTop`. It is window
    /// chrome, so it keeps its height at every text size.
    static let windowBarHeight: CGFloat = 44
    /// Window top-down Y of every white panel card's top edge (8pt canvas + the 44pt window bar).
    static let panelTop: CGFloat = 52
    /// Window top-down Y of the window bar's top edge: the canvas above it. Window chrome, so it keeps its 8pt at every
    /// text size, where the panels' side and bottom gaps (`OrbitTokens.Space.panelGap`) grow and shrink with ⌘+ / ⌘−.
    static let windowBarTop: CGFloat = panelTop - windowBarHeight
    /// Right edge of the traffic lights (centres 20/40/60, 14pt wide).
    static let trafficLightsMaxX: CGFloat = 67

    /// How far into the panel (from its leading edge) the leftmost column's window-bar row must start to clear the
    /// chrome sharing that column's bar segment:
    /// - Rail shown, windowed: the stationary toggle sits at x = 75..103pt (reaching 47pt past the 56pt rail), so
    ///   the row starts 8pt clear of it at x = 111pt (55pt into the panel).
    /// - Collapsed to 0pt (Settings), the stationary toggle (and the lights when windowed) share the segment:
    ///   `collapsedHeaderLeadingWindowed` / `collapsedHeaderLeadingFullScreen`.
    /// - Sidebar open, or the rail in fullscreen (where the 56pt rail already clears the x = 14..42pt toggle): nothing to clear.
    static func windowBarLeadingClearance(railShown: Bool, collapsed: Bool, fullScreen: Bool) -> CGFloat {
        if collapsed {
            return fullScreen ? collapsedHeaderLeadingFullScreen : collapsedHeaderLeadingWindowed
        }
        if railShown && !fullScreen {
            return toggleLeadingWindowed + toggleSize + 8 - railWidth(fullScreen: false)
        }
        return 0
    }

    static func toggleLeading(fullScreen: Bool) -> CGFloat {
        fullScreen ? toggleLeadingFullScreen : toggleLeadingWindowed
    }

    /// Where a centered max-width page's column starts inside its panel: its side padding, then half of what the
    /// panel has past `maxColumnWidth`. A window-bar head (`macWindowBarHead`) of such a page passes this as its
    /// leading (and trailing) inset, so the head sits over the column on wide windows and moves only as far as the
    /// lights and the toggle need on narrow ones, never past the column's start plus that clearance.
    static func centeredColumnLeading(
        containerWidth: CGFloat,
        maxColumnWidth: CGFloat,
        horizontalPadding: CGFloat,
        innerLeading: CGFloat = 0
    ) -> CGFloat {
        guard containerWidth > 0 else { return horizontalPadding + innerLeading }
        let innerWidth = max(0, containerWidth - 2 * horizontalPadding)
        return horizontalPadding + max(0, (innerWidth - maxColumnWidth) / 2) + innerLeading
    }
}

/// Top 52pt chrome band of the macOS sidebar (`8pt` top offset + `44pt` row -> `center_y = 30pt`), aligned with
/// `MacPagePanel`'s `8pt` inset + `44pt` header band so all three column bodies begin on one `y = 52pt` horizon.
/// - Windowed: leaves leading space clear for `● ● ●` and the shell-level `[◧]`, and places `[🔍]` at trailing.
/// - Fullscreen (no traffic lights): places `OrbitBrandMark` + "Orbit" 8pt clear of the shell-level `[◧]` (x = 14..42pt)
///   and `[🔍]` at trailing.
private struct SidebarBrandRow: View {
    @Environment(AppModel.self) private var model
    @Environment(\.macWindowFullScreen) private var isFullScreen

    var body: some View {
        HStack(spacing: OrbitTokens.Space.sidebarRowGap) {
            if isFullScreen {
                OrbitBrandMark(size: OrbitTokens.TypeSize.brandLogo)
                    .accessibilityHidden(true)
                Text("Orbit")
                    .font(.orbitBrandName)
                    .foregroundStyle(OrbitTokens.Palette.text1)
            }
            Spacer(minLength: 0)
            SidebarSearchButton { model.searchOpen = true }
        }
        .padding(.leading, isFullScreen
                 ? MacChromeLayout.toggleLeadingFullScreen + MacChromeLayout.toggleSize + 8
                 : OrbitTextScale.points(16))
        .padding(.trailing, MacChromeLayout.sidebarTopBarTrailingInset)
        .frame(height: MacChromeLayout.sidebarTopRowHeight)
        .padding(.top, 8)
    }
}

/// Quiet sidebar toggle button matching the web's collapse icon at the rail's top-right edge (no Liquid Glass pill).
struct SidebarToggleButton: View {
    @Environment(\.l10n) private var l10n
    let collapsed: Bool
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Image(systemName: "sidebar.leading")
                .font(.orbitChromeGlyph)
                .foregroundStyle(hovering ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text3)
                .frame(width: 28, height: 28)
                .background(
                    RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                        .fill(hovering ? OrbitTokens.Palette.bgHover : Color.clear)
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .help(l10n.t(collapsed ? OrbitL10n.Macos.sidebarRailShowHint : OrbitL10n.Macos.sidebarRailHideHint))
        .accessibilityLabel(l10n.t(collapsed ? OrbitL10n.Macos.sidebarRailShow : OrbitL10n.Macos.sidebarRailHide))
    }
}

/// Quiet session-search button beside `SidebarToggleButton` in the macOS sidebar header (opens ⌘K search).
private struct SidebarSearchButton: View {
    @Environment(\.l10n) private var l10n
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Image(systemName: "magnifyingglass")
                .font(.orbitChromeGlyph)
                .foregroundStyle(hovering ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text3)
                .frame(width: 28, height: 28)
                .background(
                    RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                        .fill(hovering ? OrbitTokens.Palette.bgHover : Color.clear)
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .help(l10n.t(OrbitL10n.Macos.sidebarRailSearchHint))
        .accessibilityLabel(l10n.t(OrbitL10n.Sessions.listSheetTitle))
    }
}

/// Invisible drag seam on the sidebar's right edge so the flat rail can still be resized like a split view.
private struct SidebarResizeHandle: View {
    @Binding var width: CGFloat
    let range: ClosedRange<CGFloat>
    @State private var dragStart: CGFloat?

    var body: some View {
        Color.clear
            .frame(width: 7)
            .contentShape(Rectangle())
            .onHover { inside in
                if inside { NSCursor.resizeLeftRight.push() } else { NSCursor.pop() }
            }
            .gesture(
                DragGesture(minimumDistance: 1, coordinateSpace: .global)
                    .onChanged { value in
                        let start = dragStart ?? width
                        if dragStart == nil { dragStart = width }
                        width = min(max(start + value.translation.width, range.lowerBound), range.upperBound)
                    }
                    .onEnded { _ in dragStart = nil }
            )
            .accessibilityHidden(true)
    }
}

private struct MacSidebarCollapsedKey: EnvironmentKey {
    static let defaultValue: Bool = false
}

extension EnvironmentValues {
    /// True while the macOS left sidebar is collapsed to 0pt (Settings; elsewhere the icon rail replaces it) while
    /// `MacPagePanel` remains an 8pt rounded card.
    /// Leftmost column headers use this (paired with `macWindowFullScreen`) to slide Row 1 clear of the stationary
    /// `[◧]` toggle (and `● ● ●` when windowed) on the unified `center_y = 30pt` horizon with 0pt vertical shift.
    var macSidebarCollapsed: Bool {
        get { self[MacSidebarCollapsedKey.self] }
        set { self[MacSidebarCollapsedKey.self] = newValue }
    }
}

extension Notification.Name {
    static let orbitToggleMacSidebar = Notification.Name("orbit.toggleMacSidebar")
}

private struct MacWindowBarLeadingClearanceKey: EnvironmentKey {
    static let defaultValue: CGFloat = 0
}

extension EnvironmentValues {
    /// How far into the panel the leftmost column's window-bar row must start to clear the traffic lights and the
    /// sidebar toggle (`MacChromeLayout.windowBarLeadingClearance`). It knows about the rail, which
    /// `macSidebarCollapsed` (and the padding it drives) does not.
    var macWindowBarLeadingClearance: CGFloat {
        get { self[MacWindowBarLeadingClearanceKey.self] }
        set { self[MacWindowBarLeadingClearanceKey.self] = newValue }
    }
}

/// Says a column drew its head on the window bar (`macWindowBarHead`), so `macWindowBarColumn` lets it start there.
struct MacWindowBarHeadKey: PreferenceKey {
    static let defaultValue = false
    static func reduce(value: inout Bool, nextValue: () -> Bool) { value = value || nextValue() }
}

/// A column's head row on the window bar: 44pt high, centred on y = 30pt above the column's white card, at the
/// column's leading inset. The leftmost column passes `leftmost: true` to clear the traffic lights and the sidebar
/// toggle where they share its bar segment.
private struct MacWindowBarHead: ViewModifier {
    @Environment(\.macWindowBarLeadingClearance) private var clearance
    let leading: CGFloat
    let leftmost: Bool

    func body(content: Content) -> some View {
        content
            .padding(.leading, leftmost ? max(leading, clearance) : leading)
            .frame(height: MacChromeLayout.windowBarHeight)
            // Behind the head's content: lets its controls hear clicks through the title bar, and its empty space
            // still move the window (`MacWindowBarDragView`).
            .background(MacWindowBarDragArea())
            // A scroll view or form below the head reaches up under the window bar on macOS, and as the later sibling
            // it would draw over the head and take its clicks: the head stands in front, on the bar's own grey, so
            // nothing scrolled up under it shows through.
            .background(OrbitTokens.Palette.canvas, ignoresSafeAreaEdges: [])
            .zIndex(1)
            .preference(key: MacWindowBarHeadKey.self, value: true)
    }
}

/// What stands behind a head on the window bar (`MacWindowBarHead`). AppKit's title bar lies over the bar's 52pt (the
/// unified toolbar the window keeps for that height) and takes every click there, so a button in a head would never
/// hear its click. Where one of these views lies, the title bar lets the click through to the page
/// (`MacWindowBarClickThrough`): the head's controls get it, and a press on the head's empty space lands here and moves
/// the window, as the title bar's would; a double-click does what the title bar's does (Desktop & Dock settings).
final class MacWindowBarDragView: NSView {
    private static let all = NSHashTable<MacWindowBarDragView>.weakObjects()

    override var mouseDownCanMoveWindow: Bool { true }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window != nil {
            Self.all.add(self)
            MacWindowBarClickThrough.install()
        } else {
            Self.all.remove(self)
        }
    }

    override func mouseDown(with event: NSEvent) {
        guard let window else { return }
        guard event.clickCount == 2 else {
            window.performDrag(with: event)
            return
        }
        switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") {
        case "Minimize": window.performMiniaturize(nil)
        case "None": break
        default: window.performZoom(nil)
        }
    }

    /// Whether a head on the window bar stands at `point` (window coordinates) in `window`.
    static func covers(_ point: NSPoint, in window: NSWindow) -> Bool {
        all.allObjects.contains { view in
            view.window === window && !view.isHiddenOrHasHiddenAncestor
                && view.convert(view.bounds, to: nil).contains(point)
        }
    }
}

private struct MacWindowBarDragArea: NSViewRepresentable {
    var identifier: NSUserInterfaceItemIdentifier? = nil

    func makeNSView(context: Context) -> MacWindowBarDragView {
        let view = MacWindowBarDragView()
        view.identifier = identifier
        return view
    }

    func updateNSView(_ nsView: MacWindowBarDragView, context: Context) {
        if nsView.identifier != identifier { nsView.identifier = identifier }
    }
}

/// Lets a click on the window bar through AppKit's title bar to a head standing there (`MacWindowBarDragView`); the
/// title bar's own controls (the traffic lights) keep theirs, and the rest of the bar stays the title bar's. Added once
/// to `NSTitlebarContainerView`, the view that holds the title bar and its toolbar over a full-size content view.
enum MacWindowBarClickThrough {
    private static var installed = false

    static func install() {
        guard !installed else { return }
        installed = true
        let selector = #selector(NSView.hitTest(_:))
        guard let cls = NSClassFromString("NSTitlebarContainerView"),
              let inherited = class_getInstanceMethod(cls, selector) else { return }
        typealias HitTest = @convention(c) (NSView, Selector, NSPoint) -> NSView?
        let original = unsafeBitCast(method_getImplementation(inherited), to: HitTest.self)
        let hitTest: @convention(block) (NSView, NSPoint) -> NSView? = { container, point in
            let hit = original(container, selector, point)
            guard let hit, let window = container.window, let frame = container.superview else { return hit }
            var view: NSView? = hit
            while let current = view, current !== container {
                if current is NSControl { return hit }
                view = current.superview
            }
            return MacWindowBarDragView.covers(frame.convert(point, to: nil), in: window) ? nil : hit
        }
        let imp = imp_implementationWithBlock(hitTest)
        // Its own method when it has one; otherwise one added to it alone, never NSView's for every view.
        if !class_addMethod(cls, selector, imp, method_getTypeEncoding(inherited)) {
            method_setImplementation(inherited, imp)
        }
    }
}

/// One column of a white panel whose card starts at `MacChromeLayout.panelTop` while the column's frame starts on the
/// window bar 44pt higher: a column that heads itself with `macWindowBarHead` keeps that band for its head; any other
/// column starts at the card's top, so nothing of it is drawn on the bar.
private struct MacWindowBarColumn: ViewModifier {
    @State private var headOnBar = false

    func body(content: Content) -> some View {
        content
            .padding(.top, headOnBar ? 0 : MacChromeLayout.windowBarHeight)
            .onPreferenceChange(MacWindowBarHeadKey.self) { headOnBar = $0 }
    }
}

extension View {
    /// Places this row on the window bar above its column (see `MacWindowBarHead`).
    func macWindowBarHead(leading: CGFloat, leftmost: Bool = false) -> some View {
        modifier(MacWindowBarHead(leading: leading, leftmost: leftmost))
    }

    /// Lets this column's `macWindowBarHead` sit on the window bar, and starts it at the card's top otherwise.
    func macWindowBarColumn() -> some View {
        modifier(MacWindowBarColumn())
    }

    /// Stacks a window-bar head row (`macWindowBarHead`) above this view, outside its frame: a scroll view's rows then
    /// never scroll under the head on the bar.
    func macWindowBarHeadAbove<Head: View>(@ViewBuilder _ head: () -> Head) -> some View {
        VStack(spacing: 0) {
            // In front of the scroll view, which reaches up under the bar (see `MacWindowBarHead`).
            head().zIndex(1)
            self
        }
    }
}

/// The clip of a white panel whose columns may head themselves on the window bar: the 44pt bar band above the card,
/// and the card itself (12pt continuous corners) from `MacChromeLayout.windowBarHeight` down.
struct MacWindowBarPanelShape: Shape {
    var radius: CGFloat = OrbitTokens.Radius.panel

    func path(in rect: CGRect) -> Path {
        let bar = min(MacChromeLayout.windowBarHeight, rect.height)
        let band = Path(CGRect(x: rect.minX, y: rect.minY, width: rect.width, height: bar))
        let card = RoundedRectangle(cornerRadius: radius, style: .continuous)
            .path(in: CGRect(x: rect.minX, y: rect.minY + bar, width: rect.width, height: rect.height - bar))
        return band.union(card)
    }
}

/// A sidebar row's icon (`.tp-ico`): 16pt, grey, the brand colour on the selected row.
private struct SidebarIcon: View {
    let systemImage: String
    let selected: Bool

    var body: some View {
        Image(systemName: systemImage)
            .font(.orbitSidebarIcon)
            .foregroundStyle(selected ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text2)
            .frame(width: OrbitTextScale.points(20))
    }
}

/// A sidebar project row's leading status dot (`.tp-project-mark` / `.tp-list-dot` on the web):
/// 7pt circle centred in the 20pt icon column so project titles align with the rows above. Static
/// `--dot-idle` when quiet; `--brand` with a GPU-composited pulse while work is in flight.
private struct SidebarProjectDot: View {
    @Environment(\.l10n) private var l10n
    let working: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.liveRowCues) private var liveRowCues

    var body: some View {
        Group {
            if working && !reduceMotion && liveRowCues {
                MacPulsingDotView(color: OrbitTokens.Palette.brand, period: 1.4)
            } else {
                Circle()
                    .fill(working ? OrbitTokens.Palette.brand : OrbitTokens.Palette.dotIdle)
                    .frame(width: OrbitTextScale.points(7), height: OrbitTextScale.points(7))
            }
        }
        .frame(width: OrbitTextScale.points(20), height: OrbitTextScale.points(20))
        .help(working ? l10n.t(OrbitL10n.Common.workInFlight) : "")
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(working ? l10n.t(OrbitL10n.Common.workInFlight) : "")
        .accessibilityHidden(!working)
    }
}

/// GPU-composited CoreAnimation pulsing dot for macOS (`.tp-list-dot.running` / `tp-list-dot-pulse`):
/// avoids `TimelineView(.animation)` waking SwiftUI on every frame.
private struct MacPulsingDotView: NSViewRepresentable {
    let color: Color
    let period: Double

    func makeNSView(context: Context) -> PulsingDotNSView {
        PulsingDotNSView(color: color, period: period)
    }

    func updateNSView(_ view: PulsingDotNSView, context: Context) {
        view.update(color: color, period: period)
    }

    final class PulsingDotNSView: NSView {
        private let haloLayer = CALayer()
        private let dotLayer = CALayer()
        private var currentColor: Color
        private var currentNSColor: NSColor
        private var period: Double

        override var intrinsicContentSize: NSSize { NSSize(width: 20, height: 20) }

        init(color: Color, period: Double) {
            self.currentColor = color
            self.currentNSColor = NSColor(color)
            self.period = period
            super.init(frame: CGRect(x: 0, y: 0, width: 20, height: 20))
            wantsLayer = true
            layer?.masksToBounds = false

            haloLayer.opacity = 0
            for sub in [haloLayer, dotLayer] {
                sub.bounds = CGRect(x: 0, y: 0, width: 7, height: 7)
                sub.cornerRadius = 3.5
                sub.position = CGPoint(x: 10, y: 10)
                sub.anchorPoint = CGPoint(x: 0.5, y: 0.5)
                layer?.addSublayer(sub)
            }
            applyColor()
            ensurePulseAnimation()
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError() }

        override func layout() {
            super.layout()
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            let center = CGPoint(x: bounds.midX, y: bounds.midY)
            haloLayer.position = center
            dotLayer.position = center
            CATransaction.commit()
        }

        override func viewDidChangeEffectiveAppearance() {
            super.viewDidChangeEffectiveAppearance()
            applyColor()
        }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if window != nil {
                applyColor()
                ensurePulseAnimation()
            }
        }

        func update(color: Color, period: Double) {
            if color != currentColor {
                currentColor = color
                currentNSColor = NSColor(color)
                applyColor()
            }
            if period != self.period {
                self.period = period
                haloLayer.removeAnimation(forKey: "pulse")
                dotLayer.removeAnimation(forKey: "pulse")
            }
            ensurePulseAnimation()
        }

        private func applyColor() {
            effectiveAppearance.performAsCurrentDrawingAppearance {
                CATransaction.begin()
                CATransaction.setDisableActions(true)
                let cg = self.currentNSColor.cgColor
                self.haloLayer.backgroundColor = cg
                self.dotLayer.backgroundColor = cg
                CATransaction.commit()
            }
        }

        private func ensurePulseAnimation() {
            let offset = Date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: period)
            if haloLayer.animation(forKey: "pulse") == nil {
                let scale = CABasicAnimation(keyPath: "transform.scale")
                scale.fromValue = 1.0
                scale.toValue = 15.0 / 7.0
                let fade = CABasicAnimation(keyPath: "opacity")
                fade.fromValue = 0.5
                fade.toValue = 0.0
                let group = CAAnimationGroup()
                group.animations = [scale, fade]
                group.duration = period / 2.0
                group.autoreverses = true
                group.repeatCount = .infinity
                group.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
                group.isRemovedOnCompletion = false
                group.timeOffset = offset
                haloLayer.add(group, forKey: "pulse")
            }
            if dotLayer.animation(forKey: "pulse") == nil {
                let breath = CABasicAnimation(keyPath: "opacity")
                breath.fromValue = 1.0
                breath.toValue = 0.6
                breath.duration = period / 2.0
                breath.autoreverses = true
                breath.repeatCount = .infinity
                breath.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
                breath.isRemovedOnCompletion = false
                breath.timeOffset = offset
                dotLayer.add(breath, forKey: "pulse")
            }
        }
    }
}

/// A sidebar group (`.tp-group`): its head — the name, how many, a caret on hover — and its rows, folded by a
/// click on the head as the web's are. The first group sits right under the fixed rows' line; each later one is set
/// off from the group above by the web's transparent `.tp-divider` (8 + 1 + 8 pt). The head is a section header, so
/// the rail's pinned stack holds it at the top while the group's rows scroll under it; the gap stays outside it.
private struct SidebarGroup<Rows: View, Trailing: View>: View {
    let title: String
    let count: Int?
    @Binding var expanded: Bool
    var first = false
    @ViewBuilder let rows: Rows
    @ViewBuilder let trailing: (Bool) -> Trailing
    @State private var hovering = false

    var body: some View {
        if !first {
            Color.clear.frame(height: OrbitTokens.Space.sidebarDividerV * 2 + 1)
        }
        Section {
            if expanded {
                VStack(spacing: 0) { rows }
                    .padding(.horizontal, OrbitTokens.Space.sidebarInset)
            }
        } header: {
            HStack(spacing: OrbitTextScale.points(8)) {
                Text(title)
                    .font(.orbitSidebarGroup)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                if let count {
                    Text("\(count)")
                        .font(.orbitSidebarGroup.weight(.regular))
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .monospacedDigit()
                }
                Image(systemName: "chevron.down")
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .rotationEffect(.degrees(expanded ? 0 : -90))
                    .opacity(hovering ? 1 : 0)
                Spacer(minLength: 6)
                trailing(hovering)
            }
            .padding(.horizontal, OrbitTokens.Space.sidebarRowPadding)
            .frame(height: OrbitTokens.Sidebar.groupHeadHeight)
            .contentShape(Rectangle())
            .onTapGesture { expanded.toggle() }
            .onHover { hovering = $0 }
            .accessibilityAddTraits(.isHeader)
            // The canvas under a held head, so the rows passing beneath it do not show through (`.tp-group-head`).
            .background(OrbitTokens.Palette.canvas)
            .padding(.horizontal, OrbitTokens.Space.sidebarInset)
        }
    }
}

/// A sidebar row's frame (`.tp-item`): 36 tall, 14pt, 6pt corners; the brand tint and the brand colour while it is
/// the selection, a grey wash under the pointer. A click selects it.
private struct SidebarRowChrome: ViewModifier {
    let selected: Bool
    let action: () -> Void
    @State private var hovering = false

    func body(content: Content) -> some View {
        content
            .font(.orbitSidebarLabel)
            .foregroundStyle(selected ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text1)
            .padding(.horizontal, OrbitTokens.Space.sidebarRowPadding)
            .frame(maxWidth: .infinity, minHeight: OrbitTokens.Sidebar.rowHeight, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                    .fill(selected ? OrbitTokens.Palette.brandTint
                          : hovering ? OrbitTokens.Palette.bgHover : Color.clear)
            )
            .contentShape(Rectangle())
            .onTapGesture(perform: action)
            .onHover { hovering = $0 }
            .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
    }
}

private extension View {
    /// A sidebar row that selects `tag`, found by it when ↑/↓ scroll it into view. What the scroll finds reaches one
    /// group head above the row, so a row brought in from above lands under its group's held head, not beneath it,
    /// as the web's list allows for the head (`TasksSidePanel`'s scroll into view).
    func sidebarRow(_ tag: SidebarSelection, selection: Binding<SidebarSelection?>, frames: SidebarRowFrames) -> some View {
        modifier(SidebarRowChrome(selected: selection.wrappedValue == tag) {
            frames.recordClick(tag)
            selection.wrappedValue = tag
        })
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .named(SidebarRowFrames.space)) } action: { frames.rows[tag] = $0 }
            .onDisappear { frames.rows[tag] = nil }
            .background(
                Color.clear
                    .id(tag)
                    .padding(.top, -OrbitTokens.Sidebar.groupHeadHeight)
                    .allowsHitTesting(false)
            )
    }
}

/// Where each drawn row sits in the rail's scrolling list, and how tall the list is. A plain reference, not observed:
/// the frames change on every scroll and nothing draws from them.
@MainActor
final class SidebarRowFrames {
    nonisolated static let space = "sidebar-scroll"
    var rows: [SidebarSelection: CGRect] = [:]
    var viewportHeight: CGFloat = 0
    private var clickedSelection: SidebarSelection?

    /// Remember that `tag` was chosen by a direct pointer click so the resulting `modelSelection` update
    /// does not scroll the rail.
    func recordClick(_ tag: SidebarSelection) {
        clickedSelection = tag
    }

    /// Consumes any pending pointer click and returns `true` when `tag` matches the clicked row.
    func consumeClick(_ tag: SidebarSelection) -> Bool {
        defer { clickedSelection = nil }
        return clickedSelection == tag
    }

    /// The row is wholly in view: below its group's held head and above the list's bottom edge. A row not drawn
    /// (scrolled far off, or outside the list) is not.
    func inView(_ tag: SidebarSelection) -> Bool {
        guard let frame = rows[tag], viewportHeight > 0 else { return false }
        return frame.minY >= OrbitTokens.Sidebar.groupHeadHeight - 0.5 && frame.maxY <= viewportHeight + 0.5
    }
}

/// The rail's rows in drawn order, for the keyboard: the work rows, Trash and Storage, the workspaces and machines
/// to set up, the open projects, then Shared with me.
enum SidebarKeyboardOrder {
    static func rows(sections: [AppSection], drivePlaces: [DrivePlace], workspaces: [SidebarWorkspaceRow],
                     projects: [String], sharedWithMe: [String]) -> [SidebarSelection] {
        sections.map(SidebarSelection.section) + drivePlaces.map(SidebarSelection.drive)
            + workspaces.compactMap { row -> SidebarSelection? in
                switch row {
                case .agent(let agent): return .agent(agent.id)
                case .setUp(let machine): return .machine(machine.id)
                case .placeholder: return nil
                }
            }
            + projects.map(SidebarSelection.project) + sharedWithMe.map(SidebarSelection.guestSession)
    }
}

#if os(macOS)
extension SectionSidebar {
    /// A Shared with me row, one line: the session's title and when it last moved — the web's row
    /// (`GuestSessionRow`, board docs/mocks/share-links/15-shared-with-me-tidy). Who shared it and how
    /// it stands are its tooltip and the head of its menu: Open, Copy link and Leave….
    func sharedWithMeRow(_ session: GuestSessionSummary) -> some View {
        let about = SharedWithMe.about(session)
        return HStack(spacing: OrbitTextScale.points(8)) {
            Image(systemName: "person.2").foregroundStyle(.secondary)
            Text(SharedWithMe.title(session)).lineLimit(1)
            Spacer(minLength: 6)
            Text(SharedWithMe.ago(session))
                .font(.orbitMeta)
                .foregroundStyle(.secondary)
                .monospacedDigit()
        }
        .help(about)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(SharedWithMe.title(session)), \(about)")
        .contextMenu {
            // A bare `Text` in a menu is dropped by AppKit: who shared it and how it stands head the
            // menu as its section's title instead.
            Section(about) {
                Button(SharedWithMe.open) { model.openGuestSession(session.id) }
                if let url = model.sessionWebURL(session.id) {
                    Button(SharedWithMe.copyLink) {
                        PlatformPasteboard.copyString(url.absoluteString)
                        model.showToast(SharePanelCopy.linkCopied)
                    }
                }
            }
            Divider()
            Button(SharedWithMe.leave, role: .destructive) { leavingShared = session }
        }
        .padding(.vertical, OrbitTextScale.points(6))
        .sidebarRow(.guestSession(session.id), selection: $selection, frames: rowFrames)
    }
}

/// Keeps `held` true while ⌘ is down in this app. A flag change seen while active sets it; leaving the
/// app clears it, since the ⌘ of a ⌘Tab is released where this app no longer hears it.
private struct CommandKeyHeldTracker: ViewModifier {
    @Binding var held: Bool
    @State private var monitor: Any?

    func body(content: Content) -> some View {
        content
            .onAppear {
                held = NSEvent.modifierFlags.contains(.command)
                guard monitor == nil else { return }
                monitor = NSEvent.addLocalMonitorForEvents(matching: .flagsChanged) { event in
                    MainActor.assumeIsolated {
                        let now = event.modifierFlags.contains(.command)
                        if now != held { held = now }
                    }
                    return event
                }
            }
            .onDisappear {
                if let monitor { NSEvent.removeMonitor(monitor) }
                monitor = nil
                held = false
            }
            .onReceive(NotificationCenter.default.publisher(for: NSApplication.didResignActiveNotification)) { _ in
                held = false
            }
    }
}

extension View {
    func trackCommandKeyHeld(_ held: Binding<Bool>) -> some View {
        modifier(CommandKeyHeldTracker(held: held))
    }
}
#endif

/// Pinned to the bottom of the sidebar, the web's `tp-user` footer: the account's avatar plus the
/// signed-in user's name, and no gear (owner ruling 3, 2026-12-01). Clicking it opens the web-aligned
/// account menu (`TasksSidePanel.tsx` `.tp-account-menu`): Profile card, Appearance submenu,
/// Machines submenu (Orbit Cloud pinned first, OS marks, status dots, Add a machine), Model routing,
/// Help center, Settings, and Sign out.
struct AccountFooter: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @Environment(\.openURL) private var openURL
    var collapsed: Bool = false
    @State private var hovering = false
    @State private var addingRunner = false

    var body: some View {
        let display = model.user?.name ?? model.user?.email
        HStack(spacing: 0) {
            OrbitMenu(side: .top, align: .leading, minWidth: 280, maxWidth: 280, itemMinHeight: 44) {
                let now = Date()
                let profile = AccountMenuLogic.profile(user: model.user, l10n: l10n)
                let theme = AccountMenuLogic.ThemeChoice(rawValue: model.theme) ?? .system
                let uiLanguage = UiLanguagePreference(stored: model.uiLanguage)
                let runnerRows = model.agents?.runnerRows ?? []
                let runners = runnerRows.isEmpty ? (model.runners?.runners ?? []) : runnerRows
                let managedID = model.managedRunner?.display == nil ? nil : model.managedRunner?.status?.runnerId
                let localMacState: LocalMacSidebarState? = {
                    #if os(macOS)
                    let control = model.runnerControl
                    let localRunner = control.flatMap { c in
                        runners.first { !RunnerPageFormat.isManaged($0, managedRunnerID: managedID) && c.matchesLocalRunner($0.id) }
                    }
                    let hasAttention: Bool = {
                        guard let r = localRunner, let runnersModel = model.runners else { return false }
                        let items = RunnerAttention.runnerAttention(
                            runner: r,
                            workspaces: runnersModel.agents(forRunner: r.id),
                            nowMs: RunnerPageFormat.nowMs(now),
                            latestVersion: runnersModel.latestVersion,
                            managed: false
                        , l10n: l10n)
                        return !items.isEmpty
                    }()
                    return LocalMacSidebarState.resolve(
                        hasLocalRunner: control?.hasLocalRunner ?? false,
                        matchesCurrentServer: control?.matchesCurrentServer ?? true,
                        serverRunnerMissing: control?.serverRunnerMissing ?? false,
                        serviceRunning: control?.status.running ?? false,
                        isStarting: control?.isStarting ?? false,
                        installError: control?.installError,
                        configName: control?.config?.name,
                        localRunner: localRunner,
                        serverRunner: control?.serverRunner,
                        hasAttention: hasAttention,
                        now: now
                    , l10n: l10n)
                    #else
                    return nil
                    #endif
                }()
                let machines = AccountMenuLogic.machines(
                    runners: runners,
                    managedRunnerID: managedID,
                    managedStatus: model.managedRunner?.status,
                    localMac: localMacState,
                    now: now,
                    l10n: l10n
                )

                OrbitMenuSection {
                    OrbitMenuAction(
                        profile.title,
                        id: "profile",
                        boldTitle: true,
                        subtitle: profile.subtitle,
                        subtitleTone: .secondary,
                        icon: .avatar(photo: model.avatarImage, name: profile.title),
                        minHeight: 64
                    ) {
                        model.openSettings(page: .profile)
                    }
                }

                OrbitMenuSection {
                    OrbitMenuSubmenu(
                        AccountMenuLogic.appearanceTitle(l10n: l10n),
                        id: "appearance",
                        systemImage: "paintpalette",
                        trailing: .text(theme.label(l10n: l10n), tone: .secondary),
                        maxWidth: 240
                    ) {
                        OrbitMenuSection {
                            for option in AccountMenuLogic.ThemeChoice.allCases {
                                OrbitMenuAction(
                                    option.label(l10n: l10n),
                                    id: "theme-\(option.rawValue)",
                                    icon: .system(option.systemImage, tone: option == theme ? .brand : .quiet),
                                    checked: option == theme,
                                    iconInLabel: true
                                ) {
                                    model.saveTheme(option.rawValue)
                                }
                            }
                        }
                        OrbitMenuSection {
                            for option in UiLanguagePreference.allCases {
                                OrbitMenuAction(
                                    option == .system ? l10n.t(OrbitL10n.Settings.system) : option.displayName,
                                    id: "ui-language-\(option.rawValue)",
                                    icon: .system("globe", tone: option == uiLanguage ? .brand : .quiet),
                                    checked: option == uiLanguage,
                                    iconInLabel: true
                                ) {
                                    model.saveUiLanguage(option.rawValue)
                                }
                            }
                        }
                    }

                    if machines.isEmpty {
                        OrbitMenuAction(
                            AccountMenuLogic.machinesTitle(l10n: l10n),
                            id: "machines",
                            systemImage: "desktopcomputer",
                            trailing: .text(machines.summary, tone: .secondary)
                        ) {
                            addingRunner = true
                        }
                    } else {
                        OrbitMenuSubmenu(
                            AccountMenuLogic.machinesTitle(l10n: l10n),
                            id: "machines",
                            systemImage: "desktopcomputer",
                            trailing: .text(machines.summary, tone: .secondary),
                            maxWidth: 280
                        ) {
                            OrbitMenuSection {
                                for row in machines.rows {
                                    machineMenuAction(row, runners: runners)
                                }
                            }
                            OrbitMenuSection {
                                OrbitMenuAction(
                                    AccountMenuLogic.addMachineTitle(l10n: l10n),
                                    id: "machines-add",
                                    icon: .system("plus", tone: .quiet),
                                    iconInLabel: true
                                ) {
                                    addingRunner = true
                                }
                            }
                        }
                    }

                    OrbitMenuAction(
                        l10n.t(OrbitL10n.Settings.pageModelRouting),
                        id: "model-routing",
                        systemImage: "list.number",
                        trailing: .text(AccountMenuLogic.modelRoutingValue(model.user?.preferences, l10n: l10n), tone: .secondary)
                    ) {
                        model.openSettings(page: .routing)
                    }

                    OrbitMenuAction(
                        AccountMenuLogic.helpCenterTitle(l10n: l10n),
                        id: "help",
                        systemImage: "questionmark.circle"
                    ) {
                        if let url = model.helpCenterWebURL { openURL(url) }
                    }

                    OrbitMenuAction(AppSection.settings.title(l10n: l10n), id: "settings", systemImage: "gearshape") {
                        model.openSettings(page: .general)
                    }
                }

                OrbitMenuSection {
                    OrbitMenuAction(
                        l10n.t(OrbitL10n.Auth.signOut),
                        id: "sign-out",
                        systemImage: "rectangle.portrait.and.arrow.right",
                        role: .destructive
                    ) {
                        model.logout()
                    }
                }
            } label: { isOpen in
                // `.tp-user-trigger`: 44 tall, the 32pt avatar, the name at 14 medium (avatar alone when collapsed).
                HStack(spacing: collapsed ? 0 : 10) {
                    AccountAvatar(name: display)
                    if !collapsed {
                        Text(display ?? l10n.t(OrbitL10n.Common.account))
                            .font(.orbitSidebarLabel.weight(.medium))
                            .lineLimit(1)
                            .foregroundStyle(OrbitTokens.Palette.text1)
                        Spacer(minLength: 0)
                    }
                }
                .padding(.horizontal, collapsed ? 0 : OrbitTokens.Space.sidebarRowPadding)
                .frame(maxWidth: .infinity, minHeight: OrbitTokens.Sidebar.accountHeight,
                       alignment: collapsed ? .center : .leading)
                .background(
                    RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                        .fill(isOpen ? OrbitTokens.Palette.fillMuted : (hovering ? OrbitTokens.Palette.bgHover : Color.clear))
                )
                .contentShape(Rectangle())
            }
            .onHover { hovering = $0 }
            .orbitTooltip(collapsed ? (display ?? l10n.t(OrbitL10n.Common.account)) : "", side: .trailing)
        }
        .padding(OrbitTokens.Space.sidebarInset)
        .sheet(isPresented: $addingRunner) { AddRunnerSheet() }
        #if os(macOS)
        .task { await model.runnerControl?.refreshTrayStatus() }
        #endif
    }

    private func machineMenuAction(_ row: AccountMenuLogic.MachineRow, runners: [Runner]) -> OrbitMenuAction {
        let icon: OrbitMenuIcon
        if row.isManaged {
            icon = .system("cloud", tone: .brand)
        } else if let path = MachineOSMark.path(row.os) {
            icon = .vectorPath(path, tone: .quiet)
        } else {
            icon = .system("desktopcomputer", tone: .quiet)
        }
        let trailing: OrbitMenuTrailing
        if row.isLocalMac, let indicator = row.localIndicator {
            switch indicator {
            case .notConnected:
                trailing = .text(row.tag ?? "Off", tone: .secondary)
            case .progress:
                trailing = .trailingDot(.brand, label: row.tag ?? "Connecting…")
            case .online:
                trailing = .trailingDot(.ok, label: row.tag)
            case .attention:
                trailing = .trailingDot(.warning, label: row.tag)
            case .offline:
                trailing = .trailingDot(.quiet, label: row.tag ?? row.offlineLabel)
            }
        } else {
            trailing = .trailingDot(row.ready ? .ok : .quiet, label: row.offlineLabel)
        }
        return OrbitMenuAction(
            row.name,
            id: "machine-\(row.id)",
            icon: icon,
            trailing: trailing,
            iconInLabel: true
        ) {
            if let runnerID = row.runnerID {
                model.runners?.seedIfEmpty(runners)
                model.route(to: .runner(runnerID))
            } else {
                #if os(macOS)
                model.openSettings(page: .thisMac)
                #endif
            }
        }
    }
}

/// The page as the web draws it (board docs/mocks/macos-web-alignment, Shared foundation: Window frame, Empty detail
/// columns): one white panel, rounded and inset from the window on the canvas the sidebar sits on, holding the
/// section's list and, once something is selected in it, the detail beside it. With nothing selected the list takes
/// the panel's whole width, as the web's pages do, instead of a placeholder column.
struct MacPagePanel: View {
    @Environment(AppModel.self) private var model
    @Environment(\.macWindowFullScreen) private var macWindowFullScreen
    @Environment(\.macWindowBarLeadingClearance) private var windowBarClearance
    let section: AppSection
    /// Set while Settings or a machine is open: the panel is then the web's settings page, with no list and no detail.
    var settingsNav: SettingsMacNav? = nil
    /// Reports whether this panel currently has room to dock a task right sidebar beside the conversation.
    @Binding var taskSidebarRoomy: Bool
    /// Whether the left sidebar is open; `MacPagePanel` keeps its 8pt frame and 12pt corners in both states,
    /// gliding only its leading inset from 0pt (beside the sidebar) to 8pt (when collapsed).
    var sidebarVisible: Bool = true
    /// True while a sidebar collapse/expand animation is in flight so docked-column geometry thresholds
    /// settle once on completion instead of re-evaluating on every interpolated frame.
    var sidebarAnimating: Bool = false
    /// The list's width per section while a detail is beside it, as the reader dragged it.
    @State private var listWidths: [AppSection: CGFloat] = [:]
    /// The window's width, for the task panel's share of it (web `52vw`).
    @State private var windowWidth: CGFloat = 1100
    /// The panel's own width, which caps how far the list column grows with the text size.
    @State private var panelWidth: CGFloat = 0
    /// Width of the right-hand Project Sessions panel, persisted across launches (web `orbit.projectColWidth`).
    @AppStorage("orbit.projectColWidth") private var projectColWidth: Double = 320
    /// Width of the Session settings column, kept apart from the project column's (web `ss-column`:
    /// 320–560, 380 at first; docs/mocks/session-settings-column B).
    @AppStorage("orbit.sessionSettingsWidth") private var sessionSettingsWidth: Double = 380
    /// Dragged width of the docked Task right sidebar, persisted across launches (web `orbit.taskDetailWidth`).
    /// `0` means untouched: use the responsive `TaskRunSidebarLayout.macSidebarWidth` default.
    @AppStorage("orbit.taskDetailWidth") private var taskDetailWidth: Double = 0
    /// Dragged width of the Wiki Chat right sidebar (`0` = `WikiChatLogic.Column.ideal`).
    @AppStorage("orbit.wikiChatWidth") private var wikiChatWidth: Double = 0
    /// Dragged width of the Scheduled Chat right sidebar (`400...480`).
    @AppStorage("orbit.scheduledChatWidth") private var scheduledChatWidth: Double = 400
    /// Dragged width of the Drive Chat right sidebar (`320...half window`, default `400`).
    @AppStorage("orbit.driveChatWidth") private var driveChatWidth: Double = DriveChatLogic.panelWidth
    /// Width of the right-hand file preview panel, persisted across launches (web `orbit.htmlColWidth`).
    @AppStorage(FilePreviewLogic.columnWidthKey) private var filePreviewColWidth: Double = FilePreviewLogic.columnDefaultWidth
    /// Scheduled's right-hand column as the reader dragged it (web `orbit.scheduleInspectorWidth`: 400, 320 to 1400,
    /// never leaving the list under 360). The list beside it takes the rest, as the web's `.sched-list` does.
    @AppStorage("orbit.scheduleInspectorWidth") private var scheduleInspectorWidth: Double = 400
    /// The panel's width while Scheduled shows, kept out of `@State` so resizing the window does not re-run the body;
    /// read only when the column is dragged, to keep the list its 360.
    @State private var schedulePanelWidth = WidthBox()
    /// Measured detail width tracked in `@State` ONLY while the narrow project column overlay or
    /// right-hand file preview is visible, so ordinary window resizing does not re-evaluate `MacPagePanel.body`.
    @State private var overlayDetailWidth: CGFloat?
    /// Window width, measured for the project sessions column's drag limit (half the window).
    @State private var projectColWindowWidth: CGFloat?
    /// Measured outer panel width tracked ONLY while a floating right-sidebar overlay is visible.
    @State private var overlayContainerWidth: CGFloat?
    /// Measured outer panel width tracked ONLY on chat-hosted sections (Wiki, Scheduled, Drive)
    /// to derive drag ranges and responsive defaults without resizing churn on conversations.
    @State private var chatAvailableWidth: Double = 0
    /// Docked task-sidebar width derived from panel geometry (clamped or `nil`), so resizing across
    /// narrow or wide windows does not re-evaluate `MacPagePanel.body` on every pixel.
    @State private var dockedSidebarWidth: Double? = nil
    /// Upper bound for dragging the docked task right sidebar without squeezing the conversation.
    @State private var taskMaxDockedWidth: Double = TaskRunSidebarLayout.macDragMaxWidth
    /// Latest measured widths saved while `sidebarAnimating` is true and applied once the glide finishes.
    @State private var pendingDetailWidth: CGFloat?
    @State private var pendingTaskGeometry: TaskSidebarGeometry?

    private struct TaskSidebarGeometry: Equatable {
        let autoWidth: Double?
        let maxDragWidth: Double
    }

    private struct ChatSectionGeometry: Equatable {
        let windowWidth: CGFloat
        let availableWidth: Double
    }

    private var projectColRange: ClosedRange<CGFloat> {
        let range = SessionProjectSheet.columnDragRange(detailWidth: model.macProjectColumnLastDetailWidth,
                                                         windowWidth: projectColWindowWidth.map(Double.init))
        return CGFloat(range.lowerBound)...CGFloat(range.upperBound)
    }

    private var scheduleInspectorWidthBinding: Binding<CGFloat> {
        Binding(get: { min(max(CGFloat(scheduleInspectorWidth), 320), 1400) },
                set: { next in
                    // The web's `listMin`: a drag never leaves the list under 360 (nor pulls below where it started).
                    // The docked chat, when open, stands beside it too.
                    let chat = model.scheduledChat?.presented == true ? CGFloat(scheduledChatWidth) : 0
                    let room = schedulePanelWidth.value > 0 ? schedulePanelWidth.value - 360 - chat : 1400
                    let current = CGFloat(scheduleInspectorWidth)
                    scheduleInspectorWidth = Double(next > current ? min(next, max(current, room)) : next)
                })
    }

    private var projectColWidthBinding: Binding<CGFloat> {
        // Stored at actual size, drawn at the text size (⌘+ / ⌘−), within what the window leaves it.
        Binding(get: { min(max(OrbitTextScale.points(CGFloat(projectColWidth)), projectColRange.lowerBound), projectColRange.upperBound) },
                set: { next in
                    projectColWidth = Double(next / OrbitTextScale.shared.factor)
                    if let detailWidth = model.macProjectColumnLastDetailWidth, detailWidth > 0 {
                        model.updateMacProjectColumnLayout(detailWidth: detailWidth, columnWidth: Double(next))
                    }
                })
    }

    private var sessionSettingsRange: ClosedRange<CGFloat> {
        320...max(320, min(560, projectColRange.upperBound))
    }

    private var sessionSettingsWidthBinding: Binding<CGFloat> {
        Binding(get: { min(max(OrbitTextScale.points(CGFloat(sessionSettingsWidth)), sessionSettingsRange.lowerBound),
                           sessionSettingsRange.upperBound) },
                set: { next in sessionSettingsWidth = Double(next / OrbitTextScale.shared.factor) })
    }

    private var taskSidebarRange: ClosedRange<CGFloat> {
        let upper = max(TaskRunSidebarLayout.minWidth, taskMaxDockedWidth)
        return CGFloat(TaskRunSidebarLayout.minWidth)...CGFloat(upper)
    }

    private var taskSidebarWidthBinding: Binding<CGFloat> {
        Binding(get: {
                    let range = Double(taskSidebarRange.lowerBound)...Double(taskSidebarRange.upperBound)
                    let resolved = MacRightSidebarLayout.chatWidth(
                        stored: taskDetailWidth,
                        defaultWidth: dockedSidebarWidth ?? 400,
                        range: range)
                    return CGFloat(resolved)
                },
                set: { next in
                    taskDetailWidth = Double(next)
                })
    }

    private var wikiChatRange: ClosedRange<CGFloat> {
        let range = MacRightSidebarLayout.chatDragRange(availableWidth: chatAvailableWidth)
        return CGFloat(range.lowerBound)...CGFloat(range.upperBound)
    }

    private var wikiChatWidthBinding: Binding<CGFloat> {
        Binding(get: {
                    let range = Double(wikiChatRange.lowerBound)...Double(wikiChatRange.upperBound)
                    let ideal = chatAvailableWidth > 0 ? WikiChatLogic.Column.ideal(chatAvailableWidth) : WikiChatLogic.Column.floor
                    return CGFloat(MacRightSidebarLayout.chatWidth(stored: wikiChatWidth, defaultWidth: ideal, range: range))
                },
                set: { next in
                    wikiChatWidth = Double(next)
                })
    }

    private var scheduledChatWidthBinding: Binding<CGFloat> {
        Binding(get: { CGFloat(MacRightSidebarLayout.clamped(scheduledChatWidth, in: 400...480)) },
                set: { next in scheduledChatWidth = Double(next) })
    }

    private var driveChatRange: ClosedRange<CGFloat> {
        let range = MacRightSidebarLayout.chatDragRange(availableWidth: chatAvailableWidth)
        return CGFloat(range.lowerBound)...CGFloat(range.upperBound)
    }

    private var driveChatWidthBinding: Binding<CGFloat> {
        Binding(get: {
                    let range = Double(driveChatRange.lowerBound)...Double(driveChatRange.upperBound)
                    return CGFloat(MacRightSidebarLayout.chatWidth(stored: driveChatWidth,
                                                                   defaultWidth: DriveChatLogic.panelWidth,
                                                                   range: range))
                },
                set: { next in
                    driveChatWidth = Double(next)
                })
    }

    var body: some View {
        Group {
            if taskBesideTable { taskSplit } else { page }
        }
        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxX } action: { windowWidth = $0 }
        // Drive opened after the window was resized on another page: its chat takes the window's width now, not the
        // one it kept from Drive's last visit, so it docks (or stays closed) as the web's at this width.
        .onChange(of: section) { _, section in
            if section == .drive, let chat = model.driveChat, chat.windowWidth != windowWidth.rounded() {
                chat.windowWidth = windowWidth.rounded()
            }
        }
    }

    /// Tasks with a task open, as the web's shell has it: the table keeps its own panel and the task opens in a second
    /// panel beside it, `clamp(460px, 52vw, 780px)` wide, the canvas between them.
    private var taskBesideTable: Bool {
        section == .tasks && settingsNav == nil && model.selectedTaskID != nil && model.taskOverPageID == nil
    }

    private var taskPanelWidth: CGFloat { min(780, max(460, (windowWidth * 0.52).rounded())) }

    private var taskSplit: some View {
        // The web's gap here is 16: `.app-main`'s 8 of canvas, then the task panel's 8px resize handle
        // (`.side-panel-resizer`), which sits in `.app-shell` and not a `.panel-row`, so it takes its width.
        HStack(spacing: OrbitTokens.Space.panelGap * 2) {
            VStack(spacing: 0) {
                MacPageHeader(section: section)
                SectionContent(section: section)
                    .frame(maxHeight: .infinity)
            }
            .macWindowBarColumn()
            // The list gives way to the task panel: what no longer fits is cut at its right edge, as the web's is.
            .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
            // Inside the card's four 12pt corners, from the window bar, as `page` lays out every other list.
            .clipShape(MacWindowBarPanelShape(radius: OrbitTokens.Radius.panel))
            .padding(.top, MacChromeLayout.windowBarTop)
            .background { panelCard }
            SectionDetail(section: section)
                // Under the window bar: the panel's top bar keeps its place 8 above its card, as before the bar.
                .padding(.top, MacChromeLayout.windowBarHeight)
                .frame(width: taskPanelWidth)
                .frame(maxHeight: .infinity)
                .layoutPriority(1)
                .clipShape(Self.bottomCorners)
                .background { panelCard }
        }
        .padding(.leading, sidebarVisible ? 0 : OrbitTokens.Space.panelGap)
        .padding(.trailing, OrbitTokens.Space.panelGap)
        .padding(.bottom, OrbitTokens.Space.panelGap)
        // From the window's top: the list starts at its card's top, as `page`'s do, and so does the task panel, where
        // the web's top bar (⋮ ✕) is the panel's first row.
        .ignoresSafeArea(.container, edges: .top)
        .background(OrbitTokens.Palette.canvas.ignoresSafeArea())
    }

    private static var bottomCorners: UnevenRoundedRectangle {
        UnevenRoundedRectangle(bottomLeadingRadius: OrbitTokens.Radius.panel,
                               bottomTrailingRadius: OrbitTokens.Radius.panel, style: .continuous)
    }

    /// One of the split's panels: `panel`'s card without the canvas around it.
    private var panelCard: some View {
        RoundedRectangle(cornerRadius: OrbitTokens.Radius.panel, style: .continuous)
            .fill(OrbitTokens.Palette.bgBase)
            .overlay(
                RoundedRectangle(cornerRadius: OrbitTokens.Radius.panel, style: .continuous)
                    .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1)
            )
            .shadow(color: .black.opacity(0.04), radius: 1, y: 1)
            .padding(.top, MacChromeLayout.panelTop)
            .ignoresSafeArea(.container, edges: .top)
    }

    @ViewBuilder private var page: some View {
        let detail = showsDetail
        // The web's project page, Wiki Settings, Trash and Review are full-panel pages with no directory column.
        let pageOnly = detail && (
            (section == .projects && (model.selectedProjectID != nil || model.nav.taskDetailOnTop != nil))
            || (section == .wiki && (model.nav.wikiSettingsOnTop || model.nav.wikiTrashOnTop || model.nav.wikiReviewOnTop))
        )
        let range = Self.listWidth(section)
        let extraListWidth: CGFloat = (!sidebarVisible && !macWindowFullScreen && section == .agents)
            ? MacChromeLayout.collapsedAgentsListExtraWidth
            : (section == .wiki && windowBarClearance > 0 ? max(0, windowBarClearance - 16) : 0)
        let baseWidth = listWidths[section] ?? range.ideal
        // The list column's widths are kept at actual size and drawn at the text size (⌘+ / ⌘−).
        let width = OrbitTextScale.column(baseWidth, share: 0.42, of: panelWidth) + extraListWidth
        let showsProjectColumnHost = section == .agents
            && !model.composingAgentSession
            && model.guestSessionID == nil
            && model.machineDraftRunnerID == nil
        let activeConversation = showsProjectColumnHost && model.selectedAgentSessionID != nil
        let openFilePreview: FilePreviewRequest? = model.macFilePreviewPanelAvailable ? model.macFilePreview : nil
        let filePreviewExpanded = openFilePreview != nil && model.macFilePreviewExpanded
        let filePreviewLayout: FilePreviewLogic.PanelLayout? = openFilePreview.map { _ in
            FilePreviewLogic.panelLayout(
                availableDetailWidth: overlayDetailWidth.map(Double.init) ?? model.macProjectColumnLastDetailWidth,
                savedWidth: filePreviewColWidth,
                gap: Double(OrbitTokens.Space.panelGap)
            )
        }
        let dockedFilePreview = openFilePreview != nil && (filePreviewExpanded || filePreviewLayout?.crowds == false)
        let overlayFilePreview = openFilePreview != nil && !filePreviewExpanded && filePreviewLayout?.crowds == true
        let dockedTask = activeConversation && dockedSidebarWidth != nil && model.taskOverPageID != nil
        let overlayTask = model.taskOverPageID != nil && !dockedTask
        let dockedProjectAddress: SessionProjectAddress? = (showsProjectColumnHost && !dockedTask && !overlayTask && !model.macProjectColumnOverlay)
            ? model.macProjectColumnAddress : nil
        let overlayProjectAddress: SessionProjectAddress? = (showsProjectColumnHost && !dockedTask && !overlayTask && model.macProjectColumnOverlay)
            ? model.macProjectColumnAddress : nil
        // Session settings take the project column's slot (docs/mocks/session-settings-column ⑤), beside the
        // conversation when it keeps its 480 beside them, else over its right edge (⑥), as the project column does.
        let settingsID: String? = (showsProjectColumnHost && openFilePreview == nil && !dockedTask && !overlayTask)
            ? model.macSessionSettingsID : nil
        let settingsMeasured = overlayDetailWidth ?? CGFloat(model.macProjectColumnLastDetailWidth ?? 0)
        let settingsCrowd = settingsMeasured > 0
            && settingsMeasured - sessionSettingsWidthBinding.wrappedValue - 1 < CGFloat(SessionProjectSheet.minConversationWidthForColumn)
        let dockedSettingsID = settingsCrowd ? nil : settingsID
        let overlaySettingsID = settingsCrowd ? settingsID : nil
        let filePreviewBack: FilePreviewBackTarget? = (showsProjectColumnHost && openFilePreview != nil && model.macProjectColumnAddress != nil)
            ? FilePreviewBackTarget(label: model.macProjectColumnTitle, onBack: { model.closeMacFilePreview() })
            : nil
        let filePreviewOnClose: () -> Void = {
            if showsProjectColumnHost && model.macProjectColumnAddress != nil {
                model.closeMacFilePreviewAndProjectColumn()
            } else {
                model.closeMacFilePreview()
            }
        }
        let wikiChatOpen: (chat: WikiChatModel, space: WikiSpace)? = {
            guard section == .wiki,
                  let chat = model.wikiChat, chat.presented,
                  let space = model.wiki?.currentSpace,
                  WikiChatLogic.fabShown(settingsOnTop: model.nav.wikiSettingsOnTop, hasSpace: true) else { return nil }
            return (chat, space)
        }()
        let wikiChatPlacement = wikiChatOpen.map { MacRightSidebarLayout.chatPlacement(windowWidth: Double($0.chat.windowWidth)) }
        let scheduledChatOpen: WikiChatModel? = (section == .scheduled && model.scheduledChat?.presented == true)
            ? model.scheduledChat : nil
        let scheduledChatPlacement: MacRightSidebarLayout.Placement? = scheduledChatOpen.map {
            ScheduledChatLogic.macLayout(windowWidth: Double($0.windowWidth)) == .column ? .docked : .overlay
        }
        let driveRoot = section == .drive && model.drive?.place == .drive
        let driveChatOpen: WikiChatModel? = (driveRoot && model.driveChat?.presented == true) ? model.driveChat : nil
        let driveChatPlacement = driveChatOpen.map { MacRightSidebarLayout.chatPlacement(windowWidth: Double($0.windowWidth)) }
        let hasRightSidebarOverlay = overlayFilePreview
            || overlayTask
            || overlayProjectAddress != nil
            || overlaySettingsID != nil
            || wikiChatPlacement == .overlay
            || scheduledChatPlacement == .overlay
            || driveChatPlacement == .overlay
        let panelInset: CGFloat = OrbitTokens.Space.panelGap
        let leadingInset: CGFloat = sidebarVisible ? 0 : OrbitTokens.Space.panelGap
        let panelRadius: CGFloat = OrbitTokens.Radius.panel
        // Scheduled's right-hand column is a docked right sidebar of its own beside the list's panel, as the web draws
        // it (`.app-shell .sched-page > .sched-inspector`), at the width the reader dragged it; the list takes the rest.
        // The page has one right-hand column (owner 2026-12-13, design D2): while the chat is open it holds it.
        let scheduleColumn = detail && section == .scheduled && model.scheduledChat?.presented != true
        HStack(spacing: 0) {
            HStack(spacing: 0) {
                if !pageOnly {
                    VStack(spacing: 0) {
                        if let settingsNav {
                            SettingsMacContent(nav: settingsNav)
                        } else {
                            MacPageHeader(section: section)
                            SectionContent(section: section)
                                .frame(maxHeight: .infinity)
                        }
                    }
                    .macWindowBarColumn()
                    .frame(width: detail && !scheduleColumn ? width : nil)
                    .frame(minWidth: detail && !scheduleColumn ? nil : 0,
                           maxWidth: detail && !scheduleColumn ? nil : .infinity)
                }
                if detail && !scheduleColumn {
                    if !pageOnly && !filePreviewExpanded {
                        ListColumnDivider(width: Binding(get: { width },
                                                         set: { listWidths[section] = max(range.min, ($0 - extraListWidth) / OrbitTextScale.shared.factor) }),
                                          range: (OrbitTextScale.points(range.min) + extraListWidth)...(OrbitTextScale.points(range.max) + extraListWidth))
                            // The line runs down the card, not across the window bar above it.
                            .padding(.top, MacChromeLayout.windowBarHeight)
                    }
                    SectionDetail(section: section)
                        .macWindowBarColumn()
                        .accessibilityHidden(filePreviewExpanded || (model.taskOverPageID != nil && !dockedTask))
                        .frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity)
                        .frame(width: filePreviewExpanded ? 0 : nil)
                        .opacity(filePreviewExpanded ? 0 : 1)
                        .allowsHitTesting(!filePreviewExpanded)
                        .clipped()
                }
            }
            // Clamp the panel's minimum width to 0 before clipping/measuring so wide children (or a docked
            // right column while shrinking from fullscreen) never push the outer HStack past the window edge.
            .frame(width: filePreviewExpanded && !pageOnly ? width : nil, alignment: .leading)
            .frame(minWidth: filePreviewExpanded && !pageOnly ? nil : 0,
                   maxWidth: filePreviewExpanded && !pageOnly ? nil : .infinity,
                   maxHeight: .infinity, alignment: .leading)
            // Content and column dividers clip cleanly inside all four 12pt rounded corners of the card, which starts
            // under the window bar (y = 52pt); a column's head row may sit on the bar above it (`macWindowBarHead`).
            .clipShape(MacWindowBarPanelShape(radius: panelRadius))
            .background { MacPanelSurface(radius: panelRadius).padding(.top, MacChromeLayout.windowBarHeight) }

            if scheduleColumn {
                MacRightSidebarDocked(sizing: .resizable(width: scheduleInspectorWidthBinding, range: 320...1400),
                                      radius: panelRadius) {
                    SectionDetail(section: section)
                        // The edge over the content, as the web's border is the panel's own: the column's grey head
                        // and its composer would otherwise paint over the surface's hairline.
                        .overlay {
                            RoundedRectangle(cornerRadius: panelRadius, style: .continuous)
                                .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1)
                                .allowsHitTesting(false)
                        }
                }
            }

            // Shared docked right-sidebar shell: every macOS right sidebar renders as a separate
            // 12pt rounded card separated by the 8pt canvas gap (fixed spacer or PanelGapDivider).
            if dockedFilePreview, let file = openFilePreview, let layout = filePreviewLayout {
                if filePreviewExpanded {
                    Spacer().frame(width: OrbitTokens.Space.panelGap)
                    FilePreviewPanel(
                        file: file,
                        back: filePreviewBack,
                        expanded: true,
                        onExpandedChange: { model.macFilePreviewExpanded = $0 },
                        onClose: filePreviewOnClose
                    )
                    // Its own stretch of the window bar above it, as a docked card's (`MacRightSidebarDocked`).
                    .environment(\.macRightCardHeadOnBar, true)
                    .macWindowBarColumn()
                    .frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity)
                    .clipShape(MacWindowBarPanelShape(radius: panelRadius))
                    .background { MacPanelSurface(radius: panelRadius).padding(.top, MacChromeLayout.windowBarHeight) }
                } else {
                    let maxDocked = CGFloat(max(FilePreviewLogic.columnMinWidth, layout.maxDockedWidth))
                    let widthBinding = Binding<CGFloat>(
                        get: { CGFloat(layout.width) },
                        set: { next in filePreviewColWidth = Double(next) }
                    )
                    MacRightSidebarDocked(
                        sizing: .resizable(width: widthBinding, range: CGFloat(FilePreviewLogic.columnMinWidth)...maxDocked),
                        radius: panelRadius
                    ) {
                        FilePreviewPanel(
                            file: file,
                            back: filePreviewBack,
                            expanded: false,
                            onExpandedChange: { model.macFilePreviewExpanded = $0 },
                            onClose: filePreviewOnClose
                        )
                    }
                }
            } else if openFilePreview == nil, dockedTask {
                MacRightSidebarDocked(sizing: .resizable(width: taskSidebarWidthBinding, range: taskSidebarRange),
                                      radius: panelRadius) {
                    TaskOverPagePanel(docked: true, hereSessionID: model.selectedAgentSessionID)
                }
            } else if let id = dockedSettingsID {
                MacRightSidebarDocked(sizing: .resizable(width: sessionSettingsWidthBinding, range: sessionSettingsRange),
                                      radius: panelRadius) {
                    SessionSettingsColumn(sessionID: id)
                }
            } else if openFilePreview == nil, let address = dockedProjectAddress {
                MacRightSidebarDocked(sizing: .resizable(width: projectColWidthBinding, range: projectColRange),
                                      radius: panelRadius) {
                    SessionProjectPage(address: address, rowNavigation: .selection)
                }
            } else if let open = wikiChatOpen, wikiChatPlacement == .docked {
                MacRightSidebarDocked(sizing: .resizable(width: wikiChatWidthBinding, range: wikiChatRange),
                                      radius: panelRadius) {
                    WikiChatPanel(chat: open.chat, scope: open.space.id, compact: false)
                }
            } else if let chat = scheduledChatOpen, scheduledChatPlacement == .docked {
                MacRightSidebarDocked(sizing: .resizable(width: scheduledChatWidthBinding, range: 400...480),
                                      radius: panelRadius) {
                    WikiChatPanel(chat: chat, scope: ScheduledChatLogic.scope, compact: false)
                        .accessibilityIdentifier("scheduled-chat-panel")
                }
            } else if driveRoot, let chat = driveChatOpen, driveChatPlacement == .docked {
                MacRightSidebarDocked(sizing: .resizable(width: driveChatWidthBinding, range: driveChatRange),
                                      radius: panelRadius) {
                    WikiChatPanel(chat: chat, scope: DriveChatLogic.scope, compact: false)
                        .accessibilityIdentifier("drive-chat-panel")
                }
            }
        }
        // Keep the panel container bound to the window's proposed width so `onGeometryChange` always
        // measures actual available space rather than an overflowing child sum, allowing right-hand
        // docked columns to auto-fold immediately when shrinking from fullscreen.
        .frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .overlay(alignment: .trailing) {
            // Shared narrow-window floating overlay shell (`MacFloatingPanelSurface`).
            if overlayFilePreview, let file = openFilePreview, let layout = filePreviewLayout {
                MacRightSidebarOverlay(width: max(0, CGFloat(layout.width)), radius: panelRadius,
                                       onDismiss: { model.closeMacFilePreview() }) {
                    FilePreviewPanel(
                        file: file,
                        back: filePreviewBack,
                        expanded: false,
                        onExpandedChange: { model.macFilePreviewExpanded = $0 },
                        onClose: filePreviewOnClose
                    )
                }
            } else if openFilePreview == nil, overlayTask {
                // A task over a page (`?task=`) floats as the web's `.project-task-panel` does: the full panel at the
                // window's right, `clamp(460px, 52vw, 780px)` wide, over the page and its list alike, and over the
                // project column too (owner ruling 2026-12-04 H, J).
                let hereSessionID = activeConversation ? model.selectedAgentSessionID : nil
                MacRightSidebarOverlay(width: taskPanelWidth, radius: panelRadius,
                                       onDismiss: { model.closeTaskOverPageFromUser(inSessionID: hereSessionID) }) {
                    TaskOverPagePanel()
                }
            } else if let id = overlaySettingsID {
                let overlayWidth = CGFloat(MacRightSidebarLayout.overlayWidth(
                    desired: Double(sessionSettingsWidthBinding.wrappedValue),
                    minWidth: 240,
                    availableWidth: Double(settingsMeasured)))
                MacRightSidebarOverlay(width: overlayWidth, radius: panelRadius,
                                       onDismiss: { model.closeMacSessionSettings() }) {
                    SessionSettingsColumn(sessionID: id)
                }
            } else if openFilePreview == nil, let address = overlayProjectAddress {
                let measuredWidth = overlayDetailWidth ?? CGFloat(model.macProjectColumnLastDetailWidth ?? 0)
                let overlayWidth = CGFloat(MacRightSidebarLayout.overlayWidth(
                    desired: Double(projectColWidthBinding.wrappedValue),
                    minWidth: 240,
                    availableWidth: Double(measuredWidth)))
                MacRightSidebarOverlay(width: overlayWidth, radius: panelRadius,
                                       onDismiss: { model.setMacProjectColumnFolded(true) }) {
                    SessionProjectPage(address: address, rowNavigation: .selection,
                                       onClose: { model.setMacProjectColumnFolded(true) })
                }
            } else if let open = wikiChatOpen, wikiChatPlacement == .overlay {
                let overlayWidth = CGFloat(MacRightSidebarLayout.overlayWidth(
                    desired: Double(wikiChatWidthBinding.wrappedValue),
                    minWidth: WikiChatLogic.Column.min,
                    availableWidth: Double(overlayContainerWidth ?? 0)))
                MacRightSidebarOverlay(width: overlayWidth, radius: panelRadius,
                                       onDismiss: { open.chat.closeByOwner() }) {
                    WikiChatPanel(chat: open.chat, scope: open.space.id, compact: false)
                }
            } else if let chat = scheduledChatOpen, scheduledChatPlacement == .overlay {
                let overlayWidth = CGFloat(MacRightSidebarLayout.overlayWidth(
                    desired: Double(scheduledChatWidthBinding.wrappedValue),
                    minWidth: 320,
                    availableWidth: Double(overlayContainerWidth ?? 0)))
                MacRightSidebarOverlay(width: overlayWidth, radius: panelRadius,
                                       onDismiss: { chat.closeByOwner() }) {
                    WikiChatPanel(chat: chat, scope: ScheduledChatLogic.scope, compact: false)
                        .accessibilityIdentifier("scheduled-chat-panel")
                }
            } else if let chat = driveChatOpen, driveChatPlacement == .overlay {
                let overlayWidth = CGFloat(MacRightSidebarLayout.overlayWidth(
                    desired: Double(driveChatWidthBinding.wrappedValue),
                    minWidth: WikiChatLogic.Column.min,
                    availableWidth: Double(overlayContainerWidth ?? 0)))
                MacRightSidebarOverlay(width: overlayWidth, radius: panelRadius,
                                       onDismiss: { chat.closeByOwner() }) {
                    WikiChatPanel(chat: chat, scope: DriveChatLogic.scope, compact: false)
                        .accessibilityIdentifier("drive-chat-panel")
                }
            }
        }
        // A row picked while the chat holds the one right-hand column closes the chat, and the row's column comes back.
        .onChange(of: model.scheduled?.rowPicks) { _, _ in
            if section == .scheduled, let chat = model.scheduledChat, chat.presented { chat.closeByOwner() }
        }
        .onGeometryChange(for: CGFloat.self) { proxy in
            section == .scheduled ? proxy.size.width : -1
        } action: { panelWidth in
            if panelWidth >= 0 { schedulePanelWidth.value = panelWidth }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width.rounded() } action: { panelWidth = $0 }
        .onGeometryChange(for: CGFloat.self) { proxy in
            section == .agents
                ? max(0, proxy.size.width - (pageOnly ? 0 : width) - leadingInset - panelInset)
                : -1
        } action: { detailWidth in
            guard section == .agents, detailWidth >= 0 else { return }
            if sidebarAnimating {
                pendingDetailWidth = detailWidth
                return
            }
            applyDetailWidth(detailWidth)
        }
        .onGeometryChange(for: CGFloat?.self) { proxy in
            section == .agents ? proxy.frame(in: .global).maxX.rounded() : nil
        } action: { windowWidth in
            if let windowWidth, projectColWindowWidth != windowWidth { projectColWindowWidth = windowWidth }
        }
        .onGeometryChange(for: CGFloat?.self) { proxy in
            hasRightSidebarOverlay ? proxy.size.width.rounded() : nil
        } action: { next in
            if overlayContainerWidth != next { overlayContainerWidth = next }
        }
        .onExitCommand {
            if openFilePreview != nil {
                model.closeMacFilePreview()
            } else if settingsID != nil {
                model.closeMacSessionSettings()
            } else if showsProjectColumnHost, !dockedTask, !overlayTask, model.macProjectColumnAddress != nil {
                model.setMacProjectColumnFolded(true)
            }
        }
        .onChange(of: model.selectedAgentSessionID) { _, _ in model.closeMacFilePreview() }
        .onChange(of: model.selectedProjectID) { _, _ in model.closeMacFilePreview() }
        .onChange(of: model.selectedSection) { _, _ in model.closeMacFilePreview() }
        .onChange(of: model.composingAgentSession) { _, composing in if composing { model.closeMacFilePreview() } }
        .onChange(of: model.guestSessionID) { _, _ in model.closeMacFilePreview() }
        .onChange(of: model.macSessionSettingsID != nil) { _, open in
            // The column's dock-or-float choice reads the measured width, which only a floating column keeps.
            if open, let last = model.macProjectColumnLastDetailWidth, last > 0 {
                if overlayDetailWidth != CGFloat(last) { overlayDetailWidth = CGFloat(last) }
            }
        }
        .onChange(of: model.macFilePreview?.key) { _, key in
            if key != nil, let last = model.macProjectColumnLastDetailWidth, last > 0 {
                let measured = CGFloat(last)
                if overlayDetailWidth != measured { overlayDetailWidth = measured }
            } else if key == nil && !model.macProjectColumnOverlay && overlayDetailWidth != nil {
                overlayDetailWidth = nil
            }
        }
        .padding(.top, MacChromeLayout.windowBarTop)
        .padding(.leading, leadingInset)
        .padding(.trailing, panelInset)
        .padding(.bottom, panelInset)
        .ignoresSafeArea(.container, edges: .top)
        .background(OrbitTokens.Palette.canvas.ignoresSafeArea())
        .orbitDetailTopChrome()
        // The web's rule (owner ruling 2026-12-04 G): docked beside the conversation from a 1640-wide window, at 420.
        .onGeometryChange(for: TaskSidebarGeometry.self) { proxy in
            let available = Double(proxy.size.width - (pageOnly ? 0 : width) - leadingInset - panelInset)
            let autoWidth = TaskRunSidebarLayout.macWebColumnWidth(windowWidth: Double(proxy.frame(in: .global).maxX))
            let maxDrag = MacRightSidebarLayout.taskDragRange(availableDetailWidth: available).upperBound.rounded()
            return TaskSidebarGeometry(autoWidth: autoWidth, maxDragWidth: maxDrag)
        } action: { next in
            if sidebarAnimating {
                pendingTaskGeometry = next
                return
            }
            applyTaskGeometry(next)
        }
        .onGeometryChange(for: ChatSectionGeometry.self) { proxy in
            switch section {
            case .wiki, .scheduled, .drive:
                let available = max(0, Double(proxy.size.width - leadingInset - panelInset)).rounded()
                return ChatSectionGeometry(windowWidth: proxy.frame(in: .global).maxX.rounded(),
                                           availableWidth: available)
            default:
                return ChatSectionGeometry(windowWidth: -1, availableWidth: -1)
            }
        } action: { geometry in
            guard geometry.windowWidth >= 0 else { return }
            if chatAvailableWidth != geometry.availableWidth {
                chatAvailableWidth = geometry.availableWidth
            }
            switch section {
            case .wiki:
                if let chat = model.wikiChat, chat.windowWidth != geometry.windowWidth {
                    chat.windowWidth = geometry.windowWidth
                }
            case .scheduled:
                if let chat = model.scheduledChat, chat.windowWidth != geometry.windowWidth {
                    chat.windowWidth = geometry.windowWidth
                }
            case .drive:
                if let chat = model.driveChat, chat.windowWidth != geometry.windowWidth {
                    chat.windowWidth = geometry.windowWidth
                }
            default:
                break
            }
        }
        .onChange(of: sidebarAnimating) { _, animating in
            guard !animating else { return }
            if let detailWidth = pendingDetailWidth {
                pendingDetailWidth = nil
                if section == .agents { applyDetailWidth(detailWidth) }
            }
            if let next = pendingTaskGeometry {
                pendingTaskGeometry = nil
                applyTaskGeometry(next)
            }
        }
    }

    private func applyDetailWidth(_ detailWidth: CGFloat) {
        model.updateMacProjectColumnLayout(detailWidth: Double(detailWidth),
                                           columnWidth: Double(projectColWidthBinding.wrappedValue))
        if model.macProjectColumnOverlay || model.macFilePreview != nil || model.macSessionSettingsID != nil {
            if overlayDetailWidth != detailWidth { overlayDetailWidth = detailWidth }
        } else if overlayDetailWidth != nil {
            overlayDetailWidth = nil
        }
    }

    private func applyTaskGeometry(_ geometry: TaskSidebarGeometry) {
        if dockedSidebarWidth != geometry.autoWidth {
            dockedSidebarWidth = geometry.autoWidth
        }
        if taskMaxDockedWidth != geometry.maxDragWidth {
            taskMaxDockedWidth = geometry.maxDragWidth
        }
        let roomy = geometry.autoWidth != nil
        if taskSidebarRoomy != roomy {
            taskSidebarRoomy = roomy
        }
    }

    /// Whether the section has something selected to show beside its list — what its detail view would otherwise
    /// draw a "Select a …" placeholder for. A workspace's session list always keeps its detail pane beside it so
    /// `AgentConsoleDetail` renders the new-session draft when no session is selected, matching web. The Wiki's
    /// page, Drive's Trash/Storage summary, and a machine's page stand beside their lists; Drive's
    /// main file list uses the unified right sidebar for File Details and Drive Chat. Settings and Skills have no detail.
    private var showsDetail: Bool {
        if settingsNav != nil { return false }
        switch section {
        case .agents:
            let hasWorkspace = model.consoleRegistry != nil
                && (model.folderColumn?.agentID ?? model.selectedAgentID)
                    .flatMap { model.agents?.agent($0) } != nil
            return model.guestSessionID != nil || model.machineDraftRunnerID != nil
                || model.composingAgentSession || model.selectedAgentSessionID != nil
                || model.macProjectColumnAddress != nil || hasWorkspace
        case .projects:
            return model.selectedProjectID != nil
                || (model.nav.taskDetailOnTop != nil && model.nav.projectBeneathTask != nil)
        case .tasks:
            return model.selectedTaskID != nil
        case .scheduled:
            guard let scheduled = model.scheduled else { return false }
            return scheduled.changeDraft != nil || scheduled.inspectedID != nil || scheduled.draftPanel != nil
        case .drive:
            return model.drive.map { $0.place != .drive } ?? false
        case .settings, .skills:
            return false
        case .wiki, .runners:
            return true
        }
    }

    /// The list's width beside a detail. Drive's list is Finder's, four columns wide (03-mac ①). (Scheduled's timeline
    /// takes whatever its docked right-hand column leaves.)
    private static func listWidth(_ section: AppSection) -> (min: CGFloat, ideal: CGFloat, max: CGFloat) {
        switch section {
        // 600 at 1100 leaves the chat column the width it had beside the old 320 sidebar without squeezing the 280 one.
        case .drive: return (480, 600, 1000)
        // Matches web `WIKI_DIRECTORY_WIDTH` ({ initial: 248, min: 200, max: 480 }).
        case .wiki: return (200, 248, 480)
        default: return (240, 320, 480)
        }
    }
}

/// A width measured for a later read, held by reference so writing it re-runs no view body.
final class WidthBox {
    var value: CGFloat = 0
}

/// A page's own title at the top of its panel, where the web heads its pages (Shared foundation: Title bar and
/// toolbar): the window keeps no title. A workspace's session list is headed by the workspace's name at 17 with its
/// machine's online dot; a list page by its name at 20 semibold. Pages that head themselves (Scheduled's timeline,
/// the Wiki, a machine's page) get none.
private struct MacPageHeader: View {
    @Environment(AppModel.self) private var model
    let section: AppSection

    var body: some View {
        if let title {
            HStack(spacing: OrbitTextScale.points(8)) {
                if let online {
                    Circle()
                        .fill(online ? OrbitTokens.Palette.successSolid : OrbitTokens.Palette.text4)
                        .frame(width: OrbitTextScale.points(8), height: OrbitTextScale.points(8))
                }
                Text(title)
                    .font(section == .agents ? .orbitHeader : .orbitPageTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.trailing, OrbitTokens.Space.paneGutter)
            // On the window bar above the list's card (project "macOS one window bar", layout A): the list is the
            // leftmost column, so the row clears the traffic lights and the sidebar toggle where they share the bar.
            .macWindowBarHead(leading: OrbitTokens.Space.paneGutter, leftmost: true)
            .accessibilityAddTraits(.isHeader)
        }
    }

    private var title: String? {
        switch section {
        case .agents:
            // A workspace's list and its folders' pages head themselves (`AgentPanes.macListHeader`),
            // and a project's sessions page stands in the right-hand column with its own header.
            return nil
        // The projects index and the task table head themselves (`MacProjectsPage`, `MacTasksTable`).
        case .projects: return nil
        // The table heads itself, with a task open beside it too; under a task opened over another page, the narrow list.
        case .tasks: return model.taskOverPageID == nil ? nil : model.tasks?.scopeTitle
        case .settings: return AppSection.settings.title
        // The files' page heads itself, with the web's buttons (`DriveListColumn.header`); Trash and Storage keep this one.
        case .drive:
            guard let drive = model.drive, drive.place != .drive else { return nil }
            return drive.folderTitle
        case .skills: return AppSection.skills.title
        case .scheduled, .wiki, .runners: return nil
        }
    }

    /// A workspace's machine is online (green) or not (grey); nil on every other page.
    private var online: Bool? {
        guard section == .agents, let id = model.selectedAgentID, let agents = model.agents,
              let agent = agents.agent(id) else { return nil }
        return !agents.runnerIsOffline(agent.runnerId)
    }
}

/// The line between a page's list and its detail (or a conversation and a trailing column): 1pt
/// `--border-subtle`, dragged to resize the adjacent column.
struct ListColumnDivider: View {
    @Binding var width: CGFloat
    let range: ClosedRange<CGFloat>
    var invertDrag: Bool = false
    @State private var dragStart: CGFloat?
    @State private var hovering = false

    var body: some View {
        Rectangle()
            .fill(OrbitTokens.Palette.borderSubtle)
            .frame(width: 1)
            .overlay {
                Rectangle()
                    .fill((hovering || dragStart != nil) ? OrbitTokens.Palette.brand.opacity(0.12) : Color.clear)
                    .frame(width: OrbitTextScale.points(6))
                    .contentShape(Rectangle())
                    .onHover { inside in
                        hovering = inside
                        if inside { NSCursor.resizeLeftRight.push() } else { NSCursor.pop() }
                    }
                    .gesture(
                        DragGesture(minimumDistance: 1, coordinateSpace: .global)
                            .onChanged { value in
                                let start = dragStart ?? width
                                if dragStart == nil { dragStart = width }
                                let delta = invertDrag ? -value.translation.width : value.translation.width
                                width = min(max(start + delta, range.lowerBound), range.upperBound)
                            }
                            .onEnded { _ in dragStart = nil }
                    )
            }
            .accessibilityHidden(true)
    }
}
#endif

/// The signed-in account's avatar: its profile photo once the app has it (`AppModel.avatarImage`),
/// else the name's first letter. The sidebar's footer draws it at row size; Settings draws it large.
struct AccountAvatar: View {
    @Environment(AppModel.self) private var model
    let name: String?
    var diameter: CGFloat = 32
    var font: Font = .orbitGlyph.weight(.semibold)

    var body: some View {
        if let photo = model.avatarImage {
            AvatarPhoto(image: photo, diameter: diameter)
        } else {
            AvatarMonogram(name: name, diameter: diameter, font: font)
        }
    }
}

/// A photo cut to an avatar's circle.
struct AvatarPhoto: View {
    let image: PlatformImage
    var diameter: CGFloat = 32

    var body: some View {
        Image(platformImage: image)
            .resizable()
            .scaledToFill()
            .frame(width: diameter, height: diameter)
            .clipShape(Circle())
    }
}

/// Circular initials avatar — the first letter of the name/email, like the web's `Avatar`, drawn
/// wherever there is no photo to draw (`AccountAvatar`).
struct AvatarMonogram: View {
    let name: String?
    var diameter: CGFloat = 32
    var font: Font = .orbitGlyph.weight(.semibold)

    private var initial: String {
        let trimmed = (name ?? "").trimmingCharacters(in: .whitespaces)
        return trimmed.isEmpty ? "?" : String(trimmed.first!).uppercased()
    }

    var body: some View {
        Circle()
            .fill(Color.accentColor)
            .frame(width: diameter, height: diameter)
            .overlay(
                Text(initial)
                    .font(font)
                    .foregroundStyle(.white)
            )
    }
}

/// Middle column: the selected section's list.
struct SectionContent: View {
    @Environment(AppModel.self) private var model
    let section: AppSection

    var body: some View {
        switch section {
        case .projects:
            ProjectsListView()
        case .tasks:
            TasksListView()
        case .wiki:
            WikiContentsColumn()
        case .drive:
            #if os(macOS)
            DriveContentColumn()
            #else
            // With its chat docked the iPad's Drive is the middle column (`MainView`), the chat the detail.
            DriveStack()
            #endif
        case .scheduled:
            // The phone's drawer and the iPad's sidebar open the phone's page; the Mac's source list opens the web
            // board's timeline, its panel in the detail column and its chat in the unified right sidebar.
            #if os(iOS)
            ScheduledPage()
            #else
            ScheduledMacPage().scheduledChatColumn()
            #endif
        case .agents:
            AgentContentColumn()
        case .skills:
            SkillsView()
        case .runners:
            RunnersListView()
        case .settings:
            // Never rendered in SectionContent: iOS presents Settings as a sheet (`AppModel.settingsPresented`),
            // and macOS switches the main panel to `SettingsMacContent`.
            EmptyView()
        }
    }
}

/// Right column: detail for the selection. Each section shows its own detail; single-pane
/// sections fall through to a neutral placeholder.
struct SectionDetail: View {
    #if os(iOS)
    @Environment(AppModel.self) private var model
    #endif
    @Environment(\.l10n) private var l10n
    let section: AppSection

    /// "Browse settings in the list."
    private var browse: String {
        let name = section.title(l10n: l10n)
        return l10n.t(OrbitL10n.Macos.sidebarRailBrowse, ["section": .text(name.lowercased())])
    }

    var body: some View {
        switch section {
        case .projects:
            ProjectDetailPane()
        case .tasks:
            TaskDetailView()
        case .wiki:
            WikiDetailPane().wikiChatHost()   // the chat's third column beside the page (wiki-chat design §9)
        case .drive:
            // The Drive chat's third column on a Mac, open by default (board drive-chat 02 ① ②); a Mac's files page
            // has no column but the chat.
            #if os(macOS)
            DriveChatColumn()
            #else
            // The iPad's Drive: the chat's column while it is docked, else the drive itself, the whole width.
            if DriveChatDock.docked(model) {
                DriveChatDockedColumn()
            } else {
                DriveStack()
            }
            #endif
        case .scheduled:
            #if os(iOS)
            // The detail is the page's own bottom panel; the chat, while open, is this column (board scheduled-chat
            // 01 part 4: the iPad's third column).
            ScheduledChatDetail()
            #else
            // The right-hand panel shows a row's detail or a draft; the chat stands in MacPagePanel's unified right sidebar.
            ScheduledMacDetail()
                .frame(minWidth: CGFloat(ScheduledChatLogic.inspectorMin))
            #endif
        case .agents:
            AgentConsoleDetail()
        case .runners:
            RunnerDetailView()
        case .settings:
            #if os(iOS)
            // A sheet on iOS, never the section — see `SectionContent`.
            EmptyView()
            #else
            // macOS leaves this pane a placeholder on purpose: ⌘, opens the real Settings window,
            // and the middle column here is the whole form already.
            ContentUnavailableView(section.title(l10n: l10n), systemImage: section.systemImage,
                                   description: Text(browse))
            #endif
        case .skills:
            // Still single-pane: Skills is a browse-only list with nothing to select into.
            ContentUnavailableView(section.title(l10n: l10n), systemImage: section.systemImage,
                                   description: Text(browse))
        }
    }
}

struct ComingSoon: View {
    let section: AppSection
    let note: String
    var body: some View {
        ContentUnavailableView(section.title, systemImage: section.systemImage, description: Text(note))
            .navigationTitle(section.title)
    }
}

/// A task opened over the page it was pressed on — the wide shells' answer to a task link in a
/// conversation, a wiki page or a watch card (owner decision 2026-11-12). It is the very same
/// `TaskDetailPage` the Tasks section draws, laid over the detail column: the sidebar and the
/// session list keep the conversation's place, and the page under it stays mounted, so Close puts
/// the reader back exactly where they were.
struct TaskOverPagePanel: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    /// Docked as a right sidebar beside a conversation (`docs/task-run-sidebar-design.md`).
    var docked = false
    /// The conversation beside which this task is docked, if any.
    var hereSessionID: String? = nil

    var body: some View {
        if let taskID = model.taskOverPageID {
            if docked {
                TaskDetailPage(taskID: taskID, overPage: true, docked: true, hereSessionID: hereSessionID) {
                    model.closeTaskOverPageFromUser(inSessionID: hereSessionID)
                }
            } else {
                #if os(iOS)
                // The task page's own actions (⋯, Share, Delete) are toolbar items, so the phone's
                // panel gives them the bar they live in, with Close beside them.
                NavigationStack {
                    TaskDetailPage(taskID: taskID, overPage: true)
                        .toolbar {
                            ToolbarItem(placement: .cancellationAction) { closeButton }
                        }
                }
                .background(.background)
                #else
                // On the Mac the page draws the web panel's own top bar — the project, its presses, ⋮ and ✕ — as the
                // Tasks page's panel does (owner ruling 2026-12-04 H); `MacPagePanel` floats it as the web's card.
                TaskDetailPage(taskID: taskID, overPage: true)
                #endif
            }
        }
    }

    private var closeButton: some View {
        Button { model.closeTaskOverPage() } label: {
            Label(l10n.t(OrbitL10n.Common.close), systemImage: "xmark")
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
        .keyboardShortcut(.cancelAction)
    }
}

#if os(iOS)
private struct IPadTaskSidebarWidthKey: EnvironmentKey {
    static let defaultValue: CGFloat? = nil
}

extension EnvironmentValues {
    /// Width of the docked Task right sidebar beside an iPad conversation, or `nil` when not docked.
    var iPadTaskSidebarWidth: CGFloat? {
        get { self[IPadTaskSidebarWidthKey.self] }
        set { self[IPadTaskSidebarWidthKey.self] = newValue }
    }
}
#endif

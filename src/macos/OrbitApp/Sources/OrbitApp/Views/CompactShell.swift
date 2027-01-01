#if os(iOS)
import SwiftUI
import UIKit
import OrbitKit

/// iPhone (compact width) navigation shell. Instead of a bottom tab bar, the sections live behind a
/// **left drawer** (mirroring the web AppShell's left sidebar), opened two ways:
///   • the leading hamburger in each section's root nav bar (discoverable), and
///   • an edge-swipe from the left (fast + one-handed), enabled only at a section's root so it never
///     fights the system back-swipe on a pushed page.
/// The drawer pushes the content to the right as a large-radius card casting a soft shadow onto the
/// drawer (ChatGPT-style: the content stays fully bright and the depth comes from the shadow alone,
/// with the drawer surface one level below the card's); tapping the exposed content or swiping left
/// closes it. The current section is highlighted.
///
/// Under the hood the drawer just drives `selectedSection`, and `CompactSections` renders that one
/// section's `NavigationStack` — each section keeps its own, so switching between them does not cost
/// either one its depth. The rows here carry their own destinations and push them by hand — a
/// `Button` calling `AppModel.push`, since a `NavigationLink(value:)` would draw the platform's
/// disclosure indicator (see `AppModel.push`). The iPad seats this same drawer as its split view's
/// first column (`MainView`) and macOS keeps a `List(selection:)` source list; both pair it with a
/// detail bound to a projection of that same stack.
struct CompactShell: View {
    @Environment(AppModel.self) private var model

    @State private var drawerOpen = false
    /// Live horizontal drag delta while a drawer gesture is in flight (0 when idle).
    @State private var dragX: CGFloat = 0

    var body: some View {
        // Read the navigation facts directly in `body`, outside `GeometryReader`'s escaping
        // closure, so `CompactShell` itself registers an `@Observable` dependency on `model.nav`.
        // Reading them only inside the closure left `CompactShell.body` un-invalidated when the
        // stack pushed a page (such as a chat console), which could leave the 18pt left-edge
        // drawer strip mounted over the console and stealing the system back-swipe.
        let atDestinationRoot = model.atDestinationRoot
        let focusedConsoleSessionID = model.focusedConsoleSessionID
        GeometryReader { geo in
            let w = geo.size.width
            let dw = drawerWidth(w)
            let x = contentOffset(width: w)
            // How far open, 0…1 — drives the shadow's strength and the card's corner radius so they
            // grow in with the peek.
            let progress = dw > 0 ? x / dw : 0
            // Leading-edge corner radius: 0 when closed (the mask is then a plain full-screen rect, so
            // the normal layout is untouched) → ~36 fully open — the large ChatGPT-style radius that
            // makes the content read as a card lifted off the drawer rather than a nicked screen edge.
            let corner = 36 * progress

            ZStack(alignment: .leading) {
                // A consistent app-background base under the fixed sidebar and the sliding card, so the
                // reveal reads in light and dark rather than exposing the raw window behind the shell.
                // Matches the drawer surface so the card reads as floating above one continuous layer.
                drawerSurface
                    .ignoresSafeArea()

                // Fixed sidebar pinned to the leading edge. It stays put while the content card slides
                // right to *reveal* it (ChatGPT-style), rather than sliding in alongside the content — so
                // no `.offset` here. The leading-aligned ZStack seats it at [0, dw]; the content on top
                // covers it when closed and uncovers it left-to-right as `x` grows.
                // `live` gates the drawer's animated cues (session spinners, running-list progress
                // views). The drawer is never unmounted — it sits at the leading edge with the content
                // card covering it — so those animations otherwise kept redrawing at the display rate
                // while fully occluded, one per running session, for a rail nobody could see.
                NavigationDrawer(close: closeDrawer, live: progress > 0)
                    .frame(width: dw)

                // The soft shadow the sliding content casts onto the drawer — the ChatGPT sense of the
                // content floating *above* the drawer, which is what reads as depth (with no dimming on
                // the content anymore this shadow carries the depth alone). It's cast by an opaque
                // stand-in shaped exactly like the card (same full-screen rect, same continuous corners,
                // same offset) sitting just beneath the content: a straight-edged gradient band was tried
                // first, but the card's rounded corners let the band's densest part show through as flat
                // dark patches in the corner cutouts, where a real shadow hugs the arc — `.shadow` on a
                // matching shape gets the corners right by construction. The stand-in is fully covered by
                // the content above, contains no live views (so console streaming never re-renders it),
                // and its top/bottom shadow falls off-screen (the shape's edges sit on the screen edges),
                // so nothing haloes into the safe areas. Opacity rides `progress` so the shadow fades and
                // slides in lockstep with the content instead of popping in on open; non-interactive so
                // drawer taps still land.
                RoundedRectangle(cornerRadius: corner, style: .continuous)
                    .fill(Color(uiColor: .systemBackground))
                    .ignoresSafeArea()
                    .shadow(color: .black.opacity(0.45 * progress), radius: 26, x: 0, y: 0)
                    .offset(x: x)
                    .allowsHitTesting(false)

                // Section content — pushed right, kept fully bright (ChatGPT-style: the card stays
                // white and the depth comes from the shadow, not a dim), with an invisible tap/swipe-
                // to-close layer over the peek. The layer is an overlay *inside* the offset (offset is
                // the outermost modifier) so it travels with the content and covers only the visible
                // peek at [x, x+w]. Applying the overlay after `.offset` would size it to the un-offset
                // full-screen frame — painting over the drawer and stealing its taps, so drawer rows
                // couldn't switch sections.
                CompactSections(openDrawer: openDrawer)
                    // An opaque backing *inside* the sliding content so its translucent bars — the
                    // transcript is a `.scrollContentBackground(.hidden)` (see-through) list, with `.bar`
                    // material on the status line / worktree bar / composer — sample a surface that
                    // travels with them. Without it those bars, finding nothing opaque in their own
                    // subtree, sample straight through to the *stationary* window (drawer/base); as the
                    // card slides, that backdrop shifts under them every frame and the blur re-rasterizes
                    // — the residual top/bottom-strip flicker left after the `.mask` was removed. The
                    // outer shadow proxy is opaque but a *sibling*, out of the bars' sampling subtree, so
                    // it can't play this role. `systemBackground` matches what the transcript showed
                    // through before, so the resting look is unchanged. (Only the console's transcript is
                    // a see-through list — every other section's list is opaque and covers this backing,
                    // so they're visually untouched.)
                    .background {
                        Color(uiColor: .systemBackground).ignoresSafeArea()
                    }
                    // Put the navigation bar's own leading margin back while the card is away from
                    // the window's leading edge — see `NavBarLeadingMargin` for why it is missing.
                    // Only while the drawer is open: at the origin the bar already has it.
                    .background { if drawerOpen { NavBarLeadingMargin() } }
                    // No scroll indicators on the content while it is pushed off the leading edge.
                    // Pushed right, the card runs `x` past the window's trailing edge, and UIKit
                    // counts that overhang as trailing safe area, so a list that lays out while the
                    // drawer is open puts its indicator `x` points in from its own trailing edge. A
                    // list does not lay out again just because the card slid back, so that indicator
                    // stayed put after the drawer closed, a third of the way across the page (the
                    // reporter's iPhone, at about 110pt of 440). With indicators hidden while the
                    // card is off the edge, none is drawn there; the next scroll after the drawer
                    // closes places one from the list's current insets. Lists that hide their own
                    // indicators keep them hidden: the innermost `.scrollIndicators` wins.
                    .scrollIndicators(x > 0 ? .hidden : .automatic)
                    .overlay {
                        if x > 0 {
                            Color.clear
                                .ignoresSafeArea()
                                .contentShape(Rectangle())
                                .onTapGesture(perform: closeDrawer)
                                .gesture(closeDrag(width: w))
                        }
                    }
                    // Round the content's leading corners into a floating card as it slides open —
                    // *without* masking the live content. A `.mask`/`.clipShape` composites the whole
                    // section — including its translucent `UIVisualEffectView` nav bar — into an offscreen
                    // buffer every frame; re-rasterizing that blur as the drawer slides behind it is what
                    // made the drag (closing especially) flicker. Instead the content rides a plain
                    // `.offset` and we lay an opaque cutout over only the corner slivers, in the drawer
                    // surface color, so the square corners *read* as rounded against the revealed drawer
                    // while the content layer is never rasterized. Full-screen + `.ignoresSafeArea` so only
                    // the screen-edge corners are shaped (matching the shadow proxy), leaving the console's
                    // own safe-area insets untouched. At `corner == 0` the cutout is empty: a closed no-op.
                    .overlay {
                        ZStack {
                            CornerCutout(radius: corner)
                                .fill(drawerSurface, style: FillStyle(eoFill: true))
                            // The flat cutout above also paints over the arc-hugging shadow the
                            // proxy put in these slivers (content covers the proxy, cutout covers
                            // the content), leaving pale unshadowed notches at the card's leading
                            // corners while the straight edge next to them keeps its shadow band.
                            // Re-cast the proxy's exact shadow here, masked to the slivers, so the
                            // band wraps the arc again — still shape-only work, so the live content
                            // is never rasterized.
                            RoundedRectangle(cornerRadius: corner, style: .continuous)
                                .fill(.black)
                                .shadow(color: .black.opacity(0.45 * progress), radius: 26, x: 0, y: 0)
                                .mask {
                                    CornerCutout(radius: corner)
                                        .fill(style: FillStyle(eoFill: true))
                                }
                        }
                        .ignoresSafeArea()
                        .allowsHitTesting(false)
                    }
                    .offset(x: x)

                // Left-edge open strip — present on a drawer destination's own page: a section's
                // root, or a project's sessions page put up as the project's own (not one a list row
                // pushed), which turns off the system back-swipe below, freeing this edge. A page
                // pushed over either keeps the edge for the system back-swipe.
                if !drawerOpen && model.atDestinationRoot {
                    Color.clear
                        .frame(width: 18)
                        .frame(maxHeight: .infinity)
                        .contentShape(Rectangle())
                        .gesture(openDrag(width: w))
                }
            }
        }
        .task { model.startPolling() }
        // Stream lifecycle: start exactly the focused session's SSE and stop any other, from this
        // always-present shell so it never depends on a console view unmounting (see syncConsoleFocus).
        .onChange(of: focusedConsoleSessionID, initial: true) { _, _ in model.syncConsoleFocus() }
        .onChange(of: atDestinationRoot) { _, isRoot in
            // Leaving a destination root (e.g., a route, notification or toast pushing a console
            // while the drawer is open or mid-drag) dismisses the drawer and cancels any live drag.
            if !isRoot {
                dragX = 0
                if drawerOpen { closeDrawer() }
            }
        }
        .toastHost()
    }

    // MARK: Drawer geometry & gestures

    /// ChatGPT-style peek: the drawer takes ~3/4 of the width, leaving a generous content peek.
    private func drawerWidth(_ w: CGFloat) -> CGFloat { min(324, w * 0.76) }

    /// How far the content is pushed right, clamped to `[0, drawerWidth]` and blending the resting
    /// state with any live drag.
    private func contentOffset(width w: CGFloat) -> CGFloat {
        let base: CGFloat = drawerOpen ? drawerWidth(w) : 0
        return min(max(base + dragX, 0), drawerWidth(w))
    }

    private func openDrawer() { withAnimation(.snappy(duration: 0.25)) { drawerOpen = true } }
    private func closeDrawer() { withAnimation(.snappy(duration: 0.25)) { drawerOpen = false } }

    /// Edge-swipe to open (rightward drag from the left strip).
    private func openDrag(width w: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 12)
            .onChanged { g in
                guard !drawerOpen, model.atDestinationRoot else {
                    dragX = 0
                    return
                }
                dragX = min(max(0, g.translation.width), drawerWidth(w))
            }
            .onEnded { g in
                guard !drawerOpen, model.atDestinationRoot else {
                    dragX = 0
                    return
                }
                let open = g.translation.width > drawerWidth(w) * 0.4
                    || g.predictedEndTranslation.width > drawerWidth(w) * 0.5
                withAnimation(.snappy(duration: 0.25)) { drawerOpen = open }
                dragX = 0
            }
    }

    /// Swipe-left to close (leftward drag on the scrim).
    private func closeDrag(width w: CGFloat) -> some Gesture {
        // Measure in the GLOBAL (screen-fixed) space, not the default `.local`. This gesture lives on the
        // content overlay, which is itself `.offset` by the very `dragX` we set here — so a `.local`
        // translation is read in a frame that moves as we drag, feeding the content's own displacement
        // back into each next reading. That feedback makes the offset stutter left/right every frame — the
        // rapid drag flicker. A global frame is pinned to the screen, so `translation` tracks only the
        // finger. (openDrag needs no such fix: it rides the stationary edge strip, not the moving content.)
        DragGesture(minimumDistance: 12, coordinateSpace: .global)
            .onChanged { g in
                guard drawerOpen else { return }
                dragX = max(min(0, g.translation.width), -drawerWidth(w))
            }
            .onEnded { g in
                let close = g.translation.width < -drawerWidth(w) * 0.3
                    || g.predictedEndTranslation.width < -drawerWidth(w) * 0.4
                withAnimation(.snappy(duration: 0.25)) { drawerOpen = !close }
                dragX = 0
            }
    }
}

/// The selected section's navigation stack, switched on `selectedSection`. A hidden-tab-bar `TabView`
/// was tried first (to keep every section's stack alive across switches) but its *programmatic*
/// selection didn't move the pane on device — tapping a drawer row closed the drawer without
/// navigating. Rendering one section at a time via a plain `switch` (like the iPad `MainView`) makes
/// the drawer and deep links switch reliably. The trade is the *view*, not the navigation: switching
/// away tears down the other sections' views, but every stack lives in `NavState`, so each section
/// comes back at the depth you left it.
private struct CompactSections: View {
    @Environment(AppModel.self) private var model
    let openDrawer: () -> Void

    var body: some View {
        @Bindable var model = model
        switch model.selectedSection {
        // TASKS — task list → detail, or the directory of every named list
        //
        // Same shape as Agents below, for the same reason: the path here IS the section's stack, so
        // the row that draws as selected and the page that is showing are one value. The collapsed
        // split it replaced answered "what is pushed?" with a flat selection, which is how a task
        // deleted under the viewer could leave the shell on a spinner under a non-nil selection.
        case .tasks:
            NavigationStack(path: $model.taskStack) {
                TasksListView(rowNavigation: .push)
                    .drawerToggle(open: openDrawer)
                    .refreshable {
                        await model.tasks?.refresh()
                    }
                    // One destination per frame type. The list directory is the second page this
                    // section pushes, and it used to be a boolean destination (`isPresented`) raised
                    // over the list — a navigation mechanism of its own on the same private stack.
                    .navigationDestination(for: NavNode.self) { node in
                        switch node {
                        case .taskDetail(let taskID): TaskDetailPage(taskID: taskID)
                        case .taskListsDirectory:     TaskListsDirectoryPage()
                        // The other sections' pages ride their own stacks, not this one.
                        default:                      EmptyView()
                        }
                    }
            }

        // AGENTS — the agent is picked in the drawer, so the section root is that agent's *sessions*
        // (no intermediate agent-list page); selecting one pushes its console. Backing out of the
        // console lands on the session list, where the left-edge swipe reopens the drawer.
        //
        // The path here IS the section's stack (`NavState` keeps one per section), so every
        // navigation — a row's own value link, the back button, the edge swipe — is a write to the
        // one state that also draws the row and names the streaming session. That is what replaced
        // the collapsed split's flat selection: two navigation mechanisms on one private stack, and
        // the highlight that could outlive the push and leave a row that would not open.
        case .agents:
            NavigationStack(path: $model.nav.path) {
                AgentContentColumn(rowNavigation: .push)
                    .drawerToggle(open: openDrawer)
                    // The list stays mounted under whatever this stack pushes over it — that is what
                    // keeps its rows and scroll position for the pop back — but none of it is on
                    // screen then. Its rows' animated cues (the running spinner, the breathing
                    // terminal) are held back until it is the page showing again: same switch, and
                    // same reasoning, as the drawer's own `live:` above. The pushed pages keep their
                    // own cues — this is set on the list, not on the stack.
                    //
                    // Settings is the other way this list is covered: a sheet over the whole shell,
                    // its own page, with the list still mounted under it (owner, 2026-10-06).
                    .environment(\.liveRowCues, model.sectionAtRoot && !model.settingsPresented)
                    // New session is a page of its own (not a bottom sheet): it leads into the
                    // session rather than back to a list, so a push reads more naturally and flows
                    // straight into the console once the first message is sent. One destination per
                    // frame type — the draft and a console are two frames of the same stack, which is
                    // why creating a session swaps the page you are on rather than pushing a second
                    // mechanism's page over it. (The iPad/macOS shells render the same two values
                    // inline in the detail pane: `AgentConsoleDetail`.)
                    .navigationDestination(for: NavNode.self) { node in
                        // A pushed page is a list too, and it is covered the same way the root one is:
                        // the page a row of it opens — a conversation over a project's or a folder's
                        // sessions — leaves it mounted under the push, and Settings leaves it mounted
                        // under the sheet. Its cues follow the page that is *showing*, which is the top
                        // of the stack, not the page itself (owner, 2026-10-06). The rows read the same
                        // switch the list's do; `AgentsStackPage` is the second place the shell answers.
                        AgentsStackPage(node: node) {
                            switch node {
                            case .compose(let agentID, let folderID):
                                AgentComposePage(agentID: agentID, folderID: folderID)
                            // A machine's own new session page: the page of its Set up row, so it
                            // leads like the session list it stands in for — the drawer's hamburger,
                            // not a back button (board 03).
                            // A shared session's guest view: its Shared with me row's own page, so it
                            // leads like the list it stands in for — the drawer's hamburger, not back.
                            case .guestSession(let sessionID):
                                GuestSessionView(sessionID: sessionID)
                                    .id(sessionID)
                                    .background { SwipeBackGestureToggle(enabled: !model.atDestinationRoot) }
                                    .navigationBarBackButtonHidden()
                                    .drawerToggle(open: openDrawer)
                            case .machineDraft(let runnerID):
                                MachineDraftPage(runnerID: runnerID)
                                    .background { SwipeBackGestureToggle(enabled: !model.atDestinationRoot) }
                                    .navigationBarBackButtonHidden()
                                    .drawerToggle(open: openDrawer)
                            // One folder's page: the sessions filed in it, opened by its row at the top of
                            // a workspace's session list (§3.3). Its own ✎ pushes a draft over it, and
                            // the session that draft creates lands in the folder.
                            case .folder(let address):       SessionFolderPage(address: address)
                            // A project's sessions page a session list's row pushed is a page over that
                            // list: the system back button and back-swipe return to it (owner,
                            // 2026-10-06). Put up as the project's own page — by the drawer's row, the
                            // merge banner or a notification — it leads like the session list it stands
                            // in for: the drawer's hamburger, not a back button.
                            case .sessionProject(let address, asDestination: false): SessionProjectPage(address: address)
                            case .sessionProject(let address, asDestination: true): SessionProjectPage(address: address)
                                .background { SwipeBackGestureToggle(enabled: !model.atDestinationRoot) }
                                .navigationBarBackButtonHidden()
                                .drawerToggle(open: openDrawer)
                            // A coordinator conversation opened directly by the drawer's project
                            // row: leads like a drawer destination with the drawer's hamburger and
                            // edge-swipe, while the bar's project button opens its sessions sheet.
                            case .console(let sessionID, .projectDestination):
                                AgentConsolePage(sessionID: sessionID)
                                    .environment(\.opensPagesOverConsole, true)
                                    .background { SwipeBackGestureToggle(enabled: !model.atDestinationRoot) }
                                    .navigationBarBackButtonHidden()
                                    .drawerToggle(open: openDrawer)
                            // The one place the phone's console is told that what it opens goes on
                            // this stack (`opensPagesOverConsole`): its links, its Watching card, its
                            // Tasks created here card — so the back swipe returns to the conversation
                            // instead of to another section's list. The wide shells never set it.
                            case .console(let sessionID, _):
                                AgentConsolePage(sessionID: sessionID)
                                    .environment(\.opensPagesOverConsole, true)
                            // What a console opens over itself.
                            case .taskDetail(let taskID):       TaskDetailPage(taskID: taskID)
                            case .projectDetail(let projectID, _): ProjectDetailView(projectID: projectID)
                            case .createdTasks(let sessionID):  CreatedTasksPage(sessionID: sessionID)
                            case .wikiEntry(let entryID):       WikiEntryView(entryID: entryID, rowNavigation: .push)
                            // A drive file or folder a reply links, and what its page pushes in turn.
                            case .driveFile, .driveFolder, .driveVersions: DriveDestination(node: node)
                            // The other sections' pages ride their own stacks, not this one.
                            default:                         EmptyView()
                            }
                        }
                    }
            }

        // PROJECTS — the index → one project's page → one of its tasks. The path IS the section's
        // stack, like every section here. A task a project's rows open is pushed over the page on
        // this stack, so the back swipe returns to the project — not opened in Tasks, whose every-task
        // scope is the tasks outside projects. The push keeps the detail store in step
        // (`AppModel.push`), as a console's task page does.
        case .projects:
            NavigationStack(path: $model.nav.path) {
                ProjectsListView(rowNavigation: .push)
                    .drawerToggle(open: openDrawer)
                    .refreshable { await model.projects?.load() }
                    .navigationDestination(for: NavNode.self) { node in
                        switch node {
                        case .projectDetail(let projectID, _):
                            ProjectDetailView(projectID: projectID)
                        case .taskDetail(let taskID):       TaskDetailPage(taskID: taskID)
                        default:                            EmptyView()
                        }
                    }
            }

        // WIKI — the space's home → an entry's page, or Review (the amber banner's destination). The
        // path IS the section's stack, like every section here.
        case .wiki:
            NavigationStack(path: $model.nav.path) {
                WikiHomeView(rowNavigation: .push)
                    .drawerToggle(open: openDrawer)
                    .wikiChatToolbar()
                    .navigationDestination(for: NavNode.self) { node in
                        Group {
                            switch node {
                            case .wikiEntry(let entryID): WikiEntryView(entryID: entryID, rowNavigation: .push)
                            // A task cited by an entry's source or a document's footnote is pushed over
                            // the page that cited it, so the back swipe returns to that page.
                            case .taskDetail(let taskID): TaskDetailPage(taskID: taskID)
                            case .wikiReview:             WikiReviewView()
                            case .wikiActivity:           WikiActivityView()
                            case .wikiSettings:           WikiSettingsView()
                            case .wikiTrash:              WikiTrashView()
                            case .wikiRun(let changesetID): WikiRunView(changesetID: changesetID)
                            case .wikiJob(let jobID):     WikiJobView(jobID: jobID)
                            case .wikiArticle(let topic, let part):
                                WikiArticleScreen(address: WikiArticleAddress(topic: topic, part: part))
                            case .wikiBrowse:             WikiBrowseScreen()
                            case .wikiIndex:              WikiIndexScreen()
                            case .wikiDoc(let slug, let section):
                                WikiDocScreen(address: WikiDocAddress(slug: slug, section: section), rowNavigation: .push)
                            case .wikiPlan(let version):
                                WikiPlanScreen(address: WikiPlanAddress(version: version))
                            case .wikiPlanDoc(let slug, let version):
                                WikiPlanScreen(address: WikiPlanAddress(version: version, doc: slug))
                            case .wikiPlanSection(let slug, let index, let version):
                                WikiPlanScreen(address: WikiPlanAddress(version: version, doc: slug, section: index))
                            default:                      EmptyView()
                            }
                        }
                        .wikiChatToolbar()
                    }
            }
            .wikiChatHost()

        // DOCUMENTS — the drive's top level → a folder, a file's page, its earlier versions, Trash or Storage
        // (docs/mocks/drive, 01-ios). The path is the section's stack, like every section here.
        case .drive:
            NavigationStack(path: $model.nav.path) {
                DriveFolderPage(folderID: nil, name: DriveLogic.title)
                    .drawerToggle(open: openDrawer)
                    .navigationDestination(for: NavNode.self) { node in DriveDestination(node: node) }
            }
            // The Drive chat: the round button on every Drive page but Trash and Storage, and its two-height sheet
            // (board drive-chat 02 ⑤-⑧).
            .driveChatSheetHost()

        // SCHEDULED — the timeline and its pushed row page (a run's session, or the schedule's Not
        // started column). The path IS the section's stack, like every section here, so a pushed
        // session leaves the leading edge to the system back-swipe instead of opening the drawer.
        case .scheduled:
            NavigationStack(path: $model.nav.path) {
                ScheduledPage(pushesColumn: true)
                    .drawerToggle(open: openDrawer)
                    .refreshable { await model.scheduled?.load() }
                    .navigationDestination(for: NavNode.self) { node in
                        switch node {
                        case .scheduleColumn(let column):
                            ScheduleColumnPage(column: column, presents: true)
                        default:
                            EmptyView()
                        }
                    }
            }
            // The chat as a two-height sheet from the toolbar's button (board scheduled-chat 01 part 4 ②).
            .scheduledChatSheetHost()

        // RUNNERS — the Machines & models page → a machine's record → an engine's or its name's page, a
        // pool's page, and a DeepSeek key's. Same single stack as Agents: the rows carry their own destination and push it, so a
        // deep link (`.runner(id)`) and a row tap are one navigation.
        // The section isn't in the drawer rail, so it is only ever entered by that deep link or an
        // engine's way to its fix (`AppModel.openRunnerEngine`) — neither of which is a `List`
        // selection in this shell. Settings › Machines & models is the same page on Settings' own stack.
        case .runners:
            NavigationStack(path: $model.nav.path) {
                // A new account with no machine lands here: the welcome card (docs/mocks/new-user-onboarding).
                NoMachineWelcomeGate { RunnersListView(rowNavigation: .push) }
                    .drawerToggle(open: openDrawer)
                    .refreshable { await model.runners?.load() }
                    .navigationDestination(for: NavNode.self) { node in
                        switch node {
                        case .runnerDetail(let runnerID): RunnerDetailView(runnerID: runnerID).teamMachinePage()
                        case .runnerEngine(let runnerID, let engine): RunnerEnginePage(runnerID: runnerID, engine: engine).teamMachinePage()
                        case .runnerName(let runnerID):   RunnerNamePage(runnerID: runnerID).teamAdminOnly()
                        case .accountPool(let poolID):    AccountPoolSettingsPage(poolID: poolID).teamAdminOnly()
                        case .sharedPool(let poolID):     SharedPoolSettingsPage(poolID: poolID).teamMembersOnly()
                        case .providerDetail(let providerID): ProviderDetailSettingsPage(providerID: providerID).teamAdminOnly()
                        case .settingsPage(.modelRouting): ModelRoutingPage().teamAdminOnly()
                        default:                          EmptyView()
                        }
                    }
            }

        // SKILLS — a single-pane section, a first-class drawer destination.
        case .skills:
            NavigationStack {
                SkillsView()
                    .drawerToggle(open: openDrawer)
                    .refreshable { await model.runners?.load() }
            }

        // SETTINGS — never the section here: the drawer's gear presents Settings as a sheet over
        // whatever is showing (`AppModel.settingsPresented`, `settingsSheet`), with a stack of its own.
        case .settings:
            EmptyView()
        }
    }
}

/// One page of the Agents stack, holding its rows to the switch the list under it reads
/// (`liveRowCues`): a page is showing exactly while it is the top of the stack — a conversation
/// pushed over a project's or a folder's sessions leaves it mounted without a pixel of it on screen,
/// and so does Settings' sheet over the whole shell.
///
/// The read has to happen in a body. A `navigationDestination` builder runs once, when the frame is
/// pushed: an environment value computed there freezes at "I am on top" for as long as the page
/// stays on the stack, and the covered page went on spinning its rows (measured on an iPhone 17 Pro
/// simulator, `sample`, 20s: a project's sessions page with two running rows draws 7 samples in
/// `SpinnerGlyph`'s timeline closure under a conversation, against 0 when it is the page showing and
/// 0 when the cover is another project's page — which SwiftUI replaces rather than layers).
private struct AgentsStackPage<Content: View>: View {
    @Environment(AppModel.self) private var model
    let node: NavNode
    @ViewBuilder let content: Content

    var body: some View {
        content.environment(\.liveRowCues, model.nav.path.last == node && !model.settingsPresented)
    }
}

/// The drawer surface color — one level below the content card so the undimmed white card floats.
/// `secondarySystemBackground` (#F2F2F7) read too gray next to ChatGPT's near-white drawer, so light
/// uses ~#F9F9F9: barely off-white, leaving the card/drawer separation to the edge shadow (exactly
/// how ChatGPT reads). Dark keeps #1C1C1E (secondarySystemBackground's dark value, written literally
/// to avoid resolving a nested dynamic color) so the black card and its shadow stay visible.
private let drawerSurface = Color(uiColor: UIColor { trait in
    trait.userInterfaceStyle == .dark
        ? UIColor(red: 28 / 255, green: 28 / 255, blue: 30 / 255, alpha: 1)
        : UIColor(white: 0.976, alpha: 1)
})

/// A full-screen rectangle with a rounded-rectangle "hole", even-odd filled so only the corner slivers
/// between the square screen edge and the card's rounded corner get painted. Laid opaquely over the
/// (unmasked) sliding content in the drawer-surface color, it fakes the card's rounded leading corners
/// *without* masking the live content — so the console and its translucent nav bar ride a cheap `.offset`
/// and never trigger the offscreen re-rasterization a `.mask` forces (the source of the drag flicker).
/// The interior stays unfilled — even-odd: a ray from an interior point crosses both the outer rect and
/// the inner rounded rect (two crossings, even) — so the content shows through everywhere but the corners.
private struct CornerCutout: Shape {
    var radius: CGFloat
    /// Animate the radius so it grows/shrinks with the open/close offset animation, exactly as the
    /// `RoundedRectangle(cornerRadius:)` did when this was a mask.
    var animatableData: CGFloat {
        get { radius }
        set { radius = newValue }
    }
    func path(in rect: CGRect) -> Path {
        var path = Path(rect)
        path.addPath(Path(roundedRect: rect, cornerRadius: radius, style: .continuous))
        return path
    }
}

/// Gives a navigation bar that is not at the window's leading edge its leading margin back.
///
/// iOS 26 treats such a bar as a *trailing pane's* — the split-view rule — and zeroes
/// `layoutMargins.leading` on it. The large title and the `.navigationBarDrawer` search field ride
/// that margin down with it (16pt → 0 and 16pt → 8pt), while the toolbar buttons do not move at
/// all: their platters are placed at a fixed 16 and `width - 60`. The drawer is exactly that case,
/// since the card it slides right carries the section's bar off the leading edge with it — which is
/// why an open drawer shows the session title flush against the card's edge (measured on an iOS
/// 26.5 simulator, and pixel-for-pixel the same on the device that reported it).
///
/// SwiftUI has no handle on a bar's own margins, so this reaches the bar in the view tree instead.
/// Guarded twice on purpose: only while the drawer is open, and only for a bar whose leading margin
/// has actually collapsed *and* which really is off the leading edge. A later iOS that stops
/// collapsing the margin therefore leaves this a no-op rather than over-correcting it to 32pt.
///
/// One pass is not enough. UIKit zeroes the margin on *every* bar layout, and the card is laid out
/// on every frame of the slide — so a single pass after the settle leaves the title pinned to the
/// card's edge for the whole slide and then snapping back. The margin is therefore re-asserted
/// through the slide and its settle, from two points in the frame: a display link, which on a
/// simulator is enough on its own (traced frame by frame on iOS 26.5), and a run-loop observer on
/// `beforeWaiting`, because on a device it is not (the reporter's iPhone, on a build carrying only
/// the display link, showed the title at 1.0pt mid-slide and 17.0pt once settled — every frame of
/// the slide lost the race, since the display link fires *before* the layout that re-zeroes it and
/// the observer fires after).
private struct NavBarLeadingMargin: UIViewRepresentable {
    /// What the margin is at the window's leading edge, and what the collapsed state is restored
    /// to. iOS 26.5: `layoutMargins.leading` 16 → 0, `UISearchBarTextField` x 16 → 8.
    private static let leading: CGFloat = 16
    /// How long to keep re-asserting after the state flips: the slide is `.snappy(duration: 0.25)`,
    /// and the pass following the settle is the one that has to stick.
    private static let trackingWindow: TimeInterval = 0.6

    func makeUIView(context: Context) -> UIView {
        let view = UIView(frame: .zero)
        view.isUserInteractionEnabled = false
        context.coordinator.view = view
        return view
    }

    func updateUIView(_ view: UIView, context: Context) {
        context.coordinator.track()
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    /// Two tickers, because one lands on the wrong side of the frame's layout on a device: the
    /// display link fires before it (and can win the race, which is what the simulator shows), the
    /// run-loop observer fires at the end of the turn, after it. Both stop themselves once the
    /// slide is over — nothing re-lays the bar out while the drawer is open (the peek's tap closes
    /// it, so the card underneath cannot be scrolled), and anything that does, a rotation,
    /// re-renders and starts a fresh pass.
    final class Coordinator: NSObject {
        weak var view: UIView?
        private var link: CADisplayLink?
        private var observer: CFRunLoopObserver?
        private var deadline = Date.distantPast
        /// The bars the last walk of the window found, held weakly. Walking the whole window — the
        /// session list's hundreds of rows included — on every tick of the slide cost ~220ms of main
        /// thread per open/close, so it is walked once per `track()` and again only when a cached bar
        /// has left the window (or gone); `nil` means not looked up yet.
        private var bars: [Weak]?

        struct Weak { weak var bar: UINavigationBar? }

        func track() {
            deadline = Date().addingTimeInterval(NavBarLeadingMargin.trackingWindow)
            bars = nil
            restore()
            guard link == nil else { return }
            let link = CADisplayLink(target: self, selector: #selector(tick))
            link.add(to: .main, forMode: .common)
            self.link = link
            guard let observer = CFRunLoopObserverCreateWithHandler(
                kCFAllocatorDefault, CFRunLoopActivity.beforeWaiting.rawValue, true, 0,
                { [weak self] _, _ in self?.tick() }
            ) else { return }
            CFRunLoopAddObserver(CFRunLoopGetMain(), observer, .commonModes)
            self.observer = observer
        }

        @objc private func tick() {
            guard Date() < deadline else {
                link?.invalidate()
                link = nil
                if let observer {
                    CFRunLoopRemoveObserver(CFRunLoopGetMain(), observer, .commonModes)
                    self.observer = nil
                }
                return
            }
            restore()
        }

        private func restore() {
            guard let window = view?.window else { return }
            if bars == nil || bars!.contains(where: { $0.bar?.window !== window }) {
                bars = window.orbitNavigationBars.map(Weak.init)
            }
            NavBarLeadingMargin.restore(bars!.compactMap(\.bar), in: window)
        }
    }

    private static func restore(_ bars: [UINavigationBar], in window: UIWindow) {
        for bar in bars {
            let offLeadingEdge = bar.convert(bar.bounds, to: window).minX != 0
            guard offLeadingEdge, bar.directionalLayoutMargins.leading == 0 else { continue }
            bar.directionalLayoutMargins.leading = leading
            bar.setNeedsLayout()
            bar.layoutIfNeeded()
        }
    }
}

private extension UIView {
    /// Every navigation bar in this subtree, depth first.
    var orbitNavigationBars: [UINavigationBar] {
        (self as? UINavigationBar).map { [$0] } ?? subviews.flatMap { $0.orbitNavigationBars }
    }
}

/// The opaque fill behind the drawer's circular icon buttons — the system's own chip step
/// (`systemGray5`: #E5E5EA light / #2C2C2E dark). Deliberately not the translucent `.quaternary` used
/// for inline badges: the bottom bar floats over the scrolling rail, and a see-through disc would show
/// session titles sliding behind the glyph. The first cut hand-rolled #ECECEC, only ~5% off the
/// #F9F9F9 drawer — enough beside the header's whitespace, but the Settings disc reads over scrolling
/// rows, where that step disappears.
private let drawerChip = Color(uiColor: .systemGray5)

/// The fill behind the *raised* disc — the action bar's Settings button, which floats over the rail
/// rather than sitting in the header's whitespace. ChatGPT splits its two discs the same way: a flat
/// grey chip up top, a lifted white one down here.
///
/// The polarity is the entire trick. A shadow only reads as elevation when the shape it wraps is
/// *lighter* than the surface it floats on; cast around the grey chip it darkened the ring just
/// outside the disc, making the disc the brightest thing in its own neighbourhood — figure and ground
/// swapped, and it read as a pale smudge with a bare glyph on it. White gives the shadow something to
/// lift. Dark mode has no "whiter than the background", so it keeps the chip's own #2C2C2E (already a
/// step above the #1C1C1E drawer) and lets colour do the separating. Written literally rather than
/// nesting `UIColor.systemGray5`, matching `drawerSurface`.
private let drawerRaisedChip = Color(uiColor: UIColor { trait in
    trait.userInterfaceStyle == .dark
        ? UIColor(red: 44 / 255, green: 44 / 255, blue: 46 / 255, alpha: 1)   // #2C2C2E
        : .white
})

/// Light needs this shadow to do *all* the separating (white is only ~6 levels off the #F9F9F9
/// drawer); dark already separates on colour, so there the shadow just deepens the seam.
private let drawerRaisedShadow = Color(uiColor: UIColor { trait in
    UIColor(white: 0, alpha: trait.userInterfaceStyle == .dark ? 0.5 : 0.14)
})

/// The ChatGPT-style circular chrome for a drawer icon button (search at the top, Settings at the
/// bottom): one glyph on a 44pt neutral disc — also the HIG minimum tap target. The disc is a
/// fixed-size container, so the glyph uses the Dynamic-Type-static `orbitDiscGlyph`; a scaling token
/// would overflow it at the larger text sizes.
private struct DrawerCircleGlyph: View {
    let systemName: String
    /// `true` for the action bar's Settings button: a white disc lifted off the rail by a shadow,
    /// instead of the header search's flat grey chip. See `drawerRaisedChip` for why the two differ.
    var raised = false

    var body: some View {
        Image(systemName: systemName)
            .font(.orbitDiscGlyph)
            .foregroundStyle(.primary)
            .drawerDisc(raised: raised)
    }
}

private extension View {
    @ViewBuilder
    func drawerDisc(raised: Bool) -> some View {
        let disc = frame(width: 44, height: 44)
            .background(raised ? drawerRaisedChip : drawerChip, in: Circle())
            .contentShape(Circle())
        if raised {
            disc.shadow(color: drawerRaisedShadow, radius: 6, y: 2)
        } else {
            disc
        }
    }
}

/// One place for the drawer's spacing rhythm so every row lines up on the same grid. Tuned for a
/// calm, ChatGPT-style rail: roomy ~44pt rows, a hair of space between them, and a rounded selection
/// pill that's inset from both edges rather than an edge-to-edge tint.
private enum DrawerMetrics {
    static let hInset: CGFloat = 10                // outer inset → the selection pill floats off both edges
    static let padH: CGFloat = 12                  // inner horizontal padding (edge of pill → icon)
    static let padV: CGFloat = 11                  // inner vertical padding → ~44pt primary rows
    static let corner: CGFloat = 10                // selection-pill corner radius
    static let textLeading = hInset + padH         // 22 — aligns the title/section headers to row content
}

/// The left navigation drawer: a search header over the section rail (mirroring the web sidebar), with
/// a floating New session / Settings action bar laid over the rail's bottom. The current section is
/// highlighted. The iPad's sidebar is this same view (`inSidebarColumn`), so the two never drift apart.
struct NavigationDrawer: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    let close: () -> Void
    /// True once any part of the drawer is on screen (open, or peeking mid-drag). While false the rows
    /// still render their static content — only the animated live cues are held back, so opening never
    /// waits on anything. See the call site in `CompactShell`.
    let live: Bool
    /// The iPad: the drawer is the split view's first column, which stays until its own toggle hides
    /// it. Its title and search ride that column's bar, beside the system's sidebar toggle, rather
    /// than drawing a second header under it; and a work row only switches section, as the source
    /// list it replaced did — the list column is on screen anyway, and the detail keeps its page.
    var inSidebarColumn = false
    /// The Shared with me row whose Leave… is asking first, and why the last leave failed.
    @State private var leavingShared: GuestSessionSummary?
    @State private var leaveFailure: String?

    var body: some View {
        return VStack(alignment: .leading, spacing: 0) {
            List {
                // The work leads the rail — projects and tasks — ABOVE the Workspaces and set apart
                // from them by a rule; the open projects themselves close it, where the task lists
                // and Recents used to be. Machines & models lives under Settings, and Settings is the action
                // bar's gear below.
                // The rows are one array (`DrawerWorkLogic`), drawn by one ForEach: an `if` or a
                // second ForEach under it is the shape the source list's reload aborted on.
                ForEach(DrawerWorkLogic.rows(
                    AppSection.workSections,
                    getStarted: model.teamProgress?.unfinished == true,
                    wiki: model.wiki?.shown == true,
                    // Scheduled (board 01 ①): account-wide, here and nowhere in a workspace's list; away while
                    // the server predates scheduled tasks.
                    scheduled: model.scheduled.map { !$0.unsupported } ?? false,
                    // Documents under the Wiki, no count (documents board 01-ios ①), only while the server has it on.
                    drive: model.drive?.shown == true)) { row in
                    switch row {
                    case .getStarted:     getStartedRow
                    case .projects:       projectsRow
                    case .wiki:           wikiRow
                    case .scheduled:      scheduledRow
                    case .section(let section): sectionRow(section)
                    case .workspacesHeader: workspacesHeader
                    case .agents:         agentsRows
                    case .openProjects:   projectRows
                    case .sharedWithMe:   sharedWithMeRows
                    }
                }
            }
            .listStyle(.plain)
            // Let each row's own padding set its height and let the drawer background show through, so
            // the rail reads as calm whitespace (ChatGPT-style) rather than a boxed, hairline-separated
            // table. Separators + the selection pill are drawn per row — see `drawerRow` / `pill`.
            .scrollContentBackground(.hidden)
            .environment(\.defaultMinListRowHeight, 0)
            // Agents are always shown now, so load the list when the drawer mounts (mirrors the macOS
            // sidebar), then land on the first agent. It's light; the heavy session list loads separately.
            .task { await model.loadAgentsThenLand() }
            // Task-list summaries and the No-list count are navigation data, so fetch them with the
            // drawer rather than waiting until the user opens one list.
            .task { await model.tasks?.loadNavigation() }
            // The rail's first row counts the projects waiting on you, and its last rows are the
            // open projects: fetch them with the drawer rather than waiting for the section.
            .task { await model.projects?.load() }
            // The Wiki row counts what waits on the owner across the spaces — the spaces list, fetched
            // with the drawer for the same reason.
            .task { await model.wiki?.loadSpaces() }
            // Scheduled's number — the schedules failing or held — read with the drawer like the others.
            .task { await model.scheduled?.load() }
            // Whether the Drive row is drawn is the capabilities read's answer (`DriveLogic.shown`).
            .task { await model.drive?.loadCapabilities() }
            // Shared with me, the rail's last group: read with the drawer, then every minute.
            .task { await model.followSharedWithMe() }
            // A Shared with me row's Leave… asks first: it cannot be undone, only its owner inviting you
            // again brings it back.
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
            // The action bar *floats over* the rail (ChatGPT-style) rather than being docked below a
            // divider, so the list keeps the full drawer height and rows slide under the buttons. The
            // matching bottom scroll margin lets the last row still be scrolled clear of them.
            .contentMargins(.bottom, 60, for: .scrollContent)
            // The header floats over the rail rather than sitting above it, so the rows run on up to
            // the top of the screen and fade under it instead of being cut at its lower edge (the
            // owner, 2026-11-12, board docs/mocks/ios-header-soft-edge/03-board.html).
            .safeAreaInset(edge: .top, spacing: 0) {
                if inSidebarColumn {
                    AccountSwitchRow().padding(.horizontal, DrawerMetrics.hInset).background(drawerSurface)
                } else {
                    drawerHeader
                }
            }
            // The iPad column's title rides the bar, and the system's own edge effect let a row read through
            // it: the same soft edge as the phone's header, behind the bar.
            .overlay(alignment: .top) {
                if inSidebarColumn {
                    Color.clear.frame(height: 0)
                        .background(alignment: .bottom) {
                            SoftEdgeLayer(solidAt: .top, color: drawerSurface)
                                .padding(.bottom, -12)
                                .ignoresSafeArea(edges: .top)
                        }
                        .allowsHitTesting(false)
                }
            }
            .overlay(alignment: .bottom) {
                VStack(alignment: .leading, spacing: 8) {
                    newSessionBlockedNote
                    actionBar
                }
                // The same soft edge under the action bar, from the bottom of the screen up: rows
                // fade out behind the buttons rather than reading through around them. The iPad's
                // column too: its header rides the bar, but the action bar floats over its rows as
                // the phone's does (docs/mocks/ipad-settings-split).
                .background {
                    SoftEdgeLayer(solidAt: .bottom, color: drawerSurface)
                        .padding(.top, -16)
                        .ignoresSafeArea(edges: .bottom)
                        .allowsHitTesting(false)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        // One level below the content card's background (ChatGPT-style), so the undimmed white card
        // separates from the drawer in light mode and the shadow band stays visible in dark mode.
        .background(drawerSurface)
        // On the iPad nothing slides over the rail to cast that shadow: the list column simply sits
        // beside it, near-white on near-white, so a hairline marks the column's edge instead.
        .overlay(alignment: .trailing) {
            if inSidebarColumn {
                Rectangle()
                    .fill(Color(uiColor: .separator))
                    .frame(width: 0.5)
                    .ignoresSafeArea()
            }
        }
        .toolbar {
            if inSidebarColumn { columnBar }
        }
        // Only the iPad column has a bar for this to set: one row, carrying `columnBar`'s title.
        .navigationBarTitleDisplayMode(.inline)
    }

    /// The phone drawer's header: title, the account for somebody in a team, and search, standing on a soft edge of the drawer's own
    /// colour that runs up behind the status bar and fades out just past the header, over the rows
    /// scrolled under it. The iPad column has none: its title rides the column's bar (`columnBar`).
    private var drawerHeader: some View {
        HStack(spacing: 10) {
            HStack(spacing: 0) {
                drawerTitle.fixedSize().padding(.leading, DrawerMetrics.padH)
                if model.accounts.several || !model.accounts.myInvites.isEmpty { AccountSwitchRow() } else { Spacer() }
            }
            searchButton {
                DrawerCircleGlyph(systemName: "magnifyingglass")
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, DrawerMetrics.hInset)
        .padding(.top, 14)
        .padding(.bottom, 8)
        .background {
            SoftEdgeLayer(solidAt: .top, color: drawerSurface)
                .padding(.bottom, -12)
                .ignoresSafeArea(edges: .top)
                .allowsHitTesting(false)
        }
    }

    private var drawerTitle: some View {
        Text("Orbit")
            .font(.title2.weight(.bold))
    }

    /// The ⌘K palette's touch entry point: jump to any session, in any workspace. iPad keyboards get
    /// ⌘K itself as well.
    private func searchButton(@ViewBuilder _ label: () -> some View) -> some View {
        Button {
            close()
            model.searchOpen = true
        } label: {
            label()
        }
        .accessibilityLabel(l10n.t(OrbitL10n.Common.searchSessions))
        .keyboardShortcut("k", modifiers: .command)
    }

    /// The header, on the iPad column's bar: the title drawn on the bar itself — off the shared glass
    /// (iOS 26), as the session list's workspace title is — and the search button beside the system's
    /// sidebar toggle. `.fixedSize()` because iOS 26 proposes a leading item far less than its width,
    /// which drew the title as "Or…" (see `WorkspaceTitleSwitcher`).
    @ToolbarContentBuilder
    private var columnBar: some ToolbarContent {
        if #available(iOS 26.0, *) {
            ToolbarItem(placement: .topBarLeading) { drawerTitle.fixedSize() }
                .sharedBackgroundVisibility(.hidden)
        } else {
            ToolbarItem(placement: .topBarLeading) { drawerTitle.fixedSize() }
        }
        ToolbarItem(placement: .topBarTrailing) {
            searchButton { Image(systemName: "magnifyingglass") }
        }
    }

    // MARK: Action bar

    /// The drawer's floating action bar, mirroring ChatGPT's: a prominent "New session" capsule with a
    /// circular Settings button trailing it, laid over the rail instead of docked under a divider.
    /// It replaces the account footer that used to sit here — Settings already shows the signed-in
    /// account and now carries the action that footer's menu owned (Sign out), so the avatar
    /// row is redundant. Settings opens as a sheet over the page the drawer closes onto, the way
    /// ChatGPT's does. "New session" starts a draft with the current agent (`currentAgentID`, the
    /// same target as macOS ⌘N), which is the compact shell's only entry point that doesn't first
    /// require navigating to that agent's session list. With no workspace it opens the first online
    /// machine's new session page (`AppModel.newSessionTarget`).
    private var actionBar: some View {
        let canCompose = model.newSessionTarget != nil
        // The Spacer is the only gap: the iPad's sidebar column can be 260pt wide, and stack spacing on
        // both sides of it left the capsule too narrow for its label, which broke onto two lines.
        return HStack(spacing: 0) {
            Button {
                model.newSessionInCurrentAgent()
                close()
            } label: {
                // The largest that fits beside the discs: a large text size, or the iPad's narrow column, takes a smaller one.
                ViewThatFits(in: .horizontal) {
                    newSessionLabel(spacing: 8, padding: 18)
                    newSessionLabel(spacing: 6, padding: 14).dynamicTypeSize(.large)
                    newSessionLabel(spacing: 6, padding: 12).dynamicTypeSize(.xSmall)
                }
                .foregroundStyle(.white)
                .background(Color.accentColor.opacity(canCompose ? 1 : 0.35), in: Capsule())
                .contentShape(Capsule())
                // Only the capsule gets the lift. Casting the same shadow around the Settings disc
                // darkened the ring *immediately* outside it, leaving the disc the brightest thing in
                // its own neighbourhood — so it read as a pale smudge with a bare glyph on it rather
                // than a button, and stopped matching the (unshadowed) search disc it's meant to twin.
                .shadow(color: .black.opacity(0.12), radius: 8, y: 2)
            }
            .buttonStyle(.plain)
            .disabled(!canCompose)
            .layoutPriority(1)

            Spacer(minLength: 12)

            if model.assistantAvailable {
                assistantButton.padding(.trailing, 10)
            }

            Button {
                close()
                model.settingsPresented = true
            } label: {
                DrawerCircleGlyph(systemName: AppSection.settings.systemImage, raised: true)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(AppSection.settings.title(l10n: l10n))
        }
        .padding(.horizontal, DrawerMetrics.hInset)
        .padding(.bottom, 8)
    }

    private func newSessionLabel(spacing: CGFloat, padding: CGFloat) -> some View {
        HStack(spacing: spacing) {
            Image(systemName: "square.and.pencil")
            Text(l10n.t(OrbitL10n.Common.newSession))
                .lineLimit(1)
                .minimumScaleFactor(0.7)
        }
        .font(.orbitControl.weight(.semibold))
        .padding(.horizontal, padding)
        .padding(.vertical, 11)
    }

    /// ✦, the Orbit Assistant (docs/mocks/assistant-native, section 2), only where the server has one.
    private var assistantButton: some View {
        Button {
            close()
            model.openAssistant()
        } label: {
            AssistantMark(side: 26)
                .drawerDisc(raised: true)
                .overlay(alignment: .topTrailing) {
                    if model.assistant?.panel.unread.isEmpty == false { AssistantUnreadDot().padding(4) }
                }
        }
        .buttonStyle(.plain)
        .accessibilityLabel(model.assistant?.panel.entranceLabel(l10n) ?? l10n.t(OrbitL10n.Common.guideTitle))
        .accessibilityIdentifier("assistant-entrance")
        .task { await model.followAssistantUpdates() }
    }

    /// Why New session is greyed out, over the bar — a disabled button with no reason reads as broken.
    /// It only is while the workspace list can't be read; silent while the first fetch is still out.
    @ViewBuilder
    private var newSessionBlockedNote: some View {
        if model.newSessionTarget == nil, model.agents?.listPresentation == .failed {
            Text(l10n.t(OrbitL10n.Common.newSessionsNeedConnection))
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
                .padding(.horizontal, DrawerMetrics.hInset + 6)
        }
    }

    /// Shared chrome for a tappable drawer row: a consistent height and an inset, rounded selection
    /// "pill" (rather than an edge-to-edge tint) so the active row reads as a floating highlight — the
    /// modern sidebar look the web nav and ChatGPT share. Every row shares one height.
    @ViewBuilder
    private func pill(selected: Bool, @ViewBuilder _ content: () -> some View) -> some View {
        content()
            .padding(.leading, DrawerMetrics.padH)
            .padding(.trailing, DrawerMetrics.padH)
            .padding(.vertical, DrawerMetrics.padV)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(selected ? Color.accentColor.opacity(0.14) : Color.clear,
                        in: RoundedRectangle(cornerRadius: DrawerMetrics.corner, style: .continuous))
            .contentShape(Rectangle())
    }

    /// A plain destination row: tapping lands on the section's root and closes the drawer.
    private func sectionRow(_ section: AppSection) -> some View {
        let selected = model.drawerDestination == .section(section)
        return Button {
            open(.section(section))
        } label: {
            pill(selected: selected) {
                HStack(spacing: 12) {
                    Image(systemName: section.systemImage)
                        .frame(width: 24)
                        .foregroundStyle(selected ? Color.accentColor : .primary)
                    Text(section.title(l10n: l10n))
                        .fontWeight(selected ? .semibold : .regular)
                        .foregroundStyle(.primary)
                    Spacer(minLength: 0)
                }
            }
        }
        .buttonStyle(.plain)
        .drawerRow()
    }

    /// What the team still needs, until all of it is there. Its page covers the app, so the row is never the selected one.
    private var getStartedRow: some View {
        Button {
            close()
            model.open(.getStarted)
        } label: {
            pill(selected: false) {
                HStack(spacing: 12) {
                    Image(systemName: "flag").frame(width: 24)
                    Text(l10n.t(OrbitL10n.Settings.teamStartNav))
                    Spacer(minLength: 0)
                }
                .foregroundStyle(.primary)
            }
        }
        .buttonStyle(.plain)
        .drawerRow()
        .accessibilityIdentifier("drawer-get-started")
    }

    // MARK: Projects

    /// The rail's first row: the Projects index. No count, as the web's Projects row has none: each
    /// project's own row below carries what waits on the reader there.
    private var projectsRow: some View {
        let selected = model.drawerDestination == .section(.projects)
        return Button {
            open(.section(.projects))
        } label: {
            pill(selected: selected) {
                HStack(spacing: 12) {
                    Image(systemName: AppSection.projects.systemImage)
                        .frame(width: 24)
                        .foregroundStyle(selected ? Color.accentColor : .primary)
                    Text(AppSection.projects.title(l10n: l10n))
                        .fontWeight(selected ? .semibold : .regular)
                        .foregroundStyle(.primary)
                    Spacer(minLength: 0)
                }
            }
        }
        .buttonStyle(.plain)
        .drawerRow()
    }

    // MARK: Wiki

    /// The Wiki: what the work learned, after the work itself. The amber number is what waits on the
    /// owner across every space — the proposals in Review and what each plan waits for (design
    /// §12.3.3) — the web sidebar's count and the Wiki bar's Activity badge, in amber, said as
    /// "3 waiting on you", and nothing at all at zero. Opening the Wiki never clears
    /// it: only answering what waits does. Selected whenever the Wiki is what is showing, since the
    /// drawer has no rows below it for the Wiki's pages.
    private var wikiRow: some View {
        let selected = model.drawerDestination == .section(.wiki)
        let waiting = model.wiki?.waiting ?? 0
        return Button {
            open(.section(.wiki))
        } label: {
            pill(selected: selected) {
                HStack(spacing: 12) {
                    Image(systemName: AppSection.wiki.systemImage)
                        .frame(width: 24)
                        .foregroundStyle(selected ? Color.accentColor : .primary)
                    Text(AppSection.wiki.title(l10n: l10n))
                        .fontWeight(selected ? .semibold : .regular)
                        .foregroundStyle(.primary)
                    Spacer(minLength: 0)
                    if waiting > 0 {
                        Text("\(waiting)")
                            .font(.orbitMeta.weight(.semibold))
                            .foregroundStyle(.orange)
                            .accessibilityLabel(WikiCopy.waitingOnYou(waiting, l10n: l10n))
                    }
                }
            }
        }
        .buttonStyle(.plain)
        .drawerRow()
    }

    /// Scheduled (board 01 ①): under Tasks, with the number of schedules that need the owner — failing or held —
    /// in red, written the way the Wiki row writes its own, and nothing at zero.
    private var scheduledRow: some View {
        let selected = model.drawerDestination == .section(.scheduled)
        let needs = model.scheduled?.needsYouCount ?? 0
        return Button {
            open(.section(.scheduled))
        } label: {
            pill(selected: selected) {
                HStack(spacing: 12) {
                    Image(systemName: AppSection.scheduled.systemImage)
                        .frame(width: 24)
                        .foregroundStyle(selected ? Color.accentColor : .primary)
                        // A scheduled run running: a folder row's blue dot in the icon's corner (board
                        // docs/mocks/ios-folder-row-trailing A, 10pt), beside any count.
                        .overlay(alignment: .bottomTrailing) {
                            if model.scheduled?.running == true {
                                Circle()
                                    .fill(Color.accentColor)
                                    .frame(width: 10, height: 10)
                                    .background(Circle().fill(Color(uiColor: .systemBackground)).frame(width: 14, height: 14))
                                    .offset(x: 3, y: 3)
                                    .accessibilityLabel(l10n.t(OrbitL10n.Common.scheduledRunRunning))
                            }
                        }
                    Text(AppSection.scheduled.title(l10n: l10n))
                        .fontWeight(selected ? .semibold : .regular)
                        .foregroundStyle(.primary)
                    Spacer(minLength: 0)
                    if needs > 0 {
                        Text("\(needs)")
                            .font(.orbitMeta.weight(.semibold))
                            .foregroundStyle(.white)
                            .frame(minWidth: 18, minHeight: 18)
                            .background(Color.red, in: Circle())
                            .accessibilityLabel(l10n.t(OrbitL10n.Common.needsYouCount, ["count": .number(needs)]))
                    }
                }
            }
        }
        .buttonStyle(.plain)
        .drawerRow()
        .accessibilityIdentifier("drawer-scheduled")
    }

    /// The rule and the group label that set the Workspaces apart from the work above them.
    private var workspacesHeader: some View {
        VStack(alignment: .leading, spacing: 0) {
            Divider()
                .padding(.leading, DrawerMetrics.textLeading)
                .padding(.trailing, DrawerMetrics.hInset)
            // New workspace on any machine (docs/mocks/new-workspace-form/02-apple-entry, owner A): the + at the
            // group's trailing edge, a menu of machines or the one machine's page.
            HStack(spacing: 8) {
                Text(AppSection.agents.title(l10n: l10n))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.secondary)
                Spacer(minLength: 0)
                NewWorkspaceButton(machines: model.accounts.manages ? model.agents?.newWorkspaceMachines ?? [] : []) { runnerID in
                    model.openNewWorkspace(runnerID)
                    close()
                }
            }
            .padding(.leading, DrawerMetrics.textLeading)
            .padding(.trailing, DrawerMetrics.textLeading - 4)
            .padding(.top, 14)
            .padding(.bottom, 4)
        }
        .padding(.top, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .listRowInsets(EdgeInsets())
        .listRowSeparator(.hidden)
        .listRowBackground(Color.clear)
    }

    /// The open projects, closing the rail: those waiting on the reader first, then by the most
    /// recent task activity. Tapping one opens its coordinator conversation. Hidden until the index has loaded. A row is
    /// drawn in the Workspace rows' grammar — the title leads, flush with the group label as the
    /// Recents rows were, and state takes the one trailing slot with the Workspace rows' own marks —
    /// so the rail keeps a single column for state instead of one on each side.
    @ViewBuilder
    private var projectRows: some View {
        let open = model.projects?.drawerProjects(coordinators: model.projectCoordinators) ?? []
        if !open.isEmpty {
            drawerGroupLabel(AppSection.projects.title(l10n: l10n), count: open.count)
            ForEach(open) { project in
                projectRow(project)
            }
        }
    }

    /// Opens the project's coordinator conversation, and is selected while that project's
    /// destination — or a page pushed over it — is showing.
    private func projectRow(_ project: ProjectSummary) -> some View {
        let selected = model.drawerDestination == .project(projectID: project.id)
        return Button {
            open(.project(projectID: project.id))
        } label: {
            pill(selected: selected) {
                HStack(spacing: 12) {
                    Text(project.title)
                        .lineLimit(1)
                        .foregroundStyle(.primary)
                    Spacer(minLength: 6)
                    switch ProjectAttention.drawerMark(
                        project, coordinator: model.projectCoordinators[PublicID.storageKey(project.id)]) {
                    case .needsYou(let count):
                        NeedsYouCountCapsule(count: count)
                    case .running:
                        if live {
                            SpinnerGlyph(color: .secondary)
                                .accessibilityLabel(l10n.t(OrbitL10n.Common.running))
                        }
                    case .idle:
                        EmptyView()
                    }
                }
            }
        }
        .buttonStyle(.plain)
        .drawerRow()
    }

    // MARK: Shared with me

    /// The sessions other people invited this account to reply in (docs/session-guests-design.md §4),
    /// closing the rail. No group while there is none.
    @ViewBuilder
    private var sharedWithMeRows: some View {
        let shared = model.sharedWithMe
        if SharedWithMe.showsGroup(shared) {
            drawerGroupLabel(GuestCopy.sharedWithMe, count: shared.count)
            ForEach(shared) { session in
                sharedWithMeRow(session)
            }
        }
    }

    /// One line, the session's title and when it last moved (board
    /// docs/mocks/share-links/15-shared-with-me-tidy); selected while its guest view is showing. A long
    /// press opens its menu, headed by who shared it and how it stands: Open, Copy link and Leave….
    private func sharedWithMeRow(_ session: GuestSessionSummary) -> some View {
        let selected = model.drawerDestination == .guestSession(sessionID: session.id)
        let about = SharedWithMe.about(session)
        return Button {
            open(.guestSession(sessionID: session.id))
        } label: {
            pill(selected: selected) {
                HStack(spacing: 12) {
                    Text(SharedWithMe.title(session))
                        .lineLimit(1)
                        .fontWeight(selected ? .semibold : .regular)
                        .foregroundStyle(.primary)
                    Spacer(minLength: 6)
                    Text(SharedWithMe.ago(session))
                        .font(.orbitMeta)
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                }
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(SharedWithMe.title(session)), \(about)")
        .contextMenu {
            // Who shared it and how it stands head the menu as its section's title, as on the Mac.
            Section(about) {
                Button(SharedWithMe.open) { open(.guestSession(sessionID: session.id)) }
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
        .drawerRow()
    }

    private func drawerGroupLabel(_ title: String, count: Int) -> some View {
        HStack(spacing: 8) {
            Text(title).font(.subheadline.weight(.semibold))
            Text("\(count)").font(.orbitMeta)
            Spacer(minLength: 0)
        }
        .foregroundStyle(.secondary)
        .padding(.leading, DrawerMetrics.textLeading)
        .padding(.top, 14)
        .padding(.bottom, 4)
        .listRowInsets(EdgeInsets())
        .listRowSeparator(.hidden)
        .listRowBackground(Color.clear)
    }

    // MARK: First-level Workspaces

    /// Workspaces replace the Agents nav row directly, in the web's global workspace order, with Runner
    /// as metadata on each row rather than a parent the user must expand.
    @ViewBuilder
    private var agentsRows: some View {
        if let agents = model.agents {
            if agents.loadState.lastLoadFailed { unreachableRow(agents) }
            // The drawer (and the iPad's sidebar) names a row's machine only where another workspace has the same name:
            // there it tells them apart; anywhere else it repeated machine names down the whole list.
            let sharedNames = Set(Dictionary(grouping: agents.orderedItems, by: \.name)
                .filter { $0.value.count > 1 }.keys)
            ForEach(agents.orderedItems) { agent in
                agentRow(agent, agents: agents,
                         namesMachine: sharedNames.contains(agent.name))
            }
            ForEach(model.machinesToSetUp) { machine in
                setUpRow(machine, separates: machine.isManaged && model.machinesToSetUp.count > 1)
            }
        }
    }

    /// An online machine with no workspace, after every workspace: its new session page, where its first
    /// one is made (board 03 ①, rule 9). In the tint, since it asks for something the rest of the rail
    /// doesn't.
    private func setUpRow(_ machine: MachineToSetUp, separates: Bool) -> some View {
        let selected = model.drawerDestination == .machine(runnerID: machine.id)
        return Button {
            open(.machine(runnerID: machine.id))
        } label: {
            VStack(spacing: 0) {
                pill(selected: selected) {
                    HStack(spacing: 12) {
                        Image(systemName: machine.isManaged ? "cloud" : "folder.badge.plus")
                            .frame(width: 24)
                        Text(MachineSetupCopy.setupTitle(machine: machine.name, l10n: l10n))
                            .lineLimit(1)
                        Spacer(minLength: 0)
                    }
                    .foregroundStyle(Color.accentColor)
                }
                if separates { Divider().padding(.horizontal, DrawerMetrics.textLeading) }
            }
        }
        .buttonStyle(.plain)
        .drawerRow()
    }

    /// Heads the Workspace rows when the list couldn't be fetched (offline, server down), so an empty
    /// rail reads as "can't reach Orbit" rather than "your workspaces are gone"; rows kept from an
    /// earlier fetch stay below it. The launch landing waits on this same list, so Retry goes through
    /// `loadAgentsThenLand`.
    private func unreachableRow(_ agents: AgentsModel) -> some View {
        pill(selected: false) {
            HStack(spacing: 12) {
                Image(systemName: "wifi.exclamationmark")
                    .frame(width: 24)
                    .foregroundStyle(.secondary)
                VStack(alignment: .leading, spacing: 1) {
                    Text(l10n.t(OrbitL10n.Sessions.listUnreachable))
                    Text(l10n.t(OrbitL10n.Common.couldNotLoadWorkspaces))
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 6)
                if agents.loading {
                    ProgressView().controlSize(.small)
                } else {
                    Button(l10n.t(OrbitL10n.Common.retry)) { Task { await model.loadAgentsThenLand() } }
                        .font(.subheadline.weight(.semibold))
                        .buttonStyle(.borderless)
                }
            }
        }
        .drawerRow()
    }

    /// A compact Workspace row: folder/offline state leads; the workspace's name carries identity; one
    /// trailing slot shows attention or running state. Tapping jumps straight to its sessions.
    /// Without `namesMachine` the row is the workspace's name alone: no runner, no machine count.
    private func agentRow(_ agent: Agent, agents: AgentsModel, namesMachine: Bool) -> some View {
        let selected = model.drawerDestination == .workspace(agentID: agent.id)
        let offline = agents.runnerIsOffline(agent.recommendedRunnerID)
        return Button {
            open(.workspace(agentID: agent.id))
        } label: {
            pill(selected: selected) {
                WorkspaceNavigationRow(
                    agent: agent,
                    runnerLabel: agents.runnerLabel(agent.recommendedRunnerID, l10n: l10n),
                    selected: selected,
                    offline: offline,
                    running: live && model.workspaceIsRunning(agent.id),
                    diskHeld: live && model.diskHeldWorkspaceIDs.contains(agent.id),
                    waiting: model.agentNeedsYou[agent.id] ?? 0,
                    capacityHeld: live ? model.capacityHeldByWorkspace[agent.id] ?? 0 : 0,
                    // Nothing hovers on the iPhone or iPad, so an on-hover runner is never drawn; it still
                    // speaks in the offline and queued hints.
                    runnerOnHover: !namesMachine,
                    showsMachineCount: namesMachine
                )
            }
        }
        .buttonStyle(.plain)
        .contextMenu { workspaceContextMenu(agent) }
        .drawerRow()
    }

    /// A workspace row's long-press menu (docs/mocks/mobile-workspace-settings ⑧; docs/mocks/workspace-row-menu):
    /// reuses OrbitKit's `WorkspaceRowMenuItem` for parity with Android, macOS, and web.
    @ViewBuilder
    private func workspaceContextMenu(_ agent: Agent) -> some View {
        ForEach(WorkspaceRowMenuItem.items(for: agent, managedStatus: model.managedRunner?.status), id: \.self) { item in
            switch item {
            case .wakeMachine:
                Button {
                    Task { await model.managedRunner?.wake(for: agent) }
                } label: {
                    Label(l10n.t(OrbitL10n.Common.wakeMachine), systemImage: "bolt")
                }
                .disabled(model.managedRunner?.acting == true)
            case .newSession:
                Button {
                    open(.workspace(agentID: agent.id))
                    model.newSessionInCurrentAgent()
                } label: {
                    Label(l10n.t(OrbitL10n.Sessions.folderNewSession), systemImage: "plus")
                }
            case .divider:
                Divider()
            case .addMachine:
                Button {
                    close()
                    model.nav.openWorkspaceSettings(agent.id, opensAddMachine: true)
                } label: {
                    Label(l10n.t(OrbitL10n.Common.addMachineEllipsis), systemImage: "desktopcomputer")
                }
            case .settings:
                Button {
                    close()
                    model.nav.openWorkspaceSettings(agent.id)
                } label: {
                    Label(l10n.t(OrbitL10n.Sessions.listSettingsEllipsis), systemImage: "gearshape")
                }
            }
        }
    }

    /// Jump straight to an agent from the drawer: mirror the Agents-list selection (a real switch
    /// empties the Agents stack), enter the Agents section, and close the drawer. The shell then
    /// surfaces that agent's sessions.
    /// Every row's tap: its destination's root, or — on the row already selected — nothing but
    /// closing the drawer.
    private func open(_ destination: DrawerDestination) {
        model.openDrawerDestination(destination, inColumn: inSidebarColumn)
        close()
    }
}

private extension View {
    /// The shared list-row chrome for every drawer row: kill the plain-list hairline separators, clear
    /// the default row background (selection is drawn as the row's own inset pill), and inset the row a
    /// hair top/bottom so consecutive pills don't touch. Rows read as clean text-on-whitespace until
    /// one is selected — the ChatGPT look, minus the boxed table.
    func drawerRow() -> some View {
        self
            .listRowInsets(EdgeInsets(top: 1, leading: DrawerMetrics.hInset,
                                      bottom: 1, trailing: DrawerMetrics.hInset))
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
    }

    /// Adds the leading hamburger that opens the nav drawer. Applied to a section's *root* view so it
    /// shows only in the root nav bar (pushed pages keep the system back button).
    func drawerToggle(open: @escaping () -> Void) -> some View {
        modifier(DrawerToggle(open: open))
    }
}

/// The hamburger's toolbar item. On iOS 26 the count is the item content's badge, which the system
/// draws outside the item's glass; earlier versions overlay it on the glyph.
private struct DrawerToggle: ViewModifier {
    @Environment(AppModel.self) private var model
    let open: () -> Void

    func body(content: Content) -> some View {
        content.toolbar {
            if #available(iOS 26.0, *) {
                ToolbarItem(placement: .topBarLeading) {
                    DrawerToggleButton(open: open).badge(model.needsYouSessions.count)
                }
            } else {
                ToolbarItem(placement: .topBarLeading) { DrawerToggleButton(open: open) }
            }
        }
    }
}

/// The hamburger, carrying how many are waiting on you (the owner, 2026-11-15,
/// docs/mocks/needs-you-capsule/12-once): the resident count, now that a notice of each says it once.
private struct DrawerToggleButton: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let open: () -> Void

    var body: some View {
        let waiting = model.needsYouSessions.count
        Button(action: open) {
            Image(systemName: "line.3.horizontal")
                .overlay(alignment: .topTrailing) {
                    if overlaidCount > 0 {
                        Text("\(overlaidCount)")
                            .font(.caption2.weight(.bold).monospacedDigit())
                            .foregroundStyle(.white)
                            .padding(.horizontal, 4)
                            .frame(minWidth: 16, minHeight: 16)
                            .background(Color.orange, in: Capsule())
                            .offset(x: 10, y: -10)
                            .accessibilityHidden(true)
                    }
                }
        }
        .accessibilityLabel(l10n.t(OrbitL10n.Common.openNavigation))
        .accessibilityValue(waiting > 0 ? l10n.t(OrbitL10n.Common.waitingOnYou, ["count": .number(waiting)]) : "")
    }

    /// The count drawn on the glyph: on iOS 26 the toolbar item's badge carries it instead.
    private var overlaidCount: Int {
        if #available(iOS 26.0, *) { return 0 }
        return model.needsYouSessions.count
    }
}

/// The new-session draft composer, pushed onto the compact Agents stack — the `.compose` frame. The
/// regular-width shell renders this same `NewSessionView` inline in its Agents detail pane, off the
/// same frame value; only the container differs. The system back button abandons the draft (a pop
/// SwiftUI writes back into the path).
///
/// Once the draft creates a session, `AppModel.openCreatedAgentSession` replaces this frame with that
/// session's console: the page you are on *becomes* the console, with nothing to pop and no local
/// copy of the created session to keep in step. That is the whole transition now — where it used to
/// be one page hosting the console in local `@State` while a second mechanism pushed the split's
/// detail, and the two raced on the one collapsed stack after enough push/pop churn (~10+ sessions:
/// the detail intermittently landed on the "Select a session" empty state). The created session is
/// still registered into the agent list, so it is there (and selectable) once you back out to it.
private struct AgentComposePage: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    /// The agent this draft is composing for — carried by the frame showing it, so the page renders
    /// what the stack says rather than reading a second selection that could have moved on.
    let agentID: String
    /// The folder whose page opened this draft, if any — also carried by the frame: the session it
    /// creates lands in that folder (§3.3).
    var folderID: String? = nil

    var body: some View {
        if let registry = model.consoleRegistry, let agents = model.agents,
           let agent = agents.agent(agentID) {
            NewSessionView(agent: agent, registry: registry,
                           defaultModel: agents.effectiveDefaultModel(for: agent),
                           configuredProviders: agents.configuredProviders,
                           configuredProvidersLoaded: agents.configuredProvidersLoaded,
                           providerPools: agents.providerPools,
                           sharedPools: agents.sharedPools,
                           modelCatalog: agents.modelCatalog(for: agent.recommendedRunnerID),
                           defaultEffort: model.user?.preferences?.defaultEffort,
                           folderID: folderID) { session in
                model.openCreatedAgentSession(session)
            }
            .navigationTitle(agent.name)
            // Rebuild for in-place Agent execution-default changes as well as switching.
            .id(newSessionDraftIdentity(agent, folderID: folderID))
            .navigationBarTitleDisplayMode(.inline)
        } else {
            ContentUnavailableView(l10n.t(OrbitL10n.Sessions.listSelectWorkspace), systemImage: "folder")
                .navigationBarTitleDisplayMode(.inline)
        }
    }
}

/// A session's console, pushed onto the compact Agents stack — the `.console` frame, reached from a
/// list row, the needs-you banner or a deep link. The same `ConsoleView` the three-column detail pane
/// shows for the same frame; it keeps the left edge for the system back-swipe.
private struct AgentConsolePage: View {
    @Environment(AppModel.self) private var model
    let sessionID: String

    var body: some View {
        if let registry = model.consoleRegistry {
            ConsoleView(sessionID: sessionID,
                        agentID: model.agentID(for: sessionID) ?? model.selectedAgentID,
                        registry: registry)
        }
    }
}

/// Toggles the enclosing `UINavigationController`'s interactive pop gestures (the edge swipe-back, and
/// on iOS 26 the swipe-back from anywhere in the content) while leaving the tappable back button
/// intact — there's no SwiftUI API to disable only the swipe. Used on a drawer destination's own page
/// that sits on a stack (a project's sessions page the drawer, not a list row, put up) so the left
/// screen edge drives `CompactShell`'s drawer-open swipe instead of the system back-swipe. A passive,
/// non-interactive probe that reaches the nav controller through its own responder chain; it caches
/// that controller so the gesture is restored even if the view is torn down while disabled.
private struct SwipeBackGestureToggle: UIViewRepresentable {
    var enabled: Bool

    func makeUIView(context: Context) -> ProbeView { ProbeView() }
    func updateUIView(_ uiView: ProbeView, context: Context) { uiView.setSwipeBack(enabled: enabled) }
    static func dismantleUIView(_ uiView: ProbeView, coordinator: ()) { uiView.restore() }

    final class ProbeView: UIView {
        private var desiredEnabled = true
        private weak var nav: UINavigationController?

        init() {
            super.init(frame: .zero)
            isUserInteractionEnabled = false   // never intercept touches; the edge strip owns the gesture
        }
        @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

        func setSwipeBack(enabled: Bool) {
            desiredEnabled = enabled
            apply()
        }
        // The probe may not be in the window (nav controller unresolvable) on the first update, so also
        // apply once it lands — mirroring the current selection state.
        override func didMoveToWindow() {
            super.didMoveToWindow()
            apply()
        }
        func restore() { setSwipeBacks(enabled: true) }

        private func apply() {
            // Only drive the gesture while attached; a detached probe leaves restoration to
            // `restore()` (dismantle) or the next `updateUIView`, never writing a stale nav controller.
            guard window != nil else { return }
            if let found = nearestNav() { nav = found }
            setSwipeBacks(enabled: desiredEnabled)
        }
        /// Both of them: left on, iOS 26's content swipe-back still pops the page from a swipe that
        /// starts just past the drawer's edge strip.
        private func setSwipeBacks(enabled: Bool) {
            nav?.interactivePopGestureRecognizer?.isEnabled = enabled
            if #available(iOS 26.0, *) {
                nav?.interactiveContentPopGestureRecognizer?.isEnabled = enabled
            }
        }
        private func nearestNav() -> UINavigationController? {
            var responder: UIResponder? = next
            while let r = responder {
                if let nav = r as? UINavigationController { return nav }
                if let vc = r as? UIViewController, let nav = vc.navigationController { return nav }
                responder = r.next
            }
            return nil
        }
    }
}
#endif

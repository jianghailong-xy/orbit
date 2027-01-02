import SwiftUI
import OrbitKit
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
import QuartzCore
#endif

// Batch D + Agents-in-sidebar refinement: the Workspace list now lives in the sidebar, folding away
// the old middle column. iOS renders first-level Workspaces in the drawer (iPad's sidebar is the
// same drawer); macOS's `SectionSidebar` draws the same rows. What remains
// here is the selected agent's detail, split across the two right panes to mirror Open:
//   • content column → the agent's sessions as a plain list; the window toolbar hosts the
//                       Open/Completed/Trash scope switcher (principal), a New-session button
//                       (leading), and a gear that opens the agent's Settings sheet (trailing)
//   • detail column  → the live console for the session picked in the content column
// Grouping comes from the verified OrbitKit `AgentListLogic`; Runtime/model pickers reuse
// `AgentDefaults`. SwiftUI here is parse-checked only — verify on a Mac.
//
// IA note: the web edits agents *inside* the Runner detail page (an agent belongs to a runner);
// this surfaces a flatter Agents nav whose items are the agents themselves.

/// The Workspace identity glyph shared by the iPhone drawer, the iPad sidebar and the Mac sidebar. Online/unknown is the
/// calm native folder and stays decorative; an explicitly-offline Runner adds a small muted
/// `wifi.slash` corner badge and exposes that state to VoiceOver. A workspace on Orbit Cloud wears its cloud in the
/// folder's place: hosted, apart from your own machines' tools and keys (board docs/mocks/workspace-machine-icon, B).
/// While Keep Free holds one of its sessions for low disk, an amber corner badge says only you can free the space
/// (board docs/mocks/workspace-disk-low-mark, B); offline and the managed runner's state win the corner.
/// Last in line, a grey clock while a full runner holds `waiting` of its sessions (board
/// docs/mocks/queue-on-folder-and-workspace); the caller passes 0 while anything there runs.
struct WorkspaceFolderIcon: View {
    @Environment(\.l10n) private var l10n
    let selected: Bool
    let offline: Bool
    /// The Mac's running mark, the web sidebar's: a blue dot on the corner. The caller leaves it off under the
    /// offline and low-disk badges, which win the corner; the iPhone and iPad rows never pass it.
    var running: Bool = false
    var diskHeld: Bool = false
    var waiting: Int = 0
    /// The waiting clock's words (`QueuedCapacity.waitingMarkHint`).
    var waitingHint: String = ""
    var cloud: Bool = false
    /// The account's managed runner, when this workspace runs on it (D4): Asleep is a moon, never the
    /// heartbeat's "Runner offline" slash.
    var managed: ManagedRunnerRow? = nil
    /// The runner's name, for the offline badge's hover ("orbit-ws01 is offline", as the web says it).
    var runnerLabel: String = ""

    #if os(iOS)
    @State private var showingReason = false
    #endif

    /// What the corner badge says on hover, word for word the web sidebar's tooltip for the same mark.
    private var badgeHelp: String {
        if let managed, let detail = managed.detail { return "\(managed.label) · \(detail)" }
        return reasonTitle
    }

    private var reasonTitle: String {
        if let managed { return managed.label }
        if offline { return runnerLabel.isEmpty ? l10n.t(OrbitL10n.Common.runnerOffline) : l10n.t(OrbitL10n.Common.runnerIsOffline, ["name": .text(runnerLabel)]) }
        return QueuedDiskLow.title(l10n)
    }

    private var reasonDetail: String? {
        if let managed { return managed.detail }
        return offline ? nil : QueuedDiskLow.workspaceWait(l10n)
    }

    /// A corner badge says why it is there: on hover as the web's tooltip (Mac, iPad pointer), and on
    /// iOS a tap on it opens a bubble with the same words, while the rest of the row still opens the
    /// workspace (board badge-reason-ios-options, A). The tap target is 44pt, centred on the badge.
    private func explained(_ badge: some View) -> some View {
        badge
            .help(badgeHelp)
            #if os(iOS)
            .overlay {
                Color.clear
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
                    .onTapGesture { showingReason = true }
            }
            .popover(isPresented: $showingReason) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(reasonTitle).font(.headline)
                    if let reasonDetail {
                        Text(reasonDetail).font(.subheadline).foregroundStyle(.secondary)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(width: 260, alignment: .leading)
                .padding(14)
                .presentationCompactAdaptation(.popover)
            }
            #endif
    }

    var body: some View {
        Image(systemName: cloud ? "cloud" : "folder")
            #if os(macOS)
            // The Mac sidebar's other icons (`SidebarIcon`, the web's `.tp-ico`): 16pt grey in a 20pt column.
            .font(.orbitSidebarIcon)
            .frame(width: OrbitTextScale.points(20))
            .foregroundStyle(selected ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text2)
            #else
            .frame(width: 24)
            .foregroundStyle(selected ? Color.accentColor : .primary)
            #endif
            .overlay(alignment: .bottomTrailing) {
                if running {
                    #if os(macOS)
                    // `.tp-workspace-icon-running`, as the Scheduled row's.
                    Circle()
                        .fill(OrbitTokens.Palette.brand)
                        .frame(width: 6, height: 6)
                        .background(Circle().fill(OrbitTokens.Palette.canvas).frame(width: 9, height: 9))
                        .offset(x: 3, y: 2)
                        .help(l10n.t(OrbitL10n.Common.running))
                    #endif
                } else if let managed, managed.kind != .available {
                    if managed.tone == .progress {
                        explained(ProgressView()
                            .controlSize(.mini)
                            .padding(1)
                            .background(.background, in: Circle()))
                            .offset(x: 4, y: 4)
                    } else {
                        explained(Image(systemName: managed.asleep ? "moon.zzz.fill" : "exclamationmark.circle.fill")
                            .font(.orbitMeta.weight(.bold))
                            .foregroundStyle(managed.ink)
                            .padding(1)
                            .background(.background, in: Circle()))
                            .offset(x: 4, y: 4)
                    }
                } else if offline {
                    explained(Image(systemName: "wifi.slash")
                        .font(.orbitMeta.weight(.bold))
                        .foregroundStyle(.secondary)
                        .padding(1)
                        .background(.background, in: Circle()))
                        .offset(x: 4, y: 4)
                } else if diskHeld {
                    explained(Image(systemName: "exclamationmark.circle.fill")
                        .font(.orbitMeta.weight(.bold))
                        .foregroundStyle(.orange)
                        .padding(1)
                        .background(.background, in: Circle()))
                        .offset(x: 4, y: 4)
                } else if waiting > 0 {
                    Image(systemName: "clock")
                        .font(.orbitMeta.weight(.bold))
                        .foregroundStyle(.secondary)
                        .padding(1)
                        .background(.background, in: Circle())
                        .offset(x: 4, y: 4)
                        #if os(macOS)
                        .help(waitingHint)
                        #endif
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(running ? l10n.t(OrbitL10n.Common.sessionRunning) : managed?.label ?? (offline ? l10n.t(OrbitL10n.Common.runnerOffline) : diskHeld ? QueuedDiskLow.title(l10n) : waitingHint))
            .accessibilityHidden(!running && managed == nil && !offline && !diskHeld && waiting == 0)
    }
}

/// The shared first-level Workspace row used by iPhone, iPad and Mac navigation. Runner is
/// descriptive metadata, never a disclosure parent; the trailing slot carries at most one live
/// state, with user attention taking precedence over background work. On the Mac running is a dot
/// on the icon instead, as on the web, and a row with nothing in that slot shows its faint ⌘1…⌘9 shortcut there while ⌘ is held (`shortcut`, 0-based; nil otherwise).
/// An empty `runnerLabel` leaves the runner off the row. With `runnerOnHover` it shows only while
/// the pointer is on the row, and whole, the name giving way (the Mac's sidebar, board
/// docs/mocks/workspace-runner-label E1); off the Mac nothing hovers, so such a row never names it.
struct WorkspaceNavigationRow: View {
    @Environment(\.l10n) private var l10n
    let agent: Agent
    let runnerLabel: String
    let selected: Bool
    let offline: Bool
    let running: Bool
    /// Keep Free holds one of its sessions for low disk: the folder's amber badge.
    var diskHeld: Bool = false
    let waiting: Int
    /// How many of its sessions a full runner holds: the folder's grey clock while nothing runs there.
    var capacityHeld: Int = 0
    var shortcut: Int? = nil
    var runnerOnHover: Bool = false
    /// A multi-machine workspace's "· 2 machines"; the iPhone drawer and iPad sidebar leave it off with the runner.
    var showsMachineCount: Bool = true
    /// The Mac's hover line for the row (what its next session starts on, and where). It sits on the
    /// row's words only: a `.help` around the whole row outranks the corner badge's and the routing
    /// warning's own, so hovering them showed this line instead of their reason.
    var hint: String? = nil
    @Environment(AppModel.self) private var app
    @State private var hovering = false

    #if os(macOS)
    /// The web's `.tp-item` gap, `.tp-workspace-runner` ink and `.tp-workspace-shortcut` size.
    private static var iconGap: CGFloat { OrbitTokens.Space.sidebarRowGap }
    private static var machineFont: Font { .orbitSidebarLabel }
    private static let machineInk = OrbitTokens.Palette.text3
    private static var shortcutFont: Font { .orbitShortcutHint }
    #else
    private static let iconGap: CGFloat = 12
    private static let machineFont: Font = .orbitMeta
    private static let machineInk = Color.secondary
    private static let shortcutFont: Font = .orbitMeta
    #endif

    /// This workspace's managed runner, when it runs on it: the shared short state (Asleep, Waking
    /// up…, Ready…) in place of the heartbeat's Offline (D4).
    private var managed: ManagedRunnerRow? {
        ManagedRunnerLogic.row(runnerID: agent.recommendedRunnerID, status: app.managedRunner?.status(for: agent.recommendedRunnerID), l10n: l10n)
    }

    var body: some View {
        let managedRow = managed
        let warning = agent.machineRoutingWarning(wakeableRunnerID: app.managedRunner?.status?.runnerId, l10n: l10n)
        // The heartbeat's offline reading is not said of a managed runner: its shared state is.
        let offlineNow = offline && managedRow == nil
        let status = WorkspaceNavigationStatusLogic.resolve(
            waiting: waiting, running: running, runnerOffline: offlineNow)
        #if os(macOS)
        let runningDot = running && !offlineNow && !diskHeld
        let runningSpinner = false
        #else
        let runningDot = false
        let runningSpinner = status == .running
        #endif
        HStack(spacing: Self.iconGap) {
            WorkspaceFolderIcon(selected: selected, offline: offlineNow, running: runningDot, diskHeld: diskHeld,
                                waiting: running ? 0 : capacityHeld,
                                waitingHint: QueuedCapacity.waitingMarkHint(capacityHeld, machine: runnerLabel, l10n: l10n),
                                cloud: RunnerPageFormat.isManaged(agent.recommendedRunnerID, managedRunnerID: app.managedRunner?.status?.runnerId),
                                managed: managedRow, runnerLabel: runnerLabel)
            HStack(spacing: 0) {
                workspaceName
                    .help(hint ?? "")
                disabledBadge
                if let warning {
                    Image(systemName: "exclamationmark.circle")
                        .font(.orbitMeta)
                        .foregroundStyle(.orange)
                        .padding(.leading, 4)
                        .accessibilityLabel(warning)
                        .help(warning)
                }
                if showsMachineCount, let count = agent.machineCountLabel(l10n) {
                    Text(" · \(count)")
                        .font(Self.machineFont)
                        .foregroundStyle(Self.machineInk)
                        // One line, and it gives way before the name does, as the web's runner label.
                        .lineLimit(1)
                        .help(hint ?? "")
                } else if !runnerLabel.isEmpty && (!runnerOnHover || hovering) {
                    Text(" · \(runnerLabel)")
                        .lineLimit(1)
                        .foregroundStyle(Self.machineInk)
                        .layoutPriority(runnerOnHover ? 3 : 0)
                        .help(hint ?? "")
                }
            }
            Spacer(minLength: 6)
            if case .needsYou(let count) = status {
                NeedsYouCountCapsule(count: count)
            } else if runningSpinner {
                // Same reading as the session row's cue: background work stays neutral so the
                // amber count above is the only thing in this column asking for you.
                SpinnerGlyph(color: .secondary)
                    .accessibilityLabel(l10n.t(OrbitL10n.Common.sessionRunning))
            } else if let managedRow, managedRow.kind != .available, !running {
                Text(managedRow.label)
                    .font(.orbitMeta)
                    .foregroundStyle(managedRow.ink)
                    .lineLimit(1)
                    .accessibilityLabel(managedRow.detail.map { "\(managedRow.label) — \($0)" } ?? managedRow.label)
            } else if let shortcut {
                Text("⌘\(shortcut + 1)")
                    .font(Self.shortcutFont).monospacedDigit()
                    #if os(macOS)
                    // Bare text, like a menu's key equivalent: nine filled pills outshout the names.
                    // OrbitTokens is macOS-only; only the Mac's sidebar passes a shortcut.
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    #endif
            }
        }
        #if os(macOS)
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
        #endif
    }

    private var workspaceName: some View {
        Text(agent.name)
            .lineLimit(1)
            .foregroundStyle(.primary)
            .layoutPriority(2)
    }

    @ViewBuilder
    private var disabledBadge: some View {
        if agent.enabled == false {
            Text(l10n.t(OrbitL10n.Sessions.listDisabledBadge))
                .font(.orbitMeta)
                .padding(.horizontal, 5)
                .padding(.vertical, 1)
                .background(.quaternary, in: Capsule())
                .padding(.leading, 6)
                .fixedSize()
        }
    }
}

/// The amber count in a drawer row's trailing slot: how many things under the row wait on you — a
/// Workspace's sessions, a project's owner items. One view, so the two lists draw it alike.
struct NeedsYouCountCapsule: View {
    @Environment(\.l10n) private var l10n
    let count: Int

    #if os(macOS)
    /// The web's `.tp-count.needs-you`: 12 semibold, `--warning` on `--warning-bg`.
    private static var font: Font { .orbitShortcutHint }
    private static let ink = OrbitTokens.Palette.warning
    private static let fill = OrbitTokens.Palette.warningBg
    #else
    private static let font: Font = .orbitMeta
    private static let ink = Color.orange
    private static let fill = Color.orange.opacity(0.15)
    #endif

    var body: some View {
        Text("\(count)")
            .font(Self.font.weight(.semibold))
            .monospacedDigit()
            .foregroundStyle(Self.ink)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(Self.fill, in: Capsule())
            // Its ideal width, always: a row's long preview line otherwise squeezes the digit
            // out and leaves an empty amber disc.
            .fixedSize()
            .accessibilityLabel(l10n.t(OrbitL10n.Common.waitingForYou, ["count": .number(count)]))
    }
}

/// How this list's rows navigate — a fact about the container the list is in, not about the rows
/// (they are the same rows in both shells; see `SessionListRow`).
enum SessionRowNavigation {
    /// Three-column (macOS / iPad regular): `.tag(id)`, and the `List`'s selection — a projection of
    /// the section's stack — fills the detail pane that is always on screen.
    case selection
    /// Compact (iPhone): the row is a `Button` that pushes its own destination (`AppModel.push`) —
    /// the frame the three-column shell would have selected. A plain `List` in a `NavigationStack`
    /// doesn't take selection taps at all in non-edit mode, so a `.tag`-only row there is a row
    /// that cannot be opened.
    case push
}

/// Content (middle) column for the Agents section: the selected agent's sessions, with a toolbar
/// gear to edit the agent. Selecting a session drives the console in the detail column.
struct AgentContentColumn: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app
    /// How this column's rows navigate. Defaults to the three-column shape, which is what the
    /// split shells want; the compact shell (whose stack knows its own pushes) passes `.push`.
    var rowNavigation: SessionRowNavigation = .selection
    /// The session-list search field's text — owned by the column because the field is declared on
    /// the column root (see `body`). macOS carries it too but never shows a field: its window
    /// searches from the ⌘K palette instead.
    @State private var searchQuery = ""
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #endif
    var body: some View {
        @Bindable var app = app
        // Both branches in one `Group` so the search field below can be declared on the column root
        // *unconditionally*. It used to hang off `AgentPanes`' list — inside the `if let` — which
        // left it missing on any column born on the placeholder branch: at cold launch the workspace
        // list is still loading (`AppModel.loadAgentsThenLand` resolves the landing agent only after
        // the fetch), so this column first appears on its placeholder branch, and the search bar UIKit
        // installs on the column's navigation item at that first configuration simply wasn't there to
        // install. Swapping the branch in afterwards doesn't add one — which is why the field stayed
        // gone (scrolling to the top didn't bring it back) until you left the section and came back,
        // rebuilding the column with the workspace already resolved. Declared here it exists from the
        // column's first breath, in either branch.
        Group {
            #if os(iOS)
            // A wide shell's session column has no stack of its own (§3.3), so a folder is the page
            // this *column* draws: entering one replaces the workspace's list here, with the
            // folder's page carrying the column's own back button, while the detail pane beside it
            // goes on following the selected session. A phone never reads this — its folder page is
            // a frame the compact stack pushes (`CompactSections`). A project's sessions never take
            // this column's place: they sit in a column at the conversation's right edge
            // (`AgentConsoleDetail`), as on the Mac and web desktop.
            //
            // `rowNavigation == .selection`: a phone's folder frame is at the bottom of its stack
            // too, so without it this root swapped its list for a hidden copy of the pushed folder
            // page, and the list came back from Back rebuilt, scrolled to the top.
            if let address = app.folderColumn, rowNavigation == .selection {
                SessionFolderPage(address: address, rowNavigation: rowNavigation, searchQuery: $searchQuery)
            } else {
                workspaceList
            }
            #else
            // On the Mac, a project's sessions page stands in a right-hand column beside the
            // conversation (`AgentConsoleDetail`), never replacing the workspace's session list —
            // matching web desktop (owner 2026-11-11). Folders stay inside `AgentPanes`
            // (`workspaceList`) so they reuse the exact same macOS list header, New session,
            // search, multi-select and sections.
            workspaceList
            #endif
        }
        #if os(iOS)
        // Search, in the list rather than over it. Until it existed the list was only searchable from
        // inside the drawer (or ⌘K, which needs a keyboard), so it looked like it had none.
        //
        // On the phone (iOS 26) the field sits in the bottom toolbar, where a thumb reaches it, and
        // gets out of the way while the list is read downward: `revealsBottomSearchOnScroll` on
        // `AgentPanes`' list hides it on the way down and brings it back on the way up, at the top
        // and at the end (`BottomSearchReveal`). The owner picked that over the drawer below, which
        // spent 60pt of the phone's header on a field that never left; New session stays in the bar.
        //
        // The iPad's column, and phones before iOS 26 (which draw no bottom search field), keep the
        // drawer. `.navigationBarDrawer` is what keeps the field *below* the bar's own content instead
        // of over it — the system owns that layout, which a hand-placed bar can't do. `.always`, and
        // this is the second time it has won: the list below carries `.refreshable`, and on iOS 26
        // the two disagree about where the drawer's 60pt goes.
        //
        // Measured on an iOS 26.2 simulator (the `.ios-probe/` probe on the
        // `orbit/loading-c855b1-shots` branch; frames in window coordinates). Every bottom edge here
        // was taken while the page still drew an inline title above the field, so with that title
        // gone the whole arrangement sits a title-line higher; what the numbers decide is the
        // *relative* order (field inside the bar, control below it), which is unchanged. Under
        // `.automatic` the navigation bar grows to 62–236 and the field is drawn at its bottom
        // (176–236), while the
        // refresh control still takes the band above it (116–176) — so the pull that reveals the
        // field draws the spinner *in the bar*, which on the phone that reported this is the field
        // itself. Under `.always` the bar is 62–176, the field 116–176 *inside* it, and the control
        // 176–236: below both, like Mail's. Every other spelling measures identically —
        // `.searchable` on the list instead of here, `.searchPresentationToolbarBehavior
        // (.avoidHidingContent)`, `.refreshable` hoisted to the column root, the list's top
        // safe-area inset removed.
        //
        // β96 also tried keeping `.automatic` and moving the *spinner* instead: clearing the
        // control's tint (which does hide the glyph — it hangs off a zero-height row inside the
        // list, since a `.background` is attached outside the collection view and reaches no scroll
        // view at all) and drawing an indicator of our own in the band below the field. It works,
        // and it leaves the header with a void: that band is the refresh control's own 60pt, which
        // `.refreshable` reserves whether or not a search field exists (`bare` 116 → `bareRefresh`
        // 176), while a drawer with no refresh control reserves nothing (`.automatic` and `.always`
        // both 176 without it). A resident field below that band reads as chrome; a field floating
        // above it reads as a hole under the field — which is how it was reported. So: `.always`,
        // and the 56pt a scrolling-away field would give back is what the header pays to read right.
        // (The field is declared on the column root, so it also exists from that column's first
        // breath in either mode.) Typing searches the server (every workspace, scope and message
        // text); the hits replace the list's sections until the field is cleared (see `AgentPanes`).
        .sessionListSearch(text: $searchQuery,
                           fromBottom: SessionListPresentation.resolve(
                               isCompactWidth: horizontalSizeClass == .compact).searchesFromBottom)
        // The query outlives `AgentPanes`' rebuild on a workspace switch (`.id(a.id)`), and a switch
        // keeps it: search mode ends only at the field's close button, and the hits span every
        // workspace anyway.
        #endif
    }

    /// The workspace's session list — or the placeholder that stands in for it while the workspace
    /// list loads, fails, or nobody has picked one. Split out of `body` so the iOS branch can put a
    /// folder's page in front of it without repeating either (see `body`).
    @ViewBuilder private var workspaceList: some View {
        @Bindable var app = app
        #if os(macOS)
        let targetAgentID = app.folderColumn?.agentID ?? app.selectedAgentID
        #else
        let targetAgentID = app.selectedAgentID
        #endif
        if let agents = app.agents, let id = targetAgentID, let a = agents.agent(id) {
            AgentPanes(agents: agents, agent: a, selectedSessionID: $app.selectedAgentSessionID,
                       searchQuery: $searchQuery, rowNavigation: rowNavigation)
                .id(a.id)
                #if os(iOS)
                // No title, on either width: the bar's workspace switcher (see the toolbar
                // below) moved out of the title slot and into the leading one, and a title left
                // behind would draw a second copy of the same name in the centre. `.inline`
                // stays even with nothing to draw — a page with no title still reserves the
                // *large* title band without it, the trap `ConsoleView` documents on its own
                // page. One deliberate cost: a pushed page's back label is the previous page's
                // title, so the console and the draft now read "Back" instead of the workspace
                // name. (macOS keeps its title: its toolbar is its own layout and nothing there
                // moved.)
                .navigationBarTitleDisplayMode(.inline)
                #else
                .navigationTitle(a.name)
                #endif
        } else {
            Group {
                switch app.agents?.listPresentation {
                case .loading?:
                    if app.launchSnapshotRestoring {
                        Color.clear
                    } else {
                        ProgressView()
                    }
                case .failed?:
                    // Offline the sidebar has nothing to pick and the launch landing is still waiting
                    // on a list that answers, so say the fetch failed rather than "Select a workspace".
                    // Retry is under the words: at the bottom of the page a phone's search field takes its taps.
                    ContentUnavailableView {
                        Label(l10n.t(OrbitL10n.Sessions.listWorkspacesFailed), systemImage: "wifi.exclamationmark")
                    } description: {
                        Text(app.agents?.localizedErrorText(l10n) ?? l10n.t(OrbitL10n.Sessions.listRequestFailed))
                    } actions: {
                        Button(l10n.t(OrbitL10n.Common.retry)) { Task { await app.loadAgentsThenLand() } }
                            .buttonStyle(.bordered)
                    }
                case .content? where app.launchLandingPending, .empty? where app.launchLandingPending:
                    // The workspaces are in but the landing isn't: it waits for the rest of the
                    // workspace fetch (runners, providers, pools), and asking for a pick it is about
                    // to make is the "Select a workspace" a cold launch used to flash.
                    ProgressView()
                case .empty?:
                    // Nothing to pick: a workspace is made by the session that needs one (board rule 11).
                    ContentUnavailableView {
                        Label(MachineSetupCopy.noWorkspacesYet(l10n), systemImage: "folder")
                    } description: {
                        Text(MachineSetupCopy.noWorkspacesDetail(l10n))
                    } actions: {
                        // Not beside a machine's new session page, which is that session already.
                        if app.machineDraftRunnerID == nil {
                            Button(MachineSetupCopy.startASession(l10n)) { app.newSessionInCurrentAgent() }
                                .buttonStyle(.bordered)
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                default:
                    ContentUnavailableView(l10n.t(OrbitL10n.Sessions.listSelectWorkspace), systemImage: "folder",
                                           description: Text(l10n.t(OrbitL10n.Sessions.listSelectWorkspaceDetail)))
                }
            }
            #if os(iOS)
            // With no workspace there is nothing to search, and a field at the bottom keeps taking taps for a moment
            // after a page is pushed over it: a new account's first tap on Skip for now was lost to it.
            .toolbar(app.agents?.listPresentation == .empty ? .hidden : .automatic, for: .bottomBar)
            #endif
        }
    }
}

struct AgentPanes: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var app
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    #else
    @Environment(\.macSidebarCollapsed) private var macSidebarCollapsed
    #endif
    let agents: AgentsModel
    let agent: Agent
    @Binding var selectedSessionID: String?
    /// The search field's text. The field itself lives on `AgentContentColumn` (which is why this is
    /// a binding and not local state — see the comment on that column's `body`).
    @Binding var searchQuery: String
    /// How the rows navigate — see `SessionRowNavigation`. Passed down from the column, which got it
    /// from the shell that put this list in a container.
    let rowNavigation: SessionRowNavigation
    /// Open / Completed / Trash: the workspace's, shared with its folders' pages (`AppModel.sessionListView`).
    private var view: SessionView {
        get {
            #if os(iOS)
            if let covered { return covered.view }
            #endif
            return app.sessionListView(for: agent.id)
        }
        nonmutating set { app.setSessionListView(newValue, for: agent.id) }
    }
    private var viewSelection: Binding<SessionView> {
        Binding(get: { view }, set: { next in
            view = next
            #if os(macOS)
            if next == .trash, let folder { app.leaveFolder(folder.folderID) }
            #endif
        })
    }
    /// The folder this list is narrowed to on macOS (iOS pushes / swaps in `SessionFolderPage`).
    private var folder: SessionFolderAddress? {
        #if os(macOS)
        guard let address = app.folderColumn, address.agentID == agent.id else { return nil }
        return address
        #else
        nil
        #endif
    }
    private var currentFolder: SessionFolder? {
        guard let folder else { return nil }
        return app.sessionFolders.first { $0.id == folder.folderID }
    }
    private var folderTitle: String {
        guard folder != nil else { return agent.name }
        return currentFolder?.name ?? l10n.t(OrbitL10n.Sessions.folderFolder)
    }
    private var folderEmptyTitle: String {
        l10n.t(view.isDrawnAsOpen ? OrbitL10n.Sessions.folderNothing
               : view == .completed ? OrbitL10n.Sessions.folderNoneCompleted : OrbitL10n.Sessions.folderNoneTrash)
    }
    @State private var showSettings = false
    #if os(iOS)
    /// Needs you rows waiting on work that reached the branch without the owner's confirmation, by
    /// session: those items, read from the project, drawn as their card under the row.
    @State private var landedRows: [String: [ProjectOpenItemRow]] = [:]
    /// The item an Accept from that card is on its way for, and the last refusal, by item.
    @State private var acceptingLanded: String?
    @State private var landedRefusals: [String: String] = [:]
    #endif
    #if os(macOS)
    /// Rows picked with Shift/⌘-click, when more than one is (docs/mocks/session-multi-select-trash). One
    /// picked row is simply the open one (`selectedSessionID`); see `listSelection`.
    @State private var picked: Set<String> = []
    @State private var confirmPurgePicked = false
    @State private var confirmEmptyTrash = false
    /// Picked rows a Complete would withdraw waiting questions from, while the list asks first.
    @State private var completeWithdrawing: Set<String> = []
    @State private var confirmCompletePicked = false
    @State private var backHovering = false
    #endif
    /// The row whose "Tags…" action was tapped — drives the tag picker sheet. Owned by the list (not
    /// the row's context menu) so the sheet presents reliably.
    @State private var taggingSession: Session?
    /// The tag filter chip selection (a tag id), or nil for "All" (iOS list only).
    @State private var tagFilter: String?
    /// Whether the iOS list is grouped by tag instead of by recency (iOS list only).
    @State private var groupByTag = false
    #if os(iOS)
    /// What came back for the current query. The list searches in place — the hits replace its
    /// sections — rather than opening the palette sheet over the very list you're looking at.
    @State private var hits: [SessionSearchHit] = []
    /// The query `hits` came from — what their snippets are highlighted against, so highlighting
    /// can't run ahead of the results while typing.
    @State private var hitsQuery = ""
    @State private var contentSearched = true
    @State private var searching = false
    /// Which row's circle swipe actions are out (iOS 26 — see `RowSwipeState`).
    @State private var rowSwipe = RowSwipeState()
    #endif
    /// The row whose Share was tapped — drives the share panel, owned by the list for the same
    /// reason as `taggingSession`. Share is iOS's row action (`SessionRow`), so on the Mac it is
    /// never set and has no panel.
    @State private var sharingSession: Session?
    /// The row whose Move was tapped — drives the Move panel, list-owned like the two above.
    @State private var movingSession: Session?
    /// A row being dragged onto one of the folder rows (the Mac's shortcut for Move, see `SessionFolderDrop`).
    @State private var drag = SessionDragState()
    /// The folder whose Rename… was tapped — on a folder row's long-press menu (the folder page's
    /// ⋯ raises the same question through the same modifier). List-owned like the sheets above.
    @State private var renamingFolder: SessionFolder?
    /// The folder whose Delete Folder… was tapped, held the same way.
    @State private var deletingFolder: SessionFolderDeletion?
    /// New Folder… (§3.4) — in the ≡ menu on iOS, the window toolbar on the Mac — and the prompt it
    /// opens: its draft, and why the last one failed (a name the workspace already has, in words).
    @State private var namingFolder = false
    @State private var newFolderDraft = ""
    @State private var newFolderFailure: String?
    /// Whether the Pinned section is folded to its header. Stored rather than view
    /// state: this pane is rebuilt per workspace (`.id(a.id)`), so @State would unfold it on every
    /// switch, and on every launch.
    @AppStorage("sessionList.pinnedCollapsed") private var pinnedCollapsed = false
    /// Whether the Needs you section is folded to its header, stored for the same reason.
    @AppStorage("sessionList.needsYouCollapsed") private var needsYouCollapsed = false
    /// The last grouping drawn and its inputs (see `body`).
    @State private var listingMemo = SessionListingMemo<SessionListGrouping>()
    #if os(macOS)
    /// The same for each folder opened in place.
    @State private var openFolderMemos = OpenFolderMemos()
    /// The open folder whose row is held under the list's head while its rows scroll.
    @State private var pinnedFolder = MacPinnedFolder()
    #endif
    #if os(iOS)
    /// The phone's stack leaves this list mounted under a pushed page (a conversation, a folder's
    /// page), and Settings' sheet leaves it mounted under the sheet: `liveRowCues` is false then.
    @Environment(\.liveRowCues) private var liveRowCues
    /// Set while the list shows through a cover being pulled away. An interactive swipe back brings
    /// it on screen (`onAppear`) before the stack pops, while `liveRowCues` still says covered.
    @State private var uncovering = false
    /// Everything else the body reads off the models, held with the grouping while covered.
    @State private var heldReadings = SessionListReadings<Readings>()

    /// What the body reads off the models besides the grouping. Any one of them read in a covered
    /// body keeps the body subscribed to its model, and every session event would then run the body
    /// and re-diff the hidden list again, so a covered body reads these and nothing else.
    private struct Readings {
        var view: SessionView
        var sessions: [Session]
        var sessionsLoading: Bool
        var listEnd: SessionListEnd?
        var tags: [SessionTag]
        var workspaceHasFolders: Bool
        var focusRequest: Int
        var openListStatus: OpenListFreshness.Status?
    }

    private var freshReadings: Readings {
        let scope = listScope(app.sessionListView(for: agent.id))
        return Readings(view: scope.view, sessions: agents.agentSessions,
                        sessionsLoading: agents.isLoading(scope), listEnd: agents.listEnd(scope), tags: app.sessionTags,
                        workspaceHasFolders: app.sessionFolders.contains { $0.workspaceId == agent.id },
                        focusRequest: app.sessionListFocusRequest, openListStatus: app.openListStatus)
    }

    /// Whether the list is on screen. The phone's stack is the only place it is covered; iPad's
    /// columns never set `liveRowCues`, and the Mac's version of it follows the window, so the Mac
    /// never holds anything.
    private var listShowing: Bool { liveRowCues || uncovering }

    /// The readings a covered list draws from. Nil while it shows: the body reads the models then.
    private var covered: Readings? { listShowing ? nil : heldReadings.current }
    #else
    private var listShowing: Bool { true }
    #endif
    private var paneSessions: [Session] {
        #if os(iOS)
        if let covered { return covered.sessions }
        #endif
        return agents.agentSessions
    }
    private var sessionsLoading: Bool {
        #if os(iOS)
        if let covered { return covered.sessionsLoading }
        #endif
        return agents.isLoading(listScope(view))
    }
    private var listEnd: SessionListEnd? {
        #if os(iOS)
        if let covered { return covered.listEnd }
        #endif
        return agents.listEnd(listScope(view))
    }
    /// The list this pane shows in `view`, and how it is read.
    private func listScope(_ view: SessionView) -> SessionListScope {
        SessionListScope(agentID: agent.id, view: view, folderID: folder?.folderID,
                         byTag: tagFilter != nil || groupByTag, whose: app.accounts.sessionScope)
    }
    /// Whether the workspace's list has no row to draw. A list read as pages may hold folder rows alone.
    private func isEmptyList(_ listing: SessionFolderListing) -> Bool {
        guard listScope(view).isPaged else { return paneSessions.isEmpty }
        return listing.sessions.isEmpty && listing.folders.allSatisfy { $0.sessionCount == 0 }
    }
    private var sessionTags: [SessionTag] {
        #if os(iOS)
        if let covered { return covered.tags }
        #endif
        return app.sessionTags
    }
    private var sessionListFocusRequest: Int {
        #if os(iOS)
        if let covered { return covered.focusRequest }
        #endif
        return app.sessionListFocusRequest
    }
    // Set true when the composer hands ↑/↓ back on Escape, so the session list can be arrow-navigated
    // without a click; the binding also tracks click-to-focus.
    @FocusState private var listFocused: Bool

    var body: some View {
        // The column is the session list with its Open / Completed / Trash scope over it (macOS: a
        // top inset; regular iPad: the same picker in its refresh-safe top inset). The scope used to
        // ride the window toolbar's centre on the Mac, where it sat over the detail pane and read as
        // a control of the conversation rather than of this list. New session stays in the toolbar.
        //
        // The selection is for the three-column shape only: it is what fills the detail pane beside
        // this column. Compact's rows push their own pages onto the section's `NavigationStack`, so
        // there the List has nothing to select (and in a plain stack wouldn't respond to a tap).
        // The grouping runs only when what it is computed from changed (`SessionListingMemo`): the
        // body re-runs on a selection, a pop back to the list or a focus request, none of which
        // moves a row. The list's closures, which SwiftUI also runs on its own as rows scroll in,
        // read these rather than regrouping the account's sessions each time.
        //
        // While a page covers the list (`listShowing`), neither the grouping nor anything else is
        // read off the models: both hand back what they held, and the hidden list stops regrouping
        // and re-diffing on every session event. The pass that shows it again reads and regroups once.
        #if os(iOS)
        // Before anything below asks for `covered`.
        let _ = heldReadings.value(showing: listShowing) { freshReadings }
        #endif
        let grouping = listingMemo.value(for: listInputs, showing: listShowing, compute: Self.grouping)
        let folderListing = grouping.folderListing
        let timeSections = grouping.timeSections
        let projectRows = grouping.projectRows
        let projectMarks = grouping.projectListing.marks
        ScrollViewReader { scrollProxy in
        List(selection: listSelection) {
            // Recency sections (Pinned / Today / Yesterday / 2–7 days ago / …), as web's list draws
            // them, on every platform. Bucketing is the pure, tested `SessionTimeGrouping`.
            // Optional "By Tag" grouping (one Section per tag + Untagged) or the default recency
            // sections; the tag filter chip narrows either. Both are the pure, tested OrbitKit
            // groupers over the same console-sorted, tag-filtered list (`shownSessions`).
            #if os(iOS)
            if isSearching {
                searchResults
            } else if groupByTag {
                ForEach(SessionTagGrouping.sections(shownSessions)) { section in
                    tagGroupSection(section)
                }
            } else {
                groupedSections(folderListing: folderListing, timeSections: timeSections,
                                projectRows: projectRows, projectMarks: projectMarks)
            }
            #else
            if groupByTag {
                ForEach(SessionTagGrouping.sections(folderListing.sessions)) { section in
                    tagGroupSection(section)
                }
            } else {
                groupedSections(folderListing: folderListing, timeSections: timeSections,
                                projectRows: projectRows, projectMarks: projectMarks)
            }
            #endif
            if !isSearching, let listEnd {
                SessionListEndRow(agents: agents, end: listEnd).id(listEnd)
            }
        }
        .orbitRevealSurface()   // macOS: reveal the unified `orbitSurface`
        .orbitListSelectionByRows()   // macOS: the rows draw the web's brand-tint selection (`SessionListRow`)
        .sessionDragScrollHost(drag)
        #if os(macOS)
        .rememberMacScrollPosition(
            key: "sessions|\(agent.id)|\(view.rawValue)|\(folder?.folderID ?? "")",
            selectionToken: selectedSessionID
        )
        #endif
        // Plain style on both platforms so sections read as light headers over full-width rows
        // (no macOS inset section dividers, no iOS inset-grouped cards).
        .listStyle(.plain)
        .softTopEdgeEffect()
        #if os(iOS)
        .rowSwipeList(rowSwipe)
        // A covered list starts showing before `liveRowCues` says so: an interactive swipe back
        // brings it on screen while the page above is still on the stack. It reads the models again
        // from then on, so the rows sliding in are current ones. A swipe abandoned halfway covers
        // it again (`onDisappear`), and the stack moving either way starts over from `liveRowCues`.
        .onAppear { if !liveRowCues { uncovering = true } }
        .onDisappear { uncovering = false }
        .onChange(of: liveRowCues) { _, _ in uncovering = false }
        // The phone's search field, in the bottom toolbar, gets out of the way while the list is read
        // downward (see the column's `sessionListSearch`).
        .revealsBottomSearchOnScroll(query: searchQuery, enabled: listPresentation.searchesFromBottom)
        #endif
        .focused($listFocused)
        .onChange(of: sessionListFocusRequest) { _, _ in listFocused = true }
        // A session opened by id puts this list on its folder's page only where this list would
        // draw the folder's row; the model asks (`AppModel.folderForOpening`).
        .onChange(of: listShowsFolders, initial: true) { _, shows in app.sessionListShowsFolders = shows }
        #if os(macOS)
        .environment(\.orbitListRowHorizontalInset, OrbitTokens.Space.sessionColGutter)
        // ↑ / ↓: step through the visible session list from anywhere outside editable text inputs,
        // modals, and other tables — matching web's WorkspaceView.stepSession.
        .onMacSessionListArrowStep(
            isEnabled: {
                rowNavigation == .selection
                    && !app.searchOpen
                    && !app.settingsPresented
                    && app.selectedSection == .agents
                    && app.guestSessionID == nil
                    && app.machineDraftRunnerID == nil
            },
            onStep: { stepSession($0, proxy: scrollProxy) }
        )
        #endif
        .overlay {
            if isSearching {
                #if os(iOS)
                // Only once a search has actually answered: `hitsQuery` is empty until the first
                // response lands, and holding the empty state back over that gap (and over every
                // later keystroke, via `searching`) keeps "No matches" from flashing at someone
                // who is still typing.
                if hits.isEmpty && !searching && !hitsQuery.isEmpty {
                    ContentUnavailableView(l10n.t(OrbitL10n.Sessions.listNoMatches), systemImage: "magnifyingglass",
                                           description: Text(l10n.t(OrbitL10n.Sessions.listNothingMatches, ["query": .text(hitsQuery)])))
                }
                #endif
            } else if folder != nil, folderListing.sessions.isEmpty, !sessionsLoading {
                if let activeTag = sessionTags.first(where: { $0.id == tagFilter }) {
                    ContentUnavailableView {
                        Label(l10n.t(OrbitL10n.Sessions.listNoneTagged, ["tag": .text(activeTag.name)]), systemImage: "tag")
                    } actions: {
                        Button(l10n.t(OrbitL10n.Sessions.listClearFilter)) { tagFilter = nil }
                    }
                } else {
                    ContentUnavailableView(folderEmptyTitle, systemImage: "folder")
                }
            } else if folder == nil, tagFilter != nil, folderListing.sessions.isEmpty, !sessionsLoading {
                ContentUnavailableView {
                    Label(l10n.t(OrbitL10n.Sessions.listNoneWithThisTag), systemImage: "tag")
                } actions: {
                    Button(l10n.t(OrbitL10n.Sessions.listClearFilter)) { tagFilter = nil }
                }
            } else if folder == nil, isEmptyList(folderListing) {
                #if os(iOS)
                // No list saved yet (a fresh install, a new account): grey rows where the sessions
                // will be, while the title's line says "Loading sessions…" (board 02 ④).
                if sessionsLoading && view == .open {
                    SessionListPlaceholder()
                } else {
                    emptyList
                }
                #else
                emptyList
                #endif
            }
        }
        #if os(iOS)
        // Pull-to-refresh reloads the current agent + scope's sessions on demand (matching the
        // Open/Tasks/Runners lists). The pull control shows its own spinner, so reload *without*
        // `reset:` to update the rows in place rather than blanking the list mid-gesture.
        .refreshable {
            await agents.loadSessions(listScope(view))
        }
        // Typing in the column's search field (declared on `AgentContentColumn`) searches the server —
        // every workspace, scope and message text — and the hits show here in place of the sections;
        // clearing the field restores them.
        .task(id: searchQuery) { await runSearch() }
        // Regular iPad keeps the lifecycle scope visible instead of burying it in the filter menu.
        // It lives below the inline title/search chrome and stays fixed while the rows scroll. The
        // compact iPhone list keeps the existing icon-menu scope switcher and pays no extra height.
        // What waits on you is noticed by the toast host, once (docs/mocks/needs-you-capsule/12-once).
        //
        // Not a bare `.safeAreaInset`: on iOS 26 the pull's spinner hangs under the navigation
        // bar, in the band these sit in, and a pull drew it over the needs-you bar; the modifier
        // keeps these put and the spinner under them, pull and refresh alike, and puts the list
        // back at its top when a refresh leaves it just past there (see `topInsetClearOfRefresh`).
        // Also tried on the iOS 26.5 simulator and dropped: the bands stacked above the list
        // instead (the pull pushed them down 60pt and no spinner showed), `.safeAreaBar` (the list
        // would no longer pull, nor stay scrolled), and the needs-you bar as the list's first row
        // (it scrolls away, and a finished refresh left the list settled with it half under the
        // navigation bar).
        .topInsetClearOfRefresh {
            if listPresentation.showsPersistentScope {
                VStack(spacing: 0) {
                    scopePicker
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                    if app.accounts.team != nil { whoseBar.padding(.horizontal, 12).padding(.bottom, 8) }
                    Divider()
                }
                .background(.bar)
            } else if app.accounts.team != nil {
                whoseBar.padding(.horizontal, 16).padding(.vertical, 6).background(.bar)
            }
        }
        #endif
        // Reload when the list read changes: the agent, the view and, in Completed and All, the folder
        // and whether it is by tag (one key so a fast switch coalesces), so
        // external changes (new sessions, status transitions made from the web) show up without
        // reopening the agent. The task is bound to this pane's lifetime: switching agent/view
        // cancels and restarts it.
        //
        // Only Completed / Trash poll for themselves. Open is served by `AppModel`'s shared snapshot
        // (`AgentsModel.applyOpenSnapshot`), which the control-plane stream updates per event and a
        // 4s tick backstops — the same freshness this loop provided, minus a second full fetch of
        // the identical payload on an independent timer. That duplicate mattered most exactly when
        // the list was busiest: with several sessions running, the two cadences interleaved into a
        // near-continuous stream of whole-list decodes and list diffs.
        //
        // Completed / Trash read a page of a list the server builds whole on every read, so their
        // poll follows the control stream (`ViewPoll`): a row joining or moving in them is read a
        // second later, otherwise once a minute while the stream is live; while it is down, after
        // 15 s, then 30, 60 and every 120 s (`SessionListPage.streamDown`), and once when it is back;
        // never while the app cannot be seen (docs/list-freshness-design.md §4 R6).
        .task(id: listScope(view).source) {
            await agents.loadSessions(listScope(view), reset: true)
            #if os(macOS)
            await loadOpenFolders()
            #endif
            await app.projects?.load()
            guard !listScope(view).isAppOpen else { return }
            await ViewPoll.run(app, every: 4, streamDown: SessionListPage.streamDown, hints: { app.lifecycleHints }) {
                await agents.loadSessions(listScope(view))
                #if os(macOS)
                await loadOpenFolders()
                #endif
            }
        }
        #if os(macOS)
        // The list heads itself as the web's does: name, view menu, New session, search (`macListHeader`).
        // No window-toolbar items: New session, the view menu (with New Folder… and the workspace's settings)
        // and search are that head's, where the web has them.
        // -7: the plain List's own top inset, which the web's list does not have, so the first day heading sits
        // 37.5 under the search field's middle as the web's (parity runs 48482277262 and 48490407608).
        .background(pinnedFolderHost(folderListing.folders))
        .safeAreaInset(edge: .top, spacing: -7) { macListHeader(holding: folderListing.folders) }
        // Picked rows act through a picked row's own menu too (`SessionRow`).
        .environment(\.sessionPick, pickedSessionIDs.isEmpty ? nil : SessionPick(ids: pickedSessionIDs, act: runPicked))
        // Delete (⌫) runs the bar's red button on the picked rows; Esc lets go of them, or folds
        // the right-hand project sessions column when nothing is multi-selected.
        .onDeleteCommand { if !pickedSessionIDs.isEmpty { runPicked(view == .trash ? .purge : .trash) } }
        .onExitCommand {
            if !picked.isEmpty {
                picked = []
            } else if app.macProjectColumnAddress != nil {
                app.setMacProjectColumnFolded(true)
            }
        }
        .onChange(of: view) { _, _ in picked = [] }
        .onChange(of: folder, initial: true) { _, next in
            picked = []
            tagFilter = nil
            groupByTag = false
            if let next, app.sessionListView(for: agent.id) != next.view {
                app.setSessionListView(next.view, for: agent.id)
            }
        }
        .onChange(of: selectedSessionID) { _, _ in if !picked.isEmpty { picked = [] } }
        // The rows in on-screen order, for opening the next one after the open session is
        // completed or trashed (`AppModel.leaveIfOpen`), as web does.
        .onChange(of: leaveOrder, initial: true) { _, order in app.listedSessionOrder = order }
        .onChange(of: finishedProjects, initial: true) { _, rows in app.listedFinishedProjects = rows }
        .orbitConfirmation(l10n.t(OrbitL10n.Sessions.listDeleteCountTitle, ["count": .number(pickedSessionIDs.count)]), isPresented: $confirmPurgePicked) {
            Button(l10n.t(OrbitL10n.Sessions.listDeletePermanently), role: .destructive) {
                let ids = pickedSessionIDs
                picked = []
                app.purgeSessions(ids)
            }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: {
            Text(l10n.t(OrbitL10n.Sessions.listDeleteCountDetail))
        }
        .orbitConfirmation(l10n.t(OrbitL10n.Sessions.listWithdrawTitle, ["count": .number(completeWithdrawing.count)]),
                           isPresented: $confirmCompletePicked) {
            Button(l10n.t(OrbitL10n.Sessions.listWithdrawAction)) {
                let ids = pickedSessionIDs.filter { app.session(id: $0)?.capabilities?.canComplete != false }
                picked = []
                app.completeSessions(ids, withdrawing: completeWithdrawing)
            }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: {
            Text(l10n.t(OrbitL10n.Sessions.listWithdrawDetail))
        }
        .orbitConfirmation(l10n.t(OrbitL10n.Sessions.listEmptyTrashTitle), isPresented: $confirmEmptyTrash) {
            Button(l10n.t(OrbitL10n.Sessions.listEmptyTrash), role: .destructive) {
                app.emptyTrash(workspaceID: agent.id, listed: agents.agentSessions.map(\.id))
            }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: {
            // The whole Trash is listed here, so the count is the one Empty Trash takes (Gmail names it too).
            let n = agents.agentSessions.count
            Text(l10n.t(OrbitL10n.Sessions.listEmptyTrashDetail, ["count": .number(n), "workspace": .text(agent.name)]))
        }
        #else
        .toolbar {
            // iPhone keeps scope in this compact menu. Regular iPad exposes scope in the persistent
            // segmented control above the list, so this menu narrows to tag filter/group + settings.
            ToolbarItem(placement: .topBarTrailing) {
                sessionOptionsMenu(includesScope: !listPresentation.showsPersistentScope)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    app.startComposingSession()
                } label: {
                    Label(l10n.t(OrbitL10n.Common.newSession), systemImage: "square.and.pencil")
                }
                .accessibilityLabel(l10n.t(OrbitL10n.Sessions.listStartSessionWith, ["workspace": .text(agent.name)]))
            }
            // The same workspace title the new-session draft carries (`WorkspaceTitle`),
            // but at the *leading* slot rather than the title one. In the title slot iOS 26 only
            // centres a custom title view while its whole ideal width fits what is left of the bar
            // after reserving the widest side's chrome on both sides — here the two trailing
            // buttons' glass capsule (measured 107pt wide on a 393pt bar, +16pt margin ≈ 123pt a
            // side, leaving ≈147pt). Past that the group didn't truncate: it was clamped to the
            // leading edge (measured 72.3pt = the drawer button's right edge + 12), so the same bar
            // read centred for `orbit` and left for `wikova-develop`, decided by nothing but how
            // long the name happened to be. Leading is where that fallback put it anyway, and
            // without a width cap the whole name shows rather than a truncation — the two spellings
            // are drawn side by side in docs/mocks/ios-title-switcher-long-name.html (the chosen one
            // is B). The drawer button is declared a level up (`drawerToggle`, on the section root),
            // which is the item this one follows.
            //
            // Its shared background is switched off, so the name is *drawn on the bar* rather than
            // inside a platter with the drawer button: iOS 26 groups adjacent leading items into one
            // glass capsule by itself, which put `[☰ or ⌄]` on one pill (beta.106). Measured on an
            // iPhone 17 Pro Max simulator: with the default the two share a 102pt platter; with
            // `.hidden` the drawer button keeps its own circle and the name sits bare beside it, both
            // workspace names FULL width. (The probe app that measured it was throwaway and is not
            // kept; the harness it was built from is the `.ios-probe` app on
            // `orbit/loading-c855b1-shots`, which is a different arrangement but the same scaffold.)
            // The modifier is iOS 26 only — below that the bar draws no platters at all, so the
            // fallback branch is the same item with nothing to hide.
            if #available(iOS 26.0, *) {
                ToolbarItem(placement: .topBarLeading) {
                    listTitle
                }
                .sharedBackgroundVisibility(.hidden)
            } else {
                ToolbarItem(placement: .topBarLeading) {
                    listTitle
                }
            }
        }
        #endif
        .sheet(isPresented: $showSettings) {
            AgentSettingsSheet(agents: agents, agent: agent)
        }
        // The tag picker for the row whose "Tags…" action was tapped (list-owned for reliable
        // presentation). Works on both platforms; the filter chips / grouping above are iOS-only.
        .sheet(item: $taggingSession) { s in
            SessionTagSheet(session: s).environment(app)
        }
        // Rename… / Delete Folder…, raised by a folder row's context menu — the same two asks, in
        // the same words, that a folder page's ⋯ raises (§3.4).
        .sessionFolderManagement(renaming: $renamingFolder, deleting: $deletingFolder)
        #if os(iOS)
        // The share panel for the row whose Share was tapped: the session page's own (ConsoleView's),
        // list-owned like the tag picker above. iOS only, as the rows' Share is.
        .sheet(item: $sharingSession) { s in
            if let baseURL = app.baseURL {
                ShareSheet(kind: .session, rootID: s.id, baseURL: baseURL, tokenStore: app.tokenStore,
                           guests: .of(s, agents: app.agents),
                           onAccessChange: { Task { await app.reloadSessionLists() } })
            }
        }
        #endif
        // The Move panel for the row whose Move was tapped: the folders of this workspace, counted
        // over the list the row is in (docs/session-folders-move-design.md §4).
        .sheet(item: $movingSession) { s in
            if let workspace = agents.agent(s.agent?.id ?? s.agentId ?? agent.id) {
                SessionMoveSheet(session: s, workspace: workspace, listed: agents.allSessions,
                                 folderCounts: agents.pages(SessionListScope(agentID: workspace.id, view: view))?.folderCounts)
                    .environment(app)
            }
        }
        // New Folder… (the ≡ menu, or the Mac's toolbar): the system's prompt names it, it lands at the top of this list,
        // and a name the workspace already has is refused in so many words (as the Move panel's is).
        .alert(SessionMoveCopy.Words(l10n).newFolderTitle, isPresented: $namingFolder) {
            TextField(SessionMoveCopy.Words(l10n).folderNamePlaceholder, text: $newFolderDraft)
            Button(SessionMoveCopy.Words(l10n).create) { createFolderFromMenu() }
                .keyboardShortcut(.defaultAction)
            Button(SessionMoveCopy.Words(l10n).cancel, role: .cancel) {}
        } message: {
            Text(SessionFolderCopy.Words(l10n).newFolderMessage)
        }
        .alert(SessionMoveCopy.Words(l10n).couldNotCreate, isPresented: newFolderFailed) {
            Button(SessionMoveCopy.Words(l10n).ok, role: .cancel) {}
        } message: {
            Text(newFolderFailure ?? "")
        }
        // Load the owner's tag library when the pane appears so the picker + chips are populated,
        // and the folder library the list's folder rows and the Move panel are drawn from.
        .task {
            await app.loadSessionTags()
            await app.loadSessionFolders()
        }
        }
    }

    /// The list's folder rows and recency sections — what the workspace's list draws when it is
    /// neither searching nor grouped by tag, on every platform (web's list draws the same).
    @ViewBuilder private func groupedSections(folderListing: SessionFolderListing, timeSections: [SessionTimeSection],
                                              projectRows: [String: SessionProjectRow],
                                              projectMarks: [String: SessionProjectMark]) -> some View {
        // The workspace's folders, at the very top of the list (docs/session-folders-move-design.md
        // §3.3): the sessions filed in one are drawn behind its row and not in the time
        // sections below. Trash, a tag filter and Group by Tag all leave this empty — see
        // `folderListing` — so the list goes on flat there.
        #if os(macOS)
        ForEach(folderBlock(folderListing.folders)) { folderBlockRow($0, first: $0.id == "folder:\(folderListing.folders[0].id)") }
        #else
        ForEach(Array(folderListing.folders.enumerated()), id: \.element.id) { index, row in
            folderRow(row).listRowSeparator(index == 0 ? .hidden : .automatic, edges: .top)
        }
        #endif
        // The leading "Today" keeps no title. A list that opens on today — which is nearly
        // always — would be saying something its rows already say (each carries its own time
        // on the right), and the 28pt of header it costs is half a row back. `Pinned`, when
        // it leads, and every later bucket keep theirs: those are the ones that answer
        // "where am I" once the list has scrolled. (Bucketing itself is untouched — see
        // `SessionTimeGrouping`; this is only whether a given section draws its title. The
        // decision is the one the mock put second, `docs/mocks/ios-session-list-first-header.html`
        // — the reporter picked the first: never draw it, rather than only once it pins.)
        ForEach(Array(timeSections.enumerated()), id: \.element.id) { index, section in
            timeSection(index: index, section: section, foldersEmpty: folderListing.folders.isEmpty,
                        projectRows: projectRows, projectMarks: projectMarks)
        }
    }

    #if os(macOS)
    /// A folder opened in place: its rows, read and grouped as its page's are.
    private struct OpenFolder {
        /// Every loaded row in the order shown (`OpenFolderRows.ordered`), and the ones drawn.
        let ordered: [Session]
        let shown: [Session]
        let projectRows: [String: SessionProjectRow]
        let marks: [String: SessionProjectMark]
    }

    private func openFolderScope(_ folderID: String) -> SessionListScope {
        SessionListScope(agentID: agent.id, view: view, folderID: folderID, whose: app.accounts.sessionScope)
    }

    /// The folder's rows when it is open in place; an empty folder has nothing to open.
    private func openFolder(_ row: SessionFolderRow) -> OpenFolder? {
        guard isOpenInPlace(row) else { return nil }
        let scope = openFolderScope(row.folder.id)
        var inputs = listInputs
        inputs.folderID = row.folder.id
        inputs.pages = agents.pages(scope)
        inputs.placements = agents.placements(scope)
        let grouping = openFolderMemos.memo(row.folder.id).value(for: inputs, compute: Self.grouping)
        let ordered = OpenFolderRows.ordered(grouping.folderListing.sessions)
        // Which row is open matters only past the cap.
        let selected = ordered.count > OpenFolderRows.cap
            ? openRowID(in: ordered.map(\.id), projectRows: grouping.projectRows) : nil
        return OpenFolder(ordered: ordered,
                          shown: OpenFolderRows.shown(ordered, selectedRowID: selected),
                          projectRows: grouping.projectRows, marks: grouping.projectListing.marks)
    }

    /// Every folder open in place on this list, top to bottom.
    private func openFolders(_ grouping: SessionListGrouping) -> [OpenFolder] {
        grouping.folderListing.folders.compactMap(openFolder)
    }

    /// The project rows the list draws, in its sections and in its open folders.
    private func projectRows(_ grouping: SessionListGrouping, _ open: [OpenFolder]) -> [String: SessionProjectRow] {
        open.reduce(grouping.projectRows) { $0.merging($1.projectRows) { row, _ in row } }
    }

    /// The list's folder rows, each open one's own rows under it (web `FolderPreviewRows`).
    private func folderBlock(_ folders: [SessionFolderRow]) -> [MacFolderBlockRow] {
        folders.flatMap { row -> [MacFolderBlockRow] in
            var block = [MacFolderBlockRow(folder: row, kind: .folder)]
            guard let open = openFolder(row) else { return block }
            let scope = openFolderScope(row.folder.id)
            if agents.isLoading(scope), scope.isPaged {
                block.append(MacFolderBlockRow(folder: row, kind: .loading))
            } else if let pages = agents.pages(scope), pages.isEmpty {
                block.append(MacFolderBlockRow(folder: row, kind: .failed))
            } else if open.shown.isEmpty {
                block.append(MacFolderBlockRow(folder: row, kind: .empty))
            } else {
                block += open.shown.map {
                    MacFolderBlockRow(folder: row, kind: .session($0, project: open.projectRows[$0.id], mark: open.marks[$0.id]))
                }
                let count = max(row.sessionCount, open.ordered.count)
                if count > open.shown.count || agents.pages(scope)?.last?.next != nil {
                    block.append(MacFolderBlockRow(folder: row, kind: .showAll(count)))
                }
            }
            block[block.count - 1].endsFolder = true
            return block
        }
    }

    /// The list's head, with an open folder's row held under it while the folder's rows scroll past.
    private func macListHeader(holding folders: [SessionFolderRow]) -> some View {
        macListHeader
            .background(alignment: .bottom) { MacPinnedFolderEdge(pinned: pinnedFolder).frame(height: 1) }
            .background(alignment: .bottom) {
                MacPinnedFolderRow(pinned: pinnedFolder) { id in
                    if let row = folders.first(where: { $0.folder.id == id }) { folderRow(row) }
                }
                .alignmentGuide(.bottom) { $0[.top] }
            }
    }

    /// Tells `pinnedFolder` which table rows each open folder takes: the folder block is the list's first rows.
    private func pinnedFolderHost(_ folders: [SessionFolderRow]) -> MacPinnedFolderHost {
        let block = groupByTag ? [] : folderBlock(folders)
        let rows = Dictionary(grouping: block.indices, by: { block[$0].folder.id })
            .filter { $0.value.count > 1 }
            .map { MacPinnedFolder.Rows(folderID: $0.key, range: $0.value.min()!...$0.value.max()!) }
            .sorted { $0.range.lowerBound < $1.range.lowerBound }
        return MacPinnedFolderHost(pinned: pinnedFolder, rows: rows, rowIDs: block.map(\.id))
    }

    /// One row of the folder block. A `ZStack` around the switch keeps it one view to the `List`, with the
    /// row traits on the outside (as `TasksView.macTaskListRow`).
    private func folderBlockRow(_ item: MacFolderBlockRow, first: Bool) -> some View {
        ZStack {
            switch item.kind {
            case .folder:
                folderRow(item.folder)
                    .padding(.leading, OrbitTokens.Space.listRowPaneLeading)
                    .padding(.trailing, OrbitTokens.Space.listRowPaneTrailing)
            case .session(let session, let project, let mark):
                SessionListEntryRow(
                    session: session, project: project, mark: mark, view: view, agentID: agent.id,
                    navigation: rowNavigation, drag: drag, dropTargets: folderDropTargets,
                    onTag: { taggingSession = $0 }, onShare: { sharingSession = $0 }, onMove: { movingSession = $0 })
                    .environment(\.sessionRowShowsHairline, false)
                    .padding(.leading, OrbitTokens.ListRow.folderIndent)
            case .loading, .failed, .empty, .showAll:
                MacFolderNoteRow(
                    kind: item.kind,
                    onRetry: { Task { await agents.loadOpenFolder(openFolderScope(item.folder.folder.id)) } },
                    onShowAll: { showFolderPage(item.folder) })
                    .padding(.leading, OrbitTokens.Space.listRowPaneLeading)
                    .padding(.trailing, OrbitTokens.Space.listRowPaneTrailing)
            }
        }
        // The head covers the list's first 7 (its inset's spacing), which a day heading's own space takes up; a
        // folder row has none, so its tint would lose its top edge.
        .padding(.top, first ? 7 : 0)
        .padding(.bottom, item.endsFolder ? 8 : 0)
        .tag(item.selectionID ?? item.id)
        .selectionDisabled(item.selectionID == nil)
        .listRowInsets(EdgeInsets())
        .listRowSeparator(.hidden)
        .listRowBackground(Color.clear)
    }

    /// Read the folders open in place that this list reads as pages (Completed and All).
    private func loadOpenFolders() async {
        guard folder == nil, listScope(view).isPaged else { return }
        for id in app.openFolderIDs[agent.id] ?? []
        where app.sessionFolders.contains(where: { $0.id == id && $0.workspaceId == agent.id }) {
            await agents.loadOpenFolder(openFolderScope(id))
        }
    }

    private func toggleOpenInPlace(_ row: SessionFolderRow) {
        let open = !isOpenInPlace(row)
        if !open { pinnedFolder.showOwnRow(of: row.folder.id) }
        app.setFolderOpenInPlace(row.folder.id, in: agent.id, open: open)
        if open { Task { await agents.loadOpenFolder(openFolderScope(row.folder.id)) } }
    }
    #endif

    /// Whether the folder is open in place on this list; never on iOS, whose rows only open the page.
    private func isOpenInPlace(_ row: SessionFolderRow) -> Bool {
        row.sessionCount > 0 && app.folderIsOpenInPlace(row.folder.id, in: agent.id)
    }

    private func showFolderPage(_ row: SessionFolderRow) {
        app.openFolder(SessionFolderAddress(folderID: row.folder.id, agentID: agent.id, view: view))
    }

    /// One recency section: the leading "Today" without its title, the Pinned fold, or an
    /// ordinary titled section. The section is the row this list's ForEach draws, so that closure
    /// holds no branch or second ForEach of its own.
    @ViewBuilder
    private func timeSection(index: Int, section: SessionTimeSection, foldersEmpty: Bool,
                             projectRows: [String: SessionProjectRow],
                             projectMarks: [String: SessionProjectMark]) -> some View {
        #if os(macOS)
        // On macOS `Self.titlesToday` is always true, so every section is a single uniform
        // `TitledListSection` with an unconditional `ForEach` — avoiding 3-way `_ConditionalContent`
        // and `Optional<ForEach>` `DynamicViewList` wrappers in `OutlineListCoordinator`.
        let folded = sectionFold(section.title)
        // A head under rows (a section after the first, or the first under the folders) is the web's full
        // `.session-section-head` (12 over, a 19 px line, 4 under: 35 tall), where the list's first head takes 2 over
        // (`:first-child`). The Mac's 12-over head is the first one's height under the list's own top, so one under
        // rows takes 2 more over and 3 more under: "Today" under the Working group on the web's line, and its rows too
        // (task 35CVXGwW; they read 2 and 5 pt high on task-panel-run-card). The first head's words sat 2 pt low
        // (ink 171 against 169): it gives 2 from over to under, so they rise and its rows stay.
        let underRows = index > 0 || !foldersEmpty
        let rows = folded?.wrappedValue == true ? [] : section.sessions
        TitledListSection {
            ForEach(Array(rows.enumerated()), id: \.element.id) { idx, session in
                let next = idx + 1 < rows.count ? rows[idx + 1] : nil
                let nextProject = next.flatMap { projectRows[$0.id] }
                listRow(session, projects: projectRows, marks: projectMarks,
                        nextSessionID: nextProject?.coordinator?.id ?? next?.id,
                        nextProjectID: nextProject?.projectId)
            }
        } title: {
            Group {
                if let folded {
                    foldSectionHeader(section.title, folded: folded)
                } else {
                    Text(SessionSectionL10n.title(section.title, l10n)).textCase(nil)
                }
            }
            .padding(.top, underRows ? 2 : -2)
            .padding(.bottom, underRows ? 3 : 2)
        }
        #else
        if index == 0, section.title == "Today", !Self.titlesToday {
            // The list draws a hairline at the top of its first row — the title used to
            // sit over it. With the title gone it reads as a stray rule above the first
            // session, so that one row drops its top separator (measured on an iOS 26.2
            // simulator: hiding the *section* separator, or giving the Section an empty
            // header, both leave the line; only this removes it). On iOS 26 compact,
            // `CircleSwipeRow` draws every separator itself and hides the system ones, so
            // keep `.hidden` on every row instead of overriding `.top` back to `.automatic`.
            let usesCircleSwipe: Bool = {
                if #available(iOS 26.0, *) { return listPresentation == .compact }
                return false
            }()
            ForEach(section.sessions) { session in
                listRow(session, projects: projectRows, marks: projectMarks)
                    .listRowSeparator(usesCircleSwipe || (session.id == section.sessions.first?.id && foldersEmpty)
                                      ? .hidden : .automatic,
                                      edges: .top)
            }
        } else if let folded = sectionFold(section.title) {
            // Pinned and Needs you fold to their header, as Notes' Pinned does: the rows
            // leave the list, the header stays to bring them back. The rows are dropped
            // here rather than through `Section(isExpanded:)`, whose disclosure only draws
            // in the sidebar list style.
            TitledListSection {
                ForEach(folded.wrappedValue ? [] : section.sessions) { session in
                    let cards = section.title == "Needs you" ? landedRows[session.id] ?? [] : []
                    listRow(session, projects: projectRows, marks: projectMarks)
                        .environment(\.showsLandedCard, !cards.isEmpty)
                        .task(id: section.title == "Needs you" ? Self.landedItemIDs(session) : []) {
                            await loadLanded(session, inNeedsYou: section.title == "Needs you")
                        }
                    ForEach(cards) { row in landedCard(row, session: session) }
                }
            } title: {
                foldSectionHeader(section.title, folded: folded)
            }
        } else {
            TitledListSection {
                ForEach(section.sessions) { listRow($0, projects: projectRows, marks: projectMarks) }
            } title: {
                Text(SessionSectionL10n.title(section.title, l10n)).textCase(nil)
            }
        }
        #endif
    }

    /// Whether the leading "Today" draws its title. The Mac groups its list under the web's day headers from the
    /// first one (board docs/mocks/macos-web-alignment, shell row "Date groups"); the phone keeps its first title off.
    #if os(macOS)
    private static let titlesToday = true
    #else
    private static let titlesToday = false
    #endif

    private var emptyList: some View {
        ContentUnavailableView(
            sessionsLoading ? l10n.t(OrbitL10n.Common.loading) : (view.isDrawnAsOpen
                ? app.accounts.nothingShared("session", in: app.accounts.sessionScope) ?? l10n.t(OrbitL10n.Sessions.listNoneYet)
                : l10n.t(view == .completed ? OrbitL10n.Sessions.listNoneCompleted : OrbitL10n.Sessions.listNoneTrash)),
            systemImage: "bubble.left.and.bubble.right")
    }

    #if os(iOS)
    /// The workspace name over the list, with the Open list's freshness line under it while the rows
    /// may still be the previous run's (docs/mocks/ios-launch-updating). Completed / Trash say so
    /// under the name instead (docs/mocks/ios-folder-page-scope Q3): those lists look like Open's.
    private var listTitle: some View {
        WorkspaceTitle(name: agent.name,
                       status: view == .open ? (covered.map(\.openListStatus) ?? app.openListStatus) : nil,
                       scope: view,
                       empty: paneSessions.isEmpty,
                       retry: { app.retryOpenList() })
    }
    #endif

    /// Whose conversations the list shows, in a team.
    private var whoseBar: some View {
        WorkScopeBar(scope: app.accounts.sessionScope) { app.accounts.sessionScope = $0 }
    }

    #if os(macOS)
    /// The list's head (board docs/mocks/macos-web-alignment, shell row "Session column header"): the workspace's
    /// name at 17 semibold with its machine's dot (or, inside a folder, `<` back, the folder's name over the
    /// workspace's, and `⋯` for Rename… / Delete Folder…) and, at the right, the view menu ("Open ⌄"); a full-width
    /// New session button in the brand tint; and the search field with its ⌘K, which opens the app's session search.
    private var macListHeader: some View {
        VStack(alignment: .leading, spacing: 0) {
            if let folder {
                macFolderHead(folder, leadingPadding: OrbitTokens.Space.sessionColGutter)
            } else {
                HStack(spacing: 8) {
                    Circle()
                        .fill(agents.runnerIsOffline(agent.runnerId) ? OrbitTokens.Palette.text4
                              : OrbitTokens.Palette.successSolid)
                        .frame(width: 8, height: 8)
                    Text(agent.name)
                        .font(.orbitHeader)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .lineLimit(1)
                        .accessibilityAddTraits(.isHeader)
                    waitingChip
                    Spacer(minLength: 8)
                    PageAccountChip(markOnly: true)
                    scopeMenu
                }
                // The band that the chat's and the right-hand column's heads share.
                .frame(height: MacChromeLayout.panelHeaderHeight)
                .padding(.top, MacChromeLayout.panelHeaderTop)
                .padding(.leading, OrbitTokens.Space.sessionColGutter)
                .padding(.trailing, OrbitTokens.Space.sessionColGutter)
            }
            VStack(alignment: .leading, spacing: 8) {
                whoseBar
                Button {
                    if let folder {
                        app.startComposingSession(inFolder: folder.folderID, of: agent.id)
                    } else {
                        app.startComposingSession()
                    }
                } label: {
                    Label(l10n.t(OrbitL10n.Common.newSession), systemImage: "plus")
                        .font(.orbitListTitle)
                        .foregroundStyle(OrbitTokens.Palette.brand)
                        .frame(maxWidth: .infinity, minHeight: 38, alignment: .leading)
                        .padding(.horizontal, OrbitTokens.Space.listRowH)
                        .background(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row + 2, style: .continuous)
                            .fill(OrbitTokens.Palette.brandTint))
                        .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row + 2, style: .continuous)
                            .strokeBorder(OrbitTokens.Palette.brand.opacity(0.3)))
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .help(folder != nil ? l10n.t(OrbitL10n.Sessions.listStartSessionIn, ["folder": .text(folderTitle)])
                      : l10n.t(OrbitL10n.Sessions.listStartSessionWith, ["workspace": .text(agent.name)]))
                // Rows picked with Shift/⌘-click: the field gives way to what can be done to them all, as on web.
                if pickedSessionIDs.isEmpty {
                    MacSessionSearchButton { app.searchOpen = true }
                } else {
                    pickedBar
                }
                trashLine
            }
            .padding(.horizontal, OrbitTokens.Space.sessionColGutter)
            .padding(.bottom, 8)
        }
        .background(OrbitTokens.Palette.bgBase, ignoresSafeAreaEdges: [])
    }

    /// `3 waiting` beside the workspace's name: every session here drawn with the waiting clock (board
    /// docs/mocks/queue-on-folder-and-workspace ②, web `WaitingChip`); nothing when none wait or the runner is offline.
    @ViewBuilder private var waitingChip: some View {
        let tally = agents.runnerIsOffline(agent.runnerId) ? QueuedCapacity.WaitingTally()
            : WorkspaceActivityLogic.waitingTally(app.sessions, workspaceID: agent.id)
        if tally.total > 0 {
            MacWaitingChip(tally: tally,
                           gate: app.sessions.first {
                               QueuedCapacity.heldByFullRunner($0) && ($0.agent?.id ?? $0.agentId) == agent.id
                           },
                           machine: agents.runnerLabel(agent.runnerId))
        }
    }

    /// A folder's head inside the unified macOS list (web `.session-folder-head`): `<` back to the workspace list,
    /// the folder's name over the workspace's, the shared view menu, and `⋯` for Rename… / Delete Folder….
    /// Dropping a dragged session row onto a user folder's head removes it from the folder (No Folder).
    @ViewBuilder
    private func macFolderHead(_ folder: SessionFolderAddress, leadingPadding: CGFloat) -> some View {
        let head = HStack(spacing: 4) {
            Button { app.leaveFolder(folder.folderID) } label: {
                Image(systemName: "chevron.backward")
                    .font(.orbitListSubtitle.weight(.medium))
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .frame(width: 28, height: 28)
                    .background(
                        RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                            .fill(backHovering ? OrbitTokens.Palette.bgSunken : Color.clear)
                    )
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .padding(.leading, macSidebarCollapsed ? 0 : -6)
            .onHover { backHovering = $0 }
            .help(l10n.t(OrbitL10n.Sessions.folderBack, ["workspace": .text(agent.name)]))
            .accessibilityLabel(l10n.t(OrbitL10n.Sessions.folderBackToList))
            VStack(alignment: .leading, spacing: 1) {
                Text(folderTitle)
                    .font(.orbitCardTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .lineLimit(1)
                Text(agent.name)
                    .font(.orbitMeta)
                    .foregroundStyle(OrbitTokens.Palette.text4)
                    .lineLimit(1)
            }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isHeader)
            waitingChip
            Spacer(minLength: 8)
            scopeMenu
            OrbitMenu(align: .trailing, minWidth: 180) {
                if let currentFolder {
                    OrbitMenuAction(currentFolder.isPinned ? SessionFolderCopy.Words(l10n).unpin : SessionFolderCopy.Words(l10n).pin,
                                    systemImage: currentFolder.isPinned ? "pin.slash" : "pin") {
                        app.setSessionFolderPinned(currentFolder, pinned: !currentFolder.isPinned)
                    }
                }
                OrbitMenuAction(SessionFolderCopy.Words(l10n).rename, systemImage: "pencil", disabled: currentFolder == nil) {
                    renamingFolder = currentFolder
                }
                OrbitMenuAction(SessionFolderCopy.Words(l10n).delete, systemImage: "trash", role: .destructive, disabled: currentFolder == nil) {
                    deletingFolder = currentFolder.map { SessionFolderDeletion(folder: $0) }
                }
            } label: { isOpen in
                MacMenuIconTrigger(systemImage: "ellipsis", isOpen: isOpen, size: 24, cornerRadius: 6,
                                   font: .orbitListSubtitle, foreground: isOpen ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text3)
            }
            .accessibilityLabel(l10n.t(OrbitL10n.Sessions.folderActions))
            .help(l10n.t(OrbitL10n.Sessions.folderActionsHelp))
        }
        // Where the workspace's head sits.
        .frame(height: MacChromeLayout.panelHeaderHeight)
        .padding(.top, MacChromeLayout.panelHeaderTop)
        .padding(.leading, leadingPadding)
        .padding(.trailing, OrbitTokens.Space.sessionColGutter)
        head.sessionFolderDropTarget(folderID: nil, workspaceID: agent.id, drag: drag, app: app)
    }

    /// The web's view menu at the head's right edge (`.session-scope-menu` / `.session-scope-popup`):
    /// All, Open, Completed or Trash with quiet trailing checkmarks, Filter by Tag / Group by Tag
    /// when tags exist, then (at the workspace root where folders show) New Folder….
    private var scopeMenu: some View {
        let activeTag = app.sessionTags.first { $0.id == tagFilter }
        let isScoped = view != .open || tagFilter != nil || groupByTag
        return OrbitMenu(align: .trailing, minWidth: 0) {
            OrbitMenuSection {
                for option in SessionView.pickerCases {
                    OrbitMenuAction(option.localizedTitle(l10n), trailing: .check(view == option)) {
                        viewSelection.wrappedValue = option
                    }
                }
            }
            if !app.sessionTags.isEmpty {
                OrbitMenuSection {
                    OrbitMenuSubmenu(
                        l10n.t(OrbitL10n.Sessions.listFilterByTag),
                        trailing: activeTag.map { .colorDotText(Color(tagHex: $0.color), $0.name) }
                    ) {
                        OrbitMenuAction(l10n.t(OrbitL10n.Sessions.listAll), icon: .colorDot(.clear), trailing: .check(tagFilter == nil)) {
                            tagFilter = nil
                        }
                        for tag in app.sessionTags {
                            OrbitMenuAction(
                                tag.name,
                                icon: .colorDot(Color(tagHex: tag.color)),
                                trailing: .check(tagFilter == tag.id)
                            ) {
                                tagFilter = tagFilter == tag.id ? nil : tag.id
                            }
                        }
                    }
                    OrbitMenuAction(l10n.t(OrbitL10n.Sessions.listGroupByTag), trailing: .check(groupByTag)) {
                        groupByTag.toggle()
                    }
                }
            }
            if folder == nil, listShowsFolders {
                OrbitMenuSection {
                    OrbitMenuAction(SessionFolderCopy.Words(l10n).newFolder) {
                        namingFolder = true
                    }
                }
            }
        } label: {
            MacScopeMenuLabel(title: view.localizedTitle(l10n), isActive: isScoped)
        }
        .accessibilityLabel(l10n.t(OrbitL10n.Sessions.listViewOf, ["view": .text(view.localizedTitle(l10n))]))
        .help(l10n.t(OrbitL10n.Sessions.listViewHelp))
    }
    #endif

    /// Open / Completed / Trash, over the list on the Mac and on regular iPad. This is deliberately
    /// content-width, not fixed-width, so it continues to fit the middle column at larger Dynamic
    /// Type sizes.
    private var scopePicker: some View {
        Picker(l10n.t(OrbitL10n.Sessions.listScope), selection: viewSelection) {
            ForEach(SessionView.pickerCases) { Text($0.localizedTitle(l10n)).tag($0) }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .accessibilityLabel(l10n.t(OrbitL10n.Sessions.listScope))
    }

    /// What the List's selection is bound to: the projection onto the section's stack in the
    /// three-column shape, nothing at all in the compact one (whose rows carry their own
    /// destinations). Written as its own property so its type is decided here, not at the call site.
    #if os(macOS)
    /// The Mac's list selects several rows with Shift/⌘-click, as a Mac list does. A selection of one
    /// is the open session, as before; a selection of more is `picked`, and leaves the open one be.
    /// Arrow-keying onto a project row opens its coordinator beside the project's right-hand column,
    /// matching web desktop.
    private var listSelection: Binding<Set<String>>? {
        guard rowNavigation == .selection else { return nil }
        return Binding(
            get: { picked.count > 1 ? picked : Set(selectedSessionID.map { [$0] } ?? []) },
            set: { next in
                // A click on the list's empty space (or ⌘-click on the only selected row) clears
                // the List's selection. That must not close the open session — no selection is the
                // New session page — so it only drops a multi-row pick.
                if next.isEmpty {
                    picked = []
                } else if next.count > 1 {
                    picked = next
                } else {
                    picked = []
                    let grouping = listingMemo.value(for: listInputs, compute: Self.grouping)
                    if let id = next.first,
                       let project = projectRows(grouping, openFolders(grouping)).values
                           .first(where: { $0.coordinator?.id == id }) {
                        app.openMacProjectRowBySelection(project, agentID: agent.id, view: view)
                    } else {
                        selectedSessionID = next.first
                    }
                }
            })
    }

    /// The row of `orderedIDs` that stands for the open session: its own, or its project's.
    private func openRowID(in orderedIDs: [String], projectRows: [String: SessionProjectRow]) -> String? {
        KeyboardStepLogic.currentSessionRowID(
            selectedSessionID: selectedSessionID,
            orderedIDs: orderedIDs,
            selectedProjectID: selectedSessionID.flatMap { app.session(id: $0)?.projectMembership?.projectId },
            projectCoordinatorIDsByProject: projectRows.compactMapValues { $0.coordinator?.id }
        )
    }

    /// ↑ / ↓: step the open session up or down the visible session list (the rows of folders open in
    /// place, then the sections, respecting folded Pinned and Needs you), scrolling the new selection into view. Mirrors
    /// web's `WorkspaceView.stepSession`.
    private func stepSession(_ direction: StepDirection, proxy: ScrollViewProxy) -> Bool {
        let grouping = listingMemo.value(for: listInputs, compute: Self.grouping)
        let open = openFolders(grouping)
        let projectRows = self.projectRows(grouping, open)
        let orderedIDs = open.flatMap { $0.shown.map(\.id) } + KeyboardStepLogic.visibleSessionIDs(
            sections: grouping.timeSections,
            pinnedCollapsed: pinnedCollapsed,
            needsYouCollapsed: needsYouCollapsed
        )
        let currentRowID = openRowID(in: orderedIDs, projectRows: projectRows)
        guard let targetID = KeyboardStepLogic.nextSessionID(
            orderedIDs: orderedIDs,
            currentID: currentRowID,
            direction: direction,
            view: view
        ) else {
            return !orderedIDs.isEmpty && (currentRowID != nil || view != .trash)
        }
        picked = []
        if let project = projectRows[targetID] {
            app.openMacProjectRowBySelection(project, agentID: agent.id, view: view)
        } else {
            selectedSessionID = targetID
        }
        proxy.scrollTo(targetID)
        // Once the list has scrolled.
        DispatchQueue.main.async { pinnedFolder.clear(rowID: targetID) }
        return true
    }

    /// The sessions of the visible list in on-screen order, a project's row standing as its coordinator
    /// (web's `orderedSessions`). Empty in the compact shape, whose list is not beside the console.
    private var leaveOrder: SessionLeaveOrder {
        guard rowNavigation == .selection else { return SessionLeaveOrder() }
        let grouping = listingMemo.value(for: listInputs, compute: Self.grouping)
        let open = openFolders(grouping)
        let projectRows = self.projectRows(grouping, open)
        let sessionIDs = { (rowIDs: [String]) in
            rowIDs.compactMap { id in projectRows[id].map { $0.coordinator?.id } ?? id }
        }
        return SessionLeaveOrder(
            folders: open.map { sessionIDs($0.ordered.map(\.id)) },
            visible: sessionIDs(open.flatMap { $0.shown.map(\.id) } + KeyboardStepLogic.visibleSessionIDs(
                sections: grouping.timeSections,
                pinnedCollapsed: pinnedCollapsed,
                needsYouCollapsed: needsYouCollapsed
            )))
    }

    /// The listed project rows whose menu offers Complete, the ones in folders open in place too.
    private var finishedProjects: [SessionProjectRow] {
        guard rowNavigation == .selection else { return [] }
        let grouping = listingMemo.value(for: listInputs, compute: Self.grouping)
        return projectRows(grouping, openFolders(grouping)).values
            .filter { $0.offersComplete(in: view) }
            .sorted { $0.id < $1.id }
    }

    /// The picked rows a bulk action takes, in list order: plain sessions of this list (a project's row
    /// stands for its project, and is left out, as web leaves it).
    private var pickedSessionIDs: [String] {
        guard picked.count > 1 else { return [] }
        let source: [Session]
        if let folder {
            source = SessionFolderGrouping.sessions(agents.agentSessions, inFolder: folder.folderID, view: view)
        } else {
            source = agents.agentSessions
        }
        return source
            .filter { picked.contains($0.id) && $0.projectMembership?.role != .coordinator }
            .map(\.id)
    }

    private func runPicked(_ action: SessionPickAction) {
        let ids = pickedSessionIDs
        guard !ids.isEmpty else { return }
        switch action {
        case .complete:
            // In All, Complete applies only to Open picked rows; rows that can't be completed stay out.
            let target = view == .all
                ? ids.filter { app.session(id: $0)?.effectiveLifecycleState != .completed }
                : ids
            let ready = target.filter { app.session(id: $0)?.capabilities?.canComplete != false }
            if ready.count < target.count {
                app.showToast(l10n.t(OrbitL10n.Sessions.listCannotComplete, ["count": .number(target.count - ready.count)]), tone: .info)
            }
            guard !ready.isEmpty else { return }
            completeWithdrawing = app.sessionsWithWaitingQuestions(ready)
            if completeWithdrawing.isEmpty {
                picked = []
                app.completeSessions(ready)
            } else {
                confirmCompletePicked = true
            }
        case .trash:
            picked = []
            app.deleteSessions(ids)
        case .restore:
            let target = view == .all
                ? ids.filter { app.session(id: $0)?.effectiveLifecycleState == .completed }
                : ids
            picked = []
            if !target.isEmpty { app.restoreSessions(target) }
        case .purge:
            confirmPurgePicked = true
        }
    }

    /// What the picked rows can do, over the list in the search field's place on web: Complete (Move to Open
    /// in Completed) and Move to Trash in Open and Completed; Move to Open and Delete… in Trash; × lets go.
    @ViewBuilder private var pickedBar: some View {
        let count = pickedSessionIDs.count
        if count > 1 {
            HStack(spacing: 6) {
                // The number alone when two actions and the × leave no room for the word, as on web.
                ViewThatFits(in: .horizontal) {
                    Text(l10n.t(OrbitL10n.Sessions.listSelectedCount, ["count": .number(count)]))
                    Text("\(count)").accessibilityLabel(l10n.t(OrbitL10n.Sessions.listSelectedCount, ["count": .number(count)]))
                }
                .fontWeight(.semibold)
                .lineLimit(1)
                Spacer(minLength: 4)
                // The buttons keep their full labels; the count gives way first (`ViewThatFits` above).
                Group {
                    if view == .trash {
                        Button(l10n.t(OrbitL10n.Sessions.listMoveToOpen)) { runPicked(.restore) }
                        Button(l10n.t(OrbitL10n.Sessions.listDeleteEllipsis), role: .destructive) { runPicked(.purge) }
                            .tint(.red)
                    } else {
                        let hasOpen = view == .open || (view == .all && pickedSessionIDs.contains {
                            app.session(id: $0)?.effectiveLifecycleState != .completed
                        })
                        let hasCompleted = view == .completed || (view == .all && pickedSessionIDs.contains {
                            app.session(id: $0)?.effectiveLifecycleState == .completed
                        })
                        if hasOpen {
                            Button(l10n.t(OrbitL10n.Sessions.listComplete)) { runPicked(.complete) }
                        }
                        if hasCompleted {
                            Button(l10n.t(OrbitL10n.Sessions.listMoveToOpen)) { runPicked(.restore) }
                        }
                        Button(l10n.t(OrbitL10n.Sessions.listMoveToTrash), role: .destructive) { runPicked(.trash) }
                            .tint(.red)
                    }
                }
                .fixedSize()
                Button { picked = [] } label: { Image(systemName: "xmark") }
                    .buttonStyle(.borderless)
                    .help(l10n.t(OrbitL10n.Sessions.listClearSelection))
                    .accessibilityLabel(l10n.t(OrbitL10n.Sessions.listClearSelection))
            }
            .controlSize(.small)
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(Color.accentColor.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
        }
    }

    /// Trash's own line: that it empties itself after 30 days (the server's reaper), and Empty Trash… behind
    /// a confirmation.
    @ViewBuilder private var trashLine: some View {
        if view == .trash, !agents.agentSessions.isEmpty, pickedSessionIDs.isEmpty {
            HStack {
                Text(l10n.t(OrbitL10n.Sessions.listAutoDeletes)).foregroundStyle(.secondary)
                Spacer()
                Button(l10n.t(OrbitL10n.Sessions.listEmptyTrashEllipsis)) { confirmEmptyTrash = true }
                    .buttonStyle(.link)
                    .foregroundStyle(.red)
            }
            .font(.callout)
            .padding(.horizontal, 4)
            .padding(.bottom, 6)
        }
    }
    #else
    private var listSelection: Binding<String?>? {
        rowNavigation == .selection ? $selectedSessionID : nil
    }
    #endif

    #if os(iOS)
    /// One presentation decision shared by scope chrome and row density. Only an explicit compact
    /// width opts into the iPhone treatment, matching the app root's shell switch.
    private var listPresentation: SessionListPresentation {
        SessionListPresentation.resolve(isCompactWidth: horizontalSizeClass == .compact)
    }

    /// One options menu serves both iOS shells. Compact includes lifecycle scope exactly as before;
    /// regular iPad omits that duplicate but retains tag filtering/grouping and Workspace settings.
    /// Ticks and icons share the one leading column: a choice row shows a tick when it is the chosen
    /// one, an action row its icon. Every row keeps an image there — an unchosen choice a transparent
    /// tick — because iOS 27 starts a row without an image at the margin, even beside rows that have
    /// one. (A Toggle's system tick would take a column of its own, beside the icons.)
    private func sessionOptionsMenu(includesScope: Bool) -> some View {
        Menu {
            if includesScope {
                ForEach(SessionView.pickerCases) { v in
                    Button { view = v } label: {
                        Label { Text(v.localizedTitle(l10n)) } icon: { tick(v == view) }
                    }
                    .accessibilityAddTraits(v == view ? .isSelected : [])
                }
            }
            if !sessionTags.isEmpty {
                if includesScope { Divider() }
                // Filter by tag stays in a submenu instead of adding a persistent chip row. A tick
                // marks the active tag, which the row names underneath; choosing it again or
                // choosing All clears it.
                Menu {
                    Toggle(isOn: Binding(get: { tagFilter == nil }, set: { if $0 { tagFilter = nil } })) {
                        Text(l10n.t(OrbitL10n.Sessions.listAll))
                    }
                    ForEach(sessionTags) { tag in
                        Toggle(isOn: Binding(get: { tagFilter == tag.id },
                                             set: { tagFilter = $0 ? tag.id : nil })) {
                            Text(tag.name)
                        }
                    }
                } label: {
                    Label(l10n.t(OrbitL10n.Sessions.listFilterByTag), systemImage: "tag")
                    if let active = sessionTags.first(where: { $0.id == tagFilter }) {
                        Text(active.name)
                    }
                }
                Button { groupByTag.toggle() } label: {
                    Label { Text(l10n.t(OrbitL10n.Sessions.listGroupByTag)) } icon: { tick(groupByTag) }
                }
                .accessibilityAddTraits(groupByTag ? .isSelected : [])
            }
            if includesScope || !sessionTags.isEmpty { Divider() }
            // New Folder… (§3.4): a folder in this workspace, made without moving a session into it
            // (the Move panel's entry is the same thing with a session in hand). Not in Trash, where
            // no folder row is drawn — the new folder would appear nowhere on screen.
            if view != .trash {
                Button { namingFolder = true } label: {
                    Label(SessionFolderCopy.Words(l10n).newFolder, systemImage: "folder.badge.plus")
                }
            }
            Button { showSettings = true } label: {
                Label(l10n.t(OrbitL10n.Sessions.listSettings), systemImage: "gearshape")
            }
        } label: {
            // Filled variant keeps an active (otherwise hidden) tag filter — or a view other than
            // Open, where this menu is what picks it — visible at a glance.
            Image(systemName: tagFilter == nil && (view == .open || !includesScope)
                  ? "line.3.horizontal.decrease"
                  : "line.3.horizontal.decrease.circle.fill")
        }
        .accessibilityLabel(Text(includesScope
                                 ? l10n.t(OrbitL10n.Sessions.listScopeOf, ["view": .text(view.localizedTitle(l10n))])
                                 : l10n.t(OrbitL10n.Sessions.listFiltersAndSettings)))
    }

    /// The options menu's tick: the checkmark on the chosen row, the same glyph fully transparent on
    /// the others, so an unchosen row still has an image and its title keeps the shared edge.
    private func tick(_ on: Bool) -> Image {
        on ? Image(systemName: "checkmark") : Image(uiImage: Self.clearTick)
    }

    private static let clearTick = UIImage(systemName: "checkmark")?
        .withTintColor(.clear, renderingMode: .alwaysOriginal) ?? UIImage()
    #endif

    // The sessions to show: the agent list, narrowed to the tag filter chip when one is active.
    private var shownSessions: [Session] {
        guard let f = tagFilter else { return paneSessions }
        return SessionFilter.withTag(paneSessions, tagID: f)
    }

    /// What the list's grouping is computed from, read off the models each pass — which is also
    /// what re-runs the body when one of them changes (see `SessionListingMemo`).
    private var listInputs: SessionListInputs {
        SessionListInputs(workspaceID: agent.id, sessions: agents.agentSessions,
                          pages: agents.pages(listScope(view)), placements: agents.placements(listScope(view)),
                          tagFilter: tagFilter,
                          folderID: folder?.folderID,
                          accountSessions: app.openProjectSessions, allSessions: agents.allProjectSessions,
                          folders: app.sessionFolders, projects: app.projects?.sidebarProjects ?? [],
                          watches: app.watches?.summaries ?? [:], view: view, groupByTag: groupByTag,
                          searching: isSearching, runnerOffline: agents.runnerIsOffline(agent.runnerId),
                          recaps: accountShowsRecaps, language: l10n.language)
    }

    /// The account's Session recaps switch, off only when explicitly turned off (`AppModel.user`
    /// carries the preferences). Read here so a toggle regroups the list into the lines it asks for.
    private var accountShowsRecaps: Bool { app.user?.preferences?.showRecaps ?? true }

    /// The whole grouping, from its inputs alone: static, so it cannot read a fact the memo's key
    /// does not carry.
    private static func grouping(_ inputs: SessionListInputs, _ lines: SessionLineCache) -> SessionListGrouping {
        let projectListing = Self.projectListing(inputs, lines)
        let folderListing = Self.folderListing(projectListing, inputs)
        let projectRows = Dictionary(uniqueKeysWithValues: projectListing.projects.map { ($0.id, $0) })
        return SessionListGrouping(projectListing: projectListing, folderListing: folderListing,
                                   timeSections: Self.timeSections(folderListing, inputs), projectRows: projectRows)
    }

    /// The recency sections the list draws, split out of the `ForEach` so the leading one can be
    /// rendered without its title (see the list body). Over what is left after the folders take
    /// theirs — a session inside a folder is drawn behind its row, not here (§3.3).
    private static func timeSections(_ folderListing: SessionFolderListing, _ inputs: SessionListInputs) -> [SessionTimeSection] {
        SessionTimeGrouping.sections(folderListing.sessions, pinnedFirst: inputs.view.isDrawnAsOpen && inputs.tagFilter == nil,
                                     attention: inputs.view.isDrawnAsOpen)
    }

    /// This workspace's list, split by folder (§3.3): the folder rows the list draws at its top,
    /// and the sessions left for the time sections. The grouping itself is the pure, tested
    /// `SessionFolderGrouping`; what this reads is what it needs — the workspace's own folders out
    /// of the owner's library, and its Runner's explicit-offline state, which silences a folder
    /// row's spinner exactly as it silences the workspace's own. Trash, a tag filter and Group by
    /// Tag all leave the folder rows empty (§3.3): each is a grouping of its own, and a second one
    /// stacked on the list would leave a session with two places to be.
    private static func folderListing(_ projectListing: SessionProjectListing, _ inputs: SessionListInputs) -> SessionFolderListing {
        if let folderID = inputs.folderID {
            let sessions = SessionProjectGrouping.listShowsProjects(view: inputs.view, byTag: inputs.byTag)
                ? projectListing.entries.map(\.timeGroupingSession)
                : SessionFolderGrouping.sessions(inputs.shownSessions, inFolder: folderID, view: inputs.view)
            return SessionFolderListing(folders: [], sessions: sessions)
        }
        guard SessionProjectGrouping.listShowsProjects(view: inputs.view, byTag: inputs.byTag) else {
            return SessionFolderGrouping.listing(inputs.shownSessions,
                                      folders: inputs.workspaceFolders,
                                      view: inputs.view,
                                      byTag: inputs.byTag,
                                      runnerOffline: inputs.runnerOffline)
        }
        return SessionFolderListing(folders: projectListing.folders,
                                    sessions: projectListing.entries.map(\.timeGroupingSession))
    }

    private static func projectListing(_ inputs: SessionListInputs, _ lines: SessionLineCache) -> SessionProjectListing {
        let l10n = OrbitL10n(inputs.language)
        if let paged = inputs.pagedListing(line: { lines.line(for: $0, watching: inputs.watch(for: $0.id),
                                                              recaps: inputs.recaps, l10n: l10n) },
                                           l10n: l10n) { return paged }
        let shownSessions = inputs.shownSessions
        // The grouping reads only the coordinators out of these, so only they are copied out of the
        // account's lists — not several hundred sessions each, concatenated whole on every pass.
        let isCoordinator = { (session: Session) in session.projectMembership?.role == .coordinator }
        let coordinators = inputs.allSessions.filter(isCoordinator) + inputs.accountSessions.filter(isCoordinator)
        // Only the sessions the grouping looks a watch up for — this list's own and the projects'
        // coordinators — not every session of the account, each a `PublicID` key conversion.
        let watched = shownSessions + coordinators
        return SessionProjectGrouping.listing(shownSessions,
                                      folders: inputs.workspaceFolders,
                                      projects: inputs.projects, view: inputs.view,
                                      byTag: inputs.byTag, searching: inputs.searching,
                                      folderID: inputs.folderID,
                                      workspaceID: inputs.workspaceID,
                                      runnerOffline: inputs.runnerOffline,
                                      coordinators: coordinators,
                                      contentSessions: inputs.view == .open ? inputs.accountSessions : inputs.allSessions,
                                      watching: Dictionary(watched.compactMap { session in
                                          inputs.watch(for: session.id).map { (session.id, $0) }
                                      }, uniquingKeysWith: { _, latest in latest }),
                                      line: { lines.line(for: $0, watching: inputs.watch(for: $0.id),
                                                         recaps: inputs.recaps, l10n: l10n) },
                                      l10n: l10n)
    }

    /// One folder's row: the glyph, name, count and the state it reports, as the whole row (the
    /// page it opens is pushed by the container's own navigation — a tap lands on `AppModel`'s one
    /// entry point for both shells). On iOS, swipe right reveals Pin/Unpin (full-swipe) + New Session
    /// and swipe left reveals Rename + Delete; the long-press / right-click menu stays the superset
    /// across all platforms, attached to the row itself since a `Button` does not pass its label's
    /// modifiers up to the `List` (see `SessionListRow`).
    private func folderRow(_ row: SessionFolderRow) -> some View {
        #if os(macOS)
        let onToggle: (() -> Void)? = row.sessionCount > 0 ? { toggleOpenInPlace(row) } : nil
        #else
        let onToggle: (() -> Void)? = nil
        #endif
        let content = Button { showFolderPage(row) } label: {
            SessionFolderRowView(row: row)
        }
        .buttonStyle(.plain)
        .orbitFolderRow(
            folder: row.folder, expanded: isOpenInPlace(row), onToggle: onToggle,
            onNewSession: { app.startComposingSession(inFolder: row.folder.id, of: agent.id) },
            onTogglePin: { app.setSessionFolderPinned(row.folder, pinned: !row.folder.isPinned) },
            onRename: { renamingFolder = row.folder },
            onDelete: { deletingFolder = SessionFolderDeletion(folder: row.folder) }
        )
        .sessionFolderDropTarget(folderID: row.folder.id, workspaceID: agent.id, drag: drag, app: app)
        .contextMenu {
            Button {
                app.startComposingSession(inFolder: row.folder.id, of: agent.id)
            } label: {
                Label(SessionFolderCopy.Words(l10n).newSession, systemImage: "square.and.pencil")
            }
            Button {
                app.setSessionFolderPinned(row.folder, pinned: !row.folder.isPinned)
            } label: {
                Label(row.folder.isPinned ? SessionFolderCopy.Words(l10n).unpin : SessionFolderCopy.Words(l10n).pin,
                      systemImage: row.folder.isPinned ? "pin.slash" : "pin")
            }
            Button {
                renamingFolder = row.folder
            } label: {
                Label(SessionFolderCopy.Words(l10n).rename, systemImage: "pencil")
            }
            Divider()
            Button(role: .destructive) {
                deletingFolder = SessionFolderDeletion(folder: row.folder)
            } label: {
                Label(SessionFolderCopy.Words(l10n).delete, systemImage: "trash")
            }
        }
        return folderSwipeable(row, content: content)
    }

    /// Attaches Option C folder swipe actions on iOS (47pt circles + 13pt labels via `CircleSwipeRow`
    /// on iOS 26 compact width, sharing `rowSwipe` with session rows; native `.swipeActions` on iPad
    /// regular width and iOS < 26). `.contextMenu` stays inside `content` so `.circleSwipeActions`
    /// remains outermost on the `List` row, matching `SessionListRow`. No-op on macOS.
    @ViewBuilder
    private func folderSwipeable<Row: View>(_ row: SessionFolderRow, content: Row) -> some View {
        #if os(iOS)
        let pinned = row.folder.isPinned
        let leading = [
            RowSwipeAction(title: pinned ? SessionFolderCopy.Words(l10n).unpin : SessionFolderCopy.Words(l10n).pin,
                           systemImage: pinned ? "pin.slash" : "pin", tint: .indigo) {
                app.setSessionFolderPinned(row.folder, pinned: !pinned)
            },
            RowSwipeAction(title: SessionFolderCopy.Words(l10n).newSessionSwipe,
                           systemImage: "square.and.pencil", tint: .blue) {
                app.startComposingSession(inFolder: row.folder.id, of: agent.id)
            },
        ]
        // Outermost first: left-to-right on screen reads Rename · Delete.
        let trailing = [
            RowSwipeAction(title: SessionFolderCopy.Words(l10n).deleteSwipe,
                           systemImage: "trash", tint: .red, role: .destructive) {
                deletingFolder = SessionFolderDeletion(folder: row.folder)
            },
            RowSwipeAction(title: SessionFolderCopy.Words(l10n).renameSwipe,
                           systemImage: "pencil.line", tint: .indigo) {
                renamingFolder = row.folder
            },
        ]
        if #available(iOS 26.0, *),
           SessionListPresentation.resolve(isCompactWidth: horizontalSizeClass == .compact) == .compact {
            content
                .circleSwipeActions(id: "folder:\(row.folder.id)", leading: leading, trailing: trailing,
                                    leadingFullSwipe: true, fullSwipeRemovesRow: false)
        } else {
            content
                .swipeActions(edge: .leading, allowsFullSwipe: true) {
                    ForEach(leading) { action in
                        Button(action: action.perform) { Label(action.title, systemImage: action.systemImage) }
                            .tint(action.tint)
                    }
                }
                .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                    // Never `.destructive` on the system swipe button — Delete asks confirmation first,
                    // so the row must stay put until the alert is answered.
                    ForEach(trailing) { action in
                        Button(action: action.perform) { Label(action.title, systemImage: action.systemImage) }
                            .tint(action.tint)
                    }
                }
        }
        #else
        content
        #endif
    }

    /// True while the list is showing search results in place of its sections. Always false on
    /// macOS, whose window searches from the ⌘K palette instead.
    private var isSearching: Bool {
        #if os(iOS)
        return !searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        #else
        return false
        #endif
    }

    #if os(iOS)
    /// Search results, standing in for the session sections while the field has text. They're the
    /// palette's rows (agent · what matched · snippet, with a Completed/Trash badge), not session
    /// rows: the search spans every agent and scope, so a hit has to say where it lives rather than
    /// pose as a row of *this* agent's list. Tapping one opens it, switching agent if it belongs to
    /// another.
    @ViewBuilder private var searchResults: some View {
        TitledListSection {
            ForEach(hits) { hit in
                Button { app.route(to: .session(hit.id)) } label: {
                    SessionSearchRow(hit: hit, query: hitsQuery)
                }
                .buttonStyle(.plain)
            }
        } title: {
            // Doubles as the short-query notice the palette keeps in its footer: below the
            // server's content threshold only names are matched, which is worth saying before
            // "no matches" reads as "this doesn't exist".
            Text(contentSearched
                 ? l10n.t(OrbitL10n.Sessions.listAllSessions)
                 : l10n.t(OrbitL10n.Sessions.listNamesOnly))
                .textCase(nil)
        }
    }

    /// Debounced server-side search behind the field. `.task(id:)` cancels the previous run on each
    /// keystroke, so the sleep *is* the debounce — a cancelled run never reaches the request.
    private func runSearch() async {
        let q = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else {
            hits = []
            hitsQuery = ""
            return
        }
        try? await Task.sleep(for: sessionSearchDebounce)
        if Task.isCancelled { return }
        searching = true
        defer { searching = false }
        guard let res = await app.searchSessions(q), !Task.isCancelled else { return }
        hits = res.hits
        contentSearched = res.contentSearched
        hitsQuery = res.q
    }
    #endif

    /// One row, wrapped for the container it is in. The row view itself is the same either way; what
    /// changes is who moves the screen — the three-column shell's `List` selection, or the row's own
    /// destination value on the compact stack. There is no third state for "highlighted but not
    /// openable" to live in: the highlight IS the pushed console in both shapes, so a tap always
    /// either selects a row that isn't the page showing or pushes the one that is.
    ///
    /// The entry itself — a project's row or a plain session's — is `SessionListEntryRow`, the one
    /// builder a folder's page also draws its rows through. Never wrap this outer List row in
    /// `.equatable()`: SwiftUI's List drops row traits (`.listRowBackground`, `.listRowInsets`,
    /// `.listRowSeparator`, `.swipeActions`) emitted inside an `EquatableView` subtree on both
    /// macOS and iOS. Row content short-circuits via `.equatable()` inside `SessionListRow` instead.
    @ViewBuilder private func listRow(_ s: Session, projects: [String: SessionProjectRow],
                                      marks: [String: SessionProjectMark],
                                      nextSessionID: String? = nil,
                                      nextProjectID: String? = nil) -> some View {
        SessionListEntryRow(
            session: s, project: projects[s.id], mark: marks[s.id], view: view, agentID: agent.id,
            navigation: rowNavigation, drag: drag, dropTargets: folderDropTargets,
            nextSessionID: nextSessionID, nextProjectID: nextProjectID,
            onTag: { taggingSession = $0 }, onShare: { sharingSession = $0 }, onMove: { movingSession = $0 })
    }

    /// Whether this list is drawing folder rows: not Trash, and not under a tag filter, Group by
    /// Tag or search (`SessionFolderGrouping.listShowsFolders`). Also written back to the model, so
    /// a session opened by id knows whether this list has a folder's page to show.
    private var listShowsFolders: Bool {
        !isSearching && SessionFolderGrouping.listShowsFolders(view: view, byTag: tagFilter != nil || groupByTag)
    }

    /// Somewhere to drop a row: this workspace's folder rows over the list (none in Trash or by tag),
    /// or — inside a user folder on macOS — the folder head itself (No Folder).
    private var folderDropTargets: Bool {
        if folder != nil { return !isSearching }
        #if os(iOS)
        if let covered { return listShowsFolders && covered.workspaceHasFolders }
        #endif
        return listShowsFolders && app.sessionFolders.contains { $0.workspaceId == agent.id }
    }

    /// New Folder…: make the folder in this workspace and keep it, so its row draws at
    /// the top of this very list. A refusal (a name the workspace already has is a 409) leaves its
    /// reason up as an alert, with the draft kept for another try.
    private func createFolderFromMenu() {
        guard let name = SessionMoveLogic.folderName(newFolderDraft) else { return }
        Task {
            if let refused = await app.createSessionFolder(named: name, in: agent) {
                newFolderFailure = refused
            }
        }
    }

    private var newFolderFailed: Binding<Bool> {
        Binding(get: { newFolderFailure != nil }, set: { if !$0 { newFolderFailure = nil } })
    }

    /// One tag's sessions under the tag's header band. The section is the row the list's ForEach
    /// draws, so the ForEach closure holds no branch of its own.
    @ViewBuilder private func tagGroupSection(_ section: SessionTagSection) -> some View {
        TitledListSection {
            ForEach(Array(section.sessions.enumerated()), id: \.element.id) { idx, s in
                let nextID = idx + 1 < section.sessions.count ? section.sessions[idx + 1].id : nil
                SessionListEntryRow(
                    session: s, project: nil, mark: nil, view: view, agentID: agent.id,
                    navigation: rowNavigation, drag: drag, dropTargets: folderDropTargets,
                    nextSessionID: nextID,
                    onTag: { taggingSession = $0 }, onShare: { sharingSession = $0 }, onMove: { movingSession = $0 })
            }
        } title: {
            tagSectionHeader(section.tag)
        }
    }

    @ViewBuilder private func tagSectionHeader(_ tag: SessionTag?) -> some View {
        if let tag {
            HStack(spacing: 6) {
                Circle().fill(Color(tagHex: tag.color)).frame(width: 8, height: 8)
                Text(tag.name).textCase(nil)
            }
        } else {
            Text(l10n.t(OrbitL10n.Sessions.listUntagged)).textCase(nil)
        }
    }

    /// A folding section's header (Pinned, Needs you): its title, and at the trailing edge a chevron
    /// that points down while the rows show and right once they are folded away (one glyph turned,
    /// never two swapped — as the cards' chevrons). The whole band is the button, not just the chevron.
    private func foldSectionHeader(_ title: String, folded: Binding<Bool>) -> some View {
        let pinned = title == "Pinned"
        let shows = l10n.t(pinned ? OrbitL10n.Sessions.listPinnedShows : OrbitL10n.Sessions.listNeedsYouShows)
        let hides = l10n.t(pinned ? OrbitL10n.Sessions.listPinnedHides : OrbitL10n.Sessions.listNeedsYouHides)
        return Button {
            withAnimation { folded.wrappedValue.toggle() }
        } label: {
            HStack {
                Text(SessionSectionL10n.title(title, l10n)).textCase(nil)
                Spacer()
                Image(systemName: "chevron.right")
                    .rotationEffect(.degrees(folded.wrappedValue ? 0 : 90))
                    .accessibilityHidden(true)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(.isHeader)
        .accessibilityHint(folded.wrappedValue ? shows : hides)
    }

    #if os(iOS)
    /// The ids of the items a Needs you row waits on that are drawn as the landed card.
    private static func landedItemIDs(_ session: Session) -> [String] {
        (session.ownerItems ?? []).filter { $0.kind == .landedWithoutConfirmation }.map(\.itemId)
    }

    /// Read the row's project for those items, so their card can be drawn under it. A row outside
    /// Needs you, or waiting on none, draws none; a failed read leaves what was drawn, and the row
    /// still says what it waits on.
    private func loadLanded(_ session: Session, inNeedsYou: Bool) async {
        let ids = Self.landedItemIDs(session)
        guard inNeedsYou, !ids.isEmpty, let projectID = session.projectId else {
            landedRows[session.id] = nil
            return
        }
        guard let read = await app.landedItems(projectID: projectID) else { return }
        landedRows[session.id] = read.filter { ids.contains($0.itemId) }
    }

    /// The landed card under its Needs you row: Accept here, or Chat about this in the conversation.
    private func landedCard(_ row: ProjectOpenItemRow, session: Session) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            LandedItemCard(row: row,
                           sessionLink: ExceptionCards.landedSessionLink(row),
                           canAccept: ExceptionCards.landedAcceptable(row),
                           sending: acceptingLanded != nil,
                           accept: { acceptLanded(row, session: session) },
                           chat: {
                               PlatformHaptics.tap()
                               app.openSessionRow(session)
                           })
            if let refusal = landedRefusals[row.itemId] {
                Text(refusal).font(.orbitLabel).foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 10, trailing: 16))
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
    }

    private func acceptLanded(_ row: ProjectOpenItemRow, session: Session) {
        guard acceptingLanded == nil, let projectID = session.projectId else { return }
        PlatformHaptics.tap()
        acceptingLanded = row.itemId
        Task {
            let refusal = await app.acceptLandedItem(projectID: projectID, row)
            landedRefusals[row.itemId] = refusal
            if refusal == nil { landedRows[session.id]?.removeAll { $0.itemId == row.itemId } }
            acceptingLanded = nil
        }
    }
    #endif

    /// The fold of a section that folds to its header (Pinned, Needs you); nil for one that doesn't.
    private func sectionFold(_ title: String) -> Binding<Bool>? {
        switch title {
        case "Pinned": return $pinnedCollapsed
        case "Needs you": return $needsYouCollapsed
        default: return nil
        }
    }
}

/// Where a list's loaded rows end with more behind them (`AgentsModel.listEnd`).
struct SessionListEnd: Hashable {
    let scope: SessionListScope
    let mark: String
}

/// The last row of a list with more behind what is loaded: coming on screen it reads the next page, as
/// the web's list does at its end, and shows a spinner while that is on its way. The lists give it its
/// `end` as identity, so the page that lands puts a new one under its rows, which reads on only if it
/// is on screen itself.
struct SessionListEndRow: View {
    let agents: AgentsModel
    let end: SessionListEnd

    var body: some View {
        Color.clear
            .frame(height: 28)
            .overlay {
                if agents.isLoadingMore(end.scope) { ProgressView().controlSize(.small) }
            }
            .listRowSeparator(.hidden)
            .listRowBackground(Color.clear)
            .selectionDisabled()
            // Not `.task`: the row scrolling off must not cancel the read.
            .onAppear { Task { await agents.loadNextPage(end.scope) } }
    }
}

/// A titled section of a session list — the workspace list's, a folder page's, and a project
/// page's. The title is the section's first row rather than a `Section` header on both platforms:
/// a plain list pins its section headers (`NSTableView` floating group rows on macOS, sticky
/// headers on iOS), so "Pinned" / "Today" / "Yesterday" stuck at the top as the rows scrolled.
/// Neither web (`SessionListWindow`) nor iOS sticks section titles — they scroll away with their
/// rows. The title row carries no separator, cannot be selected, and keeps heading semantics.
struct TitledListSection<Rows: View, Title: View>: View {
    let rows: Rows
    let title: Title

    init(@ViewBuilder _ rows: () -> Rows, @ViewBuilder title: () -> Title) {
        self.rows = rows()
        self.title = title()
    }

    var body: some View {
        #if os(iOS)
        Section {
            title
                .font(.headline)
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .listRowInsets(EdgeInsets(top: 20, leading: 20, bottom: 6, trailing: 20))
                .listRowSeparator(.hidden)
                .selectionDisabled()
                .accessibilityAddTraits(.isHeader)
            rows
        }
        #else
        // The web's day headers (`.session-section-head`: 12 semibold in `--text-4`,
        // `padding: 12px 2px 4px` inside the 20pt pane gutter, no divider). Emitted directly via
        // `Group` rather than `Section` — on macOS `List(.plain)`, even a headerless `Section`
        // emits an implicit floating AppKit group row (`isGroupRowStyle == true`), whereas flat
        // rows let Pinned, Needs you, and date headings scroll away like web's `SessionListWindow`.
        Group {
            title
                .font(.orbitMeta.weight(.semibold))
                .foregroundStyle(OrbitTokens.Palette.text4)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 12)
                .padding(.bottom, 4)
                .padding(.leading, OrbitTokens.Space.listRowPaneLeading + 2)
                .padding(.trailing, OrbitTokens.Space.listRowPaneTrailing + 2)
                .listRowInsets(EdgeInsets())
                .listRowSeparator(.hidden)
                .listRowBackground(Color.clear)
                .selectionDisabled()
                .accessibilityAddTraits(.isHeader)
            rows
        }
        #endif
    }
}

#if os(macOS)
/// The session column's search button (`.session-search`): takes `--bg-hover`, `--border` and
/// `--text-2` under the pointer, matching web.
private struct MacSessionSearchButton: View {
    @Environment(\.l10n) private var l10n
    let action: () -> Void
    @State private var hovering = false
    /// ⌘ is held down: only then does the ⌘K hint show, as the sidebar's ⌘1…⌘9 do.
    @State private var commandHeld = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                Text(l10n.t(OrbitL10n.Common.searchSessions))
                    .lineLimit(1)
                Spacer(minLength: 8)
                if commandHeld {
                    Text("⌘K")
                        .font(.orbitMeta)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .padding(.horizontal, 5)
                        .frame(height: 18)
                        .overlay(RoundedRectangle(cornerRadius: 4).strokeBorder(OrbitTokens.Palette.border))
                }
            }
            .font(.orbitListTitle)
            .foregroundStyle(hovering ? OrbitTokens.Palette.text2 : OrbitTokens.Palette.text3)
            .padding(.horizontal, OrbitTokens.Space.listRowH)
            .frame(maxWidth: .infinity, minHeight: 34)
            .background(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row + 2, style: .continuous)
                .fill(hovering ? OrbitTokens.Palette.bgHover : OrbitTokens.Palette.bgSunken))
            .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row + 2, style: .continuous)
                .strokeBorder(hovering ? OrbitTokens.Palette.border : OrbitTokens.Palette.borderSubtle))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hovering = $0 }
        .trackCommandKeyHeld($commandHeld)
        .help(l10n.t(OrbitL10n.Sessions.listSearchEvery))
    }
}

/// The session column's view menu trigger (`.session-scope-menu`): takes `--bg-sunken` and
/// `--text-2` under the pointer, and `--brand` / `--brand-tint` once scoped outside Open or
/// narrowed/grouped by tag, matching web.
private struct MacScopeMenuLabel: View {
    let title: String
    var isActive: Bool = false
    @State private var hovering = false

    var body: some View {
        HStack(spacing: 4) {
            Text(title)
                .foregroundStyle(isActive ? OrbitTokens.Palette.brand
                                 : (hovering ? OrbitTokens.Palette.text2 : OrbitTokens.Palette.text3))
            Image(systemName: "chevron.down")
                .font(.orbitScopeChevron)
                .foregroundStyle(isActive ? OrbitTokens.Palette.brand
                                 : (hovering ? OrbitTokens.Palette.text3 : OrbitTokens.Palette.text4))
        }
        .font(.orbitListSubtitle)
        .padding(.horizontal, 6)
        .padding(.vertical, 2)
        .background(
            RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                .fill(isActive ? OrbitTokens.Palette.brandTint
                      : (hovering ? OrbitTokens.Palette.bgSunken : Color.clear))
        )
        .contentShape(Rectangle())
        .onHover { hovering = $0 }
    }
}
#endif

/// The agent edit form, presented as a sheet from the content column's toolbar gear (it used to be
/// the "Settings" half of a Sessions/Settings segmented switch).
struct AgentSettingsSheet: View {
    @Environment(\.l10n) private var l10n
    let agents: AgentsModel
    let agent: Agent
    var opensAddMachine = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            AgentFormContent(agents: agents, agent: agents.agent(agent.id) ?? agent, opensAddMachine: opensAddMachine)
                .navigationTitle(l10n.t(OrbitL10n.Sessions.listWorkspaceSettings, ["name": .text(agent.name)]))
        }
        .teamAdminOnly { dismiss() }
        // A sizing hint for the macOS sheet only. On iOS a sheet is bound to the screen width, so
        // forcing a 480pt minimum overflows an iPhone (~390pt) — the form then centres wider than
        // the viewport and clips both edges (title/leading labels cut off). Let iOS size natively.
        #if os(macOS)
        .frame(minWidth: 480, minHeight: 520)
        #endif
    }
}

/// Detail (right) column for the Agents section: the live console for the session selected in the
/// content column — mirroring how Open renders ConsoleView in its detail pane.
func newSessionDraftIdentity(_ agent: Agent, folderID: String? = nil) -> String {
    [
        agent.id, agent.defaultProvider,
        agent.effort ?? "",
        // The folder whose page the draft was opened from is part of the draft's identity: the same
        // workspace's ✎ outside a folder and ✎ inside one are two different drafts, and the one
        // that creates a session files it in its folder (§3.3).
        folderID ?? "",
    ].joined(separator: "|")
}

struct AgentConsoleDetail: View {
    @Environment(AppModel.self) private var app
    #if os(iOS)
    @Environment(\.iPadTaskSidebarWidth) private var iPadTaskSidebarWidth
    /// The widths the reader dragged the right sidebar to, 0 while never dragged.
    @AppStorage("orbit.iPadProjectColumnWidth") private var projectColumnWidth = 0.0
    @AppStorage("orbit.iPadTaskSidebarWidth") private var taskSidebarWidth = 0.0
    @State private var detailWidth = 0.0
    #else
    /// Tracks the last seen (sessionID, coordinatedProjectID) so a live promotion (`project_create`)
    /// unfolds and opens the project column beside the conversation without firing on ordinary opens.
    @State private var lastSeenSessionID: String?
    @State private var lastSeenCoordinatedProjectID: String?
    @State private var hasSeenSessionState = false

    private struct CoordinatorPromotionKey: Equatable {
        let sessionID: String?
        let hasRecord: Bool
        let projectID: String?
    }

    private var coordinatorPromotionKey: CoordinatorPromotionKey {
        guard let sid = app.selectedAgentSessionID else {
            return CoordinatorPromotionKey(sessionID: nil, hasRecord: false, projectID: nil)
        }
        guard let session = app.session(id: sid) else {
            return CoordinatorPromotionKey(sessionID: sid, hasRecord: false, projectID: nil)
        }
        let projectID = session.projectMembership?.role == .coordinator ? session.projectMembership?.projectId : nil
        return CoordinatorPromotionKey(sessionID: sid, hasRecord: true, projectID: projectID)
    }
    #endif

    /// Whether the pane shows the new-session draft: the one ✎ / New session / ⌘N put on the stack,
    /// and whenever no session is open, as web's right pane composes when none is selected. The detail
    /// column is on screen beside the session list, so a folder's or a project's page alone on the
    /// stack is that column's page (§3.3), not this pane's.
    /// It is this view's reading of the stack rather than a `.compose` frame the model pushes: both
    /// iOS shells share the stack, and a frame pushed for the wide one would open the phone's on a
    /// draft instead of its list once the window narrows.
    private var showsDraft: Bool {
        app.composingAgentSession || app.selectedAgentSessionID == nil
    }

    /// The workspace the draft runs in — matching `AgentContentColumn.workspaceList` so an open
    /// folder's draft always resolves the same workspace as its session list.
    private var draftAgentID: String? {
        #if os(macOS)
        return app.folderColumn?.agentID ?? app.selectedAgentID
        #else
        return app.selectedAgentID
        #endif
    }

    /// The folder the draft files its session in: the one its frame names (✎ / New session on a
    /// folder's page) or, for the draft drawn at the pane's root, the folder whose page the column
    /// shows — the draft that page's New session opens, so pressing it focuses this one instead of
    /// starting another.
    private var draftFolderID: String? {
        if !app.composingAgentSession {
            #if os(macOS)
            return app.folderPage?.folderID ?? app.folderColumn?.folderID
            #else
            return app.folderPage?.folderID
            #endif
        }
        return app.composingFolderID
    }

    /// Whether an active session conversation is currently shown (not guest, machine draft, or compose).
    private var showsActiveConversation: Bool {
        app.guestSessionID == nil && app.machineDraftRunnerID == nil && !showsDraft && app.selectedAgentSessionID != nil
    }

    var body: some View {
        #if os(iOS)
        // Seat the docked Task right sidebar beside the conversation on a roomy iPad window, with
        // an opaque white surface, as every column's, rather than iPadOS 26's translucent inspector glass. While an
        // active conversation is showing, hide the split detail's outer nav bar because
        // `ConsoleView.iPadHeader` draws the conversation's own header (title, `Task ›`, `⋯`)
        // strictly across the conversation column.
        // The project's sessions sit in a column at the conversation's right edge, as on the Mac and
        // web desktop (docs/mocks/project-sessions-column): docked while the conversation keeps its
        // 480pt beside it, otherwise floating over its edge once the header's button asks for it.
        // A docked task holds the right-hand slot first, as on the Mac.
        let projectColumn: SessionProjectAddress? = showsActiveConversation && iPadTaskSidebarWidth == nil
            ? app.iPadProjectColumnAddress : nil
        let projectOverlay = projectColumn != nil && app.iPadProjectColumnVisibility.overlay
        let projectWidth = CGFloat(AppModel.iPadProjectColumnWidth)
        HStack(spacing: 0) {
            detailContent
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .overlay(alignment: .trailing) {
                    if projectOverlay, let address = projectColumn {
                        SessionProjectPage(address: address, rowNavigation: .selection,
                                           onClose: { app.setIPadProjectColumnFolded(true) })
                            .frame(width: projectWidth)
                            .frame(maxHeight: .infinity)
                            // The shadow is the pane's own: on the page it falls from every row too.
                            .background(Color(uiColor: .systemBackground)
                                .shadow(color: .black.opacity(0.18), radius: 12).ignoresSafeArea())
                    }
                }
            if showsActiveConversation, let sidebarWidth = iPadTaskSidebarWidth {
                IPadSidebarDivider(stored: $taskSidebarWidth, detailWidth: detailWidth, fallback: Double(sidebarWidth))
                TaskOverPagePanel(docked: true, hereSessionID: app.selectedAgentSessionID)
                    .frame(width: CGFloat(IPadRightSidebarWidth.width(
                        stored: taskSidebarWidth, detailWidth: detailWidth, fallback: Double(sidebarWidth))))
                    .frame(maxHeight: .infinity)
                    .background(Color(uiColor: .systemBackground).ignoresSafeArea())
            } else if !projectOverlay, let address = projectColumn {
                IPadSidebarDivider(stored: $projectColumnWidth, detailWidth: detailWidth,
                                   fallback: AppModel.iPadProjectColumnWidth)
                SessionProjectPage(address: address, rowNavigation: .selection,
                                   onClose: { app.setIPadProjectColumnFolded(true) })
                    .frame(width: CGFloat(IPadRightSidebarWidth.width(
                        stored: projectColumnWidth, detailWidth: detailWidth, fallback: AppModel.iPadProjectColumnWidth)))
                    .frame(maxHeight: .infinity)
                    .background(Color(uiColor: .systemBackground).ignoresSafeArea())
            }
        }
        .background(IPadRightSidebarSwipe(open: openRightSidebarAction))
        .onGeometryChange(for: Double.self) { Double($0.size.width) } action: { width in
            detailWidth = width
            app.updateIPadProjectColumnLayout(detailWidth: width)
        }
        .toolbar(showsActiveConversation ? .hidden : .automatic, for: .navigationBar)
        #else
        detailContent
        #endif
    }

    #if os(iOS)
    /// What a swipe left from the pane's right edge does: the header's Project sessions button, or its
    /// `Task ›` pill for a run outside any project. Nil while the right-hand slot is taken or the
    /// conversation has neither.
    private var openRightSidebarAction: (() -> Void)? {
        guard showsActiveConversation, app.taskOverPageID == nil, app.iPadProjectColumnAddress == nil,
              let session = app.selectedAgentSessionID.flatMap({ app.session(id: $0) }) else { return nil }
        if let projectID = SessionProjectSheet.projectID(of: session) {
            return { app.toggleIPadProjectColumn(projectID: projectID, session: session) }
        }
        if session.taskId != nil, session.effectiveLifecycleState != .trash {
            return { app.toggleTaskSidebar(for: session) }
        }
        return nil
    }
    #endif

    @ViewBuilder
    private var detailContent: some View {
        if let guestID = app.guestSessionID {
            // A session somebody shared with this account: its guest view (Shared with me, or a
            // session id the owner's read found nothing of yours at).
            GuestSessionView(sessionID: guestID)
                .id(guestID)
        } else if let runnerID = app.machineDraftRunnerID {
            // A machine's own new session page, whose Set up row put it here (board rule 1).
            MachineDraftPage(runnerID: runnerID)
                .id(runnerID)
        } else if app.selectedAgentSessionID == nil,
                  app.launchSnapshotRestoring || app.provisionalSessionPreloading {
            // Local snapshot / provisional transcript decode is finishing off-main (~5–15 ms):
            // hold a clean canvas instead of flashing the empty draft.
            Color.clear
        } else if showsDraft, let registry = app.consoleRegistry, let agents = app.agents,
                  let id = draftAgentID, let agent = agents.agent(id) {
            // Draft compose state: the same ComposerView a live console uses, but its send creates a
            // new session, after which we open that session's console. One branch for both drafts, so
            // ✎ over the root's keeps what was typed — and only the one asked for takes focus: a
            // keyboard raised on every launch and workspace switch would cover half the screen.
            NewSessionView(agent: agent, registry: registry,
                           defaultModel: agents.effectiveDefaultModel(for: agent),
                           configuredProviders: agents.configuredProviders,
                           configuredProvidersLoaded: agents.configuredProvidersLoaded,
                           providerPools: agents.providerPools,
                           sharedPools: agents.sharedPools,
                           modelCatalog: agents.modelCatalog(for: agent.recommendedRunnerID),
                           defaultEffort: app.user?.preferences?.defaultEffort,
                           // ✎ on a folder's page: the draft's frame names the folder, and the
                           // session it creates lands in it (§3.3).
                           folderID: draftFolderID,
                           focusesComposer: app.composingAgentSession,
                           // The session column beside this pane names the workspace already.
                           workspaceTitleInBar: false) { session in
                app.openCreatedAgentSession(session)
            }
            // Rebuild when settings change the selected Agent's execution identity/defaults too;
            // @State would otherwise retain the old provider after an in-place Agent edit.
            .id(newSessionDraftIdentity(agent, folderID: draftFolderID))
        } else if let sid = app.selectedAgentSessionID, let registry = app.consoleRegistry {
            // No `.id(sid)`: reuse the warm cached console and swap streams via `.task(id:)`.
            // A just-created session isn't in the Open list yet, so fall back to the agent
            // we're viewing for `/` autocomplete scoping. On macOS the right-hand project column
            // renders as its own separate rounded panel beside this panel in `MacPagePanel`.
            ConsoleView(sessionID: sid, agentID: app.agentID(for: sid) ?? app.selectedAgentID, registry: registry)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                #if os(macOS)
                .onChange(of: coordinatorPromotionKey, initial: true) { _, now in
                    let sameSession = hasSeenSessionState && now.sessionID != nil && lastSeenSessionID == now.sessionID
                    let promoted = sameSession && lastSeenCoordinatedProjectID == nil && now.projectID != nil
                    if now.hasRecord {
                        lastSeenSessionID = now.sessionID
                        lastSeenCoordinatedProjectID = now.projectID
                        hasSeenSessionState = true
                    } else if lastSeenSessionID != now.sessionID {
                        lastSeenSessionID = now.sessionID
                        lastSeenCoordinatedProjectID = nil
                        hasSeenSessionState = false
                    }
                    if promoted, let projectID = now.projectID, let sid = now.sessionID,
                       let session = app.session(id: sid) {
                        app.promoteOpenSessionToCoordinator(projectID: projectID, session: session)
                    }
                }
                #endif
        } else {
            // No workspace to compose in, or the workspace list is still loading: the column beside
            // this pane says which.
            Color.clear
        }
    }
}

#if os(iOS)
/// The line between the conversation and the iPad's docked right sidebar, which drags to resize it: a
/// grip marks the place, and a finger-wide strip over the line takes the drag.
private struct IPadSidebarDivider: View {
    @Binding var stored: Double
    let detailWidth: Double
    /// The sidebar's width while never dragged.
    let fallback: Double
    @State private var dragStart: Double?

    var body: some View {
        HStack(spacing: 0) {
            Divider().ignoresSafeArea()
        }
        .overlay {
            Capsule()
                .fill(dragStart == nil ? Color(uiColor: .tertiaryLabel) : Color.accentColor)
                .frame(width: 5, height: 36)
        }
        .overlay {
            Color.clear
                .frame(width: 24)
                .contentShape(Rectangle())
                .hoverEffect(.highlight)
                .gesture(drag)
                // Clear the 52pt conversation header so the trailing ⋯ button stays tappable
                // to its right edge.
                .padding(.top, 52)
        }
        // Over both neighbours, whose own touches would otherwise take the strip's halves.
        .zIndex(1)
        .accessibilityHidden(true)
    }

    private var drag: some Gesture {
        DragGesture(minimumDistance: 1, coordinateSpace: .global)
            .onChanged { value in
                let start = dragStart
                    ?? IPadRightSidebarWidth.width(stored: stored, detailWidth: detailWidth, fallback: fallback)
                if dragStart == nil { dragStart = start }
                let range = IPadRightSidebarWidth.range(detailWidth: detailWidth, fallback: fallback)
                stored = min(max(start - Double(value.translation.width), range.lowerBound), range.upperBound)
            }
            .onEnded { _ in dragStart = nil }
    }
}

/// Opens the iPad's right sidebar on a swipe left from the conversation's right edge. A UIKit pan on the
/// pane's own view, so the strip takes no taps from what is under it, a drag up or down still scrolls
/// the transcript, and a sheet over the pane is left alone.
private struct IPadRightSidebarSwipe: UIViewRepresentable {
    /// Nil while there is nothing to open.
    let open: (() -> Void)?

    func makeUIView(context: Context) -> MarkerView { MarkerView() }
    func updateUIView(_ view: MarkerView, context: Context) { view.open = open }
    static func dismantleUIView(_ view: MarkerView, coordinator: ()) { view.detach() }

    /// Marks where the pane is; the pan sits on the view of the controller that draws the pane.
    final class MarkerView: UIView, UIGestureRecognizerDelegate {
        var open: (() -> Void)?
        private lazy var pan: UIPanGestureRecognizer = {
            let pan = UIPanGestureRecognizer(target: self, action: #selector(panned))
            pan.maximumNumberOfTouches = 1
            pan.delegate = self
            return pan
        }()

        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
        }
        required init?(coder: NSCoder) { fatalError("not used") }

        override func didMoveToWindow() {
            super.didMoveToWindow()
            detach()
            guard window != nil else { return }
            var responder: UIResponder? = next
            while let current = responder, !(current is UIViewController) { responder = current.next }
            (responder as? UIViewController)?.view.addGestureRecognizer(pan)
        }

        func detach() { pan.view?.removeGestureRecognizer(pan) }

        @objc private func panned() {
            guard pan.state == .changed,
                  Double(pan.translation(in: self).x) <= -IPadRightSidebarEdgeSwipe.openDistance,
                  let open else { return }
            // One opening a drag: disabling cancels the rest of this one.
            pan.isEnabled = false
            pan.isEnabled = true
            open()
        }

        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            open != nil && IPadRightSidebarEdgeSwipe.starts(x: Double(touch.location(in: self).x),
                                                            paneWidth: Double(bounds.width))
        }

        override func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard recognizer === pan else { return super.gestureRecognizerShouldBegin(recognizer) }
            let velocity = pan.velocity(in: self)
            return IPadRightSidebarEdgeSwipe.begins(velocityX: Double(velocity.x), velocityY: Double(velocity.y))
        }

        /// The transcript, or a wide table in it, scrolls once this pan has declined the drag.
        func gestureRecognizer(_ recognizer: UIGestureRecognizer,
                               shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            other is UIPanGestureRecognizer && other.view is UIScrollView
        }
    }
}
#endif

/// The draft composer shown in the Agents detail pane while composing a new session. Mirrors the
/// web "new session" state: an empty-transcript hint over the *same* `ComposerView` a live console
/// uses, backed by a draft `ConsoleModel` whose send calls `createSession` (not `sendTurn`) and then
/// hands the new session back so the console takes over. Reusing `ComposerView` keeps the new-session
/// input at full parity — the `+` menu, `!`-shell, slash autocomplete, attachments, and the
/// model/permission/effort footer — instead of the simplified field it used to carry.
struct NewSessionView: View {
    /// Where the status cards end, room under the last one included (see the cards' scroll view).
    private static let statusCardsEnd = "status-cards-end"
    let agent: Agent
    /// Runtime-reported default resolved before this draft is constructed.
    let defaultModel: String
    /// Already-loaded configured-provider identities, needed to resolve the Runtime capability of
    /// a custom model alias before the draft's first asynchronous refresh.
    let configuredProviders: [ConfiguredProvider]
    let configuredProvidersLoaded: Bool
    /// The account pools the parent has loaded, so a workspace that runs on one opens on its tile.
    let providerPools: [ProviderPool]
    /// The shared pools this account is in, which the draft offers beside its own (`draft.allPools`).
    let sharedPools: [SharedPool]
    /// The owning runner's cached model catalogue — what `defaultModel` was resolved from, and what
    /// NAMES it. Passed in so the first frame reads the same label the picker will settle on.
    let modelCatalog: RunnerModelCatalog?
    /// The account's synced default reasoning effort (`user.preferences.defaultEffort`), used to
    /// seed the effort pill so a value picked on web/another device carries here. Optional because
    /// a restored-token launch primes `user` asynchronously — the seed below reacts to it arriving.
    let defaultEffort: String?
    /// The folder whose page opened this draft, if any (a folder page's ✎): the session it creates
    /// is filed in that folder (docs/session-folders-move-design.md §3.3).
    let folderID: String?
    /// Whether the composer takes focus as it appears: true wherever someone asked for the draft. An
    /// iPad's detail column also draws it unasked, at the root of the stack (`AgentConsoleDetail`),
    /// and ✎ then turns this on for that same view.
    let focusesComposer: Bool
    /// Whether the iOS navigation bar names the workspace. The iPad detail pane leaves this to
    /// the session column beside it; the phone's pushed draft needs its own title.
    let workspaceTitleInBar: Bool
    @State private var draft: ConsoleModel
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    @State private var showEnginePicker = false
    #if os(macOS)
    @State private var hoveringEngineHero = false
    #endif
    /// Transient confirmation pill shown under the hero after switching engines (web's `.np-note`).
    @State private var engineSwitchNote: EngineSwitchNote? = nil

    private struct OrbitOfferRead: Equatable {
        let runnerID: String?
        let engines: [RunnerEngineHealth]?
        let managed: ManagedRunnerDisplayKind?
        let connecting: Bool
    }

    private struct EngineSwitchNote: Equatable {
        let id = UUID()
        let text: String
    }

    init(agent: Agent, registry: ConsoleRegistry, defaultModel: String,
         configuredProviders: [ConfiguredProvider] = [],
         configuredProvidersLoaded: Bool = false,
         providerPools: [ProviderPool] = [],
         sharedPools: [SharedPool] = [],
         modelCatalog: RunnerModelCatalog? = nil,
         defaultEffort: String? = nil,
         folderID: String? = nil,
         focusesComposer: Bool = true,
         workspaceTitleInBar: Bool = true,
         onCreated: @escaping (Session) -> Void) {
        self.agent = agent
        self.defaultModel = defaultModel
        self.configuredProviders = configuredProviders
        self.configuredProvidersLoaded = configuredProvidersLoaded
        self.providerPools = providerPools
        self.sharedPools = sharedPools
        self.modelCatalog = modelCatalog
        self.defaultEffort = defaultEffort
        self.folderID = folderID
        self.focusesComposer = focusesComposer
        self.workspaceTitleInBar = workspaceTitleInBar
        _draft = State(initialValue: registry.draftModel(
            for: agent, defaultModel: defaultModel,
            configuredProviders: configuredProviders,
            configuredProvidersLoaded: configuredProvidersLoaded,
            providerPools: providerPools,
            sharedPools: sharedPools,
            modelCatalog: modelCatalog, accountDefaultEffort: defaultEffort,
            folderID: folderID,
            onCreated: onCreated))
    }

    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL

    var body: some View {
        VStack(spacing: 0) {
            if let bubble = draft.draftPendingBubble {
                // The first message, waiting for its session: the conversation it opens, drawn from its
                // first bubble on, top-aligned in the engine picker's place (web `draftPending`;
                // docs/mocks/composer-sending-bubble, board 03). `Not sent` brings Retry and Put back.
                ScrollView {
                    VStack(alignment: .leading, spacing: 12) {
                        UserBubbleView(bubble: bubble)
                            .frame(maxWidth: .infinity)
                            .accessibilityIdentifier("draft-pending-bubble")
                        // Held because no model is connected: Orbit's own is offered under it.
                        if draft.orbitHeld, let offer = draft.orbitOffer {
                            OrbitModelOfferCard(draft: draft, modelName: offer.model.label).orbitCardWidth()
                        }
                    }
                    .padding([.horizontal, .top], 16)
                }
                .fadesIntoComposerBand()
                // The image cache a user bubble reads for its attachments; the live console injects it, and
                // this page is not under one.
                .environment(draft.attachments)
                .environment(\.notSentActions, NotSentActions(
                    retry: { [draft] _ in Task { await draft.retryDraftPending() } },
                    putBack: { [draft] _ in draft.putBackDraftPending() },
                    retryEnabled: !draft.sending))
            } else if draft.localStatusCards.isEmpty {
                VStack(spacing: 18) {
                    #if os(macOS)
                    if app.projectDraftIntent { projectIntentTitle }
                    #endif
                    // Which engine runs this session is the hero — the native port of web's
                    // `NewSessionProviderHero`: the vendor's own mark and the engine's name as one
                    // tappable identity, opening an anchored popover on macOS/iPad and a bottom sheet
                    // on compact iOS. Which provider of it the session spends is the composer's
                    // Provider menu's to pick and to say.
                    VStack(spacing: 12) {
                        engineHeroButton
                        placePill
                        #if os(iOS)
                        // The machine sits under the place, so everything about where it runs is one group
                        // (docs/mocks/ios-machine-picker, option A).
                        if let agents = app.agents {
                            WorkspaceMachinePicker(console: draft, workspace: agent, agents: agents, inHero: true)
                                .padding(.top, -4)
                        }
                        #endif
                        NewSessionAudience(draft: draft)
                        if let note = engineSwitchNote {
                            engineSwitchNotePill(note.text)
                                .transition(.opacity.combined(with: .scale(scale: 0.96)))
                        }
                    }
                    .animation(.easeOut(duration: 0.18), value: engineSwitchNote)
                    VStack(spacing: 5) {
                        // The draft moved off what the workspace last ran on, which can't run here
                        // (board docs/mocks/new-session-usable-default ② ③): say what it uses now
                        // and why, with the same route to the reason (web parity).
                        if draft.draftFallback != nil, let from = draft.rememberedDraftEngine,
                           let line = SessionProviderChoices.fallbackLine(from: from, to: currentEngine, machine: machineName) {
                            Button {
                                if let rid = draft.runnerID, let engine = from.provider?.fixEngine {
                                    if let url = draft.webFixURL(engine: engine) { openURL(url) }
                                    else { app.openRunnerEngine(rid, engine: engine) }
                                }
                            } label: {
                                Text("\(line) · \(from.provider?.regionBlocked == true ? ClaudeRegionCopy.details(l10n) : l10n.t(OrbitL10n.Sessions.listFixIt))")
                                    .font(.callout).foregroundStyle(Color.accentColor).lineLimit(2)
                                    .multilineTextAlignment(.center)
                            }
                            .buttonStyle(.plain)
                            .disabled(draft.runnerID == nil || from.provider?.fixEngine == nil)
                        // The pick is sticky, so it can point at an engine this machine can no
                        // longer run — and the session would only fail minutes later, at the runner.
                        // Say so here, and make the line the route to the fix (web parity).
                        } else if let blocker = currentProviderChoice.unavailable,
                           currentProviderChoice.fixEngine != nil {
                            Button {
                                if let rid = draft.runnerID {
                                    let engine = currentProviderChoice.fixEngine ?? ""
                                    if let url = draft.webFixURL(engine: engine) { openURL(url) }
                                    else { app.openRunnerEngine(rid, engine: engine) }
                                }
                            } label: {
                                // A reason nothing on the page fixes — the runner's Claude region —
                                // links to its explanation rather than a fix (web parity).
                                Text(l10n.t(OrbitL10n.Sessions.listOnThisRunner, [
                                    "reason": .text(blocker),
                                    "action": .text(currentProviderChoice.regionBlocked ? ClaudeRegionCopy.details(l10n) : l10n.t(OrbitL10n.Sessions.listFixIt))]))
                                    .font(.callout).foregroundStyle(Color.accentColor).lineLimit(2)
                                    .multilineTextAlignment(.center)
                            }
                            .buttonStyle(.plain)
                            .disabled(draft.runnerID == nil)
                        } else if let blocker = currentProviderChoice.unavailable {
                            // An account pool the server says cannot run at all: no runner fixes
                            // that, so the line only says why — in the picker row's own words.
                            Text(blocker)
                                .font(.callout).foregroundStyle(.secondary).lineLimit(2)
                                .multilineTextAlignment(.center)
                        }
                        // Nothing on this machine runs the draft (board ④): the send waits, and
                        // another provider's key is the way out here.
                        if draft.draftCantRun {
                            Text(SessionProviderChoices.cantRunLine(machine: machineName))
                                .font(.callout).foregroundStyle(.secondary).multilineTextAlignment(.center)
                                .padding(.top, 6)
                            Button(ClaudeRegionCopy.useAnotherProvider(l10n)) { openURL(draft.webProvidersURL()) }
                                .font(.callout).buttonStyle(.plain).foregroundStyle(Color.accentColor)
                        }
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .padding(.horizontal, 24)
                // The room above the band a list keeps under its last row (`fadesIntoComposerBand`).
                .padding(.bottom, .composerBandFade)
            } else {
                // Once a local command has produced output this is no longer an empty state. Replace
                // the hero instead of showing both, and stack repeated commands vertically.
                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 12) {
                            ForEach(draft.localStatusCards) { card in
                                SessionStatusCardView(card: card).id(card.id)
                            }
                        }
                        .frame(maxWidth: .infinity)
                        .padding([.horizontal, .top], 16)
                        // The room the fade lies over (`fadesIntoComposerBand`), and where a new card
                        // scrolls the list to: a scroll to the card itself would leave its end in the fade.
                        Color.clear.frame(height: .composerBandFade).id(Self.statusCardsEnd)
                    }
                    .fadesIntoComposerBand()
                    .defaultScrollAnchor(.center)
                    .onChange(of: draft.localStatusCards.count) {
                        if !draft.localStatusCards.isEmpty {
                            proxy.scrollTo(Self.statusCardsEnd, anchor: .bottom)
                        }
                    }
                }
            }

            // Same band as the live console, so the draft composer and the real one are inset and
            // spaced identically.
            ComposerBand {
                TeamMachinePrivateNotice(draft: draft)
                // The managed runner's state, as the live console shows it, unless it already stands
                // in the hero's place above, or in the welcome card's first step.
                    if let managed = draft.managed, managed.showsBanner {
                        if managed.display.kind == .modelUnavailable, draft.orbitStart != nil {
                            // Orbit's model is there to start on: the card asks, or nothing has to (web parity).
                            EmptyView()
                        } else if managed.display.kind == .sleeping {
                            // Asleep is not a fault: the shared calm line, and sending wakes it.
                            Text(ManagedRunnerCopy.Asleep.composer(l10n))
                                .font(.orbitLabel)
                                .foregroundStyle(.secondary)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.bottom, .composerBandGap)
                                .accessibilityIdentifier("managed-asleep-composer")
                        } else {
                            ManagedRunnerBanner(display: managed.display, runnerID: managed.runnerID)
                                .padding(.bottom, .composerBandGap)
                        }
                    }
                // createSession failures surface on the draft's statusMessage (mirrors ConsoleView).
                if let msg = draft.statusMessage {
                    HStack {
                        Text(msg).font(.orbitLabel).foregroundStyle(.secondary).lineLimit(2)
                        Spacer()
                        Button { draft.statusMessage = nil } label: { Image(systemName: "xmark") }
                            .buttonStyle(.plain).foregroundStyle(.secondary)
                    }
                    .padding(.bottom, .composerBandGap)
                }
                #if os(macOS)
                if app.projectDraftIntent { projectIntentStrip }
                #endif
                if let intent = app.coordinatorDraftIntent { coordinatorIntentStrip(intent) }
                if let fix = app.keyFixHandoff { keyFixStrip(fix) }
                if let agents = app.agents, !machineInHero {
                    WorkspaceMachinePicker(console: draft, workspace: agent, agents: agents)
                }
                if let team = app.accounts.team, team.role == .viewer {
                    ViewerComposer(team: team)
                } else {
                    #if os(macOS)
                    // The machine pill sits in the toolbar after the mode, as on the web.
                    ComposerView(console: draft, autoFocus: focusesComposer,
                                 machinePicker: app.agents.map { AnyView(ComposerMachinePill(console: draft, workspace: agent, agents: $0)) })
                    #else
                    ComposerView(console: draft, autoFocus: focusesComposer)
                    #endif
                }
            }
            .sessionComposerSideRoom()
        }
        // Start a new coordinator's draft: the Send replaces the project's coordinator, and the draft opens ready to
        // send — the project referenced and an instruction to take over — unless something is typed already.
        .task(id: app.coordinatorDraftIntent) { adoptCoordinatorIntent() }
        // Fix with an agent's message (docs/mocks/provider-connect-fix-with-agent ④): into an empty draft, once.
        .task(id: app.keyFixHandoff) { adoptKeyFix() }
        .onDisappear {
            if !app.composingAgentSession, let intent = app.coordinatorDraftIntent { leaveCoordinatorIntent(intent) }
        }
        #if os(macOS)
        // The project intent is one-shot: gone once the first message is sent, and when the draft is left (a rebuild of
        // this same draft keeps it).
        .onChange(of: draft.draftPendingBubble != nil) { _, sent in
            if sent { app.projectDraftIntent = false }
        }
        .onDisappear {
            if !app.composingAgentSession { app.projectDraftIntent = false }
        }
        #endif
        #if os(iOS)
        // The title names the workspace this draft will run in.
        .toolbar {
            if workspaceTitleInBar {
                ToolbarItem(placement: .principal) { WorkspaceTitle(name: agent.name) }
                if app.accounts.team != nil {
                    ToolbarItem(placement: .topBarTrailing) { PageAccountChip(maxWidth: 92) }
                }
            }
        }
        #endif
        .task {
            // A draft the usage-limit card asked for starts on the account it named (board iOS 5 ⑧).
            if let pick = app.consoleRegistry?.takeDraftAccount(agentID: agent.id) {
                draft.pickDraftAccount(pick.engine, pick.account)
            }
            // Items shared to Orbit for a new session here (ShareHandoff.swift).
            if let stage = app.consoleRegistry?.takeDraftStaging(agentID: agent.id) {
                stage(draft)
            }
            await draft.prepareDraft()
            // The first task this workspace was made for goes by itself, on an engine that can run it. Its own task:
            // leaving the page does not stop the send.
            if app.takeFirstTask(workspaceID: agent.id) {
                draft.settleDraftDefault()
                if !draft.draftCantRun { Task { await draft.send() } }
            }
        }
        // New session again while this draft is showing (⌘N after a click elsewhere): back into the box.
        .onChange(of: app.newSessionFocusRequests) { _, _ in
            if focusesComposer { draft.focusRequests &+= 1 }
        }
        .onChange(of: draft.runnerID.flatMap { app.agents?.runnerRow($0) }) { _, runner in
            draft.adoptDraftRunner(runner)
        }
        // Back from the web, where a key is added: nothing else reads the keys again while this page is up.
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, draft.draftCantRun { Task { await draft.prepareDraft() } }
        }
        // @State keeps this ConsoleModel alive while the parent AgentsModel finishes its
        // best-effort provider/runner requests. Push those later snapshots into the draft so a
        // custom provider adopts its real default even if the draft's own request failed.
        .onChange(of: configuredProviders, initial: true) { _, providers in
            draft.adoptDraftProviderContext(
                providers, loaded: configuredProvidersLoaded, defaultModel: defaultModel)
        }
        .onChange(of: configuredProvidersLoaded, initial: true) { _, loaded in
            draft.adoptDraftProviderContext(
                configuredProviders, loaded: loaded, defaultModel: defaultModel)
        }
        .onChange(of: defaultModel, initial: true) { _, model in
            draft.adoptDraftProviderContext(
                configuredProviders, loaded: configuredProvidersLoaded, defaultModel: model)
        }
        // Re-resolve the effort pill when the account preference lands after the draft was built
        // (async `user` prime on a restored-token launch). The model owns the edit revision, so this
        // account-last-picked refill cannot overwrite a picker action made while it was loading.
        // Lands the draft on what can run here when what the workspace last ran on can't, and back
        // once it can again (board docs/mocks/new-session-usable-default).
        .task(id: draft.draftLandingTarget) {
            draft.settleDraftDefault()
        }
        // Whether Orbit's own model is offered here: asked for each machine, again as its engines or its managed
        // state change, and every 5 s while the card shows other ways to connect one.
        .task(id: OrbitOfferRead(runnerID: draft.runnerID, engines: draft.runnerEngines, managed: draft.managed?.display.kind,
                                 connecting: draft.orbitHeld && draft.orbitConnecting)) {
            await draft.refreshOrbitOffer()
            while draft.orbitHeld && draft.orbitConnecting {
                try? await Task.sleep(for: .seconds(5))
                if Task.isCancelled { return }
                await draft.refreshOrbitOffer()
            }
        }
        // Back from the browser: a key added there is seen, and the held message goes on it.
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await draft.refreshOrbitOffer() } }
        }
        .task(id: defaultEffort) {
            draft.adoptDraftDefaultEffort(defaultEffort, legacyWorkspaceDefault: agent.effort)
        }
        .task(id: engineSwitchNote?.id) {
            guard engineSwitchNote != nil else { return }
            try? await Task.sleep(for: .seconds(4))
            if !Task.isCancelled {
                withAnimation(.easeOut(duration: 0.2)) { engineSwitchNote = nil }
            }
        }
    }

    /// The clickable hero identity (`ProviderMark` + `Claude Code ⌄`): macOS/iPad anchor the engine
    /// popover directly under this button, while compact iOS opens `EngineSwitchSheet`.
    private var engineHeroButton: some View {
        Button { showEnginePicker.toggle() } label: {
            VStack(spacing: 12) {
                ProviderMark(provider: currentEngine.slug, size: 68,
                             brandKey: currentEngine.brandKey,
                             label: currentEngine.label)
                    #if os(macOS)
                    .offset(y: hoveringEngineHero && !showEnginePicker ? -2 : 0)
                    .animation(.easeOut(duration: 0.16), value: hoveringEngineHero)
                    #endif
                HStack(spacing: 7) {
                    Text(currentEngine.label)
                        .font(.title.weight(.bold))
                        .foregroundStyle(engineHeroTitleColor)
                        .lineLimit(1)
                    Image(systemName: "chevron.down")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(engineHeroChevronColor)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .background(engineHeroTitleFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        #if os(macOS)
        .onHover { hoveringEngineHero = $0 }
        #endif
        .accessibilityLabel(l10n.t(OrbitL10n.Sessions.listEngineSwitch, ["engine": .text(currentEngine.label)]))
        .modifier(EnginePickerPresentation(
            isPresented: $showEnginePicker,
            engines: engines, current: currentEngine, agentName: agent.name,
            onSelect: { engine, provider in
                draft.pickDraft(engine: engine, provider: provider)
                let label = engines.first { $0.slug == engine }?.label ?? ProviderEngines.cliName(engine)
                withAnimation(.easeOut(duration: 0.18)) {
                    engineSwitchNote = EngineSwitchNote(
                        text: SessionProviderChoices.engineSwitchNote(engineLabel: label, agentName: agent.name))
                }
            },
            // Open the engine page on the machine whose catalog this draft is showing.
            onFixRunner: draft.runnerID.map { rid in { engine in
                if let url = draft.webFixURL(engine: engine) { openURL(url) }
                else { app.openRunnerEngine(rid, engine: engine) }
            } },
            onConnectProvider: { openURL(draft.webConnectProviderURL()) }
        ))
    }

    private var engineHeroTitleFill: Color {
        #if os(macOS)
        if showEnginePicker { return OrbitTokens.Palette.brandTint }
        if hoveringEngineHero { return OrbitTokens.Palette.bgHover }
        return .clear
        #else
        return showEnginePicker ? Color.accentColor.opacity(0.12) : .clear
        #endif
    }

    private var engineHeroTitleColor: Color {
        #if os(macOS)
        showEnginePicker ? OrbitTokens.Palette.brandStrong : .primary
        #else
        showEnginePicker ? Color.accentColor : .primary
        #endif
    }

    private var engineHeroChevronColor: Color {
        #if os(macOS)
        showEnginePicker ? OrbitTokens.Palette.brandStrong : .secondary
        #else
        showEnginePicker ? Color.accentColor : .secondary
        #endif
    }

    private func engineSwitchNotePill(_ text: String) -> some View {
        #if os(macOS)
        let fill = OrbitTokens.Palette.brandTint
        let stroke = OrbitTokens.Palette.brandBorder
        let ink = OrbitTokens.Palette.brandStrong
        #else
        let fill = Color.accentColor.opacity(0.10)
        let stroke = Color.accentColor.opacity(0.32)
        let ink = Color.accentColor
        #endif
        return Text(text)
            .font(.orbitLabel)
            .foregroundStyle(ink)
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .background(fill, in: Capsule())
            .overlay(Capsule().strokeBorder(stroke, lineWidth: 1))
            .accessibilityIdentifier("engine-switch-note")
    }

    /// The web's coordinator framing (`?intent=coordinator`, `.composer-project-intent`): which project's coordinator
    /// the Send replaces, and ✕ to keep the current one, which goes back to the project's page.
    private func coordinatorIntentStrip(_ intent: CoordinatorDraftIntent) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            (Text(CoordinatorDraftCopy.banner(project: intent.title, l10n: l10n))
                .fontWeight(.semibold)
                .foregroundStyle(CoordinatorIntentStyle.text1)
             + Text(" " + CoordinatorDraftCopy.detail(l10n))
                .foregroundStyle(CoordinatorIntentStyle.text2))
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            Button {
                leaveCoordinatorIntent(intent)
                app.openProject(intent.projectID)
            } label: { Text("✕") }
                .buttonStyle(.plain)
                .foregroundStyle(CoordinatorIntentStyle.text3)
                .help(CoordinatorDraftCopy.keep(l10n))
                .accessibilityLabel(CoordinatorDraftCopy.keep(l10n))
                .accessibilityIdentifier("coordinator-intent-keep")
        }
        .font(CoordinatorIntentStyle.font)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(CoordinatorIntentStyle.tint,
                    in: RoundedRectangle(cornerRadius: CoordinatorIntentStyle.radius, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: CoordinatorIntentStyle.radius, style: .continuous)
            .strokeBorder(CoordinatorIntentStyle.border, lineWidth: 1))
        .padding(.bottom, 8)
        .accessibilityIdentifier("coordinator-intent")
    }

    private func adoptCoordinatorIntent() {
        guard let intent = app.coordinatorDraftIntent else {
            draft.coordinatorForProjectID = nil
            return
        }
        draft.coordinatorForProjectID = intent.projectID
        guard draft.composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        draft.composerText = CoordinatorDraftCopy.takeOverPrompt(project: intent.title)
        draft.composerRefs[intent.title] = ComposerPickedReference(kind: .project, id: intent.projectID)
    }

    /// Fix with an agent's message fills an empty draft and is gone; a draft already typed keeps what it holds, and
    /// the message waits in `keyFixStrip` above it. Nothing is sent.
    private func adoptKeyFix() {
        guard let fix = app.keyFixHandoff,
              draft.composerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        draft.composerText = fix.text
        app.keyFixHandoff = nil
    }

    /// "A message to fix “<label>” is ready. Use it · Dismiss" (docs/mocks/provider-connect-fix-with-agent ④):
    /// over a draft already typed, which it replaces only when asked to.
    private func keyFixStrip(_ fix: KeyFixHandoff) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 4) {
            Text(KeyFix.ready(fix.label, l10n: l10n))
                .fixedSize(horizontal: false, vertical: true)
            Button(KeyFix.useIt(l10n)) {
                draft.composerText = fix.text
                app.keyFixHandoff = nil
            }
            .buttonStyle(.plain)
            .underline()
            Text("·")
            Button(KeyFix.dismiss(l10n)) { app.keyFixHandoff = nil }
                .buttonStyle(.plain)
                .underline()
            Spacer(minLength: 0)
        }
        .font(.orbitMeta)
        .foregroundStyle(.secondary)
        .padding(.bottom, .composerBandGap)
        .accessibilityIdentifier("key-fix-ready")
    }

    /// The intent goes, and so does the prefill if it is still untouched: a later plain draft here must not open on
    /// an instruction meant for a coordinator.
    private func leaveCoordinatorIntent(_ intent: CoordinatorDraftIntent) {
        app.coordinatorDraftIntent = nil
        draft.coordinatorForProjectID = nil
        if draft.composerText == CoordinatorDraftCopy.takeOverPrompt(project: intent.title) {
            draft.composerText = ""
            draft.composerRefs[intent.title] = nil
        }
    }

    #if os(macOS)
    /// The web's project framing of this same new session (`?intent=project`), in its words: the title and line over
    /// the engine (`NewSessionProviderHero`), and the strip over the composer (`.composer-project-intent`).
    private var projectIntentTitle: some View {
        VStack(spacing: 5) {
            Text(l10n.t(OrbitL10n.Sessions.listNewProjectTitle))
                .font(.orbitHeader)
                .foregroundStyle(OrbitTokens.Palette.text1)
            Text(l10n.t(OrbitL10n.Sessions.listNewProjectDetail))
                .font(.orbitNote)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .multilineTextAlignment(.center)
        }
    }

    private var projectIntentStrip: some View {
        HStack(spacing: 8) {
            Text("◧ " + l10n.t(OrbitL10n.Sessions.listNewProjectStrip))
                .fontWeight(.semibold)
                .foregroundStyle(OrbitTokens.Palette.text1)
                .fixedSize()
            Text("— " + l10n.t(OrbitL10n.Sessions.listNewProjectStripDetail))
                .foregroundStyle(OrbitTokens.Palette.text2)
            Spacer(minLength: 0)
            Button { app.projectDraftIntent = false } label: { Text("✕") }
                .buttonStyle(.plain)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .help(l10n.t(OrbitL10n.Sessions.listNewProjectDismiss))
                .accessibilityLabel(l10n.t(OrbitL10n.Sessions.listNewProjectDismiss))
        }
        .font(.orbitNote)
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(OrbitTokens.Palette.brandTint,
                    in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous)
            .strokeBorder(OrbitTokens.Palette.brandBorder, lineWidth: 1))
        .padding(.bottom, 8)
    }
    #endif

    /// On iOS the hero carries the machine picker under the place pill; when the hero gives way to the
    /// pending bubble or status cards, the picker returns above the composer.
    private var machineInHero: Bool {
        #if os(iOS)
        draft.draftPendingBubble == nil && draft.localStatusCards.isEmpty
        #else
        false
        #endif
    }

    /// Where the session runs, under the engine (docs/mocks/new-session-place, option A's pill, board
    /// 02 option D's menu; web's `PlacePill`): one bordered pill, `[workspace] / [folder] ▾`, naming the
    /// folder only when one is picked — a folder is a sidebar group, so none is the quiet default. Opens
    /// a bounded, searchable workspace/folder picker (`NewSessionPlacePill`).
    private var placePill: some View {
        NewSessionPlacePill(
            currentAgent: agent,
            currentFolderID: folderID,
            allAgents: app.orderedAgents,
            sessionFolders: app.sessionFolders,
            runnerNames: app.agents?.runnerNames ?? [:],
            onPick: { workspaceID, folder in pick(workspaceID, folder: folder) }
        )
    }

    /// A workspace, and a folder of it or none: the draft for that place, with what was typed here.
    private func pick(_ workspaceID: String, folder: String?) {
        guard workspaceID != agent.id || folder != folderID else { return }
        carryDraftText(to: workspaceID)
        carryDraftAttachments(to: workspaceID)
        app.composeInFolder(folder, of: workspaceID)
    }

    /// The files staged here go with the words: the new draft takes them as it appears, through the
    /// same hand-off a share uses (`pendingDraftStaging`).
    private func carryDraftAttachments(to agentID: String) {
        guard !draft.pendingAttachments.isEmpty, let registry = app.consoleRegistry else { return }
        let left = draft
        let earlier = registry.pendingDraftStaging[agentID]
        registry.pendingDraftStaging[agentID] = { next in
            earlier?(next)
            next.adoptStagedAttachments(from: left)
        }
    }

    /// The draft the pick opens is a new one (its identity names the workspace and the folder), so
    /// the words typed here are handed to it as a main checkout line's are (`pendingDraftText`).
    private func carryDraftText(to agentID: String) {
        guard !draft.composerText.isEmpty else { return }
        app.consoleRegistry?.pendingDraftText[agentID] = draft.composerText
    }

    /// What the hero judges the engines and their credentials by: the draft's own snapshot — so the
    /// list matches the model space the pills are already resolving against — with this workspace's
    /// Gemini key on the machine it would run on.
    private var sources: ChoiceSources {
        var sources = draft.choiceSources
        sources.antigravityKeyAvailable =
            agent.antigravityKeyAvailableByRunner?[draft.runnerID ?? ""] == true
        return sources
    }

    /// The engines the hero offers, by their CLIs' names, each landing on the draft's pick when it is
    /// that engine's, else on what this workspace last ran there (web parity).
    private var engines: [EngineChoice] {
        SessionProviderChoices.engines(sources: sources, preferred: [
            EnginePick(engine: draft.engine, provider: draft.provider),
            EnginePick(engine: agent.defaultEngine(configured: draft.configuredProviders), provider: agent.defaultProvider),
        ])
    }

    /// The draft's engine on the draft's own provider, drawn as it is even where that provider is no
    /// longer on offer (a key since removed), so the hero still names what it would run.
    private var currentEngine: EngineChoice {
        SessionProviderChoices.currentEngine(engine: draft.engine, provider: draft.provider, engines: engines,
                                             sources: sources)
    }

    /// The machine this draft would run on, by the name its page gives it.
    private var machineName: String? {
        draft.runnerID.flatMap { app.agents?.runnerLabel($0) }
    }

    private var currentProviderChoice: ProviderChoice {
        currentEngine.provider
            ?? SessionProviderChoices.current(engine: draft.engine, provider: draft.provider, in: [], sources: sources)
    }
}

/// `From Scheduled` after a page chat's title (design §4.3 D4 A; the web's `.session-origin-tag`): a card left in the
/// chat is reachable from the session list. `Feishu` or `DingTalk` after a session's opened from there. Nothing for any other session.
struct SessionOriginTagView: View {
    @Environment(\.l10n) private var l10n
    let session: Session

    var body: some View {
        if let tag = ScheduledChatLogic.originTag(session.chatOrigin, l10n: l10n) {
            Text(tag)
                .font(.orbitMeta)
                .foregroundStyle(Color.accentColor)
                .padding(.horizontal, 6)
                .padding(.vertical, 1)
                .background(Color.accentColor.opacity(0.12), in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                .lineLimit(1)
                .fixedSize()
                .accessibilityIdentifier("session-origin-tag")
        } else if let app = SessionChat.originTag(session.chatOrigin, l10n: l10n) {
            // Grey: blue is a running session's (docs/mocks/session-chat-origin).
            Text(app)
                .font(.orbitMeta)
                .foregroundStyle(.secondary)
                .padding(.horizontal, 6)
                .padding(.vertical, 1)
                .background(.secondary.opacity(0.14), in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                .lineLimit(1)
                .fixedSize()
                .accessibilityIdentifier("session-origin-tag")
        }
    }
}

#if os(iOS)
extension EnvironmentValues {
    @Entry var showsLandedCard = false
}
#endif

struct AgentSessionRow: View {
    @Environment(\.l10n) private var l10n
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.showsLandedCard) private var showsLandedCard
    @Environment(\.inProjectColumn) private var inProjectColumn
    #endif
    let session: Session
    /// True when the Trash tab is showing this row; the preview goes static because nothing in
    /// Trash is directly resumable. The status glyph remains the run's actual outcome.
    var deleted: Bool = false
    /// True for a Completed session inside the mixed `All` scope (`docs/mocks/session-scope-all`):
    /// steps the title back to `--text-2` and shows a quiet green `✓ Completed` pill beside it.
    var showCompletedMark: Bool = false
    /// The project this row belongs to where the list has no row for that project (owner 2026-11-07,
    /// option A): its abbreviation leads the second line, on the Mac as on iOS (owner 2026-11-29).
    var projectMark: SessionProjectMark? = nil
    @Environment(AppModel.self) private var app
    /// The live watches that will resume this session: what a parked row says it's doing instead.
    private var watching: WatchSessionSummary? { app.watches?.summary(for: session.id) }
    /// Unsent Composer draft for this session (nil for Trash rows, the session currently being
    /// edited, or empty composers). Reading `isHighlightedRow` first also avoids subscribing the
    /// active row to `ObservedDraftCell` while the user types in its Composer.
    private var draftPreview: SessionDraftPreview? {
        if deleted || app.isHighlightedRow(storageKey: PublicID.storageKey(session.id)) {
            return nil
        }
        return app.consoleRegistry?.draftPreview(for: session.id)
    }
    // Second line: the recap / last-reply / live-state preview (mirrors the web Agent console).
    // `live` mirrors web's `openable` — false on the Trash tab (a deleted session isn't live), true
    // elsewhere — and `recaps` is the account's Session recaps switch, read from the same `me` every
    // other preference comes from (absent means on). The whole line is the sentence: no tags beside
    // it and no "Recap · <time>" before it (the owner, 2026-10-22). Tags are filed and filtered by.
    private var line: SessionLine {
        // In a team, somebody else's to answer: said, and not asked of the reader.
        if !deleted, session.waitsOnAnother, let reader = app.accounts.reader(app.user) {
            return SessionLine(text: "Waiting on \(reader.name(session.standing?.responsibleId) ?? "another member")", tone: .preview)
        }
        return SessionLine.make(for: session, live: !deleted, watching: watching,
                         recaps: app.user?.preferences?.showRecaps ?? true, machine: machine,
                         cloneHeard: app.cloneLedger.heard(session.agent?.id ?? session.agentId), l10n: l10n)
    }
    /// The machine the session runs on: a session held for the Claude region names it ("Anthropic
    /// unavailable on HPC", web `sessionLine`'s `machine`).
    private var machine: String? { app.agents?.machineName(for: session) }
    /// The state from `phase` and the marks beside it (`SessionDisplay`); nil from an older server,
    /// which keeps the glyph and the value the row always had.
    private var displayState: SessionDisplayState? { SessionDisplay.state(session.displayFacts) }
    private var marks: [SessionMark] { SessionDisplay.marks(session.displayFacts) ?? [] }
    /// The chips after the line: Needs you alone, the rest being title-line icons (`rowIcons`).
    private var rowMarks: [SessionMark] { SessionDisplay.rowMarks(session.displayFacts) ?? [] }
    /// Failed, Retrying, On hold, Background and Will resume, drawn at the end of the title line rather than as chips.
    private var rowIcons: [SessionRowIcon] { SessionDisplay.rowIcons(session.displayFacts) }
    /// The row's VoiceOver value: "Idle, Interrupted", else, from an older server, `statusWord`.
    private var statusValue: String {
        let base: String
        if let displayState { base = displayState.localizedSpoken(marks, l10n) }
        else { base = SessionHeader.statusWord(for: session, watching: watching, machine: machine, l10n: l10n) }
        if let draftPreview { return "\(base), \(draftPreview.hint)" }
        return base
    }

    var body: some View {
        #if os(iOS)
        if inProjectColumn {
            projectColumnRow
        } else if SessionListPresentation.resolve(
            isCompactWidth: horizontalSizeClass == .compact
        ) == .regular {
            regularIOSRow
        } else {
            compactRow
        }
        #else
        HStack(spacing: 0) {
            HStack(spacing: 12) {
                StatusGlyphView(glyph: displayState?.localizedGlyph(l10n) ?? .make(for: session, watching: watching, machine: machine))
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 8) {
                        Text(session.title ?? l10n.t(OrbitL10n.Sessions.listUntitled))
                            .foregroundStyle(showCompletedMark ? OrbitTokens.Palette.text2 : OrbitTokens.Palette.text1)
                            .lineLimit(1)
                        SessionOriginTagView(session: session)
                        if showCompletedMark {
                            HStack(spacing: 3) {
                                Image(systemName: "checkmark")
                                    .font(.orbitCompletedMarkIcon)
                                Text(l10n.t(OrbitL10n.Common.statusCompleted))
                                    .font(.orbitCompletedMark)
                            }
                            .foregroundStyle(OrbitTokens.Menu.successFg)
                            .padding(.horizontal, 6)
                            .frame(height: 18)
                            .background(OrbitTokens.Menu.successBg, in: Capsule())
                            .fixedSize()
                        }
                        Spacer(minLength: 4)
                        SessionRowIconsView(icons: rowIcons)
                        createdTasksBadge
                        SessionAccessIconsView(session: session)
                        rowTime
                        SessionCoordinatorBadge(session: session)
                    }
                    // The web's line heights (14 × 1.35 and 13 × 1.35), so the row is the web's 53.5 tall with its border.
                    .frame(minHeight: 19)
                    HStack(spacing: 7) {
                        // The project's abbreviation, as on iOS and the web (owner 2026-11-29); its
                        // hover says the title and progress, and the context menu's Sessions opens it.
                        if let projectMark { SessionProjectMarkChip(mark: projectMark) }
                        if let draft = draftPreview {
                            SessionDraftPillView()
                            Text(draft.text).font(.orbitListSubtitle)
                                .italic(draft.attachmentOnly)
                                .foregroundStyle(draft.attachmentOnly ? OrbitTokens.Palette.text3 : OrbitTokens.Palette.text1)
                                .lineLimit(1)
                                .orbitTooltip(draft.hint, delay: OrbitTooltipDefaults.textDelay)
                        } else {
                            Text(line.text).font(.orbitListSubtitle)
                                .foregroundStyle(lineColor(line.tone)).lineLimit(1)
                                // A full runner, run or batch: which one, and how its slots are taken.
                                .orbitTooltip(QueuedCapacity.rowHint(session, machine: machine, now: Date(), l10n: l10n) ?? "",
                                              delay: OrbitTooltipDefaults.textDelay)
                        }
                        if !rowMarks.isEmpty {
                            Spacer(minLength: 4)
                            SessionMarkPills(marks: rowMarks)
                        }
                    }
                    .frame(minHeight: 17.5)
                }
                if let n = session.pendingApprovals, n > 0 {
                    Text("\(n)").font(.orbitMeta.bold())
                        .padding(.horizontal, 5).padding(.vertical, 1)
                        .background(.orange, in: Capsule()).foregroundStyle(.white)
                }
            }
            .padding(.horizontal, OrbitTokens.Space.listRowH)
            .padding(.vertical, OrbitTokens.Space.listRowV)
            // The web row's 1px bottom border, which the hairline overlay draws inside this.
            .padding(.bottom, 1)
        }
        #endif
    }

    #if os(iOS)
    /// Keep the waiting line until the card below the row can speak for it.
    @ViewBuilder private var preview: some View {
        if let draft = draftPreview {
            SessionDraftPillView()
            Text(draft.text)
                .font(.orbitListSubtitle)
                .italic(draft.attachmentOnly)
                .foregroundStyle(draft.attachmentOnly ? Color.secondary : Color.primary.opacity(0.88))
                .lineLimit(1)
        } else {
            let line = line
            if !(showsLandedCard && line.tone == .approval && line.text == NeedsYouLogic.kindWord(.landedWithoutConfirmation, l10n: l10n)) {
                Text(line.text).font(.orbitListSubtitle).foregroundStyle(lineColor(line.tone)).lineLimit(1)
            }
        }
    }

    /// The regular-width iPad row: two stable scan lines. Title and time own the first line; live
    /// state takes the timestamp's slot while working. The second line is the preview, truncated.
    private var regularIOSRow: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 8) {
                Text(session.title ?? l10n.t(OrbitL10n.Sessions.listUntitled))
                    .lineLimit(1)
                    .layoutPriority(1)
                SessionOriginTagView(session: session)
                Spacer(minLength: 8)
                SessionRowIconsView(icons: rowIcons)
                liveIndicator
                createdTasksBadge
                SessionAccessIconsView(session: session)
                rowTime
            }
            HStack(spacing: 7) {
                if let projectMark { SessionProjectMarkChip(mark: projectMark) }
                SessionCoordinatorBadge(session: session)
                preview
                phoneMarks
            }
        }
        .padding(.vertical, 5)
        .accessibilityElement(children: .combine)
        .accessibilityValue(statusValue)
    }

    /// A row of the iPad's right-hand project column: two lines of title, since the end of a task's
    /// title is what tells it from the next, over one line of preview.
    private var projectColumnRow: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(SessionProjectColumn.title(for: session, l10n: l10n))
                    .lineLimit(2)
                    .frame(maxWidth: .infinity, alignment: .leading)
                HStack(spacing: 5) {
                    SessionOriginTagView(session: session)
                    SessionRowIconsView(icons: rowIcons)
                    liveIndicator
                    createdTasksBadge
                    SessionAccessIconsView(session: session)
                    if let time = SessionListTime.format(for: session) {
                        Text(SessionProjectColumn.time(time))
                            .font(.orbitMeta)
                            .foregroundStyle(.secondary)
                    }
                }
                .fixedSize()
            }
            HStack(spacing: 7) {
                preview
                phoneMarks
            }
        }
        .padding(.vertical, 4)
        .alignmentGuide(.listRowSeparatorTrailing) { $0.width }
        .accessibilityElement(children: .combine)
        .accessibilityValue(statusValue)
    }

    /// The compact (iPhone) row for the ChatGPT-style grouped list: a flush-left title with a
    /// trailing relative time, a slim live cue (spinner while working / amber dot when it needs you /
    /// red dot on failure), over the preview line. No leading status glyph or pin accent bar — the
    /// recency sections carry pinning, and the preview line already states the live status in words +
    /// colour, so the heavy per-row glyph column is dropped for a calmer, more scannable list.
    private var compactRow: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 8) {
                Text(session.title ?? l10n.t(OrbitL10n.Sessions.listUntitled)).lineLimit(1)
                SessionOriginTagView(session: session)
                Spacer(minLength: 8)
                SessionRowIconsView(icons: rowIcons)
                liveIndicator
                createdTasksBadge
                SessionAccessIconsView(session: session)
                rowTime
            }
            HStack(spacing: 7) {
                if let projectMark { SessionProjectMarkChip(mark: projectMark) }
                SessionCoordinatorBadge(session: session)
                preview
                phoneMarks
            }
        }
        .padding(.vertical, 2)
        // Combine the row's text into one VoiceOver element and speak the session's state as its
        // value — the visible cue only covers working/needs-you/failed, so the calm states (dormant,
        // done, queued) would otherwise no longer announce their status the way the dropped leading
        // glyph did. `statusWord` is the shared, tested port of web's `statusLabel`.
        .accessibilityElement(children: .combine)
        .accessibilityValue(statusValue)
    }

    /// The marks at the right end of a phone row's second line: at most two, then "+N".
    @ViewBuilder private var phoneMarks: some View {
        if !rowMarks.isEmpty {
            let row = SessionDisplay.phoneRowMarks(rowMarks)
            Spacer(minLength: 4)
            SessionMarkPills(marks: row.shown, more: row.more)
        }
    }

    /// The slim trailing status cue for the compact row — the shared `SessionLiveIndicator` (spinner
    /// while working / amber dot when it needs you / red dot on failure / eye while a watch will
    /// resume it; calm states stay quiet).
    private var liveIndicator: some View {
        SessionLiveIndicator(session: session, watching: watching)
    }
    #endif

    /// Settled rows date their last activity. Working rows show elapsed time when the server
    /// supplies a turn start.
    @ViewBuilder private var rowTime: some View {
        if let time = SessionListTime.format(for: session) {
            Text(time)
                .font(.orbitMeta)
                .foregroundStyle(Self.timeColor)
                .fixedSize(horizontal: true, vertical: false)
        }
    }

    private static var timeColor: Color {
        #if os(macOS)
        OrbitTokens.Palette.text4
        #else
        .secondary
        #endif
    }

    @ViewBuilder private var createdTasksBadge: some View {
        if let active = session.createdTasksActive {
            SessionCreatedTasksBadge(active: active)
        }
    }

    private func lineColor(_ tone: SessionLine.Tone) -> Color {
        #if os(macOS)
        switch tone {
        case .preview:                                 return OrbitTokens.Palette.text2
        case .queued, .background, .watching, .review: return OrbitTokens.Palette.text3
        case .running:                                 return OrbitTokens.Palette.brand
        case .approval, .warning:                      return OrbitTokens.Palette.warningSolid
        case .failed:                                  return OrbitTokens.Palette.errorSolid
        }
        #else
        switch tone {
        case .preview, .queued, .background, .watching, .review: return .secondary
        case .running:                       return .blue
        case .approval, .warning:            return .orange
        case .failed:                        return .red
        }
        #endif
    }
}

extension AgentSessionRow: Equatable {
    static func == (lhs: AgentSessionRow, rhs: AgentSessionRow) -> Bool {
        lhs.session == rhs.session
            && lhs.deleted == rhs.deleted
            && lhs.showCompletedMark == rhs.showCompletedMark
            && lhs.projectMark == rhs.projectMark
    }
}

/// Renders a `SessionStatusGlyph` at the leading edge of a session row — the shared port of web's
/// `StatusIcon`. A working session shows an animated spinner (web's `LoadingOutlined spin`);
/// everything else is an SF Symbol, tinted by the glyph's semantic tone. Fixed frame so titles
/// line up whether the glyph is a spinner or a symbol.
struct StatusGlyphView: View {
    let glyph: SessionStatusGlyph
    #if os(macOS)
    // Matches web's `.session-icon { width: 16px }` so the leading glyph aligns with web rows.
    private let box: CGFloat = 16
    #else
    // Box scales with the glyph's own token so a Dynamic-Type-grown symbol isn't clipped.
    @ScaledMetric(relativeTo: .subheadline) private var box: CGFloat = 20
    #endif
    var body: some View {
        Group {
            switch glyph.shape {
            case .spinner:
                #if os(macOS)
                SpinnerGlyph(color: color, size: box)
                #else
                SpinnerGlyph(color: color)
                #endif
            case .symbol(let name) where glyph.pulse:
                // The one state that moves without spinning: a background job in flight. Same
                // symbol, same neutral tone as the still case — only the claim changes.
                BreathingGlyph(systemImage: name)
            #if os(macOS)
            case .symbol("message"):
                VectorMark(pathData: WebSessionListIcon.messageOutlined)
                    .foregroundStyle(color)
                    .frame(width: box, height: box)
            #endif
            case .symbol(let name):
                Image(systemName: name).font(.orbitGlyph).foregroundStyle(color)
            }
        }
        .frame(width: box, height: box)
        .orbitTooltip(glyph.label, delay: OrbitTooltipDefaults.textDelay)
        .accessibilityLabel(glyph.label)
    }
    private var color: Color {
        #if os(macOS)
        switch glyph.tone {
        case .brand:   return OrbitTokens.Palette.brand
        case .success: return OrbitTokens.Palette.successSolid
        case .warning: return OrbitTokens.Palette.warningSolid
        case .error:   return OrbitTokens.Palette.errorSolid
        case .neutral: return OrbitTokens.Palette.text3
        }
        #else
        switch glyph.tone {
        case .brand:   return .blue
        case .success: return .green
        case .warning: return .orange
        case .error:   return .red
        case .neutral: return .secondary
        }
        #endif
    }
}

/// The slim status cue used by the compact (iPhone) lists — the essence of the leading
/// `StatusGlyphView`, distilled to what must never go silent: a spinner while working, an amber dot
/// when it needs you (approval), a red dot on failure, the strip's eye for a session a watch will
/// resume, and the two states where something is still under way without the agent generating —
/// the clock of a session queued for a slot, and the terminal of a background process (breathing
/// for a job in flight, still for a process merely left up), each the glyph the web row draws.
/// The settled states (waiting for a reply, ended, succeeded) show nothing: the surrounding row
/// states them in words + colour and in its VoiceOver value, so the jump-back lists (the grouped
/// session list and the drawer's Recents) stay light. Shared so both show the exact same cue.
struct SessionLiveIndicator: View {
    let session: Session
    /// The live watches that will resume this session (`AgentSessionRow.watching`); nil where a list
    /// holds none, which keeps the reading it always had.
    var watching: WatchSessionSummary? = nil
    @ViewBuilder var body: some View {
        // With the session facts, the slot always draws the state icon from `phase`, in the quiet
        // tone; the marks go to the row's second line (`SessionDisplay`).
        if let state = SessionDisplay.state(session.displayFacts) {
            switch state {
            case .running: SpinnerGlyph(color: .secondary)
            case .queued, .sandboxQueued: Image(systemName: "clock").font(.orbitGlyph).foregroundStyle(.secondary)
            // Idle draws nothing (owner, 2026-11-27): a settled row is already said by its line and its
            // VoiceOver value, and a hollow circle beside the time read as a control.
            case .idle:    EmptyView()
            }
        } else {
            legacyCue
        }
    }

    /// What the slot drew before the session facts, and still draws against an older server.
    @ViewBuilder private var legacyCue: some View {
        let glyph = SessionStatusGlyph.make(for: session, watching: watching)
        switch (glyph.shape, glyph.tone) {
        // Working is the one live state that does *not* want you — the row is making progress on
        // its own. Amber (needs you) and red (failed) are the two that do, so the working cue is
        // deliberately the quietest of the three and leaves blue to mean selection and
        // tappability: it used to sit inches from a blue tag chip on the same row, two unrelated
        // meanings in one hue.
        case (.spinner, _): SpinnerGlyph(color: .secondary)
        // Parked on a watch that will resume it: a wake is coming and nobody is being asked anything,
        // so it is the strip's eye, still — the mark the macOS row and the web glyph draw for the same
        // wait — and it takes the place a job's breathing terminal would (contract §9.2: a watch is
        // not a process). The glyph has already let a question for you or work of its own outrank it.
        case (.symbol("eye"), _):
            Image(systemName: "eye").font(.orbitGlyph).foregroundStyle(.secondary)
        // Under review (contract §5 N3), or queued for a slot (a full runner, the Claude region): the
        // clock the macOS row and the web glyph draw, in the quiet tone — the session is waiting on
        // somebody else, not on you, and nothing here is amber.
        case (.symbol("clock"), .neutral):
            Image(systemName: "clock").font(.orbitGlyph).foregroundStyle(.secondary)
        // The one background state that is NOT quiet. A compact row's only live cue used to go
        // silent here, which is exactly the reading the session row stopped giving: a job in
        // flight is work happening with nobody generating, and this is the surface where the row
        // says nothing else about it. Still not a spinner — the whole point is that it is calm
        // work, so it breathes. Details, including the words, stay in the row's accessibility
        // value (`SessionHeader.statusWord`), which is why this carries no label of its own.
        case (.symbol, .neutral) where glyph.pulse:
            BreathingGlyph(systemImage: "terminal")
        // A process merely left up (a dev server, a watcher): the same terminal, still. The row's line
        // already says "Background process running", and the glyph now says it too — without motion,
        // so a service that never exits cannot make the row look busy.
        case (.symbol("terminal"), _):
            Image(systemName: "terminal").font(.orbitGlyph).foregroundStyle(.secondary)
        case (_, .warning): Circle().fill(.orange).frame(width: 7, height: 7)
        case (_, .error):   Circle().fill(.red).frame(width: 7, height: 7)
        default:            EmptyView()
        }
    }
}

/// Whether the animated row cues in this subtree — `SpinnerGlyph` and `BreathingGlyph` — are on
/// screen, and so may redraw. True everywhere by default; the compact shell's agents stack sets it
/// false for the session list a page has been pushed over.
///
/// That list is not torn down by the push — keeping it mounted is what keeps its rows and scroll
/// position for the pop back — but not one pixel of it is on screen. One
/// `TimelineView(.animation)` per running row went on redrawing at the display's cadence anyway, so
/// the cost of the list scaled with how many sessions were running even while the list was behind a
/// conversation. The drawer's own cues are held back the same way by its `live:` parameter; this is
/// that switch, for the rows themselves.
private struct LiveRowCuesKey: EnvironmentKey { static let defaultValue = true }

extension EnvironmentValues {
    var liveRowCues: Bool {
        get { self[LiveRowCuesKey.self] }
        set { self[LiveRowCuesKey.self] = newValue }
    }
}

/// A symbol that breathes — a slow opacity pulse, the web's `status-glyph-active`. It is the one
/// motion in this vocabulary that is neither rotation nor a dot, and it means one thing: there is
/// work happening here, without the agent generating. Drawn in the neutral tone, which is the tone
/// of the only glyph that ever pulses (the terminal, for a background job in flight). Time-derived
/// like `SpinnerGlyph`, so a row re-rendering many times a second (a streaming neighbour) cannot
/// change its phase.
struct BreathingGlyph: View {
    let systemImage: String
    private let period: Double = 2.4   // seconds per breath; the web's 2.4s keyframes
    private let trough: Double = 0.42  // the web's 50% keyframe
    #if !os(macOS)
    private let frameInterval: Double = 1.0 / 30.0
    #endif
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.liveRowCues) private var liveRowCues
    var body: some View {
        if reduceMotion || !liveRowCues {
            // The words are the state; the motion is only emphasis, and this is the ambient loop
            // that reduced-motion exists to switch off — or one drawn for a list that is not on
            // screen at all (see `liveRowCues`).
            symbol
        } else {
            #if os(macOS)
            MacBreathingSymbolView(systemImage: systemImage, period: period, trough: trough)
            #else
            TimelineView(.animation(minimumInterval: frameInterval)) { context in
                let phase = context.date.timeIntervalSinceReferenceDate
                    .truncatingRemainder(dividingBy: period) / period
                // cos gives the 1 → trough → 1 shape of an ease-in-out breath, without an
                // animation that re-rendering would restart.
                let wave = (1 - cos(phase * 2 * .pi)) / 2
                symbol.opacity(1 - (1 - trough) * wave)
            }
            #endif
        }
    }
    private var symbol: some View {
        Image(systemName: systemImage).font(.orbitGlyph).foregroundStyle(.secondary)
    }
}

/// A self-drawn indeterminate spinner (a rotating ¼ arc matching web's Ant Design `LoadingOutlined`:
/// 90° sweep, `72/1024` stroke width, 1s linear rotation) for the "working" glyph. SwiftUI's
/// `ProgressView` bridges to a UIKit activity indicator that renders *blank* after a `List` row is
/// detached and reattached — open a session and navigate back and the spinner vanishes (while the
/// static SF Symbols survive). The angle is derived from `TimelineView(.animation)` rather than a
/// `repeatForever` implicit animation: this re-animates reliably on reappear *and* holds a constant
/// speed. A `repeatForever` animation gets re-applied every time the host row re-renders, and while
/// an agent streams output the running row re-renders many times a second — those repeats stack on
/// the `rotationEffect` and the arc visibly accelerates. A time-derived angle is a pure function of
/// wall-clock time, so no amount of re-rendering can change how fast it spins.
struct SpinnerGlyph: View {
    let color: Color
    var size: CGFloat = 13
    /// Quarter-circle sweep and stroke ratio from `@ant-design/icons-svg`'s `LoadingOutlined`
    /// (`viewBox="0 0 1024 1024"`, arc from 12 to 3 o'clock, outer radius 512, inner radius 440).
    static let arcFraction: CGFloat = 0.25
    static let strokeRatio: CGFloat = 72.0 / 1024.0
    static func strokeWidth(for size: CGFloat) -> CGFloat {
        max(1.0, size * strokeRatio)
    }

    // The web's LoadingOutlined geometry is the Mac's; iOS keeps the ¾ arc it has always drawn.
    #if os(macOS)
    private let period: Double = 1.0    // seconds per rotation; matches web's `loadingCircle 1s linear`
    #else
    private let period: Double = 0.85   // seconds per rotation; the steady "normal" cadence
    #endif
    /// One of these exists per *running* session row — and a session list, plus the drawer's Recents
    /// behind it, can show many at once. A bare `TimelineView(.animation)` redraws every one of them
    /// at the display's full rate (120Hz on ProMotion), so the cost of the list scaled with how many
    /// sessions were running, and it landed on the main thread exactly while scrolling. At 30Hz the
    /// arc still turns ~12° per frame — indistinguishable from smooth for a 1s rotation — for a
    /// quarter of the redraws. The angle stays a pure function of wall-clock time, so the rate has no
    /// effect on how fast it appears to spin.
    #if !os(macOS)
    private let frameInterval: Double = 1.0 / 30.0
    #endif
    @Environment(\.liveRowCues) private var liveRowCues
    var body: some View {
        if liveRowCues {
            #if os(macOS)
            MacSpinnerLayerView(color: color, period: period, size: size)
                .frame(width: size, height: size)
            #else
            TimelineView(.animation(minimumInterval: frameInterval)) { context in
                arc(angle: context.date.timeIntervalSinceReferenceDate
                    .truncatingRemainder(dividingBy: period) / period * 360)
            }
            #endif
        } else {
            // A list that is not on screen (see `liveRowCues`): the arc is drawn once, still. Nobody
            // can see it — what matters is that no display link runs for it, and that the angle is a
            // pure function of the clock again the moment the list is the page showing.
            arc(angle: 0)
        }
    }
    private func arc(angle: Double) -> some View {
        #if os(macOS)
        let lineWidth = Self.strokeWidth(for: size)
        return Circle()
            .inset(by: lineWidth / 2)
            .trim(from: 0, to: Self.arcFraction)
            .stroke(color, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
            .frame(width: size, height: size)
            .rotationEffect(.degrees(angle - 90))
        #else
        return Circle()
            .trim(from: 0, to: 0.7)
            .stroke(color, style: StrokeStyle(lineWidth: 2, lineCap: .round))
            .frame(width: 13, height: 13)
            .rotationEffect(.degrees(angle))
        #endif
    }
}

#if os(macOS)
/// GPU-composited CoreAnimation spinner for macOS: avoids `TimelineView(.animation)` advancing the
/// SwiftUI `ViewGraph` clock 30 times/sec (which invalidated the window's AttributeGraph and ran
/// `NSHostingView.layout()` continuously across idle visible windows).
private struct MacSpinnerLayerView: NSViewRepresentable {
    let color: Color
    let period: Double
    let size: CGFloat

    func makeNSView(context: Context) -> SpinnerNSView {
        SpinnerNSView(color: color, period: period, size: size)
    }

    func updateNSView(_ view: SpinnerNSView, context: Context) {
        view.update(color: color, period: period, size: size)
    }

    final class SpinnerNSView: NSView {
        private let arcLayer = CAShapeLayer()
        private var currentColor: Color
        private var currentNSColor: NSColor
        private var period: Double
        private var size: CGFloat

        override var intrinsicContentSize: NSSize { NSSize(width: size, height: size) }

        init(color: Color, period: Double, size: CGFloat) {
            self.currentColor = color
            self.currentNSColor = NSColor(color)
            self.period = period
            self.size = size
            super.init(frame: CGRect(x: 0, y: 0, width: size, height: size))
            wantsLayer = true
            layer?.masksToBounds = false

            arcLayer.fillColor = nil
            arcLayer.lineCap = .round
            layer?.addSublayer(arcLayer)
            rebuildGeometry()
            applyBackingScale()
            applyStrokeColor()
            ensureSpinAnimation()
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError() }

        override func viewDidChangeEffectiveAppearance() {
            super.viewDidChangeEffectiveAppearance()
            applyStrokeColor()
        }

        override func viewDidChangeBackingProperties() {
            super.viewDidChangeBackingProperties()
            applyBackingScale()
        }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if window != nil {
                applyBackingScale()
                applyStrokeColor()
                ensureSpinAnimation()
            }
        }

        func update(color: Color, period: Double, size: CGFloat) {
            if color != currentColor {
                currentColor = color
                currentNSColor = NSColor(color)
                applyStrokeColor()
            }
            if size != self.size {
                self.size = size
                invalidateIntrinsicContentSize()
                rebuildGeometry()
            }
            if period != self.period {
                self.period = period
                arcLayer.removeAnimation(forKey: "spin")
            }
            ensureSpinAnimation()
        }

        private func rebuildGeometry() {
            let lineWidth = SpinnerGlyph.strokeWidth(for: size)
            let center = size / 2
            let radius = (size - lineWidth) / 2
            let top = CGFloat.pi / 2
            let path = CGMutablePath()
            path.addArc(center: CGPoint(x: center, y: center), radius: radius,
                        startAngle: top,
                        endAngle: top - SpinnerGlyph.arcFraction * 2 * .pi,
                        clockwise: true)
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            arcLayer.path = path
            arcLayer.lineWidth = lineWidth
            arcLayer.bounds = CGRect(x: 0, y: 0, width: size, height: size)
            arcLayer.position = CGPoint(x: center, y: center)
            arcLayer.anchorPoint = CGPoint(x: 0.5, y: 0.5)
            CATransaction.commit()
        }

        private func applyBackingScale() {
            let scale = window?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
            if arcLayer.contentsScale != scale {
                CATransaction.begin()
                CATransaction.setDisableActions(true)
                arcLayer.contentsScale = scale
                CATransaction.commit()
            }
        }

        private func applyStrokeColor() {
            effectiveAppearance.performAsCurrentDrawingAppearance {
                CATransaction.begin()
                CATransaction.setDisableActions(true)
                self.arcLayer.strokeColor = self.currentNSColor.cgColor
                CATransaction.commit()
            }
        }

        private func ensureSpinAnimation() {
            guard arcLayer.animation(forKey: "spin") == nil else { return }
            let anim = CABasicAnimation(keyPath: "transform.rotation.z")
            anim.fromValue = 0.0
            anim.toValue = -Double.pi * 2.0
            anim.duration = period
            anim.repeatCount = .infinity
            anim.isRemovedOnCompletion = false
            anim.timeOffset = Date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: period)
            arcLayer.add(anim, forKey: "spin")
        }
    }
}

/// GPU-composited CoreAnimation breathing SF Symbol for macOS (zero main-thread `TimelineView` ticks).
private struct MacBreathingSymbolView: NSViewRepresentable {
    let systemImage: String
    let period: Double
    let trough: Double

    func makeNSView(context: Context) -> BreathingNSView {
        BreathingNSView(systemImage: systemImage, period: period, trough: trough)
    }

    func updateNSView(_ view: BreathingNSView, context: Context) {
        view.update(systemImage: systemImage, period: period, trough: trough)
    }

    final class BreathingNSView: NSImageView {
        private var currentName: String
        private var period: Double
        private var trough: Double

        init(systemImage: String, period: Double, trough: Double) {
            self.currentName = systemImage
            self.period = period
            self.trough = trough
            super.init(frame: .zero)
            wantsLayer = true
            imageScaling = .scaleNone
            contentTintColor = .secondaryLabelColor
            applySymbol()
            ensureBreathAnimation()
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError() }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if window != nil { ensureBreathAnimation() }
        }

        func update(systemImage: String, period: Double, trough: Double) {
            if systemImage != currentName {
                currentName = systemImage
                applySymbol()
            }
            if period != self.period || trough != self.trough {
                self.period = period
                self.trough = trough
                layer?.removeAnimation(forKey: "breath")
            }
            ensureBreathAnimation()
        }

        private func applySymbol() {
            let config = NSImage.SymbolConfiguration(pointSize: 15, weight: .regular)
            image = NSImage(systemSymbolName: currentName, accessibilityDescription: nil)?
                .withSymbolConfiguration(config)
            invalidateIntrinsicContentSize()
        }

        private func ensureBreathAnimation() {
            guard let layer, layer.animation(forKey: "breath") == nil else { return }
            let anim = CABasicAnimation(keyPath: "opacity")
            anim.fromValue = 1.0
            anim.toValue = trough
            anim.duration = period / 2.0
            anim.autoreverses = true
            anim.repeatCount = .infinity
            anim.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            anim.isRemovedOnCompletion = false
            layer.add(anim, forKey: "breath")
        }
    }
}
#endif

/// The edit form. Fields mirror the web RunnerDetailPage agent form: name, effort, Instructions
/// (appendSystemPrompt), working directory, enabled, and smart model selection for its task runs.
/// There is no runtime field — an agent holds no
/// provider; that is picked per session in the composer. Nor a permission mode: migration 0094
/// dropped that column (the posture is per-run, seeded from the account — Settings → Default
/// permission). Empty Instructions / workDir omit the key (no change) — matching the web, which
/// sends `undefined` when blank.
struct AgentFormContent: View {
    @Environment(\.l10n) private var l10n
    let agents: AgentsModel
    let agent: Agent
    var opensAddMachine = false
    /// True when hosted inside Settings (`SettingsSheet` on iOS / iPad): suppresses the modal
    /// Done toolbar button and renders the subtitle + "Open workspace ›" header when supplied.
    var inSettings = false
    var subtitle: String? = nil
    var onOpenWorkspace: (() -> Void)? = nil
    var onDeleted: (() -> Void)? = nil
    @Environment(\.dismiss) private var dismiss
    @Environment(AppModel.self) private var app

    private enum Field: Hashable { case name, workDir, instructions }

    @State private var name = ""
    @State private var effort: Effort = .default
    @State private var instructions = ""
    @State private var workDir = ""
    @State private var enabled = true
    @State private var subagentsEnabled = true
    @State private var workflowsEnabled = true
    @State private var confirmingDelete = false
    /// Tracks which workspace ID is currently seeded so `prefill()` never fires spurious PATCHes,
    /// and holds the last persisted text values so focus-loss/submit only PATCHes actual edits.
    @State private var seededFor: String?
    @State private var savedName = ""
    @State private var savedWorkDir = ""
    @State private var savedInstructions = ""
    @FocusState private var focusedField: Field?
    #if os(macOS)
    /// Agent Tools for this workspace (docs/mocks/agent-tools board ⑤), and whether its Edit asked for the
    /// Instructions editor, which takes the focus once the sheet has gone.
    @State private var showingAgentTools = false
    @State private var editInstructionsAfterAgentTools = false
    #endif

    /// Not editable fields: an agent holds no engine or provider. This is what the project last ran
    /// on, and it is here only because the effort vocabulary below genuinely differs by engine. The
    /// choice itself lives in the composer, per session.
    private var provider: String { agent.defaultProvider }
    private var engine: String { agent.defaultEngine(configured: agents.configuredProviders) }

    private var effortOptions: [Effort] {
        // `model` / `modelCatalog` were dropped when agents stopped storing a model default; the
        // Runtime-resolved `effectiveModel` and the runner's own catalog replace them.
        let catalog = agents.modelCatalog(for: agent.recommendedRunnerID)
        let options = AgentDefaults.efforts(for: engine, provider: provider, model: effectiveModel,
                                            catalog: catalog, configured: agents.configuredProviders)
        let current = AgentDefaults.normalizedEffort(
            effort, for: engine, provider: provider, model: effectiveModel, catalog: catalog,
            configured: agents.configuredProviders)
        return options.contains(current) ? options : [current] + options
    }

    /// Agents no longer store a model default. Resolve the model this Runtime will provide, which
    /// is what the effort vocabulary above is drawn from.
    private var effectiveModel: String {
        agents.effectiveDefaultModel(engine: engine, provider: provider, runnerId: agent.recommendedRunnerID)
    }

    /// Machines in place of a single path: attached machines, or a GitHub workspace opened to add its first.
    private var showsMachines: Bool { agent.machines != nil || (opensAddMachine && agent.source == "GITHUB") }

    var body: some View {
        // The sections of the workspace's Settings page, in its order (board docs/mocks/workspace-settings-redesign):
        // General, Landing, Machines, Sessions, SubAgents, Agent environment and Danger zone.
        TeamForm {
            if inSettings && (subtitle != nil || onOpenWorkspace != nil) {
                Section {
                    HStack(spacing: 12) {
                        if let subtitle {
                            Text(subtitle)
                                .font(.orbitListSubtitle)
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                        Spacer(minLength: 8)
                        if let onOpenWorkspace {
                            Button {
                                flushTextEdits()
                                onOpenWorkspace()
                            } label: {
                                HStack(spacing: 3) {
                                    Text(SettingsHome.openWorkspace)
                                    Image(systemName: "chevron.right")
                                        .font(.caption.weight(.semibold))
                                }
                                .font(.orbitListSubtitle.weight(.medium))
                            }
                            .buttonStyle(.borderless)
                        }
                    }
                }
            }

            Section(l10n.t(OrbitL10n.Sessions.listFormGeneral)) {
                TextField(l10n.t(OrbitL10n.Sessions.listFormName), text: $name, prompt: Text(l10n.t(OrbitL10n.Sessions.listFormNameExample)))
                    .focused($focusedField, equals: .name)
                    .onSubmit { commitName() }
                if !showsMachines {
                    TextField(l10n.t(OrbitL10n.Sessions.listFormWorkDir), text: $workDir,
                              prompt: Text(l10n.t(OrbitL10n.Sessions.listFormWorkDirExample)))
                        .focused($focusedField, equals: .workDir)
                        .onSubmit { commitWorkDir() }
                }
            }

            WorkspaceLandingSection(agent: agent)

            if showsMachines {
                Section(l10n.t(OrbitL10n.Sessions.listFormMachines)) {
                    WorkspaceMachinesSection(agents: agents, workspace: agent, opensAddMachine: opensAddMachine)
                }
            }

            Section(l10n.t(OrbitL10n.Sessions.listFormSessions)) {
                // A new session with this agent seeds its reasoning effort from here; "Default"
                // (the empty value) leaves it to the model's default.
                Picker(l10n.t(OrbitL10n.Sessions.listFormEffort), selection: $effort) {
                    ForEach(effortOptions) {
                        Text($0.label).tag($0)
                    }
                }
                // Takes effect at once (board 04), apart from Done: it asks first when the main checkout
                // holds what new sessions would no longer see.
                WorktreeIsolationSwitch(workspace: agent)
            }

            SubagentSettingsSection(agents: agents, enabled: $subagentsEnabled,
                                    workflowsEnabled: $workflowsEnabled)

            Section(l10n.t(OrbitL10n.Sessions.listFormEnvironment)) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(l10n.t(OrbitL10n.Sessions.listFormInstructions))
                    TextEditor(text: $instructions)
                        .frame(minHeight: 90)
                        .font(.body)
                        .focused($focusedField, equals: .instructions)
                    Text(l10n.t(OrbitL10n.Sessions.listFormInstructionsHint))
                        .font(.orbitLabel).foregroundStyle(.secondary)
                }
                if let env = agent.env, !env.isEmpty {
                    ForEach(env.sorted(by: { $0.key < $1.key }), id: \.key) { k, v in
                        LabeledContent(k, value: v)
                    }
                    Text(l10n.t(OrbitL10n.Sessions.listFormEnvHint))
                        .font(.orbitLabel).foregroundStyle(.secondary)
                }
                #if os(macOS)
                // Agent Tools (docs/mocks/agent-tools board ⑤): what a session here is given — Orbit's tools, the
                // instructions it reads and in what order, the playbooks — in the read-only sheet a session's toolbar
                // opens, without the session's own connection. The Mac only this round; iOS changed only the copy.
                VStack(alignment: .leading, spacing: 4) {
                    Button(AgentToolsCopy.settingsButton) { showingAgentTools = true }
                    Text(AgentToolsCopy.workspaceRow).font(.orbitLabel).foregroundStyle(.secondary)
                }
                #endif
            }

            Section {
                // The working copy's Enabled, read the other way round as the web's Danger zone switch.
                Toggle(isOn: Binding(get: { !enabled }, set: { enabled = !$0 })) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(l10n.t(OrbitL10n.Sessions.listFormDisable))
                        Text(l10n.t(OrbitL10n.Sessions.listFormDisableHint))
                            .font(.orbitLabel).foregroundStyle(.secondary)
                    }
                }
                Button(l10n.t(OrbitL10n.Sessions.listFormDelete), role: .destructive) { confirmingDelete = true }
                    // Delete is destructive and drops the agent from the list, so gate it behind an
                    // explicit confirmation — on the button that asks, so the panel opens against it
                    // rather than at the top of the form. The server soft-deletes (its sessions are
                    // kept and stay linked); close the sheet afterward since the agent is gone from
                    // here.
                    .orbitConfirmation(l10n.t(OrbitL10n.Sessions.listFormDeleteTitle, ["name": .text(agent.name)]), isPresented: $confirmingDelete) {
                        Button(l10n.t(OrbitL10n.Sessions.listFormDelete), role: .destructive) {
                            let id = agent.id
                            if let onDeleted { onDeleted() } else { dismiss() }
                            Task { await agents.delete(id) }
                        }
                        Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) { }
                    } message: {
                        Text(agent.deleteMessage(l10n))
                    }
            } header: {
                Text(l10n.t(OrbitL10n.Settings.dangerZone)).foregroundStyle(.red)
            }
        }
        .formStyle(.grouped)
        #if os(macOS)
        // The instructions it lays out are the ones in the editor above, so what is typed shows before Done.
        .sheet(isPresented: $showingAgentTools, onDismiss: {
            if editInstructionsAfterAgentTools { focusedField = .instructions }
            editInstructionsAfterAgentTools = false
        }) {
            AgentToolsSheet(
                mode: .workspace(
                    name: agent.name, instructions: instructions,
                    baseInstructions: !(agent.systemPrompt ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                    // Settings' reading of the switch: absent is on.
                    orchestrationOn: app.user?.preferences?.enableOrchestration ?? true),
                onDone: { showingAgentTools = false },
                onEditInstructions: {
                    editInstructionsAfterAgentTools = true
                    showingAgentTools = false
                })
        }
        #endif
        .onAppear(perform: prefill)
        .onChange(of: agent.id) { _, _ in prefill() }
        .onDisappear(perform: flushTextEdits)
        // Each control saves independently on change (docs/mocks/mobile-workspace-settings Q2 A),
        // matching the web, macOS, and every other iOS Settings page.
        .onChange(of: focusedField) { previous, current in
            guard seededFor == agent.id else { return }
            if previous == .name && current != .name { commitName() }
            if previous == .workDir && current != .workDir { commitWorkDir() }
            if previous == .instructions && current != .instructions { commitInstructions() }
        }
        .onChange(of: effort) { _, next in
            guard seededFor == agent.id, next != prefilledEffort else { return }
            save(UpdateAgentRequest(effort: next.rawValue))
        }
        .onChange(of: enabled) { _, next in
            guard seededFor == agent.id, next != (agent.enabled ?? true) else { return }
            save(UpdateAgentRequest(enabled: next))
        }
        .onChange(of: subagentsEnabled) { _, next in
            guard seededFor == agent.id, next != (agent.subagentsEnabled ?? true) else { return }
            save(UpdateAgentRequest(subagentsEnabled: next))
        }
        .onChange(of: workflowsEnabled) { _, next in
            guard seededFor == agent.id, next != (agent.workflowsEnabled ?? true) else { return }
            save(UpdateAgentRequest(workflowsEnabled: next))
        }
        // Modal sheets (`AgentSettingsSheet`) keep a single Done button to flush any focused text
        // field and dismiss; when hosted inside `SettingsSheet`, Settings owns the bar (`< Settings` / `×`).
        .toolbar {
            if !inSettings {
                ToolbarItem(placement: .confirmationAction) {
                    Button(l10n.t(OrbitL10n.Common.done)) {
                        flushTextEdits()
                        dismiss()
                    }
                }
            }
        }
    }

    private func prefill() {
        seededFor = nil
        name = agent.name
        effort = prefilledEffort
        instructions = agent.appendSystemPrompt ?? ""
        workDir = agent.workDir ?? ""
        enabled = agent.enabled ?? true
        subagentsEnabled = agent.subagentsEnabled ?? true
        workflowsEnabled = agent.workflowsEnabled ?? true
        savedName = agent.name
        savedWorkDir = agent.workDir ?? ""
        savedInstructions = agent.appendSystemPrompt ?? ""
        seededFor = agent.id
    }

    /// The workspace's stored effort normalized into the current engine's vocabulary.
    private var prefilledEffort: Effort {
        let saved = Effort(rawValue: agent.effort ?? "") ?? .default
        return AgentDefaults.normalizeEffort(saved, for: engine)
    }

    private func commitName() {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed != savedName else { return }
        savedName = trimmed
        save(UpdateAgentRequest(name: trimmed))
    }

    private func commitWorkDir() {
        guard agent.machines == nil else { return }
        let trimmed = workDir.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed != savedWorkDir else { return }
        savedWorkDir = trimmed
        save(UpdateAgentRequest(workDir: trimmed))
    }

    private func commitInstructions() {
        guard !instructions.isEmpty, instructions != savedInstructions else { return }
        savedInstructions = instructions
        save(UpdateAgentRequest(appendSystemPrompt: instructions))
    }

    private func flushTextEdits() {
        guard seededFor == agent.id else { return }
        commitName()
        commitWorkDir()
        commitInstructions()
    }

    private func save(_ req: UpdateAgentRequest) {
        Task { await agents.save(agent.id, req) }
    }
}

#if os(iOS)
/// Grey rows standing in for a session list that has never been read on this phone (board 02 ④ of
/// docs/mocks/ios-launch-updating), in place of a blank page with a centred "Loading…".
private struct SessionListPlaceholder: View {
    private static let widths: [(CGFloat, CGFloat)] = [
        (0.72, 0.46), (0.60, 0.52), (0.80, 0.38), (0.55, 0.60), (0.68, 0.42), (0.76, 0.50),
    ]

    var body: some View {
        GeometryReader { geo in
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Self.widths.indices, id: \.self) { i in
                    VStack(alignment: .leading, spacing: 8) {
                        Capsule().frame(width: geo.size.width * Self.widths[i].0, height: 12)
                        Capsule().frame(width: geo.size.width * Self.widths[i].1, height: 10)
                    }
                    .padding(.vertical, 14)
                    Divider()
                }
            }
            .foregroundStyle(.quaternary)
            .padding(.horizontal, 16)
        }
        .accessibilityHidden(true)
        .allowsHitTesting(false)
    }
}
#endif

#if os(macOS)
/// The list header's chip (board docs/mocks/queue-on-folder-and-workspace ②, web `WaitingChip`): a clock and
/// `3 waiting`, every session here drawn with the waiting clock. It opens a line a reason and, while a full runner
/// holds some of them, the runner-full popover's slot count. Run now stays on each held message, the one it starts.
private struct MacWaitingChip: View {
    @Environment(\.l10n) private var l10n
    let tally: QueuedCapacity.WaitingTally
    /// A held session, for the popover's slot count; nil draws the headline alone.
    let gate: Session?
    let machine: String?
    @State private var open = false

    var body: some View {
        Button { open = true } label: {
            HStack(spacing: 4) {
                Image(systemName: "clock")
                Text(QueuedCapacity.waitingChipText(tally.total, l10n: l10n))
            }
            .font(.orbitMeta)
            .foregroundStyle(OrbitTokens.Palette.text2)
            .padding(.horizontal, 6)
            .padding(.vertical, 1)
            .background(OrbitTokens.Palette.bgSunken, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .fixedSize()
        }
        .buttonStyle(.plain)
        .help(QueuedCapacity.waitingChipHint(tally, l10n: l10n))
        .accessibilityLabel(QueuedCapacity.waitingChipHint(tally, l10n: l10n))
        .popover(isPresented: $open) {
            VStack(alignment: .leading, spacing: 6) {
                Text(l10n.t(OrbitL10n.Sessions.transcriptCapacityWaitingTitle)).font(.headline)
                ForEach(QueuedCapacity.waitingChipLines(tally, l10n: l10n), id: \.self) { line in
                    Text(line).font(.callout).foregroundStyle(.secondary)
                }
                if tally.capacityHeld > 0 {
                    Divider().padding(.vertical, 4)
                    CapacityHeldPopBody(
                        pop: gate.map { QueuedCapacity.pop($0, machine: machine, l10n: l10n) }
                            ?? QueuedCapacity.pop(reason: "runner_at_capacity", active: nil, limit: nil,
                                                  heldByJobs: nil, machine: machine, l10n: l10n),
                        waited: nil,
                        note: l10n.t(OrbitL10n.Sessions.transcriptCapacitySlotNote))
                }
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(idealWidth: 300, maxWidth: 320, alignment: .leading)
            .padding(14)
        }
    }
}
#endif

/// The coordinator strip's look: the Mac's tokens, and the system's own colours and Dynamic Type on iOS, which
/// compiles these views without `OrbitTokens`.
private enum CoordinatorIntentStyle {
    #if os(macOS)
    static let text1 = OrbitTokens.Palette.text1
    static let text2 = OrbitTokens.Palette.text2
    static let text3 = OrbitTokens.Palette.text3
    static let tint = OrbitTokens.Palette.brandTint
    static let border = OrbitTokens.Palette.brandBorder
    static let radius = OrbitTokens.Radius.field
    static let font: Font = .orbitNote
    #else
    static let text1 = Color.primary
    static let text2 = Color.secondary
    static let text3 = Color.secondary.opacity(0.7)
    static let tint = Color.accentColor.opacity(0.08)
    static let border = Color.accentColor.opacity(0.25)
    static let radius: CGFloat = 10
    static let font: Font = .footnote
    #endif
}

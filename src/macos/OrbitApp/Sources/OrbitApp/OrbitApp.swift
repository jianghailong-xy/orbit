import SwiftUI
import AppKit
import OrbitKit

@main
struct OrbitApp: App {
    /// Window id for the main app window, used to reopen it if closed when ⌘, is invoked.
    static let mainWindowID = "main"
    /// Window id for the runner-manager window, opened from the menu-bar tray's "Manage…".
    static let runnerWindowID = "runner-manager"

    @State private var model = AppModel()
    @State private var launchAtLogin = LaunchAtLoginModel()
    @StateObject private var updater = UpdaterModel()
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openWindow) private var openWindow

    init() {
        // Disable legacy CoreGraphics LCD stem-thickening (AppleFontSmoothing) on this app's domain
        // so Retina PingFang SC / SF Pro strokes match Web's lighter grayscale antialiasing instead
        // of inflating dense CJK glyphs toward Medium weight.
        UserDefaults.standard.set(0, forKey: "AppleFontSmoothing")
        // Keep scrollbars on macOS's translucent overlay style even when an external mouse is
        // connected or System Settings is set to "Always", matching Web's autohiding scrollbars
        // and avoiding 15pt opaque legacy tracks down every pane.
        UserDefaults.standard.set("WhenScrolling", forKey: "AppleShowScrollBars")
        MacOverlayScrollbars.install()
        OrbitTextScale.installPlusWithoutShift()
        // Google Analytics, when this build's Info.plist carries a measurement ID and API secret (OrbitKit UsageAnalytics).
        UsageAnalytics.start(platform: "macos")
    }

    var body: some Scene {
        WindowGroup(id: Self.mainWindowID) {
            RootView()
                .environment(model)
                .environment(\.l10n, model.l10n)
                .environment(\.locale, Locale(identifier: model.resolvedUiLanguage.rawValue))
                .environment(launchAtLogin)
                .environmentObject(updater)
                // Sparkle's update state, for the window bar's status pill.
                .environment(updater.status)
                // Honor the saved Theme preference (System/Light/Dark) app-wide. Without this the
                // dynamic color tokens follow the system appearance only, so the picker did nothing.
                .preferredColorScheme(model.preferredColorScheme)
                .environment(\.orbitTextScale, OrbitTextScale.shared.factor)
                .frame(minWidth: 820, minHeight: 520)
                .hidesTitlebarSeparator()   // seamless, ChatGPT-style floating top (no hard rule)
                // An open window takes every link. Without this SwiftUI answered each `orbit://` URL
                // (a notification, a browser link) with a new main window stacked on the last, each a
                // full copy of the view tree redrawing on every model change: 24 links left the Mac
                // app at 3.5 GB and its main thread pinned (beta.14, 2026-12-14).
                .handlesExternalEvents(preferring: ["*"], allowing: ["*"])
                .onOpenURL { url in
                    // `orbit-session://<id>?share=<entry>`: the Share extension's Add (share-to-orbit §3.3).
                    if let entryID = ShareHandoffLink.entryID(in: url) { model.requestShareClaim(entryID: entryID); return }
                    // `orbit://owner-request/<id>`: the conversation that asked, on that request's card.
                    if let request = OwnerRequestLink.parse(url) { model.openOwnerRequest(request); return }
                    if let route = DeepLink.parse(url) { model.route(to: route) }
                    // `orbit://session/<id>?at=<record>`: the session, at that record.
                    model.followRecord(in: url)
                }
                // A `Text` link naming an Orbit object opens here: nothing outside the app can open
                // an `orbit-task:`-style scheme, and a page URL of this deployment is a page this app
                // has. A project is answered from a read (its coordinator session), which is why the
                // decision is the model's and not a switch over the URL. Every other URL keeps the
                // system action if it may leave the app.
                .environment(\.openURL, OpenURLAction { url in
                    model.openOrbitLink(url) ? .handled : .leaving(url)
                })
                // The account's Beta updates decides the app's Sparkle channel (D2): each read of the account is kept
                // for the next check, and for a launch that is signed out or has not read it yet.
                .onChange(of: model.user, initial: true) { _, user in
                    if let user { updater.accountRead(user) }
                }
                .onChange(of: scenePhase) { _, phase in
                    // Checkpoint open transcripts and the launch snapshot when the app leaves the foreground.
                    if phase != .active {
                        model.consoleRegistry?.persistAll()
                        model.persistLaunchSnapshot()
                    }
                }
                .task {
                    model.bootstrap()
                    // A share left in the App Group inbox: sweep a day-old one, open a fresh one.
                    model.noticeSharedItems(launching: true)
                    HotKeyManager.register { HotKeyManager.summonApp() }   // ⌥Space summons Orbit
                }
        }
        // Wide enough to dock the project sessions column beside a conversation on first launch
        // (owner 2026-12-09): sidebar + session list + 480 conversation + 320 column need 1418.
        .defaultSize(width: 1440, height: 720)
        .commands {
            // ⌘N → New Session for the current agent, or with none the first online machine's new
            // session page. Replaces SwiftUI's default File ▸ New Window (Orbit is single-window), so
            // the standard "New" slot now starts a session instead.
            CommandGroup(replacing: .newItem) {
                Button(model.l10n.t(OrbitL10n.Macos.newSession)) { model.newSessionInCurrentAgent() }
                    .keyboardShortcut("n", modifiers: .command)
                    .disabled(!model.signedIn || model.newSessionTarget == nil)
            }
            // ⌘D → complete the open session. Disabled unless a session's console is showing.
            CommandGroup(after: .newItem) {
                Button(model.l10n.t(OrbitL10n.Macos.completeSession)) { model.completeCurrentSession() }
                    .keyboardShortcut("d", modifiers: .command)
                    .disabled(!model.signedIn || !model.canCompleteCurrentSession)
            }
            // Standard "Check for Updates…" in the app menu (right after "About Orbit").
            CommandGroup(after: .appInfo) {
                Button(model.l10n.t(OrbitL10n.Macos.checkUpdates)) { updater.checkForUpdates() }
                    .disabled(!updater.canCheckForUpdates)
            }
            // Standard "Settings…" (⌘,) in the app menu — opens the same in-window Settings shell
            // as the sidebar account menu instead of a separate Settings window.
            CommandGroup(replacing: .appSettings) {
                Button(model.l10n.t(OrbitL10n.Macos.settings)) {
                    model.openSettings(page: .general)
                    summonMainWindow()
                }
                .keyboardShortcut(",", modifiers: .command)
                .disabled(!model.signedIn)
            }
            // ⌥⌘S → toggle the flat Mac sidebar (replaces NavigationSplitView's built-in sidebar menu item).
            CommandGroup(replacing: .sidebar) {
                Button(model.l10n.t(OrbitL10n.Macos.toggleSidebar)) {
                    NotificationCenter.default.post(name: .orbitToggleMacSidebar, object: nil)
                }
                .keyboardShortcut("s", modifiers: [.command, .option])
                .disabled(!model.signedIn)
            }
            // ⌘⇧F → toggle the main window in/out of full screen. macOS's built-in "Enter Full
            // Screen" lives in the View menu under ⌃⌘F; this adds the ⌘⇧F combo as well and keeps
            // it next to the system item.
            CommandGroup(after: .sidebar) {
                Button(model.l10n.t(OrbitL10n.Macos.toggleFullScreen)) {
                    (NSApp.keyWindow ?? NSApp.mainWindow)?.toggleFullScreen(nil)
                }
                .keyboardShortcut("f", modifiers: [.command, .shift])
            }
            // ⌘+ / ⌘− / ⌘0 → the app's text size (OrbitTextScale), every font at once, as a browser's
            // zoom does on the web. In the View menu, where Mail and Safari keep theirs. Always enabled: a menu's
            // `.disabled` is read once at launch and not again when the size changes (⌘0 stayed greyed out on the Mac
            // run), and at either end of the ladder the step does nothing anyway.
            CommandGroup(before: .toolbar) {
                Button(model.l10n.t(OrbitL10n.Macos.bigger)) { OrbitTextScale.shared.enlarge() }
                    .keyboardShortcut("+", modifiers: .command)
                Button(model.l10n.t(OrbitL10n.Macos.smaller)) { OrbitTextScale.shared.shrink() }
                    .keyboardShortcut("-", modifiers: .command)
                Button(model.l10n.t(OrbitL10n.Macos.actualSize)) { OrbitTextScale.shared.reset() }
                    .keyboardShortcut("0", modifiers: .command)
                Divider()
            }
            // ⌘1…⌘9 → jump to the Nth agent in sidebar order. Registered as menu commands so the
            // shortcuts fire from any view (not just the sidebar) and are discoverable in the menu
            // bar. The list past nine agents is reachable from the sidebar only.
            CommandMenu(model.l10n.t(OrbitL10n.Macos.go)) {
                // ⌘K → the cross-scope session palette. Lives in Go, alongside ⌘1…⌘9: it's the
                // same act (jump somewhere), just not limited to the nine agents or to the
                // sessions the sidebar's current scope happens to be showing.
                Button(model.l10n.t(OrbitL10n.Macos.searchSessions)) { model.searchOpen = true }
                    .keyboardShortcut("k", modifiers: .command)
                    .disabled(!model.signedIn)
                Divider()
                ForEach(Array(model.orderedAgents.prefix(9).enumerated()), id: \.element.id) { pair in
                    Button("\(pair.offset + 1)  \(pair.element.name)") {
                        model.selectAgent(at: pair.offset)
                    }
                    .keyboardShortcut(KeyEquivalent(Character("\(pair.offset + 1)")), modifiers: .command)
                }
            }
        }

        // A session's Worktree changes and a workspace's Main checkout, each in a window of its own beside the
        // session window (board docs/mocks/macos-worktree-review-window). One window per session or workspace.
        WindowGroup(model.l10n.t(OrbitL10n.Macos.worktreeChanges), id: ReviewWindows.worktreeWindowID, for: String.self) { $sessionID in
            if let sessionID {
                reviewWindow(WorktreeChangesWindow(sessionID: sessionID))
            }
        }
        .defaultSize(width: 1440, height: 880)
        .commands { WorktreeReviewMenuCommands(l10n: model.l10n) }
        // Links belong to the session window; a review group never opens a window for one.
        .handlesExternalEvents(matching: [])

        WindowGroup(model.l10n.t(OrbitL10n.Macos.mainCheckout), id: ReviewWindows.mainCheckoutWindowID, for: String.self) { $workspaceID in
            if let workspaceID {
                reviewWindow(MainCheckoutWindow(workspaceID: workspaceID))
            }
        }
        .defaultSize(width: 980, height: 640)
        .handlesExternalEvents(matching: [])

        // The local-runner manager (log + enroll + Start/Stop). A dedicated window — not a sheet —
        // so the menu-bar tray's "Manage…" can open it whether or not the main window is around.
        Window(model.l10n.t(OrbitL10n.Macos.thisMac), id: Self.runnerWindowID) {
            RunnerManagerWindow().environment(model).environment(launchAtLogin)
                .environment(\.l10n, model.l10n)
                .environment(\.locale, Locale(identifier: model.resolvedUiLanguage.rawValue))
        }

        // Always-present menu-bar item: glanceable summary + quick jump into "needs you".
        // Isolate the label view so `OrbitApp.body` does not track `menuSummary` or `menuBarBadge`,
        // avoiding full root-scene invalidations and NSStatusItem replicant updates when menu items change.
        MenuBarExtra {
            MenuBarContent()
                .environment(model)
                .environment(\.l10n, model.l10n)
                .environment(\.locale, Locale(identifier: model.resolvedUiLanguage.rawValue))
                .preferredColorScheme(model.preferredColorScheme)
        } label: {
            MenuBarBadgeLabel(model: model)
                .environment(\.l10n, model.l10n)
                .environment(\.locale, Locale(identifier: model.resolvedUiLanguage.rawValue))
        }
        .menuBarExtraStyle(.window)
    }

    /// The session window, not the runner manager or a review window (each of those is a window of its own too).
    static func isMainWindow(_ window: NSWindow) -> Bool {
        window.canBecomeMain && !(window is NSPanel)
            && ![runnerWindowID, ReviewWindows.worktreeWindowID, ReviewWindows.mainCheckoutWindowID]
                .contains { window.identifier?.rawValue.hasPrefix($0) ?? false }
    }

    /// A review window gets what the main window's views read: the app model, the theme, and Orbit links.
    private func reviewWindow(_ content: some View) -> some View {
        content
            // A key review window passes a link on to the session window instead of taking it.
            .handlesExternalEvents(preferring: [], allowing: [])
            .environment(model)
            .environment(\.l10n, model.l10n)
            .environment(\.locale, Locale(identifier: model.resolvedUiLanguage.rawValue))
            .preferredColorScheme(model.preferredColorScheme)
            .environment(\.openURL, OpenURLAction { url in
                model.openOrbitLink(url) ? .handled : .leaving(url)
            })
    }

    private func summonMainWindow() {
        NSApp.activate(ignoringOtherApps: true)
        if let main = NSApp.windows.first(where: { ($0.isVisible || $0.isMiniaturized) && Self.isMainWindow($0) }) {
            main.deminiaturize(nil)
            main.makeKeyAndOrderFront(nil)
        } else {
            openWindow(id: Self.mainWindowID)
        }
    }
}

private struct MenuBarBadgeLabel: View {
    let model: AppModel

    var body: some View {
        if let badge = model.menuBarBadge {
            Label { Text(badge) } icon: { Image(nsImage: MenuBarIcon.image) }
                .labelStyle(.titleAndIcon)
        } else {
            Image(nsImage: MenuBarIcon.image)
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model
    var body: some View {
        @Bindable var model = model
        Group {
            if model.signedIn {
                MainView()
                    // Another account is another set of lists: every page and its reads start over in it.
                    .id(model.accounts.actingID)
                    .sessionSearchSheet(model)
                    .wikiCreateHost(model)
                    .enrollSheet(model)
                    .sessionCompletionConfirmation($model.sessionCompletionConfirmation)
                    .sessionRowModals(model)
                    .accountSheets(model)
            } else {
                LoginView()
            }
        }
    }
}

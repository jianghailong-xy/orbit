import SwiftUI
import UIKit
import OrbitKit

/// The iOS app shell. It mirrors the macOS `OrbitApp` entry's lifecycle — bootstrap the model,
/// route `orbit://` deep links, and checkpoint open transcripts when backgrounded — but drops
/// every macOS-only scene: there is no menu-bar tray, no `Settings`/`Window` scene, no ⌥Space
/// global hotkey, no Sparkle updater, and no local-runner control (the iOS sandbox forbids
/// controlling a launchd service, so the iOS client is a pure remote console).
///
/// The adaptive iPhone/iPad navigation is Phase C. For now `RootView` reuses the shared
/// `MainView` (a `NavigationSplitView`) — already usable on iPad and collapsed-but-functional on
/// iPhone — so Phase B stands the app up end to end before the navigation is polished.
@main
struct OrbitiOSApp: App {
    @State private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase
    /// Whether the app actually reached `.background` since the last time it became active — the
    /// difference between "was suspended, sockets may be dead" and "a notification banner passed over
    /// us". See the `scenePhase` handler below.
    @State private var didBackground = false
    // The only reliable way to receive the APNs device token in a SwiftUI app (see Push.swift).
    @UIApplicationDelegateAdaptor(PushDelegate.self) private var pushDelegate

    init() {
        // Google Analytics, when this build's Info.plist carries a measurement ID and API secret (OrbitKit UsageAnalytics).
        UsageAnalytics.start(platform: "ios")
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .environment(\.l10n, model.l10n)
                .environment(\.locale, Locale(identifier: model.resolvedUiLanguage.rawValue))
                // Honor the saved Theme preference (System/Light/Dark) app-wide. Without this the
                // dynamic color tokens follow the device appearance only, so the picker did nothing.
                .preferredColorScheme(model.preferredColorScheme)
                // The type ramp (Views/Typography.swift) tracks Dynamic Type; cap it at the first
                // accessibility sizes so a dense console layout (tool cards, diffs, the composer
                // footer) degrades gracefully instead of exploding at AX5. Larger needs are better
                // served by system zoom until the layout is audited per-surface.
                .dynamicTypeSize(...DynamicTypeSize.accessibility2)
                // Tap anywhere outside a text field to lower the keyboard (installed once on the
                // window). The transcript's `List` swallows a SwiftUI tap gesture, so this is done
                // with a window-level UIKit recognizer instead.
                .dismissesKeyboardOnBackgroundTap()
                .onOpenURL { url in
                    // `orbit-session://<id>?share=<entry>`: the Share extension's Add opening Orbit.
                    if let entryID = ShareHandoffLink.entryID(in: url) { model.requestShareClaim(entryID: entryID); return }
                    // `orbit://owner-request/<id>`: the conversation that asked, on that request's card.
                    if let request = OwnerRequestLink.parse(url) { model.openOwnerRequest(request); return }
                    // An orbitd.io page link (a universal link, Orbit.entitlements): its page here, or Safari for one this app
                    // has no page for — another server's, say. iOS never hands an app its own universal link back.
                    if ["https", "http"].contains(url.scheme?.lowercased()) {
                        if !model.openOrbitLink(url) { model.openExternal(url) }
                        return
                    }
                    if let route = DeepLink.parse(url) { model.route(to: route) }
                    // `orbit://session/<id>?at=<record>`: the session, at that record.
                    model.followRecord(in: url)
                }
                // A `Text` link naming an Orbit object opens here — a table cell, say; transcript
                // prose is a UITextView whose delegate does the same. The model decides, because a
                // project's destination comes from a read (its coordinator session) rather than from
                // the URL alone; every other URL keeps the system action if it may leave the app.
                .environment(\.openURL, OpenURLAction { url in
                    model.openOrbitLink(url) ? .handled : .leaving(url)
                })
                // Both sides of this are keyed to `.background` — a REAL trip out of the foreground —
                // and never to `.inactive`, which on iOS is the transient state for a notification
                // banner, a Notification/Control Centre pull, the app switcher or a system dialog. The
                // app can't be suspended from `.inactive` and its sockets stay alive there, so treating
                // it as leaving/returning made every incoming push cost a synchronous whole-transcript
                // write (`persistAll`) plus a full SSE teardown/reconnect and the snapshot + agent +
                // task refetches that follow one — a visible stall per banner, worst exactly when
                // several sessions were pushing approvals at once.
                .onChange(of: scenePhase) { _, phase in
                    switch phase {
                    case .background:
                        // iOS can suspend/terminate at will from here, so checkpoint synchronously
                        // (an async write could be cut off mid-flight) before we lose the CPU —
                        // the open transcripts, and the lists a cold launch draws its first frame from.
                        didBackground = true
                        // Stop re-rendering transcripts nobody can see: a busy one kept the main
                        // thread past a background scene update's 10 s (ConsoleModel.holdsPublishes).
                        model.consoleRegistry?.setInBackground(true)
                        model.consoleRegistry?.persistAll()
                        model.persistLaunchSnapshot()
                    case .active:
                        // An APNs alert or silent push while away can change the icon badge or
                        // Notification Center behind AppModel's cached values; force the next
                        // server-answered Open list to reconcile both down.
                        model.invalidateOSBadge()
                        // Share to Orbit: opened within ten minutes of a share, Orbit goes to it
                        // (docs/share-to-orbit-design.md §3.1) — after a banner pass too, since a
                        // share sheet over another app is exactly such a trip.
                        model.noticeSharedItems(launching: false)
                        // Only after a genuine background trip: a socket suspended there may be dead
                        // but not yet erroring, so kick the open consoles + the user-level
                        // control-plane stream to reconnect instead of waiting out URLSession's long
                        // read timeout. Coming back from a banner has nothing to repair.
                        guard didBackground else { break }
                        didBackground = false
                        model.consoleRegistry?.setInBackground(false)
                        // What started waiting while away is the lists' to show, not a burst of
                        // notices on the way back in (docs/mocks/needs-you-capsule/12-once).
                        model.retakeNeedsYouStock()
                        model.consoleRegistry?.reconnectAll()
                        model.kickControlPlane()
                    default:
                        break
                    }
                }
                .task {
                    model.bootstrap()
                    // A share left in the App Group inbox: sweep a day-old one, open a fresh one.
                    model.noticeSharedItems(launching: true)
                }
        }
    }
}

/// Sign-in gate. Defined here (not shared) because the macOS `RootView` lives in the excluded
/// `OrbitApp.swift`. Once signed in, an iPhone gets a left-drawer shell (`CompactShell`) in either
/// orientation; an iPad adapts to width, compact taking that shell and regular keeping `MainView`'s
/// three-column split, whose first column is that same drawer.
private struct RootView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.horizontalSizeClass) private var hSize
    var body: some View { shell.teamPages(model) }

    @ViewBuilder private var shell: some View {
        @Bindable var model = model
        if model.signedIn {
            Group {
                // Either shell drives the same navigation state: one section's `NavigationStack`
                // bound to its stack here, or a three-column split whose column selection is a
                // projection of that same stack. Neither has to tell the model which one it is.
                // An iPhone always keeps the phone shell: a Plus or Pro Max turned to landscape reports a regular
                // width, and swapping to the split there seated an open page (a video, a picture) in its narrow
                // middle column. Its pages read the width as compact too, as a smaller iPhone's do in landscape.
                if UIDevice.current.userInterfaceIdiom == .phone {
                    CompactShell().environment(\.horizontalSizeClass, .compact)
                } else if hSize == .compact { CompactShell() } else { MainView() }
            }
            // Another account is another set of lists: every page and its reads start over in it.
            .id(model.accounts.actingID)
            // Register for "needs your reply" pushes once signed in (idempotent).
            .task { model.enablePush() }
            .sessionSearchSheet(model)
            // Settings is a sheet over whichever shell is showing — raised by the drawer's gear, which
            // the iPad's sidebar carries too.
            .settingsSheet(model)
            // The Orbit Assistant, from the drawer's ✦.
            .assistantSheet(model)
            // An `/enroll?code=…` link's approve sheet.
            .enrollSheet(model)
            .sessionCompletionConfirmation($model.sessionCompletionConfirmation)
            .sessionRowModals(model)
        } else {
            LoginView()
        }
    }
}

import SwiftUI
import OrbitKit

// TEMPORARY evidence probe: the Mac app's own window (MainView, which OrbitApp.swift's RootView shows once signed in;
// the probe replaces that file), signed in as the guest and opened on a shared session's guest view.
@main
struct GuestMacProbeApp: App {
    @State private var model = AppModel()
    @StateObject private var updater = UpdaterModel()

    var body: some Scene {
        WindowGroup {
            Group {
                if model.signedIn {
                    MainView()
                } else {
                    ProgressView("Signing in…").frame(width: 400, height: 300)
                }
            }
            .environment(model)
            .environmentObject(updater)
            .preferredColorScheme(ProbeArgs.dark ? .dark : .light)
            .frame(minWidth: 900, minHeight: 640)
            .task { await ProbeArgs.land(model) }
        }
        .defaultSize(width: 1000, height: 720)
        .defaultPosition(.topLeading)
    }
}

/// MenuBarContent opens the runner window by this id (OrbitApp.swift, which the probe replaces).
enum OrbitApp {
    static let runnerWindowID = "runner-manager"
}

import SwiftUI
import OrbitKit

// TEMPORARY evidence probe (see ../README.md): the Mac app's own window (`MainView`, which
// OrbitApp.swift's RootView shows once signed in — the probe replaces that file), pointed at
// stub.py with `-orbit.instance`, opened on one project's page in the Projects section.
@main
struct AutoOffMacProbeApp: App {
    @State private var model: AppModel
    @StateObject private var updater = UpdaterModel()

    init() {
        ProbeArgs.wipeIfFresh()
        ProbeArgs.installLogger()
        _model = State(initialValue: AppModel())
    }

    var body: some Scene {
        WindowGroup {
            MainView()
                .environment(model)
                .environmentObject(updater)
                .preferredColorScheme(ProbeArgs.colorScheme)
                .frame(minWidth: 900, minHeight: 600)
                .task { MacDriver.tallWindow(); await ProbeArgs.land(model); Task { @MainActor in await MacDriver.run() } }
        }
        .defaultSize(width: 1010, height: 740)
        .defaultPosition(.topLeading)
    }
}

/// MenuBarContent opens the runner window by this id (OrbitApp.swift, which the probe replaces).
enum OrbitApp {
    static let runnerWindowID = "runner-manager"
}

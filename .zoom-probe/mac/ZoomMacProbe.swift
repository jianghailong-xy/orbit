import SwiftUI
import OrbitKit

// TEMPORARY evidence probe: the Mac app's own MainView, with OrbitApp.swift's View ▸ Bigger/Smaller/Actual Size
// commands copied in, pointed at stub.py with `-orbit.instance`.
@main
struct ZoomMacProbeApp: App {
    @State private var model: AppModel

    init() {
        ProbeArgs.wipeIfFresh()
        OrbitTextScale.installPlusWithoutShift()
        _model = State(initialValue: AppModel())
    }

    var body: some Scene {
        WindowGroup {
            MainView()
                .environment(model)
                .preferredColorScheme(.light)
                .environment(\.orbitTextScale, OrbitTextScale.shared.factor)
                .frame(minWidth: 900, minHeight: 600)
                .task { await ProbeArgs.land(model) }
        }
        .defaultSize(width: 1010, height: 700)
        .defaultPosition(.topLeading)
        .commands {
            SidebarCommands()
            CommandGroup(before: .toolbar) {
                Button("Bigger") { OrbitTextScale.shared.enlarge() }
                    .keyboardShortcut("+", modifiers: .command)
                Button("Smaller") { OrbitTextScale.shared.shrink() }
                    .keyboardShortcut("-", modifiers: .command)
                Button("Actual Size") { OrbitTextScale.shared.reset() }
                    .keyboardShortcut("0", modifiers: .command)
                Divider()
            }
        }
    }
}

/// MenuBarContent opens the runner window by this id (OrbitApp.swift, which the probe replaces).
enum OrbitApp {
    static let runnerWindowID = "runner-manager"
}

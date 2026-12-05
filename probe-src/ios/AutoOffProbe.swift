import SwiftUI
import OrbitKit

// TEMPORARY evidence probe (see ../README.md): the iPhone app's own CompactShell, pointed at stub.py
// with `-orbit.instance`, opened on one project's page — the Projects stack with the page pushed, as a
// tap on the project's row leaves it.
@main
struct AutoOffProbeApp: App {
    @State private var model: AppModel

    init() {
        ProbeArgs.wipeIfFresh()
        ProbeArgs.installLogger()
        _model = State(initialValue: AppModel())
    }

    var body: some Scene {
        WindowGroup {
            CompactShell()
                .environment(model)
                .preferredColorScheme(ProbeArgs.colorScheme)
                .task { await ProbeArgs.land(model) }
        }
    }
}

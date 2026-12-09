import SwiftUI
import OrbitKit

// TEMPORARY evidence probe: the iPhone app's own CompactShell and AppModel, built from the tree's shared sources,
// signed in as the guest and opened on a shared session's guest view.
@main
struct GuestPhoneProbeApp: App {
    @State private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            Group {
                if model.signedIn {
                    CompactShell().settingsSheet(model)
                } else {
                    ProgressView("Signing in…")
                }
            }
            .environment(model)
            .preferredColorScheme(ProbeArgs.dark ? .dark : .light)
            .task { await ProbeArgs.land(model) }
        }
    }
}

import SwiftUI
import OrbitKit

// TEMPORARY evidence probe (task 3504rqYd0etdB6vBq0Sby, never merged): sign in as the guest the seed made, then open
// a shared session's guest view the way a Shared with me row does (`AppModel.openGuestSession`). Launch arguments:
//   -probe.server URL -probe.email E -probe.password P -probe.session ID   [-dark]
enum ProbeArgs {
    static func value(_ flag: String) -> String? {
        let args = ProcessInfo.processInfo.arguments
        guard let i = args.firstIndex(of: flag), i + 1 < args.count else { return nil }
        return args[i + 1]
    }

    static var dark: Bool { ProcessInfo.processInfo.arguments.contains("-dark") }

    @MainActor
    static func land(_ model: AppModel) async {
        // Always sign in: the probe's token store is in memory, so nothing from a previous launch holds.
        model.instanceField = value("-probe.server") ?? "http://127.0.0.1:38080"
        model.email = value("-probe.email") ?? ""
        model.password = value("-probe.password") ?? ""
        await model.login()
        NSLog("GUESTSHOT signed in: %@ %@", model.signedIn ? "yes" : "no", model.errorText ?? "")
        guard model.signedIn, let session = value("-probe.session") else { return }
        // The shell restores its own landing as it comes up: wait for it before moving anywhere.
        try? await Task.sleep(nanoseconds: 2_000_000_000)
        #if os(iOS)
        // A guest's account has no machine, so the iPhone's default landing moves to Runners (the welcome
        // card) once its workspaces load, which can come after the 2 s. Wait for that landing, then open
        // the session the way its Shared with me row in the drawer does.
        for _ in 0..<40 where model.selectedSection != .runners {
            try? await Task.sleep(nanoseconds: 500_000_000)
        }
        NSLog("GUESTSHOT landed on: %@", String(describing: model.selectedSection))
        model.openDrawerDestination(.guestSession(sessionID: session), inColumn: false)
        #else
        model.openGuestSession(session)
        #endif
    }
}

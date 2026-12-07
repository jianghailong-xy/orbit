import SwiftUI
import OrbitKit

// The iOS app's own shared sources and shells, with this file in place of OrbitiOSApp.swift: on an
// iPad, the regular-width split (MainView) the app's RootView draws there. Signed in to the real
// apiserver through the app's own login, then opened on one coordinator conversation, as a
// notification opens it. StartCardIPadShotTests turns, drives and photographs it. (Copied from
// docs/evidence/start-card-iphone/harness/ios/StartShotsApp.swift.)
//
//   -shots.server http://127.0.0.1:3300 -shots.email … -shots.password … -shots.session <id>
@main
struct StartShotsApp: App {
    @State private var model: AppModel

    init() {
        Shots.wipeLocalState()
        _model = State(initialValue: AppModel())
    }

    var body: some Scene {
        WindowGroup {
            ShotsRoot()
                .environment(model)
                .preferredColorScheme(.light)
                .environment(\.openURL, OpenURLAction { url in
                    model.openOrbitLink(url) ? .handled : .leaving(url)
                })
                .task { await Shots.land(model) }
        }
    }
}

/// RootView (OrbitiOSApp.swift, which the harness replaces): the split on a regular-width window.
struct ShotsRoot: View {
    @Environment(AppModel.self) private var model
    @Environment(\.horizontalSizeClass) private var hSize
    var body: some View {
        @Bindable var model = model
        if model.signedIn {
            Group {
                if hSize == .compact { CompactShell() } else { MainView() }
            }
                .sessionSearchSheet(model)
                .settingsSheet(model)
                .sessionCompletionConfirmation($model.sessionCompletionConfirmation)
        } else {
            LoginView()
        }
    }
}

enum Shots {
    static let args = ProcessInfo.processInfo.arguments

    static func arg(_ name: String) -> String? {
        guard let i = args.firstIndex(of: name), args.count > i + 1 else { return nil }
        return args[i + 1]
    }

    static func log(_ line: String) {
        NSLog("[shots] %@", line)
    }

    /// Every launch starts from the server, not from what an earlier launch cached or remembered.
    static func wipeLocalState() {
        if let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
            try? FileManager.default.removeItem(at: support.appendingPathComponent("Orbit"))
        }
        if let bundle = Bundle.main.bundleIdentifier {
            UserDefaults.standard.removePersistentDomain(forName: bundle)
        }
    }

    @MainActor
    static func land(_ model: AppModel) async {
        guard let server = arg("-shots.server"), let email = arg("-shots.email"),
              let password = arg("-shots.password"), let session = arg("-shots.session") else {
            log("missing -shots.server, -shots.email, -shots.password or -shots.session"); return
        }
        // The app's own sign-in, as the login page submits it.
        try? await Task.sleep(for: .seconds(1))
        model.instanceField = server
        model.email = email
        model.password = password
        await model.login()
        guard model.signedIn else { log("sign-in failed: \(model.errorText ?? "?")"); return }
        log("signed in as \(model.user?.email ?? "?")")
        await model.agents?.load()
        // The shell restores its own landing as it comes up, so the route is walked more than once
        // with a gap: the last one lands on a shell that has finished.
        for _ in 0..<3 {
            try? await Task.sleep(for: .seconds(2))
            model.selectedSection = .agents
            model.selectedAgentID = arg("-shots.agent") ?? model.agents?.items.first?.id
            model.route(to: .session(session))
        }
        log("routed to \(session)")
    }
}

import SwiftUI
import OrbitKit

// TEMPORARY evidence probe (see ../README.md): the iPhone app's own CompactShell, pointed at stub.py with
// `-orbit.instance`, opened on S1, with OrbitiOSApp's own background checkpoint, and a watch on the main
// thread (MainStallWatch) that reports every stall to the stub.
@main
struct BhProbeApp: App {
    @State private var model: AppModel
    @Environment(\.scenePhase) private var scenePhase

    init() {
        ProbeArgs.wipeIfFresh()
        _model = State(initialValue: AppModel())
        MainStallWatch.start()
    }

    var body: some Scene {
        WindowGroup {
            CompactShell()
                .environment(model)
                .preferredColorScheme(model.preferredColorScheme)
                .dynamicTypeSize(...DynamicTypeSize.accessibility2)
                .dismissesKeyboardOnBackgroundTap()
                // As OrbitiOSApp does on a real trip to the background.
                .onChange(of: scenePhase) { _, phase in
                    MainStallWatch.mark("phase-\(phase)")
                    if phase == .background {
                        let t = Date()
                        model.consoleRegistry?.persistAll()
                        model.persistLaunchSnapshot()
                        MainStallWatch.mark("checkpoint-ms=\(Int(Date().timeIntervalSince(t) * 1000))")
                    }
                }
                .task { await ProbeArgs.land(model) }
        }
    }
}

/// Pings the main queue every 20 ms from a background thread; a ping answered late is a stall, posted to the
/// stub's /__stall with its length, the scene state and the time. Marks name what the app was doing.
enum MainStallWatch {
    private static let queue = DispatchQueue(label: "probe.stall-watch")

    static func start() {
        queue.async { loop() }
    }

    static func mark(_ what: String) { post("mark", what) }

    private static func loop() {
        while true {
            let sent = Date()
            let answered = DispatchSemaphore(value: 0)
            DispatchQueue.main.async { answered.signal() }
            _ = answered.wait(timeout: .distantFuture)
            let ms = Int(Date().timeIntervalSince(sent) * 1000)
            if ms >= 100 { post("stall", "ms=\(ms)") }
            Thread.sleep(forTimeInterval: 0.02)
        }
    }

    private static func post(_ kind: String, _ what: String) {
        var request = URLRequest(url: URL(string: "http://127.0.0.1:8765/__\(kind)")!)
        request.httpMethod = "POST"
        request.httpBody = "\(Date().timeIntervalSince1970) \(what)".data(using: .utf8)
        URLSession.shared.dataTask(with: request).resume()
    }
}

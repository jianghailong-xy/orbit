import SwiftUI
import Darwin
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
                    #if HOLDS_PUBLISHES
                    // OrbitiOSApp's own calls, on a tree that has them (run.sh sets the flag).
                    if phase == .background { model.consoleRegistry?.setInBackground(true) }
                    if phase == .active { model.consoleRegistry?.setInBackground(false) }
                    #endif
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

/// Pings the main queue every 20 ms from a background thread; a ping answered 100 ms late or more is a stall, posted
/// to the stub's /__stall with its length. While a ping waits past 150 ms the watch also samples the main thread every
/// 25 ms: suspend it, read its registers, walk its frame pointers into a preallocated buffer (nothing that can take a
/// lock the main thread may hold: no allocation, no dladdr), resume it, and only then name the frames. Each stall's
/// samples go to /__stack as `count<TAB>frame` lines for every frame seen. Marks name what the app was doing.
enum MainStallWatch {
    private static let queue = DispatchQueue(label: "probe.stall-watch")
    private static var mainThread: thread_act_t = 0
    private static var stackLow: UInt = 0
    private static var stackHigh: UInt = 0
    private static let depth = 160
    private static let buffer = UnsafeMutablePointer<UInt>.allocate(capacity: 160)

    /// Called on the main thread (from the App's init).
    static func start() {
        mainThread = mach_thread_self()
        let me = pthread_self()
        stackHigh = UInt(bitPattern: pthread_get_stackaddr_np(me))
        stackLow = stackHigh - UInt(pthread_get_stacksize_np(me))
        queue.async { loop() }
    }

    static func mark(_ what: String) { post("mark", "\(Date().timeIntervalSince1970) \(what)") }

    private static func loop() {
        while true {
            let sent = Date()
            let answered = DispatchSemaphore(value: 0)
            DispatchQueue.main.async { answered.signal() }
            var counts: [String: Int] = [:]
            var samples = 0
            if answered.wait(timeout: .now() + .milliseconds(150)) == .timedOut {
                while answered.wait(timeout: .now() + .milliseconds(25)) == .timedOut {
                    let n = sampleMain()
                    guard n > 0 else { continue }
                    samples += 1
                    var seen = Set<String>()
                    for k in 0..<n {
                        let name = symbol(buffer[k])
                        if seen.insert(name).inserted { counts[name, default: 0] += 1 }
                    }
                }
            }
            let ms = Int(Date().timeIntervalSince(sent) * 1000)
            if ms >= 100 {
                let at = Date().timeIntervalSince1970
                post("stall", "\(at) ms=\(ms)")
                if samples > 0 {
                    let lines = counts.sorted { $0.value > $1.value }.map { "\($0.value)\t\($0.key)" }
                    post("stack", "\(at) ms=\(ms) samples=\(samples)\n" + lines.joined(separator: "\n"))
                }
            }
            Thread.sleep(forTimeInterval: 0.02)
        }
    }

    /// The main thread's return addresses, innermost first, into `buffer`; how many.
    private static func sampleMain() -> Int {
        guard thread_suspend(mainThread) == KERN_SUCCESS else { return 0 }
        var state = arm_thread_state64_t()
        var count = mach_msg_type_number_t(MemoryLayout<arm_thread_state64_t>.size / MemoryLayout<natural_t>.size)
        let read = withUnsafeMutablePointer(to: &state) {
            $0.withMemoryRebound(to: natural_t.self, capacity: Int(count)) {
                thread_get_state(mainThread, thread_state_flavor_t(ARM_THREAD_STATE64), $0, &count)
            }
        }
        var n = 0
        if read == KERN_SUCCESS {
            buffer[0] = UInt(state.__pc); buffer[1] = UInt(state.__lr); n = 2
            var fp = UInt(state.__fp)
            while n < depth, fp >= stackLow, fp + 16 <= stackHigh, fp % 8 == 0 {
                let frame = UnsafePointer<UInt>(bitPattern: fp)!
                let ret = frame[1]
                if ret == 0 { break }
                buffer[n] = ret; n += 1
                let next = frame[0]
                if next <= fp { break }
                fp = next
            }
        }
        thread_resume(mainThread)
        return n
    }

    private static func symbol(_ address: UInt) -> String {
        var info = Dl_info()
        guard dladdr(UnsafeRawPointer(bitPattern: address), &info) != 0 else { return String(format: "0x%lx", address) }
        let image = info.dli_fname.map { (String(cString: $0) as NSString).lastPathComponent } ?? "?"
        let name = info.dli_sname.map { String(cString: $0) } ?? "?"
        return "\(image)`\(name)"
    }

    private static func post(_ kind: String, _ body: String) {
        var request = URLRequest(url: URL(string: "http://127.0.0.1:8765/__\(kind)")!)
        request.httpMethod = "POST"
        request.httpBody = body.data(using: .utf8)
        URLSession.shared.dataTask(with: request).resume()
    }
}

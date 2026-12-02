import AppKit
import SwiftUI
import OrbitKit

// TEMPORARY evidence probe (never merged). The real ShareView and ShareModel (copied in by run.sh) in a window
// this process opens itself, photographed from the window server (`-probe.shot <png>`): a SwiftUI List has no
// drawing path for cacheDisplay to replay, and reading one's own window needs no Screen Recording grant.
@MainActor
final class ProbeDelegate: NSObject, NSApplicationDelegate {
    var window: NSWindow?
    let model = ShareModel(container: ProbeSeed.container())

    func applicationDidFinishLaunching(_ notification: Notification) {
        let host = NSHostingView(rootView: ShareView(model: model, onCancel: {}, onDone: {}))
        let window = NSWindow(contentRect: NSRect(x: 200, y: 200, width: 420, height: 480),
                              styleMask: [.borderless], backing: .buffered, defer: false)
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        self.window = window
        Task { @MainActor in
            await model.load(ProbeSeed.shared())
            try? await Task.sleep(for: .seconds(4))
            let path = UserDefaults.standard.string(forKey: "probe.shot") ?? "/tmp/share.png"
            if let image = CGWindowListCreateImage(.null, .optionIncludingWindow, CGWindowID(window.windowNumber),
                                                   [.boundsIgnoreFraming, .bestResolution]) {
                let data = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
                try? data?.write(to: URL(fileURLWithPath: path))
                print("wrote \(path) \(image.width)x\(image.height)")
            } else {
                print("no image")
            }
            NSApp.terminate(nil)
        }
    }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = ProbeDelegate()
    app.delegate = delegate
    app.setActivationPolicy(.regular)
    app.run()
}

import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// The composer band's card surface (`composerBandCard`: the Background row, the git bar, the Agents row…)
/// drawn by the real Background tray on the console's white backdrop, light and dark, to set beside web's
/// `.bg-tray` / `.wt-bar` (`--bg-subtle` fill, `--border-subtle` edge). PNGs land in
/// `src/macos/build/evidence/composer-band-card/`; each frame's fill is printed as hex.
@MainActor
final class ComposerBandCardShotsTests: XCTestCase {
    private var dir: URL {
        var d = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: d.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = d.appendingPathComponent("src/macos/build/evidence/composer-band-card")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            d = d.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }

    private func frame(_ scheme: ColorScheme) throws {
        let started = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-300))
        let procs = [BackgroundProc(id: "b1", command: "npm run test", description: "Run the web suite",
                                    status: "running", outputTail: "", startedAt: started, kind: "shell")]
        let row = BackgroundRowRule.row(procs, items: [], sessionLive: true)
        XCTAssertNotNil(row, "a running shell draws the folded row")
        let content = BackgroundTrayView(procs: procs, row: row, paused: true)
            .padding(16)
            .frame(width: 640, alignment: .topLeading)
            .background(OrbitTokens.Palette.bgBase)
            .environment(\.colorScheme, scheme)

        let host = NSHostingView(rootView: content)
        host.frame = NSRect(x: 0, y: 0, width: 640, height: 120)
        host.frame = NSRect(x: 0, y: 0, width: 640, height: host.fittingSize.height)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
        window.contentView = host
        window.orderFront(nil)
        host.layoutSubtreeIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.3))
        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        let name = scheme == .dark ? "mac-dark" : "mac-light"
        try XCTUnwrap(rep.representation(using: .png, properties: [:])).write(to: dir.appendingPathComponent("\(name).png"))
        // Sample the backdrop and the card's fill well inside its edge (pixels, so scale the points).
        let scale = CGFloat(rep.pixelsWide) / host.bounds.width
        func hex(_ x: CGFloat, _ y: CGFloat) -> String {
            guard let c = rep.colorAt(x: Int(x * scale), y: Int(y * scale))?.usingColorSpace(.sRGB) else { return "?" }
            return String(format: "%02x%02x%02x", Int(round(c.redComponent * 255)),
                          Int(round(c.greenComponent * 255)), Int(round(c.blueComponent * 255)))
        }
        print("BAND-CARD \(name): backdrop=\(hex(4, 4)) fill=\(hex(400, 16 + 15)) edge-top=\(hex(400, 16))")
    }

    func testFrames() throws {
        for scheme in [ColorScheme.light, .dark] { try frame(scheme) }
    }
}

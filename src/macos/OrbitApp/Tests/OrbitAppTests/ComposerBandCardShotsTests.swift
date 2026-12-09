import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// The composer band's card surface (`composerBandCard`: the Background row, the git bar, the Agents row…)
/// drawn by the real Background tray on the console's white backdrop, light and dark, to set beside web's
/// `.bg-tray` / `.wt-bar` (`--bg-subtle` fill, `--border-subtle` edge). PNGs land in
/// `src/macos/build/evidence/composer-band-card/`; read their pixels off the PNG bytes (an sRGB
/// conversion of `colorAt` shifts the dark values).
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
    }

    func testFrames() throws {
        for scheme in [ColorScheme.light, .dark] { try frame(scheme) }
    }
}

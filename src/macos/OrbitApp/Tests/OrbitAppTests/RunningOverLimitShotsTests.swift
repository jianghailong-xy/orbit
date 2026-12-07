import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Frames of the real message bubble whose turn its owner started over the runner's limit (docs/mocks/queued-run-now ②):
/// `Running  over limit · 17/16` ending the message's own meta row, the tag a step smaller than `Running`, in light and dark,
/// at a Mac window's and a phone's width. PNGs land in `src/macos/build/evidence/over-limit/`.
@MainActor
final class RunningOverLimitShotsTests: XCTestCase {
    private var dir: URL {
        var d = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: d.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = d.appendingPathComponent("src/macos/build/evidence/over-limit")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            d = d.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }

    func testFrames() throws {
        let ts = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-130))
        let bubble = UserBubble(id: "u1", text: "Fix: Codex update failed on orbit@austin. Read the install log and fix it.",
                                ts: ts, turnId: "t1", pending: false)
        let store = AttachmentImageStore(baseURL: URL(string: "http://127.0.0.1:9")!, tokenStore: InMemoryTokenStore())
        for (device, width) in [("mac", CGFloat(640)), ("phone", CGFloat(390))] {
            for scheme in [ColorScheme.light, .dark] {
                let view = VStack(alignment: .trailing, spacing: 0) { UserBubbleView(bubble: bubble) }
                    .padding(16)
                    .frame(width: width, height: 150, alignment: .top)
                    .background(Color(nsColor: .windowBackgroundColor))
                    .environment(store)
                    .environment(\.runningOverLimitFoot,
                                 RunningOverLimitFoot(bubbleID: "u1", overflow: RunningOverLimit(active: 17, limit: 16, runnerName: "HPC")))
                let host = NSHostingView(rootView: view)
                host.frame = NSRect(x: 0, y: 0, width: width, height: 150)
                let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
                window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
                window.contentView = host
                host.layoutSubtreeIfNeeded()
                RunLoop.current.run(until: Date().addingTimeInterval(0.3))
                let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
                host.cacheDisplay(in: host.bounds, to: rep)
                let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
                try png.write(to: dir.appendingPathComponent("\(device)-\(scheme == .dark ? "dark" : "light").png"))
            }
        }
    }
}

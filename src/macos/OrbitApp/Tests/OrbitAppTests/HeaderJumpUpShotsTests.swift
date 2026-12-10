import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// A transcript kept in memory: what the registry hydrates the console from, with nothing on disk.
private final class KeptTranscripts: TranscriptPersisting, @unchecked Sendable {
    private let lock = NSLock()
    private var kept: [String: TranscriptReducer] = [:]
    func load(sessionID: String) -> TranscriptReducer? { lock.lock(); defer { lock.unlock() }; return kept[sessionID] }
    func save(sessionID: String, reducer: TranscriptReducer) { lock.lock(); kept[sessionID] = reducer; lock.unlock() }
    func remove(sessionID: String) { lock.lock(); kept[sessionID] = nil; lock.unlock() }
    func storedSessionIDs() -> [String] { lock.lock(); defer { lock.unlock() }; return Array(kept.keys) }
}

/// Real-window frames of the console's header row with the jump-up pill in it (docs/mocks/macos-jump-up-pill, B):
/// the real `ConsoleView` in a titled `NSWindow`, its transcript scrolled up off the tail so the pill shows, and at
/// the tail where it does not; wide, narrow and dark. PNGs land in `$HEADER_SHOTS_DIR` (default
/// `src/macos/build/evidence/header-jump-up/`, gitignored). Run alone: `swift test --filter HeaderJumpUpShotsTests`.
@MainActor
final class HeaderJumpUpShotsTests: XCTestCase {
    private static let questions = [
        "Why does the checkout total come out a cent short when a discount applies?",
        "Can you also check whether the tax line uses the same rounding?",
        "Group the settings page by how often each section is opened, and show me a mockup first",
        "Good. File the Apple Pay work under Checkout v2 and tell me what is next.",
    ]

    private static func reply(_ n: Int) -> String {
        (1...6).map { p in
            "Part \(p) of reply \(n). The discount is applied to a float and never rounded, so 1999 × 0.85 leaves "
                + "1699.15 cents; the total then rounds half-even at the end. I traced it through cart/total.ts and "
                + "tax.ts, ran the 14 cart tests, and checked the two call sites that format the amount for the receipt."
        }.joined(separator: "\n\n")
    }

    private var outDir: URL {
        if let dir = ProcessInfo.processInfo.environment["HEADER_SHOTS_DIR"], !dir.isEmpty {
            let url = URL(fileURLWithPath: dir)
            try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
            return url
        }
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) { break }
            dir = dir.deletingLastPathComponent()
        }
        let out = dir.appendingPathComponent("src/macos/build/evidence/header-jump-up")
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }

    private func transcript() throws -> TranscriptReducer {
        var events: [String] = []
        var seq = 0
        for (i, q) in Self.questions.enumerated() {
            seq += 1
            events.append(#"{"seq":\#(seq),"type":"user","turnId":"t\#(i)","payload":{"text":"\#(q)"}}"#)
            seq += 1
            let text = Self.reply(i + 1).replacingOccurrences(of: "\n", with: "\\n")
            events.append(#"{"seq":\#(seq),"type":"assistant","turnId":"t\#(i)","payload":{"text":"\#(text)"}}"#)
        }
        let page = #"{"events":[\#(events.joined(separator: ","))],"hasMore":false}"#
        var reducer = TranscriptReducer()
        reducer.applyTailPage(try JSONDecoder().decode(EventPage.self, from: Data(page.utf8)))
        return reducer
    }

    private func session() throws -> Session {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("scripts/acceptance").path) { break }
            dir = dir.deletingLastPathComponent()
        }
        let url = dir.appendingPathComponent("scripts/acceptance/session-three-state-check/fixture.json")
        let rows = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [[String: Any]]
        var p = rows[4]["payload"] as! [String: Any]   // case 5: a finished turn, idle
        let at = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-120))
        p["id"] = "S1"
        p["title"] = "Settings order · group by how often each section is opened"
        p["agentId"] = "a1"
        p["taskId"] = "T1"
        p["lastTurnAt"] = at
        p["updatedAt"] = at
        p["createdAt"] = at
        if p["lifecycleState"] == nil { p["lifecycleState"] = "OPEN" }
        return try JSONDecoder().decode(Session.self, from: JSONSerialization.data(withJSONObject: p))
    }

    private func pump(_ seconds: TimeInterval) {
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
    }

    private func scrollViews(in view: NSView) -> [NSScrollView] {
        var found: [NSScrollView] = []
        if let s = view as? NSScrollView { found.append(s) }
        for sub in view.subviews { found += scrollViews(in: sub) }
        return found
    }

    private func shoot(_ name: String, width: CGFloat, dark: Bool, scrolledUp: Bool) throws {
        // xctest has no application object, and the app model badges the Dock through `NSApp`.
        _ = NSApplication.shared
        let store = KeptTranscripts()
        store.save(sessionID: "S1", reducer: try transcript())
        let base = URL(string: "https://header-shots.invalid")!
        let tokens = InMemoryTokenStore()
        let registry = ConsoleRegistry(baseURL: base, tokenStore: tokens, store: store)
        _ = registry.model(for: "S1", agentID: "a1")
        let app = AppModel()
        app.registerCreatedAgentSession(try session())

        let size = NSSize(width: width, height: 640)
        let root = ConsoleView(sessionID: "S1", agentID: "a1", registry: registry)
            .environment(app)
            .frame(width: size.width, height: size.height)
            .background(OrbitTokens.Palette.bgBase)
        let host = NSHostingView(rootView: root)
        host.frame = NSRect(origin: .zero, size: size)
        let window = NSWindow(contentRect: host.frame, styleMask: [.titled, .fullSizeContentView],
                              backing: .buffered, defer: false)
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        window.contentView = host
        window.orderFrontRegardless()
        pump(2.0)

        if scrolledUp {
            let list = try XCTUnwrap(scrollViews(in: host).max { ($0.documentView?.frame.height ?? 0) < ($1.documentView?.frame.height ?? 0) },
                                     "no scroll view in the console")
            let clip = list.contentView
            let docHeight = list.documentView?.frame.height ?? 0
            // Up by about one reply and a half, in a few steps, so the tracker reads a reader's fall from the tail.
            let bottom = max(0, docHeight - clip.bounds.height)
            for step in 1...6 {
                let y = list.documentView?.isFlipped == false ? CGFloat(step) * 180 : bottom - CGFloat(step) * 180
                clip.scroll(to: NSPoint(x: 0, y: max(0, y)))
                list.reflectScrolledClipView(clip)
                pump(0.25)
            }
            pump(1.0)
        }

        host.layoutSubtreeIfNeeded()
        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try png.write(to: outDir.appendingPathComponent("\(name).png"))
        XCTAssertGreaterThan(png.count, 5_000, "\(name) looks empty")
        window.orderOut(nil)
    }

    func testWideScrolledUp() throws { try shoot("1-wide-scrolled-up", width: 1000, dark: false, scrolledUp: true) }
    func testWideAtTheTail() throws { try shoot("2-wide-at-tail", width: 1000, dark: false, scrolledUp: false) }
    func testNarrowScrolledUp() throws { try shoot("3-narrow-scrolled-up", width: 620, dark: false, scrolledUp: true) }
    func testDarkScrolledUp() throws { try shoot("4-dark-scrolled-up", width: 1000, dark: true, scrolledUp: true) }
}

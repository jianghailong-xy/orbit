import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// The Mac's wiki chat panel on an open chat, drawn by the real `WikiChatPanel` over a stub server: its head is the
/// title and its buttons, then the transcript, with no "Idle · Open · date" band between them (the web panel has
/// none). PNGs land in `src/macos/build/evidence/wiki-chat-panel/`, light and dark.
@MainActor
final class WikiChatPanelShotsTests: XCTestCase {
    private var dir: URL {
        var d = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: d.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = d.appendingPathComponent("src/macos/build/evidence/wiki-chat-panel")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            d = d.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }

    private var server: ShotsStubServer?

    override func tearDown() async throws {
        server?.stop()
        server = nil
    }

    private func fixture() -> [String: Data] {
        let at = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-3600))
        let session = #"""
        {"id":"S-chat","title":"Translate §5 into Chinese","status":"RUNNING","phase":"IDLE","agentId":"ws1",
         "engine":"claude","provider":"claude","model":"claude-opus-5-5","createdAt":"\#(at)","updatedAt":"\#(at)"}
        """#
        let events = [
            #"{"seq":1,"type":"user","turnId":"t1","payload":{"text":"Put this section in Chinese"}}"#,
            #"{"seq":2,"type":"assistant","turnId":"t1","payload":{"text":"§5 Task completion criteria and the EXECUTABLE contract: a task's DONE is derived from its criterion being met, never written directly."}}"#,
        ].joined(separator: ",")
        return [
            "/api/sessions/S-chat": Data(session.utf8),
            "/api/sessions/S-chat/events/page": Data(#"{"events":[\#(events)],"hasMore":false}"#.utf8),
            "/api/agents": Data(#"[{"id":"ws1","name":"orbit-ws01","runnerId":"r1"}]"#.utf8),
        ]
    }

    private static let size = CGSize(width: 480, height: 640)

    func testOpenChatHasNoStateBand() async throws {
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)
        let stub = try ShotsStubServer(routes: fixture())
        server = stub
        let url = try await stub.start()
        let app = AppModel()
        app.configureForShots(url)
        await app.agents?.load()
        let chat = try XCTUnwrap(app.wikiChat)
        chat.open(chat: "S-chat", spaceID: "sp1")
        for scheme in [ColorScheme.light, .dark] {
            let content = WikiChatPanel(chat: chat, scope: "sp1", compact: false)
                .environment(app)
                .environment(\.controlActiveState, .key)
                .frame(width: Self.size.width, height: Self.size.height, alignment: .topLeading)
            let host = NSHostingView(rootView: content)
            host.frame = NSRect(origin: .zero, size: Self.size)
            let window = KeyWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
            window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
            window.contentView = host
            window.makeKeyAndOrderFront(nil)
            // Long enough for the session and its transcript to be read and drawn.
            for _ in 0..<40 {
                host.layoutSubtreeIfNeeded()
                try await Task.sleep(nanoseconds: 150_000_000)
            }
            let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: rep)
            let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
            try png.write(to: dir.appendingPathComponent("\(scheme == .dark ? "dark" : "light")-open-chat.png"))
            window.orderOut(nil)
        }
        let console = app.consoleRegistry?.peek("S-chat")
        print("Wiki chat panel: console=\(console != nil) items=\(console?.state.items.count ?? -1); "
              + "shots in \(dir.path); requests: \(stub.requests)")
    }
}

/// A borderless window that can be key, so the accent draws as it does in the app.
private final class KeyWindow: NSWindow {
    override var canBecomeKey: Bool { true }
}

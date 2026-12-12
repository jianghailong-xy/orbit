import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Real-window frames of the Mac composer offering a prompt suggestion (docs/mocks/prompt-suggestions-mac-tab):
/// the real `ComposerView` in a titled `NSWindow`, an idle session whose transcript ends in a
/// `prompt_suggestion`; the caret in the box and not, a long guess, and dark. PNGs land in
/// `$SUGGESTION_SHOTS_DIR` (default `src/macos/build/evidence/prompt-suggestion-tab/`, gitignored).
/// Run alone: `swift test --filter MacPromptSuggestionShotsTests`.
@MainActor
final class MacPromptSuggestionShotsTests: XCTestCase {
    private static let short = "Merge it into main."
    private static let long = "Run the parser and the average over a sample CSV with empty values end to end, "
        + "then write down where n/a is handled and which rows the average skips"

    private var outDir: URL {
        if let dir = ProcessInfo.processInfo.environment["SUGGESTION_SHOTS_DIR"], !dir.isEmpty {
            let url = URL(fileURLWithPath: dir)
            try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
            return url
        }
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) { break }
            dir = dir.deletingLastPathComponent()
        }
        let out = dir.appendingPathComponent("src/macos/build/evidence/prompt-suggestion-tab")
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }

    private func transcript(_ suggestion: String) throws -> TranscriptReducer {
        let page = #"{"events":["#
            + #"{"seq":1,"type":"user","turnId":"t1","payload":{"text":"Is the matrix green?"}},"#
            + #"{"seq":2,"type":"assistant","turnId":"t1","payload":{"text":"All green."}},"#
            + #"{"seq":3,"type":"turn_end","turnId":"t1","payload":{}},"#
            + #"{"seq":4,"type":"prompt_suggestion","turnId":"t1","payload":{"text":"\#(suggestion)"}}"#
            + #"],"hasMore":false}"#
        var reducer = TranscriptReducer()
        reducer.applyTailPage(try JSONDecoder().decode(EventPage.self, from: Data(page.utf8)))
        XCTAssertEqual(reducer.state.promptSuggestion, suggestion)
        return reducer
    }

    /// An idle session that finished its turn (the three-state fixture's case 5).
    private func session() throws -> Session {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("scripts/acceptance").path) { break }
            dir = dir.deletingLastPathComponent()
        }
        let url = dir.appendingPathComponent("scripts/acceptance/session-three-state-check/fixture.json")
        let rows = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [[String: Any]]
        var p = rows[4]["payload"] as! [String: Any]
        let at = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-120))
        p["id"] = "S1"
        p["agentId"] = "a1"
        p["lastTurnAt"] = at
        p["updatedAt"] = at
        p["createdAt"] = at
        if p["lifecycleState"] == nil { p["lifecycleState"] = "OPEN" }
        return try JSONDecoder().decode(Session.self, from: JSONSerialization.data(withJSONObject: p))
    }

    private func pump(_ seconds: TimeInterval) {
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
    }

    /// Returns whether the field had the caret when the frame was taken.
    @discardableResult
    private func shoot(_ name: String, suggestion: String, focused: Bool, dark: Bool) throws -> Bool {
        // xctest has no application object, and the app model badges the Dock through `NSApp`.
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.regular)
        let base = URL(string: "https://suggestion-shots.invalid")!
        let tokens = InMemoryTokenStore()
        let console = ConsoleModel(sessionID: "S1", agentID: "a1", baseURL: base, tokenStore: tokens,
                                   attachments: AttachmentImageStore(baseURL: base, tokenStore: tokens),
                                   restoring: try transcript(suggestion))
        let app = AppModel()
        app.registerCreatedAgentSession(try session())

        let width: CGFloat = 720
        let root = ComposerView(console: console, autoFocus: focused)
            .padding(20)
            .frame(width: width, alignment: .topLeading)
            .background(OrbitTokens.Palette.bgBase)
            .environment(app)
        let host = NSHostingView(rootView: root)
        host.frame = NSRect(x: 0, y: 0, width: width, height: 160)
        host.frame = NSRect(x: 0, y: 0, width: width, height: host.fittingSize.height)
        let window = NSWindow(contentRect: host.frame, styleMask: [.titled, .fullSizeContentView],
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        window.contentView = host
        if focused {
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        } else {
            window.orderFrontRegardless()
        }
        defer {
            window.contentView = nil
            window.orderOut(nil)
        }
        pump(1.0)
        if !focused { window.makeFirstResponder(nil); pump(0.4) }
        host.layoutSubtreeIfNeeded()

        let caret = window.firstResponder is NSTextView
        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        try XCTUnwrap(rep.representation(using: .png, properties: [:])).write(
            to: outDir.appendingPathComponent("\(name).png"))
        print("SHOT \(name) caret=\(caret)")
        return caret
    }

    func testSuggestionFrames() throws {
        try shoot("focused", suggestion: Self.short, focused: true, dark: false)
        try shoot("unfocused", suggestion: Self.short, focused: false, dark: false)
        try shoot("long", suggestion: Self.long, focused: true, dark: false)
        try shoot("dark", suggestion: Self.short, focused: true, dark: true)
    }
}

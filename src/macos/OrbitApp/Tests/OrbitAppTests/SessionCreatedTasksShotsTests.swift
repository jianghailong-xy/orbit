import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Frames of the real session-list row badge for a session whose created tasks are running or queued
/// (board docs/mocks/session-row-running-tasks): the checkbox glyph and the running+queued count on an
/// Open row and on a Completed row, and the two "draw nothing" rows (null and both-zero). Light and dark.
/// PNGs land in `src/macos/build/evidence/session-row-running-tasks/`.
@MainActor
final class SessionCreatedTasksShotsTests: XCTestCase {
    private var dir: URL {
        var d = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: d.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = d.appendingPathComponent("src/macos/build/evidence/session-row-running-tasks")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            d = d.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }

    private func iso(_ minutesAgo: Int) -> String {
        ISO8601DateFormatter().string(from: Date().addingTimeInterval(-Double(minutesAgo) * 60))
    }

    /// A list row shaped like `GET /sessions` answers it, with only what this row reads.
    private func payload(_ id: String, title: String, status: String, active: String?) -> String {
        let activeField = active.map { ",\"createdTasksActive\":\($0)" } ?? ""
        return """
        {"id":"\(id)","title":"\(title)","status":"\(status)","runStatus":"\(status)","runState":"\(status)",
         "lifecycleState":\(status == "SUCCEEDED" ? "\"COMPLETED\"" : "\"OPEN\""),
         "createdAt":"\(iso(90))","updatedAt":"\(iso(3))","listedAt":"\(iso(3))","lastTurnAt":"\(iso(3))",
         "lastAssistantText":"Reply for \(title)"\(activeField)}
        """
    }

    private func row(_ id: String, title: String, status: String, active: String?) throws -> Session {
        try JSONDecoder().decode(Session.self, from: Data(payload(id, title: title, status: status, active: active).utf8))
    }

    private func frame(_ scheme: ColorScheme) throws {
        let open = try row("s1", title: "Ship the two-pane settings", status: "RUNNING",
                           active: #"{"running":2,"queued":1}"#)
        let completed = try row("s2", title: "Landed: the login redirect", status: "SUCCEEDED",
                                active: #"{"running":2,"queued":1}"#)
        let none = try row("s3", title: "Sketch the onboarding flow", status: "SUCCEEDED", active: "null")
        let zero = try row("s4", title: "Index the wiki", status: "RUNNING", active: #"{"running":0,"queued":0}"#)

        let content = VStack(alignment: .leading, spacing: 0) {
            ForEach([open, completed, none, zero]) { session in
                AgentSessionRow(session: session)
                Divider().padding(.leading, 44)
            }
        }
        .environment(AppModel())
        .environment(\.controlActiveState, .key)
        .padding(.vertical, 8)
        .frame(width: 420, alignment: .topLeading)
        .background(Color(nsColor: .windowBackgroundColor))

        let host = NSHostingView(rootView: content)
        host.frame = NSRect(x: 0, y: 0, width: 420, height: 280)
        let size = host.fittingSize
        host.frame = NSRect(x: 0, y: 0, width: 420, height: size.height)
        let window = KeyWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        host.layoutSubtreeIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        let name = scheme == .dark ? "mac-dark" : "mac-light"
        try png.write(to: dir.appendingPathComponent("\(name).png"))
    }

    func testFrames() throws {
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)
        for scheme in [ColorScheme.light, .dark] {
            try frame(scheme)
        }
    }
}

/// A borderless window that can be key, so the accent draws as it does in the app (an inactive window greys it).
private final class KeyWindow: NSWindow {
    override var canBecomeKey: Bool { true }
}

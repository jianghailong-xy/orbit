import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Frames of the real session-list row badge drawn as progress (board docs/mocks/session-row-task-progress,
/// session-row-task-motion, session-row-task-idle): the ring and done/total on a running row, a queued-only row and
/// an idle row, the two "draw nothing" rows (all finished, and no tallies), and the checkbox badge from an older
/// control plane — light and dark — plus a few frames of the running ring's flow so the motion reads. PNGs land in
/// `src/macos/build/evidence/session-row-task-progress/`.
@MainActor
final class SessionCreatedTasksShotsTests: XCTestCase {
    private var dir: URL {
        var d = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: d.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = d.appendingPathComponent("src/macos/build/evidence/session-row-task-progress")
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

    /// The badge's cases, top to bottom: running (ring + moving blue), queued-only (still ring), idle (grey ring),
    /// idle with failures, all finished (nothing), no tallies (checkbox), null (nothing), zeros (nothing).
    private func rows() throws -> [Session] {
        [
            try row("s1", title: "Running: 2/4, one in flight", status: "RUNNING",
                    active: #"{"running":1,"queued":0,"done":2,"failed":1,"total":4}"#),
            try row("s2", title: "Queued only: 4/5", status: "RUNNING",
                    active: #"{"running":0,"queued":1,"done":4,"failed":0,"total":5}"#),
            try row("s3", title: "Idle, open: 1/4 grey", status: "RUNNING",
                    active: #"{"running":0,"queued":0,"done":1,"failed":0,"total":4}"#),
            try row("s4", title: "Idle, one failed, two open", status: "RUNNING",
                    active: #"{"running":0,"queued":0,"done":0,"failed":2,"total":3}"#),
            try row("s5", title: "All finished: no badge", status: "SUCCEEDED",
                    active: #"{"running":0,"queued":0,"done":2,"failed":1,"total":3}"#),
            try row("s6", title: "No tallies: checkbox + count", status: "RUNNING",
                    active: #"{"running":2,"queued":1}"#),
            try row("s7", title: "Null: no badge", status: "SUCCEEDED", active: "null"),
            try row("s8", title: "Zeros: no badge", status: "RUNNING", active: #"{"running":0,"queued":0}"#),
        ]
    }

    private func frame(_ scheme: ColorScheme) throws {
        let sessions = try rows()
        let content = VStack(alignment: .leading, spacing: 0) {
            ForEach(sessions) { session in
                AgentSessionRow(session: session)
                Divider().padding(.leading, 44)
            }
        }
        .environment(AppModel())
        .environment(\.controlActiveState, .key)
        .padding(.vertical, 8)
        .frame(width: 440, alignment: .topLeading)
        .background(Color(nsColor: .windowBackgroundColor))

        let host = NSHostingView(rootView: content)
        host.frame = NSRect(x: 0, y: 0, width: 440, height: 560)
        let size = host.fittingSize
        host.frame = NSRect(x: 0, y: 0, width: 440, height: size.height)
        let window = KeyWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        host.layoutSubtreeIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.3))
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

    /// Three frames of the running ring, ~0.6 s apart (a quarter of the 2.4 s cycle), so the light segment is seen at
    /// different places along the blue arc. The flow's phase is wall-clock time, so pumping the run loop between
    /// captures advances it.
    func testMotionFrames() throws {
        let running = try row("m1", title: "Running: 2/4, one in flight", status: "RUNNING",
                              active: #"{"running":1,"queued":0,"done":2,"failed":1,"total":4}"#)
        let content = AgentSessionRow(session: running)
            .environment(AppModel())
            .environment(\.controlActiveState, .key)
            .padding(.vertical, 8)
            .frame(width: 440, alignment: .topLeading)
            .background(Color(nsColor: .windowBackgroundColor))

        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)
        for scheme in [ColorScheme.light, .dark] {
            let host = NSHostingView(rootView: content)
            host.frame = NSRect(x: 0, y: 0, width: 440, height: 60)
            let size = host.fittingSize
            host.frame = NSRect(x: 0, y: 0, width: 440, height: size.height)
            let window = KeyWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
            window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
            window.contentView = host
            window.makeKeyAndOrderFront(nil)
            host.layoutSubtreeIfNeeded()
            for frame in 1...4 {
                RunLoop.current.run(until: Date().addingTimeInterval(0.6))
                let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
                host.cacheDisplay(in: host.bounds, to: rep)
                let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
                let name = scheme == .dark ? "mac-motion-dark-\(frame)" : "mac-motion-light-\(frame)"
                try png.write(to: dir.appendingPathComponent("\(name).png"))
            }
        }
    }
}

/// A borderless window that can be key, so the accent draws as it does in the app (an inactive window greys it).
private final class KeyWindow: NSWindow {
    override var canBecomeKey: Bool { true }
}

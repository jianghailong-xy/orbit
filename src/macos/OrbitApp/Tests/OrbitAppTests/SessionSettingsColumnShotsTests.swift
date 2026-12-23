#if os(macOS)
import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

private final class KeptTranscripts: TranscriptPersisting, @unchecked Sendable {
    private let lock = NSLock()
    private var kept: [String: TranscriptReducer] = [:]
    func load(sessionID: String) -> TranscriptReducer? { lock.lock(); defer { lock.unlock() }; return kept[sessionID] }
    func save(sessionID: String, reducer: TranscriptReducer) { lock.lock(); kept[sessionID] = reducer; lock.unlock() }
    func remove(sessionID: String) { lock.lock(); kept[sessionID] = nil; lock.unlock() }
    func storedSessionIDs() -> [String] { lock.lock(); defer { lock.unlock() }; return Array(kept.keys) }
}

/// The settings a fixture session reads: no server, the board's values.
private struct FixtureSettingsAPI: SessionSettingsAPI {
    struct Unused: Error {}
    static let detail = #"""
    {
      "id": "S1", "status": "AWAITING_INPUT", "engine": "claude",
      "workspace": { "id": "w1", "name": "orbit", "workDir": "/root/orbit", "env": {} },
      "assignedRunner": { "id": "r1", "name": "orbit-ws02", "engines": [
        { "engine": "claude", "version": "2.4.1", "accounts": [ { "id": "default" } ] } ] },
      "settings": {
        "env": { "LOG_LEVEL": "trace" },
        "workspaceEnv": { "NODE_OPTIONS": "--max-old-space-size=6144", "LOG_LEVEL": "info" },
        "notifyTurnFinished": "inherit", "notifyNeedsYou": "inherit", "muted": false, "envPendingRestart": false
      },
      "usage": { "inputTokens": 1710000, "outputTokens": 108000, "cacheReadTokens": 1500000,
                 "cacheCreationTokens": 20000, "costUsd": 4.37, "numTurns": 23 },
      "engineVersion": "2.4.1"
    }
    """#
    func sessionMoveTargets(_ id: String) async throws -> SessionMoveTargets { SessionMoveTargets() }
    func moveSession(_ id: String, toMachine machineID: String) async throws { throw Unused() }

    func sessionSettingsDetail(_ id: String) async throws -> SessionSettingsDetail {
        try JSONDecoder().decode(SessionSettingsDetail.self, from: Data(Self.detail.utf8))
    }
    func patchSessionSettings(_ id: String, _ patch: SessionSettingsPatch) async throws -> SessionSettingsValues { throw Unused() }
    func restartSession(_ id: String) async throws -> SessionRestartResponse { throw Unused() }
    func shareLink(_ kind: ShareRootKind, _ id: String) async throws -> ShareLinkRead { ShareLinkRead(link: nil) }
    func putShareLink(_ kind: ShareRootKind, _ id: String, _ body: PutShareLinkRequest) async throws -> OrbitKit.ShareLink { throw Unused() }
    func turnOffShareLink(_ kind: ShareRootKind, _ id: String) async throws { throw Unused() }
}

/// Real-window frames of the Mac's Session settings column beside the conversation
/// (docs/mocks/session-settings-column ②): the real `ConsoleView` and `SessionSettingsColumn`, light and dark.
/// PNGs land in `$SESSION_SETTINGS_SHOTS_DIR` (default `src/macos/build/evidence/session-settings-column/`,
/// gitignored). Run alone: `swift test --filter SessionSettingsColumnShotsTests`.
@MainActor
final class SessionSettingsColumnShotsTests: XCTestCase {
    private var outDir: URL {
        if let dir = ProcessInfo.processInfo.environment["SESSION_SETTINGS_SHOTS_DIR"], !dir.isEmpty {
            let url = URL(fileURLWithPath: dir)
            try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
            return url
        }
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) { break }
            dir = dir.deletingLastPathComponent()
        }
        let out = dir.appendingPathComponent("src/macos/build/evidence/session-settings-column")
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }

    private func transcript() throws -> TranscriptReducer {
        let turns = [
            ("Why does session prep take so long on orbit-ws02?",
             "The engine waits on the worktree checkout: 38 s of the 41 s before the first token. I traced it to a full "
                + "fetch of every branch; fetching only the session's branch brings it to 4 s."),
            ("Good. Make that change and run the runner tests.",
             "Done: the runner fetches the one branch, and the 212 runner tests pass. Three PostgreSQL shards are still "
                + "running in CI; the Windows job will fail again because that run started before the fix."),
        ]
        var events: [String] = []
        var seq = 0
        for (i, turn) in turns.enumerated() {
            seq += 1
            events.append(#"{"seq":\#(seq),"type":"user","turnId":"t\#(i)","payload":{"text":"\#(turn.0)"}}"#)
            seq += 1
            events.append(#"{"seq":\#(seq),"type":"assistant","turnId":"t\#(i)","payload":{"text":"\#(turn.1)"}}"#)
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
        var p = rows[4]["payload"] as! [String: Any]   // a finished turn, idle
        let at = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-120))
        p["id"] = "S1"
        p["title"] = "Session prep time on orbit-ws02"
        p["agentId"] = "a1"
        p["engine"] = "claude"
        p["branch"] = "orbit/session-prep-time"
        p["lastTurnAt"] = at
        p["updatedAt"] = at
        p["createdAt"] = at
        p["tags"] = [
            ["id": "g1", "name": "Debugging", "color": "#e5484d", "isSystem": false, "position": 0],
            ["id": "g2", "name": "Performance", "color": "#8e4ec6", "isSystem": false, "position": 1],
        ]
        if p["lifecycleState"] == nil { p["lifecycleState"] = "OPEN" }
        return try JSONDecoder().decode(Session.self, from: JSONSerialization.data(withJSONObject: p))
    }

    private func pump(_ seconds: TimeInterval) {
        RunLoop.main.run(until: Date().addingTimeInterval(seconds))
    }

    private func shoot(_ name: String, dark: Bool) throws {
        _ = NSApplication.shared
        let store = KeptTranscripts()
        store.save(sessionID: "S1", reducer: try transcript())
        let base = URL(string: "https://settings-shots.invalid")!
        let registry = ConsoleRegistry(baseURL: base, tokenStore: InMemoryTokenStore(), store: store)
        _ = registry.model(for: "S1", agentID: "a1")
        let app = AppModel()
        app.registerCreatedAgentSession(try session())
        app.selectedAgentSessionID = "S1"
        app.toggleMacSessionSettings()

        let size = NSSize(width: 1180, height: 900)
        let gap = OrbitTokens.Space.panelGap
        let radius = OrbitTokens.Radius.panel
        let root = HStack(spacing: gap) {
            ConsoleView(sessionID: "S1", agentID: "a1", registry: registry)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
                .background { MacPanelSurface(radius: radius) }
            SessionSettingsColumn(sessionID: "S1", api: FixtureSettingsAPI())
                .frame(width: 380)
                .frame(maxHeight: .infinity)
                .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
                .background { MacPanelSurface(radius: radius) }
        }
        .padding(gap)
        .environment(app)
        .frame(width: size.width, height: size.height)
        .background(OrbitTokens.Palette.canvas)

        let host = NSHostingView(rootView: root)
        host.frame = NSRect(origin: .zero, size: size)
        let window = NSWindow(contentRect: host.frame, styleMask: [.titled, .fullSizeContentView],
                              backing: .buffered, defer: false)
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        window.contentView = host
        window.orderFrontRegardless()
        pump(2.5)

        host.layoutSubtreeIfNeeded()
        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try png.write(to: outDir.appendingPathComponent("\(name).png"))
        window.orderOut(nil)
    }

    func testCaptureSessionSettingsColumn() throws {
        try shoot("01-column-light", dark: false)
        try shoot("02-column-dark", dark: true)
    }
}
#endif

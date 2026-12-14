import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// DeepSeek Harness's row of the machine page's Engines table (`RunnerEngineTableRow`), beside a Claude Code
/// row, in each state the web's `DshRunnerStatus` draws: unsupported version, not installed, installing,
/// and ready. PNGs land in `src/macos/build/evidence/dsh-engine-row-mac/` (gitignored).
@MainActor
final class DshEngineRowShotsTests: XCTestCase {

    private static func runnerJSON(_ dsh: String, install: String = "null") -> String {
        """
        {"id":"0199a0c4-7a1e-7c3e-9d4f-2a6b8c0d1e32","name":"HPC","status":"ONLINE","online":true,"version":"0.1.300",
         "lastHeartbeatAt":"2099-01-01T00:00:00Z","enrolledAt":"2026-06-18T02:00:00Z",
         "maxConcurrent":8,"activeSessions":0,"runsAsRoot":false,
         "capabilities":["provider:dsh"],
         "install":\(install),
         "engines":[
           {"engine":"claude","installed":true,"version":"2.1.346 (Claude Code)","auth":"yes"},
           \(dsh)
         ]}
        """
    }

    private static let states: [(String, String)] = [
        ("Unsupported version", runnerJSON("""
            {"engine":"dsh","installed":true,"version":"0.1.9","auth":"unknown","dsh":{"versionCompatible":false}}
            """)),
        ("Not installed", runnerJSON("""
            {"engine":"dsh","installed":false,"auth":"unknown"}
            """)),
        ("Installing", runnerJSON("""
            {"engine":"dsh","installed":true,"version":"0.1.9","auth":"unknown","dsh":{"versionCompatible":false}}
            """, install: #"{"status":"installing","engine":"dsh","message":"Installing DeepSeek Harness 0.2.0-rc.2…"}"#)),
        ("Ready", runnerJSON("""
            {"engine":"dsh","installed":true,"version":"0.2.0-rc.2","auth":"unknown","dsh":{"versionCompatible":true}}
            """)),
    ]

    private var evidenceDir: URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = dir.appendingPathComponent("src/macos/build/evidence/dsh-engine-row-mac")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            dir = dir.deletingLastPathComponent()
        }
        let out = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("dsh-engine-row-mac")
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }

    /// Each state as the machine page's Engines section draws it: a grouped Form of table rows.
    private func scene() throws -> some View {
        let runners = RunnersModel(baseURL: URL(string: "http://127.0.0.1:9")!, tokenStore: InMemoryTokenStore())
        let decoded = try Self.states.map { ($0.0, try JSONDecoder().decode(Runner.self, from: Data($0.1.utf8))) }
        return Form {
            ForEach(decoded, id: \.0) { title, runner in
                Section {
                    ForEach(runner.engines ?? [], id: \.engine) { health in
                        RunnerEngineTableRow(runners: runners, health: health, runner: runner, offline: false,
                                             now: Date(), open: health.engine == "dsh" ? nil : {}, show: { _ in })
                    }
                } header: {
                    Text("Engines — \(title)")
                }
            }
        }
        .formStyle(.grouped)
    }

    private func write<V: View>(_ name: String, _ view: V, size: CGSize, dark: Bool = false) throws {
        _ = NSApplication.shared
        let root = view
            .frame(width: size.width, height: size.height, alignment: .topLeading)
            .background(Color(nsColor: .windowBackgroundColor))
            .environment(\.colorScheme, dark ? .dark : .light)
        let host = NSHostingView(rootView: root)
        host.frame = NSRect(origin: .zero, size: size)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        window.contentView = host
        window.alphaValue = 0
        window.orderFrontRegardless()
        RunLoop.main.run(until: Date().addingTimeInterval(1.5))
        host.layoutSubtreeIfNeeded()
        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try png.write(to: evidenceDir.appendingPathComponent("\(name).png"))
        window.orderOut(nil)
        XCTAssertGreaterThan(png.count, 10_000, "\(name) looks empty")
    }

    func testDshRowStates() throws {
        try write("01-dsh-row-light", try scene(), size: CGSize(width: 960, height: 820))
        try write("02-dsh-row-dark", try scene(), size: CGSize(width: 960, height: 820), dark: true)
    }
}

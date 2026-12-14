import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// The machine page's Engines table (`RunnerEngineTableRow`) fed a fixture runner whose Claude Code has
/// four accounts: folded, its group open, and one account's ⋯ menu beside it. PNGs land in
/// `src/macos/build/evidence/engine-accounts-mac/` (gitignored).
@MainActor
final class EngineAccountsShotsTests: XCTestCase {

    private static let runnerID = "0199a0c4-7a1e-7c3e-9d4f-2a6b8c0d1e31"
    private static let openKey = "orbit.providers-open-accounts"

    private static let json = """
    {"id":"\(runnerID)","name":"build-box","status":"ONLINE","online":true,"version":"0.1.300",
     "lastHeartbeatAt":"2099-01-01T00:00:00Z","enrolledAt":"2026-06-18T02:00:00Z",
     "maxConcurrent":8,"activeSessions":2,"runsAsRoot":false,
     "capabilities":["claude-account-swap/v1","claude-account-move/v1"],
     "engines":[
       {"engine":"claude","installed":true,"version":"2.1.346 (Claude Code)","auth":"yes",
        "accounts":[{"id":"default","home":"/home/me/.claude","auth":"yes"},
                    {"id":"1a2b3c4d","name":"Work","home":"/home/me/.orbit/claude-accounts/1a2b3c4d","auth":"yes"},
                    {"id":"5e6f7a8b","name":"Personal","home":"/home/me/.orbit/claude-accounts/5e6f7a8b","auth":"yes",
                     "pausedUntil":"2099-01-01T00:00:00Z"},
                    {"id":"9c0d1e2f","name":"Team","home":"/home/me/.orbit/claude-accounts/9c0d1e2f","auth":"no"}]},
       {"engine":"codex","installed":true,"version":"0.177.3","auth":"yes"},
       {"engine":"kimi","installed":true,"version":"2.10.0","auth":"yes"},
       {"engine":"opencode","installed":true,"version":"1.19.6","auth":"unknown","openCodeOrbitKeys":true}
     ],
     "planUsage":{"provider":"claude",
                  "fiveHour":{"utilization":62,"resetsAt":"2099-01-01T00:00:00+00:00"},
                  "sevenDay":{"utilization":35,"resetsAt":"2099-01-05T00:00:00+00:00"},
                  "accounts":{"1a2b3c4d":{"provider":"claude",
                                          "fiveHour":{"utilization":8,"resetsAt":"2099-01-01T00:00:00+00:00"},
                                          "sevenDay":{"utilization":41,"resetsAt":"2099-01-05T00:00:00+00:00"}},
                              "5e6f7a8b":{"provider":"claude",
                                          "fiveHour":{"utilization":0},
                                          "sevenDay":{"utilization":12,"resetsAt":"2099-01-05T00:00:00+00:00"}}},
                  "fetchedAt":"2099-01-01T00:00:00Z"}}
    """

    private var evidenceDir: URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = dir.appendingPathComponent("src/macos/build/evidence/engine-accounts-mac")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            dir = dir.deletingLastPathComponent()
        }
        let out = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent("engine-accounts-mac")
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }

    override func tearDown() {
        UserDefaults.standard.removeObject(forKey: Self.openKey)
        super.tearDown()
    }

    private func runner() throws -> Runner {
        try JSONDecoder().decode(Runner.self, from: Data(Self.json.utf8))
    }

    private func row(_ runners: RunnersModel, _ runner: Runner, _ health: RunnerEngineHealth) -> RunnerEngineTableRow {
        RunnerEngineTableRow(runners: runners, health: health, runner: runner, offline: false, now: Date(),
                             open: {}, show: { _ in })
    }

    /// The Engines section as the machine page draws it: a grouped Form of table rows.
    private func table(_ runner: Runner) -> some View {
        let runners = RunnersModel(baseURL: URL(string: "http://127.0.0.1:9")!, tokenStore: InMemoryTokenStore())
        return Form {
            Section {
                ForEach(runner.engines ?? [], id: \.engine) { health in
                    self.row(runners, runner, health)
                }
            } header: {
                Text("Engines")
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

    func testFolded() throws {
        UserDefaults.standard.removeObject(forKey: Self.openKey)
        try write("01-engines-folded", table(try runner()), size: CGSize(width: 960, height: 520))
    }

    func testExpanded() throws {
        UserDefaults.standard.set("\(Self.runnerID)/claude", forKey: Self.openKey)
        try write("02-engines-expanded", table(try runner()), size: CGSize(width: 960, height: 700))
        try write("03-engines-expanded-dark", table(try runner()), size: CGSize(width: 960, height: 700), dark: true)
    }

    /// The Work account's ⋯ menu, drawn by the menu's own card beside the open table.
    func testAccountMenu() throws {
        UserDefaults.standard.set("\(Self.runnerID)/claude", forKey: Self.openKey)
        let runner = try runner()
        let health = try XCTUnwrap(runner.engines?.first { $0.engine == "claude" })
        let runners = RunnersModel(baseURL: URL(string: "http://127.0.0.1:9")!, tokenStore: InMemoryTokenStore())
        let lines = RunnerPageFormat.accountLines(health)
        let work = try XCTUnwrap(lines.first { $0.name == "Work" })
        let paused = try XCTUnwrap(lines.first { $0.name == "Personal" })
        let menu = { (line: RunnerPageFormat.AccountLine) in
            MacOrbitMenuCard(state: MacOrbitMenuLevelState(entries: normalizeOrbitMenuNodes(
                                 self.row(runners, runner, health).accountItems(line))),
                             minWidth: 240, maxWidth: 280,
                             onHoverItem: { _ in }, onSelectAction: { _ in },
                             onOpenSubmenu: { _, _ in }, onHoverCard: { _ in })
        }
        let scene = HStack(alignment: .top, spacing: 24) {
            self.table(runner).frame(width: 960)
            VStack(alignment: .leading, spacing: 12) {
                Text("⋯ of “Work”").font(.headline)
                menu(work)
                Text("⋯ of “Personal” (paused)").font(.headline)
                menu(paused)
            }
            .padding(.top, 60)
        }
        try write("04-account-menu", scene, size: CGSize(width: 1300, height: 760))
    }
}

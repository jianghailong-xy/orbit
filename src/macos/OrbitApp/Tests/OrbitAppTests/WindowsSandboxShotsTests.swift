import SwiftUI
import XCTest
import OrbitKit
#if os(iOS)
@testable import Orbit
#else
@testable import OrbitApp
#endif

/// Windows sandboxes on the real views (docs/mocks/windows-sandbox-native): the session panel's Sandboxes row, Settings →
/// Sandboxes and the transcript's sandbox card, each over the payloads a real apiserver answered
/// (`src/web/src/test/sandboxWindowsPayloads.json`, the web's W7 capture), and Stop's question on both. The payload's
/// times are moved to now, so "1h 45m left" reads as it did when it was captured. PNGs go to `WINDOWS_SANDBOX_SHOTS_DIR`
/// when it is set (on the Simulator, `TEST_RUNNER_WINDOWS_SANDBOX_SHOTS_DIR`), and to the test's attachments.
@MainActor
class WindowsSandboxShotsTests: XCTestCase {
    private struct Page: Decodable { let items: [AccountSandbox] }
    private struct Scene: Decodable {
        let session: [SessionSandbox]
        let active: Page
        let all: Page
        let usage: SandboxUsage
    }
    private struct Capture: Decodable {
        let sessionId: String
        let runningAndQueued: Scene
        let resettingAndStopping: Scene
        /// The macOS capture's third scene: the Mac that runs them is locked.
        let locked: Scene?
        var scenes: [(String, Scene)] {
            [("running-queued", runningAndQueued), ("resetting-stopping", resettingAndStopping)] + (locked.map { [("locked", $0)] } ?? [])
        }
    }

    /// The capture drawn, what its pictures' names start with, and how many rows its session has.
    fileprivate var fixture: String { "sandboxWindowsPayloads" }
    fileprivate var prefix: String { "" }
    fileprivate var sessionRows: Int { 4 }
    fileprivate var kinds: [String] { ["LINUX", "WINDOWS", "ANDROID"] }

    private func capture() throws -> (Capture, Date) {
        try capture(fixture) { (capture: Capture) in capture.runningAndQueued.usage.asOf }
    }

    fileprivate func capture<T: Decodable>(_ fixture: String, asOf: (T) -> String) throws -> (T, Date) {
        #if os(iOS)
        let file = try XCTUnwrap(Bundle(for: WindowsSandboxShotsTests.self).url(forResource: fixture, withExtension: "json"))
        #else
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<5 { root.deleteLastPathComponent() }
        let file = root.appendingPathComponent("web/src/test/\(fixture).json")
        #endif
        var text = try String(contentsOf: file, encoding: .utf8)
        let asOf = asOf(try JSONDecoder().decode(T.self, from: Data(text.utf8)))
        let now = Date()
        let shift = now.timeIntervalSince(try XCTUnwrap(RelativeTime.parse(asOf)))
        // Every instant in the capture moves by the same amount, so what is left and what has passed stay as captured.
        let iso = try NSRegularExpression(pattern: #"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z"#)
        let format = ISO8601DateFormatter()
        format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        for match in iso.matches(in: text, range: NSRange(text.startIndex..., in: text)).reversed() {
            let range = Range(match.range, in: text)!
            guard let at = RelativeTime.parse(String(text[range])) else { continue }
            text.replaceSubrange(range, with: format.string(from: at.addingTimeInterval(shift)))
        }
        return (try JSONDecoder().decode(T.self, from: Data(text.utf8)), now)
    }

    fileprivate var width: CGFloat {
        #if os(iOS)
        UIScreen.main.bounds.width
        #else
        680
        #endif
    }

    // MARK: - Session panel

    func testSessionPanel() throws {
        let (capture, now) = try capture()
        let session = capture.sessionId
        for scheme in [ColorScheme.light, .dark] {
            let suffix = scheme == .dark ? "dark" : "light"
            for (name, scene) in capture.scenes {
                let rows = SessionSandbox.ordered(scene.session, for: session)
                XCTAssertEqual(rows.count, sessionRows)
                try shoot("panel-\(name)-\(suffix)", scheme: scheme, fits: true,
                          VStack(alignment: .leading, spacing: 8) {
                              SandboxListCard(rows: rows, now: now, paused: true, stop: { _ in }, open: false)
                              SandboxListCard(rows: rows, now: now, paused: true, stop: { _ in }, open: true)
                          }.padding(12).frame(width: width, alignment: .leading))
            }
            let rows = SessionSandbox.ordered(capture.runningAndQueued.session, for: session)
            let running = try XCTUnwrap(rows.first { $0.state == "RUNNING" })
            try shoot("panel-stop-confirm-\(suffix)", scheme: scheme, fits: false, alert: true,
                      VStack(alignment: .leading) {
                          SandboxListCard(rows: rows, now: now, paused: true, stop: { _ in }, open: true, question: running)
                          Spacer(minLength: 0)
                      }.padding(12))
        }
    }

    // MARK: - Settings → Sandboxes

    private func app(_ scene: Scene) throws -> AppModel {
        let store = SandboxesModel(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore())
        var history = scene.all.items
        #if os(iOS)
        // The iPhone page reads one list of every row, and the server's history page leaves a queued one out.
        history = scene.active.items.filter { row in !history.contains { $0.id == row.id } } + history
        #endif
        store.seedForTests(active: scene.active.items, total: history.count, history: history,
                           usage: SandboxUsage(asOf: scene.usage.asOf, months: scene.usage.months,
                                               sandboxes: scene.usage.sandboxes, days: scene.usage.days,
                                               kinds: kinds))
        return try app(store)
    }

    fileprivate func app(_ store: SandboxesModel) throws -> AppModel {
        let app = AppModel()
        app.user = try JSONDecoder().decode(User.self, from: Data("""
        {"id":"u1","email":"owner@orbit.test","name":"Owner","role":"ADMIN","sandboxesAvailable":true,
         "preferences":{"sandboxesEnabled":true}}
        """.utf8))
        app.selectedSection = .settings
        app.installSandboxesForTests(store)
        return app
    }

    func testSettings() throws {
        let (capture, now) = try capture()
        for scheme in [ColorScheme.light, .dark] {
            let suffix = scheme == .dark ? "dark" : "light"
            for (name, scene) in capture.scenes {
                try shoot("settings-\(name)-\(suffix)", scheme: scheme, fits: false, tall: true, settings(try app(scene), now: now))
            }
            let scene = capture.runningAndQueued
            let running = try XCTUnwrap(scene.active.items.first { $0.state == "RUNNING" })
            try shoot("settings-stop-confirm-\(suffix)", scheme: scheme, fits: false, alert: true,
                      settings(try app(scene), now: now, asking: running))
        }
    }

    @ViewBuilder
    fileprivate func settings(_ app: AppModel, now: Date, asking: AccountSandbox? = nil, historyOpen: Bool = true, kind: SandboxOS? = nil) -> some View {
        #if os(iOS)
        NavigationStack { SandboxesSettingsPage(historyOpen: historyOpen, now: now, asking: asking, kind: kind) }.environment(app)
        #else
        SettingsMacSandboxesPage(initialHistoryOpen: historyOpen, initialNow: now, asking: asking, kind: kind)
            .frame(width: 860).background(OrbitTokens.Palette.bgBase).environment(app)
        #endif
    }

    // MARK: - Transcript card

    func testTranscriptCard() throws {
        let (capture, _) = try capture()
        // The running notice sandbox-sweep.ts writes (`Sandbox <id> is running, <image> (<digest>), until <time>.`), read
        // against each later state the session's list holds for it.
        let running = try XCTUnwrap(capture.runningAndQueued.session.first { $0.state == "RUNNING" })
        let notice = "Sandbox \(running.id) is running, \(running.imageRef) (\(running.imageDigest ?? "")), until \(running.stopsAt ?? "")."
        let resetting = try XCTUnwrap(capture.resettingAndStopping.session.first { $0.state == "STOPPING" && $0.stopReason == nil })
        let stopping = try XCTUnwrap(capture.resettingAndStopping.session.first { $0.state == "STOPPING" && $0.stopReason != nil })
        let purged = try XCTUnwrap(capture.runningAndQueued.session.first { $0.state == "PURGED" })
        let cases: [(String, String, SessionSandbox?)] = [
            ("Running", notice, nil),
            ("Resetting (no stop reason)", "Sandbox \(resetting.id) is running, \(resetting.imageRef), until \(resetting.stopsAt ?? "")." , resetting),
            ("Stopping (stopped by an agent)", "Sandbox \(stopping.id) is running, \(stopping.imageRef), until \(stopping.stopsAt ?? "").", stopping),
            ("Stopped and discarded", "Sandbox \(purged.id) is running, \(purged.imageRef), until \(purged.stopsAt ?? purged.createdAt).", purged),
        ]
        for scheme in [ColorScheme.light, .dark] {
            let gallery = VStack(alignment: .leading, spacing: 10) {
                ForEach(cases.indices, id: \.self) { index in
                    let (label, text, live) = cases[index]
                    let parsed = OrbitEvent.parseWrittenNotice(text, sandboxLookup: { _ in live })
                    Text(label).font(.caption).foregroundStyle(.secondary)
                    OrbitEventLineView(note: text, title: parsed?.title, name: parsed?.summary,
                                       tone: parsed?.tone ?? .neutral, kind: parsed?.kind ?? .orbit,
                                       facts: parsed?.facts ?? [])
                }
            }.padding(12).frame(width: width, alignment: .leading)
            try shoot("transcript-card-\(scheme == .dark ? "dark" : "light")", scheme: scheme, fits: true, gallery)
        }
    }

    // MARK: - Pictures

    /// Draws `view` in a window of its own: as tall as it needs when `fits`, else a phone screen (iOS) or 1100 pt (Mac);
    /// `tall` makes that window 2,400 pt high so a whole Settings page, History included, is in one picture.
    /// With `alert`, waits for the question the view opens on and takes it too (on the Mac, the sheet it is drawn in).
    fileprivate func shoot<V: View>(_ scene: String, scheme: ColorScheme, fits: Bool, tall: Bool = false, alert: Bool = false,
                                    _ view: V) throws {
        let name = prefix + scene
        let root = view.background(scheme == .dark ? Color.black : Color.white).environment(\.colorScheme, scheme)
        #if os(iOS)
        let host = UIHostingController(rootView: root)
        let screen = UIScreen.main.bounds.size
        // sizeThatFits comes out short when rows wrap, which clipped the last row: leave 400 pt below, trimmed later.
        let fitted = host.sizeThatFits(in: CGSize(width: screen.width, height: 4000))
        let size = fits ? CGSize(width: screen.width, height: fitted.height + 400)
            : tall ? CGSize(width: screen.width, height: 2400) : screen
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        let window = scene.map { UIWindow(windowScene: $0) } ?? UIWindow()
        window.frame = CGRect(origin: .zero, size: size)
        window.overrideUserInterfaceStyle = scheme == .dark ? .dark : .light
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(alert ? 2.0 : 0.6))
        if alert { XCTAssertNotNil(host.presentedViewController, "\(name): the question never opened") }
        let image = UIGraphicsImageRenderer(size: size).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }
        let png = try XCTUnwrap(image.pngData())
        let attachment = XCTAttachment(image: image)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        host.presentedViewController?.dismiss(animated: false)
        window.isHidden = true
        try save(png, name)
        #else
        _ = NSApplication.shared
        let host = NSHostingView(rootView: root)
        let size = fits ? host.fittingSize : NSSize(width: 860, height: tall ? 2400 : 1100)
        host.frame = NSRect(origin: .zero, size: size)
        let window = NSWindow(contentRect: host.frame, styleMask: alert ? [.titled] : [.borderless],
                              backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
        window.contentView = host
        window.orderFrontRegardless()
        RunLoop.main.run(until: Date().addingTimeInterval(0.6))
        try save(try png(of: host), name)
        if alert {
            var sheet: NSWindow?
            for _ in 0..<40 where sheet == nil {
                RunLoop.main.run(until: Date().addingTimeInterval(0.1))
                sheet = window.attachedSheet
            }
            let shown = try XCTUnwrap(sheet, "\(name): the question never opened")
            RunLoop.main.run(until: Date().addingTimeInterval(0.8))
            try save(try png(of: XCTUnwrap(shown.contentView?.superview ?? shown.contentView)), name + "-question")
            window.endSheet(shown)
        }
        window.orderOut(nil)
        #endif
    }

    #if os(macOS)
    private func png(of view: NSView) throws -> Data {
        view.layoutSubtreeIfNeeded()
        let bitmap = try XCTUnwrap(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: bitmap)
        return try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
    }
    #endif

    private func save(_ png: Data, _ name: String) throws {
        XCTAssertGreaterThan(png.count, 3_000, "\(name).png looks empty")
        guard let output = ProcessInfo.processInfo.environment["WINDOWS_SANDBOX_SHOTS_DIR"], !output.isEmpty else { return }
        let dir = URL(fileURLWithPath: output)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        #if os(iOS)
        try png.write(to: dir.appendingPathComponent(name + "-ios.png"))
        #else
        try png.write(to: dir.appendingPathComponent(name + "-mac.png"))
        #endif
    }
}

/// macOS sandboxes on the same views (docs/mocks/macos-sandbox), over what a real apiserver answered for them
/// (`sandboxMacosPayloads.json`), with a locked Mac as a third scene and the create it refuses.
@MainActor
final class MacosSandboxShotsTests: WindowsSandboxShotsTests {
    override fileprivate var fixture: String { "sandboxMacosPayloads" }
    override fileprivate var prefix: String { "macos-" }
    override fileprivate var sessionRows: Int { 5 }
    override fileprivate var kinds: [String] { ["LINUX", "MACOS"] }

    /// Settings on every type, on macOS alone and on a type with none (docs/mocks/sandbox-type-filter).
    func testSettingsByType() throws {
        struct Pages: Decodable { let active: AccountSandboxPage; let all: AccountSandboxPage }
        struct Answers: Decodable {
            let account: [AccountSandbox]; let active: AccountSandboxPage; let all: AccountSandboxPage
            let usage: SandboxUsage; let byKind: [String: Pages]
        }
        let (answers, now): (Answers, Date) = try capture("sandboxTypeFilterPayloads") { $0.usage.asOf }
        for (name, kind) in [("all", nil), ("macos", .macos), ("android-empty", .android)] as [(String, SandboxOS?)] {
            let history = try kind.map { try XCTUnwrap(answers.byKind[$0.rawValue]).all } ?? answers.all
            for scheme in [ColorScheme.light, .dark] {
                let store = SandboxesModel(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore())
                store.seedForTests(active: answers.active.items, total: history.total, history: history.items,
                                   usage: answers.usage, kind: kind, all: answers.account)
                try shoot("type-\(name)-\(scheme == .dark ? "dark" : "light")", scheme: scheme, fits: false, tall: true,
                          settings(try app(store), now: now, historyOpen: kind == .macos, kind: kind))
            }
        }
    }

    func testRefusedCreate() throws {
        // The server's refusal as the runner prints it to the agent.
        let message = "The Mac that runs macOS sandboxes is locked. Unlock it, then create the sandbox again."
        let refused = """
        sandbox_create failed: POST /runner/sandboxes -> 503
          refused: CONSOLE_LOCKED
          what:    \(message)
        {"code":"CONSOLE_LOCKED","message":"\(message)"}
        """
        for scheme in [ColorScheme.light, .dark] {
            let card = ToolCard(
                id: "toolu_mac_create", name: "mcp__orbit__sandbox_create",
                input: .object(["kind": .string("macos"), "profile": .string("macos26-dev"),
                                "purpose": .string("Build OrbitKit on macOS 26"), "seed": .string("checkout"),
                                "ttlMinutes": .int(60)]),
                result: refused, status: .error, inputSeq: 2, resultSeq: 3)
            // The call as it folds, then what it opens to.
            try shoot("create-refused-\(scheme == .dark ? "dark" : "light")", scheme: scheme, fits: true,
                      VStack(alignment: .leading, spacing: 8) {
                          ToolCardView(card: card)
                          ToolCardView(card: card, showsHeader: false)
                      }.padding(12).frame(width: width, alignment: .leading))
        }
    }
}

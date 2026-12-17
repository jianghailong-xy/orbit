#if os(macOS)
import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Every page's head on the window bar (project "macOS one window bar", layout A), measured in the real `MainView` in a
/// titled window as the app's WindowGroup opens it, over a stub server: Tasks, Projects, a project's page, Drive,
/// Scheduled, the Wiki and its Settings, Settings, the new-session draft and a docked right-hand card. Each head's text
/// is found by its ink on the bar (rows 8…52, `windowBarHead`) and must centre on y = 30pt, above a card whose top edge
/// is at y = 52pt; windowed with the rail, the leftmost head clears the traffic lights. Windowed with the 56pt rail in
/// light and dark, windowed with the sidebar open, fullscreen for Tasks, Projects and Settings, ⌘+ / ⌘− at their
/// extremes, and a click on the bar. PNGs and the measured frames land in `$ORBIT_SHOTS_DIR` (default
/// `src/macos/build/evidence/window-bar-pages/`, gitignored). Run alone: `swift test --filter MacWindowBarPagesShotsTests`.
@MainActor
final class MacWindowBarPagesShotsTests: XCTestCase {
    private enum Layout: String {
        case rail = "windowed-rail"
        case sidebar = "windowed-sidebar"
        case fullScreen = "fullscreen-rail"
    }

    /// A head to find on the bar: its text in its font and colour, or a whole composite head (`content`).
    private struct Head {
        let label: String
        let content: AnyView
        var icon: WindowBarIcon = .none
        var iconRoom: CGFloat = 0
        var threshold: CGFloat = 0.55
        var gap: CGFloat = 12
        /// The page's leftmost head: it clears the traffic lights windowed with the rail.
        var leftmost = true
        var rightmost = false

        init(_ text: String, _ font: @autoclosure @escaping () -> Font, _ color: Color = OrbitTokens.Palette.text1,
             icon: WindowBarIcon = .none, iconRoom: CGFloat = 0, leftmost: Bool = true, rightmost: Bool = false) {
            label = text
            // Built when measured, so the font is read at the text size then in force.
            content = AnyView(TextReference(text: text, font: font, color: color))
            self.icon = icon
            self.iconRoom = iconRoom
            self.leftmost = leftmost
            self.rightmost = rightmost
        }

        init(label: String, content: some View, threshold: CGFloat, gap: CGFloat) {
            self.label = label
            self.content = AnyView(content)
            self.threshold = threshold
            self.gap = gap
        }
    }

    private struct TextReference: View {
        let text: String
        let font: () -> Font
        let color: Color
        var body: some View { Text(text).font(font()).foregroundStyle(color).lineLimit(1) }
    }

    private struct Page {
        let name: String
        var width: CGFloat = 1100
        let heads: [Head]
        /// Selects the page; run before the window opens and again once it has drawn, as a click would.
        let select: (AppModel) -> Void
    }

    // MARK: where the shots go

    private var outDir: URL {
        if let env = ProcessInfo.processInfo.environment["ORBIT_SHOTS_DIR"], !env.isEmpty {
            let out = URL(fileURLWithPath: env)
            try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
            return out
        }
        var d = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: d.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = d.appendingPathComponent("src/macos/build/evidence/window-bar-pages")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            d = d.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }

    private func repoRoot() -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("scripts/acceptance").path) { break }
            dir = dir.deletingLastPathComponent()
        }
        return dir
    }

    // MARK: the stub server's answers (ids no real account uses, so no cache a Mac keeps stands in for the stub's)

    private static let openID = "wbp-shots-S1"
    private static let projectID = "wbp-shots-project-1"
    private static let spaceSlug = "wbp-shots-wiki"
    private static let spaceTitle = "Window bar wiki"

    private static let iso: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    /// A session row the server would send, from the three-state fixture, in workspace `ws1` and in no project.
    private func session(_ id: String, _ title: String, minutesAgo: Double) throws -> [String: Any] {
        let url = repoRoot().appendingPathComponent("scripts/acceptance/session-three-state-check/fixture.json")
        let rows = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [[String: Any]])
        var p = try XCTUnwrap(rows[4]["payload"] as? [String: Any])   // a finished turn, idle
        let at = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-minutesAgo * 60))
        p["id"] = id
        p["title"] = title
        p["agentId"] = "ws1"
        p["engine"] = "claude"
        p["lastTurnAt"] = at
        p["updatedAt"] = at
        p["createdAt"] = at
        p["lifecycleState"] = "OPEN"
        for key in ["projectId", "projectMembership", "taskId", "project", "task"] { p[key] = nil }
        return p
    }

    private func routes() throws -> [String: Data] {
        let now = Date()
        let stamp = { (minutesAgo: Double) in Self.iso.string(from: now.addingTimeInterval(-minutesAgo * 60)) }
        let sessions = [
            try session(Self.openID, "Session prep time on orbit-ws02", minutesAgo: 2),
            try session("wbp-shots-S2", "Fix the landing check on main", minutesAgo: 25),
            try session("wbp-shots-S3", "Drive upload stalls on large folders", minutesAgo: 70),
        ]
        let events = [
            #"{"seq":1,"type":"user","turnId":"t0","payload":{"text":"Why does session prep take so long on orbit-ws02?"}}"#,
            #"{"seq":2,"type":"assistant","turnId":"t0","payload":{"text":"The engine waits on the worktree checkout: fetching only the session's branch brings it from 38 s to 4 s."}}"#,
        ].joined(separator: ",")
        let projects = #"""
        [{"id":"\#(Self.projectID)","title":"macOS one window bar","status":"OPEN","goal":"Every page head on one grey window bar","createdAt":"\#(stamp(600))","updatedAt":"\#(stamp(5))","lastActivityAt":"\#(stamp(5))","_count":{"tasks":3},"buckets":{"ready":1,"running":1,"done":1}},
         {"id":"wbp-shots-project-2","title":"Drive sync for large folders","status":"OPEN","goal":"Large folders sync without stalling","createdAt":"\#(stamp(3000))","updatedAt":"\#(stamp(90))","lastActivityAt":"\#(stamp(90))","_count":{"tasks":2},"buckets":{"ready":2}}]
        """#
        let document = #"""
        {"id":"\#(Self.projectID)","title":"macOS one window bar","status":"OPEN","goal":"Every page head on one grey window bar","createdAt":"\#(stamp(600))","updatedAt":"\#(stamp(5))"}
        """#
        let tasks = #"""
        {"items":[{"id":"wbp-shots-task-1","title":"Measure every page head on the bar","status":"OPEN","createdAt":"\#(stamp(30))","updatedAt":"\#(stamp(30))"},
                  {"id":"wbp-shots-task-2","title":"Move the docked cards' heads onto the bar","status":"DONE","createdAt":"\#(stamp(300))","updatedAt":"\#(stamp(60))"}],
         "nextCursor":null,"total":2}
        """#
        let driveRoot = #"""
        {"folder":{"id":"wbp-shots-drive-root","kind":"FOLDER","name":"","parentId":null},
         "entries":[{"id":"wbp-shots-drive-docs","kind":"FOLDER","name":"Design docs","parentId":"wbp-shots-drive-root","mtime":"\#(stamp(120))","createdAt":"\#(stamp(900))","updatedAt":"\#(stamp(120))"},
                    {"id":"wbp-shots-drive-notes","kind":"FILE","name":"Window bar notes.md","parentId":"wbp-shots-drive-root","sizeBytes":4096,"mtime":"\#(stamp(20))","createdAt":"\#(stamp(400))","updatedAt":"\#(stamp(20))"}],
         "nextCursor":null}
        """#
        let space = #"""
        {"id":"wbp-shots-space-1","slug":"\#(Self.spaceSlug)","title":"\#(Self.spaceTitle)","createdAt":"\#(stamp(5000))","updatedAt":"\#(stamp(50))","pendingOps":0,"workspaceIds":["ws1"]}
        """#
        let zone = TimeZone.current.identifier
        let enc = JSONEncoder()
        let schedule = ScheduleView(id: "wbp-shots-sch-pg", title: "Production Postgres daily check",
                                    intent: "Every day at 08:00 check replication lag and the last base backup",
                                    rule: .daily(time: "08:00"), timezone: zone, workspaceId: "ws1",
                                    workspaceName: "orbit-ws01",
                                    envelope: ScheduleEnvelope(workspaceId: "ws1", accessLevel: "CHECK_ONLY", runsPerWeek: 7),
                                    nextDueAt: Self.iso.string(from: now.addingTimeInterval(20 * 3600)))
        let schedules = #"{"schedules":[\#(String(decoding: try enc.encode(schedule), as: UTF8.self))],"runs":[],"waitingTasks":[]}"#
        return [
            "/api/agents": Data(#"[{"id":"ws1","name":"orbit-ws01","runnerId":"r1"}]"#.utf8),
            "/api/sessions": try JSONSerialization.data(withJSONObject: sessions),
            "/api/sessions/\(Self.openID)": try JSONSerialization.data(withJSONObject: sessions[0]),
            "/api/sessions/\(Self.openID)/events/page": Data(#"{"events":[\#(events)],"hasMore":false}"#.utf8),
            "/api/projects": Data(projects.utf8),
            "/api/projects/sidebar": Data(projects.utf8),
            "/api/projects/\(Self.projectID)": Data(document.utf8),
            "/api/tasks/page": Data(tasks.utf8),
            "/api/auth/capabilities": Data(#"{"documents":{"enabled":true}}"#.utf8),
            "/api/drive/entries": Data(driveRoot.utf8),
            "/api/wiki/spaces": Data("[\(space)]".utf8),
            "/api/wiki/spaces/wbp-shots-space-1": Data(space.utf8),
            "/api/schedules": Data(schedules.utf8),
            "/api/schedules/drafts": Data(#"{"drafts":[]}"#.utf8),
        ]
    }

    // MARK: the pages

    private static let tasks = Page(name: "tasks", heads: [
        Head("All tasks", .orbitPageTitle, icon: .trailing, iconRoom: 24),
    ]) { $0.selectedSection = .tasks }

    private static let projects = Page(name: "projects", heads: [Head("Projects", .orbitPageTitle)]) { app in
        app.selectedSection = .projects
        if app.selectedProjectID != nil { app.selectedProjectID = nil }
    }

    private static let projectDetail = Page(name: "project-detail", heads: [
        Head("Back", .orbitListTitle, OrbitTokens.Palette.brand, icon: .leading, iconRoom: 30),
    ]) { app in
        app.selectedSection = .projects
        app.selectedProjectID = projectID
    }

    private static let drive = Page(name: "drive", heads: [Head("Drive", .orbitPageTitle)]) { $0.selectedSection = .drive }

    private static let scheduled = Page(name: "scheduled", heads: [
        Head("Scheduled", .orbitDisplayTitle, OrbitTokens.Palette.brand),
    ]) { $0.selectedSection = .scheduled }

    private static let wiki = Page(name: "wiki", heads: [
        Head(spaceTitle, .orbitPageTitle, icon: .trailing, iconRoom: 24),
    ]) { app in
        app.selectedSection = .wiki
        if app.nav.wikiSettingsOnTop { app.nav.popToRoot() }
    }

    /// The full-panel Wiki Settings, opened as the directory's Manage does: its crumb `Wiki › Settings` on the bar.
    private static let wikiSettings = Page(name: "wiki-settings", heads: [
        Head(label: "Wiki › Settings",
             content: MacWikiCrumb(items: [MacWikiCrumb.Item("Wiki", action: {}), MacWikiCrumb.Item("Settings")]),
             threshold: 0.25, gap: 24),
    ]) { app in
        app.selectedSection = .wiki
        if !app.nav.wikiSettingsOnTop {
            app.nav.popToRoot()
            app.push(.wikiSettings)
        }
    }

    private static let settings = Page(name: "settings", heads: [Head("General", .orbitSettingsTitle)]) { app in
        app.selectedSection = .settings
    }

    /// The new-session draft has no head of its own: its leftmost head is the session list's workspace name.
    private static let draft = Page(name: "new-session-draft", heads: [
        Head("orbit-ws01", .orbitHeader, rightmost: true),
    ]) { app in
        app.selectedSection = .agents
        app.selectedAgentID = "ws1"
        if !app.composingAgentSession { app.newSessionInCurrentAgent() }
    }

    /// Session settings docked beside the open conversation (wide enough that they dock rather than float): the card's
    /// head on its own stretch of the bar, beside the session list's.
    private static let sessionSettings = Page(name: "session-settings-docked", width: 1500, heads: [
        Head("orbit-ws01", .orbitHeader, rightmost: true),
        Head("Session settings", .orbitHeader, leftmost: false),
    ]) { app in
        app.selectedSection = .agents
        app.selectedAgentID = "ws1"
        app.selectedAgentSessionID = openID
        if app.macSessionSettingsID == nil { app.toggleMacSessionSettings() }
    }

    // MARK: the window

    private func pump(_ seconds: Double) async throws {
        let steps = max(1, Int(seconds / 0.15))
        for _ in 0..<steps {
            // Sleep, not spin the run loop: the views' reads resume on the main actor, which a spinning test holds.
            try await Task.sleep(nanoseconds: 150_000_000)
        }
    }

    private struct Open {
        let window: NSWindow
        let app: AppModel
        let stub: ShotsStubServer
        let simulatedFullScreen: Bool
    }

    private func open(_ page: Page, _ layout: Layout, dark: Bool) async throws -> Open {
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)
        UserDefaults.standard.set(layout == .sidebar, forKey: "shell.sidebarVisible")
        let stub = try ShotsStubServer(routes: try routes())
        let url = try await stub.start()
        let app = AppModel()
        app.configureForShots(url)
        page.select(app)

        let controller = NSHostingController(rootView: MainView().environment(app).frame(minWidth: 820, minHeight: 520))
        controller.sceneBridgingOptions = [.toolbars, .title]
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: page.width, height: 720),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        window.collectionBehavior.insert(.fullScreenPrimary)
        window.contentViewController = controller
        window.setContentSize(NSSize(width: page.width, height: 720))
        window.makeKeyAndOrderFront(nil)
        try await pump(2)
        page.select(app)
        try await pump(3)
        // A second pass for what the first answers opened (the project's page under its list, the wiki's Settings
        // once the space is in).
        page.select(app)
        try await pump(1)

        var simulated = false
        if layout == .fullScreen {
            window.toggleFullScreen(nil)
            for _ in 0..<60 where !window.styleMask.contains(.fullScreen) { try await pump(0.15) }
            if window.styleMask.contains(.fullScreen) {
                try await pump(1.5)
            } else {
                // No window server session to go fullscreen in: post the transition the chrome hook listens for, and
                // hide the lights as fullscreen does. The transition is finished in `close` so later tests get key events.
                simulated = true
                NotificationCenter.default.post(name: NSWindow.willEnterFullScreenNotification, object: window)
                NotificationCenter.default.post(name: NSWindow.didEnterFullScreenNotification, object: window)
                for type in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
                    window.standardWindowButton(type)?.isHidden = true
                }
                try await pump(1.5)
            }
        }
        window.contentView?.layoutSubtreeIfNeeded()
        return Open(window: window, app: app, stub: stub, simulatedFullScreen: simulated)
    }

    private func close(_ open: Open, _ layout: Layout) async throws {
        if layout == .fullScreen {
            if open.simulatedFullScreen {
                NotificationCenter.default.post(name: NSWindow.willExitFullScreenNotification, object: open.window)
                NotificationCenter.default.post(name: NSWindow.didExitFullScreenNotification, object: open.window)
                for type in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
                    open.window.standardWindowButton(type)?.isHidden = false
                }
            } else {
                open.window.toggleFullScreen(nil)
                for _ in 0..<60 where open.window.styleMask.contains(.fullScreen) { try await pump(0.15) }
            }
        }
        open.window.orderOut(nil)
        open.stub.stop()
    }

    /// The window's picture (its frame view, without the lights).
    private func picture(of window: NSWindow) throws -> (WindowBarPicture, NSBitmapImageRep, CGFloat) {
        let frame = try XCTUnwrap(window.contentView?.superview ?? window.contentView)
        let rep = try XCTUnwrap(frame.bitmapImageRepForCachingDisplay(in: frame.bounds))
        frame.cacheDisplay(in: frame.bounds, to: rep)
        return (WindowBarPicture(rep, pointWidth: frame.bounds.width), rep, frame.bounds.width)
    }

    /// A colour as the window draws it in `dark` or light: a swatch rendered alone, read back.
    private func swatch(_ color: Color, dark: Bool) throws -> WindowBarPicture.RGB {
        let (picture, size) = try windowBarRender(color.frame(width: 20, height: 20), dark: dark, margin: 0)
        return picture.rgb(at: size.width / 2, size.height / 2)
    }

    /// Where the card under a head starts: scanning down column `x` from under the head's ink, the first row that is
    /// no longer the bar's canvas, in points (top-down).
    private func cardTop(at x: CGFloat, from y: CGFloat, in picture: WindowBarPicture,
                         canvas: WindowBarPicture.RGB) -> CGFloat? {
        let px = Int(x * picture.scale)
        var py = Int(y * picture.scale)
        while py < Int(80 * picture.scale) {
            if WindowBarPicture.contrast(picture.rgb(px, py), canvas) > 0.012 { return CGFloat(py) / picture.scale }
            py += 1
        }
        return nil
    }

    private func rgbString(_ c: WindowBarPicture.RGB) -> String {
        String(format: "#%02X%02X%02X", Int((c.0 * 255).rounded()), Int((c.1 * 255).rounded()), Int((c.2 * 255).rounded()))
    }

    private func rectString(_ r: CGRect) -> String {
        String(format: "(x %.1f, y %.1f, w %.1f, h %.1f; midY %.2f, minX %.1f)", r.minX, r.minY, r.width, r.height,
               r.midY, r.minX)
    }

    /// One shot: the page in the layout and appearance, each head found on the bar and measured, the PNG and its
    /// measurements written. Returns the found heads by label.
    @discardableResult
    private func shoot(_ page: Page, _ layout: Layout, dark: Bool, suffix: String = "",
                       then: ((Open, [String: WindowBarHead]) async throws -> Void)? = nil) async throws -> [String: WindowBarHead] {
        let open = try await open(page, layout, dark: dark)
        let name = "\(page.name)-\(layout.rawValue)-\(dark ? "dark" : "light")\(suffix)\(open.simulatedFullScreen ? "-simulated" : "")"
        let (picture, rep, width) = try picture(of: open.window)
        let canvas = try swatch(OrbitTokens.Palette.canvas, dark: dark)
        let bar = picture.rgb(Int(width / 2 * picture.scale), Int(10 * picture.scale))
        var report = ["\(name): window \(Int(width))pt wide, text scale \(OrbitTextScale.shared.factor), bar \(rgbString(bar)), canvas \(rgbString(canvas))"]
        var found: [String: WindowBarHead] = [:]
        var checks: [() -> Void] = []
        for head in page.heads {
            let ref = try windowBarReference(head.content, dark: dark, threshold: head.threshold, gap: head.gap)
            guard let hit = windowBarHead(ref, in: picture, windowWidth: width, icon: head.icon, iconRoom: head.iconRoom,
                                          threshold: head.threshold, gap: head.gap, rightmost: head.rightmost) else {
                let runs = picture.inkRuns(top: 8, bottom: MacChromeLayout.panelTop, background: bar,
                                           threshold: head.threshold, gap: head.gap)
                report.append("  \"\(head.label)\": NOT FOUND on the bar (reference ink \(rectString(ref.ink)); "
                              + "bar runs: \(runs.map(rectString)))")
                checks.append { XCTFail("\(name): \"\(head.label)\" not found on the window bar") }
                continue
            }
            found[head.label] = hit
            let frame = hit.frame
            let x = min(max(hit.run.midX, frame.minX + 2), frame.maxX - 2)
            let under = picture.rgb(at: x, 50)
            let top = cardTop(at: x, from: max(hit.run.maxY + 1, 44), in: picture, canvas: canvas)
            let card = picture.rgb(at: x, 54)
            report.append("  \"\(head.label)\": frame \(rectString(frame)) ink run \(rectString(hit.run)); "
                          + "card top \(top.map { String(format: "%.2f", $0) } ?? "nil") at x \(String(format: "%.1f", x)), "
                          + "y50 \(rgbString(under)), y54 \(rgbString(card))")
            checks.append {
                XCTAssertEqual(frame.midY, MacChromeLayout.horizonCenterY, accuracy: 1,
                               "\(name): \"\(head.label)\" centred on the bar")
                XCTAssertLessThan(WindowBarPicture.contrast(under, canvas), 0.02,
                                  "\(name): the canvas grey under \"\(head.label)\" at y = 50 (\(self.rgbString(under)))")
                XCTAssertGreaterThan(WindowBarPicture.contrast(card, canvas), 0.02,
                                     "\(name): the card under \"\(head.label)\" at y = 54 (\(self.rgbString(card)))")
                if let top {
                    XCTAssertEqual(top, MacChromeLayout.panelTop, accuracy: 1, "\(name): the card under \"\(head.label)\" starts at y = 52")
                } else {
                    XCTFail("\(name): no card found under \"\(head.label)\"")
                }
                if layout == .rail && head.leftmost {
                    XCTAssertGreaterThan(frame.minX, MacChromeLayout.trafficLightsMaxX,
                                         "\(name): \"\(head.label)\" clears the traffic lights")
                }
            }
        }
        let lights = windowBarLights(in: open.window)
        report.append("  lights: \(lights.map(rectString))")
        windowBarDrawLights(of: open.window, into: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try png.write(to: outDir.appendingPathComponent("\(name).png"))
        let text = report.joined(separator: "\n")
        print(text)
        try text.appending("\n").write(to: outDir.appendingPathComponent("\(name).txt"), atomically: true, encoding: .utf8)
        checks.forEach { $0() }
        if let then { try await then(open, found) }
        try await close(open, layout)
        return found
    }

    /// Restores the sidebar default and the text size after a test.
    private func keepingDefaults(_ body: () async throws -> Void) async throws {
        let defaults = UserDefaults.standard
        let savedSidebar = defaults.object(forKey: "shell.sidebarVisible")
        let savedWiki = defaults.object(forKey: "orbit.wiki.space")
        let savedScale = defaults.object(forKey: "orbitTextScale")
        defer {
            if let savedSidebar { defaults.set(savedSidebar, forKey: "shell.sidebarVisible") }
            else { defaults.removeObject(forKey: "shell.sidebarVisible") }
            if let savedWiki { defaults.set(savedWiki, forKey: "orbit.wiki.space") }
            else { defaults.removeObject(forKey: "orbit.wiki.space") }
            OrbitTextScale.shared.reset()
            if let savedScale { defaults.set(savedScale, forKey: "orbitTextScale") }
            else { defaults.removeObject(forKey: "orbitTextScale") }
        }
        OrbitTextScale.shared.reset()
        try await body()
    }

    /// Windowed with the rail, light and dark; windowed with the sidebar, light; fullscreen, light, when asked.
    private func shootLayouts(_ page: Page, fullScreen: Bool = false) async throws {
        try await keepingDefaults {
            try await shoot(page, .rail, dark: false)
            try await shoot(page, .rail, dark: true)
            try await shoot(page, .sidebar, dark: false)
            if fullScreen { try await shoot(page, .fullScreen, dark: false) }
        }
    }

    // MARK: the pages on the bar

    func testTasksHeadOnTheBar() async throws { try await shootLayouts(Self.tasks, fullScreen: true) }
    func testProjectsHeadOnTheBar() async throws { try await shootLayouts(Self.projects, fullScreen: true) }
    func testProjectDetailBackOnTheBar() async throws { try await shootLayouts(Self.projectDetail) }
    func testDriveHeadOnTheBar() async throws { try await shootLayouts(Self.drive) }
    func testScheduledHeadOnTheBar() async throws { try await shootLayouts(Self.scheduled) }
    func testWikiSpaceSwitcherOnTheBar() async throws { try await shootLayouts(Self.wiki) }
    func testWikiSettingsCrumbOnTheBar() async throws { try await shootLayouts(Self.wikiSettings) }
    func testNewSessionDraftHeadOnTheBar() async throws { try await shootLayouts(Self.draft) }
    func testDockedSessionSettingsHeadOnTheBar() async throws { try await shootLayouts(Self.sessionSettings) }

    /// Settings' title on the bar, its line in the card under it.
    func testSettingsHeadOnTheBar() async throws {
        try await keepingDefaults {
            for (layout, dark) in [(Layout.rail, false), (.rail, true), (.sidebar, false), (.fullScreen, false)] {
                try await shoot(Self.settings, layout, dark: dark) { open, found in
                    guard let title = found["General"] else { return }
                    let (picture, _, width) = try self.picture(of: open.window)
                    // The line is text-2, fainter than a head: its ink is read at a lower contrast.
                    let ref = try windowBarReference(SettingsMacPage.general.subtitle, font: .orbitListSubtitle,
                                                     color: OrbitTokens.Palette.text2, dark: dark, threshold: 0.3)
                    // The line's first word starts under the title, in the card (its white, not the bar's grey).
                    let cardColor = picture.rgb(at: title.frame.minX - 4, 60)
                    let runs = picture.inkRuns(top: MacChromeLayout.panelTop, bottom: 160, background: cardColor,
                                               threshold: 0.3)
                    let line = runs.filter { abs($0.minX - (title.frame.minX + ref.ink.minX)) < 3 }.min { $0.minY < $1.minY }
                    let note = "  subtitle \"\(SettingsMacPage.general.subtitle)\": \(line.map(self.rectString) ?? "NOT FOUND") "
                        + "(card \(self.rgbString(cardColor)), width \(Int(width)))"
                    print(note)
                    let name = "\(Self.settings.name)-\(layout.rawValue)-\(dark ? "dark" : "light")\(open.simulatedFullScreen ? "-simulated" : "")"
                    let handle = try FileHandle(forWritingTo: self.outDir.appendingPathComponent("\(name).txt"))
                    handle.seekToEndOfFile()
                    handle.write(Data((note + "\n").utf8))
                    try handle.close()
                    let lineFrame = try XCTUnwrap(line, "\(name): the General page's line under its title")
                    XCTAssertGreaterThan(lineFrame.minY, MacChromeLayout.panelTop, "\(name): the line is in the card")
                }
            }
        }
    }

    // MARK: ⌘+ / ⌘−

    /// At the largest (2.0) and smallest (0.75) text size, Projects' and Settings' titles still centre on the bar.
    func testTextScaleExtremesKeepTheHeadOnTheBar() async throws {
        try await keepingDefaults {
            for _ in 0..<20 { OrbitTextScale.shared.enlarge() }
            XCTAssertEqual(OrbitTextScale.shared.factor, 2.0, "the largest text size")
            try await shoot(Self.projects, .rail, dark: false, suffix: "-scale2.0")
            try await shoot(Self.settings, .rail, dark: false, suffix: "-scale2.0")
            for _ in 0..<20 { OrbitTextScale.shared.shrink() }
            XCTAssertEqual(OrbitTextScale.shared.factor, 0.75, "the smallest text size")
            try await shoot(Self.projects, .rail, dark: false, suffix: "-scale0.75")
            try await shoot(Self.settings, .rail, dark: false, suffix: "-scale0.75")
        }
    }

    // MARK: a click in the bar

    /// Sends a real left click at `point` (window top-down points) through the window, as the window server would.
    private func sendClick(in window: NSWindow, atTopDown point: CGPoint) throws {
        let location = NSPoint(x: point.x, y: window.frame.height - point.y)   // window coordinates are bottom-up
        for (type, pressure, delay) in [(NSEvent.EventType.leftMouseDown, Float(1), 0.0), (.leftMouseUp, 0, 0.02)] {
            let event = try XCTUnwrap(NSEvent.mouseEvent(
                with: type, location: location, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime + delay, windowNumber: window.windowNumber,
                context: nil, eventNumber: type == .leftMouseDown ? 1 : 2, clickCount: 1, pressure: pressure))
            window.sendEvent(event)
        }
    }

    /// The brand-filled button on the bar's rightmost stretch (Projects' New project): its frame, top-down points.
    private func brandButton(in picture: WindowBarPicture, width: CGFloat, brand: WindowBarPicture.RGB) -> CGRect? {
        let isBrand = { (x: Int, y: Int) in WindowBarPicture.contrast(picture.rgb(x, y), brand) < 0.08 }
        let y = Int(MacChromeLayout.horizonCenterY * picture.scale)
        var maxX: Int?, minX: Int?
        var x = Int(width * picture.scale) - 1
        while x >= 0 {
            if isBrand(x, y) {
                if maxX == nil { maxX = x }
                minX = x
            } else if let lo = minX, lo - x > Int(12 * picture.scale) {
                break   // past the button's left end (its label's white is inside it)
            }
            x -= 1
        }
        guard let lo = minX, let hi = maxX else { return nil }
        let column = lo + Int(3 * picture.scale)
        var top = y, bottom = y
        while top > 0, isBrand(column, top - 1) { top -= 1 }
        while bottom < picture.rep.pixelsHigh - 1, isBrand(column, bottom + 1) { bottom += 1 }
        let s = picture.scale
        return CGRect(x: CGFloat(lo) / s, y: CGFloat(top) / s, width: CGFloat(hi - lo + 1) / s,
                      height: CGFloat(bottom - top + 1) / s)
    }

    /// New project on Projects' bar takes a real click (the bar is title-bar territory): it leaves Projects for a new
    /// session (or the machines page with no workspace online). Back on a project's page takes one too.
    func testClicksInTheBar() async throws {
        try await keepingDefaults {
            try await shoot(Self.projects, .rail, dark: false, suffix: "-click") { open, _ in
                let (picture, _, width) = try self.picture(of: open.window)
                let brand = try self.swatch(OrbitTokens.Palette.brand, dark: false)
                let button = try XCTUnwrap(self.brandButton(in: picture, width: width, brand: brand),
                                           "the brand-filled New project button on the bar")
                print("New project button on the bar: \(self.rectString(button))")
                XCTAssertEqual(button.midY, MacChromeLayout.horizonCenterY, accuracy: 1.5, "New project on the bar")
                XCTAssertEqual(open.app.selectedSection, .projects)
                if let frameView = open.window.contentView?.superview {
                    let windowPoint = NSPoint(x: button.midX, y: open.window.frame.height - button.midY)
                    let p = frameView.convert(windowPoint, from: nil)
                    var chain: [String] = []
                    var cur: NSView? = frameView.hitTest(p)
                    while let v = cur {
                        chain.append(String(describing: type(of: v)))
                        cur = v.superview
                    }
                    print("PROBE hitTest(\(p)) chain: \(chain.joined(separator: " -> "))")
                    let titlebarClass: AnyClass? = NSClassFromString("NSTitlebarContainerView")
                    print("PROBE NSClassFromString(\"NSTitlebarContainerView\") non-nil: \(titlebarClass != nil)")
                    func dumpTitlebars(in root: NSView) {
                        for sub in root.subviews {
                            if let cls = titlebarClass, sub.isKind(of: cls) {
                                let level1 = sub.subviews.map { v -> String in
                                    let level2 = v.subviews.map { String(describing: type(of: $0)) }
                                    return "\(type(of: v)) [\(level2.joined(separator: ", "))]"
                                }
                                print("PROBE NSTitlebarContainerView subviews (2 levels): \(level1.joined(separator: "; "))")
                            } else if String(describing: type(of: sub)) == "NSTitlebarContainerView" {
                                let level1 = sub.subviews.map { v -> String in
                                    let level2 = v.subviews.map { String(describing: type(of: $0)) }
                                    return "\(type(of: v)) [\(level2.joined(separator: ", "))]"
                                }
                                print("PROBE NSTitlebarContainerView(by name) subviews (2 levels): \(level1.joined(separator: "; "))")
                            }
                            dumpTitlebars(in: sub)
                        }
                    }
                    dumpTitlebars(in: frameView)
                }
                try self.sendClick(in: open.window, atTopDown: CGPoint(x: button.midX, y: button.midY))
                try await self.pump(1.5)
                print("After the click on New project: section \(open.app.selectedSection), "
                      + "composing \(open.app.composingAgentSession)")
                XCTAssertNotEqual(open.app.selectedSection, .projects, "New project's click on the bar left Projects")
                // The control: the same kind of click in the card, on the first project's row (its title at y 218),
                // says whether a synthesized click reaches the page at all.
                if open.app.selectedSection == .projects {
                    try self.sendClick(in: open.window, atTopDown: CGPoint(x: 450, y: 228))
                    try await self.pump(1.5)
                    print("Control click in the card on the first project's row: selectedProjectID "
                          + "\(open.app.selectedProjectID ?? "nil")")
                    XCTAssertNotNil(open.app.selectedProjectID, "control: a click in the card opens the project's row")
                }
            }
            try await shoot(Self.projectDetail, .rail, dark: false, suffix: "-click") { open, found in
                let back = try XCTUnwrap(found["Back"], "Back on the bar")
                XCTAssertNotNil(open.app.selectedProjectID)
                try self.sendClick(in: open.window, atTopDown: CGPoint(x: back.run.midX, y: back.frame.midY))
                try await self.pump(1.5)
                print("After the click on Back: selectedProjectID \(open.app.selectedProjectID ?? "nil")")
                XCTAssertNil(open.app.selectedProjectID, "Back's click on the bar closed the project")
            }
        }
    }
}
#endif

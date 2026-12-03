import SwiftUI
import AppKit
import ObjectiveC
import OrbitKit

// The Mac half of the alignment board (docs/mocks/macos-web-alignment). The real app's shared
// sources with this file in place of OrbitApp.swift: the same RootView chain, signed in to a real
// apiserver through the app's own login, then walked through every board page at each window
// size. Each picture is the app drawing its own window (`CGWindowListCreateImage` of its own
// window number), so the runner needs no Screen Recording grant.
//
//   BoardShots.app/Contents/MacOS/BoardShots -board.server http://127.0.0.1:3000 \
//     -board.seed out/seed.json -board.out shots [-board.pages session,tasks] [-board.sizes 1100x720]
//
// Pages are keyed as in ../pages.mjs. A CI Mac's screen is smaller than the wide window, and AppKit
// pulls a titled window back inside the screen; `WindowUnclamp` turns that off, so the window keeps
// its title bar and toolbar at the size asked and the window server keeps all of it (also the part
// past the screen's edge) in the window's own image.
@main
struct BoardShotsApp: App {
    @State private var model: AppModel
    @StateObject private var updater = UpdaterModel()

    init() {
        WindowUnclamp.install()
        Board.wipeLocalState()
        _model = State(initialValue: AppModel())
    }

    var body: some Scene {
        WindowGroup {
            BoardRoot()
                .environment(model)
                .environmentObject(updater)
                .preferredColorScheme(.light)
                .frame(minWidth: 820, minHeight: 520)
                .hidesTitlebarSeparator()
                .environment(\.openURL, OpenURLAction { url in
                    model.openOrbitLink(url) ? .handled : .leaving(url)
                })
                .task { await Board.walk(model) }
        }
        .defaultSize(width: 1100, height: 720)
        .defaultPosition(.topLeading)
    }
}

/// RootView's switch (OrbitApp.swift), which the harness replaces with this file.
struct BoardRoot: View {
    @Environment(AppModel.self) private var model
    var body: some View {
        @Bindable var model = model
        Group {
            if model.signedIn {
                MainView()
                    .sessionSearchSheet(model)
                    .wikiCreateHost(model)
                    .sessionCompletionConfirmation($model.sessionCompletionConfirmation)
            } else {
                LoginView()
            }
        }
    }
}

/// MenuBarContent opens the runner window by this id (OrbitApp.swift, which the harness replaces).
enum OrbitApp {
    static let runnerWindowID = "runner-manager"
}

enum Board {
    static let args = ProcessInfo.processInfo.arguments

    static func arg(_ name: String) -> String? {
        guard let i = args.firstIndex(of: name), args.count > i + 1 else { return nil }
        return args[i + 1]
    }

    static func log(_ line: String) {
        let stamp = ISO8601DateFormatter().string(from: Date())
        FileHandle.standardError.write(Data("[board \(stamp)] \(line)\n".utf8))
    }

    /// Every launch starts from the server, not from what an earlier launch cached or remembered.
    static func wipeLocalState() {
        if let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
            try? FileManager.default.removeItem(at: support.appendingPathComponent("Orbit"))
        }
        if let bundle = Bundle.main.bundleIdentifier {
            UserDefaults.standard.removePersistentDomain(forName: bundle)
        }
    }

    struct Seed {
        let email: String
        let password: String
        let pub: [String: Any]
        func id(_ path: String) -> String? {
            var node: Any? = pub
            for key in path.split(separator: ".") { node = (node as? [String: Any])?[String(key)] }
            return node as? String
        }
    }

    static func readSeed() -> Seed? {
        guard let path = arg("-board.seed"),
              let data = FileManager.default.contents(atPath: path),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let owner = json["owner"] as? [String: Any],
              let email = owner["email"] as? String, let password = owner["password"] as? String
        else { return nil }
        return Seed(email: email, password: password, pub: json["pub"] as? [String: Any] ?? [:])
    }

    static let allPages = ["shell", "session", "projects", "project", "tasks", "tasks-open", "tasks-batches", "wiki", "drive", "scheduled",
                           "following", "settings", "machines"]

    @MainActor
    static func walk(_ model: AppModel) async {
        guard let server = arg("-board.server"), let out = arg("-board.out"), let seed = readSeed() else {
            log("missing -board.server, -board.out or a readable -board.seed"); exit(2)
        }
        try? FileManager.default.createDirectory(atPath: out, withIntermediateDirectories: true)
        let pages = arg("-board.pages")?.split(separator: ",").map(String.init) ?? allPages
        let sizes: [(String, CGFloat, CGFloat)] = (arg("-board.sizes") ?? "1100x720,1600x1000")
            .split(separator: ",").compactMap { key in
                let p = key.split(separator: "x").compactMap { Double($0) }
                return p.count == 2 ? (String(key), CGFloat(p[0]), CGFloat(p[1])) : nil
            }
        let settle = Double(arg("-board.settle") ?? "5") ?? 5

        // The app's own sign-in, as the login page submits it.
        try? await Task.sleep(for: .seconds(1))
        model.instanceField = server
        model.email = seed.email
        model.password = seed.password
        await model.login()
        guard model.signedIn else { log("sign-in failed: \(model.errorText ?? "?")"); exit(3) }
        log("signed in as \(model.user?.email ?? "?")")
        await model.agents?.load()
        try? await Task.sleep(for: .seconds(4))

        // The board pages at every size first, then Settings' own pages: the board pages are shot as long after the
        // seed as in a run without Settings' pages, so their relative times ("1m ago") read the same.
        let groups = [pages.filter { settingsRows[$0] == nil }, pages.filter { settingsRows[$0] != nil }]
        for group in groups where !group.isEmpty {
            for (sizeKey, width, height) in sizes {
                resize(width, height)
                try? await Task.sleep(for: .seconds(2))
                for page in group {
                    guard await open(page, model, seed, out: out) else { continue }
                    try? await Task.sleep(for: .seconds(settle))
                    shoot(to: "\(out)/\(page)-\(sizeKey)-mac.png")
                }
            }
        }
        if arg("-board.keys") != "off" { await keyWalk(model, out: out) }
        if arg("-board.keys") != "off" { await pressProbe(model, seed, out: out) }
        log("done")
        exit(0)
    }

    /// Probe only (task 358Op81Y, v4, not on the branch): each first-row control of Projects, Drive, the Wiki and
    /// the project page, at 1100x720, pressed at its top row (y 38.25) and elsewhere in its frame, with what each press
    /// did. press.txt is rewritten after every line, so a press that never returns loses nothing before it.
    @MainActor
    static func pressProbe(_ model: AppModel, _ seed: Seed, out: String) async {
        resize(1100, 720)
        try? await Task.sleep(for: .seconds(2))
        guard let window = mainWindow, let frame = window.contentView?.superview else { log("press: no window"); return }
        var lines: [String] = []
        func note(_ line: String) {
            lines.append(line)
            try? (lines.joined(separator: "\n") + "\n").write(toFile: "\(out)/press.txt", atomically: true, encoding: .utf8)
            log("press: " + line)
        }
        func chain(_ x: CGFloat, _ y: CGFloat) -> String {
            var view = frame.hitTest(NSPoint(x: x, y: window.frame.height - y))
            var names: [String] = []
            while let v = view, names.count < 2 { names.append(String(NSStringFromClass(type(of: v)).prefix(60))); view = v.superview }
            return names.isEmpty ? "nil" : names.joined(separator: " < ")
        }
        func lands(_ name: String, _ x: CGFloat, _ ys: [CGFloat] = [37.5, 38.25]) {
            note("\(name) x \(x): " + ys.map { "y \($0) -> \(chain(x, $0))" }.joined(separator: " | "))
        }
        func pressed(_ name: String, _ x: CGFloat, y: CGFloat = 38.25, shot: String, wait: Double = 2, after: () -> String) async {
            trackedClick(window, x: x, yFromTop: y)
            try? await Task.sleep(for: .seconds(wait))
            shoot(to: "\(out)/press-\(shot).png")
            note("PRESS \(name) at (\(x), \(y)): \(after())  [press-\(shot).png]")
        }
        func responder() -> String { window.firstResponder.map { NSStringFromClass(type(of: $0)) } ?? "nil" }
        func unfocus() { window.makeFirstResponder(nil) }
        // A menu that opens is read and closed by a timer that runs inside the menu's own tracking loop.
        var opened: [String] = []
        let token = NotificationCenter.default.addObserver(forName: NSMenu.didBeginTrackingNotification, object: nil, queue: nil) { n in
            guard let menu = n.object as? NSMenu else { return }
            let items = menu.items.map { $0.isSeparatorItem ? "-" : $0.title }.joined(separator: ", ")
            MainActor.assumeIsolated { opened.append(items) }
            let t = Timer(timeInterval: 0.8, repeats: false) { _ in menu.cancelTrackingWithoutAnimation() }
            RunLoop.main.add(t, forMode: .common); RunLoop.main.add(t, forMode: .eventTracking)
        }
        defer { NotificationCenter.default.removeObserver(token) }
        func menuPress(_ name: String, _ x: CGFloat, _ y: CGFloat) async {
            let before = opened.count
            trackedClick(window, x: x, yFromTop: y)
            try? await Task.sleep(for: .seconds(1.5))
            note("PRESS \(name) at (\(x), \(y)): " + (opened.count > before ? "menu opened: \(opened.last ?? "")" : "no menu opened"))
        }
        // Projects: History, then back to the open projects; New project comes last (it leaves the page).
        model.selectedSection = .projects
        model.selectedProjectID = nil
        try? await Task.sleep(for: .seconds(3))
        shoot(to: "\(out)/press-projects-0.png")
        lands("Projects History", 888); lands("Projects New project", 995)
        await pressed("History, in the strip", 888, y: 37.5, shot: "projects-0b-history-in-strip") { "see the shot: it should still read History" }
        await pressed("History", 888, shot: "projects-1-history") { "the head now reads Open projects (see the shot)" }
        await pressed("Open projects", 900, shot: "projects-2-open") { "the head reads History again (see the shot)" }
        // Drive: the search field's box at its top row, its left end, its bottom-right corner and its middle; the gear;
        // Upload (its open panel is modal: a timer in the panel's loop reads it and stops it); Agents; New folder last
        // (it opens the inspector, which moves the head). The page is put back before each press.
        func driveReset() async {
            unfocus()
            model.drive?.selection = []
            model.drive?.place = .drive
            try? await Task.sleep(for: .seconds(1.5))
        }
        model.selectedSection = .drive
        await driveReset()
        try? await Task.sleep(for: .seconds(2))
        shoot(to: "\(out)/press-drive-0.png")
        for (n, x) in [("search", 550.0), ("New folder", 764.0), ("Upload", 878.0), ("gear", 949.0), ("Agents", 1020.0)] { lands("Drive \(n)", x) }
        for (label, x, y, shot) in [("top row", 550.0, 38.25, "drive-1-search-top"), ("left end", 421.0, 40.0, "drive-1c-search-left"),
                                    ("bottom-right corner", 690.0, 69.5, "drive-1d-search-corner"), ("middle (control)", 550.0, 54.0, "drive-1b-search-middle")] {
            await driveReset()
            let was = responder()
            await pressed("Drive search, \(label)", CGFloat(x), y: CGFloat(y), shot: shot) { "first responder \(was) -> \(responder())" }
        }
        for y in [38.25, 69.5] as [CGFloat] {
            await driveReset()
            await pressed("Drive gear", 949, y: y, shot: "drive-3-gear-\(Int(y))") { "drive place \(model.drive.map { "\($0.place)" } ?? "nil")" }
        }
        await driveReset()
        var panel = "no panel opened"
        let stop = Timer(timeInterval: 1.5, repeats: false) { _ in
            MainActor.assumeIsolated {
                if let w = NSApp.modalWindow { panel = "panel opened: \(NSStringFromClass(type(of: w)))"; NSApp.abortModal() }
            }
        }
        RunLoop.main.add(stop, forMode: .common); RunLoop.main.add(stop, forMode: .modalPanel)
        await pressed("Drive Upload", 878, shot: "drive-5-upload", wait: 3) { panel }
        stop.invalidate()
        await driveReset()
        await pressed("Drive Agents", 1020, shot: "drive-2-agents") { "chat presented \(model.driveChat?.presented ?? false)" }
        model.driveChat?.closeByOwner()
        await driveReset()
        shoot(to: "\(out)/press-drive-4a-before-newfolder.png")
        await pressed("Drive New folder", 764, shot: "drive-4-newfolder", wait: 3) { "first responder \(responder()) (the new folder's name field), rows \(model.drive?.listing?.entries.count ?? 0)" }
        await driveReset()
        // Wiki: the space switcher. Its AppKit pop-up view's frame in window points from the top, then presses swept
        // down from the drawn box's top row (38) to its bottom row (59), on its words and right of them.
        model.selectedSection = .wiki
        try? await Task.sleep(for: .seconds(3))
        shoot(to: "\(out)/press-wiki-0.png")
        lands("Wiki switcher", 300, [37.5, 38.25, 38.75, 39, 39.25, 39.5, 41, 48, 58.5, 59, 59.5, 60])
        if let hit = frame.hitTest(NSPoint(x: 300, y: window.frame.height - 48)) {
            var v: NSView? = hit
            while let view = v, !NSStringFromClass(type(of: view)).contains("PopUp") { v = view.superview }
            if let view = v ?? Optional(hit) {
                let r = view.convert(view.bounds, to: nil)
                note("Wiki switcher view \(NSStringFromClass(type(of: view)).prefix(60)): x \(r.minX)-\(r.maxX), y from top \(window.frame.height - r.maxY)-\(window.frame.height - r.minY)")
            }
        }
        for y in [38.25, 38.75, 39.0, 39.25, 39.5, 41, 48, 58.5, 59.0, 59.5] as [CGFloat] { await menuPress("Wiki switcher", 300, y) }
        for y in [39.25, 48] as [CGFloat] { await menuPress("Wiki switcher right of its words", 450, y) }
        shoot(to: "\(out)/press-wiki-2-after.png")
        // The project page: ← Back.
        if let id = seed.id("project") { model.openProject(id) }
        try? await Task.sleep(for: .seconds(3))
        shoot(to: "\(out)/press-project-0.png")
        lands("Project Back", 325)
        await pressed("Back", 325, shot: "project-1-back") { "selectedProjectID \(model.selectedProjectID ?? "nil")" }
        // Projects again: New project (it leaves for a new session).
        model.selectedSection = .projects
        model.selectedProjectID = nil
        try? await Task.sleep(for: .seconds(3))
        await pressed("New project", 995, shot: "projects-3-new") { "section \(model.selectedSection), projectDraftIntent \(model.projectDraftIntent)" }
        note("done")
    }


    /// The sidebar's keyboard, as a person uses it: a click on the Projects row gives the rail the keyboard, then
    /// ↓ six times and ↑ twice, each press opening the row it lands on. What each step opened goes to keys.txt, and
    /// the window after the last ↓ to keys-1100x720-mac.png.
    ///
    /// Two passes, because the Wiki row opens the wiki chat column, which folds the sidebar away (and the keyboard
    /// with it): from Projects ↓↓ ↑↑, then from Drive ↓ five times through Trash, Storage and the workspaces, ↑ once.
    @MainActor
    static func keyWalk(_ model: AppModel, out: String) async {
        resize(1100, 720)
        model.selectedSection = .projects
        try? await Task.sleep(for: .seconds(2))
        guard let window = mainWindow else { log("keys: no window"); return }
        edgeDump(window, to: "\(out)/edge.txt")
        var steps: [String] = []
        for (row, y, keys) in [("Projects", CGFloat(71), [125, 125, 126, 126]), ("Drive", CGFloat(215), [125, 125, 125, 125, 125, 126])] {
            model.selectedSection = .projects
            try? await Task.sleep(for: .seconds(1))
            click(window, x: 60, yFromTop: y)
            try? await Task.sleep(for: .seconds(1))
            steps.append("click \(row) row: \(where_(model))")
            for (i, key) in keys.enumerated() {
                press(window, keyCode: UInt16(key))
                try? await Task.sleep(for: .milliseconds(900))
                steps.append("\(key == 125 ? "↓" : "↑"): \(where_(model))")
                if row == "Drive", i == 4 { shoot(to: "\(out)/keys-1100x720-mac.png") }
            }
        }
        let text = steps.joined(separator: "\n") + "\n"
        try? text.write(toFile: "\(out)/keys.txt", atomically: true, encoding: .utf8)
        log("keys:\n" + text)
    }

    /// Every view whose frame (in the window) touches x 274…286, the strip where the rail meets the panel, with its
    /// class, frame and whether it is hidden: what draws the line there. And the window's split views' classes.
    @MainActor
    static func edgeDump(_ window: NSWindow, to path: String) {
        guard let root = window.contentView?.superview ?? window.contentView else { return }
        var lines: [String] = []
        func walk(_ view: NSView, _ depth: Int) {
            let frame = view.convert(view.bounds, to: nil)
            if let split = view as? NSSplitView {
                lines.append("split \(NSStringFromClass(object_getClass(split)!)) vertical=\(split.isVertical) style=\(split.dividerStyle.rawValue) thickness=\(split.dividerThickness) frame=\(frame)")
            }
            if frame.minX <= 286, frame.maxX >= 274, frame.width < 600 {
                lines.append(String(repeating: " ", count: depth) + "\(NSStringFromClass(type(of: view))) frame=\(frame) hidden=\(view.isHidden) layer=\(view.layer.map { NSStringFromClass(type(of: $0)) } ?? "-")")
            }
            for sub in view.subviews { walk(sub, depth + 1) }
        }
        walk(root, 0)
        try? (lines.joined(separator: "\n") + "\n").write(toFile: path, atomically: true, encoding: .utf8)
    }

    /// The page open now: the section, and the Drive place or the workspace where there is one.
    @MainActor
    static func where_(_ model: AppModel) -> String {
        switch model.selectedSection {
        case .drive: return "drive/\(model.drive?.place.rawValue ?? "?")"
        case .agents: return "agents/\(model.agents?.agent(model.selectedAgentID ?? "")?.name ?? "?")"
        default: return model.selectedSection.rawValue
        }
    }

    /// A left click at a point of the window's content, given from its top-left corner, sent through the window.
    @MainActor
    static func click(_ window: NSWindow, x: CGFloat, yFromTop: CGFloat) {
        let point = NSPoint(x: x, y: window.frame.height - yFromTop)
        for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
            if let event = NSEvent.mouseEvent(with: type, location: point, modifierFlags: [],
                                              timestamp: ProcessInfo.processInfo.systemUptime,
                                              windowNumber: window.windowNumber, context: nil, eventNumber: 0,
                                              clickCount: 1, pressure: type == .leftMouseDown ? 1 : 0) {
                window.sendEvent(event)
            }
        }
    }

    /// An arrow key (125 ↓, 126 ↑) pressed and let go, sent through the window to whatever has the keyboard.
    @MainActor
    static func press(_ window: NSWindow, keyCode: UInt16) {
        let scalar = keyCode == 125 ? NSDownArrowFunctionKey : NSUpArrowFunctionKey
        let chars = String(Character(UnicodeScalar(UInt32(scalar))!))
        for type in [NSEvent.EventType.keyDown, .keyUp] {
            if let event = NSEvent.keyEvent(with: type, location: .zero, modifierFlags: [.numericPad, .function],
                                            timestamp: ProcessInfo.processInfo.systemUptime,
                                            windowNumber: window.windowNumber, context: nil, characters: chars,
                                            charactersIgnoringModifiers: chars, isARepeat: false, keyCode: keyCode) {
                window.sendEvent(event)
            }
        }
    }

    /// Settings' own pages (../pages.mjs SETTINGS_PAGES): key → the Mac sidebar row's title, from the file run.sh writes.
    static let settingsRows: [String: String] = {
        guard let path = arg("-board.settingsPages"), let data = FileManager.default.contents(atPath: path),
              let rows = try? JSONSerialization.jsonObject(with: data) as? [String: String] else { return [:] }
        return rows
    }()

    /// Opens the page; false when the Mac has no such page (a Settings row it does not list), so nothing is shot.
    @MainActor
    static func open(_ page: String, _ model: AppModel, _ seed: Seed, out: String) async -> Bool {
        log("open \(page)")
        // A workspace drawer the last page opened goes before the next page is opened.
        model.workspaceDrawer = nil
        // A drawer page opens its workspace page afresh, scrolled to the top, as the web's shot loads it anew.
        if page.hasPrefix("settings-workspace-") {
            model.selectedSection = .agents
            try? await Task.sleep(for: .seconds(1))
        }
        if let row = settingsRows[page] {
            // A machine the board's Machines page opened would stay selected under Settings' own rows.
            model.selectedRunnerID = nil
            if model.selectedSection != .settings && model.selectedSection != .runners { model.selectedSection = .settings }
            try? await Task.sleep(for: .seconds(1.5))
            let found = await pressSidebarRow(row, dumpTo: "\(out)/\(page)-no-row-mac.png")
            // The workspace page with a drawer open, as its Edit opens it (task 357xOBtua4T5wbmoYku54).
            if found, let id = seed.id("workspaces.web") {
                // The page's own reads (its Landing section) settle first, as the web's shot waits for them.
                try? await Task.sleep(for: .seconds(2))
                if page == "settings-workspace-env" { model.workspaceDrawer = .environment(id) }
                if page == "settings-workspace-instructions" { model.workspaceDrawer = .instructions(id) }
            }
            return found
        }
        switch page {
        case "shell":
            model.selectedSection = .agents
            model.selectedAgentID = seed.id("workspaces.web") ?? model.agents?.items.first?.id
        case "session":
            if let id = seed.id("sessions.checkout") {
                model.selectedSection = .agents
                model.selectedAgentID = seed.id("workspaces.web")
                model.route(to: .session(id))
            }
        case "projects":
            model.selectedSection = .projects
            model.selectedProjectID = nil
        case "project":
            if let id = seed.id("project") { model.openProject(id) }
        case "tasks":
            model.selectedSection = .tasks
            model.selectedTaskID = nil
            model.tasks?.viewMode = .tasks
        case "tasks-open":
            model.selectedSection = .tasks
            model.tasks?.viewMode = .tasks
            model.selectedTaskID = seed.id("loose.open")
        case "tasks-batches":
            model.selectedSection = .tasks
            model.selectedTaskID = nil
            model.tasks?.viewMode = .batches
        case "wiki": model.selectedSection = .wiki
        case "drive": model.selectedSection = .drive
        case "scheduled": model.selectedSection = .scheduled
        case "following": model.selectedSection = .following
        // The Following cards (../pages.mjs FOLLOWING_CARD_PAGES): the page, then its tab, pressed as a person presses it.
        case "following-active", "following-attention", "following-history":
            model.selectedSection = .following
            try? await Task.sleep(for: .seconds(2))
            await pressFollowingTab(String(page.dropFirst("following-".count)))
        case "settings": model.selectedSection = .settings
        case "machines":
            model.selectedSection = .runners
            model.selectedRunnerID = seed.id("runners.studio")
        default: log("unknown page \(page)"); return false
        }
        return true
    }

    /// Presses a tab of the Following page: Active, Needs attention or Triggered history. The strip is found on the
    /// window's own picture (its muted track, under the page's head, which is one line or two by the window's width);
    /// each tab is pressed inside the span it keeps whatever its count reads.
    @MainActor
    static func pressFollowingTab(_ tab: String) async {
        guard let window = mainWindow else { log("following: no window"); return }
        let x: CGFloat = tab == "attention" ? 450 : tab == "history" ? 600 : 340
        guard let top = followingTabsTop(window) else { log("following: no tab strip on the page"); return }
        trackedClick(window, x: x, yFromTop: top + 17)
        try? await Task.sleep(for: .seconds(1))
        // The picked tab is the white one. A press the button did not take is sent again as a plain click.
        if !followingTabIsOn(window, x: x, top: top) {
            click(window, x: x, yFromTop: top + 17)
            try? await Task.sleep(for: .seconds(1))
        }
        log("following: pressed \(tab) at \(x), \(top + 17); picked: \(followingTabIsOn(window, x: x, top: top))")
    }

    /// The top of the Following page's tab strip, in points from the window's top: the first row, under the title,
    /// where a tab's span is the track's muted grey.
    @MainActor
    static func followingTabsTop(_ window: NSWindow) -> CGFloat? {
        guard let (rep, scale) = windowPixels(window) else { return nil }
        var y: CGFloat = 90
        while y < 260 {
            for x in [CGFloat(340), 450, 600] where isTrack(rep, x: x, y: y, scale: scale) { return y }
            y += 1
        }
        return nil
    }

    @MainActor
    static func followingTabIsOn(_ window: NSWindow, x: CGFloat, top: CGFloat) -> Bool {
        guard let (rep, scale) = windowPixels(window),
              let c = rep.colorAt(x: Int(x * scale), y: Int((top + 5) * scale))?.usingColorSpace(.sRGB) else { return false }
        return c.redComponent > 0.985 && c.greenComponent > 0.985 && c.blueComponent > 0.985
    }

    @MainActor
    static func windowPixels(_ window: NSWindow) -> (NSBitmapImageRep, CGFloat)? {
        guard let image = CGWindowListCreateImage(.null, .optionIncludingWindow, CGWindowID(window.windowNumber),
                                                  [.boundsIgnoreFraming, .bestResolution]) else { return nil }
        return (NSBitmapImageRep(cgImage: image), CGFloat(image.width) / max(window.frame.width, 1))
    }

    /// `--fill-inset` under the tabs: a light grey a touch blue (241, 241, 244), neither the page's white nor ink.
    static func isTrack(_ rep: NSBitmapImageRep, x: CGFloat, y: CGFloat, scale: CGFloat) -> Bool {
        guard let c = rep.colorAt(x: Int(x * scale), y: Int(y * scale))?.usingColorSpace(.sRGB) else { return false }
        return (0.92...0.965).contains(c.redComponent) && (0.92...0.965).contains(c.greenComponent)
            && (0.93...0.975).contains(c.blueComponent)
    }

    /// Opens the Settings page whose sidebar row is titled `title`, as a person would: types the title into "Search
    /// settings" (which leaves that row alone, first under its group's head), clicks the row, and clears the search.
    /// False when the search shows no row (the Mac has no such page); the sidebar's picture then goes to `dumpTo`.
    /// In-process accessibility answers nothing for SwiftUI's rows on a CI Mac (run 46779490674), hence the pixels.
    @MainActor
    static func pressSidebarRow(_ title: String, dumpTo path: String) async -> Bool {
        guard let window = mainWindow else { log("settings: no window"); return false }
        let searchY = CGFloat(Double(arg("-board.searchY") ?? "161") ?? 161)
        let rowY = CGFloat(Double(arg("-board.firstRowY") ?? "229") ?? 229)
        guard await typeInSearch(title, window: window, searchY: searchY) else { return false }
        try? await Task.sleep(for: .seconds(1))
        let found = inked(window, x: 40...240, y: (rowY - 12)...(rowY + 12))
        if found {
            trackedClick(window, x: 90, yFromTop: rowY)
            try? await Task.sleep(for: .seconds(0.8))
            log("settings: clicked \"\(title)\" at y \(rowY)")
        } else {
            shoot(to: path)
            log("settings: no sidebar row \"\(title)\"")
        }
        _ = await typeInSearch("", window: window, searchY: searchY)
        window.makeFirstResponder(nil)
        return found
    }

    /// Puts `text` in the search field: the field (found by its placeholder) is given the keyboard, then its field
    /// editor's text is replaced. A synthesized click on a text field would never return: its mouse-down runs a
    /// tracking loop that waits for a mouse-up from the event queue (run 46783421900 hung there).
    @MainActor
    static func typeInSearch(_ text: String, window: NSWindow, searchY: CGFloat) async -> Bool {
        if !(window.firstResponder is NSTextView) {
            if let field = textField(placeholder: "Search settings", in: window.contentView?.superview ?? window.contentView) {
                window.makeFirstResponder(field)
            } else {
                trackedClick(window, x: 140, yFromTop: searchY)
            }
            try? await Task.sleep(for: .seconds(0.5))
        }
        guard let editor = window.firstResponder as? NSTextView else {
            log("settings: the search field did not take the keyboard (\(String(describing: window.firstResponder)))")
            return false
        }
        editor.selectAll(nil)
        editor.insertText(text, replacementRange: editor.selectedRange())
        return true
    }

    @MainActor
    static func textField(placeholder: String, in view: NSView?) -> NSTextField? {
        guard let view else { return nil }
        if let field = view as? NSTextField, field.isEditable,
           field.placeholderString == placeholder || field.placeholderAttributedString?.string == placeholder {
            return field
        }
        for sub in view.subviews { if let hit = textField(placeholder: placeholder, in: sub) { return hit } }
        return nil
    }

    /// A left click whose mouse-up is queued first, so a control that tracks the mouse after its mouse-down finds it.
    @MainActor
    static func trackedClick(_ window: NSWindow, x: CGFloat, yFromTop: CGFloat) {
        let point = NSPoint(x: x, y: window.frame.height - yFromTop)
        func event(_ type: NSEvent.EventType) -> NSEvent? {
            NSEvent.mouseEvent(with: type, location: point, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                               windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1,
                               pressure: type == .leftMouseDown ? 1 : 0)
        }
        guard let down = event(.leftMouseDown), let up = event(.leftMouseUp) else { return }
        NSApp.postEvent(up, atStart: false)
        window.sendEvent(down)
    }

    /// Whether the window's picture has ink (text or an icon) in this rectangle of points from its top-left.
    @MainActor
    static func inked(_ window: NSWindow, x: ClosedRange<CGFloat>, y: ClosedRange<CGFloat>) -> Bool {
        guard let image = CGWindowListCreateImage(.null, .optionIncludingWindow, CGWindowID(window.windowNumber),
                                                  [.boundsIgnoreFraming, .bestResolution]) else { return false }
        let rep = NSBitmapImageRep(cgImage: image)
        let scale = CGFloat(image.width) / max(window.frame.width, 1)
        var dark = 0
        var py = Int(y.lowerBound * scale)
        while py < min(Int(y.upperBound * scale), rep.pixelsHigh) {
            var px = Int(x.lowerBound * scale)
            while px < min(Int(x.upperBound * scale), rep.pixelsWide) {
                if let c = rep.colorAt(x: px, y: py)?.usingColorSpace(.sRGB),
                   0.2126 * c.redComponent + 0.7152 * c.greenComponent + 0.0722 * c.blueComponent < 0.6 { dark += 1 }
                px += 1
            }
            py += 1
        }
        return dark > 20
    }

    static var mainWindow: NSWindow? {
        NSApp.windows.first { $0.isVisible && $0.styleMask.contains(.titled) && $0.level == .normal }
            ?? NSApp.windows.first { $0.isVisible }
    }

    /// The whole window (title bar and toolbar included) at `width`×`height` points, top-left on the screen.
    @MainActor
    static func resize(_ width: CGFloat, _ height: CGFloat) {
        guard let window = mainWindow else { log("no window to resize"); return }
        // Drawn as the window a person is using: an inactive window greys its sidebar and controls.
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        let screen = window.screen ?? NSScreen.main
        let top = screen?.visibleFrame.maxY ?? height
        window.setFrame(NSRect(x: screen?.visibleFrame.minX ?? 0, y: top - height, width: width, height: height), display: true)
        log("window \(window.frame) on screen \(screen?.frame ?? .zero) scale \(window.backingScaleFactor)")
    }

    @MainActor
    static func shoot(to path: String) {
        if let window = mainWindow, !window.isKeyWindow {
            NSApp.activate(ignoringOtherApps: true)
            window.makeKeyAndOrderFront(nil)
            log("window was not key before \(path)")
        }
        guard let window = mainWindow,
              let image = CGWindowListCreateImage(.null, .optionIncludingWindow, CGWindowID(window.windowNumber),
                                                  [.boundsIgnoreFraming, .bestResolution]) else {
            log("no image for \(path)"); return
        }
        let rep = NSBitmapImageRep(cgImage: image)
        guard let data = rep.representation(using: .png, properties: [:]) else { log("no png for \(path)"); return }
        do {
            try data.write(to: URL(fileURLWithPath: path))
            log("shot \(path): \(image.width)x\(image.height), window \(window.frame.size)")
        } catch {
            log("could not write \(path): \(error)")
        }
    }
}

/// AppKit keeps a titled window inside the screen's visible frame (`constrainFrameRect(_:to:)`);
/// a CI Mac's 1024×768 screen would cut the wide window down. The board asks for exact sizes, so
/// the constraint hands back the rect it was given.
enum WindowUnclamp {
    static func install() {
        let cls: AnyClass = NSWindow.self
        guard let original = class_getInstanceMethod(cls, #selector(NSWindow.constrainFrameRect(_:to:))),
              let replacement = class_getInstanceMethod(cls, #selector(NSWindow.board_constrainFrameRect(_:to:)))
        else { return }
        method_exchangeImplementations(original, replacement)
    }
}

extension NSWindow {
    @objc func board_constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

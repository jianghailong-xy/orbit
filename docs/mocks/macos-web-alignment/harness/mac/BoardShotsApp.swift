import SwiftUI
import AppKit
import ObjectiveC
import OrbitKit
import Vision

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
    @State private var look = Board.look
    @StateObject private var updater = UpdaterModel()
    /// Settings → General's Launch at login reads it, as OrbitApp.swift injects it (main 682c16f240).
    @State private var launchAtLogin = LaunchAtLoginModel()

    init() {
        WindowUnclamp.install()
        // The app's own scroll bars (OrbitApp.swift, main 8296d0849b): the overlay style, as on a Mac with a trackpad.
        // A CI Mac has no trackpad, so without this every list that scrolls kept a 15pt legacy track at its right and
        // laid its rows out 15pt narrower than the app does.
        UserDefaults.standard.set("WhenScrolling", forKey: "AppleShowScrollBars")
        MacOverlayScrollbars.install()
        Board.wipeLocalState()
        _model = State(initialValue: AppModel())
    }

    var body: some Scene {
        WindowGroup {
            BoardRoot()
                .environment(model)
                .environmentObject(updater)
                .environment(launchAtLogin)
                // Light, but for a page marked dark (../pages.mjs `dark`), which the walk switches to.
                .preferredColorScheme(look.dark ? .dark : .light)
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

    /// MenuBarContent judges the main window through this (main 44221a587b's `OrbitApp.isMainWindow`,
    /// which the replaced OrbitApp.swift holds). The harness opens no review windows, so the app's
    /// extra exclusions do not apply here; the base test is the two the menu bar made before that commit.
    static func isMainWindow(_ window: NSWindow) -> Bool {
        window.canBecomeMain && !(window is NSPanel)
    }
}

/// Whether the window is drawn dark: the page being shot is marked `dark` (../pages.mjs FOLLOWING_STATE_PAGES).
@Observable final class BoardLook {
    var dark = false
}

enum Board {
    static let args = ProcessInfo.processInfo.arguments
    static let look = BoardLook()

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
                // A page's own sizes (pages.mjs `sizes`, in the file run.sh writes): the rest take every size.
                let groupHere = group.filter { pageSizes[$0].map { $0.contains(sizeKey) } ?? true }
                guard !groupHere.isEmpty else { continue }
                resize(width, height)
                try? await Task.sleep(for: .seconds(2))
                for page in groupHere {
                    guard await open(page, model, seed, out: out) else { continue }
                    try? await Task.sleep(for: .seconds(settle))
                    shoot(to: "\(out)/\(page)-\(sizeKey)-mac.png")
                }
            }
        }
        if arg("-board.keys") != "off" { await keyWalk(model, out: out) }
        log("done")
        exit(0)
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

    /// The Following pages (../pages.mjs FOLLOWING_CARD_PAGES, FOLLOWING_STATE_PAGES), from the file run.sh writes:
    /// key → the tab pressed, what is pressed in the cards (`more`, `details` or nothing), and whether it is dark.
    struct FollowingPage: Decodable {
        let tab: String
        let press: String
        let dark: Bool
    }

    static let followingPages: [String: FollowingPage] = {
        guard let path = arg("-board.followingPages"), let data = FileManager.default.contents(atPath: path),
              let pages = try? JSONDecoder().decode([String: FollowingPage].self, from: data) else { return [:] }
        return pages
    }()

    /// Pages whose `sizes` in ../pages.mjs name their own sizes, from the file run.sh writes: key → the size keys
    /// the page is shot at. A page it does not list takes every size asked.
    static let pageSizes: [String: [String]] = {
        guard let path = arg("-board.pageSizes"), let data = FileManager.default.contents(atPath: path),
              let sizes = try? JSONSerialization.jsonObject(with: data) as? [String: [String]] else { return [:] }
        return sizes
    }()

    /// Opens the page; false when the Mac has no such page (a Settings row it does not list), so nothing is shot.
    @MainActor
    static func open(_ page: String, _ model: AppModel, _ seed: Seed, out: String) async -> Bool {
        log("open \(page)")
        // Every page is light unless it says otherwise; a dark one is switched once its tab is pressed.
        if look.dark {
            look.dark = false
            NSApp.appearance = NSAppearance(named: .aqua)
            try? await Task.sleep(for: .seconds(1))
        }
        if let following = followingPages[page] {
            await openFollowing(following, model)
            return true
        }
        // A workspace drawer the last page opened goes before the next page is opened.
        model.workspaceDrawer = nil
        // A drawer page opens its workspace page afresh, scrolled to the top, as the web's shot loads it anew; so do
        // the Storage pages, so Trash opened by the last one is left.
        if page.hasPrefix("settings-workspace-") || page.hasPrefix("settings-storage") {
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
            // Trash is a step in from Storage: its Open Trash, found by its words and pressed.
            if found, page == "settings-storage-trash" {
                try? await Task.sleep(for: .seconds(3))
                await pressOpenTrash()
            }
            return found
        }
        // A Settings page pages.mjs gives no Mac row (Feishu): the web's alone, nothing to open or shoot.
        if page.hasPrefix("settings-") {
            log("settings: \(page) has no Mac page")
            return false
        }
        switch page {
        case "shell", "waiting":   // waiting: ../pages.mjs EXTRA_PAGES, seeded with SEED_RUNNER_FULL=1
            model.selectedSection = .agents
            model.selectedAgentID = seed.id("workspaces.web") ?? model.agents?.items.first?.id
        case "session":
            if let id = seed.id("sessions.checkout") {
                model.selectedSection = .agents
                model.selectedAgentID = seed.id("workspaces.web")
                model.route(to: .session(id))
            }
        case "markdown":   // ../pages.mjs EXTRA_PAGES: the docs session, whose last reply is seed.mjs MARKDOWN_SAMPLE
            if let id = seed.id("sessions.docs") {
                model.selectedSection = .agents
                model.selectedAgentID = seed.id("workspaces.docs")
                model.route(to: .session(id))
            }
        case "big-completed":   // ../pages.mjs EXTRA_PAGES, seeded with SEED_BIG_COMPLETED=1: folder "Orbit iOS" in Completed
            guard let ws = seed.id("workspaces.web"), let folder = seed.id("bigCompletedFolder") else { return false }
            model.selectedSection = .agents
            model.selectedAgentID = ws
            model.setSessionListView(.completed, for: ws)
            model.openFolder(SessionFolderAddress(folderID: folder, agentID: ws, view: .completed))
            // The whole account's Completed list is 11,000 rows: give the read time to answer.
            try? await Task.sleep(for: .seconds(20))
            let rows = model.agents?.agentSessions ?? []
            log("big-completed: \(rows.count) completed rows in the workspace, \(rows.filter { $0.folderId == folder }.count) in the folder, error \(model.agents?.errorText ?? "none")")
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
        case "drive", "drive-full": model.selectedSection = .drive
        case "scheduled": model.selectedSection = .scheduled
        case "following": model.selectedSection = .following
        case "settings": model.selectedSection = .settings
        case "machines":
            model.selectedSection = .runners
            model.selectedRunnerID = seed.id("runners.studio")
        // The task panel states (../pages.mjs TASK_PANEL_PAGES, task 358ZIbjt7KJ6egGjeboqt). A task an earlier
        // page left over the page goes before the next one opens.
        case "task-panel-run-card":
            // The live run's conversation with the task open beside it (G): at 1640 pt and wider the web docks the
            // compact run card here; below, and before the fix, the full panel lies over the page.
            guard let taskID = seed.id("taskPanel.running"), let sessionID = seed.id("taskPanel.runs.live") else { return false }
            model.closeTaskOverPage()
            model.selectedTaskID = nil
            model.selectedSection = .agents
            model.selectedAgentID = seed.id("workspaces.web")
            model.route(to: .session(sessionID))
            try? await Task.sleep(for: .seconds(2))
            model.openTaskOverPage(taskID)
        case "task-panel-over":
            // The running task's panel over the Wiki page (H, I), as a link on it opens it (`?task=`).
            guard let taskID = seed.id("taskPanel.running") else { return false }
            model.closeTaskOverPage()
            model.selectedTaskID = nil
            model.selectedSection = .wiki
            try? await Task.sleep(for: .seconds(1))
            model.openTaskOverPage(taskID)
        case "task-panel-project":
            // A task's own address (J): the web redirects to the task's project page with the panel over it.
            guard let taskID = seed.id("taskPanel.running") else { return false }
            model.closeTaskOverPage()
            model.selectedTaskID = nil
            try? await Task.sleep(for: .milliseconds(500))
            model.route(to: .task(taskID))
            // The route lands beside the Tasks list at once; the rehome to the project's page follows the row read.
            try? await Task.sleep(for: .seconds(3))
        case "task-panel-failed":
            // The failed task's panel over the Wiki page (H, I): Retry the task in the top bar, no Now block.
            guard let taskID = seed.id("taskPanel.failed") else { return false }
            model.closeTaskOverPage()
            model.selectedTaskID = nil
            model.selectedSection = .wiki
            try? await Task.sleep(for: .seconds(1))
            model.openTaskOverPage(taskID)
        default: log("unknown page \(page)"); return false
        }
        return true
    }

    /// Settings → Storage's "Open Trash", found on the window's picture and clicked: the only brand-blue ink in the
    /// panel between 300 and 380 pt down, at either size. Not by its words: Vision passes over the link in the 1600
    /// wide window (runs 47321643035, 47332176337, 47341162295).
    @MainActor
    static func pressOpenTrash() async {
        guard let window = mainWindow, let (rep, scale) = windowPixels(window) else { log("storage: no window"); return }
        var ink = CGRect.null
        for y in stride(from: CGFloat(300), to: 380, by: 1) {
            for x in stride(from: CGFloat(300), to: window.frame.width, by: 1) {
                guard let c = rep.colorAt(x: Int(x * scale), y: Int(y * scale))?.usingColorSpace(.sRGB),
                      c.blueComponent > 0.85, c.redComponent < 0.6, c.greenComponent < 0.75 else { continue }
                ink = ink.union(CGRect(x: x, y: y, width: 1, height: 1))
            }
        }
        guard !ink.isNull else { log("storage: no Open Trash on the page"); return }
        trackedClick(window, x: ink.midX, yFromTop: ink.midY)
        try? await Task.sleep(for: .seconds(1))
        log("storage: pressed Open Trash at (\(Int(ink.midX)), \(Int(ink.midY))), ink \(ink)")
    }

    /// A Following page (../pages.mjs FOLLOWING_CARD_PAGES, FOLLOWING_STATE_PAGES): the page, its tab pressed as a person
    /// presses it, then what the page presses in the cards, then dark mode when the page is dark. The tab is found on
    /// the light picture, so a dark page is switched only once its tab is on.
    @MainActor
    static func openFollowing(_ page: FollowingPage, _ model: AppModel) async {
        // A watch an earlier page opened in the detail column goes first, and the page is opened afresh, as the web's
        // shot loads it anew: a card an earlier shot unfolded, or a tab it pressed, would otherwise stay as it was.
        model.selectedWatchID = nil
        model.selectedSection = .projects
        try? await Task.sleep(for: .seconds(1))
        model.selectedSection = .following
        try? await Task.sleep(for: .seconds(2))
        await pressFollowingTab(page.tab)
        if page.press == "more" || page.press == "details" { await pressInCards(page.press) }
        if page.dark {
            look.dark = true
            NSApp.appearance = NSAppearance(named: .darkAqua)
            try? await Task.sleep(for: .seconds(1.5))
            log("following: dark")
        }
    }

    /// `more`: the first card's "+N more"; `details`: every Details on screen, the lowest first. Each is found by its
    /// words on the window's picture (Vision), as ocr.swift reads the Mac's pictures, and clicked at their middle.
    @MainActor
    static func pressInCards(_ what: String) async {
        guard let window = mainWindow else { log("following: no window"); return }
        let pattern = what == "more" ? #"\+ ?\d+ ?more"# : #"(?<![A-Za-z] )\bDetails\b"#
        // One press at a time, the lowest Details left, the window read again after each, until none is left (at most
        // six): a card that unfolds can move the page, and one reading can miss a card (run 48240745584 opened one of
        // two cards, a different one at each size).
        var targets: [CGRect] = []
        while targets.count < (what == "more" ? 1 : 6) {
            let found = textRects(window, matching: pattern)
            guard let rect = what == "more" ? found.first : found.max(by: { $0.midY < $1.midY }) else { break }
            trackedClick(window, x: rect.midX, yFromTop: rect.midY)
            targets.append(rect)
            try? await Task.sleep(for: .seconds(0.8))
        }
        let open = textRects(window, matching: #"Hide details"#).count
        log("following: pressed \(what) at \(targets.map { "(\(Int($0.midX)), \(Int($0.midY)))" }.joined(separator: " ")); \(open) card(s) read Hide details")
    }

    /// The window's words that match `pattern`, each as the rectangle (points from the window's top left) of the
    /// match within its line.
    @MainActor
    static func textRects(_ window: NSWindow, matching pattern: String) -> [CGRect] {
        guard let shot = CGWindowListCreateImage(.null, .optionIncludingWindow, CGWindowID(window.windowNumber),
                                                 [.boundsIgnoreFraming, .bestResolution]),
              let regex = try? NSRegularExpression(pattern: pattern) else { return [] }
        // Read at twice the runner's 1x: Vision misreads the cards' 11 pt words there ("Hido dataile", run 48240745584).
        // The boxes are fractions of the picture, so the points below do not change.
        let image = upscaled(shot, by: 2) ?? shot
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = false
        request.recognitionLanguages = ["en-US"]
        try? VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
        let width = CGFloat(image.width), height = CGFloat(image.height)
        let scale = width / max(window.frame.width, 1)
        var rects: [CGRect] = []
        for line in request.results ?? [] {
            guard let text = line.topCandidates(1).first else { continue }
            let string = text.string
            for match in regex.matches(in: string, range: NSRange(string.startIndex..., in: string)) {
                guard let range = Range(match.range, in: string),
                      let box = try? text.boundingBox(for: range)?.boundingBox else { continue }
                rects.append(CGRect(x: box.minX * width / scale, y: (1 - box.maxY) * height / scale,
                                    width: box.width * width / scale, height: box.height * height / scale))
            }
        }
        return rects
    }

    static func upscaled(_ image: CGImage, by factor: Int) -> CGImage? {
        guard let context = CGContext(data: nil, width: image.width * factor, height: image.height * factor,
                                      bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        context.interpolationQuality = .high
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width * factor, height: image.height * factor))
        return context.makeImage()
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
    /// where two tabs' spans are the track's muted grey (the picked tab is white). One grey pixel is not enough: at
    /// 1100 the head's second line ("background.") has edge pixels of that grey at x 340 (run 48233256689).
    @MainActor
    static func followingTabsTop(_ window: NSWindow) -> CGFloat? {
        guard let (rep, scale) = windowPixels(window) else { return nil }
        var y: CGFloat = 90
        while y < 260 {
            if [CGFloat(340), 450, 600].filter({ isTrack(rep, x: $0, y: y, scale: scale) }).count >= 2 { return y }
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
        // Where the search field is drawn, read from the field itself: the sidebar's top moved 39 pt up when main's
        // sidebar header changed (e142a2cff4), and fixed 161/229 then missed every row (run 48238228449). Since the
        // web's group heads (task 35CVXGwW: 16 over a 32 pt head, then 36 pt rows), a filtered group's first row has
        // its middle 81 pt under the field's middle (200 against 119 at 1100×720); the old 68 reached only its top
        // edge, so "Storage" fell through to the Resources head and stayed on General (run 48694873056).
        let field = textField(placeholder: "Search settings", in: window.contentView?.superview ?? window.contentView)
        let fieldY = field.map { window.frame.height - $0.convert($0.bounds, to: nil).midY } ?? 119
        let searchY = CGFloat(Double(arg("-board.searchY") ?? "") ?? Double(fieldY))
        let rowY = CGFloat(Double(arg("-board.firstRowY") ?? "") ?? Double(fieldY + 81))
        guard await typeInSearch(title, window: window, searchY: searchY) else { return false }
        try? await Task.sleep(for: .seconds(1))
        // Profile is the identity row on top (task 35CVXGwW, after the web's 12fb613cb4): its name sits 42 pt under
        // the field's middle (161 against 119 at 1100×720), above where a group's first row is found.
        let identityY = fieldY + 42
        let at: CGFloat? = inked(window, x: 40...240, y: (rowY - 8)...(rowY + 8)) ? rowY
            : inked(window, x: 40...240, y: (identityY - 8)...(identityY + 8)) ? identityY : nil
        let found = at != nil
        if let at {
            trackedClick(window, x: 90, yFromTop: at)
            try? await Task.sleep(for: .seconds(0.8))
            log("settings: clicked \"\(title)\" at y \(at)")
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

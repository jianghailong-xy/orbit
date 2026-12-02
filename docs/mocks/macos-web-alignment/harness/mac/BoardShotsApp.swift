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

    static let allPages = ["shell", "session", "projects", "project", "tasks", "wiki", "drive", "scheduled",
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

        for (sizeKey, width, height) in sizes {
            resize(width, height)
            try? await Task.sleep(for: .seconds(2))
            for page in pages {
                guard await open(page, model, seed, out: out) else { continue }
                try? await Task.sleep(for: .seconds(settle))
                shoot(to: "\(out)/\(page)-\(sizeKey)-mac.png")
            }
        }
        await keyWalk(model, out: out)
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

    /// Opens the page; false when the Mac has no such page (a Settings row it does not list), so nothing is shot.
    @MainActor
    static func open(_ page: String, _ model: AppModel, _ seed: Seed, out: String) async -> Bool {
        log("open \(page)")
        if let row = settingsRows[page] {
            if model.selectedSection != .settings && model.selectedSection != .runners { model.selectedSection = .settings }
            try? await Task.sleep(for: .seconds(1.5))
            return pressSidebarRow(row, dumpTo: "\(out)/ax-\(page).txt")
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
        case "wiki": model.selectedSection = .wiki
        case "drive": model.selectedSection = .drive
        case "scheduled": model.selectedSection = .scheduled
        case "following": model.selectedSection = .following
        case "settings": model.selectedSection = .settings
        case "machines":
            model.selectedSection = .runners
            model.selectedRunnerID = seed.id("runners.studio")
        default: log("unknown page \(page)"); return false
        }
        return true
    }

    /// Presses the Settings sidebar's row titled `title`, found in the window's accessibility tree within the
    /// sidebar's strip (the first 300 points), as a person's click would. When there is none, every label the tree
    /// holds goes to `dumpTo`, so the log says what the sidebar listed instead.
    @MainActor
    static func pressSidebarRow(_ title: String, dumpTo path: String) -> Bool {
        guard let window = mainWindow, let root = window.contentView else { log("settings: no window"); return false }
        // The accessibility getters, read by selector: SwiftUI's elements answer some and not others.
        func get(_ el: NSObject, _ key: String) -> Any? {
            el.responds(to: NSSelectorFromString(key)) ? el.value(forKey: key) : nil
        }
        func text(_ el: NSObject) -> String {
            let label = get(el, "accessibilityLabel") as? String ?? ""
            return label.isEmpty ? (get(el, "accessibilityTitle") as? String ?? "") : label
        }
        func role(_ el: NSObject) -> String { get(el, "accessibilityRole") as? String ?? "-" }
        func frame(_ el: NSObject) -> NSRect { (get(el, "accessibilityFrame") as? NSValue)?.rectValue ?? .zero }
        var labels: [String] = []
        var found: NSObject?
        func walk(_ el: NSObject, _ depth: Int) {
            guard found == nil, depth < 60 else { return }
            let t = text(el)
            let f = frame(el)
            if !t.isEmpty { labels.append("\(String(repeating: " ", count: min(depth, 30)))\(t) role=\(role(el)) frame=\(f)") }
            if f.width > 0, f.minX - window.frame.minX < 300, t == title || t.hasSuffix(", \(title)") {
                var node: NSObject? = el
                while let n = node, role(n) != NSAccessibility.Role.button.rawValue {
                    node = get(n, "accessibilityParent") as? NSObject
                }
                found = node ?? el
                return
            }
            for child in get(el, "accessibilityChildren") as? [Any] ?? [] {
                if let child = child as? NSObject { walk(child, depth + 1) }
            }
        }
        walk(root, 0)
        guard let row = found else {
            try? (labels.joined(separator: "\n") + "\n").write(toFile: path, atomically: true, encoding: .utf8)
            log("settings: no sidebar row \"\(title)\" (\(labels.count) labels in \(path))")
            return false
        }
        let f = frame(row)
        if (get(row, "accessibilityPerformPress") as? NSNumber)?.boolValue == true {
            log("settings: pressed \"\(title)\" at \(f)")
        } else {
            click(window, x: f.midX - window.frame.minX, yFromTop: window.frame.maxY - f.midY)
            log("settings: clicked \"\(title)\" at \(f)")
        }
        return true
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

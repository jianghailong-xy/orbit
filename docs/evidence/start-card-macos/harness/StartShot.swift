import AppKit
import SwiftUI
import OrbitKit

// StartShot: the Mac app's own window (MainView and everything under it, built from OrbitApp's sources) signed in to a
// real apiserver, with one start sheet opened over a project the way its button opens it, each step saved as a PNG
// drawn by the windows themselves (cacheDisplay: no Screen Recording permission). Adapted from the Documents harness
// (DocShot). Environment: SHOT_SERVER, SHOT_EMAIL, SHOT_PASSWORD, SHOT_OUT, SHOT_MODE (owner | requested),
// SHOT_PROJECT (a project nobody asked to start), SHOT_ASKED_PROJECT (one whose coordinator asked), SHOT_WINDOW (the
// main window's content size, WxH, 1440x900 by default), and the two hooks
// build-shot.sh reads: SHOT_PAGE_SHEET, SHOT_SESSION_START.

/// MenuBarContent names the runner window by this id; StartShot has no such window.
enum OrbitApp { static let runnerWindowID = "runner-manager" }

/// The first value of the two start sheets' state, from the environment (build-shot.sh).
enum ShotHook {
    static let pageSheet = ProcessInfo.processInfo.environment["SHOT_PAGE_SHEET"].flatMap { $0.isEmpty ? nil : $0 }
    static let sessionStart = ProcessInfo.processInfo.environment["SHOT_SESSION_START"].flatMap { $0.isEmpty ? nil : $0 }
}

@main
struct StartShotApp: App {
    @State private var model = AppModel()
    @StateObject private var updater = UpdaterModel()

    var body: some Scene {
        WindowGroup {
            Group {
                if model.signedIn {
                    MainView().sessionSearchSheet(model)
                } else {
                    Color.clear
                }
            }
            .environment(model)
            .environmentObject(updater)
            .frame(minWidth: 820, minHeight: 520)
            .preferredColorScheme(.light)
            .task { await Shooter(model: model).run() }
        }
    }
}

@MainActor
final class Shooter {
    let model: AppModel
    let env = ProcessInfo.processInfo.environment
    var results: [String] = []
    lazy var out = URL(fileURLWithPath: env["SHOT_OUT"]!)
    lazy var mode = env["SHOT_MODE"] ?? "owner"
    lazy var windowSize = env["SHOT_WINDOW"] ?? "1440x900"

    init(model: AppModel) { self.model = model }

    func say(_ line: String) {
        print(line)
        fflush(stdout)
    }

    func check(_ name: String, _ ok: Bool, _ detail: String = "") {
        let line = "\(ok ? "PASS" : "FAIL") [\(mode) \(windowSize)] \(name)\(detail.isEmpty ? "" : " — \(detail)")"
        results.append(line)
        say(line)
    }

    func run() async {
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        do {
            try await steps()
        } catch {
            check("walk finished", false, "\(error)")
        }
        try? (results.joined(separator: "\n") + "\n").write(to: out.appendingPathComponent("results-\(mode)-\(windowSize).txt"),
                                                            atomically: true, encoding: .utf8)
        exit(results.contains { $0.hasPrefix("FAIL") } ? 1 : 0)
    }

    struct Timeout: Error, CustomStringConvertible {
        let what: String
        var description: String { "timed out waiting for \(what)" }
    }

    func until(_ what: String, timeout: Double = 60, _ condition: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() {
            if Date() > deadline { throw Timeout(what: what) }
            try await Task.sleep(nanoseconds: 250_000_000)
        }
    }

    // MARK: the windows and the pictures

    var window: NSWindow? {
        NSApp.windows.first { $0.isVisible && $0.contentView != nil && !$0.className.contains("Popover")
            && $0.sheetParent == nil && $0.frame.width > 600 }
    }

    var sheet: NSWindow? {
        guard let main = window else { return nil }
        return main.attachedSheet ?? NSApp.windows.first { $0.sheetParent === main && $0.isVisible }
    }

    func hideEverything() {
        for w in NSApp.windows { w.alphaValue = 0 }
    }

    func bitmap(of w: NSWindow) -> NSBitmapImageRep? {
        guard let view = w.contentView?.superview ?? w.contentView,
              let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return nil }
        view.cacheDisplay(in: view.bounds, to: rep)
        return rep
    }

    /// The main window with every sheet over it, as one PNG at 2x; and the sheet alone beside it.
    func shot(_ name: String, settle: Double = 2.5) async {
        hideEverything()
        try? await Task.sleep(nanoseconds: UInt64(settle * 1_000_000_000))
        hideEverything()
        guard let main = window, let base = bitmap(of: main) else {
            check("shot \(name)", false, "no window")
            return
        }
        let size = main.frame.size
        guard let canvas = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * 2),
                                            pixelsHigh: Int(size.height * 2), bitsPerSample: 8, samplesPerPixel: 4,
                                            hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                                            bytesPerRow: 0, bitsPerPixel: 0) else { return }
        canvas.size = size
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: canvas)
        NSColor.windowBackgroundColor.setFill()
        NSRect(origin: .zero, size: size).fill()
        base.draw(in: NSRect(origin: .zero, size: size))
        for w in NSApp.windows where w !== main && w.isVisible && w.frame.intersects(main.frame) {
            guard let rep = bitmap(of: w) else { continue }
            NSColor.black.withAlphaComponent(0.18).setFill()
            NSRect(x: w.frame.minX - main.frame.minX - 1, y: w.frame.minY - main.frame.minY - 1,
                   width: w.frame.width + 2, height: w.frame.height + 2).fill()
            rep.draw(in: NSRect(x: w.frame.minX - main.frame.minX, y: w.frame.minY - main.frame.minY,
                                width: w.frame.width, height: w.frame.height))
        }
        NSGraphicsContext.restoreGraphicsState()
        try? canvas.representation(using: .png, properties: [:])?.write(to: out.appendingPathComponent("\(name).png"))
        if let sheet, let rep = bitmap(of: sheet) {
            try? rep.representation(using: .png, properties: [:])?
                .write(to: out.appendingPathComponent("\(name)-sheet-only.png"))
        }
        say("shot \(name).png")
    }

    // MARK: the accessibility tree, read in process

    struct Node { let role: String; let label: String; let frame: NSRect }

    private func ax(_ object: NSObject, _ name: String) -> Any? {
        let selector = NSSelectorFromString(name)
        guard object.responds(to: selector) else { return nil }
        return object.perform(selector)?.takeUnretainedValue()
    }

    /// Every element under a window with its role, its label or title, and its frame on screen.
    func nodes(in w: NSWindow) -> [Node] {
        var found: [Node] = []
        func walk(_ any: Any, depth: Int) {
            guard depth < 60, let object = any as? NSObject else { return }
            let role = (ax(object, "accessibilityRole") as? String) ?? ""
            let label = [ax(object, "accessibilityLabel"), ax(object, "accessibilityTitle")]
                .compactMap { $0 as? String }.first { !$0.isEmpty } ?? ""
            var frame = NSRect.zero
            if object.responds(to: NSSelectorFromString("accessibilityFrame")) {
                frame = (object.value(forKey: "accessibilityFrame") as? NSValue)?.rectValue ?? .zero
            }
            if !role.isEmpty || !label.isEmpty { found.append(Node(role: role, label: label, frame: frame)) }
            for child in (ax(object, "accessibilityChildren") as? [Any]) ?? [] { walk(child, depth: depth + 1) }
        }
        if let view = w.contentView { walk(view, depth: 0) }
        return found
    }

    func describe(_ nodes: [Node]) -> String {
        nodes.map { "\($0.role)\t\($0.label)\t\(Int($0.frame.minX)),\(Int($0.frame.minY)) \(Int($0.frame.width))×\(Int($0.frame.height))" }
            .joined(separator: "\n")
    }

    // MARK: the walk

    func steps() async throws {
        model.instanceField = env["SHOT_SERVER"]!
        model.email = env["SHOT_EMAIL"]!
        model.password = env["SHOT_PASSWORD"]!
        await model.login()
        check("signed in", model.signedIn, model.errorText ?? "")
        guard model.signedIn else { return }
        try await until("the window") { window != nil }
        // The window at its content size, its title bar above: setFrame, which does not pull it inside the screen.
        let wanted = windowSize.split(separator: "x").compactMap { Double($0) }
        if let w = window, wanted.count == 2 {
            w.setFrame(NSRect(x: 0, y: 0, width: wanted[0], height: wanted[1] + w.frame.height - w.contentLayoutRect.height),
                       display: true)
            say("window \(w.frame) content \(w.contentLayoutRect.size) screen \(String(describing: w.screen?.frame))")
        }
        hideEverything()
        await model.agents?.load()
        try await Task.sleep(nanoseconds: 2_000_000_000)

        let title: String
        if mode == "owner" {
            // The project page's own Start…, on a project nobody asked to start.
            title = "M-01-owner-start-sheet-\(windowSize)"
            model.openProject(env["SHOT_PROJECT"]!)
        } else {
            // The coordinator's request, opened from the project's sessions page (Review and start).
            title = "M-02-project-page-requested-review-\(windowSize)"
            for _ in 0..<3 {
                model.openProjectSessions(env["SHOT_ASKED_PROJECT"]!, inColumn: true)
                try await Task.sleep(nanoseconds: 2_000_000_000)
            }
        }
        try await until("the start sheet", timeout: 90) { sheet != nil }
        // The card is drawn once its reads answer: wait for its badge.
        let deadline = Date().addingTimeInterval(90)
        var tree: [Node] = []
        while Date() < deadline {
            if let sheet { tree = nodes(in: sheet) }
            if tree.contains(where: { $0.label.contains(StartProject.provenance) }) { break }
            try await Task.sleep(nanoseconds: 500_000_000)
        }
        try await Task.sleep(nanoseconds: 3_000_000_000)
        guard let sheet else { return check("sheet still up", false) }
        tree = nodes(in: sheet)
        try? describe(tree).write(to: out.appendingPathComponent("\(title)-tree.txt"), atomically: true, encoding: .utf8)
        await shot(title)

        // The size the sheet opens at over this window, and the layout that width takes
        // (docs/design/start-card-system.md, sections 3 and 8): 1320 wide, two columns, over 1440 x 900;
        // 820, one column, over 900 x 800; no taller than 820, nor than the window leaves. And the owner can still resize it.
        if let parent = window?.frame.size,
           let size = StartProject.reviewSheetSize(windowWidth: Double(parent.width), windowHeight: Double(parent.height)) {
            let layout = StartProject.reviewLayout(width: Double(sheet.frame.width))
            check("the sheet opened \(Int(size.width)) wide over its \(Int(parent.width)) x \(Int(parent.height)) window",
                  abs(Double(sheet.frame.width) - size.width) <= 1, "\(sheet.frame.size)")
            let tallest = min(size.height, StartProject.reviewSheetMaxHeight)
            check("the sheet is at most \(Int(tallest)) tall, within its window", Double(sheet.frame.height) <= tallest + 1,
                  "\(sheet.frame.size)")
            check("its layout is \(StartProject.reviewLayout(width: size.width))",
                  layout == StartProject.reviewLayout(width: size.width), "\(layout)")
            check("the sheet is resizable", sheet.styleMask.contains(.resizable), "styleMask \(sheet.styleMask.rawValue)")
        }

        // One header (docs/design/start-card-system.md, section 6): the title once, its badge, one Close, no window
        // toolbar on the sheet; Chat about this only where it can be sent (nowhere over the project page).
        // The tree can come back empty in this process, or with bare groups and no labels (no accessibility client
        // attached, as on the CI Mac): then the pictures are the record and nothing below is asserted.
        guard tree.contains(where: { !$0.label.isEmpty }) else {
            results.append("INFO [\(mode)] accessibility tree empty in process (no labels); the pictures are the record")
            say("sheet \(sheet.frame) title '\(sheet.title)'")
            return
        }
        let titles = tree.filter { $0.label == StartProject.title }
        let badges = tree.filter { $0.label.contains(StartProject.provenance) }
        let closes = tree.filter { $0.label == "Close" }
        let chats = tree.filter { $0.label.hasPrefix("Chat about this") }
        let starts = tree.filter { $0.label.hasPrefix("Start the project") }
        check("the card is drawn (FROM ORBIT)", !badges.isEmpty, "\(badges.count)")
        check("one title", titles.count == 1, "\(titles.count): \(titles.map { "\($0.frame)" })")
        check("one Close", closes.count == 1, "\(closes.count): \(closes.map { "\($0.role) \($0.frame)" })")
        if let close = closes.first, let badge = badges.first {
            check("the Close sits on the header's row", abs(close.frame.midY - badge.frame.midY) < 20,
                  "close \(close.frame), badge \(badge.frame)")
        }
        check("no window toolbar on the sheet", sheet.toolbar == nil || sheet.toolbar?.isVisible == false,
              "toolbar \(String(describing: sheet.toolbar)) visible \(String(describing: sheet.toolbar?.isVisible))")
        check("no Chat about this", chats.isEmpty, "\(chats.count)")
        check("Start the project is there", !starts.isEmpty, "\(starts.count)")
        if mode == "requested" {
            check("the coordinator asked (COORDINATOR head over the quote)",
                  tree.contains { $0.label == StartProject.coordinator }, "")
        }
        say("sheet \(sheet.frame) title '\(sheet.title)'")
    }
}

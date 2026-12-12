import AppKit
import SwiftUI
import OrbitKit

// Shot: the Mac app's own window (MainView and everything under it, built from OrbitApp's sources) signed in to a real
// apiserver seeded with one worktree session (seed.cjs). It opens the session, then its Worktree changes review (the
// sheet before, the window after) on the newest commit and on All changes, then the Main checkout review. Each step is a
// PNG the windows draw themselves (cacheDisplay). Environment: SHOT_SERVER, DOCSHOT_EMAIL, DOCSHOT_PASSWORD,
// SHOT_VARIANT (before|after), SHOT_OUT.

/// MenuBarContent names these; Shot has no runner window.
enum OrbitApp {
    static let runnerWindowID = "runner-manager"
    static func isMainWindow(_ window: NSWindow) -> Bool {
        window.canBecomeMain && !(window is NSPanel)
            && !["runner-manager", "worktree-changes", "main-checkout"]
                .contains { window.identifier?.rawValue.hasPrefix($0) ?? false }
    }
}

@main
struct ShotApp: App {
    @State private var model = AppModel()
    @StateObject private var updater = UpdaterModel()

    var body: some Scene {
        WindowGroup(id: "main") {
            Group {
                if model.signedIn {
                    MainView().sessionSearchSheet(model).wikiCreateHost(model)
                } else {
                    Color.clear
                }
            }
            .environment(model)
            .environmentObject(updater)
            .frame(minWidth: 1100, minHeight: 700)
            .hidesTitlebarSeparator()
            .task { await Shooter(model: model).run() }
        }
        #if AFTER
        WindowGroup("Worktree changes", id: ReviewWindows.worktreeWindowID, for: String.self) { $id in
            if let id { WorktreeChangesWindow(sessionID: id).environment(model) }
        }
        .defaultSize(width: 1440, height: 880)
        WindowGroup(MainCheckoutCopy.label, id: ReviewWindows.mainCheckoutWindowID, for: String.self) { $id in
            if let id { MainCheckoutWindow(workspaceID: id).environment(model) }
        }
        .defaultSize(width: 980, height: 640)
        #endif
    }
}

@MainActor
final class Shooter {
    let model: AppModel
    let env = ProcessInfo.processInfo.environment
    var results: [String] = []
    lazy var out = URL(fileURLWithPath: env["SHOT_OUT"]!)
    lazy var variant = env["SHOT_VARIANT"] ?? "after"

    init(model: AppModel) { self.model = model }

    func say(_ line: String) { print(line); fflush(stdout) }

    func check(_ name: String, _ ok: Bool, _ detail: String = "") {
        let line = "\(ok ? "PASS" : "FAIL") [\(variant)] \(name)\(detail.isEmpty ? "" : " — \(detail)")"
        results.append(line)
        say(line)
    }

    func run() async {
        try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        do { try await steps() } catch { check("walk finished", false, "\(error)") }
        try? (results.joined(separator: "\n") + "\n").write(to: out.appendingPathComponent("results-\(variant).txt"),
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
            try await Task.sleep(nanoseconds: 200_000_000)
        }
    }

    func sleep(_ s: Double) async { try? await Task.sleep(nanoseconds: UInt64(s * 1_000_000_000)) }

    var main: NSWindow? {
        NSApp.windows.first { $0.isVisible && $0.contentView != nil && $0.sheetParent == nil && $0.frame.width > 600
            && OrbitApp.isMainWindow($0) }
    }

    func window(_ prefix: String) -> NSWindow? {
        NSApp.windows.first { $0.isVisible && ($0.identifier?.rawValue.hasPrefix(prefix) ?? false) }
    }

    var sheet: NSWindow? { main?.attachedSheet }

    func tablesIn(_ view: NSView) -> [NSTableView] {
        ((view as? NSTableView).map { [$0] } ?? []) + view.subviews.flatMap { tablesIn($0) }
    }

    func hideEverything() { for w in NSApp.windows { w.alphaValue = 0 } }

    func bitmap(of w: NSWindow) -> NSBitmapImageRep? {
        guard let view = w.contentView?.superview ?? w.contentView,
              let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return nil }
        view.cacheDisplay(in: view.bounds, to: rep)
        return rep
    }

    /// `base` with every other window that overlaps it drawn over it (a sheet, a popover), as one PNG at 2x.
    func shot(_ name: String, of pick: () -> NSWindow?, overlays: Bool = true, settle: Double = 3) async {
        hideEverything()
        await sleep(settle)
        hideEverything()
        guard let base = pick(), let rep = bitmap(of: base) else { check("shot \(name)", false, "no window"); return }
        let size = base.frame.size
        guard let canvas = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * 2), pixelsHigh: Int(size.height * 2),
                                            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else { return }
        canvas.size = size
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: canvas)
        NSColor.windowBackgroundColor.setFill()
        NSRect(origin: .zero, size: size).fill()
        rep.draw(in: NSRect(origin: .zero, size: size))
        if overlays {
            for w in NSApp.windows where w !== base && w.isVisible && w.frame.intersects(base.frame)
                && (w.sheetParent === base || w.level.rawValue > base.level.rawValue) {
                guard let r = bitmap(of: w) else { continue }
                r.draw(in: NSRect(x: w.frame.minX - base.frame.minX, y: w.frame.minY - base.frame.minY,
                                  width: w.frame.width, height: w.frame.height))
            }
        }
        NSGraphicsContext.restoreGraphicsState()
        let file = out.appendingPathComponent("mac-\(variant)-\(name).png")
        try? canvas.representation(using: .png, properties: [:])?.write(to: file)
        say("shot \(file.lastPathComponent)")
    }

    func steps() async throws {
        model.instanceField = env["SHOT_SERVER"]!
        model.email = env["DOCSHOT_EMAIL"]!
        model.password = env["DOCSHOT_PASSWORD"]!
        await model.login()
        check("signed in", model.signedIn, model.errorText ?? "")
        guard model.signedIn else { return }
        try await until("the window") { main != nil }
        main?.setContentSize(NSSize(width: 1280, height: 800))
        hideEverything()
        try await until("the workspace") { model.agents?.items.contains { $0.name == "Orbit" } == true }
        let ws = model.agents!.items.first { $0.name == "Orbit" }!
        model.openAgent(ws.id)
        try await until("the session row") { model.agents?.agentSessions.contains { $0.title == "Fix login redirect" } == true }
        let sid = model.agents!.agentSessions.first { $0.title == "Fix login redirect" }!.id
        model.selectedAgentSessionID = sid
        try await until("the worktree bar's detail") {
            model.consoleRegistry?.existing(sid)?.worktree.detail?.branchCommits?.count == 3
        }
        let console = model.consoleRegistry!.existing(sid)!
        await shot("01-session", of: { main })

        // The review on the newest commit, as a click on the bar opens it.
        NotificationCenter.default.post(name: Notification.Name("shot.diff"), object: false)
        if variant == "after" {
            try await until("the Worktree changes window") { window("worktree-changes") != nil }
            try await until("the diff") { console.worktree.diff.count == 3 }
            check("the session window has no sheet", sheet == nil)
            window("worktree-changes")?.setContentSize(NSSize(width: 1440, height: 860))
            await sleep(2)
            // What each list in the window holds, whatever the picture can draw of a glass sidebar.
            let tables = window("worktree-changes").map { tablesIn($0.contentView?.superview ?? $0.contentView!) } ?? []
            let rows = tables.map { $0.numberOfRows }
            say("lists in the window: \(rows)")
            check("two lists, the changes column holding All changes and three commits", rows.count >= 2 && rows.contains { $0 >= 5 }, "\(rows)")
            await shot("02-review-commit", of: { window("worktree-changes") })
            NotificationCenter.default.post(name: Notification.Name("shot.diff"), object: true)
            check("asking again keeps one window",
                  NSApp.windows.filter { $0.identifier?.rawValue.hasPrefix("worktree-changes") ?? false }.count == 1)
            await shot("03-review-all-changes", of: { window("worktree-changes") })
            console.mainCheckout.openReview(workspaceID: ws.id)
            try await until("the Main checkout window") { window("main-checkout") != nil }
            await shot("04-main-checkout", of: { window("main-checkout") }, settle: 6)
        } else {
            try await until("the review sheet") { sheet != nil }
            try await until("the diff") { console.worktree.diff.count == 3 }
            await shot("02-review-commit", of: { main })
            NotificationCenter.default.post(name: Notification.Name("shot.diff"), object: true)
            try await until("the sheet to close") { sheet == nil }
            try await until("the review sheet again") { sheet != nil }
            await shot("03-review-all-changes", of: { main })
            NotificationCenter.default.post(name: Notification.Name("shot.close"), object: nil)
            try await until("the sheet to close") { sheet == nil }
            await sleep(1)
            console.mainCheckout.openReview(workspaceID: ws.id)
            try await until("the Main checkout sheet") { sheet != nil }
            await shot("04-main-checkout", of: { main }, settle: 6)
        }
    }
}

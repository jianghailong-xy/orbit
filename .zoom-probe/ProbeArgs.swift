import SwiftUI
import AppKit
import OrbitKit

// TEMPORARY evidence probe (never merged): open conversation S1, step the text size with real ⌘= / ⌘+ / ⌘0 / ⌘− presses,
// and save the window after each step. Clicks are real mouse events sent to the window at the element's frame, found
// through the app's own accessibility tree, so the row's own action runs. Arguments: -probe.out <dir> -probe.width <pt>.
enum ProbeArgs {
    static func wipeIfFresh() {
        guard let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
        else { return }
        try? FileManager.default.removeItem(at: support.appendingPathComponent("Orbit"))
        UserDefaults.standard.removeObject(forKey: "orbitTextScale")
    }

    static var out: String { UserDefaults.standard.string(forKey: "probe.out") ?? "/tmp/zoomprobe" }
    static var lines: [String] = []

    static func note(_ line: String) {
        lines.append(line)
        try? (lines.joined(separator: "\n") + "\n").write(toFile: out + "/notes.txt", atomically: true, encoding: .utf8)
    }

    @MainActor
    static func state(_ model: AppModel, _ label: String) {
        note("\(label): section=\(model.selectedSection) taskOverPageID=\(model.taskOverPageID ?? "nil") "
             + "selectedTaskID=\(model.selectedTaskID ?? "nil")")
    }

    @MainActor
    static func land(_ model: AppModel) async {
        try? FileManager.default.createDirectory(atPath: out, withIntermediateDirectories: true)
        if let base = model.baseURL {
            model.user = try? await APIClient(baseURL: base, tokenStore: InMemoryTokenStore()).me()
        }
        await model.agents?.load()
        for _ in 0..<3 {
            try? await Task.sleep(for: .seconds(2))
            model.selectedSection = .agents
            model.selectedAgentID = model.agents?.items.first(where: { $0.id == "a1" })?.id ?? model.agents?.items.first?.id
            model.route(to: .session("S1"))
        }
        guard let window = NSApp.windows.first(where: { $0.isVisible && $0.contentView != nil && $0.frame.width > 400 })
        else { note("FAIL no window"); NSApp.terminate(nil); return }
        let width = UserDefaults.standard.double(forKey: "probe.width")
        var frame = window.frame
        frame.size = NSSize(width: width > 0 ? width : 1460, height: 760)
        window.setFrame(frame, display: true, animate: false)
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        try? await Task.sleep(for: .seconds(5))
        note("landed: factor=\(OrbitTextScale.shared.factor) key=\(window.isKeyWindow) active=\(NSApp.isActive)")
        await capture(window, "01-actual-x1.00")

        // ⌘= three times: Bigger through the menu, ⌘= passed on as ⌘+ by installPlusWithoutShift. 1 → 1.1 → 1.25 → 1.5.
        for _ in 0..<3 { await press(window, "=", [.command], keyCode: 24, expect: nil) }
        note("after cmd= x3: factor=\(OrbitTextScale.shared.factor) (want 1.5)")
        if OrbitTextScale.shared.factor != 1.5 { force(1.5) }
        await capture(window, "02-bigger-x1.50")

        // ⌘⇧= is ⌘+ on a US keyboard: 1.5 → 1.75.
        await press(window, "+", [.command, .shift], keyCode: 24, expect: nil)
        note("after cmd+: factor=\(OrbitTextScale.shared.factor) (want 1.75)")
        if OrbitTextScale.shared.factor != 1.75 { force(1.75) }
        await capture(window, "03-bigger-x1.75")

        note("before cmd0: firstResponder=\(String(describing: window.firstResponder.map { type(of: $0) }))")
        func walkMenu(_ menu: NSMenu, _ path: String) {
            for item in menu.items {
                if item.keyEquivalent == "0" || item.title == "Actual Size" {
                    note("  menu \(path) > \(item.title) key=\(item.keyEquivalent) mods=\(item.keyEquivalentModifierMask.rawValue) enabled=\(item.isEnabled)")
                }
                if let sub = item.submenu { walkMenu(sub, path + " > " + item.title) }
            }
        }
        if let main = NSApp.mainMenu { walkMenu(main, "main") }
        await press(window, "0", [.command], keyCode: 29, expect: nil)
        note("after cmd0: factor=\(OrbitTextScale.shared.factor) (want 1.0)")
        if OrbitTextScale.shared.factor != 1 { force(1) }
        await capture(window, "04-actual-again-x1.00")

        for _ in 0..<2 { await press(window, "-", [.command], keyCode: 27, expect: nil) }
        note("after cmd- x2: factor=\(OrbitTextScale.shared.factor) (want 0.8)")
        if OrbitTextScale.shared.factor != 0.8 { force(0.8) }
        await capture(window, "05-smaller-x0.80")

        force(2, why: "the largest size, set directly")
        await capture(window, "06-largest-x2.00")
        force(1, why: "reset")
        NSApp.terminate(nil)
    }

    /// A real key press, queued as the window server would deliver it, so local monitors and the menu's key
    /// equivalents see it.
    @MainActor
    static func press(_ window: NSWindow, _ key: String, _ flags: NSEvent.ModifierFlags, keyCode: UInt16, expect: Double?) async {
        for type in [NSEvent.EventType.keyDown, .keyUp] {
            if let e = NSEvent.keyEvent(with: type, location: .zero, modifierFlags: flags,
                                        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
                                        context: nil, characters: key, charactersIgnoringModifiers: key,
                                        isARepeat: false, keyCode: keyCode) {
                NSApp.postEvent(e, atStart: false)
            }
        }
        try? await Task.sleep(for: .seconds(1.2))
    }

    /// When a key did not reach the menu here, set the size directly so the layout shots still come out.
    @MainActor
    static func force(_ value: Double, why: String = "key did not reach the menu") {
        note("  (\(why); setting \(value) directly)")
        while OrbitTextScale.shared.factor < value, TextScaleSteps.larger(than: Double(OrbitTextScale.shared.factor)) != nil { OrbitTextScale.shared.enlarge() }
        while OrbitTextScale.shared.factor > value, TextScaleSteps.smaller(than: Double(OrbitTextScale.shared.factor)) != nil { OrbitTextScale.shared.shrink() }
    }

    struct Element { let label: String; let help: String; let frame: NSRect }

    @MainActor
    static func elements(_ window: NSWindow) -> [Element] {
        var found: [Element] = []
        func walk(_ node: Any, depth: Int) {
            guard depth < 60, let obj = node as? NSAccessibilityProtocol else { return }
            let getValue: (() -> Any?)? = obj.accessibilityValue
            let getLabel: (() -> String?)? = obj.accessibilityLabel
            let getTitle: (() -> String?)? = obj.accessibilityTitle
            let getHelp: (() -> String?)? = obj.accessibilityHelp
            let getChildren: (() -> [Any]?)? = obj.accessibilityChildren
            let value: String = (getValue?() ?? nil) as? String ?? ""
            let labelText: String = (getLabel?() ?? nil) ?? ""
            let titleText: String = (getTitle?() ?? nil) ?? ""
            let label: String = labelText + " " + titleText + " " + value
            let help: String = (getHelp?() ?? nil) ?? ""
            if !label.trimmingCharacters(in: CharacterSet.whitespaces).isEmpty || !help.isEmpty {
                found.append(Element(label: label, help: help, frame: obj.accessibilityFrame()))
            }
            let children: [Any] = (getChildren?() ?? nil) ?? []
            for child in children { walk(child, depth: depth + 1) }
        }
        walk(window, depth: 0)
        return found
    }

    @MainActor
    static func find(_ window: NSWindow, _ match: (Element) -> Bool) -> Element? {
        elements(window).filter(match).filter { $0.frame.width > 0 }.min { $0.frame.minY < $1.frame.minY }
    }

    @MainActor
    static func dump(_ window: NSWindow) -> String {
        elements(window).filter { !$0.help.isEmpty }.map { "[\($0.label.prefix(60)) | \($0.help)]" }.joined(separator: " ")
    }

    @MainActor
    static func click(_ window: NSWindow, top: CGFloat, _ what: String) {
        let point = NSPoint(x: 900, y: window.frame.height - top)
        note("click \(what) at window \(Int(point.x)),\(Int(point.y))")
        for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
            if let event = NSEvent.mouseEvent(with: type, location: point, modifierFlags: [],
                                              timestamp: ProcessInfo.processInfo.systemUptime,
                                              windowNumber: window.windowNumber, context: nil, eventNumber: 0,
                                              clickCount: 1, pressure: type == .leftMouseDown ? 1 : 0) {
                window.sendEvent(event)
            }
        }
    }

    /// Both the app's own render and the window server's copy (a separately hosted column can draw blank in the first).
    @MainActor
    static func capture(_ window: NSWindow, _ name: String) async {
        try? await Task.sleep(for: .seconds(1))
        let shot = Process()
        shot.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        shot.arguments = ["-o", "-x", "-l", "\(window.windowNumber)", "\(out)/\(name)-window.png"]
        try? shot.run()
        shot.waitUntilExit()
        guard let view = window.contentView?.superview ?? window.contentView,
              let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { return }
        view.cacheDisplay(in: view.bounds, to: rep)
        try? rep.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: "\(out)/\(name).png"))
        note("shot \(name)")
    }
}

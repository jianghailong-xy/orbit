import AppKit
import SwiftUI
import Vision

// T10: the Mac console is screen-locked, so XCUITest cannot activate the app and screencapture has no
// display. This driver runs inside the probe app: it makes the window tall, draws each window's own
// bitmap (cacheDisplay), dumps the in-process accessibility tree as the visible text, and presses
// buttons through accessibility (accessibilityPerformPress), step by step from `-probe.steps`.
@MainActor
enum MacDriver {
    static var shotsDir: String? { UserDefaults.standard.string(forKey: "probe.shots") }
    static var expects: [String] = []
    static var look: String { ProcessInfo.processInfo.arguments.contains("-probe.dark") ? "dark" : "light" }

    static func run() async {
        guard let steps = UserDefaults.standard.string(forKey: "probe.steps"), shotsDir != nil else { return }
        try? await Task.sleep(for: .seconds(0.5))
        try? await Task.sleep(for: .seconds(1.5))
        for step in steps.split(separator: "|").map(String.init) {
            let parts = step.split(separator: ":", maxSplits: 1).map(String.init)
            let verb = parts[0], arg = parts.count > 1 ? parts[1] : ""
            switch verb {
            case "wait": try? await Task.sleep(for: .seconds(Double(arg) ?? 1))
            case "find":
                var found = false
                for _ in 0..<40 {
                    if allTexts().contains(where: { $0.contains(arg) }) { found = true; break }
                    try? await Task.sleep(for: .milliseconds(500))
                }
                ProbeLog.line("MAC \(look) find \(arg.debugDescription): \(found ? "FOUND" : "MISSING")")
            case "seen":
                ProbeLog.line("MAC \(look) seen \(arg.debugDescription): \(allTexts().contains(where: { $0.contains(arg) }) ? "FOUND" : "absent")")
            case "press":
                var pressed = false
                for _ in 0..<20 {
                    if let el = findButton(arg) {
                        pressed = el.accessibilityPerformPress?() ?? false; break
                    }
                    try? await Task.sleep(for: .milliseconds(500))
                }
                ProbeLog.line("MAC \(look) press \(arg.debugDescription): \(pressed)")
            case "expect": expects.append(arg)
            case "tall": tallWindow()
            case "shot": shot(arg)
            default: break
            }
        }
        ProbeLog.line("MAC \(look) steps done")
        try? await Task.sleep(for: .seconds(1))
        exit(0)
    }

    static func tallWindow() {
        guard let window = NSApp.windows.first(where: { $0.isVisible && $0.sheetParent == nil }) ?? NSApp.windows.first
        else { ProbeLog.line("MAC no window"); return }
        let height = CGFloat(UserDefaults.standard.double(forKey: "probe.height").nonZero ?? 1900)
        window.styleMask.remove(.titled)
        window.setFrame(NSRect(x: 0, y: 0, width: 1200, height: height), display: true)
        ProbeLog.line("MAC window \(window.frame) windows=\(NSApp.windows.count)")
    }

    // MARK: accessibility, in process

    static func walk(_ element: Any, depth: Int = 0, into out: inout [(role: String, label: String, value: String, el: NSObject)]) {
        guard depth < 80, let obj = element as? NSObject else { return }
        let any = obj as AnyObject
        let role = any.accessibilityRole?()?.rawValue ?? ""
        let label = (any.accessibilityLabel?() ?? nil) ?? ""
        let value = (any.accessibilityValue?() ?? nil).map { "\($0)" } ?? ""
        let title = (any.accessibilityTitle?() ?? nil) ?? ""
        out.append((role, label.isEmpty ? title : label, value, obj))
        let children = (any.accessibilityChildren?() ?? nil) ?? []
        for child in children { walk(child, depth: depth + 1, into: &out) }
    }

    static func tree() -> [(role: String, label: String, value: String, el: NSObject)] {
        var out: [(role: String, label: String, value: String, el: NSObject)] = []
        for window in NSApp.windows where window.isVisible { walk(window, into: &out) }
        return out
    }

    static func allTexts() -> [String] { tree().flatMap { [$0.label, $0.value] }.filter { !$0.isEmpty } }

    static func findButton(_ words: String) -> AnyObject? {
        tree().first { ($0.role == "AXButton" || $0.role == "AXLink") && $0.label.hasPrefix(words) }?.el
    }

    static func shot(_ name: String) {
        guard let dir = shotsDir else { return }
        let base = "mac-\(name)-\(look)"
        var n = 0
        for window in NSApp.windows where window.isVisible {
            guard let view = window.contentView?.superview ?? window.contentView else { continue }
            let suffix = window.sheetParent != nil ? "-sheet" : (n == 0 ? "" : "-w\(n)")
            n += 1
            guard let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) else { continue }
            view.cacheDisplay(in: view.bounds, to: rep)
            if let png = rep.representation(using: .png, properties: [:]) {
                try? png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(base)\(suffix).png"))
            }
        }
        var ocr: [String] = []
        if let window = NSApp.windows.first(where: { $0.isVisible && $0.sheetParent == nil }),
           let view = window.contentView?.superview ?? window.contentView,
           let rep = view.bitmapImageRepForCachingDisplay(in: view.bounds) {
            view.cacheDisplay(in: view.bounds, to: rep)
            if let cg = rep.cgImage {
                let request = VNRecognizeTextRequest()
                request.recognitionLevel = .accurate
                request.usesLanguageCorrection = false
                try? VNImageRequestHandler(cgImage: cg).perform([request])
                ocr = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
            }
        }
        try? ocr.joined(separator: "\n").write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(base).ocr.txt"), atomically: true, encoding: .utf8)
        let flat = ocr.joined(separator: " ").replacingOccurrences(of: "  ", with: " ")
        for e in expects {
            ProbeLog.line("MAC \(look) \(base) OCR \(flat.contains(e) ? "FOUND" : "MISSING") \(e.debugDescription)")
        }
        let exactAutomatic = ocr.filter { $0.trimmingCharacters(in: .whitespaces) == "Automatic" }
        ProbeLog.line("MAC \(look) \(base) OCR lines exactly \"Automatic\": \(exactAutomatic.count); lines containing it: \(ocr.filter { $0.contains("Automatic") })")
        expects = []
        let text = tree().filter { !$0.label.isEmpty || !$0.value.isEmpty }
            .map { "\($0.role) label=\($0.label.debugDescription) value=\($0.value.debugDescription)" }
            .joined(separator: "\n")
        try? text.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(base).txt"), atomically: true, encoding: .utf8)
        let automatic = tree().filter { $0.label == "Automatic" }
        ProbeLog.line("MAC \(look) shot \(base): \(n) window(s); elements labelled exactly \"Automatic\": \(automatic.map { "\($0.role) value=\($0.value)" })")
    }
}

private extension Double { var nonZero: Double? { self == 0 ? nil : self } }

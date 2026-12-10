// Clicks a point of the given process's main window from outside it ((x, yFromTop) in window points; x < 0: no
// click), then reports which of the given accessibility identifiers the app's window holds.
// Usage: swift click.swift <pid> <x> <yFromTop> [identifier...]
import AppKit
import ApplicationServices
let a = CommandLine.arguments
let pid = Int32(a[1])!, x = Double(a[2])!, y = Double(a[3])!, wanted = Array(a.dropFirst(4))
print("CGPreflightPostEventAccess:", CGPreflightPostEventAccess(), "AXIsProcessTrusted:", AXIsProcessTrusted())
let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
let mine = list.filter { ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }
for w in mine { print("window", w[kCGWindowNumber as String] ?? "?", w[kCGWindowBounds as String] ?? "?") }
guard let w = mine.max(by: { l, r in
    let rl = l[kCGWindowBounds as String] as! [String: Double], rr = r[kCGWindowBounds as String] as! [String: Double]
    return rl["Width"]! * rl["Height"]! < rr["Width"]! * rr["Height"]! }) else { print("no window for pid \(pid)"); exit(2) }
let b = w[kCGWindowBounds as String] as! [String: Double]
print("WINDOW_ID", w[kCGWindowNumber as String] as! Int)
if x >= 0 {
    NSRunningApplication(processIdentifier: pid)?.activate()
    usleep(500_000)
    let p = CGPoint(x: b["X"]! + x, y: b["Y"]! + y)
    for t in [CGEventType.leftMouseDown, .leftMouseUp] {
        CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
        usleep(80_000)
    }
    print("clicked", p)
}
// Which identifiers the app's accessibility tree has (depth-first, bounded).
var found = Set<String>()
var visited = 0
func walk(_ e: AXUIElement, _ depth: Int) {
    visited += 1
    if depth > 40 || visited > 20000 { return }
    var v: CFTypeRef?
    if AXUIElementCopyAttributeValue(e, kAXIdentifierAttribute as CFString, &v) == .success, let id = v as? String,
       wanted.contains(id) { found.insert(id) }
    var kids: CFTypeRef?
    if AXUIElementCopyAttributeValue(e, kAXChildrenAttribute as CFString, &kids) == .success, let arr = kids as? [AXUIElement] {
        for k in arr { walk(k, depth + 1) }
    }
}
walk(AXUIElementCreateApplication(pid), 0)
print("AX visited \(visited); identifiers found: \(found.sorted())")

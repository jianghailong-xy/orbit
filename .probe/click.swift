// Clicks a point of the given process's main window, from outside it: (x, yFromTop) in window points.
// Also writes the window's picture. Usage: swift click.swift <pid> <x> <yFromTop> <out.png>
import AppKit
import CoreGraphics
let a = CommandLine.arguments
let pid = Int32(a[1])!, x = Double(a[2])!, y = Double(a[3])!, out = a[4]
print("CGPreflightPostEventAccess:", CGPreflightPostEventAccess(), "CGPreflightScreenCaptureAccess:", CGPreflightScreenCaptureAccess())
let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
let mine = list.filter { ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }
guard let w = mine.max(by: { a, b in
    let ra = a[kCGWindowBounds as String] as! [String: Double], rb = b[kCGWindowBounds as String] as! [String: Double]
    return ra["Width"]! * ra["Height"]! < rb["Width"]! * rb["Height"]! }) else { print("no window for pid \(pid)"); exit(2) }
let b = w[kCGWindowBounds as String] as! [String: Double]
let wid = w[kCGWindowNumber as String] as! CGWindowID
print("window", wid, b)
if x >= 0 {
    let p = CGPoint(x: b["X"]! + x, y: b["Y"]! + y)
    for t in [CGEventType.leftMouseDown, .leftMouseUp] {
        CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: p, mouseButton: .left)?.post(tap: .cghidEventTap)
        usleep(80_000)
    }
    print("clicked", p)
}
if let img = CGWindowListCreateImage(.null, .optionIncludingWindow, wid, [.boundsIgnoreFraming]) {
    let rep = NSBitmapImageRep(cgImage: img)
    try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
    print("wrote", out, img.width, img.height)
} else { print("no window image") }

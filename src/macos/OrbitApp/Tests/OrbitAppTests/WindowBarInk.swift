#if os(macOS)
import AppKit
import SwiftUI
import XCTest
@testable import OrbitApp

// Finding a head's text by its ink in a window picture, either on the grey bar or inside a white panel.
// With no accessibility client attached, SwiftUI may expose no accessibility children, so the same text drawn alone
// in the same font, colours and appearance supplies a reference frame for the picture search.

/// A picture of a view, read in points (top-down) at its own pixel scale.
struct WindowBarPicture {
    typealias RGB = (CGFloat, CGFloat, CGFloat)

    let rep: NSBitmapImageRep
    let scale: CGFloat

    init(_ rep: NSBitmapImageRep, pointWidth: CGFloat) {
        self.rep = rep
        scale = CGFloat(rep.pixelsWide) / pointWidth
    }

    /// The colour of pixel (`x`, `y`), top-down.
    func rgb(_ x: Int, _ y: Int) -> RGB {
        guard let c = rep.colorAt(x: x, y: y)?.usingColorSpace(.deviceRGB) else { return (0, 0, 0) }
        return (c.redComponent, c.greenComponent, c.blueComponent)
    }

    /// The colour at point (`x`, `y`), top-down.
    func rgb(at x: CGFloat, _ y: CGFloat) -> RGB {
        rgb(min(rep.pixelsWide - 1, max(0, Int(x * scale))), min(rep.pixelsHigh - 1, max(0, Int(y * scale))))
    }

    static func contrast(_ a: RGB, _ b: RGB) -> CGFloat {
        max(abs(a.0 - b.0), abs(a.1 - b.1), abs(a.2 - b.2))
    }

    /// Whether a pixel counts as ink: far enough from `background`, and not the machine's green dot.
    private func isInk(_ c: RGB, background: RGB, threshold: CGFloat) -> Bool {
        if c.1 - max(c.0, c.2) > 0.1 { return false }   // the green dot beside the workspace's name
        return Self.contrast(c, background) > threshold
    }

    /// Groups of columns holding text-coloured ink (contrast to `background` over `threshold`, not the machine's green
    /// dot) in the rows `top..<bottom` (points, top-down), split where `gap` points pass without ink, as point rects.
    func inkRuns(top: CGFloat, bottom: CGFloat, background: RGB, threshold: CGFloat = 0.55,
                 gap gapPoints: CGFloat = 12, xRange: ClosedRange<CGFloat>? = nil) -> [CGRect] {
        let y0 = max(0, Int(top * scale)), y1 = min(rep.pixelsHigh, Int(bottom * scale))
        let x0 = max(0, Int((xRange?.lowerBound ?? 0) * scale))
        let x1 = min(rep.pixelsWide, Int((xRange?.upperBound ?? CGFloat(rep.pixelsWide) / scale) * scale))
        var runs: [CGRect] = []
        var current: (minX: Int, maxX: Int, minY: Int, maxY: Int)?
        var lastInk = Int.min
        let gap = Int(gapPoints * scale)
        func close() {
            if let c = current {
                runs.append(CGRect(x: CGFloat(c.minX) / scale, y: CGFloat(c.minY) / scale,
                                   width: CGFloat(c.maxX - c.minX + 1) / scale,
                                   height: CGFloat(c.maxY - c.minY + 1) / scale))
            }
            current = nil
        }
        guard y0 < y1, x0 < x1 else { return [] }
        for x in x0..<x1 {
            var colMin = Int.max, colMax = Int.min
            for y in y0..<y1 where isInk(rgb(x, y), background: background, threshold: threshold) {
                colMin = min(colMin, y); colMax = max(colMax, y)
            }
            guard colMin <= colMax else { continue }
            if current != nil, x - lastInk > gap { close() }
            if var c = current {
                c.maxX = x; c.minY = min(c.minY, colMin); c.maxY = max(c.maxY, colMax)
                current = c
            } else {
                current = (x, x, colMin, colMax)
            }
            lastInk = x
        }
        close()
        return runs
    }

    /// Splits the region into horizontal text lines before grouping columns. A panel has aligned title, subtitle,
    /// search and row text; one vertical ink run across all of them cannot match an individual title reference.
    func inkLineRuns(top: CGFloat, bottom: CGFloat, background: RGB, threshold: CGFloat = 0.55,
                     gap gapPoints: CGFloat = 12, xRange: ClosedRange<CGFloat>? = nil) -> [CGRect] {
        let y0 = max(0, Int(top * scale)), y1 = min(rep.pixelsHigh, Int(bottom * scale))
        let x0 = max(0, Int((xRange?.lowerBound ?? 0) * scale))
        let x1 = min(rep.pixelsWide, Int((xRange?.upperBound ?? CGFloat(rep.pixelsWide) / scale) * scale))
        guard y0 < y1, x0 < x1 else { return [] }
        let blankGap = max(1, Int(scale))
        var lines: [ClosedRange<Int>] = []
        var start: Int?
        var lastInk = Int.min
        func closeLine() {
            if let start {
                lines.append(start...lastInk)
            }
            start = nil
        }
        for y in y0..<y1 {
            let hasInk = (x0..<x1).contains { isInk(rgb($0, y), background: background, threshold: threshold) }
            if hasInk {
                if start == nil { start = y }
                lastInk = y
            } else if start != nil, y - lastInk > blankGap {
                closeLine()
            }
        }
        closeLine()
        return lines.flatMap { line in
            inkRuns(top: CGFloat(line.lowerBound) / scale, bottom: CGFloat(line.upperBound + 1) / scale,
                    background: background, threshold: threshold, gap: gapPoints, xRange: xRange)
        }
    }

    /// The ink's bounds in the point rect `minX..<maxX` × `top..<bottom`, or nil with none there. With
    /// `contiguousFrom`, rows from that point down count only while every row before them held ink (one line of text
    /// followed down, not what stands under it).
    func inkBounds(minX: CGFloat, maxX: CGFloat, top: CGFloat, bottom: CGFloat, background: RGB,
                   threshold: CGFloat = 0.55, contiguousFrom: CGFloat? = nil) -> CGRect? {
        let x0 = max(0, Int((minX * scale).rounded(.down))), x1 = min(rep.pixelsWide, Int((maxX * scale).rounded(.up)))
        let y0 = max(0, Int(top * scale))
        var y1 = min(rep.pixelsHigh, Int(bottom * scale))
        guard x0 < x1, y0 < y1 else { return nil }
        if let from = contiguousFrom {
            var y = max(y0, Int(from * scale))
            while y < y1, (x0..<x1).contains(where: { isInk(rgb($0, y), background: background, threshold: threshold) }) {
                y += 1
            }
            y1 = y
        }
        var box: (minX: Int, maxX: Int, minY: Int, maxY: Int)?
        for x in x0..<x1 {
            for y in y0..<y1 where isInk(rgb(x, y), background: background, threshold: threshold) {
                if var b = box {
                    b.minX = min(b.minX, x); b.maxX = max(b.maxX, x); b.minY = min(b.minY, y); b.maxY = max(b.maxY, y)
                    box = b
                } else {
                    box = (x, x, y, y)
                }
            }
        }
        return box.map {
            CGRect(x: CGFloat($0.minX) / scale, y: CGFloat($0.minY) / scale,
                   width: CGFloat($0.maxX - $0.minX + 1) / scale, height: CGFloat($0.maxY - $0.minY + 1) / scale)
        }
    }
}

/// Where an icon sits beside a head's text in the same ink run (`All tasks ▾`, `← Back`).
enum WindowBarIcon {
    case none, leading, trailing
}

/// A head drawn alone on the bar's canvas: its frame size and where its ink sits in it.
struct WindowBarReference {
    let size: CGSize
    let ink: CGRect
}

/// `content` drawn alone on the canvas in `dark` or light, as a picture.
@MainActor
func windowBarRender(_ content: some View, dark: Bool, margin: CGFloat = 10) throws -> (WindowBarPicture, CGSize) {
    let host = NSHostingView(rootView: content
        .fixedSize()
        .padding(margin)
        // The canvas fills the whole picture: a transparent edge pixel would read as black, which is ink in light mode.
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(OrbitTokens.Palette.canvas))
    let size = host.fittingSize
    host.frame = NSRect(origin: .zero, size: size)
    let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
    window.contentView = host
    host.layoutSubtreeIfNeeded()
    let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
    host.cacheDisplay(in: host.bounds, to: rep)
    return (WindowBarPicture(rep, pointWidth: size.width), size)
}

/// `content` (a head's text, or a whole composite head such as a crumb) alone on the bar's canvas.
@MainActor
func windowBarReference(_ content: some View, dark: Bool, threshold: CGFloat = 0.55,
                        gap: CGFloat = 12) throws -> WindowBarReference {
    let margin: CGFloat = 10
    let (picture, size) = try windowBarRender(content, dark: dark, margin: margin)
    let ink = try XCTUnwrap(picture.inkRuns(top: 0, bottom: size.height, background: picture.rgb(0, 0),
                                            threshold: threshold, gap: gap).first,
                            "no ink drawing the reference")
    return WindowBarReference(size: CGSize(width: size.width - 2 * margin, height: size.height - 2 * margin),
                              ink: ink.offsetBy(dx: -margin, dy: -margin))
}

/// `text` in `font` and `color`, alone on the bar's canvas.
@MainActor
func windowBarReference(_ text: String, font: Font = .orbitHeader, color: Color = OrbitTokens.Palette.text1,
                        dark: Bool, threshold: CGFloat = 0.55) throws -> WindowBarReference {
    try windowBarReference(Text(text).font(font).foregroundStyle(color).lineLimit(1), dark: dark, threshold: threshold)
}

/// A head found on the bar: its text's window frame (top-down points) and the ink run it was found in.
struct WindowBarHead {
    let frame: CGRect
    let run: CGRect
}

/// The window frame of the head drawn as `ref` on the bar (rows `top..<bottom`, points top-down), found by its ink in
/// `picture`. An `icon` beside the text may widen its ink run by up to `iconRoom`: the text is placed by the run's
/// other end, and its height read from its own columns. Of several matches the rightmost is taken when `rightmost`.
func windowBarHead(_ ref: WindowBarReference, in picture: WindowBarPicture, windowWidth: CGFloat,
                   icon: WindowBarIcon = .none, iconRoom: CGFloat = 0, threshold: CGFloat = 0.55, gap: CGFloat = 12,
                   top: CGFloat = 8, bottom: CGFloat = MacChromeLayout.panelTop,
                   background: WindowBarPicture.RGB? = nil, xRange: ClosedRange<CGFloat>? = nil,
                   rightmost: Bool = false) -> WindowBarHead? {
    let bar = background ?? picture.rgb(Int(windowWidth / 2 * picture.scale), Int(10 * picture.scale))
    let runs = picture.inkLineRuns(top: top, bottom: bottom, background: bar, threshold: threshold, gap: gap,
                                   xRange: xRange)
    var found: [(head: WindowBarHead, miss: CGFloat)] = []
    for run in runs {
        let extra = run.width - ref.ink.width
        guard extra > -3, extra < (icon == .none ? 3 : iconRoom + 3) else { continue }
        // The text's own columns: the whole run, or its end away from the icon.
        var text = run
        if icon != .none && extra >= 3 {
            let x0 = icon == .trailing ? run.minX : run.maxX - ref.ink.width - 0.5
            let x1 = icon == .trailing ? run.minX + ref.ink.width + 0.5 : run.maxX
            // Only the run's own line: other lines of text can stand above or below it in the searched rows.
            guard let bounds = picture.inkBounds(minX: x0, maxX: x1, top: run.minY, bottom: run.maxY, background: bar,
                                                 threshold: threshold) else { continue }
            text = bounds
        }
        // Ink cut off at the bar's lower edge (a head that hangs below the bar) is followed down while it lasts, so the
        // head is measured where it really is rather than missed.
        if text.maxY >= bottom - 1, let down = picture.inkBounds(minX: text.minX, maxX: text.maxX, top: top,
                                                                 bottom: bottom + 40, background: bar,
                                                                 threshold: threshold, contiguousFrom: bottom) {
            text = down
        }
        guard abs(text.height - ref.ink.height) < 3 else { continue }
        let minX = icon == .leading ? text.maxX - ref.ink.maxX : text.minX - ref.ink.minX
        let minY = ((text.minY - ref.ink.minY) + (text.maxY - ref.ink.maxY)) / 2
        let frame = CGRect(x: minX, y: minY, width: ref.size.width, height: ref.size.height)
        found.append((WindowBarHead(frame: frame, run: run), abs(text.width - ref.ink.width) + abs(text.height - ref.ink.height)))
    }
    if rightmost { return found.filter { $0.miss < 3 }.max { $0.head.frame.minX < $1.head.frame.minX }?.head }
    return found.min { $0.miss < $1.miss }?.head
}

/// The window's picture with the real traffic lights in it: `cacheDisplay` of the frame view leaves the titlebar's
/// buttons out, so each button draws itself and is laid over the picture at its own frame. Done after the heads are
/// found, so the lights never count as a head's ink.
@MainActor
func windowBarDrawLights(of window: NSWindow, into rep: NSBitmapImageRep) {
    guard let context = NSGraphicsContext(bitmapImageRep: rep) else { return }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = context
    defer { NSGraphicsContext.restoreGraphicsState() }
    for type in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
        guard let button = window.standardWindowButton(type), !button.isHidden, button.window != nil,
              let buttonRep = button.bitmapImageRepForCachingDisplay(in: button.bounds) else { continue }
        button.cacheDisplay(in: button.bounds, to: buttonRep)
        let image = NSImage(size: button.bounds.size)
        image.addRepresentation(buttonRep)
        // The frame view's picture is in its own bottom-up points, as the window's coordinates are.
        image.draw(in: button.convert(button.bounds, to: nil), from: .zero, operation: .sourceOver, fraction: 1)
    }
}

/// The traffic lights' window top-down frames.
@MainActor
func windowBarLights(in window: NSWindow) -> [CGRect] {
    [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton].compactMap { type in
        guard let button = window.standardWindowButton(type), !button.isHidden, button.window != nil else { return nil }
        let r = button.convert(button.bounds, to: nil)   // window coordinates, bottom-up
        return CGRect(x: r.minX, y: window.frame.height - r.maxY, width: r.width, height: r.height)
    }
}
#endif

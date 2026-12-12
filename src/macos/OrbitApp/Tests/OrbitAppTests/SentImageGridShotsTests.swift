import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Renders the real `UserBubbleView` with seeded multi-image attachments (1, 2, 3, 4, and 5 images)
/// in light and dark appearance at phone width so reviewers can inspect the trailing-aligned grid,
/// 2×2 four-image layout, 8pt bubble gap, and tile framing directly from the live SwiftUI view.
/// PNGs land in `src/macos/build/evidence/sent-image-grid/`.
@MainActor
final class SentImageGridShotsTests: XCTestCase {
    private var outDir: URL {
        var d = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: d.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = d.appendingPathComponent("src/macos/build/evidence/sent-image-grid")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            d = d.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }

    func testRenderSentImageGridShots() throws {
        let store = AttachmentImageStore(
            baseURL: URL(string: "http://127.0.0.1:9")!,
            tokenStore: InMemoryTokenStore()
        )
        let palettes: [(NSColor, NSColor, String)] = [
            (NSColor(srgbRed: 1.0, green: 1.0, blue: 1.0, alpha: 1),
             NSColor(srgbRed: 0.92, green: 0.93, blue: 0.95, alpha: 1),
             "SKIPPED CHECKS"),
            (NSColor(srgbRed: 0.99, green: 0.96, blue: 1.0, alpha: 1),
             NSColor(srgbRed: 0.85, green: 0.71, blue: 0.99, alpha: 1),
             "POLICY AGENT"),
            (NSColor(srgbRed: 0.99, green: 0.97, blue: 1.0, alpha: 1),
             NSColor(srgbRed: 0.85, green: 0.71, blue: 0.99, alpha: 1),
             "STATIC NOTES"),
            (NSColor(srgbRed: 0.98, green: 0.99, blue: 1.0, alpha: 1),
             NSColor(srgbRed: 0.73, green: 0.95, blue: 0.82, alpha: 1),
             "SHELL & AGENT"),
            (NSColor(srgbRed: 0.97, green: 0.98, blue: 1.0, alpha: 1),
             NSColor(srgbRed: 0.75, green: 0.86, blue: 0.99, alpha: 1),
             "DIFF PREVIEW"),
        ]
        for (i, (bg, accent, tag)) in palettes.enumerated() {
            store.seed("shot-\(i + 1)", data: try makeCardPNG(bg: bg, accent: accent, tag: tag, index: i + 1))
        }

        let ts = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-30))

        func makeBubble(id: String, count: Int, text: String) -> UserBubble {
            let atts = (1...count).map { TurnAttachment(id: "shot-\($0)", mime: "image/png", name: "shot-\($0).png") }
            return UserBubble(id: id, text: text, attachments: atts, ts: ts, turnId: "t-\(id)", pending: false)
        }

        let fourBubble = makeBubble(
            id: "u-4",
            count: 4,
            text: "This card is too long on iOS; please help me think about how to optimize it."
        )
        let fiveBubble = makeBubble(
            id: "u-5",
            count: 5,
            text: "Five screenshots — partial second row stays trailing-aligned above the bubble."
        )
        let threeBubble = makeBubble(
            id: "u-3",
            count: 3,
            text: "Three screenshots fit on one row with zero orphan wrap."
        )

        for scheme in [ColorScheme.light, .dark] {
            let suffix = scheme == .dark ? "dark" : "light"
            let fourView = VStack(alignment: .trailing, spacing: 0) {
                UserBubbleView(bubble: fourBubble)
            }
            .padding(16)
            .environment(store)
            try writeRetina("sent-4-images-\(suffix)", fourView, width: 390, scheme: scheme)

            let galleryView = VStack(alignment: .trailing, spacing: 24) {
                UserBubbleView(bubble: threeBubble)
                UserBubbleView(bubble: fourBubble)
                UserBubbleView(bubble: fiveBubble)
            }
            .padding(16)
            .environment(store)
            try writeRetina("sent-3-4-5-gallery-\(suffix)", galleryView, width: 390, scheme: scheme)
        }
    }

    /// Synthesizes a light-background UI screenshot tile so white-on-white framing and border contrast
    /// are clearly exercised in both light and dark modes.
    private func makeCardPNG(bg: NSColor, accent: NSColor, tag: String, index: Int) throws -> Data {
        let size = NSSize(width: 320, height: 320)
        let rep = try XCTUnwrap(NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: Int(size.width),
            pixelsHigh: Int(size.height),
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ))
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        bg.setFill()
        NSRect(origin: .zero, size: size).fill()

        accent.setFill()
        NSBezierPath(roundedRect: NSRect(x: 20, y: 258, width: 170, height: 34), xRadius: 8, yRadius: 8).fill()

        let titleAttrs: [NSAttributedString.Key: Any] = [
            .font: NSFont.boldSystemFont(ofSize: 15),
            .foregroundColor: NSColor(srgbRed: 0.15, green: 0.18, blue: 0.24, alpha: 1),
        ]
        NSString(string: "\(index). \(tag)").draw(at: NSPoint(x: 30, y: 266), withAttributes: titleAttrs)

        let lineColor = NSColor(srgbRed: 0.78, green: 0.81, blue: 0.86, alpha: 1)
        let widths: [CGFloat] = [260, 220, 250, 190, 240, 160]
        for (row, w) in widths.enumerated() {
            let y = CGFloat(220 - row * 32)
            lineColor.setFill()
            NSBezierPath(roundedRect: NSRect(x: 22, y: y, width: w, height: 14), xRadius: 4, yRadius: 4).fill()
        }
        NSGraphicsContext.restoreGraphicsState()
        return try XCTUnwrap(rep.representation(using: .png, properties: [:]))
    }

    private func writeRetina<V: View>(_ name: String, _ view: V, width: CGFloat, scheme: ColorScheme) throws {
        UserDefaults.standard.set(0, forKey: "AppleFontSmoothing")
        let content = view
            .frame(width: width, alignment: .topLeading)
            .fixedSize(horizontal: false, vertical: true)
            .background(OrbitTokens.Palette.bgBase)
            .environment(\.colorScheme, scheme)
        let host = NSHostingView(rootView: content)
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: width, height: 1600),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
        window.contentView = host
        host.frame = NSRect(x: 0, y: 0, width: width, height: 1600)
        host.layoutSubtreeIfNeeded()
        let fittedHeight = max(140, ceil(host.fittingSize.height))
        window.setContentSize(NSSize(width: width, height: fittedHeight))
        host.frame = NSRect(x: 0, y: 0, width: width, height: fittedHeight)
        host.layoutSubtreeIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.25))

        let rep = try XCTUnwrap(NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: Int(width * 2),
            pixelsHigh: Int(fittedHeight * 2),
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ))
        rep.size = NSSize(width: width, height: fittedHeight)
        host.cacheDisplay(in: host.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        try png.write(to: outDir.appendingPathComponent("\(name).png"))
        XCTAssertGreaterThan(png.count, 5_000, "\(name) looks empty")
    }
}

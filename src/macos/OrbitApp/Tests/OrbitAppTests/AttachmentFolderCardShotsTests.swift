import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// The card a reply's folder-bundle link draws (web's `.md-folder`), fed a payload shaped like the
/// server's `GET /attachments/:id/folder` answer: ten screenshots, one of them expired, and a
/// console log. The pictures sit in a grid of 4:3 top-cropped thumbnails with their paths, eight
/// before "Show all"; the log and the expired picture are chips under it. PNGs land in
/// `docs/evidence/attachment-folder-card-mac/`.
@MainActor
final class AttachmentFolderCardShotsTests: XCTestCase {

    private var evidenceDir: URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = dir.appendingPathComponent("docs/evidence/attachment-folder-card-mac")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            dir = dir.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }

    /// The route's envelope, as the server answers it for a bundle.
    private let payload = """
    {"folder":{"id":"shots","name":"sbs-live","label":"before vs after","files":[
      {"id":"p0","path":"00-page.png","mimeType":"image/png","sizeBytes":100,"expiredAt":null},
      {"id":"p1","path":"01-page.png","mimeType":"image/png","sizeBytes":100,"expiredAt":null},
      {"id":"p2","path":"02-page.png","mimeType":"image/png","sizeBytes":100,"expiredAt":null},
      {"id":"p3","path":"03-page.png","mimeType":"image/png","sizeBytes":100,"expiredAt":"2026-12-01T00:00:00Z"},
      {"id":"p4","path":"04-page.png","mimeType":"image/png","sizeBytes":100,"expiredAt":null},
      {"id":"p5","path":"05-page.png","mimeType":"image/png","sizeBytes":100,"expiredAt":null},
      {"id":"p6","path":"06-page.png","mimeType":"image/png","sizeBytes":100,"expiredAt":null},
      {"id":"p7","path":"07-page.png","mimeType":"image/png","sizeBytes":100,"expiredAt":null},
      {"id":"p8","path":"08-page.png","mimeType":"image/png","sizeBytes":100,"expiredAt":null},
      {"id":"p9","path":"09-page.png","mimeType":"image/png","sizeBytes":100,"expiredAt":null},
      {"id":"log","path":"console.json","mimeType":"application/json","sizeBytes":50,"expiredAt":null}]}}
    """

    /// A portrait phone screenshot's shape: light page, grey lines, a coloured bar at its foot.
    private func screenshotPNG(_ seed: Int) -> Data {
        let width = 540, height = 1170
        let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height,
                                   bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
                                   isPlanar: false, colorSpaceName: .deviceRGB,
                                   bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        NSColor(calibratedWhite: 0.98, alpha: 1).setFill()
        NSRect(x: 0, y: 0, width: width, height: height).fill()
        NSColor(calibratedWhite: 0.8, alpha: 1).setFill()
        for i in 0..<14 {
            NSRect(x: 40, y: 40 + i * 64, width: i % 3 == 2 ? 290 : 460, height: 24).fill()
        }
        NSColor(calibratedHue: CGFloat(seed) / 10, saturation: 0.7, brightness: 0.85, alpha: 1).setFill()
        NSRect(x: 30, y: height - 140, width: width - 60, height: 70).fill()
        NSGraphicsContext.restoreGraphicsState()
        return rep.representation(using: .png, properties: [:])!
    }

    private func write(dark: Bool) throws {
        struct Envelope: Decodable { let folder: AttachmentFolder }
        let folder = try JSONDecoder().decode(Envelope.self, from: Data(payload.utf8)).folder
        let store = AttachmentImageStore(baseURL: URL(string: "http://127.0.0.1:9")!,
                                         tokenStore: InMemoryTokenStore())
        for file in folder.pictures {
            store.seed(file.id, data: screenshotPNG(Int(file.id.dropFirst()) ?? 0))
        }

        let size = CGSize(width: 820, height: 1000)
        let root = AttachmentFolderCard(folder: folder, linkText: "Before/after screenshots")
            .environment(store)
            .padding(24)
            .frame(width: size.width, height: size.height, alignment: .top)
            .background(Color(nsColor: .windowBackgroundColor))
            .environment(\.colorScheme, dark ? .dark : .light)
        let hosting = NSHostingView(rootView: root)
        hosting.frame = CGRect(origin: .zero, size: size)
        let window = NSWindow(contentRect: hosting.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        window.contentView = hosting
        window.orderFrontRegardless()
        RunLoop.main.run(until: Date().addingTimeInterval(1.5))
        hosting.layoutSubtreeIfNeeded()
        let rep = try XCTUnwrap(hosting.bitmapImageRepForCachingDisplay(in: hosting.bounds))
        hosting.cacheDisplay(in: hosting.bounds, to: rep)
        let png = try XCTUnwrap(rep.representation(using: .png, properties: [:]))
        let name = dark ? "mac-attachment-folder-card-dark" : "mac-attachment-folder-card-light"
        try png.write(to: evidenceDir.appendingPathComponent("\(name).png"))
        window.orderOut(nil)
        XCTAssertGreaterThan(png.count, 10_000, "\(name) looks empty")
    }

    func testLight() throws { try write(dark: false) }
    func testDark() throws { try write(dark: true) }
}

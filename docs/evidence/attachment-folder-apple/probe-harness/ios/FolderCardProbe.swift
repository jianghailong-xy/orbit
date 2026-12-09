import SwiftUI
import UIKit
import OrbitKit

// TEMPORARY evidence probe (see ../README.md): the folder card a reply's folder-bundle link draws,
// fed the server's GET /attachments/:id/folder answer shape, its screenshots made up and seeded.
// Photographed by UITests/FolderCardShotTests.swift in light (`-light`) and dark (`-dark`).
@main
struct FolderCardProbeApp: App {
    @State private var store: AttachmentImageStore

    init() {
        let store = AttachmentImageStore(baseURL: URL(string: "http://127.0.0.1:9")!,
                                         tokenStore: InMemoryTokenStore())
        for file in FolderCardProbePayload.folder.pictures {
            store.seed(file.id, data: FolderCardProbePayload.screenshotPNG(file.id))
        }
        _store = State(initialValue: store)
    }

    var body: some Scene {
        WindowGroup {
            ScrollView {
                AttachmentFolderCard(folder: FolderCardProbePayload.folder,
                                     linkText: "Before/after screenshots")
                    .padding(16)
            }
            .background(Color(uiColor: .systemBackground))
            .environment(store)
            .preferredColorScheme(ProcessInfo.processInfo.arguments.contains("-dark") ? .dark : .light)
        }
    }
}

/// The route's answer for the bundle, as the server sends it, and the pictures' made-up bytes.
enum FolderCardProbePayload {
    static let folder: AttachmentFolder = {
        struct Envelope: Decodable { let folder: AttachmentFolder }
        let json = """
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
        return try! JSONDecoder().decode(Envelope.self, from: Data(json.utf8)).folder
    }()

    /// A portrait phone screenshot's shape: light page, grey lines, a coloured bar at its foot.
    /// Drawn at scale 1: at the device's own scale the nine of them would overrun the store's
    /// decoded-bytes budget and evict each other back into placeholders.
    static func screenshotPNG(_ id: String) -> Data {
        let seed = CGFloat(Int(id.dropFirst()) ?? 0)
        let size = CGSize(width: 540, height: 1170)
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        let renderer = UIGraphicsImageRenderer(size: size, format: format)
        return renderer.pngData { context in
            UIColor(white: 0.98, alpha: 1).setFill()
            context.fill(CGRect(origin: .zero, size: size))
            UIColor(white: 0.8, alpha: 1).setFill()
            for i in 0..<14 {
                context.fill(CGRect(x: 40, y: 40 + i * 64, width: i % 3 == 2 ? 290 : 460, height: 24))
            }
            UIColor(hue: seed / 10, saturation: 0.7, brightness: 0.85, alpha: 1).setFill()
            context.fill(CGRect(x: 30, y: size.height - 140, width: size.width - 60, height: 70))
        }
    }
}

import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Holds the send's POST so the composer stays in its pending state; every other request is a 404.
private final class HeldSendURLProtocol: URLProtocol, @unchecked Sendable {
    private static let lock = NSLock()
    private static var held: HeldSendURLProtocol?

    static var isHolding: Bool {
        lock.lock()
        defer { lock.unlock() }
        return held != nil
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard request.httpMethod == "POST", request.url!.path.hasSuffix("/turns") else {
            let response = HTTPURLResponse(url: request.url!, statusCode: 404, httpVersion: nil, headerFields: nil)!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        Self.lock.lock()
        Self.held = self
        Self.lock.unlock()
    }

    override func stopLoading() {}
}

/// Renders the real macOS composer with Send ready and with Send pending (its POST held), light and
/// dark, to compare against the web's loading `.composer-send`. PNGs land in
/// `$SHOTS_DIR` or `src/macos/build/evidence/mac-send-loading/`.
@MainActor
final class MacSendLoadingShotsTests: XCTestCase {
    private var dir: URL {
        if let env = ProcessInfo.processInfo.environment["SHOTS_DIR"] {
            let out = URL(fileURLWithPath: env)
            try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
            return out
        }
        var d = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: d.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = d.appendingPathComponent("src/macos/build/evidence/mac-send-loading")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            d = d.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }

    private func pump(_ seconds: TimeInterval, until done: () -> Bool = { false }) {
        let end = Date().addingTimeInterval(seconds)
        while Date() < end, !done() { RunLoop.current.run(until: Date().addingTimeInterval(0.02)) }
    }

    private func render(_ name: String, scheme: ColorScheme, pending: Bool) throws {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.regular)

        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [HeldSendURLProtocol.self]
        let baseURL = URL(string: "https://orbit.test")!
        let tokens = InMemoryTokenStore()
        let console = ConsoleModel(
            sessionID: "sess-send-loading-\(name)",
            baseURL: baseURL,
            tokenStore: tokens,
            attachments: AttachmentImageStore(baseURL: baseURL, tokenStore: tokens),
            restoring: TranscriptReducer(),
            session: URLSession(configuration: configuration)
        )
        let app = AppModel()
        console.composerText = "ship it"

        let content = ComposerView(console: console, autoFocus: false)
            .padding(20)
            .frame(width: 640, alignment: .topLeading)
            .background(OrbitTokens.Palette.bgBase)
            .environment(app)
            .environment(\.colorScheme, scheme)

        let host = NSHostingView(rootView: content)
        host.frame = NSRect(x: 0, y: 0, width: 640, height: 140)
        host.frame = NSRect(x: 0, y: 0, width: 640, height: host.fittingSize.height)

        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
        window.contentView = host
        window.orderFront(nil)
        defer {
            window.contentView = nil
            window.orderOut(nil)
        }

        if pending {
            Task { await console.send(authoritative: .awaitingInput) }
            pump(5) { console.sending && HeldSendURLProtocol.isHolding }
            XCTAssertTrue(console.sending, "the send should be held pending")
        }
        host.layoutSubtreeIfNeeded()
        pump(0.5)

        // cacheDisplay: SwiftUI's own drawing.
        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        try XCTUnwrap(rep.representation(using: .png, properties: [:]))
            .write(to: dir.appendingPathComponent("\(name)-cache.png"))

        // layer.render: also draws CoreAnimation sublayers (the spinner's CAShapeLayer) at 2x.
        if let layer = host.layer {
            let scale: CGFloat = 2
            let w = Int(host.bounds.width * scale), h = Int(host.bounds.height * scale)
            let ctx = try XCTUnwrap(CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                                              space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            ctx.scaleBy(x: scale, y: scale)
            if !layer.isGeometryFlipped && host.isFlipped {
                ctx.translateBy(x: 0, y: host.bounds.height)
                ctx.scaleBy(x: 1, y: -1)
            }
            layer.render(in: ctx)
            let image = try XCTUnwrap(ctx.makeImage())
            try XCTUnwrap(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
                .write(to: dir.appendingPathComponent("\(name)-layer.png"))
        }
    }

    func testSendReadyAndPending() throws {
        try render("light-ready", scheme: .light, pending: false)
        try render("light-pending", scheme: .light, pending: true)
        try render("dark-pending", scheme: .dark, pending: true)
    }
}

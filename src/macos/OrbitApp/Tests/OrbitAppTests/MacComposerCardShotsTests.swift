import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Renders the real macOS `ComposerView` card in light (unfocused & focused) and dark modes to
/// verify web parity (83pt height, 24pt corner-stop alignment of `Reply…` and `+`, airy `Auto`
/// spacing, light placeholder ink, and subtle `--panel-shadow`). PNGs land in
/// `src/macos/build/evidence/mac-composer-card/`.
@MainActor
final class MacComposerCardShotsTests: XCTestCase {
    private var dir: URL {
        var d = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: d.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = d.appendingPathComponent("src/macos/build/evidence/mac-composer-card")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            d = d.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }

    private func render(_ name: String, scheme: ColorScheme, focused: Bool) throws -> CGFloat {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.regular)

        let baseURL = URL(string: "https://orbit.test")!
        let tokens = InMemoryTokenStore()
        let console = ConsoleModel(
            sessionID: "sess-composer-shot",
            baseURL: baseURL,
            tokenStore: tokens,
            attachments: AttachmentImageStore(baseURL: baseURL, tokenStore: tokens),
            restoring: TranscriptReducer()
        )
        XCTAssertEqual(console.permissionMode, .auto)
        let app = AppModel()

        let content = ComposerView(console: console, autoFocus: focused)
            .padding(20)
            .frame(width: 640, alignment: .topLeading)
            .background(OrbitTokens.Palette.bgBase)
            .environment(app)
            .environment(\.colorScheme, scheme)

        let host = NSHostingView(rootView: content)
        host.frame = NSRect(x: 0, y: 0, width: 640, height: 140)
        let cardHeight = host.fittingSize.height - 40
        host.frame = NSRect(x: 0, y: 0, width: 640, height: host.fittingSize.height)

        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
        window.contentView = host
        if focused {
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        } else {
            window.orderFront(nil)
        }
        defer {
            window.contentView = nil
            window.orderOut(nil)
        }

        host.layoutSubtreeIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))

        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        try XCTUnwrap(rep.representation(using: .png, properties: [:])).write(
            to: dir.appendingPathComponent("\(name).png")
        )
        return cardHeight
    }

    func testComposerCardFrames() throws {
        let lightH = try render("mac-light", scheme: .light, focused: false)
        let lightFocusedH = try render("mac-light-focused", scheme: .light, focused: true)
        let darkH = try render("mac-dark", scheme: .dark, focused: false)

        // Web `.composer-box` resting height is 83px (1 + 12 + 24 + 2 + 4 + 32 + 7 + 1).
        XCTAssertEqual(lightH, 83, accuracy: 2.5, "macOS resting composer height should match web 83px (got \(lightH))")
        XCTAssertEqual(lightFocusedH, 83, accuracy: 2.5)
        XCTAssertEqual(darkH, 83, accuracy: 2.5)
    }
}

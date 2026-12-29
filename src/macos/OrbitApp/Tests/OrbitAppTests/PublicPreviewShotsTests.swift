#if os(macOS)
import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// The PUBLIC_PREVIEW card drawn by the production views: pending with Make public, answered, and the reason under
/// View details. PNGs land in `src/macos/build/evidence/public-preview/` (gitignored).
@MainActor
final class PublicPreviewShotsTests: XCTestCase {

    private func request(_ state: OwnerRequestState) -> OwnerRequest {
        let iso = ISO8601DateFormatter()
        return OwnerRequest(
            id: "0195f3a2-0000-7000-8000-0000000000d1", kind: .publicPreview, state: state,
            title: "Make preview port 3000 public?",
            why: "A session asked to let anyone with https://demo.preview.test open it for 60 minutes. The content is user-hosted and can change after approval.",
            expiresAt: iso.string(from: Date().addingTimeInterval(86_280)),
            askedBySessionId: "0195f3a2-0000-7000-8000-0000000000aa",
            resolvedAt: state == .done ? iso.string(from: Date()) : nil,
            resolvedByUserId: state == .done ? "u" : nil,
            createdAt: iso.string(from: Date().addingTimeInterval(-120)))
    }

    func testPendingAndAnsweredLightAndDark() throws {
        let model = OwnerRequestsModel(baseURL: URL(string: "http://127.0.0.1:9")!, tokenStore: InMemoryTokenStore())
        model.seed(open: [], all: [], saved: [])
        let app = AppModel()

        for scheme in [ColorScheme.light, .dark] {
            let name = scheme == .dark ? "dark" : "light"
            let root = VStack(alignment: .leading, spacing: 16) {
                OwnerRequestContent(model: model, request: self.request(.pending))
                OwnerRequestContent(model: model, request: self.request(.done))
                // What the answered row's View details opens.
                OwnerRequestDetails(open: .constant(true)) {
                    OwnerRequestAsked(model: model, source: self.request(.done), runner: "")
                }
            }
                .environment(app)
                .padding(16)
                .frame(width: 760, alignment: .leading)
                .background(Color(nsColor: .windowBackgroundColor))
                .environment(\.colorScheme, scheme)
            let host = NSHostingView(rootView: root)
            host.frame.size = host.fittingSize
            let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
            window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
            window.contentView = host
            window.orderFrontRegardless()
            RunLoop.main.run(until: Date().addingTimeInterval(0.8))
            host.layoutSubtreeIfNeeded()
            let bitmap = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
            host.cacheDisplay(in: host.bounds, to: bitmap)
            var repo = URL(fileURLWithPath: #filePath)
            for _ in 0..<5 { repo.deleteLastPathComponent() }
            let out = repo.appendingPathComponent("macos/build/evidence/public-preview")
            try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
            let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
            try png.write(to: out.appendingPathComponent("mac-" + name + ".png"))
            XCTAssertGreaterThan(png.count, 1_000, "the \(name) frame looks empty")
            window.orderOut(nil)
        }
    }
}
#endif

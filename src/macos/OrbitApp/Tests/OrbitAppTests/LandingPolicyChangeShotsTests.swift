#if os(macOS)
import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// The LANDING_POLICY_CHANGE card (docs/mocks/landing-policy-diff, Codex's option) drawn by the production
/// `OwnerRequestCard` from the shared fixture's real proposal: the summary, the Changes view with the one
/// insertion marked, the proposed merge setting and the reason after it. PNGs land in
/// `src/macos/build/evidence/landing-policy-diff/` (gitignored).
@MainActor
final class LandingPolicyChangeShotsTests: XCTestCase {

    private func fixtureCase() throws -> (previous: String, proposed: String) {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let file = dir.appendingPathComponent("src/shared/src/landing-policy-diff.fixture.json")
            if FileManager.default.fileExists(atPath: file.path) {
                let json = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any]
                let first = try XCTUnwrap((json?["cases"] as? [[String: Any]])?.first)
                return (first["previous"] as? String ?? "", first["proposed"] as? String ?? "")
            }
            dir = dir.deletingLastPathComponent()
        }
        throw XCTSkip("the shared fixture is not in this tree")
    }

    func testTheRealProposalLightAndDark() throws {
        let texts = try fixtureCase()
        let reason = "Adding auth/tenant-isolation-census.spec.ts to the verified origin/main baseline exclusion list lets Stage 0 pass 100% and unblocks Stages 1 & 2."
        let payload: JSONValue = .object([
            "projectId": .string("p1"),
            "basePolicyRevision": .int(3),
            "previousPolicyText": .string(texts.previous),
            "proposedPolicyText": .string(texts.proposed),
            "proposedAuthority": .string("ASK_OWNER"),
            "reason": .string(reason),
        ])
        let asked = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-720))
        let request = OwnerRequest(
            id: "0195f3a2-0000-7000-8000-0000000000c1", kind: .landingPolicyChange, state: .pending,
            title: "Update landing policy for “PI Engine Native Integration”?", why: reason,
            askedBySessionId: "0195f3a2-0000-7000-8000-0000000000aa", createdAt: asked, payload: payload)
        let model = OwnerRequestsModel(baseURL: URL(string: "http://127.0.0.1:9")!, tokenStore: InMemoryTokenStore())
        model.seed(open: [], all: [], saved: [])
        let app = AppModel()

        for scheme in [ColorScheme.light, .dark] {
            let name = scheme == .dark ? "dark" : "light"
            let root = OwnerRequestCard(model: model, request: request)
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
            let out = repo.appendingPathComponent("macos/build/evidence/landing-policy-diff")
            try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
            let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
            try png.write(to: out.appendingPathComponent("mac-" + name + ".png"))
            XCTAssertGreaterThan(png.count, 1_000, "the \(name) frame looks empty")
            window.orderOut(nil)
        }
    }
}
#endif

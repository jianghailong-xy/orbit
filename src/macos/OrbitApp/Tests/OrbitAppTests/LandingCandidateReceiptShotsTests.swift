import OrbitKit
import SwiftUI
import XCTest
#if os(iOS)
@testable import Orbit
#else
@testable import OrbitApp
#endif

@MainActor
final class LandingCandidateReceiptShotsTests: XCTestCase {
    func testEvidencePictureRequiresAStoredDecodableImage() throws {
        typealias Picture = LandingEvidenceThumbnailGrid.Picture
        let png = try XCTUnwrap(Data(base64Encoded:
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQaggFAAGPAOjz6r2hAAAAAElFTkSuQmCC"))
        XCTAssertEqual(Picture(FetchedAttachment(data: png, mime: "image/png", fileName: " sync.png "))?.name, "sync.png")
        XCTAssertNil(Picture(nil))
        XCTAssertNil(Picture(FetchedAttachment(data: png, mime: "text/plain")))
        XCTAssertNil(Picture(FetchedAttachment(data: Data("not an image".utf8), mime: "image/png")))
    }

    func testBoardStates() throws {
        let cases: [(String, ProjectLandingCandidateState, LandingReviewHolder?, Bool)] = [
            ("verifying-with-coordinator", .verifying, nil, true),
            ("coordinator-holds-review", .awaitingOwner, .coordinator, true),
            ("owner-holds-review", .awaitingOwner, .owner, true),
            ("verifying-without-coordinator", .verifying, nil, false)
        ]
        let app = AppModel()
        for (name, state, holder, hasCoordinator) in cases {
            let candidate = fixture(state: state, holder: holder)
            let card = LandingCandidateReceiptView(
                candidate: candidate, now: Date(timeIntervalSince1970: 1_797_235_560),
                acting: false, actionError: nil, hasCoordinator: hasCoordinator, showStageStrip: true,
                onApprove: state == .awaitingOwner ? {} : nil,
                onDecline: state == .awaitingOwner ? {} : nil,
                onCancel: state == .verifying ? {} : nil)
            try capture(card.environment(app), named: name)
        }
    }

    private func fixture(state: ProjectLandingCandidateState, holder: LandingReviewHolder?) -> ProjectLandingCandidate {
        let verifying = state == .verifying
        let shellSteps = [("Typecheck", "npm run typecheck"), ("Unit tests", "npm test"),
                          ("Android build", "./gradlew assembleDebug")].map { name, command in
            ProjectLandingPlanStep(id: name, name: name, spec: LandingPlanStepSpec(command: command), status: .passed)
        }
        let noResult = ProjectLandingPlanStep(
            id: "mac-sync", kind: .agentCheck, name: "Check the menu bar sync badge on macOS",
            status: .needsOwner, verifierSessionId: "verifier-mac",
            summary: "Couldn't run: this verifier has no Mac to reach (the step needs os:darwin), so the menu bar was never opened. Nothing on macOS was checked; a person or a Mac verifier has to run it.",
            evidenceFileIds: ["missing-1", "missing-2"],
            startedAt: "2026-12-14T08:00:00Z", finishedAt: "2026-12-14T08:04:10Z")
        let settings = ProjectLandingPlanStep(
            id: "settings", kind: .agentCheck, name: "Review the sync settings copy",
            status: verifying ? .running : .passed, verifierSessionId: "verifier-settings",
            summary: verifying ? nil : "Copy matches the design; no truncation at 320 pt.",
            startedAt: "2026-12-14T08:04:20Z", finishedAt: verifying ? nil : "2026-12-14T08:07:00Z")
        let rationale = "One task touches the macOS menu bar and the sync settings screen. Typecheck, unit tests and the Android build cover the shared code; two agent checks cover the Mac menu bar and the settings copy."
        return ProjectLandingCandidate(
            id: "acme-notes", sourceTaskIds: ["sync"], baseSha: "1f0b9d3", candidateTreeSha: "7c41e2a",
            state: state, reviewHolder: holder, gateVerdict: verifying ? nil : .needsOwner,
            gateSummary: verifying ? nil : "The macOS check has no result: the verifier could not reach a Mac. Every other check passed.",
            createdAt: "2026-12-14T08:00:00Z",
            plan: ProjectLandingPlan(id: "plan", rationale: rationale, steps: shellSteps + [noResult, settings]))
    }

    private func capture<V: View>(_ card: V, named name: String) throws {
        #if os(iOS)
        let width = UIScreen.main.bounds.width
        let root = card.fixedSize(horizontal: false, vertical: true)
            .padding(12).frame(width: width).background(Color.white)
            .environment(\.horizontalSizeClass, .compact)
            .environment(\.colorScheme, .light)
        let host = UIHostingController(rootView: root)
        host.safeAreaRegions = []
        let size = host.sizeThatFits(in: CGSize(width: width, height: 2_000))
        let window = UIWindow(frame: CGRect(origin: .zero, size: size))
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true }
        host.view.frame = window.bounds
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        let image = UIGraphicsImageRenderer(size: size).image { _ in
            host.view.drawHierarchy(in: host.view.bounds, afterScreenUpdates: true)
        }
        XCTAssertGreaterThan(image.pngData()?.count ?? 0, 1_000)
        let attachment = XCTAttachment(image: image)
        attachment.name = "iphone-" + name
        attachment.lifetime = .keepAlways
        add(attachment)
        #else
        let root = card.fixedSize(horizontal: false, vertical: true)
            .padding(16).frame(width: 680).background(Color(nsColor: .windowBackgroundColor))
            .environment(\.colorScheme, .light)
        let host = NSHostingView(rootView: root)
        host.frame.size = host.fittingSize
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.appearance = NSAppearance(named: .aqua)
        window.contentView = host
        window.orderFrontRegardless()
        defer { window.orderOut(nil) }
        RunLoop.main.run(until: Date().addingTimeInterval(0.3))
        host.layoutSubtreeIfNeeded()
        let bitmap = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: bitmap)
        let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        XCTAssertGreaterThan(png.count, 1_000)
        if let output = ProcessInfo.processInfo.environment["LANDING_CARD_SHOTS_DIR"] {
            let directory = URL(fileURLWithPath: output, isDirectory: true)
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try png.write(to: directory.appendingPathComponent("mac-" + name + ".png"))
        }
        #endif
    }
}

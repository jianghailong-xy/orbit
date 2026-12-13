#if os(macOS)
import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Serves two session detail snapshots for rendering the real macOS `WorktreeBar` above `ComposerView`:
/// - `S-SINGLE`: 1 commit, clean worktree, Merge to main (mirrors the user's single-commit bar)
/// - `S-MULTI`: 3 commits + uncommitted changes (one auto-saved by Orbit) for expanded & collapsed frames
private final class WorktreeBarShotURLProtocol: URLProtocol, @unchecked Sendable {
    static let singleDetail = """
    {
      "id": "S-SINGLE",
      "status": "COMPLETED",
      "isolationStatus": "worktree",
      "branch": "orbit/web-session-46915a",
      "baseSha": "e9f1c07aaaaaaaaa",
      "mergeTarget": "main",
      "mergeTargets": ["main", "develop"],
      "worktreeDirty": false,
      "changedFiles": [
        {"path": "src/macos/OrbitApp/Sources/OrbitApp/Views/WorktreeBar.swift", "additions": 42, "deletions": 26, "status": "M"},
        {"path": "src/macos/OrbitApp/Sources/OrbitApp/Views/WorktreeReviewSheet.swift", "additions": 12, "deletions": 12, "status": "M"}
      ],
      "branchCommits": [
        {
          "sha": "a298d2eed8111111",
          "subject": "Extend macOS frosted header backdrop through top safe area",
          "body": "Keeps the frosted backdrop continuous under the titlebar while scrolling.",
          "committedAt": "2026-12-10T14:15:00Z",
          "files": [
            {"path": "src/macos/OrbitApp/Sources/OrbitApp/Views/WorktreeBar.swift", "additions": 42, "deletions": 26},
            {"path": "src/macos/OrbitApp/Sources/OrbitApp/Views/WorktreeReviewSheet.swift", "additions": 12, "deletions": 12}
          ]
        }
      ]
    }
    """

    static let multiDetail = """
    {
      "id": "S-MULTI",
      "status": "AWAITING_INPUT",
      "isolationStatus": "worktree",
      "branch": "orbit/macos-commit-web-426989",
      "baseSha": "a298d2eed8111111",
      "mergeTarget": "main",
      "mergeTargets": ["main", "develop"],
      "worktreeDirty": true,
      "changedFiles": [
        {"path": "src/macos/OrbitApp/Sources/OrbitApp/Views/WorktreeBar.swift", "additions": 366, "deletions": 18, "status": "M"},
        {"path": "src/macos/OrbitApp/Sources/OrbitApp/Views/WorktreeReviewSheet.swift", "additions": 14, "deletions": 4, "status": "M"},
        {"path": "src/macos/OrbitApp/Sources/OrbitApp/WorktreeModel.swift", "additions": 8, "deletions": 0, "status": "M"},
        {"path": "src/macos/OrbitKit/Sources/OrbitKit/App/WorktreeCommitsLogic.swift", "additions": 36, "deletions": 0, "status": "M"},
        {"path": "src/macos/OrbitKit/Tests/OrbitKitTests/WorktreeCommitsTests.swift", "additions": 55, "deletions": 0, "status": "M"}
      ],
      "branchCommits": [
        {
          "sha": "c98e1d4aaaaaaaaa",
          "subject": "chore: save working tree snapshot",
          "committedAt": "2026-12-10T14:22:00Z",
          "savedBy": "session-end",
          "files": [
            {"path": "src/macos/OrbitApp/Sources/OrbitApp/WorktreeModel.swift", "additions": 8, "deletions": 0}
          ]
        },
        {
          "sha": "141e8ebbd4222222",
          "subject": "Expand macOS worktree commit bar inline before opening review sheet",
          "body": "Mirrors web SessionOutputs + SessionCommits so clicking the bar expands first.",
          "committedAt": "2026-12-10T14:18:00Z",
          "files": [
            {"path": "src/macos/OrbitApp/Sources/OrbitApp/Views/WorktreeBar.swift", "additions": 366, "deletions": 18},
            {"path": "src/macos/OrbitApp/Sources/OrbitApp/Views/WorktreeReviewSheet.swift", "additions": 14, "deletions": 4}
          ]
        },
        {
          "sha": "7d03b5fccccccccc",
          "subject": "Add OrbitKit commit bar logic helpers and wiring tests",
          "committedAt": "2026-12-10T14:05:00Z",
          "files": [
            {"path": "src/macos/OrbitKit/Sources/OrbitKit/App/WorktreeCommitsLogic.swift", "additions": 36, "deletions": 0},
            {"path": "src/macos/OrbitKit/Tests/OrbitKitTests/WorktreeCommitsTests.swift", "additions": 55, "deletions": 0}
          ]
        }
      ]
    }
    """

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        let path = request.url?.path ?? ""
        let body: String? = path.hasSuffix("/sessions/S-SINGLE")
            ? Self.singleDetail
            : path.hasSuffix("/sessions/S-MULTI") ? Self.multiDetail : nil
        let response = HTTPURLResponse(url: request.url!, statusCode: body == nil ? 404 : 200, httpVersion: nil,
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data((body ?? #"{"error":"not found"}"#).utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

/// Renders the real macOS `WorktreeBar` (collapsed & expanded) above `ComposerView` in light and dark
/// mode to verify web parity. Set `WORKTREE_BAR_SHOTS_DIR` to write PNGs there (otherwise writes to
/// `src/macos/build/evidence/worktree-bar/`).
@MainActor
final class WorktreeBarShotsTests: XCTestCase {
    private var outputDir: URL {
        if let custom = ProcessInfo.processInfo.environment["WORKTREE_BAR_SHOTS_DIR"], !custom.isEmpty {
            let out = URL(fileURLWithPath: custom)
            try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
            return out
        }
        var d = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<10 {
            if FileManager.default.fileExists(atPath: d.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
                let out = d.appendingPathComponent("src/macos/build/evidence/worktree-bar")
                try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
                return out
            }
            d = d.deletingLastPathComponent()
        }
        return URL(fileURLWithPath: NSTemporaryDirectory())
    }

    private func makeConsole(sessionID: String) throws -> ConsoleModel {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [WorktreeBarShotURLProtocol.self]
        let baseURL = URL(string: "https://orbit.test")!
        let tokens = InMemoryTokenStore()
        let console = ConsoleModel(
            sessionID: sessionID,
            baseURL: baseURL,
            tokenStore: tokens,
            attachments: AttachmentImageStore(baseURL: baseURL, tokenStore: tokens),
            restoring: TranscriptReducer(),
            session: URLSession(configuration: configuration)
        )
        Task { await console.worktree.loadDetail() }
        for _ in 0..<50 where console.worktree.detail == nil {
            RunLoop.main.run(until: Date().addingTimeInterval(0.05))
        }
        XCTAssertNotNil(console.worktree.detail, "session detail should load for \(sessionID)")
        return console
    }

    /// Renders at the content's own height, or, with `offered`, at that height with the bar and composer at its
    /// foot (as the console lays them out under the transcript), and returns the bar's own height.
    private func capture(_ name: String, console: ConsoleModel, expanded: Bool, scheme: ColorScheme,
                         offered: CGFloat? = nil) throws -> CGFloat {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.regular)

        let app = AppModel()
        let width: CGFloat = 860
        let barHeight = BarHeight()
        let content = VStack(spacing: 0) {
            if offered != nil { Spacer(minLength: 0) }
            WorktreeBar(console: console, initialCommitsOpen: expanded)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { barHeight.value = $0 }
            ComposerView(console: console, autoFocus: false)
        }
        .padding(16)
        .frame(width: width, alignment: .topLeading)
        .background(OrbitTokens.Palette.bgBase)
        .environment(app)
        .environment(\.colorScheme, scheme)

        let host = NSHostingView(rootView: content)
        host.frame = NSRect(x: 0, y: 0, width: width, height: 500)
        host.layoutSubtreeIfNeeded()
        let fitHeight = offered ?? host.fittingSize.height
        host.frame = NSRect(x: 0, y: 0, width: width, height: fitHeight)

        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
        window.contentView = host
        window.orderFrontRegardless()
        defer {
            window.contentView = nil
            window.orderOut(nil)
        }

        host.layoutSubtreeIfNeeded()
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))

        let rep = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
        host.cacheDisplay(in: host.bounds, to: rep)
        try XCTUnwrap(rep.representation(using: .png, properties: [:])).write(
            to: outputDir.appendingPathComponent("\(name).png")
        )
        return offered == nil ? fitHeight : barHeight.value
    }

    private final class BarHeight { var value: CGFloat = 0 }

    func testWorktreeBarCollapsedAndExpandedFrames() throws {
        let single = try makeConsole(sessionID: "S-SINGLE")
        let multi = try makeConsole(sessionID: "S-MULTI")

        let collapsedLightH = try capture("worktree-single-collapsed-light", console: single, expanded: false, scheme: .light)
        let expandedSingleH = try capture("worktree-single-expanded-light", console: single, expanded: true, scheme: .light)
        let collapsedMultiH = try capture("worktree-multi-collapsed-light", console: multi, expanded: false, scheme: .light)
        let expandedMultiLightH = try capture("worktree-multi-expanded-light", console: multi, expanded: true, scheme: .light)
        let expandedMultiDarkH = try capture("worktree-multi-expanded-dark", console: multi, expanded: true, scheme: .dark)

        XCTAssertGreaterThan(expandedSingleH, collapsedLightH + 50, "expanding 1 commit must grow the bar inline")
        XCTAssertGreaterThan(expandedMultiLightH, collapsedMultiH + 120, "expanding 3 commits + uncommitted must grow the bar inline")
        XCTAssertEqual(expandedMultiLightH, expandedMultiDarkH, accuracy: 2.0)

        // Given more height than it needs, as under a transcript, the open list stays as tall as its rows.
        let singleBar = try capture("worktree-single-collapsed-offered-light", console: single, expanded: false,
                                    scheme: .light, offered: 700)
        let singleOpenBar = try capture("worktree-single-expanded-offered-light", console: single, expanded: true,
                                        scheme: .light, offered: 700)
        XCTAssertLessThan(singleOpenBar, singleBar + 110, "one commit's open list must not stretch: \(singleBar) → \(singleOpenBar)")
        XCTAssertGreaterThan(singleOpenBar, singleBar + 50, "the open list must show its row and footer")
        let multiBar = try capture("worktree-multi-collapsed-offered-light", console: multi, expanded: false,
                                   scheme: .light, offered: 700)
        let multiOpenBar = try capture("worktree-multi-expanded-offered-light", console: multi, expanded: true,
                                       scheme: .light, offered: 700)
        XCTAssertGreaterThan(multiOpenBar, multiBar + 150, "four rows show whole: \(multiBar) → \(multiOpenBar)")
        XCTAssertLessThan(multiOpenBar, multiBar + 270, "and the list stays under its cap: \(multiBar) → \(multiOpenBar)")
    }
}
#endif

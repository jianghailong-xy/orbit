#if os(macOS)
import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Answers the session detail behind the Worktree changes sheet; every other request is a 404.
private final class DetailURLProtocol: URLProtocol, @unchecked Sendable {
    static let detail = #"""
    {"id":"S1","status":"COMPLETED","branch":"orbit/serve-readiness","baseSha":"e9f1c07aaaaaaa",
     "changedFiles":[{"path":"src/serve/readiness.ts","additions":120,"deletions":14,"status":"M"},
                     {"path":"src/serve/readiness.css","additions":38,"deletions":2,"status":"M"},
                     {"path":"src/serve/lanes/hourly.ts","additions":64,"deletions":0,"status":"A"},
                     {"path":"src/serve/old-lanes.ts","additions":0,"deletions":41,"status":"D"}],
     "branchCommits":[
      {"sha":"5c323c8aaaaaaaaa","subject":"feat(serve): show events max and expand rows for event/hour details","committedAt":"2026-12-09T07:00:00Z",
       "files":[{"path":"src/serve/readiness.ts","additions":42,"deletions":6},{"path":"src/serve/readiness.css","additions":12,"deletions":0}]},
      {"sha":"1caf45abbbbbbbbb","subject":"feat(serve): default hourly lanes to T-1 with day navigation","committedAt":"2026-12-09T06:24:00Z",
       "files":[{"path":"src/serve/lanes/hourly.ts","additions":30,"deletions":4}]},
      {"sha":"28b8f66ccccccccc","subject":"fix(serve): header sort must override search relevance","committedAt":"2026-12-09T06:19:00Z",
       "files":[{"path":"src/serve/readiness.ts","additions":9,"deletions":3}]},
      {"sha":"299676dddddddddd","subject":"style(serve): dark thin scrollbars on the readiness page","committedAt":"2026-12-09T06:12:00Z","savedBy":"session-end",
       "files":[{"path":"src/serve/readiness.css","additions":14,"deletions":0}]},
      {"sha":"93b9042eeeeeeeee","subject":"feat(serve): expand hourly lanes on the readiness page","committedAt":"2026-12-09T06:10:00Z",
       "files":[{"path":"src/serve/lanes/hourly.ts","additions":34,"deletions":0},{"path":"src/serve/old-lanes.ts","additions":0,"deletions":41}]},
      {"sha":"f4e22e8fffffffff","subject":"feat(serve): rank readiness search results by match quality","committedAt":"2026-12-09T05:43:00Z",
       "files":[{"path":"src/serve/readiness.ts","additions":40,"deletions":5}]}]}
    """#

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        let found = request.url!.path.hasSuffix("/sessions/S1")
        let response = HTTPURLResponse(url: request.url!, statusCode: found ? 200 : 404, httpVersion: nil,
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data((found ? Self.detail : #"{"error":"not found"}"#).utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

/// The Worktree changes sheet as it is presented: a real sheet on a window, both tabs, light and dark.
/// Set DIFF_SHEET_SHOTS_DIR to write the PNGs.
@MainActor
final class DiffSheetShotsTests: XCTestCase {
    func testWorktreeChangesSheet() throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [DetailURLProtocol.self]
        let baseURL = URL(string: "https://orbit.test")!
        let tokens = InMemoryTokenStore()
        let console = ConsoleModel(sessionID: "S1", baseURL: baseURL, tokenStore: tokens,
                                   attachments: AttachmentImageStore(baseURL: baseURL, tokenStore: tokens),
                                   session: URLSession(configuration: configuration))
        // Synchronous, so the run loop can be spun for the sheet below; the detail loads meanwhile.
        Task { await console.worktree.loadDetail() }
        for _ in 0..<50 where console.worktree.detail == nil { RunLoop.main.run(until: Date().addingTimeInterval(0.1)) }
        XCTAssertEqual(console.worktree.detail?.branchCommits?.count, 6)

        for scheme in [ColorScheme.light, .dark] {
            for allChanges in [false, true] {
                let host = NSHostingView(rootView: Color.clear
                    .frame(width: 760, height: 620)
                    .sheet(isPresented: .constant(true)) {
                        DiffSheet(console: console, startOnAllChanges: allChanges).frame(width: 600, height: 480)
                    })
                let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 760, height: 620),
                                      styleMask: [.titled], backing: .buffered, defer: false)
                window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
                window.contentView = host
                window.orderFrontRegardless()
                var sheet: NSWindow?
                for _ in 0..<40 where sheet == nil {
                    RunLoop.main.run(until: Date().addingTimeInterval(0.1))
                    sheet = window.attachedSheet
                }
                let shown = try XCTUnwrap(sheet, "the sheet was never presented")
                RunLoop.main.run(until: Date().addingTimeInterval(0.8))
                // The sheet's frame view, so the heading and the bottom buttons are in the picture too.
                let view = try XCTUnwrap(shown.contentView?.superview ?? shown.contentView)
                let bitmap = try XCTUnwrap(view.bitmapImageRepForCachingDisplay(in: view.bounds))
                view.cacheDisplay(in: view.bounds, to: bitmap)
                let name = "diff-sheet-\(allChanges ? "all-changes" : "commits")-\(scheme == .dark ? "dark" : "light")"
                if let output = ProcessInfo.processInfo.environment["DIFF_SHEET_SHOTS_DIR"] {
                    try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
                        .write(to: URL(fileURLWithPath: output).appendingPathComponent(name + ".png"))
                }
                window.endSheet(shown)
                shown.orderOut(nil)
                window.orderOut(nil)
            }
        }
    }
}
#endif

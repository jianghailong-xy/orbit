#if os(macOS)
import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Answers the session detail and the diff behind the Worktree changes sheet; every other request is a 404.
private final class ReviewURLProtocol: URLProtocol, @unchecked Sendable {
    static let detail = #"{"id": "S1", "status": "COMPLETED", "branch": "orbit/serve-readiness-3f9a2c", "baseSha": "e9f1c07aaaaaaa", "changedFiles": [{"path": "src/serve/readiness.ts", "additions": 9, "deletions": 3, "status": "M"}, {"path": "src/serve/readiness.css", "additions": 6, "deletions": 1, "status": "M"}, {"path": "src/serve/lanes/hourly.ts", "additions": 9, "deletions": 0, "status": "A"}, {"path": "src/serve/old-lanes.ts", "additions": 0, "deletions": 5, "status": "D"}, {"path": "dist/assets/logo.png", "additions": -1, "deletions": -1, "status": "A"}], "branchCommits": [{"sha": "5c323c8aaaaaaaaa", "subject": "feat(serve): show events max and expand rows for event/hour details", "committedAt": "2026-12-09T07:00:00Z", "body": "Readiness rows now carry the day's maximum event count, so the bar in each row reads against the busiest hour.\nExpanded rows show the event/hour breakdown.", "files": [{"path": "src/serve/readiness.ts", "additions": 9, "deletions": 3}, {"path": "src/serve/readiness.css", "additions": 6, "deletions": 1}]}, {"sha": "1caf45abbbbbbbbb", "subject": "feat(serve): default hourly lanes to T-1 with day navigation", "committedAt": "2026-12-09T06:24:00Z", "files": [{"path": "src/serve/lanes/hourly.ts", "additions": 9, "deletions": 0}, {"path": "src/serve/old-lanes.ts", "additions": 0, "deletions": 5}]}, {"sha": "28b8f66ccccccccc", "subject": "fix(serve): header sort must override search relevance", "committedAt": "2026-12-09T06:19:00Z", "files": [{"path": "src/serve/readiness.ts", "additions": 9, "deletions": 3}]}, {"sha": "299676dddddddddd", "subject": "style(serve): dark thin scrollbars on the readiness page", "committedAt": "2026-12-09T06:12:00Z", "savedBy": "session-end", "files": [{"path": "src/serve/readiness.css", "additions": 6, "deletions": 1}]}, {"sha": "93b9042eeeeeeeee", "subject": "feat(serve): ship the readiness logo", "committedAt": "2026-12-09T06:10:00Z", "files": [{"path": "dist/assets/logo.png", "additions": -1, "deletions": -1}]}]}"#
    static let diff = #"{"patches": [{"path": "src/serve/readiness.ts", "patch": "diff --git a/src/serve/readiness.ts b/src/serve/readiness.ts\nindex 3f1c2aa..8b0d9e1 100644\n--- a/src/serve/readiness.ts\n+++ b/src/serve/readiness.ts\n@@ -12,9 +12,14 @@ import { lanesFor } from './lanes/hourly';\n export interface ReadinessRow {\n   id: string;\n   events: number;\n-  hour: string;\n+  hour: string; // T-1 by default\n+  maxEvents: number;\n }\n \n-export function sortRows(rows: ReadinessRow[], key: string) {\n-  return rows.sort((a, b) => a[key] - b[key]);\n+export function sortRows(rows: ReadinessRow[], key: keyof ReadinessRow, relevance?: number[]) {\n+  // A header sort must override search relevance.\n+  const sorted = [...rows].sort((a, b) => compare(a[key], b[key]));\n+  if (relevance && key === 'id') return sorted;\n+  return sorted;\n }\n@@ -48,6 +53,8 @@ export function readinessPage(day: Date) {\n   const lanes = lanesFor(day);\n   const rows = lanes.map((lane) => toRow(lane));\n+  const max = Math.max(0, ...rows.map((r) => r.events));\n+  rows.forEach((r) => (r.maxEvents = max));\n   return { lanes, rows, title: \"Readiness\" };\n }\n \n", "truncated": false}, {"path": "src/serve/readiness.css", "patch": "diff --git a/src/serve/readiness.css b/src/serve/readiness.css\nindex 11aa22b..33cc44d 100644\n--- a/src/serve/readiness.css\n+++ b/src/serve/readiness.css\n@@ -3,4 +3,9 @@\n .readiness-table {\n-  overflow: auto;\n+  overflow: auto; /* thin dark scrollbars */\n+  scrollbar-width: thin;\n+  scrollbar-color: #3a3a3f transparent;\n }\n+.readiness-row.expanded {\n+  background: var(--bg-subtle);\n+}\n", "truncated": false}, {"path": "src/serve/lanes/hourly.ts", "patch": "diff --git a/src/serve/lanes/hourly.ts b/src/serve/lanes/hourly.ts\nnew file mode 100644\nindex 0000000..5e6f7a8\n--- /dev/null\n+++ b/src/serve/lanes/hourly.ts\n@@ -0,0 +1,9 @@\n+// Hourly lanes default to yesterday (T-1).\n+export function lanesFor(day: Date, offsetDays = 1) {\n+  const start = new Date(day.getTime() - offsetDays * 86400000);\n+  const lanes = [];\n+  for (let h = 0; h < 24; h++) {\n+    lanes.push({ hour: h, start: new Date(start.getTime() + h * 3600000) });\n+  }\n+  return lanes;\n+}\n", "truncated": false}, {"path": "src/serve/old-lanes.ts", "patch": "diff --git a/src/serve/old-lanes.ts b/src/serve/old-lanes.ts\ndeleted file mode 100644\nindex 9a8b7c6..0000000\n--- a/src/serve/old-lanes.ts\n+++ /dev/null\n@@ -1,5 +0,0 @@\n-export function oldLanes() {\n-  return [];\n-}\n-\n-export const LEGACY = true;\n", "truncated": false}]}"#

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        let path = request.url!.path
        let body = path.hasSuffix("/sessions/S1") ? Self.detail : path.hasSuffix("/sessions/S1/diff") ? Self.diff : nil
        let response = HTTPURLResponse(url: request.url!, statusCode: body == nil ? 404 : 200, httpVersion: nil,
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data((body ?? #"{"error":"not found"}"#).utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

/// The Worktree changes sheet as it is presented: a real sheet on a window, opened on a commit in the split view
/// and on All changes in the unified one, light and dark. Set DIFF_SHEET_SHOTS_DIR to write the PNGs.
@MainActor
final class DiffSheetShotsTests: XCTestCase {
    func testWorktreeChangesSheet() throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ReviewURLProtocol.self]
        let baseURL = URL(string: "https://orbit.test")!
        let tokens = InMemoryTokenStore()
        let console = ConsoleModel(sessionID: "S1", baseURL: baseURL, tokenStore: tokens,
                                   attachments: AttachmentImageStore(baseURL: baseURL, tokenStore: tokens),
                                   session: URLSession(configuration: configuration))
        // Synchronous, so the run loop can be spun for the sheet below; the detail loads meanwhile.
        Task { await console.worktree.loadDetail() }
        for _ in 0..<50 where console.worktree.detail == nil { RunLoop.main.run(until: Date().addingTimeInterval(0.1)) }
        XCTAssertEqual(console.worktree.detail?.branchCommits?.count, 5)

        let defaults = UserDefaults.standard
        let savedMode = defaults.object(forKey: "wt-diff-mode")
        let savedWidth = defaults.object(forKey: "wt-diff-list-width")
        let savedSize = defaults.object(forKey: WorktreeReviewSheet.sizeKey)
        defer {
            defaults.set(savedMode, forKey: "wt-diff-mode")
            defaults.set(savedWidth, forKey: "wt-diff-list-width")
            defaults.set(savedSize, forKey: WorktreeReviewSheet.sizeKey)
        }
        defaults.removeObject(forKey: "wt-diff-list-width")
        defaults.removeObject(forKey: WorktreeReviewSheet.sizeKey)

        let cases: [(name: String, allChanges: Bool, mode: WorktreeDiff.Mode)] = [
            ("commit-split", false, .split),
            ("all-changes-unified", true, .unified),
        ]
        for scheme in [ColorScheme.light, .dark] {
            for shot in cases {
                defaults.set(shot.mode.rawValue, forKey: "wt-diff-mode")
                let host = NSHostingView(rootView: Color.clear
                    .frame(width: 1400, height: 900)
                    .sheet(isPresented: .constant(true)) {
                        DiffSheet(console: console, startOnAllChanges: shot.allChanges)
                    })
                let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1400, height: 900),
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
                // The diff loads after the sheet appears.
                for _ in 0..<50 where console.worktree.diff.isEmpty { RunLoop.main.run(until: Date().addingTimeInterval(0.1)) }
                XCTAssertEqual(console.worktree.diff.count, 4)
                RunLoop.main.run(until: Date().addingTimeInterval(1.0))
                // The sheet's frame view, so the heading and the bottom buttons are in the picture too.
                let view = try XCTUnwrap(shown.contentView?.superview ?? shown.contentView)
                let bitmap = try XCTUnwrap(view.bitmapImageRepForCachingDisplay(in: view.bounds))
                view.cacheDisplay(in: view.bounds, to: bitmap)
                let name = "diff-sheet-\(shot.name)-\(scheme == .dark ? "dark" : "light")"
                try write(bitmap, name)

                // The sheet can be resized, opens smaller than its window, and keeps a size it is given.
                XCTAssertTrue(shown.styleMask.contains(.resizable), "the sheet's window must be resizable")
                let opened = try XCTUnwrap(shown.contentView).frame.size
                let expected = WorktreeDiff.sheetSize(room: window.contentLayoutRect.size, remembered: nil)
                XCTAssertEqual(opened.width, expected.width, accuracy: 1, "opened at \(opened)")
                XCTAssertEqual(opened.height, expected.height, accuracy: 1, "opened at \(opened)")
                if scheme == .light, !shot.allChanges {
                    shown.setContentSize(NSSize(width: 1000, height: 640))
                    RunLoop.main.run(until: Date().addingTimeInterval(1.0))
                    let resized = try XCTUnwrap(shown.contentView).frame.size
                    XCTAssertEqual(resized.width, 1000, accuracy: 1, "a resized sheet must keep its size, not snap back: \(resized)")
                    XCTAssertEqual(resized.height, 640, accuracy: 1, "a resized sheet must keep its size, not snap back: \(resized)")
                    // contentMinSize holds a drag of the edge (code can set any size, so that is what is checked),
                    // as it stands when a drag starts.
                    NotificationCenter.default.post(name: NSWindow.willStartLiveResizeNotification, object: shown)
                    XCTAssertEqual(shown.contentMinSize, WorktreeDiff.sheetMinimum)
                    let small = try XCTUnwrap(view.bitmapImageRepForCachingDisplay(in: view.bounds))
                    view.cacheDisplay(in: view.bounds, to: small)
                    try write(small, "diff-sheet-resized-1000x640-light")
                }
                window.endSheet(shown)
                shown.orderOut(nil)
                window.orderOut(nil)
            }
        }
    }

    private func write(_ bitmap: NSBitmapImageRep, _ name: String) throws {
        guard let output = ProcessInfo.processInfo.environment["DIFF_SHEET_SHOTS_DIR"] else { return }
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
            .write(to: URL(fileURLWithPath: output).appendingPathComponent(name + ".png"))
    }
}
#endif

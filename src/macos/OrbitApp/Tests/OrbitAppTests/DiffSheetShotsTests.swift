#if os(macOS)
import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// Answers the session detail and the diff behind the Worktree changes window: S1 has five commits, S2 the same
/// files with none (so the window opens on All changes). Every other request is a 404.
private final class ReviewURLProtocol: URLProtocol, @unchecked Sendable {
    static let detail = #"{"id": "S1", "status": "COMPLETED", "branch": "orbit/serve-readiness-3f9a2c", "baseSha": "e9f1c07aaaaaaa", "changedFiles": [{"path": "src/serve/readiness.ts", "additions": 9, "deletions": 3, "status": "M"}, {"path": "src/serve/readiness.css", "additions": 6, "deletions": 1, "status": "M"}, {"path": "src/serve/lanes/hourly.ts", "additions": 9, "deletions": 0, "status": "A"}, {"path": "src/serve/old-lanes.ts", "additions": 0, "deletions": 5, "status": "D"}, {"path": "dist/assets/logo.png", "additions": -1, "deletions": -1, "status": "A"}], "branchCommits": [{"sha": "5c323c8aaaaaaaaa", "subject": "feat(serve): show events max and expand rows for event/hour details", "committedAt": "2026-12-09T07:00:00Z", "body": "Readiness rows now carry the day's maximum event count, so the bar in each row reads against the busiest hour.\nExpanded rows show the event/hour breakdown.", "files": [{"path": "src/serve/readiness.ts", "additions": 9, "deletions": 3}, {"path": "src/serve/readiness.css", "additions": 6, "deletions": 1}]}, {"sha": "1caf45abbbbbbbbb", "subject": "feat(serve): default hourly lanes to T-1 with day navigation", "committedAt": "2026-12-09T06:24:00Z", "files": [{"path": "src/serve/lanes/hourly.ts", "additions": 9, "deletions": 0}, {"path": "src/serve/old-lanes.ts", "additions": 0, "deletions": 5}]}, {"sha": "28b8f66ccccccccc", "subject": "fix(serve): header sort must override search relevance", "committedAt": "2026-12-09T06:19:00Z", "files": [{"path": "src/serve/readiness.ts", "additions": 9, "deletions": 3}]}, {"sha": "299676dddddddddd", "subject": "style(serve): dark thin scrollbars on the readiness page", "committedAt": "2026-12-09T06:12:00Z", "savedBy": "session-end", "files": [{"path": "src/serve/readiness.css", "additions": 6, "deletions": 1}]}, {"sha": "93b9042eeeeeeeee", "subject": "feat(serve): ship the readiness logo", "committedAt": "2026-12-09T06:10:00Z", "files": [{"path": "dist/assets/logo.png", "additions": -1, "deletions": -1}]}]}"#
    static let diff = #"{"patches": [{"path": "src/serve/readiness.ts", "patch": "diff --git a/src/serve/readiness.ts b/src/serve/readiness.ts\nindex 3f1c2aa..8b0d9e1 100644\n--- a/src/serve/readiness.ts\n+++ b/src/serve/readiness.ts\n@@ -12,9 +12,14 @@ import { lanesFor } from './lanes/hourly';\n export interface ReadinessRow {\n   id: string;\n   events: number;\n-  hour: string;\n+  hour: string; // T-1 by default\n+  maxEvents: number;\n }\n \n-export function sortRows(rows: ReadinessRow[], key: string) {\n-  return rows.sort((a, b) => a[key] - b[key]);\n+export function sortRows(rows: ReadinessRow[], key: keyof ReadinessRow, relevance?: number[]) {\n+  // A header sort must override search relevance.\n+  const sorted = [...rows].sort((a, b) => compare(a[key], b[key]));\n+  if (relevance && key === 'id') return sorted;\n+  return sorted;\n }\n@@ -48,6 +53,8 @@ export function readinessPage(day: Date) {\n   const lanes = lanesFor(day);\n   const rows = lanes.map((lane) => toRow(lane));\n+  const max = Math.max(0, ...rows.map((r) => r.events));\n+  rows.forEach((r) => (r.maxEvents = max));\n   return { lanes, rows, title: \"Readiness\" };\n }\n \n", "truncated": false}, {"path": "src/serve/readiness.css", "patch": "diff --git a/src/serve/readiness.css b/src/serve/readiness.css\nindex 11aa22b..33cc44d 100644\n--- a/src/serve/readiness.css\n+++ b/src/serve/readiness.css\n@@ -3,4 +3,9 @@\n .readiness-table {\n-  overflow: auto;\n+  overflow: auto; /* thin dark scrollbars */\n+  scrollbar-width: thin;\n+  scrollbar-color: #3a3a3f transparent;\n }\n+.readiness-row.expanded {\n+  background: var(--bg-subtle);\n+}\n", "truncated": false}, {"path": "src/serve/lanes/hourly.ts", "patch": "diff --git a/src/serve/lanes/hourly.ts b/src/serve/lanes/hourly.ts\nnew file mode 100644\nindex 0000000..5e6f7a8\n--- /dev/null\n+++ b/src/serve/lanes/hourly.ts\n@@ -0,0 +1,9 @@\n+// Hourly lanes default to yesterday (T-1).\n+export function lanesFor(day: Date, offsetDays = 1) {\n+  const start = new Date(day.getTime() - offsetDays * 86400000);\n+  const lanes = [];\n+  for (let h = 0; h < 24; h++) {\n+    lanes.push({ hour: h, start: new Date(start.getTime() + h * 3600000) });\n+  }\n+  return lanes;\n+}\n", "truncated": false}, {"path": "src/serve/old-lanes.ts", "patch": "diff --git a/src/serve/old-lanes.ts b/src/serve/old-lanes.ts\ndeleted file mode 100644\nindex 9a8b7c6..0000000\n--- a/src/serve/old-lanes.ts\n+++ /dev/null\n@@ -1,5 +0,0 @@\n-export function oldLanes() {\n-  return [];\n-}\n-\n-export const LEGACY = true;\n", "truncated": false}]}"#

    /// S1's detail without its commits.
    static let noCommits: String = {
        var object = try! JSONSerialization.jsonObject(with: Data(detail.utf8)) as! [String: Any]
        object["id"] = "S2"
        object.removeValue(forKey: "branchCommits")
        return String(decoding: try! JSONSerialization.data(withJSONObject: object), as: UTF8.self)
    }()

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}

    override func startLoading() {
        let path = request.url!.path
        let body = path.hasSuffix("/sessions/S1") ? Self.detail : path.hasSuffix("/sessions/S2") ? Self.noCommits
            : path.hasSuffix("/diff") ? Self.diff : nil
        let response = HTTPURLResponse(url: request.url!, statusCode: body == nil ? 404 : 200, httpVersion: nil,
                                       headerFields: ["Content-Type": "application/json"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data((body ?? #"{"error":"not found"}"#).utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

/// The Worktree changes window's review (`WorktreeReviewView`, board docs/mocks/macos-worktree-review-window) in a
/// window at the size it opens at: on the newest commit in the split view, and on All changes in the unified one for
/// a session with no commits, light and dark; then at its smallest size, where its three columns must still lay out.
/// Set DIFF_SHEET_SHOTS_DIR to write the PNGs.
@MainActor
final class DiffSheetShotsTests: XCTestCase {
    /// The window's `defaultSize` in `OrbitApp`.
    private static let opening = CGSize(width: 1200, height: 820)

    private func console(_ id: String) -> ConsoleModel {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ReviewURLProtocol.self]
        let baseURL = URL(string: "https://orbit.test")!
        let tokens = InMemoryTokenStore()
        return ConsoleModel(sessionID: id, baseURL: baseURL, tokenStore: tokens,
                            attachments: AttachmentImageStore(baseURL: baseURL, tokenStore: tokens),
                            session: URLSession(configuration: configuration))
    }

    func testWorktreeChangesWindow() throws {
        _ = NSApplication.shared
        let app = AppModel()
        let defaults = UserDefaults.standard
        let savedMode = defaults.object(forKey: "wt-diff-mode")
        defer { defaults.set(savedMode, forKey: "wt-diff-mode") }

        let cases: [(name: String, session: String, commits: Int, mode: WorktreeDiff.Mode, size: CGSize)] = [
            ("commit-split", "S1", 5, .split, Self.opening),
            ("all-changes-unified", "S2", 0, .unified, Self.opening),
            ("commit-split-minimum", "S1", 5, .split, WorktreeDiff.sheetMinimum),
        ]
        for scheme in [ColorScheme.light, .dark] {
            for shot in cases {
                let console = console(shot.session)
                // Synchronous, so the run loop can be spun for the window below; the detail loads meanwhile.
                Task { await console.worktree.loadDetail() }
                for _ in 0..<50 where console.worktree.detail == nil { RunLoop.main.run(until: Date().addingTimeInterval(0.1)) }
                XCTAssertEqual(console.worktree.detail?.branchCommits?.count ?? 0, shot.commits, shot.name)

                defaults.set(shot.mode.rawValue, forKey: "wt-diff-mode")
                let host = NSHostingView(rootView: WorktreeReviewView(console: console)
                    .environment(app)
                    .frame(width: shot.size.width, height: shot.size.height))
                let window = NSWindow(contentRect: NSRect(origin: .zero, size: shot.size),
                                      styleMask: [.titled, .resizable], backing: .buffered, defer: false)
                window.appearance = NSAppearance(named: scheme == .dark ? .darkAqua : .aqua)
                window.contentView = host
                window.orderFrontRegardless()
                // The diff loads once the review is on screen.
                for _ in 0..<50 where console.worktree.diff.isEmpty { RunLoop.main.run(until: Date().addingTimeInterval(0.1)) }
                XCTAssertEqual(console.worktree.diff.count, 4, shot.name)
                RunLoop.main.run(until: Date().addingTimeInterval(1.0))
                host.layoutSubtreeIfNeeded()
                XCTAssertEqual(host.frame.size.width, shot.size.width, accuracy: 1, "\(shot.name): laid out at \(host.frame.size)")
                XCTAssertEqual(host.frame.size.height, shot.size.height, accuracy: 1, "\(shot.name): laid out at \(host.frame.size)")
                let bitmap = try XCTUnwrap(host.bitmapImageRepForCachingDisplay(in: host.bounds))
                host.cacheDisplay(in: host.bounds, to: bitmap)
                try write(bitmap, "worktree-window-\(shot.name)-\(scheme == .dark ? "dark" : "light")")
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

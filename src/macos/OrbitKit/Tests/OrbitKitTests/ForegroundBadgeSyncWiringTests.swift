import Foundation
import XCTest

/// Regression guards for iOS foreground badge reconciliation.
///
/// While Orbit is backgrounded on iOS, APNs alert/silent pushes update the SpringBoard app-icon
/// badge directly without updating `AppModel.lastBadge`. If `didWriteBadge` stayed `true` across
/// background/foreground transitions, returning to the app with 0 needs-you sessions matched the
/// cached `lastBadge == nil` and skipped `updateDockBadge(nil)`, leaving a stale `1` on the icon
/// even when there were no to-dos. Every branch of `fetchOpenSessions()` (`.unchanged`,
/// single-row replacement, and full snapshot) must also pass through `syncOSBadge`.
final class ForegroundBadgeSyncWiringTests: XCTestCase {
    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String {
            "\(path) wasn't found above this test. If it moved, point this check at its new home — "
                + "don't delete the check."
        }
    }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir.deleteLastPathComponent()
        }
        throw SourceMissing(path: relative)
    }

    private func slice(_ text: String, from start: String, to end: String) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`")
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`")
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    private func code(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }

    func testIOSAppInvalidatesCachedOSBadgeOnActive() throws {
        let ios = try source("src/ios/Sources/OrbitiOSApp.swift")
        let active = code(try slice(ios, from: "case .active:", to: "default:"))
        let invalidate = try XCTUnwrap(active.range(of: "model.invalidateOSBadge()"),
                                       "returning to .active must invalidate cached OS badge state")
        let guardBg = try XCTUnwrap(active.range(of: "guard didBackground else"))
        XCTAssertLessThan(invalidate.lowerBound, guardBg.lowerBound,
                          "invalidation should run on every return to .active, not only after .background")
    }

    func testInvalidateOSBadgeClearsBothBadgeAndDeliveredApprovalCaches() throws {
        let app = try source("src/macos/OrbitApp/Sources/OrbitApp/AppModel.swift")
        let invalidate = code(try slice(app, from: "func invalidateOSBadge() {", to: "\n    }"))
        XCTAssertTrue(invalidate.contains("didWriteBadge = false"))
        XCTAssertTrue(invalidate.contains("lastNeedsYou = nil"))
    }

    func testFetchOpenSessionsReconcilesBadgeOnUnchangedAndFastPaths() throws {
        let app = try source("src/macos/OrbitApp/Sources/OrbitApp/AppModel.swift")
        let fetch = code(try slice(app, from: "private func fetchOpenSessions() async -> Bool {",
                                   to: "private func applySessionSnapshot("))
        let unchanged = try slice(fetch, from: "guard case .list(let list)", to: "return true")
        XCTAssertTrue(unchanged.contains("syncOSBadge(menuSummary.badge)"),
                      "an .unchanged Open list response must still reconcile an invalidated OS badge")

        let fastPath = try slice(fetch, from: "if openListIsReaderBase", to: "} else {")
        XCTAssertTrue(fastPath.contains("syncOSBadge(menuSummary.badge)"),
                      "the single-row replacement fast path must still reconcile an invalidated OS badge")

        let snapshot = code(try slice(app, from: "private func applySessionSnapshot(",
                                      to: "private func post("))
        XCTAssertTrue(snapshot.contains("syncOSBadge(summary.badge"))

        let singleRow = code(try slice(app, from: "private func applySessionRow(",
                                       to: "private func adoptOpenOrder("))
        XCTAssertTrue(singleRow.contains("syncOSBadge(derived.menu.badge"))
    }
}

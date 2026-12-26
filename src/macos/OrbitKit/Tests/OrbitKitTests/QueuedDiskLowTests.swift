import Foundation
import XCTest
@testable import OrbitKit

/// A new session Keep Free holds (queuedReason `disk_below_floor`), case for case with Android
/// `QueuedDiskLowTest`. Its words are web `runnerSlots.ts`'s, read back as text.
final class QueuedDiskLowTests: XCTestCase {
    func testHeldByKeepFreeAndNoOtherGate() throws {
        XCTAssertTrue(QueuedDiskLow.holds(try QueuedCapacityTests.row("disk_below_floor")))
        for reason in ["runner_at_capacity", "runner_updating", "runner_offline", nil] {
            XCTAssertFalse(QueuedDiskLow.holds(try QueuedCapacityTests.row(reason)), String(describing: reason))
        }
        // Only while queued: a row that has started is held by nothing.
        XCTAssertFalse(QueuedDiskLow.holds(try QueuedCapacityTests.row("disk_below_floor", status: "RUNNING", runState: "RUNNING")))
    }

    func testTheListAndHeaderSayLowDiskSpace() throws {
        let row = try QueuedCapacityTests.row("disk_below_floor")
        XCTAssertEqual(SessionLine.make(for: row, live: true).text, "Low disk space")
        XCTAssertEqual(SessionHeader.statusWord(for: row), "Low disk space")
        // Amber, as a draining runner's line is: only the owner can free the space (board S2).
        XCTAssertEqual(SessionLine.make(for: row, live: true).tone, .warning)
    }

    /// The workspace row's amber badge (board workspace-disk-low-mark, B): a workspace with a
    /// held session, and no other.
    func testTheWorkspaceOfAHeldSessionIsMarked() throws {
        func row(_ id: String, agent: String, _ reason: String?, runState: String = "QUEUED") throws -> Session {
            var fields: [String: Any] = ["id": id, "status": "PENDING", "runState": runState, "agentId": agent]
            if let reason { fields["queuedReason"] = reason }
            return try JSONDecoder().decode(Session.self, from: JSONSerialization.data(withJSONObject: fields))
        }
        let list = [try row("a", agent: "w1", "disk_below_floor"), try row("b", agent: "w1", nil),
                    try row("c", agent: "w2", "runner_at_capacity"),
                    try row("d", agent: "w3", "disk_below_floor", runState: "RUNNING")]
        XCTAssertEqual(WorkspaceActivityLogic.diskHeldWorkspaceIDs(list), ["w1"])

        // A row event keeps the mark as the full derivation reads it: on when held, off when it starts.
        var derived = OpenListDerived(list)
        XCTAssertEqual(derived.activity?.diskHeldWorkspaceIDs, ["w1"])
        var next = list
        next[0] = try row("a", agent: "w1", nil, runState: "RUNNING")
        derived.replace(list[0], with: next[0], in: next)
        XCTAssertEqual(derived.activity?.diskHeldWorkspaceIDs, [])
        XCTAssertEqual(derived, OpenListDerived(next))
    }

    func testTheWordsAreTheWebs() throws {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        var copy: String?
        for _ in 0..<12 {
            let file = dir.appendingPathComponent("src/web/src/lib/runnerSlots.ts")
            if FileManager.default.fileExists(atPath: file.path) { copy = try String(contentsOf: file, encoding: .utf8); break }
            dir = dir.deletingLastPathComponent()
        }
        let web = try XCTUnwrap(copy, "src/web/src/lib/runnerSlots.ts was not found above this test file")
        XCTAssertTrue(web.contains("case '\(QueuedDiskLow.reason)':"))
        // The web draws these from the catalog; each Swift word is that key's English, and the key has its own Chinese.
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let words: [(String, String, String)] = [
            ("DISK_LOW_TITLE", OrbitL10n.Projects.runnerDiskLow, QueuedDiskLow.title),
            ("DISK_LOW_WAIT", OrbitL10n.Projects.runnerDiskLowWait, QueuedDiskLow.wait),
            ("DISK_LOW_START_ANYWAY", OrbitL10n.Projects.runnerStartAnyway, QueuedDiskLow.startAnyway),
            ("DISK_LOW_START_ANYWAY_FAILED", OrbitL10n.Projects.runnerStartAnywayFailed, QueuedDiskLow.startAnywayFailed),
        ]
        for (name, key, value) in words {
            XCTAssertTrue(web.contains("export const \(name) = englishT('\(key)');"), "runnerSlots.ts lost \(name)")
            XCTAssertEqual(en.t(key), value)
            XCTAssertNotEqual(zh.t(key), value, "\(key) has no Chinese of its own")
        }
        XCTAssertEqual(zh.t(OrbitL10n.Projects.runnerDiskLow), "磁盘空间不足")
        XCTAssertEqual(zh.t(OrbitL10n.Projects.runnerStartAnyway), "仍然开始")
    }
}

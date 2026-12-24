import Foundation
import XCTest
@testable import OrbitKit

final class CoordinatorCleanStartTests: XCTestCase {
    private struct FixtureMissing: Error, CustomStringConvertible {
        var description: String {
            "contracts/coordinator-clean-start.fixtures.json was not found above \(#filePath). If it moved, update this check."
        }
    }

    private func fixture() throws -> [String: Any] {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent("contracts/coordinator-clean-start.fixtures.json")
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: candidate)) as? [String: Any])
            }
            dir.deleteLastPathComponent()
        }
        throw FixtureMissing()
    }

    private func items(_ fixture: [String: Any]) throws -> [TranscriptItem] {
        try XCTUnwrap(fixture["loaded"] as? [[String: Any]]).enumerated().map { idx, row in
            .user(UserBubble(id: try XCTUnwrap(row["id"] as? String), text: "Hello",
                             ts: try XCTUnwrap(row["ts"] as? String), pending: false, queued: false,
                             seq: 10 + idx))
        }
    }

    func testCountsAndNoteCopyMatchSharedFixture() throws {
        let fixture = try fixture()
        let createdAt = try XCTUnwrap(fixture["createdAt"] as? String)
        for row in try XCTUnwrap(fixture["counts"] as? [[String: Any]]) {
            let counts = CoordinatorCleanStart.counts(
                createdAt: createdAt, decisions: try XCTUnwrap(row["decisions"] as? [String]),
                merges: try XCTUnwrap(row["merges"] as? [String]))
            let expected = try XCTUnwrap(row["expect"] as? [String: Int])
            XCTAssertEqual(counts.decisions, expected["decisions"])
            XCTAssertEqual(counts.merges, expected["merges"])
        }
        for row in try XCTUnwrap(fixture["noteLine"] as? [[String: Any]]) {
            XCTAssertEqual(CoordinatorHandoffCopy.historyBefore(
                try XCTUnwrap(row["decisions"] as? Int), try XCTUnwrap(row["merges"] as? Int)),
                row["expect"] as? String)
        }
        XCTAssertEqual(CoordinatorHandoffCopy.openPrevious, fixture["openPrevious"] as? String)
    }

    func testMissingOrUnreadableCreationCountsNothing() throws {
        let stamp = "2026-11-15T09:00:00.000Z"
        let starts: [String?] = [nil, "not a stamp"]
        for createdAt in starts {
            let counts = CoordinatorCleanStart.counts(createdAt: createdAt, decisions: [stamp], merges: [stamp])
            XCTAssertEqual(counts.decisions, 0)
            XCTAssertEqual(counts.merges, 0)
        }
    }

    func testBuildPlacesHeadMarkersOnlyOnPage1AndRoutesLiveBlockersWhenPaged() throws {
        let fixture = try fixture()
        func record(_ id: String, at stamp: String, afterSeq: TimelineMarkerPlacement) -> DeliveredDecisionCard {
            let closed = ProjectClosedQuestion(
                itemId: id, question: CoordinatorQuestion(question: "Continue?"),
                askedAt: stamp, resolvedAt: stamp)
            return DeliveredDecisionCard(kind: .coordinatorQuestionRecord(record: closed),
                                         placement: .afterSeq(afterSeq, at: stamp))
        }
        let head = record("current", at: "2026-11-16T15:05:00.000Z", afterSeq: .head)
        let open = DeliveredDecisionCard(kind: .escalatedItem(itemID: "open"),
                                         placement: .afterSeq(.head, at: "2026-11-15T09:00:00.000Z"))
        var state = TranscriptState()
        state.items = try items(fixture)
        state.oldestSeq = 10

        // Page 1 loaded (`canPageOlder == false`): head markers render oldest-first above items.
        let page1 = TranscriptRows.build(
            state: state, statusCards: [], canPageOlder: false, showWorkingIndicator: false,
            decisionCards: [head, open])
        XCTAssertEqual(page1.map(\.id), [open.id, head.id] + state.items.map(\.id) + ["transcript-bottom"])

        // Older pages remain (`canPageOlder == true`): head historical record is withheld in
        // `hiddenRecords`, while a live head blocker routes to `.earlierBlockersHeader`.
        let paged = TranscriptRows.build(
            state: state, statusCards: [], canPageOlder: true, showWorkingIndicator: false,
            decisionCards: [head, open])
        XCTAssertEqual(paged.map(\.id),
                       ["load-older-10"] + state.items.map(\.id)
                       + ["earlier-blockers-header", open.id, "transcript-bottom"])
        XCTAssertEqual(paged.first, .loadOlder(cursor: 10, hiddenRecords: 1))
    }
}

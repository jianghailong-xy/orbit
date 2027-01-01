import Foundation
import XCTest
@testable import OrbitKit

/// Evidence decisions an agent recorded one after another, drawn as one card on the phone.
final class DecisionRecordsTests: XCTestCase {
    private func record(_ n: Int, _ decision: EvidenceDecisionAnswer = .confirm, by: String = "AGENT") -> RecordedEvidenceDecision {
        RecordedEvidenceDecision(taskId: "task-\(n)", title: "Task \(n)", projectId: nil, evidenceRevision: "1",
                                 decision: decision, note: nil, decidedAt: "2026-12-2\(n)T05:02:00.000Z", decidedByType: by)
    }

    private func row(_ record: RecordedEvidenceDecision) -> TranscriptRow {
        .decisionCard(DeliveredDecisionCard(kind: .evidenceDecisionReceipt(decided: record)))
    }

    func testRecordsWithNothingBetweenThemAreOneRow() {
        let rows = [row(record(1)), row(record(2)), row(record(3)), .bottom]
        let runs = DecisionRecords.runs(rows)
        XCTAssertEqual(runs.map(\.headID), [rows[0].id])
        XCTAssertEqual(runs.first?.memberIDs, rows.prefix(3).map(\.id))
        XCTAssertEqual(runs.first?.decided.map(\.taskId), ["task-1", "task-2", "task-3"])
        XCTAssertEqual(DecisionRecords.fold(rows, runs: runs).map(\.id), [rows[0].id, rows[3].id])
    }

    func testOneOnItsOwnAndAPersonsDecisionKeepTheirOwnCards() {
        let apart = [row(record(1)), .working, row(record(2)), .bottom]
        XCTAssertEqual(DecisionRecords.runs(apart), [])
        XCTAssertEqual(DecisionRecords.fold(apart, runs: []).map(\.id), apart.map(\.id))

        let mixed = [row(record(1)), row(record(2)), row(record(3, by: "USER")), row(record(4))]
        XCTAssertEqual(DecisionRecords.runs(mixed).map(\.memberIDs), [[mixed[0].id, mixed[1].id]])
    }

    func testTheHeadCountsAndNamesWhatWasSentBack() {
        let confirmed = [record(1), record(2)]
        XCTAssertEqual(DecisionRecords.heading(confirmed), "An agent recorded 2 decisions")
        XCTAssertTrue(DecisionRecords.summary(confirmed).hasSuffix(" · all confirmed"))
        XCTAssertNil(DecisionRecords.sentBack(confirmed))

        let mixed = confirmed + [record(3, .sendBack)]
        XCTAssertTrue(DecisionRecords.summary(mixed).hasSuffix(" · 2 confirmed"))
        XCTAssertEqual(DecisionRecords.sentBack(mixed), "1 sent back")
        XCTAssertEqual(DecisionRecords.heading(mixed, l10n: OrbitL10n(.zhHans)), "智能体记录了 3 项裁定")
    }

    func testOnlyTheLatestFourShowAtFirst() {
        let records = (1...6).map { record($0) }
        XCTAssertEqual(DecisionRecords.earlier(records).map(\.taskId), ["task-1", "task-2"])
        XCTAssertEqual(DecisionRecords.earlier(Array(records.prefix(4))), [])
    }
}

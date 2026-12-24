import Foundation
import XCTest
@testable import OrbitKit

/// The iPhone's settled-items fold (board docs/mocks/owner-card-ios-text, D1 = A).
final class OwnerCardPhoneTextTests: XCTestCase {

    // MARK: D1 = A — the settled fold

    private func card(_ itemID: String) -> TranscriptRow {
        .decisionCard(DeliveredDecisionCard(kind: .escalatedItem(itemID: itemID)))
    }

    func testSettledCardsAboveAnOpenOneFoldIntoOneRowThatExpandsInPlace() {
        let rows: [TranscriptRow] = [card("a"), card("b"), card("open"), .bottom]
        let standing: (String) -> SettledExceptionFold.Standing = {
            $0 == "open" ? .open : .settled(receipt: ExceptionCards.handled)
        }
        let runs = SettledExceptionFold.runs(rows, standing: standing)
        XCTAssertEqual(runs.count, 1)
        XCTAssertEqual(runs[0].count, 2)
        XCTAssertEqual(runs[0].headID, rows[0].id)
        XCTAssertEqual(runs[0].memberIDs, [rows[0].id, rows[1].id])
        XCTAssertEqual(runs[0].line, "2 marked as handled")

        let folded = SettledExceptionFold.fold(rows, runs: runs, expanded: [])
        XCTAssertEqual(folded.map(\.id), [rows[0].id, rows[2].id, rows[3].id],
                       "folded: one row in the run's place, then the open card")
        let opened = SettledExceptionFold.fold(rows, runs: runs, expanded: [runs[0].headID])
        XCTAssertEqual(opened.map(\.id), rows.map(\.id), "Show draws every settled card again, in place")
    }

    func testOnlyARunDirectlyAboveAnOpenCardFolds() {
        let rows: [TranscriptRow] = [card("a"), .bottom, card("b"), card("open"), card("c")]
        let runs = SettledExceptionFold.runs(rows) { $0 == "open" ? .open : .settled(receipt: nil) }
        XCTAssertEqual(runs.map(\.memberIDs), [[rows[2].id]],
                       "a settled card cut off by another row, or under the open one, stays as it is")
        XCTAssertEqual(runs[0].line, "1 no longer open")
        XCTAssertEqual(SettledExceptionFold.runs(rows) { _ in .settled(receipt: nil) }, [],
                       "nothing open, nothing folded")
    }

    func testAMixOfEndingsReadsSettled() {
        XCTAssertEqual(SettledExceptionFold.line(receipts: [ExceptionCards.accepted, ExceptionCards.handled]),
                       "2 settled")
        XCTAssertEqual(SettledExceptionFold.line(receipts: [ExceptionCards.handled]), "1 marked as handled")
    }
}

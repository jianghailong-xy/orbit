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

    // MARK: the fold row, in both languages

    /// The fold row: one catalog template with the count and the word in it, and a fallback word
    /// for the cards that ended somewhere else.
    func testTheFoldRowIsOneTemplateInBothLanguages() {
        typealias P = OrbitL10n.Projects
        let en = OrbitL10n(.en), zh = OrbitL10n(.zhHans)
        XCTAssertEqual(SettledExceptionFold.noLongerOpenWord, en.t(P.projectExceptionFoldNoLongerOpen))
        XCTAssertEqual(SettledExceptionFold.Words(zh).noLongerOpenWord,
                       zh.t(P.projectExceptionFoldNoLongerOpen))
        XCTAssertNotEqual(zh.t(P.projectExceptionFoldNoLongerOpen),
                          en.t(P.projectExceptionFoldNoLongerOpen), "the fallback word has no Chinese")
        XCTAssertEqual(SettledExceptionFold.Words(zh).show, zh.t(P.projectNativeLaneShow))
        XCTAssertEqual(SettledExceptionFold.Words(zh).hide, zh.t(P.projectNativeLaneHide))

        XCTAssertEqual(SettledExceptionFold.line(receipts: [nil], l10n: zh),
                       zh.t(P.projectExceptionFoldLine,
                            ["count": .text("1"), "word": .text(zh.t(P.projectExceptionFoldNoLongerOpen))]))
        // A receipt goes in as the reader's own language wrote it: in English it is lowercased so
        // the sentence reads as a clause, and in Chinese — which has no case — it is left alone.
        let zhHandled = ExceptionCards.Words(zh).handled
        let zhAccepted = ExceptionCards.Words(zh).accepted
        XCTAssertEqual(SettledExceptionFold.line(receipts: [zhHandled, zhHandled], l10n: zh),
                       zh.t(P.projectExceptionFoldLine,
                            ["count": .text("2"), "word": .text(zhHandled)]),
                       "no lowercasing in Chinese, and still one template")
        XCTAssertEqual(SettledExceptionFold.line(receipts: [zhAccepted, zhHandled],
                                                 l10n: zh),
                       zh.t(P.projectExceptionFoldLine,
                            ["count": .text("2"), "word": .text(zh.t(P.criteriaDecisionBadgeSettled))]),
                       "a mix reads as the shared word, in the other language too")
    }

}

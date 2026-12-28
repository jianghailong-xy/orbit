import Foundation
import XCTest
@testable import OrbitKit

/// WHERE AN EXCEPTION CARD IS DRAWN — the sibling of `PromotionPlacementTests`, and the same
/// complaint one card over.
///
/// An item that became the owner's was a delivered card, and a delivered card anchors where it
/// ARRIVED. Its arrival is not its own: a task failed or a clock ran out, and the read that
/// publishes the item runs later still — on a console opened afterwards, at the tail. So a card
/// reading `waiting 34m` was drawn under the newest message in the conversation, which is where the
/// things that are true NOW go: the card's own clock and the card's own place telling the reader two
/// different stories about when it happened (the account owner's iOS screenshot, 2026-09-22, and the
/// mock it produced, `docs/mocks/escalated-card-placement.html`).
///
/// What these tests settle is WHERE the card lands and what it falls back to: the item's own moment
/// — `escalatedAt` where the read names one, `waitingSince` where it does not — resolved against the
/// rows' clocks by the rule the five records are placed by (`ReceiptAnchor`), the same rule web
/// applies (`exceptionCardRows` → `decisionReceiptAnchor`). Layout is the beta's and the owner's
/// screenshot's to judge; ORDER is what this file settles.
final class ExceptionCardPlacementTests: XCTestCase {

    func testOnlyOwnerExceptionsAreSelectedFromTheOpenItemsRead() throws {
        let stamp = "2026-09-22T12:00:00Z"
        let owner = openItem("owner", waitingSince: stamp, escalatedAt: stamp)
        let coordinator = ProjectOpenItemRow(itemId: "coordinator", kind: .taskFailed, title: "Task failed",
                                             waitingSince: stamp, assignee: .coordinator)
        let settled = ProjectOpenItemRow(itemId: "coordinator-settled", kind: .taskFailed, title: "Task failed",
                                         waitingSince: stamp, assignee: .coordinator)
        let encoder = JSONEncoder()
        var payload = try XCTUnwrap(JSONSerialization.jsonObject(
            with: encoder.encode(ProjectOpenItemsView(needsYou: [owner], withCoordinator: [coordinator]))
        ) as? [String: Any])
        payload["settled"] = [try JSONSerialization.jsonObject(with: encoder.encode(settled))]
        let items = try JSONDecoder().decode(ProjectOpenItemsView.self, from: JSONSerialization.data(withJSONObject: payload))

        XCTAssertEqual(ExceptionCards.cards(items).map(\.itemId), ["owner"])
        XCTAssertEqual(ProjectPage.needsYouRows(items).map(\.itemId), ["owner"])
        XCTAssertEqual(ExceptionCards.settled(items), [], "one the owner never held is not told to them")
    }

    /// An exception of the owner's whose handling ended keeps a card, and is no longer waiting.
    func testAnOwnersSettledExceptionIsARecordAndNotOpen() throws {
        let items = try JSONDecoder().decode(ProjectOpenItemsView.self, from: Data(#"""
            {"needsYou":[],"withCoordinator":[],"settled":[{"itemId":"s","kind":"TASK_FAILED","title":"T",
             "waitingSince":"2026-09-22T12:00:00Z","assignee":"OWNER","outcome":{"state":"SUPERSEDED",
             "resolution":"RETRIED","resolvedBy":"COORDINATOR","resolvedAt":"2026-09-22T13:00:00Z",
             "note":"Ran it again.","jobId":"j","supersededByItemId":"n"}}]}
            """#.utf8))
        let row = try XCTUnwrap(ExceptionCards.settled(items).first)
        XCTAssertEqual(ExceptionCards.standing(items: items, itemId: "s"), .gone)
        XCTAssertEqual(ExceptionCards.cards(items), [])
        XCTAssertEqual(ExceptionCards.outcomeRows(row).map(\.label), ["Superseded", "Reason"])
        XCTAssertEqual(ExceptionCards.outcomeRows(row).first?.value,
                       "the rerun of the landing failed again — a new item took its place")
        XCTAssertTrue(ExceptionCards.settledLine(row).hasPrefix("Superseded after the coordinator’s rerun · "))
    }

    // MARK: the fixture

    private func item(_ id: String, seq: Int, at stamp: String) -> TranscriptItem {
        .user(UserBubble(id: id, text: "…", ts: stamp, pending: false, queued: false, seq: seq))
    }

    private func state(_ items: [TranscriptItem]) -> TranscriptState {
        var s = TranscriptState()
        s.items = items
        return s
    }

    private func rows(items: [TranscriptItem], cards: [DeliveredDecisionCard],
                      canPageOlder: Bool = false, detached: Bool = false,
                      liveBlockerIDs: Set<String>? = nil) -> [String] {
        TranscriptRows.build(state: state(items), statusCards: [], canPageOlder: canPageOlder,
                             showWorkingIndicator: false, decisionCards: cards,
                             detached: detached, liveBlockerIDs: liveBlockerIDs).map(\.id)
    }

    private func openItem(_ id: String, kind: ProjectOpenItemKind = .taskFailed,
                          waitingSince: String, escalatedAt: String?,
                          reason: ProjectOpenItemAssigneeReason = .escalated) -> ProjectOpenItemRow {
        ProjectOpenItemRow(itemId: id, kind: kind, title: "Task failed: the WARC dependency",
                           waitingSince: waitingSince, assignee: .owner, assigneeReason: reason,
                           escalatedAt: escalatedAt)
    }

    private func card(_ row: ProjectOpenItemRow, afterSeq: TimelineMarkerPlacement) -> DeliveredDecisionCard {
        DeliveredDecisionCard(kind: .escalatedItem(itemID: row.itemId),
                              placement: .afterSeq(afterSeq, at: ExceptionCards.moment(row)))
    }

    private func transcript() -> [TranscriptItem] {
        [item("i1", seq: 1, at: "2026-09-22T09:00:00.000Z"),
         item("i2", seq: 2, at: "2026-09-22T09:25:00.000Z"),
         item("i3", seq: 3, at: "2026-09-22T10:00:00.000Z")]
    }

    private let escalated = "2026-09-22T09:30:00.000Z"

    func testAnExceptionIsDrawnAtItsServerAfterSeqAndNotAtTheTail() {
        let items = transcript()
        let row = openItem("ex-1", waitingSince: "2026-09-22T07:00:00.000Z",
                           escalatedAt: escalated)

        XCTAssertEqual(rows(items: items, cards: [card(row, afterSeq: .seq(2))]),
                       ["i1", "i2", "open-item-ex-1", "i3", "transcript-bottom"])
    }

    func testAnItemThatNeverEscalatedUsesWaitingSinceMoment() {
        let items = transcript()
        let row = openItem("ex-2", waitingSince: escalated, escalatedAt: nil,
                           reason: .noCoordinator)

        XCTAssertEqual(ExceptionCards.moment(row), escalated)
        XCTAssertEqual(rows(items: items, cards: [card(row, afterSeq: .seq(2))]),
                       ["i1", "i2", "open-item-ex-2", "i3", "transcript-bottom"])
    }

    func testAHeadMarkerLeadsOnPage1AndNeverRendersAboveLoadOlder() {
        let items = transcript()
        let row = openItem("ex-4", waitingSince: "2026-09-22T06:00:00.000Z",
                           escalatedAt: "2026-09-22T06:30:00.000Z")
        let cards = [card(row, afterSeq: .head)]

        XCTAssertEqual(rows(items: items, cards: cards, canPageOlder: true),
                       ["load-older-0", "i1", "i2", "i3", "earlier-blockers-header",
                        "open-item-ex-4", "transcript-bottom"],
                       "live head exceptions never render above `.loadOlder`")

        XCTAssertEqual(rows(items: items, cards: cards, canPageOlder: true, liveBlockerIDs: []),
                       ["load-older-0", "i1", "i2", "i3", "transcript-bottom"],
                       "settled head exceptions are withheld while older pages remain")

        XCTAssertEqual(rows(items: items, cards: cards, canPageOlder: false),
                       ["open-item-ex-4", "i1", "i2", "i3", "transcript-bottom"],
                       "once page 1 is loaded, a head exception leads at the head")
    }

    func testAMergeApprovalFollowsTheTailWhileAsking() {
        let items = transcript()
        XCTAssertNil(DeliveryAnchor.onArrival(of: .promotionApproval(promotionID: "pr-1"),
                                              items: items))
    }
}

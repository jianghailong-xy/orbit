import XCTest
@testable import OrbitKit

// Row assembly for the transcript List. The invariant these lock down is the one whose violation
// crashed the iOS client: every row the List is handed must carry a UNIQUE id, and each source must
// contribute a fixed, predictable number of rows.
final class TranscriptRowsTests: XCTestCase {
    private func user(_ id: String, _ text: String = "hi", queued: Bool = false,
                      at ts: String? = nil) -> UserBubble {
        UserBubble(id: id, text: text, ts: ts, pending: false, queued: queued)
    }

    /// A row of one of the five receipts, placed by the door's own clock — the shape the console
    /// builds them in (`ConsoleModel`'s `adopt*`).
    private func record(_ kind: DeliveredDecisionCard.Kind,
                        at moment: String) -> DeliveredDecisionCard {
        DeliveredDecisionCard(kind: kind, placement: .at(moment))
    }

    private func card(_ after: String?) -> LocalStatusCard {
        LocalStatusCard(rows: [ComposerStatusRow(label: "Model", value: "opus")], afterItemID: after)
    }

    private func state(items: [TranscriptItem] = [],
                       approvals: [PendingApproval] = [],
                       queued: [UserBubble] = [],
                       oldestSeq: Int? = nil) -> TranscriptState {
        var s = TranscriptState()
        s.items = items
        s.pendingApprovals = approvals
        s.queued = queued
        s.oldestSeq = oldestSeq
        return s
    }

    func testOrderIsSpinnerHistoryApprovalsWorkingQueuedBottom() {
        let appr = PendingApproval(id: "ap1", kind: .tool, toolName: "Bash", input: nil)
        // A turn Orbit queued keeps its row in the tail; the reader's own messages wait in the tray
        // above the composer instead (`PendingTrayTests`).
        var orbitQueued = user("i2")
        orbitQueued.authoredByOrbit = true
        let rows = TranscriptRows.build(
            state: state(items: [.user(user("i1"))], approvals: [appr], queued: [orbitQueued], oldestSeq: 42),
            statusCards: [], canPageOlder: true, showWorkingIndicator: true)
        XCTAssertEqual(rows.map(\.id),
                       ["load-older-42", "i1", "approval-ap1", "working-indicator", "queued-i2", "transcript-bottom"])
    }

    func testEverySourceIsOptionalButTheBottomRowAlwaysTrails() {
        let rows = TranscriptRows.build(state: state(), statusCards: [],
                                        canPageOlder: false, showWorkingIndicator: false)
        XCTAssertEqual(rows.map(\.id), ["transcript-bottom"])
    }

    func testStatusCardsSitAfterTheirAnchorAndAnUnanchoredOneLeads() {
        let lead = card(nil)
        let after1 = card("i1")
        let rows = TranscriptRows.build(
            state: state(items: [.user(user("i1")), .user(user("i2"))]),
            statusCards: [lead, after1], canPageOlder: false, showWorkingIndicator: false)
        XCTAssertEqual(rows.map(\.id),
                       ["local-status-\(lead.id)", "i1", "local-status-\(after1.id)", "i2", "transcript-bottom"])
    }

    // An optimistic bubble whose send failed is removed from `items`; a card anchored to it must
    // not vanish with it (the nested-ForEach layout dropped it silently).
    func testStatusCardWithADanglingAnchorTrailsInsteadOfDisappearing() {
        let orphan = card("gone")
        let rows = TranscriptRows.build(state: state(items: [.user(user("i1"))]),
                                        statusCards: [orphan], canPageOlder: false, showWorkingIndicator: false)
        XCTAssertEqual(rows.map(\.id), ["i1", "local-status-\(orphan.id)", "transcript-bottom"])
    }

    // Web parity: the read-only AskUserQuestion card is hidden while its interactive approval is live.
    func testQuestionToolCardIsHiddenWhileItsApprovalIsPending() {
        let card = ToolCard(id: "toolu_1", name: "AskUserQuestion", input: .null, result: nil,
                            status: .running, inputSeq: 5, inputTruncated: false)
        let appr = PendingApproval(id: "ap1", kind: .question, toolName: "AskUserQuestion", input: nil)
        let pending = TranscriptRows.build(state: state(items: [.toolCall(card)], approvals: [appr]),
                                           statusCards: [], canPageOlder: false, showWorkingIndicator: false)
        XCTAssertEqual(pending.map(\.id), ["approval-ap1", "transcript-bottom"])

        // Resolved → the card is the historical record again.
        let resolved = TranscriptRows.build(state: state(items: [.toolCall(card)]),
                                            statusCards: [], canPageOlder: false, showWorkingIndicator: false)
        XCTAssertEqual(resolved.map(\.id), ["toolu_1", "transcript-bottom"])
    }

    // The crash invariant. A malformed stream (two events sharing a tool_use id) must degrade to a
    // missing row, never to a List diff whose item counts don't reconcile.
    func testDuplicateIdsAreCollapsedSoTheListDiffStaysValid() {
        let dup = ToolCard(id: "toolu_1", name: "Bash", input: .null, result: "ok",
                           status: .ok, inputSeq: 1, inputTruncated: false)
        let rows = TranscriptRows.build(state: state(items: [.toolCall(dup), .toolCall(dup)]),
                                        statusCards: [], canPageOlder: false, showWorkingIndicator: false)
        XCTAssertEqual(rows.map(\.id), ["toolu_1", "transcript-bottom"])
    }

    func testIdsAreUniqueAcrossEverySourceAtOnce() {
        // A queued bubble and a history bubble minted by the same reducer counter, plus a tool card
        // and an approval — the full set the List sees during a live turn.
        let tool = ToolCard(id: "toolu_1", name: "Bash", input: .null, result: nil,
                            status: .running, inputSeq: 3, inputTruncated: false)
        let appr = PendingApproval(id: "ap1", kind: .tool, toolName: "Bash", input: nil)
        let c = card("i1")
        let rows = TranscriptRows.build(
            state: state(items: [.user(user("i1")), .toolCall(tool), .error(id: "i2", message: "boom")],
                         approvals: [appr], queued: [user("i3", queued: true)], oldestSeq: 7),
            statusCards: [c], canPageOlder: true, showWorkingIndicator: true)
        XCTAssertEqual(Set(rows.map(\.id)).count, rows.count)
    }

    // MARK: - tool-run folding

    private func toolItem(_ id: String, _ name: String = "Bash", status: ToolStatus = .ok) -> TranscriptItem {
        .toolCall(ToolCard(id: id, name: name, input: .null, result: "ok", status: status))
    }

    private func built(_ items: [TranscriptItem]) -> [TranscriptRow] {
        TranscriptRows.build(state: state(items: items), statusCards: [],
                             canPageOlder: false, showWorkingIndicator: false)
    }

    private func ids(_ row: TranscriptRow) -> [String]? {
        guard case .steps(let items) = row else { return nil }
        return items.map(\.id)
    }

    func testCallsBetweenTwoRepliesFoldIntoOneStepsLineKeyedOnTheFirst() {
        let r = built([.user(user("i1")), toolItem("t1"), toolItem("t2"), toolItem("t3")])

        // The run's three rows become one, and it answers to the first call's id — the prepend
        // anchor may well be that call, and a scrollTo nobody carries is a silent no-op.
        XCTAssertEqual(r.map(\.id), ["i1", "t1", "transcript-bottom"])
        XCTAssertEqual(ids(r[1]), ["t1", "t2", "t3"])
    }

    func testASingleCallFoldsToo() {
        let r = built([toolItem("t1")])

        XCTAssertEqual(r.map(\.id), ["t1", "transcript-bottom"])
        XCTAssertEqual(ids(r[0]), ["t1"])
    }

    // Settled thinking is a step like any call; thinking still being written keeps its own open
    // row until it settles.
    func testSettledThinkingJoinsTheLineAndThinkingInProgressDoesNot() {
        let settled = TranscriptItem.thinking(ThinkingBlock(id: "k1", text: "why", streamingText: "", seq: 4))
        let streaming = TranscriptItem.thinking(ThinkingBlock(id: "k2", text: "", streamingText: "so", seq: nil))
        let r = built([settled, toolItem("t1"), streaming])

        XCTAssertEqual(r.map(\.id), ["k1", "k2", "transcript-bottom"])
        XCTAssertEqual(ids(r[0]), ["k1", "t1"])
        guard case .item(.thinking) = r[1] else { return XCTFail("the live thinking lost its own row") }
    }

    func testProseBetweenCallsKeepsThemApart() {
        let r = built([toolItem("t1"), toolItem("t2"), .error(id: "e1", message: "boom"), toolItem("t3"), toolItem("t4")])

        XCTAssertEqual(r.map(\.id), ["t1", "e1", "t3", "transcript-bottom"])
        XCTAssertEqual(ids(r[0]), ["t1", "t2"])
        XCTAssertEqual(ids(r[2]), ["t3", "t4"])
    }

    // A question, a plan, a spawned child session and a `!`-shell line each render as their own
    // card — folding them away would hide the thing the turn was about.
    func testCallsThatAreNotStepsBreakTheRun() {
        let r = built([toolItem("t1"), toolItem("t2"), toolItem("q1", "AskUserQuestion"), toolItem("t3"), toolItem("t4")])
        XCTAssertEqual(r.map(\.id), ["t1", "q1", "t3", "transcript-bottom"])
        guard case .item(.toolCall) = r[1] else { return XCTFail("the question folded away") }

        let shell = built([toolItem("t1"), toolItem("shell-1"), toolItem("t2"), toolItem("t3")])
        XCTAssertEqual(shell.map(\.id), ["t1", "shell-1", "t2", "transcript-bottom"])
    }

    // An agent reading a screenshot is a step like any other read (owner, 11-11): the image result
    // folds into the run around it instead of standing out as a card of its own.
    func testAnImageResultFoldsIntoTheRun() {
        let shot = TranscriptItem.toolCall(ToolCard(id: "img1", name: "Read", input: .null, result: nil,
                                                    resultImages: [Data([0x89, 0x50])], resultHasImage: true,
                                                    status: .ok))
        let r = built([toolItem("t1"), toolItem("t2"), shot, toolItem("t3")])

        XCTAssertEqual(r.map(\.id), ["t1", "transcript-bottom"])
        XCTAssertEqual(ids(r[0]), ["t1", "t2", "img1", "t3"])
    }

    func testEveryRowIdStaysUniqueWithFoldedRuns() {
        let r = built([.user(user("i1")), toolItem("t1"), toolItem("t2"), toolItem("t3"), toolItem("t4")])

        XCTAssertEqual(Set(r.map(\.id)).count, r.count)
    }

    // MARK: delivered decision cards

    private func decision(_ intentID: String, after: String?) -> DeliveredDecisionCard {
        DeliveredDecisionCard(kind: .criteriaDecision(intentID: intentID),
                              placement: .onArrival(afterItemID: after))
    }

    /// A question about the project's ruler sits where it ARRIVED, so the messages that came after
    /// it push it up — the property the "N open questions below" bar exists to answer. An approval
    /// cannot do this: it stops the turn, so it is always last.
    func testADeliveredDecisionCardStaysWhereItArrivedAndLaterMessagesGoBelowIt() {
        let rows = TranscriptRows.build(
            state: state(items: [.user(user("i1")), .user(user("i2"))]),
            statusCards: [], canPageOlder: false, showWorkingIndicator: false,
            decisionCards: [decision("in-1", after: "i1")])
        XCTAssertEqual(rows.map(\.id), ["i1", "criteria-decision-in-1", "i2", "transcript-bottom"])
    }

    /// Its id is the web card's DOM id, because the two clients are pointed at it by something else
    /// on screen — a bar here, a strip row there — and one vocabulary is cheaper than two.
    func testTheConfirmationCardHasTheOneIdAProjectEverHasForIt() {
        let rows = TranscriptRows.build(
            state: state(items: [.user(user("i1"))]),
            statusCards: [], canPageOlder: false, showWorkingIndicator: false,
            decisionCards: [DeliveredDecisionCard(kind: .acceptanceConfirmation,
                                                  placement: .onArrival(afterItemID: "i1"))])
        XCTAssertEqual(rows.map(\.id), ["i1", "acceptance-confirmation", "transcript-bottom"])
    }

    /// An unanswered question whose anchor is not in the window — nothing loaded yet, or the item
    /// paged out — trails at the tail instead of being dropped or led with. A `/status` card with
    /// no anchor still leads, which is the case this deliberately does not copy.
    func testAQuestionWhoseAnchorIsMissingIsShownAtTheTailRatherThanLost() {
        let lead = card(nil)
        let rows = TranscriptRows.build(
            state: state(items: [.user(user("i1"))]),
            statusCards: [lead], canPageOlder: false, showWorkingIndicator: false,
            decisionCards: [decision("in-1", after: nil), decision("in-2", after: "gone")])
        XCTAssertEqual(rows.map(\.id),
                       ["local-status-\(lead.id)", "i1",
                        "criteria-decision-in-1", "criteria-decision-in-2", "transcript-bottom"])
    }

    /// The record of an answer sits where the DECISION happened — resolved from the door's clock
    /// against the rows' own clocks on every render, not from when the read brought the row in —
    /// and its id is beside the question's rather than the same as it: for one intent both rows can
    /// be on screen at once while the question is being let go of, and two rows sharing an id costs
    /// the List its diff.
    func testAReceiptSitsWhereItsAnswerHappenedUnderAnIdOfItsOwn() {
        let settled = SettledCriteriaDecision(intentId: "in-1", decision: .approve,
                                              decidedAt: "2026-09-11T15:40:00.000Z",
                                              baseSeal: "a", resultingSeal: "b")
        let receipt = record(.criteriaDecisionReceipt(settled: settled),
                             at: settled.decidedAt)
        let rows = TranscriptRows.build(
            state: state(items: [.user(user("i1", at: "2026-09-11T15:00:00.000Z")),
                                 .user(user("i2", at: "2026-09-11T15:50:00.000Z"))]),
            statusCards: [], canPageOlder: false, showWorkingIndicator: false,
            decisionCards: [decision("in-1", after: "i1"), receipt])
        XCTAssertEqual(rows.map(\.id),
                       ["i1", "criteria-decision-in-1", "criteria-decision-receipt-in-1",
                        "i2", "transcript-bottom"])
    }

    /// Historical `.beforeWindow` records (`isRecord == true`) are withheld while `canPageOlder == true`
    /// so they never pile above `.loadOlder`, and instead surface their count on `.loadOlder`. Once page 1
    /// is loaded (`canPageOlder == false`), a record older than every loaded row leads at the HEAD of the
    /// window — never at the tail. When paged into the window, it lands at its chronological anchor.
    func testARecordOlderThanEveryLoadedRowIsWithheldWhileCanPageOlderAndLeadsWhenPage1Loaded() {
        let settled = SettledCriteriaDecision(intentId: "in-1", decision: .approve,
                                              decidedAt: "2026-09-19T04:26:49.679Z",
                                              baseSeal: "a", resultingSeal: "b")
        let receipt = record(.criteriaDecisionReceipt(settled: settled), at: settled.decidedAt)
        let windowItems: [TranscriptItem] = [
            .user(user("i1", at: "2026-09-21T09:00:00.000Z")),
            .user(user("i2", at: "2026-09-22T09:00:00.000Z")),
        ]

        // While older pages remain, do NOT pile historical records above `.loadOlder`.
        let paged = TranscriptRows.build(
            state: state(items: windowItems, oldestSeq: 42),
            statusCards: [], canPageOlder: true, showWorkingIndicator: false,
            decisionCards: [receipt])
        XCTAssertEqual(paged.map(\.id), ["load-older-42", "i1", "i2", "transcript-bottom"])
        XCTAssertEqual(paged.first, .loadOlder(cursor: 42, hiddenRecords: 1))

        // Once page 1 is loaded (`canPageOlder == false`), `.beforeWindow` records lead at the head.
        let page1 = TranscriptRows.build(
            state: state(items: windowItems, oldestSeq: 1),
            statusCards: [], canPageOlder: false, showWorkingIndicator: false,
            decisionCards: [receipt])
        XCTAssertEqual(page1.map(\.id),
                       ["criteria-decision-receipt-in-1", "i1", "i2", "transcript-bottom"])

        // When older rows are paged in before the record's moment, it walks into chronological place.
        let expanded = TranscriptRows.build(
            state: state(items: [.user(user("i0", at: "2026-09-19T00:00:00.000Z"))] + windowItems,
                         oldestSeq: 10),
            statusCards: [], canPageOlder: true, showWorkingIndicator: false,
            decisionCards: [receipt])
        XCTAssertEqual(expanded.map(\.id),
                       ["load-older-10", "i0", "criteria-decision-receipt-in-1", "i1", "i2",
                        "transcript-bottom"])
        XCTAssertEqual(expanded.first, .loadOlder(cursor: 10, hiddenRecords: 0))
    }

    /// Several records above the window read oldest-first once page 1 is loaded (`!canPageOlder`),
    /// and are withheld with an accurate hidden count on `.loadOlder` while `canPageOlder == true`.
    func testHeadRecordsReadOldestFirstOnPage1AndAreWithheldWhileCanPageOlder() {
        let older = SettledCriteriaDecision(intentId: "in-1", decision: .approve,
                                            decidedAt: "2026-09-19T04:26:49.679Z",
                                            baseSeal: "a", resultingSeal: "b")
        let newer = SettledCriteriaDecision(intentId: "in-2", decision: .reject,
                                            decidedAt: "2026-09-20T04:26:49.679Z",
                                            baseSeal: "c", resultingSeal: "d")
        let cards = [record(.criteriaDecisionReceipt(settled: newer), at: newer.decidedAt),
                     record(.criteriaDecisionReceipt(settled: older), at: older.decidedAt)]

        let page1 = TranscriptRows.build(
            state: state(items: [.user(user("i1", at: "2026-09-21T09:00:00.000Z"))], oldestSeq: 1),
            statusCards: [], canPageOlder: false, showWorkingIndicator: false,
            decisionCards: cards)
        XCTAssertEqual(page1.map(\.id),
                       ["criteria-decision-receipt-in-1", "criteria-decision-receipt-in-2",
                        "i1", "transcript-bottom"])

        let paged = TranscriptRows.build(
            state: state(items: [.user(user("i1", at: "2026-09-21T09:00:00.000Z"))], oldestSeq: 42),
            statusCards: [], canPageOlder: true, showWorkingIndicator: false,
            decisionCards: cards)
        XCTAssertEqual(paged.map(\.id), ["load-older-42", "i1", "transcript-bottom"])
        XCTAssertEqual(paged.first, .loadOlder(cursor: 42, hiddenRecords: 2))
        XCTAssertEqual(TranscriptRows.hiddenRecordsLabel(0), nil)
        XCTAssertEqual(TranscriptRows.hiddenRecordsLabel(1), "1 earlier record")
        XCTAssertEqual(TranscriptRows.hiddenRecordsLabel(2), "2 earlier records")
    }

    /// A stamp nothing can parse is not a licence to draw the record in the wrong place: it is not
    /// drawn at all. (The window's head claims "older than everything here", which is a claim about
    /// a moment — and there is none.)
    func testARecordWhoseStampCannotBeReadIsNotDrawn() {
        let settled = SettledCriteriaDecision(intentId: "in-1", decision: .approve,
                                              decidedAt: "not a stamp",
                                              baseSeal: "a", resultingSeal: "b")
        let rows = TranscriptRows.build(
            state: state(items: [.user(user("i1", at: "2026-09-21T09:00:00.000Z"))]),
            statusCards: [], canPageOlder: false, showWorkingIndicator: false,
            decisionCards: [record(.criteriaDecisionReceipt(settled: settled),
                                   at: settled.decidedAt)])
        XCTAssertEqual(rows.map(\.id), ["i1", "transcript-bottom"])
    }

    /// A record whose moment falls among the loaded rows keeps going where it happened, even with
    /// the head of that window long gone: the placement is re-derived, not remembered.
    func testARecordInsideTheWindowStaysWhereItHappened() {
        let settled = SettledCriteriaDecision(intentId: "in-1", decision: .approve,
                                              decidedAt: "2026-09-21T09:30:00.000Z",
                                              baseSeal: "a", resultingSeal: "b")
        let rows = TranscriptRows.build(
            state: state(items: [.user(user("i1", at: "2026-09-21T09:00:00.000Z")),
                                 .user(user("i2", at: "2026-09-21T10:00:00.000Z"))], oldestSeq: 42),
            statusCards: [], canPageOlder: true, showWorkingIndicator: false,
            decisionCards: [record(.criteriaDecisionReceipt(settled: settled),
                                   at: settled.decidedAt)])
        XCTAssertEqual(rows.map(\.id),
                       ["load-older-42", "i1", "criteria-decision-receipt-in-1", "i2",
                        "transcript-bottom"])
    }

    /// Several records in one render are placed against ONE read of the rows' clocks
    /// (`ReceiptAnchor.Clocks`), and each lands where its own moment puts it: pre-window records
    /// are withheld while `canPageOlder == true` (and lead at the head when `!canPageOlder`),
    /// in-window records sit between rows, and post-window records trail when attached (and are
    /// suppressed when `detached == true`).
    func testSeveralRecordsInOneRenderEachLandWhereTheirOwnMomentPutsThem() {
        func receipt(_ intent: String, at stamp: String) -> DeliveredDecisionCard {
            record(.criteriaDecisionReceipt(settled: SettledCriteriaDecision(
                intentId: intent, decision: .approve, decidedAt: stamp,
                baseSeal: "a", resultingSeal: "b")), at: stamp)
        }
        let cards = [receipt("late", at: "2026-09-21T11:00:00.000Z"),
                     receipt("mid", at: "2026-09-21T09:30:00.000Z"),
                     receipt("early", at: "2026-09-20T09:00:00.000Z")]
        let s = state(items: [.user(user("i1", at: "2026-09-21T09:00:00.000Z")),
                              .user(user("i2", at: "2026-09-21T10:00:00.000Z"))], oldestSeq: 42)

        let attachedPaged = TranscriptRows.build(
            state: s, statusCards: [], canPageOlder: true, showWorkingIndicator: false,
            decisionCards: cards)
        XCTAssertEqual(attachedPaged.map(\.id),
                       ["load-older-42", "i1",
                        "criteria-decision-receipt-mid", "i2", "criteria-decision-receipt-late",
                        "transcript-bottom"])
        XCTAssertEqual(attachedPaged.first, .loadOlder(cursor: 42, hiddenRecords: 1))

        let detachedMiddle = TranscriptRows.build(
            state: s, statusCards: [], canPageOlder: true, showWorkingIndicator: false,
            decisionCards: cards, detached: true)
        XCTAssertEqual(detachedMiddle.map(\.id),
                       ["load-older-42", "i1", "criteria-decision-receipt-mid", "i2",
                        "transcript-bottom"])

        let fullHistory = TranscriptRows.build(
            state: s, statusCards: [], canPageOlder: false, showWorkingIndicator: false,
            decisionCards: cards)
        XCTAssertEqual(fullHistory.map(\.id),
                       ["criteria-decision-receipt-early", "i1",
                        "criteria-decision-receipt-mid", "i2", "criteria-decision-receipt-late",
                        "transcript-bottom"])
    }

    /// Detached middle `?at=` windows (`detached == true`) cap `.at(moment)` placements at the
    /// newest loaded item's clock: strictly newer moments return `.afterWindow` and are suppressed,
    /// while moments at or before the newest clock remain anchored in place.
    func testDetachedWindowSuppressesPlacementsStrictlyNewerThanNewestClock() {
        let items: [TranscriptItem] = [
            .user(user("i1", at: "2026-09-21T09:00:00.000Z")),
            .user(user("i2", at: "2026-09-21T10:00:00.000Z")),
        ]
        let clocks = ReceiptAnchor.Clocks(items)
        XCTAssertEqual(ReceiptAnchor.place(clocks, at: "2026-09-21T10:00:00.000Z", detached: true),
                       .after("i2"), "exact equality with newest loaded clock is NOT strictly newer")
        XCTAssertEqual(ReceiptAnchor.place(clocks, at: "2026-09-21T10:00:00.001Z", detached: true),
                       .afterWindow, "1 ms past newest loaded clock is suppressed while detached")
        XCTAssertEqual(ReceiptAnchor.place(clocks, at: "2026-09-21T10:00:00.001Z", detached: false),
                       .after("i2"), "attached tail still anchors post-last receipts after the newest item")

        let exactBoundary = record(.criteriaDecisionReceipt(settled: SettledCriteriaDecision(
            intentId: "at-bound", decision: .approve, decidedAt: "2026-09-21T10:00:00.000Z",
            baseSeal: "a", resultingSeal: "b")), at: "2026-09-21T10:00:00.000Z")
        let futureReceipt = record(.criteriaDecisionReceipt(settled: SettledCriteriaDecision(
            intentId: "future", decision: .approve, decidedAt: "2026-09-21T10:05:00.000Z",
            baseSeal: "b", resultingSeal: "c")), at: "2026-09-21T10:05:00.000Z")
        let futureBlocker = DeliveredDecisionCard(kind: .escalatedItem(itemID: "ex-future"),
                                                  placement: .at("2026-09-21T10:06:00.000Z"))

        let detachedRows = TranscriptRows.build(
            state: state(items: items, oldestSeq: 10), statusCards: [], canPageOlder: true,
            showWorkingIndicator: false, decisionCards: [exactBoundary, futureReceipt, futureBlocker],
            detached: true)
        XCTAssertEqual(detachedRows.map(\.id),
                       ["load-older-10", "i1", "i2", "criteria-decision-receipt-at-bound",
                        "transcript-bottom"])

        let attachedRows = TranscriptRows.build(
            state: state(items: items, oldestSeq: 10), statusCards: [], canPageOlder: true,
            showWorkingIndicator: false, decisionCards: [exactBoundary, futureReceipt, futureBlocker],
            detached: false)
        XCTAssertEqual(attachedRows.map(\.id),
                       ["load-older-10", "i1", "i2", "criteria-decision-receipt-at-bound",
                        "criteria-decision-receipt-future", "open-item-ex-future",
                        "transcript-bottom"])
    }

    /// Pre-window live actionable blockers (`escalatedItem`, `fusePause`, pending `ownerRequest`,
    /// pending `scheduleCard`, live `crossingBatch`) are never stranded above `.loadOlder` while
    /// `canPageOlder == true`: live ones route to the clearly labeled earlier-blockers fallback
    /// section at the tail (oldest first), while settled ones are withheld and counted on `.loadOlder`.
    func testPreWindowLiveBlockersRouteToFallbackSectionAndSettledOnesAreWithheld() {
        let items: [TranscriptItem] = [
            .user(user("i1", at: "2026-09-21T09:00:00.000Z")),
            .user(user("i2", at: "2026-09-21T10:00:00.000Z")),
        ]
        let escalated = DeliveredDecisionCard(kind: .escalatedItem(itemID: "ex-1"),
                                              placement: .at("2026-09-21T08:00:00.000Z"))
        let fuse = DeliveredDecisionCard(kind: .fusePause(itemID: "fp-1"),
                                         placement: .at("2026-09-21T08:10:00.000Z"))
        let ownerReqLive = DeliveredDecisionCard(kind: .ownerRequest(requestID: "req-live"),
                                                 placement: .at("2026-09-21T08:20:00.000Z"))
        let ownerReqSettled = DeliveredDecisionCard(kind: .ownerRequest(requestID: "req-done"),
                                                    placement: .at("2026-09-21T08:25:00.000Z"))
        let scheduleLive = DeliveredDecisionCard(kind: .scheduleCard(requestID: "sch-live"),
                                                 placement: .at("2026-09-21T08:30:00.000Z"))
        let crossingLive = DeliveredDecisionCard(kind: .crossingBatch(batchID: "crossing-batch-1"),
                                                 placement: .at("2026-09-21T08:40:00.000Z"))
        let settledException = DeliveredDecisionCard(kind: .escalatedItem(itemID: "ex-old"),
                                                     placement: .at("2026-09-21T07:50:00.000Z"))
        let allCards = [crossingLive, ownerReqSettled, scheduleLive, ownerReqLive,
                        settledException, fuse, escalated]
        let liveIDs: Set<String> = [escalated.id, fuse.id, ownerReqLive.id, scheduleLive.id, crossingLive.id]

        let rows = TranscriptRows.build(
            state: state(items: items, oldestSeq: 50), statusCards: [], canPageOlder: true,
            showWorkingIndicator: false, decisionCards: allCards, liveBlockerIDs: liveIDs)

        XCTAssertEqual(rows.map(\.id), [
            "load-older-50",
            "i1",
            "i2",
            "earlier-blockers-header",
            escalated.id,
            fuse.id,
            ownerReqLive.id,
            scheduleLive.id,
            crossingLive.id,
            "transcript-bottom",
        ])
        XCTAssertEqual(rows.first, .loadOlder(cursor: 50, hiddenRecords: 2),
                       "only the two settled pre-window blockers count as hidden earlier records")
        XCTAssertEqual(rows[3], .earlierBlockersHeader(count: 5))
        XCTAssertEqual(TranscriptRows.earlierBlockersLabel(1), "Earlier · still waiting on you")
        XCTAssertEqual(TranscriptRows.earlierBlockersLabel(5), "Earlier · 5 still waiting on you")

        // Once older pages bring a blocker into the window, it moves back to its true anchor.
        let pagedIn = TranscriptRows.build(
            state: state(items: [.user(user("i0", at: "2026-09-21T08:15:00.000Z"))] + items, oldestSeq: 20),
            statusCards: [], canPageOlder: true, showWorkingIndicator: false,
            decisionCards: [escalated, ownerReqLive], liveBlockerIDs: liveIDs)
        XCTAssertEqual(pagedIn.map(\.id), [
            "load-older-20",
            "i0",
            ownerReqLive.id,
            "i1",
            "i2",
            "earlier-blockers-header",
            escalated.id,
            "transcript-bottom",
        ])

        // Once page 1 is reached (`canPageOlder == false`), no fallback header is drawn.
        let page1 = TranscriptRows.build(
            state: state(items: items, oldestSeq: 1), statusCards: [], canPageOlder: false,
            showWorkingIndicator: false, decisionCards: [escalated], liveBlockerIDs: liveIDs)
        XCTAssertEqual(page1.map(\.id), [escalated.id, "i1", "i2", "transcript-bottom"])
    }

    /// Source-level wiring check: ConsoleView passes `detached` and `liveBlockerIDs` into both
    /// `TranscriptRowsMemo.Key` and `TranscriptRows.build`, renders `.earlierBlockersHeader` and
    /// hidden record count on `.loadOlder`, and ConsoleModel's `flowIndex` mirrors the placement.
    func testAppleConsoleWiringPassesDetachedAndLiveBlockersAndAlignsFlowIndex() throws {
        func read(_ relative: String) throws -> String {
            var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            for _ in 0..<12 {
                let candidate = dir.appendingPathComponent(relative)
                if FileManager.default.fileExists(atPath: candidate.path) {
                    return try String(contentsOf: candidate, encoding: .utf8)
                }
                dir.deleteLastPathComponent()
            }
            throw XCTSkip("repo root not found for \(relative)")
        }
        let view = try read("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        XCTAssertTrue(view.contains("let detached: Bool"))
        XCTAssertTrue(view.contains("let liveBlockerIDs: Set<String>"))
        XCTAssertTrue(view.contains("detached: console.detached,"))
        XCTAssertTrue(view.contains("liveBlockerIDs: console.liveBlockerCardIDs,"))
        XCTAssertTrue(view.contains("case .loadOlder(_, let hiddenRecords):"))
        XCTAssertTrue(view.contains("TranscriptRows.hiddenRecordsLabel(hiddenRecords)"))
        XCTAssertTrue(view.contains("case .earlierBlockersHeader(let count):"))
        XCTAssertTrue(view.contains("TranscriptRows.earlierBlockersLabel(count)"))
        XCTAssertTrue(view.contains("let scheduleChangeOpening: ScheduleChangeOpening?"))
        XCTAssertTrue(view.contains("let scheduleRunStripID: String?"))
        XCTAssertTrue(view.contains("scheduleChangeOpening: console.scheduleChangeOpening != nil,"))
        XCTAssertTrue(view.contains("scheduleRunStripID: console.scheduleRun?.run.id,"))
        XCTAssertTrue(view.contains("case .scheduleChangeOpening:"))
        XCTAssertTrue(view.contains("case .scheduleRunStrip:"))

        let model = try read("src/macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift")
        XCTAssertTrue(model.contains("var liveBlockerCardIDs: Set<String>"))
        XCTAssertTrue(model.contains("detached: detached,"))
        XCTAssertTrue(model.contains("scheduleChangeOpening: scheduleChangeOpening != nil,"))
        XCTAssertTrue(model.contains("scheduleRunStripID: scheduleRun?.run.id"))
        XCTAssertTrue(model.contains("NeedsYouLogic.orderBelowRows(candidates, rowIndices: rowIndices)"))
        XCTAssertTrue(model.contains("NeedsYouLogic.side(ofRow: rowID, rowIDs: rowIDs,"))
        XCTAssertFalse(model.contains("flowIndex(of:"),
                       "waiting-capsule ordering and direction must use assembled [TranscriptRow] indices, not state.items flowIndex")
        XCTAssertFalse(model.contains("deliver(.scheduleChangeOpening"))
        XCTAssertFalse(model.contains("deliver(.scheduleRunStrip"))
    }

    /// Schedule prologues (`scheduleChangeOpening` and `scheduleRunStrip`) are explicit `!canPageOlder`
    /// prologue rows beside `createdWorkspace` and `handoffReceived` (never `.at(...)` cards and never
    /// counted in `hiddenRecords`), while `scheduleRunReport` is gated on `!detached`.
    func testScheduleProloguesGateOnCanPageOlderAndRunReportGatesOnDetached() {
        let items: [TranscriptItem] = [
            .user(user("i1", at: "2026-09-21T09:00:00.000Z")),
            .user(user("i2", at: "2026-09-21T10:00:00.000Z")),
        ]
        let report = DeliveredDecisionCard(kind: .scheduleRunReport(runID: "run-1"),
                                           placement: .at("2026-09-21T09:30:00.000Z"))
        let created = CreatedWorkspaceLine(workspaceID: "ws-1", name: "ws-1", machine: "mac-1",
                                           path: "/tmp/ws-1", live: true)

        // Page 1 attached: prologues lead in order beside createdWorkspace; report renders in place.
        let page1 = TranscriptRows.build(
            state: state(items: items, oldestSeq: 1), statusCards: [], canPageOlder: false,
            showWorkingIndicator: false, decisionCards: [report], detached: false,
            createdWorkspace: created, scheduleChangeOpening: true, scheduleRunStripID: "run-1")
        XCTAssertEqual(page1.map(\.id), [
            "created-workspace",
            "schedule-change-opening",
            "schedule-run-strip-run-1",
            "i1",
            "schedule-run-report-run-1",
            "i2",
            "transcript-bottom",
        ])

        // Older pages remain (`canPageOlder == true`): prologues are omitted and do NOT increment
        // `hiddenRecords` on `.loadOlder`.
        let paged = TranscriptRows.build(
            state: state(items: items, oldestSeq: 42), statusCards: [], canPageOlder: true,
            showWorkingIndicator: false, decisionCards: [report], detached: false,
            createdWorkspace: created, scheduleChangeOpening: true, scheduleRunStripID: "run-1")
        XCTAssertEqual(paged.map(\.id), [
            "load-older-42",
            "i1",
            "schedule-run-report-run-1",
            "i2",
            "transcript-bottom",
        ])
        XCTAssertEqual(paged.first, .loadOlder(cursor: 42, hiddenRecords: 0))

        // Detached middle window (`detached == true`): `scheduleRunReport` is suppressed even when
        // its `endedAt` timestamp falls inside the loaded window (`<= newestAt`).
        let detached = TranscriptRows.build(
            state: state(items: items, oldestSeq: 10), statusCards: [], canPageOlder: true,
            showWorkingIndicator: false, decisionCards: [report], detached: true,
            scheduleChangeOpening: true, scheduleRunStripID: "run-1")
        XCTAssertEqual(detached.map(\.id), ["load-older-10", "i1", "i2", "transcript-bottom"])
    }

    /// All 8 live open standing questions on Apple align with Web and Android at the tail in
    /// `trailingDecisions` (below `recap`, above `approval`), and transition to `.at(decidedAt)`
    /// timeline receipts once settled.
    func testAllLiveOpenStandingQuestionsPlaceAtTailBelowRecapAndAboveApproval() {
        let items: [TranscriptItem] = [
            .user(user("i1", at: "2026-09-21T09:00:00.000Z")),
            .user(user("i2", at: "2026-09-21T10:00:00.000Z")),
        ]
        let kinds: [DeliveredDecisionCard.Kind] = [
            .criteriaDecision(intentID: "in-1"),
            .evidenceDecision(taskID: "t-1", evidenceRevision: "2"),
            .coordinatorQuestion(itemID: "q-1"),
            .startProject(itemID: "st-1"),
            .criteriaChange,
            .acceptanceConfirmation,
            .projectDone,
            .promotionApproval(promotionID: "pr-1"),
        ]
        let liveCards = kinds.map { kind -> DeliveredDecisionCard in
            let anchor = DeliveryAnchor.onArrival(of: kind, items: Array(items.prefix(1)))
            XCTAssertNil(anchor, "\(kind) must trail rather than freeze onto items.last?.id")
            return DeliveredDecisionCard(kind: kind, placement: .onArrival(afterItemID: anchor))
        }
        let recap = RecapCard(text: "Summary of work.", when: "10:00 AM")
        let approval = PendingApproval(id: "ap-1", kind: .tool, toolName: "Bash", input: nil)
        let rows = TranscriptRows.build(
            state: state(items: items, approvals: [approval]), statusCards: [],
            canPageOlder: false, showWorkingIndicator: false,
            decisionCards: liveCards, recap: recap)
        XCTAssertEqual(rows.map(\.id), [
            "i1",
            "i2",
            "session-recap",
            "criteria-decision-in-1",
            "evidence-decision-t-1@2",
            "question-q-1",
            "start-project-st-1",
            "criteria-change",
            "acceptance-confirmation",
            "project-done",
            "promotion-pr-1",
            "approval-ap-1",
            "transcript-bottom",
        ])

        // Once settled, receipts place at `.at(decidedAt)` inside the chronological timeline.
        let settledCriteria = SettledCriteriaDecision(
            intentId: "in-1", decision: .approve, decidedAt: "2026-09-21T09:30:00.000Z",
            baseSeal: "a", resultingSeal: "b")
        let recordedDone = DeliveredDecisionCard(kind: .projectDone,
                                                 placement: .at("2026-09-21T09:45:00.000Z"))
        let settledRows = TranscriptRows.build(
            state: state(items: items, approvals: [approval]), statusCards: [],
            canPageOlder: false, showWorkingIndicator: false,
            decisionCards: [
                record(.criteriaDecisionReceipt(settled: settledCriteria), at: settledCriteria.decidedAt),
                recordedDone,
            ],
            recap: recap)
        XCTAssertEqual(settledRows.map(\.id), [
            "i1",
            "criteria-decision-receipt-in-1",
            "project-done",
            "i2",
            "session-recap",
            "approval-ap-1",
            "transcript-bottom",
        ])
    }

    /// The evidence half of the same rule: the record of an answer is a row of its own, id beside
    /// the question card's rather than equal to it.
    func testAnEvidenceReceiptSitsWhereItsAnswerHappenedUnderAnIdOfItsOwn() {
        let decided = RecordedEvidenceDecision(
            taskId: "34LMiluvx0jK63cj8arWl", title: "T", projectId: nil, evidenceRevision: "2",
            decision: .confirm, note: nil, decidedAt: "2026-09-16T09:45:00.000Z",
            decidedByType: "USER")
        let rows = TranscriptRows.build(
            state: state(items: [.user(user("i1", at: "2026-09-16T09:00:00.000Z")),
                                 .user(user("i2", at: "2026-09-16T10:00:00.000Z"))]),
            statusCards: [], canPageOlder: false, showWorkingIndicator: false,
            decisionCards: [
                DeliveredDecisionCard(kind: .evidenceDecision(taskID: decided.taskId,
                                                              evidenceRevision: decided.evidenceRevision),
                                      placement: .onArrival(afterItemID: "i1")),
                record(.evidenceDecisionReceipt(decided: decided), at: decided.decidedAt),
            ])
        XCTAssertEqual(rows.map(\.id),
                       ["i1", "evidence-decision-34LMiluvx0jK63cj8arWl@2",
                        "evidence-decision-receipt-34LMiluvx0jK63cj8arWl@2",
                        "i2", "transcript-bottom"])
    }

    /// The rule the crash taught: every row the List is handed carries a unique id, whatever the
    /// sources do. A card delivered twice must not become two rows with one id.
    func testARepeatedDecisionCardYieldsExactlyOneRow() {
        let rows = TranscriptRows.build(
            state: state(items: [.user(user("i1"))]),
            statusCards: [], canPageOlder: false, showWorkingIndicator: false,
            decisionCards: [decision("in-1", after: "i1"), decision("in-1", after: "i1")])
        XCTAssertEqual(rows.map(\.id), ["i1", "criteria-decision-in-1", "transcript-bottom"])
    }

    func testCoWBoxedTranscriptModelsAreCompactAndPreserveValueSemanticsAndCodable() throws {
        let pointerSize = MemoryLayout<AnyObject>.size
        XCTAssertEqual(MemoryLayout<UserBubble>.size, pointerSize)
        XCTAssertEqual(MemoryLayout<ToolCard>.size, pointerSize)
        XCTAssertEqual(MemoryLayout<AssistantBubble>.size, pointerSize)
        XCTAssertEqual(MemoryLayout<ThinkingBlock>.size, pointerSize)
        XCTAssertEqual(MemoryLayout<MainCheckoutNoticeItem>.size, pointerSize)
        XCTAssertEqual(MemoryLayout<DeliveredDecisionCard>.size, pointerSize)
        XCTAssertEqual(MemoryLayout<PendingApproval>.size, pointerSize)
        XCTAssertLessThanOrEqual(MemoryLayout<TranscriptItem>.stride, 128)
        XCTAssertLessThanOrEqual(MemoryLayout<TranscriptRow>.stride, 160)

        // CoW mutation isolation across all mutable boxed types.
        let originalUser = user("u1", "before", at: "2026-10-01T00:00:00Z")
        var editedUser = originalUser
        editedUser.text = "after"
        editedUser.opening = true
        editedUser.notSentReason = "timed out"
        XCTAssertEqual(originalUser.text, "before")
        XCTAssertFalse(originalUser.opening)
        XCTAssertNil(originalUser.notSentReason)
        XCTAssertNotEqual(originalUser, editedUser)

        let originalTool = ToolCard(id: "t1", name: "Bash", input: .object(["command": .string("ls")]),
                                    result: nil, status: .running, inputSeq: 2)
        var editedTool = originalTool
        editedTool.result = "ok"
        editedTool.status = .ok
        editedTool.resultTs = "2026-10-01T00:00:02Z"
        XCTAssertNil(originalTool.result)
        XCTAssertEqual(originalTool.status, .running)
        XCTAssertNil(originalTool.resultTs)

        let originalAssistant = AssistantBubble(id: "a1", text: "", streamingText: "hel", seq: nil)
        var editedAssistant = originalAssistant
        editedAssistant.streamingText += "lo"
        editedAssistant.seq = 5
        XCTAssertEqual(originalAssistant.streamingText, "hel")
        XCTAssertFalse(originalAssistant.isFinalized)
        XCTAssertTrue(editedAssistant.isFinalized)

        let originalThinking = ThinkingBlock(id: "k1", text: "", streamingText: "step 1", seq: nil)
        var editedThinking = originalThinking
        editedThinking.text = "step 1"
        editedThinking.seq = 4
        editedThinking.blocks = 2
        XCTAssertEqual(originalThinking.blocks, 1)
        XCTAssertFalse(originalThinking.isFinalized)

        let originalNotice = MainCheckoutNoticeItem(id: "m1", seq: 6, notice: "Changed", ts: "2026-10-01T00:00:06Z")
        var editedNotice = originalNotice
        editedNotice.ts = "2026-10-01T00:00:07Z"
        XCTAssertEqual(originalNotice.ts, "2026-10-01T00:00:06Z")

        // Codable round-trip preserves every boxed payload.
        var s = TranscriptState()
        s.items = [
            .user(editedUser),
            .toolCall(editedTool),
            .assistant(editedAssistant),
            .thinking(editedThinking),
            .mainCheckout(editedNotice),
        ]
        let encoded = try JSONEncoder().encode(s)
        let decoded = try JSONDecoder().decode(TranscriptState.self, from: encoded)
        XCTAssertEqual(decoded, s)
    }

    func testFusedBuildPreservesStepsTransfersAgentsTurnHeadsAndDedup() {
        var u1 = user("u1", "first", at: "2026-10-01T10:00:00.000Z")
        u1.opensTurn = TurnOpening(seq: 1, ts: "2026-10-01T10:00:00.000Z")
        var u2 = user("u2", "second", at: "2026-10-01T10:05:00.000Z")
        u2.opensTurn = TurnOpening(seq: 20, ts: "2026-10-01T10:05:00.000Z")

        let t1 = toolItem("t1", "Bash")
        let t2 = toolItem("t2", "Read")
        let put1 = toolItem("p1", "mcp__orbit__drive_put")
        let settledThink = TranscriptItem.thinking(ThinkingBlock(id: "k1", text: "checking", streamingText: "", seq: 5))
        let put2 = toolItem("p2", "mcp__orbit__drive_put")
        let del1 = toolItem("d1", SubagentBlock.toolName)
        let del2 = toolItem("d2", SubagentBlock.toolName)
        let delSolo = toolItem("d3", SubagentBlock.toolName)
        let liveThink = TranscriptItem.thinking(ThinkingBlock(id: "k2", text: "", streamingText: "thinking...", seq: nil))
        let liveReply = TranscriptItem.assistant(AssistantBubble(id: "a1", text: "", streamingText: "working", seq: nil))

        var s = TranscriptState()
        s.items = [.user(u1), t1, t2, put1, settledThink, put2, del1, del2, .user(u2), delSolo, liveThink, liveReply]
        // Out-of-order turnEnds to exercise TurnHead.lines sorting + two-pointer matching.
        s.turnEnds = [TurnEndMark(seq: 100, ts: "2026-10-01T10:06:00.000Z"),
                      TurnEndMark(seq: 15, ts: "2026-10-01T10:00:12.000Z")]

        let status = card("t1")
        let rows = TranscriptRows.build(
            state: s,
            statusCards: [status],
            canPageOlder: false,
            showWorkingIndicator: true,
            running: true
        )

        XCTAssertEqual(rows.map(\.id), [
            "u1",
            "turn-head-u1",
            "t1",
            "local-status-\(status.id)",
            "t2",
            "p1",
            "k1",
            "d1",
            "u2",
            "turn-head-u2",
            "d3",
            "k2",
            "a1",
            "working-indicator",
            "transcript-bottom",
        ])
        guard case .transfer(.put, let putCards) = rows[5] else {
            return XCTFail("expected grouped Drive transfer at index 5, got \(rows[5])")
        }
        XCTAssertEqual(putCards.map(\.id), ["p1", "p2"])
        guard case .agents(let agentCards) = rows[7] else {
            return XCTFail("expected grouped SubAgents at index 7, got \(rows[7])")
        }
        XCTAssertEqual(agentCards.map(\.id), ["d1", "d2"])
        guard case .item(.toolCall(let solo)) = rows[10], solo.id == "d3" else {
            return XCTFail("expected single SubAgent to stay standalone, got \(rows[10])")
        }
    }

    func testAnchoredPermissionModeLineDoesNotSplitStepsRun() {
        var state = TranscriptState()
        let tool1 = ToolCard(id: "t1", name: "Bash", input: .object([:]), result: "ok",
                             resultImages: [], status: .ok, inputSeq: 1, inputTruncated: false,
                             resultSeq: 2, resultTruncated: false)
        let tool2 = ToolCard(id: "t2", name: "Read", input: .object([:]), result: "ok",
                             resultImages: [], status: .ok, inputSeq: 3, inputTruncated: false,
                             resultSeq: 4, resultTruncated: false)
        state.items = [.toolCall(tool1), .toolCall(tool2)]

        let modeCard = DeliveredDecisionCard(
            kind: .permissionModeLine(PermissionModeLine(
                id: "pm-1", at: "2026-11-11T09:00:00Z", seq: 2,
                before: "Claude stays in ", mode: "Default", after: "", gap: false)),
            placement: .onArrival(afterItemID: "t1"))

        let rows = TranscriptRows.build(state: state, statusCards: [], canPageOlder: false,
                                        showWorkingIndicator: false, running: false,
                                        decisionCards: [modeCard])
        XCTAssertEqual(rows.count, 3) // .steps, .decisionCard, .transcriptBottom
        guard case .steps(let stepItems) = rows[0] else {
            return XCTFail("expected single unbroken .steps row, got \(rows)")
        }
        XCTAssertEqual(stepItems.map(\.id), ["t1", "t2"])
        guard case .decisionCard(let card) = rows[1] else {
            return XCTFail("expected deferred decisionCard after .steps, got \(rows)")
        }
        XCTAssertEqual(card.id, modeCard.id)
    }

    func testTranscriptItemClockCoversAllRemainingEventCases() {
        var reducer = TranscriptReducer()
        let ts1 = "2026-11-11T09:00:01Z"
        let ts2 = "2026-11-11T09:00:02Z"
        let ts3 = "2026-11-11T09:00:03Z"
        let ts4 = "2026-11-11T09:00:04Z"
        let ts5 = "2026-11-11T09:00:05Z"
        let ts6 = "2026-11-11T09:00:06Z"
        let ts7 = "2026-11-11T09:00:07Z"

        reducer.apply(RunEvent(seq: 1, type: .interrupt, ts: ts1, payload: .object([:])))
        reducer.apply(RunEvent(seq: 2, type: .error, ts: ts2, payload: .object(["message": .string("boom")])))
        reducer.apply(RunEvent(seq: 3, type: .error, ts: ts3, payload: .object(["message": .string("Not logged in · Please run /login")])))
        reducer.apply(RunEvent(seq: 4, type: .error, ts: ts4, payload: .object(["message": .string("You've hit your limit · resets 5pm (UTC)")])))
        reducer.apply(RunEvent(seq: 5, type: .system, ts: ts5, payload: .object(["notice": .string("Switched account")])))
        reducer.apply(RunEvent(seq: 6, type: .system, ts: ts6, payload: .object([
            "stderr": .string("warn"),
            "diagnostic": .object(["label": .string("startup"), "message": .string("warn")])
        ])))
        reducer.apply(RunEvent(seq: 7, type: .system, ts: ts7, payload: .object([
            "noticeKind": .string(MainCheckoutNoticeItem.changedKind),
            "notice": .string("Changed main checkout"),
            "changed": .object(["branch": .string("main"), "files": .array([.string("a.txt")])])
        ])))

        let clocks = reducer.state.items.map(\.clock)
        XCTAssertEqual(clocks, [ts1, ts2, ts3, ts4, ts5, ts6, ts7])
    }

    /// `TranscriptRow.tracksViewport` covers every content row and excludes sentinel/chrome rows
    /// (`.loadOlder`, `.working`, `.bottom`).
    func testTracksViewportCoversContentRowsAndExcludesSentinels() {
        let userRow = TranscriptRow.item(.user(user("u1")))
        let stepsRow = TranscriptRow.steps([.toolCall(ToolCard(id: "t1", name: "Bash", input: .null, result: nil, status: .ok))])
        let cardRow = TranscriptRow.decisionCard(DeliveredDecisionCard(kind: .escalatedItem(itemID: "e1")))
        let approvalRow = TranscriptRow.approval(PendingApproval(id: "a1", kind: .tool, toolName: "Bash", input: nil))
        let recapRow = TranscriptRow.recap(RecapCard(text: "Summary", when: nil))

        XCTAssertTrue(userRow.tracksViewport)
        XCTAssertTrue(stepsRow.tracksViewport)
        XCTAssertTrue(cardRow.tracksViewport)
        XCTAssertTrue(approvalRow.tracksViewport)
        XCTAssertTrue(recapRow.tracksViewport)
        XCTAssertTrue(TranscriptRow.earlierBlockersHeader(count: 1).tracksViewport)

        XCTAssertFalse(TranscriptRow.loadOlder(cursor: 10, hiddenRecords: 0).tracksViewport)
        XCTAssertFalse(TranscriptRow.working.tracksViewport)
        XCTAssertFalse(TranscriptRow.bottom.tracksViewport)
    }

    /// When a prepend adds older tool calls or Orbit-opened exchanges directly ahead of the old
    /// boundary item, that item folds into `.steps` / `.exchanges` / `.agents` / `.transfer` under
    /// the older leading id. `TranscriptRows.resolveAnchor` finds the enclosing row id so
    /// `proxy.scrollTo` does not silently no-op.
    func testResolveAnchorHandlesBoundaryItemsFoldedIntoStepsAgentsAndExchanges() {
        let stepsRow = TranscriptRow.steps([
            .toolCall(ToolCard(id: "t-old", name: "Bash", input: .null, result: nil, status: .ok)),
            .toolCall(ToolCard(id: "t-boundary", name: "Read", input: .null, result: nil, status: .ok)),
        ])
        let agentsRow = TranscriptRow.agents([
            ToolCard(id: "d-old", name: SubagentBlock.toolName, input: .null, result: nil, status: .ok),
            ToolCard(id: "d-boundary", name: SubagentBlock.toolName, input: .null, result: nil, status: .ok),
        ])
        let exchangeOld = OrbitExchange(
            id: "ex-old", ts: nil, what: "Old", reply: "ok", category: .watch, target: nil,
            rows: [.item(.user(user("ex-old")))])
        let exchangeBoundary = OrbitExchange(
            id: "ex-boundary", ts: nil, what: "Boundary", reply: "ok", category: .watch, target: nil,
            rows: [
                .item(.user(user("ex-boundary"))),
                .item(.assistant(AssistantBubble(id: "a-boundary", text: "done", streamingText: ""))),
            ])
        let exchangesRow = TranscriptRow.exchanges([exchangeOld, exchangeBoundary])
        let plainRow = TranscriptRow.item(.user(user("u-plain")))
        let rows: [TranscriptRow] = [stepsRow, agentsRow, exchangesRow, plainRow, .bottom]

        XCTAssertEqual(TranscriptRows.resolveAnchor("u-plain", in: rows), "u-plain")
        XCTAssertEqual(TranscriptRows.resolveAnchor("t-boundary", in: rows), "t-old")
        XCTAssertEqual(TranscriptRows.resolveAnchor("d-boundary", in: rows), "d-old")
        XCTAssertEqual(TranscriptRows.resolveAnchor("ex-boundary", in: rows), "ex-old")
        XCTAssertEqual(TranscriptRows.resolveAnchor("a-boundary", in: rows), "ex-old")
        XCTAssertNil(TranscriptRows.resolveAnchor("missing-id", in: rows))
    }

    /// Multiple `.at(moment)` cards anchored to the same item render oldest-moment-first even
    /// when delivered in reverse order, while `.onArrival` cards preserve delivery order.
    func testAnchoredDecisionCardsTieBreakByMomentBeforeDeliveryOrder() {
        let items: [TranscriptItem] = [
            .user(user("i1", at: "2026-09-22T09:00:00.000Z")),
            .user(user("i2", at: "2026-09-22T10:00:00.000Z")),
        ]
        let later = DeliveredDecisionCard(kind: .escalatedItem(itemID: "later"),
                                          placement: .at("2026-09-22T09:40:00.000Z"))
        let earlier = DeliveredDecisionCard(kind: .escalatedItem(itemID: "earlier"),
                                            placement: .at("2026-09-22T09:10:00.000Z"))
        let rows = TranscriptRows.build(
            state: state(items: items), statusCards: [], canPageOlder: false,
            showWorkingIndicator: false, decisionCards: [later, earlier])
        XCTAssertEqual(rows.map(\.id), ["i1", "open-item-earlier", "open-item-later", "i2", "transcript-bottom"])
    }
}

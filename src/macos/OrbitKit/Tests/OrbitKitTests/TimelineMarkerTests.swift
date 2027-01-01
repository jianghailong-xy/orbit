import Foundation
import XCTest
@testable import OrbitKit

/// Tier 2 (Apple): decoding, merging, `afterSeq` placement, `?around=<markerId|timestamp>`,
/// pre-window waiting capsule jumps, and retirement of `ReceiptAnchor` + `/permission-mode-changes`
/// side-pagination.
final class TimelineMarkerTests: XCTestCase {
    private let sessionUUID = "01a0d191-1a54-76ee-b10c-df98bbadec34"
    private let itemUUID = "01a0d191-2b10-7a00-8a00-000000000abc"
    private var sessionPublic: String { PublicID.toPublic(sessionUUID) }
    private var itemPublic: String { PublicID.toPublic(itemUUID) }

    func testEventPageDecodesMarkersAndNullableAnchorAtHead() throws {
        let json = """
        {
          "events": [
            {"seq": 10, "type": "user", "ts": "2026-12-22T02:00:00.000Z", "turnId": "t1", "payload": {"text": "hi"}},
            {"seq": 11, "type": "assistant", "ts": "2026-12-22T02:01:00.000Z", "turnId": "t1", "payload": {"text": "hello"}}
          ],
          "markers": [
            {
              "id": "open_item:\(itemPublic)",
              "kind": "open_item",
              "refId": "\(itemPublic)",
              "at": "2026-12-22T01:55:00.000Z",
              "afterSeq": "head",
              "summary": {"title": "Task failed", "outcome": "OPEN", "live": true, "meta": {"itemKind": "TASK_FAILED"}}
            },
            {
              "id": "permission_mode_change:4",
              "kind": "permission_mode_change",
              "refId": "4",
              "at": "2026-12-22T02:00:30.000Z",
              "afterSeq": 10,
              "summary": {
                "title": "Permission mode changed to auto",
                "outcome": "auto",
                "meta": {"seq": 4, "fromMode": "default", "toMode": "auto", "cause": "OWNER_PICK", "client": "ios"}
              }
            },
            {
              "id": "future_kind:abc",
              "kind": "future_kind",
              "refId": "abc",
              "at": "2026-12-22T02:01:30.000Z",
              "afterSeq": 11
            }
          ],
          "hasMore": false,
          "before": null,
          "after": 11,
          "anchor": {
            "kind": "marker",
            "id": "open_item:\(itemPublic)",
            "seq": null,
            "afterSeq": "head",
            "at": "2026-12-22T01:55:00.000Z"
          }
        }
        """
        let page = try JSONDecoder().decode(EventPage.self, from: Data(json.utf8))
        XCTAssertEqual(page.markers.count, 3)
        XCTAssertEqual(page.markers[0].kind, .openItem)
        XCTAssertEqual(page.markers[0].afterSeq, .head)
        XCTAssertEqual(page.markers[0].targetCardID, "open-item-\(itemPublic)")
        XCTAssertEqual(page.markers[1].kind, .permissionModeChange)
        XCTAssertEqual(page.markers[1].afterSeq, .seq(10))
        XCTAssertEqual(page.markers[2].kind, .unknown("future_kind"))
        XCTAssertEqual(page.anchor, TranscriptAnchor(kind: "marker",
                                                     id: "open_item:\(itemPublic)",
                                                     seq: nil,
                                                     afterSeq: .head,
                                                     at: "2026-12-22T01:55:00.000Z"))

        // Projected permission_mode_change converts directly to SessionPermissionModeChange without side-pagination.
        let change = try XCTUnwrap(page.markers[1].toPermissionModeChange())
        XCTAssertEqual(change.seq, 4)
        XCTAssertEqual(change.fromMode, "default")
        XCTAssertEqual(change.toMode, "auto")
        XCTAssertEqual(change.cause, "OWNER_PICK")
        XCTAssertEqual(change.client, "ios")
    }

    func testReducerMergesMarkersAcrossTailLoadOlderLoadNewerAroundAndTrim() {
        func userEvent(_ seq: Int, _ text: String) -> RunEvent {
            RunEvent(seq: seq, type: .user, ts: "2026-12-22T02:00:00.000Z",
                     turnId: "t-\(seq)", payload: .object(["text": .string(text)]))
        }
        let mTail = TimelineMarker(kind: .ownerRequest, refId: "req-tail",
                                   at: "2026-12-22T02:20:00.000Z", afterSeq: .seq(20))
        let mOlder = TimelineMarker(kind: .openItem, refId: itemPublic,
                                    at: "2026-12-22T02:10:00.000Z", afterSeq: .seq(10))
        let mHead = TimelineMarker(kind: .promotionReceipt, refId: "pr-1",
                                   at: "2026-12-22T01:50:00.000Z", afterSeq: .head)
        let mNewer = TimelineMarker(kind: .scheduleCard, refId: "sch-1",
                                    at: "2026-12-22T02:30:00.000Z", afterSeq: .seq(30))

        var reducer = TranscriptReducer()
        reducer.applyTailPage(EventPage(events: [userEvent(20, "twenty")],
                                        markers: [mTail, mHead], hasMore: true, before: 20, after: nil))
        // Defensive guard: `.head` is stripped when `hasMore == true`.
        XCTAssertEqual(reducer.state.markers, [mTail])

        // `prependOlder` reaching page 1 (`hasMore == false`) brings in `.head` and `.seq(10)`.
        reducer.prependOlder(EventPage(events: [userEvent(10, "ten")],
                                       markers: [mHead, mOlder], hasMore: false, before: nil, after: 10))
        XCTAssertEqual(reducer.state.markers, [mHead, mOlder, mTail])

        // `appendNewer` merges `.seq(30)` without duplicating existing markers.
        reducer.appendNewer(EventPage(events: [userEvent(30, "thirty")],
                                      markers: [mTail, mNewer], hasMore: false, before: nil, after: nil))
        XCTAssertEqual(reducer.state.markers, [mHead, mOlder, mTail, mNewer])

        // `applyRecordPage` replaces markers with the `?around=` page's slice.
        reducer.applyRecordPage(EventPage(events: [userEvent(10, "ten")],
                                          markers: [mOlder], hasMore: true, before: 10, after: 10))
        XCTAssertEqual(reducer.state.markers, [mOlder])

        // `trimOlder` drops `.head` and markers below `newOldestSeq`.
        reducer.applyTailPage(EventPage(events: (1...12).map { userEvent($0, "m\($0)") },
                                        markers: [
                                            TimelineMarker(kind: .promotionReceipt, refId: "h", at: "2026-12-22T00:00:00Z", afterSeq: .head),
                                            TimelineMarker(kind: .ownerRequest, refId: "r2", at: "2026-12-22T00:01:00Z", afterSeq: .seq(2)),
                                            TimelineMarker(kind: .ownerRequest, refId: "r11", at: "2026-12-22T00:02:00Z", afterSeq: .seq(11)),
                                        ],
                                        hasMore: false))
        // Add assistant replies (which carry durableSeq for trimOlder).
        for seq in 13...20 {
            reducer.apply(RunEvent(seq: seq, type: .assistant, ts: "2026-12-22T00:03:00Z",
                                   payload: .object(["text": .string("a\(seq)")])))
        }
        XCTAssertTrue(reducer.trimOlder(keeping: 5, slack: 0))
        XCTAssertTrue(reducer.state.markers.allSatisfy { marker in
            if case .seq(let s) = marker.afterSeq { return s >= (reducer.state.oldestSeq ?? 0) }
            return false
        }, "trimOlder must drop .head and pre-cut markers")
    }

    /// A decision made while the conversation was quiet, then messages, then the app reopened: the
    /// `after=` page starts at the first new message, so the decision's marker is on no page read so
    /// far, and only reading the markers again places it before those messages.
    func testMarkersReadAgainPlaceADecisionBeforeTheMessagesThatFollowedIt() {
        func reply(_ seq: Int, _ ts: String) -> RunEvent {
            RunEvent(seq: seq, type: .assistant, ts: ts, payload: .object(["text": .string("m\(seq)")]))
        }
        let decision = TimelineMarker(kind: .evidenceDecisionReceipt, refId: "task-1@1",
                                      at: "2026-12-28T14:21:00.000Z", afterSeq: .seq(20))
        let trimmed = TimelineMarker(kind: .ownerRequest, refId: "req-old",
                                     at: "2026-12-28T12:00:00.000Z", afterSeq: .seq(5))
        var reducer = TranscriptReducer()
        reducer.applyTailPage(EventPage(events: [reply(20, "2026-12-28T14:00:00.000Z")],
                                        markers: [], hasMore: true, before: 20, after: nil))
        reducer.appendNewer(EventPage(events: [reply(21, "2026-12-28T20:19:00.000Z")],
                                      markers: [], hasMore: false, before: nil, after: nil))
        let items = reducer.state.items

        reducer.adoptMarkers([trimmed, decision])

        XCTAssertEqual(reducer.state.markers, [decision], "a marker above the loaded window stays out")
        XCTAssertEqual(reducer.state.items, items)
        XCTAssertEqual(reducer.state.maxSeq, 21)
    }

    func testAPageStartsAfterOnlyWhatAnOlderPageHolds() {
        let events = [RunEvent(seq: 20, type: .assistant, ts: "2026-12-28T14:00:00.000Z"),
                      RunEvent(seq: 21, type: .assistant, ts: "2026-12-28T15:00:00.000Z")]
        let page = EventPage(events: events, hasMore: true, before: 20)
        XCTAssertTrue(page.startsAfter("2026-12-22T14:08:50.293Z"))
        XCTAssertFalse(page.startsAfter("2026-12-28T14:30:00.000Z"))
        XCTAssertFalse(page.startsAfter("2026-12-29T09:00:00.000Z"))
        XCTAssertFalse(page.startsAfter(nil))
        XCTAssertFalse(EventPage(events: events, hasMore: false).startsAfter("2026-12-22T14:08:50.293Z"),
                       "a page with nothing before it holds its own head")
    }

    /// The live tail is where a card waits for its marker, not where it stays: every hold asks for
    /// the marker, and a later read of the same card does not walk it down the conversation.
    func testACardHeldAtTheLiveTailReadsItsMarker() throws {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("OrbitApp/Sources/OrbitApp/ConsoleModel.swift")
        let model = try String(contentsOf: file, encoding: .utf8)
        func body(_ start: String) throws -> String {
            let tail = try XCTUnwrap(model.components(separatedBy: start).dropFirst().first, start)
            return try XCTUnwrap(tail.components(separatedBy: "\n    }\n").first)
        }
        let hold = try body("private func holdAtLiveTail(")
        XCTAssertTrue(hold.contains("guard liveTailPlacements[cardID] == nil else { return }"))
        XCTAssertTrue(hold.contains("refreshTailMarkers()"))
        XCTAssertTrue(try body("private func refreshTailMarkers()").contains("reducer.adoptMarkers(page.markers)"))
        XCTAssertTrue(try body("private func refreshTailMarkers()").contains("!page.startsAfter($0.value.at)"),
                      "a card older than the newest page does not stay at the tail")
        // Each list of records asks its OWN read whether it has been read before. Evidence asked the
        // ruler's, and every old decision was drawn in one pile at the tail (owner report, 2026-12-31).
        let evidence = try body("private func adoptEvidenceReceipts(")
        XCTAssertTrue(evidence.contains("let allowLiveTail = lastEvidenceRead > .distantPast"))
        XCTAssertFalse(evidence.contains("lastRulerRead"))
        for door in ["private func deliverTimeline(", "private func adoptQuestionRecord("] {
            let text = try body(door)
            XCTAssertTrue(text.contains("holdAtLiveTail(card.id"), door)
            XCTAssertFalse(text.contains("liveTailPlacements["), door)
        }
    }

    func testMarkerIndexMatchesAcrossUUIDAndPublicIDSpellingsAndMergesModeChanges() {
        let mOpen = TimelineMarker(kind: .openItem, refId: itemPublic,
                                   at: "2026-12-22T02:00:00.000Z", afterSeq: .seq(15))
        let mModeOld = TimelineMarker(
            kind: .permissionModeChange, refId: "1", at: "2026-12-22T01:00:00.000Z", afterSeq: .seq(2),
            summary: TimelineMarkerSummary(title: "Mode", outcome: "plan", meta: [
                "seq": .int(1), "fromMode": .string("auto"), "toMode": .string("plan"),
                "cause": .string("OWNER_PICK"), "client": .string("web"),
            ]))
        let index = TimelineMarkerIndex([mOpen, mModeOld])

        // Matches whether the control-plane card carries UUID or Base62 public id.
        XCTAssertEqual(index.marker(for: .escalatedItem(itemID: itemUUID)), mOpen)
        XCTAssertEqual(index.marker(for: .escalatedItem(itemID: itemPublic)), mOpen)

        let detailChange = SessionPermissionModeChange(fromMode: "plan", toMode: "auto", cause: "OWNER_PICK",
                                                       client: "ios", at: "2026-12-22T02:05:00.000Z", seq: 2)
        let merged = index.permissionModeChanges(merging: [detailChange])
        XCTAssertEqual(merged.map { $0.seq }, [1, 2])
        XCTAssertEqual(merged[0].client, "web")
        XCTAssertEqual(merged[1].client, "ios")
    }

    func testDeepLinkAcceptsMarkerIDsAndIsoTimestamps() throws {
        let markerID = "open_item:\(itemPublic)"
        let markerURL = try XCTUnwrap(URL(string: "orbit://session/\(sessionPublic)?at=\(markerID)"))
        XCTAssertEqual(SessionRecordLink.parse(markerURL, host: nil)?.record, markerID)

        let ts = "2026-12-22T02:15:35.574Z"
        let tsURL = try XCTUnwrap(URL(string: "https://orbitd.io/sessions/\(sessionPublic)?at=\(ts)"))
        XCTAssertEqual(SessionRecordLink.parse(tsURL, host: "https://orbitd.io")?.record, ts)

        let badURL = try XCTUnwrap(URL(string: "orbit://session/\(sessionPublic)?at=unknown_kind:123"))
        XCTAssertNil(SessionRecordLink.parse(badURL, host: nil))
    }

    func testPreWindowWaitingCapsulePreservesOffWindowAroundTargetAndPointsAbove() {
        let preWindow = BelowRow(rowID: "open-item-\(itemPublic)", isQuestion: false,
                                 aroundTarget: "open_item:\(itemPublic)")
        let inWindow = BelowRow(rowID: "question-q1", isQuestion: true)
        let ordered = NeedsYouLogic.orderBelowRows(
            [BelowRowCandidate(row: inWindow), BelowRowCandidate(row: preWindow)],
            rowIndices: ["i1": 0, "question-q1": 1],
            canPageOlder: true, detached: false)
        XCTAssertEqual(ordered.map(\.rowID), [preWindow.rowID, inWindow.rowID])
        XCTAssertEqual(ordered.first?.aroundTarget, "open_item:\(itemPublic)")
        XCTAssertNil(ordered.last?.aroundTarget)

        let side = NeedsYouLogic.side(ofRow: preWindow.rowID,
                                      rowIDs: ["load-older-50", "i1", "question-q1"],
                                      topVisibleRowID: "i1",
                                      onScreenRowIDs: ["i1", "question-q1"],
                                      aroundTarget: preWindow.aroundTarget,
                                      canPageOlder: true, detached: false)
        XCTAssertEqual(side, .above)

        let capsule = NeedsYouLogic.here(rows: ordered, approvalIDs: [], side: side)
        XCTAssertEqual(capsule?.aroundTarget, "open_item:\(itemPublic)")
        XCTAssertEqual(capsule?.side, .above)
        XCTAssertEqual(capsule?.text, "2 waiting above")
    }

    func testAppleClientsRetireReceiptAnchorAndPermissionModeSidePagination() throws {
        func read(_ relative: String) throws -> String {
            var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            for _ in 0..<12 {
                let candidate = dir.appendingPathComponent(relative)
                if FileManager.default.fileExists(atPath: candidate.path) {
                    return try String(contentsOf: candidate, encoding: .utf8)
                }
                dir.deleteLastPathComponent()
            }
            throw NSError(domain: "missing \(relative)", code: 1)
        }
        let rows = try read("src/macos/OrbitKit/Sources/OrbitKit/Transcript/TranscriptRows.swift")
        XCTAssertFalse(rows.contains("public enum ReceiptAnchor"), "ReceiptAnchor must be retired")
        XCTAssertFalse(rows.contains("DeliveryAnchor.exception"), "DeliveryAnchor.exception timestamp join must be retired")
        XCTAssertFalse(rows.contains("DeliveryAnchor.promotion"), "DeliveryAnchor.promotion timestamp join must be retired")

        let model = try read("src/macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift")
        XCTAssertFalse(model.contains("loadOlderPermissionModesIfNeeded"), "redundant /permission-mode-changes side-pagination must be retired")
        XCTAssertFalse(model.contains("receiptClocks"), "ReceiptAnchor.Clocks must be retired from ConsoleModel")
        XCTAssertTrue(model.contains("var placedDecisionCards: [DeliveredDecisionCard]"))
        XCTAssertTrue(model.contains("markerIndex.permissionModeChanges(merging:"))

        let view = try read("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        XCTAssertTrue(view.contains("console.openRecord(target)"),
                      "waiting capsule must jump to pre-window markers via ?around=")
        XCTAssertFalse(view.contains("clocks: console.receiptClocks"))
    }
}

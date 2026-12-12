import XCTest
@testable import OrbitKit

final class SessionFindTests: XCTestCase {
    func testEventSearchResponseDecodesFullAndMinimalPayloads() throws {
        let json = """
        {
          "q": "rate limit",
          "total": 312,
          "totalCapped": true,
          "hits": [
            {
              "seq": 42,
              "type": "tool_result",
              "toolName": "Bash",
              "ts": "2026-12-10T12:00:00.000Z",
              "snippet": "HTTP 429 rate limit exceeded"
            },
            {
              "seq": 10,
              "type": "user",
              "toolName": null,
              "ts": "2026-12-10T11:30:00.000Z",
              "snippet": "Can we log the rate limit?"
            }
          ]
        }
        """
        let decoded = try JSONDecoder().decode(EventSearchResponse.self, from: Data(json.utf8))
        XCTAssertEqual(decoded.q, "rate limit")
        XCTAssertEqual(decoded.total, 312)
        XCTAssertEqual(decoded.totalCapped, true)
        XCTAssertEqual(decoded.hits.count, 2)
        XCTAssertEqual(decoded.hits[0].seq, 42)
        XCTAssertEqual(decoded.hits[0].toolName, "Bash")
        XCTAssertEqual(decoded.hits[1].type, "user")
        XCTAssertNil(decoded.hits[1].toolName)
    }

    func testHitLabelsMatchWebCopy() {
        XCTAssertEqual(SessionFindLogic.hitLabel(type: "user", toolName: nil), "You")
        XCTAssertEqual(SessionFindLogic.hitLabel(type: "assistant", toolName: nil), "Reply")
        XCTAssertEqual(SessionFindLogic.hitLabel(type: "thinking", toolName: nil), "Thinking")
        XCTAssertEqual(SessionFindLogic.hitLabel(type: "error", toolName: nil), "Error")
        XCTAssertEqual(SessionFindLogic.hitLabel(type: "tool_result", toolName: nil), "Tool output")
        XCTAssertEqual(SessionFindLogic.hitLabel(type: "tool_use", toolName: "Bash"), "Bash")
        XCTAssertTrue(SessionFindLogic.isToolHit(type: "tool_result", toolName: nil))
        XCTAssertTrue(SessionFindLogic.isToolHit(type: "tool_use", toolName: "Read"))
        XCTAssertFalse(SessionFindLogic.isToolHit(type: "assistant", toolName: nil))
    }

    func testQueryWordsAndMultiWordSnippetHighlight() {
        XCTAssertEqual(SessionFindLogic.queryWords("  **rate**  `limit` "), ["rate limit", "limit", "rate"])
        XCTAssertEqual(SessionFindLogic.queryWords("   "), [])

        let phraseSegs = SessionFindLogic.splitHighlight("Hit a Rate Limit today", query: "rate limit")
        XCTAssertEqual(phraseSegs, [
            .init(text: "Hit a ", match: false),
            .init(text: "Rate Limit", match: true),
            .init(text: " today", match: false),
        ])

        let splitSegs = SessionFindLogic.splitHighlight("codex-rate-limit.spec.ts", query: "rate limit")
        XCTAssertEqual(splitSegs, [
            .init(text: "codex-", match: false),
            .init(text: "rate", match: true),
            .init(text: "-", match: false),
            .init(text: "limit", match: true),
            .init(text: ".spec.ts", match: false),
        ])
    }

    func testStepIndexWrapsAroundAndEntersFromNil() {
        XCTAssertNil(SessionFindLogic.stepIndex(current: nil, delta: 1, count: 0))
        XCTAssertEqual(SessionFindLogic.stepIndex(current: nil, delta: 1, count: 5), 0)
        XCTAssertEqual(SessionFindLogic.stepIndex(current: nil, delta: -1, count: 5), 4)
        XCTAssertEqual(SessionFindLogic.stepIndex(current: 4, delta: 1, count: 5), 0)
        XCTAssertEqual(SessionFindLogic.stepIndex(current: 0, delta: -1, count: 5), 4)
        XCTAssertEqual(SessionFindLogic.stepIndex(current: 2, delta: 1, count: 5), 3)
    }

    func testStatusTextAndListSummary() {
        XCTAssertEqual(
            SessionFindLogic.statusText(query: "rate", isSearching: true, hitsCount: 0, total: 0, totalCapped: false, cursor: nil),
            "Searching…"
        )
        XCTAssertEqual(
            SessionFindLogic.statusText(query: "rate", isSearching: false, hitsCount: 0, total: 0, totalCapped: false, cursor: nil),
            "No matches"
        )
        XCTAssertEqual(
            SessionFindLogic.statusText(query: "rate", isSearching: false, hitsCount: 14, total: 14, totalCapped: false, cursor: 2),
            "3 / 14"
        )
        XCTAssertEqual(
            SessionFindLogic.statusText(query: "rate", isSearching: false, hitsCount: 200, total: 312, totalCapped: true, cursor: 0),
            "1 / 200 of 312+"
        )
        XCTAssertEqual(SessionFindLogic.listSummary(hitsCount: 1, total: 1, totalCapped: false), "1 match")
        XCTAssertEqual(SessionFindLogic.listSummary(hitsCount: 14, total: 14, totalCapped: false), "14 matches")
        XCTAssertEqual(SessionFindLogic.listSummary(hitsCount: 200, total: 312, totalCapped: true), "200 of 312+ matches")
    }

    func testReducerStampsUserSeqAndAnchorFindsUserAndFallbackItems() {
        var reducer = TranscriptReducer()
        reducer.apply(RunEvent(seq: 5, type: .user, turnId: "t1", payload: .object(["text": .string("First question")])))
        reducer.apply(RunEvent(seq: 6, type: .assistant, payload: .object(["text": .string("First answer")])))
        reducer.apply(RunEvent(seq: 12, type: .user, turnId: "t2", payload: .object(["text": .string("Second question")])))

        let items = reducer.state.items
        XCTAssertEqual(items.count, 3)
        if case .user(let first) = items[0] {
            XCTAssertEqual(first.seq, 5)
        } else {
            XCTFail("expected user bubble at index 0")
        }
        if case .user(let second) = items[2] {
            XCTAssertEqual(second.seq, 12)
        } else {
            XCTFail("expected user bubble at index 2")
        }

        XCTAssertEqual(TranscriptRecordAnchor.itemID(forSeq: 5, in: items), items[0].id)
        XCTAssertEqual(TranscriptRecordAnchor.itemID(forSeq: 6, in: items), items[1].id)
        XCTAssertEqual(TranscriptRecordAnchor.itemID(forSeq: 9, in: items), items[1].id,
                       "unrendered event seq falls back to the preceding item")
        XCTAssertEqual(TranscriptRecordAnchor.itemID(forSeq: 12, in: items), items[2].id)
    }

    func testGuestFindCallsAMessageMessageAndPagesBackOnlyWhileTheHitIsOlder() {
        XCTAssertEqual(SessionFindLogic.hitLabel(type: "user", toolName: nil,
                                                 userLabel: SessionFindCopy.guestMessageHit), "Message")
        XCTAssertEqual(SessionFindLogic.hitLabel(type: "assistant", toolName: nil,
                                                 userLabel: SessionFindCopy.guestMessageHit), "Reply")
        XCTAssertEqual(SessionFindLogic.hitLabel(type: "tool_use", toolName: "Bash",
                                                 userLabel: SessionFindCopy.guestMessageHit), "Bash")
        XCTAssertTrue(SessionFindLogic.needsOlderPage(seq: 10, oldestSeq: 300, hasMoreOlder: true))
        XCTAssertFalse(SessionFindLogic.needsOlderPage(seq: 10, oldestSeq: 300, hasMoreOlder: false))
        XCTAssertFalse(SessionFindLogic.needsOlderPage(seq: 300, oldestSeq: 300, hasMoreOlder: true))
        XCTAssertFalse(SessionFindLogic.needsOlderPage(seq: 10, oldestSeq: nil, hasMoreOlder: true))
        // The guest list's row ids are what the find jump scrolls to.
        let bubble = UserBubble(id: "u1", text: "hi", ts: nil, pending: false, queued: false)
        XCTAssertEqual(GuestTranscriptListRow.item(.user(bubble)).id, GuestTranscriptListRow.itemRowID("u1"))
    }

    func testTheGuestViewWiresInTheOwnersFindOverTheGuestDoor() throws {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let guest = try String(contentsOf: root.appendingPathComponent("OrbitApp/Sources/OrbitApp/Views/GuestSessionView.swift"))
        let bar = try String(contentsOf: root.appendingPathComponent("OrbitApp/Sources/OrbitApp/Views/Console/SessionFindBar.swift"))
        let api = try String(contentsOf: root.appendingPathComponent("OrbitKit/Sources/OrbitKit/Net/APIClient.swift"))

        XCTAssertTrue(bar.contains("protocol SessionFindHost"), "the find bar searches any host, not only the owner's console")
        XCTAssertTrue(guest.contains("final class GuestConversationModel: SessionFindHost"), "the guest model is a find host")
        XCTAssertTrue(guest.contains("SessionFindOverlay(state: findState, console: conversation"),
                      "the guest view mounts the owner's find overlay")
        XCTAssertTrue(guest.contains("Button(SessionFindCopy.menuItem, systemImage: \"magnifyingglass\")"),
                      "the guest view's ⋯ menu offers Find in session")
        XCTAssertTrue(guest.contains(".keyboardShortcut(\"f\", modifiers: .command)"), "⌘F opens it")
        XCTAssertTrue(guest.contains("api.searchGuestSessionEvents("), "it searches through the guest door")
        XCTAssertFalse(guest.contains("api.searchSessionEvents("), "never through the owner's search")
        XCTAssertTrue(guest.contains("await loadOlder()"), "a jump pages back through the guest door's own paging")
        XCTAssertTrue(api.contains("\"guest-sessions/\\(sessionID)/events/search\""), "the guest search route")
    }

    func testConsoleViewAndModelWireInSessionFindAcrossPlatforms() throws {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let consoleView = try String(contentsOf: root.appendingPathComponent("OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift"))
        let consoleModel = try String(contentsOf: root.appendingPathComponent("OrbitApp/Sources/OrbitApp/ConsoleModel.swift"))
        let toolCards = try String(contentsOf: root.appendingPathComponent("OrbitApp/Sources/OrbitApp/Views/Console/ToolCards.swift"))
        let selectable = try String(contentsOf: root.appendingPathComponent("OrbitApp/Sources/OrbitApp/Views/Console/SelectableText.swift"))

        XCTAssertTrue(consoleView.contains("OrbitMenuAction(SessionFindCopy.menuItem, systemImage: \"magnifyingglass\")"),
                      "⋯ menu offers Find in session on both iOS and macOS")
        XCTAssertTrue(consoleView.contains(".keyboardShortcut(\"f\", modifiers: .command)"),
                      "⌘F opens in-session find")
        XCTAssertTrue(consoleView.contains("SessionFindOverlay(state: findState, console: console"),
                      "ConsoleView mounts SessionFindOverlay")
        XCTAssertTrue(consoleView.contains("findState.close()"),
                      "switching sessions closes and clears find")
        XCTAssertTrue(consoleModel.contains("func searchEvents(query: String)"),
                      "ConsoleModel queries GET /sessions/:id/events/search")
        XCTAssertTrue(consoleModel.contains("func jumpToSeq(_ seq: Int)"),
                      "ConsoleModel pages history and jumps to hit seq")
        XCTAssertTrue(toolCards.contains("@Environment(\\.revealedItemID) private var revealedItemID"),
                      "StepsRowView expands when revealedItemID lands inside it")
        XCTAssertTrue(selectable.contains("@Environment(\\.sessionFindHighlight) private var findHighlight"),
                      "SelectableText highlights matching query terms")
    }
}

import Foundation
import XCTest
@testable import OrbitKit

/// A queued turn carries every card its row in the queue list carries — each kind, on a row first
/// seen in a listing and on a row reconciled in place — and they are the cards its echo will carry.
///
/// The console draws a queued turn and a delivered one through the same dispatch (`UserTurnRow`), so
/// what decides whether a waiting turn is drawn as its card or as the owner's bubble is only whether
/// the card reached the `UserBubble`. Each card used to be copied onto the queued row by hand, in two
/// places, and `taskStart` never was. These run the JSON the server lists (sessions/turn-cards.ts
/// `TurnCards`, under the same keys) through `reconcileQueuedTurns`, and the census at the top fails
/// for a card field `UserBubble` grows that no fixture here covers.
final class QueuedTurnCardsTests: XCTestCase {

    /// One card of each kind, under the key the queue list and the echo carry it by, named for the
    /// `UserBubble` field it is drawn from.
    private static let fixtures: [(field: String, key: String, card: String)] = [
        ("itemCard", "openItemDelivery", """
            {"itemId": "item-1", "kind": "INTEGRATION_CONFLICT", "title": "Merge conflict on project/34Y7",
             "files": ["src/web/src/components/WorkspaceView.tsx"]}
            """),
        ("ownerAnswer", "ownerAnswer", """
            {"itemId": "item-2", "kind": "COORDINATOR_QUESTION", "sessionId": "s-coordinator",
             "deliveredAt": "2026-10-06T05:39:58.000Z"}
            """),
        ("coordinatorDelivery", "coordinatorDelivery", """
            {"kind": "EVIDENCE_SUBMITTED",
             "task": {"id": "01a0d6a9-d763-70e1-b4cf-8793e971b513",
                      "title": "Wiki model queue: one claim can take more requests than the concurrency room"},
             "revision": 1, "count": null, "deliveredAt": "2026-10-31T11:30:00.000Z"}
            """),
        ("taskStart", "taskStart", """
            {"taskId": "01a0cca7-8609-70ed-a0e2-d4b55b832b60", "title": "runner + web：配额按账户归属",
             "completionCriterion": "EVIDENCE_JUDGMENT", "auto": true,
             "project": {"id": "01a0cca0-aeaa-7618-bd5a-caccc089108c", "title": "Codex 多账户"}}
            """),
        ("startedCard", "projectStarted", """
            {"by": "CONFIRMATION", "projectId": "01a0cca0-aeaa-7618-bd5a-caccc089108c",
             "projectTitle": "统一排队与已投递消息的卡片渲染", "criteriaCount": 4}
            """),
        ("sessionMessage", "sessionMessage", """
            {"fromSessionId": "s-sender", "fromTitle": "统一排队与已投递消息的卡片渲染", "fromAgentName": "orbit-develop"}
            """),
        ("repliedTo", "repliedTo", "\"The build host has 41 GB free.\""),
        ("externalSender", "externalSender", """
            {"source": "FEISHU", "name": "Li Lei"}
            """),
        ("sessionReplies", "sessionReplies", """
            [{"requestId": "req1", "outcome": "REPLIED", "fromSessionId": "s-asked",
              "fromTitle": "分析 session 列表页性能", "requestPreview": "再跑一组只读探针", "replyText": "全部只读执行"}]
            """),
        ("reviewRequest", "confirmationReviewRequest", """
            {"requestId": "cr-1", "reviewId": "rv-1", "taskId": "task-1", "title": "Review the run's report",
             "runSessionId": "s-run", "dueAt": "2026-10-06T12:00:00.000Z"}
            """),
        ("reviewReturn", "confirmationReturn", """
            {"requestId": "cr-1", "recordId": "rec-1", "reviewerTitle": "Reviewer",
             "reason": "The evidence cites no run", "problems": [{"key": "p1", "text": "No TOOL_CALL resolves"}]}
            """),
        ("reviewAnswers", "confirmationAnswers", """
            {"decisionId": "dc-1", "taskId": "task-1", "title": "Welcome email for new accounts",
             "decidedAt": "2026-11-11T05:13:08.000Z",
             "answers": [{"key": "n1", "question": "How should it reach main?", "choice": "Merge to main now",
                          "text": null, "notShown": false}]}
            """),
        ("evidenceReview", "evidenceReview", """
            {"evidenceId": "ev-1", "taskId": "task-2", "title": "iOS/macOS: new account welcome card",
             "revision": "1", "runSessionId": "s-run", "dueAt": "2026-11-11T05:35:30.000Z",
             "claim": "The card shows in all three states.", "state": "OPEN", "latestRevision": "1", "decision": null}
            """),
        ("evidenceSendBack", "evidenceSendBack", """
            {"decisionId": "dc-2", "taskId": "task-2", "title": "iOS/macOS: new account welcome card",
             "revision": "1", "note": "The macOS screenshot is missing.", "by": "SESSION",
             "bySessionId": "s-dispatcher", "byTitle": "新用户欢迎卡片"}
            """),
        ("runQuestion", "runQuestion", """
            {"requestId": "rq-1", "approvalId": "ap-1", "taskId": "task-3", "taskTitle": "K4 baseline hold",
             "runSessionId": "s-run", "replyBy": "2026-11-11T06:10:00.000Z", "state": "OPEN", "approvalStatus": "PENDING",
             "questions": [{"question": "Keep its place?", "options": [{"label": "Keep"}, {"label": "Back"}]}],
             "answers": null, "answeredBy": null}
            """),
        ("runNotice", "runNotice", """
            {"requestId": "rn-1", "taskId": "task-4", "taskTitle": "Three clients", "runSessionId": "s-run",
             "message": "Android emulator is down.", "state": "OPEN"}
            """),
        ("taskFailure", "taskFailure", """
            {"kind": "RUN_FAILED", "taskId": "task-5", "title": "Fix plan-usage sheet", "taskStatus": "OPEN",
             "runSessionId": "s-run", "state": "OPEN", "runtime": "opencode / deepseek-v4.1-flash-free",
             "numTurns": 0, "changedFiles": 0, "branch": null, "detail": "opencode runtime not initialized"}
            """),
        ("sessionOpening", "sessionOpening", """
            {"kind": "COORDINATOR", "target": {"kind": "PROJECT", "id": "01a0cca0-aeaa-7618-bd5a-caccc089108c",
             "title": "Landing checks"}, "mention": null}
            """),
        ("scheduledRun", "scheduledRun", """
            {"scheduleId": "01a0d7b2-3e1f-7c4a-9d2e-5f6a7b8c9d0e", "runNumber": 12,
             "title": "Watch the moonshot-dashboard releases", "trigger": "SCHEDULED",
             "plannedLocal": "18:00 Asia/Singapore", "intent": "Tell me when a release lands",
             "lastRun": {"state": "CHANGED", "date": "2026-12-04"},
             "reported": [{"key": "v0.9.0", "firstReported": "2026-11-30"},
                          {"key": "v0.9.1", "firstReported": "2026-12-02"},
                          {"key": "v0.9.2", "firstReported": null}],
             "reportedMore": 4, "note": "The 0.9 line is still settling.",
             "accessLevel": "CHECK_ONLY", "firing": null,
             "prompt": "Check the releases page and report anything new."}
            """),
    ]

    /// Everything on a `UserBubble` that is not a card: the turn's words and inputs, and how far it got.
    private static let notCards: Set<String> = [
        "id", "text", "attachments", "ts", "seq", "clientTurnId", "turnId", "pending", "queued", "undelivered",
        "note", "authoredByOrbit", "steer", "delivery", "withdrawable", "shell",
        "receipt", "deliveryCode", "deliveryReason", "opensTurn",
        // Settings › Translation: how far the owner's own message got in translation — their words,
        // not a card (`TranslationTests` covers it off the queue).
        "translation",
        // The session's opening prompt, which the held tag's Cancel leaves alone (`HeldCancelTests`).
        "opening",
        // Why a send from here is `Not sent` (`NotSentBubbleTests`): this end's, never the queue's.
        "notSentReason",
        // A first message held until it has a model (`OrbitModelsTests`): this end's, never the queue's.
        "awaitingModel",
    ]

    /// What the agent reads on such a turn: words written for it, which no card is read out of.
    private static let content = "Words the control plane wrote for the agent."

    private func row(_ turnId: String, cards: [(key: String, card: String)]) -> String {
        let extra = cards.map { ", \"\($0.key)\": \($0.card)" }.joined()
        return """
            {"turnId": "\(turnId)", "kind": "message", "content": "\(Self.content)",
             "attachments": []\(extra), "authoredByOrbit": true}
            """
    }

    private func listing(_ rows: String...) throws -> [QueuedTurnInfo] {
        try JSONDecoder().decode([QueuedTurnInfo].self, from: Data("[\(rows.joined(separator: ","))]".utf8))
    }

    /// The card fields that hold a card, by name.
    private func filled(_ cards: TurnCards) -> Set<String> {
        Set(Mirror(reflecting: cards).children.compactMap { child -> String? in
            let value = Mirror(reflecting: child.value)
            return value.displayStyle == .optional && value.children.isEmpty ? nil : child.label
        })
    }

    private func onlyQueued(_ reducer: TranscriptReducer) throws -> UserBubble {
        XCTAssertEqual(reducer.state.queued.count, 1)
        return try XCTUnwrap(reducer.state.queued.first)
    }

    // MARK: - the census

    /// Every card a turn can be drawn as is carried by `TurnCards`, the value the queue sets as a whole,
    /// and has a fixture below. A card field added to `UserBubble` and to the echo alone fails here —
    /// which is how a queued turn would go back to being drawn as the owner's bubble.
    func testEveryCardABubbleCanCarryIsCarriedOffTheQueueAndCoveredHere() {
        let carried = Set(Mirror(reflecting: TurnCards()).children.compactMap(\.label))
        let top = Mirror(reflecting: UserBubble(id: "u", text: "", pending: false))
        let fieldsMirror: Mirror = {
            if let storage = top.children.first(where: { $0.label == "storage" })?.value,
               let fields = Mirror(reflecting: storage).children.first(where: { $0.label == "fields" })?.value {
                return Mirror(reflecting: fields)
            }
            return top
        }()
        let bubble = Set(fieldsMirror.children.compactMap(\.label))
        XCTAssertEqual(bubble.subtracting(Self.notCards), carried,
                       "UserBubble has a field that is neither one of TurnCards nor listed in notCards: a card "
                           + "belongs on TurnCards, QueuedTurnInfo.cards and a fixture here; anything else in notCards")
        XCTAssertEqual(Set(Self.fixtures.map(\.field)), carried, "a card with no fixture is a card nobody checked")
        XCTAssertEqual(Self.fixtures.count, carried.count, "one fixture per card")
    }

    // MARK: - each card, through both branches

    /// A row first seen in a listing is created holding its card, and only that one.
    func testEachCardIsOnARowFirstSeenInAListing() throws {
        for fixture in Self.fixtures {
            var reducer = TranscriptReducer()
            reducer.reconcileQueuedTurns(try listing(row("t-\(fixture.key)", cards: [(fixture.key, fixture.card)])),
                                         knownBefore: [])
            let bubble = try onlyQueued(reducer)
            XCTAssertEqual(filled(bubble.cards), [fixture.field], "\(fixture.key) did not reach the new row")
            XCTAssertEqual(bubble.text, Self.content)
            XCTAssertTrue(bubble.queued && bubble.pending && bubble.authoredByOrbit)
        }
    }

    /// A row already on screen takes the card a later listing carries — the same row, not a second
    /// one — and lets go of it when a listing no longer does, because the cards are set as a whole.
    func testEachCardIsOnARowReconciledInPlace() throws {
        for fixture in Self.fixtures {
            let turnId = "t-\(fixture.key)"
            var reducer = TranscriptReducer()
            reducer.reconcileQueuedTurns(try listing(row(turnId, cards: [])), knownBefore: [])
            let before = try onlyQueued(reducer)
            XCTAssertEqual(before.cards, TurnCards(), "an ordinary row carries no card")

            reducer.reconcileQueuedTurns(try listing(row(turnId, cards: [(fixture.key, fixture.card)])),
                                         knownBefore: [turnId])
            let after = try onlyQueued(reducer)
            XCTAssertEqual(after.id, before.id, "the row was replaced rather than reconciled")
            XCTAssertEqual(filled(after.cards), [fixture.field], "\(fixture.key) did not reach the row in place")

            reducer.reconcileQueuedTurns(try listing(row(turnId, cards: [])), knownBefore: [turnId])
            XCTAssertEqual(try onlyQueued(reducer).cards, TurnCards(), "\(fixture.key) outlived its listing")
        }
    }

    /// One row carrying every card at once fills every field, with the values the server listed —
    /// on a new row and on a row reconciled in place alike.
    func testARowCarryingEveryCardFillsEveryField() throws {
        let all = Self.fixtures.map { (key: $0.key, card: $0.card) }
        var created = TranscriptReducer()
        created.reconcileQueuedTurns(try listing(row("t-all", cards: all)), knownBefore: [])
        var inPlace = TranscriptReducer()
        inPlace.reconcileQueuedTurns(try listing(row("t-all", cards: [])), knownBefore: [])
        inPlace.reconcileQueuedTurns(try listing(row("t-all", cards: all)), knownBefore: ["t-all"])

        for reducer in [created, inPlace] {
            let b = try onlyQueued(reducer)
            XCTAssertEqual(filled(b.cards), Set(Self.fixtures.map(\.field)))
            XCTAssertEqual(b.itemCard?.kind, .integrationConflict)
            XCTAssertEqual(b.itemCard?.files, ["src/web/src/components/WorkspaceView.tsx"])
            XCTAssertEqual(b.ownerAnswer?.kind, .coordinatorQuestion)
            XCTAssertEqual(b.ownerAnswer?.deliveredAt, "2026-10-06T05:39:58.000Z")
            XCTAssertEqual(b.coordinatorDelivery?.kind, .evidenceSubmitted)
            XCTAssertEqual(b.coordinatorDelivery?.revision, 1)
            XCTAssertEqual(b.coordinatorDelivery?.task?.id, "01a0d6a9-d763-70e1-b4cf-8793e971b513")
            XCTAssertEqual(b.taskStart?.taskId, "01a0cca7-8609-70ed-a0e2-d4b55b832b60")
            XCTAssertEqual(b.taskStart?.title, "runner + web：配额按账户归属")
            XCTAssertEqual(b.taskStart?.completionCriterion, .evidenceJudgment)
            XCTAssertEqual(b.taskStart?.project?.title, "Codex 多账户")
            XCTAssertEqual(b.taskStart?.auto, true)
            XCTAssertEqual(b.startedCard?.projectTitle, "统一排队与已投递消息的卡片渲染")
            XCTAssertEqual(b.startedCard?.criteriaCount, 4)
            XCTAssertEqual(b.sessionMessage?.fromSessionId, "s-sender")
            XCTAssertEqual(b.externalSender, ExternalMessageFrom(name: "Li Lei"))
            XCTAssertEqual(b.repliedTo, "The build host has 41 GB free.")
            XCTAssertEqual(b.sessionReplies?.map(\.requestId), ["req1"])
            XCTAssertEqual(b.sessionReplies?.first?.replyText, "全部只读执行")
            XCTAssertEqual(b.reviewRequest?.runSessionId, "s-run")
            XCTAssertEqual(b.reviewReturn?.problems.map(\.text), ["No TOOL_CALL resolves"])
            XCTAssertEqual(b.reviewAnswers?.answers.map(\.shown), ["Merge to main now"])
            XCTAssertEqual(b.evidenceReview?.dueAt, "2026-11-11T05:35:30.000Z")
            XCTAssertEqual(b.evidenceSendBack?.byTitle, "新用户欢迎卡片")
            XCTAssertEqual(b.runQuestion?.questions.first?.options, ["Keep", "Back"])
            XCTAssertEqual(b.runNotice?.message, "Android emulator is down.")
            XCTAssertEqual(b.sessionOpening?.target?.title, "Landing checks")
            XCTAssertEqual(b.scheduledRun?.runNumber, 12)
            XCTAssertEqual(b.scheduledRun?.title, "Watch the moonshot-dashboard releases")
            XCTAssertEqual(b.scheduledRun?.trigger, .scheduled)
            XCTAssertEqual(b.scheduledRun?.lastRun, ScheduledRunCard.LastRun(state: .changed, date: "2026-12-04"))
            XCTAssertEqual(b.scheduledRun?.reported.map(\.key), ["v0.9.0", "v0.9.1", "v0.9.2"])
            XCTAssertEqual(b.scheduledRun?.reportedMore, 4)
            XCTAssertEqual(b.scheduledRun?.note, "The 0.9 line is still settling.")
            XCTAssertEqual(b.scheduledRun?.prompt, "Check the releases page and report anything new.")
        }
    }

    // MARK: - the same cards as the echo

    /// While it waits and once a runner echoes it, a turn carries the same cards: the same JSON, under
    /// the same key, read off the queue list and off the `user` event's payload.
    func testAQueuedRowCarriesTheCardsItsEchoWillCarry() throws {
        for fixture in Self.fixtures {
            var queue = TranscriptReducer()
            queue.reconcileQueuedTurns(try listing(row("t-1", cards: [(fixture.key, fixture.card)])), knownBefore: [])

            let event = """
                {"seq": 1, "type": "user", "turnId": "t-1", "ts": "2026-10-06T05:41:10.000Z",
                 "payload": {"text": "\(Self.content)", "\(fixture.key)": \(fixture.card)}}
                """
            var echo = TranscriptReducer()
            echo.apply(try JSONDecoder().decode(RunEvent.self, from: Data(event.utf8)))
            let delivered = try XCTUnwrap(echo.state.items.compactMap { item -> UserBubble? in
                guard case .user(let b) = item else { return nil }
                return b
            }.first)

            XCTAssertEqual(try onlyQueued(queue).cards, delivered.cards, "\(fixture.key) reads differently on the queue")
            XCTAssertEqual(filled(delivered.cards), [fixture.field])
        }
    }
}

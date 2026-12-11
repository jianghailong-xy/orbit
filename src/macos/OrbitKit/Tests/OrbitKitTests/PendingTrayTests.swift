import XCTest
@testable import OrbitKit

/// The tray above the composer (docs/mocks/steer-tray, decided 2026-10-16): the reader's messages
/// nothing has read yet, out of the conversation until the engine reads them, one row each. Web
/// parity: `PendingTray.tsx`, `Transcript.tsx`'s `UnreadSteer`, `WorkspaceView.tsx`'s `inPendingTray`.
final class PendingTrayTests: XCTestCase {

    // MARK: - a steer waits in the tray until it is read

    private func steer(_ seq: Int, turn: String, text: String = "then push it to main",
                       delivery: String = "written", withdrawable: Bool = true,
                       extra: [String: JSONValue] = [:]) -> RunEvent {
        var payload: [String: JSONValue] = ["text": .string(text), "steer": .bool(true),
                                            "delivery": .string(delivery), "withdrawable": .bool(withdrawable)]
        payload.merge(extra) { _, new in new }
        return RunEvent(seq: seq, type: .user, ts: "2026-10-16T09:4\(seq):00Z", turnId: turn, payload: .object(payload))
    }

    private func delivery(_ seq: Int, turn: String, _ state: String) -> RunEvent {
        RunEvent(seq: seq, type: .userDelivery,
                 payload: .object(["turnId": .string(turn), "delivery": .string(state)]))
    }

    private func said(_ seq: Int, _ text: String) -> RunEvent {
        RunEvent(seq: seq, type: .assistant, payload: .object(["text": .string(text)]))
    }

    private func running() -> TranscriptReducer {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .user, turnId: "t0", payload: .object(["text": .string("fix the export")])))
        return r
    }

    private func userTexts(_ r: TranscriptReducer) -> [String] {
        r.state.items.compactMap(\.asUser).map(\.text)
    }

    func testASteerNothingHasReadWaitsInTheTrayNotTheConversation() {
        var r = running()
        r.apply(steer(2, turn: "t1"))

        XCTAssertEqual(userTexts(r), ["fix the export"])
        XCTAssertEqual(r.state.unreadSteers.map(\.turnId), ["t1"])
        let rows = TranscriptRows.build(state: r.state, statusCards: [], canPageOlder: false, showWorkingIndicator: false)
        XCTAssertFalse(rows.contains { if case .item(.user(let b)) = $0 { return b.turnId == "t1" }; return false })
    }

    func testOnceReadItIsDrawnWhereItWasReadAfterWhatCameBefore() {
        var r = running()
        r.apply(steer(2, turn: "t1"))
        r.apply(said(3, "the suite is still running"))
        r.apply(delivery(4, turn: "t1", "acknowledged"))
        r.apply(said(5, "pushing it to main"))

        XCTAssertTrue(r.state.unreadSteers.isEmpty)
        let order = r.state.items.map { item -> String in
            if let user = item.asUser { return "user:\(user.text)" }
            return "said:\(item.asAssistant?.displayText ?? "")"
        }
        XCTAssertEqual(order, ["user:fix the export", "said:the suite is still running",
                               "user:then push it to main", "said:pushing it to main"])
        XCTAssertEqual(r.state.items[2].asUser?.delivery, "acknowledged")
    }

    func testOneFoundUndeliveredIsDrawnWhereThatBecameKnown() {
        var r = running()
        r.apply(steer(2, turn: "t1"))
        r.apply(delivery(3, turn: "t1", "failed"))

        XCTAssertTrue(r.state.unreadSteers.isEmpty)
        XCTAssertEqual(r.state.items.last?.asUser?.undelivered, true)
    }

    func testAWindowReseededFromTheTailLeavesNoSteerFromTheWindowBeforeInTheTray() {
        // Production session 356t2FIZQrHDM4Z6G4HW7, steer seq 2128: read at 2133 on 2026-12-01, and still
        // "Waiting to be read" on the phone two days later. A window opened at an older record stopped
        // between the steer and the event saying it was read; jumping back to the tail dropped that
        // window's rows but kept its tray, and no event the new window holds could settle it.
        var r = TranscriptReducer()
        r.applyRecordPage(EventPage(events: [said(2127, "pushing round 3"), steer(2128, turn: "t1", delivery: "enqueued"),
                                             delivery(2129, turn: "t1", "written")],
                                    hasMore: true, before: 2127, after: 2129))
        XCTAssertEqual(r.state.unreadSteers.map(\.turnId), ["t1"])

        XCTAssertNil(r.replaceWindow(readerAtTail: true))
        r.applyTailPage(EventPage(events: [said(3000, "the README now opens with a tour")], hasMore: true))

        XCTAssertTrue(r.state.unreadSteers.isEmpty)
        XCTAssertTrue(PendingTray.rows(state: r.state, withdrawing: [], steering: [], steerOffered: false).isEmpty)
    }

    func testOneTheEngineDroppedIsNeverDrawn() {
        var r = running()
        r.apply(steer(2, turn: "t1"))
        r.apply(delivery(3, turn: "t1", "withdrawn"))

        XCTAssertTrue(r.state.unreadSteers.isEmpty)
        XCTAssertEqual(userTexts(r), ["fix the export"])
    }

    func testOneHandedBackRunsAsATurnOfItsOwnAndIsDrawnOnce() {
        var r = running()
        r.apply(steer(2, turn: "t1"))
        r.apply(delivery(3, turn: "t1", "requeued"))
        XCTAssertEqual(r.state.unreadSteers.map(\.delivery), ["requeued"], "queued now, still in the tray")

        r.apply(said(4, "the suite is green"))
        r.apply(RunEvent(seq: 5, type: .user, turnId: "t1",
                         payload: .object(["text": .string("then push it to main"), "delivery": .string("enqueued")])))

        XCTAssertTrue(r.state.unreadSteers.isEmpty)
        XCTAssertEqual(userTexts(r), ["fix the export", "then push it to main"])
        XCTAssertEqual(r.state.items.last?.asUser?.steer, false)
    }

    func testASteerOrbitFiledStaysWhereItsEchoLands() {
        var r = running()
        r.apply(steer(2, turn: "t1", text: "from the other session", extra: [
            "sessionMessage": .object(["fromSessionId": .string("session-2"), "fromTitle": .string("the other session")]),
        ]))
        XCTAssertTrue(r.state.unreadSteers.isEmpty)
        XCTAssertEqual(r.state.items.last?.asUser?.turnId, "t1")
    }

    func testTheRowAQueuedSendDrewIsTheRowItsEchoWaitsIn() {
        var r = running()
        r.addOptimisticUser(clientTurnId: "c1", text: "then push it to main", queued: true)
        r.setOptimisticTurnId(clientTurnId: "c1", turnId: "t1", steer: true)
        let id = r.state.queued[0].id
        r.apply(steer(2, turn: "t1"))

        XCTAssertTrue(r.state.queued.isEmpty)
        XCTAssertEqual(r.state.unreadSteers.map(\.id), [id], "the same row, from Sending… to Waiting to be read")
    }

    func testAQueuedSendsRowKeepsWhatTheOwnerWroteOnceTheEngineReadsIt() {
        // Settings › Translation: the echo carries the English the engine got and the owner's own words.
        // The row the queued send drew used to be rebuilt without them, so the read message showed the
        // English with no "Translated · Show original" (production session 34xwWVmkT8h7oUrqaatqD, seq 27).
        var r = running()
        r.addOptimisticUser(clientTurnId: "c1", text: "然后推到 main", queued: true)
        r.setOptimisticTurnId(clientTurnId: "c1", turnId: "t1", steer: true)
        let translation: JSONValue = .object(["state": .string("DONE"), "from": .string("zh-Hans"),
                                              "original": .string("然后推到 main")])
        r.apply(steer(2, turn: "t1", extra: ["translation": translation]))
        XCTAssertEqual(r.state.unreadSteers.first?.translation?.original, "然后推到 main")

        r.apply(delivery(3, turn: "t1", "acknowledged"))
        let read = r.state.items.compactMap(\.asUser).first { $0.turnId == "t1" }
        XCTAssertEqual(read?.text, "then push it to main")
        XCTAssertEqual(read?.translation?.state, .done)
        XCTAssertEqual(read?.translation?.original, "然后推到 main")
    }

    func testTheServersReceiptSettlesOneNoRunnerWillSpeakFor() {
        var r = running()
        r.apply(steer(2, turn: "t1"))
        r.reconcileQueuedTurns([
            QueuedTurnInfo(turnId: "t1", kind: "steer", content: "then push it to main", placement: "steer",
                           delivery: "unconfirmed"),
        ], knownBefore: [])

        XCTAssertTrue(r.state.unreadSteers.isEmpty)
        XCTAssertEqual(r.state.items.last?.asUser?.delivery, "unconfirmed")
        XCTAssertTrue(r.state.queued.isEmpty)
    }

    func testTheQueuedHandoffNoteTurnIsNoRowOfTheTailTheTrayOrTheHead() {
        // Start a new coordinator confirmed while a turn runs: the platform's note turn waits behind
        // it (board 02 ②). The listing carries no clientTurnId, only its words.
        let note = "From Orbit · handoff note\n\nThe owner is handing this project over to a new coordinator conversation."
        var r = running()
        r.reconcileQueuedTurns([
            QueuedTurnInfo(turnId: "q-owner", kind: "prompt", content: "also check the retries", placement: "queued"),
            QueuedTurnInfo(turnId: "q-note", kind: "prompt", content: note, authoredByOrbit: true, placement: "queued"),
            QueuedTurnInfo(turnId: "q-wake", kind: "prompt", content: "Orbit wake: a job finished", authoredByOrbit: true,
                           placement: "queued"),
        ], knownBefore: [])

        XCTAssertEqual(r.state.queued.map(\.turnId), ["q-owner", "q-wake"])
        XCTAssertEqual(PendingTray.rows(state: r.state, withdrawing: [], steering: [], steerOffered: true).map(\.bubble.turnId),
                       ["q-owner"], "the tray keeps the owner's own")

        r.reconcileQueuedTurns([
            QueuedTurnInfo(turnId: "q-note", kind: "prompt", content: note, authoredByOrbit: true, placement: "accepted"),
        ], knownBefore: r.state.listedTurnIDs)
        XCTAssertTrue(r.state.accepted.isEmpty, "nor the accepted head once a runner takes it")
        XCTAssertTrue(r.state.queued.isEmpty)
    }

    func testAnOlderPageDrawsItsSteersWhereTheyWereSent() {
        var r = TranscriptReducer()
        r.apply(said(10, "the newest reply"))
        r.prependOlder(EventPage(events: [
            RunEvent(seq: 1, type: .user, turnId: "t0", payload: .object(["text": .string("fix the export")])),
            steer(2, turn: "t1"),
        ], hasMore: false))

        XCTAssertTrue(r.state.unreadSteers.isEmpty)
        XCTAssertEqual(userTexts(r), ["fix the export", "then push it to main"])
    }

    /// The seam scroll-up paging leaves: the steer's `user` event in an older page, its `acknowledged`
    /// in the window loaded first. It is drawn where it was read — after the call before the reading —
    /// as one pass over every event (web's) draws it, not where it was sent.
    func testAnOlderPageDrawsASteerTheWindowSawReadWhereItWasRead() {
        var r = TranscriptReducer()
        r.apply(said(5, "first answer"))
        r.apply(delivery(6, turn: "t1", "acknowledged"))
        r.apply(said(7, "second answer"))
        r.prependOlder(EventPage(events: [
            RunEvent(seq: 1, type: .user, turnId: "t0", payload: .object(["text": .string("fix the export")])),
            steer(2, turn: "t1"),
            said(3, "an older answer"),
        ], hasMore: false))

        let order = r.state.items.compactMap { item -> String? in
            if case .user(let b) = item { return b.text }
            if case .assistant(let b) = item { return b.text }
            return nil
        }
        XCTAssertEqual(order, ["fix the export", "an older answer", "first answer", "then push it to main", "second answer"])
        XCTAssertEqual(r.state.items.compactMap(\.asUser).last?.delivery, "acknowledged")
        XCTAssertTrue(r.state.unreadSteers.isEmpty)
    }

    /// …and when both are in the page, the page draws it where it was read too.
    func testAnOlderPageDrawsASteerItSawReadWhereItWasRead() {
        var r = TranscriptReducer()
        r.apply(said(10, "the newest reply"))
        r.prependOlder(EventPage(events: [
            RunEvent(seq: 1, type: .user, turnId: "t0", payload: .object(["text": .string("fix the export")])),
            steer(2, turn: "t1"),
            said(3, "an older answer"),
            delivery(4, turn: "t1", "acknowledged"),
        ], hasMore: false))

        XCTAssertEqual(userTexts(r), ["fix the export", "then push it to main"])
        XCTAssertEqual(r.state.items.firstIndex { $0.asUser?.turnId == "t1" }, 2, "after the answer written before it was read")
    }

    func testTheTrayOutlivesASnapshot() throws {
        var r = running()
        r.apply(steer(2, turn: "t1"))
        let restored = try JSONDecoder().decode(TranscriptReducer.self, from: JSONEncoder().encode(r))
        XCTAssertEqual(restored.state.unreadSteers.map(\.turnId), ["t1"])
        // …and a snapshot from before the tray existed rehydrates with nothing in it.
        var older = try JSONSerialization.jsonObject(with: JSONEncoder().encode(r.state)) as! [String: Any]
        older.removeValue(forKey: "unreadSteers")
        let state = try JSONDecoder().decode(TranscriptState.self, from: JSONSerialization.data(withJSONObject: older))
        XCTAssertTrue(state.unreadSteers.isEmpty)
    }

    // MARK: - the rows

    private func queuedBubble(_ id: String, text: String, steer: Bool = false, shell: Bool = false,
                              ts: String? = nil, turnId: String? = nil) -> UserBubble {
        UserBubble(id: id, text: text, ts: ts, turnId: turnId ?? "turn-\(id)", pending: true, queued: true,
                   steer: steer, shell: shell)
    }

    func testEachRowSaysWhereItIsGoingHowItStandsAndOffersOnlyWhatItCanDo() {
        var state = TranscriptState()
        state.unreadSteers = [
            // Claude: in its queue, and its runner said it can drop it unread.
            UserBubble(id: "a", text: "then push it to main", ts: "2026-10-16T09:41:00Z", turnId: "ta",
                       pending: false, steer: true, delivery: "written", withdrawable: true),
            // Codex: has it, and cannot give it back.
            UserBubble(id: "b", text: "use the other endpoint", ts: "2026-10-16T09:42:00Z", turnId: "tb",
                       pending: false, steer: true, delivery: "written", withdrawable: false),
        ]
        state.queued = [
            queuedBubble("c", text: "and update the changelog", ts: "2026-10-16T09:43:00Z"),
            queuedBubble("d", text: "npm test", shell: true, ts: "2026-10-16T09:44:00Z"),
            // Filed as a steer, no runner has taken it yet.
            queuedBubble("e", text: "and tag the release", steer: true, ts: "2026-10-16T09:45:00Z"),
        ]

        let rows = PendingTray.rows(state: state, withdrawing: [], steering: [], steerOffered: true)
        XCTAssertEqual(rows.map(\.id), ["a", "b", "c", "d", "e"])
        XCTAssertEqual(rows.map(\.heading), [.currentTurn, .currentTurn, .nextTurn, .nextTurn, .currentTurn])
        XCTAssertEqual(rows.map(\.state), ["Waiting to be read", "Waiting to be read", "Queued for next turn",
                                           "Queued for next turn", "Sending…"])
        XCTAssertEqual(rows.map(\.offersWithdraw), [true, false, true, true, true])
        XCTAssertEqual(rows.map(\.offersSteer), [false, false, true, false, false])
        XCTAssertEqual(rows[3].text, "!npm test")

        // Steer is offered only while a turn runs on an engine that can take a message into one.
        XCTAssertFalse(PendingTray.rows(state: state, withdrawing: [], steering: [], steerOffered: false)
            .contains(where: \.offersSteer))
    }

    func testARowAPressIsOutForOffersNothingToPressTwice() {
        var state = TranscriptState()
        state.unreadSteers = [UserBubble(id: "a", text: "then push it to main", turnId: "ta", pending: false,
                                         steer: true, delivery: "written", withdrawable: true)]
        state.queued = [queuedBubble("c", text: "and update the changelog")]

        let rows = PendingTray.rows(state: state, withdrawing: ["ta"], steering: ["turn-c"], steerOffered: true)
        XCTAssertEqual(rows.map(\.state), ["Withdrawing…", "Sending…"])
        XCTAssertEqual(rows.map(\.heading), [.currentTurn, .currentTurn])
        XCTAssertEqual(rows.map(\.busy), [true, true])
        XCTAssertFalse(rows.contains { $0.offersWithdraw || $0.offersSteer })
    }

    func testAHandedBackSteerIsQueuedWithNothingToPress() {
        var state = TranscriptState()
        state.unreadSteers = [UserBubble(id: "a", text: "then push it to main", turnId: "ta", pending: false,
                                         steer: true, delivery: "requeued", withdrawable: true)]
        let row = PendingTray.rows(state: state, withdrawing: [], steering: [], steerOffered: true)[0]
        XCTAssertEqual(row.heading, .nextTurn)
        XCTAssertEqual(row.state, "Queued for next turn")
        XCTAssertFalse(row.offersWithdraw || row.offersSteer)
    }

    func testTheTrayHoldsOnlyTheReadersOwnWordsStillOnTheirWay() {
        XCTAssertTrue(PendingTray.holds(queuedBubble("a", text: "and update the changelog")))
        var orbit = queuedBubble("b", text: "a brief")
        orbit.authoredByOrbit = true
        XCTAssertFalse(PendingTray.holds(orbit))
        var failed = queuedBubble("c", text: "never made it", steer: true)
        failed.undelivered = true
        XCTAssertFalse(PendingTray.holds(failed), "a message that settled undelivered stays in the conversation")

        var state = TranscriptState()
        state.queued = [queuedBubble("a", text: "and update the changelog"), orbit]
        let rows = TranscriptRows.build(state: state, statusCards: [], canPageOlder: false, showWorkingIndicator: false)
        XCTAssertEqual(rows.compactMap { if case .queued(let b) = $0 { return b.id }; return nil }, ["b"],
                       "what Orbit queued keeps its card in the tail; the reader's message is the tray's")
    }

    func testARowOfAttachmentsAloneSaysWhatItCarries() {
        XCTAssertEqual(PendingTray.summary(images: 1, files: 0), "1 image")
        XCTAssertEqual(PendingTray.summary(images: 2, files: 1), "2 images, 1 file")
        let bubble = UserBubble(id: "a", text: "", attachments: [TurnAttachment(id: "i1", mime: "image/png")],
                                turnId: "ta", pending: true, queued: true)
        XCTAssertEqual(PendingTray.text(of: bubble), "1 image")
    }

    /// Settings › Translation: a row says what the reader wrote, as their bubble does, not the
    /// English the engine is given (web parity: `queuedRow`'s `translation?.original`).
    func testATranslatedRowSaysWhatTheReaderWrote() {
        let translation: JSONValue = .object(["state": .string("DONE"), "from": .string("zh-Hans"),
                                              "original": .string("lfs 属于另一个仓库")])
        var r = running()
        r.apply(steer(2, turn: "t1", text: "lfs belongs to another repository", extra: ["translation": translation]))
        var queued = queuedBubble("q", text: "lfs belongs to another repository")
        queued.translation = TurnTranslation.parse(translation)
        var state = r.state
        state.queued = [queued]

        let rows = PendingTray.rows(state: state, withdrawing: [], steering: [], steerOffered: true)
        XCTAssertEqual(rows.map(\.text), ["lfs 属于另一个仓库", "lfs 属于另一个仓库"])
    }

    /// Withdraw hands back the words the reader wrote, as the row shows them, not the English the
    /// engine was given; and still nothing for a turn nobody typed (`restorableText`).
    func testWithdrawHandsBackWhatTheReaderWrote() {
        var translated = queuedBubble("q", text: "lfs belongs to another repository")
        translated.translation = TurnTranslation(state: .done, from: .zhHans, original: "lfs 属于另一个仓库")
        XCTAssertEqual(ComposerLogic.withdrawnText(of: translated), "lfs 属于另一个仓库")
        XCTAssertEqual(ComposerLogic.withdrawnText(of: queuedBubble("p", text: " and update the changelog ")),
                       "and update the changelog")
        var orbit = translated
        orbit.authoredByOrbit = true
        XCTAssertNil(ComposerLogic.withdrawnText(of: orbit))
    }

    // MARK: - sent the other way

    func testQueueingForTheNextTurnSaysSoAndASendOtherwiseLeavesItToTheServer() throws {
        let queued = ComposerLogic.makeTurn(clientTurnId: "c1", text: "then push", shell: false, attachmentIds: [],
                                            queueForNextTurn: true)
        XCTAssertEqual(queued.intent, "NEXT_TURN")
        let plain = ComposerLogic.makeTurn(clientTurnId: "c2", text: "then push", shell: false, attachmentIds: [])
        XCTAssertNil(plain.intent)
        let body = try JSONSerialization.jsonObject(with: JSONEncoder().encode(plain)) as! [String: Any]
        XCTAssertNil(body["intent"], "no intent goes out unless asked for")
    }

    func testOnlyTheRuntimesThatTakeAMessageMidTurnOfferSteer() {
        XCTAssertTrue(SteerDelivery.runtimeTakesMidTurnSteer("claude"))
        XCTAssertTrue(SteerDelivery.runtimeTakesMidTurnSteer("codex"))
        XCTAssertTrue(SteerDelivery.runtimeTakesMidTurnSteer("antigravity"))
        XCTAssertTrue(SteerDelivery.runtimeTakesMidTurnSteer("kimi"))
        XCTAssertTrue(SteerDelivery.runtimeTakesMidTurnSteer("dsh"))
        XCTAssertTrue(SteerDelivery.runtimeTakesMidTurnSteer("pi"))
        for runtime in ["opencode", "cursor", "grok"] {
            XCTAssertFalse(SteerDelivery.runtimeTakesMidTurnSteer(runtime), runtime)
        }
    }

    // MARK: - an owner request's ending waits on its card

    /// Byte for byte what `ownerRequestResolutionTurn` writes on the server, naming the request by its UUID.
    private let endedRequestUUID = "01a23c05-4fde-748c-b0bd-17daf864eccb"
    private var ended: String {
        ["Orbit owner request \(endedRequestUUID) (MANUAL_STEP) ended DONE: the owner did what was asked.", "",
         "This turn was queued by Orbit when the request ended, not typed by a person. The request is final and will not wake this session again.",
         "", "```json", "{}", "```"].joined(separator: "\n")
    }

    /// Nobody typed it: the request's card says where it stands, not the tray or the tail, and Withdraw
    /// hands none of it back (docs/mocks/owner-request-ended-turn, A; web `returnsToComposer`).
    func testAnOwnerRequestsEndingWaitsOnItsCardNotInTheTrayOrTheTail() {
        var state = TranscriptState()
        state.queued = [queuedBubble("c", text: "and update the changelog"), queuedBubble("r", text: ended)]
        XCTAssertEqual(PendingTray.rows(state: state, withdrawing: [], steering: [], steerOffered: true).map(\.id), ["c"])
        let rows = TranscriptRows.build(state: state, statusCards: [], canPageOlder: false, showWorkingIndicator: false)
        XCTAssertFalse(rows.contains { if case .queued(let b) = $0 { return b.id == "r" }; return false })
        XCTAssertNil(ComposerLogic.restorableText(of: queuedBubble("r", text: ended)))
        // Sent into the running turn by Send now, its echo is no steer of the reader's either.
        XCTAssertFalse(SteerDelivery.isReadersOwn(UserBubble(id: "r", text: ended, turnId: "turn-r", pending: false, steer: true)))
    }

    func testAnOwnerRequestsCardSaysWhereItsEndingStands() {
        let card = PublicID.toPublic(endedRequestUUID)
        var state = TranscriptState()
        state.queued = [queuedBubble("r", text: ended)]
        XCTAssertEqual(OwnerRequests.resolutionTurns(state: state, steering: [], steerOffered: true)[card],
                       .queued(turnId: "turn-r", sending: false, offersSendNow: true))
        XCTAssertEqual(OwnerRequests.resolutionTurns(state: state, steering: [], steerOffered: false)[card],
                       .queued(turnId: "turn-r", sending: false, offersSendNow: false), "nothing running takes it now")
        XCTAssertEqual(OwnerRequests.resolutionTurns(state: state, steering: ["turn-r"], steerOffered: true)[card],
                       .queued(turnId: "turn-r", sending: true, offersSendNow: false))
        state.queued = [queuedBubble("r", text: ended, steer: true)]
        XCTAssertEqual(OwnerRequests.resolutionTurns(state: state, steering: [], steerOffered: true)[card], .steered)
        state.queued = []
        state.items = [.user(UserBubble(id: "r", text: ended, ts: "2026-10-16T09:43:00Z", turnId: "turn-r", pending: false))]
        XCTAssertEqual(OwnerRequests.resolutionTurns(state: state, steering: [], steerOffered: true)[card],
                       .read(at: "2026-10-16T09:43:00Z"))
        XCTAssertEqual(ResolutionProgress.queued(turnId: nil, sending: false, offersSendNow: false).line { _ in nil },
                       "Agent reads it next turn")
        XCTAssertEqual(ResolutionProgress.read(at: nil).line { _ in nil }, "Agent has it")
        XCTAssertEqual(ResolutionProgress.read(at: "x").line { _ in "9:43 AM" }, "Agent has it · 9:43 AM")
    }
}

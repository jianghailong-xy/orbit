import Foundation
import XCTest
@testable import OrbitKit

/// Pre-echo undelivered user bubbles (from `GET /sessions/:id/retry-message`), placement above
/// opening and follow-up failure cards, retry deduplication, and OrbitApp wiring invariants.
final class UndeliveredRetryTests: XCTestCase {
    private func repoSource(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw NSError(domain: "UndeliveredRetryTests", code: 1,
                      userInfo: [NSLocalizedDescriptionKey: "\(relative) not found"])
    }

    private func section(_ text: String, from start: String, to end: String) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "missing \(start)")
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "missing \(end) after \(start)")
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    private let png = TurnAttachment(id: "att-1", mime: "image/png", name: "mockup.png")

    func testRetryMessageDecodesDisplayPromptAndTurnIdWithLegacyFallback() throws {
        let full = """
        {"text":"translated text","displayPrompt":"original words","turnId":"turn-1",
         "attachments":[{"id":"att-1","mime":"image/png","name":"mockup.png"}]}
        """
        let decoded = try JSONDecoder().decode(RetryMessage.self, from: Data(full.utf8))
        XCTAssertEqual(decoded.text, "translated text")
        XCTAssertEqual(decoded.displayPrompt, "original words")
        XCTAssertEqual(decoded.effectiveDisplayPrompt, "original words")
        XCTAssertEqual(decoded.turnId, "turn-1")
        XCTAssertEqual(decoded.attachments, [png])

        let legacy = try JSONDecoder().decode(RetryMessage.self, from: Data(#"{"text":"fallback"}"#.utf8))
        XCTAssertNil(legacy.displayPrompt)
        XCTAssertNil(legacy.turnId)
        XCTAssertEqual(legacy.effectiveDisplayPrompt, "fallback")
    }

    func testOpeningFailureRendersUndeliveredBubbleWithDisplayPromptAndAttachments() throws {
        let state = TranscriptState()
        let retry = RetryMessage(text: "translated", attachments: [png],
                                 displayPrompt: "Fix the header", turnId: "t-open")
        let bubble = try XCTUnwrap(UndeliveredRetry.bubble(
            status: .failed, sourceState: nil, numTurns: 0, state: state, retryMessage: retry))
        XCTAssertEqual(bubble.id, UndeliveredRetry.bubbleID)
        XCTAssertEqual(bubble.text, "Fix the header")
        XCTAssertEqual(bubble.attachments, [png])
        XCTAssertEqual(bubble.turnId, "t-open")
        XCTAssertTrue(bubble.undelivered)
        XCTAssertEqual(bubble.delivery, "failed")
        XCTAssertFalse(bubble.pending)
        XCTAssertTrue(SteerDelivery.offersPutBack(bubble))

        // Attachment-only opening turn also renders and offers Put back in the composer.
        let imageOnly = try XCTUnwrap(UndeliveredRetry.bubble(
            status: .failed, sourceState: "REFUSED", numTurns: 0, state: state,
            retryMessage: RetryMessage(text: "", attachments: [png], turnId: "t-img")))
        XCTAssertEqual(imageOnly.text, "")
        XCTAssertEqual(imageOnly.attachments, [png])
        XCTAssertTrue(SteerDelivery.offersPutBack(imageOnly))

        // Refused source renders even if run status still says pending.
        XCTAssertNotNil(UndeliveredRetry.bubble(
            status: .pending, sourceState: SessionRunStart.refusedState, numTurns: 0,
            state: state, retryMessage: retry))
    }

    func testTurnOneAutoRetryAndRepairCardsPlaceUndeliveredBubbleAboveCard() throws {
        var state = TranscriptState()
        state.items = [
            .autoRetry(AutoRetryNotice(id: "ar-1", message: "API Error: 529", variant: .apiError, seq: 1)),
        ]
        let retry = RetryMessage(text: "opening prompt", attachments: [png], turnId: "t1")
        let bubble = try XCTUnwrap(UndeliveredRetry.bubble(
            status: .failed, sourceState: nil, numTurns: 0, state: state, retryMessage: retry))
        let rows = TranscriptRows.build(state: state, statusCards: [], canPageOlder: false,
                                        showWorkingIndicator: false, undeliveredRetry: bubble)
        let ids = rows.map(\.id)
        let bubblePos = try XCTUnwrap(ids.firstIndex(of: UndeliveredRetry.bubbleID))
        let cardPos = try XCTUnwrap(ids.firstIndex(of: "ar-1"))
        XCTAssertLessThan(bubblePos, cardPos)

        // Same placement above a turn-1 error/repair card.
        var repairState = TranscriptState()
        repairState.items = [.error(id: "err-1", message: "DSH_NOT_INSTALLED: missing")]
        let repairBubble = try XCTUnwrap(UndeliveredRetry.bubble(
            status: .failed, sourceState: nil, numTurns: 0, state: repairState, retryMessage: retry))
        let repairRows = TranscriptRows.build(state: repairState, statusCards: [], canPageOlder: false,
                                              showWorkingIndicator: false, undeliveredRetry: repairBubble)
        let repairIDs = repairRows.map(\.id)
        XCTAssertLessThan(try XCTUnwrap(repairIDs.firstIndex(of: UndeliveredRetry.bubbleID)),
                          try XCTUnwrap(repairIDs.firstIndex(of: "err-1")))
    }

    func testPreInboxFollowUpPlacesAfterPriorTurnAndBeforeTrailingFailureCard() throws {
        var reducer = TranscriptReducer()
        reducer.apply(RunEvent(seq: 1, type: .user, turnId: "t1",
                               payload: .object(["text": .string("part 1")])))
        reducer.apply(RunEvent(seq: 2, type: .assistant, turnId: "t1",
                               payload: .object(["text": .string("done 1")])))
        reducer.apply(RunEvent(seq: 3, type: .turnEnd, turnId: "t1",
                               payload: .object(["subtype": .string("success")])))
        reducer.apply(RunEvent(seq: 4, type: .error,
                               payload: .object(["message": .string("Failed to authenticate: expired")])))
        XCTAssertTrue(reducer.state.latestUserTurnEnded)

        let followup = RetryMessage(text: "part 2", attachments: [png], displayPrompt: "part 2", turnId: "t2")
        let bubble = try XCTUnwrap(UndeliveredRetry.bubble(
            status: .failed, sourceState: nil, numTurns: 1, state: reducer.state, retryMessage: followup))
        let rows = TranscriptRows.build(state: reducer.state, statusCards: [], canPageOlder: false,
                                        showWorkingIndicator: false, undeliveredRetry: bubble)
        let ids = rows.map(\.id)
        let u1 = try XCTUnwrap(ids.firstIndex(where: { rowID in
            if case .item(.user(let b)) = rows[ids.firstIndex(of: rowID)!] { return b.turnId == "t1" }
            return false
        }))
        let u2 = try XCTUnwrap(ids.firstIndex(of: UndeliveredRetry.bubbleID))
        let err = try XCTUnwrap(ids.firstIndex(where: { rowID in
            if case .item(.authError) = rows[ids.firstIndex(of: rowID)!] { return true }
            return false
        }))
        XCTAssertLessThan(u1, u2)
        XCTAssertLessThan(u2, err)
    }

    /// Web's "stands after a crashed turn that never wrote its end, when the next message was lost".
    func testAMessageLostAfterACrashedTurnStandsAfterItAndIsTheOneRetried() throws {
        var reducer = TranscriptReducer()
        reducer.apply(RunEvent(seq: 1, type: .user, turnId: "t1", payload: .object(["text": .string("part 1")])))
        reducer.apply(RunEvent(seq: 2, type: .assistant, turnId: "t1", payload: .object(["text": .string("halfway")])))
        XCTAssertFalse(UndeliveredRetry.failureIsOfNewestEcho(in: reducer.state, error: "runner offline"))
        let lost = RetryMessage(text: "part 2", turnId: "t2")
        XCTAssertTrue(UndeliveredRetry.followsCrashedTurn(in: reducer.state, turnId: "t2"))
        XCTAssertFalse(UndeliveredRetry.followsCrashedTurn(in: reducer.state, turnId: "t1"))
        let bubble = try XCTUnwrap(UndeliveredRetry.bubble(
            status: .failed, sourceState: nil, numTurns: 1, state: reducer.state, retryMessage: lost))
        let ids = TranscriptRows.build(state: reducer.state, statusCards: [], canPageOlder: false,
                                       showWorkingIndicator: false, undeliveredRetry: bubble).map(\.id)
        let halfway = try XCTUnwrap(ids.firstIndex { $0 != UndeliveredRetry.bubbleID && $0 == reducer.state.items.last?.id })
        XCTAssertLessThan(halfway, try XCTUnwrap(ids.firstIndex(of: UndeliveredRetry.bubbleID)))

        // The echoed turn's own failure is explained by the window, and marks nothing.
        reducer.apply(RunEvent(seq: 3, type: .error, turnId: "t1", payload: .object(["message": .string("boom")])))
        XCTAssertTrue(UndeliveredRetry.failureIsOfNewestEcho(in: reducer.state, error: "boom"))
        XCTAssertNil(UndeliveredRetry.bubble(
            status: .failed, sourceState: nil, numTurns: 1, state: reducer.state,
            retryMessage: RetryMessage(text: "part 1", turnId: "t1")))

        let console = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift")
        XCTAssertTrue(console.contains("&& !serverRetryIsLostMessage"),
                      "a retry would re-send the crashed turn's message instead of the lost one")
        XCTAssertTrue(console.contains("guard serverRetryEchoKey == newestEchoKey else { return nil }"))
    }

    func testDeduplicationGuardsDismissalAndNonUserExclusions() {
        let retry = RetryMessage(text: "hello", attachments: [png], turnId: "t-open")
        let empty = TranscriptState()

        // Retry in flight / sending / accepted / pending user / queued user / leaving failed.
        XCTAssertNil(UndeliveredRetry.bubble(
            status: .failed, sourceState: nil, numTurns: 0, state: empty, retryMessage: retry, sending: true))
        XCTAssertNil(UndeliveredRetry.bubble(
            status: .failed, sourceState: nil, numTurns: 0, state: empty, retryMessage: retry, retryInFlight: true))
        XCTAssertNil(UndeliveredRetry.bubble(
            status: .running, sourceState: nil, numTurns: 0, state: empty, retryMessage: retry))

        var accepted = empty
        accepted.accepted = [UserBubble(id: "a1", text: "newer", turnId: "t-newer", pending: true)]
        XCTAssertNil(UndeliveredRetry.bubble(
            status: .failed, sourceState: nil, numTurns: 0, state: accepted, retryMessage: retry))

        var echoed = empty
        echoed.items = [.user(UserBubble(id: "u1", text: "hello", turnId: "t-open", pending: false))]
        XCTAssertNil(UndeliveredRetry.bubble(
            status: .failed, sourceState: nil, numTurns: 0, state: echoed, retryMessage: retry))

        var pendingUser = empty
        pendingUser.items = [.user(UserBubble(id: "u-pend", text: "hello", pending: true))]
        XCTAssertNil(UndeliveredRetry.bubble(
            status: .failed, sourceState: nil, numTurns: 0, state: pendingUser, retryMessage: retry))

        var queuedUser = empty
        queuedUser.queued = [UserBubble(id: "q1", text: "hello", turnId: "t2", pending: true, queued: true)]
        XCTAssertNil(UndeliveredRetry.bubble(
            status: .failed, sourceState: nil, numTurns: 0, state: queuedUser, retryMessage: retry))

        // Buried turn guard: older page exists and numTurns == 1 with no turn_end.
        var buried = empty
        buried.hasMoreOlder = true
        XCTAssertNil(UndeliveredRetry.bubble(
            status: .failed, sourceState: nil, numTurns: 1, state: buried, retryMessage: retry))

        // Dismissal hides only the exact failed turn.
        let key = UndeliveredRetry.dismissalKey(turnId: "t-open", displayPrompt: "hello", attachments: [png])
        XCTAssertNil(UndeliveredRetry.bubble(
            status: .failed, sourceState: nil, numTurns: 0, state: empty, retryMessage: retry, dismissedKey: key))
        let nextTurn = RetryMessage(text: "hello", attachments: [png], turnId: "t-next")
        XCTAssertNotNil(UndeliveredRetry.bubble(
            status: .failed, sourceState: nil, numTurns: 0, state: empty, retryMessage: nextTurn, dismissedKey: key))

        // nothingToResend, Orbit wakes, and handoff prompts are never rendered as user bubbles.
        XCTAssertNil(UndeliveredRetry.bubble(
            status: .failed, sourceState: nil, numTurns: 0, state: empty,
            retryMessage: RetryMessage(text: "", nothingToResend: true)))
        let jobWake = """
            <background-job-wake>
              A background job you started with bg_run has news you were waiting for; the control plane opened this turn for it:
                bgj_13c53745a88a｜job｜bash scripts/run-pg-spec.sh｜pg matrix
                  ended｜failed｜exit code 124
                  output /root/.orbit/runs/4f50733a/bgj_13c53745a88a.output｜this covers bytes 0–512
                  (no output)
              The control plane recorded this for you; the user did not say it.
            </background-job-wake>
            """
        XCTAssertNil(UndeliveredRetry.bubble(
            status: .failed, sourceState: nil, numTurns: 0, state: empty,
            retryMessage: RetryMessage(text: jobWake)))
        XCTAssertNil(UndeliveredRetry.bubble(
            status: .failed, sourceState: nil, numTurns: 0, state: empty,
            retryMessage: RetryMessage(text: "From Orbit · handoff note\n\nThe owner is handing this project over.")))
    }

    /// The server lists a failed turn no runner echoed as `accepted` too: its head gives way to the bubble.
    func testAFailedTurnListedAsAcceptedIsDrawnOnceAsUndelivered() throws {
        func listing(_ rows: String) throws -> TranscriptState {
            var reducer = TranscriptReducer()
            reducer.reconcileQueuedTurns(try JSONDecoder().decode([QueuedTurnInfo].self, from: Data(rows.utf8)),
                                         knownBefore: [])
            return reducer.state
        }
        let turnBacked = #"{"turnId":"t-open","kind":"message","placement":"accepted","content":"hello"}"#
        let opening = #"{"turnId":"t-synthetic","kind":"message","placement":"accepted","opening":true,"content":"hello"}"#
        let newer = #"{"turnId":"t-newer","kind":"message","placement":"accepted","content":"newer"}"#

        for (row, turnId) in [(turnBacked, "t-open"), (opening, nil)] as [(String, String?)] {
            let retry = RetryMessage(text: "hello", turnId: turnId)
            let state = try listing("[\(row)]")
            let head = try XCTUnwrap(UndeliveredRetry.failedPlaceholder(in: state, retryMessage: retry))
            let bubble = try XCTUnwrap(UndeliveredRetry.bubble(
                status: .failed, sourceState: nil, numTurns: 0, state: state, retryMessage: retry))
            XCTAssertTrue(SteerDelivery.offersPutBack(bubble))
            let users = TranscriptRows.build(state: state, statusCards: [], canPageOlder: false,
                                             showWorkingIndicator: false, undeliveredRetry: bubble,
                                             replacedAcceptedID: head.id).compactMap { row -> UserBubble? in
                if case .item(.user(let b)) = row { return b }
                return nil
            }
            XCTAssertEqual(users, [bubble], "one bubble, the undelivered one")

            // Another accepted turn supersedes the failure, alone or beside the failed one.
            for rows in ["[\(newer)]", "[\(row),\(newer)]"] {
                let state = try listing(rows)
                XCTAssertNil(UndeliveredRetry.failedPlaceholder(in: state, retryMessage: retry))
                XCTAssertNil(UndeliveredRetry.bubble(
                    status: .failed, sourceState: nil, numTurns: 0, state: state, retryMessage: retry))
            }
        }

        // An accepted turn that is not the opening never stands for an answer that names no turn.
        XCTAssertNil(UndeliveredRetry.failedPlaceholder(in: try listing("[\(turnBacked)]"),
                                                        retryMessage: RetryMessage(text: "hello")))
        let consoleView = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        XCTAssertEqual(consoleView.components(separatedBy: "replacedAcceptedID: console.undeliveredPlaceholderID").count, 3,
                       "the rows and their memo key both follow the replaced head")
    }

    func testOrbitAppLiveErrorDeadZonesAndPutBackWiring() throws {
        let console = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift")
        let refresh = try section(console, from: "func refreshPermissionMode() async {",
                                  to: "func adoptServerSnapshot(_ session: Session?) {")
        XCTAssertTrue(refresh.contains("adoptServerSnapshot(session)"))
        XCTAssertFalse(refresh.contains("adoptPermissionMode(session)"))

        XCTAssertTrue(console.contains("SessionRunStart.statusFailureReason(from: ev)"))
        XCTAssertTrue(console.contains("if let turns = session.numTurns, sessionNumTurns != turns { sessionNumTurns = turns }"))
        XCTAssertTrue(console.contains("guard executesAntigravity, SessionRunStart.machineReasonStands(status: sessionStatus) else { return nil }"))
        XCTAssertTrue(console.contains("guard executesDsh, SessionRunStart.machineReasonStands(status: sessionStatus) else { return nil }"))
        XCTAssertTrue(console.contains("if sessionStatus == .failed && state.hasOpenFailureCard { return nil }"))
        XCTAssertTrue(console.contains("restoreAttachments(of: bubble)"))
        XCTAssertTrue(console.contains("if bubble.id == UndeliveredRetry.bubbleID {"))

        let card = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/SessionRunStartCard.swift")
        XCTAssertTrue(card.contains("case .retryClone:"))
        XCTAssertTrue(card.contains("case .openProviders:"))
        XCTAssertTrue(card.contains("MachineSetupCopy.CLONE_RETRY_FAILED"))

        let signIn = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/RunnerSignInView.swift")
        XCTAssertTrue(signIn.contains(".task(id: console.sessionStatus) { if console.sessionStatus == .failed { await console.refreshRetryText() } }"))

        let consoleView = try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/ConsoleView.swift")
        XCTAssertTrue(consoleView.contains("undeliveredRetry: console.undeliveredRetryBubble"))
        XCTAssertTrue(consoleView.contains("hasUndeliveredRetry: console.undeliveredRetryBubble != nil"))
    }
}

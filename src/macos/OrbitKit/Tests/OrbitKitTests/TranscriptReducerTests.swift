import XCTest
@testable import OrbitKit

/// The Phase-0 gate: a recorded session transcript folded by the reducer must produce exactly
/// the expected bubbles / approvals / background state — with seq dedup and optimistic
/// reconciliation. This is the test that de-risks the whole native-console bet.
final class TranscriptReducerTests: XCTestCase {


    func testLegacySecretPatchNoticesFoldOnlyConsecutiveTemporaryNotices() {
        var r = TranscriptReducer()
        let pending = "Orbit is still checking this runner's checkouts for a secret the owner removed, so it left this diff out of what it reports for now. Nothing in the file is known to hold a secret; its diff shows again with the session's next report."
        let unreadable = "Orbit could not read its record of files that held a secret's value on this runner, so it left this diff out of what it reports. Nothing in the file is known to hold a secret."
        func event(_ seq: Int, _ notice: String, subtype: String = "secret_patch_withheld", turn: String = "one") -> RunEvent {
            RunEvent(seq: seq, type: .system, turnId: turn, payload: .object([
                "subtype": .string(subtype), "path": .string("file"), "notice": .string(notice)
            ]))
        }
        r.apply(event(1, "file: \(pending)"))
        r.apply(event(2, "file: \(unreadable)"))
        r.apply(event(3, "file holds the value of a secret"))
        r.apply(event(4, "Unknown notice"))
        r.apply(event(5, "Record summary", subtype: "secret_patches_withheld"))
        r.apply(event(6, "file: \(pending)"))
        r.apply(event(7, "file: \(pending)", turn: "two"))
        let messages = r.state.items.compactMap { item -> String? in
            if case .notice(_, let message, _, _) = item { return message }
            return nil
        }
        XCTAssertEqual(messages, [
            "Orbit held back the diffs of 2 files while it checked this runner for a removed secret. No secret was found in them.",
            "file holds the value of a secret", "Unknown notice", "Record summary",
            "Orbit held back the diff of 1 file while it checked this runner for a removed secret. No secret was found in it.",
            "Orbit held back the diff of 1 file while it checked this runner for a removed secret. No secret was found in it."
        ])
    }

    /// A representative turn: user → streamed assistant text → tool call+result → more text →
    /// a resolved approval → a background process → a DUPLICATE durable event → turn end.
    private func recordedSession() -> [RunEvent] {
        [
            RunEvent(seq: 1, type: .system, payload: .object(["text": .string("session started")])),
            RunEvent(seq: 2, type: .user, payload: .object(["text": .string("List the files"),
                                                            "clientTurnId": .string("c1")])),
            RunEvent(seq: 0, type: .textDelta, payload: .object(["delta": .string("I'll ")])),
            RunEvent(seq: 0, type: .textDelta, payload: .object(["delta": .string("list them.")])),
            RunEvent(seq: 3, type: .assistant, payload: .object(["text": .string("I'll list them.")])),
            RunEvent(seq: 4, type: .toolUse, payload: .object(["toolUseId": .string("t1"),
                                                               "name": .string("Bash"),
                                                               "input": .object(["command": .string("ls")])])),
            RunEvent(seq: 5, type: .toolResult, payload: .object(["toolUseId": .string("t1"),
                                                                  "content": .string("a.txt\nb.txt")])),
            RunEvent(seq: 0, type: .textDelta, payload: .object(["delta": .string("Done.")])),
            RunEvent(seq: 6, type: .assistant, payload: .object(["text": .string("Done.")])),
            RunEvent(seq: 0, type: .approvalRequest, payload: .object(["id": .string("ap1"),
                                                                       "toolName": .string("Bash"),
                                                                       "input": .object(["command": .string("rm x")])])),
            RunEvent(seq: 0, type: .approvalResolved, payload: .object(["id": .string("ap1")])),
            // Background Bash launch (run_in_background): the command lives HERE, on the tool_use —
            // the background_* events below never carry it (the real runner contract).
            RunEvent(seq: 7, type: .toolUse, payload: .object(["toolUseId": .string("bgt1"),
                                                               "name": .string("Bash"),
                                                               "input": .object(["command": .string("npm test"),
                                                                                 "run_in_background": .bool(true)])])),
            // Runner keys these by shellId + toolUseId and streams the live tail under `content`.
            RunEvent(seq: 8, type: .backgroundTask, payload: .object(["shellId": .string("bg1"),
                                                                      "toolUseId": .string("bgt1"),
                                                                      "status": .string("running")])),
            RunEvent(seq: 0, type: .backgroundOutput, payload: .object(["shellId": .string("bg1"),
                                                                        "toolUseId": .string("bgt1"),
                                                                        "content": .string("PASS")])),
            RunEvent(seq: 9, type: .backgroundTask, payload: .object(["shellId": .string("bg1"),
                                                                      "toolUseId": .string("bgt1"),
                                                                      "status": .string("completed")])),
            // Duplicate of seq 3 (e.g. an over-eager reconnect replay): must be deduped.
            RunEvent(seq: 3, type: .assistant, payload: .object(["text": .string("I'll list them.")])),
            RunEvent(seq: 10, type: .turnEnd, payload: .object(["status": .string("AWAITING_INPUT")])),
        ]
    }

    func testFoldsRecordedSession() {
        var r = TranscriptReducer()
        for ev in recordedSession() { r.apply(ev) }
        let s = r.state

        // 5 transcript items: user, assistant, tool (ls), assistant, tool (background npm test).
        // (system is lifecycle, not an item.)
        XCTAssertEqual(s.items.count, 5, "expected user + assistant + tool + assistant + background tool")

        XCTAssertEqual(s.items[0].asUser?.text, "List the files")
        XCTAssertEqual(s.items[0].asUser?.pending, false)

        // Streaming deltas folded into the bubble, then replaced by the durable full text.
        XCTAssertEqual(s.items[1].asAssistant?.displayText, "I'll list them.")
        XCTAssertEqual(s.items[1].asAssistant?.isFinalized, true)

        let tool = s.items[2].asTool
        XCTAssertEqual(tool?.id, "t1")
        XCTAssertEqual(tool?.name, "Bash")
        XCTAssertEqual(tool?.result, "a.txt\nb.txt")
        XCTAssertEqual(tool?.status, .ok)

        XCTAssertEqual(s.items[3].asAssistant?.displayText, "Done.")

        // Approval requested then resolved → nothing pending.
        XCTAssertTrue(s.pendingApprovals.isEmpty)

        // One background process, completed, with its output tail captured.
        XCTAssertEqual(s.background.count, 1)
        XCTAssertEqual(s.background.first?.status, "completed")
        XCTAssertEqual(s.background.first?.outputTail, "PASS")
        XCTAssertEqual(s.background.first?.command, "npm test",
                       "command is correlated from the launching Bash tool_use, not the background event")

        XCTAssertEqual(s.status, .awaitingInput)
        // maxSeq tracks the durable high-water (turn_end seq 10) — the reconnect cursor.
        XCTAssertEqual(s.maxSeq, 10)
    }

    /// A foreground `!` shell publishes whole, capped output snapshots while it runs. Native keeps
    /// those on the matching card (without advancing the durable cursor), replaces rather than
    /// appends each snapshot, then lets the durable result replace the preview and settle it.
    func testForegroundShellLiveOutputIsReplacedByFinalResult() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 4, type: .toolUse, payload: .object([
            "toolUseId": .string("shell-abc"), "name": .string("Bash"),
            "input": .object(["command": .string("npm run test:outcome-reconciliation")])
        ])))

        r.apply(RunEvent(seq: 0, type: .toolOutput, payload: .object([
            "toolUseId": .string("shell-abc"), "content": .string("first snapshot"),
            "snapshotSeq": .int(900)
        ])))
        XCTAssertEqual(r.state.items.last?.asTool?.result, "first snapshot")
        XCTAssertEqual(r.state.items.last?.asTool?.status, .running)
        XCTAssertEqual(r.state.maxSeq, 4, "live output must not advance the replay cursor")

        // The whole-snapshot contract includes an explicit empty snapshot, which clears an older
        // preview instead of being ignored.
        r.apply(RunEvent(seq: 0, type: .toolOutput, payload: .object([
            "toolUseId": .string("shell-abc"), "content": .string(""),
            "snapshotSeq": .int(901)
        ])))
        XCTAssertEqual(r.state.items.last?.asTool?.result, "")
        XCTAssertEqual(r.state.maxSeq, 4)

        r.apply(RunEvent(seq: 0, type: .toolOutput, payload: .object([
            "toolUseId": .string("shell-abc"), "content": .string("whole newer snapshot"),
            "snapshotSeq": .int(902)
        ])))
        XCTAssertEqual(r.state.items.last?.asTool?.result, "whole newer snapshot")

        r.apply(RunEvent(seq: 5, type: .toolResult, payload: .object([
            "toolUseId": .string("shell-abc"), "content": .string("final complete output")
        ])))
        XCTAssertEqual(r.state.items.last?.asTool?.result, "final complete output")
        XCTAssertEqual(r.state.items.last?.asTool?.status, .ok)
        XCTAssertEqual(r.state.items.last?.asTool?.resultSeq, 5)

        // A delayed live broadcast cannot regress a settled card back to stale preview output.
        r.apply(RunEvent(seq: 0, type: .toolOutput, payload: .object([
            "toolUseId": .string("shell-abc"), "content": .string("late stale snapshot"),
            "snapshotSeq": .int(903)
        ])))
        XCTAssertEqual(r.state.items.last?.asTool?.result, "final complete output")
    }

    /// `tool_output` belongs only to foreground user shells. Background Bash output retains its
    /// existing `background_output` route and an unrelated id cannot overwrite the active shell.
    func testForegroundShellLiveOutputDoesNotAffectBackgroundBashOrAnotherCard() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .toolUse, payload: .object([
            "toolUseId": .string("shell-background"), "name": .string("Bash"),
            "input": .object(["command": .string("npm test"), "run_in_background": .bool(true)])
        ])))
        r.apply(RunEvent(seq: 2, type: .toolUse, payload: .object([
            "toolUseId": .string("shell-right"), "name": .string("Bash"),
            "input": .object(["command": .string("swift test")])
        ])))

        r.apply(RunEvent(seq: 0, type: .toolOutput, payload: .object([
            "toolUseId": .string("shell-background"), "content": .string("must stay in tray path"),
            "snapshotSeq": .int(10)
        ])))
        r.apply(RunEvent(seq: 0, type: .toolOutput, payload: .object([
            "toolUseId": .string("shell-wrong"), "content": .string("wrong card"),
            "snapshotSeq": .int(11)
        ])))
        XCTAssertNil(r.state.items[0].asTool?.result)
        XCTAssertNil(r.state.items[1].asTool?.result)

        r.apply(RunEvent(seq: 0, type: .toolOutput, payload: .object([
            "toolUseId": .string("shell-right"), "content": .string("right card"),
            "snapshotSeq": .int(12)
        ])))
        XCTAssertNil(r.state.items[0].asTool?.result)
        XCTAssertEqual(r.state.items[1].asTool?.result, "right card")
        XCTAssertTrue(r.state.background.isEmpty,
                      "tool_output must not manufacture or update a background tray row")
    }

    func testForegroundShellLiveOutputRejectsReorderedSnapshots() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 4, type: .toolUse, payload: .object([
            "toolUseId": .string("shell-order"), "name": .string("Bash"),
            "input": .object(["command": .string("swift test")])
        ])))
        r.apply(RunEvent(seq: 0, type: .toolOutput, payload: .object([
            "toolUseId": .string("shell-order"), "content": .string("newest"),
            "snapshotSeq": .int(12)
        ])))
        r.apply(RunEvent(seq: 0, type: .toolOutput, payload: .object([
            "toolUseId": .string("shell-order"), "content": .string("older"),
            "snapshotSeq": .int(11)
        ])))
        r.apply(RunEvent(seq: 0, type: .toolOutput, payload: .object([
            "toolUseId": .string("shell-order"), "content": .string("conflicting duplicate"),
            "snapshotSeq": .int(12)
        ])))

        XCTAssertEqual(r.state.items.last?.asTool?.result, "newest",
                       "an equal/older cross-replica notification must not roll the card back")
        XCTAssertEqual(r.state.maxSeq, 4, "snapshotSeq is not the durable replay cursor")
    }

    func testForegroundShellLiveOutputWaitsForToolUseAndRejectsBackgroundOnceKnown() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 0, type: .toolOutput, payload: .object([
            "toolUseId": .string("shell-early"), "content": .string("arrived first"),
            "snapshotSeq": .int(20)
        ])))
        XCTAssertTrue(r.state.items.isEmpty, "an early snapshot waits off-transcript")

        r.apply(RunEvent(seq: 7, type: .toolUse, payload: .object([
            "toolUseId": .string("shell-early"), "name": .string("Bash"),
            "input": .object(["command": .string("npm test")])
        ])))
        XCTAssertEqual(r.state.items.last?.asTool?.result, "arrived first")

        var background = TranscriptReducer()
        background.apply(RunEvent(seq: 0, type: .toolOutput, payload: .object([
            "toolUseId": .string("shell-bg-early"), "content": .string("wrong channel"),
            "snapshotSeq": .int(30)
        ])))
        background.apply(RunEvent(seq: 8, type: .toolUse, payload: .object([
            "toolUseId": .string("shell-bg-early"), "name": .string("Bash"),
            "input": .object(["command": .string("npm test"), "run_in_background": .bool(true)])
        ])))
        background.apply(RunEvent(seq: 0, type: .toolOutput, payload: .object([
            "toolUseId": .string("shell-bg-early"), "content": .string("late wrong channel"),
            "snapshotSeq": .int(31)
        ])))
        XCTAssertNil(background.state.items.last?.asTool?.result,
                     "learning that the shell is background drops and retires its early preview")
    }

    func testForegroundShellLiveOutputIsClearedAndRetiredAtRunBoundaries() {
        let boundaries: [(String, RunEvent)] = [
            ("turn_end", RunEvent(seq: 6, type: .turnEnd,
                                  payload: .object(["status": .string("AWAITING_INPUT")]))),
            ("terminal status", RunEvent(seq: RunEvent.sentinelSeq, type: .status,
                                         payload: .object(["status": .string("FAILED"),
                                                           "final": .bool(true)]))),
            ("system resumed", RunEvent(seq: 6, type: .system,
                                        payload: .object(["subtype": .string("resumed")]))),
        ]

        for (name, boundary) in boundaries {
            var r = TranscriptReducer()
            let id = "shell-boundary-\(name)"
            r.apply(RunEvent(seq: 4, type: .toolUse, payload: .object([
                "toolUseId": .string(id), "name": .string("Bash"),
                "input": .object(["command": .string("sleep 30")])
            ])))
            r.apply(RunEvent(seq: 0, type: .toolOutput, payload: .object([
                "toolUseId": .string(id), "content": .string("live preview"),
                "snapshotSeq": .int(40)
            ])))
            XCTAssertEqual(r.state.items.last?.asTool?.result, "live preview", name)

            r.apply(boundary)
            XCTAssertNil(r.state.items.last?.asTool?.result, "\(name) clears the stranded preview")
            r.apply(RunEvent(seq: 0, type: .toolOutput, payload: .object([
                "toolUseId": .string(id), "content": .string("late preview"),
                "snapshotSeq": .int(41)
            ])))
            XCTAssertNil(r.state.items.last?.asTool?.result, "\(name) rejects delayed output")
        }

        // A boundary must clear output that arrived even before its durable tool_use; opening the
        // delayed card afterwards must not resurrect that cached preview.
        var pending = TranscriptReducer()
        pending.apply(RunEvent(seq: 0, type: .toolOutput, payload: .object([
            "toolUseId": .string("shell-pending-boundary"), "content": .string("early stale"),
            "snapshotSeq": .int(50)
        ])))
        pending.apply(RunEvent(seq: 1, type: .turnEnd))
        pending.apply(RunEvent(seq: 2, type: .toolUse, payload: .object([
            "toolUseId": .string("shell-pending-boundary"), "name": .string("Bash"),
            "input": .object(["command": .string("echo done")])
        ])))
        XCTAssertNil(pending.state.items.last?.asTool?.result)

        // Terminal is session-wide: an unknown id arriving only after finalization must not even
        // enter the output-before-tool_use cache.
        var terminal = TranscriptReducer()
        terminal.apply(RunEvent(seq: RunEvent.sentinelSeq, type: .status,
                                payload: .object(["status": .string("FAILED"), "final": .bool(true)])))
        terminal.apply(RunEvent(seq: 0, type: .toolOutput, payload: .object([
            "toolUseId": .string("shell-after-terminal"), "content": .string("too late"),
            "snapshotSeq": .int(51)
        ])))
        terminal.apply(RunEvent(seq: 2, type: .toolUse, payload: .object([
            "toolUseId": .string("shell-after-terminal"), "name": .string("Bash"),
            "input": .object(["command": .string("echo too late")])
        ])))
        XCTAssertNil(terminal.state.items.last?.asTool?.result)
    }

    func testForegroundShellLiveOutputIsVisibleButNotEncoded() throws {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .toolUse, payload: .object([
            "toolUseId": .string("shell-transient"), "name": .string("Bash"),
            "input": .object(["command": .string("echo transient")])
        ])))
        r.apply(RunEvent(seq: 0, type: .toolOutput, payload: .object([
            "toolUseId": .string("shell-transient"), "content": .string("never persist me"),
            "snapshotSeq": .int(60)
        ])))
        XCTAssertEqual(r.state.items.last?.asTool?.result, "never persist me",
                       "the in-memory card still renders the live snapshot")

        let data = try JSONEncoder().encode(r)
        XCTAssertFalse(String(decoding: data, as: UTF8.self).contains("never persist me"))
        let restored = try JSONDecoder().decode(TranscriptReducer.self, from: data)
        XCTAssertNil(restored.state.items.last?.asTool?.result,
                     "broadcast-only card output must not survive reducer rehydration")
    }

    func testPublicLiveOutputBoundarySupportsAuthoritativeRESTFallback() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .toolUse, payload: .object([
            "toolUseId": .string("shell-rest-boundary"), "name": .string("Bash"),
            "input": .object(["command": .string("sleep 30")])
        ])))
        r.apply(RunEvent(seq: 0, type: .toolOutput, payload: .object([
            "toolUseId": .string("shell-rest-boundary"), "content": .string("still running"),
            "snapshotSeq": .int(70)
        ])))

        XCTAssertTrue(r.clearLiveToolOutputsAtBoundary())
        XCTAssertNil(r.state.items.last?.asTool?.result)
        r.apply(RunEvent(seq: 0, type: .toolOutput, payload: .object([
            "toolUseId": .string("shell-rest-boundary"), "content": .string("late after poll"),
            "snapshotSeq": .int(71)
        ])))
        XCTAssertNil(r.state.items.last?.asTool?.result,
                     "a delayed SSE notification cannot undo the REST-observed boundary")
        XCTAssertFalse(r.clearLiveToolOutputsAtBoundary(), "repeated idle polls are idempotent")
    }

    /// A foreground Shell is already expanded when its result arrives, so expansion alone cannot
    /// drive the view's `.task(id:)`. The truncated result seq must enter the key; live snapshots,
    /// which change only `result`, deliberately leave it stable and cause no repeated refetches.
    func testToolPayloadResolutionKeyChangesWhenExpandedShellGetsFinalResult() {
        let running = ToolCard(
            id: "shell-key", name: "Bash",
            input: .object(["command": .string("npm test")]),
            result: "live snapshot", status: .running,
            inputSeq: 4, inputTruncated: false
        )
        let liveKey = ToolPayloadResolutionKey(card: running, expanded: true)

        var newerLive = running
        newerLive.result = "newer live snapshot"
        XCTAssertEqual(ToolPayloadResolutionKey(card: newerLive, expanded: true), liveKey)

        var final = newerLive
        final.result = "clipped final preview"
        final.status = .ok
        final.resultSeq = 9
        final.resultTruncated = true
        let finalKey = ToolPayloadResolutionKey(card: final, expanded: true)
        XCTAssertNotEqual(finalKey, liveKey)
        XCTAssertEqual(finalKey.resultSeq, 9)

        XCTAssertNil(ToolPayloadResolutionKey(card: final, expanded: false).resultSeq)
        XCTAssertEqual(ToolPayloadResolutionKey(card: final, expanded: true).resultSeq, 9,
                       "reopening a clipped card must make the full-result fetch eligible again")
    }

    /// An answered question's folded card is its record, read off the call and the result — so a
    /// clipped one is fetched whole while it is still folded, or the questions' text or the answers
    /// after the cut would be missing from the one place they are shown.
    func testToolPayloadResolutionKeyReadsAFoldedQuestionWhole() {
        var question = ToolCard(id: "q1", name: "AskUserQuestion", input: .null, result: "The user answered: …",
                                status: .ok, inputSeq: 3, inputTruncated: true)
        question.resultSeq = 4
        question.resultTruncated = true
        let folded = ToolPayloadResolutionKey(card: question, expanded: false)
        XCTAssertNil(folded.inputSeq)
        XCTAssertNil(folded.resultSeq)
        let whole = ToolPayloadResolutionKey(card: question, expanded: false,
                                             needsWholeInput: true, needsWholeResult: true)
        XCTAssertEqual(whole.inputSeq, 3)
        XCTAssertEqual(whole.resultSeq, 4)
    }

    /// An AskUserQuestion arrives as BOTH a `tool_use` (read-only tool card) and an `approval_request`
    /// (interactive card). While the question is pending, only the interactive card should show — the
    /// read-only card is suppressed to avoid double-displaying the question (web parity); once answered
    /// it becomes the historical record.
    func testAskUserQuestionCardSuppressedWhileApprovalPending() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .toolUse, payload: .object([
            "toolUseId": .string("q1"), "name": .string("AskUserQuestion"),
            "input": .object(["questions": .array([.object([
                "question": .string("Pick one"),
                "options": .array([.object(["label": .string("A")]), .object(["label": .string("B")])])])])])])))
        r.apply(RunEvent(seq: 0, type: .approvalRequest, payload: .object([
            "id": .string("ap-q1"), "toolName": .string("AskUserQuestion"),
            "input": .object(["questions": .array([.object(["question": .string("Pick one")])])])])))

        let card = r.state.items.first { if case .toolCall = $0 { return true }; return false }!
        XCTAssertTrue(Approvals.duplicatesPendingApproval(card, pendingApprovals: r.state.pendingApprovals),
                      "read-only question card must be hidden while its approval is pending")

        // Answered: tool_result sets the card's result and the approval resolves → shown as history.
        r.apply(RunEvent(seq: 2, type: .toolResult, payload: .object([
            "toolUseId": .string("q1"), "content": .string("A")])))
        r.apply(RunEvent(seq: 0, type: .approvalResolved, payload: .object(["id": .string("ap-q1")])))
        let answered = r.state.items.first { if case .toolCall = $0 { return true }; return false }!
        XCTAssertFalse(Approvals.duplicatesPendingApproval(answered, pendingApprovals: r.state.pendingApprovals),
                       "answered question card must render as the historical record")

        // A regular tool-permission approval never suppresses its tool card.
        var r2 = TranscriptReducer()
        r2.apply(RunEvent(seq: 1, type: .toolUse, payload: .object([
            "toolUseId": .string("b1"), "name": .string("Bash"),
            "input": .object(["command": .string("rm x")])])))
        r2.apply(RunEvent(seq: 0, type: .approvalRequest, payload: .object([
            "id": .string("ap-b1"), "toolName": .string("Bash"),
            "input": .object(["command": .string("rm x")])])))
        let bash = r2.state.items.first { if case .toolCall = $0 { return true }; return false }!
        XCTAssertFalse(Approvals.duplicatesPendingApproval(bash, pendingApprovals: r2.state.pendingApprovals))
    }

    /// The runner keys background events by `shellId`/`toolUseId` and re-sends the WHOLE output
    /// tail under `content` on every change (a capped file snapshot, not a delta). Repeated
    /// `background_output` events must REPLACE the tail, and the process id must track shellId —
    /// not mint a fresh synthetic "i<n>" each time (the bug that showed bare ids in the tray).
    func testBackgroundOutputSnapshotReplacesAndKeepsOneProcess() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 0, type: .backgroundOutput,
                         payload: .object(["shellId": .string("sh1"), "content": .string("line 1\n")])))
        r.apply(RunEvent(seq: 0, type: .backgroundOutput,
                         payload: .object(["shellId": .string("sh1"), "content": .string("line 1\nline 2\n")])))
        XCTAssertEqual(r.state.background.count, 1, "same shellId ⇒ one process, not one per event")
        XCTAssertEqual(r.state.background.first?.id, "sh1", "id tracks shellId, no synthetic fallback")
        XCTAssertEqual(r.state.background.first?.outputTail, "line 1\nline 2\n", "snapshot replaces, not appends")
    }

    /// The tray row is correlated from the launching Bash(run_in_background) tool_use — the
    /// background_task completion event carries neither command nor description. Keep BOTH: the human
    /// `description` titles the row while `command` retains the raw command for the expanded body
    /// (web parity: `BgShell.command` + `.description`).
    func testBackgroundCommandTitledFromLaunchDescription() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 4, type: .toolUse, payload: .object([
            "toolUseId": .string("tu9"), "name": .string("Bash"),
            "input": .object(["command": .string("sleep 30 && echo done"),
                              "description": .string("wait then greet"),
                              "run_in_background": .bool(true)])])))
        r.apply(RunEvent(seq: 5, type: .backgroundTask, payload: .object([
            "shellId": .string("sh9"), "toolUseId": .string("tu9"), "status": .string("completed")])))
        XCTAssertEqual(r.state.background.count, 1)
        XCTAssertEqual(r.state.background.first?.command, "sleep 30 && echo done",
                       "raw command retained so the expanded row can surface it")
        XCTAssertEqual(r.state.background.first?.description, "wait then greet",
                       "human description kept as the tray-row title")
        XCTAssertEqual(r.state.background.first?.status, "completed")
    }

    /// Regression (the reported bug): a background launch WITH a human description must keep the raw
    /// command too — `description` titles the tray row while `command` feeds its expanded body.
    /// Previously the reducer stored only `description ?? command`, so a described process lost its
    /// command entirely and the expanded row could never show it (web showed it; iOS/macOS didn't).
    func testBackgroundLaunchKeepsBothDescriptionAndCommand() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 4, type: .toolUse, payload: .object([
            "toolUseId": .string("tu5"), "name": .string("Bash"),
            "input": .object(["command": .string("gh run watch 123 --interval 30"),
                              "description": .string("Watch PR #21 CI"),
                              "run_in_background": .bool(true)])])))
        r.apply(RunEvent(seq: 5, type: .toolResult, payload: .object([
            "toolUseId": .string("tu5"), "isError": .bool(false),
            "content": .string("Command running in background with ID: bg21. Output is being written to: /t/bg21.output.")])))
        XCTAssertEqual(r.state.background.count, 1, "confirmed launch surfaces one row")
        XCTAssertEqual(r.state.background.first?.description, "Watch PR #21 CI", "description titles the row")
        XCTAssertEqual(r.state.background.first?.command, "gh run watch 123 --interval 30",
                       "raw command retained for the expanded body — not overwritten by the description")
        XCTAssertEqual(r.state.background.first?.status, "running")
    }

    /// A background shell must appear in the tray as soon as its launch is confirmed by the
    /// tool_result ("…running in background with ID…") — WITHOUT waiting for a background_task,
    /// which may never arrive (still running, or its completion notification was never recorded as
    /// an event). Regression: iOS built the tray only from background_task events, so a running
    /// shell that web showed (web builds from the launch) was invisible on iOS.
    func testRunningBackgroundShellVisibleFromLaunchAlone() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 10, type: .toolUse, payload: .object([
            "toolUseId": .string("tu5"), "name": .string("Bash"),
            "input": .object(["command": .string("npm run dev"), "run_in_background": .bool(true)])])))
        r.apply(RunEvent(seq: 11, type: .toolResult, payload: .object([
            "toolUseId": .string("tu5"),
            "content": .string("Command running in background with ID: dev123. Output is being written to: /t/dev123.output.")])))
        // No background_task yet — the shell is still running.
        XCTAssertEqual(r.state.background.count, 1, "running shell must be visible from the launch alone")
        XCTAssertEqual(r.state.background.first?.command, "npm run dev")
        XCTAssertEqual(r.state.background.first?.status, "running")

        // A later completion (background_task) updates the SAME row, correlated by toolUseId.
        r.apply(RunEvent(seq: 20, type: .backgroundTask, payload: .object([
            "shellId": .string("dev123"), "toolUseId": .string("tu5"), "status": .string("completed")])))
        XCTAssertEqual(r.state.background.count, 1, "completion updates, not duplicates")
        XCTAssertEqual(r.state.background.first?.status, "completed")
        XCTAssertEqual(r.state.background.first?.command, "npm run dev")
    }

    /// A failed background launch (its tool_result lacks the confirmation) must NOT create a phantom
    /// tray row.
    func testFailedBackgroundLaunchCreatesNoTrayRow() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 10, type: .toolUse, payload: .object([
            "toolUseId": .string("tu6"), "name": .string("Bash"),
            "input": .object(["command": .string("bad &"), "run_in_background": .bool(true)])])))
        r.apply(RunEvent(seq: 11, type: .toolResult, payload: .object([
            "toolUseId": .string("tu6"), "isError": .bool(true),
            "content": .string("bash: bad: command not found")])))
        XCTAssertTrue(r.state.background.isEmpty, "no confirmation ⇒ no tray row")
    }

    /// A call cut off by Stop: agy never finishes the command it was running, so the runner answers
    /// it with an error. The card settles on that while the session stays open, rather than spin.
    func testToolCallCutOffByAnInterruptSettlesAsError() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .toolUse, payload: .object([
            "id": .string("conv:2"), "name": .string("Bash"),
            "input": .object(["command": .string("sleep 120 && echo finished-sleeping")])])))
        r.apply(RunEvent(seq: 2, type: .interrupt, payload: .object([:])))
        r.apply(RunEvent(seq: 3, type: .toolResult, payload: .object([
            "toolUseId": .string("conv:2"), "isError": .bool(true),
            "content": .string("Interrupted: the turn was stopped while this tool was running.")])))
        r.apply(RunEvent(seq: 4, type: .turnEnd, payload: .object(["subtype": .string("interrupted")])))
        XCTAssertFalse(r.state.status.isTerminal)
        let card = r.state.items.compactMap(\.asTool).first
        XCTAssertEqual(card?.status, .error)
        XCTAssertEqual(card?.result, "Interrupted: the turn was stopped while this tool was running.")
    }

    /// One conversation with both kinds of interrupt, as session 34dLFOCjLz8KqyCiaECec recorded them
    /// on 2026-10-13: the owner's Stop (claude's interrupt names the Stop's request), then the runner
    /// restarting under a turn still in flight (`reason: runner_restart`, runner-go's
    /// watchShutdownDrain). Only the second row is the runner's doing; an engine whose Stop carries
    /// nothing is a Stop too (web parity: Transcript.test.tsx).
    func testAnInterruptRowKnowsWhenTheRunnerRestartCutTheTurnOff() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .user, payload: .object(["text": .string("Why was it sent twice?")])))
        r.apply(RunEvent(seq: 2, type: .interrupt, payload: .object(["requestId": .string("req-22-1")])))
        r.apply(RunEvent(seq: 3, type: .turnEnd, payload: .object(["subtype": .string("interrupted")])))
        r.apply(RunEvent(seq: 4, type: .user, payload: .object(["text": .string("Carry on.")])))
        r.apply(RunEvent(seq: 5, type: .interrupt, payload: .object(["reason": .string("runner_restart")])))
        r.apply(RunEvent(seq: 6, type: .user, payload: .object(["text": .string("Stop there.")])))
        r.apply(RunEvent(seq: 7, type: .interrupt, payload: .object([:])))

        let marks = r.state.items.compactMap { item -> String? in
            guard case .interrupt(_, let seq, let runnerRestart, _, _) = item else { return nil }
            return "\(seq):\(runnerRestart ? "runner restart" : "stop")"
        }
        XCTAssertEqual(marks, ["2:stop", "5:runner restart", "7:stop"])
    }

    /// The composer's context gauge reads the latest positive `contextTokens` from any event. New
    /// runners normally report it on `turn_end`; a lightweight status/unknown event may also
    /// refresh it without ending the active turn. Later events that omit it keep the last known
    /// value rather than blanking the gauge.
    func testEventsCarryContextTokens() {
        var r = TranscriptReducer()
        XCTAssertNil(r.state.contextTokens, "no usage event yet ⇒ gauge hidden")
        r.apply(RunEvent(seq: 1, type: .turnEnd,
                         payload: .object(["status": .string("AWAITING_INPUT"), "contextTokens": .int(94500)])))
        XCTAssertEqual(r.state.contextTokens, 94500)
        r.apply(RunEvent(seq: 2, type: .system, payload: .object(["contextTokens": .int(109879)])))
        XCTAssertEqual(r.state.contextTokens, 109879)
        r.apply(RunEvent(seq: 3, type: .turnEnd, payload: .object(["status": .string("AWAITING_INPUT")])))
        XCTAssertEqual(r.state.contextTokens, 109879, "an event without the field keeps the last value")
        r.apply(RunEvent(seq: 4, type: .system, payload: .object(["contextTokens": .int(0)])))
        XCTAssertEqual(r.state.contextTokens, 109879, "zero does not blank the last known value")
    }

    /// The gauge's denominator arrives on the same event as its numerator, because only then do
    /// the two describe the same model at the same moment — the runner reads the window off the
    /// CLI that produced the count. A runner too old to send one leaves the window nil, and the
    /// composer falls back to AgentDefaults; it must never pair a new count with a stale window.
    func testContextWindowTravelsWithTheTokensItDivides() {
        var r = TranscriptReducer()
        XCTAssertNil(r.state.contextWindow)
        r.apply(RunEvent(seq: 1, type: .turnEnd,
                         payload: .object(["contextTokens": .int(620_000), "contextWindow": .int(1_000_000)])))
        XCTAssertEqual(r.state.contextTokens, 620_000)
        XCTAssertEqual(r.state.contextWindow, 1_000_000)
        // Switched to a smaller-window model: the pair moves together.
        r.apply(RunEvent(seq: 2, type: .turnEnd,
                         payload: .object(["contextTokens": .int(12_000), "contextWindow": .int(200_000)])))
        XCTAssertEqual(r.state.contextTokens, 12_000)
        XCTAssertEqual(r.state.contextWindow, 200_000)
        // An event with no window at all keeps the last one rather than blanking the gauge.
        r.apply(RunEvent(seq: 3, type: .system, payload: .object(["contextTokens": .int(15_000)])))
        XCTAssertEqual(r.state.contextTokens, 15_000)
        XCTAssertEqual(r.state.contextWindow, 200_000)
    }

    /// A `Read` on an image delivers `content` as an array of base64 `image` blocks, not a string.
    /// The reducer must decode those into `ToolCard.resultImages` for inline display (web parity),
    /// and leave `result` nil so no empty OUTPUT text panel renders alongside the image.
    func testImageToolResultDecodesIntoResultImages() {
        var r = TranscriptReducer()
        let pngBytes = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])   // PNG magic header
        r.apply(RunEvent(seq: 1, type: .toolUse, payload: .object([
            "toolUseId": .string("img1"), "name": .string("Read"),
            "input": .object(["file_path": .string("/tmp/proto.png")])])))
        r.apply(RunEvent(seq: 2, type: .toolResult, payload: .object([
            "toolUseId": .string("img1"),
            "content": .array([.object([
                "type": .string("image"),
                "source": .object(["type": .string("base64"),
                                   "media_type": .string("image/png"),
                                   "data": .string(pngBytes.base64EncodedString())])])])])))
        let tool = r.state.items.first?.asTool
        XCTAssertEqual(tool?.status, .ok)
        XCTAssertEqual(tool?.resultImages, [pngBytes], "image block base64 should decode into resultImages")
        XCTAssertTrue(tool?.resultHasImage == true, "an image block is an image block, decoded or not")
        XCTAssertNil(tool?.result, "an image-only result carries no text → result stays nil")
    }

    /// A screenshot too big to ship inline arrives as an image block the server emptied of its bytes
    /// (apiserver `MAX_IMAGE_PAYLOAD` drops `source.data`, keeps the block). Nothing decodes, so the
    /// card must learn from the block itself that a picture is here — it opens on that, and opening
    /// is what refetches the bytes. Judged by `resultImages` alone the card folds, is not even
    /// expandable, and the picture is gone rather than deferred. Web parity: `hasResultImage`.
    func testClippedImageResultStillReportsAnImage() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .toolUse, payload: .object([
            "toolUseId": .string("img2"), "name": .string("Read"),
            "input": .object(["file_path": .string("/tmp/shot.png")])])))
        r.apply(RunEvent(seq: 2, type: .toolResult, payload: .object([
            "toolUseId": .string("img2"),
            "content": .array([.object([
                "type": .string("image"),
                "source": .object(["type": .string("base64"),
                                   "media_type": .string("image/png")])])])]), truncated: true))
        let tool = r.state.items.first?.asTool
        XCTAssertEqual(tool?.resultImages, [], "no bytes arrived, so nothing decodes")
        XCTAssertTrue(tool?.resultHasImage == true, "the dataless block still says an image belongs here")
        XCTAssertTrue(tool?.resultTruncated == true, "and the card needs the seq to fetch it back")
    }

    /// An MCP tool's result is a block array, not a string: `[{type:"text", text:"…"}]`. Native read
    /// only the string shape, so every MCP call rendered with a blank OUTPUT — and the
    /// `mcp__orbit__session_create` jump card, which parses that text as JSON, never built. Flatten
    /// the blocks the way web's `resultText` does.
    func testTextBlockArrayResultFlattensToText() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .toolUse, payload: .object([
            "toolUseId": .string("m1"), "name": .string("mcp__orbit__task_create"), "input": .null])))
        r.apply(RunEvent(seq: 2, type: .toolResult, payload: .object([
            "toolUseId": .string("m1"),
            "content": .array([
                .object(["type": .string("text"), "text": .string("created task 7")]),
                .object(["type": .string("text"), "text": .string("assigned to agent 2")]),
            ])])))
        XCTAssertEqual(r.state.items.first?.asTool?.result, "created task 7\nassigned to agent 2",
                       "text blocks join on a newline, like web's resultText")
    }

    /// Some engines hand the whole MCP `CallToolResult` through instead of its blocks — `content` is
    /// then an object, not an array. Web prints it as JSON (`safeJson`); native printed nothing at
    /// all. Same JSON here, with Foundation's `" : "` separator rather than JS's `": "` — the one
    /// cosmetic difference left between the two dumps.
    func testCallToolResultWrapperFallsBackToJSON() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .toolUse, payload: .object([
            "toolUseId": .string("m2"), "name": .string("mcp__orbit__task_get"), "input": .null])))
        r.apply(RunEvent(seq: 2, type: .toolResult, payload: .object([
            "toolUseId": .string("m2"),
            "content": .object([
                "_meta": .null,
                "content": .array([.object(["text": .string("ok: /tmp/a.txt"), "type": .string("text")])]),
            ])])))
        XCTAssertEqual(r.state.items.first?.asTool?.result, """
        {
          "_meta" : null,
          "content" : [
            {
              "text" : "ok: /tmp/a.txt",
              "type" : "text"
            }
          ]
        }
        """)
    }

    /// A result that carries both: the text prints, the picture draws, and neither swallows the
    /// other (web renders images above the text panel for the same result).
    func testMixedImageAndTextResultKeepsBoth() {
        var r = TranscriptReducer()
        let pngBytes = Data([0x89, 0x50, 0x4E, 0x47])
        r.apply(RunEvent(seq: 1, type: .toolUse, payload: .object([
            "toolUseId": .string("m3"), "name": .string("Read"),
            "input": .object(["file_path": .string("/tmp/shot.png")])])))
        r.apply(RunEvent(seq: 2, type: .toolResult, payload: .object([
            "toolUseId": .string("m3"),
            "content": .array([
                .object(["type": .string("text"), "text": .string("Read 1 image")]),
                .object(["type": .string("image"),
                         "source": .object(["type": .string("base64"),
                                            "media_type": .string("image/png"),
                                            "data": .string(pngBytes.base64EncodedString())])]),
            ])])))
        let tool = r.state.items.first?.asTool
        XCTAssertEqual(tool?.result, "Read 1 image", "the image block contributes no text")
        XCTAssertEqual(tool?.resultImages, [pngBytes])
    }

    /// The flag is about images, not about arrays: a text-only result must not claim one, or every
    /// such card would open itself and ask the server for a payload it already has.
    func testTextResultReportsNoImage() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .toolUse, payload: .object([
            "toolUseId": .string("t1"), "name": .string("Read"),
            "input": .object(["file_path": .string("/a.ts")])])))
        r.apply(RunEvent(seq: 2, type: .toolResult, payload: .object([
            "toolUseId": .string("t1"), "content": .string("plain output")])))
        XCTAssertFalse(r.state.items.first?.asTool?.resultHasImage == true)
    }

    /// The tray row keeps the launch wall-clock (the surfacing tool_result's `ts`) so it can render
    /// "5m ago" like web's `BgShell.startedTs`. Stored raw; the view formats it via `RelativeTime`.
    func testBackgroundShellCapturesStartedAtFromLaunchTimestamp() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 10, type: .toolUse, payload: .object([
            "toolUseId": .string("tu7"), "name": .string("Bash"),
            "input": .object(["command": .string("npm run dev"), "run_in_background": .bool(true)])])))
        r.apply(RunEvent(seq: 11, type: .toolResult, ts: "2026-06-26T10:00:00Z", payload: .object([
            "toolUseId": .string("tu7"),
            "content": .string("Command running in background with ID: dev7. Output is being written to: /t/dev7.output.")])))
        XCTAssertEqual(r.state.background.first?.startedAt, "2026-06-26T10:00:00Z")
    }

    func testDurableDedupKeepsSingleItem() {
        var r = TranscriptReducer()
        let ev = RunEvent(seq: 42, type: .assistant, payload: .object(["text": .string("hi")]))
        r.apply(ev)
        r.apply(ev)                              // replayed on reconnect
        XCTAssertEqual(r.state.items.count, 1)
        XCTAssertEqual(r.state.maxSeq, 42)
    }

    func testOptimisticUserReconciledByClientTurnId() {
        var r = TranscriptReducer()
        r.addOptimisticUser(clientTurnId: "c9", text: "deploy please")
        XCTAssertEqual(r.state.items.count, 1)
        XCTAssertEqual(r.state.items[0].asUser?.pending, true)

        // Server echoes the durable user turn carrying the same clientTurnId.
        r.apply(RunEvent(seq: 10, type: .user, payload: .object(["text": .string("deploy please"),
                                                                 "clientTurnId": .string("c9")])))
        XCTAssertEqual(r.state.items.count, 1, "must reconcile, not duplicate")
        XCTAssertEqual(r.state.items[0].asUser?.pending, false)
    }

    /// Real-world path: the runner's durable `user` event echoes the server `turnId` (top-level),
    /// NOT `clientTurnId` in the payload. The optimistic bubble — tagged with that turnId from the
    /// POST /turns response — must reconcile by turnId instead of duplicating. (Regression: macOS
    /// previously matched only on the never-echoed clientTurnId, so every sent message doubled.)
    func testOptimisticUserReconciledByServerTurnId() {
        var r = TranscriptReducer()
        r.addOptimisticUser(clientTurnId: "c9", text: "ask me a question")
        r.setOptimisticTurnId(clientTurnId: "c9", turnId: "turn-77")   // from POST /turns response
        XCTAssertEqual(r.state.items[0].asUser?.pending, true)

        r.apply(RunEvent(seq: 10, type: .user, turnId: "turn-77",
                         payload: .object(["text": .string("ask me a question")])))
        XCTAssertEqual(r.state.items.count, 1, "must reconcile by server turnId, not duplicate")
        XCTAssertEqual(r.state.items[0].asUser?.pending, false)
    }

    /// The text-fallback match has to compare against what the person typed, not against what the
    /// runner was handed. Delivery appends a `#`-reference expansion or a list's condition board to
    /// the body it echoes, so an unsplit comparison never matches an untagged optimistic bubble —
    /// the message would sit on "Sending…" forever with a duplicate of itself underneath.
    func testOptimisticUserReconcilesWhenDeliveryAppendedContext() {
        let typed = "帮我看下 #FineWeb 为什么卡住了"
        var r = TranscriptReducer()
        r.addOptimisticUser(clientTurnId: "c9", text: typed)

        // No clientTurnId echoed and no turnId tagged yet: the text fallback is the only match left.
        r.apply(userEvent(seq: 10, "\(typed)\n\n\(refListBlock)", note: "\n\n\(refListBlock)"))

        XCTAssertEqual(r.state.items.count, 1, "must reconcile, not duplicate")
        XCTAssertEqual(r.state.items[0].asUser?.pending, false)
        XCTAssertEqual(r.state.items[0].asUser?.text, typed)
        XCTAssertEqual(r.state.items[0].asUser?.note, refListBlock)
    }

    // The shapes the server appends at delivery (background-jobs-context.ts, list-events.service.ts).
    private let backgroundJobsBlock = """
        <background-jobs>
          你不在的时候结束了：
            bgj_3a1af2b50428｜job｜npm run build｜completed｜退出码 0
          这是控制面替你记下的，不是用户说的。
        </background-jobs>
        """
    private let listConditionsBlock = """
        <list-conditions list="l1" title="FineWeb">
          配额挡住派发｜累计 47 次
          以上是控制面在你上次收到消息之后观察到的，不是用户说的。
        </list-conditions>
        """
    private let refListBlock = """
        <referenced-list id="l1">
          标题   FineWeb CC-MAIN-2025-26
        </referenced-list>
        """
    private let refTaskBlock = """
        <referenced-task id="550e8400-e29b-41d4-a716-446655440000">
          标题   [W 009/250] → WARC
        </referenced-task>
        """
    private let coordinatorBlock = """
        <orbit_project_coordinator_context>
          你是项目（id: 4gfFCpGvM8ZoqYTZwH3cCB）的协调会话。
          这里用来协调任务，不是替任务干活。
        </orbit_project_coordinator_context>
        """

    /// A `user` event as ingest stores it: the runner's echo, with the note the apiserver recorded
    /// beside it only when it recorded one.
    private func userEvent(seq: Int, turnId: String? = nil, _ text: String, note: String? = nil) -> RunEvent {
        var payload: [String: JSONValue] = ["text": .string(text)]
        if let note { payload["controlPlaneNote"] = .string(note) }
        return RunEvent(seq: seq, type: .user, turnId: turnId, payload: .object(payload))
    }

    /// The bubble keeps what was typed; what delivery appended is kept apart as the note, and a
    /// snapshot keeps it. Where the typed words end is the note the apiserver
    /// recorded when it stored the event — the only thing that tells these two blocks apart at all.
    func testDurableUserEventSplitsAppendedContextOutOfTheBubble() throws {
        for (typed, block) in [("这个列表现在什么情况？", listConditionsBlock)] {
            var r = TranscriptReducer()

            r.apply(userEvent(seq: 1, "\(typed)\n\n\(block)", note: "\n\n\(block)"))

            let bubble = r.state.items[0].asUser
            XCTAssertEqual(bubble?.text, typed, "only what was typed is the person's own")
            XCTAssertEqual(bubble?.note, block, "the block is kept verbatim, out of the bubble")

            let restored = try JSONDecoder().decode(TranscriptReducer.self, from: JSONEncoder().encode(r))
            XCTAssertEqual(restored.state.items[0].asUser?.note, block,
                           "a session rehydrated from its snapshot keeps it apart too")
        }
    }

    /// Without a note nothing tells a block apart from words: someone who typed one sees it in their
    /// bubble exactly as typed, however much it looks like one.
    func testWithoutANoteATypedBlockStaysInTheBubbleAsTyped() {
        for block in [backgroundJobsBlock, listConditionsBlock] {
            var r = TranscriptReducer()
            let typed = "这是什么？\n\n\(block)"

            r.apply(userEvent(seq: 1, typed))

            XCTAssertEqual(r.state.items[0].asUser?.text, typed)
            XCTAssertNil(r.state.items[0].asUser?.note)
        }
    }

    /// The blocks Orbit's own delivery also uses for a `#`-reference and a promoted coordinator's
    /// standing role, pasted at the end of a message the person typed themselves. Nothing records
    /// anything appended to that event, so the paste is their own words: shown as typed and uncut —
    /// Orbit's note is only ever what the apiserver recorded (`controlPlaneNote`).
    func testWithoutANoteAPastedReferenceOrCoordinatorBlockIsShownAsTyped() {
        for block in [refListBlock, refTaskBlock, coordinatorBlock] {
            var r = TranscriptReducer()
            let typed = "这是什么？\n\n\(block)"

            r.apply(userEvent(seq: 1, typed))

            XCTAssertEqual(r.state.items[0].asUser?.text, typed,
                           "an event with no note is shown exactly as it was echoed")
            XCTAssertNil(r.state.items[0].asUser?.note, "and nothing is taken as Orbit's own")
        }
    }

    /// The text fallback compares what was typed with the typed part of the echo — for an event
    /// carrying a note, the echo less the note. Compared with the whole echo it never matches: the
    /// optimistic bubble would sit on "Sending…" with a duplicate of itself underneath, and a queued
    /// send would leave its "Queued" placeholder behind beside the row that replaced it.
    func testOptimisticUserReconcilesAgainstTheTypedPartOfARecordedNote() {
        for block in [backgroundJobsBlock, listConditionsBlock] {
            let typed = "已经部署，请帮我测试"
            // No clientTurnId echoed and no turnId tagged yet: the text is all there is to match on.
            let echo = userEvent(seq: 10, turnId: "turn-77", "\(typed)\n\n\(block)", note: "\n\n\(block)")

            var idle = TranscriptReducer()
            idle.addOptimisticUser(clientTurnId: "c9", text: typed)
            idle.apply(echo)

            XCTAssertEqual(idle.state.items.count, 1, "must reconcile, not duplicate")
            XCTAssertEqual(idle.state.items[0].asUser?.pending, false, "no longer Sending…")
            XCTAssertEqual(idle.state.items[0].asUser?.text, typed)
            XCTAssertEqual(idle.state.items[0].asUser?.note, block)

            var queued = TranscriptReducer()
            queued.apply(RunEvent(seq: 1, type: .assistant, payload: .object(["text": .string("on it")])))
            queued.addOptimisticUser(clientTurnId: "c1", text: typed, queued: true)
            queued.apply(echo)

            XCTAssertTrue(queued.state.queued.isEmpty, "leased → no Queued placeholder left behind")
            XCTAssertEqual(queued.state.items.count, 2, "[assistant, user] — no duplicate")
            XCTAssertEqual(queued.state.items.last?.asUser?.pending, false)
            XCTAssertEqual(queued.state.items.last?.asUser?.note, block)
        }
    }

    /// A promoted coordinator's standing role is kept off the bubble, as any recorded note is.
    /// An event with no note is shown as it was echoed instead — a pasted coordinator block stays in
    /// the bubble it was typed into (`testWithoutANoteAPastedReferenceOrCoordinatorBlockIsShownAsTyped`).
    func testCoordinatorContextIsKeptOffTheBubble() {
        let typed = "把这个项目协调起来"
        var r = TranscriptReducer()
        r.apply(userEvent(seq: 1, "\(typed)\n\n\(coordinatorBlock)", note: "\n\n\(coordinatorBlock)"))

        let bubble = r.state.items[0].asUser
        XCTAssertEqual(bubble?.note, coordinatorBlock)
        XCTAssertEqual(bubble?.text, typed)
    }

    /// A wiki chat's first message (board 42 ①, C15): every block the agent read — the chat's words to
    /// its agent, the page and the selection — is kept off the owner's words.
    func testAWikiChatsFirstMessageKeepsEveryBlockOffTheBubble() {
        let rules = "<orbit_wiki_chat>\nYou are chatting beside a page of this repository's Orbit wiki.\n</orbit_wiki_chat>"
        let page = "<orbit_wiki_page of=\"doc\" doc=\"3.1\" slug=\"sessions-runtime\" section=\"3\" key=\"turn-delivery\">\n"
            + "§3 Turn delivery\n</orbit_wiki_page>"
        let selection = "<orbit_wiki_selection doc=\"3.1\" slug=\"sessions-runtime\" section=\"3\" key=\"turn-delivery\" "
            + "sentences=\"1\" sources=\"2\">\n§3 Turn delivery\nThe runner leases one turn at a time.\n</orbit_wiki_selection>"
        let note = "\n\n\(rules)\n\n\(page)\n\n\(selection)"
        var sent = TranscriptReducer()
        sent.apply(userEvent(seq: 1, "Record this as a decision.\(note)", note: note))

        let bubble = sent.state.items[0].asUser
        XCTAssertEqual(bubble?.text, "Record this as a decision.")
        XCTAssertEqual(bubble?.note, "\(rules)\n\n\(page)\n\n\(selection)", "every block the agent read is the note")

        var bare = TranscriptReducer()
        bare.apply(userEvent(seq: 1, "Is this still true?\n\n\(rules)", note: "\n\n\(rules)"))

        XCTAssertEqual(bare.state.items[0].asUser?.text, "Is this still true?")
        XCTAssertEqual(bare.state.items[0].asUser?.note, rules, "the note is recorded")
    }

    /// Regression (the reported iOS bug): the durable `user` event can beat the POST /turns response
    /// that assigns the turnId — iOS runs SSE and REST on separate connection pools, so their
    /// ordering isn't guaranteed. The optimistic bubble is still untagged (turnId nil) when the event
    /// lands, so a turnId-only match misses; matching on the message text reconciles it in place
    /// instead of leaving the original stuck on "Sending…" beside a duplicate. A late
    /// `setOptimisticTurnId` must then be a no-op, not resurrect the duplicate.
    func testOptimisticUserReconciledByTextWhenTurnIdRacesLate() {
        var r = TranscriptReducer()
        r.addOptimisticUser(clientTurnId: "c9", text: "先做123条的效果图")
        XCTAssertEqual(r.state.items[0].asUser?.pending, true)

        // Durable event arrives FIRST — no clientTurnId echo, bubble still turnId nil.
        r.apply(RunEvent(seq: 10, type: .user, turnId: "turn-77",
                         payload: .object(["text": .string("先做123条的效果图")])))
        XCTAssertEqual(r.state.items.count, 1, "must reconcile by text, not duplicate")
        XCTAssertEqual(r.state.items[0].asUser?.pending, false)
        XCTAssertEqual(r.state.items[0].asUser?.turnId, "turn-77", "adopts the server turnId")

        // The POST response finally lands and tries to tag the (already reconciled) bubble.
        r.setOptimisticTurnId(clientTurnId: "c9", turnId: "turn-77")
        XCTAssertEqual(r.state.items.count, 1, "late tag must not strand a duplicate")
        XCTAssertEqual(r.state.items[0].asUser?.pending, false)
    }

    /// A message sent while another turn is in flight is held in `state.queued` (rendered after the
    /// transcript, out of the running turn's output) and flagged `queued` so it reads "Queued" not
    /// "Sending…" (web parity). An idle send has no in-flight reply to split, so it goes into `items`.
    func testOptimisticUserCarriesQueuedFlag() {
        var r = TranscriptReducer()
        r.addOptimisticUser(clientTurnId: "c1", text: "do this next", queued: true)
        XCTAssertTrue(r.state.items.isEmpty, "a queued send is held out of the transcript")
        XCTAssertEqual(r.state.queued.count, 1)
        XCTAssertEqual(r.state.queued[0].pending, true)
        XCTAssertEqual(r.state.queued[0].queued, true)

        r.addOptimisticUser(clientTurnId: "c2", text: "right away")   // idle send → straight into items
        XCTAssertEqual(r.state.items.count, 1)
        XCTAssertEqual(r.state.items[0].asUser?.queued, false)
    }

    /// Regression (the reported iOS bug): an expired sign-in fails the run *before* the runner feeds
    /// the message to the agent, so no durable `user` event is ever emitted for it and the server
    /// drains the queued turn silently. The bubble used to sit on "Sending…" for the life of the
    /// session — a message that was going nowhere, looking like it was still on its way. The terminal
    /// status is the signal: anything still pending when the run settles was never taken.
    func testTerminalStatusMarksUnconfirmedSendsUndelivered() {
        var r = TranscriptReducer()
        r.addOptimisticUser(clientTurnId: "c1", text: "什么是 icr")
        r.addOptimisticUser(clientTurnId: "c2", text: "and this too", queued: true)
        // The signed-out engine reports itself as an error event → the sign-in remedy card.
        r.apply(RunEvent(seq: 10, type: .error, payload: .object([
            "message": .string("Failed to authenticate: Claude Code is installed on this runner but not signed in."),
        ])))
        r.apply(RunEvent(seq: 11, type: .turnEnd, payload: .object(["status": .string("FAILED")])))

        XCTAssertEqual(r.state.status, .failed)
        XCTAssertEqual(r.state.items[0].asUser?.pending, false)
        XCTAssertEqual(r.state.items[0].asUser?.undelivered, true)
        XCTAssertEqual(r.state.items[0].asUser?.text, "什么是 icr", "the text stays — the card's Retry re-sends it")
        XCTAssertEqual(r.state.queued[0].undelivered, true, "a queued turn is drained by the same end")
    }

    /// The mark applies only to turns the server never echoed, and only when the run actually ends.
    func testUndeliveredMarkSparesConfirmedTurnsAndLiveStatuses() {
        var r = TranscriptReducer()
        r.addOptimisticUser(clientTurnId: "c1", text: "ship it")
        r.apply(RunEvent(seq: 10, type: .user, payload: .object(["text": .string("ship it"),
                                                                 "clientTurnId": .string("c1")])))
        r.apply(RunEvent(seq: 11, type: .turnEnd, payload: .object(["status": .string("FAILED")])))
        XCTAssertEqual(r.state.items[0].asUser?.undelivered, false,
                       "this turn WAS delivered — the run failed afterwards, which the error row says")

        var live = TranscriptReducer()
        live.addOptimisticUser(clientTurnId: "c2", text: "still going")
        live.apply(RunEvent(seq: 10, type: .turnEnd, payload: .object(["status": .string("AWAITING_INPUT")])))
        XCTAssertEqual(live.state.items[0].asUser?.pending, true, "a live session's send is still on its way")
        XCTAssertEqual(live.state.items[0].asUser?.undelivered, false)
    }

    /// Regression (the reported iOS bug): a message sent mid-stream must NOT be spliced into the
    /// middle of the reply. The assistant keeps streaming after the send — the queued bubble stays
    /// apart in `state.queued`, and the open assistant bubble keeps growing in place, unsplit.
    func testQueuedSendDoesNotSplitStreamingReply() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .textDelta, payload: .object(["delta": .string("Working on ")])))
        r.addOptimisticUser(clientTurnId: "c1", text: "also do this", queued: true)
        r.apply(RunEvent(seq: 2, type: .textDelta, payload: .object(["delta": .string("it now.")])))

        XCTAssertEqual(r.state.items.count, 1, "one assistant bubble — not split around the send")
        XCTAssertEqual(r.state.items[0].asAssistant?.displayText, "Working on it now.")
        XCTAssertEqual(r.state.queued.map(\.text), ["also do this"], "the send waits after the transcript")
    }

    /// When the runner leases the queued turn, its durable `user` event (carrying the tagged server
    /// turnId) moves it out of `state.queued` into `items` as a real, correctly-ordered row.
    func testQueuedSendReconcilesIntoTranscriptWhenLeased() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .assistant, payload: .object(["text": .string("done")])))
        r.addOptimisticUser(clientTurnId: "c1", text: "next task", queued: true)
        r.setOptimisticTurnId(clientTurnId: "c1", turnId: "t9")   // from POST /turns response
        XCTAssertEqual(r.state.queued.count, 1)

        r.apply(RunEvent(seq: 2, type: .user, turnId: "t9",
                         payload: .object(["text": .string("next task")])))
        XCTAssertTrue(r.state.queued.isEmpty, "leased → removed from the queue")
        XCTAssertEqual(r.state.items.count, 2, "[assistant, user] in order")
        XCTAssertEqual(r.state.items.last?.asUser?.text, "next task")
        XCTAssertEqual(r.state.items.last?.asUser?.pending, false)
    }

    /// The same POST-vs-SSE race on the queued path: a mid-turn send whose turnId tag loses the race
    /// must still be pulled out of `state.queued` by its durable `user` event (matched on text),
    /// leaving one correctly-ordered row rather than a stuck "Queued" placeholder plus a duplicate.
    func testQueuedSendReconciledByTextWhenTurnIdRacesLate() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .assistant, payload: .object(["text": .string("on it")])))
        r.addOptimisticUser(clientTurnId: "c1", text: "next task", queued: true)
        XCTAssertEqual(r.state.queued.count, 1)

        // Durable event beats the POST response — queued bubble still untagged (turnId nil).
        r.apply(RunEvent(seq: 2, type: .user, turnId: "t9",
                         payload: .object(["text": .string("next task")])))
        XCTAssertTrue(r.state.queued.isEmpty, "leased by text match → removed from the queue")
        XCTAssertEqual(r.state.items.count, 2, "[assistant, user] — no duplicate")
        XCTAssertEqual(r.state.items.last?.asUser?.text, "next task")
        XCTAssertEqual(r.state.items.last?.asUser?.pending, false)
    }

    /// An interrupt drops queued follow-ups server-side, so the durable `interrupt` event clears the
    /// local queue too — otherwise a queued bubble would linger with no `user` event to reconcile it.
    func testInterruptClearsQueue() {
        var r = TranscriptReducer()
        r.addOptimisticUser(clientTurnId: "c1", text: "queued one", queued: true)
        XCTAssertEqual(r.state.queued.count, 1)
        r.apply(RunEvent(seq: 5, type: .interrupt, payload: .object([:])))
        XCTAssertTrue(r.state.queued.isEmpty)
    }

    /// The queued bubble's Cancel button withdraws one waiting message by id, leaving any other
    /// queued sends untouched (the server DELETE targets the same single turn). A lost race is a
    /// no-op: if the runner already leased it, its durable `user` event just lands normally, since
    /// `appendUser` finds nothing left in the queue to reconcile.
    func testRemoveQueuedWithdrawsOneWaitingMessage() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .textDelta, payload: .object(["delta": .string("working")])))
        r.addOptimisticUser(clientTurnId: "c1", text: "first queued", queued: true)
        r.addOptimisticUser(clientTurnId: "c2", text: "second queued", queued: true)
        let firstID = r.state.queued[0].id

        r.removeQueued(id: firstID)
        XCTAssertEqual(r.state.queued.map(\.text), ["second queued"], "only the targeted turn is withdrawn")
        XCTAssertEqual(r.state.items.count, 1, "the streaming reply is undisturbed")

        r.removeQueued(id: "not-a-real-id")   // unknown id → no-op
        XCTAssertEqual(r.state.queued.count, 1)
    }

    /// A queued message created on web has no `user` event yet. The native client's REST seed must
    /// materialize it as the same cancellable queued bubble it would have created optimistically.
    func testReconcileQueuedTurnsRestoresCrossClientQueue() {
        var r = TranscriptReducer()
        r.reconcileQueuedTurns([
            QueuedTurnInfo(
                turnId: "t-web", kind: "message", content: "continue the project",
                attachments: [.init(id: "att-1", mimeType: "image/png")]
            ),
        ], knownBefore: [])

        XCTAssertEqual(r.state.queued.count, 1)
        XCTAssertEqual(r.state.queued[0].text, "continue the project")
        XCTAssertEqual(r.state.queued[0].turnId, "t-web")
        XCTAssertEqual(r.state.queued[0].attachments.first?.mime, "image/png")
        XCTAssertTrue(r.state.queued[0].pending)
        XCTAssertTrue(r.state.queued[0].queued)
    }

    /// If the opening REST fetch crosses the local POST, adopt the optimistic bubble instead of
    /// appending a duplicate. A later authoritative snapshot also removes a turn withdrawn on web.
    func testReconcileQueuedTurnsDedupesOptimisticAndDropsRemoteWithdrawal() {
        var r = TranscriptReducer()
        r.addOptimisticUser(clientTurnId: "c-local", text: "same message", queued: true)
        let optimisticID = r.state.queued[0].id

        r.reconcileQueuedTurns([
            QueuedTurnInfo(turnId: "t-local", content: "same message"),
        ], knownBefore: [])
        XCTAssertEqual(r.state.queued.count, 1, "REST/POST race must not duplicate the bubble")
        XCTAssertEqual(r.state.queued[0].id, optimisticID, "stable local row identity is retained")
        XCTAssertEqual(r.state.queued[0].turnId, "t-local")

        r.reconcileQueuedTurns([], knownBefore: ["t-local"])
        XCTAssertTrue(r.state.queued.isEmpty, "a turn withdrawn on another client is removed")
    }

    /// A REST response that began before a local POST committed cannot disprove that untagged send,
    /// nor a server-backed row added after the fetch began. Both survive until a newer snapshot.
    func testReconcileQueuedTurnsPreservesRowsThatRacedSnapshot() {
        var r = TranscriptReducer()
        r.addOptimisticUser(clientTurnId: "c-race", text: "still posting", queued: true)
        r.addOptimisticUser(clientTurnId: "c-newer", text: "already posted", queued: true)
        r.setOptimisticTurnId(clientTurnId: "c-newer", turnId: "t-newer")

        r.reconcileQueuedTurns([], knownBefore: [])

        XCTAssertEqual(r.state.queued.map(\.text), ["still posting", "already posted"])
    }

    /// A queue snapshot can be taken just before the runner leases its row but arrive just after
    /// the durable `user` event. It must not resurrect a stale queued copy below the transcript.
    func testReconcileQueuedTurnsDoesNotResurrectAlreadyDeliveredTurn() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 8, type: .user, turnId: "t-leased",
                         payload: .object(["text": .string("now running")])))

        r.reconcileQueuedTurns([
            QueuedTurnInfo(turnId: "t-leased", content: "now running"),
        ], knownBefore: [])

        XCTAssertTrue(r.state.queued.isEmpty)
        XCTAssertEqual(r.state.items.count, 1)
    }

    /// A send that failed for good (retries exhausted) takes its optimistic bubble back down, from
    /// wherever it sits — a queued send waits in `state.queued`, an idle one is already in `items` —
    /// so a message that never reached the server doesn't read as delivered. The composer gets the
    /// text back instead (`ConsoleModel.send`).
    func testRemoveOptimisticUserDropsTheUndeliveredBubble() {
        var r = TranscriptReducer()
        r.addOptimisticUser(clientTurnId: "c1", text: "never landed")
        r.addOptimisticUser(clientTurnId: "c2", text: "queued, never landed", queued: true)

        r.removeOptimisticUser(clientTurnId: "c1")
        XCTAssertTrue(r.state.items.isEmpty, "the undelivered bubble is gone from the transcript")
        r.removeOptimisticUser(clientTurnId: "c2")
        XCTAssertTrue(r.state.queued.isEmpty, "…and from the queue")

        r.removeOptimisticUser(clientTurnId: "never-sent")   // unknown id → no-op
    }

    /// A bubble the durable `user` event already reconciled belongs to a turn that DID land — only
    /// the response to it was lost — so a late failure must leave it alone. (The replay's idempotent
    /// clientTurnId normally recovers that turn; this is the belt to that suspenders.)
    func testRemoveOptimisticUserKeepsAnAlreadyReconciledTurn() {
        var r = TranscriptReducer()
        r.addOptimisticUser(clientTurnId: "c1", text: "landed after all")
        r.apply(RunEvent(seq: 3, type: .user, payload: .object(["text": .string("landed after all"),
                                                                "clientTurnId": .string("c1")])))
        XCTAssertEqual(r.state.items[0].asUser?.pending, false)

        r.removeOptimisticUser(clientTurnId: "c1")
        XCTAssertEqual(r.state.items.count, 1, "a confirmed turn stays in the transcript")
    }

    /// Removing a bubble from the middle of the transcript must close the gap for the open-bubble
    /// cursors too (they're item INDICES): a failed send while another turn is still streaming would
    /// otherwise send the next delta into the wrong bubble.
    func testRemoveOptimisticUserKeepsStreamingCursorsAligned() {
        var r = TranscriptReducer()
        r.addOptimisticUser(clientTurnId: "c1", text: "this one fails")
        r.apply(RunEvent(seq: 1, type: .textDelta, payload: .object(["delta": .string("still ")])))

        r.removeOptimisticUser(clientTurnId: "c1")
        r.apply(RunEvent(seq: 2, type: .textDelta, payload: .object(["delta": .string("streaming")])))
        XCTAssertEqual(r.state.items.count, 1, "only the assistant bubble is left")
        XCTAssertEqual(r.state.items[0].asAssistant?.displayText, "still streaming")
    }

    // MARK: - taking a steer back

    /// A message written into the running turn (a steer), as its runner files it: `withdrawable`
    /// when its engine can drop it unread (claude), absent from a runner that cannot or predates it.
    private func steerEvent(_ seq: Int, turn: String, text: String = "use the other endpoint",
                            withdrawable: Bool? = true) -> RunEvent {
        var payload: [String: JSONValue] = ["text": .string(text), "steer": .bool(true),
                                            "delivery": .string("written")]
        if let withdrawable { payload["withdrawable"] = .bool(withdrawable) }
        return RunEvent(seq: seq, type: .user, turnId: turn, payload: .object(payload))
    }

    private func withdrawnEvent(_ seq: Int, turn: String) -> RunEvent {
        RunEvent(seq: seq, type: .userDelivery,
                 payload: .object(["turnId": .string(turn), "delivery": .string("withdrawn")]))
    }

    /// Whether a steer can be taken back is the runner's word on the steer's own durable `user`
    /// event, so the bubble holds it after a reload as well as live — and an idle send the server
    /// filed as a steer takes it when its echo reconciles the bubble. Nothing has read any of them
    /// yet, so each waits in the tray rather than the conversation (`unreadSteers`).
    func testASteerCarriesWhetherItsEngineCanDropItUnread() {
        var r = TranscriptReducer()
        r.apply(steerEvent(1, turn: "t1", text: "first"))
        r.apply(steerEvent(2, turn: "t2", text: "second", withdrawable: nil))
        r.apply(steerEvent(3, turn: "t3", text: "third", withdrawable: false))
        XCTAssertEqual(r.state.unreadSteers.map(\.withdrawable), [true, false, false])
        XCTAssertTrue(r.state.items.isEmpty)

        var sent = TranscriptReducer()
        sent.addOptimisticUser(clientTurnId: "c1", text: "use the other endpoint")
        sent.setOptimisticTurnId(clientTurnId: "c1", turnId: "t1", steer: true)
        sent.apply(steerEvent(4, turn: "t1"))
        XCTAssertTrue(sent.state.items.isEmpty, "the echo takes the bubble over rather than adding one")
        XCTAssertEqual(sent.state.unreadSteers.map(\.withdrawable), [true])
    }

    /// A steer the engine provably never read runs again as the ordinary message it would have been:
    /// no steer any more, and nothing to withdraw either — the queue's own rules apply to it now.
    func testASteerHandedBackAsAMessageIsNoLongerWithdrawable() throws {
        var r = TranscriptReducer()
        r.apply(steerEvent(1, turn: "t1"))
        r.apply(RunEvent(seq: 2, type: .userDelivery,
                         payload: .object(["turnId": .string("t1"), "delivery": .string("requeued")])))
        r.apply(RunEvent(seq: 3, type: .user, turnId: "t1", payload: .object([
            "text": .string("use the other endpoint"), "delivery": .string("enqueued"),
        ])))

        XCTAssertEqual(r.state.items.count, 1, "the same message, not a second copy of it")
        let bubble = try XCTUnwrap(r.state.items[0].asUser)
        XCTAssertFalse(bubble.steer)
        XCTAssertFalse(bubble.withdrawable)
    }

    /// The runner's word that the engine dropped a steer unread (`withdrawn`) takes its bubble out of
    /// the transcript — the agent never saw it, and its words went back to the composer that asked —
    /// while the reply it landed in streams on into the same bubble, the cursor closed over the gap.
    func testAWithdrawnSteerLeavesTheTranscriptAndTheReplyStreamsOn() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .user, turnId: "t0",
                         payload: .object(["text": .string("refactor the parser")])))
        r.apply(steerEvent(2, turn: "t1"))
        r.apply(RunEvent(seq: 0, type: .textDelta, payload: .object(["delta": .string("Renaming the ")])))

        r.apply(withdrawnEvent(3, turn: "t1"))
        r.apply(RunEvent(seq: 0, type: .textDelta, payload: .object(["delta": .string("widget.")])))

        XCTAssertEqual(r.state.items.compactMap(\.asUser).map(\.text), ["refactor the parser"])
        XCTAssertEqual(r.state.items.compactMap(\.asAssistant).map(\.displayText), ["Renaming the widget."])
    }

    /// A steer still drawn in the queued tail, or as the accepted head, its echo not in yet, is taken
    /// down there by the same word — and no other row moves.
    func testAWithdrawnSteerLeavesTheTailItIsDrawnIn() {
        var r = TranscriptReducer()
        r.reconcileQueuedTurns([
            QueuedTurnInfo(turnId: "t-head", kind: "message", content: "already taken", placement: "accepted"),
            QueuedTurnInfo(turnId: "t1", kind: "steer", content: "use the other endpoint"),
            QueuedTurnInfo(turnId: "t2", kind: "message", content: "and then deploy"),
        ], knownBefore: [])
        XCTAssertEqual(r.state.accepted.map(\.turnId), ["t-head"])
        XCTAssertEqual(r.state.queued.map(\.turnId), ["t1", "t2"])

        r.apply(withdrawnEvent(1, turn: "t1"))
        XCTAssertEqual(r.state.queued.map(\.turnId), ["t2"], "only the withdrawn steer leaves the queue")

        r.removeWithdrawnSteer(turnId: "t-head")
        XCTAssertTrue(r.state.accepted.isEmpty)
        XCTAssertEqual(r.state.queued.map(\.turnId), ["t2"])
    }

    /// The console that asked takes the bubble down the moment the server confirms
    /// (`removeWithdrawnSteer`), ahead of the runner's own word; that word then finds nothing left to
    /// remove. Either order is one removal, and a turn drawn nowhere changes nothing.
    func testRemovingAWithdrawnSteerAheadOfTheRunnersWordIsOneRemoval() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .user, turnId: "t0",
                         payload: .object(["text": .string("refactor the parser")])))
        r.apply(steerEvent(2, turn: "t1", text: "use the other endpoint"))
        r.apply(steerEvent(3, turn: "t2", text: "and keep the old one"))

        r.removeWithdrawnSteer(turnId: "t1")
        XCTAssertEqual(r.state.items.compactMap(\.asUser).map(\.text), ["refactor the parser"])
        XCTAssertEqual(r.state.unreadSteers.map(\.text), ["and keep the old one"])

        r.apply(withdrawnEvent(4, turn: "t1"))
        r.removeWithdrawnSteer(turnId: "never-drawn")
        XCTAssertEqual(r.state.items.compactMap(\.asUser).map(\.text), ["refactor the parser"])
        XCTAssertEqual(r.state.unreadSteers.map(\.text), ["and keep the old one"])
    }

    /// A snapshot keeps whether a steer can be withdrawn, and one written before the flag existed
    /// still rehydrates — as not withdrawable, which offers nothing the runner never said it could do.
    func testWithdrawableSurvivesASnapshotAndAnOlderSnapshotDecodesWithoutIt() throws {
        let bubble = UserBubble(id: "u1", text: "use the other endpoint", turnId: "t1", pending: false,
                                steer: true, delivery: "written", withdrawable: true)
        XCTAssertEqual(try JSONDecoder().decode(UserBubble.self, from: JSONEncoder().encode(bubble)), bubble)

        let older = try JSONDecoder().decode(UserBubble.self,
                                             from: Data(#"{"id":"u1","text":"hi","steer":true}"#.utf8))
        XCTAssertTrue(older.steer)
        XCTAssertFalse(older.withdrawable)
    }

    /// The durable `user` event carries `attachments` ([{id,mime,name}]) and a `ts` — both must
    /// land on the bubble so it can render image thumbnails / file chips and a relative time
    /// (web parity; the runner echoes `attachments`, not `attachmentIds`).
    func testUserEventParsesAttachmentsAndTimestamp() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 7, type: .user, ts: "2026-06-26T10:00:00Z",
                         payload: .object([
                            "text": .string("look at this"),
                            "attachments": .array([
                                .object(["id": .string("att1"), "mime": .string("image/png"), "name": .string("a.png")]),
                                .object(["id": .string("att2"), "mime": .string("application/pdf")]),
                                .object(["mime": .string("image/png")]),   // no id → dropped
                            ]),
                         ])))
        let bubble = r.state.items[0].asUser
        XCTAssertEqual(bubble?.attachments.map(\.id), ["att1", "att2"])
        XCTAssertEqual(bubble?.attachments.first?.mime, "image/png")
        XCTAssertEqual(bubble?.attachments.first?.isImage, true)
        XCTAssertEqual(bubble?.attachments.last?.isImage, false)   // application/pdf
        XCTAssertEqual(bubble?.ts, "2026-06-26T10:00:00Z")
    }

    /// A send guessed idle that the server `queued` (a turn was in flight that this end's status had
    /// not caught up with) leaves the transcript for the queued tail: "Queued" with a Cancel, not
    /// "Sending…" until its turn comes. Web parity: the receipt's placement alone decides.
    func testServerQueuedPlacementMovesInlineSendToQueue() {
        var r = TranscriptReducer()
        r.addOptimisticUser(clientTurnId: "c1", text: "hi")
        r.setOptimisticTurnId(clientTurnId: "c1", turnId: "t1", placement: "queued")
        XCTAssertTrue(r.state.items.isEmpty)
        XCTAssertEqual(r.state.queued.count, 1)
        XCTAssertEqual(r.state.queued[0].turnId, "t1")
        XCTAssertEqual(r.state.queued[0].queued, true)
        XCTAssertEqual(r.state.queued[0].pending, true)
    }

    /// A send the server accepted is stamped with when it was accepted, the time its bubble shows until
    /// the echo brings the runner's own, rather than "Sending…" (web: `acceptedAt`).
    func testAnAcceptedSendIsStampedWithItsAcceptance() {
        var r = TranscriptReducer()
        r.addOptimisticUser(clientTurnId: "c1", text: "hi")
        r.setOptimisticTurnId(clientTurnId: "c1", turnId: "t1", placement: "accepted",
                              acceptedAt: "2026-11-16T12:00:00Z")
        XCTAssertEqual(r.state.items[0].asUser?.ts, "2026-11-16T12:00:00Z")
        XCTAssertEqual(r.state.items[0].asUser?.pending, true)
    }

    /// A first message held for its translation comes back `queued` with nothing ahead of it: that is
    /// the translation hold, not a place in the queue, so it stays in the conversation (web parity).
    func testTranslationHeldSendStaysInlineDespiteQueuedPlacement() {
        var r = TranscriptReducer()
        r.addOptimisticUser(clientTurnId: "c1", text: "先给我效果图")
        r.setOptimisticTurnId(clientTurnId: "c1", turnId: "t1",
                              translation: TurnTranslation(state: .translating, from: .zhHans, original: "先给我效果图"),
                              placement: "queued")
        XCTAssertTrue(r.state.queued.isEmpty)
        XCTAssertEqual(r.state.items.count, 1)
        XCTAssertEqual(r.state.items[0].asUser?.turnId, "t1")
        XCTAssertEqual(r.state.items[0].asUser?.queued, false)
    }

    /// Translated while the runner is full: the listing says DONE long before the runner's echo can,
    /// and the bubble kept in the conversation drops its "Translating…" chip and adopts the
    /// translated English `content` so bilingual / "Show original" do not repeat the original words.
    func testHeldSendTakesTheListingsTranslationBeforeItsEcho() {
        var r = TranscriptReducer()
        r.addOptimisticUser(clientTurnId: "c1", text: "先给我效果图")
        r.setOptimisticTurnId(clientTurnId: "c1", turnId: "t1",
                              translation: TurnTranslation(state: .translating, from: .zhHans, original: "先给我效果图"),
                              placement: "queued")
        let done: JSONValue = .object([
            "state": .string("DONE"), "from": .string("zh-Hans"), "original": .string("先给我效果图"),
        ])
        r.reconcileQueuedTurns([
            QueuedTurnInfo(turnId: "t1", kind: "message", content: "Show me the mockup first",
                           placement: "accepted", translation: done),
        ], knownBefore: r.state.listedTurnIDs)
        XCTAssertEqual(r.state.items.count, 1)
        let bubble = r.state.items[0].asUser
        XCTAssertEqual(bubble?.translation?.state, .done)
        XCTAssertEqual(bubble?.text, "Show me the mockup first", "adopts the translated text so bilingual does not repeat the original")
        XCTAssertEqual(SessionTranslation.shownUserText(bubble?.text ?? "", bubble?.translation, flipped: false), "先给我效果图")
        XCTAssertEqual(SessionTranslation.userEnglish(bubble?.text ?? "", bubble?.translation, bilingual: true), "Show me the mockup first")
        XCTAssertEqual(bubble?.pending, true, "still waiting on its echo")
        XCTAssertTrue(r.state.queued.isEmpty && r.state.accepted.isEmpty, "drawn once")
    }

    /// The other way round: a send guessed queued that the server `accepted` is delivered now, so it
    /// is drawn inline and offers no Cancel.
    func testServerAcceptedPlacementMovesQueuedSendInline() {
        var r = TranscriptReducer()
        r.addOptimisticUser(clientTurnId: "c1", text: "hi", queued: true)
        r.setOptimisticTurnId(clientTurnId: "c1", turnId: "t1", placement: "accepted")
        XCTAssertTrue(r.state.queued.isEmpty)
        XCTAssertEqual(r.state.items.count, 1)
        XCTAssertEqual(r.state.items[0].asUser?.turnId, "t1")
        XCTAssertEqual(r.state.items[0].asUser?.queued, false)
    }

    /// An optimistic image bubble (id-only, mime unknown) reconciles to the durable event, which
    /// supplies the real mime + a timestamp — without duplicating the bubble.
    func testOptimisticBubbleAdoptsDurableAttachmentsAndTs() {
        var r = TranscriptReducer()
        r.addOptimisticUser(clientTurnId: "c1", text: "see screenshot",
                            attachments: [TurnAttachment(id: "att1")])
        r.setOptimisticTurnId(clientTurnId: "c1", turnId: "t1")
        XCTAssertNil(r.state.items[0].asUser?.attachments.first?.mime)
        XCTAssertEqual(r.state.items[0].asUser?.attachments.first?.isImage, true)   // unknown mime ⇒ image

        r.apply(RunEvent(seq: 9, type: .user, ts: "2026-06-26T12:00:00Z", turnId: "t1",
                         payload: .object([
                            "text": .string("see screenshot"),
                            "attachments": .array([
                                .object(["id": .string("att1"), "mime": .string("image/jpeg")]),
                            ]),
                         ])))
        XCTAssertEqual(r.state.items.count, 1, "reconcile, not duplicate")
        XCTAssertEqual(r.state.items[0].asUser?.pending, false)
        XCTAssertEqual(r.state.items[0].asUser?.attachments.first?.mime, "image/jpeg")
        XCTAssertEqual(r.state.items[0].asUser?.ts, "2026-06-26T12:00:00Z")
    }

    func testTextDeltaWithoutDurableFinalizeStillRenders() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 0, type: .textDelta, payload: .object(["delta": .string("partial ")])))
        r.apply(RunEvent(seq: 0, type: .textDelta, payload: .object(["delta": .string("answer")])))
        r.apply(RunEvent(seq: 5, type: .turnEnd, payload: .object(["status": .string("AWAITING_INPUT")])))
        XCTAssertEqual(r.state.items.count, 1)
        XCTAssertEqual(r.state.items[0].asAssistant?.displayText, "partial answer")
    }

    /// A live AskUserQuestion nudge carries its questions nested under `input` (the control plane
    /// sends `{id, toolName, input, toolUseId}`). It must classify as `.question` so the form
    /// renders — not as a generic `.tool` allow/deny — and `input` must still parse the questions.
    func testLiveAskUserQuestionClassifiesAsQuestion() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 0, type: .approvalRequest, payload: .object([
            "id": .string("ap-q"),
            "toolName": .string("AskUserQuestion"),
            "input": .object(["questions": .array([
                .object(["question": .string("Which DB?"),
                         "options": .array([.object(["label": .string("Postgres")])])]),
            ])]),
        ])))
        XCTAssertEqual(r.state.pendingApprovals.count, 1)
        let appr = r.state.pendingApprovals[0]
        XCTAssertEqual(appr.kind, .question)
        XCTAssertEqual(appr.toolName, "AskUserQuestion")
        XCTAssertEqual(appr.input.map { Approvals.parseQuestions(from: $0) }?.first?.question, "Which DB?")
    }

    /// Reconciling durable approvals (the REST source of truth) against local state: a listed
    /// approval already folded in from a live nudge isn't duplicated, a newly listed one is added,
    /// and a human decision removes one optimistically.
    func testReconcileAddsAndDedupes() {
        var r = TranscriptReducer()
        // A live nudge already folded in for ap1.
        r.apply(RunEvent(seq: 0, type: .approvalRequest, payload: .object([
            "id": .string("ap1"), "toolName": .string("Bash"),
            "input": .object(["command": .string("ls")])])))

        r.reconcileApprovals([
            PendingApproval(id: "ap1", kind: .tool, toolName: "Bash", input: nil),         // dup → skipped
            PendingApproval(id: "ap2", kind: .question, toolName: "AskUserQuestion", input: nil),
        ], knownBefore: ["ap1"])
        XCTAssertEqual(r.state.pendingApprovals.map(\.id), ["ap1", "ap2"], "ap1 not duplicated")

        r.removeApproval(id: "ap2")
        XCTAssertEqual(r.state.pendingApprovals.map(\.id), ["ap1"])
    }

    /// The reported bug: a card answered on the web client while this client was disconnected must
    /// disappear on reconnect. Its seq-0 `approval_resolved` is never replayed, so the durable REST
    /// list (which no longer includes it) is the only signal — reconciling against it drops the card,
    /// because it was known before the fetch yet is absent from the authoritative list.
    func testReconcileDropsApprovalResolvedElsewhere() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 0, type: .approvalRequest, payload: .object([
            "id": .string("ap-web"), "toolName": .string("AskUserQuestion"),
            "input": .object(["questions": .array([])])])))
        XCTAssertEqual(r.state.pendingApprovals.map(\.id), ["ap-web"])

        // Reconnect: GET /approvals returns empty (it was answered on web).
        r.reconcileApprovals([], knownBefore: ["ap-web"])
        XCTAssertTrue(r.state.pendingApprovals.isEmpty, "card resolved on web is cleared on reconnect")
    }

    /// Race safety: a live `approval_request` that folds in *during* the REST fetch (so its id isn't
    /// in the pre-fetch `knownBefore` snapshot) must survive reconciliation even though the older REST
    /// snapshot predates it — otherwise a freshly-arrived prompt would be clobbered on every reconnect.
    func testReconcileKeepsLiveNudgeThatRacedTheFetch() {
        var r = TranscriptReducer()
        // A nudge for ap-live arrives while the (empty) REST fetch is in flight.
        r.apply(RunEvent(seq: 0, type: .approvalRequest, payload: .object([
            "id": .string("ap-live"), "toolName": .string("Bash"),
            "input": .object(["command": .string("ls")])])))

        // The REST snapshot (taken before ap-live existed) is empty, and knownBefore predates it too.
        r.reconcileApprovals([], knownBefore: [])
        XCTAssertEqual(r.state.pendingApprovals.map(\.id), ["ap-live"], "concurrent live nudge preserved")
    }

    // MARK: - tail-first initial load (the "reopened session shows no reply" fix)

    /// The server's `/events/page` JSON decodes into `EventPage`, and folding that page — which
    /// starts mid-conversation (its first event is an orphan `tool_result` whose `tool_use` is on
    /// an earlier page) — still reconstructs the recent assistant reply and advances the status.
    /// This is the contract `ConsoleModel.run()` relies on to paint a reopened session at its latest
    /// message instead of replaying the whole history over SSE.
    func testFoldsTailPageWithOrphanBoundaryEvent() throws {
        let json = """
        { "hasMore": true, "events": [
          { "seq": 840, "type": "tool_result", "payload": { "toolUseId": "old", "content": "..." } },
          { "seq": 841, "type": "assistant", "payload": { "text": "侦察回来了。" } },
          { "seq": 842, "type": "turn_end", "payload": { "status": "AWAITING_INPUT" } }
        ] }
        """
        let page = try JSONDecoder().decode(EventPage.self, from: Data(json.utf8))
        XCTAssertTrue(page.hasMore)
        XCTAssertEqual(page.events.count, 3)

        var r = TranscriptReducer()
        for ev in page.events { r.apply(ev) }
        let s = r.state

        // The orphan tool_result folds to nothing; the assistant reply renders; status advances.
        XCTAssertEqual(s.items.compactMap(\.asAssistant).map(\.text), ["侦察回来了。"])
        XCTAssertEqual(s.status, .awaitingInput)
        // maxSeq is the tail's high-water mark, so the follow-on SSE resumes from seq > 842.
        XCTAssertEqual(s.maxSeq, 842)
    }

    // MARK: - scroll-up history paging (prependOlder — the "can't reach the top" fix)

    /// A call whose result is in the window loaded first and whose `tool_use` is in an older page:
    /// paging the call in settles it with that result, instead of leaving it "running" for good.
    func testAnOlderPageSettlesACallWhoseResultTheWindowAlreadyHad() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 5, type: .toolResult, payload: .object(["toolUseId": .string("t1"),
                                                                     "content": .string("a.txt")])))
        r.apply(RunEvent(seq: 6, type: .assistant, payload: .object(["text": .string("Done.")])))
        r.prependOlder(EventPage(events: [
            RunEvent(seq: 4, type: .toolUse, payload: .object(["toolUseId": .string("t1"), "name": .string("Bash"),
                                                               "input": .object(["command": .string("ls")])])),
        ], hasMore: false))

        guard case .toolCall(let card) = r.state.items.first else { return XCTFail("the call comes first") }
        XCTAssertEqual(card.status, .ok)
        XCTAssertEqual(card.result, "a.txt")
        XCTAssertEqual(card.resultSeq, 5)
    }

    func testApplyTailPageTracksHistoryWindow() {
        var r = TranscriptReducer()
        r.applyTailPage(EventPage(events: [
            RunEvent(seq: 41, type: .user, payload: .object(["text": .string("hi")])),
            RunEvent(seq: 42, type: .assistant, payload: .object(["text": .string("hello")])),
        ], hasMore: true))
        XCTAssertEqual(r.state.oldestSeq, 41, "low-water mark = the before= cursor for scroll-up")
        XCTAssertEqual(r.state.maxSeq, 42)
        XCTAssertTrue(r.state.hasMoreOlder)
    }

    /// Rolling deployment compatibility: the runner learned `tool_output` just before the API
    /// learned not to persist it. A page made entirely of those legacy rows has no transcript item,
    /// but it still has a real server position. Both cursors must advance so SSE skips the polluted
    /// tail and the load-older row can page past it instead of spinning with `oldestSeq == nil`.
    func testLegacyPersistedToolOutputPageStillAdvancesHistoryCursors() {
        var r = TranscriptReducer()
        r.applyTailPage(EventPage(events: [
            RunEvent(seq: 1814, type: .toolOutput,
                     payload: .object(["toolUseId": .string("shell"), "content": .string("a")])),
            RunEvent(seq: 2013, type: .toolOutput,
                     payload: .object(["toolUseId": .string("shell"), "content": .string("b")])),
        ], hasMore: true))

        XCTAssertTrue(r.state.items.isEmpty, "live snapshots never become transcript history")
        XCTAssertEqual(r.state.maxSeq, 2013, "SSE resumes after the persisted polluted tail")
        XCTAssertEqual(r.state.oldestSeq, 1814, "load-older has a cursor it can consume")
        XCTAssertTrue(r.state.hasMoreOlder)

        r.prependOlder(EventPage(events: [
            RunEvent(seq: 1614, type: .toolOutput,
                     payload: .object(["toolUseId": .string("shell"), "content": .string("older")])),
        ], hasMore: true))
        XCTAssertEqual(r.state.oldestSeq, 1614, "an all-live-only page still moves paging onward")
        XCTAssertEqual(r.state.maxSeq, 2013, "older paging never moves the replay high-water back")
    }

    func testTailPageWithoutAPersistedCursorCannotOfferLoadOlder() {
        var r = TranscriptReducer()
        r.applyTailPage(EventPage(events: [
            RunEvent(seq: 0, type: .approvalRequest),
            RunEvent(seq: RunEvent.sentinelSeq, type: .status,
                     payload: .object(["status": .string("FAILED")])),
        ], hasMore: true))

        XCTAssertNil(r.state.oldestSeq)
        XCTAssertFalse(r.state.hasMoreOlder, "never render a spinner whose before= cursor is nil")
    }

    /// Every tail page failed (an apiserver restart), so the stream's cursor-less replay filled the
    /// window, starting mid-conversation. Its first event is the older edge, with history above it;
    /// the window used to say "nothing older" and the transcript stopped there for good.
    func testCursorlessReplayStartingMidConversationOffersOlderHistory() {
        var r = TranscriptReducer()
        r.expectReplayToSetOlderEdge()
        r.apply(RunEvent(seq: 435, type: .user, payload: .object(["text": .string("mid question")])))
        r.apply(RunEvent(seq: 436, type: .assistant, payload: .object(["text": .string("mid reply")])))
        XCTAssertEqual(r.state.oldestSeq, 435)
        XCTAssertTrue(r.state.hasMoreOlder, "events 1–434 are on the server")

        r.prependOlder(EventPage(events: [
            RunEvent(seq: 1, type: .user, payload: .object(["text": .string("first question")])),
        ], hasMore: false))
        XCTAssertEqual(r.state.items.first?.asUser?.text, "first question")
        XCTAssertFalse(r.state.hasMoreOlder)
    }

    func testCursorlessReplayFromTheFirstEventHasNothingOlder() {
        var r = TranscriptReducer()
        r.expectReplayToSetOlderEdge()
        r.apply(RunEvent(seq: 1, type: .user, payload: .object(["text": .string("first question")])))
        XCTAssertFalse(r.state.hasMoreOlder, "a new session's replay starts at its beginning")
    }

    func testATailPageDecidesTheEdgeEvenAfterAReplayWasExpected() {
        var r = TranscriptReducer()
        r.expectReplayToSetOlderEdge()
        r.applyTailPage(EventPage(events: [
            RunEvent(seq: 41, type: .user, payload: .object(["text": .string("hi")])),
        ], hasMore: false))
        r.apply(RunEvent(seq: 42, type: .assistant, payload: .object(["text": .string("hello")])))
        XCTAssertFalse(r.state.hasMoreOlder, "the page said history starts here")
    }

    /// A snapshot the replay path wrote before the fix: a window from seq 35 claiming nothing older.
    func testARestoredWindowThatStartsLateReopensItsOlderEdge() throws {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 35, type: .user, payload: .object(["text": .string("late start")])))
        XCTAssertFalse(r.state.hasMoreOlder)
        var restored = try JSONDecoder().decode(TranscriptReducer.self, from: JSONEncoder().encode(r))
        restored.reopenUnsettledOlderEdge()
        XCTAssertTrue(restored.state.hasMoreOlder)

        var complete = TranscriptReducer()
        complete.apply(RunEvent(seq: 1, type: .user, payload: .object(["text": .string("first")])))
        complete.reopenUnsettledOlderEdge()
        XCTAssertFalse(complete.state.hasMoreOlder, "a window holding the first event is whole")
    }

    func testPrependOlderGraftsHistoryInFront() {
        var r = TranscriptReducer()
        r.applyTailPage(EventPage(events: [
            RunEvent(seq: 41, type: .user, payload: .object(["text": .string("latest question")])),
            RunEvent(seq: 42, type: .assistant, payload: .object(["text": .string("latest reply")])),
        ], hasMore: true))

        r.prependOlder(EventPage(events: [
            RunEvent(seq: 1, type: .user, payload: .object(["text": .string("first question")])),
            RunEvent(seq: 2, type: .assistant, payload: .object(["text": .string("first reply")])),
            RunEvent(seq: 3, type: .toolUse, payload: .object(["toolUseId": .string("t9"),
                                                               "name": .string("Bash"),
                                                               "input": .object(["command": .string("ls")])])),
            RunEvent(seq: 4, type: .toolResult, payload: .object(["toolUseId": .string("t9"),
                                                                  "content": .string("a.txt")])),
        ], hasMore: false))

        XCTAssertEqual(r.state.items.count, 5)
        XCTAssertEqual(r.state.items.first?.asUser?.text, "first question", "history grafts in front")
        XCTAssertEqual(r.state.items.last?.asAssistant?.text, "latest reply", "window tail untouched")
        XCTAssertEqual(r.state.items[2].asTool?.status, .ok, "a tool pair inside the page folds normally")
        XCTAssertEqual(r.state.oldestSeq, 1, "cursor moved back to the page's first event")
        XCTAssertEqual(r.state.maxSeq, 42, "high-water mark keeps the live window's")
        XCTAssertFalse(r.state.hasMoreOlder, "the page said history starts here")
        XCTAssertEqual(Set(r.state.items.map(\.id)).count, r.state.items.count,
                       "prepended synthetic ids must not collide with the parent's")
    }

    func testPrependOlderDiscardsHistoricalSideEffects() {
        var r = TranscriptReducer()
        r.applyTailPage(EventPage(events: [
            RunEvent(seq: 41, type: .user, payload: .object(["text": .string("latest")])),
        ], hasMore: true))
        r.apply(RunEvent(seq: 50, type: .status, payload: .object(["status": .string("RUNNING")])))

        r.prependOlder(EventPage(events: [
            RunEvent(seq: 4, type: .user, payload: .object(["text": .string("earlier")])),
            RunEvent(seq: 5, type: .turnEnd, payload: .object(["status": .string("AWAITING_INPUT")])),
            RunEvent(seq: 6, type: .backgroundTask, payload: .object(["shellId": .string("bg9"),
                                                                      "status": .string("running")])),
        ], hasMore: true))

        XCTAssertEqual(r.state.status, .running, "a historical turn_end must not clobber the live status")
        XCTAssertTrue(r.state.background.isEmpty, "a historical background task must not resurrect the tray")
        XCTAssertEqual(r.state.items.compactMap { $0.asUser?.text }, ["earlier", "latest"])
        XCTAssertTrue(r.state.hasMoreOlder)
    }

    /// The open-bubble cursors are item indices; the graft must shift them or the next delta
    /// streams into a PREPENDED bubble (and the finalize overwrites it).
    func testPrependOlderShiftsOpenStreamingCursor() {
        var r = TranscriptReducer()
        r.applyTailPage(EventPage(events: [
            RunEvent(seq: 41, type: .user, payload: .object(["text": .string("question")])),
        ], hasMore: true))
        r.apply(RunEvent(seq: 0, type: .textDelta, payload: .object(["delta": .string("Hel")])))

        r.prependOlder(EventPage(events: [
            RunEvent(seq: 1, type: .user, payload: .object(["text": .string("old question")])),
            RunEvent(seq: 2, type: .assistant, payload: .object(["text": .string("old reply")])),
        ], hasMore: false))

        r.apply(RunEvent(seq: 0, type: .textDelta, payload: .object(["delta": .string("lo")])))
        r.apply(RunEvent(seq: 42, type: .assistant, payload: .object(["text": .string("Hello")])))

        XCTAssertEqual(r.state.items.count, 4, "user + assistant + user + ONE live bubble")
        XCTAssertEqual(r.state.items[1].asAssistant?.text, "old reply", "prepended bubble untouched")
        XCTAssertEqual(r.state.items.last?.asAssistant?.text, "Hello",
                       "the post-graft delta streams into the live bubble, not a prepended one")
    }

    func testPrependOlderDedupsAlreadyLoadedSeqs() {
        var r = TranscriptReducer()
        r.applyTailPage(EventPage(events: [
            RunEvent(seq: 41, type: .user, payload: .object(["text": .string("latest")])),
        ], hasMore: true))
        r.prependOlder(EventPage(events: [
            RunEvent(seq: 40, type: .user, payload: .object(["text": .string("fresh older")])),
            RunEvent(seq: 41, type: .user, payload: .object(["text": .string("latest")])),   // overlap: already loaded
        ], hasMore: false))
        XCTAssertEqual(r.state.items.compactMap { $0.asUser?.text }, ["fresh older", "latest"])
        XCTAssertEqual(r.state.oldestSeq, 40)
    }

    func testPrependOlderEmptyPageStopsPaging() {
        var r = TranscriptReducer()
        r.applyTailPage(EventPage(events: [
            RunEvent(seq: 41, type: .user, payload: .object(["text": .string("latest")])),
        ], hasMore: true))
        XCTAssertTrue(r.state.hasMoreOlder)

        r.prependOlder(EventPage(events: [], hasMore: true))
        XCTAssertFalse(r.state.hasMoreOlder, "an empty page can't advance the cursor — stop, don't loop")
        XCTAssertEqual(r.state.items.count, 1)
        XCTAssertEqual(r.state.oldestSeq, 41)
    }

    /// A page can end mid-tool-call (its result was folded — unmatched — before this page loaded,
    /// or hasn't happened yet). The grafted card stays running; a result that arrives AFTER the
    /// graft must close it, because closeTool scans all items including prepended ones.
    func testLiveResultClosesGraftedRunningCard() {
        var r = TranscriptReducer()
        r.applyTailPage(EventPage(events: [
            RunEvent(seq: 41, type: .assistant, payload: .object(["text": .string("working…")])),
        ], hasMore: true))
        r.prependOlder(EventPage(events: [
            RunEvent(seq: 40, type: .toolUse, payload: .object(["toolUseId": .string("t1"),
                                                                "name": .string("Bash"),
                                                                "input": .object(["command": .string("sleep 99")])])),
        ], hasMore: false))
        XCTAssertEqual(r.state.items.first?.asTool?.status, .running)

        r.apply(RunEvent(seq: 42, type: .toolResult, payload: .object(["toolUseId": .string("t1"),
                                                                       "content": .string("done")])))
        XCTAssertEqual(r.state.items.first?.asTool?.status, .ok)
    }

    // MARK: - in-memory window cap (trimOlder — the "items only ever grew" fix)

    /// One assistant bubble per seq, so item count and seq line up and a trim boundary is readable.
    private func replies(_ seqs: ClosedRange<Int>) -> [RunEvent] {
        seqs.map { RunEvent(seq: $0, type: .assistant, payload: .object(["text": .string("m\($0)")])) }
    }

    func testTrimOlderKeepsTheNewestItemsAndMovesTheCursorForward() {
        var r = TranscriptReducer()
        r.applyTailPage(EventPage(events: replies(1...50), hasMore: false))
        XCTAssertEqual(r.state.oldestSeq, 1)
        XCTAssertFalse(r.state.hasMoreOlder, "the page said history starts here")

        XCTAssertTrue(r.trimOlder(keeping: 20))
        XCTAssertEqual(r.state.items.count, 20)
        XCTAssertEqual(r.state.items.first?.asAssistant?.text, "m31")
        XCTAssertEqual(r.state.items.last?.asAssistant?.text, "m50", "the live tail is never touched")
        XCTAssertEqual(r.state.oldestSeq, 31, "the cursor names the oldest seq STILL IN MEMORY")
        XCTAssertTrue(r.state.hasMoreOlder, "what we dropped is now history to page back in")
        XCTAssertEqual(r.state.maxSeq, 50, "the reconnect cursor must not move")
    }

    func testTrimOlderIsANoOpUntilTheWindowPassesMaxPlusSlack() {
        var r = TranscriptReducer()
        r.applyTailPage(EventPage(events: replies(1...30), hasMore: false))

        XCTAssertFalse(r.trimOlder(keeping: 20, slack: 10), "30 items is exactly 20 + 10 — not yet")
        XCTAssertEqual(r.state.items.count, 30)
        XCTAssertEqual(r.state.oldestSeq, 1)
        XCTAssertFalse(r.state.hasMoreOlder, "a no-op trim must not invent history")

        r.apply(RunEvent(seq: 31, type: .assistant, payload: .object(["text": .string("m31")])))
        XCTAssertTrue(r.trimOlder(keeping: 20, slack: 10), "31 items > 30 — trim back to 20")
        XCTAssertEqual(r.state.items.count, 20,
                       "the slack is hysteresis before the next trim, not a second ceiling")
    }

    /// The whole point of the cap: what it drops must come back on scroll-up, in order, exactly
    /// once. This is the chain that breaks if the trimmed seqs are left in the dedup set —
    /// `prependOlder` would filter the page to nothing and skip the region for good.
    func testTrimmedHistoryPagesBackInWithoutHolesOrDuplicates() {
        var r = TranscriptReducer()
        r.applyTailPage(EventPage(events: replies(1...50), hasMore: false))
        r.trimOlder(keeping: 20)                     // seqs 1…30 dropped, cursor at 31

        // The scroll-up fetch the transcript would make: `before=oldestSeq`, newest-page-first.
        XCTAssertEqual(r.state.oldestSeq, 31)
        r.prependOlder(EventPage(events: replies(21...30), hasMore: true))
        XCTAssertEqual(r.state.items.count, 30)
        XCTAssertEqual(r.state.items.map { $0.asAssistant?.text },
                       (21...50).map { "m\($0)" }, "the dropped page grafts back, in order")
        XCTAssertEqual(r.state.oldestSeq, 21)
        XCTAssertEqual(Set(r.state.items.map(\.id)).count, 30, "no id collisions with the live window")

        // And again, all the way to the top.
        r.prependOlder(EventPage(events: replies(1...20), hasMore: false))
        XCTAssertEqual(r.state.items.map { $0.asAssistant?.text }, (1...50).map { "m\($0)" })
        XCTAssertEqual(r.state.oldestSeq, 1)
        XCTAssertFalse(r.state.hasMoreOlder, "back at the start of the session")
        XCTAssertEqual(r.state.maxSeq, 50)
    }

    /// A page that overlaps the retained window (the server handed back one row too many) must still
    /// be deduped — trimming `seen` below the cursor must not open a duplicate above it.
    func testPageOverlappingTheRetainedWindowIsStillDeduped() {
        var r = TranscriptReducer()
        r.applyTailPage(EventPage(events: replies(1...50), hasMore: false))
        r.trimOlder(keeping: 20)                     // cursor at 31

        r.prependOlder(EventPage(events: replies(28...35), hasMore: true))
        XCTAssertEqual(r.state.items.map { $0.asAssistant?.text }, (28...50).map { "m\($0)" },
                       "31…35 were already on screen and must not fold a second time")
    }

    /// Both open-bubble cursors are item INDICES. A trim that cut into (or past) the bubble a
    /// `text_delta` is still streaming into would send the next delta somewhere else entirely.
    func testTrimOlderNeverCutsIntoTheOpenStreamingBubble() {
        var r = TranscriptReducer()
        r.applyTailPage(EventPage(events: replies(1...50), hasMore: false))
        r.apply(RunEvent(seq: 0, type: .textDelta, payload: .object(["delta": .string("Hel")])))
        XCTAssertEqual(r.state.items.count, 51)

        XCTAssertTrue(r.trimOlder(keeping: 20))
        r.apply(RunEvent(seq: 0, type: .textDelta, payload: .object(["delta": .string("lo")])))
        r.apply(RunEvent(seq: 51, type: .assistant, payload: .object(["text": .string("Hello")])))
        XCTAssertEqual(r.state.items.count, 20, "the live bubble finalized in place, no second copy")
        XCTAssertEqual(r.state.items.last?.asAssistant?.text, "Hello")

        // Defensive half: an open block sitting BELOW the cut leaves nothing safe to drop, so the
        // window is left alone rather than trimmed to a cursor that would strand it.
        var s = TranscriptReducer()
        s.apply(RunEvent(seq: 0, type: .thinkingDelta, payload: .object(["delta": .string("hmm")])))
        s.apply(RunEvent(seq: 0, type: .textDelta, payload: .object(["delta": .string("Hi")])))
        for ev in replies(1...10) { s.apply(ev) }
        XCTAssertFalse(s.trimOlder(keeping: 2), "the open thinking block is item 0 — don't cut past it")
        XCTAssertEqual(s.state.items.count, 11)
        XCTAssertEqual(s.state.oldestSeq, 1, "a refused trim leaves the cursor where it was")
    }

    /// The cursor has to name a row that survived. A user bubble carries no seq of its own, so the
    /// split walks forward to the first row that does rather than guessing a `before=` value.
    func testTrimOlderSplitsAtARowThatCarriesASeq() {
        var r = TranscriptReducer()
        var events = replies(1...20)
        events.append(RunEvent(seq: 21, type: .user, payload: .object(["text": .string("and now?")])))
        events.append(contentsOf: replies(22...24))
        r.applyTailPage(EventPage(events: events, hasMore: false))
        XCTAssertEqual(r.state.items.count, 24)

        // A nominal split of 20 lands on the seq-less user bubble; it moves to the reply after it.
        XCTAssertTrue(r.trimOlder(keeping: 4))
        XCTAssertEqual(r.state.oldestSeq, 22)
        XCTAssertEqual(r.state.items.count, 3, "the user bubble went with the seq it can't name")
        XCTAssertEqual(r.state.items.first?.asAssistant?.text, "m22")
        // …and paging back returns it, because seq 21 left the dedup set with everything below 22.
        r.prependOlder(EventPage(events: [events[20]], hasMore: true))
        XCTAssertEqual(r.state.items.first?.asUser?.text, "and now?")
    }

    /// The server's authoritative list (GET .../background) is seeded via `seedBackground`. It must
    /// (1) surface shells the loaded window never held, (2) recover an agent shell's output that the
    /// live (broadcast-only) tail never persisted, and (3) NOT clobber the fresher live output/state of
    /// a shell the reducer already tracks — only advance a still-running row to the server's terminal
    /// state. Rows end up ordered by launch time. This is the reported iOS↔web mismatch, both halves.
    func testSeedBackgroundMergesCompleteListWithoutClobberingLive() {
        var r = TranscriptReducer()
        // Live state: one shell surfaced from its in-window launch, with a fresh live tail, still running.
        r.apply(RunEvent(seq: 7, type: .toolUse, payload: .object([
            "toolUseId": .string("tuLive"), "name": .string("Bash"),
            "input": .object(["command": .string("gh run watch"),
                              "description": .string("Watch beta.79 build (background)"),
                              "run_in_background": .bool(true)])])))
        r.apply(RunEvent(seq: 8, type: .toolResult, payload: .object([
            "toolUseId": .string("tuLive"),
            "content": .string("Command running in background with ID: shLive. Output written to: /t/shLive.output.")])))
        r.apply(RunEvent(seq: 0, type: .backgroundOutput, payload: .object([
            "toolUseId": .string("tuLive"), "content": .string("live tail fresh")])))
        XCTAssertEqual(r.state.background.count, 1)

        // Server snapshot: an OLDER shell the window never held (output recovered from its Read poll),
        // plus the live shell again but STALE — no output, already reported terminal.
        r.seedBackground([
            BackgroundProc(id: "tuOld", command: "watch pr ci", description: "Watch PR CI (background)",
                           status: "completed", outputTail: "recovered from Read poll",
                           startedAt: "2026-07-10T00:00:01Z"),
            BackgroundProc(id: "tuLive", command: "gh run watch",
                           description: "Watch beta.79 build (background)",
                           status: "completed", outputTail: "STALE server snapshot",
                           startedAt: "2026-07-10T09:00:00Z"),
        ])

        // ① The count grew to the full session history (the reported "8 vs 3").
        XCTAssertEqual(r.state.background.count, 2)
        // ② Ordered by launch — the older shell first.
        XCTAssertEqual(r.state.background.map(\.id), ["tuOld", "tuLive"])
        // ③ The older shell's recovered output surfaced (the reported "No output captured yet").
        let old = r.state.background.first { $0.id == "tuOld" }
        XCTAssertEqual(old?.outputTail, "recovered from Read poll")
        XCTAssertEqual(old?.status, "completed")
        // ④ The live shell KEEPS its fresh live tail (the stale server snapshot must not clobber it)…
        let live = r.state.background.first { $0.id == "tuLive" }
        XCTAssertEqual(live?.outputTail, "live tail fresh")
        // …but its status advances running → the server's terminal state.
        XCTAssertEqual(live?.status, "completed")
    }

    /// A seeded row that the live stream later settles must NOT be resurrected to "running" by a
    /// re-seed of an older (still-running) server snapshot — seedBackground only advances a row that is
    /// itself still running. Guards the reconnect re-seed path.
    func testSeedBackgroundNeverResurrectsASettledRow() {
        var r = TranscriptReducer()
        r.seedBackground([BackgroundProc(id: "tu", command: "c", description: nil,
                                         status: "completed", outputTail: "done", startedAt: "2026-07-10T00:00:01Z")])
        // A stale re-seed (snapshot taken before completion) says it's still running.
        r.seedBackground([BackgroundProc(id: "tu", command: "c", description: nil,
                                         status: "running", outputTail: "", startedAt: "2026-07-10T00:00:01Z")])
        XCTAssertEqual(r.state.background.first?.status, "completed", "a settled row is never resurrected")
    }

    /// A tool card carries the seq + `truncated` flag of BOTH the call and its result, so an
    /// expanded card knows which events to refetch whole (`APIClient.eventFull`). The two are
    /// separate events with separate seqs — mixing them up would fetch the wrong payload.
    func testToolCardRecordsWhatWasClippedAndWhere() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 11, type: .toolUse, payload: .object(["toolUseId": .string("t9"),
                                                                    "name": .string("Write"),
                                                                    "input": .object(["content": .string("first 2KB")])]),
                         truncated: true))
        r.apply(RunEvent(seq: 12, type: .toolResult, payload: .object(["toolUseId": .string("t9"),
                                                                       "content": .string("clipped output")]),
                         truncated: true))
        let card = r.state.items.last?.asTool
        XCTAssertEqual(card?.inputSeq, 11)
        XCTAssertEqual(card?.inputTruncated, true)
        XCTAssertEqual(card?.resultSeq, 12)
        XCTAssertEqual(card?.resultTruncated, true)
    }

    /// The common case: nothing was clipped, so no card ever asks for a refetch.
    func testUnclippedToolCardIsNotFlagged() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 3, type: .toolUse, payload: .object(["toolUseId": .string("t1"),
                                                                   "name": .string("Bash"),
                                                                   "input": .object(["command": .string("ls")])])))
        r.apply(RunEvent(seq: 4, type: .toolResult, payload: .object(["toolUseId": .string("t1"),
                                                                      "content": .string("a.txt")])))
        let card = r.state.items.last?.asTool
        XCTAssertEqual(card?.inputTruncated, false)
        XCTAssertEqual(card?.resultTruncated, false)
        XCTAssertEqual(card?.resultSeq, 4)
    }

    /// An engine that dies on startup says why only on stderr, carried by a `system` event. Dropping
    /// it left the turn a silent blank — the user re-sends, it fails identically, and nothing on
    /// screen ever says why (observed: seven "继续编辑" bubbles against seven swallowed
    /// "--dangerously-skip-permissions cannot be used with root/sudo privileges" lines).
    func testEngineStderrBecomesAnErrorRow() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .user, payload: .object(["text": .string("继续编辑")])))
        r.apply(RunEvent(seq: 2, type: .system, payload: .object([
            "stderr": .string("--dangerously-skip-permissions cannot be used with root/sudo privileges\n")])))
        XCTAssertEqual(r.state.items.count, 2)
        guard case .error(_, let message, _)? = r.state.items.last else {
            return XCTFail("expected an error row, got \(String(describing: r.state.items.last))")
        }
        XCTAssertEqual(message, "--dangerously-skip-permissions cannot be used with root/sudo privileges")
    }

    func testRecoverableStructuredStderrBecomesADiagnosticRow() {
        var r = TranscriptReducer()
        let line = "2026-10-03T15:27:44.249024Z ERROR codex_models_manager::manager: failed to refresh available models: unexpected status 401 Unauthorized"
        r.apply(RunEvent(seq: 1, type: .system, payload: .object([
            "stderr": .string(line),
            "diagnostic": .object([
                "component": .string("model_catalog"),
                "phase": .string("startup"),
                "severity": .string("WARN"),
                "impact": .string("degraded"),
                "recoverable": .bool(true),
                "code": .string("codex_model_catalog_auth")
            ])
        ])))

        XCTAssertEqual(r.state.items.map(\.asDiagnostic), [DiagnosticRead(
            label: "Startup · model_catalog · codex_model_catalog_auth",
            text: "failed to refresh available models: unexpected status 401 Unauthorized", message: line)])
    }

    func testPersistedLegacyRecoverableStderrBecomesADiagnosticRow() {
        var r = TranscriptReducer()
        let line = "2026-10-03T15:27:44.249024Z ERROR codex_models_manager::manager: failed to refresh available models: unexpected status 401 Unauthorized: token_invalidated"
        r.apply(RunEvent(seq: 1, type: .system, payload: .object(["stderr": .string(line)])))

        XCTAssertEqual(r.state.items.map(\.asDiagnostic), [DiagnosticRead(
            label: "Startup · model_catalog · token_invalidated",
            text: "failed to refresh available models: unexpected status 401 Unauthorized: token_invalidated", message: line)])
    }

    func testUnknownStructuredStderrKeepsTheErrorPath() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .system, payload: .object([
            "stderr": .string("engine failed to start"),
            "diagnostic": .object([
                "component": .string("engine"),
                "severity": .string("ERROR"),
                "impact": .string("fatal"),
                "recoverable": .bool(false)
            ])
        ])))

        guard case .error(_, let message, _)? = r.state.items.last else {
            return XCTFail("expected an error row, got \(String(describing: r.state.items.last))")
        }
        XCTAssertEqual(message, "engine failed to start")
    }

    /// Codex logs a failed model-catalog refresh and keeps the catalog it had, so the turn goes on.
    /// It retries on every later model request, so one session repeats the line (web parity:
    /// Transcript.test.tsx "engine stderr").
    private static func refreshFailed(_ ts: String, _ reason: String) -> String {
        "\(ts) ERROR codex_models_manager::manager: failed to refresh available models: \(reason)"
    }
    private static let timedOut = "request timed out"                                // 2026-10-28, an iOS screenshot
    private static let childTimeout = "timeout waiting for child process to exit"   // 2026-08-12, web
    /// What a current runner attaches to either line (runner-go `codexStderrDiagnostic`).
    private static let refreshTimeout: JSONValue = .object([
        "component": .string("model_catalog"), "severity": .string("WARN"), "impact": .string("degraded"),
        "recoverable": .bool(true), "code": .string("timeout"),
    ])

    func testCatalogRefreshFailureFromACurrentRunnerBecomesADiagnosticRow() {
        for reason in [Self.timedOut, Self.childTimeout] {
            var r = TranscriptReducer()
            let line = Self.refreshFailed("2026-10-28T15:13:06.979719Z", reason)
            r.apply(RunEvent(seq: 1, type: .system, payload: .object([
                "stderr": .string(line), "diagnostic": Self.refreshTimeout])))

            XCTAssertEqual(r.state.items.map(\.asDiagnostic), [DiagnosticRead(
                label: "model_catalog · timeout", text: "failed to refresh available models: \(reason)", message: line)])
        }
    }

    func testPersistedCatalogRefreshFailureBecomesADiagnosticRow() {
        for (reason, code) in [(Self.timedOut, "timeout"), (Self.childTimeout, "timeout"),
                               ("unexpected status 503 Service Unavailable", "refresh_failed")] {
            var r = TranscriptReducer()
            let line = Self.refreshFailed("2026-08-12T15:31:40.112363Z", reason)
            r.apply(RunEvent(seq: 1, type: .system, payload: .object(["stderr": .string(line)])))

            XCTAssertEqual(r.state.items.map(\.asDiagnostic), [DiagnosticRead(
                label: "model_catalog · \(code)", text: "failed to refresh available models: \(reason)", message: line)])
        }
    }

    /// One row per incident, counted on the first occurrence's row, as web folds it. Until a
    /// `resumed`: a new engine run starts its own row, as on web.
    func testRepeatedCatalogRefreshFailureFoldsIntoOneDiagnosticRow() {
        for (reason, times) in [(Self.timedOut, 10), (Self.childTimeout, 3)] {
            var r = TranscriptReducer()
            for i in 0..<times {
                // The first half as an older runner stored them, the rest with the diagnostic after its upgrade.
                var payload: [String: JSONValue] = ["stderr": .string(Self.refreshFailed("2026-10-28T15:\(13 + i):06.979719Z", reason))]
                if i >= times / 2 { payload["diagnostic"] = Self.refreshTimeout }
                r.apply(RunEvent(seq: i + 1, type: .system, payload: .object(payload)))
            }

            let words = "failed to refresh available models: \(reason)"
            let first = DiagnosticRead(label: "model_catalog · timeout", text: words,
                                       message: Self.refreshFailed("2026-10-28T15:13:06.979719Z", reason), repeats: times)
            XCTAssertEqual(r.state.items.map(\.asDiagnostic), [first])

            r.apply(RunEvent(seq: 100, type: .system, payload: .object(["subtype": .string("resumed")])))
            let again = Self.refreshFailed("2026-10-28T16:00:06.979719Z", reason)
            r.apply(RunEvent(seq: 101, type: .system, payload: .object(["stderr": .string(again)])))
            XCTAssertEqual(r.state.items.map(\.asDiagnostic),
                           [first, DiagnosticRead(label: "model_catalog · timeout", text: words, message: again)])
        }
    }

    /// The runner's deliberate heads-up and an engine's recoverable diagnostic are rows of two kinds,
    /// as on web (`NoticeNode`, `DiagnosticNode`): the notice keeps the warning tone, the diagnostic is
    /// drawn grey (`DiagnosticNoticeRow`).
    func testANoticeAndADiagnosticAreRowsOfTwoKinds() {
        var r = TranscriptReducer()
        let notice = "Switched to Wikova · Pro — the 5-hour window on Zhang Min · Plus is spent"
        r.apply(RunEvent(seq: 1, type: .system, payload: .object([
            "subtype": .string("init"), "notice": .string(notice), "noticeKind": .string("pool-member-switched")])))
        let line = Self.refreshFailed("2026-10-28T15:13:06.979719Z", Self.timedOut)
        r.apply(RunEvent(seq: 2, type: .system, payload: .object(["stderr": .string(line)])))
        r.apply(RunEvent(seq: 3, type: .system, payload: .object([
            "stderr": .string(line), "diagnostic": Self.refreshTimeout])))

        XCTAssertEqual(r.state.items.map(\.asNotice), [notice, nil])
        XCTAssertEqual(r.state.items.map(\.asDiagnostic), [nil, DiagnosticRead(
            label: "model_catalog · timeout", text: "failed to refresh available models: request timed out",
            message: line, repeats: 2)])
    }

    /// A line no logger stamped is shown whole: there is no preamble to take off it.
    func testADiagnosticLineWithoutALogPreambleIsShownWhole() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .system, payload: .object([
            "stderr": .string("model refresh 401 request id: req_first"),
            "diagnostic": .object(["component": .string("mcp"), "recoverable": .bool(true)])])))

        XCTAssertEqual(r.state.items.map(\.asDiagnostic), [DiagnosticRead(
            label: "mcp", text: "model refresh 401 request id: req_first", message: "model refresh 401 request id: req_first")])
    }

    /// Codex's sandbox setup asks for the system bubblewrap and falls back to its bundled copy
    /// (docs/mocks/codex-sandbox-fix-with-agent): a degraded sandbox diagnostic, with the code the
    /// transcript's row acts on.
    func testMissingBubblewrapIsADegradedSandboxDiagnostic() {
        let line = "2026-08-14T14:31:13.780609Z ERROR codex_app_server: Codex could not find bubblewrap on PATH. "
            + "Install bubblewrap with your OS package manager. See the sandbox prerequisites: "
            + "https://developers.openai.com/codex/concepts/sandboxing#prerequisites. "
            + "Codex will use the bundled bubblewrap in the meantime."
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .system, payload: .object(["stderr": .string(line)])))

        guard case .diagnostic(let notice)? = r.state.items.first else {
            return XCTFail("the missing-bubblewrap line was not a diagnostic: \(r.state.items)")
        }
        XCTAssertTrue(notice.isSandboxMissing)
        XCTAssertEqual(notice.component, "sandbox")
        XCTAssertEqual(notice.code, "bubblewrap_missing")
        XCTAssertEqual(notice.label, "Startup · sandbox · bubblewrap_missing")
    }

    func testUnrelatedErrorStderrStaysAnErrorRow() {
        // A timeout logged by anything but the catalog refresh can be the turn's own failure.
        let line = "2026-10-28T15:13:07.112233Z ERROR codex_core::codex: stream error: request timed out"
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .system, payload: .object(["stderr": .string(line)])))

        XCTAssertEqual(r.state.items.map(\.asError), [line])
    }

    /// apply_patch writes its verification explanation over adjacent stderr events. The reducer
    /// keeps those lines in one row so the native card can show a compact summary and disclose the
    /// complete log on demand.
    func testMultilineApplyPatchStderrFoldsIntoOneRow() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .system, payload: .object([
            "stderr": .string("2026-09-29T23:54:05.014653Z ERROR codex_core::tools::router: error=apply_patch verification failed: Failed to find expected lines in /root/.orbit/worktrees/session/site/assets/README.md:")
        ])))
        r.apply(RunEvent(seq: 2, type: .system, payload: .object([
            "stderr": .string("The HTML uses `data-asset-slot` attributes for future screenshots/GIFs")
        ])))
        r.apply(RunEvent(seq: 3, type: .system, payload: .object([
            "stderr": .string("architecture. Do not add third-party tracking pixels without an explicit privacy review.")
        ])))

        XCTAssertEqual(r.state.items.count, 1)
        guard case .error(_, let message, _)? = r.state.items.first else {
            return XCTFail("expected one merged error row")
        }
        XCTAssertTrue(message.contains("site/assets/README.md:"))
        XCTAssertTrue(message.contains("The HTML uses"))
        XCTAssertTrue(message.contains("privacy review"))
    }

    /// A runner can report an apply_patch/parser failure on stderr without emitting a normal
    /// tool_result. The failure still belongs to the unresolved call, so it must settle that card
    /// and keep the surrounding tool run contiguous instead of creating a red row between groups.
    func testToolFailureStderrSettlesTheUnresolvedToolCard() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .toolUse, payload: .object([
            "toolUseId": .string("t1"), "name": .string("Bash"),
            "input": .object(["command": .string("pwd")])
        ])))
        r.apply(RunEvent(seq: 2, type: .toolResult, payload: .object([
            "toolUseId": .string("t1"), "content": .string("/root/orbit")
        ])))
        r.apply(RunEvent(seq: 3, type: .toolUse, payload: .object([
            "toolUseId": .string("t2"), "name": .string("apply_patch"),
            "input": .object(["files": .array([.string("/repo/README.md")])])
        ])))
        r.apply(RunEvent(seq: 4, type: .system, payload: .object([
            "stderr": .string("2026-09-29T23:54:05.014653Z ERROR codex_core::tools::router: error=apply_patch verification failed: Failed to find expected lines in /root/.orbit/worktrees/session/site/assets/README.md:")
        ])))
        // A sequence gap and a following tool_use must not leak the expected source line as a
        // second top-level error row.
        r.apply(RunEvent(seq: 8, type: .system, payload: .object([
            "stderr": .string("The transcript's tool-call rendering: the folded/expandable card row, its semantic body (command /")
        ])))
        r.apply(RunEvent(seq: 9, type: .toolUse, payload: .object([
            "toolUseId": .string("t3"), "name": .string("Bash"),
            "input": .object(["command": .string("git status")])
        ])))
        r.apply(RunEvent(seq: 10, type: .toolResult, payload: .object([
            "toolUseId": .string("t3"), "content": .string("clean")
        ])))

        XCTAssertEqual(r.state.items.compactMap(\.asTool).count, 3)
        XCTAssertFalse(r.state.items.contains { if case .error = $0 { return true }; return false })
        XCTAssertEqual(r.state.items[1].asTool?.status, .error)
        XCTAssertTrue(r.state.items[1].asTool?.result?.contains("semantic body") == true)
    }

    func testUnnamedToolParserFailureSettlesTheLatestUnresolvedTool() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .toolUse, payload: .object([
            "toolUseId": .string("t1"), "name": .string("mcp__orbit__task_create"),
            "input": .object(["title": .string("Ship it")])
        ])))
        r.apply(RunEvent(seq: 2, type: .system, payload: .object([
            "stderr": .string("error=failed to parse function arguments: unknown field `question`, expected `title` or `options` at line 1 column 174")
        ])))

        XCTAssertEqual(r.state.items.count, 1)
        XCTAssertEqual(r.state.items.first?.asTool?.status, .error)
        XCTAssertTrue(r.state.items.first?.asTool?.result?.contains("unknown field") == true)
    }

    /// A `system` event with no stderr is lifecycle noise and still earns no row.
    func testSystemEventWithoutStderrStaysSilent() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .system, payload: .object(["subtype": .string("thinking_tokens")])))
        XCTAssertTrue(r.state.items.isEmpty)
    }

    /// Colour codes are stripped: events stored before the runner started stripping at the source
    /// still carry them, and the ESC byte would show as literal "[31m" garbage.
    func testEngineStderrIsStrippedOfAnsi() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .system, payload: .object([
            "stderr": .string("\u{1B}[31mError: Session ID abc is already in use.\u{1B}[0m\n")])))
        guard case .error(_, let message, _)? = r.state.items.last else { return XCTFail("expected an error row") }
        XCTAssertEqual(message, "Error: Session ID abc is already in use.")
    }

    /// The one line that says nothing about the session: Claude Code warns about connectors on every
    /// start when an auth token is in its environment — which is how every configured provider
    /// (DeepSeek, …) borrows the claude runtime, so each of those sessions would open on a red row.
    func testBenignConnectorWarningIsNotAnError() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .system, payload: .object([
            "stderr": .string("⚠ claude.ai connectors are disabled because ANTHROPIC_API_KEY or another auth source is set")])))
        XCTAssertTrue(r.state.items.isEmpty)
    }

    /// The other line Orbit's env injection provokes: the CLI reports the provider's model id as
    /// missing from its built-in table on every request it issues — including the internal one that
    /// names its own resume entry — so a DeepSeek session collected a red row per turn.
    func testUnrecognizedModelNoticeIsNotAnError() {
        var r = TranscriptReducer()
        for (i, source) in ["sdk", "generate_session_title"].enumerated() {
            r.apply(RunEvent(seq: i + 1, type: .system, payload: .object([
                "stderr": .string("[claude-code:unrecognized_model] {\"model\":\"deepseek-v4-pro\",\"query_source\":\"\(source)\"}\n")])))
        }
        XCTAssertTrue(r.state.items.isEmpty)
    }

    /// A repeat folds into the first row as a count — an engine re-reporting one line per request
    /// would otherwise fill the transcript with identical rows. Folded on the line minus its leading
    /// timestamp, since the runtimes that log at all stamp every line.
    func testRepeatedEngineStderrFoldsIntoOneRow() {
        var r = TranscriptReducer()
        for (i, ts) in ["2026-08-12T17:24:09.394Z", "2026-08-12T17:24:12.214Z", "2026-08-12T17:24:15.774Z"].enumerated() {
            r.apply(RunEvent(seq: i + 1, type: .system,
                             payload: .object(["stderr": .string("\(ts) custom tool call output is missing")])))
        }
        XCTAssertEqual(r.state.items.count, 1, "three occurrences of one line take one row")
        guard case .error(_, let message, _)? = r.state.items.first else { return XCTFail("expected an error row") }
        XCTAssertEqual(message, "2026-08-12T17:24:09.394Z custom tool call output is missing ×3")
    }

    /// A move between account-pool members is said on the engine start that follows it: the control
    /// plane puts the sentence on that `system` event as `notice`. It was read by nothing here — the
    /// branch looked for stderr only — so a phone never showed a switch, a fallback to the runner's
    /// own login, or edits left in the shared checkout. It is a note, not an error.
    func testSystemNoticeBecomesANoticeRow() {
        var r = TranscriptReducer()
        let notice = "Switched to Wikova · Pro — the 5-hour window on Zhang Min · Plus is spent"
        r.apply(RunEvent(seq: 1, type: .system, payload: .object([
            "subtype": .string("init"), "sessionId": .string("s1"),
            "notice": .string(notice), "noticeKind": .string("pool-member-switched")])))
        XCTAssertEqual(r.state.items.count, 1)
        XCTAssertEqual(r.state.items.first?.asNotice, notice)
    }

    /// Web draws one row per notice event and folds only stderr, so a repeat — a second image codex
    /// failed to generate — is a row of its own here too.
    func testRepeatedNoticeIsNotFolded() {
        var r = TranscriptReducer()
        let notice = "Codex could not generate the image."
        for seq in 1...2 {
            r.apply(RunEvent(seq: seq, type: .system, payload: .object([
                "notice": .string(notice), "noticeKind": .string("codex-image-generation-failed")])))
        }
        XCTAssertEqual(r.state.items.map(\.asNotice), [notice, notice])
    }

    /// An API error arrives as an ordinary assistant reply with a `success` result, so a transcript
    /// that trusts the event type renders the agent apparently answering "API Error: 400". One we
    /// cannot place stays a plain error line — a re-send would reproduce it.
    func testApiErrorReplyBecomesAnErrorRowNotABubble() {
        var r = TranscriptReducer()
        let text = "API Error: 400 {\"type\":\"invalid_request_error\",\"message\":\"prompt is too long\"}"
        r.apply(RunEvent(seq: 1, type: .assistant, payload: .object(["text": .string(text)])))
        XCTAssertEqual(r.state.items.count, 1)
        guard case .error(_, let message, _)? = r.state.items.first else {
            return XCTFail("expected an error row, got \(String(describing: r.state.items.first))")
        }
        XCTAssertEqual(message, text)
    }

    /// The text that streamed in as a reply must not survive alongside the row that reclassifies it,
    /// or the failure shows twice — once as prose, once as the error.
    func testStreamedApiErrorLeavesNoAssistantBubbleBehind() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 0, type: .textDelta, payload: .object(["delta": .string("API Error: 529 ")])))
        r.apply(RunEvent(seq: 0, type: .textDelta, payload: .object(["delta": .string("Overloaded")])))
        // The durable `assistant` event carries no text of its own — it finalizes what streamed.
        r.apply(RunEvent(seq: 1, type: .assistant, payload: .object(["text": .string("")])))
        XCTAssertEqual(r.state.items.count, 1)
        guard case .autoRetry(let n)? = r.state.items.first else {
            return XCTFail("expected an auto-retry card, got \(String(describing: r.state.items.first))")
        }
        XCTAssertEqual(n.variant, .apiError)
        XCTAssertEqual(n.message, "API Error: 529 Overloaded")
    }

    /// A spent quota and an overloaded provider both fix themselves — they earn the card carrying
    /// the pending retry, not a bare error line the reader can only stare at.
    func testSelfHealingFailuresBecomeAutoRetryCards() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .user, payload: .object(["text": .string("keep going")])))
        r.apply(RunEvent(seq: 2, type: .assistant, payload: .object([
            "text": .string("You've hit your session limit · resets 6:20pm (Europe/Berlin)")])))
        guard case .autoRetry(let n)? = r.state.items.last else { return XCTFail("expected a quota card") }
        XCTAssertEqual(n.variant, .quota)
        XCTAssertFalse(n.stale)
        XCTAssertTrue(n.afterUserMsg, "the message it would re-send is the line directly above")
    }

    /// Codex reports a model at capacity as the turn's error rather than as a reply. The server arms
    /// the same re-send for it as for a 529, so the row must be the card that says so — as a bare red
    /// line it read as a dead end while the retry was already on its way. Other error events stay
    /// error lines.
    func testCodexCapacityErrorEventBecomesAnAutoRetryCard() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .user, payload: .object(["text": .string("go")])))
        r.apply(RunEvent(seq: 2, type: .error, payload: .object([
            "message": .string("Selected model is at capacity. Please try a different model.")])))
        guard case .autoRetry(let n)? = r.state.items.last else {
            return XCTFail("expected an auto-retry card, got \(String(describing: r.state.items.last))")
        }
        XCTAssertEqual(n.variant, .apiError)
        XCTAssertEqual(n.message, "Selected model is at capacity. Please try a different model.")
        XCTAssertTrue(n.afterUserMsg)

        r.apply(RunEvent(seq: 3, type: .error, payload: .object(["message": .string("stream disconnected")])))
        XCTAssertEqual(r.state.items.last?.asError, "stream disconnected")
    }

    /// Codex may report an exhausted quota as an `error` event rather than assistant text. It must
    /// still use the quota card; rendering this shape as a bare red line made the iOS transcript
    /// show the provider's retryable pause as an ordinary failure.
    func testCodexUsageLimitErrorEventBecomesAnAutoRetryCard() {
        var r = TranscriptReducer()
        let text = "You've hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), "
            + "visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 6:58 AM."
        r.apply(RunEvent(seq: 1, type: .error, payload: .object(["message": .string(text)])))

        guard case .autoRetry(let n)? = r.state.items.last else {
            return XCTFail("expected a quota auto-retry card, got \(String(describing: r.state.items.last))")
        }
        XCTAssertEqual(n.variant, .quota)
        XCTAssertEqual(n.message, text)
    }

    /// The next user message — the retry firing, a manual retry, or the user typing something else —
    /// settles the outage. Without this the card of a failure the session recovered from would keep
    /// its countdown, and (the armed retry being cleared once it fires) read as "switched off".
    func testNextUserMessageSettlesTheLiveCard() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .assistant, payload: .object([
            "text": .string("API Error: 529 Overloaded")])))
        r.apply(RunEvent(seq: 2, type: .user, payload: .object(["text": .string("keep going")])))
        guard case .autoRetry(let n)? = r.state.items.first else { return XCTFail("expected a card") }
        XCTAssertTrue(n.stale, "the session went on — this outage is over")
    }

    /// Only the newest card describes a live situation. A second outage stales the first, so two
    /// countdowns for one armed retry can never be on screen at once.
    func testASecondOutageStalesTheFirstCard() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .assistant, payload: .object([
            "text": .string("API Error: 529 Overloaded")])))
        r.apply(RunEvent(seq: 2, type: .user, payload: .object(["text": .string("again")])))
        r.apply(RunEvent(seq: 3, type: .assistant, payload: .object([
            "text": .string("API Error: 503 Service Unavailable")])))
        let cards = r.state.items.compactMap { item -> AutoRetryNotice? in
            if case .autoRetry(let n) = item { return n }
            return nil
        }
        XCTAssertEqual(cards.count, 2)
        XCTAssertTrue(cards[0].stale)
        XCTAssertFalse(cards[1].stale, "the newest card is the live one")
    }

    /// agy says its network sentence up to three times in one turn (a user's session, 2026-12-16): that is
    /// one outage, so one card, counted, carrying the newest seq — still the live card. A different failure
    /// after it, or the same one after a user message, gets a card of its own.
    func testRepeatedFailureIsOneCountedCard() {
        let issue = "There was a network issue connecting to the server, please try again."
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .user, payload: .object(["text": .string("move it")])))
        for seq in 2...4 { r.apply(RunEvent(seq: seq, type: .error, payload: .object(["message": .string(issue)]))) }
        var cards = r.state.items.compactMap { item -> AutoRetryNotice? in
            if case .autoRetry(let n) = item { return n }
            return nil
        }
        XCTAssertEqual(cards.count, 1)
        XCTAssertEqual(cards[0].times, 3)
        XCTAssertEqual(cards[0].seq, 4)
        XCTAssertTrue(cards[0].afterUserMsg)
        XCTAssertFalse(cards[0].stale)
        XCTAssertEqual(cards[0].shownMessage, "\(issue)  ×3")

        r.apply(RunEvent(seq: 5, type: .error, payload: .object([
            "message": .string("Selected model is at capacity. Please try a different model.")])))
        r.apply(RunEvent(seq: 6, type: .user, payload: .object(["text": .string("again")])))
        r.apply(RunEvent(seq: 7, type: .error, payload: .object(["message": .string(issue)])))
        cards = r.state.items.compactMap { item -> AutoRetryNotice? in
            if case .autoRetry(let n) = item { return n }
            return nil
        }
        XCTAssertEqual(cards.count, 3)
        XCTAssertNil(cards[1].times)
        XCTAssertNil(cards[2].times)
        XCTAssertEqual(cards[2].shownMessage, issue)
    }

    /// The terminal `status` the server broadcasts when a turn is finalized (a spent quota, the
    /// reaper) rides `RunEvent.sentinelSeq`. Letting it advance the reconnect cursor is how a
    /// session goes permanently blind: every later reconnect asks for `?sinceSeq=2^53-1`, the
    /// server's `seq > sinceSeq` replay returns nothing, and whatever ran while the app wasn't
    /// watching live is never seen. It must still apply the status.
    func testTerminalStatusBroadcastDoesNotMoveTheReconnectCursor() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 41, type: .user, payload: .object(["text": .string("/upgrade")])))
        r.apply(RunEvent(seq: 42, type: .assistant, payload: .object([
            "text": .string("You've hit your weekly limit · resets 6am (Europe/Berlin)")])))
        r.apply(RunEvent(seq: RunEvent.sentinelSeq, type: .status,
                         payload: .object(["status": .string("FAILED"), "final": .bool(true)])))

        XCTAssertEqual(r.state.status, .failed, "the finalization still lands")
        XCTAssertEqual(r.state.maxSeq, 42, "reconnect cursor stays on the last real event")
        XCTAssertEqual(r.state.oldestSeq, 41, "scroll-up cursor stays on the last real event")

        // The retry the user then sends must fold normally — the sentinel didn't poison dedup.
        r.apply(RunEvent(seq: 43, type: .user, payload: .object(["text": .string("/upgrade")])))
        XCTAssertEqual(r.state.maxSeq, 43)
    }

    /// `resync` is an order to the consume loop, not content: it rides seq 0 and must leave the
    /// transcript, the cursors and the dedup set exactly as they were, so a loop that ignores it
    /// (a client too old to know it) is no worse off than before.
    func testResyncIsNotTranscriptContent() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 7, type: .assistant, payload: .object(["text": .string("hi")])))
        r.apply(RunEvent(seq: 0, type: .resync))

        XCTAssertEqual(r.state.items.count, 1, "no row of its own")
        XCTAssertEqual(r.state.maxSeq, 7, "it must not move the reconnect cursor")
        XCTAssertFalse(RunEventType.resync.isDurable)
    }

    /// Acting on `resync`: the window is a position in the history and all of it goes — items,
    /// both cursors, and the dedup set (so the tail page that follows re-folds the same seqs
    /// instead of being deduped into nothing, which would leave the transcript blank for good).
    func testResetForResyncClearsTheWindowSoATailPageCanRefold() {
        var r = TranscriptReducer()
        r.applyTailPage(EventPage(events: [
            RunEvent(seq: 10, type: .user, payload: .object(["text": .string("go")])),
            RunEvent(seq: 11, type: .assistant, payload: .object(["text": .string("done")])),
        ], hasMore: true))   // history remains before this window
        XCTAssertTrue(r.state.hasMoreOlder)

        r.resetForResync()
        XCTAssertTrue(r.state.items.isEmpty)
        XCTAssertEqual(r.state.maxSeq, 0, "cursor-less, so the next connect gets a capped replay")
        XCTAssertNil(r.state.oldestSeq)
        XCTAssertFalse(r.state.hasMoreOlder)

        // The re-seeded page carries the same seqs the cleared window held: they must fold again.
        r.applyTailPage(EventPage(events: [
            RunEvent(seq: 11, type: .assistant, payload: .object(["text": .string("done")])),
            RunEvent(seq: 12, type: .assistant, payload: .object(["text": .string("and more")])),
        ], hasMore: true))
        XCTAssertEqual(r.state.items.count, 2)
        XCTAssertEqual(r.state.maxSeq, 12)
        XCTAssertEqual(r.state.oldestSeq, 11)
    }

    /// What a re-seed must NOT throw away: the live state the transcript stream doesn't own. A
    /// tail page carries no approvals (they ride seq 0), no background tray, and no queued send,
    /// so clearing those here would blank UI nothing restores — an approval card the user was
    /// looking at, or the message they typed while the turn ran.
    func testResetForResyncKeepsLiveStateATailPageCannotRestore() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .toolUse, payload: .object(["toolUseId": .string("bgt1"),
                                                                   "name": .string("Bash"),
                                                                   "input": .object(["command": .string("npm test"),
                                                                                     "run_in_background": .bool(true)])])))
        r.apply(RunEvent(seq: 2, type: .backgroundTask, payload: .object(["shellId": .string("bg1"),
                                                                          "toolUseId": .string("bgt1"),
                                                                          "status": .string("running")])))
        r.apply(RunEvent(seq: 0, type: .approvalRequest, payload: .object(["id": .string("ap1"),
                                                                           "toolName": .string("Bash"),
                                                                           "input": .object(["command": .string("rm x")])])))
        r.apply(RunEvent(seq: 3, type: .status, payload: .object(["status": .string("RUNNING")])))
        r.apply(RunEvent(seq: 4, type: .turnEnd, payload: .object(["status": .string("RUNNING"),
                                                                    "contextTokens": .int(1_234),
                                                                    "contextWindow": .int(200_000)])))
        r.addOptimisticUser(clientTurnId: "c9", text: "one more thing", queued: true)

        r.resetForResync()
        XCTAssertEqual(r.state.pendingApprovals.count, 1)
        XCTAssertEqual(r.state.background.count, 1)
        XCTAssertEqual(r.state.queued.count, 1)
        XCTAssertEqual(r.state.status, .running)
        XCTAssertEqual(r.state.contextTokens, 1_234)
        XCTAssertEqual(r.state.contextWindow, 200_000)
    }

    /// A reply that merely quotes a limit is an ordinary reply — rendering it as the provider
    /// refusing to answer would replace it with a card saying the opposite of what it says.
    func testAReplyAboutAQuotaStaysAReply() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .assistant, payload: .object([
            "text": .string("I checked: the run died because the account had hit your usage limit.")])))
        XCTAssertNotNil(r.state.items.first?.asAssistant, "expected a normal assistant bubble")
    }
}

/// A turn that ended without answering has to say so — and the client must stop washing it healthy.
///
/// The runner has always reported it: `turn_end` carries the engine's `subtype`, and the four
/// emitters send `success` / `completed` when the turn finished and something else when it did not.
/// None of them sends `status`, so the reducer's `payload["status"]` branch never fired and the
/// `else` unconditionally parked the session at `.awaitingInput` — the client's own hand turning a
/// dead turn into a healthy one.
///
/// The rule is stated the way round that survives a new failure: the two subtypes that mean the turn
/// finished are named, and everything else is a turn that did not. What the marker must NOT do is
/// say it twice — in the recorded corpus every codex `failed` turn already carries its own `error`
/// event, and 190 of the 200 `error_during_execution` turns are the user pressing stop and already
/// carry an `interrupt` row.
final class TurnEndOutcomeTests: XCTestCase {

    private func afterTurnEnd(subtype: String, preceded: [RunEvent] = []) -> TranscriptReducer {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .user, payload: .object(["text": .string("go")])))
        for ev in preceded { r.apply(ev) }
        r.apply(RunEvent(seq: 9, type: .turnEnd, payload: .object([
            "subtype": .string(subtype), "numTurns": .int(0), "costUsd": .int(0)])))
        return r
    }

    func testFailedSubtypeLeavesAMarkerAndDoesNotParkTheSessionAsHealthy() {
        let r = afterTurnEnd(subtype: "error_during_execution")

        XCTAssertNotEqual(r.state.status, .awaitingInput,
                          "a turn that never answered must not be parked as waiting for the user")
        XCTAssertEqual(r.state.status, .interrupted,
                       "the runner itself calls this subtype interrupted (session.go resultFrom); "
                       + "the session is still alive, so the composer must stay on Send")
        XCTAssertEqual(r.state.items.last.flatMap { $0.asError }, TurnOutcome.endedWithoutReply)
    }

    func testTheMarkerSaysItInWordsNeverTheEnginesSubtype() {
        let r = afterTurnEnd(subtype: "error_during_execution")

        XCTAssertFalse(TurnOutcome.endedWithoutReply.contains("error_during_execution"))
        XCTAssertFalse(r.state.items.compactMap { $0.asError }.contains { $0.contains("_") },
                       "a raw engine subtype reached the reader")
    }

    func testASubtypeNobodyHasSeenYetIsMarkedBecauseTheRuleNamesTheGoodEndings() {
        let r = afterTurnEnd(subtype: "error_starting_engine")

        XCTAssertEqual(r.state.items.last.flatMap { $0.asError }, TurnOutcome.endedWithoutReply)
    }

    func testAFinishedTurnStillParksWithNoMarker() {
        for subtype in ["success", "completed"] {
            let r = afterTurnEnd(subtype: subtype)

            XCTAssertEqual(r.state.status, .awaitingInput, "\(subtype) is a turn that finished")
            XCTAssertTrue(r.state.items.compactMap { $0.asError }.isEmpty, "\(subtype) marked as a failure")
        }
    }

    func testAnExplicitStatusOnTheEventStillWins() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .user, payload: .object(["text": .string("go")])))
        r.apply(RunEvent(seq: 9, type: .turnEnd, payload: .object([
            "status": .string("FAILED"), "subtype": .string("error_during_execution")])))

        XCTAssertEqual(r.state.status, .failed,
                       "a control plane that does send `status` is still the authority")
    }

    func testTheEngineIsNotAccusedWhenTheUserIsTheOneWhoStoppedTheTurn() {
        let r = afterTurnEnd(subtype: "error_during_execution",
                             preceded: [RunEvent(seq: 5, type: .interrupt, payload: .object([:]))])

        XCTAssertTrue(r.state.items.compactMap { $0.asError }.isEmpty,
                      "the interrupt row already accounts for this turn")
        // And it still parks: a turn the user stopped really is waiting for them. The lie this
        // fixes was only ever about turns that failed.
        XCTAssertEqual(r.state.status, .awaitingInput)
    }

    /// The console checkpoints every few seconds while a session streams, so a session switch
    /// routinely rehydrates a reducer mid-turn — with no memory of what that turn had already said.
    /// Assume it said something: a missing marker on the turn in flight costs less than putting
    /// "this turn ended without a reply" under a reply that is on screen.
    func testARehydratedReducerDoesNotMarkTheTurnItWasRestoredIntoTheMiddleOf() throws {
        var before = TranscriptReducer()
        before.apply(RunEvent(seq: 1, type: .user, payload: .object(["text": .string("go")])))
        before.apply(RunEvent(seq: 2, type: .assistant, payload: .object(["text": .string("here you go")])))

        var after = try JSONDecoder().decode(TranscriptReducer.self,
                                             from: try JSONEncoder().encode(before))
        after.apply(RunEvent(seq: 3, type: .turnEnd, payload: .object([
            "subtype": .string("error_during_execution")])))

        XCTAssertTrue(after.state.items.compactMap { $0.asError }.isEmpty,
                      "the reply is on screen — the restored reducer just could not remember it")
        // The next turn is folded in full, so it is markable again.
        after.apply(RunEvent(seq: 4, type: .user, payload: .object(["text": .string("again")])))
        after.apply(RunEvent(seq: 5, type: .turnEnd, payload: .object([
            "subtype": .string("error_during_execution")])))

        XCTAssertEqual(after.state.items.compactMap { $0.asError }, [TurnOutcome.endedWithoutReply])
    }

    func testAFailureTheTurnAlreadyReportedIsNotRepeated() {
        let r = afterTurnEnd(subtype: "failed",
                             preceded: [RunEvent(seq: 5, type: .error,
                                                 payload: .object(["message": .string("stream disconnected")]))])

        XCTAssertEqual(r.state.items.compactMap { $0.asError }, ["stream disconnected"])
    }

    func testEachFailingTurnIsMarkedOnItsOwn() {
        var r = TranscriptReducer()
        r.apply(RunEvent(seq: 1, type: .user, payload: .object(["text": .string("go")])))
        r.apply(RunEvent(seq: 2, type: .error, payload: .object(["message": .string("stream disconnected")])))
        r.apply(RunEvent(seq: 3, type: .turnEnd, payload: .object(["subtype": .string("failed")])))
        r.apply(RunEvent(seq: 4, type: .user, payload: .object(["text": .string("again")])))
        r.apply(RunEvent(seq: 5, type: .turnEnd, payload: .object(["subtype": .string("error_during_execution")])))

        XCTAssertEqual(r.state.items.compactMap { $0.asError },
                       ["stream disconnected", TurnOutcome.endedWithoutReply],
                       "one accounted-for turn must not cover the next")
    }

    /// The copy fence. There is no shared string table across the three clients: web and Swift each
    /// hardcode their own and stay in step by convention, so the only thing that can catch a
    /// one-sided edit is this test reading the other end's source.
    ///
    /// Deliberately a failure and never an `XCTSkip` when the web constant cannot be found: a check
    /// that quietly opts out reports green on exactly the day the two ends drift apart.
    func testTheMarkerSaysTheSameWordsOnWeb() throws {
        let source = try String(contentsOf: try webTranscript(), encoding: .utf8)

        let name = "TURN_ENDED_WITHOUT_REPLY"
        let line = source.split(separator: "\n", omittingEmptySubsequences: false)
            .first { $0.contains("export const \(name)") }
        let quoted = line.flatMap { l -> String? in
            guard let open = l.firstIndex(of: "'"), let close = l.lastIndex(of: "'"), open < close
            else { return nil }
            return String(l[l.index(after: open)..<close])
        }

        XCTAssertEqual(quoted, TurnOutcome.endedWithoutReply,
                       "web's \(name) and OrbitKit's TurnOutcome.endedWithoutReply have drifted "
                       + "apart (or web's is no longer a single-quoted one-liner this can read)")
    }

    func testFailureFollowsAnsweredMessageDetectsPreInboxFollowUpFailuresOnly() {
        var preInbox = TranscriptReducer()
        preInbox.apply(RunEvent(seq: 1, type: .user, payload: .object(["text": .string("Summarize the rules.")])))
        preInbox.apply(RunEvent(seq: 2, type: .assistant, payload: .object(["text": .string("Here are the rules.")])))
        preInbox.apply(RunEvent(seq: 3, type: .turnEnd, payload: .object(["subtype": .string("completed")])))
        preInbox.apply(RunEvent(seq: 4, type: .error, payload: .object([
            "message": .string("cannot safely inspect the checkout's .agents configuration: input/output error")
        ])))
        XCTAssertTrue(preInbox.state.failureFollowsAnsweredMessage)

        var midTurn = TranscriptReducer()
        midTurn.apply(RunEvent(seq: 1, type: .user, payload: .object(["text": .string("Check the borders.")])))
        midTurn.apply(RunEvent(seq: 2, type: .assistant, payload: .object(["text": .string("Locating the section.")])))
        midTurn.apply(RunEvent(seq: 3, type: .error, payload: .object([
            "message": .string("Antigravity exited with code 2 before finishing the turn")
        ])))
        midTurn.apply(RunEvent(seq: 4, type: .turnEnd, payload: .object(["subtype": .string("error")])))
        XCTAssertFalse(midTurn.state.failureFollowsAnsweredMessage)
    }

    /// Web's transcript, found by walking up from this file until it is under foot — not a fixed
    /// number of `..` hops, the way the other copy-parity tests find the other end's source.
    private func webTranscript() throws -> URL {
        let web = "src/web/src/components/Transcript.tsx"
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(web)
            if FileManager.default.fileExists(atPath: candidate.path) { return candidate }
            dir = dir.deletingLastPathComponent()
        }
        // Deliberately a failure and never an `XCTSkip`: a check that quietly opts out reports
        // green on exactly the day the thing it watches goes missing. If web's transcript moved,
        // move this check with it rather than deleting it — it is the only thing holding the two
        // hardcoded halves of this sentence together.
        throw ParityError.noWebSource(web)
    }

    private enum ParityError: Error, CustomStringConvertible {
        case noWebSource(String)
        var description: String {
            switch self {
            case .noWebSource(let path): return "\(path) was not found above this test file."
            }
        }
    }
}

// Test-only convenience accessors (kept out of the library surface).
extension TranscriptItem {
    var asUser: UserBubble? { if case .user(let b) = self { return b }; return nil }
    var asAssistant: AssistantBubble? { if case .assistant(let b) = self { return b }; return nil }
    var asTool: ToolCard? { if case .toolCall(let c) = self { return c }; return nil }
    var asError: String? { if case .error(_, let m, _) = self { return m }; return nil }
    var asNotice: String? { if case .notice(_, let m, _, _) = self { return m }; return nil }
    var asDiagnostic: DiagnosticRead? {
        guard case .diagnostic(let d) = self else { return nil }
        return DiagnosticRead(label: d.label, text: d.text, message: d.message, repeats: d.repeats)
    }
}

/// A `.diagnostic` row as these tests compare it: everything but the id the reducer minted.
struct DiagnosticRead: Equatable {
    let label: String
    let text: String
    let message: String
    var repeats = 1
}

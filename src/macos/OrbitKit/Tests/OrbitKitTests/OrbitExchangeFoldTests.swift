import Foundation
import XCTest
@testable import OrbitKit

/// Turns Orbit opened fold, with the agent's answer, into one row each, and a run of them into one
/// group row that opens by task (web parity: `Transcript.orbitFold.test.tsx`,
/// `lib/orbitExchangeFold.test.ts`). What the reader said, the newest turn, and anything that went
/// wrong or asks the reader stay drawn as before.
final class OrbitExchangeFoldTests: XCTestCase {
    private static let b1 = "0195c0de-0000-7000-8000-000000000011"
    private static let b4 = "0195c0de-0000-7000-8000-000000000014"
    private static let b4b = "0195c0de-0000-7000-8000-000000000015"
    private static let b5 = "0195c0de-0000-7000-8000-000000000016"
    private static let watch = "0195c0de-0000-7000-8000-0000000000c3"
    private static let runOfB1 = "0195c0de-0000-7000-8000-0000000000a1"

    private var seq = 0
    private var turn = 0
    private var events: [String] = []

    private static func json(_ value: Any) -> String {
        String(decoding: try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]), as: UTF8.self)
    }

    private func at(_ minute: Int) -> String {
        let date = Date(timeIntervalSince1970: 1_794_394_800 + Double(minute) * 60)
        return ISO8601DateFormatter().string(from: date)
    }

    private func event(_ type: String, _ turnId: String, _ minute: Int, _ payload: [String: Any]) {
        seq += 1
        events.append(Self.json(["seq": seq, "type": type, "turnId": turnId, "ts": at(minute), "payload": payload]))
    }

    /// One turn: its opening message, the calls it made, the reply, the end.
    private func exchange(_ minute: Int, _ payload: [String: Any], reply: String,
                          tools: [String] = ["mcp__orbit__task_get"]) {
        turn += 1
        let id = "turn-\(turn)"
        event("user", id, minute, payload)
        for name in tools {
            let call = "tool-\(seq)"
            event("tool_use", id, minute, ["id": call, "name": name, "input": [String: Any]()])
            event("tool_result", id, minute, ["toolUseId": call, "content": "ok"])
        }
        event("assistant", id, minute + 1, ["text": reply])
        event("turn_end", id, minute + 1, [:])
    }

    private func delivery(_ minute: Int, _ kind: String, _ task: String, _ title: String,
                          revision: Int? = nil) -> [String: Any] {
        var card: [String: Any] = ["kind": kind, "task": ["id": task, "title": title], "deliveredAt": at(minute),
                                   "toCoordinator": true]
        if let revision { card["revision"] = revision }
        return ["text": "From Orbit · project “Link” has news about \(title)", "coordinatorDelivery": card]
    }

    private func watchText(kind: String, id: String, status: String? = nil) -> String {
        var target: [String: Any] = ["kind": kind, "id": id, "state": "IDLE"]
        if let status { target["observed"] = ["status": status] }
        return [
            "Orbit Watch \(Self.watch) matched at generation 1: SESSION_IDLE 1/1",
            "",
            "This turn was queued by the watch, not typed by a person. What the watch recorded when its condition held:",
            "",
            "```json",
            Self.json(["watchId": Self.watch, "generation": 1, "reason": "SESSION_IDLE 1/1", "changedTargets": [target]]),
            "```",
        ].joined(separator: "\n")
    }

    private func conversation() {
        exchange(0, ["text": "Which tasks are waiting on me?"], reply: "None right now.", tools: [])
        exchange(10, delivery(10, "EVIDENCE_SUBMITTED", Self.b1, "B1 Targeted hints", revision: 2),
                 reply: "我确认了 B1（[定向提示](orbit-task:x)），它正在落地。\n\n**依据**")
        exchange(20, ["text": watchText(kind: "SESSION", id: Self.runOfB1)], reply: "这是之前设的提醒，不用再做什么。")
        exchange(30, delivery(30, "DEPENDENT_READY", Self.b4, "B4 Link gateway"), reply: "B4 已经开工。")
        exchange(40, ["text": "Why was B4b sent back?"], reply: "It conflicts with B5.", tools: [])
        exchange(50, delivery(50, "EVIDENCE_SUBMITTED", Self.b4, "B4 Link gateway", revision: 1), reply: "I confirmed B4.")
    }

    private func rows(fold: Bool = true) throws -> [TranscriptRow] {
        var reducer = TranscriptReducer()
        for line in events { reducer.apply(try JSONDecoder().decode(RunEvent.self, from: Data(line.utf8))) }
        return TranscriptRows.build(state: reducer.state, statusCards: [], canPageOlder: false,
                                    showWorkingIndicator: false, foldExchanges: fold)
    }

    private func groups(_ rows: [TranscriptRow]) -> [[OrbitExchange]] {
        rows.compactMap { if case .exchanges(let turns) = $0 { return turns } else { return nil } }
    }

    private func texts(_ rows: [TranscriptRow]) -> [String] {
        rows.compactMap {
            switch $0 {
            case .item(.assistant(let b)): return b.text
            case .item(.user(let b)): return b.text
            default: return nil
            }
        }
    }

    /// A scheduled wakeup: a background job's news draws nothing at all, so it has no line to fold under
    /// (`BgJobCard`; web parity: Transcript.orbitFold.test.tsx).
    private func jobWake(_ id: String, _ name: String) -> [String: Any] {
        let wake = [
            "<scheduled-wakeup>",
            "  The wakeup you asked for with schedule_wakeup is due; the control plane opened this turn for it:",
            "    2026-11-20T10:00:00.000Z scheduled 300 seconds out, due 2026-11-20T10:05:00.000Z",
            "    reason: \(id) \(name)",
            "  The control plane recorded this for you; the user did not say it.",
            "</scheduled-wakeup>",
        ].joined(separator: "\n")
        return ["text": wake, "controlPlaneNote": wake]
    }

    /// Only a short answer folds: a watch's under 220 characters, any other's under 80, and a reply
    /// from another session never (web parity: `foldsAtLength`, Transcript.orbitFold.test.tsx).
    func testOnlyAShortAnswerFolds() throws {
        let replyTurn: [String: Any] = ["text": "", "sessionReplies": [["requestId": "r", "fromSessionId": Self.runOfB1,
                                                                        "fromTitle": "B1 run", "outcome": "REPLIED"]]]
        exchange(0, ["text": "Why is 11-10 not ready?"], reply: "I started a query.", tools: [])
        exchange(5, jobWake("bgj_1", "Ledger"), reply: "Still running.", tools: ["mcp__orbit__bg_output"])
        exchange(10, jobWake("bgj_2", "Script"),
                 reply: "Found it: " + String(repeating: "the job waits on lane 7, which never arrives. ", count: 2),
                 tools: ["mcp__orbit__bg_output"])
        exchange(15, ["text": watchText(kind: "SESSION", id: Self.runOfB1)],
                 reply: "Duplicate wake; " + String(repeating: "nothing new. ", count: 15))
        exchange(20, ["text": watchText(kind: "SESSION", id: Self.runOfB1)],
                 reply: "B1 landed. " + String(repeating: "All three gates are green on main. ", count: 7))
        exchange(25, replyTurn, reply: "Exempt.")
        exchange(30, ["text": "ok"], reply: "Done.", tools: [])

        let built = try rows()
        // Each folds alone: the job's long answer (102 characters) stands between them.
        XCTAssertEqual(groups(built).map { $0.map(\.category) }, [[.job], [.watch]])
        let drawn = texts(built)
        XCTAssertTrue(drawn.contains { $0.hasPrefix("Found it:") }, "a job's answer of 80 or more stays")
        XCTAssertTrue(drawn.contains { $0.hasPrefix("B1 landed.") }, "a watch's answer of 220 or more (256) stays")
        XCTAssertTrue(drawn.contains("Exempt."), "a reply never folds by length")
        XCTAssertFalse(drawn.contains { $0.hasPrefix("Duplicate wake") }, "a watch's 211 characters fold")
    }

    func testTheLengthLineIsTheWebs() {
        XCTAssertEqual([OrbitExchangeFold.foldsAtLength(.watch, 219), OrbitExchangeFold.foldsAtLength(.watch, 220)], [true, false])
        for kind in [ExchangeCategory.evidence, .ready, .project, .job, .notice, .message] {
            XCTAssertEqual([OrbitExchangeFold.foldsAtLength(kind, 79), OrbitExchangeFold.foldsAtLength(kind, 80)], [true, false])
        }
        XCTAssertFalse(OrbitExchangeFold.foldsAtLength(.reply, 0))
    }

    func testARunOfOrbitTurnsIsOneGroupAndTheReaderAndTheNewestTurnStay() throws {
        conversation()
        let built = try rows()
        let found = groups(built)
        XCTAssertEqual(found.count, 1)
        let group = try XCTUnwrap(found.first)
        XCTAssertEqual(OrbitExchangeFold.groupCount(group.count), "3 Orbit updates handled")
        XCTAssertEqual(OrbitExchangeFold.kinds(group), "1 evidence, 1 can start, 1 watch")
        XCTAssertEqual(group.map(\.what), [
            "Evidence revision 2 submitted: B1 Targeted hints", "Watch triggered", "Can start now: B4 Link gateway",
        ])
        XCTAssertEqual(group.first?.reply, "我确认了 B1（定向提示），它正在落地。")
        let drawn = texts(built)
        XCTAssertTrue(drawn.contains("Which tasks are waiting on me?"))
        XCTAssertTrue(drawn.contains("It conflicts with B5."))
        XCTAssertTrue(drawn.contains("I confirmed B4."), "the newest turn is never folded")
        XCTAssertFalse(drawn.contains { $0.hasPrefix("我确认了 B1") })
        // The group stands in for its first turn's bubble, under that bubble's id.
        XCTAssertEqual(built.first { if case .exchanges = $0 { return true } else { return false } }?.id, group.first?.id)
        // Opened, an exchange is exactly the rows drawn before.
        XCTAssertEqual(group.first?.rows, Array(try rows(fold: false).drop { row in
            if case .item(.user(let b)) = row { return b.id != group.first?.id } else { return true }
        }.prefix(while: { row in
            if case .item(.user(let b)) = row { return b.id == group.first?.id } else { return true }
        })))
    }

    func testOneTurnBetweenTwoThingsTheReaderSaidIsARowOfItsOwn() throws {
        exchange(0, ["text": "hi"], reply: "hello", tools: [])
        exchange(10, delivery(10, "EVIDENCE_SUBMITTED", Self.b1, "B1 Targeted hints", revision: 2), reply: "Confirmed.")
        exchange(20, ["text": "ok"], reply: "Done.", tools: [])
        let found = groups(try rows())
        XCTAssertEqual(found.map(\.count), [1])
        XCTAssertEqual(found.first?.first?.whatInTask, "Evidence revision 2 submitted")
    }

    func testWhatWentWrongOrAsksTheReaderStaysInView() throws {
        exchange(0, delivery(0, "PROJECT_BLOCKER_RAISED", Self.b1, "B1"), reply: "B1 is blocked; restarting it.")
        exchange(5, ["text": watchText(kind: "TASK", id: Self.b4, status: "FAILED")], reply: "B4 failed.")
        exchange(10, delivery(10, "EVIDENCE_SUBMITTED", Self.b4, "B4", revision: 1), reply: "Need your call on B4.",
                 tools: ["mcp__orbit__ask_owner"])
        exchange(15, delivery(15, "EVIDENCE_SUBMITTED", Self.b1, "B1", revision: 3), reply: "I confirmed B1.", tools: [])
        exchange(20, ["text": "ok"], reply: "Done.", tools: [])
        let built = try rows()
        let drawn = texts(built)
        XCTAssertTrue(drawn.contains("B1 is blocked; restarting it."))
        XCTAssertTrue(drawn.contains("B4 failed."))
        XCTAssertTrue(drawn.contains("Need your call on B4."))
        XCTAssertFalse(drawn.contains("I confirmed B1."))
        XCTAssertEqual(groups(built).map { $0.map(\.reply) }, [["I confirmed B1."]])
    }

    func testATurnThatSubmittedALandingStaysInViewWithItsCard() throws {
        exchange(0, delivery(0, "EVIDENCE_SUBMITTED", Self.b4, "B4", revision: 1), reply: "Submitted B4 to land.",
                 tools: ["mcp__orbit__landing_submit_candidate"])
        exchange(10, ["text": "ok"], reply: "Done.", tools: [])
        let built = try rows()
        XCTAssertTrue(texts(built).contains("Submitted B4 to land."))
        XCTAssertEqual(groups(built).count, 0)
    }

    func testAStoppedRunARunNoticeAndATaskRunsMessageFoldUnderTheirTasks() throws {
        let note = [
            "<orbit-run-notice task=\"\(Self.b4)\" run-session=\"\(Self.runOfB1)\" from-session=\"\(Self.runOfB1)\" from-mode=\"auto\">",
            "A run of the task “B4 Link gateway” used notify. It did not reach the account owner.",
            "Message: Background job bgj_1 ended (exit code 0)",
            "Nothing is waiting for your reply. If the owner should know or decide, use ask_owner with your recommendation.",
            "</orbit-run-notice>",
        ].joined(separator: "\n")
        exchange(0, delivery(0, "TASK_RUN_STOPPED", Self.b1, "B1 Targeted hints"), reply: "B1 is waiting on purpose; nothing to do.")
        exchange(5, ["text": note, "controlPlaneNote": note], reply: "A progress signal from B4; nothing to do.")
        exchange(10, ["text": "B4 scope note: I will keep the old route until A3 lands.",
                      "sessionMessage": ["fromSessionId": Self.runOfB1, "fromTitle": "Task: B4 Link gateway",
                                         "fromAgentName": "orbit", "fromTaskId": Self.b4]],
                 reply: "Agreed with B4’s scope note.")
        exchange(20, ["text": "ok"], reply: "Done.", tools: [])
        let built = try rows()
        let group = try XCTUnwrap(groups(built).first)
        XCTAssertEqual(OrbitExchangeFold.groupCount(group.count), "3 Orbit updates handled")
        XCTAssertEqual(OrbitExchangeFold.kinds(group), "1 project update, 1 run notice, 1 message")
        XCTAssertEqual(group.map(\.what), ["Run stopped: B1 Targeted hints", "Run notice: B4 Link gateway", "Message from B4 Link gateway"])
        XCTAssertEqual(group.map(\.whatInTask), ["Run stopped", "Run notice", "Message"])
        XCTAssertEqual(texts(built).filter { !$0.isEmpty }, ["ok", "Done."])
        // B4 waits on B1: one root, with the notice and the message under B4.
        let tree = try XCTUnwrap(OrbitExchangeFold.tree(group, lookup: lookup))
        XCTAssertEqual(tree.map(\.title), ["B1 Targeted hints"])
        XCTAssertEqual(tree[0].children.map(\.title), ["B4 Link gateway"])
        XCTAssertEqual(tree[0].children[0].exchanges.map(\.category), [.notice, .message])
    }

    func testARunNoticeIsReadOffItsWordsAndNothingElseIs() {
        let note = [
            "<orbit-run-notice task=\"34vZUH31xayU3ZWjyRWfh\" run-session=\"3y90ooHJ7OgQrKUV8KyqwZ\" from-session=\"3y90ooHJ7OgQrKUV8KyqwZ\" from-mode=\"auto\">",
            "A run of the task “A task’s delivered_sha can freeze” used notify. It did not reach the account owner.",
            "Message: Background job bgj_c06ee80b2571 ended (exit code 0)",
            "</orbit-run-notice>",
        ].joined(separator: "\n")
        let read = OrbitExchangeFold.parseRunNotice(note)
        XCTAssertEqual(read?.taskId, "34vZUH31xayU3ZWjyRWfh")
        XCTAssertEqual(read?.taskTitle, "A task’s delivered_sha can freeze")
        XCTAssertNotNil(OrbitExchangeFold.parseRunNotice(note.replacingOccurrences(of: "task=\"34vZUH31xayU3ZWjyRWfh\"", with: "task=\"\"")))
        XCTAssertNil(OrbitExchangeFold.parseRunNotice(note.replacingOccurrences(of: "task=\"34vZUH31xayU3ZWjyRWfh\"", with: "task=\"\""))?.taskId)
        XCTAssertNil(OrbitExchangeFold.parseRunNotice("<orbit-run-question task=\"x\" run-session=\"y\">\nA run asked…\n</orbit-run-question>"))
        XCTAssertNil(OrbitExchangeFold.parseRunNotice(note.replacingOccurrences(of: "</orbit-run-notice>", with: "")))
        XCTAssertNil(OrbitExchangeFold.parseRunNotice(nil))
    }

    func testATurnTheAgentHasNotAnsweredStaysTheLineItsCardDraws() throws {
        conversation()
        events.removeAll { $0.contains("\"turnId\":\"turn-2\"") && $0.contains("\"type\":\"assistant\"") }
        XCTAssertEqual(groups(try rows()).map(\.count), [2])
    }

    func testNothingFoldsWhenTheCallerDrawsEveryRow() throws {
        conversation()
        XCTAssertTrue(groups(try rows(fold: false)).isEmpty)
    }

    func testARecordLinkLandsOnTheFoldHoldingItsItem() throws {
        conversation()
        let built = try rows()
        let group = try XCTUnwrap(groups(built).first)
        let inner = try XCTUnwrap(group[1].rows.compactMap { row -> String? in
            if case .item(.assistant(let b)) = row { return b.id } else { return nil }
        }.first)
        XCTAssertEqual(TranscriptRecordAnchor.rowID(containing: inner, in: built), group.first?.id)
    }

    // MARK: The tree

    private func ex(_ ts: String, _ target: ExchangeTarget?) -> OrbitExchange {
        OrbitExchange(id: ts, ts: ts, what: "w", reply: "r\(ts)", category: .evidence, target: target)
    }

    private var lookup: ExchangeTreeLookup {
        let b1 = Self.b1, b4 = Self.b4, b4b = Self.b4b, b5 = Self.b5, run = Self.runOfB1
        return ExchangeTreeLookup(
            taskOfSession: { $0 == run ? (b1, nil) : nil },
            upstreamOf: { [b4: [b1], b4b: [b4], b5: [b4, b1]][$0] ?? [] },
            taskTitle: { [b1: "B1", b4: "B4", b4b: "B4b", b5: "B5"][$0] })
    }

    func testTheTreePutsATaskUnderThePrerequisiteInTheSameGroup() throws {
        let tree = try XCTUnwrap(OrbitExchangeFold.tree([
            ex("10", .task(id: Self.b1, title: "B1 Targeted hints")),
            ex("20", .session(id: Self.runOfB1, title: "B1 run")),
            ex("30", .task(id: Self.b4, title: nil)),
            ex("35", nil),
            ex("40", .task(id: Self.b4b, title: nil)),
            ex("50", .task(id: Self.b5, title: nil)),
        ], lookup: lookup))
        XCTAssertEqual(tree.map(\.title), ["B1 Targeted hints", OrbitExchangeFold.otherBranchTitle])
        let b1 = tree[0]
        XCTAssertEqual(b1.exchanges.map(\.id), ["10", "20"])
        // B5 waits on both B4 and B1: under the one that came first in the group, once.
        XCTAssertEqual(b1.children.map(\.title), ["B4", "B5"])
        XCTAssertEqual(b1.children[0].children.map(\.title), ["B4b"])
        XCTAssertEqual(OrbitExchangeFold.downstreamCount(b1), 3)
        XCTAssertEqual(OrbitExchangeFold.branchExchanges(b1).map(\.id), ["10", "20", "30", "40", "50"])
        XCTAssertEqual(OrbitExchangeFold.branchSummary(b1), "5 updates · 3 downstream · last: r50")
        XCTAssertTrue(tree[1].isOther)
    }

    func testASessionNoTaskIsKnownToRunJoinsEverythingElse() throws {
        let landing = "0195c0de-0000-7000-8000-0000000000ff"
        let tree = try XCTUnwrap(OrbitExchangeFold.tree([
            ex("1", .session(id: landing, title: "Land · B1")), ex("2", .task(id: Self.b1, title: nil)),
            ex("3", .session(id: landing, title: nil)),
        ], lookup: lookup))
        XCTAssertEqual(tree.map(\.title), ["B1", OrbitExchangeFold.otherBranchTitle])
        XCTAssertEqual(tree[1].exchanges.map(\.id), ["1", "3"])
        XCTAssertTrue(tree[1].isOther)
    }

    func testNoTreeForAGroupAboutOneThing() {
        XCTAssertNil(OrbitExchangeFold.tree([ex("1", .task(id: Self.b1, title: nil)), ex("2", .task(id: Self.b1, title: nil))],
                                            lookup: lookup))
        XCTAssertNil(OrbitExchangeFold.tree([ex("1", nil), ex("2", nil)], lookup: lookup))
    }

    func testATaskThisClientKnowsNothingAboutIsNamedByTheEndOfItsId() throws {
        let tree = try XCTUnwrap(OrbitExchangeFold.tree([ex("1", .task(id: Self.b1, title: nil)), ex("2", nil)],
                                                        lookup: .empty))
        XCTAssertTrue(tree[0].title.hasPrefix("Task "))
        XCTAssertEqual(tree[0].title.count, "Task ".count + 8)
    }

    func testUpstreamIsReadOffTheGraphsMarks() throws {
        let json = """
        {"marks": [
          {"kind": "TASK", "id": "m1", "taskId": "\(Self.b1)", "title": "B1", "status": "DONE"},
          {"kind": "RUN", "id": "m2", "title": "run", "taskCount": 2, "members": [
            {"taskId": "\(Self.b4)", "title": "B4", "status": "DONE"},
            {"taskId": "\(Self.b4b)", "title": "B4b", "status": "OPEN"}]},
          {"kind": "TASK", "id": "m3", "taskId": "\(Self.b5)", "title": "B5", "status": "OPEN"}],
         "edges": [{"sourceMarkId": "m1", "targetMarkId": "m2"}, {"sourceMarkId": "m2", "targetMarkId": "m3"}],
         "taskCount": 4, "truncated": false}
        """
        let graph = try JSONDecoder().decode(ProjectDependencyGraph.self, from: Data(json.utf8))
        let read = OrbitExchangeFold.upstream(from: graph)
        XCTAssertEqual(read.upstreamOf(Self.b4), [Self.b1])
        XCTAssertEqual(read.upstreamOf(Self.b4b), [Self.b4])
        XCTAssertEqual(read.upstreamOf(Self.b5), [Self.b4b])
        XCTAssertEqual(read.upstreamOf(Self.b1), [])
        XCTAssertEqual(read.taskTitle(Self.b4b), "B4b")
        XCTAssertEqual(OrbitExchangeFold.upstream(from: nil).upstreamOf(Self.b4), [])
    }

    // MARK: Words

    func testReplyGistReadsTheFirstLineAsPlainText() {
        XCTAssertEqual(OrbitExchangeFold.replyGist("我确认了 B1（[定向提示与 NATS](orbit-task:x)），它正在落地。\n\n**确认依据**"),
                       "我确认了 B1（定向提示与 NATS），它正在落地。")
        XCTAssertEqual(OrbitExchangeFold.replyGist("\n## **Verdict:** confirmed `B5`\nmore"), "Verdict: confirmed B5")
        XCTAssertEqual(OrbitExchangeFold.replyGist("- first point\n- second"), "first point")
        XCTAssertEqual(OrbitExchangeFold.replyGist("```\ncode\n```"), "code")
        XCTAssertEqual(OrbitExchangeFold.replyGist(""), "")
    }

    func testKindsCountAGroupInAFixedOrder() {
        let cats: [ExchangeCategory] = [.watch, .evidence, .evidence, .job, .ready, .watch, .evidence]
        XCTAssertEqual(OrbitExchangeFold.kinds(cats.map { OrbitExchange(id: UUID().uuidString, ts: nil, what: "", reply: "",
                                                                          category: $0, target: nil) }),
                       "3 evidence, 1 can start, 2 watches, 1 background job")
    }

    func testAsksOwnerMatchesEveryEngineSpelling() {
        XCTAssertTrue(OrbitExchangeFold.asksOwner("mcp__orbit__ask_owner"))
        XCTAssertTrue(OrbitExchangeFold.asksOwner("orbit.request_owner_action"))
        XCTAssertTrue(OrbitExchangeFold.asksOwner("ask_owner"))
        XCTAssertFalse(OrbitExchangeFold.asksOwner("mcp__orbit__task_ask_ownership"))
    }

    func testDoesNotFoldLandingCandidateCall() {
        let head = UserBubble(id: "u1", text: "From Orbit · project \"Link\" has news about B1",
                              ts: "2026-11-11T09:00:00Z", pending: false, queued: false,
                              coordinatorDelivery: CoordinatorDelivery(
                                kind: .evidenceSubmitted,
                                task: nil,
                                revision: 2, count: nil, deliveredAt: "2026-11-11T09:00:00Z",
                                toCoordinator: true))
        let call = ToolCard(id: "c1", name: "mcp__orbit__landing_submit_candidate", input: .object([:]),
                            result: "ok", resultImages: [], status: .ok, inputSeq: 2,
                            inputTruncated: false, resultSeq: 3, resultTruncated: false)
        let reply = AssistantBubble(id: "a1", text: "Submitted.", streamingText: "",
                                    ts: "2026-11-11T09:01:00Z")
        let tail = UserBubble(id: "u2", text: "Thanks", ts: "2026-11-11T09:02:00Z",
                              pending: false, queued: false)
        let rows: [TranscriptRow] = [
            .item(.user(head)),
            .item(.toolCall(call)),
            .item(.assistant(reply)),
            .item(.user(tail)),
        ]
        let folded = OrbitExchangeFold.fold(rows)
        XCTAssertFalse(folded.contains { if case .exchanges = $0 { return true }; return false })
    }

    func testFoldsInertPermissionModeLineAndReceiptsWhileKeepingActionableCards() {
        let delivery = CoordinatorDelivery(
            kind: .evidenceSubmitted,
            task: nil,
            revision: 2, count: nil, deliveredAt: "2026-11-11T09:00:00Z",
            toCoordinator: true)
        let head1 = UserBubble(id: "u1", text: "From Orbit", ts: "2026-11-11T09:00:00Z",
                               pending: false, queued: false, coordinatorDelivery: delivery)
        let reply1 = AssistantBubble(id: "a1", text: "Confirmed.", streamingText: "", ts: "2026-11-11T09:01:00Z")
        let modeLine = DeliveredDecisionCard(
            kind: .permissionModeLine(PermissionModeLine(
                id: "pm1", at: "2026-11-11T09:00:30Z", seq: 2,
                before: "Claude stays in ", mode: "Default", after: "", gap: false)),
            placement: .onArrival(afterItemID: "u1"))
        let receipt = DeliveredDecisionCard(
            kind: .evidenceDecisionReceipt(decided: RecordedEvidenceDecision(
                taskId: "t1", title: "T1", projectId: nil, evidenceRevision: "1",
                decision: .confirm, note: nil, decidedAt: "2026-11-11T09:00:40Z",
                decidedByType: "USER")),
            placement: .afterSeq(.seq(1), at: "2026-11-11T09:00:40Z"))

        let head2 = UserBubble(id: "u2", text: "From Orbit", ts: "2026-11-11T09:02:00Z",
                               pending: false, queued: false, coordinatorDelivery: delivery)
        let reply2 = AssistantBubble(id: "a2", text: "Blocked.", streamingText: "", ts: "2026-11-11T09:03:00Z")
        let escalated = DeliveredDecisionCard(kind: .escalatedItem(itemID: "item-1"),
                                              placement: .onArrival(afterItemID: "u2"))
        let tail = UserBubble(id: "u3", text: "Latest", ts: "2026-11-11T09:04:00Z",
                              pending: false, queued: false)

        let rows: [TranscriptRow] = [
            .item(.user(head1)),
            .decisionCard(modeLine),
            .decisionCard(receipt),
            .item(.assistant(reply1)),
            .item(.user(head2)),
            .decisionCard(escalated),
            .item(.assistant(reply2)),
            .item(.user(tail)),
        ]
        let folded = OrbitExchangeFold.fold(rows)
        let exchangeCount = folded.filter { if case .exchanges = $0 { return true }; return false }.count
        XCTAssertEqual(exchangeCount, 1, "turn with inert mode line & receipt folds; turn with escalatedItem stays open")
        XCTAssertTrue(folded.contains { if case .decisionCard(let c) = $0 { return c.id == escalated.id }; return false })
    }
}

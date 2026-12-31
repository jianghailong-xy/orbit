import XCTest
@testable import OrbitKit

/// Holds `SessionFailureCopy` to the golden table every client answers to
/// (`src/shared/src/sessionFailureCopy.golden.json`, the board the owner approved on 2026-12-18;
/// `sessionFailureCopy.spec.ts` asserts the web half against the same rows). Missing table =
/// failure, never a skip: a check that opts out when its subject moves is green on exactly the day
/// it stops checking. If the table moved, move this with it.
final class SessionFailureCopyParityTests: XCTestCase {
    private func golden() throws -> JSONValue {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent("src/shared/src/sessionFailureCopy.golden.json")
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try JSONDecoder().decode(JSONValue.self, from: Data(contentsOf: candidate))
            }
            dir = dir.deletingLastPathComponent()
        }
        throw XCTSkipFailure()
    }
    private struct XCTSkipFailure: Error, CustomStringConvertible {
        var description: String {
            "src/shared/src/sessionFailureCopy.golden.json not found above this file — if it moved, point this test at it; do not delete the check"
        }
    }

    private func repoFile(_ path: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(path)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw XCTSkipFailure()
    }

    private func array(_ v: JSONValue?) -> [JSONValue] {
        if case .array(let a)? = v { return a }
        return []
    }

    private func string(_ v: JSONValue?) -> String? {
        guard let v, case .string(let s) = v else { return nil }
        return s
    }

    private func input(_ json: JSONValue) -> SessionFailureCopy.CardInput {
        var reason: SessionFailureReason?
        if let r = json["reason"], case .object = r {
            reason = SessionFailureReason(class: string(r["class"]), code: string(r["code"]),
                                          said: string(r["said"]))
        }
        return SessionFailureCopy.CardInput(
            reason: reason,
            error: string(json["error"]),
            provider: string(json["provider"]),
            engine: string(json["engine"]),
            machine: string(json["machine"]),
            account: string(json["account"]),
            retrying: string(json["retrying"]),
            workRan: json["workRan"]?.boolValue ?? false,
            limit: string(json["limit"]),
            resets: string(json["resets"]),
            apiKey: json["apiKey"]?.boolValue ?? false,
            keyBalance: json["keyBalance"]?.boolValue ?? false,
            branch: string(json["branch"]))
    }

    /// Every row of the golden table: the card (title, body, tone, actions, the armed retry's note)
    /// and the phone alert's line.
    func testEveryCardOfTheGoldenTable() throws {
        let rows = array(try golden()["cards"])
        XCTAssertGreaterThanOrEqual(rows.count, 20, "the table lost its cards")
        for row in rows {
            let name = string(row["name"]) ?? "?"
            let card = SessionFailureCopy.card(input(row["input"] ?? .null))
            let expected = row["card"]
            XCTAssertEqual(card.title, string(expected?["title"]), name)
            XCTAssertEqual(card.body, string(expected?["body"]), name)
            XCTAssertEqual(card.tone.rawValue, string(expected?["tone"]), name)
            XCTAssertEqual(card.actions.map(\.rawValue), array(expected?["actions"]).compactMap { $0.stringValue }, name)
            XCTAssertEqual(card.autoRetryNote, string(expected?["autoRetryNote"]), name)
            XCTAssertEqual(SessionFailureCopy.alert(input(row["input"] ?? .null)), string(row["alert"]), name)
        }
        // Every class has a card on the board.
        for cls in SessionFailureCopy.Class.allCases {
            XCTAssertTrue(rows.contains { string($0["input"]?["reason"]?["class"]) == cls.rawValue },
                          "no golden card for \(cls.rawValue)")
        }
    }

    /// The marks, the class→mark mapping, the action labels and the details rows, against the
    /// golden tables — the chip a list row and the header draw for each class included.
    func testTheMarksActionsAndDetails() throws {
        let golden = try golden()
        for cls in SessionFailureCopy.Class.allCases {
            let key = string(golden["classMarks"]?[cls.rawValue])
            XCTAssertNotNil(key, "golden classMarks lost \(cls.rawValue)")
            let expected = golden["marks"]?[key ?? ""]
            let mark = SessionFailureCopy.marks[cls]
            XCTAssertEqual(mark?.word, string(expected?["word"]), cls.rawValue)
            XCTAssertEqual(mark?.tone.rawValue, string(expected?["tone"]), cls.rawValue)
            XCTAssertEqual(mark?.icon.rawValue, string(expected?["icon"]), cls.rawValue)
            // The SessionMark the display layer draws for the class is the golden key itself.
            XCTAssertEqual(SessionDisplay.failureMark(SessionFailureReason(class: cls.rawValue, code: nil, said: nil))?.rawValue,
                           key, cls.rawValue)
        }
        // Within AUTH, an account that needs action draws its own mark.
        let account = SessionFailureReason(class: "AUTH", code: "ACCOUNT_ACTION_REQUIRED", said: nil)
        let accountKey = string(golden["codeMarks"]?["ACCOUNT_ACTION_REQUIRED"])
        XCTAssertEqual(SessionDisplay.failureMark(account)?.rawValue, accountKey)
        let accountMark = golden["marks"]?[accountKey ?? ""]
        XCTAssertEqual(SessionFailureCopy.mark(for: account), SessionFailureCopy.accountNeedsAction)
        XCTAssertEqual(SessionFailureCopy.accountNeedsAction.word, string(accountMark?["word"]))
        XCTAssertEqual(SessionFailureCopy.accountNeedsAction.tone.rawValue, string(accountMark?["tone"]))
        XCTAssertEqual(SessionFailureCopy.accountNeedsAction.icon.rawValue, string(accountMark?["icon"]))
        for action in SessionFailureCopy.Action.allCases {
            XCTAssertEqual(action.label, string(golden["actions"]?[action.rawValue]), action.rawValue)
        }
        XCTAssertEqual(SessionFailureCopy.Details.summary, string(golden["details"]?["summary"]))
        XCTAssertEqual(SessionFailureCopy.Details.code, string(golden["details"]?["code"]))
        XCTAssertEqual(SessionFailureCopy.Details.sessionId, string(golden["details"]?["sessionId"]))
        XCTAssertEqual(SessionFailureCopy.Details.copy, string(golden["details"]?["copy"]))
        // The plain marks: Failed is the x, Retrying the arrow, in the golden words and tones.
        XCTAssertEqual(SessionMark.failed.word, string(golden["plainMarks"]?["FAILED"]?["word"]))
        XCTAssertEqual(SessionMark.failed.tone, .error)
        XCTAssertEqual(SessionMark.failed.symbol, SessionMark.orbitError.symbol)
        XCTAssertEqual(SessionMark.retrying.word, string(golden["plainMarks"]?["RETRYING"]?["word"]))
        XCTAssertEqual(SessionMark.retrying.tone, .neutral)
    }

    /// The board's first fix: a mark that is only a wait is a clock, never the x.
    func testAMarkThatIsOnlyAWaitIsAClockNeverTheX() throws {
        let iconByTone: [SessionFailureCopy.Tone: SessionFailureCopy.MarkIcon] = [.red: .x, .amber: .hand, .grey: .clock]
        for (cls, mark) in SessionFailureCopy.marks {
            XCTAssertEqual(mark.icon, iconByTone[mark.tone], cls.rawValue)
        }
        XCTAssertEqual(SessionMark.limitReached.symbol, "clock")
        XCTAssertEqual(SessionMark.providerUnavailable.symbol, "clock")
        XCTAssertEqual(SessionMark.waitingForPrerequisite.symbol, "clock")
    }

    /// No class, a class this build does not know, or an older server: the red Failed mark and the
    /// "This run failed" card, and never a crash on a mischievous key.
    func testAnUnknownClassReadsAsUnclassified() {
        for value in [nil, "SOMETHING_NEWER", "toString", "harness", ""] {
            XCTAssertNil(SessionFailureCopy.knownClass(value), value ?? "nil")
            XCTAssertNil(SessionFailureCopy.mark(for: SessionFailureReason(class: value, code: "X", said: nil)),
                         value ?? "nil")
        }
        XCTAssertNil(SessionFailureCopy.mark(for: nil))
        // The display layer keeps the plain Failed chip for all of them.
        for value in [nil, "SOMETHING_NEWER"] {
            let facts = SessionDisplayFacts(phase: .idle, released: true, lastTurnOutcome: .failed,
                                            failureReason: SessionFailureReason(class: value, code: "X", said: nil))
            XCTAssertEqual(SessionDisplay.marks(facts), [.failed], value ?? "nil")
            XCTAssertEqual(SessionDisplay.rowMarks(facts), [.failed], value ?? "nil")
            XCTAssertEqual(SessionDisplay.rowIcons(facts), [], value ?? "nil")
        }
        // A known class draws its chip; an armed retry still reads Retrying whatever the class.
        let harness = SessionDisplayFacts(phase: .idle, released: true, lastTurnOutcome: .failed,
                                          failureReason: SessionFailureReason(class: "HARNESS", code: "ENGINE_EXITED", said: nil))
        XCTAssertEqual(SessionDisplay.marks(harness), [.orbitError])
        let retrying = SessionDisplayFacts(phase: .idle, released: true, lastTurnOutcome: .failed,
                                           waitingOn: .wake,
                                           failureReason: SessionFailureReason(class: "HARNESS", code: "ENGINE_EXITED", said: nil))
        XCTAssertEqual(SessionDisplay.marks(retrying), [.retrying])
    }

    /// A session payload's `failureReason` decodes, a class a newer server added included, and a
    /// malformed one reads as absent (the contract's unknown-value rule).
    func testThePayloadFieldDecodes() throws {
        let data = try JSONSerialization.data(withJSONObject: [
            "id": "s", "title": "t", "status": "FAILED", "phase": "IDLE", "released": true,
            "lastTurnOutcome": "FAILED", "workFinished": false,
            "failureReason": ["class": "PROVIDER_LIMIT", "code": "USAGE_LIMIT", "said": nil, "canRetry": true],
        ])
        let s = try JSONDecoder().decode(Session.self, from: data)
        XCTAssertEqual(s.failureReason?.class, "PROVIDER_LIMIT")
        XCTAssertEqual(SessionDisplay.marks(s.displayFacts), [.limitReached])
        let newer = try JSONSerialization.data(withJSONObject: [
            "id": "s", "title": "t", "status": "FAILED", "phase": "IDLE", "released": true,
            "lastTurnOutcome": "FAILED", "workFinished": false,
            "failureReason": ["class": "SOMETHING_NEWER", "code": "X", "said": nil, "canRetry": false],
        ])
        XCTAssertEqual(SessionDisplay.marks(try JSONDecoder().decode(Session.self, from: newer).displayFacts), [.failed])
    }

    /// "Disconnected" is read out of the error's text only for a control plane too old to send
    /// `failureReason` (web `sessionFailedOffline`).
    func testDisconnectedIsTheOlderServersWordOnly() throws {
        func session(_ fields: [String: Any]) throws -> Session {
            var payload: [String: Any] = ["id": "s", "title": "t", "status": "FAILED", "phase": "IDLE",
                                          "released": true, "lastTurnOutcome": "FAILED",
                                          "workFinished": false, "error": "runner offline"]
            for (key, value) in fields { payload[key] = value }
            return try JSONDecoder().decode(Session.self, from: JSONSerialization.data(withJSONObject: payload))
        }
        XCTAssertEqual(SessionHeader.statusWord(for: try session([:])), "Disconnected")
        XCTAssertEqual(SessionHeader.statusWord(for: try session([
            "failureReason": ["class": "HARNESS", "code": "RUNNER_LOST", "said": nil, "canRetry": true],
        ])), "Failed")
        XCTAssertEqual(SessionHeader.statusWord(for: try session([
            "failureReason": ["class": "SOMETHING_NEWER", "code": "X", "said": nil, "canRetry": true],
        ])), "Failed")
    }

    /// The Codex start-up messages are the ones the runner writes, and classify as recorded.
    func testCodexStartupFailures() throws {
        let golden = array(try golden()["codexStartupFailures"])
        XCTAssertEqual(golden.count, SessionFailureCopy.codexStartupFailures.count)
        let runner = try repoFile("src/runner-go/codex_appserver.go")
        for (row, ours) in zip(golden, SessionFailureCopy.codexStartupFailures) {
            XCTAssertEqual(ours.error, string(row["error"]))
            XCTAssertEqual(ours.code, string(row["code"]))
            let prefix = String(ours.error.prefix(while: { $0 != ":" }))
            XCTAssertTrue(runner.contains("\"\(prefix): %w\""), prefix)
        }
    }
}

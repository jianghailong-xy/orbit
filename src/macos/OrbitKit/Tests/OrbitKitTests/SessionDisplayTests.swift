import Foundation
import XCTest
@testable import OrbitKit

/// The approved board (docs/mocks/session-display-three-states) on Mac and iPhone: for every row of the comparison
/// table (scripts/acceptance/session-three-state-check/fixture.json), the state from `phase` alone and the marks from
/// the other facts, as `SessionDisplay` decides them and as each surface that draws a session's state takes them —
/// the header word and subtitle, the task run label and shared Markdown line (`ShareMarkdown.runLabel`), the session
/// link card, the phone row's marks and VoiceOver value. With the facts absent (an older server) both functions
/// answer nil, and LegacyBaselineTests / LegacySurfacesBaselineTests hold the drawing to today's.
/// The list group (Needs you / Working) is the board's group column, except that rows 15, 27 and 29 (work running with
/// no turn: phase RUNNING) are Working, as on web: contracts/session-list-order.fixtures.json (owner 2026-11-26).
final class SessionDisplayTests: XCTestCase {
    private static let root = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    private static let now = Date(timeIntervalSince1970: 1_795_000_000)

    private func payload(row: Int) throws -> (data: Data, newFields: Bool) {
        let url = Self.root.appendingPathComponent("scripts/acceptance/session-three-state-check/fixture.json")
        let rows = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [[String: Any]]
        let r = rows[row - 1]
        return (try JSONSerialization.data(withJSONObject: r["payload"] as! [String: Any]), r["newFields"] as! Bool)
    }

    private func linkCard(_ data: Data) throws -> OrbitLinkCardContent {
        let preview = try JSONDecoder().decode(LinkPreviewSession.self, from: data)
        let ref = OrbitLinkRef(target: OrbitLinkTarget(kind: .session, id: "s"), source: .reference("orbit-session:s"))
        return OrbitLinkCardContent.preview(ref, LinkPreview(kind: .session, id: "s", state: .ok, session: preview,
                                                             task: nil, project: nil, list: nil),
                                            host: "orbitd.io", now: Self.now)
    }

    private func assertDrawn(row: Int, state: SessionDisplayState, marks: [SessionMark],
                             icons: [SessionRowIcon] = [], group: String,
                             file: StaticString = #filePath, line: UInt = #line) throws {
        let (data, newFields) = try payload(row: row)
        XCTAssertTrue(newFields, "row \(row) carries the facts", file: file, line: line)
        let s = try JSONDecoder().decode(Session.self, from: data)
        let run = try JSONDecoder().decode(SessionRef.self, from: data)
        // The two functions, from every payload kind a surface holds.
        XCTAssertEqual(SessionDisplay.state(s.displayFacts), state, "state", file: file, line: line)
        XCTAssertEqual(SessionDisplay.marks(s.displayFacts), marks, "marks", file: file, line: line)
        XCTAssertEqual(SessionDisplay.rowIcons(s.displayFacts), icons, "row icons", file: file, line: line)
        XCTAssertEqual(SessionDisplay.state(run.displayFacts), state, "task run state", file: file, line: line)
        XCTAssertEqual(SessionDisplay.marks(run.displayFacts), marks, "task run marks", file: file, line: line)
        // The session header: the state word leads, then lifecycle and time.
        XCTAssertEqual(SessionHeader.headerWord(for: s, now: Self.now), state.word, "header word", file: file, line: line)
        XCTAssertTrue(SessionHeader.subtitle(for: s, now: Self.now)?.hasPrefix("\(state.word) · Open") == true,
                      "header subtitle", file: file, line: line)
        // The task run label and the shared Markdown Runs line.
        let written = ([state.word] + marks.map(\.word)).joined(separator: " · ")
        XCTAssertEqual(ShareMarkdown.runLabel(run), written, "task run label", file: file, line: line)
        // The session link card: the state glyph and its marks.
        let card = try linkCard(data)
        XCTAssertEqual(card.sessionGlyph, state.glyph, "link card state", file: file, line: line)
        XCTAssertEqual(card.sessionMarks, marks, "link card marks", file: file, line: line)
        // The row: the state icon (shape from phase alone) and the phone row's VoiceOver value.
        XCTAssertEqual(SessionDisplay.spoken(state, marks), ([state.word] + marks.map(\.word)).joined(separator: ", "),
                       file: file, line: line)
        XCTAssertEqual(SessionDisplay.phoneRowMarks(marks).shown, marks, "no fixture case has more than two marks",
                       file: file, line: line)
        // Group membership is the board's group column.
        let section = SessionTimeGrouping.sections([s], now: Self.now).first?.title ?? ""
        XCTAssertEqual(["Needs you", "Working"].contains(section) ? section : "", group, "group", file: file, line: line)
    }

    private func assertDrawsToday(row: Int, file: StaticString = #filePath, line: UInt = #line) throws {
        let (data, newFields) = try payload(row: row)
        XCTAssertFalse(newFields, "row \(row) is the older server's", file: file, line: line)
        let s = try JSONDecoder().decode(Session.self, from: data)
        let run = try JSONDecoder().decode(SessionRef.self, from: data)
        let hit = try JSONDecoder().decode(SessionSearchHit.self, from: data)
        for facts in [s.displayFacts, run.displayFacts, hit.displayFacts] {
            XCTAssertNil(SessionDisplay.state(facts), "no state from an older server", file: file, line: line)
            XCTAssertNil(SessionDisplay.marks(facts), "no marks from an older server", file: file, line: line)
            XCTAssertEqual(SessionDisplay.rowIcons(facts), [], "no row icons from an older server", file: file, line: line)
        }
        // Every surface then takes its legacy reading, held to today's by the two baseline files.
        XCTAssertEqual(SessionHeader.headerWord(for: s, now: Self.now), SessionHeader.statusWord(for: s, now: Self.now),
                       file: file, line: line)
        XCTAssertTrue(try linkCard(data).sessionMarks.isEmpty, "no link card marks", file: file, line: line)
    }

    func testRow01_StatusPENDINGQueued_FactsPresent() throws {
        try assertDrawn(row: 1, state: .queued, marks: [], group: "Working")
    }

    func testRow02_StatusPENDINGQueued_FactsAbsent() throws {
        try assertDrawsToday(row: 2)
    }

    func testRow03_StatusRUNNING_FactsPresent() throws {
        try assertDrawn(row: 3, state: .running, marks: [], group: "Working")
    }

    func testRow04_StatusRUNNING_FactsAbsent() throws {
        try assertDrawsToday(row: 4)
    }

    func testRow05_StatusAWAITINGINPUTHeldIdle_FactsPresent() throws {
        try assertDrawn(row: 5, state: .idle, marks: [], group: "")
    }

    func testRow06_StatusAWAITINGINPUTHeldIdle_FactsAbsent() throws {
        try assertDrawsToday(row: 6)
    }

    func testRow07_StatusINTERRUPTEDHeldStoppedTurn_FactsPresent() throws {
        try assertDrawn(row: 7, state: .idle, marks: [], group: "")
    }

    func testRow08_StatusINTERRUPTEDHeldStoppedTurn_FactsAbsent() throws {
        try assertDrawsToday(row: 8)
    }

    func testRow09_StatusSUCCEEDEDTaskRunFinished_FactsPresent() throws {
        try assertDrawn(row: 9, state: .idle, marks: [], group: "")
    }

    func testRow10_StatusSUCCEEDEDTaskRunFinished_FactsAbsent() throws {
        try assertDrawsToday(row: 10)
    }

    func testRow11_StatusFAILEDReleasedByAFailedTurn_FactsPresent() throws {
        // A failure is a chip at the right end of the row's second line, never a title-line icon
        // (docs/mocks/session-failure-cards, the board's one-line-row fix).
        try assertDrawn(row: 11, state: .idle, marks: [.failed], group: "")
    }

    func testRow12_StatusFAILEDReleasedByAFailedTurn_FactsAbsent() throws {
        try assertDrawsToday(row: 12)
    }

    func testRow13_StatusCANCELLEDReleasedByEnd_FactsPresent() throws {
        try assertDrawn(row: 13, state: .idle, marks: [], group: "")
    }

    func testRow14_StatusCANCELLEDReleasedByEnd_FactsAbsent() throws {
        try assertDrawsToday(row: 14)
    }

    func testRow15_RunningAJobWithNoTurn_FactsPresent() throws {
        try assertDrawn(row: 15, state: .running, marks: [], icons: [.background], group: "Working")
    }

    func testRow16_RunningAJobWithNoTurn_FactsAbsent() throws {
        try assertDrawsToday(row: 16)
    }

    func testRow17_WaitingOnAnApproval_FactsPresent() throws {
        try assertDrawn(row: 17, state: .running, marks: [.needsYou], group: "Needs you")
    }

    func testRow18_WaitingOnAnApproval_FactsAbsent() throws {
        try assertDrawsToday(row: 18)
    }

    func testRow19_OnHoldQueuedAccountPaused_FactsPresent() throws {
        try assertDrawn(row: 19, state: .queued, marks: [.onHold], icons: [.onHold], group: "Working")
    }

    func testRow20_OnHoldQueuedAccountPaused_FactsAbsent() throws {
        try assertDrawsToday(row: 20)
    }

    func testRow21_EndedRunnerNeverConfirmed_FactsPresent() throws {
        try assertDrawn(row: 21, state: .idle, marks: [], group: "")
    }

    func testRow22_EndedRunnerNeverConfirmed_FactsAbsent() throws {
        try assertDrawsToday(row: 22)
    }

    func testRow23_OldPlainRowStoredSUCCEEDED_FactsPresent() throws {
        try assertDrawn(row: 23, state: .idle, marks: [], group: "")
    }

    func testRow24_OldPlainRowStoredSUCCEEDED_FactsAbsent() throws {
        try assertDrawsToday(row: 24)
    }

    func testRow25_EndingAfterAnInterruptedTurn_FactsPresent() throws {
        try assertDrawn(row: 25, state: .idle, marks: [], group: "")
    }

    func testRow26_EndingAfterAnInterruptedTurn_FactsAbsent() throws {
        try assertDrawsToday(row: 26)
    }

    func testRow27_ParkedEngineStartedItsOwnTurn_FactsPresent() throws {
        try assertDrawn(row: 27, state: .running, marks: [], group: "Working")
    }

    func testRow28_ParkedEngineStartedItsOwnTurn_FactsAbsent() throws {
        try assertDrawsToday(row: 28)
    }

    func testRow29_ParkedSubAgentRunning_FactsPresent() throws {
        try assertDrawn(row: 29, state: .running, marks: [], group: "Working")
    }

    func testRow30_ParkedSubAgentRunning_FactsAbsent() throws {
        try assertDrawsToday(row: 30)
    }

    func testRow31_ParkedWillWakeWatchOrWakeUp_FactsPresent() throws {
        // Idle is Idle: a watch or wake-up to come draws no mark and no row line of its own; it is the Will resume
        // title-line icon (the owner, 2026-11-27).
        try assertDrawn(row: 31, state: .idle, marks: [], icons: [.willResume], group: "")
        let s = try JSONDecoder().decode(Session.self, from: try payload(row: 31).0)
        XCTAssertTrue(s.resumesOnItsOwn)
        XCTAssertEqual(SessionLine.make(for: s, live: true), SessionLine(text: "Idle", tone: .preview))
    }

    func testRow32_ParkedWillWakeWatchOrWakeUp_FactsAbsent() throws {
        try assertDrawsToday(row: 32)
    }

    func testRow33_UnknownStatusNoCapabilitiesHeld_FactsPresent() throws {
        try assertDrawn(row: 33, state: .idle, marks: [], group: "")
    }

    func testRow34_UnknownStatusNoCapabilitiesHeld_FactsAbsent() throws {
        try assertDrawsToday(row: 34)
    }

    func testRow35_UnknownStatusNoCapabilitiesReleased_FactsPresent() throws {
        try assertDrawn(row: 35, state: .idle, marks: [], group: "")
    }

    func testRow36_UnknownStatusNoCapabilitiesReleased_FactsAbsent() throws {
        try assertDrawsToday(row: 36)
    }

    // MARK: the rules beyond the fixture

    private func facts(_ phase: SessionPhase = .idle, released: Bool = false, outcome: SessionTurnOutcome? = nil,
                       waitingOn: SessionWaitingOn? = nil, endReason: String? = nil, workFinished: Bool = false,
                       activity: String? = nil, pendingApprovals: Int? = nil,
                       runningBgCount: Int? = nil, runnerUnreachable: Bool? = nil) -> SessionDisplayFacts {
        SessionDisplayFacts(phase: phase, released: released, lastTurnOutcome: outcome, waitingOn: waitingOn,
                            endReason: endReason, workFinished: workFinished, activity: activity,
                            pendingApprovals: pendingApprovals, runningBgCount: runningBgCount,
                            runnerUnreachable: runnerUnreachable)
    }

    /// A hold by a paused account (`holdReason` ACCOUNT_PAUSED) is the amber Account paused mark, a chip on a list row
    /// rather than the On hold icon; any other hold, and a reason this client does not know, stays On hold.
    func testAPausedAccountsHoldIsAccountPausedInAmberAndAChip() throws {
        var paused = facts(.pending, waitingOn: .hold)
        paused.holdReason = .accountPaused
        XCTAssertEqual(SessionDisplay.marks(paused), [.accountPaused])
        XCTAssertEqual(SessionDisplay.rowMarks(paused), [.accountPaused])
        XCTAssertEqual(SessionDisplay.rowIcons(paused), [])
        XCTAssertEqual(SessionMark.accountPaused.word, "Account paused")
        XCTAssertEqual(SessionMark.accountPaused.tone, .warning)
        XCTAssertEqual(SessionDisplay.written(.queued, [.accountPaused]), "Queued · Account paused")
        XCTAssertEqual(SessionDisplay.marks(facts(.pending, waitingOn: .hold)), [.onHold])
        let data = try JSONSerialization.data(withJSONObject: [
            "id": "s", "title": "t", "status": "PENDING", "phase": "PENDING", "released": false,
            "waitingOn": "HOLD", "holdReason": "SOMETHING_NEW",
        ])
        XCTAssertEqual(SessionDisplay.marks(try JSONDecoder().decode(Session.self, from: data).displayFacts), [.onHold])
    }

    /// A conversation whose runner is not answering carries the grey Runner unreachable mark, last, as
    /// the web's `sessionMarks` pushes it.
    func testARunnerThatIsNotAnsweringIsTheLastMarkAndGrey() throws {
        XCTAssertEqual(SessionDisplay.marks(facts(runnerUnreachable: true)), [.runnerUnreachable])
        XCTAssertEqual(SessionDisplay.marks(facts(waitingOn: .hold, runnerUnreachable: true)),
                       [.onHold, .runnerUnreachable])
        XCTAssertEqual(SessionMark.runnerUnreachable.tone, .neutral)
        XCTAssertEqual(SessionMark.runnerUnreachable.word, "Runner unreachable")
    }

    /// Owner 2026-11-25: no Disconnected mark. A released failure is Failed whatever its error says; nothing reads
    /// the error text.
    func testAReleasedFailureWhoseRunnerWentOfflineIsFailedLikeAnyOther() throws {
        let data = try JSONSerialization.data(withJSONObject: [
            "id": "s", "title": "t", "status": "FAILED", "phase": "IDLE", "released": true,
            "lastTurnOutcome": "FAILED", "workFinished": false, "error": "runner offline"])
        let s = try JSONDecoder().decode(Session.self, from: data)
        XCTAssertEqual(SessionDisplay.state(s.displayFacts), .idle)
        XCTAssertEqual(SessionDisplay.marks(s.displayFacts), [.failed])
        XCTAssertFalse(SessionMark.allCases.map(\.word).contains("Disconnected"))
    }

    func testAReleasedFailureWithARetryArmedIsRetryingNotFailed() {
        XCTAssertEqual(SessionDisplay.marks(facts(released: true, outcome: .failed, waitingOn: .wake)), [.retrying])
    }

    func testAFailureWithAnEndAskedForIsNotFailed() {
        XCTAssertEqual(SessionDisplay.marks(facts(released: true, outcome: .failed, endReason: "ended")), [])
    }

    /// A move let it go (board docs/mocks/session-move-released): drawn as the idle session it was —
    /// no Ended mark, the idle word and glyph — while still released, so a send resumes it.
    func testASessionAMoveLetGoReadsAsTheIdleSessionItWas() throws {
        XCTAssertEqual(SessionDisplay.marks(facts(released: true, outcome: .answered, endReason: "moved")), [])
        XCTAssertTrue(SessionDisplay.releasedByMove(facts(released: true, endReason: "moved")))
        XCTAssertFalse(SessionDisplay.releasedByMove(facts(released: true, endReason: "ended")))
        XCTAssertFalse(SessionDisplay.releasedByMove(facts(endReason: "moved")), "held: nothing to hide")
        let data = try JSONSerialization.data(withJSONObject: [
            "id": "s", "title": "t", "status": "CANCELLED", "phase": "IDLE", "released": true,
            "lastTurnOutcome": "ANSWERED", "endReason": "moved", "workFinished": false])
        let s = try JSONDecoder().decode(Session.self, from: data)
        XCTAssertEqual(SessionDisplay.state(s.displayFacts), .idle)
        XCTAssertEqual(SessionDisplay.marks(s.displayFacts), [])
        XCTAssertEqual(s.displayRunState, .awaitingInput)
        XCTAssertNotEqual(SessionStatusGlyph.make(for: s).label, "Ended")
        XCTAssertEqual(s.released, true, "still released: the next message resumes it")
    }

    func testPendingApprovalsAloneMakeNeedsYou() {
        XCTAssertEqual(SessionDisplay.marks(facts(.running, activity: "TURN", pendingApprovals: 2)), [.needsYou])
    }

    func testAProcessLeftUpUnderAHeldSessionIsTheBackgroundRowIcon() {
        XCTAssertEqual(SessionDisplay.marks(facts(runningBgCount: 1)), [])
        XCTAssertEqual(SessionDisplay.rowIcons(facts(runningBgCount: 1)), [.background])
        XCTAssertEqual(SessionDisplay.rowIcons(facts(released: true, runningBgCount: 1)), [])
    }

    /// A list row draws On hold as a title-line icon; a failure — Failed, Retrying or a class's
    /// mark — is a chip beside it (docs/mocks/session-failure-cards; web `sessionRowMarks`). Failed
    /// and Retrying stay `SessionRowIcon`s for the project rows that draw them.
    func testAListRowDrawsOnHoldAsAnIconAndAFailureAsAChip() {
        let failed = facts(released: true, outcome: .failed, pendingApprovals: 1)
        XCTAssertEqual(SessionDisplay.marks(failed), [.needsYou, .failed])
        XCTAssertEqual(SessionDisplay.rowMarks(failed), [.needsYou, .failed])
        XCTAssertEqual(SessionDisplay.rowIcons(failed), [])
        XCTAssertEqual(SessionDisplay.rowIcons(facts(.pending, waitingOn: .hold, runningBgCount: 1)), [.onHold, .background])
        XCTAssertNil(SessionDisplay.rowMarks(SessionDisplayFacts(phase: nil, released: nil)))
        XCTAssertEqual(SessionRowIcon.allCases.filter { $0.tone != .neutral }, [.failed])
        XCTAssertEqual(SessionRowIcon.failed.symbol, SessionMark.failed.symbol)
    }

    func testAWakeUnderAHeldSessionIsTheWillResumeRowIconAfterBackground() {
        XCTAssertEqual(SessionDisplay.rowIcons(facts(waitingOn: .wake, activity: "BACKGROUND_JOB")), [.background, .willResume])
        XCTAssertEqual(SessionDisplay.rowIcons(facts(released: true, outcome: .failed, waitingOn: .wake)), [])
        XCTAssertEqual(SessionDisplay.rowMarks(facts(released: true, outcome: .failed, waitingOn: .wake)), [.retrying])
        XCTAssertEqual(SessionDisplay.rowIcons(SessionDisplayFacts(phase: nil, released: nil, runningBgCount: 1)), [])
    }

    func testMarksAreDrawnInTheBoardsOrderAndAPhoneRowShowsTwoThenACount() {
        let marks = SessionDisplay.marks(facts(released: true, outcome: .failed, waitingOn: .hold, pendingApprovals: 1))!
        XCTAssertEqual(marks, [.needsYou, .failed, .onHold])
        let row = SessionDisplay.phoneRowMarks(marks)
        XCTAssertEqual(row.shown, [.needsYou, .failed])
        XCTAssertEqual(row.more, "+1")
        XCTAssertNil(SessionDisplay.phoneRowMarks([.onHold]).more)
    }

    func testOnlyPhaseAndReleasedTogetherCountAsTheFacts() {
        XCTAssertNil(SessionDisplay.state(SessionDisplayFacts(phase: .idle, released: nil)))
        XCTAssertNil(SessionDisplay.state(SessionDisplayFacts(phase: nil, released: true)))
        XCTAssertEqual(SessionDisplay.state(SessionDisplayFacts(phase: .pending, released: false)), .queued)
    }

    func testStateIconsAreAClockTheSpinnerAndAnEmptyCircleAndOnlyRunningIsColoured() {
        XCTAssertEqual(SessionDisplayState.queued.glyph, SessionStatusGlyph(shape: .symbol("clock"), tone: .neutral, label: "Queued"))
        XCTAssertEqual(SessionDisplayState.running.glyph, SessionStatusGlyph(shape: .spinner, tone: .brand, label: "Running"))
        XCTAssertEqual(SessionDisplayState.idle.glyph, SessionStatusGlyph(shape: .symbol("message"), tone: .neutral, label: "Idle"))
        XCTAssertEqual(SessionMark.allCases.filter { $0.tone != .neutral },
                       [.needsYou, .failed, .accountPaused, .orbitError, .signInNeeded, .accountNeedsAction, .setupNeeded,
                        .messageRefused, .checkFailed])
        XCTAssertEqual(SessionMark.needsYou.tone, .warning)
        XCTAssertEqual(SessionMark.accountPaused.tone, .warning)
        XCTAssertEqual(SessionMark.failed.tone, .error)
    }

    /// The words are the board's (`capture/rules.mjs`, which web, Mac, iPhone and Android all port), minus
    /// Disconnected; the state words are `STATES`, the marks `MARKS`, each with its tone.
    func testEveryWordAndToneIsTheBoardsRulesFile() throws {
        let rules = try String(contentsOf: Self.root
            .appendingPathComponent("docs/mocks/session-display-three-states/capture/rules.mjs"), encoding: .utf8)
        for (key, state) in [("PENDING", SessionDisplayState.queued), ("RUNNING", .running), ("IDLE", .idle)] {
            XCTAssertTrue(rules.contains("\(key): { word: '\(state.word)'"), "STATES.\(key) says \(state.word)")
        }
        // The six classic marks; the nine failure marks are the golden copy table's, checked by
        // SessionFailureCopyParityTests against sessionFailureCopy.golden.json instead.
        let classics: [SessionMark] = [.needsYou, .failed, .retrying, .onHold, .accountPaused, .runnerUnreachable]
        let keys: [SessionMark: String] = [.needsYou: "NEEDS_YOU", .failed: "FAILED", .retrying: "RETRYING",
                                           .onHold: "ON_HOLD", .accountPaused: "ACCOUNT_PAUSED",
                                           .runnerUnreachable: "RUNNER_UNREACHABLE"]
        let tones: [SessionStatusGlyph.Tone: String] = [.warning: "amber", .error: "red", .neutral: "grey"]
        for mark in classics {
            let key = keys[mark]!
            XCTAssertTrue(rules.contains("\(key): { word: '\(mark.word)'"), "MARKS.\(key) says \(mark.word)")
            XCTAssertTrue(rules.contains("\(key): { word: '\(mark.word)', icon: '")
                          && rules.components(separatedBy: "\(key): { word: '\(mark.word)', icon: '")[1]
                            .prefix(while: { $0 != "\n" }).contains("tone: '\(tones[mark.tone]!)'"), "MARKS.\(key) tone")
        }
        // The drawing order is the order MARKS declares them in.
        let marksBlock = rules.components(separatedBy: "export const MARKS = {")[1].components(separatedBy: "};")[0]
        let declared = marksBlock.components(separatedBy: "\n")
            .compactMap { line -> String? in
                let t = line.trimmingCharacters(in: .whitespaces)
                guard let colon = t.firstIndex(of: ":"), t[colon...].hasPrefix(": { word:") else { return nil }
                return String(t[..<colon])
            }
            // Disconnected was never drawn; Interrupted, Background, Will resume, Finished and Ended are not marks since
            // the owner's 2026-11-27 change (Background and Will resume are `SessionRowIcon`s).
            .filter { Set(keys.values).contains($0) }
        XCTAssertEqual(declared, classics.map { keys[$0]! })
    }

    /// The web's two functions (src/web/src/lib/sessionDisplay.ts) say the same words, give each mark the same tone,
    /// declare the marks in the same order and join them the same way, so a shared Markdown line reads alike.
    func testTheWebsDisplayFunctionsSayTheSameWords() throws {
        let web = try String(contentsOf: Self.root.appendingPathComponent("src/web/src/lib/sessionDisplay.ts"), encoding: .utf8)
        let en = OrbitL10n(.en)
        for (key, name, state) in [("PENDING", "sessions.displayQueued", SessionDisplayState.queued),
                                   ("RUNNING", "sessions.displayRunning", .running), ("IDLE", "sessions.displayIdle", .idle)] {
            XCTAssertTrue(web.contains("\(key): { key: '\(name)'"), "web says \(name) for \(key)")
            XCTAssertEqual(en.t(name), state.word)
            XCTAssertEqual(state.localizedWord(en), state.word)
        }
        // The six classic marks, as above; the failure marks spread into web's table from the
        // shared copy table, and the golden parity test holds Swift to that same table.
        let classics: [SessionMark] = [.needsYou, .failed, .retrying, .onHold, .accountPaused, .runnerUnreachable]
        let keys: [SessionMark: String] = [.needsYou: "NEEDS_YOU", .failed: "FAILED", .retrying: "RETRYING",
                                           .onHold: "ON_HOLD", .accountPaused: "ACCOUNT_PAUSED",
                                           .runnerUnreachable: "RUNNER_UNREACHABLE"]
        let words: [SessionMark: String] = [.needsYou: "common.needsYou", .failed: "sessions.displayFailed",
                                            .retrying: "sessions.displayRetrying", .onHold: "sessions.displayOnHold",
                                            .accountPaused: "sessions.displayAccountPaused",
                                            .runnerUnreachable: "sessions.displayRunnerUnreachable"]
        let tones: [SessionStatusGlyph.Tone: String] = [.warning: "amber", .error: "red", .neutral: "grey"]
        for mark in classics {
            XCTAssertTrue(web.contains("\(keys[mark]!): { key: '\(words[mark]!)', tone: '\(tones[mark.tone]!)' }"),
                          "web SESSION_MARKS.\(keys[mark]!)")
            XCTAssertEqual(en.t(words[mark]!), mark.word)
            XCTAssertEqual(mark.localizedWord(en), mark.word)
        }
        XCTAssertTrue(web.contains("SESSION_FAILURE_MARK_KEYS"), "web's failure classes are in its marks")
        let block = web.components(separatedBy: "const MARKS = {")[1].components(separatedBy: "} as const")[0]
        let declared = block.components(separatedBy: "\n").compactMap { line -> String? in
            let t = line.trimmingCharacters(in: .whitespaces)
            guard let colon = t.firstIndex(of: ":"), t[colon...].hasPrefix(": { key: '") else { return nil }
            return String(t[..<colon])
        }
        XCTAssertEqual(declared, classics.map { keys[$0]! })
        XCTAssertTrue(web.contains("return [state.word, ...marks.map((m) => sessionMarkWord(m, t))].join(' · ');"))
        XCTAssertEqual(SessionDisplay.written(.idle, [.needsYou]), "Idle · Needs you")
        for (icon, key, name) in [(SessionRowIcon.failed, "FAILED", "sessions.displayFailed"),
                                  (.retrying, "RETRYING", "sessions.displayRetrying"), (.onHold, "ON_HOLD", "sessions.displayOnHold"),
                                  (.background, "BACKGROUND", "sessions.displayBackground"),
                                  (.willResume, "WILL_RESUME", "sessions.displayWillResume")] {
            XCTAssertTrue(web.contains("  \(key): '\(name)',"), "web SESSION_ROW_ICON_TIPS.\(key)")
            XCTAssertEqual(en.t(name), icon.tip)
        }
    }
}

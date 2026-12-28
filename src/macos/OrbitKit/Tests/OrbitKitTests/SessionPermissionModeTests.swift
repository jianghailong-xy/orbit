import Foundation
import XCTest
@testable import OrbitKit

final class SessionPermissionModeTests: XCTestCase {
    func testOlderSessionsAndListRowsDecodeWithoutHistory() throws {
        let older = try session(#"{"id":"s","status":"RUNNING","permissionMode":"auto"}"#)
        XCTAssertEqual(older.permissionMode, "auto")
        XCTAssertNil(older.actualPermissionMode)
        XCTAssertNil(older.permissionModeChanges)

        let list = try session(#"""
        {"id":"s","status":"RUNNING","permissionMode":"auto","actualPermissionMode":"default",
         "actualPermissionModeAt":"2026-11-22T12:00:00.000Z"}
        """#)
        XCTAssertEqual(list.permissionMode, "auto")
        XCTAssertEqual(list.actualPermissionMode, "default")
        XCTAssertEqual(list.actualPermissionModeAt, "2026-11-22T12:00:00.000Z")
        XCTAssertNil(list.permissionModeChanges)
    }

    private let opus = ModeFacts(intent: .auto, modelHasAuto: true, modelLabel: "Opus 5.5")
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func iso(_ date: Date) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: date)
    }

    func testConfirmedModeAndPreStartDisplay() {
        let running = ModeCapsule(facts: opus, actual: "auto", latest: nil, now: now)
        XCTAssertEqual(running.label, "Auto")
        XCTAssertEqual(running.gap, .none)
        XCTAssertNil(running.reason)
        // Before it runs: the mode it will start in.
        var plan = opus
        plan.intent = .plan
        XCTAssertEqual(ModeCapsule(facts: plan, actual: nil, latest: nil, now: now).label, "Plan")
    }

    /// Board ② A1, short: Claude started below Auto and the runner is switching it — "Default → Auto" with a spinner.
    func testReportedGapIsASwitchUnderWayThenAGapThatLasts() {
        var report = change(from: "auto", to: "default", cause: "ENGINE_REPORT")
        report = SessionPermissionModeChange(fromMode: report.fromMode, toMode: report.toMode, cause: report.cause,
                                             client: nil, at: iso(now.addingTimeInterval(-5)))
        let switching = ModeCapsule(facts: opus, actual: "default", latest: report, now: now)
        XCTAssertEqual(switching.label, "Default → Auto")
        XCTAssertEqual(switching.gap, .switching)
        XCTAssertEqual(switching.reason?.lead, "Running in Default.")
        XCTAssertEqual(switching.reason?.rest, "Claude started below the Auto you asked for; the runner is switching it to Auto now.")
        XCTAssertNotNil(switching.switchingUntil)
        let later = ModeCapsule(facts: opus, actual: "default", latest: report, now: now.addingTimeInterval(60))
        XCTAssertEqual(later.label, "Default")
        XCTAssertEqual(later.gap, .lasting)
        XCTAssertEqual(later.reason?.rest, "Claude started below the Auto you asked for, and the runner hasn’t switched it back.")
    }

    func testClaimSubstitutionExplainsRootRunnerAsAGapThatLasts() {
        let claim = change(from: nil, to: "auto", cause: "CLAIM")
        let facts = ModeFacts(intent: .bypass, modelHasAuto: true, modelLabel: "Opus 5.5", runsAsRoot: true)
        let gap = ModeCapsule(facts: facts, actual: "auto", latest: claim, now: now)
        XCTAssertEqual(gap.label, "Auto")
        XCTAssertEqual(gap.gap, .lasting)
        XCTAssertEqual(gap.reason?.text, "Running in Auto. You asked for Bypass, but Bypass can’t run on a root runner.")
    }

    /// Board ② A1, lasting, and ④ C1: a model with no Auto. The capsule is "• Default", its head the board's words, and
    /// Auto's row says what the session does instead.
    func testAModelWithNoAutoIsAGapThatLastsAndAutoSaysWhatRunsInstead() {
        let haiku = ModeFacts(intent: .auto, modelHasAuto: false, modelLabel: "Haiku 4.5")
        let before = ModeCapsule(facts: haiku, actual: nil, latest: nil, now: now)
        XCTAssertEqual(before.label, "Default")
        XCTAssertEqual(before.gap, .lasting)
        XCTAssertEqual(before.reason?.text, "Starts in Default. Haiku 4.5 has no Auto; your pick stays Auto and applies on a model that has it.")
        XCTAssertEqual(haiku.autoMenuNote(started: false), "Not on Haiku 4.5, starts in Default")
        let running = ModeCapsule(facts: haiku, actual: "default", latest: change(from: "auto", to: "default", cause: "OWNER_PICK"), now: now)
        XCTAssertEqual(running.gap, .lasting)
        XCTAssertEqual(running.reason?.text, "Running in Default. You asked for Auto, but Haiku 4.5 has no Auto. Pick a model with Auto to get it back.")
        XCTAssertEqual(haiku.autoMenuNote(started: true), "Not on Haiku 4.5, runs as Default")
        XCTAssertNil(opus.autoMenuNote(started: true))
        XCTAssertNil(ModeFacts(intent: .auto, engine: "codex", modelHasAuto: false).autoMenuNote(started: true))
    }

    /// The board's order (web `MODE_OPTIONS`), and Bypass on a root runner in the shared copy
    /// (`describePermissionMode`'s shortNote, src/shared/src/permissionSemantics.ts).
    func testTheMenuListsTheBoardsOrderAndBypassSaysWhyOnARootRunner() throws {
        XCTAssertEqual(AgentDefaults.permissionModes.map(AgentDefaults.label),
                       ["Default", "Plan", "Accept Edits", "Auto", "Don't Ask", "Bypass"])
        XCTAssertEqual(Set(AgentDefaults.permissionModes), Set(PermissionMode.allCases))
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        while !FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/shared").path) { dir.deleteLastPathComponent() }
        let semantics = try String(contentsOf: dir.appendingPathComponent("src/shared/src/permissionSemantics.ts"), encoding: .utf8)
        XCTAssertTrue(semantics.contains("shortNote: 'unavailable on a root runner',"))
        XCTAssertEqual(ModeFacts.rootRunnerNote, "Unavailable on a root runner")
    }

    func testDetailDecodesAndPlacesAttributedModeChangesInTranscript() throws {
        let detail = try session(#"""
        {"id":"s","status":"RUNNING","permissionMode":"auto","actualPermissionMode":"auto",
         "actualPermissionModeAt":"2026-11-22T12:00:03.000Z",
         "permissionModeChanges":[
           {"fromMode":null,"toMode":"auto","cause":"CLAIM","client":null,"at":"2026-11-22T12:00:00.000Z"},
           {"fromMode":"auto","toMode":"default","cause":"OWNER_PICK","client":"ios","at":"2026-11-22T12:00:02.000Z"},
           {"fromMode":"default","toMode":"auto","cause":"RUNNER_CORRECTION","client":null,"at":"2026-11-22T12:00:03.000Z"}
         ]}
        """#)
        XCTAssertEqual(try JSONDecoder().decode(Session.self, from: JSONEncoder().encode(detail)), detail)
        let changes = try XCTUnwrap(detail.permissionModeChanges)
        XCTAssertNil(changes[0].fromMode)
        // A first claim in the mode asked for says nothing; the rest say who made them, the mode's name apart (bold).
        let lines = PermissionModeLine.lines(changes, facts: opus, actual: "auto")
        XCTAssertEqual(lines.map(\.text), [
            "Mode set to Default by you, on iPhone",
            "Mode set back to Auto by the runner — Claude had started in Default",
        ])
        XCTAssertEqual(lines.map(\.mode), ["Default", "Auto"])
        XCTAssertEqual(lines.map(\.before), ["Mode set to ", "Mode set back to "])

        let cards = lines.map {
            DeliveredDecisionCard(kind: .permissionModeLine($0),
                                  placement: .afterSeq(.seq(1), at: $0.at))
        }
        var state = TranscriptState()
        state.items = [.user(UserBubble(id: "message", text: "Hello", ts: "2026-11-22T12:00:01.000Z",
                                        pending: false, queued: false, seq: 1))]
        let rows = TranscriptRows.build(state: state, statusCards: [], canPageOlder: false,
                                        showWorkingIndicator: false, decisionCards: cards)
        XCTAssertEqual(rows.map(\.id), ["message", cards[0].id, cards[1].id, "transcript-bottom"])
    }

    /// The board's B1 copy, one per client: "by you, on <where>", with a comma.
    func testAnOwnerPickSaysWhereTheOwnerWas() {
        let said = ["web", "ios", "macos", "android", "terminal", nil].map { client -> String in
            let pick = SessionPermissionModeChange(fromMode: "auto", toMode: "acceptEdits", cause: "OWNER_PICK", client: client,
                                                   at: "2026-11-22T12:00:00.000Z", seq: 2)
            var facts = opus
            facts.intent = .acceptEdits
            return PermissionModeLine.lines([pick], facts: facts, actual: "acceptEdits")[0].text
        }
        XCTAssertEqual(said, [
            "Mode set to Accept Edits by you, on the web", "Mode set to Accept Edits by you, on iPhone",
            "Mode set to Accept Edits by you, on Mac", "Mode set to Accept Edits by you, on Android",
            "Mode set to Accept Edits by you, in the terminal", "Mode set to Accept Edits by you",
        ])
        let orbit = SessionPermissionModeChange(fromMode: "auto", toMode: "default", cause: "ORBIT_CHANGE", client: "orbit",
                                                at: "2026-11-22T12:00:00.000Z")
        XCTAssertEqual(PermissionModeLine.lines([orbit], facts: ModeFacts(intent: .default), actual: "default")[0].text,
                       "Mode set to Default by Orbit")
        let respawn = SessionPermissionModeChange(fromMode: "default", toMode: "auto", cause: "RESPAWN", client: nil,
                                                  at: "2026-11-22T12:00:00.000Z")
        XCTAssertEqual(PermissionModeLine.lines([respawn], facts: opus, actual: "auto")[0].text, "Claude restarted; mode Auto re-applied")
    }

    /// Task 35BWKjWczApDC0Kb7h0Bg: Claude's status frame lands first and is recorded as its report; the setconfig's ack then
    /// puts that row (same seq) down to the owner's pick. The open transcript takes the relabel from the next detail read
    /// and says who made it, with no relaunch.
    func testAReportRelabelledAsTheOwnersPickIsTakenFromTheNextDetail() {
        let claim = SessionPermissionModeChange(fromMode: nil, toMode: "auto", cause: "CLAIM", client: nil,
                                                at: "2026-11-22T12:00:00.000Z", seq: 1)
        let report = SessionPermissionModeChange(fromMode: "auto", toMode: "acceptEdits", cause: "ENGINE_REPORT", client: nil,
                                                 at: "2026-11-22T12:00:02.000Z", seq: 2)
        let held = ModeChangeHistory().adopt([claim, report], hasMore: false)
        var facts = opus
        facts.intent = .acceptEdits
        XCTAssertEqual(PermissionModeLine.lines(held.changes, facts: facts, actual: "acceptEdits").map(\.text),
                       ["Claude started in Accept Edits"])
        let pick = SessionPermissionModeChange(fromMode: "auto", toMode: "acceptEdits", cause: "OWNER_PICK", client: "ios",
                                               at: "2026-11-22T12:00:02.000Z", seq: 2)
        let relabelled = held.adopt([claim, pick], hasMore: false)
        XCTAssertNotEqual(relabelled, held)
        XCTAssertEqual(relabelled.changes.map(\.cause), ["CLAIM", "OWNER_PICK"])
        XCTAssertEqual(PermissionModeLine.lines(relabelled.changes, facts: facts, actual: "acceptEdits").map(\.text),
                       ["Mode set to Accept Edits by you, on iPhone"])
        XCTAssertEqual(relabelled.adopt([claim, pick], hasMore: false), relabelled, "a read that adds nothing keeps what is held")
    }

    // A correction Claude refused (`permission_mode_correction_failed`): a gap that lasts at once, in the CLI's words.

    private let words = "Cannot set permission mode to auto: auto mode unavailable for this model"

    private func refusalEvent(seq: Int = 7, ts: String = "2026-11-22T12:00:01.000Z") throws -> RunEvent {
        let json = """
        {"seq":\(seq),"type":"system","ts":"\(ts)","payload":{"subtype":"permission_mode_correction_failed",
         "mode":"default","requested":"auto","reason":"\(words)"}}
        """
        return try JSONDecoder().decode(RunEvent.self, from: Data(json.utf8))
    }

    func testRefusedCorrectionIsALastingGapWithTheCLIWordsNotSwitching() throws {
        let refusal = try XCTUnwrap(PermissionModeRefusal(event: refusalEvent()))
        XCTAssertEqual(refusal, PermissionModeRefusal(seq: 7, at: "2026-11-22T12:00:01.000Z", mode: "default",
                                                      requested: "auto", reason: words))
        let report = SessionPermissionModeChange(fromMode: "auto", toMode: "default", cause: "ENGINE_REPORT", client: nil,
                                                 at: "2026-11-22T12:00:01.500Z", seq: 2)
        let gap = ModeCapsule(facts: opus, actual: "default", latest: report, refusal: refusal,
                              now: try XCTUnwrap(PermissionModeRefusal.instant(report.at)))
        XCTAssertEqual(gap.label, "Default")
        XCTAssertEqual(gap.gap, .lasting)
        XCTAssertEqual(gap.reason?.lead, "Running in Default.")
        XCTAssertEqual(gap.reason?.rest, "You asked for Auto, but the runner couldn’t switch Claude to it: \(words).")
        // The lines as the web draws them: Claude's report said plainly, then the refusal, the gap's own line, in amber.
        let lines = PermissionModeLine.lines([report], facts: opus, actual: "default", refusals: [refusal])
        XCTAssertEqual(lines.map(\.text), [
            "Claude started in Default",
            "Claude stays in Default — the runner couldn’t switch it to Auto: \(words)",
        ])
        XCTAssertEqual(lines.map(\.gap), [false, true])
        XCTAssertEqual(lines[0].at, refusal.at, "the report is placed with the refusal that answers it")
        // Without the refusal the same report still reads as the runner switching it.
        XCTAssertEqual(ModeCapsule(facts: opus, actual: "default", latest: report,
                                   now: try XCTUnwrap(PermissionModeRefusal.instant(report.at))).gap, .switching)
    }

    func testTheNextChangeEndsARefusal() throws {
        let refusal = try XCTUnwrap(PermissionModeRefusal(event: refusalEvent()))
        let corrected = SessionPermissionModeChange(fromMode: "default", toMode: "auto", cause: "RUNNER_CORRECTION",
                                                    client: nil, at: "2026-11-22T12:05:00.000Z")
        XCTAssertFalse(refusal.stands(latest: corrected, actual: "auto"))
        let respawn = SessionPermissionModeChange(fromMode: "auto", toMode: "default", cause: "RESPAWN",
                                                  client: nil, at: "2026-11-22T12:20:00.000Z")
        XCTAssertFalse(refusal.stands(latest: respawn, actual: "default"), "a later re-spawn makes its own attempt")
        let corrected2 = #"{"seq":3,"type":"system","payload":{"subtype":"permission_mode_corrected","mode":"auto"}}"#
        XCTAssertNil(PermissionModeRefusal(event: try JSONDecoder().decode(RunEvent.self, from: Data(corrected2.utf8))))
    }

    func testRefusalCardIsARecordPlacedAtTheRunnersReport() throws {
        let refusal = try XCTUnwrap(PermissionModeRefusal(event: refusalEvent()))
        let line = try XCTUnwrap(PermissionModeLine.lines([], facts: opus, actual: "default", refusals: [refusal]).first)
        let card = DeliveredDecisionCard(kind: .permissionModeLine(line),
                                         placement: .afterSeq(.seq(7), at: line.at))
        XCTAssertTrue(card.kind.isRecord)
        XCTAssertEqual(card.id, "permission-mode-refused-7")
    }

    func testClaimLineIsWordedFromTheServersRequestedModeAndReason() throws {
        let detail = try session(#"""
        {"id":"s","status":"RUNNING","permissionMode":"bypassPermissions","actualPermissionMode":"auto",
         "permissionModeChanges":[
           {"fromMode":null,"toMode":"auto","cause":"CLAIM","client":null,"at":"2026-11-22T12:00:00.000Z",
            "requestedMode":"bypassPermissions","reason":"ROOT_RUNNER"}
         ]}
        """#)
        let claim = try XCTUnwrap(detail.permissionModeChanges?.first)
        XCTAssertEqual(claim.requestedMode, "bypassPermissions")
        XCTAssertEqual(claim.reason, "ROOT_RUNNER")
        let root = ModeFacts(intent: .bypass, modelHasAuto: true, modelLabel: "Opus 5.5", runsAsRoot: true)
        let line = try XCTUnwrap(PermissionModeLine.lines([claim], facts: root, actual: "auto").first)
        XCTAssertEqual(line.text, "Started in Auto, not Bypass — Bypass can’t run on a root runner")
        XCTAssertTrue(line.gap, "the claim behind a gap that lasts is amber")
        var scheduled = change(from: "default", to: "auto", cause: "CLAIM")
        scheduled.requestedMode = "default"
        scheduled.reason = "SCHEDULED_RUN"
        let rule = try XCTUnwrap(PermissionModeLine.lines([scheduled], facts: opus, actual: "auto").first)
        XCTAssertEqual(rule.text, "Resumed in Auto — scheduled runs always use Auto")
        XCTAssertFalse(rule.gap, "the rule, not a gap")
    }

    /// As on the web: a first claim in the mode asked for is how every session starts and draws no line; one the server
    /// gave a reason for, a resume, or the newest change running short of the intent still does.
    func testAPlainFirstClaimDrawsNoLine() {
        let plain = change(from: nil, to: "auto", cause: "CLAIM")
        XCTAssertEqual(PermissionModeLine.lines([plain], facts: opus, actual: "auto"), [])
        XCTAssertEqual(PermissionModeLine.lines([plain, change(from: "auto", to: "default", cause: "OWNER_PICK")],
                                                facts: ModeFacts(intent: .default), actual: "default").map(\.text),
                       ["Mode set to Default by you"])
        let gap = PermissionModeLine.lines([plain], facts: ModeFacts(intent: .plan), actual: "auto")
        XCTAssertEqual(gap.map(\.text), ["Started in Auto, not Plan"])
        XCTAssertEqual(PermissionModeLine.lines([change(from: "default", to: "auto", cause: "CLAIM")], facts: opus,
                                                actual: "auto").map(\.text), ["Resumed in Auto"])
        // An engine report the runner corrected is said by the correction's own line.
        let report = change(from: "auto", to: "default", cause: "ENGINE_REPORT")
        let fixed = change(from: "default", to: "auto", cause: "RUNNER_CORRECTION")
        XCTAssertEqual(PermissionModeLine.lines([plain, report, fixed], facts: opus, actual: "auto").map(\.text),
                       ["Mode set back to Auto by the runner — Claude had started in Default"])
    }

    /// Board B1 "Started in Auto — scheduled runs always use Auto": a scheduled run on Claude Code started in Auto draws
    /// the rule even when the server named no substitution (the stored mode was already Auto), as the web does. Not on
    /// another engine, nor for an interactive session.
    func testAScheduledClaudeRunDrawsTheClaimLineAsTheWebDoes() {
        let claim = change(from: nil, to: "auto", cause: "CLAIM")
        var scheduled = opus
        scheduled.scheduled = true
        let lines = PermissionModeLine.lines([claim], facts: scheduled, actual: "auto")
        XCTAssertEqual(lines.map(\.text), ["Started in Auto — scheduled runs always use Auto"])
        XCTAssertEqual(lines.map(\.mode), ["Auto"])
        XCTAssertEqual(lines.map(\.gap), [false])
        // The stored intent does not matter: a scheduled Claude run is shown as Auto.
        scheduled.intent = .default
        XCTAssertEqual(PermissionModeLine.lines([claim], facts: scheduled, actual: "auto").map(\.text),
                       ["Started in Auto — scheduled runs always use Auto"])
        XCTAssertEqual(ModeCapsule(facts: scheduled, actual: "auto", latest: claim, now: now).gap, .none)
        var codex = scheduled
        codex.engine = "codex"
        codex.intent = .auto
        XCTAssertEqual(PermissionModeLine.lines([claim], facts: codex, actual: "auto"), [])
        XCTAssertEqual(PermissionModeLine.lines([claim], facts: opus, actual: "auto"), [])
    }

    /// Since migration 1810: each change's seq, the detail's word that older ones exist, and a page of them. Repeated
    /// transitions in one millisecond are rows apart and each drawn once, in the order they were recorded.
    func testRepeatedTransitionsAtOneMomentAreEachDrawnOnceInOrder() throws {
        let detail = try session(#"""
        {"id":"s","status":"RUNNING","permissionMode":"auto","actualPermissionMode":"auto",
         "actualPermissionModeAt":"2026-11-22T12:00:02.000Z","permissionModeChangesHasMore":true,
         "permissionModeChanges":[
           {"fromMode":"auto","toMode":"plan","cause":"OWNER_PICK","client":"web","at":"2026-11-22T12:00:02.000Z","seq":41},
           {"fromMode":"plan","toMode":"auto","cause":"OWNER_PICK","client":"ios","at":"2026-11-22T12:00:02.000Z","seq":42},
           {"fromMode":"auto","toMode":"plan","cause":"OWNER_PICK","client":"web","at":"2026-11-22T12:00:02.000Z","seq":43},
           {"fromMode":"plan","toMode":"auto","cause":"OWNER_PICK","client":"ios","at":"2026-11-22T12:00:02.000Z","seq":44}
         ]}
        """#)
        XCTAssertEqual(detail.permissionModeChangesHasMore, true)
        XCTAssertNil(try session(#"{"id":"s","status":"RUNNING"}"#).permissionModeChangesHasMore)
        let changes = try XCTUnwrap(detail.permissionModeChanges)
        XCTAssertEqual(changes.map(\.seq), [41, 42, 43, 44])
        XCTAssertEqual(Set(changes.map(\.rowID)).count, 4)
        let lines = PermissionModeLine.lines(changes, facts: opus, actual: "auto")
        XCTAssertEqual(lines.map(\.id), changes.map(\.rowID))
        let cards = lines.map {
            DeliveredDecisionCard(kind: .permissionModeLine($0),
                                  placement: .afterSeq(.seq(1), at: $0.at))
        }
        var state = TranscriptState()
        state.items = [.user(UserBubble(id: "message", text: "Hello", ts: "2026-11-22T12:00:01.000Z",
                                        pending: false, queued: false, seq: 1))]
        let rows = TranscriptRows.build(state: state, statusCards: [], canPageOlder: false,
                                        showWorkingIndicator: false, decisionCards: cards)
        XCTAssertEqual(rows.map(\.id), ["message"] + cards.map(\.id) + ["transcript-bottom"])

        let page = try JSONDecoder().decode(SessionPermissionModeChangePage.self, from: Data(#"""
        {"changes":[{"fromMode":null,"toMode":"auto","cause":"CLAIM","client":null,"at":"2026-11-22T11:59:00.000Z","seq":7}],
         "hasMore":false}
        """#.utf8))
        XCTAssertEqual(page.changes.map(\.seq), [7])
        XCTAssertFalse(page.hasMore)
    }

    func testHistoryHoldsEachChangeOnceAsTheTranscriptPagesBack() {
        let held = ModeChangeHistory().adopt(numbered(11...60), hasMore: true)
        XCTAssertEqual(held.changes.map(\.seq), Array(11...60))
        XCTAssertTrue(held.hasMore)
        XCTAssertEqual(held.adopt(numbered(11...60), hasMore: true), held)
        // A change that falls out of the newest fifty stays; the new ones are added once.
        let grown = ModeChangeHistory(changes: numbered(1...60), hasMore: false).adopt(numbered(13...62), hasMore: true)
        XCTAssertEqual(grown.changes.map(\.seq), Array(1...62))
        XCTAssertFalse(grown.hasMore)
        // A detail that no longer reaches what is held starts it again, so nothing in between is missed.
        let restarted = ModeChangeHistory(changes: numbered(1...60), hasMore: false).adopt(numbered(71...120), hasMore: true)
        XCTAssertEqual(restarted.changes.map(\.seq), Array(71...120))
        XCTAssertTrue(restarted.hasMore)
        // A page goes only onto the oldest it was read for.
        let paged = held.withOlder(before: 11, SessionPermissionModeChangePage(changes: numbered(1...10), hasMore: false))
        XCTAssertEqual(paged.changes.map(\.seq), Array(1...60))
        XCTAssertFalse(paged.hasMore)
        XCTAssertEqual(held.withOlder(before: 5, SessionPermissionModeChangePage(changes: numbered(1...4), hasMore: false)), held)
        // An older server's changes, which carry no seq, are held as the detail says and page nothing.
        let unnumbered = [change(from: nil, to: "auto", cause: "CLAIM")]
        XCTAssertEqual(ModeChangeHistory().adopt(unnumbered, hasMore: true), ModeChangeHistory(changes: unnumbered))
    }

    func testHistoryReadsOlderOnlyAsFarBackAsTheTranscript() {
        let held = ModeChangeHistory(changes: numbered(11...60), hasMore: true)
        XCTAssertFalse(held.needsOlder(oldestRowAt: stamp(30), reachesStart: false))
        XCTAssertTrue(held.needsOlder(oldestRowAt: stamp(11), reachesStart: false))
        XCTAssertTrue(held.needsOlder(oldestRowAt: stamp(5), reachesStart: false))
        XCTAssertTrue(held.needsOlder(oldestRowAt: stamp(30), reachesStart: true))
        XCTAssertFalse(held.needsOlder(oldestRowAt: nil, reachesStart: true))
        XCTAssertFalse(ModeChangeHistory(changes: numbered(11...60)).needsOlder(oldestRowAt: stamp(5), reachesStart: true))
        // Read off a transcript: its oldest row with a clock, and whether it has paged back to the start.
        var state = TranscriptState()
        state.items = [.user(UserBubble(id: "m", text: "Hi", ts: stamp(30), pending: false, queued: false))]
        state.maxSeq = 4
        state.hasMoreOlder = true
        XCTAssertFalse(held.needsOlder(in: state))
        state.hasMoreOlder = false
        XCTAssertTrue(held.needsOlder(in: state))
    }

    private func stamp(_ seconds: Int) -> String {
        String(format: "2026-11-27T05:%02d:%02d.000Z", seconds / 60, seconds % 60)
    }

    private func numbered(_ seqs: ClosedRange<Int>) -> [SessionPermissionModeChange] {
        seqs.map { seq in
            SessionPermissionModeChange(fromMode: seq % 2 == 1 ? "auto" : "plan", toMode: seq % 2 == 1 ? "plan" : "auto",
                                        cause: "OWNER_PICK", client: "ios", at: stamp(seq), seq: seq)
        }
    }

    private func session(_ json: String) throws -> Session {
        try JSONDecoder().decode(Session.self, from: Data(json.utf8))
    }

    private func change(from: String?, to: String, cause: String) -> SessionPermissionModeChange {
        SessionPermissionModeChange(fromMode: from, toMode: to, cause: cause, client: nil,
                                    at: "2026-11-22T12:00:00.000Z")
    }

    func testPermissionModeLinePropagatesRefusalSeqAndPrecedingItemAnchor() {
        let eventRefusal = PermissionModeRefusal(seq: 12, at: stamp(12), mode: "default",
                                                 requested: "auto", reason: "rejected")
        let detailRefusal = PermissionModeRefusal(detail: SessionPermissionModeCorrectionRefusal(
            mode: "default", requestedMode: "auto", reason: "rejected", at: stamp(20)))
        let lines = PermissionModeLine.lines(
            [change(from: nil, to: "default", cause: "ENGINE_REPORT")],
            facts: ModeFacts(intent: .auto, engine: "claude", modelHasAuto: true, modelLabel: "Opus",
                             runsAsRoot: false, scheduled: false),
            actual: "default",
            refusals: [eventRefusal, detailRefusal])
        XCTAssertEqual(lines[0].seq, 12, "the report goes with the refusal that answers it")
        XCTAssertEqual(lines[1].seq, 12)
        XCTAssertNil(lines[2].seq)

        var u1 = UserBubble(id: "u1", text: "hi", ts: stamp(10), pending: false, queued: false)
        u1.seq = 10
        var u2 = UserBubble(id: "u2", text: "next", ts: stamp(15), pending: false, queued: false)
        u2.seq = 15
        let items: [TranscriptItem] = [
            .user(u1),
            .assistant(AssistantBubble(id: "a1", text: "ok", streamingText: "", seq: 11, ts: stamp(11))),
            .user(u2),
        ]
        XCTAssertEqual(TranscriptRecordAnchor.precedingItemID(forSeq: 12, in: items), "a1")
        XCTAssertNil(TranscriptRecordAnchor.precedingItemID(forSeq: 5, in: items))
    }
}

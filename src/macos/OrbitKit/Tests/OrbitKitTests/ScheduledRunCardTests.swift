import Foundation
import XCTest
@testable import OrbitKit

/// A scheduled run's opening turn is read off the payload recorded beside the echo (`scheduledRun`)
/// and off the queue's rows under the same key — the three fields the web reader requires
/// (`parseScheduledRunOpening`), the same defaults, and a turn without the payload keeps its old
/// reading: the owner's bubble, never half a card.
final class ScheduledRunCardTests: XCTestCase {

    /// The card the apiserver records beside a clock-fired run's opening turn
    /// (schedules/scheduled-run-card.ts), as the echo carries it.
    private static let scheduledJSON = """
        {"scheduleId": "01a0d7b2-3e1f-7c4a-9d2e-5f6a7b8c9d0e", "runNumber": 12,
         "title": "Watch the moonshot-dashboard releases", "trigger": "SCHEDULED",
         "plannedLocal": "18:00 Asia/Singapore", "intent": "Tell me when a release lands",
         "lastRun": {"state": "CHANGED", "date": "2026-12-04"},
         "reported": [{"key": "v0.9.0", "firstReported": "2026-11-30"},
                      {"key": "v0.9.1", "firstReported": "2026-12-02"},
                      {"key": "v0.9.2", "firstReported": null},
                      {"key": "v0.9.3", "firstReported": "2026-12-04"}],
         "reportedMore": 4, "note": "The 0.9 line is still settling.",
         "accessLevel": "CHECK_ONLY", "firing": null,
         "prompt": "Check the releases page and report anything new."}
        """

    /// And beside one its condition fired.
    private static let conditionJSON = """
        {"scheduleId": "01a0d7b2-3e1f-7c4a-9d2e-5f6a7b8c9d0e", "runNumber": 13,
         "title": "Watch the moonshot-dashboard releases", "trigger": "CONDITION",
         "plannedLocal": "09:41 Asia/Singapore", "intent": "Tell me when a release lands",
         "lastRun": {"state": "NO_CHANGE", "date": "2026-12-05"},
         "reported": [], "reportedMore": 0, "note": null, "accessLevel": "CHECK_ONLY",
         "firing": {"condition": "a new release appears", "reading": "v1.0.0", "held": "2h"},
         "prompt": "Check the releases page and report anything new."}
        """

    private func payload(_ card: String) throws -> JSONValue {
        let value = try JSONDecoder().decode(JSONValue.self, from: Data("{\"scheduledRun\": \(card)}".utf8))
        return value
    }

    // MARK: the payload

    func testAClockFiredRunReadsEveryField() throws {
        let card = try XCTUnwrap(ScheduledRunCard.parse(payload(Self.scheduledJSON)))
        XCTAssertEqual(card.scheduleId, "01a0d7b2-3e1f-7c4a-9d2e-5f6a7b8c9d0e")
        XCTAssertEqual(card.runNumber, 12)
        XCTAssertEqual(card.title, "Watch the moonshot-dashboard releases")
        XCTAssertEqual(card.trigger, .scheduled)
        XCTAssertEqual(card.plannedLocal, "18:00 Asia/Singapore")
        XCTAssertEqual(card.intent, "Tell me when a release lands")
        XCTAssertEqual(card.lastRun, ScheduledRunCard.LastRun(state: .changed, date: "2026-12-04"))
        XCTAssertEqual(card.reported.map(\.key), ["v0.9.0", "v0.9.1", "v0.9.2", "v0.9.3"])
        XCTAssertNil(card.reported[2].firstReported)
        XCTAssertEqual(card.reportedMore, 4)
        XCTAssertEqual(card.note, "The 0.9 line is still settling.")
        XCTAssertEqual(card.accessLevel, .checkOnly)
        XCTAssertNil(card.firing)
        XCTAssertEqual(card.prompt, "Check the releases page and report anything new.")
    }

    func testAConditionRunReadsItsFiring() throws {
        let card = try XCTUnwrap(ScheduledRunCard.parse(payload(Self.conditionJSON)))
        XCTAssertEqual(card.trigger, .condition)
        XCTAssertEqual(card.firing, ScheduledRunCard.Firing(condition: "a new release appears",
                                                            reading: "v1.0.0", held: "2h"))
        XCTAssertEqual(card.lastRun, ScheduledRunCard.LastRun(state: .noChange, date: "2026-12-05"))
        XCTAssertNil(card.note)
        XCTAssertEqual(ScheduledRunCardCopy.heading(card), OrbitL10n(.en).t(ScheduledRunCardCopy.firedLabel))
        XCTAssertEqual(ScheduledRunCardCopy.heading(card), "Condition run started")
        XCTAssertEqual(ScheduledRunCardCopy.heading(card, l10n: OrbitL10n(.zhHans)), "条件触发的运行已开始")
    }

    /// The web reader's three checks (`parseScheduledRunOpening`): a payload missing the run's
    /// number, the schedule's title or the reported keys is no card at all.
    func testTheSameThreeFieldsMakeACardAtAll() throws {
        XCTAssertNil(ScheduledRunCard.parse(try payload("""
            {"title": "x", "reported": []}
            """)), "no runNumber")
        XCTAssertNil(ScheduledRunCard.parse(try payload("""
            {"runNumber": 1, "reported": []}
            """)), "no title")
        XCTAssertNil(ScheduledRunCard.parse(try payload("""
            {"runNumber": 1, "title": "x"}
            """)), "no reported")
        XCTAssertNil(ScheduledRunCard.parse(.object([:])), "no scheduledRun key")
        XCTAssertNil(ScheduledRunCard.parse(.object(["scheduledRun": .string("not a card")])))
        XCTAssertNil(ScheduledRunCard.parseCard(nil))
    }

    /// What the block does not carry defaults rather than fails: a card read off the text alone has
    /// no schedule to name, and the first run has no last run.
    func testOptionalFieldsDefault() throws {
        let card = try XCTUnwrap(ScheduledRunCard.parse(payload("""
            {"scheduleId": null, "runNumber": 1, "title": "First run", "trigger": "SCHEDULED",
             "plannedLocal": "18:00 Asia/Singapore", "intent": "", "lastRun": null,
             "reported": [], "reportedMore": 0, "note": null, "accessLevel": "CHECK_ONLY",
             "firing": null, "prompt": ""}
            """)))
        XCTAssertNil(card.scheduleId)
        XCTAssertNil(card.lastRun)
        XCTAssertEqual(ScheduledRunCardCopy.lastRunLine(card), OrbitL10n(.en).t(ScheduledRunCardCopy.firstRun))
        XCTAssertEqual(ScheduledRunCardCopy.lastRunLine(card), "None, this is the first")
        XCTAssertEqual(ScheduledRunCardCopy.lastRunLine(card, l10n: OrbitL10n(.zhHans)), "无，这是第一次")
    }

    // MARK: the words over the card

    func testTheFoldedCardNamesTheNewestThreeKeysAndCountsTheRest() {
        let card = ScheduledRunCard(runNumber: 12, title: "x",
                                    reported: [1, 2, 3, 4, 5].map {
                                        ScheduledRunCard.ReportedKey(key: "k\($0)", firstReported: "2026-12-0\($0)")
                                    }, reportedMore: 4)
        let folded = ScheduledRunCardCopy.keys(card, open: false)
        XCTAssertEqual(folded.shown.map(\.key), ["k5", "k4", "k3"], "the block lists oldest first")
        XCTAssertEqual(folded.hidden, 6, "two unlisted of the five, plus the four the block counted")
        let opened = ScheduledRunCardCopy.keys(card, open: true)
        XCTAssertEqual(opened.shown.count, 5)
        XCTAssertEqual(opened.hidden, 4, "open still counts the keys the block only counted")
    }

    func testDayReadsACalendarDateInNoZone() {
        XCTAssertEqual(ScheduledRunCardCopy.day("2026-09-27"), "Sep 27")
        XCTAssertEqual(ScheduledRunCardCopy.day("not a date"), "not a date")
    }

    func testTheFiringAndFootnoteLines() {
        XCTAssertEqual(ScheduledRunCardCopy.firingLine(
            ScheduledRunCard.Firing(condition: "a new release appears", reading: "v1.0.0", held: "2h")),
            "a new release appears · v1.0.0, held 2h")
        XCTAssertEqual(ScheduledRunCardCopy.firingLine(
            ScheduledRunCard.Firing(condition: "a new release appears", reading: "v1.0.0")),
            "a new release appears · v1.0.0")
        let fired = ScheduledRunCard(runNumber: 13, title: "x", trigger: .condition,
                                     plannedLocal: "09:41 Asia/Singapore",
                                     firing: ScheduledRunCard.Firing(condition: "c", reading: "r"))
        XCTAssertEqual(ScheduledRunCardCopy.meta(fired), "Run 13 · fired 09:41 Asia/Singapore")
        let clock = ScheduledRunCard(runNumber: 12, title: "x", plannedLocal: "18:00 Asia/Singapore")
        XCTAssertEqual(ScheduledRunCardCopy.meta(clock), "Run 12 · planned 18:00 Asia/Singapore")
    }

    // MARK: the reducer

    /// The echo carries the card onto the turn's bubble; the same turn without the payload keeps
    /// the bubble it always had.
    func testTheEchoCarriesTheCardAndItsAbsenceKeepsTheBubble() throws {
        let withCard = """
            {"seq": 1, "type": "user", "turnId": "t-1", "ts": "2026-12-05T10:00:00.000Z",
             "payload": {"text": "<scheduled-run>\\n  Run 12\\n</scheduled-run>",
                         "scheduledRun": \(Self.scheduledJSON)}}
            """
        var echo = TranscriptReducer()
        echo.apply(try JSONDecoder().decode(RunEvent.self, from: Data(withCard.utf8)))
        let delivered = try XCTUnwrap(echo.state.items.compactMap { item -> UserBubble? in
            guard case .user(let b) = item else { return nil }
            return b
        }.first)
        XCTAssertEqual(delivered.scheduledRun?.runNumber, 12)
        XCTAssertEqual(delivered.scheduledRun?.title, "Watch the moonshot-dashboard releases")

        let withoutCard = """
            {"seq": 1, "type": "user", "turnId": "t-2", "ts": "2026-12-05T10:00:00.000Z",
             "payload": {"text": "An ordinary message."}}
            """
        var plain = TranscriptReducer()
        plain.apply(try JSONDecoder().decode(RunEvent.self, from: Data(withoutCard.utf8)))
        let bubble = try XCTUnwrap(plain.state.items.compactMap { item -> UserBubble? in
            guard case .user(let b) = item else { return nil }
            return b
        }.first)
        XCTAssertNil(bubble.scheduledRun)
    }

    /// A queued row carries the same card the echo will (`QueuedTurnInfo.cards`), so a scheduled
    /// run waiting on a runner is already drawn as the run.
    func testAQueuedRowCarriesTheSameCard() throws {
        let row = """
            {"turnId": "t-9", "kind": "message", "content": "<scheduled-run>…</scheduled-run>",
             "attachments": [], "scheduledRun": \(Self.conditionJSON), "authoredByOrbit": true}
            """
        var reducer = TranscriptReducer()
        reducer.reconcileQueuedTurns(
            try JSONDecoder().decode([QueuedTurnInfo].self, from: Data("[\(row)]".utf8)),
            knownBefore: [])
        let bubble = try XCTUnwrap(reducer.state.queued.first)
        XCTAssertEqual(bubble.scheduledRun?.trigger, .condition)
        XCTAssertEqual(bubble.scheduledRun?.firing?.reading, "v1.0.0")
    }
}

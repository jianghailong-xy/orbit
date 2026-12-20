import XCTest
@testable import OrbitKit

/// The iOS Agent-console list's recency sections: Pinned first, then Today / Yesterday /
/// 2–7 days ago / 8–30 days ago / Older bucketed by the calendar day of the list's `listedAt`.
final class SessionTimeGroupingTests: XCTestCase {
    /// UTC so `startOfDay` boundaries are deterministic regardless of the test host's timezone.
    private var utc: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }
    private func date(_ iso: String) -> Date {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: iso)!
    }
    private func session(_ id: String, listedAt: String? = nil, createdAt: String? = nil,
                         pinnedAt: String? = nil) -> Session {
        Session(id: id, title: id, status: .awaitingInput, agentId: nil, assignedRunnerId: nil,
                pendingApprovals: nil, branch: nil, updatedAt: nil,
                pinnedAt: pinnedAt, createdAt: createdAt, listedAt: listedAt)
    }

    private let now = "2026-07-08T12:00:00Z"

    private func sections(_ sessions: [Session]) -> [SessionTimeSection] {
        SessionTimeGrouping.sections(sessions, now: date(now), calendar: utc)
    }

    func testBucketsByCalendarDay() {
        let s = [
            session("today", listedAt: "2026-07-08T09:00:00Z"),
            session("yesterday", listedAt: "2026-07-07T23:00:00Z"),
            session("prev7", listedAt: "2026-07-05T12:00:00Z"),   // 3 days
            session("prev30", listedAt: "2026-06-18T12:00:00Z"),  // 20 days
            session("older", listedAt: "2026-05-09T12:00:00Z"),   // 60 days
        ]
        let out = sections(s)
        XCTAssertEqual(out.map(\.title),
                       ["Today", "Yesterday", "2–7 days ago", "8–30 days ago", "Older"])
        XCTAssertEqual(out.map { $0.sessions.map(\.id) },
                       [["today"], ["yesterday"], ["prev7"], ["prev30"], ["older"]])
    }

    func testPinnedLiftedToLeadingSectionRegardlessOfDate() {
        let s = [
            session("pin-old", listedAt: "2026-05-01T00:00:00Z", pinnedAt: "2026-01-01T00:00:00Z"),
            session("today", listedAt: "2026-07-08T09:00:00Z"),
        ]
        let out = sections(s)
        XCTAssertEqual(out.map(\.title), ["Pinned", "Today"])
        XCTAssertEqual(out[0].sessions.map(\.id), ["pin-old"])
    }

    func testPinnedFirstDisabledBucketsPinnedByTime() {
        // Completed/Trash views (pinnedFirst: false): a stale pinnedAt must NOT spawn a "Pinned"
        // section — the session just buckets by its time like any other.
        let s = [session("pin", listedAt: "2026-07-08T09:00:00Z", pinnedAt: "2026-01-01T00:00:00Z")]
        let out = SessionTimeGrouping.sections(s, pinnedFirst: false, now: date(now), calendar: utc)
        XCTAssertEqual(out.map(\.title), ["Today"])
    }

    func testEmptyBucketsDropped() {
        let out = sections([session("a", listedAt: "2026-07-08T08:00:00Z")])
        XCTAssertEqual(out.map(\.title), ["Today"])
    }

    func testOrderWithinBucketPreserved() {
        // Input is already recency-sorted; the bucket must keep that order.
        let s = [
            session("newer", listedAt: "2026-07-08T11:00:00Z"),
            session("older", listedAt: "2026-07-08T07:00:00Z"),
        ]
        XCTAssertEqual(sections(s).first?.sessions.map(\.id), ["newer", "older"])
    }

    func testFallsBackToCreatedAtThenOlder() {
        // No listedAt → uses createdAt.
        let created = session("queued", createdAt: "2026-07-08T06:00:00Z")
        XCTAssertEqual(sections([created]).map(\.title), ["Today"])
        // Neither timestamp → Older.
        let none = session("ghost")
        XCTAssertEqual(sections([none]).map(\.title), ["Older"])
    }

    func testDayBoundaries() {
        let s = [
            session("d7", listedAt: "2026-07-01T12:00:00Z"),  // exactly 7 days → 2–7 days ago
            session("d8", listedAt: "2026-06-30T12:00:00Z"),  // 8 days → 8–30 days ago
            session("d31", listedAt: "2026-06-07T12:00:00Z"), // 31 days → Older
        ]
        XCTAssertEqual(sections(s).map(\.title), ["2–7 days ago", "8–30 days ago", "Older"])
    }

    private func title(_ iso: String, now: String, _ cal: Calendar) -> String? {
        SessionTimeGrouping.sections([session("x", listedAt: iso)], now: date(now), calendar: cal).first?.title
    }

    func testMidnightEdges() {
        let n = "2026-07-08T12:00:00Z"
        XCTAssertEqual(title("2026-07-08T00:00:00Z", now: n, utc), "Today")
        XCTAssertEqual(title("2026-07-07T23:59:59Z", now: n, utc), "Yesterday")
        XCTAssertEqual(title("2026-07-07T00:00:00Z", now: n, utc), "Yesterday")
        XCTAssertEqual(title("2026-07-06T23:59:59Z", now: n, utc), "2–7 days ago")
        XCTAssertEqual(title("2026-07-01T00:00:00Z", now: n, utc), "2–7 days ago")
        XCTAssertEqual(title("2026-06-30T23:59:59Z", now: n, utc), "8–30 days ago")
        XCTAssertEqual(title("2026-06-08T00:00:00Z", now: n, utc), "8–30 days ago")
        XCTAssertEqual(title("2026-06-07T23:59:59Z", now: n, utc), "Older")
        XCTAssertEqual(title("2026-07-20T00:00:00Z", now: n, utc), "Today")
    }

    /// America/New_York springs forward 2026-03-08 and falls back 2026-11-01: a "day" is 23 or 25
    /// hours, and the cut-offs must still sit on local midnights.
    func testDaylightSavingTransitions() {
        var ny = Calendar(identifier: .gregorian)
        ny.timeZone = TimeZone(identifier: "America/New_York")!
        // now = Mar 9 12:00 EDT; yesterday (Mar 8) is the 23-hour day, starting 05:00Z.
        let spring = "2026-03-09T16:00:00Z"
        XCTAssertEqual(title("2026-03-09T04:00:00Z", now: spring, ny), "Today")      // Mar 9 00:00 EDT
        XCTAssertEqual(title("2026-03-09T03:59:59Z", now: spring, ny), "Yesterday")
        XCTAssertEqual(title("2026-03-08T05:00:00Z", now: spring, ny), "Yesterday")  // Mar 8 00:00 EST
        XCTAssertEqual(title("2026-03-08T04:59:59Z", now: spring, ny), "2–7 days ago")
        // now = Nov 2 12:00 EST; Nov 1 is the 25-hour day, starting 04:00Z.
        let fall = "2026-11-02T17:00:00Z"
        XCTAssertEqual(title("2026-11-02T05:00:00Z", now: fall, ny), "Today")
        XCTAssertEqual(title("2026-11-02T04:59:59Z", now: fall, ny), "Yesterday")
        XCTAssertEqual(title("2026-11-01T04:00:00Z", now: fall, ny), "Yesterday")
        XCTAssertEqual(title("2026-11-01T03:59:59Z", now: fall, ny), "2–7 days ago")
        // 7 and 30 days back across the fall-back: Oct 26 and Oct 3 local midnights (EDT).
        XCTAssertEqual(title("2026-10-26T04:00:00Z", now: fall, ny), "2–7 days ago")
        XCTAssertEqual(title("2026-10-26T03:59:59Z", now: fall, ny), "8–30 days ago")
        XCTAssertEqual(title("2026-10-03T04:00:00Z", now: fall, ny), "8–30 days ago")
        XCTAssertEqual(title("2026-10-03T03:59:59Z", now: fall, ny), "Older")
    }

    func testProjectTimelineStillBucketsByTheSameCuts() {
        let s = [session("a", listedAt: "2026-07-07T23:00:00Z"), session("b", listedAt: "2026-06-01T00:00:00Z")]
        let out = ProjectTimeline.sections(sessions: s, now: date(now), calendar: utc)
        XCTAssertEqual(out.map(\.title), ["Yesterday", "Older"])
    }

    // MARK: Failed sessions stay out of Needs you

    private func failed(_ fields: String) throws -> Session {
        try JSONDecoder().decode(Session.self, from: Data(#"{"id":"s","title":"s","status":"FAILED","runStatus":"FAILED","createdAt":"2026-07-08T09:00:00Z",\#(fields)}"#.utf8))
    }
    private func sectionTitle(_ fields: String) throws -> String? {
        sections([try failed(fields)]).first?.title
    }
    private let released = #""phase":"IDLE","released":true,"lastTurnOutcome":"FAILED""#

    func testEndNeverConfirmedIsNotUnderNeedsYou() throws {
        XCTAssertEqual(try sectionTitle(released + #","endReason":"user_ended""#), "Today")
    }
    func testFailedWithoutRetryIsNotUnderNeedsYou() throws {
        XCTAssertEqual(try sectionTitle(released), "Today")
    }
    func testFailureBeingRetriedIsUnderWorking() throws {
        XCTAssertEqual(try sectionTitle(released + #","retryAt":"2026-07-08T13:00:00Z""#), "Working")
    }
    func testFactsAbsentAlsoKeepsFailuresOutOfNeedsYou() throws {
        XCTAssertEqual(try sectionTitle(#""endReason":"user_ended""#), "Today")
        XCTAssertEqual(try sectionTitle(#""retryAt":"2026-07-08T13:00:00Z""#), "Working")
    }

    func testQueuedSessionsSortBelowRunningOnesInWorking() throws {
        func row(_ id: String, status: String, phase: String, listedAt: String, sandboxQueued: Bool = false) throws -> Session {
            let extra = sandboxQueued ? #","sandboxQueued":true"# : ""
            return try JSONDecoder().decode(Session.self, from: Data(
                #"{"id":"\#(id)","title":"\#(id)","status":"\#(status)","phase":"\#(phase)","listedAt":"\#(listedAt)","createdAt":"2026-07-08T01:00:00Z"\#(extra)}"#.utf8))
        }
        let rows = [
            try row("q-newer", status: "PENDING", phase: "PENDING", listedAt: "2026-07-08T11:00:00Z"),
            try row("sb-mid", status: "AWAITING_INPUT", phase: "IDLE", listedAt: "2026-07-08T10:00:00Z", sandboxQueued: true),
            try row("r-older", status: "RUNNING", phase: "RUNNING", listedAt: "2026-07-08T08:00:00Z"),
            try row("bg-older", status: "AWAITING_INPUT", phase: "RUNNING", listedAt: "2026-07-08T07:00:00Z"),
            try row("q-older", status: "PENDING", phase: "PENDING", listedAt: "2026-07-08T09:00:00Z"),
            try row("r-newer", status: "RUNNING", phase: "RUNNING", listedAt: "2026-07-08T10:00:00Z"),
        ]
        let out = sections(rows)
        XCTAssertEqual(out.map(\.title), ["Working"])
        XCTAssertEqual(out[0].sessions.map(\.id), ["r-newer", "r-older", "bg-older", "q-newer", "sb-mid", "q-older"])
    }
}

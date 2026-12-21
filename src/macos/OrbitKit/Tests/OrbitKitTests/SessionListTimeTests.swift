import XCTest
@testable import OrbitKit

/// A settled session row's time agrees with the recency heading it sits under: "Nd ago" counts
/// calendar days the way `SessionTimeGrouping` does, not elapsed 24-hour periods.
final class SessionListTimeTests: XCTestCase {
    private var utc: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }
    private let now = RelativeTime.parse("2026-07-08T10:00:00Z")!

    private func row(_ listedAt: String) -> Session {
        Session(id: listedAt, title: listedAt, status: .awaitingInput, agentId: nil, assignedRunnerId: nil,
                pendingApprovals: nil, branch: nil, updatedAt: nil, pinnedAt: nil, createdAt: nil,
                listedAt: listedAt)
    }

    /// The heading the row is drawn under, and its label, from the same `now` and calendar.
    private func placed(_ listedAt: String) throws -> (heading: String, label: String) {
        let s = row(listedAt)
        let heading = try XCTUnwrap(SessionTimeGrouping.sections([s], now: now, calendar: utc).first?.title)
        let label = try XCTUnwrap(SessionListTime.format(for: s, now: now, calendar: utc))
        return (heading, label)
    }

    /// The owner's case: 20:00 two days ago is 38 h back at 10:00, but two calendar days.
    func testThirtyEightHoursAcrossTwoCalendarDaysReadsTwoDays() throws {
        let p = try placed("2026-07-06T20:00:00Z")
        XCTAssertEqual(p.heading, "2–7 days ago")
        XCTAssertEqual(p.label, "2d ago")
        // The elapsed count it used to show.
        XCTAssertEqual(RelativeTime.format("2026-07-06T20:00:00Z", now: now), "1d ago")
    }

    func testSevenCalendarDaysBackReadsSevenDays() throws {
        let late = try placed("2026-07-01T23:59:00Z")   // 6 d 10 h elapsed
        XCTAssertEqual(late.heading, "2–7 days ago")
        XCTAssertEqual(late.label, "7d ago")
        let early = try placed("2026-07-01T00:00:00Z")  // 7 d 10 h elapsed: was "1w ago"
        XCTAssertEqual(early.heading, "2–7 days ago")
        XCTAssertEqual(early.label, "7d ago")
    }

    func testTodayRowsKeepMinutesAndHours() throws {
        XCTAssertEqual(try placed("2026-07-08T07:00:00Z").label, "3h ago")
        XCTAssertEqual(try placed("2026-07-08T09:55:00Z").label, "5m ago")
        XCTAssertEqual(try placed("2026-07-08T07:00:00Z").heading, "Today")
    }

    func testYesterdayReadsHoursUnderADayThenOneDay() throws {
        let late = try placed("2026-07-07T23:30:00Z")
        XCTAssertEqual(late.heading, "Yesterday")
        XCTAssertEqual(late.label, "10h ago")
        let early = try placed("2026-07-07T02:00:00Z")
        XCTAssertEqual(early.heading, "Yesterday")
        XCTAssertEqual(early.label, "1d ago")
    }

    func testWeeksRangeCountsCalendarWeeks() throws {
        XCTAssertEqual(try placed("2026-06-30T23:00:00Z").label, "1w ago")   // 8 days
        XCTAssertEqual(try placed("2026-06-24T12:00:00Z").label, "2w ago")   // 14 days
        XCTAssertEqual(try placed("2026-06-08T12:00:00Z").label, "4w ago")   // 30 days: was "6/8"
        XCTAssertEqual(try placed("2026-06-08T12:00:00Z").heading, "8–30 days ago")
    }

    /// Every hour across 40 days back: the day count a label says lies inside its heading's range.
    func testEveryLabelLiesInsideItsHeadingsRange() throws {
        for hours in 0..<(40 * 24) {
            let iso = RelativeTime.isoString(from: now.addingTimeInterval(-Double(hours) * 3600 - 60))
            let p = try placed(iso)
            let n = Int(p.label.prefix { $0.isNumber })
            switch p.heading {
            case "Today":
                XCTAssertTrue(p.label.hasSuffix("m ago") || p.label.hasSuffix("h ago") || p.label == "just now", iso)
            case "Yesterday":
                XCTAssertTrue(p.label.hasSuffix("h ago") || p.label == "1d ago", "\(iso) \(p.label)")
            case "2–7 days ago":
                XCTAssertTrue(p.label.hasSuffix("d ago") && (2...7).contains(n ?? -1), "\(iso) \(p.label)")
            case "8–30 days ago":
                // A week label names 7·w … 7·w+6 days; it must overlap 8–30.
                XCTAssertTrue(p.label.hasSuffix("w ago") && (1...4).contains(n ?? -1), "\(iso) \(p.label)")
            case "Older":
                XCTAssertFalse(p.label.hasSuffix("ago"), "\(iso) \(p.label)")
            default:
                XCTFail("unexpected heading \(p.heading)")
            }
        }
    }
}

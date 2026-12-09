import XCTest
@testable import OrbitKit

final class RelativeTimeTests: XCTestCase {
    private func at(_ iso: String) -> Date {
        let p = ISO8601DateFormatter()
        p.formatOptions = [.withInternetDateTime]
        return p.date(from: iso)!
    }

    func testBuckets() {
        let now = at("2026-06-26T12:00:00Z")
        XCTAssertEqual(RelativeTime.format("2026-06-26T11:59:30Z", now: now), "just now")
        XCTAssertEqual(RelativeTime.format("2026-06-26T11:55:00Z", now: now), "5m ago")
        XCTAssertEqual(RelativeTime.format("2026-06-26T09:00:00Z", now: now), "3h ago")
        XCTAssertEqual(RelativeTime.format("2026-06-24T12:00:00Z", now: now), "2d ago")
        XCTAssertEqual(RelativeTime.format("2026-06-19T12:00:00Z", now: now), "1w ago")
    }

    func testFallsBackToAbsoluteBeyondFourWeeks() {
        let now = at("2026-06-26T12:00:00Z")
        // ~5 weeks earlier → short month/day (local tz), not "Nw ago".
        let out = RelativeTime.format("2026-05-20T12:00:00Z", now: now)
        XCTAssertNotNil(out)
        XCTAssertFalse(out!.hasSuffix("ago"))
        XCTAssertEqual(out!.range(of: #"^\d{1,2}/\d{1,2}$"#, options: .regularExpression) != nil, true,
                       "expected M/d, got \(out!)")
    }

    func testParsesFractionalSeconds() {
        let now = at("2026-06-26T12:00:00Z")
        // 5m30s ago — confirms the fractional-seconds string parses (doesn't return nil) and buckets.
        XCTAssertEqual(RelativeTime.format("2026-06-26T11:54:30.500Z", now: now), "5m ago")
    }

    func testInvalidStringReturnsNil() {
        XCTAssertNil(RelativeTime.format("not-a-date"))
    }

    /// `elapsed` is a duration still running, so it carries no "ago" and no "just now" floor —
    /// the first minute is exactly where a turn about to come straight back differs from one
    /// settling in, and a bucket named "just now" would erase that.
    func testElapsedReportsADurationRatherThanAnAge() {
        let now = at("2026-06-26T12:00:00Z")
        XCTAssertEqual(RelativeTime.elapsed("2026-06-26T11:59:52Z", now: now), "8s")
        XCTAssertEqual(RelativeTime.elapsed("2026-06-26T11:48:00Z", now: now), "12m")
        XCTAssertEqual(RelativeTime.elapsed("2026-06-26T10:00:00Z", now: now), "2h")
        XCTAssertEqual(RelativeTime.elapsed("2026-06-23T12:00:00Z", now: now), "3d")
        for out in [RelativeTime.elapsed("2026-06-26T11:59:52Z", now: now),
                    RelativeTime.elapsed("2026-06-26T11:48:00Z", now: now)] {
            XCTAssertFalse(try! XCTUnwrap(out).hasSuffix("ago"))
        }
    }

    /// Clock skew between the runner and the device must not render as a negative age.
    func testElapsedClampsAFutureStart() {
        let now = at("2026-06-26T12:00:00Z")
        XCTAssertEqual(RelativeTime.elapsed("2026-06-26T12:00:30Z", now: now), "0s")
    }

    func testElapsedRejectsAnInvalidString() {
        XCTAssertNil(RelativeTime.elapsed("not-a-date"))
    }

    /// `parse` keeps what it read: the same string, read again, is the same instant — with or
    /// without fractional seconds — and a string that doesn't parse stays unparsed.
    func testParseAnswersTheSameOnARepeatRead() {
        for iso in ["2026-10-06T01:49:28.123Z", "2026-10-06T01:49:28Z"] {
            let first = RelativeTime.parse(iso)
            XCTAssertNotNil(first)
            XCTAssertEqual(RelativeTime.parse(iso), first)
        }
        XCTAssertEqual(RelativeTime.parse("2026-10-06T01:49:28.500Z")?.timeIntervalSince1970,
                       RelativeTime.parse("2026-10-06T01:49:28Z").map { $0.timeIntervalSince1970 + 0.5 })
        XCTAssertNil(RelativeTime.parse("not a date"))
        XCTAssertNil(RelativeTime.parse("not a date"))
    }

    /// Fast ASCII ISO-8601 path must match `ISO8601DateFormatter` across leap years, epoch
    /// boundaries, fractional precision, and timezone offsets, and reject invalid calendar dates.
    func testFastASCIIParseMatchesISO8601DateFormatter() throws {
        let fractional = ISO8601DateFormatter()
        fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let whole = ISO8601DateFormatter()
        whole.formatOptions = [.withInternetDateTime]

        let validCases = [
            "1970-01-01T00:00:00Z",
            "1969-12-31T23:59:59Z",
            "2000-02-29T12:34:56Z",
            "2024-02-29T23:59:59.999Z",
            "2026-06-26T00:00:00.5Z",
            "2026-06-26T00:00:00.05Z",
            "2026-06-26T00:00:00.123Z",
            "2026-09-15T17:51:52.123456Z",
            "2026-12-09T08:16:47+08:00",
            "2026-12-09T08:16:47.250-05:30",
        ]
        for iso in validCases {
            let expected = try XCTUnwrap(fractional.date(from: iso) ?? whole.date(from: iso),
                                         "Reference formatter should parse \(iso)")
            let actual = try XCTUnwrap(RelativeTime.parse(iso), "RelativeTime.parse should parse \(iso)")
            XCTAssertEqual(actual, expected, "Mismatch for \(iso)")
        }

        // Invalid timestamps rejected by ISO8601DateFormatter must still return nil.
        for bad in [
            "2026-13-01T00:00:00Z",
            "2026-00-10T00:00:00Z",
            "2026-06-26T12:60:00Z",
            "2026-06-26T12:00:60Z",
            "2026-06-26T12:00:00.Z",
            "not-a-date",
        ] {
            XCTAssertNil(RelativeTime.parse(bad), "Expected nil for invalid timestamp \(bad)")
        }
    }
}

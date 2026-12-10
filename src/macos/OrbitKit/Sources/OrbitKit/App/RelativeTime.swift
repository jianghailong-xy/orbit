import Foundation

/// Relative timestamp shown under a user bubble — a 1:1 port of the web transcript's `relTime`:
/// "just now", "5m ago", "3h ago", "2d ago", "1w ago"; older than ~4 weeks falls back to a short
/// absolute month/day. Pure (now is injectable) so it's deterministic in tests.
public enum RelativeTime {
    public static func format(_ iso: String, now: Date = Date()) -> String? {
        guard let date = parse(iso) else { return nil }
        let diff = now.timeIntervalSince(date)
        let min = 60.0, hour = 3600.0, day = 86_400.0, week = 604_800.0
        if diff < min  { return "just now" }
        if diff < hour { return "\(Int(diff / min))m ago" }
        if diff < day  { return "\(Int(diff / hour))h ago" }
        if diff < week { return "\(Int(diff / day))d ago" }
        if diff < 4 * week { return "\(Int(diff / week))w ago" }
        return monthDay.string(from: date)
    }

    /// How long something has been going, for a row that is still doing it: "8s", "12m", "2h",
    /// "3d". Deliberately not `format`'s wording — "12m ago" would date a finished event, while
    /// this is a duration that is still running. No "just now" floor either: the first minute is
    /// where a turn that is about to come straight back looks different from one settling in.
    public static func elapsed(_ iso: String, now: Date = Date()) -> String? {
        guard let date = parse(iso) else { return nil }
        let diff = max(0, now.timeIntervalSince(date))
        let min = 60.0, hour = 3600.0, day = 86_400.0
        if diff < min  { return "\(Int(diff))s" }
        if diff < hour { return "\(Int(diff / min))m" }
        if diff < day  { return "\(Int(diff / hour))h" }
        return "\(Int(diff / day))d"
    }

    /// A span in the web's own words: "45s", "12m", "3h 20m", "23h", "2d 4h", "12d"
    /// (`src/web/src/lib/watches.ts` `formatSpan`). Ported rather than approximated because both
    /// clients write the same sentences around it — "waiting 3h 20m", "asked 2h 10m ago" — and two
    /// roundings of one duration read as two different facts.
    public static func span(_ seconds: TimeInterval) -> String {
        let abs = Swift.max(0, seconds)
        let minute = 60.0, hour = 3600.0, day = 86_400.0
        if abs < minute { return "\(Swift.max(1, Int(abs)))s" }
        if abs < hour { return "\(Int(abs / minute))m" }
        if abs < day {
            let h = Int(abs / hour)
            let m = Int(abs.truncatingRemainder(dividingBy: hour) / minute)
            return h < 6 && m > 0 ? "\(h)h \(m)m" : "\(h)h"
        }
        let d = Int(abs / day)
        let h = Int(abs.truncatingRemainder(dividingBy: day) / hour)
        return d < 3 && h > 0 ? "\(d)d \(h)h" : "\(d)d"
    }

    /// "just now" under ten seconds, "3h 20m ago" above it — the web's `ago`, for the footnotes
    /// the two clients share. Nil when the instant cannot be read at all.
    public static func ago(_ iso: String, now: Date = Date()) -> String? {
        guard let date = parse(iso) else { return nil }
        let diff = now.timeIntervalSince(date)
        return diff < 10 ? "just now" : "\(span(diff)) ago"
    }

    // Formatters are built ONCE and reused. Each `ISO8601DateFormatter()` spins up an ICU date
    // parser, which is orders of magnitude more expensive than the parse itself — and these sit on
    // the app's hottest paths: the recency sort behind the drawer's Recents (which called this from
    // inside a `sorted` comparator, so O(n log n) formatters per render), the session list's time
    // bucketing, every row's relative time, and every transcript bubble's timestamp. Allocating per
    // call was tens of milliseconds of main-thread work per list refresh with many open sessions.
    //
    // Sharing them is safe because each is fully configured here and never mutated afterwards — a
    // Foundation formatter is only unsafe while being reconfigured. That's exactly why the two
    // `formatOptions` variants are two instances: `parse` used to re-assign `formatOptions` on one
    // formatter for its second attempt, which a shared instance must not do.
    private static let iso8601Fractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    private static let iso8601Whole: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()
    private static let monthDay: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "M/d"
        return f
    }()

    /// ISO-8601 from the runner — try with then without fractional seconds (some payloads omit it).
    /// Shared (not private) so recency sorting (`RecentsLogic`) and the app-side models that read a
    /// timestamp off a DTO (the auto-retry card's `retryAt`) parse them all the same way.
    public static func parse(_ iso: String) -> Date? {
        // Fast pure-Swift UTF-8 ASCII path for standard internet ISO-8601 timestamps
        // (`YYYY-MM-DDTHH:MM:SS(.f+)?(Z|±HH:MM)`), avoiding both ICU `ISO8601DateFormatter`
        // overhead on cold strings and `NSLock` contention on warm paths. Non-standard shapes
        // and invalid strings fall back to the cached ICU formatters below.
        if let fast = parseASCIIISO8601(iso) { return fast }
        if let hit = parsed.lookup(iso) { return hit }
        let date = iso8601Fractional.date(from: iso) ?? iso8601Whole.date(from: iso)
        parsed.store(date, for: iso)
        return date
    }

    /// Parses standard ASCII ISO-8601 timestamps (`YYYY-MM-DDTHH:MM:SS[.f+](Z|±HH:MM)`) directly
    /// from UTF-8 bytes using Howard Hinnant's proleptic Gregorian civil-to-days formula.
    /// Returns `nil` for any shape or calendar edge it does not recognize so `parse(_:)` falls
    /// through to `ISO8601DateFormatter`.
    private static func parseASCIIISO8601(_ iso: String) -> Date? {
        var copy = iso
        return copy.withUTF8 { buf -> Date? in
            let count = buf.count
            // Minimum valid length: "YYYY-MM-DDTHH:MM:SSZ" (20 bytes).
            guard count >= 20,
                  buf[4] == 0x2D,   // '-'
                  buf[7] == 0x2D,   // '-'
                  buf[10] == 0x54,  // 'T'
                  buf[13] == 0x3A,  // ':'
                  buf[16] == 0x3A   // ':'
            else { return nil }

            @inline(__always) func digit(_ i: Int) -> Int64? {
                let b = buf[i]
                guard b >= 0x30 && b <= 0x39 else { return nil }
                return Int64(b - 0x30)
            }
            @inline(__always) func twoDigits(_ i: Int) -> Int64? {
                guard let d0 = digit(i), let d1 = digit(i + 1) else { return nil }
                return d0 * 10 + d1
            }

            guard let y0 = digit(0), let y1 = digit(1), let y2 = digit(2), let y3 = digit(3),
                  let month = twoDigits(5),
                  let day = twoDigits(8),
                  let hour = twoDigits(11),
                  let minute = twoDigits(14),
                  let second = twoDigits(17)
            else { return nil }

            let year = y0 * 1000 + y1 * 100 + y2 * 10 + y3
            guard year >= 1, month >= 1, month <= 12, day >= 1 else { return nil }
            let maxDay: Int64
            switch month {
            case 2:
                let isLeap = (year % 4 == 0) && (year % 100 != 0 || year % 400 == 0)
                maxDay = isLeap ? 29 : 28
            case 4, 6, 9, 11:
                maxDay = 30
            default:
                maxDay = 31
            }
            guard day <= maxDay, hour <= 23, minute <= 59, second <= 59 else { return nil }

            var idx = 19
            var fracValue: Int64 = 0
            var fracScale: Double = 1.0
            if idx < count && buf[idx] == 0x2E { // '.'
                idx += 1
                var fracDigits = 0
                while idx < count {
                    let b = buf[idx]
                    if b >= 0x30 && b <= 0x39 {
                        // Match `ISO8601DateFormatter`'s millisecond precision (first 3 digits),
                        // while still validating any trailing sub-millisecond digits.
                        if fracDigits < 3 {
                            fracValue = fracValue * 10 + Int64(b - 0x30)
                            fracScale *= 10.0
                        }
                        fracDigits += 1
                        idx += 1
                    } else {
                        break
                    }
                }
                guard fracDigits > 0 else { return nil }
            }

            let tzOffsetSeconds: Int64
            if idx + 1 == count && buf[idx] == 0x5A { // 'Z'
                tzOffsetSeconds = 0
            } else if idx + 6 == count,
                      (buf[idx] == 0x2B || buf[idx] == 0x2D), // '+' or '-'
                      buf[idx + 3] == 0x3A,                   // ':'
                      let tzH = twoDigits(idx + 1),
                      let tzM = twoDigits(idx + 4),
                      tzH <= 23, tzM <= 59 {
                let sign: Int64 = buf[idx] == 0x2B ? 1 : -1
                tzOffsetSeconds = sign * (tzH * 3_600 + tzM * 60)
            } else {
                return nil
            }

            // Proleptic Gregorian days since 1970-01-01 (Howard Hinnant's `days_from_civil`).
            let y = year - (month <= 2 ? 1 : 0)
            let era = (y >= 0 ? y : y - 399) / 400
            let yoe = y - era * 400
            let doy = (153 * (month + (month > 2 ? -3 : 9)) + 2) / 5 + day - 1
            let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy
            let days = era * 146_097 + doe - 719_468

            let wholeSeconds = days * 86_400 + hour * 3_600 + minute * 60 + second - tzOffsetSeconds
            let interval = Double(wholeSeconds) + (fracValue > 0 ? Double(fracValue) / fracScale : 0.0)
            return Date(timeIntervalSince1970: interval)
        }
    }

    /// Formats a `Date` as an internet-date-time ISO-8601 string using the shared formatter instead
    /// of allocating a fresh `ISO8601DateFormatter` per call.
    public static func isoString(from date: Date, fractionalSeconds: Bool = false) -> String {
        (fractionalSeconds ? iso8601Fractional : iso8601Whole).string(from: date)
    }

    /// Formats `date` using a cached `DateFormatter` keyed by `(format, locale, calendar, timeZone)`
    /// so hot list rows do not allocate a fresh ICU formatter per call while still respecting
    /// injectable `Calendar` / `TimeZone` parameters.
    static func formatDate(_ date: Date, format: String, locale: String? = nil,
                           calendar: Calendar? = nil, timeZone: TimeZone) -> String {
        formatters.string(from: date, format: format, locale: locale, calendar: calendar, timeZone: timeZone)
    }

    // The same few thousand timestamps come back on every snapshot, and the list's grouping, its
    // rows and the drawer each read them again per render — an ICU parse every time. A string
    // parses to one instant forever, so the answer is kept; the bound only stops a long session
    // from growing it without end. Locked: `parse` is called off the main actor too.
    private static let parsed = ParseCache()
    private static let formatters = DateFormatterCache()

    private final class DateFormatterCache: @unchecked Sendable {
        private struct Key: Hashable {
            let format: String
            let locale: String?
            let calendar: Calendar.Identifier?
            let timeZoneID: String
            let timeZoneOffset: Int
        }

        private let lock = NSLock()
        private var cache: [Key: DateFormatter] = [:]

        func string(from date: Date, format: String, locale: String?,
                    calendar: Calendar?, timeZone: TimeZone) -> String {
            let key = Key(
                format: format,
                locale: locale,
                calendar: calendar?.identifier,
                timeZoneID: timeZone.identifier,
                timeZoneOffset: timeZone.secondsFromGMT()
            )
            lock.lock()
            defer { lock.unlock() }
            if let existing = cache[key] {
                return existing.string(from: date)
            }
            if cache.count >= 64 { cache.removeAll(keepingCapacity: true) }
            let formatter = DateFormatter()
            if let locale { formatter.locale = Locale(identifier: locale) }
            if let calendar { formatter.calendar = calendar }
            formatter.timeZone = timeZone
            formatter.dateFormat = format
            cache[key] = formatter
            return formatter.string(from: date)
        }
    }

    private final class ParseCache: @unchecked Sendable {
        private let lock = NSLock()
        private var dates: [String: Date?] = [:]

        /// `.some(nil)` is a string already known not to parse.
        func lookup(_ iso: String) -> Date?? {
            lock.lock()
            defer { lock.unlock() }
            return dates[iso]
        }

        func store(_ date: Date?, for iso: String) {
            lock.lock()
            defer { lock.unlock() }
            if dates.count >= 16_384 { dates.removeAll(keepingCapacity: true) }
            dates[iso] = .some(date)
        }
    }
}

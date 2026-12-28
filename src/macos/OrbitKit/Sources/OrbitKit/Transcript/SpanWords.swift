import Foundation

/// The spans and relative times the English helpers write (`RelativeTime`, `ExceptionCards.checkDuration`,
/// `ThinkingSummary.duration`, `WikiRunsLogic.duration`), in the reader's language. Web parity: `spanWords`
/// (`src/web/src/lib/timeWords.ts`) and the transcript's `relTime`.
extension OrbitL10n {
    /// `45s`, `3m 12s`, `2h 5m`, `3d 4h`, `2w`. Anything else keeps its own words.
    public func spanWords(_ span: String) -> String { knownSpan(span) ?? span }

    /// `just now`, `5m ago`, `1w ago`. Anything else, an older line's date among it, keeps its own words.
    public func agoWords(_ line: String) -> String {
        if line == "just now" { return t(OrbitL10n.Sessions.ownerRequestJustNow) }
        guard line.hasSuffix(" ago"), let span = knownSpan(String(line.dropLast(4))) else { return line }
        return t(OrbitL10n.Sessions.ownerRequestAgo, ["span": .text(span)])
    }

    /// `in 27 sec`, `in 11 min`, `in 2 hr`, `in 3 days` (`AutoRetryLogic.countdownText`). Anything else keeps
    /// its own words.
    public func countdownWords(_ countdown: String) -> String {
        let parts = countdown.split(separator: " ")
        guard parts.count == 3, parts[0] == "in", parts[1].allSatisfy(\.isNumber) else { return countdown }
        let count = ["count": Argument.text(String(parts[1]))]
        switch parts[2] {
        case "sec": return t(OrbitL10n.Sessions.transcriptInSeconds, count)
        case "min": return t(OrbitL10n.Sessions.transcriptInMinutes, count)
        case "hr": return t(OrbitL10n.Sessions.transcriptInHours, count)
        case "days": return t(OrbitL10n.Sessions.transcriptInDays, count)
        default: return countdown
        }
    }

    private func knownSpan(_ span: String) -> String? {
        let parts = span.split(separator: " ")
        guard let first = parts.first, let last = parts.last, parts.count <= 2,
              parts.allSatisfy({ $0.count > 1 && $0.dropLast().allSatisfy(\.isNumber) }) else { return nil }
        let count = Argument.text(String(first.dropLast()))
        let rest = Argument.text(String(last.dropLast()))
        switch String(parts.compactMap(\.last)) {
        case "s": return t(OrbitL10n.Sessions.ownerRequestSpanSeconds, ["count": count])
        case "m": return t(OrbitL10n.Sessions.ownerRequestSpanMinutes, ["count": count])
        case "ms": return t(OrbitL10n.Sessions.transcriptSpanMinutesSeconds, ["minutes": count, "seconds": rest])
        case "h": return t(OrbitL10n.Sessions.ownerRequestSpanHours, ["count": count])
        case "hm": return t(OrbitL10n.Sessions.ownerRequestSpanHoursMinutes, ["hours": count, "minutes": rest])
        case "d": return t(OrbitL10n.Sessions.ownerRequestSpanDays, ["count": count])
        case "dh": return t(OrbitL10n.Sessions.ownerRequestSpanDaysHours, ["days": count, "hours": rest])
        case "w": return t(OrbitL10n.Sessions.transcriptSpanWeeks, ["count": count])
        default: return nil
        }
    }
}

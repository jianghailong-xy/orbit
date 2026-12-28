import Foundation

/// What a stretch of reasoning says on its folded row.
///
/// A bare "Thinking" told a reader nothing about whether opening it was worth it, and a turn
/// stacks ten of them (measured on this deployment: a DeepSeek turn closes 10 blocks at the
/// median, 51 at p90, totalling 23k characters at the median and 122k at p90). The row states how
/// long the stretch took and how much it came to, so that judgement can be made without opening it.
///
/// The web twin is `src/web/src/lib/thinkingDraft.ts`; the wording is deliberately identical, so a
/// reader moving between the clients reads the same row.
///
/// Duration is the runner's: it times the stretch and stores the result on the durable `thinking`
/// that closes it (`thinkingMs`), which is all a transcript read back from the server still has —
/// `thinking_delta` is never stored. A block an older runner stored has no such figure; for it the
/// runner's own event clock (`RunEvent.ts` on the first `thinking_delta` and on the closing event)
/// stands in, when this client watched the stretch stream, rather than `Date()`.
public enum ThinkingSummary {
    /// The runner stamps `2026-09-15T17:51:52.123Z`; a formatter without `.withFractionalSeconds`
    /// returns nil for exactly that shape, so both are tried — which is what `RelativeTime.parse`
    /// does, with the same two option sets (`.withInternetDateTime` is `ISO8601DateFormatter`'s
    /// default). It is asked rather than repeated because it keeps what it parsed: the transcript
    /// reads the same rows' clocks on every update (`ReceiptAnchor.Clocks`), an ICU parse each.
    public static func date(_ stamp: String?) -> Date? {
        guard let stamp else { return nil }
        return RelativeTime.parse(stamp)
    }

    /// Seconds between two stamps. Nil when either is missing or unparseable, or when they do not
    /// advance — a stretch is reported with no duration rather than with a wrong one.
    public static func elapsed(from: String?, to: String?) -> TimeInterval? {
        guard let start = date(from), let end = date(to), end > start else { return nil }
        return end.timeIntervalSince(start)
    }

    /// Whole seconds under a minute. Never "0s": rounding a 400ms block to zero reads as "it did
    /// not happen".
    public static func duration(_ seconds: TimeInterval) -> String {
        let total = max(1, Int(seconds.rounded()))
        if total < 60 { return "\(total)s" }
        let minutes = total / 60
        let rest = total % 60
        return rest == 0 ? "\(minutes)m" : "\(minutes)m \(rest)s"
    }

    /// Size in characters rather than words: the reasoning is as often CJK as English, and a word
    /// count reads as 1 for a whole Chinese paragraph.
    public static func size(_ chars: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        func said(_ size: String) -> String { l10n.t(OrbitL10n.Sessions.transcriptThinkingSize, ["size": .text(size)]) }
        if chars < 1000 { return said("\(chars)") }
        let thousands = String(format: "%.1f", Double(chars) / 1000)
        let trimmed = thousands.hasSuffix(".0") ? String(thousands.dropLast(2)) : thousands
        return said("\(trimmed)k")
    }

    /// `Thought for 1m 47s`, or `Thought` where no clock measured it.
    static func thought(for seconds: TimeInterval?, l10n: OrbitL10n) -> String {
        guard let seconds else { return l10n.t(OrbitL10n.Sessions.transcriptThought) }
        return l10n.t(OrbitL10n.Sessions.transcriptThoughtFor, ["duration": .text(l10n.spanWords(duration(seconds)))])
    }

    /// The row for a stretch still being written: `Thinking… 12s · 1.4k chars`, its clock read
    /// against `now` so a caller ticking once a second keeps it running. The stretch is folded by
    /// default (docs/mocks/thinking-fold-live), so this row is what says it is still working. No
    /// clock when its start was never seen, or when this device's clock is behind the runner's.
    public static func liveLabel(chars: Int, startedTs: String?, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var label = l10n.t(OrbitL10n.Sessions.transcriptThinking)
        if let start = date(startedTs), now > start {
            label += " \(l10n.spanWords(duration(now.timeIntervalSince(start)))) ·"
        }
        return "\(label) \(size(chars, l10n: l10n))"
    }

    /// The whole row for a settled stretch: `Thought for 1m 47s · 3 blocks · 21k chars`. The block
    /// count appears only when blocks were folded together, and the duration only when the clock
    /// that measured it survived — the runner's stored `thinkingMs` first, the watched span after.
    public static func settledLabel(chars: Int, blocks: Int, startedTs: String?, finishedTs: String?,
                                    thinkingMs: Int? = nil, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var parts: [String] = []
        if let ms = thinkingMs, ms > 0 {
            parts.append(thought(for: Double(ms) / 1000, l10n: l10n))
        } else {
            parts.append(thought(for: elapsed(from: startedTs, to: finishedTs), l10n: l10n))
        }
        if blocks > 1 { parts.append(l10n.t(OrbitL10n.Sessions.transcriptThinkingBlocks, ["count": .text("\(blocks)")])) }
        parts.append(size(chars, l10n: l10n))
        return parts.joined(separator: " · ")
    }
}

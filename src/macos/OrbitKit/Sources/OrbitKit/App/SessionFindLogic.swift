import Foundation

/// English copy for in-session find across iOS and macOS (web parity: `SessionFind.tsx`).
public enum SessionFindCopy {
    public static let menuItem = "Find in session"
    public static let placeholder = "Find in session…"
    public static let cancel = "Cancel"
    public static let searching = "Searching…"
    public static let noMatches = "No matches"
    public static let newestFirst = "Newest first"
    public static let olderHistory = "older history"
    public static let previousMatch = "Previous match"
    public static let nextMatch = "Next match"
    public static let close = "Close find"
    public static let clear = "Clear search"
    public static let emptyHint = "Search messages, tool calls, and thinking across the entire session."
    public static let searchFailed = "Couldn't search this session."
    /// What a matching message is called on the guest view, where it may be the owner's, another
    /// guest's or the reader's own (board docs/mocks/guest-session-find, Q2).
    public static let guestMessageHit = "Message"
}

/// Pure, UI-free logic for in-session find (`GET /sessions/:id/events/search`), shared between iOS
/// and macOS and mirrored on Android (`SessionFindLogic`).
public enum SessionFindLogic {
    /// Ceiling on older/newer pages a single jump may load (web parity: `SessionFind.MAX_LOAD_PAGES`).
    public static let maxLoadPages = 30
    /// Debounce between keystrokes before calling the server (web parity: `SessionFind.DEBOUNCE_MS`).
    public static let debounceMilliseconds = 200
    /// Server page limit for one in-session search query (web parity: `sessionEventSearchQuery`).
    public static let searchLimit = 200

    /// What kind of event matched, for the result row (web parity: `SessionFind.hitLabel`).
    /// `userLabel` is what a matching message is called: `You` in the owner's console,
    /// `SessionFindCopy.guestMessageHit` on the guest view.
    public static func hitLabel(type: String, toolName: String?, userLabel: String = "You") -> String {
        if let toolName, !toolName.isEmpty { return toolName }
        switch type {
        case "user": return userLabel
        case "assistant": return "Reply"
        case "thinking": return "Thinking"
        case "error": return "Error"
        case "tool_result": return "Tool output"
        case "tool_use": return "Tool call"
        default: return type.isEmpty ? "Message" : type
        }
    }

    /// True when the hit represents a tool invocation or output (tinted with the execution accent).
    public static func isToolHit(type: String, toolName: String?) -> Bool {
        if let toolName, !toolName.isEmpty { return true }
        return type == "tool_use" || type == "tool_result"
    }

    /// The needles to highlight for `query`: the whitespace-collapsed phrase (with Markdown `*` / `` ` ``
    /// stripped so pasted formatted text matches rendered prose) plus each space-separated word, sorted
    /// longest-first so a phrase match wins over its individual words (web parity: `queryWords`).
    public static func queryWords(_ query: String) -> [String] {
        let stripped = query.replacingOccurrences(of: "*", with: "")
            .replacingOccurrences(of: "`", with: "")
        let words = stripped
            .split(whereSeparator: { $0.isWhitespace })
            .map(String.init)
        guard !words.isEmpty else { return [] }
        let phrase = words.joined(separator: " ")
        var seen: Set<String> = []
        var unique: [String] = []
        for candidate in [phrase] + words {
            let key = candidate.lowercased()
            if !candidate.isEmpty, seen.insert(key).inserted {
                unique.append(candidate)
            }
        }
        return unique.sorted { a, b in
            if a.count != b.count { return a.count > b.count }
            return a < b
        }
    }

    /// Every non-overlapping case-insensitive occurrence of `queryWords(query)` in `text`, as UTF-16
    /// `NSRange`s in document order (capped by `limit` so a 1-character query in a huge reply stays
    /// fast). Uses `NSRegularExpression` case-insensitive matching so Unicode length-changing
    /// lowercasing never shifts offsets.
    public static func matchUTF16Ranges(in text: String, query: String, limit: Int = 500) -> [NSRange] {
        let needles = queryWords(query)
        guard !text.isEmpty, !needles.isEmpty, limit > 0 else { return [] }
        let pattern = needles.map { NSRegularExpression.escapedPattern(for: $0) }.joined(separator: "|")
        guard let regex = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else {
            return []
        }
        let full = NSRange(location: 0, length: (text as NSString).length)
        var out: [NSRange] = []
        regex.enumerateMatches(in: text, options: [], range: full) { match, _, stop in
            guard let range = match?.range, range.length > 0 else { return }
            out.append(range)
            if out.count >= limit { stop.pointee = true }
        }
        return out
    }

    /// Split a snippet into matched/unmatched segments using `queryWords(query)`, so multi-word
    /// server hits light up every matched word even when they aren't adjacent (web parity:
    /// `splitHighlight`).
    public static func splitHighlight(_ text: String, query: String) -> [SessionSearchHighlight.Segment] {
        guard !text.isEmpty else { return [] }
        let ranges = matchUTF16Ranges(in: text, query: query, limit: 200)
        guard !ranges.isEmpty else { return [SessionSearchHighlight.Segment(text: text, match: false)] }
        let ns = text as NSString
        var out: [SessionSearchHighlight.Segment] = []
        var cursor = 0
        for r in ranges {
            if r.location > cursor {
                out.append(SessionSearchHighlight.Segment(
                    text: ns.substring(with: NSRange(location: cursor, length: r.location - cursor)),
                    match: false))
            }
            out.append(SessionSearchHighlight.Segment(text: ns.substring(with: r), match: true))
            cursor = r.location + r.length
        }
        if cursor < ns.length {
            out.append(SessionSearchHighlight.Segment(
                text: ns.substring(with: NSRange(location: cursor, length: ns.length - cursor)),
                match: false))
        }
        return out
    }

    /// Whether a jump to `seq` must read one more older page first: the hit is older than the oldest
    /// event loaded and the server still holds older ones (web parity: `SessionFind.jumpTo`'s loop).
    public static func needsOlderPage(seq: Int, oldestSeq: Int?, hasMoreOlder: Bool) -> Bool {
        guard let oldestSeq else { return false }
        return seq < oldestSeq && hasMoreOlder
    }

    /// Wrap-around cursor step matching web `SessionFind.step`: from nothing selected (`nil`),
    /// stepping forward (`delta > 0`) enters at newest hit `0`, stepping backward (`delta < 0`)
    /// enters at oldest hit `count - 1`.
    public static func stepIndex(current: Int?, delta: Int, count: Int) -> Int? {
        guard count > 0 else { return nil }
        guard let current else {
            return delta >= 0 ? 0 : count - 1
        }
        return ((current + delta) % count + count) % count
    }

    /// Compact match counter shown in the find bar (e.g. `3 / 14`, `14`, `3 / 200 of 312+`,
    /// `Searching…`, `No matches`).
    public static func statusText(
        query: String,
        isSearching: Bool,
        hitsCount: Int,
        total: Int,
        totalCapped: Bool,
        cursor: Int?
    ) -> String {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if isSearching { return SessionFindCopy.searching }
        guard !trimmed.isEmpty else { return "" }
        if total == 0 || hitsCount == 0 { return SessionFindCopy.noMatches }
        let capped = total > hitsCount
        let totalLabel = "\(total)\(totalCapped ? "+" : "")"
        let prefix = cursor.map { "\($0 + 1) / " } ?? ""
        return capped ? "\(prefix)\(hitsCount) of \(totalLabel)" : "\(prefix)\(hitsCount)"
    }

    /// Summary line above the results list (e.g. `14 matches`, `1 match`, `200 of 312+ matches`).
    public static func listSummary(hitsCount: Int, total: Int, totalCapped: Bool) -> String {
        if total == 0 || hitsCount == 0 { return SessionFindCopy.noMatches }
        let totalLabel = "\(total)\(totalCapped ? "+" : "")"
        if total > hitsCount {
            return "\(hitsCount) of \(totalLabel) matches"
        }
        return total == 1 ? "1 match" : "\(totalLabel) matches"
    }
}

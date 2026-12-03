import Foundation

// The Following page's card in the web's own words: `WatchCard.tsx` over `lib/watches.ts`. The Mac draws
// the web's page (project "macOS client matches the web"), so its card says what the web's card says.
//
// Everything here is new beside `WatchProjection`'s older readings, and nothing replaces one: `condition`,
// `progress`, `expiresIn` and `checked` keep the words the iPhone's rows, the detail sheet and the console
// strip read. `WatchCardCopyTests` holds each sentence to the web's source.

extension WatchProjection {
    /// The card's heading, the web's `describeCondition`: "When the task finishes", "When both tasks
    /// finish, or any 1 of these 2 tasks fails". A leaf counts the targets of its own kind, deleted ones
    /// included, as the web counts them.
    public static func cardCondition(for watch: Watch) -> String {
        "When \(cardPhrase(watch.predicate, targets: watch.targets))"
    }

    private static func cardPhrase(_ predicate: WatchPredicate, targets: [WatchTarget]) -> String {
        switch predicate {
        case .all(let leaf), .any(let leaf):
            guard let kind = leaf.targetKind, let verb = cardVerb(leaf) else { return cardUnreadCondition }
            let n = targets.filter { $0.targetKind == kind }.count
            let noun = kind == .session ? "session" : "task"
            if n <= 1 { return "the \(noun) \(verb.one)" }
            // The threshold, not the set: one of them is enough, and the sentence says so.
            if case .any = predicate { return "any 1 of these \(n) \(noun)s \(verb.one)" }
            return "\(n == 2 ? "both" : "all \(n)") \(noun)s \(verb.many)"
        case .allOf(let operands):
            return operands.map { cardPhrase($0, targets: targets) }.joined(separator: ", and ")
        case .anyOf(let operands):
            return operands.map { cardPhrase($0, targets: targets) }.joined(separator: ", or ")
        case .unknown:
            return cardUnreadCondition
        }
    }

    /// A condition this build's grammar has no words for (a leaf or a term newer than it).
    static let cardUnreadCondition = "a condition this version of Orbit can't show"

    /// The web's `LEAF_COPY` `one` and `many`.
    static func cardVerb(_ leaf: WatchLeaf) -> (one: String, many: String)? {
        switch leaf {
        case .sessionTurnSettled: return ("finishes its turn", "finish their turns")
        case .sessionRunTerminal: return ("ends", "end")
        case .sessionLifecycleTerminal: return ("is moved to Completed or Trash", "are moved to Completed or Trash")
        case .sessionNeedsAttention: return ("asks for an approval", "ask for an approval")
        case .taskTerminal: return ("finishes", "finish")
        case .taskDone: return ("is done", "are done")
        case .taskFailed: return ("fails", "fail")
        case .unknown: return nil
        }
    }

    /// The Progress row, the web card's `describeProgress(progress)`: "0 met", "3 of 7 met · 1 deleted".
    /// The card counts against every target the watch names, whatever the condition asks for.
    public static func cardProgress(for watch: Watch) -> String {
        let total = watch.targets.count
        if total == 0 { return "No targets" }
        let met = watch.targets.filter { $0.state == .satisfied }.count
        let gone = watch.targets.filter { $0.state == .gone }.count
        let text = total > 1 ? "\(met) of \(total) met" : "\(met) met"
        return gone > 0 ? "\(text) · \(gone) deleted" : text
    }

    /// How much of the Progress row's bar is filled, 0 to 1: the targets that met the condition over the
    /// number it needs (`thresholdOf`), rounded to a whole percent and never past the track.
    public static func cardProgressFraction(for watch: Watch) -> Double {
        let needed = threshold(watch.predicate, targets: watch.targets).needed
        guard needed > 0 else { return 0 }
        let met = watch.targets.filter { $0.state == .satisfied }.count
        return min(1, (Double(met) / Double(needed) * 100).rounded() / 100)
    }

    /// The web's `ago`: "just now" under ten seconds, then the span and "ago" ("20s ago", "3h 20m ago").
    public static func cardAgo(_ iso: String?, now: Date = Date()) -> String {
        guard let iso else { return "never" }
        guard let at = RelativeTime.parse(iso) else { return "unknown" }
        let diff = now.timeIntervalSince(at)
        return diff < 10 ? "just now" : "\(duration(diff)) ago"
    }

    /// The heading's right side: "created 8m ago" while the watch is live, "triggered 2h ago" once it
    /// matched, "ended 1d ago" for every other end.
    public static func cardAge(for watch: Watch, now: Date = Date()) -> String {
        if WatchStateMachine.isLive(watch.state) { return "created \(cardAgo(watch.createdAt, now: now))" }
        if watch.state == .matched, let match = watch.matches.last {
            return "triggered \(cardAgo(match.matchedAt, now: now))"
        }
        return "ended \(cardAgo(watch.state == .expired ? watch.expiresAt : watch.updatedAt, now: now))"
    }

    /// The Updated row's first half, "Last change 8m ago": the latest of the watch's creation, a target's
    /// recorded change and a Match (the web's `lastChangedAt`).
    public static func cardLastChange(for watch: Watch, now: Date = Date()) -> String {
        var latest = watch.createdAt
        var best = RelativeTime.parse(latest)
        for candidate in watch.targets.compactMap(\.lastEvaluatedAt) + watch.matches.map(\.matchedAt) {
            guard let at = RelativeTime.parse(candidate) else { continue }
            if let known = best, at <= known { continue }
            best = at
            latest = candidate
        }
        return "Last change \(cardAgo(latest, now: now))"
    }

    /// The Updated row's second half, which the card draws muted: "checked 20s ago", "checked 3m ago (paused)".
    public static func cardChecked(for watch: Watch, now: Date = Date()) -> String {
        "checked \(cardAgo(watch.lastEvaluatedAt, now: now))\(watch.state == .paused ? " (paused)" : "")"
    }

    /// The card's deadline row.
    public struct CardExpiry: Equatable, Sendable {
        /// "Expires" while the watch is live, "Expired" once it ran out.
        public let label: String
        /// "in 6d", "now", or "2h ago" for an expired watch.
        public let text: String
        /// Under an hour left: the web draws `text` in its warning colour.
        public let soon: Bool
        /// The moment itself, which the card draws muted after `text`: "Dec 9, 08:19 AM".
        public let date: String
    }

    /// The deadline while it still means something (the web's `expiryLabel` and `absTime`): how long a
    /// live watch has left, or when an expired one ran out. Nil for every other end.
    public static func cardExpiry(for watch: Watch, now: Date = Date(), locale: Locale = .current,
                                  timeZone: TimeZone = .current) -> CardExpiry? {
        guard let at = RelativeTime.parse(watch.expiresAt) else { return nil }
        let date = cardMoment(at, locale: locale, timeZone: timeZone)
        if WatchStateMachine.isLive(watch.state) {
            let left = at.timeIntervalSince(now)
            return CardExpiry(label: "Expires", text: left <= 0 ? "now" : "in \(duration(left))",
                              soon: left < 3_600, date: date)
        }
        guard watch.state == .expired else { return nil }
        return CardExpiry(label: "Expired", text: cardAgo(watch.expiresAt, now: now), soon: false, date: date)
    }

    /// A deadline as a moment in the reader's own locale, the web's `absTime`: short month, day, and the
    /// hour and minute at two digits ("Dec 9, 08:19 AM"). Put together here rather than from one template:
    /// which word joins a date to a time ("Dec 9 at 8:19 AM") and how wide the hour is differ from one
    /// system's ICU to the next, and the browser's own formatter fixes both.
    static func cardMoment(_ date: Date, locale: Locale, timeZone: TimeZone) -> String {
        let day = DateFormatter()
        day.locale = locale
        day.timeZone = timeZone
        day.setLocalizedDateFormatFromTemplate("MMMd")
        let time = DateFormatter()
        time.locale = locale
        time.timeZone = timeZone
        var pattern = DateFormatter.dateFormat(fromTemplate: "jmm", options: 0, locale: locale) ?? "HH:mm"
        // A lone hour letter becomes two; a pattern with quoted words of its own is left as it is.
        if !pattern.contains("'") {
            pattern = pattern.replacingOccurrences(of: "(?<![hHkK])([hHkK])(?![hHkK])", with: "$1$1",
                                                   options: .regularExpression)
        }
        time.dateFormat = pattern
        return "\(day.string(from: date)), \(time.string(from: date))"
    }
}

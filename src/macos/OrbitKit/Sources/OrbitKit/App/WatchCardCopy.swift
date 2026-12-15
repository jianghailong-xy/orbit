import Foundation

// A watch's row under a task's Followed by on the Mac, in the web's own words (`lib/watches.ts`). The Mac
// draws the web's page (project "macOS client matches the web"), so its row says what the web's says.
//
// Everything here is new beside `WatchProjection`'s older readings, and nothing replaces one: `condition`,
// `progress`, `expiresIn` and `checked` keep the words the iPhone's rows and the console strip read.
// `WatchCardCopyTests` holds each sentence to the web's source.

extension WatchProjection {
    /// The card's heading, the web's `describeCondition`: "When the task finishes", "When both tasks
    /// finish, or any 1 of these 2 tasks fails", "When at least 2 of 4 tasks are done". A leaf counts the
    /// targets of its own kind, deleted ones included, as the web counts them.
    public static func cardCondition(for watch: Watch) -> String {
        "When \(cardPhrase(watch.predicate, targets: watch.targets))"
    }

    private static func cardPhrase(_ predicate: WatchPredicate, targets: [WatchTarget]) -> String {
        switch predicate {
        case .all(let leaf), .any(let leaf), .atLeast(_, let leaf):
            guard let kind = leaf.targetKind, let verb = cardVerb(leaf) else { return cardUnreadCondition }
            let n = targets.filter { $0.targetKind == kind }.count
            let noun = kind == .session ? "session" : "task"
            if n <= 1 { return "the \(noun) \(verb.one)" }
            if case .atLeast(let count, _) = predicate { return "at least \(count) of \(n) \(noun)s \(verb.many)" }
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

    /// A condition this build has no words for (a leaf or a term newer than every grammar it reads).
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
        case .taskProgressAtLeast: return ("reaches its progress mark", "reach their progress mark")
        case .taskNoProgressFor: return ("stalls", "stall")
        case .sessionJobNoOutputFor: return ("has a job that goes quiet", "have a job that goes quiet")
        case .sessionQuiescent: return ("finishes all its work", "finish all their work")
        case .unknown: return nil
        }
    }

    // MARK: what went wrong

    /// Why a watch needs somebody to look at it, as the card's banner says it.
    public struct CardProblem: Equatable, Sendable {
        public enum Tone: Sendable { case error, warning }
        public let tone: Tone
        public let title: String
        public let detail: String?
    }

    /// The web's `watchProblem`, in its order: a watch that stopped because it lost access or every
    /// target, a delivery that gave up or keeps failing, a notify watch that expired with nobody told,
    /// and a live watch that is losing its targets. Nil when nothing is wrong.
    public static func cardProblem(for watch: Watch) -> CardProblem? {
        if watch.state == .revoked {
            return CardProblem(tone: .error, title: "Stopped: this account can no longer read a target",
                               detail: "Nothing about the targets was delivered once access was lost.")
        }
        if watch.state == .unresolvable {
            return CardProblem(tone: .error, title: "Stopped: every target was deleted",
                               detail: "The condition can never be decided.")
        }
        let all = deliveries(of: watch)
        if let dead = all.first(where: WatchDeadLetter.needsAttention) {
            return CardProblem(tone: .error,
                               title: dead.action == .notifyUser ? "The notification was not delivered"
                                                                 : "The session was not woken",
                               detail: cardErrorProse(dead.lastError))
        }
        if let retrying = all.first(where: { ($0.state == .pending || $0.state == .inFlight) && $0.attempts > 0 }) {
            return CardProblem(tone: .warning,
                               title: "Delivery is retrying: \(retrying.attempts) of \(WatchLimits.maxDeliveryAttempts) attempts failed",
                               detail: cardErrorProse(retrying.lastError))
        }
        if watch.state == .expired, WatchAttentionRule.expiredActions.contains(watch.action) {
            return CardProblem(tone: .warning, title: "Expired before its condition held",
                               detail: "Nothing triggered, so no notification was sent.")
        }
        let gone = watch.targets.filter { $0.state == .gone }.count
        if WatchStateMachine.isLive(watch.state), gone > 0 {
            return CardProblem(tone: .warning,
                               title: "\(gone) of \(watch.targets.count) targets \(gone == 1 ? "was" : "were") deleted",
                               detail: "A deleted target no longer counts toward the condition.")
        }
        return nil
    }

    /// A delivery's `lastError` without the machine code that leads it (`OBSERVER_SESSION_ENDED: …`),
    /// starting with a capital. Nil when nothing is left.
    static func cardErrorProse(_ lastError: String?) -> String? {
        guard let lastError else { return nil }
        let text = lastError.replacingOccurrences(of: "^[A-Z][A-Z_]+:\\s*", with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return text.isEmpty ? nil : text.prefix(1).uppercased() + text.dropFirst()
    }

    // MARK: the rows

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

    /// The web's `ago`: "just now" under ten seconds, then the span and "ago" ("20s ago", "3h 20m ago").
    public static func cardAgo(_ iso: String?, now: Date = Date()) -> String {
        guard let iso else { return "never" }
        guard let at = RelativeTime.parse(iso) else { return "unknown" }
        let diff = now.timeIntervalSince(at)
        return diff < 10 ? "just now" : "\(duration(diff)) ago"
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
    public static func cardMoment(_ date: Date, locale: Locale, timeZone: TimeZone) -> String {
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

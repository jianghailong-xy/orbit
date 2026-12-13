import Foundation

// The Following page's card in the web's own words: `WatchCard.tsx` over `lib/watches.ts`. The Mac draws
// the web's page (project "macOS client matches the web"), so its card says what the web's card says.
//
// Everything here is new beside `WatchProjection`'s older readings, and nothing replaces one: `condition`,
// `progress`, `expiresIn` and `checked` keep the words the iPhone's rows, the detail sheet and the console
// strip read. `WatchCardCopyTests` holds each sentence to the web's source.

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

    // MARK: what went wrong, and where the card is filed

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

    /// The tab a card is under, the web's `watchBucket`: Needs attention while `cardProblem` names
    /// something, otherwise Active while the watch is live and history once it ended.
    public static func cardGroup(of watch: Watch) -> WatchGroup {
        if cardProblem(for: watch) != nil { return .needsAttention }
        return WatchStateMachine.isLive(watch.state) ? .active : .history
    }

    /// Every tab's cards, the web's `groupWatches`: each tab keeps the order the watches came in, but
    /// history, which reads newest end first.
    public static func cardGroups(_ watches: [Watch]) -> [WatchGroup: [Watch]] {
        var groups = Dictionary(grouping: watches, by: cardGroup(of:))
        let ended = (groups[.history] ?? []).enumerated().map { (index: $0.offset, watch: $0.element,
                                                                 at: RelativeTime.parse(cardEndedAt($0.element))) }
        groups[.history] = ended.sorted { a, b in
            let (x, y) = (a.at ?? .distantPast, b.at ?? .distantPast)
            return x == y ? a.index < b.index : x > y
        }.map(\.watch)
        return groups
    }

    /// When a watch stopped being live: its last Match, its deadline, or the write that ended it.
    static func cardEndedAt(_ watch: Watch) -> String {
        if watch.state == .matched, let match = watch.matches.last { return match.matchedAt }
        return watch.state == .expired ? watch.expiresAt : watch.updatedAt
    }

    // MARK: the rows

    /// A target's name on the card: its own, or "Deleted task" once the watch records it gone, which
    /// the card strikes through.
    public static func cardTargetName(_ target: WatchTarget, name: String?) -> String {
        if target.state == .gone { return target.targetKind == .session ? "Deleted session" : "Deleted task" }
        return targetTitle(kind: target.targetKind, id: target.targetResourceId, name: name)
    }

    /// The label of the row under Watching: "Progress" while the watch is live, "Result" once it ended.
    public static func cardProgressLabel(for watch: Watch) -> String {
        WatchStateMachine.isLive(watch.state) ? WatchRowLabel.progress : "Result"
    }

    /// What an ended watch's Result row says in place of the bar: its last Match's reason in words
    /// ("1 of 1 finished all their work"). Nil while the watch is live, and for an end with no Match,
    /// which keeps the bar and its count.
    public static func cardResult(for watch: Watch) -> String? {
        guard !WatchStateMachine.isLive(watch.state), let match = watch.matches.last else { return nil }
        return WatchWakeCard.describeReason(match.reason)
    }

    /// How the watch's latest delivery went, which the Then row says after its action.
    public struct CardDelivery: Equatable, Sendable {
        /// The colour the words are drawn in: the web's `is-delivered` and `is-dead_letter`.
        public enum Tone: Sendable { case plain, delivered, failed }
        /// "sent 2m ago", "turn queued 2m ago", "wake withdrawn", "not delivered", "retrying", "delivering".
        public let text: String
        public let tone: Tone
    }

    /// The Then row's second half (the web's `ThenLine`): the delivery made last. Nil until there is one.
    public static func cardDelivery(for watch: Watch, now: Date = Date()) -> CardDelivery? {
        var latest: (delivery: WatchDelivery, at: Date)?
        for delivery in deliveries(of: watch) {
            let at = RelativeTime.parse(delivery.createdAt) ?? .distantPast
            if let held = latest, at < held.at { continue }
            latest = (delivery, at)
        }
        guard let delivery = latest?.delivery else { return nil }
        switch delivery.state {
        case .delivered:
            let verb = delivery.action == .notifyUser ? "sent" : "turn queued"
            return CardDelivery(text: "\(verb) \(cardAgo(delivery.deliveredAt, now: now))", tone: .delivered)
        case .deadLetter:
            // Taken back on purpose before it ran, which is no failure and never takes its colour.
            return WatchDeadLetter.needsAttention(delivery)
                ? CardDelivery(text: "not delivered", tone: .failed)
                : CardDelivery(text: "wake withdrawn", tone: .plain)
        case .pending, .inFlight, .unknown:
            return CardDelivery(text: delivery.attempts > 0 ? "retrying" : "delivering", tone: .plain)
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

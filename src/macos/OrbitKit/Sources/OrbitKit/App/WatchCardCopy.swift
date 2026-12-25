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
    public static func cardCondition(for watch: Watch, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.say(OrbitL10n.Projects.watchConditionWhen,
                 ["condition": cardPhrase(watch.predicate, targets: watch.targets, l10n: l10n)])
    }

    private static func cardPhrase(_ predicate: WatchPredicate, targets: [WatchTarget], l10n: OrbitL10n) -> String {
        typealias P = OrbitL10n.Projects
        switch predicate {
        case .all(let leaf), .any(let leaf), .atLeast(_, let leaf):
            guard let kind = leaf.targetKind, let verb = cardVerb(leaf, l10n: l10n) else {
                return l10n.t(cardUnreadCondition)
            }
            let n = targets.filter { $0.targetKind == kind }.count
            if n <= 1 {
                return l10n.say(P.watchConditionOne, ["noun": kindNoun(kind, count: 1, l10n: l10n), "does": verb.one])
            }
            let noun = kindNoun(kind, count: n, l10n: l10n)
            if case .atLeast(let count, _) = predicate {
                return l10n.say(P.watchConditionAtLeast, ["count": "\(count)", "total": "\(n)", "noun": noun,
                                                          "does": verb.many])
            }
            // The threshold, not the set: one of them is enough, and the sentence says so.
            if case .any = predicate {
                return l10n.say(P.watchConditionAny, ["total": "\(n)", "noun": noun, "does": verb.one])
            }
            return n == 2 ? l10n.say(P.watchConditionBoth, ["noun": noun, "does": verb.many])
                          : l10n.say(P.watchConditionAll, ["total": "\(n)", "noun": noun, "does": verb.many])
        case .allOf(let operands):
            return operands.map { cardPhrase($0, targets: targets, l10n: l10n) }.joined(separator: l10n.t(P.watchConditionAnd))
        case .anyOf(let operands):
            return operands.map { cardPhrase($0, targets: targets, l10n: l10n) }.joined(separator: l10n.t(P.watchConditionOr))
        case .unknown:
            return l10n.t(cardUnreadCondition)
        }
    }

    /// A condition this build has no words for (a leaf or a term newer than every grammar it reads).
    static let cardUnreadCondition = unknownCondition

    /// The web's `LEAF_COPY` `one` and `many`.
    static func cardVerb(_ leaf: WatchLeaf, l10n: OrbitL10n = OrbitL10n(.en)) -> (one: String, many: String)? {
        leafCopy(leaf).map { (l10n.t($0.one), l10n.t($0.many)) }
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
    public static func cardProblem(for watch: Watch, l10n: OrbitL10n = OrbitL10n(.en)) -> CardProblem? {
        typealias P = OrbitL10n.Projects
        if watch.state == .revoked {
            return CardProblem(tone: .error, title: l10n.t(P.watchProblemRevoked),
                               detail: l10n.t(P.watchProblemRevokedDetail))
        }
        if watch.state == .unresolvable {
            return CardProblem(tone: .error, title: l10n.t(P.watchProblemUnresolvable),
                               detail: l10n.t(P.watchProblemUnresolvableDetail))
        }
        let all = deliveries(of: watch)
        if let dead = all.first(where: WatchDeadLetter.needsAttention) {
            return CardProblem(tone: .error,
                               title: l10n.t(dead.action == .notifyUser ? P.watchProblemNotNotified
                                                                        : P.watchProblemNotWoken),
                               detail: cardErrorProse(dead.lastError))
        }
        if let retrying = all.first(where: { ($0.state == .pending || $0.state == .inFlight) && $0.attempts > 0 }) {
            return CardProblem(tone: .warning,
                               title: l10n.say(P.watchProblemRetrying,
                                               ["failed": "\(retrying.attempts)",
                                                "total": "\(WatchLimits.maxDeliveryAttempts)"]),
                               detail: cardErrorProse(retrying.lastError))
        }
        if watch.state == .expired, WatchAttentionRule.expiredActions.contains(watch.action) {
            return CardProblem(tone: .warning, title: l10n.t(P.watchProblemExpired),
                               detail: l10n.t(P.watchProblemExpiredDetail))
        }
        let gone = watch.targets.filter { $0.state == .gone }.count
        if WatchStateMachine.isLive(watch.state), gone > 0 {
            return CardProblem(tone: .warning,
                               title: l10n.say(gone == 1 ? P.watchProblemGoneOne : P.watchProblemGone,
                                               ["gone": "\(gone)", "total": "\(watch.targets.count)"]),
                               detail: l10n.t(P.watchProblemGoneDetail))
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
    public static func cardProgress(for watch: Watch, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        typealias P = OrbitL10n.Projects
        let total = watch.targets.count
        if total == 0 { return l10n.t(P.watchProgressNone) }
        let met = watch.targets.filter { $0.state == .satisfied }.count
        let gone = watch.targets.filter { $0.state == .gone }.count
        let text = total > 1 ? l10n.say(P.watchProgressMetOf, ["met": "\(met)", "needed": "\(total)"])
                             : l10n.say(P.watchProgressMet, ["met": "\(met)"])
        return gone > 0 ? text + ScheduleCopy.separator + l10n.say(P.watchProgressDeleted, ["count": "\(gone)"]) : text
    }

    /// The web's `ago`: "just now" under ten seconds, then the span and "ago" ("20s ago", "3h 20m ago"),
    /// worded in `l10n`'s language (the browser's `localizedAgo`).
    public static func cardAgo(_ iso: String?, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let iso else { return l10n.t(OrbitL10n.Projects.watchNever) }
        guard let at = RelativeTime.parse(iso) else { return l10n.t(OrbitL10n.Common.unknown) }
        let diff = now.timeIntervalSince(at)
        return l10n.agoWords(diff < 10 ? "just now" : "\(duration(diff)) ago")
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
                                  timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en)) -> CardExpiry? {
        guard let at = RelativeTime.parse(watch.expiresAt) else { return nil }
        let date = cardMoment(at, locale: locale, timeZone: timeZone)
        typealias P = OrbitL10n.Projects
        if WatchStateMachine.isLive(watch.state) {
            let left = at.timeIntervalSince(now)
            return CardExpiry(label: l10n.t(P.watchExpiresLabel),
                              text: left <= 0 ? l10n.t(P.watchExpiryNow)
                                              : l10n.say(P.watchExpiryIn, ["span": l10n.spanWords(duration(left))]),
                              soon: left < 3_600, date: date)
        }
        guard watch.state == .expired else { return nil }
        return CardExpiry(label: l10n.t(OrbitL10n.Sessions.transcriptExpired),
                          text: cardAgo(watch.expiresAt, now: now, l10n: l10n), soon: false, date: date)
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

import Foundation

// How a watch reads on a card, a Following row and a session header: who is being watched, for
// what, how fresh that reading is, and what happens when the condition holds — answered without
// opening anything. Pure (`now` is injectable) and English, like the rest of the app's strings.
//
// None of the Background process vocabulary on purpose (contract §9.2): a watch is a row on the
// control plane, not a process, and a session waiting on one is "Watching", not "Background process
// running". Real shells and dev servers keep that tray.

/// Where a watch's targets stand.
public struct WatchProgress: Equatable, Sendable {
    /// Targets a leaf the condition names holds for (SATISFIED).
    public let met: Int
    /// Targets still in the set: everything but GONE.
    public let live: Int
    /// Targets whose rows were deleted — out of the set, never counted as met (contract §4).
    public let gone: Int

    public init(_ targets: [WatchTarget]) {
        met = targets.filter { $0.state == .satisfied }.count
        gone = targets.filter { $0.state == .gone }.count
        live = targets.count - gone
    }
}

/// How far to trust the progress a card shows.
public enum WatchFreshness: Equatable, Sendable {
    /// Looked at recently enough that evaluation is keeping up.
    case fresh
    /// ACTIVE and not looked at for longer than a working evaluator ever leaves it (see `staleAfter`).
    case stale
    /// ACTIVE, just created, and not looked at yet.
    case pending
    /// Not evaluated by design: paused or ended.
    case idle

    /// Every live watch is scheduled at most one reconciliation period (60s) ahead and claimed under a
    /// 60s lease (apiserver `watch-evaluator.service.ts`), so three minutes without a look means
    /// evaluation isn't happening rather than that it's slow.
    public static let staleAfter: TimeInterval = 180

    public static func of(_ watch: Watch, now: Date = Date()) -> WatchFreshness {
        guard watch.state == .active else { return .idle }
        guard let looked = watch.lastEvaluatedAt.flatMap(RelativeTime.parse) else {
            let created = RelativeTime.parse(watch.createdAt) ?? now
            return now.timeIntervalSince(created) > staleAfter ? .stale : .pending
        }
        return now.timeIntervalSince(looked) > staleAfter ? .stale : .fresh
    }
}

/// Why a watch belongs under Needs attention. A watch that can't go on watching has to say so
/// (contract §3), and a dead letter has to be visible.
public enum WatchAttention: Equatable, Sendable {
    /// A delivery gave up, with the error it kept.
    case deliveryFailed(String?)
    /// A delivery failed and is being retried; how many attempts have failed so far.
    case deliveryRetrying(failedAttempts: Int)
    /// Access to a target was withdrawn, so the watch stopped without reporting on them.
    case revoked
    /// Every target was deleted, so the condition can never be decided.
    case unresolvable
    /// It ran out with nobody told: no session waits on a NOTIFY_USER watch, so no end of it is delivered.
    case expiredUnheard
    /// ACTIVE, but evaluation isn't keeping up.
    case stale

    public var text: String { text(l10n: OrbitL10n(.en)) }

    public func text(l10n: OrbitL10n) -> String {
        typealias P = OrbitL10n.Projects
        switch self {
        case .deliveryFailed(let error):
            guard let error, !error.isEmpty else { return l10n.t(P.watchAttentionDeliveryFailed) }
            return l10n.say(P.watchAttentionDeliveryFailedWith, ["error": error])
        case .deliveryRetrying(let failed):
            return l10n.say(P.watchAttentionRetrying, ["failed": "\(failed)",
                                                       "total": "\(WatchLimits.maxDeliveryAttempts)"])
        case .revoked:
            return l10n.t(P.watchAttentionRevoked)
        case .unresolvable:
            return l10n.t(P.watchProblemUnresolvable)
        case .expiredUnheard:
            return l10n.t(P.watchAttentionExpiredUnheard)
        case .stale:
            return l10n.t(P.watchAttentionStale)
        }
    }
}

public enum WatchProjection {
    // MARK: attention

    /// Every delivery the watch caused: its Matches', then its end's.
    public static func deliveries(of watch: Watch) -> [WatchDelivery] {
        watch.matches.flatMap(\.deliveries) + watch.expiryDeliveries.map(\.delivery)
    }

    /// Why this watch is somebody's to look at, in the order the card says it. An ended watch is filed by the
    /// contract's `attention` rule (`WatchAttentionRule`, `WatchDeadLetter.needsAttention`) — the same rule
    /// `GET /watches?needsAttention=true` reads by, so a watch the server hands back under that read is one this
    /// needs attention. `.stale` is this client's own reading of a watch that is still live.
    public static func attention(for watch: Watch, now: Date = Date()) -> [WatchAttention] {
        let all = deliveries(of: watch)
        var reasons: [WatchAttention] = []
        if let failed = all.last(where: WatchDeadLetter.needsAttention) {
            reasons.append(.deliveryFailed(failed.lastError))
        }
        if let retrying = all.last(where: { ($0.state == .pending || $0.state == .inFlight) && $0.attempts > 0 }) {
            reasons.append(.deliveryRetrying(failedAttempts: retrying.attempts))
        }
        if watch.state == .revoked { reasons.append(.revoked) }
        if watch.state == .unresolvable { reasons.append(.unresolvable) }
        if watch.state == .expired, WatchAttentionRule.expiredActions.contains(watch.action) {
            reasons.append(.expiredUnheard)
        }
        if WatchFreshness.of(watch, now: now) == .stale { reasons.append(.stale) }
        return reasons
    }

    // MARK: copy

    /// "Watching 7 targets" — what a session waiting on a watch reads as, in place of
    /// "Background process running".
    public static func watchingLabel(targets n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.watchHeaderTargets, ["count": .number(n)])
    }

    public static func targetCount(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.watchTargetCount,
               ["count": .text("\(n)"), "noun": .text(l10n.t(OrbitL10n.Projects.watchNounTarget, ["count": .number(n)]))])
    }

    /// The noun a set of targets counts in, the way the browser's `targetNoun` counts it: the one
    /// kind every target shares ("tasks", "sessions"), and "targets" whenever a watch covers more
    /// than one. A task's run session is that task here (`WatchTarget.waitedOn`). The strip's
    /// middle says the same noun the card's rows do.
    public static func targetNoun(_ watches: [Watch], count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let kinds = Set(watches.flatMap { $0.targets.map(\.waitedOn.targetKind) })
        typealias P = OrbitL10n.Projects
        guard kinds.count == 1, let kind = kinds.first, kind != .unknown else {
            return l10n.t(P.watchNounTarget, ["count": .number(count)])
        }
        return kindNoun(kind, count: count, l10n: l10n)
    }

    /// A kind's noun, counted: "task", "sessions".
    static func kindNoun(_ kind: WatchTargetKind, count: Int, l10n: OrbitL10n) -> String {
        typealias P = OrbitL10n.Projects
        let noun = kind == .session ? P.watchNounSession : kind == .landingHold ? P.watchNounLandingHold : P.watchNounTask
        return l10n.t(noun, ["count": .number(count)])
    }

    /// What one watch's condition asks for, over the targets its leaf can read: "all 4 tasks", "any
    /// 1 of 4 tasks". The count is the predicate's own — an ANY watch over four targets is done
    /// after one — so the middle of the strip line says what the wait needs, not what it covers.
    /// The browser's `thresholdLine` over `thresholdOf` reads the same, and the two agree on every
    /// condition both of them can read.
    ///
    /// A quorum states its own count, "2 of 4 tasks", as the browser does. A condition this build
    /// cannot read states no threshold: the line counts the targets it can see instead ("4 tasks").
    /// It does **not** fall back to "all 4 tasks": that is a requirement of the line's own, said
    /// about a condition the card right beside it refuses to show. A composite, which this build
    /// does read, keeps asking for the whole set — the browser's rule for it too.
    public static func thresholdLabel(_ predicate: WatchPredicate, targets: [WatchTarget],
                                      watches: [Watch], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let kind: WatchTargetKind?
        switch predicate {
        case .all(let leaf), .any(let leaf), .atLeast(_, let leaf): kind = leaf.targetKind
        case .allOf, .anyOf, .unknown: kind = nil
        }
        let of = kind.map { k in targets.filter { $0.targetKind == k }.count } ?? targets.count
        let noun = targetNoun(watches, count: of, l10n: l10n)
        typealias P = OrbitL10n.Projects
        if of == 0 { return l10n.say(P.watchThresholdNone, ["noun": noun]) }
        guard predicate.isKnown else { return l10n.say(P.watchTargetCount, ["count": "\(of)", "noun": noun]) }
        var needed = of
        if case .any = predicate, of > 0 { needed = 1 }
        if case .atLeast(let count, _) = predicate { needed = min(count, of) }
        if needed == of { return l10n.say(P.watchThresholdAll, ["total": "\(of)", "noun": noun]) }
        if needed == 1 { return l10n.say(P.watchThresholdAny, ["total": "\(of)", "noun": noun]) }
        return l10n.say(P.watchThresholdSome, ["needed": "\(needed)", "total": "\(of)", "noun": noun])
    }

    /// The card's first line.
    public static func headline(for watch: Watch, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let live = WatchProgress(watch.targets).live
        typealias P = OrbitL10n.Projects
        switch watch.state {
        case .active: return watchingLabel(targets: live, l10n: l10n)
        case .paused: return l10n.say(P.watchHeadlinePaused, ["targets": targetCount(live, l10n: l10n)])
        case .matched: return l10n.t(P.watchHeadlineMatched)
        case .expired: return l10n.t(OrbitL10n.Sessions.transcriptExpired)
        case .cancelled: return l10n.t(OrbitL10n.Sessions.transcriptStopped)
        case .revoked: return l10n.t(P.watchHeadlineRevoked)
        case .unresolvable: return l10n.t(P.watchHeadlineUnresolvable)
        case .unknown: return l10n.t(P.watchHeadlineUnknown)
        }
    }

    /// "3 of 7 finished", plus " · 1 gone" when a target was deleted. The verb is the condition's
    /// own when it names one leaf; with several a target counts once any of them holds, so it's "met".
    /// The denominator is the threshold the condition sets, not the set itself: the targets it reads
    /// are the ones still in it, and the count is left off when one is all it takes (web's
    /// `describeProgress` over `thresholdOf`, the same two rules).
    public static func progress(for watch: Watch, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let p = WatchProgress(watch.targets)
        let needed = threshold(watch.predicate, targets: watch.targets.filter { $0.state != .gone }).needed
        let verb = metWord(watch.predicate, l10n: l10n)
        typealias P = OrbitL10n.Projects
        let text = needed == 1 ? l10n.say(P.watchProgressVerb, ["met": "\(p.met)", "verb": verb])
                               : l10n.say(P.watchProgressVerbOf, ["met": "\(p.met)", "needed": "\(needed)", "verb": verb])
        return p.gone > 0 ? text + ScheduleCopy.separator + l10n.say(P.watchProgressGone, ["count": "\(p.gone)"]) : text
    }

    /// The threshold the condition itself sets, over the targets it can read: how many of them have to
    /// meet the leaf (`needed`) and how many it reads at all (`of`). One target settles an ANY watch,
    /// so it is done after the first — whatever the set it covers — and a quorum after its count. A
    /// composite names no one leaf, and a term this build can't read has no leaf to read a kind from, so
    /// both ask for the whole set: the reading a caller had before it looked at the predicate. Nothing
    /// here throws, the way `condition` says a sentence rather than failing on a condition it cannot
    /// parse. The browser's `thresholdOf` is the same two numbers.
    static func threshold(_ predicate: WatchPredicate, targets: [WatchTarget]) -> (needed: Int, of: Int) {
        let kind: WatchTargetKind?
        switch predicate {
        case .all(let leaf), .any(let leaf), .atLeast(_, let leaf): kind = leaf.targetKind
        case .allOf, .anyOf, .unknown: kind = nil
        }
        let of = kind.map { k in targets.filter { $0.targetKind == k }.count } ?? targets.count
        if case .any = predicate, of > 0 { return (needed: 1, of: of) }
        if case .atLeast(let count, _) = predicate { return (needed: min(count, of), of: of) }
        return (needed: of, of: of)
    }

    static func metWord(_ predicate: WatchPredicate, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var leaves = Set(predicate.leaves)
        // "All of these finish, or any one fails" is the canonical agent condition (contract vector
        // `all-terminal-or-any-failed`, what `task_await` sends by default) and names two leaves for
        // one set of targets. A failed task has finished, so every target it counts as met has
        // finished — and absorbing the escape leaf keeps the commonest wait of all from reading as
        // the vaguest: "0 of 1 met" beside "0 of 1 finished" on the card under it.
        if leaves == [.taskTerminal, .taskFailed] { leaves = [.taskTerminal] }
        typealias P = OrbitL10n.Projects
        guard leaves.count == 1, let leaf = leaves.first else { return l10n.t(P.watchTargetMet) }
        switch leaf {
        // The two session leaves a live card reads differently on purpose (see `WatchWakeCard.reasonWord`).
        case .sessionLifecycleTerminal: return l10n.t(P.watchMetLifecycle)
        case .sessionNeedsAttention: return l10n.t(P.watchNeedAttention)
        case .unknown: return l10n.t(P.watchTargetMet)
        default: return leafCopy(leaf).map { l10n.t($0.met) } ?? l10n.t(P.watchTargetMet)
        }
    }

    /// The browser's `LEAF_COPY` keys for a leaf: `one` and `many` say what a target does, `met` what one that
    /// did is. Nil for a leaf this build can't read.
    static func leafCopy(_ leaf: WatchLeaf) -> (one: String, many: String, met: String)? {
        typealias P = OrbitL10n.Projects
        switch leaf {
        case .sessionTurnSettled:
            return (P.watchLeafSessionTurnSettledOne, P.watchLeafSessionTurnSettledMany, P.watchLeafSessionTurnSettledMet)
        case .sessionRunTerminal:
            return (P.watchLeafSessionRunTerminalOne, P.watchLeafSessionRunTerminalMany, P.watchLeafSessionRunTerminalMet)
        case .sessionLifecycleTerminal:
            return (P.watchLeafSessionLifecycleTerminalOne, P.watchLeafSessionLifecycleTerminalMany,
                    P.watchLeafSessionLifecycleTerminalMet)
        case .sessionNeedsAttention:
            return (P.watchLeafSessionNeedsAttentionOne, P.watchLeafSessionNeedsAttentionMany,
                    P.watchLeafSessionNeedsAttentionMet)
        case .taskTerminal: return (P.watchLeafTaskTerminalOne, P.watchLeafTaskTerminalMany, P.watchLeafTaskTerminalMet)
        case .taskDone: return (P.watchLeafTaskDoneOne, P.watchLeafTaskDoneMany, P.watchLeafTaskDoneMet)
        case .taskFailed: return (P.watchLeafTaskFailedOne, P.watchLeafTaskFailedMany, P.watchLeafTaskFailedMet)
        case .taskProgressAtLeast:
            return (P.watchLeafTaskProgressAtLeastOne, P.watchLeafTaskProgressAtLeastMany, P.watchLeafTaskProgressAtLeastMet)
        case .taskNoProgressFor:
            return (P.watchLeafTaskNoProgressForOne, P.watchLeafTaskNoProgressForMany, P.watchLeafTaskNoProgressForMet)
        case .sessionJobNoOutputFor:
            return (P.watchLeafSessionJobNoOutputForOne, P.watchLeafSessionJobNoOutputForMany,
                    P.watchLeafSessionJobNoOutputForMet)
        case .sessionQuiescent:
            return (P.watchLeafSessionQuiescentOne, P.watchLeafSessionQuiescentMany, P.watchLeafSessionQuiescentMet)
        case .landingHoldFree:
            return (P.watchLeafLandingHoldFreeOne, P.watchLeafLandingHoldFreeMany, P.watchLeafLandingHoldFreeMet)
        case .unknown: return nil
        }
    }

    /// The condition as a sentence: "All tasks finish, or any task fails", "At least 2 tasks are done".
    /// A watch over one target says "The task finishes" instead.
    public static func condition(_ predicate: WatchPredicate, targetCount: Int,
                                 l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let text = sentence(predicate, single: targetCount == 1, nested: false, l10n: l10n)
        return text.prefix(1).uppercased() + text.dropFirst()
    }

    private static func sentence(_ predicate: WatchPredicate, single: Bool, nested: Bool, l10n: OrbitL10n) -> String {
        switch predicate {
        case .all(let leaf):
            return clause("all", leaf, single: single, l10n: l10n)
        case .any(let leaf):
            return clause("any", leaf, single: single, l10n: l10n)
        case .atLeast(let count, let leaf):
            return clause("at least", leaf, single: single, count: count, l10n: l10n)
        case .allOf(let operands):
            let text = operands.map { sentence($0, single: single, nested: true, l10n: l10n) }
                .joined(separator: l10n.t(OrbitL10n.Projects.watchStripAnd))
            return nested ? "(\(text))" : text
        case .anyOf(let operands):
            let text = operands.map { sentence($0, single: single, nested: true, l10n: l10n) }
                .joined(separator: l10n.t(OrbitL10n.Projects.watchConditionOr))
            return nested ? "(\(text))" : text
        case .unknown:
            return l10n.t(unknownCondition)
        }
    }

    /// A condition this build has no words for (a leaf or a term newer than every grammar it reads).
    static let unknownCondition = OrbitL10n.Projects.watchConditionUnknown

    private static func clause(_ quantifier: String, _ leaf: WatchLeaf, single: Bool, count: Int = 0,
                               l10n: OrbitL10n) -> String {
        guard let kind = leaf.targetKind, kind != .unknown else { return l10n.t(unknownCondition) }
        typealias P = OrbitL10n.Projects
        // One target: ALL, ANY and a quorum say the same thing about it.
        if single {
            return l10n.say(P.watchConditionOne, ["noun": kindNoun(kind, count: 1, l10n: l10n),
                                                  "does": verb(leaf, singular: true, l10n: l10n)])
        }
        switch quantifier {
        case "all":
            return l10n.say(P.watchClauseAll, ["noun": kindNoun(kind, count: 2, l10n: l10n),
                                               "does": verb(leaf, singular: false, l10n: l10n)])
        case "any":
            return l10n.say(P.watchClauseAny, ["noun": kindNoun(kind, count: 1, l10n: l10n),
                                               "does": verb(leaf, singular: true, l10n: l10n)])
        default:
            return l10n.say(P.watchClauseAtLeast, ["count": "\(count)", "noun": kindNoun(kind, count: count, l10n: l10n),
                                                   "does": verb(leaf, singular: count == 1, l10n: l10n)])
        }
    }

    private static func verb(_ leaf: WatchLeaf, singular: Bool, l10n: OrbitL10n) -> String {
        typealias P = OrbitL10n.Projects
        switch leaf {
        // The session leaves of the first grammar, in this card's own words for them.
        case .sessionTurnSettled:
            return l10n.t(singular ? P.watchLeafSessionTurnSettledOne : P.watchVerbTurnSettledMany)
        case .sessionRunTerminal: return l10n.t(singular ? P.watchVerbRunTerminalOne : P.watchVerbRunTerminalMany)
        case .sessionLifecycleTerminal: return l10n.t(singular ? P.watchVerbLifecycleOne : P.watchVerbLifecycleMany)
        case .sessionNeedsAttention: return l10n.t(singular ? P.watchVerbAttentionOne : P.watchNeedAttention)
        // Every other leaf in the browser's words for it (`LEAF_COPY`).
        case .unknown: return l10n.t(unknownCondition)
        default:
            return stripVerb(leaf, many: !singular, l10n: l10n) ?? l10n.t(unknownCondition)
        }
    }

    /// What happens when the condition holds. `observerTitle` names the session a RESUME_SESSION
    /// watch resumes — "this session" from inside it.
    public static func action(for watch: Watch, observerTitle: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        typealias P = OrbitL10n.Projects
        switch watch.action {
        case .notifyUser:
            return l10n.t(P.watchActionNotify)
        case .resumeSession:
            guard let observerTitle, !observerTitle.isEmpty else { return l10n.t(P.watchActionResumeWaiting) }
            return l10n.say(P.watchActionResume, ["session": observerTitle])
        case .unknown:
            return l10n.t(P.watchActionUnknown)
        }
    }

    /// "Last evaluated 4m ago", from the watch's own last look — never the last turn.
    public static func lastEvaluated(for watch: Watch, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let iso = watch.lastEvaluatedAt, let rel = RelativeTime.format(iso, now: now) else {
            return l10n.t(OrbitL10n.Projects.watchNotEvaluated)
        }
        return l10n.say(OrbitL10n.Projects.watchLastEvaluated, ["ago": l10n.agoWords(rel)])
    }

    /// The deadline under the card's own EXPIRES label — "in 23h", "now" — so the label isn't said
    /// twice. Web's `expiryLabel`. Nil once the deadline no longer means anything, and for an
    /// expired watch, which the strip never holds: only live watches wait there.
    public static func expiresIn(for watch: Watch, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard WatchStateMachine.isLive(watch.state), let expiresAt = RelativeTime.parse(watch.expiresAt)
        else { return nil }
        let left = expiresAt.timeIntervalSince(now)
        return left > 0 ? l10n.say(OrbitL10n.Projects.watchExpiryIn, ["span": l10n.spanWords(duration(left))])
                        : l10n.t(OrbitL10n.Projects.watchExpiryNow)
    }

    /// The evaluator's last look under the card's UPDATED label: "checked 20s ago", web's wording.
    /// `lastEvaluated` is the same fact as a standalone sentence, for the places with no label.
    public static func checked(for watch: Watch, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let iso = watch.lastEvaluatedAt, let relative = RelativeTime.format(iso, now: now) else {
            return l10n.t(OrbitL10n.Projects.watchNeverChecked)
        }
        return l10n.say(OrbitL10n.Projects.watchChecked, ["ago": l10n.agoWords(relative)])
    }

    /// "Expires in 23h" while the watch is live, "Expired 2h ago" once it did, nil otherwise.
    public static func deadline(for watch: Watch, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let expiresAt = RelativeTime.parse(watch.expiresAt) else { return nil }
        typealias P = OrbitL10n.Projects
        if WatchStateMachine.isLive(watch.state) {
            let left = expiresAt.timeIntervalSince(now)
            return left > 0 ? l10n.say(P.watchDeadlineIn, ["span": l10n.spanWords(duration(left))])
                            : l10n.t(P.watchDeadlineNow)
        }
        if watch.state == .expired, let rel = RelativeTime.format(watch.expiresAt, now: now) {
            return l10n.say(P.watchDeadlineExpired, ["ago": l10n.agoWords(rel)])
        }
        return nil
    }

    /// A span short enough for a card row: "45s", "12m", "3h 20m", "23h", "2d 4h", "12d". The
    /// browser's `formatSpan` (`src/web/src/lib/watches.ts`), value for value — it says the smaller
    /// unit too while the larger one is still small, because "3h" for both 3h20m and 3h59m is one
    /// word for two different waits. `WatchWakeCopyParityTests` holds the two ends to each other.
    static func duration(_ seconds: TimeInterval) -> String {
        let s = Int(max(0, seconds))
        if s < 60 { return "\(max(1, s))s" }
        if s < 3_600 { return "\(s / 60)m" }
        if s < 86_400 {
            let h = s / 3_600
            let m = (s % 3_600) / 60
            return h < 6 && m > 0 ? "\(h)h \(m)m" : "\(h)h"
        }
        let d = s / 86_400
        let h = (s % 86_400) / 3_600
        return d < 3 && h > 0 ? "\(d)d \(h)h" : "\(d)d"
    }

    /// The watch's latest delivery in words — what the Match (or the end) caused, and whether it got
    /// done. Nil until there is one.
    public static func deliveryStatus(for watch: Watch, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        deliveries(of: watch).last.flatMap { deliveryStatus($0, l10n: l10n) }
    }

    /// One delivery in words. A RESUME_SESSION delivery is done once its turn is queued (§6).
    public static func deliveryStatus(_ delivery: WatchDelivery, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        typealias P = OrbitL10n.Projects
        switch delivery.state {
        case .pending, .inFlight:
            return delivery.attempts > 0
                ? WatchAttention.deliveryRetrying(failedAttempts: delivery.attempts).text(l10n: l10n)
                : l10n.t(P.watchDelivering)
        case .delivered:
            return l10n.t(delivery.action == .notifyUser ? P.watchNotificationSent : P.watchResumeQueued)
        case .deadLetter:
            // Taken back on purpose before it ran, which is no failure (`WatchDeadLetter.quietCodes`).
            guard WatchDeadLetter.needsAttention(delivery) else { return l10n.t(P.watchWakeWithdrawn) }
            return WatchAttention.deliveryFailed(delivery.lastError).text(l10n: l10n)
        case .unknown:
            return nil
        }
    }

    /// The console strip's words, in the web's (`STRIP_*` in lib/watches.ts, held to these by
    /// `WatchStripCopyParityTests`; the sentences both ends build from them are proved against
    /// `src/shared/src/watch-strip.fixture.json`). "Watching" alone is the line's fixed label — what
    /// is watched is named beside it, where the header's word counts it.
    public static let stripLabel = OrbitL10n.Sessions.transcriptTasksWatching

    /// The opened strip's way to the one target its line names.
    public static let stripOpenTask = OrbitL10n.Sessions.pickerOpenTask
    public static let stripOpenSession = OrbitL10n.Projects.watchStripOpenSession
    /// …and to a lone landing's project's coordinator, where the landing is followed.
    public static let stripOpenCoordinator = OrbitL10n.Projects.watchStripOpenCoordinator

    /// A landing target's word key, by how its landing settled, `OPEN` while it has not (web
    /// `LANDING_TARGET_WORDS`, held to `watch-strip.fixture.json`'s `landingWords`).
    public static let landingWords: [String: String] = [
        "OPEN": OrbitL10n.Projects.landingStateLanding,
        "LANDED": OrbitL10n.Projects.settleFactLanded,
        "ALREADY_LANDED": OrbitL10n.Projects.watchLandingAlreadyLanded,
        "MERGED": OrbitL10n.Projects.watchLandingMerged,
        "NOTHING_TO_LAND": OrbitL10n.Projects.watchLandingNothing,
        "HANDLED": OrbitL10n.Projects.watchLandingHandled,
        "DECLINED": OrbitL10n.Projects.landingReviewDeclined,
        "CANCELLED": OrbitL10n.Projects.watchLandingCancelled,
        "DELETED": OrbitL10n.Sessions.pickerDeleted,
    ]

    /// A landing target's word: its outcome's, or Landing while open; an outcome this build doesn't know, by
    /// its name. The browser's `landingTargetWord`.
    public static func landingWord(_ settledAs: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let key = landingWords[settledAs ?? "OPEN"] else { return settledAs ?? "" }
        return l10n.t(key)
    }
    /// The landing outcomes drawn green; every other one, and an open landing, is neutral.
    public static let landingSuccess: Set<String> = ["LANDED", "ALREADY_LANDED", "MERGED"]

    /// The sentence an opened strip says, by whether the watch is paused, in its three shapes: no deadline, a
    /// deadline still ahead, one already reached (web `STRIP_RESUMES` / `STRIP_PAUSED`).
    static let stripResumes = (open: OrbitL10n.Projects.watchStripResumes, by: OrbitL10n.Projects.watchStripResumesBy,
                               now: OrbitL10n.Projects.watchStripResumesNow)
    static let stripPaused = (open: OrbitL10n.Projects.watchStripPaused, by: OrbitL10n.Projects.watchStripPausedBy,
                              now: OrbitL10n.Projects.watchStripPausedNow)
    static let stripUnread = OrbitL10n.Projects.watchStripUnread
    static let stripNotChecked = OrbitL10n.Projects.watchStripNotChecked

    /// What an opened strip says about one watch, in one sentence: what it waits for, that this
    /// session resumes when it holds, and the deadline that resumes it anyway — "Resumes this session
    /// when it finishes, or in 13d at the latest." The condition is said of the watch's live targets,
    /// "it" for one and "all of them" / "any of them" for several; a condition this build can't read
    /// says only that it has one. The browser's `stripSentence`.
    public static func stripSentence(for watch: Watch, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let live = watch.targets.filter { $0.state != .gone }
        let clause = live.count <= 1
            ? oneTargetVerbs(watch.predicate, l10n: l10n).map { l10n.say(OrbitL10n.Projects.watchStripIt, ["does": $0]) }
            : manyTargetsClause(watch.predicate, l10n: l10n)
        let condition = clause ?? l10n.t(stripUnread)
        let says = watch.state == .paused ? stripPaused : stripResumes
        guard let expiresAt = RelativeTime.parse(watch.expiresAt) else {
            return l10n.say(says.open, ["condition": condition])
        }
        let left = expiresAt.timeIntervalSince(now)
        return left > 0
            ? l10n.say(says.by, ["condition": condition, "span": l10n.spanWords(duration(left))])
            : l10n.say(says.now, ["condition": condition])
    }

    /// The line an opened strip adds under a watch nobody is checking — "Not checked for 12m — the
    /// resume may be late." — the one fact on it worth colouring (`WatchFreshness.stale`). The
    /// browser's `stripStaleLine`.
    public static func stripStaleLine(for watch: Watch, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard WatchFreshness.of(watch, now: now) == .stale else { return nil }
        let looked = watch.lastEvaluatedAt.flatMap(RelativeTime.parse)
            ?? RelativeTime.parse(watch.createdAt) ?? now
        return l10n.say(stripNotChecked, ["span": l10n.spanWords(duration(now.timeIntervalSince(looked)))])
    }

    /// A leaf in the browser's words for it (`LEAF_COPY`'s `one` and `many`), which the strip's
    /// sentence borrows so both ends say one sentence. Nil for a leaf this build can't read.
    static func stripVerb(_ leaf: WatchLeaf, many: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        leafCopy(leaf).map { l10n.t(many ? $0.many : $0.one) }
    }

    /// What a condition says of one target, each fact once: "finishes", "finishes its turn or asks
    /// for an approval". "It finishes, or it fails" is one fact about one task — failing is one way
    /// of finishing — so an ANY_OF naming both says the one.
    private static func oneTargetVerbs(_ predicate: WatchPredicate, l10n: OrbitL10n) -> String? {
        switch predicate {
        case .all(let leaf), .any(let leaf), .atLeast(_, let leaf):
            return stripVerb(leaf, many: false, l10n: l10n)
        case .allOf(let operands), .anyOf(let operands):
            let parts = operands.map { oneTargetVerbs($0, l10n: l10n) }
            guard !parts.isEmpty, !parts.contains(where: { $0 == nil }) else { return nil }
            var verbs: [String] = []
            for part in parts.compactMap({ $0 }) where !verbs.contains(part) { verbs.append(part) }
            guard case .anyOf = predicate else { return verbs.joined(separator: l10n.t(OrbitL10n.Projects.watchStripAnd)) }
            if let finishes = stripVerb(.taskTerminal, many: false, l10n: l10n), verbs.contains(finishes) {
                verbs.removeAll { $0 == stripVerb(.taskFailed, many: false, l10n: l10n) }
            }
            return verbs.joined(separator: l10n.t(OrbitL10n.Projects.watchStripOr))
        case .unknown:
            return nil
        }
    }

    /// What a condition says of several targets: "all of them finish or any of them fails".
    private static func manyTargetsClause(_ predicate: WatchPredicate, l10n: OrbitL10n) -> String? {
        typealias P = OrbitL10n.Projects
        switch predicate {
        case .all(let leaf):
            return stripVerb(leaf, many: true, l10n: l10n).map { l10n.say(P.watchStripAllOfThem, ["does": $0]) }
        case .any(let leaf):
            return stripVerb(leaf, many: false, l10n: l10n).map { l10n.say(P.watchStripAnyOfThem, ["does": $0]) }
        case .atLeast(let count, let leaf):
            return stripVerb(leaf, many: true, l10n: l10n).map {
                l10n.say(P.watchStripSomeOfThem, ["count": "\(count)", "does": $0])
            }
        case .allOf(let operands), .anyOf(let operands):
            let parts = operands.map { manyTargetsClause($0, l10n: l10n) }
            guard !parts.isEmpty, !parts.contains(where: { $0 == nil }) else { return nil }
            if case .anyOf = predicate { return parts.compactMap { $0 }.joined(separator: l10n.t(P.watchStripOr)) }
            return parts.compactMap { $0 }.joined(separator: l10n.t(P.watchStripAnd))
        case .unknown:
            return nil
        }
    }

    /// A task target's pill, where it itself stands in the task list's words: a run going or queued
    /// outranks the lifecycle, and the lifecycle words are the ones the browser draws — the rule the
    /// Orbit link card draws a task by. Nil for a session (`stripGlyph`) and for a target the watch
    /// carries no standing for.
    public static func stripPill(_ target: WatchTarget, l10n: OrbitL10n = OrbitL10n(.en)) -> TaskPill? {
        guard target.targetKind == .task, let standing = target.targetStatus else { return nil }
        return TaskListLogic.overlayPill(running: standing.running, queued: standing.queued, l10n: l10n)
            ?? ReferencedTaskNote.pill(status: standing.status, l10n: l10n)
    }

    /// A session target's standing — a landing says how its landing stands, as its run state reads
    /// AWAITING_INPUT for as long as it is open (board docs/mocks/watch-target-landing-word, option A).
    /// Any other session is worded as its own row words it (board docs/mocks/session-display-three-states):
    /// its first mark (Needs you, Failed, Retrying, On hold…); a released one by how its run ended; a parked
    /// one a wake will resume as Will resume, never "Waiting for your reply"; else its state, Queued,
    /// Running or Idle. From an older server, which sends no facts, the glyph its header draws for its run
    /// state. The browser's `WatchTargetPill`.
    public static func stripGlyph(_ target: WatchTarget, l10n: OrbitL10n = OrbitL10n(.en)) -> SessionStatusGlyph? {
        guard target.targetKind == .session else { return nil }
        if let landing = target.targetLanding {
            guard let settled = landing.settledAs else {
                return .init(shape: .symbol("clock"), tone: .neutral, label: landingWord(nil, l10n: l10n))
            }
            let word = landingWord(settled, l10n: l10n)
            return landingSuccess.contains(settled)
                ? .init(shape: .symbol("checkmark.circle.fill"), tone: .success, label: word)
                : .init(shape: .symbol("checkmark.circle"), tone: .neutral, label: word)
        }
        guard let standing = target.targetStatus else { return nil }
        let facts = standing.displayFacts
        if let display = SessionDisplay.state(facts) {
            if let mark = SessionDisplay.marks(facts)?.first {
                return .init(shape: .symbol(mark.symbol), tone: mark.tone, label: mark.localizedWord(l10n))
            }
            if facts.released != true {
                if display == .idle, facts.waitingOn == .wake {
                    let icon = SessionRowIcon.willResume
                    return .init(shape: .symbol(icon.symbol), tone: icon.tone, label: icon.localizedTip(l10n))
                }
                return display.localizedGlyph(l10n)
            }
        }
        let state = SessionRunState(rawValue: standing.status) ?? .unknown
        let glyph = SessionStatusGlyph.make(runState: state)
        let word: String
        switch state {
        case .awaitingInput: word = l10n.t(OrbitL10n.Sessions.lineWaitingForReply)
        case .unknown: word = l10n.t(OrbitL10n.Sessions.displayEnded)
        default: word = ShareMarkdown.runLabel(state, l10n: l10n)
        }
        return .init(shape: glyph.shape, tone: glyph.tone, label: word, pulse: glyph.pulse)
    }

    /// The targets an opened strip lists for one watch: the live ones, each once and a task's run
    /// session as that task (`WatchTarget.waitedOn`), what the condition has already met first — a
    /// stable split, so the watch's own order holds within each group. The browser's `StripWatch`.
    public static func stripTargets(of watch: Watch) -> [WatchTarget] {
        var seen = Set<String>()
        let live = watch.targets.filter { $0.state != .gone }.map(\.waitedOn).filter { seen.insert($0.waitedKey).inserted }
        return live.filter { $0.state == .satisfied } + live.filter { $0.state != .satisfied }
    }

    /// The four numbers the folded line writes about several targets, in Tasks created here's
    /// sentence (`SessionCreatedTasksCopy.countParts`), each counted from where the target itself
    /// stands: a task is done when its status is DONE, a session when its turn is over — neither
    /// running, queued nor failed. A target nobody could read is only counted. The browser's
    /// `stripCounts`.
    public static func stripCounts(_ targets: [WatchTarget]) -> (running: Int, failed: Int, done: Int, total: Int) {
        var running = 0
        var failed = 0
        var done = 0
        for target in targets {
            guard let standing = target.targetStatus else { continue }
            if standing.running { running += 1 }
            if standing.status == "FAILED" {
                failed += 1
            } else if target.targetKind == .task ? standing.status == "DONE" : !standing.running && !standing.queued {
                done += 1
            }
        }
        return (running, failed, done, targets.count)
    }

    public static func moreTargets(_ hidden: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Common.moreCount, ["count": .text("\(hidden)")])
    }

    /// A target by the name this client holds for it, and by kind and short id when it holds none.
    /// A card that can't name what it waits on leaves several watches looking identical, which is
    /// what sent the account owner into the detail sheet to tell them apart.
    public static func targetTitle(kind: WatchTargetKind, id: String, name: String?,
                                   l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if let name, !name.isEmpty { return name }
        switch kind {
        case .session: return "\(l10n.t(OrbitL10n.Sessions.listSession)) \(id.prefix(8))"
        case .task: return "\(l10n.t(OrbitL10n.Sessions.ownerRequestTask)) \(id.prefix(8))"
        case .landingHold: return kindNoun(kind, count: 1, l10n: l10n)
        case .unknown: return id
        }
    }

    /// A follow that didn't go through, as one sentence.
    public static func followFailed(_ error: Error, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        // A 404 is this surface's own reading of a refusal — a watch that is gone is gone, whatever
        // the body says. Everything else is the shared prose.
        let reason: String
        if case APIError.http(status: 404, body: _) = error {
            reason = l10n.t(OrbitL10n.Projects.watchGoneReason)
        } else {
            reason = APIClient.failureReason(error)
        }
        return l10n.t(OrbitL10n.Projects.watchFollowFailed, ["reason": .text(reason)])
    }
}

/// A session as an observer: the live watches that resume it when they match. What its header,
/// list row and console card read in place of "Background process running".
public struct WatchSessionSummary: Equatable, Sendable {
    /// Live RESUME_SESSION watches whose observer is the session. Never empty.
    public let watches: [Watch]

    /// Nil when nothing live will resume the session.
    public init?(sessionID: String, watches all: [Watch]) {
        let observing = WatchIndex.observing(sessionID: sessionID, in: all)
        guard !observing.isEmpty else { return nil }
        watches = observing
    }

    /// From `WatchIndex.summariesByObserver`, which has already grouped a non-empty set.
    init(observing: [Watch]) {
        watches = observing
    }

    private var active: [Watch] { watches.filter { $0.state == .active } }

    /// "Watching 7 targets" — the targets still in the set, each counted once across the ACTIVE
    /// watches and a task's run session as that task (`WatchTarget.waitedOn`), as the server's own
    /// tally counts them (`LinkPreviewSession.watching`) — or "Watch paused" when every one of them
    /// is paused.
    public var word: String { word(l10n: OrbitL10n(.en)) }

    public func word(l10n: OrbitL10n) -> String {
        guard !active.isEmpty else {
            return l10n.t(OrbitL10n.Projects.watchHeaderPaused, ["count": .number(watches.count)])
        }
        var seen = Set<String>()
        for target in active.flatMap(\.targets) where target.state != .gone {
            seen.insert(target.waitedKey)
        }
        return WatchProjection.watchingLabel(targets: seen.count, l10n: l10n)
    }

    /// One watch's progress, or how many watches there are when there are several.
    public var progress: String { progress(l10n: OrbitL10n(.en)) }

    public func progress(l10n: OrbitL10n) -> String {
        watches.count == 1 ? WatchProjection.progress(for: watches[0], l10n: l10n)
            : l10n.t(OrbitL10n.Projects.watchCount, ["count": .number(watches.count)])
    }

    /// The strip line's middle: the one target left that still exists, named however many watches
    /// wait on it — a task its run session stands for (`WatchTarget.waitedOn`) — nil when the line
    /// counts instead. The web's `SessionWatchStrip` reads the same two shapes, so the parity test
    /// holds them together.
    public var lineTarget: WatchTarget? {
        lineTargets.count == 1 ? lineTargets[0].waitedOn : nil
    }

    /// The distinct targets still in the set, each counted once across every watch — the line's
    /// count branch, so two watches over the same task never read "2 targets".
    public var lineTargetCount: Int { lineTargets.count }

    /// The strip line's middle when it names no lone target: what the wait is for. One watch over a
    /// set states the threshold its own condition asks for — "all 4 tasks", "any 1 of 4 tasks" —
    /// and several watches, no one condition between them, count the targets they cover. The web's
    /// `SessionWatchStrip` reads the same two shapes, so the parity test holds them together.
    public var lineTargetWord: String { lineTargetWord(l10n: OrbitL10n(.en)) }

    public func lineTargetWord(l10n: OrbitL10n) -> String {
        guard watches.count == 1 else {
            return l10n.say(OrbitL10n.Projects.watchTargetCount,
                            ["count": "\(lineTargetCount)",
                             "noun": WatchProjection.targetNoun(watches, count: lineTargetCount, l10n: l10n)])
        }
        return WatchProjection.thresholdLabel(watches[0].predicate, targets: lineTargets, watches: watches, l10n: l10n)
    }

    /// Each live target once — a task and its run session once (`WatchTarget.waitedOn`) — the way
    /// its watch names it, which is what a condition's own count reads.
    private var lineTargets: [WatchTarget] {
        var seen = Set<String>()
        var targets: [WatchTarget] = []
        for target in watches.flatMap(\.targets) where target.state != .gone {
            if seen.insert(target.waitedKey).inserted { targets.append(target) }
        }
        return targets
    }

    /// The line's sentence when it names no one target: Tasks created here's (`2 running · 1 failed ·
    /// 4/8 done`), over the distinct live targets, each counted from where it itself stands — a run
    /// session where its task does (`WatchProjection.stripCounts`). The deadline is not on the line —
    /// almost every wait ends long before it — but in each watch's sentence, opened.
    public var lineParts: [SessionCreatedTasksCopy.CountPart] { lineParts(l10n: OrbitL10n(.en)) }

    public func lineParts(l10n: OrbitL10n) -> [SessionCreatedTasksCopy.CountPart] {
        let counts = WatchProjection.stripCounts(lineTargets.map(\.waitedOn))
        return SessionCreatedTasksCopy.countParts(running: counts.running, failed: counts.failed,
                                                  done: counts.done, total: counts.total, l10n: l10n)
    }

    /// A session list row's second line: the strip's one line in one string, so the list and the
    /// strip above the session's composer say one thing — the lone target by name ("Watching Fix the
    /// login redirect"), several by what the wait needs and where they stand ("Watching all 4 tasks ·
    /// 1 running · 3/4 done"). With every watch paused nothing is being watched, so it leads with
    /// `word` instead. The browser's `watchingSessions` says the same, and `WatchStripCopyParityTests`
    /// holds both to `watch-strip.fixture.json`'s `rows`.
    public var rowLine: String { rowLine(l10n: OrbitL10n(.en)) }

    public func rowLine(l10n: OrbitL10n) -> String {
        let what: String
        if let target = lineTarget {
            what = WatchProjection.targetTitle(kind: target.targetKind, id: target.targetResourceId,
                                               name: target.targetTitle, l10n: l10n)
        } else {
            what = ([lineTargetWord(l10n: l10n)] + lineParts(l10n: l10n).map(\.text))
                .joined(separator: SessionCreatedTasksCopy.separator)
        }
        return active.isEmpty
            ? word(l10n: l10n) + SessionCreatedTasksCopy.separator + what
            : l10n.say(OrbitL10n.Projects.watchRowWatching, ["what": what])
    }

    /// The oldest last look among the ACTIVE watches — the least fresh reading is the one to show.
    /// Nil while they're all paused.
    public func lastEvaluated(now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard !active.isEmpty else { return nil }
        let oldest = active.min { lookedAt($0) < lookedAt($1) }!
        return WatchProjection.lastEvaluated(for: oldest, now: now, l10n: l10n)
    }

    private func lookedAt(_ watch: Watch) -> Date {
        watch.lastEvaluatedAt.flatMap(RelativeTime.parse) ?? .distantPast
    }
}

extension WatchTarget {
    /// The target as the cards above the composer and the session's watching words count it: a
    /// session that runs a task (`targetTask`) is a target on that task — its id, its title, where it
    /// stands — so a task and its run session are one target, drawn on the task's row. Any other
    /// target is itself, and so is every target from a server older than the field. The Following
    /// page, a watch's detail and its condition say the watch as it was made, and read targets as they
    /// are. The browser's `waitedOn`.
    public var waitedOn: WatchTarget {
        guard let task = targetTask else { return self }
        return WatchTarget(targetKind: .task, targetResourceId: task.id, state: state, targetEpoch: targetEpoch,
                           lastEvaluatedAt: lastEvaluatedAt, targetTitle: task.title, targetStatus: task.status)
    }

    /// One key per target as it is waited on (`waitedOn`), whichever way its id is spelled.
    var waitedKey: String {
        let waited = waitedOn
        return "\(waited.targetKind.rawValue):\(PublicID.storageKey(waited.targetResourceId))"
    }
}

/// Finding watches in a fetched list.
public enum WatchIndex {
    /// The live RESUME_SESSION watches that will resume this session.
    public static func observing(sessionID: String, in watches: [Watch]) -> [Watch] {
        let key = PublicID.storageKey(sessionID)
        return watches.filter { resumes($0) && $0.observerSessionId.map(PublicID.storageKey) == key }
    }

    /// Every observed session's summary, keyed by `PublicID.storageKey` of its id. Built once per
    /// fetched list, so each list row and header finds its own with one lookup instead of a scan.
    public static func summariesByObserver(_ watches: [Watch]) -> [String: WatchSessionSummary] {
        var observing: [String: [Watch]] = [:]
        for watch in watches where resumes(watch) {
            guard let observer = watch.observerSessionId else { continue }
            observing[PublicID.storageKey(observer), default: []].append(watch)
        }
        return observing.mapValues { WatchSessionSummary(observing: $0) }
    }

    /// Still live, and resumes its observer when it matches.
    private static func resumes(_ watch: Watch) -> Bool {
        WatchStateMachine.isLive(watch.state) && watch.action == .resumeSession
    }

    /// A watch by either spelling of its id: a push names its UUID, the API its public id.
    public static func find(_ id: String, in watches: [Watch]) -> Watch? {
        let key = PublicID.storageKey(id)
        return watches.first { PublicID.storageKey($0.id) == key }
    }

    /// Several fetched lists as one: each watch once (the first copy wins), newest first. The live
    /// states are fetched on their own so a long history can't push a live watch out of the
    /// server's newest 100.
    public static func merge(_ lists: [[Watch]]) -> [Watch] {
        var seen = Set<String>()
        var merged: [Watch] = []
        for watch in lists.joined() where seen.insert(PublicID.storageKey(watch.id)).inserted {
            merged.append(watch)
        }
        return merged.sorted { createdAt($0) > createdAt($1) }
    }

    /// `watches` with `updated` in place of its older copy, or added at the front if it wasn't
    /// there — what a control's answer does to the list on screen.
    public static func replacing(_ updated: Watch, in watches: [Watch]) -> [Watch] {
        let key = PublicID.storageKey(updated.id)
        guard let index = watches.firstIndex(where: { PublicID.storageKey($0.id) == key }) else {
            return [updated] + watches
        }
        var result = watches
        result[index] = updated
        return result
    }

    private static func createdAt(_ watch: Watch) -> Date {
        RelativeTime.parse(watch.createdAt) ?? .distantPast
    }
}

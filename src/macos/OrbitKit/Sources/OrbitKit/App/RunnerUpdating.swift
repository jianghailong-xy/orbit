import Foundation

/// The server's account of a runner draining for a self-update, beside `queuedReason`
/// `runner_updating` (docs/runner-update-drain-design.md): the release it installs next, when the
/// wait began, and the reader's own turns the drain waits for, oldest first. Web: `QueuedRunnerUpdate`.
public struct QueuedRunnerUpdate: Codable, Equatable, Sendable {
    public struct Turn: Codable, Equatable, Sendable {
        public let id: String
        public let title: String?
        public init(id: String, title: String?) {
            self.id = id
            self.title = title
        }
    }

    /// The runner is stopping, not updating: its process finishes its turns before it exits on a stop
    /// signal (docs/mocks/runner-stopping). False from a server that predates the field.
    public let stopping: Bool
    /// The release it installs next; nil from a runner that does not report it.
    public let targetVersion: String?
    /// When the wait began: the drain's start, or this session's own wait where the runner names none.
    public let since: String?
    public let turns: [Turn]

    public init(targetVersion: String?, since: String?, turns: [Turn], stopping: Bool = false) {
        self.stopping = stopping
        self.targetVersion = targetVersion
        self.since = since
        self.turns = turns
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        stopping = (try? c.decodeIfPresent(Bool.self, forKey: .stopping)) ?? false
        targetVersion = try? c.decodeIfPresent(String.self, forKey: .targetVersion)
        since = try? c.decodeIfPresent(String.self, forKey: .since)
        turns = (try? c.decodeIfPresent([Turn].self, forKey: .turns)) ?? []
    }
}

/// A session queued on a runner that is draining for its self-update — the native port of the
/// `runner_updating` half of web `runnerSlots.ts` backed by shared `OrbitL10n.Settings.runnerUpdating*`
/// catalog keys across Web, macOS/iOS, and Android (`RunnerUpdatingCopyParityTests`).
public enum RunnerUpdating {
    private static let en = OrbitL10n(.en)

    public static let reason = "runner_updating"
    /// The list chip, the header word and the queued page's title. Web `RUNNER_UPDATING_TITLE`.
    public static func updatingTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdatingTitle) }
    public static var RUNNER_UPDATING_TITLE: String { updatingTitle(en) }
    /// The foot-row tag under a message the drain holds: `Queued · ` then this. Web `RUNNER_UPDATING_TAG`.
    public static func updatingTag(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdatingTag) }
    public static var RUNNER_UPDATING_TAG: String { updatingTag(en) }
    /// The title for a runner that is stopping rather than updating. Web `RUNNER_STOPPING_TITLE`.
    public static func stoppingTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerStoppingTitle) }
    public static var RUNNER_STOPPING_TITLE: String { stoppingTitle(en) }
    /// RUNNER_UPDATING_TAG's words for a runner that is stopping. Web `RUNNER_STOPPING_TAG`.
    public static func stoppingTag(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerStoppingTag) }
    public static var RUNNER_STOPPING_TAG: String { stoppingTag(en) }
    /// The word before the tag, the queued message's own.
    public static func queued(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.runnerUpdatingQueued) }
    public static var queuedWord: String { queued(en) }

    /// A run of the explanation: words, or a turn the reader can open.
    public enum Part: Equatable, Sendable {
        case text(String)
        case turn(id: String, title: String)
    }

    /// Whether this session is held by its runner's update: queued, and the server named that gate.
    public static func holds(_ s: Session) -> Bool {
        s.effectiveRunState == .queued && s.queuedReason == reason
    }

    /// Whether the runner holding this session is stopping rather than updating. Web `isRunnerStopping`.
    public static func stopping(_ s: Session) -> Bool {
        s.queuedReason == reason && s.queuedRunnerUpdate?.stopping == true
    }

    /// `Runner updating`, or `Runner stopping`. Web `runnerUpdatingTitle`.
    public static func title(_ s: Session, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        stopping(s) ? stoppingTitle(l10n) : updatingTitle(l10n)
    }

    /// The foot-row tag's words: `runner updating`, or `runner stopping`. Web `runnerUpdatingTag`.
    public static func tag(_ s: Session, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        stopping(s) ? stoppingTag(l10n) : updatingTag(l10n)
    }

    private static func turnTitle(_ title: String?, l10n: OrbitL10n) -> String {
        let t = title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return t.isEmpty ? l10n.t(OrbitL10n.Settings.runnerAccountInUseUntitled) : t
    }

    /// "2 turns finish" — the count is every turn in flight on the runner, the reader's or not.
    private static func turnsFinish(_ count: Int, l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Settings.runnerUpdatingTurnsFinish, ["count": .number(count)])
    }

    private static func turnCount(_ s: Session) -> Int {
        s.queuedActive ?? s.queuedRunnerUpdate?.turns.count ?? 0
    }

    private static func who(_ machine: String?, l10n: OrbitL10n) -> String {
        let m = machine?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return m.isEmpty ? l10n.t(OrbitL10n.Settings.runnerUpdatingTheRunner) : m
    }

    /// The turns, named, joined as a sentence lists them: "A", "A and B", "A, B and C", with
    /// "N more" for the turns that are not the reader's to name.
    private static func namedTurns(_ s: Session, l10n: OrbitL10n) -> [Part] {
        let named = s.queuedRunnerUpdate?.turns ?? []
        let count = s.queuedActive ?? named.count
        var items: [Part] = named.map { .turn(id: $0.id, title: turnTitle($0.title, l10n: l10n)) }
        if count > named.count {
            items.append(.text(l10n.t(OrbitL10n.Settings.runnerUpdatingMoreTurns, ["count": .text("\(count - named.count)")])))
        }
        var parts: [Part] = []
        for (i, item) in items.enumerated() {
            if i > 0 {
                parts.append(.text(l10n.t(i == items.count - 1 ? OrbitL10n.Settings.poolListLastSeparator : OrbitL10n.Settings.poolListSeparator)))
            }
            parts.append(item)
        }
        return parts
    }

    /// The queued page's explanation. Web `runnerUpdatingDescription`.
    public static func description(_ s: Session, machine: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> [Part] {
        let name = who(machine, l10n: l10n)
        let isStopping = stopping(s)
        let lead: String
        if isStopping {
            lead = l10n.t(OrbitL10n.Settings.runnerUpdatingStoppingLead, ["who": .text(name)])
        } else if let version = s.queuedRunnerUpdate?.targetVersion {
            lead = l10n.t(OrbitL10n.Settings.runnerUpdatingToVersionLead, ["who": .text(name), "version": .text(version)])
        } else {
            lead = l10n.t(OrbitL10n.Settings.runnerUpdatingBareLead, ["who": .text(name)])
        }
        var parts: [Part] = [.text(lead)]
        let count = turnCount(s)
        if count > 0 {
            parts.append(.text(l10n.t(OrbitL10n.Settings.runnerUpdatingStartsNoNewWork, ["turns": .text(turnsFinish(count, l10n: l10n))])))
            parts.append(contentsOf: namedTurns(s, l10n: l10n))
            parts.append(.text(l10n.t(OrbitL10n.Settings.runnerUpdatingTurnsEnd)))
        }
        if isStopping {
            let named = machine?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let backWho = named.isEmpty ? l10n.t(OrbitL10n.Settings.runnerUpdatingIt) : named
            parts.append(.text(l10n.t(OrbitL10n.Settings.runnerUpdatingSessionStartsOnceBack, ["who": .text(backWho)])))
        } else {
            parts.append(.text(l10n.t(OrbitL10n.Settings.runnerUpdatingSessionStartsRightAfter)))
        }
        return parts
    }

    /// The parts as one plain line. Web `runnerUpdatingPlain`.
    public static func plain(_ parts: [Part]) -> String {
        parts.map { part -> String in
            switch part {
            case .text(let t): return t
            case .turn(_, let title): return title
            }
        }.joined()
    }

    /// What the foot-row tag opens. Web `runnerUpdatingMessageText`.
    public static func messageText(_ s: Session, machine: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let name = who(machine, l10n: l10n)
        let count = turnCount(s)
        if stopping(s) {
            if count > 0 {
                return l10n.t(OrbitL10n.Settings.runnerUpdatingMessageStopsAfterTurns, [
                    "who": .text(name),
                    "turns": .text(turnsFinish(count, l10n: l10n)),
                ])
            }
            return l10n.t(OrbitL10n.Settings.runnerUpdatingMessageStopsNow, ["who": .text(name)])
        }
        let version = s.queuedRunnerUpdate?.targetVersion
        if count > 0 {
            if let version {
                return l10n.t(OrbitL10n.Settings.runnerUpdatingMessageUpdatesToAfterTurns, [
                    "who": .text(name),
                    "turns": .text(turnsFinish(count, l10n: l10n)),
                    "version": .text(version),
                ])
            }
            return l10n.t(OrbitL10n.Settings.runnerUpdatingMessageUpdatesAfterTurns, [
                "who": .text(name),
                "turns": .text(turnsFinish(count, l10n: l10n)),
            ])
        }
        if let version {
            return l10n.t(OrbitL10n.Settings.runnerUpdatingMessageUpdatesToNow, [
                "who": .text(name),
                "version": .text(version),
            ])
        }
        return l10n.t(OrbitL10n.Settings.runnerUpdatingMessageUpdatesNow, ["who": .text(name)])
    }

    /// A turn on the queued tail the update holds.
    public static func holdsQueued(_ bubble: UserBubble) -> Bool {
        !bubble.isUntaken && !bubble.steer && !bubble.undelivered && !SteerDelivery.settles(bubble.delivery)
    }

    /// Whether a waiting turn is one the update holds.
    public static func tailHolds(_ queued: [UserBubble]) -> Bool {
        queued.contains(where: holdsQueued)
    }

    /// The message whose foot row carries `Queued · runner updating` where the queued tail holds nothing.
    public static func footBubbleID(_ items: [TranscriptItem], accepted: [UserBubble] = []) -> String? {
        if let last = accepted.last { return last.id }
        for item in items.reversed() {
            if case .user(let bubble) = item, !bubble.isUntaken { return bubble.id }
        }
        return nil
    }

    /// `Waiting 38 min`, from the gate's clock; nil when the server sent none it can be read from.
    /// Web `runnerUpdatingWaited`.
    public static func waited(_ s: Session, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let since = s.queuedRunnerUpdate?.since, let at = RelativeTime.parse(since), at <= now
        else { return nil }
        let minutes = Int(now.timeIntervalSince(at) / 60)
        if minutes < 1 { return l10n.t(OrbitL10n.Settings.runnerUpdatingWaitingLessThanMinute) }
        if minutes < 60 { return l10n.t(OrbitL10n.Settings.runnerUpdatingWaitingMinutes, ["minutes": .text("\(minutes)")]) }
        let hours = minutes / 60
        let rest = minutes % 60
        if rest > 0 {
            return l10n.t(OrbitL10n.Settings.runnerUpdatingWaitingHoursMinutes, [
                "hours": .text("\(hours)"),
                "minutes": .text("\(rest)"),
            ])
        }
        return l10n.t(OrbitL10n.Settings.runnerUpdatingWaitingHours, ["hours": .text("\(hours)")])
    }
}

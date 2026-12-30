import Foundation

/// A turn running over its runner's limit, as `GET /sessions` says it (web `RunningOverLimit`).
public struct RunningOverLimit: Codable, Equatable, Sendable {
    public let active: Int
    public let limit: Int
    public let runnerName: String?

    public init(active: Int, limit: Int, runnerName: String? = nil) {
        self.active = active
        self.limit = limit
        self.runnerName = runnerName
    }
}

/// A session queued behind a full runner, run or batch (queuedReason `runner_at_capacity`,
/// `tree_at_capacity`, `batch_at_capacity`) — the native port of web `queuedCapacity.ts`
/// (docs/mocks/queued-card-runner-full, approved as recommended): the list's and header's word, the
/// foot-row tag `Queued · runner full` on each turn still waiting for its own turn (drawn where
/// `Queued · runner updating` is drawn), and the popover that counts how the slots are taken. A runner
/// counts a session against its maxConcurrent while it runs a turn OR while a background job of its
/// own still runs, so it can be full with fewer turns than slots: the server reports those slots apart
/// as `queuedHeldByJobs`. Every sentence is the web's, by the same catalog keys, and
/// `QueuedCapacityCopyParityTests` reads `queuedCapacity.ts` back to keep it so.
public enum QueuedCapacity {
    public static let reasons: Set<String> = ["runner_at_capacity", "tree_at_capacity", "batch_at_capacity"]
    /// Web `CAPACITY_HELD_LINE`: the session list's line for any of the three (board
    /// session-row-runner-full, the owner's pick C). The row's own time already counts the wait, so
    /// the line adds no clock; which gate is full is the row's tooltip (`rowHint`) on the Mac.
    public static let CAPACITY_HELD_LINE = OrbitL10n(.en).t(OrbitL10n.Sessions.subagentWaitingForSlot)

    /// The popover's button that starts the held turn over the limit (docs/mocks/queued-run-now ①), and
    /// the alert a refused press raises. Web `RUN_NOW`, `RUN_NOW_FAILED`.
    public static let RUN_NOW = OrbitL10n(.en).t(OrbitL10n.Sessions.transcriptCapacityRunNow)
    public static let RUN_NOW_FAILED = OrbitL10n(.en).t(OrbitL10n.Sessions.transcriptCapacityRunNowFailed)

    /// The line under Run now (web `runNowNote`): the server's refusal where it cannot press, else what
    /// pressing does. Nil — which draws no button either — where no full gate holds the session or the
    /// server does not offer Run now. For a run's or batch's gate the counts are the runner's own.
    public static func runNowNote(_ s: Session, machine: String?, runnerActive: Int? = nil, runnerLimit: Int? = nil,
                                  l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard holds(s) else { return nil }
        if let refusal = s.runNowRefusal, !refusal.isEmpty { return refusal }
        guard s.runNowAvailable == true else { return nil }
        let runnerFull = s.queuedReason == "runner_at_capacity"
        let active = runnerFull ? s.queuedActive ?? runnerActive : runnerActive
        let limit = runnerFull ? s.queuedLimit ?? runnerLimit : runnerLimit
        guard let active, let limit else { return l10n.t(OrbitL10n.Sessions.transcriptCapacityStartsNow) }
        let ordinal = OrbitL10n.Argument.text(ordinal(active + 1, l10n))
        let stays = OrbitL10n.Argument.text("\(limit)")
        let m = machine?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return m.isEmpty
            ? l10n.t(OrbitL10n.Sessions.transcriptCapacityStartsAs, ["ordinal": ordinal, "limit": stays])
            : l10n.t(OrbitL10n.Sessions.transcriptCapacityStartsAsOn, ["ordinal": ordinal, "machine": .text(m), "limit": stays])
    }

    /// `17th` in English; the bare number where a language writes the ordinal into its sentence.
    private static func ordinal(_ n: Int, _ l10n: OrbitL10n) -> String {
        let key: String
        switch (n % 10, n % 100) {
        case (1, let t) where t != 11: key = OrbitL10n.Sessions.transcriptOrdinalSt
        case (2, let t) where t != 12: key = OrbitL10n.Sessions.transcriptOrdinalNd
        case (3, let t) where t != 13: key = OrbitL10n.Sessions.transcriptOrdinalRd
        default: key = OrbitL10n.Sessions.transcriptOrdinalTh
        }
        return l10n.t(key, ["count": .text("\(n)")])
    }

    /// The amber tag beside `Running` under a turn started over its runner's limit (board ②). Web
    /// `runningOverLimitTag`.
    public static func overLimitTag(_ o: RunningOverLimit, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.transcriptCapacityOverLimit, ["active": .text("\(o.active)"), "limit": .text("\(o.limit)")])
    }

    /// What the tag explains when pressed. Web `runningOverLimitHint`.
    public static func overLimitHint(_ o: RunningOverLimit, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let runner = o.runnerName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return runner.isEmpty ? l10n.t(OrbitL10n.Sessions.transcriptCapacityStartedOver)
            : l10n.t(OrbitL10n.Sessions.transcriptCapacityStartedOverOn, ["runner": .text(runner)])
    }

    /// The message whose turn runs over the limit: the last one that opened a turn (a steer joins the
    /// running turn rather than opening one, and a message no runner has taken opened nothing). Web
    /// `lastUserEventSeq(events, true)`.
    public static func overLimitBubbleID(_ items: [TranscriptItem]) -> String? {
        for item in items.reversed() {
            if case .user(let bubble) = item, !bubble.steer, !bubble.pending, !bubble.queued { return bubble.id }
        }
        return nil
    }

    /// Whether a full runner holds this session — `runner_at_capacity` only. The waiting clock on a
    /// workspace or folder and the header chip count these (board queue-on-folder-and-workspace D1: a
    /// full run or batch belongs to its project). Web `heldByFullRunner`.
    public static func heldByFullRunner(_ s: Session) -> Bool {
        holds(s) && s.queuedReason == "runner_at_capacity"
    }

    /// The waiting clock's tooltip: `2 sessions waiting for a free slot · orbit-ws01 is full`. Web `waitingMarkHint`.
    public static func waitingMarkHint(_ count: Int, machine: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let sessions = l10n.t(OrbitL10n.Sessions.folderHeldByFullRunner, ["count": .number(count)])
        let who = machine?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return who.isEmpty ? sessions
            : "\(sessions) · \(l10n.t(OrbitL10n.Sessions.transcriptCapacityMachineFull, ["machine": .text(who)]))"
    }

    /// The list header's chip: `2 waiting`. Web `waitingChipText`.
    public static func waitingChipText(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.transcriptCapacityWaiting, ["count": .text("\(count)")])
    }

    /// What the list header's chip counts in one workspace: every row drawn with the waiting clock. Web `WaitingTally`.
    public struct WaitingTally: Equatable, Sendable {
        /// Queued turns, any reason.
        public var queued: Int
        /// Of `queued`, the ones a full runner holds.
        public var capacityHeld: Int
        /// Parked sessions whose sandboxes are all waiting for room; never also queued.
        public var sandboxQueued: Int

        public init(queued: Int = 0, capacityHeld: Int = 0, sandboxQueued: Int = 0) {
            self.queued = queued
            self.capacityHeld = capacityHeld
            self.sandboxQueued = sandboxQueued
        }

        /// The chip's count. Web `waitingTotal`.
        public var total: Int { queued + sandboxQueued }
    }

    /// The chip popover's title. Web `WAITING_CHIP_TITLE`.
    public static let WAITING_CHIP_TITLE = OrbitL10n(.en).t(OrbitL10n.Sessions.transcriptCapacityWaitingTitle)

    /// The chip popover's last line under a full runner's slot count. Web `WAITING_CHIP_SLOT_NOTE`.
    public static let WAITING_CHIP_SLOT_NOTE = OrbitL10n(.en).t(OrbitL10n.Sessions.transcriptCapacitySlotNote)

    /// The chip popover's lines, one a reason, in the words each row says. Web `waitingChipLines`.
    public static func waitingChipLines(_ t: WaitingTally, l10n: OrbitL10n = OrbitL10n(.en)) -> [String] {
        let slot = min(t.capacityHeld, t.queued)
        var lines: [String] = []
        func say(_ key: String, _ n: Int) {
            if n > 0 { lines.append(l10n.t(key, ["count": .text("\(n)")])) }
        }
        say(OrbitL10n.Sessions.transcriptCapacityWaitingSlots, slot)
        say(OrbitL10n.Sessions.displayCountQueued, t.queued - slot)
        say(OrbitL10n.Sessions.transcriptCapacityWaitingSandboxes, t.sandboxQueued)
        return lines
    }

    /// The chip's accessible name. Web `waitingChipHint`.
    public static func waitingChipHint(_ t: WaitingTally, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let lines = waitingChipLines(t, l10n: l10n).joined(separator: l10n.t(OrbitL10n.Sessions.transcriptListSeparator))
        return l10n.t(OrbitL10n.Sessions.transcriptCapacitySessionsWaiting, ["count": .number(t.total), "lines": .text(lines)])
    }

    /// Whether a full runner, run or batch holds this session: queued, and the server named that gate.
    public static func holds(_ s: Session) -> Bool {
        s.effectiveRunState == .queued && s.queuedReason.map(reasons.contains) == true
    }

    /// `Runner full`, `Run full` or `Batch full`. Web `capacityHeldTitle`.
    public static func title(_ s: Session, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch s.queuedReason {
        case "tree_at_capacity": return l10n.t(OrbitL10n.Sessions.transcriptCapacityRunFull)
        case "batch_at_capacity": return l10n.t(OrbitL10n.Sessions.transcriptCapacityBatchFull)
        default: return l10n.t(OrbitL10n.Sessions.transcriptCapacityRunnerFull)
        }
    }

    /// The foot-row tag's words: `runner full`, `run full` or `batch full`. Web `capacityHeldTag`.
    public static func tag(_ s: Session, l10n: OrbitL10n = OrbitL10n(.en)) -> String { tag(reason: s.queuedReason, l10n: l10n) }

    public static func tag(reason: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch reason {
        case "tree_at_capacity": return l10n.t(OrbitL10n.Sessions.transcriptCapacityRunFullTag)
        case "batch_at_capacity": return l10n.t(OrbitL10n.Sessions.transcriptCapacityBatchFullTag)
        default: return l10n.t(OrbitL10n.Sessions.transcriptCapacityRunnerFullTag)
        }
    }

    private static func counted(active: Int?, limit: Int?) -> String {
        guard let active, let limit else { return "" }
        return " (\(active)/\(limit))"
    }

    /// What the tag opens (board ③ and ⑤). Web `capacityHeldMessageText`.
    public static func messageText(_ s: Session, machine: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        messageText(reason: s.queuedReason, active: s.queuedActive, limit: s.queuedLimit,
                    heldByJobs: s.queuedHeldByJobs, machine: machine, l10n: l10n)
    }

    public static func messageText(reason: String?, active: Int?, limit: Int?, heldByJobs: Int?,
                                   machine: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        sentence(words(reason: reason, active: active, limit: limit, heldByJobs: heldByJobs, machine: machine, l10n),
                 then: OrbitL10n.Sessions.transcriptCapacityMessageSent, l10n)
    }

    private typealias Parts = (headline: String, split: String?, when: String)

    /// Why it waits, then `then`: what happens when a slot frees. Web `capacityHeldSentence`.
    private static func sentence(_ w: Parts, then: String, _ l10n: OrbitL10n) -> String {
        let then = OrbitL10n.Argument.text(l10n.t(then, ["when": .text(w.when)]))
        guard let split = w.split else {
            return l10n.t(OrbitL10n.Sessions.transcriptCapacitySentence, ["headline": .text(w.headline), "then": then])
        }
        return l10n.t(OrbitL10n.Sessions.transcriptCapacitySentenceSplit,
                      ["headline": .text(w.headline), "split": .text(split), "then": then])
    }

    /// The sentence's three parts, which the popover lays out apart. Web `capacityHeldWords`.
    private static func words(reason: String?, active: Int?, limit: Int?, heldByJobs: Int?,
                              machine: String?, _ l10n: OrbitL10n) -> Parts {
        if reason == "tree_at_capacity" || reason == "batch_at_capacity" {
            let counts = OrbitL10n.Argument.text(counted(active: active, limit: limit))
            let key = reason == "tree_at_capacity" ? OrbitL10n.Sessions.transcriptCapacityRunSlots
                : OrbitL10n.Sessions.transcriptCapacityBatchMax
            return (l10n.t(key, ["counts": counts]), nil, l10n.t(OrbitL10n.Sessions.transcriptCapacityWhenSessionFinishes))
        }
        let m = machine?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let who = OrbitL10n.Argument.text(m.isEmpty ? l10n.t(OrbitL10n.Sessions.transcriptCapacityTheRunner) : m)
        guard let active, let limit else {
            return (l10n.t(OrbitL10n.Sessions.transcriptCapacityAllSlots, ["who": who]), nil,
                    l10n.t(OrbitL10n.Sessions.transcriptCapacityWhenFrees))
        }
        let runningOf = l10n.t(OrbitL10n.Sessions.transcriptCapacityRunningOf,
                               ["who": who, "active": .text("\(active)"), "limit": .number(limit)])
        let held = heldByJobs ?? 0
        if held > 0 {
            // Over the limit after a Run now the slots are no longer all there is to count (docs/mocks/queued-run-now ③).
            let headline = active > limit ? runningOf
                : l10n.t(OrbitL10n.Sessions.transcriptCapacityAllSlotsOf, ["who": who, "limit": .text("\(limit)")])
            let split = l10n.t(OrbitL10n.Sessions.transcriptCapacitySplit,
                               ["turns": .number(max(0, active - held)), "held": .number(held)])
            return (headline, split, l10n.t(OrbitL10n.Sessions.transcriptCapacityWhenFrees))
        }
        return (runningOf, nil, l10n.t(OrbitL10n.Sessions.transcriptCapacityWhenFinishes))
    }

    /// The slots a full gate counts, as the popover's meter draws them. Web `SlotMeter`.
    public struct SlotMeter: Equatable {
        public let turns: Int
        public let jobs: Int
        public let limit: Int
    }

    /// The popover as the owner picked it (docs/mocks/runner-full-popover ④): the count, a slot meter
    /// with its legend, then when the message is sent. Web `capacityHeldPop`.
    public struct Pop: Equatable {
        public let headline: String
        public let meter: SlotMeter?
        public let legend: [String]
        public let when: String
    }

    public static func pop(_ s: Session, machine: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> Pop {
        pop(reason: s.queuedReason, active: s.queuedActive, limit: s.queuedLimit, heldByJobs: s.queuedHeldByJobs,
            queuedSubagents: s.queuedSubagents, machine: machine, l10n: l10n)
    }

    public static func pop(reason: String?, active: Int?, limit: Int?, heldByJobs: Int?,
                           queuedSubagents: Int? = nil, machine: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> Pop {
        var meter: SlotMeter?
        var held = 0
        if let active, let limit {
            if reason == "runner_at_capacity" { held = min(heldByJobs ?? 0, active) }
            if limit > 0 { meter = SlotMeter(turns: active - held, jobs: held, limit: limit) }
        }
        var legend: [String] = []
        if let meter, held > 0 {
            legend = [l10n.t(OrbitL10n.Sessions.transcriptCapacityRunningTurn, ["count": .text("\(meter.turns)")]),
                      l10n.t(OrbitL10n.Sessions.exchangeKindJob, ["count": .number(held)])]
        }
        if reason == "runner_at_capacity", let q = queuedSubagents, q > 0 {
            legend.append(l10n.t(OrbitL10n.Sessions.transcriptCapacityAgentsAhead, ["count": .number(q)]))
        }
        let w = words(reason: reason, active: active, limit: limit, heldByJobs: heldByJobs, machine: machine, l10n)
        return Pop(headline: w.headline, meter: meter, legend: legend,
                   when: l10n.t(OrbitL10n.Sessions.transcriptCapacitySent, ["when": .text(w.when)]))
    }

    /// The same sentence said of a scheduled run waiting for its first turn. Web `capacityHeldRunText`.
    public static func runText(_ gate: ScheduleRunQueueGate, machine: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        sentence(words(reason: gate.queuedReason, active: gate.queuedActive, limit: gate.queuedLimit,
                       heldByJobs: gate.queuedHeldByJobs, machine: machine, l10n),
                 then: OrbitL10n.Sessions.transcriptCapacityRunStarts, l10n)
    }

    /// The list row's tooltip: the popover's title, sentence and wait, one per line; nil for a row no
    /// full runner, run or batch holds. Web `capacityHeldHint`.
    public static func rowHint(_ s: Session, machine: String?, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard holds(s) else { return nil }
        return [title(s, l10n: l10n), messageText(s, machine: machine, l10n: l10n), waited(s, now: now, l10n: l10n)]
            .compactMap { $0 }.joined(separator: "\n")
    }

    /// `Waiting 15 min`, from when the session went PENDING; nil with no clock to read. Web
    /// `capacityHeldWaited`.
    public static func waited(_ s: Session, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        waited(since: s.lastTurnAt, now: now, l10n: l10n)
    }

    public static func waited(since: String?, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let since, let at = RelativeTime.parse(since), at <= now else { return nil }
        let minutes = Int(now.timeIntervalSince(at) / 60)
        if minutes < 1 { return l10n.t(OrbitL10n.Settings.runnerUpdatingWaitingLessThanMinute) }
        if minutes < 60 { return l10n.t(OrbitL10n.Settings.runnerUpdatingWaitingMinutes, ["minutes": .text("\(minutes)")]) }
        let hours = OrbitL10n.Argument.text("\(minutes / 60)")
        let rest = minutes % 60
        return rest > 0
            ? l10n.t(OrbitL10n.Settings.runnerUpdatingWaitingHoursMinutes, ["hours": hours, "minutes": .text("\(rest)")])
            : l10n.t(OrbitL10n.Settings.runnerUpdatingWaitingHours, ["hours": hours])
    }
}

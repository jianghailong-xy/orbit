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
/// as `queuedHeldByJobs`. Every sentence is the web's, and `QueuedCapacityCopyParityTests` reads
/// `queuedCapacity.ts` back to keep it so.
public enum QueuedCapacity {
    public static let reasons: Set<String> = ["runner_at_capacity", "tree_at_capacity", "batch_at_capacity"]
    /// Web `RUNNER_FULL_TITLE` and the rest: the list chip, the header word and the popover's title.
    public static let RUNNER_FULL_TITLE = "Runner full"
    public static let RUNNER_FULL_TAG = "runner full"
    public static let RUN_FULL_TITLE = "Run full"
    public static let RUN_FULL_TAG = "run full"
    public static let BATCH_FULL_TITLE = "Batch full"
    public static let BATCH_FULL_TAG = "batch full"
    /// Web `CAPACITY_HELD_LINE`: the session list's line for any of the three (board
    /// session-row-runner-full, the owner's pick C). The row's own time already counts the wait, so
    /// the line adds no clock; which gate is full is the row's tooltip (`rowHint`) on the Mac.
    public static let CAPACITY_HELD_LINE = "Waiting for a free slot"

    /// The popover's button that starts the held turn over the limit (docs/mocks/queued-run-now ①), and
    /// the alert a refused press raises. Web `RUN_NOW`, `RUN_NOW_FAILED`.
    public static let RUN_NOW = "Run now"
    public static let RUN_NOW_FAILED = "Couldn't run now"

    /// The line under Run now (web `runNowNote`): the server's refusal where it cannot press, else what
    /// pressing does. Nil — which draws no button either — where no full gate holds the session or the
    /// server does not offer Run now. For a run's or batch's gate the counts are the runner's own.
    public static func runNowNote(_ s: Session, machine: String?, runnerActive: Int? = nil, runnerLimit: Int? = nil) -> String? {
        guard holds(s) else { return nil }
        if let refusal = s.runNowRefusal, !refusal.isEmpty { return refusal }
        guard s.runNowAvailable == true else { return nil }
        let runnerFull = s.queuedReason == "runner_at_capacity"
        let active = runnerFull ? s.queuedActive ?? runnerActive : runnerActive
        let limit = runnerFull ? s.queuedLimit ?? runnerLimit : runnerLimit
        guard let active, let limit else { return "Starts this turn now. The limit stays the same." }
        let next = active + 1
        let suffix: String
        switch (next % 10, next % 100) {
        case (1, let t) where t != 11: suffix = "st"
        case (2, let t) where t != 12: suffix = "nd"
        case (3, let t) where t != 13: suffix = "rd"
        default: suffix = "th"
        }
        let m = machine?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let where_ = m.isEmpty ? "on this runner" : "on \(m)"
        return "Starts it as the \(next)\(suffix) session \(where_). This turn only; the limit stays \(limit)."
    }

    /// The word before the over-limit tag (web `RunningOverLimitFoot`).
    public static let RUNNING_WORD = "Running"

    /// The amber tag beside `Running` under a turn started over its runner's limit (board ②). Web
    /// `runningOverLimitTag`.
    public static func overLimitTag(_ o: RunningOverLimit) -> String { "over limit · \(o.active)/\(o.limit)" }

    /// What the tag explains when pressed. Web `runningOverLimitHint`.
    public static func overLimitHint(_ o: RunningOverLimit) -> String {
        let runner = o.runnerName?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return runner.isEmpty ? "Started over the runner's limit by you" : "Started over \(runner)'s limit by you"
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
    public static func waitingMarkHint(_ count: Int, machine: String?) -> String {
        let sessions = "\(count) \(count == 1 ? "session" : "sessions") waiting for a free slot"
        let who = machine?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return who.isEmpty ? sessions : "\(sessions) · \(who) is full"
    }

    /// The list header's chip: `2 waiting`. Web `waitingChipText`.
    public static func waitingChipText(_ count: Int) -> String { "\(count) waiting" }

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
    public static let WAITING_CHIP_TITLE = "Waiting"

    /// The chip popover's last line under a full runner's slot count. Web `WAITING_CHIP_SLOT_NOTE`.
    public static let WAITING_CHIP_SLOT_NOTE = "Each starts as soon as a slot frees up."

    /// The chip popover's lines, one a reason, in the words each row says. Web `waitingChipLines`.
    public static func waitingChipLines(_ t: WaitingTally) -> [String] {
        let slot = min(t.capacityHeld, t.queued)
        var lines: [String] = []
        if slot > 0 { lines.append("\(slot) waiting for a free slot") }
        if t.queued - slot > 0 { lines.append("\(t.queued - slot) queued") }
        if t.sandboxQueued > 0 { lines.append("\(t.sandboxQueued) sandbox waiting for room") }
        return lines
    }

    /// The chip's accessible name. Web `waitingChipHint`.
    public static func waitingChipHint(_ t: WaitingTally) -> String {
        "\(t.total) \(t.total == 1 ? "session" : "sessions") waiting: \(waitingChipLines(t).joined(separator: ", "))"
    }

    /// Whether a full runner, run or batch holds this session: queued, and the server named that gate.
    public static func holds(_ s: Session) -> Bool {
        s.effectiveRunState == .queued && s.queuedReason.map(reasons.contains) == true
    }

    /// `Runner full`, `Run full` or `Batch full`. Web `capacityHeldTitle`.
    public static func title(_ s: Session) -> String {
        switch s.queuedReason {
        case "tree_at_capacity": return RUN_FULL_TITLE
        case "batch_at_capacity": return BATCH_FULL_TITLE
        default: return RUNNER_FULL_TITLE
        }
    }

    /// The foot-row tag's words: `runner full`, `run full` or `batch full`. Web `capacityHeldTag`.
    public static func tag(_ s: Session) -> String { tag(reason: s.queuedReason) }

    public static func tag(reason: String?) -> String {
        switch reason {
        case "tree_at_capacity": return RUN_FULL_TAG
        case "batch_at_capacity": return BATCH_FULL_TAG
        default: return RUNNER_FULL_TAG
        }
    }

    private static func counted(active: Int?, limit: Int?) -> String {
        guard let active, let limit else { return "" }
        return " (\(active)/\(limit))"
    }

    /// What the tag opens (board ③ and ⑤). Web `capacityHeldMessageText`.
    public static func messageText(_ s: Session, machine: String?) -> String {
        messageText(reason: s.queuedReason, active: s.queuedActive, limit: s.queuedLimit,
                    heldByJobs: s.queuedHeldByJobs, machine: machine)
    }

    public static func messageText(reason: String?, active: Int?, limit: Int?, heldByJobs: Int?,
                                   machine: String?) -> String {
        let w = words(reason: reason, active: active, limit: limit, heldByJobs: heldByJobs, machine: machine)
        return "\(w.headline)\(w.split.map { ": \($0)" } ?? ""). This message is sent \(w.when)."
    }

    /// The sentence's three parts, which the popover lays out apart. Web `capacityHeldWords`.
    private static func words(reason: String?, active: Int?, limit: Int?, heldByJobs: Int?,
                              machine: String?) -> (headline: String, split: String?, when: String) {
        if reason == "tree_at_capacity" {
            return ("This run is already using all its slots\(counted(active: active, limit: limit))", nil, "as soon as one of its sessions finishes")
        }
        if reason == "batch_at_capacity" {
            return ("This batch is running its maximum\(counted(active: active, limit: limit))", nil, "as soon as one of its sessions finishes")
        }
        let m = machine?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let who = m.isEmpty ? "The runner" : m
        guard let active, let limit else {
            return ("\(who) is using all its slots", nil, "as soon as one frees up")
        }
        let held = heldByJobs ?? 0
        if held > 0 {
            let turns = max(0, active - held)
            let running = turns == 1 ? "1 session is running a turn" : "\(turns) sessions are running a turn"
            // Over the limit after a Run now the slots are no longer all there is to count (docs/mocks/queued-run-now ③).
            let headline = active > limit ? "\(who) is running \(active) of \(limit == 1 ? "1 session" : "\(limit) sessions")"
                : "\(who) is using all \(limit) slots"
            return (headline,
                    "\(running) and \(held) \(held == 1 ? "holds" : "hold") a slot with a background job", "as soon as one frees up")
        }
        let sessions = limit == 1 ? "1 session" : "\(limit) sessions"
        return ("\(who) is running \(active) of \(sessions)", nil, "as soon as one finishes")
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

    public static func pop(_ s: Session, machine: String?) -> Pop {
        pop(reason: s.queuedReason, active: s.queuedActive, limit: s.queuedLimit, heldByJobs: s.queuedHeldByJobs,
            queuedSubagents: s.queuedSubagents, machine: machine)
    }

    public static func pop(reason: String?, active: Int?, limit: Int?, heldByJobs: Int?,
                           queuedSubagents: Int? = nil, machine: String?) -> Pop {
        var meter: SlotMeter?
        var held = 0
        if let active, let limit {
            if reason == "runner_at_capacity" { held = min(heldByJobs ?? 0, active) }
            if limit > 0 { meter = SlotMeter(turns: active - held, jobs: held, limit: limit) }
        }
        var legend: [String] = []
        if let meter, held > 0 {
            legend = ["\(meter.turns) running a turn", held == 1 ? "1 background job" : "\(held) background jobs"]
        }
        if reason == "runner_at_capacity", let q = queuedSubagents, q > 0 {
            legend.append(q == 1 ? "1 agent waiting ahead in FIFO" : "\(q) agents waiting ahead in FIFO")
        }
        let w = words(reason: reason, active: active, limit: limit, heldByJobs: heldByJobs, machine: machine)
        return Pop(headline: w.headline, meter: meter, legend: legend, when: "Sent \(w.when).")
    }

    /// The same sentence said of a scheduled run waiting for its first turn. Web `capacityHeldRunText`.
    public static func runText(_ gate: ScheduleRunQueueGate, machine: String?) -> String {
        messageText(reason: gate.queuedReason, active: gate.queuedActive, limit: gate.queuedLimit,
                    heldByJobs: gate.queuedHeldByJobs, machine: machine)
            .replacingOccurrences(of: "This message is sent", with: "The run starts")
    }

    /// The list row's tooltip: the popover's title, sentence and wait, one per line; nil for a row no
    /// full runner, run or batch holds. Web `capacityHeldHint`.
    public static func rowHint(_ s: Session, machine: String?, now: Date) -> String? {
        guard holds(s) else { return nil }
        return [title(s), messageText(s, machine: machine), waited(s, now: now)].compactMap { $0 }.joined(separator: "\n")
    }

    /// `Waiting 15 min`, from when the session went PENDING; nil with no clock to read. Web
    /// `capacityHeldWaited`.
    public static func waited(_ s: Session, now: Date) -> String? { waited(since: s.lastTurnAt, now: now) }

    public static func waited(since: String?, now: Date) -> String? {
        guard let since, let at = RelativeTime.parse(since), at <= now else { return nil }
        let minutes = Int(now.timeIntervalSince(at) / 60)
        if minutes < 1 { return "Waiting less than a minute" }
        if minutes < 60 { return "Waiting \(minutes) min" }
        let rest = minutes % 60
        return "Waiting \(minutes / 60) h" + (rest > 0 ? " \(rest) min" : "")
    }
}

import Foundation

/// One durable mode change from the session detail, oldest first. `seq` is the order it was recorded in
/// (migration 1810): two changes can share `at`, never a seq. Nil from a server older than that, which pages none.
public struct SessionPermissionModeChange: Codable, Equatable, Sendable {
    public let fromMode: String?
    public let toMode: String
    public let cause: String
    public let client: String?
    public let at: String
    public var seq: Int? = nil
    /// For a CLAIM that handed another mode than the session asked for: the mode asked for, and why
    /// (`ROOT_RUNNER`, `SCHEDULED_RUN`). Nil otherwise, and from a server that does not say.
    public var requestedMode: String? = nil
    public var reason: String? = nil

    /// By its seq where the server numbers it, so repeated transitions at one moment are rows apart.
    public var rowID: String {
        if let seq { return "permission-mode-seq-\(seq)" }
        return "permission-mode-\(at)-\(fromMode ?? "")-\(toMode)-\(cause)-\(client ?? "")"
    }

    static func label(_ raw: String) -> String {
        PermissionMode(rawValue: raw).map(AgentDefaults.label) ?? raw
    }
}

/// The session detail's word on the newest correction Claude refused (`permissionModeCorrectionRefusal`, migration 1821):
/// carried while it still answers the newest change, whether or not its event is among those loaded.
public struct SessionPermissionModeCorrectionRefusal: Codable, Equatable, Sendable {
    public let mode: String
    public let requestedMode: String
    public let reason: String
    public let at: String

    public init(mode: String, requestedMode: String, reason: String, at: String) {
        self.mode = mode
        self.requestedMode = requestedMode
        self.reason = reason
        self.at = at
    }
}

/// The runner's report that Claude would not take the Auto it asked for (`permission_mode_correction_failed`,
/// runner-go claude_mode_correction.go): `mode` is the mode it stays in, `reason` the CLI's own words. It is a
/// system event of the conversation, not a mode change, so it is read off the events loaded; the session detail
/// carries the one that still stands (`init(detail:)`).
public struct PermissionModeRefusal: Equatable, Hashable, Sendable {
    public let seq: Int
    public let at: String
    public let mode: String
    public let requested: String
    public let reason: String

    public static let eventSubtype = "permission_mode_correction_failed"

    public init(seq: Int, at: String, mode: String, requested: String, reason: String) {
        self.seq = seq
        self.at = at
        self.mode = mode
        self.requested = requested
        self.reason = reason
    }

    /// The seq of a refusal read off the session detail, which names no event: it is never a transcript row.
    public static let detailSeq = -1

    /// The refusal the session detail carries.
    public init(detail: SessionPermissionModeCorrectionRefusal) {
        self.init(seq: Self.detailSeq, at: detail.at, mode: detail.mode, requested: detail.requestedMode,
                  reason: detail.reason.trimmingCharacters(in: .whitespacesAndNewlines))
    }

    /// The refusal that is the gap now, if one is: the newest loaded event's when it stands, so its transcript line is
    /// the gap's; else the detail's, which stands whether or not its event is loaded (paged out of a long session).
    public static func standing(loaded: [PermissionModeRefusal], detail: SessionPermissionModeCorrectionRefusal?,
                                latest: SessionPermissionModeChange?, actual: String?) -> PermissionModeRefusal? {
        if let event = loaded.last, event.stands(latest: latest, actual: actual) { return event }
        guard let detail else { return nil }
        let refusal = PermissionModeRefusal(detail: detail)
        return refusal.stands(latest: latest, actual: actual) ? refusal : nil
    }

    /// The refusal `event` reports, or nil for any other event.
    public init?(event: RunEvent) {
        guard event.type == .system,
              event.payload["subtype"]?.stringValue == Self.eventSubtype,
              let mode = event.payload["mode"]?.stringValue else { return nil }
        self.init(seq: event.seq, at: event.ts ?? "", mode: mode,
                  requested: event.payload["requested"]?.stringValue ?? PermissionMode.auto.rawValue,
                  reason: (event.payload["reason"]?.stringValue ?? "").trimmingCharacters(in: .whitespacesAndNewlines))
    }

    var rowID: String { "permission-mode-refused-\(seq)" }

    /// How far the runner's clock may run behind the server's: the refusal is stamped by the runner, the report of
    /// the lower mode it answers by the server.
    static let clockSlack: TimeInterval = 60

    /// Whether this refusal answers the change the engine runs under now: Claude's report of the mode it settled on
    /// (or came back from a re-spawn in), which the runner then failed to correct. Any later change ends it.
    public func stands(latest: SessionPermissionModeChange?, actual: String?) -> Bool {
        guard let latest, let actual, latest.cause == "ENGINE_REPORT" || latest.cause == "RESPAWN",
              latest.toMode == actual, mode == actual else { return false }
        guard let refusedAt = Self.instant(at), let reportedAt = Self.instant(latest.at) else { return true }
        return refusedAt >= reportedAt.addingTimeInterval(-Self.clockSlack)
    }

    /// The index of the change this refusal answers in `changes`: the newest report of the mode it stays in, from before
    /// it. Its line goes with the refusal's: the server stamps a change when it took the runner's batch, after the runner's
    /// own stamp on the refusal, so placed by time alone the report would land below its answer.
    public func answeredChange(in changes: [SessionPermissionModeChange]) -> Int? {
        let refusedAt = Self.instant(at)
        return changes.indices.last { i in
            let change = changes[i]
            guard change.cause == "ENGINE_REPORT" || change.cause == "RESPAWN", change.toMode == mode else { return false }
            guard let refusedAt, let reportedAt = Self.instant(change.at) else { return true }
            return reportedAt <= refusedAt.addingTimeInterval(Self.clockSlack)
        }
    }

    static func instant(_ iso: String) -> Date? {
        RelativeTime.parse(iso)
    }
}

/// A page of a session's older mode changes (`GET /sessions/:id/permission-mode-changes?before=<seq>`): oldest first, and
/// whether older ones remain.
public struct SessionPermissionModeChangePage: Codable, Equatable, Sendable {
    public let changes: [SessionPermissionModeChange]
    public let hasMore: Bool

    public init(changes: [SessionPermissionModeChange], hasMore: Bool) {
        self.changes = changes
        self.hasMore = hasMore
    }
}

/// Every mode change a transcript holds, not only the detail's newest fifty (web `permissionModeChangeHistory`, Android
/// `ModeChangeHistory`): the detail's, and the older pages read as the transcript pages back, until the oldest held is
/// older than the oldest row loaded or, once the transcript reaches the session's start, until none are left. Each change
/// once, by its seq, in the order it was recorded. A change that falls out of the detail's fifty stays; a detail that no
/// longer reaches what is held (more than a page recorded since the last read) starts it again, so none in between is missed.
public struct ModeChangeHistory: Equatable, Sendable {
    public private(set) var changes: [SessionPermissionModeChange]
    /// Whether older changes than `changes.first` are recorded.
    public private(set) var hasMore: Bool

    public init(changes: [SessionPermissionModeChange] = [], hasMore: Bool = false) {
        self.changes = changes
        self.hasMore = hasMore
    }

    /// With the detail's read taken in: its changes replace those held with the same seq. A change with no seq (an older
    /// server) is held as the detail says, alone.
    public func adopt(_ detail: [SessionPermissionModeChange], hasMore detailHasMore: Bool) -> ModeChangeHistory {
        if detail.contains(where: { $0.seq == nil }) { return ModeChangeHistory(changes: detail, hasMore: false) }
        if changes.isEmpty { return ModeChangeHistory(changes: detail, hasMore: detailHasMore) }
        guard let first = detail.first else { return self }
        let held = Dictionary(changes.compactMap { change in change.seq.map { ($0, change) } }, uniquingKeysWith: { $1 })
        if detailHasMore, let seq = first.seq, held[seq] == nil { return ModeChangeHistory(changes: detail, hasMore: true) }
        // Nothing new only when every change the detail reads is held as it reads it: the server puts Claude's report of
        // a mode down to the pick it confirmed once the pick is acknowledged, on the same seq (attributeEngineConfirmation),
        // and the detail's word on it is the one drawn.
        if detail.allSatisfy({ change in change.seq.flatMap { held[$0] } == change }), detailHasMore || !hasMore { return self }
        return ModeChangeHistory(changes: Self.joined(changes, detail), hasMore: detailHasMore && hasMore)
    }

    /// With a page read for `before`, while that is still the oldest held: another start since makes it not this one's.
    public func withOlder(before: Int, _ page: SessionPermissionModeChangePage) -> ModeChangeHistory {
        guard changes.first?.seq == before else { return self }
        return ModeChangeHistory(changes: Self.joined(page.changes, changes), hasMore: page.hasMore)
    }

    /// Whether to read the page before the oldest held for a transcript whose oldest loaded row is stamped
    /// `oldestRowAt` (none loaded: not yet), and which reaches the session's start when `reachesStart`.
    public func needsOlder(oldestRowAt: String?, reachesStart: Bool) -> Bool {
        guard hasMore, let oldest = changes.first, oldest.seq != nil, let oldestRowAt else { return false }
        if reachesStart { return true }
        guard let at = ThinkingSummary.date(oldest.at), let row = ThinkingSummary.date(oldestRowAt) else { return false }
        // A change at the same moment as the oldest row may have older ones beside it.
        return !(at < row)
    }

    /// The same, for the transcript `state` holds: its oldest row with a clock, and whether it has paged back to the start.
    public func needsOlder(in state: TranscriptState) -> Bool {
        needsOlder(oldestRowAt: state.items.lazy.compactMap(\.clock).first,
                   reachesStart: state.maxSeq > 0 && !state.hasMoreOlder)
    }

    private static func joined(_ older: [SessionPermissionModeChange],
                               _ newer: [SessionPermissionModeChange]) -> [SessionPermissionModeChange] {
        var bySeq: [Int: SessionPermissionModeChange] = [:]
        for change in older + newer { if let seq = change.seq { bySeq[seq] = change } }
        return bySeq.values.sorted { ($0.seq ?? 0) < ($1.seq ?? 0) }
    }
}


/// What the Mode capsule and the transcript's mode-change lines are read from (web `ModeFacts`).
public struct ModeFacts: Equatable, Sendable {
    /// The owner's intent: the stored mode, or the draft's pick.
    public var intent: PermissionMode
    public var engine: String
    /// Whether the model has Auto on this runner (`AgentDefaults.supportsAuto`).
    public var modelHasAuto: Bool
    public var modelLabel: String
    public var runsAsRoot: Bool
    /// A scheduled task's run (`runSource` SCHEDULE), which Claude Code always runs in Auto.
    public var scheduled: Bool

    public init(intent: PermissionMode, engine: String = "claude", modelHasAuto: Bool = true, modelLabel: String = "",
                runsAsRoot: Bool = false, scheduled: Bool = false) {
        self.intent = intent
        self.engine = engine
        self.modelHasAuto = modelHasAuto
        self.modelLabel = modelLabel
        self.runsAsRoot = runsAsRoot
        self.scheduled = scheduled
    }

    static let claude = "claude"

    /// The intent as it is shown: a scheduled run on Claude Code runs in Auto whatever was stored (web `intentOf`).
    public var shownIntent: String { scheduled && engine == Self.claude ? PermissionMode.auto.rawValue : intent.rawValue }

    /// The mode the server hands the engine for `intent` (normalizeBuiltinPermissionMode): Default for Auto on a model
    /// with no Auto, and Auto — or Default, on such a model — for Bypass on a root runner.
    func startingMode(_ intent: String) -> String {
        guard engine == Self.claude else { return intent }
        let auto = modelHasAuto ? PermissionMode.auto.rawValue : PermissionMode.default.rawValue
        if intent == PermissionMode.bypass.rawValue && runsAsRoot { return auto }
        if intent == PermissionMode.auto.rawValue { return auto }
        return intent
    }

    /// The note under Auto in the menu, where the model changes what it does (board C1): Auto on a model with no Auto
    /// stays selectable and says what the session does instead. Capitalized, as the phone menus write it.
    public func autoMenuNote(started: Bool) -> String? {
        guard engine == Self.claude, !modelHasAuto else { return nil }
        return "Not on \(modelLabel), \(started ? "runs as" : "starts in") Default"
    }

    /// The note under Bypass on a root runner: shared `describePermissionMode`'s shortNote, as the phone menus write it.
    public static let rootRunnerNote = "Unavailable on a root runner"
}

/// Why the capsule differs from the intent, said in the menu's head: `lead` ("Running in Default.") drawn bold amber.
public struct ModeReason: Equatable, Sendable {
    public let lead: String
    public let rest: String
    public var text: String { "\(lead) \(rest)" }
}

/// The composer's Mode capsule (web `modeCapsule`, board docs/mocks/permission-mode-actual A1): the mode the session's
/// engine runs in as the server recorded it, never the intent adjusted by a guess; before it runs, the mode it will
/// start in. A gap from the intent is a switch under way ("Default → Auto" with a spinner) or one that lasts ("• Default"
/// in amber), each with its reason.
public struct ModeCapsule: Equatable, Sendable {
    public enum Gap: Equatable, Sendable { case none, switching, lasting }

    /// The mode the engine runs in, or the one it will start in.
    public let mode: String
    public let gap: Gap
    /// The mode's word, or "Default → Auto" while a switch is under way.
    public let label: String
    public let reason: ModeReason?
    /// When a switch under way stops counting as one, for the view to look again.
    public let switchingUntil: Date?

    /// How long a switch counts as under way before it is shown as a gap that lasts (web MODE_SWITCH_WINDOW_MS).
    public static let switchWindow: TimeInterval = 30

    static func plain(_ mode: String) -> ModeCapsule {
        ModeCapsule(mode: mode, gap: .none, label: SessionPermissionModeChange.label(mode), reason: nil, switchingUntil: nil)
    }

    static func lasting(_ mode: String, _ reason: ModeReason) -> ModeCapsule {
        ModeCapsule(mode: mode, gap: .lasting, label: SessionPermissionModeChange.label(mode), reason: reason, switchingUntil: nil)
    }

    /// - Parameters:
    ///   - actual: what the server recorded the engine running in; nil before a claim, from an older server, and for a
    ///     draft, whose capsule shows the mode it will start in.
    ///   - latest: the newest recorded change, which says whether the engine settled below Auto.
    ///   - pickedAt: when this client last picked the intent of the running session, while it travels to the engine.
    ///   - refusal: the refused correction that stands (`PermissionModeRefusal.standing`).
    public init(facts: ModeFacts, actual: String?, latest: SessionPermissionModeChange?, pickedAt: Date? = nil,
                refusal: PermissionModeRefusal? = nil, now: Date = Date()) {
        let label = SessionPermissionModeChange.label
        let intent = facts.shownIntent
        let starting = facts.startingMode(intent)
        guard let actual else {
            self = starting == intent ? .plain(intent)
                : .lasting(starting, Self.substitutionReason(intent: intent, mode: starting, facts: facts, started: false))
            return
        }
        if actual == intent { self = .plain(actual); return }
        // The runner asked Claude for Auto and Claude said no: nothing is under way, and the CLI's words say why.
        if let refusal, refusal.stands(latest: latest, actual: actual) {
            let asked = label(refusal.requested)
            let words = refusal.reason.isEmpty ? "."
                : ": " + refusal.reason + (refusal.reason.last.map { ".!?".contains($0) } == true ? "" : ".")
            self = .lasting(actual, ModeReason(lead: "Running in \(label(actual)).",
                                               rest: "You asked for \(asked), but the runner couldn’t switch Claude to it\(words)"))
            return
        }
        if starting != intent {
            // The intent cannot run here; the engine runs in what the server put in its place.
            self = actual == starting
                ? .lasting(actual, Self.substitutionReason(intent: intent, mode: actual, facts: facts, started: true))
                : .lasting(actual, ModeReason(lead: "Running in \(label(actual)).", rest: "You asked for \(label(intent))."))
            return
        }
        // The intent can run here, so the engine is on its way to it: Claude settled below the Auto it was asked for and
        // the runner corrects it, or a pick is travelling to the engine.
        let settledBelow = intent == PermissionMode.auto.rawValue && latest?.toMode == actual
            && (latest?.cause == "ENGINE_REPORT" || latest?.cause == "RESPAWN")
        let since = settledBelow ? latest.flatMap { PermissionModeRefusal.instant($0.at) } : pickedAt
        let lead = "Running in \(label(actual))."
        if let until = since?.addingTimeInterval(Self.switchWindow), now < until {
            self = ModeCapsule(
                mode: actual, gap: .switching, label: "\(label(actual)) → \(label(intent))",
                reason: settledBelow
                    ? ModeReason(lead: lead, rest: "Claude started below the Auto you asked for; the runner is switching it to Auto now.")
                    : ModeReason(lead: lead, rest: "Switching to \(label(intent)) now."),
                switchingUntil: until)
            return
        }
        self = .lasting(actual, settledBelow
            ? ModeReason(lead: lead, rest: "Claude started below the Auto you asked for, and the runner hasn’t switched it back.")
            : ModeReason(lead: lead, rest: "You asked for \(label(intent)); the engine hasn’t switched yet."))
    }

    private init(mode: String, gap: Gap, label: String, reason: ModeReason?, switchingUntil: Date?) {
        self.mode = mode
        self.gap = gap
        self.label = label
        self.reason = reason
        self.switchingUntil = switchingUntil
    }

    /// Why `mode` is not the intent, where the server substitutes it: a model with no Auto, a root runner.
    static func substitutionReason(intent: String, mode: String, facts: ModeFacts, started: Bool) -> ModeReason {
        let lead = "\(started ? "Running" : "Starts") in \(SessionPermissionModeChange.label(mode))."
        if intent == PermissionMode.bypass.rawValue {
            let root = started ? "You asked for Bypass, but Bypass can’t run on a root runner" : "Bypass can’t run on a root runner"
            return ModeReason(lead: lead, rest: facts.modelHasAuto ? "\(root)." : "\(root), and \(facts.modelLabel) has no Auto.")
        }
        return ModeReason(lead: lead, rest: started
            ? "You asked for Auto, but \(facts.modelLabel) has no Auto. Pick a model with Auto to get it back."
            : "\(facts.modelLabel) has no Auto; your pick stays Auto and applies on a model that has it.")
    }
}

/// One line of the transcript recording a mode change (web `ModeChangeLine`, board B1): the sentence around the mode it
/// names, which is drawn bold, and amber while it is the change behind the gap the capsule shows.
public struct PermissionModeLine: Equatable, Hashable, Sendable {
    /// The row's id: the change's (`permission-mode-seq-<seq>`) or the refusal's (`permission-mode-refused-<seq>`).
    public let id: String
    /// Where it goes in the conversation: the change's moment, or for a report a refusal answers, the refusal's.
    public var at: String
    /// Exact event seq for a refused correction (`PermissionModeRefusal.seq`), when read from an event, and for the
    /// report it answers: that one goes with it, not where the report's own marker is.
    public var seq: Int?
    public let before: String
    /// The mode's word, drawn bold.
    public let mode: String
    public let after: String
    public let gap: Bool

    public init(id: String, at: String, seq: Int? = nil, before: String, mode: String, after: String, gap: Bool) {
        self.id = id
        self.at = at
        self.seq = seq
        self.before = before
        self.mode = mode
        self.after = after
        self.gap = gap
    }

    public var text: String { before + mode + after }

    /// Where the owner was when they changed it, as `session_permission_mode_change.client` names it, in the board's
    /// words ("by you, on iPhone").
    static func byWhom(_ client: String?) -> String {
        switch client {
        case "web": return "by you, on the web"
        case "ios": return "by you, on iPhone"
        case "macos": return "by you, on Mac"
        case "android": return "by you, on Android"
        case "terminal": return "by you, in the terminal"
        case "feishu": return "by you, in Feishu"
        case "session": return "by another session"
        case "pat": return "with an access token"
        default: return "by you"
        }
    }

    /// The transcript's record of how the session's mode came to be (web `modeChangeLines`): one line per change the
    /// server recorded, with who or what made it, then one per refused correction. A first claim in the mode asked for
    /// is how every session starts and says nothing; an engine report the runner corrected is said by the correction's
    /// own line.
    public static func lines(_ changes: [SessionPermissionModeChange], facts: ModeFacts, actual: String?,
                             refusals: [PermissionModeRefusal] = []) -> [PermissionModeLine] {
        let label = SessionPermissionModeChange.label
        let intent = facts.shownIntent
        let gapOpen = actual != nil && actual != intent
        // A refusal that still stands is the gap's own line; the report it answers is then said plainly.
        let standing = gapOpen ? refusals.last.flatMap { $0.stands(latest: changes.last, actual: actual) ? $0 : nil } : nil
        var lines: [PermissionModeLine] = []
        var lineOf: [Int: Int] = [:]
        for (i, change) in changes.enumerated() {
            let next = i + 1 < changes.count ? changes[i + 1] : nil
            let gap = i == changes.count - 1 && gapOpen && change.toMode == actual && standing == nil
            let mode = label(change.toMode)
            func line(_ before: String, _ after: String = "", amber: Bool? = nil) {
                lineOf[i] = lines.count
                lines.append(PermissionModeLine(id: change.rowID, at: change.at, before: before, mode: mode, after: after,
                                                gap: amber ?? gap))
            }
            // Why the mode is not the intent, for the line behind a gap the server's substitution opened.
            let substituted = gap && facts.startingMode(intent) == change.toMode
            let because = substituted
                ? (intent == PermissionMode.bypass.rawValue ? ", not Bypass — Bypass can’t run on a root runner"
                                                            : " — \(facts.modelLabel) has no Auto")
                : gap ? ", not \(label(intent))" : ""
            let start = change.fromMode == nil ? "Started in " : "Resumed in "
            switch change.cause {
            case "CLAIM":
                // The server says when the claim handed another mode than the one asked for, and why.
                if change.reason == "SCHEDULED_RUN" {
                    line(start, " — scheduled runs always use Auto", amber: false)   // the rule, not a gap
                } else if change.reason == "ROOT_RUNNER" {
                    let asked = label(change.requestedMode ?? PermissionMode.bypass.rawValue)
                    line(start, ", not \(asked) — \(asked) can’t run on a root runner")
                } else if facts.scheduled && facts.engine == ModeFacts.claude && change.toMode == PermissionMode.auto.rawValue {
                    line(start, " — scheduled runs always use Auto")
                } else if change.fromMode != nil {
                    line("Resumed in ", because)
                } else if gap {
                    line("Started in ", because)
                }
            case "OWNER_PICK":
                if substituted && intent == PermissionMode.auto.rawValue {
                    line("Mode now ", " — you picked \(facts.modelLabel), which has no Auto")
                } else {
                    line("Mode set to ", " \(byWhom(change.client))\(because)")
                }
            case "ENGINE_REPORT":
                if next?.cause == "RUNNER_CORRECTION" { continue }
                line("Claude started in ", because)
            case "RUNNER_CORRECTION":
                // What it corrected: Claude's start, or its re-spawn when that is the change before.
                let how = i > 0 && changes[i - 1].cause == "RESPAWN" ? "restarted" : "started"
                if let from = change.fromMode {
                    line("Mode set back to ", " by the runner — Claude had \(how) in \(label(from))")
                } else {
                    line("Mode set to ", " by the runner")
                }
            case "RESPAWN":
                // Back in the mode asked for, the intent was applied again; in another, that is what it came back in.
                if change.toMode == intent { line("Claude restarted; mode ", " re-applied") } else { line("Claude restarted in ", because) }
            case "ORBIT_CHANGE":
                line("Mode set to ", " by Orbit\(because)")
            default:
                line("Mode now ", because)
            }
        }
        for refusal in refusals {
            // The report it answers goes right before it: the server stamps a change when it took the runner's batch,
            // after the runner's own stamp on the refusal, so by time alone the report would land below its answer.
            if let answered = refusal.answeredChange(in: changes), let at = lineOf[answered] {
                lines[at].at = refusal.at
                if refusal.seq >= 0 { lines[at].seq = refusal.seq }
            }
            let asked = label(refusal.requested)
            lines.append(PermissionModeLine(
                id: refusal.rowID, at: refusal.at, seq: refusal.seq >= 0 ? refusal.seq : nil,
                before: "Claude stays in ", mode: label(refusal.mode),
                after: refusal.reason.isEmpty ? " — the runner couldn’t switch it to \(asked)"
                                              : " — the runner couldn’t switch it to \(asked): \(refusal.reason)",
                gap: refusal == standing))
        }
        return lines
    }
}

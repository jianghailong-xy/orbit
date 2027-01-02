import Foundation

/// Sequence number and timestamp recorded for one `.authError` card in `TranscriptState`.
public struct AuthErrorMeta: Codable, Equatable, Sendable {
    public var seq: Int
    public var ts: String?
    public init(seq: Int, ts: String? = nil) {
        self.seq = seq
        self.ts = ts
    }
}

/// The folded transcript state a view renders.
public struct TranscriptState: Equatable, Sendable, Codable {
    public var items: [TranscriptItem] = []
    public var pendingApprovals: [PendingApproval] = []
    public var background: [BackgroundProc] = []
    /// What the Background processes list, its folded row and the pill draw: `background` without the
    /// SubAgent runs, which the Agents row lists. Those rows stay in `background` because a run's end
    /// there is what re-reads the runs (`SubagentRuns.signature`).
    public var backgroundProcesses: [BackgroundProc] { background.filter { $0.kind != "subagent" } }
    /// Messages sent while a turn was already in flight. Held OUT of `items` — which is still
    /// growing with the running turn's output — and rendered after the transcript, so a mid-turn
    /// send isn't sandwiched into the middle of the streaming reply. Moved into `items` (as a real
    /// row, in order) when the durable `user` event for the turn lands. Mirrors web's separate
    /// `queued` state (see `addOptimisticUser`).
    public var queued: [UserBubble] = []
    /// Turns the server lists as the accepted head (`QueuedTurnInfo.isAccepted`): a runner has taken
    /// them, or is about to, and their durable `user` event has not arrived. Not the queue's any more —
    /// nothing withdraws them — so they are drawn where that echo will land, after every item and as
    /// the transcript draws a user turn, and the echo takes over the same row (`appendUser`). Held
    /// beside `items` rather than in it for the reason `queued` is: an event still arriving for the
    /// turn before belongs above them. Mirrors web's `acceptedUserTurns`.
    public var accepted: [UserBubble] = []
    /// The reader's steers the engine has not read yet. Held OUT of `items` too, for a different
    /// reason than `queued`: they are not part of the conversation until the engine reads them, so
    /// they wait in the tray above the composer instead (`PendingTray`). Each moves into `items` at
    /// the point its delivery settles (`settleUnreadSteer`) — read into the turn, after the output
    /// written before the reading, or found undelivered — and a withdrawn one never does. Web
    /// parity: Transcript.tsx's `UnreadSteer`.
    public var unreadSteers: [UserBubble] = []
    public var status: RunStatus = .pending
    /// Persisted high-water seq — the `?sinceSeq=` value to reconnect with. Live events advance it
    /// only when durable; a historical page may also advance across a legacy live-only row that an
    /// older server accidentally persisted, because the next replay must start after that row.
    public var maxSeq: Int = 0
    /// Oldest persisted seq covered by this window — the `before=` cursor for pulling the previous
    /// history page when the user scrolls up (web parity: AgentView's `oldestSeqRef`). Normally this
    /// is durable; retaining a legacy persisted live-only row here lets paging step past it instead
    /// of producing `hasMoreOlder == true` with no usable cursor.
    ///
    /// "Still held", not "oldest ever seen": `trimOlder` caps the window by dropping the head, and
    /// moves this cursor forward onto the oldest item that survived. The two readings coincide
    /// until the first trim, which is why snapshots written before the cap existed rehydrate
    /// correctly under it.
    public var oldestSeq: Int?
    /// Whether anything older than `oldestSeq` can still be paged in — the last fetched page's
    /// `hasMore`, OR the fact that this window has been trimmed (`trimOlder` forces it true, since
    /// what it dropped is now server-side history like any other). Gates the transcript's
    /// load-earlier row.
    public var hasMoreOlder: Bool = false
    /// Context-window occupancy (tokens) reported by the runner, for the composer's context gauge.
    /// nil until the first usage-bearing event arrives (older runners omit it) → the gauge is
    /// hidden.
    public var contextTokens: Int?
    /// What `contextTokens` is a fraction of, reported beside it by the runner (which reads it off
    /// the CLI that produced the tokens). Kept as a pair rather than looked up per render: a
    /// window resolved separately can belong to a different model than the count it divides — the
    /// id alone doesn't determine it (`opus` vs `opus[1m]`). nil for a runner too old to send one,
    /// which leaves the composer on AgentDefaults.contextWindow.
    public var contextWindow: Int?
    /// What each sub-agent did, keyed by the tool_use id of the Agent call that started it — its
    /// replies, reasoning and tool calls, every event of which carries that id as
    /// `parentToolUseId`. Held beside `items`, not in it: interleaved into the conversation they
    /// read as the workspace itself talking (one observed session drew 559 of its 630 rows that
    /// way). A sub-agent's own Agent call is a card in its parent's list, and what IT started is
    /// keyed by that card's id, so nesting goes as deep as the agents did. Web parity:
    /// `ToolNode.children`.
    public var subagentItems: [String: [TranscriptItem]] = [:]
    /// The latest progress of each background sub-agent and workflow, keyed by the launching call's
    /// tool_use id — live from `task_progress`, and the last word from the `background_task` that
    /// ends it.
    public var taskProgress: [String: TaskProgress] = [:]
    /// The engine's guess at the person's next message (`prompt_suggestion`), while nothing newer has
    /// been said: a later `user` (from any device) or `turn_end` (a newer turn ending, one the engine
    /// started itself included) clears it. The composer decides whether to offer it
    /// (`ComposerLogic.offeredPromptSuggestion`).
    public var promptSuggestion: String?
    /// The turn the newest agent event (any event but `user`) belongs to, and the earliest time seen
    /// in that turn: when the agent's latest turn started (`BackgroundRowRule`'s cut-off). A wake's
    /// turn counts from its recorded note.
    public var agentTurnId: String?
    public var agentTurnStartedAt: String?
    /// Settings › Translation: the suggestion's own event and its translation into the owner's
    /// language (from its payload, or folded in from the live `translation` event). Transient: a
    /// rehydrated snapshot offers the English until the window is re-read.
    public var promptSuggestionSeq: Int?
    public var promptSuggestionTranslation: ReplyTranslation?
    /// The suggestion as the composer offers it: translated where the server translated it (3A).
    public var shownPromptSuggestion: String? {
        guard let english = promptSuggestion else { return nil }
        if let t = promptSuggestionTranslation?.text?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty {
            return t
        }
        return english
    }
    /// Every `turn_end` in the window: where the turns the window's messages opened stopped working
    /// (`TurnHead.lines`).
    public var turnEnds: [TurnEndMark] = []
    /// Server-projected timeline markers merged across loaded pages (`tail`, `loadOlder`,
    /// `loadNewer`, `?around=`), kept in canonical `TimelineMarker.compare` order.
    public var markers: [TimelineMarker] = []
    /// Sequence number and timestamp of each `.authError` card by item id, kept beside `items` so
    /// older disk snapshots of `TranscriptItem.authError` rehydrate unchanged.
    public var authErrorMeta: [String: AuthErrorMeta] = [:]
    /// The pixel size of every image attachment any folded event stated (a `user` event's
    /// `attachments[]`, an event's `imageSizes`), by id — session-wide, since an id is the same
    /// picture wherever it is drawn. What lets a picture's placeholder take its final size while
    /// its bytes load (web parity: `ImageSizesContext`). Only grows: trimming or resyncing the
    /// window leaves it, as a size never goes stale.
    public var imageSizes: [String: ImageSize] = [:]
    public init() {}

    /// Every server turn the tail draws — accepted, queued or steering — which is what a listing of
    /// them is authoritative about: what `reconcileQueuedTurns` is told was known before its fetch.
    public var listedTurnIDs: Set<String> { Set((accepted + queued).compactMap(\.turnId)) }

    /// Whether a retryable or sign-in failure arrived after the latest typed user message had already
    /// finished its turn — a `turn_end` lies between them (web parity: `failureFollowsAnsweredMessage`
    /// in `deliveredMessage.ts`). Then the failure belongs to a message this window never saw echoed
    /// (for example a pre-inbox checkout inspection or startup refusal), and only the server's chooser
    /// knows what a retry re-sends (`GET /sessions/:id/retry-message`).
    public var failureFollowsAnsweredMessage: Bool {
        var latestUserSeq: Int?
        var hasTypedUser = false
        var typedIndex = items.count - 1
        while typedIndex >= 0 {
            if case .user(let b) = items[typedIndex],
               !b.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                hasTypedUser = true
                if b.pending { return false }
                latestUserSeq = b.opensTurn?.seq ?? b.seq
                break
            }
            typedIndex -= 1
        }
        let floor = hasTypedUser ? (latestUserSeq ?? Int.max) : 0
        guard floor < Int.max,
              let firstEndAfterUser = turnEnds.first(where: { $0.seq > floor })?.seq,
              typedIndex + 1 < items.count else {
            return false
        }
        for idx in (typedIndex + 1)..<items.count {
            switch items[idx] {
            case .autoRetry(let n):
                if n.seq > firstEndAfterUser { return true }
            case .orbitModelsStop(let n):
                if n.seq > firstEndAfterUser { return true }
            case .authError(let id, _, _):
                if let seq = authErrorMeta[id]?.seq, seq > 0 {
                    if seq > firstEndAfterUser { return true }
                } else if idx > typedIndex + 1 || turnEnds.filter({ $0.seq > floor }).count >= 2 {
                    return true
                }
            default:
                break
            }
        }
        return false
    }

    /// Whether the latest settled user message in this window has already seen a `turn_end` after it
    /// (covering pre-inbox reaped follow-up turns even when no `.error`/`.authError`/`.autoRetry`
    /// transcript row was emitted).
    public var latestUserTurnEnded: Bool {
        var idx = items.count - 1
        while idx >= 0 {
            if case .user(let b) = items[idx], !b.pending,
               !b.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !b.attachments.isEmpty {
                let seq = b.opensTurn?.seq ?? b.seq
                return seq.map { s in turnEnds.contains { $0.seq > s } } ?? false
            }
            idx -= 1
        }
        guard let lastEnd = turnEnds.last?.seq else { return false }
        if lastEnd >= maxSeq { return true }
        guard let last = items.last else { return false }
        switch last {
        case .error, .authError, .autoRetry, .orbitModelsStop: return true
        default: return false
        }
    }

    /// Whether an unsettled failure/repair card already sits after the latest user message in this
    /// transcript window (so the composer band must not stack a duplicate card underneath it).
    public var hasOpenFailureCard: Bool {
        for item in items.reversed() {
            switch item {
            case .user:
                return false
            case .authError:
                return true
            case .autoRetry(let notice):
                if !notice.stale { return true }
            case .orbitModelsStop(let notice):
                if !notice.stale { return true }
            case .error(_, let message, _):
                if DshRuntime.repair(message) != nil || EngineAuth.antigravityRepair(message) != nil {
                    return true
                }
            default:
                break
            }
        }
        return false
    }

    // Tolerant decode so snapshots written before `queued` (or the history-window cursor) existed
    // still rehydrate (the keys just default) instead of discarding the whole cached session; the
    // other fields keep their prior strictness. `encode(to:)` stays synthesized from these keys.
    enum CodingKeys: String, CodingKey { case items, pendingApprovals, background, queued, accepted, unreadSteers, status, maxSeq, oldestSeq, hasMoreOlder, contextTokens, contextWindow, agentTurnId, agentTurnStartedAt, subagentItems, taskProgress, promptSuggestion, turnEnds, markers, authErrorMeta, imageSizes }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        items = try c.decode([TranscriptItem].self, forKey: .items)
        pendingApprovals = try c.decode([PendingApproval].self, forKey: .pendingApprovals)
        background = try c.decode([BackgroundProc].self, forKey: .background)
        queued = (try? c.decodeIfPresent([UserBubble].self, forKey: .queued)) ?? []
        accepted = (try? c.decodeIfPresent([UserBubble].self, forKey: .accepted)) ?? []
        unreadSteers = (try? c.decodeIfPresent([UserBubble].self, forKey: .unreadSteers)) ?? []
        status = try c.decode(RunStatus.self, forKey: .status)
        maxSeq = try c.decode(Int.self, forKey: .maxSeq)
        oldestSeq = (try? c.decodeIfPresent(Int.self, forKey: .oldestSeq)) ?? nil
        hasMoreOlder = (try? c.decodeIfPresent(Bool.self, forKey: .hasMoreOlder)) ?? false
        contextTokens = (try? c.decodeIfPresent(Int.self, forKey: .contextTokens)) ?? nil
        contextWindow = (try? c.decodeIfPresent(Int.self, forKey: .contextWindow)) ?? nil
        subagentItems = (try? c.decodeIfPresent([String: [TranscriptItem]].self, forKey: .subagentItems)) ?? [:]
        taskProgress = (try? c.decodeIfPresent([String: TaskProgress].self, forKey: .taskProgress)) ?? [:]
        promptSuggestion = (try? c.decodeIfPresent(String.self, forKey: .promptSuggestion)) ?? nil
        agentTurnId = (try? c.decodeIfPresent(String.self, forKey: .agentTurnId)) ?? nil
        agentTurnStartedAt = (try? c.decodeIfPresent(String.self, forKey: .agentTurnStartedAt)) ?? nil
        turnEnds = (try? c.decodeIfPresent([TurnEndMark].self, forKey: .turnEnds)) ?? []
        markers = (try? c.decodeIfPresent([TimelineMarker].self, forKey: .markers)) ?? []
        authErrorMeta = (try? c.decodeIfPresent([String: AuthErrorMeta].self, forKey: .authErrorMeta)) ?? [:]
        imageSizes = (try? c.decodeIfPresent([String: ImageSize].self, forKey: .imageSizes)) ?? [:]
    }
}

/// Pure, UI-free state machine that folds the `RunEvent` stream into a `TranscriptState`.
/// This is the native port of the web `AgentView` event logic; it is the single most
/// behavior-dense piece of the client and is exercised directly by the Phase-0 tests.
///
/// Invariants:
///  - durable events (real `seq`) are deduped via `seen` and advance `maxSeq`; a historical page
///    additionally positions its cursors across any legacy live-only row that was actually stored;
///  - `text_delta`/`thinking_delta` are animation only — appended to the open bubble,
///    never deduped, never advancing `maxSeq`;
///  - live-only events bypass dedup/cursor bookkeeping even when the runner assigns them a
///    nonzero seq (`tool_output` and `background_output` do).
///
/// `Codable` so the entire reducer — including the dedup set, the open-bubble cursors, and the
/// synthetic id counter — can be snapshotted to disk and rehydrated verbatim. Restoring the whole
/// reducer (not just `state`) makes a resumed `?sinceSeq=maxSeq` stream behave bit-for-bit as if
/// the reducer had never been torn down: no duplicate bubbles, no id collisions. The conformance
/// is module-internal in practice (only `FileTranscriptStore` round-trips it).
public struct TranscriptReducer: Sendable, Codable {
    public private(set) var state = TranscriptState()

    private var seen = Set<Int>()
    private var openAssistant: Int?     // index of the in-progress assistant bubble, if any
    private var openThinking: Int?
    private var idSeq = 0
    /// Namespace for synthetic ids ("i1", "i2", …). A sub-reducer folding an older history page
    /// (see `prependOlder`) gets a per-page prefix so its ids can never collide with this
    /// reducer's — now or after either mints more. Transient like `bgLaunch`: the parent's is
    /// always "i", so it's excluded from the persisted keys and old snapshots still decode.
    private var idPrefix = "i"
    /// What this window folded with nothing to fold into, because the event it answers is in an older
    /// page not loaded yet (the live window is folded first, then paged back — `prependOlder`): a
    /// `tool_result` whose call is there, and a steer's settling `user_delivery` (its delivery and
    /// seq) whose `user` event is. The page takes them up when it arrives, so a call there settles and
    /// a steer is drawn where it was read. Web re-reduces its whole event array and so heals the same
    /// seam for free. Transient like `bgLaunch`; the results are capped, since one whose call never
    /// comes (its call trimmed for good, a duplicate) must not pile up.
    private var strayResults: [RunEvent] = []
    /// The same for a sub-agent's results (`applySubagent`): a workflow agent's call and the result it
    /// handed back are often pages apart, and dropping the result left its card running for good.
    private var straySubagentResults: [RunEvent] = []
    private var strayDeliveries: [String: (delivery: String, seq: Int)] = [:]
    private static let strayResultCap = 256
    /// Where each steer held unread would have been drawn when it was sent (an index into `items`): a
    /// page whose steer settles in no event loaded at all draws it there (`prependOlder`).
    /// Transient like `idPrefix`.
    private var heldAt: [String: Int] = [:]
    /// Command + optional `description` of each `Bash(run_in_background)` launch, keyed by its
    /// tool_use id. The `background_*` events never carry either, so both are correlated from the
    /// launch captured here — matching web's `deriveBackgroundShells`, which titles the row
    /// `description ?? command` yet keeps the command to show in the expanded body. Transient:
    /// rebuilt from replayed tool_use events and excluded from the persisted keys below, so
    /// snapshots written before it existed still decode.
    private var bgLaunch: [String: (command: String, description: String?)] = [:]
    /// The same for a call that starts a background sub-agent or workflow: its kind, and the
    /// description an Agent call carries (a workflow's title comes on its launch receipt instead).
    /// Transient like `bgLaunch`.
    private var taskLaunch: [String: (kind: String, description: String?)] = [:]
    /// Engine stderr already given an error row, keyed on the line minus its leading timestamp (the
    /// runtimes that log at all stamp every line, so raw text is unique per occurrence and nothing
    /// would ever fold). A repeat bumps that row's count instead of taking a row of its own: codex
    /// re-reports the same line on every request for the rest of a conversation whose history lost a
    /// tool result — 217 identical red lines in one observed session (web parity: `engineStderr`).
    /// Transient like `bgLaunch` — excluded from the persisted keys below, so snapshots written
    /// before it existed still decode; a rehydrated session simply starts folding afresh.
    private var stderrSeen: [String: (id: String, line: String, count: Int)] = [:]
    /// The `.diagnostic` row each recoverable diagnostic was given, keyed as web's `diagnosticSeen` keys
    /// them (see `EngineStderr.diagnosticFoldKey`): Codex retries a failed model-catalog refresh on every
    /// later model request, so one incident logs its line again and again, and gets one row with a
    /// count rather than a row per attempt. Transient like `stderrSeen`.
    private var diagnosticSeen: [String: String] = [:]
    private var legacyWithheld: (count: Int, turn: String?)?
    /// The most recent stderr row that may receive continuation lines. Tool failures from
    /// apply_patch are emitted as adjacent events, so they should read as one card rather than a
    /// stack of red log rows. A new timestamp or a sequence gap ends the continuation.
    private var lastStderr: (id: String, seq: Int, continuing: Bool)?
    /// A tool failure that was correlated from stderr. Some runtimes omit the normal tool_result,
    /// so the failure has to settle the still-running card directly; continuation lines stay on it
    /// even when a tool_use was interleaved or the durable sequence has a gap.
    private var lastToolFailure: (id: String, seq: Int, continuing: Bool)?
    /// Whether this turn has already put a row on screen that accounts for how it went: a reply, the
    /// runner's own error (or the sign-in / auto-retry card it earns), or the user's own interrupt.
    /// `endTurn` speaks only when none of them did — in the recorded corpus every codex `failed`
    /// turn already carries its own error, usually "You've hit your usage limit", where "send the
    /// message again" would be wrong advice; and 190 of the 200 `error_during_execution` turns are
    /// the user pressing stop, already drawn as an interrupt row.
    ///
    /// An engine's stderr deliberately does NOT count. It is a diagnosis, not an account of the
    /// turn: it never says the turn produced no reply, nor what to do about it. All ten of the
    /// observed silent-evaporation turns carry one ("No conversation found with session ID: …") and
    /// nothing else, so letting stderr stand as the turn's account would leave this doing nothing
    /// for the very case that asked for it.
    ///
    /// Transient like `bgLaunch` — excluded from the persisted keys below, so old snapshots still
    /// decode. It is the one transient that does not come back empty: see `init(from:)`.
    private var turnAccountedFor = false

    /// Settings › Translation: the turn now open was opened by a message the owner wrote with
    /// translation on, so its replies are translated by the server and one without a translation
    /// yet is waiting for it (web: `turnTranslated`). Transient like `turnAccountedFor`.
    private var turnTranslated = false

    /// Bumped each time a durable row changes in place with no new seq: a live `translation` folded
    /// into a reply already in the window (`applyTranslation`). `maxSeq` cannot say that a snapshot
    /// written before it is stale, and this can (`TranscriptSaveLedger`). Transient like
    /// `turnAccountedFor`: a restored reducer starts at 0, as does the record of the snapshot it was
    /// restored from.
    public private(set) var inPlaceRevision = 0

    /// Latest broadcast-only foreground-shell snapshot, including the runner's monotonic version.
    /// Keeping this beside (rather than inside) ``TranscriptState`` lets an output that beats its
    /// durable tool_use wait here, and lets a reordered replica notification be rejected. It is
    /// deliberately absent from `CodingKeys`: reconnect/replay can restore durable transcript state,
    /// but must never turn transient shell animation into history.
    private struct LiveToolOutputSnapshot: Sendable {
        var snapshotSeq: Int?
        var content: String
    }
    private var liveToolOutputs: [String: LiveToolOutputSnapshot] = [:]
    /// IDs whose live stream has crossed an authoritative boundary. Tool ids are unique per turn;
    /// retaining this small tombstone prevents a delayed NOTIFY from reviving a settled/background
    /// card, or a foreground card stranded by turn/run termination. Also transient and unencoded.
    private var suppressedLiveToolIDs = Set<String>()
    /// Set before a stream connect with no cursor fills an empty window (every tail page failed):
    /// the server replays only its capped tail, which can start mid-conversation, and no page says
    /// where the window's older edge is. The first durable event the replay brings decides it. Left
    /// unset, `hasMoreOlder` stayed false and the transcript could never be scrolled back past where
    /// the replay began (web had the same bug, 2026-11-16). Transient and unencoded.
    private var replaySetsOlderEdge = false

    private enum CodingKeys: String, CodingKey { case state, seen, openAssistant, openThinking, idSeq }

    public init() {}

    /// Decoding a snapshot rehydrates the fold, not what the turn it was taken mid-way through had
    /// already said — and the console checkpoints every few seconds while a session streams, so a
    /// session switch routinely restores one. `turnAccountedFor` therefore comes back `true`: the
    /// cost of assuming wrongly is one missing marker on the turn in flight, where assuming the
    /// other way would put "this turn ended without a reply" under a reply that is on screen.
    /// Everything else is decoded exactly as the synthesized initializer did.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        state = try c.decode(TranscriptState.self, forKey: .state)
        seen = try c.decode(Set<Int>.self, forKey: .seen)
        openAssistant = try c.decodeIfPresent(Int.self, forKey: .openAssistant)
        openThinking = try c.decodeIfPresent(Int.self, forKey: .openThinking)
        idSeq = try c.decode(Int.self, forKey: .idSeq)
        turnAccountedFor = true
    }

    /// Persist the durable fold without baking a broadcast-only shell preview into its running
    /// card. The in-memory state still carries `result` so existing views render without a second
    /// side channel; the private cache identifies exactly which running results are transient.
    public func encode(to encoder: Encoder) throws {
        var persistedState = state
        for idx in persistedState.items.indices {
            guard case .toolCall(var card) = persistedState.items[idx], card.status == .running,
                  liveToolOutputs[card.id] != nil else { continue }
            card.result = nil
            persistedState.items[idx] = .toolCall(card)
        }

        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(persistedState, forKey: .state)
        try c.encode(seen, forKey: .seen)
        try c.encodeIfPresent(openAssistant, forKey: .openAssistant)
        try c.encodeIfPresent(openThinking, forKey: .openThinking)
        try c.encode(idSeq, forKey: .idSeq)
    }

    /// Whether this event took the turns waiting in the queue off it. An interrupt does — the Stop
    /// that asked for it dropped them server-side before the runner ever saw it — except the one a
    /// runner writes for itself when it shuts down mid-turn (`reason: runner_restart`, runner-go's
    /// `watchShutdownDrain`): nobody asked for that one, and the control plane goes on to deliver the
    /// turn it cut short and every turn queued behind it.
    public static func dropsQueue(_ ev: RunEvent) -> Bool {
        ev.type == .interrupt && !cutByRunnerRestart(ev) && cutByRunnerUpdate(ev) == nil
    }

    /// Whether this interrupt is that one of the runner's own: its row names the restart instead of
    /// reading as a Stop nobody pressed (web parity).
    static func cutByRunnerRestart(_ ev: RunEvent) -> Bool {
        ev.payload["reason"]?.stringValue == "runner_restart"
    }

    /// The interrupt the owner's Update Now made (`reason: runner_update`), with the release it named:
    /// nobody pressed Stop either, and the control plane continues the turn once the runner is back,
    /// so it drops no queue and its row says the runner updated. Nil for every other interrupt.
    static func cutByRunnerUpdate(_ ev: RunEvent) -> RunnerUpdateCut? {
        guard ev.payload["reason"]?.stringValue == RunnerUpdateNow.interruptReason else { return nil }
        let version = ev.payload["targetVersion"]?.stringValue
        return RunnerUpdateCut(targetVersion: version?.isEmpty == false ? version : nil)
    }

    public mutating func apply(_ ev: RunEvent) {
        // `sentinelSeq` is a live-only terminal broadcast wearing a durable type — it must move
        // neither cursor (see `RunEvent.sentinelSeq`), and it is not deduped either: it is never
        // replayed, so a repeat is a genuine second finalization, and `applyStatus` is idempotent.
        if ev.type.isDurable && ev.seq > 0 && ev.seq != RunEvent.sentinelSeq {
            if seen.contains(ev.seq) { return }       // dedup replayed/duplicate durable events
            seen.insert(ev.seq)
            if ev.seq > state.maxSeq { state.maxSeq = ev.seq }
            // Low-water mark: the `before=` cursor for scroll-up history paging.
            if state.oldestSeq.map({ ev.seq < $0 }) ?? true { state.oldestSeq = ev.seq }
            if replaySetsOlderEdge {
                replaySetsOlderEdge = false
                state.hasMoreOlder = ev.seq > 1   // seqs start at 1; a page before it answers the rest
            }
        }
        if ev.type != .user, let turn = ev.turnId, let ts = ev.ts {
            if turn != state.agentTurnId { state.agentTurnId = turn; state.agentTurnStartedAt = ts }
            else if let at = RelativeTime.parse(ts), let was = state.agentTurnStartedAt.flatMap(RelativeTime.parse),
                    at < was { state.agentTurnStartedAt = ts }
        }
        let legacy = ev.type == .system && str(ev, "subtype") == "secret_patch_withheld"
            && str(ev, "path").map { path in
                ["Orbit is still checking this runner's checkouts for a secret the owner removed, so it left this diff out of what it reports for now. Nothing in the file is known to hold a secret; its diff shows again with the session's next report.",
                 "Orbit could not read its record of files that held a secret's value on this runner, so it left this diff out of what it reports. Nothing in the file is known to hold a secret."].contains { str(ev, "notice") == "\(path): \($0)" }
            } == true
        if !legacy || legacyWithheld?.turn != ev.turnId { legacyWithheld = nil }
        // The runner reports context-window occupancy on `turn_end`; a lightweight event can also
        // refresh the gauge without ending the active turn. Guard on > 0 so an event without usage
        // doesn't blank a known value. The window rides the same event and is taken only from one
        // that carried a count, so the two halves the gauge divides always describe one reading.
        if let ct = ev.payload["contextTokens"]?.intValue, ct > 0 {
            state.contextTokens = ct
            if let cw = ev.payload["contextWindow"]?.intValue, cw > 0 { state.contextWindow = cw }
        }

        if ev.type == .user || ev.type == .assistant {
            state.imageSizes.merge(ImageSize.stated(in: ev.payload)) { _, stated in stated }
        }

        // A tool_use/tool_result can sit between the first stderr line and its un-timestamped
        // continuation. Other transcript events are a hard boundary for the pending log.
        if ev.type != .system && ev.type != .toolUse && ev.type != .toolResult {
            lastStderr = nil
            lastToolFailure = nil
        }

        // A sub-agent's own events fold into the list kept for the Agent call that started it, not
        // into the conversation — see `TranscriptState.subagentItems`.
        if Self.subagentEventTypes.contains(ev.type), let parent = str(ev, "parentToolUseId"), !parent.isEmpty {
            applySubagent(ev, parent: parent)
            return
        }

        switch ev.type {
        case .textDelta:      appendAssistantDelta(str(ev, "delta") ?? str(ev, "text") ?? "", ts: ev.ts)
        case .assistant:      finalizeAssistant(str(ev, "text") ?? str(ev, "content") ?? "", seq: ev.seq,
                                              turnId: ev.turnId, ts: ev.ts,
                                              translation: ReplyTranslation.parse(ev.payload["translation"]))
        case .thinkingDelta:  appendThinkingDelta(str(ev, "delta") ?? str(ev, "text") ?? "", ts: ev.ts)
        case .thinking:       finalizeThinking(str(ev, "text") ?? "", seq: ev.seq, ts: ev.ts,
                                               thinkingMs: ev.payload["thinkingMs"]?.intValue)
        case .toolUse:        openTool(ev)
        case .toolOutput:     applyToolOutput(ev)
        case .toolResult:     closeTool(ev)
        // A suggestion arrives after its own turn's turn_end, so a later turn_end or user event is
        // something newer than what it guessed at.
        case .turnEnd:        clearPromptSuggestion(); endTurn(ev); turnTranslated = false
        case .user:           clearPromptSuggestion(); appendUser(ev)
        case .promptSuggestion:
            state.promptSuggestion = nonEmpty(str(ev, "text")?.trimmingCharacters(in: .whitespacesAndNewlines))
            state.promptSuggestionSeq = state.promptSuggestion == nil ? nil : ev.seq
            state.promptSuggestionTranslation = state.promptSuggestion == nil ? nil
                : ReplyTranslation.parse(ev.payload["translation"])
        case .translation:    applyTranslation(ev)
        case .userDelivery:   applyUserDelivery(ev)
        case .interrupt:      appendInterrupt(seq: ev.seq, runnerRestart: Self.cutByRunnerRestart(ev),
                                              runnerUpdate: Self.cutByRunnerUpdate(ev), ts: ev.ts)
        case .error:          appendError(ev)
        case .approvalRequest:  upsertApproval(ev)
        case .approvalResolved: resolveApproval(ev)
        // A REST re-fetch order handled by ConsoleModel, not transcript content.
        case .queuedTurnsChanged: break
        case .backgroundTask:   upsertBackground(ev)
        case .backgroundOutput: applyBackgroundOutput(ev)
        case .taskProgress:     applyTaskProgress(ev)
        case .status, .result:  applyStatus(ev)
        case .system:
            if str(ev, "subtype") == "resumed" {
                clearLiveToolOutputsAtBoundary()
                lastStderr = nil
                lastToolFailure = nil
                // A new engine run: as on web, a diagnostic it reports again starts a row of its own.
                diagnosticSeen.removeAll()
            }
            // A deliberate heads-up (see `TranscriptItem.notice`) — the turn itself was fine. Never
            // sent beside stderr; if it ever were, it wins, as on web. Legacy temporary secret notices fold.
            if let item = mainCheckoutNotice(ev) {
                state.items.append(.mainCheckout(item))
            } else if let line = engineSwitchLine(ev) {
                state.items.append(.engineSwitch(line))
            } else if let notice = nonEmpty(str(ev, "notice")) {
                if legacy {
                    let previous = legacyWithheld
                    let count = (previous?.count ?? 0) + 1
                    let message = OrbitL10n(.en).t(OrbitL10n.Sessions.transcriptDiffsWithheld, ["count": .number(count)])
                    if previous != nil, let last = state.items.last, case .notice(let id, _, _, let prevTs) = last {
                        state.items[state.items.count - 1] = .notice(id: id, message: message, accountSwitch: false, ts: ev.ts ?? prevTs)
                    } else {
                        state.items.append(.notice(id: nextID(), message: message, accountSwitch: false, ts: ev.ts))
                    }
                    legacyWithheld = (count, ev.turnId)
                } else {
                    let kind = str(ev, "noticeKind")
                    let stepsIncomplete = kind == TranscriptNotice.stepsIncompleteKind
                    state.items.append(.notice(id: nextID(),
                                               message: stepsIncomplete ? TranscriptNotice.stepsIncomplete : notice,
                                               accountSwitch: kind == "pool-member-switched" || stepsIncomplete,
                                               ts: ev.ts))
                }
            } else if let diagnostic = recoverableDiagnostic(ev) {
                // Current runners attach impact metadata to known startup/auxiliary failures. Keep
                // a recoverable diagnostic as a calm row of its own kind on native too; an
                // unclassified stderr line still follows appendEngineStderr and remains an error.
                appendDiagnostic(diagnostic, ts: ev.ts)
                lastStderr = nil
                lastToolFailure = nil
            } else {
                appendEngineStderr(ev)
            }
        // An order to the consume loop, not transcript content: it can't re-fetch anything from
        // in here, so it acts on `resetForResync()` + a fresh tail page (see `ConsoleModel.run()`).
        case .resync:           break
        case .unknown:          break          // lifecycle noise — no transcript item
        }
    }

    /// The line of a session that changed engine. One naming an engine this app doesn't know is nil, so its
    /// `notice` sentence still shows as a plain notice row (web parity).
    private mutating func engineSwitchLine(_ ev: RunEvent) -> EngineSwitchLine? {
        guard str(ev, "noticeKind") == EngineSwitchLine.noticeKind,
              let from = str(ev, "fromEngine"), ProviderEngines.isEngine(from),
              let to = str(ev, "toEngine"), ProviderEngines.isEngine(to) else { return nil }
        return EngineSwitchLine(id: nextID(), from: from, to: to, model: nonEmpty(str(ev, "model")), ts: ev.ts)
    }

    /// A main checkout card or result line (contract §7), by the event's `noticeKind`. A payload that
    /// doesn't decode is nil, so its `notice` sentence still shows as a plain notice row.
    private mutating func mainCheckoutNotice(_ ev: RunEvent) -> MainCheckoutNoticeItem? {
        let kind = str(ev, "noticeKind")
        guard kind == MainCheckoutNoticeItem.changedKind || kind == MainCheckoutNoticeItem.resultKind,
              let data = try? JSONEncoder().encode(ev.payload) else { return nil }
        let notice = str(ev, "notice") ?? ""
        if kind == MainCheckoutNoticeItem.changedKind {
            guard let changed = try? JSONDecoder().decode(MainCheckoutChangedNotice.self, from: data) else { return nil }
            return MainCheckoutNoticeItem(id: nextID(), seq: ev.seq, notice: notice, changed: changed, ts: ev.ts)
        }
        struct Envelope: Decodable { let result: MainCheckoutActionResult; let retry: MainCheckoutRetry? }
        guard let envelope = try? JSONDecoder().decode(Envelope.self, from: data) else { return nil }
        return MainCheckoutNoticeItem(id: nextID(), seq: ev.seq, notice: notice, result: envelope.result,
                                    retry: envelope.retry)
    }

    /// Read a structured diagnostic that is explicitly recoverable/degraded: its label, the logged
    /// line, and the key its repeats fold on. The runner keeps the raw stderr alongside this metadata
    /// for older clients, so malformed or unknown diagnostics deliberately return nil and retain the
    /// old error path. An event stored before the runner sent the metadata is read through
    /// `EngineStderr.legacyRecoverableDiagnostic`, as on web.
    private func recoverableDiagnostic(_ ev: RunEvent) -> (label: String, message: String, key: String,
                                                          component: String?, code: String?)? {
        guard let rawMessage = str(ev, "stderr") else { return nil }
        let message = EngineStderr.clean(rawMessage)
        guard !message.isEmpty else { return nil }
        let raw: [String: JSONValue]
        if case .object(let diagnostic)? = ev.payload["diagnostic"] {
            raw = diagnostic
        } else if let legacy = EngineStderr.legacyRecoverableDiagnostic(message) {
            raw = legacy
        } else {
            return nil
        }
        let string = { (key: String) -> String? in
            guard case .string(let value)? = raw[key] else { return nil }
            let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : trimmed
        }
        let impact = string("impact")?.lowercased()
        let severity = string("severity")?.lowercased()
        let recoverable = raw["recoverable"]?.boolValue
        guard recoverable == true || severity == "warn" || severity == "warning" ||
                ["recoverable", "degraded", "warning", "warn", "non-fatal", "nonfatal"].contains(impact) else {
            return nil
        }
        let phase = string("phase").map { $0 == "startup" ? OrbitL10n(.en).t(OrbitL10n.Sessions.transcriptDiagnosticStartup) : $0 }
        let component = string("component")
        let code = string("code")
        let label = [phase, component, code].compactMap { $0 }.joined(separator: " · ")
        let key = EngineStderr.diagnosticFoldKey(
            component: component, phase: string("phase"), severity: string("severity"),
            impact: string("impact"), recoverable: recoverable, code: code,
            message: string("message") ?? message)
        return (label: label, message: message, key: key, component: component, code: code)
    }

    /// A recoverable diagnostic's `.diagnostic` row. A repeat bumps the first row's count instead of
    /// taking a row of its own, as a repeated stderr line does (web parity: `structuredDiagnostic`).
    private mutating func appendDiagnostic(_ diagnostic: (label: String, message: String, key: String,
                                                         component: String?, code: String?), ts: String? = nil) {
        if let id = diagnosticSeen[diagnostic.key],
           let i = state.items.firstIndex(where: { $0.id == id }),
           case .diagnostic(var row) = state.items[i] {
            row.repeats += 1
            state.items[i] = .diagnostic(row)
            return
        }
        let id = nextID()
        diagnosticSeen[diagnostic.key] = id
        state.items.append(.diagnostic(DiagnosticNotice(id: id, label: diagnostic.label,
                                                        text: EngineStderr.logText(diagnostic.message),
                                                        message: diagnostic.message,
                                                        component: diagnostic.component,
                                                        code: diagnostic.code,
                                                        ts: ts)))
    }

    /// Drop the loaded transcript window so a tail page can re-seed it from scratch — the reducer
    /// half of the server's `resync` order (see `RunEventType.resync`).
    ///
    /// Everything that makes this window a *position* in the history goes: the folded items, the
    /// dedup set, both cursors, and the open-bubble marks (a bubble left open here would swallow
    /// the first deltas of the re-seeded window). What survives is the state the transcript stream
    /// doesn't own and other paths re-seed on the same reconnect — pending approvals, the
    /// background tray, the composer's queued sends and the accepted head waiting on its echo, the
    /// run status and the context gauge —
    /// because clearing those would blank live UI the re-seed cannot restore. Web's `reseed`
    /// draws the same line: it resets `events`/`seen`/`oldestSeq`/`lastSeq` and nothing else.
    /// The window is about to be filled by a cursor-less stream replay rather than a page: let its
    /// first durable event set the older edge (see `replaySetsOlderEdge`).
    public mutating func expectReplayToSetOlderEdge() {
        replaySetsOlderEdge = true
    }

    /// A restored snapshot whose window does not start at the session's first event but says nothing
    /// older exists was written by the replay path above before it set the edge: read it as having
    /// older history, which one page fetch settles.
    public mutating func reopenUnsettledOlderEdge() {
        if !state.hasMoreOlder, let oldest = state.oldestSeq, oldest > 1 { state.hasMoreOlder = true }
    }

    /// What becomes of the loaded window when the stream cannot resume it: the server's `resync`, or
    /// a reconnect's catch-up that spent its budget short of the tail (web parity: `replaceWindow` in
    /// useSessionStream.ts; Android `ReadingWindow.live`).
    ///
    /// A reader following the tail gets a fresh tail page: the window is dropped (`resetForResync`)
    /// and nil comes back, for the caller to seed it. A reader who has scrolled up keeps the window.
    /// Swapping it then moved whatever they were reading out from under them, to wherever the new
    /// page put the same scroll position. Its rows stay exactly as they are and its bottom becomes a
    /// gap, as in a window opened at a record (`applyRecordPage`). The seq that comes back is where
    /// the gap starts, the `after=` cursor the caller pages forward from. An empty window has nothing
    /// to keep and is always reset.
    public mutating func replaceWindow(readerAtTail: Bool) -> Int? {
        guard !readerAtTail, state.maxSeq > 0 else {
            resetForResync()
            return nil
        }
        return state.maxSeq
    }

    public mutating func resetForResync() {
        replaySetsOlderEdge = false
        // Retire any running shell before discarding its card. Otherwise a delayed notification
        // from the spent stream could be cached as an apparent output-before-tool_use after reseed.
        clearLiveToolOutputsAtBoundary()
        legacyWithheld = nil
        state.items = []
        // The tray's steers are rows of the window too: the new one's events hold again every steer
        // still unread, and the one from a dropped window whose read receipt the new window does not
        // reach would otherwise say "Waiting to be read" for good (web rebuilds its tray from its events).
        state.unreadSteers = []
        heldAt.removeAll()
        strayDeliveries.removeAll()
        state.agentTurnId = nil
        state.agentTurnStartedAt = nil
        state.maxSeq = 0
        state.oldestSeq = nil
        state.hasMoreOlder = false
        seen.removeAll()
        openAssistant = nil
        openThinking = nil
        bgLaunch.removeAll()
        taskLaunch.removeAll()
        stderrSeen.removeAll()
        diagnosticSeen.removeAll()
        lastStderr = nil
        lastToolFailure = nil
        state.subagentItems = [:]
        state.turnEnds = []
        state.markers = []
    }

    /// Fold the tail-first initial page (the newest N persisted events) and record whether older
    /// history remains on the server before it — the cold-open half of tail-first pagination.
    public mutating func applyTailPage(_ page: EventPage) {
        replaySetsOlderEdge = false   // the page says where the edge is
        for ev in page.events { apply(ev) }
        // Page membership itself proves persistence. During a rolling upgrade an older API briefly
        // stored `tool_output` snapshots even though their event kind is live-only; treating those
        // rows as animation (correct) but refusing their seq as a PAGE cursor left maxSeq=0,
        // oldestSeq=nil and hasMoreOlder=true — an unconsumable loading row forever. Keep live
        // ingest semantics strict while using any real historical row to position both HTTP
        // pagination and the follow-on SSE replay. Never accept the live terminal sentinel.
        let bounds = Self.persistedPageBounds(page.events)
        if let low = bounds?.low, state.oldestSeq.map({ low < $0 }) ?? true {
            state.oldestSeq = low
        }
        if let high = bounds?.high, high > state.maxSeq { state.maxSeq = high }
        state.hasMoreOlder = page.hasMore && bounds != nil
        state.markers = TimelineMarker.merge([], with: page.markers, canPageOlder: state.hasMoreOlder)
    }

    /// Take in markers read again for the loaded window, leaving its events alone: a card recorded
    /// after its page was read has its marker on no page the window holds.
    public mutating func adoptMarkers(_ markers: [TimelineMarker]) {
        state.markers = TimelineMarker.merge(state.markers, with: markers, canPageOlder: state.hasMoreOlder,
                                             minSeq: state.hasMoreOlder ? state.oldestSeq : nil)
    }

    /// Make the page around one record the whole window — a link to that record (`SessionRecordLink`).
    ///
    /// The window is re-seeded the way a `resync` re-seeds it, from this page instead of the tail: its
    /// older edge from the page's `before` cursor, exactly as a tail page's `hasMore` sets it. Where
    /// the page stops short of the latest event the window has a gap below it, which the console
    /// tracks (it holds the live stream off until paging down closes it, see `appendNewer`).
    ///
    /// The run status is the one thing a historical page does not get to say: its `status`/`result`
    /// events describe the session as it was then, and the composer reads this status for now. The
    /// status the window already had is kept; the pages that bring the window down to the tail
    /// bring the current one with them.
    public mutating func applyRecordPage(_ page: EventPage) {
        let status = state.status
        resetForResync()
        applyTailPage(EventPage(events: page.events, markers: page.markers, hasMore: page.before != nil,
                                before: page.before, after: page.after, anchor: page.anchor))
        state.status = status
    }

    /// Fold an `after=` page — chronological and newer than everything loaded — onto the end of the
    /// window: how a window opened at a record pages back down to the tail. Its events are newer than
    /// the window by construction, so they fold exactly as the live stream would have folded them.
    /// Like a tail page, a real stored row positions `maxSeq` even when its kind is live-only.
    public mutating func appendNewer(_ page: EventPage) {
        for ev in page.events { apply(ev) }
        if let high = Self.persistedPageBounds(page.events)?.high, high > state.maxSeq {
            state.maxSeq = high
        }
        if !page.markers.isEmpty {
            state.markers = TimelineMarker.merge(state.markers, with: page.markers,
                                                 canPageOlder: state.hasMoreOlder)
        }
    }

    /// Fold a `before=oldestSeq` history page — chronological and strictly older than everything
    /// loaded — in FRONT of the current window: the scroll-up half of tail-first pagination (web
    /// AgentView's `loadOlder`). The page is folded standalone by a sub-reducer, then grafted: its
    /// items are prepended, the dedup set merged, and `oldestSeq` moved back. Only transcript
    /// items graft — the page's status/approval/background side effects are discarded, because the
    /// live window owns that truth (a historical `turn_end` must not clobber a running status, nor
    /// an old background task resurrect the tray). The seam itself is healed the way web's one pass
    /// over its full event array would have folded it: a `tool_result` or a steer's settling
    /// `user_delivery` this window could not place (`strayResults`, `strayDeliveries`) is taken up by
    /// the page holding its call or its steer.
    public mutating func prependOlder(_ page: EventPage) {
        // An empty page means the cursor can't advance: stop the affordance regardless of
        // `hasMore`, or the load-earlier row would spin forever re-fetching nothing.
        let bounds = Self.persistedPageBounds(page.events)
        state.hasMoreOlder = page.hasMore && bounds != nil
        // Move the low-water cursor to the page's first persisted event — even when every event is
        // live-only legacy pollution or already folded — so a retry pages onward instead of
        // refetching the same window forever (web parity: `oldestSeqRef` moves unconditionally).
        if let low = bounds?.low, state.oldestSeq.map({ low < $0 }) ?? true {
            state.oldestSeq = low
        }
        if !page.markers.isEmpty {
            state.markers = TimelineMarker.merge(page.markers, with: state.markers,
                                                 canPageOlder: state.hasMoreOlder)
        }
        // Only durable events build history (the live-only types fold to side effects discarded
        // below anyway), and pages are disjoint by construction (`before` is exclusive) — but
        // never re-fold a seq this reducer already applied.
        let fresh = page.events.filter { $0.type.isDurable && $0.seq > 0 && !seen.contains($0.seq) }
        guard !fresh.isEmpty else { return }
        var sub = TranscriptReducer()
        sub.idPrefix = "o\(fresh[0].seq)-"   // per-page id namespace: see `idPrefix`
        for ev in fresh { sub.apply(ev) }
        // The results this window could not match, for calls this page opened: they came later, so
        // they settle those calls now, as they would have in one pass.
        if !strayResults.isEmpty {
            let open = Set(sub.state.items.compactMap { item -> String? in
                if case .toolCall(let card) = item, card.status == .running { return card.id }
                return nil
            })
            var kept: [RunEvent] = []
            for ev in strayResults {
                if let id = str(ev, "toolUseId") ?? str(ev, "tool_use_id") ?? str(ev, "id"), open.contains(id) {
                    sub.closeTool(ev)
                } else {
                    kept.append(ev)
                }
            }
            strayResults = kept
        }
        sub.flushStreaming()   // close anything left open at the page's end (defensive; pages hold no deltas)
        // The page's steers it saw no settling delivery for. One this window saw settle is drawn in the
        // window, where it was read; one nothing loaded says anything about is drawn where it was
        // sent, as history always was.
        var pageItems = sub.state.items
        var drawnAtSend = 0
        let held = sub.state.unreadSteers.sorted { (sub.heldAt[$0.turnId ?? ""] ?? .max) < (sub.heldAt[$1.turnId ?? ""] ?? .max) }
        for steer in held {
            var bubble = steer
            if let turnId = bubble.turnId, let settled = strayDeliveries.removeValue(forKey: turnId) {
                bubble.delivery = settled.delivery
                bubble.undelivered = settled.delivery == "failed"
                let at = state.items.firstIndex { (Self.durableSeq($0) ?? 0) > settled.seq } ?? state.items.count
                state.items.insert(.user(bubble), at: at)
                if let o = openAssistant, o >= at { openAssistant = o + 1 }
                if let o = openThinking, o >= at { openThinking = o + 1 }
            } else {
                let sent = sub.heldAt[bubble.turnId ?? ""] ?? pageItems.count
                pageItems.insert(.user(bubble), at: min(sent + drawnAtSend, pageItems.count))
                drawnAtSend += 1
            }
        }
        state.items = pageItems + state.items
        // A sub-agent's list grafts the same way, key by key — the page is older, so its part goes
        // first. Keyed by the Agent call's id, a call and its work may straddle two pages and still
        // meet. What an older page's ends said about a task is kept only where the live window has
        // nothing newer.
        for (parent, older) in sub.state.subagentItems {
            state.subagentItems[parent] = older + (state.subagentItems[parent] ?? [])
        }
        // A sub-agent's results this window could not match settle the calls the page brought; the
        // rest wait for a later page again.
        let pendingSubagentResults = straySubagentResults
        straySubagentResults = []
        for ev in pendingSubagentResults {
            if let parent = str(ev, "parentToolUseId") { applySubagent(ev, parent: parent) }
        }
        for (id, progress) in sub.state.taskProgress where state.taskProgress[id] == nil {
            state.taskProgress[id] = progress
        }
        state.turnEnds = sub.state.turnEnds + state.turnEnds
        // The page is older: a size the window already states wins.
        state.imageSizes.merge(sub.state.imageSizes) { window, _ in window }
        seen.formUnion(sub.seen)
        // The open-bubble cursors are item INDICES — shift them past the prepended rows, or the
        // next live delta would stream into an old bubble. (`maxSeq` keeps the parent's — the
        // page is older by construction; the low-water cursor already moved above.)
        if let i = openAssistant { openAssistant = i + pageItems.count }
        if let i = openThinking { openThinking = i + pageItems.count }
    }

    /// Bounds of real database rows in a historical page. Seq 0 is reserved for live-only nudges;
    /// the JS-safe terminal sentinel is a live broadcast wearing a durable event type. Neither can
    /// position a persisted page even if a malformed server response includes it.
    private static func persistedPageBounds(_ events: [RunEvent]) -> (low: Int, high: Int)? {
        let seqs = events.lazy.map(\.seq).filter { $0 > 0 && $0 != RunEvent.sentinelSeq }
        guard let low = seqs.min(), let high = seqs.max() else { return nil }
        return (low, high)
    }

    /// Cap the in-memory window: drop the oldest items until only the newest `maxItems` remain, and
    /// move the history cursor onto the boundary so what was dropped reads as ordinary server-side
    /// history — the scroll-up path (`prependOlder`) pages it straight back.
    ///
    /// Why there is a cap at all: `state.items` used to only grow, and a session watched all the way
    /// through fed three separate symptoms at once, each linear in the item count — snapshot write
    /// amplification, `TranscriptRows.build` cost, and resident memory
    /// (docs/ios-perf-baseline.md §3.3 / §6 / §7).
    ///
    /// Three things move together, or the reader sees a hole:
    ///  - `state.oldestSeq` now means "the oldest seq still in memory". It is the `before=` cursor
    ///    either way, and it has to name a row that survived — so the split is pushed forward to the
    ///    first item carrying a durable seq of its own.
    ///  - `state.hasMoreOlder` is forced true: whatever the last page said, there IS history before
    ///    this window now, because we just dropped some of it ourselves.
    ///  - the trimmed seqs leave `seen`. This is the part that is easy to get backwards. Keeping
    ///    them looks like duplicate protection, but `prependOlder` filters its page against `seen`
    ///    and returns early when nothing is fresh — *after* moving `oldestSeq` back — so a
    ///    paged-back trimmed region would be skipped wholesale: precisely the hole this avoids.
    ///    Dropping them is safe from both directions: a page fetched `before=oldestSeq` can only
    ///    carry seqs below the cut (an overlap at or above it is still in `seen`, so still deduped),
    ///    and the live stream resumes from `maxSeq`, far above the cut, so a trimmed seq can never
    ///    arrive there twice.
    ///
    /// `slack` is hysteresis: nothing is dropped until the window passes `maxItems + slack`, so a
    /// streaming session trims once per `slack` new items instead of on every published snapshot.
    /// Returns whether anything was dropped.
    @discardableResult
    public mutating func trimOlder(keeping maxItems: Int, slack: Int = 0) -> Bool {
        guard maxItems > 0, state.items.count > maxItems + max(0, slack) else { return false }
        var split = state.items.count - maxItems
        // Not every row carries a seq (a user bubble, an error line, a locally-minted tool card at
        // seq 0), and the cursor must land on one that is still on screen — walk forward to the
        // first that does rather than guess at a cursor.
        while split < state.items.count, Self.durableSeq(state.items[split]) == nil { split += 1 }
        // Never cut into — or past — a bubble still being streamed into: both open cursors are item
        // INDICES, and that bubble is what the next delta appends to.
        let openFloor = min(openAssistant ?? Int.max, openThinking ?? Int.max)
        guard split > 0, split < state.items.count, split <= openFloor,
              let newOldest = Self.durableSeq(state.items[split]) else { return false }

        state.items.removeFirst(split)
        if let i = openAssistant { openAssistant = i - split }
        if let i = openThinking { openThinking = i - split }
        state.oldestSeq = newOldest
        state.hasMoreOlder = true
        seen = seen.filter { $0 >= newOldest }
        trimSubagentItems(below: newOldest)
        // A paged-back cut brings its ends and markers back with its messages.
        state.turnEnds.removeAll { $0.seq < newOldest }
        state.markers = TimelineMarker.merge(state.markers, with: [],
                                             canPageOlder: true, minSeq: newOldest)
        return true
    }

    /// The same cut, applied to what sub-agents did: what is older than the window's new oldest seq
    /// goes, and paging back brings it in again exactly like the conversation's own rows. Cut by seq,
    /// not by whether the Agent call survived — a background agent works on long after its call, and
    /// dropping the newer part of its work with the call would lose it for good (those seqs stay in
    /// `seen`, so no page would bring them back).
    private mutating func trimSubagentItems(below cut: Int) {
        guard !state.subagentItems.isEmpty else { return }
        for (parent, list) in state.subagentItems {
            // Cut where the conversation is cut: at the first row whose own event is inside the
            // window. A row with no seq of its own (an error line) goes with what came before it.
            if let first = list.firstIndex(where: { (Self.durableSeq($0) ?? -1) >= cut }) {
                if first > 0 { state.subagentItems[parent] = Array(list[first...]) }
            } else {
                state.subagentItems[parent] = nil
            }
        }
    }

    /// The seq a retained item can pin the history cursor to: the event that PRODUCED the row, so a
    /// tool card answers with its call rather than its result. nil where a row has no durable event
    /// of its own (a user bubble, an error line) or was minted locally (seq 0).
    private static func durableSeq(_ item: TranscriptItem) -> Int? {
        let seq: Int?
        switch item {
        case .assistant(let b):         seq = b.seq
        case .thinking(let b):          seq = b.seq
        case .toolCall(let c):          seq = c.inputSeq
        case .interrupt(_, let s, _, _, _): seq = s
        case .autoRetry(let n):         seq = n.seq
        case .orbitModelsStop(let n):   seq = n.seq
        case .user, .error, .authError: seq = nil
        case .notice, .diagnostic, .engineSwitch: seq = nil
        case .mainCheckout(let m):      seq = m.seq
        }
        return (seq ?? 0) > 0 ? seq : nil
    }

    /// Show a user bubble immediately on send, before the server's `user` event echoes back.
    /// Reconciled by the server `turnId` (tagged via `setOptimisticTurnId` once POST /turns
    /// returns) — or by `clientTurnId` if the server ever echoes it — when that durable event arrives.
    ///
    /// A `queued` send (a turn is already in flight) is held in `state.queued`, NOT appended to
    /// `items`: the running turn is still streaming into `items`, so an inline bubble would be
    /// sandwiched mid-reply — its continued `text_delta`/tool output would land after it. Rendered
    /// after the transcript and reconciled out of the queue by `appendUser` once the runner leases
    /// it. An idle send has no in-flight output to split, so it goes straight into `items`.
    public mutating func addOptimisticUser(clientTurnId: String, text: String,
                                           attachments: [TurnAttachment] = [], queued: Bool = false,
                                           shell: Bool = false) {
        let bubble = UserBubble(id: nextID(), text: text, attachments: attachments,
                                clientTurnId: clientTurnId, turnId: nil, pending: true, queued: queued,
                                shell: shell)
        if queued {
            state.queued.append(bubble)
        } else {
            flushStreaming()
            state.items.append(.user(bubble))
        }
    }

    /// Tag the optimistic bubble (found by its `clientTurnId`) with the server-assigned `turnId`
    /// from the POST /turns (or /resume) response. The durable `user` event echoes `turnId`, not
    /// `clientTurnId`, so without this tag it wouldn't reconcile and the bubble would duplicate.
    /// No-op if the bubble was already reconciled (no longer pending) or never added.
    ///
    /// `steer` is the same response's verdict on what this message actually became: the server
    /// files a message sent while a turn is running into that turn instead of queueing it behind
    /// it. It is authoritative over the send's own guess — that guess is read off a status the
    /// stream may not have caught up with, while the server decided this under the Session row
    /// lock — so a bubble that says "Queued" here stops saying it, and trades the queue's Cancel
    /// for a steer's own Withdraw (`SteerDelivery.offersWithdraw`).
    ///
    /// `placement` is the same response's `placement` (`TurnAccepted.placement`), and moves the
    /// bubble to where the server put it when the send guessed wrong (web parity: the receipt alone
    /// decides inline vs. queued). A send guessed idle that the server `queued` — a turn was in
    /// flight that this end's status had not caught up with — leaves the transcript for the queued
    /// tail, so it reads "Queued" with a Cancel instead of sitting on "Sending…" until its turn comes.
    /// A send guessed queued that the server `accepted` is delivered now and comes inline.
    /// A message held for its translation is the exception: the server answers `queued` for it
    /// whatever is ahead of it, so that word says nothing about its place, and it stays in the
    /// conversation with its chip (web parity: `inPendingTray` leaves out `heldForTranslation`).
    ///
    /// `acceptedAt` stamps a bubble left in the conversation with when the server took it, which it
    /// shows as its time until the echo brings the runner's own (web: `AcceptedUserTurn.acceptedAt`).
    public mutating func setOptimisticTurnId(clientTurnId: String, turnId: String, steer: Bool = false,
                                             translation: TurnTranslation? = nil,
                                             placement: String? = nil, acceptedAt: String? = nil) {
        // A queued send lives in `state.queued`, an idle one in `state.items` — tag whichever holds it.
        // `translation`: the send's answer says the message is being translated (Settings ›
        // Translation), so its bubble wears the "Translating…" chip from the moment it is known.
        if let i = state.queued.firstIndex(where: { $0.clientTurnId == clientTurnId && $0.pending }) {
            state.queued[i].turnId = turnId
            state.queued[i].notSentReason = nil
            if steer { state.queued[i].steer = true }
            if let translation { state.queued[i].translation = translation }
            if placement == "accepted" {
                var b = state.queued.remove(at: i)
                b.queued = false
                if b.ts == nil { b.ts = acceptedAt }
                flushStreaming()
                state.items.append(.user(b))
            }
            return
        }
        guard let i = state.items.firstIndex(where: {
            if case .user(let b) = $0 { return b.clientTurnId == clientTurnId && b.pending }
            return false
        }), case .user(var b) = state.items[i] else { return }
        b.turnId = turnId
        b.notSentReason = nil
        if steer { b.steer = true }
        if let translation { b.translation = translation }
        if placement == "queued", b.translation?.held != true {
            state.items.remove(at: i)
            // The open-bubble cursors are item INDICES: close the gap, as `removeOptimisticUser` does.
            if let o = openAssistant, o > i { openAssistant = o - 1 }
            if let o = openThinking, o > i { openThinking = o - 1 }
            b.queued = true
            state.queued.append(b)
            return
        }
        if b.ts == nil { b.ts = acceptedAt }
        state.items[i] = .user(b)
    }

    /// Drop an optimistic bubble whose words went back into the composer: a `Not sent` one's Put back,
    /// a refusal that has its own card, a send the run that holds the task took (see
    /// `ConsoleModel.send`). Matched by `clientTurnId`, and only while unconfirmed:
    /// a bubble the durable `user` event already reconciled belongs to a turn that DID land — the
    /// response to it was merely lost — and must stay. `undelivered` counts as unconfirmed (the run
    /// ended under a send still retrying its POST), or the composer would hand the text back AND
    /// leave the bubble behind.
    public mutating func removeOptimisticUser(clientTurnId: String) {
        func unconfirmed(_ b: UserBubble) -> Bool { b.pending || b.undelivered }
        state.queued.removeAll { $0.clientTurnId == clientTurnId && unconfirmed($0) }
        guard let i = state.items.firstIndex(where: {
            if case .user(let b) = $0 { return b.clientTurnId == clientTurnId && unconfirmed(b) }
            return false
        }) else { return }
        state.items.remove(at: i)
        // The open-bubble cursors are item INDICES — close the gap left behind, or a delta arriving
        // for a still-streaming turn would land in the wrong bubble (same hazard as `prependPage`).
        if let o = openAssistant, o > i { openAssistant = o - 1 }
        if let o = openThinking, o > i { openThinking = o - 1 }
    }

    /// The send got no answer in time, or a refusal: its bubble stays, `Not sent`, and says why
    /// (web parity: `markNotSent`). Found by `clientTurnId` while the server has not taken it — no
    /// turn id, no echo. A run that settled terminal under it had marked it undelivered; it is the
    /// send's own failure that is true of it now. False when no such bubble is drawn: an echo already
    /// took it (the message did arrive), or it was put back.
    @discardableResult
    public mutating func markNotSent(clientTurnId: String, reason: String) -> Bool {
        func untaken(_ b: UserBubble) -> Bool { b.clientTurnId == clientTurnId && b.turnId == nil && (b.pending || b.undelivered) }
        func mark(_ b: inout UserBubble) {
            b.pending = true
            b.undelivered = false
            b.notSentReason = reason
        }
        if let i = state.queued.firstIndex(where: untaken) {
            mark(&state.queued[i])
            return true
        }
        guard let i = state.items.firstIndex(where: {
            if case .user(let b) = $0 { return untaken(b) }
            return false
        }), case .user(var b) = state.items[i] else { return false }
        mark(&b)
        state.items[i] = .user(b)
        return true
    }

    /// Retry: a `Not sent` bubble is `Sending…` again, the same row, until this attempt's answer.
    public mutating func markSending(clientTurnId: String) {
        if let i = state.queued.firstIndex(where: { $0.clientTurnId == clientTurnId && $0.isNotSent }) {
            state.queued[i].notSentReason = nil
            return
        }
        guard let i = state.items.firstIndex(where: {
            if case .user(let b) = $0 { return b.clientTurnId == clientTurnId && b.isNotSent }
            return false
        }), case .user(var b) = state.items[i] else { return }
        b.notSentReason = nil
        state.items[i] = .user(b)
    }

    /// Draw again a message this end sent that the server has not taken, where nothing draws it: kept
    /// across an app restart (`UnsentSend`), or dropped with a window the stream re-seeded. At the
    /// transcript's end, `Not sent` with `reason` — or `Sending…` with none, for one still on its way.
    /// A no-op where a bubble for it is already drawn.
    public mutating func addUnsentUser(clientTurnId: String, text: String, attachments: [TurnAttachment] = [],
                                       shell: Bool = false, notSentReason: String?) {
        guard drawnUntaken(clientTurnId: clientTurnId) == nil else { return }
        var bubble = UserBubble(id: nextID(), text: text, attachments: attachments,
                                clientTurnId: clientTurnId, turnId: nil, pending: true, shell: shell)
        bubble.notSentReason = notSentReason
        flushStreaming()
        state.items.append(.user(bubble))
    }

    /// Whether the message sent from here under `clientTurnId` is drawn, and if so whether the server
    /// still has not taken it: true while it is `Sending…` or `Not sent` — or marked undelivered by a
    /// run that ended under its POST, which no answer has tagged — false once a turn id or an echo
    /// says the server has it, nil when nothing draws it.
    public func drawnUntaken(clientTurnId: String) -> Bool? {
        let drawn = state.items.compactMap { item -> UserBubble? in
            if case .user(let b) = item { return b }
            return nil
        } + state.queued + state.accepted + state.unreadSteers
        guard let bubble = drawn.first(where: { $0.clientTurnId == clientTurnId }) else { return nil }
        return bubble.turnId == nil && (bubble.pending || bubble.undelivered)
    }

    /// Withdraw a still-queued message locally (the queued bubble's Cancel button). The server-side
    /// `DELETE …/turns/:turnId` is fired by the caller; if the runner already leased it, its durable
    /// `user` event simply lands as a normal transcript row (`appendUser` finds no queue entry to
    /// reconcile, since it's gone by then). Web parity: `setQueued(q ⇒ q.filter(…))`.
    public mutating func removeQueued(id: String) {
        state.queued.removeAll { $0.id == id }
    }

    /// Take down a message the held tag's Cancel withdrew (`HeldCancel`) once the server said yes:
    /// the accepted head another client's listing drew, or this console's own send, still pending
    /// in the conversation with no echo. A turn drawn nowhere is a no-op. Web parity:
    /// `setAcceptedUserTurns(current ⇒ current.filter(…))`.
    public mutating func removeAcceptedTurn(turnId: String) {
        state.accepted.removeAll { $0.turnId == turnId }
        heldAt.removeValue(forKey: turnId)
        guard let i = state.items.firstIndex(where: {
            if case .user(let b) = $0 { return b.turnId == turnId && b.pending }
            return false
        }) else { return }
        state.items.remove(at: i)
        // The open-bubble cursors are item INDICES: close the gap, as `removeOptimisticUser` does.
        if let o = openAssistant, o > i { openAssistant = o - 1 }
        if let o = openThinking, o > i { openThinking = o - 1 }
    }

    /// A queued message the tray's Steer sent into the running turn (`POST …/steer`): a steer now, on
    /// its way into that turn, until the runner's echo takes it over (`appendUser`).
    public mutating func markQueuedSteered(turnId: String) {
        guard let i = state.queued.firstIndex(where: { $0.turnId == turnId }) else { return }
        state.queued[i].steer = true
    }

    /// Take a withdrawn steer off the screen, wherever it is drawn: the transcript, the queued tail
    /// or the accepted head. The runner's `withdrawn` delivery does this for every client watching
    /// (`applyUserDelivery`); the console that asked calls it the moment the server confirms, ahead
    /// of that event, because the words have already gone back to its composer (web parity:
    /// `withdrawnSteers`). A turn drawn nowhere is a no-op, so the two arriving in either order
    /// make one removal. A held message that failed to translate, cancelled, leaves the same way.
    public mutating func removeWithdrawnSteer(turnId: String) {
        state.queued.removeAll { $0.turnId == turnId }
        state.accepted.removeAll { $0.turnId == turnId }
        state.unreadSteers.removeAll { $0.turnId == turnId }
        heldAt.removeValue(forKey: turnId)
        guard let i = state.items.lastIndex(where: {
            if case .user(let b) = $0 { return b.turnId == turnId }
            return false
        }) else { return }
        state.items.remove(at: i)
        // The open-bubble cursors are item INDICES, and a steer lands in the middle of a reply that
        // may still be streaming: close the gap, as `removeOptimisticUser` does.
        if let o = openAssistant, o > i { openAssistant = o - 1 }
        if let o = openThinking, o > i { openThinking = o - 1 }
    }

    /// Reconcile the visible queued tail, and the accepted head, against GET
    /// /sessions/:id/turns?view=active. That endpoint is the durable truth because a turn has no
    /// `user` event until the runner leases it and echoes it.
    ///
    /// `knownBefore` contains only server-backed turn ids captured before the fetch
    /// (`TranscriptState.listedTurnIDs`). A listed row is updated/deduplicated in server order; a
    /// previously-known row now absent was withdrawn on another client, or delivered, and is removed.
    /// Optimistic bubbles without a turn id, plus bubbles created while the request was in flight,
    /// survive a stale snapshot. When the POST and GET cross, an untagged optimistic bubble is adopted
    /// by matching its content + attachment ids.
    ///
    /// The row placed `accepted` is no longer the queue's: it goes to `state.accepted`, drawn where its
    /// echo will land and with no Cancel, and keeps the bubble that drew it while it waited — a turn
    /// moving up to the head of the queue is the same row the whole way to its echo. Web parity:
    /// `reconcileAcceptedUserTurnSnapshot` beside `reconcileQueuedTurnSnapshot`.
    public mutating func reconcileQueuedTurns(_ turns: [QueuedTurnInfo], knownBefore: Set<String>) {
        // A message drawn in the conversation that the listing now has waiting behind another turn
        // goes to the queue first, and is matched there below like any queued row: one sent while it
        // was held for its translation stays in the conversation, and is queued once translated if a
        // turn is ahead of it (web parity: the snapshot re-places it, and `inPendingTray` takes it).
        let waiting = Set(turns.filter {
            !$0.isAccepted && $0.delivery == nil && $0.turnTranslation?.held != true
                && !SteerDelivery.isSteerKind($0.kind)
        }.map(\.turnId))
        var leaving: [UserBubble] = []
        for i in state.items.indices.reversed() {
            guard case .user(var b) = state.items[i], b.pending, !b.steer, !b.undelivered,
                  let id = b.turnId, waiting.contains(id) else { continue }
            state.items.remove(at: i)
            // The open-bubble cursors are item INDICES: close the gap, as `removeOptimisticUser` does.
            if let o = openAssistant, o > i { openAssistant = o - 1 }
            if let o = openThinking, o > i { openThinking = o - 1 }
            b.queued = true
            leaving.insert(b, at: 0)
        }
        state.queued += leaving
        // A message held for its translation that stays in the conversation is skipped below as if
        // echoed, so its chip and translated body follow the listing here: translated while it waits
        // for a runner slot, it drops "Translating…" and adopts the agent-language `content` so
        // bilingual and "Show original" do not repeat the owner's original words until the echo comes.
        let listedTranslation = Dictionary(turns.compactMap { t in t.turnTranslation.map { (t.turnId, (t.content, $0)) } },
                                           uniquingKeysWith: { _, last in last })
        for i in state.items.indices {
            guard case .user(var b) = state.items[i], b.pending, let id = b.turnId,
                  let (content, translation) = listedTranslation[id] else { continue }
            let nextText = translation.state == .done && !content.isEmpty ? content : b.text
            guard b.translation != translation || b.text != nextText else { continue }
            b.translation = translation
            b.text = nextText
            state.items[i] = .user(b)
        }
        // Every row the tail drew before this listing, the accepted head's first — matched below
        // whichever of the two a turn has moved between.
        let previous = state.accepted + state.queued
        let previouslyAccepted = state.accepted.count
        let transcriptTurns = state.items.compactMap { item -> UserBubble? in
            guard case .user(let bubble) = item else { return nil }
            return bubble
        }
        // A durable receipt for a steer still in the tray settles it: the engine never read it, or
        // nobody can say, and no runner event will come to say so (web parity:
        // `transcriptEventsWithDurableDeliveryReceipts`).
        for turn in turns {
            guard let receipt = turn.delivery,
                  let i = state.unreadSteers.firstIndex(where: { $0.turnId == turn.turnId }) else { continue }
            state.unreadSteers[i].delivery = receipt
            settleUnreadSteer(at: i)
        }
        // A steer in the tray has its echo already: it is drawn there, never again in the tail.
        let deliveredTurnIDs = Set(transcriptTurns.compactMap(\.turnId))
            .union(state.unreadSteers.compactMap(\.turnId))
        let listedTurnIDs = Set(turns.map(\.turnId))
        var consumed = Set<Int>()
        var accepted: [UserBubble] = []
        var reconciled: [UserBubble] = []

        // The REST query may have read a row just before the runner leased it, then arrive after
        // that turn's durable `user` event. Never resurrect such a stale row below the transcript.
        for turn in turns where !deliveredTurnIDs.contains(turn.turnId) {
            // The receipt for a message written into the running turn that never made it: a steer
            // that is over, no turn of the queue's. Drawn after everything still waiting, below.
            if turn.delivery != nil { continue }
            // The platform's ask for a coordinator's handoff note: drawn only as the handoff's own row
            // (board 02 ②), never as a queued bubble or an accepted head (web parity:
            // `queuedTurnsOutsideTranscript`; Android `queuedTail`, `acceptedHeads`).
            if CoordinatorContextActions.isHandoffPrompt(turn.content) { continue }
            let incomingAttachments = turn.attachments?.map {
                TurnAttachment(id: $0.id, mime: $0.mimeType, name: $0.name)
            }
            let incomingAttachmentIDs = incomingAttachments?.map(\.id)
            func untaggedSend(_ bubble: UserBubble) -> Bool {
                guard bubble.turnId == nil, bubble.pending, bubble.text == turn.content else { return false }
                return incomingAttachmentIDs == nil || bubble.attachments.map(\.id) == incomingAttachmentIDs
            }
            // Something already draws this accepted head where its echo will land: an idle send whose
            // POST response has not tagged its bubble yet — the queue nudge every send broadcasts
            // races that response — or nothing is ever to: a `!cmd` has no echo, the runner runs it
            // as a Bash card (web parity: no placeholder for an accepted shell turn).
            if turn.isAccepted, turn.kind == "shell" || transcriptTurns.contains(where: untaggedSend) {
                continue
            }
            let exact = previous.indices.first {
                !consumed.contains($0) && previous[$0].turnId == turn.turnId
            }
            let optimistic = previous.indices.first {
                !consumed.contains($0) && untaggedSend(previous[$0])
            }

            if turn.isAccepted {
                var bubble: UserBubble
                if let i = exact ?? optimistic {
                    consumed.insert(i)
                    bubble = previous[i]
                    bubble.text = turn.content
                    if let incomingAttachments { bubble.attachments = incomingAttachments }
                    bubble.turnId = turn.turnId
                } else {
                    bubble = UserBubble(id: "server-\(turn.turnId)", text: turn.content,
                                        attachments: incomingAttachments ?? [], turnId: turn.turnId,
                                        pending: true)
                }
                // Still waiting on its echo, but no longer on the queue: neither "Queued" nor
                // withdrawable — the runner has it. Stamped with when it was filed until the echo
                // brings the runner's own clock (web: `acceptedAt`).
                bubble.pending = true
                bubble.queued = false
                bubble.steer = false
                bubble.undelivered = false
                bubble.ts = turn.createdAt ?? bubble.ts
                // The cards the echo will carry, so the placeholder is the card it is replaced by.
                bubble.cards = turn.cards
                bubble.translation = turn.turnTranslation
                bubble.authoredByOrbit = turn.authoredByOrbit == true
                bubble.opening = turn.opening == true
                accepted.append(bubble)
                continue
            }

            if let i = exact ?? optimistic {
                consumed.insert(i)
                var bubble = previous[i]
                bubble.text = turn.content
                if let incomingAttachments { bubble.attachments = incomingAttachments }
                bubble.turnId = turn.turnId
                bubble.pending = true
                bubble.queued = true
                bubble.undelivered = false
                // The server's kind, so a reopened console can still tell the message waiting for
                // its turn from the one being written into the turn in progress — and a `!cmd`.
                bubble.steer = SteerDelivery.isSteerKind(turn.kind)
                bubble.shell = turn.kind == "shell"
                // Every card the projection carried — an exception item's delivery, the owner's answer
                // handed to the coordinator, a run's brief, a project's start, another session's
                // message, the outcomes a reply hands back, a confirmation review's two turns: the
                // console draws the card the moment the turn is
                // queued, the one its echo will be drawn as, where without it the tail would draw
                // words written for the agent as a message the reader sent (web parity: the queue
                // tail reads `q.openItemDelivery`, `q.sessionMessage` …). One value for both rows
                // here, so a card cannot reach one and miss the other.
                bubble.cards = turn.cards
                bubble.translation = turn.turnTranslation
                bubble.authoredByOrbit = turn.authoredByOrbit == true
                // A held opening is listed as queued: its failed line offers no Cancel.
                bubble.opening = turn.opening == true
                reconciled.append(bubble)
            } else {
                var bubble = UserBubble(id: "server-\(turn.turnId)", text: turn.content,
                                        attachments: incomingAttachments ?? [], turnId: turn.turnId,
                                        pending: true, queued: true,
                                        steer: SteerDelivery.isSteerKind(turn.kind),
                                        authoredByOrbit: turn.authoredByOrbit == true,
                                        shell: turn.kind == "shell")
                bubble.cards = turn.cards
                bubble.translation = turn.turnTranslation
                bubble.opening = turn.opening == true
                reconciled.append(bubble)
            }
        }

        // Preserve local work the REST snapshot cannot safely disprove: an untagged optimistic send,
        // or a server-backed bubble that arrived after this particular fetch began. Everything that
        // was already known to the server and is now absent has been cancelled/leased elsewhere, and
        // a turn the listing names but left out of the tail above is the listing's to say.
        for i in previous.indices where !consumed.contains(i) {
            let bubble = previous[i]
            if let turnId = bubble.turnId,
               knownBefore.contains(turnId) || deliveredTurnIDs.contains(turnId)
                   || listedTurnIDs.contains(turnId) { continue }
            if i < previouslyAccepted {
                accepted.append(bubble)
            } else {
                reconciled.append(bubble)
            }
        }
        // The reader's own messages only the server's receipt says did not land — refused or
        // stranded before any runner echoed them — at the end of the tail, after everything still
        // waiting: nothing else will ever draw one, and it is the one record of what was typed (web
        // parity: `queuedTurnsOutsideTranscript` and `QueuedTurnMeta`). Not one the conversation or
        // the tray holds, read after the receipts above settled theirs: its echo says how it came
        // out. Not one Orbit filed, which stays out of sight as it always has.
        let echoed = Set(state.items.compactMap { item -> String? in
            if case .user(let b) = item { return b.turnId }
            return nil
        }).union(state.unreadSteers.compactMap(\.turnId))
        for turn in turns where turn.delivery != nil && !echoed.contains(turn.turnId) {
            // The placeholder a runner's report already marked undelivered keeps its row.
            var bubble = previous.first { $0.turnId == turn.turnId }
                ?? UserBubble(id: "receipt-\(turn.turnId)", text: turn.content, pending: false)
            bubble.text = turn.content
            if let attachments = turn.attachments {
                bubble.attachments = attachments.map { TurnAttachment(id: $0.id, mime: $0.mimeType, name: $0.name) }
            }
            bubble.turnId = turn.turnId
            bubble.ts = turn.createdAt ?? bubble.ts
            bubble.pending = false
            bubble.queued = false
            bubble.steer = SteerDelivery.isSteerKind(turn.kind)
            bubble.shell = turn.kind == "shell"
            bubble.cards = turn.cards
            bubble.translation = turn.turnTranslation
            bubble.authoredByOrbit = turn.authoredByOrbit == true
            bubble.delivery = turn.delivery
            bubble.undelivered = turn.delivery == "failed"
            bubble.receipt = true
            bubble.deliveryCode = turn.deliveryCode
            bubble.deliveryReason = turn.deliveryReason
            guard SteerDelivery.isReadersOwn(bubble) else { continue }
            reconciled.removeAll { $0.turnId == turn.turnId }
            reconciled.append(bubble)
        }
        state.accepted = accepted
        state.queued = reconciled
    }

    // MARK: - assistant / thinking streaming

    private mutating func appendAssistantDelta(_ delta: String, ts: String? = nil) {
        guard !delta.isEmpty else { return }
        if let i = openAssistant, case .assistant(var b) = state.items[i] {
            b.streamingText += delta
            if b.ts == nil { b.ts = ts }
            state.items[i] = .assistant(b)
        } else {
            state.items.append(.assistant(AssistantBubble(id: nextID(), text: "", streamingText: delta,
                                                          seq: nil, turnId: nil, ts: ts)))
            openAssistant = state.items.count - 1
        }
    }

    private mutating func finalizeAssistant(_ full: String, seq: Int, turnId: String?,
                                           ts: String? = nil, translation: ReplyTranslation? = nil) {
        // Every branch below leaves a row — a reply, an error line, or a card — so the turn has
        // spoken for itself either way, and `endTurn` needn't speak for it.
        turnAccountedFor = true
        // Three failures arrive as an ordinary assistant reply — an expired sign-in, a spent quota
        // or an unreachable provider, and an outright API error — with a `success` result, so
        // nothing upstream treats the turn as failed. Rendered verbatim they read as the agent
        // answering "API Error: 529". Raise each as the row that says what it is instead: a remedy
        // the user can act on, a pause that fixes itself, or a plain error line (web parity: the
        // `assistant` case's classification ladder, in this same order — the specific readings
        // come first, and an API error we cannot place is one a re-send would reproduce).
        //
        // Classify the text the turn actually ends with: an `assistant` event carrying no text of
        // its own finalizes whatever streamed into the open bubble.
        var streamed = ""
        if let i = openAssistant, case .assistant(let b) = state.items[i] { streamed = b.streamingText }
        let settled = full.isEmpty ? streamed : full
        if EngineAuth.isAuthErrorText(settled) {
            dropOpenAssistant()
            appendAuthError(settled, seq: seq, ts: ts)
            return
        }
        if EngineErrors.isUsageLimitErrorText(settled) {
            dropOpenAssistant()
            appendAutoRetry(settled, variant: .quota, seq: seq, ts: ts)
            return
        }
        if EngineErrors.isRetryableApiErrorText(settled) {
            dropOpenAssistant()
            appendAutoRetry(settled, variant: .apiError, seq: seq, ts: ts)
            return
        }
        if EngineErrors.isApiErrorText(settled) {
            dropOpenAssistant()
            state.items.append(.error(id: nextID(), message: settled, ts: ts))
            return
        }
        // Already in the owner's language: the translation is the reply, so draw the reply alone.
        let shown = { (text: String) in translation?.unchanged(from: text) == true ? nil : translation }
        if let i = openAssistant, case .assistant(var b) = state.items[i] {
            b.text = full.isEmpty ? b.streamingText : full
            b.streamingText = ""
            b.seq = seq
            b.turnId = turnId ?? b.turnId
            if ts != nil { b.ts = ts }
            b.translation = shown(b.text)
            b.awaitsTranslation = translation == nil && turnTranslated ? true : nil
            state.items[i] = .assistant(b)
        } else {
            state.items.append(.assistant(AssistantBubble(id: nextID(), text: full, streamingText: "",
                                                          seq: seq, turnId: turnId, ts: ts,
                                                          translation: shown(full),
                                                          awaitsTranslation: translation == nil && turnTranslated ? true : nil)))
        }
        openAssistant = nil
    }

    private mutating func clearPromptSuggestion() {
        state.promptSuggestion = nil
        state.promptSuggestionSeq = nil
        state.promptSuggestionTranslation = nil
    }

    /// Settings › Translation: fold a live `translation` event into the reply (or suggestion) it
    /// translates, exactly as a replay would have delivered it. An event outside the loaded window is
    /// dropped: its replay carries the translation.
    private mutating func applyTranslation(_ ev: RunEvent) {
        guard let of = ev.payload["of"]?.intValue, let translation = ReplyTranslation.parse(ev.payload) else { return }
        if state.promptSuggestionSeq == of, state.promptSuggestion != nil {
            state.promptSuggestionTranslation = translation
            return
        }
        guard let i = state.items.lastIndex(where: {
            if case .assistant(let b) = $0 { return b.seq == of }
            return false
        }), case .assistant(var b) = state.items[i] else { return }
        b.translation = translation.unchanged(from: b.text) ? nil : translation
        b.awaitsTranslation = nil
        state.items[i] = .assistant(b)
        // The reply is durable and its seq is already written: without this the snapshot on disk
        // keeps it untranslated (`inPlaceRevision`).
        inPlaceRevision &+= 1
    }

    /// Settings › Translation: the line under the owner's message changes with its held turn —
    /// Retry and Send as written answer the new state at once, before any listing says so.
    public mutating func setTurnTranslation(turnId: String, _ translation: TurnTranslation) {
        func update(_ bubbles: inout [UserBubble]) {
            for i in bubbles.indices where bubbles[i].turnId == turnId { bubbles[i].translation = translation }
        }
        update(&state.queued)
        update(&state.accepted)
        for i in state.items.indices {
            if case .user(var b) = state.items[i], b.turnId == turnId {
                b.translation = translation
                state.items[i] = .user(b)
            }
        }
    }

    /// Settings › Translation: Retry on a reply whose translation failed is under way — the reply
    /// waits for it again until the live `translation` event answers.
    public mutating func markReplyRetrying(seq: Int) {
        guard let i = state.items.lastIndex(where: {
            if case .assistant(let b) = $0 { return b.seq == seq }
            return false
        }), case .assistant(var b) = state.items[i] else { return }
        b.translation = nil
        b.awaitsTranslation = true
        state.items[i] = .assistant(b)
    }

    /// Drop the streaming bubble that was carrying the text just reclassified as a failure — it is
    /// always the tail while open, so removing it can't disturb another open block's index.
    private mutating func dropOpenAssistant() {
        if let i = openAssistant, i == state.items.count - 1, case .assistant = state.items[i] {
            state.items.remove(at: i)
        }
        openAssistant = nil
    }

    private mutating func appendThinkingDelta(_ delta: String, ts: String? = nil) {
        guard !delta.isEmpty else { return }
        if let i = openThinking, case .thinking(var b) = state.items[i] {
            b.streamingText += delta
            state.items[i] = .thinking(b)
        } else {
            state.items.append(.thinking(ThinkingBlock(id: nextID(), text: "", streamingText: delta,
                                                       seq: nil, startedTs: ts)))
            openThinking = state.items.count - 1
        }
    }

    /// Close the open stretch of reasoning — and fold it into the row above when that row is a
    /// settled stretch too.
    ///
    /// A provider closes a block per tool call, so one turn's reasoning arrives as many blocks (a
    /// DeepSeek turn: 10 at the median, 51 at p90). A row each was a stack of identical "Thinking"
    /// lines. Only ADJACENT blocks merge — one either side of a tool call keeps its own row, where
    /// it is what explains that call. Web twin: the `thinking` case in `buildNodes`.
    private mutating func finalizeThinking(_ full: String, seq: Int, ts: String? = nil, thinkingMs: Int? = nil) {
        if let i = openThinking, case .thinking(var b) = state.items[i] {
            b.text = full.isEmpty ? b.streamingText : full
            b.streamingText = ""
            b.seq = seq
            b.finishedTs = ts
            b.thinkingMs = thinkingMs
            state.items[i] = .thinking(b)
            foldIntoPrecedingThinking(at: i)
        } else if !full.isEmpty {
            state.items.append(.thinking(ThinkingBlock(id: nextID(), text: full, streamingText: "",
                                                       seq: seq, startedTs: ts, finishedTs: ts,
                                                       thinkingMs: thinkingMs)))
            foldIntoPrecedingThinking(at: state.items.count - 1)
        }
        openThinking = nil
    }

    /// Fold the just-settled block at `i` into the settled block directly above it. Keeps the
    /// earlier row's identity (so the list doesn't re-key a row the reader may have opened) and
    /// takes the later block's seq and finish time, which is what the merged row now covers.
    private mutating func foldIntoPrecedingThinking(at i: Int) {
        guard i > 0, i == state.items.count - 1,
              case .thinking(let settled) = state.items[i],
              case .thinking(var previous) = state.items[i - 1],
              previous.isFinalized else { return }
        previous.text += "\n\n" + settled.text
        previous.blocks += settled.blocks
        previous.seq = settled.seq
        previous.finishedTs = settled.finishedTs ?? previous.finishedTs
        if let ms = settled.thinkingMs { previous.thinkingMs = (previous.thinkingMs ?? 0) + ms }
        state.items[i - 1] = .thinking(previous)
        state.items.remove(at: i)
        // The open-bubble cursors are item INDICES — close the gap left behind, the same hazard
        // `removeOptimisticUser` guards against.
        if let o = openAssistant, o > i { openAssistant = o - 1 }
        if let o = openThinking, o > i { openThinking = o - 1 }
    }

    /// Close any dangling streaming bubble before a structural boundary (tool/user/turn end).
    private mutating func flushStreaming() {
        if let i = openAssistant, case .assistant(var b) = state.items[i] {
            if b.text.isEmpty { b.text = b.streamingText }
            b.streamingText = ""
            state.items[i] = .assistant(b)
        }
        openAssistant = nil
        if let i = openThinking, case .thinking(var b) = state.items[i] {
            if b.text.isEmpty { b.text = b.streamingText }
            b.streamingText = ""
            state.items[i] = .thinking(b)
        }
        openThinking = nil
    }

    // MARK: - tools

    private mutating func openTool(_ ev: RunEvent) {
        flushStreaming()
        let id = str(ev, "toolUseId") ?? str(ev, "tool_use_id") ?? str(ev, "id") ?? nextID()
        let name = str(ev, "name") ?? str(ev, "toolName") ?? "tool"
        let input = ev.payload["input"] ?? .null
        let foregroundShell = id.hasPrefix("shell-") && input["run_in_background"]?.boolValue != true
        noteLaunch(id: id, name: name, input: input)
        // A transient broadcast can cross replicas faster than the durable tool_use. Keep it
        // waiting until this card proves that the id belongs to a foreground shell. Conversely,
        // learning that it is a background shell permanently retires this side channel: its output
        // belongs in `background_output` / the tray.
        var card = ToolCard(id: id, name: name, input: input, result: nil, status: .running,
                            inputSeq: ev.seq, inputTruncated: ev.truncated, ts: ev.ts)
        if foregroundShell, !suppressedLiveToolIDs.contains(id), let snapshot = liveToolOutputs[id] {
            card.result = snapshot.content
        } else if DriveTransfer.kind(name) != nil, !suppressedLiveToolIDs.contains(id),
                  let snapshot = liveToolOutputs[id], DriveTransfer.progress(snapshot.content) != nil {
            // A Drive transfer's byte count that crossed replicas ahead of its call (`applyToolOutput`).
            card.result = snapshot.content
        } else if id.hasPrefix("shell-"), !foregroundShell {
            liveToolOutputs.removeValue(forKey: id)
            suppressedLiveToolIDs.insert(id)
        }
        state.items.append(.toolCall(card))
    }

    private mutating func closeTool(_ ev: RunEvent) {
        let id = str(ev, "toolUseId") ?? str(ev, "tool_use_id") ?? str(ev, "id")
        // The durable result is authoritative even if it races ahead of the matching card. Retire
        // its transient channel before folding so a later NOTIFY cannot overwrite/revive it.
        if let id, id.hasPrefix("shell-") || liveToolOutputs[id] != nil {
            liveToolOutputs.removeValue(forKey: id)
            suppressedLiveToolIDs.insert(id)
        }
        let isError = ev.payload["isError"]?.boolValue ?? ev.payload["is_error"]?.boolValue ?? false
        // `content` is a string, a block array, or a whole MCP CallToolResult wrapper — flattened
        // the one way web flattens it. `result` is the older runners' key for the same thing.
        let result = ToolResultContent.text(ev.payload["content"]) ?? str(ev, "result")
        // A Read on an image (or an MCP screenshot) delivers `content` as an array of image blocks,
        // not a string — decode those into bytes for inline display (web parity: `resultImages()`).
        let images = ToolResultContent.images(ev.payload["content"])
        // Recorded separately from the decoded bytes because the server drops an oversized image's
        // `data` and keeps the block: the card must still know a picture is here, or it folds and
        // never asks for it. Web parity: `hasResultImage`.
        let hasImage = ToolResultContent.hasImage(ev.payload["content"])
        if let id, !isError, let result { confirmLaunch(id: id, result: result, ts: ev.ts) }
        for idx in stride(from: state.items.count - 1, through: 0, by: -1) {
            // A live `tool_output` snapshot may already occupy `result` while this card is still
            // running. Match on status, not an empty result, so the durable tool_result always
            // replaces that preview and settles the card.
            if case .toolCall(var card) = state.items[idx], card.status == .running,
               id == nil || card.id == id {
                card.result = result
                card.resultImages = images
                card.resultHasImage = hasImage
                card.status = isError ? .error : .ok
                card.resultSeq = ev.seq
                card.resultTruncated = ev.truncated
                card.resultTs = ev.ts
                state.items[idx] = .toolCall(card)
                if card.id.hasPrefix("shell-") {
                    liveToolOutputs.removeValue(forKey: card.id)
                    suppressedLiveToolIDs.insert(card.id)
                }
                return
            }
        }
        // No call to settle: it may be in an older page not loaded yet (`strayResults`).
        if id != nil {
            strayResults.append(ev)
            if strayResults.count > Self.strayResultCap { strayResults.removeFirst() }
        }
    }

    /// Replace the visible output snapshot of one still-running user shell. This event is
    /// broadcast-only and carries the whole capped snapshot, so assignment (not append) both avoids
    /// duplicate prefixes and lets a shorter/reset snapshot clear older text. Agent background Bash
    /// calls keep using `background_output` + `BackgroundProc`; requiring a `shell-…` id while
    /// excluding `run_in_background` preserves that separate tray behavior.
    private mutating func applyToolOutput(_ ev: RunEvent) {
        // A foreground shell's output, or a Drive transfer's byte count: the runner sends the latter for a
        // documents_put / documents_get call as one sentence (`DriveTransfer.progress`), and the card it lands on
        // must be a transfer — checked below once the card is found.
        guard let id = str(ev, "toolUseId") ?? str(ev, "tool_use_id"),
              let content = str(ev, "content"), !state.status.isTerminal,
              !suppressedLiveToolIDs.contains(id) else { return }
        let transferCount = !id.hasPrefix("shell-")
        if transferCount, DriveTransfer.progress(content) == nil { return }

        // New control planes always preserve the runner's original event seq here while forcing
        // the live event's top-level seq to zero. Keep legacy missing-version compatibility, but a
        // malformed explicit version is never safe to treat as an arrival-ordered snapshot.
        let version: Int?
        if let rawVersion = ev.payload["snapshotSeq"] {
            guard let parsed = rawVersion.intValue, parsed >= 0 else { return }
            version = parsed
        } else {
            version = nil
        }

        // A known card decides eligibility before the cache changes. This makes settled and
        // background cards reject late output even if their transient tombstone was not restored
        // from disk.
        let cardIndex = state.items.lastIndex { item in
            if case .toolCall(let card) = item { return card.id == id }
            return false
        }
        if let cardIndex, case .toolCall(let card) = state.items[cardIndex],
           card.status != .running || card.input["run_in_background"]?.boolValue == true
            || (transferCount && DriveTransfer.kind(card.name) == nil) {
            liveToolOutputs.removeValue(forKey: id)
            suppressedLiveToolIDs.insert(id)
            return
        }

        if let previous = liveToolOutputs[id] {
            switch (previous.snapshotSeq, version) {
            case let (.some(old), .some(new)) where new <= old:
                return
            case (.some, .none):
                // Once the versioned contract is observed, an unversioned notification cannot be
                // ordered relative to it and therefore cannot safely replace it.
                return
            case (.none, .none) where previous.content == content:
                return
            default:
                break
            }
        }

        let snapshot = LiveToolOutputSnapshot(snapshotSeq: version, content: content)
        liveToolOutputs[id] = snapshot
        // No card yet is the legitimate output-before-tool_use race: leave the snapshot cached and
        // let `openTool` apply it once it has proved this is a foreground shell.
        guard let cardIndex, case .toolCall(var card) = state.items[cardIndex] else { return }
        card.result = snapshot.content
        state.items[cardIndex] = .toolCall(card)
    }

    /// Clear broadcast-only shell animation when an event or authoritative REST snapshot says its
    /// turn/run is over. Public so the app can apply the same boundary when a final SSE broadcast
    /// was missed but session polling has already observed AWAITING_INPUT/terminal.
    @discardableResult
    public mutating func clearLiveToolOutputsAtBoundary() -> Bool {
        var changed = false
        suppressedLiveToolIDs.formUnion(liveToolOutputs.keys)
        liveToolOutputs.removeAll()
        for idx in state.items.indices {
            guard case .toolCall(var card) = state.items[idx], card.status == .running,
                  card.id.hasPrefix("shell-") && card.input["run_in_background"]?.boolValue != true
                    || DriveTransfer.kind(card.name) != nil && DriveTransfer.progress(card.result) != nil
            else { continue }
            suppressedLiveToolIDs.insert(card.id)
            if card.result != nil {
                card.result = nil
                state.items[idx] = .toolCall(card)
                changed = true
            }
        }
        return changed
    }

    // MARK: - turn / user / interrupt / error

    /// The turn is over, and this is the last chance to say it never answered.
    ///
    /// A control plane that sends `status` is still the authority. None of the four runner emitters
    /// does — they send the engine's `subtype` — so the `else` used to park every turn at
    /// `.awaitingInput`, which for a turn whose engine never spawned was the client's own hand
    /// turning a dead turn into a healthy one, while the transcript showed nothing but a divider.
    ///
    /// `.interrupted` rather than `.failed`: it is what the runner itself concludes for this
    /// subtype (`session.go`'s `resultFrom` maps it to interrupted), and the session really is
    /// still alive — so the composer stays on Send, which is the action the marker asks for.
    private mutating func endTurn(_ ev: RunEvent) {
        // However the turn went, it was working until now: its head row states that span. A live
        // broadcast with no stored row of its own ends the turn where the window is.
        let endSeq = ev.seq > 0 && ev.seq != RunEvent.sentinelSeq ? ev.seq : state.maxSeq
        if !state.turnEnds.contains(where: { $0.seq == endSeq }) {
            state.turnEnds.append(TurnEndMark(seq: endSeq, ts: ev.ts))
        }
        flushStreaming()
        clearLiveToolOutputsAtBoundary()
        defer { turnAccountedFor = false }
        // A turn that ended is no longer waiting on its echo: the head it drew goes with it (web
        // parity: `clearAcceptedUserTurnsForTurn`).
        if let tid = ev.turnId { state.accepted.removeAll { $0.turnId == tid } }
        if let s = str(ev, "status"), let st = RunStatus(rawValue: s) {
            setStatus(st)
            return
        }
        // A runner too old to send a subtype says nothing about how the turn went, and a failure
        // invented out of that silence is the same lie facing the other way.
        let subtype = str(ev, "subtype") ?? ""
        guard !subtype.isEmpty, !TurnOutcome.finished(subtype), !turnAccountedFor else {
            setStatus(.awaitingInput)
            return
        }
        state.items.append(.error(id: nextID(), message: TurnOutcome.endedWithoutReply, ts: ev.ts))
        setStatus(.interrupted)
    }

    /// Adopt a run-status transition, and settle anything the transition strands.
    ///
    /// A message is only un-pended by its own durable `user` event, which the runner emits when it
    /// hands the text to the agent. If the run settles terminal first — an expired sign-in is the
    /// common way, since the runner's auth preflight fails *before* it feeds the turn — that event
    /// never comes: the server drains the still-queued turns (`status: ANSWERED`) and broadcasts no
    /// event saying so. The bubble would then sit on "Sending…" for the life of the session, and a
    /// resume can't rescue it either (that turn is spent; a retry is a new one). Terminal is the
    /// signal, so mark them here — anything still pending at this point was never taken.
    private mutating func setStatus(_ status: RunStatus) {
        state.status = status
        guard status.isTerminal else { return }
        clearLiveToolOutputsAtBoundary()
        // A `Not sent` bubble never reached the queue that drain empties: it keeps its Retry and Put back.
        for i in state.items.indices {
            guard case .user(var b) = state.items[i], b.pending, !b.isNotSent else { continue }
            b.pending = false
            b.undelivered = true
            state.items[i] = .user(b)
        }
        for i in state.queued.indices where state.queued[i].pending && !state.queued[i].isNotSent {
            state.queued[i].pending = false
            state.queued[i].undelivered = true
        }
    }

    /// The runner's own account of what happened to a message it was given (`user_delivery`).
    ///
    /// It names its turn in the payload rather than relying on the event's own attribution,
    /// because a delivery settles on the writer's schedule and not the conversation's: the turn in
    /// progress when a message is finally written is often a different one. A report for a turn
    /// this window has never seen is dropped — after a resync the bubble it belongs to may be off
    /// the loaded page, and there is nothing to amend.
    ///
    /// A failure sets `undelivered`, which is the same fact the drained-on-terminal path records
    /// and reads the same to the person: this message never reached the engine. A message is never
    /// re-marked as arrived by a later report — the states only move forward — but neither is a
    /// failure ever overwritten by a stale one, since the runner reports each transition once.
    ///
    /// `withdrawn` is the engine's word that it dropped a steer unread at its sender's request:
    /// nothing will ever read it, so nothing of it is drawn (`removeWithdrawnSteer`).
    private mutating func applyUserDelivery(_ ev: RunEvent) {
        guard let turnId = str(ev, "turnId") ?? ev.turnId, let delivery = str(ev, "delivery") else { return }
        if delivery == SteerDelivery.withdrawn {
            removeWithdrawnSteer(turnId: turnId)
            return
        }
        // A steer waiting in the tray leaves it the moment its delivery settles, drawn at this point:
        // after what the engine wrote before it read it, or where it was found undelivered.
        if let i = state.unreadSteers.firstIndex(where: { $0.turnId == turnId }) {
            state.unreadSteers[i].delivery = delivery
            if SteerDelivery.settles(delivery) { settleUnreadSteer(at: i) }
            return
        }
        if let i = state.items.lastIndex(where: {
            if case .user(let b) = $0 { return b.turnId == turnId }
            return false
        }), case .user(var b) = state.items[i] {
            b.delivery = delivery
            b.undelivered = delivery == "failed"
            state.items[i] = .user(b)
            return
        }
        // Still in the queued tail: a steer can be reported failed before the runner ever files
        // its `user` event (it is refused outright when no turn is running to fold it into).
        if let i = state.queued.firstIndex(where: { $0.turnId == turnId }) {
            state.queued[i].delivery = delivery
            if delivery == "failed" {
                state.queued[i].pending = false
                state.queued[i].undelivered = true
            }
            return
        }
        // The accepted head, likewise: taken by the runner, and refused before it was ever echoed.
        if let i = state.accepted.firstIndex(where: { $0.turnId == turnId }) {
            state.accepted[i].delivery = delivery
            if delivery == "failed" {
                state.accepted[i].pending = false
                state.accepted[i].undelivered = true
            }
            return
        }
        // Its `user` event may be in an older page not loaded yet (`strayDeliveries`).
        if SteerDelivery.settles(delivery), ev.seq > 0 { strayDeliveries[turnId] = (delivery, ev.seq) }
    }

    /// Move a steer out of the tray and into the conversation, at the point it settled: the end of
    /// `items` as they stand. Not a boundary — a steer is read in the middle of a turn that goes on
    /// streaming — so nothing open is flushed (see `appendUser`).
    private mutating func settleUnreadSteer(at i: Int) {
        var bubble = state.unreadSteers.remove(at: i)
        if let turnId = bubble.turnId { heldAt.removeValue(forKey: turnId) }
        bubble.undelivered = bubble.delivery == "failed"
        state.items.append(.user(bubble))
    }

    /// Whether this bubble, just echoed, waits in the tray rather than the conversation: a steer the
    /// reader typed that nothing has read yet (`TranscriptState.unreadSteers`).
    private func waitsUnread(_ bubble: UserBubble) -> Bool {
        bubble.steer && bubble.turnId != nil
            && !SteerDelivery.settles(bubble.delivery) && bubble.delivery != SteerDelivery.withdrawn
            && SteerDelivery.isReadersOwn(bubble)
    }

    private mutating func appendUser(_ ev: RunEvent) {
        markOutageOver()          // the session went on — whatever was waiting on a retry no longer is
        let cid = str(ev, "clientTurnId")
        // What the runner echoes is what it was *given*, which includes anything delivery appended
        // (a `#`-reference expansion, a list's condition board, the background work a returning
        // engine is told about). Split at ingest rather than at render, because `echoes` below falls
        // back to comparing this against the text the person typed: an unsplit body never matches,
        // so such a message would strand its optimistic bubble on "Sending…" and append a duplicate
        // next to it. Where the typed words end is the note the apiserver recorded beside the echo;
        // an event stored without one is shown exactly as it was echoed.
        let recorded = splitRecordedNote(str(ev, "text"), note: str(ev, "controlPlaneNote"))
        let body = recorded?.text ?? str(ev, "text") ?? str(ev, "content") ?? ""
        // How far the runner had got with this message when it filed the event, and whether it
        // was filed as a steer — the message written into the turn already running. Both ride the
        // durable event, so a reload rebuilds the indicator instead of showing a message that
        // says nothing about itself.
        let delivery = str(ev, "delivery")
        let steer = ev.payload["steer"]?.boolValue == true
        // And whether its runner can have the engine drop it unread, which is what lets its bubble
        // offer to take it back (`SteerDelivery.offersWithdraw`) — on the same durable event, so a
        // reload still knows.
        let withdrawable = ev.payload["withdrawable"]?.boolValue == true
        // An ordinary user message opens a turn, so anything still streaming when it arrives was
        // left dangling and is closed here. A steer is the one user message that is NOT a
        // boundary: it lands in the middle of a reply that is still being written. Closing that
        // bubble would strand it holding a half-sentence, and the authoritative `assistant` event
        // for the same block — arriving with the whole text and no open bubble to fill — would
        // then append the reply a SECOND time, in full, under the partial copy.
        if !steer { flushStreaming() }
        // A coordinator's handoff-note turn is the platform's prompt, not the owner's words: the
        // conversation shows the handoff's own row instead (docs/coordinator-handoff.md), and the
        // reply that follows is drawn as usual.
        // Matched by its turn id, or by the prompt's head when an echo comes without one (web and
        // Android read it the same way).
        if CoordinatorContextActions.isHandoffTurn(clientTurnId: cid) || CoordinatorContextActions.isHandoffPrompt(body) {
            if let tid = ev.turnId { state.queued.removeAll { $0.turnId == tid } }
            return
        }
        // An exception item's delivery, when the control plane recorded the item's own fields beside
        // this echo (`openItemDelivery`, `OpenItemDelivery.parse`). Read off the payload rather than
        // out of the text, so a delivery that carries no card — every one stored before the payload
        // existed — keeps the reading it has always had.
        let itemCard = OpenItemDelivery.parse(ev.payload)
        // And for the owner's answer handed to the coordinator (`ownerAnswer`, `OwnerAnswer.parse`).
        let ownerAnswer = OwnerAnswer.parse(ev.payload)
        // And for a fact told to this session, or the answer to its criteria proposal
        // (`coordinatorDelivery`, `CoordinatorDelivery.parse`).
        let coordinatorDelivery = CoordinatorDelivery.parse(ev.payload)
        // The same for a task run's opening turn (`taskStart`, `TaskStart.parse`): the payload, never
        // the brief's text.
        let taskStart = TaskStart.parse(ev.payload)
        // The message telling the coordinator its project was started, by the same rule
        // (`projectStarted`, `ProjectStarted.parse`).
        let startedCard = ProjectStarted.parse(ev.payload)
        // And who sent it, when it was another Orbit session (`sessionMessage`, `SessionMessage.parse`):
        // what the control plane recorded, never a reading of the words.
        let sessionMessage = SessionMessage.parse(ev.payload)
        // And when somebody outside Orbit sent it — a Feishu group's member (`externalSender`,
        // `ExternalSender.parse`), by the same rule.
        let externalSender = ExternalSender.parse(ev.payload["externalSender"])
        // And the message a Feishu reply was made to (`repliedTo`, `RepliedTo.parse`), by the same rule.
        let repliedTo = RepliedTo.parse(ev.payload["repliedTo"])
        // And that Orbit wrote it (`authoredByOrbit`, apiserver runner-api ingest, by the turn's key):
        // a turn no card or line of its own knows is then Orbit's line, never the reader's bubble.
        let echoedByOrbit = ev.payload["authoredByOrbit"] == .bool(true)
        // And the outcomes of this session's own requests a turn handed back (`sessionReplies`,
        // `SessionReply.parse`), by the same rule.
        let sessionReplies = SessionReply.parse(ev.payload)
        // And a confirmation review's two turns (`confirmationReviewRequest` / `confirmationReturn`,
        // `ConfirmationReviewTurns.swift`), by the same rule.
        let reviewRequest = ConfirmationReviewRequestCard.parse(ev.payload)
        let reviewReturn = ConfirmationReturnCard.parse(ev.payload)
        // And the owner's answers handed to the reviewer (`confirmationAnswers`, §7 Q5).
        let reviewAnswers = ConfirmationAnswersCard.parse(ev.payload)
        // And five more of Orbit's own turns (`OrbitTurnCards.swift`), by the same rule.
        let evidenceReview = EvidenceReviewCard.parse(ev.payload)
        let evidenceSendBack = EvidenceSendBackCard.parse(ev.payload)
        let runQuestion = RunQuestionCard.parse(ev.payload)
        let runNotice = RunNoticeCard.parse(ev.payload)
        let taskFailure = TaskFailureCard.parse(ev.payload)
        let sessionOpening = SessionOpeningCard.parse(ev.payload)
        // And a scheduled run's opening turn (`scheduledRun`, `ScheduledRunCard.parse`), by the same rule.
        let scheduledRun = ScheduledRunCard.parse(ev.payload)
        // The runner echoes `attachments` (an array of `{id, mime, name}`) on the durable user
        // event, NOT `attachmentIds` — parse those so the bubble can render images / file chips
        // after a reload (web reads the same field).
        let atts = attachments(ev.payload["attachments"])
        // Settings › Translation: the English is `body`; what the owner typed is `translation.original`.
        let translation = TurnTranslation.parse(ev.payload["translation"])
        // Does this durable `user` event echo a still-pending optimistic bubble? Match on the
        // server `turnId` we tagged onto it (or an echoed `clientTurnId`), falling back to the
        // message text while the bubble is still untagged. The tag is applied from the POST /turns
        // response (`setOptimisticTurnId`), but on iOS that response and this SSE event race — they
        // ride separate connection pools, so the event can land first. A turnId-only match would
        // then miss and append a duplicate, stranding the original bubble on "Sending…".
        func echoes(_ b: UserBubble) -> Bool {
            if let cid, b.clientTurnId == cid { return true }
            if let tid = ev.turnId, b.turnId == tid { return true }
            if b.turnId == nil, let original = translation?.original, !original.isEmpty, b.text == original { return true }
            // Pictures or files alone have no words to match: the same uploads say it is this one.
            if b.turnId == nil, body.isEmpty, b.text.isEmpty, !b.attachments.isEmpty {
                return b.attachments.map { PublicID.storageKey($0.id) } == atts.map { PublicID.storageKey($0.id) }
            }
            return b.turnId == nil && !body.isEmpty && b.text == body
        }
        // The runner just leased a queued send: drop its placeholder from `state.queued` — this
        // durable event becomes its real transcript row below, in order (web parity).
        let queuedPlaceholder = state.queued.firstIndex(where: echoes).map { state.queued.remove(at: $0) }
        // The accepted head this echoes (matched by its turn id): the echo takes over its row — the
        // same id, where it was already drawn — so the turn is not drawn twice, nor drawn anew.
        let acceptedHead = state.accepted.firstIndex(where: echoes).map { state.accepted.remove(at: $0) }
        // A steer waiting in the tray that this turn's echo now speaks for: a re-steer replaces it
        // below, and the message it was handed back as is drawn as a turn of its own.
        if let tid = ev.turnId { state.unreadSteers.removeAll { $0.turnId == tid } }
        // Every message but a steer opens a turn, whose head row is drawn under it (`TurnHead`). A
        // steer joins the turn already running, and a sub-agent's message is that sub-agent's, which
        // never gets a `turn_end` of its own.
        let topLevel = (str(ev, "parentToolUseId") ?? "").isEmpty
        let opening = topLevel && ev.seq > 0 && ev.seq != RunEvent.sentinelSeq
            ? TurnOpening(seq: ev.seq, ts: ev.ts) : nil
        if topLevel && !steer {
            turnTranslated = translation?.state == .done || translation?.state == .sentAsWritten
        }
        // One message, one row. A steer the engine provably never read is handed back and delivered
        // again as the ordinary turn it would have been — the same row, the same turn id — so its
        // second `user` event is that message arriving, not another one: it amends the row already
        // drawn, where it was drawn, instead of showing it twice, and the steer's progress line goes
        // with the kind it no longer is. Only steer → message: nothing else re-announces a turn this
        // way, and a re-leased message turn keeps its own line. A job's wake written into a turn that
        // ended before the engine read it is the commonest such steer. Web parity: `Transcript.tsx`'s
        // `priorSteer`.
        if !steer, let tid = ev.turnId, let i = state.items.lastIndex(where: {
            if case .user(let b) = $0 { return b.turnId == tid && b.steer && !b.pending }
            return false
        }), case .user(var b) = state.items[i] {
            b.steer = false
            b.withdrawable = false
            b.opensTurn = opening
            b.delivery = delivery
            b.undelivered = delivery == "failed"
            if str(ev, "text") != nil {
                b.text = body
                b.note = recorded?.note
            }
            if !atts.isEmpty { b.attachments = atts }
            b.translation = translation ?? b.translation
            state.items[i] = .user(b)
            return
        }
        // Reconcile a pending optimistic (idle) bubble in place rather than appending a duplicate.
        if let i = state.items.firstIndex(where: {
            guard case .user(let b) = $0, b.pending else { return false }
            return echoes(b)
        }) {
            if case .user(var b) = state.items[i] {       // reconcile optimistic bubble
                b.pending = false
                // A `Not sent` bubble whose message did arrive: the echo is that message, in its place.
                b.notSentReason = nil
                if let tid = ev.turnId { b.turnId = tid }    // adopt the id if we matched by text
                if !body.isEmpty { b.text = body }
                b.note = recorded?.note
                // The card is the event's own: it rides whichever row ends up drawing this turn.
                b.itemCard = itemCard
                b.ownerAnswer = ownerAnswer
                b.coordinatorDelivery = coordinatorDelivery
                b.taskStart = taskStart
                b.startedCard = startedCard
                b.sessionMessage = sessionMessage
                b.externalSender = externalSender
                b.repliedTo = repliedTo
                b.sessionReplies = sessionReplies
                b.reviewRequest = reviewRequest
                b.reviewReturn = reviewReturn
                b.reviewAnswers = reviewAnswers
                b.evidenceReview = evidenceReview
                b.evidenceSendBack = evidenceSendBack
                b.runQuestion = runQuestion
                b.runNotice = runNotice
                b.taskFailure = taskFailure
                b.sessionOpening = sessionOpening
                b.scheduledRun = scheduledRun
                b.authoredByOrbit = b.authoredByOrbit || echoedByOrbit
                b.translation = translation
                if !atts.isEmpty { b.attachments = atts }   // durable refs carry mime; keep ids if absent
                b.ts = ev.ts ?? b.ts
                if ev.seq > 0 { b.seq = ev.seq }
                b.steer = b.steer || steer
                b.opensTurn = b.steer ? nil : opening
                b.withdrawable = withdrawable
                // Only a runner that reports delivery at all gets to settle this: an older one
                // says nothing, and reading its silence as "arrived" would clear a bubble the
                // terminal-drain had already marked as never taken.
                if let delivery {
                    b.delivery = delivery
                    b.undelivered = delivery == "failed"
                }
                // Sent while this end thought nothing was running, and filed as a steer: it waits in
                // the tray, as every steer of the reader's does until it is read.
                if waitsUnread(b) {
                    state.items.remove(at: i)
                    if let o = openAssistant, o > i { openAssistant = o - 1 }
                    if let o = openThinking, o > i { openThinking = o - 1 }
                    if let turnId = b.turnId { heldAt[turnId] = i }
                    state.unreadSteers.append(b)
                } else {
                    state.items[i] = .user(b)
                }
            }
            return
        }
        // An echo that took over the accepted head keeps its inputs if it carries none of its own, as
        // a reconciled send keeps its optimistic ones above.
        let inputs = atts.isEmpty ? acceptedHead?.attachments ?? [] : atts
        var bubble = UserBubble(id: acceptedHead?.id ?? nextID(), text: body,
                                attachments: inputs, ts: ev.ts,
                                clientTurnId: cid, turnId: ev.turnId, pending: false,
                                undelivered: delivery == "failed",
                                note: recorded?.note,
                                steer: steer, delivery: delivery,
                                withdrawable: withdrawable,
                                itemCard: itemCard, ownerAnswer: ownerAnswer,
                                coordinatorDelivery: coordinatorDelivery, taskStart: taskStart,
                                startedCard: startedCard,
                                sessionMessage: sessionMessage,
                                externalSender: externalSender, repliedTo: repliedTo,
                                sessionReplies: sessionReplies,
                                authoredByOrbit: echoedByOrbit || acceptedHead?.authoredByOrbit == true,
                                reviewRequest: reviewRequest,
                                reviewReturn: reviewReturn,
                                reviewAnswers: reviewAnswers,
                                evidenceReview: evidenceReview, evidenceSendBack: evidenceSendBack, runQuestion: runQuestion, runNotice: runNotice, taskFailure: taskFailure, sessionOpening: sessionOpening,
                                scheduledRun: scheduledRun,
                                opensTurn: steer ? nil : opening, translation: translation)
        if ev.seq > 0 { bubble.seq = ev.seq }
        // A steer of the reader's that nothing has read yet is not part of the conversation: it
        // waits in the tray — the row it was drawn as while queued, under the same id — until its
        // delivery settles (`applyUserDelivery`).
        if waitsUnread(bubble) {
            if let placeholder = queuedPlaceholder {
                bubble = UserBubble(id: placeholder.id, text: bubble.text,
                                    attachments: atts.isEmpty ? placeholder.attachments : atts, ts: bubble.ts,
                                    clientTurnId: bubble.clientTurnId, turnId: bubble.turnId, pending: false,
                                    note: bubble.note, steer: true, delivery: bubble.delivery,
                                    withdrawable: bubble.withdrawable, repliedTo: bubble.repliedTo,
                                    translation: bubble.translation)
                if ev.seq > 0 { bubble.seq = ev.seq }
            }
            if let turnId = bubble.turnId { heldAt[turnId] = state.items.count }
            state.unreadSteers.append(bubble)
        } else {
            state.items.append(.user(bubble))
        }
    }

    private mutating func appendInterrupt(seq: Int, runnerRestart: Bool, runnerUpdate: RunnerUpdateCut? = nil, ts: String? = nil) {
        turnAccountedFor = true
        flushStreaming()
        state.items.append(.interrupt(id: nextID(), seq: seq, runnerRestart: runnerRestart, runnerUpdate: runnerUpdate, ts: ts))
        state.status = .interrupted
        // A Stop drops still-queued follow-ups server-side — they never get a durable `user` event
        // to reconcile them — so clear the local queue to match (web parity). A runner restart drops
        // nothing, and its queue reconciles as each turn in it is delivered.
        if !runnerRestart && runnerUpdate == nil { state.queued.removeAll() }
    }

    private mutating func appendError(_ ev: RunEvent) {
        turnAccountedFor = true
        let msg = str(ev, "message") ?? str(ev, "error") ?? str(ev, "text") ?? "error"
        // Orbit's own models stopped the turn: the server's code says why, so no wording is read (web parity).
        if let stop = OrbitModelsStop(code: str(ev, "code")) {
            markOutageOver()
            state.items.append(.orbitModelsStop(OrbitModelsStopNotice(id: nextID(), stop: stop, message: msg,
                                                                      seq: ev.seq, ts: ev.ts)))
            return
        }
        // The Claude region check (docs/claude-region-check-contract.md §9, §10; web `claudeRegionErrorLine`):
        // a refusal is the held session's card's to say, with its ways out, so it draws no line here and
        // the turn counts as answered; a turn stopped by a confirmed flip has no card, and says its
        // sentence without the code.
        switch ClaudeRegion.errorLine(msg) {
        case .refusal:
            return
        case .stopped(let sentence):
            state.items.append(.error(id: nextID(), message: sentence, ts: ev.ts))
            return
        case .notRegion:
            break
        }
        // A signed-out engine is reported as an error event rather than assistant text (there is no
        // model in the loop yet — it never got to spawn), but the remedy is the same human action,
        // so it earns the same card instead of a bare error line (web parity).
        if EngineAuth.isAuthErrorText(msg) { appendAuthError(msg, seq: ev.seq, ts: ev.ts); return }
        // Codex reports quota failures as `error` events. Give them the same card as quota
        // assistant text so they carry the session's pending retry (web parity).
        if EngineErrors.isUsageLimitErrorText(msg) {
            appendAutoRetry(msg, variant: .quota, seq: ev.seq, ts: ev.ts)
            return
        }
        // A provider too busy to answer is the same pause here as in a reply (Codex reports it as
        // the turn's error): the server has armed the re-send, so it earns the card that says so.
        if EngineErrors.isRetryableApiErrorText(msg) {
            appendAutoRetry(msg, variant: .apiError, seq: ev.seq, ts: ev.ts)
            return
        }
        state.items.append(.error(id: nextID(), message: msg, ts: ev.ts))
    }

    /// Surface an engine's stderr as an error row. A runtime's only account of why it failed to come
    /// up arrives there — "--dangerously-skip-permissions cannot be used with root/sudo privileges",
    /// "No conversation found with session ID: …" — and it is reported on a `system` event, which
    /// carries no other transcript row. Dropped, the turn reads as a silent blank: the user sends
    /// again, the engine fails the same way, and nothing on screen ever says why (web parity:
    /// Transcript's `system` case). Everything else on a `system` event but a notice stays lifecycle
    /// noise.
    private mutating func appendEngineStderr(_ ev: RunEvent) {
        guard let raw = str(ev, "stderr") else {
            lastStderr = nil
            lastToolFailure = nil
            return
        }
        let line = EngineStderr.clean(raw)
        guard !line.isEmpty else {
            lastStderr = nil
            lastToolFailure = nil
            return
        }
        guard !EngineStderr.isBenign(line) else {
            lastStderr = nil
            lastToolFailure = nil
            return
        }
        // A failed apply_patch or malformed tool invocation can be written to stderr without a
        // normal tool_result. Keep its continuation on the card it already settled, even when the
        // sequence has a gap; the timestamp is the boundary between logger records.
        if let last = lastToolFailure,
           !EngineStderr.startsNewLog(line),
           let i = state.items.firstIndex(where: { $0.id == last.id }),
           case .toolCall(var card) = state.items[i], card.status == .error {
            card.result = [card.result, line].compactMap { $0 }.joined(separator: "\n")
            state.items[i] = .toolCall(card)
            lastToolFailure = (id: last.id, seq: ev.seq, continuing: true)
            return
        }
        if let failure = ToolFailure.parse(line),
           let i = unresolvedToolIndex(named: failure.tool) {
            guard case .toolCall(var card) = state.items[i] else { return }
            card.result = line
            card.status = .error
            card.resultSeq = ev.seq
            card.resultTruncated = ev.truncated
            state.items[i] = .toolCall(card)
            lastToolFailure = (id: card.id, seq: ev.seq, continuing: EngineStderr.canStartContinuation(line))
            lastStderr = nil
            return
        }
        lastToolFailure = nil
        if let last = lastStderr,
           ev.seq > 0,
           last.seq + 1 == ev.seq,
           last.continuing,
           !EngineStderr.startsNewLog(line),
           let i = state.items.firstIndex(where: { $0.id == last.id }) {
            if case .error(_, let message, let prevTs) = state.items[i] {
                state.items[i] = .error(id: last.id, message: "\(message)\n\(line)", ts: prevTs ?? ev.ts)
                lastStderr = (id: last.id, seq: ev.seq, continuing: true)
                return
            }
        }
        let key = EngineStderr.foldKey(line)
        if let seen = stderrSeen[key], let i = state.items.firstIndex(where: { $0.id == seen.id }) {
            let count = seen.count + 1
            stderrSeen[key] = (id: seen.id, line: seen.line, count: count)
            let prevTs: String?
            if case .error(_, _, let existingTs) = state.items[i] { prevTs = existingTs } else { prevTs = nil }
            state.items[i] = .error(id: seen.id, message: "\(seen.line) ×\(count)", ts: prevTs ?? ev.ts)
            lastStderr = (id: seen.id, seq: ev.seq, continuing: EngineStderr.canStartContinuation(line))
            return
        }
        let id = nextID()
        stderrSeen[key] = (id: id, line: line, count: 1)
        lastStderr = (id: id, seq: ev.seq, continuing: EngineStderr.canStartContinuation(line))
        state.items.append(.error(id: id, message: line, ts: ev.ts))
    }

    /// Find the latest still-running top-level call that a stderr failure belongs to. Named failures
    /// (apply_patch verification) are matched exactly; parser errors omit the tool name and use the
    /// most recent unresolved call instead.
    private func unresolvedToolIndex(named name: String?) -> Int? {
        let wanted = name?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
        for i in state.items.indices.reversed() {
            guard case .toolCall(let card) = state.items[i], card.status == .running else { continue }
            if wanted.isEmpty || card.name.lowercased() == wanted { return i }
        }
        return nil
    }

    /// A failure that fixes itself, raised as a card carrying the pending retry rather than a bare
    /// error line: nothing is being asked of the reader, and the message will go out again on its
    /// own (web parity: `autoRetry`).
    private mutating func appendAutoRetry(_ message: String, variant: AutoRetryNotice.Variant, seq: Int, ts: String? = nil) {
        // The same failure again, straight after the last one, is the same outage: one card, counted
        // (web parity, docs/mocks/agy-network-issue-retry). It takes the newer seq and time and stays live.
        if case .autoRetry(let prev)? = state.items.last, !prev.stale,
           prev.message == message, prev.variant == variant {
            state.items[state.items.count - 1] = .autoRetry(AutoRetryNotice(
                id: prev.id, message: message, variant: variant, seq: seq, afterUserMsg: prev.afterUserMsg,
                ts: ts.flatMap(RelativeTime.parse) ?? prev.ts, rawTs: ts ?? prev.rawTs,
                times: (prev.times ?? 1) + 1))
            return
        }
        markOutageOver()
        // A quota is usually spent on the message that just went out, which puts that bubble
        // directly above the card — quoting it there is the same sentence twice, and it is the
        // tallest thing in the card. A textless bubble (image-only turn) is not what a retry would
        // re-send, so it doesn't count as the message being above.
        var afterUserMsg = false
        if case .user(let b)? = state.items.last,
           !b.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            afterUserMsg = true
        }
        state.items.append(.autoRetry(AutoRetryNotice(id: nextID(), message: message, variant: variant,
                                                      seq: seq, afterUserMsg: afterUserMsg,
                                                      ts: ts.flatMap(RelativeTime.parse), rawTs: ts)))
    }

    /// The outage the newest card describes is over — decided by the next user message, whoever
    /// sent it: the retry firing, the user retrying by hand, and the user typing something else all
    /// land as one. Without this a session that recovered would keep the card of the outage it
    /// recovered from and — since the armed retry is cleared once it fires — render it as "nothing
    /// pending", i.e. as if the retry had been switched off.
    ///
    /// Found by scanning back rather than remembered, so a reducer rehydrated from a snapshot (which
    /// carries the items but no cursor) still settles the card it restored.
    private mutating func markOutageOver() {
        for i in state.items.indices.reversed() {
            switch state.items[i] {
            case .autoRetry(var n):
                if n.stale { return }        // the newest is already history; so is everything above it
                n.stale = true
                state.items[i] = .autoRetry(n)
                return
            case .orbitModelsStop(var n):
                if n.stale { return }
                n.stale = true
                state.items[i] = .orbitModelsStop(n)
                return
            default: continue
            }
        }
    }

    /// A sign-in failure is reported once per dispatch, so a session picked up again reports the
    /// identical one seconds later. That card is a remedy, not a log line: two of them say nothing
    /// new and put two live copies of a sign-in there is only one of on screen — with two codes to
    /// read and two Cancels for the same relay. A repeat folds into the card above it (web parity).
    private mutating func appendAuthError(_ message: String, seq: Int = 0, ts: String? = nil) {
        if case .authError(let existingID, let previous, let prevTs)? = state.items.last, previous == message {
            let mergedTs = ts ?? state.authErrorMeta[existingID]?.ts ?? prevTs
            state.items[state.items.count - 1] = .authError(id: existingID, message: previous, ts: mergedTs)
            state.authErrorMeta[existingID] = AuthErrorMeta(seq: seq, ts: mergedTs)
            return
        }
        let id = nextID()
        state.items.append(.authError(id: id, message: message, ts: ts))
        state.authErrorMeta[id] = AuthErrorMeta(seq: seq, ts: ts)
    }

    // MARK: - approvals (live-only; durable truth is GET /approvals)

    private mutating func upsertApproval(_ ev: RunEvent) {
        let id = str(ev, "id") ?? str(ev, "approvalId") ?? nextID()
        let appr = PendingApproval(id: id, kind: approvalKind(ev),
                                   toolName: str(ev, "toolName") ?? str(ev, "name"),
                                   input: ev.payload["input"],
                                   translation: ApprovalTranslation.parse(ev.payload["translation"]),
                                   toolUseId: str(ev, "toolUseId"),
                                   subagentRunId: str(ev, "subagentRunId"))
        // A translated card is published again under the same id (3A): it replaces the one drawn.
        if let i = state.pendingApprovals.firstIndex(where: { $0.id == id }) {
            state.pendingApprovals[i] = appr
        } else {
            state.pendingApprovals.append(appr)
        }
    }

    private mutating func resolveApproval(_ ev: RunEvent) {
        if let id = str(ev, "id") ?? str(ev, "approvalId") { removeApproval(id: id) }
    }

    /// Reconcile pending approvals against the REST source of truth (GET /approvals?status=PENDING),
    /// the authoritative list on (re)connect since the seq-0 `approval_request`/`approval_resolved`
    /// nudges are live-only and never replayed. Any approval we *already knew about before the fetch*
    /// (`knownBefore`) that the server no longer lists was resolved elsewhere — e.g. answered on the
    /// web client while this socket was suspended/dropped, so its `approval_resolved` never reached
    /// us — so drop it. Approvals absent from `knownBefore` are live nudges that arrived via SSE
    /// *during* the fetch: keep them even when the (older) REST snapshot predates them, so a
    /// concurrent request isn't clobbered. Then add any listed approval we don't already hold.
    /// Mirrors the web, which refetches `listApprovals` on session open and replaces its approvals
    /// state wholesale.
    public mutating func reconcileApprovals(_ approvals: [PendingApproval], knownBefore: Set<String>) {
        let listed = Set(approvals.map(\.id))
        state.pendingApprovals.removeAll { knownBefore.contains($0.id) && !listed.contains($0.id) }
        for appr in approvals {
            if let i = state.pendingApprovals.firstIndex(where: { $0.id == appr.id }) {
                // The listing may hold the card's translation (3A) that a missed re-publish carried.
                if state.pendingApprovals[i].translation == nil, let t = appr.translation {
                    state.pendingApprovals[i].translation = t
                }
                // The live card named nobody, and whoever is in charge may have changed since.
                if state.pendingApprovals[i].decider != appr.decider {
                    state.pendingApprovals[i].decider = appr.decider
                }
            } else {
                state.pendingApprovals.append(appr)
            }
        }
    }

    /// Drop a pending approval by id. The SSE `approval_resolved` echoes a human decision, but
    /// the UI also removes optimistically on submit to keep the card snappy.
    public mutating func removeApproval(id: String) {
        state.pendingApprovals.removeAll { $0.id == id }
    }

    private func approvalKind(_ ev: RunEvent) -> PendingApproval.Kind {
        Approvals.kind(toolName: str(ev, "toolName") ?? str(ev, "name"))
    }

    // MARK: - background processes

    /// Seed the tray with the server's authoritative background-shell list (GET /sessions/:id/background),
    /// fetched on session open + each reconnect. The live reducer only surfaces shells whose launch is
    /// in the loaded event window; this merges in every OTHER shell the session launched — and fills the
    /// output for agent shells whose live tail (`background_output`) is broadcast-only and so never
    /// persists (a cold reload has none, which is why they'd otherwise read "No output captured yet").
    ///
    /// Idempotent and live-preserving, so it's safe to re-run: a shell we already track keeps its
    /// (fresher) live output, gaining only fields it lacks; its status advances a still-running row to
    /// the server's terminal state but never resurrects one the live stream already settled (the
    /// snapshot may predate that). Unknown shells are appended. Reordered chronologically by launch.
    /// This is the native half of web's server-list ∪ live-overlay merge (`mergeBackgroundShells`).
    public mutating func seedBackground(_ incoming: [BackgroundProc], progress: [TaskProgress] = []) {
        // What an agent or workflow ended with — kept only where the live stream has nothing
        // newer, like the rest of this merge.
        for p in progress where state.taskProgress[p.toolUseId] == nil { state.taskProgress[p.toolUseId] = p }
        for proc in incoming {
            if let i = state.background.firstIndex(where: { $0.id == proc.id }) {
                if state.background[i].command == nil { state.background[i].command = proc.command }
                if state.background[i].description == nil { state.background[i].description = proc.description }
                if state.background[i].outputTail.isEmpty { state.background[i].outputTail = proc.outputTail }
                if state.background[i].startedAt == nil { state.background[i].startedAt = proc.startedAt }
                if state.background[i].kind == nil { state.background[i].kind = proc.kind }
                if state.background[i].taskId == nil { state.background[i].taskId = proc.taskId }
                if state.background[i].endedAt == nil { state.background[i].endedAt = proc.endedAt }
                if state.background[i].reason == nil { state.background[i].reason = proc.reason }
                if state.background[i].exitCode == nil { state.background[i].exitCode = proc.exitCode }
                // Only the server says whether its owner can stop it, so its word is kept on the live row.
                if let stoppable = proc.stoppable { state.background[i].stoppable = stoppable }
                if state.background[i].status == "running" { state.background[i].status = proc.status }
                // The server knows a bg_run by its job record, which a live launch does not carry.
                if proc.kind == "job" { state.background[i].kind = "job" }
            } else {
                state.background.append(proc)
            }
        }
        // Chronological by launch: ISO-8601 timestamps sort lexicographically = chronologically. A row
        // with no timestamp (shouldn't happen with server data) sorts last (`~` > any digit).
        state.background.sort { ($0.startedAt ?? "~") < ($1.startedAt ?? "~") }
    }

    // Correlate every background event to one row: by `toolUseId` (the launching call), else by the
    // runtime's own task id (`shellId`), which is all a completion names when an agent resumed with
    // SendMessage stops again — it is re-announced without its call's id. An empty string is no id:
    // keying on "" made every such completion a row of its own, titled with nothing.
    private mutating func upsertBackground(_ ev: RunEvent) {
        let toolUseID = nonEmpty(str(ev, "toolUseId"))
        let taskID = nonEmpty(str(ev, "shellId"))
        let status = str(ev, "status") ?? "running"
        // Neither the command nor the description is on this event; correlate them from the launching
        // Bash tool_use (bgLaunch).
        let launch = toolUseID.flatMap { bgLaunch[$0] }
        let command = str(ev, "command") ?? launch?.command
        // What a background agent or workflow got done: the last progress, carried by its end.
        if let progress = TaskProgress.from(ev.payload["progress"]) {
            state.taskProgress[progress.toolUseId] = progress
        }
        let index = toolUseID.flatMap { id in state.background.firstIndex { $0.id == id } }
            ?? taskID.flatMap { tid in state.background.firstIndex { $0.taskId == tid || $0.id == tid } }
        // A runner-hosted bg_run's own record states its kind (an engine's shell, agent or workflow
        // states none, and a SubAgent's report is not about a launch listed here): a `service` is
        // not listed, a `job` or `watch` is a `job` (shared `deriveBackgroundShells`).
        let runKind = nonEmpty(str(ev, "subagentRunId")) != nil ? "subagent"
            : nonEmpty(str(ev, "workflowRunId")) != nil ? "workflow" : nil
        let runnerKind = runKind == nil ? nonEmpty(str(ev, "kind")) : nil
        if runnerKind == "service" {
            if let i = index { state.background.remove(at: i) }
            return
        }
        let ended = ["completed", "done", "failed", "killed", "stopped"].contains(status)
        // How a runner-hosted job ended: why a killed one was killed, and its exit code (shared
        // `deriveBackgroundShells`), which its card says.
        let reason = ended && (status == "killed" || status == "stopped") ? nonEmpty(str(ev, "reason")) : nil
        let exitCode = ended ? ev.payload["exitCode"]?.intValue : nil
        if let i = index {
            state.background[i].status = status
            if ended { state.background[i].endedAt = ev.ts ?? state.background[i].endedAt }
            if let reason { state.background[i].reason = reason }
            if let exitCode { state.background[i].exitCode = exitCode }
            // An end is no longer stoppable, whatever the list said while it ran.
            if ended { state.background[i].stoppable = false }
            if runnerKind != nil { state.background[i].kind = "job" }
            if let command { state.background[i].command = command }
            if state.background[i].taskId == nil { state.background[i].taskId = taskID }
        } else {
            // Known only from its end (its launch is outside the loaded window): the notification's
            // own summary — 'Agent "Deep-read the repo" finished' — is still its name.
            let named = BackgroundSummary.parse(str(ev, "summary"))
            let id = toolUseID ?? taskID ?? str(ev, "id") ?? str(ev, "taskId") ?? nextID()
            state.background.append(BackgroundProc(id: id, command: command,
                                                   description: launch?.description ?? named?.title,
                                                   status: status, outputTail: "", startedAt: ev.ts,
                                                   kind: runnerKind != nil ? "job" : runKind ?? named?.kind, taskId: taskID,
                                                   endedAt: ended ? ev.ts : nil, reason: reason, exitCode: exitCode))
        }
    }

    /// Remember what a call that may start background work was, so its receipt can title the tray
    /// row: a background Bash's command AND human description (the command-less background_* events
    /// title the row description-first, like web, and still show the command in the expanded body),
    /// and an Agent's description. A workflow's title arrives on its receipt.
    private mutating func noteLaunch(id: String, name: String, input: JSONValue) {
        if name == "Bash", input["run_in_background"]?.boolValue == true,
           let command = input["command"]?.stringValue {
            let desc = input["description"]?.stringValue
            bgLaunch[id] = (command: command, description: desc?.isEmpty == false ? desc : nil)
        } else if name == "Agent" || name == "Task" {
            taskLaunch[id] = (kind: "agent", description: nonEmpty(input["description"]?.stringValue))
        } else if name == "Workflow" {
            taskLaunch[id] = (kind: "workflow", description: nil)
        }
    }

    /// A launch confirmed by its own receipt must surface in the tray NOW, keyed by its tool_use id —
    /// not wait for a background_task that says it is over (the work is still running, or its end
    /// was never recorded as an event). Each receipt is the runtime's own wording: "…running in
    /// background with ID <id>…" for a shell, "Async agent launched successfully … agentId: <id>" for
    /// an agent run in the background, "Workflow launched in background. Task ID: <id>" for a
    /// workflow. An Agent run inline answers in this same result and so has nothing running. Mirrors
    /// web's deriveBackgroundShells, which builds the list from the launch, not the completion;
    /// background_task/output then update this same row (correlated by toolUseId).
    private mutating func confirmLaunch(id: String, result: String, ts: String?) {
        guard !state.background.contains(where: { $0.id == id }) else { return }
        if let launch = bgLaunch[id], let shellID = BackgroundSummary.shellID(result) {
            state.background.append(BackgroundProc(id: id, command: launch.command, description: launch.description,
                                                   status: "running", outputTail: "", startedAt: ts,
                                                   kind: "shell", taskId: shellID))
        } else if let launch = taskLaunch[id], launch.kind == "agent", let agentID = BackgroundSummary.agentID(result) {
            state.background.append(BackgroundProc(id: id, command: nil, description: launch.description,
                                                   status: "running", outputTail: "", startedAt: ts,
                                                   kind: "agent", taskId: agentID))
        } else if let launch = taskLaunch[id], launch.kind == "workflow", let receipt = BackgroundSummary.workflow(result) {
            state.background.append(BackgroundProc(id: id, command: nil, description: receipt.summary,
                                                   status: "running", outputTail: "", startedAt: ts,
                                                   kind: "workflow", taskId: receipt.taskID))
        }
    }

    /// A live progress frame. Never reopens a task whose end already arrived: a frame buffered
    /// before a reconnect must not replace the last word the end itself carried.
    private mutating func applyTaskProgress(_ ev: RunEvent) {
        guard let progress = TaskProgress.from(ev.payload) else { return }
        if let row = state.background.first(where: { $0.id == progress.toolUseId }), row.status != "running" { return }
        state.taskProgress[progress.toolUseId] = progress
    }

    /// The event kinds a sub-agent's own transcript is made of. Everything else it causes — its end,
    /// its approvals — is session-level and folds as ever.
    private static let subagentEventTypes: Set<RunEventType> = [.assistant, .thinking, .toolUse, .toolResult]
    /// How much of one sub-agent's work is kept in memory. A long research agent makes hundreds of
    /// calls; its opening ones scroll away like the conversation's own.
    static let subagentItemCap = 600

    /// Fold one of a sub-agent's own events into the list kept for the call that started it.
    /// Simpler than the conversation's fold on purpose: a sub-agent's text reaches the stream only as
    /// durable events (no deltas to animate), and a provider error inside one is part of what it did,
    /// not a card that asks the reader to retry anything.
    private mutating func applySubagent(_ ev: RunEvent, parent: String) {
        var list = state.subagentItems[parent] ?? []
        switch ev.type {
        case .assistant:
            let text = str(ev, "text") ?? str(ev, "content") ?? ""
            guard !text.isEmpty else { return }
            if EngineErrors.isApiErrorText(text) || EngineErrors.isUsageLimitErrorText(text) || EngineAuth.isAuthErrorText(text) {
                list.append(.error(id: nextID(), message: text, ts: ev.ts))
            } else {
                list.append(.assistant(AssistantBubble(id: nextID(), text: text, streamingText: "",
                                                       seq: ev.seq, turnId: ev.turnId, ts: ev.ts)))
            }
        case .thinking:
            // Claude Code sends a block's reasoning only as deltas, which never reach a sub-agent's
            // stream: an empty block has nothing to show.
            let text = str(ev, "text") ?? ""
            guard !text.isEmpty else { return }
            list.append(.thinking(ThinkingBlock(id: nextID(), text: text, streamingText: "", seq: ev.seq,
                                                startedTs: ev.ts, finishedTs: ev.ts)))
        case .toolUse:
            let id = str(ev, "id") ?? str(ev, "toolUseId") ?? nextID()
            let name = str(ev, "name") ?? "tool"
            let input = ev.payload["input"] ?? .null
            list.append(.toolCall(ToolCard(id: id, name: name, input: input, result: nil, status: .running,
                                           inputSeq: ev.seq, inputTruncated: ev.truncated, ts: ev.ts)))
        case .toolResult:
            let id = str(ev, "toolUseId") ?? str(ev, "tool_use_id") ?? str(ev, "id")
            let isError = ev.payload["isError"]?.boolValue ?? ev.payload["is_error"]?.boolValue ?? false
            let result = ToolResultContent.text(ev.payload["content"]) ?? str(ev, "result")
            // An agent a sub-agent starts is not put in the tray: its end is reported to that
            // sub-agent, never to this stream, so its row would read "running" for good. It is
            // drawn where it happened, in its parent's list.
            guard let idx = list.lastIndex(where: {
                if case .toolCall(let c) = $0 { return c.status == .running && (id == nil || c.id == id) }
                return false
            }), case .toolCall(var card) = list[idx] else {
                // Its call may be in an older page not loaded yet (`straySubagentResults`).
                if id != nil {
                    straySubagentResults.append(ev)
                    if straySubagentResults.count > Self.strayResultCap { straySubagentResults.removeFirst() }
                }
                return
            }
            card.result = result
            card.resultImages = ToolResultContent.images(ev.payload["content"])
            card.resultHasImage = ToolResultContent.hasImage(ev.payload["content"])
            card.status = isError ? .error : .ok
            card.resultSeq = ev.seq
            card.resultTruncated = ev.truncated
            list[idx] = .toolCall(card)
        default:
            return
        }
        if list.count > Self.subagentItemCap { list.removeFirst(list.count - Self.subagentItemCap) }
        state.subagentItems[parent] = list
    }

    // `background_output` carries the WHOLE current output tail (a capped file snapshot re-sent on
    // each change under the `content` key), not an incremental delta — so replace, don't append.
    private mutating func applyBackgroundOutput(_ ev: RunEvent) {
        let toolUseID = str(ev, "toolUseId")
        guard let id = toolUseID ?? str(ev, "shellId") ?? str(ev, "id") ?? str(ev, "taskId") else { return }
        let snapshot = str(ev, "content") ?? str(ev, "output") ?? str(ev, "chunk") ?? str(ev, "text") ?? ""
        guard !snapshot.isEmpty else { return }
        if let i = state.background.firstIndex(where: { $0.id == id }) {
            state.background[i].outputTail = snapshot
        } else {
            let launch = toolUseID.flatMap { bgLaunch[$0] }
            state.background.append(BackgroundProc(id: id, command: launch?.command, description: launch?.description,
                                                   status: "running", outputTail: snapshot, startedAt: ev.ts))
        }
    }

    private mutating func applyStatus(_ ev: RunEvent) {
        if let s = str(ev, "status"), let st = RunStatus(rawValue: s) { setStatus(st) }
    }

    // MARK: - helpers

    private mutating func nextID() -> String { idSeq += 1; return "\(idPrefix)\(idSeq)" }
    private func str(_ ev: RunEvent, _ key: String) -> String? { ev.payload[key]?.stringValue }
    private func nonEmpty(_ s: String?) -> String? { s?.isEmpty == false ? s : nil }
    /// Parse the `user` event's `attachments` array (`[{id, mime, name, width?, height?}]`) into refs,
    /// dropping any element without an `id`; a size that isn't two positive whole numbers is left
    /// off. Older runners may send `images` (id-only) instead — not handled here since current
    /// runners always emit `attachments`.
    private func attachments(_ v: JSONValue?) -> [TurnAttachment] {
        guard case .array(let a)? = v else { return [] }
        return a.compactMap { el in
            guard let id = el["id"]?.stringValue else { return nil }
            let size = ImageSize(el)
            return TurnAttachment(id: id, mime: el["mime"]?.stringValue, name: el["name"]?.stringValue,
                                  width: size?.width, height: size?.height)
        }
    }
}

/// What a `turn_end` says about the turn it closes, and what the transcript says back.
///
/// The runner has always reported this — `turn_end` carries the engine's `subtype` — but none of
/// the four emitters sends `status`, which is the only key `endTurn` used to read.
enum TurnOutcome {
    /// Stated the way round that survives a failure nobody has thought of yet: these are the four
    /// runners' words for a turn that FINISHED — `success` (claude/anthropic/deepseek/opencode) and
    /// `completed` (codex/kimi) — and anything else is a turn that did not.
    static func finished(_ subtype: String) -> Bool { subtype == "success" || subtype == "completed" }

    /// The engine's own word for it (`error_during_execution`) is a diagnosis, not something to
    /// show a reader — so this says what happened and what to do about it, in the catalog's words
    /// (web `sessions.transcriptTurnEndedWithoutReply`). Kept in English; drawn by `OrbitL10n.storedLine`.
    static let endedWithoutReply = OrbitL10n(.en).t(OrbitL10n.Sessions.transcriptTurnEndedWithoutReply)
}

/// Readying an engine's raw stderr line for the transcript — the native half of the web
/// transcript's `stripAnsi` / `LEADING_TIMESTAMP` / `isBenignEngineStderr`.
private enum ToolFailure {
    /// Return the named tool for verification failures, or nil for parser failures that omit it.
    /// Anything else is ordinary engine stderr and stays on the diagnostic-row path.
    static func parse(_ line: String) -> (tool: String?, reason: String)? {
        guard let marker = line.range(of: "error=", options: .caseInsensitive) else { return nil }
        let tail = String(line[marker.lowerBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
        let rest = String(tail.dropFirst("error=".count))
        let lower = rest.lowercased()
        if let separator = lower.range(of: " verification failed:") {
            let toolEnd = rest.index(rest.startIndex, offsetBy: separator.lowerBound.utf16Offset(in: lower))
            let tool = String(rest[..<toolEnd])
            let reasonStart = rest.index(rest.startIndex, offsetBy: separator.upperBound.utf16Offset(in: lower))
            return (tool: tool, reason: String(rest[reasonStart...]))
        }
        if lower.hasPrefix("failed to parse function arguments") {
            return (tool: nil, reason: String(tail.dropFirst("error=".count)))
        }
        return nil
    }
}

private enum EngineStderr {
    // A pattern that fails to compile leaves the text untouched rather than dropping the line: a
    // stderr shown with its escape codes still says why the turn failed.
    private static let ansi = try? NSRegularExpression(pattern: "\u{1B}\\[[0-9;?]*[ -/]*[@-~]")
    private static let leadingTimestamp = try? NSRegularExpression(pattern: "^\\d{4}-\\d{2}-\\d{2}T[\\d:.]+Z?\\s*")

    /// Trimmed and stripped of ANSI colour codes. The runner strips them at the source now
    /// (runner-go/ansi.go), but every event stored before that still carries them, and the ESC byte
    /// is invisible in a SwiftUI `Text` — what would show is literal "[31m" garbage.
    static func clean(_ raw: String) -> String {
        strip(ansi, from: raw).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// The key two occurrences of one line fold on: the line minus its leading ISO-8601 timestamp.
    static func foldKey(_ line: String) -> String { strip(leadingTimestamp, from: line) }

    /// A tracing-style logger's whole preamble — stamp, level, the module that logged it — and the
    /// words after it (web's `TRACING_LINE`).
    private static let tracingLine = try? NSRegularExpression(
        pattern: "^(\\d{4}-\\d{2}-\\d{2}T[\\d:.]+Z?)\\s+(TRACE|DEBUG|INFO|WARN|ERROR)\\s+([\\w:]+):\\s+([\\s\\S]+)$")

    /// A logged line's words for a person: what follows the preamble, or the whole line when it has
    /// none (web's `parseEngineLogLine`).
    static func logText(_ line: String) -> String {
        guard let tracingLine,
              let match = tracingLine.firstMatch(in: line, range: NSRange(line.startIndex..., in: line)),
              let words = Range(match.range(at: 4), in: line) else { return line }
        return String(line[words])
    }

    /// A verification error whose explanation continues on the following stderr event ends in a
    /// colon. A timestamped line always starts a new logger record, even if its text also ends in
    /// one.
    static func canStartContinuation(_ line: String) -> Bool {
        line.localizedCaseInsensitiveContains("verification failed:") &&
            line.trimmingCharacters(in: .whitespacesAndNewlines).hasSuffix(":")
    }

    static func startsNewLog(_ line: String) -> Bool {
        guard let leadingTimestamp else { return false }
        let range = NSRange(line.startIndex..., in: line)
        return leadingTimestamp.firstMatch(in: line, range: range) != nil
    }

    /// Does this line say nothing about the session? Both lines below are noise Orbit's own env
    /// injection provokes: a configured provider (DeepSeek, …) borrows the claude runtime by having
    /// an auth token, the provider's endpoint and the provider's model id put in the CLI's
    /// environment, and the CLI remarks on each. An error row for them opened every such session,
    /// and ran every turn, on what looked like a failed turn.
    ///
    ///  - "⚠ claude.ai connectors are disabled because ANTHROPIC_API_KEY or another auth source is
    ///    set …", once per start. Its advice would break the very provider the user picked.
    ///  - "[claude-code:unrecognized_model] {"model":"deepseek-v4-pro","query_source":"sdk"}", once
    ///    per request the CLI issues. It reports an id absent from the CLI's built-in model table,
    ///    not a request that failed — the endpoint is the provider's own and answers for it.
    ///
    /// Deliberately a list of known lines rather than a "warnings aren't errors" rule: the reason
    /// stderr is surfaced at all is that a runtime's only account of why it failed to come up
    /// arrives there. Mirrors the web transcript's `isBenignEngineStderr`.
    private static let benignMarkers = ["claude.ai connectors are disabled", "[claude-code:unrecognized_model]"]

    static func isBenign(_ line: String) -> Bool { benignMarkers.contains(where: line.contains) }

    /// Compatibility for system events persisted by a runner before `payload.diagnostic` was
    /// added: the diagnostic runner-go's `codexStderrDiagnostic` attaches to the same line now, by
    /// its rules and codes (web parity: `legacyRecoverableDiagnostic`). These auxiliary failures
    /// are known to be non-fatal; every other old stderr line must retain the error path.
    static func legacyRecoverableDiagnostic(_ line: String) -> [String: JSONValue]? {
        let lower = line.lowercased()
        let tokenInvalidated = lower.contains("token_invalidated") || lower.contains("token has been invalidated")
        func degraded(_ component: String, _ code: String, phase: String?) -> [String: JSONValue] {
            var diagnostic: [String: JSONValue] = [
                "component": .string(component), "severity": .string("WARN"), "impact": .string("degraded"),
                "recoverable": .bool(true), "code": .string(code),
            ]
            if let phase { diagnostic["phase"] = .string(phase) }
            return diagnostic
        }
        // Codex's sandbox setup asks for the system bubblewrap and falls back to its bundled copy
        // (docs/mocks/codex-sandbox-fix-with-agent). A current runner sends this structured; events
        // stored before it did are recognized here so the warning and its action survive.
        if lower.contains("could not find bubblewrap on path") {
            return degraded("sandbox", "bubblewrap_missing", phase: "startup")
        }
        if lower.contains("codex_models_manager") && lower.contains("failed to refresh available models") {
            if lower.contains("401") && tokenInvalidated {
                return degraded("model_catalog", "token_invalidated", phase: "startup")
            }
            // A failed refresh is non-fatal whatever its cause: Codex keeps the catalog it had. The
            // refresh also runs mid-turn, so these carry no phase.
            let timeout = lower.contains("timed out") || lower.contains("timeout")
            return degraded("model_catalog", timeout ? "timeout" : "refresh_failed", phase: nil)
        }
        if lower.contains("rmcp::transport::worker") && lower.contains("401") && tokenInvalidated {
            return degraded("mcp_transport", "token_invalidated", phase: "startup")
        }
        return nil
    }

    private static let requestID = try? NSRegularExpression(pattern: "request id:\\s*\\S+", options: .caseInsensitive)
    private static let cfRay = try? NSRegularExpression(pattern: "cf-ray:\\s*\\S+", options: .caseInsensitive)

    /// The key two reports of one recoverable diagnostic fold on — web's `diagnosticSeen` key. With a
    /// code, the code is the diagnosis and the message is left out: a model refresh carries a fresh
    /// request and cf-ray id on every attempt. Without one, the message counts, minus those ids and
    /// its leading timestamp.
    static func diagnosticFoldKey(component: String?, phase: String?, severity: String?, impact: String?,
                                  recoverable: Bool?, code: String?, message: String) -> String {
        var stable = ""
        if code == nil {
            stable = replace(requestID, in: message, with: "request id: <id>")
            stable = foldKey(replace(cfRay, in: stable, with: "cf-ray: <id>"))
        }
        return [component ?? "", phase ?? "", severity ?? "", impact ?? "",
                recoverable.map { $0 ? "true" : "false" } ?? "", code ?? "", stable].joined(separator: "\u{0}")
    }

    private static func replace(_ re: NSRegularExpression?, in s: String, with template: String) -> String {
        guard let re else { return s }
        return re.stringByReplacingMatches(in: s, range: NSRange(s.startIndex..., in: s), withTemplate: template)
    }

    private static func strip(_ re: NSRegularExpression?, from s: String) -> String { replace(re, in: s, with: "") }
}

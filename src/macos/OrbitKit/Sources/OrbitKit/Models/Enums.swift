import Foundation

// String values are kept 1:1 with src/shared/src/enums.ts (which is itself kept in sync
// by string with the Prisma schema). Changing a value means updating all three.

/// Lifecycle of an interactive session (and its run on a runner).
public enum RunStatus: String, Codable, Sendable {
    case pending = "PENDING"
    case running = "RUNNING"
    case succeeded = "SUCCEEDED"
    case failed = "FAILED"
    case cancelled = "CANCELLED"
    /// Process alive, parked waiting for the next user turn.
    case awaitingInput = "AWAITING_INPUT"
    /// A turn was interrupted by the user; the session stays alive.
    case interrupted = "INTERRUPTED"
    /// Forward compatibility: a status word this build does not know. Decoding maps any such
    /// word here instead of failing the whole row (and with it the whole list). It is neither
    /// live nor terminal, and reads as the neutral ``SessionRunState/ended``.
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = RunStatus(rawValue: raw) ?? .unknown
    }

    /// Statuses where the session is live / resumable (composer should allow sending).
    public var isLive: Bool {
        switch self {
        case .running, .awaitingInput, .interrupted: return true
        default: return false
        }
    }

    /// The run is over: nothing more can be delivered to it without a resume. Not the inverse of
    /// `isLive` — `pending` is neither (the session is queued, waiting for a runner).
    public var isTerminal: Bool {
        switch self {
        case .succeeded, .failed, .cancelled: return true
        default: return false
        }
    }
}

/// Product-facing execution state. Unlike ``SessionState``, this dimension says only what the
/// run is doing or how it ended; moving a session between Open, Completed and Trash never changes
/// it. New control planes send this as `runState`; older ones use raw ``RunStatus`` plus end reason,
/// with ``SessionState`` used only by slim payloads that omit raw status entirely.
/// There is exactly one neutral terminal state. The earlier cancelled/dormant/ended trio was a
/// permutation of (status, endReason) that no behaviour distinguished — resume eligibility never
/// consults endReason — so three glyphs implied a difference the server did not have. Which
/// deliberate act ended a run is not a run outcome: a session the user filed is already identified
/// by ``SessionLifecycleState/completed``, and the rest belongs in prose.
public enum SessionRunState: String, Codable, Sendable {
    case queued = "QUEUED"
    case running = "RUNNING"
    case awaitingInput = "AWAITING_INPUT"
    /// A turn was interrupted; the session itself is alive and schedulable. Not terminal.
    case interrupted = "INTERRUPTED"
    case succeeded = "SUCCEEDED"
    case failed = "FAILED"
    /// The single neutral terminal state: the run stopped without a success/failure verdict.
    case ended = "ENDED"
    /// Forward compatibility: an unknown future value falls through to the legacy fields.
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = SessionRunState(rawValue: raw) ?? .unknown
    }

    /// Whether work is currently in flight or waiting inside a live runner process.
    public var isLive: Bool {
        switch self {
        case .queued, .running, .awaitingInput, .interrupted: return true
        default: return false
        }
    }

    /// The run state a payload with the new session fields reads as (web `runStateFromPhaseFields`), or nil
    /// when `phase` or `released` is absent (an older server), which keeps the legacy reading. A release is
    /// Failed only when the last turn failed and nobody asked for an end; Finished only by `workFinished`
    /// (else the end reason or a settled landing); any other release is Ended. A held session reads its
    /// phase: queued, running, or waiting on its reply. `activity` is TURN on every queued or running row (and on
    /// a parked session whose engine runs its own turn), so only another activity (a background job, a wait) on a
    /// RUNNING phase means no turn is running: that reads as parked.
    public static func fromPhaseFields(phase: SessionPhase?, released: Bool?,
                                       lastTurnOutcome: SessionTurnOutcome?, endReason: String?,
                                       workFinished: Bool? = nil, activity: String? = nil,
                                       isLanding: Bool = false, legacyStatus: RunStatus? = nil) -> SessionRunState? {
        guard let phase, let released else { return nil }
        if released {
            return afterRelease(endReason: endReason, lastTurnOutcome: lastTurnOutcome,
                                workFinished: workFinished, isLanding: isLanding)
        }
        switch phase {
        case .pending: return .queued
        case .running:
            // The legacy run status decides first, as web's `dispatchedTurnInFlight` does: a dispatched turn
            // (RUNNING, PENDING) is running; a parked session (AWAITING_INPUT) stays parked even while its engine
            // runs its own turn or a sub-agent (activity TURN). Any other word reads the activity.
            switch legacyStatus {
            case .running?, .pending?: return .running
            case .awaitingInput?: return .awaitingInput
            default:
                let other = activity ?? ""
                return other.isEmpty || other == "TURN" ? .running : .awaitingInput
            }
        case .idle:    return lastTurnOutcome == .interrupted ? .interrupted : .awaitingInput
        }
    }

    /// Resolve the new field first, then raw runner status + end reason. The legacy mixed
    /// `sessionState` is intentionally not allowed to override a raw state: an old completed row
    /// commonly says `sessionState=COMPLETED` while its actual run status is CANCELLED.
    public static func resolve(_ runState: SessionRunState?,
                               legacy _: SessionState?,
                               status: RunStatus,
                               endReason: String? = nil) -> SessionRunState {
        if let runState, runState != .unknown { return runState }
        switch status {
        case .pending:       return .queued
        case .running:       return .running
        case .awaitingInput: return .awaitingInput
        case .succeeded:     return .succeeded
        case .failed:        return .failed
        case .interrupted:
            // A bare INTERRUPTED means a turn was stopped, not the session; it stays live.
            // Any recorded reason means the session itself was ended.
            return (endReason ?? "").isEmpty ? .interrupted : .ended
        case .cancelled:
            // Every deliberate end — filed, ended, stopped, deleted, task-driven — plus the
            // retired PARKED-era 'idle'/'orphaned' reasons settle here. None of them differ in
            // what the user can do next.
            return .ended
        case .unknown:
            // A status word this build does not know: never running, and no outcome is claimed.
            return .ended
        }
    }

    /// Optional-status variant for deliberately slim detail payloads. Only when both new and raw
    /// execution fields are absent may the old mixed state stand in for an execution state.
    public static func resolveOptional(_ runState: SessionRunState?,
                                       legacy sessionState: SessionState?,
                                       status: RunStatus?,
                                       endReason: String? = nil) -> SessionRunState? {
        if let runState, runState != .unknown { return runState }
        if let status {
            return resolve(nil, legacy: nil, status: status, endReason: endReason)
        }
        guard let sessionState else { return nil }
        switch sessionState {
        case .queued:        return .queued
        case .running:       return .running
        case .awaitingInput: return .awaitingInput
        case .completed:     return .succeeded
        case .failed:        return .failed
        case .interrupted:   return .interrupted
        // The legacy vocabulary still splits the neutral terminals; the run states no longer do.
        case .dormant, .cancelled, .ended: return .ended
        case .deleted, .unknown: return nil
        }
    }
}

/// The session's lifecycle membership. This dimension is independent from ``SessionRunState``: a failed
/// run may be Completed and a succeeded run may remain Open.
public enum SessionLifecycleState: String, Codable, Sendable {
    case open = "OPEN"
    case completed = "COMPLETED"
    case trash = "TRASH"
    /// Forward compatibility: callers should use their endpoint/scope fallback for this value.
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        // `ARCHIVED` is the pre-Completed transport spelling. Keep accepting it throughout the
        // rolling migration, but normalize immediately so no archive semantics escape decoding.
        self = raw == "ARCHIVED" ? .completed : (SessionLifecycleState(rawValue: raw) ?? .unknown)
    }
}

/// What a session's `pendingApprovals` is counting, when one word says it better than "approval".
///
/// Three kinds are named, and each is named because the generic word describes something that is
/// not happening:
///
///   * `OWNER_CONFIRMATION` — everything counted is an OWNER_CONFIRMED task's run waiting for its
///     owner to confirm it done, so the row says that instead of "Waiting for approval".
///   * `OWNER_ITEM` — everything counted is one of the four things a project waits on its owner in
///     person for (§7.6 V13), so the row says the oldest item's own word (`NeedsYouLogic.kindWord`):
///     `Escalated to you`, `Paused`, `Approve merge to main`, `Question from coordinator`. Nobody is
///     approving anything there either — on a project whose coordinator is switched off, the item is
///     the owner's precisely because nobody else will take it.
///   * `START_REQUEST` — a project nobody has started, whose coordinator has asked to start it: the
///     row says `Ready to start` (`StartProject.readyToStart`), over the "Start this project?" card
///     in the conversation. Nobody is approving anything there either, and nothing is blocked on
///     it, so the row is not one of the sessions that need you (`SessionGrouping.countsOnlyAStart`).
///
/// A kind this client does not know decodes as ``unknown`` — and every reader treats it exactly like
/// a missing one — because a runner and a control plane self-update on their own schedule and a
/// description must never be the reason a payload fails to decode.
public enum SessionWaitingKind: String, Codable, Sendable {
    case ownerConfirmation = "OWNER_CONFIRMATION"
    case ownerItem = "OWNER_ITEM"
    case startRequest = "START_REQUEST"
    /// An OPEN project whose coordinator asked its owner to record it done: the row says "Ready to
    /// close", over the "Is this project done?" card.
    case doneRequest = "DONE_REQUEST"
    /// A project that looks finished and that its coordinator did not ask about within the
    /// project's escalation window: the row says "Record as done…".
    case recordAsDone = "RECORD_AS_DONE"
    /// Everything counted is one or more open `request_owner_action` requests this session asked,
    /// all of ONE kind (`ownerRequests`): the row says that kind's word — "Decision for you",
    /// "Key needed", "Steps for you" or "Confirm for you". Two kinds on one row are a mix and keep
    /// "Waiting for approval" (the shared copy's `ownerRequestRowWord`).
    case ownerRequest = "OWNER_REQUEST"
    /// Everything counted is PENDING task moves waiting on this session — the ones it asked for and
    /// the ones into a project it coordinates (`taskMoves`): the row says "Approve task move" or
    /// "Approve N task moves", and the card in the conversation approves them all at once.
    case moveRequest = "MOVE_REQUEST"
    /// Forward-compatibility floor: no named kind, which is also what an older control plane sends.
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = SessionWaitingKind(rawValue: raw) ?? .unknown
    }
}

/// Which of the five things a project waits on its OWNER in person for (contract §7.6 V13).
///
/// The server's `ownerItemKind`: the merge they confirm, the question their coordinator asked, the
/// exception that became theirs however it got there, the pause only they can lift, and work that
/// reached main without their confirmation. An exception the coordinator is still working on is not
/// one of these and never arrives here — the owner is not told about work that is already being done.
///
/// A kind this client does not know decodes as ``unknown``, which the banner skips rather than
/// naming: a control plane that learns a sixth kind must not make a session row fail to decode.
public enum OwnerItemKind: String, Codable, Sendable {
    case promotionApproval = "PROMOTION_APPROVAL"
    case coordinatorQuestion = "COORDINATOR_QUESTION"
    case escalated = "ESCALATED"
    case fusePaused = "FUSE_PAUSED"
    /// Work that reached main without the owner's confirmation (§10.7): the owner's from birth, and
    /// counted like the four above (owner 2026-10-28, §7.6 V13).
    case landedWithoutConfirmation = "LANDED_WITHOUT_CONFIRMATION"
    /// Forward-compatibility floor.
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = OwnerItemKind(rawValue: raw) ?? .unknown
    }
}

/// What one `request_owner_action` request asks the owner for — the four kinds the owner request
/// card and the session row both name (`@orbit/shared`'s `SessionOwnerRequestKind`).
///
/// A kind this client does not know decodes as ``unknown`` and is not named anywhere: a control
/// plane that learns a fifth kind must not make a session row fail to decode.
public enum SessionOwnerRequestKind: String, Codable, Sendable {
    case decision = "DECISION"
    case secret = "SECRET"
    case manualStep = "MANUAL_STEP"
    case confirm = "CONFIRM"
    case wikiCreate = "WIKI_CREATE"
    case landingPolicyChange = "LANDING_POLICY_CHANGE"
    case publicPreview = "PUBLIC_PREVIEW"
    /// Forward-compatibility floor.
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = SessionOwnerRequestKind(rawValue: raw) ?? .unknown
    }

    /// The session row's word for a request of this kind — `@orbit/shared`'s
    /// `OWNER_REQUEST_ROW_WORDS`, word for word. Nil for a kind this build cannot name, and the row
    /// then keeps its long-standing "Waiting for approval".
    public var rowWord: String? {
        switch self {
        case .decision:   return "Decision for you"
        case .secret:     return "Key needed"
        case .manualStep: return "Steps for you"
        case .confirm:    return "Confirm for you"
        case .wikiCreate: return "Create wiki"
        case .landingPolicyChange: return "Landing policy"
        case .publicPreview: return "Public preview"
        case .unknown:    return nil
        }
    }
}

/// Legacy mixed lifecycle/filing state. Kept only as a compatibility fallback while old control
/// planes are still in use; new presentation reads ``SessionRunState`` and ``SessionLifecycleState``.
public enum SessionState: String, Codable, Sendable, CaseIterable {
    case queued = "QUEUED"
    case running = "RUNNING"
    case awaitingInput = "AWAITING_INPUT"
    case dormant = "DORMANT"
    case completed = "COMPLETED"
    case failed = "FAILED"
    case cancelled = "CANCELLED"
    case interrupted = "INTERRUPTED"
    case ended = "ENDED"
    case deleted = "DELETED"
    /// Forward-compatibility floor. Presentation treats it exactly like a missing state and falls
    /// back to the low-level run status rather than failing the containing payload.
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = SessionState(rawValue: raw) ?? .unknown
    }
}

/// Health of a registered runner machine.
public enum RunnerStatus: String, Codable, Sendable {
    case online = "ONLINE"
    case offline = "OFFLINE"
    case draining = "DRAINING"
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = RunnerStatus(rawValue: raw) ?? .unknown
    }
}

/// Claude Code permission modes (map 1:1 to `--permission-mode`).
public enum PermissionMode: String, Codable, Sendable, CaseIterable {
    case `default` = "default"
    case acceptEdits = "acceptEdits"
    case plan = "plan"
    case auto = "auto"
    case dontAsk = "dontAsk"
    case bypass = "bypassPermissions"
}

/// Lifecycle of a human-facing work item (Task).
public enum TaskStatus: String, Codable, Sendable {
    case open = "OPEN"
    case inProgress = "IN_PROGRESS"
    case done = "DONE"
    case cancelled = "CANCELLED"
    case failed = "FAILED"
}

/// Normalized run-event types streamed runner → control plane → client.
///
/// Decodes unknown strings to `.unknown` so a newer server event never breaks the stream.
public enum RunEventType: String, Codable, Sendable {
    case system
    case assistant
    case textDelta = "text_delta"
    case thinking
    case thinkingDelta = "thinking_delta"
    case toolUse = "tool_use"
    /// Live-only snapshot of a still-running foreground shell's captured output. The runner sends
    /// the whole capped snapshot each time (rather than a delta), correlated by `toolUseId`.
    case toolOutput = "tool_output"
    case toolResult = "tool_result"
    case status
    case error
    case result
    case user
    /// How far a user message got on its way into the engine's conversation, published by the
    /// runner after the `user` event that opens the turn (which carries the first state itself):
    /// enqueued → written → acknowledged, or failed with a reason. Payload:
    /// `{ turnId, delivery, reason?, retryable? }`. Durable, and named by `turnId` in the payload
    /// rather than by the event's own attribution — a delivery settles on the writer's schedule,
    /// so the turn in progress when it does is often a different one.
    case userDelivery = "user_delivery"
    case turnEnd = "turn_end"
    /// The engine's guess at the person's next message, filed after a turn ended against that turn
    /// (`{ text, source }`; docs/prompt-suggestions-design.md). Durable, never a transcript row: the
    /// reducer keeps it as `TranscriptState.promptSuggestion` while it is still the newest of
    /// `user` / `turn_end` / itself, and the composer offers it.
    case promptSuggestion = "prompt_suggestion"
    case interrupt
    case approvalRequest = "approval_request"
    case approvalResolved = "approval_resolved"
    /// A queued turn was added or withdrawn on another client. Live-only nudge; the focused
    /// console re-fetches GET /sessions/:id/turns, the durable source of truth.
    case queuedTurnsChanged = "queued_turns_changed"
    /// Settings › Translation: an agent reply (an `assistant` text block) or a prompt suggestion was
    /// translated into the owner's language, or its translation failed. Live-only at seq 0; the
    /// durable record is the `translation` key the server writes into that event's own payload,
    /// which every replay carries. Payload: `{ of, lang, text }` or `{ of, lang, failed: true }`.
    case translation
    case backgroundTask = "background_task"
    case backgroundOutput = "background_output"
    /// How far a background sub-agent or workflow has got — relayed from Claude Code's
    /// `task_started`/`task_progress` frames, keyed by the launching Agent/Workflow call's
    /// `toolUseId`. Live-only: each one restates the whole picture, and the last one rides the
    /// durable `background_task` that ends the task as its `progress`.
    case taskProgress = "task_progress"
    /// The server refusing to replay this connection's gap: the cursor is further behind than
    /// `SSE_GAP_CAP` (1000 renderable events), so instead of history it sends this one order —
    /// throw the loaded window away and re-seed from a tail page. Rides seq 0 like the other
    /// live-only control events. Handled in `ConsoleModel.run()`; web parity (`reseed`).
    case resync
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = RunEventType(rawValue: raw) ?? .unknown
    }

    /// Durable events are persisted, replayed on reconnect, and deduped by seq. The
    /// animation/live-only types below never are. Do not infer durability from a zero seq:
    /// runner-emitted tool/background output snapshots can carry a nonzero counter value.
    public var isDurable: Bool {
        switch self {
        case .textDelta, .thinkingDelta, .toolOutput, .approvalRequest, .approvalResolved,
             .queuedTurnsChanged, .translation, .backgroundOutput, .taskProgress, .resync:
            return false
        default:
            return true
        }
    }
}

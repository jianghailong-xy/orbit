import Foundation

// Swift mirror of the control-plane wire protocol in `src/shared/src/realtime.ts` — the
// user-scoped SSE stream (`GET /api/events`) that pushes coarse lifecycle / status / approval /
// background events for ALL of the user's sessions, replacing list polling. Keep the two in
// lockstep. See docs/realtime-control-plane-stream.md.

/// Control-plane event types. `.unknown` is the forward-compat floor: a server that ships a new
/// type must not break an older client, so unrecognized strings decode to it (and are ignored).
public enum ControlEventType: String, Codable, Sendable {
    case sessionCreated = "session.created"
    case sessionUpdated = "session.updated"
    case sessionEnded = "session.ended"
    case sessionError = "session.error"
    case approvalRequested = "approval.requested"
    case approvalResolved = "approval.resolved"
    case backgroundTask = "background.task"
    /// A task / agent the owner can see changed — usually an agent's MCP task_*/agent_* call.
    /// Task payloads on current servers name bounded rows or explicitly request resync; legacy
    /// payloads remain coarse reload nudges. Agent changes are still list nudges.
    case taskChanged = "task.changed"
    case agentChanged = "agent.changed"
    /// Owner-level libraries. These are USER-scoped: `sessionId` is empty (see ControlEvent).
    case taskListChanged = "task.list.changed"
    /// A project changed: refresh the project's index and sidebar summaries.
    case projectChanged = "project.changed"
    case tagChanged = "tag.changed"
    /// One of the owner's session folders was created, renamed or deleted: a nudge to re-read
    /// `GET /session-folders`. A session moved between folders is a `session.updated` instead,
    /// whose summary carries the new `folderId`.
    case folderChanged = "folder.changed"
    case providerChanged = "provider.changed"
    /// A project's pending criteria decisions changed — a loosening edit was held for the owner, or
    /// the owner decided one. USER-scoped; `data` names the project (`ControlResourceChanged`): a
    /// nudge to re-read that project's pending decisions, and nothing else.
    case projectCriteriaDecisionsChanged = "project.criteria_decisions.changed"
    /// One of the owner's watches changed — made, edited, paused, resumed, stopped, matched, expired,
    /// or a delivery of it delivered or dead-lettered. USER-scoped; `data` names the watch and
    /// nothing else: a nudge to re-read the watch list (docs/watch-contract.md §8.1).
    case watchChanged = "watch.changed"
    /// One of the owner's wiki spaces changed — a proposal recorded, ops decided in Review, the
    /// space's settings or bindings moved. USER-scoped like the three above. `data` names the SPACE
    /// and nothing else (contract `realtime.redaction`): a nudge to re-read the Wiki pages and the
    /// Review queue, never the session list, and nothing depends on it arriving at all.
    case wikiChanged = "wiki.changed"
    /// The account's Open list may read differently now (docs/realtime-control-plane-stream.md
    /// §4.8). USER-scoped; `data` carries the list's version (`ControlListChanged`). Sent only to a
    /// stream that declared `?hints=list_changed` (`URLSessionControlStream`): a hint to make one
    /// conditional delta read, never a change in itself.
    case sessionsListChanged = "sessions.list_changed"
    /// One of the account's owner requests was filed, answered, declined, withdrawn or expired
    /// (docs/realtime-control-plane-stream.md §4.9). USER-scoped; `data` carries the pending set's
    /// version (`ControlListChanged`). Sent only to a stream that declared `?hints=owner_requests`.
    case ownerRequestsChanged = "owner_requests.changed"
    /// The server started, kept or stopped skipping a failing translator (circuit breaker, board
    /// docs/ux/translation-failure-policy.html frame 6). USER-scoped: a nudge to re-read `GET /users/me`
    /// for `translationUnavailableUntil`. Not sent when the skip simply runs out: the client times that.
    case translationStatusChanged = "translation.status_changed"
    /// The owner's account preferences (`PATCH /users/me/preferences`) changed on another tab or device.
    /// USER-scoped: a nudge to re-read `GET /users/me` so preferences like `uiLanguage` and `theme` sync live.
    case preferencesChanged = "preferences.changed"
    /// One write to the owner's Drive committed (docs/drive-technical-design.md §5.4). USER-scoped: a
    /// nudge to re-read what the Drive page shows.
    case driveChanged = "drive.changed"
    /// An agent's directory sync into Drive started, moved or ended (docs/drive-directory-sync-design.md):
    /// a nudge to re-read `GET /drive/syncs` for the uploads popover.
    case driveSync = "drive.sync"
    case notification = "notification"
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = ControlEventType(rawValue: raw) ?? .unknown
    }
}

/// The envelope every control-plane event ships in. One connection carries many sessions, so
/// each event names its scope; `agentId` lets per-agent lists filter client-side.
public struct ControlEvent: Codable, Equatable, Sendable {
    public let type: ControlEventType
    /// The session this event is about — EMPTY for the user-scoped library events
    /// (`task.list.changed` / `tag.changed` / `folder.changed` / `provider.changed`), which belong
    /// to the owner rather than to any session. Still non-optional: the keepalive ping omits the
    /// field entirely, and that's what makes it fail to decode (see SSEDecoding.controlEvent).
    public let sessionId: String
    public let agentId: String?
    public let ts: String
    /// Typed per `type` — decode with `payload(_:)`.
    public let data: JSONValue?

    public init(type: ControlEventType, sessionId: String, agentId: String?, ts: String,
                data: JSONValue?) {
        self.type = type
        self.sessionId = sessionId
        self.agentId = agentId
        self.ts = ts
        self.data = data
    }

    /// Decode `data` as one of the typed payloads below (round-trips through JSON, so the
    /// payload structs stay plain `Codable` mirrors of the TypeScript shapes). nil when the
    /// payload is absent or doesn't match — callers treat that as "ignore the event".
    public func payload<T: Decodable>(_ type: T.Type) -> T? {
        guard let data, let bytes = try? JSONEncoder().encode(data) else { return nil }
        return try? JSONDecoder().decode(T.self, from: bytes)
    }
}

/// `data` for `session.created` / `session.updated`: the slim list-row summary, field-aligned
/// with the `GET /sessions` list row so the client can upsert it wholesale (decision Q2).
public struct ControlSessionSummary: Codable, Equatable, Sendable {
    public struct AgentRef: Codable, Equatable, Sendable {
        public let id: String
        public let name: String?
        public let model: String?
        /// Sent by the control plane (`realtime.service.ts` selects it alongside name/model). Decoded
        /// here so the payload round-trips; `SessionUpsert` still prefers the row's own richer agent.
        public let effort: String?
    }
    public let id: String
    /// Work item whose live run this session represents. New servers include it so task list
    /// running/queued overlays can refresh by id; nil also covers ordinary conversations and
    /// rolling-version servers that omit the field.
    public let taskId: String?
    public let title: String?
    public let status: RunStatus
    /// Explicit low-level runner state; `status` is retained for older control planes.
    public let runStatus: RunStatus?
    @LenientSessionField public private(set) var phase: SessionPhase?
    @LenientSessionField public private(set) var released: Bool?
    @LenientSessionField public private(set) var workFinished: Bool?
    @LenientSessionField public private(set) var lastTurnOutcome: SessionTurnOutcome?
    @LenientSessionField public private(set) var waitingOn: SessionWaitingOn?
    @LenientSessionField public private(set) var holdReason: SessionHoldReason?
    /// The Background mark's inputs, beside the facts. `activity` is doubly optional for `retryAt`'s reason:
    /// `nil` is a server that never sends the key (keep the row's), `.some(nil)` is this server saying the
    /// session is doing nothing beyond its status. `runningBgCount` is never null: nil keeps the row's.
    public let activity: String??
    public let runningBgCount: Int?
    public let sandboxQueued: Bool?
    /// An omitted key preserves the row's count. An explicit null clears the badge.
    public let createdTasksActive: SessionCreatedTasksActive??
    /// Server-normalized state, omitted by older control planes.
    public let sessionState: SessionState?
    /// Orthogonal execution state and lifecycle location, omitted by older control planes.
    public let endReason: String??
    public let runState: SessionRunState?
    public let lifecycleState: SessionLifecycleState?
    public let capabilities: SessionCapabilities?
    public let agentId: String?
    public let agent: AgentRef?
    /// Doubly optional because absent means an older server (preserve the loaded row), while an
    /// explicit null means this Session stopped coordinating a Project (clear the badge/link).
    public let projectId: String??
    public let projectTitle: String??
    /// Absent preserves membership from the list; explicit null removes it.
    public let projectMembership: SessionProjectMembership??
    public let pendingApprovals: Int
    /// What `pendingApprovals` is counting, when one word says it better than "approval" — see
    /// `SessionWaitingKind`. The server overwrites it together with the count, so the row reads it
    /// the same way: a summary that carries a count and no kind is a count of approvals, and the
    /// row that read "Waiting for your confirmation" stops saying so when the answer lands.
    public let waitingKind: SessionWaitingKind?
    /// The four owner items waiting on this conversation (§7.6 V13), overwritten with the count
    /// they are part of. Doubly optional because the three cases differ: `nil` is an older control
    /// plane that never sends the key (keep what the row knows), `.some([])` is this server saying
    /// nothing is waiting any more — which is how the Needs-you bar lets go of a card somebody
    /// answered — and `.some(items)` is what is waiting now.
    public let ownerItems: [SessionOwnerItem]??
    /// The open owner requests this session asked, and the PENDING task moves waiting on it —
    /// overwritten with the count they are part of, and doubly optional for `ownerItems`' reason:
    /// `nil` is an older control plane that never sends the key (keep what the row knows),
    /// `.some([])` is this server saying none is waiting any more, and `.some(list)` is what is.
    public let ownerRequests: [SessionOwnerRequest]??
    public let taskMoves: [SessionTaskMoveGroup]??
    /// The confirmation on this run's session that is still with its reviewer (contract §5 N3).
    /// Doubly optional for `retryAt`'s reason: `nil` is an older control plane that never sends the
    /// key (keep the row's), `.some(nil)` is this server saying none is under review any more — how a
    /// row stops saying "Under review" — and `.some(value)` is the one that is.
    public let confirmationUnderReview: ConfirmationUnderReview??
    /// The sessions this one asked for a reply and still waits on, and the ones waiting on it
    /// (session requests). Doubly optional for `ownerItems`' reason: `nil` is an older control plane
    /// that never sends the key, `.some([])` is this server saying none is open any more.
    public let awaitingReplyFrom: [SessionRequestPeer]??
    public let owesReplyTo: [SessionRequestPeer]??
    public let lastTurnAt: String?
    /// The list's order key; nil from an older control plane (keep the row's).
    public let listedAt: String?
    /// The rolling recap and when it was written. Doubly optional like `retryAt`: `nil` is an older
    /// control plane that never sends the key (keep the row's), `.some(nil)` is this server saying
    /// the session has none — how a manual refresh that dropped the recap reaches the other clients
    /// — and `.some(value)` is the one just written, which the row's line then prefers.
    public let recapText: String??
    public let recapAt: String??
    /// When the server will re-send the message this run's failure killed — part of the summary
    /// because it is part of what `runState == .failed` means (see `Session.retryPending`).
    ///
    /// Doubly optional because all three cases differ: `nil` is an older control plane that never
    /// sends the key (keep whatever the row knows), `.some(nil)` is this server saying nothing is
    /// armed any more (the retries ran out — clear it, and the row stops saying "Retrying"), and
    /// `.some(value)` is the moment to resume. `decodeIfPresent` cannot tell the first two apart
    /// — it maps an explicit null to nil as well — so the decoder asks `contains` instead.
    public let retryAt: String??
    /// The folder this session is filed in. Doubly optional for `retryAt`'s reason: `nil` is an
    /// older control plane that never sends the key (keep the row's), `.some(nil)` is this server
    /// saying the session is in no folder — how a move out of one reaches the owner's other
    /// clients — and `.some(id)` is the folder it is in now.
    public let folderId: String??
    /// The handoff on the outgoing coordinator and the one a successor received. Doubly optional for
    /// `retryAt`'s reason: `nil` is an older control plane that never sends the key (keep the row's),
    /// `.some(nil)` is this server saying there is none — a cancelled handoff — and `.some(value)`
    /// is where it stands now.
    public let coordinatorHandoff: SessionCoordinatorHandoff??
    public let coordinatorHandoffReceived: SessionCoordinatorHandoffReceived??
    /// `Session.enginePhase`. Doubly optional for `retryAt`'s reason: `.some(nil)` is the server
    /// saying the phase is over, `nil` an older one that never sends the key.
    public let enginePhase: String??
    /// The session's failure reason. Doubly optional for `retryAt`'s reason: `nil` is an older
    /// control plane that omits the key, `.some(nil)` clears it, and `.some(value)` updates it.
    public let error: String??
    /// That failure's class (`Session.failureReason`), which moves with `error`. Doubly optional for the same reason.
    public let failureReason: SessionFailureReason??
    /// Completed engine turns, matching the list row; nil from an older control plane.
    public let numTurns: Int?
    /// The PENDING gate computed by `queuedReasonSql`. Doubly optional for `retryAt`'s reason:
    /// `nil` omits the key (keep while queued), `.some(nil)` clears it, `.some(value)` updates it.
    public let queuedReason: String??

    public var effectiveRunStatus: RunStatus { runStatus ?? status }
    public var effectiveRunState: SessionRunState {
        SessionRunState.resolve(runState, legacy: sessionState, status: effectiveRunStatus)
    }
    public var effectiveLifecycleState: SessionLifecycleState? {
        guard let lifecycleState, lifecycleState != .unknown else { return nil }
        return lifecycleState
    }

    private enum LegacyCodingKeys: String, CodingKey { case filingState }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        let legacy = try decoder.container(keyedBy: LegacyCodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        taskId = try values.decodeIfPresent(String.self, forKey: .taskId)
        title = try values.decodeIfPresent(String.self, forKey: .title)
        status = try values.decode(RunStatus.self, forKey: .status)
        runStatus = try values.decodeIfPresent(RunStatus.self, forKey: .runStatus)
        phase = try? values.decodeIfPresent(SessionPhase.self, forKey: .phase)
        released = try? values.decodeIfPresent(Bool.self, forKey: .released)
        workFinished = try? values.decodeIfPresent(Bool.self, forKey: .workFinished)
        lastTurnOutcome = try? values.decodeIfPresent(SessionTurnOutcome.self, forKey: .lastTurnOutcome)
        waitingOn = try? values.decodeIfPresent(SessionWaitingOn.self, forKey: .waitingOn)
        holdReason = try? values.decodeIfPresent(SessionHoldReason.self, forKey: .holdReason)
        activity = values.contains(.activity)
            ? .some(try? values.decodeIfPresent(String.self, forKey: .activity))
            : nil
        runningBgCount = try? values.decodeIfPresent(Int.self, forKey: .runningBgCount)
        sandboxQueued = try values.decodeIfPresent(Bool.self, forKey: .sandboxQueued)
        createdTasksActive = values.contains(.createdTasksActive)
            ? .some(try values.decodeIfPresent(SessionCreatedTasksActive.self, forKey: .createdTasksActive))
            : nil
        sessionState = try values.decodeIfPresent(SessionState.self, forKey: .sessionState)
        // An older summary omits the key. A null on a current summary clears a previous end.
        if (try? values.decodeNil(forKey: .endReason)) == true {
            endReason = .some(nil)
        } else {
            endReason = (try? values.decode(String.self, forKey: .endReason)).map { .some($0) }
        }
        runState = try values.decodeIfPresent(SessionRunState.self, forKey: .runState)
        lifecycleState = try values.decodeIfPresent(SessionLifecycleState.self, forKey: .lifecycleState)
            ?? legacy.decodeIfPresent(SessionLifecycleState.self, forKey: .filingState)
        capabilities = try values.decodeIfPresent(SessionCapabilities.self, forKey: .capabilities)
        agentId = try values.decodeIfPresent(String.self, forKey: .agentId)
        agent = try values.decodeIfPresent(AgentRef.self, forKey: .agent)
        projectId = values.contains(.projectId)
            ? .some(try values.decodeIfPresent(String.self, forKey: .projectId))
            : nil
        projectTitle = values.contains(.projectTitle)
            ? .some(try values.decodeIfPresent(String.self, forKey: .projectTitle))
            : nil
        projectMembership = values.contains(.projectMembership)
            ? .some(try values.decodeIfPresent(SessionProjectMembership.self, forKey: .projectMembership))
            : nil
        pendingApprovals = try values.decode(Int.self, forKey: .pendingApprovals)
        // Absent and null are the same fact here — no named kind — unlike `retryAt`, where the
        // absence of the key is an older control plane rather than a statement, so this one needs
        // no `contains`: both spellings read as "nothing named", and an unrecognised name reads as
        // a kind this client cannot say anything about.
        waitingKind = try values.decodeIfPresent(SessionWaitingKind.self, forKey: .waitingKind)
        // `contains` rather than `decodeIfPresent` alone, for `retryAt`'s reason: an empty list is
        // a statement ("nothing is waiting on you here") and a missing key is not.
        ownerItems = values.contains(.ownerItems)
            ? .some(try values.decodeIfPresent([SessionOwnerItem].self, forKey: .ownerItems) ?? [])
            : nil
        ownerRequests = values.contains(.ownerRequests)
            ? .some((try? values.decodeIfPresent([SessionOwnerRequest].self, forKey: .ownerRequests)) ?? [])
            : nil
        taskMoves = values.contains(.taskMoves)
            ? .some((try? values.decodeIfPresent([SessionTaskMoveGroup].self, forKey: .taskMoves)) ?? [])
            : nil
        confirmationUnderReview = values.contains(.confirmationUnderReview)
            ? .some(try? values.decodeIfPresent(ConfirmationUnderReview.self, forKey: .confirmationUnderReview))
            : nil
        awaitingReplyFrom = values.contains(.awaitingReplyFrom)
            ? .some((try? values.decodeIfPresent([SessionRequestPeer].self, forKey: .awaitingReplyFrom)) ?? [])
            : nil
        owesReplyTo = values.contains(.owesReplyTo)
            ? .some((try? values.decodeIfPresent([SessionRequestPeer].self, forKey: .owesReplyTo)) ?? [])
            : nil
        lastTurnAt = try values.decodeIfPresent(String.self, forKey: .lastTurnAt)
        listedAt = try values.decodeIfPresent(String.self, forKey: .listedAt)
        // `contains` rather than `decodeIfPresent` alone, for `retryAt`'s reason: null is this
        // server saying the session has no recap, a missing key is an older one saying nothing.
        recapText = values.contains(.recapText)
            ? .some(try values.decodeIfPresent(String.self, forKey: .recapText))
            : nil
        recapAt = values.contains(.recapAt)
            ? .some(try values.decodeIfPresent(String.self, forKey: .recapAt))
            : nil
        retryAt = values.contains(.retryAt)
            ? .some(try values.decodeIfPresent(String.self, forKey: .retryAt))
            : nil
        folderId = values.contains(.folderId)
            ? .some(try values.decodeIfPresent(String.self, forKey: .folderId))
            : nil
        coordinatorHandoff = values.contains(.coordinatorHandoff)
            ? .some(try? values.decodeIfPresent(SessionCoordinatorHandoff.self, forKey: .coordinatorHandoff))
            : nil
        coordinatorHandoffReceived = values.contains(.coordinatorHandoffReceived)
            ? .some(try? values.decodeIfPresent(SessionCoordinatorHandoffReceived.self,
                                                forKey: .coordinatorHandoffReceived))
            : nil
        enginePhase = values.contains(.enginePhase)
            ? .some(try? values.decodeIfPresent(String.self, forKey: .enginePhase))
            : nil
        error = values.contains(.error)
            ? .some(try? values.decodeIfPresent(String.self, forKey: .error))
            : nil
        failureReason = values.contains(.failureReason)
            ? .some(try? values.decodeIfPresent(SessionFailureReason.self, forKey: .failureReason))
            : nil
        numTurns = try? values.decodeIfPresent(Int.self, forKey: .numTurns)
        queuedReason = values.contains(.queuedReason)
            ? .some(try? values.decodeIfPresent(String.self, forKey: .queuedReason))
            : nil
    }
}

/// `data` for `session.ended`.
public struct ControlSessionEnded: Codable, Equatable, Sendable {
    public let status: RunStatus
    public let runStatus: RunStatus?
    @LenientSessionField public private(set) var phase: SessionPhase?
    @LenientSessionField public private(set) var released: Bool?
    @LenientSessionField public private(set) var workFinished: Bool?
    @LenientSessionField public private(set) var lastTurnOutcome: SessionTurnOutcome?
    @LenientSessionField public private(set) var waitingOn: SessionWaitingOn?
    @LenientSessionField public private(set) var holdReason: SessionHoldReason?
    public let sessionState: SessionState?
    public let runState: SessionRunState?
    public let lifecycleState: SessionLifecycleState?
    public let endReason: String?

    public var effectiveRunStatus: RunStatus { runStatus ?? status }
    public var effectiveRunState: SessionRunState {
        SessionRunState.resolve(runState, legacy: sessionState,
                                status: effectiveRunStatus, endReason: endReason)
    }
    public var effectiveLifecycleState: SessionLifecycleState? {
        guard let lifecycleState, lifecycleState != .unknown else { return nil }
        return lifecycleState
    }

    private enum LegacyCodingKeys: String, CodingKey { case filingState }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        let legacy = try decoder.container(keyedBy: LegacyCodingKeys.self)
        status = try values.decode(RunStatus.self, forKey: .status)
        runStatus = try values.decodeIfPresent(RunStatus.self, forKey: .runStatus)
        phase = try? values.decodeIfPresent(SessionPhase.self, forKey: .phase)
        released = try? values.decodeIfPresent(Bool.self, forKey: .released)
        workFinished = try? values.decodeIfPresent(Bool.self, forKey: .workFinished)
        lastTurnOutcome = try? values.decodeIfPresent(SessionTurnOutcome.self, forKey: .lastTurnOutcome)
        waitingOn = try? values.decodeIfPresent(SessionWaitingOn.self, forKey: .waitingOn)
        holdReason = try? values.decodeIfPresent(SessionHoldReason.self, forKey: .holdReason)
        sessionState = try values.decodeIfPresent(SessionState.self, forKey: .sessionState)
        runState = try values.decodeIfPresent(SessionRunState.self, forKey: .runState)
        lifecycleState = try values.decodeIfPresent(SessionLifecycleState.self, forKey: .lifecycleState)
            ?? legacy.decodeIfPresent(SessionLifecycleState.self, forKey: .filingState)
        endReason = try? values.decodeIfPresent(String.self, forKey: .endReason)
    }
}

/// `data` for `session.error`. `recoverable=true` marks a mid-turn (non-fatal) error; `false`
/// usually accompanies a status→FAILED `session.updated` (don't notify twice — design §5.2).
public struct ControlSessionError: Codable, Equatable, Sendable {
    public let message: String
    public let recoverable: Bool
}

/// `data` for `approval.requested` / `approval.resolved`.
public struct ControlApproval: Codable, Equatable, Sendable {
    public let approvalId: String
    public let pendingApprovals: Int
    /// Overwritten together with the count, for the reason `SessionUpsert` gives: the event's count
    /// is the whole total the row shows, and so is the kind that says what the total is.
    public let waitingKind: SessionWaitingKind?
}

/// `data` for the USER-scoped events that name one resource and nothing else —
/// `project.criteria_decisions.changed` names the project, `watch.changed` the watch,
/// `folder.changed` the folder.
public struct ControlResourceChanged: Codable, Equatable, Sendable {
    public let id: String

    public init(id: String) { self.id = id }
}

/// `data` for `sessions.list_changed`: the Open list's version when the hint was sent — opaque, only
/// ever compared with the previous hint's.
public struct ControlListChanged: Codable, Equatable, Sendable {
    public let version: String

    public init(version: String) { self.version = version }
}

/// `data` for `background.task`.
public struct ControlBackgroundTask: Codable, Equatable, Sendable {
    public let name: String
    public let status: String
    public let exitCode: Int?
}

/// `data` for `agent.changed`.
///
/// A workspace metadata refresh does not always invalidate task rows. In particular, starting an
/// ordinary session changes that workspace's provider default, but it changes neither the Ready
/// predicate nor any task-list field. Older servers omit the flag, so callers must conservatively
/// treat `nil` as `true` during a rolling upgrade.
public struct ControlAgentChanged: Codable, Equatable, Sendable {
    public let agentId: String
    public let affectsTaskRows: Bool?

    public init(agentId: String, affectsTaskRows: Bool? = nil) {
        self.agentId = agentId
        self.affectsTaskRows = affectsTaskRows
    }
}

/// `data` for `task.changed`.
///
/// Older servers name one changed row with `taskId`. Newer bulk-aware publishers can name every
/// affected row with `taskIds`, or set `resync` when the mutation cannot be represented as a
/// bounded set of ids. Keeping all three fields optional lets a rolling-upgrade client decode both
/// shapes; callers should use `effectiveTaskIds` to fold the singular id into the array and remove
/// duplicates before scheduling targeted row reads.
public struct ControlTaskChanged: Codable, Equatable, Sendable {
    public let taskId: String?
    public let taskIds: [String]?
    public let resync: Bool?

    public init(taskId: String? = nil, taskIds: [String]? = nil, resync: Bool? = nil) {
        self.taskId = taskId
        self.taskIds = taskIds
        self.resync = resync
    }

    /// Every non-empty id carried by either wire generation, in first-seen order.
    public var effectiveTaskIds: [String] {
        var seen = Set<String>()
        var result: [String] = []
        for id in (taskId.map { [$0] } ?? []) + (taskIds ?? []) where !id.isEmpty {
            if seen.insert(id).inserted { result.append(id) }
        }
        return result
    }

    /// True only for the bulk-aware wire generation and a bounded, non-empty change. A payload
    /// containing `taskId` alone is from a server that predates the lightweight row endpoint, so
    /// clients must retain the coarse snapshot fallback for that shape during rolling upgrades.
    public var canRefreshIncrementally: Bool {
        taskIds != nil && resync != true && !effectiveTaskIds.isEmpty
    }
}

import Foundation

/// One person who can reply in a session, as the owner's `GET /sessions/:id/guests` lists them.
/// Mirrors `@orbit/shared`'s `SessionGuestPerson` (docs/session-guests-design.md §3, §7).
public struct SessionGuestPerson: Codable, Equatable, Sendable, Identifiable {
    public let userId: String
    public let name: String
    public let email: String
    public let addedAt: String
    /// The guest's messages to this session since midnight UTC.
    public let messagesToday: Int
    /// Whether the guest has opened the session at least once.
    public let opened: Bool

    public var id: String { userId }

    public init(userId: String, name: String, email: String, addedAt: String,
                messagesToday: Int, opened: Bool) {
        self.userId = userId
        self.name = name
        self.email = email
        self.addedAt = addedAt
        self.messagesToday = messagesToday
        self.opened = opened
    }
}

/// What all three owner routes answer: the people as they now stand.
struct SessionGuestList: Decodable {
    let guests: [SessionGuestPerson]
}

/// Someone the owner has invited before, to any of their sessions, as
/// `GET /sessions/:id/guests/suggestions` offers them to the email field of People who can reply
/// (board docs/mocks/share-links/14-guest-suggestions). Mirrors `@orbit/shared`'s `SessionGuestSuggestion`.
public struct SessionGuestSuggestion: Codable, Equatable, Sendable, Identifiable {
    public let name: String
    public let email: String
    /// The owner's latest invitation of this person, to any session.
    public let lastInvitedAt: String

    public var id: String { email }

    public init(name: String, email: String, lastInvitedAt: String) {
        self.name = name
        self.email = email
        self.lastInvitedAt = lastInvitedAt
    }
}

/// What the suggestions route answers: newest invitation first, people already in the session left out.
struct SessionGuestSuggestionList: Decodable {
    let people: [SessionGuestSuggestion]
}

struct InviteSessionGuestRequest: Encodable {
    let email: String
}

// MARK: The guest's side — Shared with me and the guest door (docs/session-guests-design.md §4, §7)

/// One row of the guest's Shared with me (`GET /guest-sessions`). Mirrors `@orbit/shared`'s
/// `GuestSessionSummary`.
public struct GuestSessionSummary: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let title: String
    public let ownerName: String
    public let status: String?
    @LenientSessionField public private(set) var phase: SessionPhase?
    @LenientSessionField public private(set) var released: Bool?
    @LenientSessionField public private(set) var workFinished: Bool?
    @LenientSessionField public private(set) var lastTurnOutcome: SessionTurnOutcome?
    @LenientSessionField public private(set) var waitingOn: SessionWaitingOn?
    @LenientSessionField public private(set) var holdReason: SessionHoldReason?
    @LenientSessionField public private(set) var endReason: String?
    @LenientSessionField public private(set) var activity: String?
    @LenientSessionField public private(set) var pendingApprovals: Int?
    @LenientSessionField public private(set) var runningBgCount: Int?
    public let sessionState: String?
    public let lifecycleState: String?
    public let addedAt: String
    public let lastTurnAt: String?

    public init(id: String, title: String, ownerName: String, status: String?, sessionState: String?,
                lifecycleState: String?, addedAt: String, lastTurnAt: String?) {
        self.id = id
        self.title = title
        self.ownerName = ownerName
        self.status = status
        self.sessionState = sessionState
        self.lifecycleState = lifecycleState
        self.addedAt = addedAt
        self.lastTurnAt = lastTurnAt
    }

    /// How the session stands, read from the row's own fields the way the guest view reads its head.
    public var state: GuestSessionState {
        GuestSessionState(runState: nil, runStatus: status, sessionState: sessionState,
                          lifecycleState: lifecycleState, waitingOnOwner: false,
                          phase: phase, released: released, lastTurnOutcome: lastTurnOutcome,
                          waitingOn: waitingOn, holdReason: holdReason, endReason: endReason,
                          workFinished: workFinished, activity: activity, pendingApprovals: pendingApprovals, runningBgCount: runningBgCount)
    }
}

struct GuestSessionList: Decodable {
    let sessions: [GuestSessionSummary]
}

/// The head fields the guest door answers beside its events — the public page's (`sharedHead`), and
/// whether the agent waits on its owner. Every field is optional on the wire: an older or newer
/// control plane missing one must not fail the read.
public struct GuestSessionState: Equatable, Sendable {
    public let runState: SessionRunState?
    public let runStatus: String?
    public let sessionState: String?
    public let lifecycleState: String?
    public let waitingOnOwner: Bool
    public let phase: SessionPhase?
    public let released: Bool?
    public let lastTurnOutcome: SessionTurnOutcome?
    public let waitingOn: SessionWaitingOn?
    public let holdReason: SessionHoldReason?
    public let endReason: String?
    public let workFinished: Bool?
    public let activity: String?
    public let pendingApprovals: Int?
    public let runningBgCount: Int?
    /// The session's permission mode (`auto`, `default`, …) for the guest composer's read-only limits
    /// line (project 3504qZwKVUy7ccEQYo3HR, D3); nil from a server, or a stream head, that does not say.
    public let permissionMode: String?

    public init(runState: SessionRunState?, runStatus: String?, sessionState: String?,
                lifecycleState: String?, waitingOnOwner: Bool, phase: SessionPhase? = nil,
                released: Bool? = nil, lastTurnOutcome: SessionTurnOutcome? = nil,
                waitingOn: SessionWaitingOn? = nil, holdReason: SessionHoldReason? = nil,
                endReason: String? = nil, workFinished: Bool? = nil,
                activity: String? = nil, pendingApprovals: Int? = nil, runningBgCount: Int? = nil,
                permissionMode: String? = nil) {
        self.runState = runState
        self.runStatus = runStatus
        self.sessionState = sessionState
        self.lifecycleState = lifecycleState
        self.waitingOnOwner = waitingOnOwner
        self.phase = phase
        self.released = released
        self.lastTurnOutcome = lastTurnOutcome
        self.waitingOn = waitingOn
        self.holdReason = holdReason
        self.endReason = endReason
        self.workFinished = workFinished
        self.activity = activity
        self.pendingApprovals = pendingApprovals
        self.runningBgCount = runningBgCount
        self.permissionMode = permissionMode
    }
}

private enum GuestHeadKeys: String, CodingKey {
    case title, ownerName, status, runStatus, sessionState, runState, lifecycleState, filingState,
         waitingOnOwner, events, hasMore, after, phase, released, lastTurnOutcome, waitingOn,
         holdReason, endReason, workFinished, activity, pendingApprovals, runningBgCount, permissionMode, queued
}

/// One row of the head's `queued`, or nil when it does not decode (no turn), so one bad row is not a failed read.
private struct LenientQueued: Decodable {
    let value: GuestQueuedMessage?
    init(from decoder: Decoder) throws { value = try? GuestQueuedMessage(from: decoder) }
}

private extension KeyedDecodingContainer where K == GuestHeadKeys {
    /// The head's `queued`: none from an older server, and a row that does not decode is skipped.
    func guestQueued() -> [GuestQueuedMessage] {
        ((try? decodeIfPresent([LenientQueued].self, forKey: .queued)) ?? nil)?.compactMap(\.value) ?? []
    }

    func guestState() -> GuestSessionState {
        let runStatus = (try? decodeIfPresent(String.self, forKey: .runStatus))
            ?? (try? decodeIfPresent(String.self, forKey: .status))
        return GuestSessionState(
            runState: try? decodeIfPresent(SessionRunState.self, forKey: .runState),
            runStatus: runStatus ?? nil,
            sessionState: (try? decodeIfPresent(String.self, forKey: .sessionState)) ?? nil,
            lifecycleState: ((try? decodeIfPresent(String.self, forKey: .lifecycleState)) ?? nil)
                ?? ((try? decodeIfPresent(String.self, forKey: .filingState)) ?? nil),
            waitingOnOwner: (try? decodeIfPresent(Bool.self, forKey: .waitingOnOwner)) ?? false,
            phase: try? decodeIfPresent(SessionPhase.self, forKey: .phase),
            released: try? decodeIfPresent(Bool.self, forKey: .released),
            lastTurnOutcome: try? decodeIfPresent(SessionTurnOutcome.self, forKey: .lastTurnOutcome),
            waitingOn: try? decodeIfPresent(SessionWaitingOn.self, forKey: .waitingOn),
            holdReason: try? decodeIfPresent(SessionHoldReason.self, forKey: .holdReason),
            endReason: try? decodeIfPresent(String.self, forKey: .endReason),
            workFinished: try? decodeIfPresent(Bool.self, forKey: .workFinished),
            activity: try? decodeIfPresent(String.self, forKey: .activity),
            pendingApprovals: try? decodeIfPresent(Int.self, forKey: .pendingApprovals),
            runningBgCount: try? decodeIfPresent(Int.self, forKey: .runningBgCount),
            permissionMode: (try? decodeIfPresent(String.self, forKey: .permissionMode)) ?? nil)
    }
}

/// The guest view's root (`GET /guest-sessions/:id`): who shared it, how it stands, and the newest
/// page of its transcript — the /shared projection with tool output on, in the owner's event shape.
public struct GuestSession: Decodable, Equatable, Sendable {
    public let title: String
    public let ownerName: String
    public let state: GuestSessionState
    public let events: [RunEvent]
    public let hasMore: Bool
    /// Messages still waiting to be delivered (`queued`); none from an older server.
    public let queued: [GuestQueuedMessage]

    public init(title: String, ownerName: String, state: GuestSessionState, events: [RunEvent], hasMore: Bool,
                queued: [GuestQueuedMessage] = []) {
        self.title = title
        self.ownerName = ownerName
        self.state = state
        self.events = events
        self.hasMore = hasMore
        self.queued = queued
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: GuestHeadKeys.self)
        title = (try? c.decode(String.self, forKey: .title)) ?? ""
        ownerName = (try? c.decode(String.self, forKey: .ownerName)) ?? ""
        state = c.guestState()
        events = (try? c.decode([RunEvent].self, forKey: .events)) ?? []
        hasMore = ((try? c.decodeIfPresent(Bool.self, forKey: .hasMore)) ?? nil) ?? false
        queued = c.guestQueued()
    }
}

/// What the guest door answers to `events?after=`: the head as it stands now, the events newer than
/// the seq asked after, and `after` — where the rest start, nil once these reach the newest.
public struct GuestSessionNow: Decodable, Equatable, Sendable {
    public let title: String?
    public let state: GuestSessionState
    public let events: [RunEvent]
    public let after: Int?
    /// Messages still waiting to be delivered, as they stand now.
    public let queued: [GuestQueuedMessage]

    public init(title: String?, state: GuestSessionState, events: [RunEvent], after: Int?,
                queued: [GuestQueuedMessage] = []) {
        self.title = title
        self.state = state
        self.events = events
        self.after = after
        self.queued = queued
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: GuestHeadKeys.self)
        title = (try? c.decodeIfPresent(String.self, forKey: .title)) ?? nil
        state = c.guestState()
        events = (try? c.decode([RunEvent].self, forKey: .events)) ?? []
        after = (try? c.decodeIfPresent(Int.self, forKey: .after)) ?? nil
        queued = c.guestQueued()
    }
}

/// A `head` frame of the guest stream (docs/session-viewer-stream-design.md §4): the head fields the
/// `events?after=` answer carries — title, how the session stands and whether it waits on its owner —
/// sent when the stream opens and whenever they change.
public struct GuestSessionHead: Decodable, Equatable, Sendable {
    public let title: String?
    public let state: GuestSessionState
    /// Messages still waiting to be delivered: the stream sends the head again when they change.
    public let queued: [GuestQueuedMessage]

    public init(title: String?, state: GuestSessionState, queued: [GuestQueuedMessage] = []) {
        self.title = title
        self.state = state
        self.queued = queued
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: GuestHeadKeys.self)
        title = (try? c.decodeIfPresent(String.self, forKey: .title)) ?? nil
        state = c.guestState()
        queued = c.guestQueued()
    }
}

/// A message the runner has not taken yet, as the guest door's head lists it (`queued`; `@orbit/shared`'s
/// `GuestQueuedMessage`): the owner's, or an outsider's other than a guest (`externalSender`). Until a
/// runner takes it there is no transcript event, and a session whose opening is still queued would
/// otherwise open blank. `translation` is held raw, as the echo will carry it.
public struct GuestQueuedMessage: Decodable, Equatable, Sendable {
    public let turnId: String
    public let content: String
    public let createdAt: String
    public let attachments: [GuestQueuedTurn.Attachment]
    public let externalSender: ExternalMessageFrom?
    public let translation: JSONValue?

    public init(turnId: String, content: String, createdAt: String = "", attachments: [GuestQueuedTurn.Attachment] = [],
                externalSender: ExternalMessageFrom? = nil, translation: JSONValue? = nil) {
        self.turnId = turnId
        self.content = content
        self.createdAt = createdAt
        self.attachments = attachments
        self.externalSender = externalSender
        self.translation = translation
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        turnId = try c.decode(String.self, forKey: .turnId)
        content = ((try? c.decodeIfPresent(String.self, forKey: .content)) ?? nil) ?? ""
        createdAt = ((try? c.decodeIfPresent(String.self, forKey: .createdAt)) ?? nil) ?? ""
        attachments = ((try? c.decodeIfPresent([GuestQueuedTurn.Attachment].self, forKey: .attachments)) ?? nil) ?? []
        externalSender = ExternalSender.parse((try? c.decodeIfPresent(JSONValue.self, forKey: .externalSender)) ?? nil)
        translation = (try? c.decodeIfPresent(JSONValue.self, forKey: .translation)) ?? nil
    }

    private enum CodingKeys: String, CodingKey { case turnId, content, createdAt, attachments, externalSender, translation }
}

/// An older page of the guest's transcript (`events?before=`).
public struct GuestEventPage: Decodable, Equatable, Sendable {
    public let events: [RunEvent]
    public let hasMore: Bool
}

/// What a guest's message answers: its turn, whether it restarted an ended session, and where the
/// server put it — `queued` behind the running turn, `steer` into it, or `accepted` to start one (nil
/// from a server that does not say).
public struct GuestTurnAccepted: Decodable, Equatable, Sendable {
    public let turnId: String?
    public let revived: Bool
    public let placement: String?

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        turnId = (try? c.decodeIfPresent(String.self, forKey: .turnId)) ?? nil
        revived = ((try? c.decodeIfPresent(Bool.self, forKey: .revived)) ?? nil) ?? false
        placement = (try? c.decodeIfPresent(String.self, forKey: .placement)) ?? nil
    }

    private enum CodingKeys: String, CodingKey { case turnId, revived, placement }
}

/// One of the guest's own messages not delivered yet (`GET /guest-sessions/:id/turns`): queued, or
/// held for its translation (TRANSLATING / FAILED). Mirrors `@orbit/shared`'s `GuestQueuedTurn`; only
/// the caller's own messages are listed. `translation` is held raw and read by `TurnTranslation.parse`
/// so a state this build does not know is a message with no translation, never a list that fails.
public struct GuestQueuedTurn: Decodable, Equatable, Sendable, Identifiable {
    public struct Attachment: Decodable, Equatable, Sendable {
        public let id: String
        public let mimeType: String
        public init(id: String, mimeType: String) {
            self.id = id
            self.mimeType = mimeType
        }
    }

    public let turnId: String
    /// `message` for a turn waiting for one, `steer` for one on its way into the turn running now.
    public let kind: String
    public let content: String
    public let attachments: [Attachment]
    public let translation: JSONValue?
    public let createdAt: String

    public var id: String { turnId }
    public var turnTranslation: TurnTranslation? { TurnTranslation.parse(translation) }
    /// Waiting on its translation, so not delivered: the "Translating…" chip or the failure line.
    public var held: Bool { turnTranslation?.held == true }

    public init(turnId: String, kind: String = "message", content: String,
                attachments: [Attachment] = [], translation: TurnTranslation? = nil,
                createdAt: String = "") {
        self.turnId = turnId
        self.kind = kind
        self.content = content
        self.attachments = attachments
        self.translation = translation.flatMap(GuestQueuedTurn.raw)
        self.createdAt = createdAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        turnId = try c.decode(String.self, forKey: .turnId)
        kind = ((try? c.decodeIfPresent(String.self, forKey: .kind)) ?? nil) ?? "message"
        content = ((try? c.decodeIfPresent(String.self, forKey: .content)) ?? nil) ?? ""
        attachments = ((try? c.decodeIfPresent([Attachment].self, forKey: .attachments)) ?? nil) ?? []
        translation = (try? c.decodeIfPresent(JSONValue.self, forKey: .translation)) ?? nil
        createdAt = ((try? c.decodeIfPresent(String.self, forKey: .createdAt)) ?? nil) ?? ""
    }

    private enum CodingKeys: String, CodingKey { case turnId, kind, content, attachments, translation, createdAt }

    private static func raw(_ translation: TurnTranslation) -> JSONValue? {
        guard let data = try? JSONEncoder().encode(translation) else { return nil }
        return try? JSONDecoder().decode(JSONValue.self, from: data)
    }
}

/// A guest's message: text and images — no mode, model or effort can ride it (§5). `attachmentIds`
/// names images uploaded through the guest door; nil omits the field (a text-only message). `intent`
/// is only ever `NEXT_TURN` (Queue); `skipTranslation` / `optimizedTranslation` carry an unedited ✦
/// result as on the owner's send (D2). Nil omits each.
struct GuestTurnRequest: Encodable {
    let clientTurnId: String
    let content: String
    let attachmentIds: [String]?
    var intent: String? = nil
    var skipTranslation: Bool? = nil
    var optimizedTranslation: String? = nil
}

/// The body of a guest's ✦ Optimize (`POST /guest-sessions/:id/prompt-optimizations`): the draft alone.
/// The server reads the shared transcript's turns itself.
struct GuestPromptOptimizationRequest: Encodable {
    let draft: String
}

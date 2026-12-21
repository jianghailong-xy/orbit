import Foundation

// The guest's side of session guests (docs/session-guests-design.md §4; boards
// docs/mocks/share-links/10-session-guests and 11-guest-one-link): Shared with me, the sessions other
// people invited this account to reply in, and the guest view a row opens — its head (title,
// `Shared by <owner>`, status, a Guest badge), the transcript the guest door projects, and a composer
// that takes text and images. Everything here is the web's (src/web/src/components/SharedWithMe.tsx,
// src/web/src/pages/GuestSessionPage.tsx), in the web's words.

/// The guest view's and Shared with me's words.
public enum GuestCopy {
    /// The sidebar's / drawer's group.
    public static let sharedWithMe = "Shared with me"
    /// The badge beside the status in the guest view's head.
    public static let guestBadge = "Guest"
    /// What the guest door answers for every session the caller cannot reply in: removed, left,
    /// Trash or deleted (web `GUEST_NOT_SHARED`).
    public static let notShared = "This conversation is no longer shared with you."
    public static let notSharedDetail = "Ask the person who shared it if you need it again."
    public static let loading = "Loading…"

    public static func sharedBy(_ owner: String) -> String { "Shared by \(owner)" }
    public static func placeholder(_ owner: String) -> String { "Message \(owner)\u{2019}s agent…" }
    public static func runsOn(_ owner: String) -> String { "Runs on \(owner)\u{2019}s machine" }
    public static func waiting(_ owner: String) -> String { "Waiting for \(owner) to approve" }
    public static let waitsItsTurn = "Your message waits its turn"
    public static func restarts(_ owner: String) -> String {
        "Send to continue \u{2014} this restarts the session on \(owner)\u{2019}s machine."
    }
}

/// What the guest's composer takes: text, images, or both — the owner's image rules (PNG, JPEG, WebP
/// or GIF, at most 5 MB), and nothing but images.
public enum GuestComposer {
    /// The guest door's own sentence for anything that is not one of the four image types.
    public static let imagesOnly = "A guest can attach PNG, JPEG, WebP or GIF images only."

    /// `nil` ⇒ OK to upload; otherwise the sentence it was refused with.
    public static func rejectReason(mimeType: String, byteCount: Int) -> String? {
        guard Attachments.isInlineImage(mimeType: mimeType) else { return imagesOnly }
        return Attachments.rejectReason(mimeType: mimeType, byteCount: byteCount)
    }

    /// Whether there is anything to send: words, or at least one image on its own.
    public static func canSend(text: String, imageCount: Int) -> Bool {
        imageCount > 0 || !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

/// The tone of the status pill, as the public page colours it (web `RUN_TONE`, plus `done` for a
/// session filed Completed).
public enum GuestTone: String, Sendable, Equatable {
    case queued, running, awaiting, done, failed, cancelled
}

extension GuestSessionState {
    public var displayFacts: SessionDisplayFacts {
        SessionDisplayFacts(phase: phase, released: released, lastTurnOutcome: lastTurnOutcome,
                            waitingOn: waitingOn, endReason: endReason, workFinished: workFinished,
                            activity: activity, pendingApprovals: pendingApprovals,
                            runningBgCount: runningBgCount)
    }

    /// The state and its marks as Shared with me writes them (web `sharedWithMeStateText`): "Idle · Finished",
    /// then Completed for a filed session. From an older server, `word`.
    public var line: String {
        guard let state = SessionDisplay.state(displayFacts) else { return word }
        let shown = SessionDisplay.written(state, SessionDisplay.marks(displayFacts) ?? [])
        return completed ? "\(shown) \u{00B7} Completed" : shown
    }

    /// The run state, resolved the way every other surface resolves it: the new field first, then the
    /// raw run status, then the legacy mixed state. Nothing at all reads as Ended.
    public var resolvedRunState: SessionRunState {
        SessionRunState.resolveOptional(runState,
                                        legacy: sessionState.flatMap(SessionState.init(rawValue:)),
                                        status: runStatus.flatMap(RunStatus.init(rawValue:))) ?? .ended
    }

    /// Filed Completed by its owner (`ARCHIVED` is the old spelling).
    public var completed: Bool {
        let raw = lifecycleState?.uppercased()
        return raw == "COMPLETED" || raw == "ARCHIVED"
    }

    /// The agent is still in a run — and the conversation is not filed away — so a message joins it
    /// rather than restarting it.
    public var live: Bool { (released.map { !$0 } ?? resolvedRunState.isLive) && !completed }

    /// Waiting on its owner — a permission card or a question pending — which only the owner answers.
    public var waiting: Bool { live && waitingOnOwner }

    /// Queued or running: the conversation is moving now.
    public var busy: Bool { resolvedRunState == .queued || resolvedRunState == .running }

    /// Guest payloads historically omitted the end reason. Until they carry the release outcome
    /// facts, keep their terminal wording on the legacy path.
    private var releasedRunState: SessionRunState? {
        guard released == true, workFinished != nil || endReason != nil else { return nil }
        return .afterRelease(endReason: endReason, lastTurnOutcome: lastTurnOutcome,
                             workFinished: workFinished)
    }

    private var displayRunState: SessionRunState {
        if let releasedRunState { return releasedRunState }
        if released == false && endReason != nil && lastTurnOutcome == .interrupted { return .interrupted }
        return resolvedRunState
    }

    /// The status word (web `sessionStateWord`): with the session facts, the state word from `phase`
    /// (`SessionDisplay`), a filed session's Completed drawn after it by the caller; from an older server,
    /// `Completed` once filed, else the run's own word.
    public var word: String {
        if let state = SessionDisplay.state(displayFacts) { return state.word }
        if completed { return "Completed" }
        if releasedRunState == .succeeded { return "Finished" }
        if displayRunState == .queued && waitingOn == .hold { return "On hold" }
        // A payload without the release facts keeps its old word; the task panel's run label now says Finished.
        if displayRunState == .succeeded { return "Succeeded" }
        return ShareMarkdown.runLabel(displayRunState)
    }

    public var tone: GuestTone {
        if completed { return .done }
        switch displayRunState {
        case .queued: return .queued
        case .running: return .running
        case .awaitingInput: return .awaiting
        case .succeeded: return .done
        case .failed: return .failed
        case .interrupted, .ended, .unknown: return .cancelled
        }
    }

    /// The line under the composer: where a message runs, that it waits its turn behind the owner's
    /// approval, or that sending restarts an ended session.
    public func hint(owner: String) -> String {
        if !live { return GuestCopy.restarts(owner) }
        return waiting ? GuestCopy.waitsItsTurn : GuestCopy.runsOn(owner)
    }
}

/// How the guest view follows the conversation — the public page's cadence (web `followDelay`):
/// every 4 s while it works or has just moved, every 30 s while it waits, and not at all once over.
public enum GuestFollow {
    public static let workingInterval: TimeInterval = 4
    public static let waitingInterval: TimeInterval = 30
    /// How many events the first read and each follow read ask for.
    public static let tailPage = 200
    public static let pageSize = 200

    /// The wait before the next read, after an answer that did (`moved`) or did not bring anything
    /// new; nil once the conversation has stopped and gone quiet. `expecting`: a message was just
    /// sent and the run it starts has not been seen yet, so a quiet session is still asked.
    public static func delay(_ state: GuestSessionState, moved: Bool, expecting: Bool = false) -> TimeInterval? {
        // PENDING on a wake is an armed retry, which can be hours out on a spent quota: it waits, as an idle one does.
        let busy = state.phase.map { $0 == .running || ($0 == .pending && state.waitingOn != .wake) } ?? state.busy
        if moved || (state.released != true && busy) { return workingInterval }
        if state.live { return waitingInterval }
        return expecting ? workingInterval : nil
    }
}

/// The queue's line under a message the guest sent (web `QueuedTurnMeta`, Android `GuestCopy`).
public enum GuestQueuedCopy {
    public static let queued = "Queued for next turn"
    public static let cancel = "Cancel"
    /// A message on its way into the running turn, which cannot be taken back (web `steerDeliveryState`).
    public static let sending = "Sending\u{2026}"
    public static let couldNotCancel = "Couldn\u{2019}t cancel your message."
}

/// The messages a guest view sent, drawn the moment Send is pressed until the runner's own `user`
/// event for each turn is read (web `GuestConversation`'s `sent`, Android `GuestConversation`). The
/// runner writes that echo a moment after the send is accepted (production 11-16: ~0.7 s), so the read
/// right after a send comes back without it; until it is read the view asks every `echoInterval`, for up
/// to `echoWindow` — a message behind a running turn is echoed only when its turn starts, which can be
/// minutes, and it stays drawn meanwhile.
public struct GuestSentTurns: Equatable, Sendable {
    public static let echoInterval: TimeInterval = 0.5
    public static let echoWindow: TimeInterval = 10
    /// The seqs below `RunEvent.sentinelSeq` a drawn message takes, one per message sent: after every
    /// real event, and never one a real event can take.
    static let drawnSeqs = 1_000_000_000

    struct Turn: Equatable, Sendable {
        let key: Int
        var turnId: String?
        let text: String
        let ts: String
        var askUntil: Date?
        var placement: String?
    }

    /// The queue's line under a drawn message (web `QueuedTurnMeta`): queued behind the running turn,
    /// which can take minutes and can be cancelled, or on its way into it (`steer`).
    public struct Queued: Equatable, Sendable {
        public let turnId: String
        public let steer: Bool
    }

    private(set) var turns: [Turn] = []
    private var sent = 0

    public init() {}

    public var isEmpty: Bool { turns.isEmpty }

    /// Draw `text` as sent now; the key names it to `accepted` and `refused`.
    public mutating func draw(_ text: String, at now: Date = Date()) -> Int {
        sent += 1
        turns.append(Turn(key: sent, turnId: nil, text: text, ts: ISO8601DateFormatter().string(from: now), askUntil: nil))
        return sent
    }

    /// The door took it: its echo will carry `turnId`, asked for often until `echoWindow` has passed.
    /// `placement` is where the door put it: `queued`, `steer` or `accepted`.
    public mutating func accepted(_ key: Int, turnId: String?, placement: String? = nil, at now: Date = Date()) {
        guard let i = turns.firstIndex(where: { $0.key == key }) else { return }
        turns[i].turnId = turnId
        turns[i].placement = placement
        turns[i].askUntil = turnId == nil ? nil : now.addingTimeInterval(Self.echoWindow)
    }

    /// The door refused it: it is no longer drawn.
    public mutating func refused(_ key: Int) {
        turns.removeAll { $0.key == key }
    }

    /// The queue's line for the drawn message of `turnId`: none before the door answers, nor for one
    /// that started a turn of its own.
    public func queued(turnId: String?) -> Queued? {
        guard let turnId, let turn = turns.first(where: { $0.turnId == turnId }),
              turn.placement == "queued" || turn.placement == "steer" else { return nil }
        return Queued(turnId: turnId, steer: turn.placement == "steer")
    }

    /// The guest's Steer went through: the drawn message is on its way into the running turn.
    public mutating func steered(turnId: String, placement: String? = nil) {
        guard let i = turns.firstIndex(where: { $0.turnId == turnId }) else { return }
        turns[i].placement = placement ?? "steer"
    }

    /// The guest took a queued message back: it is no longer drawn, and its words are returned.
    public mutating func cancelled(turnId: String) -> String? {
        guard let i = turns.firstIndex(where: { $0.turnId == turnId }) else { return nil }
        return turns.remove(at: i).text
    }

    /// Events read from the door: a `user` event for a turn drawn here replaces the drawing.
    public mutating func read(_ events: [RunEvent]) {
        let echoed = Set(events.compactMap { $0.type == .user ? $0.turnId : nil })
        if !echoed.isEmpty { turns.removeAll { $0.turnId.map(echoed.contains) ?? false } }
    }

    /// The drawn messages as `user` events, headed as the reader's own.
    public var events: [RunEvent] {
        turns.map { turn in
            RunEvent(seq: RunEvent.sentinelSeq - Self.drawnSeqs + turn.key, type: .user, ts: turn.ts,
                     turnId: turn.turnId ?? "sent-\(turn.key)",
                     payload: .object(["text": .string(turn.text),
                                       "externalSender": .object(["source": .string(ExternalSender.readerSource)])]))
        }
    }

    /// The wait before the next follow read: `following` (GuestFollow's), cut to `echoInterval` while an
    /// accepted message's echo is still missing and its window is open.
    public func delay(_ following: TimeInterval?, at now: Date = Date()) -> TimeInterval? {
        guard turns.contains(where: { ($0.askUntil ?? .distantPast) > now }) else { return following }
        return min(following ?? Self.echoInterval, Self.echoInterval)
    }
}

/// The guest's own words read as theirs: a `user` event the door attributes to this account
/// (`ORBIT_GUEST` under its name) is headed `You` instead of `From <name>` (web `sentByReader`). The
/// owner's own messages carry no sender and stay plain bubbles; anyone else's keep `From <name>`.
public enum GuestTranscript {
    public static func ownMessages(_ events: [RunEvent], myName: String?) -> [RunEvent] {
        guard let me = myName?.trimmingCharacters(in: .whitespacesAndNewlines), !me.isEmpty else { return events }
        return events.map { event in
            guard event.type == .user, case .object(var payload) = event.payload,
                  let from = ExternalSender.parse(payload["externalSender"]),
                  from.source == ExternalSender.guestSource, from.name == me else { return event }
            payload["externalSender"] = .object(["source": .string(ExternalSender.readerSource)])
            return RunEvent(seq: event.seq, type: event.type, ts: event.ts, turnId: event.turnId,
                            payload: .object(payload), truncated: event.truncated)
        }
    }
}

/// The guest's own messages the door lists as not delivered yet (`GET :id/turns`), as the guest view
/// draws them. A message held for its translation (TRANSLATING / FAILED) stays in the conversation
/// under the words the guest wrote, wearing the owner's own chip or failure line — Retry, Send as
/// written and Cancel included (board docs/mocks/guest-held-message, frames 1–2). A queued-to-run
/// message is left to the send drawing that already shows it with its queue line.
public enum GuestHeldTurns {
    /// The held ones (TRANSLATING or FAILED), oldest first as the door lists them.
    public static func held(_ turns: [GuestQueuedTurn]) -> [GuestQueuedTurn] {
        turns.filter(\.held)
    }

    /// A held turn drawn as the `user` event its bubble is read from: the guest's own words, headed
    /// as the reader's, carrying the turn's translation so the bubble draws its state and its foot.
    /// The seq is the sentinel, so it never moves a cursor.
    public static func event(_ turn: GuestQueuedTurn) -> RunEvent {
        var payload: [String: JSONValue] = [
            "text": .string(turn.content),
            "externalSender": .object(["source": .string(ExternalSender.readerSource)]),
        ]
        if let translation = raw(turn.turnTranslation) { payload["translation"] = translation }
        if !turn.attachments.isEmpty {
            payload["attachments"] = .array(turn.attachments.map {
                .object(["id": .string($0.id), "mime": .string($0.mimeType)])
            })
        }
        return RunEvent(seq: RunEvent.sentinelSeq, type: .user,
                        ts: turn.createdAt.isEmpty ? nil : turn.createdAt,
                        turnId: turn.turnId, payload: .object(payload))
    }

    /// The line under a held bubble, from the same reader the owner's console uses
    /// (`SessionTranslation.userFoot`): the "Translating…" chip, or the failure sentence with its
    /// Retry · Send as written · Cancel. Empty for a turn that is not held.
    public static func foot(_ turn: GuestQueuedTurn) -> [SessionTranslation.FootPart] {
        guard turn.held else { return [] }
        return SessionTranslation.userFoot(turn.turnTranslation, flipped: false, cancellable: true)
    }

    /// The words Cancel takes back into the composer: what the guest wrote, never a translation.
    public static func cancelWords(_ turn: GuestQueuedTurn) -> String {
        let original = turn.turnTranslation?.original ?? ""
        return original.isEmpty ? turn.content : original
    }

    private static func raw(_ translation: TurnTranslation?) -> JSONValue? {
        guard let translation, let data = try? JSONEncoder().encode(translation) else { return nil }
        return try? JSONDecoder().decode(JSONValue.self, from: data)
    }
}

/// The head's messages still waiting to be delivered (`queued`), as the guest view draws them (web
/// GuestSessionPage `othersQueued`, `queuedMessageEvent`): after the transcript, each as the `user`
/// event its echo will be — so it is headed the same before and after a runner takes it: the owner's a
/// plain bubble, an outsider's `From <name>` — with "Queued" under it, until its echo is read.
public enum GuestQueuedMessages {
    /// The tag under each one.
    public static let tag = "Queued"
    /// The seqs they take: below the guest's held and sent messages, after every real event.
    static let firstSeq = RunEvent.sentinelSeq - GuestSentTurns.drawnSeqs - 2_000

    /// The ones to draw, in the head's order: not one whose echo — a `user` event of its turn — is
    /// `echoed`, not one of `own` (the guest's own turns, sent from this view or on their own list,
    /// which draw it themselves), and not one a guest named `myName` sent. Ids compare in either spelling.
    public static func others(_ listed: [GuestQueuedMessage], echoed: [String], own: [String],
                              myName: String?) -> [GuestQueuedMessage] {
        guard !listed.isEmpty else { return [] }
        let drawn = Set((echoed + own).map(PublicID.storageKey))
        let me = myName?.trimmingCharacters(in: .whitespacesAndNewlines)
        return listed.filter { q in
            if let me, !me.isEmpty, q.externalSender?.source == ExternalSender.guestSource,
               q.externalSender?.name == me { return false }
            return !drawn.contains(PublicID.storageKey(q.turnId))
        }
    }

    /// The `user` turn ids an event list holds: what `others` reads as echoed.
    public static func echoed(_ events: [RunEvent]) -> [String] {
        events.compactMap { $0.type == .user ? $0.turnId : nil }
    }

    /// Each as the `user` event its echo will be: its words, its images (read through the guest door,
    /// as the echo's are), its translation and who sent it when the owner did not.
    public static func events(_ shown: [GuestQueuedMessage]) -> [RunEvent] {
        shown.enumerated().map { i, q in
            var payload: [String: JSONValue] = ["text": .string(q.content)]
            if !q.attachments.isEmpty {
                payload["attachments"] = .array(q.attachments.map {
                    .object(["id": .string($0.id), "mime": .string($0.mimeType)])
                })
            }
            if let translation = q.translation { payload["translation"] = translation }
            if let from = q.externalSender {
                var sender: [String: JSONValue] = ["source": .string(from.source)]
                if let name = from.name { sender["name"] = .string(name) }
                payload["externalSender"] = .object(sender)
            }
            return RunEvent(seq: firstSeq + i, type: .user, ts: q.createdAt.isEmpty ? nil : q.createdAt,
                            turnId: q.turnId, payload: .object(payload))
        }
    }
}

/// Shared with me: the rows, and whether the group is drawn at all.
public enum SharedWithMe {
    /// How often the list is read again: a session can be shared with you, or stop being, at any time.
    public static let refreshInterval: TimeInterval = 60

    /// No group while there is none.
    public static func showsGroup(_ sessions: [GuestSessionSummary]) -> Bool { !sessions.isEmpty }

    /// Who shared it and how it stands, `Ana · Idle`: the session's own state and marks (web
    /// `sharedWithMeStateText`), never its owner's filing — Completed is the owner's state, not the
    /// guest's (board docs/mocks/share-links/15-shared-with-me-tidy). The row is one line, so this is its
    /// tooltip, the head of its menu and part of its accessible name.
    public static func about(_ session: GuestSessionSummary) -> String {
        let state = session.state
        let unfiled = GuestSessionState(runState: state.runState, runStatus: state.runStatus,
                                        sessionState: state.sessionState, lifecycleState: nil,
                                        waitingOnOwner: state.waitingOnOwner, phase: state.phase,
                                        released: state.released, lastTurnOutcome: state.lastTurnOutcome,
                                        waitingOn: state.waitingOn, endReason: state.endReason,
                                        workFinished: state.workFinished, activity: state.activity,
                                        pendingApprovals: state.pendingApprovals, runningBgCount: state.runningBgCount)
        return "\(session.ownerName) \u{00B7} \(unfiled.line)"
    }

    /// The words of a row's menu and its Leave confirm, the web's (SharedWithMe.tsx).
    public static let open = "Open"
    public static let copyLink = "Copy link"
    public static let leave = "Leave\u{2026}"
    public static let leaveConfirm = "Leave"
    public static func leaveTitle(_ session: GuestSessionSummary) -> String {
        "Leave \u{201C}\(title(session))\u{201D}?"
    }
    public static func leaveMessage(_ session: GuestSessionSummary) -> String {
        "It leaves Shared with me, and you can no longer open it or reply in it. Your messages still "
            + "waiting to be sent are withdrawn. \(session.ownerName) can invite you again."
    }

    /// The row's title: the first non-blank line of the session's title (web `titleFirstLine`).
    public static func title(_ session: GuestSessionSummary) -> String { firstLine(session.title) }

    public static func firstLine(_ title: String) -> String {
        title.split(separator: "\n", omittingEmptySubsequences: false)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .first { !$0.isEmpty } ?? title.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// How long ago it last moved, in the list's shortest words: `now`, `2m`, `1h`, `2d`.
    public static func ago(_ session: GuestSessionSummary, now: Date = Date()) -> String {
        guard let date = RelativeTime.parse(session.lastTurnAt ?? session.addedAt) else { return "" }
        let minutes = Int(now.timeIntervalSince(date) / 60)
        if minutes < 1 { return "now" }
        if minutes < 60 { return "\(minutes)m" }
        if minutes < 24 * 60 { return "\(minutes / 60)h" }
        return "\(minutes / (24 * 60))d"
    }

    /// Whether `id` is one of the rows, in either id spelling — what highlights the open row.
    public static func contains(_ sessions: [GuestSessionSummary], id: String?) -> Bool {
        guard let id else { return false }
        let key = PublicID.storageKey(id)
        return sessions.contains { PublicID.storageKey($0.id) == key }
    }
}

/// One row of a guest conversation's transcript: the earlier-messages control, an item, or the
/// bottom anchor the view scrolls to. One array, so the list holds one ForEach and no conditional
/// row of its own.
public enum GuestTranscriptListRow: Equatable, Sendable, Identifiable {
    case loadOlder
    case item(TranscriptItem)
    case bottom(String)

    public var id: String {
        switch self {
        case .loadOlder: "load-older"
        case .item(let item): "item:\(item.id)"
        case .bottom(let id): "bottom:\(id)"
        }
    }
}

public enum GuestTranscriptListLogic {
    public static func rows(_ items: [TranscriptItem], hasMoreOlder: Bool,
                            bottomID: String) -> [GuestTranscriptListRow] {
        (hasMoreOlder ? [.loadOlder] : []) + items.map(GuestTranscriptListRow.item) + [.bottom(bottomID)]
    }
}

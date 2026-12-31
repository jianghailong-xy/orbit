import Foundation

/* ─────────────────────────────────────────────────────────────────────────────────────────────
   THE EVIDENCE-DECISION CARD — THE OTHER HALF OF WEB'S `EvidenceDecisionCard.tsx`
   ─────────────────────────────────────────────────────────────────────────────────────────────

   A CARD ORBIT DRAWS, NOT A QUESTION AN AGENT ASKS
   ------------------------------------------------
   Whether a task's submitted evidence settles it used to reach this client as an AskUserQuestion
   the project's coordinator raised over a pending row, answered back into the engine for the model
   to relay to `task_evidence_decide`. Nothing in that loop needed a model:
   `GET /tasks/evidence-decisions/pending` already publishes the whole row, and
   `POST /tasks/:taskId/evidence/decision` already takes this device's own credential. So the card
   is drawn from the one and pressed at the other — the shape `CriteriaDecision.swift` has for the
   ruler — and no question is taken for one: an AskUserQuestion offering `Confirm completion` /
   `Send back` is an ordinary form.

   NOTHING IS FROZEN INTO THE CARD EXCEPT THE ADDRESS
   --------------------------------------------------
   A delivered card keeps one thing across renders — which revision of which task's evidence it was
   drawn for, the pair the door's compare-and-set is against — and re-derives everything else from
   the read (`EvidenceDecisions.standing`). A revision answered in a browser, displaced by a newer
   one, or not readable right now is a conclusion about the read rather than local state somebody
   has to remember to clear. Nothing on the card is summarised, re-worded or inferred: each visible
   string is a field of the row or a count of one.

   AND ONE PLACE TO TYPE
   ---------------------
   The send-back's reason is an ordinary message to this conversation, and the composer at the
   bottom of the screen already is one. So the second action grows no box here: it arms that
   composer (`ConsoleModel`'s `replyContext`), the bar there names what the next send answers, and
   that send reaches this door as SEND_BACK + note instead of starting a turn. The card stays
   through it, with `Confirm done` still live. The words the button uses are `Approvals.chatAction`
   — the ones the four other cards that make this handoff use — because it is one control doing one
   thing; what THIS file keeps is the word the RECORD says, `sendBackAction`.

   ONE SOURCE FOR TWO CLIENTS
   --------------------------
   The derivation, the order of the body and the copy live here so macOS and iOS cannot disagree
   about them, and so they can be tested on Linux where no SwiftUI exists. What
   does NOT live here is the one thing that genuinely differs between a 390pt phone and a macOS
   window: how much of a claim fits before it folds — see `claimClampCompact` /
   `claimClampRegular`. Structure is shared; width is not.

   The mirror on the other side is `src/web/src/components/EvidenceDecisionCard.tsx`.
   `EvidenceDecisionCopyParityTests` reads that file and fails when the words drift, because "one
   end says 机器已核 and the other says 提交者自述"（现在是 "checked for you" 对 "the account"） is the failure this pair of clients exists to
   prevent.
   ───────────────────────────────────────────────────────────────────────────────────────────── */

// MARK: - the row, as the server publishes it

/// One cited check, resolved against the rows as they are NOW.
public struct EvidenceDecisionCitation: Codable, Equatable, Sendable {
    public let kind: String
    public let ref: String
    public let resolved: Bool
    public let reason: String?
    /// The cited row in words when the server has better than the ref: the tool's name and the
    /// command it ran. Null for a citation that did not resolve, and for kinds whose ref reads.
    public let label: String?
    /// What a report said, on a FILE citation of one (`EvidenceFiles.testReports`).
    public let testReport: EvidenceTestReport?

    public init(kind: String, ref: String, resolved: Bool, reason: String? = nil,
                label: String? = nil, testReport: EvidenceTestReport? = nil) {
        self.kind = kind
        self.ref = ref
        self.resolved = resolved
        self.reason = reason
        self.label = label
        self.testReport = testReport
    }

    enum CodingKeys: String, CodingKey {
        case kind, ref, resolved, reason, label, testReport
    }

    // Tolerant about the report alone: it is a line on a card, and a summary this build cannot read must
    // not fail the whole queue, which would take every pending card down with it.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = try c.decode(String.self, forKey: .kind)
        ref = try c.decode(String.self, forKey: .ref)
        resolved = try c.decode(Bool.self, forKey: .resolved)
        reason = try c.decodeIfPresent(String.self, forKey: .reason)
        label = try c.decodeIfPresent(String.self, forKey: .label)
        testReport = try? c.decodeIfPresent(EvidenceTestReport.self, forKey: .testReport)
    }
}

/// Whether the decision door would record ANY answer about this row — independent of who asks.
public struct EvidenceDecisionDecidability: Codable, Equatable, Sendable {
    public let decidable: Bool
    public let refusal: String?
    public let requiredAction: String?
    /// Who can clear an undecidable row now: its live run (`RUN`), the project's coordinator
    /// (`COORDINATOR`) or the owner (`OWNER`, offered `EvidenceDecisionRow.ownerAction`). Nil when
    /// decidable, and from a server older than evidence-always-has-an-addressee §3.
    public let addressee: String?

    public init(decidable: Bool, refusal: String? = nil, requiredAction: String? = nil,
                addressee: String? = nil) {
        self.decidable = decidable
        self.refusal = refusal
        self.requiredAction = requiredAction
        self.addressee = addressee
    }
}

/// Whether the door would take an answer to this row FROM THIS SESSION.
public struct EvidenceDecisionIndependence: Codable, Equatable, Sendable {
    public let independent: Bool
    public let disqualification: String?
    public let requiredAction: String?

    public init(independent: Bool, disqualification: String? = nil, requiredAction: String? = nil) {
        self.independent = independent
        self.disqualification = disqualification
        self.requiredAction = requiredAction
    }
}

/// The stated criterion the evidence quotes, as it was quoted.
public struct EvidenceDecisionCriterion: Codable, Equatable, Sendable {
    public let key: String
    public let text: String

    public init(key: String, text: String) {
        self.key = key
        self.text = text
    }
}

/// Where the owner's card for a row of a task a session dispatched outside any project is drawn,
/// and the session its decision is recorded as — the `decidingSessionId` a press sends, which is not
/// the conversation it is pressed in once the card has moved to the task's run (the run did the
/// work, and the door refuses it). `PendingDecisionOwnerCard` in the web client.
public struct EvidenceDecisionOwnerCard: Codable, Equatable, Sendable {
    public let sessionId: String
    public let decidingSessionId: String

    public init(sessionId: String, decidingSessionId: String) {
        self.sessionId = sessionId
        self.decidingSessionId = decidingSessionId
    }
}

/// One pending completion decision — `PendingEvidenceJudgment` on the wire, `PendingDecisionRow`
/// in the web client. Fields are the server's; nothing is added and nothing is dropped.
public struct EvidenceDecisionRow: Codable, Equatable, Sendable, Identifiable {
    public let taskId: String
    public let title: String
    /// The project the task is filed under, or nil for a task in none. A conversation draws a card
    /// for its own project's rows, and for the rows whose `ownerCard` names it
    /// (`EvidenceDecisions.cardRows`).
    public let projectId: String?
    /// Set on a row of a task a session dispatched outside any project; nil on every other row, and
    /// from a server older than that rule.
    public let ownerCard: EvidenceDecisionOwnerCard?
    public let criterion: EvidenceDecisionCriterion?
    /// The revision awaiting an answer, in the decimal spelling the decision door takes back.
    public let evidenceRevision: String
    /// When this version was submitted (ISO-8601): the time a version waiting for its coordinator
    /// shows. Optional, as on the web: the cards that drew from `ageSeconds` alone never read it.
    public let submittedAt: String?
    public let ageSeconds: Int?
    /// What the submitter says the work established.
    public var claim: String
    /// What the submitter says it did NOT establish. Carried on every row because it is the field
    /// most likely to change the answer; no client may drop it to save space.
    public var gaps: [String]
    public let citations: [EvidenceDecisionCitation]
    public let decidability: EvidenceDecisionDecidability
    public let independence: EvidenceDecisionIndependence
    /// The action the owner can take on an undecidable row nobody else can move: `RESTART_TASK`
    /// (`EvidenceRestart`). Nil on every other row, and from a server older than the field. Kept as
    /// the server's string rather than an enum, so a value this build does not know reads as no
    /// action instead of failing the whole queue.
    public let ownerAction: String?
    /// `claim` and `gaps` in the owner's language (Settings › Translation); nil until translated.
    public let translation: EvidenceTranslation?

    /// A row is one revision of one task — the pair the decision door's compare-and-set is against.
    public var id: String { "\(taskId)#\(evidenceRevision)" }

    public init(taskId: String, title: String, projectId: String? = nil,
                ownerCard: EvidenceDecisionOwnerCard? = nil,
                criterion: EvidenceDecisionCriterion?,
                evidenceRevision: String, submittedAt: String? = nil, ageSeconds: Int? = nil,
                claim: String, gaps: [String],
                citations: [EvidenceDecisionCitation],
                decidability: EvidenceDecisionDecidability,
                independence: EvidenceDecisionIndependence,
                ownerAction: String? = nil, translation: EvidenceTranslation? = nil) {
        self.taskId = taskId
        self.title = title
        self.projectId = projectId
        self.ownerCard = ownerCard
        self.criterion = criterion
        self.evidenceRevision = evidenceRevision
        self.submittedAt = submittedAt
        self.ageSeconds = ageSeconds
        self.claim = claim
        self.gaps = gaps
        self.citations = citations
        self.decidability = decidability
        self.independence = independence
        self.ownerAction = ownerAction
        self.translation = translation
    }
}

/// What THIS session is being asked to decide: `GET /tasks/evidence-decisions/pending`.
/// Only `pending` is a question addressed to this reader — `waitingOnYou` is a row the door
/// refuses whatever anybody presses, which is why no decision card is ever built from it. The one
/// card drawn from it is Restart the task, for a row that carries `ownerAction` (`EvidenceRestart`).
public struct EvidenceDecisionQueue: Codable, Equatable, Sendable {
    public let decidingSessionId: String
    /// How many rows are waiting for a decision from this session: the length of `pending`.
    public let count: Int
    public let oldestAgeSeconds: Int?
    public let pending: [EvidenceDecisionRow]
    public let waitingOnYou: [EvidenceDecisionRow]
    /// What THIS session has already decided, oldest first — the receipts its conversation keeps
    /// after a card's question is gone. A read that has not published them yet decodes as empty
    /// rather than failing the whole queue, which would take the pending cards down with it.
    public let decided: [RecordedEvidenceDecision]
    /// Retained for wire compatibility; the server sends an empty array. Never drawn.
    public let waitingOnCoordinator: [EvidenceDecisionRow]
    /// Versions that waited and have since been handed to THIS session, which still holds them —
    /// neither decided nor replaced by a later revision. Earliest delivery first.
    public let sentToCoordinator: [SentToCoordinatorRow]

    public init(decidingSessionId: String, count: Int, oldestAgeSeconds: Int? = nil,
                pending: [EvidenceDecisionRow], waitingOnYou: [EvidenceDecisionRow] = [],
                decided: [RecordedEvidenceDecision] = [],
                waitingOnCoordinator: [EvidenceDecisionRow] = [],
                sentToCoordinator: [SentToCoordinatorRow] = []) {
        self.decidingSessionId = decidingSessionId
        self.count = count
        self.oldestAgeSeconds = oldestAgeSeconds
        self.pending = pending
        self.waitingOnYou = waitingOnYou
        self.decided = decided
        self.waitingOnCoordinator = waitingOnCoordinator
        self.sentToCoordinator = sentToCoordinator
    }

    // Tolerant decode, like `PendingCriteriaDecisionQueue`: the key is absent from a server older
    // than this build, and an absent receipt list is "nothing to draw", not a broken read. So are
    // the coordinator's two groups: a server older than the queue sends neither.
    enum CodingKeys: String, CodingKey {
        case decidingSessionId, count, oldestAgeSeconds, pending, waitingOnYou, decided
        case waitingOnCoordinator, sentToCoordinator
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        decidingSessionId = try c.decode(String.self, forKey: .decidingSessionId)
        count = try c.decode(Int.self, forKey: .count)
        oldestAgeSeconds = try? c.decodeIfPresent(Int.self, forKey: .oldestAgeSeconds)
        pending = try c.decode([EvidenceDecisionRow].self, forKey: .pending)
        waitingOnYou = (try? c.decodeIfPresent([EvidenceDecisionRow].self, forKey: .waitingOnYou)) ?? []
        decided = (try? c.decodeIfPresent([RecordedEvidenceDecision].self, forKey: .decided)) ?? []
        waitingOnCoordinator = (try? c.decodeIfPresent([EvidenceDecisionRow].self,
                                                       forKey: .waitingOnCoordinator)) ?? []
        sentToCoordinator = (try? c.decodeIfPresent([SentToCoordinatorRow].self,
                                                    forKey: .sentToCoordinator)) ?? []
    }
}

/// One version that waited for this conversation's coordinator and has since been handed to it —
/// `sentToCoordinator` on the wire, `SentToCoordinatorRow` in the web client.
public struct SentToCoordinatorRow: Codable, Equatable, Sendable, Identifiable {
    public let taskId: String
    public let title: String
    public let projectId: String?
    /// The revision delivered, in the decimal spelling a pending row uses.
    public let evidenceRevision: String
    /// When it was delivered (ISO-8601): the moment the coordinator's hold runs from.
    public let deliveredAt: String

    /// The version this row is — the same address a pending row carries.
    public var id: String { "\(taskId)@\(evidenceRevision)" }

    public init(taskId: String, title: String, projectId: String?, evidenceRevision: String,
                deliveredAt: String) {
        self.taskId = taskId
        self.title = title
        self.projectId = projectId
        self.evidenceRevision = evidenceRevision
        self.deliveredAt = deliveredAt
    }
}

/// One answer this session has already recorded, as the pending read publishes it: what was
/// decided, on which revision of which task, and when.
///
/// Small on purpose — it rides every poll — and it is the ONLY copy of the answer the console keeps:
/// the receipt is drawn from it, so a reload, a relaunch or another device shows the same record.
/// The evidence it answered is not here; the browser fetches that when a reader opens the receipt's
/// fold, which is a step this client does not need and does not take. Its files are one press away when
/// it cites any (`citesFiles`), and read on that press.
public struct RecordedEvidenceDecision: Codable, Equatable, Sendable, Identifiable {
    public let taskId: String
    public let title: String
    public let projectId: String?
    /// The revision that was answered, in the decimal spelling a pending row uses.
    public let evidenceRevision: String
    public let decision: EvidenceDecisionAnswer
    public let note: String?
    /// ISO-8601, as JSON carries it.
    public let decidedAt: String
    /// `USER` when the owner pressed a card, `AGENT` when a run of the deciding session called the
    /// door. The receipt says which, because the two are different events in a conversation.
    public let decidedByType: String
    /// Whether the version it answered cites a file: what its receipt goes by to offer that version's
    /// files. A server older than this field offers none, so nil reads as no.
    public let citesFiles: Bool?
    /// Who decided, for `USER`.
    public var decidedById: String? = nil

    public init(taskId: String, title: String, projectId: String?, evidenceRevision: String,
                decision: EvidenceDecisionAnswer, note: String?, decidedAt: String,
                decidedByType: String, citesFiles: Bool? = nil) {
        self.taskId = taskId
        self.title = title
        self.projectId = projectId
        self.evidenceRevision = evidenceRevision
        self.decision = decision
        self.note = note
        self.decidedAt = decidedAt
        self.decidedByType = decidedByType
        self.citesFiles = citesFiles
    }

    public var recordedByAgent: Bool { decidedByType == "AGENT" }
    /// The version this receipt answers — the same address a pending row carries.
    public var id: String { "\(taskId)@\(evidenceRevision)" }
}

// MARK: - the door

/// The two answers the door takes. There is deliberately no third that leaves it pending: not
/// deciding yet is simply not pressing.
public enum EvidenceDecisionAnswer: String, Codable, Equatable, Sendable {
    case confirm = "CONFIRM"
    case sendBack = "SEND_BACK"
}

/// The body one press sends to `POST /tasks/:taskId/evidence/decision`.
///
/// Three bindings, and they are not the same kind of thing: `decidingSessionId` says where the
/// answer is given FROM — the door runs its independence check on that session, so an account owner
/// gets no shorter path than a coordinator does — the credential the request carries says WHO, and
/// `evidenceRevision` says WHICH version was read, which is the compare-and-set the door refuses
/// once that version is not the latest.
public struct EvidenceDecisionRequest: Codable, Equatable, Sendable {
    public let decidingSessionId: String
    public let evidenceRevision: String
    public let decision: EvidenceDecisionAnswer
    /// The reason, on a send-back and on nothing else. Nil is left out of the body, not sent as null.
    public let note: String?
    /// `true` delivers the note untranslated (Send as written); nil is left out of the body.
    public let sendAsWritten: Bool?

    public init(decidingSessionId: String, evidenceRevision: String,
                decision: EvidenceDecisionAnswer, note: String? = nil, sendAsWritten: Bool = false) {
        self.decidingSessionId = decidingSessionId
        self.evidenceRevision = evidenceRevision
        self.decision = decision
        self.note = note
        self.sendAsWritten = sendAsWritten ? true : nil
    }
}

/// What the door returns once it has recorded one — read back, never recomputed by a client.
public struct EvidenceDecisionResult: Codable, Equatable, Sendable {
    public let taskId: String
    public let evidenceRevision: String
    public let decision: EvidenceDecisionAnswer
    public let note: String?
    /// ISO-8601, as JSON carries it. Never parsed here.
    public let decidedAt: String

    public init(taskId: String, evidenceRevision: String, decision: EvidenceDecisionAnswer,
                note: String? = nil, decidedAt: String) {
        self.taskId = taskId
        self.evidenceRevision = evidenceRevision
        self.decision = decision
        self.note = note
        self.decidedAt = decidedAt
    }
}

// MARK: - where one delivered card stands right now

/// The shapes a delivered card can be in. All but `unread` are states of the EVIDENCE, read off the
/// queue; `unread` is a state of this CLIENT and gets the same treatment for the same reason — a
/// card that cannot re-derive itself cannot say the door would accept anything.
public struct EvidenceDecisionStanding: Equatable, Sendable {
    public enum State: Equatable, Sendable {
        /// The revision is in the read, and the read still says this session may answer it.
        case decidable(EvidenceDecisionRow)
        /// It waited, and has since been handed to the coordinator, which holds it
        /// (`sentToCoordinator`).
        case sent(SentToCoordinatorRow)
        /// It is gone, and the same task is in the read at a LATER revision. The door answers only a
        /// task's latest evidence, so every answer to this one would be refused; the later revision
        /// is its own card.
        case superseded(replacement: EvidenceDecisionRow)
        /// It cannot be decided, nobody else can move it, and the read offers the owner Restart the
        /// task for it (`ownerAction`, `EvidenceRestart.rows`). Not answerable: no decision is.
        case restart(EvidenceDecisionRow)
        /// It is gone and nothing later has taken its place: it was answered.
        case alreadyDecided
        /// The read has not come back.
        case unread
    }

    public let taskId: String
    public let evidenceRevision: String
    public let state: State

    public init(taskId: String, evidenceRevision: String, state: State) {
        self.taskId = taskId
        self.evidenceRevision = evidenceRevision
        self.state = state
    }

    /// The row this card is rendering, or nil when the read no longer publishes one. A stale card
    /// has no evidence to show: see the file header.
    public var row: EvidenceDecisionRow? {
        switch state {
        case .decidable(let row): return row
        case .sent, .superseded, .alreadyDecided, .unread, .restart: return nil
        }
    }

    /// The row Restart the task is offered on, or nil.
    public var restartRow: EvidenceDecisionRow? {
        if case .restart(let row) = state { return row }
        return nil
    }

    /// Whether the door would take an answer from this question.
    public var answerable: Bool { row != nil }
}

// MARK: - what the card shows

/// One machine-checkable statement about the row, in the row's own fields.
public struct EvidenceDecisionCheck: Equatable, Sendable, Identifiable {
    public let ok: Bool
    public let text: String
    /// What the reader would go and look at: the standard itself, or the door's words for a check
    /// that did not hold. Nil when the line says everything there is.
    public let detail: String?
    public var id: String { text }
}

/// The claim at its clamp, and whether it is long enough that the card folds it away behind
/// `claimFold` instead of showing it where it stands.
public struct FoldedClaim: Equatable, Sendable {
    public let text: String
    public let folded: Bool
}

/// The gaps a card shows at rest, and the ones it counts instead.
public struct GapPreview: Equatable, Sendable {
    public let shown: [String]
    public let rest: [String]
}

// MARK: - the logic

public enum EvidenceDecisions {

    // MARK: which rows get a card, and where one stands

    /// The rows this conversation gets a card for.
    ///
    /// `pending` is already scoped by the server to rows this session may decide. The first two
    /// checks are the second half of that rule, read off the door's own answers carried on the row;
    /// the third is the card's own — a conversation shows the judgments of the project it
    /// coordinates, and a row from another project gets no card there. A row of a task a session
    /// dispatched outside any project carries the one conversation its card is drawn in
    /// (`ownerCard`), and gets a card there and nowhere else; a legacy row in no project, with no
    /// `ownerCard`, gets none. `sessionId` is this conversation's.
    public static func cardRows(queue: EvidenceDecisionQueue?,
                                projectId: String?,
                                sessionId: String? = nil) -> [EvidenceDecisionRow] {
        (queue?.pending ?? []).filter { drawnHere($0, projectId: projectId, sessionId: sessionId) }
    }

    /// The rule above, for one row of either group a card is drawn from.
    private static func drawnHere(_ row: EvidenceDecisionRow, projectId: String?,
                                  sessionId: String?) -> Bool {
        guard row.decidability.decidable && row.independence.independent else { return false }
        if let card = row.ownerCard { return sessionId != nil && card.sessionId == sessionId }
        return projectId != nil && row.projectId == projectId
    }

    /// The versions that waited and have since been handed to this conversation's coordinator,
    /// while it still holds them: one line each where its card was. This project's rows only.
    public static func sentRows(queue: EvidenceDecisionQueue?,
                                projectId: String?) -> [SentToCoordinatorRow] {
        (queue?.sentToCoordinator ?? []).filter { projectId != nil && $0.projectId == projectId }
    }

    /// The session a press on this row's card decides as: the one its `ownerCard` names — the
    /// session that dispatched the task, which did none of the work — or else the conversation it
    /// is pressed in (`evidenceDecidingSession` on the web).
    public static func decidingSession(row: EvidenceDecisionRow, sessionID: String) -> String {
        row.ownerCard?.decidingSessionId ?? sessionID
    }

    /// Where one delivered card stands RIGHT NOW, derived from the read and from nothing else.
    /// A nil queue is the read not having come back, which is `unread` and not "nothing pending".
    ///
    public static func standing(queue: EvidenceDecisionQueue?, projectId: String?,
                                sessionId: String? = nil, taskId: String,
                                evidenceRevision: String) -> EvidenceDecisionStanding {
        EvidenceDecisionStanding(
            taskId: taskId, evidenceRevision: evidenceRevision,
            state: state(queue: queue, projectId: projectId, sessionId: sessionId, taskId: taskId,
                         evidenceRevision: evidenceRevision))
    }

    private static func state(queue: EvidenceDecisionQueue?, projectId: String?, sessionId: String?,
                              taskId: String, evidenceRevision: String) -> EvidenceDecisionStanding.State {
        guard let queue else { return .unread }
        let rows = cardRows(queue: queue, projectId: projectId, sessionId: sessionId)
        if let row = rows.first(where: { row in
            row.taskId == taskId && row.evidenceRevision == evidenceRevision
        }) {
            return .decidable(row)
        }
        if let row = EvidenceRestart.rows(queue: queue).first(where: { row in
            row.taskId == taskId && row.evidenceRevision == evidenceRevision
        }) {
            return .restart(row)
        }
        if let sent = sentRows(queue: queue, projectId: projectId).first(where: { row in
            row.taskId == taskId && row.evidenceRevision == evidenceRevision
        }) {
            return .sent(sent)
        }
        if let replacement = rows.first(where: { row in
            row.taskId == taskId && isLaterRevision(row.evidenceRevision, than: evidenceRevision)
        }) {
            return .superseded(replacement: replacement)
        }
        return .alreadyDecided
    }

    /// Revisions are decimal strings of up to 19 digits, so they are compared as digits: `10` is
    /// later than `9`, which comparing the two strings would get backwards.
    private static func isLaterRevision(_ candidate: String, than: String) -> Bool {
        candidate.count == than.count ? candidate > than : candidate.count > than.count
    }

    /// Whether this card is still a QUESTION — which is not the same as whether it can be answered.
    ///
    /// The bar above the transcript counts by this and the buttons are gated by `answerable`, and
    /// the two differ in two cases. A card this device could not re-derive is unanswerable and still
    /// open, for the reason `CriteriaDecisions.isOpen` gives. A version handed to the coordinator
    /// is not a question for the reader.
    public static func isOpen(_ standing: EvidenceDecisionStanding) -> Bool {
        switch standing.state {
        case .decidable, .unread, .restart:                return true
        case .sent, .superseded, .alreadyDecided: return false
        }
    }

    /// Keep a reply while its question remains or its read has not returned.
    public static func holdsReply(_ standing: EvidenceDecisionStanding) -> Bool {
        switch standing.state {
        case .decidable, .unread:          return true
        case .sent, .superseded, .alreadyDecided, .restart:    return false
        }
    }

    /// Let a version go once it leaves the read if it was never a question here.
    public static func letsGo(_ standing: EvidenceDecisionStanding, engaged: Bool) -> Bool {
        guard !engaged else { return false }
        switch standing.state {
        case .superseded, .alreadyDecided:           return true
        case .decidable, .sent, .unread, .restart:   return false
        }
    }

    // MARK: the copy
    //
    // Every word below is drawn from the catalog key its web twin uses (`projects.evidenceDecision…`),
    // and `EvidenceDecisionCopyParityTests` checks that by reading `EvidenceDecisionCard.tsx`. Two
    // clients wording one judgment differently is two judgments that happen to write the same row.

    /// The card's fixed words in one UI language; the statics below are the English ones.
    public struct Words: Sendable {
        private let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        public var askHeading: String { l10n.t(OrbitL10n.Projects.evidenceDecisionAsk) }
        public var staleHeading: String { l10n.t(OrbitL10n.Projects.evidenceDecisionStaleHeading) }
        public var unreadHeading: String { l10n.t(OrbitL10n.Projects.evidenceDecisionUnreadHeading) }
        public var confirmAction: String { l10n.t(OrbitL10n.Projects.evidenceDecisionConfirm) }
        public var sendBackAction: String { l10n.t(OrbitL10n.Projects.evidenceDecisionSendBack) }
        public var sendBackHint: String { l10n.t(OrbitL10n.Projects.evidenceDecisionSendBackHint) }
        public var noClaim: String { l10n.t(OrbitL10n.Projects.evidenceDecisionNoClaim) }
        public var noCriterion: String { l10n.t(OrbitL10n.Projects.evidenceDecisionNoCriterion) }
        public var noGaps: String { l10n.t(OrbitL10n.Projects.evidenceDecisionNoGaps) }
        public var criterionHeading: String { l10n.t(OrbitL10n.Projects.evidenceDecisionCriterion) }
        public var claimHide: String { l10n.t(OrbitL10n.Projects.evidenceDecisionClaimHide) }
        public var recordedHeading: String { l10n.t(OrbitL10n.Projects.evidenceDecisionRecordedHeading) }
        public var agentRecordedHeading: String { l10n.t(OrbitL10n.Projects.evidenceDecisionAgentRecorded) }
        public var receiptReasonLabel: String { l10n.t(OrbitL10n.Projects.evidenceReceiptReasonLabel) }
        public var receiptNoteLabel: String { l10n.t(OrbitL10n.Projects.evidenceReceiptNoteLabel) }
        public var receiptConfirmed: String { l10n.t(OrbitL10n.Projects.evidenceReceiptConfirmed) }
        public var receiptSentBack: String { l10n.t(OrbitL10n.Projects.evidenceReceiptSentBack) }
        public var receiptOpen: String { l10n.t(OrbitL10n.Projects.evidenceReceiptOpen) }
        public var receiptHide: String { l10n.t(OrbitL10n.Projects.evidenceReceiptHide) }
        public var receiptLoading: String { l10n.t(OrbitL10n.Projects.evidenceReading) }
        public var receiptUnread: String { l10n.t(OrbitL10n.Projects.evidenceReceiptUnread) }
        public var sentToCoordinator: String { l10n.t(OrbitL10n.Projects.evidenceDecisionSentToCoordinator) }
        /// `rev 8`, after the task's id on a card's address.
        public func rev(_ revision: String) -> String {
            l10n.t(OrbitL10n.Projects.evidenceDecisionRev, ["revision": .text(revision)])
        }
    }
    private static let en = Words(OrbitL10n(.en))

    /// The card's heading (`projects.evidenceDecisionAsk`).
    public static let askHeading = en.askHeading
    /// The heading a card that can no longer be answered carries instead
    /// (`projects.evidenceDecisionStaleHeading`).
    public static let staleHeading = en.staleHeading
    /// And the one for a card this device could not re-derive just now
    /// (`projects.evidenceDecisionUnreadHeading`).
    public static let unreadHeading = en.unreadHeading
    /// 'Confirm done' submits on the press itself (`DECISION_CONFIRM_ACTION`). A pick-then-Submit step
    /// exists for a form with several questions and several picks per question; in a two-way
    /// judgment it buys nothing but one more press between a reader and the thing they already
    /// decided.
    public static let confirmAction = en.confirmAction
    /// What the RECORD calls the second answer (`DECISION_SEND_BACK_ACTION`): the receipt line and
    /// the `Decision recorded` line quote it (`Send back · rev 2 · 09:31`). Deliberately not what
    /// the BUTTON says — the button says `Approvals.chatAction`, the word the four other cards that
    /// hand their reply to the composer use, because it is one control doing one thing. The record
    /// keeps the answer's own name, as the confirmation card's does (`Asked for more`).
    public static let sendBackAction = en.sendBackAction
    /// What the composer's bar says it is about to send back, ahead of the task's own title
    /// (`DECISION_SENDING_BACK_PREFIX`). English on purpose: the bar's words reach the agent, and
    /// `ComposerWords.replyBanner` says them in the reader's language (`sessions.composerReplySendingBack`).
    public static let sendingBackPrefix = "Sending back: "
    /// What the armed composer asks for (`DECISION_SEND_BACK_LABEL`). The door refuses a SEND_BACK
    /// carrying no note and writes nothing at all, and that note is what the next revision has to
    /// answer — so the box asks for exactly that, in the words the door's own refusal action uses.
    /// English here too; `ComposerWords.word` draws it as `sessions.composerReplyNextVersion`.
    public static let sendBackLabel = "What does the next version have to show?"
    /// What the second action promises (`DECISION_SEND_BACK_HINT`), printed under the buttons
    /// rather than hidden in its tooltip: a touch screen has no hover, and a reader who cannot see
    /// this cannot tell whether pressing it closes the task. It is the sentence the confirmation
    /// card prints, for its own door.
    public static let sendBackHint = en.sendBackHint
    /// Evidence from before the envelope has no claim at all; the line says so rather than
    /// rendering a blank where the card's lead should be.
    public static let noClaim = en.noClaim
    public static let noCriterion = en.noCriterion
    public static let noGaps = en.noGaps
    /// The heading over the criterion's own text (`DECISION_CRITERION_HEADING`). The question is
    /// whether this evidence settles THAT sentence, and a key is not a sentence — so the text
    /// leads the card and the key stays in the meta line, where identity belongs.
    public static let criterionHeading = en.criterionHeading
    /// The submitter's account, folded to one line carrying its length (`decisionClaimFold`): the
    /// longest field on the card and the least decisive.
    public static func claimFold(_ chars: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.evidenceDecisionClaimFold, ["count": .text(String(chars))])
    }
    public static let claimHide = en.claimHide

    /// The door's two refusals that mean "this card is out of date", in the door's own spelling, so
    /// a card can say which one it would meet.
    public static let alreadyDecidedRefusal = "EVIDENCE_JUDGMENT_ALREADY_DECIDED"
    public static let supersededRefusal = "EVIDENCE_JUDGMENT_EVIDENCE_SUPERSEDED"

    /// The gaps that did not fit, counted rather than dropped: they are the body of this card.
    public static func gapsMore(_ rest: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.evidenceMore, ["count": .text(String(rest))])
    }

    /// The gaps heading: a count, so "less is shown" never means "something is hidden".
    public static func gapsHeading(_ total: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        total == 0 ? Words(l10n).noGaps
            : l10n.t(OrbitL10n.Projects.evidenceDecisionGapsHead, ["count": .text(String(total))])
    }

    /// The folded line over the three machine checks. `held` leads because a check that held is a
    /// reason to stop reading; what did not hold is named beside it rather than left to the fold.
    public static func checksHeading(held: Int, total: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        held == total
            ? l10n.t(OrbitL10n.Projects.evidenceDecisionChecked, ["count": .text(String(held))])
            : l10n.t(OrbitL10n.Projects.evidenceDecisionCheckedSomeFailed,
                     ["count": .text(String(held)), "failed": .text(String(total - held))])
    }

    // MARK: the standing, in words

    /// Which of three things the reader is looking at: a question — a version waiting for the
    /// coordinator, opened, asks the same one — one that has moved on, or a card this device could
    /// not re-derive. A version handed to the coordinator is no longer waiting on the reader.
    public static func heading(_ standing: EvidenceDecisionStanding, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let words = Words(l10n)
        switch standing.state {
        case .decidable:                 return words.askHeading
        case .restart:                   return EvidenceRestart.Words(l10n).heading
        case .unread:                              return words.unreadHeading
        case .sent, .superseded, .alreadyDecided:  return words.staleHeading
        }
    }

    /// What a card shows once the read no longer publishes its row: the address, and nothing else.
    public static func addressLine(_ standing: EvidenceDecisionStanding, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        "\(standing.taskId) · \(Words(l10n).rev(standing.evidenceRevision))"
    }

    /// Why this card cannot be answered, addressed to the reader looking at its dead buttons.
    ///
    /// Each sentence names the refusal the door would give, because that is the fact: a reader told
    /// only "you cannot" has been told the button is broken.
    public static func staleExplanation(_ standing: EvidenceDecisionStanding,
                                        l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        switch standing.state {
        // Nothing to explain: a question, or a delivery receipt with its own line (`sentLine`).
        case .decidable, .sent, .restart:
            return nil
        case .superseded(let replacement):
            return l10n.t(OrbitL10n.Projects.evidenceDecisionSuperseded,
                          ["latest": .text(replacement.evidenceRevision),
                           "version": .text(standing.evidenceRevision),
                           "code": .text(supersededRefusal)])
        case .alreadyDecided:
            return l10n.t(OrbitL10n.Projects.evidenceDecisionAlreadyDecided,
                          ["code": .text(alreadyDecidedRefusal)])
        case .unread:
            return l10n.t(OrbitL10n.Projects.evidenceDecisionUnread)
        }
    }

    // MARK: the body, in the order a person decides in

    /// How many gaps the card shows before it starts counting.
    ///
    /// Three, and NOT platform-forked, unlike the claim clamp below. This one is a contract with
    /// the other client rather than a judgment about width: the same evidence has to report the
    /// same "3 shown, N more" on a phone and in a browser, or the two ends disagree about how much
    /// the submitter admitted. What a narrow screen gives up is the checks — never any of this.
    public static let gapsShown = 3

    /// Where a claim starts folding on a 390pt phone, and in a macOS window.
    ///
    /// Two constants because the two clients are read at different widths, and one number for both
    /// would be wrong at one of them: a claim that fits a macOS transcript column on one line eats
    /// four lines of a phone and pushes the gaps and the actions off the screen, while clamping the
    /// window to the phone's number folds a sentence that had room to be read. The FOLD is shared;
    /// the threshold is not.
    public static let claimClampCompact = 90
    public static let claimClampRegular = 220

    /// The clamp for the client this is compiled into. iOS is the compact one; macOS is not.
    #if os(iOS)
    public static let claimClamp = claimClampCompact
    #else
    public static let claimClamp = claimClampRegular
    #endif

    /// The claim as the card shows it at rest — the lead line, folded only when it would crowd out
    /// what the reader is actually judging.
    public static func foldedClaim(_ claim: String, clamp: Int) -> FoldedClaim {
        let trimmed = claim.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count > clamp else { return FoldedClaim(text: trimmed, folded: false) }
        return FoldedClaim(text: String(trimmed.prefix(clamp)) + "…", folded: true)
    }

    /// The line under the claim: which task, which revision, which standard, and when that
    /// revision was submitted (web's meta line). Identity, not substance, which is why it sits
    /// below the claim and above nothing.
    public static func meta(_ row: EvidenceDecisionRow, now: Date = Date(),
                            l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let words = Words(l10n)
        return "\(row.taskId) · \(words.rev(row.evidenceRevision)) · "
            + (row.criterion.map(\.key) ?? words.noCriterion)
            + (row.submittedAt.map { " · \(receiptTime($0, now: now))" } ?? "")
    }

    /// The gaps split into the ones shown and the ones counted.
    public static func gapPreview(_ row: EvidenceDecisionRow) -> GapPreview {
        GapPreview(shown: Array(row.gaps.prefix(gapsShown)),
                   rest: Array(row.gaps.dropFirst(gapsShown)))
    }

    /// The three things nobody has to take on faith, folded into one line.
    ///
    /// Each is a structured field the server already computed, so this is a reading of the row
    /// rather than an opinion about it — which is exactly why they fold and the gaps do not: a
    /// check that held is a reason to stop reading, and a gap is a reason to keep going.
    public static func checks(_ row: EvidenceDecisionRow,
                              l10n: OrbitL10n = OrbitL10n(.en)) -> [EvidenceDecisionCheck] {
        let resolved = row.citations.filter(\.resolved)
        let unresolved = row.citations.filter { !$0.resolved }
        return [
            EvidenceDecisionCheck(
                ok: row.decidability.decidable,
                text: l10n.t(OrbitL10n.Projects.evidenceDecisionCheckCriterion),
                detail: row.decidability.decidable
                    ? row.criterion.map { "\($0.key) · \($0.text)" }
                    : row.decidability.refusal),
            EvidenceDecisionCheck(
                ok: !row.citations.isEmpty && unresolved.isEmpty,
                text: l10n.t(OrbitL10n.Projects.evidenceDecisionCheckCitations,
                             ["resolved": .text(String(resolved.count)), "total": .text(String(row.citations.count))]),
                detail: unresolved.isEmpty
                    ? nil
                    : unresolved.map { "\($0.ref): \($0.reason ?? l10n.t(OrbitL10n.Projects.evidenceDecisionUnresolved))" }
                        .joined(separator: "\n")),
            EvidenceDecisionCheck(
                ok: row.independence.independent,
                text: l10n.t(OrbitL10n.Projects.evidenceDecisionCheckIndependent),
                detail: row.independence.independent ? nil : row.independence.disqualification),
        ]
    }

    /// How many of them held — the number the folded line leads with.
    public static func heldCount(_ row: EvidenceDecisionRow) -> Int {
        checks(row).filter(\.ok).count
    }

    // MARK: the answer

    /// The request one press makes, as data, so what goes to the door can be asserted without a
    /// network — the same tactic the web card takes with `evidenceDecisionRequest`.
    ///
    /// Nil for a send-back without a reason: the door refuses a SEND_BACK carrying no note and
    /// writes nothing at all, so there is no request worth making. The reason is trimmed, because
    /// whitespace is not one, and it rides with a send-back and with nothing else.
    ///
    /// `decidingSessionID` is the conversation the card is pressed in; a row whose `ownerCard` names
    /// another session decides as that one (`decidingSession`).
    public static func request(row: EvidenceDecisionRow, decision: EvidenceDecisionAnswer,
                               note: String? = nil,
                               decidingSessionID: String) -> EvidenceDecisionRequest? {
        let decidingSessionID = decidingSession(row: row, sessionID: decidingSessionID)
        switch decision {
        case .confirm:
            return EvidenceDecisionRequest(decidingSessionId: decidingSessionID,
                                           evidenceRevision: row.evidenceRevision,
                                           decision: .confirm)
        case .sendBack:
            let reason = note?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            guard !reason.isEmpty else { return nil }
            return EvidenceDecisionRequest(decidingSessionId: decidingSessionID,
                                           evidenceRevision: row.evidenceRevision,
                                           decision: .sendBack, note: reason)
        }
    }

    /// What an answer given from a card leaves where it was given: the door's receipt, in the card's
    /// own words (`evidenceDecisionRecordedLine`).
    ///
    /// Only the card whose button was pressed is handed this. The record that OUTLIVES the console
    /// is `receipts` below, drawn from the read.
    public static func recordedLine(_ result: EvidenceDecisionResult, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let words = Words(l10n)
        let action = result.decision == .confirm ? words.confirmAction : words.sendBackAction
        let args: [String: OrbitL10n.Argument] = ["action": .text(action), "revision": .text(result.evidenceRevision)]
        guard let note = result.note, !note.isEmpty else {
            return l10n.t(OrbitL10n.Projects.evidenceDecisionRecordedLine, args)
        }
        return l10n.t(OrbitL10n.Projects.evidenceDecisionRecordedNote, args.merging(["note": .text(note)]) { $1 })
    }

    // MARK: the receipt an answered revision leaves

    /// What a receipt says it is, where the card asked a question. Web's
    /// `EVIDENCE_DECISION_RECORDED_HEADING` and `EVIDENCE_DECISION_AGENT_RECORDED_HEADING`, word for
    /// word — a run of this session reaching the door is a different event from the owner pressing a
    /// card, and the heading is where a reader tells them apart.
    public static let recordedHeading = en.recordedHeading
    public static let agentRecordedHeading = en.agentRecordedHeading
    /// The label over a send-back's reason, as the receipt shows it (web: `DECISION_RECEIPT_REASON`).
    public static let receiptReasonLabel = en.receiptReasonLabel
    /// The label over a confirm's note: it is not a reason anything was sent back (web:
    /// `DECISION_RECEIPT_NOTE`).
    public static let receiptNoteLabel = en.receiptNoteLabel

    // The Mac's receipt, in web's compact form (`DECISION_RECEIPT_*`).
    public static let receiptConfirmed = en.receiptConfirmed
    public static let receiptSentBack = en.receiptSentBack
    public static let receiptOpen = en.receiptOpen
    public static let receiptHide = en.receiptHide
    public static let receiptLoading = en.receiptLoading
    public static let receiptUnread = en.receiptUnread
    public static let receiptProvenance = "ORBIT"

    /// Which version, and which person or a run of the session answered it.
    public static func receiptMeta(_ decided: RecordedEvidenceDecision, l10n: OrbitL10n = OrbitL10n(.en),
                                   reader: TeamAccounts.Reader? = nil) -> String {
        let words = Words(l10n)
        let byWho = decided.recordedByAgent ? l10n.t(OrbitL10n.Projects.evidenceReceiptByAgent)
            : l10n.decided(OrbitL10n.Projects.evidenceReceiptByYou, OrbitL10n.Projects.evidenceReceiptByMember,
                           by: reader?.decidedBy(decided.decidedById, l10n: l10n))
        return "· \(words.rev(decided.evidenceRevision)) · \(byWho)"
    }

    /// The label over a receipt's note: a send-back's reason, or a confirm's note.
    public static func noteLabel(_ decided: RecordedEvidenceDecision, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let words = Words(l10n)
        return decided.decision == .confirm ? words.receiptNoteLabel : words.receiptReasonLabel
    }

    /// A receipt's note under its label: a send-back's reason (`projects.evidenceReceiptReason`), or a
    /// confirm's note, which is not a reason anything was sent back (`projects.evidenceReceiptNote`).
    public static func noteLine(_ decided: RecordedEvidenceDecision, note: String,
                                l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(decided.decision == .confirm ? OrbitL10n.Projects.evidenceReceiptNote
                                            : OrbitL10n.Projects.evidenceReceiptReason,
               ["note": .text(note)])
    }

    /// The fold over a receipt's note on a native receipt, which shows it only when asked.
    public static func noteToggle(_ decided: RecordedEvidenceDecision, open: Bool,
                                  l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let key = switch (decided.decision == .confirm, open) {
        case (true, false):  OrbitL10n.Projects.evidenceReceiptShowNote
        case (true, true):   OrbitL10n.Projects.evidenceReceiptHideNote
        case (false, false): OrbitL10n.Projects.evidenceReceiptShowReason
        case (false, true):  OrbitL10n.Projects.evidenceReceiptHideReason
        }
        return l10n.t(key)
    }

    /// When a receipt says it was decided: the clock on the day it happened, `M/D` before it after
    /// — a bare "5:42" on a receipt a week old reads as this morning. The rule every receipt keeps
    /// (`OwnerConfirmations.receiptTime`, decision D4 A; web `decisionReceiptTime`).
    public static func receiptTime(_ decidedAt: String, now: Date = Date()) -> String {
        OwnerConfirmations.receiptTime(decidedAt, now: now) ?? decidedAt
    }

    /// The same moment for a reader in `l10n`'s language: English keeps the device's own clock, as
    /// before; another language reads its own short clock, the date ahead of it on another day.
    public static func receiptTime(_ decidedAt: String, now: Date = Date(), l10n: OrbitL10n) -> String {
        guard l10n.language != .en else { return receiptTime(decidedAt, now: now) }
        return OwnerConfirmations.receiptTime(decidedAt, now: now,
                                              locale: Locale(identifier: l10n.language.rawValue)) ?? decidedAt
    }

    /// When the card's version was submitted, as the card's head says it beside the provenance mark
    /// (board evidence-waits-for-coordinator; web `evidenceSubmittedLine`). Nil for a card with no
    /// row to read, a row from a server that sends no time, or a time that does not parse.
    public static func submittedLine(_ standing: EvidenceDecisionStanding, now: Date = Date(),
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let at = standing.row?.submittedAt,
              let time = OwnerConfirmations.receiptTime(
                at, now: now,
                locale: l10n.language == .en ? .current : Locale(identifier: l10n.language.rawValue))
        else { return nil }
        return l10n.t(OrbitL10n.Projects.evidenceSubmitted, ["time": .text(time)])
    }

    /// The receipt's line: which answer, to which revision, and when — web's `decisionReceiptLine`,
    /// word for word.
    public static func receiptLine(_ decided: RecordedEvidenceDecision,
                                   now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let words = Words(l10n)
        let action = decided.decision == .confirm ? words.confirmAction : words.sendBackAction
        return "\(action) · \(words.rev(decided.evidenceRevision)) · \(receiptTime(decided.decidedAt, now: now, l10n: l10n))"
    }

    /// One answer this console draws as a record.
    public struct Receipt: Equatable, Sendable, Identifiable {
        public let decided: RecordedEvidenceDecision

        public init(decided: RecordedEvidenceDecision) {
            self.decided = decided
        }

        /// The door's own clock — see `CriteriaDecisions.Receipt.moment`.
        public var moment: String { decided.decidedAt }

        /// Beside the question card's id rather than equal to it — see `DeliveredDecisionCard`,
        /// where both rows can be on screen at once for one revision.
        public var id: String { "evidence-decision-receipt-\(decided.id)" }
    }

    /// The receipts this console draws for the revisions ITS session has answered.
    ///
    /// WHY THIS IS NOT THE PRESSING WINDOW'S
    /// -------------------------------------
    /// A receipt used to be written by the console that pressed (`appendDecisionLine`) and kept in
    /// memory, so closing the console or relaunching the app took the decision out of the
    /// conversation — the same defect the criteria receipt had, reported by the account owner on
    /// 2026-09-16. The answers are committed rows the pending read publishes (`decided`, scoped to
    /// the deciding session), so they are derived here like everything else on a card, and a device
    /// that never saw the question still shows what was decided.
    ///
    /// Placed by the row's own clock and never by a captured one: the record carries `decidedAt`, and
    /// `TranscriptRows.build` resolves it against the rows loaded at render time — inside the window
    /// it sits where the decision happened, above it it leads at the head
    /// (`ReceiptAnchor.Placement`), including on the console that opened a day later.
    public static func receipts(queue: EvidenceDecisionQueue?) -> [Receipt] {
        guard let queue else { return [] }
        return queue.decided.map { Receipt(decided: $0) }
    }

    /// Whether the read says this revision was answered — what makes its question card give way.
    public static func answered(_ queue: EvidenceDecisionQueue?, taskID: String,
                                evidenceRevision: String) -> Bool {
        queue?.decided.contains { $0.taskId == taskID && $0.evidenceRevision == evidenceRevision }
            ?? false
    }

    /// What a version that waited says once it is handed over, ahead of when
    /// (`EVIDENCE_DECISION_SENT_TO_COORDINATOR`).
    public static let sentToCoordinator = en.sentToCoordinator

    /// The one line a version that waited leaves once it is handed to the coordinator.
    public static func sentLine(_ deliveredAt: String, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        "\(Words(l10n).sentToCoordinator) · \(receiptTime(deliveredAt, now: now, l10n: l10n))"
    }
}

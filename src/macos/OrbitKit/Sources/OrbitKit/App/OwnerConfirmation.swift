import Foundation

/* ─────────────────────────────────────────────────────────────────────────────────────────────
   THE OWNER-CONFIRMATION CARD — THE NATIVE HALF OF WEB'S `OwnerConfirmationCard.tsx`
   ─────────────────────────────────────────────────────────────────────────────────────────────

   AN OWNER_CONFIRMED TASK IS SETTLED BY ITS OWNER, AND BY NOBODY ELSE
   ------------------------------------------------------------------
   The fourth completion criterion ends a run the way the other three end a verification: a run of
   the task finishes its turn, the server records that as a question addressed to the account owner
   (`owner-confirmation-read.ts`), and the answer is one `POST /tasks/:taskId/owner-confirmation`
   with the owner's own sign-in — no `x-orbit-session-id`, no agent in the path. So this is not an
   approval: nothing stops the turn for it, and the card is drawn from the read the same way the
   evidence card is (`EvidenceDecision.swift`), in the run's own session, in whatever project the
   task is filed under — including none.

   ONE PLACE TO ANSWER
   -------------------
   While a run of the task is waiting, the card in that run's session is the only place it is
   answered; the task's own panel only points at it. With no run waiting — a task that never ran, or
   one whose report was already answered — the panel carries `Confirm done` itself. Never both: a
   second place to answer is a second answer racing the first.

   AND ONE PLACE TO TYPE
   ---------------------
   The card's second answer sends the report back with a reason, and that reason is an ordinary
   message to this session — which is what the composer at the bottom of the screen already is. So
   `Chat about this` arms the composer rather than growing a box inside the card: the bar names
   what the next send answers, the send goes to the door as `SEND_BACK` + note instead of starting
   a turn, and there are never two places on screen taking the same sentence. It is the same
   handoff the question card makes (`Approvals.chatReplyLabel`), for the same reason.

   NOTHING IS FROZEN INTO THE CARD EXCEPT THE ADDRESS
   --------------------------------------------------
   A delivered card keeps one thing across renders — the `requestId` it was drawn for, which is the
   door's compare-and-set — and re-derives everything else from the read. So a request answered in a
   browser, displaced by a later run's report, or not readable right now is a conclusion about the
   read rather than local state somebody has to remember to clear, and the two buttons below are
   live in exactly one of those cases.

   The mirror on the other side is `src/web/src/components/OwnerConfirmationCard.tsx`.
   `OwnerConfirmationCopyParityTests` reads that file and fails when the words drift.
   ───────────────────────────────────────────────────────────────────────────────────────────── */

// MARK: - the read, as the server publishes it

/// What the run said when it ended the turn the owner is being asked about: its last message.
public struct OwnerConfirmationReport: Codable, Equatable, Sendable {
    public var text: String
    /// ISO-8601, as JSON carries it. Never parsed here.
    public let reportedAt: String
    /// The run event's own translation of that message, served when it is in the owner's current
    /// language (Settings › Translation); nil otherwise.
    public let translation: ReplyTranslation?

    public init(text: String, reportedAt: String, translation: ReplyTranslation? = nil) {
        self.text = text
        self.reportedAt = reportedAt
        self.translation = translation
    }

    private enum CodingKeys: String, CodingKey { case text, reportedAt, translation }

    public init(from decoder: Decoder) throws {
        let box = try decoder.container(keyedBy: CodingKeys.self)
        text = try box.decode(String.self, forKey: .text)
        reportedAt = try box.decode(String.self, forKey: .reportedAt)
        translation = ReplyTranslation.parse((try? box.decodeIfPresent(JSONValue.self, forKey: .translation)) ?? nil)
    }
}

/// The question in front of the owner now. `sessionId` is where the card is drawn and where a
/// send-back's reason is delivered.
public struct OwnerConfirmationWaiting: Codable, Equatable, Sendable {
    public let requestId: String
    public let sessionId: String
    public let requestedAt: String
    public let report: OwnerConfirmationReport?
    /// Its review (`OwnerConfirmationReview.swift`); nil when it has no reviewer, from an older
    /// server, and when this build cannot read it — a review costs its own bar, never the card.
    public let review: OwnerConfirmationReviewView?

    public init(requestId: String, sessionId: String, requestedAt: String,
                report: OwnerConfirmationReport? = nil, review: OwnerConfirmationReviewView? = nil) {
        self.requestId = requestId
        self.sessionId = sessionId
        self.requestedAt = requestedAt
        self.report = report
        self.review = review
    }

    private enum CodingKeys: String, CodingKey { case requestId, sessionId, requestedAt, report, review }

    public init(from decoder: Decoder) throws {
        let box = try decoder.container(keyedBy: CodingKeys.self)
        requestId = try box.decode(String.self, forKey: .requestId)
        sessionId = try box.decode(String.self, forKey: .sessionId)
        requestedAt = try box.decode(String.self, forKey: .requestedAt)
        report = try box.decodeIfPresent(OwnerConfirmationReport.self, forKey: .report)
        review = try? box.decodeIfPresent(OwnerConfirmationReviewView.self, forKey: .review)
    }
}

/// One decision the owner recorded, as its receipt draws it back.
public struct RecordedOwnerDecision: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let decision: OwnerDecision
    public let note: String?
    public let decidedAt: String
    public let decidedByType: String?
    /// The request it answered; nil for a confirmation pressed while no run was waiting.
    public let requestId: String?
    /// The session the answered run reported in, where its receipt is drawn; nil with `requestId`.
    public let sessionId: String?
    /// What that run had reported, so a receipt can say what was confirmed.
    public let report: OwnerConfirmationReport?
    /// The answered request's review as it stands now, drawn under the receipt (§9 L3) — including
    /// one that came in after the decision.
    public let review: OwnerConfirmationReviewView?
    /// The review's state when the owner decided; nil for a panel confirmation.
    public let reviewStateAtDecision: String?
    /// The REVIEW record the decision was made against.
    public let reviewRecordId: String?
    /// The owner's answers to that review's questions; empty when it asked none.
    public let answers: [OwnerConfirmationAnswer]
    /// Who decided.
    public var decidedById: String? = nil

    public init(id: String, decision: OwnerDecision, note: String? = nil, decidedAt: String,
                decidedByType: String? = nil, requestId: String? = nil, sessionId: String? = nil,
                report: OwnerConfirmationReport? = nil, review: OwnerConfirmationReviewView? = nil,
                reviewStateAtDecision: String? = nil, reviewRecordId: String? = nil,
                answers: [OwnerConfirmationAnswer] = []) {
        self.id = id
        self.decision = decision
        self.note = note
        self.decidedAt = decidedAt
        self.decidedByType = decidedByType
        self.requestId = requestId
        self.sessionId = sessionId
        self.report = report
        self.review = review
        self.reviewStateAtDecision = reviewStateAtDecision
        self.reviewRecordId = reviewRecordId
        self.answers = answers
    }

    private enum CodingKeys: String, CodingKey {
        case id, decision, note, decidedAt, decidedByType, requestId, sessionId, report
        case review, reviewStateAtDecision, reviewRecordId, answers, decidedById
    }

    /// The review's fields are best-effort, as the card's are: a receipt is drawn from the decision,
    /// and a review this build cannot read costs the review alone.
    public init(from decoder: Decoder) throws {
        let box = try decoder.container(keyedBy: CodingKeys.self)
        id = try box.decode(String.self, forKey: .id)
        decision = try box.decode(OwnerDecision.self, forKey: .decision)
        note = try box.decodeIfPresent(String.self, forKey: .note)
        decidedAt = try box.decode(String.self, forKey: .decidedAt)
        decidedByType = try box.decodeIfPresent(String.self, forKey: .decidedByType)
        requestId = try box.decodeIfPresent(String.self, forKey: .requestId)
        sessionId = try box.decodeIfPresent(String.self, forKey: .sessionId)
        report = try box.decodeIfPresent(OwnerConfirmationReport.self, forKey: .report)
        review = try? box.decodeIfPresent(OwnerConfirmationReviewView.self, forKey: .review)
        reviewStateAtDecision = try? box.decodeIfPresent(String.self, forKey: .reviewStateAtDecision)
        reviewRecordId = try? box.decodeIfPresent(String.self, forKey: .reviewRecordId)
        answers = (try? box.decodeIfPresent([OwnerConfirmationAnswer].self, forKey: .answers)) ?? []
        decidedById = (try? box.decodeIfPresent(String.self, forKey: .decidedById)) ?? nil
    }
}

/// `GET /tasks/:taskId/owner-confirmation`.
public struct OwnerConfirmationView: Codable, Equatable, Sendable {
    public let taskId: String
    public let title: String
    public let status: String
    public let projectId: String?
    public let completionCriterion: String
    /// What settles the task, in its own words.
    public let acceptanceCriteria: String?
    /// Null unless the task declares OWNER_CONFIRMED, has not settled, and a run is waiting on it.
    public let waiting: OwnerConfirmationWaiting?
    /// Every decision recorded about this task, oldest first.
    public let decisions: [RecordedOwnerDecision]
    /// What confirming sets off, while a run is waiting; nil otherwise, and from an older server.
    public let ifConfirmed: OwnerConfirmationIfConfirmed?
    /// The reports a reviewer sent back to the run, oldest first (§8 B6): no decision answers them,
    /// so the card each was is drawn as the record it became. Empty from an older server.
    public let reviewerReturns: [ReviewerReturnedRequest]

    public init(taskId: String, title: String, status: String, projectId: String? = nil,
                completionCriterion: String, acceptanceCriteria: String? = nil,
                waiting: OwnerConfirmationWaiting? = nil,
                decisions: [RecordedOwnerDecision] = [],
                ifConfirmed: OwnerConfirmationIfConfirmed? = nil,
                reviewerReturns: [ReviewerReturnedRequest] = []) {
        self.taskId = taskId
        self.title = title
        self.status = status
        self.projectId = projectId
        self.completionCriterion = completionCriterion
        self.acceptanceCriteria = acceptanceCriteria
        self.waiting = waiting
        self.decisions = decisions
        self.ifConfirmed = ifConfirmed
        self.reviewerReturns = reviewerReturns
    }

    private enum CodingKeys: String, CodingKey {
        case taskId, title, status, projectId, completionCriterion, acceptanceCriteria, waiting
        case decisions, ifConfirmed, reviewerReturns
    }

    public init(from decoder: Decoder) throws {
        let box = try decoder.container(keyedBy: CodingKeys.self)
        taskId = try box.decode(String.self, forKey: .taskId)
        title = try box.decode(String.self, forKey: .title)
        status = try box.decode(String.self, forKey: .status)
        projectId = try box.decodeIfPresent(String.self, forKey: .projectId)
        completionCriterion = try box.decode(String.self, forKey: .completionCriterion)
        acceptanceCriteria = try box.decodeIfPresent(String.self, forKey: .acceptanceCriteria)
        waiting = try box.decodeIfPresent(OwnerConfirmationWaiting.self, forKey: .waiting)
        decisions = try box.decode([RecordedOwnerDecision].self, forKey: .decisions)
        ifConfirmed = try box.decodeIfPresent(OwnerConfirmationIfConfirmed.self, forKey: .ifConfirmed)
        reviewerReturns = (try? box.decodeIfPresent([ReviewerReturnedRequest].self,
                                                    forKey: .reviewerReturns)) ?? []
    }
}

// MARK: - what confirming sets off (`OwnerConfirmationIfConfirmed` in `@orbit/shared`)

/// When a task waiting on this one starts once it is DONE: by itself with a slot free, by itself
/// once a slot frees, or not by itself — it becomes ready and waits for somebody.
public enum OwnerConfirmationStart: String, Codable, Equatable, Sendable {
    case now = "NOW"
    case whenSlotFrees = "WHEN_SLOT_FREES"
    case manual = "MANUAL"
}

/// One task that waits on this one and that confirming releases.
public struct OwnerConfirmationStartsTask: Codable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let starts: OwnerConfirmationStart

    public init(id: String, title: String, starts: OwnerConfirmationStart) {
        self.id = id
        self.title = title
        self.starts = starts
    }
}

/// Whether the run's branch is on main — a merge receipt first, the runner's verdict where no
/// receipt answers, UNKNOWN when neither says.
public enum OwnerConfirmationOnMain: String, Codable, Equatable, Sendable {
    case yes = "YES"
    case no = "NO"
    case unknown = "UNKNOWN"
}

/// The branch the waiting run worked on.
public struct OwnerConfirmationBranch: Codable, Equatable, Sendable {
    public let name: String
    public let linesAdded: Int
    public let linesRemoved: Int
    public let files: Int
    public let onMain: OwnerConfirmationOnMain

    public init(name: String, linesAdded: Int, linesRemoved: Int, files: Int,
                onMain: OwnerConfirmationOnMain) {
        self.name = name
        self.linesAdded = linesAdded
        self.linesRemoved = linesRemoved
        self.files = files
        self.onMain = onMain
    }
}

/// How the task's work reaches main once it is DONE: not at all (which includes a branch with no
/// changes, §10.5 O-L8), onto the project's integration line with main asking the owner again, onto
/// main by itself once the check is clean, or pushed there by the agent itself in an `AGENT_PUSH`
/// project (§10.5 O-L2). `NONE` is `landsNothing` here
/// so that it can never be read as an optional's `.none`.
public enum OwnerConfirmationLanding: String, Codable, Equatable, Sendable {
    case landsNothing = "NONE"
    case lineThenOwner = "LINE_THEN_OWNER"
    case autoMain = "AUTO_MAIN"
    case agentPushed = "AGENT_PUSHED"
}

/// The task's run, which its DONE ends, with its `bg_run` jobs still running.
public struct OwnerConfirmationEndsSession: Codable, Equatable, Sendable {
    public let sessionId: String
    public let runningBgJobs: Int

    public init(sessionId: String, runningBgJobs: Int) {
        self.sessionId = sessionId
        self.runningBgJobs = runningBgJobs
    }
}

/// What the card shows above its buttons. Best-effort on the server, item by item: an item it
/// could not read is absent, never a guess — and so is one this client cannot read, so a value it
/// does not know costs that item and never the card. A branch or a run that is null draws exactly
/// what an absent one does: no row.
public struct OwnerConfirmationIfConfirmed: Codable, Equatable, Sendable {
    /// The tasks waiting on this one that its DONE releases, in the order they start.
    public let startsTasks: [OwnerConfirmationStartsTask]?
    /// True when those tasks are released by the work LANDING, not by the confirmation.
    public let startsAfterLanding: Bool?
    public let branch: OwnerConfirmationBranch?
    public let landing: OwnerConfirmationLanding?
    public let endsSession: OwnerConfirmationEndsSession?
    /// The project's main branch by name, which the branch and landing rows say "main" of. Nil when
    /// the task is in no project, its project has no repository bound, or the server predates it —
    /// and the rows then say main.
    public let mainBranch: String?

    public init(startsTasks: [OwnerConfirmationStartsTask]? = nil, startsAfterLanding: Bool? = nil,
                branch: OwnerConfirmationBranch? = nil, landing: OwnerConfirmationLanding? = nil,
                endsSession: OwnerConfirmationEndsSession? = nil, mainBranch: String? = nil) {
        self.startsTasks = startsTasks
        self.startsAfterLanding = startsAfterLanding
        self.branch = branch
        self.landing = landing
        self.endsSession = endsSession
        self.mainBranch = mainBranch
    }

    private enum CodingKeys: String, CodingKey {
        case startsTasks, startsAfterLanding, branch, landing, endsSession, mainBranch
    }

    public init(from decoder: Decoder) throws {
        let box = try? decoder.container(keyedBy: CodingKeys.self)
        startsTasks = try? box?.decodeIfPresent([OwnerConfirmationStartsTask].self,
                                                forKey: .startsTasks)
        startsAfterLanding = try? box?.decodeIfPresent(Bool.self, forKey: .startsAfterLanding)
        branch = try? box?.decodeIfPresent(OwnerConfirmationBranch.self, forKey: .branch)
        landing = try? box?.decodeIfPresent(OwnerConfirmationLanding.self, forKey: .landing)
        endsSession = try? box?.decodeIfPresent(OwnerConfirmationEndsSession.self,
                                                forKey: .endsSession)
        mainBranch = try? box?.decodeIfPresent(String.self, forKey: .mainBranch)
    }
}

// MARK: - the door

/// The two answers the door takes. As with the evidence door there is deliberately no third that
/// leaves the question pending: not deciding yet is simply not pressing.
public enum OwnerDecision: String, Codable, Equatable, Sendable {
    case confirm = "CONFIRM"
    case sendBack = "SEND_BACK"
}

/// The body one press sends to `POST /tasks/:taskId/owner-confirmation`.
///
/// `requestId` is the report the card was drawn for — the compare-and-set the door holds a press
/// to — and nil for the task panel, which answers "no run is waiting". It is always written, null
/// included, so what reaches the door says which question was answered rather than leaving it
/// implied; `note` rides with a send-back and with nothing else.
///
/// A confirmation always writes `reviewRecordId` too — the review record its card drew, null when
/// it drew none (docs/owner-confirmation-review-contract.md §7 Q3). The key being there is how the
/// door knows this client knows about reviews, so it is written with `encodeNil` rather than left
/// out; `answers` ride beside it when the review asked anything. A send-back carries neither.
public struct OwnerDecisionRequest: Encodable, Equatable, Sendable {
    public let decision: OwnerDecision
    public let requestId: String?
    public let note: String?
    public let reviewRecordId: String?
    public let answers: [OwnerAnswerBody]
    /// Send as written, after a 422 TRANSLATION_FAILED: the owner's words go untranslated. Only
    /// `true` is written.
    public let sendAsWritten: Bool

    public init(decision: OwnerDecision, requestId: String? = nil, note: String? = nil,
                reviewRecordId: String? = nil, answers: [OwnerAnswerBody] = [],
                sendAsWritten: Bool = false) {
        self.decision = decision
        self.requestId = requestId
        self.note = note
        self.reviewRecordId = reviewRecordId
        self.answers = answers
        self.sendAsWritten = sendAsWritten
    }

    private enum CodingKeys: String, CodingKey { case decision, requestId, note, reviewRecordId, answers, sendAsWritten }

    public func encode(to encoder: Encoder) throws {
        var box = encoder.container(keyedBy: CodingKeys.self)
        try box.encode(decision, forKey: .decision)
        try box.encode(requestId, forKey: .requestId)
        try box.encodeIfPresent(note, forKey: .note)
        if sendAsWritten { try box.encode(true, forKey: .sendAsWritten) }
        guard decision == .confirm else { return }
        if let reviewRecordId {
            try box.encode(reviewRecordId, forKey: .reviewRecordId)
        } else {
            try box.encodeNil(forKey: .reviewRecordId)
        }
        if !answers.isEmpty { try box.encode(answers, forKey: .answers) }
    }
}

/// What the door returns once it recorded one — read back, never recomputed by a client.
public struct OwnerDecisionResult: Codable, Equatable, Sendable {
    public let id: String
    public let taskId: String
    public let decision: OwnerDecision
    public let note: String?
    public let decidedAt: String
    public let decidedByType: String?
    public let requestId: String?
    /// The session whose run the decision answered; nil for a confirmation that answered none.
    public let sessionId: String?
    /// Whether this decision settled the task DONE.
    public let completed: Bool?

    public init(id: String, taskId: String, decision: OwnerDecision, note: String? = nil,
                decidedAt: String, decidedByType: String? = nil, requestId: String? = nil,
                sessionId: String? = nil, completed: Bool? = nil) {
        self.id = id
        self.taskId = taskId
        self.decision = decision
        self.note = note
        self.decidedAt = decidedAt
        self.decidedByType = decidedByType
        self.requestId = requestId
        self.sessionId = sessionId
        self.completed = completed
    }
}

// MARK: - where one delivered card stands right now

/// The shapes a delivered card can be in, derived from the read and from nothing else.
public struct OwnerConfirmationStanding: Equatable, Sendable {
    public enum State: Equatable, Sendable {
        /// The request is still the one waiting in THIS session, so the door would take an answer.
        case waiting(OwnerConfirmationWaiting)
        /// A decision answering this request is in the read: the card is a receipt now.
        case answered(RecordedOwnerDecision)
        /// Something else is waiting — a later report, or a report in another session. Every answer
        /// this card could send would be refused as stale; the newer question has its own card.
        case superseded(OwnerConfirmationWaiting)
        /// Its reviewer sent the report back to the run (§8 B6): the card is a record now, with
        /// nothing to press — the owner was not asked.
        case returned(ReviewerReturnedRequest)
        /// Nothing is waiting and nothing answers this request: the task settled, or was reopened.
        case notWaiting
        /// The read has not come back.
        case unread
    }

    public let taskId: String
    public let requestId: String
    public let state: State

    public init(taskId: String, requestId: String, state: State) {
        self.taskId = taskId
        self.requestId = requestId
        self.state = state
    }

    /// The report being asked about, or nil when the read no longer publishes this request as the
    /// question. A card that can no longer be answered shows its address and no report: see the
    /// file header.
    public var waiting: OwnerConfirmationWaiting? {
        if case .waiting(let waiting) = state { return waiting }
        return nil
    }

    /// The decision this card became, when it has been answered.
    public var receipt: RecordedOwnerDecision? {
        if case .answered(let decided) = state { return decided }
        return nil
    }

    /// Whether the door would take an answer from this card: true for exactly one state.
    public var answerable: Bool { waiting != nil }

    /// The return this card became, when its reviewer sent the report back.
    public var returned: ReviewerReturnedRequest? {
        if case .returned(let returned) = state { return returned }
        return nil
    }
}

// MARK: - the logic

public enum OwnerConfirmations {

    // MARK: which session gets the card, and where one stands

    /// The question waiting in THIS session, or nil — the card is drawn in the session that
    /// reported, in no other (`ownerConfirmationWaitingIn` on the web side).
    public static func waitingIn(_ view: OwnerConfirmationView?,
                                 sessionID: String?) -> OwnerConfirmationWaiting? {
        guard let waiting = view?.waiting, let sessionID else { return nil }
        return waiting.sessionId == sessionID ? waiting : nil
    }

    /// The decisions whose receipts belong in this session: the ones that answered its run.
    public static func receiptsIn(_ view: OwnerConfirmationView?,
                                  sessionID: String?) -> [RecordedOwnerDecision] {
        guard let view, let sessionID else { return [] }
        return view.decisions.filter { $0.sessionId == sessionID }
    }

    /// One recorded decision this console draws as a record.
    public struct Receipt: Equatable, Sendable, Identifiable {
        public let taskId: String
        public let decided: RecordedOwnerDecision

        public init(taskId: String, decided: RecordedOwnerDecision) {
            self.taskId = taskId
            self.decided = decided
        }

        /// The door's own clock — see `CriteriaDecisions.Receipt.moment`.
        public var moment: String { decided.decidedAt }

        /// The row this record is drawn in — the card's own address rather than a second spelling of
        /// it, so the id the console dedupes on and the id the transcript draws cannot drift.
        public var id: String {
            DeliveredDecisionCard(kind: .ownerDecisionReceipt(taskID: taskId,
                                                              decisionID: decided.id)).id
        }
    }

    /// The receipts this conversation draws, each where its decision was MADE — the fourth of the
    /// four records placed that way, beside the criteria decision's, the evidence decision's and the
    /// standard set's confirmation.
    ///
    /// WHAT ARRIVING COST
    /// ------------------
    /// These used to be delivered as cards, which anchors them to the item that was last when the
    /// READ came back (`DeliveryAnchor`) — a moment that belongs to this device rather than to the
    /// decision. On the device that was present the two agree; on any other one the whole history
    /// piles up under the newest row. The account owner's iOS screenshot, 2026-09-20: three
    /// `Decision recorded` cards stacked at the bottom of a conversation that had gone on for a day
    /// after them, in a stack reserved for what is true NOW. `decidedAt` is published by the read,
    /// so the moment was never missing — this is the move `CriteriaDecisions.receipts` makes, and the
    /// web client draws these by `decidedAt` already (`ownerDecisionReceiptsIn`).
    ///
    /// A decision older than everything this console holds is still drawn: the record carries
    /// `decidedAt`, and the row it belongs in is resolved against the rows loaded at render time
    /// (`ReceiptAnchor.Placement`) — where it happened when that row is loaded, the head of the
    /// window when the moment is above it. Nothing is captured here but the decision.
    public static func receipts(_ view: OwnerConfirmationView?,
                                sessionID: String?) -> [Receipt] {
        guard let view else { return [] }
        return receiptsIn(view, sessionID: sessionID).map { decided in
            Receipt(taskId: view.taskId, decided: decided)
        }
    }

    /// Where one delivered card stands RIGHT NOW. A nil read is `unread` and never "nothing is
    /// waiting": a card that could not re-derive itself cannot say the door would accept anything.
    public static func standing(_ view: OwnerConfirmationView?, sessionID: String?,
                                requestID: String) -> OwnerConfirmationStanding {
        OwnerConfirmationStanding(taskId: view?.taskId ?? "", requestId: requestID,
                                  state: state(view, sessionID: sessionID, requestID: requestID))
    }

    private static func state(_ view: OwnerConfirmationView?, sessionID: String?,
                              requestID: String) -> OwnerConfirmationStanding.State {
        guard let view else { return .unread }
        // Answered first: a request a decision answers is over, whatever has been asked since — the
        // new question has its own card and this one has become its receipt.
        if let decided = view.decisions.first(where: { $0.requestId == requestID }) {
            return .answered(decided)
        }
        // Returned by its reviewer: answered too, by nobody the owner was asked to be (§8 B3).
        if let returned = view.reviewerReturns.first(where: { $0.requestId == requestID }) {
            return .returned(returned)
        }
        guard let waiting = view.waiting else { return .notWaiting }
        guard waiting.requestId == requestID, waiting.sessionId == sessionID else {
            return .superseded(waiting)
        }
        return .waiting(waiting)
    }

    /// The receipt for one recorded decision, when the read still publishes it — the row a receipt
    /// card renders, re-derived rather than kept.
    public static func receipt(_ view: OwnerConfirmationView?,
                               decisionID: String) -> RecordedOwnerDecision? {
        view?.decisions.first(where: { $0.id == decisionID })
    }

    /// Whether this card is still a QUESTION — which is not the same as whether it can be answered.
    /// The difference is one case, for the reason `EvidenceDecisions.isOpen` gives: a card this
    /// device could not re-derive is unanswerable and still open.
    public static func isOpen(_ standing: OwnerConfirmationStanding) -> Bool {
        switch standing.state {
        case .waiting, .unread:            return true
        case .answered, .returned, .superseded, .notWaiting: return false
        }
    }

    // MARK: the copy
    //
    // Every string below is the one its web twin declares, and `OwnerConfirmationCopyParityTests`
    // checks that by reading `OwnerConfirmationCard.tsx` / `WorkspaceView.tsx`. Two clients wording
    // one confirmation differently is two answers that happen to write the same row.

    /// The card's heading (`OWNER_CONFIRMATION_HEADING`).
    public static var heading: String { en.heading }
    public static var confirmAction: String { en.confirmAction }
    /// The other answer, and the same words the question card and Orbit's own asks use for it
    /// (`Approvals.chatAction`): three cards, one control, because all three do the same thing —
    /// hand the reply to the main composer, where the next send carries it to that card's door.
    public static var sendBackAction: String { en.sendBackAction }
    /// What the composer asks for while it is armed: the reason's label, as the card used to
    /// print it over its own box.
    public static var sendBackLabel: String { en.sendBackLabel }
    /// What the action promises before it is pressed, where the card has room to say it (a tooltip
    /// on the desktop): the door refuses a send-back carrying no note and writes nothing at all,
    /// and a confirmation sent back is not a task closed.
    public static var sendBackHint: String { en.sendBackHint }
    /// What the composer says it is about to answer while armed, ahead of the task's own title.
    public static var sendingBackPrefix: String { en.sendingBackPrefix }
    public static var whatSettlesIt: String { en.whatSettlesIt }
    public static var whatTheRunReported: String { en.whatTheRunReported }
    public static var showAll: String { en.showAll }
    public static var showLess: String { en.showLess }
    public static var noCriteria: String { en.noCriteria }
    public static var noReport: String { en.noReport }
    /// What the line under the title says (`OWNER_CONFIRMATION_YOURS`): which completion criterion
    /// this task carries, as the fact it is about the reader rather than as the enum
    /// `OWNER_CONFIRMED`. The id stays beside it, quieter — an address somebody occasionally
    /// copies and never reads.
    public static var yours: String { en.yours }
    public static var confirmedHeading: String { en.confirmedHeading }
    public static var sentBackHeading: String { en.sentBackHeading }
    public static var showWhatSettledIt: String { en.showWhatSettledIt }
    public static var hideWhatSettledIt: String { en.hideWhatSettledIt }
    /// What a session row and the session header say while one of these cards is waiting — the one
    /// string the list and the console share with the browser.
    public static var waitingForConfirmation: String { en.waitingForConfirmation }

    /// Where the report starts being folded (`REPORT_CLAMP`): long enough for a sentence or two,
    /// short enough that the buttons stay on a phone's screen.
    public static let reportClamp = 240

    /// The block right above Confirm done (`IF_YOU_CONFIRM`): what the press sets off, as Orbit
    /// computed it from its own records. It wears no author — the two boxes above it quote the
    /// task and the agent, this does not.
    public static var ifYouConfirm: String { en.ifYouConfirm }
    public static var notOnMain: String { notOn("main") }
    public static var noRecordOnMain: String { noRecordOn("main") }
    /// The branch row when the branch has no changes and the read says nothing lands (§10.5 O-L8).
    public static var noChanges: String { en.noChanges }
    public static var lineThenOwner: String { lineThenOwner("main") }
    public static var autoMain: String { autoMain("main") }
    /// An AGENT_PUSH project's task (§10.5 O-L2): no merge card follows the confirmation — the agent
    /// pushes the work itself, and an observation records the landing once it sees the commit.
    public static var agentPushed: String { agentPushed("main") }
    public static var endsSession: String { en.endsSession }
    /// The four above that name main, said of the project's main branch (`ifConfirmed.mainBranch`):
    /// for a project on main, each says its constant's words.
    public static func notOn(_ main: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.confirmIfNotOnMain, ["branch": .text(main)])
    }
    public static func noRecordOn(_ main: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.confirmIfNoRecord, ["branch": .text(main)])
    }
    public static func lineThenOwner(_ main: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.confirmIfLineThenOwner, ["branch": .text(main)])
    }
    public static func autoMain(_ main: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.confirmIfAutoMain, ["branch": .text(main)])
    }
    public static func agentPushed(_ main: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.confirmIfAgentPushed, ["branch": .text(main)])
    }

    /// What the card's mark says about itself, now that an agent's words can stand on it twice — the
    /// report and the review — each in a box naming who wrote it (contract §10 G3;
    /// `OWNER_CONFIRMATION_AUTHORSHIP_TITLE`).
    public static var authorshipTitle: String { en.authorshipTitle }

    // MARK: the review bar's words (`OwnerConfirmationReview.tsx`)

    /// What a run's session row, its header and its task's pointer say while its report is still
    /// with its reviewer (§5 N3): the card is there and can be pressed, but nobody is asking yet.
    public static var underReview: String { en.underReview }
    /// The review bar's label, ahead of who wrote it: a box key like WHAT THE AGENT SAID.
    public static var reviewHeading: String { en.reviewHeading }
    /// The reviewer's name when its conversation's title cannot be read (§1 S5).
    public static var reviewerFallback: String { en.reviewerFallback }
    public static var reviewWillAsk: String { en.reviewWillAsk }
    /// Under a receipt the decision is made, so "Orbit will ask you" no longer holds (§9 L3).
    public static var reviewWillShowHere: String { en.reviewWillShowHere }
    public static var reviewChecked: String { en.reviewChecked }
    public static var reviewNotChecked: String { en.reviewNotChecked }
    public static var reviewLeftOpen: String { en.reviewLeftOpen }
    public static var reviewProblem: String { en.reviewProblem }
    public static var notReviewed: String { en.notReviewed }
    public static var notReviewedTail: String { en.notReviewedTail }
    public static var notReviewedReviewerEnded: String { en.notReviewedReviewerEnded }
    public static var notReviewedReviewerStopped: String { en.notReviewedReviewerStopped }
    public static var notReviewedCoordinatorPaused: String { en.notReviewedCoordinatorPaused }
    public static var notReviewedAutomaticOff: String { en.notReviewedAutomaticOff }
    public static var notReviewedNoCoordinator: String { en.notReviewedNoCoordinator }
    public static var notReviewedUnreachable: String { en.notReviewedUnreachable }
    public static var reviewOutdated: String { en.reviewOutdated }
    public static var reviewEarlierReport: String { en.reviewEarlierReport }
    public static var showOldReview: String { en.showOldReview }
    /// A reviewer sent the report back to the run: the card is a record now (§8 B6).
    public static var returnedToAgent: String { en.returnedToAgent }
    public static var returnedFooter: String { en.returnedFooter }
    /// The card the return draws in the run's own conversation (§8 B6).
    public static var sentBackByReviewer: String { en.sentBackByReviewer }
    /// The fold over a question's evidence (§7 Q2).
    public static var reviewEvidence: String { en.reviewEvidence }
    public static var answersSentWithConfirm: String { en.answersSentWithConfirm }
    /// What a receipt lists the owner's answers under (§7 Q5).
    public static var yourAnswers: String { en.yourAnswers }
    public static var answerNotShown: String { en.answerNotShown }
    public static var beforeReview: String { en.beforeReview }
    /// The card the reviewer's own conversation draws for the turn that asks it to review (§2 D7).
    public static var reviewRequested: String { en.reviewRequested }
    /// The card the reviewer's conversation draws for the owner's answers handed to it (§7 Q5).
    public static var youConfirmed: String { en.youConfirmed }
    public static var answersSentToReviewer: String { en.answersSentToReviewer }
    public static var reviewerWasTold: String { en.reviewerWasTold }
    /// The press onto the run's session — the exception card's words for the same door.
    public static var openTaskSession: String { en.openTaskSession }

    /// The words above, in one language. The static members are the English ones, which the
    /// existing English fixtures read; a view passes its `l10n`.
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        public var heading: String { l10n.t(OrbitL10n.Projects.confirmTaskHeading) }
        public var confirmAction: String { l10n.t(OrbitL10n.Projects.evidenceDecisionConfirm) }
        public var sendBackAction: String { l10n.t(OrbitL10n.Sessions.ownerRequestChat) }
        public var sendBackLabel: String { l10n.t(OrbitL10n.Projects.confirmTaskSendBackLabel) }
        public var sendBackHint: String { l10n.t(OrbitL10n.Projects.confirmTaskSendBackHint) }
        public var sendingBackPrefix: String { l10n.t(OrbitL10n.Projects.confirmTaskReplyingTo) }
        public var whatSettlesIt: String { l10n.t(OrbitL10n.Projects.confirmTaskWhatCounts) }
        public var whatTheRunReported: String { l10n.t(OrbitL10n.Projects.confirmTaskAgentSaid) }
        public var showAll: String { l10n.t(OrbitL10n.Sessions.approvalShowAll) }
        public var showLess: String { l10n.t(OrbitL10n.Common.showLess) }
        public var noCriteria: String { l10n.t(OrbitL10n.Projects.confirmTaskNoCriteria) }
        public var noReport: String { l10n.t(OrbitL10n.Projects.confirmTaskNoReport) }
        public var yours: String { l10n.t(OrbitL10n.Projects.confirmTaskYours) }
        public var confirmedHeading: String { l10n.t(OrbitL10n.Projects.confirmTaskConfirmed) }
        public var sentBackHeading: String { l10n.t(OrbitL10n.Projects.confirmTaskSentBack) }
        public var showWhatSettledIt: String { l10n.t(OrbitL10n.Projects.confirmTaskShowCounted) }
        public var hideWhatSettledIt: String { l10n.t(OrbitL10n.Projects.confirmTaskHideCounted) }
        public var waitingForConfirmation: String { l10n.t(OrbitL10n.Projects.confirmTaskWaiting) }
        public var ifYouConfirm: String { l10n.t(OrbitL10n.Projects.confirmIfYouConfirm) }
        public var noChanges: String { l10n.t(OrbitL10n.Projects.confirmIfNoChanges) }
        public var endsSession: String { l10n.t(OrbitL10n.Projects.confirmIfEndsSession) }
        public var authorshipTitle: String { l10n.t(OrbitL10n.Projects.confirmTaskAuthorship) }
        public var underReview: String { l10n.t(OrbitL10n.Projects.confirmReviewUnder) }
        public var reviewHeading: String { l10n.t(OrbitL10n.Projects.confirmReviewHeading) }
        public var reviewerFallback: String { l10n.t(OrbitL10n.Projects.confirmReviewer) }
        public var reviewWillAsk: String { l10n.t(OrbitL10n.Projects.confirmReviewWillAsk) }
        public var reviewWillShowHere: String { l10n.t(OrbitL10n.Projects.confirmReviewWillShow) }
        public var reviewChecked: String { l10n.t(OrbitL10n.Projects.confirmReviewChecked) }
        public var reviewNotChecked: String { l10n.t(OrbitL10n.Projects.confirmReviewNotChecked) }
        public var reviewLeftOpen: String { l10n.t(OrbitL10n.Projects.confirmReviewLeftOpen) }
        public var reviewProblem: String { l10n.t(OrbitL10n.Projects.confirmReviewProblem) }
        public var notReviewed: String { l10n.t(OrbitL10n.Projects.confirmNotReviewed) }
        public var notReviewedTail: String { l10n.t(OrbitL10n.Projects.confirmNotReviewedTail) }
        public var notReviewedReviewerEnded: String { l10n.t(OrbitL10n.Projects.confirmNotReviewedEnded) }
        public var notReviewedReviewerStopped: String { l10n.t(OrbitL10n.Projects.confirmNotReviewedStopped) }
        public var notReviewedCoordinatorPaused: String { l10n.t(OrbitL10n.Projects.confirmNotReviewedPaused) }
        public var notReviewedAutomaticOff: String { l10n.t(OrbitL10n.Projects.confirmNotReviewedAutomaticOff) }
        public var notReviewedNoCoordinator: String { l10n.t(OrbitL10n.Projects.confirmNotReviewedNoCoordinator) }
        public var notReviewedUnreachable: String { l10n.t(OrbitL10n.Projects.confirmNotReviewedUnreachable) }
        public var reviewOutdated: String { l10n.t(OrbitL10n.Projects.confirmReviewOutdated) }
        public var reviewEarlierReport: String { l10n.t(OrbitL10n.Projects.confirmReviewEarlierReport) }
        public var showOldReview: String { l10n.t(OrbitL10n.Projects.confirmReviewShowOld) }
        public var returnedToAgent: String { l10n.t(OrbitL10n.Projects.confirmReviewReturned) }
        public var returnedFooter: String { l10n.t(OrbitL10n.Projects.confirmReviewReturnedFooter) }
        public var sentBackByReviewer: String { l10n.t(OrbitL10n.Projects.confirmReviewSentBack) }
        public var reviewEvidence: String { l10n.t(OrbitL10n.Projects.taskEvidenceTitle) }
        public var answersSentWithConfirm: String { l10n.t(OrbitL10n.Projects.confirmReviewAnswersSent) }
        public var yourAnswers: String { answers(by: nil) }
        public func answers(by name: String?) -> String {
            l10n.decided(OrbitL10n.Projects.confirmReviewYourAnswers, OrbitL10n.Projects.confirmReviewMemberAnswers, by: name)
        }
        public var answerNotShown: String { answerNotShown(to: nil) }
        public func answerNotShown(to name: String?) -> String {
            l10n.decided(OrbitL10n.Projects.confirmReviewAnswerNotShown, OrbitL10n.Projects.confirmReviewAnswerNotShownToMember, by: name)
        }
        public var beforeReview: String { l10n.t(OrbitL10n.Projects.confirmReviewBefore) }
        public var reviewRequested: String { l10n.t(OrbitL10n.Projects.confirmReviewRequested) }
        public var youConfirmed: String { confirmed(by: nil) }
        public func confirmed(by name: String?) -> String {
            l10n.decided(OrbitL10n.Projects.confirmReviewYouConfirmed, OrbitL10n.Projects.confirmReviewMemberConfirmed, by: name)
        }
        public var answersSentToReviewer: String { answersSentToReviewer(by: nil) }
        public func answersSentToReviewer(by name: String?) -> String {
            l10n.decided(OrbitL10n.Projects.confirmReviewAnswersToReviewer, OrbitL10n.Projects.confirmReviewMemberAnswersToReviewer, by: name)
        }
        public var reviewerWasTold: String { l10n.t(OrbitL10n.Projects.confirmReviewerWasTold) }
        public var openTaskSession: String { l10n.t(OrbitL10n.Sessions.approvalOpenTaskSession) }
    }

    private static let en = Words(OrbitL10n(.en))

    /// The door's refusals that mean "this card is out of date", in the door's own spelling
    /// (`OWNER_CONFIRMATION_STALE_CODES`).
    public static let staleCodes: [String] = [
        "OWNER_CONFIRMATION_STALE",
        "OWNER_CONFIRMATION_NOTHING_TO_SEND_BACK",
        "OWNER_CONFIRMATION_TASK_SETTLED",
        // The two a review adds (§7 Q3): the review the card drew is not the one waiting now, or its
        // questions were not all answered. Read again, the card draws them as they are now.
        "OWNER_CONFIRMATION_REVIEW_STALE",
        "OWNER_CONFIRMATION_ANSWERS_REQUIRED",
    ]

    /// The statuses an OWNER_CONFIRMED task can still be confirmed from: the door's own two.
    public static let confirmableStatuses: [String] = ["OPEN", "IN_PROGRESS"]

    /// A refusal of a press, said as staleness when that is what the door's code means
    /// (`ownerDecisionRefusal`). `code` is read off the error body when the client kept one.
    public static func refusalTitle(code: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let code, staleCodes.contains(code) else {
            return l10n.t(OrbitL10n.Projects.evidenceDecisionRefused)
        }
        return l10n.t(OrbitL10n.Projects.confirmTaskStale)
    }

    // MARK: the standing, in words

    /// Why this card cannot be answered, in the two parts the card draws it in.
    ///
    /// For the reader looking at dead buttons, the only two questions are whether their press
    /// counted and what to do now — and both are answered by the lead line. The detail names the
    /// refusal the door would give, in its own spelling, which is what somebody reporting the
    /// problem needs and nobody else reads; so it is kept whole and one press away rather than
    /// standing between the reader and the answer.
    public struct StaleExplanation: Equatable, Sendable {
        public let lead: String
        public let detail: String
    }

    public static func staleExplanation(_ standing: OwnerConfirmationStanding,
                                        l10n: OrbitL10n = OrbitL10n(.en)) -> StaleExplanation? {
        switch standing.state {
        // A returned card is the record of what happened to it, and says so itself.
        case .waiting, .answered, .returned:
            return nil
        case .superseded:
            return StaleExplanation(
                lead: l10n.t(OrbitL10n.Projects.confirmStaleSupersededLead),
                detail: l10n.t(OrbitL10n.Projects.confirmStaleSupersededDetail))
        case .notWaiting:
            return StaleExplanation(
                lead: l10n.t(OrbitL10n.Projects.confirmStaleNotWaitingLead),
                detail: l10n.t(OrbitL10n.Projects.confirmStaleNotWaitingDetail))
        case .unread:
            return StaleExplanation(
                lead: l10n.t(OrbitL10n.Projects.confirmStaleUnreadLead),
                detail: l10n.t(OrbitL10n.Projects.confirmStaleUnreadDetail))
        }
    }

    // MARK: the answer

    /// The request one press from the CARD makes, as data, so what goes to the door can be asserted
    /// without a network — the same tactic `EvidenceDecisions.request` takes.
    ///
    /// Nil for a send-back without a reason: the door refuses one carrying no note and writes
    /// nothing at all, so there is no request worth making. The reason is trimmed, because
    /// whitespace is not one, and it rides with a send-back and with nothing else.
    public static func request(waiting: OwnerConfirmationWaiting, decision: OwnerDecision,
                               note: String? = nil,
                               review: OwnerDecisionReview? = nil) -> OwnerDecisionRequest? {
        switch decision {
        case .confirm:
            return OwnerDecisionRequest(decision: .confirm, requestId: waiting.requestId,
                                        reviewRecordId: review?.reviewRecordId,
                                        answers: review?.answers ?? [])
        case .sendBack:
            let reason = note?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            guard !reason.isEmpty else { return nil }
            return OwnerDecisionRequest(decision: .sendBack, requestId: waiting.requestId,
                                        note: reason)
        }
    }

    /// The request a press in the task's PANEL makes: it answers no run, which is what a null
    /// `requestId` says, and is refused the moment a run starts waiting — a question that has a card
    /// keeps one place to be answered.
    public static func panelRequest() -> OwnerDecisionRequest {
        OwnerDecisionRequest(decision: .confirm, requestId: nil)
    }

    // MARK: the task panel — one state, one place to answer

    /// What a task's panel offers about its own confirmation: the pointer while a run is waiting,
    /// `Confirm done` when nothing is, and nothing at all otherwise.
    public enum PanelAction: Equatable, Sendable {
        /// A run is waiting: the panel takes the reader to the card in that run's session.
        case pointer(sessionId: String)
        /// A run is waiting and its report is still with its reviewer (§5 N3): the same way to the
        /// card, saying `Under review` rather than asking for the owner's confirmation.
        case underReview(sessionId: String)
        case confirm
    }

    /// The rule both ends are under (web `TaskDetailPanel.confirmHere`): while a run of the task is
    /// waiting on the owner, the card in that session is where it is answered and the panel only
    /// points there; with no run waiting, the panel confirms it directly.
    ///
    /// `view` nil is the read not having come back. That is not "nothing is waiting" — but a task
    /// with no runs at all cannot have a run waiting on the owner, so it may confirm from the task's
    /// own row alone. The statuses are the door's own, and the criterion is checked from whichever
    /// end knows it.
    public static func panelAction(_ view: OwnerConfirmationView?, taskIsOwnerConfirmed: Bool,
                                   taskUnsettled: Bool, taskHasRuns: Bool) -> PanelAction? {
        if let waiting = view?.waiting {
            return waiting.review?.state == .underReview
                ? .underReview(sessionId: waiting.sessionId)
                : .pointer(sessionId: waiting.sessionId)
        }
        if let view {
            guard view.completionCriterion == ownerConfirmedCriterion,
                  confirmableStatuses.contains(view.status) else { return nil }
            return .confirm
        }
        guard taskIsOwnerConfirmed, taskUnsettled, !taskHasRuns else { return nil }
        return .confirm
    }

    /// The criterion this whole file is about, in the wire's own spelling.
    public static let ownerConfirmedCriterion = "OWNER_CONFIRMED"

    // MARK: what an answer leaves behind

    /// The receipt's line: which answer, by whom, and when (`ownerDecisionReceiptLine`). The time is
    /// passed in — the browser formats it with `toLocaleTimeString`, which is a locale's business
    /// and not a contract between the two ends — and a moment this client cannot read is left out
    /// rather than rendered as a dangling separator.
    public static func receiptLine(_ decided: RecordedOwnerDecision, time: String?,
                                   l10n: OrbitL10n = OrbitL10n(.en), reader: TeamAccounts.Reader? = nil) -> String {
        let confirmed = decided.decision == .confirm
        if let name = reader?.decidedBy(decided.decidedById, l10n: l10n) {
            return l10n.t(confirmed ? OrbitL10n.Projects.confirmTaskConfirmedByMember
                                    : OrbitL10n.Projects.confirmTaskSentBackByMember,
                          ["name": .text(name), "time": .text(time ?? decided.decidedAt)])
        }
        guard let time else {
            return l10n.t(confirmed ? OrbitL10n.Projects.confirmTaskConfirmedByYouUntimed
                                    : OrbitL10n.Projects.confirmTaskSentBackByYouUntimed)
        }
        return l10n.t(confirmed ? OrbitL10n.Projects.confirmTaskConfirmedByYou
                                : OrbitL10n.Projects.confirmTaskSentBackByYou, ["time": .text(time)])
    }

    /// A box's heading for the report: when the run said it, when it said anything
    /// (`whatTheRunReported`).
    public static func reportHeading(_ report: OwnerConfirmationReport?, time: String?,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let said = Words(l10n).whatTheRunReported
        guard report != nil, let time else { return said }
        return "\(said) · \(time)"
    }

    // MARK: the words as a reader sees them

    /// A field written as Markdown, as plain text that keeps its lines — the native half of the
    /// browser's `markdownToPlainLines`, which the card applies to both boxes.
    ///
    /// A task's acceptance criteria and a run's report are written as prompts: headings, bullets,
    /// fenced commands, `paths/like/this.ts:521`. The browser shows them without their marks in this
    /// card, and showing the same field as its source on a phone would be the two ends disagreeing
    /// about what the owner is deciding from — `**一个依赖字段都没有**` is not a sentence anybody
    /// wrote in a box that says WHAT SETTLES IT. The lines stay: each paragraph and list item on a
    /// line of its own, a bullet drawn as `•`, an ordered item keeping its number, at most one blank
    /// line between them. Flattened onto one line, a report written as a lead and a list is a
    /// run-on sentence that has lost the list.
    ///
    /// Deliberately not a Markdown parser, for the reason the web one gives: the failure mode is
    /// cosmetic — an exotic construct that survives is a stray character, not a broken render — so
    /// what matters is that the marks anyone actually writes are gone and the words survive in
    /// order. The rules that read a line's start or end say `(?m)`: without it `^` and `$` are the
    /// whole text's, and every line after the first kept its marks.
    public static func plainText(_ markdown: String?) -> String {
        guard var text = markdown, !text.isEmpty else { return "" }
        text = text.replacingOccurrences(of: "\\r\\n?", with: "\n", options: [.regularExpression])
        // Fence lines go. The code between them is text a reader still recognises, so it is held,
        // as inline code is, out of every rule below.
        var code = MarkdownMarks.HeldCode()
        text = code.hold(MarkdownMarks.fencedCode, in: text)
        text = code.hold(MarkdownMarks.inlineCode, in: text)
        // Thematic breaks, before the list rule below would read `- - -` as a bullet.
        text = text.replacingOccurrences(
            of: "(?m)^[ \\t]*(?:(?:\\*[ \\t]*){3,}|(?:-[ \\t]*){3,}|(?:_[ \\t]*){3,})$", with: "",
            options: [.regularExpression])
        text = text.replacingOccurrences(of: "(?m)^[ \\t]*=+[ \\t]*$", with: "",
                                         options: [.regularExpression])
        // Headings: the opening run, and the optional one that mirrors it.
        text = text.replacingOccurrences(of: "(?m)^[ \\t]{0,3}#{1,6}[ \\t]+", with: "",
                                         options: [.regularExpression])
        text = text.replacingOccurrences(of: "(?m)[ \\t]+#+[ \\t]*$", with: "",
                                         options: [.regularExpression])
        // Blockquotes, however deeply nested. Then a bullet keeps its place as `•` at its own
        // indent, so a nested item still reads as one, and an ordered item keeps its number.
        text = text.replacingOccurrences(of: "(?m)^[ \\t]*(?:>[ \\t]?)+", with: "",
                                         options: [.regularExpression])
        text = text.replacingOccurrences(of: "(?m)^([ \\t]*)[-*+][ \\t]+", with: "$1• ",
                                         options: [.regularExpression])
        // Images before links: `![alt](src)` is a link whose text is its alt, and taking the link
        // syntax first would leave the `!` behind with nothing attached to it.
        text = text.replacingOccurrences(of: "!\\[([^\\]]*)\\]\\([^)]*\\)", with: "$1",
                                         options: [.regularExpression])
        text = text.replacingOccurrences(of: "\\[([^\\]]*)\\]\\([^)]*\\)", with: "$1",
                                         options: [.regularExpression])
        text = text.replacingOccurrences(of: "\\[([^\\]]*)\\]\\[[^\\]]*\\]", with: "$1",
                                         options: [.regularExpression])
        text = text.replacingOccurrences(of: "<((?:https?|mailto):[^>\\s]+)>", with: "$1",
                                         options: [.regularExpression])
        text = MarkdownMarks.withoutEmphasis(text)
        text = code.putBack(text)
        // Trailing whitespace goes, and so does a stack of blank lines — most of them the rows a
        // fence or a thematic break used to take up.
        text = text.replacingOccurrences(of: "(?m)[ \\t]+$", with: "", options: [.regularExpression])
        text = text.replacingOccurrences(of: "\\n{3,}", with: "\n\n", options: [.regularExpression])
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// A box's body as it is shown at rest: folded at `reportClamp` when it is longer, with whether
    /// anything was folded away — so the card can offer the rest (`EvidenceDecisions.foldedClaim`).
    /// The whitespace the cut lands on is dropped, so the `…` never sits alone on the next line.
    public static func foldedBody(_ markdown: String?) -> (text: String, folded: Bool) {
        let said = plainText(markdown)
        guard said.count > reportClamp else { return (said, false) }
        var cut = String(said.prefix(reportClamp))
        while cut.last?.isWhitespace == true { cut.removeLast() }
        return (cut + "…", true)
    }

    /// What the folded criteria row counts (`criteriaItemsLabel`): `6 items`. Top-level list items
    /// when the criteria are a list, paragraphs when they are not; nil when nobody wrote any, and
    /// the box says so instead of folding. Counted on the plain lines, which keep a bullet as `•`
    /// and an ordered item's number.
    public static func criteriaItemsLabel(_ markdown: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let lines = plainText(markdown).components(separatedBy: "\n")
        var items = lines.filter {
            $0.range(of: "^(?:• |[0-9]{1,9}[.)][ \\t]|[0-9]{1,9}[、）])",
                     options: .regularExpression) != nil
        }.count
        if items == 0 {
            items = lines.indices.filter { index in
                !lines[index].trimmingCharacters(in: .whitespaces).isEmpty
                    && (index == 0 || lines[index - 1].trimmingCharacters(in: .whitespaces).isEmpty)
            }.count
        }
        return items == 0 ? nil : l10n.t(OrbitL10n.Projects.confirmTaskItems, ["count": .number(items)])
    }

    // MARK: if you confirm

    /// One row of the block (`IfConfirmedRow`): its symbol, its first line, the branch's added
    /// lines said after it in the diff's green, and a quieter second line.
    public struct IfConfirmedRow: Equatable, Sendable, Decodable {
        public enum Kind: String, Equatable, Sendable, Decodable {
            case start = "START"
            case branch = "BRANCH"
            case landing = "LANDING"
            case endsSession = "ENDS_SESSION"
        }

        public let kind: Kind
        public let lead: String
        public let added: String?
        public let detail: String?

        public init(kind: Kind, lead: String, added: String? = nil, detail: String? = nil) {
            self.kind = kind
            self.lead = lead
            self.added = added
            self.detail = detail
        }
    }

    /// The block's rows, in its order (`ifConfirmedRows`): the tasks it starts (one row per tier,
    /// their titles under it), the branch while it is not known to be on main, how the work lands,
    /// and the run it ends. An item the read left out draws no row; no rows, no block. Main is the
    /// project's main branch by name, which the read carries (`mainBranch`).
    ///
    /// The branch row says confirming does not merge it only where the landing is read and is not
    /// Automatic's — there the DONE does lead to main, as the landing row says. An AGENT_PUSH
    /// project's DONE merges nothing either: its agent pushes, which is what its landing row says.
    ///
    /// A branch with no changes where nothing lands has nothing to merge, so its row says that
    /// instead (§10.5 O-L8). `files` alone cannot say it: a line that still lands other work sends 0
    /// for this branch too.
    public static func ifConfirmedRows(_ ifConfirmed: OwnerConfirmationIfConfirmed?,
                                       l10n: OrbitL10n = OrbitL10n(.en)) -> [IfConfirmedRow] {
        let words = Words(l10n)
        guard let ifConfirmed else { return [] }
        var rows: [IfConfirmedRow] = []
        let afterLanding = ifConfirmed.startsAfterLanding == true
        for starts in [OwnerConfirmationStart.now, .whenSlotFrees, .manual] {
            let tier = (ifConfirmed.startsTasks ?? []).filter { $0.starts == starts }
            guard !tier.isEmpty else { continue }
            rows.append(IfConfirmedRow(
                kind: .start,
                lead: startsLine(starts, tier.count, afterLanding: afterLanding, l10n: l10n),
                detail: tier.map(\.title).joined(separator: " · ")))
        }
        let landing = ifConfirmed.landing
        let main = RunSettings.mainBranchName(ifConfirmed.mainBranch)
        if let branch = ifConfirmed.branch, branch.onMain != .yes {
            if landing == .landsNothing && branch.files == 0 {
                rows.append(IfConfirmedRow(kind: .branch, lead: words.noChanges, detail: branch.name))
            } else {
                let unmerged = branch.onMain == .no
                let staysOff = landing == .landsNothing || landing == .lineThenOwner || landing == .agentPushed
                rows.append(IfConfirmedRow(
                    kind: .branch,
                    lead: unmerged ? notOn(main, l10n: l10n) : noRecordOn(main, l10n: l10n),
                    added: unmerged && branch.linesAdded > 0
                        ? "+\(OrbitLinkCopy.number(branch.linesAdded))" : nil,
                    detail: staysOff
                        ? l10n.t(OrbitL10n.Projects.confirmIfBranchNotMerged, ["branch": .text(branch.name)])
                        : branch.name))
            }
        }
        if landing == .lineThenOwner {
            rows.append(IfConfirmedRow(kind: .landing, lead: lineThenOwner(main, l10n: l10n)))
        } else if landing == .autoMain {
            rows.append(IfConfirmedRow(kind: .landing, lead: autoMain(main, l10n: l10n)))
        } else if landing == .agentPushed {
            rows.append(IfConfirmedRow(kind: .landing, lead: agentPushed(main, l10n: l10n)))
        }
        if let ends = ifConfirmed.endsSession {
            let jobs = ends.runningBgJobs
            rows.append(IfConfirmedRow(
                kind: .endsSession,
                lead: jobs > 0
                    ? "\(words.endsSession) · \(l10n.t(OrbitL10n.Projects.confirmIfJobsStop, ["count": .number(jobs)]))"
                    : words.endsSession))
        }
        return rows
    }

    /// The line for the tasks of one tier — and when the project holds them until the work lands,
    /// that they start then and not at the press.
    private static func startsLine(_ starts: OwnerConfirmationStart, _ count: Int,
                                   afterLanding: Bool, l10n: OrbitL10n) -> String {
        let key: String
        switch starts {
        case .now:
            key = afterLanding ? OrbitL10n.Projects.confirmIfStartsNowLanded : OrbitL10n.Projects.confirmIfStartsNow
        case .whenSlotFrees:
            key = afterLanding ? OrbitL10n.Projects.confirmIfStartsSlotLanded : OrbitL10n.Projects.confirmIfStartsSlot
        case .manual:
            key = afterLanding ? OrbitL10n.Projects.confirmIfReadyLanded : OrbitL10n.Projects.confirmIfReady
        }
        return l10n.t(key, ["count": .number(count)])
    }

    /// The moment, in the words both receipts use: the reader's own short clock ("4:00 PM", or "16:00"
    /// where that is the convention), with "9/10" before it when it was another day — the same clock
    /// the transcript's own times use (`EvidenceDecisions.receiptTime`, web `decisionReceiptTime`).
    public static func receiptTime(_ iso: String, now: Date = Date(),
                                   calendar: Calendar = .current,
                                   timeZone: TimeZone = .current,
                                   locale: Locale = .current) -> String? {
        guard let at = RelativeTime.parse(iso) else { return nil }
        var cal = calendar
        cal.timeZone = timeZone
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.timeZone = timeZone
        formatter.dateStyle = .none
        formatter.timeStyle = .short
        let clock = formatter.string(from: at)
        guard !cal.isDate(at, inSameDayAs: now) else { return clock }
        let day = cal.dateComponents([.month, .day], from: at)
        guard let month = day.month, let dayOfMonth = day.day else { return clock }
        return "\(month)/\(dayOfMonth) \(clock)"
    }
}

import Foundation

/* ─────────────────────────────────────────────────────────────────────────────────────────────
   "CROSS-PROJECT CROSSINGS" — THIS CLIENT'S HALF OF WEB'S `ProjectCrossingsCard.tsx`
   ─────────────────────────────────────────────────────────────────────────────────────────────

   WHAT IS ASKED
   -------------
   Work an agent wants to take over a project's line: a task filed under another project
   (`FILE_TASK`), a dependency on another project's task (`DEPEND_ON_TASK`), or a task that already
   exists moved into another project (`MOVE_TASK`). Each one waits on the account owner — no
   coordinator signs a crossing for another goal — and `GET /projects/:id/handoffs` lists every one
   this project is an end of, in either direction.

   ANSWERING TAKES TWO PRESSES
   ---------------------------
   The first only asks. The second names the subject and both ends, says what follows from the
   answer, and sends the crossing key back with it: the server refuses an answer that names another
   crossing than the row at that id (`APPROVAL_TARGET_MISMATCH`), so a list that changed between the
   read and the press cannot turn one considered answer into an answer about somebody else's work.

   CONFIRMING A MOVE IS THE MOVE
   -----------------------------
   A yes to a `MOVE_TASK` moves the task, as the owner's act, and spends the request (`APPLIED`) in
   the same write; nobody sends anything again (account owner, 2026-10-06). So a move says so in
   its own words, never in a filing's.

   The words are the browser's, sentence for sentence: `ProjectCrossingsCard.tsx` and
   `lib/attribution.ts`. `ProjectCrossingsCardCopyParityTests` reads them back.
   ───────────────────────────────────────────────────────────────────────────────────────────── */

// MARK: - the wire

/// One row of `GET /projects/:id/handoffs` — a declared crossing, from either end. Web's
/// `ProjectCrossingRow`.
public struct ProjectCrossing: Decodable, Equatable, Sendable, Identifiable {
    /// One end of the crossing by name, as the list joins it.
    public struct ProjectEnd: Decodable, Equatable, Sendable {
        public let title: String
        /// `OPEN`, `DONE` or `CANCELLED`.
        public let status: String?
        /// The end's live (not trashed) coordinator conversation, which draws the crossing's
        /// decision card; nil when it has none, or from a server that does not send it.
        public let coordinatorSessionId: String?

        public init(title: String, status: String? = nil, coordinatorSessionId: String? = nil) {
            self.title = title
            self.status = status
            self.coordinatorSessionId = coordinatorSessionId
        }
    }

    /// The task a `MOVE_TASK` moves, or a `DEPEND_ON_TASK` waits on, as it reads now.
    public struct SubjectTask: Decodable, Equatable, Sendable {
        public let id: String
        public let publicId: String?
        public let title: String

        public init(id: String, publicId: String? = nil, title: String) {
            self.id = id
            self.publicId = publicId
            self.title = title
        }
    }

    /// The session that asked for this crossing, by name. Nil from an older server that joined
    /// none, and for a session since deleted — the row then names no asker.
    public struct AskSession: Decodable, Equatable, Sendable {
        public let id: String
        public let title: String?

        public init(id: String, title: String? = nil) {
            self.id = id
            self.title = title
        }
    }

    /// A criterion a move names: the target's it would count towards — whose `text` is nil once
    /// that criterion has been deleted — or the source's it serves now.
    ///
    /// `ordinal` is the criterion's 1-based position in its project's list, and is what a person
    /// calls it (`Criterion 4`). `key` is an opaque id and is never drawn. A server older than the
    /// number sends none, and then `text` is what the card falls back to.
    public struct Criterion: Decodable, Equatable, Sendable {
        public let key: String
        public let text: String?
        public let ordinal: Int?

        public init(key: String, text: String?, ordinal: Int? = nil) {
            self.key = key
            self.text = text
            self.ordinal = ordinal
        }
    }

    public let id: String
    /// The Base62 twin the server adds beside `id`. Absent from an older server.
    public let publicId: String?
    public let fromProjectId: String
    public let fromProjectPublicId: String?
    /// Nil for a `MOVE_TASK` that takes its task out of its project, filed under no project.
    public let toProjectId: String?
    public let toProjectPublicId: String?
    /// The two ends by name. Absent from a server that joined neither.
    public let fromProject: ProjectEnd?
    public let toProject: ProjectEnd?
    /// `FILE_TASK`, `DEPEND_ON_TASK` or `MOVE_TASK`, as the server spells it.
    public let kind: String
    public let subjectTaskId: String?
    public let subjectTaskPublicId: String?
    /// Nil for a filing and for a subject since deleted; absent from a server older than the move.
    public let subjectTask: SubjectTask?
    /// `MOVE_TASK`: the target project's criterion the request names. Nil when it names none.
    public let requestedCriterion: Criterion?
    /// `MOVE_TASK`: the source project's criterion the task declares today, which the move takes
    /// back. Nil when it declares none of the source project's.
    public let withdrawnCriterion: Criterion?
    /// Who asked for this crossing, by name, when the server joined the asking session. Nil from
    /// an older server, and for a session since deleted. The crossing card groups a move batch by
    /// asker with it, and the row words never need more.
    public let requestedBySession: AskSession?
    /// The digest of the two ends and the subject — the crossing itself, not the row recording it.
    /// An answer echoes it back (`acknowledgedCrossingKey`).
    public let crossingKey: String
    /// `PENDING`, `APPROVED`, `DENIED` or `APPLIED`.
    public let state: String
    /// What the crossing is about: the plan's title, or the task's as it was when it was asked.
    public var title: String
    public var reason: String?
    public let requestedAt: String
    public let decidedAt: String?
    /// Who answered. Nil while it waits.
    public let decidedByUserId: String?
    public let expiresAt: String?
    /// `title` and `reason` in the owner's language (Settings › Translation); nil until translated.
    public let translation: OwnerCardTranslation?

    public init(id: String, publicId: String? = nil, fromProjectId: String,
                fromProjectPublicId: String? = nil, toProjectId: String?, toProjectPublicId: String? = nil,
                fromProject: ProjectEnd? = nil, toProject: ProjectEnd? = nil, kind: String,
                subjectTaskId: String? = nil, subjectTaskPublicId: String? = nil,
                subjectTask: SubjectTask? = nil, requestedBySession: AskSession? = nil,
                requestedCriterion: Criterion? = nil,
                withdrawnCriterion: Criterion? = nil, crossingKey: String, state: String, title: String,
                reason: String? = nil, requestedAt: String, decidedAt: String? = nil,
                expiresAt: String? = nil, translation: OwnerCardTranslation? = nil,
                decidedByUserId: String? = nil) {
        self.id = id
        self.publicId = publicId
        self.fromProjectId = fromProjectId
        self.fromProjectPublicId = fromProjectPublicId
        self.toProjectId = toProjectId
        self.toProjectPublicId = toProjectPublicId
        self.fromProject = fromProject
        self.toProject = toProject
        self.kind = kind
        self.subjectTaskId = subjectTaskId
        self.subjectTaskPublicId = subjectTaskPublicId
        self.subjectTask = subjectTask
        self.requestedBySession = requestedBySession
        self.requestedCriterion = requestedCriterion
        self.withdrawnCriterion = withdrawnCriterion
        self.crossingKey = crossingKey
        self.state = state
        self.title = title
        self.reason = reason
        self.requestedAt = requestedAt
        self.decidedAt = decidedAt
        self.decidedByUserId = decidedByUserId
        self.expiresAt = expiresAt
        self.translation = translation
    }

    enum CodingKeys: String, CodingKey {
        case id, publicId, fromProjectId, fromProjectPublicId, toProjectId, toProjectPublicId
        case fromProject, toProject, kind, subjectTaskId, subjectTaskPublicId, subjectTask
        case requestedBySession
        case requestedCriterion, withdrawnCriterion, crossingKey, state, title, reason
        case requestedAt, decidedAt, decidedByUserId, expiresAt, translation
    }

    /// What a row cannot be answered without is required: which row, its source, what it is and
    /// where it stands, and the key an answer echoes. The target may be none: a move that takes its
    /// task out of its project. Everything the card only reads is decoded one
    /// field at a time, so an older server's row — no joined titles, no subject read, no criteria —
    /// is a row with less on it, never a list that fails to decode.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        publicId = try? c.decodeIfPresent(String.self, forKey: .publicId)
        fromProjectId = try c.decode(String.self, forKey: .fromProjectId)
        fromProjectPublicId = try? c.decodeIfPresent(String.self, forKey: .fromProjectPublicId)
        toProjectId = try c.decodeIfPresent(String.self, forKey: .toProjectId)
        toProjectPublicId = try? c.decodeIfPresent(String.self, forKey: .toProjectPublicId)
        fromProject = try? c.decodeIfPresent(ProjectEnd.self, forKey: .fromProject)
        toProject = try? c.decodeIfPresent(ProjectEnd.self, forKey: .toProject)
        kind = try c.decode(String.self, forKey: .kind)
        subjectTaskId = try? c.decodeIfPresent(String.self, forKey: .subjectTaskId)
        subjectTaskPublicId = try? c.decodeIfPresent(String.self, forKey: .subjectTaskPublicId)
        subjectTask = try? c.decodeIfPresent(SubjectTask.self, forKey: .subjectTask)
        requestedBySession = try? c.decodeIfPresent(AskSession.self, forKey: .requestedBySession)
        requestedCriterion = try? c.decodeIfPresent(Criterion.self, forKey: .requestedCriterion)
        withdrawnCriterion = try? c.decodeIfPresent(Criterion.self, forKey: .withdrawnCriterion)
        crossingKey = try c.decode(String.self, forKey: .crossingKey)
        state = try c.decode(String.self, forKey: .state)
        title = (try? c.decodeIfPresent(String.self, forKey: .title)) ?? ""
        reason = try? c.decodeIfPresent(String.self, forKey: .reason)
        translation = (try? c.decodeIfPresent(OwnerCardTranslation.self, forKey: .translation)) ?? nil
        requestedAt = (try? c.decodeIfPresent(String.self, forKey: .requestedAt)) ?? ""
        decidedAt = try? c.decodeIfPresent(String.self, forKey: .decidedAt)
        decidedByUserId = try? c.decodeIfPresent(String.self, forKey: .decidedByUserId)
        expiresAt = try? c.decodeIfPresent(String.self, forKey: .expiresAt)
    }

    /// A request to move a task that already exists — the kind whose yes IS the move.
    public var isMove: Bool { kind == ProjectCrossings.moveKind }

    /// A move that takes its task out of its project, to be filed under no project.
    public var isToNoProject: Bool { toProjectId == nil }
}

/// The two answers a person gives a crossing.
public enum ProjectCrossingDecision: String, Codable, Equatable, Sendable {
    case approve = "APPROVE"
    case deny = "DENY"
}

/// `POST /projects/:id/handoffs/:handoffId/decision`: the answer, and the crossing it is about.
public struct ProjectCrossingDecisionRequest: Encodable, Equatable, Sendable {
    public let decision: ProjectCrossingDecision
    /// The `crossingKey` of the row this answer was given on — what makes the second press a fence.
    public let acknowledgedCrossingKey: String

    public init(decision: ProjectCrossingDecision, acknowledgedCrossingKey: String) {
        self.decision = decision
        self.acknowledgedCrossingKey = acknowledgedCrossingKey
    }
}

// MARK: - the words and the logic

public enum ProjectCrossings {

    public static let moveKind = "MOVE_TASK"

    /// The card's words in one UI language, read from the shared catalog (`projects.crossing…`);
    /// the static members below are the English ones.
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }
        private func w(_ key: String) -> String { l10n.t(key) }

        public var title: String { w(OrbitL10n.Projects.crossingsTitle) }
        public var unreadable: String { w(OrbitL10n.Projects.crossingsNotLoaded) }
        /// A project end the server sent no title for.
        public var unnamedProject: String { w(OrbitL10n.Projects.crossingUnnamedProject) }
        /// The target end of a move that takes its task out of its project.
        public var noProject: String { w(OrbitL10n.Projects.crossingNoProject) }
        public var approveAsk: String { w(OrbitL10n.Projects.crossingApproveEllipsis) }
        public var refuseAsk: String { w(OrbitL10n.Projects.crossingRefuseEllipsis) }
        public var cancel: String { w(OrbitL10n.Common.cancel) }
        /// The head over the second press's crossing key.
        public var crossingKeyLabel: String {
            w(OrbitL10n.Projects.crossingKeyLabel).trimmingCharacters(in: .whitespaces)
        }
        /// The head of a refused answer, over the server's code and reason.
        public var notRecorded: String { w(OrbitL10n.Projects.crossingNotRecorded) }
        public var moveSubjectLabel: String { w(OrbitL10n.Projects.crossingSubject) }
        public var moveRequestedCriterionLabel: String { w(OrbitL10n.Projects.crossingRequestedCriterion) }
        public var moveWithdrawnCriterionLabel: String { w(OrbitL10n.Projects.crossingWithdrawnCriterion) }
        public var moveWithdrawnCriterionNote: String { w(OrbitL10n.Projects.crossingWithdrawnNote) }
        public var moveCriterionGone: String { w(OrbitL10n.Projects.crossingCriterionGone) }
        public var moveApproveConsequence: String { w(OrbitL10n.Projects.crossingMoveApprove) }
        public var moveOutApproveConsequence: String { w(OrbitL10n.Projects.crossingOutApprove) }
        public var moveDenyConsequence: String { w(OrbitL10n.Projects.crossingMoveDeny) }
        public var fileApproveConsequence: String { w(OrbitL10n.Projects.crossingFileApprove) }
        public var fileDenyConsequence: String { w(OrbitL10n.Projects.crossingFileDeny) }

        /// How many crossings are still questions — the card's count.
        public func waiting(_ count: Int) -> String {
            l10n.t(OrbitL10n.Projects.crossingWaiting, ["count": .number(count)])
        }

        public func reasonGiven(_ reason: String) -> String {
            l10n.t(OrbitL10n.Projects.crossingReasonGiven, ["reason": .text(reason)])
        }
    }

    private static let en = Words(OrbitL10n(.en))

    // MARK: the card

    public static var title: String { en.title }
    public static var unreadable: String { en.unreadable }
    public static var unnamedProject: String { en.unnamedProject }
    public static var noProject: String { en.noProject }
    public static let arrow = " → "
    public static var approveAsk: String { en.approveAsk }
    public static var refuseAsk: String { en.refuseAsk }
    public static var cancel: String { en.cancel }
    public static var crossingKeyLabel: String { en.crossingKeyLabel }
    public static var notRecorded: String { en.notRecorded }

    public static func waiting(_ count: Int) -> String { en.waiting(count) }
    public static func reasonGiven(_ reason: String) -> String { en.reasonGiven(reason) }

    /// The part of the crossing key the second press shows.
    public static func shortKey(_ key: String) -> String {
        String(key.prefix(12))
    }

    // MARK: a move

    public static var moveSubjectLabel: String { en.moveSubjectLabel }
    public static var moveRequestedCriterionLabel: String { en.moveRequestedCriterionLabel }
    public static var moveWithdrawnCriterionLabel: String { en.moveWithdrawnCriterionLabel }
    public static var moveWithdrawnCriterionNote: String { en.moveWithdrawnCriterionNote }
    public static var moveCriterionGone: String { en.moveCriterionGone }
    public static var moveApproveConsequence: String { en.moveApproveConsequence }
    /// `moveApproveConsequence` for a move to no project, which no target project receives.
    public static var moveOutApproveConsequence: String { en.moveOutApproveConsequence }
    public static var moveDenyConsequence: String { en.moveDenyConsequence }

    /// What each state means for a move, where `TaskDetailCopy.crossingStateMeaning` speaks for a
    /// filing: the task is already filed, so "not filed anywhere until you answer" would be false of
    /// it. The task page's attribution card holds the same four sentences for the same reason.
    public static var moveStateMeaning: [String: String] {
        TaskDetailCopy.moveTaskStateMeaning
    }

    // MARK: a filing, and a dependency

    public static var fileApproveConsequence: String { en.fileApproveConsequence }
    public static var fileDenyConsequence: String { en.fileDenyConsequence }

    // MARK: the state

    /// What a state is called — `lib/attribution.ts`'s `CROSSING_STATE_LABEL`, which the task page's
    /// attribution card already holds. A state nobody wrote a label for reads as its own code.
    public static func label(_ state: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        TaskDetailCopy.Words(l10n).crossingStateLabel[state] ?? state
    }

    /// What follows from the row's state, in the words for its kind.
    public static func meaning(_ row: ProjectCrossing, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let words = TaskDetailCopy.Words(l10n)
        return (row.isMove ? words.moveTaskStateMeaning : words.crossingStateMeaning)[row.state] ?? row.state
    }

    /// A crossing that is still a question is the only one that can be answered.
    public static func isAnswerable(_ state: String) -> Bool {
        state == "PENDING"
    }

    /// The crossings that are still questions, oldest first, then everything else newest first —
    /// web's `orderCrossings`: the question that has waited longest holds up the most, and history
    /// reads newest first.
    public static func ordered(_ rows: [ProjectCrossing]) -> [ProjectCrossing] {
        let pending = rows.filter { isAnswerable($0.state) }.sorted { $0.requestedAt < $1.requestedAt }
        let answered = rows.filter { !isAnswerable($0.state) }.sorted { $0.requestedAt > $1.requestedAt }
        return pending + answered
    }

    /// A crossing a coordinator conversation answers as a decision card is not listed on either
    /// end's project page; only what no conversation can answer is. A move into a project is
    /// answered in the target's conversation; a move out to no project is answered in the SOURCE's.
    /// A row from a server that does not say is listed — better a duplicate than a request nowhere
    /// to answer.
    public static func isShownOnProjectPage(_ row: ProjectCrossing) -> Bool {
        if row.toProjectId == nil { return row.fromProject?.coordinatorSessionId == nil }
        return row.toProject?.coordinatorSessionId == nil
    }

    /// The rows the project page lists.
    public static func shownOnProjectPage(_ rows: [ProjectCrossing]) -> [ProjectCrossing] {
        rows.filter(isShownOnProjectPage)
    }

    /// How many of these a person can still answer.
    public static func waitingCount(_ rows: [ProjectCrossing]) -> Int {
        rows.filter { isAnswerable($0.state) }.count
    }

    // MARK: ids and names

    /// The id a person can read and paste: Base62 when the server sent it, the raw id otherwise.
    public static func fromID(_ row: ProjectCrossing) -> String {
        row.fromProjectPublicId ?? row.fromProjectId
    }

    public static func toID(_ row: ProjectCrossing, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        row.toProjectPublicId ?? row.toProjectId ?? Words(l10n).noProject
    }

    /// The task a move moves, by id.
    public static func subjectID(_ row: ProjectCrossing) -> String? {
        row.subjectTaskPublicId ?? row.subjectTaskId
    }

    /// A move's task as it reads now; the row's own title is the one it had when the move was asked.
    public static func subjectTitle(_ row: ProjectCrossing) -> String {
        row.subjectTask?.title ?? row.title
    }

    /// The id the decision door is addressed by.
    public static func doorID(_ row: ProjectCrossing) -> String {
        row.publicId ?? row.id
    }

    // MARK: the second press

    /// What the second press is agreeing to: the answer, the subject, both ends — by title, by id
    /// when the server sent none — and what follows from it.
    public struct Prompt: Equatable, Sendable {
        public let decision: ProjectCrossingDecision
        public let from: String
        public let to: String
        public let subject: String
        public let consequence: String

        /// The answer as a word, in English: "Approve" or "Refuse".
        public var verb: String { decision == .approve ? "Approve" : "Refuse" }

        public init(decision: ProjectCrossingDecision, from: String, to: String, subject: String, consequence: String) {
            self.decision = decision
            self.from = from
            self.to = to
            self.subject = subject
            self.consequence = consequence
        }

        public init(verb: String, from: String, to: String, subject: String, consequence: String) {
            self.init(decision: verb == "Refuse" ? .deny : .approve, from: from, to: to, subject: subject,
                      consequence: consequence)
        }
    }

    public static func prompt(_ row: ProjectCrossing, _ decision: ProjectCrossingDecision,
                              l10n: OrbitL10n = OrbitL10n(.en)) -> Prompt {
        let words = Words(l10n)
        let from = row.fromProject?.title ?? fromID(row)
        let to = row.isToNoProject ? words.noProject : row.toProject?.title ?? toID(row, l10n: l10n)
        if row.isMove {
            return Prompt(decision: decision, from: from, to: to, subject: subjectTitle(row),
                          consequence: decision == .deny ? words.moveDenyConsequence
                              : row.isToNoProject ? words.moveOutApproveConsequence : words.moveApproveConsequence)
        }
        return Prompt(decision: decision, from: from, to: to, subject: row.title,
                      consequence: decision == .approve ? words.fileApproveConsequence : words.fileDenyConsequence)
    }

    /// The second press's question, naming the subject and both ends.
    public static func question(_ prompt: Prompt, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(prompt.decision == .approve ? OrbitL10n.Projects.crossingAskApprove : OrbitL10n.Projects.crossingAskRefuse,
               ["subject": .text(prompt.subject), "from": .text(prompt.from), "to": .text(prompt.to)])
    }

    /// The press that sends the answer.
    public static func confirmLabel(_ prompt: Prompt, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(prompt.decision == .approve ? OrbitL10n.Projects.crossingYesApprove : OrbitL10n.Projects.crossingYesRefuse)
    }

    /// The body of the press: the answer, and the key of the crossing it was given on.
    public static func request(_ row: ProjectCrossing,
                               _ decision: ProjectCrossingDecision) -> ProjectCrossingDecisionRequest {
        ProjectCrossingDecisionRequest(decision: decision, acknowledgedCrossingKey: row.crossingKey)
    }

    // MARK: a refused answer

    /// Why the door did not take an answer: its own code when it sent one, and its sentence. A move
    /// refused because its task is being landed right then says so, and that the request still
    /// waits.
    public struct Refusal: Equatable, Sendable {
        public let code: String?
        public let message: String

        public init(code: String?, message: String) {
            self.code = code
            self.message = message
        }
    }

    public static func refusal(_ error: Error) -> Refusal {
        Refusal(code: APIClient.refusalCode(error), message: APIClient.failureReason(error))
    }
}

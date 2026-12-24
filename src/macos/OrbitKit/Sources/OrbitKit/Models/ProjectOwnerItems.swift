import Foundation

/// The owner cards a project draws in its coordinator's conversation: the merge waiting to be
/// confirmed (`GET /projects/:id/promotions/current`, contract §3.6), the question the coordinator
/// put to its owner, and the exceptions that became the owner's without anybody asking
/// (`GET /projects/:id/open-items`, §4.8 / §5.2 / §7.5).
///
/// Mirrors `@orbit/shared`'s `project-progress.ts`, the one declaration both clients read (§7.0),
/// and decodes only the fields these cards draw — every unknown key is ignored, so a server that
/// adds one does not stop a card from rendering.

/// What opened an exception item (§4.2). A kind this build does not know decodes as ``unknown``
/// rather than failing the read that carried it.
public enum ProjectOpenItemKind: String, Codable, Sendable {
    case integrationConflict = "INTEGRATION_CONFLICT"
    case integrationCheckFailed = "INTEGRATION_CHECK_FAILED"
    case integrationError = "INTEGRATION_ERROR"
    case taskFailed = "TASK_FAILED"
    /// The task's check could not run at all (the check-only recovery's kind): the command or the
    /// machine gave out before anything was compared.
    case checkUnavailable = "CHECK_UNAVAILABLE"
    case promotionApproval = "PROMOTION_APPROVAL"
    case coordinatorQuestion = "COORDINATOR_QUESTION"
    case fusePaused = "FUSE_PAUSED"
    /// A finished delivery whose landing needs a bounded decision (§4.8).
    case deliveryReview = "DELIVERY_REVIEW"
    /// §4.6 X-E5: a landing attempt whose runner stopped reporting, escalated at birth.
    case landingLeaseExpired = "LANDING_LEASE_EXPIRED"
    /// §10.7: a finished task's work not seen on its line — the coordinator's first, the owner's
    /// once it escalates or is handed over.
    case landingUnobserved = "LANDING_UNOBSERVED"
    /// §10.7: work that reached main without the owner's confirmation — the owner's from birth.
    case landedWithoutConfirmation = "LANDED_WITHOUT_CONFIRMATION"
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = ProjectOpenItemKind(rawValue: raw) ?? .unknown
    }
}

/// What a coordinator asked its owner to decide (§5.2 R7).
public struct CoordinatorQuestion: Codable, Equatable, Sendable {
    public struct Option: Codable, Equatable, Sendable {
        public var label: String
        /// Why this one, in the asker's words. Absent when it asked with labels alone.
        public var description: String?
        public init(label: String, description: String? = nil) {
            self.label = label
            self.description = description
        }
    }

    public var question: String
    /// Empty when the coordinator asked for prose rather than a choice.
    public var options: [Option]
    /// Index into ``options``; nil when it recommended nothing.
    public let recommendedOption: Int?
    public let blocksTaskIds: [String]
    /// What happens if nobody answers, in the asker's own words.
    public var ifUnanswered: String?

    public init(question: String, options: [Option] = [], recommendedOption: Int? = nil,
                blocksTaskIds: [String] = [], ifUnanswered: String? = nil) {
        self.question = question
        self.options = options
        self.recommendedOption = recommendedOption
        self.blocksTaskIds = blocksTaskIds
        self.ifUnanswered = ifUnanswered
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        question = try c.decode(String.self, forKey: .question)
        options = try c.decodeIfPresent([Option].self, forKey: .options) ?? []
        recommendedOption = try c.decodeIfPresent(Int.self, forKey: .recommendedOption)
        blocksTaskIds = try c.decodeIfPresent([String].self, forKey: .blocksTaskIds) ?? []
        ifUnanswered = try c.decodeIfPresent(String.self, forKey: .ifUnanswered)
    }
}

/// Who the item is expected to act (§4.3).
public enum ProjectOpenItemAssignee: String, Codable, Sendable {
    case coordinator = "COORDINATOR"
    case owner = "OWNER"
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = ProjectOpenItemAssignee(rawValue: raw) ?? .unknown
    }
}

/// WHY it has that assignee — the difference between the ordinary route and every way an item ends
/// up with a person (§7.1 V1). `default` is the ordinary one, and an item carrying it was the
/// person's from the start rather than having become theirs.
public enum ProjectOpenItemAssigneeReason: String, Codable, Sendable {
    case defaultReason = "DEFAULT"
    case noCoordinator = "NO_COORDINATOR"
    case coordinatorEnded = "COORDINATOR_ENDED"
    case chainLimit = "CHAIN_LIMIT"
    case escalated = "ESCALATED"
    case handedOver = "HANDED_OVER"
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = ProjectOpenItemAssigneeReason(rawValue: raw) ?? .unknown
    }

    /// The five ways an item BECAME somebody's (`OPEN_ITEM_ESCALATION_REASONS` on the server), which
    /// is exactly the set `ownerItemKind` folds into `ESCALATED` — so an item the needs-you banner
    /// named as an escalation is one this card has a heading for.
    public var isEscalation: Bool {
        switch self {
        case .noCoordinator, .coordinatorEnded, .chainLimit, .escalated, .handedOver: return true
        case .defaultReason, .unknown: return false
        }
    }
}

/// One press an item offers. The server lists only doors that exist today, and the client draws
/// only the ones it knows — an action it cannot name is not a button (`ExceptionCards`).
public enum ProjectOpenItemAction: String, Codable, Sendable {
    case review = "REVIEW"
    case openCoordinator = "OPEN_COORDINATOR"
    case openTaskSession = "OPEN_TASK_SESSION"
    case retry = "RETRY"
    case cancelTask = "CANCEL_TASK"
    case askCoordinatorAgain = "ASK_COORDINATOR_AGAIN"
    case resume = "RESUME"
    case answer = "ANSWER"
    /// The way into the landing session this item is about (§2.9 LS6) — a reading door.
    case openLanding = "OPEN_LANDING"
    /// End the timed-out landing attempt the item is about (§4.6 X-E5, J12).
    case abandon = "ABANDON"
    /// Accept work that reached main without the owner's confirmation (§10.8): the item's own door.
    case accept = "ACCEPT"
    /// Look at the project's line again, with a reason (§10.8): the project's observation door.
    case observe = "OBSERVE"
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = ProjectOpenItemAction(rawValue: raw) ?? .unknown
    }
}

/// One task filed as a concrete fix for an open item (§4.7, `fixes_open_item_id`), as the owner's
/// read serves it under `handledBy`: the task and where its run stands.
public struct OpenItemFixTask: Codable, Equatable, Sendable {
    public let taskId: String
    public let title: String
    public let state: String

    public init(taskId: String, title: String, state: String) {
        self.taskId = taskId
        self.title = title
        self.state = state
    }
}

/// The rerun of an item's failure while it is still in flight (§4.7 H1) — or, for a
/// `LANDING_UNOBSERVED`, the observation Observe again queued or joined (§10.8): the item is being
/// handled, not closed. `@orbit/shared`'s `OpenItemHandling`, minus the two addresses of who asked.
public struct OpenItemHandling: Codable, Equatable, Sendable {
    /// Why it was asked for, in the asker's words.
    public let reason: String
    public let startedAt: String
    /// `LAND_TASK`, `CHECK_PROMOTION` or `OBSERVE_LANDING`.
    public let jobKind: String
    public let generation: Int?
    /// `QUEUED` or `RUNNING`.
    public let state: String

    public init(reason: String, startedAt: String, jobKind: String, generation: Int? = nil,
                state: String) {
        self.reason = reason
        self.startedAt = startedAt
        self.jobKind = jobKind
        self.generation = generation
        self.state = state
    }
}

/// How the coordinator's handling of an item ended (§4.7 H2–H4): `HANDLED`, or `RETRIED` when its
/// rerun failed again and a new item took this one's place.
public struct OpenItemOutcome: Codable, Equatable, Sendable {
    public let resolution: String
    public let resolvedAt: String?
    /// The reason the coordinator gave.
    public let note: String?
    /// Nil when the coordinator closed the item by hand.
    public let jobId: String?
    public let supersededByItemId: String?

    public init(resolution: String, resolvedAt: String? = nil, note: String? = nil,
                jobId: String? = nil, supersededByItemId: String? = nil) {
        self.resolution = resolution
        self.resolvedAt = resolvedAt
        self.note = note
        self.jobId = jobId
        self.supersededByItemId = supersededByItemId
    }

    public var superseded: Bool { resolution == "RETRIED" }
}

/// One exception item as `GET /projects/:id/open-items` serves it (§4.8).
public struct OpenItemBaseline: Codable, Equatable, Sendable {
    public let upstreamSha: String
    public let targetSha: String
    public let mergeTreeSha: String
    public let check: LandingCheckResult
}

/// What binds a `COORDINATOR_QUESTION` to one landing candidate (`ProjectOpenItemRow.landingApproval`): the
/// candidate, the tree and policy revision captured when it was asked, and the option index that merges it.
public struct OpenItemLandingApproval: Codable, Equatable, Sendable {
    public let candidateId: String
    public let candidateTreeSha: String?
    public let policyRevision: Int?
    public let approveOption: Int?

    public init(candidateId: String, candidateTreeSha: String? = nil, policyRevision: Int? = nil,
                approveOption: Int? = nil) {
        self.candidateId = candidateId
        self.candidateTreeSha = candidateTreeSha
        self.policyRevision = policyRevision
        self.approveOption = approveOption
    }
}

public struct ProjectOpenItemRow: Codable, Equatable, Sendable, Identifiable {
    /// Where this item is on its way to the coordinator (§4.4), which is the address `Open
    /// coordinator` reaches. Read for the same reason as every other field here: a press is drawn
    /// only where this row carries what it would need.
    public struct Delivery: Codable, Equatable, Sendable {
        public let state: String
        public let sessionId: String?
        public let at: String?

        public init(state: String, sessionId: String? = nil, at: String? = nil) {
            self.state = state
            self.sessionId = sessionId
            self.at = at
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            state = try c.decodeIfPresent(String.self, forKey: .state) ?? ""
            sessionId = try c.decodeIfPresent(String.self, forKey: .sessionId)
            at = try c.decodeIfPresent(String.self, forKey: .at)
        }
    }

    /// The claim an X-E5 item is about (§4.6 revision 23): the last report its runner made, the
    /// limit it went past, and the two facts J12's verdict branches on.
    public struct OpenItemLease: Codable, Equatable, Sendable {
        public let lastReportAt: String?
        /// When the claim's lease ran out — the last report plus the step's limit (§7.2 V6).
        public let leaseExpiredAt: String?
        /// `LAND_TASK`, `CHECK_PROMOTION` or `LAND_PROMOTION`: J12's verdict branches on it.
        public let jobKind: String?
        public let generation: Int?
        public let phase: String?
        public let step: String?
        public let claimGeneration: Int?
        public let round: Int?
        public let checkCount: Int?
        public let runner: String?
        /// `'v2'` for a claim that reports periodically, nil for a legacy claim.
        public let progressProtocol: String?
        /// Whether the claim ever recorded a PUSH; false proves nothing was pushed on a v2 claim.
        public let pushReported: Bool

        public init(lastReportAt: String? = nil, leaseExpiredAt: String? = nil,
                    jobKind: String? = nil, generation: Int? = nil, phase: String? = nil,
                    step: String? = nil, claimGeneration: Int? = nil, round: Int? = nil,
                    checkCount: Int? = nil, runner: String? = nil,
                    progressProtocol: String? = nil, pushReported: Bool = false) {
            self.lastReportAt = lastReportAt
            self.leaseExpiredAt = leaseExpiredAt
            self.jobKind = jobKind
            self.generation = generation
            self.phase = phase
            self.step = step
            self.claimGeneration = claimGeneration
            self.round = round
            self.checkCount = checkCount
            self.runner = runner
            self.progressProtocol = progressProtocol
            self.pushReported = pushReported
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            lastReportAt = try? c.decodeIfPresent(String.self, forKey: .lastReportAt)
            leaseExpiredAt = try? c.decodeIfPresent(String.self, forKey: .leaseExpiredAt)
            jobKind = try? c.decodeIfPresent(String.self, forKey: .jobKind)
            generation = try? c.decodeIfPresent(Int.self, forKey: .generation)
            phase = try? c.decodeIfPresent(String.self, forKey: .phase)
            step = try? c.decodeIfPresent(String.self, forKey: .step)
            claimGeneration = try? c.decodeIfPresent(Int.self, forKey: .claimGeneration)
            round = try? c.decodeIfPresent(Int.self, forKey: .round)
            checkCount = try? c.decodeIfPresent(Int.self, forKey: .checkCount)
            runner = try? c.decodeIfPresent(String.self, forKey: .runner)
            progressProtocol = try? c.decodeIfPresent(String.self, forKey: .progressProtocol)
            pushReported = try c.decodeIfPresent(Bool.self, forKey: .pushReported) ?? false
        }
    }

    public let itemId: String
    public let kind: ProjectOpenItemKind
    public let title: String
    /// The server's own sentence about the fact that opened it. Drawn rather than re-derived: a
    /// card that composed its own would be free to disagree with the row beside it on the web.
    public let detailLine: String
    public let waitingSince: String
    public let assignee: ProjectOpenItemAssignee
    /// Read by the card's heading, which is the owner's one sentence about how the item got here.
    public let assigneeReason: ProjectOpenItemAssigneeReason
    /// When it stops being the coordinator's: the deadline frozen at creation, moved on while the
    /// coordinator conversation is still carrying it (§4.6); null once it is the owner's.
    public let escalateAt: String?
    /// When the clock handed it to the owner. Part of the escalated card's heading, which says how
    /// long the coordinator had it before that.
    public let escalatedAt: String?
    /// The task the item is about; nil for the kinds that are about something else.
    public let taskId: String?
    /// The attempt this item is about, when one is recorded: the run whose failure opened it.
    public let sessionId: String?
    /// The merge candidate this item is about, for a `PROMOTION_APPROVAL`; the address `Review`
    /// reaches. Nil for every other kind.
    public let promotionId: String?
    /// The pause this item is, for a `FUSE_PAUSED`; nil for every other kind.
    public let fuseEpisodeId: String?
    /// The landing session of the attempt this item is about (§2.9 LS1), when the row recorded one:
    /// `OPEN_LANDING` opens it, and the transcript card links to it. Null for a row an older build
    /// opened, and for a kind that lands nothing.
    public let landingSessionId: String?
    /// The landing attempt an X-E5 item is about (§4.6): the integration job whose claim stopped
    /// reporting. `ABANDON` names that job in its route. Nil for every other kind.
    public let integrationJobId: String?
    /// The claim an X-E5 item is about, as the card's heading and its Abandon consequence read it
    /// (§4.6, revision 23). Nil on every other kind and on a server that predates it.
    public let lease: OpenItemLease?
    /// Where this item is on its way to the coordinator, or that it is not owed to one.
    public let delivery: Delivery?
    /// The presses the server offers on this item.
    public let actions: [ProjectOpenItemAction]
    /// The server's one-sentence answer to "what must happen next" — the first thing a card says
    /// (§7.5, T9). Optional for rolling deploys: a row from a server that predates it draws what the
    /// card drew before (`ExceptionCards.requiredAction`).
    public let requiredAction: String?
    /// The first executable door for the item, when the server can name one (T9): the press the card
    /// leads with. Absent from a server that predates it, and then the kind decides the lead as it
    /// did before (`ExceptionCards.leadingDoors`).
    public let primaryAction: ProjectOpenItemAction?
    /// The tasks filed as concrete fixes for this item, newest task state included (§4.7): what the
    /// card's "The coordinator is fixing this in …" line names. Absent from an older server, and
    /// empty when none is linked.
    public let handledBy: [OpenItemFixTask]?
    /// What was asked, for a `COORDINATOR_QUESTION`; nil for every other kind.
    public let question: CoordinatorQuestion?
    /// The landing candidate a `COORDINATOR_QUESTION` is bound to; nil on every other row and from an older server.
    public let landingApproval: OpenItemLandingApproval?
    /// The request a `START_REQUEST` carries — what the "Start this project?" card is drawn from
    /// (`StartProject.swift`) — and nil for every other kind, for a server that predates start
    /// requests, and for a request this build cannot read.
    public let startRequest: ProjectStartRequest?
    /// The request a `DONE_REQUEST` carries — what the "Is this project done?" card is drawn from
    /// (`ProjectDone.swift`) — and nil for every other kind, for a server that predates done
    /// requests, and for a request this build cannot read.
    public let doneRequest: DoneRequest?
    /// What the item's payload holds, as the rows its card draws (§7.5); nil when the payload is
    /// not a shape this build reads — an item an older build opened, a pause, a question — which
    /// leaves the card drawing the server's own sentence, as it did before the rows existed.
    public let facts: OpenItemFacts?
    /// The rerun or observation handling it while that is in flight (§4.7 H1, §10.8), or nil — for
    /// none, and from a server that predates it.
    public let baseline: OpenItemBaseline?
    public let heldTaskIds: [String]
    public let handling: OpenItemHandling?
    /// How its handling ended, on a row of `ProjectOpenItemsView.settled`; nil on every open one.
    public let outcome: OpenItemOutcome?
    /// Whether the project's coordinator can be neither asked again nor messaged right now, as the
    /// server read it with the list. An escalated card's heading says so instead of "no one acted on
    /// this" (`ExceptionCards.heading`). False from a server that predates it.
    public let coordinatorUnreachable: Bool
    /// The coordinator's own words when it handed the item to the owner on purpose — what the
    /// owner exception card's coordinator row draws under `ExceptionCards.handoverNoteCaption`
    /// (`shownHandoverNote`).
    /// Nil for every other item, and from a server that predates it.
    public let handoverNote: String?
    /// "Chat about this": where the item's handling stands, and whether a message about it can reach
    /// the project's coordinator conversation. Nil from a server that predates it.
    public let chat: Chat?
    /// The card's agent-written words in the owner's language (Settings › Translation): a
    /// `COORDINATOR_QUESTION`'s question, options and ifUnanswered, a `START_REQUEST`'s why, a
    /// `DONE_REQUEST`'s judgment and gaps. Nil until translated, and from an older server
    /// (`OwnerCardTranslations` decides when it is drawn).
    public let translation: OwnerCardTranslation?
    /// The task's own work session this landing failure went to first (revision 42, §12.7), whether
    /// it still holds it or handed it back; nil for an item never offered to one, and from a server
    /// that predates it.
    public let workSession: OpenItemWorkSession?

    /// The browser's `OpenItemChat`: the conversation the chat is held in, the stage, and — when
    /// the chat cannot be had — why (`NO_COORDINATOR`, `COORDINATOR_UNAVAILABLE`, …).
    public struct Chat: Codable, Equatable, Sendable {
        public let sessionId: String?
        public let stage: String?
        public let refusal: String?

        public init(sessionId: String? = nil, stage: String? = nil, refusal: String? = nil) {
            self.sessionId = sessionId
            self.stage = stage
            self.refusal = refusal
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            sessionId = (try? c.decodeIfPresent(String.self, forKey: .sessionId)) ?? nil
            stage = (try? c.decodeIfPresent(String.self, forKey: .stage)) ?? nil
            refusal = (try? c.decodeIfPresent(String.self, forKey: .refusal)) ?? nil
        }
    }

    public var id: String { itemId }

    public init(itemId: String, kind: ProjectOpenItemKind, title: String, detailLine: String = "",
                waitingSince: String, assignee: ProjectOpenItemAssignee = .owner,
                assigneeReason: ProjectOpenItemAssigneeReason = .defaultReason,
                escalateAt: String? = nil, escalatedAt: String? = nil, taskId: String? = nil,
                sessionId: String? = nil, promotionId: String? = nil,
                fuseEpisodeId: String? = nil, delivery: Delivery? = nil,
                landingSessionId: String? = nil, integrationJobId: String? = nil,
                lease: OpenItemLease? = nil,
                actions: [ProjectOpenItemAction] = [], requiredAction: String? = nil,
                primaryAction: ProjectOpenItemAction? = nil, handledBy: [OpenItemFixTask]? = nil,
                question: CoordinatorQuestion? = nil,
                landingApproval: OpenItemLandingApproval? = nil,
                startRequest: ProjectStartRequest? = nil, doneRequest: DoneRequest? = nil,
                facts: OpenItemFacts? = nil, handling: OpenItemHandling? = nil,
                coordinatorUnreachable: Bool = false, handoverNote: String? = nil,
                chat: Chat? = nil, translation: OwnerCardTranslation? = nil,
                baseline: OpenItemBaseline? = nil, heldTaskIds: [String] = [],
                workSession: OpenItemWorkSession? = nil, outcome: OpenItemOutcome? = nil) {
        self.itemId = itemId
        self.kind = kind
        self.title = title
        self.detailLine = detailLine
        self.waitingSince = waitingSince
        self.assignee = assignee
        self.assigneeReason = assigneeReason
        self.escalateAt = escalateAt
        self.escalatedAt = escalatedAt
        self.taskId = taskId
        self.sessionId = sessionId
        self.promotionId = promotionId
        self.fuseEpisodeId = fuseEpisodeId
        self.delivery = delivery
        self.landingSessionId = landingSessionId
        self.integrationJobId = integrationJobId
        self.lease = lease
        self.actions = actions
        self.requiredAction = requiredAction
        self.primaryAction = primaryAction
        self.handledBy = handledBy
        self.question = question
        self.landingApproval = landingApproval
        self.startRequest = startRequest
        self.doneRequest = doneRequest
        self.facts = facts
        self.handling = handling
        self.baseline = baseline
        self.heldTaskIds = heldTaskIds
        self.coordinatorUnreachable = coordinatorUnreachable
        self.handoverNote = handoverNote
        self.chat = chat
        self.translation = translation
        self.workSession = workSession
        self.outcome = outcome
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        itemId = try c.decode(String.self, forKey: .itemId)
        kind = try c.decodeIfPresent(ProjectOpenItemKind.self, forKey: .kind) ?? .unknown
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        detailLine = try c.decodeIfPresent(String.self, forKey: .detailLine) ?? ""
        waitingSince = try c.decodeIfPresent(String.self, forKey: .waitingSince) ?? ""
        assignee = try c.decodeIfPresent(ProjectOpenItemAssignee.self, forKey: .assignee) ?? .unknown
        assigneeReason = try c.decodeIfPresent(ProjectOpenItemAssigneeReason.self,
                                               forKey: .assigneeReason) ?? .unknown
        escalateAt = try c.decodeIfPresent(String.self, forKey: .escalateAt)
        escalatedAt = try c.decodeIfPresent(String.self, forKey: .escalatedAt)
        taskId = try c.decodeIfPresent(String.self, forKey: .taskId)
        sessionId = try c.decodeIfPresent(String.self, forKey: .sessionId)
        promotionId = try c.decodeIfPresent(String.self, forKey: .promotionId)
        fuseEpisodeId = try c.decodeIfPresent(String.self, forKey: .fuseEpisodeId)
        delivery = try c.decodeIfPresent(Delivery.self, forKey: .delivery)
        landingSessionId = (try? c.decodeIfPresent(String.self, forKey: .landingSessionId)) ?? nil
        integrationJobId = (try? c.decodeIfPresent(String.self, forKey: .integrationJobId)) ?? nil
        lease = (try? c.decodeIfPresent(OpenItemLease.self, forKey: .lease)) ?? nil
        actions = try c.decodeIfPresent([ProjectOpenItemAction].self, forKey: .actions) ?? []
        // Read with `try?`: a field this build cannot read costs the card that field and never the
        // whole read that carried it — the same rule `startRequest` below is read under.
        requiredAction = (try? c.decodeIfPresent(String.self, forKey: .requiredAction)) ?? nil
        primaryAction = (try? c.decodeIfPresent(ProjectOpenItemAction.self,
                                                forKey: .primaryAction)) ?? nil
        handledBy = (try? c.decodeIfPresent([OpenItemFixTask].self, forKey: .handledBy)) ?? nil
        question = try c.decodeIfPresent(CoordinatorQuestion.self, forKey: .question)
        landingApproval = (try? c.decodeIfPresent(OpenItemLandingApproval.self, forKey: .landingApproval)) ?? nil
        // Read with `try?`: a request this build cannot read is an item without one — the card it
        // would have drawn is not drawn — rather than an open-items read that fails to decode.
        startRequest = (try? c.decodeIfPresent(ProjectStartRequest.self,
                                               forKey: .startRequest)) ?? nil
        doneRequest = (try? c.decodeIfPresent(DoneRequest.self, forKey: .doneRequest)) ?? nil
        facts = try c.decodeIfPresent(OpenItemFacts.self, forKey: .facts)
        baseline = try c.decodeIfPresent(OpenItemBaseline.self, forKey: .baseline)
        heldTaskIds = try c.decodeIfPresent([String].self, forKey: .heldTaskIds) ?? []
        handling = (try? c.decodeIfPresent(OpenItemHandling.self, forKey: .handling)) ?? nil
        coordinatorUnreachable = (try? c.decodeIfPresent(Bool.self, forKey: .coordinatorUnreachable)) ?? false
        handoverNote = (try? c.decodeIfPresent(String.self, forKey: .handoverNote)) ?? nil
        chat = (try? c.decodeIfPresent(Chat.self, forKey: .chat)) ?? nil
        translation = (try? c.decodeIfPresent(OwnerCardTranslation.self, forKey: .translation)) ?? nil
        workSession = (try? c.decodeIfPresent(OpenItemWorkSession.self, forKey: .workSession)) ?? nil
        outcome = (try? c.decodeIfPresent(OpenItemOutcome.self, forKey: .outcome)) ?? nil
    }
}

/// The task's own work session a landing failure went to first (revision 42, §12.5 W4–W7, §12.7) —
/// `@orbit/shared`'s `OpenItemWorkSession`: which session, when it was offered, and, once it came
/// back to the coordinator, when and why.
///
/// While `returnedAt` is nil the item is in that session's hands: listed under `withWorkSession`
/// ("Being fixed by its session"), in no one's Needs you. `rounds` is how many landing generations
/// that session has asked for in this task segment (W8 caps them at `OpenItemWorkSession.maxRounds`):
/// 0 while it fixes the first failure.
public struct OpenItemWorkSession: Codable, Equatable, Sendable {
    /// W8's cap on the rounds one task segment's work session may ask for.
    public static let maxRounds = 2

    public let sessionId: String
    public let offeredAt: String
    public let returnedAt: String?
    /// `NO_NEW_COMMIT`, `TURN_FAILED`, `SESSION_ENDED`, `ROUNDS_EXHAUSTED` or `TASK_MOVED_ON`.
    public let returnReason: String?
    public let rounds: Int

    public init(sessionId: String, offeredAt: String = "", returnedAt: String? = nil,
                returnReason: String? = nil, rounds: Int = 0) {
        self.sessionId = sessionId
        self.offeredAt = offeredAt
        self.returnedAt = returnedAt
        self.returnReason = returnReason
        self.rounds = rounds
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = try c.decode(String.self, forKey: .sessionId)
        offeredAt = (try? c.decodeIfPresent(String.self, forKey: .offeredAt)) ?? ""
        returnedAt = (try? c.decodeIfPresent(String.self, forKey: .returnedAt)) ?? nil
        returnReason = (try? c.decodeIfPresent(String.self, forKey: .returnReason)) ?? nil
        rounds = (try? c.decodeIfPresent(Int.self, forKey: .rounds)) ?? 0
    }

    /// Still in the session's hands: offered and not handed back.
    public var held: Bool { returnedAt == nil }

    /// Which round the session is on, counting from 1: the rounds it has asked for, plus the one in hand.
    public var round: Int { min(rounds + 1, Self.maxRounds) }
}

/// What an open item's payload holds, as the rows its card draws (§7.5), mirroring `@orbit/shared`'s
/// `OpenItemFacts` — which is the server's own reading of the item's `payload` column, the same one
/// the browser draws (`ProjectProgressStatus.tsx`'s `ItemFactRows`).
///
/// Every field is the reading's own answer, absence included: a key the payload did not carry is nil
/// or empty here rather than defaulted to something plausible, and the row that would have drawn it
/// is skipped. That is what lets an item an older build opened draw the card it was, instead of a
/// card with blanks in it — and it is why nothing here is re-derived from `detailLine`: two
/// renderings of one fact are two things free to disagree.
public struct OpenItemFacts: Codable, Equatable, Sendable {
    /// The task the item is about, when it names one: the card's first row.
    public struct Task: Codable, Equatable, Sendable {
        public let id: String
        public let title: String
        public init(id: String, title: String) {
            self.id = id
            self.title = title
        }
    }

    /// Why an attempt failed and where its chain stands (§4.3, §4.5). Both counts absent rather
    /// than defaulted: a row that guessed "attempt 1 of 3" would be describing a chain nobody read.
    public struct Failure: Codable, Equatable, Sendable {
        public let how: String?
        public let exitCode: Int?
        public let expectedExitCode: Int?
        public let attempt: Int?
        public let limit: Int?

        public init(how: String? = nil, exitCode: Int? = nil, expectedExitCode: Int? = nil,
                    attempt: Int? = nil, limit: Int? = nil) {
            self.how = how
            self.exitCode = exitCode
            self.expectedExitCode = expectedExitCode
            self.attempt = attempt
            self.limit = limit
        }
    }

    public let task: Task?
    /// The branch an integration was moving work into, and the tip it was moving (INTEGRATION_*).
    public let targetRef: String?
    public let targetSha: String?
    /// The paths a conflicting merge could not reconcile (INTEGRATION_CONFLICT).
    public let files: [String]
    /// Whether the target branch is where it was — the first thing a reader asks a conflict.
    public let nothingLanded: Bool
    /// The check that disagreed on the combined tree (INTEGRATION_CHECK_FAILED).
    public let check: IntegrationCheckResult?
    /// Whether the task's own branch passed — the check failed only combined with it.
    public let branchUnchanged: Bool
    /// The Branch row's sentence, written by the server by the job the check failed in: a task's
    /// landing, or a promotion of the project branch or of one task's branch to main. Nil from a
    /// server older than the field, where the card keeps the task's sentence.
    public let branchLine: String?
    /// The code an integration job ended with (INTEGRATION_ERROR).
    public let errorCode: String?
    /// Why a task's attempt failed, and where its chain stands (TASK_FAILED).
    public let failure: Failure?
    /// The landing question a DELIVERY_REVIEW asks, and what the task declared.
    public struct Review: Codable, Equatable, Sendable {
        public let reason: String
        public let declaredPaths: [String]
        /// The task's reason for keeping its completion criterion (`CRITERION_EXEMPTION_ARGUED`).
        public let argument: String?

        public init(reason: String, declaredPaths: [String] = [], argument: String? = nil) {
            self.reason = reason
            self.declaredPaths = declaredPaths
            self.argument = argument
        }
    }
    public let review: Review?

    public init(task: Task? = nil, targetRef: String? = nil, targetSha: String? = nil,
                files: [String] = [], nothingLanded: Bool = false,
                check: IntegrationCheckResult? = nil, branchUnchanged: Bool = false,
                branchLine: String? = nil, errorCode: String? = nil, failure: Failure? = nil,
                review: Review? = nil) {
        self.task = task
        self.targetRef = targetRef
        self.targetSha = targetSha
        self.files = files
        self.nothingLanded = nothingLanded
        self.check = check
        self.branchUnchanged = branchUnchanged
        self.branchLine = branchLine
        self.errorCode = errorCode
        self.failure = failure
        self.review = review
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        task = try c.decodeIfPresent(Task.self, forKey: .task)
        targetRef = try c.decodeIfPresent(String.self, forKey: .targetRef)
        targetSha = try c.decodeIfPresent(String.self, forKey: .targetSha)
        files = try c.decodeIfPresent([String].self, forKey: .files) ?? []
        nothingLanded = try c.decodeIfPresent(Bool.self, forKey: .nothingLanded) ?? false
        check = try c.decodeIfPresent(IntegrationCheckResult.self, forKey: .check)
        branchUnchanged = try c.decodeIfPresent(Bool.self, forKey: .branchUnchanged) ?? false
        branchLine = try c.decodeIfPresent(String.self, forKey: .branchLine)
        errorCode = try c.decodeIfPresent(String.self, forKey: .errorCode)
        failure = try c.decodeIfPresent(Failure.self, forKey: .failure)
        review = try? c.decodeIfPresent(Review.self, forKey: .review)
    }
}

/// One question the coordinator asked that has ended (§4.8 `closedQuestions`, §5.2 R10, R12): the
/// owner answered it, or it was withdrawn. The card the conversation drew for it is drawn as this
/// record — the question as it was asked, every option, what the owner chose and wrote, and where
/// the answer went — so it is there after a relaunch and on a device that never saw it open.
///
/// The same shape carries the answer THIS device just sent, until the read publishes it
/// (`CoordinatorQuestions.answeredHere`): the card never has nothing to draw in between.
public struct ProjectClosedQuestion: Codable, Equatable, Sendable, Identifiable {
    /// What the owner answered: an option's index, their own words, or both.
    public struct Answer: Codable, Equatable, Sendable {
        public let option: Int?
        public let text: String?

        public init(option: Int? = nil, text: String? = nil) {
            self.option = option
            self.text = text
        }
    }

    /// The first coordinator conversation the answer reached, and when.
    public struct Delivery: Codable, Equatable, Sendable {
        public let sessionId: String
        public let at: String

        public init(sessionId: String, at: String) {
            self.sessionId = sessionId
            self.at = at
        }
    }

    public let itemId: String
    public var question: CoordinatorQuestion
    public let askedAt: String
    /// `ANSWERED` or `WITHDRAWN`.
    public let resolution: String
    /// `USER` — the owner — or `COORDINATOR`, the conversation that asked it.
    public let resolvedBy: String
    /// The moment it ended, which is where the record is drawn.
    public let resolvedAt: String
    /// Nil for a withdrawn question.
    public let answer: Answer?
    /// Nil while no coordinator has had the answer, and for a withdrawn question.
    public let delivery: Delivery?
    /// The reason it was withdrawn with; nil for an answered question.
    public let withdrawReason: String?
    /// The question in the owner's language (Settings › Translation); nil until translated.
    public let translation: OwnerCardTranslation?

    public var id: String { itemId }

    public init(itemId: String, question: CoordinatorQuestion, askedAt: String,
                resolution: String = "ANSWERED", resolvedBy: String = "USER", resolvedAt: String,
                answer: Answer? = nil, delivery: Delivery? = nil, withdrawReason: String? = nil,
                translation: OwnerCardTranslation? = nil) {
        self.itemId = itemId
        self.question = question
        self.askedAt = askedAt
        self.resolution = resolution
        self.resolvedBy = resolvedBy
        self.resolvedAt = resolvedAt
        self.answer = answer
        self.delivery = delivery
        self.withdrawReason = withdrawReason
        self.translation = translation
    }

    /// Withdrawn rather than answered.
    public var withdrawn: Bool { resolution == "WITHDRAWN" }
}

/// The owner’s latest Not yet answer.
public struct ProjectDoneRequestDecline: Codable, Equatable, Sendable {
    public let note: String
    public let declinedAt: String
}

/// The project's open exceptions, split by who is expected to act (§4.8).
public struct ProjectDoneRequestSuperseded: Codable, Equatable, Sendable {
    public let reason: String
    public let supersededAt: String
}

public struct RecordAsDoneEscalation: Codable, Equatable, Sendable {
    public let escalatedAt: String

    public init(escalatedAt: String) {
        self.escalatedAt = escalatedAt
    }
}

public struct ProjectOpenItemsView: Codable, Equatable, Sendable {
    public let needsYou: [ProjectOpenItemRow]
    public let withCoordinator: [ProjectOpenItemRow]
    /// "Being fixed by its session" (revision 42, §12.7): landing failures in the hands of the task's
    /// own work session, kept out of `needsYou` and `withCoordinator`. Each row carries its
    /// `workSession`. Empty from a server that predates it.
    public let withWorkSession: [ProjectOpenItemRow]
    /// Exceptions whose handling has ended, each with its `outcome`: records, counted by nothing.
    public let settled: [ProjectOpenItemRow]
    /// The coordinator's questions that have ended, newest first — answered or withdrawn. Drawn as
    /// records at the moment each ended, and counted by nothing. Empty from a server that predates
    /// the group.
    public let closedQuestions: [ProjectClosedQuestion]
    /// The coordinator's open request to start the project (`START_REQUEST`), or nil — a project
    /// holds at most one. Served beside the two groups rather than in `needsYou`, because a build
    /// that predates the kind draws every owner row it cannot name as an escalation. Absent from a
    /// server that predates start requests.
    public let startRequest: ProjectOpenItemRow?
    /// The coordinator's open request to record the project done (`DONE_REQUEST`), or nil — a
    /// project holds at most one, and it is served only while it still describes the project: one
    /// whose criteria, tasks or landings moved since is superseded before this is read. Served
    /// beside the groups for the reason `startRequest` is. Absent from a server that predates done
    /// requests.
    public let doneRequest: ProjectOpenItemRow?
    /// Present while Orbit escalated this project as `RECORD_AS_DONE` with no open `DONE_REQUEST`.
    public let recordAsDone: RecordAsDoneEscalation?
    public let latestDoneRequestSuperseded: ProjectDoneRequestSuperseded?
    /// Kept until a newer done request is filed.
    public let latestDoneRequestDecline: ProjectDoneRequestDecline?
    /// The newest Agent-First Landing candidate currently waiting on the owner's merge decision
    /// (`AWAITING_OWNER`, owner-held), hydrated on the open-items read so clients can surface the
    /// waiting card and scroll target even when its `landing_submit_candidate` call is off-screen
    /// or paged out of the loaded transcript window. Absent from an older server.
    public let awaitingLandingCandidate: ProjectLandingCandidate?

    public init(needsYou: [ProjectOpenItemRow] = [], withCoordinator: [ProjectOpenItemRow] = [],
                withWorkSession: [ProjectOpenItemRow] = [],
                closedQuestions: [ProjectClosedQuestion] = [],
                startRequest: ProjectOpenItemRow? = nil, doneRequest: ProjectOpenItemRow? = nil,
                recordAsDone: RecordAsDoneEscalation? = nil,
                latestDoneRequestSuperseded: ProjectDoneRequestSuperseded? = nil,
                latestDoneRequestDecline: ProjectDoneRequestDecline? = nil,
                awaitingLandingCandidate: ProjectLandingCandidate? = nil,
                settled: [ProjectOpenItemRow] = []) {
        self.needsYou = needsYou
        self.withCoordinator = withCoordinator
        self.withWorkSession = withWorkSession
        self.settled = settled
        self.closedQuestions = closedQuestions
        self.startRequest = startRequest
        self.latestDoneRequestDecline = latestDoneRequestDecline
        self.doneRequest = doneRequest
        self.recordAsDone = recordAsDone
        self.latestDoneRequestSuperseded = latestDoneRequestSuperseded
        self.awaitingLandingCandidate = awaitingLandingCandidate
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        needsYou = try c.decodeIfPresent([ProjectOpenItemRow].self, forKey: .needsYou) ?? []
        withCoordinator = try c.decodeIfPresent([ProjectOpenItemRow].self, forKey: .withCoordinator) ?? []
        withWorkSession = (try? c.decodeIfPresent([ProjectOpenItemRow].self, forKey: .withWorkSession)) ?? []
        settled = (try? c.decodeIfPresent([ProjectOpenItemRow].self, forKey: .settled)) ?? []
        // Read with `try?` for the reason the two requests are: records this build cannot read are
        // records it does not draw, never an open-items read that fails and takes the open
        // questions down with it.
        closedQuestions = (try? c.decodeIfPresent([ProjectClosedQuestion].self,
                                                  forKey: .closedQuestions)) ?? []
        startRequest = (try? c.decodeIfPresent(ProjectOpenItemRow.self, forKey: .startRequest)) ?? nil
        latestDoneRequestSuperseded = try c.decodeIfPresent(ProjectDoneRequestSuperseded.self, forKey: .latestDoneRequestSuperseded)
        latestDoneRequestDecline = try c.decodeIfPresent(ProjectDoneRequestDecline.self, forKey: .latestDoneRequestDecline)
        doneRequest = (try? c.decodeIfPresent(ProjectOpenItemRow.self, forKey: .doneRequest)) ?? nil
        recordAsDone = (try? c.decodeIfPresent(RecordAsDoneEscalation.self, forKey: .recordAsDone)) ?? nil
        awaitingLandingCandidate = (try? c.decodeIfPresent(ProjectLandingCandidate.self,
                                                           forKey: .awaitingLandingCandidate)) ?? nil
    }
}

/// `POST /projects/:id/open-items/:itemId/return-to-coordinator` — the item is the coordinator's
/// again, with the project's clock for it restarted (§4.7, mock 5).
public struct OpenItemReturned: Codable, Equatable, Sendable {
    public let itemId: String
    public let assignee: ProjectOpenItemAssignee
    /// The wait starts over, which is the whole of what "ask again" gives the coordinator.
    public let waitingSince: String
    /// When it comes back to the owner if nobody acts on it this time.
    public let escalateAt: String?

    public init(itemId: String, assignee: ProjectOpenItemAssignee = .coordinator,
                waitingSince: String, escalateAt: String? = nil) {
        self.itemId = itemId
        self.assignee = assignee
        self.waitingSince = waitingSince
        self.escalateAt = escalateAt
    }
}

/// `POST /projects/:id/fuse/:episodeId/resume` — the pause is lifted (§6.3 F-T4). Only the instant
/// is read: what else the door answers is the held work it released, and the card's business is
/// that the press was taken, which the item list then says by no longer carrying the pause.
public struct FuseResumed: Codable, Equatable, Sendable {
    public let resumedAt: String

    public init(resumedAt: String) { self.resumedAt = resumedAt }
}

/// `POST /projects/:id/open-items/:itemId/answer` — the item is closed, and where the answer went
/// (§5.2 R10). `delivery` is nil when no conversation coordinates the project: the answer waits for
/// the next one.
public struct OwnerAnswerReceipt: Codable, Equatable, Sendable {
    public struct Delivery: Codable, Equatable, Sendable {
        public let sessionId: String
        public let turnId: String
    }
    public let itemId: String
    public let delivery: Delivery?

    public init(itemId: String, delivery: Delivery? = nil) {
        self.itemId = itemId
        self.delivery = delivery
    }
}

/// The owner's answer, as the door takes it: an option, free text, or both.
public struct OwnerAnswerRequest: Codable, Sendable {
    public let option: Int?
    public let text: String?
    /// `true` delivers the owner's words untranslated (Send as written, after a 422
    /// TRANSLATION_FAILED); nil is left out of the body.
    public let sendAsWritten: Bool?
    public init(option: Int? = nil, text: String? = nil, sendAsWritten: Bool = false) {
        self.option = option
        self.text = text
        self.sendAsWritten = sendAsWritten ? true : nil
    }
}

/// The owner's reason, as `POST /projects/:id/open-items/:itemId/resolve` takes it (§4.7). The
/// reason is required by the door (`ResolveOpenItemDto.note`), so there is no request without one —
/// `ExceptionCards.markHandledRequest` is the only place one is built.
public struct OpenItemResolveRequest: Codable, Sendable {
    public let note: String
    public init(note: String) { self.note = note }
}

/// The body of `POST /projects/:id/integration/observe` (§10.8): the reason the door requires — blank
/// or over 2000 characters is 400 `INTEGRATION_OBSERVE_REASON_REQUIRED`.
public struct IntegrationObserveRequest: Codable, Equatable, Sendable {
    public let reason: String
    public init(reason: String) { self.reason = reason }
}

/// What a rerun answers (§2.3 J-T1b, §4.7 H1): the generation it queued, the failed generation it
/// replaces, and the reason it carried. The same three facts whichever door ran it — a failed
/// landing's retry (`IntegrationRetried`) and a blocked candidate's re-check
/// (`PromotionCheckRetried`) — so the card reads one shape for both and lets the read that follows
/// say what changed.
public struct IntegrationRetryReceipt: Codable, Equatable, Sendable {
    public let generation: Int
    public let retryOfJobId: String
    public let reason: String

    public init(generation: Int, retryOfJobId: String, reason: String) {
        self.generation = generation
        self.retryOfJobId = retryOfJobId
        self.reason = reason
    }
}

/// The reason a rerun press carries, as both owner doors take it (`RetryIntegrationDto`). The door
/// requires one — the reason is the record the rerun leaves — so there is no request without it.
public struct IntegrationRetryRequest: Codable, Sendable {
    public let reason: String
    public init(reason: String) { self.reason = reason }
}

/// An item its assignee closed by hand, and what that ending is called (§4.7).
public struct OpenItemResolved: Codable, Equatable, Sendable {
    public let itemId: String
    public let state: String
    /// `HANDLED` for an exception the owner dealt with themselves, `WITHDRAWN` for a question its
    /// asker took back. The card draws the press for the first and none for the second.
    public let resolution: String

    public init(itemId: String, state: String = "RESOLVED", resolution: String = "HANDLED") {
        self.itemId = itemId
        self.state = state
        self.resolution = resolution
    }
}

/// Where a merge candidate is (§3.3). Terminal states are `MERGED`, `DECLINED`, `CANCELLED`,
/// `SUPERSEDED`; the card draws the live ones.
public enum PromotionState: String, Codable, Sendable {
    case checking = "CHECKING"
    case ready = "READY"
    case confirmed = "CONFIRMED"
    case rechecking = "RECHECKING"
    case merged = "MERGED"
    case blocked = "BLOCKED"
    case declined = "DECLINED"
    case cancelled = "CANCELLED"
    case superseded = "SUPERSEDED"
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = PromotionState(rawValue: raw) ?? .unknown
    }
}

/// One check the combined tree was held to (§2.3).
public struct IntegrationCheckResult: Codable, Equatable, Sendable {
    public let name: String
    public let command: String
    public let expectedExitCode: Int?
    public let exitCode: Int?
    public let timedOut: Bool?
    public let durationMs: Int?
    /// The last 16 KB of combined output — what a person reads to know why it is red. Absent on the
    /// merge card's checks, which draw the measurement and not the log; the exception card's fact
    /// block draws it, so it is read here rather than re-declared for one caller.
    public let outputTail: String?

    public init(name: String, command: String, expectedExitCode: Int? = 0, exitCode: Int? = 0,
                timedOut: Bool? = false, durationMs: Int? = nil, outputTail: String? = nil) {
        self.name = name
        self.command = command
        self.expectedExitCode = expectedExitCode
        self.exitCode = exitCode
        self.timedOut = timedOut
        self.durationMs = durationMs
        self.outputTail = outputTail
    }

    /// Whether this one passed: the exit code the check declared, and not a timeout.
    public var passed: Bool {
        timedOut != true && exitCode != nil && exitCode == (expectedExitCode ?? 0)
    }
}

/// What the confirmation card is drawn from (§3.6).
public struct ProjectPromotionView: Codable, Equatable, Sendable {
    public let promotionId: String
    public let state: PromotionState
    public let sourceRef: String
    public let sourceSha: String
    public let upstreamRef: String
    public let commitsAhead: Int?
    public let filesChanged: Int?
    public let taskIds: [String]
    /// The same tasks by title, in the server's order — what the project's sessions page and the
    /// receipt name, because the owner is deciding about tasks and a count of them is not a name
    /// (`@orbit/shared`'s `tasks`). Empty from a server older than the field.
    public let tasks: [PromotionTask]
    public let checks: [IntegrationCheckResult]
    public let conflicts: [String]
    /// Why a BLOCKED candidate is blocked, as the job that blocked it answered (migration 0409):
    /// `ALREADY_LANDED`, `CHECK_FAILED`, `CONFLICT` or `ERROR`. Nil on a candidate blocked before the
    /// reason was recorded, on one that is not blocked, and from a server older than the field —
    /// all of which are read off `checks` and `conflicts` as before (`@orbit/shared`'s field).
    public let blockedReason: String?
    /// `MERGE_COMMIT` for a project branch, `FAST_FORWARD` for a single task's branch (M6).
    public let landsAs: String?
    public let askedAt: String?
    public let recheckedAt: String?
    /// This candidate's own merge job. Confirmation alone does not mean it is running.
    public let execution: Execution?
    /// When this candidate stopped being live: the instant a check blocked it (state D), the owner's
    /// decline, the cancel or the supersede that ended it — and, on a row that merged, the merge's
    /// own instant, which is also in `merged.at` (mirrors `@orbit/shared`'s field of the same name,
    /// contract §3.6).
    ///
    /// The conversation draws a candidate that has one at that moment rather than at the tail
    /// (`DeliveryAnchor.promotion`): a card that says what already happened, pinned under every later
    /// message, reads as though it happened now. Nil while it is still asking, and nil from a server
    /// older than the rule — both are "no moment", never an error.
    public let decidedAt: String?
    public let merged: Merged?
    /// What a passing check leads to, while this candidate is being checked: `MERGE` when the
    /// project's Automatic setting will merge it into main itself (§3.3 M-T11), `ASK` when the owner
    /// will be asked first. Read as the project stands now, so switching Automatic mid-check changes it
    /// on the next poll (`@orbit/shared`'s `onPass`). Nil in every other state, and from a server older
    /// than the field — the checking card then says nothing about what comes next.
    public let onPass: String?
    /// The landing session of this round of merging into main (§2.9 LS1), while there is one to
    /// open: `CHECKING`, `CONFIRMED` and `RECHECKING` (the check line opens it), and `MERGED` (the
    /// receipt's "Open landing ›"). Absent from a server that predates the field.
    public let landingSessionId: String?
    /// The active merge job has been asked to stop and has not ended yet: the card draws it as
    /// "cancelling" (§3.3 M-T10). Absent from a server older than the field.
    public let cancelRequested: Bool
    /// That job's current claim has passed the push boundary (§2.2 J-T4): Cancel is no longer
    /// accepted past it. Absent from a server older than the field.
    public let pushBoundaryPassed: Bool
    /// The tree the checks passed on, which is the tree that lands (M6). Nil before they have.
    public let landsTreeSha: String?
    /// The upstream tip the checks ran against; nil until a check has passed.
    public let upstreamShaChecked: String?
    /// When the branch last took the upstream in; nil for one that never has, and from an older server.
    public let upstream: Upstream?
    /// The re-check's own numbers, once one has begun.
    public let recheck: Recheck?

    public struct Upstream: Codable, Equatable, Sendable {
        public let syncedAt: String?

        public init(syncedAt: String? = nil) { self.syncedAt = syncedAt }
    }

    public struct Recheck: Codable, Equatable, Sendable {
        public let upstreamMovedBy: Int?
        public let startedAt: String
        public let typicalMs: Int?

        public init(upstreamMovedBy: Int? = nil, startedAt: String, typicalMs: Int? = nil) {
            self.upstreamMovedBy = upstreamMovedBy
            self.startedAt = startedAt
            self.typicalMs = typicalMs
        }
    }

    public struct Execution: Codable, Equatable, Sendable {
        public let state: String
        public let phase: String?
        public let startedAt: String

        public init(state: String, phase: String? = nil, startedAt: String) {
            self.state = state
            self.phase = phase
            self.startedAt = startedAt
        }
    }

    public struct Merged: Codable, Equatable, Sendable {
        public let sha: String
        public let at: String
        /// True when nobody pressed Merge: the project's Automatic setting merged its own branch
        /// because the check was clean (§3.3 M-T11). Nil from a server older than that rule, which
        /// only ever merged on a press.
        public var automatic: Bool?
        /// The one command that takes the merge back out of main (`git revert -m 1 <sha>`); nil
        /// for a fast-forward, which has no single commit that undoes it.
        public var revert: String?
    }

    public init(promotionId: String, state: PromotionState, sourceRef: String, sourceSha: String,
                upstreamRef: String, commitsAhead: Int? = nil, filesChanged: Int? = nil,
                taskIds: [String] = [], tasks: [PromotionTask] = [], checks: [IntegrationCheckResult] = [],
                conflicts: [String] = [], blockedReason: String? = nil, landsAs: String? = "MERGE_COMMIT",
                askedAt: String? = nil, recheckedAt: String? = nil, decidedAt: String? = nil,
                merged: Merged? = nil, execution: Execution? = nil, onPass: String? = nil,
                landingSessionId: String? = nil, cancelRequested: Bool = false,
                pushBoundaryPassed: Bool = false, landsTreeSha: String? = nil,
                upstreamShaChecked: String? = nil, upstream: Upstream? = nil, recheck: Recheck? = nil) {
        self.promotionId = promotionId
        self.state = state
        self.sourceRef = sourceRef
        self.sourceSha = sourceSha
        self.upstreamRef = upstreamRef
        self.commitsAhead = commitsAhead
        self.filesChanged = filesChanged
        self.taskIds = taskIds
        self.tasks = tasks
        self.checks = checks
        self.conflicts = conflicts
        self.blockedReason = blockedReason
        self.landsAs = landsAs
        self.askedAt = askedAt
        self.recheckedAt = recheckedAt
        self.execution = execution
        self.decidedAt = decidedAt
        self.merged = merged
        self.onPass = onPass
        self.landingSessionId = landingSessionId
        self.cancelRequested = cancelRequested
        self.pushBoundaryPassed = pushBoundaryPassed
        self.landsTreeSha = landsTreeSha
        self.upstreamShaChecked = upstreamShaChecked
        self.upstream = upstream
        self.recheck = recheck
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        promotionId = try c.decode(String.self, forKey: .promotionId)
        state = try c.decodeIfPresent(PromotionState.self, forKey: .state) ?? .unknown
        sourceRef = try c.decodeIfPresent(String.self, forKey: .sourceRef) ?? ""
        sourceSha = try c.decodeIfPresent(String.self, forKey: .sourceSha) ?? ""
        upstreamRef = try c.decodeIfPresent(String.self, forKey: .upstreamRef) ?? ""
        commitsAhead = try c.decodeIfPresent(Int.self, forKey: .commitsAhead)
        filesChanged = try c.decodeIfPresent(Int.self, forKey: .filesChanged)
        taskIds = try c.decodeIfPresent([String].self, forKey: .taskIds) ?? []
        tasks = try c.decodeIfPresent([PromotionTask].self, forKey: .tasks) ?? []
        checks = try c.decodeIfPresent([IntegrationCheckResult].self, forKey: .checks) ?? []
        conflicts = try c.decodeIfPresent([String].self, forKey: .conflicts) ?? []
        blockedReason = try c.decodeIfPresent(String.self, forKey: .blockedReason)
        landsAs = try c.decodeIfPresent(String.self, forKey: .landsAs)
        askedAt = try c.decodeIfPresent(String.self, forKey: .askedAt)
        recheckedAt = try c.decodeIfPresent(String.self, forKey: .recheckedAt)
        execution = try c.decodeIfPresent(Execution.self, forKey: .execution)
        decidedAt = try c.decodeIfPresent(String.self, forKey: .decidedAt)
        merged = try c.decodeIfPresent(Merged.self, forKey: .merged)
        onPass = try c.decodeIfPresent(String.self, forKey: .onPass)
        landingSessionId = try? c.decodeIfPresent(String.self, forKey: .landingSessionId)
        cancelRequested = try c.decodeIfPresent(Bool.self, forKey: .cancelRequested) ?? false
        pushBoundaryPassed = try c.decodeIfPresent(Bool.self, forKey: .pushBoundaryPassed) ?? false
        landsTreeSha = try? c.decodeIfPresent(String.self, forKey: .landsTreeSha)
        upstreamShaChecked = try? c.decodeIfPresent(String.self, forKey: .upstreamShaChecked)
        upstream = try? c.decodeIfPresent(Upstream.self, forKey: .upstream)
        recheck = try? c.decodeIfPresent(Recheck.self, forKey: .recheck)
    }
}

/// One task a merge would carry, as the candidate names it.
public struct PromotionTask: Codable, Equatable, Sendable {
    public let taskId: String
    public let title: String

    public init(taskId: String, title: String) {
        self.taskId = taskId
        self.title = title
    }
}

/// `POST /projects/:id/promotions/:promotionId/confirm` — the candidate the card was drawn from,
/// so a merge confirmed after a new candidate superseded it is refused rather than merging
/// whatever is on the branch now (M-T4).
public struct ConfirmPromotionRequest: Codable, Sendable {
    public let sourceSha: String?
    public init(sourceSha: String?) { self.sourceSha = sourceSha }
}

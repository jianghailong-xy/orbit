import Foundation

/* ─────────────────────────────────────────────────────────────────────────────────────────────
   "IS THIS PROJECT DONE?" — THIS CLIENT'S HALF OF WEB'S `lib/projectDone.ts` AND THE DONE PATH OF
   `ProjectSettlementCard.tsx`
   ─────────────────────────────────────────────────────────────────────────────────────────────

   ASKED BY THE COORDINATOR, RECORDED BY THE OWNER
   -----------------------------------------------
   A coordinator asks its owner to record the project done (`project_request_done`) once Orbit's
   close-out check passed: the open `DONE_REQUEST` item, which the open-items read serves beside the
   project's other items (`ProjectOpenItemsView.doneRequest`) and which carries the coordinator's
   call and every gap Orbit cannot prove (`DoneRequest`). The owner answers it on one card — Record
   as done, or Not yet… with a sentence — and a press is one write at `POST /projects/:id/done`:
   the seal the request was made about, and the gaps accepted. The owner may also open the same
   card without being asked (the project page's Record as done…); Orbit then fills in the facts.

   EVERY NUMBER IS THE SERVER'S
   ----------------------------
   The counts are read from `derivedDone.counts` and nothing here counts tasks or receipts: one
   place counts, and the met / on main / nothing-to-land numbers add up the same on every surface.
   The Why-not-done tally splits the criteria's own answers by whether each is met
   (`whyNotDoneTally`), so its parts add up to the criteria — still the server's answers, not tasks.
   Why a criterion is not on main is the server's own reason (`CriterionLandingReason`), and the
   Why-not-done card groups by it without deciding anything.

   EVERY WORD IS THE BROWSER'S
   ---------------------------
   `lib/projectDone.ts` declares each word once, and `ProjectDoneCopyParityTests` reads that file —
   and the sentences `ProjectSettlementCard.tsx` builds from those words — back against the ones
   below: the two clients share no compiler, so a sentence re-worded at one end only turns nothing
   else red. The derivations are held to the browser's own examples by `ProjectDoneTests`.
   ───────────────────────────────────────────────────────────────────────────────────────────── */

// MARK: - the wire

/// Why a criterion is not on main by work of its own (D4) — `@orbit/shared`'s
/// `CriterionLandingReason`, as the apiserver's `criterion-landing-reason.ts` reads it. A reason
/// this build does not know decodes as ``unknown``, which no group claims.
public enum CriterionLandingReason: String, Codable, Sendable {
    /// A landing of its work, or a merge of the project branch into main, is queued or running.
    case inFlight = "IN_FLIGHT"
    /// Its work is on the project branch, and nothing is taking it to main.
    case onProjectBranch = "ON_PROJECT_BRANCH"
    /// Its work ran a branch and the line found no commit of its own on it.
    case nothingToLand = "NOTHING_TO_LAND"
    /// No receipt puts its work on either branch: merged outside Orbit, or not merged.
    case noReceipt = "NO_RECEIPT"
    /// Its work ran without a branch and no job or receipt names it, so Orbit cannot see whether its
    /// changes reached main — never "no code to land", never "not on main".
    case noBranch = "NO_BRANCH"
    /// Its work has nothing to land: declared codeless, or done in another repository.
    case codeless = "CODELESS"
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = CriterionLandingReason(rawValue: raw) ?? .unknown
    }
}

/// Who recorded a project's DONE (`project.done_by`): the account owner in person, or Orbit's
/// projection from committed facts — `@orbit/shared`'s `ProjectDoneBy`.
public enum ProjectDoneBy: String, Codable, Sendable {
    case owner = "OWNER"
    case derived = "DERIVED"
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = ProjectDoneBy(rawValue: raw) ?? .unknown
    }
}

/// Every number a card prints about a project's criteria, counted once by the server
/// (`DerivedDoneCounts`): `onMain` and the reasons partition the criteria.
public struct ProjectDoneCounts: Codable, Equatable, Sendable {
    public let criteria: Int
    public let met: Int
    public let landed: Int
    public let onMain: Int
    /// By the server's own spelling of each reason, so a reason this build does not know is still
    /// carried rather than dropped.
    public let byReason: [String: Int]

    public init(criteria: Int, met: Int, landed: Int, onMain: Int,
                byReason: [CriterionLandingReason: Int] = [:]) {
        self.criteria = criteria
        self.met = met
        self.landed = landed
        self.onMain = onMain
        var raw: [String: Int] = [:]
        for (reason, count) in byReason { raw[reason.rawValue] = count }
        self.byReason = raw
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        criteria = try c.decodeIfPresent(Int.self, forKey: .criteria) ?? 0
        met = try c.decodeIfPresent(Int.self, forKey: .met) ?? 0
        landed = try c.decodeIfPresent(Int.self, forKey: .landed) ?? 0
        onMain = try c.decodeIfPresent(Int.self, forKey: .onMain) ?? 0
        byReason = (try? c.decodeIfPresent([String: Int].self, forKey: .byReason)) ?? [:]
    }

    /// How many criteria carry `reason`.
    public func count(_ reason: CriterionLandingReason) -> Int {
        byReason[reason.rawValue] ?? 0
    }
}

/// One criterion as the projection answers for it (`DerivedDoneCriterion`), narrowed to what the
/// cards read.
public struct ProjectDoneCriterion: Codable, Equatable, Sendable, Identifiable {
    public let definitionId: String
    public let satisfied: Bool
    /// `LANDED`, `ON_INTEGRATION_LINE` or `UNKNOWN`.
    public let landing: String
    /// Nil exactly when its work is on main by work of its own.
    public let landingReason: CriterionLandingReason?
    /// The clauses this criterion trips — what the Ask-the-coordinator message names.
    public let withheld: [String]
    /// How it is met: by its tasks (the default, and what an older server's read means) or by a
    /// confirmation.
    public let satisfiedBy: CriterionSatisfiedBy
    /// Where its confirmation stands — a criterion met by confirmation only.
    public let confirmation: CriterionConfirmationStanding?

    public var id: String { definitionId }

    public init(definitionId: String, satisfied: Bool, landing: String = "LANDED",
                landingReason: CriterionLandingReason? = nil, withheld: [String] = [],
                satisfiedBy: CriterionSatisfiedBy = .tasks,
                confirmation: CriterionConfirmationStanding? = nil) {
        self.definitionId = definitionId
        self.satisfied = satisfied
        self.landing = landing
        self.landingReason = landingReason
        self.withheld = withheld
        self.satisfiedBy = satisfiedBy
        self.confirmation = confirmation
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        definitionId = try c.decode(String.self, forKey: .definitionId)
        satisfied = try c.decodeIfPresent(Bool.self, forKey: .satisfied) ?? false
        landing = try c.decodeIfPresent(String.self, forKey: .landing) ?? "UNKNOWN"
        landingReason = try c.decodeIfPresent(CriterionLandingReason.self, forKey: .landingReason)
        withheld = (try? c.decodeIfPresent([String].self, forKey: .withheld)) ?? []
        satisfiedBy = (try? c.decodeIfPresent(CriterionSatisfiedBy.self, forKey: .satisfiedBy)) ?? .tasks
        confirmation = try? c.decodeIfPresent(CriterionConfirmationStanding.self, forKey: .confirmation)
    }
}

/// `derivedDone`, as the project document serves it: the status the committed facts project, what
/// withholds it, each criterion's answer, and the counts.
public struct ProjectDerivedDone: Codable, Equatable, Sendable {
    public let status: String
    public let done: Bool
    public let withheld: [String]
    public let criteria: [ProjectDoneCriterion]
    /// `UNCONFIRMED`, `CONFIRMED` or `STALE`.
    public let confirmation: String?
    /// The unified read (D4). Nil from a server that predates it, which draws none of these cards.
    public let counts: ProjectDoneCounts?

    public init(status: String = "OPEN", done: Bool = false, withheld: [String] = [],
                criteria: [ProjectDoneCriterion] = [], confirmation: String? = "CONFIRMED",
                counts: ProjectDoneCounts? = nil) {
        self.status = status
        self.done = done
        self.withheld = withheld
        self.criteria = criteria
        self.confirmation = confirmation
        self.counts = counts
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        status = try c.decodeIfPresent(String.self, forKey: .status) ?? "OPEN"
        done = try c.decodeIfPresent(Bool.self, forKey: .done) ?? false
        withheld = (try? c.decodeIfPresent([String].self, forKey: .withheld)) ?? []
        criteria = try c.decodeIfPresent([ProjectDoneCriterion].self, forKey: .criteria) ?? []
        confirmation = try c.decodeIfPresent(String.self, forKey: .confirmation)
        counts = try? c.decodeIfPresent(ProjectDoneCounts.self, forKey: .counts)
    }
}

/// One gap: a criterion Orbit could not prove, and what was checked instead — `@orbit/shared`'s
/// `AcceptedGap`, which a `DoneRequest` carries and the owner's press sends back.
///
/// Kept as the object it arrived as: the server stores what the owner accepted as it was sent, and
/// a gap may carry keys this build has no words for. The fields the cards draw are read off it.
public struct AcceptedGap: Codable, Equatable, Sendable {
    public var fields: [String: JSONValue]

    /// The criterion's `key`, as `project_get` gives it.
    public var criterionKey: String { fields["criterionKey"]?.stringValue ?? "" }
    /// A few words naming the gap — the card's headline for it.
    public var title: String? { fields["title"]?.stringValue }
    /// Why Orbit cannot prove the criterion.
    public var whyNotProven: String? { fields["whyNotProven"]?.stringValue }
    /// What the coordinator checked instead.
    public var coordinatorChecked: String? { fields["coordinatorChecked"]?.stringValue }
    /// Where that evidence is.
    public var evidenceRefs: [String] {
        guard case .array(let refs)? = fields["evidenceRefs"] else { return [] }
        return refs.compactMap(\.stringValue)
    }
    /// Optional landing-gap reason code (e.g. `ON_PROJECT_BRANCH`).
    public var reason: String? { fields["reason"]?.stringValue }

    public init(criterionKey: String, title: String? = nil, whyNotProven: String? = nil,
                coordinatorChecked: String? = nil, evidenceRefs: [String]? = nil,
                reason: String? = nil) {
        var fields: [String: JSONValue] = ["criterionKey": .string(criterionKey)]
        if let title { fields["title"] = .string(title) }
        if let whyNotProven { fields["whyNotProven"] = .string(whyNotProven) }
        if let coordinatorChecked { fields["coordinatorChecked"] = .string(coordinatorChecked) }
        if let evidenceRefs { fields["evidenceRefs"] = .array(evidenceRefs.map(JSONValue.string)) }
        if let reason { fields["reason"] = .string(reason) }
        self.fields = fields
    }

    public init(from decoder: Decoder) throws {
        let object = try decoder.singleValueContainer().decode([String: JSONValue].self)
        guard object["criterionKey"]?.stringValue != nil else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath,
                                                    debugDescription: "a gap names no criterion"))
        }
        fields = object
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(fields)
    }
}

/// A coordinator's request that its owner record the project done: the `DONE_REQUEST` open item's
/// payload (`ProjectOpenItemRow.doneRequest`), and what "Is this project done?" is drawn from.
///
/// `criteriaDigest` is the seal of the criteria the request was made about — the one the owner's
/// press sends, so a request whose criteria moved since is refused rather than recorded.
public struct DoneRequest: Codable, Equatable, Sendable {
    public let criteriaDigest: String
    /// The coordinator's call, in a sentence or two.
    public var judgment: String
    /// What Orbit cannot prove: the gaps, each naming its criterion.
    public var gaps: [AcceptedGap]
    public let stateDigest: String?

    public init(criteriaDigest: String, judgment: String, gaps: [AcceptedGap] = [],
                stateDigest: String? = nil) {
        self.criteriaDigest = criteriaDigest
        self.judgment = judgment
        self.gaps = gaps
        self.stateDigest = stateDigest
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        criteriaDigest = try c.decode(String.self, forKey: .criteriaDigest)
        judgment = try c.decodeIfPresent(String.self, forKey: .judgment) ?? ""
        gaps = try c.decodeIfPresent([AcceptedGap].self, forKey: .gaps) ?? []
        stateDigest = try c.decodeIfPresent(String.self, forKey: .stateDigest)
    }
}

/// The owner card reads the server check, including refusals and warnings.
public struct ProjectDoneFinding: Codable, Equatable, Sendable {
    public struct Criterion: Codable, Equatable, Sendable {
        public let ordinal: Int
        /// The criterion's `key`, as `project_get` gives it; empty from an older server.
        public let key: String
        public let text: String

        public init(ordinal: Int, key: String = "", text: String = "") {
            self.ordinal = ordinal
            self.key = key
            self.text = text
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            ordinal = try c.decodeIfPresent(Int.self, forKey: .ordinal) ?? 0
            key = try c.decodeIfPresent(String.self, forKey: .key) ?? ""
            text = try c.decodeIfPresent(String.self, forKey: .text) ?? ""
        }
    }
    public struct Task: Codable, Equatable, Sendable {
        public let taskId: String
        public let title: String

        public init(taskId: String, title: String = "") {
            self.taskId = taskId
            self.title = title
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            taskId = try c.decode(String.self, forKey: .taskId)
            title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        }
    }
    public struct Item: Codable, Equatable, Sendable { public let itemId: String }
    public struct Job: Codable, Equatable, Sendable { public let integrationJobId: String }
    /// `REFUSE` stands in the way; `WARN` is what Orbit cannot prove. Nil from an older server.
    public let severity: String?
    public let code: String
    public let message: String
    public let criterion: Criterion?
    /// Why the criterion is not LANDED — `DONE_CRITERION_UNLANDED` only.
    public let reason: CriterionLandingReason?
    public let tasks: [Task]
    public let items: [Item]
    public let jobs: [Job]

    public init(severity: String? = nil, code: String, message: String = "", criterion: Criterion? = nil,
                reason: CriterionLandingReason? = nil, tasks: [Task] = [], items: [Item] = [],
                jobs: [Job] = []) {
        self.severity = severity
        self.code = code
        self.message = message
        self.criterion = criterion
        self.reason = reason
        self.tasks = tasks
        self.items = items
        self.jobs = jobs
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        severity = try c.decodeIfPresent(String.self, forKey: .severity)
        code = try c.decode(String.self, forKey: .code)
        message = try c.decodeIfPresent(String.self, forKey: .message) ?? ""
        criterion = try c.decodeIfPresent(Criterion.self, forKey: .criterion)
        reason = try c.decodeIfPresent(CriterionLandingReason.self, forKey: .reason)
        tasks = try c.decodeIfPresent([Task].self, forKey: .tasks) ?? []
        items = try c.decodeIfPresent([Item].self, forKey: .items) ?? []
        jobs = try c.decodeIfPresent([Job].self, forKey: .jobs) ?? []
    }

    /// `doneFindingLine`: the finding in one sentence. An unmet criterion names what holds it — its
    /// open tasks, no task, or (`confirmation`) the confirmation it waits for; an unlanded one says
    /// why in the words of the reason the check found: only work Orbit saw no merge of reads "not on
    /// main".
    public func line(main: String, confirmation: Bool = false, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let words = ProjectDone.Words(l10n)
        switch code {
        case "DONE_NO_CRITERIA": return words.checkNoCriteria
        case "DONE_CRITERION_UNSATISFIED": return unmetLine(confirmation: confirmation, words)
        case "DONE_CRITERION_UNLANDED": return unlandedLine(main: main, words)
        case "DONE_TASKS_IN_FLIGHT": return words.checkTasksRunning(tasks.count)
        case "DONE_OWNER_ITEMS_OPEN": return words.checkOwnerItems(items.count)
        case "DONE_INTEGRATION_IN_FLIGHT": return words.checkLandings(jobs.count)
        case "DONE_LANDING_DEFERRED": return words.checkDeferredLandings(tasks.count)
        default: return message
        }
    }

    private var ordinal: Int { criterion?.ordinal ?? 0 }

    private func unmetLine(confirmation: Bool, _ words: ProjectDone.Words) -> String {
        if confirmation { return words.checkUnmetUnconfirmed(ordinal) }
        if tasks.isEmpty { return words.checkUnmetNoTask(ordinal) }
        return words.checkUnmetOpenTasks(ordinal, count: tasks.count)
    }

    private func unlandedLine(main: String, _ words: ProjectDone.Words) -> String {
        switch reason {
        case .noBranch?:
            let work = tasks.isEmpty ? words.checkItsWork : words.tasksCount(tasks.count)
            return words.checkNoBranch(ordinal, tasks: work, main: main)
        case .onProjectBranch?: return words.checkOnProjectBranch(ordinal, main: main)
        case .inFlight?:        return words.checkInFlight(ordinal, main: main)
        case .nothingToLand?:   return words.checkNothingToLand(ordinal)
        case .codeless?:        return words.checkCodeless(ordinal)
        default:                return words.checkUnlanded(ordinal, main: main)
        }
    }
}

public struct ProjectDoneCheck: Codable, Equatable, Sendable {
    public let findings: [ProjectDoneFinding]
}

/// `POST /projects/:id/done`: the request the press answers (nil when the owner records it done
/// without being asked), the seal the owner read, and the gaps accepted — `ProjectDoneRequestBody`.
/// Encoded by hand: the door reads an absent request and a null one the same, and the browser
/// sends null.
public struct ProjectDoneRequestBody: Encodable, Equatable, Sendable {
    public let requestId: String?
    public let criteriaDigest: String
    public let acceptedGaps: [AcceptedGap]

    public init(requestId: String?, criteriaDigest: String, acceptedGaps: [AcceptedGap]) {
        self.requestId = requestId
        self.criteriaDigest = criteriaDigest
        self.acceptedGaps = acceptedGaps
    }

    enum CodingKeys: String, CodingKey {
        case requestId, criteriaDigest, acceptedGaps
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        if let requestId {
            try c.encode(requestId, forKey: .requestId)
        } else {
            try c.encodeNil(forKey: .requestId)
        }
        try c.encode(criteriaDigest, forKey: .criteriaDigest)
        try c.encode(acceptedGaps, forKey: .acceptedGaps)
    }
}

/// What `POST /projects/:id/done` answers: the record it wrote — `ProjectDoneRecord`.
public struct ProjectDoneRecord: Codable, Equatable, Sendable {
    public let projectId: String
    public let status: String
    public let doneBy: ProjectDoneBy
    public let doneAt: String
    public let criteriaDigest: String
    public let acceptedGaps: [AcceptedGap]
    public let requestId: String?

    public init(projectId: String, status: String = "DONE", doneBy: ProjectDoneBy = .owner,
                doneAt: String, criteriaDigest: String, acceptedGaps: [AcceptedGap] = [],
                requestId: String? = nil) {
        self.projectId = projectId
        self.status = status
        self.doneBy = doneBy
        self.doneAt = doneAt
        self.criteriaDigest = criteriaDigest
        self.acceptedGaps = acceptedGaps
        self.requestId = requestId
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        projectId = try c.decodeIfPresent(String.self, forKey: .projectId) ?? ""
        status = try c.decodeIfPresent(String.self, forKey: .status) ?? "DONE"
        doneBy = try c.decodeIfPresent(ProjectDoneBy.self, forKey: .doneBy) ?? .owner
        doneAt = try c.decodeIfPresent(String.self, forKey: .doneAt) ?? ""
        criteriaDigest = try c.decodeIfPresent(String.self, forKey: .criteriaDigest) ?? ""
        acceptedGaps = (try? c.decodeIfPresent([AcceptedGap].self, forKey: .acceptedGaps)) ?? []
        requestId = try c.decodeIfPresent(String.self, forKey: .requestId)
    }
}

/// `POST /projects/:id/done-requests/:itemId/decline` — the owner's "Not yet…" and what is still
/// missing, in their words (`ProjectDoneRequestDeclineBody`).
public struct ProjectDoneDeclineBody: Codable, Equatable, Sendable {
    public let note: String
    /// `true` delivers the note untranslated (Send as written); nil is left out of the body.
    public let sendAsWritten: Bool?

    public init(note: String, sendAsWritten: Bool = false) {
        self.note = note
        self.sendAsWritten = sendAsWritten ? true : nil
    }
}

/// `POST /projects/:id/done/decline` — unified owner "Not yet…" for either a named `DONE_REQUEST`
/// or an Orbit-escalated `RECORD_AS_DONE` (`requestId == nil`, note optional).
public struct ProjectDoneUnifiedDeclineBody: Codable, Equatable, Sendable {
    public let requestId: String?
    public let note: String
    public let sendAsWritten: Bool?

    public init(requestId: String? = nil, note: String = "", sendAsWritten: Bool = false) {
        self.requestId = requestId
        self.note = note
        self.sendAsWritten = sendAsWritten ? true : nil
    }
}

/// The request ended by "Not yet…", and where the note went (`ProjectDoneRequestDeclined`). Only
/// the item is read: what the card says afterwards is drawn from the reads that follow.
public struct ProjectDoneRequestDeclined: Codable, Equatable, Sendable {
    public let itemId: String

    public init(itemId: String) { self.itemId = itemId }
}

// MARK: - the project, as these cards read it

/// As much of a project document as the done cards read: its words, its status, the projection
/// and its record — read off the project page's document and the coordinator conversation's alike.
public struct ProjectDoneSubject: Equatable, Sendable {
    /// One stated criterion, as a gap or a row names it.
    public struct Criterion: Equatable, Sendable, Identifiable {
        public let id: String
        public let key: String?
        public let ordinal: Int
        public let text: String
        /// The revision the reader is looking at — what a confirmation names.
        public let revision: Int?
        public let verificationMethod: String?

        public init(id: String, key: String? = nil, ordinal: Int, text: String, revision: Int? = nil,
                    verificationMethod: String? = nil) {
            self.id = id
            self.key = key
            self.ordinal = ordinal
            self.text = text
            self.revision = revision
            self.verificationMethod = verificationMethod
        }
    }

    public let title: String
    /// `OPEN`, `DONE`, `CANCELLED`, or nil for a read that did not say.
    public let status: String?
    public let criteria: [Criterion]
    public let derivedDone: ProjectDerivedDone?
    public let doneBy: ProjectDoneBy?
    public let doneAt: String?
    public let acceptedGaps: [AcceptedGap]
    /// The project's main branch, as the document's integration settings carry it — what the cards'
    /// "on main" names. Nil for a project with none, and for a read that did not say.
    public let upstreamRef: String?
    /// The project's id — what the card's Open, Change, Confirm… and Move to a follow-up… address.
    /// Nil where the read did not carry it, and then those presses are not drawn.
    public let projectID: String?
    /// The criteria this project moved out to a follow-up (board 02 G).
    public let criteriaMovedOut: [CriterionMovedOut]
    /// Settings › Translation: the title and criteria in the owner's language, as the document
    /// carried them — what `shown(owner:showOriginal:)` draws from.
    public let translation: ProjectTextTranslation?
    /// Who pressed Record, for a project its owner recorded done.
    public let doneById: String?

    public init(title: String, status: String?, criteria: [Criterion] = [],
                derivedDone: ProjectDerivedDone? = nil, doneBy: ProjectDoneBy? = nil,
                doneAt: String? = nil, acceptedGaps: [AcceptedGap] = [], upstreamRef: String? = nil,
                projectID: String? = nil,
                criteriaMovedOut: [CriterionMovedOut] = [], translation: ProjectTextTranslation? = nil,
                doneById: String? = nil) {
        self.title = title
        self.status = status
        self.criteria = criteria
        self.derivedDone = derivedDone
        self.doneBy = doneBy
        self.doneAt = doneAt
        self.acceptedGaps = acceptedGaps
        self.upstreamRef = upstreamRef
        self.projectID = projectID
        self.criteriaMovedOut = criteriaMovedOut
        self.translation = translation
        self.doneById = doneById
    }

    /// The counts, which is what a current server's read carries and an older one's does not: no
    /// card is drawn from a projection without them.
    public var counts: ProjectDoneCounts? { derivedDone?.counts }

    /// The main branch by name, which every sentence of these cards about where work landed says:
    /// main where the document names none.
    public var main: String { RunSettings.mainBranchName(upstreamRef) }

    /// The criterion a gap or an answer names — by its id or by its key, which the browser's
    /// `criterionForGap` reads the same.
    public func criterion(_ key: String) -> Criterion? {
        criteria.first { $0.id == key || $0.key == key }
    }
}

// MARK: - the words

public enum ProjectDone {
    /// The words of the done cards in one UI language, by the shared catalog's keys — the same keys
    /// `lib/projectDone.ts` (`projectDoneCopy`) draws them with.
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n = OrbitL10n(.en)) { self.l10n = l10n }

        func t(_ key: String, _ params: [String: OrbitL10n.Argument] = [:]) -> String { l10n.t(key, params) }

        public var staleHeading: String { t(OrbitL10n.Projects.doneRequestStaleHeading) }
        public var staleDetail: String { t(OrbitL10n.Projects.doneRequestStaleDetail) }
        public func staleLine(_ reason: String) -> String {
            t(OrbitL10n.Projects.doneRequestStaleLine, ["reason": .text(reason), "detail": .text(staleDetail)])
        }

        // The owner card, in `lib/projectDone.ts`'s order.
        public var declineHeading: String { declineHeading(by: nil) }
        public func declineHeading(by name: String?) -> String {
            l10n.decided(OrbitL10n.Projects.doneDeclineHeading, OrbitL10n.Projects.doneDeclineHeadingByMember, by: name)
        }
        public var declineHint: String { t(OrbitL10n.Projects.doneDeclineHint) }
        public var heading: String { t(OrbitL10n.Projects.doneCardHeading) }
        public var recordHeading: String { t(OrbitL10n.Projects.doneCardRecordHeading) }
        public var coordinatorCall: String { t(OrbitL10n.Projects.doneCardCoordinatorCall) }
        public var doneWhen: String { t(OrbitL10n.Projects.doneCardDoneWhen) }
        public var whatOrbitCantProve: String { t(OrbitL10n.Projects.doneCardWhatOrbitCantProve) }
        public var coordinatorChecked: String { t(OrbitL10n.Projects.doneCardCoordinatorChecked) }
        public var orbitChecked: String { t(OrbitL10n.Projects.doneCardOrbitChecked) }
        public var recordAsDone: String { t(OrbitL10n.Projects.doneCardRecord) }
        public var checkNoCriteria: String { t(OrbitL10n.Projects.doneCheckNoCriteria) }
        public func checkUnlanded(_ n: Int, main: String) -> String {
            t(OrbitL10n.Projects.doneCheckUnlanded, ["n": .text(String(n)), "main": .text(main)])
        }
        public func checkTasksRunning(_ count: Int) -> String {
            t(OrbitL10n.Projects.doneCheckTasksRunning, ["count": .number(count)])
        }
        public func checkOwnerItems(_ n: Int) -> String {
            t(OrbitL10n.Projects.doneCheckOwnerItems, ["n": .text(String(n))])
        }
        public func checkLandings(_ n: Int) -> String {
            t(OrbitL10n.Projects.doneCheckLandings, ["n": .text(String(n))])
        }
        public func checkDeferredLandings(_ n: Int) -> String {
            t(OrbitL10n.Projects.doneCheckDeferredLandings, ["n": .text(String(n))])
        }
        public var findingsAccepted: String { t(OrbitL10n.Projects.doneCardFindingsAccepted) }
        public var recordAsDoneAnyway: String { t(OrbitL10n.Projects.doneCardRecordAnyway) }
        public var notYet: String { t(OrbitL10n.Projects.doneCardNotYet) }
        public var missingBeforeDone: String { t(OrbitL10n.Projects.doneCardMissing) }
        public var notYetOptionalLabel: String { t(OrbitL10n.Projects.doneCardNotYetOptionalLabel) }
        public var notYetOptionalPlaceholder: String { t(OrbitL10n.Projects.doneCardNotYetOptionalPlaceholder) }
        public var notYetEscalatedHint: String { t(OrbitL10n.Projects.doneCardNotYetEscalatedHint) }
        public var keepProjectOpen: String { t(OrbitL10n.Projects.doneCardKeepOpen) }
        public var cancel: String { t(OrbitL10n.Common.cancel) }
        public func landOnMain(_ main: String) -> String {
            t(OrbitL10n.Projects.doneCardLandOnMain, ["main": .text(main)])
        }
        public var askCoordinatorLand: String { t(OrbitL10n.Projects.doneCardAskCoordinatorLand) }
        public var reviewAndAct: String { t(OrbitL10n.Projects.doneCardReviewAndAct) }
        public var escalatedMeta: String { t(OrbitL10n.Projects.doneCardEscalatedMeta) }
        public var ownerCheckMeta: String { t(OrbitL10n.Projects.doneCardOwnerCheckMeta) }
        public func checkOnProjectBranchGroup(_ criteria: String, main: String) -> String {
            t(OrbitL10n.Projects.doneCheckOnProjectBranchGroup, ["criteria": .text(criteria), "main": .text(main)])
        }
        public var checkOnProjectBranchNoMerge: String { t(OrbitL10n.Projects.doneCheckOnProjectBranchNoMerge) }
        public var receipt: String { receipt(by: nil) }
        public func receipt(by name: String?) -> String {
            l10n.decided(OrbitL10n.Projects.doneCardReceipt, OrbitL10n.Projects.doneCardReceiptByMember, by: name)
        }
        public var gapsAccepted: String { t(OrbitL10n.Projects.doneCardGapsAccepted) }
        public var seeWhatAccepted: String { seeWhatAccepted(by: nil) }
        public func seeWhatAccepted(by name: String?) -> String {
            l10n.decided(OrbitL10n.Projects.doneCardSeeAccepted, OrbitL10n.Projects.doneCardSeeAcceptedByMember, by: name)
        }
        public func derivedFrom(_ date: String, by name: String? = nil) -> String {
            l10n.decided(OrbitL10n.Projects.doneCardDerivedFrom, OrbitL10n.Projects.doneCardDerivedFromMember, by: name,
                         ["date": .text(date)])
        }
        public var derivedReopenHint: String { t(OrbitL10n.Projects.doneCardDerivedReopenHint) }
        public var reopenProject: String { t(OrbitL10n.Projects.doneCardReopen) }
        public var recordingExplanation: String { t(OrbitL10n.Projects.doneCardExplanation) }
        public var notYetHint: String { t(OrbitL10n.Projects.doneCardNotYetHint) }
        public var askedByCoordinator: String { t(OrbitL10n.Projects.doneCardAskedByCoordinator) }
        public var showAll: String { t(OrbitL10n.Sessions.approvalShowAll) }
        public func showAll(_ count: Int) -> String {
            t(OrbitL10n.Projects.doneCardShowAll, ["count": .text(String(count))])
        }
        public var showLess: String { t(OrbitL10n.Common.showLess) }
        public var sendToCoordinator: String { t(OrbitL10n.Projects.doneCardSendToCoordinator) }
        public var back: String { t(OrbitL10n.Common.back) }
        public var thisProjectIsDone: String { t(OrbitL10n.Projects.doneCardThisProjectIsDone) }

        // The Why-not-done card.
        public var whyHeading: String { t(OrbitL10n.Projects.doneWhyHeading) }
        public var waitingOnWork: String { t(OrbitL10n.Projects.doneWhyWaitingOnWork) }
        public var needsYourCall: String { t(OrbitL10n.Projects.doneWhyNeedsYourCall) }
        public func on(_ main: String) -> String { t(OrbitL10n.Projects.doneWhyOnMain, ["main": .text(main)]) }
        public var reviewDoneRequest: String { t(OrbitL10n.Projects.doneWhyReview) }
        public var coordinatorIsOnIt: String { t(OrbitL10n.Projects.doneWhyCoordinatorIsOnIt) }
        public var onProjectBranch: String { t(OrbitL10n.Projects.doneWhyOnProjectBranch) }
        public var mergedOutsideOrbit: String { t(OrbitL10n.Projects.doneWhyMergedOutsideOrbit) }
        public var nothingToLand: String { t(OrbitL10n.Projects.doneWhyNothingToLand) }
        public var askCoordinator: String { t(OrbitL10n.Projects.doneWhyAskCoordinator) }
        public func waitingDetail(_ main: String) -> String {
            t(OrbitL10n.Projects.doneWhyWaitingDetail, ["main": .text(main)])
        }
        public func needsCallDetail(_ main: String) -> String {
            t(OrbitL10n.Projects.doneWhyNeedsCallDetail, ["main": .text(main)])
        }
        public var notMetYet: String { t(OrbitL10n.Projects.doneWhyNotMetYet) }
        public var notMetDetail: String { t(OrbitL10n.Projects.doneWhyNotMetDetail) }
        public var notMet: String { t(OrbitL10n.Projects.doneWhyNotMet) }

        // Status, rows and the project page.
        public var recordedByYou: String { recordedByOwner(nil) }
        public func recordedByOwner(_ name: String?) -> String {
            l10n.decided(OrbitL10n.Projects.doneProjectRecordedByYou, OrbitL10n.Projects.doneProjectRecordedByMember, by: name)
        }
        public var recordedByOrbit: String { t(OrbitL10n.Projects.doneProjectRecordedByOrbit) }
        public var readyToClose: String { t(OrbitL10n.Projects.doneReadyToClose) }
        public var coordinatorAsked: String { t(OrbitL10n.Projects.doneProjectCoordinatorAsked) }
        public var gapsItCouldntProve: String { t(OrbitL10n.Projects.doneProjectGapsItCouldntProve) }
        public var notAskedYet: String { t(OrbitL10n.Projects.doneProjectNotAskedYet) }
        public var recordAsDoneRow: String { t(OrbitL10n.Projects.doneProjectRecordAsDoneRow) }

        // Words `projectDoneCopy` and the card spell inline.
        public var noRequestMeta: String { t(OrbitL10n.Projects.doneCardNoRequestMeta) }
        public func landedOn(_ main: String) -> String { t(OrbitL10n.Projects.doneLandedOnMain, ["main": .text(main)]) }
        public var provenance: String { t(OrbitL10n.Projects.doneFromOrbit) }
        public var noGaps: String { t(OrbitL10n.Projects.doneGapsNone) }
        public var notRecorded: String { t(OrbitL10n.Projects.doneNotRecorded) }
        public var notDeclined: String { t(OrbitL10n.Projects.doneNotDeclined) }
        public var notReopened: String { t(OrbitL10n.Projects.doneNotReopened) }
    }

    /// English, which the server-side words and the existing callers keep.
    public static let en = Words()

    public static var staleHeading: String { en.staleHeading }
    public static var staleDetail: String { en.staleDetail }
    public static func staleRequest(_ items: ProjectOpenItemsView?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard items?.doneRequest == nil, let stale = items?.latestDoneRequestSuperseded else { return nil }
        if let declined = items?.latestDoneRequestDecline, declined.declinedAt >= stale.supersededAt { return nil }
        return Words(l10n).staleLine(stale.reason.trimmingCharacters(in: CharacterSet(charactersIn: ". \n")))
    }

    // The English words, as the callers that draw no language and the tests read them.
    public static var declineHeading: String { en.declineHeading }
    public static var declineHint: String { en.declineHint }
    public static var heading: String { en.heading }
    public static var recordHeading: String { en.recordHeading }
    public static var coordinatorCall: String { en.coordinatorCall }
    public static var doneWhen: String { en.doneWhen }
    public static var whatOrbitCantProve: String { en.whatOrbitCantProve }
    public static var coordinatorChecked: String { en.coordinatorChecked }
    public static var orbitChecked: String { en.orbitChecked }
    public static var recordAsDone: String { en.recordAsDone }
    public static var checkNoCriteria: String { en.checkNoCriteria }
    public static var findingsAccepted: String { en.findingsAccepted }
    public static var recordAsDoneAnyway: String { en.recordAsDoneAnyway }
    public static var notYet: String { en.notYet }
    public static var missingBeforeDone: String { en.missingBeforeDone }
    public static var notYetOptionalLabel: String { en.notYetOptionalLabel }
    public static var notYetOptionalPlaceholder: String { en.notYetOptionalPlaceholder }
    public static var notYetEscalatedHint: String { en.notYetEscalatedHint }
    public static var keepProjectOpen: String { en.keepProjectOpen }
    public static var cancel: String { en.cancel }
    public static var askCoordinatorLand: String { en.askCoordinatorLand }
    public static var reviewAndAct: String { en.reviewAndAct }
    public static var escalatedMeta: String { en.escalatedMeta }
    public static var ownerCheckMeta: String { en.ownerCheckMeta }
    public static var checkOnProjectBranchNoMerge: String { en.checkOnProjectBranchNoMerge }

    public static func hasOnProjectBranchGap(_ gaps: [AcceptedGap]) -> Bool {
        gaps.contains { gap in
            if gap.reason == CriterionLandingReason.onProjectBranch.rawValue { return true }
            if case .object(let finding)? = gap.fields["finding"],
               finding["reason"]?.stringValue == CriterionLandingReason.onProjectBranch.rawValue {
                return true
            }
            return false
        }
    }

    public static var receipt: String { en.receipt }
    public static var gapsAccepted: String { en.gapsAccepted }
    public static var seeWhatAccepted: String { en.seeWhatAccepted }
    public static var derivedReopenHint: String { en.derivedReopenHint }
    /// "From the criteria you confirmed on Oct 1. Not right? Reopen it."
    public static func derivedLine(_ confirmedAt: String?, timeZone: TimeZone = .current,
                                   l10n: OrbitL10n = OrbitL10n(.en), confirmedById: String? = nil,
                                   reader: TeamAccounts.Reader? = nil) -> String? {
        let words = Words(l10n), name = reader?.decidedBy(confirmedById, l10n: l10n)
        return date(confirmedAt, timeZone: timeZone, l10n: l10n)
            .map { "\(words.derivedFrom($0, by: name)) \(words.derivedReopenHint)" }
    }
    public static var reopenProject: String { en.reopenProject }
    public static var recordingExplanation: String { en.recordingExplanation }
    public static var notYetHint: String { en.notYetHint }
    public static var askedByCoordinator: String { en.askedByCoordinator }
    public static var showAll: String { en.showAll }
    public static var showLess: String { en.showLess }
    public static var sendToCoordinator: String { en.sendToCoordinator }
    public static var back: String { en.back }
    public static var thisProjectIsDone: String { en.thisProjectIsDone }

    // The Why-not-done card.
    public static var whyHeading: String { en.whyHeading }
    public static var waitingOnWork: String { en.waitingOnWork }
    public static var needsYourCall: String { en.needsYourCall }
    /// "on main".
    public static var onMain: String { en.on(RunSettings.defaultMainBranch) }
    /// `whyNotDoneOn` — the same, said of the project's main branch by name (`ProjectDoneSubject.main`).
    public static func on(_ main: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String { Words(l10n).on(main) }
    public static var reviewDoneRequest: String { en.reviewDoneRequest }
    public static var coordinatorIsOnIt: String { en.coordinatorIsOnIt }
    public static var onProjectBranch: String { en.onProjectBranch }
    public static var mergedOutsideOrbit: String { en.mergedOutsideOrbit }
    public static var nothingToLand: String { en.nothingToLand }
    public static var askCoordinator: String { en.askCoordinator }
    public static var waitingDetail: String { en.waitingDetail(RunSettings.defaultMainBranch) }
    public static var needsCallDetail: String { en.needsCallDetail(RunSettings.defaultMainBranch) }
    /// `whyNotDoneWaitingDetail` and `whyNotDoneNeedsCallDetail` — the two above, said of the
    /// project's main branch by name.
    public static func waitingDetail(_ main: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        Words(l10n).waitingDetail(main)
    }
    public static func needsCallDetail(_ main: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        Words(l10n).needsCallDetail(main)
    }
    public static var notMetYet: String { en.notMetYet }
    public static var notMetDetail: String { en.notMetDetail }
    public static var notMet: String { en.notMet }

    // Status, rows and the project page.
    public static var recordedByYou: String { en.recordedByYou }
    public static var recordedByOrbit: String { en.recordedByOrbit }
    public static var readyToClose: String { en.readyToClose }
    public static var coordinatorAsked: String { en.coordinatorAsked }
    public static var gapsItCouldntProve: String { en.gapsItCouldntProve }
    public static var notAskedYet: String { en.notAskedYet }
    public static var recordAsDoneRow: String { en.recordAsDoneRow }
    public static var noRequestMeta: String { en.noRequestMeta }
    /// "landed on main".
    public static var landedOnMain: String { en.landedOn(RunSettings.defaultMainBranch) }
    /// `landedOn` — the same, said of the project's main branch by name.
    public static func landedOn(_ main: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String { Words(l10n).landedOn(main) }
    /// The card's provenance badge (`FROM ORBIT`).
    public static var provenance: String { en.provenance }
    public static var noGaps: String { en.noGaps }
    public static var notRecorded: String { en.notRecorded }
    public static var notDeclined: String { en.notDeclined }
    public static var notReopened: String { en.notReopened }

    // MARK: the counts, in words

    /// The order the reasons are said in (`REASON_ORDER`).
    public static let reasonOrder: [CriterionLandingReason] = [
        .inFlight, .onProjectBranch, .noReceipt, .noBranch, .nothingToLand, .codeless,
    ]

    /// A reason as a tally says it (`REASON_LABELS`).
    public static func reasonLabel(_ reason: CriterionLandingReason) -> String {
        reasonPart(reason, count: nil, l10n: OrbitL10n(.en))
    }

    /// "1 in flight", "2 nothing to land": a reason counted, in the catalog's words. With no count,
    /// the reason alone (the English tallies' lower-case label).
    static func reasonPart(_ reason: CriterionLandingReason, count: Int?, l10n: OrbitL10n) -> String {
        let key: String
        switch reason {
        case .inFlight:        key = OrbitL10n.Projects.doneCountInFlight
        case .onProjectBranch: key = OrbitL10n.Projects.doneCountOnProjectBranch
        case .nothingToLand:   key = OrbitL10n.Projects.doneCountNothingToLand
        case .noReceipt:       key = OrbitL10n.Projects.doneCountMergedOutside
        case .noBranch:        key = OrbitL10n.Projects.doneCountNoBranch
        case .codeless:        key = OrbitL10n.Projects.doneCountNoCode
        case .unknown:         return count.map { "\($0) \(reason.rawValue)" } ?? reason.rawValue
        }
        guard let count else {
            return l10n.t(key, ["count": .text("")]).trimmingCharacters(in: .whitespaces)
        }
        return l10n.t(key, ["count": .text(String(count))])
    }

    /// Each reason any criterion carries, in order: "1 in flight · 1 nothing to land".
    static func reasonParts(_ counts: ProjectDoneCounts, l10n: OrbitL10n = OrbitL10n(.en)) -> [String] {
        reasonParts(counts.count, l10n: l10n)
    }

    /// The same, counted by `counted`.
    static func reasonParts(_ counted: (CriterionLandingReason) -> Int, l10n: OrbitL10n = OrbitL10n(.en)) -> [String] {
        reasonOrder.compactMap { reason in
            let count = counted(reason)
            return count > 0 ? reasonPart(reason, count: count, l10n: l10n) : nil
        }
    }

    /// CODELESS says the same thing to a reader as a zero-commit task: there is nothing to land.
    /// NO_BRANCH is not counted: work that ran without a branch may have changed code, and Orbit
    /// cannot see whether it reached main.
    static func nothingToLandCount(_ counts: ProjectDoneCounts) -> Int {
        counts.count(.nothingToLand) + counts.count(.codeless)
    }

    private static func count(_ key: String, _ count: Int, _ l10n: OrbitL10n, main: String? = nil) -> String {
        var params: [String: OrbitL10n.Argument] = ["count": .text(String(count))]
        if let main { params["main"] = .text(main) }
        return l10n.t(key, params)
    }

    /// `projectDoneTally`: "2 criteria · 2 met · 1 landed on main · 1 nothing to land". The tallies
    /// say where work landed on `main`, the project's main branch by name.
    public static func tally(_ counts: ProjectDoneCounts?,
                             main: String = RunSettings.defaultMainBranch,
                             l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let counts else { return "" }
        let notMetCount = notMetCount(counts)
        return ([count(OrbitL10n.Projects.doneCountCriteria, counts.criteria, l10n),
                 count(OrbitL10n.Projects.doneCountMet, counts.met, l10n),
                 count(OrbitL10n.Projects.doneCountLandedOn, counts.onMain, l10n, main: main)]
                + reasonParts(counts, l10n: l10n)
                + (notMetCount > 0 ? [count(OrbitL10n.Projects.doneCountNotMet, notMetCount, l10n)] : []))
            .joined(separator: " · ")
    }

    /// The criteria their work has not met, counted apart: `counts.byReason` and `onMain` tally met
    /// criteria only, so an unmet one is never said by its landing lane. Web's `notMetCount`.
    static func notMetCount(_ counts: ProjectDoneCounts) -> Int {
        max(0, counts.criteria - counts.met)
    }

    /// The tally the page's Record as done confirmation says (G1/G2): the Done tally — unmet
    /// criteria counted apart as "N not met", never by their landing reason — read off the done
    /// read's counts. With no counts (an older server) it counts the criteria themselves the same way.
    public static func recordAsDoneTally(_ document: ProjectDocument?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let main = RunSettings.mainBranchName(document?.integration?.upstreamRef)
        if let counts = document?.derivedDone?.counts {
            return tally(counts, main: main, l10n: l10n)
        }
        let criteria = document?.acceptanceCriteriaItems ?? []
        let met = criteria.filter { $0.satisfied == true }.count
        let unmet = criteria.count - met
        return ([count(OrbitL10n.Projects.doneCountCriteria, criteria.count, l10n),
                 count(OrbitL10n.Projects.doneCountMet, met, l10n)]
                + (unmet > 0 ? [count(OrbitL10n.Projects.doneCountNotMet, unmet, l10n)] : [])).joined(separator: " · ")
    }

    /// `projectDoneCardTally` — the request card's counts; its head already says how many criteria
    /// there are. The branchless and nothing-to-land parts are said only when some criterion carries them, and the
    /// criteria waiting for a confirmation are counted last.
    public static func cardTally(_ counts: ProjectDoneCounts?,
                                 main: String = RunSettings.defaultMainBranch,
                                 waitingConfirmation: Int = 0,
                                 l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let counts else { return "" }
        let waitPart = waitingConfirmation > 0 ? [Words(l10n).cardWaitConfirmation(waitingConfirmation)] : []
        let onProjectBranch = counts.count(.onProjectBranch)
        let noBranch = counts.count(.noBranch)
        let nothing = nothingToLandCount(counts)
        // The unmet criteria, apart from any landing reason; those waiting for a confirmation are
        // said by their own part, so none is counted twice.
        let unmet = max(0, notMetCount(counts) - waitingConfirmation)
        var parts = [count(OrbitL10n.Projects.doneCountMet, counts.met, l10n),
                     count(OrbitL10n.Projects.doneCountLandedOn, counts.onMain, l10n, main: main)]
        if onProjectBranch > 0 { parts.append(reasonPart(.onProjectBranch, count: onProjectBranch, l10n: l10n)) }
        if noBranch > 0 { parts.append(reasonPart(.noBranch, count: noBranch, l10n: l10n)) }
        if nothing > 0 { parts.append(reasonPart(.nothingToLand, count: nothing, l10n: l10n)) }
        if unmet > 0 { parts.append(count(OrbitL10n.Projects.doneCountNotMet, unmet, l10n)) }
        parts.append(contentsOf: waitPart)
        return parts.joined(separator: " · ")
    }

    /// `projectDoneReceiptTally` — the receipt's: how many were met, then the same three.
    public static func receiptTally(_ counts: ProjectDoneCounts?, acceptedGaps: Int,
                                    main: String = RunSettings.defaultMainBranch,
                                    l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let gaps = count(OrbitL10n.Projects.doneCountGapsAccepted, acceptedGaps, l10n)
        guard let counts else { return gaps }
        return [count(OrbitL10n.Projects.doneCountCriteriaMet, counts.criteria, l10n),
                count(OrbitL10n.Projects.doneCountLandedOn, counts.onMain, l10n, main: main),
                count(OrbitL10n.Projects.doneCountNothingToLand, nothingToLandCount(counts), l10n), gaps]
            .joined(separator: " · ")
    }

    /// `projectWhyNotDoneTally` — the criteria, then where each one stands, in parts that add up to
    /// them: a met criterion where its work is (the shorter "on main", or its reason), an unmet one
    /// as not met and never by its landing lane. Read off the criteria's own answers, never tasks:
    /// "8 criteria · 2 on main · 6 not met".
    public static func whyNotDoneTally(_ derivedDone: ProjectDerivedDone?,
                                       main: String = RunSettings.defaultMainBranch,
                                       l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let derivedDone else { return "" }
        let met = derivedDone.criteria.filter(\.satisfied)
        let notMetCount = derivedDone.criteria.count - met.count
        var parts = [count(OrbitL10n.Projects.doneCountCriteria, derivedDone.criteria.count, l10n),
                     count(OrbitL10n.Projects.doneCountOn, met.filter { $0.landingReason == nil }.count, l10n, main: main)]
        parts += reasonParts({ reason in met.filter { $0.landingReason == reason }.count }, l10n: l10n)
        if notMetCount > 0 { parts.append(count(OrbitL10n.Projects.doneCountNotMet, notMetCount, l10n)) }
        return parts.joined(separator: " · ")
    }

    /// `landingReasonLabel` — one criterion's reason, as a row says it. Nil is on `main`, the
    /// project's main branch by name.
    public static func landingReasonLabel(_ reason: CriterionLandingReason?,
                                          main: String = RunSettings.defaultMainBranch,
                                          l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let words = Words(l10n)
        switch reason {
        case .inFlight?:        return words.t(OrbitL10n.Projects.doneLandingInFlight)
        case .onProjectBranch?: return words.onProjectBranch
        case .noReceipt?:       return words.mergedOutsideOrbit
        case .nothingToLand?:   return words.nothingToLand
        case .noBranch?:        return words.landingRanWithoutBranch
        case .codeless?:        return words.landingNoCodeToLand
        default:                return words.t(OrbitL10n.Projects.doneLandingLandedOn, ["main": .text(main)])
        }
    }

    /// `isWaitingOnWork`.
    public static func isWaitingOnWork(_ reason: CriterionLandingReason?) -> Bool {
        reason == .inFlight || reason == .onProjectBranch
    }

    /// `isNeedsYourCall`.
    public static func isNeedsYourCall(_ reason: CriterionLandingReason?) -> Bool {
        reason == .noReceipt
    }

    /// `doneProvenance` — who recorded it: "recorded by you · 2 gaps accepted", or Orbit.
    public static func provenance(doneBy: ProjectDoneBy?, acceptedGaps: Int,
                                  l10n: OrbitL10n = OrbitL10n(.en), doneById: String? = nil,
                                  reader: TeamAccounts.Reader? = nil) -> String {
        let words = Words(l10n)
        return doneBy == .owner
            ? "\(words.recordedByOwner(reader?.decidedBy(doneById, l10n: l10n))) · \(count(OrbitL10n.Projects.doneCountGapsAccepted, acceptedGaps, l10n))"
            : words.recordedByOrbit
    }

    // MARK: dates, the browser's way

    /// `formatDoneDate` — "Oct 1", in the reader's own time zone.
    /// In another language, the date in that language's own order.
    public static func date(_ iso: String?, timeZone: TimeZone = .current,
                            l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let iso, let date = RelativeTime.parse(iso) else { return nil }
        return l10n.formatDate(date, template: "MMMd", timeZone: timeZone)
    }

    /// `formatDoneDateTime` — "Oct 1, 01:40".
    public static func dateTime(_ iso: String?, timeZone: TimeZone = .current,
                                l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let iso, let date = RelativeTime.parse(iso) else { return nil }
        return "\(l10n.formatDate(date, template: "MMMd", timeZone: timeZone)), \(l10n.formatDate(date, template: "Hm", timeZone: timeZone))"
    }

    // MARK: the owner card

    /// "Done when · 7 criteria" (the browser says criteria for any count).
    public static func doneWhenHead(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.doneWhenHead, ["count": .text(String(count))])
    }

    /// "What Orbit can’t prove · 2".
    public static func gapsHead(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.doneGapsHead, ["count": .text(String(count))])
    }

    /// "Show all 7".
    public static func showAll(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        Words(l10n).showAll(count)
    }

    /// How long the coordinator's request has waited, from its own `waitingSince`: "waiting 25m"
    /// (`doneRequestWaiting`, in `formatSpan`'s words — `RelativeTime.span`). Nil for an instant
    /// this build cannot read.
    public static func requestWaiting(_ waitingSince: String?, now: Date = Date(),
                                      l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let waitingSince, let at = RelativeTime.parse(waitingSince) else { return nil }
        let span = l10n.spanWords(RelativeTime.span(now.timeIntervalSince(at)))
        return l10n.t(OrbitL10n.Projects.doneWaiting, ["span": .text(span)])
    }

    /// The card's meta line: which project, and who asked and how long it has waited — or that
    /// Orbit escalated it / owner opened close-out check.
    public static func meta(projectTitle: String, asked: Bool, waiting: String?,
                            escalated: Bool = false, ownerInitiated: Bool = false,
                            l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let words = Words(l10n)
        guard asked else {
            let tail = escalated ? words.escalatedMeta : ownerInitiated ? words.ownerCheckMeta : words.noRequestMeta
            return "\(projectTitle) · \(tail)"
        }
        return ([projectTitle, words.askedByCoordinator] + [waiting].compactMap { $0 }).joined(separator: " · ")
    }

    /// What the record press says: anyway while some criterion is not met — and, owner-initiated,
    /// while the check found something or has not answered; with every criterion met and nothing
    /// found, it is plainly Record as done (board 02 ⑤ H).
    public static func recordLabel(_ counts: ProjectDoneCounts?, asked: Bool = true,
                                   check: ProjectDoneCheck? = nil, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let words = Words(l10n)
        if let counts, counts.met < counts.criteria { return words.recordAsDoneAnyway }
        if !asked, counts == nil || check == nil || check?.findings.isEmpty == false { return words.recordAsDoneAnyway }
        return words.recordAsDone
    }

    /// One criterion's line in Done when's list: "met · Landed on main" — on `main`, the project's
    /// main branch by name.
    public static func criterionState(_ criterion: ProjectDoneCriterion,
                                      main: String = RunSettings.defaultMainBranch,
                                      l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let met = l10n.t(criterion.satisfied ? OrbitL10n.Projects.doneRowMet : OrbitL10n.Projects.doneRowNotMet)
        return "\(met) · \(landingReasonLabel(criterion.landingReason, main: main, l10n: l10n))"
    }

    /// What the coordinator checked for a gap, and where the evidence is: "main contains the release
    /// files · evidence run-42".
    public static func checkedLine(_ gap: AcceptedGap, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let checked = gap.coordinatorChecked else { return nil }
        let refs = gap.evidenceRefs
        return refs.isEmpty ? checked
            : "\(checked) · \(l10n.t(OrbitL10n.Projects.doneGapEvidence, ["refs": .text(refs.joined(separator: ", "))]))"
    }

    /// The gaps the card shows: the request's. A card nobody asked for carries none — it shows the
    /// server's done check instead (`ProjectDoneCheck`), as the web card does since it dropped
    /// `syntheticDoneGaps`.
    public static func gaps(_ subject: ProjectDoneSubject, request: DoneRequest?) -> [AcceptedGap] {
        request?.gaps ?? []
    }

    /// The Orbit checked line (`orbitCheckedText`): whether every criterion is met, what is running,
    /// what is open, and when the owner confirmed the criteria.
    public static func orbitCheckedLine(counts: ProjectDoneCounts?, confirmedAt: String?,
                                        openItems: Int, running: Int,
                                        timeZone: TimeZone = .current,
                                        l10n: OrbitL10n = OrbitL10n(.en), confirmedById: String? = nil,
                                        reader: TeamAccounts.Reader? = nil) -> String {
        let allMet = counts.map { $0.met == $0.criteria } ?? false
        let lead = allMet
            ? l10n.t(OrbitL10n.Projects.doneOrbitLeadAll)
            : l10n.t(OrbitL10n.Projects.doneOrbitLeadSome,
                     ["met": .text(String(counts?.met ?? 0)), "total": .text(String(counts?.criteria ?? 0))])
        var parts = [lead,
                     l10n.t(OrbitL10n.Projects.doneOrbitItemsRunning, ["count": .number(running)]),
                     l10n.t(OrbitL10n.Projects.doneOrbitOpenItems, ["count": .number(openItems)])]
        if let on = date(confirmedAt, timeZone: timeZone, l10n: l10n) {
            parts.append(l10n.decided(OrbitL10n.Projects.doneOrbitConfirmedOn, OrbitL10n.Projects.doneOrbitConfirmedOnByMember,
                                      by: reader?.decidedBy(confirmedById, l10n: l10n), ["date": .text(on)]))
        }
        return l10n.t(OrbitL10n.Projects.doneOrbitCheckedLine, ["parts": .text(parts.joined(separator: " · "))])
    }

    /// How many items the Orbit checked line counts as open (the browser's
    /// `orbitCheckedOpenItemCount`): every row the open-items read holds — the owner's, the
    /// coordinator's, and the START_REQUEST kept beside the groups — except the DONE_REQUEST the card
    /// is itself reviewing, which is the read's own `doneRequest`. Without one (the owner opened the
    /// card) nothing is left out. The close check refuses a request while any other item is open, so
    /// a card the coordinator asked for says "no open items", as the mock does.
    public static func openItemsCount(_ items: ProjectOpenItemsView?) -> Int {
        guard let items else { return 0 }
        let reviewing = items.doneRequest?.itemId
        return (items.needsYou + items.withCoordinator + [items.startRequest].compactMap { $0 })
            .filter { reviewing == nil || $0.itemId != reviewing }
            .count
    }

    /// How many criteria are still landing, met or not — what the Orbit checked line calls running.
    /// Read off the criteria, since `counts.byReason` tallies met criteria only (web's
    /// `criteriaInFlightCount`).
    public static func runningCount(_ subject: ProjectDoneSubject) -> Int {
        criteriaInFlightCount(subject.derivedDone)
    }

    public static func criteriaInFlightCount(_ derivedDone: ProjectDerivedDone?) -> Int {
        derivedDone?.criteria.filter { $0.landingReason == .inFlight }.count ?? 0
    }

    // MARK: the receipt

    /// Whether the project is recorded done right now, which is when the card is its receipt: its
    /// status says DONE — by whoever recorded it — or a press here has just recorded it and the read
    /// has not caught up. Not who recorded it once: `doneBy` outlives a reopen, and a project
    /// reopened since is asked again, not shown a receipt (the coordinator's ruling, 2026-10-06).
    public static func recorded(_ subject: ProjectDoneSubject, record: ProjectDoneRecord?) -> Bool {
        subject.status == "DONE" || record != nil
    }

    /// Whether the owner recorded it — what the receipt line says it in.
    public static func ownerRecorded(_ subject: ProjectDoneSubject, record: ProjectDoneRecord?) -> Bool {
        record != nil || subject.doneBy == .owner
    }

    /// Who recorded it, for the receipt's sentences: nil where the reader did — a press here is theirs.
    public static func recorder(_ subject: ProjectDoneSubject, record: ProjectDoneRecord?, reader: TeamAccounts.Reader?,
                                l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        record != nil ? nil : reader?.decidedBy(subject.doneById, l10n: l10n)
    }

    /// The gaps the record accepted.
    public static func accepted(_ subject: ProjectDoneSubject, record: ProjectDoneRecord?) -> [AcceptedGap] {
        record?.acceptedGaps ?? subject.acceptedGaps
    }

    /// The receipt's meta: "Project · recorded by you · 2 gaps accepted · Oct 1".
    public static func receiptMeta(_ subject: ProjectDoneSubject, record: ProjectDoneRecord?,
                                   timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en),
                                   reader: TeamAccounts.Reader? = nil) -> String {
        let words = provenance(doneBy: record?.doneBy ?? subject.doneBy,
                               acceptedGaps: accepted(subject, record: record).count, l10n: l10n,
                               doneById: subject.doneById, reader: record == nil ? reader : nil)
        let on = date(record?.doneAt ?? subject.doneAt, timeZone: timeZone, l10n: l10n)
        return "\(subject.title) · \(words)" + (on.map { " · \($0)" } ?? "")
    }

    /// The receipt's own line: "You recorded this project done · Oct 1, 01:40", or Orbit's.
    public static func receiptLine(_ subject: ProjectDoneSubject, record: ProjectDoneRecord?,
                                   timeZone: TimeZone = .current, l10n: OrbitL10n = OrbitL10n(.en),
                                   reader: TeamAccounts.Reader? = nil) -> String {
        let words = Words(l10n)
        guard ownerRecorded(subject, record: record) else {
            return "\(words.thisProjectIsDone) · \(words.recordedByOrbit)"
        }
        let at = dateTime(record?.doneAt ?? subject.doneAt, timeZone: timeZone, l10n: l10n)
        return words.receipt(by: recorder(subject, record: record, reader: reader, l10n: l10n)) + (at.map { " · \($0)" } ?? "")
    }

    /// The receipt's tally.
    public static func receiptTally(_ subject: ProjectDoneSubject, record: ProjectDoneRecord?,
                                    l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        receiptTally(subject.counts, acceptedGaps: accepted(subject, record: record).count, main: subject.main,
                     l10n: l10n)
    }

    // MARK: the press

    /// The body a press sends: the request it answers, the seal — the request's own, or the one
    /// standing now when nobody asked — and the gaps the card showed.
    public static func body(subject: ProjectDoneSubject, requestID: String?, request: DoneRequest?,
                            currentDigest: String?) -> ProjectDoneRequestBody? {
        guard let digest = request?.criteriaDigest ?? currentDigest else { return nil }
        return ProjectDoneRequestBody(requestId: requestID, criteriaDigest: digest,
                                      acceptedGaps: request?.gaps ?? [])
    }

    /// The note "Not yet…" sends, or nil while there is nothing in it.
    public static func declineNote(_ text: String) -> String? {
        let note = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return note.isEmpty ? nil : note
    }

    // MARK: whether it is asked

    /// The request this project is asked about right now: its open `DONE_REQUEST`, with a request
    /// this build can read, while the project is OPEN. Nil otherwise — including while the read has
    /// not answered, which is not a request.
    public static func live(openItems: ProjectOpenItemsView?, status: String?) -> ProjectOpenItemRow? {
        guard status == "OPEN", let row = openItems?.doneRequest, row.doneRequest != nil else { return nil }
        return row
    }

    /// The request's row on the project page: who asked, and how many gaps it could not prove —
    /// "The coordinator asked · 2 gaps it couldn’t prove".
    public static func requestRowDetail(_ row: ProjectOpenItemRow, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let request = row.doneRequest else { return row.detailLine }
        let words = Words(l10n)
        return "\(words.coordinatorAsked) · \(request.gaps.count) \(words.gapsItCouldntProve)"
    }

    /// What the done row in a project's Open items is: the coordinator's request, the owner's own
    /// Record as done…, or nothing. The owner's own row needs a current server's projection (its
    /// counts) — on an older one the page keeps the status door it had — and the open-items read to
    /// have answered: a request still on its way is not a project nobody asked about.
    public enum PageRow: Equatable, Sendable {
        case asked(ProjectOpenItemRow)
        case own

        /// The coordinator's request, when the row is one — what Open items counts as needing you.
        public var request: ProjectOpenItemRow? {
            if case .asked(let row) = self { return row }
            return nil
        }
    }

    public static func pageRow(status: ProjectStatus, derivedDone: ProjectDerivedDone?,
                               openItems: ProjectOpenItemsView?) -> PageRow? {
        guard status == .open, derivedDone?.counts != nil, let openItems else { return nil }
        if let row = openItems.doneRequest, row.doneRequest != nil { return .asked(row) }
        return .own
    }

    /// Whether the page says Ready to close beside the status: an OPEN project its coordinator has
    /// asked to have recorded done.
    public static func readyToClose(status: ProjectStatus, openItems: ProjectOpenItemsView?) -> Bool {
        live(openItems: openItems, status: status.rawValue) != nil
    }

    // MARK: which card a coordinator conversation draws

    /// The one closing card a coordinator conversation draws for its project — web's
    /// `SessionProjectSettlementCard`, read off the same reads.
    public enum Slot: Equatable, Sendable {
        /// Nothing: not this project's coordinator, a read that has not answered, a server whose
        /// projection carries no counts, a project nobody has asked about and nothing has
        /// recorded — or a DONE Orbit recorded itself, whose ending is the project page's card
        /// and not this conversation's (the owner's ruling of 2026-10-25).
        case none
        /// "Is this project done?" — asked by the request named (nil when the owner is reminded
        /// without one) — or, once it is recorded, its receipt.
        case done(requestID: String?)
    }

    /// THE CONVERSATION DRAWS ONE QUESTION, AND IT IS THE OWNER'S
    /// ----------------------------------------------------------
    /// Until 2026-10-07 this answered `.notDone` for a project that LOOKS finished as well — OPEN
    /// and started, every stated criterion met by its work, no task IN_PROGRESS, and a projection
    /// that does not call it done. The owner's ruling of 2026-10-07 04:20Z took "Why is this
    /// project not done?" out of the conversation altogether: closing a project is driven by the
    /// coordinator's request, and a project nobody has asked about and nothing has recorded draws
    /// NOTHING here — no card, no press, no fallback. The gaps that card listed, and the entry
    /// points that acted on them, are the project page's Open items row and the Needs you hint.
    /// The browser draws nothing in the same state, and draws nothing for a read without counts
    /// either — what this guard has always answered for both.
    ///
    /// Until 2026-10-25 one state of that card stayed here: a DONE Orbit recorded itself was drawn
    /// as its TERMINAL state, "This project is done · recorded by Orbit". The owner's ruling of
    /// that day took it out of the conversation too — the project's ending is drawn once, on its
    /// sessions page where the progress card was (`SessionProjectPage`) — so the slot has no such
    /// case, and the browser's `SessionProjectSettlementCard` returns nothing for it as well.
    ///
    /// `ProjectNotDoneCard` keeps the card's whole body, as the browser keeps
    /// `ProjectWhyNotDoneCard`'s: only its settled branch is drawn, and only on the project page.
    public static func slot(subject: ProjectDoneSubject?, request: ProjectOpenItemRow?,
                            waitingKind: SessionWaitingKind?, record: ProjectDoneRecord?,
                            recordAsDone: Bool = false) -> Slot {
        guard let subject, subject.counts != nil else { return .none }
        // Asked, reminded, or just recorded here: the owner's card, or the receipt it turned into.
        if request != nil || waitingKind == .recordAsDone || recordAsDone || record != nil {
            return .done(requestID: request?.itemId)
        }
        // DONE, read off the document so that it survives a reload: the owner's record keeps its
        // receipt. A DONE Orbit recorded itself draws nothing here.
        if subject.status == "DONE", subject.doneBy == .owner { return .done(requestID: nil) }
        return .none
    }

    // MARK: the Why-not-done card

    /// The card's two groups, read off each criterion's own answer: what is still work, and what
    /// only the owner can call (`ProjectWhyNotDoneCard`).
    public struct WhyNotDone: Equatable, Sendable {
        /// What the card's button is.
        public enum Action: Equatable, Sendable {
            /// The coordinator asked: open "Is this project done?".
            case review
            /// Nobody has the work: hand the card's facts to the coordinator.
            case askCoordinator
        }

        /// Unmet criteria, and met ones whose work is still on its way to main.
        public let waiting: [ProjectDoneCriterion]
        /// Met criteria Orbit saw no merge for.
        public let needsCall: [ProjectDoneCriterion]
        /// Whether somebody is already on the work: a landing in flight, or the coordinator holding
        /// open items.
        public let coordinatorOnIt: Bool
        /// Whether the coordinator has asked to record the project done.
        public let requested: Bool

        public init(subject: ProjectDoneSubject, withCoordinator: Int, requested: Bool) {
            let criteria = subject.derivedDone?.criteria ?? []
            // An unmet criterion is still work even when its landing says CODELESS or
            // NOTHING_TO_LAND: those are outcomes only once the criterion itself is met.
            waiting = criteria.filter { !$0.satisfied || ProjectDone.isWaitingOnWork($0.landingReason) }
            needsCall = criteria.filter { $0.satisfied && ProjectDone.isNeedsYourCall($0.landingReason) }
            // An in-flight landing already has an owner in the integration lane.
            let onlyInFlight = !waiting.isEmpty && waiting.allSatisfy { $0.landingReason == .inFlight }
            coordinatorOnIt = onlyInFlight || withCoordinator > 0
            self.requested = requested
        }

        public var hasGaps: Bool { !waiting.isEmpty || !needsCall.isEmpty }

        /// Whether the card is the settled one: the project is DONE — whatever its criteria still
        /// say, nothing is left to ask "why not" — or no gap is left and the projection says done.
        public func settled(_ subject: ProjectDoneSubject) -> Bool {
            subject.status == "DONE" || (!hasGaps && subject.derivedDone?.done == true)
        }

        /// The one button: Review while asked, Ask the coordinator while work has nobody on it.
        public var action: Action? {
            if requested { return .review }
            if !waiting.isEmpty && !coordinatorOnIt { return .askCoordinator }
            return nil
        }

        /// Whether the actions row says who has the work instead.
        public var saysCoordinatorIsOnIt: Bool { !waiting.isEmpty && coordinatorOnIt }
    }

    /// The Needs your call group's aside: "the coordinator asked · waiting 25m".
    public static func askedAside(waiting: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        ([Words(l10n).coordinatorAsked.lowercased()] + [waiting].compactMap { $0 }).joined(separator: " · ")
    }

    /// One Why-not-done row's state: the landing reason of a met criterion, and "Not met yet" for
    /// one whose work has not met it — not its landing lane, which for unfinished work describes
    /// nothing that happened (no receipt, no code to land).
    public static func rowState(_ criterion: ProjectDoneCriterion,
                                main: String = RunSettings.defaultMainBranch,
                                l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        criterion.satisfied ? landingReasonLabel(criterion.landingReason, main: main, l10n: l10n) : Words(l10n).notMetYet
    }

    /// …and its detail, by the group it is in — where its work goes, or what the coordinator checked,
    /// of `main`, the project's main branch by name.
    public static func rowDetail(_ criterion: ProjectDoneCriterion, waitingOnWork: Bool,
                                 main: String = RunSettings.defaultMainBranch,
                                 l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let words = Words(l10n)
        guard criterion.satisfied else { return words.notMetDetail }
        return waitingOnWork ? words.waitingDetail(main) : words.needsCallDetail(main)
    }

    /// The settled card's badge: who recorded it.
    public static func settledBadge(_ doneBy: ProjectDoneBy?, l10n: OrbitL10n = OrbitL10n(.en), doneById: String? = nil,
                                    reader: TeamAccounts.Reader? = nil) -> String {
        doneBy == .owner ? Words(l10n).recordedByOwner(reader?.decidedBy(doneById, l10n: l10n)) : Words(l10n).recordedByOrbit
    }

    // MARK: Ask the coordinator to handle it

    /// The rule the projection holds the project to (`SETTLEMENT_RULE` in `ProjectSettlementCard.tsx`).
    public static var settlementRule: String { settlementRule(OrbitL10n(.en)) }
    public static func settlementRule(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.settleRule) }

    /// `settlementExplains`: the rule, and how many of its clauses do not hold.
    public static func settlementExplains(_ withheld: [String], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.settleExplains,
               ["count": .number(withheld.count), "rule": .text(settlementRule(l10n))])
    }

    /// `settlementCriterionFacts`: "Settled · No receipt".
    public static func settlementCriterionFacts(_ criterion: ProjectDoneCriterion,
                                                l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let settlement = l10n.t(criterion.satisfied ? OrbitL10n.Projects.settleFactSettled
                                                    : OrbitL10n.Projects.settleFactNotSettled)
        let landing: String
        switch criterion.landing {
        case "LANDED":              landing = l10n.t(OrbitL10n.Projects.settleFactLanded)
        case "ON_INTEGRATION_LINE": landing = l10n.t(OrbitL10n.Projects.settleFactOnLine)
        default:                    landing = l10n.t(OrbitL10n.Projects.settleFactNoReceipt)
        }
        return "\(settlement) · \(landing)"
    }

    /// `settlementClearsIt`: what would clear a clause, where there is a sentence for it.
    public static func settlementClearsIt(_ clause: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        switch clause {
        case "NO_CRITERIA_STATED": return l10n.t(OrbitL10n.Projects.settleClearsNoCriteria)
        case "CRITERION_UNSATISFIED": return l10n.t(OrbitL10n.Projects.settleClearsUnsatisfied)
        case "CRITERION_UNLANDED": return l10n.t(OrbitL10n.Projects.settleClearsUnlanded)
        default: return nil
        }
    }

    /// `projectSettlementContext`: the card's own facts, as the one turn "Ask the coordinator to
    /// handle it" sends — the blocked criteria, what each is waiting on, and what would clear them.
    public static func settlementContext(_ subject: ProjectDoneSubject) -> String {
        let projection = subject.derivedDone
        let items = subject.criteria.sorted { $0.ordinal < $1.ordinal }.map { "\($0.ordinal). \($0.text)" }
        let blocked: [String] = (projection?.criteria ?? []).compactMap { criterion in
            guard !criterion.withheld.isEmpty else { return nil }
            let ordinal = subject.criteria.first { $0.id == criterion.definitionId }?.ordinal ?? 0
            let words = items.first { $0.hasPrefix("\(ordinal).") }
            return "- \(words ?? criterion.definitionId) — \(settlementCriterionFacts(criterion))"
                + " (blocked by \(criterion.withheld.joined(separator: ", ")))"
        }
        let clears = (projection?.withheld ?? []).compactMap { settlementClearsIt($0) }
        let blockedLines = blocked.isEmpty ? "(no criterion is individually blocked)"
                                           : blocked.joined(separator: "\n")
        let clearLines = clears.isEmpty ? "(see the card)"
                                        : clears.map { "- \($0)" }.joined(separator: "\n")
        return "About “\(subject.title)” — Orbit has not recorded it done. "
            + "\(settlementExplains(projection?.withheld ?? []))\n\nBlocked:\n\(blockedLines)\n\n"
            + "What Orbit says would clear it:\n\(clearLines)"
    }
}

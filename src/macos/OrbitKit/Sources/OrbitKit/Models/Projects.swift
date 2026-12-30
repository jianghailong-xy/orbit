import Foundation

/// A project as the projects index lists it (`GET /projects`), mirroring the row the web's
/// `ProjectsPage` draws and `@orbit/shared`'s `project-progress.ts` declares.
///
/// The index row, not the document: the server deliberately leaves the criteria, instructions and
/// per-status tally off it (they are `GET /projects/:id`'s), and carries instead the three facts a
/// list needs — the seven task lanes, the most recent task write, and who has to act.
///
/// Every field this build does not know is ignored and every field an older server does not send
/// decodes to its empty form, so a rolling deploy on either side never makes the list fail to load.

/// Where a project stands as a record: still being worked, finished, or given up on.
public enum ProjectStatus: String, Codable, Sendable, CaseIterable {
    case open = "OPEN"
    case done = "DONE"
    case cancelled = "CANCELLED"
    /// Forward-compatibility floor: a status this build does not know is shown as closed work
    /// rather than failing the list that carried it.
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = ProjectStatus(rawValue: raw) ?? .unknown
    }

    public var label: String {
        switch self {
        case .open: return "Open"
        case .done: return "Done"
        case .cancelled: return "Cancelled"
        case .unknown: return "Unknown"
        }
    }
}

/// The lanes every task of a project falls in exactly once (`ProjectPanoramaBuckets`): the same
/// classification the project page, the task cards and the dispatcher read.
public struct ProjectBuckets: Codable, Equatable, Sendable {
    public let running: Int
    /// Nothing is owed to it — it could start now.
    public let ready: Int
    /// Waiting on a prerequisite.
    public let blocked: Int
    public let awaitingVerification: Int
    public let done: Int
    /// Nil only from a server that predates the lane; ``ProjectAttention/failedTaskCount(_:)``
    /// derives it then, as the web does.
    public let failed: Int?
    public let cancelled: Int

    public init(running: Int = 0, ready: Int = 0, blocked: Int = 0, awaitingVerification: Int = 0,
                done: Int = 0, failed: Int? = 0, cancelled: Int = 0) {
        self.running = running
        self.ready = ready
        self.blocked = blocked
        self.awaitingVerification = awaitingVerification
        self.done = done
        self.failed = failed
        self.cancelled = cancelled
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        running = try c.decodeIfPresent(Int.self, forKey: .running) ?? 0
        ready = try c.decodeIfPresent(Int.self, forKey: .ready) ?? 0
        blocked = try c.decodeIfPresent(Int.self, forKey: .blocked) ?? 0
        awaitingVerification = try c.decodeIfPresent(Int.self, forKey: .awaitingVerification) ?? 0
        done = try c.decodeIfPresent(Int.self, forKey: .done) ?? 0
        failed = try c.decodeIfPresent(Int.self, forKey: .failed)
        cancelled = try c.decodeIfPresent(Int.self, forKey: .cancelled) ?? 0
    }
}

/// What the project's coordinator can be holding (`COORDINATOR_LEAD_KINDS`): the exception kinds
/// that are not the owner's from birth.
public enum CoordinatorLeadKind: String, Codable, Sendable, CaseIterable {
    case integrationConflict = "INTEGRATION_CONFLICT"
    case integrationCheckFailed = "INTEGRATION_CHECK_FAILED"
    case integrationError = "INTEGRATION_ERROR"
    case taskFailed = "TASK_FAILED"
    case deliveryReview = "DELIVERY_REVIEW"
    /// A finished task's work not seen on its line yet (§10.7): the coordinator's first.
    case landingUnobserved = "LANDING_UNOBSERVED"
    /// Forward-compatibility floor: the chip then says only that the coordinator is on something.
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = CoordinatorLeadKind(rawValue: raw) ?? .unknown
    }
}

/// How loud the loudest open USER-owned blocker is.
public enum ProjectAttentionSeverity: String, Codable, Sendable {
    case info = "INFO"
    case warning = "WARNING"
    case critical = "CRITICAL"
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = ProjectAttentionSeverity(rawValue: raw) ?? .unknown
    }
}

/// One of the four things a project waits on its owner for, aggregated per kind (§7.1 V1).
public struct ProjectListOwnerItem: Codable, Equatable, Sendable {
    public let kind: OwnerItemKind
    public let count: Int
    /// How long the owner has been asked: the oldest open item of this kind.
    public let oldestWaitingSince: String

    public init(kind: OwnerItemKind, count: Int, oldestWaitingSince: String) {
        self.kind = kind
        self.count = count
        self.oldestWaitingSince = oldestWaitingSince
    }
}

/// What the coordinator is holding, led by the item that has waited longest (§7.1 V1).
public struct ProjectListCoordinatorItems: Codable, Equatable, Sendable {
    public let count: Int
    public let leadKind: CoordinatorLeadKind
    public let oldestWaitingSince: String
    public let nextEscalationAt: String?

    public init(count: Int, leadKind: CoordinatorLeadKind, oldestWaitingSince: String,
                nextEscalationAt: String? = nil) {
        self.count = count
        self.leadKind = leadKind
        self.oldestWaitingSince = oldestWaitingSince
        self.nextEscalationAt = nextEscalationAt
    }
}

/// The coordinator's open request to start a project nobody has started (`START_REQUEST`), as the
/// index carries it: only since when it has been asking. The request itself is the open-items
/// read's (`ProjectOpenItemsView.startRequest`).
public struct ProjectListStartRequest: Codable, Equatable, Sendable {
    public let waitingSince: String

    public init(waitingSince: String) {
        self.waitingSince = waitingSince
    }
}

/// The coordinator's open request to record an OPEN project done (`DONE_REQUEST`), as the index
/// carries it: only since when it has been asking. The request itself is the open-items read's
/// (`ProjectOpenItemsView.doneRequest`).
public struct ProjectListDoneRequest: Codable, Equatable, Sendable {
    public let waitingSince: String

    public init(waitingSince: String) {
        self.waitingSince = waitingSince
    }
}

/// Who must act on a project, and how long they have had to (`ProjectListAttention`).
public struct ProjectListAttention: Codable, Equatable, Sendable {
    public let userBlockers: Int
    public let coordinatorBlockers: Int
    public let systemBlockers: Int
    public let maxSeverity: ProjectAttentionSeverity?
    public let attentionSinceAt: String?
    public let nextCheckAt: String?
    public let ownerItems: [ProjectListOwnerItem]
    public let coordinatorItems: ProjectListCoordinatorItems?
    /// The coordinator asking to start this project, while nobody has — the fifth thing a row names
    /// as waiting on the owner ("Needs you · Ready to start"). Kept out of `ownerItems` because it
    /// is none of those four: nothing escalated, and nothing pushes. Nil from a server that
    /// predates start requests, and for a project nobody asked to start.
    public let startRequest: ProjectListStartRequest?
    /// The coordinator asking its owner to record this OPEN project done — what the row names as
    /// waiting on the owner ("Needs you · Ready to close"), apart from `ownerItems` for the reason
    /// `startRequest` is. Nil from a server that predates done requests, and while nobody asked.
    public let doneRequest: ProjectListDoneRequest?

    public init(userBlockers: Int = 0, coordinatorBlockers: Int = 0, systemBlockers: Int = 0,
                maxSeverity: ProjectAttentionSeverity? = nil, attentionSinceAt: String? = nil,
                nextCheckAt: String? = nil, ownerItems: [ProjectListOwnerItem] = [],
                coordinatorItems: ProjectListCoordinatorItems? = nil,
                startRequest: ProjectListStartRequest? = nil,
                doneRequest: ProjectListDoneRequest? = nil) {
        self.userBlockers = userBlockers
        self.coordinatorBlockers = coordinatorBlockers
        self.systemBlockers = systemBlockers
        self.maxSeverity = maxSeverity
        self.attentionSinceAt = attentionSinceAt
        self.nextCheckAt = nextCheckAt
        self.ownerItems = ownerItems
        self.coordinatorItems = coordinatorItems
        self.startRequest = startRequest
        self.doneRequest = doneRequest
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        userBlockers = try c.decodeIfPresent(Int.self, forKey: .userBlockers) ?? 0
        coordinatorBlockers = try c.decodeIfPresent(Int.self, forKey: .coordinatorBlockers) ?? 0
        systemBlockers = try c.decodeIfPresent(Int.self, forKey: .systemBlockers) ?? 0
        maxSeverity = try c.decodeIfPresent(ProjectAttentionSeverity.self, forKey: .maxSeverity)
        attentionSinceAt = try c.decodeIfPresent(String.self, forKey: .attentionSinceAt)
        nextCheckAt = try c.decodeIfPresent(String.self, forKey: .nextCheckAt)
        ownerItems = try c.decodeIfPresent([ProjectListOwnerItem].self, forKey: .ownerItems) ?? []
        coordinatorItems = try c.decodeIfPresent(ProjectListCoordinatorItems.self,
                                                 forKey: .coordinatorItems)
        // Read with `try?`: a request this build cannot read is a row that names none, rather than
        // an index that fails to load.
        startRequest = (try? c.decodeIfPresent(ProjectListStartRequest.self, forKey: .startRequest)) ?? nil
        doneRequest = (try? c.decodeIfPresent(ProjectListDoneRequest.self, forKey: .doneRequest)) ?? nil
    }
}

/// Where a project's finished tasks land: straight onto the upstream, or onto a branch of its own.
public enum IntegrationLine: String, Codable, Sendable {
    case main = "MAIN"
    case projectBranch = "PROJECT_BRANCH"
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = IntegrationLine(rawValue: raw) ?? .unknown
    }
}

/// How a finished task's work reaches the project's main branch (§10.5 O-L1): Orbit lands it — the
/// default, and what every project did before the choice existed — or the agent pushes it there
/// itself, which only a project that lands directly into its main branch can choose. `@orbit/shared`'s
/// `DeliveryMode`. A value this build does not know is `unknown`, which no row offers.
public enum DeliveryMode: String, Codable, Sendable {
    case platform = "PLATFORM"
    case agentPush = "AGENT_PUSH"
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = DeliveryMode(rawValue: raw) ?? .unknown
    }
}

/// The landing candidate a project has under way, as a list row states it (`ProjectListActiveCandidate`).
public struct ProjectListActiveCandidate: Codable, Equatable, Sendable {
    public struct StepProgress: Codable, Equatable, Sendable {
        public let completed: Int
        public let total: Int

        public init(completed: Int, total: Int) {
            self.completed = completed
            self.total = total
        }
    }

    /// The server's `ProjectLandingCandidateState`, as it spells it: a newer one is no decode failure.
    public let state: String
    /// The branch it lands on, by its short name.
    public let upstreamRef: String?
    public let startedAt: String
    public let stepProgress: StepProgress?
    public let quiet: Bool?
    public let quietSeconds: Int?
    /// Its place among the candidates queued to land, from 1.
    public let queuePosition: Int?

    public init(state: String, upstreamRef: String? = nil, startedAt: String, stepProgress: StepProgress? = nil,
                quiet: Bool? = nil, quietSeconds: Int? = nil, queuePosition: Int? = nil) {
        self.state = state
        self.upstreamRef = upstreamRef
        self.startedAt = startedAt
        self.stepProgress = stepProgress
        self.quiet = quiet
        self.quietSeconds = quietSeconds
        self.queuePosition = queuePosition
    }

    /// Web: `PROJECT_LANDING_CANDIDATE_TERMINAL_STATES`.
    var isTerminal: Bool {
        ["LANDED", "CONFLICT", "FAILED", "DECLINED", "CANCELLED", "SUPERSEDED"].contains(state)
    }
}

/// The line a list row states beside its title (`ProjectListIntegration`).
public struct ProjectListIntegration: Codable, Equatable, Sendable {
    public let line: IntegrationLine
    /// The branch's own name, as a merge receipt spells it (no `refs/heads/`).
    public let ref: String
    /// Queued or running landing, merge and check jobs; nil on older servers.
    public let activeJobCount: Int?
    /// The job the project page's landing line would describe; nil when nothing is in flight and
    /// on older servers. The session list's project row states it.
    public let inFlight: ProjectIntegrationInFlight?
    /// The live landing candidate; nil when none is, and on older servers.
    public let activeCandidate: ProjectListActiveCandidate?

    public init(line: IntegrationLine, ref: String, activeJobCount: Int? = nil,
                inFlight: ProjectIntegrationInFlight? = nil,
                activeCandidate: ProjectListActiveCandidate? = nil) {
        self.line = line
        self.ref = ref
        self.activeJobCount = activeJobCount
        self.inFlight = inFlight
        self.activeCandidate = activeCandidate
    }
}

/// Stored task progress from `GET /projects/sidebar`, excluding CANCELLED from the total.
public struct ProjectSidebarTaskCounts: Codable, Equatable, Sendable {
    public let done: Int
    public let failed: Int
    public let total: Int

    public init(done: Int, failed: Int, total: Int) {
        self.done = done
        self.failed = failed
        self.total = total
    }
}

/// The project's open spend-fuse pause from `GET /projects/sidebar`: the daily limit paused its
/// coordinator, and `POST /projects/:id/fuse/:episodeId/resume` lifts it. `observed` and `limit` are
/// the reading the pause was taken on. Absent from an older server, which reads as not paused.
public struct ProjectSidebarFuse: Codable, Equatable, Sendable {
    public let paused: Bool
    public let episodeId: String?
    public let observed: Int?
    public let limit: Int?

    public static let notPaused = ProjectSidebarFuse(paused: false)

    public init(paused: Bool, episodeId: String? = nil, observed: Int? = nil, limit: Int? = nil) {
        self.paused = paused
        self.episodeId = episodeId
        self.observed = observed
        self.limit = limit
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        paused = try c.decodeIfPresent(Bool.self, forKey: .paused) ?? false
        episodeId = try c.decodeIfPresent(String.self, forKey: .episodeId)
        observed = try c.decodeIfPresent(Int.self, forKey: .observed)
        limit = try c.decodeIfPresent(Int.self, forKey: .limit)
    }
}

/// One row of `GET /projects` or the slimmer `GET /projects/sidebar` read.
public struct ProjectSummary: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let title: String
    public let status: ProjectStatus
    public let goal: String?
    public let createdAt: String
    public let updatedAt: String?
    /// The whole task population, settled work included — every lane of ``buckets`` sums to it.
    public let taskCount: Int
    public let buckets: ProjectBuckets
    /// The most recent task write, or nil when the project has never held a task.
    public let lastActivityAt: String?
    /// Nil only from a server that predates the aggregate.
    public let attention: ProjectListAttention?
    /// Nil when nobody has decided a line and nothing has integrated yet.
    public let integration: ProjectListIntegration?
    public let coordinatorActivity: ProjectCoordinatorPulse?
    /// The workspace its coordinator runs in, which lists the project — `GET /projects/sidebar` carries
    /// it. Nil with no coordinator, and from the index and older servers.
    public let coordinatorWorkspaceId: String?
    /// Stored task progress from `GET /projects/sidebar`; absent on older servers and the index.
    public let taskCounts: ProjectSidebarTaskCounts?
    /// Who recorded a DONE project done, and the gaps they accepted — what its row says beside the
    /// status (`ProjectDone.provenance`). Nil and empty on an open project and from an older server.
    public let doneBy: ProjectDoneBy?
    /// Who pressed Record, for a project its owner recorded done.
    public var doneById: String? = nil
    public let acceptedGaps: [AcceptedGap]
    /// When the project was started, or nil for one nobody has started — `GET /projects/sidebar`
    /// carries it; the index and older servers do not.
    public let startedAt: String?
    /// Whether the read carried `startedAt` at all, which is what separates "never started" (a
    /// null) from "this read did not say" (no key) — the two answers `started` must not merge.
    public let startedAtRead: Bool
    /// The project's main branch by name, which the row's merge approval and landing line name. Nil
    /// with no repository bound and from an older server, and then it is main.
    public let mainBranch: String?
    /// When the project was paused by Pause project (or the older Automatic switch), or nil when it
    /// is not — `GET /projects/sidebar` carries it; the index and older servers do not.
    public let pausedAt: String?
    /// Why it is paused: `OWNER`, `LEGACY_AUTOMATIC_OFF` or `COORDINATOR_ENDED`; nil when it is not.
    public let pausedReason: String?
    /// The daily limit's pause, apart from ``pausedAt``; ``ProjectSidebarFuse/notPaused`` when absent.
    public let fuse: ProjectSidebarFuse
    /// Who sees it, asked for it and is in charge of it, in a team only.
    public private(set) var standing: WorkStanding? = nil

    /// Whether the project has been started, read off `startedAt` as ``ProjectDocument/started``
    /// is. Nil for a read that did not carry the field, which no condition reads as either answer.
    public var started: Bool? {
        startedAtRead ? startedAt != nil : nil
    }

    public init(id: String, title: String, status: ProjectStatus = .open, goal: String? = nil,
                createdAt: String = "", updatedAt: String? = nil, taskCount: Int = 0,
                buckets: ProjectBuckets = ProjectBuckets(), lastActivityAt: String? = nil,
                attention: ProjectListAttention? = nil, integration: ProjectListIntegration? = nil,
                coordinatorActivity: ProjectCoordinatorPulse? = nil, coordinatorWorkspaceId: String? = nil,
                taskCounts: ProjectSidebarTaskCounts? = nil, doneBy: ProjectDoneBy? = nil,
                acceptedGaps: [AcceptedGap] = [],
                startedAt: String? = nil, startedAtRead: Bool = false, mainBranch: String? = nil,
                pausedAt: String? = nil, pausedReason: String? = nil,
                fuse: ProjectSidebarFuse = .notPaused) {
        self.id = id
        self.title = title
        self.status = status
        self.goal = goal
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.taskCount = taskCount
        self.buckets = buckets
        self.lastActivityAt = lastActivityAt
        self.attention = attention
        self.integration = integration
        self.coordinatorActivity = coordinatorActivity
        self.coordinatorWorkspaceId = coordinatorWorkspaceId
        self.taskCounts = taskCounts
        self.doneBy = doneBy
        self.acceptedGaps = acceptedGaps
        self.startedAt = startedAt
        self.startedAtRead = startedAtRead || startedAt != nil
        self.mainBranch = mainBranch
        self.pausedAt = pausedAt
        self.pausedReason = pausedReason
        self.fuse = fuse
    }

    private struct Counts: Codable {
        let tasks: Int?
    }

    enum CodingKeys: String, CodingKey {
        case id, title, status, goal, createdAt, updatedAt, buckets, lastActivityAt, attention,
             integration, coordinatorActivity, coordinatorWorkspaceId, taskCounts, doneBy, doneById, acceptedGaps, startedAt, mainBranch,
             pausedAt, pausedReason, fuse
        case counts = "_count"
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        status = try c.decodeIfPresent(ProjectStatus.self, forKey: .status) ?? .unknown
        goal = try c.decodeIfPresent(String.self, forKey: .goal)
        createdAt = try c.decodeIfPresent(String.self, forKey: .createdAt) ?? ""
        updatedAt = try c.decodeIfPresent(String.self, forKey: .updatedAt)
        taskCount = try c.decodeIfPresent(Counts.self, forKey: .counts)?.tasks ?? 0
        buckets = try c.decodeIfPresent(ProjectBuckets.self, forKey: .buckets) ?? ProjectBuckets()
        lastActivityAt = try c.decodeIfPresent(String.self, forKey: .lastActivityAt)
        attention = try c.decodeIfPresent(ProjectListAttention.self, forKey: .attention)
        integration = try c.decodeIfPresent(ProjectListIntegration.self, forKey: .integration)
        coordinatorActivity = try c.decodeIfPresent(ProjectCoordinatorPulse.self, forKey: .coordinatorActivity)
        coordinatorWorkspaceId = try c.decodeIfPresent(String.self, forKey: .coordinatorWorkspaceId)
        taskCounts = try c.decodeIfPresent(ProjectSidebarTaskCounts.self, forKey: .taskCounts)
        doneBy = try? c.decodeIfPresent(ProjectDoneBy.self, forKey: .doneBy)
        doneById = (try? c.decodeIfPresent(String.self, forKey: .doneById)) ?? nil
        acceptedGaps = ((try? c.decodeIfPresent([AcceptedGap].self, forKey: .acceptedGaps)) ?? nil) ?? []
        startedAtRead = c.contains(.startedAt)
        startedAt = try c.decodeIfPresent(String.self, forKey: .startedAt)
        mainBranch = try? c.decodeIfPresent(String.self, forKey: .mainBranch)
        pausedAt = try? c.decodeIfPresent(String.self, forKey: .pausedAt)
        pausedReason = try? c.decodeIfPresent(String.self, forKey: .pausedReason)
        fuse = ((try? c.decodeIfPresent(ProjectSidebarFuse.self, forKey: .fuse)) ?? nil) ?? .notPaused
        standing = WorkStanding.beside(decoder)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(title, forKey: .title)
        try c.encode(status, forKey: .status)
        try c.encodeIfPresent(goal, forKey: .goal)
        try c.encode(createdAt, forKey: .createdAt)
        try c.encodeIfPresent(updatedAt, forKey: .updatedAt)
        try c.encode(Counts(tasks: taskCount), forKey: .counts)
        try c.encode(buckets, forKey: .buckets)
        try c.encodeIfPresent(lastActivityAt, forKey: .lastActivityAt)
        try c.encodeIfPresent(attention, forKey: .attention)
        try c.encodeIfPresent(integration, forKey: .integration)
        try c.encodeIfPresent(coordinatorActivity, forKey: .coordinatorActivity)
        try c.encodeIfPresent(coordinatorWorkspaceId, forKey: .coordinatorWorkspaceId)
        try c.encodeIfPresent(taskCounts, forKey: .taskCounts)
        try c.encodeIfPresent(doneBy, forKey: .doneBy)
        try c.encodeIfPresent(doneById, forKey: .doneById)
        if !acceptedGaps.isEmpty { try c.encode(acceptedGaps, forKey: .acceptedGaps) }
        if startedAtRead { try c.encode(startedAt, forKey: .startedAt) }
        try c.encodeIfPresent(mainBranch, forKey: .mainBranch)
        try c.encodeIfPresent(pausedAt, forKey: .pausedAt)
        try c.encodeIfPresent(pausedReason, forKey: .pausedReason)
        if fuse != .notPaused { try c.encode(fuse, forKey: .fuse) }
        try standing?.encode(to: encoder)
    }

    /// What a DONE project's row says beside its status — who recorded it, and the gaps accepted —
    /// or nil for any other project. Web's `doneProvenance` on the projects list.
    public var doneProvenance: String? { doneProvenance(reader: nil) }
    public func doneProvenance(reader: TeamAccounts.Reader?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        status == .done ? ProjectDone.provenance(doneBy: doneBy, acceptedGaps: acceptedGaps.count, l10n: l10n,
                                                 doneById: doneById, reader: reader) : nil
    }
}

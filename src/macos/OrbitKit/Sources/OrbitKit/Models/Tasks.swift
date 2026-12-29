import Foundation

// Task DTOs mirroring src/apiserver/src/tasks (controller routes + service include shapes).
// The model type is `TaskItem`, NOT `Task`, so it doesn't shadow Swift concurrency's `Task`
// inside OrbitKit (EventStream et al. rely on `Task { … }`). Fields are generously optional so
// the list row (computed flags + `_count`) and the richer detail payload (comments / sessions /
// dependency edges) both decode through one type — matching DTOs.swift's tolerant style.

/// A task. `GET /tasks` returns the scalar columns + `assignee` (with its runner) + `_count` +
/// the computed `running`/`queued`/`blocked`/`dependencyState`; `GET /tasks/:id` instead adds
/// `comments` (author-resolved), `sessions`, `creatorSession`, and the dependency edges.
///
/// Copy-on-Write backed by a single heap box (`Storage`), like `Session`, so SwiftUI `List` /
/// `ForEach` / `Equatable` value copies are one pointer retain instead of copying ~64 fields, and
/// identical-reference equality short-circuits in O(1).
public struct TaskItem: Codable, Equatable, Sendable, Identifiable {
    private final class Storage: @unchecked Sendable {
        var fields: Fields
        init(_ fields: Fields) { self.fields = fields }
    }

    private struct Fields: Codable, Equatable, Sendable {
        let id: String
        let title: String
        let description: String?
        let status: TaskStatus
        let assigneeId: String?
        let listId: String?
        let dueDate: String?
        let projectId: String?
        let terminalReason: String?
        let completionCriterion: String?
        let engine: String?
        let provider: String?
        let model: String?
        let modelHint: String?
        let modelHintReason: String?
        let modelHintOptions: [ModelHintOption]?
        let autoRunWhenReady: Bool?
        let creatorSessionId: String?
        let creatorType: String?
        let creatorId: String?
        let creatorName: String?
        let createdAt: String?
        let updatedAt: String?
        let completionPolicy: String?
        let verifiesTaskId: String?
        let verificationState: String?
        let verifier: TaskVerifierRef?
        let acceptanceCriteria: String?
        let acceptanceCommand: String?
        let acceptanceExpectedExitCode: Int?
        let runAt: String?
        var startWhen: TaskStartWhenView? = nil
        let labels: [String]?
        let project: TaskProjectRef?
        let attachments: [TaskInput]?
        let supersededByTaskIdAbsentReason: String?
        let supersedes: [TaskRef]?
        let successorChain: [TaskRef]?
        let forkSource: String?
        let runsWith: TaskRunsWith?
        let running: Bool?
        let queued: Bool?
        let runningSince: String?
        let awaitingOwnerConfirmation: Bool?
        let confirmationUnderReview: Bool?
        let blocked: Bool?
        let dependencyState: String?
        let runnable: Bool?
        let integration: TaskIntegrationView?
        var landingCheckExempt: Bool? = nil
        var landingCheckExemptReason: String? = nil
        var landingCheckExemptBySessionId: String? = nil
        var landingCheckExemptOwnerSetAt: String? = nil
        var accountHold: TaskAccountHold? = nil
        var hold: TaskSignInHoldMark? = nil
        let assignee: TaskAssignee?
        let progress: TaskProgressView?
        let comments: [TaskComment]?
        let sessions: [SessionRef]?
        let creatorSession: SessionRef?
        let dependsOn: [DependencyEdge]?
        let dependedOnBy: [DependencyEdge]?
        let counts: TaskCounts?
        /// Beside the task's own fields, so not one of the keys below.
        var standing: WorkStanding? = nil

        enum CodingKeys: String, CodingKey {
            case id, title, description, status, assigneeId, listId, dueDate, engine, provider, model
            case modelHint, modelHintReason, modelHintOptions
            case projectId, terminalReason
            case completionCriterion
            case autoRunWhenReady
            case creatorSessionId, creatorType, creatorId, creatorName, createdAt, updatedAt
            case completionPolicy, verifiesTaskId, verificationState, verifier
            case acceptanceCriteria, acceptanceCommand, acceptanceExpectedExitCode, runAt, startWhen, attachments
            case labels, project
            case supersededByTaskIdAbsentReason, supersedes, successorChain, forkSource, runsWith
            case running, queued, runningSince, awaitingOwnerConfirmation, confirmationUnderReview, blocked
            case dependencyState, runnable
            case integration
            case landingCheckExempt, landingCheckExemptReason, landingCheckExemptBySessionId, landingCheckExemptOwnerSetAt
            case accountHold, hold
            case assignee, progress, comments, sessions, creatorSession, dependsOn, dependedOnBy
            case counts = "_count"
        }
    }

    private var storage: Storage

    public init(from decoder: Decoder) throws {
        var fields = try Fields(from: decoder)
        fields.standing = WorkStanding.beside(decoder)
        self.storage = Storage(fields)
    }

    public func encode(to encoder: Encoder) throws {
        try storage.fields.encode(to: encoder)
        try storage.fields.standing?.encode(to: encoder)
    }

    public static func == (lhs: TaskItem, rhs: TaskItem) -> Bool {
        lhs.storage === rhs.storage || lhs.storage.fields == rhs.storage.fields
    }

    private mutating func mutate(_ body: (inout Fields) -> Void) {
        if !isKnownUniquelyReferenced(&storage) {
            storage = Storage(storage.fields)
        }
        body(&storage.fields)
    }

    /// Who sees it, asked for it and is in charge of it, in a team only.
    public var standing: WorkStanding? { storage.fields.standing }
    public var id: String { storage.fields.id }
    public var title: String { storage.fields.title }
    public var description: String? { storage.fields.description }
    public var status: TaskStatus { storage.fields.status }
    public var assigneeId: String? { storage.fields.assigneeId }
    public var listId: String? { storage.fields.listId }
    public var dueDate: String? { storage.fields.dueDate }
    /// The project this task is filed under, and how the attempt ended when it did so by being
    /// replaced or dropped. Both are read by `TaskReopen`'s question and by nothing else here: the
    /// panel's Reopen sentence about the project is only true of work filed under one, and the
    /// sentence about a cleared record is only true of a row that carries one.
    public var projectId: String? { storage.fields.projectId }
    public var terminalReason: String? { storage.fields.terminalReason }
    /// Which of the four completion criteria settles this task. Carried on every task payload, so a
    /// panel can tell an OWNER_CONFIRMED task from the three a run or a verifier settles without a
    /// second read (`OwnerConfirmations.panelAction`).
    public var completionCriterion: String? { storage.fields.completionCriterion }
    /// Per-task run override: the engine/provider/model this task's runs use instead of the assignee
    /// agent's own (docs/provider-engine-contract.md §1.2). The engine is the CLI that runs it, the
    /// provider where its credential comes from — one that engine runs. All nil = inherit from the
    /// assignee (the common case); a provider with no engine runs on the engine it runs on by default.
    public var engine: String? { storage.fields.engine }
    public var provider: String? { storage.fields.provider }
    public var model: String? { storage.fields.model }
    /// The tier suggested for this task's runs (S / M / L / XL), and the one sentence given for it
    /// (docs/model-routing-design.md §7.1). A suggestion, not a pin: a failed run can move the next
    /// one up, and a `model` pinned above wins over both. Nil = No suggestion.
    public var modelHint: String? { storage.fields.modelHint }
    public var modelHintReason: String? { storage.fields.modelHintReason }
    /// Each tier as the server resolved it for this task's engine on its assignee's runner — what
    /// the Suggested picker shows (§7.5), so no tier table is kept here. Detail payload only.
    public var modelHintOptions: [ModelHintOption]? { storage.fields.modelHintOptions }
    public var autoRunWhenReady: Bool? { storage.fields.autoRunWhenReady }
    public var creatorSessionId: String? { storage.fields.creatorSessionId }
    public var creatorType: String? { storage.fields.creatorType }
    public var creatorId: String? { storage.fields.creatorId }
    public var creatorName: String? { storage.fields.creatorName }
    public var createdAt: String? { storage.fields.createdAt }
    public var updatedAt: String? { storage.fields.updatedAt }

    // How this row is settled, and — on a row with no work of its own — the check that does it.
    // Absent on an older server, which reads as "no gate row": the detail only ever asks these
    // through `TaskJudgment`, and the answer it needs from a missing field is the same one an
    // unset verdict gives. See `TaskJudgment.isGateRow` for the predicate they spell. The
    // criterion beside them is declared above, with the payload's other scalars.
    /// `MANUAL` (this row has work) or `VERIFICATION_PASSED` (a verdict settles it).
    public var completionPolicy: String? { storage.fields.completionPolicy }
    /// `verifies_task_id`: the subject this row checks. Non-null exactly on a check row.
    public var verifiesTaskId: String? { storage.fields.verifiesTaskId }
    /// Where a subject's check stands: MISSING / PENDING / RUNNING / BLOCKED / FAILED / PASSED.
    public var verificationState: String? { storage.fields.verificationState }
    /// The check that currently settles this row, from the detail read.
    public var verifier: TaskVerifierRef? { storage.fields.verifier }

    // What Copy as Markdown reads besides the fields above (`ShareMarkdown.task`): what settles the
    // task, and what replaced it or what it replaced. Detail payload only.
    public var acceptanceCriteria: String? { storage.fields.acceptanceCriteria }
    public var acceptanceCommand: String? { storage.fields.acceptanceCommand }
    public var acceptanceExpectedExitCode: Int? { storage.fields.acceptanceExpectedExitCode }
    /// When the task starts by itself, once (`Start at`); on list rows too, for their "Starts …".
    /// Nil = not scheduled.
    public var runAt: String? { storage.fields.runAt }
    /// Its startWhen, the peer of `runAt` (docs/condition-triggers-design.md §6.2): what it waits for, the newest
    /// reading, and "Waiting for: …" while it waits. Detail payload only; nil on a task without one.
    public var startWhen: TaskStartWhenView? {
        get { storage.fields.startWhen }
        set { mutate { $0.startWhen = newValue } }
    }
    /// The grouping labels (a batch, a shard, a topic); a row names its first.
    public var labels: [String]? { storage.fields.labels }
    /// The project it is filed under, named — the detail read's. Nil on a task in no project.
    public var project: TaskProjectRef? { storage.fields.project }
    /// The files every run of this task is given (`Inputs`). Detail payload only.
    public var attachments: [TaskInput]? { storage.fields.attachments }
    /// Why a superseded task names no successor (`SUCCESSOR_DELETED` when it was deleted).
    public var supersededByTaskIdAbsentReason: String? { storage.fields.supersededByTaskIdAbsentReason }
    /// The attempts this task replaced.
    public var supersedes: [TaskRef]? { storage.fields.supersedes }
    /// What replaced this task, oldest first: the last one is the live attempt.
    public var successorChain: [TaskRef]? { storage.fields.successorChain }
    /// SR18's sentence for a task forked from a session (docs/task-fork-from-session-design.md
    /// §2.3), finished by the server — "Forked from session «title» at abc1234 (includes
    /// uncommitted changes)" — and drawn as it is. Detail payload only; nil on a task that was not
    /// forked, and from an older server.
    public var forkSource: String? { storage.fields.forkSource }
    /// What the task's next run resolves to (`TaskRunsWith`): the detail read's `runsWith`, the same
    /// resolution dispatch makes. Nil on a list row, and from an older server.
    public var runsWith: TaskRunsWith? { storage.fields.runsWith }

    // Computed list-view flags (absent on the detail payload).
    public var running: Bool? { storage.fields.running }
    public var queued: Bool? { storage.fields.queued }
    /// When the oldest live run began — what a running row's time slot counts from ("12m").
    public var runningSince: String? { storage.fields.runningSince }
    /// An OWNER_CONFIRMED task whose run is waiting on the owner right now — the same reading the
    /// session list's "Waiting for your confirmation" takes. Absent on an older server.
    public var awaitingOwnerConfirmation: Bool? { storage.fields.awaitingOwnerConfirmation }
    /// The same task whose run's report is still with its reviewer (contract §5 N3): the row says
    /// "Under review" where it would say "Waiting for your confirmation". Never true together with
    /// `awaitingOwnerConfirmation`; absent on an older server.
    public var confirmationUnderReview: Bool? { storage.fields.confirmationUnderReview }
    public var blocked: Bool? { storage.fields.blocked }
    public var dependencyState: String? { storage.fields.dependencyState }
    /// Authoritative server Ready predicate on incremental list-row reads. Full Ready pages are
    /// already filtered server-side and older/detail payloads omit it, so presentation logic keeps
    /// its compatibility fallback when nil.
    public var runnable: Bool? { storage.fields.runnable }

    // Nested relations.
    /// Where this task's done code stands between the branch and main (§2.7, §7.3 V10) — the
    /// detail read's `integration`, which the task page's Landing section is drawn from. Nil on a
    /// task in no project, and from a server that predates the read.
    public var integration: TaskIntegrationView? { storage.fields.integration }
    /// Exempt from its project's landing check (§12.15 P-C2), why, and who: the coordinator session
    /// that marked it, or nil with `landingCheckExemptOwnerSetAt` when the owner did. All nil from a
    /// server that predates them.
    public var landingCheckExempt: Bool? {
        get { storage.fields.landingCheckExempt }
        set { mutate { $0.landingCheckExempt = newValue } }
    }
    public var landingCheckExemptReason: String? {
        get { storage.fields.landingCheckExemptReason }
        set { mutate { $0.landingCheckExemptReason = newValue } }
    }
    public var landingCheckExemptBySessionId: String? {
        get { storage.fields.landingCheckExemptBySessionId }
        set { mutate { $0.landingCheckExemptBySessionId = newValue } }
    }
    public var landingCheckExemptOwnerSetAt: String? {
        get { storage.fields.landingCheckExemptOwnerSetAt }
        set { mutate { $0.landingCheckExemptOwnerSetAt = newValue } }
    }
    /// Its next automatic start stands down: no account that could run it can run now (contract §3). Nil unless a hold stands.
    public var accountHold: TaskAccountHold? {
        get { storage.fields.accountHold }
        set { mutate { $0.accountHold = newValue } }
    }
    /// The sign-in hold (an engine signed out): when it stands it wins over `accountHold`. Read for its presence only.
    public var hold: TaskSignInHoldMark? {
        get { storage.fields.hold }
        set { mutate { $0.hold = newValue } }
    }
    public var assignee: TaskAssignee? { storage.fields.assignee }
    /// Where a run of this task last said it was (`task_progress_report`). Detail payload only.
    public var progress: TaskProgressView? { storage.fields.progress }
    public var comments: [TaskComment]? { storage.fields.comments }
    public var sessions: [SessionRef]? { storage.fields.sessions }
    public var creatorSession: SessionRef? { storage.fields.creatorSession }
    public var dependsOn: [DependencyEdge]? { storage.fields.dependsOn }
    public var dependedOnBy: [DependencyEdge]? { storage.fields.dependedOnBy }

    // `_count: { comments }` on the list payload.
    public var counts: TaskCounts? { storage.fields.counts }

    /// Comment count from whichever shape is present (`_count` on list, the array on detail).
    public var commentCount: Int? { counts?.comments ?? comments?.count }
}

/// `runsWith` on `GET /tasks/:id` — apiserver workspaces/start-anchor.ts `TaskRunsWith`: the (engine,
/// provider) a run of the task gets and where that came from — its own pin (`TASK_PIN`), its project's
/// coordinator session (`PROJECT_COORDINATOR`), the workspace's newest session a person opened
/// (`WORKSPACE`), or the floor (`DEFAULT`). Read tolerantly: it decorates the page, never fails it.
public struct TaskRunsWith: Codable, Equatable, Sendable {
    public let engine: String?
    public let provider: String?
    /// The provider is an engine's own sign-in rather than a key or a pool.
    public let providerBuiltin: Bool
    /// The model a fresh run starts on (the task's pin, or derived from the project's coordinator),
    /// or nil when left to the provider/runner default.
    public let model: String?
    public let source: String?
    public let anchorSessionId: String?
    public let refusal: String?

    public init(engine: String?, provider: String?, providerBuiltin: Bool, source: String?,
                anchorSessionId: String? = nil, refusal: String? = nil, model: String? = nil) {
        self.engine = engine
        self.provider = provider
        self.providerBuiltin = providerBuiltin
        self.model = model
        self.source = source
        self.anchorSessionId = anchorSessionId
        self.refusal = refusal
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        engine = try? c.decodeIfPresent(String.self, forKey: .engine)
        provider = try? c.decodeIfPresent(String.self, forKey: .provider)
        providerBuiltin = ((try? c.decodeIfPresent(Bool.self, forKey: .providerBuiltin)) ?? nil) ?? false
        model = try? c.decodeIfPresent(String.self, forKey: .model)
        source = try? c.decodeIfPresent(String.self, forKey: .source)
        anchorSessionId = try? c.decodeIfPresent(String.self, forKey: .anchorSessionId)
        refusal = try? c.decodeIfPresent(String.self, forKey: .refusal)
    }
}

/// One task's integration, as `GET /tasks/:id` serves it (§2.7a, §7.3 V10) — `@orbit/shared`'s
/// `TaskIntegrationView`: the lane the task's done work is in, who holds it, and the newest
/// `LAND_TASK` generation the task page's Landing section prints.
public struct TaskIntegrationView: Codable, Equatable, Sendable {
    /// `NOT_APPLICABLE`, `QUEUED`, `RUNNING`, `CONFLICT`, `CHECK_FAILED`, `ERROR`, `AWAITING_OWNER`,
    /// `ON_INTEGRATION_LINE` or `ON_UPSTREAM`; a value this build does not know draws nothing.
    public let state: String
    /// When the task entered this state.
    public let since: String?
    /// `COORDINATOR` or `OWNER`, while somebody has to act.
    public let handler: String?
    public let openItemId: String?
    public let jobId: String?
    /// Elapsed job time while it is in CHECK; not the duration of the check phase itself.
    public let checksRunningForMs: Double?
    /// The task's newest `LAND_TASK`; nil when the task never landed.
    public let landTask: LandTaskIntegrationView?
    /// The project's main branch by name, which `ON_UPSTREAM` is on. Absent from an older server.
    public let mainBranch: String?
    /// With `FIXING` (revision 42, §12.7): the task's own work session that holds the failed landing,
    /// which pressing the row opens. Absent in every other state and from an older server.
    public let workSessionId: String?

    public init(state: String, since: String? = nil, handler: String? = nil,
                openItemId: String? = nil, jobId: String? = nil,
                checksRunningForMs: Double? = nil, landTask: LandTaskIntegrationView? = nil,
                mainBranch: String? = nil, workSessionId: String? = nil) {
        self.state = state
        self.since = since
        self.handler = handler
        self.openItemId = openItemId
        self.jobId = jobId
        self.checksRunningForMs = checksRunningForMs
        self.landTask = landTask
        self.mainBranch = mainBranch
        self.workSessionId = workSessionId
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        state = try c.decodeIfPresent(String.self, forKey: .state) ?? "NOT_APPLICABLE"
        since = try? c.decodeIfPresent(String.self, forKey: .since)
        handler = try? c.decodeIfPresent(String.self, forKey: .handler)
        openItemId = try? c.decodeIfPresent(String.self, forKey: .openItemId)
        jobId = try? c.decodeIfPresent(String.self, forKey: .jobId)
        checksRunningForMs = try? c.decodeIfPresent(Double.self, forKey: .checksRunningForMs)
        landTask = try? c.decodeIfPresent(LandTaskIntegrationView.self, forKey: .landTask)
        mainBranch = try? c.decodeIfPresent(String.self, forKey: .mainBranch)
        workSessionId = try? c.decodeIfPresent(String.self, forKey: .workSessionId)
    }
}

/// `assignee` on the list payload carries its runner (for the batch-run modal); on detail it's
/// just `{id,name,model}`. The runner fields are optional so both shapes decode.
public struct TaskAssignee: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let name: String?
    public let model: String?
    public let runnerId: String?
    public let runner: RunnerRef?
}

public struct RunnerRef: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let name: String?
    public let displayName: String?
    public let maxConcurrent: Int?
}

public struct TaskCounts: Codable, Equatable, Sendable {
    public let comments: Int?
}

public struct TaskComment: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let body: String
    public let authorType: String?
    public let authorId: String?
    /// Resolved server-side (the author is polymorphic USER|AGENT, no FK).
    public let authorName: String?
    public let createdAt: String?
}

/// One of a task's inputs: a file uploaded against the task rather than a conversation, copied into
/// every run of it (web `TaskInputs.tsx`).
public struct TaskInput: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let mimeType: String
    public let sizeBytes: Int
    public let fileName: String?
    public let createdAt: String?

    public init(id: String, mimeType: String, sizeBytes: Int, fileName: String? = nil, createdAt: String? = nil) {
        self.id = id
        self.mimeType = mimeType
        self.sizeBytes = sizeBytes
        self.fileName = fileName
        self.createdAt = createdAt
    }

    public var isImage: Bool { mimeType.hasPrefix("image/") }
}

/// Lightweight `{id,title,status}` for a *task* (dependency edges) — `status` is a `TaskStatus`.
public struct TaskRef: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let title: String?
    public let status: TaskStatus?
}

/// The check that currently settles a task, as the detail read returns it. The same current check
/// the project page's lanes and its graph read, so a card cannot name a different check than the
/// one that decides the row. `verdict` is the conclusion it wrote, absent until it writes one.
public struct TaskVerifierRef: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let title: String?
    public let verdict: String?
}

/// A dependency edge. `dependsOn` entries carry `dependsOnTask` (the prerequisite); `dependedOnBy`
/// entries carry `task` (the dependent). Both keys are optional so either edge list decodes here.
public struct DependencyEdge: Codable, Equatable, Sendable {
    public let dependsOnTask: TaskRef?
    public let task: TaskRef?
}

/// Lightweight reference to a *session* — used by both `sessions` (runs under the task) and
/// `creatorSession` (the run that authored it). `status` is a `RunStatus`, NOT a `TaskStatus`;
/// `agent`/`createdAt` are absent on `creatorSession`, hence optional.
public struct SessionRef: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let title: String?
    public let status: RunStatus?
    public let runStatus: RunStatus?
    public let runState: SessionRunState?
    public let sessionState: SessionState?
    public let endReason: String?
    public let archivedAt: String?
    public let deletedAt: String?
    public let createdAt: String?
    public let agent: AgentNameRef?
    /// What the run actually ran on — its own row, so a run smart selection only shadowed still
    /// says what it used. Nil before it was claimed, and on `creatorSession`.
    public let model: String?
    public let effort: String?
    /// The routing decision this run was planned with (§7.5); nil on any other session.
    public let route: TaskRunRoute?
    /// The session facts beside `status` (contracts/session-state.contract.json); absent from an older server.
    @LenientSessionField public private(set) var phase: SessionPhase?
    @LenientSessionField public private(set) var released: Bool?
    @LenientSessionField public private(set) var lastTurnOutcome: SessionTurnOutcome?
    @LenientSessionField public private(set) var workFinished: Bool?
    @LenientSessionField public private(set) var waitingOn: SessionWaitingOn?
    @LenientSessionField public private(set) var holdReason: SessionHoldReason?
    public let activity: String?
    /// The background jobs and shells still running, beside `activity` (`SessionDisplay.marks`); absent from an
    /// older server.
    public let runningBgCount: Int?
    public let sessionKind: String?
    /// The run's own outcome sentence ("runner offline", "acceptance command exited 1; expected 0"), which the
    /// task card's status pill names its cause from (`TaskStatusReason`); absent from an older server.
    public let error: String?
    /// The EXECUTABLE acceptance rounds this run ran, newest first (migration 1672); absent from an older server.
    public let acceptanceRounds: [TaskAcceptanceRound]?

    /// Resolve the task detail's run state from the session facts when sent, as web's task panel does
    /// (the run state function), else the modern run state, retaining
    /// compatibility with older servers that only returned the raw runner status or the legacy mixed state.
    public var resolvedRunState: SessionRunState? {
        if let fromFields = SessionRunState.fromPhaseFields(
            phase: phase, released: released, lastTurnOutcome: lastTurnOutcome, endReason: endReason,
            workFinished: workFinished, activity: activity, isLanding: sessionKind == "LANDING",
            legacyStatus: runStatus.flatMap { $0 == .unknown ? nil : $0 } ?? status) {
            return fromFields
        }
        return SessionRunState.resolveOptional(runState, legacy: sessionState,
                                        status: status, endReason: endReason)
    }

    /// Where the run stands for the task it carries (web `isTaskRunGoing`): a held session whose phase is RUNNING is
    /// running, also between turns while a background job or a sub-agent goes on. `resolvedRunState` reads that
    /// session as parked, which is right for its conversation and not for its task.
    public var taskRunState: SessionRunState? {
        phase == .running && released == false ? .running : resolvedRunState
    }
}

/// One EXECUTABLE acceptance round of a run (`@orbit/shared` `TaskAcceptanceRound`): what the runner's
/// turn-complete reported for a server-queued acceptance shell turn.
public struct TaskAcceptanceRound: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    /// The acceptance shell turn of the run's conversation that this round was.
    public let turnId: String
    /// What the command exited with; nil when the runner reported no code.
    public let exitCode: Int?
    public let expectedExitCode: Int
    /// The commit the run's branch stood at when the round finished.
    public let branchSha: String?
    public let finishedAt: String
    /// The last 16 KB of the command's output, redacted; empty when it printed nothing.
    public let outputTail: String?
}

public struct AgentNameRef: Codable, Equatable, Sendable {
    public let name: String?
}

/// One tier of a task's Suggested picker, resolved by the server for the task's engine on its
/// Agent's runner (`modelHintOptions`, docs/model-routing-design.md §7.5). `model`, `label` and
/// `effort` are nil where the engine has no tier table or no runner has reported its models.
public struct ModelHintOption: Codable, Equatable, Sendable {
    public let level: String
    public let provider: String?
    public let model: String?
    public let label: String?
    public let effort: String?

    public init(level: String, provider: String? = nil, model: String? = nil, label: String? = nil,
                effort: String? = nil) {
        self.level = level
        self.provider = provider
        self.model = model
        self.label = label
        self.effort = effort
    }
}

/// The routing decision a task run was planned with (§7.5), as the task detail's runs and the
/// session detail carry it. `level` nil = not routed; `applied` false = shadow: what smart selection
/// would have picked while the run kept the Agent's own model. Decoded leniently — a field this
/// build cannot read costs the decision its detail, never the task page it sits on.
public struct TaskRunRoute: Codable, Equatable, Sendable {
    public let level: String?
    public let provider: String
    public let model: String?
    public let effort: String?
    public let applied: Bool
    /// One tier above the previous run, because that run failed.
    public let escalated: Bool
    /// The router's own sentences, shown as they are.
    public let reasons: [String]
    public let policyVersion: Int
    public let decidedAt: String
    /// A pinned run that went elsewhere because its pin can't run now: which pin, where it ran and why, in the
    /// server's sentence (contract §3). Nil on any other run.
    public var relaxedRun: String? = nil

    public init(level: String?, provider: String, model: String?, effort: String?, applied: Bool,
                escalated: Bool = false, reasons: [String] = [], policyVersion: Int = 1, decidedAt: String = "",
                relaxedRun: String? = nil) {
        self.relaxedRun = relaxedRun
        self.level = level
        self.provider = provider
        self.model = model
        self.effort = effort
        self.applied = applied
        self.escalated = escalated
        self.reasons = reasons
        self.policyVersion = policyVersion
        self.decidedAt = decidedAt
    }

    enum CodingKeys: String, CodingKey {
        case level, provider, model, effort, applied, escalated, reasons, policyVersion, decidedAt, relaxedRun
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        level = try c.decodeIfPresent(String.self, forKey: .level)
        provider = try c.decodeIfPresent(String.self, forKey: .provider) ?? ""
        model = try c.decodeIfPresent(String.self, forKey: .model)
        effort = try c.decodeIfPresent(String.self, forKey: .effort)
        applied = try c.decodeIfPresent(Bool.self, forKey: .applied) ?? false
        escalated = try c.decodeIfPresent(Bool.self, forKey: .escalated) ?? false
        reasons = try c.decodeIfPresent([String].self, forKey: .reasons) ?? []
        policyVersion = try c.decodeIfPresent(Int.self, forKey: .policyVersion) ?? 0
        decidedAt = try c.decodeIfPresent(String.self, forKey: .decidedAt) ?? ""
        relaxedRun = try? c.decodeIfPresent(String.self, forKey: .relaxedRun)
    }
}

// MARK: - list/page responses

/// A user-created task list as returned by `GET /task-lists`. `runningTasks` and `completed`
/// are server-derived navigation state: a busy list stays active even when its other tasks are
/// done, and an empty list is never considered completed.
public struct TaskListSummary: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let title: String
    public let createdAt: String?
    public let updatedAt: String?
    public let runningTasks: Int?
    public let completed: Bool?
    /// How many of its tasks are filed under no project. A list with tasks and none outside a
    /// project is that project's, reached from its page (`TaskListLogic.isProjectOnlyList`).
    public let tasksOutsideProjects: Int?
    public let counts: TaskListCounts?

    public var taskCount: Int { counts?.tasks ?? 0 }

    enum CodingKeys: String, CodingKey {
        case id, title, createdAt, updatedAt, runningTasks, completed, tasksOutsideProjects
        case counts = "_count"
    }
}

/// The project a task is filed under, as the detail read names it.
public struct TaskProjectRef: Codable, Equatable, Sendable {
    public let id: String
    public let title: String
    /// OPEN / DONE / CANCELLED.
    public let status: String?
}

public struct TaskListCounts: Codable, Equatable, Sendable {
    public let tasks: Int?
}

/// A named list detail. Its task rows use the same list shape as `GET /tasks`, including live
/// run/dependency overlays, so the native list can render either endpoint identically.
public struct TaskListDetail: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let title: String
    public let createdAt: String?
    public let updatedAt: String?
    public let tasks: [TaskItem]
}

/// Aggregate counts are scoped to the selected list (or No list), but deliberately ignore the
/// active status/search filter. This keeps the filter badges and progress summary stable.
public struct TaskPageCounts: Codable, Equatable, Sendable {
    public let total: Int
    public let open: Int
    public let inProgress: Int
    public let done: Int
    public let failed: Int
    public let cancelled: Int
    public let running: Int
    public let queued: Int
    public let runnable: Int
    /// Only on the `projectId=none` scope: how many of the owner's tasks are on project pages.
    public let inProjects: TaskInProjectsCount?
}

/// The one sentence the Tasks page says about the work it does not list.
public struct TaskInProjectsCount: Codable, Equatable, Sendable {
    public let tasks: Int
    public let projects: Int
    public init(tasks: Int, projects: Int) {
        self.tasks = tasks
        self.projects = projects
    }
}

/// `GET /tasks/active`: Happening now — capped, with the true total beside it.
public struct ActiveTasksPage: Codable, Equatable, Sendable {
    public let items: [TaskItem]
    public let total: Int
    public let truncated: Bool
}

/// `GET /tasks/labels`: every label in scope with its tallies, capped with the count it was cut
/// from — the web's Batches table.
public struct TaskLabelSummary: Codable, Equatable, Sendable {
    public let items: [TaskLabelRow]
    public let labelTotal: Int
    public let truncated: Bool
}

public struct TaskLabelRow: Codable, Equatable, Sendable {
    public let label: String
    public let total: Int
    public let open: Int
    public let inProgress: Int
    public let done: Int
    public let failed: Int
    public let cancelled: Int
}

/// How much aggregate metadata `GET /tasks/page` should compute. `.full` omits the query parameter
/// and keeps the legacy response; `.total` skips the scope-wide status/runnable block, and `.none`
/// returns rows + cursor only (the mode used for later pages and cheap reconciliation).
///
/// This enum is deliberately passed non-optionally with a `.full` default. If its parameter were
/// optional, Swift would interpret a call written `counts: .none` as `Optional.none` and silently
/// omit the query item instead of selecting the wire's `counts=none` mode.
public enum TaskPageCountsMode: String, Codable, Equatable, Sendable {
    case full
    case none
    case total
}

/// Cursor page returned by `GET /tasks/page`. The cursor is opaque and must be passed back as-is.
/// `total` is absent for `counts=none`; `counts` is absent for both reduced aggregate modes.
public struct TaskPage: Codable, Equatable, Sendable {
    public let items: [TaskItem]
    public let nextCursor: String?
    public let total: Int?
    public let counts: TaskPageCounts?
}

// MARK: - requests

/// POST /tasks
public struct CreateTaskRequest: Encodable, Sendable {
    public let title: String
    public let description: String?
    public let assigneeId: String?
    public let listId: String?
    public let dueDate: String?
    public let dependsOnTaskIds: [String]?
    public let autoRunWhenReady: Bool?
    public init(title: String, description: String? = nil, assigneeId: String? = nil,
                listId: String? = nil, dueDate: String? = nil,
                dependsOnTaskIds: [String]? = nil, autoRunWhenReady: Bool? = nil) {
        self.title = title
        self.description = description
        self.assigneeId = assigneeId
        self.listId = listId
        self.dueDate = dueDate
        self.dependsOnTaskIds = dependsOnTaskIds
        self.autoRunWhenReady = autoRunWhenReady
    }
}

/// PATCH /tasks/:id — `assigneeId`/`listId`/`dueDate`/`engine`/`provider`/`model`/`modelHint`/
/// `modelHintReason` are three-state (omit / null=clear / set), mirroring `UpdateTaskDto` where
/// they're typed `string | null`.
/// `dependsOnTaskIds` replaces the complete prerequisite set when present: nil omits the field,
/// [] clears it.
public struct UpdateTaskRequest: Encodable, Sendable {
    public var title: String?
    public var description: String?
    public var status: TaskStatus?
    public var assigneeId: FieldUpdate<String>
    public var listId: FieldUpdate<String>
    public var dueDate: FieldUpdate<String>
    /// The engine pin and the provider pin of it: a provider named without an engine pins the engine it
    /// runs on by default; an engine named alone keeps the provider pin, which has to be one it runs.
    public var engine: FieldUpdate<String>
    public var provider: FieldUpdate<String>
    public var model: FieldUpdate<String>
    public var dependsOnTaskIds: [String]?
    public var autoRunWhenReady: Bool?
    /// `supersededByTaskId`/`terminalReason` are three-state like the four above, and the two are
    /// one edit: a row that names a successor or a terminal reason is retired, and CLEARING both in
    /// the same request as a status write is what `TasksService.update`'s SU4 guard asks for before
    /// it will let a replaced attempt go back to OPEN. `TaskReopen.request` is the caller that does
    /// exactly that; nothing else here writes either field.
    public var supersededByTaskId: FieldUpdate<String>
    public var terminalReason: FieldUpdate<String>
    /// `Start at`: an ISO instant schedules the one start, `.clear` cancels it.
    public var runAt: FieldUpdate<String>
    /// The acceptance block. The command and its exit code are one field in every sense that matters
    /// (`TaskAcceptanceDraft.patch` writes both or neither).
    public var acceptanceCriteria: FieldUpdate<String>
    public var acceptanceCommand: FieldUpdate<String>
    public var acceptanceExpectedExitCode: FieldUpdate<Int>
    /// The tier suggested for the task and its reason (`TaskDetailLogic.modelHintRequest` writes
    /// both: a tier picked by hand clears the reason that argued for another).
    public var modelHint: FieldUpdate<String>
    public var modelHintReason: FieldUpdate<String>
    /// §12.15 P-C2: false is the owner's Remove exemption; true needs a reason. Nil leaves it.
    public var landingCheckExempt: Bool?
    public var landingCheckExemptReason: String?

    public init(title: String? = nil, description: String? = nil, status: TaskStatus? = nil,
                assigneeId: FieldUpdate<String> = .keep, listId: FieldUpdate<String> = .keep,
                dueDate: FieldUpdate<String> = .keep, engine: FieldUpdate<String> = .keep,
                provider: FieldUpdate<String> = .keep,
                model: FieldUpdate<String> = .keep, dependsOnTaskIds: [String]? = nil,
                autoRunWhenReady: Bool? = nil,
                supersededByTaskId: FieldUpdate<String> = .keep,
                terminalReason: FieldUpdate<String> = .keep,
                runAt: FieldUpdate<String> = .keep,
                acceptanceCriteria: FieldUpdate<String> = .keep,
                acceptanceCommand: FieldUpdate<String> = .keep,
                acceptanceExpectedExitCode: FieldUpdate<Int> = .keep,
                modelHint: FieldUpdate<String> = .keep,
                modelHintReason: FieldUpdate<String> = .keep,
                landingCheckExempt: Bool? = nil, landingCheckExemptReason: String? = nil) {
        self.landingCheckExempt = landingCheckExempt
        self.landingCheckExemptReason = landingCheckExemptReason
        self.title = title
        self.description = description
        self.status = status
        self.assigneeId = assigneeId
        self.listId = listId
        self.dueDate = dueDate
        self.engine = engine
        self.provider = provider
        self.model = model
        self.dependsOnTaskIds = dependsOnTaskIds
        self.autoRunWhenReady = autoRunWhenReady
        self.supersededByTaskId = supersededByTaskId
        self.terminalReason = terminalReason
        self.runAt = runAt
        self.acceptanceCriteria = acceptanceCriteria
        self.acceptanceCommand = acceptanceCommand
        self.acceptanceExpectedExitCode = acceptanceExpectedExitCode
        self.modelHint = modelHint
        self.modelHintReason = modelHintReason
    }

    enum CodingKeys: String, CodingKey {
        case title, description, status, assigneeId, listId, dueDate, engine, provider, model
        case dependsOnTaskIds, autoRunWhenReady
        case supersededByTaskId, terminalReason
        case runAt, acceptanceCriteria, acceptanceCommand, acceptanceExpectedExitCode
        case modelHint, modelHintReason
        case landingCheckExempt, landingCheckExemptReason
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(title, forKey: .title)
        try c.encodeIfPresent(description, forKey: .description)
        try c.encodeIfPresent(status, forKey: .status)
        try assigneeId.encode(into: &c, forKey: .assigneeId)
        try listId.encode(into: &c, forKey: .listId)
        try dueDate.encode(into: &c, forKey: .dueDate)
        try engine.encode(into: &c, forKey: .engine)
        try provider.encode(into: &c, forKey: .provider)
        try model.encode(into: &c, forKey: .model)
        try c.encodeIfPresent(dependsOnTaskIds, forKey: .dependsOnTaskIds)
        try c.encodeIfPresent(autoRunWhenReady, forKey: .autoRunWhenReady)
        try supersededByTaskId.encode(into: &c, forKey: .supersededByTaskId)
        try terminalReason.encode(into: &c, forKey: .terminalReason)
        try runAt.encode(into: &c, forKey: .runAt)
        try acceptanceCriteria.encode(into: &c, forKey: .acceptanceCriteria)
        try acceptanceCommand.encode(into: &c, forKey: .acceptanceCommand)
        try acceptanceExpectedExitCode.encode(into: &c, forKey: .acceptanceExpectedExitCode)
        try modelHint.encode(into: &c, forKey: .modelHint)
        try modelHintReason.encode(into: &c, forKey: .modelHintReason)
        try c.encodeIfPresent(landingCheckExempt, forKey: .landingCheckExempt)
        try c.encodeIfPresent(landingCheckExemptReason, forKey: .landingCheckExemptReason)
    }
}

/// POST /tasks/:id/execute — the body of one Run now.
///
/// `triggerId` names the PRESS, not the run: the server keys this request's receipt on it, so every
/// resend of one press — the 401 refresh-and-retry inside `APIClient.send`, a resend after a
/// timeout, a second press over a visible failure — is answered from the first one's answer instead
/// of starting a second run. A client that sends no body at all keeps working exactly as it did and
/// is owed no such promise: a name the server minted is one this client never saw and cannot repeat.
public struct RunTaskRequest: Encodable, Sendable {
    public let triggerId: String
    public init(triggerId: String) { self.triggerId = triggerId }
}

/// POST /tasks/batch-execute — `maxConcurrent` caps only this batch, not any runner's cap.
/// `triggerId` names the press, as `RunTaskRequest` does for one task: drawn at the gesture
/// (`PublicID.newToken`), so a resent request is the same press rather than a second batch.
public struct BatchExecuteRequest: Encodable, Sendable {
    public let taskIds: [String]
    public let maxConcurrent: Int?
    public let triggerId: String
    public init(taskIds: [String], maxConcurrent: Int? = nil, triggerId: String) {
        self.taskIds = taskIds
        self.maxConcurrent = maxConcurrent
        self.triggerId = triggerId
    }
}

/// POST /tasks/batch-delete
public struct BatchDeleteRequest: Encodable, Sendable {
    public let taskIds: [String]
    public init(taskIds: [String]) { self.taskIds = taskIds }
}

/// POST /task-lists/:id/console — the list's steering session, resolved or created.
public struct TaskListConsole: Decodable, Sendable {
    public let sessionId: String
}

/// POST /tasks/batch-stop
public struct BatchStopRequest: Encodable, Sendable {
    public let taskIds: [String]
    public init(taskIds: [String]) { self.taskIds = taskIds }
}

/// POST /tasks/batch-assign — `assigneeId` nil clears the assignment (sent as explicit null,
/// never omitted: batch-assign always sets, there is no "leave unchanged").
public struct BatchAssignRequest: Encodable, Sendable {
    public let taskIds: [String]
    public let assigneeId: String?
    public init(taskIds: [String], assigneeId: String?) {
        self.taskIds = taskIds
        self.assigneeId = assigneeId
    }
    enum CodingKeys: String, CodingKey { case taskIds, assigneeId }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(taskIds, forKey: .taskIds)
        if let assigneeId { try c.encode(assigneeId, forKey: .assigneeId) }
        else { try c.encodeNil(forKey: .assigneeId) }
    }
}

/// POST /tasks/:id/comments — `mentions` are agent ids @-mentioned (notified + triggered).
public struct CreateTaskCommentRequest: Encodable, Sendable {
    public let body: String
    public let mentions: [String]?
    public init(body: String, mentions: [String]? = nil) {
        self.body = body
        self.mentions = mentions
    }
}

/// POST /tasks/:id/dependencies
public struct AddDependencyRequest: Encodable, Sendable {
    public let dependsOnTaskId: String
    public init(dependsOnTaskId: String) { self.dependsOnTaskId = dependsOnTaskId }
}

import Foundation

// Agent-First Landing models (docs/design/agent-first-landing.md §6, §7, §10.1, §10.3).
// Decoded tolerantly so forward-compatible server fields or unknown enum values never fail a list.

/// Authority governing whether verified candidates merge automatically or wait for owner approval.
public enum LandingAuthority: String, Codable, Equatable, Sendable, CaseIterable {
    case automatic = "AUTOMATIC"
    case askOwner = "ASK_OWNER"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = LandingAuthority(rawValue: raw) ?? .askOwner
    }
}

/// Optional non-negotiable guardrail floor pinned by the owner (D1).
public enum HardGuardrailSpec: Codable, Equatable, Sendable, Identifiable {
    case shell(name: String, command: String, cwd: String? = nil, expectedExitCode: Int? = nil)
    case requireGithubPr

    public var id: String {
        switch self {
        case .requireGithubPr:
            return "REQUIRE_GITHUB_PR"
        case let .shell(name, command, cwd, expectedExitCode):
            return "SHELL:\(name):\(command):\(cwd ?? ""):\(expectedExitCode.map(String.init) ?? "")"
        }
    }

    public var kind: String {
        switch self {
        case .shell: return "SHELL"
        case .requireGithubPr: return "REQUIRE_GITHUB_PR"
        }
    }

    private enum CodingKeys: String, CodingKey {
        case kind, name, command, cwd, expectedExitCode
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try c.decode(String.self, forKey: .kind)
        switch kind {
        case "REQUIRE_GITHUB_PR":
            self = .requireGithubPr
        case "SHELL":
            let name = try c.decode(String.self, forKey: .name)
            let command = try c.decode(String.self, forKey: .command)
            let cwd = try c.decodeIfPresent(String.self, forKey: .cwd)
            let expectedExitCode = try c.decodeIfPresent(Int.self, forKey: .expectedExitCode)
            self = .shell(name: name, command: command, cwd: cwd, expectedExitCode: expectedExitCode)
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .kind, in: c, debugDescription: "Unsupported hard guardrail kind: \(kind)")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .requireGithubPr:
            try c.encode("REQUIRE_GITHUB_PR", forKey: .kind)
        case let .shell(name, command, cwd, expectedExitCode):
            try c.encode("SHELL", forKey: .kind)
            try c.encode(name, forKey: .name)
            try c.encode(command, forKey: .command)
            try c.encodeIfPresent(cwd, forKey: .cwd)
            try c.encodeIfPresent(expectedExitCode, forKey: .expectedExitCode)
        }
    }

    public static func parse(_ value: JSONValue) -> HardGuardrailSpec? {
        guard case .object(let obj) = value, let kind = obj["kind"]?.stringValue else { return nil }
        switch kind {
        case "REQUIRE_GITHUB_PR":
            return .requireGithubPr
        case "SHELL":
            guard let name = obj["name"]?.stringValue, let command = obj["command"]?.stringValue else { return nil }
            return .shell(name: name, command: command, cwd: obj["cwd"]?.stringValue,
                          expectedExitCode: obj["expectedExitCode"]?.intValue)
        default:
            return nil
        }
    }
}

/// Policy proposal carried inside `project_request_start` and `POST /projects/:id/start` (§10.3).
public struct ProjectLandingPolicyInput: Codable, Equatable, Sendable {
    public let upstreamRef: String?
    public let authority: LandingAuthority?
    public let policyText: String
    public let hardGuardrails: [HardGuardrailSpec]?
    /// Optional count of verified Repo Wiki guides cited when the coordinator proposed this policy.
    public let verifiedWikiCount: Int?

    public init(upstreamRef: String? = nil, authority: LandingAuthority? = nil,
                policyText: String, hardGuardrails: [HardGuardrailSpec]? = nil,
                verifiedWikiCount: Int? = nil) {
        self.upstreamRef = upstreamRef
        self.authority = authority
        self.policyText = policyText
        self.hardGuardrails = hardGuardrails
        self.verifiedWikiCount = verifiedWikiCount
    }

    private enum CodingKeys: String, CodingKey {
        case upstreamRef, authority, policyText, hardGuardrails, verifiedWikiCount
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        upstreamRef = try? c.decodeIfPresent(String.self, forKey: .upstreamRef)
        authority = try? c.decodeIfPresent(LandingAuthority.self, forKey: .authority)
        policyText = try c.decodeIfPresent(String.self, forKey: .policyText) ?? ""
        hardGuardrails = try? c.decodeIfPresent([HardGuardrailSpec].self, forKey: .hardGuardrails)
        verifiedWikiCount = try? c.decodeIfPresent(Int.self, forKey: .verifiedWikiCount)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(upstreamRef, forKey: .upstreamRef)
        try c.encodeIfPresent(authority, forKey: .authority)
        try c.encode(policyText, forKey: .policyText)
        try c.encodeIfPresent(hardGuardrails, forKey: .hardGuardrails)
    }

    public static func parse(_ value: JSONValue?) -> ProjectLandingPolicyInput? {
        guard case .object(let obj)? = value,
              let policyText = obj["policyText"]?.stringValue else { return nil }
        let authority = obj["authority"]?.stringValue.flatMap(LandingAuthority.init(rawValue:))
        let guardrails: [HardGuardrailSpec]?
        if case .array(let items)? = obj["hardGuardrails"] {
            guardrails = items.compactMap(HardGuardrailSpec.parse)
        } else {
            guardrails = nil
        }
        return ProjectLandingPolicyInput(
            upstreamRef: obj["upstreamRef"]?.stringValue,
            authority: authority,
            policyText: policyText,
            hardGuardrails: guardrails,
            verifiedWikiCount: obj["verifiedWikiCount"]?.intValue)
    }
}

/// Body of `PATCH /projects/:id/landing-policy` (owner-interactive only, §9.3, §10.3).
public struct UpdateProjectLandingPolicyBody: Encodable, Equatable, Sendable {
    public let upstreamRef: String?
    public let authority: LandingAuthority?
    public let policyText: String?
    public let hardGuardrails: [HardGuardrailSpec]?

    public init(upstreamRef: String? = nil, authority: LandingAuthority? = nil,
                policyText: String? = nil, hardGuardrails: [HardGuardrailSpec]? = nil) {
        self.upstreamRef = upstreamRef
        self.authority = authority
        self.policyText = policyText
        self.hardGuardrails = hardGuardrails
    }

    public var isEmpty: Bool {
        upstreamRef == nil && authority == nil && policyText == nil && hardGuardrails == nil
    }
}

/// Owner-confirmed landing ruler for a project (`GET` / `PATCH /projects/:id/landing-policy`).
public struct ProjectLandingPolicy: Codable, Equatable, Sendable {
    public let id: String?
    public let projectId: String
    /// Effective upstream ref (`ProjectCodebase.upstreamRef` once bound, else `pendingUpstreamRef` or `refs/heads/main`).
    public let upstreamRef: String
    public let pendingUpstreamRef: String?
    public let authority: LandingAuthority
    public let policyText: String
    public let hardGuardrails: [HardGuardrailSpec]
    /// Read-only synthesized guardrail from legacy `ProjectCodebase.mergeCheckCommand` on unmigrated v1 projects (D6).
    public let legacyMergeCheckGuardrail: HardGuardrailSpec?
    public let policyRevision: Int
    public let confirmedAt: String?
    public let confirmedByUserId: String?
    public let updatedAt: String?

    public var isConfirmed: Bool { confirmedAt != nil }

    public var effectiveHardGuardrails: [HardGuardrailSpec] {
        if let legacy = legacyMergeCheckGuardrail {
            return [legacy] + hardGuardrails
        }
        return hardGuardrails
    }

    public init(id: String? = nil, projectId: String, upstreamRef: String = "refs/heads/main",
                pendingUpstreamRef: String? = nil, authority: LandingAuthority = .askOwner,
                policyText: String = "", hardGuardrails: [HardGuardrailSpec] = [],
                legacyMergeCheckGuardrail: HardGuardrailSpec? = nil, policyRevision: Int = 0,
                confirmedAt: String? = nil, confirmedByUserId: String? = nil, updatedAt: String? = nil) {
        self.id = id
        self.projectId = projectId
        self.upstreamRef = upstreamRef
        self.pendingUpstreamRef = pendingUpstreamRef
        self.authority = authority
        self.policyText = policyText
        self.hardGuardrails = hardGuardrails
        self.legacyMergeCheckGuardrail = legacyMergeCheckGuardrail
        self.policyRevision = policyRevision
        self.confirmedAt = confirmedAt
        self.confirmedByUserId = confirmedByUserId
        self.updatedAt = updatedAt
    }

    private struct LenientGuardrail: Decodable {
        let value: HardGuardrailSpec?
        init(from decoder: Decoder) throws { value = try? HardGuardrailSpec(from: decoder) }
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try? c.decodeIfPresent(String.self, forKey: .id)
        projectId = try c.decodeIfPresent(String.self, forKey: .projectId) ?? ""
        upstreamRef = try c.decodeIfPresent(String.self, forKey: .upstreamRef) ?? "refs/heads/main"
        pendingUpstreamRef = try? c.decodeIfPresent(String.self, forKey: .pendingUpstreamRef)
        authority = (try? c.decodeIfPresent(LandingAuthority.self, forKey: .authority)) ?? .askOwner
        policyText = try c.decodeIfPresent(String.self, forKey: .policyText) ?? ""
        hardGuardrails = ((try? c.decodeIfPresent([LenientGuardrail].self, forKey: .hardGuardrails)) ?? [])
            .compactMap(\.value)
        legacyMergeCheckGuardrail = try? c.decodeIfPresent(HardGuardrailSpec.self, forKey: .legacyMergeCheckGuardrail)
        policyRevision = try c.decodeIfPresent(Int.self, forKey: .policyRevision) ?? 0
        confirmedAt = try? c.decodeIfPresent(String.self, forKey: .confirmedAt)
        confirmedByUserId = try? c.decodeIfPresent(String.self, forKey: .confirmedByUserId)
        updatedAt = try? c.decodeIfPresent(String.self, forKey: .updatedAt)
    }
}

/// Closed state machine for `ProjectLandingCandidate` (§7.2).
public enum ProjectLandingCandidateState: String, Codable, Equatable, Sendable, CaseIterable {
    case preparing = "PREPARING"
    case planning = "PLANNING"
    case verifying = "VERIFYING"
    case judging = "JUDGING"
    case awaitingOwner = "AWAITING_OWNER"
    case queuedToLand = "QUEUED_TO_LAND"
    case landing = "LANDING"
    case pullRequest = "PULL_REQUEST"
    case landed = "LANDED"
    case conflict = "CONFLICT"
    case failed = "FAILED"
    case declined = "DECLINED"
    case cancelled = "CANCELLED"
    case superseded = "SUPERSEDED"
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = ProjectLandingCandidateState(rawValue: raw) ?? .unknown
    }

    public var isTerminal: Bool {
        switch self {
        case .landed, .conflict, .failed, .declined, .cancelled, .superseded:
            return true
        default:
            return false
        }
    }

    public var isCancellable: Bool {
        switch self {
        case .preparing, .planning, .verifying, .judging, .awaitingOwner, .queuedToLand, .landing, .pullRequest:
            return true
        default:
            return false
        }
    }
}

/// Verdict signed by the Policy Agent during Turn 2 `JUDGING` (D2).
public enum GateVerdict: String, Codable, Equatable, Sendable {
    case pass = "PASS"
    case fail = "FAIL"
    case needsOwner = "NEEDS_OWNER"
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = GateVerdict(rawValue: raw) ?? .unknown
    }
}

/// Risk level emitted by Policy Agent Turn 1 (`PLANNING`).
public enum LandingPlanRiskLevel: String, Codable, Equatable, Sendable {
    case low = "LOW"
    case medium = "MEDIUM"
    case high = "HIGH"
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = LandingPlanRiskLevel(rawValue: raw) ?? .unknown
    }
}

/// Step modality in an InspectionPlan (§6.4).
public enum LandingPlanStepKind: String, Codable, Equatable, Sendable {
    case shell = "SHELL"
    case agentCheck = "AGENT_CHECK"
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = LandingPlanStepKind(rawValue: raw) ?? .unknown
    }
}

/// Execution status of one `ProjectLandingPlanStep`.
public enum LandingPlanStepStatus: String, Codable, Equatable, Sendable {
    case pending = "PENDING"
    case running = "RUNNING"
    case passed = "PASSED"
    case failed = "FAILED"
    case inconclusive = "INCONCLUSIVE"
    case needsOwner = "NEEDS_OWNER"
    case reused = "REUSED"
    case fastCarried = "FAST_CARRIED"
    case skippedUpstreamFail = "SKIPPED_UPSTREAM_FAIL"
    case cancelled = "CANCELLED"
    /// Fails the same way on main (the baseline view matched): does not count against the change.
    case preexisting = "PREEXISTING"
    /// Replaced or dropped by a reviewer amendment: history only, never counted.
    case amended = "AMENDED"
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = LandingPlanStepStatus(rawValue: raw) ?? .unknown
    }

    public var isGreen: Bool { self == .passed || self == .reused || self == .fastCarried }
    public var isRed: Bool { self == .failed || self == .inconclusive }
    /// Web `stepNeverRan`: skipped behind a red, still pending, or cancelled.
    public var neverRan: Bool { self == .skippedUpstreamFail || self == .pending || self == .cancelled }
}

/// `ProjectLandingCandidate.verification`: whether the plan's current checks are done (missing from an older server).
public enum LandingCandidateVerification: String, Codable, Equatable, Sendable {
    case inProgress = "IN_PROGRESS"
    case complete = "COMPLETE"
    case incomplete = "INCOMPLETE"
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = LandingCandidateVerification(rawValue: raw) ?? .unknown
    }
}

/// How a failing SHELL step compared in the baseline view (main's files, candidate HEAD): `SAME` made it PREEXISTING.
public struct LandingStepBaseline: Codable, Equatable, Sendable {
    /// `RUNNING` while main is being checked, else the server's baseline outcome.
    public let outcome: String
    /// The candidate's base commit, shortened to 7 characters.
    public let baseSha7: String
    public let exitCode: Int?
    /// The problem lines both runs share.
    public let summary: String?

    public init(outcome: String, baseSha7: String = "", exitCode: Int? = nil, summary: String? = nil) {
        self.outcome = outcome
        self.baseSha7 = baseSha7
        self.exitCode = exitCode
        self.summary = summary
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        outcome = (try? c.decodeIfPresent(String.self, forKey: .outcome)) ?? ""
        baseSha7 = (try? c.decodeIfPresent(String.self, forKey: .baseSha7)) ?? ""
        exitCode = (try? c.decodeIfPresent(Int.self, forKey: .exitCode)) ?? nil
        summary = (try? c.decodeIfPresent(String.self, forKey: .summary)) ?? nil
    }
}

/// Where a sandboxed SHELL step runs (`ShellStepSandboxSpec`, agent-first-landing.md §6.4.1): no image means the
/// default image, no cpu the default size.
public struct LandingStepSandbox: Codable, Equatable, Sendable {
    /// "macos" or "windows"; nil for Linux.
    public let kind: String?
    public let image: String?
    public let cpu: Double?

    public init(kind: String? = nil, image: String? = nil, cpu: Double? = nil) {
        self.kind = kind
        self.image = image
        self.cpu = cpu
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = try? c.decodeIfPresent(String.self, forKey: .kind)
        image = try? c.decodeIfPresent(String.self, forKey: .image)
        cpu = try? c.decodeIfPresent(Double.self, forKey: .cpu)
    }

    /// The system's own name; nil for Linux, and for a kind this build does not know.
    public var system: String? { kind.flatMap { ["macos": "macOS", "windows": "Windows"][$0] } }
}

/// Step spec inside `ProjectLandingPlanStep` (unifies `ShellInspectionStep` and `AgentInspectionStep`).
public struct LandingPlanStepSpec: Codable, Equatable, Sendable {
    public let kind: String?
    public let id: String?
    public let name: String?
    public let why: String?
    // SHELL fields
    public let command: String?
    public let cwd: String?
    public let expectedExitCode: Int?
    public let fromHardGuardrail: Bool?
    /// Present when the step runs in its own Orbit sandbox rather than on the runner host.
    public let sandbox: LandingStepSandbox?
    // AGENT_CHECK fields
    public let mode: String?
    public let instructions: String?
    public let focusPaths: [String]?
    public let expectedEvidence: String?

    public init(kind: String? = nil, id: String? = nil, name: String? = nil, why: String? = nil,
                command: String? = nil, cwd: String? = nil, expectedExitCode: Int? = nil,
                fromHardGuardrail: Bool? = nil, sandbox: LandingStepSandbox? = nil, mode: String? = nil,
                instructions: String? = nil, focusPaths: [String]? = nil, expectedEvidence: String? = nil) {
        self.kind = kind
        self.id = id
        self.name = name
        self.why = why
        self.command = command
        self.cwd = cwd
        self.expectedExitCode = expectedExitCode
        self.fromHardGuardrail = fromHardGuardrail
        self.sandbox = sandbox
        self.mode = mode
        self.instructions = instructions
        self.focusPaths = focusPaths
        self.expectedEvidence = expectedEvidence
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = try? c.decodeIfPresent(String.self, forKey: .kind)
        id = try? c.decodeIfPresent(String.self, forKey: .id)
        name = try? c.decodeIfPresent(String.self, forKey: .name)
        why = try? c.decodeIfPresent(String.self, forKey: .why)
        command = try? c.decodeIfPresent(String.self, forKey: .command)
        cwd = try? c.decodeIfPresent(String.self, forKey: .cwd)
        expectedExitCode = try? c.decodeIfPresent(Int.self, forKey: .expectedExitCode)
        fromHardGuardrail = try? c.decodeIfPresent(Bool.self, forKey: .fromHardGuardrail)
        sandbox = try? c.decodeIfPresent(LandingStepSandbox.self, forKey: .sandbox)
        mode = try? c.decodeIfPresent(String.self, forKey: .mode)
        instructions = try? c.decodeIfPresent(String.self, forKey: .instructions)
        focusPaths = try? c.decodeIfPresent([String].self, forKey: .focusPaths)
        expectedEvidence = try? c.decodeIfPresent(String.self, forKey: .expectedEvidence)
    }
}

/// Repo Wiki source cited by Policy Agent Turn 1.
public struct LandingWikiSource: Codable, Equatable, Sendable, Identifiable {
    public let wikiId: String
    public let title: String
    public let verified: Bool

    public var id: String { wikiId }

    public init(wikiId: String, title: String, verified: Bool) {
        self.wikiId = wikiId
        self.title = title
        self.verified = verified
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        wikiId = try c.decodeIfPresent(String.self, forKey: .wikiId) ?? ""
        title = try c.decodeIfPresent(String.self, forKey: .title) ?? ""
        verified = try c.decodeIfPresent(Bool.self, forKey: .verified) ?? false
    }
}

/// Major repo check intentionally omitted by the Policy Agent with diff-based rationale.
public struct LandingSkippedCheck: Codable, Equatable, Sendable, Identifiable {
    public let checkName: String
    public let reason: String

    public var id: String { "\(checkName)|\(reason)" }

    public init(checkName: String, reason: String) {
        self.checkName = checkName
        self.reason = reason
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        checkName = try c.decodeIfPresent(String.self, forKey: .checkName) ?? ""
        reason = try c.decodeIfPresent(String.self, forKey: .reason) ?? ""
    }
}

/// Source commit included in a `ProjectLandingCandidate`.
public struct LandingSourceCommit: Codable, Equatable, Sendable {
    public let taskId: String?
    public let sha: String
    public let ref: String?

    public init(taskId: String? = nil, sha: String, ref: String? = nil) {
        self.taskId = taskId
        self.sha = sha
        self.ref = ref
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        taskId = try? c.decodeIfPresent(String.self, forKey: .taskId)
        sha = try c.decodeIfPresent(String.self, forKey: .sha) ?? ""
        ref = try? c.decodeIfPresent(String.self, forKey: .ref)
    }
}

/// One persisted plan step and its immutable Verification Receipt (`project_landing_plan_step`).
public struct ProjectLandingPlanStep: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let planId: String
    public let candidateId: String
    public let stageIndex: Int
    public let kind: LandingPlanStepKind
    public let name: String
    public let why: String
    public let spec: LandingPlanStepSpec?
    public let fromHardGuardrail: Bool
    public let status: LandingPlanStepStatus
    public let integrationJobId: String?
    public let verifierSessionId: String?
    public let verifierRetryCount: Int
    public let reusedStepId: String?
    public let originalReceiptBaseSha: String?
    public let exitCode: Int?
    public let summary: String?
    public let evidenceFileIds: [String]
    public let outputMovedAt: String?
    /// Read-derived liveness (§7.3): true when step is RUNNING and `outputMovedAt` is > 15m old.
    public let quiet: Bool
    /// Read-derived seconds since `outputMovedAt` when `quiet` is true, else nil.
    public let quietSeconds: Int?
    public let startedAt: String?
    public let finishedAt: String?
    /// Null until a failing run reports a comparison, and from an older server.
    public let baseline: LandingStepBaseline?
    /// On an AMENDED step: the step that replaced it, or nil when the amendment dropped it.
    public let amendedByStepId: String?

    public init(id: String, planId: String = "", candidateId: String = "", stageIndex: Int = 0,
                kind: LandingPlanStepKind = .shell, name: String, why: String = "",
                spec: LandingPlanStepSpec? = nil, fromHardGuardrail: Bool = false,
                status: LandingPlanStepStatus = .pending, integrationJobId: String? = nil,
                verifierSessionId: String? = nil, verifierRetryCount: Int = 0,
                reusedStepId: String? = nil, originalReceiptBaseSha: String? = nil,
                exitCode: Int? = nil, summary: String? = nil, evidenceFileIds: [String] = [],
                outputMovedAt: String? = nil, quiet: Bool = false, quietSeconds: Int? = nil,
                startedAt: String? = nil, finishedAt: String? = nil,
                baseline: LandingStepBaseline? = nil, amendedByStepId: String? = nil) {
        self.id = id
        self.planId = planId
        self.candidateId = candidateId
        self.stageIndex = stageIndex
        self.kind = kind
        self.name = name
        self.why = why
        self.spec = spec
        self.fromHardGuardrail = fromHardGuardrail
        self.status = status
        self.integrationJobId = integrationJobId
        self.verifierSessionId = verifierSessionId
        self.verifierRetryCount = verifierRetryCount
        self.reusedStepId = reusedStepId
        self.originalReceiptBaseSha = originalReceiptBaseSha
        self.exitCode = exitCode
        self.summary = summary
        self.evidenceFileIds = evidenceFileIds
        self.outputMovedAt = outputMovedAt
        self.quiet = quiet
        self.quietSeconds = quietSeconds
        self.startedAt = startedAt
        self.finishedAt = finishedAt
        self.baseline = baseline
        self.amendedByStepId = amendedByStepId
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        planId = try c.decodeIfPresent(String.self, forKey: .planId) ?? ""
        candidateId = try c.decodeIfPresent(String.self, forKey: .candidateId) ?? ""
        stageIndex = try c.decodeIfPresent(Int.self, forKey: .stageIndex) ?? 0
        kind = (try? c.decodeIfPresent(LandingPlanStepKind.self, forKey: .kind)) ?? .unknown
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        why = try c.decodeIfPresent(String.self, forKey: .why) ?? ""
        spec = try? c.decodeIfPresent(LandingPlanStepSpec.self, forKey: .spec)
        fromHardGuardrail = try c.decodeIfPresent(Bool.self, forKey: .fromHardGuardrail) ?? false
        status = (try? c.decodeIfPresent(LandingPlanStepStatus.self, forKey: .status)) ?? .unknown
        integrationJobId = try? c.decodeIfPresent(String.self, forKey: .integrationJobId)
        verifierSessionId = try? c.decodeIfPresent(String.self, forKey: .verifierSessionId)
        verifierRetryCount = try c.decodeIfPresent(Int.self, forKey: .verifierRetryCount) ?? 0
        reusedStepId = try? c.decodeIfPresent(String.self, forKey: .reusedStepId)
        originalReceiptBaseSha = try? c.decodeIfPresent(String.self, forKey: .originalReceiptBaseSha)
        exitCode = try? c.decodeIfPresent(Int.self, forKey: .exitCode)
        summary = try? c.decodeIfPresent(String.self, forKey: .summary)
        evidenceFileIds = (try? c.decodeIfPresent([String].self, forKey: .evidenceFileIds)) ?? []
        outputMovedAt = try? c.decodeIfPresent(String.self, forKey: .outputMovedAt)
        quiet = (try? c.decodeIfPresent(Bool.self, forKey: .quiet)) ?? false
        quietSeconds = try? c.decodeIfPresent(Int.self, forKey: .quietSeconds)
        startedAt = try? c.decodeIfPresent(String.self, forKey: .startedAt)
        finishedAt = try? c.decodeIfPresent(String.self, forKey: .finishedAt)
        baseline = (try? c.decodeIfPresent(LandingStepBaseline.self, forKey: .baseline)) ?? nil
        amendedByStepId = (try? c.decodeIfPresent(String.self, forKey: .amendedByStepId)) ?? nil
    }
}

/// One step a reviewer amendment replaced (`byStepId`), or dropped (nil).
public struct LandingPlanReplacedStep: Codable, Equatable, Sendable {
    public let stepId: String
    public let byStepId: String?
    public let why: String

    public init(stepId: String, byStepId: String? = nil, why: String = "") {
        self.stepId = stepId
        self.byStepId = byStepId
        self.why = why
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        stepId = (try? c.decodeIfPresent(String.self, forKey: .stepId)) ?? ""
        byStepId = (try? c.decodeIfPresent(String.self, forKey: .byStepId)) ?? nil
        why = (try? c.decodeIfPresent(String.self, forKey: .why)) ?? ""
    }
}

/// A step the reviewer replaced, with the name of the step that replaced it (nil when the amendment dropped it).
public struct LandingAmendedStep: Equatable, Sendable, Identifiable {
    public let step: ProjectLandingPlanStep
    public let replacedBy: String?
    public var id: String { step.id }

    public init(step: ProjectLandingPlanStep, replacedBy: String?) {
        self.step = step
        self.replacedBy = replacedBy
    }
}

/// One reviewer amendment of a landing plan (`policy_gate_amend_plan`).
public struct LandingPlanAmendment: Codable, Equatable, Sendable {
    public let round: Int
    public let reason: String
    public let replaced: [LandingPlanReplacedStep]

    public init(round: Int = 1, reason: String = "", replaced: [LandingPlanReplacedStep] = []) {
        self.round = round
        self.reason = reason
        self.replaced = replaced
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        round = (try? c.decodeIfPresent(Int.self, forKey: .round)) ?? 0
        reason = (try? c.decodeIfPresent(String.self, forKey: .reason)) ?? ""
        replaced = (try? c.decodeIfPresent([LandingPlanReplacedStep].self, forKey: .replaced)) ?? []
    }
}

/// Immutable InspectionPlan emitted by Policy Agent Turn 1 (`project_landing_plan`).
public struct ProjectLandingPlan: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let candidateId: String
    public let candidateCommitSha: String
    public let candidateTreeSha: String
    public let riskLevel: LandingPlanRiskLevel
    public let rationale: String
    public let staticDiffFindings: [String]
    public let wikiSourcesUsed: [LandingWikiSource]
    public let explicitlySkipped: [LandingSkippedCheck]
    public let requiresOwnerNote: String?
    public let amendments: [LandingPlanAmendment]
    public let origin: String?
    public let createdAt: String
    public let steps: [ProjectLandingPlanStep]

    public init(id: String, candidateId: String = "", candidateCommitSha: String = "",
                candidateTreeSha: String = "", riskLevel: LandingPlanRiskLevel = .low,
                rationale: String = "", staticDiffFindings: [String] = [],
                wikiSourcesUsed: [LandingWikiSource] = [],
                explicitlySkipped: [LandingSkippedCheck] = [],
                requiresOwnerNote: String? = nil, amendments: [LandingPlanAmendment] = [],
                origin: String? = nil,
                createdAt: String = "", steps: [ProjectLandingPlanStep] = []) {
        self.id = id
        self.candidateId = candidateId
        self.candidateCommitSha = candidateCommitSha
        self.candidateTreeSha = candidateTreeSha
        self.riskLevel = riskLevel
        self.rationale = rationale
        self.staticDiffFindings = staticDiffFindings
        self.wikiSourcesUsed = wikiSourcesUsed
        self.explicitlySkipped = explicitlySkipped
        self.requiresOwnerNote = requiresOwnerNote
        self.amendments = amendments
        self.origin = origin
        self.createdAt = createdAt
        self.steps = steps
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        candidateId = try c.decodeIfPresent(String.self, forKey: .candidateId) ?? ""
        candidateCommitSha = try c.decodeIfPresent(String.self, forKey: .candidateCommitSha) ?? ""
        candidateTreeSha = try c.decodeIfPresent(String.self, forKey: .candidateTreeSha) ?? ""
        riskLevel = (try? c.decodeIfPresent(LandingPlanRiskLevel.self, forKey: .riskLevel)) ?? .unknown
        rationale = try c.decodeIfPresent(String.self, forKey: .rationale) ?? ""
        staticDiffFindings = (try? c.decodeIfPresent([String].self, forKey: .staticDiffFindings)) ?? []
        wikiSourcesUsed = (try? c.decodeIfPresent([LandingWikiSource].self, forKey: .wikiSourcesUsed)) ?? []
        explicitlySkipped = (try? c.decodeIfPresent([LandingSkippedCheck].self, forKey: .explicitlySkipped)) ?? []
        requiresOwnerNote = try? c.decodeIfPresent(String.self, forKey: .requiresOwnerNote)
        amendments = (try? c.decodeIfPresent([LandingPlanAmendment].self, forKey: .amendments)) ?? []
        origin = try? c.decodeIfPresent(String.self, forKey: .origin)
        createdAt = try c.decodeIfPresent(String.self, forKey: .createdAt) ?? ""
        steps = (try? c.decodeIfPresent([ProjectLandingPlanStep].self, forKey: .steps)) ?? []
    }
}

/// `ownerActions` on a landing candidate: what the owner may do on an `AWAITING_OWNER` candidate.
public struct LandingCandidateOwnerActions: Codable, Equatable, Sendable {
    public let merge: Bool
    public let decline: Bool
    public let clearInjection: Bool

    public init(merge: Bool = true, decline: Bool = true, clearInjection: Bool = false) {
        self.merge = merge
        self.decline = decline
        self.clearInjection = clearInjection
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        merge = (try? c.decodeIfPresent(Bool.self, forKey: .merge)) ?? true
        decline = (try? c.decodeIfPresent(Bool.self, forKey: .decline)) ?? true
        clearInjection = (try? c.decodeIfPresent(Bool.self, forKey: .clearInjection)) ?? false
    }
}

/// Why the Policy Gate's `NEEDS_OWNER` verdict needs a person (2287): untrusted content that tried to steer the
/// gate (the owner reviews it; the coordinator never handles it), or a judgment the coordinator may work on first.
public enum LandingNeedsOwnerReason: String, Codable, Equatable, Sendable {
    case promptInjection = "PROMPT_INJECTION"
    case ownerJudgment = "OWNER_JUDGMENT"
    case unknown = "UNKNOWN"

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = LandingNeedsOwnerReason(rawValue: raw) ?? .unknown
    }
}

/// What the owner's decline means for the work (2293): the coordinator stops, or it revises and resubmits.
public enum LandingDeclineReasonKind: String, Codable, Equatable, Sendable {
    case doNotLand = "DO_NOT_LAND"
    case needsChanges = "NEEDS_CHANGES"
}

/// Who currently holds an awaiting-owner review.
public enum LandingReviewHolder: String, Codable, Equatable, Sendable {
    case coordinator = "COORDINATOR"
    case owner = "OWNER"
}

/// One candidate tree submitted to land into `upstreamRef` (`project_landing_candidate`).
public struct ProjectLandingCandidate: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let projectId: String
    public let codebaseId: String
    public let landingId: String
    public let landingSessionId: String?
    public let serialKey: String
    public let policyRevision: Int
    public let upstreamRef: String
    public let sourceTaskIds: [String]
    public let sourceCommits: [LandingSourceCommit]
    public let baseSha: String?
    public let candidateCommitSha: String?
    public let candidateTreeSha: String?
    public let candidateRef: String?
    public let state: ProjectLandingCandidateState
    public let reviewHolder: LandingReviewHolder?
    /// Why a `NEEDS_OWNER` verdict needs a person; nil for every other verdict and from an older server.
    public let needsOwnerReason: LandingNeedsOwnerReason?
    /// The owner's decline reason as recorded with the decline; nil when none was given or not DECLINED.
    public let declineReason: String?
    /// What the owner's decline means for the work; nil when not DECLINED, and on one declined before 2293.
    public let declineReasonKind: LandingDeclineReasonKind?
    /// On a DECLINED candidate: the coordinator's resubmission of the same work, derived at read time.
    public let replacedByCandidateId: String?
    public let failureCode: String?
    public let catchUpFromId: String?
    public let catchUpAttempt: Int
    public let policySessionId: String?
    public let policyRetryCount: Int
    public let gateVerdict: GateVerdict?
    public let gateSummary: String?
    public let pullRequestId: String?
    public let pullRequest: LandingPullRequestView?
    public let landedSha: String?
    /// Read-derived liveness (§7.3): true when any running step has `outputMovedAt` > 15 minutes old.
    public let quiet: Bool
    /// Maximum `quietSeconds` among quiet running steps, else nil.
    public let quietSeconds: Int?
    public let createdAt: String
    public let settledAt: String?
    public let plan: ProjectLandingPlan?
    /// The owner's actions on an `AWAITING_OWNER` candidate; nil in other states and from an older server.
    public let ownerActions: LandingCandidateOwnerActions?
    /// Whether the plan's current checks are done; nil from an older server.
    public let verification: LandingCandidateVerification?
    /// What changes for the owner once this lands, written by the reviewer for them; nil when none.
    public let ownerBrief: String?
    /// True while an owner approval waits for the serial line to free.
    public let approvalQueued: Bool
    /// When this candidate first entered `QUEUED_TO_LAND` (preserved across Smart Catch-Up).
    public let queuedToLandAt: String?
    /// 1-based FIFO position among `QUEUED_TO_LAND` candidates sharing `serialKey`.
    public let queuePosition: Int?
    /// Total `QUEUED_TO_LAND` candidates sharing `serialKey`.
    public let queueLength: Int?
    /// Authority that queued this candidate (`OWNER`, `AUTOMATIC`, `INHERITED_OWNER_APPROVAL`).
    public let queuedBy: String?
    /// True when the platform fast-carried this candidate onto a moved base with 0 extra LLM turns.
    public let fastCarried: Bool
    /// Base SHA the parent candidate was verified on before fast-carry.
    public let fastCarryFromBaseSha: String?
    /// Canonical SHA-256 patch digest of `baseSha..candidateCommitSha`.
    public let candidatePatchDigest: String?
    /// True when a durable owner approval carried automatically from an ancestor candidate.
    public let approvalCarried: Bool
    /// Who decided it, for a candidate its owner approved or declined.
    public var decidedById: String? = nil

    /// Merge is drawn unless the server says the merge door would refuse it (choice 9A); missing reads as allowed.
    /// An approval already queued behind the landing ahead is not pressed twice.
    public var ownerMayMerge: Bool { (ownerActions?.merge ?? true) && !approvalQueued }
    public var ownerMayDecline: Bool { ownerActions?.decline ?? true }
    /// E2: "It's safe · let agents continue" on a flagged prompt injection whose checks did not all finish.
    public var ownerMayClearInjection: Bool { ownerActions?.clearInjection == true }
    /// "What changes for you": the reviewer's brief for the owner, falling back to the plan's owner note.
    public var ownerBriefText: String? {
        for text in [ownerBrief, plan?.requiresOwnerNote] {
            if let trimmed = text?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty { return trimmed }
        }
        return nil
    }
    /// Frame F: agents are fixing a check before this can land (`FAILED` with `VERIFICATION_INCOMPLETE`).
    public var isAgentsFixing: Bool { state == .failed && failureCode == "VERIFICATION_INCOMPLETE" }
    /// A landing a newer one took over: "This landing moved on".
    public var isMovedOn: Bool { state == .superseded }
    /// The Policy Agent's live session while it is still writing the plan; nil once there is a plan to read.
    public var planningSessionId: String? {
        guard state == .planning, plan == nil, let id = policySessionId, !id.isEmpty else { return nil }
        return id
    }
    /// The plan's current steps: an AMENDED step was replaced by the reviewer and is history only.
    public var currentSteps: [ProjectLandingPlanStep] { (plan?.steps ?? []).filter { $0.status != .amended } }
    /// The steps the reviewer replaced, each with the name of the step that replaced it (nil when the amendment dropped it).
    public var amendedSteps: [LandingAmendedStep] {
        let all = plan?.steps ?? []
        var byAmendment: [String: String] = [:]
        for round in plan?.amendments ?? [] {
            for replaced in round.replaced { if let by = replaced.byStepId { byAmendment[replaced.stepId] = by } }
        }
        return all.filter { $0.status == .amended }.map { step in
            let by = step.amendedByStepId ?? byAmendment[step.id]
            return LandingAmendedStep(step: step, replacedBy: by.flatMap { id in all.first { $0.id == id }?.name })
        }
    }

    public init(id: String, projectId: String = "", codebaseId: String = "", landingId: String = "",
                landingSessionId: String? = nil, serialKey: String = "", policyRevision: Int = 1,
                upstreamRef: String = "refs/heads/main", sourceTaskIds: [String] = [],
                sourceCommits: [LandingSourceCommit] = [], baseSha: String? = nil,
                candidateCommitSha: String? = nil, candidateTreeSha: String? = nil,
                candidateRef: String? = nil, state: ProjectLandingCandidateState = .preparing,
                reviewHolder: LandingReviewHolder? = nil,
                needsOwnerReason: LandingNeedsOwnerReason? = nil, declineReason: String? = nil,
                declineReasonKind: LandingDeclineReasonKind? = nil, replacedByCandidateId: String? = nil,
                failureCode: String? = nil, catchUpFromId: String? = nil, catchUpAttempt: Int = 0,
                policySessionId: String? = nil, policyRetryCount: Int = 0,
                gateVerdict: GateVerdict? = nil, gateSummary: String? = nil,
                pullRequestId: String? = nil, pullRequest: LandingPullRequestView? = nil,
                landedSha: String? = nil, quiet: Bool = false, quietSeconds: Int? = nil,
                createdAt: String = "", settledAt: String? = nil, plan: ProjectLandingPlan? = nil,
                ownerActions: LandingCandidateOwnerActions? = nil,
                verification: LandingCandidateVerification? = nil, ownerBrief: String? = nil,
                approvalQueued: Bool = false, queuedToLandAt: String? = nil,
                queuePosition: Int? = nil, queueLength: Int? = nil, queuedBy: String? = nil,
                fastCarried: Bool = false, fastCarryFromBaseSha: String? = nil,
                candidatePatchDigest: String? = nil, approvalCarried: Bool = false) {
        self.id = id
        self.projectId = projectId
        self.codebaseId = codebaseId
        self.landingId = landingId
        self.landingSessionId = landingSessionId
        self.serialKey = serialKey
        self.policyRevision = policyRevision
        self.upstreamRef = upstreamRef
        self.sourceTaskIds = sourceTaskIds
        self.sourceCommits = sourceCommits
        self.baseSha = baseSha
        self.candidateCommitSha = candidateCommitSha
        self.candidateTreeSha = candidateTreeSha
        self.candidateRef = candidateRef
        self.state = state
        self.reviewHolder = reviewHolder
        self.needsOwnerReason = needsOwnerReason
        self.declineReason = declineReason
        self.declineReasonKind = declineReasonKind
        self.replacedByCandidateId = replacedByCandidateId
        self.failureCode = failureCode
        self.catchUpFromId = catchUpFromId
        self.catchUpAttempt = catchUpAttempt
        self.policySessionId = policySessionId
        self.policyRetryCount = policyRetryCount
        self.gateVerdict = gateVerdict
        self.gateSummary = gateSummary
        self.pullRequestId = pullRequestId
        self.pullRequest = pullRequest
        self.landedSha = landedSha
        self.quiet = quiet
        self.quietSeconds = quietSeconds
        self.createdAt = createdAt
        self.settledAt = settledAt
        self.plan = plan
        self.ownerActions = ownerActions
        self.verification = verification
        self.ownerBrief = ownerBrief
        self.approvalQueued = approvalQueued
        self.queuedToLandAt = queuedToLandAt
        self.queuePosition = queuePosition
        self.queueLength = queueLength
        self.queuedBy = queuedBy
        self.fastCarried = fastCarried
        self.fastCarryFromBaseSha = fastCarryFromBaseSha
        self.candidatePatchDigest = candidatePatchDigest
        self.approvalCarried = approvalCarried
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decodeIfPresent(String.self, forKey: .id) ?? ""
        projectId = try c.decodeIfPresent(String.self, forKey: .projectId) ?? ""
        codebaseId = try c.decodeIfPresent(String.self, forKey: .codebaseId) ?? ""
        landingId = try c.decodeIfPresent(String.self, forKey: .landingId) ?? ""
        landingSessionId = try? c.decodeIfPresent(String.self, forKey: .landingSessionId)
        serialKey = try c.decodeIfPresent(String.self, forKey: .serialKey) ?? ""
        policyRevision = try c.decodeIfPresent(Int.self, forKey: .policyRevision) ?? 1
        upstreamRef = try c.decodeIfPresent(String.self, forKey: .upstreamRef) ?? "refs/heads/main"
        sourceTaskIds = (try? c.decodeIfPresent([String].self, forKey: .sourceTaskIds)) ?? []
        sourceCommits = (try? c.decodeIfPresent([LandingSourceCommit].self, forKey: .sourceCommits)) ?? []
        baseSha = try? c.decodeIfPresent(String.self, forKey: .baseSha)
        candidateCommitSha = try? c.decodeIfPresent(String.self, forKey: .candidateCommitSha)
        candidateTreeSha = try? c.decodeIfPresent(String.self, forKey: .candidateTreeSha)
        candidateRef = try? c.decodeIfPresent(String.self, forKey: .candidateRef)
        state = (try? c.decodeIfPresent(ProjectLandingCandidateState.self, forKey: .state)) ?? .unknown
        reviewHolder = try? c.decodeIfPresent(LandingReviewHolder.self, forKey: .reviewHolder)
        needsOwnerReason = (try? c.decodeIfPresent(LandingNeedsOwnerReason.self, forKey: .needsOwnerReason)) ?? nil
        declineReason = (try? c.decodeIfPresent(String.self, forKey: .declineReason)) ?? nil
        declineReasonKind = (try? c.decodeIfPresent(LandingDeclineReasonKind.self, forKey: .declineReasonKind)) ?? nil
        replacedByCandidateId = (try? c.decodeIfPresent(String.self, forKey: .replacedByCandidateId)) ?? nil
        failureCode = try? c.decodeIfPresent(String.self, forKey: .failureCode)
        catchUpFromId = try? c.decodeIfPresent(String.self, forKey: .catchUpFromId)
        catchUpAttempt = try c.decodeIfPresent(Int.self, forKey: .catchUpAttempt) ?? 0
        policySessionId = try? c.decodeIfPresent(String.self, forKey: .policySessionId)
        policyRetryCount = try c.decodeIfPresent(Int.self, forKey: .policyRetryCount) ?? 0
        gateVerdict = try? c.decodeIfPresent(GateVerdict.self, forKey: .gateVerdict)
        gateSummary = try? c.decodeIfPresent(String.self, forKey: .gateSummary)
        pullRequestId = try? c.decodeIfPresent(String.self, forKey: .pullRequestId)
        pullRequest = try? c.decodeIfPresent(LandingPullRequestView.self, forKey: .pullRequest)
        landedSha = try? c.decodeIfPresent(String.self, forKey: .landedSha)
        quiet = (try? c.decodeIfPresent(Bool.self, forKey: .quiet)) ?? false
        quietSeconds = try? c.decodeIfPresent(Int.self, forKey: .quietSeconds)
        createdAt = try c.decodeIfPresent(String.self, forKey: .createdAt) ?? ""
        settledAt = try? c.decodeIfPresent(String.self, forKey: .settledAt)
        plan = try? c.decodeIfPresent(ProjectLandingPlan.self, forKey: .plan)
        ownerActions = try? c.decodeIfPresent(LandingCandidateOwnerActions.self, forKey: .ownerActions)
        verification = (try? c.decodeIfPresent(LandingCandidateVerification.self, forKey: .verification)) ?? nil
        ownerBrief = (try? c.decodeIfPresent(String.self, forKey: .ownerBrief)) ?? nil
        approvalQueued = (try? c.decodeIfPresent(Bool.self, forKey: .approvalQueued)) ?? false
        queuedToLandAt = try? c.decodeIfPresent(String.self, forKey: .queuedToLandAt)
        queuePosition = try? c.decodeIfPresent(Int.self, forKey: .queuePosition)
        queueLength = try? c.decodeIfPresent(Int.self, forKey: .queueLength)
        queuedBy = try? c.decodeIfPresent(String.self, forKey: .queuedBy)
        fastCarried = (try? c.decodeIfPresent(Bool.self, forKey: .fastCarried)) ?? false
        fastCarryFromBaseSha = try? c.decodeIfPresent(String.self, forKey: .fastCarryFromBaseSha)
        candidatePatchDigest = try? c.decodeIfPresent(String.self, forKey: .candidatePatchDigest)
        approvalCarried = (try? c.decodeIfPresent(Bool.self, forKey: .approvalCarried)) ?? false
        decidedById = (try? c.decodeIfPresent(String.self, forKey: .decidedById)) ?? nil
    }
}

/// Response of `GET /projects/:id/landings` (§10.3).
public struct ProjectLandingsResponse: Codable, Equatable, Sendable {
    public let projectId: String
    public let candidates: [ProjectLandingCandidate]
    /// Read by `candidateId`: the newest catch-up of that candidate, nil when nothing caught up from it.
    public let latestInLineage: ProjectLandingCandidate?

    public init(projectId: String, candidates: [ProjectLandingCandidate],
                latestInLineage: ProjectLandingCandidate? = nil) {
        self.projectId = projectId
        self.candidates = candidates
        self.latestInLineage = latestInLineage
    }

    /// The candidate a card for `candidateId` draws: the catch-up that took its place, else itself
    /// (web `resolveLineageCandidate`).
    public func shown(for candidateId: String?) -> ProjectLandingCandidate? {
        latestInLineage ?? candidates.first { $0.id == candidateId } ?? candidates.first
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        projectId = try c.decodeIfPresent(String.self, forKey: .projectId) ?? ""
        candidates = (try? c.decodeIfPresent([ProjectLandingCandidate].self, forKey: .candidates)) ?? []
        latestInLineage = (try? c.decodeIfPresent(ProjectLandingCandidate.self, forKey: .latestInLineage)) ?? nil
    }
}

/// Body of `POST /projects/:id/landings/:candidateId/approve` (owner-interactive CAS, §9.3, §10.3).
public struct ApproveLandingCandidateBody: Encodable, Equatable, Sendable {
    public let candidateTreeSha: String
    public let policyRevision: Int

    public init(candidateTreeSha: String, policyRevision: Int) {
        self.candidateTreeSha = candidateTreeSha
        self.policyRevision = policyRevision
    }
}

/// Response of `POST /projects/:id/landings/:candidateId/approve`.
public struct ApproveLandingCandidateResponse: Codable, Equatable, Sendable {
    public let candidateId: String
    public let state: String
    /// Null while the approval is queued: no landing job exists until the line frees.
    public let landJobId: String?
    public let candidateTreeSha: String
    public let policyRevision: Int
    /// Set when another landing holds the line: the approval is recorded and lands when it frees.
    public let approvalQueued: Bool?
    public let queuedToLandAt: String?
    public let queuePosition: Int?
    public let queueLength: Int?

    public init(candidateId: String, state: String = "LANDING", landJobId: String? = nil,
                candidateTreeSha: String = "", policyRevision: Int = 1, approvalQueued: Bool? = nil,
                queuedToLandAt: String? = nil, queuePosition: Int? = nil, queueLength: Int? = nil) {
        self.candidateId = candidateId
        self.state = state
        self.landJobId = landJobId
        self.candidateTreeSha = candidateTreeSha
        self.policyRevision = policyRevision
        self.approvalQueued = approvalQueued
        self.queuedToLandAt = queuedToLandAt
        self.queuePosition = queuePosition
        self.queueLength = queueLength
    }
}

/// Body of `POST /projects/:id/landings/:candidateId/decline` and `/cancel` (§10.3).
public struct DeclineOrCancelLandingCandidateBody: Encodable, Equatable, Sendable {
    public let reason: String?
    /// Decline only: what the decline means for the work; never inferred from `reason`.
    public let reasonKind: LandingDeclineReasonKind?

    public init(reason: String? = nil, reasonKind: LandingDeclineReasonKind? = nil) {
        self.reason = reason
        self.reasonKind = reasonKind
    }
}

/// Response of `POST /projects/:id/landings/:candidateId/decline`.
public struct DeclineLandingCandidateResponse: Codable, Equatable, Sendable {
    public let candidateId: String
    public let state: String
    public let landingSettled: Bool
    public let cleanedHoldingRef: String?

    public init(candidateId: String, state: String = "DECLINED", landingSettled: Bool = true,
                cleanedHoldingRef: String? = nil) {
        self.candidateId = candidateId
        self.state = state
        self.landingSettled = landingSettled
        self.cleanedHoldingRef = cleanedHoldingRef
    }
}

/// Response of `POST /projects/:id/landings/:candidateId/cancel`.
public struct CancelLandingCandidateResponse: Codable, Equatable, Sendable {
    public let candidateId: String
    public let state: String
    public let alreadyTerminal: Bool?

    public init(candidateId: String, state: String = "CANCELLED", alreadyTerminal: Bool? = nil) {
        self.candidateId = candidateId
        self.state = state
        self.alreadyTerminal = alreadyTerminal
    }
}

/// `owner_request.payload` of a `LANDING_POLICY_CHANGE` card (§9.3, §10.3).
public struct LandingPolicyChangePayload: Equatable, Sendable {
    public let projectId: String
    public let basePolicyRevision: Int
    public let previousPolicyText: String
    public let proposedPolicyText: String
    public let proposedAuthority: LandingAuthority?
    public let proposedHardGuardrails: [HardGuardrailSpec]?
    public let reason: String

    public init(projectId: String, basePolicyRevision: Int, previousPolicyText: String,
                proposedPolicyText: String, proposedAuthority: LandingAuthority? = nil,
                proposedHardGuardrails: [HardGuardrailSpec]? = nil, reason: String) {
        self.projectId = projectId
        self.basePolicyRevision = basePolicyRevision
        self.previousPolicyText = previousPolicyText
        self.proposedPolicyText = proposedPolicyText
        self.proposedAuthority = proposedAuthority
        self.proposedHardGuardrails = proposedHardGuardrails
        self.reason = reason
    }

    public static func parse(_ payload: JSONValue?) -> LandingPolicyChangePayload? {
        guard case .object(let obj)? = payload,
              let projectId = obj["projectId"]?.stringValue,
              let proposedPolicyText = obj["proposedPolicyText"]?.stringValue else { return nil }
        let proposedAuthority = obj["proposedAuthority"]?.stringValue.flatMap(LandingAuthority.init(rawValue:))
        let proposedHardGuardrails: [HardGuardrailSpec]?
        if case .array(let arr)? = obj["proposedHardGuardrails"] {
            proposedHardGuardrails = arr.compactMap(HardGuardrailSpec.parse)
        } else {
            proposedHardGuardrails = nil
        }
        return LandingPolicyChangePayload(
            projectId: projectId,
            basePolicyRevision: obj["basePolicyRevision"]?.intValue ?? 0,
            previousPolicyText: obj["previousPolicyText"]?.stringValue ?? "",
            proposedPolicyText: proposedPolicyText,
            proposedAuthority: proposedAuthority,
            proposedHardGuardrails: proposedHardGuardrails,
            reason: obj["reason"]?.stringValue ?? "")
    }
}

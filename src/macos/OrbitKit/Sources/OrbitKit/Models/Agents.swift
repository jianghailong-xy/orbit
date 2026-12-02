import Foundation

// Agent write DTOs mirroring src/apiserver/src/agents/dto.ts. There is no `provider` here: an
// agent holds none — it is a per-session binding, chosen in the composer (or passed to
// session_create), and the default a new session inherits is derived from what this project last
// ran. The server ignores a `provider` an older client still sends. The `Agent` response struct lives
// in DTOs.swift (extended with the form's fields). Update uses plain optionals: Swift's
// synthesized `Encodable` emits optionals via `encodeIfPresent`, so `nil` omits the key — exactly
// PATCH's "send only what changed". None of the agent fields need null=clear, so no FieldUpdate.
// (mcpConfig — the one nested-object field — is deferred to a later batch.)

/// POST /agents
public struct CreateAgentRequest: Encodable, Sendable {
    public let name: String
    public let description: String?
    public let model: String?
    public let appendSystemPrompt: String?
    public let systemPrompt: String?
    public let allowedTools: [String]?
    public let disallowedTools: [String]?
    public let permissionMode: String?
    public let effort: String?
    public let maxTurns: Int?
    public let maxBudgetUsd: Double?
    public let targetRunnerId: String?
    public let targetLabels: [String]?
    public let runnerId: String?
    public let workDir: String?
    public let env: [String: String]?
    public let enabled: Bool?
    public let autoInitGit: Bool?
    /// Instead of `workDir`, with `runnerId`: one folder name the server joins to the runner's new-folder root,
    /// made as the workspace's first session starts (docs/first-workspace-contract.md).
    public let newFolder: String?
    /// Instead of either, with `runnerId`: a GitHub repository cloned into the runner's Repos Folder before the
    /// workspace's first session starts (docs/github-workspace-design.md, board 04).
    public let github: NewWorkspaceRequest.GithubClone?

    public init(name: String, description: String? = nil,
                model: String? = nil,
                appendSystemPrompt: String? = nil, systemPrompt: String? = nil,
                allowedTools: [String]? = nil, disallowedTools: [String]? = nil,
                permissionMode: String? = nil, effort: String? = nil,
                maxTurns: Int? = nil, maxBudgetUsd: Double? = nil,
                targetRunnerId: String? = nil, targetLabels: [String]? = nil,
                runnerId: String? = nil, workDir: String? = nil, env: [String: String]? = nil,
                enabled: Bool? = nil, autoInitGit: Bool? = nil, newFolder: String? = nil,
                github: NewWorkspaceRequest.GithubClone? = nil) {
        self.name = name
        self.description = description
        self.model = model
        self.appendSystemPrompt = appendSystemPrompt
        self.systemPrompt = systemPrompt
        self.allowedTools = allowedTools
        self.disallowedTools = disallowedTools
        self.permissionMode = permissionMode
        self.effort = effort
        self.maxTurns = maxTurns
        self.maxBudgetUsd = maxBudgetUsd
        self.targetRunnerId = targetRunnerId
        self.targetLabels = targetLabels
        self.runnerId = runnerId
        self.workDir = workDir
        self.env = env
        self.enabled = enabled
        self.autoInitGit = autoInitGit
        self.newFolder = newFolder
        self.github = github
    }
}

/// PATCH /agents/:id — every field optional; nil omits (synthesized `encodeIfPresent`).
public struct UpdateAgentRequest: Encodable, Sendable {
    public var name: String?
    public var description: String?
    public var model: String?
    public var appendSystemPrompt: String?
    public var systemPrompt: String?
    public var allowedTools: [String]?
    public var disallowedTools: [String]?
    public var permissionMode: String?
    public var effort: String?
    public var maxTurns: Int?
    public var maxBudgetUsd: Double?
    public var targetRunnerId: String?
    public var targetLabels: [String]?
    public var runnerId: String?
    public var workDir: String?
    public var env: [String: String]?
    public var enabled: Bool?
    public var autoInitGit: Bool?
    /// Worktree isolation for this workspace's sessions (`Agent.enableWorktree`): the worktree bar's
    /// notice turns it off for a folder kept as it is, and its Undo back on.
    public var enableWorktree: Bool?
    /// SubAgents for this Agent's sessions (docs/subagent-design.md §7).
    public var subagentsEnabled: Bool?
    /// How many of one session's SubAgents run at once, 1…16.
    public var subagentsMaxRunning: Int?
    /// Workflows for this Agent's sessions (docs/subagent-workflow-design.md §6).
    public var workflowsEnabled: Bool?
    /// How finished work reaches main on GitHub: `PULL_REQUEST` or `PUSH_AS_ME`.
    public var landingMode: String?
    /// The repository the workspace's directory is a checkout of (`Agent.repoUrl`), restated or corrected; "" clears it
    /// so the runner detects origin again.
    public var repoUrl: String?

    public init(name: String? = nil, description: String? = nil,
                model: String? = nil,
                appendSystemPrompt: String? = nil, systemPrompt: String? = nil,
                allowedTools: [String]? = nil, disallowedTools: [String]? = nil,
                permissionMode: String? = nil, effort: String? = nil,
                maxTurns: Int? = nil, maxBudgetUsd: Double? = nil,
                targetRunnerId: String? = nil, targetLabels: [String]? = nil,
                runnerId: String? = nil, workDir: String? = nil, env: [String: String]? = nil,
                enabled: Bool? = nil, autoInitGit: Bool? = nil, enableWorktree: Bool? = nil,
                subagentsEnabled: Bool? = nil, subagentsMaxRunning: Int? = nil, workflowsEnabled: Bool? = nil,
                landingMode: String? = nil, repoUrl: String? = nil) {
        self.repoUrl = repoUrl
        self.landingMode = landingMode
        self.name = name
        self.description = description
        self.model = model
        self.appendSystemPrompt = appendSystemPrompt
        self.systemPrompt = systemPrompt
        self.allowedTools = allowedTools
        self.disallowedTools = disallowedTools
        self.permissionMode = permissionMode
        self.effort = effort
        self.maxTurns = maxTurns
        self.maxBudgetUsd = maxBudgetUsd
        self.targetRunnerId = targetRunnerId
        self.targetLabels = targetLabels
        self.runnerId = runnerId
        self.workDir = workDir
        self.env = env
        self.enabled = enabled
        self.autoInitGit = autoInitGit
        self.enableWorktree = enableWorktree
        self.subagentsEnabled = subagentsEnabled
        self.subagentsMaxRunning = subagentsMaxRunning
        self.workflowsEnabled = workflowsEnabled
    }
}

/// POST /agents/reorder — the full id list in the desired sidebar order.
public struct ReorderAgentsRequest: Encodable, Sendable {
    public let ids: [String]
    public init(ids: [String]) { self.ids = ids }
}


/// One standing "always allow" answer of a workspace (shared `WorkspacePermissionRuleInfo`): its tool, and the calls of
/// it the answer covers — "" for every call to that tool.
public struct WorkspacePermissionRule: Decodable, Equatable, Sendable, Identifiable {
    public let id: String
    public let toolName: String
    public let ruleContent: String
    public let createdAt: String?

    public init(id: String, toolName: String, ruleContent: String = "", createdAt: String? = nil) {
        self.id = id
        self.toolName = toolName
        self.ruleContent = ruleContent
        self.createdAt = createdAt
    }

    private enum CodingKeys: String, CodingKey { case id, toolName, ruleContent, createdAt }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        toolName = try c.decode(String.self, forKey: .toolName)
        ruleContent = ((try? c.decodeIfPresent(String.self, forKey: .ruleContent)) ?? nil) ?? ""
        createdAt = (try? c.decodeIfPresent(String.self, forKey: .createdAt)) ?? nil
    }
}

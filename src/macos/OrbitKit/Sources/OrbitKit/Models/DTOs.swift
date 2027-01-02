import Foundation

// REST request/response models mirroring the apiserver. Fields are generously optional so a
// newer/older server shape decodes rather than throwing. Only what Phase 0 needs is modeled;
// extend as the app grows.

public struct User: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let email: String
    public let name: String?
    public let role: String?
    // `GET /users/me` also returns these; login's user payload omits them (→ nil).
    public let createdAt: String?
    public let preferences: UserPreferences?
    /// When the account's profile photo was set — the version it is fetched and cached by
    /// (`GET /users/me/avatar`). Nil while there is none, and in login's user payload.
    public let avatarUpdatedAt: String?
    /// Settings › Translation: the server holds a DeepSeek key and so can translate. False: the
    /// switch is drawn disabled with the board frame 2 notice. Nil in login's user payload.
    public let translationAvailable: Bool?
    /// Translation is temporarily unavailable until this ISO-8601 instant (MeTranslation, policy board frame 6): the
    /// server's translator circuit breaker is skipping a failing translator, so a message sent now is held with reason
    /// UNAVAILABLE. Nil while the translator is in use, from an older server, and in login's user payload.
    public let translationUnavailableUntil: String?
    /// Settings › Prompt optimizer: the server holds a DeepSeek key and so can optimize a draft.
    /// False: the switch is drawn disabled with the board frame 1b notice. Nil in login's user payload.
    public let promptOptimizerAvailable: Bool?
    /// Settings › Sandboxes: the server offers Orbit Cloud sandboxes. Nil in login's user payload and on older servers.
    public var sandboxesAvailable: Bool? = nil
    /// Settings › Sandboxes › Previews: the server offers sandbox previews. Nil in login's user payload and on older servers.
    public var previewsAvailable: Bool? = nil
    /// Settings › Apps: the server offers Orbit Cloud hosted apps. Nil in login's user payload and on older servers.
    public var servicesAvailable: Bool? = nil
    /// Settings › Billing: the server has billing turned on. Nil when off, in login's user payload, and on older servers.
    public var billingAvailable: Bool? = nil
    /// Settings last changed from a conversation, by preference key (`GET /users/me`, design §5.3). Nil from an older
    /// server and in login's user payload.
    public var changedBy: [String: SettingChangedBy]? = nil
    /// How this account signs in (`GET /users/me`'s `signInMethods`, docs/google-sign-in-design.md §6): what the
    /// web's Profile › Sign-in methods card reads. Nil from a server that predates Google sign-in (read as a
    /// password and nothing else) and in login's user payload.
    public var signInMethods: AccountSignInMethods? = nil
}

/// The ways one account signs in (`GET /users/me` → `signInMethods`): whether it has a password, and the Google
/// account linked to it by the email Google last gave. Not the server's offer, which is `SignInMethods`.
public struct AccountSignInMethods: Codable, Equatable, Sendable {
    public struct Google: Codable, Equatable, Sendable {
        public let email: String
        public init(email: String) { self.email = email }
    }
    public let password: Bool
    public let google: Google?

    public init(password: Bool, google: Google?) {
        self.password = password
        self.google = google
    }
}

public struct LoginRequest: Codable, Sendable {
    public let email: String
    public let password: String
    public init(email: String, password: String) {
        self.email = email
        self.password = password
    }
}

public struct LoginResponse: Codable, Sendable {
    public let accessToken: String
    // Optional so a login against an older server (pre auto-refresh) still decodes; nil → no refresh
    // token stored, and the client behaves as before (access token until expiry, then re-login).
    public let refreshToken: String?
    public let user: User
}

public struct RefreshRequest: Codable, Sendable {
    public let refreshToken: String
    public init(refreshToken: String) { self.refreshToken = refreshToken }
}

/// Response from `POST /auth/refresh`: a fresh access token plus a rotated refresh token.
public struct RefreshResponse: Codable, Sendable {
    public let accessToken: String
    public let refreshToken: String
}

public struct SetupStatus: Codable, Sendable {
    public let needsSetup: Bool
}

/// `GET /auth/methods` (docs/google-sign-in-design.md §6): the ways a server signs people in. The
/// login page offers Google only when `google` is true, and says Google opens new accounts only
/// when `googleSignup` is.
public struct SignInMethods: Codable, Equatable, Sendable {
    public let password: Bool
    public let google: Bool
    public let googleSignup: Bool
    /// Sign in with Apple is on (the server's APPLE_SIGN_IN_CLIENT_IDS): the iOS app offers it.
    public let apple: Bool
    /// …and opens an account for an Apple ID that has none.
    public let appleSignup: Bool

    /// Every server from before Google sign-in, and any server that has it switched off.
    public static let passwordOnly = SignInMethods(password: true, google: false, googleSignup: false)

    public init(password: Bool, google: Bool, googleSignup: Bool, apple: Bool = false, appleSignup: Bool = false) {
        self.password = password
        self.google = google
        self.googleSignup = googleSignup
        self.apple = apple
        self.appleSignup = appleSignup
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        password = try c.decodeIfPresent(Bool.self, forKey: .password) ?? true
        google = try c.decodeIfPresent(Bool.self, forKey: .google) ?? false
        googleSignup = try c.decodeIfPresent(Bool.self, forKey: .googleSignup) ?? false
        apple = try c.decodeIfPresent(Bool.self, forKey: .apple) ?? false
        appleSignup = try c.decodeIfPresent(Bool.self, forKey: .appleSignup) ?? false
    }
}

/// `POST /auth/apple`: what Apple gave the app — the identity token, the raw nonce whose sha256 the
/// request carried, the one-time authorization code, and the name Apple shares only the first time.
public struct AppleSignInRequest: Codable, Equatable, Sendable {
    public let identityToken: String
    public let nonce: String
    public let authorizationCode: String?
    public let name: String?
    public init(identityToken: String, nonce: String, authorizationCode: String?, name: String?) {
        self.identityToken = identityToken
        self.nonce = nonce
        self.authorizationCode = authorizationCode
        self.name = name
    }
}

/// `DELETE /users/me`: the account is closed, and its content erased by `purgeBy`.
public struct AccountClosed: Codable, Equatable, Sendable {
    public let closed: Bool
    public let purgeBy: String
}

/// `POST /auth/google/exchange` (§4.3): the ticket the callback brought back, and the PKCE verifier
/// only the app that started the sign-in holds.
public struct GoogleExchangeRequest: Codable, Sendable {
    public let ticket: String
    public let codeVerifier: String
    public init(ticket: String, codeVerifier: String) {
        self.ticket = ticket
        self.codeVerifier = codeVerifier
    }
}

public struct Agent: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let name: String
    /// Sidebar display order set by drag-to-reorder; nil until placed, so it sorts last (by `createdAt`).
    public let position: Int?
    public let createdAt: String?
    /// What this project last ran on — derived server-side from the agent's most recent
    /// interactive session. An agent stores no provider of its own: it names a machine and a
    /// directory, while the provider is a per-session binding.
    public let lastProvider: String?
    /// The engine that session ran on — the CLI, which a provider no longer decides (one DeepSeek key
    /// runs on Claude Code, OpenCode and DeepSeek Harness alike). Nil from an older server, and where
    /// nobody can tell; `defaultEngine(configured:)` reads it.
    public let lastEngine: String?
    /// The model that session ran on — what a new-session draft on `lastEngine`/`lastProvider` starts
    /// with (`AgentDefaults.newSessionModel`). Nil from an older server, and where it ran on its default.
    public var lastModel: String? = nil
    /// @deprecated The same derived value under its old name, served for builds that predate
    /// `lastProvider`. Read `defaultProvider` instead of either.
    public let provider: String?
    public let model: String?
    public let permissionMode: String?
    /// The workspace's legacy default reasoning effort ('' = model default; otherwise a
    /// provider/model-defined raw value such as low/medium/high/xhigh/max/ultra).
    /// A new session seeds its effort from this — see the composer.
    public let effort: String?
    public let workDir: String?
    // The rest back the detail / edit form; all optional so a list payload (which may omit
    // them) still decodes. Mirrors the columns in the Prisma Agent model / `UpdateAgentDto`.
    public let description: String?
    public let appendSystemPrompt: String?
    public let systemPrompt: String?
    public let allowedTools: [String]?
    public let disallowedTools: [String]?
    public let maxTurns: Int?
    public let maxBudgetUsd: Double?
    public let targetRunnerId: String?
    public let targetLabels: [String]?
    public let source: String?
    /// Nil on older servers. An empty array is an authoritative machine count.
    public let machines: [WorkspaceMachine]?
    public let recommendedMachineId: String?
    public let runnerId: String?
    public let env: [String: String]?
    /// Server-resolved key availability on each runner. No Gemini key value is carried here.
    public var antigravityKeyAvailableByRunner: [String: Bool]? = nil
    public let enabled: Bool?
    public let autoInitGit: Bool?
    /// Which of its runner's Codex accounts a session here runs on: a slot id or `default`. Nil is
    /// Automatic — a new session starts on the account whose quota resets soonest (`CodexAccounts.toStartOn`).
    public let codexAccount: String?
    /// The same for its Claude sessions: one of the runner's Claude accounts, or nil for Automatic.
    public let claudeAccount: String?
    /// The same for its Antigravity sessions: one of the runner's Google accounts, or nil for Automatic.
    public let antigravityAccount: String?
    /// The same for its Kimi Code sessions: one of the runner's Kimi accounts, or nil for Automatic.
    public let kimiAccount: String?
    /// The same for its Cursor CLI sessions: one of the runner's Cursor CLI accounts, or nil for
    /// Automatic.
    public var cursorAccount: String? = nil

    public let enableWorktree: Bool?
    /// Whether this Agent's sessions may hand work to SubAgents (docs/subagent-design.md §7). Nil reads as on.
    public var subagentsEnabled: Bool? = nil
    /// Whether this Agent's sessions may start a workflow (docs/subagent-workflow-design.md §6). Nil reads as on.
    public var workflowsEnabled: Bool? = nil
    public let workDirExists: Bool?
    public let workDirIsGit: Bool?
    /// BIGINT columns are serialized as strings by the control plane; numeric fixtures and older
    /// servers are accepted too.
    public let workDirFreeBytes: Int64?
    public let workDirTotalBytes: Int64?
    public let repoHealth: RunnerRepoHealth?
    public let repoCleanup: RunnerRepoCleanup?
    /// Its runner declares `main-checkout-git/v1`: the Main checkout bar and card draw their buttons.
    /// Nil from an older server, read as no.
    public var mainCheckoutActions: Bool? = nil
    /// The repository its directory is a checkout of, as the runner reported it; nil for a workspace on none.
    public let repoUrl: String?
    /// What the owner chose for landing on GitHub: `PULL_REQUEST` or `PUSH_AS_ME`. Nil from an older server.
    public var landingMode: String? = nil
    /// The landing setting, on the workspace's own read (`GET /agents/:id`) only.
    public var landing: WorkspaceLandingView? = nil
    /// When a session here last did anything (ISO 8601), on the list and the workspace's own read; nil for one never
    /// used, and from an older server. Settings orders its workspaces by it and the page's head says it.
    public var lastActiveAt: String? = nil
    /// How many sessions this workspace has, on its own read (`GET /agents/:id`) only.
    public var sessionCount: Int? = nil

    private enum CodingKeys: String, CodingKey {
        case id, name, position, createdAt, lastProvider, lastEngine, lastModel, provider, model, permissionMode, effort, workDir, repoUrl
        case description, appendSystemPrompt, systemPrompt, allowedTools, disallowedTools
        case maxTurns, maxBudgetUsd, targetRunnerId, targetLabels, runnerId, env, enabled
        case source, machines, recommendedMachineId
        case antigravityKeyAvailableByRunner
        case autoInitGit, codexAccount, claudeAccount, antigravityAccount, kimiAccount, cursorAccount
        case enableWorktree, subagentsEnabled, workflowsEnabled
        case workDirExists, workDirIsGit
        case workDirFreeBytes, workDirTotalBytes, repoHealth, repoCleanup, mainCheckoutActions
        case landingMode, landing
        case lastActiveAt, sessionCount
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        position = try c.decodeIfPresent(Int.self, forKey: .position)
        createdAt = try c.decodeIfPresent(String.self, forKey: .createdAt)
        lastProvider = try c.decodeIfPresent(String.self, forKey: .lastProvider)
        lastEngine = try c.decodeIfPresent(String.self, forKey: .lastEngine)
        lastModel = try c.decodeIfPresent(String.self, forKey: .lastModel)
        provider = try c.decodeIfPresent(String.self, forKey: .provider)
        model = try c.decodeIfPresent(String.self, forKey: .model)
        permissionMode = try c.decodeIfPresent(String.self, forKey: .permissionMode)
        effort = try c.decodeIfPresent(String.self, forKey: .effort)
        workDir = try c.decodeIfPresent(String.self, forKey: .workDir)
        description = try c.decodeIfPresent(String.self, forKey: .description)
        appendSystemPrompt = try c.decodeIfPresent(String.self, forKey: .appendSystemPrompt)
        systemPrompt = try c.decodeIfPresent(String.self, forKey: .systemPrompt)
        allowedTools = try c.decodeIfPresent([String].self, forKey: .allowedTools)
        disallowedTools = try c.decodeIfPresent([String].self, forKey: .disallowedTools)
        maxTurns = try c.decodeIfPresent(Int.self, forKey: .maxTurns)
        maxBudgetUsd = try c.decodeIfPresent(Double.self, forKey: .maxBudgetUsd)
        targetRunnerId = try c.decodeIfPresent(String.self, forKey: .targetRunnerId)
        targetLabels = try c.decodeIfPresent([String].self, forKey: .targetLabels)
        source = try c.decodeIfPresent(String.self, forKey: .source)
        machines = try c.decodeIfPresent([WorkspaceMachine].self, forKey: .machines)
        recommendedMachineId = try c.decodeIfPresent(String.self, forKey: .recommendedMachineId)
        runnerId = try c.decodeIfPresent(String.self, forKey: .runnerId)
        env = try c.decodeIfPresent([String: String].self, forKey: .env)
        antigravityKeyAvailableByRunner = try c.decodeIfPresent([String: Bool].self,
                                                              forKey: .antigravityKeyAvailableByRunner)
        enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled)
        autoInitGit = try c.decodeIfPresent(Bool.self, forKey: .autoInitGit)
        codexAccount = try c.decodeIfPresent(String.self, forKey: .codexAccount)
        claudeAccount = try c.decodeIfPresent(String.self, forKey: .claudeAccount)
        antigravityAccount = try c.decodeIfPresent(String.self, forKey: .antigravityAccount)
        kimiAccount = try c.decodeIfPresent(String.self, forKey: .kimiAccount)
        cursorAccount = try c.decodeIfPresent(String.self, forKey: .cursorAccount)
        enableWorktree = try c.decodeIfPresent(Bool.self, forKey: .enableWorktree)
        subagentsEnabled = try c.decodeIfPresent(Bool.self, forKey: .subagentsEnabled)
        workflowsEnabled = try c.decodeIfPresent(Bool.self, forKey: .workflowsEnabled)
        workDirExists = try c.decodeIfPresent(Bool.self, forKey: .workDirExists)
        workDirIsGit = try c.decodeIfPresent(Bool.self, forKey: .workDirIsGit)
        workDirFreeBytes = c.flexibleInt64(forKey: .workDirFreeBytes)
        workDirTotalBytes = c.flexibleInt64(forKey: .workDirTotalBytes)
        repoHealth = try c.decodeIfPresent(RunnerRepoHealth.self, forKey: .repoHealth)
        repoCleanup = try c.decodeIfPresent(RunnerRepoCleanup.self, forKey: .repoCleanup)
        mainCheckoutActions = try? c.decodeIfPresent(Bool.self, forKey: .mainCheckoutActions)
        repoUrl = try c.decodeIfPresent(String.self, forKey: .repoUrl)
        landingMode = try? c.decodeIfPresent(String.self, forKey: .landingMode)
        landing = try? c.decodeIfPresent(WorkspaceLandingView.self, forKey: .landing)
        lastActiveAt = (try? c.decodeIfPresent(String.self, forKey: .lastActiveAt)) ?? nil
        sessionCount = (try? c.decodeIfPresent(Int.self, forKey: .sessionCount)) ?? nil
    }
}

extension KeyedDecodingContainer {
    /// A BIGINT column: the control plane sends it as a string (main.ts BigInt.toJSON), a number
    /// is read too, and anything else is unknown rather than a failed row.
    func flexibleInt64(forKey key: Key) -> Int64? {
        if let value = try? decodeIfPresent(Int64.self, forKey: key) { return value }
        guard let string = try? decodeIfPresent(String.self, forKey: key) else { return nil }
        return Int64(string)
    }
}

extension Agent {
    /// The provider a new session here starts on, unless the composer picks another.
    public var defaultProvider: String { lastProvider ?? provider ?? "claude" }

    /// The engine a new session here starts on, unless the hero picks another: the one this project
    /// last ran on, else — from an older server — the one its provider runs on by default.
    public func defaultEngine(configured: [ConfiguredProvider]?) -> String {
        ProviderEngines.sessionEngine(lastEngine, provider: defaultProvider, configured: configured)
    }
}

public struct Runner: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let name: String
    public let status: RunnerStatus?
    public let online: Bool?
    public let version: String?
    public let maxConcurrent: Int?
    public let displayName: String?
    public let hostname: String?
    public let labels: [String]?
    public let enrolledAt: String?
    public let minFreeDiskMb: Int?
    public let reposRoot: String?
    /// The heartbeat lease that owns runner-side reset-credit commands. Nil on older runners.
    public let heartbeatLeaseOwner: String?
    public let heartbeatDraining: Bool?
    // Reported on the GET /runners payload (renamed from availableSkills/availableCommands).
    public let skills: [SlashCommandInfo]?
    public let commands: [SlashCommandInfo]?
    // List-view extras: live slot usage, last heartbeat, and provider quota.
    public let activeSessions: Int?
    public let lastHeartbeatAt: String?
    public let planUsage: PlanUsage?
    public let modelCatalog: RunnerModelCatalog?
    /// Effective defaults reported by the local runtimes on the latest runner heartbeat.
    public let runtimeDefaultModels: [String: String]?
    /// Each engine CLI's install/sign-in state as of that heartbeat's probe (`orbit doctor`).
    /// Absent from an older server, and from a runner that hasn't reported one.
    public let engines: [RunnerEngineHealth]?
    /// The engine update warnings dismissed on this runner, by engine: the `update.latest` each was
    /// dismissed against (POST /runners/:id/engines/:engine/update-warning/dismiss). Nil from an older
    /// server, which dismisses nothing (`RunnerAttention.updateNoteOf`'s `dismissed`).
    public var engineUpdateDismissals: [String: String]? = nil
    /// Antigravity support and CLI readiness resolved by the server from the runner's report.
    public var antigravity: RunnerAntigravityState? = nil
    /// Whether this runner's process is root, which costs the machine one permission mode: claude
    /// refuses Bypass under root and exits before its first message. Nil from an older server or a
    /// runner too old to report it, which stays unrestricted — an unknown must not withdraw a mode
    /// that works (see `AgentDefaults.isRunnable`).
    public let runsAsRoot: Bool?
    /// Where this runner's updates of itself stand, as it last reported. Nil from an older server or
    /// a runner too old to report it, which the Runners pages judge by `runsAsRoot` as they always have.
    public var selfUpdate: RunnerSelfUpdate? = nil
    /// Only on a runner draining for its self-update: the reader's turns the drain waits for, longest
    /// running first (shared `RunnerUpdateTurn`), which the runner page's Update card lists.
    public var updateTurns: [RunnerUpdateTurn]? = nil
    /// Only while it drains for its self-update and something of the reader's waits on it (D3): how many
    /// sessions and messages. Needs you's "studio-mac is updating — 1 session waiting" line reads it.
    public var drainWaiting: RunnerDrainWaiting? = nil
    /// What the runner declared it can do on its last poll — `codex-account-move/v1` and
    /// `claude-account-move/v1` say it carries a session's conversation to another of its accounts;
    /// `antigravity-account-login/v1`, that it signs in Antigravity accounts of their own, which is all
    /// a session needs to move between them (`CodexAccounts.moveCapability`). Nil from an older server,
    /// which claims nothing.
    public var capabilities: [String]? = nil
    /// The directory `orbit register` ran in: a suggestion for this machine's first workspace, to be
    /// checked on the machine before it is offered (docs/first-workspace-contract.md §1). Nil when
    /// nothing registered one, and from an older server.
    public var registerDir: String? = nil
    /// True on the account's managed runner, which every screen calls Orbit Cloud (@orbit/shared
    /// `RunnerRowIdentity.managed`), false on every other. Nil from an older server, where
    /// `ManagedRunnerIdentity` (the managed status's runnerId) still says which runner it is.
    public var managed: Bool? = nil
    /// The most Max Concurrent may be set to: a managed runner's memory ceiling, which the server lowers
    /// anything above to. Nil on a runner somebody runs themselves, and from an older server.
    public var maxConcurrentCeiling: Int? = nil
    /// Engine install/update relay and account-removal relay. Their string-valued states stay raw
    /// so a newer control plane cannot make the runner list undecodable.
    public let install: RunnerInstallState?
    public let accountRemove: RunnerAccountRemoveState?
    /// Set as default for Claude Code: which added account is becoming the Default, and where that
    /// stands (shared `RunnerClaudeAccountSwapState`). Nil from an older server, and when nothing was asked.
    public var claudeAccountSwap: RunnerClaudeAccountSwapState? = nil
    /// Where this runner's Claude connection to Anthropic last came out, with the effective verdict
    /// (docs/claude-region-check-contract.md §6). Nil for a runner that does not check, one no check
    /// has decided yet, or an older server: never gated, drawn as before.
    public var region: RunnerRegionView? = nil
    /// Where a press of Fix with an agent on this runner starts its session, or why it can't, and the
    /// warnings an agent is fixing now (@orbit/shared `RunnerAgentFix`). Nil from an older server, which
    /// draws no button (`RunnerAgentFixLogic`).
    public var agentFix: RunnerAgentFix? = nil
    /// The newer beta the account's Beta updates holds this self-managed runner back from
    /// (docs/runner-beta-updates-design.md, "What the owner sees"). Nil when nothing is held back, and from an older server.
    public var betaHeld: RunnerBetaHeld? = nil
    /// What the page says where other members' agents run on the machine too (docs/team-design.md §6.1): a team's own runner,
    /// or one of the person's own that is open to a team. Nil on any other, and from an older server.
    public var sharedNotice: String? = nil
    /// Whose a team's Cloud Machine is (docs/team-design.md §6.1). Absent, which is not the same as nobody's, on every other
    /// machine and in a personal account.
    public var assignedTo: RunnerAssignment? = nil
    /// The Team Cloud Machine, which every member shares (docs/mocks/team-accounts, board 14). Absent on every other machine.
    public var teamShared: Bool? = nil
    /// On the Team Cloud Machine: whether the reader can have a Cloud Machine of their own set up.
    public var canEnsureOwnMachine: Bool? = nil
    /// The members' sign-ins on a team's runner, for its owners and admins alone (§6.2).
    public var memberLogins: [RunnerMemberLogin]? = nil
    /// Number of queued session turns (including LANDING_VERIFIER and online queued subagent runs).
    /// Nil from an older server.
    public var queuedSessions: Int? = nil
    /// Why queued work on this runner is currently held (e.g. `runner_memory_low`, `disk_below_floor`),
    /// or nil when nothing is queued or from an older server.
    public var queuedHoldReason: String? = nil
    /// Integration / Landing Job pool usage on this runner. Nil from an older server.
    public var integrationJobs: RunnerIntegrationJobs? = nil
    /// Whether this runner currently has active or queued work (active sessions, queued turns, or landing jobs).
    /// Nil from an older server.
    public var hasActiveWork: Bool? = nil

    /// This runner's last probe of one engine, if it reported that engine at all.
    public func engineHealth(_ engine: LoginEngine) -> RunnerEngineHealth? {
        engines?.first { $0.engine == engine.rawValue }
    }
}

/// A member of a team as a runner names them.
public struct RunnerPerson: Codable, Equatable, Sendable {
    public let id: String
    public let name: String?

    public init(id: String, name: String?) {
        self.id = id
        self.name = name
    }

    public var shownName: String { name.flatMap { $0.isEmpty ? nil : $0 } ?? "A member" }
}

/// Whose a team's Cloud Machine is: a member's, or nobody's, which the server writes as null.
public enum RunnerAssignment: Codable, Equatable, Sendable {
    case nobody
    case member(RunnerPerson)

    public init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer()
        self = value.decodeNil() ? .nobody : .member(try value.decode(RunnerPerson.self))
    }

    public func encode(to encoder: Encoder) throws {
        var value = encoder.singleValueContainer()
        switch self {
        case .nobody: try value.encodeNil()
        case .member(let person): try value.encode(person)
        }
    }
}

extension KeyedDecodingContainer {
    /// Read for `Runner.assignedTo` in place of the standard one, which answers nil for a null as for a missing key.
    func decodeIfPresent(_ type: RunnerAssignment.Type, forKey key: Key) throws -> RunnerAssignment? {
        contains(key) ? try decode(type, forKey: key) : nil
    }
}

/// One member's sign-in on a team's runner. No member: somebody who left, whose login the runner has still to sign out.
public struct RunnerMemberLogin: Codable, Equatable, Sendable {
    public let engine: String
    public let member: RunnerPerson?
    public let signedInAt: String?

    public init(engine: String, member: RunnerPerson?, signedInAt: String?) {
        self.engine = engine
        self.member = member
        self.signedInAt = signedInAt
    }
}

/// PUT /runners/:id/assignee.
public struct RunnerAssigneeAnswer: Codable, Equatable, Sendable {
    public let id: String
    public let assignedTo: RunnerPerson?
}

/// What a runner of the person's own does for one team they are in (@orbit/shared `RunnerTeamView`). `line` says it, as the
/// server words it; `addedAt` is nil while the runner is not added, and `opened` whether it takes every member's work.
public struct RunnerTeamView: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let name: String
    public let addedAt: String?
    public let opened: Bool
    public let line: String

    public init(id: String, name: String, addedAt: String?, opened: Bool, line: String) {
        self.id = id
        self.name = name
        self.addedAt = addedAt
        self.opened = opened
        self.line = line
    }
}

/// GET /runners/:id/teams (@orbit/shared `RunnerTeamsAnswer`): a row for each team, and what the card that changes one says.
public struct RunnerTeamsAnswer: Codable, Equatable, Sendable {
    public let teams: [RunnerTeamView]
    public let card: Card

    public struct Card: Codable, Equatable, Sendable {
        public let files: String
        /// Said while the switch is off.
        public let own: String
        /// The switch, and what turning it on gives the other members.
        public let open: String
        public let openHint: String
        public let takeBack: String

        public init(files: String, own: String, open: String, openHint: String, takeBack: String) {
            self.files = files
            self.own = own
            self.open = open
            self.openHint = openHint
            self.takeBack = takeBack
        }
    }

    public init(teams: [RunnerTeamView], card: Card) {
        self.teams = teams
        self.card = card
    }
}

/// Integration / Landing Job pool usage on a runner, separate from session `activeSessions` / `maxConcurrent`.
public struct RunnerIntegrationJobs: Codable, Equatable, Sendable {
    public let running: Int
    public let queued: Int
    public let maxConcurrent: Int

    public init(running: Int, queued: Int, maxConcurrent: Int) {
        self.running = running
        self.queued = queued
        self.maxConcurrent = maxConcurrent
    }
}

/// `betaHeld` on a runner's status (@orbit/shared `RunnerBetaHeld`): the beta release the account's Beta updates holds the
/// runner back from. Read leniently: a value this build cannot read reads as no hold (`held`), never a failed runner list.
public struct RunnerBetaHeld: Codable, Equatable, Sendable {
    public let latest: String

    public init(latest: String) { self.latest = latest }

    private enum CodingKeys: String, CodingKey { case latest }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        latest = ((try? c.decodeIfPresent(String.self, forKey: .latest)) ?? nil) ?? ""
    }

    /// The release a status says is held back, or nil when it holds none.
    public static func held(_ value: RunnerBetaHeld?) -> String? {
        guard let latest = value?.latest.trimmingCharacters(in: .whitespacesAndNewlines), !latest.isEmpty else { return nil }
        return latest
    }
}

/// `agentFix` on GET /runners (@orbit/shared `RunnerAgentFix`): the workspace on the machine used most
/// recently, the engine its sessions start on, why no agent can start (`blocked`, its `message` the line a
/// client shows) and the open sessions a press started (`fixing`). Codes and kinds stay raw strings, so a
/// newer control plane cannot make the runner list undecodable.
public struct RunnerAgentFix: Codable, Equatable, Sendable {
    public let workspaceId: String?
    public let workspaceName: String?
    /// The engine slug ("claude") and its name ("Claude Code").
    public let engine: String?
    public let engineName: String?
    public let blocked: Blocked?
    public let fixing: [RunnerAgentFixing]?
    /// The latest session each warning was handed to once it was over: a transcript's history row
    /// shows what was done with it instead of offering a second agent.
    public let handled: [RunnerAgentFixHandled]?

    /// `code` is `offline`, `noWorkspace` or `engineSignedOut`.
    public struct Blocked: Codable, Equatable, Sendable {
        public let code: String
        public let message: String

        public init(code: String, message: String) {
            self.code = code
            self.message = message
        }
    }

    public init(workspaceId: String?, workspaceName: String?, engine: String?, engineName: String?,
                blocked: Blocked?, fixing: [RunnerAgentFixing]?, handled: [RunnerAgentFixHandled]? = nil) {
        self.workspaceId = workspaceId
        self.workspaceName = workspaceName
        self.engine = engine
        self.engineName = engineName
        self.blocked = blocked
        self.fixing = fixing
        self.handled = handled
    }
}

/// An agent a warning was handed to once its session is over (@orbit/shared `RunnerAgentFixHandled`):
/// `kind` is a `RunnerAttentionFixKind`'s raw value, `status` how that session ended.
public struct RunnerAgentFixHandled: Codable, Equatable, Sendable {
    public let kind: String
    public let engine: String?
    public let sessionId: String
    public let workspaceId: String
    public let workspaceName: String
    public let status: String

    public init(kind: String, engine: String?, sessionId: String, workspaceId: String, workspaceName: String, status: String) {
        self.kind = kind
        self.engine = engine
        self.sessionId = sessionId
        self.workspaceId = workspaceId
        self.workspaceName = workspaceName
        self.status = status
    }
}

/// An agent at work on one warning (@orbit/shared `RunnerAgentFixing`): `kind` is a
/// `RunnerAttentionFixKind`'s raw value; `engine` is nil for `cannotSelfUpdate` and `engineUpdateFailed`.
public struct RunnerAgentFixing: Codable, Equatable, Sendable {
    public let kind: String
    public let engine: String?
    public let sessionId: String
    public let workspaceId: String
    public let workspaceName: String

    public init(kind: String, engine: String?, sessionId: String, workspaceId: String, workspaceName: String) {
        self.kind = kind
        self.engine = engine
        self.sessionId = sessionId
        self.workspaceId = workspaceId
        self.workspaceName = workspaceName
    }
}

/// The warnings Fix with an agent is offered on (@orbit/shared `RunnerAttentionFixKind`), the `:kind` of
/// POST /runners/:id/attention/:kind/fix.
public enum RunnerAttentionFixKind: String, Codable, Equatable, Sendable {
    case engineNotUpdating
    case cannotSelfUpdate
    case installFailed
    /// An Update Engines Now report with a failed line: the machine's, whichever engines failed.
    case engineUpdateFailed
    /// The engine's own prerequisite a session's transcript caught: Codex without bubblewrap on PATH.
    case sandboxMissing
}

/// POST /runners/:id/attention/:kind/fix body: `engine` for `engineNotUpdating`, `installFailed` and
/// `sandboxMissing`, `latest` (the newest runner release the client knows of) for `cannotSelfUpdate`. Nil fields are left out.
public struct RunnerAttentionFixRequest: Codable, Equatable, Sendable {
    public let engine: String?
    public let latest: String?

    public init(engine: String? = nil, latest: String? = nil) {
        self.engine = engine
        self.latest = latest
    }
}

/// What the fix endpoint answers with: the session it started.
public struct RunnerAttentionFixResult: Codable, Equatable, Sendable {
    public let sessionId: String
    public let workspaceId: String
    public let workspaceName: String
    public let title: String
}

/// `region` on GET /runners (docs/claude-region-check-contract.md §6, the web's `RunnerRegionView`):
/// where the runner's Claude connection to Anthropic last came out. `verdict` is the effective one —
/// blocked only for a blocked check under 24 hours old. Every field is optional and the verdict a raw
/// string, so a newer control plane cannot make the runner list undecodable.
public struct RunnerRegionView: Codable, Equatable, Sendable {
    public let verdict: String?
    public let country: String?
    public let regionCode: String?
    public let name: String?
    public let viaProxy: Bool?
    public let checkedAt: String?

    public init(verdict: String?, country: String? = nil, regionCode: String? = nil, name: String? = nil,
                viaProxy: Bool? = nil, checkedAt: String? = nil) {
        self.verdict = verdict
        self.country = country
        self.regionCode = regionCode
        self.name = name
        self.viaProxy = viaProxy
        self.checkedAt = checkedAt
    }

    /// Whether this runner's Anthropic-bound Claude turns are gated now.
    public var blocked: Bool { verdict == "blocked" }
}

/// Why an ended session cannot currently be resumed on its original runner. Unknown values stay
/// decodable so a newer server can add a reason without blanking the whole session payload.
public enum SessionResumeBlockedReason: String, Codable, Equatable, Sendable {
    case trashed = "TRASHED"
    case ending = "ENDING"
    case notTerminal = "NOT_TERMINAL"
    case notStarted = "NOT_STARTED"
    case missingContext = "MISSING_CONTEXT"
    case noRunner = "NO_RUNNER"
    case runnerOffline = "RUNNER_OFFLINE"
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = SessionResumeBlockedReason(rawValue: raw) ?? .unknown
    }
}

/// Server-derived actions currently available for a session. The containing `capabilities` field
/// is optional on every wire model so clients retain their status-based behavior with old servers.
public struct SessionCapabilities: Codable, Equatable, Sendable {
    public let canSend: Bool
    public let canResume: Bool
    public let resumeBlockedReason: SessionResumeBlockedReason?
    public let canComplete: Bool
    public let canRestore: Bool

    public init(canSend: Bool, canResume: Bool,
                resumeBlockedReason: SessionResumeBlockedReason? = nil,
                canComplete: Bool, canRestore: Bool) {
        self.canSend = canSend
        self.canResume = canResume
        self.resumeBlockedReason = resumeBlockedReason
        self.canComplete = canComplete
        self.canRestore = canRestore
    }

    private enum LegacyCodingKeys: String, CodingKey { case canArchive }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        let legacy = try decoder.container(keyedBy: LegacyCodingKeys.self)
        canSend = try values.decode(Bool.self, forKey: .canSend)
        canResume = try values.decode(Bool.self, forKey: .canResume)
        resumeBlockedReason = try values.decodeIfPresent(SessionResumeBlockedReason.self,
                                                          forKey: .resumeBlockedReason)
        canComplete = try values.decodeIfPresent(Bool.self, forKey: .canComplete)
            ?? legacy.decode(Bool.self, forKey: .canArchive)
        canRestore = try values.decode(Bool.self, forKey: .canRestore)
    }
}

/// A session row (list + detail share this; detail carries the extra worktree/stat fields).
public struct Session: Codable, Equatable, Sendable, Identifiable {
    /// Copy-on-Write storage for `Session`'s ~107 fields. Keeping `Session` an 8-byte reference
    /// handle avoids ~70 ARC retains/releases on every `ForEach` / array subscript copy and gives
    /// unchanged rows O(1) `===` equality across list diffs, caches and SwiftUI view comparisons.
    private final class Storage: @unchecked Sendable {
        var fields: Fields
        init(_ fields: Fields) { self.fields = fields }
    }

    private var storage: Storage

    private mutating func ensureUnique() {
        if !isKnownUniquelyReferenced(&storage) {
            storage = Storage(storage.fields)
        }
    }

    public static func == (lhs: Session, rhs: Session) -> Bool {
        lhs.storage === rhs.storage || lhs.storage.fields == rhs.storage.fields
    }

    public init(from decoder: Decoder) throws {
        storage = Storage(try Fields(from: decoder))
    }

    public func encode(to encoder: Encoder) throws {
        try storage.fields.encode(to: encoder)
    }

    public var id: String { storage.fields.id }
    public var title: String? { storage.fields.title }
    public var status: RunStatus { storage.fields.status }
    /// Explicit low-level runner state from newer servers. `status` remains on the wire for
    /// compatibility; consumers should read `effectiveRunStatus`.
    public var runStatus: RunStatus? { storage.fields.runStatus }
    public internal(set) var phase: SessionPhase? {
        get { storage.fields.phase }
        set { ensureUnique(); storage.fields.phase = newValue }
    }
    public internal(set) var released: Bool? {
        get { storage.fields.released }
        set { ensureUnique(); storage.fields.released = newValue }
    }
    public internal(set) var workFinished: Bool? {
        get { storage.fields.workFinished }
        set { ensureUnique(); storage.fields.workFinished = newValue }
    }
    public internal(set) var lastTurnOutcome: SessionTurnOutcome? {
        get { storage.fields.lastTurnOutcome }
        set { ensureUnique(); storage.fields.lastTurnOutcome = newValue }
    }
    public internal(set) var waitingOn: SessionWaitingOn? {
        get { storage.fields.waitingOn }
        set { ensureUnique(); storage.fields.waitingOn = newValue }
    }
    public internal(set) var holdReason: SessionHoldReason? {
        get { storage.fields.holdReason }
        set { ensureUnique(); storage.fields.holdReason = newValue }
    }
    /// Server-normalized, user-facing lifecycle. Optional for compatibility with older servers;
    /// presentation falls back to `status` / `endReason` when absent.
    public var sessionState: SessionState? { storage.fields.sessionState }
    /// Execution outcome/state, independent from where the session is filed. Optional while
    /// rolling out against older control planes; use `effectiveRunState` for presentation.
    public var runState: SessionRunState? { storage.fields.runState }
    /// OPEN / COMPLETED / TRASH, independent from execution state.
    public var lifecycleState: SessionLifecycleState? { storage.fields.lifecycleState }
    /// When this session moved to Completed. Older control planes use a legacy wire key; decoding
    /// normalizes both spellings into this canonical property without reusing the mixed
    /// `sessionState=COMPLETED` value (which can also mean a succeeded run still in Open).
    public var completedAt: String? { storage.fields.completedAt }
    public var deletedAt: String? { storage.fields.deletedAt }
    /// Authoritative action availability from newer servers. nil retains legacy local inference.
    public var capabilities: SessionCapabilities? { storage.fields.capabilities }
    /// The project's integration line, exposed for the existing worktree-bar display.
    public var projectIntegrationRef: String? { storage.fields.projectIntegrationRef }
    public var agentId: String? { storage.fields.agentId }
    public var assignedRunnerId: String? { storage.fields.assignedRunnerId }
    /// The engine the session runs on for good — the CLI on the runner that produced its runtime
    /// session (`claude`, `codex`, `kimi`, `antigravity`, `opencode`, `dsh` or `cursor`). Nil from an older
    /// server, and for a session whose engine nobody can tell; read it with
    /// `ProviderEngines.sessionEngine`, which places such a row by its provider.
    public var engine: String? { storage.fields.engine }
    /// Where the session's credential comes from: an engine's own sign-in (the engine's name), OpenCode's
    /// own configuration (`opencode`), an account pool or a key — never which CLI runs it.
    public var provider: String? { storage.fields.provider }
    /// On an account pool: the member its last claim dispatched on (nil before the first). Carried
    /// by the detail payload only — the list leaves it out — so read it off `GET /sessions/:id`.
    public var poolMemberProviderId: String? { storage.fields.poolMemberProviderId }
    /// On a shared pool: the key its last claim chose (nil before the first, or when none could
    /// run) — the same read as above, in the shared pool's own field.
    public var poolKeyId: String? { storage.fields.poolKeyId }
    /// On a Codex pool of one's own ChatGPT accounts: the account this session runs on, as the
    /// masked view every response names one by (email + `…AB12`, never its id). Nil until a claim
    /// records one, on a session of any other kind, and from an older control plane.
    public var poolCodexLogin: CodexLogin? { storage.fields.poolCodexLogin }
    /// Which of the runner's Codex accounts this session runs on (`default` or a slot id): picked on
    /// New Session, or the one Automatic chose when it was created. Nil follows its workspace's
    /// (`Agent.codexAccount`). Carried by the detail payload, like the two above.
    public var codexAccount: String? { storage.fields.codexAccount }
    /// That account was picked by hand, and the session stays on it: its usage limit waits for the
    /// reset. False or nil is Automatic — Orbit moves it to an account with room when it hits one.
    public var codexAccountPinned: Bool? { storage.fields.codexAccountPinned }
    /// The same pair for a session on the built-in Claude engine: one of the runner's Claude accounts.
    public var claudeAccount: String? { storage.fields.claudeAccount }
    public var claudeAccountPinned: Bool? { storage.fields.claudeAccountPinned }
    /// The same pair for a session on the built-in Antigravity engine: one of the runner's Google
    /// accounts.
    public var antigravityAccount: String? { storage.fields.antigravityAccount }
    public var antigravityAccountPinned: Bool? { storage.fields.antigravityAccountPinned }
    /// The same pair for a session on the built-in Kimi Code engine: one of the runner's Kimi accounts.
    public var kimiAccount: String? { storage.fields.kimiAccount }
    public var kimiAccountPinned: Bool? { storage.fields.kimiAccountPinned }
    /// The same pair for a session on Cursor CLI's own sign-in: one of the runner's Cursor CLI accounts.
    public var cursorAccount: String? {
        get { storage.fields.cursorAccount }
        set { ensureUnique(); storage.fields.cursorAccount = newValue }
    }
    public var cursorAccountPinned: Bool? {
        get { storage.fields.cursorAccountPinned }
        set { ensureUnique(); storage.fields.cursorAccountPinned = newValue }
    }
    /// How many turns of it have settled, and the conversation id its engine reported (the detail
    /// payload carries both): with a turn running, what says whether a Cursor CLI session has talked
    /// (`CursorRuntime.conversationStarted`, the server's own test).
    public var numTurns: Int? {
        get { storage.fields.numTurns }
        set { ensureUnique(); storage.fields.numTurns = newValue }
    }
    public var runtimeSessionId: String? {
        get { storage.fields.runtimeSessionId }
        set { ensureUnique(); storage.fields.runtimeSessionId = newValue }
    }
    /// This session made its workspace (docs/first-workspace-contract.md §3.3), so the conversation
    /// opens by saying so. Only `GET /sessions/:id` and the create answer carry it: a list row's nil
    /// says nothing.
    public var createdWorkspace: Bool? {
        get { storage.fields.createdWorkspace }
        set { ensureUnique(); storage.fields.createdWorkspace = newValue }
    }
    /// Which gate the server found holding a queued session, with the numbers it judged on (web
    /// `QueuedGate`). Only a list row carries them, and only `runner_updating` is read so far
    /// (`RunnerUpdating`); nil from an older control plane.
    public var queuedReason: String? {
        get { storage.fields.queuedReason }
        set { ensureUnique(); storage.fields.queuedReason = newValue }
    }
    public var queuedActive: Int? {
        get { storage.fields.queuedActive }
        set { ensureUnique(); storage.fields.queuedActive = newValue }
    }
    public var queuedLimit: Int? {
        get { storage.fields.queuedLimit }
        set { ensureUnique(); storage.fields.queuedLimit = newValue }
    }
    /// Of `queuedActive`, the slots background jobs hold; beside `runner_at_capacity` only (`QueuedCapacity`).
    public var queuedHeldByJobs: Int? {
        get { storage.fields.queuedHeldByJobs }
        set { ensureUnique(); storage.fields.queuedHeldByJobs = newValue }
    }
    /// SubAgents waiting ahead in FIFO on the full runner; beside `runner_at_capacity` only (`QueuedCapacity`).
    public var queuedSubagents: Int? {
        get { storage.fields.queuedSubagents }
        set { ensureUnique(); storage.fields.queuedSubagents = newValue }
    }
    /// Beside `queuedReason` `runner_updating` only: what the update is and what it waits for.
    public var queuedRunnerUpdate: QueuedRunnerUpdate? {
        get { storage.fields.queuedRunnerUpdate }
        set { ensureUnique(); storage.fields.queuedRunnerUpdate = newValue }
    }
    /// A turn its owner started over its runner's limit (Run now, docs/mocks/queued-run-now), while it
    /// runs: `Running  over limit · 17/16` under its message. Only a list row carries it.
    public var runningOverLimit: RunningOverLimit? {
        get { storage.fields.runningOverLimit }
        set { ensureUnique(); storage.fields.runningOverLimit = newValue }
    }
    /// Beside a capacity gate: whether Run now can start this queued turn over the limit, and the
    /// server's sentence where it cannot (docs/mocks/queued-run-now). Only a list row carries them.
    public var runNowAvailable: Bool? {
        get { storage.fields.runNowAvailable }
        set { ensureUnique(); storage.fields.runNowAvailable = newValue }
    }
    public var runNowRefusal: String? {
        get { storage.fields.runNowRefusal }
        set { ensureUnique(); storage.fields.runNowRefusal = newValue }
    }
    /// What the engine is doing before it says anything, as the runner names it — so far only
    /// `compacting`; nil when none (the server clears it on any engine output). Kept as the word: a
    /// runner can name a phase this build has never heard of.
    public var enginePhase: String? {
        get { storage.fields.enginePhase }
        set { ensureUnique(); storage.fields.enginePhase = newValue }
    }
    /// The handoff this coordinator is handing over through (docs/coordinator-handoff.md), as the
    /// detail read and `session.updated` carry it: nil when there is none, or it was cancelled.
    public var coordinatorHandoff: SessionCoordinatorHandoff? {
        get { storage.fields.coordinatorHandoff }
        set { ensureUnique(); storage.fields.coordinatorHandoff = newValue }
    }
    /// On a successor coordinator: the handoff it opened with — the note card and the moved waits.
    public var coordinatorHandoffReceived: SessionCoordinatorHandoffReceived? {
        get { storage.fields.coordinatorHandoffReceived }
        set { ensureUnique(); storage.fields.coordinatorHandoffReceived = newValue }
    }
    /// How many answers it waits for from the person reading: none where they are another member's to give.
    public var pendingApprovals: Int? { asksAnother ? 0 : storage.fields.pendingApprovals }
    /// The count whoever it waits on.
    var allPendingApprovals: Int? { storage.fields.pendingApprovals }
    var asksAnother: Bool { storage.fields.standing != nil && AccountReader.isAnother(storage.fields.standing) }
    /// Whether it waits, on somebody else in the team.
    public var waitsOnAnother: Bool { (storage.fields.pendingApprovals ?? 0) > 0 && asksAnother }
    /// Who sees it, asked for it and is in charge of it, in a team only.
    public var standing: WorkStanding? {
        get { storage.fields.standing }
        set { ensureUnique(); storage.fields.standing = newValue }
    }
    /// What `pendingApprovals` is counting, when one word says it better than "approval":
    /// `OWNER_CONFIRMATION` when everything counted is an OWNER_CONFIRMED task's run waiting for its
    /// owner. Absent from an older control plane, and unknown values read as none. The session's row
    /// and its console header say the confirmation card's words when it is set (`SessionLine`,
    /// `SessionHeader`) — the words only: neither carries a button, because the one place to answer
    /// is the card in this session.
    public var waitingKind: SessionWaitingKind? { storage.fields.waitingKind }
    /// The four owner items waiting on THIS conversation, oldest first — the merge to confirm, the
    /// coordinator's question, the exception that became yours, the pause to lift (§7.6 V13). They
    /// are already inside `pendingApprovals`; this says which they are, so the bar can name one and
    /// open its card. Empty (or nil, from an older control plane) when none.
    public var ownerItems: [SessionOwnerItem]? { asksAnother ? nil : storage.fields.ownerItems }
    var allOwnerItems: [SessionOwnerItem]? { storage.fields.ownerItems }
    /// The open owner requests this session asked (`request_owner_action`), oldest first — already
    /// inside `pendingApprovals`, and what the row's `OWNER_REQUEST` word names. Empty (or nil,
    /// from an older control plane) when none.
    public var ownerRequests: [SessionOwnerRequest]? { storage.fields.ownerRequests }
    /// The PENDING task-move groups waiting on this session — as the asker, or as the target
    /// project's coordinator — oldest first. Already inside `pendingApprovals`, and what the row's
    /// `MOVE_REQUEST` word counts. Empty (or nil, from an older control plane) when none.
    public var taskMoves: [SessionTaskMoveGroup]? { storage.fields.taskMoves }
    /// The OWNER_CONFIRMED request on this run's session that is still with its reviewer
    /// (docs/owner-confirmation-review-contract.md §5 N3): the row and the header say "Under review"
    /// where they would say "Waiting for your confirmation", and it is not in `pendingApprovals`. Nil
    /// when there is none, from an older control plane, and for a value this build cannot read.
    public var confirmationUnderReview: ConfirmationUnderReview? { storage.fields.confirmationUnderReview }
    /// Who this conversation is waiting on for a reply, and who is waiting on it (session requests).
    /// Nil from an older control plane; empty when none is open.
    public var awaitingReplyFrom: [SessionRequestPeer]? { storage.fields.awaitingReplyFrom }
    public var owesReplyTo: [SessionRequestPeer]? { storage.fields.owesReplyTo }
    /// The task whose run this is; nil for an ordinary conversation. It is how the console finds the
    /// question it may have to draw a card for (`OwnerConfirmation.swift`) — a card is drawn in the
    /// run's own session, and only there.
    public var taskId: String? { storage.fields.taskId }
    public var taskTitle: String? {
        get { storage.fields.taskTitle }
        set { ensureUnique(); storage.fields.taskTitle = newValue }
    }
    public var branch: String? { storage.fields.branch }
    public var updatedAt: String? { storage.fields.updatedAt }
    /// When the session was created / last had a turn (ISO-8601 strings). These drive the Agent
    /// console's ordering — most-recent activity first, falling back to `createdAt` for a
    /// never-run (queued) session — mirroring web's client-side sort. See `SessionFilter`.
    public var createdAt: String? { storage.fields.createdAt }
    public var lastTurnAt: String? { storage.fields.lastTurnAt }
    /// The list's order key: moves only when the session changes for its owner (created, a message
    /// sent, a turn ended on the owner, ended or completed), never on streamed activity. nil from an
    /// older control plane, which reads as `createdAt`. `lastTurnAt` is the liveness clock instead.
    public var listedAt: String? { storage.fields.listedAt }
    /// When the account owner last sent this session a message of their own (ISO-8601): their words at any of
    /// their clients, or the opening of a conversation they started. Agents', coordinators', SubAgents' and
    /// Orbit's own messages never move it. nil when they never have, and from an older control plane. The
    /// share sheet orders by it (`SharePicker.rows`).
    public var ownerLastSentAt: String? { storage.fields.ownerLastSentAt }
    /// When the turn now in flight was handed to the runner (ISO-8601), or nil when the session is
    /// not mid-turn. Distinct from `lastTurnAt`, which the server rewrites on every state move and
    /// so reads as a few seconds old on *every* running session — a list of them all says "just
    /// now" and cannot tell a session that started eight seconds ago from one wedged for forty
    /// minutes. nil from an older control plane, in which case the row shows no elapsed time.
    public var currentTurnStartedAt: String? { storage.fields.currentTurnStartedAt }
    /// When this session was pinned to the top of its list (ISO-8601 string), or nil if unpinned.
    /// The list payload already sorts pinned sessions first, under a "Pinned" section; as on web,
    /// the row itself draws no pin mark at rest.
    public var pinnedAt: String? { storage.fields.pinnedAt }
    /// The session's stored config. A LIVE session's composer shows these (the server's
    /// choice); before the session exists the pills reflect local picks instead.
    public var model: String? { storage.fields.model }
    public var permissionMode: String? { storage.fields.permissionMode }
    public var actualPermissionMode: String? { storage.fields.actualPermissionMode }
    public var actualPermissionModeAt: String? { storage.fields.actualPermissionModeAt }
    /// The detail carries history (its newest changes); the list omits it.
    public var permissionModeChanges: [SessionPermissionModeChange]? { storage.fields.permissionModeChanges }
    /// The detail's word that older changes than those are recorded (`APIClient.permissionModeChanges`); nil from an
    /// older server and on a list row.
    public var permissionModeChangesHasMore: Bool? { storage.fields.permissionModeChangesHasMore }
    /// The detail's newest correction to Auto that Claude refused, while it still answers the newest change; nil once a
    /// later change supersedes it, on a list row, and from an older server. Its event may have paged out of the loaded
    /// transcript.
    public var permissionModeCorrectionRefusal: SessionPermissionModeCorrectionRefusal? { storage.fields.permissionModeCorrectionRefusal }
    public var effort: String? { storage.fields.effort }
    /// Whether the session runs in the runtime's fast lane — Claude Code's `/fast`, Codex's
    /// "priority" service tier. Offered only where `AgentDefaults.fastModeAvailable` says the lane
    /// exists for this runtime and model; the server clamps it at dispatch either way. Absent
    /// (nil) on older servers and on sessions that never set it.
    public var fastMode: Bool? { storage.fields.fastMode }
    /// Legacy internal provenance. Current clients keep every unfiled session in Open and no longer
    /// expose a separate System list; the optional field remains for older-server compatibility.
    public var source: String? { storage.fields.source }
    /// What opened the session; SCHEDULE marks a scheduled run's, which only the workspace's Scheduled runs folder lists.
    public var runSource: String? { storage.fields.runSource }
    /// The scheduled task's run this session is (docs/scheduled-tasks-design.md §6.3), from the session's own
    /// read; nil for every other session. What puts the run's header over its conversation.
    public var scheduleRunId: String? {
        get { storage.fields.scheduleRunId }
        set { ensureUnique(); storage.fields.scheduleRunId = newValue }
    }
    /// The chat door that opened this session (`chatOrigin`: `WIKI_CHAT`, `DRIVE_CHAT`, `SCHEDULE_CHAT`, `FEISHU`, `DINGTALK`), nil for every
    /// other session and from an older server. A Scheduled page chat's row is tagged From Scheduled.
    public var chatOrigin: String? {
        get { storage.fields.chatOrigin }
        set { ensureUnique(); storage.fields.chatOrigin = newValue }
    }
    /// Where a session opened from Feishu or DingTalk was started, when others read there; the detail read's alone.
    public var chatPlace: SessionChatPlace? { storage.fields.chatPlace }
    /// Who besides the owner is sent the answer to a message written here; the detail read's alone.
    public var answersTo: SessionChatPlace? { storage.fields.answersTo }
    /// Whether the read said `answersTo` at all: a list row does not, and its silence is no "nobody".
    public var saysAnswersTo: Bool { storage.fields.saysAnswersTo ?? false }
    /// The Project this Session coordinates, projected from the Project-owned pointer. Both are
    /// nil for ordinary Sessions and when talking to an older server.
    public var projectId: String? { storage.fields.projectId }
    public var projectTitle: String? { storage.fields.projectTitle }
    /// The project this session belongs to in any role; nil for an ordinary conversation and
    /// from a server that predates project grouping.
    public var projectMembership: SessionProjectMembership? { storage.fields.projectMembership }
    /// The list row's second-line preview, built by `SessionLine`: the (server-truncated) last
    /// assistant reply, the tool currently in flight, and the live background-shell count.
    public var lastAssistantText: String? { storage.fields.lastAssistantText }
    public var lastToolUse: String? { storage.fields.lastToolUse }
    /// The message you just sent, surfaced while a turn is running but the agent hasn't replied
    /// yet — the server sets it while the user turn is the frontier and clears it once a reply or
    /// tool lands, so the row shows your pending message instead of the now-stale previous reply.
    public var lastUserText: String? { storage.fields.lastUserText }
    /// Who sent `lastUserText`, when another Orbit session did: the row names that session instead of
    /// saying "You" (`SessionLine.sender`). Nil for the owner's own words — and from an older control
    /// plane, which does not send it, so every pending message reads as yours, as it always did. The
    /// server writes and clears it with `lastUserText`, and an event folds neither into a row
    /// (`SessionUpsert`), so a row always holds the pair one read gave it.
    public var lastUserFrom: SessionMessageFrom? { storage.fields.lastUserFrom }
    /// That `lastUserText` is Orbit's own message (a coordinator's notification, a watch's wake, the
    /// owner's answer handed on…), with the notification card its line is written from: the row says
    /// `Orbit: …` (`SessionLine.orbitLine`). Nil for anybody else's words, and from an older control
    /// plane, which does not send it. Written and cleared with `lastUserText`, and kept beside it as
    /// `lastUserFrom` is (`SessionUpsert`).
    public var lastUserFromOrbit: OrbitMessageFrom? { storage.fields.lastUserFromOrbit }
    /// Who sent `lastUserText` when somebody outside Orbit did — a connected Feishu group's member
    /// (docs/feishu-bot-design.md §8.2): the row says `From Feishu · <name>` instead of "You"
    /// (`SessionLine.sender`). Nil for anybody else, and from an older control plane. Written and
    /// cleared with `lastUserText`, as `lastUserFrom` is.
    public var lastUserFromExternal: ExternalMessageFrom? { storage.fields.lastUserFromExternal }
    /// The rolling recap the server wrote about this session (0418) and when it wrote it — the
    /// sentence the list prefers to `lastAssistantText`. Both nil on a session no pass has recapped
    /// yet, and on a server writing no recaps (ORBIT_RECAP_ENABLED=0): exactly what the row falls
    /// back from to the raw last reply. The account's Session recaps switch can also hold it back
    /// (`UserPreferences.recapsEnabled`).
    public var recapText: String? { storage.fields.recapText }
    public var recapAt: String? { storage.fields.recapAt }
    public var runningBgCount: Int? { storage.fields.runningBgCount }
    /// The server's `runnerUnreachable`: a conversation whose turn is running but whose runner is not
    /// answering, so nothing will arrive until it is back (web `SessionMarkSource.runnerUnreachable`).
    /// Nil from an older server.
    public var runnerUnreachable: Bool? { storage.fields.runnerUnreachable }
    public var sandboxQueued: Bool? { storage.fields.sandboxQueued }
    public var createdTasksActive: SessionCreatedTasksActive? { storage.fields.createdTasksActive }
    /// Of `runningBgCount`, the ones that are jobs with an end (a `bg_run` of kind `job`/`watch`,
    /// never a `service`): the background work a session can be doing with nobody generating in it.
    /// Drives the breathing terminal glyph — see `SessionStatusGlyph.pulse`. Absent from older
    /// servers, which keeps the glyph still.
    public var runningBgJobCount: Int? { storage.fields.runningBgJobCount }
    /// How many sub-agents and workflows the runtime started are still at work (the server's
    /// Session.runningSubagents, counted): the parked-but-working state web calls "Running Agent".
    /// Read off the session list; absent from older servers, which reads as none.
    public var runningSubagentCount: Int? { storage.fields.runningSubagentCount }
    /// What the newest of those is doing, as its launch call described it ("Deploy dacad7403 to
    /// production"): the row says "Agent: <this>…". Nil when none is running, when the call said
    /// nothing, and from older servers — the row then keeps "Running Agent…".
    public var runningSubagentTitle: String? { storage.fields.runningSubagentTitle }
    /// Whether the engine is generating on a turn nobody dispatched. A runtime restarts the model
    /// on its own when a background task reports in or a scheduled wake-up fires; those turns
    /// never reach the control plane's turn bookkeeping, so the session stays at AWAITING_INPUT
    /// while tools and replies stream for minutes. Absent from older servers, which simply keeps
    /// the old parked reading. See `isGenerating`.
    public var engineTurnActive: Bool? { storage.fields.engineTurnActive }
    /// What the session is doing beyond its status, as the server decides it (`SessionActivity`:
    /// `TURN`, `BACKGROUND_JOB` or `WAITING`; nil when none, and from an older server). See
    /// `resumesOnItsOwn`.
    public var activity: String? { storage.fields.activity }
    /// Terminal-state detail the status glyph needs (mirrors web `StatusIcon`): `error` tells a
    /// runner-offline disconnect apart from a real crash; `endReason` tells a benign recycle
    /// (idle / task-done / user-ended — shown as dormant) apart from a hard cancel/orphan.
    public var error: String? { storage.fields.error }
    public internal(set) var endReason: String? {
        get { storage.fields.endReason }
        set { ensureUnique(); storage.fields.endReason = newValue }
    }
    /// The SOURCE chain's state for this session — `UNBOUND`, `SELECTED`, `PINNED` or `REFUSED`
    /// (§6.1). Only `REFUSED` is terminal, and it is the one value this client acts on: such a
    /// session never re-resolves, and its recovery is a new run (SR34). Absent from older servers,
    /// which reads as "nothing to say", never as a refusal.
    public var sourceState: String? { storage.fields.sourceState }
    /// Why the last turn failed, as a class (`SessionFailureReason`, contracts/session-state
    /// failureFields): the card's and the mark's fact. Nil when the row carries no failure, and
    /// absent from an older control plane — both read as unclassified, never as a class.
    public var failureReason: SessionFailureReason? { storage.fields.failureReason }
    /// §10.1's code. Present exactly when `sourceState` is `REFUSED`, which is the DB's own rule
    /// (`session_source_refusal_chk`).
    public var sourceRefusalCode: String? { storage.fields.sourceRefusalCode }
    /// §10.1's fifth column with `fixAction` folded in — what the refusal was about, in the ref's
    /// and the runner's own words.
    public var sourceRefusalDetail: SourceRefusalDetail? { storage.fields.sourceRefusalDetail }
    /// The resolved ref for a ref-valued SOURCE selector (e.g. `refs/heads/project/x`).
    public var sourceRef: String? { storage.fields.sourceRef }
    /// When the engine first spoke for the current run, or nil if no engine has spoken yet.
    public var engineStartedAt: String? { storage.fields.engineStartedAt }
    /// SR18's sentence for a session of a task forked from another session
    /// (docs/task-fork-from-session-design.md §2.3), finished by the server — "Forked from session
    /// «title» at abc1234 (includes uncommitted changes)" — and drawn as it is. The detail read's
    /// only: nil on a list row, on a task that was not forked, and from an older server.
    public var forkSource: String? { storage.fields.forkSource }
    /// When the server will re-send the message a self-healing failure killed — a spent quota, a
    /// 529, a runner that vanished mid-turn — or nil when nothing is armed. What makes a FAILED
    /// row not yet an outcome: the run continues on its own when this fires, so `isSettled` (and
    /// therefore whether the failure is worth a notification) reads it. Absent from older servers,
    /// where every failure stays immediately final. See `AutoRetryService`.
    public var retryAt: String? { storage.fields.retryAt }
    /// The owning agent, nested by the list/detail payloads (the flat `agentId` is NOT sent
    /// there, so per-agent grouping reads `agent.id`).
    public var agent: SessionAgentRef? { storage.fields.agent }
    /// The personal colored tags applied to this session, server-ordered (system tags first, then
    /// by position). Empty/absent when untagged or from an older server. Drives the row's tag dots
    /// and the list's tag filter/grouping — see `SessionFilter` / `SessionTimeGrouping`.
    public var tags: [SessionTag]? { storage.fields.tags }
    /// The folder this session is filed in (`SessionFolder`), or nil when it is in none — and
    /// from an older server, which doesn't send the key. The list groups by it
    /// (`SessionFolderGrouping`).
    public var folderId: String? { storage.fields.folderId }
    /// A public link opens this session right now (`GET /sessions`' `shared`, docs/share-links-design.md §8):
    /// the row's globe. Absent from an older server, which draws none.
    public var shared: Bool? {
        get { storage.fields.shared }
        set { ensureUnique(); storage.fields.shared = newValue }
    }
    /// People the owner invited can reply here (`hasGuests`, docs/session-guests-design.md §3): the row's
    /// two-person icon. Absent from an older server, which draws none.
    public var hasGuests: Bool? {
        get { storage.fields.hasGuests }
        set { ensureUnique(); storage.fields.hasGuests = newValue }
    }
    /// What drives this session (contract §2.9 LS6): `LANDING` is platform work with no engine,
    /// drawn as its own page rather than as a conversation. Absent from an older server, and nil
    /// on every row that predates the column.
    public var sessionKind: String? { storage.fields.sessionKind }
    /// What a LANDING row says about its subject, as `GET /sessions?projectId=&includeLanding=1`
    /// carries it (`subject`, `state`, `settledAs`, `settledAt`). The same key carries the whole
    /// landing view on `GET /sessions/:id`; the tolerant decode reads both. Nil everywhere else.
    public var landing: SessionLandingView? { storage.fields.landing }

    /// Whether this row is a landing session (platform work), not a conversation.
    public var isLanding: Bool { sessionKind == "LANDING" }

    /// A `runStatus` word this build does not know defers to the legacy `status`.
    public var effectiveRunStatus: RunStatus {
        if let runStatus, runStatus != .unknown { return runStatus }
        return status
    }
    public var isReleased: Bool { released ?? effectiveRunStatus.isTerminal }
    public var effectiveRunState: SessionRunState {
        // A held session whose status word this build does not know reads its phase, as web does (a release is
        // worded by `displayRunState`). A known status keeps its reading: a parked turn with a background job
        // says so, which the phase alone cannot.
        if released == false, effectiveRunStatus == .unknown, (runState ?? .unknown) == .unknown,
           let held = SessionRunState.fromPhaseFields(phase: phase, released: released,
                                                      lastTurnOutcome: lastTurnOutcome, endReason: endReason,
                                                      activity: activity) {
            return held
        }
        return SessionRunState.resolve(runState, legacy: sessionState,
                                status: effectiveRunStatus, endReason: endReason)
    }
    /// Whether to draw this session as working — a port of the web console's `isGenerating`.
    /// `.running` is the dispatched case; a parked session with `engineTurnActive` is a turn the
    /// runtime started for itself, which streams tools and replies for its whole duration while
    /// the run state never leaves `.awaitingInput`. The line, the header word and the glyph all
    /// consult this, so none of them reads a working session as "waiting for your reply".
    public var isGenerating: Bool {
        let state = effectiveRunState
        return state == .running || (state == .awaitingInput && engineTurnActive == true)
    }
    /// Whether something will resume this parked session by itself — a watch it observes, a
    /// scheduled wake-up, an armed auto-retry (the server's `activity` WAITING). The watch strip
    /// names a watch in its own words; this is what the header, glyph and row say when they hold
    /// no watch to name, instead of "Waiting for your reply" (web `resumeWords`).
    public var resumesOnItsOwn: Bool {
        effectiveRunState == .awaitingInput && activity == "WAITING"
    }
    /// Whether work this session started is still running under a parked turn — a sub-agent or
    /// workflow the runtime started, or a background process. A port of web's
    /// `outlivingSessionWork` (src/web/src/lib/sessionActivity.ts), differing only in shape: the
    /// stop decision needs the fact, while the row's words and glyph ask which kind it is
    /// separately. Absent fields from an older server read as none, like web's `?? 0`.
    public var hasOutlivingWork: Bool {
        (runningSubagentCount ?? 0) > 0 || (runningBgCount ?? 0) > 0
    }
    /// Whether this session's failure is one the server intends to undo by itself — a port of the
    /// web console's `sessionRetryPending`. A spent quota, a provider that couldn't answer, and a
    /// runner that vanished mid-turn all settle the run FAILED on the spot (the turn IS over and
    /// its slot has to go back) while arming `retryAt` in the same breath, which is what makes
    /// that FAILED a prediction rather than an outcome. The row draws as Retrying until the wait
    /// ends: the retry runs, or the server gives up and clears `retryAt`.
    ///
    /// A retry already due is still pending — that is what the reaper arms for a vanished runner,
    /// and its sweep is seconds away. One long past due is not: the sweeper is single-replica, and
    /// a row left saying "Retrying" forever would be a worse lie than the one this fixes. The
    /// grace matches web's `RETRY_STALE_MS` — four of the server's 30s sweeps.
    ///
    /// Deliberately `.failed`-only: the quota case can park at `.awaitingInput` instead, where
    /// nothing claims the session is over and a window resetting in four hours would read
    /// absurdly as "Retrying".
    public func retryPending(now: Date = Date()) -> Bool {
        guard effectiveRunState == .failed, let retryAt, let at = RelativeTime.parse(retryAt)
        else { return false }
        return at.timeIntervalSince(now) > -Session.retryStale
    }
    /// How long past due an armed retry is still believed. Mirrors web's `RETRY_STALE_MS`.
    private static let retryStale: TimeInterval = 120
    /// Prefer the explicit field, then the lifecycle timestamps older servers already returned.
    public var effectiveLifecycleState: SessionLifecycleState {
        if let lifecycleState, lifecycleState != .unknown { return lifecycleState }
        if deletedAt != nil { return .trash }
        if completedAt != nil { return .completed }
        return .open
    }

    public init(id: String, title: String?, status: RunStatus, runStatus: RunStatus? = nil,
                sessionState: SessionState? = nil,
                runState: SessionRunState? = nil, lifecycleState: SessionLifecycleState? = nil,
                completedAt: String? = nil, deletedAt: String? = nil,
                capabilities: SessionCapabilities? = nil,
                agentId: String?,
                assignedRunnerId: String?, engine: String? = nil, provider: String? = nil,
                pendingApprovals: Int?, waitingKind: SessionWaitingKind? = nil,
                ownerItems: [SessionOwnerItem]? = nil,
                ownerRequests: [SessionOwnerRequest]? = nil,
                taskMoves: [SessionTaskMoveGroup]? = nil,
                taskId: String? = nil,
                branch: String?,
                updatedAt: String?, model: String? = nil, permissionMode: String? = nil,
                actualPermissionMode: String? = nil, actualPermissionModeAt: String? = nil,
                permissionModeChanges: [SessionPermissionModeChange]? = nil,
                permissionModeChangesHasMore: Bool? = nil,
                permissionModeCorrectionRefusal: SessionPermissionModeCorrectionRefusal? = nil,
                effort: String? = nil, fastMode: Bool? = nil, source: String? = nil, runSource: String? = nil,
                projectId: String? = nil, projectTitle: String? = nil,
                lastAssistantText: String? = nil,
                lastToolUse: String? = nil, lastUserText: String? = nil,
                lastUserFrom: SessionMessageFrom? = nil,
                lastUserFromOrbit: OrbitMessageFrom? = nil,
                lastUserFromExternal: ExternalMessageFrom? = nil,
                recapText: String? = nil, recapAt: String? = nil,
                runningBgCount: Int? = nil, runnerUnreachable: Bool? = nil,
                sandboxQueued: Bool? = nil,
                createdTasksActive: SessionCreatedTasksActive? = nil,
                runningBgJobCount: Int? = nil,
                runningSubagentCount: Int? = nil,
                runningSubagentTitle: String? = nil,
                engineTurnActive: Bool? = nil,
                activity: String? = nil,
                error: String? = nil, endReason: String? = nil, agent: SessionAgentRef? = nil,
                failureReason: SessionFailureReason? = nil,
                sourceState: String? = nil, sourceRefusalCode: String? = nil,
                sourceRefusalDetail: SourceRefusalDetail? = nil, forkSource: String? = nil,
                pinnedAt: String? = nil, createdAt: String? = nil, lastTurnAt: String? = nil,
                listedAt: String? = nil,
                ownerLastSentAt: String? = nil,
                currentTurnStartedAt: String? = nil,
                tags: [SessionTag]? = nil, retryAt: String? = nil,
                poolMemberProviderId: String? = nil, poolKeyId: String? = nil,
                poolCodexLogin: CodexLogin? = nil,
                codexAccount: String? = nil, codexAccountPinned: Bool? = nil,
                claudeAccount: String? = nil, claudeAccountPinned: Bool? = nil,
                antigravityAccount: String? = nil, antigravityAccountPinned: Bool? = nil,
                kimiAccount: String? = nil, kimiAccountPinned: Bool? = nil,
                cursorAccount: String? = nil, cursorAccountPinned: Bool? = nil,
                numTurns: Int? = nil, runtimeSessionId: String? = nil,
                awaitingReplyFrom: [SessionRequestPeer]? = nil, owesReplyTo: [SessionRequestPeer]? = nil,
                folderId: String? = nil,
                confirmationUnderReview: ConfirmationUnderReview? = nil,
                projectMembership: SessionProjectMembership? = nil,
                projectIntegrationRef: String? = nil,
                sessionKind: String? = nil, landing: SessionLandingView? = nil,
                sourceRef: String? = nil, engineStartedAt: String? = nil) {
        var f = Fields(id: id, status: status)
        f.title = title
        f.runStatus = runStatus
        f.sessionState = sessionState
        f.runState = runState
        f.lifecycleState = lifecycleState
        f.completedAt = completedAt
        f.deletedAt = deletedAt
        f.capabilities = capabilities
        f.agentId = agentId
        f.assignedRunnerId = assignedRunnerId
        f.engine = engine
        f.provider = provider
        f.poolMemberProviderId = poolMemberProviderId
        f.poolKeyId = poolKeyId
        f.poolCodexLogin = poolCodexLogin
        f.codexAccount = codexAccount
        f.codexAccountPinned = codexAccountPinned
        f.claudeAccount = claudeAccount
        f.claudeAccountPinned = claudeAccountPinned
        f.antigravityAccount = antigravityAccount
        f.antigravityAccountPinned = antigravityAccountPinned
        f.kimiAccount = kimiAccount
        f.kimiAccountPinned = kimiAccountPinned
        f.cursorAccount = cursorAccount
        f.cursorAccountPinned = cursorAccountPinned
        f.numTurns = numTurns
        f.runtimeSessionId = runtimeSessionId
        f.pendingApprovals = pendingApprovals
        f.waitingKind = waitingKind
        f.ownerItems = ownerItems
        f.ownerRequests = ownerRequests
        f.taskMoves = taskMoves
        f.confirmationUnderReview = confirmationUnderReview
        f.awaitingReplyFrom = awaitingReplyFrom
        f.owesReplyTo = owesReplyTo
        f.taskId = taskId
        f.branch = branch
        f.updatedAt = updatedAt
        f.model = model
        f.permissionMode = permissionMode
        f.actualPermissionMode = actualPermissionMode
        f.actualPermissionModeAt = actualPermissionModeAt
        f.permissionModeChanges = permissionModeChanges
        f.permissionModeChangesHasMore = permissionModeChangesHasMore
        f.permissionModeCorrectionRefusal = permissionModeCorrectionRefusal
        f.effort = effort
        f.fastMode = fastMode
        f.source = source
        f.runSource = runSource
        f.projectId = projectId
        f.projectTitle = projectTitle
        f.projectMembership = projectMembership
        f.projectIntegrationRef = projectIntegrationRef
        f.lastAssistantText = lastAssistantText
        f.lastToolUse = lastToolUse
        f.lastUserText = lastUserText
        f.lastUserFrom = lastUserFrom
        f.lastUserFromOrbit = lastUserFromOrbit
        f.lastUserFromExternal = lastUserFromExternal
        f.recapText = recapText
        f.recapAt = recapAt
        f.runningBgCount = runningBgCount
        f.runnerUnreachable = runnerUnreachable
        f.sandboxQueued = sandboxQueued
        f.createdTasksActive = createdTasksActive
        f.runningBgJobCount = runningBgJobCount
        f.runningSubagentCount = runningSubagentCount
        f.runningSubagentTitle = runningSubagentTitle
        f.engineTurnActive = engineTurnActive
        f.activity = activity
        f.error = error
        f.endReason = endReason
        f.sourceState = sourceState
        f.failureReason = failureReason
        f.sourceRefusalCode = sourceRefusalCode
        f.sourceRefusalDetail = sourceRefusalDetail
        f.forkSource = forkSource
        f.retryAt = retryAt
        f.agent = agent
        f.pinnedAt = pinnedAt
        f.createdAt = createdAt
        f.lastTurnAt = lastTurnAt
        f.listedAt = listedAt
        f.ownerLastSentAt = ownerLastSentAt
        f.currentTurnStartedAt = currentTurnStartedAt
        f.tags = tags
        f.folderId = folderId
        f.sessionKind = sessionKind
        f.landing = landing
        f.sourceRef = sourceRef
        f.engineStartedAt = engineStartedAt
        self.storage = Storage(f)
    }

    private struct Fields: Codable, Equatable, Sendable {
        var id: String
        var title: String? = nil
        var status: RunStatus
        var runStatus: RunStatus? = nil
        @LenientSessionField var phase: SessionPhase?
        @LenientSessionField var released: Bool?
        @LenientSessionField var workFinished: Bool?
        @LenientSessionField var lastTurnOutcome: SessionTurnOutcome?
        @LenientSessionField var waitingOn: SessionWaitingOn?
        @LenientSessionField var holdReason: SessionHoldReason?
        var sessionState: SessionState? = nil
        var runState: SessionRunState? = nil
        var lifecycleState: SessionLifecycleState? = nil
        var completedAt: String? = nil
        var deletedAt: String? = nil
        var capabilities: SessionCapabilities? = nil
        var projectIntegrationRef: String? = nil
        var agentId: String? = nil
        var assignedRunnerId: String? = nil
        var engine: String? = nil
        var provider: String? = nil
        var poolMemberProviderId: String? = nil
        var poolKeyId: String? = nil
        var poolCodexLogin: CodexLogin? = nil
        var codexAccount: String? = nil
        var codexAccountPinned: Bool? = nil
        var claudeAccount: String? = nil
        var claudeAccountPinned: Bool? = nil
        var antigravityAccount: String? = nil
        var antigravityAccountPinned: Bool? = nil
        var kimiAccount: String? = nil
        var kimiAccountPinned: Bool? = nil
        var cursorAccount: String? = nil
        var cursorAccountPinned: Bool? = nil
        var numTurns: Int? = nil
        var runtimeSessionId: String? = nil
        var createdWorkspace: Bool? = nil
        var queuedReason: String? = nil
        var queuedActive: Int? = nil
        var queuedLimit: Int? = nil
        var queuedHeldByJobs: Int? = nil
        var queuedSubagents: Int? = nil
        var queuedRunnerUpdate: QueuedRunnerUpdate? = nil
        var runningOverLimit: RunningOverLimit? = nil
        var runNowAvailable: Bool? = nil
        var runNowRefusal: String? = nil
        var enginePhase: String? = nil
        var coordinatorHandoff: SessionCoordinatorHandoff? = nil
        var coordinatorHandoffReceived: SessionCoordinatorHandoffReceived? = nil
        var pendingApprovals: Int? = nil
        var waitingKind: SessionWaitingKind? = nil
        var ownerItems: [SessionOwnerItem]? = nil
        var ownerRequests: [SessionOwnerRequest]? = nil
        var taskMoves: [SessionTaskMoveGroup]? = nil
        var confirmationUnderReview: ConfirmationUnderReview? = nil
        var awaitingReplyFrom: [SessionRequestPeer]? = nil
        var owesReplyTo: [SessionRequestPeer]? = nil
        var taskId: String? = nil
        var branch: String? = nil
        var updatedAt: String? = nil
        var createdAt: String? = nil
        var lastTurnAt: String? = nil
        var listedAt: String? = nil
        var ownerLastSentAt: String? = nil
        var currentTurnStartedAt: String? = nil
        var pinnedAt: String? = nil
        var model: String? = nil
        var permissionMode: String? = nil
        var actualPermissionMode: String? = nil
        var actualPermissionModeAt: String? = nil
        var permissionModeChanges: [SessionPermissionModeChange]? = nil
        var permissionModeChangesHasMore: Bool? = nil
        var permissionModeCorrectionRefusal: SessionPermissionModeCorrectionRefusal? = nil
        var effort: String? = nil
        var fastMode: Bool? = nil
        var source: String? = nil
        var runSource: String? = nil
        var scheduleRunId: String? = nil
        var chatOrigin: String? = nil
        var chatPlace: SessionChatPlace? = nil
        var answersTo: SessionChatPlace? = nil
        var saysAnswersTo: Bool? = nil
        var projectId: String? = nil
        var projectTitle: String? = nil
        var projectMembership: SessionProjectMembership? = nil
        var lastAssistantText: String? = nil
        var lastToolUse: String? = nil
        var lastUserText: String? = nil
        var lastUserFrom: SessionMessageFrom? = nil
        var lastUserFromOrbit: OrbitMessageFrom? = nil
        var lastUserFromExternal: ExternalMessageFrom? = nil
        var recapText: String? = nil
        var recapAt: String? = nil
        var runningBgCount: Int? = nil
        var runnerUnreachable: Bool? = nil
        var sandboxQueued: Bool? = nil
        var createdTasksActive: SessionCreatedTasksActive? = nil
        var runningBgJobCount: Int? = nil
        var runningSubagentCount: Int? = nil
        var runningSubagentTitle: String? = nil
        var engineTurnActive: Bool? = nil
        var activity: String? = nil
        var error: String? = nil
        var endReason: String? = nil
        var sourceState: String? = nil
        var failureReason: SessionFailureReason? = nil
        var sourceRefusalCode: String? = nil
        var sourceRefusalDetail: SourceRefusalDetail? = nil
        var sourceRef: String? = nil
        var engineStartedAt: String? = nil
        var forkSource: String? = nil
        var retryAt: String? = nil
        var agent: SessionAgentRef? = nil
        var tags: [SessionTag]? = nil
        var folderId: String? = nil
        var shared: Bool? = nil
        var hasGuests: Bool? = nil
        var sessionKind: String? = nil
        var landing: SessionLandingView? = nil
        var standing: WorkStanding? = nil
        var taskTitle: String? = nil

        init(id: String, status: RunStatus) {
            self.id = id
            self.status = status
        }

        private enum LegacyCodingKeys: String, CodingKey { case filingState, archivedAt }

        init(from decoder: Decoder) throws {
            let values = try decoder.container(keyedBy: CodingKeys.self)
            let legacy = try decoder.container(keyedBy: LegacyCodingKeys.self)
            id = try values.decode(String.self, forKey: .id)
            title = try values.decodeIfPresent(String.self, forKey: .title)
            status = try values.decode(RunStatus.self, forKey: .status)
            runStatus = try values.decodeIfPresent(RunStatus.self, forKey: .runStatus)
            phase = try? values.decodeIfPresent(SessionPhase.self, forKey: .phase)
            released = try? values.decodeIfPresent(Bool.self, forKey: .released)
            workFinished = try? values.decodeIfPresent(Bool.self, forKey: .workFinished)
            lastTurnOutcome = try? values.decodeIfPresent(SessionTurnOutcome.self, forKey: .lastTurnOutcome)
            waitingOn = try? values.decodeIfPresent(SessionWaitingOn.self, forKey: .waitingOn)
            holdReason = try? values.decodeIfPresent(SessionHoldReason.self, forKey: .holdReason)
            sessionState = try values.decodeIfPresent(SessionState.self, forKey: .sessionState)
            runState = try values.decodeIfPresent(SessionRunState.self, forKey: .runState)
            lifecycleState = try values.decodeIfPresent(SessionLifecycleState.self, forKey: .lifecycleState)
                ?? legacy.decodeIfPresent(SessionLifecycleState.self, forKey: .filingState)
            completedAt = try values.decodeIfPresent(String.self, forKey: .completedAt)
                ?? legacy.decodeIfPresent(String.self, forKey: .archivedAt)
            deletedAt = try values.decodeIfPresent(String.self, forKey: .deletedAt)
            capabilities = try values.decodeIfPresent(SessionCapabilities.self, forKey: .capabilities)
            projectIntegrationRef = try values.decodeIfPresent(String.self, forKey: .projectIntegrationRef)
            agentId = try values.decodeIfPresent(String.self, forKey: .agentId)
            assignedRunnerId = try values.decodeIfPresent(String.self, forKey: .assignedRunnerId)
            engine = try values.decodeIfPresent(String.self, forKey: .engine)
            provider = try values.decodeIfPresent(String.self, forKey: .provider)
            poolMemberProviderId = try values.decodeIfPresent(String.self, forKey: .poolMemberProviderId)
            poolKeyId = try values.decodeIfPresent(String.self, forKey: .poolKeyId)
            poolCodexLogin = try values.decodeIfPresent(CodexLogin.self, forKey: .poolCodexLogin)
            codexAccount = try values.decodeIfPresent(String.self, forKey: .codexAccount)
            codexAccountPinned = try values.decodeIfPresent(Bool.self, forKey: .codexAccountPinned)
            claudeAccount = try values.decodeIfPresent(String.self, forKey: .claudeAccount)
            claudeAccountPinned = try values.decodeIfPresent(Bool.self, forKey: .claudeAccountPinned)
            antigravityAccount = try values.decodeIfPresent(String.self, forKey: .antigravityAccount)
            antigravityAccountPinned = try values.decodeIfPresent(Bool.self, forKey: .antigravityAccountPinned)
            kimiAccount = try values.decodeIfPresent(String.self, forKey: .kimiAccount)
            kimiAccountPinned = try values.decodeIfPresent(Bool.self, forKey: .kimiAccountPinned)
            cursorAccount = try values.decodeIfPresent(String.self, forKey: .cursorAccount)
            cursorAccountPinned = try values.decodeIfPresent(Bool.self, forKey: .cursorAccountPinned)
            numTurns = try? values.decodeIfPresent(Int.self, forKey: .numTurns)
            runtimeSessionId = try? values.decodeIfPresent(String.self, forKey: .runtimeSessionId)
            createdWorkspace = try? values.decodeIfPresent(Bool.self, forKey: .createdWorkspace)
            queuedReason = try? values.decodeIfPresent(String.self, forKey: .queuedReason)
            queuedActive = try? values.decodeIfPresent(Int.self, forKey: .queuedActive)
            queuedLimit = try? values.decodeIfPresent(Int.self, forKey: .queuedLimit)
            queuedHeldByJobs = try? values.decodeIfPresent(Int.self, forKey: .queuedHeldByJobs)
            queuedSubagents = try? values.decodeIfPresent(Int.self, forKey: .queuedSubagents)
            queuedRunnerUpdate = try? values.decodeIfPresent(QueuedRunnerUpdate.self, forKey: .queuedRunnerUpdate)
            runningOverLimit = try? values.decodeIfPresent(RunningOverLimit.self, forKey: .runningOverLimit)
            runNowAvailable = try? values.decodeIfPresent(Bool.self, forKey: .runNowAvailable)
            runNowRefusal = try? values.decodeIfPresent(String.self, forKey: .runNowRefusal)
            enginePhase = try? values.decodeIfPresent(String.self, forKey: .enginePhase)
            // A shape this build cannot read is no handoff, rather than a session that fails to decode.
            coordinatorHandoff = try? values.decodeIfPresent(SessionCoordinatorHandoff.self, forKey: .coordinatorHandoff)
            coordinatorHandoffReceived = try? values.decodeIfPresent(SessionCoordinatorHandoffReceived.self,
                                                                     forKey: .coordinatorHandoffReceived)
            pendingApprovals = try values.decodeIfPresent(Int.self, forKey: .pendingApprovals)
            waitingKind = try values.decodeIfPresent(SessionWaitingKind.self, forKey: .waitingKind)
            ownerItems = try values.decodeIfPresent([SessionOwnerItem].self, forKey: .ownerItems)
            ownerRequests = try? values.decodeIfPresent([SessionOwnerRequest].self, forKey: .ownerRequests)
            taskMoves = try? values.decodeIfPresent([SessionTaskMoveGroup].self, forKey: .taskMoves)
            confirmationUnderReview = try? values.decodeIfPresent(ConfirmationUnderReview.self,
                                                                  forKey: .confirmationUnderReview)
            awaitingReplyFrom = try? values.decodeIfPresent([SessionRequestPeer].self, forKey: .awaitingReplyFrom)
            owesReplyTo = try? values.decodeIfPresent([SessionRequestPeer].self, forKey: .owesReplyTo)
            taskId = try values.decodeIfPresent(String.self, forKey: .taskId)
            branch = try values.decodeIfPresent(String.self, forKey: .branch)
            updatedAt = try values.decodeIfPresent(String.self, forKey: .updatedAt)
            createdAt = try values.decodeIfPresent(String.self, forKey: .createdAt)
            lastTurnAt = try values.decodeIfPresent(String.self, forKey: .lastTurnAt)
            listedAt = try values.decodeIfPresent(String.self, forKey: .listedAt)
            ownerLastSentAt = try values.decodeIfPresent(String.self, forKey: .ownerLastSentAt)
            currentTurnStartedAt = try values.decodeIfPresent(String.self, forKey: .currentTurnStartedAt)
            pinnedAt = try values.decodeIfPresent(String.self, forKey: .pinnedAt)
            model = try values.decodeIfPresent(String.self, forKey: .model)
            permissionMode = try values.decodeIfPresent(String.self, forKey: .permissionMode)
            actualPermissionMode = try values.decodeIfPresent(String.self, forKey: .actualPermissionMode)
            actualPermissionModeAt = try values.decodeIfPresent(String.self, forKey: .actualPermissionModeAt)
            permissionModeChanges = try values.decodeIfPresent([SessionPermissionModeChange].self, forKey: .permissionModeChanges)
            permissionModeChangesHasMore = try? values.decodeIfPresent(Bool.self, forKey: .permissionModeChangesHasMore)
            permissionModeCorrectionRefusal = try? values.decodeIfPresent(SessionPermissionModeCorrectionRefusal.self,
                                                                          forKey: .permissionModeCorrectionRefusal)
            effort = try values.decodeIfPresent(String.self, forKey: .effort)
            fastMode = try values.decodeIfPresent(Bool.self, forKey: .fastMode)
            source = try values.decodeIfPresent(String.self, forKey: .source)
            runSource = try values.decodeIfPresent(String.self, forKey: .runSource)
            scheduleRunId = try? values.decodeIfPresent(String.self, forKey: .scheduleRunId)
            chatOrigin = try? values.decodeIfPresent(String.self, forKey: .chatOrigin)
            chatPlace = try? values.decodeIfPresent(SessionChatPlace.self, forKey: .chatPlace)
            answersTo = try? values.decodeIfPresent(SessionChatPlace.self, forKey: .answersTo)
            saysAnswersTo = values.contains(.answersTo) ? true : try? values.decodeIfPresent(Bool.self, forKey: .saysAnswersTo)
            projectId = try values.decodeIfPresent(String.self, forKey: .projectId)
            projectTitle = try values.decodeIfPresent(String.self, forKey: .projectTitle)
            projectMembership = try values.decodeIfPresent(SessionProjectMembership.self, forKey: .projectMembership)
            lastAssistantText = try values.decodeIfPresent(String.self, forKey: .lastAssistantText)
            lastToolUse = try values.decodeIfPresent(String.self, forKey: .lastToolUse)
            lastUserText = try values.decodeIfPresent(String.self, forKey: .lastUserText)
            // A sender this build cannot read is none: the row says "You", as it always did, rather than
            // the whole list failing to decode.
            lastUserFrom = try? values.decodeIfPresent(SessionMessageFrom.self, forKey: .lastUserFrom)
            // The same for Orbit's mark: a value this build cannot read is none, and the row says "You".
            lastUserFromOrbit = try? values.decodeIfPresent(OrbitMessageFrom.self, forKey: .lastUserFromOrbit)
            // The same for somebody outside Orbit: a source this build does not know is no sender.
            lastUserFromExternal = try? values.decodeIfPresent(ExternalMessageFrom.self, forKey: .lastUserFromExternal)
            recapText = try values.decodeIfPresent(String.self, forKey: .recapText)
            recapAt = try values.decodeIfPresent(String.self, forKey: .recapAt)
            runningBgCount = try values.decodeIfPresent(Int.self, forKey: .runningBgCount)
            runnerUnreachable = try values.decodeIfPresent(Bool.self, forKey: .runnerUnreachable)
            sandboxQueued = try values.decodeIfPresent(Bool.self, forKey: .sandboxQueued)
            createdTasksActive = try values.decodeIfPresent(SessionCreatedTasksActive.self, forKey: .createdTasksActive)
            runningBgJobCount = try values.decodeIfPresent(Int.self, forKey: .runningBgJobCount)
            runningSubagentCount = try values.decodeIfPresent(Int.self, forKey: .runningSubagentCount)
            runningSubagentTitle = try values.decodeIfPresent(String.self, forKey: .runningSubagentTitle)
            engineTurnActive = try values.decodeIfPresent(Bool.self, forKey: .engineTurnActive)
            activity = try values.decodeIfPresent(String.self, forKey: .activity)
            error = try values.decodeIfPresent(String.self, forKey: .error)
            endReason = try? values.decodeIfPresent(String.self, forKey: .endReason)
            sourceState = try values.decodeIfPresent(String.self, forKey: .sourceState)
            // A shape this build cannot read (a newer server's extra field of another kind) is
            // treated as absent, the contract's own rule for unknown values.
            failureReason = try? values.decodeIfPresent(SessionFailureReason.self, forKey: .failureReason)
            sourceRefusalCode = try values.decodeIfPresent(String.self, forKey: .sourceRefusalCode)
            sourceRefusalDetail = try? values.decodeIfPresent(SourceRefusalDetail.self,
                                                              forKey: .sourceRefusalDetail)
            sourceRef = try? values.decodeIfPresent(String.self, forKey: .sourceRef)
            engineStartedAt = try? values.decodeIfPresent(String.self, forKey: .engineStartedAt)
            forkSource = try? values.decodeIfPresent(String.self, forKey: .forkSource)
            retryAt = try values.decodeIfPresent(String.self, forKey: .retryAt)
            agent = try values.decodeIfPresent(SessionAgentRef.self, forKey: .agent)
            tags = try values.decodeIfPresent([SessionTag].self, forKey: .tags)
            folderId = try values.decodeIfPresent(String.self, forKey: .folderId)
            shared = try? values.decodeIfPresent(Bool.self, forKey: .shared)
            hasGuests = try? values.decodeIfPresent(Bool.self, forKey: .hasGuests)
            // The landing's two fields are optional in both directions: an older server leaves them
            // out, and a shape this build cannot read is that same absence rather than a failed read.
            sessionKind = try? values.decodeIfPresent(String.self, forKey: .sessionKind)
            landing = try? values.decodeIfPresent(SessionLandingView.self, forKey: .landing)
            // On the row itself from the server; whole under its own key in the launch snapshot.
            standing = WorkStanding.beside(decoder)
                ?? (try? values.decodeIfPresent(WorkStanding.self, forKey: .standing))
            taskTitle = try? values.decodeIfPresent(String.self, forKey: .taskTitle)
        }
    }
}

/// One thing waiting on the account owner, riding on the conversation its card is drawn in
/// (contract §7.6 V13).
///
/// The count beside it (`pendingApprovals`) can only say that something is waiting; this says WHICH
/// of the four it is and where the card is, which is what lets the "needs you" bar name it and a
/// press open it without a request of its own. Absent from an older control plane, which leaves
/// the bar saying what it always said.
public struct SessionOwnerItem: Codable, Equatable, Sendable, Identifiable {
    /// The `project_open_item` row. Also the address the card is answered at, and the one the
    /// push payload carries as `openItemID`.
    public let itemId: String
    public let kind: OwnerItemKind
    /// The item's own title, as the server wrote it when the item was opened.
    public let title: String
    /// Since when it has been waiting on the owner (ISO-8601). The bar shows the oldest.
    public let since: String
    /// The short reason an escalated item carries — the server's one clause about what it is
    /// (T9), which the session ROW says after the word "Escalated to you". Absent for the other
    /// three kinds and from a server that predates it, and then the row says the word alone.
    public let need: String?
    /// The item's project's main branch by name, which a merge approval asks to merge into. Nil
    /// with no repository bound and from an older server, and then it is main.
    public let mainBranch: String?

    public var id: String { itemId }

    public init(itemId: String, kind: OwnerItemKind, title: String, since: String,
                need: String? = nil, mainBranch: String? = nil) {
        self.itemId = itemId
        self.kind = kind
        self.title = title
        self.since = since
        self.need = need
        self.mainBranch = mainBranch
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        itemId = try c.decode(String.self, forKey: .itemId)
        kind = try c.decode(OwnerItemKind.self, forKey: .kind)
        title = try c.decode(String.self, forKey: .title)
        since = try c.decode(String.self, forKey: .since)
        // A field this build cannot read is an older server's absence: the item, and the row it
        // arrived on, still stand. Same reading as the branch below.
        need = try? c.decodeIfPresent(String.self, forKey: .need)
        mainBranch = try? c.decodeIfPresent(String.self, forKey: .mainBranch)
    }
}

/// One open `request_owner_action` request on the session that asked it, oldest first — what the
/// row's `OWNER_REQUEST` word names (`@orbit/shared`'s `SessionOwnerRequest`).
public struct SessionOwnerRequest: Codable, Equatable, Sendable, Identifiable {
    /// The request's row. Also the address its card is drawn from.
    public let ownerRequestId: String
    public let kind: SessionOwnerRequestKind
    public let title: String
    /// When it was filed (ISO-8601).
    public let since: String

    public var id: String { ownerRequestId }

    public init(ownerRequestId: String, kind: SessionOwnerRequestKind, title: String, since: String) {
        self.ownerRequestId = ownerRequestId
        self.kind = kind
        self.title = title
        self.since = since
    }

    private enum CodingKeys: String, CodingKey { case ownerRequestId, kind, title, since }

    /// The kind is the only field the row's WORD depends on, and a control plane that learns a new
    /// kind must not take the row down with it: it reads as a kind this build cannot name.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ownerRequestId = try c.decode(String.self, forKey: .ownerRequestId)
        kind = (try? c.decode(SessionOwnerRequestKind.self, forKey: .kind)) ?? .unknown
        title = (try? c.decodeIfPresent(String.self, forKey: .title)) ?? ""
        since = (try? c.decodeIfPresent(String.self, forKey: .since)) ?? ""
    }
}

/// One group of PENDING task moves waiting on a session: one asker's moves out of one project into
/// another (`@orbit/shared`'s `SessionTaskMoveGroup`). The row counts groups but says the moves.
public struct SessionTaskMoveGroup: Codable, Equatable, Sendable {
    public let requestedBySessionId: String
    public let fromProjectId: String
    public let toProjectId: String
    /// How many moves are waiting in the group. Always ≥ 1.
    public let count: Int
    /// The oldest move's request time (ISO-8601).
    public let since: String
    /// The oldest move's title.
    public let title: String
    /// The waiting crossings, oldest first.
    public let handoffIds: [String]

    public init(requestedBySessionId: String, fromProjectId: String, toProjectId: String,
                count: Int, since: String, title: String, handoffIds: [String]) {
        self.requestedBySessionId = requestedBySessionId
        self.fromProjectId = fromProjectId
        self.toProjectId = toProjectId
        self.count = count
        self.since = since
        self.title = title
        self.handoffIds = handoffIds
    }

    private enum CodingKeys: String, CodingKey {
        case requestedBySessionId, fromProjectId, toProjectId, count, since, title, handoffIds
    }

    /// A group this build cannot read whole is not a move this row can name: every field is read
    /// leniently, and a missing count reads as none (`taskMovesRowWord` then keeps the old words).
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        requestedBySessionId = (try? c.decodeIfPresent(String.self, forKey: .requestedBySessionId)) ?? ""
        fromProjectId = (try? c.decodeIfPresent(String.self, forKey: .fromProjectId)) ?? ""
        toProjectId = (try? c.decodeIfPresent(String.self, forKey: .toProjectId)) ?? ""
        count = (try? c.decodeIfPresent(Int.self, forKey: .count)) ?? 0
        since = (try? c.decodeIfPresent(String.self, forKey: .since)) ?? ""
        title = (try? c.decodeIfPresent(String.self, forKey: .title)) ?? ""
        handoffIds = (try? c.decodeIfPresent([String].self, forKey: .handoffIds)) ?? []
    }
}

/// The agent nested on a session row. Model/effort are the effective fallbacks
/// when task/orchestration-created sessions leave their own overrides null.
public struct SessionAgentRef: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public var name: String?
    /// @deprecated No longer served — an agent holds no provider. Read the session's own
    /// `provider`, which is always set and is what the session actually ran on.
    public let provider: String?
    public let model: String?
    public let effort: String?
    /// The workspace's Codex account (`Agent.codexAccount`): what a session that stored none of its
    /// own runs on. Carried by the detail payload's workspace row.
    public var codexAccount: String? = nil
    /// Its Claude account, the same way (`Agent.claudeAccount`).
    public var claudeAccount: String? = nil
    /// Its Antigravity account, the same way (`Agent.antigravityAccount`).
    public var antigravityAccount: String? = nil
    /// Its Kimi Code account, the same way (`Agent.kimiAccount`).
    public var kimiAccount: String? = nil
    /// Its Cursor CLI account, the same way (`Agent.cursorAccount`).
    public var cursorAccount: String? = nil
    /// Its environment, which can decide the account too — a config directory or a key of its own
    /// (`CodexAccounts.automaticOffered`). Carried by the detail payload's workspace row.
    public var env: [String: String]? = nil
    public var antigravityKeyAvailableByRunner: [String: Bool]? = nil
    /// Its folder on the machine, and when it was deleted: the detail payload's workspace row, which
    /// the conversation that made it reads (`CreatedWorkspaceLine`).
    public var workDir: String? = nil
    public var deletedAt: String? = nil
    /// A workspace cloned from GitHub (docs/github-workspace-design.md §4): its repository, and where the clone
    /// stands. All nil for one that is not.
    public var repoUrl: String? = nil
    public var cloneState: String? = nil
    public var cloneError: String? = nil
}

/// A personal colored label (Files.app-style tag) the owner applies to their sessions. The library
/// is fetched from `GET /session-tags` (system tags seeded + always present); each session carries
/// the subset applied to it. `color` is a #RRGGBB hex; `isSystem` marks the 7 preset-color tags,
/// which are selectable but can't be renamed, recolored, or deleted. `position` orders the picker
/// and the row dots (system first).
public struct SessionTag: Codable, Equatable, Sendable, Identifiable, Hashable {
    public let id: String
    public let name: String
    public let color: String
    public let isSystem: Bool
    public let position: Int
    public init(id: String, name: String, color: String, isSystem: Bool = false, position: Int = 0) {
        self.id = id
        self.name = name
        self.color = color
        self.isSystem = isSystem
        self.position = position
    }
}

/// POST /session-tags — create a custom tag (name + #RRGGBB palette color).
public struct CreateSessionTagRequest: Codable, Sendable {
    public let name: String
    public let color: String
    public init(name: String, color: String) { self.name = name; self.color = color }
}

/// PATCH /session-tags/:id — rename and/or recolor a custom tag (system tags are rejected server-side).
public struct UpdateSessionTagRequest: Codable, Sendable {
    public let name: String?
    public let color: String?
    public init(name: String? = nil, color: String? = nil) { self.name = name; self.color = color }
}

/// PUT /sessions/:id/tags — replace a session's full tag set (the picker sends the current selection).
public struct SetSessionTagsRequest: Codable, Sendable {
    public let tagIds: [String]
    public init(tagIds: [String]) { self.tagIds = tagIds }
}

/// PATCH /sessions/:id — rename a session's display title (server trims; empty or >200 chars is a 400).
public struct RenameSessionRequest: Codable, Sendable {
    public let title: String
    public init(title: String) { self.title = title }
}

/// POST /sessions/:id/auto-retry — put back a retry the user switched off. The instant comes from
/// the caller because cancelling cleared the only copy the server had; it must be in the future and
/// within the server's arm-ahead cap.
public struct ArmAutoRetryRequest: Codable, Sendable {
    public let retryAt: String
    public init(retryAt: String) { self.retryAt = retryAt }
}

/// GET /sessions/:id/retry-message — the words this session's Retry button would re-send, chosen
/// by the same server code the automatic retry re-sends with. Empty when there is nothing to
/// re-send. Asked only when the loaded transcript window cannot answer; see
/// `ConsoleModel.retryMessageText`.
public struct RetryMessage: Codable, Equatable, Sendable {
    public let text: String
    /// Attachments carried by the failed turn on the server (`{id, mime, name}`), so a manual retry
    /// from a window holding no echoed `user` bubble still re-sends the images/files of that turn.
    public let attachments: [TurnAttachment]?
    /// The card the words' echo carries when they are another Orbit session's (`sessionMessage`,
    /// apiserver session-message.ts): the Retry then asks the server to re-send them
    /// (`APIClient.resendRetryMessage`, `RetryRoute`). Nil for the owner's own words.
    public let sessionMessage: SessionMessage?
    /// The message these words answer, when they are a Feishu reply: only the server's re-send keeps it (`RetryRoute`).
    public let repliedTo: String?
    /// Who outside Orbit wrote these words: only the server's re-send keeps them that person's (`RetryRoute`).
    public let externalSender: ExternalMessageFrom?
    /// Nothing of anybody's waits to go out — not the owner's words, and not a reply or
    /// confirmation turn the sweep re-sends on its own (`AutoRetryService.retryMessage`). The card
    /// swaps its verb for the platform's continue (`AutoRetryLogic.continueMessage`): sent by hand
    /// now, or by the server at the reset through the switch, which is the arm that owns it.
    public let nothingToResend: Bool?
    /// The person's original authored words when an update continuation changes `text`.
    public let displayPrompt: String?
    /// The durable turn id behind this retry message, when one exists.
    public let turnId: String?
    /// The words to render for the failed turn, preferring `displayPrompt` when present.
    public var effectiveDisplayPrompt: String { displayPrompt ?? text }
    public init(text: String, attachments: [TurnAttachment]? = nil,
                sessionMessage: SessionMessage? = nil, nothingToResend: Bool? = nil,
                displayPrompt: String? = nil, turnId: String? = nil, repliedTo: String? = nil,
                externalSender: ExternalMessageFrom? = nil) {
        self.text = text
        self.attachments = attachments
        self.sessionMessage = sessionMessage
        self.repliedTo = repliedTo
        self.externalSender = externalSender
        self.nothingToResend = nothingToResend
        self.displayPrompt = displayPrompt
        self.turnId = turnId
    }
}

/// POST /sessions/:id/retry-message — the failure card's Retry, asking the server to re-send another
/// session's message as that session's (docs/session-request-reply-contract.md §2.1). No idempotency
/// key: the server derives one from the failed message (criterion 19), so there is nothing here for a
/// second press to spell differently.
public struct RetryResendRequest: Codable, Sendable {
    /// The composer's pending pick, when Retry was pressed after choosing one. The re-send is a
    /// resume, and what the person chose has to travel with it — otherwise picking a provider and
    /// pressing Retry runs on the provider the session was already on, which is the bug this is for.
    /// Both nil, the re-send goes where the session is: what a Retry pressed with nothing chosen must
    /// do, and what every client did before this existed (nils are omitted, so the body is `{}`).
    public let provider: String?
    /// The account of the engine `provider` names, as SendTurnRequest.account.
    public let account: String?
    /// The model the re-send runs on — the provider-error card's "Retry on <model>"; the session stays
    /// on it. Nil, the session's own.
    public let model: String?
    /// With `switchEngine`, the other engine the session goes on with (docs/limit-engine-switch-design.md).
    public let engine: String?
    public let switchEngine: Bool?
    public init(provider: String? = nil, account: String? = nil, model: String? = nil,
                engine: String? = nil, switchEngine: Bool? = nil) {
        self.provider = provider
        self.account = account
        self.model = model
        self.engine = engine
        self.switchEngine = switchEngine
    }
}

/// POST /sessions/:id/turns — send a user message or raw shell command.
public struct SessionTurnRequest: Codable, Sendable {
    public let clientTurnId: String   // client UUID, idempotency key
    public let content: String
    public let kind: String           // "message" | "shell"
    public let attachmentIds: [String]?
    /// `NEXT_TURN` to queue a message behind a running turn instead of sending it into that turn;
    /// nil (left out of the body) keeps the server's own placement, as every send before it had.
    public let intent: String?
    /// A wiki chat's page and selection, beside the owner's words rather than in them (wiki contract
    /// `chat.turns`). Nil leaves the field out: any other session refuses one.
    public let wikiContext: WikiChatContext?
    /// A Drive chat's folder and selection, beside the owner's words (`driveContext`, src/shared/src/driveChat.ts).
    /// Nil leaves the field out: any other session refuses one.
    public let driveContext: DriveChatContext?
    /// A Scheduled page chat's view (`context`, docs/scheduled-chat-design.md §4.2): the list's workspace filter and the
    /// schedule whose chip is on. Nil leaves the field out; any other session ignores one.
    public let context: SchedulePageChatContext?
    /// Prompt optimizer (D2): the text is the optimizer's prompt, sent exactly as inserted, so
    /// Translation neither holds nor translates it. Nil leaves the key out (`PromptOptimizerState.skipTranslation`).
    public let skipTranslation: Bool?
    /// Prompt optimizer (D2): the text is the reading copy Use inserted, and this is the optimizer's
    /// agent-language prompt, which Translation releases instead of translating. Nil leaves the key out
    /// (`PromptOptimizerState.optimizedTranslation`).
    public let optimizedTranslation: String?
    public init(clientTurnId: String, content: String, kind: String = "message", attachmentIds: [String]? = nil,
                intent: String? = nil, wikiContext: WikiChatContext? = nil, driveContext: DriveChatContext? = nil,
                context: SchedulePageChatContext? = nil,
                skipTranslation: Bool? = nil, optimizedTranslation: String? = nil) {
        self.context = context
        self.clientTurnId = clientTurnId
        self.content = content
        self.kind = kind
        self.attachmentIds = attachmentIds
        self.intent = intent
        self.wikiContext = wikiContext
        self.driveContext = driveContext
        self.skipTranslation = skipTranslation
        self.optimizedTranslation = optimizedTranslation
    }
}

/// POST /sessions/:id/interrupt WITH a body — stop the turn that is running and queue what to
/// do instead, in one request.
///
/// The two halves cannot be two requests. Interrupting drops the follow-ups queued behind the
/// running turn (stopping means stop), so a client that interrupted and then sent would be racing
/// its own delete; and a message sent while the turn still runs is filed as a steer — written INTO
/// the turn being stopped, the opposite of what was asked. Sent together, the follow-up is filed
/// after the drop and delivered as the next turn.
public struct SessionInterruptRequest: Codable, Sendable {
    /// Idempotency key for the follow-up; it also keys the interrupt, so a retry re-files neither.
    public let clientTurnId: String
    public let content: String
    public let attachmentIds: [String]?
    public init(clientTurnId: String, content: String, attachmentIds: [String]? = nil) {
        self.clientTurnId = clientTurnId
        self.content = content
        self.attachmentIds = attachmentIds
    }
}

/// POST /sessions/:id/interrupt WITHOUT a follow-up — the composer's Stop, and the one thing that
/// makes it more than an interrupt.
///
/// An interrupt does not kill anything: the engine's process, its conversation and its stdin
/// survive it, which is the entire difference from ending a session. `stopBackgroundWork` is the
/// explicit ask to also end what the session left running — the runner's jobs (a dev server or
/// watcher included), the engine's own shells and Monitors, and its background Workflows. It has to
/// be a field rather than a second request for the same reason the follow-up does: one press is one
/// decision, and two requests could apply half of it.
///
/// Deliberately NOT sent by `interrupt(sessionID:)`'s default: an interrupt that says nothing extra
/// must stay an interrupt that kills nothing, or the difference between stopping a turn and ending a
/// session disappears silently. The body is omitted entirely when the flag is off.
public struct SessionStopRequest: Codable, Sendable {
    public let stopBackgroundWork: Bool
    public init(stopBackgroundWork: Bool = true) {
        self.stopBackgroundWork = stopBackgroundWork
    }
}

public struct TurnAccepted: Codable, Sendable {
    public let turnId: String?
    public let seq: Int?
    public let status: String?
    /// What the server filed this message as — `message`, `shell`, or `steer` — which is not what
    /// was asked for: a message sent while a turn is running becomes a steer, written into that
    /// turn instead of queued behind it (`SteerDelivery`). Nil from a server that predates the
    /// kind, which is the pre-steer behaviour: queued.
    public let kind: String?
    /// Where the server put this turn, decided under the Session row lock: `accepted` (the
    /// executable head, delivered now), `queued` (waiting behind a turn in flight) or `steer`.
    /// Authoritative over the send's own guess (`ComposerLogic.willQueue`), which reads a status
    /// that can be stale — web parity: `turnPlacementOf`. Nil from a server that predates it.
    public let placement: String?
    /// Where the message actually landed, when that is not the session it was sent to.
    ///
    /// A task has one run at a time, and the platform re-dispatches a failed one within seconds —
    /// so the session on screen can stop being the task's current run with nothing here changing.
    /// This door now hands the message to whichever run holds the task instead of refusing it, and
    /// says so by naming that run. Its PRESENCE is the fact: absent is the ordinary resume, which
    /// is what every build before this one assumed unconditionally, so an older server that never
    /// sends it keeps behaving exactly as it did.
    /// Contract: `docs/session-message-routing-contract.md` §2.1.
    public let routedToSessionId: String?
    /// Settings › Translation: the message is being translated (state TRANSLATING) before the engine
    /// gets it. Raw, read by `TurnTranslation.parse`; absent when translation was not involved.
    public let translation: JSONValue?
    public var turnTranslation: TurnTranslation? { TurnTranslation.parse(translation) }
}

/// One user turn from GET /sessions/:id/turns?view=active that no transcript event draws yet: the
/// accepted head a runner has taken (or is about to), the turns queued behind it, and steers. These
/// rows have not entered the transcript event stream; clients render the head where its echo will
/// land and the rest as the queued tail, and reconcile them again whenever `queued_turns_changed`
/// arrives.
public struct QueuedTurnInfo: Codable, Equatable, Sendable {
    public struct Attachment: Codable, Equatable, Sendable {
        public let id: String
        public let mimeType: String
        /// What the file was called; nil from a server that does not list it.
        public let name: String?
        public init(id: String, mimeType: String, name: String? = nil) {
            self.id = id
            self.mimeType = mimeType
            self.name = name
        }
    }

    public let turnId: String
    public let kind: String?
    /// Where the server placed this turn, under the Session row lock — never inferred here:
    /// `accepted` is the executable head, which a runner has taken or is about to and which nobody
    /// can withdraw any more; `queued` waits behind it; `steer` is on its way into the turn already
    /// running. Nil from a server that predates the active view, whose listing holds only queued
    /// turns and steers, told apart by `kind` as they always were.
    public let placement: String?
    /// The accepted head: the runner's now, drawn where its echo will land rather than in the queue.
    public var isAccepted: Bool { placement == "accepted" }
    /// When the server filed the turn (ISO-8601) — the moment an accepted turn's placeholder carries
    /// until its echo brings the runner's own (web: `AcceptedUserTurn.acceptedAt`).
    public let createdAt: String?
    /// For a steer, the executable turn it was written into.
    public let targetTurnId: String?
    /// The server's durable receipt for a message written into the running turn that never made it:
    /// `failed`, or `unconfirmed` when nothing could say whether the engine read it — with the
    /// receipt's own code and reason. Nil on every turn still on its way.
    public let delivery: String?
    public let deliveryCode: String?
    public let deliveryReason: String?
    public let content: String
    /// Optional for rolling compatibility with a server that predates attachment refs on this list.
    public let attachments: [Attachment]?
    /// An exception item's delivery carries the item's own fields beside its words, as an object of
    /// the same shape a `user` event records under `openItemDelivery` — held raw so the ONE reader of
    /// that shape reads this too (`OpenItemDelivery.parseCard`), rather than a second decoding of the
    /// same fields drifting from the echo's. Absent on every ordinary message, and on every server
    /// that predates the field, which is why the queue's bubble then keeps its old reading: the
    /// paragraph, with no card drawn from it.
    public let openItemDelivery: JSONValue?
    /// The card this queued turn is, read by the same function the runner's echo is read by. Nil
    /// unless `openItemDelivery` is one.
    public var itemCard: OpenItemDelivery? { OpenItemDelivery.parseCard(openItemDelivery) }
    /// The same for the owner's answer handed to the coordinator (`ownerAnswer`) — held raw for
    /// `OwnerAnswer.parseCard`, the reader the echo's payload is read by, so the line drawn while the
    /// answer waits is the line its echo is drawn as. Nil on every other turn, and from a server that
    /// predates the field.
    public let ownerAnswer: JSONValue?
    public var ownerAnswerCard: OwnerAnswer? { OwnerAnswer.parseCard(ownerAnswer) }
    /// The same for a fact told to this session — a coordinator told of a committed fact, or a session
    /// the answer to its criteria proposal (`coordinatorDelivery`) — held raw for
    /// `CoordinatorDelivery.parseCard`, the reader the echo's payload is read by, so the line drawn while
    /// the turn waits is the line its echo is drawn as. Nil on every other turn, and from a server that
    /// predates the field.
    public let coordinatorDelivery: JSONValue?
    public var coordinatorDeliveryCard: CoordinatorDelivery? { CoordinatorDelivery.parseCard(coordinatorDelivery) }
    /// The same for the turn that hands a task's run its brief (`taskStart`) — a resumed run's, or a
    /// run's opening turn while no runner has taken it — held raw for `TaskStart.parseCard`, the reader the echo's
    /// payload is read by. Nil on every other turn, and from a server that predates the field.
    public let taskStart: JSONValue?
    public var taskStartCard: TaskStart? { TaskStart.parseCard(taskStart) }
    /// The same for the message telling a coordinator its project was started (`projectStarted`),
    /// held raw for `ProjectStarted.parseCard` — the reader the echo's payload is read by.
    public let projectStarted: JSONValue?
    public var startedCard: ProjectStarted? { ProjectStarted.parseCard(projectStarted) }
    /// Who sent this turn, when it is another Orbit session's message (`sessionMessage`) — held raw
    /// for `SessionMessage.parseCard`, the reader the echo's payload is read by, so the card drawn
    /// while the message waits is the one its echo is drawn as. Nil on every turn nobody's session
    /// sent, and from a server that predates the field.
    public let sessionMessage: JSONValue?
    public var senderCard: SessionMessage? { SessionMessage.parseCard(sessionMessage) }
    /// Who outside Orbit sent this turn — a connected Feishu group's member (`externalSender`) — held raw
    /// for `ExternalSender.parse`, the reader the echo's payload is read by. Nil on every other turn, and
    /// from a server that predates the field.
    public let externalSender: JSONValue?
    public var externalSenderFrom: ExternalMessageFrom? { ExternalSender.parse(externalSender) }
    /// The start of the message a Feishu reply was made to (`repliedTo`), held raw for `RepliedTo.parse`, the reader
    /// the echo's payload is read by. Nil on every other turn, and from a server that predates the field.
    public let repliedTo: JSONValue?
    /// The outcomes a reply turn hands back (`sessionReplies`) — held raw for `SessionReply.parse`,
    /// the reader the echo's payload is read by, so the queue draws the reply cards the echo will be
    /// drawn as. Nil on every other turn, and from a server that predates the field.
    public let sessionReplies: JSONValue?
    public var replyCards: [SessionReply]? {
        sessionReplies.flatMap { SessionReply.parse(.object(["sessionReplies": $0])) }
    }
    /// A confirmation review's two turns — the request a reviewer is handed and the reviewer's
    /// return handed to the run — held raw for the readers the echo's payload is read by
    /// (`ConfirmationReviewTurns.swift`). Nil on every other turn, and from an older server.
    public let confirmationReviewRequest: JSONValue?
    public var reviewRequestCard: ConfirmationReviewRequestCard? {
        ConfirmationReviewRequestCard.parseCard(confirmationReviewRequest)
    }
    public let confirmationReturn: JSONValue?
    public var reviewReturnCard: ConfirmationReturnCard? { ConfirmationReturnCard.parseCard(confirmationReturn) }
    /// The owner's answers handed to the reviewer (`confirmationAnswers`, §7 Q5), held raw the same way.
    public let confirmationAnswers: JSONValue?
    public var reviewAnswersCard: ConfirmationAnswersCard? { ConfirmationAnswersCard.parseCard(confirmationAnswers) }
    /// Five more of Orbit's own turns (`OrbitTurnCards.swift`), held raw for the readers the echo's
    /// payload is read by: a revision handed to the session that dispatched its task, a send-back's
    /// note handed to the run, a task run's question and its notify handed to the coordinator, and the
    /// opening of a session Orbit opened. Nil on every other turn, and from an older server.
    public let evidenceReview: JSONValue?
    public let evidenceSendBack: JSONValue?
    public let runQuestion: JSONValue?
    public let runNotice: JSONValue?
    public let taskFailure: JSONValue?
    public let sessionOpening: JSONValue?
    /// The same for a scheduled run's opening turn (`scheduledRun`) — held raw for
    /// `ScheduledRunCard.parseCard`, the reader the echo's payload is read by. Nil on every other
    /// turn, and from a server that predates the field.
    public let scheduledRun: JSONValue?
    /// Every card this turn is drawn as while it waits, each read as above — the one place the queue's
    /// cards are gathered, so the row reconciled in place and the row first seen in a listing carry
    /// the same ones (`TranscriptReducer.reconcileQueuedTurns`).
    public var cards: TurnCards {
        TurnCards(itemCard: itemCard, ownerAnswer: ownerAnswerCard, coordinatorDelivery: coordinatorDeliveryCard,
                  taskStart: taskStartCard, startedCard: startedCard,
                  sessionMessage: senderCard, externalSender: externalSenderFrom, repliedTo: RepliedTo.parse(repliedTo),
                  sessionReplies: replyCards,
                  reviewRequest: reviewRequestCard, reviewReturn: reviewReturnCard,
                  reviewAnswers: reviewAnswersCard,
                  evidenceReview: EvidenceReviewCard.parseCard(evidenceReview),
                  evidenceSendBack: EvidenceSendBackCard.parseCard(evidenceSendBack),
                  runQuestion: RunQuestionCard.parseCard(runQuestion),
                  runNotice: RunNoticeCard.parseCard(runNotice),
                  taskFailure: TaskFailureCard.parseCard(taskFailure),
                  sessionOpening: SessionOpeningCard.parseCard(sessionOpening),
                  scheduledRun: ScheduledRunCard.parseCard(scheduledRun))
    }
    /// The control plane wrote this turn itself — an acceptance round, a task's brief, a wake, a
    /// delivery — so nobody typed its words. Nil on every turn somebody sent, and from a server that
    /// predates the field.
    public let authoredByOrbit: Bool?
    /// Settings › Translation: a held message (TRANSLATING / FAILED, `content` still what the owner
    /// wrote) or a delivered one. Raw, read by `TurnTranslation.parse`.
    public let translation: JSONValue?
    public var turnTranslation: TurnTranslation? { TurnTranslation.parse(translation) }
    /// The session's opening prompt, listed as the accepted head until the runner echoes it — so a
    /// session no runner has claimed yet still shows its first message. Nil on every other turn, and
    /// from a server that predates the field.
    public let opening: Bool?

    public init(turnId: String, kind: String? = nil, content: String,
                attachments: [Attachment]? = nil, openItemDelivery: JSONValue? = nil,
                ownerAnswer: JSONValue? = nil, coordinatorDelivery: JSONValue? = nil, taskStart: JSONValue? = nil,
                projectStarted: JSONValue? = nil, sessionMessage: JSONValue? = nil,
                externalSender: JSONValue? = nil, repliedTo: JSONValue? = nil,
                sessionReplies: JSONValue? = nil, authoredByOrbit: Bool? = nil, confirmationReviewRequest: JSONValue? = nil,
                confirmationReturn: JSONValue? = nil, confirmationAnswers: JSONValue? = nil,
                evidenceReview: JSONValue? = nil, evidenceSendBack: JSONValue? = nil,
                runQuestion: JSONValue? = nil, runNotice: JSONValue? = nil, taskFailure: JSONValue? = nil, sessionOpening: JSONValue? = nil,
                scheduledRun: JSONValue? = nil,
                placement: String? = nil, createdAt: String? = nil,
                targetTurnId: String? = nil, delivery: String? = nil, deliveryCode: String? = nil,
                deliveryReason: String? = nil, translation: JSONValue? = nil, opening: Bool? = nil) {
        self.translation = translation
        self.turnId = turnId
        self.kind = kind
        self.placement = placement
        self.createdAt = createdAt
        self.targetTurnId = targetTurnId
        self.delivery = delivery
        self.deliveryCode = deliveryCode
        self.deliveryReason = deliveryReason
        self.content = content
        self.attachments = attachments
        self.openItemDelivery = openItemDelivery
        self.ownerAnswer = ownerAnswer
        self.coordinatorDelivery = coordinatorDelivery
        self.taskStart = taskStart
        self.projectStarted = projectStarted
        self.sessionMessage = sessionMessage
        self.externalSender = externalSender
        self.repliedTo = repliedTo
        self.sessionReplies = sessionReplies
        self.authoredByOrbit = authoredByOrbit
        self.confirmationReviewRequest = confirmationReviewRequest
        self.confirmationReturn = confirmationReturn
        self.confirmationAnswers = confirmationAnswers
        self.evidenceReview = evidenceReview
        self.evidenceSendBack = evidenceSendBack
        self.runQuestion = runQuestion
        self.runNotice = runNotice
        self.taskFailure = taskFailure
        self.sessionOpening = sessionOpening
        self.scheduledRun = scheduledRun
        self.opening = opening
    }
}

/// POST /sessions — create a session with an initial prompt.
public struct CreateSessionRequest: Codable, Sendable {
    public let prompt: String
    public let title: String?
    public let agentId: String?
    public let assignedRunnerId: String?
    /// The engine picked on the new-session screen — the CLI the session runs on for good — sent with
    /// the credential of it picked there (docs/provider-engine-contract.md §3.2). Nil omits both, so the
    /// session starts where this project last started.
    public let engine: String?
    /// The credential picked on the new-session screen: an engine's own sign-in (the engine's name),
    /// OpenCode's own configuration, an account pool or a key — one `engine` runs.
    public let provider: String?
    public let model: String?
    public let permissionMode: String?
    /// Provider-defined effort / variant value; nil omits the field and "" explicitly clears it.
    public let effort: String?
    /// Start the session in the runtime's fast lane. Nil omits the field — what every session that
    /// never picked one sends, and what the server reads as off. The composer draws the control
    /// only where `AgentDefaults.fastModeAvailable` says the lane exists for this model.
    public let fastMode: Bool?
    /// Seed the first turn as a `!cmd` shell turn (run on the runner, bypassing claude) instead
    /// of a normal message; nil/false → a normal prompt.
    public let shell: Bool?
    public let attachmentIds: [String]?
    /// Which of the runner's Codex accounts the session runs on (`default` or a slot id), picked on
    /// the new-session screen — which pins it there. Nil omits it: the server then uses the
    /// workspace's, or Automatic.
    public let codexAccount: String?
    /// The same for a session on the built-in Claude engine: one of the runner's Claude accounts.
    public let claudeAccount: String?
    /// The same for a session on the built-in Antigravity engine: one of the runner's Google accounts.
    public let antigravityAccount: String?
    /// The same for a session on the built-in Kimi Code engine: one of the runner's Kimi accounts.
    public let kimiAccount: String?
    /// The same for a session on Cursor CLI's own sign-in: one of the runner's Cursor CLI accounts.
    public let cursorAccount: String?
    /// The folder the new session is filed in — one started from a folder's page lands in that
    /// folder (docs/session-folders-move-design.md §3.2). It has to be one of this workspace's
    /// folders, else the server answers 400. Nil omits it: the session is in no folder.
    public let folderId: String?
    /// Instead of `agentId`, on `assignedRunnerId`: the folder of a workspace this session makes, in
    /// the transaction that creates it (docs/first-workspace-contract.md §3).
    public let newWorkspace: NewWorkspaceRequest?
    /// Prompt optimizer (D2): the opening message is the optimizer's prompt, sent as inserted. Nil omits it.
    public let skipTranslation: Bool?
    /// Prompt optimizer (D2): the opening message is the reading copy Use inserted; this is its agent-language
    /// prompt. Nil omits it.
    public let optimizedTranslation: String?
    /// A UUID minted at the press of the new-session Send: POST /sessions answers a repeat of it with the
    /// session the first made (migration 1730), so Retry sends the same one and never makes a second
    /// session. Nil omits it — a `!cmd` first message and every create that is not a first-message send.
    public let clientRequestId: String?
    /// In a team, who sees the session: nil leaves it to the reader's own choice for new work there.
    public let visibility: WorkVisibility?
    public init(prompt: String, title: String? = nil, agentId: String? = nil, assignedRunnerId: String? = nil,
                engine: String? = nil, provider: String? = nil,
                model: String? = nil, permissionMode: String? = nil, effort: String? = nil,
                fastMode: Bool? = nil,
                shell: Bool? = nil, attachmentIds: [String]? = nil, codexAccount: String? = nil,
                claudeAccount: String? = nil, antigravityAccount: String? = nil, kimiAccount: String? = nil,
                cursorAccount: String? = nil, folderId: String? = nil,
                newWorkspace: NewWorkspaceRequest? = nil, skipTranslation: Bool? = nil,
                optimizedTranslation: String? = nil, clientRequestId: String? = nil,
                visibility: WorkVisibility? = nil) {
        self.visibility = visibility
        self.clientRequestId = clientRequestId
        self.skipTranslation = skipTranslation
        self.optimizedTranslation = optimizedTranslation
        self.prompt = prompt
        self.title = title
        self.agentId = agentId
        self.assignedRunnerId = assignedRunnerId
        self.engine = engine
        self.provider = provider
        self.model = model
        self.permissionMode = permissionMode
        self.effort = effort
        self.fastMode = fastMode
        self.shell = shell
        self.attachmentIds = attachmentIds
        self.codexAccount = codexAccount
        self.claudeAccount = claudeAccount
        self.antigravityAccount = antigravityAccount
        self.kimiAccount = kimiAccount
        self.cursorAccount = cursorAccount
        self.folderId = folderId
        self.newWorkspace = newWorkspace
    }
}

/// POST /sessions/:id/merge-repair — the server derives the prompt from the current recovery.
public struct MergeRepairRequest: Codable, Sendable {
    public let preparePR: Bool
    public init(preparePR: Bool = false) { self.preparePR = preparePR }
}

/// The durable approval record (GET /sessions/:id/approvals). Distinct from the live
/// `approval_request` SSE nudge; this is the source of truth on (re)connect.
public struct ApprovalInfo: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let toolName: String?
    public let status: String?
    public let input: JSONValue?
    /// The engine's call this card asks about: an answered question's record finds its card by it.
    public let toolUseId: String?
    /// The SubAgent run that asked under this session; absent on a card the session asked itself.
    public let subagentRunId: String?
    /// Settings › Translation (3A): what the card shows in the owner's language. Raw, read by
    /// `ApprovalTranslation.parse`.
    public let translation: JSONValue?
    /// Who answers it, in a team only.
    public let decider: CardDecider?
}

/// One background shell from GET /sessions/:id/background — the server's authoritative, complete
/// list of every Bash(run_in_background) the session launched, derived over ALL persisted events
/// with output recovered from the agent's Read polls of the `.output` file. Mirrors `BgShell` in
/// @orbit/shared; only the fields the tray needs are decoded. Seeds the reducer via `seedBackground`.
public struct BgShellDTO: Decodable, Sendable {
    public let shellId: String
    /// tool_use id of the launching Bash call — the key every live `background_*` event correlates
    /// on, so seeding under it lets live updates land on the same row.
    public let toolUseId: String
    public let command: String?
    public let description: String?
    /// Web status vocabulary: running | done | failed | killed | unknown.
    public let status: String
    public let latestOutput: String?
    public let startedTs: String?
    /// `shell`, `agent`, `workflow` or `job` (a runner-hosted bg_run) — what launched it. Absent from
    /// older servers, which list shells only; a kind this client does not know is drawn as a shell.
    public let kind: String?
    /// When its end was reported; absent while it runs and from older servers.
    public let endedAt: String?
    /// An agent's or workflow's last progress, carried by the notification that ended it.
    public let progress: JSONValue?
    /// Why a killed one was killed (`requested`, `stopped_by_owner`, `runner_shutdown`, …).
    public let reason: String?
    /// A runner-hosted job's exit code, once it exited.
    public let exitCode: Int?
    /// Whether the owner can stop it from the app; absent from older servers, which reads as not.
    public let stoppable: Bool?

    /// Map to the reducer's `BackgroundProc`: key by `toolUseId`, translate the web status vocab to
    /// the native one, and default a missing output to empty (the tray shows "No output captured yet").
    public func asBackgroundProc() -> BackgroundProc {
        BackgroundProc(id: toolUseId,
                       command: command?.isEmpty == false ? command : nil,
                       description: description,
                       status: status == "done" ? "completed" : status,
                       outputTail: latestOutput ?? "",
                       startedAt: startedTs,
                       kind: kind,
                       taskId: shellId,
                       endedAt: endedAt,
                       reason: reason,
                       exitCode: exitCode,
                       stoppable: stoppable)
    }

    /// The progress this row ended with, for `seedBackground`.
    public var taskProgress: TaskProgress? { TaskProgress.from(progress) }
}

public enum ApprovalBehavior: String, Codable, Sendable {
    case allow
    case deny
}

/// A session-scoped claude permission rule to add on "allow + remember same kind", so future
/// calls auto-allow without re-prompting. `toolName` is the gated tool ("Bash", "Edit"…);
/// `ruleContent` narrows it (Bash uses a command prefix like `git commit:*`) — omit to allow
/// every call to that tool. Mirrors `PermissionRule` in src/shared/src/dto.ts.
public struct PermissionRule: Codable, Equatable, Sendable {
    public let toolName: String
    public let ruleContent: String?
    public init(toolName: String, ruleContent: String? = nil) {
        self.toolName = toolName
        self.ruleContent = ruleContent
    }
}

/// POST /sessions/:id/approvals/:approvalId/decision. Mirrors `ApprovalDecisionRequest` in
/// src/shared/src/dto.ts, key for key: the control plane reads nothing else.
public struct ApprovalDecisionRequest: Codable, Sendable {
    public let behavior: ApprovalBehavior
    public let message: String?
    /// AskUserQuestion answers: question text → selected labels.
    public let answers: [String: [String]]?
    /// Optional "remember these kinds" rules, one per distinct sub-command of a Bash line. The
    /// single `rememberRule` this used to send has not been read by the server since June 2026,
    /// which made every "Allow & remember" a plain Allow.
    public let rememberRules: [PermissionRule]?
    /// The single-task create card's Create and start (`Approvals.createAndStartRequest`): the yes
    /// also starts the new task's run. Nil leaves the key out of the JSON altogether, so every other
    /// answer, that card's own Create it included, is the body it was before the choice existed.
    public let startAfterCreate: Bool?
    /// Settings › Translation: send the owner's own words untranslated — the Send as written of a
    /// decision refused 422 TRANSLATION_FAILED. Nil leaves the key out.
    public let sendAsWritten: Bool?
    /// Antigravity hooks trust (`orbit_agy_hooks_trust`): deny trust and switch this session to
    /// Bypass instead. Nil leaves the key out of the JSON altogether.
    public let useBypass: Bool?
    public init(behavior: ApprovalBehavior, message: String? = nil,
                answers: [String: [String]]? = nil, rememberRules: [PermissionRule]? = nil,
                startAfterCreate: Bool? = nil, sendAsWritten: Bool? = nil,
                useBypass: Bool? = nil) {
        self.sendAsWritten = sendAsWritten
        self.behavior = behavior
        self.message = message
        self.answers = answers
        self.rememberRules = rememberRules
        self.startAfterCreate = startAfterCreate
        self.useBypass = useBypass
    }
}

/// A single file's unified diff (GET /sessions/:id/diff → `{ patches: [FilePatch] }`).
/// Mirrors `FilePatch` in src/shared/src/dto.ts.
public struct FilePatch: Codable, Equatable, Sendable, Identifiable {
    public let path: String
    public let patch: String?
    public let truncated: Bool?
    public var id: String { path }
}

public struct SessionDiff: Codable, Equatable, Sendable {
    public let patches: [FilePatch]
}

/// One file changed by a worktree-isolated session — the compact diff summary the runner computes
/// (`git diff base..branch`). `status` is the git name-status letter (A/M/D/R/…); `additions` /
/// `deletions` are -1 for a binary file. Mirrors `ChangedFile` in src/shared/src/dto.ts (web's
/// `SessionChangedFile`) and rides on the `SessionDetail` payload, not the `/diff` side-table.
public struct SessionChangedFile: Codable, Equatable, Sendable, Identifiable {
    public let path: String
    public let additions: Int
    public let deletions: Int
    public let status: String
    public var id: String { path }
    public init(path: String, additions: Int, deletions: Int, status: String) {
        self.path = path
        self.additions = additions
        self.deletions = deletions
        self.status = status
    }
}

/// One file a branch commit changed. Additions/deletions are -1 for a binary file, as in `SessionChangedFile`.
public struct BranchCommitFile: Codable, Equatable, Sendable {
    public let path: String
    public let additions: Int
    public let deletions: Int
    public init(path: String, additions: Int, deletions: Int) {
        self.path = path
        self.additions = additions
        self.deletions = deletions
    }
}

/// One commit of a session's branch, between its base and its tip, as the runner reads it (runner
/// branch_commits.go; @orbit/shared `BranchCommit`). The worktree bar counts these and its sheet lists
/// them, newest first (board docs/mocks/session-commits-first/02-native).
public struct BranchCommit: Codable, Equatable, Sendable, Identifiable {
    public let sha: String
    public let subject: String
    public let body: String?
    /// ISO 8601 committer date.
    public let committedAt: String
    /// Set when the runner made the commit itself: "session-end", "commit-button" or "checkpoint".
    /// Nil for a commit the agent made.
    public let savedBy: String?
    public let files: [BranchCommitFile]
    public let filesTruncated: Bool?
    public var id: String { sha }
    public init(sha: String, subject: String, body: String? = nil, committedAt: String, savedBy: String? = nil,
                files: [BranchCommitFile], filesTruncated: Bool? = nil) {
        self.sha = sha
        self.subject = subject
        self.body = body
        self.committedAt = committedAt
        self.savedBy = savedBy
        self.files = files
        self.filesTruncated = filesTruncated
    }
    /// The commit's files as the diff list takes them (no status letter: a commit reports none).
    public var changedFiles: [SessionChangedFile] {
        files.map { SessionChangedFile(path: $0.path, additions: $0.additions, deletions: $0.deletions, status: "") }
    }
}

/// The agent nested on a session detail, as the worktree bar reads it: the id plus the agent's
/// remembered default merge target (set when the user last switched targets in the merge dropdown;
/// nil = the runner's auto-detected default). Distinct from `SessionAgentRef` (list rows), which
/// carries name/model instead of the merge target.
/// The landing a code session's work fed (§2.9 LS1's derived `sourceLanding`): the label at the
/// source session's own bottom opens it. Absent from a session that produced no landing work, and
/// from a server that predates the field.
public struct SessionSourceLanding: Codable, Equatable, Sendable {
    /// The LANDING session's id, available before its row exists (it is pre-generated).
    public let landingSessionId: String
    /// `TASK` or `PROMOTION`.
    public let subject: String
    /// The newest attempt's job state.
    public let state: String
    /// The step the newest attempt last reported, or the one it stopped at.
    public let phase: String?
    /// `LANDED | ALREADY_LANDED | NOTHING_TO_LAND | MERGED | HANDLED | DECLINED | CANCELLED |
    /// DELETED`, or nil while the subject is open.
    public let settledAs: String?
    /// The branch the attempt writes, as the job froze it.
    public let targetRef: String

    public init(landingSessionId: String, subject: String = "", state: String = "",
                phase: String? = nil, settledAs: String? = nil, targetRef: String = "") {
        self.landingSessionId = landingSessionId
        self.subject = subject
        self.state = state
        self.phase = phase
        self.settledAs = settledAs
        self.targetRef = targetRef
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        landingSessionId = try c.decodeIfPresent(String.self, forKey: .landingSessionId) ?? ""
        subject = try c.decodeIfPresent(String.self, forKey: .subject) ?? ""
        state = try c.decodeIfPresent(String.self, forKey: .state) ?? ""
        phase = try? c.decodeIfPresent(String.self, forKey: .phase)
        settledAs = try? c.decodeIfPresent(String.self, forKey: .settledAs)
        targetRef = try c.decodeIfPresent(String.self, forKey: .targetRef) ?? ""
    }
}

public struct SessionDetailAgent: Codable, Equatable, Sendable {
    public let id: String
    public let defaultMergeTarget: String?
    public init(id: String, defaultMergeTarget: String? = nil) {
        self.id = id
        self.defaultMergeTarget = defaultMergeTarget
    }
}

/// The newest repair conversation attached to a merge recovery. It is projected onto the parent
/// detail so the review sheet can keep showing live progress after the app navigates away.
public struct MergeRepairSession: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let title: String?
    public let status: RunStatus?
    public let runStatus: RunStatus?
    public let sessionState: SessionState?
    public let runState: SessionRunState?
    public let lifecycleState: SessionLifecycleState?
    public let error: String?
    public let completedAt: String?
    /// When its turn last ended (or it finished), when it finished, and the start of what it last
    /// said — what a repair waiting for the owner asked, up to 200 characters. Nil from a server
    /// that predates the server's own check after a repair round.
    public let lastTurnAt: String?
    public let finishedAt: String?
    public let lastAssistantText: String?

    /// A `runStatus` word this build does not know defers to the legacy `status`.
    public var effectiveRunStatus: RunStatus? {
        if let runStatus, runStatus != .unknown { return runStatus }
        return status ?? runStatus
    }
    public var effectiveRunState: SessionRunState? {
        SessionRunState.resolveOptional(runState, legacy: sessionState, status: effectiveRunStatus)
    }
}

/// GET /sessions/:id — a single session's detail. Only the worktree-status-bar fields are typed
/// (Codable ignores the rest of the payload); they mirror the same-named fields on web's
/// `SessionDetail` and drive `WorktreeBarLogic`. The runner reports the live state each heartbeat
/// (mid-turn diff / `worktreeDirty`) and the settled state at completion; merge/commit outcomes
/// land on `mergeStatus` / `commitStatus` a heartbeat after the user acts. Optional throughout:
/// older runners omit fields, and they're all null before the first worktree report.
public struct SessionDetail: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    /// This deliberately slim detail DTO historically ignored the raw status. Both spellings are
    /// optional so older/slim payloads still decode; consumers should read `effectiveRunStatus`.
    public let status: RunStatus?
    public let runStatus: RunStatus?
    @LenientSessionField public private(set) var phase: SessionPhase?
    @LenientSessionField public private(set) var released: Bool?
    @LenientSessionField public private(set) var workFinished: Bool?
    @LenientSessionField public private(set) var lastTurnOutcome: SessionTurnOutcome?
    @LenientSessionField public private(set) var waitingOn: SessionWaitingOn?
    @LenientSessionField public private(set) var holdReason: SessionHoldReason?
    /// Server-normalized, user-facing lifecycle; absent when talking to an older control plane.
    public let sessionState: SessionState?
    /// Product-facing execution state and lifecycle location, both optional for older servers.
    public let runState: SessionRunState?
    public let lifecycleState: SessionLifecycleState?
    public let endReason: String?
    /// Authoritative action availability from newer servers. nil retains legacy local inference.
    public let capabilities: SessionCapabilities?
    /// The engine this session runs on. What the auto-retry card names as the provider whose quota
    /// ran out — deliberately NOT the composer's pending pick, which a person sets to the *next*
    /// turn's provider (exactly what one does when a quota is spent) and which renamed an outage
    /// that had already happened. Web parity: `outageProvider` in WorkspaceView.tsx.
    public let provider: String?
    /// Project membership and its integration line drive the existing worktree bar labels.
    public let projectId: String?
    public let projectTitle: String?
    public let projectMembership: SessionProjectMembership?
    public let projectIntegrationRef: String?
    /// The isolated branch this session's work lives on (`orbit/<slug>-<hash>`), or nil pre-isolation.
    public let branch: String?
    /// What the runner did: "worktree" (isolated) | "shared-nogit" (no git → the shared workDir).
    public let isolationStatus: String?
    /// Per-file diff summary of the worktree vs its base; empty when nothing changed.
    public let changedFiles: [SessionChangedFile]?
    /// The branch's commits from its base to its tip, newest first. Nil from a runner too old to
    /// report them: the bar then counts files, as it did before.
    public let branchCommits: [BranchCommit]?
    /// The commit the branch forked from, which the sheet's commit list says it is based on.
    public let baseSha: String?
    /// True while the worktree has uncommitted changes (drives Commit vs Merge). Nil = not reported.
    public let worktreeDirty: Bool?
    /// "Merge to main" outcome: pending | merged | conflict | error | pull_request. Nil until the user
    /// merges. `pull_request`: GitHub refused the push to the target because of its rules, so the runner
    /// opened a pull request and the merge waits on it (docs/design/protected-branch-landing.md §4.6).
    public let mergeStatus: String?
    public let mergeError: String?
    /// The pull request this session's Merge waits on or landed through; nil for a direct push.
    public let mergePullRequest: LandingPullRequestView?
    public let mergeRecovery: MergeRecovery?
    public let mergeRepairSession: MergeRepairSession?
    public let mergeRecoverySupported: Bool?
    /// The recovery step the pending merge operation runs ("preview" | "apply" | "sync-local"); a
    /// pending preview is a check under way.
    public let mergeRecoveryAction: String?
    /// Set while a repair round's check waits for this session's own turn to end. Nil from older servers.
    public let mergeRepairTurnEndedAt: String?
    public let workspace: SessionDetailAgent?
    /// The server-resolved merge target: an explicit choice, project integration line, or default.
    public let mergeTarget: String?
    /// Candidate target branches for the "Merge to…" dropdown (empty/nil for older runners).
    public let mergeTargets: [String]?
    /// True when the branch tip already landed in the default target — the bar shows a "✓ In main"
    /// chip instead of a redundant Merge button.
    public let branchMerged: Bool?
    /// The worktree's ACTUAL current HEAD branch, as last reported by the runner. Normally equals
    /// `branch`; it differs when the agent ran `git checkout -b` inside the worktree, moving the work
    /// onto a branch Orbit isn't tracking. When it differs, the bar flags the divergence ("On <branch>
    /// — not tracked") instead of a stale "✓ In main" and offers Adopt (re-points `branch` here).
    public let worktreeBranch: String?
    /// Commit outcome: pending | committed | nochange | error. Nil until the user commits.
    public let commitStatus: String?
    public let commitError: String?
    /// What the runner said alongside a terminal commit status — which background jobs were live in
    /// the checkout while it committed, and what it did about them. Nil (or absent entirely, on an
    /// older control plane) means it said nothing, which is not a line to draw.
    public let commitResultMessage: String?
    public let agent: SessionDetailAgent?
    /// The public read-only share token, or nil when the session isn't shared. The owner GET
    /// returns it (Prisma `include`, no `select`), so the Share sheet reads it to seed its
    /// create-vs-revoke state. The shared page lives at `<baseURL>/s/<shareToken>`.
    public let shareToken: String?
    /// When the retry armed by a spent quota / transient provider error fires (ISO-8601), or nil
    /// when nothing is armed. Drives the auto-retry card's countdown — see `AutoRetryLogic`.
    public let retryAt: String?
    /// Attempts already spent on the current outage — what separates "never armed" from "gave up".
    public let retryAttempts: Int?
    /// Whether this session can go on with another engine now; absent from a server that can't.
    public let canSwitchEngine: Bool?
    /// The routing decision this task run was planned with (docs/model-routing-design.md §7.5) —
    /// what marks the composer's model chip ✦. Nil on any other session.
    public let route: TaskRunRoute?
    /// What drives this session (contract §2.9 LS6): `LANDING` is platform work with no engine,
    /// drawn by the landing page instead of a transcript. Absent from an older server.
    public let sessionKind: String?
    /// A LANDING session's subject view (§2.9 LS1/LS6), present on a landing and on the
    /// pre-generated id before its row exists. The same key carries the list row's summary; the
    /// tolerant decode reads both, and nil is every other session.
    public let landing: SessionLandingView?
    /// The landing a code session's work fed (§2.9 LS1's derived field), or nil for a conversation
    /// that produced no landing work.
    public let sourceLanding: SessionSourceLanding?
    /// What the session's engine was given from Orbit and took, in the engine's own words (contract
    /// §2.7) — what the Agent Tools sheet draws. Nil until its runner sends one, from an older server,
    /// and for a value this build cannot read, which never costs the rest of the detail.
    public let agentTools: AgentToolsReport?
    /// Who sees it, asked for it and is in charge of it, in a team only.
    public private(set) var standing: WorkStanding? = nil

    /// Whether this detail is a landing session, which is what chooses its renderer.
    public var isLanding: Bool { sessionKind == "LANDING" }

    /// A `runStatus` word this build does not know defers to the legacy `status`.
    public var effectiveRunStatus: RunStatus? {
        if let runStatus, runStatus != .unknown { return runStatus }
        return status ?? runStatus
    }
    public var effectiveRunState: SessionRunState? {
        SessionRunState.resolveOptional(runState, legacy: sessionState, status: effectiveRunStatus)
    }
    public var effectiveLifecycleState: SessionLifecycleState? {
        guard let lifecycleState, lifecycleState != .unknown else { return nil }
        return lifecycleState
    }

    private enum LegacyCodingKeys: String, CodingKey { case filingState }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        let legacy = try decoder.container(keyedBy: LegacyCodingKeys.self)
        id = try values.decode(String.self, forKey: .id)
        status = try values.decodeIfPresent(RunStatus.self, forKey: .status)
        runStatus = try values.decodeIfPresent(RunStatus.self, forKey: .runStatus)
        phase = try? values.decodeIfPresent(SessionPhase.self, forKey: .phase)
        released = try? values.decodeIfPresent(Bool.self, forKey: .released)
        workFinished = try? values.decodeIfPresent(Bool.self, forKey: .workFinished)
        lastTurnOutcome = try? values.decodeIfPresent(SessionTurnOutcome.self, forKey: .lastTurnOutcome)
        waitingOn = try? values.decodeIfPresent(SessionWaitingOn.self, forKey: .waitingOn)
        holdReason = try? values.decodeIfPresent(SessionHoldReason.self, forKey: .holdReason)
        sessionState = try values.decodeIfPresent(SessionState.self, forKey: .sessionState)
        runState = try values.decodeIfPresent(SessionRunState.self, forKey: .runState)
        lifecycleState = try values.decodeIfPresent(SessionLifecycleState.self, forKey: .lifecycleState)
            ?? legacy.decodeIfPresent(SessionLifecycleState.self, forKey: .filingState)
        endReason = try? values.decodeIfPresent(String.self, forKey: .endReason)
        capabilities = try values.decodeIfPresent(SessionCapabilities.self, forKey: .capabilities)
        provider = try values.decodeIfPresent(String.self, forKey: .provider)
        projectId = try values.decodeIfPresent(String.self, forKey: .projectId)
        projectTitle = try values.decodeIfPresent(String.self, forKey: .projectTitle)
        projectMembership = try values.decodeIfPresent(SessionProjectMembership.self, forKey: .projectMembership)
        projectIntegrationRef = try values.decodeIfPresent(String.self, forKey: .projectIntegrationRef)
        branch = try values.decodeIfPresent(String.self, forKey: .branch)
        isolationStatus = try values.decodeIfPresent(String.self, forKey: .isolationStatus)
        changedFiles = try values.decodeIfPresent([SessionChangedFile].self, forKey: .changedFiles)
        branchCommits = try values.decodeIfPresent([BranchCommit].self, forKey: .branchCommits)
        baseSha = try values.decodeIfPresent(String.self, forKey: .baseSha)
        worktreeDirty = try values.decodeIfPresent(Bool.self, forKey: .worktreeDirty)
        mergeStatus = try values.decodeIfPresent(String.self, forKey: .mergeStatus)
        mergeError = try values.decodeIfPresent(String.self, forKey: .mergeError)
        mergePullRequest = try? values.decodeIfPresent(LandingPullRequestView.self, forKey: .mergePullRequest)
        mergeRecovery = try values.decodeIfPresent(MergeRecovery.self, forKey: .mergeRecovery)
        mergeRepairSession = try values.decodeIfPresent(MergeRepairSession.self, forKey: .mergeRepairSession)
        mergeRecoverySupported = try values.decodeIfPresent(Bool.self, forKey: .mergeRecoverySupported)
        mergeRecoveryAction = try values.decodeIfPresent(String.self, forKey: .mergeRecoveryAction)
        mergeRepairTurnEndedAt = try values.decodeIfPresent(String.self, forKey: .mergeRepairTurnEndedAt)
        workspace = try values.decodeIfPresent(SessionDetailAgent.self, forKey: .workspace)
        mergeTarget = try values.decodeIfPresent(String.self, forKey: .mergeTarget)
        mergeTargets = try values.decodeIfPresent([String].self, forKey: .mergeTargets)
        branchMerged = try values.decodeIfPresent(Bool.self, forKey: .branchMerged)
        worktreeBranch = try values.decodeIfPresent(String.self, forKey: .worktreeBranch)
        commitStatus = try values.decodeIfPresent(String.self, forKey: .commitStatus)
        commitError = try values.decodeIfPresent(String.self, forKey: .commitError)
        commitResultMessage = try values.decodeIfPresent(String.self, forKey: .commitResultMessage)
        agent = try values.decodeIfPresent(SessionDetailAgent.self, forKey: .agent)
        shareToken = try values.decodeIfPresent(String.self, forKey: .shareToken)
        retryAt = try values.decodeIfPresent(String.self, forKey: .retryAt)
        retryAttempts = try values.decodeIfPresent(Int.self, forKey: .retryAttempts)
        canSwitchEngine = try values.decodeIfPresent(Bool.self, forKey: .canSwitchEngine)
        route = try values.decodeIfPresent(TaskRunRoute.self, forKey: .route)
        sessionKind = try? values.decodeIfPresent(String.self, forKey: .sessionKind)
        landing = try? values.decodeIfPresent(SessionLandingView.self, forKey: .landing)
        sourceLanding = try? values.decodeIfPresent(SessionSourceLanding.self,
                                                    forKey: .sourceLanding)
        agentTools = try? values.decodeIfPresent(AgentToolsReport.self, forKey: .agentTools)
        standing = WorkStanding.beside(decoder)
            ?? (try? values.decodeIfPresent(WorkStanding.self, forKey: .standing))
    }

    public init(id: String, status: RunStatus? = nil, runStatus: RunStatus? = nil,
                sessionState: SessionState? = nil,
                runState: SessionRunState? = nil, lifecycleState: SessionLifecycleState? = nil,
                endReason: String? = nil, capabilities: SessionCapabilities? = nil,
                provider: String? = nil,
                projectId: String? = nil, projectTitle: String? = nil,
                projectMembership: SessionProjectMembership? = nil,
                projectIntegrationRef: String? = nil,
                branch: String? = nil, isolationStatus: String? = nil,
                changedFiles: [SessionChangedFile]? = nil, branchCommits: [BranchCommit]? = nil,
                baseSha: String? = nil, worktreeDirty: Bool? = nil,
                mergeStatus: String? = nil, mergeError: String? = nil, mergeTarget: String? = nil,
                mergePullRequest: LandingPullRequestView? = nil,
                mergeRecovery: MergeRecovery? = nil, mergeRecoverySupported: Bool? = nil,
                mergeRepairSession: MergeRepairSession? = nil,
                mergeRecoveryAction: String? = nil, mergeRepairTurnEndedAt: String? = nil,
                workspace: SessionDetailAgent? = nil,
                mergeTargets: [String]? = nil, branchMerged: Bool? = nil, worktreeBranch: String? = nil,
                commitStatus: String? = nil, commitError: String? = nil,
                commitResultMessage: String? = nil,
                agent: SessionDetailAgent? = nil, shareToken: String? = nil,
                retryAt: String? = nil, retryAttempts: Int? = nil, route: TaskRunRoute? = nil,
                sessionKind: String? = nil, landing: SessionLandingView? = nil,
                sourceLanding: SessionSourceLanding? = nil, agentTools: AgentToolsReport? = nil,
                canSwitchEngine: Bool? = nil) {
        self.id = id
        self.status = status
        self.runStatus = runStatus
        self.sessionState = sessionState
        self.runState = runState
        self.lifecycleState = lifecycleState
        self.endReason = endReason
        self.capabilities = capabilities
        self.provider = provider
        self.projectId = projectId
        self.projectTitle = projectTitle
        self.projectMembership = projectMembership
        self.projectIntegrationRef = projectIntegrationRef
        self.branch = branch
        self.isolationStatus = isolationStatus
        self.changedFiles = changedFiles
        self.branchCommits = branchCommits
        self.baseSha = baseSha
        self.worktreeDirty = worktreeDirty
        self.mergeStatus = mergeStatus
        self.mergeError = mergeError
        self.mergePullRequest = mergePullRequest
        self.mergeRecovery = mergeRecovery
        self.mergeRepairSession = mergeRepairSession
        self.mergeRecoverySupported = mergeRecoverySupported
        self.mergeRecoveryAction = mergeRecoveryAction
        self.mergeRepairTurnEndedAt = mergeRepairTurnEndedAt
        self.workspace = workspace
        self.mergeTarget = mergeTarget
        self.mergeTargets = mergeTargets
        self.branchMerged = branchMerged
        self.worktreeBranch = worktreeBranch
        self.commitStatus = commitStatus
        self.commitError = commitError
        self.commitResultMessage = commitResultMessage
        self.agent = agent
        self.shareToken = shareToken
        self.retryAt = retryAt
        self.retryAttempts = retryAttempts
        self.canSwitchEngine = canSwitchEngine
        self.route = route
        self.sessionKind = sessionKind
        self.landing = landing
        self.sourceLanding = sourceLanding
        self.agentTools = agentTools
    }
}

public struct AttachmentRef: Codable, Sendable {
    public let id: String
}

/// POST /sessions/:id/resume — revive a terminal-but-resumable session with a new turn.
public struct ResumeRequest: Codable, Sendable {
    public let clientTurnId: String
    public let content: String
    public let kind: String?
    public let model: String?
    public let permissionMode: String?
    public let effort: String?
    /// Resume into the runtime's fast lane. The reviving process is built from this, so a dormant
    /// session changes lanes here or not at all — same as effort, and carried on every resume the
    /// way web carries it.
    public let fastMode: Bool?
    /// Ids of pre-uploaded image attachments (already scoped to this session) to link to the
    /// reviving turn. nil omits the field (text-only resume). Without this a resume of a dormant
    /// session drops staged images — the durable `user` event then reconciles the optimistic
    /// bubble away, so the image vanishes and the runner never receives it.
    public let attachmentIds: [String]?
    /// Revive on another provider identity running on the SAME runtime CLI (a second account with
    /// the same vendor, say). Cross-runtime is rejected server-side. Sent only when the user picked
    /// one while the session was ended; nil keeps whatever it ended on.
    public let provider: String?
    /// With `provider` naming the built-in Codex or Claude engine: which of the runner's accounts of
    /// it the revived session runs on — `automatic`, `default` or a slot id (`ConfigUpdateRequest`).
    public let account: String?
    /// The one thing that authorises stopping a run that is doing work: the reader's answer to
    /// `TASK_RUN_PROVIDER_SWITCH_CONFIRMATION_REQUIRED`, echoed back as the public id the server
    /// put in `confirm.value`. It names the RUN rather than being a bare flag, so a claim that
    /// changed hands between question and answer is asked about again instead of being stopped on
    /// a confirmation about a different run. Never sent unasked — see contract §3.2.
    public let stopSessionId: String?
    /// A wiki chat's page and selection: a chat's next message may revive it, and carries them here as on
    /// a live one (wiki contract `chat.turns`). Nil leaves the field out.
    public let wikiContext: WikiChatContext?
    /// A Drive chat's folder and selection, which revive it too. Nil leaves the field out.
    public let driveContext: DriveChatContext?
    /// A Scheduled page chat's view, which revives it too. Nil leaves the field out.
    public let context: SchedulePageChatContext?
    /// Prompt optimizer (D2): a revive whose words are the optimizer's prompt, sent as inserted. Nil omits it.
    public let skipTranslation: Bool?
    /// Prompt optimizer (D2): a revive whose words are the reading copy Use inserted; this is its
    /// agent-language prompt. Nil omits it.
    public let optimizedTranslation: String?
    /// With `switchEngine`, the other engine the session goes on with (docs/limit-engine-switch-design.md):
    /// the one revive that crosses engines, and only ever on the person's confirmation.
    public let engine: String?
    public let switchEngine: Bool?
    public init(clientTurnId: String, content: String, kind: String? = nil,
                model: String? = nil, permissionMode: String? = nil, effort: String? = nil,
                fastMode: Bool? = nil,
                attachmentIds: [String]? = nil, provider: String? = nil, account: String? = nil,
                stopSessionId: String? = nil, context: SchedulePageChatContext? = nil,
                wikiContext: WikiChatContext? = nil, driveContext: DriveChatContext? = nil,
                skipTranslation: Bool? = nil, optimizedTranslation: String? = nil,
                engine: String? = nil, switchEngine: Bool? = nil) {
        self.engine = engine
        self.switchEngine = switchEngine
        self.driveContext = driveContext
        self.context = context
        self.skipTranslation = skipTranslation
        self.optimizedTranslation = optimizedTranslation
        self.clientTurnId = clientTurnId
        self.content = content
        self.kind = kind
        self.model = model
        self.permissionMode = permissionMode
        self.effort = effort
        self.fastMode = fastMode
        self.attachmentIds = attachmentIds
        self.provider = provider
        self.account = account
        self.stopSessionId = stopSessionId
        self.wikiContext = wikiContext
    }
}

/// PATCH /sessions/:id/config — change model / permission-mode / effort / fast mode / provider
/// mid-session.
///
/// Mid-TURN too, for the first two: on the claude runtime the server hands model and permission
/// mode to the resident engine over its control channel, so they take hold inside the turn that
/// is already running. Effort, fast mode and provider are decided when the process is built — the
/// CLI reads fast mode out of the settings file its process started with — so they wait for the
/// re-spawn the server defers to the end of that turn (`ConsoleModel.applyConfig`).
public struct ConfigUpdateRequest: Codable, Sendable {
    public let model: String?
    public let permissionMode: String?
    public let effort: String?
    /// Turn the runtime's fast lane on or off. Sent as a real value rather than only when true,
    /// because leaving a lane is as ordinary as joining one. The server refuses the lane for a
    /// model that has none (`fastModeAvailable`, the same call the composer gates the row with).
    public let fastMode: Bool?
    /// Re-point a live session at another provider identity on the SAME runtime CLI. The runner
    /// re-spawns with the new environment and --resume, so the conversation carries over.
    /// Cross-runtime is rejected server-side.
    public let provider: String?
    /// With `provider` moving the session onto the built-in Codex or Claude engine: which of the
    /// runner's accounts of it — `automatic` (Orbit's pick), `default` or a slot id (pinned). Nil is
    /// Automatic's pick unless the session is pinned there. The Provider submenu lists each engine's
    /// accounts under it, so a switch can land on one directly (web parity).
    public let account: String?
    public init(model: String? = nil, permissionMode: String? = nil, effort: String? = nil,
                fastMode: Bool? = nil, provider: String? = nil, account: String? = nil) {
        self.model = model
        self.permissionMode = permissionMode
        self.effort = effort
        self.fastMode = fastMode
        self.provider = provider
        self.account = account
    }
}

/// `PATCH /sessions/:id/account`: another of the session's runner's accounts (`default` or a slot id),
/// or `automatic` (`CodexAccounts.automaticID`).
public struct SessionAccountRequest: Codable, Sendable {
    public let account: String
    public init(account: String) { self.account = account }
}

/// POST /sessions/:id/merge — merge the session branch into `targetBranch` (default when nil).
public struct MergeRequest: Codable, Sendable {
    public let targetBranch: String?
    public let recoveryAction: String?
    public let previewId: String?
    public init(targetBranch: String? = nil, recoveryAction: String? = nil, previewId: String? = nil) {
        self.targetBranch = targetBranch
        self.recoveryAction = recoveryAction
        self.previewId = previewId
    }
}

// MARK: - Session search (⌘K)

/// Which field a search hit matched on. Mirrors the server's `SessionSearchMatchField`; decoded
/// leniently (see `SessionSearchHit`) so a field added server-side can't break an older client.
public enum SessionSearchMatchField: String, Codable, Sendable {
    case id, title, prompt, reply, message, branch, agent, task
    /// Not a match: tags the rows returned for an empty query, where the palette lists recents.
    case recent
}

/// One row of `GET /sessions/search`. Deliberately thinner than the list-shaped `Session` — the
/// palette shows a glyph, a title, an agent name and a snippet, and nothing else.
public struct SessionSearchHit: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let title: String
    public let status: RunStatus
    /// Explicit low-level runner state from newer servers; `status` remains the legacy fallback.
    public let runStatus: RunStatus?
    /// Server-normalized state, optional for older search endpoints.
    public let sessionState: SessionState?
    /// New orthogonal execution and lifecycle dimensions. Optional for old search endpoints.
    public let runState: SessionRunState?
    public let lifecycleState: SessionLifecycleState?
    public let agent: SessionAgentRef?
    public let runnerId: String?
    public let taskId: String?
    public let taskTitle: String?
    public let lastTurnAt: String?
    public let listedAt: String?
    public let createdAt: String?
    /// Lifecycle timestamps used when `lifecycleState` is absent. Completed / Trash badges explain why a
    /// hit isn't in Open instead of leaving it looking like a ghost.
    public let completedAt: String?
    public let deletedAt: String?
    /// Carried so `SessionStatusGlyph` reports the same wording here as in the session list.
    public let endReason: String?
    /// The session facts (`SessionDisplay`); absent while the search route does not send them.
    @LenientSessionField public private(set) var phase: SessionPhase?
    @LenientSessionField public private(set) var released: Bool?
    @LenientSessionField public private(set) var workFinished: Bool?
    @LenientSessionField public private(set) var lastTurnOutcome: SessionTurnOutcome?
    @LenientSessionField public private(set) var waitingOn: SessionWaitingOn?
    @LenientSessionField public private(set) var holdReason: SessionHoldReason?
    /// The Background mark's inputs, beside the facts; absent while the search route does not send them.
    public let activity: String?
    public let runningBgCount: Int?
    public let matchField: SessionSearchMatchField
    /// A whitespace-collapsed window around the match; nil for a `recent` row. The match is
    /// located client-side (see the web `splitHighlight`) — collapsing invalidates any offset.
    public let snippet: String?

    /// A `runStatus` word this build does not know defers to the legacy `status`.
    public var effectiveRunStatus: RunStatus {
        if let runStatus, runStatus != .unknown { return runStatus }
        return status
    }
    public var effectiveRunState: SessionRunState {
        SessionRunState.resolve(runState, legacy: sessionState,
                                status: effectiveRunStatus, endReason: endReason)
    }
    public var effectiveLifecycleState: SessionLifecycleState {
        if let lifecycleState, lifecycleState != .unknown { return lifecycleState }
        if deletedAt != nil { return .trash }
        if completedAt != nil { return .completed }
        return .open
    }

    /// The activity timestamp shown at the trailing edge of a search row: matches the server's
    /// recency order (`listedAt`, falling back to `lastTurnAt` and `createdAt` for older servers).
    public var activityTimestamp: String? {
        listedAt ?? lastTurnAt ?? createdAt
    }

    private enum LegacyCodingKeys: String, CodingKey { case filingState, archivedAt }

    /// Unknown `matchField` values decode to `.message` rather than failing the whole response: a
    /// newer server adding a field must not blank the palette on an older client.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = try c.decode(String.self, forKey: .title)
        status = try c.decode(RunStatus.self, forKey: .status)
        runStatus = try c.decodeIfPresent(RunStatus.self, forKey: .runStatus)
        sessionState = try c.decodeIfPresent(SessionState.self, forKey: .sessionState)
        runState = try c.decodeIfPresent(SessionRunState.self, forKey: .runState)
        let legacy = try decoder.container(keyedBy: LegacyCodingKeys.self)
        lifecycleState = try c.decodeIfPresent(SessionLifecycleState.self, forKey: .lifecycleState)
            ?? legacy.decodeIfPresent(SessionLifecycleState.self, forKey: .filingState)
        agent = try c.decodeIfPresent(SessionAgentRef.self, forKey: .agent)
        runnerId = try c.decodeIfPresent(String.self, forKey: .runnerId)
        taskId = try c.decodeIfPresent(String.self, forKey: .taskId)
        taskTitle = try c.decodeIfPresent(String.self, forKey: .taskTitle)
        lastTurnAt = try c.decodeIfPresent(String.self, forKey: .lastTurnAt)
        listedAt = try c.decodeIfPresent(String.self, forKey: .listedAt)
        createdAt = try c.decodeIfPresent(String.self, forKey: .createdAt)
        completedAt = try c.decodeIfPresent(String.self, forKey: .completedAt)
            ?? legacy.decodeIfPresent(String.self, forKey: .archivedAt)
        deletedAt = try c.decodeIfPresent(String.self, forKey: .deletedAt)
        endReason = try c.decodeIfPresent(String.self, forKey: .endReason)
        phase = try? c.decodeIfPresent(SessionPhase.self, forKey: .phase)
        released = try? c.decodeIfPresent(Bool.self, forKey: .released)
        workFinished = try? c.decodeIfPresent(Bool.self, forKey: .workFinished)
        lastTurnOutcome = try? c.decodeIfPresent(SessionTurnOutcome.self, forKey: .lastTurnOutcome)
        waitingOn = try? c.decodeIfPresent(SessionWaitingOn.self, forKey: .waitingOn)
        holdReason = try? c.decodeIfPresent(SessionHoldReason.self, forKey: .holdReason)
        activity = try? c.decodeIfPresent(String.self, forKey: .activity)
        runningBgCount = try? c.decodeIfPresent(Int.self, forKey: .runningBgCount)
        snippet = try c.decodeIfPresent(String.self, forKey: .snippet)
        let raw = try c.decodeIfPresent(String.self, forKey: .matchField) ?? ""
        matchField = SessionSearchMatchField(rawValue: raw) ?? .message
    }
}

/// `GET /sessions/search`. `contentSearched` is false when the query was too short to search the
/// long text bodies (see the server's CONTENT_MIN_CHARS), so the UI can say only names were
/// matched instead of quietly returning less.
public struct SessionSearchResponse: Codable, Equatable, Sendable {
    public let q: String
    public let contentSearched: Bool
    public let hits: [SessionSearchHit]
    /// Every session the query matched, even when `hits` was capped. Optional so a server that
    /// predates it still decodes; `effectiveTotal` is what the UI should read.
    public let total: Int?

    /// The match count to display. An older server sends no total, and a page with nothing behind
    /// it is its own total either way.
    public var effectiveTotal: Int { total ?? hits.count }
}

/// One matching event from `GET /sessions/:id/events/search` — a place in the open transcript,
/// which the client reaches by loading back to `seq` (web parity: `EventSearchHit`).
public struct EventSearchHit: Codable, Equatable, Sendable, Identifiable {
    public let seq: Int
    /// The `run_event` type (`user`, `assistant`, `thinking`, `tool_use`, `tool_result`, …).
    public let type: String
    /// The tool's name for a `tool_use`/`tool_result` hit, nil otherwise.
    public let toolName: String?
    public let ts: String
    /// Whitespace-collapsed window around the match.
    public let snippet: String

    public var id: Int { seq }

    public init(seq: Int, type: String, toolName: String? = nil, ts: String = "", snippet: String) {
        self.seq = seq
        self.type = type
        self.toolName = toolName
        self.ts = ts
        self.snippet = snippet
    }

    enum CodingKeys: String, CodingKey { case seq, type, toolName, ts, snippet }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        seq = try c.decode(Int.self, forKey: .seq)
        type = (try? c.decodeIfPresent(String.self, forKey: .type)) ?? ""
        toolName = try? c.decodeIfPresent(String.self, forKey: .toolName)
        ts = (try? c.decodeIfPresent(String.self, forKey: .ts)) ?? ""
        snippet = (try? c.decodeIfPresent(String.self, forKey: .snippet)) ?? ""
    }
}

/// `GET /sessions/:id/events/search` — find within one session, over its whole history rather than
/// the tail the client happens to have loaded (web parity: `EventSearchResponse`).
public struct EventSearchResponse: Codable, Equatable, Sendable {
    public let q: String
    public let total: Int
    /// Set when counting stopped at the server's ceiling rather than reaching the end; display
    /// `total` with a trailing "+" when true.
    public let totalCapped: Bool?
    /// Newest first: the matches nearest what the user is reading come first.
    public let hits: [EventSearchHit]

    public init(q: String, total: Int, totalCapped: Bool? = nil, hits: [EventSearchHit]) {
        self.q = q
        self.total = total
        self.totalCapped = totalCapped
        self.hits = hits
    }
}

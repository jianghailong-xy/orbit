import Foundation

// Runner write DTOs + the skill/command payload, mirroring runners.controller / runners.service.
// Skills are NOT a standalone endpoint: runners report what they found on disk via heartbeat and
// it rides the GET /runners payload as `skills` / `commands` (both `SlashCommandInfo[]`). The
// `Runner` response struct (DTOs.swift) is extended with those plus `displayName`.

/// A slash command or skill a runner discovered. `agentId` empty/nil ⇒ host-level (shared by
/// all agents); else project-scoped to that agent's workDir. `provider` identifies a runtime-owned
/// registry entry; nil is a legacy Claude entry. Local Orbit commands have `type == "local"` and
/// remain available under every provider.
public struct SlashCommandInfo: Codable, Equatable, Sendable, Identifiable {
    public let name: String
    public let description: String?
    public let type: String?        // "command" | "skill"
    public let agentId: String?
    public let provider: String?
    /// True for a name the Claude CLI registers itself (built-in skill like `/loop`, a plugin
    /// skill, a namespaced command), learned from its init handshake rather than found on
    /// disk. Listed after the user's own assets. Nil on runners too old to report it.
    public let builtin: Bool?
    /// Stable identity for SwiftUI lists (the same name can exist host-level and per-agent).
    public var id: String { "\(provider ?? "legacy"):\(agentId ?? "host"):\(type ?? ""):\(name)" }

    public init(name: String, description: String? = nil, type: String? = nil,
                agentId: String? = nil, builtin: Bool? = nil, provider: String? = nil) {
        self.name = name
        self.description = description
        self.type = type
        self.agentId = agentId
        self.builtin = builtin
        self.provider = provider
    }
}

/// One model option reported by a runner runtime. Codex and OpenCode discover these locally.
public struct RunnerModelInfo: Codable, Equatable, Sendable, Identifiable {
    public let value: String
    public let label: String
    public let priority: Int?
    public let contextWindow: Int?
    public let reasoningLevels: [String]?
    public let defaultReasoningLevel: String?
    public let serviceTiers: [String]?
    /// The permission modes this model accepts, as the runner's own CLI answered for it — Claude
    /// gates Auto per model, and which models have it belongs to the installed CLI rather than to
    /// a set in this app. nil is "this runner could not say" (an older runner, a failed probe) and
    /// falls back to `AgentDefaults.autoCapableModels`; a list that came back is authoritative,
    /// including when it withholds a mode. Does not encode the runner's own root-ness.
    public let permissionModes: [String]?
    /// Whether this model has the runtime's fast lane, from the same probe. nil is "could not say".
    public let fastMode: Bool?
    /// Every setting the model takes beside its name, as the runtime lists them: Cursor CLI's effort,
    /// context size, fast lane and thinking (runner `ModelParameter`, docs/cursor-runtime-contract.md §10).
    /// nil for a runtime that lists none.
    public let parameters: [RunnerModelParameter]?
    public var id: String { value }

    /// Spelled out rather than synthesized so the fields above can be added without every
    /// construction site having to name them.
    public init(value: String, label: String, priority: Int? = nil, contextWindow: Int? = nil,
                reasoningLevels: [String]? = nil, defaultReasoningLevel: String? = nil,
                serviceTiers: [String]? = nil, permissionModes: [String]? = nil,
                fastMode: Bool? = nil, parameters: [RunnerModelParameter]? = nil) {
        self.value = value
        self.label = label
        self.priority = priority
        self.contextWindow = contextWindow
        self.reasoningLevels = reasoningLevels
        self.defaultReasoningLevel = defaultReasoningLevel
        self.serviceTiers = serviceTiers
        self.permissionModes = permissionModes
        self.fastMode = fastMode
        self.parameters = parameters
    }
}

/// One setting a model takes beside its name, with the values it accepts and the one it starts on
/// (runner `ModelParameter`): Cursor CLI's `context` (300K / 1M) and `fast` (Off / Fast), say. Read
/// leniently — a field the runner leaves out or spells another way costs that field, never the
/// catalogue around it.
public struct RunnerModelParameter: Codable, Equatable, Sendable {
    public let id: String
    public let label: String?
    public let category: String?
    /// The value a session starts on when it names none.
    public let defaultValue: String?
    public let values: [RunnerModelParameterValue]

    enum CodingKeys: String, CodingKey {
        case id, label, category, values
        case defaultValue = "default"
    }

    public init(id: String, label: String? = nil, category: String? = nil, defaultValue: String? = nil,
                values: [RunnerModelParameterValue]) {
        self.id = id
        self.label = label
        self.category = category
        self.defaultValue = defaultValue
        self.values = values
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decodeIfPresent(String.self, forKey: .id)) ?? ""
        label = try? c.decodeIfPresent(String.self, forKey: .label)
        category = try? c.decodeIfPresent(String.self, forKey: .category)
        defaultValue = try? c.decodeIfPresent(String.self, forKey: .defaultValue)
        values = ((try? c.decodeIfPresent([LossyDecodable<RunnerModelParameterValue>].self, forKey: .values)) ?? [])
            .compactMap(\.value)
    }
}

/// One value a model's setting takes, and its name: `1m` is "1M".
public struct RunnerModelParameterValue: Codable, Equatable, Sendable {
    public let value: String
    public let label: String?

    public init(value: String, label: String? = nil) {
        self.value = value
        self.label = label
    }
}

/// Models a runner says its local runtimes can use.
public struct RunnerModelCatalog: Codable, Equatable, Sendable {
    public let claude: [RunnerModelInfo]?
    public let codex: [RunnerModelInfo]?
    public let kimi: [RunnerModelInfo]?
    public let opencode: [RunnerModelInfo]?
    /// From `agy models`, whose slugs carry their level (`gemini-3.8-flash-high`): the runner folds
    /// them into one row per base model (`gemini-3.8-flash`) with its levels as `reasoningLevels`,
    /// and a session passes the two back as `--model` and `--effort`.
    public let antigravity: [RunnerModelInfo]?
    /// DeepSeek Harness's ACP `configOptions`: opaque model values (`value` is never reparsed) with
    /// their `reasoning_effort` levels, and no context window (P0 contract §4).
    public let dsh: [RunnerModelInfo]?
    /// Cursor CLI's ACP catalogue (`cursor/list_available_models`, docs/cursor-runtime-contract.md §10):
    /// Auto is `default`, and each other model carries its effort as `reasoningLevels`.
    public let cursor: [RunnerModelInfo]?
    public let grok: [RunnerModelInfo]?
    public let pi: [RunnerModelInfo]?

    public init(claude: [RunnerModelInfo]? = nil, codex: [RunnerModelInfo]? = nil,
                kimi: [RunnerModelInfo]? = nil, opencode: [RunnerModelInfo]? = nil,
                antigravity: [RunnerModelInfo]? = nil, dsh: [RunnerModelInfo]? = nil,
                cursor: [RunnerModelInfo]? = nil, grok: [RunnerModelInfo]? = nil,
                pi: [RunnerModelInfo]? = nil) {
        self.claude = claude
        self.codex = codex
        self.kimi = kimi
        self.opencode = opencode
        self.antigravity = antigravity
        self.dsh = dsh
        self.cursor = cursor
        self.grok = grok
        self.pi = pi
    }

    public func models(for provider: String) -> [ModelOption]? {
        let rows: [RunnerModelInfo]?
        switch provider {
        case "codex": rows = codex
        case "kimi":     rows = kimi
        case "opencode": rows = opencode
        case "antigravity": rows = antigravity
        case "dsh":      rows = dsh
        case "cursor":   rows = cursor
        case "grok":     rows = grok
        case "pi":       rows = pi
        default:         rows = claude
        }
        guard let rows, !rows.isEmpty else { return nil }
        return rows.map { ModelOption(id: $0.value, name: $0.label) }
    }

    public func contextWindow(for id: String) -> Int? {
        // A list rather than one `(rows ?? []) + …` chain: at five runtimes that expression is past
        // what the Swift type-checker resolves in reasonable time, and it fails the build outright.
        let runtimes: [[RunnerModelInfo]?] = [claude, codex, kimi, opencode, antigravity, dsh, cursor, grok, pi]
        let all = runtimes.flatMap { $0 ?? [] }
        return all.first { $0.value == id }?.contextWindow
    }

    /// The exact runtime-catalog row for a provider/model pair. Keeping row lookup separate from
    /// `reasoningLevels` lets callers distinguish an unknown (possibly project-only) OpenCode model
    /// from a known model whose authoritative variant list is empty.
    public func modelInfo(for provider: String, model: String) -> RunnerModelInfo? {
        let rows: [RunnerModelInfo]?
        switch provider {
        case "codex": rows = codex
        case "kimi": rows = kimi
        case "opencode": rows = opencode
        case "antigravity": rows = antigravity
        case "dsh": rows = dsh
        case "cursor": rows = cursor
        case "grok": rows = grok
        case "pi": rows = pi
        default: rows = claude
        }
        if let row = rows?.first(where: { $0.value == model }) { return row }
        // A Cursor CLI variant the catalogue doesn't list as it stands (`claude-opus-5-5[context=1m]`) is its
        // model's row (shared `runnerCatalogRow`); another engine's brackets are its own ids.
        guard provider == CursorRuntime.engine else { return nil }
        let name = CursorRuntime.decodeModel(model).model
        return rows?.first { $0.value == name }
    }

    /// Runtimes whose reasoning levels are declared per model: Codex efforts, OpenCode variants,
    /// Kimi's `supportEfforts` (K2.7 Coding declares none; K3 declares low/high/max), and the
    /// levels agy lists per Gemini model (3.1 Pro has low/high only).
    public func reasoningLevels(for provider: String, model: String) -> [String]? {
        guard provider == "codex" || provider == "opencode" || provider == "kimi"
                || provider == "antigravity" || provider == "pi" else { return nil }
        return modelInfo(for: provider, model: model)?.reasoningLevels
    }

    /// The permission modes this runner's CLI accepts for one model, or nil where it has not said.
    /// Only Claude gates a mode per model, so only Claude rows are consulted; every other runtime
    /// has its modes runtime-wide and a row there says nothing about them.
    public func permissionModes(for provider: String, model: String) -> [String]? {
        guard provider == "claude" else { return nil }
        return modelInfo(for: provider, model: model)?.permissionModes
    }
}

/// PATCH /runners/:id — `displayName` empty string clears the alias (falls back to machine name);
/// nil omits. `maxConcurrent` 1 or more. `minFreeDiskMb` is three-state because omitting it leaves the
/// reserve alone while an explicit JSON null turns the reserve off.
public struct UpdateRunnerRequest: Encodable, Sendable {
    public var displayName: String?
    public var maxConcurrent: Int?
    public var minFreeDiskMb: FieldUpdate<Int>

    public init(displayName: String? = nil, maxConcurrent: Int? = nil,
                minFreeDiskMb: FieldUpdate<Int> = .keep) {
        self.displayName = displayName
        self.maxConcurrent = maxConcurrent
        self.minFreeDiskMb = minFreeDiskMb
    }

    private enum CodingKeys: String, CodingKey { case displayName, maxConcurrent, minFreeDiskMb }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(displayName, forKey: .displayName)
        try c.encodeIfPresent(maxConcurrent, forKey: .maxConcurrent)
        try minFreeDiskMb.encode(into: &c, forKey: .minFreeDiskMb)
    }
}

/// POST /runners/enrollment-tokens
public struct CreateEnrollmentTokenRequest: Encodable, Sendable {
    public var label: String?
    public var ttlHours: Int?
    public init(label: String? = nil, ttlHours: Int? = nil) {
        self.label = label
        self.ttlHours = ttlHours
    }
}

/// POST /runners/:id/rotate-token → the new token, returned exactly once.
public struct RotateTokenResponse: Codable, Equatable, Sendable {
    public let token: String
}

public enum AntigravityGoogleLogin: String, Codable, Equatable, Sendable {
    case available
    case needsUpdate = "needs_update"

    /// Anything but `available` is a runner an update fixes. That takes in the `unsupported_platform` a
    /// server from before the Windows sign-in still answers for a Windows runner, and any answer a later
    /// server adds: neither may fail the decode of the whole runner row.
    public init(from decoder: Decoder) throws {
        self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .needsUpdate
    }
}

/// Server-resolved Antigravity support, CLI readiness, and credential availability.
public struct RunnerAntigravityState: Codable, Equatable, Sendable {
    public let supported: Bool
    public let installed: Bool?
    public let version: String?
    public let envKeyAvailable: Bool
    public let authSource: String?
    public let googleLogin: AntigravityGoogleLogin?

    public init(supported: Bool, installed: Bool? = nil, version: String? = nil,
                envKeyAvailable: Bool = false, authSource: String? = nil,
                googleLogin: AntigravityGoogleLogin? = nil) {
        self.supported = supported
        self.installed = installed
        self.version = version
        self.envKeyAvailable = envKeyAvailable
        self.authSource = authSource
        self.googleLogin = googleLogin
    }
}

/// One coding-engine CLI's health on a runner, reported each heartbeat (shared `RunnerEngineHealth`).
/// `engine` stays a raw string rather than `LoginEngine`: a server that starts reporting a fourth
/// engine must not fail the decode of the whole runner row and blank the list.
public struct RunnerEngineHealth: Codable, Equatable, Sendable, Identifiable {
    public let engine: String
    public let installed: Bool?
    /// Whatever `<engine> --version` printed; absent when not installed or the CLI wouldn't say.
    public let version: String?
    /// The CLI's own answer to "am I signed in": `yes` / `no` / `unknown`. While Default is removed from
    /// Orbit (`removedDefault`), the answer of the accounts that remain instead.
    public let auth: String?
    /// The accounts this engine is signed into on the runner, Default first — reported for an engine
    /// whose CLI keeps a login per directory (Codex, Claude, Antigravity, Kimi). Absent from an older
    /// runner. Default is left out while it is removed from Orbit (`removedDefault`).
    /// `auth` above stays the engine's answer: for Antigravity that may be a GEMINI_API_KEY, while its
    /// Default account is the runner's Google sign-in alone (`RunnerPageFormat.runsOnEnvKey`).
    public let accounts: [RunnerEngineAccount]?
    public let update: RunnerEngineUpdate?
    public let authSource: String?
    /// Antigravity only: its Google accounts' quota, which never rides in the runner's `planUsage` —
    /// Default's buckets, present only while the runner's own Google sign-in answers yes, and every
    /// other signed-in account's under `accounts`, by its id (`CodexAccounts.usage`).
    public let planUsage: PlanUsageSnapshot?
    /// Fixed-version/platform admission failure (`DSH_PLATFORM_UNSUPPORTED: …`), independent of
    /// whether a binary is present. Only DeepSeek Harness reports one today.
    public let installationError: String?
    /// DeepSeek Harness only: what the runner's probe established, kept apart from a key's validity.
    public let dsh: DshRuntimeHealth?
    /// Kimi only: the site its login is on, `mainland-cn` (kimi.com) or `global` (kimi.ai) — see
    /// `KimiSite`. Absent before the first Kimi sign-in on that machine, and from an older runner.
    public let kimiRegion: String?
    /// OpenCode only: its CLI listed no provider key, stored or in its environment. `auth` stays
    /// unknown — OpenCode's free models need none. Absent otherwise, when Orbit keys run on OpenCode,
    /// and from an older runner.
    public let openCodeNoKey: Bool?
    /// Pi only: the runner's own Pi configuration (`~/.pi/agent` and Pi's provider variables there) holds
    /// no credential, so a session on "Pi's own config" cannot run. `auth` stays unknown. Absent otherwise,
    /// and from an older runner (shared `RunnerEngineHealth.piNoKey`).
    public let piNoKey: Bool?
    /// OpenCode only: this account has at least one enabled Orbit API key that runs on OpenCode
    /// (set by the server on runner views when local `auth` is not `yes`).
    public let openCodeOrbitKeys: Bool?
    /// The Default the owner removed from Orbit on this runner (`DELETE /runners/:id/accounts/:engine/
    /// default`), which `POST …/default/restore` brings back (shared `RunnerEngineHealth.removedDefault`).
    /// Present only while the runner reports another account of this engine: Default is then left out
    /// of `accounts`, and what sums up sign-in here — `auth`, `authSource`, `kimiRegion`, the quota —
    /// speaks for the accounts that remain. The machine keeps Default and its sign-in.
    public let removedDefault: RunnerRemovedDefault?
    public var id: String { engine }
    /// Only the CLI's own "yes" counts — the third state exists precisely so an engine that
    /// wouldn't answer is never shown as signed in (web's `rowKindOf`).
    public var signedIn: Bool { auth == "yes" }

    public init(engine: String, installed: Bool? = nil, version: String? = nil, auth: String? = nil,
                accounts: [RunnerEngineAccount]? = nil, update: RunnerEngineUpdate? = nil,
                authSource: String? = nil, planUsage: PlanUsageSnapshot? = nil,
                installationError: String? = nil, dsh: DshRuntimeHealth? = nil, kimiRegion: String? = nil,
                removedDefault: RunnerRemovedDefault? = nil, openCodeNoKey: Bool? = nil,
                openCodeOrbitKeys: Bool? = nil, piNoKey: Bool? = nil) {
        self.engine = engine
        self.openCodeNoKey = openCodeNoKey
        self.piNoKey = piNoKey
        self.openCodeOrbitKeys = openCodeOrbitKeys
        self.installationError = installationError
        self.dsh = dsh
        self.kimiRegion = kimiRegion
        self.removedDefault = removedDefault
        self.installed = installed
        self.version = version
        self.auth = auth
        self.accounts = accounts
        self.update = update
        self.authSource = authSource
        self.planUsage = planUsage
    }
}

/// The Default an engine leaves out while it is removed from Orbit (shared `RunnerRemovedDefault`):
/// what the line that offers it back names it by.
public struct RunnerRemovedDefault: Codable, Equatable, Sendable {
    /// Its directory on that machine, absolute, as the runner reports it: the one the machine's own
    /// environment selects (~/.codex for Codex).
    public let home: String
    /// The name it was given in Orbit. Absent for a Default never renamed, which is "Default".
    public let name: String?
    /// As on its account (`RunnerEngineAccount.fingerprintPrefix`). Absent where the runner read none.
    public let fingerprintPrefix: String?
    /// Whether its login is still on the machine. `no`: the line is left out; absent (an older apiserver): shown.
    public let auth: String?

    public init(home: String, name: String? = nil, fingerprintPrefix: String? = nil, auth: String? = nil) {
        self.home = home
        self.name = name
        self.fingerprintPrefix = fingerprintPrefix
        self.auth = auth
    }
}

/// DeepSeek Harness's half of an engine report (shared `DshRuntimeHealth`). The machine probe has no
/// session key, so it never says whether a key works: `requestValidation` stays `unknown` there.
public struct DshRuntimeHealth: Codable, Equatable, Sendable {
    public let versionCompatible: Bool
    public let credentialPresent: Bool?
    public let modelCatalogReadable: Bool?
    public let requestValidation: String?
    public let sandboxEnforcement: String?
    /// A fixed `DSH_*` code, never upstream text.
    public let diagnostic: String?

    public init(versionCompatible: Bool, credentialPresent: Bool? = nil, modelCatalogReadable: Bool? = nil,
                requestValidation: String? = nil, sandboxEnforcement: String? = nil, diagnostic: String? = nil) {
        self.versionCompatible = versionCompatible
        self.credentialPresent = credentialPresent
        self.modelCatalogReadable = modelCatalogReadable
        self.requestValidation = requestValidation
        self.sandboxEnforcement = sandboxEnforcement
        self.diagnostic = diagnostic
    }
}

/// One of a runner's accounts of an engine (shared `RunnerEngineAccount`): `default`, the directory
/// the runner's own environment selects, or a slot it added. Only what the clients read is modelled.
public struct RunnerEngineAccount: Codable, Equatable, Sendable, Identifiable {
    /// `default`, or the slot's id — what a session is created with (`codexAccount`).
    public let id: String
    /// What the user called it: the name it was renamed to in Orbit, else the one it was added under.
    /// Absent for a Default never renamed.
    public let name: String?
    /// The CLI's own answer for this account: `yes` / `no` / `unknown`.
    public let auth: String?
    /// The account's directory on that machine: a CODEX_HOME, a CLAUDE_CONFIG_DIR, the Gemini
    /// directory an Antigravity Google sign-in lives in, or a KIMI_CODE_HOME.
    public let home: String?
    /// The same directory under Codex's historical field name, Codex accounts only: read
    /// `home ?? codexHome`.
    public let codexHome: String?
    /// `cxa1_` and the first 8 hex digits of the account's fingerprint; absent until the runner has
    /// read one. Two accounts showing the same one are the same account.
    public let fingerprintPrefix: String?
    /// Temporarily skipped until this time, without changing authentication or quota.
    public let pausedUntil: String?
    /// How many sessions are at work on this account: the server's count, which keeps each account to
    /// its share of them (`CodexAccounts.toStartOn`). Absent from an older server.
    public let activeSessions: Int?
    /// When this signed-in account's login lapses (ISO 8601): the CLI's own expiry for it, Claude Code
    /// only. Absent where the CLI recorded none.
    public let loginExpiresAt: String?
    /// Kimi only: the site this account's login is on, `mainland-cn` (kimi.com) or `global` (kimi.ai)
    /// — each account's own (`KimiSite.site(of:)`). Absent before its first sign-in.
    public let kimiRegion: String?
    /// Claude Code on a Mac only, beside an `unknown` auth: the machine's login Keychain refused to be
    /// read, so the check could not see a login kept there. Not a sign-out.
    public let keychainUnreadable: Bool?
    /// Claude Code only: this added slot holds the account a Set as default moved out of ~/.claude.
    /// Unless the owner renamed it, it has no `name` and is called by `email`, else "Former default".
    public let formerDefault: Bool?
    /// With `formerDefault`: the account's email as Claude reported it at the swap.
    public let email: String?

    public init(id: String, name: String? = nil, auth: String? = nil,
                home: String? = nil, codexHome: String? = nil,
                fingerprintPrefix: String? = nil, pausedUntil: String? = nil,
                loginExpiresAt: String? = nil, kimiRegion: String? = nil, activeSessions: Int? = nil,
                formerDefault: Bool? = nil, email: String? = nil, keychainUnreadable: Bool? = nil) {
        self.id = id
        self.name = name
        self.auth = auth
        self.home = home
        self.codexHome = codexHome
        self.fingerprintPrefix = fingerprintPrefix
        self.pausedUntil = pausedUntil
        self.loginExpiresAt = loginExpiresAt
        self.kimiRegion = kimiRegion
        self.activeSessions = activeSessions
        self.formerDefault = formerDefault
        self.email = email
        self.keychainUnreadable = keychainUnreadable
    }
}

/// The updater's last word on one engine. Status is intentionally raw: a new updater state must
/// not make the containing runner (or the complete runner list) fail to decode.
public struct RunnerEngineUpdate: Codable, Equatable, Sendable {
    public let status: String?
    public let at: String?
    public let okAt: String?
    public let latest: String?
    public let behindSince: String?
    public let updatedAt: String?
    public let message: String?
    /// The last update left the CLI unable to start and the runner's own repair did not bring it back.
    public let broken: Bool?

    public init(status: String? = nil, at: String? = nil, okAt: String? = nil,
                latest: String? = nil, behindSince: String? = nil,
                updatedAt: String? = nil, message: String? = nil, broken: Bool? = nil) {
        self.status = status
        self.at = at
        self.okAt = okAt
        self.latest = latest
        self.behindSince = behindSince
        self.updatedAt = updatedAt
        self.message = message
        self.broken = broken
    }
}

/// Browser-facing engine install/update relay. Raw strings preserve forward compatibility.
public struct RunnerInstallState: Codable, Equatable, Sendable {
    public let status: String?
    public let engine: String?
    public let command: String?
    public let message: String?
    public let mode: String?
    /// One runner has one install relay; another engine's active install occupies it too.
    public var inFlight: Bool { status == "pending" || status == "installing" }
}

/// Where a runner's updates of itself stand, as its heartbeats report them (@orbit/shared
/// `RunnerSelfUpdate`): `enabled`, `disabledByEnv`, `dirNotWritable`, `waitingForIdle`, `failed` or
/// `heldByRollout`, why (`reason`, for `failed` and `disabledByEnv`), the folder holding its binary,
/// and the last update it installed. The state stays raw so a newer control plane cannot make the
/// runner list undecodable; `RunnerAttention` reads the ones it knows.
public struct RunnerSelfUpdate: Codable, Equatable, Sendable {
    public let state: String
    public let reason: String?
    public let installDir: String?
    public let lastUpdatedAt: String?
    public let lastUpdatedFrom: String?
    public let lastUpdatedTo: String?
    /// Where a release the runner is behind stands, for the runner page's Update card: `available`,
    /// `draining`, `restarting` or `postponed`, raw like `state`. Nil when none is waiting, and from a
    /// runner too old to say, which keeps the page's wording from before it.
    public var phase: String? = nil
    public var targetVersion: String? = nil
    public var availableSince: String? = nil
    public var drainingSince: String? = nil
    public var postponedUntil: String? = nil
    /// While draining: the turns still in flight, and how many there were when the drain began.
    public var turnsInFlight: Int? = nil
    public var turnsAtDrain: Int? = nil
    /// While restarting for the owner's Update Now: how many turns it interrupted, which continue once
    /// it is back. Nil for an update that waited for idle.
    public var interruptedTurns: Int? = nil
    /// The last update's restart: seconds from the stop to the new image starting, and how many turns
    /// an Update Now interrupted for it. Nil when the runner did not measure them (an older one).
    public var lastUpdateSeconds: Int? = nil
    public var lastUpdateInterruptedTurns: Int? = nil
    /// How long, in seconds, the runner must have been quiet before an automatic update installs.
    /// Nil from a runner that doesn't wait for one, which keeps the page's wording from before.
    public var quietWindowSeconds: Int? = nil
}

/// One of the reader's turns a draining runner waits for (shared `RunnerUpdateTurn`): its session,
/// title, and when the current run was claimed.
/// What of the reader's waits on a runner draining for its self-update (shared `RunnerDrainWaiting`):
/// sessions that have not started, and messages sent to sessions that had.
public struct RunnerDrainWaiting: Codable, Equatable, Sendable {
    public let sessions: Int
    public let messages: Int
    /// The runner drains because its process is stopping, not for a release: "is stopping", and no
    /// Later or Update Now. False from a server that predates the field.
    public let stopping: Bool

    public init(sessions: Int, messages: Int, stopping: Bool = false) {
        self.sessions = sessions
        self.messages = messages
        self.stopping = stopping
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sessions = try c.decode(Int.self, forKey: .sessions)
        messages = try c.decode(Int.self, forKey: .messages)
        stopping = (try? c.decodeIfPresent(Bool.self, forKey: .stopping)) ?? false
    }
}

public struct RunnerUpdateTurn: Codable, Equatable, Sendable {
    public let id: String
    public let title: String?
    public let startedAt: String?
}

/// POST /runners/:id/self-update (Update Runner Now) acknowledges when the check was requested.
public struct RunnerSelfUpdateRequest: Codable, Equatable, Sendable {
    public let requestedAt: String?
}

/// POST /runners/:id/self-update/now (Update Now, shared `RunnerSelfUpdateNowRequest`): the owner's
/// explicit "interrupt these turns".
public struct RunnerSelfUpdateNowRequest: Codable, Equatable, Sendable {
    public let interruptTurns: Bool
    public init(interruptTurns: Bool = true) { self.interruptTurns = interruptTurns }
}

/// Its answer: when it was asked, and how many of the owner's turns were running then.
public struct RunnerSelfUpdateNowResponse: Codable, Equatable, Sendable {
    public let requestedAt: String?
    public let turns: Int?
}

/// POST /runners/:id/self-update/postpone (Later, shared `RunnerSelfUpdatePostponeRequest`): until when,
/// and the reader's zone the server caps it in.
public struct RunnerSelfUpdatePostponeRequest: Codable, Equatable, Sendable {
    public let until: String
    public let timeZone: String?
    public init(until: String, timeZone: String?) {
        self.until = until
        self.timeZone = timeZone
    }
}

/// Its answer: the time the runner was asked to wait until, after the cap.
public struct RunnerSelfUpdatePostponeResponse: Codable, Equatable, Sendable {
    public let until: String
}

/// POST /runners/:id/region-check (Check again, docs/claude-region-check-contract.md §7) answers when
/// the check was asked for (shared `ClaudeRegionCheckRequest`); the runner checks once per value.
public struct ClaudeRegionCheckRequest: Codable, Equatable, Sendable {
    public let requestedAt: String?
}

/// A Claude process on either folder of a Set as default that is not an Orbit session (a terminal
/// `claude`) — shared `ClaudeAccountSwapForeignProcess`.
public struct ClaudeAccountSwapForeignProcess: Codable, Equatable, Sendable {
    public let pid: Int
    public let command: String

    public init(pid: Int, command: String) {
        self.pid = pid
        self.command = command
    }
}

/// Browser-facing view of a runner's Set as default relay for Claude Code (shared
/// `RunnerClaudeAccountSwapState`): which added account is becoming the Default, and where that stands.
public struct RunnerClaudeAccountSwapState: Codable, Equatable, Sendable {
    /// The added account being made the Default, or null when nothing was asked.
    public let account: String?
    public let status: String?
    /// The reason it failed; null otherwise.
    public let message: String?
    /// With `pending`: the sessions with a turn in progress the swap waits on. Empty otherwise, and from
    /// an older server; one entry this build can't read is dropped rather than failing the runner.
    public let waitingOn: [RunnerAccountRemoveSession]
    /// With `pending`: Claude processes on either folder that are not Orbit sessions. Empty otherwise.
    public let foreignProcesses: [ClaudeAccountSwapForeignProcess]

    public init(account: String?, status: String?, message: String?,
                waitingOn: [RunnerAccountRemoveSession] = [],
                foreignProcesses: [ClaudeAccountSwapForeignProcess] = []) {
        self.account = account
        self.status = status
        self.message = message
        self.waitingOn = waitingOn
        self.foreignProcesses = foreignProcesses
    }

    private enum CodingKeys: String, CodingKey {
        case account, status, message, waitingOn, foreignProcesses
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        account = try c.decodeIfPresent(String.self, forKey: .account)
        status = try c.decodeIfPresent(String.self, forKey: .status)
        message = try c.decodeIfPresent(String.self, forKey: .message)
        waitingOn = ((try? c.decodeIfPresent([LossyDecodable<RunnerAccountRemoveSession>].self,
                                             forKey: .waitingOn)) ?? [])
            .compactMap(\.value)
        foreignProcesses = ((try? c.decodeIfPresent([LossyDecodable<ClaudeAccountSwapForeignProcess>].self,
                                                    forKey: .foreignProcesses)) ?? [])
            .compactMap(\.value)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(account, forKey: .account)
        try c.encodeIfPresent(status, forKey: .status)
        try c.encodeIfPresent(message, forKey: .message)
        try c.encode(waitingOn, forKey: .waitingOn)
        try c.encode(foreignProcesses, forKey: .foreignProcesses)
    }
}

/// Browser-facing account-removal relay. Raw engine/status strings preserve forward compatibility.
public struct RunnerAccountRemoveState: Codable, Equatable, Sendable {
    public let engine: String?
    public let account: String?
    public let status: String?
    public let message: String?
    /// With `failed` because the account is in use: the sessions the machine named as running in it,
    /// oldest first. Empty otherwise, and from an older server that sends none; one entry this build
    /// can't read is dropped rather than failing the runner.
    public let sessions: [RunnerAccountRemoveSession]
    /// With `pending`: how many sessions the removal moved to another account and waits on to leave
    /// it. Nil while it waits on none, and from an older server.
    public let moving: Int?

    public init(engine: String?, account: String?, status: String?, message: String?,
                sessions: [RunnerAccountRemoveSession] = [], moving: Int? = nil) {
        self.engine = engine
        self.account = account
        self.status = status
        self.message = message
        self.sessions = sessions
        self.moving = moving
    }

    private enum CodingKeys: String, CodingKey {
        case engine, account, status, message, sessions, moving
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        engine = try c.decodeIfPresent(String.self, forKey: .engine)
        account = try c.decodeIfPresent(String.self, forKey: .account)
        status = try c.decodeIfPresent(String.self, forKey: .status)
        message = try c.decodeIfPresent(String.self, forKey: .message)
        sessions = ((try? c.decodeIfPresent([LossyDecodable<RunnerAccountRemoveSession>].self, forKey: .sessions)) ?? [])
            .compactMap(\.value)
        moving = try? c.decodeIfPresent(Int.self, forKey: .moving)
    }
}

/// A session that keeps an account from being removed (shared `RunnerAccountRemoveSession`): what the
/// runner's page lists and opens. A status this build has never heard of decodes as nil.
public struct RunnerAccountRemoveSession: Codable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let status: RunStatus?

    public init(id: String, title: String, status: RunStatus?) {
        self.id = id
        self.title = title
        self.status = status
    }

    private enum CodingKeys: String, CodingKey {
        case id, title, status
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        title = (try? c.decodeIfPresent(String.self, forKey: .title)) ?? ""
        status = (try? c.decodeIfPresent(String.self, forKey: .status)).flatMap { $0 }.flatMap(RunStatus.init(rawValue:))
    }
}

/// Where a runner's sign-in relay has got to (shared `RunnerLoginState`).
public enum RunnerLoginStatus: String, Codable, Equatable, Sendable {
    case pending
    case awaitingCode = "awaiting_code"
    case awaitingApproval = "awaiting_approval"
    case done
    case failed

    /// A sign-in still under way — what the card polls on, and what makes an outcome that follows
    /// this card's own news rather than a leftover from an earlier attempt.
    public var inFlight: Bool {
        self == .pending || self == .awaitingCode || self == .awaitingApproval
    }
}

/// GET/POST/DELETE /runners/:id/login — the client-facing view of that relay. An unrecognized
/// status decodes as nil (nothing in flight) rather than throwing.
public struct RunnerLoginState: Codable, Equatable, Sendable {
    public let status: RunnerLoginStatus?
    /// Which engine this relay is signing in; nil when nothing is in flight.
    public let engine: String?
    public let url: String?
    /// Set with `awaitingApproval`: the code to type on the page at `url` (device flow).
    public let userCode: String?
    public let message: String?
    public let account: String?
    /// When the link at `url` stops working, as the runner reported it: what a Cursor CLI sign-in card
    /// counts down from. Present only while a sign-in waits on a link that has one.
    public let expiresAt: String?
    /// Why a `failed` sign-in failed, where a card answers it differently: `expired` is the sign-in
    /// link running out before anyone signed in with it (shared `LoginFailureReason`).
    public let reason: String?
    /// ISO 8601 instant when this sign-in started (`Runner.loginAt`), carried on `status == .done`
    /// so an open sign-in card can distinguish a login completed after its failure from an older one.
    public let at: String?

    public init(status: RunnerLoginStatus? = nil, engine: String? = nil, url: String? = nil,
                userCode: String? = nil, message: String? = nil, account: String? = nil,
                expiresAt: String? = nil, reason: String? = nil, at: String? = nil) {
        self.status = status
        self.engine = engine
        self.url = url
        self.userCode = userCode
        self.message = message
        self.account = account
        self.expiresAt = expiresAt
        self.reason = reason
        self.at = at
    }

    /// The page at `url` a browser may be sent to, or nil: only ever an https page, whatever the runner
    /// reported. The system hands any other scheme to whatever claims it, so a card opens nothing else.
    /// The server keeps no other (web `signInPage`); this holds for whatever a row still carries.
    public var signInPage: URL? {
        guard let url, let page = URL(string: url),
              page.scheme?.lowercased() == "https", page.host?.isEmpty == false else { return nil }
        return page
    }

    private enum CodingKeys: String, CodingKey {
        case status, engine, url, userCode, message, account, expiresAt, reason, at
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        status = (try? c.decodeIfPresent(String.self, forKey: .status))
            .flatMap { $0 }
            .flatMap(RunnerLoginStatus.init(rawValue:))
        engine = try? c.decodeIfPresent(String.self, forKey: .engine)
        url = try? c.decodeIfPresent(String.self, forKey: .url)
        userCode = try? c.decodeIfPresent(String.self, forKey: .userCode)
        message = try? c.decodeIfPresent(String.self, forKey: .message)
        account = try? c.decodeIfPresent(String.self, forKey: .account)
        expiresAt = try? c.decodeIfPresent(String.self, forKey: .expiresAt)
        reason = try? c.decodeIfPresent(String.self, forKey: .reason)
        at = try? c.decodeIfPresent(String.self, forKey: .at)
    }
}

/// POST /runners/:id/login — start the sign-in for one engine on that machine.
public struct StartLoginRequest: Encodable, Sendable {
    public let engine: String
    public let account: String?
    public let accountName: String?
    /// Kimi only: the site to sign in on (`KimiSite`). Absent: a bare `kimi login`.
    public let region: String?

    public init(engine: LoginEngine, account: String? = nil, accountName: String? = nil, region: String? = nil) {
        self.engine = engine.rawValue
        self.account = account
        self.accountName = accountName
        self.region = region
    }
}

/// PATCH /runners/:id/accounts/:engine/:account — a new name for one of the runner's accounts,
/// Default included. Only a label, kept by the control plane: nothing on the machine changes.
public struct RenameRunnerAccountRequest: Encodable, Sendable {
    public let name: String
    public init(name: String) { self.name = name }
}

/// POST /runners/:id/login/code — hand back the code the sign-in page gave the user.
public struct SubmitLoginCodeRequest: Encodable, Sendable {
    public let code: String
    public init(code: String) { self.code = code }
}

/// Enrollment token. `token` is present only on create (one-shot); the list omits it.
public struct EnrollmentTokenInfo: Codable, Equatable, Sendable {
    public let id: String?
    public let token: String?
    public let label: String?
    public let expiresAt: String?
}

/// Generic `{ ok: true }` ack (delete runner, etc.).
public struct OkResponse: Codable, Equatable, Sendable {
    public let ok: Bool?
}

/// GET /sessions/counts — one workspace's Open-session tallies.
public struct WorkspaceSessionCounts: Codable, Equatable, Sendable, Identifiable {
    public let workspaceId: String
    public let active: Int
    public let running: Int?
    public let jobs: Int?
    public let needsYou: Int?
    public var id: String { workspaceId }
}

/// GET /runners/device/:userCode — enough identity to approve the machine from another device.
public struct DeviceInfo: Codable, Equatable, Sendable {
    public let userCode: String?
    public let name: String?
    public let hostname: String?
    public let labels: [String]?
    public let maxConcurrent: Int?
    /// `PENDING`, `APPROVED` or `DENIED`.
    public let status: String?
    public let nameConflict: Bool?
    /// When the runner already of that name last checked in; nil when there is none, or it never has.
    public let existingLastSeenAt: String?
    /// The runner an approval minted; nil until one did.
    public let runnerId: String?
    public let expiresAt: String?
}

/// POST /runners/:id/refresh-models acknowledges when the refresh was requested.
public struct RunnerModelRefresh: Codable, Equatable, Sendable {
    public let requestedAt: String?
}

/// POST /runners/reorder — the full id list in the desired order.
public struct ReorderRunnersRequest: Encodable, Sendable {
    public let ids: [String]
    public init(ids: [String]) { self.ids = ids }
}

/// The shared checkout state attached to a GET /workspaces row. State stays raw so a runner adding
/// a new git state cannot blank the workspace list.
public struct RunnerRepoHealth: Codable, Equatable, Sendable {
    public let root: String?
    public let state: String?
    public let branch: String?
    public let paths: [String]?
    // The main checkout counts a runner with `main-checkout-git/v1` adds (docs/main-checkout-git-contract.md §4).
    // Counts and the fingerprint only; nil from an older runner, which the Main checkout bar reads as unknown.
    public var head: String? = nil
    public var upstream: String? = nil
    public var ahead: Int? = nil
    public var behind: Int? = nil
    public var fileCount: Int? = nil
    public var truncated: Bool? = nil
    public var fingerprint: String? = nil
}

/// Last word from the repo-cleanup relay attached to a GET /workspaces row.
public struct RunnerRepoCleanup: Codable, Equatable, Sendable {
    public let status: String?
    public let branch: String?
    public let message: String?
}

/// One provider rate-limit window (mirrors shared `PlanUsageWindow`).
public struct PlanUsageWindow: Codable, Equatable, Sendable {
    public let utilization: Double   // 0…100
    public let resetsAt: String?
    public let label: String?
    public let windowDurationMins: Int?

    public init(utilization: Double, resetsAt: String? = nil,
                label: String? = nil, windowDurationMins: Int? = nil) {
        self.utilization = utilization
        self.resetsAt = resetsAt
        self.label = label
        self.windowDurationMins = windowDurationMins
    }
}

public struct PlanUsageCredits: Codable, Equatable, Sendable {
    public let hasCredits: Bool
    public let unlimited: Bool
    public let balance: String?
}

public struct PlanUsageRateLimit: Codable, Equatable, Sendable {
    public let limitId: String?
    public let limitName: String?
    public let primary: PlanUsageWindow?
    public let secondary: PlanUsageWindow?
    public let credits: PlanUsageCredits?

    public init(limitId: String? = nil, limitName: String? = nil,
                primary: PlanUsageWindow? = nil, secondary: PlanUsageWindow? = nil,
                credits: PlanUsageCredits? = nil) {
        self.limitId = limitId
        self.limitName = limitName
        self.primary = primary
        self.secondary = secondary
        self.credits = credits
    }
}

/// The support answer reported by the runner for earned Codex rate-limit resets.
///
/// This remains a raw string instead of an enum on purpose: the runner may learn a new support
/// state before this client is updated, and an unknown value must not make the whole runner row
/// undecodable.
public typealias CodexRateLimitResetSupport = String

/// One earned Codex reset credit. The provider owns these values; the client only displays them.
public struct PlanUsageRateLimitResetCredit: Codable, Equatable, Sendable {
    public let id: String
    public let resetType: String
    public let status: String
    public let grantedAt: String
    public let expiresAt: String?
    public let title: String?
    public let description: String?

    public init(id: String, resetType: String, status: String, grantedAt: String,
                expiresAt: String? = nil, title: String? = nil, description: String? = nil) {
        self.id = id
        self.resetType = resetType
        self.status = status
        self.grantedAt = grantedAt
        self.expiresAt = expiresAt
        self.title = title
        self.description = description
    }
}

/// The provider's authoritative reset-credit count and optional detail rows.
public struct PlanUsageRateLimitResetCredits: Codable, Equatable, Sendable {
    public let availableCount: Int
    public let credits: [PlanUsageRateLimitResetCredit]?

    public init(availableCount: Int, credits: [PlanUsageRateLimitResetCredit]? = nil) {
        self.availableCount = availableCount
        self.credits = credits
    }
}

/// Earned reset state for the runner's default Codex account.
public struct PlanUsageRateLimitReset: Codable, Equatable, Sendable {
    public let protocolVersion: Int
    public let support: CodexRateLimitResetSupport
    public let accountFingerprint: String?
    public let rateLimitResetCredits: PlanUsageRateLimitResetCredits?
    public let fetchedAt: String
    public let generation: String
    public let sequence: Int

    public init(protocolVersion: Int = 1, support: CodexRateLimitResetSupport,
                accountFingerprint: String? = nil,
                rateLimitResetCredits: PlanUsageRateLimitResetCredits? = nil,
                fetchedAt: String, generation: String, sequence: Int) {
        self.protocolVersion = protocolVersion
        self.support = support
        self.accountFingerprint = accountFingerprint
        self.rateLimitResetCredits = rateLimitResetCredits
        self.fetchedAt = fetchedAt
        self.generation = generation
        self.sequence = sequence
    }

    /// The contract's v1 support values that can be rendered by the reset card.
    public var isSupported: Bool { support == "SUPPORTED" }
}

/// An Antigravity quota read that ended without an answer (shared `PlanUsageReadError`): agy's own
/// error, whether it reads as the machine not reaching Google, and when it was tried.
public struct PlanUsageReadError: Codable, Equatable, Sendable {
    public let message: String
    public let network: Bool
    public let at: String

    public init(message: String, network: Bool, at: String) {
        self.message = message
        self.network = network
        self.at = at
    }
}

/// Antigravity's remaining quota for one weekly or 5-hour bucket.
public struct PlanUsageBucket: Codable, Equatable, Sendable {
    public let id: String
    public let window: String
    public let remainingFraction: Double
    public let resetTime: String?

    public init(id: String, window: String, remainingFraction: Double, resetTime: String? = nil) {
        self.id = id
        self.window = window
        self.remainingFraction = remainingFraction
        self.resetTime = resetTime
    }

    /// The buckets of an Antigravity account that a run on `model` spends (shared
    /// `antigravityModelBuckets`). agy spells a bucket's id `<group>-<window>`: a `gemini-` model spends
    /// the `gemini` group, any other model (Claude, GPT-OSS) the `3p` group, unless a group of their own
    /// names the model (`gemini-argon-wtu`, of `gemini-4-argon`). Every bucket when no model is named
    /// (agy runs its own default) or no group is the model's.
    public static func spent(by model: String?, of buckets: [PlanUsageBucket]) -> [PlanUsageBucket] {
        let name = (model ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !name.isEmpty else { return buckets }
        let family = name.hasPrefix("gemini-") ? "gemini" : "3p"
        let words = Set(name.split(separator: "-").map(String.init))
        let own = buckets.filter { bucket in
            bucket.group.hasPrefix(family + "-")
                && bucket.group.dropFirst(family.count + 1).split(separator: "-").contains { words.contains(String($0)) }
        }
        if !own.isEmpty { return own }
        let shared = buckets.filter { $0.group == family }
        return shared.isEmpty ? buckets : shared
    }

    /// The group this bucket belongs to, from its id: `gemini` for `gemini-5h`.
    private var group: String {
        let id = self.id.lowercased(), suffix = "-" + window.lowercased()
        return id.hasSuffix(suffix) ? String(id.dropLast(suffix.count)) : id
    }
}

/// One Cursor CLI account's included usage this period, as Cursor's dashboard reports it to that
/// account's own token (shared `PlanUsageIncludedUsage`, docs/cursor-runtime-contract.md §11). Every
/// field is nil when Cursor did not send it: what was not read is unavailable, never 0.
public struct PlanUsageIncludedUsage: Codable, Equatable, Sendable {
    /// `weekly` or `monthly`, as Cursor names the period; nil for the Free plan's billing month.
    public let period: String?
    /// When this period began.
    public let startsAt: String?
    /// When the included usage resets: a spent account runs again then.
    public let resetsAt: String?
    /// Share used, in percent — present only above 0, since Cursor's 0% is no reading.
    public let percentUsed: Double?
    /// Cents left of the included allowance (`planUsage.remaining`); 0 means exhausted when
    /// `limitCents` is also present. Nil when Cursor named no remaining.
    public let remainingCents: Double?
    /// Cents of included allowance this period (`planUsage.limit`). Nil when Cursor named none.
    public let limitCents: Double?
    /// When a turn on the account last met Cursor's usage limit within this period.
    public let limitReachedAt: String?

    public init(period: String? = nil, startsAt: String? = nil, resetsAt: String? = nil,
                percentUsed: Double? = nil, remainingCents: Double? = nil, limitCents: Double? = nil,
                limitReachedAt: String? = nil) {
        self.period = period
        self.startsAt = startsAt
        self.resetsAt = resetsAt
        self.percentUsed = percentUsed
        self.remainingCents = remainingCents
        self.limitCents = limitCents
        self.limitReachedAt = limitReachedAt
    }
}

/// One provider's usage snapshot. Claude fills fiveHour/sevenDay; Codex fills primary/secondary;
/// Kimi Code fills fiveHour/sevenDay/month/monthCode; Cursor CLI fills planName/includedUsage (shared
/// `PlanUsageSnapshot`).
public struct PlanUsageSnapshot: Codable, Equatable, Sendable {
    public let provider: String?
    /// Cursor CLI only: the plan the account is on, in Cursor's words ("Free", "Pro", …).
    public var planName: String? = nil
    /// Cursor CLI only: the account's included usage this period.
    public var includedUsage: PlanUsageIncludedUsage? = nil
    public let fiveHour: PlanUsageWindow?
    public let sevenDay: PlanUsageWindow?
    public let sevenDayOpus: PlanUsageWindow?
    public let sevenDaySonnet: PlanUsageWindow?
    /// Kimi Code only: the monthly limit on everything the account spends (`usages.limit_month_total`).
    public let month: PlanUsageWindow?
    /// Kimi Code only: the monthly limit on coding use (`usages.limit_month_code`), beside `month`.
    public let monthCode: PlanUsageWindow?
    public let primary: PlanUsageWindow?
    public let secondary: PlanUsageWindow?
    public let limitId: String?
    public let limitName: String?
    public let planType: String?
    public let rateLimitReachedType: String?
    public let credits: PlanUsageCredits?
    public let rateLimits: [PlanUsageRateLimit]?
    /// Earned Codex reset state (absent on older runners and non-Codex snapshots).
    public let rateLimitReset: PlanUsageRateLimitReset?
    public let fetchedAt: String?
    /// The runner's other accounts of this engine — Codex, Claude Code, Antigravity or Kimi Code — by
    /// account id, each as its own windows: this snapshot's windows (or buckets) are Default's (web
    /// `codexAccountSnapshot`).
    public var accounts: [String: PlanUsageSnapshot]? = nil
    public let buckets: [PlanUsageBucket]?
    /// Antigravity only: why the account's latest `/usage` read gave no buckets (shared
    /// `PlanUsageReadError`). Never beside `buckets`; nil from older runners.
    public var readError: PlanUsageReadError? = nil

    public init(provider: String? = nil, fiveHour: PlanUsageWindow? = nil,
                sevenDay: PlanUsageWindow? = nil, sevenDayOpus: PlanUsageWindow? = nil,
                sevenDaySonnet: PlanUsageWindow? = nil, month: PlanUsageWindow? = nil,
                monthCode: PlanUsageWindow? = nil, primary: PlanUsageWindow? = nil,
                secondary: PlanUsageWindow? = nil, limitId: String? = nil,
                limitName: String? = nil, planType: String? = nil,
                rateLimitReachedType: String? = nil, credits: PlanUsageCredits? = nil,
                rateLimits: [PlanUsageRateLimit]? = nil,
                rateLimitReset: PlanUsageRateLimitReset? = nil,
                fetchedAt: String? = nil, accounts: [String: PlanUsageSnapshot]? = nil,
                buckets: [PlanUsageBucket]? = nil, planName: String? = nil,
                includedUsage: PlanUsageIncludedUsage? = nil) {
        self.provider = provider
        self.planName = planName
        self.includedUsage = includedUsage
        self.fiveHour = fiveHour
        self.sevenDay = sevenDay
        self.sevenDayOpus = sevenDayOpus
        self.sevenDaySonnet = sevenDaySonnet
        self.month = month
        self.monthCode = monthCode
        self.primary = primary
        self.secondary = secondary
        self.limitId = limitId
        self.limitName = limitName
        self.planType = planType
        self.rateLimitReachedType = rateLimitReachedType
        self.credits = credits
        self.rateLimits = rateLimits
        self.rateLimitReset = rateLimitReset
        self.fetchedAt = fetchedAt
        self.accounts = accounts
        self.buckets = buckets
    }
}

/// Provider quota for a runner's account. Old runners report a flat Claude snapshot;
/// newer runners may nest provider snapshots under `claude`, `codex`, and `kimi`.
public struct PlanUsage: Codable, Equatable, Sendable {
    public let provider: String?
    public let fiveHour: PlanUsageWindow?
    public let sevenDay: PlanUsageWindow?
    public let sevenDayOpus: PlanUsageWindow?
    public let sevenDaySonnet: PlanUsageWindow?
    /// Kimi Code's monthly pair on a flat payload (`PlanUsageSnapshot.month`, `.monthCode`).
    public let month: PlanUsageWindow?
    public let monthCode: PlanUsageWindow?
    public let primary: PlanUsageWindow?
    public let secondary: PlanUsageWindow?
    public let limitId: String?
    public let limitName: String?
    public let planType: String?
    public let rateLimitReachedType: String?
    public let credits: PlanUsageCredits?
    public let rateLimits: [PlanUsageRateLimit]?
    /// Earned Codex reset state on a flat (legacy) provider snapshot.
    public let rateLimitReset: PlanUsageRateLimitReset?
    /// Every other account's own snapshot, by account id, on a flat (legacy) payload — where this
    /// object's own windows are Default's. Web's `PlanUsage extends PlanUsageSnapshot`, so a flat
    /// payload keeps its `accounts` as it is read; a client splitting the two types has to carry
    /// them across itself, or a machine that reports one provider at a time loses every added
    /// account's quota while its Default still reads (web `planUsageSnapshotForProvider`).
    public let accounts: [String: PlanUsageSnapshot]?
    public let claude: PlanUsageSnapshot?
    public let codex: PlanUsageSnapshot?
    public let kimi: PlanUsageSnapshot?
    /// Cursor CLI's, only ever nested: Default's plan and included usage, every other account's under
    /// its `accounts` (shared `PlanUsage.cursor`).
    public var cursor: PlanUsageSnapshot? = nil
    public let fetchedAt: String?

    public init(provider: String? = nil, fiveHour: PlanUsageWindow? = nil,
                sevenDay: PlanUsageWindow? = nil, sevenDayOpus: PlanUsageWindow? = nil,
                sevenDaySonnet: PlanUsageWindow? = nil, month: PlanUsageWindow? = nil,
                monthCode: PlanUsageWindow? = nil, primary: PlanUsageWindow? = nil,
                secondary: PlanUsageWindow? = nil, limitId: String? = nil,
                limitName: String? = nil, planType: String? = nil,
                rateLimitReachedType: String? = nil, credits: PlanUsageCredits? = nil,
                rateLimits: [PlanUsageRateLimit]? = nil,
                rateLimitReset: PlanUsageRateLimitReset? = nil,
                accounts: [String: PlanUsageSnapshot]? = nil,
                claude: PlanUsageSnapshot? = nil, codex: PlanUsageSnapshot? = nil,
                kimi: PlanUsageSnapshot? = nil, cursor: PlanUsageSnapshot? = nil,
                fetchedAt: String? = nil) {
        self.provider = provider
        self.fiveHour = fiveHour
        self.sevenDay = sevenDay
        self.sevenDayOpus = sevenDayOpus
        self.sevenDaySonnet = sevenDaySonnet
        self.month = month
        self.monthCode = monthCode
        self.primary = primary
        self.secondary = secondary
        self.limitId = limitId
        self.limitName = limitName
        self.planType = planType
        self.rateLimitReachedType = rateLimitReachedType
        self.credits = credits
        self.rateLimits = rateLimits
        self.rateLimitReset = rateLimitReset
        self.accounts = accounts
        self.claude = claude
        self.codex = codex
        self.kimi = kimi
        self.cursor = cursor
        self.fetchedAt = fetchedAt
    }
}

/// One labelled window for the composer's plan-usage popover (mirrors web's PLAN_USAGE_ROWS).
public struct PlanUsageRow: Equatable, Sendable, Identifiable {
    public let key: String
    public let label: String
    public let groupLabel: String?
    public let window: PlanUsageWindow
    public var remaining: Bool = false
    /// Replaces the percent text when set (Cursor included usage as "$12.34 left").
    public var headline: String? = nil
    public var id: String { key }
    /// The share consumed — or, for a row that counts what is left (Cursor's included allowance), that.
    public var percent: Int {
        min(100, max(0, Int((remaining ? 100 - window.utilization : window.utilization).rounded())))
    }
    /// At or past 90% used, judged on the reading rather than its rounding: 89.6 shows as 90% and
    /// is not near the limit (web's `PlanUsageDisplayRow.nearLimit`).
    public var nearLimit: Bool { window.utilization >= 90 }
    /// Nothing left of the window. Its bar is drawn full and red whichever way the row counts: a row
    /// at 0% remaining would otherwise be an empty track that reads as no data.
    public var spent: Bool { window.utilization >= 100 }
}

/// The compact iOS Plan usage sheet's height for its rows (the sheet fits a detent to them): 66 pt a
/// row, and 21 more for a row that names its bucket on a line above (an Antigravity bucket's id: a
/// 17.3 pt line and 4 pt of spacing on an iPhone 17 Pro simulator, 2026-11-01). Five Antigravity
/// buckets at 66 each ran ~85 pt short, pushing the title into the grabber.
public enum PlanUsageSheetLayout {
    public static func rowsHeight(_ rows: [PlanUsageRow]) -> Int {
        rows.reduce(0) { $0 + 66 + ($1.groupLabel == nil ? 0 : 21) }
    }
}

/// One grouped block of rows for the usage sheet (Option B, board docs/mocks/android-usage-sheet):
/// Antigravity buckets (`gemini-weekly`, `gemini-5h`, `3p-weekly`, `3p-5h`, or model-specific
/// buckets like `gemini-argon-wtu-weekly`) are grouped by model family so the window period is not
/// repeated on two lines; other engines start a new group wherever a row carries a `groupLabel`
/// (such as a secondary Codex rate-limit bucket). Matches Android's `usageDisplayGroups`.
public struct PlanUsageDisplayGroup: Equatable, Sendable, Identifiable {
    public let id: String
    public let header: String?
    public let rows: [PlanUsageRow]

    public static func group(_ rows: [PlanUsageRow], provider: String?) -> [PlanUsageDisplayGroup] {
        guard !rows.isEmpty else { return [] }
        if provider == "antigravity" {
            var order: [String] = []
            var byFamily: [String: [PlanUsageRow]] = [:]
            for row in rows {
                let lowered = row.key.lowercased()
                let family: String
                if lowered.hasSuffix("-weekly") {
                    family = String(lowered.dropLast("-weekly".count))
                } else if lowered.hasSuffix("-5h") {
                    family = String(lowered.dropLast("-5h".count))
                } else {
                    family = lowered
                }
                if byFamily[family] == nil { order.append(family) }
                byFamily[family, default: []].append(row)
            }
            return order.map { family in
                let header: String
                switch family {
                case "gemini": header = "Gemini"
                case "3p": header = "Third-party (3P)"
                default: header = family
                }
                return PlanUsageDisplayGroup(id: family, header: header, rows: byFamily[family] ?? [])
            }
        }
        var groups: [(header: String?, rows: [PlanUsageRow])] = []
        for row in rows {
            if row.groupLabel != nil || groups.isEmpty {
                groups.append((row.groupLabel, [row]))
            } else {
                groups[groups.count - 1].rows.append(row)
            }
        }
        return groups.enumerated().map { index, group in
            PlanUsageDisplayGroup(id: "\(index)-\(group.header ?? "default")", header: group.header, rows: group.rows)
        }
    }

    /// The same groups as one list, for a page that draws a row's `groupLabel` above it: each group's
    /// header on its first row alone, so the engine page names Antigravity's buckets as the sheet does.
    public static func headed(_ rows: [PlanUsageRow], provider: String?) -> [PlanUsageRow] {
        group(rows, provider: provider).flatMap { group in
            group.rows.enumerated().map { index, row in
                PlanUsageRow(key: row.key, label: row.label, groupLabel: index == 0 ? group.header : nil,
                             window: row.window, remaining: row.remaining, headline: row.headline)
            }
        }
    }
}

private func isApproximateWindow(_ minutes: Int, _ expected: Int) -> Bool {
    Double(minutes) >= Double(expected) * 0.95 && Double(minutes) <= Double(expected) * 1.05
}

private func codexWindowLabel(_ window: PlanUsageWindow, secondary: Bool) -> String {
    if let minutes = window.windowDurationMins {
        if isApproximateWindow(minutes, 5 * 60) { return "5h limit" }
        if isApproximateWindow(minutes, 24 * 60) { return "Daily limit" }
        if isApproximateWindow(minutes, 7 * 24 * 60) { return "Weekly limit" }
        if isApproximateWindow(minutes, 30 * 24 * 60) { return "Monthly limit" }
        if isApproximateWindow(minutes, 365 * 24 * 60) { return "Annual limit" }
    }
    if window.label == "5-hour limit" { return "5h limit" }
    return window.label ?? (secondary ? "Secondary usage limit" : "Usage limit")
}

public extension PlanUsageSnapshot {
    /// Present windows in provider order, preserving every Codex TUI rate-limit bucket.
    var rows: [PlanUsageRow] {
        // A Cursor CLI account's included usage, one window (web `cursorRows`): prefer remaining/limit
        // cents when Cursor sent them; else percentUsed above 0. Its bare 0% is no reading, so an
        // account with neither has no row and every reader says "Usage unavailable" rather than 0%.
        if provider == "cursor" {
            guard let included = includedUsage else { return [] }
            let label = included.period == "weekly" ? "Weekly limit" : "Monthly limit"
            if let allowance = included.limitCents, allowance.isFinite, allowance > 0,
               let remaining = included.remainingCents, remaining.isFinite {
                let used = max(0, min(100, ((allowance - remaining) / allowance) * 100))
                return [PlanUsageRow(key: "included", label: label, groupLabel: nil,
                                     window: PlanUsageWindow(utilization: used, resetsAt: included.resetsAt),
                                     remaining: true, headline: CursorRuntime.centsLeftLabel(remaining))]
            }
            if let remaining = included.remainingCents, remaining.isFinite {
                return [PlanUsageRow(key: "included", label: label, groupLabel: nil,
                                     window: PlanUsageWindow(utilization: 0, resetsAt: included.resetsAt),
                                     remaining: true, headline: CursorRuntime.centsLeftLabel(remaining))]
            }
            guard let used = included.percentUsed, used.isFinite, used > 0 else { return [] }
            return [PlanUsageRow(key: "included", label: label, groupLabel: nil,
                                 window: PlanUsageWindow(utilization: used, resetsAt: included.resetsAt))]
        }
        if provider == "antigravity" {
            return (buckets ?? []).map { bucket in
                let label = bucket.window == "weekly" ? "Weekly" : bucket.window == "5h" ? "5-hour" : bucket.window
                return PlanUsageRow(key: bucket.id, label: label, groupLabel: bucket.id,
                                    window: PlanUsageWindow(utilization: (1 - bucket.remainingFraction) * 100,
                                                            resetsAt: bucket.resetTime))
            }
        }
        let codex = provider == "codex" || primary != nil || secondary != nil || rateLimits?.isEmpty == false
        if codex {
            let buckets = (rateLimits?.isEmpty == false
                ? rateLimits!
                : [PlanUsageRateLimit(limitId: limitId ?? "codex", limitName: limitName,
                                      primary: primary, secondary: secondary, credits: credits)])
                .sorted { ($0.limitId ?? "codex") < ($1.limitId ?? "codex") }
            return buckets.enumerated().flatMap { bucketIndex, bucket -> [PlanUsageRow] in
                let windows: [(String, Bool, PlanUsageWindow)] = [
                    bucket.primary.map { ("primary", false, $0) },
                    bucket.secondary.map { ("secondary", true, $0) }
                ].compactMap { $0 }
                let bucketLabel = bucket.limitName ?? bucket.limitId ?? "codex"
                let prefixed = bucketLabel.caseInsensitiveCompare("codex") != .orderedSame
                return windows.enumerated().map { windowIndex, entry in
                    let baseLabel = codexWindowLabel(entry.2, secondary: entry.1)
                    return PlanUsageRow(
                        key: "\(bucket.limitId ?? bucketLabel)-\(bucketIndex)-\(entry.0)",
                        label: prefixed && windows.count == 1 ? "\(bucketLabel) \(baseLabel)" : baseLabel,
                        groupLabel: prefixed && windows.count > 1 && windowIndex == 0 ? "\(bucketLabel) limit" : nil,
                        window: entry.2)
                }
            }
        }
        // Kimi Code's in the words of its own /usage panel, the month as the one limit that stops the
        // account — its total; the coding share of it (`monthCode`) is not a row of its own.
        let raw: [(String, String, PlanUsageWindow?)] = provider == "kimi" ? [
            ("fiveHour", "5h limit", fiveHour),
            ("sevenDay", "Weekly limit", sevenDay),
            ("month", "Monthly limit", month)] : [
            ("fiveHour", "5-hour limit", fiveHour),
            ("sevenDay", "Weekly · all models", sevenDay),
            ("sevenDayOpus", "Weekly · Opus", sevenDayOpus),
            ("sevenDaySonnet", "Weekly · Sonnet", sevenDaySonnet)]
        return raw
            .compactMap { key, label, window in
                window.map { PlanUsageRow(key: key, label: $0.label ?? label,
                                          groupLabel: nil, window: $0) }
            }
    }

    /// `rows` as they stand at `now` (web's `currentPlanUsageRows`). A window whose reset has passed
    /// reads as the fresh window it now is — nothing used, no reset to name — rather than as the
    /// reading taken before it rolled over: the runner reads again just after a reset, so a past one
    /// outlives it only on a reading that has stopped refreshing.
    func currentRows(at now: Date = Date()) -> [PlanUsageRow] {
        rows.map { row in
            if row.remaining { return row }
            guard let resets = planUsageResetDate(row.window), resets <= now else { return row }
            return PlanUsageRow(key: row.key, label: row.label, groupLabel: row.groupLabel,
                                window: PlanUsageWindow(utilization: 0, label: row.window.label,
                                                        windowDurationMins: row.window.windowDurationMins))
        }
    }

    /// The window that stops this login, or will stop it first (web's `bindingPlanUsageRow`): a spent
    /// one before any other — of several, the one that resets last, since the login is back only once
    /// every spent one has — else the one closest to its limit, a tie going to the first. Whatever
    /// shows one number for a login shows this one: a Claude login's 5-hour window can read 6% while
    /// its weekly one is spent. Of an Antigravity account, only the buckets a run on `model` spends
    /// (`PlanUsageBucket.spent(by:of:)`, web `modelPlanUsage`): another group's stops nothing it does.
    func bindingRow(at now: Date = Date(), model: String? = nil) -> PlanUsageRow? {
        let spends = provider == "antigravity" ? Set(PlanUsageBucket.spent(by: model, of: buckets ?? []).map(\.id)) : nil
        let current = currentRows(at: now).filter { spends?.contains($0.key) ?? true }
        let spent = current.filter { $0.window.utilization >= 100 }
        if let first = spent.first {
            // A spent window with no reset named holds the login for as long as anyone can tell.
            let reset = { (row: PlanUsageRow) in planUsageResetDate(row.window) ?? .distantFuture }
            return spent.dropFirst().reduce(first) { reset($1) > reset($0) ? $1 : $0 }
        }
        return current.dropFirst().reduce(current.first) { tightest, row in
            guard let tightest else { return row }
            return row.window.utilization > tightest.window.utilization ? row : tightest
        }
    }
}

/// When a window resets, or nil when it names no time this can read.
private func planUsageResetDate(_ window: PlanUsageWindow) -> Date? {
    guard let at = window.resetsAt else { return nil }
    return RelativeTime.parse(at)
}

public extension PlanUsage {
    var flatSnapshot: PlanUsageSnapshot {
        PlanUsageSnapshot(provider: provider, fiveHour: fiveHour, sevenDay: sevenDay,
                          sevenDayOpus: sevenDayOpus, sevenDaySonnet: sevenDaySonnet,
                          month: month, monthCode: monthCode,
                          primary: primary, secondary: secondary, limitId: limitId,
                          limitName: limitName, planType: planType,
                          rateLimitReachedType: rateLimitReachedType, credits: credits,
                          rateLimits: rateLimits,
                          rateLimitReset: rateLimitReset,
                          fetchedAt: fetchedAt, accounts: accounts)
    }

    /// The runner's own report for one engine. Never Antigravity's, which travels with its engine
    /// health instead (`RunnerEngineHealth.planUsage`): read every engine's accounts through
    /// `CodexAccounts.usage`.
    func snapshot(for provider: String) -> PlanUsageSnapshot? {
        // OpenCode may use any underlying provider and Orbit does not collect a
        // provider-specific quota snapshot for it. Never mislabel Claude usage.
        if provider == "opencode" { return nil }
        if provider == "codex" {
            if let codex { return codex }
            let flat = flatSnapshot
            return flat.provider == "codex" || flat.primary != nil || flat.secondary != nil || flat.rateLimits?.isEmpty == false ? flat : nil
        }
        if provider == "kimi" {
            if let kimi { return kimi }
            let flat = flatSnapshot
            // Kimi must be explicit: its session must never inherit a legacy flat Claude quota.
            return flat.provider == "kimi" ? flat : nil
        }
        // Cursor CLI's is only ever nested (web `planUsageSnapshotForProvider`).
        if provider == "cursor" { return cursor }
        // Only Claude Code's own sign-in spends the runner's Claude login. A key bills its own
        // credential on whichever engine runs it and is answered by `AgentDefaults.planUsage(engine:...)`;
        // falling through to here would show it the runner's subscription numbers instead.
        guard provider == "claude" else { return nil }
        if let claude { return claude }
        let flat = flatSnapshot
        return flat.provider == nil || flat.provider == "claude" ? flat : nil
    }

    var snapshots: [(String, PlanUsageSnapshot)] {
        if claude != nil || codex != nil || kimi != nil {
            return [("Claude quota", claude), ("Codex quota", codex), ("Kimi quota", kimi)].compactMap { entry in
                entry.1.map { (entry.0, $0) }
            }
        }
        let flat = flatSnapshot
        let title: String
        if flat.provider == "kimi" {
            title = "Kimi quota"
        } else if flat.provider == "codex" || flat.primary != nil || flat.secondary != nil
                    || flat.rateLimits?.isEmpty == false {
            title = "Codex quota"
        } else {
            title = "Claude quota"
        }
        return [(title, flat)]
    }

    var rows: [PlanUsageRow] { flatSnapshot.rows }
}

/// The request that confirms one earned Codex reset credit. The client request id makes a retried
/// confirmation idempotent; the provider's private idempotency key never leaves the control plane.
public struct CreateCodexRateLimitResetRequest: Codable, Equatable, Sendable {
    public let clientRequestId: String
    public let accountFingerprint: String
    public let workspaceId: String?

    public init(clientRequestId: String, accountFingerprint: String, workspaceId: String? = nil) {
        self.clientRequestId = clientRequestId
        self.accountFingerprint = accountFingerprint
        self.workspaceId = workspaceId
    }
}

/// The public view of one reset-credit operation. Status values stay raw so a newer server can be
/// read by an older client without making the runner response undecodable.
public struct CodexRateLimitResetOperation: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let runnerId: String
    public let clientRequestId: String
    public let accountFingerprint: String
    public let status: String
    public let consumeState: String
    public let consumeOutcome: String?
    public let refreshState: String
    public let failureCode: String?
    public let lastErrorCode: String?
    public let createdAt: String
    public let updatedAt: String
    public let consumeConfirmedAt: String?
    public let completedAt: String?

    public init(id: String, runnerId: String, clientRequestId: String, accountFingerprint: String,
                status: String, consumeState: String, consumeOutcome: String? = nil,
                refreshState: String, failureCode: String? = nil, lastErrorCode: String? = nil,
                createdAt: String, updatedAt: String, consumeConfirmedAt: String? = nil,
                completedAt: String? = nil) {
        self.id = id
        self.runnerId = runnerId
        self.clientRequestId = clientRequestId
        self.accountFingerprint = accountFingerprint
        self.status = status
        self.consumeState = consumeState
        self.consumeOutcome = consumeOutcome
        self.refreshState = refreshState
        self.failureCode = failureCode
        self.lastErrorCode = lastErrorCode
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.consumeConfirmedAt = consumeConfirmedAt
        self.completedAt = completedAt
    }

    public var isActive: Bool {
        switch status {
        case "PENDING", "CONSUMING", "REFRESHING": return true
        case "SUCCEEDED", "REFRESH_FAILED", "NOTHING_TO_RESET", "NO_CREDIT", "NOT_ATTEMPTED", "UNRESOLVED":
            return false
        default:
            // A newer server may add an active checkpoint before this client knows its spelling.
            // Fail closed so the UI cannot submit a second credit while that operation is moving.
            return true
        }
    }
}

/// Name used by the shared wire contract; the shorter operation name remains convenient in the UI.
public typealias CodexRateLimitResetOperationView = CodexRateLimitResetOperation

/// The operation currently in flight and the most recent settled operation for a runner.
public struct CodexRateLimitResetOperations: Codable, Equatable, Sendable {
    public let active: CodexRateLimitResetOperation?
    public let latest: CodexRateLimitResetOperation?

    public init(active: CodexRateLimitResetOperation?, latest: CodexRateLimitResetOperation?) {
        self.active = active
        self.latest = latest
    }
}

/// The response to a reset-credit confirmation. A replay returns the original operation.
public struct CreateCodexRateLimitResetResponse: Codable, Equatable, Sendable {
    public let operation: CodexRateLimitResetOperation
    public let replayed: Bool

    public init(operation: CodexRateLimitResetOperation, replayed: Bool) {
        self.operation = operation
        self.replayed = replayed
    }
}

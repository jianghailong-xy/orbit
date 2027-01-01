import Foundation

/// Does this machine need me? — a port of the web's `src/web/src/lib/runnerAttention.ts`, the rule
/// behind the Runners list's third line, a runner page's Needs Attention cards and the web card,
/// which all say the same sentence about the same machine. An offline runner's row has no third
/// line: its second line already says it is offline, and offline is a state, not a fault.
///
/// That file and `runnerAttention.cases.json` beside it are the one source of the rule:
/// `RunnerAttentionCasesTests` runs the same case file against this port, so a change to what is
/// said, or when, starts in the case file. The words are `RunnerPageCopy`, held to the web's
/// `runnerCopy.ts` by `RunnerPageCopyParityTests`.
///
/// An item is raised only when something depends on it: an engine's signed-out login or its nearly
/// spent quota is news only if a workspace on this machine last ran on that built-in engine. The
/// exception is a machine where no login CLI is signed in and no workspace runs on a key or a pool
/// instead: nothing can run there, with a workspace or without one, and that is said once in place of
/// each signed-out login (`noCliSignedIn`). An offline runner keeps only what is still true and still
/// actionable — that it is offline, and that it cannot replace its own binary.
///
/// Pure: the clock (`nowMs`) and the latest release are inputs, and nothing here fetches. Times a
/// reader sees in their own time zone (a quota reset, when it was last seen) ride in `params` as
/// ISO strings for the client to format.
///
/// A runner whose Claude connection comes out where Anthropic doesn't offer Claude (`region`, its
/// effective verdict blocked: docs/claude-region-check-contract.md §5, §6) raises that, in place of
/// anything about Claude Code's own sign-in or quota there: Orbit neither starts a Claude sign-in nor
/// runs an Anthropic account on it. Its words are `ClaudeRegionCopy`, the web's claudeRegionCopy.ts.

/// A runner as GET /runners reports it — the fields these rules read (the web's `AttentionRunner`).
/// Decodable because the case file writes its runners in this shape, without the database identity
/// a `Runner` requires.
public struct RunnerAttentionRunner: Decodable, Equatable, Sendable {
    public let name: String
    public let displayName: String?
    public let hostname: String?
    public let version: String?
    public let online: Bool?
    public let lastHeartbeatAt: String?
    public let activeSessions: Int?
    public let runsAsRoot: Bool?
    /// Where its updates of itself stand; nil from a runner too old to report it.
    public let selfUpdate: RunnerSelfUpdate?
    public let minFreeDiskMb: Int?
    public let engines: [RunnerEngineHealth]?
    /// The engine update warnings dismissed on it, by engine (`Runner.engineUpdateDismissals`).
    public let engineUpdateDismissals: [String: String]?
    public let planUsage: PlanUsage?
    /// Where its Claude connection last came out (`Runner.region`); nil for one that doesn't check.
    public let region: RunnerRegionView?

    public init(_ runner: Runner) {
        name = runner.name
        displayName = runner.displayName
        hostname = runner.hostname
        version = runner.version
        online = runner.online
        lastHeartbeatAt = runner.lastHeartbeatAt
        activeSessions = runner.activeSessions
        runsAsRoot = runner.runsAsRoot
        selfUpdate = runner.selfUpdate
        minFreeDiskMb = runner.minFreeDiskMb
        engines = runner.engines
        engineUpdateDismissals = runner.engineUpdateDismissals
        planUsage = runner.planUsage
        region = runner.region
    }
}

/// One of that runner's workspaces as GET /workspaces reports it (the web's `AttentionWorkspace`).
public struct RunnerAttentionWorkspace: Decodable, Equatable, Sendable {
    public let id: String
    public let name: String
    /// The engine its last interactive session ran on (nil when nobody can tell, absent from an older
    /// server) and the credential it spent: an engine's own sign-in on the runner — the engine's name —
    /// or a key or pool, which the runner's sign-in and quota have nothing to do with.
    public let lastEngine: String?
    public let lastProvider: String?
    /// The model its last interactive session ran on (nil when nobody can tell). Used to scope
    /// Antigravity quota warnings to the model group that workspace actually spends.
    public let lastModel: String?
    public let workDir: String?
    /// BIGINT columns, which the API sends as strings; numbers are read too.
    public let workDirFreeBytes: Int64?
    public let workDirTotalBytes: Int64?
    public let repoHealth: RunnerRepoHealth?

    public init(_ workspace: Agent) {
        self.init(workspace, runnerID: nil)
    }

    /// Project `workspace` as seen on `runnerID` (when given). On a multi-machine workspace,
    /// top-level `workDir`, `workDirFreeBytes`, `workDirTotalBytes` and `repoHealth` mirror only
    /// the primary machine; each attached machine carries its own path and disk probe in
    /// `machines[]`, so reading top-level fields for a secondary attachment would attribute another
    /// machine's full disk or stuck checkout to this runner.
    public init(_ workspace: Agent, runnerID: String?) {
        id = workspace.id
        name = workspace.name
        lastEngine = workspace.lastEngine
        lastProvider = workspace.lastProvider
        lastModel = workspace.lastModel
        if let runnerID {
            let runnerKey = PublicID.storageKey(runnerID)
            let isPrimary = workspace.runnerId.map { PublicID.storageKey($0) == runnerKey } ?? false
            if let machine = workspace.attachedMachine(forRunner: runnerID) {
                workDir = machine.workDir ?? (isPrimary ? workspace.workDir : nil)
                workDirFreeBytes = isPrimary ? (machine.workDirFreeBytes ?? workspace.workDirFreeBytes) : machine.workDirFreeBytes
                workDirTotalBytes = isPrimary ? (machine.workDirTotalBytes ?? workspace.workDirTotalBytes) : machine.workDirTotalBytes
                repoHealth = isPrimary ? workspace.repoHealth : nil
            } else if workspace.machines != nil || (workspace.runnerId != nil && !isPrimary) {
                workDir = nil
                workDirFreeBytes = nil
                workDirTotalBytes = nil
                repoHealth = nil
            } else {
                workDir = workspace.workDir
                workDirFreeBytes = workspace.workDirFreeBytes
                workDirTotalBytes = workspace.workDirTotalBytes
                repoHealth = workspace.repoHealth
            }
        } else {
            workDir = workspace.workDir
            workDirFreeBytes = workspace.workDirFreeBytes
            workDirTotalBytes = workspace.workDirTotalBytes
            repoHealth = workspace.repoHealth
        }
    }

    private enum CodingKeys: String, CodingKey {
        case id, name, lastEngine, lastProvider, lastModel, workDir, workDirFreeBytes, workDirTotalBytes, repoHealth
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        lastEngine = try c.decodeIfPresent(String.self, forKey: .lastEngine)
        lastProvider = try c.decodeIfPresent(String.self, forKey: .lastProvider)
        lastModel = try c.decodeIfPresent(String.self, forKey: .lastModel)
        workDir = try c.decodeIfPresent(String.self, forKey: .workDir)
        workDirFreeBytes = c.flexibleInt64(forKey: .workDirFreeBytes)
        workDirTotalBytes = c.flexibleInt64(forKey: .workDirTotalBytes)
        repoHealth = try c.decodeIfPresent(RunnerRepoHealth.self, forKey: .repoHealth)
    }
}

public struct RunnerAttentionInput: Decodable, Equatable, Sendable {
    public let runner: RunnerAttentionRunner
    public let workspaces: [RunnerAttentionWorkspace]
    public let nowMs: Int64
    /// `RunnerAttention.latestRunnerVersion`'s answer; nil when nothing says what the latest is.
    public let latestVersion: String?
    /// The account's managed runner (Orbit Cloud): Orbit rolls its image, so it is never told to update
    /// itself. Optional in the case file, where a case without it is any other runner.
    public let managed: Bool?
    /// The reader is in a team: a sign-in here is theirs alone. Nil in the case file, which is a personal account.
    public let team: Bool?
    /// A team's Cloud Machine that is not the reader's own.
    public let anothersMachine: Bool?

    public init(runner: Runner, workspaces: [Agent], nowMs: Int64, latestVersion: String?, managed: Bool = false,
                team: Bool = false) {
        self.runner = RunnerAttentionRunner(runner)
        self.workspaces = workspaces.map { RunnerAttentionWorkspace($0, runnerID: runner.id) }
        self.nowMs = nowMs
        self.latestVersion = latestVersion
        self.managed = managed
        self.team = team || runner.assignedTo != nil
        self.anothersMachine = runner.assignedTo != nil && !TeamMachines.isReaders(runner)
    }
}

/// Most severe first — the order items come out in.
public enum RunnerAttentionKind: String, Codable, Equatable, Sendable {
    case offline
    case noCliSignedIn
    case engineSignedOut
    case claudeRegionUnsupported
    case checkoutStuck
    case quotaNearLimit
    case diskLow
    case cannotSelfUpdate
    case engineNotUpdating
}

public enum RunnerAttentionTone: String, Codable, Equatable, Sendable {
    case bad
    case warn
    case idle
}

public enum RunnerAttentionActionKind: String, Codable, Equatable, Sendable {
    case signIn
    case repair
    case setReserve
    case copyCommand
    case updateEngines
    /// POST /runners/:id/self-update — Update Runner Now.
    case updateRunner
    /// POST /runners/:id/region-check — Check again (docs/claude-region-check-contract.md §7).
    case checkRegion
}

public struct RunnerAttentionAction: Equatable, Sendable {
    public let kind: RunnerAttentionActionKind
    public let engine: String?
    /// repair: POST /workspaces/:id/repo-cleanup for any workspace in the stuck checkout.
    public let workspaceId: String?
    /// copyCommand: what goes on the clipboard.
    public let command: String?
}

public struct RunnerAttentionItem: Equatable, Sendable {
    public let kind: RunnerAttentionKind
    public let tone: RunnerAttentionTone
    /// The list's third line (two at most, joined) — and the web card's.
    public let short: String
    public let title: String
    public let detail: String
    public let action: RunnerAttentionAction?
    /// The facts the sentence was made from, for the client to format or act on. ISO times:
    /// offline `lastSeenAt`, quota `resetsAt`.
    public let params: [String: JSONValue]
}

public struct RunnerDisk: Codable, Equatable, Sendable {
    public let freeBytes: Int64
    public let totalBytes: Int64
    /// Rounded to a whole percent.
    public let usedPercent: Int
}

public struct RunnerKeepFreeTier: Equatable, Sendable {
    public let mb: Int?
    public let label: String
}

/// runnerEngines.ts `updateNoteOf`'s answer: a quiet footnote, or a warning only a person can act on.
public struct RunnerEngineUpdateNote: Equatable, Sendable {
    public enum Tone: String, Equatable, Sendable { case quiet, warn }
    public let tone: Tone
    public let text: String
}

public enum RunnerAttention {
    /// A runner heartbeats every 30s; three missed beats is offline (the server's own window).
    public static let RUNNER_OFFLINE_AFTER_MS: Int64 = 90_000

    /// Keep Free's choices: what PATCH /runners/:id sends as minFreeDiskMb, and what the picker says.
    public static func keepFreeTiers(_ l10n: OrbitL10n = OrbitL10n(.en)) -> [RunnerKeepFreeTier] {
        [
            RunnerKeepFreeTier(mb: nil, label: RunnerPageCopy.keepFreeOff(l10n)),
            RunnerKeepFreeTier(mb: 10_240, label: RunnerPageCopy.keepFree10Gb(l10n)),
            RunnerKeepFreeTier(mb: 20_480, label: RunnerPageCopy.keepFree20Gb(l10n)),
            RunnerKeepFreeTier(mb: 51_200, label: RunnerPageCopy.keepFree50Gb(l10n)),
        ]
    }
    public static var KEEP_FREE_TIERS: [RunnerKeepFreeTier] { keepFreeTiers() }

    private static let minute: Int64 = 60_000
    private static let hour = 60 * minute
    private static let day = 24 * hour
    private static let mib: Int64 = 1_024 * 1_024
    private static let gib = 1_024 * mib
    /// How long an engine may go without a successful update before that becomes the row's problem.
    private static let staleUpdateMs = 7 * day

    /// Every engine a runner reports on, in the order its page lists them, with the CLI's own name
    /// (runnerEngines.ts `ENGINE_CLI_NAME`).
    private static let reportedEngines: [(engine: String, cliName: String)] = [
        ("claude", LoginEngine.claude.displayName),
        ("codex", LoginEngine.codex.displayName),
        ("kimi", LoginEngine.kimi.displayName),
        ("opencode", "OpenCode"),
        ("antigravity", "Antigravity CLI"),
        ("dsh", "DeepSeek Harness"),
        // Only ever reported by a runner that knows it, which is when the web draws it too.
        (CursorRuntime.engine, CursorRuntime.name),
        ("grok", LoginEngine.grok.displayName),
        ("pi", ProviderEngines.cliName("pi")),
    ]

    /// The login a built-in engine runs on, as a sign-in or a quota sentence names it.
    private static func loginName(_ engine: LoginEngine, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch engine {
        case .claude: return RunnerPageCopy.loginClaude(l10n)
        case .codex: return RunnerPageCopy.loginCodex(l10n)
        case .kimi: return RunnerPageCopy.loginKimi(l10n)
        case .antigravity: return "Antigravity"
        case .cursor: return CursorRuntime.name
        case .grok: return LoginEngine.grok.displayName
        }
    }

    /// The RunnerRepoHealth states that block every merge into the checkout, and what it is stuck
    /// in. `dirty` is not one: a stray edit still lets merges fast-forward around it.
    private static let stuckIn: [String: String] = [
        "unmerged": OrbitL10n.Settings.runnerGitConflict,
        "merge": OrbitL10n.Settings.runnerGitMerge,
        "rebase": OrbitL10n.Settings.runnerGitRebase,
        "cherry-pick": OrbitL10n.Settings.runnerGitCherryPick,
        "revert": OrbitL10n.Settings.runnerGitRevert,
    ]

    /// Claude's windows by `PlanUsageRow.key`.
    private static let claudeWindows: [String: String] = [
        "fiveHour": OrbitL10n.Settings.runnerQuotaFiveHour,
        "sevenDay": OrbitL10n.Settings.runnerQuotaWeekly,
        "sevenDayOpus": OrbitL10n.Settings.runnerQuotaWeeklyOpus,
        "sevenDaySonnet": OrbitL10n.Settings.runnerQuotaWeeklySonnet,
    ]

    /// Codex-shaped windows by the label `PlanUsageSnapshot.rows` derives from their length (a
    /// bucket other than Codex's own puts its name in front, hence the suffix match).
    private static let codexWindows: [(label: String, window: String)] = [
        ("5h limit", OrbitL10n.Settings.runnerQuotaFiveHour),
        ("Daily limit", OrbitL10n.Settings.runnerQuotaDaily),
        ("Weekly limit", OrbitL10n.Settings.runnerQuotaWeekly),
        ("Monthly limit", OrbitL10n.Settings.runnerQuotaMonthly),
        ("Annual limit", OrbitL10n.Settings.runnerQuotaAnnual),
    ]

    // MARK: version

    private static func versionParts(_ version: String) -> [Int] {
        var value = version.trimmingCharacters(in: .whitespacesAndNewlines)
        if value.first == "v" || value.first == "V" { value.removeFirst() }
        return value.components(separatedBy: ".").map { part in
            guard !part.isEmpty, part.allSatisfy({ $0.isASCII && $0.isNumber }) else { return 0 }
            return Int(part) ?? 0
        }
    }

    /// Orders runner versions segment by segment as numbers — 0.1.197 is after 0.1.155, and 0.1.100
    /// after 0.1.99 — the way the runner's own updater decides a release is newer (selfupdate.go
    /// isNewer). A segment that isn't a number counts as 0 there too. -1, 0 or 1.
    public static func compareRunnerVersions(_ a: String, _ b: String) -> Int {
        let x = versionParts(a)
        let y = versionParts(b)
        for index in 0..<max(x.count, y.count) {
            let difference = (index < x.count ? x[index] : 0) - (index < y.count ? y[index] : 0)
            if difference != 0 { return difference < 0 ? -1 : 1 }
        }
        return 0
    }

    /// The newest runner release anyone can see: what <origin>/dl/version.json publishes
    /// (`APIClient.runnerReleaseVersion`, nil when it could not be read) or what any of this
    /// account's runners reports running, whichever is newer.
    public static func latestRunnerVersion(_ published: String?, runners: [Runner]) -> String? {
        latestRunnerVersion(published, versions: runners.map(\.version))
    }

    public static func latestRunnerVersion(_ published: String?, versions: [String?]) -> String? {
        var latest: String?
        for candidate in [published] + versions {
            guard let version = candidate?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !version.isEmpty else { continue }
            if let current = latest, compareRunnerVersions(version, current) <= 0 { continue }
            latest = version
        }
        return latest
    }

    // MARK: disk

    /// The runner's tightest filesystem. Its workspaces each report the filesystem their workDir
    /// sits on, several usually the same one, so readings are de-duplicated by (free, total) and the
    /// one with the least free space wins: it is the one that fills first. Nil when no workspace
    /// has a reading.
    public static func runnerDisk(_ workspaces: [RunnerAttentionWorkspace]) -> RunnerDisk? {
        var seen = Set<String>()
        var tightest: RunnerDisk?
        for workspace in workspaces {
            guard let free = workspace.workDirFreeBytes, free >= 0,
                  let total = workspace.workDirTotalBytes, total > 0 else { continue }
            guard seen.insert("\(free)/\(total)").inserted else { continue }
            if let tightest, tightest.freeBytes <= free { continue }
            let used = ((Double(total) - Double(free)) / Double(total) * 100).rounded()
            tightest = RunnerDisk(freeBytes: free, totalBytes: total,
                                  usedPercent: min(100, max(0, Int(used))))
        }
        return tightest
    }

    public static func runnerDisk(_ workspaces: [Agent]) -> RunnerDisk? {
        runnerDisk(workspaces, forRunner: nil)
    }

    public static func runnerDisk(_ workspaces: [Agent], forRunner runnerID: String?) -> RunnerDisk? {
        runnerDisk(workspaces.map { RunnerAttentionWorkspace($0, runnerID: runnerID) })
    }

    /// Bytes in GB the way `df -h` counts them (1024³): whole from 10 GB up, one decimal below.
    public static func formatDiskGb(_ bytes: Int64) -> String {
        let gb = Double(bytes) / Double(gib)
        if gb >= 10 { return String(Int(gb.rounded())) }
        let tenths = Int((gb * 10).rounded())
        if tenths >= 100 { return "10" }
        return "\(tenths / 10).\(tenths % 10)"
    }

    /// What Keep Free shows for a floor: a tier's own name, or a value set elsewhere as it is.
    public static func keepFreeLabel(_ minFreeDiskMb: Int?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let mb = minFreeDiskMb.flatMap { $0 > 0 ? $0 : nil }
        if let tier = keepFreeTiers(l10n).first(where: { $0.mb == mb }) { return tier.label }
        return RunnerPageCopy.runnerGb(amount: formatDiskGb(Int64(mb ?? 0) * mib), l10n: l10n)
    }

    // MARK: time and engine updates (runnerEngines.ts)

    /// An ISO time as epoch milliseconds, the way `Date.parse` reads the server's timestamps.
    private static func epochMs(_ iso: String?) -> Int64? {
        guard let iso, let date = RelativeTime.parse(iso) else { return nil }
        return Int64((date.timeIntervalSince1970 * 1_000).rounded())
    }

    /// `just now`, `5m ago`, `3h ago`, `14d ago` — runnerEngines.ts `ago`, not `RelativeTime.ago`.
    public static func ago(_ iso: String, nowMs: Int64, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let then = epochMs(iso) else { return l10n.t(OrbitL10n.Settings.deepseekAgoJustNow) }
        let difference = nowMs - then
        if difference < minute { return l10n.t(OrbitL10n.Settings.deepseekAgoJustNow) }
        if difference < hour { return l10n.t(OrbitL10n.Projects.runnerMinutesAgoShort, ["count": .text("\(difference / minute)")]) }
        if difference < day { return l10n.t(OrbitL10n.Projects.runnerHoursAgoShort, ["count": .text("\(difference / hour)")]) }
        return l10n.t(OrbitL10n.Projects.runnerDaysAgoShort, ["count": .text("\(difference / day)")])
    }

    /// What an engine row says about being kept current. `warn` means this machine has actually
    /// drifted and only a person can say why; everything routine stays `quiet`.
    /// `pinned` is an engine Orbit keeps on one build rather than the newest (Cursor CLI, whose version a
    /// runner release moves): its routine note says so, since "checked" alone would read as "and it is
    /// the latest" (web `updateNoteOf`).
    /// `dismissed` is the release this engine's warning was dismissed against on the runner
    /// (`Runner.engineUpdateDismissals`): while it is still `update.latest` the warning goes quiet, with
    /// the drift kept on the version line (`13d behind 0.169.0 · warning dismissed`); a newer latest no
    /// longer matches, and warns again.
    public static func updateNoteOf(_ update: RunnerEngineUpdate?, nowMs: Int64,
                                    pinned: Bool = false, dismissed: String? = nil,
                                    l10n: OrbitL10n = OrbitL10n(.en)) -> RunnerEngineUpdateNote? {
        let note = undismissedUpdateNoteOf(update, nowMs: nowMs, pinned: pinned, l10n: l10n)
        if let note, note.tone == .warn, let dismissed, !dismissed.isEmpty, update?.latest == dismissed {
            return RunnerEngineUpdateNote(tone: .quiet,
                                          text: note.text + l10n.t(OrbitL10n.Settings.runnerEngineUpdateWarningDismissed))
        }
        return note
    }

    /// What the version line adds after the drift once its warning is dismissed.
    public static var ENGINE_UPDATE_WARNING_DISMISSED: String { OrbitL10n(.en).t(OrbitL10n.Settings.runnerEngineUpdateWarningDismissed) }

    private static func undismissedUpdateNoteOf(_ update: RunnerEngineUpdate?, nowMs: Int64,
                                                pinned: Bool, l10n: OrbitL10n) -> RunnerEngineUpdateNote? {
        guard let update else { return nil }
        if update.broken == true {
            return RunnerEngineUpdateNote(tone: .warn, text: l10n.t(OrbitL10n.Projects.runnerEngineBroken))
        }
        if update.status == "skipped" {
            return RunnerEngineUpdateNote(tone: .quiet, text: l10n.t(OrbitL10n.Projects.runnerEngineNotAutoUpdated))
        }
        let latest = update.latest.flatMap { $0.isEmpty ? nil : $0 }
        // Drift decides first: it is the one reading taken on the binary itself.
        if let behindSince = epochMs(update.behindSince) {
            let behind = nowMs - behindSince
            if behind > staleUpdateMs {
                let days = max(1, Int(floor(Double(behind) / Double(day))))
                return RunnerEngineUpdateNote(tone: .warn, text: latest.map {
                    l10n.t(OrbitL10n.Projects.runnerEngineDaysBehindVersion, ["days": .text("\(days)"), "version": .text($0)])
                } ?? l10n.t(OrbitL10n.Projects.runnerEngineDaysBehind, ["days": .text("\(days)")]))
            }
            let text: String
            if update.status == "failed" {
                text = l10n.t(OrbitL10n.Projects.runnerEngineUpdateRetrying)
            } else if let latest {
                text = RunnerPageCopy.runnerVersionUpdatingTo(version: latest, l10n: l10n)
            } else {
                text = l10n.t(OrbitL10n.Projects.runnerEngineUpdatePending)
            }
            return RunnerEngineUpdateNote(tone: .quiet, text: text)
        }
        let lastOk = epochMs(update.okAt)
        if let lastOk, nowMs - lastOk <= staleUpdateMs {
            if update.status == "failed" {
                return RunnerEngineUpdateNote(tone: .quiet,
                                              text: l10n.t(OrbitL10n.Projects.runnerEngineUpdateRetrying))
            }
            let key = update.status == "checked"
                ? (pinned ? OrbitL10n.Projects.runnerEnginePinnedCheckedAgo : OrbitL10n.Projects.runnerEngineCheckedAgo)
                : (pinned ? OrbitL10n.Projects.runnerEnginePinnedUpdatedAgo : OrbitL10n.Projects.runnerEngineUpdatedAgo)
            return RunnerEngineUpdateNote(tone: .quiet,
                                          text: l10n.t(key, ["ago": .text(ago(update.at ?? "", nowMs: nowMs, l10n: l10n))]))
        }
        // Nothing has landed in a week and no drift is being measured.
        guard let lastOk else { return RunnerEngineUpdateNote(tone: .warn, text: l10n.t(OrbitL10n.Projects.runnerEngineNeverUpdated)) }
        return RunnerEngineUpdateNote(tone: .warn, text: l10n.t(OrbitL10n.Projects.runnerEngineNotUpdatedIn,
                                                                ["days": .text("\(max(1, (nowMs - lastOk) / day))")]))
    }

    // MARK: offline

    /// Offline once its heartbeat is more than 90s old, or when the server already says so.
    public static func runnerIsOffline(_ runner: RunnerAttentionRunner, nowMs: Int64) -> Bool {
        if runner.online == false { return true }
        guard let seen = epochMs(runner.lastHeartbeatAt) else { return runner.online != true }
        return nowMs - seen > RUNNER_OFFLINE_AFTER_MS
    }

    public static func runnerIsOffline(_ runner: Runner, nowMs: Int64) -> Bool {
        runnerIsOffline(RunnerAttentionRunner(runner), nowMs: nowMs)
    }

    private static func offlineFor(_ ms: Int64, l10n: OrbitL10n) -> String {
        if ms >= day {
            let days = Int(ms / day)
            return RunnerPageCopy.attentionOfflineFor(
                count: days, unit: days == 1 ? RunnerPageCopy.unitDay(l10n) : RunnerPageCopy.unitDays(l10n), l10n: l10n)
        }
        if ms >= hour {
            let hours = Int(ms / hour)
            return RunnerPageCopy.attentionOfflineFor(
                count: hours, unit: hours == 1 ? RunnerPageCopy.unitHour(l10n) : RunnerPageCopy.unitHours(l10n), l10n: l10n)
        }
        let minutes = max(1, Int(ms / minute))
        return RunnerPageCopy.attentionOfflineFor(
            count: minutes,
            unit: minutes == 1 ? RunnerPageCopy.unitMinute(l10n) : RunnerPageCopy.unitMinutes(l10n), l10n: l10n)
    }

    private static func offlineItem(_ runner: RunnerAttentionRunner, nowMs: Int64, l10n: OrbitL10n) -> RunnerAttentionItem {
        let sessions = runner.activeSessions ?? 0
        let waiting = sessions == 1
            ? RunnerPageCopy.attentionOfflineOneSessionWaits(l10n)
            : sessions > 1 ? RunnerPageCopy.attentionOfflineSessionsWait(count: sessions, l10n: l10n) : nil
        return RunnerAttentionItem(
            kind: .offline, tone: .idle, short: RunnerPageCopy.offline(l10n),
            title: epochMs(runner.lastHeartbeatAt).map { offlineFor(max(0, nowMs - $0), l10n: l10n) }
                ?? RunnerPageCopy.attentionNeverCheckedIn(l10n),
            detail: waiting.map { "\($0) \(RunnerPageCopy.attentionOfflineWake(l10n))" }
                ?? RunnerPageCopy.attentionOfflineWake(l10n),
            action: nil,
            params: [
                "lastSeenAt": runner.lastHeartbeatAt.map(JSONValue.string) ?? .null,
                "sessions": .int(sessions),
            ])
    }

    // MARK: the rules

    /// `a`, `a and b`, `a and 2 more`.
    private static func namesPhrase(_ names: [String], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if names.count == 2 { return RunnerPageCopy.runnerNamesTwo(first: names[0], second: names[1], l10n: l10n) }
        if names.count > 2 { return RunnerPageCopy.runnerNamesMore(first: names[0], others: names.count - 1, l10n: l10n) }
        return names.first ?? ""
    }

    /// The workspaces whose sessions run on this engine's own sign-in on this machine: the engine is
    /// theirs and so is its credential. One that runs the engine on a key (Claude Code on a DeepSeek key)
    /// does not depend on the sign-in at all (web's `workspacesOn`).
    private static func workspacesOn(_ workspaces: [RunnerAttentionWorkspace], _ engine: LoginEngine) -> [String] {
        workspaces
            .filter { $0.lastProvider == engine.rawValue && ($0.lastEngine ?? engine.rawValue) == engine.rawValue }
            .map(\.name)
    }

    /// A workspace whose sessions run on a key or a pool of the account's: a credential that needs no
    /// sign-in on this machine. A lastProvider that is a login engine is that engine's sign-in here, and
    /// none (nil, blank) says nothing either way (web's `runsOnKeyOrPool`).
    private static func runsOnKeyOrPool(_ workspace: RunnerAttentionWorkspace) -> Bool {
        guard let provider = workspace.lastProvider?.trimmingCharacters(in: .whitespacesAndNewlines),
              !provider.isEmpty else { return false }
        return LoginEngine(rawValue: provider) == nil
    }

    /// Whether the runner's last report says this engine's login answers yes: Default's own answer, or
    /// one of the engine's other accounts'. A CLI that keeps accounts runs a session on one of them
    /// while Default is signed out, so Default's "no" alone is not the engine being signed out (web's
    /// `engineSignedIn`).
    private static func engineSignedIn(_ health: RunnerEngineHealth?) -> Bool {
        guard let health else { return false }
        return health.auth != "no" || (health.accounts ?? []).contains { $0.auth == "yes" }
    }

    /// The login CLIs installed on this machine, in `LoginEngine` order, when not one of them — nor any
    /// account of one — is signed in and no workspace here runs on a key or a pool instead — then nothing
    /// can run on it, whether or not it has a workspace yet (web's `noCliSignedIn`). Nil when one is
    /// signed in or its sign-in is unknown, when none is installed, and when a workspace runs on a key:
    /// that machine runs without any sign-in, so a signed-out login is news only to the workspaces on it
    /// (`signedOutItems`). Settings counts the machine by the same answer (`MachinesAndModels.attention`).
    ///
    /// A signed-out Claude Code on a machine blocked for the Claude region (`region`) is no CLI to sign
    /// in: Orbit won't start a Claude sign-in there, and the region's own item says why.
    public static func noCliSignedIn(engines: [RunnerEngineHealth]?,
                                     workspaces: [RunnerAttentionWorkspace],
                                     region: RunnerRegionView? = nil) -> [LoginEngine]? {
        let health = { (engine: LoginEngine) in engines?.first(where: { $0.engine == engine.rawValue }) }
        let installed = LoginEngine.allCases.filter {
            health($0)?.installed == true && !($0 == .claude && health($0)?.auth == "no" && region?.blocked == true)
        }
        guard !installed.isEmpty, !installed.contains(where: { engineSignedIn(health($0)) }),
              !workspaces.contains(where: runsOnKeyOrPool) else { return nil }
        return installed
    }

    public static func noCliSignedIn(_ runner: Runner, workspaces: [Agent]) -> [LoginEngine]? {
        noCliSignedIn(engines: runner.engines, workspaces: workspaces.map { RunnerAttentionWorkspace($0, runnerID: runner.id) },
                      region: runner.region)
    }

    /// What a machine `noCliSignedIn` names is told: nothing runs until one is, and every CLI it has, by
    /// its own name.
    public static func noCliSignedInDetail(_ engines: [LoginEngine], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let names = engines.map(\.displayName)
        let last = names.last ?? ""
        guard names.count > 1 else { return RunnerPageCopy.attentionNoCliSignedInDetail(cli: last, l10n: l10n) }
        let all = RunnerPageCopy.runnerNamesTwo(
            first: names.dropLast().joined(separator: RunnerPageCopy.namesComma(l10n)), second: last, l10n: l10n)
        return RunnerPageCopy.attentionNoCliSignedInDetailMany(clis: all, l10n: l10n)
    }

    /// The reader's own words when a team runner has none of their sign-ins.
    public static let teamNotSignedIn = "You're not signed in here"
    public static let teamNotSignedInDetail = "Your sessions can't run on a subscription here until you sign in."

    /// One item for the machine `noCliSignedIn` names, listing every CLI it has and signing in the first.
    private static func noCliSignedInItem(_ engines: [LoginEngine], l10n: OrbitL10n, team: Bool = false) -> RunnerAttentionItem {
        let installed = noCliSignedInDetail(engines, l10n: l10n)
        let names = engines.map(\.displayName)
        let listed = names.count == 1 ? "\(names[0]) is installed here."
            : "\(RunnerPageCopy.runnerNamesTwo(first: names.dropLast().joined(separator: ", "), second: names.last ?? "", l10n: OrbitL10n(.en))) are installed here."
        return RunnerAttentionItem(
            kind: .noCliSignedIn, tone: .bad,
            short: team ? teamNotSignedIn : RunnerPageCopy.attentionNoCliSignedInShort(l10n),
            title: team ? teamNotSignedIn : RunnerPageCopy.attentionNoCliSignedIn(l10n),
            detail: team ? "\(teamNotSignedInDetail) \(listed)" : installed,
            action: RunnerAttentionAction(kind: .signIn, engine: engines.first?.rawValue,
                                          workspaceId: nil, command: nil),
            params: ["engines": .array(engines.map { .string($0.rawValue) })])
    }

    private static func signedOutItems(_ runner: RunnerAttentionRunner,
                                       _ workspaces: [RunnerAttentionWorkspace], l10n: OrbitL10n) -> [RunnerAttentionItem] {
        LoginEngine.allCases.compactMap { engine in
            guard let health = runner.engines?.first(where: { $0.engine == engine.rawValue }),
                  health.installed == true, !engineSignedIn(health) else { return nil }
            if engine == .claude && runner.region?.blocked == true { return nil }
            let users = workspacesOn(workspaces, engine)
            guard !users.isEmpty else { return nil }
            let name = loginName(engine, l10n: l10n)
            return RunnerAttentionItem(
                kind: .engineSignedOut, tone: .bad,
                short: RunnerPageCopy.attentionSignedOutShort(engine: name, l10n: l10n),
                title: RunnerPageCopy.attentionSignedOutTitle(engine: name, l10n: l10n),
                detail: users.count == 1
                    ? RunnerPageCopy.attentionSignedOutDetail(workspace: users[0], engine: name, l10n: l10n)
                    : RunnerPageCopy.attentionSignedOutDetailMany(workspaces: namesPhrase(users, l10n: l10n), engine: name, l10n: l10n),
                action: RunnerAttentionAction(kind: .signIn, engine: engine.rawValue,
                                              workspaceId: nil, command: nil),
                params: ["engine": .string(engine.rawValue), "workspaces": .array(users.map(JSONValue.string))])
        }
    }

    /// Claude Code can't use Anthropic here: the place, and when it was checked, for Check again.
    private static func claudeRegionItem(_ runner: RunnerAttentionRunner, l10n: OrbitL10n) -> RunnerAttentionItem? {
        guard let region = runner.region, region.blocked else { return nil }
        let name = region.name ?? ""
        return RunnerAttentionItem(
            kind: .claudeRegionUnsupported, tone: .warn,
            short: ClaudeRegionCopy.attention(l10n),
            title: ClaudeRegionCopy.attention(l10n),
            detail: ClaudeRegionCopy.claudeRegionAttentionDetail(region: name, l10n: l10n),
            action: RunnerAttentionAction(kind: .checkRegion, engine: nil, workspaceId: nil, command: nil),
            params: [
                "country": region.country.map(JSONValue.string) ?? .null,
                "regionCode": region.regionCode.map(JSONValue.string) ?? .null,
                "region": .string(name),
                "checkedAt": region.checkedAt.map(JSONValue.string) ?? .null,
            ])
    }

    /// One item per stuck checkout, however many workspaces work in it, named after the first.
    private static func checkoutItems(_ workspaces: [RunnerAttentionWorkspace], l10n: OrbitL10n) -> [RunnerAttentionItem] {
        var roots: [String] = []
        var byRoot: [String: [RunnerAttentionWorkspace]] = [:]
        for workspace in workspaces {
            guard let state = workspace.repoHealth?.state, stuckIn[state] != nil else { continue }
            let root = workspace.repoHealth?.root.flatMap { $0.isEmpty ? nil : $0 } ?? workspace.id
            if byRoot[root] == nil { roots.append(root) }
            byRoot[root, default: []].append(workspace)
        }
        return roots.compactMap { root in
            guard let stuck = byRoot[root], let first = stuck.first, let health = first.repoHealth,
                  let state = health.state, let operationKey = stuckIn[state] else { return nil }
            let operation = l10n.t(operationKey)
            let summary = RunnerPageCopy.attentionCheckoutStuck(workspace: first.name, operation: operation, l10n: l10n)
            return RunnerAttentionItem(
                kind: .checkoutStuck, tone: .bad, short: summary, title: summary,
                detail: RunnerPageCopy.attentionCheckoutDetail(l10n),
                action: RunnerAttentionAction(kind: .repair, engine: nil, workspaceId: first.id, command: nil),
                params: [
                    "workspaceId": .string(first.id),
                    "workspaces": .array(stuck.map { .string($0.name) }),
                    "root": .string(root),
                    "state": .string(state),
                    "branch": health.branch.map(JSONValue.string) ?? .null,
                ])
        }
    }

    /// Antigravity's buckets by the label `PlanUsageSnapshot.rows` gives the window agy names for each.
    private static let antigravityWindows: [String: String] = [
        "5-hour": OrbitL10n.Settings.runnerQuotaFiveHour,
        "Weekly": OrbitL10n.Settings.runnerQuotaWeekly,
    ]

    /// The model group an Antigravity bucket belongs to, from its id (`<group>-<window>`).
    private static func antigravityBucketGroup(id: String, window: String) -> String {
        let lower = id.lowercased()
        let suffix = "-" + window.lowercased()
        return lower.hasSuffix(suffix) ? String(lower.dropLast(suffix.count)) : lower
    }

    /// The model group of an Antigravity `PlanUsageRow`.
    private static func antigravityRowGroup(_ row: PlanUsageRow) -> String {
        let win: String
        if row.label == "Weekly" {
            win = "weekly"
        } else if row.label == "5-hour" {
            win = "5h"
        } else {
            win = row.label
        }
        return antigravityBucketGroup(id: row.key, window: win)
    }

    /// What a quota sentence calls an Antigravity bucket group (shared `antigravityGroupName`).
    private static func antigravityGroupName(_ group: String, l10n: OrbitL10n) -> String {
        if group == "gemini" { return "Gemini" }
        if group == "3p" { return l10n.t(OrbitL10n.Projects.runnerQuotaThirdParty) }
        return group
    }

    /// Strict Antigravity bucket matching for a model (shared `antigravitySpentBuckets`): empty
    /// when no bucket for that model's group was reported.
    static func antigravitySpentBuckets(_ buckets: [PlanUsageBucket], model: String) -> [PlanUsageBucket] {
        let name = model.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !name.isEmpty else { return buckets }
        let family = name.hasPrefix("gemini-") ? "gemini" : "3p"
        let words = Set(name.split(separator: "-").map(String.init))
        let own = buckets.filter { bucket in
            let group = antigravityBucketGroup(id: bucket.id, window: bucket.window)
            return group.hasPrefix(family + "-")
                && group.dropFirst(family.count + 1).split(separator: "-").contains { words.contains(String($0)) }
        }
        if !own.isEmpty { return own }
        return buckets.filter { antigravityBucketGroup(id: $0.id, window: $0.window) == family }
    }

    private static func quotaWindow(_ row: PlanUsageRow, engine: LoginEngine? = nil, l10n: OrbitL10n) -> String {
        if let claude = claudeWindows[row.key] { return l10n.t(claude) }
        // An Antigravity bucket belongs to a model group (`gemini`, `3p`, …), never the whole engine.
        if engine == .antigravity || antigravityWindows[row.label] != nil {
            let base = l10n.t(antigravityWindows[row.label] ?? OrbitL10n.Settings.runnerQuotaOther)
            let groupName = antigravityGroupName(antigravityRowGroup(row), l10n: l10n)
            return groupName.isEmpty ? base : "\(groupName) \(base)"
        }
        return l10n.t(codexWindows.first { row.label.hasSuffix($0.label) }?.window ?? OrbitL10n.Settings.runnerQuotaOther)
    }

    /// How much of a window is used, whichever way its row counts it, as a quota sentence says it ("at
    /// 96%"): a row that says what is left (`PlanUsageRow.remaining`), read as used, would rank the
    /// window with the most room fullest.
    private static func usedPercent(_ row: PlanUsageRow) -> Int {
        row.remaining ? 100 - row.percent : row.percent
    }

    private static func quotaAttentionItem(_ engine: LoginEngine, _ fullest: PlanUsageRow,
                                           _ users: [String], l10n: OrbitL10n) -> RunnerAttentionItem {
        let name = loginName(engine, l10n: l10n)
        let window = quotaWindow(fullest, engine: engine, l10n: l10n)
        let percent = usedPercent(fullest)
        return RunnerAttentionItem(
            kind: .quotaNearLimit, tone: .warn,
            short: RunnerPageCopy.attentionQuotaShort(engine: name, window: window, percent: percent, l10n: l10n),
            title: RunnerPageCopy.attentionQuotaTitle(engine: name, window: window, percent: percent, l10n: l10n),
            detail: users.count == 1
                ? RunnerPageCopy.attentionQuotaDetail(workspace: users[0], engine: name, l10n: l10n)
                : RunnerPageCopy.attentionQuotaDetailMany(workspaces: namesPhrase(users, l10n: l10n), engine: name, l10n: l10n),
            action: nil,
            params: [
                "engine": .string(engine.rawValue),
                "window": .string(window),
                "percent": .int(percent),
                "resetsAt": fullest.window.resetsAt.map(JSONValue.string) ?? .null,
                "workspaces": .array(users.map(JSONValue.string)),
            ])
    }

    /// Antigravity reports independent per-model-group buckets (`gemini`, `3p`, …), never an account
    /// total: evaluate each group independently across all candidate accounts and scope workspaces
    /// with a `lastModel` strictly to the buckets that model spends.
    private static func antigravityQuotaItems(_ snapshots: [PlanUsageSnapshot?],
                                              _ engineWorkspaces: [RunnerAttentionWorkspace],
                                              nowMs: Int64, l10n: OrbitL10n) -> [RunnerAttentionItem] {
        guard !snapshots.isEmpty else { return [] }
        var valid: [PlanUsageSnapshot] = []
        for snapshot in snapshots {
            guard let snapshot else { return [] }
            valid.append(snapshot)
        }
        func roomiestNear(_ selectBuckets: (PlanUsageSnapshot) -> [PlanUsageBucket]) -> PlanUsageRow? {
            var fullest: PlanUsageRow?
            for snapshot in valid {
                let scoped = PlanUsageSnapshot(provider: "antigravity", buckets: selectBuckets(snapshot))
                let near = scoped.rows.filter {
                    $0.nearLimit && !(epochMs($0.window.resetsAt).map { $0 <= nowMs } ?? false)
                }
                guard var accountFullest = near.first else { return nil }
                for row in near.dropFirst() where usedPercent(row) > usedPercent(accountFullest) { accountFullest = row }
                if fullest.map({ usedPercent(accountFullest) < usedPercent($0) }) ?? true { fullest = accountFullest }
            }
            return fullest
        }
        var allGroups: [String] = []
        for snapshot in valid {
            for bucket in snapshot.buckets ?? [] {
                let group = antigravityBucketGroup(id: bucket.id, window: bucket.window)
                if !allGroups.contains(group) { allGroups.append(group) }
            }
        }
        var fullestByGroup: [String: PlanUsageRow] = [:]
        var usersByGroup: [String: [String]] = [:]
        func record(_ group: String, _ row: PlanUsageRow, _ workspaceName: String) {
            if fullestByGroup[group] == nil {
                fullestByGroup[group] = row
                usersByGroup[group] = [workspaceName]
            } else if !(usersByGroup[group]?.contains(workspaceName) ?? false) {
                usersByGroup[group, default: []].append(workspaceName)
            }
        }
        for ws in engineWorkspaces {
            let model = (ws.lastModel ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if !model.isEmpty {
                if let row = roomiestNear({ antigravitySpentBuckets($0.buckets ?? [], model: model) }) {
                    record(antigravityRowGroup(row), row, ws.name)
                }
            } else {
                for group in allGroups {
                    let row = roomiestNear { snapshot in
                        (snapshot.buckets ?? []).filter { antigravityBucketGroup(id: $0.id, window: $0.window) == group }
                    }
                    if let row { record(group, row, ws.name) }
                }
            }
        }
        return allGroups.compactMap { group in
            guard let row = fullestByGroup[group], let users = usersByGroup[group], !users.isEmpty else { return nil }
            return quotaAttentionItem(.antigravity, row, users, l10n: l10n)
        }
    }

    /// Warn only when every candidate account is near its limit. Show the fullest window of the
    /// account with the most room; an unread account cannot establish an engine-wide shortage — and
    /// neither can an Antigravity Default that runs on the machine's Gemini key
    /// (`RunnerPageFormat.runsOnEnvKey`), which has no quota to run out of.
    private static func quotaItems(_ runner: RunnerAttentionRunner,
                                   _ workspaces: [RunnerAttentionWorkspace], nowMs: Int64,
                                   l10n: OrbitL10n) -> [RunnerAttentionItem] {
        LoginEngine.allCases.flatMap { engine -> [RunnerAttentionItem] in
            let engineWorkspaces = workspaces.filter {
                $0.lastProvider == engine.rawValue && ($0.lastEngine ?? engine.rawValue) == engine.rawValue
            }
            let users = engineWorkspaces.map(\.name)
            guard !users.isEmpty else { return [] }
            // No Anthropic account runs on a machine blocked for the region, nor is its usage read there.
            if engine == .claude && runner.region?.blocked == true { return [] }
            // Antigravity's quota travels with its engine's health, not in the runner's plan usage.
            let usage = CodexAccounts.usage(engine.rawValue, planUsage: runner.planUsage, engines: runner.engines)
            let health = runner.engines?.first(where: { $0.engine == engine.rawValue })
            let snapshots: [PlanUsageSnapshot?]
            if RunnerPageFormat.keepsAccounts(engine.rawValue), let health, let accounts = health.accounts,
               !accounts.isEmpty {
                let onKey = { (account: RunnerEngineAccount) in
                    RunnerPageFormat.runsOnEnvKey(health, account: account.id, auth: account.auth)
                }
                snapshots = accounts.filter { $0.auth != "no" || onKey($0) }.map {
                    onKey($0) ? nil : CodexAccounts.snapshot(usage, account: $0.id)
                }
            } else {
                snapshots = [usage]
            }
            if engine == .antigravity {
                return antigravityQuotaItems(snapshots, engineWorkspaces, nowMs: nowMs, l10n: l10n)
            }
            var fullest: PlanUsageRow?
            for snapshot in snapshots {
                let near = snapshot?.rows.filter {
                    $0.nearLimit && !(epochMs($0.window.resetsAt).map { $0 <= nowMs } ?? false)
                } ?? []
                // The first of the fullest, as the web's reduce keeps it.
                guard var accountFullest = near.first else { return [] }
                for row in near.dropFirst() where usedPercent(row) > usedPercent(accountFullest) { accountFullest = row }
                if fullest.map({ usedPercent(accountFullest) < usedPercent($0) }) ?? true { fullest = accountFullest }
            }
            guard let fullest else { return [] }
            return [quotaAttentionItem(engine, fullest, users, l10n: l10n)]
        }
    }

    /// Below Keep Free when one is set — the floor the auto-run sweep stops sending task runs at
    /// (tasks.service diskBelowFloor, MB = 1024²). With none set, under 10% of the disk free.
    private static func diskItem(_ runner: RunnerAttentionRunner,
                                 _ workspaces: [RunnerAttentionWorkspace], l10n: OrbitL10n) -> RunnerAttentionItem? {
        guard let disk = runnerDisk(workspaces) else { return nil }
        let reserveMb = runner.minFreeDiskMb.flatMap { $0 > 0 ? $0 : nil }
        let low = reserveMb.map { disk.freeBytes < Int64($0) * mib }
            ?? (Double(disk.freeBytes) * 10 < Double(disk.totalBytes))
        guard low else { return nil }
        let free = formatDiskGb(disk.freeBytes)
        let total = formatDiskGb(disk.totalBytes)
        let summary = RunnerPageCopy.attentionDiskFull(percent: disk.usedPercent, l10n: l10n)
        return RunnerAttentionItem(
            kind: .diskLow, tone: .warn, short: summary, title: summary,
            detail: reserveMb.map {
                RunnerPageCopy.attentionDiskBelowReserve(free: free, total: total,
                                                         reserve: formatDiskGb(Int64($0) * mib), l10n: l10n)
            } ?? RunnerPageCopy.attentionDiskNoReserve(free: free, total: total, l10n: l10n),
            action: RunnerAttentionAction(kind: .setReserve, engine: nil, workspaceId: nil, command: nil),
            params: [
                "freeBytes": .int(Int(disk.freeBytes)),
                "totalBytes": .int(Int(disk.totalBytes)),
                "usedPercent": .int(disk.usedPercent),
                "reserveMb": reserveMb.map(JSONValue.int) ?? .null,
            ])
    }

    /// The runner's own words as the start of a sentence: capitalized, with no closing full stop.
    private static func runnerSaid(_ words: String?, otherwise: String) -> String {
        var said = words?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        while said.hasSuffix(".") { said.removeLast() }
        return said.isEmpty ? otherwise : said.prefix(1).uppercased() + said.dropFirst()
    }

    /// Behind the latest release, and not catching up by itself. A runner that reports where its
    /// updates stand is taken at its word: `dirNotWritable` — the user it runs as can't write its
    /// install folder, and `sudo <installDir>/orbit upgrade` moves the install, once (sudo runs the binary
    /// by that path, since it looks a bare `orbit` up only on its secure_path; a runner that doesn't say
    /// which folder gets RUNNER_UPGRADE_COMMAND); `disabledByEnv` — its
    /// updater is off, and only a reason naming ORBIT_NO_SELFUPDATE is a switch to turn back;
    /// `failed` — in its own words, with Update Runner Now, so only while it is online. `enabled`,
    /// `waitingForIdle`, `heldByRollout` and a state this client doesn't know raise nothing. One too
    /// old to report it is judged by `runsAsRoot`, as before: a regular user stays on its version
    /// until someone runs RUNNER_UPGRADE_COMMAND there; unknown (nil) is not flagged, and a root runner
    /// that is behind installs the release itself when no turn is running.
    private static func cannotSelfUpdateItem(_ runner: RunnerAttentionRunner, _ latestVersion: String?,
                                             offline: Bool, l10n: OrbitL10n) -> RunnerAttentionItem? {
        // A version that isn't a release number (a managed runner's managed-<sha>, a dev build) is behind nothing.
        guard let version = runner.version?.trimmingCharacters(in: .whitespacesAndNewlines),
              version.range(of: "^[vV]?[0-9]", options: .regularExpression) != nil,
              let latestVersion, !latestVersion.isEmpty,
              compareRunnerVersions(version, latestVersion) < 0 else { return nil }
        let command = RunnerPageCopy.RUNNER_UPGRADE_COMMAND
        guard let report = runner.selfUpdate else {
            guard runner.runsAsRoot == false else { return nil }
            return RunnerAttentionItem(
                kind: .cannotSelfUpdate, tone: .warn,
                short: RunnerPageCopy.attentionCantUpdateItself(l10n),
                title: RunnerPageCopy.attentionCantUpdateItself(l10n),
                detail: RunnerPageCopy.attentionCantUpdateItselfDetail(version: version, latest: latestVersion,
                                                                       command: command, l10n: l10n),
                action: RunnerAttentionAction(kind: .copyCommand, engine: nil, workspaceId: nil, command: command),
                params: ["version": .string(version), "latest": .string(latestVersion)])
        }
        let reported: [String: JSONValue] = [
            "version": .string(version), "latest": .string(latestVersion), "state": .string(report.state),
            "reason": report.reason.map(JSONValue.string) ?? .null,
        ]
        switch report.state {
        case "dirNotWritable":
            let summary = RunnerPageCopy.attentionInstallFolderNotWritable(l10n)
            var upgrade = command
            if let folder = report.installDir, !folder.isEmpty {
                upgrade = RunnerPageCopy.runnerUpgradeCommandIn(folder: folder)
            }
            return RunnerAttentionItem(
                kind: .cannotSelfUpdate, tone: .warn, short: summary, title: summary,
                detail: RunnerPageCopy.attentionInstallFolderNotWritableDetail(
                    folder: report.installDir ?? RunnerPageCopy.installFolder(l10n), version: version,
                    latest: latestVersion, command: upgrade, l10n: l10n),
                action: RunnerAttentionAction(kind: .copyCommand, engine: nil, workspaceId: nil, command: upgrade),
                params: [
                    "version": .string(version), "latest": .string(latestVersion), "state": .string(report.state),
                    "installDir": report.installDir.map(JSONValue.string) ?? .null,
                ])
        case "disabledByEnv":
            let summary = RunnerPageCopy.attentionUpdatesTurnedOff(l10n)
            let detail = RunnerPageCopy.attentionUpdatesTurnedOffDetail(
                reason: runnerSaid(report.reason, otherwise: RunnerPageCopy.attentionUpdaterOff(l10n)),
                version: version, latest: latestVersion, l10n: l10n)
            let switchedOff = report.reason?.contains("ORBIT_NO_SELFUPDATE") == true
            return RunnerAttentionItem(
                kind: .cannotSelfUpdate, tone: .warn, short: summary, title: summary,
                detail: switchedOff ? detail + " " + RunnerPageCopy.attentionUpdatesTurnOn(l10n) : detail,
                action: nil, params: reported)
        case "failed":
            guard !offline else { return nil }
            let summary = RunnerPageCopy.attentionRunnerUpdateFailed(l10n)
            return RunnerAttentionItem(
                kind: .cannotSelfUpdate, tone: .warn, short: summary, title: summary,
                detail: RunnerPageCopy.attentionRunnerUpdateFailedDetail(
                    reason: runnerSaid(report.reason, otherwise: RunnerPageCopy.attentionUpdateDidntGoThrough(l10n)),
                    version: version, latest: latestVersion, l10n: l10n),
                action: RunnerAttentionAction(kind: .updateRunner, engine: nil, workspaceId: nil, command: nil),
                params: reported)
        default:
            return nil
        }
    }

    /// An installed CLI whose update note is a warning (`updateNoteOf`) — not one whose warning was
    /// dismissed against the release that is still the latest (`engineUpdateDismissals`).
    private static func engineUpdateItems(_ runner: RunnerAttentionRunner, nowMs: Int64, l10n: OrbitL10n) -> [RunnerAttentionItem] {
        reportedEngines.compactMap { engine, cliName in
            guard let health = runner.engines?.first(where: { $0.engine == engine }),
                  health.installed == true,
                  let note = updateNoteOf(health.update, nowMs: nowMs,
                                         dismissed: runner.engineUpdateDismissals?[engine], l10n: l10n),
                  note.tone == .warn else { return nil }
            let summary = RunnerPageCopy.attentionEngineUpdateFailed(engine: cliName, l10n: l10n)
            return RunnerAttentionItem(
                kind: .engineNotUpdating, tone: .warn, short: summary, title: summary,
                detail: RunnerPageCopy.attentionEngineUpdateDetail(
                    note: note.text.prefix(1).uppercased() + note.text.dropFirst(), l10n: l10n),
                action: RunnerAttentionAction(kind: .updateEngines, engine: engine, workspaceId: nil, command: nil),
                params: [
                    "engine": .string(engine),
                    "note": .string(note.text),
                    "latest": health.update?.latest.map(JSONValue.string) ?? .null,
                ])
        }
    }

    /// Everything about this runner that needs a person, most severe first.
    public static func runnerAttention(_ input: RunnerAttentionInput, l10n: OrbitL10n = OrbitL10n(.en)) -> [RunnerAttentionItem] {
        let runner = input.runner
        let offline = runnerIsOffline(runner, nowMs: input.nowMs)
        var items: [RunnerAttentionItem] = []
        if offline {
            items.append(offlineItem(runner, nowMs: input.nowMs, l10n: l10n))
        } else {
            if input.anothersMachine == true {
                items += signedOutItems(runner, input.workspaces, l10n: l10n)
            } else if let engines = noCliSignedIn(engines: runner.engines, workspaces: input.workspaces,
                                           region: runner.region) {
                items.append(noCliSignedInItem(engines, l10n: l10n, team: input.team == true))
            } else {
                items += signedOutItems(runner, input.workspaces, l10n: l10n)
            }
            if let region = claudeRegionItem(runner, l10n: l10n) { items.append(region) }
            items += checkoutItems(input.workspaces, l10n: l10n)
            items += quotaItems(runner, input.workspaces, nowMs: input.nowMs, l10n: l10n)
            if let disk = diskItem(runner, input.workspaces, l10n: l10n) { items.append(disk) }
        }
        if input.managed != true,
           let cannotUpdate = cannotSelfUpdateItem(runner, input.latestVersion, offline: offline, l10n: l10n) {
            items.append(cannotUpdate)
        }
        if !offline { items += engineUpdateItems(runner, nowMs: input.nowMs, l10n: l10n) }
        return items
    }

    /// `managed` nil reads it from the account's managed runner (`RunnerPageFormat.isManaged`).
    public static func runnerAttention(runner: Runner, workspaces: [Agent], nowMs: Int64,
                                       latestVersion: String?, managed: Bool? = nil,
                                       l10n: OrbitL10n = OrbitL10n(.en), team: Bool = false) -> [RunnerAttentionItem] {
        let items = runnerAttention(RunnerAttentionInput(runner: runner, workspaces: workspaces, nowMs: nowMs,
                                                         latestVersion: latestVersion,
                                                         managed: managed ?? RunnerPageFormat.isManaged(runner),
                                                         team: team), l10n: l10n)
        // The Team Cloud Machine runs on the team's keys: no sign-in there is missing, and none has a quota.
        guard runner.teamShared == true else { return items }
        return items.filter { ![.engineSignedOut, .noCliSignedIn, .quotaNearLimit].contains($0.kind) }
    }

    /// Whether Update Runner Now can do anything here. Only a runner that reports its updates takes
    /// the request (the server refuses an older one), only while it is online, and not one whose
    /// updater is off or can't write its install folder: a check now would find what the last one did.
    public static func runnerCanUpdateNow(_ runner: RunnerAttentionRunner, nowMs: Int64) -> Bool {
        guard let state = runner.selfUpdate?.state, !state.isEmpty,
              state != "disabledByEnv", state != "dirNotWritable" else { return false }
        return !runnerIsOffline(runner, nowMs: nowMs)
    }

    public static func runnerCanUpdateNow(_ runner: Runner, nowMs: Int64) -> Bool {
        runnerCanUpdateNow(RunnerAttentionRunner(runner), nowMs: nowMs)
    }

    // MARK: the list row

    /// The list's third line: the first two items' short lines. Nil for an offline runner, whatever
    /// else it needs, and nil when nothing needs anyone.
    public static func listAttentionLine(_ items: [RunnerAttentionItem], l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        if items.contains(where: { $0.kind == .offline }) { return nil }
        let shorts = items.prefix(2).map(\.short)
        return shorts.isEmpty ? nil : shorts.joined(separator: RunnerPageCopy.lineSeparator(l10n))
    }

    /// Whether a version is a release number, not a managed image's `managed-<sha>` or a `dev` build.
    public static func isReleaseVersion(_ version: String?) -> Bool {
        guard let version = version?.trimmingCharacters(in: .whitespacesAndNewlines) else { return false }
        return version.range(of: "^[vV]?[0-9]", options: .regularExpression) != nil
    }

    /// How a version is shown beside a runner's name: `v<version>`. A managed runner (Orbit Cloud) shows
    /// its release when it reports one, else the build it runs — `Build 95884b1 · Nov 16`, the date from
    /// the status's `update` when it says — and only without either, that Orbit keeps it up to date.
    public static func runnerVersionLine(_ version: String?, managed: Bool = false,
                                         known: ManagedRunnerBuild? = ManagedRunnerRunningBuild.build,
                                         l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let trimmed = version?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if managed {
            if isReleaseVersion(trimmed) { return RunnerPageCopy.runnerVersionTag(version: trimmed, l10n: l10n) }
            return ManagedRunnerUpdateLogic.runningBuild(version: trimmed, known: known).map { ManagedRunnerUpdateLogic.buildLine($0, l10n: l10n) }
                ?? RunnerPageCopy.managedRunnerKeptUpToDate(l10n)
        }
        return trimmed.isEmpty ? nil : RunnerPageCopy.runnerVersionTag(version: trimmed, l10n: l10n)
    }

    /// The list's second line. Online: `<hostname> · v<version>`, leaving out a hostname that is
    /// empty or the same as the name shown above it. Offline: `Offline · last seen 14d ago · v<version>`.
    /// A managed runner's version is `runnerVersionLine`'s — except that this port runs the shared case
    /// file against the web's rule (`runnerAttention.ts`), which still says "Kept up to date by Orbit"
    /// for a managed image until the web half of the build line lands.
    public static func runnerListSubtitle(_ runner: RunnerAttentionRunner, nowMs: Int64, managed: Bool = false,
                                          l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let version = managed && !isReleaseVersion(runner.version)
            ? RunnerPageCopy.managedRunnerKeptUpToDate(l10n)
            : runnerVersionLine(runner.version, managed: managed, l10n: l10n)
        if runnerIsOffline(runner, nowMs: nowMs) {
            let lastSeen = runner.lastHeartbeatAt.flatMap { $0.isEmpty ? nil : $0 }
            let status = lastSeen.map { RunnerPageCopy.runnerOfflineLastSeen(when: ago($0, nowMs: nowMs, l10n: l10n), l10n: l10n) }
                ?? RunnerPageCopy.offline(l10n)
            return [status, version].compactMap { $0 }.joined(separator: RunnerPageCopy.lineSeparator(l10n))
        }
        let hostname = runner.hostname?.trimmingCharacters(in: .whitespacesAndNewlines)
        let displayName = runner.displayName?.trimmingCharacters(in: .whitespacesAndNewlines)
        let shownName = displayName.flatMap { $0.isEmpty ? nil : $0 }
            ?? (managed ? RunnerPageCopy.managedRunnerLabel(l10n) : runner.name)
        let host = hostname.flatMap { $0.isEmpty || $0 == shownName ? nil : $0 }
        return [host, version].compactMap { $0 }.joined(separator: RunnerPageCopy.lineSeparator(l10n))
    }

    /// `managed` nil reads it from the account's managed runner (`RunnerPageFormat.isManaged`).
    public static func runnerListSubtitle(_ runner: Runner, nowMs: Int64, managed: Bool? = nil,
                                          l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        runnerListSubtitle(RunnerAttentionRunner(runner), nowMs: nowMs, managed: managed ?? RunnerPageFormat.isManaged(runner),
                           l10n: l10n)
    }
}

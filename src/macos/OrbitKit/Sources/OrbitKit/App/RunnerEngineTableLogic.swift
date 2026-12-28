import Foundation

/// Pure state and presentation logic for the macOS machine page's Engines table (`RunnerEngineTableRow`),
/// aligned 1:1 with the web's `RunnerEngines.tsx` and `DshRunnerStatus.tsx`.
///
/// Kept in OrbitKit so every rule — multi-account grouping, folded status and quota, install/sign-in/add-account
/// action gating, duplicate account detection, removal/swap status, and update notes — is unit-tested without
/// a SwiftUI host.
public enum RunnerEngineTableLogic {

    // MARK: - Group open persistence

    /// Storage key for a runner/engine group inside `@AppStorage("orbit.providers-open-accounts")`.
    public static func groupKey(runnerID: String, engine: String) -> String {
        "\(runnerID)/\(engine)"
    }

    public static func isGroupOpen(_ key: String, in stored: String) -> Bool {
        stored.split(separator: "\n").contains { $0 == key }
    }

    public static func settingGroup(_ key: String, open: Bool, in stored: String) -> String {
        var keys = stored.split(separator: "\n").map(String.init).filter { $0 != key }
        if open { keys.append(key) }
        return keys.joined(separator: "\n")
    }

    // MARK: - Sign-in panel keys

    public static func enginePanel(_ engine: String) -> String { engine }
    public static func accountPanel(_ engine: String, accountID: String) -> String { "\(engine)/\(accountID)" }
    public static func addAccountPanel(_ engine: String) -> String { "\(engine)/+" }

    // MARK: - Effective health & row kind

    /// One engine on one machine as its row reads it (web `engineHealthOf`): for Antigravity, merges
    /// `runner.antigravity` install/version/authSource over the runner's raw report.
    public static func effectiveHealth(_ health: RunnerEngineHealth, runner: Runner) -> RunnerEngineHealth {
        guard health.engine == "antigravity", let state = runner.antigravity, let installed = state.installed else {
            return health
        }
        return RunnerEngineHealth(
            engine: health.engine,
            installed: installed,
            version: state.version ?? health.version,
            auth: health.auth ?? (state.envKeyAvailable ? "yes" : "unknown"),
            accounts: health.accounts,
            update: health.update,
            authSource: state.authSource ?? health.authSource,
            planUsage: health.planUsage,
            installationError: health.installationError,
            dsh: health.dsh,
            kimiRegion: health.kimiRegion,
            removedDefault: health.removedDefault,
            openCodeNoKey: health.openCodeNoKey,
            openCodeOrbitKeys: health.openCodeOrbitKeys,
            piNoKey: health.piNoKey
        )
    }

    /// What one row is saying (web `rowKindOf`): install relay outranks the probe.
    public static func rowKind(_ health: RunnerEngineHealth, runner: Runner) -> MachinesAndModels.RowKind {
        MachinesAndModels.rowKind(health, install: runner.install, slug: health.engine)
    }

    /// One account's own answer, in `RowKind` terms (web `accountKindOf`).
    public static func accountKind(_ auth: String?) -> MachinesAndModels.RowKind {
        switch auth {
        case "yes": return .signedIn
        case "no": return .signedOut
        default: return .unknown
        }
    }

    /// Whether this added account is on its way off the runner (web `beingRemoved`).
    /// Default is never removed from the machine: a relayed state naming it is its sign-out.
    public static func beingRemoved(_ runner: Runner, engine: String, account: String) -> Bool {
        guard account != CodexAccounts.defaultID, let removal = runner.accountRemove,
              removal.engine == engine, removal.account == account else { return false }
        return removal.status == "pending" || removal.status == "done"
    }

    /// Whether Default's relayed sign-out is under way for this engine (web `signingOutDefault`).
    public static func signingOutDefault(_ runner: Runner, engine: String) -> Bool {
        guard let removal = runner.accountRemove,
              removal.engine == engine, removal.account == CodexAccounts.defaultID else { return false }
        return removal.status == "pending"
    }

    // MARK: - Accounts & grouping

    /// The accounts an engine row heads as a foldable group (web `accountRowsOf` + `cursorBlocked`).
    /// Empty for an engine with one account (unless Default is removed from Orbit), an engine that
    /// keeps no accounts, a blocked Cursor runtime, or an engine mid-install.
    public static func groupAccounts(_ health: RunnerEngineHealth, runner: Runner) -> [RunnerEngineAccount] {
        guard RunnerPageFormat.keepsAccounts(health.engine) else { return [] }
        if health.engine == CursorRuntime.engine && CursorRuntime.state(of: runner).blocks { return [] }
        let kind = rowKind(health, runner: runner)
        guard kind == .signedIn || kind == .signedOut || kind == .unknown else { return [] }
        let accounts = health.accounts ?? []
        return accounts.count >= (health.removedDefault != nil ? 1 : 2) ? accounts : []
    }

    /// Account lines for a group head, with Cursor plan usage attached. Empty when not grouped.
    public static func groupLines(_ health: RunnerEngineHealth, runner: Runner, l10n: OrbitL10n = OrbitL10n(.en)) -> [RunnerPageFormat.AccountLine] {
        guard !groupAccounts(health, runner: runner).isEmpty else { return [] }
        let usage = CodexAccounts.usage(health.engine, planUsage: runner.planUsage, engines: runner.engines)
        return RunnerPageFormat.accountLines(health, usage: usage, l10n: l10n)
    }

    /// Later slots whose fingerprint matches an earlier slot in the same group (web `duplicateAccounts`).
    /// Maps duplicate slot id → earlier slot's display name.
    public static func duplicateAccountNames(_ accounts: [RunnerEngineAccount], l10n: OrbitL10n = OrbitL10n(.en)) -> [String: String] {
        var firstSeen: [String: RunnerEngineAccount] = [:]
        var repeats: [String: String] = [:]
        for account in accounts {
            guard let fp = account.fingerprintPrefix, !fp.isEmpty else { continue }
            if let first = firstSeen[fp] {
                repeats[account.id] = CodexAccounts.label(first.id, accounts: accounts, l10n: l10n)
            } else {
                firstSeen[fp] = account
            }
        }
        return repeats
    }

    /// The account a new session starts on among a group's accounts (web `MachineEngines`'s `next`).
    public static func nextGroupAccountID(_ health: RunnerEngineHealth, runner: Runner, now: Date) -> String? {
        let accounts = groupAccounts(health, runner: runner)
        guard !accounts.isEmpty, !RunnerPageFormat.claudeRegionBlocked(runner, engine: health.engine) else {
            return nil
        }
        if accounts.count == 1 { return accounts[0].id }
        let usage = CodexAccounts.usage(health.engine, planUsage: runner.planUsage, engines: runner.engines)
        return CodexAccounts.toStartOn(accounts, usage: usage, now: now,
                                       defaultRemoved: health.removedDefault != nil)
    }

    // MARK: - Status badges

    public enum BadgeTone: Equatable, Sendable {
        case ok
        case warn
        case bad
        case info
        case muted
    }

    public struct StatusBadge: Equatable, Sendable {
        public let text: String
        public let tone: BadgeTone
        /// Secondary muted caption under/beside a Paused badge when the account is still signed in.
        public let detail: String?

        public init(text: String, tone: BadgeTone, detail: String? = nil) {
            self.text = text
            self.tone = tone
            self.detail = detail
        }
    }

    /// Whether a login can take a session now (web `available`): signed in, not Cursor-spent, and no
    /// binding quota window at 100%.
    public static func isAvailable(kind: MachinesAndModels.RowKind, snapshot: PlanUsageSnapshot?,
                                   engine: String, now: Date) -> Bool {
        guard kind == .signedIn else { return false }
        if engine == CursorRuntime.engine, CursorRuntime.usageLimit(snapshot, now: now) != nil {
            return false
        }
        return (snapshot?.bindingRow(at: now)?.window.utilization ?? 0) < 100
    }

    /// Status pill for one login (web `statusOf` + `STATUS_TAG` + `AccountPauseStatus`).
    public static func statusBadge(
        kind: MachinesAndModels.RowKind,
        snapshot: PlanUsageSnapshot?,
        health: RunnerEngineHealth,
        engine: String,
        signIn: Bool,
        pausedUntil: String? = nil,
        now: Date,
        timeZone: TimeZone = .current,
        l10n: OrbitL10n = OrbitL10n(.en)
    ) -> StatusBadge {
        if AccountPause.isPaused(pausedUntil, now: now) {
            return StatusBadge(text: l10n.t(OrbitL10n.Sessions.linePaused), tone: .muted,
                               detail: kind == .signedIn ? RunnerPageCopy.engineSignedIn(l10n) : nil)
        }
        if kind == .signedIn, engine == CursorRuntime.engine,
           let spent = CursorRuntime.usageLimit(snapshot, now: now) {
            return StatusBadge(text: CursorRuntime.spentStatus(spent, now: now, timeZone: timeZone, l10n: l10n), tone: .warn)
        }
        if kind == .signedIn, let binding = snapshot?.bindingRow(at: now) {
            if binding.window.utilization < 100 {
                return StatusBadge(text: l10n.t(OrbitL10n.Settings.poolStatusAvailable), tone: .ok)
            }
            if let resetsAt = binding.window.resetsAt,
               let when = RunnerPageFormat.resetsWhen(resetsAt, now: now, timeZone: timeZone, l10n: l10n) {
                return StatusBadge(text: l10n.t(OrbitL10n.Settings.poolStatusSpentResets, ["when": .text(when)]), tone: .warn)
            }
            return StatusBadge(text: l10n.t(OrbitL10n.Settings.poolStatusSpent), tone: .warn)
        }
        switch kind {
        case .signedIn:
            return StatusBadge(text: RunnerPageCopy.engineSignedIn(l10n), tone: .ok)
        case .signedOut:
            return StatusBadge(text: RunnerPageCopy.engineSignedOut(l10n), tone: .warn)
        case .unknown:
            if !signIn {
                if health.openCodeOrbitKeys == true {
                    return StatusBadge(text: RunnerPageCopy.engineUsesApiKeys(l10n), tone: .muted)
                }
                if health.openCodeNoKey == true || health.piNoKey == true {
                    return StatusBadge(text: RunnerPageCopy.engineNoProviderKey(l10n), tone: .muted)
                }
            }
            return StatusBadge(text: RunnerPageCopy.engineCouldntCheck(l10n), tone: .muted)
        case .missing:
            return StatusBadge(text: RunnerPageCopy.engineNotInstalled(l10n), tone: .muted)
        case .installing:
            return StatusBadge(text: l10n.t(OrbitL10n.Settings.machinesInstallingEllipsis), tone: .info)
        case .installed:
            return StatusBadge(text: l10n.t(OrbitL10n.Projects.runnerEngineInstalled), tone: .ok)
        case .installFailed:
            return StatusBadge(text: l10n.t(OrbitL10n.Settings.machinesInstallFailed), tone: .bad)
        }
    }

    // MARK: - Quota presentation

    /// Older than 30 minutes, a quota reading on an online machine says when it was read (web `STALE_QUOTA_MS`).
    public static let staleQuotaInterval: TimeInterval = 30 * 60

    public enum QuotaPresentation: Equatable, Sendable {
        case dash
        case envKey
        case windows([PlanUsageRow], stale: String?, next: String?)
        case cursorUnavailable(plan: String?, next: String?)
        case message(String, next: String?)
    }

    /// Mirrors web's `quotaOf` + `QuotaCell`.
    public static func quotaPresentation(
        kind: MachinesAndModels.RowKind,
        snapshot: PlanUsageSnapshot?,
        reportedSnapshot: PlanUsageSnapshot? = nil,
        engine: String,
        online: Bool,
        signIn: Bool,
        singleBindingOnly: Bool = false,
        next: String? = nil,
        now: Date,
        timeZone: TimeZone = .current,
        l10n: OrbitL10n = OrbitL10n(.en)
    ) -> QuotaPresentation {
        if kind == .signedIn, let snapshot {
            let windows: [PlanUsageRow]
            if singleBindingOnly {
                windows = snapshot.bindingRow(at: now).map { [$0] } ?? []
            } else {
                windows = snapshot.currentRows(at: now)
            }
            if !windows.isEmpty {
                let stale = staleLine(fetchedAt: snapshot.fetchedAt, online: online, now: now, timeZone: timeZone, l10n: l10n)
                return .windows(PlanUsageDisplayGroup.headed(windows, provider: engine), stale: stale, next: next)
            }
        }
        if kind == .signedIn, engine == CursorRuntime.engine {
            let plan = (reportedSnapshot ?? snapshot)?.planName
            return .cursorUnavailable(plan: plan, next: next)
        }
        switch kind {
        case .signedIn:
            let noLimit = isKimiNoQuotaLimit(engine: engine, snapshot: reportedSnapshot ?? snapshot)
            return .message(noLimit ? RunnerPageCopy.engineNoQuotaLimit(l10n) : RunnerPageCopy.engineNoQuota(l10n),
                            next: next)
        case .signedOut:
            return .message(l10n.t(OrbitL10n.Projects.usageSignInToSee), next: next)
        case .unknown where signIn:
            return .message(RunnerPageCopy.engineNoReading(l10n), next: next)
        default:
            return .dash
        }
    }

    private static func isKimiNoQuotaLimit(engine: String, snapshot: PlanUsageSnapshot?) -> Bool {
        guard engine == "kimi", let snapshot else { return false }
        return snapshot.provider == "kimi" && snapshot.fiveHour == nil && snapshot.sevenDay == nil
            && snapshot.month == nil && snapshot.monthCode == nil
    }

    private static func staleLine(fetchedAt: String?, online: Bool, now: Date,
                                  timeZone: TimeZone, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard online, let fetchedAt, let read = RelativeTime.parse(fetchedAt),
              now.timeIntervalSince(read) > staleQuotaInterval,
              let when = RunnerPageFormat.resetsWhen(fetchedAt, now: now, timeZone: timeZone, l10n: l10n) else { return nil }
        let ago = RunnerAttention.ago(fetchedAt, nowMs: RunnerPageFormat.nowMs(now), l10n: l10n)
        return l10n.t(OrbitL10n.Projects.usageAsOf, ["resetTime": .text(when), "ago": .text(ago)])
    }

    // MARK: - Group summary (head meta, folded status & folded quota)

    public struct GroupSummary: Equatable, Sendable {
        public let keptCount: Int
        public let readyCount: Int
        public let uncheckedCount: Int
        public let signedOutCount: Int
        public let nextAccountID: String?
        /// Bold segment in the head's meta line (e.g. `2 of 4 accounts available` or `couldn’t check 2 accounts`).
        public let availabilityLead: String
        /// Optional muted tail after `availabilityLead` (e.g. `1 couldn’t be checked`).
        public let availabilityTail: String?
        /// Status pill when the group is folded (or blocked for the Claude region).
        public let foldedStatus: StatusBadge?
        /// Quota cell when the group is folded (or blocked for the Claude region).
        public let foldedQuota: QuotaPresentation
    }

    public static func groupSummary(
        _ health: RunnerEngineHealth,
        runner: Runner,
        now: Date,
        timeZone: TimeZone = .current,
        l10n: OrbitL10n = OrbitL10n(.en)
    ) -> GroupSummary? {
        let accounts = groupAccounts(health, runner: runner)
        guard !accounts.isEmpty else { return nil }
        let engine = health.engine
        let online = !RunnerPageFormat.isOffline(runner, now: now)
        let regionBlocked = RunnerPageFormat.claudeRegionBlocked(runner, engine: engine)
        let usage = CodexAccounts.usage(engine, planUsage: runner.planUsage, engines: runner.engines)
        let kept = accounts.filter { !beingRemoved(runner, engine: engine, account: $0.id) }

        var ready = 0
        var unchecked = 0
        var signedOut = 0
        for account in kept {
            let envKey = RunnerPageFormat.runsOnEnvKey(health, account: account.id, auth: account.auth)
            let ownKind: MachinesAndModels.RowKind = envKey ? .signedIn : accountKind(account.auth)
            if !envKey && ownKind == .unknown { unchecked += 1 }
            if !envKey && ownKind == .signedOut { signedOut += 1 }
            let snapshot = CodexAccounts.snapshot(usage, account: account.id)
            if !AccountPause.isPaused(account.pausedUntil, now: now)
                && isAvailable(kind: ownKind, snapshot: snapshot, engine: engine, now: now) {
                ready += 1
            }
        }

        let availabilityLead: String
        let availabilityTail: String?
        if regionBlocked {
            availabilityLead = ClaudeRegionCopy.claudeRegionAccounts(count: kept.count, l10n: l10n)
            availabilityTail = nil
        } else if kept.count > 0 && unchecked == kept.count {
            availabilityLead = RunnerPageCopy.runnerEngineCouldntCheckAccounts(count: kept.count, l10n: l10n)
            availabilityTail = nil
        } else {
            availabilityLead = l10n.t(OrbitL10n.Projects.runnerAccountsAvailable, ["ready": .text("\(ready)"), "count": .text("\(kept.count)")])
            availabilityTail = (unchecked > 0 && unchecked < kept.count)
                ? RunnerPageCopy.runnerEngineAccountsUnchecked(count: unchecked, l10n: l10n) : nil
        }

        let nextID = nextGroupAccountID(health, runner: runner, now: now)
        let foldedStatus: StatusBadge?
        let foldedQuota: QuotaPresentation

        if regionBlocked {
            foldedStatus = StatusBadge(text: ClaudeRegionCopy.notSupported(l10n), tone: .warn)
            foldedQuota = .dash
        } else {
            let nextAcc = nextID.flatMap { id in kept.first { $0.id == id } }
            let nextEnvKey = nextAcc.map { RunnerPageFormat.runsOnEnvKey(health, account: $0.id, auth: $0.auth) } ?? false
            let nextKind: MachinesAndModels.RowKind = nextAcc.map {
                nextEnvKey ? .signedIn : accountKind($0.auth)
            } ?? .signedOut
            let nextSnap = nextAcc.flatMap { CodexAccounts.snapshot(usage, account: $0.id) }
            let nextReported = nextAcc.flatMap { CodexAccounts.reportedSnapshot(usage, account: $0.id) }
            let nextName = nextAcc.map { CodexAccounts.label($0.id, accounts: accounts, l10n: l10n) }

            if signedOut > 0 {
                foldedStatus = StatusBadge(text: l10n.t(OrbitL10n.Projects.runnerAccountsSignedOut, ["signedOut": .text("\(signedOut)")]), tone: .warn)
            } else if unchecked > 0 {
                foldedStatus = StatusBadge(text: RunnerPageCopy.runnerEngineAccountsUnchecked(count: unchecked, l10n: l10n), tone: .muted)
            } else if let nextAcc {
                foldedStatus = statusBadge(
                    kind: nextKind, snapshot: nextSnap, health: health, engine: engine,
                    signIn: true, pausedUntil: nextAcc.pausedUntil, now: now, timeZone: timeZone, l10n: l10n)
            } else {
                foldedStatus = nil
            }

            foldedQuota = quotaPresentation(
                kind: nextKind, snapshot: nextSnap, reportedSnapshot: nextReported,
                engine: engine, online: online, signIn: true, singleBindingOnly: true,
                next: nextName, now: now, timeZone: timeZone, l10n: l10n)
        }

        return GroupSummary(
            keptCount: kept.count,
            readyCount: ready,
            uncheckedCount: unchecked,
            signedOutCount: signedOut,
            nextAccountID: nextID,
            availabilityLead: availabilityLead,
            availabilityTail: availabilityTail,
            foldedStatus: foldedStatus,
            foldedQuota: foldedQuota
        )
    }

    // MARK: - Actions & eligibility

    /// Whether the row offers `+ Add account` (web `addAccountTo`): only for engines that keep accounts on
    /// this runner, not blocked for Claude region / Cursor state, and once at least one login is signed in
    /// or unanswered (a signed-out engine's way to its first login is `Sign in`).
    public static func offersAddAccount(_ health: RunnerEngineHealth, runner: Runner) -> Bool {
        guard RunnerPageFormat.canAddAccount(runner, engine: health.engine) else { return false }
        let kind = rowKind(health, runner: runner)
        let anyAccountIn = (health.accounts ?? []).contains { $0.auth == "yes" }
        return kind == .signedIn || kind == .unknown || anyAccountIn
    }

    /// Primary action button on a non-DSH, non-grouped engine row (web `EngineRow.action()`).
    public enum PrimaryAction: Equatable, Sendable {
        case install
        case reinstall
        case cancelInstall
        case retryInstall
        case signIn(label: String)
        case addKey
    }

    public static func primaryAction(_ health: RunnerEngineHealth, runner: Runner, offline: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> PrimaryAction? {
        let engine = health.engine
        if engine == "dsh" { return nil }
        if engine == "antigravity" && runner.antigravity?.supported == false { return nil }
        if RunnerPageFormat.claudeRegionBlocked(runner, engine: engine) { return nil }

        let cursorState = engine == CursorRuntime.engine ? CursorRuntime.state(of: runner) : .ready
        if cursorState == .unsupportedVersion { return .reinstall }
        if cursorState.blocks { return nil }

        let kind = rowKind(health, runner: runner)
        let loginEngine = RunnerPageFormat.loginEngine(engine)

        if loginEngine == nil && health.installed == true && kind != .installing && kind != .installFailed {
            return .addKey
        }
        if engine == "antigravity" && kind != .missing && kind != .installing && kind != .installFailed {
            guard runner.antigravity?.googleLogin == .available else { return nil }
            let envKey = kind == .signedIn && health.authSource != "google"
            if (kind == .signedIn && !envKey) || kind == .unknown { return nil }
            return .signIn(label: envKey ? l10n.t(OrbitL10n.Settings.accountCopySignInWithGoogle) : l10n.t(OrbitL10n.Sessions.composerSignIn))
        }
        if offline {
            return (loginEngine == nil || kind == .signedIn || kind == .unknown) ? nil : .signIn(label: l10n.t(OrbitL10n.Sessions.composerSignIn))
        }
        switch kind {
        case .missing:
            return .install
        case .installing:
            return .cancelInstall
        case .installFailed:
            return .retryInstall
        case .signedIn, .unknown:
            return nil
        case .signedOut, .installed:
            return loginEngine == nil ? nil : .signIn(label: l10n.t(OrbitL10n.Sessions.composerSignIn))
        }
    }

    /// Standalone engine row's subline before any update note (web `metaFor` / `versionOf`).
    public static func standaloneMeta(_ health: RunnerEngineHealth, runner: Runner, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let engine = health.engine
        let cursorBlocked = engine == CursorRuntime.engine && CursorRuntime.state(of: runner).blocks
        if cursorBlocked && health.installed != true { return nil }
        let version = RunnerPageFormat.engineVersion(health.version) ?? RunnerPageFormat.engineName(engine)
        if cursorBlocked { return version }
        let kind = rowKind(health, runner: runner)
        if kind == .installing {
            return l10n.t(health.installed == true ? OrbitL10n.Projects.runnerEngineReinstalling : OrbitL10n.Projects.runnerEngineNotInstalledYet)
        }
        if kind == .installed { return l10n.t(OrbitL10n.Projects.runnerEngineWaitingCheckIn) }
        if health.installed != true {
            return kind == .missing ? l10n.t(OrbitL10n.Projects.runnerEngineOfferInstall) : RunnerPageCopy.engineNotInstalled(l10n)
        }
        if engine == "kimi", let site = RunnerPageFormat.engineSite(health) {
            return "\(version) · \(site)"
        }
        return version
    }

    /// Update note beside an engine's version/meta (web `updateNoteOf` in `EngineRow`).
    public static func updateNote(_ health: RunnerEngineHealth, runner: Runner, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> RunnerEngineUpdateNote? {
        let kind = rowKind(health, runner: runner)
        let cursorBlocked = health.engine == CursorRuntime.engine && CursorRuntime.state(of: runner).blocks
        guard kind != .missing && !(cursorBlocked && health.installed != true) else { return nil }
        return RunnerAttention.updateNoteOf(
            health.update,
            nowMs: RunnerPageFormat.nowMs(now),
            pinned: health.engine == CursorRuntime.engine,
            dismissed: runner.engineUpdateDismissals?[health.engine],
            l10n: l10n
        )
    }

    /// OpenCode / Pi hint under an installed row that is not locally signed in (web `openCodeHint`).
    public static func nonLoginHint(_ health: RunnerEngineHealth, runner: Runner, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard RunnerPageFormat.loginEngine(health.engine) == nil, health.engine != "dsh",
              health.installed == true, rowKind(health, runner: runner) != .signedIn else { return nil }
        // The web sets the command in code (`<0>…</0>`); this line is plain text.
        let plain = { (key: String) in l10n.t(key) }
        if health.engine == "pi" {
            return plain(OrbitL10n.Projects.runnerPiKeysHint)
        }
        if health.openCodeOrbitKeys == true {
            return plain(OrbitL10n.Projects.runnerOpenCodeKeysHint)
        }
        return plain(OrbitL10n.Projects.runnerOpenCodeAddKeyHint)
    }

    /// Standalone engine row's status pill and quota (when `!grouped`, non-DSH).
    public static func standaloneStatusAndQuota(
        _ health: RunnerEngineHealth,
        runner: Runner,
        single: RunnerPageFormat.AccountLine?,
        now: Date,
        timeZone: TimeZone = .current,
        l10n: OrbitL10n = OrbitL10n(.en)
    ) -> (status: StatusBadge, quota: QuotaPresentation) {
        let engine = health.engine
        let online = !RunnerPageFormat.isOffline(runner, now: now)
        let kind = rowKind(health, runner: runner)
        let loginEngine = RunnerPageFormat.loginEngine(engine)
        let cursorState = engine == CursorRuntime.engine ? CursorRuntime.state(of: runner) : .ready

        if RunnerPageFormat.claudeRegionBlocked(runner, engine: engine) {
            return (StatusBadge(text: ClaudeRegionCopy.notSupported(l10n), tone: .warn), .dash)
        }
        if cursorState.blocks, let label = cursorState.words(l10n) {
            return (StatusBadge(text: label, tone: .warn), .dash)
        }
        if signingOutDefault(runner, engine: engine) {
            let usage = CodexAccounts.usage(engine, planUsage: runner.planUsage, engines: runner.engines)
            let snap = CodexAccounts.snapshot(usage, account: CodexAccounts.defaultID)
            let reported = CodexAccounts.reportedSnapshot(usage, account: CodexAccounts.defaultID)
            let quota = quotaPresentation(
                kind: kind, snapshot: snap, reportedSnapshot: reported,
                engine: engine, online: online, signIn: loginEngine != nil, now: now, timeZone: timeZone, l10n: l10n)
            return (StatusBadge(text: RunnerAccountCopy.defaultSigningOut(l10n), tone: .info), quota)
        }

        let envKey = engine == "antigravity" && kind == .signedIn && health.authSource != "google"
        let usage = CodexAccounts.usage(engine, planUsage: runner.planUsage, engines: runner.engines)
        let snap = CodexAccounts.snapshot(usage, account: CodexAccounts.defaultID)
        let reported = CodexAccounts.reportedSnapshot(usage, account: CodexAccounts.defaultID)

        let status: StatusBadge
        if engine == "antigravity" && runner.antigravity?.supported == false {
            status = StatusBadge(text: l10n.t(OrbitL10n.Settings.runnerResourcesUpdate), tone: .warn)
        } else {
            status = statusBadge(
                kind: kind, snapshot: snap, health: health, engine: engine,
                signIn: loginEngine != nil, pausedUntil: single?.pausedUntil, now: now, timeZone: timeZone, l10n: l10n)
        }

        let quota: QuotaPresentation = envKey
            ? .envKey
            : quotaPresentation(
                kind: kind, snapshot: snap, reportedSnapshot: reported,
                engine: engine, online: online, signIn: loginEngine != nil, now: now, timeZone: timeZone, l10n: l10n)
        return (status, quota)
    }

    /// Account row's status pill and quota inside an expanded group (web `AccountRow`).
    public static func accountStatusAndQuota(
        _ line: RunnerPageFormat.AccountLine,
        health: RunnerEngineHealth,
        runner: Runner,
        signedInHere: Bool = false,
        now: Date,
        timeZone: TimeZone = .current,
        l10n: OrbitL10n = OrbitL10n(.en)
    ) -> (status: StatusBadge, quota: QuotaPresentation) {
        let engine = health.engine
        let online = !RunnerPageFormat.isOffline(runner, now: now)
        let regionBlocked = RunnerPageFormat.claudeRegionBlocked(runner, engine: engine)
        let removing = beingRemoved(runner, engine: engine, account: line.id)
        let signingOut = line.isDefault && signingOutDefault(runner, engine: engine)
        let kind: MachinesAndModels.RowKind = (line.envKey || signedInHere) ? .signedIn : accountKind(line.auth)

        let usage = CodexAccounts.usage(engine, planUsage: runner.planUsage, engines: runner.engines)
        let snap = CodexAccounts.snapshot(usage, account: line.id)
        let reported = CodexAccounts.reportedSnapshot(usage, account: line.id)

        let status: StatusBadge
        if removing {
            status = StatusBadge(text: l10n.t(OrbitL10n.Projects.runnerAccountRemoving), tone: .info)
        } else if signingOut {
            status = StatusBadge(text: RunnerAccountCopy.defaultSigningOut(l10n), tone: .info)
        } else {
            status = statusBadge(
                kind: kind, snapshot: regionBlocked ? nil : snap, health: health, engine: engine,
                signIn: true, pausedUntil: line.pausedUntil, now: now, timeZone: timeZone, l10n: l10n)
        }

        let quota: QuotaPresentation
        if line.envKey {
            quota = .envKey
        } else if regionBlocked {
            quota = .dash
        } else {
            quota = quotaPresentation(
                kind: kind, snapshot: snap, reportedSnapshot: reported,
                engine: engine, online: online, signIn: true, now: now, timeZone: timeZone, l10n: l10n)
        }
        return (status, quota)
    }

    /// Account subtitle in the expanded table row (web `AccountRow`'s `.re-meta`):
    /// optional Kimi site, optional Cursor plan, tilde directory, and optional `account <fp>…`.
    public static func accountMeta(
        _ line: RunnerPageFormat.AccountLine,
        account: RunnerEngineAccount?,
        l10n: OrbitL10n = OrbitL10n(.en)
    ) -> String? {
        let parts: [String?] = [
            line.site,
            line.plan.map { l10n.t(OrbitL10n.Projects.runnerPlanNamed, ["plan": .text($0)]) },
            line.home,
            account?.fingerprintPrefix.flatMap {
                $0.isEmpty ? nil : l10n.t(OrbitL10n.Projects.runnerAccountFingerprintShort, ["fingerprint": .text($0)])
            },
        ]
        let joined = parts.compactMap { $0?.isEmpty == false ? $0 : nil }.joined(separator: " · ")
        return joined.isEmpty ? nil : joined
    }

    /// Full raw directory on the machine for an account row's hover tooltip.
    public static func rawAccountDir(_ account: RunnerEngineAccount?) -> String? {
        let dir = account?.home ?? account?.codexHome
        return dir?.isEmpty == false ? dir : nil
    }

    /// The engine's one account when standing alone (not heading a group), matching web `EngineRow`'s `single`:
    /// only when the engine keeps accounts and the runner reports exactly one account (and not Cursor-blocked).
    public static func singleAccountLine(
        _ health: RunnerEngineHealth,
        runner: Runner,
        l10n: OrbitL10n = OrbitL10n(.en)
    ) -> RunnerPageFormat.AccountLine? {
        guard groupAccounts(health, runner: runner).isEmpty,
              RunnerPageFormat.keepsAccounts(health.engine),
              health.installed == true,
              !(health.engine == CursorRuntime.engine && CursorRuntime.state(of: runner).blocks),
              health.accounts?.count == 1 else { return nil }
        let usage = CodexAccounts.usage(health.engine, planUsage: runner.planUsage, engines: runner.engines)
        return RunnerPageFormat.accountLines(health, usage: usage, l10n: l10n).first
    }

    /// Whether a standalone (non-grouped) row's ⋯ menu offers Sign In / Re-sign in, and its label (web `EngineRow`).
    public static func standaloneSignInMenuLabel(
        _ health: RunnerEngineHealth,
        runner: Runner,
        l10n: OrbitL10n = OrbitL10n(.en)
    ) -> String? {
        let engine = health.engine
        guard groupAccounts(health, runner: runner).isEmpty,
              !RunnerPageFormat.claudeRegionBlocked(runner, engine: engine),
              !(engine == CursorRuntime.engine && CursorRuntime.state(of: runner).blocks),
              RunnerPageFormat.loginEngine(engine) != nil else { return nil }
        let kind = rowKind(health, runner: runner)
        guard kind == .signedIn || kind == .unknown else { return nil }
        if engine == "antigravity" {
            let envKey = kind == .signedIn && health.authSource != "google"
            guard runner.antigravity?.googleLogin == .available && !envKey else { return nil }
        }
        return kind == .unknown ? l10n.t(OrbitL10n.Sessions.composerSignIn) : l10n.t(OrbitL10n.Projects.runnerAccountReSignIn)
    }
}

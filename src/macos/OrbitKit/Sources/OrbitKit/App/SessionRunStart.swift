import Foundation

/// The card a session page draws when no engine ever ran on the session — the native half of the
/// "this run never started" design (`docs/mocks/source-refused/01` and `02`).
///
/// A session whose run never began has an empty transcript, so every card the app already has is
/// unreachable: the transcript's repair cards are drawn from turns that arrived, and the status
/// glyph can only say `Starting` while the row still holds a claim. This is the one surface that
/// answers "why is nothing happening" for a run that produced nothing.
///
/// TWO TIERS, ONE CARD.
///
/// 1. **A refused SOURCE** (`sourceState == "REFUSED"`, §6.1 T4/T8, or a checkout-time refusal on
///    `SELECTED`/`PINNED` written as `<CODE>: <reason>` in `session.error`). The refusal is
///    terminal for that start, so a task run offers "Start it again" while an ordinary session
///    offers "Send it again". The card carries the code, the ref it could not resolve and the
///    runner's own words, all of which the server already wrote down; the next step is §10.1's
///    `fixAction`, which travels WITH the code (or mirrors `SOURCE_FIX_ACTIONS` for checkout
///    refusals) so this client does not invent a second mapping (SR49).
/// 2. **A machine-side reason** (`session.error`, `queuedReason`, or a `FAILED` run with 0 turns).
///    Nothing about the work is wrong; the runner could not start an engine on it.
///
/// WHY THE SENTENCES ARE WHERE THEY ARE. Every sentence this card shows already exists somewhere,
/// and this file reads it from there rather than saying it a second time:
///
/// - the engine repairs come from `EngineAuth` and `DshRuntime`, the two modules that hold the
///   words web's `Transcript.tsx` repair cards show (web is the source; the Swift modules mirror
///   it and their own tests compare them character for character);
/// - the claim's sentences are the server's `runner-api/runner-provider-support.ts` ones, which
///   are what the row's `error` actually says — the card quotes the version the server names
///   rather than carrying a number of its own that would go stale;
/// - `Disconnected — runner went offline` is `SessionStatusGlyph`'s (web's `WorkspaceView.tsx`);
/// - the one sentence that is new to Swift is a refusal's NEXT STEP, and it is not written here
///   either: it is the server's own `dispatchRefusalNextStep` (`src/shared/src/source-refusal.ts`),
///   ported so a phone gives the same advice. `SessionRunStartCopyParityTests` reads that file
///   back and compares.
///
/// NOT CLAIMED HERE, deliberately: an Antigravity or DeepSeek Harness engine that is missing,
/// needs an API key, or needs a newer runner. Both already have a card of their own on this page —
/// `AntigravityRepairCardView` and `DshRepairCardView`, drawn above the composer — which carry
/// machinery this one does not (the sign-in relay, the install poll). One fact, one card: those
/// return nil here, and the reasons this card DOES claim are the ones nothing else draws.
public enum SessionRunStart {
    /// The card's title, both tiers, exactly as the design spells it.
    public static func title(_ l10n: OrbitL10n = OrbitL10n(.en)) -> String { l10n.t(OrbitL10n.Projects.runnerNeverTitle) }

    /// What the card is about, matching web's `NeverStartedCause`.
    public enum Cause: String, Equatable, Sendable {
        case sourceRefused = "SOURCE_REFUSED"
        case runnerUpgrade = "RUNNER_UPGRADE"
        case engineNotInstalled = "ENGINE_NOT_INSTALLED"
        case engineUnsupported = "ENGINE_UNSUPPORTED"
        case engineSignedOut = "ENGINE_SIGNED_OUT"
        case runnerOffline = "RUNNER_OFFLINE"
        case workDir = "WORK_DIR"
        case projectConfigRefused = "PROJECT_CONFIG_REFUSED"
        case engineDied = "ENGINE_DIED"
        case regionUnsupported = "REGION_UNSUPPORTED"
        case workspaceCloneFailed = "WORKSPACE_CLONE_FAILED"
        case waitingForSignIn = "WAITING_FOR_SIGN_IN"
    }

    /// Repository identity and failure text for `WORKSPACE_CLONE_FAILED`.
    public struct CloneInfo: Equatable, Sendable {
        public let repository: String?
        public let error: String?

        public init(repository: String? = nil, error: String? = nil) {
            self.repository = repository
            self.error = error
        }
    }

    /// What the session page draws. `why` and `body` are the two lines of prose; `lines` are the
    /// machine facts under them, drawn monospaced.
    public struct Card: Equatable, Sendable {
        public let cause: Cause?
        /// Set where the card is not about a run that never started; the shared title otherwise.
        public let title: String?
        public let why: String
        public let body: String
        public let lines: [String]
        /// The next step: what the design draws as buttons. The first is the primary press.
        public let actions: [Action]
        /// The run's own epitaph under the card.
        public let footer: String?
        /// A page the body cites, linked after it (the region check's Supported regions).
        public let link: Link?

        public init(why: String, body: String, lines: [String] = [], actions: [Action] = [],
                    footer: String? = nil, link: Link? = nil, cause: Cause? = nil, title: String? = nil) {
            self.cause = cause
            self.title = title
            self.why = why
            self.body = body
            self.lines = lines
            self.actions = actions
            self.footer = footer
            self.link = link
        }
    }

    /// A link after the card's body: its words and where it goes.
    public struct Link: Equatable, Sendable {
        public let label: String
        public let url: String

        public init(label: String, url: String) {
            self.label = label
            self.url = url
        }
    }

    /// A press the card offers. The kind is what the view wires; the label is what it says.
    public struct Action: Equatable, Sendable {
        public enum Kind: String, Equatable, Sendable {
            /// A new run on the task (SR34's recovery) — the task tier.
            case startItAgain
            /// Re-send the last message: the conversation is resumable — the ordinary tier.
            case sendItAgain
            /// Open Machines & models for the session's runner/engine.
            case openProviders
            /// Open the runner this session is assigned to.
            case openRunner
            /// Hand the composer a reply about this run.
            case chatAboutThis
            /// The region check's three ways out (board 03): the same Claude Code on a credential
            /// Anthropic isn't behind, a workspace on another machine, and a check now.
            case otherProvider
            case moveSession
            case checkAgain
            /// Retry the workspace's failed clone (`POST /workspaces/:id/clone/retry`).
            case retryClone
        }

        public let kind: Kind
        public let label: String

        public init(kind: Kind, label: String) {
            self.kind = kind
            self.label = label
        }

        /// The press that answers the card, rather than the one that only looks around.
        public var primary: Bool {
            kind == .startItAgain || kind == .sendItAgain || kind == .otherProvider || kind == .retryClone
        }
    }

    /// §6.1's terminal state, as the DB spells it (`session_source_state_chk`).
    public static let refusedState = "REFUSED"

    /// §6.1's three resolved states eligible for a SOURCE refusal (SR45's Legacy split).
    public static let resolvedSourceStates: Set<String> = ["SELECTED", "PINNED", "REFUSED"]

    /// §10.1's code → fixAction table, mirroring `SOURCE_FIX_ACTIONS` in `src/shared/src/source.ts`.
    public static let sourceFixActions: [String: String] = [
        "PROJECT_CODEBASE_UNBOUND": "BIND_CODEBASE",
        "BASE_REPO_MISMATCH": "FIX_WORKSPACE_REPO",
        "SOURCE_AUTHORITY_UNREACHABLE": "RETRY_OR_FIX_CREDENTIALS",
        "SOURCE_REMOTE_MISSING": "FIX_WORKSPACE_REMOTE",
        "SOURCE_WORK_DIR_NOT_GIT": "CLONE_WORKSPACE_REPO",
        "BASE_REF_NOT_FOUND": "FIX_REF",
        "BASE_SHA_UNAVAILABLE": "RESTORE_COMMIT",
        "DEPENDENCY_BASE_NOT_LANDED": "SYNC_INTEGRATION_LINE",
        "WORKTREE_REQUIRED": "ENABLE_ISOLATION",
        "CHECKOUT_FAILED": "FIX_RUNNER_CHECKOUT",
        "SOURCE_PROTOCOL_UNSUPPORTED": "UPGRADE_RUNNER",
        "SOURCE_PIN_IMMUTABLE": "START_NEW_RUN",
        "CODEBASE_AUTHORITY_INVALID": "FIX_CODEBASE_CONFIG",
        "FORK_SOURCE_NOT_REACHABLE": "ASSIGN_ON_FORK_RUNNER",
        "FORK_IN_BOUND_PROJECT": "FORK_OUTSIDE_PROJECT",
    ]

    /// §10.3 SR50's one project blocker kind, which every SOURCE refusal routes to — this one
    /// spells the session state, that one routes the project's page.
    public static let unresolvedBlockerKind = "SOURCE_UNRESOLVED"

    /// Extract the terminal failure reason from a live SSE `STATUS` event when `status == FAILED`.
    public static func statusFailureReason(from ev: RunEvent) -> String? {
        guard ev.type == .status,
              ev.payload["status"]?.stringValue == RunStatus.failed.rawValue,
              let raw = ev.payload["reason"]?.stringValue?.trimmingCharacters(in: .whitespacesAndNewlines),
              !raw.isEmpty else { return nil }
        return raw
    }

    /// The card for a session whose engine never ran, or nil for a session this card has nothing
    /// to say about — one that never claimed a run, or one whose reason another card owns.
    /// `region` is where the session's machine's Claude connection last came out (`Runner.region`):
    /// the place a region refusal names, never read out of its sentence.
    public static func card(for session: Session, runnerName: String? = nil,
                            runnerVersion: String? = nil, region: RunnerRegionView? = nil,
                            now: Date = Date(), timeZone: TimeZone = .current,
                            l10n: OrbitL10n = OrbitL10n(.en)) -> Card? {
        let clone = session.agent?.cloneState != nil
            ? CloneInfo(repository: WorkspaceClone.repositoryOf(session.agent?.repoUrl),
                        error: session.agent?.cloneError)
            : nil
        return card(error: session.error,
                    sourceState: session.sourceState,
                    sourceRefusalCode: session.sourceRefusalCode,
                    sourceRefusalDetail: session.sourceRefusalDetail,
                    status: session.effectiveRunStatus,
                    runnerName: runnerName,
                    runnerVersion: runnerVersion,
                    region: region,
                    now: now,
                    timeZone: timeZone,
                    requestedByReader: AccountReader.isReader(session.standing?.requestedById),
                    sourceRef: session.sourceRef,
                    numTurns: session.numTurns,
                    engine: session.engine,
                    taskId: session.taskId,
                    queuedReason: session.queuedReason,
                    engineStartedAt: session.engineStartedAt,
                    retryPending: session.retryPending(now: now),
                    clone: clone,
                    l10n: l10n)
    }

    /// The same card from the facts themselves, for a caller that holds them one by one rather
    /// than holding the whole row (the console adopts the fields it needs by name).
    public static func card(error: String?, sourceState: String?, sourceRefusalCode: String?,
                            sourceRefusalDetail: SourceRefusalDetail?, status: RunStatus,
                            runnerName: String? = nil, runnerVersion: String? = nil,
                            region: RunnerRegionView? = nil,
                            now: Date = Date(), timeZone: TimeZone = .current,
                            requestedByReader: Bool = false,
                            sourceRef: String? = nil,
                            numTurns: Int? = nil,
                            engine: String? = nil,
                            taskId: String? = nil,
                            queuedReason: String? = nil,
                            engineStartedAt: String? = nil,
                            retryPending: Bool = false,
                            signedIn: Bool = false,
                            clone: CloneInfo? = nil,
                            l10n: OrbitL10n = OrbitL10n(.en)) -> Card? {
        // A refusal is terminal (§6.1 T8) and says so from its own column — or from a checkout-time
        // `<CODE>: <reason>` error on a `SELECTED`/`PINNED` session — whatever the run's status is.
        if let refused = refusalCard(error: error,
                                     sourceState: sourceState,
                                     sourceRef: sourceRef,
                                     code: sourceRefusalCode,
                                     detail: sourceRefusalDetail,
                                     status: status,
                                     taskId: taskId,
                                     runnerName: runnerName,
                                     l10n: l10n) {
            return refused
        }
        guard machineReasonStands(status: status) else { return nil }
        if status == .pending, let error, error.hasPrefix("Not signed in to "),
           error.contains(" on this runner. A session runs only on a login of the member who asked for it,") {
            return signInCard(error: error, requestedByReader: requestedByReader, l10n: l10n)
        }
        // `TeamKeyHoldCardView`'s.
        if status == .pending, NoTeamKey.of(error) != nil { return nil }
        if status != .pending && engineStartedAt != nil { return nil }
        if retryPending { return nil }
        if queuedReason == QueuedClone.cloning
            || queuedReason == QueuedDiskLow.reason
            || queuedReason == "runner_disk_busy"
            || queuedReason == QueuedMemoryLow.reason
            || queuedReason == SessionHoldReason.accountPaused.rawValue
            || queuedReason == SessionHoldReason.noTeamKey.rawValue {
            return nil
        }
        if queuedReason == QueuedClone.failed {
            return cloneFailedCard(machine: machineName(runnerName, l10n: l10n), clone: clone, l10n: l10n)
        }
        return machineCard(error: error,
                           runnerName: runnerName,
                           runnerVersion: runnerVersion,
                           status: status,
                           region: region,
                           now: now,
                           timeZone: timeZone,
                           numTurns: numTurns,
                           engine: engine,
                           taskId: taskId,
                           signedIn: signedIn,
                           l10n: l10n)
    }

    /// Whether a machine-side reason is still this session's news.
    ///
    /// A failed or queued run is where such a reason lives. A session that is running again has
    /// left it behind, and the row does not say so by itself: a claim keeps the previous run's
    /// `error` (the claim SQL clears it for two named sentences only), so the status is what says
    /// whether the reason still describes the state of things.
    public static func machineReasonStands(status: RunStatus) -> Bool {
        status == .failed || status == .pending
    }

    // MARK: - the refused SOURCE

    private static let checkoutRefusalRegex = try? NSRegularExpression(pattern: "^([A-Z][A-Z_]+): ([\\s\\S]+)$")
    private static let workDirRegex = try? NSRegularExpression(
        pattern: "\\bworking directory .+ (?:does not exist|is not a directory|is not usable: .+)$"
    )
    private static let upgradeRegex = try? NSRegularExpression(
        pattern: "requires (?:a newer |an? )?Orbit runner|update this runner first",
        options: [.caseInsensitive]
    )
    private static let signedOutRegex = try? NSRegularExpression(
        pattern: "needs authentication|failed to authenticate|signed out|not signed in",
        options: [.caseInsensitive]
    )
    private static let notInstalledRegex = try? NSRegularExpression(
        pattern: "isn’t installed|isn't installed|not installed",
        options: [.caseInsensitive]
    )

    private static func checkoutRefusal(sourceState: String?, error: String?) -> (code: String, reason: String)? {
        guard let sourceState, resolvedSourceStates.contains(sourceState),
              let trimmed = error?.trimmingCharacters(in: .whitespacesAndNewlines),
              !trimmed.isEmpty,
              let regex = checkoutRefusalRegex,
              let match = regex.firstMatch(in: trimmed, range: NSRange(trimmed.startIndex..., in: trimmed)),
              let codeRange = Range(match.range(at: 1), in: trimmed),
              let reasonRange = Range(match.range(at: 2), in: trimmed) else {
            return nil
        }
        let code = String(trimmed[codeRange])
        guard sourceFixActions[code] != nil else { return nil }
        return (code: code, reason: trimmed[reasonRange].trimmingCharacters(in: .whitespacesAndNewlines))
    }

    /// The refusal's card, from the row the server wrote (or the checkout-time `<CODE>: <reason>`
    /// error on a `SELECTED`/`PINNED` session): the code, the ref and the runner's own words.
    static func refusalCard(error: String? = nil,
                            sourceState: String?,
                            sourceRef: String? = nil,
                            code: String?,
                            detail: SourceRefusalDetail?,
                            status: RunStatus = .failed,
                            taskId: String? = nil,
                            runnerName: String? = nil,
                            l10n: OrbitL10n = OrbitL10n(.en)) -> Card? {
        typealias P = OrbitL10n.Projects
        let byCode = checkoutRefusal(sourceState: sourceState, error: error)
        guard sourceState == refusedState || byCode != nil else { return nil }
        let effectiveCode = code ?? byCode?.code
        let ref = sourceRef ?? detail?.ref
        let fixAction = detail?.fixAction ?? effectiveCode.flatMap { sourceFixActions[$0] }

        // The design's words for the one code the incident that prompted this card actually had
        // (`BASE_REF_NOT_FOUND`, whose fixAction is FIX_REF): a project's integration line is
        // created by its first landing, so before that landing the ref does not exist.
        let prose = refusalProse(fixAction, l10n: l10n)
        var lines: [String] = []
        if let effectiveCode, !effectiveCode.isEmpty { lines.append(effectiveCode) }
        if let ref, !ref.isEmpty { lines.append(ref) }
        if let said = detail?.said ?? byCode?.reason, !said.isEmpty { lines.append(said) }

        let isTask = taskId != nil
        let actions = isTask
            ? [Action(kind: .startItAgain, label: l10n.t(P.runnerNeverStartAgain)),
               Action(kind: .chatAboutThis, label: chatAction(l10n))]
            : [Action(kind: .sendItAgain, label: l10n.t(P.runnerNeverSendAgain)),
               Action(kind: .chatAboutThis, label: chatAction(l10n))]
        let footer = isTask
            ? l10n.t(P.runStartTaskFoot)
            : l10n.t(status == .failed ? endedFoot : waitingFoot)
        if fixAction == "CLONE_WORKSPACE_REPO" {
            return Card(why: l10n.t(P.runnerNeverNotCheckout, ["machine": .text(machineName(runnerName, l10n: l10n))]),
                        body: nextStep(fixAction: fixAction, ref: ref, l10n: l10n),
                        lines: lines,
                        actions: [Action(kind: .chatAboutThis, label: chatAction(l10n))],
                        footer: footer,
                        cause: .sourceRefused)
        }
        return Card(why: prose.why,
                    body: prose.body,
                    lines: lines,
                    actions: actions,
                    footer: footer,
                    cause: .sourceRefused)
    }

    /// The two lines of prose, by §10.1's `fixAction` — the same key the next step is on, so the
    /// card cannot pair one action's explanation with another's advice.
    static func refusalProse(_ fixAction: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> (why: String, body: String) {
        typealias P = OrbitL10n.Projects
        func say(_ why: String, _ body: String) -> (why: String, body: String) { (l10n.t(why), l10n.t(body)) }
        switch fixAction {
        case "FIX_REF":
            return say(P.runStartFixRefWhy, P.runStartFixRefBody)
        case "SYNC_INTEGRATION_LINE":
            return say(P.runStartSyncLineWhy, P.runStartSyncLineBody)
        case "RESTORE_COMMIT":
            return say(P.runStartRestoreCommitWhy, P.runStartRestoreCommitBody)
        case "ENABLE_ISOLATION":
            return say(P.runStartIsolationWhy, P.runStartIsolationBody)
        case "FIX_RUNNER_CHECKOUT":
            return say(P.runStartRunnerCheckoutWhy, P.runStartRunnerCheckoutBody)
        case "BIND_CODEBASE":
            return say(P.runStartBindWhy, P.runStartBindBody)
        case "FIX_WORKSPACE_REPO":
            return say(P.runStartWrongRepoWhy, P.runStartWrongRepoBody)
        case "RETRY_OR_FIX_CREDENTIALS":
            return say(P.runStartCredentialsWhy, P.runStartCredentialsBody)
        case "CLONE_WORKSPACE_REPO":
            return (l10n.t(P.projectRefusedNoCheckout), nextStep(fixAction: fixAction, ref: nil, l10n: l10n))
        case "FIX_WORKSPACE_REMOTE":
            return say(P.runStartRemoteWhy, P.runStartRemoteBody)
        case "FIX_CODEBASE_CONFIG":
            return say(P.runStartConfigWhy, P.runStartConfigBody)
        case "UPGRADE_RUNNER":
            return say(P.projectRefusedOldRunner, P.runStartUpgradeRunnerBody)
        case "START_NEW_RUN":
            return say(P.projectRefusedClosedBaseline, P.runStartNewRunBody)
        case "ASSIGN_ON_FORK_RUNNER":
            return say(P.projectRefusedForkRunner, P.runStartForkRunnerBody)
        case "FORK_OUTSIDE_PROJECT":
            return say(P.projectRefusedForkOutside, P.runStartForkOutsideBody)
        default:
            return say(P.runStartDefaultWhy, P.runStartDefaultBody)
        }
    }

    /// §10.1's one sentence for the next step, in the server's own words.
    ///
    /// A port of `dispatchRefusalNextStep` (`src/shared/src/source-refusal.ts`), which is what the
    /// task's comment and the coordinator's message say about the same refusal. Both read the same
    /// catalog keys, so `SessionRunStartCopyParityTests` checks the server's file names each key
    /// this switch renders.
    public static func nextStep(fixAction: String?, ref: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        typealias P = OrbitL10n.Projects
        switch fixAction {
        case "SYNC_INTEGRATION_LINE":
            let line = ref.map { l10n.t(P.taskRefusalLineNamed, ["ref": .text(branchName($0))]) }
                ?? l10n.t(P.taskRefusalLineUnnamed)
            return l10n.t(P.taskRefusalSyncLine, ["line": .text(line)])
        case "FIX_REF":
            return ref.map { l10n.t(P.taskRefusalFixRef, ["ref": .text($0)]) } ?? l10n.t(P.taskRefusalFixRefUnnamed)
        case "RESTORE_COMMIT": return l10n.t(P.taskRefusalRestoreCommit)
        case "ENABLE_ISOLATION": return l10n.t(P.taskRefusalEnableIsolation)
        case "FIX_RUNNER_CHECKOUT": return l10n.t(P.taskRefusalRunnerCheckout)
        case "RETRY_OR_FIX_CREDENTIALS": return l10n.t(P.taskRefusalCredentials)
        case "CLONE_WORKSPACE_REPO": return l10n.t(P.taskRefusalCloneRepo)
        case "FIX_WORKSPACE_REMOTE": return l10n.t(P.taskRefusalFixRemote)
        case "BIND_CODEBASE": return l10n.t(P.taskRefusalBindCodebase)
        case "FIX_WORKSPACE_REPO": return l10n.t(P.taskRefusalFixRepo)
        case "UPGRADE_RUNNER": return l10n.t(P.taskRefusalUpgradeRunner)
        case "START_NEW_RUN": return l10n.t(P.taskRefusalNewRun)
        case "FIX_CODEBASE_CONFIG": return l10n.t(P.taskRefusalFixConfig)
        case "ASSIGN_ON_FORK_RUNNER": return l10n.t(P.taskRefusalForkRunner)
        case "FORK_OUTSIDE_PROJECT": return l10n.t(P.taskRefusalForkOutside)
        default: return l10n.t(P.taskRefusalDefault)
        }
    }

    /// The branch a full ref names, the way the server spells it (`branchName`,
    /// `projects/project-criterion-landing.ts`): a ref outside `refs/heads/` comes back whole.
    static func branchName(_ ref: String) -> String {
        ref.hasPrefix("refs/heads/") ? String(ref.dropFirst("refs/heads/".count)) : ref
    }

    // MARK: - the failed workspace clone

    static func cloneFailedCard(machine: String, clone: CloneInfo?, l10n: OrbitL10n = OrbitL10n(.en)) -> Card {
        typealias P = OrbitL10n.Projects
        let repository = clone?.repository?.trimmingCharacters(in: .whitespacesAndNewlines)
        let why: String
        if let repository, !repository.isEmpty {
            why = l10n.t(P.runnerNeverCloneFailed, ["machine": .text(machine), "repository": .text(repository)])
        } else {
            why = l10n.t(P.runnerNeverCloneFailedUnnamed, ["machine": .text(machine)])
        }
        let detail = clone?.error?.trimmingCharacters(in: .whitespacesAndNewlines)
        let lines = detail.flatMap { $0.isEmpty ? nil : [$0] } ?? []
        return Card(why: why,
                    body: l10n.t(P.runnerNeverCloneBody),
                    lines: lines,
                    actions: [Action(kind: .retryClone, label: l10n.t(P.runnerNeverRetryClone)),
                              Action(kind: .openRunner, label: l10n.t(P.runnerNeverOpenRunner))],
                    footer: l10n.t(waitingFoot),
                    cause: .workspaceCloneFailed)
    }

    // MARK: - a team's session waiting for its requester's sign-in

    /// The server's sentence alone (docs/team-design.md §6.2). Only the one who asked for the session can sign in for it, so
    /// only they are given the way to the runner's page, and only where signing in is what starts it.
    static func signInCard(error: String, requestedByReader: Bool, l10n: OrbitL10n) -> Card {
        let waits = NoLoginHere.of(error)
        return Card(why: "", body: waits?.text(l10n) ?? error,
                    actions: requestedByReader && (waits?.signInHelps ?? error.contains("once they sign in on the runner's page"))
                        ? [Action(kind: .openRunner, label: l10n.t(OrbitL10n.Sessions.failureActionOpenTheRunner))] : [],
                    cause: .waitingForSignIn, title: l10n.t(OrbitL10n.Sessions.noLoginHereTitle))
    }

    // MARK: - the machine side

    /// Every reason here is the runner's own sentence arriving as `session.error`, recognized
    /// rather than composed. The sentences themselves are read from `EngineAuth` / `DshRuntime`
    /// (the modules that mirror web's repair cards) and from the server's own claim errors
    /// (`runner-provider-support.ts`), so a row and this card cannot drift apart.
    static func machineCard(error rawError: String?, runnerName: String?,
                            runnerVersion: String?, status: RunStatus = .failed,
                            region: RunnerRegionView? = nil,
                            now: Date = Date(), timeZone: TimeZone = .current,
                            numTurns: Int? = nil, engine: String? = nil,
                            taskId: String? = nil, signedIn: Bool = false,
                            l10n: OrbitL10n = OrbitL10n(.en)) -> Card? {
        typealias P = OrbitL10n.Projects
        let error = rawError?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if error.isEmpty && status != .failed { return nil }

        let machine = machineName(runnerName, l10n: l10n)
        let named: [String: OrbitL10n.Argument] = ["machine": .text(machine)]
        let task = taskId != nil
        let retryAction = task
            ? Action(kind: .startItAgain, label: l10n.t(P.runnerNeverStartAgain))
            : Action(kind: .sendItAgain, label: l10n.t(P.runnerNeverSendAgain))
        let openRunner = Action(kind: .openRunner, label: l10n.t(P.runnerNeverOpenRunner))

        // Before anything read by pattern: the region refusal is the only reason here with a code of
        // its own, and the machine's name in its sentence could hold any of the words the tests below
        // look for (web's `machineCause`).
        if !error.isEmpty && ClaudeRegion.isRegionError(error) {
            return regionCard(error: error, machine: machine, status: status, region: region, now: now,
                              timeZone: timeZone, l10n: l10n)
        }

        // Also before the patterns, for the path it quotes (web's `PROJECT_CONFIG_REFUSED`). Orbit refused on
        // purpose, and the same message is refused the same way until the checkout or the mode changes, so
        // sending it again is not offered. A run whose engine spoke before the refusal did start, and a queued
        // row can still carry the last run's: neither is this card's, and the transcript has the refusal.
        if let named = projectConfigRefused(error) {
            // Not a refusal: a checkout the runner could not read ("cannot safely inspect …") is re-sent, on the
            // transcript's auto-retry card.
            if EngineErrors.isUsageLimitErrorText(error) || EngineErrors.isRetryableApiErrorText(error) { return nil }
            guard status == .failed else { return nil }
            return Card(why: l10n.t(P.runnerNeverProjectConfig, ["name": .text(named)]),
                        body: error,
                        actions: [Action(kind: .openRunner, label: l10n.t(P.runnerNeverOpenRunner))],
                        footer: l10n.t(waitingFoot),
                        cause: .projectConfigRefused)
        }

        // Next: the sentence quotes a path, and the words the tests below look for can be in a folder's name.
        if !error.isEmpty, let workDir = matchText(workDirRegex, in: error) {
            return Card(why: l10n.t(P.runnerNeverWorkDir, named),
                        body: "",
                        lines: [workDir],
                        actions: [retryAction, openRunner],
                        footer: l10n.t(endedFoot),
                        cause: .workDir)
        }

        // Platform / Node incompatibility for DeepSeek Harness (web `ENGINE_UNSUPPORTED`).
        if !error.isEmpty && DshRuntime.repair(error) == .unsupportedPlatform {
            return Card(why: l10n.t(P.runnerNeverDshCantRun, named),
                        body: l10n.t(OrbitL10n.Sessions.transcriptDshUnsupportedDesc),
                        actions: [openRunner],
                        footer: l10n.t(waitingFoot),
                        cause: .engineUnsupported)
        }

        // An Antigravity or DeepSeek Harness engine repair already has a card of its own on this
        // page. One fact, one card (see the type's note).
        if !error.isEmpty && (EngineAuth.antigravityRepair(error) != nil || DshRuntime.repair(error) != nil) {
            return nil
        }

        if !error.isEmpty && isRunnerOffline(error) {
            return Card(why: l10n.t(P.runnerNeverOffline),
                        body: l10n.t(P.runnerNeverOfflineBody, named),
                        lines: [l10n.t(OrbitL10n.Sessions.consoleDisconnectedTip)],
                        actions: [retryAction,
                                  Action(kind: .chatAboutThis, label: chatAction(l10n))],
                        footer: l10n.t(P.runStartMessageFoot),
                        cause: .runnerOffline)
        }

        if !error.isEmpty && isRuntimeNotInitialized(error) {
            return Card(why: l10n.t(P.runnerNeverDied),
                        body: l10n.t(P.runStartDiedBody, named),
                        lines: [error],
                        actions: [retryAction, openRunner],
                        footer: l10n.t(endedFoot),
                        cause: .engineDied)
        }

        if !error.isEmpty {
            if let upgrade = runnerUpgrade(error, l10n: l10n) {
                return Card(why: EngineAuth.antigravityTitle(.updateRunner, runnerName: runnerName, l10n: l10n),
                            body: l10n.t(P.runStartUpgradeBody, [
                                "machine": .text(machine),
                                "version": .text(runnerVersion?.isEmpty == false ? runnerVersion!
                                                 : l10n.t(OrbitL10n.Sessions.transcriptUnknownVersion)),
                                "engine": .text(upgrade.engine), "needs": .text(upgrade.needs)]),
                            actions: [openRunner],
                            footer: l10n.t(P.runStartMessageFoot),
                            cause: .runnerUpgrade)
            }
            if matches(upgradeRegex, in: error) {
                return Card(why: EngineAuth.antigravityTitle(.updateRunner, runnerName: runnerName, l10n: l10n),
                            body: "\(error) \(l10n.t(P.runnerNeverUpgradeClause))",
                            actions: [openRunner],
                            footer: l10n.t(waitingFoot),
                            cause: .runnerUpgrade)
            }
        }

        if !error.isEmpty && !EngineErrors.isConnectionFailureText(error) && matches(signedOutRegex, in: error) {
            let ready = signedIn && status != .pending
            let cli = engine.flatMap { $0.isEmpty ? nil : ProviderEngines.cliName($0) } ?? l10n.t(P.runnerNeverThisEngine)
            let openProviders = Action(kind: .openProviders, label: l10n.t(OrbitL10n.Sessions.consoleManagedOpenMachines))
            let why: String
            if ready {
                if let runnerName, !runnerName.isEmpty {
                    why = l10n.t(P.runnerNeverSignedInOn, ["engine": .text(cli), "machine": .text(runnerName)])
                } else {
                    why = l10n.t(P.runnerNeverSignedIn, ["engine": .text(cli)])
                }
            } else {
                why = l10n.t(P.runnerNeverNeedsAuth, ["engine": .text(cli)])
            }
            return Card(why: why,
                        body: ready
                            ? l10n.t(task ? P.runnerNeverReadyStart : P.runnerNeverReadySend)
                            : error,
                        actions: ready ? [retryAction, openProviders] : [openProviders, retryAction],
                        footer: l10n.t(waitingFoot),
                        cause: .engineSignedOut)
        }

        if !error.isEmpty {
            if let installed = notInstalled(error) {
                return Card(why: l10n.t(P.runStartNotInstalled, ["engine": .text(installed), "machine": .text(machine)]),
                            body: l10n.t(status == .pending ? P.runnerNeverInstallWaiting : OrbitL10n.Sessions.transcriptInstallFromMachines),
                            actions: [openRunner],
                            footer: l10n.t(P.runStartMessageFoot),
                            cause: .engineNotInstalled)
            }
            if matches(notInstalledRegex, in: error) {
                let cli = engine.flatMap { $0.isEmpty ? nil : ProviderEngines.cliName($0) } ?? l10n.t(P.runnerNeverThisEngine)
                return Card(why: l10n.t(P.runStartNotInstalled, ["engine": .text(cli), "machine": .text(machine)]),
                            body: l10n.t(status == .pending ? P.runnerNeverInstallWaiting : OrbitL10n.Sessions.transcriptInstallFromMachines),
                            actions: [openRunner],
                            footer: l10n.t(P.runStartMessageFoot),
                            cause: .engineNotInstalled)
            }
        }

        // A failure that Transcript already renders as an AutoRetryCard owns its own card even on a
        // 0-turn run whose auto-retry is off or spent.
        if !error.isEmpty
            && (EngineErrors.isUsageLimitErrorText(error) || EngineErrors.isRetryableApiErrorText(error)) {
            return nil
        }

        // Nothing named a cause and the run is over with 0 completed turns: the engine never spoke.
        if status == .failed && (numTurns ?? 0) == 0 {
            return Card(why: l10n.t(P.runnerNeverDied),
                        body: error.isEmpty ? l10n.t(P.runnerNeverDiedBody) : "",
                        lines: error.isEmpty ? [] : [error],
                        actions: [retryAction, openRunner],
                        footer: l10n.t(endedFoot),
                        cause: .engineDied)
        }

        return nil
    }

    /// The runner's refusal to start Antigravity on a checkout's own `.agents` configuration, and what it names:
    /// runner-go `inspectAntigravityProjectConfig`'s three sentences, read as the web card reads them.
    static let projectConfigSentences = [
        #"^Antigravity didn't start\. (.+) defines .+ that run outside this session's permission checks\."#,
        #"^cannot safely inspect (the checkout's \.agents configuration): "#,
        #"^cannot safely inspect (.+[\\/]\.agents[\\/](?:hooks\.json|mcp_config\.json|plugins\.json|plugins)): "#,
    ]

    /// What an Antigravity `.agents` refusal names — the file, or the configuration as a whole — or nil for any
    /// other error.
    static func projectConfigRefused(_ error: String) -> String? {
        for sentence in projectConfigSentences {
            if let regex = try? NSRegularExpression(pattern: sentence),
               let match = regex.firstMatch(in: error, range: NSRange(error.startIndex..., in: error)),
               let named = Range(match.range(at: 1), in: error) {
                return String(error[named])
            }
        }
        return nil
    }

    // MARK: - the Claude region

    /// The web card's two feet, word for word (`RunNeverStartedCard.tsx`'s `waitingFoot` and
    /// `endedFoot`), as catalog keys: the region card's, whose message still waits — or, from a control plane that
    /// predates the hold, whose run it failed.
    static let waitingFoot = OrbitL10n.Projects.runnerNeverWaitingFoot
    static let endedFoot = OrbitL10n.Projects.runnerNeverEndedFoot

    /// An Anthropic-bound Claude turn this machine's runner refused because its connection to
    /// Anthropic is in a region Anthropic doesn't offer Claude in (docs/claude-region-check-contract.md
    /// §9–§11): the control plane holds the session in the queue, with the refusal in its error. The
    /// web's `regionUnsupported`, board 03's card.
    static func regionCard(error: String, machine: String, status: RunStatus, region: RunnerRegionView?,
                           now: Date, timeZone: TimeZone, l10n: OrbitL10n) -> Card? {
        if status == .failed && ClaudeRegion.isStoppedSentence(error) { return nil }
        var lines: [String] = []
        let body: String
        if let region, region.blocked, let name = region.name, !name.isEmpty {
            // Ukraine's excluded regions carry their own code (UA-43): the country alone is a listed one.
            lines.append(ClaudeRegionCopy.claudeRegionSubject(code: region.regionCode ?? region.country))
            if let checked = region.checkedAt,
               let when = ProviderPools.formatResetTime(checked, now: now, timeZone: timeZone, l10n: l10n) {
                lines.append(ClaudeRegionCopy.claudeRegionChecked(when: when, region: name,
                                                                  viaProxy: region.viaProxy == true, l10n: l10n))
            }
            body = ClaudeRegionCopy.claudeRegionConnectionIsIn(machine: machine, region: name, l10n: l10n)
        } else {
            lines.append(ClaudeRegionCopy.claudeRegionSubject(code: nil))
            let colon = error.firstIndex(of: ":").map { error.index(after: $0) } ?? error.startIndex
            body = error[colon...].trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return Card(why: ClaudeRegionCopy.claudeRegionCantUseAnthropicOn(machine: machine, l10n: l10n),
                    body: body, lines: lines,
                    actions: [Action(kind: .otherProvider, label: ClaudeRegionCopy.useAnotherProvider(l10n)),
                              Action(kind: .moveSession, label: ClaudeRegionCopy.moveToAnotherMachine(l10n)),
                              Action(kind: .checkAgain, label: ClaudeRegionCopy.checkAgain(l10n))],
                    // Held, the message is still queued; a control plane that predates the hold failed the run.
                    footer: l10n.t(status == .failed ? endedFoot : waitingFoot),
                    link: Link(label: ClaudeRegionCopy.supportedRegions(l10n),
                               url: ClaudeRegionCopy.CLAUDE_REGION_SUPPORTED_REGIONS_URL),
                    cause: .regionUnsupported)
    }

    private static func matches(_ regex: NSRegularExpression?, in text: String) -> Bool {
        matchText(regex, in: text) != nil
    }

    private static func matchText(_ regex: NSRegularExpression?, in text: String) -> String? {
        guard let regex,
              let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              let range = Range(match.range, in: text) else { return nil }
        return String(text[range])
    }

    /// The word web and this client both use for a run the reaper ended because the machine
    /// stopped reporting (`SessionStatusGlyph`, `WorkspaceView.tsx`). A reaped run's `error` is
    /// the server's bare `runner offline`.
    static func isRunnerOffline(_ error: String) -> Bool {
        error.lowercased().contains("offline")
    }

    /// Reaper startup watchdog (`<engine> runtime not initialized`, e.g. `antigravity runtime not initialized`):
    /// the engine process never reported its initial conversation id within the startup budget (web's `ENGINE_DIED`).
    static func isRuntimeNotInitialized(_ error: String) -> Bool {
        error.lowercased().hasSuffix(" runtime not initialized")
    }

    /// The engine a not-installed failure names, when that is what the runner said. The runner's
    /// sentence is `<name> isn't installed on this runner and installing it failed (…)`, and the
    /// name in it is the CLI's own — taken from the sentence rather than from a second list here.
    static func notInstalled(_ error: String) -> String? {
        guard let range = error.range(of: " isn't installed on this runner") else { return nil }
        let name = String(error[error.startIndex..<range.lowerBound])
        return name.isEmpty ? nil : name
    }

    /// The engine and the release it wants, out of the server's claim sentences
    /// (`runner-provider-support.ts`): `OpenCode requires Orbit runner 0.1.82 or newer; update this
    /// runner first`, and Antigravity's and Harness's unversioned twins. Reading the number out of
    /// the sentence keeps the card from carrying a version of its own that would go stale.
    static func runnerUpgrade(_ error: String, l10n: OrbitL10n = OrbitL10n(.en)) -> (engine: String, needs: String)? {
        let suffix = "; update this runner first"
        guard error.hasSuffix(suffix),
              let marker = error.range(of: " requires ") else { return nil }
        let engine = String(error[error.startIndex..<marker.lowerBound])
        guard !engine.isEmpty else { return nil }
        let requirement = String(error[marker.upperBound..<error.index(error.endIndex, offsetBy: -suffix.count)])
        if let version = requirement.range(of: "Orbit runner "), requirement.hasSuffix(" or newer") {
            let number = String(requirement[version.upperBound..<requirement.index(requirement.endIndex, offsetBy: -" or newer".count)])
            return (engine, l10n.t(OrbitL10n.Projects.runStartVersionOrNewer, ["version": .text(number)]))
        }
        return (engine, l10n.t(OrbitL10n.Projects.runStartNewerRelease))
    }

    /// What the view prints for a session's machine, in the words the rest of the app uses
    /// (`EngineAuth`'s own fallback).
    static func machineName(_ name: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        name?.isEmpty == false ? name! : l10n.t(OrbitL10n.Sessions.transcriptThisRunner)
    }

    /// `Approvals.chatAction` — the same press, with the same word, as every other card that hands
    /// a reply to the composer.
    public static func chatAction(_ l10n: OrbitL10n = OrbitL10n(.en)) -> String { l10n.t(OrbitL10n.Sessions.ownerRequestChat) }
}

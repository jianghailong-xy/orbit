import Foundation

/// Why a failed session failed, as every session payload carries it (`failureReason`,
/// contracts/session-state.contract.json failureFields). The server derives it; a client never
/// re-derives it from text. A `class` this build does not know reads as unclassified — the generic
/// "This run failed" — exactly like a nil one (`knownFailureClass`, the contract's own rule).
public struct SessionFailureReason: Codable, Equatable, Sendable {
    /// Who acts next, in `SessionFailureCopy.Class`'s raw spellings; nil when nothing classifies it.
    public let `class`: String?
    /// The fact that decided the class: Orbit's code, the provider's kind or the source refusal
    /// code; `UNCLASSIFIED` when the writer named none; nil for an old row that recorded none.
    public let code: String?
    /// The provider's own words, when it gave any. The full error text stays in `Session.error`.
    public let said: String?
    /// Running the same thing again can succeed: false for REQUEST and POLICY_GATE.
    public let canRetry: Bool

    public init(class: String?, code: String?, said: String?, canRetry: Bool = true) {
        self.class = `class`
        self.code = code
        self.said = said
        self.canRetry = canRetry
    }
}

/// What every client says for each failure class: the card in the conversation, the mark in the
/// session list and the header, and the phone alert (the board the owner approved on 2026-12-18,
/// docs/mocks/session-failure-cards, with its two fixes). A port of @orbit/shared's
/// `sessionFailureCopy.ts`; `sessionFailureCopy.golden.json` holds the same table as data and
/// `SessionFailureCopyParityTests` asserts this file against it row by row. Change a word here and
/// in every implementation together.
public enum SessionFailureCopy {

    /// The classes this build draws a card and a mark for (shared `SESSION_FAILURE_CLASSES`).
    public enum Class: String, Equatable, Sendable, CaseIterable {
        case harness = "HARNESS"
        case providerLimit = "PROVIDER_LIMIT"
        case providerUnavailable = "PROVIDER_UNAVAILABLE"
        case auth = "AUTH"
        case setup = "SETUP"
        case request = "REQUEST"
        case taskCheck = "TASK_CHECK"
        case policyGate = "POLICY_GATE"
    }

    /// The class as one this build knows, else nil: a class a newer server added draws the generic
    /// card and mark (the contract's unknown-value rule).
    public static func knownClass(_ value: String?) -> Class? {
        value.flatMap(Class.init(rawValue:))
    }

    // MARK: - the marks

    /// The glyph a mark draws: the x of Failed, the hand of Needs you, or a clock for a failure
    /// that is only a wait (the board's first fix: grey waits use a clock, never the x).
    public enum MarkIcon: String, Equatable, Sendable {
        case x, hand, clock
    }

    /// The mark a failure class draws in place of the red Failed (shared `SESSION_FAILURE_MARKS`).
    public struct Mark: Equatable, Sendable {
        public let word: String
        public let tone: Tone
        public let icon: MarkIcon
    }

    /// The card's colour and icon: red x, amber warning, grey clock.
    public enum Tone: String, Equatable, Sendable {
        case red, amber, grey
    }

    public static let marks: [Class: Mark] = [
        .harness: Mark(word: "Orbit error", tone: .red, icon: .x),
        .providerLimit: Mark(word: "Limit reached", tone: .grey, icon: .clock),
        .providerUnavailable: Mark(word: "Provider unavailable", tone: .grey, icon: .clock),
        .auth: Mark(word: "Sign-in needed", tone: .amber, icon: .hand),
        .setup: Mark(word: "Setup needed", tone: .amber, icon: .hand),
        .request: Mark(word: "Message refused", tone: .amber, icon: .hand),
        .taskCheck: Mark(word: "Check failed", tone: .red, icon: .x),
        .policyGate: Mark(word: "Waiting for prerequisite", tone: .grey, icon: .clock),
    ]

    /// AUTH's mark when the account itself needs something (a top-up, a payment method) rather than
    /// a sign-in (shared `ACCOUNT_NEEDS_ACTION`).
    public static let accountNeedsAction = Mark(word: "Account needs action", tone: .amber, icon: .hand)

    /// Signed in, but the provider wants the account itself changed.
    static func needsAccountAction(_ reason: SessionFailureReason?) -> Bool {
        knownClass(reason?.class) == .auth && reason?.code == "ACCOUNT_ACTION_REQUIRED"
    }

    public static let markKeys: [Class: String] = [
        .harness: OrbitL10n.Sessions.failureMarkOrbitError,
        .providerLimit: OrbitL10n.Sessions.failureMarkLimitReached,
        .providerUnavailable: OrbitL10n.Sessions.failureMarkProviderUnavailable,
        .auth: OrbitL10n.Sessions.failureMarkSignInNeeded,
        .setup: OrbitL10n.Sessions.failureMarkSetupNeeded,
        .request: OrbitL10n.Sessions.failureMarkMessageRefused,
        .taskCheck: OrbitL10n.Sessions.failureMarkCheckFailed,
        .policyGate: OrbitL10n.Sessions.failureMarkWaitingForPrerequisite,
    ]

    /// The mark of a failure's class, or nil when the plain red Failed stays: no class, an unknown
    /// one, an older server (shared `sessionFailureMark`).
    public static func mark(for reason: SessionFailureReason?, l10n: OrbitL10n = OrbitL10n(.en)) -> Mark? {
        if needsAccountAction(reason) {
            return Mark(word: l10n.t(OrbitL10n.Sessions.failureMarkAccountNeedsAction),
                        tone: accountNeedsAction.tone, icon: accountNeedsAction.icon)
        }
        guard let cls = knownClass(reason?.class), let base = marks[cls] else { return nil }
        guard let key = markKeys[cls] else { return base }
        return Mark(word: l10n.t(key), tone: base.tone, icon: base.icon)
    }

    // MARK: - the actions and details

    /// A press a card can offer (shared `SESSION_FAILURE_ACTION_LABELS`). `autoRetry` is a switch,
    /// not a button. `retryOnModel`'s `{model}` is the composer's next model.
    public enum Action: String, Equatable, Sendable, CaseIterable {
        case tryNow = "TRY_NOW"
        case turnOffAutoRetry = "TURN_OFF_AUTO_RETRY"
        case tryAgain = "TRY_AGAIN"
        case continueRun = "CONTINUE"
        case chatAboutThis = "CHAT_ABOUT_THIS"
        case autoRetry = "AUTO_RETRY"
        case switchAccountOrModel = "SWITCH_ACCOUNT_OR_MODEL"
        case retryOnModel = "RETRY_ON_MODEL"
        case openMachinesAndModels = "OPEN_MACHINES_AND_MODELS"
        /// The key's own page, which shows its account's balance.
        case viewKeyAndBalance = "VIEW_KEY_AND_BALANCE"
        case openTheRunner = "OPEN_THE_RUNNER"
        case startItAgain = "START_IT_AGAIN"
        case editMessage = "EDIT_MESSAGE"
        case showDetails = "SHOW_DETAILS"
        case viewCheckOutput = "VIEW_CHECK_OUTPUT"
        case openThePrerequisite = "OPEN_THE_PREREQUISITE"

        public var labelKey: String {
            switch self {
            case .tryNow: return OrbitL10n.Sessions.failureActionTryNow
            case .turnOffAutoRetry: return OrbitL10n.Sessions.failureActionTurnOffAutoRetry
            case .tryAgain: return OrbitL10n.Sessions.failureActionTryAgain
            case .continueRun: return OrbitL10n.Sessions.failureActionContinue
            case .chatAboutThis: return OrbitL10n.Sessions.failureActionChatAboutThis
            case .autoRetry: return OrbitL10n.Sessions.failureActionAutoRetry
            case .switchAccountOrModel: return OrbitL10n.Sessions.failureActionSwitchAccountOrModel
            case .retryOnModel: return OrbitL10n.Sessions.failureActionRetryOnModel
            case .openMachinesAndModels: return OrbitL10n.Sessions.failureActionOpenMachinesAndModels
            case .viewKeyAndBalance: return OrbitL10n.Sessions.failureActionViewKeyAndBalance
            case .openTheRunner: return OrbitL10n.Sessions.failureActionOpenTheRunner
            case .startItAgain: return OrbitL10n.Sessions.failureActionStartItAgain
            case .editMessage: return OrbitL10n.Sessions.failureActionEditMessage
            case .showDetails: return OrbitL10n.Sessions.failureActionShowDetails
            case .viewCheckOutput: return OrbitL10n.Sessions.failureActionViewCheckOutput
            case .openThePrerequisite: return OrbitL10n.Sessions.failureActionOpenThePrerequisite
            }
        }

        public var label: String { label(OrbitL10n(.en)) }

        public func label(_ l10n: OrbitL10n, model: String? = nil) -> String {
            if self == .retryOnModel {
                return l10n.t(labelKey, ["model": .text(model ?? "{model}")])
            }
            return l10n.t(labelKey)
        }
    }

    /// The rows under Show details, on every card (shared `SESSION_FAILURE_DETAILS`).
    public enum Details {
        public static let summary = "Show details"
        public static let code = "Code:"
        public static let sessionId = "Session id:"
        public static let copy = "Copy"

        public static func summary(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.failureActionShowDetails) }
        public static func hide(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.failureActionHideDetails) }
        public static func code(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.failureDetailsCode) }
        public static func sessionId(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.failureDetailsSessionId) }
        public static func copy(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Sessions.failureDetailsCopy) }
    }

    // MARK: - the card

    /// A refused start's one-line diagnosis key, per fixAction (shared `SOURCE_FIX_ACTION_WHY_KEYS`).
    static let fixActionWhyKeys: [String: String] = [
        "BIND_CODEBASE": OrbitL10n.Projects.projectRefusedBindCodebase,
        "FIX_WORKSPACE_REPO": OrbitL10n.Projects.projectRefusedWorkspaceRepo,
        "RETRY_OR_FIX_CREDENTIALS": OrbitL10n.Projects.projectRefusedCredentials,
        "CLONE_WORKSPACE_REPO": OrbitL10n.Projects.projectRefusedNoCheckout,
        "FIX_WORKSPACE_REMOTE": OrbitL10n.Projects.projectRefusedRemote,
        "FIX_REF": OrbitL10n.Projects.projectRefusedRef,
        "RESTORE_COMMIT": OrbitL10n.Projects.projectRefusedCommit,
        "SYNC_INTEGRATION_LINE": OrbitL10n.Projects.projectRefusedSync,
        "ENABLE_ISOLATION": OrbitL10n.Projects.projectRefusedIsolation,
        "FIX_RUNNER_CHECKOUT": OrbitL10n.Projects.projectRefusedRunnerCheckout,
        "UPGRADE_RUNNER": OrbitL10n.Projects.projectRefusedOldRunner,
        "START_NEW_RUN": OrbitL10n.Projects.projectRefusedClosedBaseline,
        "FIX_CODEBASE_CONFIG": OrbitL10n.Projects.projectRefusedCodebaseConfig,
        "ASSIGN_ON_FORK_RUNNER": OrbitL10n.Projects.projectRefusedForkRunner,
        "FORK_OUTSIDE_PROJECT": OrbitL10n.Projects.projectRefusedForkOutside,
    ]

    /// The code beside a refused start, to the fixAction the server pairs it with (shared
    /// `SOURCE_FIX_ACTIONS`).
    static let sourceFixActions: [String: String] = [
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

    /// Who answers the session, as the card names it: the built-in provider's name, or a
    /// configured one's own label (shared `failureProviderName`).
    public static func providerName(_ provider: String?, label: String? = nil, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let names = ["claude": "Claude", "codex": "Codex", "kimi": "Kimi", "antigravity": "Antigravity",
                     "opencode": "OpenCode", "dsh": "DeepSeek", "cursor": "Cursor", "grok": "Grok",
                     "pi": "Pi"]
        if let provider, let name = names[provider] { return name }
        if let label, !label.isEmpty { return label }
        return l10n.t(OrbitL10n.Sessions.failureDefaultProvider)
    }

    /// Which limit a usage-limit failure says ran out, as its title names it, or nil when it names
    /// none (shared `failureLimitName`). Keyed on the whole phrase the runtime uses.
    public static func limitName(_ error: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        if let model = EngineErrors.quotaLimitModel(error) { return model }
        let said = (error ?? "").lowercased()
        if said.contains("hit your session limit") || said.contains("hit your 5-hour limit") {
            return l10n.t(OrbitL10n.Sessions.failureLimit5Hour)
        }
        return said.contains("hit your weekly limit") ? l10n.t(OrbitL10n.Sessions.failureLimitWeekly) : nil
    }

    /// The facts beside the reason that the card's sentences name. Anything absent drops its
    /// clause, never guesses it (shared `SessionFailureCopyInput`).
    public struct CardInput: Equatable, Sendable {
        /// The server's `failureReason`; nil from an older server.
        public var reason: SessionFailureReason?
        /// The stored error, whole.
        public var error: String?
        /// `providerName`.
        public var provider: String?
        /// The engine's product name (`ProviderEngines.cliName`).
        public var engine: String?
        public var machine: String?
        /// The account whose limit it is.
        public var account: String?
        /// An armed retry: `in 28 sec`, or `now` once it is due.
        public var retrying: String?
        /// HARNESS: whether anything had run before it broke.
        public var workRan: Bool = false
        /// PROVIDER_LIMIT: which limit (`limitName`) and when it resets (`at 6:20 PM`).
        public var limit: String?
        public var resets: String?
        /// AUTH: it runs on a configured key, fixed in the provider's account rather than by
        /// signing in.
        public var apiKey: Bool = false
        /// AUTH: that key's page shows its account's balance (a DeepSeek key of the reader's own).
        public var keyBalance: Bool = false
        /// POLICY_GATE: the line the run starts from.
        public var branch: String?

        public init(reason: SessionFailureReason?, error: String? = nil, provider: String? = nil,
                    engine: String? = nil, machine: String? = nil, account: String? = nil,
                    retrying: String? = nil, workRan: Bool = false, limit: String? = nil,
                    resets: String? = nil, apiKey: Bool = false, keyBalance: Bool = false,
                    branch: String? = nil) {
            self.reason = reason
            self.error = error
            self.provider = provider
            self.engine = engine
            self.machine = machine
            self.account = account
            self.retrying = retrying
            self.workRan = workRan
            self.limit = limit
            self.resets = resets
            self.apiKey = apiKey
            self.keyBalance = keyBalance
            self.branch = branch
        }
    }

    /// The card for one failure (shared `SessionFailureCard`). The filled press is `actions` first;
    /// `autoRetry` is a switch; `showDetails` opens the details from the action's place.
    public struct Card: Equatable, Sendable {
        public var title: String
        public var body: String
        public var tone: Tone
        public var actions: [Action]
        /// Under the Auto-retry switch while a retry is armed.
        public var autoRetryNote: String?
    }

    static func firstLine(_ text: String?) -> String? {
        text?.split(separator: "\n", omittingEmptySubsequences: false)
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .first { !$0.isEmpty }
    }

    /// The provider's words as a sentence quotes them: without the request id, which Show details
    /// keeps, or the full stop (shared `quotedSaid`).
    static func quotedSaid(_ said: String?) -> String? {
        guard var words = firstLine(said) else { return nil }
        words = words.replacingOccurrences(of: #"\s*\(request_id: [^()]*\)\.?$"#, with: "", options: .regularExpression)
        if words.hasSuffix(".") { words.removeLast() }
        return words.isEmpty ? nil : words
    }

    /// `acceptance command exited X; expected Y` — the TASK_CHECK sentence with its two codes.
    private static let checkExited = try! NSRegularExpression(
        pattern: #"^acceptance command exited (-?\d+); expected (-?\d+)$"#)

    static func branchName(_ ref: String?) -> String? {
        ref.flatMap { SessionRunStart.branchName($0) }.flatMap { $0.isEmpty ? nil : $0 }
    }

    static func setupBody(code: String?, machine: String, engine: String, error: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        typealias S = OrbitL10n.Sessions
        switch code {
        case "ENGINE_NOT_INSTALLED":
            return l10n.t(S.failureSetupEngineNotInstalled, ["engine": .text(engine), "machine": .text(machine)])
        case "RUNNER_TOO_OLD":
            return l10n.t(S.failureSetupRunnerTooOld)
        case "WORK_DIR_UNUSABLE":
            return l10n.t(S.failureSetupWorkDirUnusable, ["machine": .text(machine)])
        case "CHECK_TOOL_MISSING":
            return l10n.t(S.failureSetupCheckToolMissing, ["machine": .text(machine)])
        default:
            if let code, let fix = sourceFixActions[code], let key = fixActionWhyKeys[fix] { return l10n.t(key) }
            return error ?? l10n.t(S.failureSetupDefault, ["machine": .text(machine)])
        }
    }

    private static func genericBody(_ error: String?, _ l10n: OrbitL10n) -> String {
        typealias S = OrbitL10n.Sessions
        guard let error else { return l10n.t(S.failureGenericNoReason) }
        let message = error.replacingOccurrences(
            of: #"^(?:AI_APICallError|AI\.Error|Upstream request failed): "#, with: "", options: .regularExpression)
        if message.range(of: #"^Free usage limit reached(?:\.|$)"#, options: .regularExpression) != nil {
            return message.contains("OpenCode Go") ? l10n.t(S.failureOpenCodeFreeLimit) : l10n.t(S.failureFreeLimit)
        }
        if message.range(of: #"^Model \S+ has been deprecated(?:\.|$)"#, options: .regularExpression) != nil {
            return l10n.t(S.failureModelDeprecated)
        }
        if message.range(of: #"^Model is unavailable(?:\.|$)"#, options: .regularExpression) != nil {
            return l10n.t(S.failureModelUnavailable)
        }
        if message.range(of: #"^Unexpected server error(?:\.|$)"#, options: .regularExpression) != nil {
            return l10n.t(S.failureUnexpectedServer)
        }
        return error
    }

    public static func card(_ input: CardInput, l10n: OrbitL10n = OrbitL10n(.en)) -> Card {
        typealias S = OrbitL10n.Sessions
        let cls = knownClass(input.reason?.class)
        let code = input.reason?.code
        let error = firstLine(input.error)
        let defaultProvider = l10n.t(S.failureDefaultProvider)
        let isDefaultProvider = input.provider == nil || input.provider?.isEmpty == true
            || input.provider == "The provider" || input.provider == defaultProvider
        let provider = isDefaultProvider ? defaultProvider : input.provider!
        let providerLower = isDefaultProvider ? l10n.t(S.failureDefaultProviderLower) : provider
        let providerShort = isDefaultProvider ? l10n.t(S.failureDefaultProviderShort) : provider
        let engine = input.engine?.isEmpty == false ? input.engine! : l10n.t(S.failureDefaultEngine)
        let machine = input.machine?.isEmpty == false ? input.machine! : l10n.t(S.failureDefaultMachine)
        let armed = input.retrying != nil
        // A retry the server has armed is said, and offered, the same way on every class whose
        // card has no switch of its own.
        let retrySentence = armed ? l10n.t(S.failureTryingAgain, ["retrying": .text(input.retrying!)]) : ""
        let retry = armed ? " \(retrySentence)" : ""
        let or: (Action, Action) -> [Action] = { main, second in
            armed ? [.tryNow, .turnOffAutoRetry] : [main, second]
        }

        switch cls {
        case .harness:
            let ran = armed
                ? ""
                : " " + l10n.t(input.workRan ? S.failureHarnessWorkRan : S.failureHarnessNothingRan)
            return Card(title: l10n.t(S.failureHarnessTitle),
                        body: "\(l10n.t(S.failureHarnessBodyBase))\(retry)\(ran)",
                        tone: armed ? .grey : .red,
                        actions: or(input.workRan ? .continueRun : .tryAgain, .chatAboutThis))
        case .providerLimit:
            let limit = input.limit?.isEmpty == false ? input.limit! : l10n.t(S.failureDefaultLimit)
            let usedUp = input.account?.isEmpty == false
                ? l10n.t(S.failureLimitBodyAccount, ["account": .text(input.account!), "provider": .text(providerLower)])
                : l10n.t(S.failureLimitBodyGeneric, ["provider": .text(providerLower)])
            let resets = input.resets.map { " " + l10n.t(S.failureLimitResets, ["resets": .text($0)]) } ?? ""
            return Card(title: l10n.t(S.failureLimitTitle, ["limit": .text(limit)]),
                        body: "\(usedUp)\(resets)",
                        tone: .grey,
                        actions: [.autoRetry, .switchAccountOrModel],
                        autoRetryNote: armed ? retrySentence : nil)
        case .providerUnavailable:
            return Card(title: l10n.t(S.failureUnavailableTitle),
                        body: l10n.t(S.failureUnavailableBody, ["provider": .text(provider)]),
                        tone: .grey,
                        actions: [.autoRetry, .retryOnModel],
                        autoRetryNote: armed ? retrySentence : nil)
        case .auth:
            let actions = or(needsAccountAction(input.reason) && input.keyBalance ? .viewKeyAndBalance : .openMachinesAndModels,
                             .tryAgain)
            if code == "CREDENTIAL_REFUSED" && !input.apiKey {
                let named = input.engine?.isEmpty == false ? input.engine! : nil
                return Card(title: l10n.t(S.failureAuthSignInTitle,
                                          ["engine": .text(named ?? l10n.t(S.failureDefaultEngineLower))]),
                            body: l10n.t(S.failureAuthSignInBody,
                                         ["machine": .text(machine),
                                          "engine": .text(named ?? l10n.t(S.failureDefaultEngineShort))]) + retry,
                            tone: .amber,
                            actions: actions)
            }
            let saidPart = quotedSaid(input.reason?.said).map {
                l10n.t(S.failureAuthAccountSaid, ["provider": .text(provider), "said": .text($0)]) + " "
            } ?? ""
            return Card(title: l10n.t(S.failureAuthAccountTitle, ["provider": .text(provider)]),
                        body: saidPart + l10n.t(S.failureAuthAccountFix, ["provider": .text(providerShort)]) + retry,
                        tone: .amber,
                        actions: actions)
        case .setup:
            return Card(title: l10n.t(S.failureSetupTitle, ["machine": .text(machine)]),
                        body: "\(setupBody(code: code, machine: input.machine?.isEmpty == false ? input.machine! : l10n.t(S.failureDefaultMachineLower), engine: engine, error: error, l10n: l10n))\(retry.isEmpty ? "" : ".\(retry)")",
                        tone: .amber,
                        actions: or(.openTheRunner, .startItAgain))
        case .request:
            return Card(title: l10n.t(S.failureRequestTitle, ["provider": .text(provider)]),
                        body: l10n.t(S.failureRequestBody),
                        tone: .amber,
                        actions: [.editMessage, .showDetails])
        case .taskCheck:
            let trimmed = (input.error ?? "").trimmingCharacters(in: .whitespaces)
            let match = checkExited.firstMatch(in: trimmed, range: NSRange(trimmed.startIndex..., in: trimmed))
            let body: String
            if let match,
               let actual = Range(match.range(at: 1), in: trimmed),
               let expected = Range(match.range(at: 2), in: trimmed) {
                body = l10n.t(S.failureTaskCheckBodyExited,
                              ["actual": .text(String(trimmed[actual])),
                               "expected": .text(String(trimmed[expected]))])
            } else {
                body = l10n.t(S.failureTaskCheckBodyDefault)
            }
            return Card(title: l10n.t(S.failureTaskCheckTitle),
                        body: "\(body)\(retry)",
                        tone: .red,
                        actions: or(.viewCheckOutput, .startItAgain))
        case .policyGate:
            return Card(title: l10n.t(S.failurePolicyGateTitle),
                        body: code == "FORK_IN_BOUND_PROJECT"
                            ? l10n.t(fixActionWhyKeys["FORK_OUTSIDE_PROJECT"]!)
                            : l10n.t(S.failurePolicyGateBody,
                                     ["branch": .text(branchName(input.branch) ?? l10n.t(S.failureDefaultBranch))]),
                        tone: .grey,
                        actions: [.openThePrerequisite, .chatAboutThis])
        case nil:
            return Card(title: l10n.t(S.failureGenericTitle),
                        body: "\(genericBody(error, l10n))\(retry)",
                        tone: armed ? .grey : .red,
                        actions: or(.tryAgain, .chatAboutThis))
        }
    }

    /// The phone alert's line for a failure: its card's title, never the raw error. Nil for a
    /// project rule that stopped the run on purpose: that is a wait, not a failure (shared
    /// `sessionFailureAlert`).
    public static func alert(_ input: CardInput, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let cls = knownClass(input.reason?.class)
        if cls == .policyGate { return nil }
        let title = card(input, l10n: l10n).title
        return cls != nil ? l10n.t(OrbitL10n.Sessions.failureAlertPrefix, ["title": .text(title)]) : title
    }

    /// What the runner writes when Codex's app-server does not start (src/runner-go/
    /// codex_appserver.go, startReadyCodexAppServer), and the code it records. The timeout, reached
    /// after its one longer retry, the process's exit and a process that could not be started are
    /// known to be Orbit's; anything else the handshake failed with is the process's own words and
    /// stays unclassified. `{reason}` is those words (shared `CODEX_STARTUP_FAILURES`).
    public static let codexStartupFailures: [(error: String, code: String?)] = [
        ("failed to initialize codex app-server: context deadline exceeded", "ENGINE_START_TIMEOUT"),
        ("failed to initialize codex app-server: codex app-server closed", "ENGINE_EXITED"),
        ("failed to initialize codex app-server: {reason}", nil),
        ("failed to spawn codex app-server: {reason}", "ENGINE_START_FAILED"),
    ]
}

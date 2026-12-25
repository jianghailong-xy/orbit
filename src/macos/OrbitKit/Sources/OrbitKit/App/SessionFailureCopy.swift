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

    /// The mark of a failure's class, or nil when the plain red Failed stays: no class, an unknown
    /// one, an older server (shared `sessionFailureMark`).
    public static func mark(for reason: SessionFailureReason?) -> Mark? {
        knownClass(reason?.class).flatMap { marks[$0] }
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
        case openTheRunner = "OPEN_THE_RUNNER"
        case startItAgain = "START_IT_AGAIN"
        case editMessage = "EDIT_MESSAGE"
        case showDetails = "SHOW_DETAILS"
        case viewCheckOutput = "VIEW_CHECK_OUTPUT"
        case openThePrerequisite = "OPEN_THE_PREREQUISITE"

        public var label: String {
            switch self {
            case .tryNow: return "Try now"
            case .turnOffAutoRetry: return "Turn off auto-retry"
            case .tryAgain: return "Try again"
            case .continueRun: return "Continue"
            case .chatAboutThis: return "Chat about this"
            case .autoRetry: return "Auto-retry"
            case .switchAccountOrModel: return "Switch account or model"
            case .retryOnModel: return "Retry on {model}"
            case .openMachinesAndModels: return "Open Machines & models"
            case .openTheRunner: return "Open the runner"
            case .startItAgain: return "Start it again"
            case .editMessage: return "Edit message"
            case .showDetails: return "Show details"
            case .viewCheckOutput: return "View check output"
            case .openThePrerequisite: return "Open the prerequisite"
            }
        }
    }

    /// The rows under Show details, on every card (shared `SESSION_FAILURE_DETAILS`).
    public enum Details {
        public static let summary = "Show details"
        public static let code = "Code:"
        public static let sessionId = "Session id:"
        public static let copy = "Copy"
    }

    // MARK: - the card

    /// A refused start's one-line diagnosis, per fixAction (shared `SOURCE_FIX_ACTION_WHY`).
    static let fixActionWhy: [String: String] = [
        "BIND_CODEBASE": "This project has no repository bound to it, so there is nothing to start from.",
        "FIX_WORKSPACE_REPO": "The workspace this run belongs to is not the repository this project starts from.",
        "RETRY_OR_FIX_CREDENTIALS": "The runner could not reach the repository this ref lives in.",
        "CLONE_WORKSPACE_REPO": "The work folder is not a git checkout of the project’s repository.",
        "FIX_WORKSPACE_REMOTE": "The checkout on this machine does not have the git remote this project reads from.",
        "FIX_REF": "Its baseline is a branch that doesn’t exist yet — this project’s integration line has not been created.",
        "RESTORE_COMMIT": "The commit this run was pinned to is missing from the runner’s repository.",
        "SYNC_INTEGRATION_LINE": "A prerequisite has landed, but the line this run starts from has not absorbed it yet.",
        "ENABLE_ISOLATION": "The runner could not create an isolated worktree on the pinned commit.",
        "FIX_RUNNER_CHECKOUT": "The runner could not create or restore this run’s checkout — a full disk or a stale path on that machine, not this run’s baseline.",
        "UPGRADE_RUNNER": "This runner is too old to start from a pinned project commit.",
        "START_NEW_RUN": "That baseline is closed to a second resolution, so this run cannot be restarted.",
        "FIX_CODEBASE_CONFIG": "This project’s repository binding is not valid.",
        "ASSIGN_ON_FORK_RUNNER": "This task starts from a session’s snapshot, which exists only on that session’s machine.",
        "FORK_OUTSIDE_PROJECT": "This project starts every task from its own line, so a task cannot start from a session’s snapshot here.",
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
    public static func providerName(_ provider: String?, label: String? = nil) -> String {
        let names = ["claude": "Claude", "codex": "Codex", "kimi": "Kimi", "antigravity": "Antigravity",
                     "opencode": "OpenCode", "dsh": "DeepSeek", "cursor": "Cursor", "grok": "Grok",
                     "pi": "Pi"]
        if let provider, let name = names[provider] { return name }
        if let label, !label.isEmpty { return label }
        return "The provider"
    }

    /// Which limit a usage-limit failure says ran out, as its title names it, or nil when it names
    /// none (shared `failureLimitName`). Keyed on the whole phrase the runtime uses.
    public static func limitName(_ error: String?) -> String? {
        if let model = EngineErrors.quotaLimitModel(error) { return model }
        let said = (error ?? "").lowercased()
        if said.contains("hit your session limit") || said.contains("hit your 5-hour limit") { return "5-hour" }
        return said.contains("hit your weekly limit") ? "Weekly" : nil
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
        /// POLICY_GATE: the line the run starts from.
        public var branch: String?

        public init(reason: SessionFailureReason?, error: String? = nil, provider: String? = nil,
                    engine: String? = nil, machine: String? = nil, account: String? = nil,
                    retrying: String? = nil, workRan: Bool = false, limit: String? = nil,
                    resets: String? = nil, apiKey: Bool = false, branch: String? = nil) {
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

    /// `acceptance command exited X; expected Y` — the TASK_CHECK sentence with its two codes.
    private static let checkExited = try! NSRegularExpression(
        pattern: #"^acceptance command exited (-?\d+); expected (-?\d+)$"#)

    static func branchName(_ ref: String?) -> String? {
        ref.flatMap { SessionRunStart.branchName($0) }.flatMap { $0.isEmpty ? nil : $0 }
    }

    static func setupBody(code: String?, machine: String, engine: String, error: String?) -> String {
        switch code {
        case "ENGINE_NOT_INSTALLED":
            return "\(engine) isn’t installed on \(machine)"
        case "RUNNER_TOO_OLD":
            return "Waiting for a newer runner"
        case "WORK_DIR_UNUSABLE":
            return "The working directory on \(machine) can’t be used"
        case "CHECK_TOOL_MISSING":
            return "The task’s check needs a tool that isn’t installed on \(machine)"
        default:
            if let code, let fix = sourceFixActions[code], let why = fixActionWhy[fix] { return why }
            return error ?? "\(machine) couldn’t start this run"
        }
    }

    /// The card for one failure. An unknown class, or none, draws "This run failed" with the
    /// engine's or runner's words (shared `sessionFailureCard`).
    public static func card(_ input: CardInput) -> Card {
        let cls = knownClass(input.reason?.class)
        let code = input.reason?.code
        let error = firstLine(input.error)
        let provider = input.provider?.isEmpty == false ? input.provider! : "The provider"
        let engine = input.engine?.isEmpty == false ? input.engine! : "The engine"
        let machine = input.machine?.isEmpty == false ? input.machine! : "This runner"
        let armed = input.retrying != nil
        // A retry the server has armed is said, and offered, the same way on every class whose
        // card has no switch of its own.
        let retry = armed ? " Trying again \(input.retrying!)." : ""
        let or: (Action, Action) -> [Action] = { main, second in
            armed ? [.tryNow, .turnOffAutoRetry] : [main, second]
        }

        switch cls {
        case .harness:
            let ran = armed
                ? ""
                : input.workRan
                    ? " Some steps had already run. Continue picks up from there."
                    : " Nothing had run yet, so it's safe to try again."
            return Card(title: "Orbit hit a problem",
                        body: "This wasn't caused by your message or your task.\(retry)\(ran)",
                        tone: armed ? .grey : .red,
                        actions: or(input.workRan ? .continueRun : .tryAgain, .chatAboutThis))
        case .providerLimit:
            let limit = input.limit?.isEmpty == false ? input.limit! : "Usage"
            return Card(title: "\(limit) limit reached",
                        body: "\(input.account?.isEmpty == false ? "\(input.account!)'s" : "The") limit on \(provider == "The provider" ? "the provider" : provider) is used up."
                            + (input.resets.map { " It resets \($0)." } ?? ""),
                        tone: .grey,
                        actions: [.autoRetry, .switchAccountOrModel],
                        autoRetryNote: armed ? retry.trimmingCharacters(in: .whitespaces) : nil)
        case .providerUnavailable:
            return Card(title: "Provider unavailable",
                        body: "\(provider) couldn't answer. Your message didn't cause this.",
                        tone: .grey,
                        actions: [.autoRetry, .retryOnModel],
                        autoRetryNote: armed ? retry.trimmingCharacters(in: .whitespaces) : nil)
        case .auth:
            let actions = or(.openMachinesAndModels, .tryAgain)
            if code == "CREDENTIAL_REFUSED" && !input.apiKey {
                let named = input.engine?.isEmpty == false ? input.engine! : nil
                return Card(title: "Sign in to \(named ?? "the engine")",
                            body: "\(machine)'s \(named ?? "engine") sign-in was refused. Sign in again, then retry.\(retry)",
                            tone: .amber,
                            actions: actions)
            }
            let said = firstLine(input.reason?.said).map {
                $0.hasSuffix(".") ? String($0.dropLast()) : $0
            }
            return Card(title: "\(provider) account needs attention",
                        body: "\(said.map { "\(provider) said: \"\($0)\". " } ?? "")Fix it in your \(provider == "The provider" ? "provider" : provider) account, then retry.\(retry)",
                        tone: .amber,
                        actions: actions)
        case .setup:
            return Card(title: "\(machine) isn't ready for this run",
                        body: "\(setupBody(code: code, machine: input.machine?.isEmpty == false ? input.machine! : "this runner", engine: engine, error: error))\(retry.isEmpty ? "" : ".\(retry)")",
                        tone: .amber,
                        actions: or(.openTheRunner, .startItAgain))
        case .request:
            return Card(title: "\(provider) refused this message",
                        body: "Sending it again will get the same answer. Change the message and send it.",
                        tone: .amber,
                        actions: [.editMessage, .showDetails])
        case .taskCheck:
            let trimmed = (input.error ?? "").trimmingCharacters(in: .whitespaces)
            let match = checkExited.firstMatch(in: trimmed, range: NSRange(trimmed.startIndex..., in: trimmed))
            let body: String
            if let match,
               let actual = Range(match.range(at: 1), in: trimmed),
               let expected = Range(match.range(at: 2), in: trimmed) {
                body = "The command exited with \(trimmed[actual]). The task expects \(trimmed[expected])."
            } else {
                body = "The command didn't exit the way the task expects."
            }
            return Card(title: "The task's check failed",
                        body: "\(body)\(retry)",
                        tone: .red,
                        actions: or(.viewCheckOutput, .startItAgain))
        case .policyGate:
            return Card(title: "Waiting for a prerequisite",
                        body: code == "FORK_IN_BOUND_PROJECT"
                            ? fixActionWhy["FORK_OUTSIDE_PROJECT"]!
                            : "\(branchName(input.branch) ?? "The project's branch") doesn't have the work this task depends on yet. Orbit stopped the run before it started.",
                        tone: .grey,
                        actions: [.openThePrerequisite, .chatAboutThis])
        case nil:
            return Card(title: "This run failed",
                        body: "\(error ?? "No reason was recorded.")\(retry)",
                        tone: armed ? .grey : .red,
                        actions: or(.tryAgain, .chatAboutThis))
        }
    }

    /// The phone alert's line for a failure: its card's title, never the raw error. Nil for a
    /// project rule that stopped the run on purpose: that is a wait, not a failure (shared
    /// `sessionFailureAlert`).
    public static func alert(_ input: CardInput) -> String? {
        let cls = knownClass(input.reason?.class)
        if cls == .policyGate { return nil }
        let title = card(input).title
        return cls != nil ? "Failed · \(title)" : title
    }

    /// What the runner writes when Codex's app-server does not start (src/runner-go/
    /// codex_appserver.go, startReadyCodexAppServer), and the code it records. Only the timeout,
    /// reached after its one longer retry, is known to be Orbit's; the other two carry the
    /// process's own words and stay unclassified. `{reason}` is those words (shared
    /// `CODEX_STARTUP_FAILURES`).
    public static let codexStartupFailures: [(error: String, code: String?)] = [
        ("failed to initialize codex app-server: context deadline exceeded", "ENGINE_START_TIMEOUT"),
        ("failed to initialize codex app-server: {reason}", nil),
        ("failed to spawn codex app-server: {reason}", nil),
    ]
}

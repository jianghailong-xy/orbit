import Foundation

/* ─────────────────────────────────────────────────────────────────────────────────────────────
   "START THIS PROJECT?" — THIS CLIENT'S HALF OF WEB'S `StartProjectCard.tsx` AND
   `lib/projectStart.ts`
   ─────────────────────────────────────────────────────────────────────────────────────────────

   ASKED, NEVER INFERRED
   ---------------------
   A project nobody has started is asked about once its coordinator has asked
   (`project_request_start`) and the plan passed Orbit's ready check — the open `START_REQUEST` item,
   which the open-items read serves beside the project's other items
   (`ProjectOpenItemsView.startRequest`). The card used to be inferred from a project holding one
   task, and arrived in the middle of a coordinator still deciding how to split the work. A request
   whose plan moved is superseded by the server on that same read, so a card is never drawn for a
   plan that is no longer there.

   ONE PRESS, ONE WRITE
   --------------------
   Start sends `POST /projects/:id/start` (`StartProjectRequestBody`): the seal of the criteria the
   coordinator asked about — which the card only offers while it is the seal standing now, so it is
   also the version on screen — and every setting as the card shows it. The settings arrive as the
   coordinator suggested them and are the owner's to change on the card; what changed is the
   server's to record (`differsFromRequest`), against the request the press names. A seal that
   moved, or a project started at another end, is a 409 that writes nothing.

   EVERY WORD IS THE BROWSER'S
   ---------------------------
   `lib/projectStart.ts` declares each sentence of the start card, of How it runs and of the settings
   line once, and `StartProjectCardCopyParityTests` reads that file back: the two clients share no
   compiler, so a sentence re-worded at one end only turns nothing else red. The derivations — the
   plan in levels, what still comes to the owner, the line under Start,
   the body a press sends — are ports of the same file's functions, held to the browser's own
   examples by `StartProjectTests`.

   WHAT THE OWNER IS SHOWN (the owner, 2026-10-07)
   -----------------------------------------------
   Every project is Automatic, so the card has no switch and opens with the coordinator's sentence
   (docs/mocks/all-projects-automatic ③); the ready check's warnings are the coordinator's and the
   card draws none of them, nor the check's ✓ line; an empty merge check is a setting like any
   other; and a start opens the project's first coordinator when it has none. Mocks:
   docs/mocks/start-card-redesign (v2).
   ───────────────────────────────────────────────────────────────────────────────────────────── */

// MARK: - the wire

/// How a project runs, as a start sets it — `@orbit/shared`'s `ProjectStartSettings`.
///
/// - `line` — where its finished tasks land: its own branch first, or straight on its upstream. Nil
///   when the request named none (contract §12.15 P-M2): the line is decided when the first task
///   with commits is done, and the card draws one sentence for it (`StartProject.landsWhenCommits`).
/// - `projectBranchName` — the project branch as a full `refs/heads/…` ref, only with a project
///   branch. Absent on a request means `refs/heads/project/<project id>`, or the branch the project
///   already names.
/// - `upstreamRef` — the project's main branch as a full `refs/heads/…` ref, with either line: where
///   its tasks start from and its work ends up. On a start it is the owner's choice; on a
///   coordinator's request, a suggestion. Absent asks for nothing: the project keeps the main branch
///   it stands on. In a start's record, the main branch the start left the project on.
/// - `automatic` — what a start or a request from before every project was Automatic said about
///   `project.coordinator_enabled`. Optional: a server may stop writing it, and one that still does
///   is kept as it came and drawn nowhere (web's `settingsOf`).
/// - `maxConcurrentTasks` — how many of its tasks may be in flight at once.
/// - `mergeCheckCommand` — the check run on the combined tree before anything lands; nil for none.
public struct ProjectStartSettings: Codable, Equatable, Sendable {
    public let line: IntegrationLine?
    public let projectBranchName: String?
    public let upstreamRef: String?
    public let automatic: Bool?
    public let maxConcurrentTasks: Int
    public let landingCheckCommand: String?
    public let landingCheckTimeoutSeconds: Int?
    public let mergeCheckTimeoutSeconds: Int?
    public let mergeCheckCommand: String?
    /// Proposed Agent-First Landing policy (§10.3, §11.2); nil for legacy v1 requests.
    public let landingPolicy: ProjectLandingPolicyInput?
    /// Recorded by a start whose project's folder is not a git repository: Orbit merges nothing there,
    /// so a receipt says only how many tasks run at once.
    public var folderNotGit: Bool? = nil

    public init(line: IntegrationLine?, projectBranchName: String? = nil, upstreamRef: String? = nil,
                automatic: Bool? = nil, maxConcurrentTasks: Int, mergeCheckCommand: String? = nil,
                landingCheckCommand: String? = nil, landingCheckTimeoutSeconds: Int? = nil,
                mergeCheckTimeoutSeconds: Int? = nil, landingPolicy: ProjectLandingPolicyInput? = nil) {
        self.line = line
        self.projectBranchName = projectBranchName
        self.upstreamRef = upstreamRef
        self.automatic = automatic
        self.maxConcurrentTasks = maxConcurrentTasks
        self.mergeCheckCommand = mergeCheckCommand
        self.landingCheckCommand = landingCheckCommand
        self.landingCheckTimeoutSeconds = landingCheckTimeoutSeconds
        self.mergeCheckTimeoutSeconds = mergeCheckTimeoutSeconds
        self.landingPolicy = landingPolicy
    }

    /// Decoded by hand so that settings naming a line this build does not know are NOT settings:
    /// the caller reads them with `try?` and draws nothing for them, the way web's `settingsOf`
    /// leaves them off whole rather than drawing half of them. Settings naming NO line are settings
    /// (P-M2): a request that leaves the line to the first commit.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        line = try c.decodeIfPresent(IntegrationLine.self, forKey: .line)
        guard line != .unknown else {
            throw DecodingError.dataCorruptedError(forKey: .line, in: c,
                                                   debugDescription: "a line this build does not know")
        }
        projectBranchName = try c.decodeIfPresent(String.self, forKey: .projectBranchName)
        upstreamRef = try c.decodeIfPresent(String.self, forKey: .upstreamRef)
        automatic = try c.decodeIfPresent(Bool.self, forKey: .automatic)
        maxConcurrentTasks = try c.decode(Int.self, forKey: .maxConcurrentTasks)
        guard maxConcurrentTasks >= 0 else {
            throw DecodingError.dataCorruptedError(forKey: .maxConcurrentTasks, in: c,
                                                   debugDescription: "a negative count")
        }
        mergeCheckCommand = try c.decodeIfPresent(String.self, forKey: .mergeCheckCommand)
        landingCheckCommand = try c.decodeIfPresent(String.self, forKey: .landingCheckCommand)
        landingCheckTimeoutSeconds = try c.decodeIfPresent(Int.self, forKey: .landingCheckTimeoutSeconds)
        mergeCheckTimeoutSeconds = try c.decodeIfPresent(Int.self, forKey: .mergeCheckTimeoutSeconds)
        landingPolicy = try? c.decodeIfPresent(ProjectLandingPolicyInput.self, forKey: .landingPolicy)
        folderNotGit = try? c.decodeIfPresent(Bool.self, forKey: .folderNotGit)
    }

    /// The same reading for a payload carried as JSON rather than decoded — the `projectStarted`
    /// card's `settings` (`ProjectStarted.parseCard`). Nil for anything that is not whole settings.
    public static func parse(_ value: JSONValue?) -> ProjectStartSettings? {
        guard case .object(let settings)? = value,
              let count = settings["maxConcurrentTasks"]?.intValue, count >= 0 else { return nil }
        // `automatic` is not required (every project is Automatic); one that is there must be a flag.
        let automatic: Bool?
        switch settings["automatic"] {
        case .bool(let flag)?: automatic = flag
        case .null?, nil: automatic = nil
        default: return nil
        }
        // No line is a start that left it to the first commit (P-M2); one this build does not know
        // is not settings at all.
        let line: IntegrationLine?
        switch settings["line"] {
        case .string(let raw)?:
            guard let known = IntegrationLine(rawValue: raw), known != .unknown else { return nil }
            line = known
        case .null?, nil: line = nil
        default: return nil
        }
        let check: String?
        switch settings["mergeCheckCommand"] {
        case .string(let command)?: check = command
        case .null?, nil: check = nil
        default: return nil
        }
        var parsed = ProjectStartSettings(line: line,
                                    projectBranchName: settings["projectBranchName"]?.stringValue,
                                    upstreamRef: settings["upstreamRef"]?.stringValue,
                                    automatic: automatic, maxConcurrentTasks: count,
                                    mergeCheckCommand: check,
                                    landingCheckCommand: settings["landingCheckCommand"]?.stringValue,
                                    landingCheckTimeoutSeconds: settings["landingCheckTimeoutSeconds"]?.intValue,
                                    mergeCheckTimeoutSeconds: settings["mergeCheckTimeoutSeconds"]?.intValue,
                                    landingPolicy: ProjectLandingPolicyInput.parse(settings["landingPolicy"]))
        if case .bool(true)? = settings["folderNotGit"] { parsed.folderNotGit = true }
        return parsed
    }
}

/// One of the settings above, as a difference names it. `line` covers the branch name too.
/// `CaseIterable` in card order, which is the order every list of them is drawn in.
public enum ProjectStartSettingKey: String, Codable, CaseIterable, Sendable {
    case line
    /// Still read from stored history (a `differsFromRequest` that lists it); no settings line draws it.
    case automatic
    case maxConcurrentTasks
    case mergeCheckCommand

    /// The keys a payload names, in card order, and none it does not know: a key this build has no
    /// words for is not a difference it can point at.
    public static func known(_ raw: [String]) -> [ProjectStartSettingKey] {
        allCases.filter { raw.contains($0.rawValue) }
    }
}

/// What a start left behind, beside the confirmation it wrote: the settings as they stand after it,
/// and which of them are not what the start was asked for — `@orbit/shared`'s `ProjectStartRecord`,
/// which the confirmation read serves as `startedWith`.
public struct ProjectStartRecord: Codable, Equatable, Sendable {
    public let settings: ProjectStartSettings
    public let differsFromRequest: [ProjectStartSettingKey]

    public init(settings: ProjectStartSettings, differsFromRequest: [ProjectStartSettingKey] = []) {
        self.settings = settings
        self.differsFromRequest = differsFromRequest
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        settings = try c.decode(ProjectStartSettings.self, forKey: .settings)
        differsFromRequest = ProjectStartSettingKey.known(
            (try? c.decodeIfPresent([String].self, forKey: .differsFromRequest)) ?? [])
    }
}

/// One finding of the ready check a start request went through. The card reads the warnings: what
/// the owner should know before pressing Start.
public struct ProjectStartFinding: Codable, Equatable, Sendable {
    /// A task a finding is about.
    public struct Task: Codable, Equatable, Sendable {
        public let taskId: String
        public let title: String

        public init(taskId: String, title: String) {
            self.taskId = taskId
            self.title = title
        }
    }

    /// `REFUSE` or `WARN`. Only warnings are filed with a request.
    public let severity: String
    public let code: String
    /// The server's own sentence, which is what a code this build does not know is said in.
    public let message: String
    public let tasks: [Task]

    public init(severity: String = "WARN", code: String, message: String, tasks: [Task] = []) {
        self.severity = severity
        self.code = code
        self.message = message
        self.tasks = tasks
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        severity = try c.decodeIfPresent(String.self, forKey: .severity) ?? ""
        code = try c.decodeIfPresent(String.self, forKey: .code) ?? ""
        message = try c.decodeIfPresent(String.self, forKey: .message) ?? ""
        tasks = (try? c.decodeIfPresent([Task].self, forKey: .tasks)) ?? []
    }
}

/// A coordinator's request to start its project, as it is filed: the `START_REQUEST` open item's
/// payload (`ProjectOpenItemRow.startRequest`), and what the card is drawn from.
///
/// `criteriaDigest` is the seal of the criteria the request was made about — the one a press
/// confirms. `planDigest` says which plan it was about; a request whose plan moved is superseded by
/// the server and no longer served.
public struct ProjectStartRequest: Codable, Equatable, Sendable {
    public let settings: ProjectStartSettings
    public var why: String
    public let criteriaDigest: String
    public let planDigest: String
    /// The repository the check found the project integrating into, or nil for a project with none.
    public let repository: String?
    /// The check's warnings: what the owner should know before pressing Start.
    public let warnings: [ProjectStartFinding]
    /// The project's default branch as a full `refs/heads/project/<title slug>-<8 chars>` ref; nil
    /// from a server that predates it.
    public let defaultProjectBranchName: String?

    public init(settings: ProjectStartSettings, why: String = "", criteriaDigest: String,
                planDigest: String = "", repository: String? = nil,
                warnings: [ProjectStartFinding] = [], defaultProjectBranchName: String? = nil) {
        self.defaultProjectBranchName = defaultProjectBranchName
        self.settings = settings
        self.why = why
        self.criteriaDigest = criteriaDigest
        self.planDigest = planDigest
        self.repository = repository
        self.warnings = warnings
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        settings = try c.decode(ProjectStartSettings.self, forKey: .settings)
        why = try c.decodeIfPresent(String.self, forKey: .why) ?? ""
        criteriaDigest = try c.decode(String.self, forKey: .criteriaDigest)
        planDigest = try c.decodeIfPresent(String.self, forKey: .planDigest) ?? ""
        repository = try c.decodeIfPresent(String.self, forKey: .repository)
        warnings = (try? c.decodeIfPresent([ProjectStartFinding].self, forKey: .warnings)) ?? []
        defaultProjectBranchName = try? c.decodeIfPresent(String.self, forKey: .defaultProjectBranchName)
    }
}

/// The body of `POST /projects/:id/start`: the version of the criteria the owner read, and the
/// settings on the card. Encoded by hand because the door is exact about absence: the branch name
/// rides only with a project branch (it refuses one on a line that has none), the main branch only
/// where the card offered one (it refuses one for a project with no repository) and the delivery
/// mode only with a main line (it refuses `AGENT_PUSH` anywhere else, 409
/// `DELIVERY_MODE_NEEDS_MAIN_LINE`), while the merge check and the request are sent either way, null
/// when there is none.
public struct StartProjectRequestBody: Encodable, Equatable, Sendable {
    public let criteriaDigest: String
    /// Nil sends no `line` at all (P-M2): the start leaves it to the first task with commits.
    public let line: IntegrationLine?
    public let projectBranchName: String?
    /// The main branch as a full `refs/heads/…` ref: the owner's choice once pressed.
    public let upstreamRef: String?
    public let maxConcurrentTasks: Int
    public let landingCheckCommand: String?
    public let landingCheckTimeoutSeconds: Int?
    public let mergeCheckTimeoutSeconds: Int?
    public let mergeCheckCommand: String?
    public let requestId: String?
    /// How the work reaches main (§10.5 O-L1): recorded as the owner's choice; left out, the project
    /// keeps the one it has.
    public let deliveryMode: DeliveryMode?
    /// Owner-confirmed Agent-First Landing policy sealed at Start (§10.3, §11.2).
    public let landingPolicy: ProjectLandingPolicyInput?

    public init(criteriaDigest: String, line: IntegrationLine?, projectBranchName: String? = nil,
                upstreamRef: String? = nil, maxConcurrentTasks: Int,
                mergeCheckCommand: String? = nil, requestId: String? = nil,
                deliveryMode: DeliveryMode? = nil, landingCheckCommand: String? = nil,
                landingCheckTimeoutSeconds: Int? = nil, mergeCheckTimeoutSeconds: Int? = nil,
                landingPolicy: ProjectLandingPolicyInput? = nil) {
        self.criteriaDigest = criteriaDigest
        self.line = line
        self.projectBranchName = projectBranchName
        self.upstreamRef = upstreamRef
        self.maxConcurrentTasks = maxConcurrentTasks
        self.mergeCheckCommand = mergeCheckCommand
        self.landingCheckCommand = landingCheckCommand
        self.landingCheckTimeoutSeconds = landingCheckTimeoutSeconds
        self.mergeCheckTimeoutSeconds = mergeCheckTimeoutSeconds
        self.requestId = requestId
        self.deliveryMode = deliveryMode
        self.landingPolicy = landingPolicy
    }

    enum CodingKeys: String, CodingKey {
        case criteriaDigest, line, projectBranchName, upstreamRef, maxConcurrentTasks
        case landingCheckCommand, landingCheckTimeoutSeconds, mergeCheckTimeoutSeconds
        case mergeCheckCommand, requestId, deliveryMode, landingPolicy
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(criteriaDigest, forKey: .criteriaDigest)
        try c.encodeIfPresent(line, forKey: .line)
        if line == .projectBranch {
            if let landingCheckCommand { try c.encode(landingCheckCommand, forKey: .landingCheckCommand) }
            else { try c.encodeNil(forKey: .landingCheckCommand) }
            if let landingCheckTimeoutSeconds { try c.encode(landingCheckTimeoutSeconds, forKey: .landingCheckTimeoutSeconds) }
            else { try c.encodeNil(forKey: .landingCheckTimeoutSeconds) }
        }
        if let mergeCheckTimeoutSeconds { try c.encode(mergeCheckTimeoutSeconds, forKey: .mergeCheckTimeoutSeconds) }
        else { try c.encodeNil(forKey: .mergeCheckTimeoutSeconds) }
        try c.encodeIfPresent(projectBranchName, forKey: .projectBranchName)
        try c.encodeIfPresent(upstreamRef, forKey: .upstreamRef)
        try c.encode(maxConcurrentTasks, forKey: .maxConcurrentTasks)
        if let mergeCheckCommand {
            try c.encode(mergeCheckCommand, forKey: .mergeCheckCommand)
        } else {
            try c.encodeNil(forKey: .mergeCheckCommand)
        }
        if let requestId {
            try c.encode(requestId, forKey: .requestId)
        } else {
            try c.encodeNil(forKey: .requestId)
        }
        try c.encodeIfPresent(deliveryMode, forKey: .deliveryMode)
        try c.encodeIfPresent(landingPolicy, forKey: .landingPolicy)
    }
}

// MARK: - the words: the start card

public enum StartProject {

    /// The start card's words in one UI language, read from the shared catalog (`projects.start…`,
    /// the keys web's `lib/projectStart.ts` and `StartProjectCard.tsx` draw from); the static members
    /// below are the English ones.
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }
        private func w(_ key: String) -> String { l10n.t(key) }

        /// The card's question, and the heading of the open item that asks it.
        public var title: String { w(OrbitL10n.Projects.startProjectTitle) }
        /// What a session row, its header and the pinned strip say while the card is waiting.
        public var readyToStart: String { w(OrbitL10n.Projects.startReadyToStart) }
        public var doneWhen: String { w(OrbitL10n.Projects.startDoneWhen) }
        public var plan: String { w(OrbitL10n.Projects.startPlan) }
        public var howItRuns: String { w(OrbitL10n.Projects.startHowItRuns) }
        /// How it runs for a request that named no line (P-M2, board D1): this one sentence in place
        /// of the line and its checks; the line is decided when the first task with commits is done.
        public var landsWhenCommits: String { w(OrbitL10n.Projects.startNoLine) }
        /// …and for a folder that is not a git repository, why there is no such setting.
        public var notGitHint: String { w(OrbitL10n.Projects.startRunNotGitHint) }
        /// The link under the plan, to the tasks it names.
        public var viewTasks: String { w(OrbitL10n.Projects.startViewTasks) }
        /// Beside it, while the plan is drawn as levels: the project page's task graph, full screen.
        public var taskGraph: String { w(OrbitL10n.Projects.startTaskGraph) }
        /// The pannable graph's chip ends with this, after the graph's own tally.
        public var zoomOutForWholePlan: String { w(OrbitL10n.Projects.startZoomOutForWholePlan) }
        /// What the control that opens the full-screen graph says to a screen reader.
        public var openGraphLabel: String { w(OrbitL10n.Projects.startOpenWholeGraphLabel) }
        public var action: String { w(OrbitL10n.Projects.startProjectAction) }
        /// What the armed composer asks for, once "Chat about this" has handed the reply to it.
        public var chatPlaceholder: String { w(OrbitL10n.Projects.startChatPlaceholder) }
        /// The card's header when nobody asked — the owner's own Start… — and, after it, when the
        /// project has no coordinator either.
        public var nobodyAsked: String { w(OrbitL10n.Projects.startNobodyAsked) }
        public var noCoordinatorYet: String { w(OrbitL10n.Projects.startNoCoordinatorYet) }
        /// What the coordinator's own words are headed with, and the press that shows all of them.
        public var coordinator: String { w(OrbitL10n.Projects.startCoordinator) }
        public var more: String { w(OrbitL10n.Projects.startMore) }
        public var less: String { w(OrbitL10n.Projects.startLess) }
        /// What a press the door did not take says, over the door's own message.
        public var notRecorded: String { w(OrbitL10n.Projects.startNotRecorded) }
        /// Why Start is dead on a card whose request no longer stands.
        public var requestGone: String { w(OrbitL10n.Projects.startRequestGone) }
        /// Said under the card's opening sentence when the project has no coordinator to run it yet:
        /// the start opens one (`POST /projects/:id/start`).
        public var opensCoordinator: String { w(OrbitL10n.Projects.startOpensCoordinator) }
        public var now: String { w(OrbitL10n.Projects.startNow) }
        public var you: String { w(OrbitL10n.Projects.startYou) }
        /// The conversation's preview of the card (docs/design/start-card-system.md, 1.1): the press
        /// that opens the review, and the same press, only to look, once Start is dead.
        public var viewDetailsAndAct: String { w(OrbitL10n.Projects.startViewDetailsAndAct) }
        public var viewDetails: String { w(OrbitL10n.Projects.startViewDetails) }
        /// The badge beside the review's one heading.
        public var provenance: String { w(OrbitL10n.Projects.doneFromOrbit) }
        /// Along the foot of the one-column preview of a plan too big to draw whole, which is one press.
        public var openWholeGraph: String { w(OrbitL10n.Projects.startOpenWholeGraph) }
        public var coordinatorAsked: String { w(OrbitL10n.Projects.startCoordinatorAsked) }
        public var changeLater: String { w(OrbitL10n.Projects.startChangeLater) }
        /// The footnote of the approved board (docs/mocks/all-projects-automatic ③).
        public var settingsSuggested: String { w(OrbitL10n.Projects.startSettingsSuggested) }
        public var changeThemLater: String { w(OrbitL10n.Projects.startChangeThemLater) }
        public var comesToYou: String { w(OrbitL10n.Projects.startComesToYou) }
        public var youConfirm: String { w(OrbitL10n.Projects.startYouConfirm) }
        public var criteriaChanges: String { w(OrbitL10n.Projects.startCriteriaChanges) }
    }

    static let en = Words(OrbitL10n(.en))

    public static var title: String { en.title }
    public static var readyToStart: String { en.readyToStart }
    public static var doneWhen: String { en.doneWhen }
    public static var plan: String { en.plan }
    public static var howItRuns: String { en.howItRuns }
    public static var landsWhenCommits: String { en.landsWhenCommits }
    public static var viewTasks: String { en.viewTasks }
    public static var taskGraph: String { en.taskGraph }
    // The review's words (docs/design/start-card-system.md, sections 4 and 6), declared here with
    // Android's `StartProjectCopy`, whose parity test holds every one of its words to this file. Its
    // badge and the plan preview's foot are `provenance` and `openWholeGraph` below.
    public static var zoomOutForWholePlan: String { en.zoomOutForWholePlan }
    /// The control that opens the full-screen graph.
    public static let openGraph = "⤢"
    public static var openGraphLabel: String { en.openGraphLabel }
    /// The key hint the primary button carries where the buttons are not stretched.
    public static let enterHint = "⏎"
    public static var action: String { en.action }
    public static var chatPlaceholder: String { en.chatPlaceholder }
    public static var nobodyAsked: String { en.nobodyAsked }
    public static var noCoordinatorYet: String { en.noCoordinatorYet }
    public static var coordinator: String { en.coordinator }
    public static var more: String { en.more }
    public static var less: String { en.less }
    public static var notRecorded: String { en.notRecorded }
    public static var requestGone: String { en.requestGone }
    public static var opensCoordinator: String { en.opensCoordinator }
    public static var now: String { en.now }
    public static var you: String { en.you }
    public static var viewDetailsAndAct: String { en.viewDetailsAndAct }
    public static var viewDetails: String { en.viewDetails }
    public static var provenance: String { en.provenance }
    public static var openWholeGraph: String { en.openWholeGraph }

    /// The preview's one line under its heading: "Orbit Cloud sandboxes v1 · 10 criteria · 21 tasks".
    public static func previewSummary(_ title: String, criteria: Int, tasks: Int,
                                      l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startPreviewSummary,
               ["title": .text(title), "criteria": .number(criteria), "tasks": .number(tasks)])
    }

    /// The most tasks a project may run at once, as the door bounds it
    /// (web's `START_MAX_CONCURRENT_TASKS`, the server's `MAX_PROJECT_CONCURRENT_TASKS`).
    public static let maxConcurrentTasks = 100

    /// The sections' own heads, with how many there are: "Done when · 4 criteria".
    public static func doneWhenHead(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startDoneWhenHead, ["count": .number(count)])
    }

    /// "Plan · 12 tasks in 7 levels" — the levels said only when there are more than one, and only
    /// when the plan was drawn in them (a folded graph is just "Plan · N tasks").
    public static func planHead(_ count: Int, levels: Int = 1, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        levels > 1
            ? l10n.t(OrbitL10n.Projects.startPlanHeadLevels, ["count": .number(count), "levels": .number(levels)])
            : l10n.t(OrbitL10n.Projects.startPlanHead, ["count": .number(count)])
    }

    /// Who asked, under the project's name: "The coordinator asked 56m ago". `ago` is each end's own
    /// clock words (`RelativeTime.format` here); a time the clock cannot say is the words alone.
    public static var coordinatorAsked: String { en.coordinatorAsked }
    public static func askedLine(_ ago: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        ago.map { l10n.t(OrbitL10n.Projects.startAskedLine, ["ago": .text($0)]) } ?? Words(l10n).coordinatorAsked
    }

    /// The header line of a card nobody asked for: "Nobody asked yet", and "· no coordinator yet"
    /// when there is not one to ask.
    public static func nobodyAskedLine(hasCoordinator: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let words = Words(l10n)
        return hasCoordinator ? words.nobodyAsked : "\(words.nobodyAsked) · \(words.noCoordinatorYet)"
    }

    /// The one paragraph under the criteria: what starting binds the project to, and what happens
    /// when the criteria move later — it asks again, and nothing stops.
    public static func explanation(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startExplanation, ["count": .number(count)])
    }

    /// What pressing Start does, said under the button: who it opens, what starts at once, and what
    /// it confirms — "Starts P1a now · confirms these 7 criteria · seal 3f2a…". A start that opens the
    /// project's first coordinator says that first and leaves the seal out, so the line still fits.
    public static func barCaption(opensCoordinator: Bool, startsNow: [String], criteria: Int,
                                  seal: String, sealsPolicy: Bool = false,
                                  l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if sealsPolicy {
            return StartPolicyCopy.barCaption(opensCoordinator: opensCoordinator, startsNow: startsNow,
                                              criteria: criteria, seal: seal, sealsPolicy: true, l10n: l10n)
        }
        var parts: [String] = []
        if opensCoordinator { parts.append(l10n.t(OrbitL10n.Projects.startBarOpensCoordinator)) }
        if !startsNow.isEmpty {
            parts.append(l10n.t(OrbitL10n.Projects.startBarStartsNow, ["tasks": .text(joinAnd(startsNow, l10n: l10n))]))
        }
        parts.append(l10n.t(OrbitL10n.Projects.startBarConfirms, ["count": .number(criteria)]))
        if !opensCoordinator { parts.append(l10n.t(OrbitL10n.Projects.startBarSeal, ["seal": .text(seal)])) }
        let line = parts.joined(separator: " · ")
        return line.prefix(1).uppercased() + line.dropFirst()
    }

    // MARK: the footnote under How it runs

    public static var changeLater: String { en.changeLater }
    /// The footnote of the approved board (docs/mocks/all-projects-automatic ③), web's
    /// `startSettingsSuggestedNote`, which says these two as one sentence.
    public static var settingsSuggested: String { en.settingsSuggested }
    public static var changeThemLater: String { en.changeThemLater }

    /// Whose settings these are, and that they can change: the coordinator's suggestion when one
    /// asked. Every project is Automatic, so the footnote no longer names it, whatever was suggested.
    public static func howItRunsNote(asked: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(asked ? OrbitL10n.Projects.startSettingsSuggestedNote : OrbitL10n.Projects.startChangeLater)
    }

    // MARK: what still comes to the owner

    public static var comesToYou: String { en.comesToYou }
    public static var youConfirm: String { en.youConfirm }
    public static var eachMergeIntoMain: String { eachMergeInto(RunSettings.defaultMainBranch) }
    /// The one above, said of the project's main branch — at `main`, word for word the constant.
    public static func eachMergeInto(_ main: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startEachMergeInto, ["main": .text(main)])
    }
    public static var criteriaChanges: String { en.criteriaChanges }

    /// More tasks the owner confirms than one list should name.
    public static func tasksYouConfirm(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startTasksYouConfirm, ["count": .number(count)])
    }

    /// One line of the list: what comes to the owner, and a few words after it.
    public struct ComesToYouItem: Equatable, Sendable, Identifiable {
        public let text: String
        public let detail: String?
        public var id: String { text }

        public init(text: String, detail: String? = nil) {
            self.text = text
            self.detail = detail
        }
    }

    /// What still comes to the owner once the project starts with these settings, listed rather than
    /// described. Web's `startComesToYou`, by the rules the server runs: an OWNER_CONFIRMED task is
    /// always the owner's to confirm; a project that lands directly on main never merges by itself.
    /// Criteria are always the owner's. The merges name the project's main branch, `main`. An agent
    /// that pushes its own work to main asks nobody to merge it (§10.5 O-L2), so no merge comes to the owner on that line.
    /// A request that named no line (`linePending`, P-M2) has nothing decided about where work lands,
    /// so no merge is listed — web's `line === null`.
    public static func comesToYou(line: IntegrationLine,
                                  ownerConfirmed: [StartPlanNamedTask],
                                  main: String = RunSettings.defaultMainBranch,
                                  deliveryMode: DeliveryMode = .platform,
                                  linePending: Bool = false,
                                  l10n: OrbitL10n = OrbitL10n(.en)) -> [ComesToYouItem] {
        let words = Words(l10n)
        let confirms: [ComesToYouItem] = ownerConfirmed.count > 3
            ? [ComesToYouItem(text: tasksYouConfirm(ownerConfirmed.count, l10n: l10n))]
            : ownerConfirmed.map { ComesToYouItem(text: "\($0.label) · \($0.title)", detail: words.youConfirm) }
        // Only a main line's merges ask the owner, and not while the agent pushes its own work.
        let merges: [ComesToYouItem] = !linePending && line == .main && deliveryMode != .agentPush
            ? [ComesToYouItem(text: eachMergeInto(main, l10n: l10n))] : []
        return confirms + merges + [ComesToYouItem(text: words.criteriaChanges)]
    }

    // MARK: the plan, by level

    /// What the plan calls a task: the marker its title opens with — "A · …", "① 服务端 · …", "3) …",
    /// "B：…", "P1 Web：…", "P1a · …" — and otherwise the title itself, cut short. A plan is written
    /// with those markers when its tasks are meant to be named by them, and a title with none is
    /// named whole.
    public static func planTaskLabel(_ title: String) -> String {
        let text = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let scalars = Array(text.unicodeScalars)
        if let first = scalars.first,
           (0x2460...0x2473).contains(first.value) || (0x2776...0x277F).contains(first.value) {
            return String(Character(first))
        }
        if let marker = leadingMarker(scalars) { return marker }
        if let code = leadingCode(scalars) { return code }
        guard scalars.count > 24 else { return text }
        var cut = String.UnicodeScalarView()
        cut.append(contentsOf: scalars.prefix(23))
        return String(cut) + "…"
    }

    /// One ASCII letter or one or two digits, followed at once by `.`, `)`, `:` or `：`, or by
    /// spaces and then one of `· - – — : ： |` standing on its own — the browser's
    /// `/^([A-Za-z]|\d{1,2})(?:[.):：]|\s+[·\-–—:：|](?:\s|$))/u`, spelled out.
    private static func leadingMarker(_ s: [Unicode.Scalar]) -> String? {
        guard let first = s.first else { return nil }
        let lengths: [Int]
        if first.isASCII, first.properties.isAlphabetic {
            lengths = [1]
        } else if isDigit(first) {
            lengths = s.count > 1 && isDigit(s[1]) ? [2, 1] : [1]
        } else {
            return nil
        }
        for length in lengths where separatorFollows(s, at: length) {
            var marker = String.UnicodeScalarView()
            marker.append(contentsOf: s[0..<length])
            return String(marker)
        }
        return nil
    }

    /// A capital, one or two digits and at most one small letter — "P1", "D12", "P1a" — followed at
    /// once by `.`, `)`, `:`, `：` or a space: a code rather than a word, so a space is separator
    /// enough — the browser's `/^([A-Z]\d{1,2}[a-z]?)(?:[.):：]|\s)/u`, spelled out.
    private static func leadingCode(_ s: [Unicode.Scalar]) -> String? {
        guard s.count > 2, ("A"..."Z").contains(s[0]), isDigit(s[1]) else { return nil }
        var length = isDigit(s[2]) ? 3 : 2
        if length < s.count, ("a"..."z").contains(s[length]) { length += 1 }
        guard length < s.count,
              ".):：".unicodeScalars.contains(s[length]) || s[length].properties.isWhitespace
        else { return nil }
        var code = String.UnicodeScalarView()
        code.append(contentsOf: s[0..<length])
        return String(code)
    }

    private static func isDigit(_ scalar: Unicode.Scalar) -> Bool {
        ("0"..."9").contains(scalar)
    }

    private static func separatorFollows(_ s: [Unicode.Scalar], at p: Int) -> Bool {
        guard p < s.count else { return false }
        if ".):：".unicodeScalars.contains(s[p]) { return true }
        var q = p
        while q < s.count, s[q].properties.isWhitespace { q += 1 }
        guard q > p, q < s.count, "·-–—:：|".unicodeScalars.contains(s[q]) else { return false }
        return q + 1 == s.count || s[q + 1].properties.isWhitespace
    }

    /// "A, B and C", with the list words of the UI language (`sessions.ownerRequestList…`).
    static func joinAnd(_ words: [String], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard words.count > 1 else { return words.first ?? "" }
        return words.dropLast().joined(separator: l10n.t(OrbitL10n.Sessions.ownerRequestListSeparator))
            + l10n.t(OrbitL10n.Sessions.ownerRequestListLast) + words[words.count - 1]
    }

    /// A task's title without the label the plan already calls it by: "P1a · wiki-worker …" is
    /// listed as "P1a" and "wiki-worker …" — web's `planTaskRest`.
    public static func planTaskRest(_ title: String, label: String) -> String {
        let text = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard label != text, text.hasPrefix(label) else { return text }
        var rest = Substring(text.dropFirst(label.count))
        rest = rest.drop(while: { $0.isWhitespace })
        if let first = rest.first, ".):：·-–—|".contains(first) { rest = rest.dropFirst() }
        let trimmed = String(rest.drop(while: { $0.isWhitespace }))
        return trimmed.isEmpty ? text : trimmed
    }

    /// "5 in parallel": a level of more than one task.
    public static func inParallel(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startInParallel, ["count": .number(count)])
    }

    /// The plan in levels — the batch-create review's rule (`batchLevels`, web's `planLevels`): a task
    /// sits one level after the deepest of what it waits on, and tasks on one level do not wait on
    /// each other. Tasks are given oldest first, which is the order within a level; an edge to a task
    /// outside `tasks` (settled work, another project) waits on nothing here, and a cycle the server
    /// would never have allowed is cut rather than followed.
    public static func planLevels(_ tasks: [StartPlanTask]) -> [[StartPlanLevelTask]] {
        var known = Set<String>()
        for task in tasks { known.insert(task.id) }
        var prerequisites: [String: [String]] = [:]
        for task in tasks {
            var seen = Set<String>()
            prerequisites[task.id] = task.after.filter { known.contains($0) && $0 != task.id && seen.insert($0).inserted }
        }
        var level: [String: Int] = [:]
        func depth(_ id: String, _ seen: inout Set<String>) -> Int {
            if let at = level[id] { return at }
            if seen.contains(id) { return 0 }
            seen.insert(id)
            var at = 0
            for each in prerequisites[id] ?? [] { at = max(at, 1 + depth(each, &seen)) }
            level[id] = at
            return at
        }
        var levels: [[StartPlanLevelTask]] = []
        for task in tasks {
            var seen = Set<String>()
            let at = depth(task.id, &seen)
            while levels.count <= at { levels.append([]) }
            levels[at].append(StartPlanLevelTask(
                id: task.id, label: planTaskLabel(task.title), title: task.title,
                now: at == 0 && task.autoRunWhenReady != false,
                you: task.completionCriterion == "OWNER_CONFIRMED"))
        }
        return levels.filter { !$0.isEmpty }
    }

    /// The plan as the card reads it, off the project's dependency graph: the tasks nothing
    /// cancelled, in levels, and what the list of what comes to the owner reads off them. A folded
    /// graph is a plan too big to list, and says only how many tasks it holds.
    public static func planView(graph: ProjectDependencyGraph?, fallbackCount: Int) -> StartPlanView {
        // Folded is what the server says of a graph with any mark that is not a task
        // (`project-graph-fold.ts`), which is how this build reads it off the marks.
        guard let graph, !graph.truncated, !graph.marks.contains(where: { $0.kind != .task }) else {
            return StartPlanView(count: graph?.taskCount ?? fallbackCount, levels: nil,
                                 ownerConfirmed: [], startsNow: [])
        }
        // Unfolded, every mark is one task. Cancelled ones are not part of the plan, and settled
        // ones run nothing and ask nobody, so neither is listed or counted.
        let tasks = graph.marks.filter { $0.status != "CANCELLED" }
        let planned = tasks.filter { $0.status != "DONE" }.map { mark in
            StartPlanTask(id: mark.id, title: mark.title,
                          after: graph.edges.filter { $0.targetMarkId == mark.id }.map(\.sourceMarkId),
                          completionCriterion: mark.completionCriterion,
                          autoRunWhenReady: mark.autoRunWhenReady)
        }
        let levels = planned.isEmpty ? nil : planLevels(planned)
        return StartPlanView(
            count: tasks.count,
            levels: levels,
            ownerConfirmed: planned.filter { $0.completionCriterion == "OWNER_CONFIRMED" }.map {
                let label = planTaskLabel($0.title)
                return StartPlanNamedTask(label: label, title: planTaskRest($0.title, label: label))
            },
            startsNow: (levels?.first ?? []).filter(\.now).map(\.label))
    }

    /// The shrink below which the card stops drawing the whole plan and opens it at its frontier: the browser's
    /// `MIN_FIT_ZOOM`, the line its project page draws between fitting a plan and opening on its
    /// frontier (docs/mocks/start-card-web-width, board 02, approved 2026-10-09).
    public static let planGraphMinFit = 0.7

    // The start card's other shared numbers (docs/design/start-card-system.md, section 7), in pt, with
    // the fit scale above; `StartCardSystemParityTests` pins all six across the clients.

    /// The review's layout is compact below this surface width, and regular from it.
    public static let reviewCompactBelow = 720.0
    /// The review's layout is wide from this surface width, and regular below it.
    public static let reviewWideFrom = 1100.0
    /// The plan column in the wide layout.
    public static let reviewPlanColumn = 680.0
    /// The scale the pannable plan graph opens at.
    public static let planGraphReadableScale = 0.75
    /// The fixed height of the one-column plan preview.
    public static let planPreviewHeight = 260.0

    // MARK: the review's layout, and the plan rule (docs/design/start-card-system.md, sections 3 and 4)

    /// The review's layout for its own surface width — not the device's: 720 belongs to regular,
    /// 1100 to wide.
    public static func reviewLayout(width: Double) -> StartReviewLayout {
        if width < reviewCompactBelow { return .compact }
        return width < reviewWideFrom ? .regular : .wide
    }

    // MARK: iPadOS, the review sheet (docs/design/start-card-system.md, section 8)

    /// The room an iPadOS review sheet keeps from its window's edges.
    public static let reviewSheetMargin = 24.0
    /// The widest the review grows: the web dialog's and the macOS sheet's 1320.
    public static let reviewSheetMaxWidth = 1320.0
    /// The tallest the macOS review sheet grows (the web dialog's 820).
    public static let reviewSheetMaxHeight = 820.0
    /// The widest a form-style sheet grows, in a window without room for the wide layout.
    public static let reviewFormSheetWidth = 820.0

    /// The iPadOS review sheet's size over a window `windowWidth` × `windowHeight`: page-style — as
    /// wide as the window allows, up to `reviewSheetMaxWidth` — where that reaches the wide layout (an
    /// iPad in landscape), and otherwise form-style, at most `reviewFormSheetWidth` (an iPad in
    /// portrait, a split view): either way the layout is then the sheet's own measured width's to
    /// say (`reviewLayout`). Nil in a window too narrow for a regular sheet, which keeps the
    /// system's own.
    public static func reviewSheetSize(windowWidth: Double, windowHeight: Double) -> StartReviewSheetSize? {
        let room = windowWidth - 2 * reviewSheetMargin
        guard room >= reviewCompactBelow else { return nil }
        let height = max(0, windowHeight - 2 * reviewSheetMargin)
        return StartReviewSheetSize(width: room >= reviewWideFrom ? min(room, reviewSheetMaxWidth)
                                                                  : min(room, reviewFormSheetWidth),
                                    height: height)
    }

    /// The pannable plan's chip: the graph's own summary, and while the plan is opened at a scale
    /// the fit scale would not show whole, how to see it whole (web's `ProjectCanvas` panel).
    public static func pannableChip(_ summary: String, zoom: Double, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        zoom >= planGraphMinFit ? "\(summary) · \(Words(l10n).zoomOutForWholePlan)" : summary
    }

    /// How far below the preview's top edge its frontier sits.
    static let planPreviewTopInset = 12.0

    /// How zone C draws, for a plan area `planWidth` wide in `layout`: the whole graph while it fits
    /// at `planGraphMinFit` or better; otherwise, in the wide layout, the pannable graph at
    /// `planGraphReadableScale`, and in one column a preview `planPreviewHeight` tall at the same
    /// scale; both open at the frontier. The level list only when there is no graph to draw — none
    /// read, a folded or truncated read, or no area measured yet — never because the plan is big.
    public static func planOutcome(_ graph: ProjectDependencyGraph?, planWidth: Double,
                                   layout: StartReviewLayout) -> StartPlanOutcome {
        guard let graph, planWidth > 0, !graph.truncated,
              !graph.marks.contains(where: { $0.kind != .task }) else { return .list }
        let prepared = ProjectGraph.prepare(graph, expanded: [])
        guard !prepared.marks.isEmpty else { return .list }
        let drawn = ProjectGraph.layout(marks: prepared.marks, edges: prepared.edges, direction: .topToBottom,
                                        availableWidth: planWidth)
        let fit = drawn.fit(width: planWidth)
        if fit >= planGraphMinFit {
            return .fitted(StartPlanDrawing(layout: drawn, edges: prepared.edges, scale: fit,
                                            origin: ProjectGraph.Point(x: (planWidth - drawn.width * fit) / 2, y: 0)))
        }
        let scale = planGraphReadableScale
        let origin = frontierOrigin(drawn, scale: scale, planWidth: planWidth)
        let drawing = StartPlanDrawing(layout: drawn, edges: prepared.edges, scale: scale, origin: origin)
        return layout == .wide ? .pannable(drawing) : .preview(drawing)
    }

    /// Where the frontier is: the first mark, top to bottom and then left to right, that is not
    /// finished — or the last one, where a finished plan's story ends (web's `projectGraphOverview`).
    public static func planFrontier(_ layout: ProjectGraph.Layout) -> ProjectGraph.Box? {
        let ordered = layout.placements.sorted { ($0.box.y, $0.box.x) < ($1.box.y, $1.box.x) }
        return (ordered.first { ProjectGraph.state(of: $0.mark) != .complete } ?? ordered.last)?.box
    }

    /// The layout's origin in the plan area that puts the frontier near the top, centred across —
    /// held so the drawing never leaves empty area beside it when it is wider than the area.
    static func frontierOrigin(_ layout: ProjectGraph.Layout, scale: Double, planWidth: Double) -> ProjectGraph.Point {
        let width = layout.width * scale
        guard let frontier = planFrontier(layout) else { return ProjectGraph.Point(x: 0, y: 0) }
        let x = width <= planWidth ? (planWidth - width) / 2
            : min(0, max(planWidth - width, planWidth / 2 - frontier.midX * scale))
        return ProjectGraph.Point(x: x, y: min(0, planPreviewTopInset - frontier.y * scale))
    }

    // MARK: How it runs, one row per setting (docs/design/start-card-system.md, section 5)

    /// The rows under the coordinator's sentence, in order, each with the value it shows at its right. A request with
    /// no line draws `landsWhenCommits` in place of the line, its delivery, its main branch and its
    /// landing check; Delivery is a row only on a main line, where the read offers the choice;
    /// Main branch only for a project with a branch to name; the landing check reads Not used
    /// directly on main, where it is not run, and its editor says why (web's `landingValue`).
    public static func settingRows(_ draft: StartSettingsDraft, l10n: OrbitL10n = OrbitL10n(.en)) -> [StartSettingRow] {
        let run = RunSettings.Words(l10n)
        let atMost = StartSettingRow(key: .atMost, name: run.atMost,
                                     value: RunSettings.countAtATime(draft.maxConcurrentTasks, l10n: l10n))
        if draft.usesLandingPolicy {
            let policy = StartPolicyCopy.Words(l10n)
            return [
                StartSettingRow(key: .mainBranch, name: policy.landsInto, value: draft.main),
                StartSettingRow(key: .intoMain, name: policy.intoTarget(draft.main),
                                value: policy.authorityValue(draft.landingAuthority)),
                StartSettingRow(key: .landingPolicy, name: policy.landingPolicy,
                                value: draft.landingPolicyRowValue(l10n)),
                atMost,
            ]
        }
        var rows: [StartSettingRow] = []
        if !draft.linePending {
            rows.append(StartSettingRow(key: .line, name: run.tasksLandOn,
                                        value: draft.line == .main ? RunSettings.lineMain(draft.main, l10n: l10n)
                                                                   : run.lineProjectBranch))
            if draft.deliveryMode != nil, draft.line == .main {
                rows.append(StartSettingRow(key: .delivery, name: run.delivery,
                                            value: RunSettings.deliveryLabel(draft.agentPushes ? .agentPush : .platform,
                                                                             l10n: l10n)))
            }
            if let upstream = draft.upstream {
                rows.append(StartSettingRow(key: .mainBranch, name: run.mainBranch, value: upstream))
            }
        }
        rows.append(atMost)
        return rows
    }

    // MARK: the press

    /// The body a press sends: the seal, every setting, and the request it answers. The branch the
    /// coordinator named rides only with a project branch — the door refuses a branch name on a
    /// line that has none — and an empty merge check is none. The main branch on the card is the
    /// owner's choice once pressed, so it rides whenever the card offered one: a project with no
    /// repository has none, and the door refuses one for it. The delivery mode rides with a main
    /// line only — the door refuses `AGENT_PUSH` anywhere else (409 `DELIVERY_MODE_NEEDS_MAIN_LINE`)
    /// — and a card that offered no choice records none.
    public static func body(request: ProjectStartRequest, draft: StartSettingsDraft,
                            requestId: String?) -> StartProjectRequestBody {
        let branch = request.settings.projectBranchName ?? ""
        let check = draft.mergeCheckCommand.trimmingCharacters(in: .whitespacesAndNewlines)
        let upstream = draft.upstream ?? ""
        let policyInput: ProjectLandingPolicyInput? = draft.usesLandingPolicy
            ? ProjectLandingPolicyInput(
                upstreamRef: upstream.isEmpty ? nil : RunSettings.mainBranchRef(upstream),
                authority: draft.landingAuthority,
                policyText: draft.landingPolicyText.trimmingCharacters(in: .whitespacesAndNewlines),
                hardGuardrails: draft.landingPolicyGuardrails)
            : nil
        // A request that named no line is answered with none (P-M2): nothing about the line, its
        // main branch, its delivery or its landing check is sent, and the merge check rides as the
        // card shows it (board D8).
        if draft.linePending {
            return StartProjectRequestBody(
                criteriaDigest: request.criteriaDigest, line: nil,
                maxConcurrentTasks: draft.maxConcurrentTasks,
                mergeCheckCommand: check.isEmpty ? nil : check, requestId: requestId,
                mergeCheckTimeoutSeconds: draft.mergeCheckTimeoutSeconds,
                landingPolicy: policyInput)
        }
        return StartProjectRequestBody(
            criteriaDigest: request.criteriaDigest,
            line: draft.line,
            projectBranchName: draft.line == .projectBranch && !branch.isEmpty ? branch : nil,
            upstreamRef: upstream.isEmpty ? nil : RunSettings.mainBranchRef(upstream),
            maxConcurrentTasks: draft.maxConcurrentTasks,
            mergeCheckCommand: check.isEmpty ? nil : check,
            requestId: requestId,
            deliveryMode: draft.line == .main ? draft.deliveryMode : nil,
            landingCheckCommand: draft.landingCheckCommand.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : draft.landingCheckCommand,
            landingCheckTimeoutSeconds: draft.landingCheckTimeoutSeconds,
            mergeCheckTimeoutSeconds: draft.mergeCheckTimeoutSeconds,
            landingPolicy: policyInput)
    }

    /// The main branch a start opens with, by name: the first of the one this project's owner
    /// already chose for it, the one they chose last for its repository, the one the coordinator
    /// suggests, and main (contract L6) — web's `startMainBranch`. An earlier choice of the owner's
    /// outranks a suggestion; a main branch the project only stands on by default is nobody's
    /// choice, and a read that failed (`standing` nil) says nothing at all.
    public static func mainBranch(suggested: String?, standing: ProjectIntegrationView?) -> String {
        var chosen: String?
        if let at = standing?.upstreamChosenAt, !at.isEmpty { chosen = standing?.upstreamRef }
        return RunSettings.mainBranchName(chosen ?? standing?.lastMainBranch?.branch ?? suggested)
    }

    /// The project branch as the first option names it: the ref the coordinator named, else the
    /// server's default name, else (an older server) `project/<id>`, without `refs/heads/`.
    public static func branch(_ request: ProjectStartRequest, projectID: String) -> String {
        let ref = request.settings.projectBranchName ?? request.defaultProjectBranchName
            ?? "refs/heads/project/\(projectID)"
        return ref.hasPrefix("refs/heads/") ? String(ref.dropFirst("refs/heads/".count)) : ref
    }

    // MARK: whether it is asked, and whether it can be answered

    /// The request this conversation is asked about right now: the project's open `START_REQUEST`,
    /// with a request this build can read, while the project has not been started. Nil otherwise —
    /// including while either read has not answered, which is not a request.
    public static func live(openItems: ProjectOpenItemsView?,
                            started: Bool?) -> ProjectOpenItemRow? {
        guard started == false, let row = openItems?.startRequest, row.startRequest != nil
        else { return nil }
        return row
    }

    /// Where the card drawn for the request `itemID` stands right now, derived from the reads and
    /// from nothing else.
    public enum Standing: Equatable, Sendable {
        /// The request is the project's open one, about the seal standing now: Start is live.
        case live
        /// The request no longer stands — replaced, withdrawn, or naming a seal the criteria have
        /// moved past — so a press would start nothing a reader agreed to.
        case gone
        /// A read has not answered, so no version can be named to start on.
        case unread
    }

    public static func standing(itemID: String, request: ProjectStartRequest,
                                openItems: ProjectOpenItemsView?,
                                confirmation: StandardSetConfirmationStanding?,
                                started: Bool?) -> Standing {
        guard openItems != nil, let confirmation, started != nil else { return .unread }
        guard let live = live(openItems: openItems, started: started), live.itemId == itemID,
              confirmation.currentVersion.digest == request.criteriaDigest else { return .gone }
        return .live
    }

    /// Why Start is dead, or nil while it is live — web's `SessionStartProjectCard` says the same
    /// two sentences for the same two facts.
    public static func staleExplanation(_ standing: Standing, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        switch standing {
        case .live:   return nil
        case .gone:   return Words(l10n).requestGone
        case .unread: return AcceptanceConfirmations.staleExplanation(nil)
        }
    }

    /// Whether the card is still asking — what the needs-you bar counts. A card whose request no
    /// longer stands is left on screen, dimmed, and stops being counted: pointing a reader at a card
    /// with nothing to press is worse than saying nothing. One that could not be read stays open,
    /// for `AcceptanceConfirmations.isOpen`'s reason.
    public static func isOpen(_ standing: Standing) -> Bool {
        standing != .gone
    }
}

/// One task of the plan. `after` names its prerequisites by id; the two settlement facts are what
/// the card marks it by (Now, You) and counts in what comes to the owner.
public struct StartPlanTask: Equatable, Sendable {
    public let id: String
    public let title: String
    public let after: [String]
    public let completionCriterion: String?
    public let autoRunWhenReady: Bool?

    public init(id: String, title: String, after: [String] = [], completionCriterion: String? = nil,
                autoRunWhenReady: Bool? = nil) {
        self.id = id
        self.title = title
        self.after = after
        self.completionCriterion = completionCriterion
        self.autoRunWhenReady = autoRunWhenReady
    }
}

/// One task as a level of the plan lists it.
public struct StartPlanLevelTask: Equatable, Sendable, Identifiable {
    public let id: String
    public let label: String
    public let title: String
    /// Orbit starts it the moment the project does: first level, and not set to start by hand.
    public let now: Bool
    /// The owner confirms it (OWNER_CONFIRMED).
    public let you: Bool

    public init(id: String, label: String, title: String, now: Bool, you: Bool) {
        self.id = id
        self.label = label
        self.title = title
        self.now = now
        self.you = you
    }
}

/// A task by the label the plan calls it and the rest of its title.
public struct StartPlanNamedTask: Equatable, Sendable {
    public let label: String
    public let title: String

    public init(label: String, title: String) {
        self.label = label
        self.title = title
    }
}

/// The plan as the card reads it: how many tasks, the plan in levels (nil when the graph came back
/// folded — a plan too big to list), and the facts the list of what comes to the owner reads.
public struct StartPlanView: Equatable, Sendable {
    public let count: Int
    public let levels: [[StartPlanLevelTask]]?
    /// Its OWNER_CONFIRMED tasks, by label and the rest of their title.
    public let ownerConfirmed: [StartPlanNamedTask]
    /// The labels of the tasks Orbit starts the moment the project does.
    public let startsNow: [String]

    public init(count: Int, levels: [[StartPlanLevelTask]]?, ownerConfirmed: [StartPlanNamedTask],
                startsNow: [String]) {
        self.count = count
        self.levels = levels
        self.ownerConfirmed = ownerConfirmed
        self.startsNow = startsNow
    }
}

/// The review's three layouts, chosen by its own surface width (`StartProject.reviewLayout`): one
/// column A → B → C in compact and regular, and in wide the header across the top over the plan
/// column and the decision column.
public enum StartReviewLayout: Equatable, Sendable {
    case compact, regular, wide
}

/// An iPadOS review sheet's size (`StartProject.reviewSheetSize`).
public struct StartReviewSheetSize: Equatable, Sendable {
    public let width: Double
    public let height: Double

    public init(width: Double, height: Double) {
        self.width = width
        self.height = height
    }
}

/// The plan graph as zone C draws it: the layout, at `scale`, with its origin at `origin` in the plan
/// area — centred for a fitted plan, and for a preview or the pannable graph where its frontier sits
/// near the top.
public struct StartPlanDrawing: Equatable, Sendable {
    public let layout: ProjectGraph.Layout
    public let edges: [ProjectGraphEdge]
    public let scale: Double
    public let origin: ProjectGraph.Point
}

/// How zone C draws (`StartProject.planOutcome`).
public enum StartPlanOutcome: Equatable, Sendable {
    /// The whole graph, as tall as it needs, no scrolling inside the plan.
    case fitted(StartPlanDrawing)
    /// The wide layout's left column: panned and zoomable, opened at the frontier.
    case pannable(StartPlanDrawing)
    /// One column: `StartProject.planPreviewHeight` tall, opened at the frontier, not pannable; a
    /// press anywhere on it opens the full-screen graph.
    case preview(StartPlanDrawing)
    /// No graph to draw: the plan by level, and the graph a press away where there is one.
    case list
}

/// One row of How it runs: the setting's name at the left, its value and a `›` at the right, and a
/// press opens its editor in place.
public struct StartSettingRow: Equatable, Sendable, Identifiable {
    public enum Key: String, Equatable, Sendable {
        case line, delivery, mainBranch, intoMain, landingPolicy, atMost
    }

    public let key: Key
    public let name: String
    public let value: String
    public var id: String { key.rawValue }

    public init(key: Key, name: String, value: String) {
        self.key = key
        self.name = name
        self.value = value
    }
}

/// The settings as the card edits them. The count is always a number here — a Stepper has no empty
/// state — but it is still bounded by the door's own limits (`complete`).
public struct StartSettingsDraft: Equatable, Sendable {
    public var line: IntegrationLine
    /// The request named no line (P-M2): the card draws `StartProject.landsWhenCommits` in place of
    /// the line, its main branch, its delivery and its landing check, and the press sends none of
    /// them. `line` then stands for the project branch that sentence names.
    public var linePending: Bool = false
    /// The project's folder is not a git repository: nothing lands, so whatever was suggested about
    /// landing is left out, and the card says why in place of `landsWhenCommits`. Always `linePending`.
    public var folderNotGit: Bool = false
    /// The main branch by name, `refs/heads/` left off: what the Main branch row shows and the reader
    /// picks or types — nil for a project with no repository, which has no main branch to choose
    /// and no row.
    public var upstream: String?
    public var maxConcurrentTasks: Int
    public var landingCheckCommand: String
    public var landingCheckTimeoutSeconds: Int?
    public var mergeCheckTimeoutSeconds: Int?
    public var mergeCheckCommand: String
    /// How the work reaches main (§10.5 O-L1, A-Q21) — nil where the card offers no choice: a read
    /// that does not say, or a server that predates it. `agentPush` only while the line is main.
    public var deliveryMode: DeliveryMode?
    /// Agent-First Landing Policy fields (§11.2, start-card-system.md §5).
    public var landingPolicyText: String = ""
    public var landingPolicyProposedText: String? = nil
    public var landingAuthority: LandingAuthority = .askOwner
    public var landingPolicyGuardrails: [HardGuardrailSpec] = []
    public var verifiedWikiCount: Int = 0

    public var usesLandingPolicy: Bool {
        landingPolicyProposedText != nil
            || !landingPolicyText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    public var landingPolicyIsCustom: Bool {
        guard let proposed = landingPolicyProposedText else {
            return !landingPolicyText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        return landingPolicyText.trimmingCharacters(in: .whitespacesAndNewlines)
            != proposed.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public var landingPolicyRowValue: String { landingPolicyRowValue(OrbitL10n(.en)) }
    public func landingPolicyRowValue(_ l10n: OrbitL10n) -> String {
        let words = StartPolicyCopy.Words(l10n)
        let trimmed = landingPolicyText.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return words.none }
        return landingPolicyIsCustom ? words.custom : words.proposed
    }

    public init(line: IntegrationLine, upstream: String? = nil, maxConcurrentTasks: Int,
                mergeCheckCommand: String = "", deliveryMode: DeliveryMode? = nil,
                landingCheckCommand: String = "", landingCheckTimeoutSeconds: Int? = nil, mergeCheckTimeoutSeconds: Int? = nil,
                landingPolicyText: String = "", landingPolicyProposedText: String? = nil,
                landingAuthority: LandingAuthority = .askOwner,
                landingPolicyGuardrails: [HardGuardrailSpec] = [],
                verifiedWikiCount: Int = 0) {
        self.line = line
        self.upstream = upstream
        self.maxConcurrentTasks = maxConcurrentTasks
        self.mergeCheckCommand = mergeCheckCommand
        self.landingCheckCommand = landingCheckCommand
        self.landingCheckTimeoutSeconds = landingCheckTimeoutSeconds
        self.mergeCheckTimeoutSeconds = mergeCheckTimeoutSeconds
        self.deliveryMode = deliveryMode
        self.landingPolicyText = landingPolicyText
        self.landingPolicyProposedText = landingPolicyProposedText
        self.landingAuthority = landingAuthority
        self.landingPolicyGuardrails = landingPolicyGuardrails
        self.verifiedWikiCount = verifiedWikiCount
    }

    /// The card's draft of what a suggestion says. Every project is Automatic, so a suggestion's
    /// `automatic`, from a coordinator that still sends one, is not read. The main branch is the first that
    /// `StartProject.mainBranch` finds, and only for a project the integration read (`standing`)
    /// says has a repository: a read that does not say whether it has one offers none. Delivery is
    /// offered once that read says the server takes it: what the project already chose when that is
    /// the agent's way on a line that stays main, and otherwise Orbit's — the default (A-Q21).
    public init(_ settings: ProjectStartSettings, standing: ProjectIntegrationView? = nil) {
        if standing?.folderNotGit == true {
            self.init(line: .projectBranch, maxConcurrentTasks: settings.maxConcurrentTasks)
            linePending = true
            folderNotGit = true
            return
        }
        let repository = standing?.repository ?? ""
        let policy = settings.landingPolicy
        let resolvedUpstream: String?
        if let policy {
            resolvedUpstream = StartProject.mainBranch(suggested: policy.upstreamRef ?? settings.upstreamRef,
                                                       standing: standing)
        } else {
            resolvedUpstream = repository.isEmpty || settings.line == nil ? nil
                : StartProject.mainBranch(suggested: settings.upstreamRef, standing: standing)
        }
        self.init(line: settings.line ?? .projectBranch,
                  upstream: resolvedUpstream,
                  maxConcurrentTasks: settings.maxConcurrentTasks,
                  mergeCheckCommand: settings.mergeCheckCommand ?? "",
                  deliveryMode: standing?.deliveryMode == nil ? nil
                      : RunSettings.delivery(line: settings.line, mode: standing?.deliveryMode),
                  landingCheckCommand: settings.landingCheckCommand ?? "",
                  landingCheckTimeoutSeconds: settings.landingCheckTimeoutSeconds,
                  mergeCheckTimeoutSeconds: settings.mergeCheckTimeoutSeconds,
                  landingPolicyText: policy?.policyText ?? "",
                  landingPolicyProposedText: policy?.policyText,
                  landingAuthority: policy?.authority ?? .askOwner,
                  landingPolicyGuardrails: policy?.hardGuardrails ?? [],
                  verifiedWikiCount: policy?.verifiedWikiCount ?? 0)
        linePending = settings.line == nil && policy == nil
        if linePending { deliveryMode = nil }
    }

    /// Whether the agent pushes its own work here: only on a main line (§10.5 O-L2), where no merge
    /// into main then asks anybody.
    public var agentPushes: Bool {
        RunSettings.delivery(line: line, mode: deliveryMode) == .agentPush
    }

    /// Move the line, and with it the delivery: off a main line the agent cannot push, so the way
    /// the work reaches main goes back to Orbit's — the browser's line menu does the same.
    public mutating func chooseLine(_ line: IntegrationLine) {
        self.line = line
        if line != .main, deliveryMode != nil { deliveryMode = .platform }
    }

    /// The sentence How it runs opens with: who decides what, for the line, merge check and delivery
    /// chosen.
    public var automaticSays: String { automaticSays(OrbitL10n(.en)) }
    public func automaticSays(_ l10n: OrbitL10n) -> String {
        if linePending { return RunSettings.Words(l10n).automaticSaysNoLine }
        return agentPushes ? RunSettings.automaticSaysAgentPush(main: main, l10n: l10n)
                    : RunSettings.automaticSays(line: line, hasMergeCheck: hasMergeCheck, main: main, l10n: l10n)
    }

    /// The line under Delivery: why the agent may not push here, or what the chosen way means.
    public var deliveryHint: String { deliveryHint(OrbitL10n(.en)) }
    public func deliveryHint(_ l10n: OrbitL10n) -> String {
        RunSettings.deliveryHint(line: line, mode: deliveryMode, main: main, l10n: l10n)
    }

    /// The branch every sentence about where work goes names: the one on the card, or main for a
    /// project with no repository to have another.
    public var main: String {
        upstream ?? RunSettings.defaultMainBranch
    }

    /// Whether the draft is a set of settings the door would take: a line, and a whole number of
    /// tasks in range.
    public var complete: Bool {
        line != .unknown && (1...StartProject.maxConcurrentTasks).contains(maxConcurrentTasks)
            && (landingCheckTimeoutSeconds.map { $0 > 0 } ?? true)
            && (mergeCheckTimeoutSeconds.map { $0 > 0 } ?? true)
    }

    /// Whether a merge check is set: an empty one is a setting like any other, said as None.
    public var hasMergeCheck: Bool {
        !mergeCheckCommand.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

// MARK: - the words: How it runs, and the settings a start left behind

/// How a project runs, in the words the start card uses for each setting — and the one line a
/// start's settings are said in afterwards, on its receipt and on the "Project started" card.
/// Web's `RUN_*` declarations in `lib/projectStart.ts`.
public enum RunSettings {

    /// How it runs' words in one UI language, read from the shared catalog (`projects.startRun…`);
    /// the static members below are the English ones.
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }
        private func w(_ key: String) -> String { l10n.t(key) }

        public var tasksLandOn: String { w(OrbitL10n.Projects.startRunTasksLandOn) }
        public var lineProjectBranch: String { w(OrbitL10n.Projects.startRunLineProjectBranch) }
        public var lineProjectBranchHint: String { w(OrbitL10n.Projects.startRunLineProjectBranchHint) }
        public var mainBranch: String { w(OrbitL10n.Projects.startRunMainBranch) }
        public var mainBranchHint: String { w(OrbitL10n.Projects.startRunMainBranchHint) }
        public var lastChosen: String { w(OrbitL10n.Projects.startRunLastChosen) }
        public var typeABranch: String { w(OrbitL10n.Projects.startRunTypeABranch) }
        public var delivery: String { w(OrbitL10n.Projects.startRunDelivery) }
        public var deliveryPlatform: String { w(OrbitL10n.Projects.startRunDeliveryPlatform) }
        public var deliveryAgentPush: String { w(OrbitL10n.Projects.startRunDeliveryAgentPush) }
        public var agentPushConfirm: String { w(OrbitL10n.Projects.startRunAgentPushConfirm) }
        public var agentPushCancel: String { w(OrbitL10n.Common.cancel) }
        public var coordinator: String { w(OrbitL10n.Projects.startRunCoordinator) }
        public var notCode: String { w(OrbitL10n.Projects.startRunNotCode) }
        public var atMost: String { w(OrbitL10n.Projects.startRunAtMost) }
        public var summaryMergeCheckSet: String { w(OrbitL10n.Projects.startRunSummaryMergeCheckSet) }
        public var summaryNoMergeCheck: String { w(OrbitL10n.Projects.startRunSummaryNoMergeCheck) }
        public var settingDiffers: String { w(OrbitL10n.Projects.startRunSettingDiffers) }
        public var automaticSaysNoLine: String { w(OrbitL10n.Projects.startRunAutomaticOnNoLine) }
    }

    static let en = Words(OrbitL10n(.en))

    public static var tasksLandOn: String { en.tasksLandOn }
    public static var lineProjectBranch: String { en.lineProjectBranch }
    public static var lineProjectBranchHint: String { en.lineProjectBranchHint }

    /// The main branch: the branch a project's tasks start from and its finished work ends up on
    /// (`project_codebase.upstream_ref`). `main` until the owner chooses another — never probed, never
    /// `master` by guess (contract L6) — and every sentence here that says where work goes names the
    /// project's own, so a project on `master` reads "Directly into master" and one on `main` reads
    /// exactly as it always did. Each such sentence is a function of the branch, beside the constant
    /// that says it of main: the constants are the words the copy-parity tests read (here and on
    /// Android), and `StartProjectTests` holds every function, at main, to its constant word for word.
    public static let defaultMainBranch = "main"
    public static var mainBranch: String { en.mainBranch }
    public static var mainBranchHint: String { en.mainBranchHint }
    /// Under the start card's row while it shows the branch remembered for this repository.
    public static func lastChoiceFor(_ repository: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startRunLastChoiceFor, ["repository": .text(repository)])
    }
    /// How it runs: what choosing a main branch there also decides.
    public static func mainBranchRemembers(_ repository: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startRunMainBranchRemembers, ["repository": .text(repository)])
    }
    /// The remembered branch's tag in the picker.
    public static var lastChosen: String { en.lastChosen }
    /// The picker's head: whose branches it lists, or that there is no list to pick from.
    public static func branchesIn(_ workspace: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startRunBranchesIn, ["workspace": .text(workspace)])
    }
    public static var typeABranch: String { en.typeABranch }
    /// A typed name the runner never reported, offered as itself.
    public static func useBranch(_ name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startRunUseBranch, ["name": .text(name)])
    }
    /// A main branch as the doors take it, and as a sentence names it: a read's short name or a full
    /// ref, `main` for none.
    public static func mainBranchRef(_ name: String) -> String {
        "refs/heads/\(name)"
    }
    public static func mainBranchName(_ ref: String?) -> String {
        guard let ref, !ref.isEmpty else { return defaultMainBranch }
        return ref.hasPrefix("refs/heads/") ? String(ref.dropFirst("refs/heads/".count)) : ref
    }

    public static var lineMain: String { lineMain(defaultMainBranch) }
    public static var lineMainHint: String { lineMainHint(defaultMainBranch) }
    /// The two above, said of the project's main branch.
    public static func lineMain(_ main: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startRunLineMain, ["main": .text(main)])
    }
    public static func lineMainHint(_ main: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startRunLineMainHint, ["main": .text(main)])
    }

    /// How a finished task's work reaches main (§10.5 O-L1, A-Q21) — web's `RUN_DELIVERY*`: Orbit
    /// lands it — the default, and what every project did before the choice existed — or the agent
    /// pushes it there itself, which only a project that lands directly into its main branch can
    /// choose (409 `DELIVERY_MODE_NEEDS_MAIN_LINE` otherwise). Each hint is the owner's half of the
    /// sentence the task prompt tells the agent (O-L3).
    public static var delivery: String { en.delivery }
    public static var deliveryPlatform: String { en.deliveryPlatform }
    public static var deliveryAgentPush: String { en.deliveryAgentPush }
    public static func deliveryPlatformHint(_ main: String = defaultMainBranch,
                                            l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startRunDeliveryPlatformHint, ["main": .text(main)])
    }
    public static func deliveryAgentPushHint(_ main: String = defaultMainBranch,
                                             l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startRunDeliveryAgentPushHint, ["main": .text(main)])
    }
    /// What How it runs asks before the agent takes over a project with a merge into main still live
    /// (owner decision 2026-11-10): the switch changes what later tasks do, and the waiting card
    /// stays. Web's `runAgentPushConfirm*` / `RUN_AGENT_PUSH_*`.
    public static func agentPushConfirmTitle(_ main: String = defaultMainBranch,
                                             l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startRunAgentPushConfirmTitle, ["main": .text(main)])
    }
    public static func agentPushConfirmBody(_ main: String = defaultMainBranch,
                                            l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startRunAgentPushConfirmBody, ["main": .text(main)])
    }
    public static var agentPushConfirm: String { en.agentPushConfirm }
    public static var agentPushCancel: String { en.agentPushCancel }
    /// Why the agent may not push here: the project lands on a project branch, or no line is decided.
    public static func deliveryNeedsMainLine(_ main: String = defaultMainBranch,
                                             l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startRunDeliveryNeedsMainLine, ["main": .text(main)])
    }
    /// Directly into main's hint once the agent pushes there: no merge into main asks anybody (O-L2).
    public static func lineMainHintAgentPush(_ main: String = defaultMainBranch,
                                             l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startRunLineMainHintAgentPush, ["main": .text(main)])
    }

    /// The way a project's work reaches main on a line: the agent's only on a main line, and Orbit's
    /// on any other — a project branch, or none decided — whatever was chosen while it was main.
    /// Web's `draftDelivery`.
    public static func delivery(line: IntegrationLine?, mode: DeliveryMode?) -> DeliveryMode {
        line == .main && mode == .agentPush ? .agentPush : .platform
    }

    /// The line under Delivery: why the agent may not push here, or what the way it stands on means.
    public static func deliveryHint(line: IntegrationLine?, mode: DeliveryMode?,
                                    main: String = defaultMainBranch,
                                    l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard line == .main else { return deliveryNeedsMainLine(main, l10n: l10n) }
        return delivery(line: line, mode: mode) == .agentPush ? deliveryAgentPushHint(main, l10n: l10n)
                                                              : deliveryPlatformHint(main, l10n: l10n)
    }

    /// One of Delivery's two ways, as a row or a menu offers it: its words, what it means, and
    /// whether it can be chosen on the line — the agent's way is drawn but not offered off main,
    /// with the reason in place of what it means.
    public struct DeliveryChoice: Equatable, Sendable, Identifiable {
        public let mode: DeliveryMode
        public let label: String
        public let hint: String
        public let offered: Bool
        public var id: String { mode.rawValue }

        public init(mode: DeliveryMode, label: String, hint: String, offered: Bool) {
            self.mode = mode
            self.label = label
            self.hint = hint
            self.offered = offered
        }
    }

    /// Both ways, Orbit's first, for a project on `line`.
    public static func deliveryChoices(line: IntegrationLine?,
                                       main: String = defaultMainBranch,
                                       l10n: OrbitL10n = OrbitL10n(.en)) -> [DeliveryChoice] {
        let words = Words(l10n)
        return [
            DeliveryChoice(mode: .platform, label: words.deliveryPlatform,
                           hint: deliveryPlatformHint(main, l10n: l10n), offered: true),
            DeliveryChoice(mode: .agentPush, label: words.deliveryAgentPush,
                           hint: line == .main ? deliveryAgentPushHint(main, l10n: l10n)
                                               : deliveryNeedsMainLine(main, l10n: l10n),
                           offered: line == .main),
        ]
    }

    /// A way's words alone: what a menu's title shows.
    public static func deliveryLabel(_ mode: DeliveryMode, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        mode == .agentPush ? Words(l10n).deliveryAgentPush : Words(l10n).deliveryPlatform
    }

    /// How it runs' row for the coordinator: every project is Automatic, so the row has no switch,
    /// only the sentence under it (docs/mocks/all-projects-automatic ①) — web's `RUN_COORDINATOR`.
    public static var coordinator: String { en.coordinator }
    /// How it runs' summary headline for a project with no repository — web's `RUN_NOT_CODE`.
    public static var notCode: String { en.notCode }
    /// What the coordinator does, on a project branch: it runs the project, merges included.
    public static var automaticHintProjectBranch: String { automaticHint(.projectBranch) }
    /// …and directly into main, where the merging half is the one thing it never does by itself —
    /// and the way to skip that card is Delivery (owner decision 2026-11-10).
    public static var automaticHintMain: String { automaticHint(.main) }
    public static var atMost: String { en.atMost }

    public static var summaryMergeCheckSet: String { en.summaryMergeCheckSet }
    public static var summaryNoMergeCheck: String { en.summaryNoMergeCheck }
    /// What a setting that is not what the coordinator suggested says when it is pointed at.
    public static var settingDiffers: String { en.settingDiffers }

    /// The coordinator's sentence for the line chosen: the merge half follows the line, and names the
    /// project's main branch — the two constants above, for a project on main.
    public static func automaticHint(_ line: IntegrationLine, main: String = defaultMainBranch,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(line == .main ? OrbitL10n.Projects.startRunAutomaticHintMain
                             : OrbitL10n.Projects.startRunAutomaticHintProjectBranch, ["main": .text(main)])
    }

    /// The main-line sentence as it read before Delivery, for a server that reports no delivery mode:
    /// there is no Delivery row to point to.
    public static func automaticHintMainNoDelivery(_ main: String = defaultMainBranch,
                                                   l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startRunAutomaticHintMainNoDelivery, ["main": .text(main)])
    }

    /// The start card's sentence its How it runs opens with: who decides what, for the line and merge
    /// check chosen. What still comes to the owner is the list beneath it (`StartProject.comesToYou`).
    public static var automaticOnChecked: String { automaticSays(line: .projectBranch, hasMergeCheck: true) }
    public static var automaticOnUnchecked: String { automaticSays(line: .projectBranch, hasMergeCheck: false) }
    public static var automaticOnMain: String { automaticSays(line: .main, hasMergeCheck: false) }
    /// The same sentence for a request that named no line (P-M2): nothing is decided about where
    /// work lands, so it names no branch — web's `RUN_AUTOMATIC_ON_NO_LINE`.
    public static var automaticSaysNoLine: String { en.automaticSaysNoLine }

    /// The three above, said of the project's main branch.
    public static func automaticSays(line: IntegrationLine, hasMergeCheck: Bool,
                                     main: String = defaultMainBranch,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let key = line == .main ? OrbitL10n.Projects.startRunAutomaticOnMain
            : hasMergeCheck ? OrbitL10n.Projects.startRunAutomaticOnChecked
            : OrbitL10n.Projects.startRunAutomaticOnUnchecked
        return l10n.t(key, ["main": .text(main)])
    }

    /// The start card's sentence for a project whose agent pushes its own work (§10.5 O-L2): no
    /// merge into main asks anybody, because Orbit merges nothing there.
    public static func automaticSaysAgentPush(main: String = defaultMainBranch,
                                              l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startRunAutomaticOnAgentPush, ["main": .text(main)])
    }

    /// How it runs' Coordinator sentence for the same project: the merging half is the agent's.
    public static func automaticHintAgentPush(_ main: String = defaultMainBranch,
                                              l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startRunAutomaticHintAgentPush, ["main": .text(main)])
    }

    /// The words after the number: "At most 3 tasks at a time".
    public static func tasksAtATime(_ count: Int?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startRunTasksAtATime, ["count": .number(count ?? 0)])
    }

    /// The number with the words after it: "3 tasks at a time".
    public static func countAtATime(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startRunCountAtATime, ["count": .number(count)])
    }

    /// A project branch as a line names it: without `refs/heads/`. Only the old bare-id form,
    /// `project/<20 or more letters and digits>`, is cut to the first five characters of the id;
    /// a readable `project/<slug>-<8 chars>` is shown whole.
    public static func shortBranch(_ ref: String) -> String {
        let name = ref.hasPrefix("refs/heads/") ? String(ref.dropFirst("refs/heads/".count)) : ref
        let prefix = "project/"
        guard name.hasPrefix(prefix) else { return name }
        let id = Array(name.dropFirst(prefix.count).unicodeScalars)
        guard id.count >= 20, !id.contains(where: { $0 == "\n" || $0 == "\r" }),
              id.allSatisfy({ (48...57).contains($0.value) || (65...90).contains($0.value) || (97...122).contains($0.value) })
        else { return name }
        var head = String.UnicodeScalarView()
        head.append(contentsOf: id.prefix(5))
        return "\(prefix)\(String(head))…"
    }

    /// One setting of the one-line summary, and whether it is not what the start was asked for.
    public struct Part: Equatable, Sendable, Identifiable {
        public let key: ProjectStartSettingKey
        public let text: String
        public let differs: Bool

        public var id: String { key.rawValue }

        public init(key: ProjectStartSettingKey, text: String, differs: Bool) {
            self.key = key
            self.text = text
            self.differs = differs
        }
    }

    /// The settings a start left the project running with, in card order: the line, concurrency and
    /// the merge check — "project/34Wvw… · 3 tasks at a time · merge check set". Directly into the
    /// main branch the start recorded, main when it recorded none. Every project is Automatic, so the
    /// line says nothing of `automatic`, as web's `runSettingsParts` does not.
    public static func parts(_ settings: ProjectStartSettings,
                             differs: [ProjectStartSettingKey] = [],
                             l10n: OrbitL10n = OrbitL10n(.en)) -> [Part] {
        let words = Words(l10n)
        let tasks = settings.maxConcurrentTasks
        // A folder that is not a git repository: nothing lands, so only how many run at once is left.
        if settings.folderNotGit == true {
            return [Part(key: .maxConcurrentTasks, text: countAtATime(tasks, l10n: l10n),
                         differs: differs.contains(.maxConcurrentTasks))]
        }
        let line: String
        if settings.line == nil {
            line = StartProject.Words(l10n).landsWhenCommits
        } else if settings.line == .main {
            line = lineMain(mainBranchName(settings.upstreamRef), l10n: l10n)
        } else if let branch = settings.projectBranchName, !branch.isEmpty {
            line = shortBranch(branch)
        } else {
            line = words.lineProjectBranch
        }
        let check = (settings.mergeCheckCommand ?? "").isEmpty ? words.summaryNoMergeCheck
                                                               : words.summaryMergeCheckSet
        return [
            Part(key: .line, text: line, differs: differs.contains(.line)),
            Part(key: .maxConcurrentTasks, text: countAtATime(tasks, l10n: l10n),
                 differs: differs.contains(.maxConcurrentTasks)),
            Part(key: .mergeCheckCommand, text: check, differs: differs.contains(.mergeCheckCommand)),
        ]
    }

    public static func line(_ settings: ProjectStartSettings, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        parts(settings, l10n: l10n).map(\.text).joined(separator: " · ")
    }

    /// The same line for a reader who cannot see which parts are bold: every setting the owner
    /// changed is followed by what that means, as the browser's screen-reader text says it.
    public static func spokenLine(_ settings: ProjectStartSettings,
                                  differs: [ProjectStartSettingKey],
                                  l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let differ = Words(l10n).settingDiffers
        return parts(settings, differs: differs, l10n: l10n)
            .map { $0.differs ? "\($0.text) (\(differ))" : $0.text }
            .joined(separator: " · ")
    }
}

import Foundation

// The message telling a coordinator its project was started, as the control plane recorded it
// beside the turn's echo (`projectStarted`, apiserver `projects/project-started.ts`).
//
// The message itself is prose written for the AGENT — tool names, ids, `autoRunWhenReady` — and
// drawn as a message it fills a phone screen in the reader's own name. A person watching needs
// three facts from it: how the project was started, which project, and which of its tasks now wait
// on the coordinator. The web reads the same payload with `parseProjectStarted`
// (src/web/src/lib/projectStarted.ts) and draws it as `ProjectStartedCard.tsx`; this is that rule for
// iOS and macOS. A payload that is not a card parses as NOTHING rather than as half a card, which
// leaves a message with no payload (every one stored before this existed) drawn as it was.
// `ProjectStartedCopyParityTests` holds the words to the web's. Nothing here is derived from the prose.

/// How the project was started: "Start the project" (the owner confirming the criteria), or the
/// project page's Automatic switch.
public enum ProjectStartedBy: String, Sendable, Equatable, Codable {
    case confirmation = "CONFIRMATION"
    case `switch` = "SWITCH"
}

/// An open task nothing starts but the coordinator.
public struct ProjectStartedTask: Sendable, Equatable, Codable {
    public let id: String
    public let title: String

    public init(id: String, title: String) {
        self.id = id
        self.title = title
    }
}

/// One project start, as the control plane recorded it — a snapshot of what the platform knew when
/// the message reached the conversation. Mirrors `@orbit/shared`'s `ProjectStartedCard`.
public struct ProjectStarted: Sendable, Equatable, Codable {
    public let by: ProjectStartedBy
    /// The project, in the uuid spelling every other read of one uses.
    public let projectId: String
    public let projectTitle: String
    /// How many criteria the confirmation named; nil for the switch, which confirmed nothing.
    public let criteriaCount: Int?
    /// The waiting tasks the message listed, oldest first.
    public let held: [ProjectStartedTask]
    /// How many wait in all — never fewer than `held` lists.
    public let heldCount: Int
    /// The settings the start left the project running with, as it recorded them — nil for a start
    /// that recorded none (the Automatic switch, and every confirmation made before starts carried
    /// their settings), and for settings this build cannot read, which are left off whole rather
    /// than drawn half.
    public let settings: ProjectStartSettings?
    /// Which of `settings` are not what the start was asked for, in card order — what the settings
    /// line marks, so the coordinator reading its own conversation can see what it did not ask for.
    public let differsFromRequest: [ProjectStartSettingKey]
    /// Who started it.
    public var confirmedById: String? = nil

    public init(by: ProjectStartedBy, projectId: String, projectTitle: String,
                criteriaCount: Int? = nil, held: [ProjectStartedTask] = [], heldCount: Int? = nil,
                settings: ProjectStartSettings? = nil,
                differsFromRequest: [ProjectStartSettingKey] = []) {
        self.by = by
        self.projectId = projectId
        self.projectTitle = projectTitle
        self.criteriaCount = criteriaCount
        self.held = held
        self.heldCount = max(heldCount ?? 0, held.count)
        self.settings = settings
        self.differsFromRequest = settings == nil ? [] : differsFromRequest
    }

    /// Decoded by hand so that a card a build older than this one wrote into the transcript cache —
    /// with no settings and no list of differences — reads back as the card it was, rather than
    /// taking the cached bubble down with it.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(by: try c.decode(ProjectStartedBy.self, forKey: .by),
                  projectId: try c.decode(String.self, forKey: .projectId),
                  projectTitle: try c.decode(String.self, forKey: .projectTitle),
                  criteriaCount: try c.decodeIfPresent(Int.self, forKey: .criteriaCount),
                  held: try c.decodeIfPresent([ProjectStartedTask].self, forKey: .held) ?? [],
                  heldCount: try c.decodeIfPresent(Int.self, forKey: .heldCount),
                  settings: (try? c.decodeIfPresent(ProjectStartSettings.self,
                                                    forKey: .settings)) ?? nil,
                  differsFromRequest: (try? c.decodeIfPresent([ProjectStartSettingKey].self,
                                                              forKey: .differsFromRequest)) ?? [])
        confirmedById = try c.decodeIfPresent(String.self, forKey: .confirmedById)
    }

    /// The card a `user` event's payload carries, or nil for every other turn.
    public static func parse(_ payload: JSONValue) -> ProjectStarted? {
        parseCard(payload["projectStarted"])
    }

    /// The same reading for the card itself: the queued-turn projection
    /// (`QueuedTurnInfo.projectStarted`) hands over the object the echo would carry under that key,
    /// and one function reads both, so the card drawn while the message waits is the one the echo
    /// is drawn as. How it was started and which project are what make it one.
    public static func parseCard(_ value: JSONValue?) -> ProjectStarted? {
        guard case .object(let card)? = value,
              let raw = card["by"]?.stringValue, let by = ProjectStartedBy(rawValue: raw),
              let projectId = card["projectId"]?.stringValue, !projectId.isEmpty,
              let projectTitle = card["projectTitle"]?.stringValue else { return nil }
        var held: [ProjectStartedTask] = []
        if case .array(let rows)? = card["held"] {
            held = rows.compactMap { row in
                guard case .object(let task) = row,
                      let id = task["id"]?.stringValue, !id.isEmpty,
                      let title = task["title"]?.stringValue else { return nil }
                return ProjectStartedTask(id: id, title: title)
            }
        }
        var differs: [String] = []
        if case .array(let keys)? = card["differsFromRequest"] {
            differs = keys.compactMap(\.stringValue)
        }
        var started = ProjectStarted(by: by, projectId: projectId, projectTitle: projectTitle,
                              criteriaCount: count(card["criteriaCount"]), held: held,
                              heldCount: count(card["heldCount"]),
                              settings: ProjectStartSettings.parse(card["settings"]),
                              differsFromRequest: ProjectStartSettingKey.known(differs))
        started.confirmedById = card["confirmedById"]?.stringValue
        return started
    }

    private static func count(_ value: JSONValue?) -> Int? {
        guard let n = value?.intValue, n >= 0 else { return nil }
        return n
    }
}

/// The project's recorded start confirmation (`confirmation.startedWith != nil`), paired with its
/// project id so `ProjectStartedCardView` can fold `What this confirmed · N criteria` inline
/// instead of drawing a second `Decision recorded` receipt card beside it.
public struct StartConfirmationContext: Equatable, Sendable {
    public let projectId: String
    public let confirmation: RecordedStandardSetConfirmation

    public init(projectId: String, confirmation: RecordedStandardSetConfirmation) {
        self.projectId = projectId
        self.confirmation = confirmation
    }
}

extension ProjectStarted {
    /// Canonical project id spelling so a start turn and the conversation's confirmation read match
    /// whichever spelling each was served with (mirrors `OwnerAnswer.itemKey`).
    public static func projectKey(_ projectId: String) -> String {
        PublicID.storageKey(projectId)
    }

    /// The projects whose `CONFIRMATION` start turn is already drawn by this conversation — echoed,
    /// accepted, or still on the queue (excluding turns held in the pending tray).
    public static func confirmationStartProjects(_ state: TranscriptState) -> Set<String> {
        func isConfirmationStart(_ b: UserBubble) -> Bool {
            b.startedCard?.by == .confirmation
        }
        var projects: Set<String> = []
        for case .user(let b) in state.items where isConfirmationStart(b) {
            if let card = b.startedCard { projects.insert(projectKey(card.projectId)) }
        }
        for b in state.accepted where isConfirmationStart(b) {
            if let card = b.startedCard { projects.insert(projectKey(card.projectId)) }
        }
        for b in state.queued where isConfirmationStart(b) && !PendingTray.holds(b) {
            if let card = b.startedCard { projects.insert(projectKey(card.projectId)) }
        }
        return projects
    }

    /// Whether this conversation already carries a `CONFIRMATION` project-start turn (optionally
    /// restricted to `projectId`). When true, `TranscriptRows.build` omits the duplicate start
    /// `Decision recorded` receipt because `ProjectStartedCardView` folds the confirmed criteria in.
    public static func hasConfirmationStart(_ state: TranscriptState, projectId: String? = nil) -> Bool {
        let projects = confirmationStartProjects(state)
        guard let projectId else { return !projects.isEmpty }
        return projects.contains(projectKey(projectId))
    }

    /// The start confirmation to fold into `card`, or nil when `card` is not a `CONFIRMATION` start,
    /// `context` carries a later re-confirmation (`startedWith == nil`), or the projects differ.
    public static func confirmedCriteria(
        for card: ProjectStarted,
        in context: StartConfirmationContext?
    ) -> RecordedStandardSetConfirmation? {
        guard card.by == .confirmation,
              let context,
              context.confirmation.startedWith != nil,
              projectKey(context.projectId) == projectKey(card.projectId) else { return nil }
        return context.confirmation
    }
}

/// What the card says, in the web's own words: `ProjectStartedCard.tsx`, which
/// `ProjectStartedCopyParityTests` holds the other end to.
public enum ProjectStartedCard {
    /// How many waiting tasks the card lists before folding the rest away.
    public static let tasksShown = 3

    /// The card's words in one UI language, read from the shared catalog (`projects.startStarted…`);
    /// the static members below are the English ones.
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        public var startedLabel: String { l10n.t(OrbitL10n.Projects.startStartedLabel) }
        public var switchedOnLabel: String { l10n.t(OrbitL10n.Projects.startStartedSwitchedOn) }
        public var kindConfirmation: String { l10n.t(OrbitL10n.Projects.startStartedKindConfirmation) }
        public var kindSwitch: String { l10n.t(OrbitL10n.Projects.startStartedKindSwitch) }
        /// What the card says when no task waits on the coordinator.
        public var noneHeld: String { l10n.t(OrbitL10n.Projects.startStartedNoneHeld) }
        public var notification: String { l10n.t(OrbitL10n.Projects.startStartedNotification) }
        public var undelivered: String { l10n.t(OrbitL10n.Sessions.ownerAnswerUndelivered) }
        /// The fold the words the agent read stay behind.
        public var told: String { l10n.t(OrbitL10n.Projects.startStartedTold) }
        public var showFewer: String { l10n.t(OrbitL10n.Projects.startStartedShowFewer) }
    }

    private static let en = Words(OrbitL10n(.en))

    public static var startedLabel: String { en.startedLabel }
    public static var switchedOnLabel: String { en.switchedOnLabel }
    public static var kindConfirmation: String { en.kindConfirmation }
    public static var kindSwitch: String { en.kindSwitch }
    public static var noneHeld: String { en.noneHeld }
    public static var notification: String { en.notification }
    public static var undelivered: String { en.undelivered }
    public static var told: String { en.told }
    public static var showFewer: String { en.showFewer }

    public static func label(_ by: ProjectStartedBy, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        by == .confirmation ? Words(l10n).startedLabel : Words(l10n).switchedOnLabel
    }

    /// The chip beside the label: what the press was.
    public static func kind(_ by: ProjectStartedBy, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        by == .confirmation ? Words(l10n).kindConfirmation : Words(l10n).kindSwitch
    }

    /// The line over the waiting tasks.
    public static func heldLead(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startStartedHeldLead, ["count": .number(count)])
    }

    /// Who started it and how, as the foot line opens.
    public static func startedBy(_ card: ProjectStarted, l10n: OrbitL10n = OrbitL10n(.en),
                                 reader: TeamAccounts.Reader? = nil) -> String {
        let name = reader?.decidedBy(card.confirmedById, l10n: l10n)
        if card.by == .switch {
            return l10n.decided(OrbitL10n.Projects.startStartedBySwitch, OrbitL10n.Projects.startStartedBySwitchByMember, by: name)
        }
        guard let criteria = card.criteriaCount else {
            return l10n.decided(OrbitL10n.Projects.startStartedByYou, OrbitL10n.Projects.startStartedByMember, by: name)
        }
        return l10n.decided(OrbitL10n.Projects.startStartedByConfirming, OrbitL10n.Projects.startStartedByMemberConfirming, by: name,
                            ["count": .number(criteria)])
    }

    public static func showMore(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startStartedShowMore, ["count": .number(count)])
    }

    /// The waiting tasks beyond the ones the message listed, which only the project page names.
    public static func moreInProject(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startStartedMoreInProject, ["count": .number(count)])
    }

    /// "Show 5 more" / "Show fewer" — nil when every listed task is already on screen.
    public static func tasksToggle(_ card: ProjectStarted, expanded: Bool,
                                   l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard card.held.count > tasksShown else { return nil }
        return expanded ? Words(l10n).showFewer : showMore(card.held.count - tasksShown, l10n: l10n)
    }

    /// "Started by you, confirming 8 criteria · a notification, not an interruption · 3m ago".
    public static func meta(_ card: ProjectStarted, ts: String? = nil, now: Date = Date(),
                            l10n: OrbitL10n = OrbitL10n(.en), reader: TeamAccounts.Reader? = nil) -> String {
        var line = "\(startedBy(card, l10n: l10n, reader: reader)) · \(Words(l10n).notification)"
        if let ts, let relative = RelativeTime.format(ts, now: now).map(l10n.agoWords) { line += " · \(relative)" }
        return line
    }

    /// A waiting task, as the app's own `orbit-task:` door; nil for an id that names no task.
    public static func taskLink(_ task: ProjectStartedTask) -> URL? { link(task.id, scheme: "orbit-task") }

    /// The project, for the tasks the message did not list.
    public static func projectLink(_ card: ProjectStarted) -> URL? {
        link(card.projectId, scheme: "orbit-project")
    }

    private static func link(_ id: String, scheme: String) -> URL? {
        guard PublicID.toUUID(id) != nil else { return nil }
        return URL(string: "\(scheme):\(id)")
    }
}

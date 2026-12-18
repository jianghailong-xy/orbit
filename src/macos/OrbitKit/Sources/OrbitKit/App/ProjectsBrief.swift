import Foundation

// The Brief: the Projects page's default view (docs/project-integration-line-contract.md §13,
// design board docs/mocks/projects-brief/board.png, revision 3). Every owner-facing item of every
// OPEN project, as rows of equal weight in two groups, longest wait first, one row per project per
// group; then one line for the rest of the projects and one closing line.
//
// A port of `src/shared/src/projects-brief.ts`, word for word: `ProjectsBriefParityTests` reads the
// same `projects-brief.fixture.json` the web and Android tests read, so the clients cannot drift.
// Nothing here approves anything: each row names the existing review surface it opens
// (`BriefTarget`), and the Brief is project-scoped, never a global inbox.
//
// The All projects view keeps its own rules (`ProjectAttention`); nothing here changes them.

/// Every owner-facing kind a row can be: a USER-owned project blocker, each of the five owner items,
/// and the coordinator's requests to start the project and to record it done.
public enum BriefItemKind: String, Codable, Sendable, CaseIterable {
    case promotionApproval = "PROMOTION_APPROVAL"
    case coordinatorQuestion = "COORDINATOR_QUESTION"
    case escalated = "ESCALATED"
    case fusePaused = "FUSE_PAUSED"
    case landedWithoutConfirmation = "LANDED_WITHOUT_CONFIRMATION"
    case doneRequest = "DONE_REQUEST"
    case blocker = "BLOCKER"
    case startRequest = "START_REQUEST"

    /// The owner item this kind is, or nil for a blocker and the two requests.
    public init?(_ owner: OwnerItemKind) {
        switch owner {
        case .promotionApproval: self = .promotionApproval
        case .coordinatorQuestion: self = .coordinatorQuestion
        case .escalated: self = .escalated
        case .fusePaused: self = .fusePaused
        case .landedWithoutConfirmation: self = .landedWithoutConfirmation
        case .unknown: return nil
        }
    }
}

/// The Brief's two groups.
public enum BriefGroup: String, Codable, Sendable, CaseIterable {
    case underWay = "UNDER_WAY"
    case notStarted = "NOT_STARTED"
}

/// Where a row's press goes: a place on the project page, or the project's coordinator conversation.
public enum BriefTarget: Equatable, Sendable {
    case projectPage(projectId: String, anchor: String)
    case coordinator(projectId: String, intent: String?)
}

/// One owner-facing item, cut to the fields the row reads.
public struct BriefItem: Codable, Equatable, Sendable {
    public var kind: BriefItemKind
    /// The blocker's id for a blocker; the open item's `itemId` for every other kind.
    public var id: String
    /// Since when the owner has been asked: for a blocker `coalesce(escalatedAt, firstSeenAt)`, for
    /// an item its `waitingSince`.
    public var waitingSince: String
    /// The server's own words the question line quotes: a blocker's `requiredAction`, a question's
    /// text, an escalated item's title. Unused by the other kinds.
    public var text: String?
    /// Blockers only: `INFO`, `WARNING` or `CRITICAL`.
    public var severity: String?
    /// A start request: the tasks its plan files. A merge approval: the tasks the candidate includes.
    public var taskCount: Int?
    /// A done request: the gaps it declares.
    public var gapCount: Int?
    public var landingCandidateId: String?
    public var promotionId: String?

    public init(kind: BriefItemKind, id: String, waitingSince: String, text: String? = nil,
                severity: String? = nil, taskCount: Int? = nil, gapCount: Int? = nil,
                landingCandidateId: String? = nil, promotionId: String? = nil) {
        self.kind = kind
        self.id = id
        self.waitingSince = waitingSince
        self.text = text
        self.severity = severity
        self.taskCount = taskCount
        self.gapCount = gapCount
        self.landingCandidateId = landingCandidateId
        self.promotionId = promotionId
    }
}

/// One OPEN project, as the Brief reads it. Closed projects are not passed in.
public struct BriefProject: Codable, Equatable, Sendable {
    public var id: String
    public var title: String
    /// The project's main branch by name; nil reads as `main`.
    public var mainBranch: String?
    /// The later of its last task write and its coordinator's last turn; nil when neither exists.
    public var lastActivityAt: String?
    /// Whether a coordinator conversation is bound to the project.
    public var hasCoordinator: Bool
    public var items: [BriefItem]

    public init(id: String, title: String, mainBranch: String? = nil, lastActivityAt: String?,
                hasCoordinator: Bool, items: [BriefItem]) {
        self.id = id
        self.title = title
        self.mainBranch = mainBranch
        self.lastActivityAt = lastActivityAt
        self.hasCoordinator = hasCoordinator
        self.items = items
    }
}

public struct BriefInput: Codable, Equatable, Sendable {
    public var projects: [BriefProject]
    /// The instant ages are measured to.
    public var now: String
    /// When the projects were last read successfully.
    public var checkedAt: String
    /// Whether the latest refresh failed; the projects are then what the last success read.
    public var refreshFailed: Bool
    /// `checkedAt` as the client's short local clock ("18:10"), for the failed state's sentences.
    public var checkedClock: String

    public init(projects: [BriefProject], now: String, checkedAt: String, refreshFailed: Bool,
                checkedClock: String) {
        self.projects = projects
        self.now = now
        self.checkedAt = checkedAt
        self.refreshFailed = refreshFailed
        self.checkedClock = checkedClock
    }
}

public struct BriefRow: Equatable, Sendable, Identifiable {
    public let kind: BriefItemKind
    public let projectId: String
    public let itemId: String
    public let kindLabel: String
    public let question: String
    public let context: String
    /// "+N more <noun> on this project", or nil when the row is the project's only item here.
    public let more: String?
    public let moreCount: Int
    public let button: String
    public let buttonCompact: String
    public let target: BriefTarget
    /// "Reply to coordinator" / "Start a coordinator", or nil for kinds that do not offer it.
    public let secondary: String?
    public let secondaryTarget: BriefTarget?
    /// A blocker's severity, which a phone-width row draws beside its label.
    public let severity: String?

    public var id: String { "\(kind.rawValue):\(projectId):\(itemId)" }
}

public struct BriefGroupView: Equatable, Sendable, Identifiable {
    public let group: BriefGroup
    public let title: String
    /// The group's note, or "first 5 shown" when it is cut.
    public let note: String
    /// Items in the group, not rows.
    public let count: Int
    public let rows: [BriefRow]
    /// "Show all <count> ›" when the group is cut, else nil.
    public let showAll: String?

    public var id: BriefGroup { group }
}

public struct BriefChip: Equatable, Sendable, Identifiable {
    /// Nil is `All <n>`.
    public let kind: BriefItemKind?
    public let label: String

    public var id: String { kind?.rawValue ?? "ALL" }
}

public struct BriefView: Equatable, Sendable {
    public enum State: String, Sendable { case normal = "NORMAL", zero = "ZERO", many = "MANY" }
    public struct Banner: Equatable, Sendable {
        public let text: String
        public let action: String
    }
    public struct Rest: Equatable, Sendable {
        public let movedToday: String?
        public let quiet: String?
    }

    public let state: State
    /// The last refresh failed: the rows are what was true at `checkedClock`.
    public let stale: Bool
    public let banner: Banner?
    public let headline: String
    public let subline: String?
    public let chips: [BriefChip]?
    public let groups: [BriefGroupView]
    public let rest: Rest?
    public let closing: String
    public let checked: String
}

public enum ProjectsBrief {
    /// The kinds in the order a tie in waiting time is settled.
    public static let kindOrder: [BriefItemKind] = [
        .promotionApproval, .coordinatorQuestion, .escalated, .fusePaused, .landedWithoutConfirmation,
        .doneRequest, .blocker, .startRequest,
    ]

    /// Which group each kind is drawn in. Only a start request is about a project not started yet.
    public static func group(of kind: BriefItemKind) -> BriefGroup {
        kind == .startRequest ? .notStarted : .underWay
    }

    public static func groupTitle(_ group: BriefGroup) -> String {
        switch group {
        case .underWay: return "Work already under way"
        case .notStarted: return "Not started yet"
        }
    }

    public static func groupNote(_ group: BriefGroup) -> String {
        switch group {
        case .underWay: return "blockers, questions, merges and other items on running projects · longest wait first"
        case .notStarted: return "Start requests · longest wait first"
        }
    }

    /// Rows one project draws in one group: its oldest item; the rest are counted on that row.
    public static let perProjectRows = 1
    /// Rows a group draws before it says "first 5 shown" and offers Show all (the many state).
    public static let groupRowLimit = 5
    /// Without a write for this long a project is quiet; within it, it moved today.
    public static let quietMs: Int64 = 24 * 60 * 60 * 1000

    public static let tab = "Brief"
    public static let allProjectsTab = "All projects"
    public static let retry = "Retry"
    public static let replyToCoordinator = "Reply to coordinator"
    public static let startACoordinator = "Start a coordinator"
    public static let firstShown = "first \(groupRowLimit) shown"

    /// The kind label each row leads with, exactly as drawn.
    public static func kindLabel(_ kind: BriefItemKind) -> String {
        switch kind {
        case .blocker: return "BLOCKER"
        case .coordinatorQuestion: return "QUESTION"
        case .promotionApproval: return "MERGE"
        case .escalated: return "ESCALATED"
        case .fusePaused: return "SPEND FUSE"
        case .landedWithoutConfirmation: return "LANDED"
        case .doneRequest: return "DONE"
        case .startRequest: return "START"
        }
    }

    /// The row's button, and the shorter word a phone-width row draws in its place.
    public static func button(_ kind: BriefItemKind) -> (label: String, compact: String) {
        switch kind {
        case .blocker: return ("Open blocker ›", "Open ›")
        case .coordinatorQuestion: return ("Answer ›", "Answer ›")
        case .promotionApproval: return ("Review merge ›", "Review ›")
        case .escalated: return ("Open item ›", "Open ›")
        case .fusePaused: return ("Review spend ›", "Review ›")
        case .landedWithoutConfirmation: return ("Review landing ›", "Review ›")
        case .doneRequest: return ("Review done ›", "Review ›")
        case .startRequest: return ("Review start ›", "Review ›")
        }
    }

    /// The kinds whose row also offers the project's coordinator conversation, for "not yet, because…".
    public static let secondaryKinds: Set<BriefItemKind> = [.blocker, .escalated, .startRequest]

    /// What "+N more … on this project" calls N items of one kind: (one, many).
    public static func noun(_ kind: BriefItemKind) -> (one: String, many: String) {
        switch kind {
        case .blocker: return ("blocker", "blockers")
        case .coordinatorQuestion: return ("question", "questions")
        case .promotionApproval: return ("merge approval", "merge approvals")
        case .escalated: return ("escalated item", "escalated items")
        case .fusePaused: return ("spend-fuse pause", "spend-fuse pauses")
        case .landedWithoutConfirmation: return ("unconfirmed landing", "unconfirmed landings")
        case .doneRequest: return ("done request", "done requests")
        case .startRequest: return ("start request", "start requests")
        }
    }

    /// The many state's filter chips, in the order they are drawn after `All <n>`.
    public static let chipOrder: [BriefItemKind] = [
        .blocker, .coordinatorQuestion, .startRequest, .promotionApproval, .escalated, .fusePaused,
        .landedWithoutConfirmation, .doneRequest,
    ]

    public static func chipLabel(_ kind: BriefItemKind) -> String {
        switch kind {
        case .blocker: return "Blockers"
        case .coordinatorQuestion: return "Questions"
        case .startRequest: return "Start"
        case .promotionApproval: return "Merge"
        case .escalated: return "Escalated"
        case .fusePaused: return "Spend fuse"
        case .landedWithoutConfirmation: return "Landed"
        case .doneRequest: return "Done"
        }
    }

    private static func severityLabel(_ severity: String?) -> String? {
        switch severity {
        case "CRITICAL": return "Critical"
        case "WARNING": return "Warning"
        case "INFO": return "Info"
        default: return nil
        }
    }

    // MARK: time

    private static let minuteMs: Int64 = 60 * 1000
    private static let hourMs: Int64 = 60 * minuteMs
    private static let dayMs: Int64 = 24 * hourMs

    /// An ISO instant in whole milliseconds, as `Date.parse` reads it; nil when it cannot be read.
    static func instant(_ at: String?) -> Int64? {
        guard let at, !at.isEmpty, let date = RelativeTime.parse(at) else { return nil }
        return Int64((date.timeIntervalSince1970 * 1000).rounded())
    }

    /// How long something has waited: `<1m`, `20m`, `2h`, `3d`; nil for a missing or future instant.
    public static func age(_ at: String?, now: String) -> String? {
        guard let from = instant(at), let to = instant(now), from <= to else { return nil }
        let waited = to - from
        if waited < minuteMs { return "<1m" }
        if waited < hourMs { return "\(waited / minuteMs)m" }
        if waited < dayMs { return "\(waited / hourMs)h" }
        return "\(waited / dayMs)d"
    }

    private static func plural(_ n: Int, _ one: String, _ many: String) -> String {
        "\(n) \(n == 1 ? one : many)"
    }

    private static func join(_ parts: [String?]) -> String {
        parts.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private static func requested(_ at: String, now: String) -> String? {
        guard let age = age(at, now: now) else { return nil }
        return age == "<1m" ? "requested just now" : "requested \(age) ago"
    }

    private static func trimmed(_ text: String?) -> String? {
        let words = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return words.isEmpty ? nil : words
    }

    // MARK: row copy

    /// The row's question line.
    public static func question(_ item: BriefItem, title: String, mainBranch: String?) -> String {
        let main = (mainBranch?.isEmpty == false ? mainBranch : nil) ?? "main"
        switch item.kind {
        case .blocker:
            return trimmed(item.text) ?? "A blocker needs you"
        case .coordinatorQuestion:
            return trimmed(item.text) ?? "The coordinator has a question"
        case .escalated:
            return "Now yours: \(trimmed(item.text) ?? "an item the coordinator could not finish")"
        case .promotionApproval:
            return "Merge \"\(title)\" to \(main)?"
        case .fusePaused:
            return "The coordinator paused itself at its spend limit"
        case .landedWithoutConfirmation:
            return "Work landed on \(main) without your confirmation"
        case .doneRequest:
            let ask = "Record \"\(title)\" done?"
            guard let gaps = item.gapCount else { return ask }
            if gaps == 0 { return "\(ask) No gaps declared." }
            return "\(ask) \(plural(gaps, "gap", "gaps")) declared."
        case .startRequest:
            return "Start \"\(title)\"?"
        }
    }

    /// The row's context line, before "+N more …".
    public static func context(_ item: BriefItem, title: String, now: String) -> String {
        let age = age(item.waitingSince, now: now)
        switch item.kind {
        case .blocker:
            return join([title, severityLabel(item.severity), age])
        case .coordinatorQuestion:
            return join([title, "from the coordinator", age])
        case .promotionApproval:
            return join(["Landing policy Ask me",
                         item.taskCount.map { "candidate includes \(plural($0, "task", "tasks"))" }, age])
        case .escalated, .fusePaused, .landedWithoutConfirmation:
            return join([title, age])
        case .doneRequest:
            return join([requested(item.waitingSince, now: now)])
        case .startRequest:
            return join([item.taskCount.map { plural($0, "task", "tasks") }, requested(item.waitingSince, now: now)])
        }
    }

    /// A phone-width row's context: severity is drawn beside the kind label there, so it is dropped here.
    public static func compactContext(_ row: BriefRow) -> String {
        guard let severity = row.severity else { return row.context }
        return row.context.components(separatedBy: " · ").filter { $0 != severity }.joined(separator: " · ")
    }

    /// "+N more <noun> on this project", naming the kind when all N share one.
    public static func more(_ rest: [BriefItemKind]) -> String? {
        guard let first = rest.first else { return nil }
        let (one, many) = Set(rest).count == 1 ? noun(first) : ("item", "items")
        return "+\(rest.count) more \(rest.count == 1 ? one : many) on this project"
    }

    /// Where the row's button goes (contract §13.5).
    public static func target(_ item: BriefItem, projectId: String) -> BriefTarget {
        func page(_ anchor: String) -> BriefTarget { .projectPage(projectId: projectId, anchor: anchor) }
        switch item.kind {
        case .blocker: return page("blocker-\(item.id)")
        case .coordinatorQuestion: return page("question-\(item.id)")
        case .promotionApproval:
            if trimmed(item.landingCandidateId) != nil { return page("promotion") }
            if let promotion = trimmed(item.promotionId) { return page("promotion-\(promotion)") }
            return page("open-item-\(item.id)")
        case .escalated, .landedWithoutConfirmation: return page("open-item-\(item.id)")
        case .fusePaused: return page("fuse-\(item.id)")
        case .doneRequest: return page("done-request")
        case .startRequest: return .coordinator(projectId: projectId, intent: "start-project")
        }
    }

    // MARK: order

    struct Entry {
        let item: BriefItem
        let project: BriefProject
    }

    /// Code-unit order, as JavaScript's `<` compares strings — not Swift's, which compares by
    /// grapheme and would disagree with the other clients on some titles.
    private static func codeUnitOrder(_ a: String, _ b: String) -> Int {
        let x = Array(a.utf16), y = Array(b.utf16)
        for (p, q) in zip(x, y) where p != q { return p < q ? -1 : 1 }
        return x.count == y.count ? 0 : (x.count < y.count ? -1 : 1)
    }

    /// Longest wait first: the earlier `waitingSince` first (an unreadable one last), then the kind
    /// order, then project title, project id and item id by code unit.
    static func compare(_ a: Entry, _ b: Entry) -> Int {
        let at = instant(a.item.waitingSince), bt = instant(b.item.waitingSince)
        if at != bt {
            guard let at else { return 1 }
            guard let bt else { return -1 }
            return at < bt ? -1 : 1
        }
        let byKind = kindOrder.firstIndex(of: a.item.kind)! - kindOrder.firstIndex(of: b.item.kind)!
        if byKind != 0 { return byKind }
        let byTitle = codeUnitOrder(a.project.title, b.project.title)
        if byTitle != 0 { return byTitle }
        let byProject = codeUnitOrder(a.project.id, b.project.id)
        if byProject != 0 { return byProject }
        return codeUnitOrder(a.item.id, b.item.id)
    }

    static func entries(_ projects: [BriefProject], _ group: BriefGroup) -> [Entry] {
        projects
            .flatMap { project in project.items.map { Entry(item: $0, project: project) } }
            .filter { Self.group(of: $0.item.kind) == group }
            .sorted { compare($0, $1) < 0 }
    }

    private static func row(_ entry: Entry, rest: [BriefItemKind], now: String) -> BriefRow {
        let item = entry.item, project = entry.project
        let offers = secondaryKinds.contains(item.kind)
        let press = button(item.kind)
        return BriefRow(
            kind: item.kind, projectId: project.id, itemId: item.id, kindLabel: kindLabel(item.kind),
            question: question(item, title: project.title, mainBranch: project.mainBranch),
            context: context(item, title: project.title, now: now),
            more: more(rest), moreCount: rest.count, button: press.label, buttonCompact: press.compact,
            target: target(item, projectId: project.id),
            secondary: offers ? (project.hasCoordinator ? replyToCoordinator : startACoordinator) : nil,
            secondaryTarget: offers ? .coordinator(projectId: project.id, intent: nil) : nil,
            severity: item.kind == .blocker ? severityLabel(item.severity) : nil)
    }

    /// A group's rows with the per-project cap: each project's oldest item, the rest counted on it.
    public static func rows(_ projects: [BriefProject], group: BriefGroup, now: String) -> [BriefRow] {
        var leads: [Entry] = []
        var rest: [String: [BriefItemKind]] = [:]
        for entry in entries(projects, group) {
            if rest[entry.project.id] == nil {
                leads.append(entry)
                rest[entry.project.id] = []
            } else {
                rest[entry.project.id]!.append(entry.item.kind)
            }
        }
        return leads.map { row($0, rest: rest[$0.project.id] ?? [], now: now) }
    }

    /// Every item of a group as its own row, oldest first: what Show all and "+N more" expand to.
    public static func rowsUncapped(_ projects: [BriefProject], group: BriefGroup, now: String) -> [BriefRow] {
        entries(projects, group).map { row($0, rest: [], now: now) }
    }

    // MARK: page copy

    /// The headline. Past tense once a refresh failed: it is what was true then.
    public static func headline(items: Int, projects: Int, stale: Bool) -> String {
        if items == 0 { return stale ? "Nothing needed you." : "Nothing needs you." }
        let things = items == 1
            ? (stale ? "1 thing needed" : "1 thing needs")
            : (stale ? "\(items) things needed" : "\(items) things need")
        return "\(things) you, across \(plural(projects, "project", "projects"))."
    }

    /// The line under the headline: the other projects that moved today, or nil when none did.
    public static func subline(movedToday: Int, anyItems: Bool) -> String? {
        if movedToday == 0 { return nil }
        return anyItems
            ? "\(plural(movedToday, "other project", "other projects")) moved today."
            : "\(plural(movedToday, "project", "projects")) moved today."
    }

    /// "Checked <age> ago", to the second while it is under a minute.
    public static func checked(_ checkedAt: String, now: String) -> String {
        guard let from = instant(checkedAt), let to = instant(now) else { return "Checked" }
        let ago = max(0, to - from)
        if ago < 5000 { return "Checked just now" }
        if ago < minuteMs { return "Checked \(ago / 1000)s ago" }
        return "Checked \(age(checkedAt, now: now) ?? "") ago"
    }

    public static func closing(anyItems: Bool, stale: Bool) -> String {
        if stale { return "Can't say whether anything else is asking for you." }
        return anyItems ? "No other project is asking for you." : "No project is asking for you."
    }

    public static func banner(_ checkedClock: String) -> String {
        "Couldn't refresh. Showing what was true at \(checkedClock)."
    }

    /// Whether a project moved within the last day: what splits the rest line's two counts, and what
    /// All projects filters by when one of them is pressed.
    public static func movedToday(_ project: BriefProject, now: String) -> Bool {
        movedToday(project, nowMs: instant(now))
    }

    private static func movedToday(_ project: BriefProject, nowMs: Int64?) -> Bool {
        guard let at = instant(project.lastActivityAt), let nowMs else { return false }
        return nowMs - at < quietMs
    }

    /// The whole Brief, from the OPEN projects and when they were read.
    public static func view(_ input: BriefInput) -> BriefView {
        let projects = input.projects, now = input.now, stale = input.refreshFailed
        let items = projects.reduce(0) { $0 + $1.items.count }
        let asking = projects.filter { !$0.items.isEmpty }.count
        let nowMs = instant(now)
        var moved = 0, quiet = 0
        for project in projects where project.items.isEmpty {
            if movedToday(project, nowMs: nowMs) { moved += 1 } else { quiet += 1 }
        }

        let grouped = BriefGroup.allCases
            .map { (group: $0, rows: rows(projects, group: $0, now: now), count: entries(projects, $0).count) }
            .filter { $0.count > 0 }
        let many = grouped.contains { $0.rows.count > groupRowLimit }

        let groups = grouped.map { g -> BriefGroupView in
            let cut = g.rows.count > groupRowLimit
            return BriefGroupView(group: g.group, title: groupTitle(g.group),
                                  note: cut ? firstShown : groupNote(g.group), count: g.count,
                                  rows: cut ? Array(g.rows.prefix(groupRowLimit)) : g.rows,
                                  showAll: cut ? "Show all \(g.count) ›" : nil)
        }

        var chips: [BriefChip]?
        if many {
            var byKind: [BriefItemKind: Int] = [:]
            for project in projects { for item in project.items { byKind[item.kind, default: 0] += 1 } }
            chips = [BriefChip(kind: nil, label: "All \(items)")]
                + chipOrder.compactMap { kind in
                    guard let n = byKind[kind], n > 0 else { return nil }
                    return BriefChip(kind: kind, label: "\(chipLabel(kind)) \(n)")
                }
        }

        let rest: BriefView.Rest? = stale || (moved == 0 && quiet == 0)
            ? nil
            : BriefView.Rest(movedToday: moved > 0 ? "\(moved) moved today ›" : nil,
                             quiet: quiet > 0 ? "\(quiet) quiet for a day or more ›" : nil)

        return BriefView(
            state: items == 0 ? .zero : many ? .many : .normal,
            stale: stale,
            banner: stale ? BriefView.Banner(text: banner(input.checkedClock), action: retry) : nil,
            headline: headline(items: items, projects: asking, stale: stale),
            subline: stale ? nil : subline(movedToday: moved, anyItems: items > 0),
            chips: chips,
            groups: groups,
            rest: rest,
            closing: closing(anyItems: items > 0, stale: stale),
            checked: stale ? "Last checked \(input.checkedClock)" : checked(input.checkedAt, now: now))
    }
}

// MARK: - From the reads (contract §13.8)

extension ProjectsBrief {
    /// Whether a project's rows need its open items (`GET /projects/:id/open-items`): it has an owner
    /// item, a start request or a done request.
    public static func needsOpenItems(_ project: ProjectSummary) -> Bool {
        guard let a = project.attention else { return false }
        return !a.ownerItems.isEmpty || a.startRequest != nil || a.doneRequest != nil
    }

    /// Whether a project's rows need its blockers (`GET /projects/:id`): it has a USER-owned one open.
    public static func needsBlockers(_ project: ProjectSummary) -> Bool {
        (project.attention?.userBlockers ?? 0) > 0
    }

    /// One OPEN project as the Brief reads it: the list row, with its open items and its open blockers
    /// when they were read. A read that has not come back yet, or failed, leaves the list row's own
    /// facts — each kind's count and oldest wait — so the headline and the groups still count right;
    /// those rows say the kind's fallback words until the read lands.
    public static func project(_ summary: ProjectSummary, openItems: ProjectOpenItemsView?,
                               blockers: [ProjectBlocker]?, language: TranslationLanguage? = nil) -> BriefProject {
        let attention = summary.attention
        var items: [BriefItem] = []

        if let blockers {
            for blocker in blockers where blocker.owner == "USER" && blocker.resolvedAt == nil {
                items.append(BriefItem(kind: .blocker, id: blocker.id,
                                       waitingSince: blocker.escalatedAt ?? blocker.firstSeenAt ?? "",
                                       text: blocker.requiredAction, severity: blocker.severity))
            }
        } else if let attention, attention.userBlockers > 0 {
            for n in 0..<attention.userBlockers {
                items.append(BriefItem(kind: .blocker, id: "\(summary.id)-blocker-\(n)",
                                       waitingSince: attention.attentionSinceAt ?? "",
                                       severity: attention.maxSeverity?.rawValue))
            }
        }

        if let openItems {
            for row in openItems.needsYou {
                guard row.assignee != .coordinator,
                      let kind = BriefItemKind(ProjectPage.ownerItemKind(row)) else { continue }
                var item = BriefItem(kind: kind, id: row.itemId, waitingSince: row.waitingSince)
                switch kind {
                case .coordinatorQuestion:
                    item.text = row.shownQuestion(owner: language, showOriginal: false)?.question
                case .escalated:
                    item.text = row.listTitle(owner: language)
                case .promotionApproval:
                    item.landingCandidateId = row.landingCandidateId
                    item.promotionId = row.promotionId
                    // The tasks the candidate includes, known only when the served candidate is this one.
                    if let id = row.landingCandidateId, let candidate = openItems.awaitingLandingCandidate,
                       candidate.id == id {
                        item.taskCount = candidate.sourceTaskIds.count
                    }
                default:
                    break
                }
                items.append(item)
            }
            if let row = openItems.doneRequest {
                items.append(BriefItem(kind: .doneRequest, id: row.itemId, waitingSince: row.waitingSince,
                                       gapCount: row.doneRequest?.gaps.count))
            }
            if let row = openItems.startRequest {
                items.append(BriefItem(kind: .startRequest, id: row.itemId, waitingSince: row.waitingSince,
                                       taskCount: summary.taskCount))
            }
        } else if let attention {
            for owner in attention.ownerItems {
                guard let kind = BriefItemKind(owner.kind) else { continue }
                for n in 0..<max(owner.count, 0) {
                    items.append(BriefItem(kind: kind, id: "\(summary.id)-\(kind.rawValue)-\(n)",
                                           waitingSince: owner.oldestWaitingSince))
                }
            }
            if let done = attention.doneRequest {
                items.append(BriefItem(kind: .doneRequest, id: "\(summary.id)-done", waitingSince: done.waitingSince))
            }
            if let start = attention.startRequest {
                items.append(BriefItem(kind: .startRequest, id: "\(summary.id)-start",
                                       waitingSince: start.waitingSince, taskCount: summary.taskCount))
            }
        }

        let turn = summary.coordinatorActivity?.lastTurnAt
        let activity = (instant(turn) ?? .min) > (instant(summary.lastActivityAt) ?? .min) ? turn : summary.lastActivityAt
        return BriefProject(id: summary.id, title: summary.title, mainBranch: summary.mainBranch,
                            lastActivityAt: activity, hasCoordinator: summary.coordinatorActivity != nil,
                            items: items)
    }

    /// The anchor a project page gives an open item's row, so a Brief row's press lands on it: the
    /// same anchor `target` names for that item.
    public static func anchor(of row: ProjectOpenItemRow) -> String? {
        guard let kind = BriefItemKind(ProjectPage.ownerItemKind(row)) else { return nil }
        let item = BriefItem(kind: kind, id: row.itemId, waitingSince: row.waitingSince,
                             landingCandidateId: row.landingCandidateId, promotionId: row.promotionId)
        guard case .projectPage(_, let anchor) = target(item, projectId: "") else { return nil }
        return anchor
    }

    /// The anchor a project page gives a blocker's row.
    public static func anchor(of blocker: ProjectBlocker) -> String { "blocker-\(blocker.id)" }

    /// The done request's anchor: a press on it opens "Is this project done?" over the page.
    public static let doneRequestAnchor = "done-request"
}

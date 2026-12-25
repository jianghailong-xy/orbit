import Foundation

/// The projects index as an execution-and-attention router — a port of the web's
/// `src/web/src/lib/projectAttention.ts`, so both clients put the same project in the same lane,
/// in the same order, under the same words.
///
/// A row first answers whether something requires a person, then whether work is actively running;
/// when neither applies it answers who must act next, and time orders the rows that need the same
/// kind of action. Raw `ready` counts never rank projects: splitting one unit of work into ten
/// thousand shards must not make a project ten thousand times more important.
///
/// Pure (the clock is a parameter) and view-free, so it is tested on Linux; the copy is held to
/// the web source by `ProjectAttentionCopyParityTests`.

/// The six lanes, in next-actor order.
public enum ProjectAttentionSection: String, CaseIterable, Sendable, Identifiable {
    case attention, running, ready, waiting, definition, completed

    public var id: String { rawValue }

    /// The lane's title, in English (`title(_:)` draws it in one UI language).
    public var title: String { title(OrbitL10n(.en)) }

    public func title(_ l10n: OrbitL10n) -> String {
        switch self {
        case .attention: return l10n.t(OrbitL10n.Projects.projectAttentionNeeds)
        case .running: return l10n.t(OrbitL10n.Projects.projectAttentionRunning)
        case .ready: return l10n.t(OrbitL10n.Projects.projectAttentionReady)
        case .waiting: return l10n.t(OrbitL10n.Projects.projectAttentionWaiting)
        case .definition: return l10n.t(OrbitL10n.Projects.projectAttentionDefinition)
        case .completed: return l10n.t(OrbitL10n.Projects.projectAttentionCompleted)
        }
    }

    /// Why a row is in this lane and how the lane is ordered, as the web's section header says it.
    public var note: String { note(OrbitL10n(.en)) }

    public func note(_ l10n: OrbitL10n) -> String {
        switch self {
        case .attention: return l10n.t(OrbitL10n.Projects.projectAttentionNeedsNote)
        case .running: return l10n.t(OrbitL10n.Projects.projectAttentionRunningNote)
        case .ready: return l10n.t(OrbitL10n.Projects.projectAttentionReadyNote)
        case .waiting: return l10n.t(OrbitL10n.Projects.projectAttentionWaitingNote)
        case .definition: return l10n.t(OrbitL10n.Projects.projectAttentionDefinitionNote)
        case .completed: return l10n.t(OrbitL10n.Projects.projectAttentionCompletedNote)
        }
    }

    public var defaultCollapsed: Bool { self == .completed }
}

/// Why an OPEN project carries a signal. The first five are the items a project waits on its
/// OWNER for, named after the item's own kind in the words the needs-you banner and push use.
public enum ProjectAttentionReason: String, Sendable {
    case approveMergeToMain = "approve-merge-to-main"
    case coordinatorQuestion = "coordinator-question"
    case escalatedToYou = "escalated-to-you"
    case fusePaused = "fuse-paused"
    /// Work that reached main without the owner's confirmation (§10.7, owner 2026-10-28).
    case landedWithoutConfirmation = "landed-without-confirmation"
    /// The fifth: its coordinator has asked the owner to start it (`project_request_start`), and
    /// nobody has. A project whose coordinator has not asked is waiting on nobody, and has no reason.
    case readyToStart = "ready-to-start"
    /// The sixth: its coordinator has asked the owner to record the OPEN project done
    /// (`project_request_done`), and nobody has answered — "Needs you · Ready to close". Not
    /// `readyToClose` below, which is a project whose tasks all settled and that nobody asked about.
    case doneRequest = "done-request"
    /// The coordinator is working an exception: the project is moving, so it explains a chip and
    /// never moves a row.
    case coordinatorHandling = "coordinator-handling"
    case needsUser = "needs-user"
    case autoRemediation = "auto-remediation"
    case noActivityRunning = "no-activity-running"
    case noActivityReady = "no-activity-ready"
    case readyToClose = "ready-to-close"

    public var isOwnerItem: Bool {
        switch self {
        case .approveMergeToMain, .coordinatorQuestion, .escalatedToYou, .fusePaused,
             .landedWithoutConfirmation: return true
        default: return false
        }
    }

    /// Whether the owner is being asked for something in person: one of the five items, or a
    /// coordinator's request to start the project or to record it done. One tier, and one lane —
    /// Needs attention.
    public var isNeedsYou: Bool {
        self == .readyToStart || self == .doneRequest || isOwnerItem
    }

    /// One tier, not seven: which of the five items — or a request to start, or to close — an owner
    /// is asked about is a fact about the project, the reader's queue is that they are asked at all.
    fileprivate var rank: Int {
        switch self {
        case .approveMergeToMain, .coordinatorQuestion, .escalatedToYou, .fusePaused,
             .landedWithoutConfirmation, .readyToStart, .doneRequest:
            return 1
        case .needsUser: return 2
        case .autoRemediation: return 3
        case .noActivityRunning: return 4
        case .noActivityReady: return 5
        case .readyToClose: return 6
        case .coordinatorHandling: return 7
        }
    }
}

/// The row-level explanation for why a project leads the page.
public struct ProjectAttentionChip: Equatable, Sendable {
    public enum Tone: Sendable {
        /// Something a person should look at.
        case warning
        /// Informational: the coordinator is on it, or the work is all settled.
        case brand
    }

    public let tone: Tone
    public let text: String

    public init(tone: Tone, text: String) {
        self.tone = tone
        self.text = text
    }
}

/// Where a project's finished work lands, as a row states it beside the title.
public struct ProjectIntegrationChip: Equatable, Sendable {
    /// The branch's own name — on a `MAIN` line, the upstream the project merges into.
    public let text: String
    /// Whether to draw the branch mark: a project branch is a branch, the upstream is where
    /// everything ends up.
    public let isBranch: Bool

    public init(text: String, isBranch: Bool) {
        self.text = text
        self.isBranch = isBranch
    }
}

/// One lane of the index with its rows in display order.
public struct ProjectAttentionGroup: Equatable, Sendable, Identifiable {
    public let section: ProjectAttentionSection
    public let projects: [ProjectSummary]
    public var id: ProjectAttentionSection { section }

    public init(section: ProjectAttentionSection, projects: [ProjectSummary]) {
        self.section = section
        self.projects = projects
    }
}

/// How a project reads as one line of the navigation drawer.
public enum ProjectDrawerMark: Equatable, Sendable {
    /// Something is waiting on the reader, with how many things wait — the five owner items and a
    /// coordinator asking to start the project, together. The row's amber count, as a Workspace row
    /// counts its sessions waiting on you.
    case needsYou(Int)
    /// Tasks are running, or its coordinator is working.
    case running
    case idle
}

/// What the live session list says about a project's coordinator conversation.
///
/// The drawer's project rows are fetched — on mount, and again after a task or approval event — but
/// a coordinator's turns arrive on the session stream, which names no project. Read beside the row,
/// they are what makes a project whose coordinator is working read as running, and sort where the
/// work is, the moment the session list shows it rather than at the next fetch.
public struct ProjectCoordinatorPulse: Codable, Equatable, Sendable {
    /// The conversation draws the session list's running spinner.
    public let working: Bool
    /// Its newest turn: activity the project's own task stamps do not record.
    public let lastTurnAt: String?

    public init(working: Bool, lastTurnAt: String?) {
        self.working = working
        self.lastTurnAt = lastTurnAt
    }
}

public enum ProjectAttention {
    private static let minute: TimeInterval = 60
    private static let hour: TimeInterval = 3_600
    private static let day: TimeInterval = 86_400

    /// One full day without a task write is an operational exception, not ordinary turn latency.
    public static let quietInterval: TimeInterval = day

    /// Every owner item kind in the order a tie between them is settled — the contract's own order.
    private static let ownerItemOrder: [OwnerItemKind] = [
        .promotionApproval, .coordinatorQuestion, .escalated, .fusePaused, .landedWithoutConfirmation,
    ]

    // MARK: instants

    /// A readable instant as seconds since 1970; missing or unreadable is unknown and sorts last.
    private static func rank(_ iso: String?) -> Double {
        guard let iso, let date = RelativeTime.parse(iso) else { return -.infinity }
        return date.timeIntervalSince1970
    }

    private static func byInstantDesc(_ left: String?, _ right: String?) -> Int {
        let l = rank(left), r = rank(right)
        if l == r { return 0 }
        return r > l ? 1 : -1
    }

    /// Oldest real instant first; missing or invalid instants are unknown and therefore sort last.
    private static func byInstantAsc(_ left: String?, _ right: String?) -> Int {
        let l = rank(left), r = rank(right)
        if l == r { return 0 }
        if l == -.infinity { return 1 }
        if r == -.infinity { return -1 }
        return l < r ? -1 : 1
    }

    private static func byID(_ a: ProjectSummary, _ b: ProjectSummary) -> Int {
        a.id == b.id ? 0 : (a.id < b.id ? -1 : 1)
    }

    /// Whole quiet days, or nil when the timestamp is missing, invalid, future, or still fresh.
    private static func quietDays(_ lastActivityAt: String?, now: Date) -> Int? {
        let at = rank(lastActivityAt)
        if at == -.infinity { return nil }
        let quiet = now.timeIntervalSince1970 - at
        return quiet < quietInterval ? nil : Int((quiet / day).rounded(.down))
    }

    /// Compact age for a blocker chip. Future or unreadable instants make no age claim.
    private static func elapsedDayLabel(_ iso: String?, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let at = rank(iso)
        let nowSeconds = now.timeIntervalSince1970
        if at == -.infinity || at > nowSeconds { return nil }
        let days = Int(((nowSeconds - at) / day).rounded(.down))
        return days == 0 ? "<" + l10n.t(OrbitL10n.Sessions.ownerRequestSpanDays, ["count": .number(1)])
            : l10n.t(OrbitL10n.Sessions.ownerRequestSpanDays, ["count": .number(days)])
    }

    /// How long an item has been waiting, for the chips that name one: `20m`, `2h`, `3d`.
    static func elapsedLabel(_ iso: String?, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let at = rank(iso)
        let nowSeconds = now.timeIntervalSince1970
        if at == -.infinity || at > nowSeconds { return nil }
        let waited = nowSeconds - at
        if waited < minute { return "<" + l10n.t(OrbitL10n.Sessions.ownerRequestSpanMinutes, ["count": .number(1)]) }
        if waited < hour {
            return l10n.t(OrbitL10n.Sessions.ownerRequestSpanMinutes, ["count": .number(Int((waited / minute).rounded(.down)))])
        }
        if waited < day {
            return l10n.t(OrbitL10n.Sessions.ownerRequestSpanHours, ["count": .number(Int((waited / hour).rounded(.down)))])
        }
        return l10n.t(OrbitL10n.Sessions.ownerRequestSpanDays, ["count": .number(Int((waited / day).rounded(.down)))])
    }

    // MARK: facts about one row

    /// Current servers report FAILED explicitly; the remainder is derived only for an older server.
    public static func failedTaskCount(_ project: ProjectSummary) -> Int {
        if let failed = project.buckets.failed { return failed }
        let b = project.buckets
        return max(0, project.taskCount - b.running - b.ready - b.blocked
            - b.awaitingVerification - b.done - b.cancelled)
    }

    private static func autoRemediationBlockerCount(_ project: ProjectSummary) -> Int {
        (project.attention?.coordinatorBlockers ?? 0) + (project.attention?.systemBlockers ?? 0)
    }

    /// The owner item the row leads with: the one that has waited longest, with a fixed kind order
    /// settling a tie so two equally old items produce the same chip on every read.
    public static func leadOwnerItem(_ project: ProjectSummary) -> ProjectListOwnerItem? {
        let items = project.attention?.ownerItems ?? []
        var lead: ProjectListOwnerItem?
        for kind in ownerItemOrder {
            guard let item = items.first(where: { $0.kind == kind }) else { continue }
            if let current = lead {
                if byInstantAsc(item.oldestWaitingSince, current.oldestWaitingSince) < 0 { lead = item }
            } else {
                lead = item
            }
        }
        return lead
    }

    /// The coordinator's open request to start this project, when the read carries one. The server
    /// sends it only for a project nobody has started, so its presence is the whole answer.
    private static func startRequest(_ project: ProjectSummary) -> ProjectListStartRequest? {
        project.attention?.startRequest
    }

    /// The coordinator's open request to record this project done, when the read carries one. The
    /// server sends it only while the project is OPEN, so its presence is the whole answer.
    private static func doneRequest(_ project: ProjectSummary) -> ProjectListDoneRequest? {
        project.attention?.doneRequest
    }

    /// Whether the row leads with the start request rather than with one of the five: the one that
    /// has waited longest, as between the five — and on a tie the five, which come first in the
    /// fixed order for the reason `leadOwnerItem` gives. A request to close that has waited longer
    /// still is named instead.
    private static func startRequestLeads(_ project: ProjectSummary) -> Bool {
        guard let start = startRequest(project) else { return false }
        if let done = doneRequest(project), byInstantAsc(done.waitingSince, start.waitingSince) < 0 {
            return false
        }
        guard let lead = leadOwnerItem(project) else { return true }
        return byInstantAsc(start.waitingSince, lead.oldestWaitingSince) < 0
    }

    /// Whether the row leads with the request to record the project done: the one that has waited
    /// longest, as the start request is — after the five and after a start request on a tie.
    private static func doneRequestLeads(_ project: ProjectSummary) -> Bool {
        guard let done = doneRequest(project) else { return false }
        if let start = startRequest(project), byInstantAsc(start.waitingSince, done.waitingSince) <= 0 {
            return false
        }
        guard let lead = leadOwnerItem(project) else { return true }
        return byInstantAsc(done.waitingSince, lead.oldestWaitingSince) < 0
    }

    /// Since when the owner has been asked for what the row names: the lead's own instant.
    private static func needsYouSince(_ project: ProjectSummary) -> String? {
        if startRequestLeads(project) { return startRequest(project)?.waitingSince }
        if doneRequestLeads(project) { return doneRequest(project)?.waitingSince }
        return leadOwnerItem(project)?.oldestWaitingSince
    }

    private static func reason(for kind: OwnerItemKind) -> ProjectAttentionReason? {
        switch kind {
        case .promotionApproval: return .approveMergeToMain
        case .coordinatorQuestion: return .coordinatorQuestion
        case .escalated: return .escalatedToYou
        case .fusePaused: return .fusePaused
        case .landedWithoutConfirmation: return .landedWithoutConfirmation
        case .unknown: return nil
        }
    }

    /// Why an OPEN project needs a visible signal, or nil when it does not.
    public static func reason(of project: ProjectSummary, now: Date) -> ProjectAttentionReason? {
        guard project.status == .open else { return nil }

        // An item sitting on the OWNER outranks everything else the row could say. A coordinator
        // asking to start the project is the fifth, and one asking to record it done the sixth, in
        // the same tier: whichever has waited longest is the one named.
        if startRequestLeads(project) { return .readyToStart }
        if doneRequestLeads(project) { return .doneRequest }
        if let lead = leadOwnerItem(project), let reason = reason(for: lead.kind) { return reason }

        if autoRemediationBlockerCount(project) > 0 { return .autoRemediation }
        if (project.attention?.userBlockers ?? 0) > 0 { return .needsUser }

        let b = project.buckets
        let platformWorking = (project.integration?.activeJobCount ?? 0) > 0
            || project.coordinatorActivity?.working == true
        let quiet = platformWorking ? nil : quietDays(project.lastActivityAt, now: now)
        if b.running > 0, quiet != nil { return .noActivityRunning }
        if b.running == 0, b.ready > 0, quiet != nil { return .noActivityReady }

        // Finished task work does not settle a landing exception. Keep its reason visible.
        if project.attention?.coordinatorItems != nil { return .coordinatorHandling }

        if !platformWorking,
           b.running + b.ready + b.blocked + b.awaitingVerification + failedTaskCount(project) == 0,
           b.done + b.cancelled > 0 {
            return .readyToClose
        }

        return nil
    }

    /// Every project lands in exactly one lane.
    public static func section(of project: ProjectSummary, now: Date) -> ProjectAttentionSection {
        guard project.status == .open else { return .completed }
        let reason = reason(of: project, now: now)
        let b = project.buckets

        // Work Orbit already routed to its coordinator/system, or an item waiting on a person, is
        // stronger than fresh activity in the same project.
        if reason == .autoRemediation { return .attention }
        if let reason, reason.isNeedsYou { return .attention }

        if (project.integration?.activeJobCount ?? 0) > 0
            || project.coordinatorActivity?.working == true { return .running }

        let quietRunning = b.running > 0 && quietDays(project.lastActivityAt, now: now) != nil
        if b.running > 0, !quietRunning { return .running }

        // A coordinator working an exception earns the lane its activity earns.
        if let reason, reason != .coordinatorHandling { return .attention }
        if reason == .coordinatorHandling && b.ready == 0 { return .waiting }
        if project.taskCount == 0 { return .definition }
        if b.ready > 0 { return .ready }
        if b.blocked > 0 || b.awaitingVerification > 0 { return .waiting }
        // A normal failure is waiting on its automatic continuation, not on the owner.
        if failedTaskCount(project) > 0 { return .waiting }
        // Only an inconsistent or mixed-version payload reaches here.
        return .definition
    }

    private static func severityRank(_ severity: ProjectAttentionSeverity?) -> Int {
        switch severity {
        case .critical?: return 0
        case .warning?: return 1
        case .info?: return 2
        case .unknown?, nil: return Int.max
        }
    }

    private static func severityLabel(_ severity: ProjectAttentionSeverity?, l10n: OrbitL10n) -> String? {
        switch severity {
        case .critical?: return l10n.t(OrbitL10n.Projects.projectSeverityCritical)
        case .warning?: return l10n.t(OrbitL10n.Projects.projectSeverityWarning)
        case .info?: return l10n.t(OrbitL10n.Projects.projectSeverityInfo)
        case .unknown?, nil: return nil
        }
    }

    /// The visible order inside one lane. Returns a new array.
    public static func ordered(_ projects: [ProjectSummary], in section: ProjectAttentionSection,
                               now: Date) -> [ProjectSummary] {
        projects.sorted { compare($0, $1, in: section, now: now) < 0 }
    }

    private static func compare(_ a: ProjectSummary, _ b: ProjectSummary,
                                in section: ProjectAttentionSection, now: Date) -> Int {
        switch section {
        case .attention:
            let left = reason(of: a, now: now)
            let right = reason(of: b, now: now)
            let byReason = (left?.rank ?? Int.max) - (right?.rank ?? Int.max)
            if byReason != 0 { return byReason < 0 ? -1 : 1 }
            if let left, let right, left.isNeedsYou, right.isNeedsYou {
                let byWait = byInstantAsc(needsYouSince(a), needsYouSince(b))
                if byWait != 0 { return byWait }
            }
            if (left == .needsUser && right == .needsUser)
                || (left == .autoRemediation && right == .autoRemediation) {
                let l = severityRank(a.attention?.maxSeverity)
                let r = severityRank(b.attention?.maxSeverity)
                if l != r { return l < r ? -1 : 1 }
                let byAge = byInstantAsc(a.attention?.attentionSinceAt, b.attention?.attentionSinceAt)
                if byAge != 0 { return byAge }
            }
            let byActivity = byInstantAsc(a.lastActivityAt, b.lastActivityAt)
            return byActivity != 0 ? byActivity : byID(a, b)
        case .running, .completed:
            let byActivity = byInstantDesc(a.lastActivityAt, b.lastActivityAt)
            return byActivity != 0 ? byActivity : byID(a, b)
        case .definition:
            let byTitle = a.title.compare(b.title, options: [.caseInsensitive])
            if byTitle != .orderedSame { return byTitle == .orderedAscending ? -1 : 1 }
            return byID(a, b)
        case .ready, .waiting:
            let byActivity = byInstantAsc(a.lastActivityAt, b.lastActivityAt)
            return byActivity != 0 ? byActivity : byID(a, b)
        }
    }

    /// The complete index: all six lanes in order (empty ones included — the view drops them),
    /// each ordered for display.
    public static func sections(_ all: [ProjectSummary], now: Date) -> [ProjectAttentionGroup] {
        var grouped: [ProjectAttentionSection: [ProjectSummary]] = [:]
        for project in all { grouped[section(of: project, now: now), default: []].append(project) }
        return ProjectAttentionSection.allCases.map { section in
            ProjectAttentionGroup(section: section,
                                  projects: ordered(grouped[section] ?? [], in: section, now: now))
        }
    }

    // MARK: words

    private static func coordinatorLeadCopy(_ kind: CoordinatorLeadKind, l10n: OrbitL10n) -> String? {
        switch kind {
        case .integrationConflict: return l10n.t(OrbitL10n.Projects.projectLeadConflict)
        case .integrationCheckFailed: return l10n.t(OrbitL10n.Projects.projectLeadCheckFailed)
        case .integrationError: return l10n.t(OrbitL10n.Projects.projectLeadIntegrationError)
        case .taskFailed: return l10n.t(OrbitL10n.Projects.projectLeadTaskFailed)
        case .deliveryReview: return l10n.t(OrbitL10n.Projects.projectLeadDeliveryReview)
        case .landingUnobserved: return l10n.t(OrbitL10n.Projects.projectLeadUnobserved)
        case .unknown: return nil
        }
    }

    /// What the row says the owner must do, by the item's kind — a merge approval naming the
    /// project's main branch, `main`, which the row carries (`ProjectSummary.mainBranch`).
    public static func ownerItemSays(_ item: ProjectListOwnerItem,
                                     main: String = RunSettings.defaultMainBranch,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        switch item.kind {
        case .promotionApproval: return l10n.t(OrbitL10n.Projects.projectNeedsMergeApproval, ["main": .text(main)])
        case .coordinatorQuestion:
            return l10n.t(OrbitL10n.Projects.projectNeedsAnswer, ["count": .number(item.count)])
        case .escalated: return l10n.t(OrbitL10n.Projects.projectNeedsEscalated, ["count": .number(item.count)])
        case .fusePaused: return l10n.t(OrbitL10n.Projects.projectFusePaused)
        case .landedWithoutConfirmation: return l10n.t(OrbitL10n.Projects.projectNeedsLandedUnconfirmed)
        case .unknown: return nil
        }
    }

    /// The fifth, in the words the coordinator's session row and its pinned strip say it
    /// (`StartProject.readyToStart`): its coordinator has asked to start the project.
    public static var readyToStartSays: String { readyToStartSays(OrbitL10n(.en)) }
    public static func readyToStartSays(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.projectNeedsStart) }

    /// The sixth, in the words the coordinator's session row and the project page say it
    /// (`ProjectDone.readyToClose`): its coordinator has asked to record the project done.
    public static var readyToCloseSays: String { readyToCloseSays(OrbitL10n(.en)) }
    public static func readyToCloseSays(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Projects.projectNeedsClose) }

    private static func joined(_ parts: [String?]) -> String {
        parts.compactMap { $0 }.joined(separator: " · ")
    }

    /// The chip beside the title, or nil for a row that needs none.
    public static func chip(of project: ProjectSummary, now: Date,
                            l10n: OrbitL10n = OrbitL10n(.en)) -> ProjectAttentionChip? {
        guard let reason = reason(of: project, now: now) else { return nil }
        let b = project.buckets

        switch reason {
        // The coordinator asked to start the project, and has been waiting this long for the owner.
        case .readyToStart:
            return ProjectAttentionChip(
                tone: .warning,
                text: joined([readyToStartSays(l10n), elapsedLabel(startRequest(project)?.waitingSince, now: now, l10n: l10n)]))

        // The coordinator asked to record the project done, and has been waiting this long.
        case .doneRequest:
            return ProjectAttentionChip(
                tone: .warning,
                text: joined([readyToCloseSays(l10n), elapsedLabel(doneRequest(project)?.waitingSince, now: now, l10n: l10n)]))

        case .approveMergeToMain, .coordinatorQuestion, .escalatedToYou, .fusePaused,
             .landedWithoutConfirmation:
            guard let item = leadOwnerItem(project),
                  let says = ownerItemSays(item, main: RunSettings.mainBranchName(project.mainBranch), l10n: l10n)
            else { return nil }
            return ProjectAttentionChip(
                tone: .warning,
                text: joined([says, elapsedLabel(item.oldestWaitingSince, now: now, l10n: l10n)]))

        case .coordinatorHandling:
            guard let held = project.attention?.coordinatorItems else { return nil }
            return ProjectAttentionChip(
                tone: .brand,
                text: joined([l10n.t(OrbitL10n.Projects.projectCoordinator), coordinatorLeadCopy(held.leadKind, l10n: l10n),
                              elapsedLabel(held.oldestWaitingSince, now: now, l10n: l10n)]))

        case .needsUser:
            let blockers = project.attention?.userBlockers ?? 0
            return ProjectAttentionChip(
                tone: .warning,
                text: joined([
                    l10n.t(OrbitL10n.Common.needsYou),
                    severityLabel(project.attention?.maxSeverity, l10n: l10n),
                    elapsedDayLabel(project.attention?.attentionSinceAt, now: now, l10n: l10n),
                    l10n.t(OrbitL10n.Projects.projectBlockerCount, ["count": .number(blockers)]),
                ]))

        case .autoRemediation:
            let blockers = autoRemediationBlockerCount(project)
            let userBlockers = project.attention?.userBlockers ?? 0
            return ProjectAttentionChip(
                tone: .warning,
                text: joined([
                    l10n.t(OrbitL10n.Projects.projectAutoRemediation),
                    l10n.t(OrbitL10n.Projects.projectCoordinatorOwned),
                    severityLabel(project.attention?.maxSeverity, l10n: l10n),
                    elapsedDayLabel(project.attention?.attentionSinceAt, now: now, l10n: l10n),
                    l10n.t(OrbitL10n.Projects.projectBlockerCount, ["count": .number(blockers)]),
                    userBlockers > 0 ? l10n.t(OrbitL10n.Projects.projectNeedYou, ["count": .number(userBlockers)]) : nil,
                ]))

        case .readyToClose:
            let settled = b.done + b.cancelled
            let total = b.running + b.ready + b.blocked + b.awaitingVerification
                + failedTaskCount(project) + settled
            return ProjectAttentionChip(tone: .brand, text: l10n.t(OrbitL10n.Projects.projectSettledStillOpen,
                                                                     ["settled": .number(settled), "total": .number(total)]))

        case .noActivityRunning:
            guard let days = quietDays(project.lastActivityAt, now: now) else { return nil }
            return ProjectAttentionChip(tone: .warning, text: l10n.t(OrbitL10n.Projects.projectQuietRunning, ["days": .number(days)]))

        case .noActivityReady:
            guard let days = quietDays(project.lastActivityAt, now: now) else { return nil }
            return ProjectAttentionChip(tone: .warning, text: l10n.t(OrbitL10n.Projects.projectQuietReady, ["days": .number(days)]))
        }
    }

    /// The line a row lands on, in the branch's own name; nil when no line has been decided.
    public static func integrationChip(of project: ProjectSummary) -> ProjectIntegrationChip? {
        guard let integration = project.integration, !integration.ref.isEmpty else { return nil }
        return ProjectIntegrationChip(text: integration.ref,
                                      isBranch: integration.line == .projectBranch)
    }

    // MARK: the drawer

    /// The five owner items this project is waiting on the reader for, of the kinds this build names.
    private static func waitingOwnerItems(_ project: ProjectSummary) -> [ProjectListOwnerItem] {
        guard project.status == .open else { return [] }
        return (project.attention?.ownerItems ?? []).filter { $0.kind != .unknown && $0.count > 0 }
    }

    /// The coordinator's request to start this project, while it is open and waiting on the reader.
    private static func waitingStartRequest(_ project: ProjectSummary) -> ProjectListStartRequest? {
        project.status == .open ? startRequest(project) : nil
    }

    /// The coordinator's request to record this project done, while it is open and waiting on the
    /// reader.
    private static func waitingDoneRequest(_ project: ProjectSummary) -> ProjectListDoneRequest? {
        project.status == .open ? doneRequest(project) : nil
    }

    /// How many things wait on the reader in this project — a merge to approve, a question, an
    /// escalation, a pause, work that landed without their confirmation, and a coordinator asking to
    /// start it or to record it done — together: the row's amber count.
    public static func needsYouItemCount(_ project: ProjectSummary) -> Int {
        waitingOwnerItems(project).reduce(0) { $0 + $1.count } + (waitingStartRequest(project) != nil ? 1 : 0)
            + (waitingDoneRequest(project) != nil ? 1 : 0)
    }

    /// Whether anything is waiting on the reader in this project: one of the five owner items, or
    /// its coordinator asking to start it or to record it done.
    public static func needsYou(_ project: ProjectSummary) -> Bool {
        needsYouItemCount(project) > 0
    }

    /// When the reader was first asked — the oldest of the things waiting on them.
    private static func oldestWait(_ project: ProjectSummary) -> String? {
        var oldest = waitingStartRequest(project)?.waitingSince
        if let done = waitingDoneRequest(project)?.waitingSince,
           oldest == nil || byInstantAsc(done, oldest) < 0 {
            oldest = done
        }
        for item in waitingOwnerItems(project) where oldest == nil || byInstantAsc(item.oldestWaitingSince, oldest) < 0 {
            oldest = item.oldestWaitingSince
        }
        return oldest
    }

    /// Work in flight: a task running, the coordinator working, or a queued/running integration job
    /// — the web's `projectIsWorking`.
    public static func isWorking(_ project: ProjectSummary,
                                 coordinator: ProjectCoordinatorPulse? = nil) -> Bool {
        project.buckets.running > 0 || (coordinator ?? project.coordinatorActivity)?.working == true
            || (project.integration?.activeJobCount ?? 0) > 0
    }

    public static func drawerMark(_ project: ProjectSummary,
                                  coordinator: ProjectCoordinatorPulse? = nil) -> ProjectDrawerMark {
        let waiting = needsYouItemCount(project)
        if waiting > 0 { return .needsYou(waiting) }
        if isWorking(project, coordinator: coordinator) { return .running }
        return .idle
    }

    /// The coordinator conversations in a live session list, keyed by `PublicID.storageKey` of the
    /// project each coordinates (a session's `projectId` is set on coordinators alone). The running
    /// test is the session list's own spinner, so the two marks cannot disagree about one
    /// conversation.
    public static func coordinatorPulses(_ sessions: [Session]) -> [String: ProjectCoordinatorPulse] {
        var pulses: [String: ProjectCoordinatorPulse] = [:]
        for session in sessions {
            guard let projectID = session.projectId else { continue }
            var working = false
            if case .spinner = SessionStatusGlyph.make(for: session).shape { working = true }
            let key = PublicID.storageKey(projectID)
            let seen = pulses[key]
            let newest = rank(session.lastTurnAt) > rank(seen?.lastTurnAt) ? session.lastTurnAt : seen?.lastTurnAt
            pulses[key] = ProjectCoordinatorPulse(working: working || seen?.working == true, lastTurnAt: newest)
        }
        return pulses
    }

    /// A project's newest activity: its latest task write, or its coordinator's latest turn when that
    /// is newer.
    private static func latestActivity(_ project: ProjectSummary,
                                       _ coordinators: [String: ProjectCoordinatorPulse]) -> String? {
        let turn = (coordinators[PublicID.storageKey(project.id)] ?? project.coordinatorActivity)?.lastTurnAt
        return rank(turn) > rank(project.lastActivityAt) ? turn : project.lastActivityAt
    }

    /// The drawer's project rows: open projects only, the ones waiting on the reader first (longest
    /// wait first), then by most recent activity — a task write or a coordinator turn, whichever is
    /// newer.
    public static func drawerProjects(_ all: [ProjectSummary],
                                      coordinators: [String: ProjectCoordinatorPulse] = [:]) -> [ProjectSummary] {
        all.filter { $0.status == .open }.sorted { a, b in
            let aNeeds = needsYou(a), bNeeds = needsYou(b)
            if aNeeds != bNeeds { return aNeeds }
            if aNeeds {
                let byWait = byInstantAsc(oldestWait(a), oldestWait(b))
                if byWait != 0 { return byWait < 0 }
            }
            let byActivity = byInstantDesc(latestActivity(a, coordinators), latestActivity(b, coordinators))
            if byActivity != 0 { return byActivity < 0 }
            let byCreated = byInstantDesc(a.createdAt, b.createdAt)
            if byCreated != 0 { return byCreated < 0 }
            return a.id < b.id
        }
    }
}

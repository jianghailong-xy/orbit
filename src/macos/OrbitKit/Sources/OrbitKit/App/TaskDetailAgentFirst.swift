import Foundation

// The task page led by the agent's work (docs/mocks/task-detail-agent-first, boards 04–05): one
// status line, Now, Delivered, Done means with the brief folded, In the plan, Runs with as one
// line, and one Activity timeline. The words are the web panel's (`TaskDetailPanel.tsx`);
// `TaskDetailCopyParityTests` holds each one here to the web source. The rules are pure, so each
// is tested on Linux.

extension TaskDetailCopy.Words {
    // MARK: headings of the page led by the run

    public var nowHeading: String { l10n.t(OrbitL10n.Projects.taskNow) }
    /// The evidence card's heading on a done task; `evidenceHeading` on any other.
    public var deliveredHeading: String { l10n.t(OrbitL10n.Projects.taskDelivered) }
    public var evidenceHeading: String { l10n.t(OrbitL10n.Projects.taskEvidenceTitle) }
    public var doneMeansHeading: String { l10n.t(OrbitL10n.Projects.taskDoneMeans) }
    public var briefHeading: String { l10n.t(OrbitL10n.Projects.taskBrief) }
    public var planHeading: String { l10n.t(OrbitL10n.Projects.taskInPlan) }
    public var runsWithHeading: String { l10n.t(OrbitL10n.Projects.taskRunsWith) }
    public var activityHeading: String { l10n.t(OrbitL10n.Projects.taskActivity) }

    public var showGraph: String { l10n.t(OrbitL10n.Projects.taskShowGraph) }
    public var hideGraph: String { l10n.t(OrbitL10n.Projects.taskHideGraph) }
    /// The menu entry a stopped task's header no longer draws.
    public var runAgain: String { l10n.t(OrbitL10n.Projects.taskRunAgain) }
    /// Under the Runs with fields while a run is going.
    public var changesApplyToNextRun: String { l10n.t(OrbitL10n.Projects.taskChangesNextRun) }

    // MARK: the composer's addressee

    public var toTheRun: String { l10n.t(OrbitL10n.Projects.taskToTheRun) }
    public var comment: String { l10n.t(OrbitL10n.Projects.taskComment) }
    public var sentToTheRun: String { l10n.t(OrbitL10n.Projects.taskSentToRun) }
    /// `Message orbit while it works…`, or `Message the agent while it works…` with no name.
    public func messageWhileItWorks(_ name: String?) -> String {
        guard let name else { return l10n.t(OrbitL10n.Projects.taskMessageTheAgent) }
        return l10n.t(OrbitL10n.Projects.taskMessageAgent, ["name": .text(name)])
    }

    // MARK: Now

    /// `orbit is working`, or `The agent is working` with no name.
    public func isWorking(_ name: String?) -> String {
        guard let name else { return l10n.t(OrbitL10n.Projects.taskTheAgentWorking) }
        return l10n.t(OrbitL10n.Projects.taskAgentWorking, ["name": .text(name)])
    }
    public func startedAt(_ time: String) -> String { l10n.t(OrbitL10n.Projects.taskStartedAt, ["time": .text(time)]) }
    public func lastProgress(_ time: String) -> String { l10n.t(OrbitL10n.Projects.taskLastProgress, ["time": .text(time)]) }

    // MARK: evidence

    public var evidenceAccepted: String { l10n.t(OrbitL10n.Projects.taskEvidenceAccepted) }
    public var evidenceSentBack: String { l10n.t(OrbitL10n.Projects.taskEvidenceSentBack) }
    public var evidenceAwaiting: String { l10n.t(OrbitL10n.Projects.taskEvidenceAwaiting) }
    public var notProven: String { l10n.t(OrbitL10n.Projects.taskNotProven) }
    public func showAll(_ count: Int) -> String { l10n.t(OrbitL10n.Projects.taskEvidenceShowAll, ["count": .text(String(count))]) }
    public var evidenceDetails: String { l10n.t(OrbitL10n.Projects.taskEvidenceDetails) }
    public var evidenceNoteTitle: String { l10n.t(OrbitL10n.Projects.taskEvidenceNoteTitle) }
    public var evidenceClaimTitle: String { l10n.t(OrbitL10n.Projects.taskEvidenceClaimTitle) }
    public var evidenceFilesTitle: String { l10n.t(OrbitL10n.Projects.taskEvidenceFilesTitle) }
    public var evidenceCommitsTitle: String { l10n.t(OrbitL10n.Projects.taskEvidenceCommitsTitle) }
    public var evidenceRunsTitle: String { l10n.t(OrbitL10n.Projects.taskEvidenceRunsTitle) }

    // MARK: activity

    /// `Filed`, `Filed by x`, `Filed from <session>`, `Filed by x from <session>`: tag 0 is the
    /// bold verb, tag 1 the session (a link).
    public func filed(by name: String?, from session: String?) -> [OrbitL10n.Segment] {
        switch (name, session) {
        case let (name?, session?):
            return l10n.segments(OrbitL10n.Projects.taskFiledByFrom, ["name": .text(name), "session": .text(session)])
        case let (name?, nil): return l10n.segments(OrbitL10n.Projects.taskFiledBy, ["name": .text(name)])
        case let (nil, session?): return l10n.segments(OrbitL10n.Projects.taskFiledFrom, ["session": .text(session)])
        case (nil, nil): return l10n.segments(OrbitL10n.Projects.taskFiled)
        }
    }
    public var filedFromHint: String { l10n.t(OrbitL10n.Projects.taskFiledFromHint) }
}

extension TaskDetailCopy {
    // MARK: headings of the page led by the run

    public static var nowHeading: String { en.nowHeading }
    public static var deliveredHeading: String { en.deliveredHeading }
    public static var evidenceHeading: String { en.evidenceHeading }
    public static var doneMeansHeading: String { en.doneMeansHeading }
    public static var briefHeading: String { en.briefHeading }
    public static var planHeading: String { en.planHeading }
    public static var runsWithHeading: String { en.runsWithHeading }
    public static var activityHeading: String { en.activityHeading }
    public static var showGraph: String { en.showGraph }
    public static var hideGraph: String { en.hideGraph }
    public static var runAgain: String { en.runAgain }
    public static var changesApplyToNextRun: String { en.changesApplyToNextRun }

    // MARK: the composer's addressee

    public static var toTheRun: String { en.toTheRun }
    public static var comment: String { en.comment }
    public static var sentToTheRun: String { en.sentToTheRun }
    public static func messageWhileItWorks(_ name: String?) -> String { en.messageWhileItWorks(name) }

    // MARK: Now

    public static func isWorking(_ name: String?) -> String { en.isWorking(name) }

    // MARK: evidence

    public static var evidenceAccepted: String { en.evidenceAccepted }
    public static var evidenceSentBack: String { en.evidenceSentBack }
    public static var evidenceAwaiting: String { en.evidenceAwaiting }
}

/// One entry of the Activity timeline, oldest first.
public enum TaskActivityItem: Equatable, Sendable, Identifiable {
    case filed(at: String?)
    case run(SessionRef)
    case evidenceSubmitted(revision: String, at: String?)
    case evidenceDecided(revision: String, accepted: Bool, byOwner: Bool, at: String?, decidedById: String? = nil)
    case comment(TaskComment)

    public var id: String {
        switch self {
        case .filed: return "filed"
        case .run(let session): return "run-\(session.id)"
        case .evidenceSubmitted(let revision, _): return "evidence-\(revision)"
        case .evidenceDecided(let revision, _, _, _, _): return "decision-\(revision)"
        case .comment(let comment): return "comment-\(comment.id)"
        }
    }

    var at: String? {
        switch self {
        case .filed(let at): return at
        case .run(let session): return session.createdAt
        case .evidenceSubmitted(_, let at): return at
        case .evidenceDecided(_, _, _, let at, _): return at
        case .comment(let comment): return comment.createdAt
        }
    }
}

extension TaskDetailLogic {
    // MARK: the status line

    /// How long something has been going: `<1m`, `7m`, `1h 12m`, `2h` — the web's `elapsedLabel`.
    public static func elapsedLabel(_ iso: String?, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let iso, let start = RelativeTime.parse(iso) else { return nil }
        let seconds = now.timeIntervalSince(start)
        guard seconds >= 0 else { return nil }
        let minutes = Int(seconds / 60)
        if minutes < 1 { return l10n.t(OrbitL10n.Projects.taskElapsedUnderMinute, ["sign": .text("<")]) }
        if minutes < 60 { return l10n.t(OrbitL10n.Sessions.ownerRequestSpanMinutes, ["count": .text(String(minutes))]) }
        let hours = minutes / 60
        return minutes % 60 == 0
            ? l10n.t(OrbitL10n.Sessions.ownerRequestSpanHours, ["count": .text(String(hours))])
            : l10n.t(OrbitL10n.Sessions.ownerRequestSpanHoursMinutes,
                     ["hours": .text(String(hours)), "minutes": .text(String(minutes % 60))])
    }

    /// The run going now: running first, else queued. Nil when nothing is moving.
    public static func liveRun(_ task: TaskItem) -> SessionRef? {
        let sessions = task.sessions ?? []
        return sessions.first { $0.taskRunState == .running }
            ?? sessions.first { $0.taskRunState == .queued }
    }

    /// The status pill, with how long the run has been going while one is: one status, not an Open
    /// beside a run that says otherwise.
    public static func headPill(_ task: TaskItem, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> TaskPill {
        let pill = TaskListLogic.pill(task, l10n: l10n)
        guard pill.kind == .running,
              let started = (task.sessions ?? []).first(where: { $0.taskRunState == .running })?.createdAt,
              let elapsed = elapsedLabel(started, now: now, l10n: l10n) else { return pill }
        return TaskPill(kind: .running, label: "\(pill.label) · \(elapsed)")
    }

    // MARK: Now

    /// The reported position, or nil for a task that never reported (revision 0) or reported nothing
    /// a reader could use.
    public static func progress(_ task: TaskItem) -> TaskProgressView? {
        guard let progress = task.progress, progress.revision > 0 else { return nil }
        guard progress.current != nil || progress.phase != nil || progress.message != nil else { return nil }
        return progress
    }

    /// `Step 3 of 5`, `Step 3`, or nil without a count.
    public static func progressStep(_ progress: TaskProgressView, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let current = progress.current else { return nil }
        if let total = progress.total {
            return l10n.t(OrbitL10n.Projects.taskStepOf, ["current": .text(String(current)), "total": .text(String(total))])
        }
        return l10n.t(OrbitL10n.Projects.taskStep, ["current": .text(String(current))])
    }

    /// How far along, 0…1, where a total bounds the count.
    public static func progressFraction(_ progress: TaskProgressView) -> Double? {
        guard let current = progress.current, let total = progress.total, total > 0 else { return nil }
        return Double(min(current, total)) / Double(total)
    }

    // MARK: Delivered

    /// The evidence card's chip: its decision, or that none has been made yet.
    public static func evidenceOutcome(_ row: TaskEvidenceRevision, l10n: OrbitL10n = OrbitL10n(.en)) -> (label: String, accepted: Bool?) {
        switch row.decision?.decision {
        case "CONFIRM": return (l10n.taskDetail.evidenceAccepted, true)
        case "SEND_BACK": return (l10n.taskDetail.evidenceSentBack, false)
        default: return (l10n.taskDetail.evidenceAwaiting, nil)
        }
    }

    /// The line beside the chip: which version, and who decided it when, or when it was submitted.
    public static func evidenceMeta(_ row: TaskEvidenceRevision, when: (String?) -> String,
                                    l10n: OrbitL10n = OrbitL10n(.en), reader: TeamAccounts.Reader? = nil) -> String {
        guard let decision = row.decision else {
            return l10n.t(OrbitL10n.Projects.taskEvidenceMetaSubmitted,
                          ["revision": .text(row.revision), "time": .text(when(row.submittedAt))])
        }
        let byOwner = decision.decidedByType == "USER"
        let accepted = decision.decision == "CONFIRM"
        let params: [String: OrbitL10n.Argument] = ["revision": .text(row.revision), "time": .text(when(decision.decidedAt))]
        guard byOwner else {
            return l10n.t(accepted ? OrbitL10n.Projects.taskEvidenceMetaAcceptedAgent : OrbitL10n.Projects.taskEvidenceMetaSentBackAgent, params)
        }
        return l10n.decided(accepted ? OrbitL10n.Projects.taskEvidenceMetaAcceptedYou : OrbitL10n.Projects.taskEvidenceMetaSentBackYou,
                            accepted ? OrbitL10n.Projects.taskEvidenceMetaAcceptedMember : OrbitL10n.Projects.taskEvidenceMetaSentBackMember,
                            by: reader?.decidedBy(decision.decidedById, l10n: l10n), params)
    }

    /// Who decided it and when, after `evidenceOutcome`'s word; or when it was submitted.
    public static func evidenceDecidedLine(_ row: TaskEvidenceRevision, when: (String?) -> String,
                                           l10n: OrbitL10n = OrbitL10n(.en), reader: TeamAccounts.Reader? = nil) -> String {
        guard let decision = row.decision else {
            return l10n.t(OrbitL10n.Projects.taskEvidenceSubmittedAt, ["time": .text(when(row.submittedAt))])
        }
        let time: [String: OrbitL10n.Argument] = ["time": .text(when(decision.decidedAt))]
        guard decision.decidedByType == "USER" else { return l10n.t(OrbitL10n.Projects.taskEvidenceByAgent, time) }
        return l10n.decided(OrbitL10n.Projects.taskEvidenceByYou, OrbitL10n.Projects.taskEvidenceByMember,
                            by: reader?.decidedBy(decision.decidedById, l10n: l10n), time)
    }

    /// What the card says the work came to: the claim's first paragraph, which agents are asked to write for the owner.
    public static func evidenceSummary(_ row: TaskEvidenceRevision) -> String {
        let claim = row.evidence?.claim?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let lines = claim.components(separatedBy: .newlines)
        let first = lines.prefix { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
        return first.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// How many gaps the card draws, each on two lines, before they are all asked for.
    public static let evidenceGapsShown = 3

    /// Whether the card holds back some of what is not proven. Decided from the text, as `folds` is.
    public static func evidenceGapsFold(_ gaps: [String]) -> Bool {
        gaps.count > evidenceGapsShown || gaps.contains { $0.count > 90 }
    }

    /// `19 cited runs · 3 attachments · cffa5f8fd`: what Details holds, counted. A run is only cited here: whether
    /// each one passed is the submitter's word, so no number of passes is claimed.
    public static func evidenceCounts(_ row: TaskEvidenceRevision, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let checks = row.evidence?.checks ?? []
        func counted(_ kind: String, _ key: String) -> String? {
            let count = checks.filter { $0.kind == kind }.count
            return count == 0 ? nil : l10n.t(key, ["count": .number(count)])
        }
        let commits = checks.filter { $0.kind == "COMMIT" }
        return [counted("TOOL_CALL", OrbitL10n.Projects.taskEvidenceRuns),
                counted("FILE", OrbitL10n.Projects.taskEvidenceAttachments),
                counted("ARTIFACT", OrbitL10n.Projects.taskEvidenceArtifacts),
                commits.count == 1 ? String(commits[0].ref.prefix(9)) : counted("COMMIT", OrbitL10n.Projects.taskEvidenceCommits)]
            .compactMap { $0 }.joined(separator: " · ")
    }

    /// The checks `kept` takes, each with its place in the envelope, where its citation is.
    public static func evidenceChecks(_ row: TaskEvidenceRevision,
                                      where kept: (TaskEvidenceRevision.Check) -> Bool) -> [(index: Int, check: TaskEvidenceRevision.Check)] {
        (row.evidence?.checks ?? []).enumerated().filter { kept($0.element) }.map { (index: $0.offset, check: $0.element) }
    }

    /// The check at `index` of a version, in words: the command a tool call ran, else the server's
    /// label for the row it cites, else the kind and its reference.
    public static func evidenceCheckText(_ row: TaskEvidenceRevision, at index: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let checks = row.evidence?.checks, checks.indices.contains(index) else { return "" }
        let check = checks[index]
        let command = check.command?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if check.kind == "TOOL_CALL", !command.isEmpty { return command }
        if row.citations.indices.contains(index),
           let label = row.citations[index].label?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty { return label }
        switch check.kind {
        case "TOOL_CALL": return l10n.t(OrbitL10n.Projects.taskEvidenceToolCall, ["ref": .text(check.ref)])
        case "COMMIT": return l10n.t(OrbitL10n.Projects.taskEvidenceCommit, ["ref": .text(String(check.ref.prefix(9)))])
        case "ARTIFACT": return l10n.t(OrbitL10n.Projects.taskEvidenceArtifact, ["ref": .text(check.ref)])
        case "FILE": return l10n.t(OrbitL10n.Projects.taskEvidenceFile, ["ref": .text(check.ref)])
        default: return "\(check.kind) \(check.ref)"
        }
    }

    // MARK: In the plan

    /// The plan in one sentence — the web's `planSentence`: whether anything still blocks the task
    /// (only when the blocked notice is not already saying so), and which open task waits on it.
    public static func planSentence(_ task: TaskItem, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let prerequisites = task.dependsOn ?? []
        var parts: [String] = []
        if !TaskListLogic.isBlocked(task) {
            if prerequisites.isEmpty { parts.append(l10n.t(OrbitL10n.Projects.taskPlanNothingBlocks)) }
            else if prerequisites.count == 1 { parts.append(l10n.t(OrbitL10n.Projects.taskPlanPrerequisiteDone)) }
            else { parts.append(l10n.t(OrbitL10n.Projects.taskPlanPrerequisitesDone, ["count": .number(prerequisites.count)])) }
        }
        let waiting = (task.dependedOnBy ?? []).compactMap(\.task)
            .filter { $0.status != .done && $0.status != .cancelled }
        if let first = waiting.first {
            let title = first.title ?? l10n.t(OrbitL10n.Projects.taskUntitled)
            parts.append(waiting.count == 1
                         ? l10n.t(OrbitL10n.Projects.taskPlanWaits, ["title": .text(title)])
                         : l10n.t(OrbitL10n.Projects.taskPlanWaitMore,
                                  ["title": .text(title), "count": .text(String(waiting.count - 1))]))
        }
        return parts.joined(separator: " ")
    }

    // MARK: Attribution and Followed by, only when they say something

    /// The web's `attributionNeedsCard`: a crossing, a blocker, or work counting towards a project
    /// other than the one the header names.
    public static func attributionNeedsCard(_ view: TaskAttribution, projectId: String?) -> Bool {
        if view.crossing != nil || view.blocker != nil { return true }
        guard let owning = view.owning else { return false }
        return owning.projectId != projectId
    }

    // MARK: Activity

    /// Filing, runs, evidence and its decisions, and comments, oldest first. A run in the Trash is
    /// not one anybody should be sent to.
    public static func activity(_ task: TaskItem, evidence: [TaskEvidenceRevision]) -> [TaskActivityItem] {
        var items: [TaskActivityItem] = []
        if task.createdAt != nil { items.append(.filed(at: task.createdAt)) }
        for session in task.sessions ?? [] where session.deletedAt == nil { items.append(.run(session)) }
        for row in evidence {
            items.append(.evidenceSubmitted(revision: row.revision, at: row.submittedAt))
            if let decision = row.decision {
                items.append(.evidenceDecided(revision: row.revision, accepted: decision.decision == "CONFIRM",
                                              byOwner: decision.decidedByType == "USER", at: decision.decidedAt,
                                              decidedById: decision.decidedById))
            }
        }
        for comment in task.comments ?? [] { items.append(.comment(comment)) }
        // Stable: entries at the same instant keep the order above.
        return items.enumerated().sorted { a, b in
            let left = a.element.at.flatMap(RelativeTime.parse) ?? .distantPast
            let right = b.element.at.flatMap(RelativeTime.parse) ?? .distantPast
            return left == right ? a.offset < b.offset : left < right
        }.map(\.element)
    }

    /// An evidence entry's words on the timeline.
    public static func activityText(_ item: TaskActivityItem, l10n: OrbitL10n = OrbitL10n(.en),
                                    reader: TeamAccounts.Reader? = nil) -> String? {
        activitySegments(item, l10n: l10n, reader: reader).map { $0.map(\.plainText).joined() }
    }

    /// The same, with the bold part as tag 0 (the web's `<strong>`).
    public static func activitySegments(_ item: TaskActivityItem, l10n: OrbitL10n = OrbitL10n(.en),
                                        reader: TeamAccounts.Reader? = nil) -> [OrbitL10n.Segment]? {
        switch item {
        case .evidenceSubmitted(let revision, _):
            return l10n.segments(OrbitL10n.Projects.taskActivitySubmitted, ["revision": .text(revision)])
        case .evidenceDecided(let revision, let accepted, let byOwner, _, let decidedById):
            if byOwner, let name = reader?.decidedBy(decidedById, l10n: l10n) {
                return l10n.segments(accepted ? OrbitL10n.Projects.taskActivityAcceptedMember : OrbitL10n.Projects.taskActivitySentBackMember,
                                     ["revision": .text(revision), "name": .text(name)])
            }
            let key = accepted
                ? (byOwner ? OrbitL10n.Projects.taskActivityAcceptedYou : OrbitL10n.Projects.taskActivityAcceptedAgent)
                : (byOwner ? OrbitL10n.Projects.taskActivitySentBackYou : OrbitL10n.Projects.taskActivitySentBackAgent)
            return l10n.segments(key, ["revision": .text(revision)])
        default: return nil
        }
    }

    // MARK: the composer

    /// Whom the comment box writes to by default: the run, when one is going and has a workspace to
    /// mention — the mention delivery puts it into that workspace's live run on this task.
    public static func runRecipient(_ task: TaskItem) -> String? {
        guard liveRun(task) != nil else { return nil }
        return task.assignee?.id
    }

    /// The mentions a comment carries, with the run's workspace added when it goes to the run.
    public static func mentions(_ mentioned: [String], toRun recipient: String?) -> [String] {
        guard let recipient, !mentioned.contains(recipient) else { return mentioned }
        return mentioned + [recipient]
    }
}

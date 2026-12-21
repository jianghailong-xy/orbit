import Foundation

/// Copy as Markdown (docs/share-links-design.md §8): a task or a project as Markdown, for pasting
/// into a chat or a PR — ports of web's `taskMarkdown` (TaskDetailPanel.tsx) and `projectMarkdown`
/// (ProjectShareControls.tsx), in the words those use. It is the owner's own read, for the owner's
/// own use: nothing is made public by copying it, and the link it carries is the signed-in address.
public enum ShareMarkdown {
    /// How many runs the task's Markdown lists one by one before it only counts the rest.
    public static let listedRuns = 10
    /// What a task with no acceptance criteria says in their place (web `ACCEPTANCE_EMPTY`).
    public static let acceptanceEmpty = "No acceptance criteria set."

    // MARK: a task

    /// The task: its title, how it stands and how that is judged, what settles it, its
    /// dependencies, its runs in brief, and the link back to it. `time` writes a run's start the way
    /// the panel does ("Sep 25, 2:12 AM"). The words are the reader's language (`l10n`); a run's own
    /// state word (`runLabel`) stays English.
    public static func task(_ task: TaskItem, link: String, l10n: OrbitL10n = OrbitL10n(.en),
                            time: (String?) -> String = runTime) -> String {
        let judged = TaskJudgmentCopy.Words(l10n).completionCriterionChip[task.completionCriterion ?? ""]
            .map(firstSeparatorAsSpace)
        let status = [outcomeLabel(status: task.status.rawValue, terminalReason: task.terminalReason, l10n: l10n), judged]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        var out = ["# \(task.title)", "", l10n.t(OrbitL10n.Projects.taskMdStatus, ["status": .text(status)])]
        if let note = supersessionNote(task, l10n: l10n) {
            out.append(l10n.t(OrbitL10n.Projects.taskMdOutcome, ["outcome": .text(note)]))
        }
        let acceptance = task.acceptanceCriteria?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        out += [l10n.t(OrbitL10n.Projects.taskMdLink, ["link": .text(link)]), "",
                "## \(l10n.t(OrbitL10n.Projects.taskAcceptanceTitle))", "",
                acceptance.isEmpty ? l10n.t(OrbitL10n.Projects.taskAcceptanceEmpty) : acceptance]
        if let command = task.acceptanceCommand, !command.isEmpty, let code = task.acceptanceExpectedExitCode {
            out += ["", l10n.t(OrbitL10n.Projects.taskMdCommand, ["command": .text(command), "code": .text(String(code))])]
        }

        let needs = (task.dependsOn ?? []).compactMap(\.dependsOnTask)
        let unblocks = (task.dependedOnBy ?? []).compactMap(\.task)
        out += ["", "## \(l10n.t(OrbitL10n.Sessions.approvalDagDependencies))", ""]
        if needs.isEmpty && unblocks.isEmpty { out.append(l10n.t(OrbitL10n.Projects.taskNoDependencies)) }
        for t in needs {
            out.append("- " + l10n.t(OrbitL10n.Projects.taskMdNeeds, [
                "title": .text(t.title ?? ""), "status": .text(outcomeLabel(status: t.status?.rawValue, l10n: l10n))]))
        }
        for t in unblocks {
            out.append("- " + l10n.t(OrbitL10n.Projects.taskMdUnblocks, [
                "title": .text(t.title ?? ""), "status": .text(outcomeLabel(status: t.status?.rawValue, l10n: l10n))]))
        }

        // Newest first, as the panel lists them; one in the Trash is not a run anybody should be
        // sent to.
        let runs = (task.sessions ?? []).filter { $0.deletedAt == nil }
        out += ["", "## \(l10n.t(OrbitL10n.Projects.taskRuns))", ""]
        if runs.isEmpty {
            out.append(l10n.t(OrbitL10n.Projects.taskNoRuns))
        } else {
            out += [l10n.t(OrbitL10n.Projects.taskMdRuns, ["count": .number(runs.count)]), ""]
        }
        for run in runs.prefix(listedRuns) {
            // `agent` is the workspace, served under both names.
            let workspace = run.agent?.name.flatMap { $0.isEmpty ? nil : " · \($0)" } ?? ""
            out.append("- \(runLabel(run, l10n: l10n)) · \(time(run.createdAt))\(workspace)")
        }
        if runs.count > listedRuns {
            out.append("- " + l10n.t(OrbitL10n.Projects.taskMdEarlier, ["count": .text(String(runs.count - listedRuns))]))
        }
        return out.joined(separator: "\n") + "\n"
    }

    /// How a task ended, in web `taskOutcomeChip`'s words: a replaced or dropped attempt says so
    /// rather than its bare status. An unrecognised status reads as itself.
    public static func outcomeLabel(status: String?, terminalReason: String? = nil,
                                    l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if terminalReason == "SUPERSEDED" { return l10n.t(OrbitL10n.Projects.taskOutcomeSuperseded) }
        if terminalReason == "ABANDONED" { return l10n.t(OrbitL10n.Projects.taskOutcomeAbandoned) }
        switch status ?? "" {
        case "OPEN": return l10n.t(OrbitL10n.Common.statusOpen)
        case "IN_PROGRESS": return l10n.t(OrbitL10n.Common.statusInProgress)
        case "DONE": return l10n.t(OrbitL10n.Common.statusDone)
        case "FAILED": return l10n.t(OrbitL10n.Common.statusFailed)
        case "CANCELLED": return l10n.t(OrbitL10n.Common.statusCancelled)
        case let other: return other
        }
    }

    /// What replaced this task, or what it replaced (web `supersessionNote`); nil when neither.
    public static func supersessionNote(_ task: TaskItem, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        if task.terminalReason == "SUPERSEDED" {
            if task.supersededByTaskIdAbsentReason == "SUCCESSOR_DELETED" {
                return l10n.t(OrbitL10n.Projects.taskSupersededDeleted)
            }
            let chain = task.successorChain ?? []
            guard let head = chain.last else { return l10n.t(OrbitL10n.Projects.taskSupersededLater) }
            return chain.count == 1
                ? l10n.t(OrbitL10n.Projects.taskSupersededBy, ["title": .text(head.title ?? "")])
                : l10n.t(OrbitL10n.Projects.taskSupersededChain, ["title": .text(head.title ?? ""), "count": .number(chain.count)])
        }
        let replaced = task.supersedes ?? []
        if replaced.count == 1 { return l10n.t(OrbitL10n.Sessions.transcriptTasksReplaces, ["title": .text(replaced[0].title ?? "")]) }
        if replaced.count > 1 { return l10n.t(OrbitL10n.Projects.taskReplacesAttempts, ["count": .number(replaced.count)]) }
        return nil
    }

    /// A task run in the task panel's words: the state word and its marks ("Idle · Finished",
    /// `SessionDisplay`), else, from an older server, its run state's, a held queued run reading "On hold".
    public static func runLabel(_ run: SessionRef, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let facts = run.displayFacts
        if let state = SessionDisplay.state(facts) {
            return ([state.localizedWord(l10n)] + (SessionDisplay.marks(facts) ?? []).map { $0.localizedWord(l10n) })
                .joined(separator: " · ")
        }
        if run.resolvedRunState == .queued && run.waitingOn == .hold { return l10n.t(OrbitL10n.Sessions.displayOnHold) }
        return runLabel(run.resolvedRunState, l10n: l10n)
    }

    /// A run's state in the task panel's words (web `SESSION_STATE_META`).
    public static func runLabel(_ state: SessionRunState?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch state {
        case .queued: return l10n.t(OrbitL10n.Settings.runnerUpdatingQueued)
        case .running: return l10n.t(OrbitL10n.Common.running)
        case .succeeded: return l10n.t(OrbitL10n.Sessions.displayFinished)
        case .failed: return l10n.t(OrbitL10n.Common.statusFailed)
        case .awaitingInput: return l10n.t(OrbitL10n.Sessions.displayAwaitingReply)
        case .interrupted: return l10n.t(OrbitL10n.Sessions.displayInterrupted)
        case .ended: return l10n.t(OrbitL10n.Sessions.displayEnded)
        case .unknown, nil: return "—"
        }
    }

    /// When a run started, as the panel writes it: month, day and time in this device's locale.
    public static func runTime(_ iso: String?) -> String {
        guard let iso, let date = RelativeTime.parse(iso) else { return "—" }
        return runTimeFormatter.string(from: date)
    }

    private static let runTimeFormatter: DateFormatter = {
        let f = DateFormatter()
        f.setLocalizedDateFormatFromTemplate("MMMdjmm")
        return f
    }()

    /// "Judged by · submitted evidence" → "Judged by submitted evidence": the chip's words as a
    /// phrase after the outcome.
    private static func firstSeparatorAsSpace(_ chip: String) -> String {
        guard let separator = chip.range(of: " · ") else { return chip }
        return chip.replacingCharacters(in: separator, with: " ")
    }

    // MARK: a project

    /// The project: its title, where it stands and how far its work has got, its goal, each stated
    /// criterion with what its work has done, its tasks, and the link back to it — in the words the
    /// project page uses, in the reader's language (`l10n`). `buckets` and `tasks` are what the page's
    /// Work overview and Tasks blocks have read, when they have. Where met work landed names the
    /// project's main branch, which the document carries (`integration.upstreamRef`).
    public static func project(_ project: ProjectDocument, link: String,
                               buckets: ProjectPanoramaBuckets? = nil,
                               tasks: [ProjectTaskRow]? = nil,
                               l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var status = [projectStatusWord(project.status, l10n: l10n),
                      l10n.t(OrbitL10n.Projects.projectTaskCount, ["count": .number(project.taskCount)])]
        if let buckets {
            let lanes = [(buckets.done, OrbitL10n.Projects.projectCopyDone),
                         (buckets.running, OrbitL10n.Projects.projectCopyRunning),
                         (buckets.ready, OrbitL10n.Projects.projectCopyReady),
                         (buckets.blocked, OrbitL10n.Projects.projectCopyWaiting),
                         (buckets.awaitingVerification, OrbitL10n.Projects.projectCopyAwaitingVerification),
                         (buckets.failed, OrbitL10n.Projects.projectCopyFailed),
                         (buckets.cancelled, OrbitL10n.Projects.projectCopyCancelled)]
            let progress = lanes.filter { $0.0 > 0 }
                .map { l10n.t($0.1, ["count": .text(String($0.0))]) }
                .joined(separator: l10n.t(OrbitL10n.Projects.projectListSeparator))
            if !progress.isEmpty { status.append(progress) }
        }
        var out = ["# \(project.title)", "",
                   l10n.t(OrbitL10n.Projects.projectCopyStatus, ["status": .text(status.joined(separator: " · "))]),
                   l10n.t(OrbitL10n.Projects.projectCopyLink, ["link": .text(link)])]
        let goal = project.goal?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        out += ["", "## \(l10n.t(OrbitL10n.Projects.projectGoal))", "",
                goal.isEmpty ? l10n.t(OrbitL10n.Projects.projectNoGoal) : goal]

        let main = RunSettings.mainBranchName(project.integration?.upstreamRef)
        out += ["", "## \(l10n.t(OrbitL10n.Projects.projectAcceptanceCriteria))", ""]
        if project.acceptanceCriteriaItems.isEmpty { out.append(l10n.t(OrbitL10n.Projects.projectCopyNoCriteria)) }
        for criterion in project.acceptanceCriteriaItems {
            var answer = ""
            if criterion.satisfied == true {
                answer = " — \(l10n.t(OrbitL10n.Projects.projectCopyMet))"
                if let landing = criterion.landing, !landing.isEmpty {
                    answer += " · \(landingWords(landing, main: main, l10n: l10n))"
                }
            } else if criterion.satisfied == false {
                answer = " — \(l10n.t(OrbitL10n.Projects.projectCopyNotMet))"
            }
            let text = criterion.text.trimmingCharacters(in: .whitespacesAndNewlines)
            out.append("\(criterion.ordinal). \(text)\(answer)")
        }

        if let tasks {
            out += ["", "## \(l10n.t(OrbitL10n.Projects.projectTasks))", ""]
            if tasks.isEmpty { out.append(l10n.t(OrbitL10n.Projects.projectNoTopLevelTasks)) }
            for task in tasks {
                out.append("- \(task.title) — \(taskStatusLabel(task.status, running: task.workState == "RUNNING", l10n: l10n))")
            }
        }
        return out.joined(separator: "\n") + "\n"
    }

    /// A project's status as its Markdown says it (web `PROJECT_STATUS_WORD`).
    public static func projectStatusWord(_ status: ProjectStatus, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch status {
        case .open: return l10n.t(OrbitL10n.Common.statusOpen)
        case .done: return l10n.t(OrbitL10n.Common.statusCompleted)
        case .cancelled: return l10n.t(OrbitL10n.Common.statusCancelled)
        case .unknown: return status.rawValue
        }
    }

    /// Where a criterion's met work is, as catalog keys (web `landingWords`): the two that name the
    /// project's main branch take it as `main`.
    public static let landingKeys: [String: String] = [
        "LANDED": OrbitL10n.Projects.projectCopyOnMain,
        "ON_INTEGRATION_LINE": OrbitL10n.Projects.projectCopyOnBranch,
        "UNKNOWN": OrbitL10n.Projects.projectCopyNoReceipt,
    ]

    /// Where a criterion's met work is, said of the project's main branch by name (web
    /// `landingWords`). A landing this build does not know prints as itself.
    public static func landingWords(_ landing: String, main: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let key = landingKeys[landing] else { return landing }
        return l10n.t(key, ["main": .text(main)])
    }

    /// A task row's status in the task pill's words (web `taskStatusLabel`): a running task says
    /// Running whatever its stored status.
    public static func taskStatusLabel(_ status: String, running: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if running { return l10n.t(OrbitL10n.Common.running) }
        switch status {
        case "DONE": return l10n.t(OrbitL10n.Common.statusDone)
        case "IN_PROGRESS": return l10n.t(OrbitL10n.Common.statusInProgress)
        case "OPEN": return l10n.t(OrbitL10n.Common.statusOpen)
        case "FAILED": return l10n.t(OrbitL10n.Common.statusFailed)
        case "CANCELLED": return l10n.t(OrbitL10n.Common.statusCancelled)
        default: return status
        }
    }
}

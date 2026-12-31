import Foundation

/// Project rows and pages say the web's `SESSION_PROJECT_COPY` words
/// (`src/web/src/lib/sessionProjects.ts`, docs/session-list-projects-design.md §6).
public enum SessionProjectCopy {
    /// The words in one UI language, read from the shared catalog; the static members below are the
    /// English ones.
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        public var untitled: String { l10n.t(OrbitL10n.Sessions.projectProject) }
        public var noCoordinator: String { l10n.t(OrbitL10n.Sessions.projectNoCoordinator) }
        public var coordinatorFailed: String { l10n.t(OrbitL10n.Sessions.projectCoordinatorFailed) }
        public var coordinatorRetrying: String { l10n.t(OrbitL10n.Sessions.projectCoordinatorRetrying) }
        public var pausedCoordinatorEnded: String { l10n.t(OrbitL10n.Sessions.projectCoordinatorEnded) }
        public var openSession: String { l10n.t(OrbitL10n.Sessions.projectOpenSession) }
        public var complete: String { l10n.t(OrbitL10n.Sessions.projectComplete) }
        public var openCoordinator: String { l10n.t(OrbitL10n.Sessions.projectOpenCoordinator) }
        public var sessions: String { l10n.t(OrbitL10n.Sessions.projectSessions) }
        public var openProject: String { l10n.t(OrbitL10n.Sessions.projectOpenProject) }
        public var pin: String { l10n.t(OrbitL10n.Sessions.listPin) }
        public var unpin: String { l10n.t(OrbitL10n.Sessions.listUnpin) }
        public var move: String { l10n.t(OrbitL10n.Sessions.folderMoveEllipsis) }
        public var pause: String { l10n.t(OrbitL10n.Sessions.projectPause) }
        public var resume: String { l10n.t(OrbitL10n.Sessions.projectResume) }
        public var pausedTitle: String { l10n.t(OrbitL10n.Sessions.projectPausedTitle) }
        public var undo: String { l10n.t(OrbitL10n.Common.undo) }
        public var resumedTitle: String { l10n.t(OrbitL10n.Sessions.projectResumedTitle) }
        public var resumedLimitNote: String { l10n.t(OrbitL10n.Sessions.projectResumedLimitNote) }
        public var pageSubtitleLoading: String { l10n.t(OrbitL10n.Sessions.projectProject) }
        public var coordinatorSection: String { l10n.t(OrbitL10n.Sessions.projectCoordinatorSection) }
        public var startReview: String { l10n.t(OrbitL10n.Sessions.projectStartReview) }
        public var startNotAsked: String { l10n.t(OrbitL10n.Sessions.projectStartNotAsked) }
        public var startHint: String { l10n.t(OrbitL10n.Sessions.projectStartHint) }
        public var landingTimedOut: String { l10n.t(OrbitL10n.Sessions.projectTimedOut) }
        public var landingNoWordFromRunner: String { l10n.t(OrbitL10n.Sessions.projectNoWord) }
        public var landingBlockedByConflict: String { l10n.t(OrbitL10n.Sessions.projectBlockedByConflict) }
    }
    private static let en = Words(OrbitL10n(.en))

    public static func progress(done: Int, total: Int) -> String { "\(done)/\(total)" }
    public static func progressHint(sessions: Int, running: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.projectProgressHint, ["sessions": .number(sessions), "running": .number(running)])
    }
    /// The progress mark on a member's own row, where its project has no row (owner 2026-11-07): the
    /// web's hover, and here the mark's accessibility label. The way in is the long press's Sessions.
    public static func markHint(title: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.projectMarkHint, ["title": .text(title)])
    }
    /// The same, for a project the sidebar lists: its progress, which the mark itself no longer draws.
    public static func markProgressHint(title: String, done: Int, total: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.projectMarkProgressHint,
               ["title": .text(title), "done": .number(done), "total": .number(total)])
    }
    public static func waitingSession(_ text: String, title: String) -> String {
        "\(text) · \(title)"
    }

    /// A project nothing loaded names: no sidebar row, no coordinator and no member.
    public static var untitled: String { en.untitled }
    public static var noCoordinator: String { en.noCoordinator }
    /// A coordinator that is down, and a project paused because its coordinator ended
    /// (docs/mocks/coordinator-down-project-row).
    public static var coordinatorFailed: String { en.coordinatorFailed }
    public static var coordinatorRetrying: String { en.coordinatorRetrying }
    public static var pausedCoordinatorEnded: String { en.pausedCoordinatorEnded }
    public static var openSession: String { en.openSession }
    /// The first item of a finished project's row menu (design §4.3, owner 2026-11-07).
    public static var complete: String { en.complete }
    public static var openCoordinator: String { en.openCoordinator }
    public static var sessions: String { en.sessions }
    public static var openProject: String { en.openProject }
    public static var pin: String { en.pin }
    public static var unpin: String { en.unpin }
    public static var move: String { en.move }
    public static var pause: String { en.pause }
    public static var resume: String { en.resume }

    /// 2a (design §4.2): the daily limit paused the project.
    public static func pausedAtLimit(observed: Int?, limit: Int?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let observed, let limit else { return l10n.t(OrbitL10n.Sessions.projectPausedAtLimit) }
        return l10n.t(OrbitL10n.Sessions.projectPausedAtLimitCount, ["observed": .number(observed), "limit": .number(limit)])
    }
    /// 2b: the owner paused it; runs already going finish, then it says since when.
    public static func pausedRuns(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.projectPausedRuns, ["count": .number(n)])
    }
    public static func pausedAgo(_ ago: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        ago.map { l10n.t(OrbitL10n.Sessions.projectPausedAgo, ["ago": .text($0)]) } ?? l10n.t(OrbitL10n.Sessions.projectPaused)
    }

    /// The toast after Pause (§4.3), with Undo.
    public static var pausedTitle: String { en.pausedTitle }
    public static func pausedStill(running: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        running > 0
            ? l10n.t(OrbitL10n.Sessions.projectPausedStill, ["count": .number(running)])
            : l10n.t(OrbitL10n.Sessions.projectPausedNothingNew)
    }
    public static var undo: String { en.undo }
    /// The toast after a daily-limit Resume: the limit stays where it was.
    public static var resumedTitle: String { en.resumedTitle }
    public static var resumedLimitNote: String { en.resumedLimitNote }
    public static func refusedTitle(resuming: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(resuming ? OrbitL10n.Sessions.projectResumeRefused : OrbitL10n.Sessions.projectPauseRefused)
    }
    /// The refusal's reason in words, never a code: 403 owner-only, `PROJECT_NOT_STARTED`, else the
    /// server's own message.
    public static func refusedReason(status: Int?, body: String?, resuming: Bool,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        if status == 403 {
            return l10n.t(resuming ? OrbitL10n.Sessions.projectOnlyOwnerResume : OrbitL10n.Sessions.projectOnlyOwnerPause)
        }
        let text = body?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if text.contains("PROJECT_NOT_STARTED") { return l10n.t(OrbitL10n.Sessions.projectNotStartedYet) }
        if let data = text.data(using: .utf8),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let message = json["message"] as? String, !message.isEmpty { return message }
        return text.isEmpty ? nil : text
    }

    public static func pageSubtitle(sessions: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.projectPageSubtitle, ["count": .number(sessions)])
    }
    /// The page's subtitle before its members have been read: no count it cannot vouch for yet.
    public static var pageSubtitleLoading: String { en.pageSubtitleLoading }
    public static var coordinatorSection: String { en.coordinatorSection }
    public static func pageProgress(done: Int, total: Int, running: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.projectPageProgress,
               ["done": .number(done), "total": .number(total), "running": .number(running)])
    }

    /// The progress line of a project nobody has started, which says so rather than reading like
    /// one that runs nothing: "Not started · 5 tasks" (docs/mocks/project-start-sessions-page).
    public static func pageNotStarted(tasks: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.projectPageNotStarted, ["count": .number(tasks)])
    }
    /// The start row under it, when the coordinator has asked: since when, what it suggests in one
    /// line, and the press that opens the start card.
    public static func startAsked(_ ago: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Sessions.projectStartAsked, ["ago": .text(ago)])
    }
    /// Directly into `main`: the main branch the start card opens with
    /// (`StartProject.mainBranch(suggested:standing:)`), or — where no integration read is at hand —
    /// the one the request suggests.
    public static func startSuggestion(_ settings: ProjectStartSettings, main: String? = nil,
                                       folderNotGit: Bool = false,
                                       l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let main = main ?? RunSettings.mainBranchName(settings.upstreamRef)
        let count = OrbitL10n.Argument.number(settings.maxConcurrentTasks)
        // The project's folder is not a git repository: nothing lands, so only the count is left.
        if folderNotGit { return l10n.t(OrbitL10n.Sessions.projectSuggestNotGit, ["count": count]) }
        if settings.line == nil { return l10n.t(OrbitL10n.Sessions.projectSuggestWhenCommits, ["count": count]) }
        return settings.line == .main
            ? l10n.t(OrbitL10n.Sessions.projectSuggestMain, ["branch": .text(main), "count": count])
            : l10n.t(OrbitL10n.Sessions.projectSuggestBranch, ["count": count])
    }
    public static var startReview: String { en.startReview }
    /// …and when nobody has, beside the owner's own Start….
    public static var startNotAsked: String { en.startNotAsked }
    /// What either press opens, for a reader who cannot see the card it will put up.
    public static var startHint: String { en.startHint }

    /// A runner that has stopped reporting, in this row's own scale: "no report for 11m", or "no
    /// report yet" for a claim nothing has come back from — the same fact the project page's row
    /// states as `ProjectPage.landingNoReport`, and never a verdict about the work. Web's
    /// `landingSilentWord`.
    public static func landingSilentWord(minutes: Int?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        minutes.map { l10n.t(OrbitL10n.Sessions.projectNoReportFor, ["minutes": .number($0)]) }
            ?? l10n.t(OrbitL10n.Sessions.projectNoReportYet)
    }

    /// §7.2 V6 in the row's own scale: the server judged the claim timed out — "timed out · no
    /// report for 23m", amber words and no needs-you dot, because a stopped landing is a fact
    /// rather than a question. Web: `SESSION_PROJECT_TIMED_OUT`.
    public static var landingTimedOut: String { en.landingTimedOut }
    /// The server's SILENT claim in the row's scale: "no word from runner · 4m" — inside the
    /// lease, so not a timeout. Web: `SESSION_PROJECT_NO_WORD`.
    public static var landingNoWordFromRunner: String { en.landingNoWordFromRunner }
    /// A queued job held until the project branch has absorbed main (`WAITING_MAIN_SYNC`): no runner
    /// will take it, so it is not "queued". Web: `SESSION_PROJECT_BLOCKED`.
    public static var landingBlockedByConflict: String { en.landingBlockedByConflict }

    /// The project page's landing line, shortened for a row that is not redrawn every second:
    /// "Merge to main · queued · 13m", "Landing · checking · 4m · <task>". Nil when nothing is in
    /// flight; a server that sends only the count gets "Landing · N jobs". Web: `sessionProjectLandingLine`.
    /// A merge and a sync name `main`, the project's main branch by name (the sidebar row's).
    ///
    /// A job whose runner has stopped reporting says so in the state slot — "no report for 11m", or
    /// "no report yet" for one that has never reported, off the same claim lease the project page's
    /// row reads it with (`ProjectPage.landingNoReport`). A fact about the REPORTS: a silent job is
    /// never called a timed-out one here, because a timeout is the job's own verdict and it lives in
    /// the server's `blockingReason`.
    public static func landingLine(_ integration: ProjectListIntegration?, now: Date,
                                   main: String = RunSettings.defaultMainBranch,
                                   l10n: OrbitL10n = OrbitL10n(.en)) -> SessionLine? {
        if let candidate = integration?.activeCandidate, !candidate.isTerminal {
            // The owner's own approval line says this one.
            if candidate.state == "AWAITING_OWNER" { return nil }
            if let line = candidateLine(candidate, job: integration?.inFlight, now: now, main: main, l10n: l10n) {
                return line
            }
        }
        let count = integration?.activeJobCount ?? 0
        guard let job = integration?.inFlight else {
            return count > 0 ? SessionLine(text: l10n.t(OrbitL10n.Sessions.projectLandingJobs, ["count": .number(count)]), tone: .queued) : nil
        }
        let heartbeat = job.heartbeatAt.flatMap(RelativeTime.parse)
        let word = jobWord(job.kind, main: main, l10n: l10n)
        let head = count > 1 ? l10n.t(OrbitL10n.Sessions.projectJobsCount, ["job": .text(word), "count": .number(count)]) : word
        let since = heartbeat ?? RelativeTime.parse(job.startedAt)
        let minutes = since.map { Int(max(0, now.timeIntervalSince($0)) / 60) } ?? 0
        // §7.2 V6: a server that derives the claim's liveness hands this row the fact, so it no
        // longer reads the heartbeat against the claim lease by itself. A timeout is the server's
        // verdict and is said in amber words — not the needs-you ink, and not its dot.
        if let liveness = job.liveness, job.state == "RUNNING" {
            if liveness == "LEASE_EXPIRED" {
                return SessionLine(text: [head, l10n.t(OrbitL10n.Sessions.projectTimedOut),
                                          landingSilentWord(minutes: minutes, l10n: l10n)]
                    .joined(separator: " · "), tone: .warning)
            }
            if liveness == "SILENT" {
                return SessionLine(text: [head, l10n.t(OrbitL10n.Sessions.projectNoWordFor, ["minutes": .number(minutes)])]
                    .joined(separator: " · "), tone: .queued)
            }
            // LIVE, QUIET and LEGACY: the runner is reporting (or reports only between steps, so
            // its quiet is not silence). A healthy long check stays "checking".
            let state = phaseWord(job.phase, main: main, l10n: l10n)
            let text = [head, state, ProjectAttention.elapsedLabel(job.startedAt, now: now, l10n: l10n),
                        count > 1 ? nil : job.taskTitle]
                .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
            return SessionLine(text: text, tone: .running)
        }
        // An older server: the runner has gone quiet — the same claim lease the project page's
        // landing row reads the same fact with.
        let silent = job.state == "RUNNING" && (heartbeat.map { now.timeIntervalSince($0) > 600 } ?? true)
        let running = job.state == "RUNNING" && !silent
        let blocked = job.state == "QUEUED" && job.blockingReason?.code == "WAITING_MAIN_SYNC"
        let state = blocked ? l10n.t(OrbitL10n.Sessions.projectBlockedByConflict)
            : job.state != "RUNNING" ? l10n.t(OrbitL10n.Sessions.projectStateQueued)
                : silent ? landingSilentWord(minutes: heartbeat.map { Int(max(0, now.timeIntervalSince($0)) / 60) }, l10n: l10n)
                    : phaseWord(job.phase, main: main, l10n: l10n)
        let text = [head, state,
                    ProjectAttention.elapsedLabel(job.startedAt, now: now, l10n: l10n), count > 1 ? nil : job.taskTitle]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        return SessionLine(text: text, tone: blocked ? .warning : running ? .running : .queued)
    }

    /// A live candidate's stage: "Merge check · verifying (4/5) · 38m", "Merge to main · queued (#2) · 3m".
    /// Nil for a stage this build has no words for. Web: `sessionProjectLandingLine`'s candidate half.
    private static func candidateLine(_ candidate: ProjectListActiveCandidate, job: ProjectIntegrationInFlight?, now: Date,
                                      main: String, l10n: OrbitL10n) -> SessionLine? {
        let check = l10n.t(OrbitL10n.Sessions.projectMergeCheck)
        if candidate.quiet == true {
            let seconds = candidate.quietSeconds
                ?? RelativeTime.parse(candidate.startedAt).map { Int(now.timeIntervalSince($0)) } ?? 0
            return SessionLine(text: [check, l10n.t(OrbitL10n.Sessions.projectNoProgressFor,
                                                    ["minutes": .text(String(max(1, seconds / 60)))])]
                .joined(separator: " · "), tone: .warning)
        }
        let mergeTo = l10n.t(OrbitL10n.Sessions.projectMergeTo,
                             ["branch": .text(RunSettings.mainBranchName(candidate.upstreamRef ?? main))])
        let waitsForRunner = job?.state == "QUEUED"
        let head: String, stage: String, tone: SessionLine.Tone
        switch candidate.state {
        case "PREPARING":
            (head, stage, tone) = (check, l10n.t(OrbitL10n.Sessions.projectCandidatePreparing), waitsForRunner ? .queued : .running)
        case "PLANNING":
            (head, stage, tone) = (check, l10n.t(OrbitL10n.Sessions.projectCandidatePlanning), .running)
        case "VERIFYING":
            let steps = candidate.stepProgress.flatMap { $0.total > 0 ? $0 : nil }
            let words = steps.map {
                l10n.t(OrbitL10n.Sessions.projectCandidateVerifyingCount,
                       ["done": .text(String($0.completed)), "total": .text(String($0.total))])
            } ?? l10n.t(OrbitL10n.Sessions.projectCandidateVerifying)
            (head, stage, tone) = (check, words, .running)
        case "JUDGING":
            (head, stage, tone) = (check, l10n.t(OrbitL10n.Sessions.projectCandidateReviewing), .running)
        case "QUEUED_TO_LAND":
            let place = candidate.queuePosition.flatMap { $0 > 0 ? $0 : nil }
            let words = place.map { l10n.t(OrbitL10n.Sessions.projectStateQueuedPosition, ["position": .text(String($0))]) }
                ?? l10n.t(OrbitL10n.Sessions.projectStateQueued)
            (head, stage, tone) = (mergeTo, words, .queued)
        case "LANDING":
            (head, stage, tone) = (mergeTo, l10n.t(OrbitL10n.Sessions.projectCandidateLanding), waitsForRunner ? .queued : .running)
        case "PULL_REQUEST":
            let words = job?.pullRequest?.number.map {
                l10n.t(OrbitL10n.Sessions.projectAwaitingPrNumber, ["number": .text(String($0))])
            } ?? l10n.t(OrbitL10n.Sessions.projectAwaitingPr)
            (head, stage, tone) = (mergeTo, words, .queued)
        default:
            return nil
        }
        return SessionLine(text: [head, stage, ProjectAttention.elapsedLabel(candidate.startedAt, now: now, l10n: l10n)]
            .compactMap { $0 }.joined(separator: " · "), tone: tone)
    }

    /// Whether the landing line speaks of a queued job a merge conflict holds: the coordinator's
    /// exception is then why nothing moves, so it keeps the row. A live candidate is what the line
    /// speaks of instead of the job. Web: `landingHeldByConflict`.
    static func landingHeldByConflict(_ integration: ProjectListIntegration?) -> Bool {
        if let candidate = integration?.activeCandidate, !candidate.isTerminal { return false }
        return integration?.inFlight?.state == "QUEUED"
            && integration?.inFlight?.blockingReason?.code == "WAITING_MAIN_SYNC"
    }

    /// Whether the project's landing is at work now, as its row's landing line says it: one queued,
    /// silent or timed out is not. Web: `projectIsLanding`.
    static func isLanding(_ summary: ProjectSummary?, now: Date) -> Bool {
        landingLine(summary?.integration, now: now)?.tone == .running
    }

    /// The job kinds and phases the landing line names, by catalog key; `ProjectPage.integrationJobWords`
    /// and `integrationPhaseWords` say the same words in English on the project page.
    private static func jobWord(_ kind: String?, main: String, l10n: OrbitL10n) -> String {
        switch kind {
        case "LAND_PROMOTION":     return l10n.t(OrbitL10n.Sessions.projectMergeTo, ["branch": .text(main)])
        case "LAND_CANDIDATE":     return l10n.t(OrbitL10n.Sessions.projectJobLandingTo, ["branch": .text(main)])
        case "LAND_TASK":          return l10n.t(OrbitL10n.Sessions.projectJobLanding)
        case "CHECK_PROMOTION":    return l10n.t(OrbitL10n.Sessions.projectMergeCheck)
        case "PREPARE_CANDIDATE":  return l10n.t(OrbitL10n.Sessions.projectJobPreparing)
        case "LANDING_STEP_SHELL": return l10n.t(OrbitL10n.Sessions.projectJobVerifying)
        default:                   return l10n.t(OrbitL10n.Sessions.projectJobIntegration)
        }
    }

    private static func phaseWord(_ phase: String?, main: String, l10n: OrbitL10n) -> String {
        switch phase {
        case "FETCH":     return l10n.t(OrbitL10n.Sessions.projectPhaseFetching)
        case "MAIN_SYNC": return l10n.t(OrbitL10n.Sessions.projectPhaseSyncing, ["branch": .text(main)])
        case "REBASE":    return l10n.t(OrbitL10n.Sessions.projectPhaseRebasing)
        case "MERGE":     return l10n.t(OrbitL10n.Sessions.projectPhaseMerging)
        case "CHECK":     return l10n.t(OrbitL10n.Sessions.projectPhaseChecking)
        case "VERIFY":    return l10n.t(OrbitL10n.Sessions.projectCandidateVerifying)
        case "PUSH":      return l10n.t(OrbitL10n.Sessions.projectPhasePushing)
        default:          return l10n.t(OrbitL10n.Sessions.projectStateRunning)
        }
    }

    /// The project-page coordinator chip without its prefix, capitalized for the session row.
    public static func coordinatorLead(_ kind: CoordinatorLeadKind, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        switch kind {
        case .integrationConflict: return l10n.t(OrbitL10n.Sessions.projectLeadConflict)
        case .integrationCheckFailed: return l10n.t(OrbitL10n.Sessions.projectLeadChecksFailed)
        case .integrationError: return l10n.t(OrbitL10n.Sessions.projectLeadIntegrationError)
        case .taskFailed: return l10n.t(OrbitL10n.Sessions.projectLeadTaskFailed)
        case .deliveryReview: return l10n.t(OrbitL10n.Sessions.projectLeadDeliveryReview)
        case .landingUnobserved: return l10n.t(OrbitL10n.Sessions.projectLeadUnobserved)
        case .unknown: return nil
        }
    }
}

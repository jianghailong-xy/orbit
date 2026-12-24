import Foundation

/// Project rows and pages say the web's `SESSION_PROJECT_COPY` words
/// (`src/web/src/lib/sessionProjects.ts`, docs/session-list-projects-design.md §6).
public enum SessionProjectCopy {
    public static func progress(done: Int, total: Int) -> String { "\(done)/\(total)" }
    public static func progressHint(sessions: Int, running: Int) -> String {
        "\(sessions) sessions · \(running) running"
    }
    /// The progress mark on a member's own row, where its project has no row (owner 2026-11-07): the
    /// web's hover, and here the mark's accessibility label. The way in is the long press's Sessions.
    public static func markHint(title: String) -> String { "\(title) · open its sessions" }
    /// The same, for a project the sidebar lists: its progress, which the mark itself no longer draws.
    public static func markProgressHint(title: String, done: Int, total: Int) -> String {
        "\(title) · \(done)/\(total) done · open its sessions"
    }
    public static func waitingSession(_ text: String, title: String) -> String {
        "\(text) · \(title)"
    }

    /// A project nothing loaded names: no sidebar row, no coordinator and no member.
    public static let untitled = "Project"
    public static let noCoordinator = "No coordinator"
    /// A coordinator that is down, and a project paused because its coordinator ended
    /// (docs/mocks/coordinator-down-project-row).
    public static let coordinatorFailed = "Coordinator failed"
    public static let coordinatorRetrying = "Coordinator retrying"
    public static let pausedCoordinatorEnded = "Coordinator ended"
    public static let openSession = "Open Session"
    /// The first item of a finished project's row menu (design §4.3, owner 2026-11-07).
    public static let complete = "Complete"
    public static let openCoordinator = "Open Coordinator"
    public static let sessions = "Sessions"
    public static let openProject = "Open Project"
    public static let pin = "Pin"
    public static let unpin = "Unpin"
    public static let move = "Move…"
    public static let pause = "Pause"
    public static let resume = "Resume"

    /// 2a (design §4.2): the daily limit paused the project.
    public static func pausedAtLimit(observed: Int?, limit: Int?) -> String {
        guard let observed, let limit else { return "Paused at the daily limit" }
        return "Paused at the daily limit · \(observed)/\(limit) today"
    }
    /// 2b: the owner paused it; runs already going finish, then it says since when.
    public static func pausedRuns(_ n: Int) -> String { "Paused · \(n) \(n == 1 ? "run" : "runs") finishing" }
    public static func pausedAgo(_ ago: String?) -> String { ago.map { "Paused · \($0)" } ?? "Paused" }

    /// The toast after Pause (§4.3), with Undo.
    public static let pausedTitle = "Project paused"
    public static func pausedStill(running: Int) -> String {
        running > 0
            ? "\(running) \(running == 1 ? "run" : "runs") still going · nothing new starts or merges"
            : "Nothing new starts or merges"
    }
    public static let undo = "Undo"
    /// The toast after a daily-limit Resume: the limit stays where it was.
    public static let resumedTitle = "Resumed"
    public static let resumedLimitNote = "The daily limit was not raised · Change on the project page"
    public static func refusedTitle(resuming: Bool) -> String {
        resuming ? "Couldn't resume the project" : "Couldn't pause the project"
    }
    /// The refusal's reason in words, never a code: 403 owner-only, `PROJECT_NOT_STARTED`, else the
    /// server's own message.
    public static func refusedReason(status: Int?, body: String?, resuming: Bool) -> String? {
        if status == 403 { return "Only the project's owner can \(resuming ? "resume" : "pause") it" }
        let text = body?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if text.contains("PROJECT_NOT_STARTED") { return "The project hasn't started yet" }
        if let data = text.data(using: .utf8),
           let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
           let message = json["message"] as? String, !message.isEmpty { return message }
        return text.isEmpty ? nil : text
    }

    public static func pageSubtitle(sessions: Int) -> String { "Project · \(sessions) sessions" }
    /// The page's subtitle before its members have been read: no count it cannot vouch for yet.
    public static let pageSubtitleLoading = "Project"
    public static let coordinatorSection = "Coordinator"
    public static func pageProgress(done: Int, total: Int, running: Int) -> String {
        "\(done)/\(total) done · \(running) running"
    }

    /// The progress line of a project nobody has started, which says so rather than reading like
    /// one that runs nothing: "Not started · 5 tasks" (docs/mocks/project-start-sessions-page).
    public static func pageNotStarted(tasks: Int) -> String {
        "Not started · \(tasks) \(tasks == 1 ? "task" : "tasks")"
    }
    /// The start row under it, when the coordinator has asked: since when, what it suggests in one
    /// line, and the press that opens the start card.
    public static func startAsked(_ ago: String) -> String { "asked \(ago)" }
    /// Directly into `main`: the main branch the start card opens with
    /// (`StartProject.mainBranch(suggested:standing:)`), or — where no integration read is at hand —
    /// the one the request suggests.
    public static func startSuggestion(_ settings: ProjectStartSettings, main: String? = nil) -> String {
        let main = main ?? RunSettings.mainBranchName(settings.upstreamRef)
        let line = settings.line == nil ? StartProject.landsWhenCommits
            : settings.line == .main ? RunSettings.lineMain(main) : "Project branch"
        return "\(line) · \(settings.maxConcurrentTasks) at a time"
    }
    public static let startReview = "Review and start"
    /// …and when nobody has, beside the owner's own Start….
    public static let startNotAsked = "The coordinator hasn’t asked yet"
    /// What either press opens, for a reader who cannot see the card it will put up.
    public static let startHint = "Opens the start card: the criteria, the plan and how it runs."

    /// A runner that has stopped reporting, in this row's own scale: "no report for 11m", or "no
    /// report yet" for a claim nothing has come back from — the same fact the project page's row
    /// states as `ProjectPage.landingNoReport`, and never a verdict about the work. Web's
    /// `landingSilentWord`.
    public static func landingSilentWord(minutes: Int?) -> String {
        minutes.map { "no report for \($0)m" } ?? "no report yet"
    }

    /// §7.2 V6 in the row's own scale: the server judged the claim timed out — "timed out · no
    /// report for 23m", amber words and no needs-you dot, because a stopped landing is a fact
    /// rather than a question. Web: `SESSION_PROJECT_TIMED_OUT`.
    public static let landingTimedOut = "timed out"
    /// The server's SILENT claim in the row's scale: "no word from runner · 4m" — inside the
    /// lease, so not a timeout. Web: `SESSION_PROJECT_NO_WORD`.
    public static let landingNoWordFromRunner = "no word from runner"
    /// A queued job held until the project branch has absorbed main (`WAITING_MAIN_SYNC`): no runner
    /// will take it, so it is not "queued". Web: `SESSION_PROJECT_BLOCKED`.
    public static let landingBlockedByConflict = "blocked by merge conflict"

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
                                   main: String = RunSettings.defaultMainBranch) -> SessionLine? {
        let count = integration?.activeJobCount ?? 0
        guard let job = integration?.inFlight else {
            return count > 0 ? SessionLine(text: "Landing · \(count) \(count == 1 ? "job" : "jobs")", tone: .queued) : nil
        }
        let heartbeat = job.heartbeatAt.flatMap(RelativeTime.parse)
        let word = ProjectPage.integrationJobWords(main)[job.kind ?? ""] ?? "Integration"
        let head = count > 1 ? "\(word) \(count) jobs" : word
        let since = heartbeat ?? RelativeTime.parse(job.startedAt)
        let minutes = since.map { Int(max(0, now.timeIntervalSince($0)) / 60) } ?? 0
        // §7.2 V6: a server that derives the claim's liveness hands this row the fact, so it no
        // longer reads the heartbeat against the claim lease by itself. A timeout is the server's
        // verdict and is said in amber words — not the needs-you ink, and not its dot.
        if let liveness = job.liveness, job.state == "RUNNING" {
            if liveness == "LEASE_EXPIRED" {
                return SessionLine(text: [head, landingTimedOut, landingSilentWord(minutes: minutes)]
                    .joined(separator: " · "), tone: .warning)
            }
            if liveness == "SILENT" {
                return SessionLine(text: [head, "\(landingNoWordFromRunner) · \(minutes)m"]
                    .joined(separator: " · "), tone: .queued)
            }
            // LIVE, QUIET and LEGACY: the runner is reporting (or reports only between steps, so
            // its quiet is not silence). A healthy long check stays "checking".
            let state = ProjectPage.integrationPhaseWords(main)[job.phase ?? ""] ?? "running"
            let text = [head, state, ProjectAttention.elapsedLabel(job.startedAt, now: now),
                        count > 1 ? nil : job.taskTitle]
                .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
            return SessionLine(text: text, tone: .running)
        }
        // An older server: the runner has gone quiet — the same claim lease the project page's
        // landing row reads the same fact with.
        let silent = job.state == "RUNNING" && (heartbeat.map { now.timeIntervalSince($0) > 600 } ?? true)
        let running = job.state == "RUNNING" && !silent
        let blocked = job.state == "QUEUED" && job.blockingReason?.code == "WAITING_MAIN_SYNC"
        let state = blocked ? landingBlockedByConflict : job.state != "RUNNING" ? "queued"
            : silent ? landingSilentWord(minutes: heartbeat.map { Int(max(0, now.timeIntervalSince($0)) / 60) })
                : (ProjectPage.integrationPhaseWords(main)[job.phase ?? ""] ?? "running")
        let text = [head, state,
                    ProjectAttention.elapsedLabel(job.startedAt, now: now), count > 1 ? nil : job.taskTitle]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        return SessionLine(text: text, tone: blocked ? .warning : running ? .running : .queued)
    }

    /// Whether the project's landing is at work now, as its row's landing line says it: one queued,
    /// silent or timed out is not. Web: `projectIsLanding`.
    static func isLanding(_ summary: ProjectSummary?, now: Date) -> Bool {
        landingLine(summary?.integration, now: now)?.tone == .running
    }

    /// The project-page coordinator chip without its prefix, capitalized for the session row.
    public static func coordinatorLead(_ kind: CoordinatorLeadKind) -> String? {
        switch kind {
        case .integrationConflict: return "Resolving a merge conflict"
        case .integrationCheckFailed: return "Checks failed"
        case .integrationError: return "Handling an integration error"
        case .taskFailed: return "Handling a failed task"
        case .deliveryReview: return "Reviewing a delivery"
        case .landingUnobserved: return "Handling work not on the line yet"
        case .unknown: return nil
        }
    }
}

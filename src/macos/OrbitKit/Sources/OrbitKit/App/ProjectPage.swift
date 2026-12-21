import Foundation

/// What one project's page says, card by card — ported from the web's project page so both clients
/// describe the same project facts: `ProjectPanoramaHeader.tsx` (Work overview),
/// `ProjectAcceptanceCard.tsx` (criteria), `ProjectCoordinatorCard.tsx` (the coordinator's pill),
/// `ProjectProgressStatus.tsx` (Open items), `ProjectIntegrationLine.tsx` (the line row) and
/// `ProjectsPage.tsx`'s task bands and tags.
///
/// Pure and view-free, so it is tested on Linux; `ProjectPageCopyParityTests` holds the words to
/// the web sources.
public enum ProjectPage {

    typealias P = OrbitL10n.Projects

    /// A catalog sentence in English: what the static words below say to callers and tests that
    /// name no language. The page itself passes the reader's `OrbitL10n`.
    static func english(_ key: String, _ params: [String: OrbitL10n.Argument] = [:]) -> String {
        OrbitL10n(.en).t(key, params)
    }

    // MARK: - Work overview

    /// The shape a cell carries beside its label, so lanes can be told apart without colour.
    public enum Glyph: String, Sendable {
        case disc, triangle, square, hourglass, check, cross, slash, spinner, branch
    }

    /// One count on the Work overview card.
    public struct OverviewCell: Equatable, Sendable, Identifiable {
        public let key: String
        public let label: String
        public let value: Int
        public let footnote: String
        public let glyph: Glyph
        public var id: String { key }
    }

    /// Whether the server reported the integration lanes — which decides the card's shape.
    public static func reportsIntegrationLanes(_ b: ProjectPanoramaBuckets) -> Bool {
        b.integrating != nil && b.onIntegrationLine != nil && b.onUpstream != nil
    }

    /// What Ready's footnote says on a project nobody has started (mock board3 ②): its ready tasks
    /// start when the owner starts the project and not before, so "can start now" would be the one
    /// untrue thing about them.
    public static var readyUntilStarted: String { OrbitL10n(.en).t(OrbitL10n.Projects.projectReadyUntilStarted) }
    public static var readyWhilePaused: String { OrbitL10n(.en).t(OrbitL10n.Projects.projectReadyWhilePaused) }

    /// The cells the card draws, in reading order. A project that integrates splits Done into
    /// Pending landing / On project branch / On main (the branch lane dropped on a `MAIN` line), and draws
    /// the lanes outside that sum only when they are non-zero; one that does not draws the seven
    /// lanes, Done carrying its share of the whole. `started` is whether anybody has started the
    /// project; only `false` changes anything — Ready's footnote. `main` is the project's main branch
    /// by name, which the lanes about it say.
    public static func overviewCells(_ b: ProjectPanoramaBuckets, taskCount: Int,
                                     line: IntegrationLine?, started: Bool? = nil,
                                     paused: Bool = false, manualReadyCount: Int = 0,
                                     main: String = RunSettings.defaultMainBranch,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> [OverviewCell] {
        typealias P = OrbitL10n.Projects
        func w(_ key: String, _ params: [String: OrbitL10n.Argument] = [:]) -> String { l10n.t(key, params) }
        let readyFootnote = started == false ? w(P.projectReadyUntilStarted) : paused ? w(P.projectReadyWhilePaused)
            : b.ready > 0 && manualReadyCount == b.ready ? w(P.projectLaneCanStartManually) : w(P.projectLaneCanStart)
        let running = w(OrbitL10n.Common.running), ready = w(P.projectScopeReady)
        let waiting = w(P.projectAttentionWaiting), awaiting = w(P.projectBucketAwaitingVerification)
        let done = w(OrbitL10n.Common.statusDone), failed = w(OrbitL10n.Common.statusFailed)
        let cancelled = w(OrbitL10n.Common.statusCancelled)
        if reportsIntegrationLanes(b) {
            var lanes: [OverviewCell] = [
                OverviewCell(key: "running", label: running, value: b.running,
                             footnote: w(P.projectLaneInProgress), glyph: .disc),
                OverviewCell(key: "ready", label: ready, value: b.ready,
                             footnote: readyFootnote, glyph: .triangle),
                OverviewCell(key: "blocked", label: waiting, value: b.blocked,
                             footnote: (b.waitingForLanding ?? 0) > 0
                                ? w(P.projectLaneWaitingLanding, ["count": .number(b.waitingForLanding ?? 0)])
                                : w(P.projectLaneWaitingDependencies),
                             glyph: .square),
                OverviewCell(key: "integrating", label: w(P.projectGroupPendingLanding), value: b.integrating ?? 0,
                             footnote: w(P.projectLaneNoReceipt), glyph: .hourglass),
            ]
            if line != .main {
                lanes.append(OverviewCell(key: "onIntegrationLine", label: w(P.projectLaneOnProjectBranch),
                                          value: b.onIntegrationLine ?? 0,
                                          footnote: w(P.projectLaneNotOnMain, ["branch": .text(main)]), glyph: .branch))
            }
            lanes.append(OverviewCell(key: "onUpstream", label: w(P.projectLandedOn, ["branch": .text(main)]),
                                      value: b.onUpstream ?? 0,
                                      footnote: w(P.projectLaneLandedOn, ["branch": .text(main)]), glyph: .check))
            let extras = [
                OverviewCell(key: "doneNotIntegrated", label: done, value: b.doneNotIntegrated ?? 0,
                             footnote: w(P.projectLaneNothingToLand), glyph: .check),
                OverviewCell(key: "awaitingVerification", label: awaiting,
                             value: b.awaitingVerification, footnote: w(P.projectLaneVerifier),
                             glyph: .hourglass),
                OverviewCell(key: "failed", label: failed, value: b.failed,
                             footnote: w(P.projectLaneContinuation), glyph: .cross),
                OverviewCell(key: "cancelled", label: cancelled, value: b.cancelled,
                             footnote: w(P.projectLaneClosed), glyph: .slash),
            ].filter { $0.value > 0 }
            return lanes + extras
        }
        let complete = taskCount > 0
            ? w(P.projectPercentComplete, ["percent": .number(Int((Double(b.done) / Double(taskCount) * 100).rounded()))])
            : w(P.projectLaneNoTasks)
        return [
            OverviewCell(key: "running", label: running, value: b.running,
                         footnote: w(P.projectLaneInProgress), glyph: .disc),
            OverviewCell(key: "ready", label: ready, value: b.ready,
                         footnote: readyFootnote, glyph: .triangle),
            OverviewCell(key: "blocked", label: waiting, value: b.blocked,
                         footnote: w(P.projectLaneWaitingDependencies), glyph: .square),
            OverviewCell(key: "awaitingVerification", label: awaiting,
                         value: b.awaitingVerification, footnote: w(P.projectLaneVerifier),
                         glyph: .hourglass),
            OverviewCell(key: "done", label: done, value: b.done, footnote: complete, glyph: .check),
            OverviewCell(key: "failed", label: failed, value: b.failed,
                         footnote: w(P.projectLaneContinuation), glyph: .cross),
            OverviewCell(key: "cancelled", label: cancelled, value: b.cancelled,
                         footnote: w(P.projectLaneClosed), glyph: .slash),
        ]
    }

    /// One count on the status line: the lane it reads, and what the line says for it.
    public struct StatusCount: Equatable, Sendable, Identifiable {
        public let cell: OverviewCell
        /// "4 ready", "2 on main" — or "4 ready · starts when you start".
        public let text: String
        public var id: String { cell.key }
    }

    /// The overview as one line (web's `project-status-line`): the task count, then every lane that
    /// holds something, in the lanes' order, each as its count and its own word lowercased. Ready
    /// work that waits on the owner's start, or on a pause, says so in the line: a bare "4 ready"
    /// would read as work about to run.
    public struct StatusLine: Equatable, Sendable {
        /// "9 tasks", or "No tasks yet" with no counts after it.
        public let total: String
        public let counts: [StatusCount]
    }

    public static var noTasksYet: String { OrbitL10n(.en).t(OrbitL10n.Projects.projectNoTasksYet) }

    public static func statusLine(_ cells: [OverviewCell], taskCount: Int, started: Bool?,
                                  paused: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> StatusLine {
        guard taskCount > 0 else { return StatusLine(total: l10n.t(OrbitL10n.Projects.projectNoTasksYet), counts: []) }
        let held = started == false || paused
        let counts = cells.filter { $0.value > 0 }.map { cell in
            let text = l10n.t(OrbitL10n.Projects.projectTallyCount,
                              ["count": .number(cell.value), "label": .text(cell.label.lowercased())])
            return StatusCount(cell: cell, text: cell.key == "ready" && held ? "\(text) · \(cell.footnote)" : text)
        }
        return StatusLine(total: l10n.t(OrbitL10n.Projects.projectTaskCount, ["count": .number(taskCount)]),
                          counts: counts)
    }

    // MARK: - Work overview: the landing in flight

    /// §7.2 V6's read-time liveness of an integration claim, as the server derives it (`liveness`).
    public enum LandingLivenessWord: String, Equatable, Sendable {
        case live = "LIVE"
        case quiet = "QUIET"
        case silent = "SILENT"
        case leaseExpired = "LEASE_EXPIRED"
        case legacy = "LEGACY"
    }

    /// What a head draws from §7.2 V6 when the server sends it: the current step's own clock
    /// against its budget (the head's main number, "2m 40s of 60m"), the clauses that follow the
    /// state in the head's one line, and whether the local clock may advance between reads — only
    /// LIVE and QUIET, and only while the read itself is fresh. Web: `LandingLiveness`.
    public struct LandingLiveness: Equatable, Sendable {
        /// The right slot's number: the step's clock, with its budget while a check is in flight.
        public let clock: String
        /// The facts after the state word, in the order the board draws them.
        public let clauses: [String]
        /// Whether the local clock runs: LIVE / QUIET on a read no older than 90 s.
        public let ticking: Bool

        public init(clock: String, clauses: [String], ticking: Bool) {
            self.clock = clock
            self.clauses = clauses
            self.ticking = ticking
        }
    }

    /// The landing in flight, in the words the card's live line uses — the one row that says what
    /// the platform itself is doing while a project's numbers stand still.
    ///
    /// The card needed it because its own counts cannot say it: a landing holds no task session, so
    /// `Running` is 0 through the four minutes it takes, and the only non-zero cell is `Integrating`
    /// whose footnote is a term of art. The owner read exactly that page on 2026-09-25 and concluded
    /// the project had stopped.
    public struct LandingLine: Equatable, Sendable {
        public let word: String
        /// The task being landed, "N jobs" (with how many timed out) when more than one is in
        /// flight, or nil when the job names no single task (a promotion, a merge check) — the row
        /// then draws its word and state alone.
        public let what: String?
        /// Whether the job is running, as opposed to still waiting its
        /// turn. What the ring's spin and the two brand-blue words are drawn from; the `state` word
        /// is what carries the same fact to a reader who cannot use motion.
        public let running: Bool
        /// The reported job phase, "queued", or "Timed out".
        public let state: String
        /// "1m 20s" (see `landingClock`), or a timed-out job's silence in whole minutes, "110m".
        public let clock: String
        public let clockLabel: String
        /// When the line was last updated — or, for a timed-out job, its limit ("limit 10m").
        public let updated: String?
        /// "2m 24s" — what the job waited for a runner before the claim, or nil when it never waited,
        /// the read does not say, or it has not been claimed at all (a queued job's whole clock is
        /// that wait, which `clockLabel` says).
        public let wait: String?
        /// The server judged the job's runner silent past its limit: the row says so in the warning
        /// ink, with a triangle where the ring was, and nothing spins.
        public let timedOut: Bool
        /// §7.2 V6's facts, once the server sends them; nil from a server that predates them, whose
        /// line is then worded exactly as it was before they existed.
        public let liveness: LandingLiveness?

        public init(what: String?, running: Bool, state: String, clock: String, word: String = "Integration",
                    clockLabel: String = "Elapsed", updated: String? = nil, wait: String? = nil,
                    timedOut: Bool = false, liveness: LandingLiveness? = nil) {
            self.word = word
            self.what = what
            self.running = running
            self.state = state
            self.clock = clock
            self.clockLabel = clockLabel
            self.updated = updated
            self.wait = wait
            self.timedOut = timedOut
            self.liveness = liveness
        }

        /// The head's two slots (`landingHead`), from this line's own facts.
        public var head: LandingHead { head(OrbitL10n(.en)) }

        /// The same, its own words in `l10n`'s language: pass the language the line was read in.
        public func head(_ l10n: OrbitL10n) -> LandingHead {
            ProjectPage.landingHead(state: state, timedOut: timedOut, clockLabel: clockLabel,
                                    clock: clock, wait: wait, updated: updated, liveness: liveness, l10n: l10n)
        }
    }

    /// The two slots under a card's head title, as the merge check card and the landing card draw
    /// them (owner decision 2026-10-11, board docs/mocks/project-merge-check-row): the row that
    /// becomes the timeline's "Merged into main" line, so the same object keeps its shape from the
    /// check to the merge. `right` is the live number the row is watched by — the elapsed clock —
    /// and `detail` is the one line under the title, which is where the state word went: it used to
    /// sit in the head's far corner, where the clock now is.
    public struct LandingHead: Equatable, Sendable {
        /// The title row's right slot: the job's clock, or the state word for a job that has no
        /// clock left that moves (the server judged its runner silent).
        public let right: String
        /// Whether that slot is a clock — drawn in tabular digits, in the live ink.
        public let isClock: Bool
        /// The line under the title: the state, what the job waited for a runner before its clock
        /// began, and where the reports stand — "checking · waited 1m 20s · updated just now".
        public let detail: String

        /// A head a view composes itself — the landing page's status card, whose two slots come
        /// from `LandingPageCopy.attemptCard` rather than from a project integration row.
        public init(right: String, isClock: Bool, detail: String) {
            self.right = right
            self.isClock = isClock
            self.detail = detail
        }
    }
    public struct LandingJobLine: Equatable, Sendable, Identifiable {
        public let jobId: String
        /// The task a press on the row opens; nil for a promotion or a merge check, whose row opens
        /// nothing.
        public let taskId: String?
        public let line: LandingLine
        /// Under a timed-out job, who took it, when, where it stopped and whether a push was
        /// recorded; under a retried one, its generation and who asked. Nil otherwise.
        public let detail: String?
        /// Whether to offer Retry: the server's `retryable`, never inferred from `timedOut`.
        public let retryable: Bool
        /// The landing session this job belongs to (§2.9), or nil where the server named none.
        public let landingSessionId: String?
        /// A round of merging into main: its row carries the word and no "Open landing ›" — the
        /// merge card is that round's way in.
        public let mergeJob: Bool
        /// Whether to offer "Land without the check": the server's `skippable`.
        public let skippable: Bool
        /// Where a skip of this job's check stands: the server's `skipCheck`.
        public let skipCheck: String?
        public var id: String { jobId }

        public init(jobId: String, taskId: String?, line: LandingLine, detail: String?,
                    retryable: Bool, landingSessionId: String? = nil, mergeJob: Bool = false,
                    skippable: Bool = false, skipCheck: String? = nil) {
            self.jobId = jobId
            self.taskId = taskId
            self.line = line
            self.detail = detail
            self.retryable = retryable
            self.landingSessionId = landingSessionId
            self.mergeJob = mergeJob
            self.skippable = skippable
            self.skipCheck = skipCheck
        }
    }

    // The job list's words, held to the web's by `ProjectPageSectionsCopyParityTests`.
    // Each is the catalog's English; `Words` says them in the reader's language.
    public static var landingTimedOut: String { english(P.projectLandingTimedOut) }
    public static var landingNoReportFor: String { english(P.projectLandingNoReportForLabel) }
    public static var landingRetry: String { english(OrbitL10n.Common.retry) }
    public static var landingRetryFailed: String { english(P.projectLandingRetryFailed) }
    public static var landingNoPushRecorded: String { english(P.projectLandingNoPush) }
    public static var landingMayHaveBeenPushed: String { english(P.projectLandingMayHavePushed) }
    public static var landingRetriedByOwner: String { english(P.projectLandingRetriedByYou) }
    public static var landingRetriedByCoordinator: String { english(P.projectLandingRetriedByCoordinator) }
    /// The owner's skip of a landing still in flight (§2.4 J-S5), in the web's `LANDING_WORDS`
    /// (`SKIP_CHECK_*`): the press, its question and two answers, its refusal, the reason it
    /// records, and the two notes that say where a skip stands in the place of "Nothing to do".
    public static var landingSkipCheck: String { english(P.projectLandingSkipCheck) }
    public static var landingSkipCheckConfirm: String { english(P.projectLandingSkipCheckConfirm) }
    public static var landingSkipCheckGo: String { english(P.projectLandingSkipCheckGo) }
    public static var landingSkipCheckCancel: String { english(P.projectLandingSkipCheckCancel) }
    public static var landingSkipCheckFailed: String { english(P.projectLandingSkipCheckFailed) }
    /// Sent to the server as the skip's recorded reason, so it stays English.
    public static let landingSkipCheckReason = "The owner chose to land this without waiting for the landing check."
    public static var landingSkipCheckStopping: String { english(P.projectLandingSkipCheckStopping) }
    public static var landingSkipCheckSkipped: String { english(P.projectLandingSkipCheckSkipped) }
    /// The card's own three: the branch the work lands on ("onto project/…"), the sentence that
    /// takes the reader off the hook while it lands, and the way into the jobs from the card that
    /// also offers Retry.
    public static let landingOnto = "onto"
    public static let landingNothingToDo = "Nothing to do — it lands on its own."
    public static let landingAllJobs = "All jobs"
    /// "waited 1m 20s" — the wait as a clause of the head's one line rather than a field label: the
    /// row's old `Waited` was a column heading, and this is a sentence.
    public static let landingWaited = "waited"
    /// §7.2 V6's words (board docs/mocks/landing-session/v4, 05): held to the web's
    /// `LANDING_LIVENESS_WORDS` by `ProjectPageSectionsCopyParityTests`. The clauses the head draws
    /// are whole catalog sentences (`projectLiveness*`), in the reader's language; these English
    /// fragments are only what the two clients' word lists are compared by.
    public static let landingOutput = "Output"
    public static let landingNoOutputFor = "No output for"
    public static let landingWithinIts = "within its"
    public static let landingBudget = "budget"
    public static let landingNoWordFromRunner = "No word from runner"
    public static let landingNoWordFromTheRunner = "No word from the runner"
    public static let landingReportsOnlyBetweenSteps = "Reports only between steps"
    public static let landingClaim = "claim"
    public static let landingRound = "round"
    public static let landingOf = "of"
    public static let landingTakenOver = "Taken over"
    public static let landingFirstStarted = "first started"
    public static let landingUsually = "usually"
    /// The state word of a claimed job waiting for its runner's local lock: it has not started its
    /// work, so it is not fetching and has no output to be quiet about. Web: `LANDING_LIVENESS_WORDS.WAITING`.
    public static var landingWaiting: String { english(P.projectLandingWaiting) }

    /// The server's sentence about a claimed job waiting for its runner's local lock, naming the job
    /// holding it — or nil for any other job. A SILENT runner keeps its own words. Web: `localLockWait`.
    private static func localLockWait(running: Bool, liveness: String?,
                                      blockingReason: LandTaskBlockingReason?) -> String? {
        guard running, liveness != "SILENT", liveness != "LEASE_EXPIRED",
              let blockingReason, blockingReason.code == "WAITING_LOCAL_LOCK" else { return nil }
        return blockingReason.summary
    }
    /// The most rounds one claim of a `LAND_TASK` can run: the M of "round N of M" (§7.2 V6). The
    /// first round plus up to two refetches when the push loses a race (contract J5, appendix A-Q5;
    /// runner-go `integrate.go` `integrationRefetchRounds + 1`). Web: `LAND_TASK_ROUNDS_PER_CLAIM`.
    public static let landTaskRoundsPerClaim = 3

    /// "round 2 of 3" for a task's landing, "round 1" for a merge check or a merge into main (web
    /// `landingRoundClause`): the M is the kind's own most rounds per claim, never the check's
    /// count, and a kind with one round — or one this client does not know — names no M.
    public static func landingRoundClause(_ round: Int, kind: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if kind == "LAND_TASK" {
            return l10n.t(P.projectLivenessRoundOf, ["round": .number(round), "total": .number(landTaskRoundsPerClaim)])
        }
        return l10n.t(P.projectLivenessRound, ["round": .number(round)])
    }

    public static var integrationJobWords: [String: String] { integrationJobWords(RunSettings.defaultMainBranch) }
    public static var integrationPhaseWords: [String: String] { integrationPhaseWords(RunSettings.defaultMainBranch) }

    /// The two above for a project whose main branch is `main` by name — web's `jobWords` and
    /// `jobPhases`: a merge names the branch it goes into, and the sync takes that branch in.
    public static func integrationJobWords(_ main: String, l10n: OrbitL10n = OrbitL10n(.en)) -> [String: String] {
        [
            "LAND_TASK": l10n.t(OrbitL10n.Sessions.projectJobLanding),
            "CHECK_PROMOTION": l10n.t(P.projectJobMergeCheck),
            "LAND_PROMOTION": l10n.t(P.projectJobMergeTo, ["branch": .text(main)]),
            "PREPARE_CANDIDATE": l10n.t(OrbitL10n.Sessions.projectJobPreparing),
            "LANDING_STEP_SHELL": l10n.t(OrbitL10n.Sessions.projectJobVerifying),
            "LAND_CANDIDATE": l10n.t(OrbitL10n.Sessions.projectJobLandingTo, ["branch": .text(main)]),
        ]
    }
    public static func integrationPhaseWords(_ main: String, l10n: OrbitL10n = OrbitL10n(.en)) -> [String: String] {
        [
            "FETCH": l10n.t(OrbitL10n.Sessions.projectPhaseFetching),
            "MAIN_SYNC": l10n.t(OrbitL10n.Sessions.projectPhaseSyncing, ["branch": .text(main)]),
            "REBASE": l10n.t(OrbitL10n.Sessions.projectPhaseRebasing),
            "MERGE": l10n.t(OrbitL10n.Sessions.projectPhaseMerging),
            "CHECK": l10n.t(OrbitL10n.Sessions.projectPhaseChecking),
            "VERIFY": l10n.t(P.projectPhaseVerifying),
            "PUSH": l10n.t(OrbitL10n.Sessions.projectPhasePushing),
        ]
    }

    /// The state word for a job whose runner has stopped reporting — web's `LANDING_NO_REPORT`.
    ///
    /// A fact about the REPORTS and nothing else: the runner is silent, which is not "this job is
    /// broken" and is not "this job timed out". A timeout is the job's own verdict, and the only
    /// thing that ever words one is the server's `blockingReason` (`LandTaskStatus` prints it).
    public static var landingNoReport: String { english(P.projectLandingNoReport) }
    /// The same fact with its age, for the row's right-hand slot.
    public static func landingNoReportFor(_ minutes: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(P.projectLandingNoReportFor, ["count": .number(minutes)])
    }
    /// And for a job claimed whose runner has never reported at all.
    public static var landingNoReportYet: String { english(P.projectLandingNoReportYet) }

    /// "1m 20s" — the landing clock, minutes and seconds ALWAYS, at every length.
    ///
    /// Not `RelativeTime.span`, deliberately, and the difference is the point: that one rounds to
    /// the largest unit it needs, so a landing two minutes in reads "2m" and then "2m" again a
    /// minute later. This number is watched while it moves — it is what says the four minutes are
    /// passing rather than stalled — so the seconds are the part that has to be there. Minutes are
    /// not folded into hours either: a wait is read here in the unit it started in, and "65m 0s"
    /// says "over an hour" as honestly as "1h 5m" does.
    public static func landingClock(_ seconds: TimeInterval, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let whole = Int(Swift.max(0, seconds))
        return l10n.t(P.projectClock, ["minutes": .number(whole / 60), "seconds": .number(whole % 60)])
    }

    /// The name slot when more than one job is in flight: "2 jobs", or "2 jobs · 1 timed out".
    public static func landingJobsCount(_ jobs: Int, timedOut: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        timedOut > 0 ? l10n.t(P.projectLandingJobsTimedOut, ["count": .number(jobs), "timedOut": .number(timedOut)])
            : l10n.t(P.projectLandingJobs, ["count": .number(jobs)])
    }

    /// A timed-out job's limit, in minutes rounded as the web's `Math.round` rounds them: "limit 10m".
    public static func landingLimit(_ seconds: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(P.projectLandingLimit, ["count": .number(Int((Double(seconds) / 60).rounded()))])
    }

    /// The job list's title: "1 job in flight", "2 jobs in flight".
    public static func landingJobsTitle(_ jobs: Int) -> String {
        "\(jobs) \(jobs == 1 ? "job" : "jobs") in flight"
    }

    /// "20:07" — a local 24-hour clock time, as the job list says when a runner took a job and when
    /// a retry was asked for.
    public static func landingClockTime(_ date: Date, timeZone: TimeZone = .current) -> String {
        clockTimes.string(from: date, timeZone: timeZone)
    }

    /// The line, or nil when nothing is landing — which is what removes the row from the card.
    ///
    /// `inFlight` is the server's answer to "is anything in flight", so the whole row is drawn from
    /// it rather than from the two counts: the counts and the job they count are read together, and
    /// a row that appeared on a count while having no job to describe would have to invent one.
    ///
    /// The name slot takes the job's task, or the COUNT when there is more than one: "Landing 2
    /// jobs" says what a single task's title would have pretended to — that this is the oldest of
    /// several, not the only thing the queue is doing — and it says how many of them timed out.
    ///
    /// A server that lists its jobs (`inFlightJobs`) judges a silent runner itself, so the row no
    /// longer guesses from the heartbeat's age: "Update unavailable" is then only this app being
    /// unable to read the server, which outranks what the last read said, and a job the server
    /// judged timed out says so — how long nothing was heard, against its limit. An older server
    /// leaves the reading of the reports here, from the runner's heartbeat: a claimed job whose
    /// runner has gone quiet reads "No report" for as long as it stays quiet — never "timed out",
    /// which is the job's own verdict to give and arrives as the server's `blockingReason`.
    ///
    /// A merge and a sync name the project's main branch, which the view carries (`upstreamRef`).
    public static func landingLine(_ view: ProjectIntegrationView, now: Date = Date(),
                                   updatedAt: Date? = nil, refreshFailed: Bool = false,
                                   l10n: OrbitL10n = OrbitL10n(.en)) -> LandingLine? {
        guard let inFlight = view.inFlight else { return nil }
        let running = inFlight.state == "RUNNING"
        let jobs = view.integratingCount + view.queuedCount
        let listed = view.inFlightJobs
        let timedOutJobs = listed?.filter(\.timedOut).count ?? 0
        let heartbeatAt = inFlight.heartbeatAt.flatMap(RelativeTime.parse)
        // A claimed job whose runner has gone quiet: no report at all, or none since the claim lease
        // the server itself uses. Read only where the server hands over no verdict of its own (a
        // server that does not list its jobs) — one that lists them judges the timeouts, and this
        // row takes that word instead.
        // Only where the server hands over no liveness of its own: a server that sends it has
        // already judged the claim, and LEGACY's quiet is the protocol, not a stall.
        let silent = inFlight.liveness == nil && listed == nil && running
            && (heartbeatAt.map { now.timeIntervalSince($0) > 600 } ?? true)
        let unavailable = cannotRead(now: now, updatedAt: updatedAt, refreshFailed: refreshFailed)
        let main = RunSettings.mainBranchName(view.upstreamRef)
        let word = integrationJobWords(main, l10n: l10n)[inFlight.kind ?? ""]
            ?? l10n.t(OrbitL10n.Sessions.projectJobIntegration)
        // A merge lands no single task (§2.9): a task title on the row would attribute the round to
        // work it never touched, whatever a server puts in `taskTitle`.
        let mergeJob = ProjectMergeCard.mergeJobKinds.contains(inFlight.kind ?? "")
        let what = jobs > 1 ? landingJobsCount(jobs, timedOut: timedOutJobs, l10n: l10n)
            : mergeJob ? nil : inFlight.taskTitle
        // What the job waited for a runner before it was claimed — the row's own `inFlight` carries
        // it, and only a CLAIMED job has one to show: a queued job's whole clock is that wait.
        let wait = running ? waitLine(inFlight.waitMs, l10n: l10n) : nil
        if !unavailable, let lead = listed?.first, lead.timedOut {
            return timedOutLine(lead, word: word, what: what, now: now, wait: wait, l10n: l10n)
        }
        return liveLine(word: word, what: what, running: running, phase: inFlight.phase,
                        startedAt: inFlight.startedAt, heartbeatAt: inFlight.heartbeatAt, now: now,
                        updatedAt: updatedAt, unavailable: unavailable, main: main, silent: silent,
                        wait: wait, runner: inFlight.runner, kind: inFlight.kind, claim: inFlight.claim,
                        round: inFlight.round, check: inFlight.check, stepStartedAt: inFlight.stepStartedAt,
                        outputMovedAt: inFlight.outputMovedAt, typicalMs: inFlight.typicalMs,
                        livenessWord: inFlight.liveness,
                        firstStartedAt: firstStartedAt(view, jobId: inFlight.jobId),
                        blockingReason: inFlight.blockingReason,
                        heldOnPullRequest: inFlight.state == "PULL_REQUEST", l10n: l10n)
    }

    /// When the attempt behind a job FIRST started: the `landTask` row's own `startedAt` is the
    /// column a claim leaves alone across a takeover (`started_at = COALESCE(started_at, now())`),
    /// while the integration line's `startedAt` is the claim now holding it. That is the fact
    /// "Taken over 17:31 · first started 17:03" needs, and it exists only for a job that lands a
    /// task — a promotion and a merge check have no landTask row. Web: `firstStartedAt`.
    private static func firstStartedAt(_ view: ProjectIntegrationView, jobId: String?) -> String? {
        guard let jobId else { return nil }
        for task in view.landTasks where task.landTask?.jobId == jobId {
            return task.landTask?.startedAt
        }
        return nil
    }

    /// The head's two slots, composed from the facts the landing line already counted — the same
    /// words in the same order on both clients (`landingWaited` is the only new word).
    ///
    /// A timed-out job has no clock that moves, so its right slot says so instead, and its line is
    /// the silence measured against the limit it went past: "No report for 110m · limit 10m". An
    /// older server's "No report" is that same fact said once, so the line is its own "No report for
    /// 5m" and never "No report · No report for 5m". Everything else is the state word, the wait
    /// when there was one, and the freshness — "checking · waited 1m 20s · updated just now" — with
    /// the freshness's own capital folded away, because the line reads as one sentence.
    public static func landingHead(state: String, timedOut: Bool, clockLabel: String, clock: String,
                                   wait: String?, updated: String?,
                                   liveness: LandingLiveness? = nil,
                                   l10n: OrbitL10n = OrbitL10n(.en)) -> LandingHead {
        if timedOut {
            let silence = "\(clockLabel) \(clock)"  // "No report for 110m"
            return LandingHead(right: state, isClock: false,
                               detail: [silence, updated].compactMap { $0 }.joined(separator: " · "))
        }
        // The V6 head: the step's clock against its budget at the right, and the state plus the
        // facts the server derived in one line. A server that sends none takes the shape below,
        // word for word.
        if let liveness {
            return LandingHead(right: liveness.clock, isClock: true,
                               detail: ([state] + liveness.clauses).joined(separator: " · "))
        }
        if state == l10n.t(P.projectLandingNoReport) || state == landingNoReport {
            return LandingHead(right: clock, isClock: true, detail: updated ?? state)
        }
        var parts = [state]
        if let wait { parts.append(l10n.t(P.projectLandingWaited, ["duration": .text(wait)])) }
        if let updated { parts.append(lowercasingFirst(updated)) }
        return LandingHead(right: clock, isClock: true, detail: parts.joined(separator: " · "))
    }

    /// "Updated 2m ago" as the clause it is mid-line: "updated 2m ago".
    private static func lowercasingFirst(_ text: String) -> String {
        guard let first = text.first else { return text }
        return first.lowercased() + text.dropFirst()
    }

    /// What a job waited for a runner before its clock began, from the server's own measurement:
    /// nil when it never waited, the server does not say, or nothing was waited for.
    private static func waitLine(_ waitMs: Int?, l10n: OrbitL10n) -> String? {
        waitMs.flatMap { $0 > 0 ? landingClock(Double($0) / 1000, l10n: l10n) : nil }
    }

    /// Every job in flight, one line each in `inFlightJobs`' order; none from a server that does not
    /// list them. Each is the landing row's own rendering of that job, its task's title in the name
    /// slot (never a count), on the row's terms: the app unable to read the server first, then the
    /// server's judgement that the runner went silent, then the job's own clock.
    public static func landingJobLines(_ view: ProjectIntegrationView, now: Date = Date(),
                                       updatedAt: Date? = nil, refreshFailed: Bool = false,
                                       l10n: OrbitL10n = OrbitL10n(.en)) -> [LandingJobLine] {
        let unavailable = cannotRead(now: now, updatedAt: updatedAt, refreshFailed: refreshFailed)
        let main = RunSettings.mainBranchName(view.upstreamRef)
        return (view.inFlightJobs ?? []).map { job in
            let word = integrationJobWords(main, l10n: l10n)[job.kind] ?? l10n.t(OrbitL10n.Sessions.projectJobIntegration)
            let mergeJob = ProjectMergeCard.mergeJobKinds.contains(job.kind)
            let what = mergeJob ? nil : job.taskTitle
            let line = job.timedOut && !unavailable
                ? timedOutLine(job, word: word, what: what, now: now, l10n: l10n)
                : liveLine(word: word, what: what, running: job.state == "RUNNING", phase: job.phase,
                           startedAt: job.startedAt, heartbeatAt: job.heartbeatAt, now: now,
                           updatedAt: updatedAt, unavailable: unavailable, main: main,
                           runner: job.runnerName, kind: job.kind, claim: job.claim, round: job.round,
                           check: job.check, stepStartedAt: job.stepStartedAt, outputMovedAt: job.outputMovedAt,
                           typicalMs: job.typicalMs, livenessWord: job.liveness,
                           firstStartedAt: firstStartedAt(view, jobId: job.jobId),
                           blockingReason: job.blockingReason,
                           heldOnPullRequest: job.state == "PULL_REQUEST", l10n: l10n)
            return LandingJobLine(
                jobId: job.jobId, taskId: job.taskId, line: line,
                detail: landingJobDetail(job, main: main, l10n: l10n), retryable: job.retryable,
                landingSessionId: job.landingSessionId,
                mergeJob: ProjectMergeCard.mergeJobKinds.contains(job.kind),
                skippable: job.skippable, skipCheck: job.skipCheck)
        }
    }

    /// Whether this app has lost the server: its last read failed, or is more than 90 s old.
    private static func cannotRead(now: Date, updatedAt: Date?, refreshFailed: Bool) -> Bool {
        refreshFailed || updatedAt.map { now.timeIntervalSince($0) > 90 } == true
    }

    /// §7.2 V6's head facts, or nil for a server that does not send them (or a claim the server
    /// gave no liveness: a queued job, and LEASE_EXPIRED, which the timed-out line words). Web:
    /// `landingLiveness`.
    ///
    /// The main number is the CURRENT STEP's own clock — from `stepStartedAt`, not the claim —
    /// against the check's budget: "2m 40s of 60m". The local clock runs only for LIVE and QUIET
    /// on a read no older than 90 s; SILENT freezes it at the runner's last word, and LEGACY at
    /// the read it came with. Nothing here infers a timeout: LEASE_EXPIRED is the server's word
    /// and the timed-out line draws it.
    private static func landingLiveness(liveness: String?, running: Bool, startedAt: String,
                                        heartbeatAt: String?, kind: String?, claim: Int?, round: Int?,
                                        check: ProjectIntegrationCheck?, stepStartedAt: String?,
                                        outputMovedAt: String?, typicalMs: Int?, runner: String?,
                                        firstStartedAt: String?, now: Date, updatedAt: Date?,
                                        lockWait: String? = nil, l10n: OrbitL10n) -> LandingLiveness? {
        guard let liveness, liveness != "LEASE_EXPIRED", running else { return nil }
        let stepStart = RelativeTime.parse(stepStartedAt ?? startedAt)
        let heartbeat = heartbeatAt.flatMap(RelativeTime.parse)
        let outputMoved = outputMovedAt.flatMap(RelativeTime.parse)
        let fresh = updatedAt.map { now.timeIntervalSince($0) <= 90 } ?? true
        let ticking = (liveness == "LIVE" || liveness == "QUIET") && fresh
        // The clock a reader watches: the local second only for LIVE and QUIET on a fresh read;
        // the runner's last word while it is silent; the read itself for a legacy claim, whose
        // runner reports only between steps and whose silence is not to be inferred.
        let elapsedAt: Date
        if ticking {
            elapsedAt = now
        } else if liveness == "SILENT" {
            elapsedAt = heartbeat ?? stepStart ?? now
        } else {
            elapsedAt = updatedAt ?? now
        }
        let stepClock = landingClock(stepStart.map { elapsedAt.timeIntervalSince($0) } ?? 0, l10n: l10n)
        let budget = check.map { Int((Double($0.budgetSeconds) / 60).rounded()) }
        func minutes(_ at: Date) -> Int { max(0, Int(now.timeIntervalSince(at)) / 60) }
        // The liveness sentence leads the line, right after the step word: the narrow cards (the
        // sessions page's Landing card, the 360 dp Android card) elide everything past it, and the
        // board says the liveness there — "checking · output 1s ago" (v4 04 and 07). The claim,
        // round and the usual duration follow it and are read in full on the wider rows.
        var clauses: [String] = []
        // A job waiting for its runner's local lock has not started: what holds it leads the line,
        // and the step's clock is the wait's.
        if let lockWait {
            clauses.append(lockWait)
        } else if liveness == "LIVE" {
            if let outputMoved {
                clauses.append(l10n.t(P.projectLivenessOutput,
                                      ["count": .number(max(0, Int(now.timeIntervalSince(outputMoved).rounded())))]))
            }
        } else if liveness == "QUIET" {
            if let outputMoved {
                clauses.append(l10n.t(P.projectLivenessNoOutput, ["count": .number(minutes(outputMoved))]))
            }
            if let budget { clauses.append(l10n.t(P.projectLivenessBudget, ["count": .number(budget)])) }
        } else if liveness == "SILENT" {
            let since = heartbeat ?? stepStart ?? now
            if let runner, !runner.isEmpty {
                clauses.append(l10n.t(P.projectLivenessNoWordFrom,
                                      ["runner": .text(runner), "count": .number(minutes(since))]))
            } else {
                clauses.append(l10n.t(P.projectLivenessNoWord, ["count": .number(minutes(since))]))
            }
        } else if liveness == "LEGACY" {
            clauses.append(l10n.t(P.projectLivenessLegacy))
        }
        if check?.name == "MERGE_CHECK", let typicalMs {
            clauses.append(l10n.t(P.projectLivenessUsually,
                                  ["count": .number(Int((Double(typicalMs) / 60_000).rounded()))]))
        }
        if let claim, claim >= 1 {
            clauses.append(l10n.t(P.projectLivenessClaim, ["claim": .number(claim)]))
            if let round { clauses.append(landingRoundClause(round, kind: kind, l10n: l10n)) }
        }
        if let claim, claim > 1, let claimedAt = RelativeTime.parse(startedAt) {
            if let first = firstStartedAt.flatMap(RelativeTime.parse) {
                clauses.append(l10n.t(P.projectLivenessTakenOverFirst,
                                      ["time": .text(landingClockTime(claimedAt)), "first": .text(landingClockTime(first))]))
            } else {
                clauses.append(l10n.t(P.projectLivenessTakenOver, ["time": .text(landingClockTime(claimedAt))]))
            }
        }
        return LandingLiveness(
            clock: budget.map { l10n.t(P.projectLivenessClockOf, ["clock": .text(stepClock), "count": .number($0)]) }
                ?? stepClock,
            clauses: clauses, ticking: ticking)
    }

    /// A job running or waiting its turn, as the row draws it. `unavailable` freezes the clock at the
    /// last update the app had and stops the row claiming activity; `silent` freezes it at the last
    /// REPORT instead — the same freeze, reached from the runner's silence rather than this app's read.
    /// `main` is the project's main branch by name, which a sync names.
    private static func liveLine(word: String, what: String?, running: Bool, phase: String?,
                                 startedAt: String, heartbeatAt: String?, now: Date, updatedAt: Date?,
                                 unavailable: Bool, main: String, silent: Bool = false,
                                 wait: String? = nil, runner: String? = nil, kind: String? = nil, claim: Int? = nil,
                                 round: Int? = nil, check: ProjectIntegrationCheck? = nil,
                                 stepStartedAt: String? = nil, outputMovedAt: String? = nil,
                                 typicalMs: Int? = nil, livenessWord: String? = nil,
                                 firstStartedAt: String? = nil,
                                 blockingReason: LandTaskBlockingReason? = nil,
                                 heldOnPullRequest: Bool = false, l10n: OrbitL10n) -> LandingLine {
        let lockWait = localLockWait(running: running, liveness: livenessWord, blockingReason: blockingReason)
        // A queued job's heartbeat and phase can be an earlier claim's: only a running job's count.
        let reported = heartbeatAt.flatMap(RelativeTime.parse)
        let lastUpdate = running ? (reported ?? updatedAt) : updatedAt
        let elapsedAt = unavailable || silent ? min(now, lastUpdate ?? now) : now
        let age = lastUpdate.map { Int(max(0, now.timeIntervalSince($0)) / 60) }
        // An instant this clock cannot read is no elapsed time rather than a wrong one: the row
        // stays up and counts from zero, which is the one thing it can still say truthfully.
        let elapsed = RelativeTime.parse(startedAt).map { elapsedAt.timeIntervalSince($0) } ?? 0
        // The right-hand slot says where the reports stand, which is the whole difference between a
        // job that is working and one nobody has heard from: a silent job says that rather than
        // putting a false "Updated" on itself.
        let report: String?
        if silent {
            report = (reported != nil ? age.map { landingNoReportFor($0, l10n: l10n) } : nil)
                ?? l10n.t(P.projectLandingNoReportYet)
        } else {
            report = age.map {
                $0 == 0 ? l10n.t(P.projectLandingUpdatedNow) : l10n.t(P.projectLandingUpdatedAgo, ["count": .number($0)])
            }
        }
        let v6 = unavailable ? nil : landingLiveness(
            liveness: livenessWord, running: running, startedAt: startedAt, heartbeatAt: heartbeatAt,
            kind: kind, claim: claim, round: round, check: check, stepStartedAt: stepStartedAt,
            outputMovedAt: outputMovedAt, typicalMs: typicalMs, runner: runner,
            firstStartedAt: firstStartedAt, now: now, updatedAt: updatedAt, lockWait: lockWait, l10n: l10n)
        return LandingLine(what: what,
                           // A legacy claim's runner reports only between steps, so its quiet is
                           // not a stall: the ring keeps turning and the line says why. SILENT is
                           // the state that stops it.
                           running: running && !unavailable && !silent && livenessWord != "SILENT",
                           state: unavailable ? l10n.t(P.projectLandingUpdateUnavailable)
                               : silent ? l10n.t(P.projectLandingNoReport)
                                   : running && lockWait != nil ? l10n.t(P.projectLandingWaiting)
                                       : running ? (integrationPhaseWords(main, l10n: l10n)[phase ?? ""]
                                                    ?? l10n.t(P.projectLandingRunning))
                                           // Held on its pull request, not queued: GitHub is what it waits for (design §4.2).
                                           : heldOnPullRequest ? l10n.t(P.projectLandingWaitingGitHub)
                                               : l10n.t(P.projectLandingQueuedState),
                           clock: v6?.clock ?? landingClock(elapsed, l10n: l10n), word: word,
                           clockLabel: running ? l10n.t(P.projectLandingElapsed) : l10n.t(P.projectLandingQueuedFor),
                           updated: report, wait: wait, liveness: v6)
    }

    /// A job the server judged timed out: how long its runner has said nothing, in whole minutes,
    /// against the limit it went past — no elapsed clock that only looks like it stopped.
    private static func timedOutLine(_ job: ProjectIntegrationJob, word: String, what: String?,
                                     now: Date, wait: String? = nil, l10n: OrbitL10n) -> LandingLine {
        let silentSince = RelativeTime.parse(job.heartbeatAt ?? job.startedAt)
        let minutes = silentSince.map { max(0, Int(now.timeIntervalSince($0)) / 60) } ?? 0
        return LandingLine(what: what, running: false, state: l10n.t(P.projectLandingTimedOut),
                           clock: l10n.t(P.projectClockMinutes, ["count": .number(minutes)]),
                           word: word, clockLabel: l10n.t(P.projectLandingNoReportForLabel),
                           updated: landingLimit(job.limitSeconds ?? 600, l10n: l10n), wait: wait, timedOut: true)
    }

    /// The line under a job: what a timed-out job's runner did, or which generation a retried job is
    /// and who asked for it. Whether a push may have happened is read off the step it stopped at —
    /// a sync, of `main`, the project's main branch by name.
    private static func landingJobDetail(_ job: ProjectIntegrationJob, main: String, l10n: OrbitL10n) -> String? {
        // An instant the clock cannot read is said to be one, as the web says it, never a wrong time.
        func time(_ iso: String) -> String {
            RelativeTime.parse(iso).map { landingClockTime($0) } ?? "--:--"
        }
        if job.timedOut {
            // A runner with no name is "The runner", as the web's truthiness reads an empty one.
            let step = integrationPhaseWords(main, l10n: l10n)[job.phase ?? ""] ?? l10n.t(P.projectLandingRunning)
            // A merge check never pushes: J12's "may have been pushed" is about a landing's push,
            // and a check that stopped has nothing to say about one.
            let push = job.kind == "CHECK_PROMOTION" ? nil
                : job.phase == "PUSH" || job.phase == "VERIFY" ? l10n.t(P.projectLandingMayHavePushed)
                    : l10n.t(P.projectLandingNoPush)
            var line = job.runnerName.flatMap { $0.isEmpty ? nil : $0 }.map {
                l10n.t(P.projectLandingTookItRunner,
                       ["runner": .text($0), "time": .text(time(job.startedAt)), "step": .text(step)])
            } ?? l10n.t(P.projectLandingTookIt, ["time": .text(time(job.startedAt)), "step": .text(step)])
            if let push { line += " · \(push)" }
            return line
        }
        guard let retriedBy = job.retriedBy else { return nil }
        return l10n.t(retriedBy == "OWNER" ? P.projectLandingGenerationYou : P.projectLandingGenerationCoordinator,
                      ["generation": .number(job.generation), "time": .text(time(job.queuedAt))])
    }

    /// One formatter for every clock time, built once: the job list redraws each second, and an ICU
    /// formatter per row per tick is the cost `RelativeTime` describes. Locked, because the zone it
    /// formats in is set on each call.
    private static let clockTimes = ClockTimes()

    private final class ClockTimes: @unchecked Sendable {
        private let lock = NSLock()
        private let formatter: DateFormatter = {
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_US_POSIX")
            f.dateFormat = "HH:mm"
            return f
        }()

        func string(from date: Date, timeZone: TimeZone) -> String {
            lock.lock()
            defer { lock.unlock() }
            if formatter.timeZone != timeZone { formatter.timeZone = timeZone }
            return formatter.string(from: date)
        }
    }

    // MARK: - The ending, where the progress card was

    /// Whether a project page draws the project's ending where its progress card was: a read that
    /// says DONE and carries the unified projection's counts to tally. The same card, and the same
    /// rule, the coordinator conversation's settled branch keeps — and the browser's sessions page
    /// keeps off its own document read (docs/mocks/project-done-sessions-page, owner decision
    /// 2026-10-10). A read without the counts (an older server, whose projection draws none of these
    /// cards) keeps the progress card, which in that state says its status and nothing else.
    public static func drawsEnding(_ subject: ProjectDoneSubject?) -> Bool {
        guard let subject, subject.status == "DONE" else { return false }
        return subject.counts != nil
    }

    // MARK: - Acceptance criteria

    public enum CriterionMark: Sendable {
        /// A disc: the read says the work has met it.
        case met
        /// A ring: the work has not. Not red — a criterion stated this morning has failed nothing.
        case unmet
        /// A dashed ring: the read did not answer.
        case unanswered
    }

    /// What the read says about one criterion's work, in the card's words.
    public struct CriterionWork: Equatable, Sendable {
        /// "Met by its work" / "Not met by its work".
        public let state: String
        /// Where met work is ("on main", "on project/x", "no merge receipt either way"); nil for work
        /// that has not met its criterion — nobody is asking where unfinished work merged to.
        public let landing: String?
        /// The part a reader skimming a green row has to see ("not on main yet").
        public let landingWarning: String?
        /// A met criterion with no receipt either way: drawn heavier, it is the false green the
        /// card exists to keep visible.
        public let landingFlagged: Bool
        /// Every reason it has not been met, each with the tasks holding it open.
        public let reasons: [Reason]

        public struct Reason: Equatable, Sendable {
            public let sentence: String
            public let heldUpBy: [HeldUp]
        }

        /// A task holding the criterion open, and what would settle it, in words.
        public struct HeldUp: Equatable, Sendable {
            public let taskId: String
            public let title: String
            public let action: String
        }
    }

    /// A criterion's landing half-sentence on the project page (D2 A): the Done card's words for its
    /// `landingReason`, and none for a criterion its work has not met — that work has not landed
    /// anywhere yet, whatever the landing lane says. Web's `criterionLandingHalfSentence`, held to
    /// `src/shared/src/project-page-labels.fixture.json`.
    public static func criterionLandingHalfSentence(satisfied: Bool?, landingReason: CriterionLandingReason?,
                                                    main: String = RunSettings.defaultMainBranch) -> String? {
        satisfied == true ? ProjectDone.landingReasonLabel(landingReason, main: main) : nil
    }

    public static var metByItsWork: String { english(P.acceptMet) }
    public static var notMetByItsWork: String { english(P.acceptNotMet) }

    public static func criterionMark(_ c: ProjectCriterion) -> CriterionMark {
        guard let satisfied = c.satisfied else { return .unanswered }
        return satisfied ? .met : .unmet
    }

    /// Catalog keys, said with `l10n.t` where the card draws them.
    private static let unmetClause: [String: String] = [
        "NO_WORK_SERVES_IT": P.acceptClauseNoWork,
        "SERVING_WORK_UNSETTLED": P.acceptClauseUnsettled,
        "DECLARATION_STALE": P.acceptClauseStale,
    ]

    private static let requiredActionSentence: [String: String] = [
        "RUN_ACCEPTANCE_COMMAND": P.acceptActionCommand,
        "OBTAIN_INDEPENDENT_VERIFICATION_PASS": P.acceptActionVerification,
        "RECORD_VERIFICATION_VERDICT": P.acceptActionVerdict,
        "SUBMIT_EVIDENCE_AND_AWAIT_INDEPENDENT_DECISION": P.acceptActionEvidence,
    ]

    /// The criterion's work in words, or nil when the read did not answer for it (which is also
    /// what an older server's document draws). An unrecognised clause or action prints as itself —
    /// dropping it would under-report exactly when there is more to say. Where met work is says
    /// `main`, the project's main branch by name.
    public static func criterionWork(_ c: ProjectCriterion, integrationRef: String?,
                                     main: String = RunSettings.defaultMainBranch,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> CriterionWork? {
        guard let satisfied = c.satisfied else { return nil }
        var landing: String?
        var warning: String?
        if c.landingReasonRead {
            // D2 A: the reason decides it, in the Done card's words; an unmet criterion says none.
            landing = criterionLandingHalfSentence(satisfied: satisfied, landingReason: c.landingReason, main: main)
        } else if satisfied, let raw = c.landing {
            switch raw {
            case "ON_INTEGRATION_LINE":
                landing = integrationRef.map { l10n.t(P.acceptLandingOn, ["branch": .text($0)]) }
                    ?? l10n.t(P.acceptLandingOnProjectBranch)
                warning = l10n.t(P.acceptLandingNotOn, ["main": .text(main)])
            case "LANDED": landing = l10n.t(P.acceptLandingOn, ["branch": .text(main)])
            case "UNKNOWN": landing = l10n.t(P.acceptLandingUnknown)
            default: landing = raw
            }
        }
        let reasons = c.unmet.map { reason in
            CriterionWork.Reason(
                sentence: unmetClause[reason.clause].map { l10n.t($0) } ?? reason.clause,
                heldUpBy: reason.heldUpBy.map {
                    CriterionWork.HeldUp(taskId: $0.taskId, title: $0.title,
                                         action: requiredActionSentence[$0.requiredAction].map { l10n.t($0) }
                                            ?? $0.requiredAction)
                })
        }
        let flagged = c.landingReasonRead
            ? c.landingReason == .noReceipt || c.landingReason == .noBranch
            : c.landing == "UNKNOWN"
        return CriterionWork(state: l10n.t(satisfied ? P.acceptMet : P.acceptNotMet),
                             landing: landing, landingWarning: warning,
                             landingFlagged: satisfied && flagged,
                             reasons: reasons)
    }

    // MARK: - Coordinator

    public enum Tone: Sendable {
        case neutral, brand, warning, error
    }

    /// The coordinator card's status pill.
    public struct Pill: Equatable, Sendable {
        public let label: String
        public let tone: Tone
    }

    /// Whether the coordinator conversation is live and not finished — the only state with a reply
    /// to make.
    public static func coordinatorFinished(_ status: ProjectCoordinatorStatus) -> Bool {
        status.state == .live && status.coordination.session?.lifecycleState == .completed
    }

    public static func coordinatorPill(_ status: ProjectCoordinatorStatus, l10n: OrbitL10n = OrbitL10n(.en)) -> Pill {
        if status.state == .live, let session = status.coordination.session,
           !coordinatorFinished(status) {
            // What waits on the reader — a card, or an owner decision drawn in the conversation, both
            // counted in `pendingApprovals` — is asked before "Working": a pending approval blocks
            // INSIDE a turn. A turn that ended on its own is the coordinator's resting state between
            // wake-ups, and reads "Idle" (owner decision, 2026-10-15).
            if session.pendingApprovals > 0 { return Pill(label: l10n.t(OrbitL10n.Common.needsYou), tone: .warning) }
            if session.runState == .running
                || (session.runState == .awaitingInput && session.engineTurnActive) {
                return Pill(label: l10n.t(OrbitL10n.Sessions.listSectionWorking), tone: .brand)
            }
            return Pill(label: l10n.t(OrbitL10n.Sessions.displayIdle), tone: .neutral)
        }
        if coordinatorFinished(status) { return Pill(label: l10n.t(OrbitL10n.Common.statusCompleted), tone: .neutral) }
        switch status.state {
        case .neverOpened: return Pill(label: l10n.t(P.projectCoordinatorNotStarted), tone: .neutral)
        case .trashed: return Pill(label: l10n.t(P.projectCoordinatorDeleted), tone: .neutral)
        default: return Pill(label: l10n.t(P.projectCoordinatorUnavailable), tone: .error)
        }
    }

    /// Whether the coordinator is drawn as one row under the status line (web's `LiveRow`): a
    /// conversation that exists, live or completed — where it runs, its state, its title and the
    /// split button. Every other state (never opened, in Trash, cannot be opened) keeps the whole
    /// card, because each is a fix the owner has to make and the card is where its sentence is.
    public static func coordinatorRow(_ status: ProjectCoordinatorStatus) -> Bool {
        status.state == .live && status.coordination.session != nil
    }

    /// The row's label, before the workspace it runs in.
    public static var coordinatorRowLabel: String { english(P.projectCoordinator) }

    /// Catalog keys for the wake-up states.
    private static let wakeupWord: [String: String] = [
        "DELIVERED": P.projectWakeupDelivered, "QUEUED": P.projectWakeupQueued,
        "RETURNED": P.projectWakeupReturned, "NONE": P.projectWakeupNone,
    ]

    /// "delivered · last 4m ago".
    public static func wakeupsLine(_ w: ProjectCoordinatorStatus.Wakeups, now: Date,
                                   l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let word = wakeupWord[w.state].map { l10n.t($0) } ?? w.state
        guard let at = w.at, let ago = RelativeTime.ago(at, now: now).map(l10n.agoWords) else { return word }
        return w.state == "DELIVERED" ? "\(word) · \(l10n.t(P.projectWakeupLast, ["ago": .text(ago)]))" : "\(word) · \(ago)"
    }

    /// "6 of 30", "6 · no limit", "30 of 30 · paused".
    public static func selfStartedLine(_ f: ProjectCoordinatorStatus.Fuse, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let count = f.limit.map {
            l10n.t(P.projectSelfStartedOf, ["count": .number(f.selfStartedToday), "limit": .number($0)])
        } ?? l10n.t(P.projectSelfStartedNoLimit, ["count": .number(f.selfStartedToday)])
        return f.paused ? "\(count) · \(l10n.t(P.projectSelfStartedPaused))" : count
    }

    /// How full the day's allowance is, 0…1, or nil when there is no limit to measure against.
    public static func selfStartedFraction(_ f: ProjectCoordinatorStatus.Fuse) -> Double? {
        guard let limit = f.limit, limit > 0 else { return nil }
        return min(1, Double(f.selfStartedToday) / Double(limit))
    }

    // MARK: - Open items

    public static var openItemsHeading: String { english(P.projectOpenItems) }
    public static var needsYouGroup: String { english(P.projectNeedsYouGroup) }

    public struct OpenItemsSummary: Equatable, Sendable {
        public let needsYou: Int
        public var count: Int { needsYou }

        public var attention: String? { attention(OrbitL10n(.en)) }
        public var subtitle: String { subtitle(OrbitL10n(.en)) }

        public func attention(_ l10n: OrbitL10n) -> String? {
            guard needsYou > 0 else { return nil }
            return l10n.t(P.projectNativeItemsNeedYou, ["count": .number(needsYou)])
        }

        public func subtitle(_ l10n: OrbitL10n) -> String { attention(l10n) ?? l10n.t(P.projectNativeNoOpenItems) }
    }

    /// A missing read is not an empty inbox. A start request counts only while the page can answer
    /// it; the owner's own Start… is an action, not something anybody is waiting on. The
    /// coordinator's request to record the project done counts the same way, while the project is
    /// OPEN — and the owner's own Record as done… no more than their own Start… does.
    public static func openItemsSummary(status: ProjectStatus, started: Bool?,
                                        items: ProjectOpenItemsView?) -> OpenItemsSummary? {
        guard let items else { return nil }
        let start = StartProject.pageRow(status: status, started: started, openItems: items)
        let done = ProjectDone.live(openItems: items, status: status.rawValue)
        return OpenItemsSummary(needsYou: needsYouRows(items).count + (start?.request == nil ? 0 : 1)
                                    + (done == nil ? 0 : 1))
    }

    /// The page's Open items card, under the coordinator row, as web's page draws `ProjectOpenItems`:
    /// whenever something waits on the owner, or is being fixed by its task's own session. Only what
    /// somebody is waiting on is a row — the coordinator's requests to start and to record the
    /// project done among them; the owner's own Start project… and Record as done… are the header's
    /// ⋯ menu's (web 08c5f5b889). Nil while there is nothing to draw, as web's returns null.
    public struct OpenItemsSection: Equatable, Sendable {
        /// The header's detail: "0 need you · oldest first".
        public let hint: String
        /// The coordinator's open request to start the project.
        public let start: ProjectOpenItemRow?
        /// The coordinator's open request to record the project done.
        public let done: ProjectOpenItemRow?
        public let needsYou: [ProjectOpenItemRow]
        /// "Being fixed by its session" (revision 42, §12.7): landing failures in their task's own
        /// session's hands, drawn under Needs you and counted in nobody's.
        public let beingFixed: [ProjectOpenItemRow]

        public init(hint: String, start: ProjectOpenItemRow?, done: ProjectOpenItemRow?,
                    needsYou: [ProjectOpenItemRow], beingFixed: [ProjectOpenItemRow] = []) {
            self.hint = hint
            self.start = start
            self.done = done
            self.needsYou = needsYou
            self.beingFixed = beingFixed
        }

        /// Whether the Needs you group is drawn: anything in it.
        public var drawsNeedsYou: Bool { !needsYou.isEmpty || start != nil || done != nil }
    }

    /// What the page's Open items block draws (web's `ProjectOpenItems` with `sayWhenEmpty`).
    /// "Nothing needs you" is a claim, so it is said only after a read that succeeded and found
    /// nothing, and a failed read says so with a retry in its place.
    public enum OpenItemsBlock: Equatable, Sendable {
        case items(OpenItemsSection)
        /// "Nothing needs you."
        case nothingNeedsYou
        /// "Couldn't check what needs you." and Retry.
        case unreadable
    }

    public static var nothingNeedsYou: String { english(P.projectNothingNeedsYou) }
    public static var openItemsUnreadable: String { english(P.projectNeedsYouUnread) }
    public static var openItemsRetry: String { english(OrbitL10n.Common.retry) }

    /// The block, from the open-items read and whether the last one failed; nil — nothing drawn,
    /// nothing claimed — while the first read is on its way.
    public static func openItemsBlock(status: ProjectStatus, started: Bool?, derivedDone: ProjectDerivedDone?,
                                      items: ProjectOpenItemsView?, readFailed: Bool,
                                      l10n: OrbitL10n = OrbitL10n(.en)) -> OpenItemsBlock? {
        if readFailed { return .unreadable }
        guard items != nil else { return nil }
        return openItemsSection(status: status, started: started, derivedDone: derivedDone, items: items, l10n: l10n)
            .map(OpenItemsBlock.items) ?? .nothingNeedsYou
    }

    /// The group's heading with its count: `Being fixed by its session · 1`.
    public static func beingFixedHeading(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        "\(l10n.t(P.landingFixGroup)) · \(count)"
    }

    /// The header's detail, in web's words. The pause is drawn as a card and not counted, as web
    /// keeps it out of the group; the coordinator's items are not drawn here, as web's are not.
    public static func openItemsHint(needsYou: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(P.projectNeedYouOldest, ["count": .number(needsYou)])
    }

    public static func openItemsSection(status: ProjectStatus, started: Bool?, derivedDone: ProjectDerivedDone?,
                                        items: ProjectOpenItemsView?,
                                        l10n: OrbitL10n = OrbitL10n(.en)) -> OpenItemsSection? {
        guard let items else { return nil }
        let start = StartProject.pageRow(status: status, started: started, openItems: items)?.request
        let done = ProjectDone.pageRow(status: status, derivedDone: derivedDone, openItems: items)?.request
        let needsYou = needsYouRows(items)
        let counted = needsYou.filter { $0.kind != .fusePaused }.count
            + (start == nil ? 0 : 1)
            + (ProjectDone.live(openItems: items, status: status.rawValue) == nil ? 0 : 1)
        let section = OpenItemsSection(
            hint: openItemsHint(needsYou: counted, l10n: l10n), start: start, done: done, needsYou: needsYou,
            beingFixed: items.withWorkSession)
        return section.drawsNeedsYou || !section.beingFixed.isEmpty ? section : nil
    }

    /// The owner's rows, without the request to record the project done should a server ever list
    /// it there too: it has a row of its own (`ProjectDone.PageRow`), as the browser keeps it out.
    public static func needsYouRows(_ items: ProjectOpenItemsView) -> [ProjectOpenItemRow] {
        items.needsYou.filter { $0.doneRequest == nil }
    }

    /// "You" / "Coordinator".
    public static func who(_ row: ProjectOpenItemRow, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(row.assignee == .coordinator ? P.projectCoordinator : P.projectWhoYou)
    }

    /// How long an item has waited, and — while it is the coordinator's — when it becomes yours.
    public static func waitingLabel(_ row: ProjectOpenItemRow, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let since = RelativeTime.parse(row.waitingSince) ?? now
        let waited = l10n.spanWords(RelativeTime.span(now.timeIntervalSince(since)))
        if row.assignee == .coordinator {
            guard let escalateAt = row.escalateAt.flatMap(RelativeTime.parse) else {
                return l10n.t(P.projectWaited, ["span": .text(waited)])
            }
            let left = escalateAt.timeIntervalSince(now)
            return left > 0
                ? l10n.t(P.projectGoesToYouIn, ["span": .text(waited), "left": .text(l10n.spanWords(RelativeTime.span(left)))])
                : l10n.t(P.projectDueToYou, ["span": .text(waited)])
        }
        if let escalatedAt = row.escalatedAt, let ago = RelativeTime.ago(escalatedAt, now: now).map(l10n.agoWords) {
            return l10n.t(P.projectEscalatedAgo, ["ago": .text(ago)])
        }
        return l10n.t(P.projectWaited, ["span": .text(waited)])
    }

    /// The presses a row may lead with, in the web's words. The write actions (Retry, Cancel task,
    /// Ask the coordinator again) live on the item's card in the coordinator conversation.
    public static func actionLabel(_ action: ProjectOpenItemAction, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        switch action {
        case .review: return l10n.t(P.projectActionReview)
        case .answer: return l10n.t(P.projectActionAnswer)
        case .resume: return l10n.t(P.projectActionResume)
        case .openCoordinator: return l10n.t(P.projectOpenCoordinator)
        case .openTaskSession: return l10n.t(P.projectActionOpenTaskSession)
        default: return nil
        }
    }

    /// The press a row leads with: the first the server listed that this client can carry out.
    public static func primaryAction(_ row: ProjectOpenItemRow) -> ProjectOpenItemAction? {
        row.actions.first { action in
            switch action {
            case .review, .answer, .openCoordinator: return true
            case .resume: return row.fuseEpisodeId != nil
            case .openTaskSession: return row.sessionId != nil || row.taskId != nil
            default: return false
            }
        }
    }

    /// Which of the five owner items this row is, as the console that draws its card names them —
    /// what lets a press land on the card rather than only on the conversation.
    public static func ownerItemKind(_ row: ProjectOpenItemRow) -> OwnerItemKind {
        switch row.kind {
        case .promotionApproval: return .promotionApproval
        case .coordinatorQuestion: return .coordinatorQuestion
        case .fusePaused: return .fusePaused
        case .landedWithoutConfirmation: return .landedWithoutConfirmation
        case .unknown: return .unknown
        case .integrationConflict, .integrationCheckFailed, .integrationError, .taskFailed,
             .deliveryReview, .landingLeaseExpired, .landingUnobserved:
            return .escalated
        }
    }

    // MARK: - Integration line

    /// The line row's facts, in order: "⎇ project/x", "7 commits ahead of main", "synced with main
    /// 12m ago", "Running jobs 1 · Queued 0", "Last landing check ✓ passing". Nil when no
    /// line has been decided. Main is the project's main branch by name, which the view carries.
    public static func integrationFacts(_ view: ProjectIntegrationView, now: Date,
                                        l10n: OrbitL10n = OrbitL10n(.en)) -> [String]? {
        guard let line = view.line, line != .unknown else { return nil }
        let branchLine = line == .projectBranch
        let main = RunSettings.mainBranchName(view.upstreamRef)
        // "project branch" names a branch nobody named: a fallback, like `main` beside it.
        var facts: [String] = [branchLine ? (view.ref ?? l10n.t(P.projectNativeProjectBranch)) : (view.upstreamRef ?? "main")]
        if branchLine, let ahead = view.commitsAheadOfUpstream {
            facts.append(l10n.t(P.projectCommitsAhead, ["count": .number(ahead), "main": .text(main)]))
        }
        if branchLine, let synced = view.lastUpstreamSyncAt, let ago = RelativeTime.ago(synced, now: now).map(l10n.agoWords) {
            facts.append(l10n.t(P.projectSyncedWith, ["main": .text(main), "ago": .text(ago)]))
        }
        facts.append("\(l10n.t(P.projectRunningJobs)) \(view.integratingCount) · "
            + "\(l10n.t(P.projectQueuedJobs)) \(view.queuedCount)")
        let tip: String
        switch view.mergeCheckOnTip {
        case "PASSING": tip = l10n.t(P.projectTipPassing)
        case "FAILING": tip = l10n.t(P.projectTipFailing)
        default: tip = l10n.t(P.projectTipNotChecked)
        }
        facts.append("\(l10n.t(P.projectLastLandingCheck)) \(tip)")
        return facts
    }

    // MARK: - Tasks

    /// The server's work lane for a row. An older server's row is never promoted to Ready here:
    /// only the canonical classifier may claim "can start now".
    public static func workState(_ t: ProjectTaskRow) -> String {
        if let state = t.workState { return state }
        if t.completionPolicy == "VERIFICATION_PASSED", t.verifiesTaskId == nil {
            return "AWAITING_VERIFICATION"
        }
        switch t.status {
        case "DONE", "CANCELLED", "FAILED": return t.status
        case "IN_PROGRESS": return "RUNNING"
        default: return "BLOCKED"
        }
    }

    /// Held up by nothing but a prerequisite that is finished and not yet landed.
    public static func waitsForLanding(_ t: ProjectTaskRow) -> Bool {
        t.dependencyState != "READY" && (t.landingWaitCount ?? 0) > 0
    }

    /// Every state the platform still has in hand, and the three failures — and an AGENT_PUSH task
    /// waiting to be seen on its line (§10.9), which has no receipt yet either: it waits in Pending
    /// landing, never in Landed.
    private static let integratingStates: Set<String> = [
        "QUEUED", "RUNNING", "CONFLICT", "CHECK_FAILED", "ERROR", "AWAITING_OWNER", "AWAITING_OBSERVATION",
        "FIXING",
    ]
    private static let landedStates: Set<String> = ["ON_INTEGRATION_LINE", "ON_UPSTREAM"]

    public enum IntegrationStage: Sendable { case integrating, landed }

    public static func integrationStage(_ t: ProjectTaskRow) -> IntegrationStage? {
        guard workState(t) == "DONE" else { return nil }
        guard let state = t.integration?.state else { return nil }
        if integratingStates.contains(state) { return .integrating }
        return landedStates.contains(state) ? .landed : nil
    }

    /// A tag's colour family.
    public enum TagTone: Sendable {
        case neutral, brand, warning, danger, success, verification
    }

    public struct Tag: Equatable, Sendable {
        public let text: String
        public let tone: TagTone
    }

    /// A running task whose background jobs have said nothing for ten minutes (`runStalled`).
    public static var runStalled: String { english(P.projectRunStalled) }
    /// A task set to start by hand (`autoRunWhenReady: false`), as its row says it: the Project
    /// started card's words for the same tasks. Web's `PROJECT_TASK_STARTS_BY_HAND`.
    public static var startsByHand: String { english(P.startTaskByHand) }

    private static let runReasonLabel: [String: String] = [
        "TURN": P.projectRunReasonTurn,
        "BACKGROUND_JOB": P.projectRunReasonBackground,
        "WAITING": P.projectRunReasonWaiting,
    ]

    /// What a running task says it is doing: "Running · Background job", and "· no output 10+ min"
    /// when it stalled; nil when the server gave no reason. Web's `runningLabel`.
    public static func runningLabel(runReason: String?, runStalled: Bool?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let reason = runReason, !reason.isEmpty else { return nil }
        let label = "\(l10n.t(OrbitL10n.Common.running)) · \(runReasonLabel[reason].map { l10n.t($0) } ?? reason)"
        return runStalled == true ? "\(label) · \(l10n.t(P.projectRunStalled))" : label
    }

    /// The row's lane as a tag ("Ready · can start now", "Running", "Failed", …), or nil where the
    /// lane goes without saying (done, cancelled, or waiting on a landing the other tag names).
    public static func workTag(_ t: ProjectTaskRow, l10n: OrbitL10n = OrbitL10n(.en)) -> Tag? {
        let state = workState(t)
        // Held for a person to start (G5): said on the row in the Project started card's words.
        // `false`, not absent — an older server sends no flag, and that is no claim.
        if t.autoRunWhenReady == false, state == "READY" || (state == "BLOCKED" && !waitsForLanding(t)) {
            return state == "READY"
                ? Tag(text: l10n.t(P.projectWorkReadyByHand), tone: .warning)
                : Tag(text: l10n.t(P.projectWorkBlockedByHand), tone: .neutral)
        }
        switch state {
        case "READY":
            return Tag(text: l10n.t(t.autoRunWhenReady == true ? P.projectWorkReadyAutomatic : P.projectWorkReadyNow),
                       tone: .warning)
        case "RUNNING":
            // A stalled run (G4) says so on its row as well as in the run queue.
            return t.runStalled == true
                ? Tag(text: l10n.t(P.projectWorkRunningStalled), tone: .warning)
                : Tag(text: l10n.t(OrbitL10n.Common.running), tone: .brand)
        case "BLOCKED":
            return waitsForLanding(t) ? nil : Tag(text: l10n.t(P.projectWorkBlocked), tone: .neutral)
        case "AWAITING_VERIFICATION":
            let key: String
            switch t.verificationState {
            case "FAILED": key = P.projectVerificationFailed
            case "MISSING": key = P.projectVerifierMissing
            case "RUNNING": key = P.projectAwaitingVerifierRunning
            case "BLOCKED": key = P.projectAwaitingVerifierBlocked
            case "PASSED": key = P.projectAwaitingApplyingResult
            default: key = P.projectAwaitingVerification
            }
            return Tag(text: l10n.t(key), tone: t.verificationState == "FAILED" ? .danger : .verification)
        case "FAILED":
            return Tag(text: l10n.t(OrbitL10n.Common.statusFailed), tone: .danger)
        default:
            return nil
        }
    }

    /// §10.9's tag for an AGENT_PUSH task its line has not been seen to carry yet: "Waiting to be seen
    /// on main · 9f1c2ab" — the delivered commit, short — and the words alone while the identity is
    /// not frozen. Once seen, the row reads `On <branch>`. The browser's `waitingToBeSeenOn`.
    public static func waitingToBeSeenOn(_ branch: String, deliveredSha: String?,
                                         l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let words = l10n.t(P.projectWaitingToBeSeen, ["branch": .text(branch)])
        guard let sha = deliveredSha, !sha.isEmpty else { return words }
        return "\(words) · \(String(sha.prefix(7)))"
    }

    /// Where a row stands between "done" and "on main", naming who has a failure.
    public static func integrationTag(_ t: ProjectTaskRow, ref: String?, upstreamRef: String?,
                                      l10n: OrbitL10n = OrbitL10n(.en)) -> Tag? {
        if waitsForLanding(t) {
            return Tag(text: l10n.t(P.projectWaitsToLand, ["count": .number(t.landingWaitCount ?? 0)]), tone: .neutral)
        }
        guard let integration = t.integration else { return nil }
        let owner = integration.handler == "OWNER"
        switch integration.state {
        case "QUEUED":
            return Tag(text: l10n.t(P.projectLandingQueued), tone: .neutral)
        case "RUNNING":
            guard integration.checksRunningForMs != nil else {
                return Tag(text: l10n.t(P.projectLandingIntegrating), tone: .brand)
            }
            return Tag(text: l10n.t(P.projectLandingChecking), tone: .brand)
        case "CONFLICT":
            return Tag(text: l10n.t(owner ? P.projectLandingConflictYou : P.projectLandingConflictCoordinator), tone: .danger)
        case "CHECK_FAILED":
            return Tag(text: l10n.t(owner ? P.projectLandingChecksFailedYou : P.projectLandingChecksFailedCoordinator),
                       tone: .danger)
        case "ERROR":
            return Tag(text: l10n.t(owner ? P.projectLandingErrorYou : P.projectLandingErrorCoordinator), tone: .danger)
        // Revision 42 (§12.7): the task's own session is fixing the failed landing; pressing the row
        // opens that session (`fixingSessionID`).
        case "FIXING": return Tag(text: l10n.t(P.projectLandingFixing), tone: .verification)
        case "AWAITING_OWNER": return Tag(text: l10n.t(P.projectLandingAwaitingApproval), tone: .warning)
        case "AWAITING_OBSERVATION":
            return Tag(text: waitingToBeSeenOn(RunSettings.mainBranchName(upstreamRef),
                                               deliveredSha: integration.deliveredSha, l10n: l10n),
                       tone: .neutral)
        case "ON_INTEGRATION_LINE":
            return Tag(text: ref.map { l10n.t(P.projectLandedOn, ["branch": .text($0)]) }
                        ?? l10n.t(P.projectLandedOnProjectBranch), tone: .success)
        case "ON_UPSTREAM":
            return Tag(text: l10n.t(P.projectLandedOn, ["branch": .text(RunSettings.mainBranchName(upstreamRef))]),
                       tone: .success)
        default: return nil
        }
    }

    /// The task's own session a FIXING row opens instead of the task (revision 42, §12.7); nil for
    /// every other row.
    public static func fixingSessionID(_ t: ProjectTaskRow) -> String? {
        guard t.integration?.state == "FIXING", let id = t.integration?.workSessionId, !id.isEmpty else { return nil }
        return id
    }

    /// One band of the task list.
    public struct TaskGroup: Equatable, Sendable, Identifiable {
        public let key: String
        public let heading: String
        public let tasks: [ProjectTaskRow]
        /// The trailing band of finished work, which the list dims.
        public let settled: Bool
        public var id: String { key }
    }

    /// A page of tasks in the web's bands: what is running, integrating, ready, awaiting
    /// verification, failed or waiting on a landing; then what is blocked, by topological level;
    /// then what has landed; finished work last. It only partitions — the server's order inside a
    /// band is kept.
    public static func taskGroups(_ items: [ProjectTaskRow], l10n: OrbitL10n = OrbitL10n(.en)) -> [TaskGroup] {
        var running: [ProjectTaskRow] = [], integrating: [ProjectTaskRow] = []
        var ready: [ProjectTaskRow] = [], awaiting: [ProjectTaskRow] = []
        var failed: [ProjectTaskRow] = [], waitingForLanding: [ProjectTaskRow] = []
        var landed: [ProjectTaskRow] = [], settled: [ProjectTaskRow] = []
        var byLevel: [Int: [ProjectTaskRow]] = [:]
        for task in items {
            let stage = integrationStage(task)
            let state = workState(task)
            if state == "RUNNING" { running.append(task) }
            else if stage == .integrating { integrating.append(task) }
            else if stage == .landed { landed.append(task) }
            else if state == "READY" { ready.append(task) }
            else if state == "AWAITING_VERIFICATION" { awaiting.append(task) }
            else if state == "FAILED" { failed.append(task) }
            else if state == "DONE" || state == "CANCELLED" { settled.append(task) }
            else if waitsForLanding(task) { waitingForLanding.append(task) }
            else { byLevel[task.topoLevel, default: []].append(task) }
        }
        var groups: [TaskGroup] = []
        func add(_ key: String, _ heading: String, _ tasks: [ProjectTaskRow], settled: Bool = false) {
            if !tasks.isEmpty { groups.append(TaskGroup(key: key, heading: heading, tasks: tasks, settled: settled)) }
        }
        add("running", l10n.t(OrbitL10n.Common.running), running)
        add("integrating", l10n.t(P.projectGroupPendingLanding), integrating)
        add("ready", l10n.t(P.projectWorkReadyNow), ready)
        add("awaiting-verification", l10n.t(P.projectGroupAwaitingVerification), awaiting)
        add("failed", l10n.t(P.projectGroupFailed), failed)
        add("waiting-for-landing", l10n.t(P.projectGroupWaitingForLanding), waitingForLanding)
        for level in byLevel.keys.sorted() {
            add("level-\(level)",
                level == 0 ? l10n.t(P.projectGroupBlocked) : l10n.t(P.projectGroupBlockedLevel, ["level": .number(level)]),
                byLevel[level] ?? [])
        }
        add("landed", l10n.t(P.projectGroupLanded), landed)
        add("settled", l10n.t(P.projectGroupSettled), settled, settled: true)
        return groups
    }

    /// Which way a task row's mark is drawn, by the task's own status.
    public static func taskGlyph(_ t: ProjectTaskRow) -> Glyph {
        switch t.status {
        case "IN_PROGRESS": return .disc
        case "OPEN": return .triangle
        case "DONE": return .check
        case "CANCELLED": return .square
        case "FAILED": return .cross
        default: return .square
        }
    }
}

// MARK: what no event reports

extension ProjectPage {
    /// Whether the integration read has a landing job running. No event reports a landing as it moves
    /// (contract §2.7a, project-integration-line-contract.md:767), so a page showing one reads it every
    /// 4 s — only while the page can be seen (docs/list-freshness-design.md §4, R6's bounded exception).
    public static func landingRunning(_ view: ProjectIntegrationView?) -> Bool {
        guard let view else { return false }
        return view.integratingCount > 0 || view.inFlight?.state == "RUNNING"
            || view.inFlightJobs?.contains { $0.state == "RUNNING" } == true
    }

    /// Whether the merge-into-main card has a merge under way: its candidate being checked, or
    /// confirmed and landing on its own. Read like a running landing, for the same reason.
    public static func mergeRunning(_ promotion: ProjectPromotionView?) -> Bool {
        switch promotion?.state {
        case .checking, .confirmed, .rechecking: return true
        default: return false
        }
    }
}

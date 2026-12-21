import Foundation

/// A task's newest `LAND_TASK`, as the server's read model describes it (contract §2.7a) — on the
/// task's page and on the project's integration view, in the same words, from the same fields.
///
/// DONE is the task's status; this is its landing. The two are drawn apart because a DONE task whose
/// work is still waiting, running or stopped is not on its branch yet, and a page that showed only
/// the first read as finished work that had not arrived anywhere.
///
/// Read-only by design: no retry, merge or release button. A port of the web's `LandTaskStatus`, and
/// its words are held to that file by `TaskDetailCopyParityTests`.
public enum TaskLandingCopy {
    /// The words in one UI language, read from the shared catalog; the static members below are the English ones.
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }
        private func w(_ key: String) -> String { l10n.t(key) }

        public var landingSection: String { w(OrbitL10n.Projects.landingFixLanding) }
        /// What a state of a landing attempt is called, wherever one is shown; nil for a state it has no word for.
        public func label(_ state: String) -> String? { TaskLandingCopy.labelKeys[state].map(w) }
        /// "Task DONE".
        public func taskStatus(_ status: String) -> String {
            l10n.t(OrbitL10n.Projects.landingTaskStatus, ["status": .text(status)])
        }
        /// "generation 3".
        public func generation(_ number: String) -> String {
            l10n.t(OrbitL10n.Projects.landingTaskGeneration, ["number": .text(number)])
        }
        /// "stopped while checking".
        public func stoppedWhile(_ step: String) -> String {
            l10n.t(OrbitL10n.Projects.landingTaskStoppedWhile, ["step": .text(step)])
        }
        /// "On main".
        public func on(_ main: String) -> String { l10n.t(OrbitL10n.Projects.landingTaskOn, ["main": .text(main)]) }
        public var waitingNotQueued: String { w(OrbitL10n.Projects.landingTaskNotQueued) }
        /// The two receipt sentences: a receipt says where the work IS, and no attempt after it takes
        /// that back.
        public func receiptOn(_ main: String) -> String {
            l10n.t(OrbitL10n.Projects.landingTaskReceipt, ["branch": .text(main)])
        }
        public var receiptOnBranch: String { w(OrbitL10n.Projects.landingTaskReceiptProject) }
        /// The fact rows under the badge, in the web's order.
        public var targetLabel: String { w(OrbitL10n.Projects.landingTaskTarget) }
        public var queueWaitLabel: String { w(OrbitL10n.Projects.landingTaskQueueWait) }
        public var queuedLabel: String { w(OrbitL10n.Projects.landingTaskQueuedAt) }
        public var startedLabel: String { w(OrbitL10n.Projects.landingTaskStartedAt) }
        public var heartbeatLabel: String { w(OrbitL10n.Projects.landingTaskHeartbeat) }
        public var finishedLabel: String { w(OrbitL10n.Projects.landingTaskFinishedAt) }
        /// The one liveness fact with no other place on this page: a legacy claim reports only between
        /// steps. The web's `LANDING_LIVENESS_WORDS.REPORTS_ONLY_BETWEEN_STEPS`.
        public var reportsOnlyBetweenSteps: String { w(OrbitL10n.Projects.landingPageBetweenSteps) }
    }

    static let en = Words(OrbitL10n(.en))

    /// The catalog key of what each state of a landing attempt is called (web `LANDING_LABELS`).
    public static let labelKeys: [String: String] = [
        "QUEUED": OrbitL10n.Projects.landingTaskQueued,
        "RUNNING": OrbitL10n.Projects.landingTaskRunning,
        "LANDED": OrbitL10n.Projects.landingTaskLanded,
        "ALREADY_LANDED": OrbitL10n.Projects.landingTaskAlreadyLanded,
        "NOTHING_TO_LAND": OrbitL10n.Projects.landingTaskNothingToLand,
        "READY": OrbitL10n.Projects.landingTaskReady,
        "CONFLICT": OrbitL10n.Projects.landingTaskConflict,
        "CHECK_FAILED": OrbitL10n.Projects.landingTaskCheckFailed,
        "ERROR": OrbitL10n.Projects.landingTaskError,
        "CANCELLED": OrbitL10n.Projects.landingTaskCancelled,
        "SUPERSEDED": OrbitL10n.Projects.landingTaskSuperseded,
    ]

    public static var landingSection: String { en.landingSection }
    /// What each state of a landing attempt is called, wherever one is shown, in English.
    public static var labels: [String: String] { labelKeys.mapValues { OrbitL10n(.en).t($0) } }
    /// The badge's ink per state: amber, blue, green, muted or red.
    public static let tones: [String: String] = [
        "QUEUED": "amber",
        "RUNNING": "blue",
        "LANDED": "green",
        "ALREADY_LANDED": "green",
        "NOTHING_TO_LAND": "muted",
        "READY": "amber",
        "CONFLICT": "red",
        "CHECK_FAILED": "red",
        "ERROR": "red",
        "CANCELLED": "muted",
        "SUPERSEDED": "muted",
    ]
    public static func taskStatus(_ status: String) -> String { en.taskStatus(status) }
    public static func generation(_ number: String) -> String { en.generation(number) }
    public static func stoppedWhile(_ step: String) -> String { en.stoppedWhile(step) }
    public static func on(_ main: String) -> String { en.on(main) }
    public static var waitingNotQueued: String { en.waitingNotQueued }
    /// The two receipt sentences: a receipt says where the work IS, and no attempt after it takes
    /// that back.
    public static func receiptOn(_ main: String) -> String { en.receiptOn(main) }
    public static var receiptOnBranch: String { en.receiptOnBranch }
    /// The fact rows under the badge, in the web's order.
    public static var targetLabel: String { en.targetLabel }
    public static var queueWaitLabel: String { en.queueWaitLabel }
    public static var queuedLabel: String { en.queuedLabel }
    public static var startedLabel: String { en.startedLabel }
    public static var heartbeatLabel: String { en.heartbeatLabel }
    public static var finishedLabel: String { en.finishedLabel }
    public static var reportsOnlyBetweenSteps: String { en.reportsOnlyBetweenSteps }

    /// §2.7a's cadence for the task page: a landing that RUNS is read every 4 s, a queued one every
    /// 15 s, and a settled one not at all.
    public static func refetchInterval(_ integration: TaskIntegrationView?) -> TimeInterval? {
        switch integration?.landTask?.state ?? integration?.state {
        case "RUNNING": return 4
        case "QUEUED": return 15
        default: return nil
        }
    }
}

/// One task's Landing section, as its page draws it.
public struct TaskLandingStatus: Equatable, Sendable {
    public struct Badge: Equatable, Sendable {
        public let label: String
        /// `amber`, `blue`, `green`, `muted` or `red`.
        public let tone: String

        public init(label: String, tone: String) {
            self.label = label
            self.tone = tone
        }
    }

    public struct Fact: Equatable, Sendable {
        public let label: String
        public let value: String

        public init(label: String, value: String) {
            self.label = label
            self.value = value
        }
    }

    public let badge: Badge?
    public let generation: String?
    /// `checking`, or `stopped while checking` for an attempt that stopped at a step.
    public let step: String?
    public let noReport: String?
    public let legacy: String?
    public let reason: String?
    public let receipt: String?
    public let facts: [Fact]
    /// The landing session this task's newest generation belongs to (§2.9 LS6), which the section's
    /// "Open landing ›" opens. Nil on a task that never landed, and on a server that predates it.
    public let landingSessionId: String?

    public init(badge: Badge? = nil, generation: String? = nil, step: String? = nil,
                noReport: String? = nil, legacy: String? = nil, reason: String? = nil,
                receipt: String? = nil, facts: [Fact] = [], landingSessionId: String? = nil) {
        self.badge = badge
        self.generation = generation
        self.step = step
        self.noReport = noReport
        self.legacy = legacy
        self.reason = reason
        self.receipt = receipt
        self.facts = facts
        self.landingSessionId = landingSessionId
    }
}

public enum TaskLandingLogic {
    /// The badge a task's page puts beside its status: the newest attempt when there is one,
    /// otherwise where the receipts say the work is — on `main`, the project's main branch by name.
    /// Nil when the task has no landing to speak of.
    public static func badge(_ integration: TaskIntegrationView?,
                             main: String = "main", l10n: OrbitL10n = OrbitL10n(.en)) -> TaskLandingStatus.Badge? {
        let words = TaskLandingCopy.Words(l10n)
        if let job = integration?.landTask {
            return TaskLandingStatus.Badge(
                label: words.label(job.state) ?? job.state,
                tone: TaskLandingCopy.tones[job.state] ?? "muted")
        }
        switch integration?.state {
        // Done code work on a line whose landing has not been queued yet (§2.3 J-T1d).
        case "QUEUED":
            return TaskLandingStatus.Badge(label: words.label("QUEUED")!,
                                           tone: TaskLandingCopy.tones["QUEUED"]!)
        case "ON_INTEGRATION_LINE":
            return TaskLandingStatus.Badge(label: words.label("LANDED")!,
                                           tone: TaskLandingCopy.tones["LANDED"]!)
        case "ON_UPSTREAM":
            return TaskLandingStatus.Badge(label: words.on(main), tone: "green")
        default:
            return nil
        }
    }

    /// The stops a page reads a step word for.
    static let stopped: Set<String> = ["CONFLICT", "CHECK_FAILED", "ERROR"]

    /// The section, or nil for a task with no landing to speak of.
    public static func status(_ integration: TaskIntegrationView?, taskStatus: String? = nil,
                              now: Date = Date(), main: String = "main",
                              l10n: OrbitL10n = OrbitL10n(.en)) -> TaskLandingStatus? {
        guard let integration, let badge = badge(integration, main: main, l10n: l10n) else { return nil }
        let words = TaskLandingCopy.Words(l10n)
        let job = integration.landTask
        let phaseWords = ProjectPage.integrationPhaseWords(main, l10n: l10n)
        let step: String?
        if let job, let phase = job.phase, job.state == "RUNNING" || stopped.contains(job.state) {
            step = phaseWords[phase]
        } else {
            step = nil
        }
        let receipt = integration.state == "ON_INTEGRATION_LINE" || integration.state == "ON_UPSTREAM"
        // A claimed job whose runner has gone quiet: no report at all, or none since the claim
        // lease the server itself uses. A silent runner is neither a stop nor a timeout — the
        // job's own verdict is the only thing that ever says "timed out".
        let heartbeat = job?.heartbeatAt.flatMap(RelativeTime.parse)
        let reported = heartbeat != nil
        let minutes = heartbeat.map { max(0, Int(now.timeIntervalSince($0) / 60)) } ?? 0
        let liveness = job?.liveness
        let runner = job?.runnerName
        let silent = liveness.map { $0 == "SILENT" }
            ?? (job?.state == "RUNNING" && (heartbeat == nil || now.timeIntervalSince(heartbeat!) > 600))
        let noReportFor = l10n.t(OrbitL10n.Projects.landingPageNoReportFor, ["minutes": .number(minutes)])
        let noReportYet = l10n.t(OrbitL10n.Projects.landingTaskNoReportYet)
        let noReport: String?
        if let liveness {
            switch liveness {
            case "LEASE_EXPIRED":
                noReport = reported ? noReportFor : noReportYet
            case "SILENT":
                noReport = (runner.flatMap { $0.isEmpty ? nil : $0 })
                    .map { l10n.t(OrbitL10n.Projects.landingPageNoWordFromRunner, ["runner": .text($0), "minutes": .number(minutes)]) }
                    ?? l10n.t(OrbitL10n.Projects.landingPageNoWordFromTheRunner, ["minutes": .number(minutes)])
            default:
                noReport = nil
            }
        } else if silent {
            noReport = reported ? noReportFor : noReportYet
        } else {
            noReport = nil
        }
        let legacy = liveness == "LEGACY" ? words.reportsOnlyBetweenSteps : nil
        let receiptLine: String?
        if receipt, let job, job.state != "LANDED", job.state != "ALREADY_LANDED" {
            receiptLine = integration.state == "ON_UPSTREAM"
                ? words.receiptOn(main) : words.receiptOnBranch
        } else {
            receiptLine = nil
        }
        // A task on a line whose landing has not been queued yet says so, as the web does.
        let baselineWait = job?.blockingReason?.code == "WAITING_BASELINE"
        let summary = job?.blockingReason?.summary
        let check = LandingCheckCopy.Words(l10n)
        let reason = baselineWait ? [check.waiting, summary ?? "", check.resumes].joined(separator: "\n") : summary
            ?? (job == nil && integration.state == "QUEUED" ? words.waitingNotQueued : nil)
        return TaskLandingStatus(
            badge: badge,
            generation: job?.generation,
            step: step.map { job?.state == "RUNNING" ? $0 : words.stoppedWhile($0) },
            noReport: noReport, legacy: legacy,
            reason: reason,
            receipt: receiptLine,
            facts: facts(job, l10n: l10n),
            landingSessionId: job?.landingSessionId)
    }

    /// The six rows under the badge, from the job row's own columns.
    static func facts(_ job: LandTaskIntegrationView?, l10n: OrbitL10n = OrbitL10n(.en)) -> [TaskLandingStatus.Fact] {
        guard let job else { return [] }
        let words = TaskLandingCopy.Words(l10n)
        func time(_ iso: String?) -> String {
            guard let iso, let date = RelativeTime.parse(iso) else { return "—" }
            return l10n.language == .en ? instant.string(from: date) : l10n.formatDate(date, template: "MMMdjmmss")
        }
        let wait = job.waitMs.map { $0 < 1_000 ? "0s" : RelativeTime.span(Double($0) / 1_000) } ?? "0s"
        return [
            TaskLandingStatus.Fact(label: words.targetLabel, value: branch(job.targetRef)),
            TaskLandingStatus.Fact(label: words.queueWaitLabel, value: l10n.spanWords(wait)),
            TaskLandingStatus.Fact(label: words.queuedLabel, value: time(job.queuedAt)),
            TaskLandingStatus.Fact(label: words.startedLabel, value: time(job.startedAt)),
            TaskLandingStatus.Fact(label: words.heartbeatLabel, value: time(job.heartbeatAt)),
            TaskLandingStatus.Fact(label: words.finishedLabel, value: time(job.finishedAt)),
        ]
    }

    /// `refs/heads/project/x` as a branch is spoken of.
    public static func branch(_ ref: String) -> String {
        ref.replacingOccurrences(of: "refs/heads/", with: "")
    }

    /// One formatter for every fact instant, built once: the section redraws on each read.
    private static let instant: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US")
        f.dateFormat = "MMM d, h:mm:ss a"
        return f
    }()
}

import Foundation

// A run's session when the run did not get under way in it (board docs/mocks/scheduled-run-not-started ②③④).
// The words are the shared SCHEDULE_RUN_STATUS_COPY (src/shared/src/schedule.ts), each a catalog key, held to
// contracts/schedule.contract.json `runStatusCopy` and to this file by ScheduleRunStatusTests; the rules are the shared
// `scheduleRunStatusKind` and the text functions beside it. Change the contract, then this file, never this file alone.

public enum ScheduleRunStatusCopy {
    private typealias P = OrbitL10n.Projects
    public static let strip = P.scheduleRunStatusStrip
    public enum DidntRun {
        public static let title = P.scheduleRunStatusDidntRunTitle
        public static let notPickedUp = P.scheduleRunStatusDidntRunNotPickedUp
        public static let notPickedUpOnce = P.scheduleRunStatusDidntRunNotPickedUpOnce
        public static let full = P.scheduleRunStatusDidntRunFull
        public static let engineFailed = P.scheduleRunStatusDidntRunEngineFailed
        public static let engineFailedOnce = P.scheduleRunStatusDidntRunEngineFailedOnce
        public static let quota = P.scheduleRunStatusDidntRunQuota
        public static let cancelled = P.scheduleRunStatusDidntRunCancelled
        public static let nothingChanged = P.scheduleRunStatusDidntRunNothingChanged
        public static let gaveUp = P.scheduleRunStatusDidntRunGaveUp
        public static let nextRun = P.scheduleRunStatusDidntRunNextRun
    }
    public enum Queued {
        public static let title = P.scheduleRunStatusQueuedTitle
        public static let waited = P.scheduleRunStatusQueuedWaited
        public static let givesUp = P.scheduleRunStatusQueuedGivesUp
        /// "03:32 tomorrow": the deadline on another day.
        public static let deadline = P.scheduleRunStatusQueuedDeadline
    }
    public enum StartedOn {
        public static let title = P.scheduleRunStatusStartedOnTitle
        public static let body = P.scheduleRunStatusStartedOnBody
        public static let engineExited = P.scheduleRunStatusStartedOnEngineExited
        public static let notPickedUp = P.scheduleRunStatusStartedOnNotPickedUp
    }
    public enum Actions {
        public static let runNow = P.scheduleRunStatusActionsRunNow
        public static let openSchedule = P.scheduleRunStatusActionsOpenSchedule
        public static let cancelRun = P.scheduleRunStatusActionsCancelRun
        public static let openRun = P.scheduleRunStatusActionsOpenRun
    }

    /// Every key by its path in the contract's `runStatusCopy`.
    public static let contract: [String: String] = [
        "strip": strip,
        "didntRun.title": DidntRun.title,
        "didntRun.notPickedUp": DidntRun.notPickedUp,
        "didntRun.notPickedUpOnce": DidntRun.notPickedUpOnce,
        "didntRun.full": DidntRun.full,
        "didntRun.engineFailed": DidntRun.engineFailed,
        "didntRun.engineFailedOnce": DidntRun.engineFailedOnce,
        "didntRun.quota": DidntRun.quota,
        "didntRun.cancelled": DidntRun.cancelled,
        "didntRun.nothingChanged": DidntRun.nothingChanged,
        "didntRun.gaveUp": DidntRun.gaveUp,
        "didntRun.nextRun": DidntRun.nextRun,
        "queued.title": Queued.title,
        "queued.waited": Queued.waited,
        "queued.givesUp": Queued.givesUp,
        "queued.deadline": Queued.deadline,
        "startedOn.title": StartedOn.title,
        "startedOn.body": StartedOn.body,
        "startedOn.engineExited": StartedOn.engineExited,
        "startedOn.notPickedUp": StartedOn.notPickedUp,
        "actions.runNow": Actions.runNow,
        "actions.openSchedule": Actions.openSchedule,
        "actions.cancelRun": Actions.cancelRun,
        "actions.openRun": Actions.openRun,
    ]
}

public enum ScheduleRunStatus {
    private typealias C = ScheduleRunStatusCopy

    /// Which card a run's session shows, if any: ② didn't run, ③ queued behind a full runner, ④ started on a later try.
    public enum Kind: String, Sendable, Equatable { case didntRun, queuedFull, startedOn }

    private static let gaveUpStates: Set<String> = ["MISSED", "CANCELLED", "SKIPPED"]

    /// The card for this session of the run, or nil when its run reached its engine here (its report and composer are
    /// the session's own then), or is between tries with nothing to say yet. Web `scheduleRunStatusKind`.
    public static func kind(run: ScheduleRunView, status: ScheduleRunSessionStatus?) -> Kind? {
        guard let status, let thisTry = status.thisTry, thisTry >= 1, thisTry <= status.tries.count else { return nil }
        let mine = status.tries[thisTry - 1]
        if mine.reachedEngine { return nil }
        if status.gaveUpAt != nil, gaveUpStates.contains(run.state) { return .didntRun }
        if status.queue != nil, run.state == "RUNNING" { return .queuedFull }
        let current = run.sessionId.flatMap { id in status.tries.first { $0.sessionId == id } }
        if let current, current.sessionId != mine.sessionId, current.reachedEngine { return .startedOn }
        return nil
    }

    /// "Scheduled run · planned 03:32 · access Edit and land on main".
    public static func stripText(plannedAt: String, accessLevel: String, timezone: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.say(C.strip, [
            "planned": ScheduleDisplay.parse(plannedAt).map { ScheduleDisplay.localParts($0, timezone: timezone).time } ?? "",
            "access": ScheduleDisplay.accessCopy(accessLevel, l10n: l10n).label,
        ])
    }

    private static func time(_ iso: String, _ timezone: String) -> String {
        ScheduleDisplay.parse(iso).map { ScheduleDisplay.localParts($0, timezone: timezone).time } ?? ""
    }

    /// ② The reason a run did not run, as one sentence, then "Nothing was changed.".
    public static func didntRunReason(failureReason: String?, tries: Int, runner: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let n = ["runner": runner, "tries": String(tries)]
        let reason: String
        switch failureReason {
        case "RUNNER_FULL": reason = l10n.say(C.DidntRun.full, n)
        case "CANCELLED_BY_OWNER": reason = l10n.t(C.DidntRun.cancelled)
        case "QUOTA": reason = l10n.t(C.DidntRun.quota)
        case "ENGINE_CRASHED_BEFORE_START":
            reason = l10n.say(tries > 1 ? C.DidntRun.engineFailed : C.DidntRun.engineFailedOnce, n)
        default: reason = l10n.say(tries > 1 ? C.DidntRun.notPickedUp : C.DidntRun.notPickedUpOnce, n)
        }
        return l10n.say(ScheduleCopy.sentences, ["first": reason, "second": l10n.t(C.DidntRun.nothingChanged)])
    }

    public struct DidntRunText: Equatable, Sendable {
        public let title: String
        public let reason: String
        public let tries: [String]
        public let gaveUp: String?
        public let next: String?
    }

    /// ② The card's words: its title, reason, each try's time, when it gave up and the next run.
    public static func didntRunText(run: ScheduleRunView, status: ScheduleRunSessionStatus, runner: String,
                                    now: Date, timezone: String, l10n: OrbitL10n = OrbitL10n(.en)) -> DidntRunText {
        DidntRunText(
            title: l10n.t(C.DidntRun.title),
            reason: didntRunReason(failureReason: run.failureReason, tries: status.tries.count, runner: runner, l10n: l10n),
            tries: status.tries.map { time($0.startedAt, timezone) },
            gaveUp: status.gaveUpAt.map { l10n.say(C.DidntRun.gaveUp, ["time": time($0, timezone)]) },
            next: status.nextDueAt.flatMap(ScheduleDisplay.parse).map {
                l10n.say(C.DidntRun.nextRun, ["when": ScheduleDisplay.lowerDay(
                    ScheduleDisplay.whenText($0, now: now, timezone: timezone, l10n: l10n), l10n: l10n)])
            })
    }

    public struct QueuedText: Equatable, Sendable {
        public let title: String
        /// The queue's own sentence, said of the run.
        public let body: String
        /// "Waiting 1 h 12 min · gives up at 03:32 tomorrow".
        public let waited: String
    }

    /// ③ "Queued · runner full", the queue's sentence, and the wait with the deadline.
    public static func queuedText(gate: ScheduleRunQueueGate, machine: String?, now: Date, timezone: String,
                                  l10n: OrbitL10n = OrbitL10n(.en)) -> QueuedText {
        let waited = QueuedCapacity.waited(since: gate.since, now: now, l10n: l10n)
        let deadline: String = ScheduleDisplay.parse(gate.deadline).map { at in
            let t = ScheduleDisplay.localParts(at, timezone: timezone).time
            let day = ScheduleDisplay.dayText(at, now: now, timezone: timezone, l10n: l10n)
            return day == l10n.t(ScheduleCopy.Dates.today)
                ? t : l10n.say(C.Queued.deadline, ["time": t, "day": ScheduleDisplay.lowerDay(day, l10n: l10n)])
        } ?? ""
        return QueuedText(
            title: l10n.say(C.Queued.title, ["tag": QueuedCapacity.tag(reason: gate.queuedReason, l10n: l10n)]),
            body: QueuedCapacity.runText(gate, machine: machine, l10n: l10n),
            waited: waited.map { l10n.say(C.Queued.waited, ["waited": $0, "deadline": deadline]) }
                ?? l10n.say(C.Queued.givesUp, ["deadline": deadline]))
    }

    /// ④ "Started on try 3", and why this try stopped.
    public static func startedOnText(run: ScheduleRunView, status: ScheduleRunSessionStatus, engine: String,
                                     runner: String, timezone: String, l10n: OrbitL10n = OrbitL10n(.en)) -> (title: String, body: String)? {
        guard let index = status.tries.firstIndex(where: { $0.sessionId == run.sessionId }),
              let thisTry = status.thisTry, thisTry >= 1, thisTry <= status.tries.count else { return nil }
        let mine = status.tries[thisTry - 1]
        let n = String(index + 1)
        let why = mine.claimed ? l10n.say(C.StartedOn.engineExited, ["engine": engine])
                               : l10n.say(C.StartedOn.notPickedUp, ["runner": runner])
        return (l10n.say(C.StartedOn.title, ["try": n]),
                l10n.say(C.StartedOn.body, ["why": why, "try": n, "time": time(status.tries[index].startedAt, timezone)]))
    }
}

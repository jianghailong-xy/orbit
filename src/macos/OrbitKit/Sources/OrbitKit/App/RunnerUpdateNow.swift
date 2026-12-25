import Foundation

/// Update Now… (docs/runner-update-drain-design.md §2, D4): install the waiting release now,
/// interrupting the owner's turns in flight, which continue once the runner is back — the web's
/// `runnerUpdateNow.ts`. The words are `RunnerPageCopy`'s, held to the web's by
/// `RunnerPageCopyParityTests`.
public enum RunnerUpdateNow {
    /// Declared by a runner that honours Update Now (@orbit/shared `SELF_UPDATE_NOW_V1`). The control
    /// plane refuses Update Now for a runner without it.
    public static let capability = "self-update-now/v1"

    /// Whether this runner takes the owner's Update Now: it says it does, and has a release waiting
    /// (available, draining or postponed).
    public static func offered(_ runner: Runner) -> Bool {
        guard runner.capabilities?.contains(capability) == true,
              let report = runner.selfUpdate, report.targetVersion?.isEmpty == false else { return false }
        return report.phase == "available" || report.phase == "draining" || report.phase == "postponed"
    }

    /// The request is one timestamp the runner's next heartbeat takes, and its report (phase
    /// `restarting`) the answer: once taken, the runners are read again this often, for up to `answerWait`,
    /// so the Update card turns to Restarting without a pull.
    public static let answerPollInterval: TimeInterval = 2
    public static let answerWait: TimeInterval = 30

    /// Whether the runner has answered an Update Now: it no longer reports a release waiting.
    public static func answered(_ runner: Runner?) -> Bool {
        guard let runner else { return true }
        return !offered(runner)
    }

    /// What the confirmation asks (board 3 ⑧, board 5): the question, what it does, the turns it
    /// interrupts and how long each has run, the jobs note, and the red button's cost.
    public struct Confirmation: Equatable, Sendable {
        public let title: String
        public let body: String
        public let turns: [RunnerPageFormat.UpdateCard.Turn]
        /// Only when it interrupts something, as the web draws it.
        public let jobsNote: String?
        public let confirm: String
        public let version: String
        /// ` · ` in the reader's language.
        public var separator: String = RunnerPageCopy.RUNNER_LINE_SEPARATOR

        /// The whole question as one text, for an alert's message: the body, a line per turn
        /// (`Backfill missing shard rows · running 1 h 52 min`), then the jobs note.
        public var message: String {
            var paragraphs = [body]
            if !turns.isEmpty {
                paragraphs.append(turns.map { turn in
                    [turn.title, turn.running].compactMap { $0 }.joined(separator: separator)
                }.joined(separator: "\n"))
            }
            if let jobsNote { paragraphs.append(jobsNote) }
            return paragraphs.joined(separator: "\n\n")
        }
    }

    /// The confirmation for `runner`, read as of `now` so each turn's `running 47 min` is as of the
    /// press. `machine` is the name the reader knows the runner by.
    public static func confirmation(_ runner: Runner, machine: String, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> Confirmation {
        let version = runner.selfUpdate?.targetVersion ?? ""
        let turns = RunnerPageFormat.updateTurns(runner, now: now, l10n: l10n)
        return Confirmation(title: RunnerPageCopy.runnerUpdateNowTitle(runner: machine, l10n: l10n),
                            body: RunnerPageCopy.runnerUpdateNowBody(version: version, turns: turns.count, l10n: l10n),
                            turns: turns,
                            jobsNote: turns.isEmpty ? nil : RunnerPageCopy.updateNowJobsNote(l10n),
                            confirm: RunnerPageCopy.runnerUpdateNowConfirm(turns: turns.count, l10n: l10n),
                            version: version, separator: RunnerPageCopy.lineSeparator(l10n))
    }

    /// The body of POST /runners/:id/self-update/now: the owner's explicit "interrupt these turns".
    public static let request = RunnerSelfUpdateNowRequest(interruptTurns: true)

    // MARK: the transcript (D4)

    /// The interrupt event's reason for a turn the owner's Update Now stopped (@orbit/shared
    /// `RUNNER_UPDATE_INTERRUPT_REASON`), beside `runner_restart`.
    public static let interruptReason = "runner_update"

    /// The first sentence of the turn Orbit sends a session whose turn Update Now interrupted
    /// (@orbit/shared `RUNNER_UPDATE_RESUME_NOTE`).
    public static let resumeNote = "The runner update interrupted this turn; continue."

    /// Whether a user turn is the one Orbit sent to continue a turn the owner's Update Now cut: it
    /// opens with `[Orbit] ` and the note. Drawn as one Orbit line, not the owner's bubble.
    public static func isResume(_ text: String?) -> Bool {
        text?.hasPrefix("[Orbit] \(resumeNote)") == true
    }

    /// The line a resume turn is drawn as; nil for every other turn.
    public static func resumeLine(_ text: String?) -> String? {
        isResume(text) ? resumeNote : nil
    }
}

/// The choices between the sentences RunnerPageCopy declares one by one (as web's runnerCopy.ts does, which
/// RunnerPageCopyParityTests reads sentence by sentence): kept out of RunnerPageCopy.swift, as the web
/// keeps them out of runnerCopy.ts (runnerUpdateNow.ts, runnerUpdateCard.ts).
extension RunnerPageCopy {
    /// How long the Updated card stays: a day, then About's Last Update says it (board 4).
    public static let RUNNER_UPDATE_TAG_UPDATED_HOURS = 24

    /// Restarting for the owner's Update Now: `2 interrupted turns continue once it is back. Usually under a minute.`
    public static func runnerUpdateRestartingBodyInterrupted(turns: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        turns == 1 ? updateRestartingBodyOne(l10n) : runnerUpdateRestartingBodyMany(turns: turns, l10n: l10n)
    }

    /// `34 s`, `1 min 12 s`, `2 min`.
    public static func runnerUpdateTook(seconds: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if seconds < 60 { return runnerUpdateTookSeconds(seconds: seconds, l10n: l10n) }
        let rest = seconds % 60
        return rest > 0 ? runnerUpdateTookMinutesSeconds(minutes: seconds / 60, seconds: rest, l10n: l10n)
            : runnerUpdateTookMinutes(minutes: seconds / 60, l10n: l10n)
    }

    /// `Took 34 s. 2 interrupted turns resumed.`; either half alone when the runner measured only that.
    public static func runnerUpdateUpdatedBody(took: String?, interruptedTurns: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var parts: [String] = []
        if let took { parts.append(runnerUpdateUpdatedTook(took: took, l10n: l10n)) }
        if interruptedTurns == 1 {
            parts.append(updateResumedOne(l10n))
        } else if interruptedTurns > 1 {
            parts.append(runnerUpdateResumedMany(turns: interruptedTurns, l10n: l10n))
        }
        return parts.joined(separator: " ")
    }

    /// The confirmation's first paragraph, by how many turns it interrupts.
    public static func runnerUpdateNowBody(version: String, turns: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if turns == 0 { return runnerUpdateNowBodyNone(version: version, l10n: l10n) }
        return turns == 1 ? runnerUpdateNowBodyOne(version: version, l10n: l10n) : runnerUpdateNowBodyMany(version: version, l10n: l10n)
    }

    /// The red button: `Interrupt 2 Turns and Update`; with nothing running, `Update Now`.
    public static func runnerUpdateNowConfirm(turns: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if turns == 0 { return updateNowConfirm(l10n) }
        return turns == 1 ? updateNowConfirmOne(l10n) : runnerUpdateNowConfirmMany(turns: turns, l10n: l10n)
    }

    /// The transcript's line for an interrupt the owner's Update Now made.
    public static func runnerUpdateInterruptedLine(version: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        version.map { runnerUpdateInterruptedTo(version: $0, l10n: l10n) } ?? updateInterrupted(l10n)
    }
}

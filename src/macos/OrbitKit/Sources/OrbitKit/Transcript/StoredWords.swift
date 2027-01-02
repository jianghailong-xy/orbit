import Foundation

/// Canonical English strings and notice kinds emitted by the runner that views localize and act on.
public enum TranscriptNotice {
    public static let stepsIncompleteKind = "antigravity-steps-incomplete"
    public static let stepsIncomplete = "Antigravity ended this turn with steps still in progress."
}

/// The lines the transcript's fold writes in English and keeps as text, in the reader's language: its views
/// draw them through here. An engine's or the server's own words are themselves.
extension OrbitL10n {
    /// An error, a notice, or why a message was not sent.
    public func storedLine(_ line: String) -> String {
        switch line {
        case TurnOutcome.endedWithoutReply: return t(OrbitL10n.Sessions.transcriptTurnEndedWithoutReply)
        case UserBubble.notAnsweredReason: return t(OrbitL10n.Sessions.messageNotAnswered)
        case UnsentSend.closedBeforeAnswerReason: return t(OrbitL10n.Sessions.messageAppClosed)
        case RunnerUpdateNow.resumeNote: return t(OrbitL10n.Sessions.transcriptRunnerUpdateResume)
        case TranscriptNotice.stepsIncomplete: return t(OrbitL10n.Sessions.transcriptStepsIncomplete)
        default: return withheldDiffs(line) ?? line
        }
    }

    /// A diagnostic row's label, `Startup · mcp · E_TIMEOUT`: the phase is Orbit's word, the rest the engine's.
    public func diagnosticLabel(_ label: String) -> String {
        let startup = OrbitL10n(.en).t(OrbitL10n.Sessions.transcriptDiagnosticStartup)
        guard label == startup || label.hasPrefix(startup + " · ") else { return label }
        return t(OrbitL10n.Sessions.transcriptDiagnosticStartup) + label.dropFirst(startup.count)
    }

    /// Where an attachment whose bytes have gone stands, `Expired Dec 2`. English is `EvidenceFiles`' own line.
    public func expiredLine(_ at: String?, now: Date = Date()) -> String {
        guard language != .en else { return EvidenceFiles.expiredLine(at, now: now) }
        guard let at, let date = RelativeTime.parse(at) else { return t(OrbitL10n.Sessions.transcriptExpired) }
        let sameYear = Calendar.current.isDate(date, equalTo: now, toGranularity: .year)
        return t(OrbitL10n.Sessions.transcriptExpiredOn, ["date": .text(formatDate(date, template: sameYear ? "MMMd" : "yMMMd"))])
    }

    private func withheldDiffs(_ line: String) -> String? {
        let key = OrbitL10n.Sessions.transcriptDiffsWithheld
        guard line.hasPrefix("Orbit held back the diff"),
              let count = line.split(separator: " ").lazy.compactMap({ Int($0) }).first,
              line == OrbitL10n(.en).t(key, ["count": .number(count)]) else { return nil }
        return t(key, ["count": .number(count)])
    }
}

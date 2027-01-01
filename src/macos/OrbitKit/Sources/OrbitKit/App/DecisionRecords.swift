import Foundation

/// The phone's rule for evidence decisions an agent recorded one after another: with nothing between
/// them they are one card, a row each, and a row opens to its note and files. One on its own keeps
/// its own card, and so does a person's decision: who decided stays on the face of it.
public enum DecisionRecords {
    /// How many rows a card shows before the earlier ones fold: the latest are the ones asked about.
    public static let shown = 4

    public struct Run: Equatable, Sendable {
        /// The row id of the run's first record: where the one card is drawn.
        public let headID: String
        /// Every record's row id, first to last.
        public let memberIDs: [String]
        public let decided: [RecordedEvidenceDecision]
    }

    public static func runs(_ rows: [TranscriptRow]) -> [Run] {
        var runs: [Run] = []
        var pending: [(id: String, decided: RecordedEvidenceDecision)] = []
        func close() {
            if pending.count > 1 {
                runs.append(Run(headID: pending[0].id, memberIDs: pending.map(\.id), decided: pending.map(\.decided)))
            }
            pending = []
        }
        for row in rows {
            if case .decisionCard(let card) = row, case .evidenceDecisionReceipt(let decided) = card.kind,
               decided.recordedByAgent {
                pending.append((row.id, decided))
            } else {
                close()
            }
        }
        close()
        return runs
    }

    /// The rows drawn: a run keeps its first record's row, which draws the card, and drops the rest.
    public static func fold(_ rows: [TranscriptRow], runs: [Run]) -> [TranscriptRow] {
        let hidden = Set(runs.flatMap { $0.memberIDs.dropFirst() })
        guard !hidden.isEmpty else { return rows }
        return rows.filter { !hidden.contains($0.id) }
    }

    public static func heading(_ decided: [RecordedEvidenceDecision], l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.evidenceRecordsHeading, ["count": .number(decided.count)])
    }

    /// From the first to the last, and how many were confirmed; what was sent back is its own line of
    /// ink (`sentBack`).
    public static func summary(_ decided: [RecordedEvidenceDecision], now: Date = Date(),
                               l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let first = decided.first, let last = decided.last else { return "" }
        let confirmed = decided.filter { $0.decision == .confirm }.count
        var parts = [l10n.t(OrbitL10n.Projects.evidenceRecordsSpan,
                            ["from": .text(EvidenceDecisions.receiptTime(first.decidedAt, now: now, l10n: l10n)),
                             "to": .text(EvidenceDecisions.receiptTime(last.decidedAt, now: now, l10n: l10n))])]
        if confirmed == decided.count {
            parts.append(l10n.t(OrbitL10n.Projects.evidenceRecordsAllConfirmed))
        } else if confirmed > 0 {
            parts.append(l10n.t(OrbitL10n.Projects.evidenceRecordsConfirmed, ["count": .number(confirmed)]))
        }
        return parts.joined(separator: " · ")
    }

    /// "1 sent back", or nil when none was.
    public static func sentBack(_ decided: [RecordedEvidenceDecision], l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let count = decided.filter { $0.decision != .confirm }.count
        return count == 0 ? nil : l10n.t(OrbitL10n.Projects.evidenceRecordsSentBack, ["count": .number(count)])
    }

    /// The records folded above the latest `shown`.
    public static func earlier(_ decided: [RecordedEvidenceDecision]) -> [RecordedEvidenceDecision] {
        Array(decided.dropLast(shown))
    }
}

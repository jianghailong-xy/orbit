import Foundation

// How a task's detail says a row is judged: which method settles it, and — on the rows that have no
// work of their own — the check that does it. Both clients render this; the words are hand-mirrored
// from the browser's `components/TaskDetailPanel.tsx` and pinned there by
// `TaskJudgmentCopyParityTests`, because the two share no compiler and a sentence reworded at one
// end simply never appears at the other.

/// The browser's declarations, sentence for sentence, as catalog keys; `Words` reads them in one
/// language and the static members are the English ones.
public enum TaskJudgmentCopy {
    /// The judgment each completion criterion declares, as the chip's catalog key
    /// (`COMPLETION_CRITERION_CHIP`). Keyed on the criterion because that is what a criterion is for:
    /// who settles the task, which is a different question from whether the task has work to do
    /// (`completionPolicy`).
    public static let completionCriterionChipKey: [String: String] = [
        "EXECUTABLE": OrbitL10n.Sessions.approvalBatchJudgedCommand,
        "VERIFICATION": OrbitL10n.Sessions.approvalBatchJudgedCheck,
        "EVIDENCE_JUDGMENT": OrbitL10n.Sessions.approvalBatchJudgedEvidence,
        "OWNER_CONFIRMED": OrbitL10n.Sessions.approvalBatchJudgedOwner,
    ]

    /// The hint under the button, per state of the check that settles the row (`VERIFICATION_SUBJECT_HINT`).
    public static let verificationSubjectHintKey: [String: String] = [
        "MISSING": OrbitL10n.Projects.taskGateMissing,
        "PENDING": OrbitL10n.Projects.taskGatePending,
        "RUNNING": OrbitL10n.Projects.taskGateRunning,
        "BLOCKED": OrbitL10n.Projects.taskGateBlocked,
        "FAILED": OrbitL10n.Projects.taskGateFailed,
        "PASSED": OrbitL10n.Projects.taskGatePassed,
    ]

    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        /// What the header button on a row with no work of its own says instead of Run.
        ///
        /// One statement for every state, because that statement is what the button cannot do: nothing
        /// here starts a run and nothing here can be pressed. It used to be the verifier's state, which
        /// read as a document the reader was being asked to fetch. What the check is doing is a fact
        /// about the check, and it is said where the check itself is shown: the card below.
        public var gateActionLabel: String { l10n.t(OrbitL10n.Projects.taskGateAction) }

        /// The chip under the title of a row that has no work of its own — the thing that is true of it
        /// and was nowhere on the page: no run of it can settle it.
        public var gateChip: String { l10n.t(OrbitL10n.Projects.taskGateChip) }

        public var completionCriterionChip: [String: String] {
            TaskJudgmentCopy.completionCriterionChipKey.mapValues { l10n.t($0) }
        }
        public var verificationSubjectHint: [String: String] {
            TaskJudgmentCopy.verificationSubjectHintKey.mapValues { l10n.t($0) }
        }

        /// The card that names the check, the way into it, and the empty state a row with no check left
        /// reads — the same sentence its header hint carries, so the two cannot send a reader to
        /// different places.
        public var verifierCardHeading: String { l10n.t(OrbitL10n.Projects.taskVerifierHeading) }
        public var verifierCardEntry: String { l10n.t(OrbitL10n.Projects.taskVerifierView) }
        public var verifierCardEmpty: String { l10n.t(OrbitL10n.Projects.taskGateMissing) }
    }
    private static let en = Words(OrbitL10n(.en))

    public static var gateActionLabel: String { en.gateActionLabel }
    public static var gateChip: String { en.gateChip }
    public static var completionCriterionChip: [String: String] { en.completionCriterionChip }
    public static var verificationSubjectHint: [String: String] { en.verificationSubjectHint }
    public static var verifierCardHeading: String { en.verifierCardHeading }
    public static var verifierCardEntry: String { en.verifierCardEntry }
    public static var verifierCardEmpty: String { en.verifierCardEmpty }
}

extension OrbitL10n {
    /// How a task's detail says a row is judged, in this language.
    public var taskJudgment: TaskJudgmentCopy.Words { TaskJudgmentCopy.Words(self) }
}

/// The chip under a row's title, or null on a row that declares no judgment method.
public struct TaskJudgmentChip: Equatable, Sendable {
    /// A row with no work of its own, drawn apart from the method chips.
    public let isGate: Bool
    public let text: String
}

/// How the check that settles a row stands, in the card's three words. A verdict is the conclusion;
/// a check that has not written one yet reads Open whatever its run is doing, because whether a
/// conclusion exists is the only thing this badge answers.
public enum VerifierOutcome: String, Sendable, Equatable, CaseIterable {
    case pass, fail, open

    public var label: String { label(OrbitL10n(.en)) }

    public func label(_ l10n: OrbitL10n) -> String {
        switch self {
        case .pass: return l10n.t(OrbitL10n.Projects.taskVerifierPass)
        case .fail: return l10n.t(OrbitL10n.Projects.taskVerifierFail)
        case .open: return l10n.t(OrbitL10n.Common.statusOpen)
        }
    }

    /// The pill the card draws it as, in the app's own state vocabulary: a conclusion that is good,
    /// one that is bad, or none yet.
    var pillKind: TaskPillKind {
        switch self {
        case .pass: return .done
        case .fail: return .failed
        case .open: return .open
        }
    }

    public static func of(_ verifier: TaskVerifierRef) -> VerifierOutcome {
        switch verifier.verdict {
        case "PASS":              return .pass
        case "FAIL", "INCONCLUSIVE": return .fail
        default:                  return .open
        }
    }
}

public enum TaskJudgment {
    /// The row a completion declaration owns: nothing dispatches it, because it has no work of its
    /// own. Clause for clause the server's Ready predicate (`manualRunnableTaskSql`) and the
    /// browser's `taskStartOwnedByCompletionDeclaration`.
    ///
    /// `completionCriterion` is deliberately not asked. A VERIFICATION criterion says an independent
    /// verdict settles this task — who finishes it, not whether it has anything to run — so a row
    /// can perfectly well run and still need another session to check it.
    public static func isGateRow(_ task: TaskItem) -> Bool {
        task.completionPolicy == "VERIFICATION_PASSED" && task.verifiesTaskId == nil
    }

    /// The chip under a row's title: a gate row says the thing that is true of it, and every other
    /// row names the method that settles it. Null on a row that declares no criterion — every write
    /// door requires one, so those predate the rule, and naming a method nobody declared would be
    /// the same kind of guess this whole surface exists to stop making.
    public static func chip(_ task: TaskItem, inTeam: Bool = false, l10n: OrbitL10n = OrbitL10n(.en)) -> TaskJudgmentChip? {
        if isGateRow(task) { return TaskJudgmentChip(isGate: true, text: l10n.taskJudgment.gateChip) }
        if inTeam, task.completionCriterion == OwnerConfirmations.ownerConfirmedCriterion {
            return TaskJudgmentChip(isGate: false, text: TeamAccounts.judgedByInCharge)
        }
        guard let key = TaskJudgmentCopy.completionCriterionChipKey[task.completionCriterion ?? ""] else {
            return nil
        }
        return TaskJudgmentChip(isGate: false, text: l10n.t(key))
    }

    /// The check as the card's badge: the same pill every other state in the app is drawn with, so
    /// a reader compares it against the row's own status without learning a second vocabulary.
    public static func pill(_ verifier: TaskVerifierRef, l10n: OrbitL10n = OrbitL10n(.en)) -> TaskPill {
        let outcome = VerifierOutcome.of(verifier)
        return TaskPill(kind: outcome.pillKind, label: outcome.label(l10n))
    }

    /// The hint under the header button on a gate row. An unknown state — a newer server's — gets
    /// the generic wording rather than nothing.
    ///
    /// The browser has one more sentence, for a DONE subject whose check has passed: the detail
    /// actions here draw no button at all once a task is DONE, so no reader is left waiting on an
    /// explanation of a press that is not on screen.
    public static func gateHint(_ verificationState: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(TaskJudgmentCopy.verificationSubjectHintKey[verificationState ?? "PENDING"]
               ?? OrbitL10n.Projects.taskGatePending)
    }
}

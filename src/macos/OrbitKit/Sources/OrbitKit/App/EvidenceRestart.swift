import Foundation

/* ─────────────────────────────────────────────────────────────────────────────────────────────
   RESTART THE TASK — THE OWNER'S ONE PRESS ON EVIDENCE NOBODY ELSE CAN MOVE
   ─────────────────────────────────────────────────────────────────────────────────────────────

   docs/evidence-always-has-an-addressee-design.md §3, D2 = A. A revision that can no longer be
   decided (its standard was reworded or deleted, or the task moved) goes to the task's live run, or
   to an Automatic project's coordinator. Only when there is neither does the owner's pending read
   carry it, in `waitingOnYou`, with `ownerAction: RESTART_TASK` — and then the owner's card offers
   the one thing the owner can do: start the task, so a new run files evidence against the standard
   it is held to now.

   It is a Run press, not a decision: `POST /tasks/:taskId/evidence/:revision/restart` with the Run
   press's `triggerId`. The server asks its own placement again at the press and refuses with 409
   `EVIDENCE_RESTART_NOT_OFFERED` once the row is no longer the owner's to move.

   The words are the web's catalog keys (`EvidenceRestartAction.tsx`) and Android's, all three pinned by
   `src/shared/src/evidence-restart-copy.fixture.json` (`EvidenceRestartCopyParityTests`).
   ───────────────────────────────────────────────────────────────────────────────────────────── */

/// The body of one Restart press: the Run press's own name for it (`RunTaskRequest`).
public struct EvidenceRestartRequest: Codable, Equatable, Sendable {
    public let triggerId: String

    public init(triggerId: String) {
        self.triggerId = triggerId
    }
}

/// What the restart door returns once it has started the task. Only the address is read back.
public struct EvidenceRestartResult: Codable, Equatable, Sendable {
    public let taskId: String
    public let evidenceRevision: String
    public let action: String
}

public enum EvidenceRestart {

    /// The `ownerAction` value that offers this press, in the server's spelling.
    public static let ownerAction = "RESTART_TASK"
    /// The server's code for a press that is no longer offered.
    public static let notOfferedCode = "EVIDENCE_RESTART_NOT_OFFERED"

    // MARK: the copy (`evidence-restart-copy.fixture.json`)

    /// The card's words in one UI language, from the web's catalog keys (`projects.evidenceRestart…`);
    /// the statics below are the English ones the fixture pins.
    public struct Words: Sendable {
        private let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        /// The button (`projects.evidenceRestartAction`).
        public var action: String { l10n.t(OrbitL10n.Projects.evidenceRestartAction) }
        /// What the press does, above it (`projects.evidenceRestartExplanation`).
        public var explanation: String { l10n.t(OrbitL10n.Projects.evidenceRestartExplanation) }
        /// The line that replaces the button once the task is started (`projects.evidenceRestartStarted`).
        public var started: String { l10n.t(OrbitL10n.Projects.evidenceRestartStarted) }
        /// A refusal's title, and the one for a row that moved on.
        public var refused: String { l10n.t(OrbitL10n.Projects.evidenceRestartRefused) }
        public var stale: String { l10n.t(OrbitL10n.Projects.evidenceRestartStale) }
        /// The card's heading: the web strip's group label, `WAITING_ON_YOU_LABEL`.
        public var heading: String { l10n.t(OrbitL10n.Sessions.ownerRequestWaitingOnYou) }
    }
    private static let en = Words(OrbitL10n(.en))

    public static let action = en.action
    public static let explanation = en.explanation
    public static let started = en.started
    public static let refused = en.refused
    public static let stale = en.stale
    public static let heading = en.heading

    // MARK: which rows offer it

    /// The rows this reader is offered Restart the task on: `waitingOnYou` rows carrying the action.
    /// The server already places them only where the owner reads the task's work, so nothing more is
    /// filtered here.
    public static func rows(queue: EvidenceDecisionQueue?) -> [EvidenceDecisionRow] {
        (queue?.waitingOnYou ?? []).filter(offers)
    }

    /// Whether this row offers the press. An `ownerAction` this build does not know offers nothing.
    public static func offers(_ row: EvidenceDecisionRow) -> Bool {
        row.ownerAction == ownerAction
    }

    // MARK: the press

    /// The path one press is made at, for the revision the row was read at.
    public static func path(taskID: String, evidenceRevision: String) -> String {
        "tasks/\(taskID)/evidence/\(evidenceRevision)/restart"
    }

    /// What a refusal says: out of date when the server's code means the row moved on, plain
    /// otherwise. The server's own message is shown beside it (`APIClient.failureReason`).
    public static func refusalTitle(_ error: Error, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        isNotOffered(error) ? Words(l10n).stale : Words(l10n).refused
    }

    /// Whether the server refused because the row is no longer the owner's to move.
    public static func isNotOffered(_ error: Error) -> Bool {
        guard case .http(let status, let body)? = error as? APIError, status == 409, let body,
              let data = body.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return false }
        return object["code"] as? String == notOfferedCode
    }
}

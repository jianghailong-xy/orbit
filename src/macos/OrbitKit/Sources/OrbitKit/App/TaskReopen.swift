import Foundation

// Taking a stopped task back to Open, in place — the native half of the door the browser's task
// panel and the CLI open (`components/TaskDetailPanel.tsx`, `src/runner-go/task_reopen.go`).
//
// The words below are hand-mirrored from that panel's declarations and pinned by
// `TaskJudgmentCopyParityTests`, for the reason that file gives: the two clients share no compiler,
// so a sentence reworded at one end simply never appears at the other. One web string is
// deliberately NOT mirrored — the toast that confirms the write, which has no counterpart here
// because no task mutation in this app toasts; the row redrawing is the answer.

public enum TaskReopenCopy {
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        /// The button, and the labels of the question it opens.
        public var actionLabel: String { l10n.t(OrbitL10n.Projects.taskReopenAction) }
        public var modalTitle: String { l10n.t(OrbitL10n.Projects.taskReopenTitle) }
        public var modalOK: String { l10n.t(OrbitL10n.Sessions.ownerRequestReopen) }

        /// What the write does, and what it deliberately leaves alone.
        public var modalBody: String { l10n.t(OrbitL10n.Projects.taskReopenExplain) }

        /// Said only of a task filed under a project: the project's own status is a projection of the
        /// work under it, so this is the sentence that says reopening has a consequence outside the row.
        public var modalProject: String { l10n.t(OrbitL10n.Projects.taskReopenProject) }

        /// Said only of a row that carries a retirement, and the reason this door exists: a replaced
        /// attempt cannot be run again until the record is gone.
        public var modalRetired: String { l10n.t(OrbitL10n.Projects.taskReopenRetired) }
    }
    private static let en = Words(OrbitL10n(.en))

    public static var actionLabel: String { en.actionLabel }
    public static var modalTitle: String { en.modalTitle }
    public static var modalOK: String { en.modalOK }
    public static var modalBody: String { en.modalBody }
    public static var modalProject: String { en.modalProject }
    public static var modalRetired: String { en.modalRetired }
}

/// Reopening a stopped task, in place.
public enum TaskReopen {
    /// The statuses the press is offered on: the work has stopped. The same three the browser's
    /// `REOPENABLE_STATUSES` lists — an open task is already open, and the verb there would be a
    /// second name for a state it is in.
    public static let statuses: Set<TaskStatus> = [.done, .cancelled, .failed]

    public static func isOffered(_ task: TaskItem) -> Bool { statuses.contains(task.status) }

    /// The question's sentences, in the order they are read. The two conditional ones are
    /// conditional because the two facts are — and an empty string reads as absent, so a server
    /// that spells "none" that way does not produce a sentence about nothing.
    public static func paragraphs(_ task: TaskItem?, l10n: OrbitL10n = OrbitL10n(.en)) -> [String] {
        paragraphs(projectId: task?.projectId, terminalReason: task?.terminalReason, l10n: l10n)
    }

    /// The same question from the two facts it turns on, for a surface that holds no task row — a
    /// confirmation receipt's Reopen task (docs/owner-confirmation-review-contract.md §9 L4).
    public static func paragraphs(projectId: String?, terminalReason: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> [String] {
        let copy = TaskReopenCopy.Words(l10n)
        var out = [copy.modalBody]
        if projectId?.isEmpty == false { out.append(copy.modalProject) }
        if terminalReason?.isEmpty == false { out.append(copy.modalRetired) }
        return out
    }

    /// The write itself, spelled once for this client.
    ///
    /// `status: OPEN` alone is refused on a row that carries a retirement — the rows this door
    /// exists for — so both retirement fields go out as an explicit null in the SAME request, which
    /// is what `TasksService.update`'s SU4 guard asks for. The same three fields are spelled at the
    /// other doors (`src/runner-go/task_reopen.go` for MCP and the CLI, the browser's
    /// `reopenMutationOptions`), because they are three transports onto one server rule rather than
    /// three rules.
    public static var request: UpdateTaskRequest {
        UpdateTaskRequest(status: .open, supersededByTaskId: .clear, terminalReason: .clear)
    }
}

extension OrbitL10n {
    /// Reopening a task, in this language.
    public var taskReopen: TaskReopenCopy.Words { TaskReopenCopy.Words(self) }
}

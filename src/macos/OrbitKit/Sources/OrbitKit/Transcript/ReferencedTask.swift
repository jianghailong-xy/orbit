/// The shared mapping from a task lifecycle status to its pill style and label, in the web pill's
/// catalog words (`TaskStatusPill.tsx`'s `STATUS_PILL`, `common.status*`).
public enum ReferencedTaskNote {
    public static func pill(status: String, l10n: OrbitL10n = OrbitL10n(.en)) -> TaskPill {
        switch TaskStatus(rawValue: status) {
        case .done:       return TaskPill(kind: .done, label: l10n.t(OrbitL10n.Common.statusDone))
        case .inProgress: return TaskPill(kind: .inProgress, label: l10n.t(OrbitL10n.Common.statusInProgress))
        case .open:       return TaskPill(kind: .open, label: l10n.t(OrbitL10n.Common.statusOpen))
        case .failed:     return TaskPill(kind: .failed, label: l10n.t(OrbitL10n.Common.statusFailed))
        case .cancelled:  return TaskPill(kind: .cancelled, label: l10n.t(OrbitL10n.Common.statusCancelled))
        case nil:         return TaskPill(kind: .open, label: status)
        }
    }

    /// The pill with the task list's live overlays first, as `TaskListLogic.overlayPill` reads them:
    /// a RUNNING session on the task, or a PENDING one with none running, outranks the lifecycle.
    public static func pill(status: String, running: Bool, queued: Bool,
                            l10n: OrbitL10n = OrbitL10n(.en)) -> TaskPill {
        if running { return TaskPill(kind: .running, label: l10n.t(OrbitL10n.Common.running)) }
        if queued { return TaskPill(kind: .queued, label: l10n.t(OrbitL10n.Sessions.displayQueued)) }
        return pill(status: status, l10n: l10n)
    }

    /// A pill's word in the reader's language, read from its kind: the web pill's words
    /// (`taskStatusLabel`). An open pill that carries a status this build does not know keeps that
    /// status's own name.
    public static func label(_ pill: TaskPill, l10n: OrbitL10n) -> String {
        switch pill.kind {
        case .running:    return l10n.t(OrbitL10n.Common.running)
        case .queued:     return l10n.t(OrbitL10n.Sessions.displayQueued)
        case .done:       return l10n.t(OrbitL10n.Common.statusDone)
        case .inProgress: return l10n.t(OrbitL10n.Common.statusInProgress)
        case .failed:     return l10n.t(OrbitL10n.Common.statusFailed)
        case .cancelled:  return l10n.t(OrbitL10n.Common.statusCancelled)
        case .open:
            return pill.label == OrbitL10n(.en).t(OrbitL10n.Common.statusOpen) ? l10n.t(OrbitL10n.Common.statusOpen) : pill.label
        }
    }

}

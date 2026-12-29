import Foundation

/// What the iPad's right-hand project column says (docs/mocks/ipad-right-sidebar, option A): the
/// progress under its header, and its rows' titles and times cut to what the narrow column needs.
public enum SessionProjectColumn {
    /// "45 of 56 done", with "2 running" and "1 failed" only while there are any.
    public struct Progress: Equatable, Sendable {
        public let done: String
        public let running: String?
        public let failed: String?
    }

    public static func progress(_ counts: ProjectSidebarTaskCounts, running: Int,
                                l10n: OrbitL10n = OrbitL10n(.en)) -> Progress {
        Progress(
            done: l10n.t(OrbitL10n.Sessions.subagentDoneOf,
                         ["done": .text("\(counts.done)"), "total": .text("\(counts.total)")]),
            running: running > 0 ? l10n.t(OrbitL10n.Sessions.displayCountRunning, ["count": .text("\(running)")]) : nil,
            failed: counts.failed > 0
                ? l10n.t(OrbitL10n.Sessions.displayCountFailed, ["count": .text("\(counts.failed)")]) : nil)
    }

    /// The coordinator is named by its role, since the column's header already names the project, and
    /// a task's run by its task, without the "Task: " every one of them would start with.
    public static func title(for session: Session, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if session.projectMembership?.role == .coordinator { return SessionProjectCopy.Words(l10n).coordinatorSection }
        let title = session.title ?? l10n.t(OrbitL10n.Sessions.listUntitled)
        guard session.taskId != nil, title.hasPrefix("Task: ") else { return title }
        return String(title.dropFirst("Task: ".count))
    }

    /// The list's own time without its " ago": "40m", "1d".
    public static func time(_ listed: String) -> String {
        listed.hasSuffix(" ago") ? String(listed.dropLast(" ago".count)) : listed
    }
}

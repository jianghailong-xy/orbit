import Foundation

/// The words of the Tasks card above a session's composer (Tasks created here, merged with the tasks
/// the session's watches wait on — `SessionTaskCard`), and the sentence its
/// collapsed row writes. The browser writes the same ones (`SESSION_CREATED_TASKS_COPY` and
/// `createdTasksCountLine` in `@orbit/shared`, by the same catalog keys), and both ends are proved against one set of cases,
/// `src/shared/src/session-created-tasks.fixture.json` — see `SessionCreatedTasksCopyParityTests`.
public enum SessionCreatedTasksCopy {
    /// The card's words in one language, by the catalog keys the browser's strip draws them from
    /// (`SessionCreatedTasksStrip.tsx`, the Tasks page's `projects.listCreatedIn` chip).
    public struct Words: Sendable {
        private let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        public var title: String { l10n.t(OrbitL10n.Sessions.transcriptTasks) }
        public var openProject: String { l10n.t(OrbitL10n.Sessions.transcriptTasksOpenProject) }
        /// Where a watched task created elsewhere would say its age.
        public var elsewhere: String { l10n.t(OrbitL10n.Sessions.transcriptTasksElsewhere) }
        /// The eye a watched row carries.
        public var watching: String { l10n.t(OrbitL10n.Sessions.transcriptTasksWatching) }
        /// `Replaces ‹title›`, the suffix a row whose task took over another one carries.
        public func replaces(_ title: String) -> String {
            l10n.t(OrbitL10n.Sessions.transcriptTasksReplaces, ["title": .text(title)])
        }
        /// `Created in ‹session›`, the Tasks page's chip.
        public func createdIn(_ sessionTitle: String) -> String {
            l10n.t(OrbitL10n.Projects.listCreatedIn, ["title": .text(sessionTitle)])
        }
        /// `N running`.
        public func running(_ count: Int) -> String {
            l10n.t(OrbitL10n.Sessions.displayCountRunning, ["count": .text(String(count))])
        }
        /// `N failed`, the one part drawn in red.
        public func failed(_ count: Int) -> String {
            l10n.t(OrbitL10n.Sessions.displayCountFailed, ["count": .text(String(count))])
        }
        /// `done/total done`.
        public func done(_ done: Int, of total: Int) -> String {
            l10n.t(OrbitL10n.Sessions.transcriptTasksDone, ["done": .text(String(done)), "total": .text(String(total))])
        }
    }

    private static let en = Words(OrbitL10n(.en))

    public static let title = en.title
    public static let openProject = en.openProject
    /// Followed directly by the replaced task's title.
    public static let replacesPrefix = en.replaces("")
    /// The Tasks page's filter chip; followed directly by the session's title.
    public static let createdInChip = en.createdIn("")
    /// Where a watched task created elsewhere would say its age.
    public static let elsewhere = en.elsewhere
    /// Between the sentence's parts, and before a row's `Replaces …`: U+00B7 between two spaces.
    public static let separator = " · "

    /// With exactly one row the collapsed row writes no sentence: it names the task and shows its
    /// pill, as the Watching row does.
    public static let singleNamesTheTask = true

    /// One part of the sentence. A failed count is the one part drawn in red.
    public struct CountPart: Equatable, Sendable {
        public let text: String
        public let failed: Bool
    }

    /// `N running`, `N failed` and `done/total done`: a zero running or failed is left out rather
    /// than written as `0 running`, and `done/total` always stays, so the sentence is never empty.
    public static func countParts(running: Int, failed: Int, done: Int, total: Int,
                                  l10n: OrbitL10n = OrbitL10n(.en)) -> [CountPart] {
        let words = Words(l10n)
        var parts: [CountPart] = []
        if running > 0 { parts.append(CountPart(text: words.running(running), failed: false)) }
        if failed > 0 { parts.append(CountPart(text: words.failed(failed), failed: true)) }
        parts.append(CountPart(text: words.done(done, of: total), failed: false))
        return parts
    }

    /// The sentence the parts make: `2 running · 1 failed · 4/8 done`.
    public static func countLine(running: Int, failed: Int, done: Int, total: Int,
                                 l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        countParts(running: running, failed: failed, done: done, total: total, l10n: l10n)
            .map(\.text)
            .joined(separator: separator)
    }

    /// `Replaces ‹title›`, the suffix a row whose task took over another one carries.
    public static func replaces(_ title: String) -> String { en.replaces(title) }

    /// `Created in ‹session›`, the Tasks page's chip.
    public static func createdIn(_ sessionTitle: String) -> String { en.createdIn(sessionTitle) }

    /// What the collapsed row says.
    public enum Line: Equatable, Sendable {
        /// The session created nothing: there is no card.
        case hidden
        /// One row: its task by name, and its pill.
        case single(SessionCreatedTaskRow)
        /// Several: the sentence, in parts.
        case counted([CountPart])
    }

    public static func line(_ tasks: SessionCreatedTasks, l10n: OrbitL10n = OrbitL10n(.en)) -> Line {
        guard tasks.total > 0 else { return .hidden }
        if singleNamesTheTask, tasks.total == 1, let only = tasks.items.first {
            return .single(only)
        }
        return .counted(countParts(running: tasks.running, failed: tasks.failed,
                                   done: tasks.done, total: tasks.total, l10n: l10n))
    }
}

import Foundation

/// The Tasks list's words, in one place so the iPhone page and the browser say the same thing.
///
/// Every string the web page also shows is drawn from the same catalog key the web page draws it
/// from, and `TaskListCopyParityTests` reads the web sources to hold them there: two clients naming
/// one view differently is how a reader decides one of them is wrong. The few words only the phone
/// says (its section header for the rest of the rows, its menu entries) are marked as such. `Words`
/// reads them in one UI language; the static members are the English ones.
public enum TaskListCopy {
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }
        private func t(_ key: String, _ params: [String: OrbitL10n.Argument] = [:]) -> String { l10n.t(key, params) }

        // MARK: the header

        /// The progress line's only words: done of total, split where the web bolds the count. The
        /// other tallies are on the chips.
        public func doneOfTotal(done: Int, total: Int) -> (lead: String, done: String, tail: String) {
            TaskListCopy.split(l10n.segments(OrbitL10n.Projects.listDoneOf,
                                             ["done": .text(done.formatted()), "total": .text(total.formatted())]))
        }

        /// The one sentence about the work the page does not list, split where the web bolds the count.
        public func scopeNote(tasks: Int, projects: Int) -> (lead: String, count: String, tail: String) {
            let parts = TaskListCopy.split(l10n.segments(OrbitL10n.Projects.listOutsideProjects,
                                                         ["tasks": .text(tasks.formatted()),
                                                          "projects": .text(projects.formatted())]))
            return (parts.lead, parts.done, parts.tail)
        }
        public var projectsLink: String { t(OrbitL10n.Projects.listProjectsLink) }

        // MARK: sections

        /// The pinned section: running, queued, in progress or failed.
        public var happeningNow: String { t(OrbitL10n.Projects.listHappeningNow) }

        /// The header over the rest of the rows, naming their order. Phone-only: the web draws the order
        /// as its column headers' carets instead.
        public func restHeader(sort: TaskSort, descending: Bool) -> String {
            switch sort {
            case .created:  return t(descending ? OrbitL10n.Sessions.transcriptFindNewestFirst : OrbitL10n.Projects.listOldestFirst)
            case .status:   return t(OrbitL10n.Projects.listByStatus)
            case .title:    return t(OrbitL10n.Projects.listByTitle)
            case .assignee: return t(OrbitL10n.Projects.listByAssignee)
            }
        }

        // MARK: a row's second line

        /// The lock's two sentences — the web row's tooltips, word for word.
        public var prerequisiteCancelled: String { t(OrbitL10n.Projects.listPrerequisiteCancelled) }
        public var waitingForPrerequisites: String { t(OrbitL10n.Projects.taskHintWaiting) }
        /// "Starts Sep 27, 9:00 AM" — the web row's scheduled-start marker.
        public func starts(_ local: String) -> String { t(OrbitL10n.Projects.taskStartsAt, ["time": .text(local)]) }
        public var unassigned: String { t(OrbitL10n.Sessions.orbitLinkUnassigned) }

        // MARK: the one menu (phone-only words, iOS menu grammar)

        public var selectTasks: String { t(OrbitL10n.Projects.listSelectTasks) }
        public var sortBy: String { t(OrbitL10n.Projects.listSortBy) }
        public var filterByLabel: String { t(OrbitL10n.Projects.listFilterByLabel) }

        // MARK: search

        public var searchTasks: String { t(OrbitL10n.Projects.listSearch) }
        public var searchLabels: String { t(OrbitL10n.Projects.listSearchLabels) }

        // MARK: labels

        public var labelsTitle: String { t(OrbitL10n.Sessions.consoleSettingsLabels) }
        public var clearLabels: String { t(OrbitL10n.Common.clear) }

        // MARK: selecting

        public func selected(_ count: Int) -> String { t(OrbitL10n.Projects.listSelected, ["count": .text(count.formatted())]) }
        public var selectAll: String { t(OrbitL10n.Projects.listSelectAll) }
        public var deselectAll: String { t(OrbitL10n.Projects.listDeselectAll) }
        public var run: String { t(OrbitL10n.Projects.taskRunRun) }
        public var stop: String { t(OrbitL10n.Sessions.transcriptStop) }
        public var setAssignee: String { t(OrbitL10n.Projects.listSetAssignee) }
        public var delete: String { t(OrbitL10n.Common.delete) }

        // MARK: empty states — the web's sentences

        public var noneReady: String { t(OrbitL10n.Projects.listEmptyReady) }
        public var noneRunning: String { t(OrbitL10n.Projects.listEmptyRunning) }
        public var noneYet: String { t(OrbitL10n.Projects.listEmpty) }
        public func noneMatch(_ query: String) -> String { t(OrbitL10n.Projects.listNoMatch, ["query": .text(query)]) }
    }
    private static let en = Words(OrbitL10n(.en))

    /// A sentence with one bold part (tag 0), as the text before it, the part, and the text after —
    /// each trimmed, since the views put the spaces back between them.
    static func split(_ segments: [OrbitL10n.Segment]) -> (lead: String, done: String, tail: String) {
        var lead = "", bold = "", tail = "", seen = false
        for segment in segments {
            switch segment {
            case .tag where !seen:
                bold = segment.plainText
                seen = true
            default:
                if seen { tail += segment.plainText } else { lead += segment.plainText }
            }
        }
        let trim = { (s: String) in s.trimmingCharacters(in: .whitespaces) }
        return (trim(lead), bold, trim(tail))
    }

    // MARK: the header

    public static func doneOfTotal(done: Int, total: Int) -> (lead: String, done: String, tail: String) {
        en.doneOfTotal(done: done, total: total)
    }
    /// The scope note's first sentence, which the web keeps ahead of the bold count.
    public static var scopeNoteLead: String { en.scopeNote(tasks: 1, projects: 1).lead }
    public static func scopeNote(tasks: Int, projects: Int) -> (lead: String, count: String, tail: String) {
        en.scopeNote(tasks: tasks, projects: projects)
    }
    public static var projectsLink: String { en.projectsLink }

    // MARK: sections

    public static var happeningNow: String { en.happeningNow }
    public static func restHeader(sort: TaskSort, descending: Bool) -> String { en.restHeader(sort: sort, descending: descending) }

    // MARK: a row's second line

    public static var prerequisiteCancelled: String { en.prerequisiteCancelled }
    public static var waitingForPrerequisites: String { en.waitingForPrerequisites }
    public static func starts(_ local: String) -> String { en.starts(local) }
    public static var unassigned: String { en.unassigned }

    // MARK: the one menu

    public static var selectTasks: String { en.selectTasks }
    public static var sortBy: String { en.sortBy }
    public static var filterByLabel: String { en.filterByLabel }

    // MARK: search

    public static var searchTasks: String { en.searchTasks }
    public static var searchLabels: String { en.searchLabels }

    // MARK: labels

    public static var labelsTitle: String { en.labelsTitle }
    public static var clearLabels: String { en.clearLabels }

    // MARK: selecting

    public static func selected(_ count: Int) -> String { en.selected(count) }
    public static var selectAll: String { en.selectAll }
    public static var deselectAll: String { en.deselectAll }
    public static var run: String { en.run }
    public static var stop: String { en.stop }
    public static var setAssignee: String { en.setAssignee }
    public static var delete: String { en.delete }

    // MARK: empty states

    public static var noneReady: String { en.noneReady }
    public static var noneRunning: String { en.noneRunning }
    public static var noneYet: String { en.noneYet }
    public static func noneMatch(_ query: String) -> String { en.noneMatch(query) }
}

extension OrbitL10n {
    /// The Tasks list's words in this language.
    public var taskList: TaskListCopy.Words { TaskListCopy.Words(self) }
}

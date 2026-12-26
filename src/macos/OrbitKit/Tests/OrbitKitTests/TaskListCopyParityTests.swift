import Foundation
import XCTest
@testable import OrbitKit

/// The Tasks list says the same words on the phone and in the browser, and this is the tripwire
/// that keeps it saying them.
///
/// `TaskListCopy` spells every sentence the web page also shows — the view's name, the pinned
/// section, the one line about the tasks on project pages, the lock's two sentences, the empty
/// states — and nothing in a build catches one of them re-worded at one end: the Swift client and
/// the browser bundle share no compiler. So this reads the web sources and looks for each.
///
/// Deliberately NOT compared: the phone's menu entries (`Select Tasks`, `Sort By`, `Filter by
/// Label…`) and its header over the rest of the rows (`Newest first`). The web has neither — it
/// draws selection as checkboxes and the order as column-header carets — so there is nothing on
/// the other end to match.
final class TaskListCopyParityTests: XCTestCase {

    private static let webPage = "src/web/src/pages/TaskListView.tsx"
    private static let webSchedule = "src/web/src/lib/taskSchedule.ts"

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        case missing(String)

        var description: String {
            switch self {
            case .noRepo:
                return "\(TaskListCopyParityTests.webPage) was not found above this test file. The "
                    + "web Tasks page is one half of a pair; if it moved, move this check with it "
                    + "rather than deleting it."
            case .missing(let relative):
                return "\(relative) was not found. The Tasks list's words are written at both ends; "
                    + "if one moved, move this check with it rather than deleting it."
            }
        }
    }

    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(Self.webPage).path) {
                return dir
            }
            dir.deleteLastPathComponent()
        }
        throw ParityError.noRepo
    }

    /// The source with adjacent string literals joined, so a sentence the web folded across lines
    /// (`'…' + '…'`) reads as the one sentence it is.
    private func source(_ relative: String) throws -> String {
        let url = try repoRoot().appendingPathComponent(relative)
        guard let text = try? String(contentsOf: url, encoding: .utf8) else { throw ParityError.missing(relative) }
        return text
            .replacingOccurrences(of: "['`]\\s*\\+\\s*['`]", with: "", options: .regularExpression)
    }

    private static let swiftCopy = "src/macos/OrbitKit/Sources/OrbitKit/App/TaskListCopy.swift"

    /// The web page reads `ns.key` and TaskListCopy reads `OrbitL10n.Ns.key`, for every key given.
    private func assertSharedKeys(_ keys: [String], line: UInt = #line) throws {
        let page = try source(Self.webPage)
        let swift = try source(Self.swiftCopy)
        for key in keys {
            let parts = key.split(separator: ".")
            let swiftName = "OrbitL10n.\(parts[0].prefix(1).uppercased() + parts[0].dropFirst()).\(parts[1])"
            XCTAssertTrue(page.contains("'\(key)'"), "web no longer reads \(key)", line: line)
            XCTAssertTrue(swift.contains(swiftName), "TaskListCopy.swift no longer reads \(swiftName)", line: line)
        }
    }

    func testTheViewsAreNamedAsTheWebNamesThem() throws {
        try assertSharedKeys(["projects.listAllTasks", "projects.taskNoList", "sessions.transcriptTasks",
                              "projects.listBatches", "projects.listSearch"])
        let page = try source(Self.webPage)
        XCTAssertTrue(page.contains("{ label: t('sessions.transcriptTasks'), value: 'tasks' }"))
        XCTAssertTrue(page.contains("{ label: t('projects.listBatches'), value: 'batches' }"))
        XCTAssertTrue(page.contains("placeholder={t('projects.listSearch')}"))
        XCTAssertEqual([TaskListCopy.allTasks, TaskListCopy.noList, TaskListCopy.tasksView, TaskListCopy.batchesView,
                        TaskListCopy.searchTasks], ["All tasks", "No list", "Tasks", "Batches", "Search tasks"])
    }

    func testThePinnedSectionAndTheLineAboutProjectsAreTheWebs() throws {
        try assertSharedKeys(["projects.listHappeningNow", "projects.listOutsideProjects", "projects.listProjectsLink",
                              "projects.listConsole", "projects.listDoneOf"])
        XCTAssertEqual(TaskListCopy.happeningNow, "Happening now")
        XCTAssertEqual(TaskListCopy.scopeNoteLead, "Tasks outside projects.")
        let note = TaskListCopy.scopeNote(tasks: 111_233, projects: 71)
        XCTAssertEqual(note.count, 111_233.formatted())
        XCTAssertEqual(note.tail, "tasks in 71 projects are on their project pages.")
        let done = TaskListCopy.doneOfTotal(done: 3, total: 9)
        XCTAssertEqual([done.lead, done.done, done.tail], ["Done", "3", "/ 9"])
        XCTAssertEqual(TaskListCopy.projectsLink, "Projects ›")
        XCTAssertEqual(TaskListCopy.steeringSession, "Steering session ›")
    }

    func testALockedRowSaysWhatTheWebRowsTooltipSays() throws {
        try assertSharedKeys(["projects.listPrerequisiteCancelled", "projects.taskHintWaiting", "projects.taskStartsAt",
                              "sessions.orbitLinkUnassigned"])
        let page = try source(Self.webPage)
        XCTAssertTrue(page.contains("{t('projects.taskStartsAt', { time: starts.local })}"), "the scheduled-start marker")
        XCTAssertEqual(TaskListCopy.starts("Sep 27, 9:00 AM"), "Starts Sep 27, 9:00 AM")
        XCTAssertEqual([TaskListCopy.prerequisiteCancelled, TaskListCopy.waitingForPrerequisites, TaskListCopy.unassigned],
                       ["Prerequisite cancelled — resolve it", "Waiting for prerequisites", "Unassigned"])
    }

    func testTheEmptyStatesAreTheWebsSentences() throws {
        try assertSharedKeys(["projects.listEmptyReady", "projects.listEmptyRunning", "projects.listEmptyList",
                              "projects.listEmptyUnlisted", "projects.listEmpty", "projects.listNoMatch"])
        let page = try source(Self.webPage)
        XCTAssertTrue(page.contains("t('projects.listNoMatch', { query: query.trim() })"))
        XCTAssertEqual(TaskListCopy.noneMatch("x"), "No tasks match “x”.")
        XCTAssertEqual(TaskListCopy.noneYet, "No tasks yet.")
    }

    func testTheBatchTableAndTheBulkBarAreTheWebsWords() throws {
        try assertSharedKeys(["projects.listLabelsTruncated", "projects.listSelected", "projects.taskRunRun",
                              "sessions.transcriptStop", "projects.listSetAssignee", "common.delete", "projects.listNoLabels"])
        let page = try source(Self.webPage)
        XCTAssertTrue(page.contains("t('projects.listLabelsTruncated', { shown: rows.length.toLocaleString(), total: labelTotal.toLocaleString() })"))
        XCTAssertEqual(TaskListCopy.showingLargest(30, of: 63), "Showing the 30 largest of 63 labels.")
        XCTAssertTrue(page.contains("t('projects.listSelected', { count: String(selectedRows.length) })"))
        XCTAssertEqual(TaskListCopy.selected(2), "2 selected")
        XCTAssertEqual([TaskListCopy.run, TaskListCopy.stop, TaskListCopy.setAssignee, TaskListCopy.delete],
                       ["Run", "Stop", "Set assignee", "Delete"])
    }

    func testTheListRendersInSimplifiedChinese() {
        let l10n = OrbitL10n(.zhHans)
        let zh = l10n.taskList
        XCTAssertEqual(zh.allTasks, l10n.t(OrbitL10n.Projects.listAllTasks))
        XCTAssertEqual(zh.noneMatch("x"), l10n.t(OrbitL10n.Projects.listNoMatch, ["query": "x"]))
        XCTAssertEqual(zh.starts("9:00"), l10n.t(OrbitL10n.Projects.taskStartsAt, ["time": "9:00"]))
        XCTAssertEqual(zh.doneOfTotal(done: 3, total: 9).done, "3")
        XCTAssertEqual(zh.scopeNote(tasks: 5, projects: 2).count, "5")
        for (chinese, english) in [(zh.allTasks, TaskListCopy.allTasks), (zh.happeningNow, TaskListCopy.happeningNow),
                                   (zh.noneYet, TaskListCopy.noneYet), (zh.selected(2), TaskListCopy.selected(2)),
                                   (zh.restHeader(sort: .created, descending: false),
                                    TaskListCopy.restHeader(sort: .created, descending: false)),
                                   (zh.left(3), TaskListCopy.left(3)), (zh.scopeNote(tasks: 5, projects: 2).lead, TaskListCopy.scopeNoteLead)] {
            XCTAssertNotEqual(chinese, english)
        }
    }

    func testTheScheduledStartIsFormattedLikeTheWebs() throws {
        let schedule = try source(Self.webSchedule)
        // month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
        XCTAssertTrue(schedule.contains("month: 'short'"))
        XCTAssertTrue(schedule.contains("minute: '2-digit'"))
    }
}

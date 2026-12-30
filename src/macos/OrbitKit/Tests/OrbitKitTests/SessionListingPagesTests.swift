import Foundation
import XCTest
@testable import OrbitKit

/// Which lists are read as pages, and the optimistic edits of the loaded ones (web
/// lib/sessionListingData.ts `patchListingRows` and `fileListingEntry`).
final class SessionListingPagesTests: XCTestCase {
    private func session(_ id: String, folder: String? = nil) -> Session {
        Session(id: id, title: id, status: .succeeded, lifecycleState: .completed, agentId: "w1",
                assignedRunnerId: nil, pendingApprovals: nil, branch: nil, updatedAt: nil, folderId: folder)
    }

    private func project(_ id: String, coordinator: Session?) -> SessionListingEntry {
        .project(SessionListingProject(projectId: id, placedAt: "2026-12-01T00:00:00Z", spokeAt: "2026-12-01T00:00:00Z",
                                       memberCount: 3, coordinator: coordinator))
    }

    private func tallies(_ pages: [SessionListingPage]) -> [String: Int] {
        Dictionary(uniqueKeysWithValues: (pages.first?.folders ?? []).map { ($0.folderId, $0.rowCount) })
    }

    func testCompletedAndAllAreReadAsPagesUnlessByTag() {
        func scope(_ view: SessionView, folder: String? = "f", byTag: Bool = false) -> SessionListScope {
            SessionListScope(agentID: "w1", view: view, folderID: folder, byTag: byTag)
        }
        XCTAssertEqual(SessionView.allCases.filter { scope($0).isPaged }, [.all, .completed])
        XCTAssertFalse(SessionView.allCases.contains { scope($0, byTag: true).isPaged })
        XCTAssertNotEqual(scope(.completed).source, scope(.completed, folder: nil).source, "a folder's pages are its own")
        // A flat read is the workspace's, whichever folder or tag narrows it.
        XCTAssertEqual(scope(.completed, byTag: true).source, scope(.completed, folder: nil, byTag: true))
        XCTAssertEqual(scope(.open, byTag: true).source, scope(.open, folder: nil))
        XCTAssertEqual(scope(.trash).source, scope(.trash, folder: nil))
    }

    func testATeamsOpenListIsReadAsPagesToo() {
        func scope(_ view: SessionView, byTag: Bool = false) -> SessionListScope {
            SessionListScope(agentID: "w1", view: view, byTag: byTag, whose: .team)
        }
        XCTAssertEqual(SessionView.allCases.filter { scope($0).isPaged }, SessionView.allCases.filter { $0 != .trash })
        XCTAssertFalse(scope(.open).isAppOpen)
        XCTAssertNotEqual(scope(.open).source, SessionListScope(agentID: "w1", view: .open).source)
        XCTAssertEqual(scope(.open, byTag: true).source.whose, .team)
        XCTAssertTrue(scope(.open, byTag: true).source.byTag, "read apart from the untagged pages")
    }

    func testARowIsPatchedWhereverItIsDrawn() {
        let pages = [SessionListingPage(entries: [.session(session("a"))], next: "n"),
                     SessionListingPage(entries: [project("p1", coordinator: session("c")), project("p2", coordinator: nil)])]
        XCTAssertEqual(pages.rows.map(\.id), ["a", "c"])
        XCTAssertEqual(pages.patchingRow("a") { $0.settingTitle("A") }.rows.map(\.title), ["A", "c"])
        XCTAssertEqual(pages.patchingRow("c") { $0.settingTitle("C") }.rows.map(\.title), ["a", "C"])
        XCTAssertEqual(pages.patchingRow("x") { $0.settingTitle("X") }, pages)
    }

    func testARemovedSessionLeavesWhileItsProjectStays() {
        let pages = [SessionListingPage(entries: [.session(session("a")), project("p1", coordinator: session("c"))], next: "n")]
        XCTAssertEqual(pages.removingSessions(["a", "c"]),
                       [SessionListingPage(entries: [project("p1", coordinator: session("c"))], next: "n")])
    }

    func testAFiledEntryLeavesTheListsItIsNoLongerIn() {
        let pages = [SessionListingPage(entries: [.session(session("a", folder: "f")),
                                                  project("p1", coordinator: session("c", folder: "f"))])]
        XCTAssertEqual(pages.filingEntry("a", in: "g", scope: "f").rows.map(\.id), ["c"])
        XCTAssertEqual(pages.filingEntry("c", in: nil, scope: "f").rows.map(\.id), ["a"], "a project goes with its coordinator")
        XCTAssertEqual(pages.filingEntry("a", in: "g", scope: "g").rows.map(\.folderId), ["g", "f"])
    }

    func testTheFolderCountsFollowTheRow() {
        let pages = [SessionListingPage(folders: [SessionListingFolder(folderId: "f", rowCount: 70, needsYou: 2),
                                                  SessionListingFolder(folderId: "g", rowCount: 0)],
                                        entries: [.session(session("a"))], next: "n"),
                     SessionListingPage(entries: [.session(session("b"))])]
        XCTAssertEqual(tallies(pages.movingTally(from: "f", to: "g")), ["f": 69, "g": 1])
        XCTAssertEqual(tallies(pages.movingTally(from: "g", to: nil)), ["f": 70, "g": 0], "never below none")
        XCTAssertEqual(tallies(pages.movingTally(from: nil, to: "new")), ["f": 70, "g": 0, "new": 1])
        XCTAssertEqual(pages.movingTally(from: "f", to: "f"), pages)
        let moved = pages.movingTally(from: "f", to: nil)
        XCTAssertEqual(moved.first?.folders?.first?.needsYou, 2)
        XCTAssertEqual(moved.map(\.next), ["n", nil])
        XCTAssertEqual(moved.rows, pages.rows)
        XCTAssertEqual(Array(pages.dropFirst()).movingTally(from: "f", to: nil), Array(pages.dropFirst()), "a folder page has none")
    }

    /// The grouping a list draws: its pages' when it has them, never the flat rows beside them.
    func testAListWithPagesDrawsThem() {
        var inputs = SessionListInputs(workspaceID: "w1", sessions: [session("flat")], accountSessions: [], allSessions: [],
                                       folders: [SessionFolder(id: "f", workspaceId: "w1", name: "F"),
                                                 SessionFolder(id: "f2", workspaceId: "w2", name: "Elsewhere")],
                                       projects: [], watches: [:], view: .completed, searching: false, runnerOffline: false)
        let line = { (session: Session) in SessionLine.make(for: session, live: true) }
        XCTAssertNil(inputs.pagedListing(line: line))
        inputs.pages = [SessionListingPage(folders: [SessionListingFolder(folderId: "f", rowCount: 70)],
                                           entries: [.session(session("a")), project("p1", coordinator: nil)])]
        inputs.placements = [ProjectPlacement(projectId: "p1", coordinator: session("c"), waiting: [], sessionCount: 9)]
        let listing = inputs.pagedListing(line: line)
        XCTAssertEqual(listing?.entries.map(\.id), ["a", "p1"])
        XCTAssertEqual(listing?.projects.map(\.sessionCount), [9])
        XCTAssertEqual(listing?.folders.map(\.sessionCount), [70])
        inputs.placements = []
        XCTAssertEqual(inputs.pagedListing(line: line, l10n: OrbitL10n(.zhHans))?.projects.map(\.line.text), ["没有协调者"])
        inputs.folderID = "f"
        XCTAssertEqual(inputs.pagedListing(line: line)?.folders, [])
    }
}

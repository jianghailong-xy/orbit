import XCTest
@testable import OrbitKit

final class OpenFolderRowsTests: XCTestCase {
    private func session(_ id: String, waiting: Bool = false) -> Session {
        Session(id: id, title: id, status: .awaitingInput, agentId: "W1", assignedRunnerId: nil,
                pendingApprovals: waiting ? 1 : nil, branch: nil, updatedAt: nil)
    }

    private func rows(_ count: Int) -> [Session] { (0..<count).map { session("s\($0)") } }

    func testTheOnesWaitingOnYouComeFirstAndTheRestKeepTheirOrder() {
        let rows = [session("a"), session("b", waiting: true), session("c"), session("d", waiting: true)]
        XCTAssertEqual(OpenFolderRows.ordered(rows).map(\.id), ["b", "d", "a", "c"])
    }

    /// The web's cap (`FOLDER_PREVIEW_CAP`).
    func testAFolderShowsItsFirstEightRows() {
        XCTAssertEqual(OpenFolderRows.shown(rows(12), selectedRowID: nil).map(\.id), (0..<8).map { "s\($0)" })
        XCTAssertEqual(OpenFolderRows.shown(rows(3), selectedRowID: nil).count, 3)
        XCTAssertEqual(OpenFolderRows.shown([], selectedRowID: "s1"), [])
    }

    func testTheOpenRowPastTheCapTakesTheLastPlace() {
        XCTAssertEqual(OpenFolderRows.shown(rows(12), selectedRowID: "s10").map(\.id),
                       (0..<7).map { "s\($0)" } + ["s10"])
        XCTAssertEqual(OpenFolderRows.shown(rows(12), selectedRowID: "s2").map(\.id), (0..<8).map { "s\($0)" },
                       "a row already shown stays where it is")
        XCTAssertEqual(OpenFolderRows.shown(rows(12), selectedRowID: "elsewhere").count, 8)
    }

    func testLeavingASessionStaysInItsOpenFolderWhileItHasOthers() {
        let order = SessionLeaveOrder(folders: [["f1", "f2", "f3"], ["g1"]], visible: ["f1", "f2", "g1", "t1", "t2"])
        XCTAssertEqual(order.session(afterLeaving: "f1"), "f2")
        XCTAssertEqual(order.session(afterLeaving: "f2"), "f3", "the row past the cap slides into view")
        XCTAssertEqual(order.session(afterLeaving: "f3"), "f2")
        XCTAssertEqual(order.session(afterLeaving: "g1"), "t1", "the folder's last one: the nearest row in the list")
        XCTAssertEqual(order.session(afterLeaving: "t2"), "t1")
        XCTAssertNil(order.session(afterLeaving: "missing"))
    }

    /// Two open folders, 44 of row each: A from 0 to 300, B from 300 to 500, then loose sessions.
    func testAnOpenFoldersRowIsHeldWhileItsRowsScrollUnderIt() {
        let spans = [PinnedFolder.Span(folderID: "A", top: 0, bottom: 300), PinnedFolder.Span(folderID: "B", top: 300, bottom: 500)]
        func held(_ line: Double) -> PinnedFolder? { PinnedFolder.held(spans, line: line, rowHeight: 44) }
        XCTAssertNil(held(0), "its own row is in place")
        XCTAssertEqual(held(1), PinnedFolder(folderID: "A", offset: 0))
        XCTAssertEqual(held(256), PinnedFolder(folderID: "A", offset: 0))
        XCTAssertEqual(held(290), PinnedFolder(folderID: "A", offset: -34), "the folder's end pushes it up")
        XCTAssertNil(held(300), "the next folder's own row is in place")
        XCTAssertEqual(held(310), PinnedFolder(folderID: "B", offset: 0))
        XCTAssertNil(held(500), "nothing is held over the sessions in no folder")
        XCTAssertNil(PinnedFolder.held([], line: 100, rowHeight: 44))
    }
}

import XCTest
@testable import OrbitKit

final class ScheduledRunsFolderTests: XCTestCase {
    private func session(_ id: String, workspace: String = "w1", source: String? = "SCHEDULE",
                         status: RunStatus = .awaitingInput, approvals: Int = 0,
                         waitingKind: SessionWaitingKind? = nil, folderID: String? = nil,
                         listedAt: String? = nil) -> Session {
        Session(id: id, title: id, status: status, agentId: workspace, assignedRunnerId: nil,
                pendingApprovals: approvals, waitingKind: waitingKind, branch: nil, updatedAt: nil,
                runSource: source, listedAt: listedAt, folderId: folderID)
    }

    func testWorkspaceListExcludesScheduledRunsAndChangeConversations() {
        let rows = [
            session("old-server", source: nil, listedAt: "2026-10-02T00:00:00Z"),
            session("manual", source: "MANUAL", listedAt: "2026-10-01T00:00:00Z"),
            session("run", source: "SCHEDULE", folderID: "f1"),
            session("change", source: "SCHEDULE_CHANGE"),
            session("other-run", workspace: "w2", source: "SCHEDULE"),
        ]

        for view in SessionView.allCases {
            XCTAssertEqual(SessionFilter.forAgent(rows, agentID: "w1", view: view).map(\.id),
                           ["old-server", "manual"])
        }
    }

    func testOpeningAScheduledRunDoesNotOpenAFolder() {
        let folder = SessionFolder(id: "f1", workspaceId: "w1", name: "Folder")
        let run = session("run", source: "SCHEDULE", folderID: "f1")
        XCTAssertNil(SessionFolderAddress.forOpening(run, folders: [folder], listShowsFolders: true, alreadyShowing: false))
    }
}

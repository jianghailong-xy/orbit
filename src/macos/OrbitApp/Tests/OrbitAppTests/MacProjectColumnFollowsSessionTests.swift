import XCTest
import OrbitKit
@testable import OrbitApp

/// The Mac's right-hand project column stands beside its project's conversations only: however a
/// session outside the project is opened, the column closes.
@MainActor
final class MacProjectColumnFollowsSessionTests: XCTestCase {
    private let address = SessionProjectAddress(projectID: "proj-1", agentID: "agent-1", view: .open)

    private func session(_ id: String, role: SessionProjectMembership.Role? = nil) -> Session {
        Session(id: id, title: id, status: .awaitingInput, lifecycleState: .open,
                agentId: "agent-1", assignedRunnerId: nil, pendingApprovals: 0, branch: nil, updatedAt: nil,
                createdAt: "2026-12-24T08:00:00Z",
                projectMembership: role.map {
                    SessionProjectMembership(projectId: "proj-1", projectTitle: "Brief",
                                             projectStatus: .open, role: $0)
                })
    }

    /// The coordinator open beside its project's column.
    private func appOnCoordinator() -> AppModel {
        let app = AppModel()
        app.selectedSection = .agents
        app.selectedAgentID = "agent-1"
        for s in [session("coordinator", role: .coordinator), session("member", role: .task), session("plain")] {
            app.registerCreatedAgentSession(s)
        }
        app.nav.enterProjectSessions(address)
        app.selectedAgentSessionID = "coordinator"
        XCTAssertEqual(app.nav.projectSessionsColumn, address)
        return app
    }

    func testASessionCreatedFromADraftOverTheColumnClosesIt() {
        let app = appOnCoordinator()
        app.nav.openDraft(agentID: "agent-1", folderID: nil)
        app.openCreatedAgentSession(session("new"))
        XCTAssertEqual(app.selectedAgentSessionID, "new")
        XCTAssertNil(app.nav.projectSessionsColumn)
    }

    func testAPlainSessionOpenedFromOutsideTheListClosesTheColumn() {
        let app = appOnCoordinator()
        app.openNeedsYouSession(session("plain"))
        XCTAssertEqual(app.selectedAgentSessionID, "plain")
        XCTAssertNil(app.nav.projectSessionsColumn)
    }

    func testAPlainRowClosesTheColumnAndTheCoordinatorBringsItBack() {
        let app = appOnCoordinator()
        app.selectedAgentSessionID = "plain"
        XCTAssertNil(app.nav.projectSessionsColumn)
        app.selectedAgentSessionID = "coordinator"
        XCTAssertEqual(app.nav.projectSessionsColumn?.projectID, "proj-1")
    }

    func testAMemberOfTheProjectKeepsTheColumn() {
        let app = appOnCoordinator()
        app.openNeedsYouSession(session("member", role: .task))
        XCTAssertEqual(app.nav.projectSessionsColumn, address)
    }
}

import AppKit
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
        _ = NSApplication.shared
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

    func testSidebarProjectRowOpensCoordinatorAsDestinationAndWorkspaceRestoresSessionList() {
        let app = appOnCoordinator()
        // Starting on a member with a non-destination column (`asDestination: false`), clicking the
        // sidebar project row promotes the column to `asDestination: true` and switches to the coordinator.
        app.selectedAgentSessionID = "member"
        XCTAssertNil(app.projectSessionsColumnDestination)

        app.openMacSidebarProject("proj-1")
        XCTAssertEqual(app.selectedAgentSessionID, "coordinator")
        XCTAssertEqual(app.projectSessionsColumnDestination, address)

        // Picking a member in the right-hand project column keeps the sidebar project destination.
        app.selectProjectColumnMember(session("member", role: .task))
        XCTAssertEqual(app.selectedAgentSessionID, "member")
        XCTAssertEqual(app.projectSessionsColumnDestination, address)

        // Re-clicking the sidebar project row while a member is open returns to the coordinator.
        app.openMacSidebarProject("proj-1")
        XCTAssertEqual(app.selectedAgentSessionID, "coordinator")
        XCTAssertEqual(app.projectSessionsColumnDestination, address)

        // Clicking the workspace row clears `projectSessionsColumnDestination` (`asDestination: false`)
        // so the workspace's session list comes back while keeping the conversation and project column.
        app.openAgent("agent-1")
        XCTAssertNil(app.projectSessionsColumnDestination)
        XCTAssertEqual(app.projectSessionsColumn, address)
        XCTAssertEqual(app.selectedAgentSessionID, "coordinator")

        // Opening a new-session draft (`show(.compose(...))`) from a sidebar project destination leaves it too.
        app.openMacSidebarProject("proj-1")
        XCTAssertEqual(app.projectSessionsColumnDestination, address)
        app.composeWithAgent("agent-1")
        XCTAssertTrue(app.composingAgentSession)
        XCTAssertNil(app.projectSessionsColumnDestination)
    }
}

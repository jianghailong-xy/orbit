import XCTest
@testable import OrbitKit

/// The project sessions page shares the folder's stack/column behavior (design §5), and carries
/// the originating workspace and view while its sessions can belong to any workspace.
final class SessionProjectNavigationTests: XCTestCase {
    private let project = SessionProjectAddress(projectID: "p1", agentID: "a1", view: .open)
    private let other = SessionProjectAddress(projectID: "p2", agentID: "a1", view: .open)
    private let folder = SessionFolderAddress(folderID: "f1", agentID: "a1", view: .open)

    func testEnteringFromTheWorkspacePushesTheProjectPage() {
        var nav = NavState(section: .agents)

        nav.enterProjectSessions(project)

        XCTAssertEqual(nav.path, [.sessionProject(project)])
        XCTAssertEqual(nav.projectSessionsPage, project)
        XCTAssertEqual(nav.projectSessionsColumn, project)
        XCTAssertFalse(nav.sectionAtRoot)
        nav.pop()
        XCTAssertTrue(nav.sectionAtRoot)
    }

    /// A session list's coordinator row opens the page over the workspace, which stays the sidebar's
    /// selection; only the sidebar's project row makes the project the selected row (owner, 2026-11-14).
    func testOnlyTheSidebarRowMakesTheProjectTheDestination() {
        var nav = NavState(section: .agents)

        nav.enterProjectSessions(project)
        XCTAssertEqual(nav.projectSessionsColumn, project)
        XCTAssertNil(nav.projectSessionsColumnDestination)

        nav.enterProjectSessions(project, asDestination: true)
        XCTAssertEqual(nav.path, [.sessionProject(project, asDestination: true)])
        XCTAssertEqual(nav.projectSessionsColumnDestination, project)
    }

    func testEnteringFromAFolderReturnsToThatFolderOnBack() {
        var nav = NavState(section: .agents)
        nav.enterFolder(folder)

        nav.enterProjectSessions(project)

        XCTAssertEqual(nav.path, [.folder(folder), .sessionProject(project)])
        XCTAssertEqual(nav.folderColumn, folder)
        XCTAssertEqual(nav.projectSessionsPage, project)
        nav.pop()
        XCTAssertEqual(nav.folderPage, folder)
        XCTAssertNil(nav.projectSessionsColumn)
    }

    func testEnteringKeepsTheIPadDetailConsole() {
        var nav = NavState(section: .agents)
        nav.selectConsole(.console(sessionID: "s1", origin: .list))

        nav.enterProjectSessions(project)

        XCTAssertEqual(nav.path, [.sessionProject(project), .console(sessionID: "s1", origin: .list)])
        XCTAssertNil(nav.projectSessionsPage)
        XCTAssertEqual(nav.projectSessionsColumn, project)
        XCTAssertEqual(nav.focusedConsoleSessionID, "s1")
    }

    /// The draft an iPad draws beside a project's page has no frame: picking its place opens one, and
    /// the project stays the column's page under it and under the session it creates.
    func testADraftOverTheProjectPageKeepsTheProjectBeneath() {
        var nav = NavState(section: .agents)
        nav.enterProjectSessions(project)

        nav.fileDraft(agentID: "a1", folderID: "f1")

        XCTAssertEqual(nav.path, [.sessionProject(project), .compose(agentID: "a1", folderID: "f1")])
        XCTAssertEqual(nav.projectSessionsColumn, project)
        nav.replaceTop(with: .console(sessionID: "s9", origin: .list))
        XCTAssertEqual(nav.projectSessionsColumn, project)
    }

    func testEnteringUnderAConsoleKeepsItsFolderBeneathTheProject() {
        var nav = NavState(section: .agents)
        nav.enterFolder(folder)
        nav.selectConsole(.console(sessionID: "s1", origin: .list))

        nav.enterProjectSessions(project)

        XCTAssertEqual(nav.path, [.folder(folder), .sessionProject(project),
                                  .console(sessionID: "s1", origin: .list)])
        XCTAssertEqual(nav.folderColumn, folder)
        XCTAssertEqual(nav.projectSessionsColumn, project)
    }

    func testEnteringAnotherProjectReplacesOnlyTheProjectPage() {
        var nav = NavState(section: .agents)
        nav.enterFolder(folder)
        nav.enterProjectSessions(project)
        nav.selectConsole(.console(sessionID: "s1", origin: .list))

        nav.enterProjectSessions(other)

        XCTAssertEqual(nav.path, [.folder(folder), .sessionProject(other),
                                  .console(sessionID: "s1", origin: .list)])
    }

    func testSelectingAConsolePreservesTheProjectAndReplacesThePreviousConsole() {
        var nav = NavState(section: .agents)
        nav.enterProjectSessions(project)

        nav.selectConsole(.console(sessionID: "s1", origin: .list))
        XCTAssertEqual(nav.path, [.sessionProject(project), .console(sessionID: "s1", origin: .list)])
        nav.selectConsole(.console(sessionID: "s2", origin: .list))
        XCTAssertEqual(nav.path, [.sessionProject(project), .console(sessionID: "s2", origin: .list)])
        nav.pop()
        XCTAssertEqual(nav.projectSessionsPage, project)
        XCTAssertNil(nav.focusedConsoleSessionID)
    }

    func testLeavingKeepsTheFolderAndTheConsole() {
        var nav = NavState(section: .agents)
        nav.enterFolder(folder)
        nav.enterProjectSessions(project)
        nav.selectConsole(.console(sessionID: "s1", origin: .list))

        nav.leaveProjectSessions(other.projectID)
        XCTAssertEqual(nav.projectSessionsColumn, project, "another project's departure cannot close this page")
        nav.leaveProjectSessions(project.projectID)

        XCTAssertEqual(nav.path, [.folder(folder), .console(sessionID: "s1", origin: .list)])
        XCTAssertNil(nav.projectSessionsColumn)
        XCTAssertEqual(nav.focusedConsoleSessionID, "s1")
    }

    func testEnteringAFolderClosesThePreviousProjectList() {
        var nav = NavState(section: .agents)
        nav.enterProjectSessions(project)
        nav.selectConsole(.console(sessionID: "s1", origin: .list))

        nav.enterFolder(folder)

        XCTAssertEqual(nav.path, [.folder(folder), .console(sessionID: "s1", origin: .list)])
        XCTAssertNil(nav.projectSessionsColumn)
    }

    func testAddressCarriesTheOriginatingWorkspaceAndCompletedScope() {
        let completed = SessionProjectAddress(projectID: project.projectID, agentID: "a2", view: .completed)
        var nav = NavState(section: .agents)

        nav.enterProjectSessions(completed)

        XCTAssertEqual(nav.projectSessionsPage?.agentID, "a2")
        XCTAssertEqual(nav.projectSessionsPage?.view, .completed)
        XCTAssertNotEqual(nav.projectSessionsPage, project)
    }

    func testProjectPageSurvivesASectionSwitch() {
        var nav = NavState(section: .agents)
        nav.enterProjectSessions(project)

        nav.section = .tasks
        XCTAssertNil(nav.projectSessionsColumn)
        nav.section = .agents

        XCTAssertEqual(nav.projectSessionsPage, project)
    }

    func testDrawerProjectCoordinatorIsDestinationRootAndPreservedAcrossSheetSwitch() {
        var nav = NavState(section: .agents)
        nav.path = [.console(sessionID: "coord1", origin: .projectDestination(projectID: "p1"))]

        XCTAssertEqual(nav.drawerDestination(agentID: "a1"), .project(projectID: "p1"))
        XCTAssertTrue(nav.atDestinationRoot)
        XCTAssertEqual(nav.focusedConsoleSessionID, "coord1")

        // Switching to another project member from the sheet keeps the drawer project root.
        nav.switchConsole(to: .console(sessionID: "member1", origin: .list))
        XCTAssertEqual(nav.path, [.console(sessionID: "member1", origin: .projectDestination(projectID: "p1"))])
        XCTAssertEqual(nav.drawerDestination(agentID: "a1"), .project(projectID: "p1"))
        XCTAssertTrue(nav.atDestinationRoot)
        XCTAssertEqual(nav.focusedConsoleSessionID, "member1")

        // Pushing a page over the conversation turns off atDestinationRoot while keeping the project selected.
        nav.push(.taskDetail(taskID: "t1"))
        XCTAssertFalse(nav.atDestinationRoot)
        XCTAssertEqual(nav.drawerDestination(agentID: "a1"), .project(projectID: "p1"))
        nav.pop()
        XCTAssertTrue(nav.atDestinationRoot)
    }
}

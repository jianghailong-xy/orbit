import XCTest
@testable import OrbitKit

final class SidebarLogicTests: XCTestCase {
    /// The stored value reads the navigation state the way the old computed binding did: a machine
    /// draft page on top wins over the open project's sessions column, which wins over the
    /// Workspace, which wins over the plain section.
    func testTheStoredSelectionReadsTheMachineDraftThenTheProjectThenTheAgentThenTheSection() {
        XCTAssertEqual(SidebarLogic.selection(section: .agents, agentID: "a1",
                                              machineDraftRunnerID: "r1", projectID: "p1"),
                       .machine("r1"))
        XCTAssertEqual(SidebarLogic.selection(section: .agents, agentID: "a1",
                                              machineDraftRunnerID: nil, projectID: "p1"),
                       .project("p1"))
        XCTAssertEqual(SidebarLogic.selection(section: .agents, agentID: "a1",
                                              machineDraftRunnerID: nil, projectID: nil),
                       .agent("a1"))
        XCTAssertEqual(SidebarLogic.selection(section: .agents, agentID: nil,
                                              machineDraftRunnerID: nil, projectID: nil),
                       .section(.agents))
        // On Projects, an open project's detail page lights its row in the sidebar's Projects group;
        // a closed project (nil projectID) keeps the top Projects row lit.
        XCTAssertEqual(SidebarLogic.selection(section: .projects, agentID: "a1",
                                              machineDraftRunnerID: nil, projectID: "p1"),
                       .project("p1"))
        XCTAssertEqual(SidebarLogic.selection(section: .projects, agentID: "a1",
                                              machineDraftRunnerID: nil, projectID: nil),
                       .section(.projects))
        // A workspace and a project both stay selected while another section is on screen; the
        // section is what shows.
        XCTAssertEqual(SidebarLogic.selection(section: .wiki, agentID: "a1",
                                              machineDraftRunnerID: nil, projectID: "p1"),
                       .section(.wiki))
    }

    func testActiveProjectRowIDMatchesWebSidebarDestinationRules() {
        let uuid = "0196a000-0000-7000-8000-000000000003"
        let publicID = PublicID.toPublic(uuid)

        // Sidebar project row destination on Agents lights the project row in the group's spelling.
        XCTAssertEqual(
            SidebarLogic.activeProjectRowID(
                section: .agents,
                destinationProjectID: uuid,
                detailProjectID: nil,
                openProjectIDs: [publicID]
            ),
            publicID
        )
        // Before the open projects list finishes loading, keeps the destination id lit.
        XCTAssertEqual(
            SidebarLogic.activeProjectRowID(
                section: .agents,
                destinationProjectID: publicID,
                detailProjectID: nil,
                openProjectIDs: []
            ),
            publicID
        )
        // A project column opened from a session list (`destinationProjectID == nil`) leaves the workspace lit.
        XCTAssertNil(
            SidebarLogic.activeProjectRowID(
                section: .agents,
                destinationProjectID: nil,
                detailProjectID: publicID,
                openProjectIDs: [publicID]
            )
        )
        // Composing, guest sessions, and machine setup drafts do not light the project row.
        XCTAssertNil(
            SidebarLogic.activeProjectRowID(
                section: .agents,
                destinationProjectID: publicID,
                detailProjectID: nil,
                composingSession: true,
                openProjectIDs: [publicID]
            )
        )
        XCTAssertNil(
            SidebarLogic.activeProjectRowID(
                section: .agents,
                destinationProjectID: publicID,
                detailProjectID: nil,
                guestSessionID: "guest-1",
                openProjectIDs: [publicID]
            )
        )
        XCTAssertNil(
            SidebarLogic.activeProjectRowID(
                section: .agents,
                destinationProjectID: publicID,
                detailProjectID: nil,
                machineDraftRunnerID: "runner-1",
                openProjectIDs: [publicID]
            )
        )
        // On Projects, an open project listed in the sidebar lights its row; a closed one keeps Projects lit.
        XCTAssertEqual(
            SidebarLogic.activeProjectRowID(
                section: .projects,
                destinationProjectID: nil,
                detailProjectID: uuid,
                openProjectIDs: [publicID]
            ),
            publicID
        )
        XCTAssertNil(
            SidebarLogic.activeProjectRowID(
                section: .projects,
                destinationProjectID: nil,
                detailProjectID: "closed-proj",
                openProjectIDs: [publicID]
            )
        )
    }

    /// Every stored value maps to its one navigation action, and nil maps to none.
    func testATargetMapsEveryStoredValueAndNil() {
        XCTAssertEqual(SidebarLogic.target(.section(.tasks)), .section(.tasks))
        XCTAssertEqual(SidebarLogic.target(.agent("a1")), .agent("a1"))
        XCTAssertEqual(SidebarLogic.target(.machine("r1")), .machine("r1"))
        XCTAssertEqual(SidebarLogic.target(.project("p1")), .project("p1"))
        XCTAssertEqual(SidebarLogic.target(nil), .none)
    }

    /// Each stored value, applied the way the view applies it, reads back as itself.
    func testEveryStoredValueRoundTripsThroughTheNavigationState() {
        for stored in [SidebarSelection.section(.tasks), .section(.wiki), .agent("a1"),
                       .machine("r1"), .project("p1"), .guestSession("g1"),
                       .drive(.trash), .drive(.storage), .section(.drive)] {
            var section = AppSection.agents
            var agentID: String?
            var machine: String?
            var project: String?
            var guest: String?
            var place = DrivePlace.drive
            switch SidebarLogic.target(stored) {
            case .section(let s): section = s
            case .agent(let id): section = .agents; agentID = id
            case .machine(let id): section = .agents; machine = id
            case .project(let id): section = .agents; project = id
            case .guestSession(let id): section = .agents; guest = id
            case .drive(let p): section = .drive; place = p
            case .none: break
            }
            XCTAssertEqual(SidebarLogic.selection(section: section, agentID: agentID,
                                                  machineDraftRunnerID: machine,
                                                  projectID: project, guestSessionID: guest,
                                                  drivePlace: place), stored)
        }
    }

    // MARK: CollapsedSidebarRail

    func testCollapsedRailMonogramMatchesWeb() {
        XCTAssertEqual(CollapsedRailLogic.monogram(for: "orbit-ws01"), "O")
        XCTAssertEqual(CollapsedRailLogic.monogram(for: "  wikova "), "W")
        XCTAssertEqual(CollapsedRailLogic.monogram(for: ""), "?")
        XCTAssertEqual(CollapsedRailLogic.monogram(for: "   "), "?")
    }

    func testCollapsedRailWorkspaceMarkPriorityMatchesWeb() {
        let sleeping = ManagedRunnerRow(kind: .sleeping, label: "Asleep", tone: .idle,
                                        detail: nil, acceptsWork: true, asleep: true, runnerID: "m1")
        let failed = ManagedRunnerRow(kind: .failed, label: "Failed", tone: .attention,
                                      detail: nil, acceptsWork: false, asleep: false, runnerID: "m1")
        let ready = ManagedRunnerRow(kind: .available, label: "Ready", tone: .ready,
                                     detail: nil, acceptsWork: true, asleep: false, runnerID: "m1")

        // Resting managed runner wins over offline; needs-you badge suppresses resting dot.
        XCTAssertEqual(
            CollapsedRailLogic.workspaceMark(managed: sleeping, offline: true, running: false, diskHeld: false, needsYou: 0),
            CollapsedRailWorkspaceMark(needsYou: nil, corner: .managed(.idle))
        )
        XCTAssertEqual(
            CollapsedRailLogic.workspaceMark(managed: failed, offline: true, running: false, diskHeld: false, needsYou: 2),
            CollapsedRailWorkspaceMark(needsYou: 2, corner: nil)
        )
        // Running managed runner shows running dot (not resting dot), alongside needs-you.
        XCTAssertEqual(
            CollapsedRailLogic.workspaceMark(managed: sleeping, offline: true, running: true, diskHeld: false, needsYou: 1),
            CollapsedRailWorkspaceMark(needsYou: 1, corner: .running)
        )
        // Ready managed runner behaves like an online runner.
        XCTAssertEqual(
            CollapsedRailLogic.workspaceMark(managed: ready, offline: true, running: false, diskHeld: false, needsYou: 0),
            CollapsedRailWorkspaceMark(needsYou: nil, corner: nil)
        )

        // Offline suppresses stale running; needs-you suppresses offline glyph.
        XCTAssertEqual(
            CollapsedRailLogic.workspaceMark(managed: nil, offline: true, running: true, diskHeld: false, needsYou: 0),
            CollapsedRailWorkspaceMark(needsYou: nil, corner: .offline)
        )
        XCTAssertEqual(
            CollapsedRailLogic.workspaceMark(managed: nil, offline: true, running: true, diskHeld: false, needsYou: 2),
            CollapsedRailWorkspaceMark(needsYou: 2, corner: nil)
        )

        // Low disk and running both show alongside needs-you; low disk outranks running.
        XCTAssertEqual(
            CollapsedRailLogic.workspaceMark(managed: nil, offline: false, running: true, diskHeld: true, needsYou: 3),
            CollapsedRailWorkspaceMark(needsYou: 3, corner: .diskHeld)
        )
        XCTAssertEqual(
            CollapsedRailLogic.workspaceMark(managed: nil, offline: false, running: true, diskHeld: false, needsYou: 2),
            CollapsedRailWorkspaceMark(needsYou: 2, corner: .running)
        )
        XCTAssertEqual(
            CollapsedRailLogic.workspaceMark(managed: nil, offline: false, running: false, diskHeld: false, needsYou: 0),
            CollapsedRailWorkspaceMark(needsYou: nil, corner: nil)
        )
    }

    func testCollapsedRailSelectionAndTooltip() {
        XCTAssertEqual(CollapsedRailLogic.selectedSection(for: .section(.wiki)), .wiki)
        XCTAssertEqual(CollapsedRailLogic.selectedSection(for: .drive(.trash)), .drive)
        XCTAssertNil(CollapsedRailLogic.selectedSection(for: .agent("a1")))
        XCTAssertNil(CollapsedRailLogic.selectedSection(for: .project("p1")))
        XCTAssertEqual(CollapsedRailLogic.selectedAgentID(for: .agent("a1")), "a1")
        XCTAssertNil(CollapsedRailLogic.selectedAgentID(for: .project("p1")))
        XCTAssertNil(CollapsedRailLogic.selectedAgentID(for: .section(.projects)))
        XCTAssertEqual(CollapsedRailLogic.workspaceTooltip(name: "orbit-ws01", runnerLabel: "HPC", shortcut: 0),
                       "orbit-ws01 · HPC  ⌘1")
        XCTAssertEqual(CollapsedRailLogic.workspaceTooltip(name: "orbit-ws01", runnerLabel: "", shortcut: nil),
                       "orbit-ws01")
    }

    /// Mac shell collapses the left drawer to the web's 56pt icon rail (windowed and fullscreen) with a single
    /// stationary shell-level `SidebarToggleButton` on the window bar; only Settings collapses to 0pt with hover-to-peek.
    /// `CollapsedSidebarRail.swift` stays macOS-only.
    func testMacCollapsedSidebarRailWiring() throws {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent() // OrbitKitTests
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // OrbitKit
            .deletingLastPathComponent() // macos
            .appendingPathComponent("OrbitApp/Sources/OrbitApp/Views")
        let main = try String(contentsOf: root.appendingPathComponent("MainView.swift"), encoding: .utf8)
        let rail = try String(contentsOf: root.appendingPathComponent("CollapsedSidebarRail.swift"), encoding: .utf8)

        XCTAssertTrue(main.contains("let railShown = !sidebarOpen && !inSettings"))
        XCTAssertTrue(main.contains("let sidebarContainerWidth: CGFloat = sidebarOpen ? macSidebarDrawnWidth : railShown ? railWidth : 0"))
        XCTAssertTrue(main.contains("CollapsedSidebarRail(width: railWidth)"))
        XCTAssertTrue(main.contains("sidebarVisible: sidebarOpen || railShown,"))
        XCTAssertTrue(main.contains(".environment(\\.macSidebarCollapsed, !sidebarOpen && !railShown)"))
        XCTAssertTrue(main.contains("if !sidebarOpen && !railShown {"), "edge peek only where there is no rail (Settings)")
        XCTAssertTrue(main.contains("if macSidebarPeek {"))
        XCTAssertFalse(rail.contains("SidebarToggleButton"))
        XCTAssertTrue(main.contains("var collapsed: Bool = false"))
        XCTAssertTrue(rail.hasPrefix("#if os(macOS)"), "CollapsedSidebarRail.swift must stay macOS-only so iOS compiles")
        XCTAssertTrue(rail.contains("AgentListLogic.sidebarSections("))
        XCTAssertTrue(rail.contains("CollapsedRailLogic.workspaceMark("))
        XCTAssertTrue(rail.contains("AccountFooter(collapsed: true)"))
        // Keeping AccountFooter inside the fixed-width VStack (never in an outer .safeAreaInset)
        // ensures CollapsedSidebarRail stays 56pt wide in standalone previews/tests instead of expanding 50/50.
        XCTAssertFalse(rail.contains(".safeAreaInset(edge: .bottom"),
                       "an outer safeAreaInset with AccountFooter expands the rail to half the window")
    }
}

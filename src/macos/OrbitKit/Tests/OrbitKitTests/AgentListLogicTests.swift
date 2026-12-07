import XCTest
@testable import OrbitKit

final class AgentListLogicTests: XCTestCase {

    private func agent(_ json: String) -> Agent {
        try! JSONDecoder().decode(Agent.self, from: Data(json.utf8))
    }

    func testGroupsByRunnerHostLast() {
        let agents = [
            agent(#"{"id":"1","name":"a","runnerId":"r1"}"#),
            agent(#"{"id":"2","name":"b"}"#),                      // host-level
            agent(#"{"id":"3","name":"c","runnerId":"r2"}"#),
            agent(#"{"id":"4","name":"d","runnerId":"r1"}"#),
        ]
        let groups = AgentListLogic.grouped(agents)
        XCTAssertEqual(groups.map(\.runnerId), ["r1", "r2", nil])  // first-seen runner order, host last
        XCTAssertEqual(groups.first?.agents.map(\.id), ["1", "4"]) // r1 keeps both, in order
        XCTAssertEqual(groups.last?.agents.map(\.id), ["2"])       // host group
    }

    func testOrderedMatchesSidebarWithHostLast() {
        let agents = [
            agent(#"{"id":"1","name":"a","runnerId":"r1"}"#),
            agent(#"{"id":"2","name":"b"}"#),                      // host-level
            agent(#"{"id":"3","name":"c","runnerId":"r2"}"#),
            agent(#"{"id":"4","name":"d","runnerId":"r1"}"#),
            agent(#"{"id":"5","name":"e"}"#),
        ]
        // Every platform follows the web's flat workspace order, even across runners. Only
        // runner-less workspaces move to the bottom, retaining their relative order too.
        XCTAssertEqual(AgentListLogic.ordered(agents).map(\.id), ["1", "3", "4", "2", "5"])
        XCTAssertEqual(AgentListLogic.ordered([]).map(\.id), [])
    }

    func testRunnerOrderMatchesPersistedOrderWithHostLast() {
        let agents = [
            agent(#"{"id":"1","name":"a","runnerId":"workstation"}"#),
            agent(#"{"id":"2","name":"b"}"#),                              // host-level
            agent(#"{"id":"3","name":"c","runnerId":"wikova"}"#),
            agent(#"{"id":"4","name":"d","runnerId":"macbook"}"#),
        ]
        let groups = AgentListLogic.grouped(agents, runnerOrder: ["wikova", "macbook", "workstation"])
        XCTAssertEqual(groups.map(\.runnerId), ["wikova", "macbook", "workstation", nil])
        // A runner refresh must not reshuffle the workspace list on macOS or iOS, including when
        // the directory has not loaded yet or omits a runner.
        for runnerOrder in [[], ["wikova", "macbook", "workstation"], ["macbook", "wikova"]] {
            XCTAssertEqual(AgentListLogic.ordered(agents, runnerOrder: runnerOrder).map(\.id),
                           ["1", "3", "4", "2"])
        }
    }

    func testOrderedFollowsPositionThenCreatedAtAcrossRunnersWithHostLast() {
        let agents = [
            agent(#"{"id":"late","name":"late","runnerId":"r1","position":null,"createdAt":"2024-03-01T00:00:00Z"}"#),
            agent(#"{"id":"shared","name":"shared","position":0,"createdAt":"2024-01-01T00:00:00Z"}"#),
            agent(#"{"id":"hpc","name":"hpc","runnerId":"r2","position":1,"createdAt":"2024-01-01T00:00:00Z"}"#),
            agent(#"{"id":"wikova","name":"wikova","runnerId":"r1","position":0,"createdAt":"2024-01-01T00:00:00Z"}"#),
            agent(#"{"id":"early","name":"early","runnerId":"r2","position":null,"createdAt":"2024-02-01T00:00:00Z"}"#),
            agent(#"{"id":"workstation","name":"workstation","runnerId":"r3","position":2,"createdAt":"2024-01-01T00:00:00Z"}"#),
        ]
        XCTAssertEqual(
            AgentListLogic.ordered(agents, runnerOrder: ["r3", "r2", "r1"]).map(\.id),
            ["wikova", "hpc", "workstation", "early", "late", "shared"]
        )
    }

    func testUnknownRunnersStayStableAfterKnownOnes() {
        let agents = [
            agent(#"{"id":"1","name":"a","runnerId":"stale-a"}"#),
            agent(#"{"id":"2","name":"b","runnerId":"second"}"#),
            agent(#"{"id":"3","name":"c","runnerId":"stale-b"}"#),
            agent(#"{"id":"4","name":"d","runnerId":"first"}"#),
        ]
        let groups = AgentListLogic.grouped(agents, runnerOrder: ["first", "second"])
        XCTAssertEqual(groups.map(\.runnerId), ["first", "second", "stale-a", "stale-b"])
    }

    // MARK: a machine with no workspace (board rules 9 and 11)

    private func runner(_ id: String, online: Bool?, displayName: String? = nil, status: String? = nil) -> Runner {
        var fields = [#""id":"\#(id)""#, #""name":"\#(id)@host""#]
        if let online { fields.append(#""online":\#(online)"#) }
        if let displayName { fields.append(#""displayName":"\#(displayName)""#) }
        if let status { fields.append(#""status":"\#(status)""#) }
        return try! JSONDecoder().decode(Runner.self, from: Data("{\(fields.joined(separator: ","))}".utf8))
    }

    func testAnOnlineMachineWithNoWorkspaceGetsARow() {
        let machines = AgentListLogic.machinesToSetUp(
            runners: [runner("austin", online: true), runner("hpc", online: true)],
            agents: [agent(#"{"id":"w","name":"a","runnerId":"hpc"}"#)])
        XCTAssertEqual(machines, [MachineToSetUp(id: "austin", name: "austin@host")])
    }

    func testNotOneThatIsOfflineWhateverItHolds() {
        XCTAssertEqual(AgentListLogic.machinesToSetUp(runners: [runner("gone", online: false)], agents: []), [])
    }

    func testAMachineNobodyHasSaidIsOnlineIsNotOne() {
        XCTAssertEqual(AgentListLogic.machinesToSetUp(runners: [runner("older", online: nil)], agents: []), [])
        // An older server's row with no `online` is read by its status, as the rail reads it.
        XCTAssertEqual(AgentListLogic.machinesToSetUp(runners: [runner("older", online: nil, status: "ONLINE")], agents: []).map(\.id),
                       ["older"])
    }

    func testAConfigOnlyWorkspaceIsOnNoMachine() {
        let machines = AgentListLogic.machinesToSetUp(runners: [runner("austin", online: true)],
                                                      agents: [agent(#"{"id":"w","name":"a"}"#)])
        XCTAssertEqual(machines.map(\.id), ["austin"])
    }

    func testRowsKeepTheRunnerListsOrder() {
        let machines = AgentListLogic.machinesToSetUp(
            runners: [runner("hpc", online: true), runner("gone", online: false), runner("austin", online: true)],
            agents: [])
        XCTAssertEqual(machines.map(\.id), ["hpc", "austin"])
    }

    func testAMachineIsNamedTheWayTheAppNamesIt() {
        XCTAssertEqual(AgentListLogic.machinesToSetUp(runners: [runner("r", online: true, displayName: "HPC")], agents: [])
            .map(\.name), ["HPC"])
    }

    func testNewSessionStaysInTheWorkspaceInView() {
        XCTAssertEqual(AgentListLogic.newSessionTarget(currentAgentID: "w", list: .content(showsError: false),
                                                       firstOnlineMachine: "austin"), .workspace("w"))
    }

    func testWithNoWorkspaceNewSessionOpensTheFirstOnlineMachine() {
        XCTAssertEqual(AgentListLogic.newSessionTarget(currentAgentID: nil, list: .empty, firstOnlineMachine: "austin"),
                       .machine("austin"))
    }

    func testWithNoMachineToOpenNewSessionGoesToMachinesAndModels() {
        XCTAssertEqual(AgentListLogic.newSessionTarget(currentAgentID: nil, list: .empty, firstOnlineMachine: nil), .machines)
    }

    func testAListThatHasntAnsweredIsNoReasonToGoAnywhere() {
        for list: ListLoadPresentation? in [.loading, .failed, nil] {
            XCTAssertNil(AgentListLogic.newSessionTarget(currentAgentID: nil, list: list, firstOnlineMachine: "austin"))
        }
    }

    func testSidebarRowsAreTheWorkspacesThenTheMachines() {
        let rows = AgentListLogic.sidebarRows(
            [agent(#"{"id":"1","name":"a","runnerId":"r1"}"#), agent(#"{"id":"2","name":"b"}"#)],
            machines: [MachineToSetUp(id: "austin", name: "orbit@austin")])
        XCTAssertEqual(rows.map(\.id), ["agent:1", "agent:2", "setup:austin"])
    }

    func testSidebarRowsWithNothingAreThePlaceholderAlone() {
        XCTAssertEqual(AgentListLogic.sidebarRows([], machines: []), [.placeholder])
    }

    /// The work rows the Mac rail opens with: the Wiki's visibility is the server's answer carried as
    /// data, and each row carries the drawer's amber count (0 when nothing waits).
    func testSidebarSectionsCarryTheWikisVisibilityAndWaitingCountsAsData() {
        let shown = AgentListLogic.sidebarSections(AppSection.workSections, wiki: true,
                                                   projectsWaiting: 3, wikiWaiting: 2)
        XCTAssertEqual(shown.map(\.id), ["section:projects", "section:tasks", "section:wiki"])
        XCTAssertEqual(shown.map(\.waiting), [3, 0, 2])
        let hidden = AgentListLogic.sidebarSections(AppSection.workSections, wiki: false,
                                                    projectsWaiting: 0, wikiWaiting: 0)
        XCTAssertEqual(hidden.map(\.id), ["section:projects", "section:tasks"])
    }

    /// Scheduled sits right under Tasks on the Mac rail, with the schedules that need the owner as its count, and
    /// only while the server serves scheduled tasks: never among the workspaces.
    func testSidebarSectionsPutScheduledUnderTasksWithItsNeedsYouCount() {
        let rows = AgentListLogic.sidebarSections(AppSection.workSections, wiki: true, projectsWaiting: 1,
                                                  wikiWaiting: 0, scheduled: true, scheduledNeedsYou: 2)
        XCTAssertEqual(rows.map(\.id), ["section:projects", "section:tasks", "section:scheduled", "section:wiki"])
        XCTAssertEqual(rows.map(\.waiting), [1, 0, 2, 0])
        XCTAssertFalse(AgentListLogic.sidebarSections(AppSection.workSections, wiki: true, projectsWaiting: 0,
                                                      wikiWaiting: 0, scheduledNeedsYou: 2)
            .contains { $0.section == .scheduled })
    }

    /// An open project row carries the two independent web marks: whether work is in flight (the
    /// leading dot) and how many items wait on you (the trailing amber count), with duplicate ids
    /// dropped. Both can be true/non-zero at once.
    func testSidebarProjectsCarryWorkingAndNeedsYouIndependently() {
        let idle = ProjectSummary(id: "p1", title: "Quiet")
        let running = ProjectSummary(id: "p2", title: "Busy", buckets: ProjectBuckets(running: 2))
        let both = ProjectSummary(
            id: "p4", title: "BusyAndWaiting", buckets: ProjectBuckets(running: 1),
            attention: ProjectListAttention(ownerItems: [
                ProjectListOwnerItem(kind: .promotionApproval, count: 1, oldestWaitingSince: "2026-12-01T00:00:00Z"),
                ProjectListOwnerItem(kind: .coordinatorQuestion, count: 2, oldestWaitingSince: "2026-12-01T00:10:00Z"),
            ]))
        let integrating = ProjectSummary(
            id: "p5", title: "Landing",
            integration: ProjectListIntegration(line: .projectBranch, ref: "project/p5", activeJobCount: 1))
        let rows = AgentListLogic.sidebarProjects([idle, running, both, integrating, idle], coordinators: [:])
        XCTAssertEqual(rows.map(\.id), ["p1", "p2", "p4", "p5"])
        XCTAssertEqual(rows.map(\.title), ["Quiet", "Busy", "BusyAndWaiting", "Landing"])
        XCTAssertEqual(rows.map(\.working), [false, true, true, true])
        XCTAssertEqual(rows.map(\.needsYou), [0, 0, 3, 0])
        // A live coordinator pulse drives the leading dot just like a running task.
        let coordinated = ProjectSummary(id: "p3", title: "Coord")
        let pulse = [PublicID.storageKey("p3"): ProjectCoordinatorPulse(working: true, lastTurnAt: nil)]
        let coordRows = AgentListLogic.sidebarProjects([coordinated], coordinators: pulse)
        XCTAssertEqual(coordRows.map(\.working), [true])
        XCTAssertEqual(coordRows.map(\.needsYou), [0])
    }

    func testSidebarRowIDsAreUniqueAndKeepTheFirstRow() {
        let a = agent(#"{"id":"1","name":"a","runnerId":"r1"}"#)
        let m = MachineToSetUp(id: "m", name: "m")
        let ids = AgentListLogic.sidebarRows([a, a], machines: [m, m]).map(\.id)
        XCTAssertEqual(ids, ["agent:1", "setup:m"])
    }
}

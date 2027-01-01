import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import OrbitKit

private final class AssigneeURLProtocol: URLProtocol, @unchecked Sendable {
    static var answer: (status: Int, body: String) = (200, "{}")
    static var asked: [String] = []

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        var body = request.httpBody ?? Data()
        if body.isEmpty, let stream = request.httpBodyStream {
            stream.open()
            var buffer = [UInt8](repeating: 0, count: 1024)
            while case let read = stream.read(&buffer, maxLength: buffer.count), read > 0 { body.append(buffer, count: read) }
            stream.close()
        }
        Self.asked.append("\(request.httpMethod ?? "") \(request.url!.path) \(String(decoding: body, as: UTF8.self))")
        let response = HTTPURLResponse(url: request.url!, statusCode: Self.answer.status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(Self.answer.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

/// A team's Cloud Machines and its members' own sign-ins (docs/team-design.md §6.1 and §6.2), and that a personal account
/// reads as it did.
final class TeamMachinesTests: XCTestCase {
    private var reader: String?

    override func setUp() {
        super.setUp()
        reader = AccountReader.userID
        AccountReader.userID = "U1"
    }

    override func tearDown() {
        AccountReader.userID = reader
        super.tearDown()
    }

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    /// `assigned` is the field as the server writes it; nil leaves it out.
    private func machine(_ id: String = "R1", assigned: String?, more: String = "") throws -> Runner {
        try decode(Runner.self, """
        {"id":"\(id)","name":"cloud-\(id)","displayName":"Cloud Machine 1","online":true,"managed":true
         \(assigned.map { ",\"assignedTo\":\($0)" } ?? "")\(more)}
        """)
    }

    private let mine = #"{"id":"U1","name":"Alice"}"#
    private let bobs = #"{"id":"U2","name":"Bob"}"#

    // MARK: whose a machine is

    func testNobodysIsNotTheSameAsAbsent() throws {
        let absent = try machine(assigned: nil), nobodys = try machine(assigned: "null"), bob = try machine(assigned: bobs)
        XCTAssertNil(absent.assignedTo)
        XCTAssertEqual(nobodys.assignedTo, .nobody)
        XCTAssertEqual(bob.assignedTo, .member(RunnerPerson(id: "U2", name: "Bob")))
        for runner in [absent, nobodys, bob] {
            let again = try JSONDecoder().decode(Runner.self, from: JSONEncoder().encode(runner))
            XCTAssertEqual(again.assignedTo, runner.assignedTo, "kept through a cache")
        }
    }

    func testEveryListAndThePageSayWhoseItIs() throws {
        XCTAssertNil(TeamMachines.listLine(try machine(assigned: nil)))
        XCTAssertEqual(TeamMachines.listLine(try machine(assigned: mine)), "Assigned to Alice")
        XCTAssertEqual(TeamMachines.listLine(try machine(assigned: bobs)), "Assigned to Bob")
        XCTAssertEqual(TeamMachines.listLine(try machine(assigned: "null")), "Assigned to nobody yet")

        let rows = try [mine, bobs, "null"].map { TeamMachines.pageRow(try XCTUnwrap(TeamMachines.whose(try machine(assigned: $0)))) }
        XCTAssertEqual(rows.map(\.title), ["Alice", "Bob", "Nobody yet"])
        XCTAssertEqual(rows.map(\.detail), ["Your Cloud Machine. Your sessions start here.", "Their sessions start here.",
                                            "An admin can assign it to a member."])
    }

    func testOnlyTheReadersOwnIsTheManagedMachine() throws {
        let bob = try machine("R2", assigned: bobs), nobodys = try machine("R3", assigned: "null")
        let own = try machine("R1", assigned: mine)
        XCTAssertEqual([own, bob, nobodys].map { RunnerPageFormat.isOwnManaged($0, managedRunnerID: nil) }, [true, false, false])
        XCTAssertTrue(RunnerPageFormat.isManaged(bob, managedRunnerID: nil), "still a Cloud Machine")
        XCTAssertEqual(RunnerPageFormat.managedFirst([bob, nobodys, own], managedRunnerID: nil).map(\.id), ["R1", "R2", "R3"])
        XCTAssertEqual(RunnerPageFormat.managedFirst([nobodys, bob], managedRunnerID: nil).map(\.id), ["R3", "R2"],
                       "another member's is not put first")

        let personal = try machine("R9", assigned: nil)
        XCTAssertTrue(RunnerPageFormat.isOwnManaged(personal, managedRunnerID: nil), "a personal account's is its own")
    }

    // MARK: the Team Cloud Machine (board 14)

    private func shared(_ id: String = "R5", more: String = "") throws -> Runner {
        try machine(id, assigned: "null", more: ",\"teamShared\":true,\"canEnsureOwnMachine\":true\(more)")
    }

    private func key(_ label: String, engines: [String], enabled: Bool? = true) -> ConfiguredProvider {
        ConfiguredProvider(slug: label.lowercased(), label: label, enabled: enabled, engines: engines)
    }

    func testTheTeamsMachineIsSharedNotAssignedAndFollowsTheReadersOwn() throws {
        let team = try shared(), own = try machine("R1", assigned: mine), bob = try machine("R2", assigned: bobs)
        XCTAssertEqual(team.teamShared, true)
        XCTAssertEqual(team.canEnsureOwnMachine, true)
        XCTAssertNil(try machine(assigned: nil).teamShared, "a personal account's machine is not one")
        XCTAssertEqual(TeamMachines.listLine(team), "Shared by the team")
        XCTAssertFalse(TeamMachines.isReaders(team))
        XCTAssertFalse(RunnerPageFormat.isOwnManaged(team, managedRunnerID: "R5"))
        XCTAssertEqual(RunnerPageFormat.managedFirst([bob, team, own], managedRunnerID: nil).map(\.id), ["R1", "R5", "R2"])
        XCTAssertEqual(RunnerPageFormat.managedFirst([bob, team], managedRunnerID: nil).map(\.id), ["R5", "R2"])
        let menu = AccountMenuLogic.machines(runners: [bob, team, own], managedRunnerID: nil, managedStatus: nil).rows
        XCTAssertEqual(menu.map(\.assignedLine), ["Assigned to Alice", "Shared by the team", "Assigned to Bob"])
    }

    func testTheTeamsMachineListsItsKeysAndOffersOneToAdminsAlone() throws {
        let team = try shared()
        let acme = key("Acme", engines: ["claude"])
        let admin = TeamMachines.engineRows(team, keys: [acme], manages: true)
        XCTAssertEqual(admin.map(\.name), ["Claude Code", "Codex"])
        XCTAssertEqual(admin.map(\.detail), ["Team key: Acme", "No team key yet"])
        XCTAssertEqual(admin.map(\.ready), [true, false])
        XCTAssertEqual(admin.map(\.addsKey), [false, true])
        XCTAssertEqual(TeamMachines.engineRows(team, keys: [acme], manages: false).map(\.addsKey), [false, false])
        XCTAssertEqual(TeamMachines.engineRows(team, keys: nil, manages: true).map(\.detail), [nil, nil], "not read yet")
        XCTAssertEqual(TeamMachines.engineRows(team, keys: nil, manages: true).map(\.addsKey), [false, false])
        XCTAssertEqual(TeamMachines.engineRows(team, keys: [key("Off", engines: ["claude"], enabled: false)], manages: true)
            .map(\.ready), [false, false])

        XCTAssertTrue(TeamMachines.needsKey([team], keys: [], manages: true))
        XCTAssertTrue(TeamMachines.needsKey([team], keys: [key("Off", engines: ["claude"], enabled: false)], manages: true))
        XCTAssertFalse(TeamMachines.needsKey([team], keys: [acme], manages: true))
        XCTAssertFalse(TeamMachines.needsKey([team], keys: [], manages: false))
        XCTAssertFalse(TeamMachines.needsKey([team], keys: nil, manages: true))
        XCTAssertFalse(TeamMachines.needsKey([try machine(assigned: mine)], keys: [], manages: true))
    }

    func testWhoWakesSleepsSignsInAndSetsUpTheirOwn() throws {
        func status(wake: Bool, sleep: Bool) throws -> ManagedRunnerStatus {
            try decode(ManagedRunnerStatus.self, """
            {"contractVersion":1,"enabled":true,"revision":3,"managementState":"READY","usable":true,
             "actions":{"canEnsure":false,"canWake":\(wake),"canSleep":\(sleep),"canRetry":false,"canDelete":true}}
            """)
        }
        let roles: [AccountRole?] = [nil, .viewer, .member, .admin, .owner]
        let on = try status(wake: true, sleep: true), off = try status(wake: false, sleep: false)
        XCTAssertEqual(roles.map { TeamMachines.wakes(on, role: $0) }, [false, false, true, true, true])
        XCTAssertEqual(roles.map { TeamMachines.sleeps(on, role: $0) }, [false, false, false, true, true])
        XCTAssertEqual(roles.map { TeamMachines.wakes(off, role: $0) || TeamMachines.sleeps(off, role: $0) },
                       [false, false, false, false, false])
        XCTAssertEqual(roles.map { TeamMachines.offersOwn(true, role: $0) }, [false, false, true, true, true])
        XCTAssertFalse(TeamMachines.offersOwn(false, role: .owner))
        XCTAssertFalse(TeamMachines.offersOwn(nil, role: .owner))
        XCTAssertFalse(MachineAccess(teamRole: .owner, teamShared: true).signsIn)
        XCTAssertTrue(MachineAccess(teamRole: .owner, teamShared: true).manages)
        XCTAssertTrue(MachineAccess(teamRole: .member).signsIn)
    }

    func testOnlyAPrivateSessionOnTheTeamsMachineIsWarned() {
        XCTAssertTrue(TeamMachines.warnsPrivate(teamShared: true, visibility: .onlyMe, role: .member))
        XCTAssertFalse(TeamMachines.warnsPrivate(teamShared: true, visibility: .team, role: .member))
        XCTAssertFalse(TeamMachines.warnsPrivate(teamShared: nil, visibility: .onlyMe, role: .member))
        XCTAssertFalse(TeamMachines.warnsPrivate(teamShared: true, visibility: .onlyMe, role: .viewer))
        XCTAssertFalse(TeamMachines.warnsPrivate(teamShared: true, visibility: .onlyMe, role: nil))
    }

    func testThePlacementAndDriveSayWhenItIsTheTeamsMachine() throws {
        let preview = try decode(WorkspaceMachinePreview.self, #"{"machineId":"m","teamShared":true,"canEnsureOwnMachine":false}"#)
        XCTAssertEqual(preview.teamShared, true)
        XCTAssertEqual(preview.canEnsureOwnMachine, false)
        XCTAssertNil(try decode(WorkspaceMachinePreview.self, #"{"machineId":"m"}"#).teamShared)
        let drive = #"{"state":"READY","runner":"Team Cloud Machine","online":true,"runnerId":"R5","seed":null"#
        XCTAssertEqual(try decode(DriveChatCloud.self, drive + #","teamShared":true,"canEnsureOwnMachine":true}"#).canEnsureOwnMachine, true)
        XCTAssertNil(try decode(DriveChatCloud.self, drive + "}").teamShared)
    }

    func testASessionWaitingForATeamKeySaysWhichAndWhoCanAddIt() throws {
        let error = "Team Cloud Machine uses only the team's keys, and Acme and has none for Kids has none for Codex."
        XCTAssertEqual(NoTeamKey.of(error), .init(team: "Acme and has none for Kids", engine: "Codex"))
        XCTAssertNil(NoTeamKey.of("Not signed in to Codex on this runner."))
        XCTAssertNil(NoTeamKey.of("Team Cloud Machine uses only the team's keys, and  has none for ."))
        XCTAssertNil(NoTeamKey.of(nil))
        XCTAssertEqual(NoTeamKey.text(error, manages: true), error)
        XCTAssertEqual(NoTeamKey.text(error, manages: false), error + " An admin can add one.")
        XCTAssertEqual(NoTeamKey.text(nil, manages: true), "This session needs a team key for its engine before it can start.")
        func session(_ hold: String) throws -> Session {
            try decode(Session.self, #"{"id":"s","title":"t","status":"PENDING","phase":"QUEUED","waitingOn":"HOLD","holdReason":"\#(hold)"}"#)
        }
        XCTAssertTrue(NoTeamKey.holds(try session("NO_TEAM_KEY")))
        XCTAssertFalse(NoTeamKey.holds(try session("ACCOUNT_PAUSED")))
        XCTAssertFalse(NoTeamKey.holds(try session("SOMETHING_NEWER")))
        XCTAssertNil(SessionRunStart.card(error: error, sourceState: nil, sourceRefusalCode: nil, sourceRefusalDetail: nil,
                                          status: .pending), "its own card says it")
    }

    func testTheAccountMenuNamesWhoseEachIs() throws {
        let rows = AccountMenuLogic.machines(
            runners: [try machine("R2", assigned: bobs), try machine("R1", assigned: mine)], managedRunnerID: nil,
            managedStatus: nil).rows
        XCTAssertEqual(rows.map(\.assignedLine), ["Assigned to Alice", "Assigned to Bob"])
        XCTAssertEqual(rows.map(\.isManaged), [true, false])
        let personal = AccountMenuLogic.machines(runners: [try machine(assigned: nil)], managedRunnerID: nil,
                                                 managedStatus: nil).rows
        XCTAssertEqual(personal.map(\.assignedLine), [nil])
        XCTAssertEqual(personal.map(\.isManaged), [true])
    }

    // MARK: assigning

    private func members() throws -> [AccountMember] {
        try decode([AccountMember].self, """
        [{"userId":"U1","name":"Alice","email":"a@example.com","role":"OWNER","joinedAt":"2026-12-01T00:00:00.000Z"},
         {"userId":"U2","name":"Bob","email":"b@example.com","role":"MEMBER","joinedAt":"2026-12-01T00:00:00.000Z"}]
        """)
    }

    func testTheSheetListsWhoHasItThenTheOthersThenNobody() throws {
        let bob = RunnerAssignment.member(RunnerPerson(id: "U2", name: "Bob"))
        let choices = TeamMachines.choices(bob, members: try members())
        XCTAssertEqual(choices.map(\.name), ["Bob", "Alice", "Nobody"])
        XCTAssertEqual(choices.map(\.note), ["Has it now", AccountRole.owner.label, nil])
        XCTAssertEqual(choices.map(\.userID), ["U2", "U1", nil])
        XCTAssertEqual(choices.map { TeamMachines.stands($0, bob) }, [true, false, false])
        XCTAssertEqual(TeamMachines.choices(.nobody, members: try members()).map { TeamMachines.stands($0, .nobody) },
                       [false, false, true])
        XCTAssertEqual(TeamMachines.choices(.nobody, members: try members()).last?.note, "Has it now")
    }

    func testWhatAssigningDoesIsSaidFirst() throws {
        let bob = RunnerAssignment.member(RunnerPerson(id: "U2", name: "Bob"))
        let choices = TeamMachines.choices(bob, members: try members())
        XCTAssertEqual(TeamMachines.consequences(of: choices[1], bob), [
            "Alice's next sessions start on this machine.", "What runs here now goes on.", "The disk stays as it is.",
            "Bob's sign-ins stay theirs.", "The machine's browser is cleared.",
        ])
        XCTAssertEqual(TeamMachines.consequences(of: choices[2], bob).first,
                       "No member's sessions start on this machine by default.")
    }

    func testAssigningSendsNobodyAsANullAndKeepsTheServersRefusal() async throws {
        defer { AssigneeURLProtocol.asked = [] }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [AssigneeURLProtocol.self]
        let api = APIClient(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(),
                            session: URLSession(configuration: configuration))

        AssigneeURLProtocol.answer = (200, #"{"id":"R1","assignedTo":{"id":"U2","name":"Bob"}}"#)
        let given = try await api.assignRunner("R1", userID: "U2")
        XCTAssertEqual(given.assignedTo?.name, "Bob")
        AssigneeURLProtocol.answer = (200, #"{"id":"R1","assignedTo":null}"#)
        let freed = try await api.assignRunner("R1", userID: nil)
        XCTAssertNil(freed.assignedTo)
        XCTAssertEqual(AssigneeURLProtocol.asked, [#"PUT /api/runners/R1/assignee {"userId":"U2"}"#,
                                                   #"PUT /api/runners/R1/assignee {"userId":null}"#])

        AssigneeURLProtocol.answer = (409, #"{"code":"MEMBER_HAS_MACHINE","message":"Bob already has Cloud Machine 2."}"#)
        do {
            _ = try await api.assignRunner("R1", userID: "U2")
            XCTFail("refused")
        } catch {
            XCTAssertEqual(APIClient.failureReason(error), "Bob already has Cloud Machine 2.")
        }
    }

    // MARK: having none

    private func status(_ code: String) throws -> ManagedRunnerStatus {
        try decode(ManagedRunnerStatus.self, """
        {"contractVersion":1,"enabled":true,"revision":0,"usable":false,"managementState":"NOT_PROVISIONED","actions":{"canEnsure":false,"canRetry":false},
         "reason":{"code":"\(code)","message":"The server's sentence."}}
        """)
    }

    func testAMemberWithoutAMachineReadsTheServersSentence() throws {
        let taken = try status("MANAGED_RUNNER_SEATS_TAKEN")
        XCTAssertEqual(TeamMachines.seatsTaken(taken, role: .member), "The server's sentence.")
        XCTAssertEqual(TeamMachines.seatsTaken(taken, role: .owner), "The server's sentence.")
        XCTAssertNil(TeamMachines.seatsTaken(taken, role: .viewer))
        XCTAssertNil(TeamMachines.seatsTaken(taken, role: nil), "a personal account has no seats")
        XCTAssertNil(TeamMachines.seatsTaken(try status("MANAGED_RUNNER_NOT_ELIGIBLE"), role: .member))
    }

    func testSetUpIsNotOfferedToOneWhoCanHaveNone() throws {
        let taken = try status("MANAGED_RUNNER_SEATS_TAKEN"), refused = try status("MANAGED_RUNNER_NOT_ELIGIBLE")
        let display = try XCTUnwrap(ManagedRunnerLogic.display(try decode(ManagedRunnerStatus.self, """
        {"contractVersion":1,"enabled":true,"revision":0,"usable":false,"managementState":"NOT_PROVISIONED",
         "actions":{"canEnsure":true,"canRetry":false}}
        """)))
        func offered(_ status: ManagedRunnerStatus, _ role: AccountRole?) -> Bool {
            ManagedRunnerLogic.onboarding(display, runnerCount: 0, status: status, teamRole: role) != nil
        }
        XCTAssertFalse(offered(taken, .member))
        XCTAssertFalse(offered(refused, .viewer))
        XCTAssertTrue(offered(refused, .member))
        XCTAssertTrue(offered(taken, nil), "a personal account is offered it as before")
    }

    // MARK: members' own sign-ins

    func testWhoMayDoWhatOnAMachinesPages() {
        let access = [nil, AccountRole.viewer, .member, .admin, .owner].map { MachineAccess(teamRole: $0) }
        XCTAssertEqual(access.map(\.inTeam), [false, true, true, true, true])
        XCTAssertEqual(access.map(\.manages), [true, false, false, true, true])
        XCTAssertEqual(access.map(\.signsIn), [true, false, true, true, true])
    }

    func testATeamListsNoDefaultOfAnEngineThatKeepsAccounts() throws {
        let runner = try machine(assigned: mine, more: """
        ,"capabilities":["account-sign-out/v1"],"engines":[
          {"engine":"claude","installed":true,"auth":"yes","accounts":[{"id":"default","auth":"yes"},{"id":"a1","name":"Alice","auth":"yes"}]},
          {"engine":"grok","installed":true,"auth":"yes"}]
        """)
        let engines = RunnerPageFormat.engines(runner)
        let claude = RunnerPageFormat.accountLines(try XCTUnwrap(engines.first { $0.engine == "claude" }), usage: nil)
        let grok = RunnerPageFormat.accountLines(try XCTUnwrap(engines.first { $0.engine == "grok" }), usage: nil)
        XCTAssertEqual(TeamMachines.lines(claude, engine: "claude", inTeam: true).map(\.id), ["a1"])
        XCTAssertEqual(TeamMachines.lines(claude, engine: "claude", inTeam: false), claude)
        XCTAssertEqual(TeamMachines.lines(grok, engine: "grok", inTeam: true), grok, "Grok has one login, the reader's")

        let added = try XCTUnwrap(claude.first { $0.id == "a1" }), only = try XCTUnwrap(grok.first)
        XCTAssertFalse(RunnerPageFormat.offersSetDefault(added, engine: "claude", inTeam: true))
        XCTAssertTrue(RunnerPageFormat.offersSetDefault(added, engine: "claude"))
        XCTAssertTrue(RunnerPageFormat.offersSignOut(only, engine: "grok", runner: runner, inTeam: true))
        XCTAssertFalse(RunnerPageFormat.offersSignOut(only, engine: "grok", runner: runner))

        let health = try XCTUnwrap(engines.first { $0.engine == "claude" })
        XCTAssertEqual(RunnerPageFormat.removalQuestion(added, health: health, runner: runner, inTeam: true).message,
                       "Its sign-in is deleted from Cloud Machine 1. Your sessions that need it wait until you sign in again.")
        XCTAssertTrue(RunnerPageFormat.removalQuestion(added, health: health, runner: runner).message.contains("Default"))
    }

    func testAnOwnerReadsWhoseSignInsAreThere() throws {
        let runner = try machine(assigned: mine, more: """
        ,"memberLogins":[{"engine":"claude","member":\(bobs),"signedInAt":"2026-12-20T05:00:00.000Z"},
                         {"engine":"codex","member":null,"signedInAt":null}]
        """)
        let rows = TeamMachines.loginRows(try XCTUnwrap(runner.memberLogins), timeZone: try XCTUnwrap(TimeZone(identifier: "UTC")))
        XCTAssertEqual(rows.map(\.title), ["Bob", "Somebody who left the team"])
        XCTAssertEqual(rows.map(\.detail), ["\(RunnerPageFormat.engineName("claude")) · Since Dec 20, 2026",
                                            "\(RunnerPageFormat.engineName("codex")) · Still to be signed out"])
        XCTAssertNil(try machine(assigned: mine).memberLogins)
    }

    // MARK: a session waiting for its requester's sign-in

    private let prefix = "Not signed in to Claude Code on this runner. A session runs only on a login of the member who asked for it, "

    private func card(_ error: String, byReader: Bool, status: RunStatus = .pending) -> SessionRunStart.Card? {
        SessionRunStart.card(error: error, sourceState: nil, sourceRefusalCode: nil, sourceRefusalDetail: nil, status: status,
                             requestedByReader: byReader)
    }

    func testAWaitingSessionShowsTheSentenceAndOnlyItsRequesterTheRunner() throws {
        let theirs = prefix + "never on another member's. It starts once they sign in on the runner's page, or with one of the team's keys."
        let own = try XCTUnwrap(card(theirs, byReader: true)), other = try XCTUnwrap(card(theirs, byReader: false))
        for card in [own, other] {
            XCTAssertEqual(card.title, "Waiting for a sign-in")
            XCTAssertEqual(card.body, theirs)
            XCTAssertEqual(card.cause, .waitingForSignIn)
        }
        XCTAssertEqual(own.actions.map(\.label), ["Open the runner"])
        XCTAssertEqual(own.actions.map(\.kind), [.openRunner])
        XCTAssertEqual(other.actions, [])
    }

    func testSigningInIsNotOfferedWhereItStartsNothing() throws {
        for rest in ["and nobody asked for this one. It starts with one of the team's keys.",
                     "and this runner is another member's own. It starts with one of the team's keys, or on another machine."] {
            let card = try XCTUnwrap(card(prefix + rest, byReader: true))
            XCTAssertEqual(card.body, prefix + rest)
            XCTAssertEqual(card.actions, [])
        }
    }

    func testOtherQueuedSessionsReadAsBefore() {
        XCTAssertNotEqual(card("Not signed in to Claude Code on this runner.", byReader: true)?.cause, .waitingForSignIn)
    }

    func testATeamSaysTheReaderIsNotSignedInAndLeavesAnotherMembersMachineAlone() throws {
        let engines = #","engines":[{"engine":"claude","installed":true,"auth":"no"},{"engine":"codex","installed":true,"auth":"no"}]"#
        let build = try machine(assigned: nil, more: engines)
        let team = RunnerAttention.runnerAttention(runner: build, workspaces: [], nowMs: 1, latestVersion: nil, team: true)
        XCTAssertEqual(team.first?.title, "You're not signed in here")
        XCTAssertTrue(team.first?.detail.hasPrefix("Your sessions can't run on a subscription here until you sign in.") == true)
        XCTAssertFalse(team.contains { $0.title == "No coding CLI is signed in" })

        let theirs = try machine(assigned: bobs, more: engines)
        let hidden = RunnerAttention.runnerAttention(runner: theirs, workspaces: [], nowMs: 1, latestVersion: nil, team: true)
        XCTAssertFalse(hidden.contains { $0.kind == .noCliSignedIn })

        let personal = RunnerAttention.runnerAttention(runner: build, workspaces: [], nowMs: 1, latestVersion: nil)
        XCTAssertEqual(personal.first?.title, "No coding CLI is signed in")

        let teamList = MachinesAndModels.attention(runners: [build], workspaces: [], memberPools: [], ownPools: [], team: true)
        XCTAssertEqual(teamList.map(\.line), ["Cloud Machine 1: you're not signed in here"])
        let theirsList = MachinesAndModels.attention(runners: [theirs], workspaces: [], memberPools: [], ownPools: [], team: true)
        XCTAssertTrue(theirsList.isEmpty)
        let personalList = MachinesAndModels.attention(runners: [build], workspaces: [], memberPools: [], ownPools: [])
        XCTAssertEqual(personalList.map(\.line), [MachinesAndModels.noCliLine(machine: "Cloud Machine 1")])
    }
}

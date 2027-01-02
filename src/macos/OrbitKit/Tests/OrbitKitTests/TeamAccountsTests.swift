import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import OrbitKit

private final class TeamURLProtocol: URLProtocol, @unchecked Sendable {
    static var handler: (@Sendable (URLRequest) -> (status: Int, body: String))?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let result = Self.handler?(request) ?? (status: 500, body: "")
        let response = HTTPURLResponse(url: request.url!, statusCode: result.status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(result.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

/// Each request as "METHOD path?query account".
private final class RequestLog: @unchecked Sendable {
    private let lock = NSLock()
    private var lines: [String] = []

    func record(_ request: URLRequest) {
        let query = request.url?.query.map { "?\($0)" } ?? ""
        let account = request.value(forHTTPHeaderField: APIClient.accountHeader) ?? "-"
        lock.lock(); defer { lock.unlock() }
        lines.append("\(request.httpMethod ?? "?") \(request.url?.path ?? "")\(query) \(account)")
    }

    var all: [String] { lock.lock(); defer { lock.unlock() }; return lines }
}

private let me = "0190a000-0000-7000-8000-000000000001"
private let mei = "0190a000-0000-7000-8000-000000000002"
private let team = "0190a000-0000-7000-8000-00000000000a"
private let server = URL(string: "https://orbit.test")!

private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(type, from: Data(json.utf8))
}

final class TeamAccountsRequestTests: XCTestCase {
    private let store = InMemoryTokenStore()

    override func tearDown() {
        TeamURLProtocol.handler = nil
        super.tearDown()
    }

    private var session: URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [TeamURLProtocol.self]
        return URLSession(configuration: configuration)
    }

    private func client() -> APIClient { APIClient(baseURL: server, tokenStore: store, session: session) }

    private func answering(_ body: String) -> RequestLog {
        let log = RequestLog()
        TeamURLProtocol.handler = { log.record($0); return (200, body) }
        return log
    }

    func testEveryRequestNamesTheAccountItsClientWasMadeIn() async throws {
        let log = answering("[]")
        _ = try await client().listSessions()
        store.setActingAccount(team, for: server)
        let inTeam = client()
        _ = try await inTeam.listSessions()
        // A switch does not move a request made before it.
        store.setActingAccount(nil, for: server)
        _ = try await inTeam.listSessions()
        _ = try await client().listSessions()
        XCTAssertEqual(log.all.map { $0.split(separator: " ").last.map(String.init) }, ["-", team, team, "-"])
    }

    func testWhatIsAboutThePersonNamesNoAccount() async throws {
        store.setActingAccount(team, for: server)
        let log = answering("[]")
        _ = try await client().accounts()
        XCTAssertEqual(log.all, ["GET /api/accounts -"])
    }

    func testTheTeamListIsAskedForByName() async throws {
        store.setActingAccount(team, for: server)
        let log = answering("[]")
        _ = try await client().projects(scope: .team)
        _ = try await client().projects()
        _ = try await client().listSessions(workspaceId: "w", scope: .team)
        XCTAssertEqual(log.all, ["GET /api/projects?scope=team \(team)", "GET /api/projects \(team)",
                                 "GET /api/sessions?view=open&workspaceId=w&scope=team \(team)"])
    }

    func testTheTeamRoutes() async throws {
        store.setActingAccount(team, for: server)
        let log = answering(#"{"visibility":"TEAM","answer":"ALLOWED","ask":false,"email":"a@b.c","emailQueued":false,"link":"l"}"#)
        let api = client()
        let visibility = try await api.visibilityDefault()
        XCTAssertEqual(visibility, .team)
        try await api.setVisibilityDefault(.onlyMe, userID: me)
        try await api.setWorkVisibility(.session, id: "s", .team)
        try await api.putInCharge(.task, id: "t", userID: mei)
        let sent = try await api.inviteMember(email: "a@b.c", role: .viewer)
        XCTAssertFalse(sent.emailQueued)
        let push = try await api.answerPushAsMe(.allowed)
        XCTAssertEqual(push, PushAsMe(answer: .allowed, ask: false))
        try await api.setWorkVisibility(.task, id: "t", .onlyMe)
        try await api.decideMoveRequest("m", approve: true)
        try await api.decideMoveRequest("n", approve: false)
        try await api.leaveTeam()
        XCTAssertEqual(log.all.map { $0.replacingOccurrences(of: " \(team)", with: "") }, [
            "GET /api/account/visibility-default",
            "PATCH /api/account/members/\(me)/visibility-default",
            "PATCH /api/account/work/session/s/visibility",
            "PATCH /api/account/work/task/t/responsible",
            "POST /api/account/invites",
            "PUT /api/account/push-as-me",
            "PATCH /api/account/work/task/t/visibility",
            "POST /api/account/move-requests/m/approve",
            "POST /api/account/move-requests/n/decline",
            "POST /api/account/leave",
        ])
    }

    func testAskingToJoinIsAboutThePerson() async throws {
        store.setActingAccount(team, for: server)
        let log = answering(#"{"teamName":"Acme","invitedBy":null,"role":"MEMBER","email":"l•@acme.com","expiresAt":"2027-01-07T00:00:00.000Z","account":null,"request":{"id":"r","state":"PENDING","teamName":"Acme"}}"#)
        let api = client()
        let invite = try await api.viewTeamInvite(token: "t")
        XCTAssertEqual([invite.teamName, invite.email], ["Acme", "l•@acme.com"])
        XCTAssertNil(invite.id)
        let link = try await api.viewTeamLink(token: "t")
        XCTAssertNil(link.invitedBy)
        _ = try await api.teamJoinStanding(token: "t")
        let asked = try await api.askToJoinTeam(token: "t")
        XCTAssertEqual(asked.request?.teamName, "Acme")
        XCTAssertEqual(asked.request?.declined, false)
        try await api.withdrawTeamJoin("r")
        XCTAssertEqual(log.all, ["POST /api/accounts/invites/view -", "POST /api/accounts/join/view -", "POST /api/accounts/join/mine -",
                                 "POST /api/accounts/join -", "DELETE /api/accounts/join/r -"])
    }

    func testTheTeamsLinkAndWhoAsks() async throws {
        store.setActingAccount(team, for: server)
        let log = answering(#"{"link":null}"#)
        let api = client()
        let none = try await api.teamLink()
        XCTAssertNil(none)
        _ = try await api.makeTeamLink()
        _ = try await api.makeTeamLink(replace: true)
        try await api.endTeamLink()
        try await api.answerTeamJoin("r", role: .viewer)
        try await api.answerTeamJoin("q", role: nil)
        XCTAssertEqual(log.all.map { $0.replacingOccurrences(of: " \(team)", with: "") }, [
            "GET /api/account/join-link", "POST /api/account/join-link", "POST /api/account/join-link", "DELETE /api/account/join-link",
            "POST /api/account/join-requests/r/approve", "POST /api/account/join-requests/q/decline",
        ])
    }

    #if os(macOS) || os(iOS)
    func testBothStreamsNameTheAccount() async throws {
        let log = answering("")
        let control = URLSessionControlStream(baseURL: server, account: team, token: { nil }, session: session)
        for try await _ in control.events() {}
        let events = URLSessionEventStream(baseURL: server, account: team, token: { nil }, session: session)
        for try await _ in events.events(sessionID: "s", sinceSeq: 0) {}
        XCTAssertEqual(log.all.count, 2)
        XCTAssertTrue(log.all.allSatisfy { $0.hasSuffix(" \(team)") }, "\(log.all)")
    }
    #endif

    func testEachAccountHasItsOwnLaunchSnapshot() {
        let own = LaunchSnapshotStore.defaultStore(for: server).file.lastPathComponent
        XCTAssertEqual(own, "orbit.test.json")
        XCTAssertEqual(LaunchSnapshotStore.defaultStore(for: server, account: PublicID.toPublic(team)).file,
                       LaunchSnapshotStore.defaultStore(for: server, account: team).file)
        XCTAssertNotEqual(LaunchSnapshotStore.defaultStore(for: server, account: team).file.lastPathComponent, own)
    }
}

final class TeamAccountsDecodingTests: XCTestCase {
    func testAnAccountRow() throws {
        let rows = try decode([AccountSummary].self, """
        [{"id":"\(me)","kind":"PERSONAL","name":"Hailong","slug":"hailong","role":"OWNER","memberCount":1,"waitingCount":0},
         {"id":"\(team)","kind":"TEAM","name":"Acme","slug":"acme","role":"ADMIN","memberCount":6,"waitingCount":3}]
        """)
        XCTAssertEqual(rows.map(TeamAccounts.sheetSubtitle), ["Personal · only you", "Team · 6 members · Admin"])
        XCTAssertEqual(TeamAccounts.current(rows, acting: PublicID.toPublic(team))?.name, "Acme")
        XCTAssertEqual(TeamAccounts.current(rows, acting: nil)?.name, "Hailong")
        XCTAssertEqual(TeamAccounts.waitingElsewhere(rows, current: rows[0]), "3 waiting in other accounts:")
        XCTAssertNil(TeamAccounts.waitingElsewhere(rows, current: rows[1]))
    }

    /// `POST /accounts`, `PATCH /account` and `POST /accounts/invites/accept` answer with the team and no count.
    func testATeamJustCreatedOrJoinedHasNothingWaiting() throws {
        let made = try decode(AccountSummary.self, """
        {"id":"\(team)","kind":"TEAM","name":"Harbor","slug":"harbor","role":"OWNER","memberCount":1}
        """)
        XCTAssertEqual(made, AccountSummary(id: team, kind: .team, name: "Harbor", slug: "harbor"))
    }

    private let fields = """
    "visibility":"PRIVATE","requestedById":"\(mei)","responsibleId":"\(me)","handedOverToOwners":false
    """

    func testARowsStandingIsReadAndKept() throws {
        let want = WorkStanding(visibility: .onlyMe, requestedById: mei, responsibleId: me, handedOverToOwners: false)
        let session = try decode(Session.self, #"{"id":"s","status":"RUNNING",\#(fields)}"#)
        XCTAssertEqual(session.standing, want)
        // The launch snapshot writes a session back out and reads it in again.
        XCTAssertEqual(try JSONDecoder().decode(Session.self, from: JSONEncoder().encode(session)), session)
        XCTAssertEqual(try decode(SessionDetail.self, #"{"id":"s",\#(fields)}"#).standing, want)
        let task = try decode(TaskItem.self, #"{"id":"t","title":"T","status":"OPEN",\#(fields)}"#)
        XCTAssertEqual(task.standing, want)
        XCTAssertEqual(try JSONDecoder().decode(TaskItem.self, from: JSONEncoder().encode(task)), task)
        let project = try decode(ProjectSummary.self, #"{"id":"p","title":"P","status":"OPEN",\#(fields)}"#)
        XCTAssertEqual(project.standing, want)
        XCTAssertEqual(try JSONDecoder().decode(ProjectSummary.self, from: JSONEncoder().encode(project)), project)
    }

    func testWhatAnotherMemberIsAskedIsNotAskedOfTheReader() throws {
        AccountReader.userID = PublicID.toPublic(me)
        defer { AccountReader.userID = nil }
        let row = { (person: String) in
            try decode(Session.self, #"{"id":"s","status":"RUNNING","pendingApprovals":1,"visibility":"TEAM","responsibleId":"\#(person)"}"#)
        }
        let mine = try row(me), meis = try row(mei)
        XCTAssertEqual([mine.pendingApprovals, meis.pendingApprovals], [1, 0])
        XCTAssertEqual([mine.waitsOnAnother, meis.waitsOnAnother], [false, true])
        XCTAssertEqual(SessionLine.make(for: mine, live: true).tone, .approval)
        XCTAssertNotEqual(SessionLine.make(for: meis, live: true).tone, .approval)
        // Nor is it marked as needing them, however the server says it waits for a person.
        let asked = { (person: String) in
            try decode(Session.self, """
            {"id":"s","status":"AWAITING_INPUT","phase":"IDLE","released":false,"waitingOn":"PERSON","pendingApprovals":1,
             "visibility":"TEAM","responsibleId":"\(person)"}
            """)
        }
        XCTAssertEqual(SessionDisplay.marks(try asked(me).displayFacts), [.needsYou])
        XCTAssertEqual(SessionDisplay.marks(try asked(mei).displayFacts), [])
        // An event that says nothing of who is in charge changes neither.
        let renamed = meis.settingTitle("New")
        XCTAssertEqual(renamed.standing, meis.standing)
        XCTAssertTrue(renamed.waitsOnAnother)
    }

    func testAPersonalAccountsRowsHaveNone() throws {
        XCTAssertNil(try decode(Session.self, #"{"id":"s","status":"RUNNING"}"#).standing)
        XCTAssertNil(try decode(TaskItem.self, #"{"id":"t","title":"T","status":"OPEN"}"#).standing)
        XCTAssertNil(try decode(ApprovalInfo.self, #"{"id":"a"}"#).decider)
    }

    func testAnApprovalWaitingInAConversationYouDoNotSee() throws {
        let card = try decode(WaitingApproval.self, """
        {"id":"a","toolName":"Bash","input":{"command":"ls"},"status":"PENDING","sessionId":"s","sessionTitle":null,
         "requestedById":"\(mei)","decider":{"userId":null,"admins":true,"you":true}}
        """)
        XCTAssertNil(card.sessionTitle)
        XCTAssertEqual(card.approval.decider, CardDecider(admins: true, you: true))
    }

    func testTheReadFillsInWhoACardAnswersTo() {
        var reducer = TranscriptReducer()
        let card = { (decider: CardDecider?) in
            PendingApproval(id: "a", kind: .tool, toolName: "Bash", input: nil, decider: decider)
        }
        reducer.reconcileApprovals([card(nil)], knownBefore: [])
        let decider = CardDecider(userId: mei, you: false)
        reducer.reconcileApprovals([card(decider)], knownBefore: ["a"])
        XCTAssertEqual(reducer.state.pendingApprovals.map(\.decider), [decider])
    }
}

final class TeamAccountsCopyTests: XCTestCase {
    private let reader = TeamAccounts.Reader(userID: PublicID.toPublic(me), teamName: "Acme", members: AccountMembers(
        members: [AccountMember(userId: me, role: .admin, name: "Hailong"),
                  AccountMember(userId: mei, role: .member, name: "Mei"),
                  AccountMember(userId: team, role: .viewer, name: " ", email: "lee@acme.test")]))

    /// The other clients compute the same colours (web, Android).
    func testATeamsColourComesFromItsName() {
        XCTAssertEqual(["Acme", " acme ", "Lab", "Orbit", "\u{56E2}\u{961F}", "Ops", "Design", "Payments"].map(TeamAccounts.colorIndex),
                       [7, 7, 4, 7, 5, 3, 7, 6])
        XCTAssertEqual(["acme", " lab", "", "\u{56E2}\u{961F}"].map(TeamAccounts.monogram), ["A", "L", "?", "\u{56E2}"])
    }

    func testMineSaysWhoSeesTheRowAndWhoAskedForIt() {
        let line = { (visibility: WorkVisibility, asked: String, status: String?, waiting: String?) in
            TeamAccounts.rowLine(WorkStanding(visibility: visibility, requestedById: asked, responsibleId: me),
                                 scope: .mine, reader: self.reader, status: status, waiting: waiting)
        }
        XCTAssertEqual(line(.team, mei, nil, "Needs your confirmation"),
                       .init(text: "Shared with Acme · asked by Mei", waitsOnYou: "Needs your confirmation"))
        XCTAssertEqual(line(.onlyMe, me, "Running", nil), .init(locked: true, text: "Only you · Running"))
        XCTAssertEqual(line(.team, me, "Running", nil), .init(text: "Shared with Acme · Running"))
        XCTAssertEqual(line(.onlyMe, mei, nil, nil), .init(locked: true, text: "Only you and Mei"))
        let asked = WorkStanding(visibility: .team, requestedById: me, responsibleId: mei)
        XCTAssertEqual(TeamAccounts.rowLine(asked, scope: .mine, reader: reader, status: nil).text,
                       "Shared with Acme · in charge: Mei")
        // Until the members are read nobody is called a former one.
        XCTAssertEqual(TeamAccounts.rowLine(asked, scope: .mine, reader: .init(userID: me, teamName: "Acme"), status: nil).text,
                       "Shared with Acme")
    }

    func testTeamSaysWhoIsInCharge() {
        let line = { (inCharge: String?, asked: String, waiting: String?) in
            TeamAccounts.rowLine(WorkStanding(visibility: .team, requestedById: asked, responsibleId: inCharge),
                                 scope: .team, reader: self.reader, status: nil, waiting: waiting)
        }
        XCTAssertEqual(line(mei, mei, nil).text, "In charge: Mei")
        XCTAssertEqual(line(mei, mei, "Needs confirmation"), .init(text: "Waiting on Mei"))
        XCTAssertEqual(line(me, mei, nil).text, "In charge: you · asked by Mei")
        XCTAssertEqual(line("019cd000-0000-7000-8000-0000000000ff", mei, nil).text, "In charge: a former member · asked by Mei")
        let left = WorkStanding(visibility: .team, requestedById: mei, handedOverToOwners: true)
        XCTAssertEqual(TeamAccounts.rowLine(left, scope: .team, reader: reader, status: nil).text, "In charge: the owners · asked by Mei")
        XCTAssertNil(TeamAccounts.rowPerson(left, reader: reader))
        XCTAssertEqual(line(me, me, "Needs confirmation").waitsOnYou, "Needs confirmation")
    }

    func testARowsAvatarIsThePersonInCharge() {
        let person = { (asked: String, inCharge: String) in
            TeamAccounts.rowPerson(WorkStanding(visibility: .team, requestedById: asked, responsibleId: inCharge),
                                   reader: self.reader)?.shownName
        }
        XCTAssertEqual(person(mei, me), "Hailong")
        XCTAssertEqual(person(me, mei), "Mei")
        XCTAssertEqual(person(me, me), "Hailong")
        XCTAssertEqual(person(me, team), "lee@acme.test")
    }

    func testWhoACardAnswersTo() {
        XCTAssertNil(TeamAccounts.answersTo(nil, reader: reader))
        XCTAssertNil(TeamAccounts.answersTo(CardDecider(userId: me, you: true), reader: reader))
        XCTAssertEqual(TeamAccounts.answersTo(CardDecider(userId: mei, you: false), reader: reader),
                       "Answers to Mei. Only the person in charge decides.")
        XCTAssertEqual(TeamAccounts.answersTo(CardDecider(admins: true, you: false), reader: reader),
                       "Answers to an admin. This changes what the whole team shares.")
        XCTAssertEqual(TeamAccounts.answersTo(CardDecider(userId: mei, you: false), byTurn: true, reader: reader),
                       "Answers to Mei, whose turn is running.")
        XCTAssertTrue(TeamAccounts.answersByTurn("Bash"))
        XCTAssertFalse(TeamAccounts.answersByTurn("orbit_task_create"))
    }

    func testWhoMaySharePutInChargeAndBePutInCharge() {
        let meis = WorkStanding(visibility: .team, responsibleId: mei), own = WorkStanding(visibility: .onlyMe, responsibleId: me)
        let left = WorkStanding(visibility: .onlyMe, handedOverToOwners: true)
        let hands = { (role: AccountRole, work: WorkStanding) in TeamAccounts.handsOver(role: role, standing: work, reader: self.reader) }
        let shares = { (role: AccountRole, work: WorkStanding) in TeamAccounts.shares(role: role, standing: work, reader: self.reader) }
        XCTAssertEqual([hands(.admin, meis), hands(.member, meis), hands(.member, own), hands(.viewer, own)], [true, false, true, false])
        XCTAssertEqual([shares(.owner, meis), shares(.member, own), shares(.admin, left), shares(.owner, left)], [false, true, false, true])
        XCTAssertFalse(TeamAccounts.handsOver(role: .owner, standing: own, reader: nil))
        XCTAssertEqual(TeamAccounts.successors(meis, reader: reader).map(\.shownName), ["Hailong"])
    }

    func testWhoMayPauseOrResumeAProject() {
        let meis = WorkStanding(visibility: .team, responsibleId: mei)
        let mine = WorkStanding(visibility: .team, responsibleId: me)
        XCTAssertFalse(TeamAccounts.mayDecide(standing: meis, role: .viewer, reader: reader))
        XCTAssertFalse(TeamAccounts.mayDecide(standing: meis, role: .member, reader: reader))
        XCTAssertTrue(TeamAccounts.mayDecide(standing: mine, role: .member, reader: reader))
        XCTAssertTrue(TeamAccounts.mayDecide(standing: nil, role: .member, reader: reader), "personal account")
    }

    func testTheWorkASessionGoesBy() throws {
        let work = { (json: String) in
            WorkRef(try JSONDecoder().decode(Session.self, from: Data("{\"id\":\"s\",\"title\":\"S\",\"status\":\"RUNNING\"\(json)}".utf8)))
        }
        let shared = #","visibility":"TEAM""#
        XCTAssertNil(try work(""))
        XCTAssertEqual(try work(shared)?.kind, .session)
        XCTAssertEqual(try work(shared + #","taskId":"t","taskTitle":"T""#).map { [$0.kind.rawValue, $0.id, $0.title] }, ["task", "t", "T"])
        XCTAssertEqual(try work(shared + #","projectId":"p","projectTitle":"P""#).map { [$0.kind.rawValue, $0.id, $0.title] },
                       ["project", "p", "P"])
        XCTAssertEqual(TeamAccounts.sharingNote(WorkRef(kind: .task, id: "t", title: "T", standing: .init(visibility: .onlyMe))),
                       "Sharing includes its task “T”. You stay in charge, and you can make it private again.")
    }

    func testWhereWhatACardCreatesGoes() {
        let acme = AccountSummary(id: team, kind: .team, name: "Acme"), own = AccountSummary(id: me, kind: .personal, name: "Hailong")
        let line = { (account: AccountSummary, visibility: WorkVisibility?, project: Bool, decider: CardDecider?) in
            TeamAccounts.whereLine(account: account, visibility: visibility, intoProject: project, decider: decider, reader: self.reader)
        }
        XCTAssertEqual(line(acme, .onlyMe, false, CardDecider(userId: me, you: true)),
                       .init(locked: true, text: "Only you see it · answers to you · runs on Acme’s runner"))
        XCTAssertEqual(line(acme, .team, false, CardDecider(userId: mei, you: false)),
                       .init(text: "Everyone in Acme sees it · answers to Mei · runs on Acme’s runner"))
        XCTAssertEqual(line(acme, .team, true, nil).text, "Seen by whoever sees the project · answers to you · runs on Acme’s runner")
        XCTAssertEqual(line(own, nil, false, nil), .init(locked: true, text: "Only you see it · answers to you · runs on your runner"))
        XCTAssertEqual(line(acme, nil, false, nil), .init(text: "answers to you · runs on Acme’s runner"))
    }

    func testACardThatNamesNobodyAnswersToWhoeverIsInCharge() {
        let decider = { TeamAccounts.decider(of: $0, role: $1, reader: self.reader) }
        XCTAssertNil(decider(nil, .owner))
        XCTAssertNil(TeamAccounts.decider(of: WorkStanding(visibility: .team, responsibleId: mei), role: .owner, reader: nil))
        XCTAssertEqual(decider(WorkStanding(visibility: .team, responsibleId: me), .member), CardDecider(userId: me, you: true))
        let meis = CardDecider(userId: mei, you: false)
        XCTAssertEqual(decider(WorkStanding(visibility: .team, responsibleId: mei), .owner), meis)
        XCTAssertEqual(TeamAccounts.waitingOn(meis, reader: reader), "Waiting on Mei")
        XCTAssertEqual(TeamAccounts.waitingOn(CardDecider(admins: true, you: false), reader: reader), "Waiting on an admin")
        // What somebody left behind answers to the Owners, each of them.
        let left = WorkStanding(visibility: .team, handedOverToOwners: true)
        XCTAssertEqual([AccountRole.owner, .admin].map { decider(left, $0)?.you }, [true, false])
    }

    func testWhetherACreateGoesIntoAProject() throws {
        let goes = { (tool: String, json: String) in Approvals.goesIntoProject(toolName: tool, input: try decode(JSONValue.self, json)) }
        XCTAssertTrue(try goes("orbit_task_create", #"{"title":"T","projectId":"p"}"#))
        XCTAssertTrue(try goes("orbit_task_batch", #"{"tasks":[{"title":"T"},{"title":"U","projectId":"p"}]}"#))
        XCTAssertFalse(try goes("orbit_task_batch", #"{"tasks":[{"title":"T"}]}"#))
        XCTAssertFalse(try goes("orbit_project_create", #"{"title":"P","projectId":"p"}"#))
    }

    func testRoles() {
        XCTAssertEqual(TeamAccounts.grantable(by: .owner), [.owner, .admin, .member, .viewer])
        XCTAssertEqual(TeamAccounts.grantable(by: .admin), [.admin, .member, .viewer])
        XCTAssertEqual(TeamAccounts.grantable(by: .member), [])
        XCTAssertFalse(TeamAccounts.manages(.admin, .owner))
        XCTAssertTrue(TeamAccounts.manages(.admin, .admin))
    }

    func testALinkIntoATeam() {
        let link = { (url: String) in TeamAccounts.link(URL(string: url)!) }
        XCTAssertEqual(link("https://orbit.example/team-invite#abc-1"), .invitation(token: "abc-1"))
        XCTAssertEqual(link("https://orbit.example/join#abc-2"), .join(token: "abc-2"))
        XCTAssertNil(link("https://orbit.example/join"))
        XCTAssertNil(link("https://orbit.example/docs/join#abc"), "a page of something else")
        XCTAssertNil(link("https://orbit.example/sessions#abc"))
    }

    func testATeamsPageNamesTheTeamAndTheAddressInsideIt() {
        let page = { (url: String) in TeamAccounts.page(of: URL(string: url)!) }
        XCTAssertEqual(page("https://orbit.example/a/acme/tasks/x?tab=1#r")?.slug, "acme")
        XCTAssertEqual(page("https://orbit.example/a/acme/tasks/x?tab=1#r")?.url.absoluteString,
                       "https://orbit.example/tasks/x?tab=1#r")
        XCTAssertEqual(page("https://orbit.example/a/acme")?.url.absoluteString, "https://orbit.example/")
        XCTAssertNil(page("https://orbit.example/tasks/x"))
        XCTAssertNil(page("orbit://session/x"))
    }

    /// What apiserver `PushService.notifyJoinAsked` sends: an agent's message that names the request.
    func testSomebodyAsksToJoinAndTheAlertOpensTheirRequest() {
        let request = "0190a000-0000-7000-8000-0000000000c1"
        XCTAssertEqual(Notifications.intent(actionId: "com.apple.UNNotificationDefaultActionIdentifier",
                                            userInfo: ["kind": "agent-message", "joinRequestID": request, "accountID": team]),
                       .openJoinRequest(requestID: PublicID.toPublic(request)), "as the server's lists spell it")
    }

    func testAnAlertNamesItsAccountAndOpensThere() {
        let account = AccountSummary(id: team, kind: .team, name: "Lab")
        let event = NotificationEvent.needsApproval(sessionID: "s", title: "T", count: 1)
        let content = Notifications.content(for: event, account: account)
        XCTAssertEqual(content.subtitle, "Lab")
        XCTAssertEqual(content.userInfo[Notifications.keyAccount], team)
        XCTAssertEqual(Notifications.content(for: event, account: nil), Notifications.content(for: event))
    }
}

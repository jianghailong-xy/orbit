import Foundation
import XCTest
@testable import OrbitKit

private let me = "0190a000-0000-7000-8000-000000000001"
private let mei = "0190a000-0000-7000-8000-000000000002"

/// A task in a team: who may share it, whom it waits on, who judges it, and the requests to take one out.
final class TeamTaskTests: XCTestCase, WiringTestCase {
    private func reader(_ role: AccountRole = .admin) -> TeamAccounts.Reader {
        .init(userID: me, teamName: "Acme", members: AccountMembers(
            members: [AccountMember(userId: me, role: role, name: "Hailong"),
                      AccountMember(userId: mei, role: .member, name: "Mei")]), role: role)
    }

    private func task(_ json: String = "") throws -> TaskItem {
        try JSONDecoder().decode(TaskItem.self, from: Data(#"{"id":"t","title":"Pricing","status":"OPEN"\#(json)}"#.utf8))
    }

    private func inCharge(_ person: String, _ json: String = "") throws -> TaskItem {
        try task(#","visibility":"TEAM","requestedById":"\#(person)","responsibleId":"\#(person)""# + json)
    }

    // MARK: the control

    func testATaskGoesByItselfOrByItsProject() throws {
        XCTAssertNil(WorkRef(try task()), "a personal account's task has no control")
        let alone = try XCTUnwrap(WorkRef(try inCharge(me)))
        XCTAssertEqual([alone.kind.rawValue, alone.id, alone.title], ["task", "t", "Pricing"])
        let filed = try XCTUnwrap(WorkRef(try inCharge(me, #","projectId":"p","project":{"id":"p","title":"Launch"}"#)))
        XCTAssertEqual([filed.kind.rawValue, filed.id, filed.title], ["project", "p", "Launch"])
    }

    func testOnlyThePersonInChargeOfATaskSharesIt() throws {
        let mine = try inCharge(me).standing, meis = try inCharge(mei).standing
        for role in [AccountRole.member, .admin, .owner] {
            XCTAssertTrue(TeamAccounts.shares(role: role, standing: mine, reader: reader(role)))
            XCTAssertFalse(TeamAccounts.shares(role: role, standing: meis, reader: reader(role)))
        }
    }

    func testTheSheetSpeaksOfTheTask() throws {
        let alone = try XCTUnwrap(WorkRef(try inCharge(me)))
        XCTAssertEqual(TeamAccounts.whoCanSee(.task), "Who can see this task")
        XCTAssertEqual(TeamAccounts.whoCanSeeSession, "Who can see this session")
        XCTAssertEqual(TeamAccounts.teamSees(members: 6, under: .task), "6 members will see its sessions and comments")
        XCTAssertEqual(TeamAccounts.sharingNote(alone, on: .task), "You stay in charge, and you can make it private again.")
        XCTAssertEqual(TeamAccounts.privateNote(alone, on: .task, team: "Acme"),
                       "The rest of Acme stops seeing it. What members have already read, they have read.")
        let filed = WorkRef(kind: .project, id: "p", title: "Launch", standing: alone.standing)
        XCTAssertEqual(TeamAccounts.sharingNote(filed, on: .task),
                       "Sharing includes its project “Launch”. You stay in charge, and you can make it private again.")
    }

    func testTheTaskPageOpensTheSessionsSheet() throws {
        let page = try appSource("Views/TasksView.swift")
        XCTAssertTrue(page.contains("SessionAudienceButton(task: task) { audience = $0 }"))
        XCTAssertTrue(page.contains("SessionAudienceSheet(taskID: taskID, opened: $0)"))
        let line = try slice(page, from: "private func accountLine(_ task: TaskItem)", to: "\n    }")
        XCTAssertTrue(line.contains("if accounts.several {"), "a person in no team sees no line")
    }

    // MARK: whom it waits on

    func testATaskNamesWhoeverItWaitsOn() throws {
        XCTAssertEqual(TeamAccounts.waitingOnAnother(try inCharge(mei).standing, reader: reader()), "Waiting on Mei")
        XCTAssertNil(TeamAccounts.waitingOnAnother(try inCharge(me).standing, reader: reader()))
        XCTAssertNil(TeamAccounts.waitingOnAnother(try task().standing, reader: nil))
        // Until the members are read it says somebody else, not a former member.
        XCTAssertEqual(TeamAccounts.waitingOnAnother(try inCharge(mei).standing, reader: .init(userID: me, teamName: "Acme")),
                       "Waiting on another member")
    }

    func testWhatSomebodyLeftBehindWaitsOnTheOwners() {
        let left = WorkStanding(visibility: .team, requestedById: mei, handedOverToOwners: true)
        XCTAssertEqual(TeamAccounts.waitingOnAnother(left, reader: reader(.admin)), "Waiting on the owners")
        XCTAssertNil(TeamAccounts.waitingOnAnother(left, reader: reader(.owner)))
        let line = { TeamAccounts.rowLine(left, scope: .team, reader: self.reader($0), status: nil, waiting: "Needs your confirmation") }
        XCTAssertEqual(line(.member), .init(text: "Waiting on the owners"))
        XCTAssertEqual(line(.owner).waitsOnYou, "Needs your confirmation")
    }

    func testARunOfSomebodyElsesTaskDoesNotNeedYou() throws {
        let run = try JSONDecoder().decode(SessionRef.self, from: Data(
            #"{"id":"s","phase":"IDLE","released":false,"waitingOn":"PERSON"}"#.utf8))
        XCTAssertEqual(SessionDisplay.marks(run.displayFacts), [.needsYou])
        XCTAssertEqual(SessionDisplay.marks(run.displayFacts(asksAnother: false)), [.needsYou])
        XCTAssertEqual(SessionDisplay.marks(run.displayFacts(asksAnother: true)), [])
        // Only a person is somebody else: what holds the run is said to everybody.
        let held = try JSONDecoder().decode(SessionRef.self, from: Data(
            #"{"id":"s","phase":"PENDING","released":false,"waitingOn":"HOLD"}"#.utf8))
        XCTAssertEqual(SessionDisplay.marks(held.displayFacts(asksAnother: true)), [.onHold])
    }

    func testTheRunCardNamesWhoeverItWaitsOn() throws {
        let pill = { (waiting: String?) in
            TaskRunCardLogic.pill(try self.inCharge(mei), state: .needsYou, run: nil, evidenceRevision: "1", waitingOnAnother: waiting).label
        }
        XCTAssertEqual(try pill("Waiting on Mei"), "Waiting on Mei")
        XCTAssertEqual(try pill(nil), "Needs you · evidence r1")
    }

    /// Every place a task's own page says it waits for the reader first asks whether it waits on another.
    func testTheTaskPageNeverSaysYoursOfAnothersConfirmation() throws {
        let page = try appSource("Views/TasksView.swift")
        let detail = try XCTUnwrap(page.range(of: "struct TaskDetailContent"))
        for line in page[detail.lowerBound...].split(separator: "\n") where line.contains(".waitingForConfirmation") && line.contains("Words(") {
            XCTAssertTrue(line.contains("nother") && line.contains("??"), "\(line)")
        }
        XCTAssertFalse(page[detail.lowerBound...].contains("session.displayFacts"), "a run's marks are read with its task")
    }

    // MARK: who judges it

    func testInATeamThePersonInChargeJudgesIt() throws {
        let confirmed = #","completionCriterion":"OWNER_CONFIRMED""#
        XCTAssertEqual(TaskJudgment.chip(try inCharge(mei, confirmed), inTeam: true)?.text, "Judged by · the person in charge")
        // The server names who is in charge of a personal account's task too.
        XCTAssertEqual(TaskJudgment.chip(try inCharge(mei, confirmed))?.text, "Judged by · the account owner")
        XCTAssertEqual(TaskJudgment.chip(try inCharge(mei, #","completionCriterion":"EXECUTABLE""#), inTeam: true)?.text,
                       "Judged by · its acceptance command")
        let card = TaskStart(taskId: "t", title: "T", completionCriterion: .ownerConfirmed)
        XCTAssertEqual(TaskStartCard.judgedBy(card, inTeam: true), TeamAccounts.judgedByInCharge)
        XCTAssertEqual(TaskStartCard.judgedHow(card, inTeam: true), TeamAccounts.judgedHowInCharge)
        XCTAssertEqual(TaskStartCard.judgedBy(card), "Judged by · the account owner")
        let web = try repoSource("src/web/src/lib/taskStartCard.ts")
        XCTAssertTrue(web.contains("'\(TeamAccounts.judgedByInCharge)'") && web.contains("'\(TeamAccounts.judgedHowInCharge)'"))
    }

    // MARK: a request to take a task out

    func testARequestToTakeATaskOutSaysWhoAsks() throws {
        let requests = try JSONDecoder().decode([MoveRequest].self, from: Data("""
        [{"id":"m","kind":"task","requestedById":"\(mei)","createdAt":"2026-12-29T00:00:00Z","state":"PENDING"},
         {"id":"n","kind":"task","requestedById":"0190a000-0000-7000-8000-0000000000ff","createdAt":"2026-12-29T00:00:00Z"}]
        """.utf8))
        XCTAssertEqual(requests.map { TeamAccounts.asksToMoveOut($0, reader: reader()) },
                       ["Mei asks to move a task out of Acme", "A former member asks to move a task out of Acme"])
        let web = try repoSource("src/web/src/pages/AccountWaitingPage.tsx")
        XCTAssertTrue(web.contains(TeamAccounts.moveOutDetail))
        XCTAssertTrue(web.contains("asks to move a {request.kind} out of {team.name}"))
    }

    func testOnlyAnOwnerOrAdminReadsTheRequestsAndTheyCount() throws {
        let model = try appSource("AccountsModel.swift")
        XCTAssertTrue(model.contains("let moves = manages ? try? await api.moveRequests() : []"))
        XCTAssertTrue(model.contains("waitingOutOfSight.count + moveRequests.count"))
        XCTAssertTrue(try appSource("Views/AccountViews.swift").contains("ForEach(accounts.moveRequests) { MoveRequestCard(request: $0) }"))
    }
}

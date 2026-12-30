import Foundation
import Observation
import OrbitKit

/// The accounts the person is in, the one this app shows, and what a team needs beside its lists: its people, the
/// reader's own choices there, and the cards that wait on them (docs/team-design.md, docs/mocks/team-accounts).
///
/// `AppModel` keeps one for its whole life, and points it at a new client on each change of account (`enter`).
@MainActor
@Observable
final class AccountsModel {
    private(set) var all: [AccountSummary] = []
    /// The team this app is in; nil in the person's own account.
    private(set) var actingID: String?
    private(set) var members: AccountMembers?
    private(set) var visibilityDefault: WorkVisibility?
    private(set) var pushAsMe: PushAsMe?
    /// Every approval waiting on the reader in this team, the ones in conversations they do not see among them.
    private(set) var waiting: [WaitingApproval] = []
    /// The requests to take work out of the team, for an Owner or Admin to answer.
    private(set) var moveRequests: [MoveRequest] = []
    /// The switch sheet (a phone and an iPad); the Mac's is in the menu at the sidebar's foot.
    var switching = false
    /// Whose sessions the workspaces' lists show, in a team. Every list opens on Mine.
    var sessionScope = WorkScope.mine

    @ObservationIgnored private var api: APIClient?
    @ObservationIgnored private var readNotBefore = Date.distantPast

    var current: AccountSummary? { TeamAccounts.current(all, acting: actingID) }
    /// The team the app is in, or nil in the person's own account.
    var team: AccountSummary? { current.flatMap { $0.isTeam ? $0 : nil } }
    /// Whether the person has more than their own account. One who does not sees no chip and no colour anywhere.
    var several: Bool { all.count > 1 }
    /// What the reader may do here. In their own account everything, as before there were teams.
    var role: AccountRole { team?.role ?? .owner }
    /// Whether the machines, keys, workspaces and members here are the reader's to change.
    var manages: Bool { role >= .admin }
    /// Whether the reader may start and change work here: everybody but a team's viewer.
    var mayWork: Bool { role >= .member }
    /// What an empty Team list says; nil on Mine, and in the reader's own account.
    func nothingShared(_ noun: String, in scope: WorkScope) -> String? {
        scope == .team ? team.map { TeamAccounts.nothingShared(noun, team: $0.name) } : nil
    }
    /// The accounts beside this one with something waiting.
    var waitingElsewhere: Int { TeamAccounts.others(all, current: current).reduce(0) { $0 + $1.waitingCount } }

    /// The cards that have nowhere else to be answered: the reader does not see their conversation.
    var waitingOutOfSight: [WaitingApproval] { waiting.filter { $0.sessionTitle == nil } }
    /// What Waiting on you holds in a team. A viewer decides nothing, so nothing waits on them.
    var waitingCount: Int { (pushAsMe?.ask == true ? 1 : 0) + waitingOutOfSight.count + moveRequests.count }

    func reader(_ user: User?) -> TeamAccounts.Reader? {
        team.map { TeamAccounts.Reader(userID: user?.id, teamName: $0.name, members: members, role: $0.role) }
    }

    /// Point at the account `api` acts in. What was read of the last one goes; the accounts themselves stay.
    func enter(_ api: APIClient) {
        self.api = api
        actingID = api.account
        members = nil
        visibilityDefault = nil
        pushAsMe = nil
        waiting = []
        moveRequests = []
        sessionScope = .mine
        readNotBefore = .distantPast
    }

    /// Signed out: the next person here may be somebody else.
    func clear() {
        all = []
        actingID = nil
        switching = false
        members = nil
        visibilityDefault = nil
        pushAsMe = nil
        waiting = []
        moveRequests = []
        sessionScope = .mine
        api = nil
    }

    /// What the last launch knew, until this one's read answers.
    func restore(_ accounts: [AccountSummary]?) {
        if all.isEmpty, let accounts { all = accounts }
    }

    /// The accounts, and in a team its people and the reader's own part. False where the read failed.
    @discardableResult
    func load() async -> Bool {
        guard let api else { return false }
        readNotBefore = Date().addingTimeInterval(60)
        guard let read = try? await api.accounts(), self.api === api else {
            // Without the list there is no account row and no way to a team, so a miss is not left for the minute.
            readNotBefore = min(readNotBefore, Date().addingTimeInterval(10))
            return false
        }
        if all != read { all = read }
        if team != nil { await loadTeam() }
        return true
    }

    func refreshIfDue(now: Date = Date()) async {
        guard now >= readNotBefore else { return }
        await load()
    }

    func loadTeam() async {
        guard let api, team != nil else { return }
        let people = try? await api.accountMembers()
        guard self.api === api else { return }
        if let people, people != members { members = people }
        // A viewer creates nothing, answers nothing and pushes nothing.
        guard role > .viewer else { return }
        let push = try? await api.pushAsMe()
        let cards = try? await api.approvalsWaitingOnYou()
        let moves = manages ? try? await api.moveRequests() : []
        guard self.api === api else { return }
        if let moves, moves != moveRequests { moveRequests = moves }
        if let push, push != pushAsMe { pushAsMe = push }
        if let cards, cards != waiting { waiting = cards }
    }

    func loadVisibilityDefault() async {
        guard let api, team != nil else { return }
        if let read = try? await api.visibilityDefault(), self.api === api { visibilityDefault = read }
    }

    // MARK: writes — each answers nil once done, else why it was not

    func createTeam(_ name: String) async -> Result<AccountSummary, TeamError> {
        await attempt { api in
            let made = try await api.createTeam(name: name)
            _ = await self.load()
            return made
        }
    }

    func setVisibilityDefault(_ visibility: WorkVisibility, userID: String?) async -> String? {
        guard let userID else { return "Your account is still loading." }
        let before = visibilityDefault
        visibilityDefault = visibility
        let failure = await write { try await $0.setVisibilityDefault(visibility, userID: userID) }
        if failure != nil { visibilityDefault = before }
        return failure
    }

    func answerPushAsMe(_ answer: PushAsMeAnswer) async -> String? {
        await write { self.pushAsMe = try await $0.answerPushAsMe(answer) }
    }

    func decide(_ card: WaitingApproval, _ request: ApprovalDecisionRequest) async -> String? {
        let failure = await write { try await $0.decideWaitingApproval(card.id, request) }
        await loadTeam()
        return failure
    }

    func decide(_ request: MoveRequest, approve: Bool) async -> String? {
        let failure = await write { try await $0.decideMoveRequest(request.id, approve: approve) }
        await loadTeam()
        return failure
    }

    func rename(_ name: String) async -> String? { await write(thenRead: true) { try await $0.renameTeam(name) } }

    func invite(_ email: String, role: AccountRole) async -> Result<AccountInviteSent, TeamError> {
        await attempt { api in
            let sent = try await api.inviteMember(email: email, role: role)
            await self.loadTeam()
            return sent
        }
    }

    func revoke(_ invite: AccountInvite) async -> String? { await write(thenRead: true) { try await $0.revokeInvite(invite.id) } }

    func setRole(_ role: AccountRole, of member: AccountMember) async -> String? {
        await write(thenRead: true) { try await $0.setMemberRole(member.userId, role) }
    }

    func remove(_ member: AccountMember) async -> String? {
        await write(thenRead: true) { try await $0.removeMember(member.userId) }
    }

    func leave() async -> String? { await write { try await $0.leaveTeam() } }

    func setVisibility(_ work: WorkRef, _ visibility: WorkVisibility) async -> String? {
        await write { try await $0.setWorkVisibility(work.kind, id: work.id, visibility) }
    }

    func putInCharge(_ work: WorkRef, _ member: AccountMember) async -> String? {
        await write { try await $0.putInCharge(work.kind, id: work.id, userID: member.userId) }
    }

    private func write(thenRead: Bool = false, _ work: (APIClient) async throws -> Void) async -> String? {
        guard let api else { return "You're signed out." }
        do {
            try await work(api)
            if thenRead { await load() }
            return nil
        } catch {
            return Self.sentence(error)
        }
    }

    private func attempt<T>(_ work: (APIClient) async throws -> T) async -> Result<T, TeamError> {
        guard let api else { return .failure(TeamError(message: "You're signed out.")) }
        do { return .success(try await work(api)) }
        catch { return .failure(TeamError(message: Self.sentence(error))) }
    }

    /// What a team says of a refusal, else the server's own sentence as it wrote it, and a reason of the client's as one.
    private static func sentence(_ error: Error) -> String {
        if let said = TeamAccounts.refusal(error) { return said }
        let reason = APIClient.failureReason(error)
        let start = reason.prefix(1).uppercased() + reason.dropFirst()
        return [".", "!", "?"].contains(start.suffix(1)) ? start : start + "."
    }
}

struct TeamError: Error, Equatable { let message: String }

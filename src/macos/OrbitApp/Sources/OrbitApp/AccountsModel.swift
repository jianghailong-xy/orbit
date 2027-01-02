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
    /// The people who ask to join the team by its link, for an Owner or Admin to answer.
    private(set) var joinRequests: [TeamJoinRequest] = []
    /// The team's own link, as an Owner or Admin last read or made it; `joinLinkRead` tells none from not read yet.
    private(set) var joinLink: String?
    private(set) var joinLinkRead = false
    /// Whether anything at all is shared with the team. Asked for an Owner or Admin, until it is.
    private(set) var anyShared: Bool?
    /// The invitations sent to the reader's own address.
    private(set) var myInvites: [TeamInvitation] = []
    /// The switch sheet (a phone and an iPad); the Mac's is in the menu at the sidebar's foot.
    var switching = false
    /// Waiting on you presented directly (e.g. tapping an approval alert for a hidden team session).
    var showingWaiting = false
    /// Whose sessions the workspaces' lists show, in a team. Every list opens on Mine.
    var sessionScope = WorkScope.mine

    @ObservationIgnored private var api: APIClient?
    @ObservationIgnored private var readNotBefore = Date.distantPast
    /// Fired when a fresh `GET /account/approvals` read returns in a team, so iOS can reconcile
    /// delivered approval alerts (including hidden-session ones) without waiting for another snapshot.
    @ObservationIgnored var onWaitingApprovalsUpdated: (([WaitingApproval]) -> Void)?

    func openWaiting() {
        switching = false
        showingWaiting = true
    }

    func adoptWaitingApprovals(_ cards: [WaitingApproval]) {
        if cards != waiting { waiting = cards }
    }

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
    /// Whether the reader may pause or resume a project (`assertInCharge` on the server).
    func mayDecide(standing: WorkStanding?, reader: TeamAccounts.Reader?) -> Bool {
        TeamAccounts.mayDecide(standing: standing, role: role, reader: reader)
    }
    /// What an empty Team list says; nil on Mine, and in the reader's own account.
    func nothingShared(_ noun: String, in scope: WorkScope) -> String? {
        scope == .team ? team.map { TeamAccounts.nothingShared(noun, team: $0.name) } : nil
    }
    /// The accounts beside this one with something waiting.
    var waitingElsewhere: Int { TeamAccounts.others(all, current: current).reduce(0) { $0 + $1.waiting } }
    /// What the app's badge adds for them, as the server's push counts it: the conversations alone.
    var badgeElsewhere: Int { TeamAccounts.others(all, current: current).reduce(0) { $0 + $1.waitingCount } }
    /// Whether the way to the accounts says something is waiting there: in another, or somebody to let in, or an invitation.
    var calls: Bool { waitingElsewhere > 0 || (current?.joinRequests ?? 0) > 0 || !myInvites.isEmpty }

    /// The cards that have nowhere else to be answered: the reader does not see their conversation.
    var waitingOutOfSight: [WaitingApproval] { waiting.filter { $0.sessionTitle == nil } }
    /// What Waiting on you holds in a team. A viewer decides nothing, so nothing waits on them.
    var waitingCount: Int { (pushAsMe?.ask == true ? 1 : 0) + waitingOutOfSight.count + moveRequests.count + joinRequests.count }

    func reader(_ user: User?) -> TeamAccounts.Reader? {
        team.map { TeamAccounts.Reader(userID: user?.id, teamName: $0.name, members: members, role: $0.role) }
    }

    /// Point at the account `api` acts in. What was read of the last one goes; the accounts themselves stay.
    func enter(_ api: APIClient) {
        self.api = api
        actingID = api.account
        showingWaiting = false
        forgetTeam()
        readNotBefore = .distantPast
    }

    /// Signed out: the next person here may be somebody else.
    func clear() {
        all = []
        myInvites = []
        actingID = nil
        switching = false
        showingWaiting = false
        forgetTeam()
        api = nil
    }

    private func forgetTeam() {
        members = nil
        visibilityDefault = nil
        pushAsMe = nil
        waiting = []
        moveRequests = []
        joinRequests = []
        joinLink = nil
        joinLinkRead = false
        anyShared = nil
        sessionScope = .mine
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
        // A server from before these answers 404, and the last answer stays.
        if let invites = try? await api.myTeamInvites(), self.api === api, invites != myInvites { myInvites = invites }
        if team != nil {
            await loadTeam()
            await loadAnyShared()
        }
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
        let asking = manages ? try? await api.teamJoinRequests() : []
        guard self.api === api else { return }
        if let asking, asking != joinRequests { joinRequests = asking }
        if let moves, moves != moveRequests { moveRequests = moves }
        if let push, push != pushAsMe { pushAsMe = push }
        if let cards {
            if cards != waiting { waiting = cards }
            onWaitingApprovalsUpdated?(cards)
        }
    }

    func loadJoinLink() async {
        guard let api, manages, team != nil, let link = try? await api.teamLink(), self.api === api else { return }
        joinLink = link
        joinLinkRead = true
    }

    /// A kind at a time, so a team at work answers with its first; once something is, it is not asked again.
    func loadAnyShared() async {
        guard let api, manages, team != nil, anyShared != true else { return }
        do {
            var shared = try await !api.listSessions(view: .all, limit: 1, scope: .team).isEmpty
            if !shared { shared = try await !api.taskPage(limit: 1, counts: .none, scope: .team).items.isEmpty }
            if !shared { shared = try await !api.projects(scope: .team).isEmpty }
            if self.api === api { anyShared = shared }
        } catch {}
    }

    /// The newest of what the members shared, `limit` of each kind: projects, sessions, tasks. Nil where it could not be read.
    func sharedWork(_ limit: Int) async -> [WorkRef]? {
        guard let api, team != nil else { return nil }
        do {
            async let projects = api.projects(scope: .team)
            async let sessions = api.listSessions(view: .all, limit: limit, scope: .team)
            async let tasks = api.taskPage(limit: limit, counts: .none, scope: .team)
            let read = try await (projects, sessions, tasks.items)
            return read.0.prefix(limit).compactMap { work in work.standing.map { WorkRef(kind: .project, id: work.id, title: work.title, standing: $0) } }
                + read.1.compactMap { work in work.standing.map { WorkRef(kind: .session, id: work.id, title: work.title ?? "", standing: $0) } }
                + read.2.compactMap { work in work.standing.map { WorkRef(kind: .task, id: work.id, title: work.title, standing: $0) } }
        } catch { return nil }
    }

    func loadVisibilityDefault() async {
        guard let api, team != nil else { return }
        if let read = try? await api.visibilityDefault(), self.api === api { visibilityDefault = read }
    }

    // MARK: writes — each answers nil once done, else why it was not

    func createTeam(_ name: String, key: String) async -> Result<AccountSummary, TeamError> {
        await attempt { try await $0.createTeam(name: name, key: key) }
    }

    /// What came of inviting several people at once.
    struct Invited: Equatable {
        var sent = 0
        /// Invited, but Orbit could not email them: whoever invites sends the link, which is shown this once.
        var links: [AccountInviteSent] = []
        var refused: [String] = []
        var stopped: String?
        /// The addresses that were not invited, for another try.
        var left: [String] = []
    }

    /// Invites one address after another. One refused does not stop the rest; what would refuse them all does.
    func invite(_ emails: [String], role: AccountRole) async -> Invited {
        var outcome = Invited()
        guard let api else { return Invited(stopped: "You're signed out.", left: emails) }
        for (index, email) in emails.enumerated() {
            do {
                let sent = try await api.inviteMember(email: email, role: role)
                if sent.emailQueued { outcome.sent += 1 } else { outcome.links.append(sent) }
            } catch {
                if TeamSetup.stopsAll(error) {
                    outcome.stopped = Self.sentence(error)
                    outcome.left += emails[index...]
                    break
                }
                outcome.refused.append("\(email): \(Self.sentence(error))")
                outcome.left.append(email)
            }
        }
        await loadTeam()
        return outcome
    }

    /// The team's link, made the first time it is asked for. Nil with a reason where it could not be.
    func makeJoinLink(replace: Bool = false) async -> String? {
        await write {
            self.joinLink = try await $0.makeTeamLink(replace: replace)
            self.joinLinkRead = true
        }
    }

    func endJoinLink() async -> String? {
        await write {
            try await $0.endTeamLink()
            self.joinLink = nil
        }
    }

    /// Lets somebody in with `role`; with none, declines. The first answer counts, so the list is read again either way.
    func answer(_ request: TeamJoinRequest, role: AccountRole?) async -> String? {
        let failure = await write { try await $0.answerTeamJoin(request.id, role: role) }
        await load()
        return failure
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
    static func sentence(_ error: Error) -> String {
        if let said = TeamAccounts.refusal(error) { return said }
        let reason = APIClient.failureReason(error)
        let start = reason.prefix(1).uppercased() + reason.dropFirst()
        return [".", "!", "?"].contains(start.suffix(1)) ? start : start + "."
    }
}

struct TeamError: Error, Equatable { let message: String }

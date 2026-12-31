import Foundation

/// What the apps draw of a person's accounts and of a team's work (docs/mocks/team-accounts, boards 3 and 5).
public enum TeamAccounts {
    // MARK: colour and monogram

    /// A team's colour comes from its name, the same on every client: FNV-1a over the trimmed, lower-cased name.
    public static func colorIndex(_ name: String) -> Int {
        var hash: UInt32 = 0x811c_9dc5
        for byte in name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().utf8 {
            hash = (hash ^ UInt32(byte)) &* 0x0100_0193
        }
        return Int(hash % UInt32(palette.count))
    }

    /// Each colour as the line and the monogram draw it, and as text on a dark ground.
    public static let palette: [(solid: UInt32, onDark: UInt32)] = [
        (0x2563eb, 0x8ab0ff), (0x7c3aed, 0xb79bff), (0xbe185d, 0xf58ab5), (0x4d7c0f, 0xa3cf5f),
        (0xb45309, 0xf0a35e), (0x0369a1, 0x64bdf0), (0xa21caf, 0xe58bee), (0x0f8a7e, 0x4fd1c3),
    ]

    public static func monogram(_ name: String) -> String {
        name.trimmingCharacters(in: .whitespacesAndNewlines).first.map { String($0).uppercased() } ?? "?"
    }

    // MARK: the account row, the sheet and the chip

    /// "Team · 6 members", "Personal · only you".
    public static func subtitle(_ account: AccountSummary) -> String {
        account.isTeam ? "Team · \(count(account.memberCount, "member"))" : "Personal · only you"
    }

    /// The sheet's row also says what you are there: "Team · 6 members · Admin".
    public static func sheetSubtitle(_ account: AccountSummary) -> String {
        account.isTeam ? "\(subtitle(account)) · \(account.role.label)" : subtitle(account)
    }

    /// The account the app is in, of the accounts it knows; the person's own where nothing else is named.
    public static func current(_ accounts: [AccountSummary], acting id: String?) -> AccountSummary? {
        accounts.first { $0.isAccount(id) } ?? accounts.first { !$0.isTeam }
    }

    public static func others(_ accounts: [AccountSummary], current: AccountSummary?) -> [AccountSummary] {
        accounts.filter { $0.id != current?.id }
    }

    /// "3 waiting in other accounts:", or nil where nothing waits elsewhere.
    public static func waitingElsewhere(_ accounts: [AccountSummary], current: AccountSummary?) -> String? {
        let waiting = others(accounts, current: current).reduce(0) { $0 + $1.waitingCount }
        return waiting > 0 ? "\(waiting) waiting in other accounts:" : nil
    }

    public static func switched(to account: AccountSummary) -> String { "Switched to \(account.name)" }

    static func count(_ n: Int, _ noun: String) -> String { "\(n) \(noun)\(n == 1 ? "" : "s")" }

    // MARK: a row's line under its title

    /// One part of the line under a row's title.
    public struct RowLine: Equatable, Sendable {
        /// The lock before it: only its own people see this row.
        public var locked: Bool
        public var text: String
        /// Drawn on a line of its own, in amber: it waits on the reader.
        public var waitsOnYou: String?

        public init(locked: Bool = false, text: String, waitsOnYou: String? = nil) {
            self.locked = locked
            self.text = text
            self.waitsOnYou = waitsOnYou
        }
    }

    /// The people and the team a row is read with.
    public struct Reader: Equatable, Sendable {
        public var userID: String?
        public var teamName: String
        public var members: AccountMembers?
        /// What the reader is there: the Owners answer for what somebody left behind.
        public var role: AccountRole

        public init(userID: String?, teamName: String, members: AccountMembers? = nil, role: AccountRole = .owner) {
            self.userID = userID
            self.teamName = teamName
            self.members = members
            self.role = role
        }

        public func isYou(_ id: String?) -> Bool {
            guard let id, let userID else { return false }
            return PublicID.storageKey(id) == PublicID.storageKey(userID)
        }

        /// "you", a member's name, or nil for nobody the team knows.
        public func name(_ id: String?) -> String? {
            isYou(id) ? "you" : members?.member(id)?.shownName
        }

        /// Who decided what a record keeps, for a sentence that names them ("by Mei"); nil where the reader did, which
        /// the record's "you" sentence says. The one rule every such record goes by: the team lists a shared row for
        /// everybody, so "you" is said only to the one who decided it. A record that kept nobody says "a member".
        public func decidedBy(_ id: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
            guard let id else { return l10n.t(OrbitL10n.Sessions.deciderMember) }
            if isYou(id) { return nil }
            guard let members else { return l10n.t(OrbitL10n.Sessions.deciderAnotherMember) }
            return members.member(id)?.shownName ?? l10n.t(OrbitL10n.Sessions.deciderFormerMember)
        }

        /// The same in a sentence, where somebody who left is still said. Nil until the members are read.
        fileprivate func person(_ id: String) -> String? {
            name(id) ?? (members == nil ? nil : "a former member")
        }
    }

    /// Whether what this work asks for is asked of somebody else: the team lists a shared row for everybody, and only the
    /// one in charge is asked.
    public static func waitsOnAnother(_ standing: WorkStanding?, reader: Reader?) -> Bool {
        guard let standing, let reader else { return false }
        if standing.handedOverToOwners == true { return reader.role != .owner }
        return standing.responsibleId.map { !reader.isYou($0) } ?? false
    }

    /// "Waiting on Mei": who that is, or nil where what it asks is the reader's to answer.
    public static func waitingOnAnother(_ standing: WorkStanding?, reader: Reader?) -> String? {
        guard waitsOnAnother(standing, reader: reader), let standing, let reader else { return nil }
        return "Waiting on \(inCharge(standing, reader: reader) ?? "another member")"
    }

    /// Who is in charge, in a sentence; nil until the members are read.
    private static func inCharge(_ standing: WorkStanding, reader: Reader) -> String? {
        standing.handedOverToOwners == true ? "the owners" : standing.responsibleId.map { reader.person($0) } ?? "nobody"
    }

    /// The Mine list says who sees the row and who asked for it; the Team list says who is in charge. `status` is the
    /// row's own word ("Running", "Draft") and `waiting` what it needs ("Needs your confirmation"), which is the
    /// reader's to give only on what they are in charge of.
    public static func rowLine(_ standing: WorkStanding, scope: WorkScope, reader: Reader, status: String?,
                               waiting: String? = nil) -> RowLine {
        let another = waitsOnAnother(standing, reader: reader)
        let inCharge = Self.inCharge(standing, reader: reader)
        let asker = same(standing.requestedById, standing.responsibleId) ? nil : standing.requestedById.flatMap { reader.person($0) }
        var parts: [String] = []
        if waiting != nil, another, let inCharge {
            parts.append("Waiting on \(inCharge)")
        } else if standing.visibility == .onlyMe {
            var others: [String] = []
            for name in [asker, inCharge].compactMap({ $0 }) where !["you", "nobody"].contains(name) && !others.contains(name) {
                others.append(name)
            }
            parts.append((["Only you"] + others).joined(separator: " and "))
        } else if scope == .team {
            if let inCharge { parts.append("In charge: \(inCharge)") }
            if let asker { parts.append("asked by \(asker)") }
        } else {
            parts.append("Shared with \(reader.teamName)")
            if let asker, asker != "you" { parts.append("asked by \(asker)") }
            if let inCharge, inCharge != "you" { parts.append("in charge: \(inCharge)") }
        }
        if let status, !status.isEmpty, waiting == nil { parts.append(status) }
        return RowLine(locked: standing.visibility == .onlyMe, text: parts.joined(separator: " · "),
                       waitsOnYou: another ? nil : waiting)
    }

    public static let needsYourConfirmation = "Needs your confirmation"

    /// A task's own word on that line, and what it waits for.
    public static func taskWords(_ task: TaskItem) -> (status: String?, waiting: String?) {
        switch TaskListLogic.rowPhrase(task) {
        case .waitingForConfirmation?: (nil, needsYourConfirmation)
        case .underReview?: (OwnerConfirmations.underReview, nil)
        case .prerequisiteCancelled?: (TaskListCopy.prerequisiteCancelled, nil)
        case .waitingForPrerequisites?: (TaskListCopy.waitingForPrerequisites, nil)
        case .starts(let local)?: (TaskListCopy.starts(local), nil)
        case nil: (TaskListLogic.pill(task).label, nil)
        }
    }

    /// A list the team has nothing in yet.
    public static func nothingShared(_ noun: String, team: String) -> String { "Nobody has shared a \(noun) in \(team) yet." }

    private static func same(_ a: String?, _ b: String?) -> Bool {
        a.map(PublicID.storageKey) == b.map(PublicID.storageKey)
    }

    /// The person a row's avatar is of: who is in charge.
    public static func rowPerson(_ standing: WorkStanding, reader: Reader) -> AccountMember? {
        standing.handedOverToOwners == true ? nil : reader.members?.member(standing.responsibleId)
    }

    // MARK: a card on somebody else's work

    /// The cards about a piece of work, which its person answers. Any other card but an admin's is the engine's, and is
    /// answered by the member whose turn it is, which being in charge does not change.
    private static let workCards: Set<String> = [
        "orbit_task_create", "orbit_task_batch", "orbit_project_create", "orbit_dag_change", "orbit_blocker_resolve",
        "orbit_integration_skip_merge_check", "orbit_project_update_integration",
    ]
    public static func answersByTurn(_ toolName: String?) -> Bool { !workCards.contains(toolName ?? "") }

    /// Who a card answers to, or nil where that is the reader (or nobody says).
    public static func answersTo(_ decider: CardDecider?, byTurn: Bool = false, reader: Reader?) -> String? {
        guard let decider, !decider.you else { return nil }
        if decider.admins { return "Answers to an admin. This changes what the whole team shares." }
        guard let id = decider.userId else { return "Nobody is in charge of this any more." }
        let name = reader?.person(id) ?? "another member"
        return byTurn ? "Answers to \(name), whose turn is running." : "Answers to \(name). Only the person in charge decides."
    }

    /// Who a card that names nobody answers to: the person in charge of the work it is about, or an Owner of what somebody
    /// left behind.
    public static func decider(of standing: WorkStanding?, role: AccountRole, reader: Reader?) -> CardDecider? {
        guard let standing, let reader else { return nil }
        return standing.handedOverToOwners == true
            ? CardDecider(you: role == .owner)
            : CardDecider(userId: standing.responsibleId, you: reader.isYou(standing.responsibleId))
    }

    /// The head of a card that waits for somebody else, in place of "Waiting on you".
    public static func waitingOn(_ decider: CardDecider, reader: Reader?) -> String {
        "Waiting on \(decider.admins ? "an admin" : decider.userId.flatMap { reader?.name($0) } ?? "nobody yet")"
    }

    /// Whether this reader may put somebody else in charge: the one who is, an Admin of work the team shares, an Owner of
    /// what somebody left behind.
    public static func handsOver(role: AccountRole, standing: WorkStanding?, reader: Reader?) -> Bool {
        guard let standing, let reader, role > .viewer else { return false }
        return reader.isYou(standing.responsibleId) || (standing.visibility == .team && role >= .admin)
            || leftToOwner(role: role, standing)
    }

    /// Who may share it or take it back: the one in charge, or an Owner of what somebody left behind.
    public static func shares(role: AccountRole, standing: WorkStanding?, reader: Reader?) -> Bool {
        guard let standing, let reader, role > .viewer else { return false }
        return reader.isYou(standing.responsibleId) || leftToOwner(role: role, standing)
    }

    private static func leftToOwner(role: AccountRole, _ standing: WorkStanding) -> Bool {
        role == .owner && standing.handedOverToOwners == true
    }

    /// Who may be put in charge of it: everybody who works in the team but the one who is.
    public static func successors(_ standing: WorkStanding?, reader: Reader?) -> [AccountMember] {
        (reader?.members?.members ?? []).filter { $0.role > .viewer && !same($0.userId, standing?.responsibleId) }
    }

    public static let handOver = "Put someone else in charge…"
    public static let handOverCaption = "Shown to Admins, for shared work only."
    public static let handOverTitle = "Who decides"
    public static let putInCharge = "Put in charge"

    /// "“Annual plans” answers to Mei now. Whoever you choose decides from here on, in their own name."
    public static func handOverLead(_ work: WorkRef, reader: Reader?) -> String {
        let who = work.standing.handedOverToOwners == true ? "the owners"
            : work.standing.responsibleId.map { reader?.person($0) ?? "another member" } ?? "nobody"
        return "\(work.title.isEmpty ? "This work" : "“\(work.title)”") answers to \(who) now. "
            + "Whoever you choose decides from here on, in their own name."
    }

    /// What a card that creates or starts work says beside its account's chip.
    public static func whereLine(account: AccountSummary, visibility: WorkVisibility?, intoProject: Bool,
                                 decider: CardDecider?, reader: Reader?) -> RowLine {
        let shared = account.isTeam && visibility == .team
        let project = account.isTeam && intoProject
        let isPrivate = !shared && !project && (!account.isTeam || visibility == .onlyMe)
        let seen = project ? "Seen by whoever sees the project" : shared ? "Everyone in \(account.name) sees it"
            : isPrivate ? "Only you see it" : nil
        let answers: String
        if !account.isTeam || decider?.you != false { answers = "you" }
        else if decider?.admins == true { answers = "an admin" }
        else { answers = decider?.userId.flatMap { reader?.name($0) } ?? "nobody yet" }
        let runs = "runs on \(account.isTeam ? "\(account.name)’s" : "your") runner"
        return RowLine(locked: isPrivate, text: [seen, "answers to \(answers)", runs].compactMap { $0 }.joined(separator: " · "))
    }

    public static let notInCharge = "NOT_IN_CHARGE"
    public static let accountNotFound = "ACCOUNT_NOT_FOUND"

    /// A refusal a team can say better than its server does; nil for any other.
    public static func refusal(_ error: Error) -> String? {
        switch APIClient.refusalCode(error) {
        case "WORK_PART_OF_OTHER_WORK": "This belongs to a task or project. Change it there."
        case "TEAM_VIEWER_NOT_IN_CHARGE": "A viewer can’t be in charge of work. Choose a member, an admin or an owner."
        case notInCharge: "Somebody else is in charge of this now, so only they can change it."
        case "TEAM_LAST_OWNER": "A team needs an owner. Make somebody else an owner first."
        case "ANOTHER_MEMBERS_TURN": "Another member’s turn is running. Your message is for the next one."
        default: nil
        }
    }

    // MARK: who can see it

    public static let onlyMe = "Only me"
    public static let onlyMeDetail = "You, and whoever you put in charge"

    public static let whoCanSeeSession = whoCanSee(.session)
    public static func whoCanSee(_ page: WorkKind) -> String { "Who can see this \(page.rawValue)" }
    public static let onlyInChargeShares = "Only the person in charge can change who sees it."

    /// "6 members will see all 42 messages"; without a count, "6 members will see every message".
    public static func teamSees(members: Int, messages: Int?) -> String {
        let all = messages.map { $0 == 1 ? "its 1 message" : "all \($0) messages" } ?? "every message"
        return "\(count(members, "member")) will see \(all)"
    }

    /// The same on a task's page, where what is under the work it goes by is seen with it.
    public static func teamSees(members: Int, under work: WorkKind) -> String {
        "\(count(members, "member")) will see its \(work == .project ? "tasks and their sessions" : "sessions and comments")"
    }

    /// What goes with the page's own work: it is seen by whoever sees the work it goes by.
    public static func sharingNote(_ work: WorkRef, on page: WorkKind = .session) -> String {
        let with = work.kind == page || work.title.isEmpty ? "" : "Sharing includes its \(work.kind.rawValue) “\(work.title)”. "
        return with + "You stay in charge, and you can make it private again."
    }
    /// The way back says what it cannot undo.
    public static func privateNote(_ work: WorkRef, on page: WorkKind = .session, team: String) -> String {
        let with = work.kind == page || work.title.isEmpty ? "" : " and its \(work.kind.rawValue) “\(work.title)”"
        return "The rest of \(team) stops seeing it\(with). What members have already read, they have read."
    }

    public static func share(with team: String) -> String { "Share with \(team)" }
    public static let makePrivate = "Make private"

    // MARK: how a task is judged

    /// In a team it is the person in charge who confirms, whoever owns the team (web `taskJudgedBy`).
    public static let judgedByInCharge = "Judged by · the person in charge"
    public static let judgedHowInCharge = "The person in charge confirms it in Orbit once the run says it is done, or sends it back."

    // MARK: a request to take work out of the team

    /// An admin sees who asks, and not what is in it.
    public static func asksToMoveOut(_ request: MoveRequest, reader: Reader) -> String {
        "\(reader.members?.member(request.requestedById)?.shownName ?? "A former member") asks to move a \(request.kind) out of \(reader.teamName)"
    }
    public static let moveOutDetail = "It would leave the team for their own account. What is in it is not shown here."

    // MARK: the composer

    public static func ask(_ account: AccountSummary) -> String {
        "Ask an agent in \(account.isTeam ? account.name : "Personal")…"
    }
    public static func viewsOnly(_ team: String) -> String {
        "You can view \(team)’s work. Ask an admin to make you a member to work here."
    }
    public static func newSession(_ visibility: WorkVisibility, team: String) -> String {
        visibility == .onlyMe ? "A new session here is private to you until you share it." : "Everyone in \(team) will see this session."
    }
    /// Over a page only an Owner or Admin changes.
    public static func adminOnly(_ team: String) -> String { "Only an owner or admin of \(team) can change this." }
    public static func noMachine(_ team: String) -> String { "No machine in \(team) yet" }
    public static let noMachineHelp = "Work runs on the team’s machines. An owner or admin can add one."

    // MARK: Settings › Visibility

    public static func newWorkHeader(_ team: String) -> String { "New work in \(team)" }
    public static let newWorkOnlyMe = "You, and whoever you put in charge. Share any item later."
    public static func newWorkTeam(members: Int) -> String {
        "All \(count(members, "member")) see what you create from now on."
    }
    public static func newWorkFooter(_ team: String) -> String {
        "Your own choice in \(team). It changes nothing that already exists."
    }

    // MARK: Push as me

    /// Whether landings go to GitHub under the reader's own name (board 7, ㉗ and ㉘).
    public enum PushAsMeCopy {
        public static let title = "Pushing to GitHub"
        public static func question(_ team: String) -> String { "Let \(team) push to GitHub under your name?" }
        public static let lead = "When work you answer for lands, Orbit would push it to GitHub as you."
        public static func points(_ team: String) -> [String] {
            ["For each push, a short-lived GitHub token of yours goes to the team’s machine.",
             "That token can reach every repository Orbit’s GitHub App lets you reach, which may include repositories "
                 + "outside \(team).",
             "If you don’t allow it, your work still lands, through a pull request."]
        }
        public static func changeLater(_ team: String) -> String {
            "You can change this in Settings → \(team) → Pushing to GitHub."
        }
        public static let allow = "Allow"
        public static let refuse = "Don’t allow"

        public static func header(_ team: String) -> String { "When your work lands in \(team)" }
        public static let pullRequest = "Through a pull request"
        public static let pullRequestDetail = "Nothing of yours goes to the team’s machine."
        public static let myName = "Push under my name"
        public static func myNameDetail(_ team: String) -> String {
            "For each push, a short-lived GitHub token of yours goes to the team’s machine. It can reach every "
                + "repository Orbit’s GitHub App lets you reach, which may include repositories outside \(team)."
        }
        public static func footer(_ team: String) -> String {
            "Your own choice in \(team). Nobody else can make it for you."
        }
    }

    // MARK: links

    /// A page of a team as the web writes it, `/a/<slug>/tasks/<id>`: the team, and the address inside it. A page of
    /// the person's own account has no team in front.
    public static func page(of url: URL) -> (slug: String, url: URL)? {
        guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              ["http", "https"].contains(parts.scheme?.lowercased()) else { return nil }
        let path = parts.percentEncodedPath.split(separator: "/", omittingEmptySubsequences: true)
        guard path.count >= 2, path[0] == "a", let slug = String(path[1]).removingPercentEncoding else { return nil }
        parts.percentEncodedPath = "/" + path.dropFirst(2).joined(separator: "/")
        return parts.url.map { (slug, $0) }
    }

    /// The token of `https://<server>/team-invite#<token>`, on any host: a self-hosted server sends its own.
    public static func inviteToken(_ url: URL) -> String? {
        guard ["http", "https"].contains(url.scheme?.lowercased()), url.pathComponents.last == "team-invite",
              let token = url.fragment, !token.isEmpty else { return nil }
        return token
    }

    /// The invitation as the app shows it (board 7, ㉓ and ㉔).
    public enum InviteCopy {
        public static func title(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.teamInviteSheetTitle) }

        public static func body(email: String?, _ l10n: OrbitL10n) -> String {
            let lead = email.map { l10n.t(OrbitL10n.Settings.teamInviteSheetSignedIn, ["email": .text($0)]) + " " } ?? ""
            return lead + l10n.t(OrbitL10n.Settings.teamInviteSheetBody)
        }

        public static func join(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.teamInviteSheetJoin) }
        public static func notNow(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.teamJoinNotNow) }
        public static func signIn(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.teamInviteSheetSignIn) }
        public static func useAnotherAccount(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Settings.teamJoinOtherAccount) }
        public static func joined(team: String, _ l10n: OrbitL10n) -> String {
            l10n.t(OrbitL10n.Settings.teamInviteSheetJoined, ["team": .text(team)])
        }

        /// Why it cannot be accepted, or nil for a failure worth trying again.
        public static func refusal(_ error: Error, _ l10n: OrbitL10n) -> (title: String, body: String)? {
            switch APIClient.refusalCode(error) {
            case "TEAM_INVITE_OTHER_EMAIL":
                return (l10n.t(OrbitL10n.Settings.teamJoinRefuseOtherTitle),
                        l10n.t(OrbitL10n.Settings.teamJoinRefuseOtherText))
            case "TEAM_INVITE_EXPIRED":
                return (l10n.t(OrbitL10n.Settings.teamJoinRefuseExpiredTitle),
                        l10n.t(OrbitL10n.Settings.teamJoinRefuseExpiredText))
            case "TEAM_INVITE_NOT_FOUND":
                return (l10n.t(OrbitL10n.Settings.teamJoinRefuseNotFoundTitle),
                        l10n.t(OrbitL10n.Settings.teamJoinRefuseNotFoundText))
            default:
                return nil
            }
        }
    }

    /// "expires in 6 days", "expires within a day", "expired".
    public static func expiry(_ expiresAt: String?, now: Date) -> String {
        guard let at = expiresAt.flatMap(RelativeTime.parse) else { return "invited" }
        let days = Int((at.timeIntervalSince(now) / 86_400).rounded(.up))
        return days <= 0 ? "expired" : days == 1 ? "expires within a day" : "expires in \(days) days"
    }

    /// The roles `role` may give or invite: only an Owner makes an Owner.
    public static func grantable(by role: AccountRole) -> [AccountRole] {
        role == .owner ? AccountRole.allCases.reversed() : role == .admin ? [.admin, .member, .viewer] : []
    }

    /// Whether `role` may change or remove a member with `other`.
    public static func manages(_ role: AccountRole, _ other: AccountRole) -> Bool {
        role == .owner || (role == .admin && other != .owner)
    }
}

/// Which list of a team's work a page shows: what is the reader's, or everything the team shares.
public enum WorkScope: String, Codable, Sendable, CaseIterable {
    case mine
    case team

    public var label: String { self == .mine ? "Mine" : "Team" }
}

extension OrbitL10n {
    /// A record's sentence: `you` where `name` is nil, which is the reader's own decision and everything in a personal
    /// account, else `member`, which names who decided it (`TeamAccounts.Reader.decidedBy`).
    func decided(_ you: String, _ member: String, by name: String?, _ params: [String: Argument] = [:]) -> String {
        guard let name else { return t(you, params) }
        return t(member, params.merging(["name": .text(name)]) { own, _ in own })
    }
}

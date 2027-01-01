import Foundation

// A person's accounts, their own and the teams they are in (docs/team-design.md): what the server says of each, of the
// people in it, of who sees a piece of its work and of who decides a card. What the apps draw from these is
// App/TeamAccounts.swift.

public enum AccountKind: String, Codable, Sendable {
    case personal = "PERSONAL"
    case team = "TEAM"
}

/// A member's role in a team, least able first, so `role >= .admin` reads as "at least an Admin".
public enum AccountRole: String, Codable, Sendable, CaseIterable, Comparable {
    case viewer = "VIEWER"
    case member = "MEMBER"
    case admin = "ADMIN"
    case owner = "OWNER"

    public static func < (a: AccountRole, b: AccountRole) -> Bool { a.rank < b.rank }
    private var rank: Int { Self.allCases.firstIndex(of: self)! }

    public var label: String {
        switch self {
        case .viewer: return "Viewer"
        case .member: return "Member"
        case .admin: return "Admin"
        case .owner: return "Owner"
        }
    }
}

/// One row of `GET /accounts`: the person's own account first, then their teams.
public struct AccountSummary: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let kind: AccountKind
    public let name: String
    public let slug: String?
    public let role: AccountRole
    public let memberCount: Int
    /// The conversations there that need this person's answer.
    public let waitingCount: Int
    /// The people who ask to join it, for an owner or admin of it. Apart from `waitingCount`, which is what the badge adds up.
    public let joinRequests: Int

    public init(id: String, kind: AccountKind, name: String, slug: String? = nil, role: AccountRole = .owner,
                memberCount: Int = 1, waitingCount: Int = 0, joinRequests: Int = 0) {
        self.id = id
        self.kind = kind
        self.name = name
        self.slug = slug
        self.role = role
        self.memberCount = memberCount
        self.waitingCount = waitingCount
        self.joinRequests = joinRequests
    }

    /// A team just created, renamed or joined comes without `waitingCount`: only `GET /accounts` counts.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.init(id: try c.decode(String.self, forKey: .id), kind: try c.decode(AccountKind.self, forKey: .kind),
                  name: try c.decode(String.self, forKey: .name), slug: try c.decodeIfPresent(String.self, forKey: .slug),
                  role: try c.decode(AccountRole.self, forKey: .role), memberCount: try c.decode(Int.self, forKey: .memberCount),
                  waitingCount: try c.decodeIfPresent(Int.self, forKey: .waitingCount) ?? 0,
                  joinRequests: try c.decodeIfPresent(Int.self, forKey: .joinRequests) ?? 0)
    }

    /// Everything there that waits on this person.
    public var waiting: Int { waitingCount + joinRequests }

    public var isTeam: Bool { kind == .team }

    public func isAccount(_ id: String?) -> Bool {
        id.map { PublicID.storageKey($0) == PublicID.storageKey(self.id) } ?? false
    }
}

public struct AccountMember: Codable, Equatable, Sendable, Identifiable {
    public let userId: String
    public let role: AccountRole
    public let addedAt: String?
    public let name: String?
    public let email: String?
    public var id: String { userId }

    public init(userId: String, role: AccountRole, addedAt: String? = nil, name: String?, email: String? = nil) {
        self.userId = userId
        self.role = role
        self.addedAt = addedAt
        self.name = name
        self.email = email
    }

    /// The name they gave, else the address they were invited at.
    public var shownName: String {
        for text in [name, email] {
            if let text = text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty { return text }
        }
        return "A member"
    }
}

public struct AccountInvite: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let email: String
    public let role: AccountRole
    public let expiresAt: String?
}

/// `GET /account/members`.
public struct AccountMembers: Codable, Equatable, Sendable {
    public let members: [AccountMember]
    public let invites: [AccountInvite]

    public init(members: [AccountMember], invites: [AccountInvite] = []) {
        self.members = members
        self.invites = invites
    }

    public func member(_ userID: String?) -> AccountMember? {
        guard let key = userID.map(PublicID.storageKey) else { return nil }
        return members.first { PublicID.storageKey($0.userId) == key }
    }
}

/// `POST /account/invites`: the invitation, and the link in its email. Where the server sent no email (`emailQueued`
/// false) the link is the only way the person hears of it.
public struct AccountInviteSent: Decodable, Equatable, Sendable {
    public let email: String
    public let emailQueued: Bool
    public let link: String
}

/// What the link in an invitation says it is for (`POST /accounts/invites/view`), and, with its id, an invitation sent to
/// the reader's own address (`GET /accounts/invites`).
public struct TeamInvitation: Codable, Equatable, Sendable {
    public let id: String?
    public let teamName: String
    public let invitedBy: String?
    public let role: AccountRole
    /// Partly hidden where only the link is known: anybody may hold a forwarded one.
    public let email: String
    public let expiresAt: String?
}

/// `POST /accounts/join/view`: what a team's own link says it is for.
public struct TeamLinkView: Codable, Equatable, Sendable {
    public let teamName: String
    public let invitedBy: String?
}

/// Where the reader stands with a link's team: in it, or what came of asking.
public struct TeamJoinStanding: Codable, Equatable, Sendable {
    public struct Request: Codable, Equatable, Sendable {
        public let id: String
        public let state: String
        public let teamName: String
        public var declined: Bool { state == "DECLINED" }
    }

    public let account: AccountSummary?
    public let request: Request?
}

/// Somebody who asks to join the team by its link.
public struct TeamJoinRequest: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let name: String
    public let email: String
}

/// Who sees a piece of a team's work.
public enum WorkVisibility: String, Codable, Sendable {
    case onlyMe = "PRIVATE"
    case team = "TEAM"
}

public enum WorkKind: String, Sendable {
    case session, task, project, schedule
}

/// What a team's server says beside every session, task, project and schedule it lists. Absent from a personal account's
/// lists and an older server, where a row reads as it always did; a personal account's single task or session carries it,
/// so it does not say that the account is a team.
public struct WorkStanding: Codable, Equatable, Hashable, Sendable {
    public var visibility: WorkVisibility
    public var requestedById: String?
    /// The member in charge: the only one its cards answer to.
    public var responsibleId: String?
    /// Its person left, and the owners answer for it together.
    public var handedOverToOwners: Bool?

    public init(visibility: WorkVisibility, requestedById: String? = nil, responsibleId: String? = nil,
                handedOverToOwners: Bool? = nil) {
        self.visibility = visibility
        self.requestedById = requestedById
        self.responsibleId = responsibleId
        self.handedOverToOwners = handedOverToOwners
    }

    /// The fields sit on the row itself, so they are read from the row's own decoder.
    static func beside(_ decoder: Decoder) -> WorkStanding? { try? WorkStanding(from: decoder) }
}

/// Who is reading. A team lists a shared conversation for everybody while its cards wait on one of them, so what a row
/// asks (`Session.pendingApprovals`) is read as this person: nothing, where it asks somebody else.
public enum AccountReader {
    private final class Held: @unchecked Sendable {
        private let lock = NSLock()
        private var id: String?
        var value: String? {
            get { lock.withLock { id } }
            set { lock.withLock { id = newValue } }
        }
    }
    private static let held = Held()

    public static var userID: String? {
        get { held.value }
        set { held.value = newValue }
    }

    public static func isReader(_ id: String?) -> Bool {
        guard let id, let you = userID else { return false }
        return PublicID.storageKey(id) == PublicID.storageKey(you)
    }

    /// Whether another member is in charge of it.
    public static func isAnother(_ standing: WorkStanding?) -> Bool {
        guard let person = standing?.responsibleId, standing?.handedOverToOwners != true, let you = userID, person != you else { return false }
        return PublicID.storageKey(person) != PublicID.storageKey(you)
    }
}

/// A piece of a team's work that has its own person and its own visibility: what goes under it follows it, so a session
/// of a task goes by the task, and a task of a project by the project.
public struct WorkRef: Equatable, Sendable, Identifiable {
    public let kind: WorkKind
    public let id: String
    public let title: String
    public let standing: WorkStanding

    public init(kind: WorkKind, id: String, title: String, standing: WorkStanding) {
        self.kind = kind
        self.id = id
        self.title = title
        self.standing = standing
    }

    /// The work a conversation goes by; nil in a personal account.
    public init?(_ session: Session) {
        guard let standing = session.standing else { return nil }
        let project = session.projectId ?? (session.taskId == nil ? nil : session.projectMembership?.projectId)
        if let project {
            self.init(kind: .project, id: project,
                      title: session.projectTitle ?? session.projectMembership?.projectTitle ?? "", standing: standing)
        } else if let task = session.taskId {
            self.init(kind: .task, id: task, title: session.taskTitle ?? session.title ?? "", standing: standing)
        } else {
            self.init(kind: .session, id: session.id, title: session.title ?? "", standing: standing)
        }
    }

    /// The work a task goes by; nil in a personal account.
    public init?(_ task: TaskItem) {
        guard let standing = task.standing else { return nil }
        if let project = task.projectId {
            self.init(kind: .project, id: project, title: task.project?.title ?? "", standing: standing)
        } else {
            self.init(kind: .task, id: task.id, title: task.title, standing: standing)
        }
    }
}

/// Who answers a waiting card in a team.
public struct CardDecider: Codable, Equatable, Sendable {
    /// The member it answers to; nil where it answers to the team's admins, or to nobody.
    public let userId: String?
    public let admins: Bool
    /// Whether that is the person reading.
    public let you: Bool

    public init(userId: String? = nil, admins: Bool = false, you: Bool) {
        self.userId = userId
        self.admins = admins
        self.you = you
    }
}

/// One of `GET /account/approvals`: a card that waits on the reader, with the conversation it was asked in. A nil
/// `sessionTitle` is a conversation the reader does not see: the card is answered where it is, with nothing to open.
public struct WaitingApproval: Decodable, Equatable, Sendable, Identifiable {
    public let approval: ApprovalInfo
    public let sessionId: String?
    public let sessionTitle: String?
    public let requestedById: String?
    public var id: String { approval.id }

    private enum CodingKeys: String, CodingKey { case sessionId, sessionTitle, requestedById }

    public init(from decoder: Decoder) throws {
        approval = try ApprovalInfo(from: decoder)
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = try c.decodeIfPresent(String.self, forKey: .sessionId)
        sessionTitle = try c.decodeIfPresent(String.self, forKey: .sessionTitle)
        requestedById = try c.decodeIfPresent(String.self, forKey: .requestedById)
    }
}

/// One of `GET /account/move-requests`: work its person asks to take out of the team, as an admin sees it.
public struct MoveRequest: Decodable, Equatable, Sendable, Identifiable {
    public let id: String
    public let kind: String
    public let requestedById: String
}

public enum PushAsMeAnswer: String, Codable, Sendable {
    case allowed = "ALLOWED"
    case refused = "REFUSED"
}

/// `GET /account/push-as-me`.
public struct PushAsMe: Decodable, Equatable, Sendable {
    public let answer: PushAsMeAnswer?
    public let ask: Bool

    public init(answer: PushAsMeAnswer? = nil, ask: Bool = false) {
        self.answer = answer
        self.ask = ask
    }
}

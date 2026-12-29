import Foundation

/// A team's Cloud Machines and its members' own sign-ins (docs/team-design.md §6.1 and §6.2; docs/mocks/team-accounts,
/// boards 11 and 12). A personal account has neither: `Runner.assignedTo` is absent there, and every answer below is then
/// what it was before teams.
public enum TeamMachines {
    // MARK: whose a Cloud Machine is

    public enum Whose: Equatable, Sendable {
        case yours(String)
        case theirs(String)
        case nobodys
    }

    /// Nil on every machine but a team's Cloud Machine.
    public static func whose(_ runner: Runner, reader: String? = AccountReader.userID) -> Whose? {
        switch runner.assignedTo {
        case nil: return nil
        case .nobody?: return .nobodys
        case .member(let person)?:
            guard let reader, same(person.id, reader) else { return .theirs(person.shownName) }
            return .yours(person.shownName)
        }
    }

    /// Whether a Cloud Machine is the reader's own: always in a personal account, and in a team only the one assigned to
    /// them.
    public static func isReaders(_ runner: Runner, reader: String? = AccountReader.userID) -> Bool {
        switch whose(runner, reader: reader) {
        case nil, .yours?: return true
        case .theirs?, .nobodys?: return false
        }
    }

    /// Under a machine's name in every list.
    public static func listLine(_ runner: Runner, reader: String? = AccountReader.userID) -> String? {
        switch whose(runner, reader: reader) {
        case nil: return nil
        case .yours(let name)?, .theirs(let name)?: return "Assigned to \(name)"
        case .nobodys?: return "Assigned to nobody yet"
        }
    }

    public static let assignedTo = "Assigned to"

    /// The machine page's row: whose it is, and what that means.
    public static func pageRow(_ whose: Whose) -> (title: String, detail: String) {
        switch whose {
        case .yours(let name): return (name, "Your Cloud Machine. Your sessions start here.")
        case .theirs(let name): return (name, "Their sessions start here.")
        case .nobodys: return ("Nobody yet", "An admin can assign it to a member.")
        }
    }

    // MARK: assigning it

    public static let assignEllipsis = "Assign…"
    public static let assign = "Assign"
    public static func assignTitle(_ machine: String) -> String { "Assign \(machine)" }

    /// One person the machine can go to; `userID` nil is Nobody.
    public struct Choice: Equatable, Sendable, Identifiable {
        public let userID: String?
        public let name: String
        public let note: String?
        public var id: String { userID ?? "" }
    }

    /// Who has it now first, then the team's other members, then Nobody.
    public static func choices(_ assignment: RunnerAssignment?, members: [AccountMember]) -> [Choice] {
        let holder = holder(assignment)
        let current = holder.map { Choice(userID: $0.id, name: $0.shownName, note: "Has it now") }
        let others = members.filter { member in holder.map { !same($0.id, member.userId) } ?? true }
            .map { Choice(userID: $0.userId, name: $0.shownName, note: $0.role.label) }
        let nobody = Choice(userID: nil, name: "Nobody", note: assignment == .nobody ? "Has it now" : nil)
        return [current].compactMap { $0 } + others + [nobody]
    }

    /// Whether `choice` is how the machine stands already, which leaves nothing to assign.
    public static func stands(_ choice: Choice, _ assignment: RunnerAssignment?) -> Bool {
        switch (holder(assignment)?.id, choice.userID) {
        case (nil, nil): return true
        case (let held?, let chosen?): return same(held, chosen)
        default: return false
        }
    }

    /// What assigning it to `choice` does, said before it is confirmed.
    public static func consequences(of choice: Choice, _ assignment: RunnerAssignment?) -> [String] {
        [choice.userID == nil ? "No member's sessions start on this machine by default."
             : "\(choice.name)'s next sessions start on this machine.",
         "What runs here now goes on.",
         "The disk stays as it is.",
         holder(assignment).map { "\($0.shownName)'s sign-ins stay theirs." } ?? "Members' sign-ins stay theirs.",
         "The machine's browser is cleared."]
    }

    private static func holder(_ assignment: RunnerAssignment?) -> RunnerPerson? {
        guard case .member(let person)? = assignment else { return nil }
        return person
    }

    // MARK: having none

    static let seatsTakenCode = "MANAGED_RUNNER_SEATS_TAKEN"

    /// The server's sentence for a member whose team has no machine left for them, in the place of Set up. A viewer, who
    /// can have none, is told nothing.
    public static func seatsTaken(_ status: ManagedRunnerStatus?, role: AccountRole?) -> String? {
        guard let role, role >= .member, let status, status.enabled, status.managementState == "NOT_PROVISIONED",
              status.reason?.code == seatsTakenCode, let message = status.reason?.message, !message.isEmpty else { return nil }
        return message
    }

    // MARK: members' own sign-ins

    public static let signInsNote = "Your sign-ins here are used only for sessions you ask for."

    /// The accounts an engine's page and row list. In a team the Default of an engine that keeps accounts is the machine's
    /// own login, which is nobody's: it is left out.
    public static func lines(_ lines: [RunnerPageFormat.AccountLine], engine: String,
                             inTeam: Bool) -> [RunnerPageFormat.AccountLine] {
        guard inTeam, RunnerPageFormat.keepsAccounts(engine) else { return lines }
        return lines.filter { !$0.isDefault }
    }

    /// What a runner declares when it can delete one sign-in on request (runner-go default_sign_out.go).
    public static let accountSignOutCapability = "account-sign-out/v1"

    public static let membersSignIns = "Members' sign-ins"
    public static let noMemberSignedIn = "No member has signed in here yet."
    public static let membersSignInsFooter = "Only the member who signed in can change a sign-in."

    /// A member's sign-in as an owner or admin reads it: whose, on which engine and since when.
    public struct LoginRow: Equatable, Sendable, Identifiable {
        public let id: Int
        public let title: String
        public let detail: String
    }

    public static func loginRows(_ logins: [RunnerMemberLogin], timeZone: TimeZone = .current) -> [LoginRow] {
        logins.enumerated().map { index, login in
            let since = login.signedInAt.flatMap(RelativeTime.parse).map {
                "Since " + RelativeTime.formatDate($0, format: "MMM d, yyyy", locale: "en_US_POSIX", timeZone: timeZone)
            }
            return LoginRow(id: index, title: login.member?.shownName ?? "Somebody who left the team",
                            detail: [RunnerPageFormat.engineName(login.engine), since,
                                     login.member == nil ? "Still to be signed out" : nil]
                                .compactMap { $0 }.joined(separator: " · "))
        }
    }

    /// The refusals of a sign-in whose words are the server's to say.
    static let signInRefusals: Set<String> = ["RUNNER_RELAY_BUSY", "LOGIN_TAKEN", "LOGIN_NOT_YOURS"]

    public static func signInRefusal(_ error: Error) -> String? {
        guard let code = APIClient.refusalCode(error), signInRefusals.contains(code) else { return nil }
        return APIClient.failureReason(error)
    }

    // MARK: a session waiting for its requester's sign-in

    public static let waitingTitle = "Waiting for a sign-in"
    public static let openTheRunner = "Open the runner"

    /// Whether a queued session's error says it waits for a sign-in of the member who asked for it.
    public static func waitsForSignIn(_ error: String) -> Bool {
        error.hasPrefix("Not signed in to ")
            && error.contains(" on this runner. A session runs only on a login of the member who asked for it,")
    }

    /// Whether signing in is what starts it: not where nobody asked for it, nor on another member's own runner.
    static func signInStartsIt(_ error: String) -> Bool { error.contains("once they sign in on the runner's page") }

    private static func same(_ a: String, _ b: String) -> Bool { PublicID.storageKey(a) == PublicID.storageKey(b) }
}

/// What the reader may do on a machine's pages: everything in a personal account. In a team, an owner or admin changes the
/// machine, a member signs in for themselves, and a viewer only signs out.
public struct MachineAccess: Equatable, Sendable {
    public let inTeam: Bool
    /// The machine's own settings: installs, updates, capacity, its name.
    public let manages: Bool
    /// Signing in, and an account's name and pause.
    public let signsIn: Bool

    public static let personal = MachineAccess(teamRole: nil)

    /// `teamRole` is nil in a personal account.
    public init(teamRole: AccountRole?) {
        inTeam = teamRole != nil
        manages = teamRole.map { $0 >= .admin } ?? true
        signsIn = teamRole.map { $0 >= .member } ?? true
    }
}

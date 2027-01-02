import Foundation

// Making a team and getting people into it (docs/team-onboarding-design.md, docs/mocks/team-create): what the pages of
// it decide. The words are the catalog's (`OrbitL10n.Settings.team…`), the same as the web's.

/// A link somebody opened to get into a team.
public enum TeamLink: Equatable, Sendable {
    /// An invitation sent to one address: joining by it is immediate.
    case invitation(token: String)
    /// The team's own link: whoever has it may ask, and an owner or admin lets each person in.
    case join(token: String)
    /// An invitation to the reader's own address, picked among their accounts.
    case mine(TeamInvitation)
}

/// One of the pages over the whole app that make a team, welcome somebody to one, or let somebody in.
public enum TeamPage: Equatable, Sendable {
    case create, getStarted, invite, welcome
    /// Waiting on you, on the request a notification is about.
    case waiting(joinRequest: String)
}

public enum TeamSetup {
    // MARK: inviting several people at once

    private static let separators = CharacterSet(charactersIn: ",;\u{FF0C}\u{FF1B}\u{3000}").union(.whitespacesAndNewlines)
    private static let wrapping = CharacterSet(charactersIn: "<>\"'()")

    /// The addresses in what was typed or pasted, each once. `Mei <MEI@acme.com>` gives `mei@acme.com`, and "Mei" beside
    /// it: a word that is no address is told, not dropped.
    public static func addresses(_ text: String) -> [String] {
        var seen = Set<String>()
        return text.components(separatedBy: separators)
            .map { $0.trimmingCharacters(in: wrapping).lowercased() }
            .filter { !$0.isEmpty && seen.insert($0).inserted }
    }

    public static func isAddress(_ text: String) -> Bool {
        text.range(of: #"^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$"#, options: .regularExpression) != nil
    }

    /// Whether the next address would be refused the same way: the day's limit, the seats, or a server that did not answer.
    public static func stopsAll(_ error: Error) -> Bool {
        guard case APIError.http(let status, _) = error else { return true }
        return status == 403 || status == 429 || status >= 500 || APIClient.refusalCode(error) == "TEAM_SEATS_FULL"
    }

    // MARK: what a new team still needs

    /// The lines of Get started. Nil is still being read.
    public struct Progress: Equatable, Sendable {
        public let people: Bool
        public let workspace: Bool?
        public let shared: Bool?

        public init(people: Bool, workspace: Bool?, shared: Bool?) {
            self.people = people
            self.workspace = workspace
            self.shared = shared
        }

        /// Whether a line is known to be open.
        public var unfinished: Bool { !people || workspace == false || shared == false }

        public var lead: String {
            workspace != true ? OrbitL10n.Settings.teamStartLead
                : people && shared == true ? OrbitL10n.Settings.teamStartLeadDone : OrbitL10n.Settings.teamStartLeadReady
        }
    }

    // MARK: joining

    public static func joinsAs(_ role: AccountRole) -> String {
        switch role {
        case .owner: return OrbitL10n.Settings.teamJoinRoleOwner
        case .admin: return OrbitL10n.Settings.teamJoinRoleAdmin
        case .member: return OrbitL10n.Settings.teamJoinRoleMember
        case .viewer: return OrbitL10n.Settings.teamJoinRoleViewer
        }
    }

    /// Whether somebody with no account can open one here, and how. `apple`: this app offers Sign in with Apple.
    public static func signupLine(_ methods: SignInMethods, apple: Bool) -> String {
        let google = methods.google && methods.googleSignup
        let apple = apple && methods.apple && methods.appleSignup
        if google && apple { return OrbitL10n.Settings.teamJoinSignupBoth }
        if google { return OrbitL10n.Settings.teamJoinSignupGoogle }
        return apple ? OrbitL10n.Settings.teamJoinSignupApple : OrbitL10n.Settings.teamJoinNoSignup
    }

    /// Where somebody who just got in starts: what the team shares, or, for who manages it, the team's own first page.
    public static func firstPage(_ role: AccountRole) -> TeamPage? { role >= .admin ? nil : .welcome }
}

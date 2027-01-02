import Foundation

/// Every sentence of a new account's welcome card (docs/mocks/new-user-onboarding, board 02): on the
/// managed runner's draft, on a bare machine's setup card, and for an account with no machine. The words are the
/// catalog's `sessions.welcome*` keys, the ones the web's `src/web/src/lib/welcomeCopy.ts` draws
/// (`WelcomeCopyParityTests`); names match its constants, which are the same words in English.
public enum WelcomeCopy {
    /// The card's words in the reader's language.
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        /// The first word of the account's name: "Welcome to Orbit, Mia". Without a name, no comma.
        public func title(name: String?) -> String {
            let first = (name ?? "").split(whereSeparator: { $0.isWhitespace }).first.map(String.init) ?? ""
            return first.isEmpty ? l10n.t(OrbitL10n.Sessions.welcomeTitle)
                : l10n.t(OrbitL10n.Sessions.welcomeTitleNamed, ["name": .text(first)])
        }
        public var lead: String { l10n.t(OrbitL10n.Sessions.welcomeLead) }
        public var computer: String { l10n.t(OrbitL10n.Sessions.welcomeComputer) }
        public var computerOwn: String { l10n.t(OrbitL10n.Sessions.welcomeComputerOwn) }
        public var copyPrompt: String { l10n.t(OrbitL10n.Sessions.welcomeCopyPrompt) }
        public var runYourself: String { l10n.t(OrbitL10n.Sessions.welcomeRunYourself) }
        public var waitingConnect: String { l10n.t(OrbitL10n.Sessions.welcomeWaitingConnect) }
        public var noBrowser: String { l10n.t(OrbitL10n.Sessions.welcomeNoBrowser) }
        public var havingTrouble: String { l10n.t(OrbitL10n.Sessions.welcomeHavingTrouble) }
        public var model: String { l10n.t(OrbitL10n.Sessions.welcomeModel) }
        public var modelHelp: String { l10n.t(OrbitL10n.Sessions.welcomeModelHelp) }
        public var afterStepOne: String { l10n.t(OrbitL10n.Sessions.welcomeAfterStepOne) }
        public var first: String { l10n.t(OrbitL10n.Sessions.welcomeFirst) }
        public var firstHelp: String { l10n.t(OrbitL10n.Sessions.welcomeFirstHelp) }
        /// Each one finishes in an empty folder within minutes. Picking one only fills the composer.
        public var examples: [String] {
            [OrbitL10n.Sessions.welcomeExampleWeather, OrbitL10n.Sessions.welcomeExampleRepo,
             OrbitL10n.Sessions.welcomeExamplePhotos].map { l10n.t($0) }
        }
        public var placeholder: String { l10n.t(OrbitL10n.Sessions.welcomePlaceholder) }
    }
    private static let en = Words(OrbitL10n(.en))

    public static func welcomeTitle(name: String?) -> String { en.title(name: name) }
    public static var WELCOME_LEAD: String { en.lead }

    public static var WELCOME_COMPUTER: String { en.computer }
    // Step 1's two ways in (docs/mocks/add-runner-with-agent, welcome-card): the agent on that computer first, the
    // command under it.
    public static var WELCOME_COMPUTER_OWN: String { en.computerOwn }
    /// The sentence to paste into that computer's agent; `origin` is the server's, as the install command's. It is
    /// the agent's to read, so it stays English whatever language the card is in.
    public static func welcomeAgentPrompt(origin: String) -> String {
        "Add this machine to my Orbit at \(origin). Follow \(origin)/runner-setup.md and tell me when it needs my approval."
    }
    public static var WELCOME_COPY_PROMPT: String { en.copyPrompt }
    public static var WELCOME_RUN_YOURSELF: String { en.runYourself }
    public static var WELCOME_WAITING_CONNECT: String { en.waitingConnect }
    public static var WELCOME_NO_BROWSER: String { en.noBrowser }
    public static var WELCOME_HAVING_TROUBLE: String { en.havingTrouble }

    public static var WELCOME_MODEL: String { en.model }
    public static var WELCOME_MODEL_HELP: String { en.modelHelp }
    public static var WELCOME_AFTER_STEP_ONE: String { en.afterStepOne }

    public static var WELCOME_FIRST: String { en.first }
    public static var WELCOME_FIRST_HELP: String { en.firstHelp }
    public static var WELCOME_EXAMPLES: [String] { en.examples }

    public static var WELCOME_PLACEHOLDER: String { en.placeholder }
}

/// The welcome card's rules (docs/mocks/new-user-onboarding, board 03), the web's `WelcomeCard.tsx`'s.
public enum Welcome {
    /// Whether this account has never had a session: the Open list and the Completed list, each read
    /// with `limit=1`, both answered empty. A read that failed (nil) is an account that is not new.
    /// Nothing is stored to remember it (board 03, rule 1).
    public static func isNewAccount(openRows: Int?, completedRows: Int?) -> Bool {
        openRows == 0 && completedRows == 0
    }

    /// What a read the welcome depends on has said so far.
    public enum Read: Equatable, Sendable { case unread, answered, failed }

    /// What an iPhone shows an account with no machine (docs/mocks/iphone-welcome-redesign, board 03).
    public enum PhoneStep: Equatable, Sendable { case checking, failed, connect, machines }

    /// Connecting a computer is asked for only once both reads have said there is no other way: an Orbit Cloud machine
    /// to use or set up, or an account that is not new, has the machine list instead.
    public static func phoneStep(cloud: Read, cloudOffered: Bool, sessions: Read, isNew: Bool) -> PhoneStep {
        if (sessions == .answered && !isNew) || (cloud == .answered && cloudOffered) { return .machines }
        if cloud == .failed || sessions == .failed { return .failed }
        return cloud == .answered && sessions == .answered ? .connect : .checking
    }

    /// The names tried, in order, for the folder a first task is made in: one already there is left alone.
    public static let firstFolders = ["my-first-project"] + (2...5).map { "my-first-project-\($0)" }

    /// The example the composer holds, if it holds one untouched (the web marks it pressed).
    public static func picked(_ composerText: String, _ example: String) -> Bool {
        composerText.trimmingCharacters(in: .whitespacesAndNewlines) == example
    }
}

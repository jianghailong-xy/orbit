import Foundation

/// A task whose next automatic start stands down because no account that could run it can run now
/// (docs/account-health-owner-surface-contract.md §3; web `TaskAccountHold.tsx`), or because no model in its
/// tier or one below can (`MODEL_TIER_UNAVAILABLE`, docs/model-routing-design.md §3.6). Served on the task read,
/// on `GET /tasks` items and on a project's task rows; nil unless a hold stands.
public struct TaskAccountHold: Codable, Equatable, Sendable {
    public struct Account: Codable, Equatable, Sendable {
        public let provider: String
        public let engine: String?
        /// The provider's words, e.g. `Cursor said "Add a payment method to continue"`.
        public let line: String
        public let until: String?

        public init(provider: String, engine: String? = nil, line: String, until: String? = nil) {
            self.provider = provider; self.engine = engine; self.line = line; self.until = until
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            provider = try c.decodeIfPresent(String.self, forKey: .provider) ?? ""
            engine = try c.decodeIfPresent(String.self, forKey: .engine)
            line = try c.decodeIfPresent(String.self, forKey: .line) ?? ""
            until = try c.decodeIfPresent(String.self, forKey: .until)
        }
    }

    /// `ACCOUNT_NEEDS_ACTION`, `MODEL_TIER_UNAVAILABLE` or `ORBIT_MODELS_STOPPED`.
    public let kind: String
    /// `ORBIT_MODELS_STOPPED`: which of Orbit's free-use stops it is.
    public var code: String? = nil
    /// The sentence to show: the provider's words and the next try, or the tiers the task waits for.
    public let reason: String
    /// When the first account is tried again (ISO).
    public let until: String?
    public let accounts: [Account]
    /// A pinned task held with relaxation off: `orbit-settings:relaxBlockedPins`.
    public let setting: String?

    /// A tier wait is answered by a model coming within reach, and Orbit's free use by a model of one's own or by
    /// waiting, not on an account's page: neither offers Open account.
    public var offersAccount: Bool { kind != "MODEL_TIER_UNAVAILABLE" && kind != "ORBIT_MODELS_STOPPED" }

    /// The free-use stops a model of one's own ends; a held credit and the day's limit end by themselves.
    public var connectsModel: Bool {
        guard kind == "ORBIT_MODELS_STOPPED", let stop = code.flatMap(OrbitModelsStop.init(rawValue:)) else { return false }
        return stop == .notAccepted || stop == .usedUp || stop == .ended
    }

    public init(kind: String = "ACCOUNT_NEEDS_ACTION", reason: String, until: String? = nil,
                accounts: [Account] = [], setting: String? = nil) {
        self.kind = kind; self.reason = reason; self.until = until; self.accounts = accounts; self.setting = setting
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = try c.decodeIfPresent(String.self, forKey: .kind) ?? "ACCOUNT_NEEDS_ACTION"
        reason = try c.decodeIfPresent(String.self, forKey: .reason) ?? ""
        until = try c.decodeIfPresent(String.self, forKey: .until)
        accounts = (try? c.decodeIfPresent([Account].self, forKey: .accounts)) ?? []
        setting = try c.decodeIfPresent(String.self, forKey: .setting)
        code = try? c.decodeIfPresent(String.self, forKey: .code)
    }
}

/// The sign-in hold on a task (an engine signed out), read only for whether it stands: it wins over the account hold.
public struct TaskSignInHoldMark: Codable, Equatable, Sendable {
    public init() {}
}

public enum TaskAccountHoldCopy {
    /// The hold's words in one language, by the web's keys (`TaskAccountHold.tsx`).
    public struct Words: Sendable {
        private let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        public var held: String { l10n.t(OrbitL10n.Projects.taskHeld) }
        public var openAccount: String { l10n.t(OrbitL10n.Projects.taskHoldOpenAccount) }
        public var runElsewhere: String { l10n.t(OrbitL10n.Projects.taskHoldRunElsewhere) }
        /// The stop card's words.
        public var connectModel: String { l10n.t(OrbitL10n.Sessions.freeTrialConnect) }
    }

    private static let en = Words(OrbitL10n(.en))

    public static let held = en.held
    public static let openAccount = en.openAccount
    public static let runElsewhere = en.runElsewhere
    /// Where "Run pinned tasks elsewhere" is: Model routing (`SETTING_ROWS.relaxBlockedPins`).
    public static let relaxSettingKey = "relaxBlockedPins"

    /// Where "Run pinned tasks elsewhere" is in-app: Model routing (`SettingsPage.modelRouting`).
    public static var relaxSettingPlace: SettingPlace? {
        SettingsFromConversation.place(relaxSettingKey)
    }

    /// Model routing on the web, at "Run pinned tasks elsewhere".
    public static func relaxPinsURL(base: URL) -> URL {
        var parts = URLComponents(url: base.appendingPathComponent("settings/providers/routing"),
                                  resolvingAgainstBaseURL: false)
        parts?.fragment = relaxSettingKey
        return parts?.url ?? base
    }

    /// The hold's text for a row: `Held · Cursor said "…" · Next try 13:19`; with no accounts, `Held · <reason>`.
    public static func line(_ hold: TaskAccountHold, now: Date = Date(), timeZone: TimeZone = .current,
                            l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let first = hold.accounts.first else {
            return l10n.t(OrbitL10n.Projects.taskHoldLine, ["reason": .text(hold.reason)])
        }
        if let until = hold.until.flatMap(RelativeTime.parse) {
            return l10n.t(OrbitL10n.Projects.taskHoldLineNext,
                          ["reason": .text(first.line), "time": .text(stamp(until, now: now, timeZone: timeZone, l10n: l10n))])
        }
        return l10n.t(OrbitL10n.Projects.taskHoldLine, ["reason": .text(first.line)])
    }

    /// When the next try is: English keeps `AccountHealth.stamp` (`13:19`, `Dec 3, 13:19`); another
    /// language writes the same two shapes in its own date words, as the web's `pauseResumeTime` does.
    private static func stamp(_ date: Date, now: Date, timeZone: TimeZone, l10n: OrbitL10n) -> String {
        guard l10n.language != .en else { return AccountHealth.stamp(date, now: now, timeZone: timeZone) }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let time = l10n.formatDate(date, template: "HHmm", timeZone: timeZone)
        return calendar.isDate(date, inSameDayAs: now)
            ? time : "\(l10n.formatDate(date, template: "MMMd", timeZone: timeZone)), \(time)"
    }

    /// Where Connect your own signs a model in: the task's workspace's machine, else Orbit Cloud, else the first one.
    public static func connectMachine(workspaceID: String?, workspaces: [Agent], runners: [Runner],
                                      managedRunnerID: String? = ManagedRunnerIdentity.runnerID) -> Runner? {
        let assigned = workspaces.first { $0.id == workspaceID }?.runnerId
        return runners.first { $0.id == assigned }
            ?? runners.first { RunnerPageFormat.isManaged($0, managedRunnerID: managedRunnerID) }
            ?? runners.first
    }

    /// The whole sentence, the line's accessible name: `… · Open account` when the line offers it, or its
    /// `Connect your own`.
    public static func accessibilityLine(_ hold: TaskAccountHold, now: Date = Date(), timeZone: TimeZone = .current,
                                         l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let text = line(hold, now: now, timeZone: timeZone, l10n: l10n)
        if hold.connectsModel { return "\(text) · \(Words(l10n).connectModel)" }
        return hold.offersAccount ? "\(text) · \(Words(l10n).openAccount)" : text
    }

    /// A row draws the line only while nothing else says why it isn't running: not while it runs or is queued,
    /// and not when the sign-in hold stands (that one wins).
    public static func showsOnRow(_ hold: TaskAccountHold?, signInHold: TaskSignInHoldMark?, running: Bool,
                                  queued: Bool) -> Bool {
        hold != nil && signInHold == nil && !running && !queued
    }
}

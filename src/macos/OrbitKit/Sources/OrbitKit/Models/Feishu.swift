import Foundation

// The wire shapes of Settings → Integrations → Feishu (docs/feishu-bot-design.md §4.1, §5, §8.1, §14; shared `feishu.ts`):
// the account's own Feishu or Lark app. The App Secret goes in and never comes back, so no type read here can hold one.
// Values the server may add to (platform, modes, reasons) stay strings.

public enum FeishuPlatform: String, CaseIterable, Sendable {
    case feishu = "FEISHU"
    case lark = "LARK"
}

/// Who can use the bot, and what the sessions other people start run with (§14.1).
public struct FeishuAccessSettings: Codable, Equatable, Sendable {
    public static let ownerOnly = "OWNER_ONLY"
    public static let availabilityScope = "AVAILABILITY_SCOPE"

    public var mode: String
    public var workspaceId: String?
    public var permissionMode: String
    public var maxRunningPerPerson: Int
    public var sessionsPerDayPerPerson: Int
    public var maxRunningTotal: Int
    public var sessionsPerDayTotal: Int

    public init(mode: String, workspaceId: String? = nil, permissionMode: String = "auto", maxRunningPerPerson: Int = 1,
                sessionsPerDayPerPerson: Int = 10, maxRunningTotal: Int = 3, sessionsPerDayTotal: Int = 50) {
        self.mode = mode
        self.workspaceId = workspaceId
        self.permissionMode = permissionMode
        self.maxRunningPerPerson = maxRunningPerPerson
        self.sessionsPerDayPerPerson = sessionsPerDayPerPerson
        self.maxRunningTotal = maxRunningTotal
        self.sessionsPerDayTotal = sessionsPerDayTotal
    }

    public var isOpen: Bool { mode == Self.availabilityScope }

    /// What `PUT …/access` is sent. Only you sends the mode alone, so opening the bot again needs nothing re-entered.
    public var change: [String: JSONValue] {
        guard isOpen else { return ["mode": .string(mode)] }
        return [
            "mode": .string(mode),
            "workspaceId": workspaceId.map(JSONValue.string) ?? .null,
            "permissionMode": .string(permissionMode),
            "maxRunningPerPerson": .int(maxRunningPerPerson),
            "sessionsPerDayPerPerson": .int(sessionsPerDayPerPerson),
            "maxRunningTotal": .int(maxRunningTotal),
            "sessionsPerDayTotal": .int(sessionsPerDayTotal),
        ]
    }

    /// Whether Save has something to write: a change, and a workspace once the bot is open to others.
    public func canSave(over saved: FeishuAccessSettings) -> Bool {
        self != saved && (!isOpen || workspaceId != nil)
    }
}

public struct FeishuApp: Codable, Equatable, Sendable {
    public let platform: String
    public let appId: String
    public let hasSecret: Bool
    /// A secret is saved and the server can no longer decrypt it.
    public let secretUnreadable: Bool
    public let enabled: Bool
    /// `TITLES_ONLY` | `FULL`.
    public let messageDetail: String
    public let approvalsInFeishu: Bool
    public let showOrbit: Bool
    public let alertsInFeishu: Bool
    public let defaultWorkspaceId: String?
    public let ownerOpenId: String?
    public let ownerName: String?
    public let botName: String?
    public let lastEventAt: String?
    public let lastError: String?
    /// How many Orbit servers hold the app's long connection now.
    public let connectedReplicas: Int
    public let access: FeishuAccessSettings
}

/// `GET /integrations/feishu`, and what every write of the app answers.
public struct FeishuIntegration: Codable, Equatable, Sendable {
    /// The administrators' switch.
    public let allowed: Bool
    public let app: FeishuApp?
    /// The account has an Orbit Cloud runner that can drive the developer console.
    public let agentSetupReady: Bool?

    /// The web's page reads again every 3 s until the app has its owner.
    public var isSettingUp: Bool { allowed && app?.ownerOpenId == nil }
}

/// `POST /integrations/feishu/connect-codes`: a one-time code that makes its sender the owner.
public struct FeishuConnectCode: Codable, Equatable, Sendable {
    public let code: String
    public let expiresAt: String
    public let applink: String
}

/// One group of `GET /integrations/feishu/chats`.
public struct FeishuChatRoute: Codable, Equatable, Sendable, Identifiable {
    /// The one session a group follows. No title: it is gone, or this reader does not see it.
    public struct Follows: Codable, Equatable, Sendable {
        public let id: String
        public let title: String?
    }

    public let id: String
    public let chatName: String?
    /// `CONNECT` (its own settings) | `OPEN_ACCESS` (uses the app's).
    public let source: String
    public let firstUsedByName: String?
    public let firstUsedAt: String?
    public let sessionsToday: Int
    public let workspaceId: String
    public let permissionMode: String
    /// Nil for a group whose messages start sessions, and from a server that does not send it.
    public let followsSession: Follows?
    public let allowedOpenIds: [String]
    public let maxConcurrentSessions: Int
    public let sessionsPerDay: Int
    public let enabled: Bool
    /// `BOT_REMOVED` | `OWNER`.
    public let disabledReason: String?

    public var usesAppSettings: Bool { source == "OPEN_ACCESS" }
    /// The bot is out of the group, so its switch cannot be turned back on from here.
    public var botRemoved: Bool { !enabled && disabledReason == "BOT_REMOVED" }
}

public struct FeishuChatRoutes: Codable, Equatable, Sendable {
    public let routes: [FeishuChatRoute]
}

/// `GET /integrations/feishu/setup-sessions/:userCode`: the app an agent staged for the owner to approve.
public struct FeishuSetupRequest: Codable, Equatable, Sendable {
    public struct ExistingApp: Codable, Equatable, Sendable {
        public let appId: String
        public let botName: String?
        public let isSameApp: Bool
        public let connectedGroupCount: Int
    }

    public let userCode: String
    public let platform: String
    public let appId: String
    public let requesterIp: String?
    public let sameNetworkAsBrowser: Bool
    /// `PENDING` | `APPROVED` | `DENIED` | `EXPIRED`.
    public let status: String
    public let existingApp: ExistingApp?

    public var isPending: Bool { status == "PENDING" }
    /// The app this one would take the place of, with its groups.
    public var replaces: ExistingApp? { existingApp.flatMap { $0.isSameApp ? nil : $0 } }
}

/// `POST /integrations/feishu/agent-setup`: the setup session it started.
public struct FeishuAgentSetup: Codable, Equatable, Sendable {
    public let sessionId: String
}

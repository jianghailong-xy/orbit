import Foundation

// Settings → Secrets (project "Secrets management page"; the web's src/web/src/lib/accountSecrets.ts): every copy of
// a secret on a machine, and the saved secrets "Use saved" offers. Labels, places, states and dates only: no route
// returns a value, and none of these types has a field that could hold one. A value goes up once, in
// `CreateAccountSecretBody` or `ReplaceAccountSecretBody`, and is never decoded back.

/// One saved secret as the Secrets page lists it (`GET /account-secrets`).
public struct SavedAccountSecret: Codable, Equatable, Sendable, Identifiable {
    public struct LiveCopies: Codable, Equatable, Sendable {
        public let count: Int
        public let runnerNames: [String]
        public init(count: Int, runnerNames: [String]) {
            self.count = count
            self.runnerNames = runnerNames
        }
    }

    public let id: String
    public let label: String
    public let createdAt: String
    public let updatedAt: String
    public let lastUsedAt: String?
    /// Absent on the answer to a create, which has none yet.
    public let liveCopies: LiveCopies?

    public init(id: String, label: String, createdAt: String, updatedAt: String, lastUsedAt: String? = nil,
                liveCopies: LiveCopies? = nil) {
        self.id = id
        self.label = label
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.lastUsedAt = lastUsedAt
        self.liveCopies = liveCopies
    }
}

public struct SavedAccountSecretList: Decodable, Sendable {
    public let secrets: [SavedAccountSecret]
}

/// One copy of a secret on a machine (`GET /account-secrets/grants`).
public struct SecretGrant: Codable, Equatable, Sendable, Identifiable {
    public struct Runner: Codable, Equatable, Sendable {
        /// Nil once the runner is deleted; `name` is then the one recorded on the copy.
        public let id: String?
        public let name: String?
        public let online: Bool
        public let lastHeartbeatAt: String?
        public init(id: String?, name: String?, online: Bool, lastHeartbeatAt: String? = nil) {
            self.id = id
            self.name = name
            self.online = online
            self.lastHeartbeatAt = lastHeartbeatAt
        }
    }

    /// Why a live copy is still waiting for delivery, and since when.
    public struct DeliveryHint: Codable, Equatable, Sendable {
        /// `RUNNER_OFFLINE`, `FETCHED_NOT_ACKED` or `NOT_FETCHED`.
        public let reason: String
        public let since: String
        public init(reason: String, since: String) {
            self.reason = reason
            self.since = since
        }
    }

    public let id: String
    public let requestId: String
    public let label: String
    /// `ENV` or `FILE`.
    public let exposure: String
    public let envName: String?
    public let filePath: String?
    public let runner: Runner
    public let sessionId: String
    public let sessionTitle: String?
    public let taskId: String?
    public let taskTitle: String?
    public let taskScoped: Bool
    /// `PENDING_DELIVERY`, `ACTIVE`, `REMOVING` or `REMOVED`.
    public let state: String
    public let endReason: String?
    public let removalNote: String?
    public let createdAt: String
    public let fetchedAt: String?
    public let deliveredAt: String?
    public let expiresAt: String
    public let removedAt: String?
    public let savedSecretId: String?
    public let deliveryHint: DeliveryHint?

    public init(id: String, requestId: String, label: String, exposure: String, envName: String? = nil,
                filePath: String? = nil, runner: Runner, sessionId: String, sessionTitle: String? = nil,
                taskId: String? = nil, taskTitle: String? = nil, taskScoped: Bool = false, state: String,
                endReason: String? = nil, removalNote: String? = nil, createdAt: String, fetchedAt: String? = nil,
                deliveredAt: String? = nil, expiresAt: String, removedAt: String? = nil,
                savedSecretId: String? = nil, deliveryHint: DeliveryHint? = nil) {
        self.id = id
        self.requestId = requestId
        self.label = label
        self.exposure = exposure
        self.envName = envName
        self.filePath = filePath
        self.runner = runner
        self.sessionId = sessionId
        self.sessionTitle = sessionTitle
        self.taskId = taskId
        self.taskTitle = taskTitle
        self.taskScoped = taskScoped
        self.state = state
        self.endReason = endReason
        self.removalNote = removalNote
        self.createdAt = createdAt
        self.fetchedAt = fetchedAt
        self.deliveredAt = deliveredAt
        self.expiresAt = expiresAt
        self.removedAt = removedAt
        self.savedSecretId = savedSecretId
        self.deliveryHint = deliveryHint
    }
}

public struct SecretGrantList: Decodable, Sendable {
    public let grants: [SecretGrant]
}

/// `POST /account-secrets`: the owner's Add on the Secrets page. The value goes up here and is never echoed back.
public struct CreateAccountSecretBody: Encodable, Equatable, Sendable {
    public let label: String
    public let value: String
    public init(label: String, value: String) {
        self.label = label
        self.value = value
    }
}

/// `PUT /account-secrets/:id`: a saved secret's new value. Answered with no content.
public struct ReplaceAccountSecretBody: Encodable, Equatable, Sendable {
    public let value: String
    public init(value: String) { self.value = value }
}

import Foundation

// Legacy optional wire models and historical landing timeline step status helpers.
// Dead v1 UI controls (3-way Landing check segmented mode, Set at start / Who can set it
// badge taxonomy, Coordinator's changes revert UI, and per-task landingCheckExempt controls)
// were retired in Phase 3d.

// MARK: - Legacy optional wire models (decoded silently for backward wire compatibility)

public struct ProjectLandingCheck: Codable, Equatable, Sendable {
    public let command: String?
    public let setBy: String?
    public let setBySessionId: String?
    public let setAt: String?

    public init(command: String? = nil, setBy: String? = nil, setBySessionId: String? = nil,
                setAt: String? = nil) {
        self.command = command
        self.setBy = setBy
        self.setBySessionId = setBySessionId
        self.setAt = setAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        command = try? c.decodeIfPresent(String.self, forKey: .command)
        setBy = try? c.decodeIfPresent(String.self, forKey: .setBy)
        setBySessionId = try? c.decodeIfPresent(String.self, forKey: .setBySessionId)
        setAt = try? c.decodeIfPresent(String.self, forKey: .setAt)
    }
}

public struct SettingChangeValue: Codable, Equatable, Sendable {
    public let command: String?
    public let timeoutSeconds: Int?
    public let none: Bool
    public let exempt: Bool?
    public let reason: String?

    public init(command: String? = nil, timeoutSeconds: Int? = nil, none: Bool = false,
                exempt: Bool? = nil, reason: String? = nil) {
        self.command = command
        self.timeoutSeconds = timeoutSeconds
        self.none = none
        self.exempt = exempt
        self.reason = reason
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        command = try? c.decodeIfPresent(String.self, forKey: .command)
        timeoutSeconds = try? c.decodeIfPresent(Int.self, forKey: .timeoutSeconds)
        none = ((try? c.decodeIfPresent(Bool.self, forKey: .none)) ?? nil) ?? false
        exempt = try? c.decodeIfPresent(Bool.self, forKey: .exempt)
        reason = try? c.decodeIfPresent(String.self, forKey: .reason)
    }
}

public struct ProjectSettingChange: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let taskId: String?
    public let field: String
    public let origin: String
    public let oldValue: SettingChangeValue
    public let newValue: SettingChangeValue
    public let reason: String?
    public let writtenBySessionId: String?
    public let revertsChangeId: String?
    public let revertedAt: String?
    public let revertible: Bool
    public let createdAt: String

    public init(id: String, taskId: String? = nil, field: String, origin: String,
                oldValue: SettingChangeValue, newValue: SettingChangeValue, reason: String? = nil,
                writtenBySessionId: String? = nil, revertsChangeId: String? = nil,
                revertedAt: String? = nil, revertible: Bool = false, createdAt: String) {
        self.id = id
        self.taskId = taskId
        self.field = field
        self.origin = origin
        self.oldValue = oldValue
        self.newValue = newValue
        self.reason = reason
        self.writtenBySessionId = writtenBySessionId
        self.revertsChangeId = revertsChangeId
        self.revertedAt = revertedAt
        self.revertible = revertible
        self.createdAt = createdAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        taskId = try? c.decodeIfPresent(String.self, forKey: .taskId)
        field = try c.decode(String.self, forKey: .field)
        origin = ((try? c.decodeIfPresent(String.self, forKey: .origin)) ?? nil) ?? "COORDINATOR"
        oldValue = (try? c.decode(SettingChangeValue.self, forKey: .oldValue)) ?? SettingChangeValue()
        newValue = (try? c.decode(SettingChangeValue.self, forKey: .newValue)) ?? SettingChangeValue()
        reason = try? c.decodeIfPresent(String.self, forKey: .reason)
        writtenBySessionId = try? c.decodeIfPresent(String.self, forKey: .writtenBySessionId)
        revertsChangeId = try? c.decodeIfPresent(String.self, forKey: .revertsChangeId)
        revertedAt = try? c.decodeIfPresent(String.self, forKey: .revertedAt)
        revertible = ((try? c.decodeIfPresent(Bool.self, forKey: .revertible)) ?? nil) ?? false
        createdAt = (try? c.decode(String.self, forKey: .createdAt)) ?? ""
    }
}

// MARK: - Project line presence helper

extension ProjectPage {
    public static func noLineYet(_ view: ProjectIntegrationView?) -> Bool {
        guard let view else { return false }
        return view.line == nil
    }
}

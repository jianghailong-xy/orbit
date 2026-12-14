import Foundation

/// A folder the owner files sessions in (docs/session-folders-move-design.md §3). It belongs to
/// one workspace, a session is in at most one, and it is filing only: nothing that runs a session
/// reads it. `GET /session-folders` returns every folder the owner has, in every workspace — the
/// list for one workspace is the ones whose `workspaceId` is that workspace's id.
public struct SessionFolder: Codable, Equatable, Sendable, Identifiable, Hashable {
    public let id: String
    public let workspaceId: String
    public let name: String
    /// ISO-8601 timestamp when the folder was pinned to the top of its workspace's list; nil when unpinned.
    /// Decoded with `decodeIfPresent` so older servers without the column still decode cleanly.
    public let pinnedAt: String?

    public var isPinned: Bool { pinnedAt != nil }

    public init(id: String, workspaceId: String, name: String, pinnedAt: String? = nil) {
        self.id = id
        self.workspaceId = workspaceId
        self.name = name
        self.pinnedAt = pinnedAt
    }

    private enum CodingKeys: String, CodingKey { case id, workspaceId, name, pinnedAt }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        workspaceId = try c.decode(String.self, forKey: .workspaceId)
        name = try c.decode(String.self, forKey: .name)
        pinnedAt = try c.decodeIfPresent(String.self, forKey: .pinnedAt)
    }
}

/// POST /session-folders — a folder in one of the owner's workspaces. The server trims the name
/// and holds it to 1–60 characters; a name that workspace already has is a 409.
public struct CreateSessionFolderRequest: Codable, Sendable {
    public let workspaceId: String
    public let name: String
    public init(workspaceId: String, name: String) {
        self.workspaceId = workspaceId
        self.name = name
    }
}

/// PATCH /session-folders/:id — rename a folder, under the same rules as creating one.
public struct RenameSessionFolderRequest: Codable, Sendable {
    public let name: String
    public init(name: String) { self.name = name }
}

/// PATCH /session-folders/:id — pin or unpin a folder at the top of its workspace's list.
public struct PinSessionFolderRequest: Codable, Sendable {
    public let pinned: Bool
    public init(pinned: Bool) { self.pinned = pinned }
}

/// POST /sessions/:id/move — file a session in one of its workspace's folders, or in none; with a
/// `workspaceId`, move an ended session to that workspace, filed in one of its folders or in none.
public struct MoveSessionRequest: Encodable, Sendable {
    public let folderId: String?
    public let workspaceId: String?
    public init(folderId: String?, workspaceId: String? = nil) {
        self.folderId = folderId
        self.workspaceId = workspaceId
    }

    private enum CodingKeys: String, CodingKey { case folderId, workspaceId }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        // An explicit null rather than an omitted key: "in no folder" is what the request asks for.
        try c.encode(folderId, forKey: .folderId)
        // Left out within the session's own workspace, which is what an omitted key means.
        try c.encodeIfPresent(workspaceId, forKey: .workspaceId)
    }
}

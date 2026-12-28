import Foundation

/// A folder row's tallies, as the server counts them over every session of the view, loaded here or
/// not (web `SessionListingFolder`, lib/sessionListingData.ts).
public struct SessionListingFolder: Decodable, Equatable, Sendable {
    public let folderId: String
    /// The rows its page lists: a project is one row however many members it holds.
    public let rowCount: Int
    public let needsYou: Int
    public let running: Bool
    public let jobs: Bool
    /// A session in it waits for a free slot on a full runner. False from a server before the field.
    public let waiting: Bool
    /// A session in it has a queued turn, for any reason. False from a server before the field.
    public let queued: Bool
    /// How many of its sessions a full runner holds, 0 while something in it runs. Nil from a server
    /// before the field, which says only `waiting`.
    public let waitingCount: Int?
    /// The projects whose row its page lists, for their landings. Empty from a server before the field.
    public let projectIds: [String]
    /// The session its second line previews: nil for an empty folder, or from a server before the field.
    public let preview: SessionFolderPreview?

    public init(folderId: String, rowCount: Int, needsYou: Int = 0, running: Bool = false, jobs: Bool = false,
                waiting: Bool = false, queued: Bool = false, waitingCount: Int? = nil,
                projectIds: [String] = [], preview: SessionFolderPreview? = nil) {
        self.folderId = folderId
        self.rowCount = rowCount
        self.needsYou = needsYou
        self.running = running
        self.jobs = jobs
        self.waiting = waiting
        self.queued = queued
        self.waitingCount = waitingCount
        self.projectIds = projectIds
        self.preview = preview
    }

    private enum CodingKeys: String, CodingKey {
        case folderId, rowCount, needsYou, running, jobs, waiting, queued, waitingCount, projectIds, preview
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        folderId = try c.decode(String.self, forKey: .folderId)
        rowCount = try c.decode(Int.self, forKey: .rowCount)
        needsYou = try c.decode(Int.self, forKey: .needsYou)
        running = try c.decode(Bool.self, forKey: .running)
        jobs = try c.decode(Bool.self, forKey: .jobs)
        waiting = try c.decodeIfPresent(Bool.self, forKey: .waiting) ?? false
        queued = try c.decodeIfPresent(Bool.self, forKey: .queued) ?? false
        waitingCount = try c.decodeIfPresent(Int.self, forKey: .waitingCount)
        projectIds = try c.decodeIfPresent([String].self, forKey: .projectIds) ?? []
        preview = try c.decodeIfPresent(SessionFolderPreview.self, forKey: .preview)
    }
}

/// A project as one entry of the listing: it stands for the members it holds in this workspace, which
/// the page does not carry.
public struct SessionListingProject: Decodable, Equatable, Sendable {
    public let projectId: String
    /// The greatest listedAt (else createdAt) of those members: where the entry sits.
    public let placedAt: String
    /// The greatest lastTurnAt (else createdAt) of those members: when it last spoke.
    public let spokeAt: String
    public let memberCount: Int
    /// Whether a member runs / has a background job moving. False from a server before the fields.
    public let running: Bool
    public let jobs: Bool
    /// The project's coordinator, Open or Completed; nil for a project with none.
    public let coordinator: Session?

    public init(projectId: String, placedAt: String, spokeAt: String, memberCount: Int,
                running: Bool = false, jobs: Bool = false, coordinator: Session? = nil) {
        self.projectId = projectId
        self.placedAt = placedAt
        self.spokeAt = spokeAt
        self.memberCount = memberCount
        self.running = running
        self.jobs = jobs
        self.coordinator = coordinator
    }

    private enum CodingKeys: String, CodingKey {
        case projectId, placedAt, spokeAt, memberCount, running, jobs, coordinator
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        projectId = try c.decode(String.self, forKey: .projectId)
        placedAt = try c.decode(String.self, forKey: .placedAt)
        spokeAt = try c.decode(String.self, forKey: .spokeAt)
        memberCount = try c.decode(Int.self, forKey: .memberCount)
        running = try c.decodeIfPresent(Bool.self, forKey: .running) ?? false
        jobs = try c.decodeIfPresent(Bool.self, forKey: .jobs) ?? false
        coordinator = try c.decodeIfPresent(Session.self, forKey: .coordinator)
    }
}

/// One top-level entry of a listing page, told apart on the wire by `kind`.
public enum SessionListingEntry: Decodable, Equatable, Sendable {
    case session(Session)
    case project(SessionListingProject)

    private enum CodingKeys: String, CodingKey { case kind, session }
    private enum Kind: String, Decodable { case session, project }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        switch try c.decode(Kind.self, forKey: .kind) {
        case .session: self = .session(try c.decode(Session.self, forKey: .session))
        case .project: self = .project(try SessionListingProject(from: decoder))
        }
    }
}

/// One page of `GET /sessions/listing` (docs/session-list-scale-design.md §3.2): a workspace's list, or
/// one folder's, as top-level entries.
public struct SessionListingPage: Decodable, Equatable, Sendable {
    /// Only on a first page of the workspace's own list (no `folderId`).
    public let folders: [SessionListingFolder]?
    public let entries: [SessionListingEntry]
    /// The next page's `after`; nil at the end.
    public let next: String?
    /// The `after` this page was asked with was written under an order the list no longer has: this is
    /// the first page again, and it replaces the pages already read.
    public let restarted: Bool

    public init(folders: [SessionListingFolder]? = nil, entries: [SessionListingEntry],
                next: String? = nil, restarted: Bool = false) {
        self.folders = folders
        self.entries = entries
        self.next = next
        self.restarted = restarted
    }

    private enum CodingKeys: String, CodingKey { case folders, entries, next, restarted }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        folders = try c.decodeIfPresent([SessionListingFolder].self, forKey: .folders)
        entries = try c.decode([SessionListingEntry].self, forKey: .entries)
        next = try c.decodeIfPresent(String.self, forKey: .next)
        restarted = try c.decodeIfPresent(Bool.self, forKey: .restarted) ?? false
    }
}

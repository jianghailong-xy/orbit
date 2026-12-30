import Foundation

// Orbit Wiki's wire types — the Swift mirror of `@orbit/shared`'s `wiki.ts`, which transcribes
// `contracts/wiki.contract.json`. `WikiContractTests` holds every closed set below to that file, so a
// value the contract adds and this file does not is a red test rather than a quiet `.unknown`.
//
// Every closed set decodes a value it has never heard of as `.unknown`: a server one release ahead
// may add a kind, a state or an op, and one entry this build can't name must not blank the page it
// is on. The fields a page draws are optional for the same reason, so a control plane that is one
// release behind fills fewer rows instead of failing the whole read.

// MARK: - closed sets

/// What an entry is (contract `kinds`). `assumption` is phase 3's: storage admits the word, so a
/// stored one is drawn under its own name, but no phase-1 door writes it.
public enum WikiEntryKind: String, Codable, Sendable, CaseIterable {
    case principle, convention, decision, pitfall, recipe, concept, assumption
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = WikiEntryKind(rawValue: raw) ?? .unknown
    }
}

/// proposed → active → superseded | retired; proposed → rejected (contract `states.entry`).
public enum WikiEntryStatus: String, Codable, Sendable, CaseIterable {
    case proposed, active, superseded, retired, rejected
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = WikiEntryStatus(rawValue: raw) ?? .unknown
    }
}

/// Who stands behind an entry (contract `trust`). Only `owner` and `confirmed` are handed to agents.
public enum WikiTrust: String, Codable, Sendable, CaseIterable {
    /// `auto` and `unreviewed` are what a space's review mode leaves an entry it applied at once:
    /// `auto` is pushed, `unreviewed` is shown and never pushed (contract `reviewModes`).
    case owner, confirmed, auto, unreviewed, proposed, external
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = WikiTrust(rawValue: raw) ?? .unknown
    }
}

/// What an anchor names (contract `anchorTypes`).
public enum WikiAnchorType: String, Codable, Sendable, CaseIterable {
    case path, symbol, commit, criterion
    case mergeEvidence = "merge_evidence"
    case command, record
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = WikiAnchorType(rawValue: raw) ?? .unknown
    }
}

/// An anchor's last check (contract `anchorStates`). `unchecked` is every new anchor's state, and
/// says nothing either way.
public enum WikiAnchorState: String, Codable, Sendable, CaseIterable {
    case unchecked, verified, changed, missing
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = WikiAnchorState(rawValue: raw) ?? .unknown
    }
}

/// The first-hand records a source can cite (contract `sourceKinds`).
public enum WikiSourceKind: String, Codable, Sendable, CaseIterable {
    case turn, event
    case toolCall = "tool_call"
    case task
    case taskComment = "task_comment"
    case approval, evidence
    case ownerDecision = "owner_decision"
    case mergeReceipt = "merge_receipt"
    case criterion, commit, note, url
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = WikiSourceKind(rawValue: raw) ?? .unknown
    }
}

/// live → trashed → live | deleted (contract `sourceStates`). A deleted source has lost its quote.
public enum WikiSourceState: String, Codable, Sendable, CaseIterable {
    case live, trashed, deleted
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = WikiSourceState(rawValue: raw) ?? .unknown
    }
}

/// What one op of a changeset does (contract `ops`).
public enum WikiOpKind: String, Codable, Sendable, CaseIterable {
    case add, reinforce, amend, supersede, retire, challenge
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = WikiOpKind(rawValue: raw) ?? .unknown
    }
}

/// What became of one op (contract `states.op`). `pending` is the one Review answers; `verifying` is
/// an Automatic space's op waiting for its verdict, which is nobody's card.
public enum WikiOpDecision: String, Codable, Sendable, CaseIterable {
    case pending, accepted, edited, rejected
    case autoApplied = "auto_applied"
    case conflict, expired, withdrawn
    case verifying
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = WikiOpDecision(rawValue: raw) ?? .unknown
    }
}

/// A changeset waits while any of its ops does (contract `states.changeset`).
public enum WikiChangesetStatus: String, Codable, Sendable, CaseIterable {
    case pending, settled
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = WikiChangesetStatus(rawValue: raw) ?? .unknown
    }
}

/// Who submitted a changeset (contract `changesetOrigins`).
public enum WikiChangesetOrigin: String, Codable, Sendable, CaseIterable {
    case owner, agent, maintenance
    case `import`
    case watch
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = WikiChangesetOrigin(rawValue: raw) ?? .unknown
    }
}

/// Who wrote a revision (contract `authorKinds`).
public enum WikiAuthorKind: String, Codable, Sendable, CaseIterable {
    case owner, agent, maintenance, system
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = WikiAuthorKind(rawValue: raw) ?? .unknown
    }
}

/// How a session was shown an entry (contract `exposureChannels`).
public enum WikiExposureChannel: String, Codable, Sendable, CaseIterable {
    case push, search, get
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = WikiExposureChannel(rawValue: raw) ?? .unknown
    }
}

/// What the owner does with one pending op in Review (contract `effectPolicy.decide.actions`). The last
/// three answer a challenge and nothing else (`anchorRules.verify.answers`): Re-confirm the entry as it
/// stands (a moved anchor's new baseline), Amend it with `edited`, or Retire it. `answer` answers the
/// question maintenance asked about a challenge, and only that (`reviewModes.challenge.question.answer`).
public enum WikiDecideAction: String, Codable, Sendable, CaseIterable {
    case accept, edit, reject
    case reconfirm, amend, retire
    case answer
}

/// Why a proposal was rejected, in the order Review's menu lists them (contract `rejectReasons`).
/// Sent by this client, never read from an older server's guess, so it has no `.unknown`.
public enum WikiRejectReason: String, Codable, Sendable, CaseIterable {
    case notTrue = "not_true"
    case notUseful = "not_useful"
    case duplicate
    case tooSpecific = "too_specific"
}

/// Which of what waits for the owner a space lets apply at once (contract `reviewModes.values`). The
/// owner's alone to switch; a space that names none reads as `manual` (contract `space.settings`).
public enum WikiReviewMode: String, Codable, Sendable, CaseIterable {
    case manual, tiered, automatic
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = WikiReviewMode(rawValue: raw) ?? .unknown
    }
}

/// Who last changed a space's review mode (contract `space.settings.reviewModeChangedBy`): the owner,
/// the spot checks sending it back to Manual, or Automatic's verification sending it back to Tiered.
public enum WikiReviewModeChangedBy: String, Codable, Sendable, CaseIterable {
    case owner
    case spotChecks = "spot_checks"
    case verification
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = WikiReviewModeChangedBy(rawValue: raw) ?? .unknown
    }
}

// MARK: - an anchor

/// An anchor as the server keeps it: what was proposed, and its last check. One flat record rather
/// than a union: the wire is a flat object with a `type` discriminator, and which field a type
/// carries is the contract's (`anchorTypes.<type>.fields`) — `WikiLogic.anchorLabel` reads them.
public struct WikiAnchor: Codable, Equatable, Sendable {
    public struct Check: Codable, Equatable, Sendable {
        public let state: WikiAnchorState?
        /// The ref it was checked on — a commit sha for a git check.
        public let ref: String?
        public let at: String?

        public init(state: WikiAnchorState?, ref: String? = nil, at: String? = nil) {
            self.state = state
            self.ref = ref
            self.at = at
        }
    }

    public let type: WikiAnchorType?
    public let path: String?
    public let symbol: String?
    public let regionSha256: String?
    public let sha: String?
    public let criterionId: String?
    public let semanticHash: String?
    public let contentHash: String?
    public let command: String?
    public let expectedExit: Int?
    public let ref: String?
    public let check: Check?
    /// A code anchor learned when no code could be read, held to no tree yet (contract `anchorRules.deferred`);
    /// its first check drops it.
    public let deferred: Bool?

    public init(type: WikiAnchorType?, path: String? = nil, symbol: String? = nil,
                regionSha256: String? = nil, sha: String? = nil, criterionId: String? = nil,
                semanticHash: String? = nil, contentHash: String? = nil, command: String? = nil,
                expectedExit: Int? = nil, ref: String? = nil, check: Check? = nil, deferred: Bool? = nil) {
        self.type = type
        self.path = path
        self.symbol = symbol
        self.regionSha256 = regionSha256
        self.sha = sha
        self.criterionId = criterionId
        self.semanticHash = semanticHash
        self.contentHash = contentHash
        self.command = command
        self.expectedExit = expectedExit
        self.ref = ref
        self.check = check
        self.deferred = deferred
    }
}

// MARK: - a space

/// A space's settings, merged by the server over its defaults (push on, reinforce auto-accepted).
public struct WikiSpaceSettings: Codable, Equatable, Sendable {
    public let push: Bool?
    public let autoAcceptReinforce: Bool?
    /// The space's Wiki maintenance run (contract `space.settings.maintenance`). Nil from a server
    /// that predates it, which reads as `WikiMaintenanceSettings.default`: off.
    public let maintenance: WikiMaintenanceSettings?
    /// The owner's, on the owner channel only (contract `space.settings.reviewMode`). Nil reads as
    /// `manual`: a space made before review modes existed.
    public let reviewMode: WikiReviewMode?
    /// Server-written: when the mode last changed, and who changed it.
    public let reviewModeChangedAt: String?
    public let reviewModeChangedBy: WikiReviewModeChangedBy?

    public init(push: Bool? = nil, autoAcceptReinforce: Bool? = nil, maintenance: WikiMaintenanceSettings? = nil,
                reviewMode: WikiReviewMode? = nil,
                reviewModeChangedAt: String? = nil, reviewModeChangedBy: WikiReviewModeChangedBy? = nil) {
        self.push = push
        self.autoAcceptReinforce = autoAcceptReinforce
        self.maintenance = maintenance
        self.reviewMode = reviewMode
        self.reviewModeChangedAt = reviewModeChangedAt
        self.reviewModeChangedBy = reviewModeChangedBy
    }
}

/// A space's Wiki maintenance run (contract `space.settings.maintenance`): whether facts start
/// maintenance runs, the workspace the repository is read from, how many runs a UTC day may make, and how
/// far back the first one reads. The owner's alone to change. The read's `provider` and `listId` are history
/// from before server execution (contract `space.settings.maintenance.keys`): not read here, never sent.
public struct WikiMaintenanceSettings: Codable, Equatable, Sendable {
    public let enabled: Bool
    public let workspaceId: String?
    public let dailyRunLimit: Int
    /// How many days back the cursor starts when maintenance is turned on: 0 is from now on, and nil is
    /// all of history (contract `maintenance.cursor.start`). Sent as null, which is not a key left out.
    public let lookbackDays: Int?

    /// The contract's `default`: what a space reads as before its owner turns maintenance on.
    public static let `default` = WikiMaintenanceSettings(enabled: false, workspaceId: nil, dailyRunLimit: 8, lookbackDays: 14)

    /// The contract's `bounds.dailyRunLimit`: what the settings page offers, and what the server takes.
    public static let dailyRunLimitRange: ClosedRange<Int> = 1...48
    /// The contract's `bounds.lookbackDays`.
    public static let lookbackDaysRange: ClosedRange<Int> = 0...365

    public enum CodingKeys: String, CodingKey, CaseIterable {
        case enabled, workspaceId, dailyRunLimit, lookbackDays
    }

    public init(enabled: Bool, workspaceId: String?, dailyRunLimit: Int, lookbackDays: Int?) {
        self.enabled = enabled
        self.workspaceId = workspaceId
        self.dailyRunLimit = dailyRunLimit
        self.lookbackDays = lookbackDays
    }

    /// A key the server left out reads as its default, the way `wikiMaintenanceSettings` reads it — and a
    /// look-back of null is all of history, kept as the choice it is.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let fallback = WikiMaintenanceSettings.default
        enabled = try c.decodeIfPresent(Bool.self, forKey: .enabled) ?? fallback.enabled
        workspaceId = try c.decodeIfPresent(String.self, forKey: .workspaceId)
        let limit = try? c.decodeIfPresent(Int.self, forKey: .dailyRunLimit)
        dailyRunLimit = limit.flatMap { Self.dailyRunLimitRange.contains($0) ? $0 : nil } ?? fallback.dailyRunLimit
        if c.contains(.lookbackDays), try c.decodeNil(forKey: .lookbackDays) {
            lookbackDays = nil
        } else {
            let lookback = try? c.decodeIfPresent(Int.self, forKey: .lookbackDays)
            lookbackDays = lookback.flatMap { Self.lookbackDaysRange.contains($0) ? $0 : nil } ?? fallback.lookbackDays
        }
    }

    /// A look-back of all of history is written as null: left out, it would read back as the default.
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(enabled, forKey: .enabled)
        try c.encodeIfPresent(workspaceId, forKey: .workspaceId)
        try c.encode(dailyRunLimit, forKey: .dailyRunLimit)
        try c.encode(lookbackDays, forKey: .lookbackDays)
    }
}

/// Why the last fact that found a space's maintenance due made no task (contract `maintenance.job.held`):
/// the space's runs for the UTC day are used up, or — Manual — the review queue has no room. What the Wiki
/// home page's status line says beside the lag, until a task is made.
public enum WikiMaintenanceHeldReason: String, Codable, CaseIterable, Sendable {
    case dailyLimitReached = "daily_limit_reached"
    case reviewQueueFull = "review_queue_full"
}

/// `held` on a space's maintenance cursor state: why no task was made, and since when (ISO 8601).
public struct WikiMaintenanceHeld: Codable, Equatable, Sendable {
    public let reason: WikiMaintenanceHeldReason
    public let at: String

    public init(reason: WikiMaintenanceHeldReason, at: String) {
        self.reason = reason
        self.at = at
    }
}

/// One owner's wiki for one codebase. `GET /wiki/spaces` answers these with `pendingOps` — the
/// proposals waiting in it, which the drawer's amber number sums — and what the contract's
/// `space.list` adds beside it; `GET /wiki/spaces/:id` with `usage` when asked for it.
/// One row of Wiki settings' Workspaces section, or of what Add workspace offers (contract `space.workspaces`).
public struct WikiSpaceWorkspaceRow: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let name: String
    /// The machine it is on, as the app names it; nil for a workspace no runner holds.
    public let runner: String?
    public let inWiki: Bool

    public init(id: String, name: String, runner: String?, inWiki: Bool) {
        self.id = id
        self.name = name
        self.runner = runner
        self.inWiki = inWiki
    }
}

/// `GET /wiki/spaces/:id/workspaces`: who is in the wiki, and who can be added to it.
public struct WikiSpaceWorkspaces: Codable, Equatable, Sendable {
    public let workspaces: [WikiSpaceWorkspaceRow]
    public let addable: [WikiSpaceWorkspaceRow]

    public init(workspaces: [WikiSpaceWorkspaceRow], addable: [WikiSpaceWorkspaceRow]) {
        self.workspaces = workspaces
        self.addable = addable
    }
}

/// What `POST /wiki/spaces/:id/workspaces` carries.
public struct WikiWorkspaceAddRequest: Encodable, Sendable {
    public let workspaceId: String

    public init(workspaceId: String) {
        self.workspaceId = workspaceId
    }
}

/// What `DELETE /wiki/spaces/:id` answers (contract `space.trash`): the wiki is in Trash from `deletedAt`, and is
/// deleted for good at `purgeAt` (ISO 8601), 365 days on.
public struct WikiTrashMove: Codable, Equatable, Sendable {
    public let spaceId: String
    public let deletedAt: String
    public let purgeAt: String
}

/// One wiki in Trash, as `GET /wiki/trash` lists it (contract `space.trash.list`): the slug and the repository it had,
/// which a restore gives back, when it was moved and when it is deleted for good (ISO 8601), and its active entries.
public struct WikiTrashRow: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let slug: String
    public let title: String
    public let repoUrlNorm: String?
    public let deletedAt: String
    public let purgeAt: String
    public let entries: Int

    public init(id: String, slug: String, title: String, repoUrlNorm: String? = nil, deletedAt: String, purgeAt: String,
                entries: Int) {
        self.id = id
        self.slug = slug
        self.title = title
        self.repoUrlNorm = repoUrlNorm
        self.deletedAt = deletedAt
        self.purgeAt = purgeAt
        self.entries = entries
    }
}

/// `GET /wiki/trash`: the owner's wikis in Trash, the newest move first.
public struct WikiTrash: Codable, Equatable, Sendable {
    public let spaces: [WikiTrashRow]
}

public struct WikiSpace: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let slug: String
    public let title: String?
    /// The repository without its scheme or `.git`: `github.com/a/b`. Nil for a space no repository
    /// stands behind.
    public let repoUrlNorm: String?
    public let rootCommitSha: String?
    public let settings: WikiSpaceSettings?
    public let createdAt: String?
    public let updatedAt: String?
    /// Only on the list read.
    public let pendingOps: Int?
    /// Only on the one-space read, with `include=usage`.
    public let usage: WikiUsage?
    /// Only on the list read, and nil from a server older than it: the things of the space's plan that
    /// wait on the owner, counted as `WikiPlanLogic.pending` counts them.
    public let planWaiting: Int?
    /// Only on the list read, and nil from a server older than it: the space's applied chat cards whose rewrite
    /// waits on the owner, one each (contract `space.list.chatWaiting`) — the chat's part of W.
    public let chatWaiting: Int?
    /// Only on the list read, and nil from a server older than it: the workspaces bound to the space, in
    /// the order they were bound.
    public let workspaceIds: [String]?
    /// Only on the list read: the confirmed plan's documents, written of how many. Nil while the space has
    /// no confirmed plan, and from a server older than it.
    public let docs: WikiDocsDirectory.Counts?

    public init(id: String, slug: String, title: String? = nil, repoUrlNorm: String? = nil,
                rootCommitSha: String? = nil, settings: WikiSpaceSettings? = nil,
                createdAt: String? = nil, updatedAt: String? = nil, pendingOps: Int? = nil,
                usage: WikiUsage? = nil, planWaiting: Int? = nil, workspaceIds: [String]? = nil,
                docs: WikiDocsDirectory.Counts? = nil, chatWaiting: Int? = nil) {
        self.id = id
        self.slug = slug
        self.title = title
        self.repoUrlNorm = repoUrlNorm
        self.rootCommitSha = rootCommitSha
        self.settings = settings
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.pendingOps = pendingOps
        self.usage = usage
        self.planWaiting = planWaiting
        self.chatWaiting = chatWaiting
        self.workspaceIds = workspaceIds
        self.docs = docs
    }
}

/// The rolling window the home page's usage band reads.
public struct WikiUsage: Codable, Equatable, Sendable {
    public let days: Int?
    /// Distinct sessions an entry was pushed to: a session shown five entries is still one session.
    public let sessionsPushed: Int?
    public let searches: Int?
    public let gets: Int?
    /// The most used entries, most first.
    public let entries: [WikiUsageEntry]?
}

public struct WikiUsageEntry: Codable, Equatable, Sendable, Identifiable {
    public let entryId: String
    public let title: String?
    public let total: Int?
    public let pushed: Int?
    public let searched: Int?
    public let fetched: Int?

    public var id: String { entryId }
}

// MARK: - an entry

/// One entry: the lineage row, carrying its current revision's content. `id` is the same across
/// revisions, and is what `orbit-wiki:<id>` names.
public struct WikiEntry: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let spaceId: String?
    public let kind: WikiEntryKind?
    public let status: WikiEntryStatus?
    public let trust: WikiTrust?
    public let currentRevision: Int?
    public let title: String?
    public let summary: String?
    /// The kind's own fields (`KIND_SPECS`), kept as the JSON they are: `WikiLogic.fieldRows` reads
    /// them in the registry's order.
    public let fields: JSONValue?
    public let topics: [String]?
    public let aliases: [String]?
    public let anchors: [WikiAnchor]?
    public let anchorState: WikiAnchorState?
    public let anchorCheckedRef: String?
    public let anchorCheckedAt: String?
    public let tainted: Bool?
    public let challenged: Bool?
    public let unsupported: Bool?
    public let pinned: Bool?
    public let supersedesId: String?
    public let supersededById: String?
    /// When what the entry says became true — what "newest" orders by.
    public let validFrom: String?
    public let validTo: String?
    public let recordedAt: String?
    public let retiredAt: String?

    public init(id: String, spaceId: String? = nil, kind: WikiEntryKind? = nil,
                status: WikiEntryStatus? = nil, trust: WikiTrust? = nil, currentRevision: Int? = nil,
                title: String? = nil, summary: String? = nil, fields: JSONValue? = nil,
                topics: [String]? = nil, aliases: [String]? = nil, anchors: [WikiAnchor]? = nil,
                anchorState: WikiAnchorState? = nil, anchorCheckedRef: String? = nil,
                anchorCheckedAt: String? = nil, tainted: Bool? = nil, challenged: Bool? = nil,
                unsupported: Bool? = nil, pinned: Bool? = nil, supersedesId: String? = nil,
                supersededById: String? = nil, validFrom: String? = nil, validTo: String? = nil,
                recordedAt: String? = nil, retiredAt: String? = nil) {
        self.id = id
        self.spaceId = spaceId
        self.kind = kind
        self.status = status
        self.trust = trust
        self.currentRevision = currentRevision
        self.title = title
        self.summary = summary
        self.fields = fields
        self.topics = topics
        self.aliases = aliases
        self.anchors = anchors
        self.anchorState = anchorState
        self.anchorCheckedRef = anchorCheckedRef
        self.anchorCheckedAt = anchorCheckedAt
        self.tainted = tainted
        self.challenged = challenged
        self.unsupported = unsupported
        self.pinned = pinned
        self.supersedesId = supersedesId
        self.supersededById = supersededById
        self.validFrom = validFrom
        self.validTo = validTo
        self.recordedAt = recordedAt
        self.retiredAt = retiredAt
    }

    /// The title, or the id when the server sent none: a blank row reads as broken.
    public var displayTitle: String {
        guard let title, !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return id }
        return title
    }

    /// Whether agents are still handed it. A retired, superseded or rejected entry still reads.
    public var isEnded: Bool {
        status == .retired || status == .superseded || status == .rejected
    }
}

/// A source as the server keeps it: the record it cites, and the quote it was cited for.
public struct WikiSource: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let kind: WikiSourceKind?
    /// The cited record's id, or a commit's sha — raw, not a public id.
    public let ref: String?
    public let locator: JSONValue?
    public let quote: String?
    public let quoteVerified: Bool?
    public let state: WikiSourceState?
    public let tainted: Bool?
    public let createdAt: String?
}

/// One revision of an entry, newest first in `history`.
public struct WikiRevision: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let revision: Int?
    public let title: String?
    public let summary: String?
    public let authorKind: WikiAuthorKind?
    public let authorSessionId: String?
    /// Who wrote it, for an owner's revision.
    public var authorUserId: String? = nil
    public let changesetOpId: String?
    public let createdAt: String?
}

/// A session an entry was shown to: pushed at its start, or fetched by it.
public struct WikiExposure: Codable, Equatable, Sendable {
    public let sessionId: String?
    public let entryId: String?
    public let revision: Int?
    public let channel: WikiExposureChannel?
    public let at: String?
}

/// `GET /wiki/entries/:id?include=sources,history,exposure`: the entry, with what its page draws
/// beneath it. The entry's own fields sit at the top level of the same object, so it is read once
/// as a `WikiEntry` and once for the three lists — and for where its current revision came from,
/// which the user door adds (contract `reviewModes.run.entry`).
public struct WikiEntryDetail: Decodable, Equatable, Sendable {
    public let entry: WikiEntry
    public let sources: [WikiSource]
    public let history: [WikiRevision]
    public let exposure: [WikiExposure]
    /// The changeset whose op wrote the current revision; nil for a revision no op wrote.
    public let changesetId: String?
    /// The review mode that applied that op; nil when the owner or the effect policy did.
    public let appliedByMode: WikiReviewMode?
    /// That op's verdict — what the mark bar's `Checked by <model>: <verdict>` says; nil without one.
    public let verification: WikiOpVerification?

    private enum CodingKeys: String, CodingKey { case sources, history, exposure, changesetId, appliedByMode, verification }

    public init(entry: WikiEntry, sources: [WikiSource] = [], history: [WikiRevision] = [],
                exposure: [WikiExposure] = [], changesetId: String? = nil, appliedByMode: WikiReviewMode? = nil,
                verification: WikiOpVerification? = nil) {
        self.entry = entry
        self.sources = sources
        self.history = history
        self.exposure = exposure
        self.changesetId = changesetId
        self.appliedByMode = appliedByMode
        self.verification = verification
    }

    public init(from decoder: Decoder) throws {
        entry = try WikiEntry(from: decoder)
        let values = try decoder.container(keyedBy: CodingKeys.self)
        sources = try values.decodeIfPresent([WikiSource].self, forKey: .sources) ?? []
        history = try values.decodeIfPresent([WikiRevision].self, forKey: .history) ?? []
        exposure = try values.decodeIfPresent([WikiExposure].self, forKey: .exposure) ?? []
        changesetId = try values.decodeIfPresent(String.self, forKey: .changesetId)
        appliedByMode = try values.decodeIfPresent(WikiReviewMode.self, forKey: .appliedByMode)
        verification = try values.decodeIfPresent(WikiOpVerification.self, forKey: .verification)
    }
}

// MARK: - changesets, and Review

/// An existing entry a proposal resembles, as the server's near-neighbour read found it. One the
/// owner rejected before says why, so Review can say "this was turned down as a Duplicate".
public struct WikiSimilar: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let kind: WikiEntryKind?
    public let title: String?
    public let status: WikiEntryStatus?
    public let trust: WikiTrust?
    public let score: Double?
    public let rejectedReason: String?
    /// A verification rejected it: the verifier's own reason, beside the closed-set one.
    public let rejectedBecause: String?
}

/// What an Automatic space's verification said of an op (contract `reviewModes.verification.verdicts`).
public enum WikiVerificationVerdict: String, Codable, Sendable, CaseIterable {
    case supported, partial, unsupported, duplicate
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = WikiVerificationVerdict(rawValue: raw) ?? .unknown
    }
}

/// What the verifier could read of an op's sources when its verdict was recorded (contract
/// `reviewModes.verification.evidence`): with none of them readable, or only a note, the verdict
/// applied nothing past Unreviewed.
public enum WikiVerificationEvidence: String, Codable, Sendable, CaseIterable {
    case readable
    case secondHand = "second_hand"
    case unreadable
    case unknown

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = WikiVerificationEvidence(rawValue: raw) ?? .unknown
    }
}

/// An op's verification trail: the verdict, the verifier's reason, the model that gave it and when,
/// the entry a duplicate named (contract `reviewModes.verification.trail`), and what the verifier
/// could read — nil for a verdict recorded before the server kept that mark.
public struct WikiOpVerification: Codable, Equatable, Sendable {
    public let verdict: WikiVerificationVerdict?
    public let reason: String?
    public let model: String?
    public let at: String?
    public let duplicateOf: String?
    public let evidence: WikiVerificationEvidence?

    public init(verdict: WikiVerificationVerdict?, reason: String? = nil, model: String? = nil, at: String? = nil,
                duplicateOf: String? = nil, evidence: WikiVerificationEvidence? = nil) {
        self.verdict = verdict
        self.reason = reason
        self.model = model
        self.at = at
        self.duplicateOf = duplicateOf
        self.evidence = evidence
    }
}

/// One op of a changeset. `payload` is the op as it was submitted (redacted), which is where a
/// proposal's content lives until it is accepted.
public struct WikiChangesetOp: Codable, Equatable, Sendable, Identifiable {
    /// What `decide` names the op by.
    public let id: String
    public let changesetId: String?
    public let seq: Int?
    public let op: WikiOpKind?
    /// The entry the op is about; nil for an add, the replaced one for a supersede.
    public let entryId: String?
    public let baseRevision: Int?
    public let payload: JSONValue?
    public let similar: [WikiSimilar]?
    /// The session read the web before proposing it: never auto-accepted, and warned about.
    public let tainted: Bool?
    public let decision: WikiOpDecision?
    public let decisionReason: String?
    public let decisionNote: String?
    /// For an add or a supersede, the entry the proposal made (in `proposed` until accepted).
    public let resultEntryId: String?
    public let resultRevision: Int?
    public let decidedAt: String?
    /// The verdict an Automatic space's verification gave it; nil until one arrives, and for every op
    /// no verification decides.
    public let verification: WikiOpVerification?
    /// The review mode that applied it at once — nil when the owner or the effect policy did, and for
    /// an Automatic op until its verdict applies it.
    public let appliedByMode: WikiReviewMode?
    /// An op the mode applied, drawn into Review for the owner to check after the fact.
    public let spotCheck: Bool?
    /// The current title of the entry `entryId` names — Review's read adds it, so a card can name an
    /// entry no other read holds. Nil when the op names none, and on every other read.
    public let entryTitle: String?

    public init(id: String, changesetId: String? = nil, seq: Int? = nil, op: WikiOpKind? = nil,
                entryId: String? = nil, baseRevision: Int? = nil, payload: JSONValue? = nil,
                similar: [WikiSimilar]? = nil, tainted: Bool? = nil, decision: WikiOpDecision? = nil,
                decisionReason: String? = nil, decisionNote: String? = nil,
                resultEntryId: String? = nil, resultRevision: Int? = nil, decidedAt: String? = nil,
                verification: WikiOpVerification? = nil, appliedByMode: WikiReviewMode? = nil,
                spotCheck: Bool? = nil, entryTitle: String? = nil) {
        self.id = id
        self.changesetId = changesetId
        self.seq = seq
        self.op = op
        self.entryId = entryId
        self.baseRevision = baseRevision
        self.payload = payload
        self.similar = similar
        self.tainted = tainted
        self.decision = decision
        self.decisionReason = decisionReason
        self.decisionNote = decisionNote
        self.resultEntryId = resultEntryId
        self.resultRevision = resultRevision
        self.decidedAt = decidedAt
        self.verification = verification
        self.appliedByMode = appliedByMode
        self.spotCheck = spotCheck
        self.entryTitle = entryTitle
    }
}

/// What one submission recorded: its origin, the session behind it and why, and its ops.
public struct WikiChangeset: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let spaceId: String?
    public let origin: WikiChangesetOrigin?
    public let sessionId: String?
    public let toolCallId: String?
    /// The proposer's own sentence for why — what Review's "Proposed by" line shows.
    public let rationale: String?
    public let status: WikiChangesetStatus?
    public let createdAt: String?
    public let decidedAt: String?
    public let expiresAt: String?
    public let ops: [WikiChangesetOp]?

    public init(id: String, spaceId: String? = nil, origin: WikiChangesetOrigin? = nil,
                sessionId: String? = nil, toolCallId: String? = nil, rationale: String? = nil,
                status: WikiChangesetStatus? = nil, createdAt: String? = nil,
                decidedAt: String? = nil, expiresAt: String? = nil, ops: [WikiChangesetOp]? = nil) {
        self.id = id
        self.spaceId = spaceId
        self.origin = origin
        self.sessionId = sessionId
        self.toolCallId = toolCallId
        self.rationale = rationale
        self.status = status
        self.createdAt = createdAt
        self.decidedAt = decidedAt
        self.expiresAt = expiresAt
        self.ops = ops
    }
}

/// What one changeset did, counted the way its page says it (contract `reviewModes.run.counts`).
public struct WikiChangesetCounts: Codable, Equatable, Sendable {
    /// Ops whose effect stands from the changeset itself: what its mode applied, and what needed nobody.
    public let applied: Int
    /// Of the applied adds and amends, those whose entry is now active with trust Auto…
    public let auto: Int
    /// …and with trust Unreviewed.
    public let unreviewed: Int
    /// Ops an unsupported or duplicate verdict rejected.
    public let rejectedByCheck: Int
    /// Ops waiting for the owner in Review.
    public let toReview: Int

    public init(applied: Int = 0, auto: Int = 0, unreviewed: Int = 0, rejectedByCheck: Int = 0, toReview: Int = 0) {
        self.applied = applied
        self.auto = auto
        self.unreviewed = unreviewed
        self.rejectedByCheck = rejectedByCheck
        self.toReview = toReview
    }
}

/// What `POST /wiki/changesets/:id/revert` would undo if it were called now (contract `reviewModes.revert`).
public struct WikiRevertPlan: Codable, Equatable, Sendable {
    /// Adds whose entry is still active: each is withdrawn.
    public let adds: Int
    /// Entries an amend changed that nobody has changed since: each goes back a revision.
    public let amends: Int
    /// Retired entries this run retired that are still retired: each is restored as unreviewed.
    public let retires: Int?
    /// Superseded entries this run superseded that are still superseded: each is restored and its active successor retired.
    public let supersedes: Int?

    public init(adds: Int, amends: Int, retires: Int? = nil, supersedes: Int? = nil) {
        self.adds = adds
        self.amends = amends
        self.retires = retires
        self.supersedes = supersedes
    }
}

/// `GET /wiki/changesets/:id`: one run as its page reads it, whether or not anything of it still waits
/// in Review (contract `reviewModes.run`). The changeset's own fields sit at the top level, so it is read
/// once as a `WikiChangeset` and once for what the read adds.
public struct WikiChangesetView: Decodable, Equatable, Sendable, Identifiable {
    public let changeset: WikiChangeset
    /// The review mode that applied any of its ops — Automatic over Tiered — or nil: no run.
    public let appliedByMode: WikiReviewMode?
    /// Every entry its ops name, as it stands now.
    public let entries: [WikiEntry]
    public let counts: WikiChangesetCounts
    /// Whether Revert run… would take anything back now.
    public let revertible: Bool
    /// What it would take back; nil when it would take back nothing.
    public let revert: WikiRevertPlan?

    public var id: String { changeset.id }

    private enum CodingKeys: String, CodingKey { case appliedByMode, entries, counts, revertible, revert }

    public init(changeset: WikiChangeset, appliedByMode: WikiReviewMode? = nil, entries: [WikiEntry] = [],
                counts: WikiChangesetCounts = WikiChangesetCounts(), revertible: Bool = false, revert: WikiRevertPlan? = nil) {
        self.changeset = changeset
        self.appliedByMode = appliedByMode
        self.entries = entries
        self.counts = counts
        self.revertible = revertible
        self.revert = revert
    }

    public init(from decoder: Decoder) throws {
        changeset = try WikiChangeset(from: decoder)
        let values = try decoder.container(keyedBy: CodingKeys.self)
        appliedByMode = try values.decodeIfPresent(WikiReviewMode.self, forKey: .appliedByMode)
        entries = try values.decodeIfPresent([WikiEntry].self, forKey: .entries) ?? []
        counts = try values.decodeIfPresent(WikiChangesetCounts.self, forKey: .counts) ?? WikiChangesetCounts()
        revertible = try values.decodeIfPresent(Bool.self, forKey: .revertible) ?? false
        revert = try values.decodeIfPresent(WikiRevertPlan.self, forKey: .revert)
    }
}

/// `GET /wiki/spaces/:id/timeline`: what changed, newest first.
public struct WikiTimeline: Codable, Equatable, Sendable {
    public let items: [WikiTimelineItem]?
}

/// One change in a space's timeline. `op` and `decision` are the contract's own words.
public struct WikiTimelineItem: Codable, Equatable, Sendable, Identifiable {
    public let opId: String
    public let op: WikiOpKind?
    public let decision: WikiOpDecision?
    public let origin: WikiChangesetOrigin?
    public let at: String?
    public let entryId: String?
    public let title: String?
    public let kind: WikiEntryKind?
    public let status: WikiEntryStatus?
    public let trust: WikiTrust?
    public let supersededById: String?
    public let supersededByTitle: String?
    public let reason: String?
    /// The review mode that applied the op at once, or nil when the owner or the effect policy did.
    public let appliedByMode: WikiReviewMode?
    /// An op the mode applied that is also waiting in Review as a spot check.
    public let spotCheck: Bool?
    /// The changeset the op came in (contract `reviewModes.run.timeline`)…
    public let changesetId: String?
    /// …and the review mode that applied any op of it: not nil makes it a run, one row of Recently changed.
    public let changesetAppliedByMode: WikiReviewMode?
    /// Who made or confirmed the change, where a person did.
    public var authorUserId: String? = nil

    public var id: String { opId }

    public init(opId: String, op: WikiOpKind? = nil, decision: WikiOpDecision? = nil,
                origin: WikiChangesetOrigin? = nil, at: String? = nil, entryId: String? = nil,
                title: String? = nil, kind: WikiEntryKind? = nil, status: WikiEntryStatus? = nil,
                trust: WikiTrust? = nil, supersededById: String? = nil,
                supersededByTitle: String? = nil, reason: String? = nil,
                appliedByMode: WikiReviewMode? = nil, spotCheck: Bool? = nil,
                changesetId: String? = nil, changesetAppliedByMode: WikiReviewMode? = nil) {
        self.opId = opId
        self.op = op
        self.decision = decision
        self.origin = origin
        self.at = at
        self.entryId = entryId
        self.title = title
        self.kind = kind
        self.status = status
        self.trust = trust
        self.supersededById = supersededById
        self.supersededByTitle = supersededByTitle
        self.reason = reason
        self.appliedByMode = appliedByMode
        self.spotCheck = spotCheck
        self.changesetId = changesetId
        self.changesetAppliedByMode = changesetAppliedByMode
    }
}

/// `GET /wiki/search`: the entries a query found, each with why it matched.
public struct WikiSearchResponse: Codable, Equatable, Sendable {
    public let q: String?
    public let hits: [WikiSearchHit]?
    /// Why nothing could be looked up (contract `searchUnavailable`); nil on an answer that searched a wiki. Kept as the
    /// server spelled it, so a value newer than this build still decodes; `WikiSearchUnavailable` names the known ones.
    public let unavailable: String?
    /// The documents' sections, asked for with `include=docs`; nil from a server that predates them.
    public let docs: WikiDocSearch?

    public init(q: String?, hits: [WikiSearchHit]?, unavailable: String? = nil, docs: WikiDocSearch? = nil) {
        self.q = q
        self.hits = hits
        self.unavailable = unavailable
        self.docs = docs
    }
}

/// What `include=docs` adds to a search (contract `docs.reads.search`).
public struct WikiDocSearch: Codable, Equatable, Sendable {
    /// False when the documents were not looked at: a path, or a query too short for them.
    public let searched: Bool?
    /// Every section that matched; `hits` carries the first of them.
    public let total: Int?
    /// The words matched on, to mark in the snippets.
    public let words: [String]?
    public let hits: [WikiDocSearchHit]?
}

/// A written section of a document that answers a search.
public struct WikiDocSearchHit: Codable, Equatable, Sendable, Identifiable {
    public let spaceSlug: String
    public let docSlug: String
    public let docTitle: String
    public let sectionKey: String
    public let sectionTitle: String
    /// The sentence that matched, cut around the match; nil when only titles did.
    public let snippet: String?

    /// A search is over one space, so a document's slug names it.
    public var id: String { "\(docSlug)#\(sectionKey)" }
}

/// The closed set behind `WikiSearchResponse.unavailable` (src/shared `WIKI_SEARCH_UNAVAILABLE`): the workspace has no
/// wiki, or the wiki for its repository is in Trash.
public enum WikiSearchUnavailable: String, CaseIterable, Sendable {
    case noWiki = "no_wiki"
    case wikiInTrash = "wiki_in_trash"
}

public struct WikiSearchHit: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let kind: WikiEntryKind?
    public let title: String?
    public let summary: String?
    public let trust: WikiTrust?
    public let anchorState: WikiAnchorState?
    /// `keyword` / `path` (and `semantic`, phase 2), kept as the words they are.
    public let match: [String]?
    public let topics: [String]?
    /// How old the entry is (contract `agentSurface.toolSpecs.wiki_search.age`), as the server spells
    /// each time: when it was recorded, when its current revision was written, and the commit and time
    /// its anchors were last checked at. Nil from a server that predates them, and for a check not made yet.
    public let recordedAt: String?
    public let changedAt: String?
    public let anchorCheckedRef: String?
    public let anchorCheckedAt: String?
}

/// `GET /wiki/search?q=...&include=topics,space`: cross-space entry search for the ⌘K search palette.
public struct WikiGlobalSearchResponse: Codable, Equatable, Sendable {
    public let q: String?
    public let hits: [WikiGlobalSearchHit]?
    public let unavailable: String?
}

/// One cross-space search hit (carries `spaceSlug` from `include=topics,space`, matching web `WikiSearchRow`).
public struct WikiGlobalSearchHit: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let kind: WikiEntryKind?
    public let title: String?
    public let summary: String?
    public let trust: WikiTrust?
    public let anchorState: WikiAnchorState?
    public let match: [String]?
    public let topics: [String]?
    public let recordedAt: String?
    public let changedAt: String?
    public let anchorCheckedRef: String?
    public let anchorCheckedAt: String?
    public let spaceSlug: String?
}

// MARK: - writes

/// What the owner's edit changes: each key given replaces that key whole, each key left out carries
/// over. The kind never changes.
public struct WikiEntryChanges: Encodable, Equatable, Sendable {
    public var title: String?
    public var summary: String?
    public var fields: JSONValue?
    public var topics: [String]?
    public var aliases: [String]?
    public var anchors: [JSONValue]?

    public init(title: String? = nil, summary: String? = nil, fields: JSONValue? = nil,
                topics: [String]? = nil, aliases: [String]? = nil, anchors: [JSONValue]? = nil) {
        self.title = title
        self.summary = summary
        self.fields = fields
        self.topics = topics
        self.aliases = aliases
        self.anchors = anchors
    }
}

/// One owner decision on one pending op (`POST /wiki/changesets/:id/decide`).
public struct WikiDecision: Encodable, Equatable, Sendable {
    public let opId: String
    public let action: WikiDecideAction
    /// The owner's version, with `edit`.
    public let edited: WikiEntryChanges?
    /// Required with `reject`.
    public let reason: WikiRejectReason?
    /// With `retire`, the reason the entry goes; with any other, the owner's note on the op.
    public let note: String?

    public init(opId: String, action: WikiDecideAction, edited: WikiEntryChanges? = nil,
                reason: WikiRejectReason? = nil, note: String? = nil) {
        self.opId = opId
        self.action = action
        self.edited = edited
        self.reason = reason
        self.note = note
    }
}

public struct WikiDecideRequest: Encodable, Equatable, Sendable {
    public let decisions: [WikiDecision]

    public init(decisions: [WikiDecision]) { self.decisions = decisions }
}

/// What the settings page changes (`PATCH /wiki/spaces/:id`): the review mode and maintenance.
/// A key left nil is not sent, so it is left as it is.
public struct WikiSpaceUpdate: Encodable, Equatable, Sendable {
    public var reviewMode: WikiReviewMode?
    public var maintenance: WikiMaintenanceUpdate?

    public init(reviewMode: WikiReviewMode? = nil,
                maintenance: WikiMaintenanceUpdate? = nil) {
        self.reviewMode = reviewMode
        self.maintenance = maintenance
    }
}

/// The part of a space's maintenance the owner sets. There is no provider to send, and `listId` is the server's.
public struct WikiMaintenanceUpdate: Encodable, Equatable, Sendable {
    public var enabled: Bool?
    public var workspaceId: String?
    public var dailyRunLimit: Int?
    /// Left nil, not sent; `.some(nil)` is sent as null — all of history — and `.some(days)` as the days.
    public var lookbackDays: Int??

    public init(enabled: Bool? = nil, workspaceId: String? = nil, dailyRunLimit: Int? = nil, lookbackDays: Int?? = nil) {
        self.enabled = enabled
        self.workspaceId = workspaceId
        self.dailyRunLimit = dailyRunLimit
        self.lookbackDays = lookbackDays
    }
}

/// What makes a wiki (`POST /wiki/spaces`): its name, its repository, and its maintenance from the start.
/// `repoUrl` is left out for a workspace with no repository: the wiki is then that workspace's own.
public struct WikiSpaceCreate: Encodable, Equatable, Sendable {
    public let title: String
    public let repoUrl: String?
    public let maintenance: WikiMaintenanceUpdate

    public init(title: String, repoUrl: String?, maintenance: WikiMaintenanceUpdate) {
        self.title = title
        self.repoUrl = repoUrl
        self.maintenance = maintenance
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(title, forKey: .title)
        try c.encodeIfPresent(repoUrl, forKey: .repoUrl)
        try c.encode(maintenance, forKey: .maintenance)
    }

    private enum CodingKeys: String, CodingKey { case title, repoUrl, maintenance }
}

/// The owner's Reject of an entry a review mode applied (`POST /wiki/entries/:id/reject`).
public struct WikiEntryRejectRequest: Encodable, Equatable, Sendable {
    public let reason: WikiRejectReason

    public init(reason: WikiRejectReason) { self.reason = reason }
}

/// What a run's revert answers (`POST /wiki/changesets/:id/revert`): the changeset it wrote, none
/// when nothing was left to undo, and the entries it left as they were.
public struct WikiRevertResult: Decodable, Equatable, Sendable {
    public struct Skipped: Decodable, Equatable, Sendable {
        public let entryId: String?
        public let reason: String?
    }
    public let revertedChangesetId: String?
    public let changesetId: String?
    public let replayed: Bool?
    public let skipped: [Skipped]?
}

/// One op of the owner's own write (`POST /wiki/spaces/:id/changesets`), which applies at once. The
/// three the entry page offers: an edit (an amend), a supersede, and a retire.
public enum WikiOwnerOp: Encodable, Equatable, Sendable {
    case amend(entryId: String, baseRevision: Int, changes: WikiEntryChanges)
    /// `entry` is the whole replacement draft: kind, title, summary, fields and the rest.
    case supersede(entryId: String, baseRevision: Int, entry: JSONValue)
    case retire(entryId: String, baseRevision: Int, reason: String)

    private enum CodingKeys: String, CodingKey { case op, entryId, baseRevision, changes, entry, reason }

    public func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case let .amend(entryId, baseRevision, changes):
            try values.encode(WikiOpKind.amend.rawValue, forKey: .op)
            try values.encode(entryId, forKey: .entryId)
            try values.encode(baseRevision, forKey: .baseRevision)
            try values.encode(changes, forKey: .changes)
        case let .supersede(entryId, baseRevision, entry):
            try values.encode(WikiOpKind.supersede.rawValue, forKey: .op)
            try values.encode(entryId, forKey: .entryId)
            try values.encode(baseRevision, forKey: .baseRevision)
            try values.encode(entry, forKey: .entry)
        case let .retire(entryId, baseRevision, reason):
            try values.encode(WikiOpKind.retire.rawValue, forKey: .op)
            try values.encode(entryId, forKey: .entryId)
            try values.encode(baseRevision, forKey: .baseRevision)
            try values.encode(reason, forKey: .reason)
        }
    }
}

public struct WikiChangesetRequest: Encodable, Equatable, Sendable {
    public let ops: [WikiOwnerOp]
    /// Required and not blank: why, in the owner's words (the entry page writes one for them).
    public let rationale: String
    public let idempotencyKey: String?

    public init(ops: [WikiOwnerOp], rationale: String, idempotencyKey: String? = nil) {
        self.ops = ops
        self.rationale = rationale
        self.idempotencyKey = idempotencyKey
    }
}

/// What the owner's write recorded, op by op.
public struct WikiChangeResult: Decodable, Equatable, Sendable {
    public struct Outcome: Decodable, Equatable, Sendable {
        public struct Reason: Decodable, Equatable, Sendable {
            public let code: String?
            public let message: String?
        }
        public let seq: Int?
        /// `applied`, `pending`, `conflict` or `refused`, kept as the word it is.
        public let status: String?
        public let entryId: String?
        public let revision: Int?
        public let reasons: [Reason]?
    }

    public let changesetId: String?
    public let replayed: Bool?
    public let ops: [Outcome]?
}

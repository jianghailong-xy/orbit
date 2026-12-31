import Foundation

// Main checkout Git (docs/main-checkout-git-contract.md): the wire shapes macOS and iOS read and send.
// Mirrors src/shared/src/mainCheckoutGit.ts; MainCheckoutTests holds both to
// src/shared/src/main-checkout-git.fixture.json.

/// The runner capability that unlocks the actions. Without it the clients draw the text and no buttons.
public let mainCheckoutGitCapability = "main-checkout-git/v1"
/// The runner capability for Discard, on top of the one above.
public let mainCheckoutDiscardCapability = "main-checkout-discard/v1"
/// The runner capability for set_identity and the GIT_IDENTITY_MISSING refusal.
public let mainCheckoutGitIdentityCapability = "git-identity/v1"

/// One changed path in the main checkout (`MainCheckoutFile`). Ignored files never appear; untracked ones do.
public struct MainCheckoutFile: Codable, Equatable, Sendable, Identifiable {
    public let path: String
    /// "M", "A" or "D" against HEAD, working tree included.
    public let status: String
    /// The working-tree blob id, or "-" when deleted. Absent from the changed card's file list.
    public var contentHash: String? = nil
    public var untracked: Bool? = nil
    public var binary: Bool? = nil
    public var additions: Int? = nil
    public var deletions: Int? = nil

    public var id: String { path }

    public init(path: String, status: String, contentHash: String? = nil, untracked: Bool? = nil,
                binary: Bool? = nil, additions: Int? = nil, deletions: Int? = nil) {
        self.path = path
        self.status = status
        self.contentHash = contentHash
        self.untracked = untracked
        self.binary = binary
        self.additions = additions
        self.deletions = deletions
    }
}

/// `GET /workspaces/:id/main-checkout` → `snapshot`.
public struct MainCheckoutSnapshot: Codable, Equatable, Sendable {
    public let root: String
    public var branch: String? = nil
    public var head: String? = nil
    public let state: String
    public var upstream: String? = nil
    public var ahead: Int? = nil
    public var behind: Int? = nil
    public let files: [MainCheckoutFile]
    public let fileCount: Int
    public let truncated: Bool
    public let fingerprint: String
    public let checkedAt: String
    /// The commits not pushed (`upstream..HEAD`), newest first, at most 20. Absent without
    /// an upstream, on a detached HEAD, and from older runners: then the bar and the sheet draw as they did.
    /// On this on-demand read only, never on the heartbeat.
    public var commits: [BranchCommit]? = nil
    /// There are more commits not pushed than `commits` lists.
    public var commitsTruncated: Bool? = nil

    public init(root: String, branch: String? = nil, head: String? = nil, state: String,
                upstream: String? = nil, ahead: Int? = nil, behind: Int? = nil,
                files: [MainCheckoutFile], fileCount: Int, truncated: Bool,
                fingerprint: String, checkedAt: String,
                commits: [BranchCommit]? = nil, commitsTruncated: Bool? = nil) {
        self.root = root
        self.branch = branch
        self.head = head
        self.state = state
        self.upstream = upstream
        self.ahead = ahead
        self.behind = behind
        self.files = files
        self.fileCount = fileCount
        self.truncated = truncated
        self.fingerprint = fingerprint
        self.checkedAt = checkedAt
        self.commits = commits
        self.commitsTruncated = commitsTruncated
    }
}

/// One file's patch, read on demand (`?diff=<path>`).
public struct MainCheckoutFileDiff: Codable, Equatable, Sendable {
    public let path: String
    public let binary: Bool
    public var patch: String? = nil
    public var patchTruncated: Bool? = nil

    public init(path: String, binary: Bool, patch: String? = nil, patchTruncated: Bool? = nil) {
        self.path = path
        self.binary = binary
        self.patch = patch
        self.patchTruncated = patchTruncated
    }
}

/// The branch is one a project lands on: Commit and Push say so first (§5), and never block.
public struct MainCheckoutManagedBranch: Codable, Equatable, Sendable {
    public let projectId: String
    public let projectTitle: String
    /// "integration-line" or "landing-target".
    public let role: String

    public init(projectId: String, projectTitle: String, role: String) {
        self.projectId = projectId
        self.projectTitle = projectTitle
        self.role = role
    }
}

public struct MainCheckoutInFlight: Codable, Equatable, Sendable {
    public let requestId: String
    public let kind: String
}

/// `GET /workspaces/:id/main-checkout` (the shared `MainCheckoutView`).
public struct MainCheckoutRead: Codable, Equatable, Sendable {
    public let snapshot: MainCheckoutSnapshot
    public var diffs: [MainCheckoutFileDiff]? = nil
    /// The runner declared the capability: draw the action buttons.
    public let actionsSupported: Bool
    /// The runner declared the Discard capability too: draw Discard.
    public var discardSupported: Bool? = nil
    public var managedBranch: MainCheckoutManagedBranch? = nil
    public var inFlight: MainCheckoutInFlight? = nil

    public init(snapshot: MainCheckoutSnapshot, diffs: [MainCheckoutFileDiff]? = nil, actionsSupported: Bool,
                discardSupported: Bool? = nil,
                managedBranch: MainCheckoutManagedBranch? = nil, inFlight: MainCheckoutInFlight? = nil) {
        self.snapshot = snapshot
        self.diffs = diffs
        self.actionsSupported = actionsSupported
        self.discardSupported = discardSupported
        self.managedBranch = managedBranch
        self.inFlight = inFlight
    }
}

/// The actions (§5).
public enum MainCheckoutActionKind: String, Codable, Equatable, Sendable, CaseIterable {
    case move, commit, push, rescue, discard
    /// Answers GIT_IDENTITY_MISSING: writes user.name and user.email to the checkout's own .git/config.
    case setIdentity = "set_identity"
}

/// `POST /workspaces/:id/main-checkout/actions` (`MainCheckoutActionPost`). Build it with the per-kind
/// factories, which leave out the fields a kind must not carry (the server answers 400 to a stray one).
public struct MainCheckoutActionPost: Encodable, Equatable, Sendable {
    public let kind: MainCheckoutActionKind
    public let root: String
    public let fingerprint: String
    public let files: [String]?
    public let message: String?
    public let targetSessionId: String?
    /// set_identity only.
    public let name: String?
    public let email: String?
    public let requestId: String
    /// The session the person pressed it in: the result line is written there.
    public let initiatedFromSessionId: String?

    private init(kind: MainCheckoutActionKind, root: String, fingerprint: String, files: [String]? = nil,
                 message: String? = nil, targetSessionId: String? = nil, name: String? = nil,
                 email: String? = nil, requestId: String, initiatedFromSessionId: String?) {
        self.kind = kind
        self.root = root
        self.fingerprint = fingerprint
        self.files = files
        self.message = message
        self.targetSessionId = targetSessionId
        self.name = name
        self.email = email
        self.requestId = requestId
        self.initiatedFromSessionId = initiatedFromSessionId
    }

    /// set_identity: the name and email for `root`'s own .git/config, each trimmed. `fingerprint` is the refused
    /// action's (`MainCheckoutRetry.fingerprint`).
    public static func setIdentity(root: String, fingerprint: String, name: String, email: String,
                                   requestId: String, from sessionId: String?) -> Self {
        Self(kind: .setIdentity, root: root, fingerprint: fingerprint,
             name: name.trimmingCharacters(in: .whitespacesAndNewlines),
             email: email.trimmingCharacters(in: .whitespacesAndNewlines),
             requestId: requestId, initiatedFromSessionId: sessionId)
    }

    /// The refused action again, as it was asked, under a new request id: the runner checks its fingerprint as for
    /// any action.
    public static func retrying(_ retry: MainCheckoutRetry, requestId: String, from sessionId: String?) -> Self {
        Self(kind: retry.kind, root: retry.root, fingerprint: retry.fingerprint, files: retry.files,
             message: retry.message, targetSessionId: retry.targetSessionId, requestId: requestId,
             initiatedFromSessionId: sessionId)
    }

    public static func move(root: String, fingerprint: String, files: [String], targetSessionId: String,
                            requestId: String, from sessionId: String?) -> Self {
        Self(kind: .move, root: root, fingerprint: fingerprint, files: files, targetSessionId: targetSessionId,
             requestId: requestId, initiatedFromSessionId: sessionId)
    }

    public static func commit(root: String, fingerprint: String, files: [String], message: String,
                              requestId: String, from sessionId: String?) -> Self {
        Self(kind: .commit, root: root, fingerprint: fingerprint, files: files,
             message: message.trimmingCharacters(in: .whitespacesAndNewlines),
             requestId: requestId, initiatedFromSessionId: sessionId)
    }

    public static func push(root: String, fingerprint: String, requestId: String, from sessionId: String?) -> Self {
        Self(kind: .push, root: root, fingerprint: fingerprint, requestId: requestId, initiatedFromSessionId: sessionId)
    }

    public static func rescue(root: String, fingerprint: String, requestId: String, from sessionId: String?) -> Self {
        Self(kind: .rescue, root: root, fingerprint: fingerprint, requestId: requestId, initiatedFromSessionId: sessionId)
    }

    public static func discard(root: String, fingerprint: String, files: [String], requestId: String,
                               from sessionId: String?) -> Self {
        Self(kind: .discard, root: root, fingerprint: fingerprint, files: files, requestId: requestId,
             initiatedFromSessionId: sessionId)
    }
}

/// One action's outcome (`MainCheckoutActionResult`).
public struct MainCheckoutActionResult: Codable, Equatable, Sendable {
    public let requestId: String
    public let kind: MainCheckoutActionKind
    public let root: String
    /// "done", "partial", "refused" or "waiting".
    public let status: String
    public var code: String? = nil
    public var branch: String? = nil
    public var fileCount: Int? = nil
    public var remaining: Int? = nil
    public var rescueBranch: String? = nil
    public var head: String? = nil
    public var subject: String? = nil
    public var upstream: String? = nil
    public var remoteBefore: String? = nil
    public var remoteAfter: String? = nil
    public var targetSessionId: String? = nil
    public var targetBranch: String? = nil
    public var paths: [String]? = nil
    public var state: String? = nil
    public var ahead: Int? = nil
    public var behind: Int? = nil
    public var gitMessage: String? = nil
    public var runnerName: String? = nil
    public var minutes: Int? = nil
    /// GIT_IDENTITY_MISSING: what git already has for `root`; the form starts with these and nothing else.
    public var identityName: String? = nil
    public var identityEmail: String? = nil
    /// BRANCH_HELD: the landing that holds the branch, and the end time once it has one.
    public var heldFor: MainCheckoutHeldFor? = nil
    public var heldUntil: String? = nil
    public let finishedAt: String

    public init(requestId: String, kind: MainCheckoutActionKind, root: String, status: String,
                code: String? = nil, finishedAt: String) {
        self.requestId = requestId
        self.kind = kind
        self.root = root
        self.status = status
        self.code = code
        self.finishedAt = finishedAt
    }
}

/// Who holds a branch (shared `LandingHoldSubject`). Another member's private work has no title.
public struct MainCheckoutHeldFor: Codable, Equatable, Sendable {
    public var title: String? = nil
    public var `private`: Bool = false
}

/// A GIT_IDENTITY_MISSING notice's `retry`: the refused request minus its requestId.
public struct MainCheckoutRetry: Codable, Equatable, Sendable {
    public let kind: MainCheckoutActionKind
    public let root: String
    public let fingerprint: String
    public var files: [String]? = nil
    public var message: String? = nil
    public var targetSessionId: String? = nil

    public init(kind: MainCheckoutActionKind, root: String, fingerprint: String, files: [String]? = nil,
                message: String? = nil, targetSessionId: String? = nil) {
        self.kind = kind
        self.root = root
        self.fingerprint = fingerprint
        self.files = files
        self.message = message
        self.targetSessionId = targetSessionId
    }
}

/// `POST …/actions` and `…/cancel`: pending until the runner answers.
public struct MainCheckoutActionAnswer: Codable, Equatable, Sendable {
    public let requestId: String
    /// "pending" or "finished".
    public let status: String
    public var result: MainCheckoutActionResult? = nil
}

/// The `main-checkout-changed` system event's payload: the card (board 01).
public struct MainCheckoutChangedNotice: Codable, Equatable, Sendable {
    public let notice: String
    public let root: String
    public var branch: String? = nil
    public let files: [MainCheckoutFile]
    public let fileCount: Int
    public let truncated: Bool
    public let fingerprint: String

    public init(notice: String, root: String, branch: String? = nil, files: [MainCheckoutFile],
                fileCount: Int, truncated: Bool, fingerprint: String) {
        self.notice = notice
        self.root = root
        self.branch = branch
        self.files = files
        self.fileCount = fileCount
        self.truncated = truncated
        self.fingerprint = fingerprint
    }
}

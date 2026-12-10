import Foundation

/// Copy and pure presentation helpers for a source session's landing slot on its worktree card.
public enum SessionLandingsCopy {
    public static let landing = "Landing"
    public static let sourceNothingToLand = "Nothing to land"
    public static let checksFailed = "checks failed"
    public static let conflict = "conflict"
    public static let error = "error"
    public static let running = "running"
    public static let queuedToLand = "Queued to land"
    public static let landingStopped = "Landing stopped"
    public static let into = "into"
    public static let inTarget = "In"
}

public enum SessionProjectLandings {
    /// The source session's landing as its worktree card carries it: one state, one sentence,
    /// and the merge control gives way to it. Open, it is the card's second row: queued (still),
    /// running (the attempt's step) or stopped (what stopped it). Settled, it is the chip at the
    /// end of the card's first row. The project's own line is named by the project's title, never
    /// `project/<id>`.
    public static func sourceSlot(_ landing: SessionSourceLanding?,
                                  membership: SessionProjectMembership?,
                                  main: String = "main") -> SourceLandingSlot? {
        guard let landing else { return nil }
        let target = targetName(landing.targetRef.isEmpty ? main : landing.targetRef, membership: membership)
        let into = "\(SessionLandingsCopy.into) \(target)"
        switch landing.settledAs {
        case "LANDED", "ALREADY_LANDED":
            return SourceLandingSlot(kind: .landed, text: "✓ \(SessionLandingsCopy.inTarget) \(target)")
        case "MERGED":
            return SourceLandingSlot(
                kind: .landed, text: "✓ \(SessionLandingsCopy.inTarget) \(RunSettings.mainBranchName(main))")
        case "NOTHING_TO_LAND":
            return SourceLandingSlot(kind: .quiet, text: SessionLandingsCopy.sourceNothingToLand)
        case "HANDLED", "DECLINED", "CANCELLED", "DELETED":
            return SourceLandingSlot(
                kind: .quiet,
                text: "\(SessionLandingsCopy.landing) · \((landing.settledAs ?? "").lowercased())")
        default:
            break
        }
        switch landing.state {
        case "CHECK_FAILED":
            return SourceLandingSlot(kind: .stopped,
                                     text: "\(SessionLandingsCopy.landingStopped) · \(SessionLandingsCopy.checksFailed)")
        case "CONFLICT":
            return SourceLandingSlot(kind: .stopped,
                                     text: "\(SessionLandingsCopy.landingStopped) · \(SessionLandingsCopy.conflict)")
        case "ERROR":
            return SourceLandingSlot(kind: .stopped,
                                     text: "\(SessionLandingsCopy.landingStopped) · \(SessionLandingsCopy.error)")
        case "QUEUED":
            return SourceLandingSlot(kind: .queued, text: SessionLandingsCopy.queuedToLand, into: into)
        case "RUNNING":
            let step = landing.phase.flatMap { ProjectPage.integrationPhaseWords(main)[$0] }
                ?? SessionLandingsCopy.running
            return SourceLandingSlot(kind: .running, text: "\(SessionLandingsCopy.landing) · \(step)", into: into)
        default:
            return SourceLandingSlot(kind: .running,
                                     text: "\(SessionLandingsCopy.landing) · \(landing.state.lowercased())",
                                     into: into)
        }
    }

    /// A branch as the session's cards name it: the project's title for the project's own line
    /// (`project/<id>`, in either id spelling, with or without `refs/heads/`), else the branch.
    public static func targetName(_ ref: String, membership: SessionProjectMembership?) -> String {
        let branch = branchOf(ref)
        guard let membership, !membership.projectTitle.isEmpty else { return branch }
        let ids = [membership.projectId, PublicID.toPublic(membership.projectId)]
        if ids.contains(where: { branch == "project/\($0)" }) { return membership.projectTitle }
        // The readable name: `project/<slug>-<8 chars of the public id>`, or the 8 chars alone.
        let short = String(ids[1].prefix(8))
        if branch == "project/\(short)" || (branch.hasPrefix("project/") && branch.hasSuffix("-\(short)")) {
            return membership.projectTitle
        }
        return branch
    }

    private static func branchOf(_ ref: String?) -> String {
        (ref ?? "").replacingOccurrences(of: "refs/heads/", with: "")
    }
}

/// The source session's landing on its worktree card (`SessionProjectLandings.sourceSlot`).
public struct SourceLandingSlot: Equatable, Sendable {
    public enum Kind: String, Sendable {
        /// Waiting its turn: a still clock, grey.
        case queued
        /// An attempt at work: a spinner, blue.
        case running
        /// An attempt stopped: amber.
        case stopped
        /// Settled where the work went: a green chip.
        case landed
        /// Settled with nothing landed: a grey chip.
        case quiet
    }

    public let kind: Kind
    public let text: String
    /// Where it lands, while it is on its way: "into Wiki chat".
    public let into: String?

    public init(kind: Kind, text: String, into: String? = nil) {
        self.kind = kind
        self.text = text
        self.into = into
    }

    /// Open, it takes the card's second row; settled, the chip at the end of its first.
    public var isRow: Bool { kind == .queued || kind == .running || kind == .stopped }
}

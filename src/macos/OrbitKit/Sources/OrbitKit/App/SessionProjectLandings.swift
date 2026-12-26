import Foundation

/// The words of a source session's landing slot on its worktree card, read from the shared catalog.
public struct SessionLandingsCopy: Sendable {
    public let l10n: OrbitL10n
    public init(_ l10n: OrbitL10n = OrbitL10n(.en)) { self.l10n = l10n }
    private typealias P = OrbitL10n.Projects

    public var sourceNothingToLand: String { l10n.t(P.landingPageNothingToLand) }
    public var queuedToLand: String { l10n.t(P.landingSourceQueued) }
    public var running: String { l10n.t(P.landingPageRunning) }
    /// "into Wiki chat".
    public func into(_ target: String) -> String { l10n.t(P.landingSourceInto, ["target": .text(target)]) }
    /// "✓ In Wiki chat".
    public func inTarget(_ target: String) -> String { l10n.t(P.landingSourceIn, ["target": .text(target)]) }
    /// "Landing · checking".
    public func landing(_ step: String) -> String { l10n.t(P.landingSourceRunning, ["step": .text(step)]) }
    /// "Landing · declined", for a landing settled without landing anything; nil for any other end.
    public func settled(_ settledAs: String) -> String? {
        switch settledAs {
        case "HANDLED": return l10n.t(P.landingSourceHandled)
        case "DECLINED": return l10n.t(P.landingSourceDeclined)
        case "CANCELLED": return l10n.t(P.landingSourceCancelled)
        case "DELETED": return l10n.t(P.landingSourceDeleted)
        default: return nil
        }
    }
    /// "Landing stopped · checks failed"; nil for a state that is not a stop.
    public func stopped(_ state: String) -> String? {
        switch state {
        case "CHECK_FAILED": return l10n.t(P.landingSourceStoppedChecks)
        case "CONFLICT": return l10n.t(P.landingSourceStoppedConflict)
        case "ERROR": return l10n.t(P.landingSourceStoppedError)
        default: return nil
        }
    }
}

public enum SessionProjectLandings {
    /// The source session's landing as its worktree card carries it: one state, one sentence,
    /// and the merge control gives way to it. Open, it is the card's second row: queued (still),
    /// running (the attempt's step) or stopped (what stopped it). Settled, it is the chip at the
    /// end of the card's first row. The project's own line is named by the project's title, never
    /// `project/<id>`.
    public static func sourceSlot(_ landing: SessionSourceLanding?,
                                  membership: SessionProjectMembership?,
                                  main: String = "main", l10n: OrbitL10n = OrbitL10n(.en)) -> SourceLandingSlot? {
        guard let landing else { return nil }
        let words = SessionLandingsCopy(l10n)
        let target = targetName(landing.targetRef.isEmpty ? main : landing.targetRef, membership: membership)
        let into = words.into(target)
        switch landing.settledAs {
        case "LANDED", "ALREADY_LANDED":
            return SourceLandingSlot(kind: .landed, text: words.inTarget(target))
        case "MERGED":
            return SourceLandingSlot(kind: .landed, text: words.inTarget(RunSettings.mainBranchName(main)))
        case "NOTHING_TO_LAND":
            return SourceLandingSlot(kind: .quiet, text: words.sourceNothingToLand)
        case let settled? where words.settled(settled) != nil:
            return SourceLandingSlot(kind: .quiet, text: words.settled(settled)!)
        default:
            break
        }
        if let stopped = words.stopped(landing.state) {
            return SourceLandingSlot(kind: .stopped, text: stopped)
        }
        switch landing.state {
        case "QUEUED":
            return SourceLandingSlot(kind: .queued, text: words.queuedToLand, into: into)
        case "RUNNING":
            let step = landing.phase.flatMap { ProjectPage.integrationPhaseWords(main, l10n: l10n)[$0] }
                ?? words.running
            return SourceLandingSlot(kind: .running, text: words.landing(step), into: into)
        default:
            return SourceLandingSlot(kind: .running, text: words.landing(landing.state.lowercased()), into: into)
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

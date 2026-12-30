import Foundation

/// Copy for the pinned recovery & waiting-items strip above the composer when a project's
/// coordinator is unavailable (`failed` with no auto-retry armed, or paused for `COORDINATOR_ENDED`).
/// Matches web `coordinatorWaitingCopy` (`src/web/src/components/CoordinatorWaitingStrip.tsx`) key for key.
public struct CoordinatorWaitingCopy: Sendable {
    private let l10n: OrbitL10n
    public init(_ l10n: OrbitL10n = OrbitL10n(.en)) { self.l10n = l10n }

    private typealias P = OrbitL10n.Projects

    public func failedTitle(count: Int, hasEvidence: Bool) -> String {
        if count <= 0 { return l10n.t(OrbitL10n.Sessions.projectCoordinatorFailed) }
        return l10n.t(hasEvidence ? P.coordWaitItems : P.coordWaitExceptions, ["count": .number(count)])
    }

    public func failedHint(count: Int) -> String {
        count <= 0 ? l10n.t(P.coordWaitResumeHint) : l10n.t(P.coordWaitHeldHint, ["count": .number(count)])
    }

    public func endedTitle(count: Int) -> String {
        count <= 0 ? l10n.t(P.coordWaitPaused) : l10n.t(P.coordWaitPausedItems, ["count": .number(count)])
    }

    public func endedHint(count: Int) -> String {
        count <= 0 ? l10n.t(P.coordWaitResumeHint) : l10n.t(P.coordWaitDeliverHint, ["count": .number(count)])
    }

    public var resumeCoordinator: String { l10n.t(P.coordWaitResume) }
    public var resumingCoordinator: String { l10n.t(OrbitL10n.Sessions.consoleMergeResuming) }
    public var startNewCoordinator: String { l10n.t(OrbitL10n.Sessions.composerNewCoordinator) }
    public var startingCoordinator: String { l10n.t(P.projectChangeStarting) }
    public var replaceConfirmText: String { l10n.t(P.coordWaitReplaceConfirm) }
    public var replaceConfirmAction: String { l10n.t(P.coordWaitReplaceGo) }
    public var cancel: String { l10n.t(OrbitL10n.Common.cancel) }
    public var show: String { l10n.t(P.landingReviewShow) }
    public var hide: String { l10n.t(P.landingReviewHide) }
    public var taskLink: String { l10n.t(P.coordWaitTask) }

    public func evidenceTitle(_ title: String, revision: String) -> String {
        l10n.t(P.coordWaitEvidenceTitle, ["title": .text(title), "revision": .text(revision)])
    }

    public func kindLabel(_ kind: ProjectOpenItemKind) -> String {
        switch kind {
        case .taskFailed: return l10n.t(P.projectItemTaskFailed)
        case .integrationConflict: return l10n.t(P.projectBlockerMergeConflict)
        case .integrationCheckFailed: return l10n.t(P.landingFixCheckFailed)
        case .integrationError: return l10n.t(P.landingTaskError)
        case .deliveryReview: return l10n.t(P.projectKindDeliveryReview)
        case .landingUnobserved: return l10n.t(P.landingCheckLabel)
        default: return l10n.t(P.coordWaitException)
        }
    }

    public var evidenceKindLabel: String { l10n.t(P.coordWaitEvidence) }
}

public enum CoordinatorWaitingMode: Equatable, Sendable {
    case failed
    case ended
}

public struct CoordinatorWaitingEntry: Equatable, Identifiable, Sendable {
    public let id: String
    public let kindLabel: String
    public let title: String
    public let waitingSince: String?
    public let taskId: String?
    public let isEvidence: Bool

    public init(id: String, kindLabel: String, title: String, waitingSince: String?,
                taskId: String?, isEvidence: Bool) {
        self.id = id
        self.kindLabel = kindLabel
        self.title = title
        self.waitingSince = waitingSince
        self.taskId = taskId
        self.isEvidence = isEvidence
    }
}

/// Pure rules for when the coordinator waiting strip appears and which items it lists (web
/// `CoordinatorWaitingStrip.tsx`).
public enum CoordinatorWaiting {
    public static func elapsedLabel(_ iso: String?, now: Date = Date(), l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        ProjectAttention.elapsedLabel(iso, now: now, l10n: l10n)
    }

    public static func mode(session: Session?, project: ProjectSummary?) -> CoordinatorWaitingMode? {
        guard let session else { return nil }
        let projectID = session.projectId ?? session.projectMembership?.projectId
        guard let projectID, !projectID.isEmpty else { return nil }
        if session.deletedAt != nil { return nil }
        if let role = session.projectMembership?.role, role != .coordinator { return nil }
        if session.coordinatorHandoff?.state == .completed { return nil }
        // A pause is an open project's: a closed one the sidebar still lists while it lands keeps whatever
        // pause it closed with.
        if project?.status == .open && project?.pausedAt != nil && project?.pausedReason == "COORDINATOR_ENDED" {
            return .ended
        }
        if SessionDisplay.releasedByFailure(session.displayFacts) && session.retryAt == nil {
            return .failed
        }
        return nil
    }

    public static func entries(openItems: ProjectOpenItemsView?,
                               evidenceDecisions: EvidenceDecisionQueue?,
                               now: Date = Date(),
                               l10n: OrbitL10n = OrbitL10n(.en)) -> [CoordinatorWaitingEntry] {
        let copy = CoordinatorWaitingCopy(l10n)
        var rows: [CoordinatorWaitingEntry] = []
        for item in openItems?.withCoordinator ?? [] {
            rows.append(CoordinatorWaitingEntry(
                id: "item:\(item.itemId)",
                kindLabel: copy.kindLabel(item.kind),
                title: item.title,
                waitingSince: item.waitingSince,
                taskId: item.taskId,
                isEvidence: false))
        }
        let formatter = ISO8601DateFormatter()
        for row in evidenceDecisions?.waitingOnCoordinator ?? [] {
            let since: String?
            if let submitted = row.submittedAt {
                since = submitted
            } else if let age = row.ageSeconds {
                since = formatter.string(from: now.addingTimeInterval(-Double(max(0, age))))
            } else {
                since = nil
            }
            rows.append(CoordinatorWaitingEntry(
                id: "evidence:\(row.taskId):\(row.evidenceRevision)",
                kindLabel: copy.evidenceKindLabel,
                title: copy.evidenceTitle(row.title, revision: row.evidenceRevision),
                waitingSince: since,
                taskId: row.taskId,
                isEvidence: true))
        }
        return rows.sorted { lhs, rhs in
            let lt = lhs.waitingSince.flatMap(RelativeTime.parse)?.timeIntervalSince1970 ?? .infinity
            let rt = rhs.waitingSince.flatMap(RelativeTime.parse)?.timeIntervalSince1970 ?? .infinity
            if lt != rt { return lt < rt }
            return lhs.id < rhs.id
        }
    }
}

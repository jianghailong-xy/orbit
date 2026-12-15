import Foundation

/// Copy for the pinned recovery & waiting-items strip above the composer when a project's
/// coordinator is unavailable (`failed` with no auto-retry armed, or paused for `COORDINATOR_ENDED`).
/// Matches web `COORDINATOR_WAITING_COPY` (`src/web/src/components/CoordinatorWaitingStrip.tsx`) verbatim.
public enum CoordinatorWaitingCopy {
    public static func failedTitle(count: Int, hasEvidence: Bool) -> String {
        if count <= 0 { return "Coordinator failed" }
        let noun: String
        if hasEvidence {
            noun = count == 1 ? "item" : "items"
        } else {
            noun = count == 1 ? "exception" : "exceptions"
        }
        return "\(count) \(noun) waiting for this coordinator"
    }

    public static func failedHint(count: Int) -> String {
        if count <= 0 {
            return "Resume this coordinator to continue the project, or start a fresh coordinator."
        }
        if count == 1 {
            return "Held until this coordinator runs again — resuming delivers it automatically, or start a fresh coordinator."
        }
        return "Held until this coordinator runs again — resuming delivers them automatically, or start a fresh coordinator."
    }

    public static func endedTitle(count: Int) -> String {
        if count <= 0 { return "Project paused — coordinator ended" }
        let noun = count == 1 ? "item" : "items"
        return "Project paused — coordinator ended · \(count) \(noun) waiting"
    }

    public static func endedHint(count: Int) -> String {
        if count <= 0 {
            return "Resume this coordinator to continue the project, or start a fresh coordinator."
        }
        if count == 1 {
            return "Resume this coordinator to deliver it, or start a fresh coordinator."
        }
        return "Resume this coordinator to deliver them, or start a fresh coordinator."
    }

    public static let resumeCoordinator = "Resume coordinator"
    public static let resumingCoordinator = "Resuming…"
    public static let startNewCoordinator = "Start a new coordinator"
    public static let startingCoordinator = "Starting…"
    public static let replaceConfirmText = "Complete this failed conversation and open a fresh coordinator with the project's state digest?"
    public static let replaceConfirmAction = "Complete and start new"
    public static let cancel = "Cancel"
    public static let show = "Show"
    public static let hide = "Hide"
    public static let taskLink = "Task ↗"

    public static func evidenceTitle(_ title: String, revision: String) -> String {
        "\(title) (rev \(revision))"
    }

    public static func kindLabel(_ kind: ProjectOpenItemKind) -> String {
        switch kind {
        case .taskFailed: return "Task failed"
        case .integrationConflict: return "Merge conflict"
        case .integrationCheckFailed: return "Check failed"
        case .integrationError: return "Landing error"
        case .deliveryReview: return "Delivery review"
        case .landingUnobserved: return "Landing check"
        default: return "Exception"
        }
    }

    public static let evidenceKindLabel = "Evidence waiting"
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
    public static func elapsedLabel(_ iso: String?, now: Date = Date()) -> String? {
        ProjectAttention.elapsedLabel(iso, now: now)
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
                               now: Date = Date()) -> [CoordinatorWaitingEntry] {
        var rows: [CoordinatorWaitingEntry] = []
        for item in openItems?.withCoordinator ?? [] {
            rows.append(CoordinatorWaitingEntry(
                id: "item:\(item.itemId)",
                kindLabel: CoordinatorWaitingCopy.kindLabel(item.kind),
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
                kindLabel: CoordinatorWaitingCopy.evidenceKindLabel,
                title: CoordinatorWaitingCopy.evidenceTitle(row.title, revision: row.evidenceRevision),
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

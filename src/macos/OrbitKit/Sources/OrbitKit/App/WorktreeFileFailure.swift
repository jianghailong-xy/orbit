import Foundation

/// The actions a current-worktree file failure can actually offer. A deleted file has no current
/// bytes; a transient runner/network failure can be retried without reopening the diff sheet.
public struct WorktreeFileFailure: Equatable, Sendable {
    public let title: String
    public let detail: String
    public let canRetry: Bool

    public static var deleted: WorktreeFileFailure { deleted(l10n: OrbitL10n(.en)) }
    public static func deleted(l10n: OrbitL10n) -> WorktreeFileFailure {
        .init(title: l10n.t(OrbitL10n.Projects.worktreeFileDeleted),
              detail: l10n.t(OrbitL10n.Projects.worktreeFileDeletedDetail), canRetry: false)
    }

    public static var invalidImage: WorktreeFileFailure { invalidImage(l10n: OrbitL10n(.en)) }
    public static func invalidImage(l10n: OrbitL10n) -> WorktreeFileFailure {
        .init(title: l10n.t(OrbitL10n.Projects.worktreeFileImageUnreadable),
              detail: l10n.t(OrbitL10n.Projects.worktreeFileImageUnreadableDetail), canRetry: true)
    }

    public static func from(_ error: Error, l10n: OrbitL10n = OrbitL10n(.en)) -> WorktreeFileFailure {
        if case APIError.http(let status, _) = error {
            switch status {
            case 404:
                return .init(title: l10n.t(OrbitL10n.Projects.worktreeFileNotFound),
                             detail: l10n.t(OrbitL10n.Projects.worktreeFileNotFoundDetail), canRetry: true)
            case 413:
                return .init(title: l10n.t(OrbitL10n.Projects.worktreeFileTooLarge),
                             detail: l10n.t(OrbitL10n.Projects.worktreeFileTooLargeDetail), canRetry: false)
            case 503:
                return .init(title: l10n.t(OrbitL10n.Projects.worktreeFileRunnerUnavailable),
                             detail: l10n.t(OrbitL10n.Projects.worktreeFileRunnerUnavailableDetail), canRetry: true)
            case 504:
                return timedOut(l10n)
            case 400, 403:
                return .init(title: l10n.t(OrbitL10n.Projects.worktreeFileUnavailable),
                             detail: APIClient.failureReason(error), canRetry: false)
            default:
                break
            }
        }
        if (error as? URLError)?.code == .timedOut { return timedOut(l10n) }
        return .init(title: l10n.t(OrbitL10n.Projects.worktreeFileCouldntLoad),
                     detail: APIClient.failureReason(error), canRetry: true)
    }

    private static func timedOut(_ l10n: OrbitL10n) -> WorktreeFileFailure {
        .init(title: l10n.t(OrbitL10n.Projects.worktreeFileTimedOut),
              detail: l10n.t(OrbitL10n.Projects.worktreeFileTimedOutDetail), canRetry: true)
    }
}

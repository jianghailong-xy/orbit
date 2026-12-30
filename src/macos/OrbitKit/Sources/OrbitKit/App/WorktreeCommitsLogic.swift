import Foundation

/// The worktree bar counted in commits (board docs/mocks/session-commits-first/02-native; web
/// `SessionCommits.tsx`): what the bar says, which tab the sheet opens on, and what a commit row and
/// a commit's screen say. The views only render these.
public extension WorktreeBarLogic {
    /// The runner lists at most this many (runner branch_commits.go `branchCommitsMax`).
    static let commitsMax = 100

    /// "1 commit", "3 commits", "100+ commits".
    static func commitCountLabel(_ n: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        if n >= commitsMax { return l10n.t(OrbitL10n.Projects.branchCommitsAtLeast, ["count": .text(String(commitsMax))]) }
        return l10n.t(OrbitL10n.Projects.branchCommits, ["count": .number(n)])
    }

    /// What a runner-made commit is labelled, so it never reads as the agent's intent; nil for the
    /// agent's own commit. Web parity: `savedByLabel`.
    static func savedByLabel(_ savedBy: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        switch savedBy {
        case nil, "": return nil
        case "commit-button": return l10n.t(OrbitL10n.Projects.branchSavedWithCommit)
        default: return l10n.t(OrbitL10n.Projects.branchAutoSaved)
        }
    }

    /// Hover explanation for a runner-made commit tag; nil for the agent's own commit. Web parity:
    /// `savedByLabel(savedBy).title`.
    static func savedByTitle(_ savedBy: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        switch savedBy {
        case nil, "": return nil
        case "commit-button": return l10n.t(OrbitL10n.Projects.branchSavedWithCommitTip)
        case "checkpoint": return l10n.t(OrbitL10n.Projects.branchAutoSavedCheckpointTip)
        default: return l10n.t(OrbitL10n.Projects.branchAutoSavedTip)
        }
    }

    /// Hover tooltip for a commit row in the expanded commit list: subject, then body when present
    /// (web parity: `CommitRow` tooltip).
    static func commitRowTooltip(_ commit: BranchCommit, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let subject = commit.subject.isEmpty ? l10n.t(OrbitL10n.Projects.branchNoMessage) : commit.subject
        let body = commit.body?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return body.isEmpty ? subject : "\(subject)\n\n\(body)"
    }

    /// Whether the macOS worktree bar expands inline to its commit list instead of jumping straight
    /// to the review sheet: true whenever the runner reports `branchCommits` (non-nil) and there is
    /// either a commit or a changed file to inspect (web parity: `SessionOutputs` `commits` check).
    static func canExpandCommits(commits: [BranchCommit]?, fileCount: Int) -> Bool {
        guard let commits else { return false }
        return !commits.isEmpty || fileCount > 0
    }

    /// Whether the expanded commit list shows the leading "Uncommitted changes" row (web parity:
    /// `CommitList` `dirty || commits.length === 0`).
    static func shouldShowPendingRow(commits: [BranchCommit], worktreeDirty: Bool) -> Bool {
        worktreeDirty || commits.isEmpty
    }

    enum DiffTab: String, Hashable, Sendable { case commits, allChanges }

    /// Which tab the sheet opens on from the bar, or nil when it has no tabs: a runner too old to report
    /// commits, or a branch with none yet, keeps today's file list.
    static func openingTab(commits: [BranchCommit]?) -> DiffTab? {
        guard let commits, !commits.isEmpty else { return nil }
        return .commits
    }

    /// A commit's line counts, a binary file adding none.
    static func commitStat(_ commit: BranchCommit) -> (add: Int, del: Int) {
        commit.files.reduce(into: (add: 0, del: 0)) { sum, f in
            sum.add += max(0, f.additions)
            sum.del += max(0, f.deletions)
        }
    }

    /// Whether a commit's file diffs can hold more than that commit: patches are per branch, so a file
    /// another commit also changes, or any file while the worktree holds uncommitted work, shows the
    /// file's whole change on the branch. The commit screen says so when this is true.
    static func commitDiffsShowMore(_ commit: BranchCommit, among commits: [BranchCommit], worktreeDirty: Bool) -> Bool {
        if worktreeDirty { return true }
        let mine = Set(commit.files.map(\.path))
        return commits.contains { other in other.sha != commit.sha && other.files.contains { mine.contains($0.path) } }
    }

    /// The commit screen's note when `commitDiffsShowMore` holds.
    static var commitDiffsShowMoreNote: String { commitDiffsShowMoreNote(l10n: OrbitL10n(.en)) }
    static func commitDiffsShowMoreNote(l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Projects.branchCommitDiffsShowMore)
    }

    /// A commit's subject, or what a commit without one is called.
    static func subject(_ commit: BranchCommit, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        commit.subject.isEmpty ? l10n.t(OrbitL10n.Projects.branchNoMessage) : commit.subject
    }

    /// "3 files", or "100+ files" when the runner cut the list short (web parity: `CommitRow`).
    static func fileCountLabel(_ n: Int, atLeast: Bool = false, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(atLeast ? OrbitL10n.Projects.branchFilesAtLeast : OrbitL10n.Projects.checkoutFiles, ["count": .number(n)])
    }

    /// "a41c9e2".
    static func shortSha(_ sha: String) -> String { String(sha.prefix(7)) }

    /// "main @ e9f1c07", what the commit list is based on; nil without a base.
    static func basedOn(mergeTarget: String?, baseSha: String?) -> String? {
        guard let baseSha, !baseSha.isEmpty else { return nil }
        let target = (mergeTarget?.isEmpty == false ? mergeTarget : nil) ?? "main"
        return "\(target) @ \(shortSha(baseSha))"
    }
}

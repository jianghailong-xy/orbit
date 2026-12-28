import Foundation
import XCTest
@testable import OrbitKit

/// The worktree bar counted in commits on Apple (board docs/mocks/session-commits-first/02-native):
/// the session detail reads the branch's commits, the logic decides what the bar and the sheet say,
/// and the SwiftUI views — which no job here compiles, SwiftUI not existing on Linux — are checked
/// over their source, each assertion written so that detaching the wire is what turns it red.
final class WorktreeCommitsTests: XCTestCase {

    private func commit(_ sha: String, _ paths: [String], savedBy: String? = nil) -> BranchCommit {
        BranchCommit(sha: sha, subject: "s-\(sha)", committedAt: "2026-11-22T10:00:00Z", savedBy: savedBy,
                     files: paths.map { BranchCommitFile(path: $0, additions: 3, deletions: 1) })
    }

    // MARK: decoding

    func testTheDetailReadsTheBranchCommitsAndKeepsNullApart() throws {
        let json = """
        {"id":"s1","status":"COMPLETED","branch":"orbit/x-1","baseSha":"e9f1c07aaaaaaa",
         "branchCommits":[{"sha":"a41c9e2bbbbbbbbb","subject":"feat: paginate","body":"Why.",
           "committedAt":"2026-11-22T10:00:00Z","savedBy":"session-end",
           "files":[{"path":"a.ts","additions":3,"deletions":1},{"path":"b.png","additions":-1,"deletions":-1}]}]}
        """
        let d = try JSONDecoder().decode(SessionDetail.self, from: Data(json.utf8))
        XCTAssertEqual(d.baseSha, "e9f1c07aaaaaaa")
        XCTAssertEqual(d.branchCommits?.count, 1)
        XCTAssertEqual(d.branchCommits?.first?.savedBy, "session-end")
        XCTAssertEqual(d.branchCommits?.first?.files.last?.additions, -1)
        XCTAssertEqual(d.branchCommits?.first?.changedFiles.map(\.path), ["a.ts", "b.png"])

        let old = try JSONDecoder().decode(SessionDetail.self, from: Data(#"{"id":"s2","status":"COMPLETED"}"#.utf8))
        XCTAssertNil(old.branchCommits, "a runner too old to report commits is nil, not an empty branch")
        let none = try JSONDecoder().decode(SessionDetail.self,
                                            from: Data(#"{"id":"s3","status":"COMPLETED","branchCommits":[]}"#.utf8))
        XCTAssertEqual(none.branchCommits, [])
    }

    // MARK: logic

    func testTheCountReadsAsTheWebDoes() {
        XCTAssertEqual(WorktreeBarLogic.commitCountLabel(1), "1 commit")
        XCTAssertEqual(WorktreeBarLogic.commitCountLabel(3), "3 commits")
        XCTAssertEqual(WorktreeBarLogic.commitCountLabel(100), "100+ commits")
    }

    func testTheRunnersOwnCommitsAreLabelled() {
        XCTAssertNil(WorktreeBarLogic.savedByLabel(nil))
        XCTAssertEqual(WorktreeBarLogic.savedByLabel("session-end"), "Auto-saved by Orbit")
        XCTAssertEqual(WorktreeBarLogic.savedByLabel("checkpoint"), "Auto-saved by Orbit")
        XCTAssertEqual(WorktreeBarLogic.savedByLabel("commit-button"), "Saved with Commit")
        XCTAssertNil(WorktreeBarLogic.savedByTitle(nil))
        XCTAssertNil(WorktreeBarLogic.savedByTitle(""))
        XCTAssertEqual(WorktreeBarLogic.savedByTitle("commit-button"),
                       "Orbit committed this when Commit was pressed; the message is generated from the diff.")
        XCTAssertEqual(WorktreeBarLogic.savedByTitle("checkpoint"),
                       "A checkpoint Orbit saved while the session was parked; it is undone when the session resumes.")
        XCTAssertEqual(WorktreeBarLogic.savedByTitle("session-end"),
                       "Work left uncommitted when the session ended, saved by Orbit; the message is generated from the diff.")
    }

    func testCommitRowTooltipAndInlineExpandRules() {
        let plain = commit("a", ["x"])
        XCTAssertEqual(WorktreeBarLogic.commitRowTooltip(plain), "s-a")
        let withBody = BranchCommit(sha: "b", subject: "feat: expand", body: "Why it helps.",
                                    committedAt: "2026-11-22T10:00:00Z", files: [])
        XCTAssertEqual(WorktreeBarLogic.commitRowTooltip(withBody), "feat: expand\n\nWhy it helps.")
        let emptySubject = BranchCommit(sha: "c", subject: "", body: "Body only",
                                        committedAt: "2026-11-22T10:00:00Z", files: [])
        XCTAssertEqual(WorktreeBarLogic.commitRowTooltip(emptySubject), "(no message)\n\nBody only")

        XCTAssertFalse(WorktreeBarLogic.canExpandCommits(commits: nil, fileCount: 3),
                       "older runner without branchCommits keeps direct diff open")
        XCTAssertFalse(WorktreeBarLogic.canExpandCommits(commits: [], fileCount: 0),
                       "nothing to show when there are neither commits nor changed files")
        XCTAssertTrue(WorktreeBarLogic.canExpandCommits(commits: [], fileCount: 2),
                      "uncommitted-only worktree expands to show Uncommitted changes and All changes")
        XCTAssertTrue(WorktreeBarLogic.canExpandCommits(commits: [plain], fileCount: 1))

        XCTAssertTrue(WorktreeBarLogic.shouldShowPendingRow(commits: [], worktreeDirty: false))
        XCTAssertTrue(WorktreeBarLogic.shouldShowPendingRow(commits: [plain], worktreeDirty: true))
        XCTAssertFalse(WorktreeBarLogic.shouldShowPendingRow(commits: [plain], worktreeDirty: false))
    }

    func testTheSheetOpensOnCommitsOnlyWhenThereAreSome() {
        XCTAssertEqual(WorktreeBarLogic.openingTab(commits: [commit("a", ["x"])]), .commits)
        XCTAssertNil(WorktreeBarLogic.openingTab(commits: []), "no commit yet: today's list, no tabs")
        XCTAssertNil(WorktreeBarLogic.openingTab(commits: nil), "an old runner: today's list, no tabs")
    }

    func testACommitSaysWhenItsDiffsShowMoreThanItself() {
        let newer = commit("b", ["shared.ts"])
        let older = commit("a", ["shared.ts", "only.ts"])
        let alone = commit("c", ["alone.ts"])
        let all = [newer, older, alone]
        XCTAssertTrue(WorktreeBarLogic.commitDiffsShowMore(older, among: all, worktreeDirty: false))
        XCTAssertFalse(WorktreeBarLogic.commitDiffsShowMore(alone, among: all, worktreeDirty: false))
        XCTAssertTrue(WorktreeBarLogic.commitDiffsShowMore(alone, among: all, worktreeDirty: true),
                      "uncommitted work may change any file")
    }

    func testStatAndBase() {
        let c = BranchCommit(sha: "a41c9e2bbbb", subject: "s", committedAt: "",
                             files: [BranchCommitFile(path: "a", additions: 5, deletions: 2),
                                     BranchCommitFile(path: "b.png", additions: -1, deletions: -1)])
        XCTAssertEqual(WorktreeBarLogic.commitStat(c).add, 5)
        XCTAssertEqual(WorktreeBarLogic.commitStat(c).del, 2)
        XCTAssertEqual(WorktreeBarLogic.shortSha(c.sha), "a41c9e2")
        XCTAssertEqual(WorktreeBarLogic.basedOn(mergeTarget: "develop", baseSha: "e9f1c07aaaa"), "develop @ e9f1c07")
        XCTAssertEqual(WorktreeBarLogic.basedOn(mergeTarget: nil, baseSha: "e9f1c07aaaa"), "main @ e9f1c07")
        XCTAssertNil(WorktreeBarLogic.basedOn(mergeTarget: "main", baseSha: nil))
    }

    // MARK: wiring (source)

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        XCTFail("\(relative) not found")
        return ""
    }

    func testTheBarAndTheSheetAreWiredToTheCommits() throws {
        let bar = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/WorktreeBar.swift")
        XCTAssertTrue(bar.contains("commits: d.branchCommits"), "the bar must be handed the branch's commits")
        XCTAssertTrue(bar.contains("WorktreeBarLogic.commitCountLabel(commits.count, l10n: l10n)"), "the bar must count commits")
        XCTAssertTrue(bar.contains("WorktreeBarLogic.openingTab(commits: detail?.branchCommits)"),
                      "the sheet's opening tab must come from the commits")
        XCTAssertTrue(bar.contains("CommitDetailView(console: console, commit: commit"), "a commit row must open its screen")
        XCTAssertTrue(bar.contains("WorktreeBarLogic.commitDiffsShowMoreNote"), "the commit screen must say when diffs show more")
        let checkout = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/MainCheckoutViews.swift")
        XCTAssertTrue(checkout.contains("DiffSheet(console: console, startOnAllChanges: true)"),
                      "an open that names no commit must start on All changes")
    }

    func testMacWorktreeBarExpandsInlineBeforeOpeningReviewSheet() throws {
        let bar = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/WorktreeBar.swift")
        XCTAssertTrue(bar.contains("WorktreeBarLogic.canExpandCommits(commits: d.branchCommits, fileCount: files.count)"),
                      "the macOS bar gates inline expansion on branchCommits")
        XCTAssertTrue(bar.contains("private struct WorktreeCommitListPanel: View"),
                      "the expanded commit list is a standalone view struct")
        XCTAssertTrue(bar.contains("WorktreeCommitListPanel("),
                      "the macOS bar renders the inline commit list when expanded")
        XCTAssertTrue(bar.contains(".onChange(of: console.sessionID)"),
                      "switching sessions collapses the inline commit list")
        XCTAssertTrue(bar.contains("console.worktree.refreshBranchForCommitList()"),
                      "expanding the inline commit list refreshes a live branch")
        XCTAssertTrue(bar.contains("onOpenCommit: { sha in openDiff(commitSha: sha, allChanges: false) }"),
                      "clicking a commit row opens the Worktree changes window on that commit")
        XCTAssertTrue(bar.contains("onOpenAll: { openDiff(commitSha: nil, allChanges: true) }"),
                      "clicking All changes or Uncommitted changes opens the Worktree changes window on All changes")
        XCTAssertTrue(bar.contains("ReviewWindows.shared.openWorktree(openWindow, sessionID: console.sessionID"),
                      "the Mac opens the diff in a window of its own, not a sheet")

        let review = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/WorktreeReviewWindow.swift")
        XCTAssertTrue(review.contains("else if let sha = start?.commitSha, let picked = commits.first(where: { $0.sha == sha })"),
                      "the window selects the commit picked in the inline list")
        XCTAssertTrue(review.contains(".onChange(of: start?.nonce)"),
                      "asking again for an open window selects what was picked this time")
    }

    /// Board docs/mocks/macos-worktree-review-window/02-fullscreen (A): opened from a fullscreen session, a review
    /// window floats in that Space instead of taking a fullscreen Space of its own.
    func testReviewWindowsJoinAFullScreenOpenersSpace() throws {
        let review = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/WorktreeReviewWindow.swift")
        XCTAssertTrue(review.contains("window.collectionBehavior.insert([.fullScreenAuxiliary, .moveToActiveSpace])"),
                      "a review window opened from fullscreen floats in that Space")
        XCTAssertTrue(review.contains("(NSApp.keyWindow ?? NSApp.mainWindow)?.styleMask.contains(.fullScreen) == true"),
                      "the rule follows the window the click came from")
        XCTAssertTrue(review.contains("forName: NSWindow.didExitFullScreenNotification"),
                      "leaving fullscreen makes the review windows ordinary again")
        for key in ["ReviewWindows.worktreeWindowID + \":\" + sessionID", "ReviewWindows.mainCheckoutWindowID + \":\" + workspaceID"] {
            XCTAssertTrue(review.contains(".background(ReviewWindowHook(key: \(key)))"),
                          "both review windows follow the rule: \(key)")
        }
    }
}

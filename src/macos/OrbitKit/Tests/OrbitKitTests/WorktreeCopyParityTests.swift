import Foundation
import XCTest
@testable import OrbitKit

/// The worktree bar, its commit list, the Worktree changes sheet and window, and the worktree file preview say
/// what web says (`SessionOutputs.tsx`, `WorkspaceView.tsx`, `SessionCommits.tsx`, `lib/worktreeFile.ts`): both
/// draw the same catalog keys, so they say the same thing in every UI language. The clients share no compiler,
/// so this reads both sources. A missing counterpart is a FAILURE, never an `XCTSkip`.
final class WorktreeCopyParityTests: XCTestCase {

    private struct Missing: Error, CustomStringConvertible {
        let file: String
        var description: String {
            "\(file) was not found above this test file. The worktree copy is one half of a pair; if the other "
                + "half moved, move this check with it rather than deleting it."
        }
    }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw Missing(file: relative)
    }

    /// Every Apple source that draws the worktree's words.
    private func apple() throws -> String {
        try [
            "src/macos/OrbitKit/Sources/OrbitKit/App/WorktreeBarLogic.swift",
            "src/macos/OrbitKit/Sources/OrbitKit/App/WorktreeCommitsLogic.swift",
            "src/macos/OrbitKit/Sources/OrbitKit/App/WorktreeDiffLogic.swift",
            "src/macos/OrbitKit/Sources/OrbitKit/App/WorktreeFileFailure.swift",
            "src/macos/OrbitApp/Sources/OrbitApp/Views/WorktreeBar.swift",
            "src/macos/OrbitApp/Sources/OrbitApp/Views/WorktreeChangesColumns.swift",
            "src/macos/OrbitApp/Sources/OrbitApp/Views/WorktreeFilePreview.swift",
            "src/macos/OrbitApp/Sources/OrbitApp/Views/WorktreeReviewWindow.swift",
            "src/macos/OrbitApp/Sources/OrbitApp/WorktreeModel.swift",
        ].map(source).joined(separator: "\n")
    }

    /// Arguments enough for any of these messages; a message reads only the ones it names.
    private let args: [String: OrbitL10n.Argument] = [
        "target": "develop", "branch": "orbit/fix-a1b2c3", "worktree": "orbit/other", "tracked": "orbit/fix",
        "number": "214", "count": .number(3), "path": "src/a.ts", "base": "main @ e9f1c07", "title": "T",
        "action": "Resolve in session", "index": "3", "total": "17", "command": "git rebase main",
        "name": "a.png",
    ]

    /// A key's Chinese, which must not be its English again.
    private func assertTranslated(_ key: String, line: UInt = #line) {
        let en = OrbitL10n(.en).t(key, args)
        let zh = OrbitL10n(.zhHans).t(key, args)
        XCTAssertNotEqual(zh, en, "\(key) has no Chinese", line: line)
    }

    private func assertShared(_ keys: [String], namespace: String, web file: String,
                              line: UInt = #line) throws {
        let web = try source(file)
        let apple = try apple()
        let swiftNamespace = namespace.prefix(1).uppercased() + namespace.dropFirst()
        for key in keys {
            XCTAssertTrue(web.contains("'\(namespace).\(key)'"), "\(file) no longer draws \(namespace).\(key)", line: line)
            XCTAssertTrue(apple.contains("OrbitL10n.\(swiftNamespace).\(key)"),
                          "no Apple worktree source draws \(namespace).\(key)", line: line)
            assertTranslated("\(namespace).\(key)", line: line)
        }
    }

    // MARK: key parity with web

    func testTheBarDrawsSessionOutputsKeys() throws {
        try assertShared([
            "consoleMergeConflictWith", "consoleMergeConflictAborted", "consoleMergeConflictUse",
            "consoleMergeConflictInWorktree", "consoleMergeConflictInRepo", "consoleMergePrOpen", "consolePrRequired",
            "consoleMerged", "consoleMergedArrow", "consoleMergeIn", "consoleRetryMergeTo", "consoleDivergedOn",
            "consoleDivergedTip", "consoleAdopt", "consoleAdopting", "consoleCommitting", "consoleRetryCommit",
            "consoleMergeResuming", "consoleCopyBranch", "consoleWorktreeFiles", "consoleWorktreeFilesCommitted",
            "consoleDiffBinary", "consoleDiffLoading", "consoleDiffRefreshing", "consoleDiffNone", "consoleDiffTooLarge",
            "consoleDiffSelect", "consoleDiffUnified", "consoleDiffSplit", "consoleDiffMoreRows",
            "consoleMergeChooseBranch",
        ], namespace: "sessions", web: "src/web/src/components/SessionOutputs.tsx")
    }

    func testTheResultCardsDrawWorkspaceViewsKeys() throws {
        try assertShared([
            "consoleOpenedPrNumber", "consoleOpenedPr", "consoleMergedInto", "consoleMergeFailed", "consoleCommitFailed",
            "consoleChangesCommitted", "consoleNothingToCommit", "consoleCommitStartFailed", "consoleMergeStartFailed",
            "consoleMergeStartFailedInto", "consoleTrackFailed", "consoleDismissMergeFailed", "consoleConflictFailed",
            "consoleCommitHanded", "consoleCommitHandFailed", "consoleRepairFailed",
        ], namespace: "sessions", web: "src/web/src/components/WorkspaceView.tsx")
    }

    func testTheCommitListDrawsSessionCommitsKeys() throws {
        try assertShared([
            "branchCommits", "branchCommitsAtLeast", "branchSavedWithCommit", "branchSavedWithCommitTip",
            "branchAutoSaved", "branchAutoSavedCheckpointTip", "branchAutoSavedTip", "branchUncommitted",
            "branchPlusUncommitted", "branchLatest", "branchNoMessage", "branchFilesAtLeast", "checkoutFiles",
            "branchPendingTip", "branchPendingTitle", "branchPendingMeta", "branchAllChanges", "branchAllChangesCount",
            "branchBasedOn", "branchCommitsTab", "branchMixedNote",
        ], namespace: "projects", web: "src/web/src/components/SessionCommits.tsx")
    }

    func testTheFilePreviewDrawsWorktreeFilesKeys() throws {
        try assertShared([
            "worktreeFileDeleted", "worktreeFileDeletedDetail", "worktreeFileImageUnreadable",
            "worktreeFileImageUnreadableDetail", "worktreeFileNotFound", "worktreeFileNotFoundDetail",
            "worktreeFileTooLarge", "worktreeFileTooLargeDetail", "worktreeFileRunnerUnavailable",
            "worktreeFileRunnerUnavailableDetail", "worktreeFileTimedOut", "worktreeFileTimedOutDetail",
            "worktreeFileUnavailable", "worktreeFileCouldntLoad",
        ], namespace: "projects", web: "src/web/src/lib/worktreeFile.ts")
        try assertShared(["worktreeFileLoading", "worktreeFileNoPreview", "worktreeFileKind"],
                         namespace: "projects", web: "src/web/src/components/WorktreeFilePreview.tsx")
    }

    /// The Apple-only words (the Mac window, the phone's sheet, the toasts web words differently) are catalog
    /// keys too, so they have their Chinese.
    func testTheAppleOnlyWordsAreCatalogKeys() throws {
        let apple = try apple()
        for key in [
            "worktreeCommitFailedTryAgain", "worktreeMergeConflictAborted", "worktreeMergeFailedTryAgain",
            "worktreeCommitLockBusy", "worktreeCommitGitBusy", "branchCommitDiffsShowMore", "branchHideCommits",
            "branchShowCommits", "branchCollapsesList", "branchExpandsList", "worktreeOpensDiff",
            "worktreeCopyFailureReason", "worktreeCopyGitOutput", "worktreeMergeTo", "worktreeSearchBranches",
            "worktreeMergeIntoTitle", "worktreeShowGitOutput", "worktreeHideGitOutput", "worktreeGitOutputHidden",
            "worktreeCopyCommand", "branchBasedOnFooter", "worktreeDiffTruncated", "worktreeDiffTooLarge",
            "worktreeNoChanges", "branchCommitsHeader", "worktreeFileCouldntSave", "worktreeFileScrollToExplore",
            "worktreeFileFullScreen", "worktreeFileOpenImage", "worktreeFileSave", "worktreeFileNoPreviewSaveToFiles",
            "worktreeFileNoPreviewSave", "worktreeFileCouldntOpenImage", "worktreeFileImageNotOpened",
            "worktreeSignInToSeeChanges", "worktreeSignInToSeeCheckout", "worktreeNoLongerAvailable",
            "worktreeChangesTitled", "worktreeUntitled", "worktreeCopyBranchNameMenu", "worktreeDiffModePicker",
            "worktreeDiffModeHelp", "worktreeDiffPosition", "worktreeRecoveryStartFailed", "worktreeNowTracking",
            "worktreeResumingToResolve", "worktreeMergingInto", "worktreeCommittingChanges", "worktreeCheckConnection",
        ] {
            XCTAssertTrue(apple.contains("OrbitL10n.Projects.\(key)"), "no Apple worktree source draws projects.\(key)")
            assertTranslated("projects.\(key)")
        }
    }

    // MARK: Chinese

    func testTheBarSpeaksChinese() {
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(WorktreeBarLogic.failureMessage(mergeStatus: "error", mergeError: nil, commitStatus: nil,
                                                       commitError: nil, l10n: zh),
                       zh.t(OrbitL10n.Projects.worktreeMergeFailedTryAgain))
        XCTAssertEqual(WorktreeBarLogic.failureMessage(mergeStatus: "conflict", mergeError: "CONFLICT (content): a",
                                                       commitStatus: nil, commitError: nil, l10n: zh),
                       zh.t(OrbitL10n.Projects.worktreeMergeConflictAborted) + "\nCONFLICT (content): a")

        let busy = WorktreeBarLogic.commitFailure(commitStatus: "error", commitError: "fatal: index.lock: File exists.",
                                                  commitResultMessage: nil, l10n: zh)
        XCTAssertEqual(busy?.headline, zh.t(OrbitL10n.Projects.worktreeCommitGitBusy))
        XCTAssertEqual(busy?.why, zh.t(OrbitL10n.Projects.worktreeCommitLockBusy))
        XCTAssertEqual(busy?.gitOutput, "fatal: index.lock: File exists.", "git's own words stay as git wrote them")
        let plain = WorktreeBarLogic.commitFailure(commitStatus: "error", commitError: nil, commitResultMessage: nil, l10n: zh)
        XCTAssertEqual(plain?.headline, zh.t(OrbitL10n.Sessions.consoleCommitFailed))
        XCTAssertEqual(plain?.why, zh.t(OrbitL10n.Projects.worktreeCommitFailedTryAgain))
        // The runner's own sentence is shown as it wrote it.
        XCTAssertEqual(WorktreeBarLogic.commitFailure(commitStatus: "error", commitError: "x",
                                                      commitResultMessage: "Runner says.", l10n: zh)?.why, "Runner says.")

        let conflict = WorktreeBarLogic.mergeConflict(mergeStatus: "conflict", mergeError: nil, mergeTarget: "develop",
                                                      branch: "orbit/fix-a1b2c3", l10n: zh)
        XCTAssertEqual(conflict?.headline, zh.t(OrbitL10n.Sessions.consoleMergeConflictWith, ["target": "develop"]))
        XCTAssertEqual(conflict?.why, zh.t(OrbitL10n.Sessions.consoleMergeConflictAborted) + " "
                       + zh.t(OrbitL10n.Sessions.consoleMergeConflictUse,
                              ["action": .text(zh.t(OrbitL10n.Common.resolveInSession))]))
        XCTAssertTrue(conflict?.why.contains(zh.t(OrbitL10n.Common.resolveInSession)) == true,
                      "the view sets the button's name in bold, so the why has to name it as the button does")
        XCTAssertEqual(conflict?.steps.map(\.place), [zh.t(OrbitL10n.Sessions.consoleMergeConflictInWorktree),
                                                      zh.t(OrbitL10n.Sessions.consoleMergeConflictInRepo)])
        XCTAssertEqual(conflict?.steps.map(\.command), ["git rebase develop", "git merge --ff-only orbit/fix-a1b2c3"])
        XCTAssertNotEqual(conflict?.headline, WorktreeBarLogic.mergeConflict(mergeStatus: "conflict", mergeError: nil,
                                                                             mergeTarget: "develop", branch: "b")?.headline)

        let line = WorktreeBarLogic.mergePullRequestLine(nil, target: "main", l10n: zh)
        XCTAssertEqual(line.label, zh.t(OrbitL10n.Sessions.consoleMergePrOpen))
        XCTAssertEqual(line.detail, zh.t(OrbitL10n.Sessions.consolePrRequired, ["target": "main"]))
        XCTAssertNotEqual(line.label, WorktreeBarLogic.mergePullRequestLine(nil, target: "main").label)
        XCTAssertEqual(WorktreeBarLogic.mergePullRequestNotice(nil, target: "main", l10n: zh).headline,
                       zh.t(OrbitL10n.Sessions.consoleOpenedPr, ["target": "main"]))
    }

    /// The prompt "Resolve in session" hands the agent is the agent's to read: English, whatever the UI says.
    func testTheResolvePromptStaysEnglish() {
        let prompt = WorktreeBarLogic.resolveCommitPrompt(branch: "orbit/x-abcdef", why: "busy")
        XCTAssertTrue(prompt.hasPrefix("The Commit button on the worktree bar could not commit this session's work."))
    }

    func testTheCommitListSpeaksChinese() {
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(WorktreeBarLogic.commitCountLabel(3, l10n: zh),
                       zh.t(OrbitL10n.Projects.branchCommits, ["count": .number(3)]))
        XCTAssertEqual(WorktreeBarLogic.commitCountLabel(100, l10n: zh),
                       zh.t(OrbitL10n.Projects.branchCommitsAtLeast, ["count": "100"]))
        XCTAssertNotEqual(WorktreeBarLogic.commitCountLabel(3, l10n: zh), WorktreeBarLogic.commitCountLabel(3))
        XCTAssertEqual(WorktreeBarLogic.savedByLabel("commit-button", l10n: zh), zh.t(OrbitL10n.Projects.branchSavedWithCommit))
        XCTAssertEqual(WorktreeBarLogic.savedByLabel("session-end", l10n: zh), zh.t(OrbitL10n.Projects.branchAutoSaved))
        XCTAssertEqual(WorktreeBarLogic.savedByTitle("checkpoint", l10n: zh),
                       zh.t(OrbitL10n.Projects.branchAutoSavedCheckpointTip))
        XCTAssertNil(WorktreeBarLogic.savedByLabel(nil, l10n: zh))
        let untitled = BranchCommit(sha: "c", subject: "", body: "Body only", committedAt: "2026-11-22T10:00:00Z", files: [])
        XCTAssertEqual(WorktreeBarLogic.commitRowTooltip(untitled, l10n: zh),
                       zh.t(OrbitL10n.Projects.branchNoMessage) + "\n\nBody only")
        XCTAssertEqual(WorktreeBarLogic.subject(untitled, l10n: zh), zh.t(OrbitL10n.Projects.branchNoMessage))
        XCTAssertEqual(WorktreeBarLogic.fileCountLabel(2, l10n: zh),
                       zh.t(OrbitL10n.Projects.checkoutFiles, ["count": .number(2)]))
        XCTAssertEqual(WorktreeBarLogic.fileCountLabel(100, atLeast: true, l10n: zh),
                       zh.t(OrbitL10n.Projects.branchFilesAtLeast, ["count": .number(100)]))
        XCTAssertEqual(WorktreeBarLogic.commitDiffsShowMoreNote(l10n: zh), zh.t(OrbitL10n.Projects.branchCommitDiffsShowMore))
        XCTAssertEqual(WorktreeDiff.showsMoreThanCommitNote(l10n: zh), zh.t(OrbitL10n.Projects.branchMixedNote))
        XCTAssertEqual(WorktreeDiff.Mode.split.label(l10n: zh), zh.t(OrbitL10n.Sessions.consoleDiffSplit))
        XCTAssertNotEqual(WorktreeDiff.Mode.unified.label(l10n: zh), WorktreeDiff.Mode.unified.label)
        XCTAssertEqual(WorktreeDiff.positionLabel("3/17", l10n: zh),
                       zh.t(OrbitL10n.Projects.worktreeDiffPosition, ["index": "3", "total": "17"]))
    }

    func testTheEnglishIsUnchanged() {
        XCTAssertEqual(WorktreeBarLogic.commitCountLabel(1), "1 commit")
        XCTAssertEqual(WorktreeBarLogic.commitCountLabel(3), "3 commits")
        XCTAssertEqual(WorktreeBarLogic.commitCountLabel(100), "100+ commits")
        XCTAssertEqual(WorktreeBarLogic.fileCountLabel(1), "1 file")
        XCTAssertEqual(WorktreeBarLogic.fileCountLabel(3), "3 files")
        XCTAssertEqual(WorktreeBarLogic.fileCountLabel(1, atLeast: true), "1+ file")
        XCTAssertEqual(WorktreeBarLogic.fileCountLabel(100, atLeast: true), "100+ files")
        XCTAssertEqual(WorktreeBarLogic.commitDiffsShowMoreNote,
                       "Some of these files change elsewhere on the branch too: their diffs show each file's whole change.")
        XCTAssertEqual(WorktreeDiff.showsMoreThanCommitNote,
                       "This file has other changes on the branch too, so its diff below is the file’s whole change, not this commit’s alone.")
        XCTAssertEqual(WorktreeDiff.Mode.unified.label, "Unified")
        XCTAssertEqual(WorktreeDiff.Mode.split.label, "Split")
        XCTAssertEqual(WorktreeDiff.positionLabel("3/17"), "3 of 17")
        XCTAssertEqual(WorktreeDiff.positionLabel(""), "")
        XCTAssertEqual(WorktreeBarLogic.failureMessage(mergeStatus: "error", mergeError: nil, commitStatus: nil, commitError: nil),
                       "Merge failed — try again.")
        XCTAssertEqual(WorktreeBarLogic.failureMessage(mergeStatus: nil, mergeError: nil, commitStatus: "error", commitError: nil),
                       "Commit failed — try again.")
        XCTAssertEqual(WorktreeBarLogic.failureMessage(mergeStatus: "conflict", mergeError: nil, commitStatus: nil, commitError: nil),
                       "Merge conflict — aborted, working tree left clean.")
    }

    func testTheFilePreviewSpeaksChinese() {
        let zh = OrbitL10n(.zhHans)
        let cases: [(Int, String, String)] = [
            (404, OrbitL10n.Projects.worktreeFileNotFound, OrbitL10n.Projects.worktreeFileNotFoundDetail),
            (413, OrbitL10n.Projects.worktreeFileTooLarge, OrbitL10n.Projects.worktreeFileTooLargeDetail),
            (503, OrbitL10n.Projects.worktreeFileRunnerUnavailable, OrbitL10n.Projects.worktreeFileRunnerUnavailableDetail),
            (504, OrbitL10n.Projects.worktreeFileTimedOut, OrbitL10n.Projects.worktreeFileTimedOutDetail),
        ]
        for (status, title, detail) in cases {
            let english = WorktreeFileFailure.from(APIError.http(status: status, body: nil))
            let failure = WorktreeFileFailure.from(APIError.http(status: status, body: nil), l10n: zh)
            XCTAssertEqual(failure.title, zh.t(title))
            XCTAssertEqual(failure.detail, zh.t(detail))
            XCTAssertEqual(failure.canRetry, english.canRetry)
            XCTAssertNotEqual(failure.title, english.title)
        }
        XCTAssertEqual(WorktreeFileFailure.from(URLError(.timedOut), l10n: zh).title,
                       zh.t(OrbitL10n.Projects.worktreeFileTimedOut))
        XCTAssertEqual(WorktreeFileFailure.deleted(l10n: zh).title, zh.t(OrbitL10n.Projects.worktreeFileDeleted))
        XCTAssertEqual(WorktreeFileFailure.invalidImage(l10n: zh).detail,
                       zh.t(OrbitL10n.Projects.worktreeFileImageUnreadableDetail))
        let server = WorktreeFileFailure.from(
            APIError.http(status: 502, body: #"{"message":"The file could not be read"}"#), l10n: zh)
        XCTAssertEqual(server.title, zh.t(OrbitL10n.Projects.worktreeFileCouldntLoad))
        XCTAssertEqual(server.detail, "The file could not be read", "the server's own reason is shown as it wrote it")
        XCTAssertEqual(WorktreeFileFailure.invalidImage.title, "Couldn't preview image")
    }
}

import XCTest
@testable import OrbitKit

final class WorktreeBarLogicTests: XCTestCase {

    // MARK: mode

    func testModeHiddenWithoutIsolation() {
        XCTAssertEqual(WorktreeBarLogic.mode(isolationStatus: nil, branch: "orbit/x-abcdef", changedFileCount: 3), .hidden)
    }

    func testModeNotIsolated() {
        XCTAssertEqual(WorktreeBarLogic.mode(isolationStatus: "shared-nogit", branch: nil, changedFileCount: 0), .notIsolated)
    }

    func testModeHiddenWhenWorktreeButNoChanges() {
        XCTAssertEqual(WorktreeBarLogic.mode(isolationStatus: "worktree", branch: "orbit/x-abcdef", changedFileCount: 0), .hidden)
    }

    func testModeShowsFailedMergeEvenWithoutChangedFiles() {
        XCTAssertEqual(
            WorktreeBarLogic.mode(isolationStatus: "worktree", branch: "orbit/x-abcdef",
                                  changedFileCount: 0, mergeStatus: "error"),
            .worktree
        )
    }

    func testModeShowsALandingTheWorkFedEvenWithoutChangedFiles() {
        XCTAssertEqual(WorktreeBarLogic.mode(isolationStatus: "worktree", branch: "orbit/x-abcdef",
                                             changedFileCount: 0, hasSourceLanding: true), .worktree)
        XCTAssertEqual(WorktreeBarLogic.mode(isolationStatus: "worktree", branch: nil,
                                             changedFileCount: 0, hasSourceLanding: true), .hidden)
        XCTAssertTrue(WorktreeBarLogic.carriesSourceLanding(isolationStatus: "worktree", branch: "orbit/x-abcdef"))
        XCTAssertFalse(WorktreeBarLogic.carriesSourceLanding(isolationStatus: "worktree", branch: nil))
        XCTAssertFalse(WorktreeBarLogic.carriesSourceLanding(isolationStatus: "shared-nogit", branch: "orbit/x"))
    }

    func testModeHiddenWhenWorktreeButNoBranch() {
        XCTAssertEqual(WorktreeBarLogic.mode(isolationStatus: "worktree", branch: nil, changedFileCount: 5), .hidden)
    }

    func testModeWorktree() {
        XCTAssertEqual(WorktreeBarLogic.mode(isolationStatus: "worktree", branch: "orbit/x-abcdef", changedFileCount: 5), .worktree)
    }

    // MARK: the notice for a session without a worktree (web's SharedFolderNotice)

    private typealias Notice = WorktreeBarLogic.SharedFolderNotice

    /// Worktree isolation turned off, or git setup queued: the workspace answered, so none of its
    /// sessions shows the notice, whatever the folder is.
    func testNoticeSettledOnceTheWorkspaceAnswered() {
        for isGit in [true, false, nil] as [Bool?] {
            XCTAssertNil(WorktreeBarLogic.sharedFolderNotice(workDirIsGit: isGit, enableWorktree: false, autoInitGit: nil))
            XCTAssertNil(WorktreeBarLogic.sharedFolderNotice(workDirIsGit: isGit, enableWorktree: true, autoInitGit: true))
            XCTAssertNil(WorktreeBarLogic.sharedFolderNotice(workDirIsGit: isGit, enableWorktree: nil, autoInitGit: true))
        }
    }

    func testNoticeVariantFollowsWhatTheRunnerFoundInTheFolder() {
        XCTAssertEqual(WorktreeBarLogic.sharedFolderNotice(workDirIsGit: true, enableWorktree: true, autoInitGit: false), .noBranch)
        XCTAssertEqual(WorktreeBarLogic.sharedFolderNotice(workDirIsGit: false, enableWorktree: true, autoInitGit: false), .notGit)
        // A folder no runner probed, or a workspace record that isn't loaded: the common case.
        XCTAssertEqual(WorktreeBarLogic.sharedFolderNotice(workDirIsGit: nil, enableWorktree: true, autoInitGit: false), .notGit)
        XCTAssertEqual(WorktreeBarLogic.sharedFolderNotice(workDirIsGit: nil, enableWorktree: nil, autoInitGit: nil), .notGit)
    }

    func testNoticeHeadlineKeepsTheFolderApartForMonospace() {
        let notGit = Notice.notGit.headline(workDir: "/Users/alex/notes")
        XCTAssertEqual(notGit.lead, "⚠ ")
        XCTAssertEqual(notGit.path, "/Users/alex/notes")
        XCTAssertEqual(notGit.tail, " isn’t a git repository")
        let noBranch = Notice.noBranch.headline(workDir: "/Users/alex/new-app")
        XCTAssertEqual(noBranch.lead, "⚠ No branch for this session: it edits ")
        XCTAssertEqual(noBranch.path, "/Users/alex/new-app")
        XCTAssertEqual(noBranch.tail, " directly")
    }

    func testNoticeHeadlineWithoutAFolderSaysItInWords() {
        for workDir in [nil, ""] as [String?] {
            let notGit = Notice.notGit.headline(workDir: workDir)
            XCTAssertNil(notGit.path)
            XCTAssertEqual(notGit.lead + notGit.tail, "⚠ This folder isn’t a git repository")
            let noBranch = Notice.noBranch.headline(workDir: workDir)
            XCTAssertNil(noBranch.path)
            XCTAssertEqual(noBranch.lead + noBranch.tail, "⚠ No branch for this session: it edits the folder directly")
        }
    }

    func testNoticeSecondLineAndClose() {
        XCTAssertEqual(Notice.notGit.detail,
                       "Sessions here edit the folder directly: no branch or diff to review, and sessions running at the same time can overwrite each other’s changes.")
        XCTAssertEqual(Notice.noBranch.detail,
                       "The folder is a git repository, but git couldn’t add a worktree for this session. A repository with no commits has nothing to branch from.")
        XCTAssertEqual(Notice.notGit.closeLabel, "Keep it as a plain folder")
        XCTAssertEqual(Notice.notGit.closeHelp, "Keep it as a plain folder: turns off worktree isolation for this workspace")
        XCTAssertEqual(Notice.noBranch.closeLabel, "Hide for this session")
        XCTAssertEqual(Notice.noBranch.closeHelp, "Hide for this session")
        XCTAssertEqual(WorktreeBarLogic.initializeGit, "Initialize git…")
    }

    func testInitializeGitConfirmationSpellsOutWhatTheRunnerDoes() {
        XCTAssertEqual(WorktreeBarLogic.initializeGitTitle, "Initialize git in this folder?")
        XCTAssertEqual(WorktreeBarLogic.initializeGitConfirm, "Initialize git")
        XCTAssertEqual(WorktreeBarLogic.initializeGitMessage(workDir: "/Users/alex/notes", workspaceName: "notes"),
                       "/Users/alex/notes\n\n"
                        + "When the next session starts in “notes”, Orbit will:\n"
                        + "• run git init\n"
                        + "• add a .gitignore for dependencies, build output and .env files, unless the folder has one\n"
                        + "• commit the existing files as “orbit: baseline”. Nothing is pushed anywhere.\n\n"
                        + "Each new session then works on its own branch, with a diff you review and merge."
                        + " This session keeps editing the folder directly.")
    }

    func testInitializeGitConfirmationWithoutANameOrAFolder() {
        let unnamed = WorktreeBarLogic.initializeGitMessage(workDir: "/srv/notes", workspaceName: nil)
        XCTAssertTrue(unnamed.hasPrefix("/srv/notes\n\nWhen the next session starts in this workspace, Orbit will:\n• run git init\n"),
                      unnamed)
        // No folder: the first line goes, and the message opens on the steps.
        let nowhere = WorktreeBarLogic.initializeGitMessage(workDir: nil, workspaceName: "notes")
        XCTAssertTrue(nowhere.hasPrefix("When the next session starts in “notes”, Orbit will:\n• run git init\n"), nowhere)
        XCTAssertEqual(WorktreeBarLogic.initializeGitMessage(workDir: "", workspaceName: ""),
                       WorktreeBarLogic.initializeGitMessage(workDir: nil, workspaceName: nil))
        XCTAssertTrue(WorktreeBarLogic.initializeGitMessage(workDir: nil, workspaceName: nil)
            .hasSuffix("orbit: baseline”. Nothing is pushed anywhere.\n\nEach new session then works on its own branch, with a diff you review and merge. This session keeps editing the folder directly."))
    }

    func testTheNoticesAnswersInTheirToasts() {
        XCTAssertEqual(WorktreeBarLogic.gitSetupQueued, "Git will be set up when the next session starts")
        XCTAssertEqual(WorktreeBarLogic.gitSetupFailed, "Couldn't turn on git setup")
        XCTAssertEqual(WorktreeBarLogic.worktreeIsolationOff(workspaceName: "notes"), "Worktree isolation is off for “notes”")
        XCTAssertEqual(WorktreeBarLogic.worktreeIsolationOff(workspaceName: nil), "Worktree isolation is off for this workspace")
        XCTAssertEqual(WorktreeBarLogic.worktreeIsolationOffDetail,
                       "Its sessions keep editing the folder directly, without this notice. Turn it back on in the workspace’s settings.")
        XCTAssertEqual(WorktreeBarLogic.worktreeIsolationOffFailed, "Couldn't turn off worktree isolation")
        XCTAssertEqual(WorktreeBarLogic.worktreeIsolationOnFailed, "Couldn't turn worktree isolation back on")
    }

    // MARK: primary action

    func testPrimaryDirtyLiveShowsCommit() {
        XCTAssertEqual(WorktreeBarLogic.primary(worktreeDirty: true, committed: false, turnActive: false), .commit)
    }

    func testPrimaryCleanLiveShowsMerge() {
        // Runner reports a clean tree (dirty known) → Merge, even mid-session (live), once the turn settled.
        XCTAssertEqual(WorktreeBarLogic.primary(worktreeDirty: false, committed: false, turnActive: false), .merge)
    }

    func testPrimaryMergeHeldDuringTurn() {
        XCTAssertEqual(WorktreeBarLogic.primary(worktreeDirty: false, committed: false, turnActive: true), .none)
    }

    func testPrimaryDirtyButEndedFallsThroughToMerge() {
        // An ended session that still reports dirty must NOT keep offering Commit (the API 409s) —
        // it falls through to Merge like any other ended session.
        XCTAssertEqual(WorktreeBarLogic.primary(worktreeDirty: true, committed: true, turnActive: false), .merge)
    }

    func testPrimaryOlderRunnerFallsBackToLifecycle() {
        // No worktreeDirty: live → nothing actionable yet; committed → Merge.
        XCTAssertEqual(WorktreeBarLogic.primary(worktreeDirty: nil, committed: false, turnActive: false), .none)
        XCTAssertEqual(WorktreeBarLogic.primary(worktreeDirty: nil, committed: true, turnActive: false), .merge)
    }

    // MARK: turn in flight

    func testTurnActiveWhileQueuedOrRunning() {
        // The owner's report, 2026-10-09: Merge pressed just after sending a message, while the turn
        // was still queued, came back "wait for the current turn to finish before merging".
        XCTAssertTrue(WorktreeBarLogic.turnActive(status: .pending, runningSubagents: nil, sending: false))
        XCTAssertTrue(WorktreeBarLogic.turnActive(status: .running, runningSubagents: nil, sending: false))
    }

    func testTurnActiveFromTheSendBeforeTheRecordCatchesUp() {
        XCTAssertTrue(WorktreeBarLogic.turnActive(status: .awaitingInput, runningSubagents: nil, sending: true))
        XCTAssertFalse(WorktreeBarLogic.turnActive(status: .awaitingInput, runningSubagents: nil, sending: false))
    }

    func testTurnActiveWhileParkedSubagentsRun() {
        XCTAssertTrue(WorktreeBarLogic.turnActive(status: .awaitingInput, runningSubagents: 1, sending: false))
        XCTAssertFalse(WorktreeBarLogic.turnActive(status: .awaitingInput, runningSubagents: 0, sending: false))
    }

    func testEndedSessionHoldsNothingBack() {
        for status in [RunStatus.succeeded, .failed, .cancelled] {
            XCTAssertFalse(WorktreeBarLogic.turnActive(status: status, runningSubagents: 2, sending: true), "\(status)")
        }
    }

    // MARK: default merge target

    func testDefaultTargetPrefersRememberedWhenStillOffered() {
        XCTAssertEqual(WorktreeBarLogic.defaultTarget(targets: ["main", "develop"], agentDefaultTarget: "develop"), "develop")
    }

    func testDefaultTargetIgnoresRememberedWhenGone() {
        XCTAssertEqual(WorktreeBarLogic.defaultTarget(targets: ["main", "master"], agentDefaultTarget: "deleted"), "main")
    }

    func testDefaultTargetMainThenMasterThenFirst() {
        XCTAssertEqual(WorktreeBarLogic.defaultTarget(targets: ["master", "main"], agentDefaultTarget: nil), "main")
        XCTAssertEqual(WorktreeBarLogic.defaultTarget(targets: ["master", "trunk"], agentDefaultTarget: nil), "master")
        XCTAssertEqual(WorktreeBarLogic.defaultTarget(targets: ["trunk", "release"], agentDefaultTarget: nil), "trunk")
    }

    func testDefaultTargetEmptyIsNil() {
        XCTAssertNil(WorktreeBarLogic.defaultTarget(targets: [], agentDefaultTarget: "main"))
    }

    // MARK: typed merge target

    func testTypedTargetIsOfferedOnlyForANewUsableName() {
        XCTAssertEqual(WorktreeBarLogic.typedTarget(" develop ", targets: ["main"]), "develop")
        for name in ["", "main", "bad name", "a..b", "-x", "x.lock", "a/", "orbit/other"] {
            XCTAssertNil(WorktreeBarLogic.typedTarget(name, targets: ["main"]), name)
        }
    }

    // MARK: resolvable

    /// Any conflict is resolvable, whatever the target — retrying it would replay the same rebase.
    /// An `error` is a precondition failure a rebase can't fix, so it stays a plain retry.
    func testResolvableForAnyConflictNotForError() {
        XCTAssertTrue(WorktreeBarLogic.resolvable(mergeStatus: "conflict"))
        XCTAssertFalse(WorktreeBarLogic.resolvable(mergeStatus: "error"))
        XCTAssertFalse(WorktreeBarLogic.resolvable(mergeStatus: nil))
    }

    func testConflictTargetNamesTheBranchThatConflicted() {
        // The recorded target wins, even when it isn't main/master.
        XCTAssertEqual(
            WorktreeBarLogic.conflictTarget(mergeTarget: "release/1.2", targets: ["main", "release/1.2"],
                                            agentDefaultTarget: nil),
            "release/1.2")
        // Auto-detected merge (no recorded target) → the default the runner would have picked.
        XCTAssertEqual(
            WorktreeBarLogic.conflictTarget(mergeTarget: nil, targets: ["master", "dev"],
                                            agentDefaultTarget: nil),
            "master")
        // Nothing reported (older runner) → main.
        XCTAssertEqual(
            WorktreeBarLogic.conflictTarget(mergeTarget: nil, targets: [], agentDefaultTarget: nil),
            "main")
    }

    // MARK: failure detail

    func testFailureMessageIncludesMergeError() {
        XCTAssertEqual(
            WorktreeBarLogic.failureMessage(mergeStatus: "error", mergeError: " target has uncommitted changes \n",
                                            commitStatus: nil, commitError: nil),
            "target has uncommitted changes"
        )
    }

    func testFailureMessageIncludesConflictDetail() {
        XCTAssertEqual(
            WorktreeBarLogic.failureMessage(mergeStatus: "conflict", mergeError: "CONFLICT (content): file.txt",
                                            commitStatus: nil, commitError: nil),
            "Merge conflict — aborted, working tree left clean.\nCONFLICT (content): file.txt"
        )
    }

    func testFailureMessagePrefersCommitError() {
        XCTAssertEqual(
            WorktreeBarLogic.failureMessage(mergeStatus: "error", mergeError: "merge",
                                            commitStatus: "error", commitError: "commit failed"),
            "commit failed"
        )
    }

    // MARK: - a failed commit (mirrors web's SessionOutputs.commitFailure.test.tsx)

    private let gitOutput = "fatal: Unable to create '/root/orbit/.git/worktrees/01a0d723/index.lock': File exists.\n"
        + "the commit waited 2s for this checkout's index.lock and it was still held; it was not safe to remove: "
        + "/root/orbit/.git/worktrees/01a0d723/index.lock, which git (pid 48213) has open. Nothing was committed."
    private let summary = "A git process (pid 48213) has held this worktree's index lock for 3 minutes. Retry once it finishes, or hand it to the session."

    func testCommitFailureLeadsWithTheRunnerSentenceAndKeepsGitsWords() {
        let failure = WorktreeBarLogic.commitFailure(commitStatus: "error", commitError: gitOutput,
                                                     commitResultMessage: " \(summary) ")
        XCTAssertEqual(failure?.headline, "Couldn't commit — git is busy in this worktree")
        XCTAssertEqual(failure?.why, summary)
        XCTAssertEqual(failure?.gitOutput, gitOutput)
    }

    func testCommitFailureNamesALockEvenFromARunnerTooOldToExplainIt() {
        let failure = WorktreeBarLogic.commitFailure(commitStatus: "error", commitError: gitOutput,
                                                     commitResultMessage: nil)
        XCTAssertEqual(failure?.headline, "Couldn't commit — git is busy in this worktree")
        XCTAssertEqual(failure?.why,
                       "Another git process holds this worktree's index lock. Retry once it finishes, or hand it to the session.")
        XCTAssertEqual(failure?.gitOutput, gitOutput)
    }

    func testCommitFailureCallsOtherErrorsWhatTheyAre() {
        let error = "error: Your local changes to the following files would be overwritten by merge"
        let failure = WorktreeBarLogic.commitFailure(commitStatus: "error", commitError: error,
                                                     commitResultMessage: nil)
        XCTAssertEqual(failure, .init(headline: "Couldn't commit", why: error, gitOutput: nil))
        XCTAssertEqual(WorktreeBarLogic.commitFailure(commitStatus: "error", commitError: nil, commitResultMessage: nil),
                       .init(headline: "Couldn't commit", why: "Commit failed — try again.", gitOutput: nil))
    }

    func testCommitFailureOnlyForAFailedCommit() {
        for status in [nil, "pending", "committed", "nochange"] {
            XCTAssertNil(WorktreeBarLogic.commitFailure(commitStatus: status, commitError: gitOutput,
                                                        commitResultMessage: summary))
        }
    }

    func testResolveCommitPromptIsWebsWordForWord() {
        XCTAssertEqual(
            WorktreeBarLogic.resolveCommitPrompt(branch: "orbit/web-command-workspace-7960ce", why: summary),
            "The Commit button on the worktree bar could not commit this session's work. It said: \"\(summary)\"\n\n"
                + "You're in this session's isolated git worktree, checked out on orbit/web-command-workspace-7960ce."
                + " Find out what stopped the commit and clear it: let a git command that is still running here"
                + " finish; an index.lock that no process has open was left behind by a git that died and is safe"
                + " to remove. Then commit the work on this branch with a message that describes it. Do not push.")
    }

    /// Word for word web's conflict panel (SessionOutputs.mergeConflict.test.tsx).
    func testMergeConflictReadsAsWebsPanel() {
        XCTAssertEqual(
            WorktreeBarLogic.mergeConflict(mergeStatus: "conflict", mergeError: " CONFLICT (content): file.txt \n",
                                           mergeTarget: "develop", branch: "orbit/fix-a1b2c3"),
            .init(headline: "Merge conflict with develop",
                  why: "The merge was aborted and nothing changed. Use Resolve in session, or resolve it by hand:",
                  steps: [
                      .init(place: "In the session’s worktree", command: "git rebase develop"),
                      .init(place: "Then in the repo", command: "git merge --ff-only orbit/fix-a1b2c3"),
                  ],
                  gitOutput: "CONFLICT (content): file.txt"))
        XCTAssertEqual(WorktreeBarLogic.mergeConflict(mergeStatus: "conflict", mergeError: nil, mergeTarget: nil,
                                                      branch: "b")?.headline, "Merge conflict with main")
        XCTAssertNil(WorktreeBarLogic.mergeConflict(mergeStatus: "conflict", mergeError: "  ", mergeTarget: nil,
                                                    branch: "b")?.gitOutput)
        for status in [nil, "pending", "error", "merged"] {
            XCTAssertNil(WorktreeBarLogic.mergeConflict(mergeStatus: status, mergeError: "x", mergeTarget: "main", branch: "b"))
        }
    }

    // MARK: diff refresh

    func testDiffRefreshNeededWhenTextFileHasNoStoredPatch() {
        let files = [SessionChangedFile(path: "src/app.swift", additions: 1, deletions: 0, status: "M")]

        XCTAssertTrue(WorktreeBarLogic.shouldRefreshDiff(isLive: true, changedFiles: files, patches: []))
        XCTAssertTrue(WorktreeBarLogic.shouldRefreshDiff(
            isLive: true,
            changedFiles: files,
            patches: [FilePatch(path: "src/app.swift", patch: "", truncated: nil)]
        ))
    }

    func testDiffRefreshNotRequestedForEndedSession() {
        let files = [SessionChangedFile(path: "src/app.swift", additions: 1, deletions: 0, status: "M")]

        XCTAssertFalse(WorktreeBarLogic.shouldRefreshDiff(isLive: false, changedFiles: files, patches: []))
    }

    func testDiffRefreshNotNeededWhenPatchIsReady() {
        let files = [SessionChangedFile(path: "src/app.swift", additions: 1, deletions: 0, status: "M")]
        let patches = [FilePatch(path: "src/app.swift", patch: "@@ -1 +1 @@\n-old\n+new", truncated: nil)]

        XCTAssertFalse(WorktreeBarLogic.shouldRefreshDiff(
            isLive: true, changedFiles: files, patches: patches))
    }

    func testDiffRefreshSkipsBinaryAndTruncatedFiles() {
        let files = [
            SessionChangedFile(path: "Assets/icon.png", additions: -1, deletions: -1, status: "M"),
            SessionChangedFile(path: "generated.txt", additions: 8_000, deletions: 0, status: "A"),
        ]
        let patches = [FilePatch(path: "generated.txt", patch: nil, truncated: true)]

        XCTAssertFalse(WorktreeBarLogic.shouldRefreshDiff(
            isLive: true, changedFiles: files, patches: patches))
    }

    func testDiffRefreshNeededWhenAnyPreviewableFileIsMissing() {
        let files = [
            SessionChangedFile(path: "ready.swift", additions: 1, deletions: 1, status: "M"),
            SessionChangedFile(path: "missing.swift", additions: 2, deletions: 0, status: "A"),
        ]
        let patches = [FilePatch(path: "ready.swift", patch: "@@ -1 +1 @@\n-a\n+b", truncated: nil)]

        XCTAssertTrue(WorktreeBarLogic.shouldRefreshDiff(
            isLive: true, changedFiles: files, patches: patches))
    }

    // MARK: branch parts

    func testBranchPartsSplitsGeneratedBranch() {
        let parts = WorktreeBarLogic.branchParts("orbit/ios-git-web-style-3d553c")
        XCTAssertEqual(parts?.prefix, "orbit/")
        XCTAssertEqual(parts?.slug, "ios-git-web-style")
        XCTAssertEqual(parts?.hash, "-3d553c")
    }

    func testBranchPartsNilForPlainName() {
        XCTAssertNil(WorktreeBarLogic.branchParts("main"))
        XCTAssertNil(WorktreeBarLogic.branchParts("feature/login"))
    }

    func testBranchPartsNilForUppercaseHashOrMissingSlug() {
        XCTAssertNil(WorktreeBarLogic.branchParts("orbit/fix-ABCDEF"))  // web regex is lowercase-only
        XCTAssertNil(WorktreeBarLogic.branchParts("orbit/-abcdef"))     // empty slug
    }

    // MARK: DTO decoding

    func testSessionDetailDecodesWorktreeFields() throws {
        let json = #"""
        {
          "id": "s1", "title": "ignored", "status": "AWAITING_INPUT",
          "runStatus": "AWAITING_INPUT", "sessionState": "AWAITING_INPUT",
          "runState": "AWAITING_INPUT", "lifecycleState": "OPEN",
          "capabilities": {"canSend": true, "canResume": false,
            "resumeBlockedReason": "NOT_TERMINAL", "canComplete": true, "canRestore": false},
          "branch": "orbit/fix-a1b2c3", "isolationStatus": "worktree",
          "worktreeDirty": false, "mergeStatus": "pending", "mergeTarget": "main",
          "mergeTargets": ["main", "develop"], "branchMerged": false,
          "changedFiles": [
            {"path": "src/a.ts", "additions": 10, "deletions": 2, "status": "M"},
            {"path": "src/img.png", "additions": -1, "deletions": -1, "status": "A"}
          ],
          "agent": {"id": "a1", "defaultMergeTarget": "develop"}
        }
        """#
        let d = try JSONDecoder().decode(SessionDetail.self, from: Data(json.utf8))
        XCTAssertEqual(d.status, .awaitingInput)
        XCTAssertEqual(d.runStatus, .awaitingInput)
        XCTAssertEqual(d.effectiveRunStatus, .awaitingInput)
        XCTAssertEqual(d.sessionState, .awaitingInput)
        XCTAssertEqual(d.runState, .awaitingInput)
        XCTAssertEqual(d.effectiveRunState, .awaitingInput)
        XCTAssertEqual(d.lifecycleState, .open)
        XCTAssertEqual(d.effectiveLifecycleState, .open)
        XCTAssertTrue(try XCTUnwrap(d.capabilities).canSend)
        XCTAssertFalse(try XCTUnwrap(d.capabilities).canResume)
        XCTAssertEqual(d.capabilities?.resumeBlockedReason, .notTerminal)
        XCTAssertEqual(d.branch, "orbit/fix-a1b2c3")
        XCTAssertEqual(d.isolationStatus, "worktree")
        XCTAssertEqual(d.worktreeDirty, false)
        XCTAssertEqual(d.mergeStatus, "pending")
        XCTAssertEqual(d.mergeTargets ?? [], ["main", "develop"])
        XCTAssertEqual(d.changedFiles?.count, 2)
        XCTAssertEqual(d.changedFiles?.first?.additions, 10)
        XCTAssertEqual(d.agent?.defaultMergeTarget, "develop")
    }

    func testSessionDetailToleratesMissingWorktreeFields() throws {
        // A slim payload (older runner / pre-isolation) decodes with everything optional as nil.
        let d = try JSONDecoder().decode(SessionDetail.self, from: Data(#"{"id":"s2"}"#.utf8))
        XCTAssertNil(d.sessionState)
        XCTAssertNil(d.runState)
        XCTAssertNil(d.effectiveRunState)
        XCTAssertNil(d.lifecycleState)
        XCTAssertNil(d.capabilities)
        XCTAssertNil(d.status)
        XCTAssertNil(d.runStatus)
        XCTAssertNil(d.effectiveRunStatus)
        XCTAssertEqual(d.id, "s2")
        XCTAssertNil(d.branch)
        XCTAssertNil(d.changedFiles)
        XCTAssertNil(d.mergeStatus)
        XCTAssertNil(d.agent)
    }

    func testSlimOldDetailUsesMixedSessionStateOnlyWhenRawStatusIsMissing() throws {
        let legacy = try JSONDecoder().decode(
            SessionDetail.self, from: Data(#"{"id":"s3","sessionState":"FAILED"}"#.utf8))
        XCTAssertEqual(legacy.effectiveRunState, .failed)

        // The raw CANCELLED must not be read as the legacy COMPLETED's success.
        let rawWins = try JSONDecoder().decode(
            SessionDetail.self,
            from: Data(#"{"id":"s4","status":"CANCELLED","sessionState":"COMPLETED"}"#.utf8))
        XCTAssertEqual(rawWins.effectiveRunState, .ended)
    }
}

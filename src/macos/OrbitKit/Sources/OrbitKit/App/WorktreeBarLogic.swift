import Foundation

/// Pure decision logic for the worktree status bar, factored out of the SwiftUI `WorktreeBar` so it
/// can be unit-tested on Linux. It mirrors the branching in web's `SessionOutputs`: the view feeds
/// in the session's git state (`SessionDetail`) plus its lifecycle (committed / turn-active) and
/// renders whatever these return — no decisions live in the view.
public enum WorktreeBarLogic {

    /// What the bar shows at the top level.
    public enum Mode: Equatable {
        /// Nothing isolated, or an isolated worktree with no changes yet → the bar is hidden.
        case hidden
        /// Ran in the shared workDir (no worktree) → the amber notice (`SharedFolderNotice`).
        case notIsolated
        /// A real worktree with changes → the branch + diff + Commit/Merge actions.
        case worktree
    }

    /// Mirrors web: no `isolationStatus` → hidden; `shared-nogit` → the nudge; a `worktree` with a
    /// branch and at least one changed file → the full bar. Pending/failed commit and merge states
    /// also keep the bar visible so their outcome text has somewhere to land even if the runner
    /// reports an empty diff. So does a landing the work fed: the bar is where it is said.
    public static func mode(isolationStatus: String?, branch: String?, changedFileCount: Int,
                            mergeStatus: String? = nil, commitStatus: String? = nil,
                            hasMergeRecovery: Bool = false, hasSourceLanding: Bool = false) -> Mode {
        guard let iso = isolationStatus else { return .hidden }
        if iso == "shared-nogit" { return .notIsolated }
        guard carriesSourceLanding(isolationStatus: iso, branch: branch) else { return .hidden }
        let actionableStatus =
            mergeStatus == "pending" || mergeStatus == "conflict" || mergeStatus == "error" ||
            commitStatus == "pending" || commitStatus == "error"
        return changedFileCount > 0 || actionableStatus || hasMergeRecovery || hasSourceLanding
            ? .worktree : .hidden
    }

    /// Whether the bar is where this session's landing is said (board
    /// docs/mocks/session-landing-slot-ios): any worktree on a branch. Without one, the landing keeps
    /// its own chip above the composer.
    public static func carriesSourceLanding(isolationStatus: String?, branch: String?) -> Bool {
        isolationStatus == "worktree" && branch != nil
    }

    // MARK: the notice for a session without a worktree

    /// What the amber notice says for a `shared-nogit` session: the runner couldn't give it a
    /// worktree, so it edits its workspace's folder directly. Mirrors web's `SharedFolderNotice`;
    /// every word it shows is here, and the view only lays them out.
    public enum SharedFolderNotice: Equatable {
        /// The folder isn't a git repository: Initialize git…, and ✕ keeps it as a plain folder by
        /// turning worktree isolation off for the workspace.
        case notGit
        /// The folder is a repository git couldn't add a worktree to: no Initialize git…, and ✕ only
        /// hides the notice for this session.
        case noBranch

        /// The headline, with the folder kept apart so the view can set it in monospace:
        /// `lead` + `path` + `tail`. A folder nobody named is said in words instead.
        public func headline(workDir: String?,
                             l10n: OrbitL10n = OrbitL10n(.en)) -> (lead: String, path: String?, tail: String) {
            let path = workDir.flatMap { $0.isEmpty ? nil : $0 }
            switch self {
            case .notGit:
                guard let path else { return (l10n.t(OrbitL10n.Sessions.consoleSharedFolderNotGitHere), nil, "") }
                return WorktreeBarLogic.folderParts(l10n.segments(OrbitL10n.Sessions.consoleSharedFolderNotGit,
                                                                  ["folder": .text(path)]))
            case .noBranch:
                guard let path else { return (l10n.t(OrbitL10n.Sessions.consoleSharedFolderNoBranchHere), nil, "") }
                return WorktreeBarLogic.folderParts(l10n.segments(OrbitL10n.Sessions.consoleSharedFolderNoBranch,
                                                                  ["folder": .text(path)]))
            }
        }

        /// The second line: what editing the folder directly costs, or why git couldn't branch it.
        public var detail: String { detail(l10n: OrbitL10n(.en)) }

        public func detail(l10n: OrbitL10n) -> String {
            l10n.t(self == .notGit ? OrbitL10n.Sessions.consoleSharedFolderNotGitDetail
                                   : OrbitL10n.Sessions.consoleSharedFolderNoBranchDetail)
        }

        /// What the ✕ is called, and what a Mac says while the pointer rests on it.
        public var closeLabel: String { closeLabel(l10n: OrbitL10n(.en)) }

        public func closeLabel(l10n: OrbitL10n) -> String {
            l10n.t(self == .notGit ? OrbitL10n.Sessions.consoleSharedFolderKeep : OrbitL10n.Sessions.consoleSharedFolderHide)
        }

        public var closeHelp: String { closeHelp(l10n: OrbitL10n(.en)) }

        public func closeHelp(l10n: OrbitL10n) -> String {
            self == .notGit ? l10n.t(OrbitL10n.Sessions.consoleSharedFolderKeepHelp) : closeLabel(l10n: l10n)
        }
    }

    /// A headline message with the folder as its one tag, split around it: what comes before, the
    /// folder, and what comes after — whichever order the language puts them in.
    static func folderParts(_ segments: [OrbitL10n.Segment]) -> (lead: String, path: String?, tail: String) {
        var lead = "", path: String?, tail = ""
        for segment in segments {
            if case .tag = segment, path == nil { path = segment.plainText; continue }
            if path == nil { lead += segment.plainText } else { tail += segment.plainText }
        }
        return (lead, path, tail)
    }

    /// Which notice a `shared-nogit` session shows, read off its workspace's record (web's
    /// `sharedFolderOf`): none once the workspace has answered it — worktree isolation turned off, or
    /// git setup queued. A folder nobody has probed (an older runner, or a record that isn't loaded)
    /// reads as the common case: not a repository.
    public static func sharedFolderNotice(workDirIsGit: Bool?, enableWorktree: Bool?,
                                          autoInitGit: Bool?) -> SharedFolderNotice? {
        if enableWorktree == false || autoInitGit == true { return nil }
        return workDirIsGit == true ? .noBranch : .notGit
    }

    public static var initializeGit: String { initializeGit(l10n: OrbitL10n(.en)) }
    public static func initializeGit(l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Sessions.consoleSharedFolderInitialize)
    }
    public static var initializeGitTitle: String { initializeGitTitle(l10n: OrbitL10n(.en)) }
    public static func initializeGitTitle(l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Sessions.consoleSharedFolderConfirmTitle)
    }
    public static var initializeGitConfirm: String { initializeGitConfirm(l10n: OrbitL10n(.en)) }
    public static func initializeGitConfirm(l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Sessions.consoleSharedFolderConfirm)
    }

    /// Initialize git…'s confirmation in the words of web's `InitializeGitSteps`: the folder, then what
    /// the runner does to it when the workspace's next session starts. A folder nobody named is left out.
    public static func initializeGitMessage(workDir: String?, workspaceName: String?,
                                            l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let name = workspaceName.flatMap { $0.isEmpty ? nil : $0 }
        let will = name.map { l10n.t(OrbitL10n.Sessions.consoleSharedFolderWillIn, ["workspace": .text($0)]) }
            ?? l10n.t(OrbitL10n.Sessions.consoleSharedFolderWillHere)
        let steps = [will]
            + [OrbitL10n.Sessions.consoleSharedFolderStepInit, OrbitL10n.Sessions.consoleSharedFolderStepIgnore,
               OrbitL10n.Sessions.consoleSharedFolderStepCommit].map { "• " + l10n.t($0) }
            + ["", l10n.t(OrbitL10n.Sessions.consoleSharedFolderAfter)]
        let text = steps.joined(separator: "\n")
        guard let workDir, !workDir.isEmpty else { return text }
        return workDir + "\n\n" + text
    }

    /// What the notice's two answers say once the server has them, or that it didn't take them (web's
    /// `enableIsoMut` and `keepSharedMut`).
    public static var gitSetupQueued: String { gitSetupQueued(l10n: OrbitL10n(.en)) }
    public static func gitSetupQueued(l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Sessions.consoleSharedFolderGitQueued)
    }
    public static var gitSetupFailed: String { gitSetupFailed(l10n: OrbitL10n(.en)) }
    public static func gitSetupFailed(l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Sessions.consoleSharedFolderGitFailed)
    }
    /// A workspace in quotes, or "this workspace" when it has no name here.
    public static func worktreeIsolationOff(workspaceName: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        workspaceName.flatMap { $0.isEmpty ? nil : $0 }
            .map { l10n.t(OrbitL10n.Sessions.consoleSharedFolderIsolationOff, ["workspace": .text($0)]) }
            ?? l10n.t(OrbitL10n.Sessions.consoleSharedFolderIsolationOffHere)
    }
    public static var worktreeIsolationOffDetail: String { worktreeIsolationOffDetail(l10n: OrbitL10n(.en)) }
    public static func worktreeIsolationOffDetail(l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Sessions.consoleSharedFolderIsolationOffDetail)
    }
    public static var worktreeIsolationOffFailed: String { worktreeIsolationOffFailed(l10n: OrbitL10n(.en)) }
    public static func worktreeIsolationOffFailed(l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Sessions.consoleSharedFolderOffFailed)
    }
    public static var worktreeIsolationOnFailed: String { worktreeIsolationOnFailed(l10n: OrbitL10n(.en)) }
    public static func worktreeIsolationOnFailed(l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Sessions.consoleSharedFolderOnFailed)
    }

    /// The primary action offered on the bar.
    public enum Primary: Equatable { case none, commit, merge }

    /// Git-state-driven primary action (mirrors web). When the runner reports `worktreeDirty`, a
    /// dirty tree on a *live* session shows Commit and a clean one shows Merge; an older runner
    /// (`worktreeDirty == nil`) falls back to the session lifecycle (`committed`). Merge is held
    /// while a turn is in flight — a clean mid-turn tree is a transient checkpoint, not finished work.
    public static func primary(worktreeDirty: Bool?, committed: Bool, turnActive: Bool) -> Primary {
        let dirtyKnown = worktreeDirty != nil
        let showCommit = dirtyKnown && worktreeDirty == true && !committed
        let mergeReady = dirtyKnown ? !showCommit : committed
        if showCommit { return .commit }
        if mergeReady && !turnActive { return .merge }
        return .none
    }

    /// Whether a turn is in flight: what holds Merge back and keeps Commit and the merge recovery's
    /// steps disabled. A port of web's `isSessionTurnActive`, read off the session's authoritative
    /// run status. A queued turn counts as much as a running one — the server refuses to merge or
    /// commit during either. So does a message on its way (`sending`): the send queues the turn at
    /// once, before the record says so, and a Merge pressed in that gap came back "wait for the
    /// current turn to finish before merging". A parked session whose sub-agents still run is
    /// still writing to the worktree. An ended session holds nothing back.
    public static func turnActive(status: RunStatus, runningSubagents: Int?, sending: Bool) -> Bool {
        switch status {
        case .pending, .running: return true
        case .awaitingInput, .interrupted: return sending || (runningSubagents ?? 0) > 0
        case .succeeded, .failed, .cancelled, .unknown: return false
        }
    }

    /// The left-segment default merge target: the agent's remembered target if it's still on offer,
    /// else main, else master, else the first reported branch; nil = no reported targets, so let the
    /// runner auto-detect (the older-runner path).
    public static func defaultTarget(targets: [String], agentDefaultTarget: String?) -> String? {
        if let a = agentDefaultTarget, targets.contains(a) { return a }
        if targets.contains("main") { return "main" }
        if targets.contains("master") { return "master" }
        return targets.first
    }

    /// A name typed in the Merge into picker that no reported branch has, to offer as itself: the runner
    /// takes it from origin, or creates it from main. Nil for a name git refuses, or one of Orbit's
    /// per-session `orbit/` branches. Mirrors web's `MergeButton`.
    public static func typedTarget(_ query: String, targets: [String]) -> String? {
        let typed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !targets.contains(typed), !typed.hasPrefix("orbit/"), RunSettings.takesBranchName(typed) else { return nil }
        return typed
    }

    /// Whether a failed merge can be resolved in-session: true for a real *conflict*, whatever the
    /// target — the merge aborted cleanly and moved neither tip, so retrying it replays the same
    /// rebase and conflicts identically; only the agent rebasing onto the target can clear it. An
    /// `error` is a precondition failure a rebase can't fix, so the bar keeps a plain "Retry merge"
    /// for it (the user clears the precondition, then retries).
    public static func resolvable(mergeStatus: String?) -> Bool {
        mergeStatus == "conflict"
    }

    /// The branch a conflicted merge was rebasing onto, for the resolve prompt: the recorded
    /// target, else the default the runner would have auto-detected.
    public static func conflictTarget(mergeTarget: String?, targets: [String],
                                      agentDefaultTarget: String?) -> String {
        mergeTarget ?? defaultTarget(targets: targets, agentDefaultTarget: agentDefaultTarget) ?? "main"
    }

    /// A merge waiting on its pull request (`mergeStatus == "pull_request"`): GitHub refused the push to the
    /// target because of its rules, so the runner opened a pull request (design §4.6). Not a failure (§11.2):
    /// the merge slot names the pull request's state in one line and opens it. Mirrors web's `MergeButton`.
    public struct MergePullRequestLine: Equatable, Sendable {
        public let label: String
        /// The card's sentence, for the slot's help text.
        public let detail: String
        public let url: String?
        public let tone: LandingPullRequestCard.Tone
    }

    public static func mergePullRequestLine(_ pr: LandingPullRequestView?, target: String,
                                            l10n: OrbitL10n = OrbitL10n(.en)) -> MergePullRequestLine {
        guard let pr else {
            return MergePullRequestLine(label: l10n.t(OrbitL10n.Sessions.consoleMergePrOpen),
                                        detail: pullRequestFallback(target: target, l10n: l10n),
                                        url: nil, tone: .blue)
        }
        let card = LandingPullRequestCard.make(pr, main: target, l10n: l10n)
        let number = card.stage == .merged ? "" : pr.number.map { " #\($0)" } ?? ""
        let right = card.right.map { " · \($0)" } ?? ""
        return MergePullRequestLine(label: card.head + number + right, detail: card.detail,
                                    url: pr.url.flatMap { $0.isEmpty ? nil : $0 }, tone: card.tone)
    }

    /// The card a merge that opened a pull request reports (mirrors web's merge-result notice).
    public static func mergePullRequestNotice(_ pr: LandingPullRequestView?, target: String,
                                              l10n: OrbitL10n = OrbitL10n(.en)) -> (headline: String, detail: String) {
        let headline = pr?.number.map {
            l10n.t(OrbitL10n.Sessions.consoleOpenedPrNumber, ["number": .text(String($0)), "target": .text(target)])
        } ?? l10n.t(OrbitL10n.Sessions.consoleOpenedPr, ["target": .text(target)])
        let detail = pr.map { LandingPullRequestCard.make($0, main: target, l10n: l10n).detail }
            ?? pullRequestFallback(target: target, l10n: l10n)
        return (headline, detail)
    }

    private static func pullRequestFallback(target: String, l10n: OrbitL10n) -> String {
        l10n.t(OrbitL10n.Sessions.consolePrRequired, ["target": .text(target)])
    }

    /// User-facing reason for the failed commit/merge state. The runner keeps raw git output in
    /// `mergeError` for conflicts and precondition failures; trim it but do not discard it, because
    /// native clients do not have web's hover-only tooltip as a fallback on iOS.
    public static func failureMessage(mergeStatus: String?, mergeError: String?,
                                      commitStatus: String?, commitError: String?,
                                      l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        if commitStatus == "error" {
            return trimmed(commitError) ?? l10n.t(OrbitL10n.Projects.worktreeCommitFailedTryAgain)
        }
        if mergeStatus == "conflict" {
            let aborted = l10n.t(OrbitL10n.Projects.worktreeMergeConflictAborted)
            guard let err = trimmed(mergeError) else { return aborted }
            return "\(aborted)\n\(err)"
        }
        if mergeStatus == "error" {
            return trimmed(mergeError) ?? l10n.t(OrbitL10n.Projects.worktreeMergeFailedTryAgain)
        }
        return nil
    }

    /// A failed commit, said the way the person who pressed Commit needs it (mirrors web's
    /// `commitFailureCopy`): what happened, why — the runner's own sentence when it gave one, which it
    /// sends as `commitResultMessage` on an error — and git's words for whoever is debugging. A lock
    /// problem is named as one: git's refusal names index.lock whatever language it speaks, which is
    /// how the runner itself tells.
    public struct CommitFailure: Equatable {
        public let headline: String
        public let why: String
        /// git's words, for "Show git output"; nil when they would only repeat `why`.
        public let gitOutput: String?
    }

    public static func commitFailure(commitStatus: String?, commitError: String?,
                                     commitResultMessage: String?,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> CommitFailure? {
        guard commitStatus == "error" else { return nil }
        let raw = trimmed(commitError) ?? ""
        let lockBusy = raw.contains("index.lock")
        let firstLine = raw.split(separator: "\n")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .first { !$0.isEmpty }
        let why = trimmed(commitResultMessage)
            ?? (lockBusy ? l10n.t(OrbitL10n.Projects.worktreeCommitLockBusy) : nil)
            ?? firstLine
            ?? l10n.t(OrbitL10n.Projects.worktreeCommitFailedTryAgain)
        return CommitFailure(
            headline: l10n.t(lockBusy ? OrbitL10n.Projects.worktreeCommitGitBusy : OrbitL10n.Sessions.consoleCommitFailed),
            why: why,
            gitOutput: !raw.isEmpty && raw != why ? raw : nil)
    }

    /// What "Resolve in session" asks the session's agent to do about a failed commit — word for word
    /// what web sends (`resolveCommitPrompt`). The agent reads it, so it stays English: pass the English `why`.
    public static func resolveCommitPrompt(branch: String, why: String) -> String {
        "The Commit button on the worktree bar could not commit this session's work. It said: \"\(why)\"\n\n"
            + "You're in this session's isolated git worktree, checked out on \(branch). Find out what stopped"
            + " the commit and clear it: let a git command that is still running here finish; an index.lock"
            + " that no process has open was left behind by a git that died and is safe to remove. Then commit"
            + " the work on this branch with a message that describes it. Do not push."
    }

    /// A merge conflict, laid out as web's conflict panel (`.wt-merge-manual`, board
    /// docs/mocks/merge-conflict-strip): a headline naming the target, what happened, and the by-hand
    /// recipe as two steps — two because they run in two places: the branch is checked out in the
    /// session's worktree and the target in the machine's checkout, and git refuses to check either
    /// out twice. git's own words stay behind "Show git output".
    public struct MergeConflict: Equatable {
        public struct Step: Equatable {
            public let place: String
            public let command: String
        }
        public let headline: String
        public let why: String
        public let steps: [Step]
        public let gitOutput: String?
    }

    public static func mergeConflict(mergeStatus: String?, mergeError: String?, mergeTarget: String?,
                                     branch: String, l10n: OrbitL10n = OrbitL10n(.en)) -> MergeConflict? {
        guard mergeStatus == "conflict" else { return nil }
        let target = trimmed(mergeTarget) ?? "main"
        let use = l10n.t(OrbitL10n.Sessions.consoleMergeConflictUse,
                         ["action": .text(l10n.t(OrbitL10n.Common.resolveInSession))])
        return MergeConflict(
            headline: l10n.t(OrbitL10n.Sessions.consoleMergeConflictWith, ["target": .text(target)]),
            why: l10n.t(OrbitL10n.Sessions.consoleMergeConflictAborted) + " " + use,
            steps: [
                .init(place: l10n.t(OrbitL10n.Sessions.consoleMergeConflictInWorktree), command: "git rebase \(target)"),
                .init(place: l10n.t(OrbitL10n.Sessions.consoleMergeConflictInRepo), command: "git merge --ff-only \(branch)"),
            ],
            gitOutput: trimmed(mergeError))
    }

    /// Whether the compact file list is ahead of the lazily stored per-file patches. Heartbeats
    /// update `changedFiles` during a turn, while the full patches normally settle only at a turn
    /// boundary; a live client can close that gap through `POST /diff/refresh`. Binary files never
    /// have a text preview, and a `truncated` patch is already an intentional terminal result.
    public static func shouldRefreshDiff(isLive: Bool, changedFiles: [SessionChangedFile],
                                         patches: [FilePatch]) -> Bool {
        guard isLive else { return false }
        let readyPaths = Set(patches.compactMap { patch -> String? in
            if patch.truncated == true { return patch.path }
            guard let text = patch.patch, !text.isEmpty else { return nil }
            return patch.path
        })
        return changedFiles.contains { file in
            let binary = file.additions < 0 || file.deletions < 0
            return !binary && !readyPaths.contains(file.path)
        }
    }

    /// Split an auto-generated `orbit/<slug>-<hash>` branch into its (prefix, slug, hash) parts so the
    /// view can dim the `orbit/` prefix and the `-<hash>` suffix and foreground the slug — matching
    /// web's `BranchLabel` (regex `^(orbit/)(.+)(-[0-9a-f]{6})$`). Returns nil for any other shape,
    /// which the view renders verbatim.
    public static func branchParts(_ branch: String) -> (prefix: String, slug: String, hash: String)? {
        let prefix = "orbit/"
        guard branch.hasPrefix(prefix) else { return nil }
        let rest = branch.dropFirst(prefix.count)
        // Need at least one slug char + "-" + six hex digits.
        guard rest.count >= 8 else { return nil }
        let hash = String(rest.suffix(7))            // "-abcdef"
        guard hash.first == "-" else { return nil }
        let hex = hash.dropFirst()
        guard hex.count == 6, hex.allSatisfy({ "0123456789abcdef".contains($0) }) else { return nil }
        let slug = String(rest.dropLast(7))
        guard !slug.isEmpty else { return nil }
        return (prefix, slug, hash)
    }

    private static func trimmed(_ value: String?) -> String? {
        let text = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return text.isEmpty ? nil : text
    }
}

// MARK: - the Background list's bg_run jobs (job-card board, rulings R1 and R3 of 2026-11-21)

extension WorktreeBarLogic {
    /// A row that, opened in place, offers Go to card to its Job card: a bg_run job's (owner, 2026-12-17,
    /// replacing R1's tap-to-scroll; web parity: `BgShellRow` `shell.kind === 'job'`).
    public static func jobRowOffersCard(_ proc: BackgroundProc) -> Bool { proc.kind == "job" }

    /// A row that offers Stop: a running bg_run job its runner can stop. A job the list marks not
    /// stoppable (an older runner) offers none (web parity: `s.kind === 'job' && s.status === 'running' &&
    /// s.stoppable`).
    public static func jobRowOffersStop(_ proc: BackgroundProc) -> Bool {
        proc.kind == "job" && proc.status == "running" && proc.stoppable == true
    }
}

